/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Non-blocking Web Worker pipeline for World Engine V2 terrain chunks.
 *
 * Responsibilities:
 *  - Fetch & decode AWS Terrarium DEM tiles (z=13 for LOD 0/1, z=10 for LOD 2)
 *    with IndexedDB persistence + 128-tile in-worker LRU cache
 *  - Resolve OpenFreeMap TileJSON once from `https://tiles.openfreemap.org/planet`
 *    and decode `.pbf` MVT tiles (z=14 for LOD 0/1, z=12 for LOD 2) via `@mapbox/vector-tile` + `pbf`
 *  - Cap concurrent network fetches to 4 in-flight requests
 *  - Rasterize `landcover`, `landuse`, `water`, and `roadSegments` into `splatRgba` and `controlRg`
 *  - Extract chunk-local `building` footprints for LOD 0 & LOD 1
 *  - Build carved, water-depressed, skirted chunk geometry + `heightMapF16` and zero-copy transfer
 */

import { classifyRings, VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import {
  getCoveringTiles,
  latLonToLocalXZ,
  latLonToTileXY,
  localXZToLatLon,
  tilePixelToLatLon,
} from './geoProjection.ts';
import {
  buildTerrainChunkPayload,
  classifyOpenMapTilesSplat,
  decodeTerrariumRgb,
  packSplatAndWaterMasks,
  rasterizeRoadDistanceMask,
  resolveBuildingHeightMeters,
  type ChunkElevationSampler,
} from './terrainChunkBuilder.ts';
import {
  collectChunkPayloadTransferables,
  CONTROL_TEXTURE_SIZE,
  DEFAULT_CHUNK_SEGMENTS_BY_LOD,
  SPLAT_TEXTURE_SIZE,
  type BuildingFootprint,
  type ChunkBuildStats,
  type ChunkLod,
  type ChunkRequest,
  type TerrainWorkerCommand,
  type TerrainWorkerMessage,
} from './terrainTypes.ts';
import { makeDemTileKey, makeMvtTileKey, sharedTileCache } from './tileCache.ts';

interface WorkerScopeMinimal {
  onmessage: ((ev: MessageEvent<TerrainWorkerCommand>) => void) | null;
  postMessage(message: TerrainWorkerMessage, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerScopeMinimal;

const TERRARIUM_URL_TEMPLATE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const OPENFREEMAP_TILEJSON_URL = 'https://tiles.openfreemap.org/planet';
const MAX_CONCURRENT_FETCHES = 4;
const DEM_LRU_CAPACITY = 128;
const MVT_LRU_CAPACITY = 64;
const FETCH_TIMEOUT_MS = 12000;

// ---------------------------------------------------------------------------
// Concurrency-capped network fetcher (max 4 in-flight requests)
// ---------------------------------------------------------------------------

class FetchSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = Math.max(1, limit);
  }

  public async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const fetchSemaphore = new FetchSemaphore(MAX_CONCURRENT_FETCHES);

async function fetchWithTimeout(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, {
      mode: 'cors',
      signal: controller?.signal,
    });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Generic in-worker LRU cache
// ---------------------------------------------------------------------------

class LruCache<V> {
  private readonly maxEntries: number;
  private readonly map = new Map<string, V>();

  constructor(maxEntries: number) {
    this.maxEntries = maxEntries;
  }

  public get(key: string): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  public set(key: string, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }
}

// Decoded Terrarium height grids (256x256 Float32Array in meters ASL)
const demTileLru = new LruCache<Float32Array | null>(DEM_LRU_CAPACITY);
const demInFlight = new Map<string, Promise<Float32Array | null>>();

// Raw MVT ArrayBuffers cached in worker memory
const mvtTileLru = new LruCache<ArrayBuffer | null>(MVT_LRU_CAPACITY);
const mvtInFlight = new Map<string, Promise<ArrayBuffer | null>>();

// Reused 256x256 OffscreenCanvases
let demDecodeCanvas: OffscreenCanvas | null = null;
let demDecodeCtx: OffscreenCanvasRenderingContext2D | null = null;

let biomeCanvas: OffscreenCanvas | null = null;
let biomeCtx: OffscreenCanvasRenderingContext2D | null = null;

let urbanWaterCanvas: OffscreenCanvas | null = null;
let urbanWaterCtx: OffscreenCanvasRenderingContext2D | null = null;

function ensureDemDecodeContext(): OffscreenCanvasRenderingContext2D | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  if (!demDecodeCanvas) {
    demDecodeCanvas = new OffscreenCanvas(256, 256);
    demDecodeCtx = demDecodeCanvas.getContext('2d', { willReadFrequently: true });
  }
  return demDecodeCtx;
}

function ensureRasterContexts(): {
  biome: OffscreenCanvasRenderingContext2D;
  urbanWater: OffscreenCanvasRenderingContext2D;
} | null {
  if (typeof OffscreenCanvas === 'undefined') return null;
  if (!biomeCanvas) {
    biomeCanvas = new OffscreenCanvas(SPLAT_TEXTURE_SIZE, SPLAT_TEXTURE_SIZE);
    biomeCtx = biomeCanvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }
  if (!urbanWaterCanvas) {
    urbanWaterCanvas = new OffscreenCanvas(CONTROL_TEXTURE_SIZE, CONTROL_TEXTURE_SIZE);
    urbanWaterCtx = urbanWaterCanvas.getContext('2d', { willReadFrequently: true, alpha: false });
  }
  if (!biomeCtx || !urbanWaterCtx) return null;
  return { biome: biomeCtx, urbanWater: urbanWaterCtx };
}

// ---------------------------------------------------------------------------
// AWS Terrarium DEM loading & decoding
// ---------------------------------------------------------------------------

async function decodeTerrariumBuffer(buffer: ArrayBuffer): Promise<Float32Array | null> {
  const ctx = ensureDemDecodeContext();
  if (!ctx || typeof createImageBitmap === 'undefined') return null;

  let bitmap: ImageBitmap | null = null;
  try {
    const blob = new Blob([buffer], { type: 'image/png' });
    bitmap = await createImageBitmap(blob);
    ctx.clearRect(0, 0, 256, 256);
    ctx.drawImage(bitmap, 0, 0, 256, 256);
    const imgData = ctx.getImageData(0, 0, 256, 256).data;
    const heights = new Float32Array(256 * 256);
    for (let i = 0; i < 256 * 256; i++) {
      const o = i * 4;
      heights[i] = decodeTerrariumRgb(imgData[o], imgData[o + 1], imgData[o + 2]);
    }
    return heights;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

async function loadDemTile(
  z: number,
  x: number,
  y: number,
  offlineOnly: boolean,
  stats: ChunkBuildStats
): Promise<Float32Array | null> {
  const key = makeDemTileKey(z, x, y);
  const memHit = demTileLru.get(key);
  if (memHit !== undefined) {
    if (memHit !== null) stats.demTilesCached++;
    return memHit;
  }

  const pending = demInFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<Float32Array | null> => {
    try {
      const cachedBuf = await sharedTileCache.get(key);
      if (cachedBuf) {
        const decoded = await decodeTerrariumBuffer(cachedBuf);
        demTileLru.set(key, decoded);
        if (decoded) stats.demTilesCached++;
        return decoded;
      }

      if (offlineOnly) {
        return null;
      }

      const url = TERRARIUM_URL_TEMPLATE.replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));

      const rawBuf = await fetchSemaphore.run(async () => {
        const resp = await fetchWithTimeout(url);
        if (!resp.ok) return null;
        return resp.arrayBuffer();
      });

      if (!rawBuf || rawBuf.byteLength === 0) {
        return null;
      }

      stats.demTilesFetched++;
      void sharedTileCache.put(key, rawBuf);
      const decoded = await decodeTerrariumBuffer(rawBuf);
      demTileLru.set(key, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      demInFlight.delete(key);
    }
  })();

  demInFlight.set(key, task);
  return task;
}

// ---------------------------------------------------------------------------
// OpenFreeMap TileJSON discovery & MVT tile loading
// ---------------------------------------------------------------------------

let openFreeMapTileTemplate: string | null = null;
let openFreeMapDiscoveryPromise: Promise<string | null> | null = null;

async function resolveOpenFreeMapTileUrlTemplate(offlineOnly: boolean): Promise<string | null> {
  if (openFreeMapTileTemplate) return openFreeMapTileTemplate;
  if (offlineOnly) return null;
  if (openFreeMapDiscoveryPromise) return openFreeMapDiscoveryPromise;

  openFreeMapDiscoveryPromise = (async (): Promise<string | null> => {
    try {
      const json = await fetchSemaphore.run(async () => {
        const resp = await fetchWithTimeout(OPENFREEMAP_TILEJSON_URL);
        if (!resp.ok) return null;
        return (await resp.json()) as { tiles?: string[] };
      });
      if (json && Array.isArray(json.tiles) && typeof json.tiles[0] === 'string') {
        openFreeMapTileTemplate = json.tiles[0];
        return openFreeMapTileTemplate;
      }
      return null;
    } catch {
      return null;
    } finally {
      // Allow retry later if discovery failed (e.g., temporary offline)
      if (!openFreeMapTileTemplate) {
        openFreeMapDiscoveryPromise = null;
      }
    }
  })();

  return openFreeMapDiscoveryPromise;
}

async function loadMvtTile(
  z: number,
  x: number,
  y: number,
  offlineOnly: boolean,
  stats: ChunkBuildStats
): Promise<ArrayBuffer | null> {
  const key = makeMvtTileKey(z, x, y);
  const memHit = mvtTileLru.get(key);
  if (memHit !== undefined) {
    if (memHit !== null) stats.mvtTilesCached++;
    return memHit;
  }

  const pending = mvtInFlight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<ArrayBuffer | null> => {
    try {
      const cachedBuf = await sharedTileCache.get(key);
      if (cachedBuf) {
        mvtTileLru.set(key, cachedBuf);
        stats.mvtTilesCached++;
        return cachedBuf;
      }

      if (offlineOnly) return null;

      const template = await resolveOpenFreeMapTileUrlTemplate(offlineOnly);
      if (!template) return null;

      const url = template
        .replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y));

      const rawBuf = await fetchSemaphore.run(async () => {
        const resp = await fetchWithTimeout(url);
        if (!resp.ok) return null;
        return resp.arrayBuffer();
      });

      if (!rawBuf || rawBuf.byteLength === 0) return null;

      stats.mvtTilesFetched++;
      void sharedTileCache.put(key, rawBuf);
      mvtTileLru.set(key, rawBuf);
      return rawBuf;
    } catch {
      return null;
    } finally {
      mvtInFlight.delete(key);
    }
  })();

  mvtInFlight.set(key, task);
  return task;
}

