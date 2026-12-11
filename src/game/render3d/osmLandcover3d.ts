/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { appHeavyStorage } from '../appStorage.ts';
import {
  OPENFREEMAP_MAX_CONCURRENT,
  OPENFREEMAP_MAX_TOTAL_TILES,
  OPENFREEMAP_MAX_Z14_TILES,
  OPENFREEMAP_TILE_TIMEOUT_MS,
  decodeOpenFreeMapVectorTile,
  sharedOpenFreeMapTiles,
  type OpenFreeMapTileCoord,
} from '../openFreeMapTiles.ts';
import type { CourseRoute } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { latLonToTilePixel } from './demGridSampler3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';

export const OSM_SCENERY_CACHE_VERSION = 2;
const OSM_SCENERY_CACHE_KEY_PREFIX = 'velopixel_3d_osm_scenery_v2:';

const OSM_CORRIDOR_TILE_PAD_M = 350;
export const OSM_MASK_CELL_M = 20;
const OSM_MASK_CORRIDOR_M = 400;

const MAX_Z14_TILES_BEFORE_Z13 = OPENFREEMAP_MAX_Z14_TILES;
const MAX_TOTAL_OSM_TILES = OPENFREEMAP_MAX_TOTAL_TILES;
const MAX_CONCURRENT_OSM_TILES = OPENFREEMAP_MAX_CONCURRENT;
const OSM_TILE_TIMEOUT_MS = OPENFREEMAP_TILE_TIMEOUT_MS;

const MAX_OSM_BUILDINGS = 2400;
const MIN_BUILDING_ROAD_DIST_M = 11.5;
const MAX_BUILDING_ROAD_DIST_M = 340;
const METERS_PER_DEGREE_LAT = 111194.92664455873;

const MASK_FOREST = 1;
const MASK_TOWN = 2;
const MASK_PARK = 4;
const MASK_WATER = 8;
const MAX_CACHE_JSON_CHARS = 1_800_000;

export interface OsmBuildingFootprint3D {
  x: number;
  z: number;
  widthM: number;
  depthM: number;
  heightM: number;
  yawRad: number;
  distToRoadM: number;
}

export interface OsmSceneryDataset3D {
  source: 'openfreemap' | 'fallback';
  tilesLoaded: number;
  zoom: number;
  cellSizeM: number;
  cellMasks: Map<number, number>;
  buildings: OsmBuildingFootprint3D[];
  isForestAt(x: number, z: number): boolean;
  isTownAt(x: number, z: number): boolean;
  isParkAt(x: number, z: number): boolean;
  isWaterAt(x: number, z: number): boolean;
}

interface SerializedOsmSceneryDataset {
  v: number;
  id: string;
  distKm: number;
  tilesLoaded: number;
  zoom: number;
  cellSizeM: number;
  /** Packed triplets [gx, gz, mask, ...] */
  cells: number[];
  /** Packed tuples [x, z, widthM, depthM, heightM, yawRad, distToRoadM, ...] */
  buildings: number[];
}

