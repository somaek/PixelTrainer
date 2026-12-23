/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Pure, deterministic terrain chunk builder shared by `terrainWorker.ts` and unit tests.
 * Handles:
 *  - Terrarium RGB elevation decoding
 *  - IEEE-754 float16 heightmap encoding/decoding
 *  - Splat RGBA weight normalization (R+G+B+A === 255)
 *  - Analytic roadbed distance mask (`controlRgba.R`: 255 on roadbed tapering to 0 at +12m)
 *  - Padded `(segments + 3) x (segments + 3)` heightfield sampling, water depression, and road carving
 *  - Analytic central-difference normals + 4 downward `-25m` perimeter skirts
 *  - OpenMapTiles landcover/landuse/transportation classification & building height resolution
 */

import { scatterChunkFoliage } from './foliageScatterBuilder.ts';
import { buildChunkTownMesh } from './TownBuilder.ts';
import {
  CHUNK_SKIRT_DEPTH_METERS,
  CONTROL_TEXTURE_SIZE,
  DEFAULT_CHUNK_SEGMENTS_BY_LOD,
  getControlTextureSizeForLod,
  HEIGHTMAP_F16_SIZE,
  ROAD_SHOULDER_TAPER_METERS,
  SPLAT_TEXTURE_SIZE,
  type BuildingFootprint,
  type ChunkBuildStats,
  type ChunkPayload,
  type ChunkRequest,
  type RoadSegment2D,
} from './terrainTypes.ts';

const FLOAT32_SCRATCH = new Float32Array(1);
const UINT32_SCRATCH = new Uint32Array(FLOAT32_SCRATCH.buffer);

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function smoothstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * C2-continuous quintic smootherstep (`6t^5 - 15t^4 + 10t^3`) so roadside
 * carving transitions produce zero lighting/normal creases parallel to the road.
 */
export function smootherstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

export const CORRIDOR_DATUM_OUTLIER_CLAMP_M = 35.0;
export const CORRIDOR_DATUM_SMOOTH_WINDOW_M = 1200.0;
export const CORRIDOR_DATUM_BLEND_INNER_M = 150.0;
export const CORRIDOR_DATUM_BLEND_OUTER_M = 700.0;

export interface CorridorDatumSample {
  distM: number;
  rawResidualM: number;
}

export interface CorridorDatumPoint {
  distM: number;
  rawResidualM: number;
  clampedResidualM: number;
  smoothedOffsetM: number;
}

export interface CorridorDatumProfile {
  globalMedianOffset: number;
  rawMaxAbsM: number;
  rawMedianAbsM: number;
  smoothedMaxAbsM: number;
  smoothedMedianAbsM: number;
  points: CorridorDatumPoint[];
}

export function computeMedianValue(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Computes a slowly varying corridor datum offset along route arc length:
 *  - Computes global median of `rawResidual[i] = roadY[i] - rawDemY[i]`
 *  - Clamps bridge/tunnel outliers (`|residual - globalMedian| > 35m`) toward `globalMedian`
 *  - Applies a wide 1,200m Gaussian window along route arc length `distM`
 */
export function computeSmoothedCorridorDatumProfile(
  samples: readonly CorridorDatumSample[],
  maxAbsGlobalOffsetM = 500
): CorridorDatumProfile {
  const valid = samples.filter(
    (s) => Number.isFinite(s.distM) && Number.isFinite(s.rawResidualM)
  );
  if (valid.length === 0) {
    return {
      globalMedianOffset: 0,
      rawMaxAbsM: 0,
      rawMedianAbsM: 0,
      smoothedMaxAbsM: 0,
      smoothedMedianAbsM: 0,
      points: [],
    };
  }

  const rawResiduals = valid.map((s) => s.rawResidualM);
  const rawMedian = computeMedianValue(rawResiduals);
  const globalMedianOffset =
    Number.isFinite(rawMedian) && Math.abs(rawMedian) < maxAbsGlobalOffsetM ? rawMedian : 0;

  const clamped = valid.map((s) => ({
    distM: s.distM,
    rawResidualM: s.rawResidualM,
    clampedResidualM: clamp(
      s.rawResidualM,
      globalMedianOffset - CORRIDOR_DATUM_OUTLIER_CLAMP_M,
      globalMedianOffset + CORRIDOR_DATUM_OUTER_LIMIT(globalMedianOffset)
    ),
  }));

  function CORRIDOR_DATUM_OUTER_LIMIT(_base: number): number {
    return CORRIDOR_DATUM_OUTLIER_CLAMP_M;
  }

  // Adaptive safety floor for step size on ultra-long routes (>60km) while keeping 1,200m Gaussian window on climbs
  let stepSum = 0;
  for (let i = 1; i < clamped.length; i++) {
    stepSum += Math.abs(clamped[i].distM - clamped[i - 1].distM);
  }
  const avgStepM = clamped.length > 1 ? stepSum / (clamped.length - 1) : 250;
  const halfWindowM = Math.max(CORRIDOR_DATUM_SMOOTH_WINDOW_M * 0.5, avgStepM * 2.1);
  const sigmaM = halfWindowM * 0.6;
  const invTwoSigmaSq = 1 / (2 * sigmaM * sigmaM);

  const points: CorridorDatumPoint[] = clamped.map((item, i) => {
    let weightedSum = 0;
    let weightTotal = 0;
    for (let j = 0; j < clamped.length; j++) {
      const ds = Math.abs(clamped[j].distM - item.distM);
      if (ds > halfWindowM && j !== i) continue;
      const w = Math.exp(-(ds * ds) * invTwoSigmaSq);
      weightedSum += clamped[j].clampedResidualM * w;
      weightTotal += w;
    }
    const smoothedOffsetM =
      weightTotal > 1e-8 ? weightedSum / weightTotal : item.clampedResidualM;
    return {
      distM: item.distM,
      rawResidualM: item.rawResidualM,
      clampedResidualM: item.clampedResidualM,
      smoothedOffsetM,
    };
  });

  const rawAbs = valid.map((s) => Math.abs(s.rawResidualM));
  const smoothedAbs = points.map((p) => Math.abs(p.smoothedOffsetM));

  return {
    globalMedianOffset,
    rawMaxAbsM: rawAbs.length > 0 ? Math.max(...rawAbs) : 0,
    rawMedianAbsM: computeMedianValue(rawAbs),
    smoothedMaxAbsM: smoothedAbs.length > 0 ? Math.max(...smoothedAbs) : 0,
    smoothedMedianAbsM: computeMedianValue(smoothedAbs),
    points,
  };
}

/**
 * Evaluates linearly interpolated smoothed datum offset at route arc distance `distM`.
 */
export function sampleCorridorDatumAtDistance(
  profile: CorridorDatumProfile,
  distM: number
): number {
  const pts = profile.points;
  if (pts.length === 0) return profile.globalMedianOffset;
  if (distM <= pts[0].distM) return pts[0].smoothedOffsetM;
  const last = pts[pts.length - 1];
  if (distM >= last.distM) return last.smoothedOffsetM;

  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].distM <= distM) lo = mid;
    else hi = mid;
  }
  const span = pts[hi].distM - pts[lo].distM;
  const t = span > 1e-6 ? clamp((distM - pts[lo].distM) / span, 0, 1) : 0;
  return pts[lo].smoothedOffsetM + (pts[hi].smoothedOffsetM - pts[lo].smoothedOffsetM) * t;
}

/**
 * Continuous function of world `(wx, wz)` blending nearest road segment's `localDatumOffset`
 * into `globalMedianOffset` over `150m..700m` from the road so adjacent LOD chunks match cleanly.
 */
