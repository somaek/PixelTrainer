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
import {
  CourseSpline3D,
  createRoadFrame3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import { latLonToTilePixel } from './demGridSampler3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';

export const OSM_SCENERY_CACHE_VERSION = 3;
const OSM_SCENERY_CACHE_KEY_PREFIX = 'velopixel_3d_osm_scenery_v3:';

const OSM_CORRIDOR_TILE_PAD_M = 350;
export const OSM_MASK_CELL_M = 20;
const OSM_MASK_CORRIDOR_M = 400;
export const URBAN_PROFILE_SLICE_STEP_M = 20;

const MAX_Z14_TILES_BEFORE_Z13 = OPENFREEMAP_MAX_Z14_TILES;
const MAX_TOTAL_OSM_TILES = OPENFREEMAP_MAX_TOTAL_TILES;
const MAX_CONCURRENT_OSM_TILES = OPENFREEMAP_MAX_CONCURRENT;
const OSM_TILE_TIMEOUT_MS = OPENFREEMAP_TILE_TIMEOUT_MS;

const MAX_OSM_BUILDINGS = 7500;
const MIN_BUILDING_ROAD_DIST_M = 11.0;
const MAX_BUILDING_ROAD_DIST_M = 360;
const METERS_PER_DEGREE_LAT = 111194.92664455873;

export const MASK_FOREST = 1;
export const MASK_TOWN = 2;
export const MASK_PARK = 4;
export const MASK_WATER = 8;
const MAX_CACHE_JSON_CHARS = 2_800_000;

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
  urbanSliceStepM: number;
  urbanIntensity: Float32Array;
  urbanMaxHeightM: Float32Array;
  isForestAt(x: number, z: number): boolean;
  isTownAt(x: number, z: number): boolean;
  isParkAt(x: number, z: number): boolean;
  isWaterAt(x: number, z: number): boolean;
  sampleUrbanIntensityAtDistance(distM: number): number;
  sampleUrbanMaxHeightAtDistance(distM: number): number;
  sampleUrbanIntensityAtXZ(x: number, z: number, nearHit?: NearestRoadQueryResult | null): number;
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

export function packMaskCell(gx: number, gz: number): number {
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

function isCityThemedCourse(course: CourseRoute): boolean {
  if (course.theme === 'city') return true;
  if (Array.isArray(course.sectors) && course.sectors.length > 0) {
    let cityKm = 0;
    let totalKm = 0;
    for (let i = 0; i < course.sectors.length; i++) {
      const sec = course.sectors[i];
      const len = Math.max(0, sec.lengthKm || (sec.endKm ?? 0) - (sec.startKm ?? 0));
      totalKm += len;
      if (sec.theme === 'city') cityKm += len;
    }
    if (totalKm > 0 && cityKm / totalKm >= 0.45) return true;
  }
  return false;
}

function getCourseSectorCityFloor(course: CourseRoute, distM: number): number {
  const distKm = distM / 1000;
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      if (distKm >= s.startKm && distKm <= s.endKm) {
        if (s.theme === 'city') return 0.90;
        break;
      }
    }
  }
  if (Array.isArray(course.urbanZones)) {
    for (let i = 0; i < course.urbanZones.length; i++) {
      const z = course.urbanZones[i];
      if (distM >= z.startM && distM <= z.endM) {
        return z.density === 'city' ? 0.92 : z.density === 'town' ? 0.66 : 0.36;
      }
    }
  }
  return course.theme === 'city' ? 0.90 : 0.0;
}

function defaultRegionalHeightsForCourse(
  course: CourseRoute,
  spline?: CourseSpline3D | null
): { midM: number; tallM: number } {
  let lat: number | undefined = course.startCoord?.lat;
  let lon: number | undefined = course.startCoord?.lon;
  if ((lat === undefined || lon === undefined) && spline && spline.hasRealGeo) {
    const p = spline.localXZToLatLon(0, 0);
    lat = p.lat;
    lon = p.lon;
  }
  if (typeof lat === 'number' && typeof lon === 'number' && Number.isFinite(lat) && Number.isFinite(lon)) {
    if (lon < -50 && lon > -145 && lat > 18 && lat < 64) {
      return { midM: 32, tallM: 122 };
    }
    if (lon > 98 && lon < 152 && lat > 16 && lat < 52) {
      return { midM: 34, tallM: 120 };
    }
  }
  return { midM: 25, tallM: 92 };
}

