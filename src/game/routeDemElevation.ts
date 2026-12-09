/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, CourseSector, GpxTrackPoint, RouteStructureSpan } from './types.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';
import {
  buildMultiLapRoute,
  extractSingleLapRoute,
  haversineDistanceMeters,
  resolveRouteGpxTrackPoints,
} from './gpxParser.ts';
import {
  TERRARIUM_DEFAULT_ZOOM,
  TERRARIUM_MAX_CONCURRENT,
  TERRARIUM_TILE_TIMEOUT_MS,
  latLonToTilePixel,
  sharedTerrariumDem,
  type TerrariumDemCache,
  type TerrariumTileCoord,
} from './terrariumDem.ts';
import {
  OPENFREEMAP_MAX_CONCURRENT,
  OPENFREEMAP_MAX_TOTAL_TILES,
  OPENFREEMAP_MAX_Z14_TILES,
  OPENFREEMAP_TILE_TIMEOUT_MS,
  sharedOpenFreeMapTiles,
  tilePixelToLatLon,
  type OpenFreeMapTileCache,
  type OpenFreeMapTileCoord,
} from './openFreeMapTiles.ts';

export type { RouteStructureSpan };

export const ROUTE_ELEV_SMOOTHING_WINDOW_M = 300;
export const ROUTE_DEM_CACHE_VERSION = 'v3_gpx_pref_osm_brunnel_smoothgrade';
export const ROUTE_DEM_STEP_M = 10;
export const ROUTE_DEM_GAIN_DEADBAND_M = 2.5;
export const ROUTE_DEM_CACHE_STORAGE_KEY = 'velopixel_route_dem_cache_v3';
export const MAX_GRADE_DELTA_PER_10M = 0.0032;

const ROUTE_DEM_CACHE_MAX_ENTRIES = 32;
const ROUTE_DEM_CACHE_MAX_CHARS = 2_400_000;
const MAX_ALLOWED_TILE_FAILURE_RATIO = 0.15;

// Layer A — OpenFreeMap OSM `brunnel` matching parameters
const METERS_PER_DEG_LAT = 111_194.92664455873;
const OSM_MATCH_MAX_DIST_M = 18;
const OSM_MATCH_MAX_ANGLE_DEG = 35;
const OSM_MATCH_MIN_COS_ANGLE = Math.cos((OSM_MATCH_MAX_ANGLE_DEG * Math.PI) / 180);
const OSM_MERGE_GAP_M = 40;
const OSM_MIN_SPAN_M = 20;
const OSM_GRID_CELL_M = 64;

// Layer B — DEM & GPX geometric heuristic fallback parameters (retained for unit test compatibility)
const HEURISTIC_BRIDGE_MIN_SPAN_M = 30;
const HEURISTIC_BRIDGE_MAX_SPAN_M = 1600;
const HEURISTIC_BRIDGE_MIN_DIP_M = 6;
const HEURISTIC_TUNNEL_MIN_SPAN_M = 40;
const HEURISTIC_TUNNEL_MAX_SPAN_M = 4500;
const HEURISTIC_TUNNEL_MIN_DEM_EXCESS_M = 14;
const HEURISTIC_TUNNEL_MIN_GPX_EXCESS_M = 18;
const HEURISTIC_STEEP_SLOPE = 0.16;
const HEURISTIC_MAX_CHORD_GRADE = 0.14;
const HEURISTIC_ORIG_MAX_GRADE = 0.14;
const HEURISTIC_ORIG_BRIDGE_CHORD_TOL_M = 4.5;
const HEURISTIC_ORIG_TUNNEL_CHORD_TOL_M = 8.0;
const SPAN_PORTAL_ANCHOR_PAD_M = 25;

export interface OsmBrunnelSegment {
  type: 'bridge' | 'tunnel';
  lat0: number;
  lon0: number;
  lat1: number;
  lon1: number;
}

export interface AlignRouteElevationOptions {
  signal?: AbortSignal;
  onProgress?: (pct: number) => void;
  demCache?: TerrariumDemCache;
  osmTileCache?: OpenFreeMapTileCache;
  /** Optional pre-supplied OSM brunnel segments (skips OpenFreeMap network fetch when provided; ideal for unit tests) */
  osmBrunnelSegments?: ReadonlyArray<OsmBrunnelSegment>;
  /** Disable OpenFreeMap network fetch cleanly */
  skipOsmFetch?: boolean;
  /** Force AWS Terrarium DEM elevation replacement even when valid authored GPX elevation exists */
  preferDemOverGpx?: boolean;
  storage?: StorageLike | null;
  skipCache?: boolean;
  /** Disable console summary log (useful in unit tests) */
  silent?: boolean;
}

interface ResampledGeoTrack {
  distancesM: Float64Array;
  lats: Float64Array;
  lons: Float64Array;
  origElevationsM: Float64Array | null;
  totalDistanceM: number;
  hasFullGpxTrack: boolean;
  sourceTrackPoints?: GpxTrackPoint[];
}

type PackedStructureSpan = [0 | 1, number, number, 0 | 1];

interface CachedRouteDemEntry {
  k: string;
  ts: number;
  stepM: number;
  totalM: number;
  rawGainM: number;
  /** Quantized 0.2m Int16 base64 smoothed elevation samples along the uniform 10m grid */
  elevB64: string;
  /** Optional quantized 0.2m Int16 base64 raw DEM samples for gpxProfile.rawElevationM */
  rawB64?: string;
  /** Compact packed [type (0=bridge,1=tunnel), startM, endM, source (0=osm,1=heuristic)] */
  spans?: PackedStructureSpan[];
  brunnelSource?: 'osm+heuristic' | 'heuristic';
}

