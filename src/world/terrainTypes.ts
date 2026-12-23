/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Shared Worker <-> Main-Thread contracts for World Engine V2 terrain chunks.
 */

export type ChunkLod = 0 | 1 | 2;

export const SPLAT_TEXTURE_SIZE = 256;
export const CONTROL_TEXTURE_SIZE = 256;
export const LOD0_CONTROL_TEXTURE_SIZE = 512;
export const HEIGHTMAP_F16_SIZE = 64;

/** Returns controlMap resolution for a chunk LOD: 512x512 on LOD 0 (~0.5-1.0m/texel), 256x256 on LOD 1/2. */
export function getControlTextureSizeForLod(lod: ChunkLod): number {
  return lod === 0 ? LOD0_CONTROL_TEXTURE_SIZE : CONTROL_TEXTURE_SIZE;
}
export const SAT_LUMA_TEXTURE_SIZE = 128;
export const CHUNK_SKIRT_DEPTH_METERS = 25.0;
export const ROAD_SHOULDER_TAPER_METERS = 12.0;

export const DEFAULT_CHUNK_SEGMENTS_BY_LOD: Record<ChunkLod, number> = {
  0: 64,
  1: 32,
  2: 16,
};

export const DEFAULT_CHUNK_SIZE_METERS_BY_LOD: Record<ChunkLod, number> = {
  0: 256,
  1: 512,
  2: 1024,
};

export interface RoadSegment2D {
  x0: number;
  z0: number;
  y0: number;
  x1: number;
  z1: number;
  y1: number;
  halfWidth: number;
  isBridgeOrTunnel: boolean;
  /** True when the left side (-1) of this segment carries a retaining wall. */
  hasLeftRetainingWall?: boolean;
  /** True when the right side (+1) of this segment carries a retaining wall. */
  hasRightRetainingWall?: boolean;
  /** Smoothly calibrated local corridor vertical datum offset (m) along this road segment. */
  localDatumOffset?: number;
}

export interface ChunkRequest {
  requestId: number;
  chunkKey: string;
  lod: ChunkLod;
  /** World-space ENU minimum X coordinate of the chunk (meters East). */
  minX: number;
  /** World-space ENU minimum Z coordinate of the chunk (meters South). */
  minZ: number;
  /** Edge length of the square chunk in meters (defaults by LOD). */
  sizeM: number;
  /** Grid subdivisions per edge (`segments + 1` vertices per edge; defaults by LOD). */
  segments?: number;
  /** Geographic origin latitude (GPX start). */
  originLat: number;
  /** Geographic origin longitude (GPX start). */
  originLon: number;
  /** Optional cosine of course mean latitude so chunk ENU matches `CourseSpline3D` 1:1. */
  cosRefLat?: number;
  /** Reference elevation (m ASL) subtracted from DEM elevation so Y=0 matches course base. */
  baseElevationM: number;
  /** Vertical datum offset (m): median(roadY - rawTerrariumY) added to sampled DEM elevations. */
  demDatumOffsetM?: number;
  /** Fallback local Y elevation (meters relative to `baseElevationM`) when DEM tiles are unavailable. */
  fallbackLocalY?: number;
  /** Road spline segments overlapping or near this chunk (with at least ~20m padding). */
  roadSegments: RoadSegment2D[];
  /** Regional biome aridity factor (`0` = wet coastal/conifer, `1` = arid Spain/Colorado). */
  biomeAridity?: number;
  /** Regional mean annual temperature (°C) for per-instance conifer vs. broadleaf rules. */
  meanTempC?: number;
  /** Climate-driven fraction of trees that spawn as conifers (`0..1`). */
  coniferRatio?: number;
  /** Climate-driven tree height multiplier (`~0.78..1.60`). */
  treeHeightScale?: number;
  /** Climate-driven forest density multiplier (`~0.42..1.35`). */
  forestDensityScale?: number;
  /** Graphics preset density scale multiplier for foliage scatter (`~0.55..1.0`). */
  densityScale?: number;
  /** Whether to extract & merge town building meshes in this chunk (Low preset: LOD 0 only; Med/High/Ultra: LOD 0+1). */
  includeBuildings?: boolean;
  /** Preferred regional roof atlas column palette `[c0, c1, c2, c3]` (0=slate,1=terracotta,2=metal,3=shingle). */
  preferredRoofCols?: readonly [number, number, number, number];
  /** Optional flag to force offline/fallback path (useful for deterministic tests). */
  offlineOnly?: boolean;
}

export const FOLIAGE_INSTANCE_STRIDE = 6;

export type FoliageArchetypeId =
  | 'broadleaf_tree'
  | 'conifer_tree'
  | 'shrub_bush'
  | 'rock_boulder'
  | 'farm_prop';

/**
 * Packed zero-copy instance buffers emitted per chunk (`6 floats/instance`:
 * `[x, y, z, scale, rotY, colorTint]` in world ENU coordinates).
 */
export interface ChunkFoliageBuffers {
  broadleaf: Float32Array;
  conifer: Float32Array;
  shrub: Float32Array;
  rock: Float32Array;
  farmProp: Float32Array;
}

