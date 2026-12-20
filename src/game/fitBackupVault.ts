/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  buildFitFilename,
  computeSummaryFromRecords,
  encodeFitSessionToBytes,
  normalizeFitSessionForExport,
  type FitRideSession,
  type FitSummaryStats,
} from './fitRecorder.ts';

export const MAX_FIT_BACKUPS = 5;
const FIT_VAULT_DB_NAME = 'chasse_patate_fit_vault_v1';
const FIT_VAULT_STORE_NAME = 'fit_backups';
const FIT_VAULT_DB_VERSION = 1;

export type FitBackupRideMode = 'single_race' | 'stage_race' | 'group_ride' | 'recovered';
export type IntervalsUploadStatus = 'idle' | 'uploaded' | 'error';
export type StravaUploadStatus = 'idle' | 'uploaded' | 'processing_timeout' | 'error';

export interface FitBackupSummaryRecord {
  id: string;
  filename: string;
  routeName: string;
  workoutTitle?: string;
  routeId: string;
  rideMode: FitBackupRideMode;
  createdAt: number;
  startTimestampMs: number;
  byteLength: number;
  summary: FitSummaryStats;
  intervalsUploadStatus: IntervalsUploadStatus;
  intervalsActivityId?: string;
  intervalsActivityUrl?: string;
  intervalsUploadedAt?: number;
  intervalsLastError?: string;
  stravaUploadStatus?: StravaUploadStatus;
  stravaActivityId?: string;
  stravaActivityUrl?: string;
  stravaUploadedAt?: number;
  stravaLastError?: string;
}

export interface FitBackupRecord extends FitBackupSummaryRecord {
  bytes: Uint8Array;
}

export interface FitBackupVaultAdapter {
  getAll(): Promise<FitBackupRecord[]>;
  getById(id: string): Promise<FitBackupRecord | null>;
  put(record: FitBackupRecord): Promise<void>;
  delete(id: string): Promise<void>;
}

const listeners = new Set<() => void>();

function notifyVaultChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeFitBackups(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

/**
 * In-memory fallback adapter used in non-browser test environments or if IndexedDB is blocked.
 */
export function createMemoryFitBackupAdapter(): FitBackupVaultAdapter {
  const store = new Map<string, FitBackupRecord>();
  return {
    async getAll(): Promise<FitBackupRecord[]> {
      return Array.from(store.values()).map((r) => ({
        ...r,
        bytes: new Uint8Array(r.bytes),
      }));
    },
    async getById(id: string): Promise<FitBackupRecord | null> {
      const found = store.get(id);
      if (!found) return null;
      return { ...found, bytes: new Uint8Array(found.bytes) };
    },
    async put(record: FitBackupRecord): Promise<void> {
      store.set(record.id, { ...record, bytes: new Uint8Array(record.bytes) });
    },
    async delete(id: string): Promise<void> {
      store.delete(id);
    },
  };
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;
const memoryFallbackAdapter = createMemoryFitBackupAdapter();

function openVaultDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const request = indexedDB.open(FIT_VAULT_DB_NAME, FIT_VAULT_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FIT_VAULT_STORE_NAME)) {
        const objectStore = db.createObjectStore(FIT_VAULT_STORE_NAME, { keyPath: 'id' });
        objectStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      cachedDbPromise = null;
      reject(request.error || new Error('Failed to open FIT backup vault'));
    };
  });
  return cachedDbPromise;
}

function normalizeStoredBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return new Uint8Array(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw.slice(0));
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  }
  return new Uint8Array(0);
}

const indexedDbAdapter: FitBackupVaultAdapter = {
  async getAll(): Promise<FitBackupRecord[]> {
    try {
      const db = await openVaultDb();
      return await new Promise<FitBackupRecord[]>((resolve, reject) => {
        const tx = db.transaction(FIT_VAULT_STORE_NAME, 'readonly');
        const store = tx.objectStore(FIT_VAULT_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          resolve(
            rows
              .filter((r) => r && typeof r.id === 'string')
              .map((r) => ({
                ...(r as FitBackupRecord),
                bytes: normalizeStoredBytes((r as FitBackupRecord).bytes),
              }))
          );
        };
        req.onerror = () => reject(req.error || new Error('Failed to read FIT backups'));
      });
    } catch {
      return memoryFallbackAdapter.getAll();
    }
  },

  async getById(id: string): Promise<FitBackupRecord | null> {
    try {
      const db = await openVaultDb();
      return await new Promise<FitBackupRecord | null>((resolve, reject) => {
        const tx = db.transaction(FIT_VAULT_STORE_NAME, 'readonly');
        const store = tx.objectStore(FIT_VAULT_STORE_NAME);
        const req = store.get(id);
        req.onsuccess = () => {
          const row = req.result as FitBackupRecord | undefined;
          if (!row) {
            resolve(null);
            return;
          }
          resolve({
            ...row,
            bytes: normalizeStoredBytes(row.bytes),
          });
        };
        req.onerror = () => reject(req.error || new Error('Failed to load FIT backup'));
      });
    } catch {
      return memoryFallbackAdapter.getById(id);
    }
  },

  async put(record: FitBackupRecord): Promise<void> {
    try {
      const db = await openVaultDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(FIT_VAULT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(FIT_VAULT_STORE_NAME);
        store.put({
          ...record,
          bytes: new Uint8Array(record.bytes),
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to save FIT backup'));
      });
    } catch {
      await memoryFallbackAdapter.put(record);
    }
  },

  async delete(id: string): Promise<void> {
    try {
      const db = await openVaultDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(FIT_VAULT_STORE_NAME, 'readwrite');
        const store = tx.objectStore(FIT_VAULT_STORE_NAME);
        store.delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to delete FIT backup'));
      });
    } catch {
      await memoryFallbackAdapter.delete(id);
    }
  },
};