interface CachedRouteDemStore {
  v: string;
  entries: CachedRouteDemEntry[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function encodeUint8ToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      const sub = bytes.subarray(i, Math.min(bytes.length, i + chunk));
      binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  return '';
}

function decodeBase64ToUint8(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * Encodes elevations to compact 0.2m-quantized Int16 base64 (covers [-6500m .. +6500m] in 2 bytes/sample).
 */
function encodeFloat64ElevsToBase64(elevs: Float64Array): string {
  const int16 = new Int16Array(elevs.length);
  for (let i = 0; i < elevs.length; i++) {
    const v = Number.isFinite(elevs[i]) ? elevs[i] : 0;
    int16[i] = Math.round(clamp(v, -6500, 6500) * 5);
  }
  return encodeUint8ToBase64(new Uint8Array(int16.buffer));
}

function decodeBase64ToFloat64Elevs(b64: string, expectedLen: number): Float64Array | null {
  try {
    const bytes = decodeBase64ToUint8(b64);
    if (bytes.byteLength !== expectedLen * 2) return null;
    const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, expectedLen);
    const out = new Float64Array(expectedLen);
    for (let i = 0; i < expectedLen; i++) {
      out[i] = int16[i] * 0.2;
    }
    return out;
  } catch {
    return null;
  }
}

function packStructureSpans(spans: ReadonlyArray<RouteStructureSpan>): PackedStructureSpan[] {
  return spans.map((s) => [
    s.type === 'tunnel' ? 1 : 0,
    Math.round(s.startM * 10) / 10,
    Math.round(s.endM * 10) / 10,
    s.source === 'heuristic' ? 1 : 0,
  ]);
}

function unpackStructureSpans(packed: unknown): RouteStructureSpan[] {
  if (!Array.isArray(packed)) return [];
  const out: RouteStructureSpan[] = [];
  for (let i = 0; i < packed.length; i++) {
    const row = packed[i];
    if (!Array.isArray(row) || row.length < 4) continue;
    const startM = Number(row[1]);
    const endM = Number(row[2]);
    if (!Number.isFinite(startM) || !Number.isFinite(endM) || endM <= startM) continue;
    out.push({
      type: row[0] === 1 ? 'tunnel' : 'bridge',
      startM,
      endM,
      source: row[3] === 1 ? 'heuristic' : 'osm',
    });
  }
  return out;
}

/**
 * Computes a fast deterministic FNV-1a cache key from route ID, point count,
 * first/mid/last coordinates, and `ROUTE_DEM_CACHE_VERSION`.
 */
export function computeRouteDemCacheKey(
  courseId: string,
  coords: ReadonlyArray<{ lat: number; lon: number }>
): string {
  const n = coords.length;
  const first = coords[0];
  const mid = coords[Math.floor(n / 2)];
  const last = coords[n - 1];
  const raw = [
    ROUTE_DEM_CACHE_VERSION,
    courseId || 'route',
    String(n),
    first ? `${first.lat.toFixed(5)},${first.lon.toFixed(5)}` : '0,0',
    mid ? `${mid.lat.toFixed(5)},${mid.lon.toFixed(5)}` : '0,0',
    last ? `${last.lat.toFixed(5)},${last.lon.toFixed(5)}` : '0,0',
  ].join('|');

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${ROUTE_DEM_CACHE_VERSION}:${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

/**
 * Solves a 3x3 linear system `A * x = b` via Gaussian elimination with partial pivoting.
 * Returns `x[0]` (the local polynomial intercept at u = 0) or `NaN` if singular.
 */
function solve3x3Intercept(
  a00: number,
  a01: number,
  a02: number,
  a10: number,
  a11: number,
  a12: number,
  a20: number,
  a21: number,
  a22: number,
  b0: number,
  b1: number,
  b2: number
): number {
  const m = [
    [a00, a01, a02, b0],
    [a10, a11, a12, b1],
    [a20, a21, a22, b2],
  ];

  for (let col = 0; col < 3; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(m[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const cand = Math.abs(m[r][col]);
      if (cand > pivotAbs) {
        pivotAbs = cand;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) return NaN;
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }
    const diag = m[col][col];
    for (let r = col + 1; r < 3; r++) {
      const factor = m[r][col] / diag;
      m[r][col] = 0;
      for (let c = col + 1; c < 4; c++) {
        m[r][c] -= factor * m[col][c];
      }
    }
  }

  const x2 = m[2][3] / m[2][2];
  const x1 = (m[1][3] - m[1][2] * x2) / m[1][1];
  const x0 = (m[0][3] - m[0][1] * x1 - m[0][2] * x2) / m[0][0];
  return Number.isFinite(x0) ? x0 : NaN;
}

/**
 * Distance-domain Tricube LOESS (degree-2 local quadratic) elevation smoother.
 *
 * - Default window: `300m` (half-width `H = 150m`, `±15` samples on a `10m` grid).
 * - Tricube kernel: `w(u) = (1 - (|u| / H)^3)^3` for `|u| < H`, else `0`.
 * - Interior points use exact precomputed symmetric quadratic convolution weights (O(N)).
 * - Boundary points (within `H = 150m` of start/finish) solve the exact 3x3 weighted least-squares
 *   normal equations for `e(u) = a0 + a1*u + a2*u^2` and take `a0`, preventing boundary droop
 *   while preserving constants, exact linear slopes, and parabolic summits/valleys.
 */
export function smoothElevationLoess300m(
  elevations: Float64Array,
  stepM = ROUTE_DEM_STEP_M,
  windowM = ROUTE_ELEV_SMOOTHING_WINDOW_M
): Float64Array {
  const n = elevations.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  if (n <= 2 || stepM <= 0 || windowM <= 0) {
    out.set(elevations);
    return out;
  }

  const halfW = windowM * 0.5;
  const halfSamples = Math.max(1, Math.round(halfW / stepM));
  const kernelSize = 2 * halfSamples + 1;

  // Precompute exact closed-form symmetric quadratic weights for interior points
  let hasInteriorWeights = false;
  const interiorWeights = new Float64Array(kernelSize);
  if (halfSamples >= 1 && n >= kernelSize) {
    const wArr = new Float64Array(kernelSize);
    const uArr = new Float64Array(kernelSize);
    let s0 = 0;
    let s2 = 0;
    let s4 = 0;
    for (let k = -halfSamples; k <= halfSamples; k++) {
      const idx = k + halfSamples;
      const u = (k * stepM) / halfW; // normalized to [-1, 1]
      const absU = Math.abs(u);
      const t = 1 - absU * absU * absU;
      const w = absU < 1 ? t * t * t : 0;
      const u2 = u * u;
      wArr[idx] = w;
      uArr[idx] = u;
      s0 += w;
      s2 += w * u2;
      s4 += w * u2 * u2;
    }
    const denom = s0 * s4 - s2 * s2;
    if (denom > 1e-12) {
      for (let idx = 0; idx < kernelSize; idx++) {
        const u2 = uArr[idx] * uArr[idx];
        interiorWeights[idx] = (wArr[idx] * (s4 - s2 * u2)) / denom;
      }
      hasInteriorWeights = true;
    }
  }

  const minBoundarySamples = Math.min(n, Math.max(16, halfSamples + 1));

  const fitBoundaryPoint = (i: number): number => {
    // Expand window near endpoints so at least minBoundarySamples have positive weight
    let lo = Math.max(0, i - halfSamples);
    let hi = Math.min(n - 1, i + halfSamples);
    if (hi - lo + 1 < minBoundarySamples) {
      if (lo === 0) {
        hi = Math.min(n - 1, minBoundarySamples - 1);
      } else if (hi === n - 1) {
        lo = Math.max(0, n - minBoundarySamples);
      }
    }
    const maxOffsetM = Math.max(i - lo, hi - i) * stepM;
    const hEff = Math.max(halfW, maxOffsetM + stepM * 0.5);

    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;

    for (let j = lo; j <= hi; j++) {
      const y = elevations[j];
      if (!Number.isFinite(y)) continue;
      const u = ((j - i) * stepM) / hEff;
      const absU = Math.abs(u);
      if (absU >= 1) continue;
      const oneMinus = 1 - absU * absU * absU;
      const w = oneMinus * oneMinus * oneMinus;
      const u2 = u * u;
      s0 += w;
      s1 += w * u;
      s2 += w * u2;
      s3 += w * u2 * u;
      s4 += w * u2 * u2;
      t0 += w * y;
      t1 += w * u * y;
      t2 += w * u2 * y;
    }

    const quadVal = solve3x3Intercept(s0, s1, s2, s1, s2, s3, s2, s3, s4, t0, t1, t2);
    if (Number.isFinite(quadVal)) return quadVal;

    // Linear fallback if fewer than 3 distinct samples
    const linDet = s0 * s2 - s1 * s1;
    if (Math.abs(linDet) > 1e-12) {
      const linVal = (s2 * t0 - s1 * t1) / linDet;
      if (Number.isFinite(linVal)) return linVal;
    }
    return s0 > 1e-12 ? t0 / s0 : elevations[i];
  };

  for (let i = 0; i < n; i++) {
    if (hasInteriorWeights && i >= halfSamples && i <= n - 1 - halfSamples) {
      let acc = 0;
      let valid = true;
      const base = i - halfSamples;
      for (let k = 0; k < kernelSize; k++) {
        const y = elevations[base + k];
        if (!Number.isFinite(y)) {
          valid = false;
          break;
        }
        acc += interiorWeights[k] * y;
      }
      out[i] = valid ? acc : fitBoundaryPoint(i);
    } else {
      out[i] = fitBoundaryPoint(i);
    }
  }

  return out;
}

/** Backwards-compatible alias referencing the updated 300m Tricube LOESS smoother. */
export const smoothElevationLoess250m = smoothElevationLoess300m;

/**
 * Light single-pass 30m `[0.25, 0.5, 0.25]` micro-polish to remove tiny residual Z12 pixel stepping
 * without disturbing slopes or peaks.
 */
function applyLightMicroPolish(elevations: Float64Array): Float64Array {
  const n = elevations.length;
  const out = new Float64Array(n);
  if (n <= 2) {
    out.set(elevations);
    return out;
  }
  out[0] = elevations[0];
  out[n - 1] = elevations[n - 1];
  for (let i = 1; i < n - 1; i++) {
    out[i] = 0.25 * elevations[i - 1] + 0.5 * elevations[i] + 0.25 * elevations[i + 1];
  }
  return out;
}

/**
 * Checks whether a resampled track already carries genuine authored GPX/course elevation data
 * (at least 85% valid finite samples and > 1.0m vertical relief, excluding flat placeholder tracks).
 */
export function hasValidAuthoredElevation(origElev: Float64Array | null | undefined): boolean {
  if (!origElev || origElev.length < 2) return false;
  let validCount = 0;
  let minE = Infinity;
  let maxE = -Infinity;
  for (let i = 0; i < origElev.length; i++) {
    const v = origElev[i];
    if (Number.isFinite(v)) {
      validCount++;
      if (v < minE) minE = v;
      if (v > maxE) maxE = v;
    }
  }
  if (validCount < Math.ceil(origElev.length * 0.85)) return false;
  return maxE - minE > 1.0;
}

/**
 * Enforces realistic highway vertical-curve curvature limits on a 10m elevation grid
 * so adjacent segment slopes never snap abruptly (`|Δgrade| <= maxGradeDeltaPerStep` per 10m).
 *
 * - Is an exact identity operation on any profile where `|g[i] - g[i - 1]| <= maxGradeDeltaPerStep`
 *   and `g[i] in [-0.18, 0.20]` everywhere (preserving constant elevations, linear climbs, and
 *   gentle parabolic summits to machine precision).
 * - Whenever a sharp gradient jump occurs, symmetric forward-backward vertical-curve rate limiting
 *   and low-frequency baseline reconciliation round the corner into a smooth C1 parabolic transition.
 */
export function smoothGradeTransitions(
  elevations: Float64Array,
  stepM = ROUTE_DEM_STEP_M,
  maxGradeDeltaPerStep = MAX_GRADE_DELTA_PER_10M
): Float64Array {
  const n = elevations.length;
  const out = new Float64Array(n);
  out.set(elevations);
  if (n <= 2 || stepM <= 0 || maxGradeDeltaPerStep <= 0) {
    return out;
  }

  const maxD2 = maxGradeDeltaPerStep * stepM;
  let hasViolation = false;
  for (let i = 1; i < n - 1; i++) {
    const d2 = out[i + 1] - 2 * out[i] + out[i - 1];
    if (Math.abs(d2) > maxD2 + 1e-12) {
      hasViolation = true;
      break;
    }
  }
  if (!hasViolation) {
    return out;
  }

  // Symmetric zero-drift second-difference vertical-curve projection:
  // Enforces |y[i+1] - 2*y[i] + y[i-1]| <= maxD2 (i.e. |g[i] - g[i-1]| <= maxGradeDeltaPerStep)
  // while keeping tangent lines outside the vertical curve anchored to original elevations.
  const maxPasses = 600;
  const tol = maxD2 * 0.01;
  for (let pass = 0; pass < maxPasses; pass++) {
    let maxExcess = 0;
    // Forward sweep
    for (let i = 1; i < n - 1; i++) {
      const d2 = out[i + 1] - 2 * out[i] + out[i - 1];
      if (d2 > maxD2) {
        const excess = d2 - maxD2;
        if (excess > maxExcess) maxExcess = excess;
        out[i] += 0.45 * excess;
      } else if (d2 < -maxD2) {
        const excess = -maxD2 - d2;
        if (excess > maxExcess) maxExcess = excess;
        out[i] -= 0.45 * excess;
      }
    }
    // Backward sweep for exact symmetry
    for (let i = n - 2; i >= 1; i--) {
      const d2 = out[i + 1] - 2 * out[i] + out[i - 1];
      if (d2 > maxD2) {
        const excess = d2 - maxD2;
        if (excess > maxExcess) maxExcess = excess;
        out[i] += 0.45 * excess;
      } else if (d2 < -maxD2) {
        const excess = -maxD2 - d2;
        if (excess > maxExcess) maxExcess = excess;
        out[i] -= 0.45 * excess;
      }
    }
    if (maxExcess <= tol) break;
  }

  return out;
}

// ============================================================================
// Layer A — OpenFreeMap OSM `brunnel` Detection
// ============================================================================

function collectRouteOsmTiles(
  lats: Float64Array,
  lons: Float64Array,
  zoom: number,
  maxTiles: number
): { tiles: OpenFreeMapTileCoord[]; exceeded: boolean } {
  const seen = new Set<string>();
  const tiles: OpenFreeMapTileCoord[] = [];
  const n = lats.length;
  if (n === 0) return { tiles, exceeded: false };

  // Sample every ~40m (stride 4 on 10m grid) plus exact endpoints; pad by ~25m so border bridges load
  const padDegLat = 25 / METERS_PER_DEG_LAT;
  const stride = Math.max(1, Math.min(4, Math.floor(n / 10) || 1));

  for (let i = 0; i < n; i += stride) {
    const lat = lats[i];
    const lon = lons[i];
    const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
    const padDegLon = padDegLat / cosLat;

    const t0 = latLonToTilePixel(lat + padDegLat, lon - padDegLon, zoom);
    const t1 = latLonToTilePixel(lat - padDegLat, lon + padDegLon, zoom);
    const minTx = Math.min(t0.tx, t1.tx);
    const maxTx = Math.max(t0.tx, t1.tx);
    const minTy = Math.min(t0.ty, t1.ty);
    const maxTy = Math.max(t0.ty, t1.ty);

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

  // Ensure exact finish tile is included
  {
    const tEnd = latLonToTilePixel(lats[n - 1], lons[n - 1], zoom);
    const key = `${tEnd.tx}/${tEnd.ty}`;
    if (!seen.has(key)) {
      seen.add(key);
      tiles.push({ z: zoom, tx: tEnd.tx, ty: tEnd.ty });
    }
  }

  return { tiles, exceeded: tiles.length > maxTiles };
}

/**
 * Fetches OpenFreeMap corridor vector tiles (`Z=14`, fallback `Z=13` if > 60 tiles) via the
 * shared tile cache and extracts `transportation` line segments tagged `brunnel === 'bridge' | 'tunnel'`.
 */
async function fetchOsmBrunnelSegmentsForTrack(
  lats: Float64Array,
  lons: Float64Array,
  osmCache: OpenFreeMapTileCache,
  signal?: AbortSignal
): Promise<{ segments: OsmBrunnelSegment[]; tilesLoaded: number }> {
  if (signal?.aborted || lats.length < 2) {
    return { segments: [], tilesLoaded: 0 };
  }

  let planned = collectRouteOsmTiles(lats, lons, 14, OPENFREEMAP_MAX_Z14_TILES);
  if (planned.exceeded || planned.tiles.length === 0) {
    planned = collectRouteOsmTiles(lats, lons, 13, OPENFREEMAP_MAX_TOTAL_TILES);
  }
  if (planned.tiles.length === 0) {
    return { segments: [], tilesLoaded: 0 };
  }

  const tilesToFetch =
    planned.tiles.length > OPENFREEMAP_MAX_TOTAL_TILES
      ? planned.tiles.slice(0, OPENFREEMAP_MAX_TOTAL_TILES)
      : planned.tiles;

  const prefetchRes = await osmCache.prefetchTiles(tilesToFetch, {
    maxConcurrent: OPENFREEMAP_MAX_CONCURRENT,
    timeoutMs: OPENFREEMAP_TILE_TIMEOUT_MS,
    signal,
  });

  if (prefetchRes.cancelled || signal?.aborted || prefetchRes.loaded === 0) {
    return { segments: [], tilesLoaded: 0 };
  }

  const segments: OsmBrunnelSegment[] = [];
  let tilesLoaded = 0;

  for (let t = 0; t < tilesToFetch.length; t++) {
    const coord = tilesToFetch[t];
    const vt = osmCache.decodeTile(coord.z, coord.tx, coord.ty);
    if (!vt) continue;
    tilesLoaded++;

    const transport = vt.layers.transportation;
    if (!transport) continue;

    const extent = transport.extent || 4096;
    for (let i = 0; i < transport.length; i++) {
      const feat = transport.feature(i);
      if (feat.type !== 2) continue; // LineString only
      const brunnel = feat.properties?.brunnel;
      if (brunnel !== 'bridge' && brunnel !== 'tunnel') continue;

      const lines = feat.loadGeometry();
      for (let l = 0; l < lines.length; l++) {
        const line = lines[l];
        if (line.length < 2) continue;
        let prevGeo = tilePixelToLatLon(line[0].x, line[0].y, coord.tx, coord.ty, coord.z, extent);
        for (let p = 1; p < line.length; p++) {
          const curGeo = tilePixelToLatLon(line[p].x, line[p].y, coord.tx, coord.ty, coord.z, extent);
          segments.push({
            type: brunnel,
            lat0: prevGeo.lat,
            lon0: prevGeo.lon,
            lat1: curGeo.lat,
            lon1: curGeo.lon,
          });
          prevGeo = curGeo;
        }
      }
    }
  }

  return { segments, tilesLoaded };
}

function packGridCell(gx: number, gz: number): number {
  return (gx + 131072) * 262144 + (gz + 131072);
}

/**
 * Matches OpenFreeMap OSM `brunnel` (`bridge` / `tunnel`) segments against a `10m`-resampled route.
 * A route point matches a segment ONLY when BOTH:
 *  (a) perpendicular distance from the route point to the segment is `<= 18m`, AND
 *  (b) unsigned angle between the route tangent and the segment heading is `<= 35°`
 *      (prevents 60°–90° highway overpasses/underpasses from falsely triggering).
 */
export function matchOsmBrunnelSegmentsToRoute(
  distancesM: Float64Array,
  lats: Float64Array,
  lons: Float64Array,
  rawDemElev: Float64Array,
  segments: ReadonlyArray<OsmBrunnelSegment>,
  stepM = ROUTE_DEM_STEP_M
): RouteStructureSpan[] {
  const n = distancesM.length;
  if (n < 3 || segments.length === 0) return [];

  // Build local equirectangular metric frame centered on route mean lat/lon
  let sumLat = 0;
  let sumLon = 0;
  for (let i = 0; i < n; i++) {
    sumLat += lats[i];
    sumLon += lons[i];
  }
  const meanLat = sumLat / n;
  const meanLon = sumLon / n;
  const metersPerDegLon = METERS_PER_DEG_LAT * Math.max(0.15, Math.cos((meanLat * Math.PI) / 180));

  const rx = new Float64Array(n);
  const rz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rx[i] = (lons[i] - meanLon) * metersPerDegLon;
    rz[i] = (meanLat - lats[i]) * METERS_PER_DEG_LAT;
  }

  // Precompute local route unit tangents over ±20m chord
  const rtx = new Float64Array(n);
  const rtz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 2);
    const i1 = Math.min(n - 1, i + 2);
    let dx = rx[i1] - rx[i0];
    let dz = rz[i1] - rz[i0];
    let len = Math.hypot(dx, dz);
    if (len < 1e-4) {
      const j0 = Math.max(0, i - 1);
      const j1 = Math.min(n - 1, i + 1);
      dx = rx[j1] - rx[j0];
      dz = rz[j1] - rz[j0];
      len = Math.hypot(dx, dz);
    }
    if (len > 1e-4) {
      rtx[i] = dx / len;
      rtz[i] = dz / len;
    } else {
      rtx[i] = 1;
      rtz[i] = 0;
    }
  }

  // Project OSM segments into local metric coordinates and index into 64m grid
  interface LocalBrunnelSeg {
    typeCode: 1 | 2; // 1 = bridge, 2 = tunnel
    x0: number;
    z0: number;
    dx: number;
    dz: number;
    lenSq: number;
    ux: number;
    uz: number;
  }

  const localSegs: LocalBrunnelSeg[] = [];
  const grid = new Map<number, number[]>();
  const invCell = 1 / OSM_GRID_CELL_M;

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s];
    const x0 = (seg.lon0 - meanLon) * metersPerDegLon;
    const z0 = (meanLat - seg.lat0) * METERS_PER_DEG_LAT;
    const x1 = (seg.lon1 - meanLon) * metersPerDegLon;
    const z1 = (meanLat - seg.lat1) * METERS_PER_DEG_LAT;
    const dx = x1 - x0;
    const dz = z1 - z0;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 0.25) continue; // ignore < 0.5m degenerate segments
    const len = Math.sqrt(lenSq);
    const segIdx = localSegs.length;
    localSegs.push({
      typeCode: seg.type === 'tunnel' ? 2 : 1,
      x0,
      z0,
      dx,
      dz,
      lenSq,
      ux: dx / len,
      uz: dz / len,
    });