// ---------------------------------------------------------------------------
// MVT polygon rasterization & building extraction
// ---------------------------------------------------------------------------

interface DecodedMvtEntry {
  x: number;
  y: number;
  z: number;
  tile: VectorTile;
}

function drawVectorPolygonOnCanvas(
  ctx: OffscreenCanvasRenderingContext2D,
  rings: Array<Array<{ x: number; y: number }>>,
  tx: number,
  ty: number,
  tz: number,
  extent: number,
  request: ChunkRequest,
  canvasSize: number
): void {
  const invSize = canvasSize / request.sizeM;
  ctx.beginPath();
  let drewAny = false;

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    if (ring.length < 3) continue;
    for (let i = 0; i < ring.length; i++) {
      const pt = ring[i];
      const geo = tilePixelToLatLon(tx, ty, tz, pt.x, pt.y, extent);
      const local = latLonToLocalXZ(
        geo.lat,
        geo.lon,
        request.originLat,
        request.originLon,
        request.cosRefLat
      );
      const px = (local.x - request.minX) * invSize;
      const pz = (local.z - request.minZ) * invSize;
      if (i === 0) {
        ctx.moveTo(px, pz);
      } else {
        ctx.lineTo(px, pz);
      }
    }
    ctx.closePath();
    drewAny = true;
  }

  if (drewAny) {
    ctx.fill('evenodd');
  }
}