function smoothFloatArray(src: Float32Array, radius: number): Float32Array {
  const n = src.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let wSum = 0;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      const w = radius + 1 - Math.abs(j - i);
      sum += src[j] * w;
      wSum += w;
    }
    out[i] = wSum > 0 ? sum / wSum : src[i];
  }
  return out;
}

function sampleFloatArrayLinear(arr: Float32Array, stepM: number, distM: number): number {
  const n = arr.length;
  if (n === 0) return 0;
  if (n === 1) return arr[0];
  const fIdx = clamp(distM / stepM, 0, n - 1);
  const i0 = Math.floor(fIdx);
  const i1 = Math.min(n - 1, i0 + 1);
  const t = fIdx - i0;
  return arr[i0] + (arr[i1] - arr[i0]) * t;
}

function buildUrbanProfileArrays(
  course: CourseRoute,
  spline: CourseSpline3D | null | undefined,
  cellSizeM: number,
  cellMasks: Map<number, number>,
  buildings: OsmBuildingFootprint3D[]
): { urbanIntensity: Float32Array; urbanMaxHeightM: Float32Array } {
  const totalM = spline ? spline.totalDistanceM : Math.max(1000, (course.totalDistanceKm || 10) * 1000);
  const sliceCount = Math.max(2, Math.ceil(totalM / URBAN_PROFILE_SLICE_STEP_M) + 1);
  const rawIntensity = new Float32Array(sliceCount);
  const rawMaxH = new Float32Array(sliceCount);
  const regionalDefaults = defaultRegionalHeightsForCourse(course, spline);

  // Bucket OSM building counts and height samples onto nearby 20m spline slices (within 130m of road)
  const sliceCounts = new Uint16Array(sliceCount);
  const sliceHeights: number[][] | null = spline && buildings.length > 0 ? Array.from({ length: sliceCount }, () => []) : null;

  if (spline && buildings.length > 0) {
    const scratchHit: NearestRoadQueryResult = {
      distAlongCourseM: 0,
      distToCenterM: 0,
      roadY: 0,
    };
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (b.distToRoadM > 150) continue;
      const hit = spline.queryNearestRoad(b.x, b.z, scratchHit);
      if (!hit || hit.distToCenterM > 145) continue;
      const centerSlice = clamp(Math.round(hit.distAlongCourseM / URBAN_PROFILE_SLICE_STEP_M), 0, sliceCount - 1);
      // Spread influence ±60m (±3 slices) so avenue blocks read continuously
      const lo = Math.max(0, centerSlice - 3);
      const hi = Math.min(sliceCount - 1, centerSlice + 3);
      for (let s = lo; s <= hi; s++) {
        sliceCounts[s]++;
        if (sliceHeights && s === centerSlice) {
          sliceHeights[s].push(b.heightM);
        }
      }
    }
  }

  const invCell = 1 / Math.max(1, cellSizeM);
  const frame = spline ? createRoadFrame3D() : null;
  const probeOffsets = [-100, -55, -24, 24, 55, 100];

  for (let s = 0; s < sliceCount; s++) {
    const dM = s * URBAN_PROFILE_SLICE_STEP_M;
    const courseFloor = getCourseSectorCityFloor(course, dM);

    let osmScore = 0;
    if (spline && frame && cellMasks.size > 0) {
      let townHits = 0;
      let parkHits = 0;
      spline.sampleRoadFrame(dM, 0, frame);
      for (let p = 0; p < probeOffsets.length; p++) {
        const off = probeOffsets[p];
        const px = frame.position.x + frame.right.x * off;
        const pz = frame.position.z + frame.right.z * off;
        const m = cellMasks.get(packMaskCell(Math.floor(px * invCell), Math.floor(pz * invCell))) ?? 0;
        if ((m & MASK_TOWN) !== 0) townHits++;
        if ((m & MASK_PARK) !== 0) parkHits++;
      }
      const townFrac = townHits / probeOffsets.length;
      const bldgScore = clamp(sliceCounts[s] / 26, 0, 1);
      // Combine building footprint density + urban landuse coverage
      osmScore = clamp(Math.max(bldgScore, townFrac * 0.72 + bldgScore * 0.45), 0, 1);
      // Parks along a city boulevard still sit inside the city, so keep moderate floor if buildings exist
      if (parkHits >= 4 && bldgScore < 0.2 && courseFloor < 0.5) {
        osmScore *= 0.45;
      }
    } else if (sliceCounts[s] > 0) {
      osmScore = clamp(sliceCounts[s] / 24, 0, 1);
    }

    const intensity = clamp(Math.max(courseFloor, osmScore), 0, 1);
    rawIntensity[s] = intensity;

    // Estimate 90th-percentile building height in slice or fall back to regional city profile
    let estH = 0;
    if (sliceHeights && sliceHeights[s].length > 0) {
      const arr = sliceHeights[s];
      arr.sort((a, b) => a - b);
      const p90 = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.9))];
      estH = p90;
    }
    const regionalEst =
      intensity >= 0.72
        ? regionalDefaults.tallM
        : intensity >= 0.45
          ? regionalDefaults.midM
          : intensity >= 0.22
            ? 12.0
            : 8.0;
    rawMaxH[s] = clamp(Math.max(estH, regionalEst * clamp(intensity * 1.15, 0.25, 1.0)), 6.0, 140.0);
  }

  return {
    urbanIntensity: smoothFloatArray(rawIntensity, 3),
    urbanMaxHeightM: smoothFloatArray(rawMaxH, 3),
  };
}

