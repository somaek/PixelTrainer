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
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import type { CourseRoute } from '../types.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import { latLonToTilePixel } from './demGridSampler3d.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';

export const OSM_SCENERY_CACHE_VERSION = 7;
const OSM_SCENERY_CACHE_KEY_PREFIX = 'velopixel_3d_osm_scenery_v7:';

const OSM_CORRIDOR_TILE_PAD_M = 350;
export const OSM_MASK_CELL_M = 20;
const OSM_MASK_CORRIDOR_M = 400;
export const URBAN_PROFILE_SLICE_STEP_M = 20;
export const FARMLAND_ROADSIDE_CORRIDOR_MAX_M = 16.5;
export const WATER_SHORELINE_BUFFER_M = 4.5;
export const TREE_BUILDING_CLEARANCE_M = 2.0;

const MAX_Z14_TILES_BEFORE_Z13 = OPENFREEMAP_MAX_Z14_TILES;
const MAX_TOTAL_OSM_TILES = OPENFREEMAP_MAX_TOTAL_TILES;
const MAX_CONCURRENT_OSM_TILES = OPENFREEMAP_MAX_CONCURRENT;
const OSM_TILE_TIMEOUT_MS = OPENFREEMAP_TILE_TIMEOUT_MS;

const MAX_OSM_BUILDINGS = 7500;
const MIN_BUILDING_ROAD_DIST_M = 8.0;
const MAX_BUILDING_ROAD_DIST_M = 360;
const METERS_PER_DEGREE_LAT = 111194.92664455873;

export const MASK_FOREST = 1;
export const MASK_TOWN = 2;
export const MASK_PARK = 4;
export const MASK_WATER = 8;
export const MASK_FARMLAND = 16;
const MAX_CACHE_JSON_CHARS = 2_800_000;

export type OsmBuildingHeightSource = 'height' | 'levels' | 'class' | 'area_landuse' | 'default';

const OSM_BUILDING_HEIGHT_SOURCE_ENUM: readonly OsmBuildingHeightSource[] = [
  'height',
  'levels',
  'class',
  'area_landuse',
  'default',
];

export interface OsmBuildingFootprint3D {
  x: number;
  z: number;
  widthM: number;
  depthM: number;
  heightM: number;
  yawRad: number;
  distToRoadM: number;
  /** True when OSM tile explicitly provided render_height / height / building:levels. */
  hasExplicitHeight?: boolean;
  /** Provenance of `heightM` from the ordered fallback chain. */
  heightSource?: OsmBuildingHeightSource;
  /** Pre-Pass-1 hash/3.3x height preserved for instant A/B toggling when `enhancedSceneryV1` is off. */
  legacyHeightM?: number;
}

export interface OsmSceneryDataset3D {
  source: 'openfreemap' | 'fallback';
  tilesLoaded: number;
  zoom: number;
  cellSizeM: number;
  cellMasks: Map<number, number>;
  buildings: OsmBuildingFootprint3D[];
  hasCoastalWater: boolean;
  urbanSliceStepM: number;
  urbanIntensity: Float32Array;
  /** 0.0..1.0 major-metropolis signal (city-themed stage OR real OSM tall-building clusters >= 18m). */
  metroIntensity: Float32Array;
  urbanMaxHeightM: Float32Array;
  /** 0.0..1.0 open agricultural farmland signal along the course corridor. */
  farmlandIntensity: Float32Array;
  isForestAt(x: number, z: number): boolean;
  isTownAt(x: number, z: number): boolean;
  isParkAt(x: number, z: number): boolean;
  isWaterAt(x: number, z: number): boolean;
  isWaterNear(x: number, z: number, bufferM?: number): boolean;
  isFarmlandAt(x: number, z: number): boolean;
  isFarmlandBoundaryAt(x: number, z: number): boolean;
  sampleUrbanIntensityAtDistance(distM: number): number;
  sampleMetroIntensityAtDistance(distM: number): number;
  sampleUrbanMaxHeightAtDistance(distM: number): number;
  sampleFarmlandIntensityAtDistance(distM: number): number;
  sampleUrbanIntensityAtXZ(x: number, z: number, nearHit?: NearestRoadQueryResult | null): number;
}

