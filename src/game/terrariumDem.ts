/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { appHeavyStorage, type StorageLike } from './appStorage.ts';

export const TERRARIUM_TILE_SIZE = 256;
export const TERRARIUM_DEFAULT_ZOOM = 12;
export const TERRARIUM_MAX_CONCURRENT = 6;
export const TERRARIUM_TILE_TIMEOUT_MS = 5000;
export const TERRARIUM_TILE_MEMORY_LRU_MAX = 256;
export const TERRARIUM_TILE_IDB_CACHE_KEY = 'velopixel_terrarium_tiles_v1';

const TERRARIUM_TILE_IDB_LRU_MAX = 18;
const TERRARIUM_TILE_IDB_MAX_CHARS = 3_400_000;
const TERRARIUM_IDB_FLUSH_DELAY_MS = 250;
const TERRARIUM_INVALID_INT16 = -32768;

export interface TerrariumTileCoord {
  z: number;
  x: number;
  y: number;
}

export interface TerrariumPrefetchOptions {
  signal?: AbortSignal;
  isCancelled?: () => boolean;
  onProgress?: (completed: number, total: number) => void;
  maxConcurrent?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
}

export interface TerrariumPrefetchResult {
  requested: number;
  loaded: number;
  failed: number;
  cancelled: boolean;
}

export type TerrariumTileFetcher = (
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<Uint8ClampedArray | null>;

export interface TerrariumDemCacheOptions {
  maxMemoryEntries?: number;
  maxIdbEntries?: number;
  maxConcurrent?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetcher?: TerrariumTileFetcher;
  storage?: StorageLike | null;
  storageKey?: string;
}

interface PersistedTileEntry {
  k: string;
  b64: string;
  ts: number;
}

interface PersistedTileStore {
  v: 1;
  entries: PersistedTileEntry[];
}

// Single reusable 256x256 scratch canvas for zero-allocation Terrarium PNG pixel reads
let scratchTileCanvas: HTMLCanvasElement | null = null;
let scratchTileCtx: CanvasRenderingContext2D | null = null;

function getScratchTileContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!scratchTileCanvas) {
    scratchTileCanvas = document.createElement('canvas');
    scratchTileCanvas.width = TERRARIUM_TILE_SIZE;
    scratchTileCanvas.height = TERRARIUM_TILE_SIZE;
    scratchTileCtx = scratchTileCanvas.getContext('2d', { willReadFrequently: true });
  }
  return scratchTileCtx;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function terrariumTileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}

export function terrariumTileUrl(z: number, x: number, y: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
}

export function latLonToWorldTileCoords(
  lat: number,
  lon: number,
  zoom: number
): { xFloat: number; yFloat: number } {
  const n = 1 << zoom;
  const clampedLat = clamp(lat, -85.0511, 85.0511);
  const latRad = (clampedLat * Math.PI) / 180;
  const xFloat = ((lon + 180) / 360) * n;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { xFloat, yFloat };
}

export function latLonToTilePixel(
  lat: number,
  lon: number,
  zoom: number
): { tx: number; ty: number; px: number; py: number } {
  const n = 1 << zoom;
  const { xFloat, yFloat } = latLonToWorldTileCoords(lat, lon, zoom);

  const tx = ((Math.floor(xFloat) % n) + n) % n;
  const ty = clamp(Math.floor(yFloat), 0, n - 1);
  const px = clamp((xFloat - Math.floor(xFloat)) * TERRARIUM_TILE_SIZE, 0, TERRARIUM_TILE_SIZE - 1.001);
  const py = clamp((yFloat - Math.floor(yFloat)) * TERRARIUM_TILE_SIZE, 0, TERRARIUM_TILE_SIZE - 1.001);
  return { tx, ty, px, py };
}

/**
 * Decodes an AWS Mapzen Terrarium RGB pixel into elevation in meters ASL:
 *   elevation = (R * 256) + G + (B / 256) - 32768
 */
export function decodeTerrariumPixel(data: Uint8ClampedArray, idx: number): number {
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  const elev = r * 256 + g + b / 256 - 32768;
  if (!Number.isFinite(elev) || elev < -500 || elev > 9000) {
    return NaN;
  }
  return elev;
}

/**
 * Encodes an elevation in meters ASL into AWS Terrarium RGB bytes (helpful for tests & diagnostics).
 */
