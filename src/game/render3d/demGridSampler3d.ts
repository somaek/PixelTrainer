/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute } from '../types.ts';
import { appHeavyStorage } from '../appStorage.ts';
import {
  TERRARIUM_MAX_CONCURRENT,
  TERRARIUM_TILE_SIZE,
  TERRARIUM_TILE_TIMEOUT_MS,
  latLonToTilePixel,
  latLonToWorldTileCoords,
  sharedTerrariumDem,
  type TerrariumTileCoord,
} from '../terrariumDem.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';

export const DEM_CACHE_SCHEMA_VERSION = 6;
const DEM_CACHE_KEY_PREFIX = 'velopixel_3d_dem_cache_v6:';

export const NEAR_CHUNK_SIZE_M = 480;
export const NEAR_VERTEX_STEP_M = 20;
export const NEAR_GRID_DIM = NEAR_CHUNK_SIZE_M / NEAR_VERTEX_STEP_M + 1; // 25 x 25 vertices per chunk
export const NEAR_CORRIDOR_HALF_WIDTH_M = 1250;

export const FAR_CHUNK_SIZE_M = 6000;
export const FAR_CHUNK_CORRIDOR_RADIUS_M = 22000;
export const FAR_VISTA_PAD_M = 24000;
export const FAR_VISTA_BASE_STEP_M = 260;
const FAR_VISTA_MAX_DIM = 220;

export const ULTRA_FAR_PAD_M = 85000;
export const ULTRA_FAR_BASE_STEP_M = 800;
export const ULTRA_FAR_MAX_DIM = 160;
const ULTRA_FAR_Z8_SPAN_THRESHOLD_M = 110000;

export const TILE_SIZE = TERRARIUM_TILE_SIZE;
const TILE_FETCH_TIMEOUT_MS = 8000;
const MAX_CONCURRENT_TILES = 10;
const MAX_Z12_TILES_BEFORE_Z11_FALLBACK = 112;
const MAX_CACHE_JSON_CHARS = 4_500_000;

export interface DemNearChunkSample {
  cx: number;
  cz: number;
  /** Raw Terrarium elevations in meters ASL (length = NEAR_GRID_DIM * NEAR_GRID_DIM) */
  elevationsM: Float32Array;
  /** Optional low-zoom Esri satellite RGB bytes (length = NEAR_GRID_DIM * NEAR_GRID_DIM * 3) */
  rgb: Uint8Array | null;
}

export interface DemFarGridSample {
  minX: number;
  minZ: number;
  stepM: number;
  cols: number;
  rows: number;
  /** Raw Terrarium elevations in meters ASL (length = cols * rows) */
  elevationsM: Float32Array;
  /** Optional low-zoom Esri satellite RGB bytes (length = cols * rows * 3) */
  rgb: Uint8Array | null;
}

export interface DemUltraFarGridSample {
  minX: number;
  minZ: number;
  stepM: number;
  cols: number;
  rows: number;
  /** Raw Terrarium elevations in meters ASL (length = cols * rows) */
  elevationsM: Float32Array;
  /** Number of Z9/Z8 Terrarium tiles successfully loaded (0 for synthetic) */
  tilesLoaded: number;
  /** Terrarium zoom level used (9, 8, or 0 for synthetic) */
  zoom: number;
}

export interface DemTerrainDataset {
  schemaVersion: number;
  courseId: string;
  demVerticalBiasM: number;
  hasCoastalWater: boolean;
  nearChunks: DemNearChunkSample[];
  farGrid: DemFarGridSample;
  ultraFarGrid: DemUltraFarGridSample;
}

interface SerializedDemChunk {
  cx: number;
  cz: number;
  eleB64: string;
  rgbB64?: string;
}

interface SerializedDemDataset {
  v: number;
  id: string;
  distKm: number;
  baseEle: number;
  biasM: number;
  coastal: boolean;
  near: SerializedDemChunk[];
  far: {
    minX: number;
    minZ: number;
    stepM: number;
    cols: number;
    rows: number;
    eleB64: string;
    rgbB64?: string;
  };
  ultraFar: {
    minX: number;
    minZ: number;
    stepM: number;
    cols: number;
    rows: number;
    eleB64: string;
    tilesLoaded: number;
    zoom: number;
  };
}

// Single reusable 256x256 scratch canvas for zero-allocation tile pixel reads
let scratchTileCanvas: HTMLCanvasElement | null = null;
let scratchTileCtx: CanvasRenderingContext2D | null = null;

function getScratchTileContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!scratchTileCanvas) {
    scratchTileCanvas = document.createElement('canvas');
    scratchTileCanvas.width = TILE_SIZE;
    scratchTileCanvas.height = TILE_SIZE;
    scratchTileCtx = scratchTileCanvas.getContext('2d', { willReadFrequently: true });
  }
  return scratchTileCtx;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export { latLonToWorldTileCoords, latLonToTilePixel };

