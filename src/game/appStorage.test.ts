/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAppStorageController,
  formatStorageBytes,
  type AppStorageIdbBackend,
  type KvBatchOp,
  type KvRecord,
  type StorageLike,
} from './appStorage.ts';
import {
  ACTIVE_ROUTE_STORAGE_KEY,
  SAVED_ROUTES_STORAGE_KEY,
} from './savedRoutes.ts';
import { SAVED_STAGE_RACES_STORAGE_KEY } from './savedStageRaces.ts';
import {
  STAGE_RACE_SAVE_KEYS,
  STAGE_RACE_SLOTS_STORAGE_KEY,
  loadStageRaceSlots,
  saveStageRaceSlots,
} from './stageRace.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
} from './cloudSync.ts';

function createMemoryLocalStorage(
  initial: Record<string, string> = {}
): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function createMemoryIdbBackend(options?: {
  initial?: Record<string, string>;
  failOnGetAll?: boolean;
  failOnBatch?: boolean;
}): AppStorageIdbBackend & {
  rows: Map<string, KvRecord>;
  batchCallCount: number;
  setFailOnBatch(fail: boolean): void;
} {
  const rows = new Map<string, KvRecord>();
  if (options?.initial) {
    for (const [key, value] of Object.entries(options.initial)) {
      rows.set(key, { key, value, updatedAt: 1000 });
    }
  }
  let failOnBatch = Boolean(options?.failOnBatch);
  let batchCallCount = 0;

  return {
    rows,
    get batchCallCount() {
      return batchCallCount;
    },
    setFailOnBatch(fail: boolean) {
      failOnBatch = fail;
    },
    async getAll(): Promise<KvRecord[]> {
      if (options?.failOnGetAll) {
        throw new Error('IndexedDB blocked');
      }
      return Array.from(rows.values());
    },
    async applyBatch(ops: KvBatchOp[]): Promise<void> {
      batchCallCount += 1;
      if (failOnBatch) {
        throw new Error('Simulated IDB commit failure');
      }
      for (const op of ops) {
        if (op.type === 'put') {
          rows.set(op.key, {
            key: op.key,
            value: op.value,
            updatedAt: op.updatedAt,
          });
        } else {
          rows.delete(op.key);
        }
      }
    },
  };
}

test('migrates heavy localStorage keys to IndexedDB, removes bulky localStorage copies, and preserves tiny settings', async () => {
  const local = createMemoryLocalStorage({
    [SAVED_ROUTES_STORAGE_KEY]: JSON.stringify([{ id: 'r1', name: 'Alpe' }]),
    [SAVED_STAGE_RACES_STORAGE_KEY]: JSON.stringify([{ id: 't1', name: 'Tour' }]),
    [STAGE_RACE_SLOTS_STORAGE_KEY]: JSON.stringify([null, null, null]),
    [STAGE_RACE_SAVE_KEYS.mens]: JSON.stringify({ legacy: true }),
    [STAGE_RACE_SAVE_KEYS.womens]: JSON.stringify({ legacy: true }),
    velopixel_tour_division_v1: 'womens',
    velopixel_player_rider_v1: 'pro-tadej-poga-ar',
  });
  const idb = createMemoryIdbBackend();

  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });

  const result = await controller.init();
  assert.equal(result.engine, 'indexeddb');
  assert.ok(result.migratedLegacyKeys.includes(SAVED_ROUTES_STORAGE_KEY));
  assert.ok(result.migratedLegacyKeys.includes(SAVED_STAGE_RACES_STORAGE_KEY));
  assert.ok(result.migratedLegacyKeys.includes(STAGE_RACE_SLOTS_STORAGE_KEY));

  // Heavy keys persisted in IndexedDB
  assert.equal(idb.rows.get(SAVED_ROUTES_STORAGE_KEY)?.value, JSON.stringify([{ id: 'r1', name: 'Alpe' }]));
  assert.equal(idb.rows.get(SAVED_STAGE_RACES_STORAGE_KEY)?.value, JSON.stringify([{ id: 't1', name: 'Tour' }]));
  assert.equal(idb.rows.get(STAGE_RACE_SLOTS_STORAGE_KEY)?.value, JSON.stringify([null, null, null]));

  // Redundant legacy stage-race duplicate keys were NOT copied into IDB when unified slots existed
  assert.equal(idb.rows.has(STAGE_RACE_SAVE_KEYS.mens), false);
  assert.equal(idb.rows.has(STAGE_RACE_SAVE_KEYS.womens), false);

  // All migrated & duplicate heavy keys cleared from localStorage
  assert.equal(local.getItem(SAVED_ROUTES_STORAGE_KEY), null);
  assert.equal(local.getItem(SAVED_STAGE_RACES_STORAGE_KEY), null);
  assert.equal(local.getItem(STAGE_RACE_SLOTS_STORAGE_KEY), null);
  assert.equal(local.getItem(STAGE_RACE_SAVE_KEYS.mens), null);
  assert.equal(local.getItem(STAGE_RACE_SAVE_KEYS.womens), null);

  // Tiny settings remain untouched in localStorage
  assert.equal(local.getItem('velopixel_tour_division_v1'), 'womens');
  assert.equal(local.getItem('velopixel_player_rider_v1'), 'pro-tadej-poga-ar');
});

