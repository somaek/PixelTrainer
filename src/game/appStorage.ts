/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { listFitBackups } from './fitBackupVault.ts';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const APP_STORAGE_DB_NAME = 'chasse_patate_app_storage_v1';
export const APP_STORAGE_STORE_NAME = 'kv_store';
export const APP_STORAGE_DB_VERSION = 1;

export const LEGACY_STAGE_RACE_KEYS = [
  'velopixel_stage_race_save_v1',
  'velopixel_stage_race_womens_v1',
] as const;

export const REBUILDABLE_CACHE_KEYS = [
  'velopixel_github_gpx_index_v1',
  'velopixel_osm_place_cache_v1',
  'velopixel_far_terrain_cache_v1',
  'velopixel_route_dem_cache_v1',
  'velopixel_terrarium_tiles_v1',
] as const;

/**
 * Heavy data keys persisted in IndexedDB (fronted by an in-memory write-through cache).
 */
export const HEAVY_STORAGE_KEYS = [
  'velopixel_saved_routes_v1',
  'velopixel_custom_route',
  'velopixel_saved_stage_races_v1',
  'velopixel_stage_race_slots_v1',
  'velopixel_season_slots_v1',
  'velopixel_career_slots_v1',
  'velopixel_saved_rides_v1',
  'velopixel_trainer_race_history_v1',
  'velopixel_fit_backup_v1',
  'velopixel_custom_roster_mens_v1',
  'velopixel_custom_roster_womens_v1',
  'velopixel_custom_team_palettes_mens_v1',
  'velopixel_custom_team_palettes_womens_v1',
  'velopixel_github_gpx_index_v1',
  'velopixel_osm_place_cache_v1',
  'velopixel_far_terrain_cache_v1',
  'velopixel_route_dem_cache_v1',
  'velopixel_terrarium_tiles_v1',
  ...LEGACY_STAGE_RACE_KEYS,
] as const;

/**
 * Tiny scalar preferences and metadata kept in localStorage (< 5 KB total).
 */
export const TINY_SETTINGS_KEYS = [
  'velopixel_tour_division_v1',
  'velopixel_player_rider_v1',
  'velopixel_womens_player_rider_v1',
  'velopixel_stage_team_v1',
  'velopixel_womens_stage_team_v1',
  'velopixel_group_ride_v1',
  'velopixel_womens_group_ride_v1',
  'velopixel_user_power_profile_v1',
  'velopixel_split_race_v2',
  'velopixel_cloud_sync_meta_v1',
] as const;

const HEAVY_KEY_SET = new Set<string>(HEAVY_STORAGE_KEYS);
const LEGACY_STAGE_KEY_SET = new Set<string>(LEGACY_STAGE_RACE_KEYS);
const STAGE_RACE_SLOTS_KEY = 'velopixel_stage_race_slots_v1';

export type AppStorageEngine = 'indexeddb' | 'fallback';

export interface KvRecord {
  key: string;
  value: string;
  updatedAt: number;
}

export type KvBatchOp =
  | { type: 'put'; key: string; value: string; updatedAt: number }
  | { type: 'delete'; key: string };

export interface AppStorageIdbBackend {
  getAll(): Promise<KvRecord[]>;
  applyBatch(ops: KvBatchOp[]): Promise<void>;
}

export interface StorageCategoryUsage {
  id:
    | 'routes-tours'
    | 'career-saves'
    | 'rides-history'
    | 'rosters-caches'
    | 'fit-backups'
    | 'settings';
  label: string;
  bytes: number;
  clearable: boolean;
}

export interface LocalStorageUsageReport {
  engine: AppStorageEngine;
  totalAppBytes: number;
  indexedDbAppBytes: number;
  localStorageBytes: number;
  clearableCacheBytes: number;
  browserUsageBytes?: number;
  browserQuotaBytes?: number;
  categories: StorageCategoryUsage[];
  migratedLegacyCount: number;
  lastWriteError: string | null;
}

export interface InitAppStorageResult {
  engine: AppStorageEngine;
  hydratedKeysCount: number;
  migratedLegacyKeys: string[];
  removedLegacyKeys: string[];
}