interface SerializedOsmSceneryDataset {
  v: number;
  id: string;
  distKm: number;
  tilesLoaded: number;
  zoom: number;
  cellSizeM: number;
  coastal?: boolean;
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

const BUILDING_SUBTYPE_HEIGHT_M: Readonly<Record<string, number>> = {
  barn: 5.0,
  shed: 5.0,
  garage: 5.0,
  garages: 5.0,
  hut: 5.0,
  cabin: 5.0,
  greenhouse: 5.0,
  carport: 5.0,
  farm_auxiliary: 5.0,
  outbuilding: 5.0,
  roof: 5.0,
  house: 6.0,
  detached: 6.0,
  semidetached_house: 6.0,
  bungalow: 6.0,
  villa: 6.0,
  residential: 6.0,
  farm: 6.0,
  farmhouse: 6.0,
  chalet: 6.0,
  terrace: 7.5,
  industrial: 9.0,
  warehouse: 9.0,
  factory: 9.0,
  hangar: 9.0,
  manufacture: 9.0,
  storage_tank: 9.0,
  retail: 10.5,
  supermarket: 10.5,
  school: 10.5,
  church: 10.5,
  chapel: 10.5,
  civic: 10.5,
  public: 10.5,
  train_station: 10.5,
  sports_hall: 10.5,
  apartments: 15.0,
  dormitory: 15.0,
  hotel: 15.0,
  hospital: 15.0,
  university: 15.0,
  commercial: 19.0,
  office: 19.0,
  offices: 19.0,
};

function parsePositiveMeters(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? val : 0;
  }
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(/\s*m(?:eters?)?$/i, '');
    if (!cleaned) return 0;
    const parsed = Number.parseFloat(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

function lookupBuildingSubtypeHeightM(props: Record<string, unknown>): number {
  const keys = ['class', 'subclass', 'building', 'type'] as const;
  for (let i = 0; i < keys.length; i++) {
    const raw = props[keys[i]];
    if (typeof raw !== 'string') continue;
    const normalized = raw.trim().toLowerCase();
    if (
      !normalized ||
      normalized === 'yes' ||
      normalized === 'building' ||
      normalized === 'true'
    ) {
      continue;
    }
    const mapped = BUILDING_SUBTYPE_HEIGHT_M[normalized];
    if (mapped !== undefined) return mapped;
  }
  return 0;
}

export interface ResolveOsmBuildingHeightInput {
  properties?: Record<string, unknown> | null;
  widthM: number;
  depthM: number;
  footprintAreaM2?: number;
  isUrbanOrTown: boolean;
  x: number;
  z: number;
}

export interface ResolvedOsmBuildingHeight {
  heightM: number;
  legacyHeightM: number;
  hasExplicitHeight: boolean;
  heightSource: OsmBuildingHeightSource;
}

/**
 * Resolves a building's 3D height using the ordered Pass 1 fallback chain:
 * 1. Explicit `render_height` or `height` tag (`'height'`)
 * 2. `building:levels` / `levels` * 3.0 m (`'levels'`)
 * 3. OpenMapTiles / OSM subtype default when present (`'class'`)
 * 4. Footprint area + town/urban land-use mask with ±1 m deterministic jitter (`'area_landuse'`)
 * 5. Final fallback 6.0 m (`'default'`)
 */
export function resolveOsmBuildingHeight(
  input: ResolveOsmBuildingHeightInput
): ResolvedOsmBuildingHeight {
  const props = input.properties ?? {};
  const hashVar =
    Math.abs(Math.imul(Math.round(input.x * 13) ^ Math.round(input.z * 31), 2654435761)) % 100;
  const jitterM = (hashVar / 99 - 0.5) * 2.0; // -1.0 .. +1.0 m

  const explicitH =
    parsePositiveMeters(props.render_height) || parsePositiveMeters(props.height);
  const levels =
    parsePositiveMeters(props['building:levels']) || parsePositiveMeters(props.levels);
  const legacyRawH =
    explicitH || parsePositiveMeters(props['building:levels']) * 3.3;
  const legacyHeightM = clamp(
    legacyRawH > 1.5 ? legacyRawH : 7.0 + (hashVar / 100) * 4.8,
    4.5,
    140.0
  );

  // 1. Explicit height tag
  if (explicitH > 1.5) {
    return {
      heightM: clamp(explicitH, 4.5, 140.0),
      legacyHeightM,
      hasExplicitHeight: true,
      heightSource: 'height',
    };
  }

  // 2. Levels * 3.0 m
  if (levels > 0) {
    return {
      heightM: clamp(levels * 3.0, 4.5, 140.0),
      legacyHeightM,
      hasExplicitHeight: true,
      heightSource: 'levels',
    };
  }

  // 3. Subtype / class default
  const subtypeH = lookupBuildingSubtypeHeightM(props);
  if (subtypeH > 0) {
    return {
      heightM: clamp(subtypeH, 4.5, 140.0),
      legacyHeightM,
      hasExplicitHeight: false,
      heightSource: 'class',
    };
  }

  // 4. Footprint area + town/urban land-use mask
  const area =
    typeof input.footprintAreaM2 === 'number' &&
    Number.isFinite(input.footprintAreaM2) &&
    input.footprintAreaM2 > 0
      ? input.footprintAreaM2
      : Number.isFinite(input.widthM) &&
          Number.isFinite(input.depthM) &&
          input.widthM > 0 &&
          input.depthM > 0
        ? input.widthM * input.depthM
        : 0;
  if (area > 0) {
    let h: number;
    if (area < 90) {
      h = clamp(5.5 + jitterM * 0.5, 5.0, 6.0);
    } else if (area > 250 && input.isUrbanOrTown) {
      const t = clamp((area - 250) / 650, 0, 1);
      h = clamp(12.5 + t * 5.0 + jitterM, 12.0, 18.0);
    } else if (area > 250 && !input.isUrbanOrTown) {
      h = clamp(8.5 + jitterM, 7.5, 9.5);
    } else {
      const t = (area - 90) / 160;
      const base = (input.isUrbanOrTown ? 8.1 : 7.4) + t * 0.9;
      h = clamp(base + jitterM * 0.75, 7.0, 9.5);
    }
    return {
      heightM: clamp(h, 4.5, 140.0),
      legacyHeightM,
      hasExplicitHeight: false,
      heightSource: 'area_landuse',
    };
  }

  // 5. Final default fallback
  return {
    heightM: 6.0,
    legacyHeightM,
    hasExplicitHeight: false,
    heightSource: 'default',
  };
}

/**
 * Exact oriented bounding-box containment check matching the `rotation.y = yawRad`
 * building local axes in `osmLandcover3d.ts` (`local +X -> (cosY, -sinY)`, `local +Z -> (sinY, cosY)`).
 */
export function isPointInsideBuildingFootprintObb(
  px: number,
  pz: number,
  bx: number,
  bz: number,
  widthM: number,
  depthM: number,
  yawRad: number,
  bufferM = TREE_BUILDING_CLEARANCE_M
): boolean {
  const rx = px - bx;
  const rz = pz - bz;
  const hw = widthM * 0.5 + bufferM;
  const hd = depthM * 0.5 + bufferM;
  const maxRSq = hw * hw + hd * hd;
  if (rx * rx + rz * rz > maxRSq) return false;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const u = rx * cosY - rz * sinY;
  const v = rx * sinY + rz * cosY;
  return Math.abs(u) <= hw && Math.abs(v) <= hd;
}

export interface OsmBuildingSpatialIndex {
  isPointBlocked(px: number, pz: number, bufferM?: number): boolean;
}

const BUILDING_SPATIAL_CELL_M = 28;
const INV_BUILDING_SPATIAL_CELL_M = 1 / BUILDING_SPATIAL_CELL_M;

/**
 * Builds a lightweight 28m spatial hash of all OSM building footprints once per load
 * so build-time tree exclusion checks run in O(local buildings) with exact OBB accuracy.
 */
export function createBuildingSpatialIndex(
  buildings: readonly OsmBuildingFootprint3D[]
): OsmBuildingSpatialIndex {
  const grid = new Map<number, OsmBuildingFootprint3D[]>();
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const key = packMaskCell(
      Math.floor(b.x * INV_BUILDING_SPATIAL_CELL_M),
      Math.floor(b.z * INV_BUILDING_SPATIAL_CELL_M)
    );
    let list = grid.get(key);
    if (!list) {
      list = [];
      grid.set(key, list);
    }
    list.push(b);
  }
  return {
    isPointBlocked(px: number, pz: number, bufferM = TREE_BUILDING_CLEARANCE_M): boolean {
      if (grid.size === 0) return false;
      const gx0 = Math.floor(px * INV_BUILDING_SPATIAL_CELL_M);
      const gz0 = Math.floor(pz * INV_BUILDING_SPATIAL_CELL_M);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = grid.get(packMaskCell(gx0 + dx, gz0 + dz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (
              isPointInsideBuildingFootprintObb(
                px,
                pz,
                b.x,
                b.z,
                b.widthM,
                b.depthM,
                b.yawRad,
                bufferM
              )
            ) {
              return true;
            }
          }
        }
      }
      return false;
    },
  };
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

const AGRICULTURAL_FALLBACK_PRESETS = new Set([
  'northern-classics',
  'ardennes',
  'french-countryside',
  'tuscany',
]);

const LANDCOVER_FARM_SUBCLASSES = new Set([
  'farmland',
  'farm',
  'farmyard',
  'meadow',
  'pasture',
  'grass',
  'orchard',
  'vineyard',
  'allotments',
  'plant_nursery',
]);

const LANDUSE_FARM_CLASSES = new Set([
  'farmland',
  'farm',
  'farmyard',
  'meadow',
  'pasture',
  'grass',
  'orchard',
  'vineyard',
  'allotments',
  'agriculture',
]);

const LANDUSE_WATER_CLASSES = new Set([
  'reservoir',
  'basin',
  'salt_pond',
  'water',
]);

const WATERWAY_WATER_CLASSES = new Set([
  'river',
  'canal',
  'riverbank',
  'stream',
]);

const LANDCOVER_WATER_SUBCLASSES = new Set([
  'water',
  'reservoir',
  'basin',
  'riverbank',
  'pond',
  'lake',
  'canal',
  'river',
]);

/**
 * Classifies an OpenMapTiles `landcover`, `landuse`, `water`, `waterway`, or `natural` feature into a corridor bitmask flag.
 */
export function classifyOpenMapTilesLandcoverFlag(
  layer: 'landcover' | 'landuse' | 'water' | 'waterway' | 'natural',
  cls: unknown,
  sub?: unknown
): number {
  if (layer === 'water') {
    return cls === undefined || typeof cls === 'string' ? MASK_WATER : 0;
  }
  if (typeof cls !== 'string') return 0;

  if (layer === 'waterway') {
    return WATERWAY_WATER_CLASSES.has(cls) ? MASK_WATER : 0;
  }
  if (layer === 'natural') {
    return cls === 'water' || cls === 'coastline' || cls === 'bay' || cls === 'strait'
      ? MASK_WATER
      : 0;
  }

  if (layer === 'landcover') {
    if (cls === 'water' || (typeof sub === 'string' && LANDCOVER_WATER_SUBCLASSES.has(sub))) {
      return MASK_WATER;
    }
    if (cls === 'wood') return MASK_FOREST;
    if (cls === 'farmland' || cls === 'crop') return MASK_FARMLAND;
    if (cls === 'grass') {
      if (
        sub === 'park' ||
        sub === 'garden' ||
        sub === 'recreation_ground' ||
        sub === 'village_green'
      ) {
        return MASK_PARK;
      }
      if (sub === undefined || (typeof sub === 'string' && LANDCOVER_FARM_SUBCLASSES.has(sub))) {
        return MASK_FARMLAND;
      }
    }
    return 0;
  }

  // layer === 'landuse'
  if (LANDUSE_WATER_CLASSES.has(cls)) {
    return MASK_WATER;
  }
  if (cls === 'forest') return MASK_FOREST;
  if (
    cls === 'residential' ||
    cls === 'commercial' ||
    cls === 'retail' ||
    cls === 'industrial' ||
    cls === 'neighbourhood' ||
    cls === 'suburb'
  ) {
    return MASK_TOWN;
  }
  if (
    cls === 'park' ||
    cls === 'garden' ||
    cls === 'recreation_ground' ||
    cls === 'village_green' ||
    cls === 'cemetery' ||
    cls === 'stadium' ||
    cls === 'pitch'
  ) {
    return MASK_PARK;
  }
  if (LANDUSE_FARM_CLASSES.has(cls)) {
    return MASK_FARMLAND;
  }
  return 0;
}

/**
 * Returns whether a course's biome is an agricultural European classics / countryside region
 * eligible for lowland farmland fallback when OSM agricultural polygons are sparse or offline.
 * Strictly false for arid, desert, alpine, nordic, and city biomes so wilderness stays wild.
 */
export function isAgriculturalFallbackCourse(course?: CourseRoute | null): boolean {
  if (!course || isCityThemedCourse(course)) return false;
  const presetId = resolveCourseSceneryConfig(course, course.theme).preset.id;
  return AGRICULTURAL_FALLBACK_PRESETS.has(presetId);
}

function hashCourseSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function hash2DUnit(ix: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed + 17, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const n00 = hash2DUnit(ix, iz, seed);
  const n10 = hash2DUnit(ix + 1, iz, seed);
  const n01 = hash2DUnit(ix, iz + 1, seed);
  const n11 = hash2DUnit(ix + 1, iz + 1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sz;
}

function isGentleLowlandForFallbackFarm(
  x: number,
  z: number,
  terrain: Terrain3D | null | undefined,
  spline: CourseSpline3D | null | undefined,
  maxFarmElevM: number,
  seed: number
): boolean {
  if (terrain) {
    const cover = terrain.sampleTerrainCover(x, z);
    if (cover === 'water' || cover === 'forest' || cover === 'rock' || cover === 'snow') {
      return false;
    }
    const hC = terrain.sampleTerrainHeight(x, z);
    if (!Number.isFinite(hC)) return false;
    const absElevM = (spline ? spline.baseElevationM : 0) + hC;
    if (absElevM > maxFarmElevM) return false;
    const step = 8.0;
    const gx = (terrain.sampleTerrainHeight(x + step, z) - terrain.sampleTerrainHeight(x - step, z)) / (step * 2);
    const gz = (terrain.sampleTerrainHeight(x, z + step) - terrain.sampleTerrainHeight(x, z - step)) / (step * 2);
    const slopeDeg = Math.atan(Math.hypot(gx, gz)) * (180 / Math.PI);
    if (slopeDeg > 8.5) return false;
  } else if (spline && spline.baseElevationM > maxFarmElevM) {
    return false;
  }

  // Macro open agricultural plain mask (~68% of flat European lowlands become open crop fields;
  // ~32% stay natural hedgerow pockets / meadows so countryside feels organic)
  const macro = valueNoise2D(x * 0.0024, z * 0.0024, seed + 419);
  const parcel = hash2DUnit(Math.floor(x / 150), Math.floor(z / 150), seed + 613);
  return macro * 0.65 + parcel * 0.35 > 0.31;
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

function getCourseSectorMetroFloor(course: CourseRoute, distM: number): number {
  const distKm = distM / 1000;
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      if (distKm >= s.startKm && distKm <= s.endKm) {
        if (s.theme === 'city') return 0.95;
        break;
      }
    }
  }
  if (Array.isArray(course.urbanZones)) {
    for (let i = 0; i < course.urbanZones.length; i++) {
      const z = course.urbanZones[i];
      if (distM >= z.startM && distM <= z.endM) {
        return z.density === 'city' ? 0.95 : 0.0;
      }
    }
  }
  return course.theme === 'city' ? 0.95 : 0.0;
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
): { urbanIntensity: Float32Array; metroIntensity: Float32Array; urbanMaxHeightM: Float32Array } {
  const totalM = spline ? spline.totalDistanceM : Math.max(1000, (course.totalDistanceKm || 10) * 1000);
  const sliceCount = Math.max(2, Math.ceil(totalM / URBAN_PROFILE_SLICE_STEP_M) + 1);
  const rawIntensity = new Float32Array(sliceCount);
  const rawMetro = new Float32Array(sliceCount);
  const rawMaxH = new Float32Array(sliceCount);
  const regionalDefaults = defaultRegionalHeightsForCourse(course, spline);

  // Bucket OSM building counts, real tall-building clusters, and height samples onto 20m spline slices
  const sliceCounts = new Uint16Array(sliceCount);
  const sliceTallMidCounts = new Uint16Array(sliceCount);
  const sliceHighriseCounts = new Uint16Array(sliceCount);
  const sliceHeights: number[][] | null =
    spline && buildings.length > 0 ? Array.from({ length: sliceCount }, () => []) : null;

  if (spline && buildings.length > 0) {
    const scratchHit: NearestRoadQueryResult = {
      distAlongCourseM: 0,
      distToCenterM: 0,
      roadY: 0,
    };
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const hit = spline.queryNearestRoad(b.x, b.z, scratchHit);
      if (!hit) continue;
      const centerSlice = clamp(
        Math.round(hit.distAlongCourseM / URBAN_PROFILE_SLICE_STEP_M),
        0,
        sliceCount - 1
      );

      if (b.distToRoadM <= 150 && hit.distToCenterM <= 145) {
        // Spread urban density influence ±60m (±3 slices) so streetwall blocks read continuously
        const lo = Math.max(0, centerSlice - 3);
        const hi = Math.min(sliceCount - 1, centerSlice + 3);
        for (let s = lo; s <= hi; s++) {
          sliceCounts[s]++;
          if (sliceHeights && s === centerSlice) {
            sliceHeights[s].push(b.heightM);
          }
        }
      }

      // Count genuine tall OSM buildings (>=18m mid-rises & >=30m high-rises) within 320m of corridor
      // so real downtowns/metropolises activate metro scale even on user-imported GPX routes,
      // while dense low-rise European towns (like Oudenaarde) remain strictly at town scale.
      const hasRealHeight = b.hasExplicitHeight !== false;
      if (hasRealHeight && hit.distToCenterM <= 320 && b.heightM >= 18.0) {
        const loM = Math.max(0, centerSlice - 8);
        const hiM = Math.min(sliceCount - 1, centerSlice + 8);
        const isHighrise = b.heightM >= 30.0;
        for (let s = loM; s <= hiM; s++) {
          sliceTallMidCounts[s]++;
          if (isHighrise) sliceHighriseCounts[s]++;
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
    const courseMetroFloor = getCourseSectorMetroFloor(course, dM);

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

    // Major-city signal requires either a city-themed route/zone OR multiple real tall OSM buildings (>=18m / >=30m)
    const osmMidMetro = clamp((sliceTallMidCounts[s] - 3) / 10, 0, 1);
    const osmHighMetro = clamp((sliceHighriseCounts[s] - 1) / 4, 0, 1);
    const osmMetro = clamp(Math.max(osmMidMetro, osmHighMetro), 0, 1);
    const metro = clamp(Math.max(courseMetroFloor, osmMetro), 0, 1);
    rawMetro[s] = metro;

    // Estimate 90th-percentile building height in slice; only project skyline tower heights inside major metros
    let estH = 0;
    if (sliceHeights && sliceHeights[s].length > 0) {
      const arr = sliceHeights[s];
      arr.sort((a, b) => a - b);
      const p90 = arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.9))];
      estH = p90;
    }
    const regionalEst =
      metro >= 0.55
        ? regionalDefaults.tallM
        : metro >= 0.30
          ? regionalDefaults.midM
          : intensity >= 0.45
            ? 12.5
            : intensity >= 0.22
              ? 10.5
              : 8.0;
    const scaleBoost = metro >= 0.30 ? clamp(metro * 1.12, 0.45, 1.0) : 1.0;
    rawMaxH[s] = clamp(Math.max(estH, regionalEst * scaleBoost), 6.0, 140.0);
  }

