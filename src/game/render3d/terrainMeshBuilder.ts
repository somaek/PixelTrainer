/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, RouteTheme, SceneryBiomeId } from '../types.ts';
import { normalizeSceneryPresetId } from '../scenerySelector.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import type { Render3DStylePreset } from './roadMeshBuilder.ts';
import {
  collectCorridorChunksWithWings,
  computeExpandedTerrainBounds,
  DEM_CACHE_SCHEMA_VERSION,
  type DemFarGridSample,
  type DemNearChunkSample,
  type DemTerrainDataset,
  type DemUltraFarGridSample,
  esriSatelliteUrl,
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

const ROAD_CARVE_INNER_M = 14.0;
const ROAD_CARVE_OUTER_M = 38.0;
const ROAD_BED_OFFSET_M = -1.4;
const ROAD_NO_WATER_RADIUS_M = 30.0;

const FAR_DEPRESS_INNER_M = 1100;
const FAR_DEPRESS_OUTER_M = 1600;
const FAR_DEPRESS_DEPTH_M = -45.0;

export const TIER3_VERTICAL_EXAGGERATION = 1.20;
const TIER3_NEST_INNER_M = 11500;
const TIER3_NEST_OUTER_M = 15000;
const TIER3_NEST_DEPRESS_M = -90.0;
const TIER3_RIM_TAPER_M = 5000;
const TIER3_RIM_DROP_M = 340.0;
const SYNTHETIC_ULTRA_FAR_PAD_M = 40000;

const NEAR_CHUNK_CULL_RADIUS_M = 4500;
const NEAR_CHUNK_CULL_RADIUS_SQ = NEAR_CHUNK_CULL_RADIUS_M * NEAR_CHUNK_CULL_RADIUS_M;

const SAT_TINT_BLEND = 0.22;
const CLIFF_SLOPE_DEG = 28.0;

// Progressive two-stage stylized ESRI satellite texture baker tuning
const NEAR_SAT_ZOOM = 13;
const NEAR_SAT_TEX_SIZE = 256;
const FAR_SAT_TEX_SIZE = 1024;
const NEAR_SAT_BATCH_SIZE = 4;
const SAT_GAMMA_LIFT = 1.12;
const SAT_SATURATION_BOOST = 1.22;
const SAT_BIOME_TINT_BLEND = 0.15;
const GHOST_ROAD_ERASE_INNER_M = 6.2;
const GHOST_ROAD_ERASE_OUTER_M = 13.0;
const SAT_CLIFF_SLOPE_START_DEG = 30.0;
const SAT_CLIFF_SLOPE_FULL_DEG = 48.0;
const FAR_SAT_CLIFF_MAX_BLEND = 0.60;
const NEAR_SAT_CLIFF_MAX_BLEND = 0.58;

// Precomputed sRGB [0..255] -> lifted sRGB [0..1] LUT (avoids Math.pow inside texel loops)
const GAMMA_LIFT_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = Math.pow(i / 255, 1 / SAT_GAMMA_LIFT);
  GAMMA_LIFT_LUT[i] = Math.min(1, Math.max(0, c + 0.015 * (1 - c)));
}

export interface Terrain3DBuildOptions {
  satelliteOverlayEnabled?: boolean;
  maxAnisotropy?: number;
  initialCameraPos?: THREE.Vector3 | null;
  getCameraPos?: () => THREE.Vector3 | null;
  onTextureUpdated?: () => void;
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

  const relY = anchorRoadY + nMid * hillAmp + nFine * (18 * palette.syntheticReliefScale) + ridgeElev;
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
    tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  }
  tex.needsUpdate = true;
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

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      window.setTimeout(resolve, 0);
    } else {
      resolve();
    }
  });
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
  /** Final carved scene Y heights (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  heightsY: Float32Array;
  /** Surface slope in degrees (NEAR_GRID_DIM * NEAR_GRID_DIM) for cliff rock blending */
  slopesDeg: Float32Array;
  /** Cover IDs (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  covers: Uint8Array;
}

interface FarVistaRuntime {
  minX: number;
  minZ: number;
  stepM: number;
  cols: number;
  rows: number;
  heightsY: Float32Array;
  slopesDeg: Float32Array;
  covers: Uint8Array;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  satTexture: THREE.CanvasTexture | null;
  satState: SatelliteBakeState;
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
 * Three-tier chunked real-world / synthetic low-poly 3D terrain system:
 * - Tier 1: 480m x 480m corridor chunks at 20m spacing with hairpin-safe road-bed carving
 * - Tier 2: 12km-padded far vista heightfield (~260m spacing) + optional sea-level horizon water plane
 * - Tier 3: 42km-padded ultra-far mountain ring (~700m spacing, Z9/Z8 elevation-only, pure vertex colors)
 * - Progressive two-stage stylized ESRI World Imagery CanvasTexture overlay on Tiers 1 & 2
 * Exposes O(1) `sampleTerrainHeight(x, z)` and `sampleTerrainCover(x, z)` for Steps 4 & 5.
 */