    const minGx = Math.floor((Math.min(x0, x1) - OSM_MATCH_MAX_DIST_M) * invCell);
    const maxGx = Math.floor((Math.max(x0, x1) + OSM_MATCH_MAX_DIST_M) * invCell);
    const minGz = Math.floor((Math.min(z0, z1) - OSM_MATCH_MAX_DIST_M) * invCell);
    const maxGz = Math.floor((Math.max(z0, z1) + OSM_MATCH_MAX_DIST_M) * invCell);

    // Avoid flooding grid if a corrupt segment spans hundreds of km
    if (maxGx - minGx > 256 || maxGz - minGz > 256) continue;

    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const key = packGridCell(gx, gz);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(segIdx);
      }
    }
  }

  if (localSegs.length === 0) return [];

  // Match each 10m route sample against nearby brunnel segments
  const maxDistSq = OSM_MATCH_MAX_DIST_M * OSM_MATCH_MAX_DIST_M;
  const matched = new Uint8Array(n); // 0 = none, 1 = bridge, 2 = tunnel

  for (let i = 0; i < n; i++) {
    const px = rx[i];
    const pz = rz[i];
    const tx = rtx[i];
    const tz = rtz[i];
    const gx = Math.floor(px * invCell);
    const gz = Math.floor(pz * invCell);
    const bucket = grid.get(packGridCell(gx, gz));
    if (!bucket) continue;

    let bestDistSq = maxDistSq + 1;
    let bestCode: 0 | 1 | 2 = 0;

    for (let b = 0; b < bucket.length; b++) {
      const seg = localSegs[bucket[b]];
      // Angle check first (cheaper): |dot(routeTangent, segDir)| >= cos(35°)
      const cosAngle = Math.abs(tx * seg.ux + tz * seg.uz);
      if (cosAngle < OSM_MATCH_MIN_COS_ANGLE) continue;

      // Closest point on segment
      const vx = px - seg.x0;
      const vz = pz - seg.z0;
      const t = clamp((vx * seg.dx + vz * seg.dz) / seg.lenSq, 0, 1);
      const cx = seg.x0 + t * seg.dx;
      const cz = seg.z0 + t * seg.dz;
      const dSq = (px - cx) * (px - cx) + (pz - cz) * (pz - cz);

      if (dSq <= maxDistSq && dSq < bestDistSq) {
        bestDistSq = dSq;
        bestCode = seg.typeCode;
      }
    }

    matched[i] = bestCode;
  }

  // Collect contiguous runs per type and merge gaps <= 40m
  const spans: RouteStructureSpan[] = [];
  for (const typeCode of [1, 2] as const) {
    const rawRuns: Array<{ startIdx: number; endIdx: number }> = [];
    let runStart = -1;
    for (let i = 0; i < n; i++) {
      if (matched[i] === typeCode) {
        if (runStart < 0) runStart = i;
      } else if (runStart >= 0) {
        rawRuns.push({ startIdx: runStart, endIdx: i - 1 });
        runStart = -1;
      }
    }
    if (runStart >= 0) {
      rawRuns.push({ startIdx: runStart, endIdx: n - 1 });
    }
    if (rawRuns.length === 0) continue;

    const merged: Array<{ startIdx: number; endIdx: number }> = [rawRuns[0]];
    for (let r = 1; r < rawRuns.length; r++) {
      const cur = rawRuns[r];
      const prev = merged[merged.length - 1];
      const gapM = distancesM[cur.startIdx] - distancesM[prev.endIdx];
      if (gapM <= OSM_MERGE_GAP_M) {
        prev.endIdx = cur.endIdx;
      } else {
        merged.push(cur);
      }
    }

    for (let m = 0; m < merged.length; m++) {
      const run = merged[m];
      const startM = distancesM[run.startIdx];
      const endM = distancesM[run.endIdx];
      const spanLenM = endM - startM;

      // Ignore isolated 1-point noise (< 20m) unless backed by a sharp DEM anomaly nearby
      if (spanLenM < OSM_MIN_SPAN_M) {
        let hasDemAnomaly = false;
        const lo = Math.max(1, run.startIdx - 2);
        const hi = Math.min(n - 1, run.endIdx + 2);
        for (let k = lo; k <= hi; k++) {
          if (Math.abs(rawDemElev[k] - rawDemElev[k - 1]) / stepM > HEURISTIC_STEEP_SLOPE) {
            hasDemAnomaly = true;
            break;
          }
        }
        if (!hasDemAnomaly) continue;
      }

      spans.push({
        type: typeCode === 2 ? 'tunnel' : 'bridge',
        startM: Math.round(startM * 10) / 10,
        endM: Math.round(endM * 10) / 10,
        source: 'osm',
      });
    }
  }

  spans.sort((a, b) => a.startM - b.startM);
  return spans;
}

// ============================================================================
// Layer B — DEM & GPX Geometric Heuristic Fallback
// ============================================================================

function computeSpanOrigSmoothness(
  origElev: Float64Array,
  left: number,
  right: number,
  stepM: number
): { valid: boolean; maxGrade: number; maxChordDev: number; minChordDev: number; maxSignedDev: number } {
  const oLeft = origElev[left];
  const oRight = origElev[right];
  if (!Number.isFinite(oLeft) || !Number.isFinite(oRight) || right <= left) {
    return { valid: false, maxGrade: 0, maxChordDev: 0, minChordDev: 0, maxSignedDev: 0 };
  }
  const span = right - left;
  let maxGrade = 0;
  let maxChordDev = 0;
  let minChordDev = 0;
  let maxSignedDev = 0;
  for (let i = left + 1; i <= right; i++) {
    const prev = origElev[i - 1];
    const cur = origElev[i];
    if (!Number.isFinite(prev) || !Number.isFinite(cur)) continue;
    const g = Math.abs(cur - prev) / stepM;
    if (g > maxGrade) maxGrade = g;
    const chord = oLeft + ((i - left) / span) * (oRight - oLeft);
    const dev = cur - chord;
    if (Math.abs(dev) > maxChordDev) maxChordDev = Math.abs(dev);
    if (dev < minChordDev) minChordDev = dev;
    if (dev > maxSignedDev) maxSignedDev = dev;
  }
  return { valid: true, maxGrade, maxChordDev, minChordDev, maxSignedDev };
}

/**
 * Geometric DEM + GPX heuristic detector for unmapped bridges/viaducts (`30m..1600m`) and
 * unmapped mountain tunnels (`40m..4500m`). Always runs as Layer B fallback (online and offline).
 */