export function createMaskBackedDataset(
  source: 'openfreemap' | 'fallback',
  tilesLoaded: number,
  zoom: number,
  cellSizeM: number,
  cellMasks: Map<number, number>,
  buildings: OsmBuildingFootprint3D[],
  course?: CourseRoute,
  spline?: CourseSpline3D | null
): OsmSceneryDataset3D {
  const invCell = 1 / cellSizeM;
  const { urbanIntensity, urbanMaxHeightM } = course
    ? buildUrbanProfileArrays(course, spline, cellSizeM, cellMasks, buildings)
    : {
        urbanIntensity: new Float32Array([0, 0]),
        urbanMaxHeightM: new Float32Array([10, 10]),
      };
  const fallbackCityCourse = course ? isCityThemedCourse(course) : false;
  const scratchHit: NearestRoadQueryResult = {
    distAlongCourseM: 0,
    distToCenterM: 0,
    roadY: 0,
  };

  return {
    source,
    tilesLoaded,
    zoom,
    cellSizeM,
    cellMasks,
    buildings,
    urbanSliceStepM: URBAN_PROFILE_SLICE_STEP_M,
    urbanIntensity,
    urbanMaxHeightM,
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
      if ((mask & MASK_PARK) !== 0 || (mask & MASK_WATER) !== 0) return false;
      if ((mask & MASK_TOWN) !== 0) return true;
      if (spline) {
        const hit = spline.queryNearestRoad(x, z, scratchHit);
        if (hit && hit.distToCenterM <= 320) {
          const u = sampleFloatArrayLinear(
            urbanIntensity,
            URBAN_PROFILE_SLICE_STEP_M,
            hit.distAlongCourseM
          );
          if (u >= 0.42) return true;
        }
      }
      return fallbackCityCourse && (mask & MASK_FOREST) === 0;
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
    sampleUrbanIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanMaxHeightAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanMaxHeightM, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanIntensityAtXZ(
      x: number,
      z: number,
      nearHit?: NearestRoadQueryResult | null
    ): number {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      if ((mask & MASK_PARK) !== 0 || (mask & MASK_WATER) !== 0) return 0;
      const hit = nearHit ?? (spline ? spline.queryNearestRoad(x, z, scratchHit) : null);
      const dist = hit ? hit.distToCenterM : 9999;
      if (dist > 360) return (mask & MASK_TOWN) !== 0 ? 0.55 : 0;
      const sliceU = hit
        ? sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, hit.distAlongCourseM)
        : 0;
      const lateralFade = dist <= 180 ? 1.0 : clamp(1 - (dist - 180) / 180, 0, 1);
      const maskBoost = (mask & MASK_TOWN) !== 0 ? 0.72 : 0;
      return clamp(Math.max(sliceU * lateralFade, maskBoost), 0, 1);
    },
  };
}