export function computeCorridorDatumOffsetAtXZ(
  wx: number,
  wz: number,
  roadSegments: readonly RoadSegment2D[],
  globalMedianOffset: number
): number {
  if (roadSegments.length === 0) return globalMedianOffset;

  const maxRadiusSq = CORRIDOR_DATUM_BLEND_OUTER_M * CORRIDOR_DATUM_BLEND_OUTER_M;
  let bestDistSq = Infinity;
  let bestOffset = globalMedianOffset;
  let hasLocal = false;

  for (let i = 0; i < roadSegments.length; i++) {
    const seg = roadSegments[i];
    if (seg.localDatumOffset === undefined || !Number.isFinite(seg.localDatumOffset)) {
      continue;
    }
    const minX = (seg.x0 < seg.x1 ? seg.x0 : seg.x1) - CORRIDOR_DATUM_BLEND_OUTER_M;
    const maxX = (seg.x0 > seg.x1 ? seg.x0 : seg.x1) + CORRIDOR_DATUM_BLEND_OUTER_M;
    const minZ = (seg.z0 < seg.z1 ? seg.z0 : seg.z1) - CORRIDOR_DATUM_BLEND_OUTER_M;
    const maxZ = (seg.z0 > seg.z1 ? seg.z0 : seg.z1) + CORRIDOR_DATUM_BLEND_OUTER_M;
    if (wx < minX || wx > maxX || wz < minZ || wz > maxZ) continue;

    const dx = seg.x1 - seg.x0;
    const dz = seg.z1 - seg.z0;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 1e-8 ? clamp(((wx - seg.x0) * dx + (wz - seg.z0) * dz) / lenSq, 0, 1) : 0;
    const cx = seg.x0 + dx * t;
    const cz = seg.z0 + dz * t;
    const dSq = (wx - cx) * (wx - cx) + (wz - cz) * (wz - cz);
    if (dSq < bestDistSq && dSq <= maxRadiusSq) {
      bestDistSq = dSq;
      bestOffset = seg.localDatumOffset;
      hasLocal = true;
    }
  }

  if (!hasLocal) return globalMedianOffset;
  const distM = Math.sqrt(bestDistSq);
  const blend = smootherstep(
    (distM - CORRIDOR_DATUM_BLEND_INNER_M) /
      (CORRIDOR_DATUM_BLEND_OUTER_M - CORRIDOR_DATUM_BLEND_INNER_M)
  );
  return bestOffset + (globalMedianOffset - bestOffset) * blend;
}

/**
 * Decodes AWS Terrarium RGB pixels into elevation in meters: `(R * 256 + G + B / 256) - 32768`.
 */
export function decodeTerrariumRgb(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Encodes a JS number (float32) into IEEE-754 binary16 (half-float) stored in a `uint16`.
 */
export function encodeFloat16(value: number): number {
  if (!Number.isFinite(value)) {
    if (Number.isNaN(value)) return 0x7e00;
    return value < 0 ? 0xfc00 : 0x7c00;
  }

  FLOAT32_SCRATCH[0] = value;
  const bits = UINT32_SCRATCH[0];
  const sign = (bits >>> 16) & 0x8000;
  let exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x007fffff;

  if (exp <= 0) {
    if (exp < -10) return sign;
    mant |= 0x00800000;
    const shift = 14 - exp;
    const roundBit = 1 << (shift - 1);
    return sign | ((mant + roundBit) >>> shift);
  }
  if (exp >= 31) {
    return sign | 0x7bff; // clamp to max finite half-float (65504)
  }

  // Round to nearest even
  const rounded = mant + 0x00001000;
  if (rounded & 0x00800000) {
    exp += 1;
    if (exp >= 31) return sign | 0x7bff;
    return sign | (exp << 10);
  }
  return sign | (exp << 10) | (rounded >>> 13);
}

/**
 * Decodes an IEEE-754 binary16 `uint16` back into a JS number (useful for verification & tests).
 */
export function decodeFloat16(half: number): number {
  const sign = (half & 0x8000) !== 0 ? -1 : 1;
  const exp = (half >>> 10) & 0x1f;
  const mant = half & 0x03ff;

  if (exp === 0) {
    return sign * Math.pow(2, -14) * (mant / 1024);
  }
  if (exp === 31) {
    return mant === 0 ? sign * Infinity : NaN;
  }
  return sign * Math.pow(2, exp - 15) * (1 + mant / 1024);
}

export type SplatBiomeChannel = 'grass' | 'forest' | 'farmland' | 'urban' | null;

export type CropKind = 0 | 1 | 2; // 0 = none, 1 = orchard, 2 = vineyard

/**
 * Classifies an OpenMapTiles `landcover` or `landuse` feature class into one of the 4 splat channels.
 */
export function classifyOpenMapTilesSplat(
  layerName: string,
  featureClass: string | number | boolean | undefined
): SplatBiomeChannel {
  if (typeof featureClass !== 'string') return null;
  const cls = featureClass.toLowerCase();

  if (layerName === 'landcover') {
    if (cls === 'wood' || cls === 'forest') return 'forest';
    if (cls === 'farmland' || cls === 'crop') return 'farmland';
    if (cls === 'grass' || cls === 'wetland' || cls === 'sand' || cls === 'rock') return 'grass';
    return null;
  }

  if (layerName === 'landuse') {
    if (
      cls === 'residential' ||
      cls === 'commercial' ||
      cls === 'industrial' ||
      cls === 'retail'
    ) {
      return 'urban';
    }
    if (cls === 'farmland' || cls === 'vineyard' || cls === 'orchard') {
      return 'farmland';
    }
    if (cls === 'forest' || cls === 'wood') {
      return 'forest';
    }
    if (cls === 'grass' || cls === 'meadow' || cls === 'park' || cls === 'village_green') {
      return 'grass';
    }
  }

  return null;
}

/**
 * Detects real orchard (`1`) and vineyard (`2`) polygons from OpenFreeMap/OpenMapTiles
 * `landcover` (`class='farmland'`, `subclass='orchard'|'vineyard'`) and `landuse` (`class='orchard'|'vineyard'`).
 */
export function classifyCropKind(
  layerName: string,
  featureClass: string | number | boolean | undefined,
  featureSubclass?: string | number | boolean | undefined
): CropKind {
  const cls = typeof featureClass === 'string' ? featureClass.toLowerCase() : '';
  const sub = typeof featureSubclass === 'string' ? featureSubclass.toLowerCase() : '';

  if (layerName === 'landcover') {
    if (sub === 'orchard' || (cls === 'farmland' && sub === 'orchard')) return 1;
    if (sub === 'vineyard' || (cls === 'farmland' && sub === 'vineyard')) return 2;
    return 0;
  }

  if (layerName === 'landuse') {
    if (cls === 'orchard' || sub === 'orchard') return 1;
    if (cls === 'vineyard' || sub === 'vineyard') return 2;
  }

  return 0;
}

export interface OsmRoadClassification {
  bucket: 'paved' | 'unpaved';
  widthM: number;
  isBridge: boolean;
}

/** Water-mask cutoff (~0.30 * 255) beyond which non-bridge OSM road markings are suppressed. */
export const OSM_ROAD_WATER_GUARD_BYTE = 76;

const NON_ROAD_TRANSPORT_CLASSES = new Set([
  'rail',
  'transit',
  'ferry',
  'aerialway',
  'pier',
  'steps',
  'bus_guideway',
  'tram',
  'subway',
  'light_rail',
  'monorail',
  'funicular',
  'cable_car',
  'gondola',
  'chair_lift',
  'drag_lift',
  'platter',
  't-bar',
  'j-bar',
  'zip_line',
]);

/**
 * Classifies an OpenFreeMap/OpenMapTiles `transportation` feature into a rasterizable road bucket
 * (`paved` -> `controlRgba.B`, `unpaved` -> `controlRgba.A`), physical width in meters, and bridge flag.
 * Returns `null` for tunnels and non-road classes (`rail`, `transit`, `ferry`, `aerialway`, `pier`, `steps`).
 */
export function classifyOsmTransportationRoad(
  properties: Record<string, string | number | boolean | undefined> | undefined
): OsmRoadClassification | null {
  if (!properties) return null;
  const rawClass = typeof properties.class === 'string' ? properties.class.toLowerCase() : '';
  if (!rawClass || NON_ROAD_TRANSPORT_CLASSES.has(rawClass)) return null;

  const brunnel = typeof properties.brunnel === 'string' ? properties.brunnel.toLowerCase() : '';
  if (brunnel === 'tunnel') return null;
  const isBridge = brunnel === 'bridge';

  const surface = typeof properties.surface === 'string' ? properties.surface.toLowerCase() : '';
  const isExplicitlyUnpaved = surface === 'unpaved';

  if (rawClass === 'track') {
    return { bucket: 'unpaved', widthM: 3.2, isBridge };
  }
  if (rawClass === 'path') {
    return { bucket: 'unpaved', widthM: 2.0, isBridge };
  }
  if (isExplicitlyUnpaved) {
    if (rawClass === 'minor' || rawClass === 'service') {
      return { bucket: 'unpaved', widthM: 4.2, isBridge };
    }
    if (rawClass === 'motorway' || rawClass === 'trunk') {
      return { bucket: 'unpaved', widthM: 10.5, isBridge };
    }
    if (rawClass === 'primary' || rawClass === 'secondary' || rawClass === 'raceway') {
      return { bucket: 'unpaved', widthM: 7.8, isBridge };
    }
    if (rawClass === 'tertiary') {
      return { bucket: 'unpaved', widthM: 6.4, isBridge };
    }
    return null;
  }

  switch (rawClass) {
    case 'motorway':
    case 'trunk':
      return { bucket: 'paved', widthM: 10.5, isBridge };
    case 'primary':
    case 'secondary':
    case 'raceway':
      return { bucket: 'paved', widthM: 7.8, isBridge };
    case 'tertiary':
      return { bucket: 'paved', widthM: 6.4, isBridge };
    case 'minor':
      return { bucket: 'paved', widthM: 5.2, isBridge };
    case 'service':
      return { bucket: 'paved', widthM: 3.6, isBridge };
    default:
      return null;
  }
}

/**
 * Copies pure-RGB road canvas bytes (`R=paved`, `G=unpaved` on opaque black) directly into
 * `controlRgba.B` and `controlRgba.A`, avoiding Canvas alpha premultiplication bugs.
 *
 * - Non-bridge pixels inside `waterMask > 0.30` are skipped so road paint never enters lakes/rivers.
 * - Bridge pixels (optional second buffer) bypass the water guard cleanly.
 * - Clears `A` (unpaved) wherever `B` (paved) is stronger so paved junctions win over dirt tracks.
 */
export function mergeOsmRoadsIntoControlRgba(
  controlRgba: Uint8Array,
  controlSize: number,
  nonBridgeRoadsRgba: Uint8ClampedArray | Uint8Array | null,
  bridgeRoadsRgba?: Uint8ClampedArray | Uint8Array | null
): void {
  const pixelCount = controlSize * controlSize;
  for (let i = 0; i < pixelCount; i++) {
    const o4 = i * 4;
    const waterByte = controlRgba[o4 + 1];
    let paved = 0;
    let unpaved = 0;

    if (nonBridgeRoadsRgba && waterByte <= OSM_ROAD_WATER_GUARD_BYTE) {
      paved = nonBridgeRoadsRgba[o4];
      unpaved = nonBridgeRoadsRgba[o4 + 1];
    }

    if (bridgeRoadsRgba) {
      const bp = bridgeRoadsRgba[o4];
      const bu = bridgeRoadsRgba[o4 + 1];
      if (bp > paved) paved = bp;
      if (bu > unpaved) unpaved = bu;
    }

    // Clear unpaved track channel wherever paved road is stronger so junctions stay crisp
    if (paved > 0 && (paved >= unpaved || paved >= 128)) {
      unpaved = 0;
    }

    controlRgba[o4 + 2] = paved;
    controlRgba[o4 + 3] = unpaved;
  }
}

/**
 * Resolves a building height from OpenMapTiles properties (`render_height` or `height`),
 * defaulting deterministically to `6..9 m` when absent.
 */
export function resolveBuildingHeightMeters(
  properties: Record<string, number | string | boolean> | undefined,
  seedX: number,
  seedZ: number
): number {
  const rawRender = properties?.render_height;
  const rawHeight = properties?.height;
  const candidate =
    typeof rawRender === 'number'
      ? rawRender
      : typeof rawRender === 'string'
        ? Number.parseFloat(rawRender)
        : typeof rawHeight === 'number'
          ? rawHeight
          : typeof rawHeight === 'string'
            ? Number.parseFloat(rawHeight)
            : NaN;

  if (Number.isFinite(candidate) && candidate >= 2.5) {
    return clamp(candidate, 2.5, 220);
  }

  // Deterministic 6..9m fallback hashed from chunk-local centroid
  const hx = Math.round(seedX * 10) | 0;
  const hz = Math.round(seedZ * 10) | 0;
  let h = (Math.imul(hx, 374761393) ^ Math.imul(hz, 668265263)) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177) >>> 0;
  h ^= h >>> 16;
  const unit = (h >>> 0) / 4294967296;
  return 6.0 + unit * 3.0;
}