export function detectHeuristicStructureSpans(
  rawDemElev: Float64Array,
  origElev: Float64Array | null,
  stepM = ROUTE_DEM_STEP_M
): RouteStructureSpan[] {
  const n = rawDemElev.length;
  if (n < 6 || stepM <= 0) return [];

  const hasOrig = origElev !== null && origElev.length === n;
  const candidates: RouteStructureSpan[] = [];

  const minBridgeSamples = Math.max(2, Math.round(HEURISTIC_BRIDGE_MIN_SPAN_M / stepM));
  const maxBridgeSamples = Math.max(minBridgeSamples + 1, Math.round(HEURISTIC_BRIDGE_MAX_SPAN_M / stepM));
  const minTunnelSamples = Math.max(3, Math.round(HEURISTIC_TUNNEL_MIN_SPAN_M / stepM));
  const maxTunnelSamples = Math.max(minTunnelSamples + 1, Math.round(HEURISTIC_TUNNEL_MAX_SPAN_M / stepM));

  // Helper: 10m and 20m signed DEM slope at index i
  const slopeAt = (i: number): number => {
    const g1 = i > 0 ? (rawDemElev[i] - rawDemElev[i - 1]) / stepM : 0;
    const g2 = i > 1 ? (rawDemElev[i] - rawDemElev[i - 2]) / (2 * stepM) : g1;
    return Math.abs(g1) >= Math.abs(g2) ? g1 : g2;
  };

  // --------------------------------------------------------------------------
  // B1. DEM Steep-Entry / Steep-Exit Bridge Dip & Tunnel Ridge Detectors
  //     (Works even when original GPX elevation is absent or noisy)
  // --------------------------------------------------------------------------
  let i = 1;
  while (i < n - 2) {
    const s = slopeAt(i);

    // Bridge dip entry: sharp downward drop (< -16%)
    if (s < -HEURISTIC_STEEP_SLOPE) {
      const leftAnchor = Math.max(0, i - 2);
      const searchStart = Math.min(n - 1, leftAnchor + minBridgeSamples);
      const searchEnd = Math.min(n - 1, leftAnchor + maxBridgeSamples);
      let bestRight = -1;
      let bestDip = 0;

      for (let r = searchStart; r <= searchEnd; r++) {
        // Look for steep upward exit (+16%) followed by shoulder stabilization
        const exitSlope = slopeAt(r);
        if (exitSlope <= HEURISTIC_STEEP_SLOPE) continue;

        // Walk forward up to 3 samples to reach top of the exit abutment
        let rightAnchor = r;
        while (
          rightAnchor + 1 < n &&
          rightAnchor - r < 4 &&
          (rawDemElev[rightAnchor + 1] - rawDemElev[rightAnchor]) / stepM > 0.08
        ) {
          rightAnchor++;
        }

        const span = rightAnchor - leftAnchor;
        if (span < minBridgeSamples || span > maxBridgeSamples) continue;

        const yL = rawDemElev[leftAnchor];
        const yR = rawDemElev[rightAnchor];
        const chordGrade = Math.abs(yR - yL) / (span * stepM);
        if (chordGrade > HEURISTIC_MAX_CHORD_GRADE) continue;

        let maxDip = 0;
        let maxAbove = 0;
        let belowCount = 0;
        for (let k = leftAnchor + 1; k < rightAnchor; k++) {
          const chord = yL + ((k - leftAnchor) / span) * (yR - yL);
          const diff = rawDemElev[k] - chord;
          if (diff < 0) belowCount++;
          if (-diff > maxDip) maxDip = -diff;
          if (diff > maxAbove) maxAbove = diff;
        }

        if (
          maxDip >= HEURISTIC_BRIDGE_MIN_DIP_M &&
          belowCount >= Math.floor((span - 1) * 0.5) &&
          maxAbove <= Math.max(5, maxDip * 0.35)
        ) {
          if (maxDip > bestDip) {
            bestDip = maxDip;
            bestRight = rightAnchor;
          }
          // Stop at the first clean bridge exit if terrain stays flat afterward
          if (rightAnchor + 2 < n && Math.abs(rawDemElev[rightAnchor + 2] - rawDemElev[rightAnchor]) / (2 * stepM) < 0.10) {
            break;
          }
        }
      }

      if (bestRight > leftAnchor) {
        let confirmed = true;
        if (hasOrig) {
          const oCheck = computeSpanOrigSmoothness(origElev!, leftAnchor, bestRight, stepM);
          // Reject only if original GPX ALSO drops into a real valley of comparable depth
          if (oCheck.valid && (-oCheck.minChordDev >= bestDip * 0.5 && -oCheck.minChordDev > HEURISTIC_ORIG_BRIDGE_CHORD_TOL_M)) {
            confirmed = false;
          }
        }
        if (confirmed) {
          candidates.push({
            type: 'bridge',
            startM: leftAnchor * stepM,
            endM: bestRight * stepM,
            source: 'heuristic',
          });
          i = bestRight + 1;
          continue;
        }
      }
    }

    // Tunnel ridge entry: sharp upward portal climb (> +16%)
    if (s > HEURISTIC_STEEP_SLOPE) {
      const leftAnchor = Math.max(0, i - 2);
      const searchStart = Math.min(n - 1, leftAnchor + minTunnelSamples);
      const searchEnd = Math.min(n - 1, leftAnchor + maxTunnelSamples);
      let bestRight = -1;
      let bestExcess = 0;

      for (let r = searchStart; r <= searchEnd; r++) {
        const exitSlope = slopeAt(r);
        if (exitSlope >= -HEURISTIC_STEEP_SLOPE) continue;

        let rightAnchor = r;
        while (
          rightAnchor + 1 < n &&
          rightAnchor - r < 4 &&
          (rawDemElev[rightAnchor + 1] - rawDemElev[rightAnchor]) / stepM < -0.08
        ) {
          rightAnchor++;
        }

        const span = rightAnchor - leftAnchor;
        if (span < minTunnelSamples || span > maxTunnelSamples) continue;

        const yL = rawDemElev[leftAnchor];
        const yR = rawDemElev[rightAnchor];
        const chordGrade = Math.abs(yR - yL) / (span * stepM);
        if (chordGrade > HEURISTIC_MAX_CHORD_GRADE) continue;

        let maxExcess = 0;
        let maxBelow = 0;
        let aboveCount = 0;
        for (let k = leftAnchor + 1; k < rightAnchor; k++) {
          const chord = yL + ((k - leftAnchor) / span) * (yR - yL);
          const diff = rawDemElev[k] - chord;
          if (diff > 0) aboveCount++;
          if (diff > maxExcess) maxExcess = diff;
          if (-diff > maxBelow) maxBelow = -diff;
        }

        if (
          maxExcess > HEURISTIC_TUNNEL_MIN_DEM_EXCESS_M &&
          aboveCount >= Math.floor((span - 1) * 0.5) &&
          maxBelow <= Math.max(6, maxExcess * 0.3)
        ) {
          if (maxExcess > bestExcess) {
            bestExcess = maxExcess;
            bestRight = rightAnchor;
          }
          if (rightAnchor + 2 < n && Math.abs(rawDemElev[rightAnchor + 2] - rawDemElev[rightAnchor]) / (2 * stepM) < 0.10) {
            break;
          }
        }
      }

      if (bestRight > leftAnchor) {
        let confirmed = true;
        if (hasOrig) {
          const oCheck = computeSpanOrigSmoothness(origElev!, leftAnchor, bestRight, stepM);
          // Reject if original GPX itself climbs over the mountain pass
          if (oCheck.valid && oCheck.maxSignedDev >= bestExcess * 0.45 && oCheck.maxSignedDev > HEURISTIC_ORIG_TUNNEL_CHORD_TOL_M) {
            confirmed = false;
          }
        }
        if (confirmed) {
          candidates.push({
            type: 'tunnel',
            startM: leftAnchor * stepM,
            endM: bestRight * stepM,
            source: 'heuristic',
          });
          i = bestRight + 1;
          continue;
        }
      }
    }

    i++;
  }

  // --------------------------------------------------------------------------
  // B2. DEM-vs-GPX Divergence Detectors (catches gentle viaduct dips >= 6m
  //     and smooth mountain ridge tunnels > 18m above GPX even without > 16% cliffs!)
  // --------------------------------------------------------------------------
  if (hasOrig) {
    // Build lightly smoothed (rawDemElev - origElev) residual curve
    const diff = new Float64Array(n);
    let validDiffCount = 0;
    for (let k = 0; k < n; k++) {
      if (Number.isFinite(rawDemElev[k]) && Number.isFinite(origElev![k])) {
        diff[k] = rawDemElev[k] - origElev![k];
        validDiffCount++;
      } else {
        diff[k] = 0;
      }
    }

    if (validDiffCount >= Math.floor(n * 0.8)) {
      const sDiff = applyLightMicroPolish(diff);

      // (1) Tunnel Ridge Divergence: find local peaks of sDiff where sDiff rises > 18m above portal shoulders
      const visitedTunnel = new Uint8Array(n);
      for (let p = 2; p < n - 2; p++) {
        if (visitedTunnel[p]) continue;
        // Local peak check (3-point)
        if (sDiff[p] < sDiff[p - 1] || sDiff[p] < sDiff[p + 1]) continue;

        // Expand left to find entry portal foot; stop once 40m of flat baseline is reached after descending >= 4m
        let leftBest = p;
        let leftMin = sDiff[p];
        let leftFlatRun = 0;
        const leftLimit = Math.max(0, p - maxTunnelSamples);
        for (let k = p - 1; k >= leftLimit; k--) {
          if (sDiff[k] < leftMin) {
            leftMin = sDiff[k];
            leftBest = k;
          } else if (sDiff[k] > leftMin + 6) {
            break;
          }
          if (sDiff[p] - leftMin >= 4 && Math.abs(sDiff[k] - sDiff[k + 1]) < 0.25) {
            leftFlatRun++;
            if (leftFlatRun >= 4) break;
          } else {
            leftFlatRun = 0;
          }
        }
        // Pull leftBest inward to where the rise actually begins (within 1.5m of leftMin)
        while (leftBest < p - 1 && sDiff[leftBest + 1] <= leftMin + 1.5) {
          leftBest++;
        }

        // Expand right symmetrically
        let rightBest = p;
        let rightMin = sDiff[p];
        let rightFlatRun = 0;
        const rightLimit = Math.min(n - 1, p + maxTunnelSamples);
        for (let k = p + 1; k <= rightLimit; k++) {
          if (sDiff[k] < rightMin) {
            rightMin = sDiff[k];
            rightBest = k;
          } else if (sDiff[k] > rightMin + 6) {
            break;
          }
          if (sDiff[p] - rightMin >= 4 && Math.abs(sDiff[k] - sDiff[k - 1]) < 0.25) {
            rightFlatRun++;
            if (rightFlatRun >= 4) break;
          } else {
            rightFlatRun = 0;
          }
        }
        while (rightBest > p + 1 && sDiff[rightBest - 1] <= rightMin + 1.5) {
          rightBest--;
        }

        const span = rightBest - leftBest;
        if (span < minTunnelSamples || span > maxTunnelSamples) continue;

        const chordDiffAtP =
          sDiff[leftBest] + ((p - leftBest) / span) * (sDiff[rightBest] - sDiff[leftBest]);
        const excessM = sDiff[p] - chordDiffAtP;
        if (excessM <= HEURISTIC_TUNNEL_MIN_GPX_EXCESS_M) continue;

        const demChordGrade =
          Math.abs(rawDemElev[rightBest] - rawDemElev[leftBest]) / (span * stepM);
        if (demChordGrade > HEURISTIC_MAX_CHORD_GRADE) continue;

        const oCheck = computeSpanOrigSmoothness(origElev!, leftBest, rightBest, stepM);
        if (
          !oCheck.valid ||
          oCheck.maxGrade > HEURISTIC_ORIG_MAX_GRADE ||
          oCheck.maxChordDev > HEURISTIC_ORIG_TUNNEL_CHORD_TOL_M
        ) {
          continue;
        }

        for (let k = leftBest; k <= rightBest; k++) visitedTunnel[k] = 1;
        candidates.push({
          type: 'tunnel',
          startM: leftBest * stepM,
          endM: rightBest * stepM,
          source: 'heuristic',
        });
      }

      // (2) Bridge Dip Divergence: find local troughs of sDiff where sDiff drops >= 6m below shoulders
      const visitedBridge = new Uint8Array(n);
      for (let v = 2; v < n - 2; v++) {
        if (visitedBridge[v]) continue;
        if (sDiff[v] > sDiff[v - 1] || sDiff[v] > sDiff[v + 1]) continue;

        let leftBest = v;
        let leftMax = sDiff[v];
        let leftFlatRun = 0;
        const leftLimit = Math.max(0, v - maxBridgeSamples);
        for (let k = v - 1; k >= leftLimit; k--) {
          if (sDiff[k] > leftMax) {
            leftMax = sDiff[k];
            leftBest = k;
          } else if (sDiff[k] < leftMax - 4) {
            break;
          }
          if (leftMax - sDiff[v] >= 4 && Math.abs(sDiff[k] - sDiff[k + 1]) < 0.25) {
            leftFlatRun++;
            if (leftFlatRun >= 4) break;
          } else {
            leftFlatRun = 0;
          }
        }
        while (leftBest < v - 1 && sDiff[leftBest + 1] >= leftMax - 1.0) {
          leftBest++;
        }

        let rightBest = v;
        let rightMax = sDiff[v];
        let rightFlatRun = 0;
        const rightLimit = Math.min(n - 1, v + maxBridgeSamples);
        for (let k = v + 1; k <= rightLimit; k++) {
          if (sDiff[k] > rightMax) {
            rightMax = sDiff[k];
            rightBest = k;
          } else if (sDiff[k] < rightMax - 4) {
            break;
          }
          if (rightMax - sDiff[v] >= 4 && Math.abs(sDiff[k] - sDiff[k - 1]) < 0.25) {
            rightFlatRun++;
            if (rightFlatRun >= 4) break;
          } else {
            rightFlatRun = 0;
          }
        }
        while (rightBest > v + 1 && sDiff[rightBest - 1] >= rightMax - 1.0) {
          rightBest--;
        }

        const span = rightBest - leftBest;
        if (span < minBridgeSamples || span > maxBridgeSamples) continue;

        const chordDiffAtV =
          sDiff[leftBest] + ((v - leftBest) / span) * (sDiff[rightBest] - sDiff[leftBest]);
        const dipM = chordDiffAtV - sDiff[v];
        if (dipM < HEURISTIC_BRIDGE_MIN_DIP_M) continue;

        const demChordGrade =
          Math.abs(rawDemElev[rightBest] - rawDemElev[leftBest]) / (span * stepM);
        if (demChordGrade > HEURISTIC_MAX_CHORD_GRADE) continue;

        const oCheck = computeSpanOrigSmoothness(origElev!, leftBest, rightBest, stepM);
        if (
          !oCheck.valid ||
          oCheck.maxGrade > HEURISTIC_ORIG_MAX_GRADE ||
          oCheck.maxChordDev > HEURISTIC_ORIG_BRIDGE_CHORD_TOL_M
        ) {
          continue;
        }

        for (let k = leftBest; k <= rightBest; k++) visitedBridge[k] = 1;
        candidates.push({
          type: 'bridge',
          startM: leftBest * stepM,
          endM: rightBest * stepM,
          source: 'heuristic',
        });
      }
    }
  }

  return mergeStructureSpans([], candidates);
}

