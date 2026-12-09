/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

export const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
export const OPENFREEMAP_MAX_Z14_TILES = 60;
export const OPENFREEMAP_MAX_TOTAL_TILES = 96;
export const OPENFREEMAP_MAX_CONCURRENT = 4;
export const OPENFREEMAP_TILE_TIMEOUT_MS = 4000;

const TILEJSON_RETRY_COOLDOWN_MS = 60_000;
const DEFAULT_MAX_MEMORY_TILES = 160;

export interface OpenFreeMapTileCoord {
  z: number;
  tx: number;
  ty: number;
}

export interface OpenFreeMapPrefetchOptions {
  maxConcurrent?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  isCancelled?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface OpenFreeMapPrefetchResult {
  requested: number;
  loaded: number;
  failed: number;
  cancelled: boolean;
}

export type OpenFreeMapBytesFetcher = (
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<Uint8Array | null>;

export interface OpenFreeMapTileCacheOptions {
  maxEntries?: number;
  tileJsonUrl?: string;
  tileUrlTemplate?: string | null;
  fetcher?: OpenFreeMapBytesFetcher;
  templateResolver?: (signal?: AbortSignal) => Promise<string | null>;
}

export function tileCoordKey(z: number, tx: number, ty: number): string {
  return `${z}/${tx}/${ty}`;
}

/**
 * Converts a vector-tile local pixel coordinate `(px, py)` (typically in `0..extent`)
 * to geographic `(lat, lon)` degrees.
 */
export function tilePixelToLatLon(
  px: number,
  py: number,
  tileX: number,
  tileY: number,
  zoom: number,
  extent = 4096
): { lat: number; lon: number } {
  const size = extent * Math.pow(2, zoom);
  const x0 = extent * tileX;
  const y0 = extent * tileY;
  const lon = ((px + x0) * 360) / size - 180;
  const lat =
    (360 / Math.PI) * Math.atan(Math.exp((1 - ((py + y0) * 2) / size) * Math.PI)) - 90;
  return { lat, lon };
}

export function decodeOpenFreeMapVectorTile(bytes: Uint8Array): VectorTile | null {
  if (!bytes || bytes.byteLength === 0) return null;
  try {
    return new VectorTile(new PbfReader(bytes));
  } catch {
    return null;
  }
}

async function fetchResponseWithTimeout(
  url: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response | null> {
  if (typeof fetch !== 'function' || externalSignal?.aborted) return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let onExternalAbort: (() => void) | undefined;
  if (controller && externalSignal) {
    onExternalAbort = () => controller.abort();
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer =
    controller && typeof globalThis.setTimeout === 'function'
      ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
      : undefined;
  try {
    return await fetch(url, controller ? { signal: controller.signal } : undefined);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) {
      globalThis.clearTimeout(timer);
    }
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function defaultFetchTileBytes(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Uint8Array | null> {
  const res = await fetchResponseWithTimeout(url, timeoutMs, signal);
  if (!res || !res.ok) return null;
  try {
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) return null;
    return new Uint8Array(buf);
  } catch {
    return null;
  }
}

/**
 * Shared OpenFreeMap vector-tile (.pbf) resolver and bounded in-memory LRU cache.
 * Used by BOTH the pre-race route DEM bridge/tunnel detector (`routeDemElevation.ts`)
 * and the 3D OSM landcover/buildings builder (`osmLandcover3d.ts`) so corridor tiles
 * are fetched once per session with zero API keys.
 */
export class OpenFreeMapTileCache {
  private readonly maxEntries: number;
  private readonly tileJsonUrl: string;
  private readonly fetcher: OpenFreeMapBytesFetcher;
  private readonly customTemplateResolver?: (signal?: AbortSignal) => Promise<string | null>;

  private tileUrlTemplate: string | null = null;
  private tileJsonInflight: Promise<string | null> | null = null;
  private tileJsonLastFailMs = -Infinity;

  private readonly memoryLru = new Map<string, Uint8Array>();
  private readonly inflightTiles = new Map<string, Promise<Uint8Array | null>>();

  constructor(options: OpenFreeMapTileCacheOptions = {}) {
    this.maxEntries = Math.max(16, options.maxEntries ?? DEFAULT_MAX_MEMORY_TILES);
    this.tileJsonUrl = options.tileJsonUrl ?? OPENFREEMAP_TILEJSON_URL;
    this.tileUrlTemplate = options.tileUrlTemplate ?? null;
    this.fetcher = options.fetcher ?? defaultFetchTileBytes;
    this.customTemplateResolver = options.templateResolver;
  }

  public clear(): void {
    this.memoryLru.clear();
    this.inflightTiles.clear();
  }

  public getTileBytes(z: number, tx: number, ty: number): Uint8Array | null {
    const key = tileCoordKey(z, tx, ty);
    const hit = this.memoryLru.get(key);
    if (!hit) return null;
    // Refresh LRU recency
    this.memoryLru.delete(key);
    this.memoryLru.set(key, hit);
    return hit;
  }

  public setTileBytes(z: number, tx: number, ty: number, bytes: Uint8Array): void {
    const key = tileCoordKey(z, tx, ty);
    if (this.memoryLru.has(key)) {
      this.memoryLru.delete(key);
    }
    this.memoryLru.set(key, bytes);
    while (this.memoryLru.size > this.maxEntries) {
      const oldestKey = this.memoryLru.keys().next().value;
      if (oldestKey === undefined) break;
      this.memoryLru.delete(oldestKey);
    }
  }

  public decodeTile(z: number, tx: number, ty: number): VectorTile | null {
    const bytes = this.getTileBytes(z, tx, ty);
    return bytes ? decodeOpenFreeMapVectorTile(bytes) : null;
  }

  public async resolveTileTemplate(
    timeoutMs = OPENFREEMAP_TILE_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (this.tileUrlTemplate) return this.tileUrlTemplate;
    if (signal?.aborted) return null;

    if (this.customTemplateResolver) {
      const resolved = await this.customTemplateResolver(signal);
      if (resolved) this.tileUrlTemplate = resolved;
      return resolved;
    }

    const nowMs = Date.now();
    if (nowMs - this.tileJsonLastFailMs < TILEJSON_RETRY_COOLDOWN_MS) {
      return null;
    }
    if (this.tileJsonInflight) return this.tileJsonInflight;

    this.tileJsonInflight = (async () => {
      const res = await fetchResponseWithTimeout(this.tileJsonUrl, timeoutMs, signal);
      if (!res || !res.ok) {
        this.tileJsonLastFailMs = Date.now();
        return null;
      }
      try {
        const json = (await res.json()) as { tiles?: unknown };
        if (Array.isArray(json?.tiles) && typeof json.tiles[0] === 'string') {
          const tpl = json.tiles[0];
          if (tpl.includes('{z}') && tpl.includes('{x}') && tpl.includes('{y}')) {
            this.tileUrlTemplate = tpl;
            return tpl;
          }
        }
        this.tileJsonLastFailMs = Date.now();
        return null;
      } catch {
        this.tileJsonLastFailMs = Date.now();
        return null;
      } finally {
        this.tileJsonInflight = null;
      }
    })();

    return this.tileJsonInflight;
  }

  public async fetchTileBytes(
    coord: OpenFreeMapTileCoord,
    timeoutMs = OPENFREEMAP_TILE_TIMEOUT_MS,
    signal?: AbortSignal
  ): Promise<Uint8Array | null> {
    const existing = this.getTileBytes(coord.z, coord.tx, coord.ty);
    if (existing) return existing;
    if (signal?.aborted) return null;

    const key = tileCoordKey(coord.z, coord.tx, coord.ty);
    const inflight = this.inflightTiles.get(key);
    if (inflight) return inflight;

    const template = await this.resolveTileTemplate(timeoutMs, signal);
    if (!template || signal?.aborted) return null;

    const url = template
      .replace('{z}', String(coord.z))
      .replace('{x}', String(coord.tx))
      .replace('{y}', String(coord.ty));

    const promise = (async () => {
      try {
        const bytes = await this.fetcher(url, timeoutMs, signal);
        if (bytes && bytes.byteLength > 0) {
          this.setTileBytes(coord.z, coord.tx, coord.ty, bytes);
          return bytes;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.inflightTiles.delete(key);
      }
    })();

    this.inflightTiles.set(key, promise);
    return promise;
  }

  public async prefetchTiles(
    coords: ReadonlyArray<OpenFreeMapTileCoord>,
    options: OpenFreeMapPrefetchOptions = {}
  ): Promise<OpenFreeMapPrefetchResult> {
    const signal = options.signal;
    const isCancelled = options.isCancelled;
    const maxConcurrent = Math.max(1, options.maxConcurrent ?? OPENFREEMAP_MAX_CONCURRENT);
    const timeoutMs = options.timeoutMs ?? OPENFREEMAP_TILE_TIMEOUT_MS;

    // Deduplicate coordinates while preserving order
    const seen = new Set<string>();
    const unique: OpenFreeMapTileCoord[] = [];
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      const key = tileCoordKey(c.z, c.tx, c.ty);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(c);
    }

    const total = unique.length;
    if (total === 0) {
      return { requested: 0, loaded: 0, failed: 0, cancelled: false };
    }
    if (signal?.aborted || isCancelled?.()) {
      return { requested: total, loaded: 0, failed: 0, cancelled: true };
    }

    // Check if any tile actually needs network resolution
    let needNetwork = false;
    for (let i = 0; i < total; i++) {
      const c = unique[i];
      if (!this.getTileBytes(c.z, c.tx, c.ty)) {
        needNetwork = true;
        break;
      }
    }

    if (needNetwork) {
      const tpl = await this.resolveTileTemplate(timeoutMs, signal);
      if (!tpl) {
        let alreadyCached = 0;
        for (let i = 0; i < total; i++) {
          if (this.getTileBytes(unique[i].z, unique[i].tx, unique[i].ty)) alreadyCached++;
        }
        return {
          requested: total,
          loaded: alreadyCached,
          failed: total - alreadyCached,
          cancelled: Boolean(signal?.aborted || isCancelled?.()),
        };
      }
    }

    let cursor = 0;
    let done = 0;
    let loaded = 0;
    let failed = 0;

    const workerCount = Math.min(maxConcurrent, total);
    const workers: Array<Promise<void>> = [];

    for (let w = 0; w < workerCount; w++) {
      workers.push(
        (async () => {
          while (cursor < total) {
            if (signal?.aborted || isCancelled?.()) return;
            const coord = unique[cursor++];
            const bytes = await this.fetchTileBytes(coord, timeoutMs, signal);
            if (signal?.aborted || isCancelled?.()) return;
            done++;
            if (bytes) {
              loaded++;
            } else {
              failed++;
            }
            options.onProgress?.(done, total);
          }
        })()
      );
    }

    await Promise.all(workers);

    return {
      requested: total,
      loaded,
      failed,
      cancelled: Boolean(signal?.aborted || isCancelled?.()),
    };
  }
}

export function createOpenFreeMapTileCache(
  options?: OpenFreeMapTileCacheOptions
): OpenFreeMapTileCache {
  return new OpenFreeMapTileCache(options);
}

export const sharedOpenFreeMapTiles = createOpenFreeMapTileCache();
