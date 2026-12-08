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
  type DemFarGridSample,
  type DemNearChunkSample,
  type DemTerrainDataset,
  FAR_VISTA_BASE_STEP_M,
  FAR_VISTA_PAD_M,
  NEAR_CHUNK_SIZE_M,
  NEAR_CORRIDOR_HALF_WIDTH_M,
  NEAR_GRID_DIM,
  NEAR_VERTEX_STEP_M,
  sampleDemTerrainForCourse,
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

const ROAD_CARVE_INNER_M = 5.2;
const ROAD_CARVE_OUTER_M = 26.0;
const ROAD_BED_OFFSET_M = -0.25;

const FAR_DEPRESS_INNER_M = 850;
const FAR_DEPRESS_OUTER_M = 1200;
const FAR_DEPRESS_DEPTH_M = -12.0;

const NEAR_CHUNK_CULL_RADIUS_M = 4500;
const NEAR_CHUNK_CULL_RADIUS_SQ = NEAR_CHUNK_CULL_RADIUS_M * NEAR_CHUNK_CULL_RADIUS_M;

const SAT_TINT_BLEND = 0.22;
const CLIFF_SLOPE_DEG = 28.0;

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
  seed: number
): number {
  // 1. Coastal / low-elevation water
  if (absElevM <= 1.2) {
    if (hasSat && satB > satR + 10 && satB > satG - 6) {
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
    // Inland lakes / rivers
    if (satB > satR + 14 && satB > satG + 2 && slopeDeg < 5) {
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

interface NearChunkRuntime {
  cx: number;
  cz: number;
  originX: number;
  originZ: number;
  centerX: number;
  centerZ: number;
  mesh: THREE.Mesh;
  /** Final carved scene Y heights (NEAR_GRID_DIM * NEAR_GRID_DIM) for O(1) queries */
  heightsY: Float32Array;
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
  covers: Uint8Array;
  mesh: THREE.Mesh;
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
 * Two-tier chunked real-world / synthetic low-poly 3D terrain system:
 * - Tier 1: 480m x 480m corridor chunks at 20m spacing with hairpin-safe road-bed carving
 * - Tier 2: 12km-padded far vista heightfield (~260m spacing) + optional sea-level horizon water plane
 * Exposes O(1) `sampleTerrainHeight(x, z)` and `sampleTerrainCover(x, z)` for Steps 4 & 5.
 */
export class Terrain3D {
  public readonly root: THREE.Group;

  private readonly terrainMaterial: THREE.MeshLambertMaterial;
  private waterMaterial: THREE.MeshLambertMaterial | null = null;
  private waterMesh: THREE.Mesh | null = null;

  private nearChunksList: NearChunkRuntime[] = [];
  private nearChunkMap = new Map<number, NearChunkRuntime>();
  private farVista: FarVistaRuntime | null = null;
  private geometries: THREE.BufferGeometry[] = [];

  private stylePreset: Render3DStylePreset = 'gamecube';
  private disposed = false;

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'terrain-3d-root';

    this.terrainMaterial = new THREE.MeshLambertMaterial({
      vertexColors: true,
      flatShading: false,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
  }

  public async buildForCourse(
    spline: CourseSpline3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    stylePreset: Render3DStylePreset,
    isCancelled?: () => boolean
  ): Promise<boolean> {
    if (this.disposed) return false;
    this.stylePreset = stylePreset;
    this.terrainMaterial.flatShading = stylePreset === 'n64';
    this.terrainMaterial.needsUpdate = true;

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
    const biasToSceneY = dataset.demVerticalBiasM - spline.baseElevationM;

    // 1. Build Tier 1 Near Corridor Chunks (480m x 480m, 20m spacing, hairpin-safe road carving)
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

    // 2. Build Tier 2 Far Vista Heightfield (course bounds + 12km padding, ~260m spacing)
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

    // 3. Optional coastal horizon water plane at aligned sea level
    if (dataset.hasCoastalWater) {
      this.buildHorizonWaterPlane(dataset.farGrid, biasToSceneY - 0.15, palette.water);
    }

    return true;
  }

  public setStylePreset(preset: Render3DStylePreset): void {
    this.stylePreset = preset;
    const isN64 = preset === 'n64';
    if (this.terrainMaterial.flatShading !== isN64) {
      this.terrainMaterial.flatShading = isN64;
      this.terrainMaterial.needsUpdate = true;
    }
    if (this.waterMaterial && this.waterMaterial.flatShading !== isN64) {
      this.waterMaterial.flatShading = isN64;
      this.waterMaterial.needsUpdate = true;
    }
  }

  /**
   * Distance-culls Tier 1 near corridor chunks beyond 4500m from the camera to keep draw calls low.
   */
  public updateVisibility(cameraPos: THREE.Vector3): void {
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    for (let i = 0; i < this.nearChunksList.length; i++) {
      const chunk = this.nearChunksList[i];
      const dx = chunk.centerX - camX;
      const dz = chunk.centerZ - camZ;
      chunk.mesh.visible = dx * dx + dz * dz <= NEAR_CHUNK_CULL_RADIUS_SQ;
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
    this.terrainMaterial.dispose();
    if (this.waterMaterial) {
      this.waterMaterial.dispose();
      this.waterMaterial = null;
    }
  }

  private clearMeshes(): void {
    for (let i = 0; i < this.nearChunksList.length; i++) {
      this.root.remove(this.nearChunksList[i].mesh);
    }
    this.nearChunksList = [];
    this.nearChunkMap.clear();

    if (this.farVista) {
      this.root.remove(this.farVista.mesh);
      this.farVista = null;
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

  private buildSyntheticDataset(
    spline: CourseSpline3D,
    course: CourseRoute,
    palette: BiomeTerrainPalette,
    seed: number
  ): DemTerrainDataset {
    const chunkCoords = spline.collectCorridorChunks(NEAR_CHUNK_SIZE_M, NEAR_CORRIDOR_HALF_WIDTH_M);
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

    const bounds = spline.getWorldBounds();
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

    return {
      schemaVersion: 1,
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

    for (let i = 0; i < chunkSamples.length; i++) {
      const sample = chunkSamples[i];
      const originX = sample.cx * NEAR_CHUNK_SIZE_M;
      const originZ = sample.cz * NEAR_CHUNK_SIZE_M;

      const positions = new Float32Array(vertCount * 3);
      const colors = new Float32Array(vertCount * 3);
      const heightsY = new Float32Array(vertCount);
      const covers = new Uint8Array(vertCount);

      // Pass 1: Apply hairpin-safe road-bed carving for every vertex
      for (let r = 0; r < dim; r++) {
        const vz = originZ + r * NEAR_VERTEX_STEP_M;
        for (let c = 0; c < dim; c++) {
          const vx = originX + c * NEAR_VERTEX_STEP_M;
          const idx = r * dim + c;
          const demSceneY = sample.elevationsM[idx] + biasToSceneY;

          let finalY = demSceneY;
          const roadHit = spline.queryNearestRoad(vx, vz);
          if (roadHit) {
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
          const absElevM = spline.baseElevationM + heightsY[idx];
          const hasSat = sample.rgb !== null;
          const satR = hasSat ? sample.rgb![pIdx] : 0;
          const satG = hasSat ? sample.rgb![pIdx + 1] : 0;
          const satB = hasSat ? sample.rgb![pIdx + 2] : 0;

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
            seed
          );
          covers[idx] = cover;

          tmpColor.copy(colorTable.colors[cover]);
          if (hasSat && cover !== COVER_SNOW) {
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
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geom.setIndex(new THREE.BufferAttribute(sharedIndices, 1));
      geom.computeBoundingSphere();
      this.geometries.push(geom);

      const mesh = new THREE.Mesh(geom, this.terrainMaterial);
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
        heightsY,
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
    const colors = new Float32Array(vertCount * 3);
    const heightsY = new Float32Array(vertCount);
    const covers = new Uint8Array(vertCount);

    // Pass 1: Depress far vista gently beneath near-corridor footprint so it never pokes through Tier 1
    for (let r = 0; r < rows; r++) {
      const vz = minZ + r * stepM;
      for (let c = 0; c < cols; c++) {
        const vx = minX + c * stepM;
        const idx = r * cols + c;
        let sceneY = elevationsM[idx] + biasToSceneY;

        const corr = spline.queryCorridorDistance(vx, vz, 3);
        if (corr) {
          if (corr.distToRoadM <= FAR_DEPRESS_INNER_M) {
            sceneY += FAR_DEPRESS_DEPTH_M;
          } else if (corr.distToRoadM < FAR_DEPRESS_OUTER_M) {
            const t = smoothstep01(
              (corr.distToRoadM - FAR_DEPRESS_INNER_M) /
                (FAR_DEPRESS_OUTER_M - FAR_DEPRESS_INNER_M)
            );
            sceneY += FAR_DEPRESS_DEPTH_M * (1 - t);
          }
        }

        heightsY[idx] = sceneY;
        const pIdx = idx * 3;
        positions[pIdx] = vx;
        positions[pIdx + 1] = sceneY;
        positions[pIdx + 2] = vz;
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
        const absElevM = elevationsM[idx] + biasToSceneY + spline.baseElevationM;
        const hasSat = rgb !== null;
        const satR = hasSat ? rgb![pIdx] : 0;
        const satG = hasSat ? rgb![pIdx + 1] : 0;
        const satB = hasSat ? rgb![pIdx + 2] : 0;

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
          seed
        );
        covers[idx] = cover;

        tmpColor.copy(colorTable.colors[cover]);
        if (hasSat && cover !== COVER_SNOW) {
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
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(new THREE.BufferAttribute(buildGridIndices(cols, rows), 1));
    geom.computeBoundingSphere();
    this.geometries.push(geom);

    const mesh = new THREE.Mesh(geom, this.terrainMaterial);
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
      covers,
      mesh,
    };
  }

  private buildHorizonWaterPlane(
    farGrid: DemFarGridSample,
    seaLevelSceneY: number,
    waterColorHex: string
  ): void {
    const width = Math.max(24000, (farGrid.cols - 1) * farGrid.stepM + 8000);
    const depth = Math.max(24000, (farGrid.rows - 1) * farGrid.stepM + 8000);
    const centerX = farGrid.minX + ((farGrid.cols - 1) * farGrid.stepM) * 0.5;
    const centerZ = farGrid.minZ + ((farGrid.rows - 1) * farGrid.stepM) * 0.5;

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