interface LatLonAffineTransform {
  originLat: number;
  originLon: number;
  metersPerDegLon: number;
  metersPerDegLat: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function packMaskCell(gx: number, gz: number): number {
  return (gx + 131072) * 262144 + (gz + 131072);
}

function buildAffineTransform(spline: CourseSpline3D): LatLonAffineTransform {
  const o = spline.localXZToLatLon(0, 0);
  const e = spline.localXZToLatLon(1000, 0);
  const s = spline.localXZToLatLon(0, 1000);
  const dLon = e.lon - o.lon;
  const dLat = o.lat - s.lat;
  return {
    originLat: o.lat,
    originLon: o.lon,
    metersPerDegLon: Math.abs(dLon) > 1e-9 ? 1000 / dLon : METERS_PER_DEGREE_LAT * Math.cos((o.lat * Math.PI) / 180),
    metersPerDegLat: Math.abs(dLat) > 1e-9 ? 1000 / dLat : METERS_PER_DEGREE_LAT,
  };
}

function tileCoordToLocalXZ(
  px: number,
  py: number,
  x0: number,
  y0: number,
  size: number,
  xf: LatLonAffineTransform
): { x: number; z: number } {
  const lon = ((px + x0) * 360) / size - 180;
  const lat =
    (360 / Math.PI) * Math.atan(Math.exp((1 - ((py + y0) * 2) / size) * Math.PI)) - 90;
  return {
    x: (lon - xf.originLon) * xf.metersPerDegLon,
    z: (xf.originLat - lat) * xf.metersPerDegLat,
  };
}

function createMaskBackedDataset(
  source: 'openfreemap' | 'fallback',
  tilesLoaded: number,
  zoom: number,
  cellSizeM: number,
  cellMasks: Map<number, number>,
  buildings: OsmBuildingFootprint3D[]
): OsmSceneryDataset3D {
  const invCell = 1 / cellSizeM;
  return {
    source,
    tilesLoaded,
    zoom,
    cellSizeM,
    cellMasks,
    buildings,
    isForestAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_FOREST) !== 0;
    },
    isTownAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_TOWN) !== 0;
    },
    isParkAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_PARK) !== 0;
    },
    isWaterAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_WATER) !== 0;
    },
  };
}

/**
 * Instant, zero-network fallback dataset backed by Terrain3D's procedural/DEM landcover mask
 * and CourseRoute.urbanZones so roadsides always populate cleanly offline or on non-GPX stages.
 */
export function createFallbackOsmSceneryDataset(
  spline: CourseSpline3D,
  terrain: Terrain3D,
  course: CourseRoute
): OsmSceneryDataset3D {
  const urbanZones = Array.isArray(course.urbanZones) ? course.urbanZones : [];
  return {
    source: 'fallback',
    tilesLoaded: 0,
    zoom: 0,
    cellSizeM: OSM_MASK_CELL_M,
    cellMasks: new Map(),
    buildings: [],
    isForestAt(x: number, z: number): boolean {
      return terrain.sampleTerrainCover(x, z) === 'forest';
    },
    isTownAt(x: number, z: number): boolean {
      const hit = spline.queryNearestRoad(x, z);
      if (!hit || hit.distToCenterM > 280) return false;
      if (urbanZones.length === 0) return false;
      const d = hit.distAlongCourseM;
      for (let i = 0; i < urbanZones.length; i++) {
        if (d >= urbanZones[i].startM && d <= urbanZones[i].endM) {
          return true;
        }
      }
      return false;
    },
    isParkAt(_x: number, _z: number): boolean {
      return false;
    },
    isWaterAt(x: number, z: number): boolean {
      return terrain.sampleTerrainCover(x, z) === 'water';
    },
  };
}

function getCacheKey(courseId: string): string {
  return `${OSM_SCENERY_CACHE_KEY_PREFIX}${courseId}`;
}

export function loadCachedOsmSceneryDataset(course: CourseRoute): OsmSceneryDataset3D | null {
  if (!course?.id) return null;
  try {
    const raw = appHeavyStorage.getItem(getCacheKey(course.id));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SerializedOsmSceneryDataset>;
    if (
      parsed.v !== OSM_SCENERY_CACHE_VERSION ||
      parsed.id !== course.id ||
      Math.abs((parsed.distKm ?? 0) - course.totalDistanceKm) > 0.2 ||
      !Array.isArray(parsed.cells) ||
      !Array.isArray(parsed.buildings) ||
      !Number.isFinite(parsed.tilesLoaded) ||
      (parsed.tilesLoaded ?? 0) <= 0
    ) {
      return null;
    }

    const cellSizeM =
      typeof parsed.cellSizeM === 'number' && parsed.cellSizeM > 0 ? parsed.cellSizeM : OSM_MASK_CELL_M;
    const cellMasks = new Map<number, number>();
    const flatCells = parsed.cells;
    for (let i = 0; i + 2 < flatCells.length; i += 3) {
      cellMasks.set(packMaskCell(flatCells[i], flatCells[i + 1]), flatCells[i + 2]);
    }

    const buildings: OsmBuildingFootprint3D[] = [];
    const flatB = parsed.buildings;
    for (let i = 0; i + 6 < flatB.length; i += 7) {
      buildings.push({
        x: flatB[i],
        z: flatB[i + 1],
        widthM: flatB[i + 2],
        depthM: flatB[i + 3],
        heightM: flatB[i + 4],
        yawRad: flatB[i + 5],
        distToRoadM: flatB[i + 6],
      });
    }

    return createMaskBackedDataset(
      'openfreemap',
      parsed.tilesLoaded!,
      typeof parsed.zoom === 'number' ? parsed.zoom : 14,
      cellSizeM,
      cellMasks,
      buildings
    );
  } catch {
    return null;
  }
}