export function encodeTerrariumMetersToRgb(elevMeters: number): [number, number, number] {
  const shifted = clamp(elevMeters + 32768, 0, 65535.996);
  const r = Math.floor(shifted / 256);
  const rem = shifted - r * 256;
  const g = Math.floor(rem);
  const b = Math.round((rem - g) * 256);
  return [
    clamp(r, 0, 255),
    clamp(g + (b >= 256 ? 1 : 0), 0, 255),
    b >= 256 ? 0 : clamp(b, 0, 255),
  ];
}

/**
 * Decodes a 256x256 RGBA Terrarium tile buffer once into a 65536-element Float32Array of meters ASL.
 */
export function decodeTerrariumRgbaToElevations(data: Uint8ClampedArray): Float32Array {
  const pixelCount = TERRARIUM_TILE_SIZE * TERRARIUM_TILE_SIZE;
  const out = new Float32Array(pixelCount);
  const maxPixels = Math.min(pixelCount, Math.floor(data.length / 4));
  for (let i = 0; i < maxPixels; i++) {
    out[i] = decodeTerrariumPixel(data, i * 4);
  }
  for (let i = maxPixels; i < pixelCount; i++) {
    out[i] = NaN;
  }
  return out;
}

/**
 * Bilinearly samples elevation (meters ASL) from an RGBA Terrarium tile pixel buffer.
 */
export function sampleTerrariumPixelsBilinear(
  data: Uint8ClampedArray,
  px: number,
  py: number
): number {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(TERRARIUM_TILE_SIZE - 1, x0 + 1);
  const y1 = Math.min(TERRARIUM_TILE_SIZE - 1, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;

  const e00 = decodeTerrariumPixel(data, (y0 * TERRARIUM_TILE_SIZE + x0) * 4);
  const e10 = decodeTerrariumPixel(data, (y0 * TERRARIUM_TILE_SIZE + x1) * 4);
  const e01 = decodeTerrariumPixel(data, (y1 * TERRARIUM_TILE_SIZE + x0) * 4);
  const e11 = decodeTerrariumPixel(data, (y1 * TERRARIUM_TILE_SIZE + x1) * 4);

  if (Number.isFinite(e00) && Number.isFinite(e10) && Number.isFinite(e01) && Number.isFinite(e11)) {
    const top = e00 * (1 - fx) + e10 * fx;
    const bot = e01 * (1 - fx) + e11 * fx;
    return top * (1 - fy) + bot * fy;
  }
  let sum = 0;
  let valid = 0;
  if (Number.isFinite(e00)) { sum += e00; valid++; }
  if (Number.isFinite(e10)) { sum += e10; valid++; }
  if (Number.isFinite(e01)) { sum += e01; valid++; }
  if (Number.isFinite(e11)) { sum += e11; valid++; }
  return valid > 0 ? sum / valid : NaN;
}

/**
 * Bilinearly samples elevation (meters ASL) from a decoded 256x256 Float32Array elevation grid.
 */
export function sampleTerrariumGridBilinear(
  elevations: Float32Array,
  px: number,
  py: number
): number {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(TERRARIUM_TILE_SIZE - 1, x0 + 1);
  const y1 = Math.min(TERRARIUM_TILE_SIZE - 1, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;

  const e00 = elevations[y0 * TERRARIUM_TILE_SIZE + x0];
  const e10 = elevations[y0 * TERRARIUM_TILE_SIZE + x1];
  const e01 = elevations[y1 * TERRARIUM_TILE_SIZE + x0];
  const e11 = elevations[y1 * TERRARIUM_TILE_SIZE + x1];

  if (Number.isFinite(e00) && Number.isFinite(e10) && Number.isFinite(e01) && Number.isFinite(e11)) {
    const top = e00 * (1 - fx) + e10 * fx;
    const bot = e01 * (1 - fx) + e11 * fx;
    return top * (1 - fy) + bot * fy;
  }
  let sum = 0;
  let valid = 0;
  if (Number.isFinite(e00)) { sum += e00; valid++; }
  if (Number.isFinite(e10)) { sum += e10; valid++; }
  if (Number.isFinite(e01)) { sum += e01; valid++; }
  if (Number.isFinite(e11)) { sum += e11; valid++; }
  return valid > 0 ? sum / valid : NaN;
}

function encodeUint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      const sub = bytes.subarray(i, Math.min(bytes.length, i + chunk));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return '';
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(0);
}

function encodeTileElevationsToBase64(elevs: Float32Array): string {
  const int16 = new Int16Array(elevs.length);
  for (let i = 0; i < elevs.length; i++) {
    const v = elevs[i];
    if (!Number.isFinite(v)) {
      int16[i] = TERRARIUM_INVALID_INT16;
    } else {
      // 0.25m quantization covers [-8191m .. +8191m] while halving storage footprint
      const q = Math.round(clamp(v, -8000, 8190) * 4);
      int16[i] = q === TERRARIUM_INVALID_INT16 ? TERRARIUM_INVALID_INT16 + 1 : q;
    }
  }
  return encodeUint8ToBase64(new Uint8Array(int16.buffer));
}

function decodeBase64ToTileElevations(b64: string): Float32Array | null {
  try {
    const expectedLen = TERRARIUM_TILE_SIZE * TERRARIUM_TILE_SIZE;
    const bytes = decodeBase64ToUint8(b64);
    if (bytes.byteLength !== expectedLen * 2) return null;
    const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, expectedLen);
    const out = new Float32Array(expectedLen);
    for (let i = 0; i < expectedLen; i++) {
      const q = int16[i];
      out[i] = q === TERRARIUM_INVALID_INT16 ? NaN : q * 0.25;
    }
    return out;
  } catch {
    return null;
  }
}