  return {
    urbanIntensity: smoothFloatArray(rawIntensity, 3),
    metroIntensity: smoothFloatArray(rawMetro, 4),
    urbanMaxHeightM: smoothFloatArray(rawMaxH, 3),
  };
}

function buildFarmlandProfileArray(
  course: CourseRoute | undefined,
  spline: CourseSpline3D | null | undefined,
  isFarmlandFn: (x: number, z: number) => boolean
): Float32Array {
  const totalM = spline
    ? spline.totalDistanceM
    : Math.max(1000, (course?.totalDistanceKm || 10) * 1000);
  const sliceCount = Math.max(2, Math.ceil(totalM / URBAN_PROFILE_SLICE_STEP_M) + 1);
  const raw = new Float32Array(sliceCount);
  if (!spline) return raw;

  const frame = createRoadFrame3D();
  const probeOffsets = [-110, -60, -24, 24, 60, 110];
  for (let s = 0; s < sliceCount; s++) {
    const dM = s * URBAN_PROFILE_SLICE_STEP_M;
    spline.sampleRoadFrame(dM, 0, frame);
    let hits = 0;
    for (let p = 0; p < probeOffsets.length; p++) {
      const off = probeOffsets[p];
      if (isFarmlandFn(frame.position.x + frame.right.x * off, frame.position.z + frame.right.z * off)) {
        hits++;
      }
    }
    raw[s] = hits / probeOffsets.length;
  }
  return smoothFloatArray(raw, 3);
}