function sortNewestFirst<T extends { createdAt: number; startTimestampMs: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return b.startTimestampMs - a.startTimestampMs;
  });
}

function toSummaryRecord(record: FitBackupRecord): FitBackupSummaryRecord {
  const { bytes: _bytes, ...summary } = record;
  return summary;
}

export function buildFitBackupId(session: Pick<FitRideSession, 'serialNumber' | 'startTimestampMs'>): string {
  return `fit_${session.serialNumber >>> 0}_${Math.round(session.startTimestampMs)}`;
}

export function buildIntervalsActivityMetadata(record: Pick<
  FitBackupSummaryRecord,
  'id' | 'routeName' | 'workoutTitle' | 'rideMode' | 'summary'
>): {
  name: string;
  description: string;
  externalId: string;
} {
  const modeLabel =
    record.rideMode === 'stage_race'
      ? 'Stage Race'
      : record.rideMode === 'group_ride'
      ? 'Training Ride'
      : record.rideMode === 'recovered'
      ? 'Recovered Ride'
      : 'Race';

  const cleanRoute = (record.routeName || 'Virtual Ride').replace(/\.gpx$/i, '').trim();
  const cleanWorkoutTitle = (record.workoutTitle || '').trim();
  const km = (record.summary.distanceMeters / 1000).toFixed(1);
  const npPart =
    record.summary.normalizedPowerWatts > 0
      ? ` · NP ${record.summary.normalizedPowerWatts}W`
      : '';
  const avgPart =
    record.summary.avgPowerWatts > 0 ? ` · Avg ${record.summary.avgPowerWatts}W` : '';

  return {
    name: cleanWorkoutTitle || `Chasse Patate — ${cleanRoute}`,
    description: `${modeLabel} · ${km} km${avgPart}${npPart}`,
    externalId: `chasse-patate-${record.id}`,
  };
}

/**
 * Compiles (if needed) and saves a FIT ride into the rolling 5-file local backup vault.
 * Deduplicates by session ID so auto-archive + manual Download .FIT update the same slot.
 * Strictly retains only the 5 most recent FIT backups.
 */