export function createEmptyChunkFoliageBuffers(): ChunkFoliageBuffers {
  return {
    broadleaf: new Float32Array(0),
    conifer: new Float32Array(0),
    shrub: new Float32Array(0),
    rock: new Float32Array(0),
    farmProp: new Float32Array(0),
  };
}

export interface BuildingFootprint {
  /** Packed chunk-local XZ coordinates `[x0, z0, x1, z1, ...]` relative to `(chunk.minX, chunk.minZ)`. */
  rings: Float32Array;
  /** Vertex count of each ring (ring 0 is outer boundary, subsequent rings are holes). */
  ringLengths: Uint16Array;
  /** Terrain elevation (local Y meters) sampled at the building centroid. */
  baseY: number;
  /** Extrusion height in meters (`render_height` or deterministic `6..9 m` fallback). */
  height: number;
}

/**
 * Single-draw-call merged town mesh payload built in the worker (`1 draw call per town chunk`).
 */
export interface TownMeshPayload {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  colors: Float32Array;
  /** Per-vertex `(col * 0.25, row * 0.25)` atlas cell origin (`vec2 aAtlasCell`). */
  atlasCells: Float32Array;
  /** Per-vertex `(worldCx, worldCz)` building centroid in meters (`vec2 aBuildingCentroid`). */
  centroids?: Float32Array;
  indices: Uint32Array;
  buildingCount: number;
}

export interface ChunkBuildStats {
  buildMs: number;
  demTilesFetched: number;
  demTilesCached: number;
  mvtTilesFetched: number;
  mvtTilesCached: number;
  usedFallbackDem: boolean;
  usedFallbackMvt: boolean;
}

export interface ChunkPayload {
  requestId: number;
  chunkKey: string;
  lod: ChunkLod;
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** `256 * 256 * 4`: R=grass, G=forest, B=farmland, A=urban (normalized so R+G+B+A === 255). */
  splatRgba: Uint8Array;
  /** Control texture edge resolution in texels (`512` on LOD 0, `256` on LOD 1 & 2). */
  controlSize: number;
  /** `controlSize * controlSize * 4`: R=GPX roadbed mask, G=water mask, B=OSM paved roads, A=OSM unpaved tracks. */
  controlRgba: Uint8Array;
  /** IEEE-754 half-float `64 * 64` chunk height grid for Pass 3 GPU grass snapping. */
  heightMapF16: Uint16Array;
  /** Exact `(segments + 1) * (segments + 1)` Float32 mesh vertex Y grid for LOD 0 triangle-exact grass snapping. */
  vertexHeightsF32?: Float32Array | null;
  /** Local Y elevation of water surface in this chunk, or `null` if no water is present. */
  waterLevelY: number | null;
  /** Extracted building footprints in chunk-local coordinates (populated on LOD 0 and LOD 1 only). */
  buildings: BuildingFootprint[];
  /** Deterministic worker-scattered foliage & boulder instance buffers (LOD 0 & LOD 1 only). */
  foliage: ChunkFoliageBuffers;
  /** Merged single-draw-call pitched-roof town geometry for this chunk (or `null` when empty/disabled). */
  townMesh: TownMeshPayload | null;
  /** Optional `128 * 128` satellite luminance map (R8) for macro bare-hill normal relief. */
  satLuma?: Uint8Array | null;
  stats: ChunkBuildStats;
}

export interface WorkerChunkError {
  requestId: number;
  chunkKey: string;
  error: string;
}

export type TerrainWorkerMessage =
  | { type: 'chunk-result'; payload: ChunkPayload }
  | { type: 'chunk-error'; error: WorkerChunkError };

export type TerrainWorkerCommand = {
  type: 'build-chunk';
  request: ChunkRequest;
};

/**
 * Collects all unique transferable `ArrayBuffer`s owned by a `ChunkPayload` for zero-copy `postMessage`.
 */
export function collectChunkPayloadTransferables(payload: ChunkPayload): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const add = (view: ArrayBufferView | null | undefined) => {
    if (!view || !(view.buffer instanceof ArrayBuffer)) return;
    seen.add(view.buffer);
  };

  add(payload.positions);
  add(payload.normals);
  add(payload.uvs);
  add(payload.indices);
  add(payload.splatRgba);
  add(payload.controlRgba);
  add(payload.heightMapF16);
  add(payload.vertexHeightsF32);
  add(payload.satLuma);

  if (payload.foliage) {
    add(payload.foliage.broadleaf);
    add(payload.foliage.conifer);
    add(payload.foliage.shrub);
    add(payload.foliage.rock);
    add(payload.foliage.farmProp);
  }

  if (payload.townMesh) {
    add(payload.townMesh.positions);
    add(payload.townMesh.normals);
    add(payload.townMesh.uvs);
    add(payload.townMesh.colors);
    add(payload.townMesh.atlasCells);
    add(payload.townMesh.centroids);
    add(payload.townMesh.indices);
  }

  for (let i = 0; i < payload.buildings.length; i++) {
    add(payload.buildings[i].rings);
    add(payload.buildings[i].ringLengths);
  }

  return Array.from(seen);
}