/**
 * Normalizes 4 raw biome weights into `(R, G, B, A)` bytes guaranteed to sum to `255`.
 */
export function normalizeSplatPixel(
  rawGrass: number,
  rawForest: number,
  rawFarmland: number,
  rawUrban: number,
  out: Uint8Array,
  offset: number
): void {
  const urban = clamp(Math.round(rawUrban), 0, 255);
  const rem = 255 - urban;
  if (rem <= 0) {
    out[offset] = 0;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = 255;
    return;
  }

  const g0 = Math.max(0, rawGrass);
  const g1 = Math.max(0, rawForest);
  const g2 = Math.max(0, rawFarmland);
  const sum = g0 + g1 + g2;

  if (sum <= 1e-6) {
    out[offset] = rem;
    out[offset + 1] = 0;
    out[offset + 2] = 0;
    out[offset + 3] = urban;
    return;
  }

  const inv = rem / sum;
  let r = Math.floor(g0 * inv);
  let g = Math.floor(g1 * inv);
  let b = Math.floor(g2 * inv);
  let deficit = rem - (r + g + b);

  // Distribute integer rounding remainder to the largest fractional weights
  if (deficit > 0) {
    const f0 = g0 * inv - r;
    const f1 = g1 * inv - g;
    const f2 = g2 * inv - b;
    while (deficit > 0) {
      if (f0 >= f1 && f0 >= f2) {
        r++;
        deficit--;
        if (deficit > 0) {
          if (f1 >= f2) {
            g++;
          } else {
            b++;
          }
          deficit--;
        }
      } else if (f1 >= f0 && f1 >= f2) {
        g++;
        deficit--;
        if (deficit > 0) {
          if (f0 >= f2) {
            r++;
          } else {
            b++;
          }
          deficit--;
        }
      } else {
        b++;
        deficit--;
        if (deficit > 0) {
          if (f0 >= f1) {
            r++;
          } else {
            g++;
          }
          deficit--;
        }
      }
    }
  }

  out[offset] = r;
  out[offset + 1] = g;
  out[offset + 2] = b;
  out[offset + 3] = urban;
}

/**
 * Combines Canvas A (`R=grass, G=forest, B=farmland`) and Canvas B (`R=urban, G=water`) RGBA buffers
 * (`SPLAT_TEXTURE_SIZE x SPLAT_TEXTURE_SIZE`) into normalized `splatRgba` (sum=255) and writes the
 * water mask into `controlRgba.G` (bilinearly upsampled when `controlSize > SPLAT_TEXTURE_SIZE`).
 */
export function packSplatAndWaterMasks(
  biomeRgbRgba: Uint8ClampedArray | Uint8Array | null,
  urbanWaterRgba: Uint8ClampedArray | Uint8Array | null,
  splatRgba: Uint8Array,
  controlRgba: Uint8Array,
  controlSize: number = CONTROL_TEXTURE_SIZE
): void {
  const splatCount = SPLAT_TEXTURE_SIZE * SPLAT_TEXTURE_SIZE;
  const ctrlCount = controlSize * controlSize;

  if (!biomeRgbRgba || !urbanWaterRgba) {
    // Graceful fallback: 100% grass, zero water
    for (let i = 0; i < splatCount; i++) {
      const o4 = i * 4;
      splatRgba[o4] = 255;
      splatRgba[o4 + 1] = 0;
      splatRgba[o4 + 2] = 0;
      splatRgba[o4 + 3] = 0;
    }
    for (let i = 0; i < ctrlCount; i++) {
      controlRgba[i * 4 + 1] = 0;
    }
    return;
  }

  for (let i = 0; i < splatCount; i++) {
    const o4 = i * 4;
    const rawGrass = biomeRgbRgba[o4];
    const rawForest = biomeRgbRgba[o4 + 1];
    const rawFarmland = biomeRgbRgba[o4 + 2];
    const rawUrban = urbanWaterRgba[o4];
    normalizeSplatPixel(rawGrass, rawForest, rawFarmland, rawUrban, splatRgba, o4);
  }

  if (controlSize === SPLAT_TEXTURE_SIZE) {
    for (let i = 0; i < ctrlCount; i++) {
      controlRgba[i * 4 + 1] = urbanWaterRgba[i * 4 + 1];
    }
    return;
  }

  // Bilinear upsample of 256x256 water mask into higher-res controlRgba (e.g. 512x512 on LOD 0)
  const srcRes = SPLAT_TEXTURE_SIZE;
  const srcMax = srcRes - 1;
  const invDstMax = controlSize > 1 ? 1 / (controlSize - 1) : 0;
  for (let z = 0; z < controlSize; z++) {
    const fz = z * invDstMax * srcMax;
    const z0 = Math.floor(fz);
    const z1 = Math.min(srcMax, z0 + 1);
    const tz = fz - z0;
    const rowOut = z * controlSize;
    for (let x = 0; x < controlSize; x++) {
      const fx = x * invDstMax * srcMax;
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcMax, x0 + 1);
      const tx = fx - x0;

      const g00 = urbanWaterRgba[(z0 * srcRes + x0) * 4 + 1];
      const g10 = urbanWaterRgba[(z0 * srcRes + x1) * 4 + 1];
      const g01 = urbanWaterRgba[(z1 * srcRes + x0) * 4 + 1];
      const g11 = urbanWaterRgba[(z1 * srcRes + x1) * 4 + 1];

      const top = g00 + (g10 - g00) * tx;
      const bot = g01 + (g11 - g01) * tx;
      controlRgba[(rowOut + x) * 4 + 1] = Math.round(top + (bot - top) * tz);
    }
  }
}

