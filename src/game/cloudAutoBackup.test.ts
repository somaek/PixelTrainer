/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_BACKUP_ENABLED_STORAGE_KEY,
  computeThreeWayCloudReconciliationPlan,
  createSingleFlightAsyncRunner,
  formatCloudStatusBadgeDisplay,
  formatRelativeBackupAge,
  loadAutoBackupEnabled,
  saveAutoBackupEnabled,
} from './cloudAutoBackup.ts';
import { createAppStorageController, type StorageLike } from './appStorage.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test('computeThreeWayCloudReconciliationPlan handles all 3-way sync scenarios', () => {
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'empty',
      localIsEmpty: true,
      remoteRevisionHash: null,
      remoteIsEmpty: true,
      lastSyncedHash: null,
    }),
    'noop-both-empty'
  );

  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-a',
      localIsEmpty: false,
      remoteRevisionHash: null,
      remoteIsEmpty: true,
      lastSyncedHash: null,
    }),
    'upload-local-initial'
  );

  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-a',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-a',
      remoteIsEmpty: false,
      lastSyncedHash: 'hash-a',
    }),
    'noop-in-sync'
  );

  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'empty',
      localIsEmpty: true,
      remoteRevisionHash: 'hash-remote',
      remoteIsEmpty: false,
      lastSyncedHash: null,
    }),
    'restore-remote-fresh'
  );

  // Only local progressed after last sync (e.g. finished a race while offline/expired)
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-local-new',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-base',
      remoteIsEmpty: false,
      lastSyncedHash: 'hash-base',
    }),
    'upload-local-ahead'
  );

  // Only another device progressed after last sync
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-base',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-remote-new',
      remoteIsEmpty: false,
      lastSyncedHash: 'hash-base',
    }),
    'restore-remote-ahead'
  );

  // Both devices made independent progress -> auto-merge by default
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-local-new',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-remote-new',
      remoteIsEmpty: false,
      lastSyncedHash: 'hash-base',
    }),
    'merge-both'
  );

  // First link between two non-empty devices with no common ancestor -> auto-merge
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-local',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-remote',
      remoteIsEmpty: false,
      lastSyncedHash: null,
    }),
    'merge-both'
  );

  // Optional opt-out of auto-merge still reports conflict
  assert.equal(
    computeThreeWayCloudReconciliationPlan({
      localRevisionHash: 'hash-local-new',
      localIsEmpty: false,
      remoteRevisionHash: 'hash-remote-new',
      remoteIsEmpty: false,
      lastSyncedHash: 'hash-base',
      autoMergeOnDiverge: false,
    }),
    'conflict'
  );
});

test('auto-backup preference defaults to enabled and persists toggles', () => {
  const storage = createMemoryStorage();
  assert.equal(loadAutoBackupEnabled(storage), true);

  saveAutoBackupEnabled(false, storage);
  assert.equal(storage.getItem(AUTO_BACKUP_ENABLED_STORAGE_KEY), 'false');
  assert.equal(loadAutoBackupEnabled(storage), false);

  saveAutoBackupEnabled(true, storage);
  assert.equal(loadAutoBackupEnabled(storage), true);
});

test('formatRelativeBackupAge and formatCloudStatusBadgeDisplay produce clean labels', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeBackupAge(now - 10_000, now), 'just now');
  assert.equal(formatRelativeBackupAge(now - 5 * 60_000, now), '5m ago');
  assert.equal(formatRelativeBackupAge(now - 3 * 3600_000, now), '3h ago');

  assert.deepEqual(
    formatCloudStatusBadgeDisplay({
      syncStatus: 'synced',
      autoBackupEnabled: true,
      lastSyncedAt: now - 120_000,
      nowMs: now,
    }),
    {
      label: 'Backed up · 2m ago',
      tone: 'synced',
      title: 'Automatic Google Drive backups are active',
    }
  );

  assert.equal(
    formatCloudStatusBadgeDisplay({
      syncStatus: 'synced',
      autoBackupEnabled: false,
      lastSyncedAt: now - 120_000,
      nowMs: now,
    }).label,
    'Auto-backup paused'
  );

  assert.equal(
    formatCloudStatusBadgeDisplay({
      syncStatus: 'syncing',
      autoBackupEnabled: true,
    }).label,
    'Backing up…'
  );

  assert.equal(
    formatCloudStatusBadgeDisplay({
      syncStatus: 'needs-token',
      autoBackupEnabled: true,
      hasPendingLocalChanges: true,
    }).label,
    'Reconnect Drive'
  );
});

test('createSingleFlightAsyncRunner serializes overlapping runs into one consolidated retry', async () => {
  let activeCount = 0;
  let maxConcurrent = 0;
  let totalRuns = 0;
  let releaseFirstRun: (() => void) | null = null;

  const runner = createSingleFlightAsyncRunner(async () => {
    totalRuns += 1;
    activeCount += 1;
    maxConcurrent = Math.max(maxConcurrent, activeCount);
    if (totalRuns === 1) {
      await new Promise<void>((resolve) => {
        releaseFirstRun = resolve;
      });
    }
    activeCount -= 1;
  });

  const p1 = runner.trigger();
  assert.equal(runner.isRunning(), true);
  // Multiple triggers during active run collapse into a single follow-up pass
  const p2 = runner.trigger();
  const p3 = runner.trigger();
  assert.equal(p1, p2);
  assert.equal(p2, p3);

  releaseFirstRun!();
  await p1;

  assert.equal(maxConcurrent, 1);
  assert.equal(totalRuns, 2);
  assert.equal(runner.isRunning(), false);
});

test('appStorage write activity hook fires for saves and ignores caches and sync metadata', async () => {
  const local = createMemoryStorage();
  const controller = createAppStorageController({
    idbBackend: null,
    localStorageRef: local,
  });
  await controller.init();

  const notifiedKeys: string[] = [];
  const unsubscribe = controller.subscribeWriteActivity((key) => {
    notifiedKeys.push(key);
  });

  controller.hybridStorage.setItem('velopixel_career_slots_v1', '[null]');
  controller.hybridStorage.setItem('velopixel_player_rider_v1', 'rider-1');
  controller.hybridStorage.setItem('velopixel_route_dem_cache_v1', 'ignored');
  controller.hybridStorage.setItem('velopixel_cloud_sync_meta_v1', 'ignored');
  controller.hybridStorage.setItem('velopixel_cloud_auto_backup_v1', 'ignored');
  unsubscribe();
  controller.hybridStorage.setItem('velopixel_career_slots_v1', '[null]');

  assert.deepEqual(notifiedKeys, [
    'velopixel_career_slots_v1',
    'velopixel_player_rider_v1',
  ]);
});