function rasterizeMvtToSplatAndWater(
  decodedTiles: DecodedMvtEntry[],
  request: ChunkRequest,
  splatRgba: Uint8Array,
  controlRg: Uint8Array
): boolean {
  const ctxs = ensureRasterContexts();
  if (!ctxs || decodedTiles.length === 0) {
    packSplatAndWaterMasks(null, null, splatRgba, controlRg);
    return false;
  }

  const { biome, urbanWater } = ctxs;
  const size = SPLAT_TEXTURE_SIZE;

  // Canvas A: Base 100% Grass (#ff0000), then farmland (#0000ff), grass (#ff0000), forest (#00ff00)
  biome.globalCompositeOperation = 'source-over';
  biome.fillStyle = '#ff0000';
  biome.fillRect(0, 0, size, size);

  // Canvas B: Clear (#000000), urban in R (#ff0000), water in G (#00ff00) via additive 'lighter'
  urbanWater.globalCompositeOperation = 'source-over';
  urbanWater.fillStyle = '#000000';
  urbanWater.fillRect(0, 0, size, size);

  // Pass 1: Landuse & Landcover biomes (ordered farmland -> grass -> forest; urban on mask canvas)
  const biomeDrawQueue: Array<{
    channel: 'farmland' | 'grass' | 'forest' | 'urban';
    rings: Array<Array<{ x: number; y: number }>>;
    tx: number;
    ty: number;
    tz: number;
    extent: number;
  }> = [];

  for (let t = 0; t < decodedTiles.length; t++) {
    const entry = decodedTiles[t];
    const layerNames = ['landuse', 'landcover'] as const;
    for (let l = 0; l < layerNames.length; l++) {
      const layerName = layerNames[l];
      const layer = entry.tile.layers[layerName];
      if (!layer) continue;

      for (let fi = 0; fi < layer.length; fi++) {
        const feat = layer.feature(fi);
        if (feat.type !== 3) continue; // Polygon only
        const channel = classifyOpenMapTilesSplat(layerName, feat.properties?.class);
        if (!channel) continue;
        const rings = feat.loadGeometry();
        if (!rings || rings.length === 0) continue;
        biomeDrawQueue.push({
          channel,
          rings,
          tx: entry.x,
          ty: entry.y,
          tz: entry.z,
          extent: feat.extent || layer.extent || 4096,
        });
      }
    }
  }

  const order: Array<'farmland' | 'grass' | 'forest'> = ['farmland', 'grass', 'forest'];
  const colorByChannel: Record<'farmland' | 'grass' | 'forest', string> = {
    grass: '#ff0000',
    forest: '#00ff00',
    farmland: '#0000ff',
  };

  for (let oi = 0; oi < order.length; oi++) {
    const ch = order[oi];
    biome.fillStyle = colorByChannel[ch];
    for (let i = 0; i < biomeDrawQueue.length; i++) {
      const item = biomeDrawQueue[i];
      if (item.channel !== ch) continue;
      drawVectorPolygonOnCanvas(
        biome,
        item.rings,
        item.tx,
        item.ty,
        item.tz,
        item.extent,
        request,
        size
      );
    }
  }

  // Urban polygons -> R channel of urbanWater canvas
  urbanWater.globalCompositeOperation = 'source-over';
  urbanWater.fillStyle = '#ff0000';
  for (let i = 0; i < biomeDrawQueue.length; i++) {
    const item = biomeDrawQueue[i];
    if (item.channel !== 'urban') continue;
    drawVectorPolygonOnCanvas(
      urbanWater,
      item.rings,
      item.tx,
      item.ty,
      item.tz,
      item.extent,
      request,
      size
    );
  }

  // Water polygons -> G channel of urbanWater canvas (additive so it preserves R=urban)
  urbanWater.globalCompositeOperation = 'lighter';
  urbanWater.fillStyle = '#00ff00';
  for (let t = 0; t < decodedTiles.length; t++) {
    const entry = decodedTiles[t];
    const waterLayer = entry.tile.layers['water'];
    if (!waterLayer) continue;

    for (let fi = 0; fi < waterLayer.length; fi++) {
      const feat = waterLayer.feature(fi);
      if (feat.type !== 3) continue;
      const rings = feat.loadGeometry();
      if (!rings || rings.length === 0) continue;
      drawVectorPolygonOnCanvas(
        urbanWater,
        rings,
        entry.x,
        entry.y,
        entry.z,
        feat.extent || waterLayer.extent || 4096,
        request,
        size
      );
    }
  }
  urbanWater.globalCompositeOperation = 'source-over';

  const biomeImg = biome.getImageData(0, 0, size, size).data;
  const maskImg = urbanWater.getImageData(0, 0, size, size).data;
  packSplatAndWaterMasks(biomeImg, maskImg, splatRgba, controlRg);
  return true;
}