export class Terrain3D {
  public readonly root: THREE.Group;

  private waterMaterial: THREE.MeshLambertMaterial | null = null;
  private waterMesh: THREE.Mesh | null = null;

  private nearChunksList: NearChunkRuntime[] = [];
  private nearChunkMap = new Map<number, NearChunkRuntime>();
  private farVista: FarVistaRuntime | null = null;
  private ultraFarVista: UltraFarVistaRuntime | null = null;
  private geometries: THREE.BufferGeometry[] = [];

  private stylePreset: Render3DStylePreset = 'gamecube';
  private maxAnisotropy = 4;
  private satelliteOverlayEnabled = true;
  private disposed = false;

  // Progressive two-stage stylized satellite baker state
  private bakeSessionToken = 0;
  private activeSpline: CourseSpline3D | null = null;
  private activeStylization: BiomeStylizationRgb | null = null;
  private activeSeed = 0;
  private nearSatZoom = NEAR_SAT_ZOOM;
  private overviewSatZoom = 10;
  private overviewApplied = false;
  private satPipelineRunning = false;
  private nearBakeSummaryLogged = false;
  private satTilePool = new TileFetchPool({
    maxConcurrent: 6,
    timeoutMs: 6000,
    maxRetries: 1,
    retryDelayMs: 350,
  });
  private lastCameraX = 0;
  private lastCameraZ = 0;
  private getCameraPos: (() => THREE.Vector3 | null) | null = null;
  private onTextureUpdated: (() => void) | null = null;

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

    let dataset: DemTerrainDataset | null = null;
    if (spline.hasRealGeo) {
      dataset = await sampleDemTerrainForCourse(spline, course, isCancelled);
      if (isCancelled?.() || this.disposed) {
        return false;
      }
    }

    // Fallback to deterministic synthetic two-tier terrain when non-GPX or offline
    if (!dataset) {
      dataset = this.buildSyntheticDataset(spline, course, palette, seed);
    }

    if (isCancelled?.() || this.disposed) {
      return false;
    }

    this.clearMeshes();

    const colorTable = buildPaletteColorTable(palette);
    const stylization = extractBiomeStylizationRgb(palette, colorTable);
    const biasToSceneY = dataset.demVerticalBiasM - spline.baseElevationM;

    // 1. Build Tier 1 Near Corridor Chunks (480m x 480m, 20m spacing, hairpin-safe road trench + UVs)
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

    // 2. Build Tier 2 Far Vista Heightfield (course bounds + 12km padding, ~260m spacing + UVs)
    this.buildFarVistaMesh(
      dataset.farGrid,
      spline,
      biasToSceneY,
      treelineM,
      snowlineM,
      palette,
      colorTable,
      seed
    );