/**
 * Merges OSM `brunnel` spans and heuristic spans cleanly.
 * OSM takes precedence whenever a heuristic span overlaps an OSM span (within 30m).
 */
export function mergeStructureSpans(
  osmSpans: ReadonlyArray<RouteStructureSpan>,
  heuristicSpans: ReadonlyArray<RouteStructureSpan>
): RouteStructureSpan[] {
  const mergeSameType = (list: ReadonlyArray<RouteStructureSpan>, gapM: number): RouteStructureSpan[] => {
    if (list.length === 0) return [];
    const sorted = [...list].sort((a, b) => a.startM - b.startM);
    const out: RouteStructureSpan[] = [{ ...sorted[0] }];
    for (let i = 1; i < sorted.length; i++) {
      const cur = sorted[i];
      const prev = out[out.length - 1];
      if (cur.type === prev.type && cur.startM <= prev.endM + gapM) {
        prev.endM = Math.max(prev.endM, cur.endM);
      } else {
        out.push({ ...cur });
      }
    }
    return out;
  };

  const mergedOsm = mergeSameType(osmSpans, OSM_MERGE_GAP_M);
  const mergedHeur = mergeSameType(heuristicSpans, 30);

  const combined: RouteStructureSpan[] = [...mergedOsm];
  const overlapPadM = 30;
  for (let i = 0; i < mergedHeur.length; i++) {
    const h = mergedHeur[i];
    const overlapsOsm = mergedOsm.some(
      (o) => h.startM <= o.endM + overlapPadM && h.endM >= o.startM - overlapPadM
    );
    if (!overlapsOsm) {
      combined.push(h);
    }
  }

  combined.sort((a, b) => a.startM - b.startM);
  return combined;
}

function medianOf3Neighbors(arr: Float64Array, idx: number): number {
  const n = arr.length;
  const a = arr[clamp(idx - 1, 0, n - 1)];
  const b = arr[clamp(idx, 0, n - 1)];
  const c = arr[clamp(idx + 1, 0, n - 1)];
  if ((a <= b && b <= c) || (c <= b && b <= a)) return b;
  if ((b <= a && a <= c) || (c <= a && a <= b)) return a;
  return c;
}

/**
 * Portal-to-portal flattening run BEFORE 300m LOESS smoothing.
 * For each detected `bridge` or `tunnel` span `[startM, endM]`:
 *  1. Pads anchor sampling `25m` outside each end (`[anchorStart, anchorEnd]`).
 *  2. Computes stable abutment/portal elevations via the median of a 3-sample (`±10m`)
 *     neighborhood at each anchor.
 *  3. Replaces every `10m` sample strictly inside `[anchorStart, anchorEnd]` with linear
 *     interpolation from `elevStart` to `elevEnd`.
 */
export function flattenStructureSpans(
  rawDemElev: Float64Array,
  spans: ReadonlyArray<RouteStructureSpan>,
  stepM = ROUTE_DEM_STEP_M
): Float64Array {
  const n = rawDemElev.length;
  const out = new Float64Array(rawDemElev);
  if (n < 3 || spans.length === 0 || stepM <= 0) return out;

  const totalDistM = (n - 1) * stepM;

  for (let s = 0; s < spans.length; s++) {
    const span = spans[s];
    const anchorStart = Math.max(0, span.startM - SPAN_PORTAL_ANCHOR_PAD_M);
    const anchorEnd = Math.min(totalDistM, span.endM + SPAN_PORTAL_ANCHOR_PAD_M);
    const iStart = clamp(Math.round(anchorStart / stepM), 0, n - 1);
    const iEnd = clamp(Math.round(anchorEnd / stepM), 0, n - 1);
    if (iEnd <= iStart + 1) continue;

    const elevStart = medianOf3Neighbors(out, iStart);
    const elevEnd = medianOf3Neighbors(out, iEnd);
    const spanSteps = iEnd - iStart;

    for (let i = iStart; i <= iEnd; i++) {
      const t = (i - iStart) / spanSteps;
      out[i] = elevStart + t * (elevEnd - elevStart);
    }

    // Smooth C1 transition ramps across ±30m around each portal so chord junctions never create harsh kinks
    const rampHalfSteps = Math.min(3, Math.max(1, Math.floor(spanSteps * 0.15)));
    for (const portalIdx of [iStart, iEnd]) {
      const lo = Math.max(1, portalIdx - rampHalfSteps);
      const hi = Math.min(n - 2, portalIdx + rampHalfSteps);
      for (let pass = 0; pass < 3; pass++) {
        let prev = out[lo - 1];
        for (let k = lo; k <= hi; k++) {
          const cur = out[k];
          const next = out[k + 1];
          out[k] = 0.25 * prev + 0.5 * cur + 0.25 * next;
          prev = cur;
        }
      }
    }
  }

  return out;
}

/**
 * Backwards-compatible wrapper that runs heuristic bridge/tunnel detection and portal-to-portal flattening.
 */
export function guardBridgeAndTunnelSpikes(
  rawDemElev: Float64Array,
  origElev: Float64Array | null,
  stepM = ROUTE_DEM_STEP_M
): Float64Array {
  const spans = detectHeuristicStructureSpans(rawDemElev, origElev, stepM);
  return flattenStructureSpans(rawDemElev, spans, stepM);
}

/**
 * Unifies Pass 2+ raw elevations onto Pass 1's canonical elevation across shared road
 * corridors (`|distB - distA| > 60m`, horizontal gap `<= 11.0m`, `|dot| > 0.5`) with a
 * smooth 30m cosine entry/exit ramp prior to 300m LOESS smoothing.
 */
