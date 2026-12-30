/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RouteTheme, SceneryBiomeId } from '../types.ts';
import { normalizeSceneryPresetId } from '../scenerySelector.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import {
  isSteepCliffDrop,
  RETAINING_WALL_CLIPPED_VERGE_REACH_M,
  ROAD_HALF_WIDTH_METERS,
  ROAD_SURFACE_ELEV_M,
  sampleRoadVergeApronY,
  VERGE_OUTER_HALF_WIDTH_METERS,
} from './roadMeshBuilder.ts';
import {
  getGraphicsPresetConfig,
  type GraphicsPresetTier,
} from './graphicsPresets.ts';
import {
  collectCorridorChunksWithWings,
  collectTier2ChunksWithWings,
  computeExpandedTerrainBounds,
  DEM_CACHE_SCHEMA_VERSION,
  type DemFarGridSample,
  type DemNearChunkSample,
  type DemTerrainDataset,
  type DemUltraFarGridSample,
  esriSatelliteUrl,
  FAR_CHUNK_CORRIDOR_RADIUS_M,
  FAR_CHUNK_SIZE_M,
  FAR_VISTA_BASE_STEP_M,
  FAR_VISTA_PAD_M,
  latLonToTilePixel,
  latLonToWorldTileCoords,
  NEAR_CHUNK_SIZE_M,
  NEAR_CORRIDOR_HALF_WIDTH_M,
  NEAR_GRID_DIM,
  NEAR_VERTEX_STEP_M,
  sampleDemTerrainForCourse,
  sharedEsriSatelliteTilePool,
  TileImageFetchPool,
  ULTRA_FAR_BASE_STEP_M,
  ULTRA_FAR_MAX_DIM,
  ULTRA_FAR_PAD_M,
} from './demGridSampler3d.ts';
import type { AtmosphericHazeUniforms3D } from './skySystem3d.ts';
import {
  computeGeographicTreelineM,
  isWesternNorthAmerica,
} from './treeGeometry3d.ts';
import {
  classifySatelliteRgbGroundCover,
  type SatelliteGroundCoverKind,
} from '../routeClimate.ts';
import {
  buildTerrainNormalMapPair,
  resolveTerrainNormalBiomeFamily,
  type TerrainNormalBiomeFamily,
  type TerrainNormalMapPair,
} from './terrainNormalMaps3d.ts';
import {
  buildRockShaderUniforms,
  buildTerrainRockNormalPerturbGlsl,
  buildTerrainSlopeEdgeGlsl,
  getOrCreateTerrainDetailTextures,
  ROCK_SHADER_UNIFORMS_AND_HELPERS_GLSL,
  TERRAIN_DETAIL_TUNING,
  type RockShaderUniforms,
} from './cliffRockShader3d.ts';

export type { SatelliteGroundCoverKind };

export interface SatelliteCoverSample {
  r: number;
  g: number;
  b: number;
  cover: SatelliteGroundCoverKind;
}

export function createSatelliteCoverSample(): SatelliteCoverSample {
  return {
    r: 0,
    g: 0,
    b: 0,
    cover: 'unknown',
  };
}

export type TerrainCoverKind =
  | 'forest'
  | 'meadow'
  | 'farmland'
  | 'rock'
  | 'snow'
  | 'water'
  | 'arid';

const COVER_KINDS: readonly TerrainCoverKind[] = [
  'forest',
  'meadow',
  'farmland',
  'rock',
  'snow',
  'water',
  'arid',
];

const COVER_FOREST = 0;
const COVER_MEADOW = 1;
const COVER_FARMLAND = 2;
const COVER_ROCK = 3;
const COVER_SNOW = 4;
const COVER_WATER = 5;
const COVER_ARID = 6;

const ROAD_CARVE_INNER_M = 24.0;
const ROAD_CARVE_OUTER_M = 55.0;
const ROAD_EMBANKMENT_OUTER_M = 85.0;
const ROAD_CORRIDOR_DATUM_OUTER_M = 480.0;
const ROAD_BED_OFFSET_M = -1.6;
const ROAD_CUT_BANK_SLOPE = 0.55;
const ROAD_EMBANKMENT_SLOPE = 0.50;
const ROAD_TRIANGLE_OMIT_RADIUS_M = 13.0;
const ROAD_CENTROID_GUARD_RADIUS_M = 10.0;
const ROAD_CENTROID_MAX_Y_OFFSET_M = -0.35;
const ROAD_CENTROID_CLAMP_OFFSET_M = -0.55;
const ROAD_NO_WATER_RADIUS_M = 30.0;

const FAR_DEPRESS_INNER_M = 1200;
const FAR_DEPRESS_OUTER_M = 1850;
const FAR_DEPRESS_DEPTH_M = -120.0;
const FAR_TIER1_FOOTPRINT_CLEARANCE_M = 28.0;
const FAR_TIER1_NEST_BLEND_M = 550.0;

const FAR_CHUNK_GRID_DIM = 25; // 25x25 vertices over 6000m x 6000m -> 250m vertex step
const FAR_CHUNK_STEP_M = FAR_CHUNK_SIZE_M / (FAR_CHUNK_GRID_DIM - 1);
const FAR_CHUNK_CULL_RADIUS_M = 116000;
const FAR_CHUNK_CULL_RADIUS_SQ = FAR_CHUNK_CULL_RADIUS_M * FAR_CHUNK_CULL_RADIUS_M;

export const TIER3_VERTICAL_EXAGGERATION = 1.25;
const TIER3_NEST_DEPRESS_M = -180.0;
const TIER3_NEST_BLEND_M = 4500.0;
const TIER3_RIM_TAPER_M = 8000;
const TIER3_RIM_DROP_M = 420.0;
const SYNTHETIC_ULTRA_FAR_PAD_M = 85000;

const NEAR_CHUNK_CULL_RADIUS_M = 9000;
const NEAR_CHUNK_CULL_RADIUS_SQ = NEAR_CHUNK_CULL_RADIUS_M * NEAR_CHUNK_CULL_RADIUS_M;
const NEAR_CHUNK_CULL_BEHIND_M = 5000;
const NEAR_CHUNK_CULL_AHEAD_M = 9000;
const NEAR_CHUNK_CULL_LATERAL_M = 6800;
const NEAR_CHUNK_HALF_DIAG_M = Math.ceil(NEAR_CHUNK_SIZE_M * 0.72);

const SAT_TINT_BLEND = 0.16;
const CLIFF_SLOPE_DEG = 28.0;

// Camera-streamed chunked Tier 2 (Z=13/12, 512/256) + LRU high-res Tier 1 (512 close / 256 mid, Z=14) satellite baker
const NEAR_SAT_ZOOM = 14;
const NEAR_SAT_MID_FALLBACK_ZOOM = 13;
const NEAR_SAT_FALLBACK_ZOOM = 12;
const NEAR_SAT_TEX_SIZE = 512;
const NEAR_SAT_DISTANT_TEX_SIZE = 256;
const NEAR_SAT_HIGH_RES_RADIUS_M = 1200;
const NEAR_SAT_HIGH_RES_RADIUS_SQ = NEAR_SAT_HIGH_RES_RADIUS_M * NEAR_SAT_HIGH_RES_RADIUS_M;
const NEAR_SAT_IMMEDIATE_RADIUS_M = 2000;
const NEAR_SAT_IMMEDIATE_RADIUS_SQ = NEAR_SAT_IMMEDIATE_RADIUS_M * NEAR_SAT_IMMEDIATE_RADIUS_M;
const NEAR_SAT_PROTECT_RADIUS_M = 3500;
const NEAR_SAT_PROTECT_RADIUS_SQ = NEAR_SAT_PROTECT_RADIUS_M * NEAR_SAT_PROTECT_RADIUS_M;
const NEAR_SAT_EVICT_HYSTERESIS_M = NEAR_CHUNK_SIZE_M;
const NEAR_SAT_STREAM_RADIUS_M = 9200;
const NEAR_SAT_STREAM_RADIUS_SQ = NEAR_SAT_STREAM_RADIUS_M * NEAR_SAT_STREAM_RADIUS_M;
const NEAR_SAT_PREVIEW_RADIUS_M = 10500;
const NEAR_SAT_PREVIEW_RADIUS_SQ = NEAR_SAT_PREVIEW_RADIUS_M * NEAR_SAT_PREVIEW_RADIUS_M;
const NEAR_SAT_LRU_CAPACITY_ULTRA = 128;
const NEAR_SAT_LRU_CAPACITY_HIGH = 96;
const NEAR_SAT_LRU_CAPACITY_MEDIUM = 48;
const NEAR_SAT_LRU_CAPACITY_LOW = 0;
const NEAR_SAT_BATCH_SIZE = 1;

const FAR_SAT_LOCAL_ZOOM = 13;
const FAR_SAT_ZOOM = 12;
const FAR_SAT_FALLBACK_ZOOM = 11;
const FAR_SAT_LOCAL_TEX_SIZE = 512;
const FAR_SAT_DISTANT_TEX_SIZE = 256;
const FAR_SAT_LOCAL_RADIUS_M = 30000;
const FAR_SAT_LOCAL_RADIUS_SQ = FAR_SAT_LOCAL_RADIUS_M * FAR_SAT_LOCAL_RADIUS_M;
const FAR_SAT_STREAM_RADIUS_M = 84000;
const FAR_SAT_STREAM_RADIUS_SQ = FAR_SAT_STREAM_RADIUS_M * FAR_SAT_STREAM_RADIUS_M;
const FAR_SAT_LRU_CAPACITY = 128;
const FAR_SAT_BATCH_SIZE = 1;

// Strict frame pacing: bake/upload at most 1 chunk every 6 rendered frames so slow GPUs never hitch
const SAT_UPLOAD_FRAME_STRIDE = 6;
const BAKE_MIN_ACTIVE_IDLE_MS = 2.0;

const SAT_CANVAS_FILTER = 'contrast(1.12) saturate(1.20) brightness(1.06)';
const SAT_BIOME_TINT_ALPHA = 0.07;
const SAT_MICRO_GRAIN_ALPHA = 0.06;
const GHOST_ROAD_ERASE_INNER_M = 4.6;
const GHOST_ROAD_ERASE_OUTER_M = 8.5;

let sharedMicroGrainCanvas: HTMLCanvasElement | null = null;

function getSharedMicroGrainCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (sharedMicroGrainCanvas) return sharedMicroGrainCanvas;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lo = valueNoise2D(x * 0.25, y * 0.25, 4127) - 0.5;
      const hi = hash2D(x, y, 6199) - 0.5;
      const v = clamp(Math.round(128 + (lo * 46 + hi * 34)), 0, 255);
      const idx = (y * size + x) * 4;
      data[idx] = v;
      data[idx + 1] = v;
      data[idx + 2] = v;
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  sharedMicroGrainCanvas = canvas;
  return canvas;
}

const TIER1_DETAIL_TEX_SIZE = 256;