test('does NOT overwrite newer IndexedDB data with stale localStorage data during migration', async () => {
  const local = createMemoryLocalStorage({
    [SAVED_ROUTES_STORAGE_KEY]: JSON.stringify([{ id: 'old-route' }]),
  });
  const idb = createMemoryIdbBackend({
    initial: {
      [SAVED_ROUTES_STORAGE_KEY]: JSON.stringify([{ id: 'newer-idb-route' }]),
    },
  });

  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });
  const result = await controller.init();
  assert.equal(result.engine, 'indexeddb');
  assert.equal(result.migratedLegacyKeys.length, 0);

  // Newer IDB value preserved, stale localStorage copy cleaned up
  assert.equal(
    controller.heavyStorage.getItem(SAVED_ROUTES_STORAGE_KEY),
    JSON.stringify([{ id: 'newer-idb-route' }])
  );
  assert.equal(local.getItem(SAVED_ROUTES_STORAGE_KEY), null);
});

test('never deletes localStorage keys if IndexedDB migration transaction fails, and falls back gracefully', async () => {
  const local = createMemoryLocalStorage({
    [SAVED_ROUTES_STORAGE_KEY]: JSON.stringify([{ id: 'important-route' }]),
  });
  const idb = createMemoryIdbBackend({ failOnBatch: true });

  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });
  const result = await controller.init();
  assert.equal(result.engine, 'fallback');
  assert.ok(controller.getLastWriteError());

  // Critical safety invariant: localStorage data MUST still exist intact!
  assert.equal(
    local.getItem(SAVED_ROUTES_STORAGE_KEY),
    JSON.stringify([{ id: 'important-route' }])
  );
  assert.equal(
    controller.heavyStorage.getItem(SAVED_ROUTES_STORAGE_KEY),
    JSON.stringify([{ id: 'important-route' }])
  );
});

test('write-through heavyStorage updates memory immediately, flushes to IndexedDB, and never writes heavy keys back to localStorage', async () => {
  const local = createMemoryLocalStorage();
  const idb = createMemoryIdbBackend();
  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });

  await controller.init();
  controller.heavyStorage.setItem(ACTIVE_ROUTE_STORAGE_KEY, '{"id":"custom-1"}');
  controller.heavyStorage.setItem('velopixel_fit_backup_v1', '{"records":[1,2,3]}');

  // Synchronous read sees writes immediately
  assert.equal(controller.heavyStorage.getItem(ACTIVE_ROUTE_STORAGE_KEY), '{"id":"custom-1"}');
  assert.equal(local.getItem(ACTIVE_ROUTE_STORAGE_KEY), null);

  await controller.flushWrites();
  assert.equal(idb.rows.get(ACTIVE_ROUTE_STORAGE_KEY)?.value, '{"id":"custom-1"}');
  assert.equal(idb.rows.get('velopixel_fit_backup_v1')?.value, '{"records":[1,2,3]}');

  controller.heavyStorage.removeItem?.('velopixel_fit_backup_v1');
  await controller.flushWrites();
  assert.equal(controller.heavyStorage.getItem('velopixel_fit_backup_v1'), null);
  assert.equal(idb.rows.has('velopixel_fit_backup_v1'), false);
});