    // 2b. Build Tier 3 Ultra-Far 42km Mountain Ring (~700m spacing, pure vertex-colored alpine shading)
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
        `[Terrain3D] course=${course.id} source=${src} nearChunks=${this.nearChunksList.length} far=${dataset.farGrid.cols}x${dataset.farGrid.rows} tier3=${dataset.ultraFarGrid.cols}x${dataset.ultraFarGrid.rows} tier3TilesLoaded=${dataset.ultraFarGrid.tilesLoaded} tier3YRange=[${t3Min}m..${t3Max}m]`
      );
    }

    // 3. Optional coastal horizon water plane strictly clamped below minRoadY - 2.5m so it never floods the road
    if (dataset.hasCoastalWater) {
      const minRoadY = spline.getMinYInRange(-1e9, 1e9);
      const safeSeaLevelY = Math.min(biasToSceneY - 0.15, minRoadY - 2.5);
      this.buildHorizonWaterPlane(dataset.ultraFarGrid, safeSeaLevelY, palette.water);
    }

    // 4. Kick off sequential two-stage satellite texture pipeline (Z10/Z11 overview first -> Z13 all-chunk upgrade)
    this.activeSpline = spline;
    this.activeStylization = stylization;
    this.activeSeed = seed;
    this.nearSatZoom = NEAR_SAT_ZOOM;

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

  public setSatelliteOverlayEnabled(enabled: boolean): void {
    this.satelliteOverlayEnabled = enabled;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      this.applyMaterialTextureState(chunk.material, chunk.satTexture);
    }
    if (this.farVista) {
      this.applyMaterialTextureState(this.farVista.material, this.farVista.satTexture);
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

    if (this.farVista) {
      if (this.farVista.material.flatShading !== isN64) {
        this.farVista.material.flatShading = isN64;
        this.farVista.material.needsUpdate = true;
      }
      if (this.farVista.satTexture) {
        applyTerrainTextureFiltering(this.farVista.satTexture, preset, this.maxAnisotropy);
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
   * Distance-culls Tier 1 near corridor chunks beyond 4500m from the camera to keep draw calls low,
   * and ensures the progressive satellite baker resumes if work remains (zero per-frame allocations).
   */
  public updateVisibility(cameraPos: THREE.Vector3): void {
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    this.lastCameraX = camX;
    this.lastCameraZ = camZ;

    let hasPendingSat = !this.overviewApplied;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      const distSq = dx * dx + dz * dz;
      chunk.mesh.visible = distSq <= NEAR_CHUNK_CULL_RADIUS_SQ;
      if (!hasPendingSat && (chunk.satState === 'idle' || chunk.satState === 'overview')) {
        hasPendingSat = true;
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
   * O(1) terrain elevation query (in 3D scene Y meters) for Steps 4 & 5 prop/building/tree placement.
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

    if (this.farVista) {
      const fv = this.farVista;
      const lx = clamp((x - fv.minX) / fv.stepM, 0, fv.cols - 1.0001);
      const lz = clamp((z - fv.minZ) / fv.stepM, 0, fv.rows - 1.0001);
      const c0 = Math.floor(lx);
      const r0 = Math.floor(lz);
      const c1 = Math.min(fv.cols - 1, c0 + 1);
      const r1 = Math.min(fv.rows - 1, r0 + 1);
      const fx = lx - c0;
      const fz = lz - r0;
      const h = fv.heightsY;
      const h00 = h[r0 * fv.cols + c0];
      const h10 = h[r0 * fv.cols + c1];
      const h01 = h[r1 * fv.cols + c0];
      const h11 = h[r1 * fv.cols + c1];
      const top = h00 + (h10 - h00) * fx;
      const bot = h01 + (h11 - h01) * fx;
      return top + (bot - top) * fz;
    }

    return 0;
  }

  /**
   * O(1) terrain landcover query for Steps 4 & 5 biome foliage & building placement.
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

    if (this.farVista) {
      const fv = this.farVista;
      const c = clamp(Math.round((x - fv.minX) / fv.stepM), 0, fv.cols - 1);
      const r = clamp(Math.round((z - fv.minZ) / fv.stepM), 0, fv.rows - 1);
      return COVER_KINDS[fv.covers[r * fv.cols + c]] ?? 'meadow';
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
   * Cleanly switches a chunk or far-vista material between stylized satellite texture and vertex colors,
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
    this.overviewApplied = false;
    this.nearBakeSummaryLogged = false;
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

    if (this.farVista) {
      this.root.remove(this.farVista.mesh);
      if (this.farVista.satTexture) {
        this.farVista.satTexture.dispose();
        this.farVista.satTexture = null;
      }
      this.farVista.material.dispose();
      this.farVista = null;
    }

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
    if (!this.overviewApplied && this.farVista && this.farVista.satState === 'idle') {
      return true;
    }
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const s = this.nearChunksList[i].satState;
      if (s === 'idle' || s === 'overview') return true;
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

  private logSatDiagnostics(stage: 'overview' | 'near-complete'): void {
    if (typeof console === 'undefined') return;
    const st = this.satTilePool.getStats();
    console.info('[Terrain3D Sat]', {
      stage,
      tier2Applied: this.farVista?.satState === 'ready',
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
   * Coordinates Stage A (instant Z10/Z11 overview base across Tier 2 AND all Tier 1 previews)
   * followed immediately by Stage B (camera-prioritized Z13 upgrades across EVERY Tier 1 chunk).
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
      // Stage A: Overview base first (4-12 tiles) -> Tier 2 texture + immediate UV-mapped Tier 1 previews
      if (!this.overviewApplied && this.farVista && this.farVista.satState === 'idle') {
        await this.bakeFarVistaOverviewAndPreviewNearChunks(sessionToken);
        if (this.isSessionStale(sessionToken)) return;
        this.logSatDiagnostics('overview');
      }

      if (!this.satelliteOverlayEnabled || this.isSessionStale(sessionToken)) return;

      // Stage B: Upgrade EVERY Tier 1 chunk along the course, prioritized dynamically by distance to camera
      while (!this.isSessionStale(sessionToken) && this.satelliteOverlayEnabled) {
        const liveCam = this.getCameraPos?.();
        if (liveCam) {
          this.lastCameraX = liveCam.x;
          this.lastCameraZ = liveCam.z;
        }

        const candidates: Array<{ chunk: NearChunkRuntime; distSq: number }> = [];
        const camX = this.lastCameraX;
        const camZ = this.lastCameraZ;

        for (let i = 0; i < this.nearChunksList.length; i++) {
          const chunk = this.nearChunksList[i];
          if (chunk.satState !== 'idle' && chunk.satState !== 'overview') continue;
          const dx = chunk.centerX - camX;
          const dz = chunk.centerZ - camZ;
          candidates.push({ chunk, distSq: dx * dx + dz * dz });
        }

        if (candidates.length === 0) break;
        candidates.sort((a, b) => a.distSq - b.distSq);

        const batchCount = Math.min(NEAR_SAT_BATCH_SIZE, candidates.length);
        const batch: NearChunkRuntime[] = [];
        const requests: Array<{ key: string; url: string }> = [];
        const zoom = this.nearSatZoom;

        for (let i = 0; i < batchCount; i++) {
          const chunk = candidates[i].chunk;
          chunk.satState = 'baking';
          batch.push(chunk);

          const range = this.collectTileBoundsForRect(
            spline,
            chunk.originX,
            chunk.originZ,
            chunk.originX + NEAR_CHUNK_SIZE_M,
            chunk.originZ + NEAR_CHUNK_SIZE_M,
            zoom
          );
          for (let tx = range.minTx; tx <= range.maxTx; tx++) {
            for (let ty = range.minTy; ty <= range.maxTy; ty++) {
              requests.push({
                key: `sat:${zoom}/${tx}/${ty}`,
                url: esriSatelliteUrl(zoom, tx, ty),
              });
            }
          }
        }

        await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
        if (this.isSessionStale(sessionToken)) return;

        let attachedAny = false;
        for (let i = 0; i < batch.length; i++) {
          if (this.isSessionStale(sessionToken)) return;
          const chunk = batch[i];
          const tex = this.bakeNearChunkSatelliteTexture(
            chunk,
            zoom,
            this.overviewSatZoom,
            spline,
            stylization,
            this.activeSeed
          );
          if (this.isSessionStale(sessionToken)) {
            tex?.dispose();
            return;
          }
          if (tex) {
            const prevTex = chunk.satTexture;
            chunk.satTexture = tex;
            chunk.satState = 'ready';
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

  /**
   * Stage A: Fetches Z=10 or Z=11 ESRI tiles for the full Tier 2 vista bounds (4-12 tiles),
   * bakes a 1024x1024 CanvasTexture onto Tier 2, and immediately clones/UV-crops previews onto every
   * Tier 1 chunk so zero bare vertex-colored holes appear while Z13 detail streams in.
   */
  private async bakeFarVistaOverviewAndPreviewNearChunks(sessionToken: number): Promise<void> {
    const fv = this.farVista;
    const spline = this.activeSpline;
    const stylization = this.activeStylization;
    if (!fv || !spline || !spline.hasRealGeo || !stylization || typeof document === 'undefined') {
      return;
    }
    if (fv.satState !== 'idle') return;
    fv.satState = 'baking';

    const spanX = (fv.cols - 1) * fv.stepM;
    const spanZ = (fv.rows - 1) * fv.stepM;
    const maxX = fv.minX + spanX;
    const maxZ = fv.minZ + spanZ;

    // Choose Z=11 when compact (<= 12 tiles), else Z=10 (or Z=9 on mega 250km stages)
    let zoom = 10;
    let tileRange = this.collectTileBoundsForRect(spline, fv.minX, fv.minZ, maxX, maxZ, 10);
    for (const candidate of [11, 10, 9]) {
      const r = this.collectTileBoundsForRect(spline, fv.minX, fv.minZ, maxX, maxZ, candidate);
      const tilesW = r.maxTx - r.minTx + 1;
      const tilesH = r.maxTy - r.minTy + 1;
      zoom = candidate;
      tileRange = r;
      const limit = candidate === 11 ? 12 : 64;
      if (tilesW <= 12 && tilesH <= 12 && tilesW * tilesH <= limit) {
        break;
      }
    }

    this.overviewSatZoom = zoom;

    if (tileRange.maxTx - tileRange.minTx > 14 || tileRange.maxTy - tileRange.minTy > 14) {
      fv.satState = 'failed';
      this.overviewApplied = true;
      return;
    }

    const requests: Array<{ key: string; url: string }> = [];
    for (let tx = tileRange.minTx; tx <= tileRange.maxTx; tx++) {
      for (let ty = tileRange.minTy; ty <= tileRange.maxTy; ty++) {
        requests.push({
          key: `sat:${zoom}/${tx}/${ty}`,
          url: esriSatelliteUrl(zoom, tx, ty),
        });
      }
    }

    await this.satTilePool.fetchAll(requests, () => this.isSessionStale(sessionToken));
    if (this.isSessionStale(sessionToken)) return;

    const texSize = FAR_SAT_TEX_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      fv.satState = 'failed';
      this.overviewApplied = true;
      return;
    }

    const imgData = ctx.createImageData(texSize, texSize);
    const data = imgData.data;
    const rgbSample: [number, number, number] = [0, 0, 0];
    const seed = this.activeSeed;
    let validHits = 0;

    for (let py = 0; py < texSize; py++) {
      if (py > 0 && (py & 255) === 0) {
        await yieldToMainThread();
        if (this.isSessionStale(sessionToken)) return;
      }

      const vFrac = py / (texSize - 1);
      const wz = fv.minZ + vFrac * spanZ;
      const coverRow = clamp(Math.round(vFrac * (fv.rows - 1)), 0, fv.rows - 1);

      for (let px = 0; px < texSize; px++) {
        const uFrac = px / (texSize - 1);
        const wx = fv.minX + uFrac * spanX;
        const { lat, lon } = spline.localXZToLatLon(wx, wz);
        const tp = latLonToTilePixel(lat, lon, zoom);
        const tilePixels = this.satTilePool.get(`sat:${zoom}/${tp.tx}/${tp.ty}`);

        let r: number;
        let g: number;
        let b: number;

        if (tilePixels) {
          validHits++;
          sampleRgbBilinear(tilePixels, tp.px, tp.py, rgbSample);
          r = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[0]), 0, 255)];
          g = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[1]), 0, 255)];
          b = GAMMA_LIFT_LUT[clamp(Math.round(rgbSample[2]), 0, 255)];

          // Saturation boost (~22%)
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = clamp(lum + (r - lum) * SAT_SATURATION_BOOST, 0, 1);
          g = clamp(lum + (g - lum) * SAT_SATURATION_BOOST, 0, 1);
          b = clamp(lum + (b - lum) * SAT_SATURATION_BOOST, 0, 1);

          // Blend 15% toward active biome mid-tone palette
          r = r * (1 - SAT_BIOME_TINT_BLEND) + stylization.midR * SAT_BIOME_TINT_BLEND;
          g = g * (1 - SAT_BIOME_TINT_BLEND) + stylization.midG * SAT_BIOME_TINT_BLEND;
          b = b * (1 - SAT_BIOME_TINT_BLEND) + stylization.midB * SAT_BIOME_TINT_BLEND;
        } else {
          const coverCol = clamp(Math.round(uFrac * (fv.cols - 1)), 0, fv.cols - 1);
          const cover = fv.covers[coverRow * fv.cols + coverCol] ?? COVER_MEADOW;
          r = stylization.coverSrgb[cover * 3];
          g = stylization.coverSrgb[cover * 3 + 1];
          b = stylization.coverSrgb[cover * 3 + 2];
        }

        // Steep-slope cliff blending (> 30 deg), capped ~60% so mountain faces keep satellite ridge texture
        const slopeDeg = sampleGridBilinear(fv.slopesDeg, fv.cols, fv.rows, uFrac, vFrac);
        if (slopeDeg > SAT_CLIFF_SLOPE_START_DEG) {
          const cliffT =
            smoothstep01(
              (slopeDeg - SAT_CLIFF_SLOPE_START_DEG) /
                (SAT_CLIFF_SLOPE_FULL_DEG - SAT_CLIFF_SLOPE_START_DEG)
            ) * FAR_SAT_CLIFF_MAX_BLEND;
          const rockGrain = 0.94 + hash2D(px, py, seed + 1451) * 0.12;
          const cr = clamp(stylization.rockR * rockGrain, 0, 1);
          const cg = clamp(stylization.rockG * rockGrain, 0, 1);
          const cb = clamp(stylization.rockB * rockGrain, 0, 1);
          r += (cr - r) * cliffT;
          g += (cg - g) * cliffT;
          b += (cb - b) * cliffT;
        }

        const outIdx = (py * texSize + px) * 4;
        data[outIdx] = clamp(Math.round(r * 255), 0, 255);
        data[outIdx + 1] = clamp(Math.round(g * 255), 0, 255);
        data[outIdx + 2] = clamp(Math.round(b * 255), 0, 255);
        data[outIdx + 3] = 255;
      }
    }

    if (this.isSessionStale(sessionToken)) return;
    if (validHits === 0) {
      fv.satState = 'failed';
      this.overviewApplied = true;
      return;
    }

    ctx.putImageData(imgData, 0, 0);
    const farTex = new THREE.CanvasTexture(canvas);
    farTex.colorSpace = THREE.SRGBColorSpace;
    farTex.wrapS = THREE.ClampToEdgeWrapping;
    farTex.wrapT = THREE.ClampToEdgeWrapping;
    farTex.generateMipmaps = true;
    applyTerrainTextureFiltering(farTex, this.stylePreset, this.maxAnisotropy);

    if (this.isSessionStale(sessionToken)) {
      farTex.dispose();
      return;
    }

    fv.satTexture = farTex;
    fv.satState = 'ready';
    this.applyMaterialTextureState(fv.material, farTex);

    // Immediately drape UV-cropped previews from farTex across every idle Tier 1 chunk
    const invSpanX = 1 / Math.max(1, spanX);
    const invSpanZ = 1 / Math.max(1, spanZ);
    const repeatU = NEAR_CHUNK_SIZE_M * invSpanX;
    const repeatV = NEAR_CHUNK_SIZE_M * invSpanZ;

    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      if (chunk.satState !== 'idle') continue;
      if (
        chunk.originX < fv.minX ||
        chunk.originX + NEAR_CHUNK_SIZE_M > maxX ||
        chunk.originZ < fv.minZ ||
        chunk.originZ + NEAR_CHUNK_SIZE_M > maxZ
      ) {
        continue;
      }

      const previewTex = farTex.clone() as THREE.CanvasTexture;
      previewTex.colorSpace = THREE.SRGBColorSpace;
      previewTex.wrapS = THREE.ClampToEdgeWrapping;
      previewTex.wrapT = THREE.ClampToEdgeWrapping;
      previewTex.repeat.set(repeatU, repeatV);
      previewTex.offset.set(
        (chunk.originX - fv.minX) * invSpanX,
        1 - (chunk.originZ + NEAR_CHUNK_SIZE_M - fv.minZ) * invSpanZ
      );
      applyTerrainTextureFiltering(previewTex, this.stylePreset, this.maxAnisotropy);

      const prevTex = chunk.satTexture;
      chunk.satTexture = previewTex;
      chunk.satState = 'overview';
      this.applyMaterialTextureState(chunk.material, previewTex);
      if (prevTex && prevTex !== previewTex) {
        prevTex.dispose();
      }
    }

    this.overviewApplied = true;
    this.onTextureUpdated?.();
  }

  /**
   * Stage B: Bakes one 256x256 stylized ESRI satellite texture for a 480m x 480m Tier 1 near chunk:
   * - Samples Z=13 primary tile with seamless Stage A Z10/Z11 per-pixel fallback if a Z13 tile fails
   * - Gamma lift (~1.12), saturation boost (~22%), and 15% biome mid-tone tint
   * - Steep-slope cliff blending (> 30 deg) capped at ~58% so valley walls preserve satellite texture
   * - Ghost-road eraser within 13m of the road centerline into clean biome roadside grass/gravel + noise
   */
  private bakeNearChunkSatelliteTexture(
    chunk: NearChunkRuntime,
    primaryZoom: number,
    fallbackZoom: number,
    spline: CourseSpline3D,
    stylization: BiomeStylizationRgb,
    seed: number
  ): THREE.CanvasTexture | null {
    const texSize = NEAR_SAT_TEX_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = texSize;
    canvas.height = texSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const imgData = ctx.createImageData(texSize, texSize);
    const data = imgData.data;
    const rgbSample: [number, number, number] = [0, 0, 0];
    let validHits = 0;

    for (let py = 0; py < texSize; py++) {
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
          const tpFallback = latLonToTilePixel(lat, lon, fallbackZoom);
          tilePixels = this.satTilePool.get(`sat:${fallbackZoom}/${tpFallback.tx}/${tpFallback.ty}`);
          samplePx = tpFallback.px;
          samplePy = tpFallback.py;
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

          // Saturation boost (~22%)
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          r = clamp(lum + (r - lum) * SAT_SATURATION_BOOST, 0, 1);
          g = clamp(lum + (g - lum) * SAT_SATURATION_BOOST, 0, 1);
          b = clamp(lum + (b - lum) * SAT_SATURATION_BOOST, 0, 1);

          // Blend 15% toward active biome mid-tone palette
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

        // Steep-slope cliff blending (> 30 deg), capped ~58% so sheer Alpine valley walls keep ridge texture
        const slopeDeg = sampleGridBilinear(chunk.slopesDeg, NEAR_GRID_DIM, NEAR_GRID_DIM, uFrac, vFrac);
        if (slopeDeg > SAT_CLIFF_SLOPE_START_DEG) {
          const cliffT =
            smoothstep01(
              (slopeDeg - SAT_CLIFF_SLOPE_START_DEG) /
                (SAT_CLIFF_SLOPE_FULL_DEG - SAT_CLIFF_SLOPE_START_DEG)
            ) * NEAR_SAT_CLIFF_MAX_BLEND;
          const rockGrain = 0.93 + hash2D(Math.floor(wx * 0.5), Math.floor(wz * 0.5), seed + 1607) * 0.14;
          const cr = clamp(stylization.rockR * rockGrain, 0, 1);
          const cg = clamp(stylization.rockG * rockGrain, 0, 1);
          const cb = clamp(stylization.rockB * rockGrain, 0, 1);
          r += (cr - r) * cliffT;
          g += (cg - g) * cliffT;
          b += (cb - b) * cliffT;
        }

        // Ghost-road eraser: smoothly replace raw satellite road pixels within 13m of centerline
        const roadHit = spline.queryNearestRoad(wx, wz);
        if (roadHit !== null && roadHit.distToCenterM < GHOST_ROAD_ERASE_OUTER_M) {
          const eraseWeight =
            1 -
            smoothstep01(
              (roadHit.distToCenterM - GHOST_ROAD_ERASE_INNER_M) /
                (GHOST_ROAD_ERASE_OUTER_M - GHOST_ROAD_ERASE_INNER_M)
            );
          if (eraseWeight > 0.001) {
            // Subtle gravel shoulder right alongside tarmac, transitioning into clean biome grass verge
            const gravelT = 1 - smoothstep01((roadHit.distToCenterM - 4.4) / 3.2);
            const coarseN = valueNoise2D(wx * 0.14, wz * 0.14, seed + 1901);
            const fineN = hash2D(Math.floor(wx * 0.6), Math.floor(wz * 0.6), seed + 2113);
            const vergeNoise = 0.92 + coarseN * 0.11 + fineN * 0.05;

            const vr = clamp(
              (stylization.vergeGrassR + (stylization.vergeGravelR - stylization.vergeGrassR) * gravelT) *
                vergeNoise,
              0,
              1
            );
            const vg = clamp(
              (stylization.vergeGrassG + (stylization.vergeGravelG - stylization.vergeGrassG) * gravelT) *
                vergeNoise,
              0,
              1
            );
            const vb = clamp(
              (stylization.vergeGrassB + (stylization.vergeGravelB - stylization.vergeGrassB) * gravelT) *
                vergeNoise,
              0,
              1
            );

            r += (vr - r) * eraseWeight;
            g += (vg - g) * eraseWeight;
            b += (vb - b) * eraseWeight;
          }
        }

        const outIdx = (py * texSize + px) * 4;
        data[outIdx] = clamp(Math.round(r * 255), 0, 255);
        data[outIdx + 1] = clamp(Math.round(g * 255), 0, 255);
        data[outIdx + 2] = clamp(Math.round(b * 255), 0, 255);
        data[outIdx + 3] = 255;
      }
    }

    if (validHits === 0) return null;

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

      // Pass 1: Bulletproof road-bed trench carving (clamp <= roadY - 1.4m within 14m, smoothstep back to demY over 14m..38m)
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * NEAR_VERTEX_STEP_M;
          const idx = r * dim + c;
          const demSceneY = sample.elevationsM[idx] + biasToSceneY;

          let finalY = demSceneY;
          const roadHit = spline.queryNearestRoad(vx, vz);
          if (roadHit) {
            roadDists[idx] = roadHit.distToCenterM;
            const roadBedY = roadHit.roadY + ROAD_BED_OFFSET_M;
            if (roadHit.distToCenterM <= ROAD_CARVE_INNER_M) {
              finalY = roadBedY;
            } else if (roadHit.distToCenterM < ROAD_CARVE_OUTER_M) {
              const t = smoothstep01(
                (roadHit.distToCenterM - ROAD_CARVE_INNER_M) /
                  (ROAD_CARVE_OUTER_M - ROAD_CARVE_INNER_M)
              );
              finalY = roadBedY + (demSceneY - roadBedY) * t;
            }
          }

          heightsY[idx] = finalY;
          const pIdx = idx * 3;
          positions[pIdx] = vx;
          positions[pIdx + 1] = finalY;
          positions[pIdx + 2] = vz;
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

          // Subtle deterministic per-vertex tonal variation (±5%) so large valleys never look plastic
          const tone = 0.95 + hash2D(Math.round(vx / NEAR_VERTEX_STEP_M), Math.round(vz / NEAR_VERTEX_STEP_M), seed + 701) * 0.10;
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
        heightsY,
        slopesDeg,
        covers,
      };
      this.nearChunksList.push(runtime);
      this.nearChunkMap.set(packChunkKey(sample.cx, sample.cz), runtime);
    }
  }

  private buildFarVistaMesh(
    farGrid: DemFarGridSample,
    spline: CourseSpline3D,
    biasToSceneY: number,
    treelineM: number,
    snowlineM: number,
    palette: BiomeTerrainPalette,
    colorTable: PaletteColorTable,
    seed: number
  ): void {
    const { minX, minZ, stepM, cols, rows, elevationsM, rgb } = farGrid;
    const vertCount = cols * rows;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const colors = new Float32Array(vertCount * 3);
    const heightsY = new Float32Array(vertCount);
    const slopesDeg = new Float32Array(vertCount);
    const covers = new Uint8Array(vertCount);
    const farRoadDists = new Float32Array(vertCount);
    farRoadDists.fill(Infinity);

    // Pass 1: Depress far vista deeply (-45m) beneath near-corridor footprint so coarse 260m triangles never poke through
    for (let r = 0; r < rows; r++) {
      const vz = minZ + r * stepM;
      const v = 1 - r / (rows - 1);
      for (let c = 0; c < cols; c++) {
        const vx = minX + c * stepM;
        const idx = r * cols + c;
        let sceneY = elevationsM[idx] + biasToSceneY;

        const corr = spline.queryCorridorDistance(vx, vz, 4);
        if (corr) {
          farRoadDists[idx] = corr.distToRoadM;
          const depressedY = Math.min(sceneY + FAR_DEPRESS_DEPTH_M, corr.roadY + FAR_DEPRESS_DEPTH_M);
          if (corr.distToRoadM <= FAR_DEPRESS_INNER_M) {
            sceneY = depressedY;
          } else if (corr.distToRoadM < FAR_DEPRESS_OUTER_M) {
            const t = smoothstep01(
              (corr.distToRoadM - FAR_DEPRESS_INNER_M) /
                (FAR_DEPRESS_OUTER_M - FAR_DEPRESS_INNER_M)
            );
            sceneY = depressedY + (sceneY - depressedY) * t;
          }
        }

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

    // Pass 2: Normals + vertex colors
    const normals = new Float32Array(vertCount * 3);
    const tmpColor = new THREE.Color();
    const tmpSatColor = new THREE.Color();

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
        slopesDeg[idx] = slopeDeg;
        const absElevM = elevationsM[idx] + biasToSceneY + spline.baseElevationM;
        const hasSat = rgb !== null;
        const satR = hasSat ? rgb![pIdx] : 0;
        const satG = hasSat ? rgb![pIdx + 1] : 0;
        const satB = hasSat ? rgb![pIdx + 2] : 0;
        const distToRoadM = farRoadDists[idx];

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

        const tone = 0.94 + hash2D(c, r, seed + 919) * 0.12;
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

    const material = this.createTerrainMaterial();
    const mesh = new THREE.Mesh(geom, material);
    mesh.name = 'terrain-far-vista';
    mesh.frustumCulled = false;
    this.root.add(mesh);

    this.farVista = {
      minX,
      minZ,
      stepM,
      cols,
      rows,
      heightsY,
      slopesDeg,
      covers,
      mesh,
      material,
      satTexture: null,
      satState: 'idle',
    };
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

    const bounds = spline.getWorldBounds();
    const maxX = minX + (cols - 1) * stepM;
    const maxZ = minZ + (rows - 1) * stepM;
    let minY = Infinity;
    let maxY = -Infinity;

    // Pass 1: Vertical exaggeration, nesting beneath Tier 2 (<11.5km..15km), and 5km soft horizon rim drop
    for (let r = 0; r < rows; r++) {
      const vz = minZ + r * stepM;
      const v = 1 - r / (rows - 1);
      const dzBox = vz < bounds.minZ ? bounds.minZ - vz : vz > bounds.maxZ ? vz - bounds.maxZ : 0;
      const edgeDistZ = Math.min(vz - minZ, maxZ - vz);

      for (let c = 0; c < cols; c++) {
        const vx = minX + c * stepM;
        const idx = r * cols + c;
        const rawSceneY = elevationsM[idx] + biasToSceneY;

        const exagT = smoothstep01(Math.max(0, rawSceneY) / 250);
        let sceneY =
          rawSceneY > 0
            ? rawSceneY * (1 + (TIER3_VERTICAL_EXAGGERATION - 1) * exagT)
            : rawSceneY;

        const dxBox = vx < bounds.minX ? bounds.minX - vx : vx > bounds.maxX ? vx - bounds.maxX : 0;
        const distToRouteBoundsM = Math.max(dxBox, dzBox);
        if (distToRouteBoundsM <= TIER3_NEST_INNER_M) {
          sceneY += TIER3_NEST_DEPRESS_M;
        } else if (distToRouteBoundsM < TIER3_NEST_OUTER_M) {
          const nestT = smoothstep01(
            (distToRouteBoundsM - TIER3_NEST_INNER_M) /
              (TIER3_NEST_OUTER_M - TIER3_NEST_INNER_M)
          );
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