export function syncSharedRoadElevations(
  distancesM: Float64Array,
  lats: Float64Array,
  lons: Float64Array,
  rawElevations: Float64Array,
  stepM = ROUTE_DEM_STEP_M
): Float64Array {
  const n = rawElevations.length;
  const out = new Float64Array(rawElevations);
  if (n < 10 || lats.length !== n || lons.length !== n || distancesM.length !== n) {
    return out;
  }

  let latSum = 0;
  let validCount = 0;
  for (let i = 0; i < n; i++) {
    if (isValidLatLon(lats[i], lons[i])) {
      latSum += lats[i];
      validCount++;
    }
  }
  if (validCount < 10) return out;

  const meanLat = latSum / validCount;
  const cosLat = Math.max(0.05, Math.cos((meanLat * Math.PI) / 180));
  const metersPerDegLat = 111194.92664455873;
  const lat0 = lats[0];
  const lon0 = lons[0];

  const px = new Float64Array(n);
  const pz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    px[i] = (lons[i] - lon0) * metersPerDegLat * cosLat;
    pz[i] = -(lats[i] - lat0) * metersPerDegLat;
  }

  const htx = new Float32Array(n);
  const htz = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const prev = Math.max(0, i - 1);
    const next = Math.min(n - 1, i + 1);
    const dx = px[next] - px[prev];
    const dz = pz[next] - pz[prev];
    const len = Math.hypot(dx, dz) || 1;
    htx[i] = dx / len;
    htz[i] = dz / len;
  }

  const cellM = 16.0;
  const invCell = 1 / cellM;
  const packCell = (cx: number, cz: number): number =>
    (cx + 131072) * 262144 + (cz + 131072);
  const grid = new Map<number, number[]>();

  for (let i = 0; i < n; i++) {
    const cx = Math.floor(px[i] * invCell);
    const cz = Math.floor(pz[i] * invCell);
    const key = packCell(cx, cz);
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(i);
  }

  const minCourseSepM = 60.0;
  const maxHorizDistSq = 11.0 * 11.0;
  const canonicalIdxArr = new Int32Array(n);
  canonicalIdxArr.fill(-1);

  for (let i = 0; i < n; i++) {
    const xi = px[i];
    const zi = pz[i];
    const di = distancesM[i];
    const txi = htx[i];
    const tzi = htz[i];
    const cx = Math.floor(xi * invCell);
    const cz = Math.floor(zi * invCell);

    let bestEarlierIdx = -1;
    let bestDistSq = maxHorizDistSq;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(packCell(cx + dx, cz + dz));
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const j = bucket[b];
          if (j >= i || di - distancesM[j] <= minCourseSepM) continue;
          const ddx = px[j] - xi;
          const ddz = pz[j] - zi;
          const dSq = ddx * ddx + ddz * ddz;
          if (dSq > bestDistSq) continue;

          const dot = txi * htx[j] + tzi * htz[j];
          if (Math.abs(dot) <= 0.5) continue;

          const cand = canonicalIdxArr[j] >= 0 ? canonicalIdxArr[j] : j;
          bestDistSq = dSq;
          bestEarlierIdx = cand;
        }
      }
    }

    canonicalIdxArr[i] = bestEarlierIdx;
  }

  // Project onto continuous canonical segment and blend with 30m cosine entry/exit ramp
  const rampSteps = Math.max(1, Math.round(30.0 / Math.max(1, stepM)));
  let sStart = 0;
  while (sStart < n) {
    if (canonicalIdxArr[sStart] < 0) {
      sStart++;
      continue;
    }
    let sEnd = sStart;
    while (sEnd + 1 < n && canonicalIdxArr[sEnd + 1] >= 0) {
      sEnd++;
    }
    if (sEnd - sStart + 1 >= 2) {
      const rampEntry = sStart > 1;
      const rampExit = sEnd < n - 2;
      for (let i = sStart; i <= sEnd; i++) {
        const hint = canonicalIdxArr[i];
        const k0 = Math.max(0, hint - 2);
        const k1 = Math.min(n - 2, hint + 2);
        let bestFIdx = hint;
        let bestSegDSq = Infinity;
        for (let k = k0; k <= k1; k++) {
          const ax = px[k];
          const az = pz[k];
          const segDx = px[k + 1] - ax;
          const segDz = pz[k + 1] - az;
          const segLenSq = segDx * segDx + segDz * segDz;
          let t = 0;
          if (segLenSq > 1e-8) {
            t = Math.max(0, Math.min(1, ((px[i] - ax) * segDx + (pz[i] - az) * segDz) / segLenSq));
          }
          const projX = ax + segDx * t;
          const projZ = az + segDz * t;
          const dSq = (px[i] - projX) ** 2 + (pz[i] - projZ) ** 2;
          if (dSq < bestSegDSq) {
            bestSegDSq = dSq;
            bestFIdx = k + t;
          }
        }

        const idxA = Math.max(0, Math.min(n - 1, Math.floor(bestFIdx)));
        const idxB = Math.min(n - 1, idxA + 1);
        const frac = bestFIdx - idxA;
        const canEle = rawElevations[idxA] * (1 - frac) + rawElevations[idxB] * frac;

        let weight = 1.0;
        if (rampEntry && i - sStart < rampSteps) {
          const u = (i - sStart + 1) / (rampSteps + 1);
          weight = Math.min(weight, 0.5 * (1 - Math.cos(Math.PI * u)));
        }
        if (rampExit && sEnd - i < rampSteps) {
          const u = (sEnd - i + 1) / (rampSteps + 1);
          weight = Math.min(weight, 0.5 * (1 - Math.cos(Math.PI * u)));
        }

        out[i] = rawElevations[i] + (canEle - rawElevations[i]) * weight;
      }
    }
    sStart = sEnd + 1;
  }

  return out;
}

/**
 * Computes cumulative elevation gain (D+) using a hysteresis deadband (default 2.5m)
 * so tiny vertical ripples do not inflate total climbing meters.
 */
export function computeElevationGainDeadband(
  elevations: ArrayLike<number>,
  deadbandM = ROUTE_DEM_GAIN_DEADBAND_M
): number {
  const n = elevations.length;
  if (n < 2) return 0;

  let gain = 0;
  let refEle = elevations[0];
  let highEle = refEle;
  let lowEle = refEle;
  let climbing = false;
  let descending = false;

  for (let i = 1; i < n; i++) {
    const e = elevations[i];
    if (!Number.isFinite(e)) continue;

    if (!climbing && !descending) {
      if (e - refEle >= deadbandM) {
        climbing = true;
        highEle = e;
      } else if (refEle - e >= deadbandM) {
        descending = true;
        lowEle = e;
      }
    } else if (climbing) {
      if (e > highEle) {
        highEle = e;
      } else if (highEle - e >= deadbandM) {
        gain += highEle - refEle;
        refEle = highEle;
        lowEle = e;
        climbing = false;
        descending = true;
      }
    } else if (descending) {
      if (e < lowEle) {
        lowEle = e;
      } else if (e - lowEle >= deadbandM) {
        refEle = lowEle;
        highEle = e;
        descending = false;
        climbing = true;
      }
    }
  }

  if (climbing && highEle > refEle) {
    gain += highEle - refEle;
  }

  return Math.max(0, gain);
}

function isValidLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -85.05 &&
    lat <= 85.05 &&
    lon >= -180 &&
    lon <= 180 &&
    !(Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
  );
}

/**
 * Extracts and uniformly resamples a route's real-world `(lat, lon)` path every `stepM` (10m)
 * by cumulative Haversine distance, plus the exact final endpoint.
 */
async function buildUniformGeoSamples(
  course: CourseRoute,
  stepM = ROUTE_DEM_STEP_M
): Promise<ResampledGeoTrack | null> {
  // 1. Prefer full GPX trackpoints (attached or resolvable from gpxUrl)
  let trackPoints: GpxTrackPoint[] | undefined =
    Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2
      ? course.gpxTrackPoints
      : undefined;

  if (!trackPoints && course.gpxUrl) {
    trackPoints = await resolveRouteGpxTrackPoints(course);
  }

  const rawCoords: Array<{ lat: number; lon: number; ele: number | null; distM: number }> = [];
  let hasFullGpxTrack = false;

  if (trackPoints && trackPoints.length >= 2) {
    hasFullGpxTrack = true;
    let cumM = 0;
    for (let i = 0; i < trackPoints.length; i++) {
      const pt = trackPoints[i];
      if (!isValidLatLon(pt.lat, pt.lon)) continue;
      if (rawCoords.length > 0) {
        const prev = rawCoords[rawCoords.length - 1];
        const segM = haversineDistanceMeters(prev.lat, prev.lon, pt.lat, pt.lon);
        cumM += Number.isFinite(segM) ? segM : 0;
      }
      rawCoords.push({
        lat: pt.lat,
        lon: pt.lon,
        ele: Number.isFinite(pt.ele) ? pt.ele : null,
        distM: cumM,
      });
    }
  } else if (Array.isArray(course.geoPoints) && course.geoPoints.length >= 2) {
    let cumM = 0;
    for (let i = 0; i < course.geoPoints.length; i++) {
      const pair = course.geoPoints[i];
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const lat = pair[0];
      const lon = pair[1];
      if (!isValidLatLon(lat, lon)) continue;
      if (rawCoords.length > 0) {
        const prev = rawCoords[rawCoords.length - 1];
        const segM = haversineDistanceMeters(prev.lat, prev.lon, lat, lon);
        cumM += Number.isFinite(segM) ? segM : 0;
      }
      rawCoords.push({ lat, lon, ele: null, distM: cumM });
    }
  }

  if (rawCoords.length < 2) return null;
  const geoTotalM = rawCoords[rawCoords.length - 1].distM;
  if (!Number.isFinite(geoTotalM) || geoTotalM < 50) return null;

  const targetTotalM =
    course.totalDistanceKm > 0 && Math.abs(course.totalDistanceKm * 1000 - geoTotalM) / geoTotalM < 0.15
      ? course.totalDistanceKm * 1000
      : geoTotalM;

  // Build uniform distance grid [0, stepM, 2*stepM, ..., targetTotalM]
  const distList: number[] = [];
  for (let d = 0; d < targetTotalM - 1e-3; d += stepM) {
    distList.push(d);
  }
  distList.push(targetTotalM);

  const count = distList.length;
  const distancesM = new Float64Array(count);
  const lats = new Float64Array(count);
  const lons = new Float64Array(count);
  const hasAnyOrigEle =
    rawCoords.some((c) => c.ele !== null) ||
    Boolean(course.gpxProfile?.points && course.gpxProfile.points.length >= 2);
  const origElevationsM = hasAnyOrigEle ? new Float64Array(count) : null;

  const profilePts = course.gpxProfile?.points;
  const sampleProfileEle = (distM: number): number => {
    if (!profilePts || profilePts.length < 2) return NaN;
    const distKm = distM / 1000;
    if (distKm <= profilePts[0].distanceKm) return profilePts[0].smoothedElevationM;
    const last = profilePts[profilePts.length - 1];
    if (distKm >= last.distanceKm) return last.smoothedElevationM;
    let lo = 0;
    let hi = profilePts.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (profilePts[mid].distanceKm <= distKm) lo = mid;
      else hi = mid;
    }
    const p0 = profilePts[lo];
    const p1 = profilePts[hi];
    const span = p1.distanceKm - p0.distanceKm;
    const t = span > 1e-6 ? clamp((distKm - p0.distanceKm) / span, 0, 1) : 0;
    return p0.smoothedElevationM + t * (p1.smoothedElevationM - p0.smoothedElevationM);
  };

  let srcIdx = 0;
  const scaleToGeo = geoTotalM / Math.max(1e-6, targetTotalM);
  for (let i = 0; i < count; i++) {
    const d = distList[i];
    distancesM[i] = d;
    const geoD = d * scaleToGeo;
    while (srcIdx < rawCoords.length - 2 && rawCoords[srcIdx + 1].distM < geoD) {
      srcIdx++;
    }
    const p0 = rawCoords[srcIdx];
    const p1 = rawCoords[srcIdx + 1];
    const span = p1.distM - p0.distM;
    const t = span > 1e-6 ? clamp((geoD - p0.distM) / span, 0, 1) : 0;
    lats[i] = p0.lat + t * (p1.lat - p0.lat);
    lons[i] = p0.lon + t * (p1.lon - p0.lon);

    if (origElevationsM) {
      if (p0.ele !== null && p1.ele !== null) {
        origElevationsM[i] = p0.ele + t * (p1.ele - p0.ele);
      } else {
        origElevationsM[i] = sampleProfileEle(d);
      }
    }
  }

  return {
    distancesM,
    lats,
    lons,
    origElevationsM,
    totalDistanceM: targetTotalM,
    hasFullGpxTrack,
    sourceTrackPoints: trackPoints,
  };
}

function interpolateGridAtDistance(
  distancesM: Float64Array,
  values: Float64Array,
  targetDistM: number
): number {
  const n = distancesM.length;
  if (n === 0) return 0;
  if (n === 1 || targetDistM <= distancesM[0]) return values[0];
  if (targetDistM >= distancesM[n - 1]) return values[n - 1];

  const step = n > 1 ? distancesM[1] - distancesM[0] : ROUTE_DEM_STEP_M;
  let lo = step > 0 ? clamp(Math.floor(targetDistM / step), 0, n - 2) : 0;
  while (lo > 0 && distancesM[lo] > targetDistM) lo--;
  while (lo < n - 2 && distancesM[lo + 1] < targetDistM) lo++;

  const d0 = distancesM[lo];
  const d1 = distancesM[lo + 1];
  const span = d1 - d0;
  const t = span > 1e-6 ? clamp((targetDistM - d0) / span, 0, 1) : 0;
  return values[lo] + t * (values[lo + 1] - values[lo]);
}