export function createMaskBackedDataset(
  source: 'openfreemap' | 'fallback',
  tilesLoaded: number,
  zoom: number,
  cellSizeM: number,
  cellMasks: Map<number, number>,
  buildings: OsmBuildingFootprint3D[],
  course?: CourseRoute,
  spline?: CourseSpline3D | null,
  terrain?: Terrain3D | null,
  hasCoastalWater = false
): OsmSceneryDataset3D {
  const invCell = 1 / cellSizeM;
  const { urbanIntensity, metroIntensity, urbanMaxHeightM } = course
    ? buildUrbanProfileArrays(course, spline, cellSizeM, cellMasks, buildings)
    : {
        urbanIntensity: new Float32Array([0, 0]),
        metroIntensity: new Float32Array([0, 0]),
        urbanMaxHeightM: new Float32Array([10, 10]),
      };
  const fallbackCityCourse = course ? isCityThemedCourse(course) : false;
  const agriFallbackEligible = isAgriculturalFallbackCourse(course);
  const courseSeed = hashCourseSeed(course?.id || course?.name || 'farmland');
  const maxFarmElevM =
    course && resolveCourseSceneryConfig(course, course.theme).preset.id === 'tuscany' ? 680 : 540;

  // Count explicitly mapped OSM farmland polygons; if sparse (< 20 cells), allow rural classics lowland fallback
  let osmFarmlandCellCount = 0;
  cellMasks.forEach((m) => {
    if ((m & MASK_FARMLAND) !== 0) osmFarmlandCellCount++;
  });
  const enableLowlandFallback = agriFallbackEligible && (source === 'fallback' || osmFarmlandCellCount < 20);

  const scratchHit: NearestRoadQueryResult = {
    distAlongCourseM: 0,
    distToCenterM: 0,
    roadY: 0,
  };

  const isWaterNear = (x: number, z: number, bufferM = WATER_SHORELINE_BUFFER_M): boolean => {
    const b = bufferM > 0 ? bufferM : 0;
    const gxMin = Math.floor((x - b) * invCell);
    const gxMax = Math.floor((x + b) * invCell);
    const gzMin = Math.floor((z - b) * invCell);
    const gzMax = Math.floor((z + b) * invCell);
    for (let gx = gxMin; gx <= gxMax; gx++) {
      for (let gz = gzMin; gz <= gzMax; gz++) {
        if (((cellMasks.get(packMaskCell(gx, gz)) ?? 0) & MASK_WATER) !== 0) {
          return true;
        }
      }
    }
    if (terrain) {
      if (terrain.sampleTerrainCover(x, z) === 'water') return true;
      if (
        b > 0 &&
        (terrain.sampleTerrainCover(x - b, z) === 'water' ||
          terrain.sampleTerrainCover(x + b, z) === 'water' ||
          terrain.sampleTerrainCover(x, z - b) === 'water' ||
          terrain.sampleTerrainCover(x, z + b) === 'water')
      ) {
        return true;
      }
    }
    return false;
  };

  const isFarmlandAt = (x: number, z: number): boolean => {
    const gx = Math.floor(x * invCell);
    const gz = Math.floor(z * invCell);
    const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
    // Strict priority: WATER > TOWN > PARK > FOREST > FARMLAND > wilderness
    if ((mask & (MASK_WATER | MASK_TOWN | MASK_PARK | MASK_FOREST)) !== 0) {
      return false;
    }
    if (fallbackCityCourse) return false;
    if (spline) {
      const hit = spline.queryNearestRoad(x, z, scratchHit);
      if (hit && hit.distToCenterM <= 320) {
        const u = sampleFloatArrayLinear(
          urbanIntensity,
          URBAN_PROFILE_SLICE_STEP_M,
          hit.distAlongCourseM
        );
        if (u >= 0.34) return false;
      }
    }
    if ((mask & MASK_FARMLAND) !== 0) {
      return true;
    }
    if (enableLowlandFallback) {
      return isGentleLowlandForFallbackFarm(x, z, terrain, spline, maxFarmElevM, courseSeed);
    }
    return false;
  };

  const isFarmlandBoundaryAt = (x: number, z: number): boolean => {
    if (!isFarmlandAt(x, z)) return false;
    const gx = Math.floor(x * invCell);
    const gz = Math.floor(z * invCell);
    const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
    if ((mask & MASK_FARMLAND) !== 0) {
      const mL = cellMasks.get(packMaskCell(gx - 1, gz)) ?? 0;
      const mR = cellMasks.get(packMaskCell(gx + 1, gz)) ?? 0;
      const mD = cellMasks.get(packMaskCell(gx, gz - 1)) ?? 0;
      const mU = cellMasks.get(packMaskCell(gx, gz + 1)) ?? 0;
      return (
        (mL & (MASK_FARMLAND | MASK_WATER)) === 0 ||
        (mR & (MASK_FARMLAND | MASK_WATER)) === 0 ||
        (mD & (MASK_FARMLAND | MASK_WATER)) === 0 ||
        (mU & (MASK_FARMLAND | MASK_WATER)) === 0
      );
    }
    if (enableLowlandFallback) {
      return (
        (!isWaterNear(x - cellSizeM, z, 1.0) && !isFarmlandAt(x - cellSizeM, z)) ||
        (!isWaterNear(x + cellSizeM, z, 1.0) && !isFarmlandAt(x + cellSizeM, z)) ||
        (!isWaterNear(x, z - cellSizeM, 1.0) && !isFarmlandAt(x, z - cellSizeM)) ||
        (!isWaterNear(x, z + cellSizeM, 1.0) && !isFarmlandAt(x, z + cellSizeM))
      );
    }
    return false;
  };

  const farmlandIntensity = buildFarmlandProfileArray(course, spline, isFarmlandAt);
  const resolvedCoastal = Boolean(hasCoastalWater || terrain?.hasCoastalWater());

  return {
    source,
    tilesLoaded,
    zoom,
    cellSizeM,
    cellMasks,
    buildings,
    hasCoastalWater: resolvedCoastal,
    urbanSliceStepM: URBAN_PROFILE_SLICE_STEP_M,
    urbanIntensity,
    metroIntensity,
    urbanMaxHeightM,
    farmlandIntensity,
    isForestAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_WATER) === 0 && (mask & MASK_FOREST) !== 0;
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
      return (mask & MASK_WATER) === 0 && (mask & MASK_PARK) !== 0;
    },
    isWaterAt(x: number, z: number): boolean {
      const gx = Math.floor(x * invCell);
      const gz = Math.floor(z * invCell);
      const mask = cellMasks.get(packMaskCell(gx, gz)) ?? 0;
      return (mask & MASK_WATER) !== 0;
    },
    isWaterNear,
    isFarmlandAt,
    isFarmlandBoundaryAt,
    sampleUrbanIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleMetroIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(metroIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanMaxHeightAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanMaxHeightM, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleFarmlandIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(farmlandIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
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
  const { urbanIntensity, metroIntensity, urbanMaxHeightM } = buildUrbanProfileArrays(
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

  const agriFallbackEligible = isAgriculturalFallbackCourse(course);
  const courseSeed = hashCourseSeed(course.id || course.name || 'fallback-farm');
  const maxFarmElevM =
    resolveCourseSceneryConfig(course, course.theme).preset.id === 'tuscany' ? 680 : 540;

  const isFallbackTownAt = (x: number, z: number): boolean => {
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
  };

  const isFallbackWaterNear = (
    x: number,
    z: number,
    bufferM = WATER_SHORELINE_BUFFER_M
  ): boolean => {
    if (terrain.sampleTerrainCover(x, z) === 'water') return true;
    if (bufferM <= 0) return false;
    return (
      terrain.sampleTerrainCover(x - bufferM, z) === 'water' ||
      terrain.sampleTerrainCover(x + bufferM, z) === 'water' ||
      terrain.sampleTerrainCover(x, z - bufferM) === 'water' ||
      terrain.sampleTerrainCover(x, z + bufferM) === 'water'
    );
  };

  const isFallbackFarmlandAt = (x: number, z: number): boolean => {
    if (!agriFallbackEligible) return false;
    if (isFallbackParkAt(x, z) || isFallbackTownAt(x, z)) return false;
    const hit = spline.queryNearestRoad(x, z, scratchHit);
    if (hit && hit.distToCenterM <= 320) {
      const u = sampleFloatArrayLinear(
        urbanIntensity,
        URBAN_PROFILE_SLICE_STEP_M,
        hit.distAlongCourseM
      );
      if (u >= 0.34) return false;
    }
    return isGentleLowlandForFallbackFarm(x, z, terrain, spline, maxFarmElevM, courseSeed);
  };

  const isFallbackFarmlandBoundaryAt = (x: number, z: number): boolean => {
    if (!isFallbackFarmlandAt(x, z)) return false;
    return (
      (!isFallbackWaterNear(x - OSM_MASK_CELL_M, z, 1.0) &&
        !isFallbackFarmlandAt(x - OSM_MASK_CELL_M, z)) ||
      (!isFallbackWaterNear(x + OSM_MASK_CELL_M, z, 1.0) &&
        !isFallbackFarmlandAt(x + OSM_MASK_CELL_M, z)) ||
      (!isFallbackWaterNear(x, z - OSM_MASK_CELL_M, 1.0) &&
        !isFallbackFarmlandAt(x, z - OSM_MASK_CELL_M)) ||
      (!isFallbackWaterNear(x, z + OSM_MASK_CELL_M, 1.0) &&
        !isFallbackFarmlandAt(x, z + OSM_MASK_CELL_M))
    );
  };

  const farmlandIntensity = buildFarmlandProfileArray(course, spline, isFallbackFarmlandAt);

  return {
    source: 'fallback',
    tilesLoaded: 0,
    zoom: 0,
    cellSizeM: OSM_MASK_CELL_M,
    cellMasks: new Map(),
    buildings: [],
    hasCoastalWater: terrain.hasCoastalWater(),
    urbanSliceStepM: URBAN_PROFILE_SLICE_STEP_M,
    urbanIntensity,
    metroIntensity,
    urbanMaxHeightM,
    farmlandIntensity,
    isForestAt(x: number, z: number): boolean {
      if (cityCourse) return false;
      return terrain.sampleTerrainCover(x, z) === 'forest';
    },
    isTownAt: isFallbackTownAt,
    isParkAt(x: number, z: number): boolean {
      return isFallbackParkAt(x, z);
    },
    isWaterAt(x: number, z: number): boolean {
      return terrain.sampleTerrainCover(x, z) === 'water';
    },
    isWaterNear: isFallbackWaterNear,
    isFarmlandAt: isFallbackFarmlandAt,
    isFarmlandBoundaryAt: isFallbackFarmlandBoundaryAt,
    sampleUrbanIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleMetroIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(metroIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleUrbanMaxHeightAtDistance(distM: number): number {
      return sampleFloatArrayLinear(urbanMaxHeightM, URBAN_PROFILE_SLICE_STEP_M, distM);
    },
    sampleFarmlandIntensityAtDistance(distM: number): number {
      return sampleFloatArrayLinear(farmlandIntensity, URBAN_PROFILE_SLICE_STEP_M, distM);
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
  spline?: CourseSpline3D | null,
  terrain?: Terrain3D | null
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
    for (let i = 0; i + 9 < flatB.length; i += 10) {
      const srcIdx = flatB[i + 8];
      const heightSource =
        srcIdx >= 0 && srcIdx < OSM_BUILDING_HEIGHT_SOURCE_ENUM.length
          ? OSM_BUILDING_HEIGHT_SOURCE_ENUM[srcIdx]
          : 'default';
      buildings.push({
        x: flatB[i],
        z: flatB[i + 1],
        widthM: flatB[i + 2],
        depthM: flatB[i + 3],
        heightM: flatB[i + 4],
        yawRad: flatB[i + 5],
        distToRoadM: flatB[i + 6],
        hasExplicitHeight: flatB[i + 7] === 1,
        heightSource,
        legacyHeightM: flatB[i + 9],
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
      spline,
      terrain,
      Boolean(parsed.coastal)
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
      const srcIdx = b.heightSource ? OSM_BUILDING_HEIGHT_SOURCE_ENUM.indexOf(b.heightSource) : 4;
      buildings.push(
        Math.round(b.x * 100) / 100,
        Math.round(b.z * 100) / 100,
        Math.round(b.widthM * 100) / 100,
        Math.round(b.depthM * 100) / 100,
        Math.round(b.heightM * 100) / 100,
        Math.round(b.yawRad * 1000) / 1000,
        Math.round(b.distToRoadM * 100) / 100,
        b.hasExplicitHeight ? 1 : 0,
        srcIdx >= 0 ? srcIdx : 4,
        Math.round((b.legacyHeightM ?? b.heightM) * 100) / 100
      );
    }

    const payload: SerializedOsmSceneryDataset = {
      v: OSM_SCENERY_CACHE_VERSION,
      id: course.id,
      distKm: course.totalDistanceKm,
      tilesLoaded: dataset.tilesLoaded,
      zoom: dataset.zoom,
      cellSizeM: dataset.cellSizeM,
      coastal: dataset.hasCoastalWater,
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

function stampCorridorWaterDisk(
  cx: number,
  cz: number,
  radiusM: number,
  maskFlag: number,
  cellSizeM: number,
  spline: CourseSpline3D,
  cellMasks: Map<number, number>
): void {
  const corr = spline.queryCorridorDistance(cx, cz, 2);
  if (!corr || corr.distToRoadM > OSM_MASK_CORRIDOR_M + cellSizeM) return;
  const invCell = 1 / cellSizeM;
  const gxMin = Math.floor((cx - radiusM) * invCell);
  const gxMax = Math.floor((cx + radiusM) * invCell);
  const gzMin = Math.floor((cz - radiusM) * invCell);
  const gzMax = Math.floor((cz + radiusM) * invCell);
  for (let gx = gxMin; gx <= gxMax; gx++) {
    for (let gz = gzMin; gz <= gzMax; gz++) {
      const key = packMaskCell(gx, gz);
      const existing = cellMasks.get(key) ?? 0;
      if ((existing & maskFlag) === 0) {
        cellMasks.set(key, existing | maskFlag);
      }
    }
  }
}

function rasterizePolylineToMask(
  points: Array<{ x: number; z: number }>,
  halfWidthM: number,
  maskFlag: number,
  cellSizeM: number,
  spline: CourseSpline3D,
  cellMasks: Map<number, number>
): void {
  if (points.length < 2) return;
  const stepMaxM = Math.max(2.0, cellSizeM * 0.4);
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.1) continue;
    const steps = Math.max(1, Math.ceil(segLen / stepMaxM));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const sx = p0.x + dx * t;
      const sz = p0.z + dz * t;
      stampCorridorWaterDisk(sx, sz, halfWidthM, maskFlag, cellSizeM, spline, cellMasks);
    }
  }
}

function rasterizeCoastlineToMask(
  points: Array<{ x: number; z: number }>,
  cellSizeM: number,
  spline: CourseSpline3D,
  cellMasks: Map<number, number>
): void {
  if (points.length < 2) return;
  rasterizePolylineToMask(points, 6.0, MASK_WATER, cellSizeM, spline, cellMasks);
  const stepMaxM = Math.max(4.0, cellSizeM * 0.6);
  const oceanDepthOffsets = [15, 35, 60, 95, 130];
  for (let i = 0; i + 1 < points.length; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 0.5) continue;
    // OSM natural=coastline keeps land on left and ocean on right: with +X East, +Z South, right normal is (-dz, dx)
    const nx = -dz / segLen;
    const nz = dx / segLen;
    const steps = Math.max(1, Math.ceil(segLen / stepMaxM));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const sx = p0.x + dx * t;
      const sz = p0.z + dz * t;
      const shoreCorr = spline.queryCorridorDistance(sx, sz, 2);
      if (!shoreCorr || shoreCorr.distToRoadM > OSM_MASK_CORRIDOR_M + 140) continue;
      for (let dIdx = 0; dIdx < oceanDepthOffsets.length; dIdx++) {
        const off = oceanDepthOffsets[dIdx];
        stampCorridorWaterDisk(
          sx + nx * off,
          sz + nz * off,
          cellSizeM * 0.85,
          MASK_WATER,
          cellSizeM,
          spline,
          cellMasks
        );
      }
    }
  }
}

/**
 * Collects merged bridge and water-crossing causeway distance intervals `[startM, endM]` along the route
 * so roadside vegetation and utility poles are disabled on bridges while road-attached guardrails stay intact.
 */
export function collectBridgeAndWaterCausewaySpans(
  spline: CourseSpline3D,
  osmData: OsmSceneryDataset3D | null,
  terrain: Terrain3D | null,
  course: CourseRoute
): Array<{ startM: number; endM: number }> {
  const rawSpans: Array<{ startM: number; endM: number }> = [];
  if (Array.isArray(course.structureSpans)) {
    for (let i = 0; i < course.structureSpans.length; i++) {
      const s = course.structureSpans[i];
      if (s.type === 'bridge' && s.endM > s.startM) {
        rawSpans.push({ startM: s.startM, endM: s.endM });
      }
    }
  }

  if (spline && (osmData || terrain)) {
    const isCircuit = spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0;
    const maxDistM = isCircuit
      ? Math.min(spline.totalDistanceM, spline.circuitRejoinDistM + spline.circuitLoopLengthM)
      : spline.totalDistanceM;
    const frame = createRoadFrame3D();
    const stepM = 10;
    let activeStart = -1;

    for (let d = 0; d <= maxDistM + 0.5; d += stepM) {
      spline.sampleRoadFrame(d, 0, frame);
      const cx = frame.position.x;
      const cz = frame.position.z;
      const lx = cx - frame.right.x * 4.5;
      const lz = cz - frame.right.z * 4.5;
      const rx = cx + frame.right.x * 4.5;
      const rz = cz + frame.right.z * 4.5;

      const hitsWater =
        Boolean(
          osmData &&
            (osmData.isWaterNear(cx, cz, 2.5) ||
              osmData.isWaterNear(lx, lz, 2.5) ||
              osmData.isWaterNear(rx, rz, 2.5))
        ) ||
        Boolean(
          terrain &&
            (terrain.sampleTerrainCover(cx, cz) === 'water' ||
              terrain.sampleTerrainCover(lx, lz) === 'water' ||
              terrain.sampleTerrainCover(rx, rz) === 'water')
        );

      if (hitsWater) {
        if (activeStart < 0) activeStart = Math.max(0, d - 6);
      } else if (activeStart >= 0) {
        rawSpans.push({ startM: activeStart, endM: Math.min(maxDistM, d - stepM + 6) });
        activeStart = -1;
      }
    }
    if (activeStart >= 0) {
      rawSpans.push({ startM: activeStart, endM: maxDistM });
    }
  }

  if (rawSpans.length <= 1) return rawSpans;
  rawSpans.sort((a, b) => a.startM - b.startM);
  const merged: Array<{ startM: number; endM: number }> = [rawSpans[0]];
  for (let i = 1; i < rawSpans.length; i++) {
    const cur = rawSpans[i];
    const prev = merged[merged.length - 1];
    if (cur.startM <= prev.endM + 4.0) {
      if (cur.endM > prev.endM) prev.endM = cur.endM;
    } else {
      merged.push(cur);
    }
  }
  return merged;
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

  const cached = loadCachedOsmSceneryDataset(course, spline, terrain);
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
  let hasCoastalWater = false;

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

            // 1. Landcover wood, farmland/meadow & park polygons
            const landcover = vt.layers.landcover;
            if (landcover) {
              const extent = landcover.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;

              for (let i = 0; i < landcover.length; i++) {
                const feat = landcover.feature(i);
                if (feat.type !== 3) continue;
                const maskFlag = classifyOpenMapTilesLandcoverFlag(
                  'landcover',
                  feat.properties.class,
                  feat.properties.subclass
                );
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

            // 2. Landuse forest, urban/town, park/garden & farmland/meadow polygons
            const landuse = vt.layers.landuse;
            if (landuse) {
              const extent = landuse.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;

              for (let i = 0; i < landuse.length; i++) {
                const feat = landuse.feature(i);
                if (feat.type !== 3) continue;
                const maskFlag = classifyOpenMapTilesLandcoverFlag(
                  'landuse',
                  feat.properties.class,
                  feat.properties.subclass
                );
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

            // 2B. Park & water layers (preserve famous city gardens, Tuileries, rivers, basins & coastlines)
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
                if (feat.properties.class === 'ocean' || feat.properties.class === 'sea') {
                  hasCoastalWater = true;
                }
                if (feat.type === 3) {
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
                  for (let r = 0; r < localRings.length; r++) {
                    rasterizePolylineToMask(
                      localRings[r],
                      WATER_SHORELINE_BUFFER_M,
                      MASK_WATER,
                      OSM_MASK_CELL_M,
                      spline,
                      cellMasks
                    );
                  }
                } else if (
                  feat.type === 2 &&
                  (feat.properties.class === 'coastline' || feat.properties.natural === 'coastline')
                ) {
                  hasCoastalWater = true;
                  const rawLines = feat.loadGeometry();
                  for (let r = 0; r < rawLines.length; r++) {
                    const rr = rawLines[r];
                    const pts: Array<{ x: number; z: number }> = [];
                    for (let p = 0; p < rr.length; p++) {
                      pts.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                    }
                    rasterizeCoastlineToMask(pts, OSM_MASK_CELL_M, spline, cellMasks);
                  }
                }
              }
            }

            // 2C. Linear & polygonal waterways (rivers, canals, riverbanks, streams)
            const waterwayLayer = vt.layers.waterway;
            if (waterwayLayer) {
              const extent = waterwayLayer.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;
              for (let i = 0; i < waterwayLayer.length; i++) {
                const feat = waterwayLayer.feature(i);
                if (
                  feat.properties.brunnel === 'tunnel' ||
                  Number(feat.properties.intermittent) === 1
                ) {
                  continue;
                }
                const wFlag = classifyOpenMapTilesLandcoverFlag(
                  'waterway',
                  feat.properties.class,
                  feat.properties.subclass
                );
                if (wFlag === 0) continue;
                const rawGeoms = feat.loadGeometry();
                if (feat.type === 3) {
                  const localRings: Array<Array<{ x: number; z: number }>> = [];
                  for (let r = 0; r < rawGeoms.length; r++) {
                    const rr = rawGeoms[r];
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
                  for (let r = 0; r < localRings.length; r++) {
                    rasterizePolylineToMask(
                      localRings[r],
                      WATER_SHORELINE_BUFFER_M,
                      MASK_WATER,
                      OSM_MASK_CELL_M,
                      spline,
                      cellMasks
                    );
                  }
                } else if (feat.type === 2) {
                  const cls = feat.properties.class;
                  const halfW =
                    cls === 'river' ? 10.0 : cls === 'riverbank' ? 8.0 : cls === 'canal' ? 7.0 : 4.0;
                  for (let r = 0; r < rawGeoms.length; r++) {
                    const rr = rawGeoms[r];
                    const pts: Array<{ x: number; z: number }> = [];
                    for (let p = 0; p < rr.length; p++) {
                      pts.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                    }
                    rasterizePolylineToMask(pts, halfW, MASK_WATER, OSM_MASK_CELL_M, spline, cellMasks);
                  }
                }
              }
            }

            // 2D. Dedicated coastline / maritime boundary fallback polylines
            for (const cLayer of [vt.layers.coastline, vt.layers.boundary]) {
              if (!cLayer) continue;
              const extent = cLayer.extent || 4096;
              const size = extent * powZ;
              const x0 = extent * tile.tx;
              const y0 = extent * tile.ty;
              for (let i = 0; i < cLayer.length; i++) {
                const feat = cLayer.feature(i);
                if (feat.type !== 2) continue;
                const isCoast =
                  feat.properties.class === 'coastline' ||
                  feat.properties.natural === 'coastline' ||
                  Boolean(feat.properties.maritime);
                if (!isCoast) continue;
                hasCoastalWater = true;
                if (feat.properties.class === 'coastline' || feat.properties.natural === 'coastline') {
                  const rawLines = feat.loadGeometry();
                  for (let r = 0; r < rawLines.length; r++) {
                    const rr = rawLines[r];
                    const pts: Array<{ x: number; z: number }> = [];
                    for (let p = 0; p < rr.length; p++) {
                      pts.push(tileCoordToLocalXZ(rr[p].x, rr[p].y, x0, y0, size, xf));
                    }
                    rasterizeCoastlineToMask(pts, OSM_MASK_CELL_M, spline, cellMasks);
                  }
                }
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

                // Shoelace area of local building polygon footprint (falls back to widthM * depthM when tiny/degenerate)
                let shoelace2 = 0;
                for (let p = 0; p < vertCount; p++) {
                  const q = (p + 1) % vertCount;
                  shoelace2 += localPts[p].x * localPts[q].z - localPts[q].x * localPts[p].z;
                }
                const polyAreaM2 = Math.abs(shoelace2) * 0.5;
                const cellMask =
                  cellMasks.get(packMaskCell(Math.floor(cx / OSM_MASK_CELL_M), Math.floor(cz / OSM_MASK_CELL_M))) ?? 0;
                const isUrbanOrTown =
                  (cellMask & MASK_TOWN) !== 0 ||
                  isCityThemedCourse(course) ||
                  getCourseSectorCityFloor(course, nearHit ? nearHit.distAlongCourseM : 0) >= 0.35;
                const resolvedH = resolveOsmBuildingHeight({
                  properties: feat.properties as Record<string, unknown>,
                  widthM,
                  depthM,
                  footprintAreaM2: polyAreaM2 >= 8 ? polyAreaM2 : undefined,
                  isUrbanOrTown,
                  x: cx,
                  z: cz,
                });

                buildings.push({
                  x: cx,
                  z: cz,
                  widthM,
                  depthM,
                  heightM: resolvedH.heightM,
                  yawRad,
                  distToRoadM,
                  hasExplicitHeight: resolvedH.hasExplicitHeight,
                  heightSource: resolvedH.heightSource,
                  legacyHeightM: resolvedH.legacyHeightM,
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
    spline,
    terrain,
    hasCoastalWater
  );
  saveCachedOsmSceneryDataset(course, dataset);
  return dataset;
}