/**
 * Instant, zero-network fallback dataset backed by Terrain3D's procedural/DEM landcover mask,
 * CourseRoute.urbanZones, and city-biome awareness so urban stages (like Paris Champs-Élysées)
 * always populate densely on frame 1 even offline.
 */
export function createFallbackOsmSceneryDataset(
  spline: CourseSpline3D,
  terrain: Terrain3D,
  course: CourseRoute
): OsmSceneryDataset3D {
  const urbanZones = Array.isArray(course.urbanZones) ? course.urbanZones : [];
  const cityCourse = isCityThemedCourse(course);
  const { urbanIntensity, urbanMaxHeightM } = buildUrbanProfileArrays(
    course,
    spline,
    OSM_MASK_CELL_M,
    new Map(),
    []
  );
  const scratchHit: NearestRoadQueryResult = {
    distAlongCourseM: 0,
    distToCenterM: 0,
    roadY: 0,
  };

  // Deterministic procedural city park pockets on offline city stages so avenues still breathe with green parks
  const isFallbackParkAt = (x: number, z: number): boolean => {
    if (!cityCourse) return false;
    const hit = spline.queryNearestRoad(x, z, scratchHit);
    if (!hit || hit.distToCenterM < 22 || hit.distToCenterM > 260) return false;
    // Create occasional 140m-long park pockets (e.g., Champs-Élysées gardens / Tuileries feel) on one side
    const block = Math.floor(hit.distAlongCourseM / 560);
    const localD = hit.distAlongCourseM - block * 560;
    if (localD < 260 || localD > 410) return false;
    return (Math.abs(block * 17 + Math.floor((x + z) / 220)) % 3) === 0;
  };

  return {
    source: 'fallback',
    tilesLoaded: 0,
    zoom: 0,
    cellSizeM: OSM_MASK_CELL_M,
    cellMasks: new Map(),
    buildings: [],
    urbanSliceStepM: URBAN_PROFILE_SLICE_STEP_M,
    urbanIntensity,
    urbanMaxHeightM,
    isForestAt(x: number, z: number): boolean {
      if (cityCourse) return false;
      return terrain.sampleTerrainCover(x, z) === 'forest';
    },
    isTownAt(x: number, z: number): boolean {
      if (isFallbackParkAt(x, z)) return false;
      const hit = spline.queryNearestRoad(x, z, scratchHit);
      if (!hit || hit.distToCenterM > 320) return false;
      if (cityCourse) return true;
      if (urbanZones.length === 0) return false;
      const d = hit.distAlongCourseM;
      for (let i = 0; i < urbanZones.length; i++) {
        if (d >= urbanZones[i].startM && d <= urbanZones[i].endM) {
          return true;
        }
      }
      return false;
    },
    isParkAt(x: number, z: number): boolean {
      return isFallbackParkAt(x, z);
    },
    isWaterAt(x: number, z: number): boolean {
      return terrain.sampleTerrainCover(x, z) === 'water';
    },
    sampleUrbanIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanMaxHeightAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanMaxHeightM, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanIntensityAtXZ(
      x: number,
      z: number,
      nearHit?: NearestRoadQueryResult | null
    ): number {
      if (isFallbackParkAt(x, z)) return 0;
      const hit = nearHit ?? spline.queryNearestRoad(x, z, scratchHit);
      if (!hit || hit.distToCenterM > 340) return 0;
      const u = sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, hit.distAlongCourseM);
      const lateralFade = hit.distToCenterM <= 190 ? 1.0 : clamp(1 - (hit.distToCenterM - 190) / 150, 0, 1);
      return clamp(u * lateralFade, 0, 1);
    },
  };
}

function getCacheKey(courseId: string): string {
  return `${OSM_SCENERY_CACHE_KEY_PREFIX}${courseId}`;
}

export function loadCachedOsmSceneryDataset(
  course: CourseRoute,
  spline?: CourseSpline3D | null
): OsmSceneryDataset3D | null {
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
      buildings,
      course,
      spline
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

  const cached = loadCachedOsmSceneryDataset(course, spline);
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
    buildings,
    course,
    spline
  );
  saveCachedOsmSceneryDataset(course, dataset);
  return dataset;
}