export const URBAN_BUILDING_APRON_M = 5.5;
export const URBAN_GARDEN_GRASS_BYTE = 194; // ~0.76 grass
export const URBAN_GARDEN_URBAN_BYTE = 61;  // ~0.24 urban (allows garden grass & town trees/hedges)

/**
 * Breaks up solid OpenMapTiles `landuse=residential` concrete oceans into realistic European
 * village lots: keeps urban pavement high near roads (`roadMask >= 0.68`, `osmPaved >= 0.25`)
 * and within a ~5.5 m apron around actual building footprints, while smoothly converting open
 * interior lot gaps between houses into green garden lawns (`grass ~ 0.76, urban ~ 0.24`).
 */
export function applyUrbanGardenLotMosaic(
  splatRgba: Uint8Array,
  controlRgba: Uint8Array,
  controlSize: number,
  sizeM: number,
  buildings: readonly BuildingFootprint[] | undefined
): boolean {
  if (!buildings || buildings.length === 0 || sizeM <= 0) return false;

  const res = SPLAT_TEXTURE_SIZE;
  const total = res * res;

  // Quick exit if chunk has no meaningful urban pixels
  let hasUrban = false;
  for (let i = 0; i < total; i++) {
    if (splatRgba[i * 4 + 3] > 115) {
      hasUrban = true;
      break;
    }
  }
  if (!hasUrban) return false;

  // 1. Mark paved apron cells around buildings (~5.5 m) and streets (GPX road + OSM paved network)
  const rawApron = new Uint8Array(total);
  const invSize = res / sizeM;
  const apronPxPad = Math.max(1, Math.ceil(URBAN_BUILDING_APRON_M * invSize));

  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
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

    const px0 = clamp(Math.floor(minX * invSize) - apronPxPad, 0, res - 1);
    const px1 = clamp(Math.ceil(maxX * invSize) + apronPxPad, 0, res - 1);
    const pz0 = clamp(Math.floor(minZ * invSize) - apronPxPad, 0, res - 1);
    const pz1 = clamp(Math.ceil(maxZ * invSize) + apronPxPad, 0, res - 1);

    for (let pz = pz0; pz <= pz1; pz++) {
      const rowOff = pz * res;
      for (let px = px0; px <= px1; px++) {
        rawApron[rowOff + px] = 255;
      }
    }
  }

  // Keep sidewalks, curbs, and village street aprons paved
  const ctrlScale = controlSize / res;
  const osmStreetHaloPx = Math.max(1, Math.min(3, Math.round(3.8 * invSize)));
  for (let pz = 0; pz < res; pz++) {
    const cz = Math.min(controlSize - 1, Math.floor((pz + 0.5) * ctrlScale));
    const rowOff = pz * res;
    for (let px = 0; px < res; px++) {
      const cx = Math.min(controlSize - 1, Math.floor((px + 0.5) * ctrlScale));
      const cOff = (cz * controlSize + cx) * 4;
      const roadByte = controlRgba[cOff];
      const osmPavedByte = controlRgba[cOff + 2];
      // roadMask >= 0.68 (~4.5m outside GPX road edge) or OSM paved street
      if (roadByte >= 173 || osmPavedByte >= 64) {
        rawApron[rowOff + px] = 255;
        if (osmPavedByte >= 96) {
          const z0 = Math.max(0, pz - osmStreetHaloPx);
          const z1 = Math.min(res - 1, pz + osmStreetHaloPx);
          const x0 = Math.max(0, px - osmStreetHaloPx);
          const x1 = Math.min(res - 1, px + osmStreetHaloPx);
          for (let hz = z0; hz <= z1; hz++) {
            const hRow = hz * res;
            for (let hx = x0; hx <= x1; hx++) {
              rawApron[hRow + hx] = 255;
            }
          }
        }
      }
    }
  }

  // 2. Soft 3x3 feather pass so paved courtyards transition organically into green garden lawns
  const smoothApron = new Uint8Array(total);
  for (let pz = 0; pz < res; pz++) {
    const zPrev = pz > 0 ? pz - 1 : 0;
    const zNext = pz < res - 1 ? pz + 1 : res - 1;
    for (let px = 0; px < res; px++) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < res - 1 ? px + 1 : res - 1;
      const center = rawApron[pz * res + px];
      const sum =
        center * 2 +
        rawApron[zPrev * res + px] +
        rawApron[zNext * res + px] +
        rawApron[pz * res + xPrev] +
        rawApron[pz * res + xNext] +
        rawApron[zPrev * res + xPrev] +
        rawApron[zPrev * res + xNext] +
        rawApron[zNext * res + xPrev] +
        rawApron[zNext * res + xNext];
      smoothApron[pz * res + px] = Math.round(sum / 10);
    }
  }

  // 3. Convert non-apron residential urban pixels into lush green yard splat weights
  let modified = false;
  for (let i = 0; i < total; i++) {
    const o4 = i * 4;
    const curA = splatRgba[o4 + 3];
    if (curA <= 115) continue;

    const apronW = smoothApron[i] / 255; // 1 = paved near road/building, 0 = open green garden lot
    if (apronW >= 0.96) continue;

    const targetUrban = Math.round(
      URBAN_GARDEN_URBAN_BYTE + (curA - URBAN_GARDEN_URBAN_BYTE) * apronW
    );
    if (targetUrban >= curA) continue;

    const freed = curA - targetUrban;
    const curR = splatRgba[o4];
    const curG = splatRgba[o4 + 1];
    const curB = splatRgba[o4 + 2];
    const nextR = Math.min(255 - targetUrban - curG - curB, curR + freed);
    const rem = 255 - (nextR + curG + curB + targetUrban);
    splatRgba[o4] = clamp(nextR + rem, 0, 255);
    splatRgba[o4 + 3] = targetUrban;
    modified = true;
  }

  return modified;
}

/**
 * Computes closest distance, interpolated `roadY`, side sign, segment parameter `t`, and closest point.
 */
function pointToSegmentDistAndY(
  px: number,
  pz: number,
  seg: RoadSegment2D
): {
  dist: number;
  roadY: number;
  sideDot: number;
  absGrade: number;
  t: number;
  cx: number;
  cz: number;
  unitDx: number;
  unitDz: number;
} {
  const dx = seg.x1 - seg.x0;
  const dz = seg.z1 - seg.z0;
  const lenSq = dx * dx + dz * dz;
  const len = lenSq > 1e-8 ? Math.sqrt(lenSq) : 0;
  let t = 0;
  if (lenSq > 1e-8) {
    t = clamp(((px - seg.x0) * dx + (pz - seg.z0) * dz) / lenSq, 0, 1);
  }
  const cx = seg.x0 + dx * t;
  const cz = seg.z0 + dz * t;
  // Horizontal right vector matching CourseSpline3D is normalize(-dz, dx)
  const sideDot = (px - cx) * -dz + (pz - cz) * dx;
  const absGrade = len > 1e-3 ? Math.abs(seg.y1 - seg.y0) / len : 0;
  return {
    dist: Math.hypot(px - cx, pz - cz),
    roadY: seg.y0 + (seg.y1 - seg.y0) * t,
    sideDot,
    absGrade,
    t,
    cx,
    cz,
    unitDx: len > 1e-5 ? dx / len : 0,
    unitDz: len > 1e-5 ? dz / len : 1,
  };
}

/**
 * Rasterizes roadbed distance mask into `controlRgba.R` (`controlSize * controlSize * 4`):
 * `255` on the roadbed (`dist <= halfWidth`) smoothly tapering to `0` at `halfWidth + 12 m`.
 * Skips bridge/tunnel segments so terrain beneath bridges stays unmasked.
 */
