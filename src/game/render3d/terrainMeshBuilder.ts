/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RouteTheme, SceneryBiomeId } from '../types.ts';
import { normalizeSceneryPresetId } from '../scenerySelector.ts';
import {
  CourseSpline3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import {
  ROAD_HALF_WIDTH_METERS,
  ROAD_SURFACE_ELEV_M,
  sampleRoadVergeApronY,
  VERGE_OUTER_HALF_WIDTH_METERS,
  type Render3DStylePreset,
} from './roadMeshBuilder.ts';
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
  NEAR_CHUNK_SIZE_M,
  NEAR_CORRIDOR_HALF_WIDTH_M,
  NEAR_GRID_DIM,
  NEAR_VERTEX_STEP_M,
  sampleDemTerrainForCourse,
  sampleRgbBilinear,
  TileFetchPool,
  ULTRA_FAR_BASE_STEP_M,
  ULTRA_FAR_MAX_DIM,
} from './demGridSampler3d.ts';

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
const ROAD_BED_OFFSET_M = -1.6;
const ROAD_CUT_BANK_SLOPE = 0.55;
const ROAD_TRIANGLE_OMIT_RADIUS_M = 13.0;
const ROAD_CENTROID_GUARD_RADIUS_M = 10.0;
const ROAD_CENTROID_MAX_Y_OFFSET_M = -0.35;
const ROAD_CENTROID_CLAMP_OFFSET_M = -0.55;
const ROAD_NO_WATER_RADIUS_M = 30.0;

const FAR_DEPRESS_INNER_M = 1200;
const FAR_DEPRESS_OUTER_M = 2000;
const FAR_DEPRESS_DEPTH_M = -120.0;

const FAR_CHUNK_GRID_DIM = 25; // 25x25 vertices over 6000m x 6000m -> 250m vertex step
const FAR_CHUNK_STEP_M = FAR_CHUNK_SIZE_M / (FAR_CHUNK_GRID_DIM - 1);
const FAR_CHUNK_CULL_RADIUS_M = 36000;
const FAR_CHUNK_CULL_RADIUS_SQ = FAR_CHUNK_CULL_RADIUS_M * FAR_CHUNK_CULL_RADIUS_M;

export const TIER3_VERTICAL_EXAGGERATION = 1.20;
const TIER3_NEST_DEPRESS_M = -180.0;
const TIER3_NEST_BLEND_M = 3500.0;
const TIER3_RIM_TAPER_M = 5000;
const TIER3_RIM_DROP_M = 340.0;
const SYNTHETIC_ULTRA_FAR_PAD_M = 40000;

const NEAR_CHUNK_CULL_RADIUS_M = 4500;
const NEAR_CHUNK_CULL_RADIUS_SQ = NEAR_CHUNK_CULL_RADIUS_M * NEAR_CHUNK_CULL_RADIUS_M;

const SAT_TINT_BLEND = 0.16;
const CLIFF_SLOPE_DEG = 28.0;

// Camera-streamed chunked Tier 2 (Z=12) + LRU high-res Tier 1 (512x512, Z=14) satellite baker tuning
const NEAR_SAT_ZOOM = 14;
const NEAR_SAT_FALLBACK_ZOOM = 12;
const NEAR_SAT_TEX_SIZE = 512;
const NEAR_SAT_STREAM_RADIUS_M = 3500;
const NEAR_SAT_STREAM_RADIUS_SQ = NEAR_SAT_STREAM_RADIUS_M * NEAR_SAT_STREAM_RADIUS_M;
const NEAR_SAT_PREVIEW_RADIUS_M = 5500;
const NEAR_SAT_PREVIEW_RADIUS_SQ = NEAR_SAT_PREVIEW_RADIUS_M * NEAR_SAT_PREVIEW_RADIUS_M;
const NEAR_SAT_LRU_CAPACITY = 48;
const NEAR_SAT_BATCH_SIZE = 2;

const FAR_SAT_ZOOM = 12;
const FAR_SAT_FALLBACK_ZOOM = 11;
const FAR_SAT_TEX_SIZE = 512;
const FAR_SAT_LOCAL_RADIUS_M = 16000;
const FAR_SAT_LOCAL_RADIUS_SQ = FAR_SAT_LOCAL_RADIUS_M * FAR_SAT_LOCAL_RADIUS_M;
const FAR_SAT_STREAM_RADIUS_M = 30000;
const FAR_SAT_STREAM_RADIUS_SQ = FAR_SAT_STREAM_RADIUS_M * FAR_SAT_STREAM_RADIUS_M;
const FAR_SAT_LRU_CAPACITY = 64;
const FAR_SAT_BATCH_SIZE = 2;

const SAT_GAMMA_LIFT = 1.08;
const SAT_CONTRAST_BOOST = 1.14;
const SAT_UNSHARP_AMOUNT = 0.42;
const SAT_SATURATION_BOOST = 1.18;
const SAT_BIOME_TINT_BLEND = 0.08;
const GHOST_ROAD_ERASE_INNER_M = 4.6;
const GHOST_ROAD_ERASE_OUTER_M = 8.5;
const SAT_CLIFF_SLOPE_START_DEG = 30.0;
const SAT_CLIFF_SLOPE_FULL_DEG = 48.0;
const FAR_SAT_CLIFF_MAX_BLEND = 0.32;
const NEAR_SAT_CLIFF_MAX_BLEND = 0.34;
const SAT_TILE_POOL_MAX_ENTRIES = 280;

// Precomputed sRGB [0..255] -> lifted sRGB [0..1] LUT (avoids Math.pow inside texel loops)
const GAMMA_LIFT_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = Math.pow(i / 255, 1 / SAT_GAMMA_LIFT);
  GAMMA_LIFT_LUT[i] = Math.min(1, Math.max(0, c + 0.01 * (1 - c)));
}

export interface Terrain3DBuildOptions {
  satelliteOverlayEnabled?: boolean;
  maxAnisotropy?: number;
  initialCameraPos?: THREE.Vector3 | null;
  getCameraPos?: () => THREE.Vector3 | null;
  onTextureUpdated?: () => void;
  demDatasetOverride?: DemTerrainDataset;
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
  isCoastalRegion?: boolean;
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
    meadow: '#a99754',
    forest: '#5c6e42',
    farmland: '#c4a664',
    rock: '#a86b4c',
    snow: '#eef2f5',
    water: '#327794',
    arid: '#c69a60',
    isAridRegion: true,
    syntheticReliefScale: 0.72,
    syntheticRidgeScale: 260,
  },
  city: {
    meadow: '#58854c',
    forest: '#385e3e',
    farmland: '#6e8c55',
    rock: '#78808a',
    snow: '#e8eef5',
    water: '#33658a',
    arid: '#8c897d',
    syntheticReliefScale: 0.32,
    syntheticRidgeScale: 90,
  },
  desert: {
    meadow: '#b8945c',
    forest: '#5a7347',
    farmland: '#b8a25e',
    rock: '#b55b3c',
    snow: '#f1ece4',
    water: '#2a7899',
    arid: '#d8a566',
    isAridRegion: true,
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
    meadow: '#75944c',
    forest: '#38633e',
    farmland: '#a89c52',
    rock: '#aba393',
    snow: '#f0f4f8',
    water: '#1273b5',
    arid: '#bfa36f',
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
    meadow: '#7f9144',
    forest: '#3d5e37',
    farmland: '#b89f54',
    rock: '#a68d6d',
    snow: '#f2f1eb',
    water: '#2a6f9c',
    arid: '#c49b62',
    syntheticReliefScale: 0.62,
    syntheticRidgeScale: 195,
  },
};