function extractBuildingsFromMvt(
  decodedTiles: DecodedMvtEntry[],
  request: ChunkRequest
): BuildingFootprint[] {
  if (request.lod === 2 || decodedTiles.length === 0) return [];

  const buildings: BuildingFootprint[] = [];
  const seenKeys = new Set<string>();
  const sizeM = request.sizeM;

  for (let t = 0; t < decodedTiles.length; t++) {
    const entry = decodedTiles[t];
    const layer = entry.tile.layers['building'];
    if (!layer) continue;

    for (let fi = 0; fi < layer.length; fi++) {
      const feat = layer.feature(fi);
      if (feat.type !== 3) continue; // Polygon only
      if (feat.properties?.hide_3d === true) continue;

      const rawRings = feat.loadGeometry();
      if (!rawRings || rawRings.length === 0) continue;
      const extent = feat.extent || layer.extent || 4096;
      const polygons = classifyRings(rawRings);

      for (let pi = 0; pi < polygons.length; pi++) {
        const poly = polygons[pi];
        if (!poly || poly.length === 0 || poly[0].length < 3) continue;

        let totalVerts = 0;
        for (let ri = 0; ri < poly.length; ri++) {
          totalVerts += poly[ri].length;
        }
        if (totalVerts < 3 || totalVerts > 65535) continue;

        const packedCoords = new Float32Array(totalVerts * 2);
        const ringLengths = new Uint16Array(poly.length);
        let ptr = 0;
        let outerSumX = 0;
        let outerSumZ = 0;
        let outerCount = 0;

        for (let ri = 0; ri < poly.length; ri++) {
          const ring = poly[ri];
          ringLengths[ri] = ring.length;
          for (let vi = 0; vi < ring.length; vi++) {
            const pt = ring[vi];
            const geo = tilePixelToLatLon(entry.x, entry.y, entry.z, pt.x, pt.y, extent);
            const local = latLonToLocalXZ(
              geo.lat,
              geo.lon,
              request.originLat,
              request.originLon,
              request.cosRefLat
            );
            const cx = local.x - request.minX;
            const cz = local.z - request.minZ;
            packedCoords[ptr++] = cx;
            packedCoords[ptr++] = cz;
            if (ri === 0) {
              outerSumX += cx;
              outerSumZ += cz;
              outerCount++;
            }
          }
        }

        if (outerCount < 3) continue;
        const centroidX = outerSumX / outerCount;
        const centroidZ = outerSumZ / outerCount;

        // Assign each building exclusively to the chunk containing its outer-ring centroid
        if (centroidX < 0 || centroidX >= sizeM || centroidZ < 0 || centroidZ >= sizeM) {
          continue;
        }

        const dedupeKey =
          typeof feat.id === 'number'
            ? `id:${feat.id}:${pi}`
            : `c:${Math.round(centroidX * 2)}:${Math.round(centroidZ * 2)}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        const height = resolveBuildingHeightMeters(feat.properties, centroidX, centroidZ);
        buildings.push({
          rings: packedCoords,
          ringLengths,
          baseY: 0, // grounded onto final carved heightfield inside buildTerrainChunkPayload
          height,
        });
      }
    }
  }

  return buildings;
}

// ---------------------------------------------------------------------------
// Main chunk build orchestrator
// ---------------------------------------------------------------------------

function getDemZoomForLod(lod: ChunkLod): number {
  return lod === 2 ? 10 : 13;
}

function getMvtZoomForLod(lod: ChunkLod): number {
  return lod === 2 ? 12 : 14;
}

async function handleBuildChunk(request: ChunkRequest): Promise<void> {
  const t0 = performance.now();
  const segments = Math.max(
    4,
    Math.floor(request.segments ?? DEFAULT_CHUNK_SEGMENTS_BY_LOD[request.lod])
  );
  const cellM = request.sizeM / segments;
  const offlineOnly = Boolean(request.offlineOnly);

  const stats: ChunkBuildStats = {
    buildMs: 0,
    demTilesFetched: 0,
    demTilesCached: 0,
    mvtTilesFetched: 0,
    mvtTilesCached: 0,
    usedFallbackDem: false,
    usedFallbackMvt: false,
  };

  // Geographic bounding box covering padded chunk bounds (+2 cells margin for bilinear edge taps)
  const padM = cellM * 2;
  const nw = localXZToLatLon(
    request.minX - padM,
    request.minZ - padM,
    request.originLat,
    request.originLon,
    request.cosRefLat
  );
  const se = localXZToLatLon(
    request.minX + request.sizeM + padM,
    request.minZ + request.sizeM + padM,
    request.originLat,
    request.originLon,
    request.cosRefLat
  );
  const minLat = Math.min(nw.lat, se.lat);
  const maxLat = Math.max(nw.lat, se.lat);
  const minLon = Math.min(nw.lon, se.lon);
  const maxLon = Math.max(nw.lon, se.lon);

  const demZoom = getDemZoomForLod(request.lod);
  const mvtZoom = getMvtZoomForLod(request.lod);

  const demTileCoords = getCoveringTiles(minLat, maxLat, minLon, maxLon, demZoom);
  const mvtTileCoords = getCoveringTiles(minLat, maxLat, minLon, maxLon, mvtZoom);

  // Fetch DEM & MVT tiles concurrently (capped to 4 in-flight via fetchSemaphore)
  const demMap = new Map<string, Float32Array>();
  const decodedMvts: DecodedMvtEntry[] = [];

  await Promise.all([
    Promise.all(
      demTileCoords.map(async (tc) => {
        const grid = await loadDemTile(tc.z, tc.x, tc.y, offlineOnly, stats);
        if (grid) {
          demMap.set(`${tc.x}/${tc.y}`, grid);
        }
      })
    ),
    Promise.all(
      mvtTileCoords.map(async (tc) => {
        const buf = await loadMvtTile(tc.z, tc.x, tc.y, offlineOnly, stats);
        if (!buf) return;
        try {
          const tile = new VectorTile(new PbfReader(new Uint8Array(buf)));
          decodedMvts.push({ x: tc.x, y: tc.y, z: tc.z, tile });
        } catch {
          // Ignore malformed vector tile
        }
      })
    ),
  ]);

  if (demMap.size === 0) {
    stats.usedFallbackDem = true;
  }
  if (decodedMvts.length === 0) {
    stats.usedFallbackMvt = true;
  }

  // Bilinear Terrarium DEM elevation sampler across covering tiles
  const nTilesAtZoom = 2 ** demZoom;
  const sampleDemPixel = (tx: number, ty: number, px: number, py: number): number | null => {
    let adjTx = tx;
    let adjTy = ty;
    let adjPx = px;
    let adjPy = py;

    if (adjPx >= 256) {
      adjTx = (adjTx + 1) % nTilesAtZoom;
      adjPx -= 256;
    } else if (adjPx < 0) {
      adjTx = (adjTx - 1 + nTilesAtZoom) % nTilesAtZoom;
      adjPx += 256;
    }
    if (adjPy >= 256) {
      adjTy = Math.min(nTilesAtZoom - 1, adjTy + 1);
      adjPy -= 256;
    } else if (adjPy < 0) {
      adjTy = Math.max(0, adjTy - 1);
      adjPy += 256;
    }

    const tile = demMap.get(`${adjTx}/${adjTy}`);
    if (!tile) return null;
    const clampedX = adjPx < 0 ? 0 : adjPx > 255 ? 255 : adjPx;
    const clampedY = adjPy < 0 ? 0 : adjPy > 255 ? 255 : adjPy;
    return tile[clampedY * 256 + clampedX];
  };

  const elevationSampler: ChunkElevationSampler = {
    sampleLocalY(worldX: number, worldZ: number): number | null {
      if (demMap.size === 0) return null;
      const geo = localXZToLatLon(
        worldX,
        worldZ,
        request.originLat,
        request.originLon,
        request.cosRefLat
      );
      const tc = latLonToTileXY(geo.lat, geo.lon, demZoom, 256);
      const x0 = Math.floor(tc.pixelX);
      const y0 = Math.floor(tc.pixelY);
      const fx = tc.pixelX - x0;
      const fy = tc.pixelY - y0;

      const h00 = sampleDemPixel(tc.x, tc.y, x0, y0);
      if (h00 === null) return null;
      const h10 = sampleDemPixel(tc.x, tc.y, x0 + 1, y0) ?? h00;
      const h01 = sampleDemPixel(tc.x, tc.y, x0, y0 + 1) ?? h00;
      const h11 = sampleDemPixel(tc.x, tc.y, x0 + 1, y0 + 1) ?? h10;

      const top = h00 + (h10 - h00) * fx;
      const bot = h01 + (h11 - h01) * fx;
      const elevM = top + (bot - top) * fy;
      return elevM - request.baseElevationM;
    },
  };

  // Allocate transferable splat & control buffers
  const splatRgba = new Uint8Array(SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE * 4);
  const controlRg = new Uint8Array(CONTROL_TEXTURE_SIZE * CONTROL_TEXTURE_SIZE * 2);

  // Rasterize MVT landcover/landuse/water + analytic roadbed distance mask
  const rasterizedMvt = rasterizeMvtToSplatAndWater(decodedMvts, request, splatRgba, controlRg);
  if (!rasterizedMvt) {
    stats.usedFallbackMvt = true;
  }
  rasterizeRoadDistanceMask(
    controlRg,
    request.minX,
    request.minZ,
    request.sizeM,
    request.roadSegments
  );

  // Extract buildings (gated by graphics preset: Low = LOD 0 only, Med/High/Ultra = LOD 0+1)
  const wantBuildings = request.includeBuildings ?? (request.lod === 0 || request.lod === 1);
  const rawBuildings = wantBuildings ? extractBuildingsFromMvt(decodedMvts, request) : [];

  const payload = buildTerrainChunkPayload({
    request,
    elevationSampler,
    splatRgba,
    controlRg,
    buildings: rawBuildings,
    stats,
  });

  payload.stats.buildMs = Number((performance.now() - t0).toFixed(2));

  const transferables = collectChunkPayloadTransferables(payload);
  workerScope.postMessage({ type: 'chunk-result', payload }, transferables);
}

workerScope.onmessage = (event: MessageEvent<TerrainWorkerCommand>) => {
  const data = event.data;
  if (!data || data.type !== 'build-chunk') return;

  handleBuildChunk(data.request).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({
      type: 'chunk-error',
      error: {
        requestId: data.request.requestId,
        chunkKey: data.request.chunkKey,
        error: message,
      },
    });
  });
};