export function esriSatelliteUrl(z: number, x: number, y: number): string {
  // Note Esri URL uses {z}/{y}/{x} order
  return `https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
}

export function sampleRgbBilinear(
  data: Uint8ClampedArray,
  px: number,
  py: number,
  out: [number, number, number]
): void {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = Math.min(TILE_SIZE - 1, x0 + 1);
  const y1 = Math.min(TILE_SIZE - 1, y0 + 1);
  const fx = px - x0;
  const fy = py - y0;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const i00 = (y0 * TILE_SIZE + x0) * 4;
  const i10 = (y0 * TILE_SIZE + x1) * 4;
  const i01 = (y1 * TILE_SIZE + x0) * 4;
  const i11 = (y1 * TILE_SIZE + x1) * 4;

  out[0] = data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
  out[1] = data[i00 + 1] * w00 + data[i10 + 1] * w10 + data[i01 + 1] * w01 + data[i11 + 1] * w11;
  out[2] = data[i00 + 2] * w00 + data[i10 + 2] * w10 + data[i01 + 2] * w01 + data[i11 + 2] * w11;
}

export interface TileFetchPoolOptions {
  maxConcurrent?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxCacheEntries?: number;
  fetcher?: (url: string, timeoutMs: number) => Promise<Uint8ClampedArray | null>;
}

export interface TileFetchStats {
  tilesLoaded: number;
  tilesRetried: number;
  tilesFailed: number;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function fetchTilePixels(
  url: string,
  timeoutMs = TILE_FETCH_TIMEOUT_MS
): Promise<Uint8ClampedArray | null> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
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
      resolve(pixels);
    };

    const timer = globalThis.setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      finish(null);
    }, timeoutMs);

    img.onload = () => {
      try {
        const ctx = getScratchTileContext();
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.clearRect(0, 0, TILE_SIZE, TILE_SIZE);
        ctx.drawImage(img, 0, 0, TILE_SIZE, TILE_SIZE);
        const imageData = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
        // Copy pixels out before scratch canvas is reused by the next tile
        finish(new Uint8ClampedArray(imageData.data));
      } catch {
        // CORS-tainted canvas or readback failure: gracefully ignore
        finish(null);
      }
    };

    img.onerror = () => finish(null);
    img.src = url;
  });
}

function fetchTileImageElement(
  url: string,
  timeoutMs = TILE_FETCH_TIMEOUT_MS
): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let settled = false;

    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timer);
      resolve(result);
    };

    const timer = globalThis.setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      finish(null);
    }, timeoutMs);

    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        finish(img);
      } else {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = url;
  });
}

export interface TileImageFetchPoolOptions {
  maxConcurrent?: number;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  maxCacheEntries?: number;
}

/**
 * Deduplicated LRU image tile pool that keeps decoded HTMLImageElements for hardware-accelerated
 * Canvas 2D drawImage compositing without triggering synchronous CPU getImageData readbacks.
 */
export class TileImageFetchPool {
  private readonly cache = new Map<string, HTMLImageElement | null>();
  private readonly inflight = new Map<string, Promise<HTMLImageElement | null>>();
  private readonly listeners = new Set<() => void>();
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly maxCacheEntries: number;
  private readonly stats: TileFetchStats = {
    tilesLoaded: 0,
    tilesRetried: 0,
    tilesFailed: 0,
  };

  constructor(options: TileImageFetchPoolOptions = {}) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? MAX_CONCURRENT_TILES);
    this.timeoutMs = Math.max(250, options.timeoutMs ?? TILE_FETCH_TIMEOUT_MS);
    this.maxRetries = Math.max(0, options.maxRetries ?? 0);
    this.retryDelayMs = Math.max(0, options.retryDelayMs ?? 350);
    this.maxCacheEntries = Math.max(0, Math.floor(options.maxCacheEntries ?? 0));
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyTileLoaded(): void {
    if (this.listeners.size === 0) return;
    this.listeners.forEach((cb) => {
      try {
        cb();
      } catch {
        // Ignore subscriber exceptions
      }
    });
  }

  private putCacheEntry(key: string, img: HTMLImageElement | null): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, img);
    if (this.maxCacheEntries > 0) {
      while (this.cache.size > this.maxCacheEntries) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
  }

  public async fetchAll(
    requests: Array<{ key: string; url: string }>,
    isCancelled?: () => boolean
  ): Promise<void> {
    const unique: Array<{ key: string; url: string }> = [];
    const waitPromises: Array<Promise<HTMLImageElement | null>> = [];
    const seen = new Set<string>();
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      if (seen.has(req.key) || this.cache.has(req.key)) continue;
      seen.add(req.key);
      const existing = this.inflight.get(req.key);
      if (existing) {
        waitPromises.push(existing);
      } else {
        unique.push(req);
      }
    }
    if (unique.length === 0 && waitPromises.length === 0) return;

    const runSingle = (req: { key: string; url: string }): Promise<HTMLImageElement | null> => {
      const existing = this.inflight.get(req.key);
      if (existing) return existing;

      const p = (async () => {
        try {
          let img = await fetchTileImageElement(req.url, this.timeoutMs);
          for (let attempt = 0; img === null && attempt < this.maxRetries; attempt++) {
            if (isCancelled?.()) return null;
            this.stats.tilesRetried++;
            if (this.retryDelayMs > 0) {
              await sleepMs(this.retryDelayMs);
              if (isCancelled?.()) return null;
            }
            img = await fetchTileImageElement(req.url, this.timeoutMs);
          }
          if (isCancelled?.()) return null;
          this.putCacheEntry(req.key, img);
          if (img !== null) {
            this.stats.tilesLoaded++;
            this.notifyTileLoaded();
          } else {
            this.stats.tilesFailed++;
          }
          return img;
        } catch {
          if (!isCancelled?.()) {
            this.putCacheEntry(req.key, null);
            this.stats.tilesFailed++;
          }
          return null;
        } finally {
          this.inflight.delete(req.key);
        }
      })();

      this.inflight.set(req.key, p);
      return p;
    };

    let nextIdx = 0;
    const workerCount = Math.min(this.maxConcurrent, unique.length);
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (nextIdx < unique.length) {
            if (isCancelled?.()) return;
            const req = unique[nextIdx++];
            await runSingle(req);
          }
        })()
      );
    }

    await Promise.all([
      ...workers,
      waitPromises.length > 0 ? Promise.all(waitPromises) : Promise.resolve(),
    ]);
  }

  public has(key: string): boolean {
    return this.cache.has(key);
  }

  public get(key: string): HTMLImageElement | null {
    const val = this.cache.get(key);
    if (val === undefined) return null;
    if (this.maxCacheEntries > 0) {
      this.cache.delete(key);
      this.cache.set(key, val);
    }
    return val;
  }

  public getStats(): TileFetchStats {
    return {
      tilesLoaded: this.stats.tilesLoaded,
      tilesRetried: this.stats.tilesRetried,
      tilesFailed: this.stats.tilesFailed,
    };
  }

  public clear(): void {
    this.cache.clear();
    this.inflight.clear();
    this.stats.tilesLoaded = 0;
    this.stats.tilesRetried = 0;
    this.stats.tilesFailed = 0;
  }
}

/**
 * Shared LRU cache of decoded Esri World Imagery tiles (`sat:${z}/${x}/${y}`) used by both
 * the 3D terrain satellite baker and the 2D HUD mini-map so tiles never download twice.
 */
export const sharedEsriSatelliteTilePool = new TileImageFetchPool({
  maxConcurrent: 8,
  timeoutMs: 6500,
  maxRetries: 2,
  retryDelayMs: 300,
  maxCacheEntries: 640,
});

/**
 * Per-run deduplicated tile fetcher with bounded concurrency, automatic retry, optional LRU eviction, and fetch diagnostics.
 */
export class TileFetchPool {
  private readonly cache = new Map<string, Uint8ClampedArray | null>();
  private readonly inflight = new Map<string, Promise<Uint8ClampedArray | null>>();
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly maxCacheEntries: number;
  private readonly fetcher: (url: string, timeoutMs: number) => Promise<Uint8ClampedArray | null>;
  private readonly stats: TileFetchStats = {
    tilesLoaded: 0,
    tilesRetried: 0,
    tilesFailed: 0,
  };

  constructor(maxConcurrentOrOptions: number | TileFetchPoolOptions = MAX_CONCURRENT_TILES) {
    if (typeof maxConcurrentOrOptions === 'number') {
      this.maxConcurrent = Math.max(1, maxConcurrentOrOptions);
      this.timeoutMs = TILE_FETCH_TIMEOUT_MS;
      this.maxRetries = 0;
      this.retryDelayMs = 350;
      this.maxCacheEntries = 0;
      this.fetcher = fetchTilePixels;
    } else {
      this.maxConcurrent = Math.max(1, maxConcurrentOrOptions.maxConcurrent ?? MAX_CONCURRENT_TILES);
      this.timeoutMs = Math.max(250, maxConcurrentOrOptions.timeoutMs ?? TILE_FETCH_TIMEOUT_MS);
      this.maxRetries = Math.max(0, maxConcurrentOrOptions.maxRetries ?? 0);
      this.retryDelayMs = Math.max(0, maxConcurrentOrOptions.retryDelayMs ?? 350);
      this.maxCacheEntries = Math.max(0, Math.floor(maxConcurrentOrOptions.maxCacheEntries ?? 0));
      this.fetcher = maxConcurrentOrOptions.fetcher ?? fetchTilePixels;
    }
  }

  private putCacheEntry(key: string, pixels: Uint8ClampedArray | null): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, pixels);
    if (this.maxCacheEntries > 0) {
      while (this.cache.size > this.maxCacheEntries) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
    }
  }

  public async fetchAll(
    requests: Array<{ key: string; url: string }>,
    isCancelled?: () => boolean
  ): Promise<void> {
    const unique: Array<{ key: string; url: string }> = [];
    const waitPromises: Array<Promise<Uint8ClampedArray | null>> = [];
    const seen = new Set<string>();
    for (let i = 0; i < requests.length; i++) {
      const req = requests[i];
      if (seen.has(req.key) || this.cache.has(req.key)) continue;
      seen.add(req.key);
      const existing = this.inflight.get(req.key);
      if (existing) {
        waitPromises.push(existing);
      } else {
        unique.push(req);
      }
    }
    if (unique.length === 0 && waitPromises.length === 0) return;

    const runSingle = (req: { key: string; url: string }): Promise<Uint8ClampedArray | null> => {
      const existing = this.inflight.get(req.key);
      if (existing) return existing;

      const p = (async () => {
        try {
          let pixels = await this.fetcher(req.url, this.timeoutMs);
          for (let attempt = 0; pixels === null && attempt < this.maxRetries; attempt++) {
            if (isCancelled?.()) return null;
            this.stats.tilesRetried++;
            if (this.retryDelayMs > 0) {
              await sleepMs(this.retryDelayMs);
              if (isCancelled?.()) return null;
            }
            pixels = await this.fetcher(req.url, this.timeoutMs);
          }
          if (isCancelled?.()) return null;
          this.putCacheEntry(req.key, pixels);
          if (pixels !== null) {
            this.stats.tilesLoaded++;
          } else {
            this.stats.tilesFailed++;
          }
          return pixels;
        } catch {
          if (!isCancelled?.()) {
            this.putCacheEntry(req.key, null);
            this.stats.tilesFailed++;
          }
          return null;
        } finally {
          this.inflight.delete(req.key);
        }
      })();

      this.inflight.set(req.key, p);
      return p;
    };

    if (unique.length > 0) {
      let cursor = 0;
      const workerCount = Math.min(this.maxConcurrent, unique.length);
      const workers: Array<Promise<void>> = [];

      for (let w = 0; w < workerCount; w++) {
        workers.push(
          (async () => {
            while (cursor < unique.length) {
              if (isCancelled?.()) return;
              const req = unique[cursor++];
              await runSingle(req);
            }
          })()
        );
      }
      await Promise.all(workers);
    }

    if (waitPromises.length > 0 && !isCancelled?.()) {
      await Promise.all(waitPromises);
    }
  }

  public has(key: string): boolean {
    return this.cache.has(key);
  }

  public get(key: string): Uint8ClampedArray | null {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key) ?? null;
    if (this.maxCacheEntries > 0) {
      this.cache.delete(key);
      this.cache.set(key, val);
    }
    return val;
  }

  public getCacheSize(): number {
    return this.cache.size;
  }

  public getStats(): TileFetchStats {
    return {
      tilesLoaded: this.stats.tilesLoaded,
      tilesRetried: this.stats.tilesRetried,
      tilesFailed: this.stats.tilesFailed,
    };
  }

  public clear(): void {
    this.cache.clear();
    this.inflight.clear();
    this.stats.tilesLoaded = 0;
    this.stats.tilesRetried = 0;
    this.stats.tilesFailed = 0;
  }
}

/**
 * Multi-pass neighbor interpolation so missing/failed elevation tiles NEVER become 0m ocean.
 */
function fillMissingGridElevations(
  grid: Float32Array,
  cols: number,
  rows: number,
  fallbackElevM: number
): boolean {
  let validCount = 0;
  let missingCount = 0;
  for (let i = 0; i < grid.length; i++) {
    if (Number.isFinite(grid[i])) validCount++;
    else missingCount++;
  }

  if (missingCount === 0) return true;
  if (validCount === 0) {
    grid.fill(fallbackElevM);
    return false;
  }

  const next = new Float32Array(grid.length);
  const maxPasses = Math.min(Math.max(cols, rows), 48);

  for (let pass = 0; pass < maxPasses && missingCount > 0; pass++) {
    next.set(grid);
    let filledThisPass = 0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        if (Number.isFinite(grid[idx])) continue;

        let sum = 0;
        let cnt = 0;
        if (c > 0 && Number.isFinite(grid[idx - 1])) { sum += grid[idx - 1]; cnt++; }
        if (c + 1 < cols && Number.isFinite(grid[idx + 1])) { sum += grid[idx + 1]; cnt++; }
        if (r > 0 && Number.isFinite(grid[idx - cols])) { sum += grid[idx - cols]; cnt++; }
        if (r + 1 < rows && Number.isFinite(grid[idx + cols])) { sum += grid[idx + cols]; cnt++; }

        if (cnt > 0) {
          next[idx] = sum / cnt;
          filledThisPass++;
          missingCount--;
        }
      }
    }

    grid.set(next);
    if (filledThisPass === 0) break;
  }

  if (missingCount > 0) {
    // Fallback remaining isolated pockets to average valid elevation
    let avgSum = 0;
    let avgCnt = 0;
    for (let i = 0; i < grid.length; i++) {
      if (Number.isFinite(grid[i])) {
        avgSum += grid[i];
        avgCnt++;
      }
    }
    const fillVal = avgCnt > 0 ? avgSum / avgCnt : fallbackElevM;
    for (let i = 0; i < grid.length; i++) {
      if (!Number.isFinite(grid[i])) grid[i] = fillVal;
    }
  }

  return true;
}

function encodeUint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunk));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function encodeElevationsToBase64(elevs: Float32Array): string {
  const int16 = new Int16Array(elevs.length);
  for (let i = 0; i < elevs.length; i++) {
    // Store in 0.25m units (covers -8191m .. +8191m with 25cm vertical precision)
    const q = Math.round(clamp(elevs[i], -8000, 8000) * 4);
    int16[i] = q;
  }
  return encodeUint8ToBase64(new Uint8Array(int16.buffer));
}

function decodeBase64ToElevations(b64: string, expectedLen: number): Float32Array | null {
  try {
    const bytes = decodeBase64ToUint8(b64);
    if (bytes.byteLength !== expectedLen * 2) return null;
    const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, expectedLen);
    const out = new Float32Array(expectedLen);
    for (let i = 0; i < expectedLen; i++) {
      out[i] = int16[i] * 0.25;
    }
    return out;
  } catch {
    return null;
  }
}

function getCacheKey(courseId: string): string {
  return `${DEM_CACHE_KEY_PREFIX}${courseId}`;
}

export function loadCachedDemDataset(
  course: CourseRoute,
  baseElevationM: number
): DemTerrainDataset | null {
  if (!course?.id) return null;
  try {
    const raw = appHeavyStorage.getItem(getCacheKey(course.id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SerializedDemDataset>;
    if (
      parsed.v !== DEM_CACHE_SCHEMA_VERSION ||
      parsed.id !== course.id ||
      Math.abs((parsed.distKm ?? 0) - course.totalDistanceKm) > 0.2 ||
      Math.abs((parsed.baseEle ?? 0) - baseElevationM) > 1.5 ||
      !Array.isArray(parsed.near) ||
      !parsed.far ||
      !parsed.ultraFar
    ) {
      return null;
    }

    const expectedChunkLen = NEAR_GRID_DIM * NEAR_GRID_DIM;
    const nearChunks: DemNearChunkSample[] = [];
    for (let i = 0; i < parsed.near.length; i++) {
      const c = parsed.near[i];
      const elevs = decodeBase64ToElevations(c.eleB64, expectedChunkLen);
      if (!elevs) return null;
      let rgb: Uint8Array | null = null;
      if (c.rgbB64) {
        const decoded = decodeBase64ToUint8(c.rgbB64);
        if (decoded.length === expectedChunkLen * 3) rgb = decoded;
      }
      nearChunks.push({ cx: c.cx, cz: c.cz, elevationsM: elevs, rgb });
    }

    const farLen = parsed.far.cols * parsed.far.rows;
    const farElevs = decodeBase64ToElevations(parsed.far.eleB64, farLen);
    if (!farElevs) return null;
    let farRgb: Uint8Array | null = null;
    if (parsed.far.rgbB64) {
      const decoded = decodeBase64ToUint8(parsed.far.rgbB64);
      if (decoded.length === farLen * 3) farRgb = decoded;
    }

    const ultraFarLen = parsed.ultraFar.cols * parsed.ultraFar.rows;
    const ultraFarElevs = decodeBase64ToElevations(parsed.ultraFar.eleB64, ultraFarLen);
    if (!ultraFarElevs) return null;

    return {
      schemaVersion: DEM_CACHE_SCHEMA_VERSION,
      courseId: course.id,
      demVerticalBiasM: Number.isFinite(parsed.biasM) ? parsed.biasM! : 0,
      hasCoastalWater: Boolean(parsed.coastal),
      nearChunks,
      farGrid: {
        minX: parsed.far.minX,
        minZ: parsed.far.minZ,
        stepM: parsed.far.stepM,
        cols: parsed.far.cols,
        rows: parsed.far.rows,
        elevationsM: farElevs,
        rgb: farRgb,
      },
      ultraFarGrid: {
        minX: parsed.ultraFar.minX,
        minZ: parsed.ultraFar.minZ,
        stepM: parsed.ultraFar.stepM,
        cols: parsed.ultraFar.cols,
        rows: parsed.ultraFar.rows,
        elevationsM: ultraFarElevs,
        tilesLoaded: Number.isFinite(parsed.ultraFar.tilesLoaded)
          ? parsed.ultraFar.tilesLoaded
          : 0,
        zoom: Number.isFinite(parsed.ultraFar.zoom) ? parsed.ultraFar.zoom : 9,
      },
    };
  } catch {
    return null;
  }
}

function saveCachedDemDataset(
  course: CourseRoute,
  baseElevationM: number,
  dataset: DemTerrainDataset
): void {
  if (!course?.id) return;
  try {
    const buildPayload = (includeRgb: boolean): SerializedDemDataset => ({
      v: DEM_CACHE_SCHEMA_VERSION,
      id: course.id,
      distKm: course.totalDistanceKm,
      baseEle: baseElevationM,
      biasM: Math.round(dataset.demVerticalBiasM * 100) / 100,
      coastal: dataset.hasCoastalWater,
      near: dataset.nearChunks.map((c) => ({
        cx: c.cx,
        cz: c.cz,
        eleB64: encodeElevationsToBase64(c.elevationsM),
        rgbB64: includeRgb && c.rgb ? encodeUint8ToBase64(c.rgb) : undefined,
      })),
      far: {
        minX: dataset.farGrid.minX,
        minZ: dataset.farGrid.minZ,
        stepM: dataset.farGrid.stepM,
        cols: dataset.farGrid.cols,
        rows: dataset.farGrid.rows,
        eleB64: encodeElevationsToBase64(dataset.farGrid.elevationsM),
        rgbB64: includeRgb && dataset.farGrid.rgb ? encodeUint8ToBase64(dataset.farGrid.rgb) : undefined,
      },
      ultraFar: {
        minX: dataset.ultraFarGrid.minX,
        minZ: dataset.ultraFarGrid.minZ,
        stepM: dataset.ultraFarGrid.stepM,
        cols: dataset.ultraFarGrid.cols,
        rows: dataset.ultraFarGrid.rows,
        eleB64: encodeElevationsToBase64(dataset.ultraFarGrid.elevationsM),
        tilesLoaded: dataset.ultraFarGrid.tilesLoaded,
        zoom: dataset.ultraFarGrid.zoom,
      },
    });

    let serialized = JSON.stringify(buildPayload(true));
    if (serialized.length > MAX_CACHE_JSON_CHARS) {
      serialized = JSON.stringify(buildPayload(false));
    }
    if (serialized.length <= MAX_CACHE_JSON_CHARS) {
      appHeavyStorage.setItem(getCacheKey(course.id), serialized);
    }
  } catch {
    // Non-fatal: cache write failure should never interrupt rendering
  }
}

function addChunksAroundPoint(
  rx: number,
  rz: number,
  chunkSizeM: number,
  padChunks: number,
  maxDistSq: number,
  chunkSet: Set<number>,
  out: Array<{ cx: number; cz: number }>
): void {
  const baseCx = Math.floor(rx / chunkSizeM);
  const baseCz = Math.floor(rz / chunkSizeM);
  for (let dx = -padChunks; dx <= padChunks; dx++) {
    for (let dz = -padChunks; dz <= padChunks; dz++) {
      const cx = baseCx + dx;
      const cz = baseCz + dz;
      const key = (cx + 131072) * 262144 + (cz + 131072);
      if (chunkSet.has(key)) continue;

      const minX = cx * chunkSizeM;
      const maxX = minX + chunkSizeM;
      const minZ = cz * chunkSizeM;
      const maxZ = minZ + chunkSizeM;
      const nearX = Math.max(minX, Math.min(rx, maxX));
      const nearZ = Math.max(minZ, Math.min(rz, maxZ));
      const dSq = (rx - nearX) * (rx - nearX) + (rz - nearZ) * (rz - nearZ);
      if (dSq <= maxDistSq) {
        chunkSet.add(key);
        out.push({ cx, cz });
      }
    }
  }
}

/**
 * Extends `spline.collectCorridorChunks` across the full neutralized lead-in wing (plus 400m behind KM 0
 * for chase/rear camera angles) and lead-out wing (plus 400m past Finish) so terrain & satellite tiles
 * have zero uncovered wing seams.
 */
export function collectCorridorChunksWithWings(
  spline: CourseSpline3D,
  chunkSizeM = NEAR_CHUNK_SIZE_M,
  corridorHalfWidthM = NEAR_CORRIDOR_HALF_WIDTH_M
): Array<{ cx: number; cz: number }> {
  const result = spline.collectCorridorChunks(chunkSizeM, corridorHalfWidthM);
  const chunkSet = new Set<number>();
  for (let i = 0; i < result.length; i++) {
    const c = result[i];
    chunkSet.add((c.cx + 131072) * 262144 + (c.cz + 131072));
  }

  const padChunks = Math.ceil(corridorHalfWidthM / chunkSizeM);
  const maxDistSq = (corridorHalfWidthM + chunkSizeM * 0.72) ** 2;
  const wingFrame = createRoadFrame3D();

  // Walk full lead-in wing (-leadInM .. 0)
  for (let d = spline.minDistM; d <= 0; d += 50) {
    spline.sampleRoadFrame(d, 0, wingFrame);
    addChunksAroundPoint(
      wingFrame.position.x,
      wingFrame.position.z,
      chunkSizeM,
      padChunks,
      maxDistSq,
      chunkSet,
      result
    );
  }

  // Project 400m behind minDistM along -startTangent so camera pullback behind KM 0 never sees missing hills
  spline.sampleRoadFrame(spline.minDistM, 0, wingFrame);
  const startHorizLen = Math.hypot(wingFrame.tangent.x, wingFrame.tangent.z);
  if (startHorizLen > 1e-6) {
    const tx = wingFrame.tangent.x / startHorizLen;
    const tz = wingFrame.tangent.z / startHorizLen;
    const sx = wingFrame.position.x;
    const sz = wingFrame.position.z;
    for (let extra = 100; extra <= 400; extra += 100) {
      addChunksAroundPoint(
        sx - tx * extra,
        sz - tz * extra,
        chunkSizeM,
        padChunks,
        maxDistSq,
        chunkSet,
        result
      );
    }
  }

  // Walk full lead-out wing (totalDistanceM .. maxDistM)
  for (let d = spline.totalDistanceM; d <= spline.maxDistM; d += 50) {
    spline.sampleRoadFrame(d, 0, wingFrame);
    addChunksAroundPoint(
      wingFrame.position.x,
      wingFrame.position.z,
      chunkSizeM,
      padChunks,
      maxDistSq,
      chunkSet,
      result
    );
  }

  // Project 400m past maxDistM along +endTangent so post-finish vistas remain seamlessly covered
  spline.sampleRoadFrame(spline.maxDistM, 0, wingFrame);
  const endHorizLen = Math.hypot(wingFrame.tangent.x, wingFrame.tangent.z);
  if (endHorizLen > 1e-6) {
    const tx = wingFrame.tangent.x / endHorizLen;
    const tz = wingFrame.tangent.z / endHorizLen;
    const ex = wingFrame.position.x;
    const ez = wingFrame.position.z;
    for (let extra = 100; extra <= 400; extra += 100) {
      addChunksAroundPoint(
        ex + tx * extra,
        ez + tz * extra,
        chunkSizeM,
        padChunks,
        maxDistSq,
        chunkSet,
        result
      );
    }
  }

  return result;
}

/**
 * Collects unique world-space `6km x 6km` Tier 2 chunks whose exact AABB distance to
 * at least one sampled spline point (including full lead-in/lead-out wings + 400m extensions)
 * is within `maxDistFromSplineM` (14 km default).
 */
export function collectTier2ChunksWithWings(
  spline: CourseSpline3D,
  chunkSizeM = FAR_CHUNK_SIZE_M,
  maxDistFromSplineM = FAR_CHUNK_CORRIDOR_RADIUS_M
): Array<{ cx: number; cz: number }> {
  const result: Array<{ cx: number; cz: number }> = [];
  const chunkSet = new Set<number>();
  const padChunks = Math.ceil(maxDistFromSplineM / chunkSizeM);
  const maxDistSq = maxDistFromSplineM * maxDistFromSplineM;
  const frame = createRoadFrame3D();

  const includePoint = (rx: number, rz: number) => {
    const baseCx = Math.floor(rx / chunkSizeM);
    const baseCz = Math.floor(rz / chunkSizeM);
    for (let dx = -padChunks; dx <= padChunks; dx++) {
      for (let dz = -padChunks; dz <= padChunks; dz++) {
        const cx = baseCx + dx;
        const cz = baseCz + dz;
        const key = (cx + 131072) * 262144 + (cz + 131072);
        if (chunkSet.has(key)) continue;

        const minX = cx * chunkSizeM;
        const maxX = minX + chunkSizeM;
        const minZ = cz * chunkSizeM;
        const maxZ = minZ + chunkSizeM;
        const nearX = Math.max(minX, Math.min(rx, maxX));
        const nearZ = Math.max(minZ, Math.min(rz, maxZ));
        const dSq = (rx - nearX) * (rx - nearX) + (rz - nearZ) * (rz - nearZ);
        if (dSq <= maxDistSq) {
          chunkSet.add(key);
          result.push({ cx, cz });
        }
      }
    }
  };

  for (let d = spline.minDistM; d <= spline.maxDistM; d += 250) {
    spline.sampleRoadFrame(d, 0, frame);
    includePoint(frame.position.x, frame.position.z);
  }
  spline.sampleRoadFrame(spline.maxDistM, 0, frame);
  includePoint(frame.position.x, frame.position.z);

  // Project 400m behind minDistM and 400m ahead of maxDistM along road tangents
  spline.sampleRoadFrame(spline.minDistM, 0, frame);
  const startLen = Math.hypot(frame.tangent.x, frame.tangent.z);
  if (startLen > 1e-6) {
    const tx = frame.tangent.x / startLen;
    const tz = frame.tangent.z / startLen;
    includePoint(frame.position.x - tx * 400, frame.position.z - tz * 400);
  }

  spline.sampleRoadFrame(spline.maxDistM, 0, frame);
  const endLen = Math.hypot(frame.tangent.x, frame.tangent.z);
  if (endLen > 1e-6) {
    const tx = frame.tangent.x / endLen;
    const tz = frame.tangent.z / endLen;
    includePoint(frame.position.x + tx * 400, frame.position.z + tz * 400);
  }

  return result;
}

/**
 * Computes world bounding box spanning the full spline plus every corridor/wing near chunk.
 */
export function computeExpandedTerrainBounds(
  spline: CourseSpline3D,
  chunkCoords: ReadonlyArray<{ cx: number; cz: number }>,
  chunkSizeM = NEAR_CHUNK_SIZE_M
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  const wb = spline.getWorldBounds();
  let minX = wb.minX;
  let maxX = wb.maxX;
  let minZ = wb.minZ;
  let maxZ = wb.maxZ;
  for (let i = 0; i < chunkCoords.length; i++) {
    const c = chunkCoords[i];
    const x0 = c.cx * chunkSizeM;
    const x1 = x0 + chunkSizeM;
    const z0 = c.cz * chunkSizeM;
    const z1 = z0 + chunkSizeM;
    if (x0 < minX) minX = x0;
    if (x1 > maxX) maxX = x1;
    if (z0 < minZ) minZ = z0;
    if (z1 > maxZ) maxZ = z1;
  }
  return { minX, maxX, minZ, maxZ };
}

function collectTileRangeForRect(
  spline: CourseSpline3D,
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number,
  zoom: number
): { minTx: number; maxTx: number; minTy: number; maxTy: number } {
  const c00 = spline.localXZToLatLon(minX, minZ);
  const c10 = spline.localXZToLatLon(maxX, minZ);
  const c01 = spline.localXZToLatLon(minX, maxZ);
  const c11 = spline.localXZToLatLon(maxX, maxZ);

  const p00 = latLonToTilePixel(c00.lat, c00.lon, zoom);
  const p10 = latLonToTilePixel(c10.lat, c10.lon, zoom);
  const p01 = latLonToTilePixel(c01.lat, c01.lon, zoom);
  const p11 = latLonToTilePixel(c11.lat, c11.lon, zoom);

  return {
    minTx: Math.min(p00.tx, p10.tx, p01.tx, p11.tx),
    maxTx: Math.max(p00.tx, p10.tx, p01.tx, p11.tx),
    minTy: Math.min(p00.ty, p10.ty, p01.ty, p11.ty),
    maxTy: Math.max(p00.ty, p10.ty, p01.ty, p11.ty),
  };
}

/**
 * Fetches Terrarium elevation + optional Esri satellite RGB tiles for a real-geo CourseSpline3D,
 * aligns DEM vertically to the GPX elevation profile via median bias, and caches compactly in IndexedDB.
 */
export async function sampleDemTerrainForCourse(
  spline: CourseSpline3D,
  course: CourseRoute,
  isCancelled?: () => boolean
): Promise<DemTerrainDataset | null> {
  if (!spline.hasRealGeo) return null;

  // 1. Instant IndexedDB cache hit
  const cached = loadCachedDemDataset(course, spline.baseElevationM);
  if (cached) {
    return cached;
  }
  if (isCancelled?.()) return null;

  // 2. Plan Tier 1 corridor chunks (including lead-in & lead-out wings) & Tier 2 12km-padded vista bounds
  const chunkCoords = collectCorridorChunksWithWings(spline, NEAR_CHUNK_SIZE_M, NEAR_CORRIDOR_HALF_WIDTH_M);
  const bounds = computeExpandedTerrainBounds(spline, chunkCoords, NEAR_CHUNK_SIZE_M);
  const farMinX = Math.floor((bounds.minX - FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
  const farMaxX = Math.ceil((bounds.maxX + FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
  const farMinZ = Math.floor((bounds.minZ - FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
  const farMaxZ = Math.ceil((bounds.maxZ + FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;

  const spanX = Math.max(FAR_VISTA_BASE_STEP_M, farMaxX - farMinX);
  const spanZ = Math.max(FAR_VISTA_BASE_STEP_M, farMaxZ - farMinZ);
  const farStepM = Math.max(
    FAR_VISTA_BASE_STEP_M,
    Math.ceil(Math.max(spanX, spanZ) / (FAR_VISTA_MAX_DIM - 1))
  );
  const farCols = Math.max(3, Math.ceil(spanX / farStepM) + 1);
  const farRows = Math.max(3, Math.ceil(spanZ / farStepM) + 1);

  // Plan Tier 3 42km-padded ultra-far mountain grid (~700m spacing, ~110-130 vertices/axis)
  const uMinX =
    Math.floor((bounds.minX - ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) * ULTRA_FAR_BASE_STEP_M;
  const uMaxX =
    Math.ceil((bounds.maxX + ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) * ULTRA_FAR_BASE_STEP_M;
  const uMinZ =
    Math.floor((bounds.minZ - ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) * ULTRA_FAR_BASE_STEP_M;
  const uMaxZ =
    Math.ceil((bounds.maxZ + ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) * ULTRA_FAR_BASE_STEP_M;

  const uSpanX = Math.max(ULTRA_FAR_BASE_STEP_M, uMaxX - uMinX);
  const uSpanZ = Math.max(ULTRA_FAR_BASE_STEP_M, uMaxZ - uMinZ);
  const uStepM = Math.max(
    ULTRA_FAR_BASE_STEP_M,
    Math.ceil(Math.max(uSpanX, uSpanZ) / (ULTRA_FAR_MAX_DIM - 1))
  );
  const uCols = Math.max(3, Math.ceil(uSpanX / uStepM) + 1);
  const uRows = Math.max(3, Math.ceil(uSpanZ / uStepM) + 1);

  // 3. Collect unique Z12/Z11 Terrarium tiles (Tier 1), Z10 (Tier 2), and Z9/Z8 (Tier 3)
  const collectNearTileSet = (zoom: number): Set<string> => {
    const keys = new Set<string>();
    for (let i = 0; i < chunkCoords.length; i++) {
      const { cx, cz } = chunkCoords[i];
      const x0 = cx * NEAR_CHUNK_SIZE_M;
      const z0 = cz * NEAR_CHUNK_SIZE_M;
      const range = collectTileRangeForRect(
        spline,
        x0,
        z0,
        x0 + NEAR_CHUNK_SIZE_M,
        z0 + NEAR_CHUNK_SIZE_M,
        zoom
      );
      for (let tx = range.minTx; tx <= range.maxTx; tx++) {
        for (let ty = range.minTy; ty <= range.maxTy; ty++) {
          keys.add(`${zoom}/${tx}/${ty}`);
        }
      }
    }
    return keys;
  };

  let nearDemZoom = 12;
  let nearDemTileKeys = collectNearTileSet(12);
  if (nearDemTileKeys.size > MAX_Z12_TILES_BEFORE_Z11_FALLBACK) {
    nearDemZoom = 11;
    nearDemTileKeys = collectNearTileSet(11);
  }

  const farDemZoom = 10;
  const satZoom = 10;

  const farDemTileKeys = new Set<string>();
  const satTileKeys = new Set<string>();
  const farRange = collectTileRangeForRect(
    spline,
    farMinX,
    farMinZ,
    farMinX + (farCols - 1) * farStepM,
    farMinZ + (farRows - 1) * farStepM,
    farDemZoom
  );

  // Guard against degenerate world-wrapping bounds
  if (farRange.maxTx - farRange.minTx <= 18 && farRange.maxTy - farRange.minTy <= 18) {
    for (let tx = farRange.minTx; tx <= farRange.maxTx; tx++) {
      for (let ty = farRange.minTy; ty <= farRange.maxTy; ty++) {
        farDemTileKeys.add(`${farDemZoom}/${tx}/${ty}`);
        satTileKeys.add(`${satZoom}/${tx}/${ty}`);
      }
    }
  }

  // Tier 3 elevation-only tiles (Z=9, or Z=8 when padded vista exceeds ~110km across)
  const ultraFarDemZoom = Math.max(uSpanX, uSpanZ) > ULTRA_FAR_Z8_SPAN_THRESHOLD_M ? 8 : 9;
  const ultraFarDemTileKeys = new Set<string>();
  const uRange = collectTileRangeForRect(
    spline,
    uMinX,
    uMinZ,
    uMinX + (uCols - 1) * uStepM,
    uMinZ + (uRows - 1) * uStepM,
    ultraFarDemZoom
  );

  if (uRange.maxTx - uRange.minTx <= 18 && uRange.maxTy - uRange.minTy <= 18) {
    for (let tx = uRange.minTx; tx <= uRange.maxTx; tx++) {
      for (let ty = uRange.minTy; ty <= uRange.maxTy; ty++) {
        ultraFarDemTileKeys.add(`${ultraFarDemZoom}/${tx}/${ty}`);
      }
    }
  }

  const demTileCoords: TerrariumTileCoord[] = [];
  for (const k of nearDemTileKeys) {
    const [z, x, y] = k.split('/').map(Number);
    demTileCoords.push({ z, x, y });
  }
  for (const k of farDemTileKeys) {
    const [z, x, y] = k.split('/').map(Number);
    demTileCoords.push({ z, x, y });
  }
  for (const k of ultraFarDemTileKeys) {
    const [z, x, y] = k.split('/').map(Number);
    demTileCoords.push({ z, x, y });
  }

  const satRequests: Array<{ key: string; url: string }> = [];
  for (const k of satTileKeys) {
    const [z, x, y] = k.split('/').map(Number);
    satRequests.push({ key: `sat:${k}`, url: esriSatelliteUrl(z, x, y) });
  }

  const satPool = new TileFetchPool({
    maxConcurrent: 6,
    timeoutMs: 6500,
    maxRetries: 1,
    retryDelayMs: 300,
  });

  await Promise.all([
    sharedTerrariumDem.prefetchTiles(demTileCoords, {
      isCancelled,
      maxConcurrent: TERRARIUM_MAX_CONCURRENT,
      timeoutMs: TERRARIUM_TILE_TIMEOUT_MS,
      maxRetries: 1,
      retryDelayMs: 250,
    }),
    satPool.fetchAll(satRequests, isCancelled),
  ]);
  if (isCancelled?.()) {
    satPool.clear();
    return null;
  }

  let tier3TilesLoaded = 0;
  for (const k of ultraFarDemTileKeys) {
    const [z, x, y] = k.split('/').map(Number);
    if (sharedTerrariumDem.hasTile(z, x, y)) tier3TilesLoaded++;
  }

  const sampleDemAtXZ = (x: number, z: number, primaryZoom: number, fallbackZoom: number): number => {
    const { lat, lon } = spline.localXZToLatLon(x, z);
    const v1 = sharedTerrariumDem.sampleElevation(lat, lon, primaryZoom);
    if (v1 !== null && Number.isFinite(v1)) return v1;
    if (fallbackZoom !== primaryZoom) {
      const v2 = sharedTerrariumDem.sampleElevation(lat, lon, fallbackZoom);
      if (v2 !== null && Number.isFinite(v2)) return v2;
    }
    if (ultraFarDemZoom !== primaryZoom && ultraFarDemZoom !== fallbackZoom) {
      const v3 = sharedTerrariumDem.sampleElevation(lat, lon, ultraFarDemZoom);
      if (v3 !== null && Number.isFinite(v3)) return v3;
    }
    return NaN;
  };

  const bilinearRgbScratch: [number, number, number] = [0, 0, 0];
  const sampleSatAtXZ = (x: number, z: number, outRgb: Uint8Array, offset: number): boolean => {
    const { lat, lon } = spline.localXZToLatLon(x, z);
    const p = latLonToTilePixel(lat, lon, satZoom);
    const d = satPool.get(`sat:${satZoom}/${p.tx}/${p.ty}`);
    if (!d) return false;
    sampleRgbBilinear(d, p.px, p.py, bilinearRgbScratch);
    outRgb[offset] = Math.round(bilinearRgbScratch[0]);
    outRgb[offset + 1] = Math.round(bilinearRgbScratch[1]);
    outRgb[offset + 2] = Math.round(bilinearRgbScratch[2]);
    return true;
  };

  // 4. GPX-to-DEM vertical alignment via median bias across ~40 evenly spaced spline points
  const alignDiffs: number[] = [];
  const alignSamples = 40;
  const frame = createRoadFrame3D();
  for (let i = 0; i < alignSamples; i++) {
    const distM = (i / Math.max(1, alignSamples - 1)) * spline.totalDistanceM;
    spline.sampleRoadFrame(distM, 0, frame);
    const rawDemM = sampleDemAtXZ(frame.position.x, frame.position.z, nearDemZoom, farDemZoom);
    if (Number.isFinite(rawDemM)) {
      const splineAbsElevM = spline.baseElevationM + frame.position.y;
      alignDiffs.push(splineAbsElevM - rawDemM);
    }
  }

  // If zero DEM tiles loaded at all (e.g. offline), bail gracefully so caller falls back to synthetic relief
  if (alignDiffs.length === 0) {
    satPool.clear();
    return null;
  }

  alignDiffs.sort((a, b) => a - b);
  const mid = alignDiffs.length >> 1;
  const demVerticalBiasM =
    alignDiffs.length % 2 === 1
      ? alignDiffs[mid]
      : 0.5 * (alignDiffs[mid - 1] + alignDiffs[mid]);

  // 5. Sample Tier 2 Far Vista Heightfield
  const farLen = farCols * farRows;
  const farElevs = new Float32Array(farLen);
  const farRgbCandidate = new Uint8Array(farLen * 3);
  let farSatValid = 0;
  let coastalWaterHits = 0;

  for (let r = 0; r < farRows; r++) {
    const vz = farMinZ + r * farStepM;
    for (let c = 0; c < farCols; c++) {
      const vx = farMinX + c * farStepM;
      const idx = r * farCols + c;
      const rawEle = sampleDemAtXZ(vx, vz, farDemZoom, nearDemZoom);
      farElevs[idx] = rawEle;

      const hasSat = sampleSatAtXZ(vx, vz, farRgbCandidate, idx * 3);
      if (hasSat) farSatValid++;

      if (Number.isFinite(rawEle) && rawEle <= 1.2) {
        const roadHit = spline.queryNearestRoad(vx, vz);
        if (!roadHit || roadHit.distToCenterM > 30) {
          if (hasSat) {
            const sr = farRgbCandidate[idx * 3];
            const sg = farRgbCandidate[idx * 3 + 1];
            const sb = farRgbCandidate[idx * 3 + 2];
            if (sb > sr + 14 && sb > sg + 2) {
              coastalWaterHits++;
            }
          } else if (rawEle <= 0.35 && spline.baseElevationM < 450) {
            coastalWaterHits++;
          }
        }
      }
    }
  }

  fillMissingGridElevations(farElevs, farCols, farRows, spline.baseElevationM - demVerticalBiasM);
  const farRgb = farSatValid > farLen * 0.25 ? farRgbCandidate : null;

  // 6. Sample Tier 1 Near Corridor Chunks (25x25 vertices per 480m x 480m chunk)
  const nearChunks: DemNearChunkSample[] = [];
  const chunkVerts = NEAR_GRID_DIM * NEAR_GRID_DIM;

  for (let i = 0; i < chunkCoords.length; i++) {
    const { cx, cz } = chunkCoords[i];
    const originX = cx * NEAR_CHUNK_SIZE_M;
    const originZ = cz * NEAR_CHUNK_SIZE_M;
    const elevs = new Float32Array(chunkVerts);
    const rgbCandidate = farRgb ? new Uint8Array(chunkVerts * 3) : null;
    let satHits = 0;

    for (let r = 0; r < NEAR_GRID_DIM; r++) {
      const vz = originZ + r * NEAR_VERTEX_STEP_M;
      for (let c = 0; c < NEAR_GRID_DIM; c++) {
        const vx = originX + c * NEAR_VERTEX_STEP_M;
        const idx = r * NEAR_GRID_DIM + c;
        elevs[idx] = sampleDemAtXZ(vx, vz, nearDemZoom, farDemZoom);
        if (rgbCandidate && sampleSatAtXZ(vx, vz, rgbCandidate, idx * 3)) {
          satHits++;
        }
      }
    }

    const fallbackChunkElev =
      spline.queryCorridorDistance(originX + NEAR_CHUNK_SIZE_M * 0.5, originZ + NEAR_CHUNK_SIZE_M * 0.5, 4)?.roadY ??
      0;
    fillMissingGridElevations(
      elevs,
      NEAR_GRID_DIM,
      NEAR_GRID_DIM,
      spline.baseElevationM + fallbackChunkElev - demVerticalBiasM
    );

    nearChunks.push({
      cx,
      cz,
      elevationsM: elevs,
      rgb: rgbCandidate && satHits > chunkVerts * 0.25 ? rgbCandidate : null,
    });
  }

  // 6b. Sample Tier 3 Ultra-Far Heightfield (42km-padded Z9/Z8 elevation only, zero ESRI satellite fetches)
  const ultraFarLen = uCols * uRows;
  const ultraFarElevs = new Float32Array(ultraFarLen);
  for (let r = 0; r < uRows; r++) {
    const vz = uMinZ + r * uStepM;
    for (let c = 0; c < uCols; c++) {
      const vx = uMinX + c * uStepM;
      ultraFarElevs[r * uCols + c] = sampleDemAtXZ(vx, vz, ultraFarDemZoom, farDemZoom);
    }
  }
  fillMissingGridElevations(
    ultraFarElevs,
    uCols,
    uRows,
    spline.baseElevationM - demVerticalBiasM
  );

  satPool.clear();

  const dataset: DemTerrainDataset = {
    schemaVersion: DEM_CACHE_SCHEMA_VERSION,
    courseId: course.id,
    demVerticalBiasM,
    hasCoastalWater: coastalWaterHits >= 12,
    nearChunks,
    farGrid: {
      minX: farMinX,
      minZ: farMinZ,
      stepM: farStepM,
      cols: farCols,
      rows: farRows,
      elevationsM: farElevs,
      rgb: farRgb,
    },
    ultraFarGrid: {
      minX: uMinX,
      minZ: uMinZ,
      stepM: uStepM,
      cols: uCols,
      rows: uRows,
      elevationsM: ultraFarElevs,
      tilesLoaded: tier3TilesLoaded,
      zoom: ultraFarDemZoom,
    },
  };

  saveCachedDemDataset(course, spline.baseElevationM, dataset);
  return dataset;
}