export interface AppStorageController {
  readonly heavyStorage: StorageLike;
  readonly hybridStorage: StorageLike;
  init(): Promise<InitAppStorageResult>;
  flushWrites(): Promise<void>;
  getEngine(): AppStorageEngine;
  isInitialized(): boolean;
  getMigratedLegacyCount(): number;
  getLastWriteError(): string | null;
  subscribeWriteErrors(listener: (error: string | null) => void): () => void;
  subscribeWriteActivity(listener: (key: string) => void): () => void;
  inspectUsage(options?: {
    getFitVaultBytes?: () => Promise<number>;
    estimateBrowserStorage?: () => Promise<{ usage?: number; quota?: number } | null>;
  }): Promise<LocalStorageUsageReport>;
  clearRebuildableCaches(): Promise<{ freedBytes: number; clearedKeys: string[] }>;
}

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

export function measureStringBytes(value: string | null | undefined): number {
  if (!value) return 0;
  if (utf8Encoder) {
    return utf8Encoder.encode(value).byteLength;
  }
  return value.length * 2;
}

export function formatStorageBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function isHeavyStorageKey(key: string): boolean {
  return (
    HEAVY_KEY_SET.has(key) ||
    key.startsWith('cp_climate_v1_') ||
    key.startsWith('velopixel_3d_dem_cache_')
  );
}

function getBrowserLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function createBrowserIndexedDbBackend(): AppStorageIdbBackend {
  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDb = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable in this browser context.'));
        return;
      }
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(APP_STORAGE_DB_NAME, APP_STORAGE_DB_VERSION);
      } catch (err) {
        dbPromise = null;
        reject(err instanceof Error ? err : new Error('Failed to open IndexedDB.'));
        return;
      }

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(APP_STORAGE_STORE_NAME)) {
          db.createObjectStore(APP_STORAGE_STORE_NAME, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB app storage.'));
      };

      request.onblocked = () => {
        // Let browser settle or fall back if blocked indefinitely
      };
    });
    return dbPromise;
  };

  return {
    async getAll(): Promise<KvRecord[]> {
      const db = await openDb();
      return await new Promise<KvRecord[]>((resolve, reject) => {
        const tx = db.transaction(APP_STORAGE_STORE_NAME, 'readonly');
        const store = tx.objectStore(APP_STORAGE_STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          resolve(
            rows.filter(
              (row): row is KvRecord =>
                Boolean(
                  row &&
                    typeof row.key === 'string' &&
                    typeof row.value === 'string'
                )
            )
          );
        };
        req.onerror = () =>
          reject(req.error || new Error('Failed to read IndexedDB app storage.'));
      });
    },

    async applyBatch(ops: KvBatchOp[]): Promise<void> {
      if (ops.length === 0) return;
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(APP_STORAGE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(APP_STORAGE_STORE_NAME);
        for (const op of ops) {
          if (op.type === 'put') {
            store.put({
              key: op.key,
              value: op.value,
              updatedAt: op.updatedAt,
            });
          } else {
            store.delete(op.key);
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error || new Error('IndexedDB write transaction failed.'));
        tx.onabort = () =>
          reject(tx.error || new Error('IndexedDB write transaction aborted.'));
      });
    },
  };
}

/**
 * Factory for creating an AppStorageController. Used both for the singleton browser
 * instance and for deterministic unit testing with injected IDB / localStorage mocks.
 */
