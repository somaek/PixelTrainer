/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Deterministic worker-side ecological foliage & boulder scatter for World Engine V2.
 *
 * Strictly consumes the chunk's `splatRgba`, `controlRg`, and carved heightfield
 * (`padHeights`) to emit zero-copy packed `Float32Array` buffers (`[x, y, z, scale, rotY, colorTint]`)
 * for LOD 0 and LOD 1 chunks.
 *
 * Ecological rules enforced:
 *  - Asset-free water & road: hard-reject if `waterMask > 0.02`, `roadMask > 0.85`,
 *    `urban > 0.55`, or `slope > 42 deg`.
 *  - Busy roadside band: when `roadMask` is in `[0.18, 0.75]`, boost shrub/bush/wildflower
 *    probability by `2.5x` for strong peripheral speed cues.
 *  - Open farmland rule: when `splat.b` (farmland) `> 0.60`, clear interior trees completely
 *    (`0` probability); allow hedgerow/bush lines ONLY along sharp `splat.b` boundary gradients,
 *    plus an ultra-sparse (`0.002` per chunk) placement slot for a simple farmhouse/tractor prop.
 *  - Rainfall / aridity cutoff: as `biomeAridity` rises from `0.0` (wet Flanders/Alps) toward
 *    `1.0` (arid Spain/Colorado), smoothly shift weights from broadleaf/conifer trees to low
 *    scrub bushes and roadside boulders.
 */

import {
  computeElevationConiferRatio,
  computeTreelineElevationM,
} from './ClimateLookup.ts';
import {
  CONTROL_TEXTURE_SIZE,
  createEmptyChunkFoliageBuffers,
  SPLAT_TEXTURE_SIZE,
  type BuildingFootprint,
  type ChunkFoliageBuffers,
  type ChunkLod,
  type RoadSegment2D,
} from './terrainTypes.ts';

export interface ScatterChunkFoliageParams {
  lod: ChunkLod;
  minX: number;
  minZ: number;
  sizeM: number;
  segments: number;
  /** Padded `(segments + 3) x (segments + 3)` carved elevation grid (local Y meters). */
  padHeights: Float32Array;
  /** Reference elevation (m ASL) so conifer vs. broadleaf responds to real altitude. */
  baseElevationM: number;
  /** Normalized `256*256*4` RGBA biome splat buffer (R=grass, G=forest, B=farmland, A=urban). */
  splatRgba: Uint8Array;
  /** Control map edge resolution (`512` on LOD 0, `256` on LOD 1/2). */
  controlSize?: number;
  /** `controlSize*controlSize*4` RGBA control buffer (R=GPX road, G=water, B=OSM paved, A=OSM unpaved). */
  controlRgba: Uint8Array;
  /** Regional biome aridity (`0` = wet/lush, `1` = arid/scrub). */
  biomeAridity: number;
  /** Optional regional mean annual temperature (°C) for climate/elevation conifer rules. */
  meanTempC?: number;
  /** Optional geographic latitude (°) for latitude-aware treeline cutoff & boreal conifer rules. */
  originLat?: number;
  /** Optional geographic longitude (°) to distinguish Atlantic Europe broadleafs from Pacific NW conifers. */
  originLon?: number;
  /** Optional climate-driven fraction of trees that spawn as conifers (`0..1`). */
  coniferRatio?: number;
  /** Optional climate-driven tree height multiplier (`~0.78..1.60`). */
  treeHeightScale?: number;
  /** Optional climate-driven forest density multiplier (`~0.42..1.35`). */
  forestDensityScale?: number;
  /** Preset density multiplier (`~0.35..1.15`). */
  densityScale: number;
  /** Optional worker-side `256*256` crop mask (`0=none`, `1=orchard`, `2=vineyard`). Zero extra GPU textures. */
  cropMask?: Uint8Array;
  /** Optional chunk-local/near road segments for exact 5m-70m corridor & setback math. */
  roadSegments?: readonly RoadSegment2D[];
  /** Optional chunk-local building footprints so yard trees & hedges never clip into houses. */
  buildings?: readonly BuildingFootprint[];
  /** Optional deterministic chunk seed offset (defaults to 0). */
  seedOffset?: number;
}

/** Encodes Mediterranean silvery olive-sage foliage tint in `colorTint` without changing stride 6. */
export const FOLIAGE_TINT_OLIVE_BASE = 2.0;
/** Encodes humid orchard-green foliage tint in `colorTint` without changing stride 6. */
export const FOLIAGE_TINT_ORCHARD_BASE = 4.0;

export function sampleCropMask(cropMask: Uint8Array | undefined, u: number, v: number): 0 | 1 | 2 {
  if (!cropMask || cropMask.length !== SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE) return 0;
  const px = clamp(Math.floor(u * SPLAT_TEXTURE_SIZE), 0, SPLAT_TEXTURE_SIZE - 1);
  const pz = clamp(Math.floor(v * SPLAT_TEXTURE_SIZE), 0, SPLAT_TEXTURE_SIZE - 1);
  const val = cropMask[pz * SPLAT_TEXTURE_SIZE + px];
  return val === 1 ? 1 : val === 2 ? 2 : 0;
}