test('hybridStorage routes heavy keys to IndexedDB and tiny settings to localStorage across Cloud Sync round-trips', async () => {
  const local = createMemoryLocalStorage({
    velopixel_tour_division_v1: 'womens',
  });
  const idb = createMemoryIdbBackend();
  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });
  await controller.init();

  controller.hybridStorage.setItem(SAVED_ROUTES_STORAGE_KEY, JSON.stringify([]));
  controller.hybridStorage.setItem('velopixel_player_rider_v1', 'pro-test');
  await controller.flushWrites();

  assert.equal(idb.rows.has(SAVED_ROUTES_STORAGE_KEY), true);
  assert.equal(local.getItem(SAVED_ROUTES_STORAGE_KEY), null);
  assert.equal(local.getItem('velopixel_player_rider_v1'), 'pro-test');
  assert.equal(idb.rows.has('velopixel_player_rider_v1'), false);

  // Cloud bundle collect + apply through hybridStorage works cleanly
  const bundle = collectLocalCloudSaveBundle(controller.hybridStorage);
  assert.equal(bundle.preferences.tourDivision, 'womens');
  assert.equal(bundle.preferences.playerRiderIds.mens, 'pro-test');

  const targetLocal = createMemoryLocalStorage();
  const targetIdb = createMemoryIdbBackend();
  const targetController = createAppStorageController({
    idbBackend: targetIdb,
    localStorageRef: targetLocal,
  });
  await targetController.init();

  applyCloudSaveBundleToLocalStorage(bundle, targetController.hybridStorage);
  await targetController.flushWrites();

  assert.equal(targetLocal.getItem('velopixel_tour_division_v1'), 'womens');
  assert.equal(targetLocal.getItem('velopixel_player_rider_v1'), 'pro-test');
  assert.equal(targetIdb.rows.has(STAGE_RACE_SLOTS_STORAGE_KEY), true);
  assert.equal(targetLocal.getItem(STAGE_RACE_SLOTS_STORAGE_KEY), null);
});

test('saveStageRaceSlots no longer mirrors duplicates into legacy stage race keys', async () => {
  const local = createMemoryLocalStorage();
  const idb = createMemoryIdbBackend();
  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });
  await controller.init();

  saveStageRaceSlots([null, null, null], controller.heavyStorage);
  await controller.flushWrites();

  assert.ok(idb.rows.has(STAGE_RACE_SLOTS_STORAGE_KEY));
  assert.equal(idb.rows.has(STAGE_RACE_SAVE_KEYS.mens), false);
  assert.equal(idb.rows.has(STAGE_RACE_SAVE_KEYS.womens), false);
  assert.deepEqual(loadStageRaceSlots(controller.heavyStorage), [null, null, null]);
});

test('inspectUsage computes accurate category breakdown and clearRebuildableCaches only removes caches', async () => {
  const local = createMemoryLocalStorage({
    velopixel_tour_division_v1: 'mens',
  });
  const idb = createMemoryIdbBackend();
  const controller = createAppStorageController({
    idbBackend: idb,
    localStorageRef: local,
  });
  await controller.init();

  controller.heavyStorage.setItem(SAVED_ROUTES_STORAGE_KEY, 'x'.repeat(2048));
  controller.heavyStorage.setItem('velopixel_github_gpx_index_v1', 'g'.repeat(4096));
  controller.heavyStorage.setItem('velopixel_osm_place_cache_v1', 'o'.repeat(1024));
  await controller.flushWrites();

  const before = await controller.inspectUsage({
    getFitVaultBytes: async () => 5000,
    estimateBrowserStorage: async () => ({ usage: 20_000, quota: 500_000_000 }),
  });

  assert.equal(before.engine, 'indexeddb');
  assert.equal(before.clearableCacheBytes, 4096 + 1024);
  assert.equal(before.browserQuotaBytes, 500_000_000);
  assert.equal(
    before.categories.find((c) => c.id === 'routes-tours')?.bytes,
    2048
  );
  assert.equal(
    before.categories.find((c) => c.id === 'fit-backups')?.bytes,
    5000
  );
  assert.equal(
    before.categories.find((c) => c.id === 'settings')?.bytes,
    4
  );

  const cleared = await controller.clearRebuildableCaches();
  assert.equal(cleared.freedBytes, 4096 + 1024);
  assert.equal(cleared.clearedKeys.length, 2);

  // User data & settings remain completely untouched
  assert.equal(controller.heavyStorage.getItem(SAVED_ROUTES_STORAGE_KEY), 'x'.repeat(2048));
  assert.equal(local.getItem('velopixel_tour_division_v1'), 'mens');
  assert.equal(controller.heavyStorage.getItem('velopixel_github_gpx_index_v1'), null);
  assert.equal(controller.heavyStorage.getItem('velopixel_osm_place_cache_v1'), null);

  const after = await controller.inspectUsage({
    getFitVaultBytes: async () => 5000,
    estimateBrowserStorage: async () => ({ usage: 15_000, quota: 500_000_000 }),
  });
  assert.equal(after.clearableCacheBytes, 0);
  assert.equal(formatStorageBytes(5120), '5.0 KB');
  assert.equal(formatStorageBytes(2 * 1024 * 1024), '2.00 MB');
});