function interpolateIsolatedMissingSamples(values: Float64Array): boolean {
  const n = values.length;
  let firstValid = -1;
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(values[i])) {
      firstValid = i;
      break;
    }
  }
  if (firstValid < 0) return false;

  for (let i = 0; i < firstValid; i++) {
    values[i] = values[firstValid];
  }

  let prevValid = firstValid;
  for (let i = firstValid + 1; i < n; i++) {
    if (Number.isFinite(values[i])) {
      if (i - prevValid > 1) {
        const v0 = values[prevValid];
        const v1 = values[i];
        const span = i - prevValid;
        for (let k = prevValid + 1; k < i; k++) {
          values[k] = v0 + ((k - prevValid) / span) * (v1 - v0);
        }
      }
      prevValid = i;
    }
  }

  for (let i = prevValid + 1; i < n; i++) {
    values[i] = values[prevValid];
  }
  return true;
}

function loadRouteDemCache(
  storage: StorageLike | null,
  cacheKey: string,
  expectedLen: number
): {
  smoothed: Float64Array;
  raw: Float64Array | null;
  rawGainM: number;
  structureSpans: RouteStructureSpan[];
  brunnelSource: 'osm+heuristic' | 'heuristic';
} | null {
  if (!storage) return null;
  try {
    const rawJson = storage.getItem(ROUTE_DEM_CACHE_STORAGE_KEY);
    if (!rawJson) return null;
    const store = JSON.parse(rawJson) as Partial<CachedRouteDemStore>;
    if (store.v !== ROUTE_DEM_CACHE_VERSION || !Array.isArray(store.entries)) return null;
    const hit = store.entries.find((e) => e && e.k === cacheKey);
    if (!hit || typeof hit.elevB64 !== 'string') return null;
    const smoothed = decodeBase64ToFloat64Elevs(hit.elevB64, expectedLen);
    if (!smoothed) return null;
    const raw =
      typeof hit.rawB64 === 'string'
        ? decodeBase64ToFloat64Elevs(hit.rawB64, expectedLen)
        : null;
    return {
      smoothed,
      raw,
      rawGainM: Number.isFinite(hit.rawGainM) ? hit.rawGainM : 0,
      structureSpans: unpackStructureSpans(hit.spans),
      brunnelSource: hit.brunnelSource === 'osm+heuristic' ? 'osm+heuristic' : 'heuristic',
    };
  } catch {
    return null;
  }
}

function saveRouteDemCache(
  storage: StorageLike | null,
  cacheKey: string,
  stepM: number,
  totalM: number,
  rawGainM: number,
  smoothed: Float64Array,
  raw: Float64Array,
  structureSpans: ReadonlyArray<RouteStructureSpan>,
  brunnelSource: 'osm+heuristic' | 'heuristic'
): void {
  if (!storage) return;
  try {
    let entries: CachedRouteDemEntry[] = [];
    const existingJson = storage.getItem(ROUTE_DEM_CACHE_STORAGE_KEY);
    if (existingJson) {
      const parsed = JSON.parse(existingJson) as Partial<CachedRouteDemStore>;
      if (parsed.v === ROUTE_DEM_CACHE_VERSION && Array.isArray(parsed.entries)) {
        entries = parsed.entries.filter((e) => e && e.k !== cacheKey);
      }
    }

    const elevB64 = encodeFloat64ElevsToBase64(smoothed);
    const rawB64 = encodeFloat64ElevsToBase64(raw);
    if (!elevB64) return;

    entries.push({
      k: cacheKey,
      ts: Date.now(),
      stepM,
      totalM: Math.round(totalM),
      rawGainM: Math.round(rawGainM),
      elevB64,
      rawB64,
      spans: structureSpans.length > 0 ? packStructureSpans(structureSpans) : undefined,
      brunnelSource,
    });

    while (entries.length > ROUTE_DEM_CACHE_MAX_ENTRIES) {
      entries.shift();
    }

    while (entries.length > 0) {
      const serialized = JSON.stringify({
        v: ROUTE_DEM_CACHE_VERSION,
        entries,
      } satisfies CachedRouteDemStore);
      if (serialized.length <= ROUTE_DEM_CACHE_MAX_CHARS) {
        storage.setItem(ROUTE_DEM_CACHE_STORAGE_KEY, serialized);
        return;
      }
      if (entries[0].rawB64) {
        delete entries[0].rawB64;
      } else {
        entries.shift();
      }
    }
  } catch {
    // Non-fatal: cache write failure must never interrupt race launch
  }
}

/**
 * Rebuilds a `CourseRoute` with the DEM-aligned smoothed elevation curve and detected `structureSpans`
 * while preserving every sector ID, road surface (`cobbles`/`sterrato`/`tarmac`), banner, urbanZone,
 * feed station, and visual theme override.
 */
function applySmoothedElevationToCourse(
  course: CourseRoute,
  track: ResampledGeoTrack,
  smoothedElev: Float64Array,
  rawDemElev: Float64Array,
  structureSpans: ReadonlyArray<RouteStructureSpan>
): { updatedCourse: CourseRoute; smoothedGainM: number; maxGradePct: number } {
  const totalM = track.totalDistanceM;

  // 1. Rebuild gpxProfile at fine 10m resolution (25m if > 150km) so C1 spline interpolation has zero 25m/50m joints
  const existingStep = course.gpxProfile?.sampleStepMeters;
  const profileStepM =
    typeof existingStep === 'number' && existingStep >= 10 && existingStep <= 25
      ? existingStep
      : totalM > 150_000
      ? 25
      : 10;

  const profilePoints: Array<{
    distanceKm: number;
    rawElevationM: number;
    smoothedElevationM: number;
    gradient: number;
  }> = [];

  const gradHalfSpanM = 20; // 40m centered local tangent on the 300m-smoothed + grade-rate-clamped curve
  let globalMaxGrade = 0;

  for (let d = 0; d < totalM - 1e-3; d += profileStepM) {
    const smoothE = interpolateGridAtDistance(track.distancesM, smoothedElev, d);
    const rawE = interpolateGridAtDistance(track.distancesM, rawDemElev, d);
    const dLo = Math.max(0, d - gradHalfSpanM);
    const dHi = Math.min(totalM, d + gradHalfSpanM);
    const eLo = interpolateGridAtDistance(track.distancesM, smoothedElev, dLo);
    const eHi = interpolateGridAtDistance(track.distancesM, smoothedElev, dHi);
    const rawG = dHi > dLo ? (eHi - eLo) / (dHi - dLo) : 0;
    const clampedG = clamp(rawG, -0.20, 0.22);
    if (clampedG > globalMaxGrade) globalMaxGrade = clampedG;

    profilePoints.push({
      distanceKm: Math.round((d / 1000) * 10000) / 10000,
      rawElevationM: Math.round(rawE * 10) / 10,
      smoothedElevationM: Math.round(smoothE * 100) / 100,
      gradient: Math.round(clampedG * 10000) / 10000,
    });
  }

  // Exact finish endpoint
  {
    const d = totalM;
    const smoothE = smoothedElev[smoothedElev.length - 1];
    const rawE = rawDemElev[rawDemElev.length - 1];
    const dLo = Math.max(0, d - gradHalfSpanM);
    const eLo = interpolateGridAtDistance(track.distancesM, smoothedElev, dLo);
    const rawG = d > dLo ? (smoothE - eLo) / (d - dLo) : 0;
    const clampedG = clamp(rawG, -0.20, 0.22);
    if (clampedG > globalMaxGrade) globalMaxGrade = clampedG;

    profilePoints.push({
      distanceKm: Math.round((d / 1000) * 10000) / 10000,
      rawElevationM: Math.round(rawE * 10) / 10,
      smoothedElevationM: Math.round(smoothE * 100) / 100,
      gradient: Math.round(clampedG * 10000) / 10000,
    });
  }

  // 2. Update sector avgGradient and maxGradient while preserving ALL sector metadata
  const updatedSectors: CourseSector[] = course.sectors.map((sector) => {
    const startM = clamp(sector.startKm * 1000, 0, totalM);
    const endM = clamp(sector.endKm * 1000, startM, totalM);
    const spanM = endM - startM;
    if (spanM <= 1) return sector;

    const startE = interpolateGridAtDistance(track.distancesM, smoothedElev, startM);
    const endE = interpolateGridAtDistance(track.distancesM, smoothedElev, endM);
    const avgGradient = clamp((endE - startE) / spanM, -0.20, 0.22);

    let sectorMaxGrade = Math.max(0, avgGradient);
    const sampleInterval = 25;
    for (let d = startM; d <= endM; d += sampleInterval) {
      const dLo = Math.max(0, d - gradHalfSpanM);
      const dHi = Math.min(totalM, d + gradHalfSpanM);
      if (dHi <= dLo) continue;
      const eLo = interpolateGridAtDistance(track.distancesM, smoothedElev, dLo);
      const eHi = interpolateGridAtDistance(track.distancesM, smoothedElev, dHi);
      const g = clamp((eHi - eLo) / (dHi - dLo), -0.20, 0.22);
      if (g > sectorMaxGrade) sectorMaxGrade = g;
    }

    return {
      ...sector,
      avgGradient: Math.round(avgGradient * 10000) / 10000,
      maxGradient: Math.round(sectorMaxGrade * 10000) / 10000,
    };
  });

  // 3. Map smoothed elevation back onto gpxTrackPoints (preserving lat, lon, cumulativeDistanceMeters)
  let updatedTrackPoints: GpxTrackPoint[] | undefined = course.gpxTrackPoints;
  if (track.sourceTrackPoints && track.sourceTrackPoints.length >= 2) {
    const src = track.sourceTrackPoints;
    const srcEndM = src[src.length - 1].cumulativeDistanceMeters || totalM;
    const distScale = srcEndM > 1e-3 ? totalM / srcEndM : 1;
    updatedTrackPoints = src.map((pt) => {
      const mappedDistM = clamp(pt.cumulativeDistanceMeters * distScale, 0, totalM);
      const newEle = interpolateGridAtDistance(track.distancesM, smoothedElev, mappedDistM);
      return {
        ...pt,
        ele: Math.round(newEle * 10) / 10,
      };
    });
  }

  // 4. Recompute D+ (2.5m deadband), maxGradient, and finishElevationM
  const smoothedGainM = Math.round(
    computeElevationGainDeadband(smoothedElev, ROUTE_DEM_GAIN_DEADBAND_M)
  );
  const finishElevationM = Math.round(smoothedElev[smoothedElev.length - 1]);
  const maxGradient = Math.round(Math.max(0, globalMaxGrade) * 10000) / 10000;

  const updatedCourse: CourseRoute = {
    ...course,
    totalAscentMeters: smoothedGainM,
    maxGradient,
    finishElevationM,
    sectors: updatedSectors,
    ...(updatedTrackPoints ? { gpxTrackPoints: updatedTrackPoints } : {}),
    gpxProfile: {
      smoothingWindowMeters: ROUTE_ELEV_SMOOTHING_WINDOW_M,
      sampleStepMeters: profileStepM,
      points: profilePoints,
    },
    structureSpans: structureSpans.length > 0 ? [...structureSpans] : [],
  };

  return {
    updatedCourse,
    smoothedGainM,
    maxGradePct: Math.round(maxGradient * 1000) / 10,
  };
}