export function rasterizeRoadDistanceMask(
  controlRgba: Uint8Array,
  minX: number,
  minZ: number,
  sizeM: number,
  roadSegments: readonly RoadSegment2D[],
  controlSize: number = CONTROL_TEXTURE_SIZE
): void {
  const res = controlSize;
  // Clear R channel first
  for (let i = 0; i < res * res; i++) {
    controlRgba[i * 4] = 0;
  }

  if (roadSegments.length === 0 || sizeM <= 0) return;

  const invSize = 1 / sizeM;
  const pixelStepM = sizeM / res;

  for (let s = 0; s < roadSegments.length; s++) {
    const seg = roadSegments[s];
    if (seg.isBridgeOrTunnel) continue;

    const halfW = Math.max(0.5, seg.halfWidth);
    const maxR = halfW + ROAD_SHOULDER_TAPER_METERS;

    const segMinX = Math.min(seg.x0, seg.x1) - maxR;
    const segMaxX = Math.max(seg.x0, seg.x1) + maxR;
    const segMinZ = Math.min(seg.z0, seg.z1) - maxR;
    const segMaxZ = Math.max(seg.z0, seg.z1) + maxR;

    if (
      segMaxX < minX ||
      segMinX > minX + sizeM ||
      segMaxZ < minZ ||
      segMinZ > minZ + sizeM
    ) {
      continue;
    }

    const px0 = clamp(Math.floor((segMinX - minX) * invSize * res), 0, res - 1);
    const px1 = clamp(Math.ceil((segMaxX - minX) * invSize * res), 0, res - 1);
    const pz0 = clamp(Math.floor((segMinZ - minZ) * invSize * res), 0, res - 1);
    const pz1 = clamp(Math.ceil((segMaxZ - minZ) * invSize * res), 0, res - 1);

    const dx = seg.x1 - seg.x0;
    const dz = seg.z1 - seg.z0;
    const lenSq = dx * dx + dz * dz;
    const invLenSq = lenSq > 1e-8 ? 1 / lenSq : 0;

    for (let pz = pz0; pz <= pz1; pz++) {
      const wz = minZ + (pz + 0.5) * pixelStepM;
      const rowOffset = pz * res;
      for (let px = px0; px <= px1; px++) {
        const wx = minX + (px + 0.5) * pixelStepM;
        const t =
          invLenSq > 0 ? clamp(((wx - seg.x0) * dx + (wz - seg.z0) * dz) * invLenSq, 0, 1) : 0;
        const cx = seg.x0 + dx * t;
        const cz = seg.z0 + dz * t;
        const dist = Math.hypot(wx - cx, wz - cz);
        if (dist >= maxR) continue;

        let weight = 255;
        if (dist > halfW) {
          const shoulderT = (dist - halfW) / ROAD_SHOULDER_TAPER_METERS;
          weight = Math.round((1 - smoothstep(shoulderT)) * 255);
        }
        const idx = (rowOffset + px) * 4;
        if (weight > controlRgba[idx]) {
          controlRgba[idx] = weight;
        }
      }
    }
  }
}

export interface ChunkElevationSampler {
  /** Returns local Y elevation (already relative to `baseElevationM`), or `null` if unavailable. */
  sampleLocalY(worldX: number, worldZ: number): number | null;
}

export interface BuildTerrainChunkMeshParams {
  request: ChunkRequest;
  elevationSampler: ChunkElevationSampler;
  splatRgba: Uint8Array;
  controlSize?: number;
  controlRgba: Uint8Array;
  /** Optional worker-side `256*256` crop mask (`0=none`, `1=orchard`, `2=vineyard`). Zero extra GPU textures. */
  cropMask?: Uint8Array;
  buildings?: BuildingFootprint[];
  stats: ChunkBuildStats;
}

/**
 * Samples `controlRgba.G` (water mask) at normalized chunk UV `(u, v)` using bilinear interpolation.
 */