function periodicValueNoise2D(
  u: number,
  v: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const x = u * periodX;
  const y = v * periodY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const y0 = ((iy % periodY) + periodY) % periodY;
  const y1 = (y0 + 1) % periodY;

  const n00 = hash2D(x0, y0, seed);
  const n10 = hash2D(x1, y0, seed);
  const n01 = hash2D(x0, y1, seed);
  const n11 = hash2D(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Pre-bakes a tileable 256x256 procedural sunlit meadow/grass/duff detail texture
 * once at startup (zero network calls).
 */
function buildGroundDetailTexture(): THREE.DataTexture {
  const size = TIER1_DETAIL_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macroMottle = periodicValueNoise2D(u, v, 6, 6, 3101) - 0.5;
      const clumpNoise = periodicValueNoise2D(u, v, 18, 18, 3217) - 0.5;
      const duffGrain = periodicValueNoise2D(u, v, 48, 48, 3343) - 0.5;
      const fineBlade = hash2D(x, y, 3499) - 0.5;

      // Fresh sunlit meadow / warm duff micro-patches centered around sRGB ~(112, 136, 84)
      const dryDuffT = smoothstep01((macroMottle + 0.18) * 1.6);
      const baseR = 104 + dryDuffT * 26;
      const baseG = 134 - dryDuffT * 8;
      const baseB = 80 + dryDuffT * 10;

      const delta = macroMottle * 24 + clumpNoise * 22 + duffGrain * 18 + fineBlade * 16;
      const idx = (y * size + x) * 4;
      data[idx] = clamp(Math.round(baseR + delta * 1.05), 28, 240);
      data[idx + 1] = clamp(Math.round(baseG + delta * 1.12), 32, 244);
      data[idx + 2] = clamp(Math.round(baseB + delta * 0.85), 22, 220);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pre-bakes a tileable 256x256 sunlit golden dry-grass, straw-tussock, and native
 * olive-sage bushland micro-detail texture for arid, desert, and Australian summer hills
 * so Tier 1 slopes read warm golden-tan instead of dark pine-needle green.
 */
function buildAridGroundDetailTexture(): THREE.DataTexture {
  const size = TIER1_DETAIL_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macroMottle = periodicValueNoise2D(u, v, 6, 6, 3607) - 0.5;
      const clumpNoise = periodicValueNoise2D(u, v, 16, 16, 3727) - 0.5;
      const strawStreaks = periodicValueNoise2D(u, v, 44, 18, 3847) - 0.5;
      const fineBlade = hash2D(x, y, 3967) - 0.5;

      // Sunlit dry-grass straw vs muted olive-ochre bushland patches centered around ~(190, 168, 112)
      const olivePatchT = smoothstep01((macroMottle + 0.12) * 1.5);
      const baseR = 198 - olivePatchT * 30;
      const baseG = 175 - olivePatchT * 20;
      const baseB = 116 - olivePatchT * 18;

      const delta = macroMottle * 22 + clumpNoise * 22 + strawStreaks * 22 + fineBlade * 16;
      const idx = (y * size + x) * 4;
      data[idx] = clamp(Math.round(baseR + delta * 1.06), 44, 245);
      data[idx + 1] = clamp(Math.round(baseG + delta * 0.98), 42, 238);
      data[idx + 2] = clamp(Math.round(baseB + delta * 0.72), 30, 212);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Pre-bakes a tileable 256x256 procedural cut-bank rock, stratified soil, and scree
 * detail texture once at startup (zero network calls).
 */
function buildRockBankDetailTexture(): THREE.DataTexture {
  const size = TIER1_DETAIL_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Stratified horizontal/diagonal rock ledges + scree pockets + mineral grit
      const strataWarp = (periodicValueNoise2D(u, v, 5, 5, 4111) - 0.5) * 0.08;
      const strataBand =
        periodicValueNoise2D(u, (v + strataWarp + 1) % 1, 8, 28, 4219) - 0.5;
      const screePocket = periodicValueNoise2D(u, v, 20, 20, 4337) - 0.5;
      const gritNoise = periodicValueNoise2D(u, v, 56, 56, 4451) - 0.5;
      const pebbleSpeck = hash2D(x, y, 4591) - 0.5;

      // Stratified tan/grey cut-bank soil & granite scree centered around ~(136, 124, 104)
      const slateMix = smoothstep01((screePocket + 0.12) * 1.8);
      const baseR = 142 - slateMix * 18;
      const baseG = 128 - slateMix * 12;
      const baseB = 104 - slateMix * 4;

      const delta =
        strataBand * 34 + screePocket * 22 + gritNoise * 18 + pebbleSpeck * 18;
      const idx = (y * size + x) * 4;
      data[idx] = clamp(Math.round(baseR + delta), 32, 240);
      data[idx + 1] = clamp(Math.round(baseG + delta * 0.96), 30, 235);
      data[idx + 2] = clamp(Math.round(baseB + delta * 0.88), 26, 225);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export type TerrainColorMode3D = 'blended' | 'satellite' | 'vertex';

export const BLENDED_CAMERA_VERTEX_INNER_M = 500.0;
export const BLENDED_CAMERA_SATELLITE_OUTER_M = 1000.0;
export const BLENDED_ROAD_VERTEX_INNER_M = BLENDED_CAMERA_VERTEX_INNER_M;
export const BLENDED_ROAD_SATELLITE_OUTER_M = BLENDED_CAMERA_SATELLITE_OUTER_M;

/**
 * Computes the satellite texture blend weight in [0..1] at a given distance
 * (`distFromCameraM`) from the active camera for the active `TerrainColorMode3D`:
 * - `'vertex'`: always `0` (100% biome vertex color)
 * - `'satellite'`: always `1` (100% satellite imagery)
 * - `'blended'` (default): `0` inside `<= 500m`, smooth Hermite blend across `500m..1000m`, `1` at `>= 1000m`.
 */
export function computeBlendedSatelliteWeight(
  distFromCameraM: number,
  mode: TerrainColorMode3D
): number {
  if (mode === 'vertex') return 0;
  if (mode === 'satellite') return 1;
  if (!Number.isFinite(distFromCameraM) || distFromCameraM >= BLENDED_CAMERA_SATELLITE_OUTER_M) return 1;
  if (distFromCameraM <= BLENDED_CAMERA_VERTEX_INNER_M) return 0;
  return smoothstep01(
    (distFromCameraM - BLENDED_CAMERA_VERTEX_INNER_M) /
      (BLENDED_CAMERA_SATELLITE_OUTER_M - BLENDED_CAMERA_VERTEX_INNER_M)
  );
}

export interface Terrain3DBuildOptions {
  terrainColorMode?: TerrainColorMode3D;
  satelliteOverlayEnabled?: boolean;
  maxAnisotropy?: number;
  initialCameraPos?: THREE.Vector3 | null;
  getCameraPos?: () => THREE.Vector3 | null;
  onTextureUpdated?: () => void;
  onOverviewPixelsReady?: () => void;
  demDatasetOverride?: DemTerrainDataset;
  hazeUniforms?: AtmosphericHazeUniforms3D | null;
}

interface BiomeTerrainPalette {
  meadow: string;
  forest: string;
  farmland: string;
  rock: string;
  snow: string;
  water: string;
  arid: string;
  isAridRegion?: boolean;
  isDesertRegion?: boolean;
  isCoastalRegion?: boolean;
  isCityRegion?: boolean;
  syntheticReliefScale: number;
  syntheticRidgeScale: number;
}

const BIOME_TERRAIN_PALETTES: Record<SceneryBiomeId, BiomeTerrainPalette> = {
  alpine: {
    meadow: '#5a9447',
    forest: '#2b5938',
    farmland: '#7fa14f',
    rock: '#7a808a',
    snow: '#edf4fa',
    water: '#2b7ba6',
    arid: '#8b846d',
    syntheticReliefScale: 1.0,
    syntheticRidgeScale: 520,
  },
  arid: {
    meadow: '#ccb66e',
    forest: '#6e834e',
    farmland: '#d9c07c',
    rock: '#b67d5a',
    snow: '#eef2f5',
    water: '#327794',
    arid: '#d6b274',
    isAridRegion: true,
    syntheticReliefScale: 0.72,
    syntheticRidgeScale: 260,
  },
  city: {
    meadow: '#5b8a49',
    forest: '#3d6640',
    farmland: '#8c8d89',
    rock: '#83878c',
    snow: '#e8eef5',
    water: '#33658a',
    arid: '#94938b',
    isCityRegion: true,
    syntheticReliefScale: 0.32,
    syntheticRidgeScale: 90,
  },
  desert: {
    meadow: '#c19c68',
    forest: '#857752',
    farmland: '#c2a668',
    rock: '#bf6c49',
    snow: '#efe6d8',
    water: '#2a7899',
    arid: '#d8ab74',
    isAridRegion: true,
    isDesertRegion: true,
    syntheticReliefScale: 0.65,
    syntheticRidgeScale: 230,
  },
  'east-asia': {
    meadow: '#5a9146',
    forest: '#2a5a3a',
    farmland: '#89a34c',
    rock: '#636a73',
    snow: '#edf3f8',
    water: '#1e6e9e',
    arid: '#9e8c65',
    isCoastalRegion: true,
    syntheticReliefScale: 0.92,
    syntheticRidgeScale: 380,
  },
  'french-countryside': {
    meadow: '#529148',
    forest: '#2e6138',
    farmland: '#8fa349',
    rock: '#8d8c82',
    snow: '#eef4fa',
    water: '#2f729e',
    arid: '#a89668',
    syntheticReliefScale: 0.55,
    syntheticRidgeScale: 165,
  },
  mediterranean: {
    meadow: '#8aa456',
    forest: '#426f44',
    farmland: '#b8aa5e',
    rock: '#b3ab9c',
    snow: '#f0f4f8',
    water: '#1273b5',
    arid: '#cab078',
    isCoastalRegion: true,
    syntheticReliefScale: 0.85,
    syntheticRidgeScale: 340,
  },
  nordic: {
    meadow: '#597a46',
    forest: '#274d3a',
    farmland: '#778f4f',
    rock: '#636b78',
    snow: '#eaf3fa',
    water: '#235982',
    arid: '#7e7d5a',
    isCoastalRegion: true,
    syntheticReliefScale: 0.96,
    syntheticRidgeScale: 460,
  },
  'northern-classics': {
    meadow: '#4d7d44',
    forest: '#2c5434',
    farmland: '#7d8a4b',
    rock: '#686e75',
    snow: '#e6edf5',
    water: '#36607d',
    arid: '#877a5c',
    syntheticReliefScale: 0.38,
    syntheticRidgeScale: 110,
  },
  tuscany: {
    meadow: '#8fa050',
    forest: '#45683e',
    farmland: '#c6ad60',
    rock: '#b09777',
    snow: '#f2f1eb',
    water: '#2a6f9c',
    arid: '#cfa86c',
    syntheticReliefScale: 0.62,
    syntheticRidgeScale: 195,
  },
};

function resolveBiomeId(
  theme?: RouteTheme | string | null,
  lat?: number,
  lon?: number,
  baseElevM?: number
): SceneryBiomeId {
  const preset = normalizeSceneryPresetId(theme);
  if (preset === 'alpine-foothills') return 'alpine';
  if (preset === 'front-range') return (baseElevM ?? 0) >= 2050 ? 'alpine' : 'arid';
  if (preset === 'ardennes') return 'northern-classics';
  if (
    (preset === 'arid' || preset === 'desert') &&
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    isWesternNorthAmerica(lat, lon) &&
    (baseElevM ?? 0) >= 2050
  ) {
    return 'alpine';
  }
  return preset;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function packChunkKey(cx: number, cz: number): number {
  return (cx + 131072) * 262144 + (cz + 131072);
}

function hash2D(ix: number, iz: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function valueNoise2D(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);

  const n00 = hash2D(ix, iz, seed);
  const n10 = hash2D(ix + 1, iz, seed);
  const n01 = hash2D(ix, iz + 1, seed);
  const n11 = hash2D(ix + 1, iz + 1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sz;
}

function fbm2D(x: number, z: number, seed: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    value += amp * valueNoise2D(x * freq, z * freq, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return value / norm;
}

/**
 * Deterministic synthetic heightfield (meters ASL) for non-GPX or offline courses,
 * anchoring smoothly to the nearest road elevation and rising into dramatic biome mountain ridges.
 */
function sampleSyntheticElevationM(
  x: number,
  z: number,
  spline: CourseSpline3D,
  palette: BiomeTerrainPalette,
  seed: number
): number {
  const corridor = spline.queryCorridorDistance(x, z, 5);
  const anchorRoadY = corridor ? corridor.roadY : 0;
  const distToRoad = corridor ? corridor.distToRoadM : 2200;

  // Multi-octave rolling hills near the corridor
  const nMid = fbm2D(x * 0.00075, z * 0.00075, seed + 17, 3) - 0.48;
  const nFine = fbm2D(x * 0.0028, z * 0.0028, seed + 53, 2) - 0.5;
  const hillAmp = 75 * palette.syntheticReliefScale;

  // Dramatic distant mountain ridges (ridged multifractal) growing away from the road valley
  const ridgeRaw = 1 - Math.abs(fbm2D(x * 0.00024, z * 0.00024, seed + 109, 4) * 2 - 1);
  const ridgePeak = ridgeRaw * ridgeRaw;
  const valleyOpen = smoothstep01((distToRoad - 180) / 1900);
  const ridgeElev = ridgePeak * palette.syntheticRidgeScale * valleyOpen;
  const hillCorridorFade = smoothstep01((distToRoad - 20) / 140);

  const relY =
    anchorRoadY +
    (nMid * hillAmp + nFine * (18 * palette.syntheticReliefScale)) * hillCorridorFade +
    ridgeElev;
  return spline.baseElevationM + relY;
}

/**
 * Fast O(1) procedural mountain range heightfield out to ~85 km for synthetic / non-GPX courses.
 */
function sampleSyntheticUltraFarElevationM(
  x: number,
  z: number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  baseElevationM: number,
  palette: BiomeTerrainPalette,
  seed: number
): number {
  const dxBox = x < bounds.minX ? bounds.minX - x : x > bounds.maxX ? x - bounds.maxX : 0;
  const dzBox = z < bounds.minZ ? bounds.minZ - z : z > bounds.maxZ ? z - bounds.maxZ : 0;
  const distToBounds = Math.hypot(dxBox, dzBox);

  const macroChain = fbm2D(x * 0.000055, z * 0.000055, seed + 211, 3);
  const horizonMassif = fbm2D(x * 0.000028, z * 0.000028, seed + 523, 3);
  const ridgeA = 1 - Math.abs(fbm2D(x * 0.00018, z * 0.00018, seed + 109, 4) * 2 - 1);
  const ridgeB = 1 - Math.abs(fbm2D(x * 0.00038, z * 0.00038, seed + 409, 3) * 2 - 1);
  const ridgePeak = ridgeA * ridgeA * 0.72 + ridgeB * ridgeB * 0.28;

  const farRamp = smoothstep01((distToBounds - 1200) / 10000);
  const massifRamp = smoothstep01((distToBounds - 7000) / 16000);
  const alpineHorizonRamp = smoothstep01((distToBounds - 22000) / 38000);
  const boldPeaks =
    ridgePeak *
    palette.syntheticRidgeScale *
    (1.25 + 1.05 * macroChain + 0.65 * horizonMassif * alpineHorizonRamp) *
    (0.45 + 0.85 * massifRamp + 0.45 * alpineHorizonRamp);
  const baseHills =
    (fbm2D(x * 0.00030, z * 0.00030, seed + 17, 2) - 0.45) *
    (115 * palette.syntheticReliefScale);

  return baseElevationM + baseHills + boldPeaks * farRamp;
}

function classifyVertexCover(
  absElevM: number,
  slopeDeg: number,
  treelineM: number,
  snowlineM: number,
  palette: BiomeTerrainPalette,
  satR: number,
  satG: number,
  satB: number,
  hasSat: boolean,
  vx: number,
  vz: number,
  seed: number,
  distToRoadM = Infinity
): number {
  const allowWater = distToRoadM > ROAD_NO_WATER_RADIUS_M;

  // 1. Coastal / low-elevation water (strictly outside 30m road corridor)
  if (allowWater && absElevM <= 1.2) {
    if (hasSat && satB > satR + 14 && satB > satG + 2) {
      return COVER_WATER;
    }
    if (!hasSat && palette.isCoastalRegion && absElevM <= 0.4) {
      return COVER_WATER;
    }
  }

  // 2. High alpine snowline
  if (absElevM >= snowlineM && slopeDeg < 52) {
    return COVER_SNOW;
  }
  if (absElevM >= treelineM && hasSat && satR > 190 && satG > 190 && satB > 195 && slopeDeg < 45) {
    return COVER_SNOW;
  }

  // 3. Exposed steep cliff rock (> 28°) or barren rock above treeline
  if (slopeDeg > CLIFF_SLOPE_DEG) {
    return COVER_ROCK;
  }
  if (absElevM >= treelineM + 140) {
    return COVER_ROCK;
  }

  // 4. Satellite-assisted landcover below treeline
  if (hasSat) {
    const lum = 0.299 * satR + 0.587 * satG + 0.114 * satB;
    // Inland lakes / rivers (strictly outside 30m road corridor so shadowed road beds never turn blue)
    if (allowWater && satB > satR + 14 && satB > satG + 2 && slopeDeg < 5) {
      return COVER_WATER;
    }
    // Dense dark forest canopy
    if (absElevM < treelineM && satG >= satR - 6 && satG >= satB + 4 && lum < 98) {
      return COVER_FOREST;
    }
    // Arid/desert scrub or golden dry ground
    if (palette.isAridRegion && satR > satG + 8 && lum > 115) {
      return COVER_ARID;
    }
    // Gentle valley farmland patches
    if (absElevM < treelineM - 200 && slopeDeg < 10 && satR > satB + 18 && lum > 105) {
      return COVER_FARMLAND;
    }
  }

  // 5. Biome + procedural fallback below treeline
  const patchNoise = fbm2D(vx * 0.0014, vz * 0.0014, seed + 311, 2);
  if (palette.isAridRegion) {
    if (patchNoise > 0.62 && absElevM < treelineM) return COVER_MEADOW;
    if (patchNoise < 0.26 && absElevM < treelineM) return COVER_FOREST;
    return COVER_ARID;
  }

  if (absElevM < treelineM && (slopeDeg > 14 || patchNoise > 0.54)) {
    return COVER_FOREST;
  }
  if (absElevM < treelineM - 250 && slopeDeg < 9 && patchNoise < 0.34) {
    return COVER_FARMLAND;
  }
  return COVER_MEADOW;
}

interface PaletteColorTable {
  colors: THREE.Color[]; // indexed by COVER_* (0..6)
}

function buildPaletteColorTable(palette: BiomeTerrainPalette): PaletteColorTable {
  return {
    colors: [
      new THREE.Color(palette.forest),
      new THREE.Color(palette.meadow),
      new THREE.Color(palette.farmland),
      new THREE.Color(palette.rock),
      new THREE.Color(palette.snow),
      new THREE.Color(palette.water),
      new THREE.Color(palette.arid),
    ],
  };
}

const _smoothSatColor = new THREE.Color();
const _smoothSlateRockColor = new THREE.Color('#6b7b90');
const _smoothAlpineMistColor = new THREE.Color('#8699ad');
const _smoothDesertMistColor = new THREE.Color('#d2be9e');
const _smoothUrbanConcreteColor = new THREE.Color('#8b8d8e');
const _smoothUrbanPlazaColor = new THREE.Color('#a3a098');
const _smoothUrbanParkColor = new THREE.Color('#538843');
const _smoothUrbanWorkColor = new THREE.Color();
const _farmlandCropPalette: readonly THREE.Color[] = [
  new THREE.Color('#b89c4d'), // harvested golden wheat stubble
  new THREE.Color('#649539'), // young spring winter wheat
  new THREE.Color('#74563a'), // freshly tilled dark loam
  new THREE.Color('#79a145'), // mown clover / lowland pasture
  new THREE.Color('#c3ab54'), // pale barley / warm canola gold
];

/**
 * Computes a continuous, multi-band elevation & slope-blended vertex color (zero hard binary cover seams),
 * eliminating jagged dark-green/orange patchwork triangles on mid-ground and ultra-far mountain meshes.
 */
function computeSmoothTerrainVertexColor(
  outColor: THREE.Color,
  cover: number,
  absElevM: number,
  slopeDeg: number,
  treelineM: number,
  snowlineM: number,
  palette: BiomeTerrainPalette,
  colorTable: PaletteColorTable,
  satR: number,
  satG: number,
  satB: number,
  hasSat: boolean,
  vx: number,
  vz: number,
  seed: number,
  distToRoadM: number,
  ultraFarAtmoT = 0
): void {
  if (cover === COVER_WATER) {
    outColor.copy(colorTable.colors[COVER_WATER]);
    return;
  }

  const cForest = colorTable.colors[COVER_FOREST];
  const cMeadow = colorTable.colors[COVER_MEADOW];
  const cFarmland = colorTable.colors[COVER_FARMLAND];
  const cRock = colorTable.colors[COVER_ROCK];
  const cSnow = colorTable.colors[COVER_SNOW];
  const cArid = colorTable.colors[COVER_ARID];

  const patchNoise = fbm2D(vx * 0.0011, vz * 0.0011, seed + 311, 2);
  const belowTreelineT = 1 - smoothstep01((absElevM - (treelineM - 220)) / 300);

  const cConcreteBase = _smoothUrbanConcreteColor;
  const cPlazaTone = _smoothUrbanPlazaColor;
  if (palette.isCityRegion) {
    // Urban city biome: warm paved concrete/limestone city blocks near the route, green parks in patches
    const cityCorridorT = 1 - smoothstep01((distToRoadM - 220) / 360);
    const parkPatchT = smoothstep01((patchNoise - 0.68) / 0.24) * 0.72;
    const concreteMix = clamp(cityCorridorT * (1 - parkPatchT) * 0.88, 0, 0.90);
    outColor.copy(cMeadow).lerp(cForest, smoothstep01((patchNoise - 0.48) / 0.32) * 0.45);
    if (concreteMix > 0.001) {
      const plazaVar = smoothstep01((fbm2D(vx * 0.0045, vz * 0.0045, seed + 809, 2) - 0.32) / 0.42);
      _smoothUrbanWorkColor.copy(cConcreteBase).lerp(cPlazaTone, plazaVar);
      outColor.lerp(_smoothUrbanWorkColor, concreteMix);
    }
  } else if (palette.isAridRegion) {
    // Smooth arid/scrub/meadow/forest gradient without binary step transitions
    const meadowMix = smoothstep01((patchNoise - 0.35) / 0.42) * (palette.isDesertRegion ? 0.50 : 0.65);
    outColor.copy(cArid).lerp(cMeadow, meadowMix);
    if (!palette.isDesertRegion) {
      const gullyForestMix =
        (1 - smoothstep01((patchNoise - 0.18) / 0.28)) *
        smoothstep01((slopeDeg - 6) / 16) *
        0.55 *
        belowTreelineT;
      if (gullyForestMix > 0.001) {
        outColor.lerp(cForest, gullyForestMix);
      }
    }
  } else {
    // Smooth valley farmland -> meadow -> forested slope gradient
    const valleyFarmT =
      (1 - smoothstep01((absElevM - (treelineM - 320)) / 240)) *
      (1 - smoothstep01((slopeDeg - 5) / 8)) *
      (1 - smoothstep01((patchNoise - 0.24) / 0.28)) *
      0.72;
    outColor.copy(cMeadow);
    if (valleyFarmT > 0.001) {
      outColor.lerp(cFarmland, valleyFarmT);
    }

    const slopeForestT = smoothstep01((slopeDeg - 7) / 14);
    const noiseForestT = smoothstep01((patchNoise - 0.34) / 0.34);
    const forestT = clamp(Math.max(slopeForestT * 0.78, noiseForestT * 0.82) * belowTreelineT, 0, 0.88);
    if (forestT > 0.001) {
      outColor.lerp(cForest, forestT);
    }
  }

  // Smooth cliff & alpine rock strata ramp across slope (12°..28° in desert sandstone, 18°..34° elsewhere)
  const slopeRockT = smoothstep01((slopeDeg - (palette.isDesertRegion ? 12 : 18)) / 16);
  const alpineRockT = smoothstep01((absElevM - (treelineM - 140)) / 300);
  const rockT = Math.max(slopeRockT, alpineRockT);
  if (rockT > 0.001) {
    outColor.lerp(cRock, rockT);
    if (!palette.isAridRegion && absElevM >= treelineM - 280) {
      const slateMix = clamp(rockT * 0.52 + alpineRockT * 0.22, 0, 0.64);
      outColor.lerp(_smoothSlateRockColor, slateMix);
    }
  }

  // Smooth alpine snowline transition
  const snowElevT = smoothstep01((absElevM - (snowlineM - 180)) / 300);
  const snowSlopeHold = 1 - smoothstep01((slopeDeg - 40) / 16);
  let snowT = clamp(snowElevT * snowSlopeHold, 0, 1);
  if (
    hasSat &&
    absElevM >= treelineM - 80 &&
    satR > 182 &&
    satG > 182 &&
    satB > 186 &&
    slopeDeg < 46
  ) {
    snowT = Math.max(snowT, smoothstep01((satR - 175) / 45) * 0.85);
  }
  if (snowT > 0.001) {
    outColor.lerp(cSnow, snowT);
  }

  // Harmonize with low-zoom satellite sample when available
  if (hasSat && snowT < 0.75 && distToRoadM > ROAD_NO_WATER_RADIUS_M) {
    _smoothSatColor.setRGB(satR / 255, satG / 255, satB / 255, THREE.SRGBColorSpace);
    const satBlend = SAT_TINT_BLEND * (1 - snowT) * (1 - ultraFarAtmoT * 0.5);
    outColor.lerp(_smoothSatColor, satBlend);
  }

  // Subtle static rim tint on outer Tier 3 rim (warm desert dust vs alpine slate mist)
  if (ultraFarAtmoT > 0.001) {
    const atmoMix = clamp(ultraFarAtmoT * 0.08 * (1 - snowT * 0.7), 0, 0.09);
    outColor.lerp(palette.isDesertRegion ? _smoothDesertMistColor : _smoothAlpineMistColor, atmoMix);
  }
}

interface BiomeStylizationRgb {
  // All values stored in sRGB [0..1] for direct canvas pixel blending without double-linearization
  midR: number;
  midG: number;
  midB: number;
  vergeGrassR: number;
  vergeGrassG: number;
  vergeGrassB: number;
  vergeGravelR: number;
  vergeGravelG: number;
  vergeGravelB: number;
  rockR: number;
  rockG: number;
  rockB: number;
  coverSrgb: Float32Array; // length 7 * 3
}

function extractBiomeStylizationRgb(
  palette: BiomeTerrainPalette,
  colorTable: PaletteColorTable
): BiomeStylizationRgb {
  const coverSrgb = new Float32Array(COVER_KINDS.length * 3);
  const rgb = { r: 0, g: 0, b: 0 };
  for (let i = 0; i < COVER_KINDS.length; i++) {
    colorTable.colors[i].getRGB(rgb, THREE.SRGBColorSpace);
    coverSrgb[i * 3] = rgb.r;
    coverSrgb[i * 3 + 1] = rgb.g;
    coverSrgb[i * 3 + 2] = rgb.b;
  }

  const mR = coverSrgb[COVER_MEADOW * 3];
  const mG = coverSrgb[COVER_MEADOW * 3 + 1];
  const mB = coverSrgb[COVER_MEADOW * 3 + 2];
  const farmR = coverSrgb[COVER_FARMLAND * 3];
  const farmG = coverSrgb[COVER_FARMLAND * 3 + 1];
  const farmB = coverSrgb[COVER_FARMLAND * 3 + 2];
  const aridR = coverSrgb[COVER_ARID * 3];
  const aridG = coverSrgb[COVER_ARID * 3 + 1];
  const aridB = coverSrgb[COVER_ARID * 3 + 2];
  const rockR = coverSrgb[COVER_ROCK * 3];
  const rockG = coverSrgb[COVER_ROCK * 3 + 1];
  const rockB = coverSrgb[COVER_ROCK * 3 + 2];

  const midR = palette.isAridRegion ? aridR * 0.6 + mR * 0.4 : mR * 0.65 + farmR * 0.35;
  const midG = palette.isAridRegion ? aridG * 0.6 + mG * 0.4 : mG * 0.65 + farmG * 0.35;
  const midB = palette.isAridRegion ? aridB * 0.6 + mB * 0.4 : mB * 0.65 + farmB * 0.35;

  const vergeGrassR = palette.isAridRegion ? aridR * 0.55 + mR * 0.45 : mR;
  const vergeGrassG = palette.isAridRegion ? aridG * 0.55 + mG * 0.45 : mG;
  const vergeGrassB = palette.isAridRegion ? aridB * 0.55 + mB * 0.45 : mB;

  const vergeGravelR = clamp(vergeGrassR * 0.52 + rockR * 0.48 + 0.05, 0, 1);
  const vergeGravelG = clamp(vergeGrassG * 0.52 + rockG * 0.48 + 0.04, 0, 1);
  const vergeGravelB = clamp(vergeGrassB * 0.52 + rockB * 0.48 + 0.03, 0, 1);

  return {
    midR,
    midG,
    midB,
    vergeGrassR,
    vergeGrassG,
    vergeGrassB,
    vergeGravelR,
    vergeGravelG,
    vergeGravelB,
    rockR,
    rockG,
    rockB,
    coverSrgb,
  };
}

function applyTerrainTextureFiltering(
  tex: THREE.CanvasTexture,
  maxAnisotropy: number
): void {
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
}

export interface IdleDeadlineLike {
  didTimeout: boolean;
  timeRemaining(): number;
}

export interface BakeSliceBudget {
  startMs: number;
  deadlineMs: number;
  budgetMs: number;
}

export const BAKE_SLICE_MAX_MS = 4.0;
export const BAKE_DEADLINE_SAFETY_MARGIN_MS = 2.0;
export const BAKE_MIN_USEFUL_IDLE_MS = 3.0;
export const BAKE_HIGH_LOAD_FRAME_THRESHOLD_MS = 16.0;

const BAKE_ACTIVE_RENDER_WINDOW_MS = 120;
const BAKE_MAX_FILTERED_TILES_PER_SLICE = 2;
const BAKE_MAX_PREVIEWS_PER_SLICE = 12;
const BAKE_MAX_STRADDLERS_PER_SLICE = 2;
const FAR_COVER_SAMPLE_DIM = 64;

function getNowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Computes a hard-capped per-slice bake budget in milliseconds (<= 4 ms), reserving at least 2 ms
 * of IdleDeadline headroom during active rendering and returning 0 when too little idle time remains.
 */
export function computeBakeSliceBudgetMs(
  idleTimeRemainingMs: number | null,
  didTimeout = false
): number {
  if (idleTimeRemainingMs === null || !Number.isFinite(idleTimeRemainingMs)) {
    return BAKE_SLICE_MAX_MS;
  }
  if (!didTimeout && idleTimeRemainingMs < BAKE_MIN_USEFUL_IDLE_MS) {
    return 0;
  }
  if (didTimeout) {
    const fromRemaining = idleTimeRemainingMs - BAKE_DEADLINE_SAFETY_MARGIN_MS;
    return Math.min(BAKE_SLICE_MAX_MS, Math.max(2.5, fromRemaining));
  }
  return Math.max(
    0,
    Math.min(BAKE_SLICE_MAX_MS, idleTimeRemainingMs - BAKE_DEADLINE_SAFETY_MARGIN_MS)
  );
}

export function isBakeSliceExhausted(slice: BakeSliceBudget, nowMs = getNowMs()): boolean {
  return nowMs >= slice.deadlineMs;
}

interface IdleSliceWaitResult {
  cancelled: boolean;
  timeRemainingMs: number | null;
  didTimeout: boolean;
}

interface CancellableWaitHandle {
  promise: Promise<IdleSliceWaitResult>;
  cancel: () => void;
}

function scheduleIdleOrAnimationFrame(timeoutMs?: number): CancellableWaitHandle {
  let settled = false;
  let cancelNative: (() => void) | null = null;
  let resolveFn!: (res: IdleSliceWaitResult) => void;

  const promise = new Promise<IdleSliceWaitResult>((resolve) => {
    resolveFn = resolve;
    if (typeof window !== 'undefined') {
      const win = window as unknown as {
        requestIdleCallback?: (
          cb: (deadline: IdleDeadlineLike) => void,
          opts?: { timeout: number }
        ) => number;
        cancelIdleCallback?: (handle: number) => void;
      };
      if (typeof win.requestIdleCallback === 'function') {
        const idleCallback = (deadline: IdleDeadlineLike) => {
          if (settled) return;
          settled = true;
          cancelNative = null;
          const remaining =
            deadline && typeof deadline.timeRemaining === 'function'
              ? deadline.timeRemaining()
              : null;
          resolve({
            cancelled: false,
            timeRemainingMs: remaining,
            didTimeout: Boolean(deadline?.didTimeout),
          });
        };
        const handle =
          typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
            ? win.requestIdleCallback(idleCallback, { timeout: timeoutMs })
            : win.requestIdleCallback(idleCallback);
        cancelNative = () => {
          if (typeof win.cancelIdleCallback === 'function') {
            win.cancelIdleCallback(handle);
          }
        };
        return;
      }
      if (typeof window.requestAnimationFrame === 'function') {
        const handle = window.requestAnimationFrame(() => {
          if (settled) return;
          settled = true;
          cancelNative = null;
          resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
        });
        cancelNative = () => {
          if (typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(handle);
          }
        };
        return;
      }
      if (typeof window.setTimeout === 'function') {
        const handle = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cancelNative = null;
          resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
        }, 16);
        cancelNative = () => {
          window.clearTimeout(handle);
        };
        return;
      }
    }
    settled = true;
    resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
  });

  return {
    promise,
    cancel: () => {
      if (settled) return;
      settled = true;
      const fn = cancelNative;
      cancelNative = null;
      fn?.();
      resolveFn({ cancelled: true, timeRemainingMs: 0, didTimeout: false });
    },
  };
}

function scheduleNextFrameDelay(): CancellableWaitHandle {
  let settled = false;
  let cancelNative: (() => void) | null = null;
  let resolveFn!: (res: IdleSliceWaitResult) => void;

  const promise = new Promise<IdleSliceWaitResult>((resolve) => {
    resolveFn = resolve;
    if (typeof window !== 'undefined') {
      if (typeof window.requestAnimationFrame === 'function') {
        const handle = window.requestAnimationFrame(() => {
          if (settled) return;
          settled = true;
          cancelNative = null;
          resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
        });
        cancelNative = () => {
          if (typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(handle);
          }
        };
        return;
      }
      if (typeof window.setTimeout === 'function') {
        const handle = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cancelNative = null;
          resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
        }, 16);
        cancelNative = () => {
          window.clearTimeout(handle);
        };
        return;
      }
    }
    settled = true;
    resolve({ cancelled: false, timeRemainingMs: null, didTimeout: false });
  });

  return {
    promise,
    cancel: () => {
      if (settled) return;
      settled = true;
      const fn = cancelNative;
      cancelNative = null;
      fn?.();
      resolveFn({ cancelled: true, timeRemainingMs: 0, didTimeout: false });
    },
  };
}

function sampleGridBilinear(
  grid: Float32Array,
  cols: number,
  rows: number,
  uFrac: number,
  vFrac: number
): number {
  const gx = clamp(uFrac * (cols - 1), 0, cols - 1.0001);
  const gz = clamp(vFrac * (rows - 1), 0, rows - 1.0001);
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gz);
  const c1 = Math.min(cols - 1, c0 + 1);
  const r1 = Math.min(rows - 1, r0 + 1);
  const fx = gx - c0;
  const fz = gz - r0;
  const v00 = grid[r0 * cols + c0];
  const v10 = grid[r0 * cols + c1];
  const v01 = grid[r1 * cols + c0];
  const v11 = grid[r1 * cols + c1];
  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fz;
}

type SatelliteBakeState = 'idle' | 'overview' | 'baking' | 'ready' | 'failed';

interface NearChunkRuntime {
  cx: number;
  cz: number;
  originX: number;
  originZ: number;
  centerX: number;
  centerZ: number;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  satTexture: THREE.CanvasTexture | null;
  satState: SatelliteBakeState;
  lastUsedTick: number;
  hasRoadNearby: boolean;
  maxRoadDistM: number;
  /** Final carved scene Y heights (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  heightsY: Float32Array;
  /** Uncarved datum-aligned DEM scene Y heights before road-bed carving (for true cliff detection) */
  rawHeightsY: Float32Array;
  /** Surface slope in degrees (NEAR_GRID_DIM * NEAR_GRID_DIM) for cliff rock blending */
  slopesDeg: Float32Array;
  /** Cover IDs (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  covers: Uint8Array;
  /** Optional DEM-stage low-zoom satellite RGB samples (NEAR_GRID_DIM * NEAR_GRID_DIM * 3) */
  rgb: Uint8Array | null;
  /** Original pre-OSM vertex colors so urban concrete/park updates are idempotent */
  baseColors: Float32Array;
  /** Parent vertex index pairs `[pA0, pB0, ...]` for conforming refined vertices (`>= NEAR_GRID_DIM * NEAR_GRID_DIM`) */
  refinedParents?: Uint32Array;
}

interface FarChunkRuntime {
  cx: number;
  cz: number;
  originX: number;
  originZ: number;
  centerX: number;
  centerZ: number;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  satTexture: THREE.CanvasTexture | null;
  satCanvas: HTMLCanvasElement | null;
  satPixels: Uint8ClampedArray | null;
  satPixelsDim: number;
  satState: SatelliteBakeState;
  lastUsedTick: number;
  heightsY: Float32Array;
  slopesDeg: Float32Array;
  covers: Uint8Array;
}

interface UltraFarVistaRuntime {
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  minY: number;
  maxY: number;
  tilesLoaded: number;
}

function buildGridIndices(cols: number, rows: number): Uint32Array {
  const quads = (cols - 1) * (rows - 1);
  const indices = new Uint32Array(quads * 6);
  let out = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v00 = r * cols + c;
      const v10 = v00 + 1;
      const v01 = v00 + cols;
      const v11 = v01 + 1;

      // Checkerboard alternating diagonals for crisp, organic low-poly mountain facets
      if (((r + c) & 1) === 0) {
        indices[out++] = v00;
        indices[out++] = v01;
        indices[out++] = v11;
        indices[out++] = v00;
        indices[out++] = v11;
        indices[out++] = v10;
      } else {
        indices[out++] = v00;
        indices[out++] = v01;
        indices[out++] = v10;
        indices[out++] = v10;
        indices[out++] = v01;
        indices[out++] = v11;
      }
    }
  }
  return indices;
}

/**
 * Exact barycentric height interpolation matching the checkerboard alternating
 * diagonals generated by `buildGridIndices`.
 */
export function sampleCheckerboardQuadHeight(
  h00: number,
  h10: number,
  h01: number,
  h11: number,
  fx: number,
  fz: number,
  r0: number,
  c0: number
): number {
  if (((r0 + c0) & 1) === 0) {
    // Diagonal v00 (0,0) -> v11 (1,1): triangles (v00, v01, v11) for fz >= fx and (v00, v11, v10) for fx > fz
    return fz >= fx
      ? h00 + (h01 - h00) * fz + (h11 - h01) * fx
      : h00 + (h10 - h00) * fx + (h11 - h10) * fz;
  }
  // Diagonal v01 (0,1) -> v10 (1,0): triangles (v00, v01, v10) for fx + fz <= 1 and (v10, v01, v11) for fx + fz > 1
  return fx + fz <= 1
    ? h00 + (h10 - h00) * fx + (h01 - h00) * fz
    : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
}

/**
 * Computes scale-normalized multi-step Laplacian landform curvature (`[-1..1]`:
 * positive on convex ridges/spurs, negative in concave gullies/cliff-foot chutes)
 * and 12-tap horizon enclosure valley AO (`[0.70..1.04]`).
 */
export function computeGridVertexTopoRelief(
  heightsY: Float32Array,
  dim: number,
  r: number,
  c: number,
  stepM: number,
  out: { curvature: number; topoAo: number }
): void {
  const maxIdx = dim - 1;
  const hC = heightsY[r * dim + c];

  const cL1 = c > 0 ? c - 1 : 0;
  const cR1 = c < maxIdx ? c + 1 : maxIdx;
  const rU1 = r > 0 ? r - 1 : 0;
  const rD1 = r < maxIdx ? r + 1 : maxIdx;

  const cL2 = c > 1 ? c - 2 : 0;
  const cR2 = c < maxIdx - 1 ? c + 2 : maxIdx;
  const rU2 = r > 1 ? r - 2 : 0;
  const rD2 = r < maxIdx - 1 ? r + 2 : maxIdx;

  const hL = heightsY[r * dim + cL1];
  const hR = heightsY[r * dim + cR1];
  const hU = heightsY[rU1 * dim + c];
  const hD = heightsY[rD1 * dim + c];

  const hUL = heightsY[rU1 * dim + cL1];
  const hUR = heightsY[rU1 * dim + cR1];
  const hDL = heightsY[rD1 * dim + cL1];
  const hDR = heightsY[rD1 * dim + cR1];

  const hL2 = heightsY[r * dim + cL2];
  const hR2 = heightsY[r * dim + cR2];
  const hU2 = heightsY[rU2 * dim + c];
  const hD2 = heightsY[rD2 * dim + c];

  const safeStep = Math.max(1e-3, stepM);
  const lap1 = (hC - 0.25 * (hL + hR + hU + hD)) / safeStep;
  const lap2 = (hC - 0.25 * (hL2 + hR2 + hU2 + hD2)) / (safeStep * 2.0);
  const curvature = clamp(lap1 * 2.4 + lap2 * 1.6, -1.0, 1.0);

  const invStep1 = 1.0 / safeStep;
  const invDiag1 = 1.0 / (safeStep * 1.41421356237);
  const invStep2 = 1.0 / (safeStep * 2.0);

  let sumTan = 0;
  if (hL > hC) sumTan += (hL - hC) * invStep1;
  if (hR > hC) sumTan += (hR - hC) * invStep1;
  if (hU > hC) sumTan += (hU - hC) * invStep1;
  if (hD > hC) sumTan += (hD - hC) * invStep1;
  if (hUL > hC) sumTan += (hUL - hC) * invDiag1;
  if (hUR > hC) sumTan += (hUR - hC) * invDiag1;
  if (hDL > hC) sumTan += (hDL - hC) * invDiag1;
  if (hDR > hC) sumTan += (hDR - hC) * invDiag1;
  if (hL2 > hC) sumTan += (hL2 - hC) * invStep2;
  if (hR2 > hC) sumTan += (hR2 - hC) * invStep2;
  if (hU2 > hC) sumTan += (hU2 - hC) * invStep2;
  if (hD2 > hC) sumTan += (hD2 - hC) * invStep2;

  const meanEnclosure = sumTan / 12.0;
  const ridgeLift = (curvature > 0 ? curvature : 0) * 0.035;
  const topoAo = clamp(1.0 + ridgeLift - meanEnclosure * 0.42, 0.70, 1.04);

  out.curvature = curvature;
  out.topoAo = topoAo;
}

const visualGroundFrameScratch = createRoadFrame3D();
const visualGroundSbScratch = createSwitchbackSideSample3D();
const visualGroundProbeFrameScratch = createRoadFrame3D();
const visualGroundProbeSbScratch = createSwitchbackSideSample3D();

function hasActiveCliffDropWallOnSide(
  spline: CourseSpline3D,
  terrain: Terrain3D,
  distAlongCourseM: number,
  side: -1 | 1
): boolean {
  const hasJunctions = spline.roadJunctions.length > 0;
  // Check station and +-9m along course to match roadMeshBuilder padCliffSide (+-10m padding)
  for (let k = 0; k < 3; k++) {
    const probeDist = k === 0 ? distAlongCourseM : k === 1 ? distAlongCourseM - 9.0 : distAlongCourseM + 9.0;
    if (
      spline.isFullySnappedSecondaryAtDistance(probeDist) ||
      spline.isNearCrossingAtDistance(probeDist, 12.0)
    ) {
      continue;
    }
    spline.sampleRoadFrame(probeDist, 0, visualGroundProbeFrameScratch);
    const px = visualGroundProbeFrameScratch.position.x;
    const roadY = visualGroundProbeFrameScratch.position.y;
    const pz = visualGroundProbeFrameScratch.position.z;
    if (hasJunctions && spline.isPointInJunctionFootprint(px, pz, -1.0)) {
      continue;
    }
    spline.sampleSwitchbackSideAtDistance(probeDist, side, visualGroundProbeSbScratch);
    if (visualGroundProbeSbScratch.hasUpperRoad) continue;
    const rx = visualGroundProbeFrameScratch.right.x;
    const rz = visualGroundProbeFrameScratch.right.z;
    const uncarvedNearY = terrain.sampleUncarvedTerrainHeight(px + rx * (side * 5.0), pz + rz * (side * 5.0));
    const uncarvedFarY = terrain.sampleUncarvedTerrainHeight(px + rx * (side * 14.0), pz + rz * (side * 14.0));
    if (isSteepCliffDrop(roadY, uncarvedNearY, uncarvedFarY)) {
      return true;
    }
  }
  return false;
}

/**
 * Unified visible ground-height query combining road tarmac (`<=3.75m`), attached road verge apron
 * (`3.75m..16m`, respecting dynamic switchback clipping), and carved terrain height beyond the apron
 * so clutter and scenery sit flush everywhere without floating on clipped switchback shelves.
 */
export function sampleVisualGroundHeight(
  x: number,
  z: number,
  spline: CourseSpline3D | null,
  terrain: Terrain3D,
  roadHit?: NearestRoadQueryResult | null,
  outScratchHit?: NearestRoadQueryResult
): number {
  const terrainY = terrain.sampleTerrainHeight(x, z);
  const hit =
    roadHit !== undefined
      ? roadHit
      : spline
      ? spline.queryNearestRoad(x, z, outScratchHit)
      : null;
  if (hit && hit.distToCenterM <= VERGE_OUTER_HALF_WIDTH_METERS) {
    if (hit.distToCenterM <= ROAD_HALF_WIDTH_METERS) {
      return Math.max(terrainY, hit.roadY + ROAD_SURFACE_ELEV_M);
    }
    if (spline) {
      spline.sampleRoadFrame(hit.distAlongCourseM, 0, visualGroundFrameScratch);
      const lat =
        (x - visualGroundFrameScratch.position.x) * visualGroundFrameScratch.right.x +
        (z - visualGroundFrameScratch.position.z) * visualGroundFrameScratch.right.z;
      const side: -1 | 1 = lat < 0 ? -1 : 1;
      spline.sampleSwitchbackSideAtDistance(hit.distAlongCourseM, side, visualGroundSbScratch);
      if (
        visualGroundSbScratch.hasRetainingWall ||
        hasActiveCliffDropWallOnSide(spline, terrain, hit.distAlongCourseM, side)
      ) {
        if (hit.distToCenterM > ROAD_HALF_WIDTH_METERS + RETAINING_WALL_CLIPPED_VERGE_REACH_M) {
          const uncarvedY = terrain.sampleUncarvedTerrainHeight(x, z);
          return Number.isFinite(uncarvedY) ? Math.min(terrainY, uncarvedY) : terrainY;
        }
      } else if (visualGroundSbScratch.clearanceM < 38.0) {
        const clippedOuter =
          ROAD_HALF_WIDTH_METERS + Math.max(0.0, visualGroundSbScratch.clearanceM - 1.2);
        if (hit.distToCenterM > clippedOuter) {
          return terrainY;
        }
      }
    }
    const nominalVergeY = sampleRoadVergeApronY(hit.distToCenterM, hit.roadY);
    // Beyond the gravel shoulder (>5.1m), non-wall embankments drape smoothly down onto genuine
    // downhill hillsides (checked against uncarved DEM so flat roads stay flush over the carved road trench)
    if (hit.distToCenterM > 5.1) {
      const uncarvedY = terrain.sampleUncarvedTerrainHeight(x, z);
      if (Number.isFinite(uncarvedY) && uncarvedY < nominalVergeY - 0.35) {
        const drapeT = clamp((hit.distToCenterM - 5.1) / (VERGE_OUTER_HALF_WIDTH_METERS - 5.1), 0, 1);
        const targetSlopeY = Math.min(uncarvedY, terrainY);
        const drapedY = nominalVergeY + (targetSlopeY - nominalVergeY) * drapeT;
        return Math.max(terrainY, drapedY);
      }
    }
    return Math.max(terrainY, nominalVergeY);
  }
  return terrainY;
}

/**
 * Three-tier chunked real-world / synthetic low-poly 3D terrain system:
 * - Tier 1: 480m x 480m corridor chunks at 20m spacing with widened triangle-safe road-bed carving
 * - Tier 2: Chunked 6km x 6km far vista tiles (pruned within 14km of spline, 250m spacing) + sea-level water
 * - Tier 3: 42km-padded ultra-far mountain ring (~700m spacing, Z9/Z8 elevation-only, pure vertex colors)
 * - Camera-streamed 512x512 Z=12 Tier 2 + 48-slot LRU 512x512 Z=14 Tier 1 satellite overlay
 */
export class Terrain3D {
  public readonly root: THREE.Group;

  private waterMaterial: THREE.MeshLambertMaterial | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private seaLevelSceneY: number | null = null;
  private coastalWaterDetected = false;

  private nearChunksList: NearChunkRuntime[] = [];
  private nearChunkMap = new Map<number, NearChunkRuntime>();
  private farChunksList: FarChunkRuntime[] = [];
  private farChunkMap = new Map<number, FarChunkRuntime>();
  private ultraFarVista: UltraFarVistaRuntime | null = null;
  private geometries: THREE.BufferGeometry[] = [];

  private maxAnisotropy = 4;
  private terrainColorMode: TerrainColorMode3D = 'satellite';
  private satelliteOverlayEnabled = true;
  private readonly terrainColorModeUniform = { value: 1 };
  private hazeUniforms: AtmosphericHazeUniforms3D | null = null;
  private disposed = false;

  // Camera-streamed stylized satellite baker state
  private bakeSessionToken = 0;
  private activeSpline: CourseSpline3D | null = null;
  private activeFarGrid: DemFarGridSample | null = null;
  private activeStylization: BiomeStylizationRgb | null = null;
  private activeSeed = 0;
  private visTick = 0;
  private nextAllowedBakeTick = 0;
  private satPipelineRunning = false;
  private activePipelineToken: number | null = null;
  private activeBakeWaitCancel: (() => void) | null = null;
  private lastFrameDurationMs = 0;
  private lastFrameDurationTick = -1;
  private lastVisUpdateMs = 0;
  private farCoverScratchCanvas: HTMLCanvasElement | null = null;
  private farCoverScratchCtx: CanvasRenderingContext2D | null = null;
  private nearBakeSummaryLogged = false;
  private satTilePool: TileImageFetchPool = sharedEsriSatelliteTilePool;
  private lastCameraX = 0;
  private lastCameraZ = 0;
  private lastCameraFwdX = 0;
  private lastCameraFwdZ = 0;
  private lastHasCameraFwd = false;
  private getCameraPos: (() => THREE.Vector3 | null) | null = null;
  private onTextureUpdated: (() => void) | null = null;
  private onOverviewPixelsReady: (() => void) | null = null;

  // Pre-baked repeatable 256x256 procedural micro-detail textures for Tier 1 close-up terrain
  private groundDetailTex: THREE.DataTexture;
  private aridGroundDetailTex: THREE.DataTexture;
  private rockBankDetailTex: THREE.DataTexture;
  private normalMapPairs = new Map<TerrainNormalBiomeFamily, TerrainNormalMapPair>();
  private activeNormalFamily: TerrainNormalBiomeFamily = 'temperate';
  private activeRockUniforms: RockShaderUniforms = buildRockShaderUniforms('alpine', '#5a9447');
  private activeIsAridGround = false;
  private readonly detailCamPosUniform = { value: new THREE.Vector3() };
  private readonly nearDetailEnabledUniform = { value: 1.0 };
  private graphicsPreset: GraphicsPresetTier = 'high';

  // Pre-allocated scratch buffers for zero-GC nearest-road, lowest-leg & satellite RGB queries
  private readonly scratchRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly scratchLowRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly scratchRgb255: [number, number, number] = [0, 0, 0];

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'terrain-3d-root';
    this.root.matrixAutoUpdate = false;
    this.root.updateMatrix();
    this.groundDetailTex = buildGroundDetailTexture();
    this.aridGroundDetailTex = buildAridGroundDetailTexture();
    this.rockBankDetailTex = buildRockBankDetailTexture();
  }

  public getTier1DetailTextures(): {
    groundDetailTex: THREE.DataTexture;
    aridGroundDetailTex: THREE.DataTexture;
    rockBankDetailTex: THREE.DataTexture;
  } {
    return {
      groundDetailTex: this.groundDetailTex,
      aridGroundDetailTex: this.aridGroundDetailTex,
      rockBankDetailTex: this.rockBankDetailTex,
    };
  }

  private getOrCreateNormalMapPair(family: TerrainNormalBiomeFamily): TerrainNormalMapPair {
    let pair = this.normalMapPairs.get(family);
    if (!pair) {
      pair = buildTerrainNormalMapPair(family);
      this.normalMapPairs.set(family, pair);
    }
    return pair;
  }

  public getActiveNormalMapPair(): TerrainNormalMapPair {
    return this.getOrCreateNormalMapPair(this.activeNormalFamily);
  }

  /**
   * Paints paved concrete/stone ground cover across built-up town/city cells, vibrant meadow green
   * inside mapped urban parks, and rectangular cropped parcels + plowed row attributes across
   * detected agricultural farmland. Idempotent: always blends from each chunk's immutable `baseColors`.
   */
  public applyUrbanGroundCover(osmData: {
    isParkAt(x: number, z: number): boolean;
    sampleUrbanIntensityAtXZ(x: number, z: number): number;
    isFarmlandAt?(x: number, z: number): boolean;
  }): void {
    if (this.disposed || this.nearChunksList.length === 0) return;
    const dim = NEAR_GRID_DIM;
    const seed = this.activeSeed;
    const hasFarmlandFn = typeof osmData.isFarmlandAt === 'function';

    for (let ci = 0; ci < this.nearChunksList.length; ci++) {
      const chunk = this.nearChunksList[ci];
      if (!chunk.hasRoadNearby) continue;
      const colorAttr = chunk.mesh.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (!colorAttr) continue;
      const farmlandAttr = chunk.mesh.geometry.getAttribute('aFarmland') as THREE.BufferAttribute | undefined;
      const farmlandArr = farmlandAttr ? (farmlandAttr.array as Float32Array) : null;
      const outArr = colorAttr.array as Float32Array;
      const base = chunk.baseColors;
      let dirty = false;
      let farmDirty = false;

      for (let r = 0; r < dim; r++) {
        const vz = chunk.originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = chunk.originX + c * NEAR_VERTEX_STEP_M;
          const idx = r * dim + c;
          const pIdx = idx * 3;
          let cr = base[pIdx];
          let cg = base[pIdx + 1];
          let cb = base[pIdx + 2];
          let farmWeight = 0.0;

          if (chunk.covers[idx] !== COVER_WATER && chunk.slopesDeg[idx] < 18) {
            if (osmData.isParkAt(vx, vz)) {
              const parkTone = 0.92 + hash2D(Math.round(vx * 0.05), Math.round(vz * 0.05), seed + 911) * 0.16;
              cr = _smoothUrbanParkColor.r * parkTone;
              cg = _smoothUrbanParkColor.g * parkTone;
              cb = _smoothUrbanParkColor.b * parkTone;
              dirty = true;
            } else {
              const u = osmData.sampleUrbanIntensityAtXZ(vx, vz);
              if (u > 0.34) {
                const mix = clamp(((u - 0.34) / 0.42) * 0.88, 0, 0.90);
                const plazaTone =
                  hash2D(Math.round(vx / 40), Math.round(vz / 40), seed + 947);
                _smoothUrbanWorkColor
                  .copy(_smoothUrbanConcreteColor)
                  .lerp(_smoothUrbanPlazaColor, plazaTone);
                const grit = 0.94 + hash2D(Math.round(vx * 0.05), Math.round(vz * 0.05), seed + 971) * 0.12;
                cr = cr * (1 - mix) + _smoothUrbanWorkColor.r * grit * mix;
                cg = cg * (1 - mix) + _smoothUrbanWorkColor.g * grit * mix;
                cb = cb * (1 - mix) + _smoothUrbanWorkColor.b * grit * mix;
                dirty = true;
              } else if (hasFarmlandFn && chunk.slopesDeg[idx] < 14 && osmData.isFarmlandAt!(vx, vz)) {
                // Distinct rectangular European agricultural parcels (~135m x 135m blocks)
                // with oriented crop tones and subtle furrow modulation
                const px = Math.floor(vx / 135);
                const pz = Math.floor(vz / 135);
                const parcelRoll = hash2D(px, pz, seed + 1231);
                const cropIdx = Math.min(
                  _farmlandCropPalette.length - 1,
                  Math.floor(parcelRoll * _farmlandCropPalette.length)
                );
                const cropCol = _farmlandCropPalette[cropIdx];
                const orientIdx = Math.floor(hash2D(px, pz, seed + 1297) * 4);
                const ang =
                  orientIdx === 0 ? 0.0 : orientIdx === 1 ? Math.PI * 0.5 : orientIdx === 2 ? 0.52 : -0.48;
                const rowWave = Math.sin((vx * Math.cos(ang) + vz * Math.sin(ang)) * 0.24);
                const rowShade = 0.95 + rowWave * 0.06;
                const cropTone = 0.94 + hash2D(px + 11, pz - 7, seed + 1327) * 0.14;
                const farmMix = 0.84;
                cr = cr * (1 - farmMix) + cropCol.r * cropTone * rowShade * farmMix;
                cg = cg * (1 - farmMix) + cropCol.g * cropTone * rowShade * farmMix;
                cb = cb * (1 - farmMix) + cropCol.b * cropTone * rowShade * farmMix;
                farmWeight = 1.0;
                dirty = true;
              }
            }
          }

          if (farmlandArr && Math.abs(farmlandArr[idx] - farmWeight) > 1e-4) {
            farmlandArr[idx] = farmWeight;
            farmDirty = true;
          }

          if (
            Math.abs(outArr[pIdx] - cr) > 1e-4 ||
            Math.abs(outArr[pIdx + 1] - cg) > 1e-4 ||
            Math.abs(outArr[pIdx + 2] - cb) > 1e-4
          ) {
            outArr[pIdx] = clamp(cr, 0, 1);
            outArr[pIdx + 1] = clamp(cg, 0, 1);
            outArr[pIdx + 2] = clamp(cb, 0, 1);
            dirty = true;
          }
        }
      }
      if (chunk.refinedParents && (dirty || farmDirty)) {
        const baseVertCount = dim * dim;
        const parents = chunk.refinedParents;
        const refCount = parents.length >>> 1;
        for (let k = 0; k < refCount; k++) {
          const vi = baseVertCount + k;
          const pA = parents[k * 2];
          const pB = parents[k * 2 + 1];
          if (dirty) {
            const dst = vi * 3;
            const aOff = pA * 3;
            const bOff = pB * 3;
            outArr[dst] = 0.5 * (outArr[aOff] + outArr[bOff]);
            outArr[dst + 1] = 0.5 * (outArr[aOff + 1] + outArr[bOff + 1]);
            outArr[dst + 2] = 0.5 * (outArr[aOff + 2] + outArr[bOff + 2]);
          }
          if (farmDirty && farmlandArr) {
            farmlandArr[vi] = 0.5 * (farmlandArr[pA] + farmlandArr[pB]);
          }
        }
      }
      if (dirty) {
        colorAttr.needsUpdate = true;
      }
      if (farmDirty && farmlandAttr) {
        farmlandAttr.needsUpdate = true;
      }
    }
  }

  public async buildForCourse(
    spline: CourseSpline3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    isCancelled?: () => boolean,
    options?: Terrain3DBuildOptions
  ): Promise<boolean> {
    if (this.disposed) return false;
    if (options?.terrainColorMode) {
      this.terrainColorMode = options.terrainColorMode;
      this.satelliteOverlayEnabled = options.terrainColorMode !== 'vertex';
    } else if (typeof options?.satelliteOverlayEnabled === 'boolean') {
      this.satelliteOverlayEnabled = options.satelliteOverlayEnabled;
      this.terrainColorMode = options.satelliteOverlayEnabled
        ? this.terrainColorMode === 'vertex'
          ? 'satellite'
          : this.terrainColorMode
        : 'vertex';
    }
    this.terrainColorModeUniform.value =
      this.terrainColorMode === 'blended' ? 0 : this.terrainColorMode === 'satellite' ? 1 : 2;
    if (typeof options?.maxAnisotropy === 'number' && Number.isFinite(options.maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, options.maxAnisotropy);
    }
    this.getCameraPos = options?.getCameraPos ?? null;
    this.onTextureUpdated = options?.onTextureUpdated ?? null;
    this.onOverviewPixelsReady = options?.onOverviewPixelsReady ?? null;
    this.hazeUniforms = options?.hazeUniforms ?? null;
    const initCam = options?.getCameraPos?.() ?? options?.initialCameraPos ?? null;
    if (initCam) {
      this.lastCameraX = initCam.x;
      this.lastCameraZ = initCam.z;
      this.detailCamPosUniform.value.copy(initCam);
    } else {
      this.lastCameraX = 0;
      this.lastCameraZ = 0;
      this.detailCamPosUniform.value.set(0, 0, 0);
    }

    const biomeId = resolveBiomeId(
      biome ?? course.theme,
      spline.meanLat,
      spline.originLon,
      spline.baseElevationM
    );
    const palette = BIOME_TERRAIN_PALETTES[biomeId];
    const seed = hashString(course.id || course.name || biomeId);

    // Geographic & latitude-aware regional treeline and snowline (meters ASL)
    const treelineM = computeGeographicTreelineM(spline.meanLat, spline.originLon);
    const snowlineM = treelineM + 750;

    let dataset: DemTerrainDataset | null = options?.demDatasetOverride ?? null;
    if (!dataset && spline.hasRealGeo) {
      dataset = await sampleDemTerrainForCourse(spline, course, isCancelled);
      if (isCancelled?.() || this.disposed) {
        return false;
      }
    }

    // Fallback to deterministic synthetic terrain when non-GPX or offline
    if (!dataset) {
      dataset = this.buildSyntheticDataset(spline, course, palette, seed);
    }

    if (isCancelled?.() || this.disposed) {
      return false;
    }

    this.clearMeshes();

    // Set activeSpline immediately (both real-geo & synthetic) so sampleVisualGroundHeight works on frame 1
    this.activeSpline = spline;
    this.activeFarGrid = dataset.farGrid;
    const colorTable = buildPaletteColorTable(palette);
    const stylization = extractBiomeStylizationRgb(palette, colorTable);
    const biasToSceneY = dataset.demVerticalBiasM - spline.baseElevationM;
    this.activeStylization = stylization;
    this.activeSeed = seed;
    this.activeIsAridGround = Boolean(palette.isAridRegion);
    this.activeNormalFamily = resolveTerrainNormalBiomeFamily(biomeId);
    this.activeRockUniforms = buildRockShaderUniforms(
      biomeId,
      palette.meadow,
      spline.baseElevationM,
      this.maxAnisotropy
    );

    // 1. Build Tier 1 Near Corridor Chunks (480m x 480m, 20m spacing, triangle-safe road trench + UVs)
    this.buildNearChunks(
      dataset.nearChunks,
      spline,
      biasToSceneY,
      treelineM,
      snowlineM,
      palette,
      colorTable,
      seed
    );

    // 2. Build Chunked Tier 2 Far Vista Meshes (6km x 6km tiles within 14km of spline, 250m spacing)
    this.buildFarChunks(
      dataset.farGrid,
      dataset.ultraFarGrid,
      spline,
      biasToSceneY,
      treelineM,
      snowlineM,
      palette,
      colorTable,
      seed
    );

    // 2b. Build Tier 3 Ultra-Far 42km Mountain Ring (~700m spacing, -180m nested beneath Tier 2)
    this.buildUltraFarVistaMesh(
      dataset.ultraFarGrid,
      spline,
      biasToSceneY,
      treelineM,
      snowlineM,
      palette,
      colorTable,
      seed
    );

    if (typeof console !== 'undefined') {
      const t3Min = this.ultraFarVista ? Math.round(this.ultraFarVista.minY) : 0;
      const t3Max = this.ultraFarVista ? Math.round(this.ultraFarVista.maxY) : 0;
      const src = spline.hasRealGeo && dataset.ultraFarGrid.tilesLoaded > 0 ? 'dem' : 'synthetic';
      console.log(
        `[Terrain3D] course=${course.id} source=${src} nearChunks=${this.nearChunksList.length} farChunks=${this.farChunksList.length} tier3=${dataset.ultraFarGrid.cols}x${dataset.ultraFarGrid.rows} tier3TilesLoaded=${dataset.ultraFarGrid.tilesLoaded} tier3YRange=[${t3Min}m..${t3Max}m]`
      );
    }

    // 3. Optional coastal horizon water plane strictly clamped below minRoadY - 2.5m
    this.coastalWaterDetected = Boolean(dataset.hasCoastalWater);
    if (dataset.hasCoastalWater) {
      const minRoadY = spline.getMinYInRange(-1e9, 1e9);
      const safeSeaLevelY = Math.min(biasToSceneY - 0.15, minRoadY - 2.5);
      this.seaLevelSceneY = safeSeaLevelY;
      this.buildHorizonWaterPlane(dataset.ultraFarGrid, safeSeaLevelY, palette.water);
    }

    // 4. Kick off camera-streamed satellite pipeline (Z=12 Tier 2 chunks -> LRU 48-slot Z=14 Tier 1)
    const liveCam = this.getCameraPos?.();
    if (liveCam) {
      this.lastCameraX = liveCam.x;
      this.lastCameraZ = liveCam.z;
    }

    if (spline.hasRealGeo && this.satelliteOverlayEnabled && typeof document !== 'undefined') {
      void this.runProgressiveSatellitePipeline(this.bakeSessionToken);
    }

    return true;
  }

  public getTerrainColorMode(): TerrainColorMode3D {
    return this.terrainColorMode;
  }

  public getSatelliteOverlayEnabled(): boolean {
    return this.satelliteOverlayEnabled;
  }

  public getSeaLevelSceneY(): number | null {
    return this.seaLevelSceneY;
  }

  public hasCoastalWater(): boolean {
    return this.coastalWaterDetected || this.seaLevelSceneY !== null;
  }

  public setTerrainColorMode(mode: TerrainColorMode3D): void {
    this.terrainColorMode = mode;
    this.satelliteOverlayEnabled = mode !== 'vertex';
    this.terrainColorModeUniform.value =
      mode === 'blended' ? 0 : mode === 'satellite' ? 1 : 2;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      this.applyMaterialTextureState(chunk.material, chunk.satTexture);
    }
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      this.applyMaterialTextureState(chunk.material, chunk.satTexture);
    }
    if (!this.satelliteOverlayEnabled) {
      // Immediately cancel any active bake loop/pending idle callback when switching to vertex mode
      this.bakeSessionToken++;
      this.cancelPendingBakeWait();
      this.satPipelineRunning = false;
      this.activePipelineToken = null;
      return;
    }
    if (
      this.satelliteOverlayEnabled &&
      this.activeSpline?.hasRealGeo &&
      typeof document !== 'undefined' &&
      !this.disposed
    ) {
      if (!this.satPipelineRunning && this.hasPendingSatelliteWork()) {
        void this.runProgressiveSatellitePipeline(this.bakeSessionToken);
      }
    }
  }

  public cycleTerrainColorMode(): TerrainColorMode3D {
    const next: TerrainColorMode3D =
      this.terrainColorMode === 'satellite'
        ? 'blended'
        : this.terrainColorMode === 'blended'
          ? 'vertex'
          : 'satellite';
    this.setTerrainColorMode(next);
    return next;
  }

  public setSatelliteOverlayEnabled(enabled: boolean): void {
    if (enabled) {
      this.setTerrainColorMode(
        this.terrainColorMode === 'vertex' ? 'satellite' : this.terrainColorMode
      );
    } else {
      this.setTerrainColorMode('vertex');
    }
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    this.graphicsPreset = tier;
    const cfg = getGraphicsPresetConfig(tier);
    this.nearDetailEnabledUniform.value = cfg.terrainNearDetailEnabled ? 1.0 : 0.0;
    const effAniso = Math.min(this.maxAnisotropy, cfg.terrainMaxAnisotropy);
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, effAniso);
      }
    }
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, effAniso);
      }
    }
    this.evictNearLruIfNeeded(this.getNearSatLruCapacity());
  }

  private getNearSatLruCapacity(): number {
    if (this.graphicsPreset === 'low') return NEAR_SAT_LRU_CAPACITY_LOW;
    if (this.graphicsPreset === 'medium') return NEAR_SAT_LRU_CAPACITY_MEDIUM;
    if (this.graphicsPreset === 'ultra') return NEAR_SAT_LRU_CAPACITY_ULTRA;
    return NEAR_SAT_LRU_CAPACITY_HIGH;
  }

  public getGraphicsPreset(): GraphicsPresetTier {
    return this.graphicsPreset;
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    if (typeof maxAnisotropy === 'number' && Number.isFinite(maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, maxAnisotropy);
    }
    const effAniso = Math.min(
      this.maxAnisotropy,
      getGraphicsPresetConfig(this.graphicsPreset).terrainMaxAnisotropy
    );
    getOrCreateTerrainDetailTextures(effAniso);
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, effAniso);
      }
    }
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, effAniso);
      }
    }
  }

  /**
   * Records the wall-clock duration of the most recent rendered 3D frame so background
   * satellite baking skips frames that already exceeded the 16 ms frame budget.
   */
  public recordFrameDurationMs(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.lastFrameDurationMs = durationMs;
    this.lastFrameDurationTick = this.visTick;
  }

  /**
   * Directional + fog-range distance culling for Tier 1 and Tier 2 chunks, LRU tracking, and
   * resumption of frame-budgeted satellite baking (strictly zero per-frame allocations).
   */
  public updateVisibility(
    cameraPos: THREE.Vector3,
    cameraFwdX?: number,
    cameraFwdZ?: number,
    fogFarM?: number
  ): void {
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    this.lastCameraX = camX;
    this.lastCameraZ = camZ;
    this.detailCamPosUniform.value.copy(cameraPos);
    this.visTick++;
    this.lastVisUpdateMs = getNowMs();

    const presetCfg = getGraphicsPresetConfig(this.graphicsPreset);
    const drawScale = presetCfg.drawDistanceScale;
    const extraLookaheadM = presetCfg.extraSatLookaheadChunks * NEAR_CHUNK_SIZE_M;
    const hasFwd =
      typeof cameraFwdX === 'number' &&
      typeof cameraFwdZ === 'number' &&
      Number.isFinite(cameraFwdX) &&
      Number.isFinite(cameraFwdZ);
    const fwdLen = hasFwd ? Math.hypot(cameraFwdX!, cameraFwdZ!) : 0;
    const useDirectionalCull = fwdLen > 1e-4;
    const fx = useDirectionalCull ? cameraFwdX! / fwdLen : 0;
    const fz = useDirectionalCull ? cameraFwdZ! / fwdLen : 0;
    this.lastHasCameraFwd = useDirectionalCull;
    this.lastCameraFwdX = fx;
    this.lastCameraFwdZ = fz;
    const minAlong = -(NEAR_CHUNK_CULL_BEHIND_M * Math.min(1.0, drawScale) + NEAR_CHUNK_HALF_DIAG_M);
    const maxAlong = NEAR_CHUNK_CULL_AHEAD_M * drawScale + extraLookaheadM + NEAR_CHUNK_HALF_DIAG_M;
    const nearLatLimit = NEAR_CHUNK_CULL_LATERAL_M * drawScale + NEAR_CHUNK_HALF_DIAG_M;
    const maxLatSq = nearLatLimit * nearLatLimit;
    const nearRadiusSq =
      (NEAR_CHUNK_CULL_RADIUS_M * drawScale + extraLookaheadM) *
      (NEAR_CHUNK_CULL_RADIUS_M * drawScale + extraLookaheadM);
    const nearSatStreamR = NEAR_SAT_STREAM_RADIUS_M + extraLookaheadM;
    const nearSatStreamRSq = nearSatStreamR * nearSatStreamR;

    const scaledFarBase = FAR_CHUNK_CULL_RADIUS_M * drawScale;
    const effectiveFarCullR =
      typeof fogFarM === 'number' && Number.isFinite(fogFarM)
        ? Math.min(scaledFarBase, fogFarM * 1.45 + FAR_CHUNK_SIZE_M * 0.75)
        : scaledFarBase;
    const effectiveFarCullSq = effectiveFarCullR * effectiveFarCullR;

    const lruCap = this.getNearSatLruCapacity();
    const nearReadyCount = lruCap > 0 ? this.countReadyNearChunks() : 0;
    const worstNearVictim =
      lruCap > 0 && nearReadyCount >= lruCap ? this.findWorstNearEvictionVictim() : null;

    let hasPendingSat = false;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      let visible: boolean;
      if (useDirectionalCull) {
        const along = dx * fx + dz * fz;
        const perpSq = distSq - along * along;
        visible = along >= minAlong && along <= maxAlong && perpSq <= maxLatSq;
      } else {
        visible = distSq <= nearRadiusSq;
      }
      chunk.mesh.visible = visible;
      if (visible && distSq <= nearSatStreamRSq) {
        chunk.lastUsedTick = this.visTick;
        const needsSatInMode =
          this.terrainColorMode === 'satellite' || this.terrainColorMode === 'blended';
        if (
          !hasPendingSat &&
          needsSatInMode &&
          lruCap > 0 &&
          (chunk.satState === 'idle' ||
            (chunk.satState === 'overview' &&
              (!worstNearVictim ||
                this.canNearCandidateEvictVictim(
                  true,
                  distSq,
                  worstNearVictim.chunk,
                  worstNearVictim.distSq
                ))))
        ) {
          hasPendingSat = true;
        }
      }
    }

    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      let visible = distSq <= effectiveFarCullSq;
      if (visible && useDirectionalCull) {
        const along = dx * fx + dz * fz;
        // Drop Tier 2 chunks well behind the camera beyond one full chunk diagonal
        if (along < -(FAR_CHUNK_SIZE_M * 1.5)) {
          visible = false;
        }
      }
      chunk.mesh.visible = visible;
      if (visible && distSq <= FAR_SAT_STREAM_RADIUS_SQ) {
        chunk.lastUsedTick = this.visTick;
        if (!hasPendingSat && chunk.satState === 'idle') {
          hasPendingSat = true;
        }
      }
    }

    if (
      hasPendingSat &&
      !this.satPipelineRunning &&
      this.satelliteOverlayEnabled &&
      this.activeSpline?.hasRealGeo &&
      typeof document !== 'undefined' &&
      !this.disposed
    ) {
      void this.runProgressiveSatellitePipeline(this.bakeSessionToken);
    }
  }

  /**
   * O(1) terrain elevation query (in 3D scene Y meters) checking Tier 1 first then chunked Tier 2.
   */
  public sampleTerrainHeight(x: number, z: number): number {
    const cx = Math.floor(x / NEAR_CHUNK_SIZE_M);
    const cz = Math.floor(z / NEAR_CHUNK_SIZE_M);
    const chunk = this.nearChunkMap.get(packChunkKey(cx, cz));
    if (chunk) {
      const lx = clamp((x - chunk.originX) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1.0001);
      const lz = clamp((z - chunk.originZ) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1.0001);
      const c0 = Math.floor(lx);
      const r0 = Math.floor(lz);
      const c1 = Math.min(NEAR_GRID_DIM - 1, c0 + 1);
      const r1 = Math.min(NEAR_GRID_DIM - 1, r0 + 1);
      const fx = lx - c0;
      const fz = lz - r0;
      const h = chunk.heightsY;
      const h00 = h[r0 * NEAR_GRID_DIM + c0];
      const h10 = h[r0 * NEAR_GRID_DIM + c1];
      const h01 = h[r1 * NEAR_GRID_DIM + c0];
      const h11 = h[r1 * NEAR_GRID_DIM + c1];
      return sampleCheckerboardQuadHeight(h00, h10, h01, h11, fx, fz, r0, c0);
    }

    const fcx = Math.floor(x / FAR_CHUNK_SIZE_M);
    const fcz = Math.floor(z / FAR_CHUNK_SIZE_M);
    const farChunk = this.farChunkMap.get(packChunkKey(fcx, fcz));
    if (farChunk) {
      const lx = clamp((x - farChunk.originX) / FAR_CHUNK_STEP_M, 0, FAR_CHUNK_GRID_DIM - 1.0001);
      const lz = clamp((z - farChunk.originZ) / FAR_CHUNK_STEP_M, 0, FAR_CHUNK_GRID_DIM - 1.0001);
      const c0 = Math.floor(lx);
      const r0 = Math.floor(lz);
      const c1 = Math.min(FAR_CHUNK_GRID_DIM - 1, c0 + 1);
      const r1 = Math.min(FAR_CHUNK_GRID_DIM - 1, r0 + 1);
      const fx = lx - c0;
      const fz = lz - r0;
      const h = farChunk.heightsY;
      const h00 = h[r0 * FAR_CHUNK_GRID_DIM + c0];
      const h10 = h[r0 * FAR_CHUNK_GRID_DIM + c1];
      const h01 = h[r1 * FAR_CHUNK_GRID_DIM + c0];
      const h11 = h[r1 * FAR_CHUNK_GRID_DIM + c1];
      return sampleCheckerboardQuadHeight(h00, h10, h01, h11, fx, fz, r0, c0);
    }

    return 0;
  }

  /**
   * O(1) uncarved mountain DEM elevation query (in 3D scene Y meters) prior to road-bed carving.
   * Used by cliffside retaining-wall detection so the artificial -3.6m road trench never triggers
   * false walls on flat roads while genuine steep mountain cuts are detected accurately.
   */
  public sampleUncarvedTerrainHeight(x: number, z: number): number {
    const cx = Math.floor(x / NEAR_CHUNK_SIZE_M);
    const cz = Math.floor(z / NEAR_CHUNK_SIZE_M);
    const chunk = this.nearChunkMap.get(packChunkKey(cx, cz));
    if (chunk) {
      const lx = clamp((x - chunk.originX) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1.0001);
      const lz = clamp((z - chunk.originZ) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1.0001);
      const c0 = Math.floor(lx);
      const r0 = Math.floor(lz);
      const c1 = Math.min(NEAR_GRID_DIM - 1, c0 + 1);
      const r1 = Math.min(NEAR_GRID_DIM - 1, r0 + 1);
      const fx = lx - c0;
      const fz = lz - r0;
      const h = chunk.rawHeightsY;
      const h00 = h[r0 * NEAR_GRID_DIM + c0];
      const h10 = h[r0 * NEAR_GRID_DIM + c1];
      const h01 = h[r1 * NEAR_GRID_DIM + c0];
      const h11 = h[r1 * NEAR_GRID_DIM + c1];
      return sampleCheckerboardQuadHeight(h00, h10, h01, h11, fx, fz, r0, c0);
    }

    return this.sampleTerrainHeight(x, z);
  }

  /**
   * Unified visible ground-height query combining road tarmac (`<=3.75m`), attached `+-16m` verge
   * apron slope (`3.75m..16m`), and carved terrain height beyond `16m` (zero allocations).
   */
  public sampleVisualGroundHeight(
    x: number,
    z: number,
    roadHit?: NearestRoadQueryResult | null
  ): number {
    return sampleVisualGroundHeight(x, z, this.activeSpline, this, roadHit, this.scratchRoadHit);
  }

  /**
   * O(1) terrain landcover query checking Tier 1 first then chunked Tier 2.
   */
  public sampleTerrainCover(x: number, z: number): TerrainCoverKind {
    const cx = Math.floor(x / NEAR_CHUNK_SIZE_M);
    const cz = Math.floor(z / NEAR_CHUNK_SIZE_M);
    const chunk = this.nearChunkMap.get(packChunkKey(cx, cz));
    if (chunk) {
      const c = clamp(Math.round((x - chunk.originX) / NEAR_VERTEX_STEP_M), 0, NEAR_GRID_DIM - 1);
      const r = clamp(Math.round((z - chunk.originZ) / NEAR_VERTEX_STEP_M), 0, NEAR_GRID_DIM - 1);
      return COVER_KINDS[chunk.covers[r * NEAR_GRID_DIM + c]] ?? 'meadow';
    }

    const fcx = Math.floor(x / FAR_CHUNK_SIZE_M);
    const fcz = Math.floor(z / FAR_CHUNK_SIZE_M);
    const farChunk = this.farChunkMap.get(packChunkKey(fcx, fcz));
    if (farChunk) {
      const c = clamp(
        Math.round((x - farChunk.originX) / FAR_CHUNK_STEP_M),
        0,
        FAR_CHUNK_GRID_DIM - 1
      );
      const r = clamp(
        Math.round((z - farChunk.originZ) / FAR_CHUNK_STEP_M),
        0,
        FAR_CHUNK_GRID_DIM - 1
      );
      return COVER_KINDS[farChunk.covers[r * FAR_CHUNK_GRID_DIM + c]] ?? 'meadow';
    }

    return 'meadow';
  }

  /**
   * Zero-allocation O(1) local Esri satellite pixel ground-cover sampler.
   * Samples baked Stage A Tier 2 overview pixel buffers (`satPixels`) first, falling back to
   * DEM-stage Tier 1/Tier 2 satellite RGB arrays before canvas textures finish baking.
   * Writes `{ r, g, b, cover }` into `out` and returns `true` when satellite RGB data is available.
   */
  public sampleSatelliteGroundCover(
    x: number,
    z: number,
    out: SatelliteCoverSample
  ): boolean {
    const fcx = Math.floor(x / FAR_CHUNK_SIZE_M);
    const fcz = Math.floor(z / FAR_CHUNK_SIZE_M);
    const farChunk = this.farChunkMap.get(packChunkKey(fcx, fcz));
    if (farChunk && farChunk.satPixels && farChunk.satPixelsDim > 0) {
      const dim = farChunk.satPixelsDim;
      const u = clamp((x - farChunk.originX) / FAR_CHUNK_SIZE_M, 0, 0.999999);
      const v = clamp((z - farChunk.originZ) / FAR_CHUNK_SIZE_M, 0, 0.999999);
      const px = Math.floor(u * dim);
      const py = Math.floor(v * dim);
      const idx = (py * dim + px) * 4;
      const data = farChunk.satPixels;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      out.r = r;
      out.g = g;
      out.b = b;
      out.cover = classifySatelliteRgbGroundCover(r, g, b);
      return true;
    }

    const cx = Math.floor(x / NEAR_CHUNK_SIZE_M);
    const cz = Math.floor(z / NEAR_CHUNK_SIZE_M);
    const nearChunk = this.nearChunkMap.get(packChunkKey(cx, cz));
    if (nearChunk && nearChunk.rgb) {
      const c = clamp(Math.round((x - nearChunk.originX) / NEAR_VERTEX_STEP_M), 0, NEAR_GRID_DIM - 1);
      const rIdx = clamp(Math.round((z - nearChunk.originZ) / NEAR_VERTEX_STEP_M), 0, NEAR_GRID_DIM - 1);
      const off = (rIdx * NEAR_GRID_DIM + c) * 3;
      const r = nearChunk.rgb[off];
      const g = nearChunk.rgb[off + 1];
      const b = nearChunk.rgb[off + 2];
      out.r = r;
      out.g = g;
      out.b = b;
      out.cover = classifySatelliteRgbGroundCover(r, g, b);
      return true;
    }

    if (this.sampleActiveFarGridRgb255(x, z, this.scratchRgb255)) {
      const r = Math.round(this.scratchRgb255[0]);
      const g = Math.round(this.scratchRgb255[1]);
      const b = Math.round(this.scratchRgb255[2]);
      out.r = r;
      out.g = g;
      out.b = b;
      out.cover = classifySatelliteRgbGroundCover(r, g, b);
      return true;
    }

    out.r = 0;
    out.g = 0;
    out.b = 0;
    out.cover = 'unknown';
    return false;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearMeshes();
    this.farCoverScratchCanvas = null;
    this.farCoverScratchCtx = null;
    this.getCameraPos = null;
    this.onTextureUpdated = null;
    this.onOverviewPixelsReady = null;
    if (this.waterMaterial) {
      this.waterMaterial.dispose();
      this.waterMaterial = null;
    }
    this.groundDetailTex.dispose();
    this.aridGroundDetailTex.dispose();
    this.rockBankDetailTex.dispose();
    this.normalMapPairs.forEach((pair) => {
      pair.groundNormalMap.dispose();
      pair.rockNormalMap.dispose();
    });
    this.normalMapPairs.clear();
  }

  private createTerrainMaterial(isNearTier1 = false): THREE.MeshLambertMaterial {
    const mat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      reflectivity: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: isNearTier1 ? 1 : 3,
      polygonOffsetUnits: isNearTier1 ? 1 : 4,
      fog: true,
    });
    mat.userData.roughness = TERRAIN_DETAIL_TUNING.roughness;
    mat.userData.metalness = TERRAIN_DETAIL_TUNING.metalness;

    const camPosUni = this.detailCamPosUniform;
    const nearDetailUni = this.nearDetailEnabledUniform;
    const colorModeUni = this.terrainColorModeUniform;
    const rockUniforms = this.activeRockUniforms;
    const hazeUniforms = this.hazeUniforms;

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTerrainColorMode = colorModeUni;
      shader.uniforms.uDetailCamPos = camPosUni;
      Object.assign(shader.uniforms, rockUniforms);
      if (hazeUniforms) {
        shader.uniforms.uHazeMidColor = hazeUniforms.uHazeMidColor;
        shader.uniforms.uHazeHorizonColor = hazeUniforms.uHazeHorizonColor;
        shader.uniforms.uValleyMistColor = hazeUniforms.uValleyMistColor;
        shader.uniforms.uSunDir = hazeUniforms.uSunDir;
        shader.uniforms.uSunColor = hazeUniforms.uSunColor;
        shader.uniforms.uHazeParams = hazeUniforms.uHazeParams;
        shader.uniforms.uHazeStyle = hazeUniforms.uHazeStyle;
      }
      if (isNearTier1) {
        shader.uniforms.uNearDetailEnabled = nearDetailUni;
      }

      const nearVertHeader = isNearTier1 ? `attribute float aFarmland;\nvarying float vFarmland;\n` : '';
      shader.vertexShader =
        `attribute vec2 aTopoRelief;\nvarying vec2 vTopoRelief;\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n${nearVertHeader}` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
          vTopoRelief = vec2(aTopoRelief.x, aTopoRelief.y > 0.01 ? aTopoRelief.y : 1.0);${
            isNearTier1 ? '\n          vFarmland = aFarmland;' : ''
          }`
        );

      const nearFragHeader = isNearTier1
        ? `uniform float uNearDetailEnabled;\nvarying float vFarmland;\n`
        : '';
      const hazeFragHeader = hazeUniforms
        ? `uniform vec3 uHazeMidColor;\nuniform vec3 uHazeHorizonColor;\nuniform vec3 uValleyMistColor;\nuniform vec3 uSunDir;\nuniform vec3 uSunColor;\nuniform vec4 uHazeParams;\nuniform vec4 uHazeStyle;\n`
        : '';
      const nearMicroDetailBlock = isNearTier1
        ? `
          if (uNearDetailEnabled > 0.5 && tnSlopeMask > 0.01) {
            float farmMask = clamp(vFarmland, 0.0, 1.0);
            float farmRowFade = (1.0 - smoothstep(90.0, 220.0, camDist)) * smoothstep(0.08, 0.28, tnWorldN.y) * farmMask * tnSlopeMask;
            if (farmRowFade > 0.01) {
              vec2 pCoord = vTerrainWorldPos.xz / 135.0;
              vec2 pCell = floor(pCoord);
              vec2 pFrac = fract(pCoord);
              float pHash = fract(sin(dot(pCell, vec2(127.1, 311.7))) * 43758.5453);
              float fAng = pHash < 0.25 ? 0.0 : (pHash < 0.50 ? 1.5707963 : (pHash < 0.75 ? 0.52 : -0.48));
              float proj = vTerrainWorldPos.x * cos(fAng) + vTerrainWorldPos.z * sin(fAng);
              float furrowPrimary = sin(proj * 2.15);
              float furrowFineFade = 1.0 - smoothstep(40.0, 120.0, camDist);
              float furrowFine = sin(proj * 6.45) * 0.22 * furrowFineFade;
              float furrowSignal = clamp(furrowPrimary * 0.78 + furrowFine, -1.0, 1.0);
              float edgeDist = min(min(pFrac.x, 1.0 - pFrac.x), min(pFrac.y, 1.0 - pFrac.y));
              float borderBand = 1.0 - smoothstep(0.014, 0.042, edgeDist);
              float furrowStrength = mix(0.13, 0.085, satBlendWeight);
              float troughStrength = mix(0.22, 0.10, satBlendWeight);
              float borderStrength = mix(0.45, 0.0, satBlendWeight);
              vec3 furrowTinted = diffuseColor.rgb * (1.0 + furrowSignal * furrowStrength);
              vec3 troughSoil = mix(furrowTinted, vec3(0.24, 0.18, 0.11), max(0.0, -furrowSignal) * troughStrength);
              vec3 bordered = mix(troughSoil, diffuseColor.rgb * 0.74, borderBand * borderStrength);
              diffuseColor.rgb = mix(diffuseColor.rgb, clamp(bordered, 0.02, 1.0), farmRowFade);
            }
          }`
        : '';

      const terrainNormalPerturbBlock = `#include <normal_fragment_maps>