function saveCachedOsmSceneryDataset(course: CourseRoute, dataset: OsmSceneryDataset3D): void {
  if (!course?.id || dataset.source !== 'openfreemap' || dataset.tilesLoaded <= 0) return;
  try {
    const cells: number[] = [];
    dataset.cellMasks.forEach((mask, key) => {
      const gx = Math.floor(key / 262144) - 131072;
      const gz = (key % 262144) - 131072;
      cells.push(gx, gz, mask);
    });

    const buildings: number[] = [];
    for (let i = 0; i < dataset.buildings.length; i++) {
      const b = dataset.buildings[i];
      buildings.push(
        Math.round(b.x * 100) / 100,
        Math.round(b.z * 100) / 100,
        Math.round(b.widthM * 100) / 100,
        Math.round(b.depthM * 100) / 100,
        Math.round(b.heightM * 100) / 100,
        Math.round(b.yawRad * 1000) / 1000,
        Math.round(b.distToRoadM * 100) / 100
      );
    }

    const payload: SerializedOsmSceneryDataset = {
      v: OSM_SCENERY_CACHE_VERSION,
      id: course.id,
      distKm: course.totalDistanceKm,
      tilesLoaded: dataset.tilesLoaded,
      zoom: dataset.zoom,
      cellSizeM: dataset.cellSizeM,
      cells,
      buildings,
    };

    const json = JSON.stringify(payload);
    if (json.length <= MAX_CACHE_JSON_CHARS) {
      appHeavyStorage.setItem(getCacheKey(course.id), json);
    }
  } catch {
    // Non-fatal: cache write failure should never interrupt 3D rendering
  }
}

function collectCorridorOsmTiles(
  spline: CourseSpline3D,
  zoom: number,
  maxTiles: number
): { tiles: OpenFreeMapTileCoord[]; exceeded: boolean } {
  const seen = new Set<string>();
  const tiles: OpenFreeMapTileCoord[] = [];
  const frame = createRoadFrame3D();
  const sampleStepM = 150;
  const totalM = spline.totalDistanceM;

  for (let d = -80; d <= totalM + 80; d += sampleStepM) {
    spline.sampleRoadFrame(d, 0, frame);
    const px = frame.position.x;
    const pz = frame.position.z;

    const nw = spline.localXZToLatLon(px - OSM_CORRIDOR_TILE_PAD_M, pz - OSM_CORRIDOR_TILE_PAD_M);
    const se = spline.localXZToLatLon(px + OSM_CORRIDOR_TILE_PAD_M, pz + OSM_CORRIDOR_TILE_PAD_M);
    const t0 = latLonToTilePixel(nw.lat, nw.lon, zoom);
    const t1 = latLonToTilePixel(se.lat, se.lon, zoom);
    const minTx = Math.min(t0.tx, t1.tx);
    const maxTx = Math.max(t0.tx, t1.tx);
    const minTy = Math.min(t0.ty, t1.ty);
    const maxTy = Math.max(t0.ty, t1.ty);

    if (maxTx - minTx > 6 || maxTy - minTy > 6) continue;

    for (let tx = minTx; tx <= maxTx; tx++) {
      for (let ty = minTy; ty <= maxTy; ty++) {
        const key = `${tx}/${ty}`;
        if (seen.has(key)) continue;
        seen.add(key);
        tiles.push({ z: zoom, tx, ty });
        if (tiles.length > maxTiles) {
          return { tiles, exceeded: true };
        }
      }
    }
  }

  return { tiles, exceeded: false };
}