export async function saveFitBackupToVault(
  params: {
    session: FitRideSession;
    rideMode: FitBackupRideMode;
    bytes?: Uint8Array;
    filename?: string;
    summary?: FitSummaryStats;
    createdAt?: number;
  },
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<FitBackupSummaryRecord | null> {
  const { session: rawSession, rideMode } = params;
  if (!rawSession || rawSession.records.length === 0) return null;
  const session = normalizeFitSessionForExport(rawSession);

  const id = buildFitBackupId(session);
  const existing = await adapter.getById(id);

  const bytes = params.bytes ?? encodeFitSessionToBytes(session);
  if (!bytes || bytes.byteLength < 14) return null;

  const filename = params.filename ?? buildFitFilename(session.routeName, session.startTimestampMs);
  const summary =
    params.summary ??
    computeSummaryFromRecords(session.records, {
      startDistanceMeters: 0,
      ftpWatts: session.ftpWatts,
      totalElapsedSecondsOverride: session.totalElapsedSeconds,
      lapCount: (session.manualLapEndIndices?.length || 0) + 1,
    });

  const record: FitBackupRecord = {
    id,
    filename,
    routeName: session.routeName || 'Chasse Patate Ride',
    ...(session.workoutTitle ? { workoutTitle: session.workoutTitle } : {}),
    routeId: session.routeId || 'custom',
    rideMode,
    createdAt: params.createdAt ?? Date.now(),
    startTimestampMs: session.startTimestampMs,
    byteLength: bytes.byteLength,
    summary,
    bytes: new Uint8Array(bytes),
    // Preserve prior upload confirmation if the same session is re-saved (e.g., manual download after upload)
    intervalsUploadStatus: existing?.intervalsUploadStatus ?? 'idle',
    ...(existing?.intervalsActivityId ? { intervalsActivityId: existing.intervalsActivityId } : {}),
    ...(existing?.intervalsActivityUrl ? { intervalsActivityUrl: existing.intervalsActivityUrl } : {}),
    ...(existing?.intervalsUploadedAt ? { intervalsUploadedAt: existing.intervalsUploadedAt } : {}),
    ...(existing?.intervalsLastError ? { intervalsLastError: existing.intervalsLastError } : {}),
    stravaUploadStatus: existing?.stravaUploadStatus ?? 'idle',
    ...(existing?.stravaActivityId ? { stravaActivityId: existing.stravaActivityId } : {}),
    ...(existing?.stravaActivityUrl ? { stravaActivityUrl: existing.stravaActivityUrl } : {}),
    ...(existing?.stravaUploadedAt ? { stravaUploadedAt: existing.stravaUploadedAt } : {}),
    ...(existing?.stravaLastError ? { stravaLastError: existing.stravaLastError } : {}),
  };

  await adapter.put(record);

  // Enforce rolling retention cap of MAX_FIT_BACKUPS (5) newest files
  const allRecords = sortNewestFirst(await adapter.getAll());
  if (allRecords.length > MAX_FIT_BACKUPS) {
    const toEvict = allRecords.slice(MAX_FIT_BACKUPS);
    for (const stale of toEvict) {
      await adapter.delete(stale.id);
    }
  }

  notifyVaultChanged();
  return toSummaryRecord(record);
}

export async function listFitBackups(
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<FitBackupSummaryRecord[]> {
  const all = sortNewestFirst(await adapter.getAll());
  return all.slice(0, MAX_FIT_BACKUPS).map(toSummaryRecord);
}

export async function getFitBackupById(
  id: string,
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<FitBackupRecord | null> {
  if (!id) return null;
  return adapter.getById(id);
}

export async function updateFitBackupUploadState(
  id: string,
  patch: {
    intervalsUploadStatus: IntervalsUploadStatus;
    intervalsActivityId?: string;
    intervalsActivityUrl?: string;
    intervalsUploadedAt?: number;
    intervalsLastError?: string;
  },
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<FitBackupSummaryRecord | null> {
  const existing = await adapter.getById(id);
  if (!existing) return null;

  const updated: FitBackupRecord = {
    ...existing,
    intervalsUploadStatus: patch.intervalsUploadStatus,
    intervalsActivityId: patch.intervalsActivityId ?? existing.intervalsActivityId,
    intervalsActivityUrl: patch.intervalsActivityUrl ?? existing.intervalsActivityUrl,
    intervalsUploadedAt: patch.intervalsUploadedAt ?? existing.intervalsUploadedAt,
    intervalsLastError:
      patch.intervalsUploadStatus === 'uploaded'
        ? undefined
        : patch.intervalsLastError,
  };

  await adapter.put(updated);
  notifyVaultChanged();
  return toSummaryRecord(updated);
}

export async function updateFitBackupStravaUploadState(
  id: string,
  patch: {
    stravaUploadStatus: StravaUploadStatus;
    stravaActivityId?: string;
    stravaActivityUrl?: string;
    stravaUploadedAt?: number;
    stravaLastError?: string;
  },
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<FitBackupSummaryRecord | null> {
  const existing = await adapter.getById(id);
  if (!existing) return null;

  const updated: FitBackupRecord = {
    ...existing,
    stravaUploadStatus: patch.stravaUploadStatus,
    stravaActivityId: patch.stravaActivityId ?? existing.stravaActivityId,
    stravaActivityUrl: patch.stravaActivityUrl ?? existing.stravaActivityUrl,
    stravaUploadedAt: patch.stravaUploadedAt ?? existing.stravaUploadedAt,
    stravaLastError:
      patch.stravaUploadStatus === 'uploaded'
        ? undefined
        : patch.stravaLastError,
  };

  await adapter.put(updated);
  notifyVaultChanged();
  return toSummaryRecord(updated);
}

export async function deleteFitBackup(
  id: string,
  adapter: FitBackupVaultAdapter = indexedDbAdapter
): Promise<void> {
  if (!id) return;
  await adapter.delete(id);
  notifyVaultChanged();
}

export function formatFitByteSize(byteLength: number): string {
  if (byteLength < 1024) return `${byteLength} B`;
  const kb = byteLength / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}