function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      globalThis.clearTimeout(timer);
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function fetchTerrariumTilePixels(
  url: string,
  timeoutMs = TERRARIUM_TILE_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<Uint8ClampedArray | null> {
  if (signal?.aborted || typeof Image === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const finish = (pixels: Uint8ClampedArray | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      img.onload = null;
      img.onerror = null;
      resolve(pixels);
    };

    const onAbort = () => finish(null);
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = globalThis.setTimeout(() => {
      finish(null);
    }, timeoutMs);

    img.onload = () => {
      try {
        const ctx = getScratchTileContext();
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, TERRARIUM_TILE_SIZE, TERRARIUM_TILE_SIZE);
        ctx.drawImage(img, 0, 0, TERRARIUM_TILE_SIZE, TERRARIUM_TILE_SIZE);
        const imageData = ctx.getImageData(0, 0, TERRARIUM_TILE_SIZE, TERRARIUM_TILE_SIZE);
        finish(new Uint8ClampedArray(imageData.data));
      } catch {
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = url;
  });
}

/**
 * Shared deduplicated AWS Terrarium DEM tile cache with bounded parallel fetches,
 * per-tile timeout, in-memory LRU, and compact IndexedDB persistence via `appHeavyStorage`.
 */
export class TerrariumDemCache {
  private readonly memoryLru = new Map<string, Float32Array>();
  private readonly inflight = new Map<string, Promise<Float32Array | null>>();
  private readonly maxMemoryEntries: number;
  private readonly maxIdbEntries: number;
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly fetcher: TerrariumTileFetcher;
  private readonly storage: StorageLike | null;
  private readonly storageKey: string;
  private idbHydrated = false;
  private idbFlushTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private persistedOrder = new Map<string, PersistedTileEntry>();

  constructor(options: TerrariumDemCacheOptions = {}) {
    this.maxMemoryEntries = Math.max(8, Math.floor(options.maxMemoryEntries ?? TERRARIUM_TILE_MEMORY_LRU_MAX));
    this.maxIdbEntries = Math.max(0, Math.floor(options.maxIdbEntries ?? TERRARIUM_TILE_IDB_LRU_MAX));
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? TERRARIUM_MAX_CONCURRENT));
    this.timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? TERRARIUM_TILE_TIMEOUT_MS));
    this.maxRetries = Math.max(0, Math.floor(options.maxRetries ?? 1));
    this.retryDelayMs = Math.max(0, Math.floor(options.retryDelayMs ?? 200));
    this.fetcher = options.fetcher ?? fetchTerrariumTilePixels;
    this.storage = options.storage === undefined ? appHeavyStorage : options.storage;
    this.storageKey = options.storageKey ?? TERRARIUM_TILE_IDB_CACHE_KEY;
  }

  private ensureIdbHydrated(): void {
    if (this.idbHydrated || !this.storage || this.maxIdbEntries <= 0) return;
    this.idbHydrated = true;
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedTileStore>;
      if (parsed.v !== 1 || !Array.isArray(parsed.entries)) return;
      for (let i = 0; i < parsed.entries.length; i++) {
        const entry = parsed.entries[i];
        if (entry && typeof entry.k === 'string' && typeof entry.b64 === 'string') {
          this.persistedOrder.set(entry.k, {
            k: entry.k,
            b64: entry.b64,
            ts: typeof entry.ts === 'number' ? entry.ts : Date.now(),
          });
        }
      }
    } catch {
      // Ignore malformed cache entries
    }
  }

  private putMemoryLru(key: string, grid: Float32Array): void {
    if (this.memoryLru.has(key)) {
      this.memoryLru.delete(key);
    }
    this.memoryLru.set(key, grid);
    while (this.memoryLru.size > this.maxMemoryEntries) {
      const oldest = this.memoryLru.keys().next().value;
      if (oldest === undefined) break;
      this.memoryLru.delete(oldest);
    }
  }

  private scheduleIdbPersist(key: string, grid: Float32Array): void {
    if (!this.storage || this.maxIdbEntries <= 0) return;
    this.ensureIdbHydrated();

    // Prioritize persisting Z12 tiles (used by both route DEM alignment and Tier 1 3D hills)
    if (!key.startsWith(`${TERRARIUM_DEFAULT_ZOOM}/`) && this.persistedOrder.size >= this.maxIdbEntries) {
      return;
    }

    const b64 = encodeTileElevationsToBase64(grid);
    if (!b64) return;
    if (this.persistedOrder.has(key)) {
      this.persistedOrder.delete(key);
    }
    this.persistedOrder.set(key, { k: key, b64, ts: Date.now() });

    while (this.persistedOrder.size > this.maxIdbEntries) {
      const oldest = this.persistedOrder.keys().next().value;
      if (oldest === undefined) break;
      this.persistedOrder.delete(oldest);
    }

    if (this.idbFlushTimer !== null) return;
    this.idbFlushTimer = globalThis.setTimeout(() => {
      this.idbFlushTimer = null;
      this.flushIdbNow();
    }, TERRARIUM_IDB_FLUSH_DELAY_MS);
  }

  public flushIdbNow(): void {
    if (!this.storage || this.maxIdbEntries <= 0) return;
    if (this.idbFlushTimer !== null) {
      globalThis.clearTimeout(this.idbFlushTimer);
      this.idbFlushTimer = null;
    }
    try {
      const entries = Array.from(this.persistedOrder.values());
      while (entries.length > 0) {
        const payload: PersistedTileStore = { v: 1, entries };
        const serialized = JSON.stringify(payload);
        if (serialized.length <= TERRARIUM_TILE_IDB_MAX_CHARS) {
          this.storage.setItem(this.storageKey, serialized);
          return;
        }
        entries.shift();
      }
    } catch {
      // Non-fatal: cache write failure must never interrupt race launch or rendering
    }
  }

  /**
   * Synchronously looks up a decoded tile grid from memory LRU (or lazily hydrates from IndexedDB).
   */
  public getTile(z: number, x: number, y: number): Float32Array | null {
    const key = terrariumTileKey(z, x, y);
    const mem = this.memoryLru.get(key);
    if (mem) {
      // Refresh LRU recency
      this.memoryLru.delete(key);
      this.memoryLru.set(key, mem);
      return mem;
    }

    this.ensureIdbHydrated();
    const persisted = this.persistedOrder.get(key);
    if (persisted) {
      const decoded = decodeBase64ToTileElevations(persisted.b64);
      if (decoded) {
        this.putMemoryLru(key, decoded);
        // Touch recency in persisted map
        this.persistedOrder.delete(key);
        this.persistedOrder.set(key, { ...persisted, ts: Date.now() });
        return decoded;
      }
      this.persistedOrder.delete(key);
    }
    return null;
  }

  public hasTile(z: number, x: number, y: number): boolean {
    return this.getTile(z, x, y) !== null;
  }

  /**
   * Deduplicated bounded-concurrency prefetch for a list of Terrarium tile coordinates.
   */
  public async prefetchTiles(
    coords: ReadonlyArray<TerrariumTileCoord>,
    options: TerrariumPrefetchOptions = {}
  ): Promise<TerrariumPrefetchResult> {
    const signal = options.signal;
    const isCancelled = (): boolean => Boolean(signal?.aborted || options.isCancelled?.());
    const maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent ?? this.maxConcurrent));
    const timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? this.timeoutMs));
    const maxRetries = Math.max(0, Math.floor(options.maxRetries ?? this.maxRetries));
    const retryDelayMs = Math.max(0, Math.floor(options.retryDelayMs ?? this.retryDelayMs));

    const uniqueMap = new Map<string, TerrariumTileCoord>();
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      const key = terrariumTileKey(c.z, c.x, c.y);
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, c);
      }
    }

    const total = uniqueMap.size;
    if (total === 0) {
      options.onProgress?.(1, 1);
      return { requested: 0, loaded: 0, failed: 0, cancelled: false };
    }

    let completed = 0;
    let loaded = 0;
    let failed = 0;
    const toFetch: Array<{ key: string; coord: TerrariumTileCoord }> = [];
    const waitExisting: Array<Promise<void>> = [];

    for (const [key, coord] of uniqueMap.entries()) {
      const cached = this.getTile(coord.z, coord.x, coord.y);
      if (cached) {
        loaded++;
        completed++;
        continue;
      }
      const existing = this.inflight.get(key);
      if (existing) {
        waitExisting.push(
          existing.then((grid) => {
            if (grid) loaded++;
            else failed++;
            completed++;
            options.onProgress?.(completed, total);
          })
        );
      } else {
        toFetch.push({ key, coord });
      }
    }

    if (completed > 0) {
      options.onProgress?.(completed, total);
    }

    const fetchSingle = (key: string, coord: TerrariumTileCoord): Promise<Float32Array | null> => {
      const existing = this.inflight.get(key);
      if (existing) return existing;

      const url = terrariumTileUrl(coord.z, coord.x, coord.y);
      const promise = (async (): Promise<Float32Array | null> => {
        try {
          if (isCancelled()) return null;
          let pixels = await this.fetcher(url, timeoutMs, signal);
          for (let attempt = 0; pixels === null && attempt < maxRetries; attempt++) {
            if (isCancelled()) return null;
            if (retryDelayMs > 0) {
              await sleepMs(retryDelayMs, signal);
              if (isCancelled()) return null;
            }
            pixels = await this.fetcher(url, timeoutMs, signal);
          }
          if (!pixels) return null;
          const grid = decodeTerrariumRgbaToElevations(pixels);
          this.putMemoryLru(key, grid);
          this.scheduleIdbPersist(key, grid);
          return grid;
        } catch {
          return null;
        } finally {
          this.inflight.delete(key);
        }
      })();

      this.inflight.set(key, promise);
      return promise;
    };

    if (toFetch.length > 0 && !isCancelled()) {
      let cursor = 0;
      const workerCount = Math.min(maxConcurrent, toFetch.length);
      const workers: Array<Promise<void>> = [];
      for (let w = 0; w < workerCount; w++) {
        workers.push(
          (async () => {
            while (cursor < toFetch.length) {
              if (isCancelled()) return;
              const item = toFetch[cursor++];
              const grid = await fetchSingle(item.key, item.coord);
              if (isCancelled()) return;
              if (grid) loaded++;
              else failed++;
              completed++;
              options.onProgress?.(completed, total);
            }
          })()
        );
      }
      await Promise.all(workers);
    }

    if (waitExisting.length > 0 && !isCancelled()) {
      await Promise.all(waitExisting);
    }

    return {
      requested: total,
      loaded,
      failed,
      cancelled: isCancelled(),
    };
  }

  /**
   * Bilinearly samples elevation in meters ASL at `(lat, lon)` from the cached Terrarium tile
   * at `zoom` (default `Z = 12`). Returns `null` if the tile is not loaded or the pixel is invalid.
   */
  public sampleElevation(
    lat: number,
    lon: number,
    zoom = TERRARIUM_DEFAULT_ZOOM
  ): number | null {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const { tx, ty, px, py } = latLonToTilePixel(lat, lon, zoom);
    const grid = this.getTile(zoom, tx, ty);
    if (!grid) return null;
    const val = sampleTerrariumGridBilinear(grid, px, py);
    return Number.isFinite(val) ? val : null;
  }

  public getMemoryCacheSize(): number {
    return this.memoryLru.size;
  }

  public clearMemoryCache(): void {
    this.memoryLru.clear();
    this.inflight.clear();
  }
}

export function createTerrariumDemCache(options?: TerrariumDemCacheOptions): TerrariumDemCache {
  return new TerrariumDemCache(options);
}

/**
 * Global shared AWS Terrarium DEM cache used by both pre-race route elevation alignment
 * and the 3D terrain DEM sampler (`demGridSampler3d.ts`).
 */
export const sharedTerrariumDem = new TerrariumDemCache();

export function sampleTerrariumElevation(
  lat: number,
  lon: number,
  zoom = TERRARIUM_DEFAULT_ZOOM
): number | null {
  return sharedTerrariumDem.sampleElevation(lat, lon, zoom);
}

export function prefetchTerrariumTiles(
  coords: ReadonlyArray<TerrariumTileCoord>,
  options?: TerrariumPrefetchOptions
): Promise<TerrariumPrefetchResult> {
  return sharedTerrariumDem.prefetchTiles(coords, options);
}
