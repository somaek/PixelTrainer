/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { appHybridStorage, type StorageLike } from './appStorage.ts';

export const AUTO_BACKUP_ENABLED_STORAGE_KEY = 'velopixel_cloud_auto_backup_v1';

export type CloudReconciliationAction =
  | 'noop-both-empty'
  | 'noop-in-sync'
  | 'upload-local-initial'
  | 'restore-remote-fresh'
  | 'upload-local-ahead'
  | 'restore-remote-ahead'
  | 'merge-both'
  | 'conflict';

export interface ThreeWayReconciliationInput {
  localRevisionHash: string;
  localIsEmpty: boolean;
  remoteRevisionHash: string | null;
  remoteIsEmpty: boolean;
  lastSyncedHash: string | null;
  autoMergeOnDiverge?: boolean;
}

/**
 * Resolves how a local browser save bundle and a Google Drive save bundle should
 * be reconciled using the last synced ancestor hash stored locally.
 */
export function computeThreeWayCloudReconciliationPlan(
  input: ThreeWayReconciliationInput
): CloudReconciliationAction {
  const {
    localRevisionHash,
    localIsEmpty,
    remoteRevisionHash,
    remoteIsEmpty,
    lastSyncedHash,
    autoMergeOnDiverge = true,
  } = input;

  if (remoteRevisionHash === null) {
    return localIsEmpty ? 'noop-both-empty' : 'upload-local-initial';
  }

  if (localRevisionHash === remoteRevisionHash) {
    return 'noop-in-sync';
  }

  if (localIsEmpty && !remoteIsEmpty) {
    return 'restore-remote-fresh';
  }

  if (!localIsEmpty && remoteIsEmpty) {
    return 'upload-local-ahead';
  }

  if (lastSyncedHash) {
    if (
      remoteRevisionHash === lastSyncedHash &&
      localRevisionHash !== lastSyncedHash
    ) {
      return 'upload-local-ahead';
    }
    if (
      localRevisionHash === lastSyncedHash &&
      remoteRevisionHash !== lastSyncedHash
    ) {
      return 'restore-remote-ahead';
    }
  }

  return autoMergeOnDiverge ? 'merge-both' : 'conflict';
}

function getSafeDefaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Ignore storage access errors in restricted frames
  }
  return appHybridStorage;
}

export function loadAutoBackupEnabled(
  storageArg?: StorageLike | null
): boolean {
  const storage = storageArg === undefined ? getSafeDefaultStorage() : storageArg;
  if (!storage) return true;
  try {
    const raw = storage.getItem(AUTO_BACKUP_ENABLED_STORAGE_KEY);
    if (raw === 'false' || raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveAutoBackupEnabled(
  enabled: boolean,
  storageArg?: StorageLike | null
): void {
  const storage = storageArg === undefined ? getSafeDefaultStorage() : storageArg;
  if (!storage) return;
  try {
    storage.setItem(AUTO_BACKUP_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota/access error
  }
}

export function formatRelativeBackupAge(
  ts: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 'Never';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${Math.max(1, diffMin)}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export type CloudStatusTone =
  | 'synced'
  | 'syncing'
  | 'paused'
  | 'needs-token'
  | 'conflict'
  | 'error';

export interface CloudStatusBadgeDisplay {
  label: string;
  tone: CloudStatusTone;
  title: string;
}

export function formatCloudStatusBadgeDisplay(params: {
  syncStatus:
    | 'signed-out'
    | 'needs-token'
    | 'checking'
    | 'syncing'
    | 'synced'
    | 'conflict'
    | 'error'
    | 'offline-file';
  autoBackupEnabled: boolean;
  lastSyncedAt?: number | null;
  hasPendingLocalChanges?: boolean;
  userDisplayName?: string | null;
  nowMs?: number;
}): CloudStatusBadgeDisplay {
  const {
    syncStatus,
    autoBackupEnabled,
    lastSyncedAt,
    hasPendingLocalChanges = false,
    nowMs = Date.now(),
  } = params;

  if (syncStatus === 'checking') {
    return {
      label: 'Checking Drive…',
      tone: 'syncing',
      title: 'Checking Google Drive appDataFolder for cloud updates',
    };
  }
  if (syncStatus === 'syncing') {
    return {
      label: 'Backing up…',
      tone: 'syncing',
      title: 'Uploading save snapshot to Google Drive',
    };
  }
  if (syncStatus === 'needs-token') {
    return {
      label: 'Reconnect Drive',
      tone: 'needs-token',
      title: hasPendingLocalChanges
        ? 'Session expired with unsaved local changes — click to reconnect Google Drive'
        : 'Click to reconnect Google Drive for automatic backups',
    };
  }
  if (syncStatus === 'conflict') {
    return {
      label: 'Resolve Sync',
      tone: 'conflict',
      title: 'Open Cloud Sync to reconcile local and Google Drive saves',
    };
  }
  if (syncStatus === 'error') {
    return {
      label: 'Backup error',
      tone: 'error',
      title: 'Last Google Drive backup encountered an error — click for details',
    };
  }
  if (!autoBackupEnabled) {
    return {
      label: 'Auto-backup paused',
      tone: 'paused',
      title: 'Automatic Google Drive backups are paused on this browser',
    };
  }
  if (lastSyncedAt && Number.isFinite(lastSyncedAt) && lastSyncedAt > 0) {
    return {
      label: `Backed up · ${formatRelativeBackupAge(lastSyncedAt, nowMs)}`,
      tone: 'synced',
      title: 'Automatic Google Drive backups are active',
    };
  }
  return {
    label: 'Auto-backup ready',
    tone: 'synced',
    title: 'Automatic Google Drive backups are active',
  };
}

export interface SingleFlightAsyncRunner {
  trigger(): Promise<void>;
  isRunning(): boolean;
}

/**
 * Serializes async backup runs so concurrent triggers never race against
 * Google Drive. Any calls made while a run is active collapse into one
 * trailing follow-up pass.
 */
export function createSingleFlightAsyncRunner(
  task: () => Promise<void>
): SingleFlightAsyncRunner {
  let activePromise: Promise<void> | null = null;
  let dirty = false;

  const runLoop = async () => {
    do {
      dirty = false;
      await task();
    } while (dirty);
  };

  return {
    trigger(): Promise<void> {
      dirty = true;
      if (activePromise) return activePromise;
      activePromise = runLoop().finally(() => {
        activePromise = null;
      });
      return activePromise;
    },
    isRunning(): boolean {
      return activePromise !== null;
    },
  };
}