/**
 * Scanline-rasterizes all rings of a feature polygon (outer + holes) into the 20m corridor cell mask.
 */
function rasterizePolygonRingsToMask(
  rings: Array<Array<{ x: number; z: number }>>,
  maskFlag: number,
  cellSizeM: number,
  spline: CourseSpline3D,
  cellMasks: Map<number, number>,
  intersectionsScratch: number[]
): void {
  if (rings.length === 0) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
  }

  if (!Number.isFinite(minX) || maxX - minX < 1 || maxZ - minZ < 1) return;

  const invCell = 1 / cellSizeM;
  const gzStart = Math.floor(minZ * invCell);
  const gzEnd = Math.floor(maxZ * invCell);

  for (let gz = gzStart; gz <= gzEnd; gz++) {
    const zSample = (gz + 0.5) * cellSizeM;
    intersectionsScratch.length = 0;

    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r];
      if (ring.length < 3) continue;

      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const p0 = ring[j];
        const p1 = ring[i];
        const above0 = p0.z > zSample;
        const above1 = p1.z > zSample;
        if (above0 !== above1) {
          const t = (zSample - p0.z) / (p1.z - p0.z);
          intersectionsScratch.push(p0.x + t * (p1.x - p0.x));
        }
      }
    }

    if (intersectionsScratch.length < 2) continue;
    intersectionsScratch.sort((a, b) => a - b);

    for (let k = 0; k + 1 < intersectionsScratch.length; k += 2) {
      const xA = intersectionsScratch[k];
      const xB = intersectionsScratch[k + 1];
      const gxStart = Math.ceil(xA * invCell - 0.5);
      const gxEnd = Math.floor(xB * invCell - 0.5);

      for (let gx = gxStart; gx <= gxEnd; gx++) {
        const key = packMaskCell(gx, gz);
        const existing = cellMasks.get(key) ?? 0;
        if ((existing & maskFlag) !== 0) continue;

        const cx = (gx + 0.5) * cellSizeM;
        const corr = spline.queryCorridorDistance(cx, zSample, 2);
        if (corr && corr.distToRoadM <= OSM_MASK_CORRIDOR_M + cellSizeM) {
          cellMasks.set(key, existing | maskFlag);
        }
      }
    }
  }
}

/**
 * Fetches OpenFreeMap OpenMapTiles vector tiles along the course corridor with concurrency cap (4),
 * 5000ms timeouts, and IndexedDB caching, falling back seamlessly offline or on non-GPX stages.
 */