function resolveBiomeId(theme?: RouteTheme | string | null): SceneryBiomeId {
  const preset = normalizeSceneryPresetId(theme);
  if (preset === 'alpine-foothills') return 'alpine';
  if (preset === 'front-range') return 'arid';
  if (preset === 'ardennes') return 'northern-classics';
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
 * Fast O(1) procedural mountain range heightfield out to ~40 km for synthetic / non-GPX courses.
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

  const macroChain = fbm2D(x * 0.000075, z * 0.000075, seed + 211, 3);
  const ridgeA = 1 - Math.abs(fbm2D(x * 0.00020, z * 0.00020, seed + 109, 4) * 2 - 1);
  const ridgeB = 1 - Math.abs(fbm2D(x * 0.00042, z * 0.00042, seed + 409, 3) * 2 - 1);
  const ridgePeak = ridgeA * ridgeA * 0.72 + ridgeB * ridgeB * 0.28;

  const farRamp = smoothstep01((distToBounds - 1200) / 10000);
  const massifRamp = smoothstep01((distToBounds - 7000) / 14000);
  const boldPeaks =
    ridgePeak * palette.syntheticRidgeScale * (1.25 + 1.05 * macroChain) * (0.45 + 0.85 * massifRamp);
  const baseHills =
    (fbm2D(x * 0.00032, z * 0.00032, seed + 17, 2) - 0.45) *
    (110 * palette.syntheticReliefScale);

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
  preset: Render3DStylePreset,
  maxAnisotropy: number
): void {
  if (preset === 'n64') {
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapNearestFilter;
    tex.anisotropy = 1;
  } else {
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  }
  tex.needsUpdate = true;
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(resolve, 0);
    } else {
      resolve();
    }
  });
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
  /** Final carved scene Y heights (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  heightsY: Float32Array;
  /** Surface slope in degrees (NEAR_GRID_DIM * NEAR_GRID_DIM) for cliff rock blending */
  slopesDeg: Float32Array;
  /** Cover IDs (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  covers: Uint8Array;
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

      // Checkerboard alternating diagonals for crisp, organic N64 low-poly mountain facets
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
 * Unified visible ground-height query combining road tarmac (`<=3.75m`), attached road verge apron
 * (`3.75m..16m`), and carved terrain height beyond `16m` so clutter and scenery sit flush everywhere.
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
    return Math.max(terrainY, sampleRoadVergeApronY(hit.distToCenterM, hit.roadY));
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

  private nearChunksList: NearChunkRuntime[] = [];
  private nearChunkMap = new Map<number, NearChunkRuntime>();
  private farChunksList: FarChunkRuntime[] = [];
  private farChunkMap = new Map<number, FarChunkRuntime>();
  private ultraFarVista: UltraFarVistaRuntime | null = null;
  private geometries: THREE.BufferGeometry[] = [];

  private stylePreset: Render3DStylePreset = 'gamecube';
  private maxAnisotropy = 4;
  private satelliteOverlayEnabled = true;
  private disposed = false;

  // Camera-streamed stylized satellite baker state
  private bakeSessionToken = 0;
  private activeSpline: CourseSpline3D | null = null;
  private activeStylization: BiomeStylizationRgb | null = null;
  private activeSeed = 0;
  private visTick = 0;
  private satPipelineRunning = false;
  private nearBakeSummaryLogged = false;
  private satTilePool = new TileFetchPool({
    maxConcurrent: 6,
    timeoutMs: 6000,
    maxRetries: 1,
    retryDelayMs: 350,
    maxCacheEntries: SAT_TILE_POOL_MAX_ENTRIES,
  });
  private lastCameraX = 0;
  private lastCameraZ = 0;
  private getCameraPos: (() => THREE.Vector3 | null) | null = null;
  private onTextureUpdated: (() => void) | null = null;

  // Pre-allocated scratch buffers for zero-GC queries & unsharp texture passes
  private readonly scratchRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly bakeRgbScratch = new Float32Array(
    Math.max(NEAR_SAT_TEX_SIZE, FAR_SAT_TEX_SIZE) *
      Math.max(NEAR_SAT_TEX_SIZE, FAR_SAT_TEX_SIZE) *
      3
  );

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'terrain-3d-root';
  }

  public async buildForCourse(
    spline: CourseSpline3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    stylePreset: Render3DStylePreset,
    isCancelled?: () => boolean,
    options?: Terrain3DBuildOptions
  ): Promise<boolean> {
    if (this.disposed) return false;
    this.stylePreset = stylePreset;
    if (typeof options?.satelliteOverlayEnabled === 'boolean') {
      this.satelliteOverlayEnabled = options.satelliteOverlayEnabled;
    }
    if (typeof options?.maxAnisotropy === 'number' && Number.isFinite(options.maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, options.maxAnisotropy);
    }
    this.getCameraPos = options?.getCameraPos ?? null;
    this.onTextureUpdated = options?.onTextureUpdated ?? null;
    const initCam = options?.getCameraPos?.() ?? options?.initialCameraPos ?? null;
    if (initCam) {
      this.lastCameraX = initCam.x;
      this.lastCameraZ = initCam.z;
    } else {
      this.lastCameraX = 0;
      this.lastCameraZ = 0;
    }

    const biomeId = resolveBiomeId(biome ?? course.theme);
    const palette = BIOME_TERRAIN_PALETTES[biomeId];
    const seed = hashString(course.id || course.name || biomeId);

    // Latitude-aware regional treeline and snowline (meters ASL)
    const treelineM = clamp(3900 - Math.abs(spline.meanLat) * 45, 850, 3400);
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
    const colorTable = buildPaletteColorTable(palette);
    const stylization = extractBiomeStylizationRgb(palette, colorTable);
    const biasToSceneY = dataset.demVerticalBiasM - spline.baseElevationM;
    this.activeStylization = stylization;
    this.activeSeed = seed;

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

  public getSatelliteOverlayEnabled(): boolean {
    return this.satelliteOverlayEnabled;
  }

  public getSeaLevelSceneY(): number | null {
    return this.seaLevelSceneY;
  }

  public setSatelliteOverlayEnabled(enabled: boolean): void {
    this.satelliteOverlayEnabled = enabled;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      this.applyMaterialTextureState(chunk.material, chunk.satTexture);
    }
    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      this.applyMaterialTextureState(chunk.material, chunk.satTexture);
    }
    if (enabled && this.activeSpline?.hasRealGeo && typeof document !== 'undefined' && !this.disposed) {
      if (!this.satPipelineRunning && this.hasPendingSatelliteWork()) {
        void this.runProgressiveSatellitePipeline(this.bakeSessionToken);
      }
    }
  }

  public setStylePreset(preset: Render3DStylePreset, maxAnisotropy?: number): void {
    this.stylePreset = preset;
    if (typeof maxAnisotropy === 'number' && Number.isFinite(maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, maxAnisotropy);
    }
    const isN64 = preset === 'n64';

    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.material.flatShading !== isN64) {
        chunk.material.flatShading = isN64;
        chunk.material.needsUpdate = true;
      }
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, preset, this.maxAnisotropy);
      }
    }

    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      if (chunk.material.flatShading !== isN64) {
        chunk.material.flatShading = isN64;
        chunk.material.needsUpdate = true;
      }
      if (chunk.satTexture) {
        applyTerrainTextureFiltering(chunk.satTexture, preset, this.maxAnisotropy);
      }
    }

    if (this.ultraFarVista && this.ultraFarVista.material.flatShading !== isN64) {
      this.ultraFarVista.material.flatShading = isN64;
      this.ultraFarVista.material.needsUpdate = true;
    }

    if (this.waterMaterial && this.waterMaterial.flatShading !== isN64) {
      this.waterMaterial.flatShading = isN64;
      this.waterMaterial.needsUpdate = true;
    }
  }

  /**
   * Distance-culls Tier 1 and Tier 2 chunks, tracks LRU timestamps, and resumes camera-streamed
   * satellite baking if local chunks need high-res detail (strictly zero per-frame allocations).
   */
  public updateVisibility(cameraPos: THREE.Vector3): void {
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    this.lastCameraX = camX;
    this.lastCameraZ = camZ;
    this.visTick++;

    let hasPendingSat = false;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      chunk.mesh.visible = distSq <= NEAR_CHUNK_CULL_RADIUS_SQ;
      if (distSq <= NEAR_SAT_STREAM_RADIUS_SQ) {
        chunk.lastUsedTick = this.visTick;
        if (!hasPendingSat && (chunk.satState === 'idle' || chunk.satState === 'overview')) {
          hasPendingSat = true;
        }
      }
    }

    for (let i = 0; i < this.farChunksList.length; i++) {
      const chunk = this.farChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      chunk.mesh.visible = distSq <= FAR_CHUNK_CULL_RADIUS_SQ;
      if (distSq <= FAR_SAT_STREAM_RADIUS_SQ) {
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
      const top = h00 + (h10 - h00) * fx;
      const bot = h01 + (h11 - h01) * fx;
      return top + (bot - top) * fz;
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
      const top = h00 + (h10 - h00) * fx;
      const bot = h01 + (h11 - h01) * fx;
      return top + (bot - top) * fz;
    }

    return 0;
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

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearMeshes();
    this.getCameraPos = null;
    this.onTextureUpdated = null;
    if (this.waterMaterial) {
      this.waterMaterial.dispose();
      this.waterMaterial = null;
    }
  }

  private createTerrainMaterial(): THREE.MeshLambertMaterial {
    return new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: this.stylePreset === 'n64',
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
  }

  /**
   * Cleanly switches a chunk material between stylized satellite texture and vertex colors,
   * preventing double-darkening from vertex colors multiplying the satellite map.
   */
  private applyMaterialTextureState(
    mat: THREE.MeshLambertMaterial,
    tex: THREE.CanvasTexture | null
  ): void {
    const useSat = this.satelliteOverlayEnabled && tex !== null;
    if (useSat) {
      mat.map = tex;
      mat.color.setHex(0xffffff);
      mat.vertexColors = false;
    } else {
      mat.map = null;
      mat.color.setHex(0xffffff);
      mat.vertexColors = true;
    }
    mat.needsUpdate = true;
  }

  private clearMeshes(): void {
    // Cancel any in-flight async ESRI tile fetches and texture bakes
    this.bakeSessionToken++;
    this.satPipelineRunning = false;
    this.nearBakeSummaryLogged = false;
    this.visTick = 0;
    this.seaLevelSceneY = null;
    this.satTilePool.clear();
    this.activeSpline = null;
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
    const camX = this.lastCameraX;
    const camZ = this.lastCameraZ;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle' && chunk.satState !== 'overview') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      if (dx * dx + dz * dz <= NEAR_SAT_STREAM_RADIUS_SQ) return true;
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
   * - Local Tier 2 (6km x 6km, Z=12, 512x512) within 16km + instant Tier 1 previews
   * - Local Tier 1 (480m x 480m, Z=14, 512x512) within 3.5km managed by 48-slot LRU cache
   * - Remaining Tier 2 chunks within 30km (64-slot LRU cache) while continually yielding to local Tier 1 movement
   */
  private async runProgressiveSatellitePipeline(sessionToken: number): Promise<void> {
    if (this.satPipelineRunning) return;
    const spline = this.activeSpline;
    const stylization = this.activeStylization;
    if (!spline || !spline.hasRealGeo || !stylization || typeof document === 'undefined') {
      return;
    }

    this.satPipelineRunning = true;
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

        // Priority 1: Local Tier 2 chunks within 16km so nearby hills and Tier 1 previews appear fast
        const localFar = this.collectIdleFarCandidates(camX, camZ, FAR_SAT_LOCAL_RADIUS_SQ);
        if (localFar.length > 0) {
          await this.processFarSatBatch(sessionToken, localFar, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          if (!loggedOverview) {
            loggedOverview = true;
            this.logSatDiagnostics('overview');
          }
          continue;
        }

        // Priority 2: High-res Z=14 Tier 1 chunks within 3.5km of active camera
        const nearCands = this.collectNearSatCandidates(camX, camZ, NEAR_SAT_STREAM_RADIUS_SQ);
        if (nearCands.length > 0) {
          await this.processNearSatBatch(sessionToken, nearCands, spline, stylization);
          if (this.isSessionStale(sessionToken)) return;
          continue;
        }

        // Priority 3: Extended Tier 2 chunks out to 30km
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
      this.satPipelineRunning = false;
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
    const out: Array<{ chunk: NearChunkRuntime; distSq: number }> = [];
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle' && chunk.satState !== 'overview') continue;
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

  private async processFarSatBatch(
    sessionToken: number,
    candidates: Array<{ chunk: FarChunkRuntime; distSq: number }>,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb
  ): Promise<void> {
    const batchCount = Math.min(FAR_SAT_BATCH_SIZE, candidates.length);
    const batch: FarChunkRuntime[] = [];
    const requests: Array<{ key: string; url: string }> = [];

    for (let i = 0; i < batchCount; i++) {
      const chunk = candidates[i].chunk;
      chunk.satState = 'baking';
      batch.push(chunk);
      this.enqueueRectTiles(
        spline,
        chunk.originX,
        chunk.originZ,
        chunk.originX + FAR_CHUNK_SIZE_M,
        chunk.originZ + FAR_CHUNK_SIZE_M,
        FAR_SAT_ZOOM,
        requests
      );
    }

    await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
    if (this.isSessionStale(sessionToken)) return;

    // Fallback Z=11 fetch for any batch chunk where one or more Z=12 tiles failed
    const fallbackReqs: Array<{ key: string; url: string }> = [];
    for (let i = 0; i < batch.length; i++) {
      const chunk = batch[i];
      if (
        this.hasMissingPrimaryTiles(
          spline,
          chunk.originX,
          chunk.originZ,
          chunk.originX + FAR_CHUNK_SIZE_M,
          chunk.originZ + FAR_CHUNK_SIZE_M,
          FAR_SAT_ZOOM
        )
      ) {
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

    let attachedAny = false;
    for (let i = 0; i < batch.length; i++) {
      if (this.isSessionStale(sessionToken)) return;
      const chunk = batch[i];
      const baked = await this.bakeFarChunkSatelliteTexture(
        sessionToken,
        chunk,
        FAR_SAT_ZOOM,
        FAR_SAT_FALLBACK_ZOOM,
        spline,
        stylization,
        this.activeSeed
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
        chunk.satState = 'ready';
        chunk.lastUsedTick = ++this.visTick;
        this.applyMaterialTextureState(chunk.material, baked.tex);
        if (prevTex && prevTex !== baked.tex) {
          prevTex.dispose();
        }
        this.drapeTier2PreviewsAroundCamera(this.lastCameraX, this.lastCameraZ);
        attachedAny = true;
      } else {
        chunk.satState = 'failed';
      }
      await yieldToMainThread();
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
    const batchCount = Math.min(NEAR_SAT_BATCH_SIZE, candidates.length);
    const batch: NearChunkRuntime[] = [];
    const requests: Array<{ key: string; url: string }> = [];

    for (let i = 0; i < batchCount; i++) {
      const chunk = candidates[i].chunk;
      chunk.satState = 'baking';
      batch.push(chunk);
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

    await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
    if (this.isSessionStale(sessionToken)) return;

    // Fetch Z=12 fallback tiles if any Z=14 tile in the chunk failed
    const fallbackReqs: Array<{ key: string; url: string }> = [];
    for (let i = 0; i < batch.length; i++) {
      const chunk = batch[i];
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
          NEAR_SAT_FALLBACK_ZOOM,
          fallbackReqs
        );
      }
    }
    if (fallbackReqs.length > 0) {
      await this.satTilePool.fetchAll(fallbackReqs, () => this.isSessionStale(sessionToken));
      if (this.isSessionStale(sessionToken)) return;
    }

    let attachedAny = false;
    for (let i = 0; i < batch.length; i++) {
      if (this.isSessionStale(sessionToken)) return;
      const chunk = batch[i];
      const tex = await this.bakeNearChunkSatelliteTexture(
        sessionToken,
        chunk,
        NEAR_SAT_ZOOM,
        NEAR_SAT_FALLBACK_ZOOM,
        spline,
        stylization,
        this.activeSeed
      );
      if (this.isSessionStale(sessionToken)) {
        tex?.dispose();
        return;
      }
      if (tex) {
        this.evictNearLruIfNeeded(NEAR_SAT_LRU_CAPACITY - 1);
        const prevTex = chunk.satTexture;
        chunk.satTexture = tex;
        chunk.satState = 'ready';
        chunk.lastUsedTick = ++this.visTick;
        this.applyMaterialTextureState(chunk.material, tex);
        if (prevTex && prevTex !== tex) {
          prevTex.dispose();
        }
        attachedAny = true;
      } else {
        chunk.satState = 'failed';
        if (!chunk.satTexture) {
          this.applyMaterialTextureState(chunk.material, null);
        }
      }
      await yieldToMainThread();
    }

    if (attachedAny && !this.isSessionStale(sessionToken)) {
      this.onTextureUpdated?.();
    }
  }

  private evictNearLruIfNeeded(maxKeep: number): void {
    let readyCount = this.countReadyNearChunks();
    let evictedVisible = false;
    while (readyCount > maxKeep) {
      let victim: NearChunkRuntime | null = null;
      let victimScore = Infinity;
      for (let i = 0; i < this.nearChunksList.length; i++) {
        const c = this.nearChunksList[i];
        if (c.satState !== 'ready') continue;
        const dx = c.centerX - this.lastCameraX;
        const dz = c.centerZ - this.lastCameraZ;
        const inActiveZone = dx * dx + dz * dz <= NEAR_SAT_STREAM_RADIUS_SQ;
        // Prefer evicting chunks outside active 3.5km zone first, oldest LRU tick first
        const score = (inActiveZone ? 1e12 : 0) + c.lastUsedTick;
        if (score < victimScore) {
          victimScore = score;
          victim = c;
        }
      }
      if (!victim) break;
      const oldTex = victim.satTexture;
      victim.satTexture = null;
      victim.satState = 'idle';
      this.applyMaterialTextureState(victim.material, null);
      oldTex?.dispose();
      readyCount--;

      const vdx = victim.centerX - this.lastCameraX;
      const vdz = victim.centerZ - this.lastCameraZ;
      if (vdx * vdx + vdz * vdz <= NEAR_CHUNK_CULL_RADIUS_SQ) {
        evictedVisible = true;
      }
    }
    if (evictedVisible) {
      this.drapeTier2PreviewsAroundCamera(this.lastCameraX, this.lastCameraZ);
    }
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
      victim.satState = 'idle';
      this.applyMaterialTextureState(victim.material, null);
      oldTex?.dispose();
      readyCount--;
    }
  }

  /**
   * Drapes instant UV-cropped previews from ready 6km x 6km Tier 2 chunks onto overlapping idle
   * Tier 1 chunks within 5.5km of the camera (compositing boundary straddlers into a small 64x64 preview).
   */
  private drapeTier2PreviewsAroundCamera(camX: number, camZ: number): void {
    const invFarSpan = 1 / FAR_CHUNK_SIZE_M;
    const repeatUV = NEAR_CHUNK_SIZE_M * invFarSpan;

    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle') continue;
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      if (dx * dx + dz * dz > NEAR_SAT_PREVIEW_RADIUS_SQ) continue;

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
        if (!fc || !fc.satTexture) continue;
        const previewTex = fc.satTexture.clone() as THREE.CanvasTexture;
        previewTex.colorSpace = THREE.SRGBColorSpace;
        previewTex.wrapS = THREE.ClampToEdgeWrapping;
        previewTex.wrapT = THREE.ClampToEdgeWrapping;
        previewTex.repeat.set(repeatUV, repeatUV);
        previewTex.offset.set(
          (x0 - fc.originX) * invFarSpan,
          1 - (z1 - fc.originZ) * invFarSpan
        );
        applyTerrainTextureFiltering(previewTex, this.stylePreset, this.maxAnisotropy);
        const prevTex = chunk.satTexture;
        chunk.satTexture = previewTex;
        chunk.satState = 'overview';
        this.applyMaterialTextureState(chunk.material, previewTex);
        if (prevTex && prevTex !== previewTex) prevTex.dispose();
        continue;
      }

      // Boundary straddler: verify overlapping Tier 2 chunks have baked canvases before compositing 64x64 preview
      let allReady = true;
      for (let fx = fcx0; fx <= fcx1 && allReady; fx++) {
        for (let fz = fcz0; fz <= fcz1; fz++) {
          const fc = this.farChunkMap.get(packChunkKey(fx, fz));
          if (!fc || !fc.satCanvas) {
            allReady = false;
            break;
          }
        }
      }
      if (!allReady) continue;

      const miniSize = 64;
      const miniCanvas = document.createElement('canvas');
      miniCanvas.width = miniSize;
      miniCanvas.height = miniSize;
      const ctx = miniCanvas.getContext('2d');
      if (!ctx) continue;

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
      applyTerrainTextureFiltering(previewTex, this.stylePreset, this.maxAnisotropy);
      const prevTex = chunk.satTexture;
      chunk.satTexture = previewTex;
      chunk.satState = 'overview';
      this.applyMaterialTextureState(chunk.material, previewTex);
      if (prevTex && prevTex !== previewTex) prevTex.dispose();
    }
  }

  /**
   * Pass 2 of satellite texture baking: 3x3 unsharp crispness filter from `this.bakeRgbScratch` -> RGBA ImageData.
   */
  private writeSharpenedImageData(texSize: number, imgData: ImageData): void {
    const scratch = this.bakeRgbScratch;
    const data = imgData.data;
    const rowStride = texSize * 3;
    const amount = SAT_UNSHARP_AMOUNT;

    for (let py = 0; py < texSize; py++) {
      const interiorY = py > 0 && py < texSize - 1;
      for (let px = 0; px < texSize; px++) {
        const cIdx = (py * texSize + px) * 3;
        let r = scratch[cIdx];
        let g = scratch[cIdx + 1];
        let b = scratch[cIdx + 2];

        if (interiorY && px > 0 && px < texSize - 1) {
          const u = cIdx - rowStride;
          const d = cIdx + rowStride;
          const l = cIdx - 3;
          const ri = cIdx + 3;
          const ul = u - 3;
          const ur = u + 3;
          const dl = d - 3;
          const dr = d + 3;

          const blurR =
            (4 * r +
              2 * (scratch[u] + scratch[d] + scratch[l] + scratch[ri]) +
              (scratch[ul] + scratch[ur] + scratch[dl] + scratch[dr])) *
            0.0625;
          const blurG =
            (4 * g +
              2 * (scratch[u + 1] + scratch[d + 1] + scratch[l + 1] + scratch[ri + 1]) +
              (scratch[ul + 1] + scratch[ur + 1] + scratch[dl + 1] + scratch[dr + 1])) *
            0.0625;
          const blurB =
            (4 * b +
              2 * (scratch[u + 2] + scratch[d + 2] + scratch[l + 2] + scratch[ri + 2]) +
              (scratch[ul + 2] + scratch[ur + 2] + scratch[dl + 2] + scratch[dr + 2])) *
            0.0625;

          r = clamp(r + (r - blurR) * amount, 0, 1);
          g = clamp(g + (g - blurG) * amount, 0, 1);
          b = clamp(b + (b - blurB) * amount, 0, 1);
        }

        const outIdx = (py * texSize + px) * 4;
        data[outIdx] = clamp(Math.round(r * 255), 0, 255);
        data[outIdx + 1] = clamp(Math.round(g * 255), 0, 255);
        data[outIdx + 2] = clamp(Math.round(b * 255), 0, 255);
        data[outIdx + 3] = 255;
      }
    }
  }

  /**
   * Bakes one 512x512 stylized ESRI Z=12 (fallback Z=11) CanvasTexture for a 6km x 6km Tier 2 chunk.
   */
  private async bakeFarChunkSatelliteTexture(
    sessionToken: number,
    chunk: FarChunkRuntime,
    primaryZoom: number,
    fallbackZoom: number,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb,
    seed: number
  ): Promise<{ tex: THREE.CanvasTexture; canvas: HTMLCanvasElement } | null> {
    const texSize = FAR_SAT_TEX_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(texSize, texSize);
    const scratch = this.bakeRgbScratch;
    const rgbSample: [number, number, number] = [0, 0, 0];
    let validHits = 0;

    for (let py = 0; py < texSize; py++) {
      if (py > 0 && (py & 127) === 0) {
        await yieldToMainThread();
        if (this.isSessionStale(sessionToken)) return null;
      }

      const vFrac = py / (texSize - 1);
      const wz = chunk.originZ + vFrac * FAR_CHUNK_SIZE_M;
      const coverRow = clamp(Math.round(vFrac * (FAR_CHUNK_GRID_DIM - 1)), 0, FAR_CHUNK_GRID_DIM - 1);

      for (let px = 0; px < texSize; px++) {
        const uFrac = px / (texSize - 1);
        const wx = chunk.originX + uFrac * FAR_CHUNK_SIZE_M;
        const { lat, lon } = spline.localXZToLatLon(wx, wz);

        const tpPrimary = latLonToTilePixel(lat, lon, primaryZoom);
        let tilePixels = this.satTilePool.get(`sat:${primaryZoom}/${tpPrimary.tx}/${tpPrimary.ty}`);
        let samplePx = tpPrimary.px;
        let samplePy = tpPrimary.py;

        if (!tilePixels && fallbackZoom !== primaryZoom) {
          const tpFb = latLonToTilePixel(lat, lon, fallbackZoom);
          tilePixels = this.satTilePool.get(`sat:${fallbackZoom}/${tpFb.tx}/${tpFb.ty}`);
          samplePx = tpFb.px;
          samplePy = tpFb.py;
        }

        let r: number;
        let g: number;
        let b: number;

        if (tilePixels) {
          validHits++;
          sampleRgbBilinear(tilePixels, samplePx, samplePy, rgbSample);
          r = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[0]), 0, 255)];
          g = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[1]), 0, 255)];
          b = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[2]), 0, 255)];

          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = clamp(lum + (r - lum) * SAT_SATURATION_BOOST, 0, 1);
          g = clamp(lum + (g - lum) * SAT_SATURATION_BOOST, 0, 1);
          b = clamp(lum + (b - lum) * SAT_SATURATION_BOOST, 0, 1);

          // Local contrast lift (1.14x around mid-gray)
          r = clamp(0.5 + (r - 0.5) * SAT_CONTRAST_BOOST, 0, 1);
          g = clamp(0.5 + (g - 0.5) * SAT_CONTRAST_BOOST, 0, 1);
          b = clamp(0.5 + (b - 0.5) * SAT_CONTRAST_BOOST, 0, 1);

          // Subtle biome harmony tint (<= 10%)
          r = r * (1 - SAT_BIOME_TINT_BLEND) + stylization.midR * SAT_BIOME_TINT_BLEND;
          g = g * (1 - SAT_BIOME_TINT_BLEND) + stylization.midG * SAT_BIOME_TINT_BLEND;
          b = b * (1 - SAT_BIOME_TINT_BLEND) + stylization.midB * SAT_BIOME_TINT_BLEND;
        } else {
          const coverCol = clamp(
            Math.round(uFrac * (FAR_CHUNK_GRID_DIM - 1)),
            0,
            FAR_CHUNK_GRID_DIM - 1
          );
          const cover = chunk.covers[coverRow * FAR_CHUNK_GRID_DIM + coverCol] ?? COVER_MEADOW;
          r = stylization.coverSrgb[cover * 3];
          g = stylization.coverSrgb[cover * 3 + 1];
          b = stylization.coverSrgb[cover * 3 + 2];
        }

        // Steep-slope rock strata blend capped at <= 35% so satellite geology stays crisp
        const slopeDeg = sampleGridBilinear(
          chunk.slopesDeg,
          FAR_CHUNK_GRID_DIM,
          FAR_CHUNK_GRID_DIM,
          uFrac,
          vFrac
        );
        if (slopeDeg > SAT_CLIFF_SLOPE_START_DEG) {
          const cliffT =
            smoothstep01(
              (slopeDeg - SAT_CLIFF_SLOPE_START_DEG) /
                (SAT_CLIFF_SLOPE_FULL_DEG - SAT_CLIFF_SLOPE_START_DEG)
            ) * FAR_SAT_CLIFF_MAX_BLEND;
          const rockGrain = 0.94 + hash2D(Math.floor(wx * 0.08), Math.floor(wz * 0.08), seed + 1451) * 0.12;
          const cr = clamp(stylization.rockR * rockGrain, 0, 1);
          const cg = clamp(stylization.rockG * rockGrain, 0, 1);
          const cb = clamp(stylization.rockB * rockGrain, 0, 1);
          r += (cr - r) * cliffT;
          g += (cg - g) * cliffT;
          b += (cb - b) * cliffT;
        }

        // Deterministic multi-frequency earthy micro-noise (+-5% luminance grain)
        const nLo = valueNoise2D(wx * 0.012, wz * 0.012, seed + 3001) - 0.5;
        const nHi = hash2D(Math.floor(wx * 0.045), Math.floor(wz * 0.045), seed + 3191) - 0.5;
        const microGain = 1.0 + nLo * 0.06 + nHi * 0.04;

        const outIdx = (py * texSize + px) * 3;
        scratch[outIdx] = clamp(r * microGain, 0, 1);
        scratch[outIdx + 1] = clamp(g * microGain, 0, 1);
        scratch[outIdx + 2] = clamp(b * microGain, 0, 1);
      }
    }

    if (this.isSessionStale(sessionToken)) return null;
    if (validHits === 0) return null;

    this.writeSharpenedImageData(texSize, imgData);
    ctx.putImageData(imgData, 0, 0);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    applyTerrainTextureFiltering(tex, this.stylePreset, this.maxAnisotropy);
    return { tex, canvas };
  }

  /**
   * Bakes one high-resolution 512x512 stylized ESRI Z=14 (fallback Z=12) CanvasTexture for a 480m x 480m
   * Tier 1 near chunk within 3.5km of the camera.
   */
  private async bakeNearChunkSatelliteTexture(
    sessionToken: number,
    chunk: NearChunkRuntime,
    primaryZoom: number,
    fallbackZoom: number,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb,
    seed: number
  ): Promise<THREE.CanvasTexture | null> {
    const texSize = NEAR_SAT_TEX_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(texSize, texSize);
    const scratch = this.bakeRgbScratch;
    const rgbSample: [number, number, number] = [0, 0, 0];
    let validHits = 0;

    for (let py = 0; py < texSize; py++) {
      if (py > 0 && (py & 127) === 0) {
        await yieldToMainThread();
        if (this.isSessionStale(sessionToken)) return null;
      }

      const vFrac = py / (texSize - 1);
      const wz = chunk.originZ + vFrac * NEAR_CHUNK_SIZE_M;
      const coverRow = clamp(Math.round(vFrac * (NEAR_GRID_DIM - 1)), 0, NEAR_GRID_DIM - 1);

      for (let px = 0; px < texSize; px++) {
        const uFrac = px / (texSize - 1);
        const wx = chunk.originX + uFrac * NEAR_CHUNK_SIZE_M;
        const { lat, lon } = spline.localXZToLatLon(wx, wz);

        const tpPrimary = latLonToTilePixel(lat, lon, primaryZoom);
        let tilePixels = this.satTilePool.get(`sat:${primaryZoom}/${tpPrimary.tx}/${tpPrimary.ty}`);
        let samplePx = tpPrimary.px;
        let samplePy = tpPrimary.py;

        if (!tilePixels && fallbackZoom !== primaryZoom) {
          const tpFb = latLonToTilePixel(lat, lon, fallbackZoom);
          tilePixels = this.satTilePool.get(`sat:${fallbackZoom}/${tpFb.tx}/${tpFb.ty}`);
          samplePx = tpFb.px;
          samplePy = tpFb.py;
        }
        if (!tilePixels) {
          const tpTier2Fb = latLonToTilePixel(lat, lon, FAR_SAT_FALLBACK_ZOOM);
          tilePixels = this.satTilePool.get(
            `sat:${FAR_SAT_FALLBACK_ZOOM}/${tpTier2Fb.tx}/${tpTier2Fb.ty}`
          );
          samplePx = tpTier2Fb.px;
          samplePy = tpTier2Fb.py;
        }

        let r: number;
        let g: number;
        let b: number;

        if (tilePixels) {
          validHits++;
          sampleRgbBilinear(tilePixels, samplePx, samplePy, rgbSample);
          r = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[0]), 0, 255)];
          g = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[1]), 0, 255)];
          b = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[2]), 0, 255)];

          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = clamp(lum + (r - lum) * SAT_SATURATION_BOOST, 0, 1);
          g = clamp(lum + (g - lum) * SAT_SATURATION_BOOST, 0, 1);
          b = clamp(lum + (b - lum) * SAT_SATURATION_BOOST, 0, 1);

          // Local contrast lift (1.14x around mid-gray)
          r = clamp(0.5 + (r - 0.5) * SAT_CONTRAST_BOOST, 0, 1);
          g = clamp(0.5 + (g - 0.5) * SAT_CONTRAST_BOOST, 0, 1);
          b = clamp(0.5 + (b - 0.5) * SAT_CONTRAST_BOOST, 0, 1);

          // Subtle biome harmony tint (<= 10%)
          r = r * (1 - SAT_BIOME_TINT_BLEND) + stylization.midR * SAT_BIOME_TINT_BLEND;
          g = g * (1 - SAT_BIOME_TINT_BLEND) + stylization.midG * SAT_BIOME_TINT_BLEND;
          b = b * (1 - SAT_BIOME_TINT_BLEND) + stylization.midB * SAT_BIOME_TINT_BLEND;
        } else {
          const coverCol = clamp(Math.round(uFrac * (NEAR_GRID_DIM - 1)), 0, NEAR_GRID_DIM - 1);
          const cover = chunk.covers[coverRow * NEAR_GRID_DIM + coverCol] ?? COVER_MEADOW;
          r = stylization.coverSrgb[cover * 3];
          g = stylization.coverSrgb[cover * 3 + 1];
          b = stylization.coverSrgb[cover * 3 + 2];
        }

        // Steep-slope cliff blend capped <= 35% so natural satellite strata remain vivid
        const slopeDeg = sampleGridBilinear(chunk.slopesDeg, NEAR_GRID_DIM, NEAR_GRID_DIM, uFrac, vFrac);
        if (slopeDeg > SAT_CLIFF_SLOPE_START_DEG) {
          const cliffT =
            smoothstep01(
              (slopeDeg - SAT_CLIFF_SLOPE_START_DEG) /
                (SAT_CLIFF_SLOPE_FULL_DEG - SAT_CLIFF_SLOPE_START_DEG)
            ) * NEAR_SAT_CLIFF_MAX_BLEND;
          const rockGrain = 0.94 + hash2D(Math.floor(wx * 0.5), Math.floor(wz * 0.5), seed + 1607) * 0.12;
          const cr = clamp(stylization.rockR * rockGrain, 0, 1);
          const cg = clamp(stylization.rockG * rockGrain, 0, 1);
          const cb = clamp(stylization.rockB * rockGrain, 0, 1);
          r += (cr - r) * cliffT;
          g += (cg - g) * cliffT;
          b += (cb - b) * cliffT;
        }

        // Narrowed ghost-road eraser within 8.5m of centerline preserving authentic roadside cliffs/dirt
        if (chunk.hasRoadNearby) {
          const roadHit = spline.queryNearestRoad(wx, wz, this.scratchRoadHit);
          if (roadHit !== null && roadHit.distToCenterM < GHOST_ROAD_ERASE_OUTER_M) {
            const eraseWeight =
              1 -
              smoothstep01(
                (roadHit.distToCenterM - GHOST_ROAD_ERASE_INNER_M) /
                  (GHOST_ROAD_ERASE_OUTER_M - GHOST_ROAD_ERASE_INNER_M)
              );
            if (eraseWeight > 0.001) {
              const gravelT = 1 - smoothstep01((roadHit.distToCenterM - 4.2) / 2.2);
              const coarseN = valueNoise2D(wx * 0.14, wz * 0.14, seed + 1901);
              const fineN = hash2D(Math.floor(wx * 0.6), Math.floor(wz * 0.6), seed + 2113);
              const vergeNoise = 0.92 + coarseN * 0.11 + fineN * 0.05;

              const vr = clamp(
                (stylization.vergeGrassR +
                  (stylization.vergeGravelR - stylization.vergeGrassR) * gravelT) *
                  vergeNoise,
                0,
                1
              );
              const vg = clamp(
                (stylization.vergeGrassG +
                  (stylization.vergeGravelG - stylization.vergeGrassG) * gravelT) *
                  vergeNoise,
                0,
                1
              );
              const vb = clamp(
                (stylization.vergeGrassB +
                  (stylization.vergeGravelB - stylization.vergeGrassB) * gravelT) *
                  vergeNoise,
                0,
                1
              );

              r += (vr - r) * eraseWeight;
              g += (vg - g) * eraseWeight;
              b += (vb - b) * eraseWeight;
            }
          }
        }

        // Deterministic multi-frequency earthy micro-noise (+-5% luminance grain)
        const nLo = valueNoise2D(wx * 0.08, wz * 0.08, seed + 3503) - 0.5;
        const nHi = hash2D(Math.floor(wx * 0.35), Math.floor(wz * 0.35), seed + 3697) - 0.5;
        const microGain = 1.0 + nLo * 0.06 + nHi * 0.04;

        const outIdx = (py * texSize + px) * 3;
        scratch[outIdx] = clamp(r * microGain, 0, 1);
        scratch[outIdx + 1] = clamp(g * microGain, 0, 1);
        scratch[outIdx + 2] = clamp(b * microGain, 0, 1);
      }
    }

    if (this.isSessionStale(sessionToken)) return null;
    if (validHits === 0) return null;

    this.writeSharpenedImageData(texSize, imgData);
    ctx.putImageData(imgData, 0, 0);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = true;
    applyTerrainTextureFiltering(tex, this.stylePreset, this.maxAnisotropy);
    return tex;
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
    const tmpSatColor = new THREE.Color();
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

    for (let i = 0; i < chunkSamples.length; i++) {
      const sample = chunkSamples[i];
      const originX = sample.cx * NEAR_CHUNK_SIZE_M;
      const originZ = sample.cz * NEAR_CHUNK_SIZE_M;

      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const heightsY = new Float32Array(vertCount);
      const slopesDeg = new Float32Array(vertCount);
      const covers = new Uint8Array(vertCount);
      const roadDists = new Float32Array(vertCount);
      roadDists.fill(Infinity);
      let hasRoadNearby = false;

      // Pass 1: Widened triangle-safe road-bed carving
      // - dist <= 24m: strictly clamp y = Math.min(demY, roadY - 1.6)
      // - 24m < dist < 55m: blend to demY AND enforce cut-bank ceiling <= roadY - 1.6 + (d - 24) * 0.55
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * NEAR_VERTEX_STEP_M;
          const idx = r * dim + c;
          const demSceneY = sample.elevationsM[idx] + biasToSceneY;

          let finalY = demSceneY;
          const roadHit = spline.queryNearestRoad(vx, vz, this.scratchRoadHit);
          if (roadHit) {
            const d = roadHit.distToCenterM;
            roadDists[idx] = d;
            if (d <= 32.0) hasRoadNearby = true;

            const roadBedY = Math.min(demSceneY, roadHit.roadY + ROAD_BED_OFFSET_M);
            if (d <= ROAD_CARVE_INNER_M) {
              finalY = roadBedY;
            } else if (d < ROAD_CARVE_OUTER_M) {
              const t = smoothstep01(
                (d - ROAD_CARVE_INNER_M) / (ROAD_CARVE_OUTER_M - ROAD_CARVE_INNER_M)
              );
              const blendedY = roadBedY + (demSceneY - roadBedY) * t;
              const ceilingY =
                roadHit.roadY + ROAD_BED_OFFSET_M + (d - ROAD_CARVE_INNER_M) * ROAD_CUT_BANK_SLOPE;
              finalY = Math.min(blendedY, ceilingY);
            }
          }

          heightsY[idx] = finalY;
          const pIdx = idx * 3;
          positions[pIdx] = vx;
          positions[pIdx + 1] = finalY;
          positions[pIdx + 2] = vz;
        }
      }

      // Pass 1b: Post-Build Triangle Safety Pass
      // - Omit any triangle completely inside +-13m (hidden under tarmac & verge apron)
      // - Guard triangle centroids within 10m of road center so diagonal edges never bridge tarmac
      let keptCount = 0;
      for (let t = 0; t < sharedIndices.length; t += 3) {
        const v0 = sharedIndices[t];
        const v1 = sharedIndices[t + 1];
        const v2 = sharedIndices[t + 2];

        if (
          roadDists[v0] <= ROAD_TRIANGLE_OMIT_RADIUS_M &&
          roadDists[v1] <= ROAD_TRIANGLE_OMIT_RADIUS_M &&
          roadDists[v2] <= ROAD_TRIANGLE_OMIT_RADIUS_M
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
          const cHit = spline.queryNearestRoad(cx, cz, this.scratchRoadHit);
          if (
            cHit &&
            cHit.distToCenterM < ROAD_CENTROID_GUARD_RADIUS_M &&
            cy > cHit.roadY + ROAD_CENTROID_MAX_Y_OFFSET_M
          ) {
            const safeMaxY = cHit.roadY + ROAD_CENTROID_CLAMP_OFFSET_M;
            if (heightsY[v0] > safeMaxY) {
              heightsY[v0] = safeMaxY;
              positions[v0 * 3 + 1] = safeMaxY;
            }
            if (heightsY[v1] > safeMaxY) {
              heightsY[v1] = safeMaxY;
              positions[v1 * 3 + 1] = safeMaxY;
            }
            if (heightsY[v2] > safeMaxY) {
              heightsY[v2] = safeMaxY;
              positions[v2 * 3 + 1] = safeMaxY;
            }
          }
        }
      }

      // Pass 2: Compute central-difference normals & biome/slope/treeline/satellite vertex colors
      const normals = new Float32Array(vertCount * 3);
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

          tmpColor.copy(colorTable.colors[cover]);
          if (hasSat && cover !== COVER_SNOW && distToRoadM > ROAD_NO_WATER_RADIUS_M) {
            tmpSatColor.setRGB(satR / 255, satG / 255, satB / 255, THREE.SRGBColorSpace);
            tmpColor.lerp(tmpSatColor, SAT_TINT_BLEND);
          }

          // Subtle deterministic per-vertex tonal variation (+-5%)
          const tone =
            0.95 +
            hash2D(Math.round(vx / NEAR_VERTEX_STEP_M), Math.round(vz / NEAR_VERTEX_STEP_M), seed + 701) *
              0.10;
          colors[pIdx] = clamp(tmpColor.r * tone, 0, 1);
          colors[pIdx + 1] = clamp(tmpColor.g * tone, 0, 1);
          colors[pIdx + 2] = clamp(tmpColor.b * tone, 0, 1);
        }
      }

      const finalIndices =
        keptCount < sharedIndices.length ? keptScratch.slice(0, keptCount) : sharedIndices;

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geom.setAttribute('uv', new THREE.BufferAttribute(sharedUvs, 2));
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.setIndex(new THREE.BufferAttribute(finalIndices, 1));
      geom.computeBoundingSphere();
      this.geometries.push(geom);

      const material = this.createTerrainMaterial();
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `terrain-near-${sample.cx}-${sample.cz}`;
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
        heightsY,
        slopesDeg,
        covers,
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
      let sceneY = sampleCombinedDemElevM(vx, vz) + biasToSceneY;
      let roadDistM = Infinity;
      const corr = spline.queryCorridorDistance(vx, vz, 5);
      if (corr) {
        roadDistM = corr.distToRoadM;
        if (corr.distToRoadM < FAR_DEPRESS_OUTER_M) {
          const depressedY = Math.min(
            sceneY + FAR_DEPRESS_DEPTH_M,
            corr.roadY + FAR_DEPRESS_DEPTH_M
          );
          if (corr.distToRoadM <= FAR_DEPRESS_INNER_M) {
            sceneY = depressedY;
          } else {
            const t = smoothstep01(
              (corr.distToRoadM - FAR_DEPRESS_INNER_M) /
                (FAR_DEPRESS_OUTER_M - FAR_DEPRESS_INNER_M)
            );
            sceneY = depressedY + (sceneY - depressedY) * t;
          }
        }
      }
      return { sceneY, roadDistM };
    };

    const tmpColor = new THREE.Color();
    const tmpSatColor = new THREE.Color();

    for (let i = 0; i < chunkCoords.length; i++) {
      const { cx, cz } = chunkCoords[i];
      const originX = cx * FAR_CHUNK_SIZE_M;
      const originZ = cz * FAR_CHUNK_SIZE_M;

      const positions = new Float32Array(vertCount * 3);
      const normals = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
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

      // Compute seam-free normals across neighboring chunk borders via continuous heightfield differences
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * FAR_CHUNK_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * FAR_CHUNK_STEP_M;
          const idx = r * dim + c;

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

          tmpColor.copy(colorTable.colors[cover]);
          if (hasSat && cover !== COVER_SNOW && distToRoadM > ROAD_NO_WATER_RADIUS_M) {
            tmpSatColor.setRGB(satR / 255, satG / 255, satB / 255, THREE.SRGBColorSpace);
            tmpColor.lerp(tmpSatColor, SAT_TINT_BLEND);
          }

          const tone =
            0.94 +
            hash2D(
              Math.round(vx / FAR_CHUNK_STEP_M),
              Math.round(vz / FAR_CHUNK_STEP_M),
              seed + 919
            ) *
              0.12;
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
      geom.setIndex(new THREE.BufferAttribute(sharedIndices, 1));
      geom.computeBoundingSphere();
      this.geometries.push(geom);

      const material = this.createTerrainMaterial();
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `terrain-far-${cx}-${cz}`;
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

    const maxX = minX + (cols - 1) * stepM;
    const maxZ = minZ + (rows - 1) * stepM;
    let minY = Infinity;
    let maxY = -Infinity;

    // Pass 1: Vertical exaggeration, -180m nesting beneath Tier 2 chunks, and 5km soft horizon rim drop
    for (let r = 0; r < rows; r++) {
      const vz = minZ + r * stepM;
      const v = 1 - r / (rows - 1);
      const edgeDistZ = Math.min(vz - minZ, maxZ - vz);
      const baseCz = Math.floor(vz / FAR_CHUNK_SIZE_M);

      for (let c = 0; c < cols; c++) {
        const vx = minX + c * stepM;
        const idx = r * cols + c;
        const rawSceneY = elevationsM[idx] + biasToSceneY;

        const exagT = smoothstep01(Math.max(0, rawSceneY) / 250);
        let sceneY =
          rawSceneY > 0
            ? rawSceneY * (1 + (TIER3_VERTICAL_EXAGGERATION - 1) * exagT)
            : rawSceneY;

        // Compute distance to nearest active Tier 2 6km x 6km chunk
        const baseCx = Math.floor(vx / FAR_CHUNK_SIZE_M);
        let minTier2DistSq = Infinity;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            const fc = this.farChunkMap.get(packChunkKey(baseCx + dx, baseCz + dz));
            if (!fc) continue;
            const nearX = Math.max(fc.originX, Math.min(vx, fc.originX + FAR_CHUNK_SIZE_M));
            const nearZ = Math.max(fc.originZ, Math.min(vz, fc.originZ + FAR_CHUNK_SIZE_M));
            const dSq = (vx - nearX) * (vx - nearX) + (vz - nearZ) * (vz - nearZ);
            if (dSq < minTier2DistSq) minTier2DistSq = dSq;
          }
        }

        if (minTier2DistSq <= 0) {
          sceneY += TIER3_NEST_DEPRESS_M;
        } else if (minTier2DistSq < TIER3_NEST_BLEND_M * TIER3_NEST_BLEND_M) {
          const nestT = smoothstep01(Math.sqrt(minTier2DistSq) / TIER3_NEST_BLEND_M);
          sceneY += TIER3_NEST_DEPRESS_M * (1 - nestT);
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

    // Pass 2: 3D Normals & pure vertex-colored alpine shading (zero textures)
    const normals = new Float32Array(vertCount * 3);
    const tmpColor = new THREE.Color();
    const slateRockColor = new THREE.Color('#6b7b90');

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

        const cover = classifyVertexCover(
          absElevM,
          slopeDeg,
          treelineM,
          snowlineM,
          palette,
          0,
          0,
          0,
          false,
          vx,
          vz,
          seed,
          Infinity
        );

        tmpColor.copy(colorTable.colors[cover]);
        if (!palette.isAridRegion && cover === COVER_ROCK) {
          tmpColor.lerp(slateRockColor, 0.55);
        } else if (
          !palette.isAridRegion &&
          cover !== COVER_SNOW &&
          slopeDeg > 20 &&
          absElevM >= treelineM - 300
        ) {
          tmpColor.lerp(slateRockColor, clamp((slopeDeg - 20) / 22, 0, 0.65));
        }

        const tone = 0.94 + hash2D(c, r, seed + 1223) * 0.12;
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
      flatShading: this.stylePreset === 'n64',
      fog: true,
    });

    const mesh = new THREE.Mesh(geom, material);
    mesh.name = 'terrain-ultra-far-vista';
    mesh.frustumCulled = false;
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
    const width = Math.max(88000, (grid.cols - 1) * grid.stepM + 12000);
    const depth = Math.max(88000, (grid.rows - 1) * grid.stepM + 12000);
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
      flatShading: this.stylePreset === 'n64',
    });

    this.waterMesh = new THREE.Mesh(geom, this.waterMaterial);
    this.waterMesh.name = 'terrain-horizon-water';
    this.waterMesh.position.set(centerX, seaLevelSceneY, centerZ);
    this.waterMesh.frustumCulled = false;
    this.root.add(this.waterMesh);
  }
}