${buildTerrainRockNormalPerturbGlsl('vTerrainWorldPos', 'vTerrainWorldNormal', 'tnRockNormalW', 'tnRockPerturbedW', 'camDist', 'tnDetailTangXY', 'tnDetailFade')}`;

      let frag =
        `uniform float uTerrainColorMode;\nuniform vec3 uDetailCamPos;\nvarying vec2 vTopoRelief;\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n${ROCK_SHADER_UNIFORMS_AND_HELPERS_GLSL}\n${nearFragHeader}${hazeFragHeader}` +
        shader.fragmentShader
          .replace(
            '#include <map_fragment>',
            `vec3 terrainSatSample = vec3(1.0);
            bool hasTerrainSatMap = false;
            #ifdef USE_MAP
              vec4 sampledDiffuseColor = texture2D( map, vMapUv );
              #ifdef DECODE_VIDEO_TEXTURE
                sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
              #endif
              terrainSatSample = sampledDiffuseColor.rgb;
              hasTerrainSatMap = true;
            #endif`
          )
          .replace(
            '#include <color_fragment>',
            `vec3 terrainVertColor = vec3(1.0);
            #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
              terrainVertColor = vColor.rgb;
              diffuseColor.a *= vColor.a;
            #endif
            float camDist = distance(vTerrainWorldPos, uDetailCamPos);
            float satBlendWeight = 0.0;
            if (hasTerrainSatMap) {
              satBlendWeight = 1.0;
              if (uTerrainColorMode < 0.5) {
                satBlendWeight = smoothstep(${BLENDED_CAMERA_VERTEX_INNER_M.toFixed(1)}, ${BLENDED_CAMERA_SATELLITE_OUTER_M.toFixed(1)}, camDist);
              } else if (uTerrainColorMode > 1.5) {
                satBlendWeight = 0.0;
              }
              diffuseColor.rgb *= mix(terrainVertColor, terrainSatSample, satBlendWeight);
            } else {
              diffuseColor.rgb *= terrainVertColor;
            }
            // Macro hillside landform toning from baked CPU curvature (cool gullies / warm spurs)
            float tnGullyMask = clamp(-vTopoRelief.x, 0.0, 1.0);
            float tnRidgeMask = clamp(vTopoRelief.x, 0.0, 1.0);
            diffuseColor.rgb *= mix(vec3(1.0), vec3(0.89, 0.94, 0.88), tnGullyMask * 0.34);
            diffuseColor.rgb *= mix(vec3(1.0), vec3(1.06, 1.04, 0.95), tnRidgeMask * 0.24);
            // Smooth interpolated vWorldNormal.y + distance-faded slope pre-gate (no dFdx/dFdy triangle seams)
            vec3 tnWorldN = normalize(vTerrainWorldNormal);
            vec3 tnRockPerturbedW = tnWorldN;
            float tnRockNormalW = 0.0;
            float tnCreviceLightAO = 1.0;
            vec2 tnDetailTangXY = vec2(0.0);
            float tnDetailFade = 0.0;
            ${buildTerrainSlopeEdgeGlsl('vTerrainWorldPos', 'vTerrainWorldNormal', 'camDist')}
            ${nearMicroDetailBlock}
            // Dual-scale hardware-mipmapped alpine turf detail (< 440m; distant satellite peaks stay crisp & zero-ALU)
            float detailFade = (1.0 - smoothstep(TD_MACRO_FADE_START, TD_MACRO_FADE_END, camDist)) * RK_MEADOW_DETAIL_STR;
            if (detailFade > 0.005 && (tnWarpedUp > (RK_ROCK_THRESH - RK_SCREE_BAND_W * 0.55 - 0.5 * RK_HEIGHT_BLEND_STR) || rockDistFade < 0.998)) {
              TerrainDetailSample tnDetail = sampleDualScaleTerrainDetail(computeSlopeCompensatedDetailPos(vTerrainWorldPos, tnWorldN), camDist);
              tnDetailTangXY = tnDetail.tangentXY;
              tnDetailFade = detailFade;
              diffuseColor.rgb = applyAlpineMeadowDetailSample(diffuseColor.rgb, tnDetail, tnWorldN);
              ${
                isNearTier1
                  ? `if (uNearDetailEnabled > 0.5 && tnDetail.closeFade > 0.005) {
                float farmMaskMicro = clamp(vFarmland, 0.0, 1.0);
                float detailLum = dot(tnDetail.albedo, vec3(0.299, 0.587, 0.114)) - 0.5;
                vec3 satMicroSurface = clamp(diffuseColor.rgb * (1.0 + detailLum * 0.14 * (1.0 - farmMaskMicro * 0.35)), 0.02, 1.0);
                diffuseColor.rgb = mix(diffuseColor.rgb, satMicroSurface, tnDetail.closeFade * satBlendWeight * tnSlopeMask);
              }`
                  : ''
              }
            }
            // Dynamic branch: flat meadows & distant mountains (> rockFadeEnd) skip cliff rock lookups completely
            if (rockWeight > 0.002) {
              CliffRockSample tnRock = evalStylizedTriplanarRock(
                vTerrainWorldPos,
                tnWorldN,
                0.0,
                16.0,
                false
              );
              tnRockPerturbedW = tnRock.perturbedWorldNormal;
              // Height-based splat blending: rock ribs poke through thin soil first, dirt settles into crevices
              float tnHeightUp = tnWarpedUp - (tnRock.grit - 0.5) * RK_HEIGHT_BLEND_STR;
              float tnRockMask = 1.0 - smoothstep(
                RK_ROCK_THRESH - RK_SCREE_BAND_W * 0.55,
                RK_ROCK_THRESH + RK_SCREE_BAND_W * 0.85,
                tnHeightUp
              );
              // 3-zone alpine transition with curvature-fed scree/talus chutes & convex rock ribs
              tnCreviceLightAO = clamp(1.0 - tnRock.creviceAO * 0.34, 0.66, 1.0);
              float tnCurvRockShift = clamp(tnRockMask + tnRidgeMask * 0.16 - tnGullyMask * 0.06, 0.0, 1.0);
              float tnTalusChute = tnGullyMask * smoothstep(0.86, 0.58, tnEffectiveUp) * 0.52;
              float tnGrassApron = smoothstep(0.0, 0.18, tnCurvRockShift) * (1.0 - smoothstep(0.28, 0.55, tnCurvRockShift));
              float tnSoilBlend = clamp(max(smoothstep(0.05, 0.34, tnCurvRockShift), tnTalusChute), 0.0, 1.0);
              float tnCragBlend = smoothstep(0.36, 0.68, tnCurvRockShift);
              tnScreeMask = tnSoilBlend * (1.0 - tnCragBlend) * rockDistFade;
              tnRockWeight = tnCragBlend * rockDistFade;
              tnRockNormalW = clamp(tnRockWeight + tnScreeMask * 0.42, 0.0, 1.0);
              tnSlopeMask = 1.0 - clamp((tnSoilBlend * 0.55 + tnCragBlend * 0.45) * rockDistFade, 0.0, 1.0);

              float tnLipBand = tnSoilBlend * (1.0 - tnCragBlend) * 0.45 + tnCragBlend * (1.0 - smoothstep(0.68, 0.94, tnCurvRockShift));
              tnLipShadowMul = mix(1.0, 1.0 - RK_TURF_SHADOW_DARK * 0.72, tnLipBand);

              vec3 tnBlended = applyScreeAndRockTransition(
                diffuseColor.rgb,
                tnRock.albedo * tnLipShadowMul,
                vTerrainWorldPos,
                camDist,
                tnGrassApron,
                tnSoilBlend,
                tnCragBlend
              );
              diffuseColor.rgb = mix(diffuseColor.rgb, tnBlended, rockDistFade);
            }
            if (rockDistFade < 0.99 && tnEffectiveUp < 0.64) {
              evalFarMountainCliffRelief(
                vTerrainWorldPos,
                tnWorldN,
                camDist,
                1.0 - rockDistFade,
                tnRockPerturbedW,
                tnRockNormalW,
                tnCreviceLightAO,
                diffuseColor.rgb
              );
            }`
          )
          .replace('#include <normal_fragment_maps>', terrainNormalPerturbBlock)
          .replace(
            '#include <aomap_fragment>',
            `#include <aomap_fragment>
            {
              vec3 tnShadeN = normalize(mix(tnWorldN, tnRockPerturbedW, tnRockNormalW));
              float tnSkyTilt = 0.68 + 0.42 * clamp(tnShadeN.y, -0.35, 1.0);
              float tnValleyBounce = max(0.0, dot(tnShadeN, vec3(-0.596, 0.211, -0.775))) * 0.22;
              float tnRockShadeRelief = mix(1.0, (tnSkyTilt + tnValleyBounce) * tnCreviceLightAO, tnRockNormalW);
              float tnSafeTopoAO = vTopoRelief.y > 0.01 ? vTopoRelief.y : 1.0;
              reflectedLight.indirectDiffuse *= clamp(tnSafeTopoAO * tnRockShadeRelief, 0.48, 1.22);
              float tnCoolCrevice = (1.0 - clamp(tnSafeTopoAO, 0.0, 1.0)) * 0.35 + (1.0 - tnCreviceLightAO) * tnRockNormalW * 0.42;
              reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(0.90, 0.96, 1.08), clamp(tnCoolCrevice, 0.0, 0.45));
            }`
          );

      if (hazeUniforms) {
        frag = frag.replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
            {
              vec3 tnAtmoVec = vTerrainWorldPos - uDetailCamPos;
              float tnAtmoDist = length(tnAtmoVec);
              float tnAirRamp = smoothstep(320.0, 1450.0, tnAtmoDist) * clamp(uHazeStyle.y, 0.0, 1.0);
              if (tnAirRamp > 0.002) {
                vec3 tnViewDir = tnAtmoVec / max(tnAtmoDist, 0.0001);
                float tnFragLuma = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
                // Rayleigh airlight lifts dark distant cliff/forest shadows more than sunlit highlights
                float tnShadowWeight = 1.0 - smoothstep(0.03, 0.30, tnFragLuma);
                float tnDesat = tnAirRamp * clamp(uHazeStyle.x, 0.0, 0.85) * 0.11;
                gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(tnFragLuma), tnDesat);

                float tnSunDot = max(dot(tnViewDir, uSunDir), 0.0);
                vec3 tnAirColor = mix(uHazeMidColor * 0.58, uHazeHorizonColor * 0.64, smoothstep(480.0, 2400.0, tnAtmoDist));
                tnAirColor += uSunColor * (pow(tnSunDot, 4.0) * uHazeStyle.z * 0.35);
                float tnAirMix = tnAirRamp * (0.05 + 0.14 * tnShadowWeight);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, tnAirColor, clamp(tnAirMix, 0.0, 0.22));

                // Subtle valley-basin mist pooling below alpine ridges
                float tnAboveValley = max(0.0, vTerrainWorldPos.y - uHazeParams.z);
                float tnValleyElev = exp(-tnAboveValley / max(45.0, uHazeParams.w));
                float tnValleyDist = smoothstep(420.0, 2100.0, tnAtmoDist);
                float tnValleyStrength = clamp(uHazeParams.y * 900.0, 0.0, 0.22);
                float tnValleyMist = clamp(tnValleyElev * tnValleyDist * tnValleyStrength, 0.0, 0.20);
                gl_FragColor.rgb = mix(gl_FragColor.rgb, uValleyMistColor, tnValleyMist);
              }
            }`
        );
      }

      shader.fragmentShader = frag;
    };

    mat.customProgramCacheKey = () =>
      `terrain-${isNearTier1 ? 'tier1' : 'tier2'}-stylized-rock-v14-${mat.flatShading ? 'flat' : 'smooth'}-${mat.map ? 'map' : 'nomap'}-${hazeUniforms ? 'haze' : 'nohaze'}`;

    return mat;
  }

  /**
   * Binds or clears the chunk's satellite texture while keeping `vertexColors = true`
   * so the shader can mix smoothly between `vColor` (0–500m) and `map` (500–1000m+)
   * without double-darkening.
   */
  private applyMaterialTextureState(
    mat: THREE.MeshLambertMaterial,
    tex: THREE.CanvasTexture | null
  ): void {
    const useSat = this.terrainColorMode !== 'vertex' && tex !== null;
    const nextMap = useSat ? tex : null;
    if (mat.map !== nextMap || !mat.vertexColors) {
      const defineChanged = (mat.map === null) !== (nextMap === null) || !mat.vertexColors;
      mat.map = nextMap;
      mat.color.setHex(0xffffff);
      mat.vertexColors = true;
      if (defineChanged) {
        mat.needsUpdate = true;
      }
    }
  }

  private cancelPendingBakeWait(): void {
    const cancel = this.activeBakeWaitCancel;
    this.activeBakeWaitCancel = null;
    if (cancel) {
      cancel();
    }
  }

  private clearMeshes(): void {
    // Cancel any in-flight async ESRI tile fetches, pending idle callbacks, and texture bakes
    this.bakeSessionToken++;
    this.cancelPendingBakeWait();
    this.satPipelineRunning = false;
    this.activePipelineToken = null;
    this.nearBakeSummaryLogged = false;
    this.visTick = 0;
    this.nextAllowedBakeTick = 0;
    this.lastFrameDurationMs = 0;
    this.lastFrameDurationTick = -1;
    this.lastVisUpdateMs = 0;
    this.seaLevelSceneY = null;
    this.coastalWaterDetected = false;
    this.satTilePool.clear();
    this.activeSpline = null;
    this.activeFarGrid = null;
    this.activeStylization = null;

    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      this.root.remove(chunk.mesh);
      if (chunk.satTexture) {
        chunk.satTexture.dispose();
        chunk.satTexture = null;
      }
      chunk.material.dispose();
    }
    this.nearChunksList = [];
    this.nearChunkMap.clear();

    for (let i = 0; i < this.farChunksList.length; i++) {
      const fc = this.farChunksList[i];
      this.root.remove(fc.mesh);
      if (fc.satTexture) {
        fc.satTexture.dispose();
        fc.satTexture = null;
      }
      fc.satCanvas = null;
      fc.satPixels = null;
      fc.satPixelsDim = 0;
      fc.material.dispose();
    }
    this.farChunksList = [];
    this.farChunkMap.clear();

    if (this.ultraFarVista) {
      this.root.remove(this.ultraFarVista.mesh);
      this.ultraFarVista.material.dispose();
      this.ultraFarVista = null;
    }

    if (this.waterMesh) {
      this.root.remove(this.waterMesh);
      this.waterMesh = null;
    }

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries = [];
  }

  private isSessionStale(sessionToken: number): boolean {
    return this.disposed || this.bakeSessionToken !== sessionToken;
  }

  private hasPendingSatelliteWork(): boolean {
    if (this.terrainColorMode === 'vertex') return false;
    const camX = this.lastCameraX;
    const camZ = this.lastCameraZ;
    if (getGraphicsPresetConfig(this.graphicsPreset).terrainSatMaxResNear > 0) {
      for (let i = 0; i < this.nearChunksList.length; i++) {
        const chunk = this.nearChunksList[i];
        if (chunk.satState !== 'idle' && chunk.satState !== 'overview') continue;
        const dx = chunk.centerX - camX;
        const dz = chunk.centerZ - camZ;
        if (dx * dx + dz * dz <= NEAR_SAT_STREAM_RADIUS_SQ) return true;
      }
    }
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      if (chunk.satState !== 'idle') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      if (dx * dx + dz * dz <= FAR_SAT_STREAM_RADIUS_SQ) return true;
    }
    return false;
  }

  private countReadyNearChunks(): number {
    let count = 0;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      if (this.nearChunksList[i].satState === 'ready') count++;
    }
    return count;
  }

  private countReadyFarChunks(): number {
    let count = 0;
    for (let i = 0; i < this.farChunksList.length; i++) {
      if (this.farChunksList[i].satState === 'ready') count++;
    }
    return count;
  }

  private logSatDiagnostics(stage: 'overview' | 'near-complete'): void {
    if (typeof console === 'undefined') return;
    const st = this.satTilePool.getStats();
    console.info('[Terrain3D Sat]', {
      stage,
      farChunksReady: this.countReadyFarChunks(),
      farChunksTotal: this.farChunksList.length,
      nearChunksTotal: this.nearChunksList.length,
      nearChunksUpgraded: this.countReadyNearChunks(),
      tilesLoaded: st.tilesLoaded,
      tilesRetried: st.tilesRetried,
      tilesFailed: st.tilesFailed,
    });
  }

  private collectTileBoundsForRect(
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
   * Coordinates camera-streamed chunked satellite baking:
   * - Priority 1: Immediate camera-adjacent Tier 1 chunks (<= 1.8km, Z=14, 512x512) so foreground ground is sharp immediately
   * - Priority 2: Local Tier 2 (6km x 6km, Z=13/12, 768x768) within 18km + instant Tier 1 previews
   * - Priority 3: Extended Tier 1 (480m x 480m, Z=14, 512x512) within 5.5km managed by 96-slot LRU cache
   * - Priority 4: Extended Tier 2 chunks within 42km (88-slot LRU cache) while continually yielding to local Tier 1 movement
   */
  private async runProgressiveSatellitePipeline(sessionToken: number): Promise<void> {
    if (this.satPipelineRunning) return;
    if (this.isSessionStale(sessionToken)) return;
    const spline = this.activeSpline;
    const stylization = this.activeStylization;
    if (!spline || !spline.hasRealGeo || !stylization || typeof document === 'undefined') {
      return;
    }

    this.satPipelineRunning = true;
    this.activePipelineToken = sessionToken;
    try {
      let loggedOverview = false;

      while (!this.isSessionStale(sessionToken) && this.satelliteOverlayEnabled) {
        const liveCam = this.getCameraPos?.();
        if (liveCam) {
          this.lastCameraX = liveCam.x;
          this.lastCameraZ = liveCam.z;
        }
        const camX = this.lastCameraX;
        const camZ = this.lastCameraZ;

        const extraLookaheadM =
          getGraphicsPresetConfig(this.graphicsPreset).extraSatLookaheadChunks * NEAR_CHUNK_SIZE_M;
        const immR = NEAR_SAT_IMMEDIATE_RADIUS_M + extraLookaheadM;
        const streamR = NEAR_SAT_STREAM_RADIUS_M + extraLookaheadM;

        // Priority 1: Immediate foreground Tier 1 chunks ahead of camera so nearby ground bakes at full Z=14 first
        const immediateNear = this.collectNearSatCandidates(
          camX,
          camZ,
          immR * immR
        );
        if (immediateNear.length > 0) {
          await this.processNearSatBatch(sessionToken, immediateNear, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          continue;
        }

        // Priority 2: Local Tier 2 chunks within 18km so nearby hills and Tier 1 previews appear fast
        const localFar = this.collectIdleFarCandidates(camX, camZ, FAR_SAT_LOCAL_RADIUS_SQ);
        if (localFar.length > 0) {
          await this.processFarSatBatch(sessionToken, localFar, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          if (!loggedOverview) {
            loggedOverview = true;
            this.logSatDiagnostics('overview');
            this.onOverviewPixelsReady?.();
          }
          continue;
        }

        // Priority 3: Remaining high-res Z=14 Tier 1 chunks within stream lookahead radius
        const nearCands = this.collectNearSatCandidates(camX, camZ, streamR * streamR);
        if (nearCands.length > 0) {
          await this.processNearSatBatch(sessionToken, nearCands, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          continue;
        }

        // Priority 4: Extended Tier 2 chunks out to 42km
        const extendedFar = this.collectIdleFarCandidates(camX, camZ, FAR_SAT_STREAM_RADIUS_SQ);
        if (extendedFar.length > 0) {
          await this.processFarSatBatch(sessionToken, extendedFar, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          continue;
        }

        break;
      }

      if (
        !this.isSessionStale(sessionToken) &&
        !this.nearBakeSummaryLogged &&
        !this.hasPendingSatelliteWork()
      ) {
        this.nearBakeSummaryLogged = true;
        this.logSatDiagnostics('near-complete');
      }
    } finally {
      if (this.activePipelineToken === sessionToken) {
        this.cancelPendingBakeWait();
        this.satPipelineRunning = false;
        this.activePipelineToken = null;
      }
    }
  }

  private collectIdleFarCandidates(
    camX: number,
    camZ: number,
    maxDistSq: number
  ): Array<{ chunk: FarChunkRuntime; distSq: number }> {
    const out: Array<{ chunk: FarChunkRuntime; distSq: number }> = [];
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      if (chunk.satState !== 'idle') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      if (distSq <= maxDistSq) {
        out.push({ chunk, distSq });
      }
    }
    out.sort((a, b) => a.distSq - b.distSq);
    return out;
  }

  private collectNearSatCandidates(
    camX: number,
    camZ: number,
    maxDistSq: number
  ): Array<{ chunk: NearChunkRuntime; distSq: number }> {
    if (getGraphicsPresetConfig(this.graphicsPreset).terrainSatMaxResNear <= 0) {
      return [];
    }
    const lruCap = this.getNearSatLruCapacity();
    if (lruCap <= 0) return [];
    const cacheFull = this.countReadyNearChunks() >= lruCap;
    const worstVictim = cacheFull ? this.findWorstNearEvictionVictim(camX, camZ) : null;

    const useFwd = this.lastHasCameraFwd;
    const fx = this.lastCameraFwdX;
    const fz = this.lastCameraFwdZ;
    const out: Array<{ chunk: NearChunkRuntime; distSq: number }> = [];
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle' && chunk.satState !== 'overview') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      if (distSq <= maxDistSq) {
        // When the near LRU cache is full, never bake a distant chunk that cannot
        // legitimately displace the worst currently-ready chunk (stops thrashing loops).
        if (
          worstVictim &&
          !this.canNearCandidateEvictVictim(
            chunk.mesh.visible,
            distSq,
            worstVictim.chunk,
            worstVictim.distSq
          )
        ) {
          continue;
        }
        // Strongly prioritize chunks ahead of camera look direction (~80% forward bias);
        // penalize chunks strictly behind (>80m) so road-ahead chunks finish baking first
        const along = useFwd ? dx * fx + dz * fz : 0;
        const behindPenaltySq = useFwd && along < -(NEAR_CHUNK_HALF_DIAG_M + 80) ? 4.0 : 1.0;
        const fwdBonus = useFwd && along > 0 ? 0.65 : 1.0;
        out.push({ chunk, distSq: distSq * behindPenaltySq * fwdBonus });
      }
    }
    out.sort((a, b) => a.distSq - b.distSq);
    return out;
  }

  private enqueueRectTiles(
    spline: CourseSpline3D,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    zoom: number,
    outRequests: Array<{ key: string; url: string }>
  ): void {
    const range = this.collectTileBoundsForRect(spline, minX, minZ, maxX, maxZ, zoom);
    for (let tx = range.minTx; tx <= range.maxTx; tx++) {
      for (let ty = range.minTy; ty <= range.maxTy; ty++) {
        outRequests.push({
          key: `sat:${zoom}/${tx}/${ty}`,
          url: esriSatelliteUrl(zoom, tx, ty),
        });
      }
    }
  }

  private hasMissingPrimaryTiles(
    spline: CourseSpline3D,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    zoom: number
  ): boolean {
    const range = this.collectTileBoundsForRect(spline, minX, minZ, maxX, maxZ, zoom);
    for (let tx = range.minTx; tx <= range.maxTx; tx++) {
      for (let ty = range.minTy; ty <= range.maxTy; ty++) {
        if (!this.satTilePool.get(`sat:${zoom}/${tx}/${ty}`)) {
          return true;
        }
      }
    }
    return false;
  }

  private chooseFarChunkPrimaryZoom(
    spline: CourseSpline3D,
    chunk: FarChunkRuntime,
    distSq: number
  ): number {
    if (distSq <= 12000 * 12000) {
      const range13 = this.collectTileBoundsForRect(
        spline,
        chunk.originX,
        chunk.originZ,
        chunk.originX + FAR_CHUNK_SIZE_M,
        chunk.originZ + FAR_CHUNK_SIZE_M,
        FAR_SAT_LOCAL_ZOOM
      );
      const count13 =
        (range13.maxTx - range13.minTx + 1) * (range13.maxTy - range13.minTy + 1);
      if (count13 <= 16) {
        return FAR_SAT_LOCAL_ZOOM;
      }
    }
    return FAR_SAT_ZOOM;
  }

  private async processFarSatBatch(
    sessionToken: number,
    candidates: Array<{ chunk: FarChunkRuntime; distSq: number }>,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb
  ): Promise<void> {
    const batchCount = Math.min(FAR_SAT_BATCH_SIZE, candidates.length);
    const batch: Array<{ chunk: FarChunkRuntime; primaryZoom: number }> = [];
    const requests: Array<{ key: string; url: string }> = [];

    for (let i = 0; i < batchCount; i++) {
      const { chunk, distSq } = candidates[i];
      const primaryZoom = this.chooseFarChunkPrimaryZoom(spline, chunk, distSq);
      chunk.satState = 'baking';
      batch.push({ chunk, primaryZoom });
      this.enqueueRectTiles(
        spline,
        chunk.originX,
        chunk.originZ,
        chunk.originX + FAR_CHUNK_SIZE_M,
        chunk.originZ + FAR_CHUNK_SIZE_M,
        primaryZoom,
        requests
      );
    }

    let attachedAny = false;
    try {
      await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
      if (this.isSessionStale(sessionToken)) return;

      // Multi-zoom fallback fetch (Z=12 and Z=11) for any batch chunk where one or more primary tiles failed
      const fallbackReqs: Array<{ key: string; url: string }> = [];
      for (let i = 0; i < batch.length; i++) {
        const { chunk, primaryZoom } = batch[i];
        if (
          this.hasMissingPrimaryTiles(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + FAR_CHUNK_SIZE_M,
            chunk.originZ + FAR_CHUNK_SIZE_M,
            primaryZoom
          )
        ) {
          if (primaryZoom !== FAR_SAT_ZOOM) {
            this.enqueueRectTiles(
              spline,
              chunk.originX,
              chunk.originZ,
              chunk.originX + FAR_CHUNK_SIZE_M,
              chunk.originZ + FAR_CHUNK_SIZE_M,
              FAR_SAT_ZOOM,
              fallbackReqs
            );
          }
          this.enqueueRectTiles(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + FAR_CHUNK_SIZE_M,
            chunk.originZ + FAR_CHUNK_SIZE_M,
            FAR_SAT_FALLBACK_ZOOM,
            fallbackReqs
          );
        }
      }
      if (fallbackReqs.length > 0) {
        await this.satTilePool.fetchAll(fallbackReqs, () => this.isSessionStale(sessionToken));
        if (this.isSessionStale(sessionToken)) return;
      }

      for (let i = 0; i < batch.length; i++) {
        const slice = await this.waitForBakeBudget(sessionToken, true);
        if (!slice || this.isSessionStale(sessionToken)) return;
        const { chunk, primaryZoom } = batch[i];
        const dx = chunk.centerX - this.lastCameraX;
        const dz = chunk.centerZ - this.lastCameraZ;
        const distSq = dx * dx + dz * dz;
        // Abort stale far chunk if camera has moved well past streaming range
        if (distSq > FAR_SAT_STREAM_RADIUS_SQ * 1.44) {
          chunk.satState = chunk.satTexture ? 'ready' : 'idle';
          continue;
        }
        const rawFarTexSize =
          distSq <= FAR_SAT_LOCAL_RADIUS_SQ
            ? FAR_SAT_LOCAL_TEX_SIZE
            : FAR_SAT_DISTANT_TEX_SIZE;
        const texSize = Math.min(
          rawFarTexSize,
          getGraphicsPresetConfig(this.graphicsPreset).terrainSatMaxResFar
        );
        const baked = await this.bakeFarChunkSatelliteTextureAsync(
          sessionToken,
          slice,
          chunk,
          primaryZoom,
          FAR_SAT_FALLBACK_ZOOM,
          texSize,
          spline,
          stylization
        );
        if (this.isSessionStale(sessionToken)) {
          baked?.tex.dispose();
          return;
        }
        if (baked) {
          this.evictFarLruIfNeeded(FAR_SAT_LRU_CAPACITY - 1);
          const prevTex = chunk.satTexture;
          chunk.satTexture = baked.tex;
          chunk.satCanvas = baked.canvas;
          chunk.satPixels = baked.pixels;
          chunk.satPixelsDim = baked.pixelsDim;
          chunk.satState = 'ready';
          chunk.lastUsedTick = ++this.visTick;
          this.applyMaterialTextureState(chunk.material, baked.tex);
          if (prevTex && prevTex !== baked.tex) {
            prevTex.dispose();
          }
          await this.drapeTier2PreviewsAroundCameraAsync(
            sessionToken,
            this.lastCameraX,
            this.lastCameraZ,
            baked.slice
          );
          if (this.isSessionStale(sessionToken)) return;
          attachedAny = true;
        } else {
          chunk.satState = 'failed';
        }
        this.nextAllowedBakeTick = this.visTick + SAT_UPLOAD_FRAME_STRIDE;
      }
    } finally {
      // Never leave unbaked chunks stranded in 'baking' if aborted mid-batch
      for (let i = 0; i < batch.length; i++) {
        const c = batch[i].chunk;
        if (c.satState === 'baking') {
          c.satState = c.satTexture ? 'ready' : 'idle';
        }
      }
    }

    if (attachedAny && !this.isSessionStale(sessionToken)) {
      this.onTextureUpdated?.();
    }
  }

  private async processNearSatBatch(
    sessionToken: number,
    candidates: Array<{ chunk: NearChunkRuntime; distSq: number }>,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb
  ): Promise<void> {
    if (getGraphicsPresetConfig(this.graphicsPreset).terrainSatMaxResNear <= 0) {
      return;
    }
    const batchCount = Math.min(NEAR_SAT_BATCH_SIZE, candidates.length);
    const batch: Array<{ chunk: NearChunkRuntime; distSq: number }> = [];
    const requests: Array<{ key: string; url: string }> = [];

    for (let i = 0; i < batchCount; i++) {
      const { chunk, distSq } = candidates[i];
      chunk.satState = 'baking';
      batch.push({ chunk, distSq });
      this.enqueueRectTiles(
        spline,
        chunk.originX,
        chunk.originZ,
        chunk.originX + NEAR_CHUNK_SIZE_M,
        chunk.originZ + NEAR_CHUNK_SIZE_M,
        NEAR_SAT_ZOOM,
        requests
      );
    }

    let attachedAny = false;
    try {
      await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
      if (this.isSessionStale(sessionToken)) return;

      // Fetch Z=13 and Z=12 fallback tiles if any Z=14 tile in the chunk failed
      const fallbackReqs: Array<{ key: string; url: string }> = [];
      for (let i = 0; i < batch.length; i++) {
        const chunk = batch[i].chunk;
        if (
          this.hasMissingPrimaryTiles(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + NEAR_CHUNK_SIZE_M,
            chunk.originZ + NEAR_CHUNK_SIZE_M,
            NEAR_SAT_ZOOM
          )
        ) {
          this.enqueueRectTiles(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + NEAR_CHUNK_SIZE_M,
            chunk.originZ + NEAR_CHUNK_SIZE_M,
            NEAR_SAT_MID_FALLBACK_ZOOM,
            fallbackReqs
          );
          this.enqueueRectTiles(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + NEAR_CHUNK_SIZE_M,
            chunk.originZ + NEAR_CHUNK_SIZE_M,
            NEAR_SAT_FALLBACK_ZOOM,
            fallbackReqs
          );
        }
      }
      if (fallbackReqs.length > 0) {
        await this.satTilePool.fetchAll(fallbackReqs, () => this.isSessionStale(sessionToken));
        if (this.isSessionStale(sessionToken)) return;
      }

      for (let i = 0; i < batch.length; i++) {
        const slice = await this.waitForBakeBudget(sessionToken, true);
        if (!slice || this.isSessionStale(sessionToken)) return;
        const { chunk } = batch[i];
        const liveDx = chunk.centerX - this.lastCameraX;
        const liveDz = chunk.centerZ - this.lastCameraZ;
        const liveDistSq = liveDx * liveDx + liveDz * liveDz;
        // Abort stale near chunk immediately if camera has moved out of streaming range
        const extraLookaheadM =
          getGraphicsPresetConfig(this.graphicsPreset).extraSatLookaheadChunks * NEAR_CHUNK_SIZE_M;
        const abortStreamR = NEAR_SAT_STREAM_RADIUS_M + extraLookaheadM;
        if (liveDistSq > abortStreamR * abortStreamR * 1.44) {
          chunk.satState = chunk.satTexture ? 'overview' : 'idle';
          continue;
        }
        // Use 512x512 on High closest chunks (<= 1.2 km), 256x256 on Medium/distant, disabled (0) on Low
        const maxNearRes = getGraphicsPresetConfig(this.graphicsPreset).terrainSatMaxResNear;
        if (maxNearRes <= 0) {
          chunk.satState = chunk.satTexture ? 'overview' : 'idle';
          continue;
        }
        const rawNearTexSize =
          liveDistSq <= NEAR_SAT_HIGH_RES_RADIUS_SQ
            ? NEAR_SAT_TEX_SIZE
            : NEAR_SAT_DISTANT_TEX_SIZE;
        const texSize = Math.min(rawNearTexSize, maxNearRes);
        const lruCapPre = this.getNearSatLruCapacity();
        if (lruCapPre <= 0) {
          chunk.satState = chunk.satTexture ? 'overview' : 'idle';
          continue;
        }
        if (this.countReadyNearChunks() >= lruCapPre) {
          const worstPre = this.findWorstNearEvictionVictim();
          if (
            worstPre &&
            !this.canNearCandidateEvictVictim(
              chunk.mesh.visible,
              liveDistSq,
              worstPre.chunk,
              worstPre.distSq
            )
          ) {
            chunk.satState = chunk.satTexture ? 'overview' : 'idle';
            continue;
          }
        }
        const baked = await this.bakeNearChunkSatelliteTextureAsync(
          sessionToken,
          slice,
          chunk,
          NEAR_SAT_ZOOM,
          NEAR_SAT_FALLBACK_ZOOM,
          texSize,
          spline,
          stylization,
          this.activeSeed
        );
        if (this.isSessionStale(sessionToken)) {
          baked?.tex.dispose();
          return;
        }
        if (baked) {
          const lruCap = this.getNearSatLruCapacity();
          if (lruCap <= 0) {
            baked.tex.dispose();
            chunk.satState = chunk.satTexture ? 'overview' : 'idle';
            continue;
          }
          // Re-check against the live camera position before evicting a closer ready chunk
          const postDx = chunk.centerX - this.lastCameraX;
          const postDz = chunk.centerZ - this.lastCameraZ;
          const postDistSq = postDx * postDx + postDz * postDz;
          if (this.countReadyNearChunks() >= lruCap) {
            const worstPost = this.findWorstNearEvictionVictim();
            if (
              worstPost &&
              !this.canNearCandidateEvictVictim(
                chunk.mesh.visible,
                postDistSq,
                worstPost.chunk,
                worstPost.distSq
              )
            ) {
              baked.tex.dispose();
              chunk.satState = chunk.satTexture ? 'overview' : 'idle';
              continue;
            }
          }
          const evictedVisible = this.evictNearLruIfNeeded(lruCap - 1);
          const prevTex = chunk.satTexture;
          chunk.satTexture = baked.tex;
          chunk.satState = 'ready';
          chunk.lastUsedTick = ++this.visTick;
          this.applyMaterialTextureState(chunk.material, baked.tex);
          if (prevTex && prevTex !== baked.tex) {
            prevTex.dispose();
          }
          if (evictedVisible) {
            await this.drapeTier2PreviewsAroundCameraAsync(
              sessionToken,
              this.lastCameraX,
              this.lastCameraZ,
              baked.slice
            );
            if (this.isSessionStale(sessionToken)) return;
          }
          attachedAny = true;
        } else {
          chunk.satState = 'failed';
          if (!chunk.satTexture) {
            this.applyMaterialTextureState(chunk.material, null);
          }
        }
        this.nextAllowedBakeTick = this.visTick + SAT_UPLOAD_FRAME_STRIDE;
      }
    } finally {
      // Never leave unbaked chunks stranded in 'baking' if aborted mid-batch
      for (let i = 0; i < batch.length; i++) {
        const c = batch[i].chunk;
        if (c.satState === 'baking') {
          c.satState = c.satTexture ? 'overview' : 'idle';
        }
      }
    }

    if (attachedAny && !this.isSessionStale(sessionToken)) {
      this.onTextureUpdated?.();
    }
  }

  private async awaitCancellableWait(handle: CancellableWaitHandle): Promise<IdleSliceWaitResult> {
    this.cancelPendingBakeWait();
    this.activeBakeWaitCancel = handle.cancel;
    try {
      return await handle.promise;
    } finally {
      if (this.activeBakeWaitCancel === handle.cancel) {
        this.activeBakeWaitCancel = null;
      }
    }
  }

  /**
   * Acquires a strictly bounded <= 4 ms idle bake slice:
   * - Respects IdleDeadline.timeRemaining() (reserving >= 2 ms headroom; skips tight frames)
   * - Enforces SAT_UPLOAD_FRAME_STRIDE between chunks when `requireStride === true`
   * - Skips baking on any frame where the previous rendered frame exceeded 16 ms
   * - Cancels cleanly on dispose/session reset with at most one pending callback at a time
   */
  private async waitForBakeBudget(
    sessionToken: number,
    requireStride = true
  ): Promise<BakeSliceBudget | null> {
    let strideWaits = 0;
    let highLoadSkips = 0;

    while (!this.isSessionStale(sessionToken) && this.satelliteOverlayEnabled) {
      const res = await this.awaitCancellableWait(scheduleIdleOrAnimationFrame());
      if (res.cancelled || this.isSessionStale(sessionToken) || !this.satelliteOverlayEnabled) {
        return null;
      }

      const nowMs = getNowMs();
      const isActivelyRendering =
        this.lastVisUpdateMs > 0 && nowMs - this.lastVisUpdateMs <= BAKE_ACTIVE_RENDER_WINDOW_MS;

      if (
        requireStride &&
        isActivelyRendering &&
        this.visTick < this.nextAllowedBakeTick &&
        strideWaits < 12
      ) {
        strideWaits++;
        const nextFrameRes = await this.awaitCancellableWait(scheduleNextFrameDelay());
        if (nextFrameRes.cancelled) return null;
        continue;
      }

      // Never ambush active frames when idle callback timed out or reported < 2 ms remaining
      if (
        isActivelyRendering &&
        (res.didTimeout ||
          (res.timeRemainingMs !== null && res.timeRemainingMs < BAKE_MIN_ACTIVE_IDLE_MS))
      ) {
        const nextFrameRes = await this.awaitCancellableWait(scheduleNextFrameDelay());
        if (nextFrameRes.cancelled) return null;
        continue;
      }

      const prevFrameHighLoad =
        isActivelyRendering &&
        this.lastFrameDurationTick >= 0 &&
        this.lastFrameDurationMs > BAKE_HIGH_LOAD_FRAME_THRESHOLD_MS &&
        this.lastFrameDurationTick >= this.visTick - 1;

      if (prevFrameHighLoad) {
        // Never pile background baking onto a slow (>16 ms) frame; defer to a subsequent frame.
        // Only allow a tiny 2 ms escape slice after prolonged skipping if the browser reports >= 8 ms idle slack.
        const hasAmpleIdleSlack =
          !res.didTimeout && res.timeRemainingMs !== null && res.timeRemainingMs >= 8.0;
        if (highLoadSkips < 12 || !hasAmpleIdleSlack) {
          highLoadSkips++;
          const nextFrameRes = await this.awaitCancellableWait(scheduleNextFrameDelay());
          if (nextFrameRes.cancelled) return null;
          continue;
        }
        const startMs = getNowMs();
        const escapeBudgetMs = 2.0;
        return { startMs, deadlineMs: startMs + escapeBudgetMs, budgetMs: escapeBudgetMs };
      }

      const budgetMs = computeBakeSliceBudgetMs(res.timeRemainingMs, res.didTimeout);
      if (budgetMs <= 0) {
        // Not enough idle time left in this frame; wait until the next animation frame
        const nextFrameRes = await this.awaitCancellableWait(scheduleNextFrameDelay());
        if (nextFrameRes.cancelled) return null;
        continue;
      }

      const startMs = getNowMs();
      return {
        startMs,
        deadlineMs: startMs + budgetMs,
        budgetMs,
      };
    }

    return null;
  }

  /**
   * Picks the best ready Tier 1 chunk to evict, strictly protecting the inner 3.5 km zone
   * and preferring non-visible and farthest-from-camera chunks first.
   */
  private findWorstNearEvictionVictim(
    camX: number = this.lastCameraX,
    camZ: number = this.lastCameraZ
  ): { chunk: NearChunkRuntime; distSq: number } | null {
    let victim: NearChunkRuntime | null = null;
    let victimTier = -1;
    let victimDistSq = -1;
    let victimTick = Infinity;

    for (let i = 0; i < this.nearChunksList.length; i++) {
      const c = this.nearChunksList[i];
      if (c.satState !== 'ready') continue;
      const dx = c.centerX - camX;
      const dz = c.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      const inProtectZone = distSq <= NEAR_SAT_PROTECT_RADIUS_SQ;
      const isVisible = c.mesh.visible;

      // Higher tier = evict first:
      // 3: outside 3.5km & not visible
      // 2: outside 3.5km & visible
      // 1: inside 3.5km & not visible
      // 0: inside 3.5km & visible
      const tier = (inProtectZone ? 0 : 2) + (isVisible ? 0 : 1);

      const better =
        tier > victimTier ||
        (tier === victimTier &&
          (distSq > victimDistSq + 1 ||
            (Math.abs(distSq - victimDistSq) <= 1 && c.lastUsedTick < victimTick)));
      if (better) {
        victim = c;
        victimTier = tier;
        victimDistSq = distSq;
        victimTick = c.lastUsedTick;
      }
    }

    return victim ? { chunk: victim, distSq: victimDistSq } : null;
  }

  /**
   * Admission gate preventing distant Tier 1 candidates from displacing closer or
   * protected chunks and causing LRU thrashing loops.
   */
  private canNearCandidateEvictVictim(
    candidateVisible: boolean,
    candidateDistSq: number,
    victim: NearChunkRuntime,
    victimDistSq: number
  ): boolean {
    const victimProtected = victimDistSq <= NEAR_SAT_PROTECT_RADIUS_SQ;
    const candidateProtected = candidateDistSq <= NEAR_SAT_PROTECT_RADIUS_SQ;
    if (victimProtected && !candidateProtected) return false;

    const candDist = Math.sqrt(candidateDistSq);
    const victDist = Math.sqrt(victimDistSq);

    if (victimProtected && candidateProtected) {
      if (candidateVisible && !victim.mesh.visible) return true;
      return victDist > candDist + NEAR_SAT_EVICT_HYSTERESIS_M * 0.5;
    }

    // Both outside protected 3.5 km zone
    if (!victim.mesh.visible && candidateVisible) return true;
    return victDist > candDist + NEAR_SAT_EVICT_HYSTERESIS_M;
  }

  private evictNearLruIfNeeded(maxKeep: number): boolean {
    let readyCount = this.countReadyNearChunks();
    let evictedIdleVisible = false;
    while (readyCount > maxKeep) {
      const picked = this.findWorstNearEvictionVictim();
      if (!picked) break;
      const victim = picked.chunk;
      const oldTex = victim.satTexture;

      // Immediately downgrade to a Tier 2 preview synchronously so evicted chunks never
      // flash to raw vertex colors or trigger a map/nomap shader recompile.
      const preview = this.satelliteOverlayEnabled
        ? this.createTier2PreviewTexture(victim)
        : null;
      if (preview) {
        victim.satTexture = preview.tex;
        victim.satState = 'overview';
        this.applyMaterialTextureState(victim.material, preview.tex);
        oldTex?.dispose();
      } else {
        victim.satTexture = null;
        victim.satState = 'idle';
        this.applyMaterialTextureState(victim.material, null);
        oldTex?.dispose();

        if (picked.distSq <= NEAR_CHUNK_CULL_RADIUS_SQ) {
          evictedIdleVisible = true;
        }
      }
      readyCount--;
    }
    return evictedIdleVisible;
  }

  private evictFarLruIfNeeded(maxKeep: number): void {
    let readyCount = this.countReadyFarChunks();
    while (readyCount > maxKeep) {
      let victim: FarChunkRuntime | null = null;
      let victimScore = Infinity;
      for (let i = 0; i < this.farChunksList.length; i++) {
        const fc = this.farChunksList[i];
        if (fc.satState !== 'ready') continue;
        const dx = fc.centerX - this.lastCameraX;
        const dz = fc.centerZ - this.lastCameraZ;
        const inActiveZone = dx * dx + dz * dz <= FAR_SAT_STREAM_RADIUS_SQ;
        const score = (inActiveZone ? 1e12 : 0) + fc.lastUsedTick;
        if (score < victimScore) {
          victimScore = score;
          victim = fc;
        }
      }
      if (!victim) break;
      const oldTex = victim.satTexture;
      victim.satTexture = null;
      victim.satCanvas = null;
      victim.satPixels = null;
      victim.satPixelsDim = 0;
      victim.satState = 'idle';
      this.applyMaterialTextureState(victim.material, null);
      oldTex?.dispose();
      readyCount--;
    }
  }

  private createTier2PreviewTexture(
    chunk: NearChunkRuntime
  ): { tex: THREE.CanvasTexture; isStraddler: boolean } | null {
    const invFarSpan = 1 / FAR_CHUNK_SIZE_M;
    const repeatUV = NEAR_CHUNK_SIZE_M * invFarSpan;
    const x0 = chunk.originX;
    const x1 = x0 + NEAR_CHUNK_SIZE_M;
    const z0 = chunk.originZ;
    const z1 = z0 + NEAR_CHUNK_SIZE_M;
    const fcx0 = Math.floor(x0 / FAR_CHUNK_SIZE_M);
    const fcx1 = Math.floor((x1 - 1) / FAR_CHUNK_SIZE_M);
    const fcz0 = Math.floor(z0 / FAR_CHUNK_SIZE_M);
    const fcz1 = Math.floor((z1 - 1) / FAR_CHUNK_SIZE_M);

    if (fcx0 === fcx1 && fcz0 === fcz1) {
      const fc = this.farChunkMap.get(packChunkKey(fcx0, fcz0));
      if (!fc || !fc.satTexture) return null;
      const previewTex = fc.satTexture.clone() as THREE.CanvasTexture;
      previewTex.colorSpace = THREE.SRGBColorSpace;
      previewTex.wrapS = THREE.ClampToEdgeWrapping;
      previewTex.wrapT = THREE.ClampToEdgeWrapping;
      previewTex.repeat.set(repeatUV, repeatUV);
      previewTex.offset.set(
        (x0 - fc.originX) * invFarSpan,
        1 - (z1 - fc.originZ) * invFarSpan
      );
      applyTerrainTextureFiltering(previewTex, this.maxAnisotropy);
      return { tex: previewTex, isStraddler: false };
    }

    if (typeof document === 'undefined') return null;

    // Boundary straddler: verify overlapping Tier 2 chunks have baked canvases before compositing 64x64 preview
    for (let fx = fcx0; fx <= fcx1; fx++) {
      for (let fz = fcz0; fz <= fcz1; fz++) {
        const fc = this.farChunkMap.get(packChunkKey(fx, fz));
        if (!fc || !fc.satCanvas) return null;
      }
    }

    const miniSize = 64;
    const miniCanvas = document.createElement('canvas');
    miniCanvas.width = miniSize;
    miniCanvas.height = miniSize;
    const ctx = miniCanvas.getContext('2d');
    if (!ctx) return null;

    for (let fx = fcx0; fx <= fcx1; fx++) {
      for (let fz = fcz0; fz <= fcz1; fz++) {
        const fc = this.farChunkMap.get(packChunkKey(fx, fz))!;
        const farCanvas = fc.satCanvas!;
        const ix0 = Math.max(x0, fc.originX);
        const ix1 = Math.min(x1, fc.originX + FAR_CHUNK_SIZE_M);
        const iz0 = Math.max(z0, fc.originZ);
        const iz1 = Math.min(z1, fc.originZ + FAR_CHUNK_SIZE_M);
        if (ix1 <= ix0 || iz1 <= iz0) continue;

        const sx = ((ix0 - fc.originX) / FAR_CHUNK_SIZE_M) * farCanvas.width;
        const sy = ((iz0 - fc.originZ) / FAR_CHUNK_SIZE_M) * farCanvas.height;
        const sw = Math.max(1, ((ix1 - ix0) / FAR_CHUNK_SIZE_M) * farCanvas.width);
        const sh = Math.max(1, ((iz1 - iz0) / FAR_CHUNK_SIZE_M) * farCanvas.height);

        const dxP = ((ix0 - x0) / NEAR_CHUNK_SIZE_M) * miniSize;
        const dyP = ((iz0 - z0) / NEAR_CHUNK_SIZE_M) * miniSize;
        const dw = Math.max(1, ((ix1 - ix0) / NEAR_CHUNK_SIZE_M) * miniSize);
        const dh = Math.max(1, ((iz1 - iz0) / NEAR_CHUNK_SIZE_M) * miniSize);
        ctx.drawImage(farCanvas, sx, sy, sw, sh, dxP, dyP, dw, dh);
      }
    }

    const previewTex = new THREE.CanvasTexture(miniCanvas);
    previewTex.colorSpace = THREE.SRGBColorSpace;
    previewTex.wrapS = THREE.ClampToEdgeWrapping;
    previewTex.wrapT = THREE.ClampToEdgeWrapping;
    previewTex.generateMipmaps = true;
    applyTerrainTextureFiltering(previewTex, this.maxAnisotropy);
    return { tex: previewTex, isStraddler: true };
  }

  /**
   * Drapes instant UV-cropped previews from ready 6km x 6km Tier 2 chunks onto overlapping idle
   * Tier 1 chunks within preview range (compositing boundary straddlers into a compact 64x64 preview),
   * yielding via `waitForBakeBudget` whenever the <= 4 ms slice budget expires.
   */
  private async drapeTier2PreviewsAroundCameraAsync(
    sessionToken: number,
    camX: number,
    camZ: number,
    initialSlice: BakeSliceBudget
  ): Promise<void> {
    let slice: BakeSliceBudget | null = initialSlice;
    let previewsInSlice = 0;
    let straddlersInSlice = 0;

    for (let i = 0; i < this.nearChunksList.length; i++) {
      if (this.isSessionStale(sessionToken) || !this.satelliteOverlayEnabled) return;
      if (
        !slice ||
        isBakeSliceExhausted(slice) ||
        previewsInSlice >= BAKE_MAX_PREVIEWS_PER_SLICE ||
        straddlersInSlice >= BAKE_MAX_STRADDLERS_PER_SLICE
      ) {
        slice = await this.waitForBakeBudget(sessionToken, false);
        if (!slice || this.isSessionStale(sessionToken)) return;
        previewsInSlice = 0;
        straddlersInSlice = 0;
      }

      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      if (dx * dx + dz * dz > NEAR_SAT_PREVIEW_RADIUS_SQ) continue;

      const built = this.createTier2PreviewTexture(chunk);
      if (!built) continue;
      const prevTex = chunk.satTexture;
      chunk.satTexture = built.tex;
      chunk.satState = 'overview';
      this.applyMaterialTextureState(chunk.material, built.tex);
      if (prevTex && prevTex !== built.tex) prevTex.dispose();
      previewsInSlice++;
      if (built.isStraddler) straddlersInSlice++;
    }
  }

  private sampleActiveFarGridRgb255(
    wx: number,
    wz: number,
    outRgb: [number, number, number]
  ): boolean {
    const fg = this.activeFarGrid;
    if (!fg || !fg.rgb || fg.cols < 2 || fg.rows < 2) return false;
    const spanX = (fg.cols - 1) * fg.stepM;
    const spanZ = (fg.rows - 1) * fg.stepM;
    if (wx < fg.minX || wx > fg.minX + spanX || wz < fg.minZ || wz > fg.minZ + spanZ) {
      return false;
    }
    const gx = clamp((wx - fg.minX) / fg.stepM, 0, fg.cols - 1.0001);
    const gz = clamp((wz - fg.minZ) / fg.stepM, 0, fg.rows - 1.0001);
    const c0 = Math.floor(gx);
    const r0 = Math.floor(gz);
    const c1 = Math.min(fg.cols - 1, c0 + 1);
    const r1 = Math.min(fg.rows - 1, r0 + 1);
    const fx = gx - c0;
    const fz = gz - r0;
    const rgb = fg.rgb;
    const i00 = (r0 * fg.cols + c0) * 3;
    const i10 = (r0 * fg.cols + c1) * 3;
    const i01 = (r1 * fg.cols + c0) * 3;
    const i11 = (r1 * fg.cols + c1) * 3;
    for (let ch = 0; ch < 3; ch++) {
      const top = rgb[i00 + ch] + (rgb[i10 + ch] - rgb[i00 + ch]) * fx;
      const bot = rgb[i01 + ch] + (rgb[i11 + ch] - rgb[i01 + ch]) * fx;
      outRgb[ch] = top + (bot - top) * fz;
    }
    return true;
  }

  /**
   * Time-sliced hardware-accelerated Canvas 2D satellite compositor:
   * - Skips redundant lower-zoom fallback layers when primary tiles cover the full chunk
   * - Subdivides filtered ctx.drawImage() calls and biome/micro-grain passes across <= 4 ms slices
   */
  private async compositeTilesOntoChunkCanvasAsync(
    sessionToken: number,
    initialSlice: BakeSliceBudget,
    ctx: CanvasRenderingContext2D,
    texSize: number,
    originX: number,
    originZ: number,
    chunkSizeM: number,
    zoomLayersLowToHigh: number[],
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb
  ): Promise<{ drawnTiles: number; slice: BakeSliceBudget } | null> {
    const baseR = Math.round(clamp(stylization.midR, 0, 1) * 255);
    const baseG = Math.round(clamp(stylization.midG, 0, 1) * 255);
    const baseB = Math.round(clamp(stylization.midB, 0, 1) * 255);
    const biomeFill = `rgb(${baseR},${baseG},${baseB})`;

    const cTL = spline.localXZToLatLon(originX, originZ);
    const cBR = spline.localXZToLatLon(originX + chunkSizeM, originZ + chunkSizeM);

    // Pre-collect flat draw operations so we can yield cleanly inside the tile draw loop
    const drawOps: Array<{
      img: CanvasImageSource;
      dx: number;
      dy: number;
      dw: number;
      dh: number;
    }> = [];

    for (let layerIdx = 0; layerIdx < zoomLayersLowToHigh.length; layerIdx++) {
      const zoom = zoomLayersLowToHigh[layerIdx];
      const tl = latLonToWorldTileCoords(cTL.lat, cTL.lon, zoom);
      const br = latLonToWorldTileCoords(cBR.lat, cBR.lon, zoom);
      const spanX = br.xFloat - tl.xFloat;
      const spanY = br.yFloat - tl.yFloat;
      if (Math.abs(spanX) < 1e-9 || Math.abs(spanY) < 1e-9) continue;

      const minTx = Math.floor(Math.min(tl.xFloat, br.xFloat));
      const maxTx = Math.floor(Math.max(tl.xFloat, br.xFloat));
      const minTy = Math.floor(Math.min(tl.yFloat, br.yFloat));
      const maxTy = Math.floor(Math.max(tl.yFloat, br.yFloat));
      const n = 1 << zoom;

      for (let tx = minTx; tx <= maxTx; tx++) {
        const wrappedTx = ((tx % n) + n) % n;
        for (let ty = minTy; ty <= maxTy; ty++) {
          if (ty < 0 || ty >= n) continue;
          const img = this.satTilePool.get(`sat:${zoom}/${wrappedTx}/${ty}`);
          if (!img) continue;

          const x0 = ((tx - tl.xFloat) / spanX) * texSize;
          const y0 = ((ty - tl.yFloat) / spanY) * texSize;
          const x1 = ((tx + 1 - tl.xFloat) / spanX) * texSize;
          const y1 = ((ty + 1 - tl.yFloat) / spanY) * texSize;

          drawOps.push({
            img,
            dx: Math.min(x0, x1) - 0.5,
            dy: Math.min(y0, y1) - 0.5,
            dw: Math.abs(x1 - x0) + 1.0,
            dh: Math.abs(y1 - y0) + 1.0,
          });
        }
      }
    }

    if (drawOps.length === 0) {
      return { drawnTiles: 0, slice: initialSlice };
    }

    let slice: BakeSliceBudget | null = initialSlice;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.filter = 'none';
    ctx.fillStyle = biomeFill;
    ctx.fillRect(0, 0, texSize, texSize);

    ctx.imageSmoothingEnabled = true;
    ctx.filter = SAT_CANVAS_FILTER;

    let tilesDrawnInSlice = 0;
    for (let i = 0; i < drawOps.length; i++) {
      if (
        tilesDrawnInSlice > 0 &&
        (tilesDrawnInSlice >= BAKE_MAX_FILTERED_TILES_PER_SLICE || isBakeSliceExhausted(slice))
      ) {
        ctx.filter = 'none';
        slice = await this.waitForBakeBudget(sessionToken, false);
        if (!slice || this.isSessionStale(sessionToken)) return null;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.imageSmoothingEnabled = true;
        ctx.filter = SAT_CANVAS_FILTER;
        tilesDrawnInSlice = 0;
      }

      const op = drawOps[i];
      ctx.drawImage(op.img, op.dx, op.dy, op.dw, op.dh);
      tilesDrawnInSlice++;
    }

    ctx.filter = 'none';

    if (isBakeSliceExhausted(slice)) {
      slice = await this.waitForBakeBudget(sessionToken, false);
      if (!slice || this.isSessionStale(sessionToken)) return null;
    }

    // Subtle biome harmony veil so satellite hills unify with low-poly vegetation & fog
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = SAT_BIOME_TINT_ALPHA;
    ctx.fillStyle = biomeFill;
    ctx.fillRect(0, 0, texSize, texSize);

    if (isBakeSliceExhausted(slice)) {
      slice = await this.waitForBakeBudget(sessionToken, false);
      if (!slice || this.isSessionStale(sessionToken)) return null;
    }

    // Pre-baked repeatable 64x64 earthy micro-grain pattern
    const grainCanvas = getSharedMicroGrainCanvas();
    if (grainCanvas) {
      const pattern = ctx.createPattern(grainCanvas, 'repeat');
      if (pattern) {
        ctx.globalCompositeOperation = 'soft-light';
        ctx.globalAlpha = SAT_MICRO_GRAIN_ALPHA;
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, texSize, texSize);
      }
    }

    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    return { drawnTiles: drawOps.length, slice };
  }

  /**
   * Time-sliced pure 2D canvas vector ghost-road eraser run ONLY on Tier 1 near chunks with
   * `hasRoadNearby === true`. Completely avoids `getImageData` / `putImageData` GPU pipeline
   * readback stalls by stroking feathered verge-grass and gravel-shoulder bands directly over
   * the road spline segments overlapping the chunk.
   */
  private async applyGhostRoadMaskToNearCanvasAsync(
    sessionToken: number,
    initialSlice: BakeSliceBudget,
    ctx: CanvasRenderingContext2D,
    texSize: number,
    chunk: NearChunkRuntime,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb,
    seed: number
  ): Promise<BakeSliceBudget | null> {
    const pixelSizeM = NEAR_CHUNK_SIZE_M / Math.max(1, texSize - 1);
    const invPixelSizeM = 1 / pixelSizeM;
    const minX = chunk.originX;
    const minZ = chunk.originZ;
    const maxX = minX + NEAR_CHUNK_SIZE_M;
    const maxZ = minZ + NEAR_CHUNK_SIZE_M;
    const padM = GHOST_ROAD_ERASE_OUTER_M + 2.0;

    const segs: number[] = [];
    spline.forEachRoadSegmentInRect(
      minX - padM,
      minZ - padM,
      maxX + padM,
      maxZ + padM,
      (ax, az, bx, bz) => {
        segs.push(
          (ax - minX) * invPixelSizeM,
          (az - minZ) * invPixelSizeM,
          (bx - minX) * invPixelSizeM,
          (bz - minZ) * invPixelSizeM
        );
      }
    );

    const overlappingBulbs = spline.turnaroundBulbs.filter(
      (b) =>
        b.x + b.radiusM + padM >= minX &&
        b.x - b.radiusM - padM <= maxX &&
        b.z + b.radiusM + padM >= minZ &&
        b.z - b.radiusM - padM <= maxZ
    );
    const overlappingJuncs = spline.roadJunctions.filter(
      (j) =>
        j.x + j.radiusM + padM >= minX &&
        j.x - j.radiusM - padM <= maxX &&
        j.z + j.radiusM + padM >= minZ &&
        j.z - j.radiusM - padM <= maxZ
    );

    if (segs.length === 0 && overlappingBulbs.length === 0 && overlappingJuncs.length === 0) {
      return initialSlice;
    }

    let slice: BakeSliceBudget | null = initialSlice;
    if (isBakeSliceExhausted(slice)) {
      slice = await this.waitForBakeBudget(sessionToken, false);
      if (!slice || this.isSessionStale(sessionToken)) return null;
    }

    const noise = 0.96 + hash2D(Math.floor(minX * 0.02), Math.floor(minZ * 0.02), seed + 2113) * 0.08;
    const grassR = Math.round(clamp(stylization.vergeGrassR * noise, 0, 1) * 255);
    const grassG = Math.round(clamp(stylization.vergeGrassG * noise, 0, 1) * 255);
    const grassB = Math.round(clamp(stylization.vergeGrassB * noise, 0, 1) * 255);
    const gravelR = Math.round(clamp(stylization.vergeGravelR * noise, 0, 1) * 255);
    const gravelG = Math.round(clamp(stylization.vergeGravelG * noise, 0, 1) * 255);
    const gravelB = Math.round(clamp(stylization.vergeGravelB * noise, 0, 1) * 255);

    const grassColor = `rgb(${grassR}, ${grassG}, ${grassB})`;
    const gravelColor = `rgb(${gravelR}, ${gravelG}, ${gravelB})`;

    const passes: ReadonlyArray<{ radiusM: number; alpha: number; color: string }> = [
      { radiusM: GHOST_ROAD_ERASE_OUTER_M, alpha: 0.36, color: grassColor },
      { radiusM: GHOST_ROAD_ERASE_INNER_M + 2.0, alpha: 0.72, color: grassColor },
      { radiusM: 4.2, alpha: 1.0, color: gravelColor },
    ];

    ctx.save();
    try {
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const CHUNK_STRIDE_FLOATS = 64 * 4;
      for (let p = 0; p < passes.length; p++) {
        if (isBakeSliceExhausted(slice)) {
          slice = await this.waitForBakeBudget(sessionToken, false);
          if (!slice || this.isSessionStale(sessionToken)) return null;
        }
        const pass = passes[p];
        ctx.globalAlpha = pass.alpha;
        ctx.strokeStyle = pass.color;
        ctx.fillStyle = pass.color;
        ctx.lineWidth = Math.max(1, (pass.radiusM * 2) * invPixelSizeM);

        for (let s = 0; s < segs.length; s += CHUNK_STRIDE_FLOATS) {
          if (s > 0 && isBakeSliceExhausted(slice)) {
            slice = await this.waitForBakeBudget(sessionToken, false);
            if (!slice || this.isSessionStale(sessionToken)) return null;
          }
          const end = Math.min(segs.length, s + CHUNK_STRIDE_FLOATS);
          ctx.beginPath();
          for (let k = s; k < end; k += 4) {
            ctx.moveTo(segs[k], segs[k + 1]);
            ctx.lineTo(segs[k + 2], segs[k + 3]);
          }
          ctx.stroke();
        }

        for (let b = 0; b < overlappingBulbs.length; b++) {
          const bulb = overlappingBulbs[b];
          const px = (bulb.x - minX) * invPixelSizeM;
          const pz = (bulb.z - minZ) * invPixelSizeM;
          const pr = Math.max(1, (bulb.radiusM * 0.65 + pass.radiusM) * invPixelSizeM);
          ctx.beginPath();
          ctx.arc(px, pz, pr, 0, Math.PI * 2);
          ctx.fill();
        }

        for (let j = 0; j < overlappingJuncs.length; j++) {
          const junc = overlappingJuncs[j];
          const px = (junc.x - minX) * invPixelSizeM;
          const pz = (junc.z - minZ) * invPixelSizeM;
          const pr = Math.max(1, (junc.radiusM * 0.45 + pass.radiusM) * invPixelSizeM);
          ctx.beginPath();
          ctx.arc(px, pz, pr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } finally {
      ctx.restore();
    }

    return slice;
  }

  /**
   * Downsamples a baked Tier 2 satellite canvas into a tiny 64x64 CPU-backed scratch canvas
   * (`willReadFrequently: true`) for fast ground-cover sampling without a 1 MB GPU readback stall.
   */
  private extractDownsampledFarCoverPixels(
    sourceCanvas: HTMLCanvasElement
  ): { pixels: Uint8ClampedArray; pixelsDim: number } | null {
    if (typeof document === 'undefined') return null;
    if (!this.farCoverScratchCanvas || !this.farCoverScratchCtx) {
      const c = document.createElement('canvas');
      c.width = FAR_COVER_SAMPLE_DIM;
      c.height = FAR_COVER_SAMPLE_DIM;
      const scratchCtx = c.getContext('2d', { willReadFrequently: true });
      if (!scratchCtx) return null;
      this.farCoverScratchCanvas = c;
      this.farCoverScratchCtx = scratchCtx;
    }
    try {
      const scratchCtx = this.farCoverScratchCtx;
      scratchCtx.clearRect(0, 0, FAR_COVER_SAMPLE_DIM, FAR_COVER_SAMPLE_DIM);
      scratchCtx.drawImage(sourceCanvas, 0, 0, FAR_COVER_SAMPLE_DIM, FAR_COVER_SAMPLE_DIM);
      const data = scratchCtx.getImageData(
        0,
        0,
        FAR_COVER_SAMPLE_DIM,
        FAR_COVER_SAMPLE_DIM
      ).data;
      return {
        pixels: new Uint8ClampedArray(data),
        pixelsDim: FAR_COVER_SAMPLE_DIM,
      };
    } catch {
      return null;
    }
  }

  /**
   * Time-sliced ESRI CanvasTexture baker for a 6km x 6km Tier 2 chunk (512x512 local, 256x256 extended).
   */
  private async bakeFarChunkSatelliteTextureAsync(
    sessionToken: number,
    initialSlice: BakeSliceBudget,
    chunk: FarChunkRuntime,
    primaryZoom: number,
    fallbackZoom: number,
    texSize: number,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb
  ): Promise<{
    tex: THREE.CanvasTexture;
    canvas: HTMLCanvasElement;
    pixels: Uint8ClampedArray | null;
    pixelsDim: number;
    slice: BakeSliceBudget;
  } | null> {
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const missingPrimary = this.hasMissingPrimaryTiles(
      spline,
      chunk.originX,
      chunk.originZ,
      chunk.originX + FAR_CHUNK_SIZE_M,
      chunk.originZ + FAR_CHUNK_SIZE_M,
      primaryZoom
    );
    const layers: number[] = [];
    if (missingPrimary) {
      if (fallbackZoom !== primaryZoom) layers.push(fallbackZoom);
      if (primaryZoom !== FAR_SAT_ZOOM && fallbackZoom !== FAR_SAT_ZOOM) layers.push(FAR_SAT_ZOOM);
    }
    layers.push(primaryZoom);

    const comp = await this.compositeTilesOntoChunkCanvasAsync(
      sessionToken,
      initialSlice,
      ctx,
      texSize,
      chunk.originX,
      chunk.originZ,
      FAR_CHUNK_SIZE_M,
      layers,
      spline,
      stylization
    );
    if (!comp || comp.drawnTiles === 0 || this.isSessionStale(sessionToken)) return null;

    let slice: BakeSliceBudget | null = comp.slice;
    if (isBakeSliceExhausted(slice)) {
      slice = await this.waitForBakeBudget(sessionToken, false);
      if (!slice || this.isSessionStale(sessionToken)) return null;
    }

    const coverSample = this.extractDownsampledFarCoverPixels(canvas);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    applyTerrainTextureFiltering(tex, this.maxAnisotropy);
    return {
      tex,
      canvas,
      pixels: coverSample ? coverSample.pixels : null,
      pixelsDim: coverSample ? coverSample.pixelsDim : 0,
      slice,
    };
  }

  /**
   * Time-sliced ESRI CanvasTexture baker for a 480m x 480m Tier 1 near chunk
   * (512x512 within 1.2km of camera, 256x256 beyond 1.2km; per-block ghost-road mask only if near road).
   */
  private async bakeNearChunkSatelliteTextureAsync(
    sessionToken: number,
    initialSlice: BakeSliceBudget,
    chunk: NearChunkRuntime,
    primaryZoom: number,
    fallbackZoom: number,
    texSize: number,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb,
    seed: number
  ): Promise<{ tex: THREE.CanvasTexture; slice: BakeSliceBudget } | null> {
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const missingPrimary = this.hasMissingPrimaryTiles(
      spline,
      chunk.originX,
      chunk.originZ,
      chunk.originX + NEAR_CHUNK_SIZE_M,
      chunk.originZ + NEAR_CHUNK_SIZE_M,
      primaryZoom
    );
    const layers = missingPrimary
      ? [FAR_SAT_FALLBACK_ZOOM, fallbackZoom, NEAR_SAT_MID_FALLBACK_ZOOM, primaryZoom]
      : [primaryZoom];

    const comp = await this.compositeTilesOntoChunkCanvasAsync(
      sessionToken,
      initialSlice,
      ctx,
      texSize,
      chunk.originX,
      chunk.originZ,
      NEAR_CHUNK_SIZE_M,
      layers,
      spline,
      stylization
    );
    if (!comp || comp.drawnTiles === 0 || this.isSessionStale(sessionToken)) return null;

    let slice: BakeSliceBudget | null = comp.slice;
    if (chunk.hasRoadNearby) {
      slice = await this.applyGhostRoadMaskToNearCanvasAsync(
        sessionToken,
        slice,
        ctx,
        texSize,
        chunk,
        spline,
        stylization,
        seed
      );
      if (!slice || this.isSessionStale(sessionToken)) return null;
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    applyTerrainTextureFiltering(tex, this.maxAnisotropy);
    return { tex, slice };
  }

  private buildSyntheticDataset(
    spline: CourseSpline3D,
    course: CourseRoute,
    palette: BiomeTerrainPalette,
    seed: number
  ): DemTerrainDataset {
    const chunkCoords = collectCorridorChunksWithWings(spline, NEAR_CHUNK_SIZE_M, NEAR_CORRIDOR_HALF_WIDTH_M);
    const nearChunks: DemNearChunkSample[] = [];
    const chunkVerts = NEAR_GRID_DIM * NEAR_GRID_DIM;

    for (let i = 0; i < chunkCoords.length; i++) {
      const { cx, cz } = chunkCoords[i];
      const originX = cx * NEAR_CHUNK_SIZE_M;
      const originZ = cz * NEAR_CHUNK_SIZE_M;
      const elevs = new Float32Array(chunkVerts);
      for (let r = 0; r < NEAR_GRID_DIM; r++) {
        const vz = originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < NEAR_GRID_DIM; c++) {
          const vx = originX + c * NEAR_VERTEX_STEP_M;
          elevs[r * NEAR_GRID_DIM + c] = sampleSyntheticElevationM(vx, vz, spline, palette, seed);
        }
      }
      nearChunks.push({ cx, cz, elevationsM: elevs, rgb: null });
    }

    const bounds = computeExpandedTerrainBounds(spline, chunkCoords, NEAR_CHUNK_SIZE_M);
    const farMinX = Math.floor((bounds.minX - FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
    const farMaxX = Math.ceil((bounds.maxX + FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
    const farMinZ = Math.floor((bounds.minZ - FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
    const farMaxZ = Math.ceil((bounds.maxZ + FAR_VISTA_PAD_M) / FAR_VISTA_BASE_STEP_M) * FAR_VISTA_BASE_STEP_M;
    const spanX = Math.max(FAR_VISTA_BASE_STEP_M, farMaxX - farMinX);
    const spanZ = Math.max(FAR_VISTA_BASE_STEP_M, farMaxZ - farMinZ);
    const farStepM = Math.max(FAR_VISTA_BASE_STEP_M, Math.ceil(Math.max(spanX, spanZ) / 200));
    const farCols = Math.max(3, Math.ceil(spanX / farStepM) + 1);
    const farRows = Math.max(3, Math.ceil(spanZ / farStepM) + 1);
    const farElevs = new Float32Array(farCols * farRows);

    for (let r = 0; r < farRows; r++) {
      const vz = farMinZ + r * farStepM;
      for (let c = 0; c < farCols; c++) {
        const vx = farMinX + c * farStepM;
        farElevs[r * farCols + c] = sampleSyntheticElevationM(vx, vz, spline, palette, seed);
      }
    }

    // Tier 3 synthetic 40km mountain panorama
    const uMinX =
      Math.floor((bounds.minX - SYNTHETIC_ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) *
      ULTRA_FAR_BASE_STEP_M;
    const uMaxX =
      Math.ceil((bounds.maxX + SYNTHETIC_ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) *
      ULTRA_FAR_BASE_STEP_M;
    const uMinZ =
      Math.floor((bounds.minZ - SYNTHETIC_ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) *
      ULTRA_FAR_BASE_STEP_M;
    const uMaxZ =
      Math.ceil((bounds.maxZ + SYNTHETIC_ULTRA_FAR_PAD_M) / ULTRA_FAR_BASE_STEP_M) *
      ULTRA_FAR_BASE_STEP_M;
    const uSpanX = Math.max(ULTRA_FAR_BASE_STEP_M, uMaxX - uMinX);
    const uSpanZ = Math.max(ULTRA_FAR_BASE_STEP_M, uMaxZ - uMinZ);
    const uStepM = Math.max(
      ULTRA_FAR_BASE_STEP_M,
      Math.ceil(Math.max(uSpanX, uSpanZ) / (ULTRA_FAR_MAX_DIM - 1))
    );
    const uCols = Math.max(3, Math.ceil(uSpanX / uStepM) + 1);
    const uRows = Math.max(3, Math.ceil(uSpanZ / uStepM) + 1);
    const uElevs = new Float32Array(uCols * uRows);

    for (let r = 0; r < uRows; r++) {
      const vz = uMinZ + r * uStepM;
      for (let c = 0; c < uCols; c++) {
        const vx = uMinX + c * uStepM;
        uElevs[r * uCols + c] = sampleSyntheticUltraFarElevationM(
          vx,
          vz,
          bounds,
          spline.baseElevationM,
          palette,
          seed
        );
      }
    }

    return {
      schemaVersion: DEM_CACHE_SCHEMA_VERSION,
      courseId: course.id,
      demVerticalBiasM: 0,
      hasCoastalWater: false,
      nearChunks,
      farGrid: {
        minX: farMinX,
        minZ: farMinZ,
        stepM: farStepM,
        cols: farCols,
        rows: farRows,
        elevationsM: farElevs,
        rgb: null,
      },
      ultraFarGrid: {
        minX: uMinX,
        minZ: uMinZ,
        stepM: uStepM,
        cols: uCols,
        rows: uRows,
        elevationsM: uElevs,
        tilesLoaded: 0,
        zoom: 0,
      },
    };
  }

  private buildNearChunks(
    chunkSamples: DemNearChunkSample[],
    spline: CourseSpline3D,
    biasToSceneY: number,
    treelineM: number,
    snowlineM: number,
    palette: BiomeTerrainPalette,
    colorTable: PaletteColorTable,
    seed: number
  ): void {
    const sharedIndices = buildGridIndices(NEAR_GRID_DIM, NEAR_GRID_DIM);
    const keptScratch = new Uint32Array(sharedIndices.length);
    const tmpColor = new THREE.Color();
    const dim = NEAR_GRID_DIM;
    const vertCount = dim * dim;

    // Shared linear [0..1] UV buffer across all 480m x 480m chunks (flipY = true -> v = 1 at minZ/North, v = 0 at maxZ/South)
    const sharedUvs = new Float32Array(vertCount * 2);
    for (let r = 0; r < dim; r++) {
      const v = 1 - r / (dim - 1);
      for (let c = 0; c < dim; c++) {
        const uvIdx = (r * dim + c) * 2;
        sharedUvs[uvIdx] = c / (dim - 1);
        sharedUvs[uvIdx + 1] = v;
      }
    }

    // Precompute smooth along-corridor datum alignment so local altimeter/geoid drift between
    // authored GPX elevation and AWS Terrarium DEM blends smoothly across the valley corridor.
    const sampleMap = new Map<string, DemNearChunkSample>();
    for (let i = 0; i < chunkSamples.length; i++) {
      const s = chunkSamples[i];
      sampleMap.set(`${s.cx},${s.cz}`, s);
    }
    const sampleRawDemSceneYAt = (wx: number, wz: number): number | null => {
      const cx = Math.floor(wx / NEAR_CHUNK_SIZE_M);
      const cz = Math.floor(wz / NEAR_CHUNK_SIZE_M);
      const s = sampleMap.get(`${cx},${cz}`);
      if (!s) return null;
      const localX = (wx - cx * NEAR_CHUNK_SIZE_M) / NEAR_VERTEX_STEP_M;
      const localZ = (wz - cz * NEAR_CHUNK_SIZE_M) / NEAR_VERTEX_STEP_M;
      const c0 = Math.max(0, Math.min(dim - 1, Math.floor(localX)));
      const r0 = Math.max(0, Math.min(dim - 1, Math.floor(localZ)));
      const c1 = Math.min(dim - 1, c0 + 1);
      const r1 = Math.min(dim - 1, r0 + 1);
      const fx = Math.max(0, Math.min(1, localX - c0));
      const fz = Math.max(0, Math.min(1, localZ - r0));
      const e00 = s.elevationsM[r0 * dim + c0];
      const e10 = s.elevationsM[r0 * dim + c1];
      const e01 = s.elevationsM[r1 * dim + c0];
      const e11 = s.elevationsM[r1 * dim + c1];
      const e0 = e00 + (e10 - e00) * fx;
      const e1 = e01 + (e11 - e01) * fx;
      return e0 + (e1 - e0) * fz + biasToSceneY;
    };

    const datumStepM = 50;
    const datumStartM = -spline.leadInM;
    const datumSpanM = Math.max(datumStepM, spline.totalDistanceM + spline.leadInM + spline.leadOutM);
    const datumCount = Math.max(2, Math.ceil(datumSpanM / datumStepM) + 1);
    const rawDatumDelta = new Float32Array(datumCount);
    const smoothedDatumDelta = new Float32Array(datumCount);
    const datumFrame = createRoadFrame3D();
    for (let sIdx = 0; sIdx < datumCount; sIdx++) {
      const dAlong = datumStartM + sIdx * datumStepM;
      spline.sampleRoadFrame(dAlong, 0, datumFrame);
      const demCenterY = sampleRawDemSceneYAt(datumFrame.position.x, datumFrame.position.z);
      if (demCenterY !== null && Number.isFinite(demCenterY)) {
        const diff = datumFrame.position.y - demCenterY;
        rawDatumDelta[sIdx] = Math.max(-35, Math.min(35, diff));
      } else {
        rawDatumDelta[sIdx] = sIdx > 0 ? rawDatumDelta[sIdx - 1] : 0;
      }
    }
    // Two-pass 600m moving-average filter so short gorges/bridges stay localized while macro drift aligns
    const datumHalfWin = 6;
    const datumScratch = new Float32Array(datumCount);
    datumScratch.set(rawDatumDelta);
    for (let pass = 0; pass < 2; pass++) {
      const src = pass === 0 ? datumScratch : smoothedDatumDelta;
      const dst = pass === 0 ? smoothedDatumDelta : datumScratch;
      for (let sIdx = 0; sIdx < datumCount; sIdx++) {
        const lo = Math.max(0, sIdx - datumHalfWin);
        const hi = Math.min(datumCount - 1, sIdx + datumHalfWin);
        let sum = 0;
        for (let k = lo; k <= hi; k++) sum += src[k];
        dst[sIdx] = sum / (hi - lo + 1);
      }
    }
    smoothedDatumDelta.set(datumScratch);

    const sampleCorridorDatumDelta = (distAlongM: number): number => {
      const fIdx = Math.max(0, Math.min(datumCount - 1, (distAlongM - datumStartM) / datumStepM));
      const i0 = Math.floor(fIdx);
      const i1 = Math.min(datumCount - 1, i0 + 1);
      const frac = fIdx - i0;
      const val = smoothedDatumDelta[i0] + (smoothedDatumDelta[i1] - smoothedDatumDelta[i0]) * frac;
      return Math.abs(val) <= 0.35 ? 0 : val;
    };

    for (let i = 0; i < chunkSamples.length; i++) {
      const sample = chunkSamples[i];
      const originX = sample.cx * NEAR_CHUNK_SIZE_M;
      const originZ = sample.cz * NEAR_CHUNK_SIZE_M;

      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const heightsY = new Float32Array(vertCount);
      const rawHeightsY = new Float32Array(vertCount);
      const slopesDeg = new Float32Array(vertCount);
      const covers = new Uint8Array(vertCount);
      const roadDists = new Float32Array(vertCount);
      roadDists.fill(2000);
      const vertexSafeToOmit = new Uint8Array(vertCount);
      let hasRoadNearby = false;
      let maxRoadDistM = 0;

      // Pass 1: Bidirectional road-bed moulding (solid raised embankments + carved cut-banks)
      // - dist <= 24m: lock road-bed shelf at roadY - 1.6m (sealing under the 16m verge apron at roadY - 2.0m)
      // - 24m < dist < 55m (cut-bank when DEM >= roadBedY): blend to alignedDemY AND clamp <= cut-bank ceiling
      // - 24m < dist < 85m (embankment when DEM < roadBedY): blend smoothly down from roadBedY to alignedDemY
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * NEAR_VERTEX_STEP_M;
          const idx = r * dim + c;
          const demSceneY = sample.elevationsM[idx] + biasToSceneY;

          let finalY = demSceneY;
          let rawSceneY = demSceneY;
          const roadHit = spline.queryNearestRoad(vx, vz, this.scratchRoadHit);
          if (roadHit) {
            const d = roadHit.distToCenterM;
            roadDists[idx] = d;
            if (d > maxRoadDistM) maxRoadDistM = d;
            if (d <= 32.0) hasRoadNearby = true;

            const datumDelta = sampleCorridorDatumDelta(roadHit.distAlongCourseM);
            const datumWeight =
              d <= ROAD_CARVE_INNER_M
                ? 1
                : d >= ROAD_CORRIDOR_DATUM_OUTER_M
                  ? 0
                  : 1 -
                    smoothstep01(
                      (d - ROAD_CARVE_INNER_M) / (ROAD_CORRIDOR_DATUM_OUTER_M - ROAD_CARVE_INNER_M)
                    );
            const alignedDemY = demSceneY + datumDelta * datumWeight;
            rawSceneY = alignedDemY;
            const roadBedY = roadHit.roadY + ROAD_BED_OFFSET_M;

            if (d <= ROAD_CARVE_INNER_M) {
              finalY = roadBedY;
            } else if (alignedDemY >= roadBedY) {
              if (d < ROAD_CARVE_OUTER_M) {
                const t = smoothstep01(
                  (d - ROAD_CARVE_INNER_M) / (ROAD_CARVE_OUTER_M - ROAD_CARVE_INNER_M)
                );
                const blendedY = roadBedY + (alignedDemY - roadBedY) * t;
                const ceilingY =
                  roadBedY + (d - ROAD_CARVE_INNER_M) * ROAD_CUT_BANK_SLOPE;
                finalY = Math.min(blendedY, ceilingY);
              } else {
                finalY = alignedDemY;
              }
            } else {
              if (d < ROAD_EMBANKMENT_OUTER_M) {
                const t = smoothstep01(
                  (d - ROAD_CARVE_INNER_M) / (ROAD_EMBANKMENT_OUTER_M - ROAD_CARVE_INNER_M)
                );
                const blendedY = roadBedY + (alignedDemY - roadBedY) * t;
                const floorY =
                  roadBedY - (d - ROAD_CARVE_INNER_M) * ROAD_EMBANKMENT_SLOPE;
                finalY = Math.max(blendedY, Math.min(alignedDemY, floorY));
              } else {
                finalY = alignedDemY;
              }
            }

            // Multi-leg stacked switchback safety: if a genuinely distinct lower road leg (>45m away along
            // the course) sits within 21m horizontally, clamp to that lower leg's road-bed elevation so
            // 20m Tier 1 triangles NEVER poke up through lower switchback asphalt—without ever self-carving
            // deep pits along normal steep climbs or around the outside of hairpins.
            const lowestCarveHit = spline.queryLowestCarveRoad(
              vx,
              vz,
              21.0,
              this.scratchLowRoadHit
            );
            const hasDistinctLowerLeg = Boolean(
              lowestCarveHit &&
                Math.abs(lowestCarveHit.distAlongCourseM - roadHit.distAlongCourseM) > 45.0
            );
            const isDirectlyUnderLowerRoad = Boolean(
              lowestCarveHit &&
                lowestCarveHit.distToCenterM <= 6.5 &&
                Math.abs(lowestCarveHit.distAlongCourseM - roadHit.distAlongCourseM) > 35.0
            );
            if ((hasDistinctLowerLeg || isDirectlyUnderLowerRoad) && lowestCarveHit) {
              const lowestBedY = lowestCarveHit.roadY + ROAD_BED_OFFSET_M;
              const isParallelStackedLeg =
                Math.abs(lowestCarveHit.distAlongCourseM - roadHit.distAlongCourseM) > 95.0 ||
                roadHit.roadY - lowestCarveHit.roadY >= 10.0;
              const minSafeY =
                isParallelStackedLeg || isDirectlyUnderLowerRoad ? -Infinity : roadHit.roadY - 3.0;
              const clampedBedY = Math.max(lowestBedY, minSafeY);
              if (finalY > clampedBedY) {
                finalY = clampedBedY;
              }
            }

            // Only omit <=13m Tier 1 triangles on straight/gentle single-leg corridors where the +-16m
            // road verge/sidewalk apron is unclipped. Keep the carved safety-floor triangles under
            // corners, switchbacks, retaining walls, crossings, and junctions so clipped shoulders
            // and corner walls never expose an open underground void.
            if (d <= ROAD_TRIANGLE_OMIT_RADIUS_M && !hasDistinctLowerLeg) {
              const distCourse = roadHit.distAlongCourseM;
              const absCurv = Math.max(
                Math.abs(spline.sampleCurvature(distCourse)),
                Math.abs(spline.sampleCurvature(distCourse - 16.0)),
                Math.abs(spline.sampleCurvature(distCourse + 16.0))
              );
              const hasSwitchbackOrWall =
                spline.hasRetainingWallAtDistance(distCourse, -1) ||
                spline.hasRetainingWallAtDistance(distCourse, 1) ||
                spline.getSwitchbackNeighborClearanceAtDistance(distCourse, -1) < 36.0 ||
                spline.getSwitchbackNeighborClearanceAtDistance(distCourse, 1) < 36.0;
              const nearCrossingOrJunction =
                spline.isNearCrossingAtDistance(distCourse, 18.0) ||
                spline.isNearJunctionAtDistance(distCourse, 18.0);
              if (absCurv <= 0.014 && !hasSwitchbackOrWall && !nearCrossingOrJunction) {
                vertexSafeToOmit[idx] = 1;
              }
            }
          } else {
            const corr = spline.queryCorridorDistance(vx, vz, 3);
            const d = corr ? corr.distToRoadM : 2000;
            roadDists[idx] = d;
            if (d > maxRoadDistM) maxRoadDistM = d;
          }

          heightsY[idx] = finalY;
          rawHeightsY[idx] = rawSceneY;
          const pIdx = idx * 3;
          positions[pIdx] = vx;
          positions[pIdx + 1] = finalY;
          positions[pIdx + 2] = vz;
        }
      }

      // Pass 1b: Post-Build Triangle Safety Pass
      // - Omit triangles completely inside +-13m ONLY on straight/gentle single-leg corridors
      // - Guard triangle centroids within ROAD_CENTROID_GUARD_RADIUS_M against the LOWEST nearby road leg
      //   so diagonal edges never poke up through lower stacked switchback asphalt
      let keptCount = 0;
      for (let t = 0; t < sharedIndices.length; t += 3) {
        const v0 = sharedIndices[t];
        const v1 = sharedIndices[t + 1];
        const v2 = sharedIndices[t + 2];

        if (
          vertexSafeToOmit[v0] === 1 &&
          vertexSafeToOmit[v1] === 1 &&
          vertexSafeToOmit[v2] === 1
        ) {
          continue;
        }

        keptScratch[keptCount++] = v0;
        keptScratch[keptCount++] = v1;
        keptScratch[keptCount++] = v2;

        if (hasRoadNearby) {
          const cx = (positions[v0 * 3] + positions[v1 * 3] + positions[v2 * 3]) / 3;
          const cz = (positions[v0 * 3 + 2] + positions[v1 * 3 + 2] + positions[v2 * 3 + 2]) / 3;
          const cy = (heightsY[v0] + heightsY[v1] + heightsY[v2]) / 3;
          const nearestHit = spline.queryNearestRoad(cx, cz, this.scratchRoadHit);
          const lowHit = spline.queryLowestCarveRoad(
            cx,
            cz,
            ROAD_CENTROID_GUARD_RADIUS_M,
            this.scratchLowRoadHit
          );
          const cHit =
            lowHit &&
            nearestHit &&
            Math.abs(lowHit.distAlongCourseM - nearestHit.distAlongCourseM) > 45.0
              ? lowHit
              : nearestHit ?? lowHit;
          if (
            cHit &&
            cHit.distToCenterM < ROAD_CENTROID_GUARD_RADIUS_M &&
            cy > cHit.roadY + ROAD_CENTROID_MAX_Y_OFFSET_M
          ) {
            const cHitRoadY = cHit.roadY;
            const cHitDistAlong = cHit.distAlongCourseM;
            const safeMaxY = cHitRoadY + ROAD_CENTROID_CLAMP_OFFSET_M;
            const clampVertex = (vi: number): void => {
              if (heightsY[vi] <= safeMaxY) return;
              const vx = positions[vi * 3];
              const vz = positions[vi * 3 + 2];
              const vHit = spline.queryNearestRoad(vx, vz, this.scratchRoadHit);
              let targetY = safeMaxY;
              if (
                vHit &&
                vHit.distToCenterM < ROAD_CARVE_INNER_M &&
                Math.abs(vHit.distAlongCourseM - cHitDistAlong) > 45.0 &&
                Math.abs(vHit.distAlongCourseM - cHitDistAlong) <= 95.0 &&
                vHit.roadY - cHitRoadY < 10.0
              ) {
                targetY = Math.max(safeMaxY, vHit.roadY - 3.0);
              }
              if (heightsY[vi] > targetY) {
                heightsY[vi] = targetY;
                positions[vi * 3 + 1] = targetY;
              }
            };
            clampVertex(v0);
            clampVertex(v1);
            clampVertex(v2);
          }
        }
      }

      // Pass 2: Compute central-difference normals, curvature/valley AO & biome/slope/treeline/satellite vertex colors
      const normals = new Float32Array(vertCount * 3);
      const topoRelief = new Float32Array(vertCount * 2);
      const topoScratch = { curvature: 0, topoAo: 1 };
      for (let r = 0; r < dim; r++) {
        const rPrev = r > 0 ? r - 1 : 0;
        const rNext = r < dim - 1 ? r + 1 : dim - 1;
        const spanZ = Math.max(NEAR_VERTEX_STEP_M, (rNext - rPrev) * NEAR_VERTEX_STEP_M);
        const vz = originZ + r * NEAR_VERTEX_STEP_M;

        for (let c = 0; c < dim; c++) {
          const cPrev = c > 0 ? c - 1 : 0;
          const cNext = c < dim - 1 ? c + 1 : dim - 1;
          const spanX = Math.max(NEAR_VERTEX_STEP_M, (cNext - cPrev) * NEAR_VERTEX_STEP_M);
          const vx = originX + c * NEAR_VERTEX_STEP_M;

          const idx = r * dim + c;
          computeGridVertexTopoRelief(heightsY, dim, r, c, NEAR_VERTEX_STEP_M, topoScratch);
          topoRelief[idx * 2] = topoScratch.curvature;
          topoRelief[idx * 2 + 1] = topoScratch.topoAo;
          const dhdx = (heightsY[r * dim + cNext] - heightsY[r * dim + cPrev]) / spanX;
          const dhdz = (heightsY[rNext * dim + c] - heightsY[rPrev * dim + c]) / spanZ;
          const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
          const nx = -dhdx * invLen;
          const ny = invLen;
          const nz = -dhdz * invLen;

          const pIdx = idx * 3;
          normals[pIdx] = nx;
          normals[pIdx + 1] = ny;
          normals[pIdx + 2] = nz;

          const slopeDeg = Math.acos(clamp(ny, 0, 1)) * (180 / Math.PI);
          slopesDeg[idx] = slopeDeg;
          const absElevM = spline.baseElevationM + heightsY[idx];
          const hasSat = sample.rgb !== null;
          const satR = hasSat ? sample.rgb![pIdx] : 0;
          const satG = hasSat ? sample.rgb![pIdx + 1] : 0;
          const satB = hasSat ? sample.rgb![pIdx + 2] : 0;
          const distToRoadM = roadDists[idx];

          const cover = classifyVertexCover(
            absElevM,
            slopeDeg,
            treelineM,
            snowlineM,
            palette,
            satR,
            satG,
            satB,
            hasSat,
            vx,
            vz,
            seed,
            distToRoadM
          );
          covers[idx] = cover;

          computeSmoothTerrainVertexColor(
            tmpColor,
            cover,
            absElevM,
            slopeDeg,
            treelineM,
            snowlineM,
            palette,
            colorTable,
            satR,
            satG,
            satB,
            hasSat,
            vx,
            vz,
            seed,
            distToRoadM,
            0
          );

          // Subtle deterministic per-vertex tonal variation (+-4%)
          const tone =
            0.96 +
            hash2D(Math.round(vx / NEAR_VERTEX_STEP_M), Math.round(vz / NEAR_VERTEX_STEP_M), seed + 701) *
              0.08;
          colors[pIdx] = clamp(tmpColor.r * tone, 0, 1);
          colors[pIdx + 1] = clamp(tmpColor.g * tone, 0, 1);
          colors[pIdx + 2] = clamp(tmpColor.b * tone, 0, 1);
        }
      }

      let finalIndices: Uint16Array | Uint32Array =
        keptCount < sharedIndices.length ? keptScratch.slice(0, keptCount) : sharedIndices;
      let finalPositions: Float32Array = positions;
      let finalNormals: Float32Array = normals;
      let finalUvs: Float32Array = sharedUvs;
      let finalColors: Float32Array = colors;
      let finalRoadDists: Float32Array = roadDists;
      let finalFarmland = new Float32Array(dim * dim);
      let finalTopoRelief: Float32Array = topoRelief;
      let refinedParents: Uint32Array | undefined;

      // Pass 2b: Conforming 3-pass midpoint edge refinement on encroaching switchback/hairpin triangles.
      // Leaves `chunk.heightsY` and single-leg straight courses untouched (0 extra vertices when clean).
      if (hasRoadNearby && keptCount > 0) {
        const baseVertCount = dim * dim;
        const dynPos: number[] = Array.from(positions);
        const dynNorm: number[] = Array.from(normals);
        const dynUv: number[] = Array.from(sharedUvs);
        const dynCol: number[] = Array.from(colors);
        const dynRoadDists: number[] = Array.from(roadDists);
        const dynFarm: number[] = new Array(baseVertCount).fill(0);
        const dynTopo: number[] = Array.from(topoRelief);
        const dynParents: number[] = [];

        let activeTris: number[] = Array.from(finalIndices);
        let anyRefined = false;

        const edgeEncroachesRoad = (a: number, b: number): boolean => {
          if (Math.min(dynRoadDists[a], dynRoadDists[b]) > 34.0) return false;
          const ax = dynPos[a * 3];
          const ay = dynPos[a * 3 + 1];
          const az = dynPos[a * 3 + 2];
          const bx = dynPos[b * 3];
          const by = dynPos[b * 3 + 1];
          const bz = dynPos[b * 3 + 2];
          for (let s = 1; s <= 5; s++) {
            const t = s / 6;
            const px = ax + (bx - ax) * t;
            const py = ay + (by - ay) * t;
            const pz = az + (bz - az) * t;
            const nearHit = spline.queryNearestRoad(px, pz, this.scratchRoadHit);
            if (nearHit && nearHit.distToCenterM <= 9.5) {
              const clearOff = nearHit.distToCenterM <= 6.2 ? 0.30 : 0.12;
              if (py > nearHit.roadY - clearOff) return true;
            }
            const lowHit = spline.queryLowestCarveRoad(px, pz, 9.5, this.scratchLowRoadHit);
            if (
              lowHit &&
              (!nearHit || Math.abs(lowHit.distAlongCourseM - nearHit.distAlongCourseM) > 32.0)
            ) {
              const clearOff = lowHit.distToCenterM <= 6.2 ? 0.30 : 0.12;
              if (py > lowHit.roadY - clearOff) return true;
            }
          }
          return false;
        };

        const clampMidpointY = (mx: number, mz: number, rawMidY: number): { y: number; distM: number } => {
          let my = rawMidY;
          const nearHit = spline.queryNearestRoad(mx, mz, this.scratchRoadHit);
          const lowHit = spline.queryLowestCarveRoad(mx, mz, 13.5, this.scratchLowRoadHit);
          let bestDistM = nearHit ? nearHit.distToCenterM : Infinity;

          const applyHit = (hit: NearestRoadQueryResult): void => {
            const d = hit.distToCenterM;
            if (d < bestDistM) bestDistM = d;
            if (d >= 13.5) return;
            const bedY = hit.roadY + ROAD_BED_OFFSET_M;
            let candCeil = bedY;
            if (d > 7.8) {
              const u = smoothstep01((d - 7.8) / (13.5 - 7.8));
              candCeil = bedY * (1 - u) + rawMidY * u;
            }
            if (candCeil < my) my = candCeil;
          };

          if (nearHit) applyHit(nearHit);
          if (
            lowHit &&
            (!nearHit || Math.abs(lowHit.distAlongCourseM - nearHit.distAlongCourseM) > 32.0)
          ) {
            applyHit(lowHit);
          }

          return { y: my, distM: bestDistM };
        };

        for (let pass = 0; pass < 3; pass++) {
          const edgeMid = new Map<number, number>();
          const getMidpoint = (a: number, b: number): number => {
            const lo = a < b ? a : b;
            const hi = a < b ? b : a;
            const key = lo * 65536 + hi;
            const existing = edgeMid.get(key);
            if (existing !== undefined) return existing;

            const newIdx = dynPos.length / 3;
            const mx = 0.5 * (dynPos[a * 3] + dynPos[b * 3]);
            const rawMidY = 0.5 * (dynPos[a * 3 + 1] + dynPos[b * 3 + 1]);
            const mz = 0.5 * (dynPos[a * 3 + 2] + dynPos[b * 3 + 2]);
            const clamped = clampMidpointY(mx, mz, rawMidY);
            dynPos.push(mx, clamped.y, mz);

            const nx = dynNorm[a * 3] + dynNorm[b * 3];
            const ny = dynNorm[a * 3 + 1] + dynNorm[b * 3 + 1];
            const nz = dynNorm[a * 3 + 2] + dynNorm[b * 3 + 2];
            const nLen = Math.hypot(nx, ny, nz);
            if (nLen > 1e-5) {
              dynNorm.push(nx / nLen, ny / nLen, nz / nLen);
            } else {
              dynNorm.push(0, 1, 0);
            }

            dynUv.push(
              0.5 * (dynUv[a * 2] + dynUv[b * 2]),
              0.5 * (dynUv[a * 2 + 1] + dynUv[b * 2 + 1])
            );
            dynCol.push(
              0.5 * (dynCol[a * 3] + dynCol[b * 3]),
              0.5 * (dynCol[a * 3 + 1] + dynCol[b * 3 + 1]),
              0.5 * (dynCol[a * 3 + 2] + dynCol[b * 3 + 2])
            );
            dynRoadDists.push(
              Number.isFinite(clamped.distM)
                ? clamped.distM
                : 0.5 * (dynRoadDists[a] + dynRoadDists[b])
            );
            dynFarm.push(0.5 * (dynFarm[a] + dynFarm[b]));
            dynTopo.push(
              0.5 * (dynTopo[a * 2] + dynTopo[b * 2]),
              0.5 * (dynTopo[a * 2 + 1] + dynTopo[b * 2 + 1])
            );
            dynParents.push(a, b);
            edgeMid.set(key, newIdx);
            return newIdx;
          };

          // Mark encroaching edges across all active triangles first so shared edges conform (zero T-junctions)
          let splitEdgesInPass = 0;
          for (let t = 0; t < activeTris.length; t += 3) {
            const v0 = activeTris[t];
            const v1 = activeTris[t + 1];
            const v2 = activeTris[t + 2];
            if (edgeEncroachesRoad(v0, v1)) {
              getMidpoint(v0, v1);
              splitEdgesInPass++;
            }
            if (edgeEncroachesRoad(v1, v2)) {
              getMidpoint(v1, v2);
              splitEdgesInPass++;
            }
            if (edgeEncroachesRoad(v2, v0)) {
              getMidpoint(v2, v0);
              splitEdgesInPass++;
            }
          }

          if (splitEdgesInPass === 0 || edgeMid.size === 0) break;
          anyRefined = true;

          const nextTris: number[] = [];
          const lookupMid = (a: number, b: number): number => {
            const lo = a < b ? a : b;
            const hi = a < b ? b : a;
            const val = edgeMid.get(lo * 65536 + hi);
            return val !== undefined ? val : -1;
          };

          for (let t = 0; t < activeTris.length; t += 3) {
            let v0 = activeTris[t];
            let v1 = activeTris[t + 1];
            let v2 = activeTris[t + 2];
            let m01 = lookupMid(v0, v1);
            let m12 = lookupMid(v1, v2);
            let m20 = lookupMid(v2, v0);
            const splitCount = (m01 >= 0 ? 1 : 0) + (m12 >= 0 ? 1 : 0) + (m20 >= 0 ? 1 : 0);

            if (splitCount === 0) {
              nextTris.push(v0, v1, v2);
            } else if (splitCount === 1) {
              // Rotate so split edge is (v0, v1)
              if (m12 >= 0) {
                const tv = v0; v0 = v1; v1 = v2; v2 = tv;
                m01 = m12;
              } else if (m20 >= 0) {
                const tv = v2; v2 = v1; v1 = v0; v0 = tv;
                m01 = m20;
              }
              nextTris.push(v0, m01, v2, m01, v1, v2);
            } else if (splitCount === 2) {
              // Rotate so unsplit edge is (v2, v0)
              if (m01 < 0) {
                const tv = v0; v0 = v1; v1 = v2; v2 = tv;
                m01 = m12; m12 = m20;
              } else if (m12 < 0) {
                const tv = v2; v2 = v1; v1 = v0; v0 = tv;
                const oldM01 = m01;
                m01 = m20;
                m12 = oldM01;
              }
              nextTris.push(m01, v1, m12, v0, m01, m12, v0, m12, v2);
            } else {
              nextTris.push(v0, m01, m20, m01, v1, m12, m20, m12, v2, m01, m12, m20);
            }
          }

          activeTris = nextTris;
        }

        if (anyRefined) {
          const totalVerts = dynPos.length / 3;
          // Recompute smooth area-weighted normals strictly for newly inserted vertices (>= baseVertCount)
          const accNx = new Float32Array(totalVerts - baseVertCount);
          const accNy = new Float32Array(totalVerts - baseVertCount);
          const accNz = new Float32Array(totalVerts - baseVertCount);
          for (let t = 0; t < activeTris.length; t += 3) {
            const i0 = activeTris[t];
            const i1 = activeTris[t + 1];
            const i2 = activeTris[t + 2];
            if (i0 < baseVertCount && i1 < baseVertCount && i2 < baseVertCount) continue;
            const e1x = dynPos[i1 * 3] - dynPos[i0 * 3];
            const e1y = dynPos[i1 * 3 + 1] - dynPos[i0 * 3 + 1];
            const e1z = dynPos[i1 * 3 + 2] - dynPos[i0 * 3 + 2];
            const e2x = dynPos[i2 * 3] - dynPos[i0 * 3];
            const e2y = dynPos[i2 * 3 + 1] - dynPos[i0 * 3 + 1];
            const e2z = dynPos[i2 * 3 + 2] - dynPos[i0 * 3 + 2];
            const fnx = e1y * e2z - e1z * e2y;
            const fny = e1z * e2x - e1x * e2z;
            const fnz = e1x * e2y - e1y * e2x;
            if (i0 >= baseVertCount) {
              const li = i0 - baseVertCount;
              accNx[li] += fnx; accNy[li] += fny; accNz[li] += fnz;
            }
            if (i1 >= baseVertCount) {
              const li = i1 - baseVertCount;
              accNx[li] += fnx; accNy[li] += fny; accNz[li] += fnz;
            }
            if (i2 >= baseVertCount) {
              const li = i2 - baseVertCount;
              accNx[li] += fnx; accNy[li] += fny; accNz[li] += fnz;
            }
          }
          for (let k = 0; k < totalVerts - baseVertCount; k++) {
            const len = Math.hypot(accNx[k], accNy[k], accNz[k]);
            const dst = (baseVertCount + k) * 3;
            if (len > 1e-6) {
              dynNorm[dst] = accNx[k] / len;
              dynNorm[dst + 1] = accNy[k] / len;
              dynNorm[dst + 2] = accNz[k] / len;
            } else {
              dynNorm[dst] = 0;
              dynNorm[dst + 1] = 1;
              dynNorm[dst + 2] = 0;
            }
          }

          finalPositions = new Float32Array(dynPos);
          finalNormals = new Float32Array(dynNorm);
          finalUvs = new Float32Array(dynUv);
          finalColors = new Float32Array(dynCol);
          finalRoadDists = new Float32Array(dynRoadDists);
          finalFarmland = new Float32Array(dynFarm);
          finalTopoRelief = new Float32Array(dynTopo);
          finalIndices =
            totalVerts > 65535 ? new Uint32Array(activeTris) : new Uint16Array(activeTris);
          refinedParents = new Uint32Array(dynParents);
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(finalNormals, 3));
      geom.setAttribute('uv', new THREE.BufferAttribute(finalUvs, 2));
      geom.setAttribute('color', new THREE.BufferAttribute(finalColors, 3));
      geom.setAttribute('aRoadDist', new THREE.BufferAttribute(finalRoadDists, 1));
      geom.setAttribute('aFarmland', new THREE.BufferAttribute(finalFarmland, 1));
      geom.setAttribute('aTopoRelief', new THREE.BufferAttribute(finalTopoRelief, 2));
      geom.setIndex(new THREE.BufferAttribute(finalIndices, 1));
      geom.computeBoundingSphere();
      this.geometries.push(geom);

      const material = this.createTerrainMaterial(true);
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `terrain-near-${sample.cx}-${sample.cz}`;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.root.add(mesh);

      const runtime: NearChunkRuntime = {
        cx: sample.cx,
        cz: sample.cz,
        originX,
        originZ,
        centerX: originX + NEAR_CHUNK_SIZE_M * 0.5,
        centerZ: originZ + NEAR_CHUNK_SIZE_M * 0.5,
        mesh,
        material,
        satTexture: null,
        satState: 'idle',
        lastUsedTick: 0,
        hasRoadNearby,
        maxRoadDistM,
        heightsY,
        rawHeightsY,
        slopesDeg,
        covers,
        baseColors: new Float32Array(colors),
        rgb: sample.rgb ?? null,
        ...(refinedParents ? { refinedParents } : {}),
      };
      this.nearChunksList.push(runtime);
      this.nearChunkMap.set(packChunkKey(sample.cx, sample.cz), runtime);
    }
  }

  /**
   * Builds chunked 6km x 6km Tier 2 far-vista tiles pruned to 14km around the course spline & wings,
   * depressed -120m inside 1200m (tapering to 0m by 2000m) so coarse Tier 2 slopes never pierce Tier 1 or roadbeds.
   */
  private buildFarChunks(
    farGrid: DemFarGridSample,
    ultraFarGrid: DemUltraFarGridSample,
    spline: CourseSpline3D,
    biasToSceneY: number,
    treelineM: number,
    snowlineM: number,
    palette: BiomeTerrainPalette,
    colorTable: PaletteColorTable,
    seed: number
  ): void {
    const chunkCoords = collectTier2ChunksWithWings(
      spline,
      FAR_CHUNK_SIZE_M,
      FAR_CHUNK_CORRIDOR_RADIUS_M
    );
    if (chunkCoords.length === 0) return;

    const dim = FAR_CHUNK_GRID_DIM;
    const vertCount = dim * dim;
    const sharedIndices = buildGridIndices(dim, dim);
    const sharedUvs = new Float32Array(vertCount * 2);
    for (let r = 0; r < dim; r++) {
      const v = 1 - r / (dim - 1);
      for (let c = 0; c < dim; c++) {
        const uvIdx = (r * dim + c) * 2;
        sharedUvs[uvIdx] = c / (dim - 1);
        sharedUvs[uvIdx + 1] = v;
      }
    }

    const farSpanX = (farGrid.cols - 1) * farGrid.stepM;
    const farSpanZ = (farGrid.rows - 1) * farGrid.stepM;
    const farMaxX = farGrid.minX + farSpanX;
    const farMaxZ = farGrid.minZ + farSpanZ;

    const uSpanX = (ultraFarGrid.cols - 1) * ultraFarGrid.stepM;
    const uSpanZ = (ultraFarGrid.rows - 1) * ultraFarGrid.stepM;

    const sampleCombinedDemElevM = (vx: number, vz: number): number => {
      if (vx >= farGrid.minX && vx <= farMaxX && vz >= farGrid.minZ && vz <= farMaxZ) {
        return sampleGridBilinear(
          farGrid.elevationsM,
          farGrid.cols,
          farGrid.rows,
          (vx - farGrid.minX) / Math.max(1, farSpanX),
          (vz - farGrid.minZ) / Math.max(1, farSpanZ)
        );
      }
      return sampleGridBilinear(
        ultraFarGrid.elevationsM,
        ultraFarGrid.cols,
        ultraFarGrid.rows,
        (vx - ultraFarGrid.minX) / Math.max(1, uSpanX),
        (vz - ultraFarGrid.minZ) / Math.max(1, uSpanZ)
      );
    };

    const evalDepressedSceneY = (vx: number, vz: number): { sceneY: number; roadDistM: number } => {
      const rawSceneY = sampleCombinedDemElevM(vx, vz) + biasToSceneY;
      let sceneY = rawSceneY;
      let roadDistM = Infinity;
      const corr = spline.queryCorridorDistance(vx, vz, 5);
      if (corr) {
        roadDistM = corr.distToRoadM;
        if (corr.distToRoadM < FAR_DEPRESS_OUTER_M) {
          const depressedY = Math.min(
            rawSceneY + FAR_DEPRESS_DEPTH_M,
            corr.roadY + FAR_DEPRESS_DEPTH_M
          );
          if (corr.distToRoadM <= FAR_DEPRESS_INNER_M) {
            sceneY = depressedY;
          } else {
            const t = smoothstep01(
              (corr.distToRoadM - FAR_DEPRESS_INNER_M) /
                (FAR_DEPRESS_OUTER_M - FAR_DEPRESS_INNER_M)
            );
            sceneY = depressedY + (rawSceneY - depressedY) * t;
          }
        }
      }

      // Guarantee Tier 2 stays strictly beneath the ENTIRE actual Tier 1 square-chunk footprint
      // (whose outer corners reach ~1.93km from the road) so coarse Tier 2 triangles and z12 textures
      // can never intersect or z-fight with Tier 1's z15 surface.
      if (this.nearChunkMap.size > 0) {
        const baseNearCx = Math.floor(vx / NEAR_CHUNK_SIZE_M);
        const baseNearCz = Math.floor(vz / NEAR_CHUNK_SIZE_M);
        let minTier1DistSq = Infinity;
        let nearestNear: NearChunkRuntime | null = null;
        let nearestX = vx;
        let nearestZ = vz;
        for (let dx = -2; dx <= 2; dx++) {
          for (let dz = -2; dz <= 2; dz++) {
            const nc = this.nearChunkMap.get(packChunkKey(baseNearCx + dx, baseNearCz + dz));
            if (!nc) continue;
            const nx = Math.max(nc.originX, Math.min(vx, nc.originX + NEAR_CHUNK_SIZE_M));
            const nz = Math.max(nc.originZ, Math.min(vz, nc.originZ + NEAR_CHUNK_SIZE_M));
            const dSq = (vx - nx) * (vx - nx) + (vz - nz) * (vz - nz);
            if (dSq < minTier1DistSq) {
              minTier1DistSq = dSq;
              nearestNear = nc;
              nearestX = nx;
              nearestZ = nz;
            }
          }
        }

        if (nearestNear && minTier1DistSq < FAR_TIER1_NEST_BLEND_M * FAR_TIER1_NEST_BLEND_M) {
          const localNearFloorY = Math.min(
            rawSceneY,
            this.sampleNearChunkNeighborhoodMinY(nearestNear, nearestX, nearestZ)
          );
          const nestedTargetY = localNearFloorY - FAR_TIER1_FOOTPRINT_CLEARANCE_M;
          let tier1CapY: number;
          if (minTier1DistSq <= 0) {
            tier1CapY = nestedTargetY;
          } else {
            const nestT = smoothstep01(Math.sqrt(minTier1DistSq) / FAR_TIER1_NEST_BLEND_M);
            tier1CapY = nestedTargetY + (rawSceneY - nestedTargetY) * nestT;
          }
          if (tier1CapY < sceneY) {
            sceneY = tier1CapY;
          }
        }
      }

      return { sceneY, roadDistM };
    };

    const tmpColor = new THREE.Color();

    for (let i = 0; i < chunkCoords.length; i++) {
      const { cx, cz } = chunkCoords[i];
      const originX = cx * FAR_CHUNK_SIZE_M;
      const originZ = cz * FAR_CHUNK_SIZE_M;

      const positions = new Float32Array(vertCount * 3);
      const normals = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const topoRelief = new Float32Array(vertCount * 2);
      const topoScratch = { curvature: 0, topoAo: 1 };
      const heightsY = new Float32Array(vertCount);
      const slopesDeg = new Float32Array(vertCount);
      const covers = new Uint8Array(vertCount);
      const roadDists = new Float32Array(vertCount);

      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * FAR_CHUNK_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * FAR_CHUNK_STEP_M;
          const idx = r * dim + c;
          const evaluated = evalDepressedSceneY(vx, vz);
          heightsY[idx] = evaluated.sceneY;
          roadDists[idx] = evaluated.roadDistM;

          const pIdx = idx * 3;
          positions[pIdx] = vx;
          positions[pIdx + 1] = evaluated.sceneY;
          positions[pIdx + 2] = vz;
        }
      }

      // Compute seam-free normals & curvature/valley AO across neighboring chunk borders via continuous heightfield differences
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * FAR_CHUNK_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * FAR_CHUNK_STEP_M;
          const idx = r * dim + c;
          computeGridVertexTopoRelief(heightsY, dim, r, c, FAR_CHUNK_STEP_M, topoScratch);
          topoRelief[idx * 2] = topoScratch.curvature;
          topoRelief[idx * 2 + 1] = topoScratch.topoAo;

          const hL =
            c > 0 ? heightsY[idx - 1] : evalDepressedSceneY(vx - FAR_CHUNK_STEP_M, vz).sceneY;
          const hR =
            c < dim - 1 ? heightsY[idx + 1] : evalDepressedSceneY(vx + FAR_CHUNK_STEP_M, vz).sceneY;
          const hU =
            r > 0 ? heightsY[idx - dim] : evalDepressedSceneY(vx, vz - FAR_CHUNK_STEP_M).sceneY;
          const hD =
            r < dim - 1
              ? heightsY[idx + dim]
              : evalDepressedSceneY(vx, vz + FAR_CHUNK_STEP_M).sceneY;

          const dhdx = (hR - hL) / (FAR_CHUNK_STEP_M * 2);
          const dhdz = (hD - hU) / (FAR_CHUNK_STEP_M * 2);
          const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
          const nx = -dhdx * invLen;
          const ny = invLen;
          const nz = -dhdz * invLen;

          const pIdx = idx * 3;
          normals[pIdx] = nx;
          normals[pIdx + 1] = ny;
          normals[pIdx + 2] = nz;

          const slopeDeg = Math.acos(clamp(ny, 0, 1)) * (180 / Math.PI);
          slopesDeg[idx] = slopeDeg;
          const absElevM = sampleCombinedDemElevM(vx, vz) + biasToSceneY + spline.baseElevationM;

          let hasSat = false;
          let satR = 0;
          let satG = 0;
          let satB = 0;
          if (
            farGrid.rgb &&
            vx >= farGrid.minX &&
            vx <= farMaxX &&
            vz >= farGrid.minZ &&
            vz <= farMaxZ
          ) {
            const fc = clamp(Math.round((vx - farGrid.minX) / farGrid.stepM), 0, farGrid.cols - 1);
            const fr = clamp(Math.round((vz - farGrid.minZ) / farGrid.stepM), 0, farGrid.rows - 1);
            const sIdx = (fr * farGrid.cols + fc) * 3;
            hasSat = true;
            satR = farGrid.rgb[sIdx];
            satG = farGrid.rgb[sIdx + 1];
            satB = farGrid.rgb[sIdx + 2];
          }

          const distToRoadM = roadDists[idx];
          if (!Number.isFinite(distToRoadM)) {
            roadDists[idx] = 10000;
          }
          const cover = classifyVertexCover(
            absElevM,
            slopeDeg,
            treelineM,
            snowlineM,
            palette,
            satR,
            satG,
            satB,
            hasSat,
            vx,
            vz,
            seed,
            distToRoadM
          );
          covers[idx] = cover;

          computeSmoothTerrainVertexColor(
            tmpColor,
            cover,
            absElevM,
            slopeDeg,
            treelineM,
            snowlineM,
            palette,
            colorTable,
            satR,
            satG,
            satB,
            hasSat,
            vx,
            vz,
            seed,
            distToRoadM,
            0
          );

          const tone =
            0.95 +
            hash2D(
              Math.round(vx / FAR_CHUNK_STEP_M),
              Math.round(vz / FAR_CHUNK_STEP_M),
              seed + 919
            ) *
              0.10;
          colors[pIdx] = clamp(tmpColor.r * tone, 0, 1);
          colors[pIdx + 1] = clamp(tmpColor.g * tone, 0, 1);
          colors[pIdx + 2] = clamp(tmpColor.b * tone, 0, 1);
        }
      }

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geom.setAttribute('uv', new THREE.BufferAttribute(sharedUvs, 2));
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.setAttribute('aRoadDist', new THREE.BufferAttribute(roadDists, 1));
      geom.setAttribute('aTopoRelief', new THREE.BufferAttribute(topoRelief, 2));
      geom.setIndex(new THREE.BufferAttribute(sharedIndices, 1));
      geom.computeBoundingSphere();
      this.geometries.push(geom);

      const material = this.createTerrainMaterial(false);
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `terrain-far-${cx}-${cz}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.root.add(mesh);

      const runtime: FarChunkRuntime = {
        cx,
        cz,
        originX,
        originZ,
        centerX: originX + FAR_CHUNK_SIZE_M * 0.5,
        centerZ: originZ + FAR_CHUNK_SIZE_M * 0.5,
        mesh,
        material,
        satTexture: null,
        satCanvas: null,
        satPixels: null,
        satPixelsDim: 0,
        satState: 'idle',
        lastUsedTick: 0,
        heightsY,
        slopesDeg,
        covers,
      };
      this.farChunksList.push(runtime);
      this.farChunkMap.set(packChunkKey(cx, cz), runtime);
    }
  }

  private sampleNearChunkNeighborhoodMinY(
    nc: NearChunkRuntime,
    nearX: number,
    nearZ: number
  ): number {
    const gx = clamp((nearX - nc.originX) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1);
    const gz = clamp((nearZ - nc.originZ) / NEAR_VERTEX_STEP_M, 0, NEAR_GRID_DIM - 1);
    const cCenter = Math.round(gx);
    const rCenter = Math.round(gz);
    const cMin = Math.max(0, cCenter - 4);
    const cMax = Math.min(NEAR_GRID_DIM - 1, cCenter + 4);
    const rMin = Math.max(0, rCenter - 4);
    const rMax = Math.min(NEAR_GRID_DIM - 1, rCenter + 4);
    const h = nc.heightsY;
    let minH = Infinity;
    for (let r = rMin; r <= rMax; r++) {
      const rowOff = r * NEAR_GRID_DIM;
      for (let c = cMin; c <= cMax; c++) {
        const val = h[rowOff + c];
        if (val < minH) minH = val;
      }
    }
    return Number.isFinite(minH) ? minH : 0;
  }

  private sampleFarChunkNeighborhoodMinY(
    fc: FarChunkRuntime,
    nearX: number,
    nearZ: number
  ): number {
    const gx = clamp((nearX - fc.originX) / FAR_CHUNK_STEP_M, 0, FAR_CHUNK_GRID_DIM - 1);
    const gz = clamp((nearZ - fc.originZ) / FAR_CHUNK_STEP_M, 0, FAR_CHUNK_GRID_DIM - 1);
    const cCenter = Math.round(gx);
    const rCenter = Math.round(gz);
    const cMin = Math.max(0, cCenter - 2);
    const cMax = Math.min(FAR_CHUNK_GRID_DIM - 1, cCenter + 2);
    const rMin = Math.max(0, rCenter - 2);
    const rMax = Math.min(FAR_CHUNK_GRID_DIM - 1, rCenter + 2);
    const h = fc.heightsY;
    let minH = Infinity;
    for (let r = rMin; r <= rMax; r++) {
      const rowOff = r * FAR_CHUNK_GRID_DIM;
      for (let c = cMin; c <= cMax; c++) {
        const val = h[rowOff + c];
        if (val < minH) minH = val;
      }
    }
    return Number.isFinite(minH) ? minH : 0;
  }

  private buildUltraFarVistaMesh(
    ultraFarGrid: DemUltraFarGridSample,
    spline: CourseSpline3D,
    biasToSceneY: number,
    treelineM: number,
    snowlineM: number,
    palette: BiomeTerrainPalette,
    colorTable: PaletteColorTable,
    seed: number
  ): void {
    const { minX, minZ, stepM, cols, rows, elevationsM, tilesLoaded } = ultraFarGrid;
    const vertCount = cols * rows;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 3);
    const heightsY = new Float32Array(vertCount);
    const nestFactors = new Float32Array(vertCount);

    const maxX = minX + (cols - 1) * stepM;
    const maxZ = minZ + (rows - 1) * stepM;
    let minY = Infinity;
    let maxY = -Infinity;

    // Pass 1: Seamless nesting beneath Tier 2 chunks (-180m below local Tier 2 surface, zero inflation inside Tier 2),
    // progressive 1.25x alpine vertical exaggeration outside Tier 2, and 8km soft horizon rim drop
    for (let r = 0; r < rows; r++) {
      const vz = minZ + r * stepM;
      const v = 1 - r / (rows - 1);
      const edgeDistZ = Math.min(vz - minZ, maxZ - vz);
      const baseCz = Math.floor(vz / FAR_CHUNK_SIZE_M);

      for (let c = 0; c < cols; c++) {
        const vx = minX + c * stepM;
        const idx = r * cols + c;
        const rawSceneY = elevationsM[idx] + biasToSceneY;

        // Compute distance to nearest active Tier 2 6km x 6km chunk and track lowest local Tier 2 surface Y
        const baseCx = Math.floor(vx / FAR_CHUNK_SIZE_M);
        let minTier2DistSq = Infinity;
        let nearestFc: FarChunkRuntime | null = null;
        let nearestX = vx;
        let nearestZ = vz;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            const fc = this.farChunkMap.get(packChunkKey(baseCx + dx, baseCz + dz));
            if (!fc) continue;
            const nearX = Math.max(fc.originX, Math.min(vx, fc.originX + FAR_CHUNK_SIZE_M));
            const nearZ = Math.max(fc.originZ, Math.min(vz, fc.originZ + FAR_CHUNK_SIZE_M));
            const dSq = (vx - nearX) * (vx - nearX) + (vz - nearZ) * (vz - nearZ);
            if (dSq < minTier2DistSq) {
              minTier2DistSq = dSq;
              nearestFc = fc;
              nearestX = nearX;
              nearestZ = nearZ;
            }
          }
        }

        const nestT =
          minTier2DistSq <= 0
            ? 0
            : minTier2DistSq >= TIER3_NEST_BLEND_M * TIER3_NEST_BLEND_M
            ? 1
            : smoothstep01(Math.sqrt(minTier2DistSq) / TIER3_NEST_BLEND_M);
        nestFactors[idx] = nestT;

        const exagT = smoothstep01(Math.max(0, rawSceneY) / 250);
        const exagSceneY =
          rawSceneY > 0
            ? rawSceneY * (1 + (TIER3_VERTICAL_EXAGGERATION - 1) * exagT * nestT)
            : rawSceneY;

        let sceneY: number;
        if (nestT <= 0) {
          const tier2FloorY = nearestFc
            ? Math.min(
                rawSceneY,
                this.sampleFarChunkNeighborhoodMinY(nearestFc, nearestX, nearestZ)
              )
            : rawSceneY;
          sceneY = tier2FloorY + TIER3_NEST_DEPRESS_M;
        } else if (nestT < 1) {
          const tier2EdgeY = nearestFc
            ? Math.min(
                rawSceneY,
                this.sampleFarChunkNeighborhoodMinY(nearestFc, nearestX, nearestZ)
              )
            : rawSceneY;
          const nestedY = tier2EdgeY + TIER3_NEST_DEPRESS_M;
          sceneY = nestedY + (exagSceneY - nestedY) * nestT;
        } else {
          sceneY = exagSceneY;
        }

        const distFromEdgeM = Math.min(vx - minX, maxX - vx, edgeDistZ);
        if (distFromEdgeM < TIER3_RIM_TAPER_M) {
          const rimT = smoothstep01(1 - distFromEdgeM / TIER3_RIM_TAPER_M);
          sceneY -= rimT * TIER3_RIM_DROP_M;
        }

        if (sceneY < minY) minY = sceneY;
        if (sceneY > maxY) maxY = sceneY;
        heightsY[idx] = sceneY;

        const pIdx = idx * 3;
        positions[pIdx] = vx;
        positions[pIdx + 1] = sceneY;
        positions[pIdx + 2] = vz;

        const uvIdx = idx * 2;
        uvs[uvIdx] = c / (cols - 1);
        uvs[uvIdx + 1] = v;
      }
    }

    // Pass 2: 3D Normals & smooth continuous elevation/slope/satellite-harmonized alpine shading
    const normals = new Float32Array(vertCount * 3);
    const tmpColor = new THREE.Color();
    const rgbSample: [number, number, number] = [0, 0, 0];

    for (let r = 0; r < rows; r++) {
      const rPrev = r > 0 ? r - 1 : 0;
      const rNext = r < rows - 1 ? r + 1 : rows - 1;
      const spanZ = Math.max(stepM, (rNext - rPrev) * stepM);
      const vz = minZ + r * stepM;

      for (let c = 0; c < cols; c++) {
        const cPrev = c > 0 ? c - 1 : 0;
        const cNext = c < cols - 1 ? c + 1 : cols - 1;
        const spanX = Math.max(stepM, (cNext - cPrev) * stepM);
        const vx = minX + c * stepM;

        const idx = r * cols + c;
        const dhdx = (heightsY[r * cols + cNext] - heightsY[r * cols + cPrev]) / spanX;
        const dhdz = (heightsY[rNext * cols + c] - heightsY[rPrev * cols + c]) / spanZ;
        const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);
        const nx = -dhdx * invLen;
        const ny = invLen;
        const nz = -dhdz * invLen;

        const pIdx = idx * 3;
        normals[pIdx] = nx;
        normals[pIdx + 1] = ny;
        normals[pIdx + 2] = nz;

        const slopeDeg = Math.acos(clamp(ny, 0, 1)) * (180 / Math.PI);
        const absElevM = elevationsM[idx] + biasToSceneY + spline.baseElevationM;

        const hasSat = this.sampleActiveFarGridRgb255(vx, wzForRow(vz), rgbSample);
        const satR = hasSat ? rgbSample[0] : 0;
        const satG = hasSat ? rgbSample[1] : 0;
        const satB = hasSat ? rgbSample[2] : 0;

        const cover = classifyVertexCover(
          absElevM,
          slopeDeg,
          treelineM,
          snowlineM,
          palette,
          satR,
          satG,
          satB,
          hasSat,
          vx,
          vz,
          seed,
          Infinity
        );

        // Keep Tier 3 vertex coloring free of duplicate baked haze so scene.fog applies uniformly across all tiers
        const ultraFarAtmoT = 0;

        computeSmoothTerrainVertexColor(
          tmpColor,
          cover,
          absElevM,
          slopeDeg,
          treelineM,
          snowlineM,
          palette,
          colorTable,
          satR,
          satG,
          satB,
          hasSat,
          vx,
          vz,
          seed,
          Infinity,
          ultraFarAtmoT
        );

        const tone = 0.95 + hash2D(c, r, seed + 1223) * 0.10;
        colors[pIdx] = clamp(tmpColor.r * tone, 0, 1);
        colors[pIdx + 1] = clamp(tmpColor.g * tone, 0, 1);
        colors[pIdx + 2] = clamp(tmpColor.b * tone, 0, 1);
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(new THREE.BufferAttribute(buildGridIndices(cols, rows), 1));
    geom.computeBoundingSphere();
    this.geometries.push(geom);

    const material = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      polygonOffset: true,
      polygonOffsetFactor: 5,
      polygonOffsetUnits: 8,
      fog: true,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.name = 'terrain-ultra-far-vista';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.root.add(mesh);

    this.ultraFarVista = {
      mesh,
      material,
      minY: Number.isFinite(minY) ? minY : 0,
      maxY: Number.isFinite(maxY) ? maxY : 0,
      tilesLoaded,
    };
  }

  private buildHorizonWaterPlane(
    grid: { minX: number; minZ: number; stepM: number; cols: number; rows: number },
    seaLevelSceneY: number,
    waterColorHex: string
  ): void {
    const width = Math.max(185000, (grid.cols - 1) * grid.stepM + 16000);
    const depth = Math.max(185000, (grid.rows - 1) * grid.stepM + 16000);
    const centerX = grid.minX + ((grid.cols - 1) * grid.stepM) * 0.5;
    const centerZ = grid.minZ + ((grid.rows - 1) * grid.stepM) * 0.5;

    const geom = new THREE.PlaneGeometry(width, depth, 1, 1);
    geom.rotateX(-Math.PI / 2);
    this.geometries.push(geom);

    if (this.waterMaterial) {
      this.waterMaterial.dispose();
    }
    this.waterMaterial = new THREE.MeshLambertMaterial({
      color: new THREE.Color(waterColorHex),
      flatShading: false,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 3,
      fog: true,
    });

    this.waterMesh = new THREE.Mesh(geom, this.waterMaterial);
    this.waterMesh.name = 'terrain-horizon-water';
    this.waterMesh.position.set(centerX, seaLevelSceneY, centerZ);
    this.waterMesh.frustumCulled = false;
    this.waterMesh.matrixAutoUpdate = false;
    this.waterMesh.updateMatrix();
    this.root.add(this.waterMesh);
  }
}

function wzForRow(vz: number): number {
  return vz;
}