export async function fetchOsmSceneryForCourse(
  spline: CourseSpline3D,
  terrain: Terrain3D,
  course: CourseRoute,
  isCancelled?: () => boolean
): Promise<OsmSceneryDataset3D> {
  if (!spline.hasRealGeo) {
    return createFallbackOsmSceneryDataset(spline, terrain, course);
  }

  const cached = loadCachedOsmSceneryDataset(course);
  if (cached) {
    return cached;
  }
  if (isCancelled?.()) {
    return createFallbackOsmSceneryDataset(spline, terrain, course);
  }

  // Prefer Z=14; fall back cleanly to Z=13 if corridor exceeds 60 tiles
  let selectedZoom = 14;
  let planned = collectCorridorOsmTiles(spline, 14, MAX_Z14_TILES_BEFORE_Z13);
  if (planned.exceeded || planned.tiles.length === 0) {
    selectedZoom = 13;
    planned = collectCorridorOsmTiles(spline, 13, MAX_TOTAL_OSM_TILES);
  }
  if (planned.tiles.length === 0) {
    return createFallbackOsmSceneryDataset(spline, terrain, course);
  }

  const tilesToFetch =
    planned.tiles.length > MAX_TOTAL_OSM_TILES
      ? planned.tiles.slice(0, MAX_TOTAL_OSM_TILES)
      : planned.tiles;

  // Prefetch corridor tiles via shared session LRU (reuses tiles already fetched by pre-race brunnel detector)
  const prefetchRes = await sharedOpenFreeMapTiles.prefetchTiles(tilesToFetch, {
    maxConcurrent: MAX_CONCURRENT_OSM_TILES,
    timeoutMs: OSM_TILE_TIMEOUT_MS,
    isCancelled,
  });
  if (prefetchRes.cancelled || isCancelled?.() || prefetchRes.loaded === 0) {
    return createFallbackOsmSceneryDataset(spline, terrain, course);
  }

  const xf = buildAffineTransform(spline);
  const cellMasks = new Map<number, number>();
  const buildings: OsmBuildingFootprint3D[] = [];
  const buildingDedup = new Set<number>();
  const intersectionsScratch: number[] = [];

  let tilesLoaded = 0;

  for (let tIdx = 0; tIdx < tilesToFetch.length; tIdx++) {
    if (isCancelled?.()) {
      return createFallbackOsmSceneryDataset(spline, terrain, course);
    }
    const tile = tilesToFetch[tIdx];
    const bytes = sharedOpenFreeMapTiles.getTileBytes(tile.z, tile.tx, tile.ty);
    if (!bytes || bytes.byteLength === 0) continue;

    try {
      const vt = decodeOpenFreeMapVectorTile(bytes);
      if (!vt) continue;
      tilesLoaded++;

      const powZ = Math.pow(2, tile.z);

            // 1. Landcover wood, grass & park polygons
            const landcover = vt.layers.landcover;
            if (landcover) {
              const extent = landcover.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;

              for (let i = 0; i < landcover.length; i++) {
                const feat = landcover.feature(i);
                if (feat.type !== 3) continue;
                const cls = feat.properties.class;
                const sub = feat.properties.subclass;
                let maskFlag = 0;
                if (cls === 'wood') {
                  maskFlag = MASK_FOREST;
                } else if (
                  cls === 'grass' &&
                  (sub === 'park' || sub === 'garden' || sub === 'grass' || sub === 'recreation_ground')
                ) {
                  maskFlag = MASK_PARK;
                }
                if (maskFlag === 0) continue;
                const rawRings = feat.loadGeometry();
                const localRings: Array<Array<{ x: number; z: number }>> = [];
                for (let r = 0; r < rawRings.length; r++) {
                  const rr = rawRings[r];
                  const lr: Array<{ x: number; z: number }> = [];
                  for (let p = 0; p < rr.length; p++) {
                    lr.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                  }
                  localRings.push(lr);
                }
                rasterizePolygonRingsToMask(
                  localRings,
                  maskFlag,
                  OSM_MASK_CELL_M,
                  spline,
                  cellMasks,
                  intersectionsScratch
                );
              }
            }

            // 2. Landuse forest, urban/town & park/garden polygons
            const landuse = vt.layers.landuse;
            if (landuse) {
              const extent = landuse.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;

              for (let i = 0; i < landuse.length; i++) {
                const feat = landuse.feature(i);
                if (feat.type !== 3) continue;
                const cls = feat.properties.class;
                let maskFlag = 0;
                if (cls === 'forest') {
                  maskFlag = MASK_FOREST;
                } else if (
                  cls === 'residential' ||
                  cls === 'commercial' ||
                  cls === 'retail' ||
                  cls === 'industrial' ||
                  cls === 'neighbourhood' ||
                  cls === 'suburb'
                ) {
                  maskFlag = MASK_TOWN;
                } else if (
                  cls === 'park' ||
                  cls === 'garden' ||
                  cls === 'recreation_ground' ||
                  cls === 'village_green' ||
                  cls === 'cemetery' ||
                  cls === 'stadium' ||
                  cls === 'pitch'
                ) {
                  maskFlag = MASK_PARK;
                }
                if (maskFlag === 0) continue;

                const rawRings = feat.loadGeometry();
                const localRings: Array<Array<{ x: number; z: number }>> = [];
                for (let r = 0; r < rawRings.length; r++) {
                  const rr = rawRings[r];
                  const lr: Array<{ x: number; z: number }> = [];
                  for (let p = 0; p < rr.length; p++) {
                    lr.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                  }
                  localRings.push(lr);
                }
                rasterizePolygonRingsToMask(
                  localRings,
                  maskFlag,
                  OSM_MASK_CELL_M,
                  spline,
                  cellMasks,
                  intersectionsScratch
                );
              }
            }

            // 2B. Park & water layers (preserve famous city gardens, Tuileries, rivers & basins)
            const parkLayer = vt.layers.park;
            if (parkLayer) {
              const extent = parkLayer.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;
              for (let i = 0; i < parkLayer.length; i++) {
                const feat = parkLayer.feature(i);
                if (feat.type !== 3) continue;
                const rawRings = feat.loadGeometry();
                const localRings: Array<Array<{ x: number; z: number }>> = [];
                for (let r = 0; r < rawRings.length; r++) {
                  const rr = rawRings[r];
                  const lr: Array<{ x: number; z: number }> = [];
                  for (let p = 0; p < rr.length; p++) {
                    lr.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                  }
                  localRings.push(lr);
                }
                rasterizePolygonRingsToMask(
                  localRings,
                  MASK_PARK,
                  OSM_MASK_CELL_M,
                  spline,
                  cellMasks,
                  intersectionsScratch
                );
              }
            }

            const waterLayer = vt.layers.water;
            if (waterLayer) {
              const extent = waterLayer.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;
              for (let i = 0; i < waterLayer.length; i++) {
                const feat = waterLayer.feature(i);
                if (feat.type !== 3) continue;
                const rawRings = feat.loadGeometry();
                const localRings: Array<Array<{ x: number; z: number }>> = [];
                for (let r = 0; r < rawRings.length; r++) {
                  const rr = rawRings[r];
                  const lr: Array<{ x: number; z: number }> = [];
                  for (let p = 0; p < rr.length; p++) {
                    lr.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                  }
                  localRings.push(lr);
                }
                rasterizePolygonRingsToMask(
                  localRings,
                  MASK_WATER,
                  OSM_MASK_CELL_M,
                  spline,
                  cellMasks,
                  intersectionsScratch
                );
              }
            }

            // 3. Real building footprints within 12m..340m of road spline
            const bLayer = vt.layers.building;
            if (bLayer) {
              const extent = bLayer.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;

              for (let i = 0; i < bLayer.length; i++) {
                const feat = bLayer.feature(i);
                if (feat.type !== 3) continue;
                if (feat.properties.hide_3d === true && (Number(feat.properties.render_min_height) || 0) > 2) {
                  continue;
                }

                const rawRings = feat.loadGeometry();
                if (rawRings.length === 0 || rawRings[0].length < 3) continue;

                const ring = rawRings[0];
                // Skip repeated closing vertex if closed ring
                const vertCount =
                  ring.length > 3 &&
                  ring[0].x === ring[ring.length - 1].x &&
                  ring[0].y === ring[ring.length - 1].y
                    ? ring.length - 1
                    : ring.length;
                if (vertCount < 3) continue;

                let sumX = 0;
                let sumZ = 0;
                const localPts: Array<{ x: number; z: number }> = [];
                for (let p = 0; p < vertCount; p++) {
                  const lp = tileCoordToLocalXZ(ring[p].x, ring[p].y, x0, y0, size, xf);
                  localPts.push(lp);
                  sumX += lp.x;
                  sumZ += lp.z;
                }

                const cx = sumX / vertCount;
                const cz = sumZ / vertCount;

                const corr = spline.queryCorridorDistance(cx, cz, 2);
                if (!corr || corr.distToRoadM > MAX_BUILDING_ROAD_DIST_M + 40) continue;

                const nearHit = spline.queryNearestRoad(cx, cz);
                const distToRoadM = nearHit ? nearHit.distToCenterM : corr.distToRoadM;
                if (
                  distToRoadM < MIN_BUILDING_ROAD_DIST_M ||
                  distToRoadM > MAX_BUILDING_ROAD_DIST_M
                ) {
                  continue;
                }

                // Deduplicate buildings split on tile boundaries at 10m spatial quantization
                const dedupKey = packMaskCell(Math.round(cx * 0.1), Math.round(cz * 0.1));
                if (buildingDedup.has(dedupKey)) continue;
                buildingDedup.add(dedupKey);

                // Orient building footprint along longest outer edge
                let longestSq = 0;
                let bestDx = 1;
                let bestDz = 0;
                for (let p = 0; p < vertCount; p++) {
                  const q = (p + 1) % vertCount;
                  const edx = localPts[q].x - localPts[p].x;
                  const edz = localPts[q].z - localPts[p].z;
                  const eSq = edx * edx + edz * edz;
                  if (eSq > longestSq) {
                    longestSq = eSq;
                    bestDx = edx;
                    bestDz = edz;
                  }
                }
                const yawRad = Math.atan2(bestDx, bestDz);
                const cosY = Math.cos(yawRad);
                const sinY = Math.sin(yawRad);

                // Local axes for rotation.y = yawRad: local +X -> (cosY, -sinY), local +Z -> (sinY, cosY)
                let minU = Infinity;
                let maxU = -Infinity;
                let minV = Infinity;
                let maxV = -Infinity;
                for (let p = 0; p < vertCount; p++) {
                  const rx = localPts[p].x - cx;
                  const rz = localPts[p].z - cz;
                  const u = rx * cosY - rz * sinY;
                  const v = rx * sinY + rz * cosY;
                  if (u < minU) minU = u;
                  if (u > maxU) maxU = u;
                  if (v < minV) minV = v;
                  if (v > maxV) maxV = v;
                }

                const widthM = clamp(maxU - minU, 5.0, 34.0);
                const depthM = clamp(maxV - minV, 5.0, 34.0);

                const rawH =
                  Number(feat.properties.render_height) ||
                  Number(feat.properties.height) ||
                  (Number(feat.properties['building:levels']) || 0) * 3.3;
                const hashVar = Math.abs(Math.imul(Math.round(cx * 13) ^ Math.round(cz * 31), 2654435761)) % 100;
                const heightM = clamp(
                  Number.isFinite(rawH) && rawH > 1.5 ? rawH : 7.0 + (hashVar / 100) * 5.2,
                  4.5,
                  140.0
                );

                buildings.push({
                  x: cx,
                  z: cz,
                  widthM,
                  depthM,
                  heightM,
                  yawRad,
                  distToRoadM,
                });
              }
            }
    } catch {
      // Skip malformed single tile gracefully
    }
  }

  if (isCancelled?.() || tilesLoaded === 0) {
    return createFallbackOsmSceneryDataset(spline, terrain, course);
  }

  // Prioritize closest-to-road buildings up to MAX_OSM_BUILDINGS
  buildings.sort((a, b) => a.distToRoadM - b.distToRoadM);
  if (buildings.length > MAX_OSM_BUILDINGS) {
    buildings.length = MAX_OSM_BUILDINGS;
  }

  const dataset = createMaskBackedDataset(
    'openfreemap',
    tilesLoaded,
    selectedZoom,
    OSM_MASK_CELL_M,
    cellMasks,
    buildings
  );
  saveCachedOsmSceneryDataset(course, dataset);
  return dataset;
}