function sampleWaterMaskAtUv(
  controlRgba: Uint8Array,
  controlSize: number,
  u: number,
  v: number
): number {
  const res = controlSize;
  const fx = clamp(u, 0, 1) * (res - 1);
  const fz = clamp(v, 0, 1) * (res - 1);
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(res - 1, x0 + 1);
  const z1 = Math.min(res - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;

  const g00 = controlRgba[(z0 * res + x0) * 4 + 1];
  const g10 = controlRgba[(z0 * res + x1) * 4 + 1];
  const g01 = controlRgba[(z1 * res + x0) * 4 + 1];
  const g11 = controlRgba[(z1 * res + x1) * 4 + 1];

  const top = g00 + (g10 - g00) * tx;
  const bot = g01 + (g11 - g01) * tx;
  return top + (bot - top) * tz;
}

/**
 * Builds the complete carved, water-depressed, skirted terrain mesh + `heightMapF16` + analytic normals
 * from a padded `(segments + 3) x (segments + 3)` elevation grid.
 */
/**
 * Classifies dark conifer / redwood / fir / spruce canopy pixels from ESRI World Imagery
 * RGB (`0..1`). Returns canopy confidence in `[0, 1]`.
 *
 * Rejects bright open pastures (`luma > 0.36`), dry tan dirt (`r > g * 1.08`), and
 * deep shadows without green dominance (`g < r * 0.93` or `g < b * 0.95`).
 */
export function classifyDarkConiferCanopy(r: number, g: number, b: number): number {
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const rToG = r / Math.max(g, 0.001);
  if (luma >= 0.32 || luma > 0.36 || rToG >= 1.08 || g < r * 0.93 || g < b * 0.95) {
    return 0;
  }
  // Peak confidence inside the dense conifer band [0.06..0.24]
  let lumaConf: number;
  if (luma >= 0.06 && luma <= 0.24) {
    lumaConf = 1.0;
  } else if (luma < 0.06) {
    lumaConf = Math.max(0.25, luma / 0.06);
  } else {
    lumaConf = Math.max(0, (0.32 - luma) / 0.08);
  }
  // Slight bonus when green clearly leads red/blue over neutral grey charcoal
  const oliveBias = Math.max(0, Math.min(1, 0.55 + (g - r) * 3.0 + (g - b) * 2.0));
  return Math.max(0, Math.min(1, lumaConf * oliveBias));
}

/**
 * Promotes satellite dark-conifer canopy confidence into `splatRgba.G` (forest floor)
 * for eligible pixels outside water, roadbed, urban, and farmland masks, pulling
 * weight from `R` (grass) and re-normalizing channels to sum to exactly `255`.
 * Returns the delta (`0..255`) shifted from `R` into `G`.
 */
export function promoteForestWeightInSplat(
  splatRgba: Uint8Array,
  controlRgba: Uint8Array,
  pixelIdx: number,
  satCanopy01: number,
  aridity01: number,
  controlSize: number = CONTROL_TEXTURE_SIZE
): number {
  if (!(satCanopy01 > 0.001)) return 0;

  let cOff = pixelIdx * 4;
  if (controlSize !== SPLAT_TEXTURE_SIZE) {
    const px = pixelIdx % SPLAT_TEXTURE_SIZE;
    const pz = (pixelIdx - px) / SPLAT_TEXTURE_SIZE;
    const cx = Math.min(controlSize - 1, Math.floor((px * controlSize) / SPLAT_TEXTURE_SIZE));
    const cz = Math.min(controlSize - 1, Math.floor((pz * controlSize) / SPLAT_TEXTURE_SIZE));
    cOff = (cz * controlSize + cx) * 4;
  }
  const roadMask = controlRgba[cOff] / 255;
  const waterMask = controlRgba[cOff + 1] / 255;
  const osmPaved = controlRgba[cOff + 2] / 255;
  if (waterMask > 0.02 || roadMask > 0.85 || osmPaved > 0.12) return 0;

  const sOff = pixelIdx * 4;
  const curR = splatRgba[sOff];
  const curG = splatRgba[sOff + 1];
  const curB = splatRgba[sOff + 2];
  const curA = splatRgba[sOff + 3];
  const sum = curR + curG + curB + curA;
  const invSum = sum > 0 ? 1 / sum : 1 / 255;

  const osmWood = curG * invSum;
  const farmland = curB * invSum;
  const urban = curA * invSum;
  if (urban > 0.50 || farmland > 0.55) return 0;

  const aridity = Math.max(0, Math.min(1, Number.isFinite(aridity01) ? aridity01 : 0.25));
  const forestWeight = Math.max(osmWood, satCanopy01 * (1.0 - aridity * 0.75));
  if (forestWeight <= osmWood + 0.002) return 0;

  const maxForestBytes = Math.max(0, 255 - curB - curA);
  const nextG = Math.min(maxForestBytes, Math.round(forestWeight * 255));
  if (nextG <= curG) return 0;

  const shifted = nextG - curG;
  const nextR = Math.max(0, 255 - nextG - curB - curA);
  splatRgba[sOff] = nextR;
  splatRgba[sOff + 1] = nextG;
  splatRgba[sOff + 2] = curB;
  splatRgba[sOff + 3] = curA;
  return shifted;
}

export function buildTerrainChunkPayload(params: BuildTerrainChunkMeshParams): ChunkPayload {
  const { request, elevationSampler, splatRgba, controlRgba, stats } = params;
  const controlSize = params.controlSize ?? getControlTextureSizeForLod(request.lod);
  const segments = Math.max(
    4,
    Math.floor(request.segments ?? DEFAULT_CHUNK_SEGMENTS_BY_LOD[request.lod])
  );
  const sizeM = request.sizeM;
  const cellM = sizeM / segments;
  const padDim = segments + 3; // indices 0 .. segments+2, where interior is 1 .. segments+1
  const padHeights = new Float32Array(padDim * padDim);
  const waterMasks = new Float32Array(padDim * padDim);

  // Filter non-bridge/tunnel road segments that can possibly affect this padded chunk (>= 64m margin)
  const carveSegments: RoadSegment2D[] = [];
  const shelfMargin = cellM * 1.15;
  const blendDistanceM = 24.0;
  const FILL_SHELF_MARGIN_M = 1.4;
  const FILL_MAX_GAP_M = 32.0;
  const FILL_MAX_WIDTH_M = 48.0;
  const FILL_MIN_WIDTH_M = 12.0;
  const ROADBED_CLEARANCE_M = 0.10;
  const MAX_CONCAVE_SAG_EXTRA_M = 0.06;
  const maxEffectReachM = Math.max(shelfMargin + blendDistanceM, FILL_SHELF_MARGIN_M + FILL_MAX_WIDTH_M);
  const padMargin = Math.max(64.0, cellM + maxEffectReachM);
  const padMinX = request.minX - padMargin;
  const padMaxX = request.minX + sizeM + padMargin;
  const padMinZ = request.minZ - padMargin;
  const padMaxZ = request.minZ + sizeM + padMargin;
  for (let i = 0; i < request.roadSegments.length; i++) {
    const seg = request.roadSegments[i];
    if (seg.isBridgeOrTunnel) continue;
    const maxR = Math.max(0.5, seg.halfWidth) + maxEffectReachM;
    if (
      Math.max(seg.x0, seg.x1) + maxR < padMinX ||
      Math.min(seg.x0, seg.x1) - maxR > padMaxX ||
      Math.max(seg.z0, seg.z1) + maxR < padMinZ ||
      Math.min(seg.z0, seg.z1) - maxR > padMaxZ
    ) {
      continue;
    }
    carveSegments.push(seg);
  }

  const fallbackLocalY =
    typeof request.fallbackLocalY === 'number' && Number.isFinite(request.fallbackLocalY)
      ? request.fallbackLocalY
      : 0;

  // Step 1: Sample padded DEM elevation + water mask
  const waterSamplesY: number[] = [];
  let anyDemFallback = false;

  for (let gz = 0; gz < padDim; gz++) {
    const wz = request.minZ + (gz - 1) * cellM;
    const v = (gz - 1) / segments;
    for (let gx = 0; gx < padDim; gx++) {
      const wx = request.minX + (gx - 1) * cellM;
      const u = (gx - 1) / segments;
      const idx = gz * padDim + gx;

      let y = elevationSampler.sampleLocalY(wx, wz);
      if (y === null || !Number.isFinite(y)) {
        anyDemFallback = true;
        // Fall back smoothly to nearest road segment elevation if present, else chunk fallbackLocalY
        if (carveSegments.length > 0) {
          let bestDist = Infinity;
          let bestY = fallbackLocalY;
          for (let s = 0; s < carveSegments.length; s++) {
            const r = pointToSegmentDistAndY(wx, wz, carveSegments[s]);
            if (r.dist < bestDist) {
              bestDist = r.dist;
              bestY = r.roadY;
            }
          }
          y = bestY;
        } else {
          y = fallbackLocalY;
        }
      }

      padHeights[idx] = y;
      const wMask = sampleWaterMaskAtUv(controlRgba, controlSize, u, v);
      waterMasks[idx] = wMask;
      if (wMask > 12 && gx >= 1 && gx <= segments + 1 && gz >= 1 && gz <= segments + 1) {
        waterSamplesY.push(y);
      }
    }
  }

  if (anyDemFallback) {
    stats.usedFallbackDem = true;
  }

  // Step 2: Determine local waterLevelY and smoothly depress water vertices by 1.2m below waterLevelY
  let waterLevelY: number | null = null;
  if (waterSamplesY.length > 0) {
    waterSamplesY.sort((a, b) => a - b);
    // Use 25th percentile so shoreline banks don't bias the water surface upward
    const p25Idx = Math.floor((waterSamplesY.length - 1) * 0.25);
    waterLevelY = waterSamplesY[p25Idx];

    for (let i = 0; i < padHeights.length; i++) {
      const wMask = waterMasks[i];
      if (wMask > 12) {
        const t = smoothstep((wMask - 12) / (255 - 12));
        const rawY = padHeights[i];
        const targetBedY = waterLevelY - 1.2;
        const blendedY = rawY + (targetBedY - rawY) * t;
        padHeights[i] = Math.min(rawY, blendedY);
      }
    }
  }

  // Step 3: Natural angle-of-repose filler embankments FIRST, then strict one-way ceiling clamp LAST.
  //  - Pass 1 (Single nearest non-bridge/non-tunnel segment): when roadY > calibratedDemY,
  //    raise under roadbed (d <= halfWidth + 1.4m) cleanly to roadY - 0.10m and taper across
  //    fillWidth = clamp(gap * 2.1 + 10.0, 12.0, 48.0) with quintic smootherstep (C2 blended
  //    across non-adjacent Voronoi switchback bisectors).
  //  - Pass 2 (ALL nearby segments): strict one-way ceiling clamp (height <= segRoadY - 0.10m)
  //    plus uphill carving blend so upper switchbacks can never bury lower switchbacks and climbs
  //    stay free of terrain pokethrough.
  const BISECTOR_BLEND_DIST_M = 12.0;
  if (carveSegments.length > 0) {
    // Precompute per-segment concave sag allowance & bounding boxes
    const segSagExtra = new Float32Array(carveSegments.length);
    const segGrades = new Float32Array(carveSegments.length);
    const segLens = new Float32Array(carveSegments.length);
    const segUnitDx = new Float32Array(carveSegments.length);
    const segUnitDz = new Float32Array(carveSegments.length);
    const segHalfW = new Float32Array(carveSegments.length);
    const segMinX = new Float32Array(carveSegments.length);
    const segMaxX = new Float32Array(carveSegments.length);
    const segMinZ = new Float32Array(carveSegments.length);
    const segMaxZ = new Float32Array(carveSegments.length);

    for (let s = 0; s < carveSegments.length; s++) {
      const seg = carveSegments[s];
      const dx = seg.x1 - seg.x0;
      const dz = seg.z1 - seg.z0;
      const len = Math.hypot(dx, dz);
      segLens[s] = len;
      segGrades[s] = len > 1e-3 ? (seg.y1 - seg.y0) / len : 0;
      segUnitDx[s] = len > 1e-5 ? dx / len : 0;
      segUnitDz[s] = len > 1e-5 ? dz / len : 1;
      const halfW = Math.max(0.5, seg.halfWidth);
      segHalfW[s] = halfW;
      const reach = halfW + maxEffectReachM;
      segMinX[s] = Math.min(seg.x0, seg.x1) - reach;
      segMaxX[s] = Math.max(seg.x0, seg.x1) + reach;
      segMinZ[s] = Math.min(seg.z0, seg.z1) - reach;
      segMaxZ[s] = Math.max(seg.z0, seg.z1) + reach;
    }
    for (let s = 0; s < carveSegments.length; s++) {
      let sag = 0;
      const cur = carveSegments[s];
      if (s > 0) {
        const prev = carveSegments[s - 1];
        if (Math.hypot(prev.x1 - cur.x0, prev.z1 - cur.z0) < 1.5) {
          const dGrade = segGrades[s] - segGrades[s - 1];
          const avgLen = 0.5 * (segLens[s - 1] + segLens[s]);
          if (dGrade > 0 && avgLen > 1e-3) {
            const est = 0.125 * (dGrade / avgLen) * cellM * cellM;
            if (est > sag) sag = est;
          }
        }
      }
      if (s + 1 < carveSegments.length) {
        const next = carveSegments[s + 1];
        if (Math.hypot(cur.x1 - next.x0, cur.z1 - next.z0) < 1.5) {
          const dGrade = segGrades[s + 1] - segGrades[s];
          const avgLen = 0.5 * (segLens[s] + segLens[s + 1]);
          if (dGrade > 0 && avgLen > 1e-3) {
            const est = 0.125 * (dGrade / avgLen) * cellM * cellM;
            if (est > sag) sag = est;
          }
        }
      }
      segSagExtra[s] = Math.min(MAX_CONCAVE_SAG_EXTRA_M, sag);
    }

    const evalFillTargetY = (
      baseDemY: number,
      halfW: number,
      dist: number,
      roadY: number
    ): number => {
      if (roadY <= baseDemY) return baseDemY;
      const gap = Math.min(FILL_MAX_GAP_M, roadY - baseDemY);
      const fillTopY = roadY - ROADBED_CLEARANCE_M;
      const fillShelfR = halfW + FILL_SHELF_MARGIN_M;
      if (dist <= fillShelfR) {
        return Math.max(baseDemY, fillTopY);
      }
      const fillWidth = clamp(gap * 2.1 + 10.0, FILL_MIN_WIDTH_M, FILL_MAX_WIDTH_M);
      if (dist >= fillShelfR + fillWidth) {
        return baseDemY;
      }
      const t = smootherstep((dist - fillShelfR) / fillWidth);
      const blended = fillTopY + (baseDemY - fillTopY) * t;
      return Math.max(baseDemY, blended);
    };

    for (let gz = 0; gz < padDim; gz++) {
      const wz = request.minZ + (gz - 1) * cellM;
      for (let gx = 0; gx < padDim; gx++) {
        const wx = request.minX + (gx - 1) * cellM;
        const idx = gz * padDim + gx;
        const baseDemY = padHeights[idx];

        // Pass 1A: Identify single nearest segment (within maxEffectReachM)
        let nearestIdx = -1;
        let nearestDist = Infinity;
        let nearestRoadY = baseDemY;
        let nearestCx = wx;
        let nearestCz = wz;

        for (let s = 0; s < carveSegments.length; s++) {
          if (
            wx < segMinX[s] ||
            wx > segMaxX[s] ||
            wz < segMinZ[s] ||
            wz > segMaxZ[s]
          ) {
            continue;
          }
          const r = pointToSegmentDistAndY(wx, wz, carveSegments[s]);
          if (r.dist < nearestDist) {
            nearestDist = r.dist;
            nearestIdx = s;
            nearestRoadY = r.roadY;
            nearestCx = r.cx;
            nearestCz = r.cz;
          }
        }

        if (nearestIdx < 0) continue;

        let filledY = evalFillTargetY(
          baseDemY,
          segHalfW[nearestIdx],
          nearestDist,
          nearestRoadY
        );

        // Pass 1B: Check for competing non-adjacent switchback branch within 12m of Voronoi bisector
        let secondIdx = -1;
        let secondDist = Infinity;
        let secondRoadY = baseDemY;
        for (let s = 0; s < carveSegments.length; s++) {
          if (s === nearestIdx) continue;
          if (
            wx < segMinX[s] ||
            wx > segMaxX[s] ||
            wz < segMinZ[s] ||
            wz > segMaxZ[s]
          ) {
            continue;
          }
          const r = pointToSegmentDistAndY(wx, wz, carveSegments[s]);
          if (r.dist - nearestDist >= BISECTOR_BLEND_DIST_M) continue;
          // Adjacent segments along the same road share closest point within <= 12m; only blend separate branches
          if (Math.hypot(r.cx - nearestCx, r.cz - nearestCz) <= BISECTOR_BLEND_DIST_M) continue;
          if (r.dist < secondDist) {
            secondDist = r.dist;
            secondIdx = s;
            secondRoadY = r.roadY;
          }
        }

        if (secondIdx >= 0) {
          const secondFillY = evalFillTargetY(
            baseDemY,
            segHalfW[secondIdx],
            secondDist,
            secondRoadY
          );
          const w1 = 0.5 + 0.5 * smootherstep((secondDist - nearestDist) / BISECTOR_BLEND_DIST_M);
          filledY = secondFillY + (filledY - secondFillY) * w1;
        }

        // Pass 2: Strict one-way ceiling clamp across ALL nearby segments LAST
        let hasShelfClamp = false;
        let minShelfCeilingY = Infinity;
        let hasBlendCeilingClamp = false;
        let minBlendCeilingY = Infinity;

        const nearestUnitDx = segUnitDx[nearestIdx];
        const nearestUnitDz = segUnitDz[nearestIdx];

        for (let s = 0; s < carveSegments.length; s++) {
          if (
            wx < segMinX[s] ||
            wx > segMaxX[s] ||
            wz < segMinZ[s] ||
            wz > segMaxZ[s]
          ) {
            continue;
          }
          const seg = carveSegments[s];
          const halfW = segHalfW[s];
          const shelfR = halfW + shelfMargin;
          const outerR = shelfR + blendDistanceM;

          const { dist, roadY, sideDot, t, cx, cz, unitDx, unitDz } = pointToSegmentDistAndY(
            wx,
            wz,
            seg
          );
          if (dist >= outerR) continue;

          // Guard against same-road trailing climb segments clamping a higher segment ahead on coarse LODs
          if (s !== nearestIdx && dist > 1e-4 && (t <= 1e-6 || t >= 1 - 1e-6)) {
            const perpDist = Math.abs((wx - cx) * -unitDz + (wz - cz) * unitDx);
            const dirDot = unitDx * nearestUnitDx + unitDz * nearestUnitDz;
            if (perpDist < halfW + 1.0 && dirDot > 0.6) {
              const axialDot = ((wx - cx) * unitDx + (wz - cz) * unitDz) / dist;
              if ((t <= 1e-6 && axialDot < -0.85) || (t >= 1 - 1e-6 && axialDot > 0.85)) {
                continue;
              }
            }
          }

          const isRetainingWallSide =
            (sideDot < 0 && seg.hasLeftRetainingWall) ||
            (sideDot > 0 && seg.hasRightRetainingWall);

          const clearanceM = ROADBED_CLEARANCE_M + segSagExtra[s];
          const shelfCeilingY = roadY - clearanceM;

          if (dist <= shelfR) {
            hasShelfClamp = true;
            if (shelfCeilingY < minShelfCeilingY) {
              minShelfCeilingY = shelfCeilingY;
            }
          } else if (
            !isRetainingWallSide &&
            filledY > shelfCeilingY &&
            dist < outerR
          ) {
            const blendT = smootherstep((dist - shelfR) / blendDistanceM);
            const blendedCeilingY = shelfCeilingY + (filledY - shelfCeilingY) * blendT;
            hasBlendCeilingClamp = true;
            if (blendedCeilingY < minBlendCeilingY) {
              minBlendCeilingY = blendedCeilingY;
            }
          }
        }

        let nextY = filledY;
        if (hasShelfClamp) {
          nextY = Math.min(nextY, minShelfCeilingY);
        } else if (hasBlendCeilingClamp) {
          nextY = Math.min(nextY, minBlendCeilingY);
        }
        padHeights[idx] = nextY;
      }
    }
  }

  // Step 4: Emit main grid vertices + analytic central-difference normals + 4 downward -25m skirts
  const gridVertsPerEdge = segments + 1;
  const mainVertCount = gridVertsPerEdge * gridVertsPerEdge;
  const skirtVertCount = 4 * gridVertsPerEdge;
  const totalVertCount = mainVertCount + skirtVertCount;

  const positions = new Float32Array(totalVertCount * 3);
  const normals = new Float32Array(totalVertCount * 3);
  const uvs = new Float32Array(totalVertCount * 2);

  const invTwoCell = 1 / (2 * cellM);

  for (let iz = 0; iz <= segments; iz++) {
    const wz = request.minZ + iz * cellM;
    const v = iz / segments;
    const pz = iz + 1;
    for (let ix = 0; ix <= segments; ix++) {
      const wx = request.minX + ix * cellM;
      const u = ix / segments;
      const px = ix + 1;

      const h = padHeights[pz * padDim + px];
      const hL = padHeights[pz * padDim + (px - 1)];
      const hR = padHeights[pz * padDim + (px + 1)];
      const hU = padHeights[(pz - 1) * padDim + px];
      const hD = padHeights[(pz + 1) * padDim + px];

      const dhdx = (hR - hL) * invTwoCell;
      const dhdz = (hD - hU) * invTwoCell;
      const nx = -dhdx;
      const ny = 1.0;
      const nz = -dhdz;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      const vi = iz * gridVertsPerEdge + ix;
      positions[vi * 3] = wx;
      positions[vi * 3 + 1] = h;
      positions[vi * 3 + 2] = wz;

      normals[vi * 3] = nx * invLen;
      normals[vi * 3 + 1] = ny * invLen;
      normals[vi * 3 + 2] = nz * invLen;

      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  // Main surface indices (CCW upward-facing in Three.js right-handed Y-up)
  const mainTriCount = segments * segments * 2;
  const skirtTriCount = 4 * segments * 2;
  const indices = new Uint32Array((mainTriCount + skirtTriCount) * 3);
  let idxPtr = 0;

  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * gridVertsPerEdge + ix;
      const b = a + 1;
      const c = a + gridVertsPerEdge;
      const d = c + 1;

      indices[idxPtr++] = a;
      indices[idxPtr++] = c;
      indices[idxPtr++] = b;

      indices[idxPtr++] = b;
      indices[idxPtr++] = c;
      indices[idxPtr++] = d;
    }
  }

  // Append 4 downward -25m perimeter skirts (North, South, West, East)
  let nextSkirtVert = mainVertCount;

  const appendSkirtEdge = (
    getBorderVertIndex: (k: number) => number,
    flipWinding: boolean
  ) => {
    const startSkirt = nextSkirtVert;
    for (let k = 0; k < gridVertsPerEdge; k++) {
      const bIdx = getBorderVertIndex(k);
      const sIdx = nextSkirtVert++;

      positions[sIdx * 3] = positions[bIdx * 3];
      positions[sIdx * 3 + 1] = positions[bIdx * 3 + 1] - CHUNK_SKIRT_DEPTH_METERS;
      positions[sIdx * 3 + 2] = positions[bIdx * 3 + 2];

      // Copy border surface normal so skirt blends smoothly across lighting transitions
      normals[sIdx * 3] = normals[bIdx * 3];
      normals[sIdx * 3 + 1] = normals[bIdx * 3 + 1];
      normals[sIdx * 3 + 2] = normals[bIdx * 3 + 2];

      uvs[sIdx * 2] = uvs[bIdx * 2];
      uvs[sIdx * 2 + 1] = uvs[bIdx * 2 + 1];
    }

    for (let k = 0; k < segments; k++) {
      const top0 = getBorderVertIndex(k);
      const top1 = getBorderVertIndex(k + 1);
      const bot0 = startSkirt + k;
      const bot1 = startSkirt + k + 1;

      if (!flipWinding) {
        indices[idxPtr++] = top0;
        indices[idxPtr++] = top1;
        indices[idxPtr++] = bot0;

        indices[idxPtr++] = top1;
        indices[idxPtr++] = bot1;
        indices[idxPtr++] = bot0;
      } else {
        indices[idxPtr++] = top0;
        indices[idxPtr++] = bot0;
        indices[idxPtr++] = top1;

        indices[idxPtr++] = top1;
        indices[idxPtr++] = bot0;
        indices[idxPtr++] = bot1;
      }
    }
  };

  // North edge (iz = 0, ix = 0..segments, outward normal -Z)
  appendSkirtEdge((k) => k, false);
  // South edge (iz = segments, ix = 0..segments, outward normal +Z)
  appendSkirtEdge((k) => segments * gridVertsPerEdge + k, true);
  // West edge (ix = 0, iz = 0..segments, outward normal -X)
  appendSkirtEdge((k) => k * gridVertsPerEdge, true);
  // East edge (ix = segments, iz = 0..segments, outward normal +X)
  appendSkirtEdge((k) => k * gridVertsPerEdge + segments, false);

  // Step 5: Bake 64x64 IEEE-754 half-float heightmap for Pass 3 GPU grass snapping
  const heightMapF16 = new Uint16Array(HEIGHTMAP_F16_SIZE * HEIGHTMAP_F16_SIZE);
  const samplePadHeightBilinear = (u: number, v: number): number => {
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
    const top = h00 + (h10 - h00) * tx;
    const bot = h01 + (h11 - h01) * tx;
    return top + (bot - top) * tz;
  };

  for (let hz = 0; hz < HEIGHTMAP_F16_SIZE; hz++) {
    const v = hz / (HEIGHTMAP_F16_SIZE - 1);
    const row = hz * HEIGHTMAP_F16_SIZE;
    for (let hx = 0; hx < HEIGHTMAP_F16_SIZE; hx++) {
      const u = hx / (HEIGHTMAP_F16_SIZE - 1);
      heightMapF16[row + hx] = encodeFloat16(samplePadHeightBilinear(u, v));
    }
  }

  let vertexHeightsF32: Float32Array | null = null;
  if (request.lod === 0) {
    vertexHeightsF32 = new Float32Array(gridVertsPerEdge * gridVertsPerEdge);
    for (let i = 0; i < mainVertCount; i++) {
      vertexHeightsF32[i] = positions[i * 3 + 1];
    }
  }

  // Step 6: Ground extracted buildings & build single-draw-call merged pitched-roof town geometry
  const includeBuildings = request.includeBuildings ?? (request.lod === 0 || request.lod === 1);
  const groundedBuildings: BuildingFootprint[] = [];
  if (includeBuildings && (request.lod === 0 || request.lod === 1) && params.buildings && params.buildings.length > 0) {
    for (let i = 0; i < params.buildings.length; i++) {
      const b = params.buildings[i];
      if (b.rings.length < 6 || b.ringLengths.length === 0) continue;
      const outerLen = b.ringLengths[0];
      if (outerLen < 3) continue;
      let sumX = 0;
      let sumZ = 0;
      for (let k = 0; k < outerLen; k++) {
        sumX += b.rings[k * 2];
        sumZ += b.rings[k * 2 + 1];
      }
      const cx = sumX / outerLen;
      const cz = sumZ / outerLen;
      const baseY = samplePadHeightBilinear(cx / sizeM, cz / sizeM);
      groundedBuildings.push({
        rings: b.rings,
        ringLengths: b.ringLengths,
        baseY,
        height: b.height,
      });
    }
  }

  const townMesh =
    includeBuildings && groundedBuildings.length > 0
      ? buildChunkTownMesh({
          minX: request.minX,
          minZ: request.minZ,
          sizeM,
          segments,
          padHeights,
          controlSize,
          controlRgba,
          buildings: groundedBuildings,
          preferredRoofCols: request.preferredRoofCols,
        })
      : null;

  // Step 6B: Convert open residential lot gaps (away from streets & building aprons) into green garden yards
  if (request.lod <= 1 && groundedBuildings.length > 0) {
    applyUrbanGardenLotMosaic(splatRgba, controlRgba, controlSize, sizeM, groundedBuildings);
  }

  // Step 7: Deterministic ecological foliage & boulder scatter (LOD 0 & LOD 1 only)
  const foliage = scatterChunkFoliage({
    lod: request.lod,
    minX: request.minX,
    minZ: request.minZ,
    sizeM,
    segments,
    padHeights,
    baseElevationM: request.baseElevationM,
    splatRgba,
    controlSize,
    controlRgba,
    cropMask: params.cropMask,
    biomeAridity: request.biomeAridity ?? 0.25,
    meanTempC: request.meanTempC,
    originLat: request.originLat,
    originLon: request.originLon,
    coniferRatio: request.coniferRatio,
    treeHeightScale: request.treeHeightScale,
    forestDensityScale: request.forestDensityScale,
    densityScale: request.densityScale ?? 1.0,
    roadSegments: request.roadSegments,
    buildings: groundedBuildings,
  });

  return {
    requestId: request.requestId,
    chunkKey: request.chunkKey,
    lod: request.lod,
    minX: request.minX,
    minZ: request.minZ,
    sizeM,
    segments,
    positions,
    normals,
    uvs,
    indices,
    splatRgba,
    controlSize,
    controlRgba,
    heightMapF16,
    vertexHeightsF32,
    waterLevelY,
    buildings: groundedBuildings,
    foliage,
    townMesh,
    stats,
  };
}