const MAX_SLOPE_DEG = 48.0;
const COS_MAX_SLOPE = Math.cos((MAX_SLOPE_DEG * Math.PI) / 180);
const WATER_REJECT_THRESHOLD = 0.02;
const ROAD_REJECT_THRESHOLD = 0.85;
const TREE_ROAD_REJECT_THRESHOLD = 0.72;
export const OSM_PAVED_REJECT_THRESHOLD = 0.10;
export const OSM_UNPAVED_REJECT_THRESHOLD = 0.14;
const URBAN_REJECT_THRESHOLD = 0.55;
const OPEN_FARMLAND_THRESHOLD = 0.6;
const FARMLAND_BORDER_GRADIENT_THRESHOLD = 0.16;
const FARM_PROP_CHUNK_PROBABILITY = 0.002;
const ROADSIDE_BAND_MIN = 0.18;
const ROADSIDE_BAND_MAX = 0.75;
const ROADSIDE_SHRUB_BOOST = 2.5;
export const TREE_BUILDING_CLEARANCE_M = 3.2;
export const SHRUB_BUILDING_CLEARANCE_M = 1.8;
const RESIDENTIAL_GARDEN_URBAN_MIN = 0.14;
const TWO_PI = Math.PI * 2;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hash2D(ix: number, iz: number, salt: number): number {
  let h = (Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(salt | 0, 1442695041)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise2D(wx: number, wz: number, freq: number, salt: number): number {
  const x = wx * freq;
  const z = wz * freq;
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);

  const n00 = hash2D(x0, z0, salt);
  const n10 = hash2D(x0 + 1, z0, salt);
  const n01 = hash2D(x0, z0 + 1, salt);
  const n11 = hash2D(x0 + 1, z0 + 1, salt);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sz;
}

interface SplatSample {
  grass: number;
  forest: number;
  farmland: number;
  urban: number;
  farmGrad: number;
}

function sampleSplatAndFarmGrad(splatRgba: Uint8Array, u: number, v: number): SplatSample {
  const res = SPLAT_TEXTURE_SIZE;
  const px = clamp(Math.floor(u * res), 0, res - 1);
  const pz = clamp(Math.floor(v * res), 0, res - 1);
  const o = (pz * res + px) * 4;

  const r = splatRgba[o];
  const g = splatRgba[o + 1];
  const b = splatRgba[o + 2];
  const a = splatRgba[o + 3];
  const sum = r + g + b + a;
  const inv = sum > 0 ? 1 / sum : 1 / 255;

  // Estimate farmland boundary gradient across a 2-texel stencil (~4m on LOD 0)
  const pxL = Math.max(0, px - 2);
  const pxR = Math.min(res - 1, px + 2);
  const pzU = Math.max(0, pz - 2);
  const pzD = Math.min(res - 1, pz + 2);
  const bL = splatRgba[(pz * res + pxL) * 4 + 2] / 255;
  const bR = splatRgba[(pz * res + pxR) * 4 + 2] / 255;
  const bU = splatRgba[(pzU * res + px) * 4 + 2] / 255;
  const bD = splatRgba[(pzD * res + px) * 4 + 2] / 255;
  const farmGrad = Math.hypot(bR - bL, bD - bU);

  return {
    grass: r * inv,
    forest: g * inv,
    farmland: b * inv,
    urban: a * inv,
    farmGrad,
  };
}

interface ControlSample {
  roadMask: number;
  waterMask: number;
  osmPaved: number;
  osmUnpaved: number;
  /** Maximum water mask across a 1-texel safety halo so trunks/canopies never overhang water. */
  waterHaloMax: number;
  /** Maximum road mask across a 1-texel safety halo so wide tree trunks stay off asphalt. */
  roadHaloMax: number;
  /** Maximum OSM paved/unpaved mask across a ~2m radius so tall tree trunks stay off alleys/tracks. */
  osmPavedTreeHaloMax: number;
  osmUnpavedTreeHaloMax: number;
}

function sampleControlWithHalo(
  controlRgba: Uint8Array,
  controlSize: number,
  sizeM: number,
  u: number,
  v: number
): ControlSample {
  const res = controlSize;
  const fx = clamp(u, 0, 1) * (res - 1);
  const fz = clamp(v, 0, 1) * (res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const i00 = (z0 * res + x0) * 4;
  const i10 = (z0 * res + x1) * 4;
  const i01 = (z1 * res + x0) * 4;
  const i11 = (z1 * res + x1) * 4;

  const rTop = controlRgba[i00] + (controlRgba[i10] - controlRgba[i00]) * tx;
  const rBot = controlRgba[i01] + (controlRgba[i11] - controlRgba[i01]) * tx;
  const roadMask = (rTop + (rBot - rTop) * tz) / 255;

  const wTop = controlRgba[i00 + 1] + (controlRgba[i10 + 1] - controlRgba[i00 + 1]) * tx;
  const wBot = controlRgba[i01 + 1] + (controlRgba[i11 + 1] - controlRgba[i01 + 1]) * tx;
  const waterMask = (wTop + (wBot - wTop) * tz) / 255;

  const bTop = controlRgba[i00 + 2] + (controlRgba[i10 + 2] - controlRgba[i00 + 2]) * tx;
  const bBot = controlRgba[i01 + 2] + (controlRgba[i11 + 2] - controlRgba[i01 + 2]) * tx;
  const osmPaved = (bTop + (bBot - bTop) * tz) / 255;

  const aTop = controlRgba[i00 + 3] + (controlRgba[i10 + 3] - controlRgba[i00 + 3]) * tx;
  const aBot = controlRgba[i01 + 3] + (controlRgba[i11 + 3] - controlRgba[i01 + 3]) * tx;
  const osmUnpaved = (aTop + (aBot - aTop) * tz) / 255;

  // 1-texel safety halo prevents edge-straddling trees/bushes from encroaching on rivers or tarmac
  const px = Math.round(fx);
  const pz = Math.round(fz);
  const pxL = Math.max(0, px - 1);
  const pxR = Math.min(res - 1, px + 1);
  const pzU = Math.max(0, pz - 1);
  const pzD = Math.min(res - 1, pz + 1);

  const wCenter = controlRgba[(pz * res + px) * 4 + 1];
  const wL = controlRgba[(pz * res + pxL) * 4 + 1];
  const wR = controlRgba[(pz * res + pxR) * 4 + 1];
  const wU = controlRgba[(pzU * res + px) * 4 + 1];
  const wD = controlRgba[(pzD * res + px) * 4 + 1];
  const waterHaloMax = Math.max(waterMask, Math.max(wCenter, wL, wR, wU, wD) / 255);

  const rCenter = controlRgba[(pz * res + px) * 4];
  const rL = controlRgba[(pz * res + pxL) * 4];
  const rR = controlRgba[(pz * res + pxR) * 4];
  const rU = controlRgba[(pzU * res + px) * 4];
  const rD = controlRgba[(pzD * res + px) * 4];
  const roadHaloMax = Math.max(roadMask, Math.max(rCenter, rL, rR, rU, rD) / 255);

  // ~2 m neighborhood radius check for tall trees so trunks never clip into village alleys or farm tracks
  const treeRad = sizeM > 0 ? Math.max(1, Math.min(6, Math.round((2.0 * res) / sizeM))) : 1;
  const txL = Math.max(0, px - treeRad);
  const txR = Math.min(res - 1, px + treeRad);
  const tzU = Math.max(0, pz - treeRad);
  const tzD = Math.min(res - 1, pz + treeRad);
  const dRad = Math.max(1, Math.round(treeRad * 0.7071));
  const dxL = Math.max(0, px - dRad);
  const dxR = Math.min(res - 1, px + dRad);
  const dzU = Math.max(0, pz - dRad);
  const dzD = Math.min(res - 1, pz + dRad);

  const sampleOffsets = [
    (pz * res + px) * 4,
    (pz * res + txL) * 4,
    (pz * res + txR) * 4,
    (tzU * res + px) * 4,
    (tzD * res + px) * 4,
    (dzU * res + dxL) * 4,
    (dzU * res + dxR) * 4,
    (dzD * res + dxL) * 4,
    (dzD * res + dxR) * 4,
  ];
  let maxPavedByte = 0;
  let maxUnpavedByte = 0;
  for (let i = 0; i < sampleOffsets.length; i++) {
    const o = sampleOffsets[i];
    if (controlRgba[o + 2] > maxPavedByte) maxPavedByte = controlRgba[o + 2];
    if (controlRgba[o + 3] > maxUnpavedByte) maxUnpavedByte = controlRgba[o + 3];
  }

  return {
    roadMask,
    waterMask,
    osmPaved,
    osmUnpaved,
    waterHaloMax,
    roadHaloMax,
    osmPavedTreeHaloMax: Math.max(osmPaved, maxPavedByte / 255),
    osmUnpavedTreeHaloMax: Math.max(osmUnpaved, maxUnpavedByte / 255),
  };
}

function sampleHeightAndSlopeCos(
  padHeights: Float32Array,
  segments: number,
  sizeM: number,
  u: number,
  v: number
): { y: number; cosSlope: number } {
  const padDim = segments + 3;
  const cellM = sizeM / segments;
  const gx = clamp(u, 0, 1) * segments + 1;
  const gz = clamp(v, 0, 1) * segments + 1;
  const x0 = Math.floor(gx);
  const z0 = Math.floor(gz);
  const x1 = Math.min(padDim - 1, x0 + 1);
  const z1 = Math.min(padDim - 1, z0 + 1);
  const tx = gx - x0;
  const tz = gz - z0;

  const h00 = padHeights[z0 * padDim + x0];
  const h10 = padHeights[z0 * padDim + x1];
  const h01 = padHeights[z1 * padDim + x0];
  const h11 = padHeights[z1 * padDim + x1];
  const y = h00 + (h10 - h00) * tx + (h01 + (h11 - h01) * tx - (h00 + (h10 - h00) * tx)) * tz;

  // Central-difference slope at nearest interior grid node
  const cx = clamp(Math.round(gx), 1, segments + 1);
  const cz = clamp(Math.round(gz), 1, segments + 1);
  const dhdx = (padHeights[cz * padDim + (cx + 1)] - padHeights[cz * padDim + (cx - 1)]) / (2 * cellM);
  const dhdz = (padHeights[(cz + 1) * padDim + cx] - padHeights[(cz - 1) * padDim + cx]) / (2 * cellM);
  const cosSlope = 1 / Math.hypot(dhdx, 1, dhdz);

  return { y, cosSlope };
}

const FOREST_SETBACK_M = 4.5;
const FOREST_GUARDRAIL_SETBACK_M = 5.8;
const CORRIDOR_NEAR_M = 5.0;
const CORRIDOR_FAR_M = 70.0;
const DISTANT_THIN_START_M = 80.0;
const DISTANT_TREE_KEEP_FACTOR = 0.55; // ~45% fewer distant trees

/** Computes minimum distance outside road edge (`dist - halfWidth`) and guardrail flag. */
function sampleRoadEdgeClearance(
  wx: number,
  wz: number,
  roadSegments: readonly RoadSegment2D[] | undefined
): { clearanceM: number; hasGuardrail: boolean } {
  if (!roadSegments || roadSegments.length === 0) {
    return { clearanceM: Infinity, hasGuardrail: false };
  }
  let bestClearance = Infinity;
  let hasGuardrail = false;
  for (let i = 0; i < roadSegments.length; i++) {
    const s = roadSegments[i];
    const dx = s.x1 - s.x0;
    const dz = s.z1 - s.z0;
    const lenSq = dx * dx + dz * dz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = ((wx - s.x0) * dx + (wz - s.z0) * dz) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = s.x0 + dx * t;
    const pz = s.z0 + dz * t;
    const dist = Math.hypot(wx - px, wz - pz);
    const clearance = dist - s.halfWidth;
    if (clearance < bestClearance) {
      bestClearance = clearance;
      // Right-handed +Y up: right = (-dz, dx)
      const sideDot = (wx - px) * -dz + (wz - pz) * dx;
      hasGuardrail =
        sideDot >= 0 ? Boolean(s.hasRightRetainingWall) : Boolean(s.hasLeftRetainingWall);
    }
  }
  return { clearanceM: bestClearance, hasGuardrail };
}

interface BuildingClearanceRecord {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  ring: Float32Array;
  outerLen: number;
}

interface BuildingClearanceIndex {
  cellM: number;
  grid: Map<string, number[]>;
  records: BuildingClearanceRecord[];
}

function buildBuildingClearanceIndex(
  buildings: readonly BuildingFootprint[] | undefined
): BuildingClearanceIndex | null {
  if (!buildings || buildings.length === 0) return null;
  const cellM = 20.0;
  const maxPad = TREE_BUILDING_CLEARANCE_M + 0.5;
  const records: BuildingClearanceRecord[] = [];
  const grid = new Map<string, number[]>();

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (!b || b.rings.length < 6 || b.ringLengths.length === 0) continue;
    const outerLen = b.ringLengths[0];
    if (outerLen < 3) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let k = 0; k < outerLen; k++) {
      const rx = b.rings[k * 2];
      const rz = b.rings[k * 2 + 1];
      if (!Number.isFinite(rx) || !Number.isFinite(rz)) continue;
      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (rz < minZ) minZ = rz;
      if (rz > maxZ) maxZ = rz;
    }
    if (!Number.isFinite(minX)) continue;

    const recIdx = records.length;
    records.push({ minX, maxX, minZ, maxZ, ring: b.rings, outerLen });

    const gx0 = Math.floor((minX - maxPad) / cellM);
    const gx1 = Math.floor((maxX + maxPad) / cellM);
    const gz0 = Math.floor((minZ - maxPad) / cellM);
    const gz1 = Math.floor((maxZ + maxPad) / cellM);
    for (let gz = gz0; gz <= gz1; gz++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const key = `${gx}:${gz}`;
        const bucket = grid.get(key);
        if (bucket) bucket.push(recIdx);
        else grid.set(key, [recIdx]);
      }
    }
  }

  return records.length > 0 ? { cellM, grid, records } : null;
}

