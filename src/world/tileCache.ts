/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Tiny promise-based IndexedDB raw ArrayBuffer tile cache (`chasse-patate-tiles-v1`)
 * keyed by `dem/{z}/{x}/{y}` and `mvt/{z}/{x}/{y}` with an LRU entry cap (~1,500 tiles)
 * so repeat rides and offline Electron builds stream locally without hitting the network.
 */

export const TILE_CACHE_DB_NAME = 'chasse-patate-tiles-v1';
export const TILE_CACHE_STORE_NAME = 'tiles';
export const TILE_CACHE_DB_VERSION = 1;
export const TILE_CACHE_MAX_ENTRIES = 1500;
const PRUNE_BATCH_TARGET = 1350;
const PRUNE_CHECK_INTERVAL = 24;

interface StoredTileRecord {
  key: string;
  data: ArrayBuffer;
  ts: number;
}

export function makeDemTileKey(z: number, x: number, y: number): string {
  return `dem/${z}/${x}/${y}`;
}

export function makeMvtTileKey(z: number, x: number, y: number): string {
  return `mvt/${z}/${x}/${y}`;
}

export function makeSatTileKey(z: number, x: number, y: number): string {
  return `sat/${z}/${x}/${y}`;
}

/**
 * Rounds coordinates to 0.25-degree buckets (`climate/{latBucket}/{lonBucket}`)
 * so nearby or repeat routes reuse cached Open-Meteo climate summaries offline.
 */
export function makeClimateCacheKey(lat: number, lon: number): string {
  const latBucket = (Math.round(lat * 4) / 4).toFixed(2);
  const lonBucket = (Math.round(lon * 4) / 4).toFixed(2);
  return `climate/${latBucket}/${lonBucket}`;
}

export class TileCache {
  private readonly dbName: string;
  private readonly maxEntries: number;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private writesSincePrune = 0;
  private pruningInFlight = false;

  constructor(dbName = TILE_CACHE_DB_NAME, maxEntries = TILE_CACHE_MAX_ENTRIES) {
    this.dbName = dbName;
    this.maxEntries = Math.max(16, Math.floor(maxEntries));
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (this.dbPromise) return this.dbPromise;

    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(this.dbName, TILE_CACHE_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(TILE_CACHE_STORE_NAME)) {
            const store = db.createObjectStore(TILE_CACHE_STORE_NAME, { keyPath: 'key' });
            store.createIndex('ts', 'ts', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          this.dbPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          resolve(null);
        };
      } catch {
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  public async get(key: string): Promise<ArrayBuffer | null> {
    const db = await this.openDb();
    if (!db) return null;

    return new Promise<ArrayBuffer | null>((resolve) => {
      try {
        const tx = db.transaction(TILE_CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(TILE_CACHE_STORE_NAME);
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as StoredTileRecord | undefined;
          if (rec && rec.data instanceof ArrayBuffer) {
            resolve(rec.data);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  public async put(key: string, data: ArrayBuffer): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    // Clone the ArrayBuffer slice if needed so caller transfers never detach stored bytes
    const copy = data.slice(0);
    const record: StoredTileRecord = {
      key,
      data: copy,
      ts: Date.now(),
    };

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(TILE_CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(TILE_CACHE_STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });

    this.writesSincePrune++;
    if (this.writesSincePrune >= PRUNE_CHECK_INTERVAL && !this.pruningInFlight) {
      this.writesSincePrune = 0;
      void this.pruneOldestIfNeeded(db);
    }
  }

  public async count(): Promise<number> {
    const db = await this.openDb();
    if (!db) return 0;

    return new Promise<number>((resolve) => {
      try {
        const tx = db.transaction(TILE_CACHE_STORE_NAME, 'readonly');
        const store = tx.objectStore(TILE_CACHE_STORE_NAME);
        const req = store.count();
        req.onsuccess = () => resolve(typeof req.result === 'number' ? req.result : 0);
        req.onerror = () => resolve(0);
      } catch {
        resolve(0);
      }
    });
  }

  public async clear(): Promise<void> {
    const db = await this.openDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(TILE_CACHE_STORE_NAME, 'readwrite');
        tx.objectStore(TILE_CACHE_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  private async pruneOldestIfNeeded(db: IDBDatabase): Promise<void> {
    if (this.pruningInFlight) return;
    this.pruningInFlight = true;
    try {
      const total = await this.count();
      if (total <= this.maxEntries) return;

      const targetCount = Math.min(this.maxEntries, PRUNE_BATCH_TARGET);
      const toDelete = Math.max(1, total - targetCount);

      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(TILE_CACHE_STORE_NAME, 'readwrite');
          const store = tx.objectStore(TILE_CACHE_STORE_NAME);
          const index = store.index('ts');
          let deleted = 0;
          const cursorReq = index.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor || deleted >= toDelete) {
              return;
            }
            cursor.delete();
            deleted++;
            cursor.continue();
          };
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    } finally {
      this.pruningInFlight = false;
    }
  }
}

export const sharedTileCache = new TileCache();