function countStructureSpans(spans: ReadonlyArray<RouteStructureSpan>): {
  bridgesFlattened: number;
  tunnelsFlattened: number;
} {
  let bridgesFlattened = 0;
  let tunnelsFlattened = 0;
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].type === 'bridge') bridgesFlattened++;
    else if (spans[i].type === 'tunnel') tunnelsFlattened++;
  }
  return { bridgesFlattened, tunnelsFlattened };
}

async function alignSingleLapRouteElevationWithDem(
  course: CourseRoute,
  options: AlignRouteElevationOptions
): Promise<CourseRoute> {
  const signal = options.signal;
  const demCache = options.demCache ?? sharedTerrariumDem;
  const osmCache = options.osmTileCache ?? sharedOpenFreeMapTiles;
  const storage = options.storage === undefined ? appHeavyStorage : options.storage;

  if (signal?.aborted) return course;

  // Step A: Uniform 10m distance resampling (Skip Guard if no valid geo coordinates)
  const track = await buildUniformGeoSamples(course, ROUTE_DEM_STEP_M);
  if (!track || signal?.aborted) {
    return course;
  }

  const useAuthoredGpx =
    options.preferDemOverGpx === true ? false : hasValidAuthoredElevation(track.origElevationsM);

  const sampleCoords: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < track.lats.length; i++) {
    sampleCoords.push({ lat: track.lats[i], lon: track.lons[i] });
  }
  const cacheModeSuffix = options.preferDemOverGpx === true ? ':dem' : '';
  const cacheKey = computeRouteDemCacheKey(`${course.id}${cacheModeSuffix}`, sampleCoords);

  // Instant IndexedDB cache check (~1ms, zero network requests)
  if (!options.skipCache) {
    const cached = loadRouteDemCache(storage, cacheKey, track.distancesM.length);
    if (cached) {
      options.onProgress?.(100);
      const rawForProfile = cached.raw ?? cached.smoothed;
      const { updatedCourse, smoothedGainM, maxGradePct } = applySmoothedElevationToCourse(
        course,
        track,
        cached.smoothed,
        rawForProfile,
        cached.structureSpans
      );
      if (!options.silent) {
        const { bridgesFlattened, tunnelsFlattened } = countStructureSpans(cached.structureSpans);
        console.info('[RouteDEM]', {
          courseName: course.name,
          source: 'cache',
          windowM: ROUTE_ELEV_SMOOTHING_WINDOW_M,
          rawGainM: cached.rawGainM,
          smoothedGainM,
          maxGradePct,
          bridgesFlattened,
          tunnelsFlattened,
          brunnelSource: cached.brunnelSource,
        });
      }
      return updatedCourse;
    }
  }

  options.onProgress?.(10);

  const osmFetchPromise: Promise<{ segments: OsmBrunnelSegment[]; usedOsm: boolean }> =
    options.osmBrunnelSegments !== undefined
      ? Promise.resolve({ segments: [...options.osmBrunnelSegments], usedOsm: true })
      : options.skipOsmFetch
      ? Promise.resolve({ segments: [], usedOsm: false })
      : fetchOsmBrunnelSegmentsForTrack(track.lats, track.lons, osmCache, signal)
          .then((res) => ({ segments: res.segments, usedOsm: res.tilesLoaded > 0 }))
          .catch(() => ({ segments: [], usedOsm: false }));

  const n = track.distancesM.length;
  let baseElev: Float64Array;
  let osmResult: { segments: OsmBrunnelSegment[]; usedOsm: boolean };

  if (useAuthoredGpx && track.origElevationsM) {
    // Prefer original GPX/authored elevation when available
    baseElev = new Float64Array(track.origElevationsM);
    if (!interpolateIsolatedMissingSamples(baseElev)) {
      return course;
    }
    osmResult = await osmFetchPromise;
    if (signal?.aborted) {
      return course;
    }
    options.onProgress?.(88);
  } else {
    // Fallback to AWS Terrarium Z=12 DEM when authored GPX elevation is missing or preferDemOverGpx is true
    const tileCoordMap = new Map<string, TerrariumTileCoord>();
    for (let i = 0; i < track.lats.length; i++) {
      const { tx, ty } = latLonToTilePixel(track.lats[i], track.lons[i], TERRARIUM_DEFAULT_ZOOM);
      const key = `${TERRARIUM_DEFAULT_ZOOM}/${tx}/${ty}`;
      if (!tileCoordMap.has(key)) {
        tileCoordMap.set(key, { z: TERRARIUM_DEFAULT_ZOOM, x: tx, y: ty });
      }
    }
    const tileCoords = Array.from(tileCoordMap.values());

    const demFetchPromise = demCache.prefetchTiles(tileCoords, {
      signal,
      maxConcurrent: TERRARIUM_MAX_CONCURRENT,
      timeoutMs: TERRARIUM_TILE_TIMEOUT_MS,
      maxRetries: 1,
      retryDelayMs: 200,
      onProgress: (done, total) => {
        const pct = total > 0 ? Math.min(82, Math.round(10 + (done / total) * 72)) : 82;
        options.onProgress?.(pct);
      },
    });

    const [fetchResult, fetchedOsm] = await Promise.all([demFetchPromise, osmFetchPromise]);
    osmResult = fetchedOsm;

    if (fetchResult.cancelled || signal?.aborted) {
      return course;
    }

    const failureRatio =
      fetchResult.requested > 0 ? fetchResult.failed / fetchResult.requested : 1;
    if (fetchResult.loaded === 0 || failureRatio > MAX_ALLOWED_TILE_FAILURE_RATIO) {
      if (!options.silent) {
        console.info('[RouteDEM]', {
          courseName: course.name,
          source: 'fallback',
          windowM: ROUTE_ELEV_SMOOTHING_WINDOW_M,
          rawGainM: course.totalAscentMeters,
          smoothedGainM: course.totalAscentMeters,
          maxGradePct: Math.round((course.maxGradient || 0) * 1000) / 10,
          bridgesFlattened: 0,
          tunnelsFlattened: 0,
          brunnelSource: 'osm+heuristic',
        });
      }
      options.onProgress?.(100);
      return course;
    }

    baseElev = new Float64Array(n);
    let validSamples = 0;
    for (let i = 0; i < n; i++) {
      const sample = demCache.sampleElevation(
        track.lats[i],
        track.lons[i],
        TERRARIUM_DEFAULT_ZOOM
      );
      if (sample !== null && Number.isFinite(sample)) {
        baseElev[i] = sample;
        validSamples++;
      } else {
        baseElev[i] = NaN;
      }
    }

    if (validSamples < n * (1 - MAX_ALLOWED_TILE_FAILURE_RATIO)) {
      if (!options.silent) {
        console.info('[RouteDEM]', {
          courseName: course.name,
          source: 'fallback',
          windowM: ROUTE_ELEV_SMOOTHING_WINDOW_M,
          rawGainM: course.totalAscentMeters,
          smoothedGainM: course.totalAscentMeters,
          maxGradePct: Math.round((course.maxGradient || 0) * 1000) / 10,
          bridgesFlattened: 0,
          tunnelsFlattened: 0,
          brunnelSource: 'osm+heuristic',
        });
      }
      options.onProgress?.(100);
      return course;
    }

    if (!interpolateIsolatedMissingSamples(baseElev)) {
      return course;
    }
    options.onProgress?.(88);
  }

  const rawGainM = Math.round(computeElevationGainDeadband(baseElev, ROUTE_DEM_GAIN_DEADBAND_M));

  // Step C: Verified OpenFreeMap OSM `brunnel` (`bridge` | `tunnel`) detection ONLY (no heuristic valley flattening)
  const osmSpans =
    osmResult.segments.length > 0
      ? matchOsmBrunnelSegmentsToRoute(
          track.distancesM,
          track.lats,
          track.lons,
          baseElev,
          osmResult.segments,
          ROUTE_DEM_STEP_M
        )
      : [];
  const structureSpans = mergeStructureSpans(osmSpans, []);
  const brunnelSource: 'osm+heuristic' | 'heuristic' = 'osm+heuristic';

  // Step D: Portal-to-Portal Flattening with smooth C1 transition ramps BEFORE 300m smoothing
  const flattenedElev = flattenStructureSpans(baseElev, structureSpans, ROUTE_DEM_STEP_M);

  // Step D2: Sync shared-road (out-and-back / repeated circuit) elevations onto Pass 1 before 300m LOESS
  const syncedElev = syncSharedRoadElevations(
    track.distancesM,
    track.lats,
    track.lons,
    flattenedElev,
    ROUTE_DEM_STEP_M
  );
  options.onProgress?.(93);

  // Step E: 300m Tricube smoothing + micro-polish + vertical-curve grade-rate clamping
  const loessElev = smoothElevationLoess300m(
    syncedElev,
    ROUTE_DEM_STEP_M,
    ROUTE_ELEV_SMOOTHING_WINDOW_M
  );
  const smoothedElev = smoothGradeTransitions(
    applyLightMicroPolish(loessElev),
    ROUTE_DEM_STEP_M,
    MAX_GRADE_DELTA_PER_10M
  );
  options.onProgress?.(97);

  // Step F: Rebuild CourseRoute elevation fields & cache compactly in IndexedDB
  const { updatedCourse, smoothedGainM, maxGradePct } = applySmoothedElevationToCourse(
    course,
    track,
    smoothedElev,
    baseElev,
    structureSpans
  );

  if (!options.skipCache) {
    saveRouteDemCache(
      storage,
      cacheKey,
      ROUTE_DEM_STEP_M,
      track.totalDistanceM,
      rawGainM,
      smoothedElev,
      baseElev,
      structureSpans,
      brunnelSource
    );
  }

  options.onProgress?.(100);

  if (!options.silent) {
    const { bridgesFlattened, tunnelsFlattened } = countStructureSpans(structureSpans);
    console.info('[RouteDEM]', {
      courseName: course.name,
      source: useAuthoredGpx ? 'gpx-authored' : 'terrarium-z12',
      windowM: ROUTE_ELEV_SMOOTHING_WINDOW_M,
      rawGainM,
      smoothedGainM,
      maxGradePct,
      bridgesFlattened,
      tunnelsFlattened,
      brunnelSource,
    });
  }

  return updatedCourse;
}

/**
 * Replaces a real-geo route's elevation in memory with exact AWS Terrarium Z=12 DEM elevations,
 * flattens detected bridges and tunnels (OpenFreeMap OSM `brunnel` + DEM/GPX geometric fallback),
 * and smooths via a distance-domain 300m Tricube LOESS (degree-2 local quadratic) filter.
 *
 * - Never mutates source `.gpx` / `.json` files or the input `CourseRoute` object.
 * - Skips synthetic / non-geo courses cleanly.
 * - Falls back gracefully to the original `course` if offline or if `>15%` of DEM tiles fail.
 * - Persists smoothed profiles and detected structure spans in IndexedDB (`appHeavyStorage`).
 */
export async function alignRouteElevationWithDem(
  course: CourseRoute,
  options: AlignRouteElevationOptions = {}
): Promise<CourseRoute> {
  if (!course) return course;

  try {
    // Handle multi-lap courses by aligning Lap 1 cleanly and rebuilding identical laps
    if (
      typeof course.lapCount === 'number' &&
      course.lapCount > 1 &&
      typeof course.singleLapDistanceKm === 'number' &&
      course.singleLapDistanceKm > 0
    ) {
      const singleLap = extractSingleLapRoute(course);
      const alignedLap = await alignSingleLapRouteElevationWithDem(singleLap, options);
      if (alignedLap === singleLap) {
        return course;
      }
      return buildMultiLapRoute(alignedLap, course.lapCount);
    }

    return await alignSingleLapRouteElevationWithDem(course, options);
  } catch {
    // Never block race launch on unexpected DEM errors
    return course;
  }
}