function pointInRingXZ(px: number, pz: number, ring: Float32Array, len: number): boolean {
  let inside = false;
  for (let i = 0, j = len - 1; i < len; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isWithinBuildingClearance(
  localX: number,
  localZ: number,
  clearanceM: number,
  index: BuildingClearanceIndex | null
): boolean {
  if (!index) return false;
  const gx = Math.floor(localX / index.cellM);
  const gz = Math.floor(localZ / index.cellM);
  const bucket = index.grid.get(`${gx}:${gz}`);
  if (!bucket) return false;

  const clearSq = clearanceM * clearanceM;
  for (let i = 0; i < bucket.length; i++) {
    const rec = index.records[bucket[i]];
    if (
      localX < rec.minX - clearanceM ||
      localX > rec.maxX + clearanceM ||
      localZ < rec.minZ - clearanceM ||
      localZ > rec.maxZ + clearanceM
    ) {
      continue;
    }
    if (pointInRingXZ(localX, localZ, rec.ring, rec.outerLen)) {
      return true;
    }
    const len = rec.outerLen;
    for (let k = 0; k < len; k++) {
      const kNext = (k + 1) % len;
      const ax = rec.ring[k * 2];
      const az = rec.ring[k * 2 + 1];
      const bx = rec.ring[kNext * 2];
      const bz = rec.ring[kNext * 2 + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      const t = lenSq > 1e-6 ? clamp(((localX - ax) * dx + (localZ - az) * dz) / lenSq, 0, 1) : 0;
      const cx = ax + dx * t;
      const cz = az + dz * t;
      const dSq = (localX - cx) * (localX - cx) + (localZ - cz) * (localZ - cz);
      if (dSq < clearSq) return true;
    }
  }
  return false;
}

/**
 * Generates deterministic, ecologically-valid foliage and boulder instance arrays for a chunk.
 * Runs in the Web Worker with zero Three.js/DOM dependencies.
 */
export function scatterChunkFoliage(params: ScatterChunkFoliageParams): ChunkFoliageBuffers {
  const {
    lod,
    minX,
    minZ,
    sizeM,
    segments,
    padHeights,
    baseElevationM,
    splatRgba,
    controlRgba,
    roadSegments,
  } = params;
  const controlSize = params.controlSize ?? CONTROL_TEXTURE_SIZE;

  if (lod === 2 || sizeM <= 0) {
    return createEmptyChunkFoliageBuffers();
  }

  const aridity = clamp(
    Number.isFinite(params.biomeAridity) ? params.biomeAridity : 0.25,
    0,
    1
  );
  const densityScale = clamp(
    Number.isFinite(params.densityScale) ? params.densityScale : 1.0,
    0.2,
    1.5
  );
  const forestDensityScale = clamp(
    Number.isFinite(params.forestDensityScale) ? params.forestDensityScale! : 1.0,
    0.35,
    1.45
  );
  const treeHeightScale = clamp(
    Number.isFinite(params.treeHeightScale) ? params.treeHeightScale! : 1.0,
    0.72,
    1.65
  );
  const explicitConiferRatio =
    typeof params.coniferRatio === 'number' && Number.isFinite(params.coniferRatio)
      ? clamp(params.coniferRatio, 0.0, 0.95)
      : null;
  const hasClimateElevRules =
    typeof params.meanTempC === 'number' && Number.isFinite(params.meanTempC) &&
    typeof params.originLat === 'number' && Number.isFinite(params.originLat);
  const treelineM =
    typeof params.originLat === 'number' && Number.isFinite(params.originLat)
      ? computeTreelineElevationM(params.originLat)
      : null;
  const seedOffset = params.seedOffset ?? 0;
  const hasRoadGeometry = Boolean(roadSegments && roadSegments.length > 0);
  const buildingIndex = buildBuildingClearanceIndex(params.buildings);

  // Aridity-driven ecological shift (wet coastal/conifer -> arid Spain/Colorado)
  const treeAridityFactor = clamp(1.0 - aridity * 0.94, 0.05, 1.0);
  const scrubAridityFactor = 0.72 + aridity * 1.15;
  const rockAridityFactor = 0.32 + aridity * 1.9;

  // LOD 0: tighter roadside conifer curtain, leaner distant slopes (<= 26k Ultra budget)
  // LOD 1: ~45% sparser distant forest trees paired with wider billboards
  const gridStepM = lod === 0 ? 10.0 : 32.0;
  const maxBroadleaf = lod === 0 ? Math.round(680 * densityScale) : Math.round(180 * densityScale);
  const maxConifer = lod === 0 ? Math.round(760 * densityScale) : Math.round(210 * densityScale);
  const maxTotalTrees = lod === 0 ? Math.round(860 * densityScale) : Math.round(260 * densityScale);
  // Reserve at least 55% of a road chunk's tree cap for the near 5m-70m forest corridor
  const maxDistantTrees = hasRoadGeometry ? Math.round(maxTotalTrees * 0.45) : maxTotalTrees;
  const maxShrub = lod === 0 ? Math.round(680 * densityScale) : 0;
  const maxRock = lod === 0 ? Math.round(160 * densityScale) : Math.round(35 * densityScale);
  let totalTreesPlaced = 0;
  let distantTreesPlaced = 0;

  const broadleaf: number[] = [];
  const conifer: number[] = [];
  const shrub: number[] = [];
  const rock: number[] = [];
  const farmProp: number[] = [];

  const minCellX = Math.floor(minX / gridStepM);
  const maxCellX = Math.floor((minX + sizeM) / gridStepM);
  const minCellZ = Math.floor(minZ / gridStepM);
  const maxCellZ = Math.floor((minZ + sizeM) / gridStepM);

  // Track best open-farmland spot for the ultra-sparse 0.002/chunk farmhouse/tractor prop
  let farmPropCandidateX = 0;
  let farmPropCandidateY = 0;
  let farmPropCandidateZ = 0;
  let hasFarmPropCandidate = false;

  const pushInstance = (
    target: number[],
    cap: number,
    x: number,
    y: number,
    z: number,
    scale: number,
    rotY: number,
    colorTint: number
  ): boolean => {
    if (target.length / 6 >= cap) return false;
    target.push(x, y, z, scale, rotY, colorTint);
    return true;
  };

  for (let cz = minCellZ; cz <= maxCellZ; cz++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const jx = 0.14 + hash2D(cx, cz, 11 + seedOffset) * 0.72;
      const jz = 0.14 + hash2D(cx, cz, 23 + seedOffset) * 0.72;
      const wx = (cx + jx) * gridStepM;
      const wz = (cz + jz) * gridStepM;

      if (wx < minX || wx >= minX + sizeM || wz < minZ || wz >= minZ + sizeM) {
        continue;
      }

      const u = (wx - minX) / sizeM;
      const v = (wz - minZ) / sizeM;

      const ctrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, u, v);
      // Hard Rule 1: Asset-free water, OSM paved/unpaved road network, & asphalt/gravel lip
      if (
        ctrl.waterMask > WATER_REJECT_THRESHOLD ||
        ctrl.waterHaloMax > WATER_REJECT_THRESHOLD ||
        ctrl.osmPaved > OSM_PAVED_REJECT_THRESHOLD ||
        ctrl.osmUnpaved > OSM_UNPAVED_REJECT_THRESHOLD
      ) {
        continue;
      }
      if (ctrl.roadMask > ROAD_REJECT_THRESHOLD) {
        // Still allow sparse compact ditch scrub bushes (0.6-1.3m) in the 1.6-4.0m unguarded verge band
        if (lod === 0 && hasRoadGeometry && ctrl.roadMask <= 0.96 && shrub.length / 6 < maxShrub) {
          const dSplat = sampleSplatAndFarmGrad(splatRgba, u, v);
          if (dSplat.urban <= URBAN_REJECT_THRESHOLD && dSplat.farmland <= OPEN_FARMLAND_THRESHOLD) {
            const dEdge = sampleRoadEdgeClearance(wx, wz, roadSegments);
            if (
              !dEdge.hasGuardrail &&
              dEdge.clearanceM >= 1.6 &&
              dEdge.clearanceM <= 4.0 &&
              !isWithinBuildingClearance(wx - minX, wz - minZ, SHRUB_BUILDING_CLEARANCE_M, buildingIndex)
            ) {
              const dElev = sampleHeightAndSlopeCos(padHeights, segments, sizeM, u, v);
              if (Number.isFinite(dElev.y) && dElev.cosSlope >= COS_MAX_SLOPE) {
                const ditchProb = Math.min(0.48, (0.28 + aridity * 0.16) * densityScale);
                if (hash2D(cx, cz, 311 + seedOffset) < ditchProb) {
                  const scrubScale = 0.55 + hash2D(cx, cz, 337 + seedOffset) * 0.63;
                  const sRot = hash2D(cx, cz, 347 + seedOffset) * TWO_PI;
                  const sTint = 0.42 + hash2D(cx, cz, 353 + seedOffset) * 0.48;
                  pushInstance(shrub, maxShrub, wx, dElev.y - 0.06, wz, scrubScale, sRot, sTint);
                }
              }
            }
          }
        }
        continue;
      }

      const splat = sampleSplatAndFarmGrad(splatRgba, u, v);
      if (splat.urban > URBAN_REJECT_THRESHOLD) {
        continue;
      }

      const { y, cosSlope } = sampleHeightAndSlopeCos(padHeights, segments, sizeM, u, v);
      if (!Number.isFinite(y) || cosSlope < COS_MAX_SLOPE) {
        continue;
      }

      const cropKind = sampleCropMask(params.cropMask, u, v);
      if (cropKind !== 0) {
        // Orchards and vineyards are populated in the dedicated aligned agricultural pass below
        continue;
      }

      const isOpenFarmland = splat.farmland > OPEN_FARMLAND_THRESHOLD;
      const isFarmlandBorder = isOpenFarmland && splat.farmGrad >= FARMLAND_BORDER_GRADIENT_THRESHOLD;
      const isRoadsideBand =
        ctrl.roadMask >= ROADSIDE_BAND_MIN && ctrl.roadMask <= ROADSIDE_BAND_MAX;
      const isResidentialGarden = splat.urban >= RESIDENTIAL_GARDEN_URBAN_MIN;
      const localX = wx - minX;
      const localZ = wz - minZ;
      const nearBuildingForTree =
        buildingIndex !== null &&
        isWithinBuildingClearance(localX, localZ, TREE_BUILDING_CLEARANCE_M, buildingIndex);
      const nearBuildingForShrub =
        nearBuildingForTree &&
        isWithinBuildingClearance(localX, localZ, SHRUB_BUILDING_CLEARANCE_M, buildingIndex);

      // Record a flat, dry, non-road interior farmland candidate for the ultra-sparse farm prop
      if (
        lod === 0 &&
        !hasFarmPropCandidate &&
        isOpenFarmland &&
        splat.farmland > 0.75 &&
        ctrl.roadMask < 0.12 &&
        cosSlope > 0.985
      ) {
        farmPropCandidateX = wx;
        farmPropCandidateY = y;
        farmPropCandidateZ = wz;
        hasFarmPropCandidate = true;
      }

      const roll = hash2D(cx, cz, 37 + seedOffset);
      const scaleRoll = hash2D(cx, cz, 53 + seedOffset);
      const rotRoll = hash2D(cx, cz, 71 + seedOffset);
      const tintRoll = hash2D(cx, cz, 89 + seedOffset);

      const roadEdge = hasRoadGeometry
        ? sampleRoadEdgeClearance(wx, wz, roadSegments)
        : { clearanceM: Infinity, hasGuardrail: false };
      const isForestedZone = splat.forest > 0.35;
      const forestSetbackM = roadEdge.hasGuardrail ? FOREST_GUARDRAIL_SETBACK_M : FOREST_SETBACK_M;
      const inForestCorridor =
        lod === 0 &&
        hasRoadGeometry &&
        roadEdge.clearanceM >= CORRIDOR_NEAR_M &&
        roadEdge.clearanceM <= CORRIDOR_FAR_M;
      const isDistantTreeZone =
        lod === 1 || (hasRoadGeometry && roadEdge.clearanceM > DISTANT_THIN_START_M);

      // Compute biome-driven probabilities
      let treeProb = 0;
      let shrubProb = 0;
      let rockProb = 0;

      if (isOpenFarmland) {
        // Hard Rule 3: Open farmland clears interior trees completely (0 probability)
        treeProb = 0;
        // Allow denser bocage hedgerow/bush lines ONLY along sharp farmland boundary gradients
        const bocageFactor = aridity < 0.45 ? 1.55 : 1.0;
        shrubProb = isFarmlandBorder ? Math.min(0.84, 0.46 * bocageFactor * densityScale) : 0;
        rockProb = 0;
      } else {
        // Forest + unmapped grass/mountain tree probability modulated by aridity & coherent grove patches
        const groveNoise = valueNoise2D(wx, wz, 0.0068, 131);
        const meadowGrove = groveNoise > 0.36 ? (groveNoise - 0.36) / 0.64 : 0;
        const rawTreeBase = isResidentialGarden
          ? (lod === 0 ? 0.26 + meadowGrove * 0.16 : 0.18)
          : splat.forest * (lod === 0 ? 0.80 : 0.62) +
            splat.grass * (lod === 0 ? 0.16 + meadowGrove * 0.40 : 0.12 + meadowGrove * 0.28);
        treeProb = rawTreeBase * treeAridityFactor * forestDensityScale * densityScale;

        // Reallocate instance budget: boost 5m-70m corridor (1.8x-2.2x in forest), thin >80m (~45% fewer)
        if (inForestCorridor && splat.forest > 0.40) {
          treeProb = Math.min(0.92, treeProb * 1.95);
        } else if (isDistantTreeZone) {
          treeProb *= DISTANT_TREE_KEEP_FACTOR;
        }

        // Strict building clearance: never spawn trees inside or overhanging house walls
        if (nearBuildingForTree) {
          treeProb = 0;
        }

        // Tightened forested highway setback: allow tall conifers up to +4.5m (+5.8m on guardrail sides),
        // and hard-reject any tree closer than that setback when road geometry is present.
        if (isForestedZone && hasRoadGeometry && roadEdge.clearanceM < forestSetbackM) {
          treeProb = 0;
        }
        const allowForestedCloseEdge =
          isForestedZone && hasRoadGeometry && roadEdge.clearanceM >= forestSetbackM;
        if (!allowForestedCloseEdge) {
          if (ctrl.roadMask > TREE_ROAD_REJECT_THRESHOLD || ctrl.roadHaloMax > ROAD_REJECT_THRESHOLD) {
            treeProb = 0;
          }
        } else if (ctrl.roadMask > ROAD_REJECT_THRESHOLD) {
          treeProb = 0;
        }
        // Keep tall tree trunks ~2m clear of OSM village alleys, side roads, and farm tracks
        if (
          ctrl.osmPavedTreeHaloMax > OSM_PAVED_REJECT_THRESHOLD ||
          ctrl.osmUnpavedTreeHaloMax > OSM_UNPAVED_REJECT_THRESHOLD
        ) {
          treeProb = 0;
        }

        // Base shrub/bush probability (open forest keeps aridShrubs > wetShrubs; residential gardens grow lush hedges)
        const rawShrubBase = isResidentialGarden
          ? 0.34
          : splat.forest * 0.18 +
            splat.grass * (0.095 + aridity * 0.12) +
            splat.farmland * 0.04;
        shrubProb = rawShrubBase * (isResidentialGarden ? 1.0 : scrubAridityFactor) * densityScale;
        if (nearBuildingForShrub) {
          shrubProb = 0;
        }

        // Boulders favor steeper slopes (> 15 deg), rocky cuts, and arid biomes (suppressed inside town gardens)
        const slopeSteepness = clamp((1.0 - cosSlope) / (1.0 - COS_MAX_SLOPE), 0, 1);
        const rawRockBase = isResidentialGarden || nearBuildingForShrub
          ? 0
          : (0.012 + slopeSteepness * 0.24) * rockAridityFactor +
            (isRoadsideBand ? 0.025 * (0.5 + aridity) : 0);
        rockProb = rawRockBase * densityScale;

        // Latitude-aware alpine/arctic treeline cutoff: taper trees to 0 across [treelineM-120, treelineM+60]
        // while shifting upper ridges naturally into low tundra/shrubs and bare alpine rock
        if (treelineM !== null) {
          const worldElevM = baseElevationM + y;
          const aboveLo = worldElevM - (treelineM - 120);
          if (aboveLo > 0) {
            const tLine = clamp(aboveLo / 180, 0, 1);
            const smoothLine = tLine * tLine * (3 - 2 * tLine);
            treeProb *= 1 - smoothLine;
            // Boost tundra/low-shrub transition slightly, then fade rock ridges bare well above treeline
            const tundraFade = 1 - clamp((worldElevM - (treelineM + 160)) / 240, 0, 1);
            shrubProb = Math.min(0.65, shrubProb * (1 + smoothLine * 0.55) * tundraFade);
            rockProb = Math.min(0.75, rockProb + smoothLine * 0.18);
          }
        }

        // Hard Rule 2: Busy roadside band boosts shrub/bush/wildflower probability by 2.5x
        if (isRoadsideBand && !nearBuildingForShrub) {
          shrubProb = Math.min(0.88, shrubProb * ROADSIDE_SHRUB_BOOST + 0.16 * densityScale);
        }
        // Dense understory brush/ferns inside the 5m-70m forested road corridor
        if (inForestCorridor && splat.forest > 0.40 && !nearBuildingForShrub) {
          shrubProb = Math.min(0.90, shrubProb * 1.85 + 0.12 * densityScale);
        }
        // Keep guardrail shoulders clear of shrubs (< 4.0m)
        if (hasRoadGeometry && roadEdge.hasGuardrail && roadEdge.clearanceM < 4.0) {
          shrubProb = 0;
        }
      }

      // Normalize combined probability so archetypes never exceed 1.0
      const totalProb = treeProb + shrubProb + rockProb;
      const probScale = totalProb > 0.94 ? 0.94 / totalProb : 1.0;
      const pTree = treeProb * probScale;
      const pShrub = shrubProb * probScale;
      const pRock = rockProb * probScale;

      if (roll < pTree) {
        // Choose conifer vs broadleaf from climate + latitude + actual vertex elevation
        const worldElevM = baseElevationM + y;
        let isConifer: boolean;
        if (hasClimateElevRules) {
          const elevConiferRatio = computeElevationConiferRatio({
            aridity,
            meanTempC: params.meanTempC!,
            lat: params.originLat!,
            lon: params.originLon,
            elevationM: worldElevM,
          });
          // Strictly 0% conifers when ratio === 0; avoid forcing pines on warm lowland hills
          const speciesNoise = valueNoise2D(wx, wz, 0.005, 197);
          isConifer = elevConiferRatio > 0.001 && speciesNoise < elevConiferRatio;
        } else {
          const altConiferBias = clamp((worldElevM - 550) / 950, 0, 0.72);
          const speciesNoise = valueNoise2D(wx, wz, 0.005, 197);
          const coniferThreshold =
            explicitConiferRatio !== null
              ? clamp(explicitConiferRatio + altConiferBias * 0.25, 0.0, 0.92)
              : clamp(0.24 + altConiferBias - aridity * 0.14, 0.0, 0.85);
          isConifer = coniferThreshold > 0.001 && speciesNoise < coniferThreshold;
        }
        // European residential town gardens favor ornamental broadleaf shade trees over tall forest conifers
        if (isResidentialGarden && aridity < 0.65 && worldElevM < 1200) {
          isConifer = false;
        }

        // Realistic clamped tree heights so treeHeightScale & distantBoost never create giant blobs
        const canPlaceTree =
          totalTreesPlaced < maxTotalTrees &&
          (!isDistantTreeZone || distantTreesPlaced < maxDistantTrees);
        if (canPlaceTree) {
          const baseScale = isResidentialGarden
            ? clamp(0.58 + scaleRoll * 0.36, 0.55, 0.96)
            : isDistantTreeZone && lod === 1
              ? clamp(0.78 + scaleRoll * 0.44, 0.75, 1.28)
              : isConifer
                ? clamp((0.78 + scaleRoll * 0.48) * clamp(treeHeightScale, 0.85, 1.38), 0.75, 1.48)
                : clamp((0.72 + scaleRoll * 0.40) * clamp(treeHeightScale, 0.85, 1.18), 0.65, 1.25);
          const rotY = rotRoll * TWO_PI;
          let placed = false;
          if (isConifer) {
            placed = pushInstance(conifer, maxConifer, wx, y - 0.16, wz, baseScale, rotY, tintRoll);
            // Mix 1.4-3.2m understory fern/brush right at the base of corridor conifers
            if (
              placed &&
              lod === 0 &&
              inForestCorridor &&
              splat.forest > 0.40 &&
              shrub.length / 6 < maxShrub &&
              hash2D(cx, cz, 409 + seedOffset) < 0.65
            ) {
              const ang = hash2D(cx, cz, 419 + seedOffset) * TWO_PI;
              const dist = 1.6 + hash2D(cx, cz, 431 + seedOffset) * 2.2;
              const fx = wx + Math.cos(ang) * dist;
              const fz = wz + Math.sin(ang) * dist;
              if (fx >= minX && fx < minX + sizeM && fz >= minZ && fz < minZ + sizeM) {
                const fu = (fx - minX) / sizeM;
                const fv = (fz - minZ) / sizeM;
                const fCtrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, fu, fv);
                if (
                  fCtrl.waterMask <= WATER_REJECT_THRESHOLD &&
                  fCtrl.roadMask <= ROAD_REJECT_THRESHOLD &&
                  fCtrl.osmPaved <= OSM_PAVED_REJECT_THRESHOLD &&
                  fCtrl.osmUnpaved <= OSM_UNPAVED_REJECT_THRESHOLD
                ) {
                  const fScale = 1.25 + hash2D(cx, cz, 443 + seedOffset) * 1.55; // ~1.4-3.2m
                  pushInstance(shrub, maxShrub, fx, y - 0.08, fz, fScale, ang, 0.35 + tintRoll * 0.45);
                }
              }
            }
          } else {
            placed = pushInstance(broadleaf, maxBroadleaf, wx, y - 0.16, wz, baseScale, rotY, tintRoll);
            // Pair lush roadside/corridor broadleafs in humid temperate zones with an understory hedgerow shrub
            if (
              placed &&
              lod === 0 &&
              aridity < 0.48 &&
              (isRoadsideBand || inForestCorridor) &&
              shrub.length / 6 < maxShrub &&
              hash2D(cx, cz, 457 + seedOffset) < 0.72
            ) {
              const ang = hash2D(cx, cz, 461 + seedOffset) * TWO_PI;
              const dist = 1.4 + hash2D(cx, cz, 467 + seedOffset) * 2.1;
              const fx = wx + Math.cos(ang) * dist;
              const fz = wz + Math.sin(ang) * dist;
              if (fx >= minX && fx < minX + sizeM && fz >= minZ && fz < minZ + sizeM) {
                const fu = (fx - minX) / sizeM;
                const fv = (fz - minZ) / sizeM;
                const fCtrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, fu, fv);
                if (
                  fCtrl.waterMask <= WATER_REJECT_THRESHOLD &&
                  fCtrl.roadMask <= ROAD_REJECT_THRESHOLD &&
                  fCtrl.osmPaved <= OSM_PAVED_REJECT_THRESHOLD &&
                  fCtrl.osmUnpaved <= OSM_UNPAVED_REJECT_THRESHOLD &&
                  !isWithinBuildingClearance(fx - minX, fz - minZ, SHRUB_BUILDING_CLEARANCE_M, buildingIndex)
                ) {
                  const fEdge = hasRoadGeometry
                    ? sampleRoadEdgeClearance(fx, fz, roadSegments)
                    : { clearanceM: Infinity, hasGuardrail: false };
                  if (!fEdge.hasGuardrail || fEdge.clearanceM >= 4.0) {
                    const fScale = 1.35 + hash2D(cx, cz, 479 + seedOffset) * 1.45;
                    pushInstance(shrub, maxShrub, fx, y - 0.08, fz, fScale, ang, 0.42 + tintRoll * 0.48);
                  }
                }
              }
            }
          }
          if (placed) {
            totalTreesPlaced++;
            if (isDistantTreeZone) distantTreesPlaced++;
          }
        }
      } else if (lod === 0 && roll < pTree + pShrub) {
        // 1.3..2.9x on ~1.1m base shrub -> lush 1.5..3.4m roadside bocage hedgerows & field-edge bushes
        const isHedgerowEdge = isRoadsideBand || isFarmlandBorder || (inForestCorridor && splat.forest > 0.40);
        const roadsideBoostScale = isHedgerowEdge
          ? (aridity < 0.48 ? 1.40 + scaleRoll * 1.50 : 1.22 + scaleRoll * 1.38)
          : 0.92 + scaleRoll * 0.78;
        // Encode slight wildflower tint richness in upper range [0.55..1.0] for roadside shrubs
        const tint = isRoadsideBand ? 0.45 + tintRoll * 0.55 : tintRoll * 0.65;
        pushInstance(
          shrub,
          maxShrub,
          wx,
          y - 0.08,
          wz,
          roadsideBoostScale,
          rotRoll * TWO_PI,
          tint
        );
      } else if (roll < pTree + pShrub + pRock) {
        const rockScale = (0.55 + scaleRoll * 0.95) * (lod === 1 ? 1.4 : 1.0);
        pushInstance(rock, maxRock, wx, y - 0.18, wz, rockScale, rotRoll * TWO_PI, tintRoll);
      }

      // Extra roadside micro-cluster pass on LOD 0 so the [0.18..0.75] verge band forms lush bocage hedgerows
      if (lod === 0 && isRoadsideBand && !isOpenFarmland && shrub.length / 6 < maxShrub) {
        const humidHedgerow = aridity < 0.48;
        const extraCount = humidHedgerow ? 3 : 2;
        const extraProb = Math.min(
          humidHedgerow ? 0.88 : 0.76,
          (humidHedgerow ? 0.38 : 0.28) * ROADSIDE_SHRUB_BOOST * scrubAridityFactor * densityScale
        );
        for (let k = 0; k < extraCount; k++) {
          if (shrub.length / 6 >= maxShrub) break;
          const kSalt = k * 79;
          const subRoll = hash2D(cx, cz, 211 + kSalt + seedOffset);
          if (subRoll >= extraProb) continue;
          const sx = (cx + 0.06 + hash2D(cx, cz, 223 + kSalt + seedOffset) * 0.88) * gridStepM;
          const sz = (cz + 0.06 + hash2D(cx, cz, 239 + kSalt + seedOffset) * 0.88) * gridStepM;
          if (sx < minX || sx >= minX + sizeM || sz < minZ || sz >= minZ + sizeM) continue;
          const su = (sx - minX) / sizeM;
          const sv = (sz - minZ) / sizeM;
          const sCtrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, su, sv);
          if (
            sCtrl.waterMask <= WATER_REJECT_THRESHOLD &&
            sCtrl.waterHaloMax <= WATER_REJECT_THRESHOLD &&
            sCtrl.osmPaved <= OSM_PAVED_REJECT_THRESHOLD &&
            sCtrl.osmUnpaved <= OSM_UNPAVED_REJECT_THRESHOLD &&
            sCtrl.roadMask >= ROADSIDE_BAND_MIN &&
            sCtrl.roadMask <= ROADSIDE_BAND_MAX
          ) {
            const sSplat = sampleSplatAndFarmGrad(splatRgba, su, sv);
            if (
              sSplat.urban <= URBAN_REJECT_THRESHOLD &&
              sSplat.farmland <= OPEN_FARMLAND_THRESHOLD &&
              !isWithinBuildingClearance(sx - minX, sz - minZ, SHRUB_BUILDING_CLEARANCE_M, buildingIndex)
            ) {
              const sEdge = hasRoadGeometry
                ? sampleRoadEdgeClearance(sx, sz, roadSegments)
                : { clearanceM: Infinity, hasGuardrail: false };
              if (sEdge.hasGuardrail && sEdge.clearanceM < 4.0) continue;
              const sElev = sampleHeightAndSlopeCos(padHeights, segments, sizeM, su, sv);
              if (Number.isFinite(sElev.y) && sElev.cosSlope >= COS_MAX_SLOPE) {
                const sScale = humidHedgerow
                  ? 1.35 + hash2D(cx, cz, 251 + kSalt + seedOffset) * 1.45
                  : 1.15 + hash2D(cx, cz, 251 + kSalt + seedOffset) * 1.15;
                const sRot = hash2D(cx, cz, 263 + kSalt + seedOffset) * TWO_PI;
                const sTint = 0.5 + hash2D(cx, cz, 277 + kSalt + seedOffset) * 0.5;
                pushInstance(shrub, maxShrub, sx, sElev.y - 0.08, sz, sScale, sRot, sTint);
              }
            }
          }
        }
      }

      // Sparse compact ditch scrub bushes (0.6-1.3m tall) in halfWidth+1.6m..halfWidth+4.0m band
      // outside urban zones and guardrails (reuses existing shrub InstancedMesh: +0 draw calls)
      if (
        lod === 0 &&
        hasRoadGeometry &&
        !isOpenFarmland &&
        shrub.length / 6 < maxShrub &&
        roadEdge.clearanceM <= 14.0
      ) {
        const ditchProb = Math.min(0.48, (0.28 + aridity * 0.16) * densityScale);
        const ditchRoll = hash2D(cx, cz, 311 + seedOffset);
        if (ditchRoll < ditchProb) {
          const sx = (cx + 0.10 + hash2D(cx, cz, 317 + seedOffset) * 0.80) * gridStepM;
          const sz = (cz + 0.10 + hash2D(cx, cz, 331 + seedOffset) * 0.80) * gridStepM;
          if (sx >= minX && sx < minX + sizeM && sz >= minZ && sz < minZ + sizeM) {
            const su = (sx - minX) / sizeM;
            const sv = (sz - minZ) / sizeM;
            const sCtrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, su, sv);
            if (
              sCtrl.waterMask <= WATER_REJECT_THRESHOLD &&
              sCtrl.waterHaloMax <= WATER_REJECT_THRESHOLD &&
              sCtrl.osmPaved <= OSM_PAVED_REJECT_THRESHOLD &&
              sCtrl.osmUnpaved <= OSM_UNPAVED_REJECT_THRESHOLD &&
              sCtrl.roadMask <= 0.96
            ) {
              const sSplat = sampleSplatAndFarmGrad(splatRgba, su, sv);
              if (
                sSplat.urban <= URBAN_REJECT_THRESHOLD &&
                sSplat.farmland <= OPEN_FARMLAND_THRESHOLD &&
                !isWithinBuildingClearance(sx - minX, sz - minZ, SHRUB_BUILDING_CLEARANCE_M, buildingIndex)
              ) {
                const sEdge = sampleRoadEdgeClearance(sx, sz, roadSegments);
                if (
                  !sEdge.hasGuardrail &&
                  sEdge.clearanceM >= 1.6 &&
                  sEdge.clearanceM <= 4.0
                ) {
                  const sElev = sampleHeightAndSlopeCos(padHeights, segments, sizeM, su, sv);
                  if (Number.isFinite(sElev.y) && sElev.cosSlope >= COS_MAX_SLOPE) {
                    // ~0.60-1.30m tall on ~1.1m base shrub geometry
                    const scrubScale = 0.55 + hash2D(cx, cz, 337 + seedOffset) * 0.63;
                    const sRot = hash2D(cx, cz, 347 + seedOffset) * TWO_PI;
                    const sTint = 0.42 + hash2D(cx, cz, 353 + seedOffset) * 0.48;
                    pushInstance(shrub, maxShrub, sx, sElev.y - 0.06, sz, scrubScale, sRot, sTint);
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  // Ultra-sparse (0.002 per chunk) farmhouse/tractor prop placement on open farmland
  if (lod === 0 && hasFarmPropCandidate) {
    const chunkCellX = Math.round(minX / sizeM);
    const chunkCellZ = Math.round(minZ / sizeM);
    const farmRoll = hash2D(chunkCellX, chunkCellZ, 997 + seedOffset);
    if (farmRoll < FARM_PROP_CHUNK_PROBABILITY) {
      const farmRot = hash2D(chunkCellX, chunkCellZ, 1009 + seedOffset) * TWO_PI;
      const farmScale = 0.9 + hash2D(chunkCellX, chunkCellZ, 1013 + seedOffset) * 0.25;
      const farmTint = hash2D(chunkCellX, chunkCellZ, 1021 + seedOffset);
      farmProp.push(
        farmPropCandidateX,
        farmPropCandidateY - 0.12,
        farmPropCandidateZ,
        farmScale,
        farmRot,
        farmTint
      );
    }
  }

  // Dedicated aligned agricultural pass: real OSM/OpenFreeMap olive orchards & vineyards
  const cropMask = params.cropMask;
  if (cropMask && cropMask.length === SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE) {
    const chunkCenterX = minX + sizeM * 0.5;
    const chunkCenterZ = minZ + sizeM * 0.5;
    const chunkOrientAngle =
      hash2D(Math.round(minX * 0.01), Math.round(minZ * 0.01), 503 + seedOffset) * Math.PI;
    const cosA = Math.cos(chunkOrientAngle);
    const sinA = Math.sin(chunkOrientAngle);
    const halfDiag = sizeM * 0.72;
    const orchardTintBase = aridity >= 0.40 ? FOLIAGE_TINT_OLIVE_BASE : FOLIAGE_TINT_ORCHARD_BASE;

    // 1. Orchards (cropMask === 1): regular 9.5m x 9.5m grid, +/-1.2m jitter, 12% gap skips, 3.5-5.8m crowns
    const orchardSpacing = lod === 0 ? 9.5 : 19.0;
    const orchardMaxIdx = Math.ceil(halfDiag / orchardSpacing);
    for (let rz = -orchardMaxIdx; rz <= orchardMaxIdx && totalTreesPlaced < maxTotalTrees; rz++) {
      for (let rx = -orchardMaxIdx; rx <= orchardMaxIdx && totalTreesPlaced < maxTotalTrees; rx++) {
        if (broadleaf.length / 6 >= maxBroadleaf) break;
        const skipRoll = hash2D(rx, rz, 607 + seedOffset);
        if (skipRoll < 0.12) continue;

        const lx = rx * orchardSpacing + (hash2D(rx, rz, 613 + seedOffset) - 0.5) * 2.4;
        const lz = rz * orchardSpacing + (hash2D(rx, rz, 617 + seedOffset) - 0.5) * 2.4;
        const wx = chunkCenterX + lx * cosA - lz * sinA;
        const wz = chunkCenterZ + lx * sinA + lz * cosA;
        if (wx < minX || wx >= minX + sizeM || wz < minZ || wz >= minZ + sizeM) continue;

        const u = (wx - minX) / sizeM;
        const v = (wz - minZ) / sizeM;
        if (sampleCropMask(cropMask, u, v) !== 1) continue;

        const ctrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, u, v);
        if (ctrl.waterMask > WATER_REJECT_THRESHOLD || ctrl.waterHaloMax > WATER_REJECT_THRESHOLD) continue;
        if (ctrl.roadMask > TREE_ROAD_REJECT_THRESHOLD || ctrl.roadHaloMax > ROAD_REJECT_THRESHOLD) continue;
        if (
          ctrl.osmPavedTreeHaloMax > OSM_PAVED_REJECT_THRESHOLD ||
          ctrl.osmUnpavedTreeHaloMax > OSM_UNPAVED_REJECT_THRESHOLD
        ) {
          continue;
        }

        const splat = sampleSplatAndFarmGrad(splatRgba, u, v);
        if (splat.urban > URBAN_REJECT_THRESHOLD) continue;

        const { y, cosSlope } = sampleHeightAndSlopeCos(padHeights, segments, sizeM, u, v);
        if (!Number.isFinite(y) || cosSlope < COS_MAX_SLOPE) continue;

        const scaleRoll = hash2D(rx, rz, 631 + seedOffset);
        const rotY = hash2D(rx, rz, 641 + seedOffset) * TWO_PI;
        const tintRoll = hash2D(rx, rz, 647 + seedOffset);
        // Compact rounded orchard crowns: 0.34..0.54 on ~10.5m base broadleaf -> ~3.6-5.7m tall
        const orchardScale = lod === 0 ? 0.34 + scaleRoll * 0.20 : 0.42 + scaleRoll * 0.18;
        if (
          pushInstance(
            broadleaf,
            maxBroadleaf,
            wx,
            y - 0.12,
            wz,
            orchardScale,
            rotY,
            orchardTintBase + tintRoll
          )
        ) {
          totalTreesPlaced++;
        }
      }
    }

    // 2. Vineyards (cropMask === 2, LOD 0): parallel 3.5m rows, 4.5m along-row spacing, 1.1-1.5m shrub clusters
    if (lod === 0 && maxShrub > 0) {
      const vineRowSpacing = 3.5;
      const vineAlongSpacing = 4.5;
      const maxRowIdx = Math.ceil(halfDiag / vineRowSpacing);
      const maxAlongIdx = Math.ceil(halfDiag / vineAlongSpacing);
      for (let rz = -maxRowIdx; rz <= maxRowIdx && shrub.length / 6 < maxShrub; rz++) {
        for (let rx = -maxAlongIdx; rx <= maxAlongIdx && shrub.length / 6 < maxShrub; rx++) {
          if (hash2D(rx, rz, 701 + seedOffset) < 0.06) continue;
          const lx = rx * vineAlongSpacing + (hash2D(rx, rz, 709 + seedOffset) - 0.5) * 0.5;
          const lz = rz * vineRowSpacing + (hash2D(rx, rz, 719 + seedOffset) - 0.5) * 0.22;
          const wx = chunkCenterX + lx * cosA - lz * sinA;
          const wz = chunkCenterZ + lx * sinA + lz * cosA;
          if (wx < minX || wx >= minX + sizeM || wz < minZ || wz >= minZ + sizeM) continue;

          const u = (wx - minX) / sizeM;
          const v = (wz - minZ) / sizeM;
          if (sampleCropMask(cropMask, u, v) !== 2) continue;

          const ctrl = sampleControlWithHalo(controlRgba, controlSize, sizeM, u, v);
          if (ctrl.waterMask > WATER_REJECT_THRESHOLD || ctrl.waterHaloMax > WATER_REJECT_THRESHOLD) continue;
          if (ctrl.roadMask > ROAD_REJECT_THRESHOLD) continue;
          if (ctrl.osmPaved > OSM_PAVED_REJECT_THRESHOLD || ctrl.osmUnpaved > OSM_UNPAVED_REJECT_THRESHOLD) continue;

          const splat = sampleSplatAndFarmGrad(splatRgba, u, v);
          if (splat.urban > URBAN_REJECT_THRESHOLD) continue;

          const { y, cosSlope } = sampleHeightAndSlopeCos(padHeights, segments, sizeM, u, v);
          if (!Number.isFinite(y) || cosSlope < COS_MAX_SLOPE) continue;

          const vineScale = 0.96 + hash2D(rx, rz, 727 + seedOffset) * 0.34; // ~1.1-1.5m on ~1.1m base shrub
          const tint = 0.18 + hash2D(rx, rz, 733 + seedOffset) * 0.32;
          pushInstance(shrub, maxShrub, wx, y - 0.08, wz, vineScale, chunkOrientAngle, tint);
        }
      }
    }
  }

  return {
    broadleaf: new Float32Array(broadleaf),
    conifer: new Float32Array(conifer),
    shrub: new Float32Array(shrub),
    rock: new Float32Array(rock),
    farmProp: new Float32Array(farmProp),
  };
}