export function createAppStorageController(options?: {
  idbBackend?: AppStorageIdbBackend | null;
  localStorageRef?: StorageLike | null;
}): AppStorageController {
  const getLocal = (): StorageLike | null =>
    options && 'localStorageRef' in options
      ? options.localStorageRef ?? null
      : getBrowserLocalStorage();

  const idbBackend: AppStorageIdbBackend | null =
    options && 'idbBackend' in options
      ? options.idbBackend ?? null
      : createBrowserIndexedDbBackend();

  const memoryCache = new Map<string, string>();
  const pendingOps = new Map<string, KvBatchOp>();
  const errorListeners = new Set<(error: string | null) => void>();
  const writeActivityListeners = new Set<(key: string) => void>();
  const REBUILDABLE_CACHE_KEY_SET = new Set<string>(REBUILDABLE_CACHE_KEYS);
  const IGNORED_SYNC_ACTIVITY_KEYS = new Set<string>([
    'velopixel_cloud_sync_meta_v1',
    'velopixel_cloud_auto_backup_v1',
    'velopixel_fit_backup_v1',
  ]);

  let engine: AppStorageEngine = 'fallback';
  let initialized = false;
  let initPromise: Promise<InitAppStorageResult> | null = null;
  let flushPromise: Promise<void> | null = null;
  let migratedLegacyCount = 0;
  let lastWriteError: string | null = null;

  const isSyncRelevantKey = (key: string): boolean => {
    if (
      REBUILDABLE_CACHE_KEY_SET.has(key) ||
      IGNORED_SYNC_ACTIVITY_KEYS.has(key) ||
      key.startsWith('cp_climate_v1_') ||
      key.startsWith('velopixel_3d_dem_cache_')
    ) {
      return false;
    }
    return true;
  };

  const notifyWriteActivity = (key: string) => {
    if (!isSyncRelevantKey(key) || writeActivityListeners.size === 0) return;
    for (const listener of writeActivityListeners) {
      try {
        listener(key);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const setWriteError = (msg: string | null) => {
    if (lastWriteError === msg) return;
    lastWriteError = msg;
    for (const listener of errorListeners) {
      try {
        listener(msg);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const scheduleFlush = (): Promise<void> => {
    if (engine !== 'indexeddb' || !idbBackend) {
      pendingOps.clear();
      return Promise.resolve();
    }
    if (flushPromise) return flushPromise;

    flushPromise = (async () => {
      try {
        while (pendingOps.size > 0) {
          const batch = Array.from(pendingOps.values());
          pendingOps.clear();
          try {
            await idbBackend.applyBatch(batch);
            if (lastWriteError !== null) {
              setWriteError(null);
            }
          } catch (err) {
            const msg =
              err instanceof Error
                ? err.message
                : 'IndexedDB storage write failed.';
            setWriteError(msg);
            // Stop retrying failed batch immediately to avoid infinite loop;
            // in-memory state stays intact so active rides are never interrupted.
            break;
          }
        }
      } finally {
        flushPromise = null;
      }
    })();

    return flushPromise;
  };

  const heavyStorage: StorageLike = {
    getItem(key: string): string | null {
      if (engine === 'indexeddb') {
        return memoryCache.has(key) ? memoryCache.get(key)! : null;
      }
      if (memoryCache.has(key)) {
        return memoryCache.get(key)!;
      }
      const ls = getLocal();
      if (!ls) return null;
      try {
        const raw = ls.getItem(key);
        if (raw !== null) {
          memoryCache.set(key, raw);
        }
        return raw;
      } catch {
        return null;
      }
    },

    setItem(key: string, value: string): void {
      memoryCache.set(key, value);
      if (engine === 'indexeddb' && idbBackend) {
        pendingOps.set(key, {
          type: 'put',
          key,
          value,
          updatedAt: Date.now(),
        });
        void scheduleFlush();
        notifyWriteActivity(key);
        return;
      }

      const ls = getLocal();
      if (ls) {
        ls.setItem(key, value);
      }
      notifyWriteActivity(key);
    },

    removeItem(key: string): void {
      memoryCache.delete(key);
      if (engine === 'indexeddb' && idbBackend) {
        pendingOps.set(key, {
          type: 'delete',
          key,
        });
        void scheduleFlush();
        notifyWriteActivity(key);
        return;
      }

      const ls = getLocal();
      if (ls) {
        try {
          if (typeof ls.removeItem === 'function') {
            ls.removeItem(key);
          } else {
            ls.setItem(key, '');
          }
        } catch {
          // Ignore removal failure
        }
      }
      notifyWriteActivity(key);
    },
  };

  const hybridStorage: StorageLike = {
    getItem(key: string): string | null {
      if (isHeavyStorageKey(key)) {
        return heavyStorage.getItem(key);
      }
      const ls = getLocal();
      if (!ls) return null;
      try {
        return ls.getItem(key);
      } catch {
        return null;
      }
    },

    setItem(key: string, value: string): void {
      if (isHeavyStorageKey(key)) {
        heavyStorage.setItem(key, value);
        return;
      }
      const ls = getLocal();
      if (ls) {
        ls.setItem(key, value);
      }
      notifyWriteActivity(key);
    },

    removeItem(key: string): void {
      if (isHeavyStorageKey(key)) {
        heavyStorage.removeItem?.(key);
        return;
      }
      const ls = getLocal();
      if (ls) {
        try {
          if (typeof ls.removeItem === 'function') {
            ls.removeItem(key);
          } else {
            ls.setItem(key, '');
          }
        } catch {
          // Ignore removal failure
        }
      }
      notifyWriteActivity(key);
    },
  };

  const removeFromLocalStorageSafe = (ls: StorageLike, key: string) => {
    try {
      if (typeof ls.removeItem === 'function') {
        ls.removeItem(key);
      } else {
        ls.setItem(key, '');
      }
    } catch {
      // Ignore cleanup failure
    }
  };

  const init = (): Promise<InitAppStorageResult> => {
    if (initPromise) return initPromise;

    initPromise = (async (): Promise<InitAppStorageResult> => {
      const ls = getLocal();

      if (!idbBackend) {
        engine = 'fallback';
        initialized = true;
        return {
          engine,
          hydratedKeysCount: memoryCache.size,
          migratedLegacyKeys: [],
          removedLegacyKeys: [],
        };
      }

      try {
        // 1. Hydrate existing IndexedDB entries into the in-memory cache
        const rows = await idbBackend.getAll();
        for (const row of rows) {
          memoryCache.set(row.key, row.value);
        }

        // 2. Scan localStorage for heavy keys that need one-time migration & cleanup
        const migrationOps: KvBatchOp[] = [];
        const migratedLegacyKeys: string[] = [];
        const keysToRemoveFromLocalStorage: string[] = [];

        if (ls) {
          const hasSlotsInIdb = memoryCache.has(STAGE_RACE_SLOTS_KEY);
          let hasSlotsInLocal = false;
          try {
            const rawSlots = ls.getItem(STAGE_RACE_SLOTS_KEY);
            hasSlotsInLocal = rawSlots !== null && rawSlots.length > 0;
          } catch {
            hasSlotsInLocal = false;
          }
          const hasUnifiedSlots = hasSlotsInIdb || hasSlotsInLocal;
          const now = Date.now();

          for (const key of HEAVY_STORAGE_KEYS) {
            let localValue: string | null = null;
            try {
              localValue = ls.getItem(key);
            } catch {
              localValue = null;
            }

            if (localValue === null) {
              // If unified slots already exist in IDB, also clean any lingering legacy duplicate keys in IDB
              if (hasUnifiedSlots && LEGACY_STAGE_KEY_SET.has(key) && memoryCache.has(key)) {
                migrationOps.push({ type: 'delete', key });
                memoryCache.delete(key);
              }
              continue;
            }

            // Redundant legacy stage-race duplicate when unified 3-slot key already exists
            if (hasUnifiedSlots && LEGACY_STAGE_KEY_SET.has(key)) {
              if (memoryCache.has(key)) {
                migrationOps.push({ type: 'delete', key });
                memoryCache.delete(key);
              }
              keysToRemoveFromLocalStorage.push(key);
              continue;
            }

            // Never overwrite an already-persisted IndexedDB value with a stale localStorage copy
            if (!memoryCache.has(key)) {
              migrationOps.push({
                type: 'put',
                key,
                value: localValue,
                updatedAt: now,
              });
              migratedLegacyKeys.push(key);
            }
            keysToRemoveFromLocalStorage.push(key);
          }

          // 3. Commit all migrated entries in a single atomic transaction BEFORE clearing localStorage
          if (migrationOps.length > 0) {
            await idbBackend.applyBatch(migrationOps);
            for (const op of migrationOps) {
              if (op.type === 'put') {
                memoryCache.set(op.key, op.value);
              } else {
                memoryCache.delete(op.key);
              }
            }
          }

          // 4. Only after IDB commit succeeds, remove bulky migrated keys from localStorage
          for (const key of keysToRemoveFromLocalStorage) {
            removeFromLocalStorageSafe(ls, key);
          }
        }

        engine = 'indexeddb';
        initialized = true;
        migratedLegacyCount = migratedLegacyKeys.length;
        setWriteError(null);

        return {
          engine,
          hydratedKeysCount: memoryCache.size,
          migratedLegacyKeys,
          removedLegacyKeys: keysToRemoveFromLocalStorage,
        };
      } catch (err) {
        // Graceful fallback to localStorage if IndexedDB is blocked or migration commit failed.
        // Importantly, localStorage keys were NOT deleted because commit failed.
        engine = 'fallback';
        initialized = true;
        const msg =
          err instanceof Error ? err.message : 'IndexedDB unavailable; using localStorage fallback.';
        setWriteError(msg);
        return {
          engine,
          hydratedKeysCount: memoryCache.size,
          migratedLegacyKeys: [],
          removedLegacyKeys: [],
        };
      }
    })();

    return initPromise;
  };

  const flushWrites = async (): Promise<void> => {
    if (flushPromise) {
      await flushPromise;
    }
    if (pendingOps.size > 0 && engine === 'indexeddb' && idbBackend) {
      await scheduleFlush();
    }
  };

  const measureHeavyKeyBytes = (key: string): number => {
    return measureStringBytes(heavyStorage.getItem(key));
  };

  const measureLocalKeyBytes = (key: string): number => {
    const ls = getLocal();
    if (!ls) return 0;
    try {
      return measureStringBytes(ls.getItem(key));
    } catch {
      return 0;
    }
  };

  const inspectUsage: AppStorageController['inspectUsage'] = async (inspectOpts) => {
    const routesToursBytes =
      measureHeavyKeyBytes('velopixel_saved_routes_v1') +
      measureHeavyKeyBytes('velopixel_custom_route') +
      measureHeavyKeyBytes('velopixel_saved_stage_races_v1');

    const careerSavesBytes =
      measureHeavyKeyBytes('velopixel_stage_race_slots_v1') +
      measureHeavyKeyBytes('velopixel_season_slots_v1') +
      measureHeavyKeyBytes('velopixel_career_slots_v1') +
      measureHeavyKeyBytes('velopixel_stage_race_save_v1') +
      measureHeavyKeyBytes('velopixel_stage_race_womens_v1');

    const ridesHistoryBytes =
      measureHeavyKeyBytes('velopixel_saved_rides_v1') +
      measureHeavyKeyBytes('velopixel_trainer_race_history_v1');

    const rostersBytes =
      measureHeavyKeyBytes('velopixel_custom_roster_mens_v1') +
      measureHeavyKeyBytes('velopixel_custom_roster_womens_v1') +
      measureHeavyKeyBytes('velopixel_custom_team_palettes_mens_v1') +
      measureHeavyKeyBytes('velopixel_custom_team_palettes_womens_v1');

    const clearableCacheBytes = REBUILDABLE_CACHE_KEYS.reduce((sum, key) => {
      const heavyBytes = measureHeavyKeyBytes(key);
      // In fallback mode, heavyBytes already reads localStorage; avoid double-counting
      const extraLocalBytes = engine === 'indexeddb' ? measureLocalKeyBytes(key) : 0;
      return sum + heavyBytes + extraLocalBytes;
    }, 0);

    const liveFitBackupBytes = measureHeavyKeyBytes('velopixel_fit_backup_v1');

    let fitVaultBytes = 0;
    try {
      if (inspectOpts?.getFitVaultBytes) {
        fitVaultBytes = await inspectOpts.getFitVaultBytes();
      } else {
        const backups = await listFitBackups();
        fitVaultBytes = backups.reduce(
          (sum, b) => sum + (Number.isFinite(b.byteLength) ? b.byteLength : 0),
          0
        );
      }
    } catch {
      fitVaultBytes = 0;
    }

    const fitBackupsTotalBytes = liveFitBackupBytes + fitVaultBytes;

    const settingsBytes = TINY_SETTINGS_KEYS.reduce(
      (sum, key) => sum + measureLocalKeyBytes(key),
      0
    );

    const categories: StorageCategoryUsage[] = [
      {
        id: 'routes-tours',
        label: 'Custom Routes & Tours',
        bytes: routesToursBytes,
        clearable: false,
      },
      {
        id: 'career-saves',
        label: 'Stage Race, Season & Career Saves',
        bytes: careerSavesBytes,
        clearable: false,
      },
      {
        id: 'rides-history',
        label: 'Saved Rides & Race History',
        bytes: ridesHistoryBytes,
        clearable: false,
      },
      {
        id: 'rosters-caches',
        label: 'Custom Rosters & Caches',
        bytes: rostersBytes + clearableCacheBytes,
        clearable: clearableCacheBytes > 0,
      },
      {
        id: 'fit-backups',
        label: '.FIT Vault & Live Backup',
        bytes: fitBackupsTotalBytes,
        clearable: false,
      },
      {
        id: 'settings',
        label: 'Settings (localStorage)',
        bytes: settingsBytes,
        clearable: false,
      },
    ];

    const heavyKvBytes =
      routesToursBytes +
      careerSavesBytes +
      ridesHistoryBytes +
      rostersBytes +
      clearableCacheBytes +
      liveFitBackupBytes;

    const indexedDbAppBytes =
      engine === 'indexeddb' ? heavyKvBytes + fitVaultBytes : fitVaultBytes;
    const localStorageBytes =
      engine === 'indexeddb' ? settingsBytes : heavyKvBytes + settingsBytes;
    const totalAppBytes = heavyKvBytes + fitVaultBytes + settingsBytes;

    let browserUsageBytes: number | undefined;
    let browserQuotaBytes: number | undefined;
    try {
      const estimate = inspectOpts?.estimateBrowserStorage
        ? await inspectOpts.estimateBrowserStorage()
        : typeof navigator !== 'undefined' &&
          navigator.storage &&
          typeof navigator.storage.estimate === 'function'
        ? await navigator.storage.estimate()
        : null;
      if (estimate) {
        if (typeof estimate.usage === 'number' && Number.isFinite(estimate.usage)) {
          browserUsageBytes = estimate.usage;
        }
        if (typeof estimate.quota === 'number' && Number.isFinite(estimate.quota)) {
          browserQuotaBytes = estimate.quota;
        }
      }
    } catch {
      // StorageManager.estimate() unavailable
    }

    return {
      engine,
      totalAppBytes,
      indexedDbAppBytes,
      localStorageBytes,
      clearableCacheBytes,
      ...(browserUsageBytes !== undefined ? { browserUsageBytes } : {}),
      ...(browserQuotaBytes !== undefined ? { browserQuotaBytes } : {}),
      categories,
      migratedLegacyCount,
      lastWriteError,
    };
  };

  const clearRebuildableCaches: AppStorageController['clearRebuildableCaches'] =
    async () => {
      const ls = getLocal();
      let freedBytes = 0;
      const clearedKeys: string[] = [];

      for (const key of REBUILDABLE_CACHE_KEYS) {
        const heavyBytes = measureHeavyKeyBytes(key);
        const extraLocalBytes = engine === 'indexeddb' ? measureLocalKeyBytes(key) : 0;
        const totalKeyBytes = heavyBytes + extraLocalBytes;
        if (totalKeyBytes > 0) {
          freedBytes += totalKeyBytes;
          clearedKeys.push(key);
        }
        heavyStorage.removeItem?.(key);
        if (ls && engine === 'indexeddb') {
          removeFromLocalStorageSafe(ls, key);
        }
      }

      await flushWrites();
      return { freedBytes, clearedKeys };
    };

  return {
    heavyStorage,
    hybridStorage,
    init,
    flushWrites,
    getEngine: () => engine,
    isInitialized: () => initialized,
    getMigratedLegacyCount: () => migratedLegacyCount,
    getLastWriteError: () => lastWriteError,
    subscribeWriteErrors(listener: (error: string | null) => void): () => void {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },
    subscribeWriteActivity(listener: (key: string) => void): () => void {
      writeActivityListeners.add(listener);
      return () => {
        writeActivityListeners.delete(listener);
      };
    },
    inspectUsage,
    clearRebuildableCaches,
  };
}

export const defaultAppStorage = createAppStorageController();

export const appHeavyStorage: StorageLike = defaultAppStorage.heavyStorage;
export const appHybridStorage: StorageLike = defaultAppStorage.hybridStorage;

export function initAppStorage(): Promise<InitAppStorageResult> {
  return defaultAppStorage.init();
}

export function flushAppStorageWrites(): Promise<void> {
  return defaultAppStorage.flushWrites();
}

export function subscribeAppStorageWrites(listener: (key: string) => void): () => void {
  return defaultAppStorage.subscribeWriteActivity(listener);
}

export function inspectLocalStorageUsage(): Promise<LocalStorageUsageReport> {
  return defaultAppStorage.inspectUsage();
}

export function clearRebuildableAppCaches(): Promise<{
  freedBytes: number;
  clearedKeys: string[];
}> {
  return defaultAppStorage.clearRebuildableCaches();
}

let lifecycleHooksRegistered = false;

/**
 * Registers best-effort flush triggers on pagehide and tab backgrounding so
 * queued IndexedDB transactions commit cleanly before tab unload.
 */
export function registerAppStorageLifecycleHooks(): void {
  if (lifecycleHooksRegistered || typeof window === 'undefined') return;
  lifecycleHooksRegistered = true;

  window.addEventListener('pagehide', () => {
    void flushAppStorageWrites();
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushAppStorageWrites();
      }
    });
  }
}
