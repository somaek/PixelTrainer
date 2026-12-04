/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  FarTerrainBand,
  FarTerrainProfile,
  MidLandCover,
  MidTerrainBand,
  RouteTheme,
  SceneryBiomeId,
} from './types.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';
import {
  extractGeoPointsSpine,
  haversineDistanceMeters,
  resolveRouteGpxTrackPoints,
} from './gpxParser.ts';

export { extractGeoPointsSpine };

export const FAR_TERRAIN_CACHE_KEY = 'velopixel_far_terrain_cache_v1';
export const FAR_TERRAIN_PROFILE_VERSION = 3;
export const WING_PADDING_M = 25000;
export const MID_WING_PADDING_M = 2000;
export const DEFAULT_FAR_TERRAIN_STEP_M = 250;
export const DEFAULT_MID_TERRAIN_STEP_M = 125;
export const DEFAULT_MACRO_BEARING_WINDOW_M = 4000;
const TILE_SIZE_PX = 256;
const EARTH_RADIUS_KM = 6371.0088;
const MAX_CACHED_PROFILES = 40;
const CACHE_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

export interface FarTerrainBandConfig {
  offsetKm: number;
  zoom: number;
}

/**
 * 4 horizon depth bands ordered farthest -> nearest.
 * Uses Z=10 for 28 km & 14 km and Z=11 for 6 km & 2.5 km to keep total tile requests tiny (~10–25 tiles/route).
 */
export const FAR_TERRAIN_BAND_CONFIGS: readonly FarTerrainBandConfig[] = [
  { offsetKm: 28, zoom: 10 },
  { offsetKm: 14, zoom: 10 },
  { offsetKm: 6, zoom: 11 },
  { offsetKm: 2.5, zoom: 11 },
];

/**
 * 3 elevation-informed midground bands ordered farthest -> nearest (1.1 km, 0.45 km, 0.15 km) at Z=12.
 */
export const MID_TERRAIN_BAND_CONFIGS: readonly FarTerrainBandConfig[] = [
  { offsetKm: 1.1, zoom: 12 },
  { offsetKm: 0.45, zoom: 12 },
  { offsetKm: 0.15, zoom: 12 },
];

export type TileKind = 'elevation' | 'satellite';

export type TilePixelLoader = (
  kind: TileKind,
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal
) => Promise<Uint8ClampedArray | null>;

export interface FarTerrainSampleOptions {
  sampleStepM?: number;
  midSampleStepM?: number;
  macroWindowM?: number;
  wingPaddingM?: number;
  midWingPaddingM?: number;
  theme?: RouteTheme | SceneryBiomeId | string;
  timeoutMs?: number;
  perTileTimeoutMs?: number;
  maxConcurrency?: number;
  /** Optional custom tile pixel loader (primarily for deterministic testing) */
  tileLoader?: TilePixelLoader;
}

export interface EnsureFarTerrainOptions extends FarTerrainSampleOptions {
  storage?: StorageLike | null;
  /** Optional callback invoked when a fresh or cached profile resolves */
  onResolved?: (profile: FarTerrainProfile) => void;
  /** If true, skips cache lookup and resamples tiles */
  forceRefresh?: boolean;
}

export interface TilePixelCoord {
  z: number;
  x: number;
  y: number;
  px: number;
  py: number;
}

export interface TrackCoordLike {
  lat: number;
  lon: number;
  cumulativeDistanceMeters?: number;
  distanceKm?: number;
}

interface CachedFarTerrainEntry {
  profile: FarTerrainProfile;
  ts: number;
}

const inFlightByKey = new Map<string, Promise<FarTerrainProfile | null>>();

// ==========================================
// 1. Spherical Geometry & Switchback-Safe Macro-Bearings
// ==========================================

/**
 * Computes initial great-circle bearing in radians (0 = North, +PI/2 = East).
 */
export function computeBearingRad(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number
): number {
  const toRad = Math.PI / 180;
  const phi1 = lat1Deg * toRad;
  const phi2 = lat2Deg * toRad;
  const dLambda = (lon2Deg - lon1Deg) * toRad;

  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return Math.atan2(y, x);
}

/**
 * Computes destination [lat, lon] moving `distanceKm` along `bearingRad` from origin.
 */
export function destinationLatLon(
  latDeg: number,
  lonDeg: number,
  bearingRad: number,
  distanceKm: number
): [number, number] {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const phi1 = latDeg * toRad;
  const lambda1 = lonDeg * toRad;
  const angularDist = distanceKm / EARTH_RADIUS_KM;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinPhi2 = sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(bearingRad);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(bearingRad) * sinD * cosPhi1;
  const x = cosD - sinPhi1 * Math.sin(phi2);
  let lambda2 = lambda1 + Math.atan2(y, x);

  // Normalize longitude to [-PI, PI]
  lambda2 = ((lambda2 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;

  return [phi2 * toDeg, lambda2 * toDeg];
}

/**
 * Computes heavily smoothed switchback-safe macro-bearings (radians) along a geo-spine
 * using a sliding ~4 km chord window plus circular Gaussian smoothing so hairpin switchbacks
 * never cause the distant horizon to spin or flip sides.
 */
export function computeSmoothedMacroBearings(
  geoPoints: ReadonlyArray<[number, number]>,
  sampleStepM: number = DEFAULT_FAR_TERRAIN_STEP_M,
  windowMeters: number = DEFAULT_MACRO_BEARING_WINDOW_M
): number[] {
  const n = geoPoints.length;
  if (n === 0) return [];
  if (n === 1) return [0];

  const stepM = Math.max(25, sampleStepM);
  const halfWindowSamples = Math.max(1, Math.round((windowMeters * 0.5) / stepM));

  // Compute overall route fallback bearing for degenerate micro-chords
  const globalDistM = haversineDistanceMeters(
    geoPoints[0][0],
    geoPoints[0][1],
    geoPoints[n - 1][0],
    geoPoints[n - 1][1]
  );
  let fallbackBearing =
    globalDistM > 5
      ? computeBearingRad(geoPoints[0][0], geoPoints[0][1], geoPoints[n - 1][0], geoPoints[n - 1][1])
      : 0;

  if (globalDistM <= 5) {
    // Closed loop fallback: pick bearing from start to farthest quarter-point
    const quarterIdx = Math.max(1, Math.min(n - 1, Math.floor(n * 0.25)));
    if (
      haversineDistanceMeters(
        geoPoints[0][0],
        geoPoints[0][1],
        geoPoints[quarterIdx][0],
        geoPoints[quarterIdx][1]
      ) > 5
    ) {
      fallbackBearing = computeBearingRad(
        geoPoints[0][0],
        geoPoints[0][1],
        geoPoints[quarterIdx][0],
        geoPoints[quarterIdx][1]
      );
    }
  }

  // Pass 1: Macro-chord bearing across ±(windowMeters/2) (e.g. 4 km span)
  const chordBearings = new Array<number>(n);
  let lastValidBearing = fallbackBearing;

  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - halfWindowSamples);
    const i1 = Math.min(n - 1, i + halfWindowSamples);
    const p0 = geoPoints[i0];
    const p1 = geoPoints[i1];
    const chordDistM = haversineDistanceMeters(p0[0], p0[1], p1[0], p1[1]);

    if (chordDistM >= 20) {
      const b = computeBearingRad(p0[0], p0[1], p1[0], p1[1]);
      chordBearings[i] = b;
      lastValidBearing = b;
    } else {
      // Degenerate tight loop inside window: expand search slightly before falling back
      let found: number | null = null;
      const maxSearch = Math.min(n - 1, halfWindowSamples * 2);
      for (let r = halfWindowSamples + 1; r <= maxSearch; r++) {
        const a = geoPoints[Math.max(0, i - r)];
        const bPt = geoPoints[Math.min(n - 1, i + r)];
        if (haversineDistanceMeters(a[0], a[1], bPt[0], bPt[1]) >= 20) {
          found = computeBearingRad(a[0], a[1], bPt[0], bPt[1]);
          break;
        }
      }
      chordBearings[i] = found !== null ? found : lastValidBearing;
      if (found !== null) lastValidBearing = found;
    }
  }

  // Pass 2: Circular Gaussian smoothing over ±(windowMeters/4) to remove any remaining jitter
  const smoothRadius = Math.max(1, Math.round(halfWindowSamples * 0.5));
  const sigma = Math.max(1, smoothRadius * 0.55);
  const smoothed = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    let sumSin = 0;
    let sumCos = 0;
    const start = Math.max(0, i - smoothRadius);
    const end = Math.min(n - 1, i + smoothRadius);
    for (let j = start; j <= end; j++) {
      const d = j - i;
      const w = Math.exp(-0.5 * (d / sigma) * (d / sigma));
      sumSin += Math.sin(chordBearings[j]) * w;
      sumCos += Math.cos(chordBearings[j]) * w;
    }
    smoothed[i] =
      Math.abs(sumSin) < 1e-9 && Math.abs(sumCos) < 1e-9
        ? chordBearings[i]
        : Math.atan2(sumSin, sumCos);
  }

  return smoothed;
}

// ==========================================
// 2. Slippy Tile Math & Pixel Decoding
// ==========================================

/**
 * Converts WGS84 lat/lon to Web Mercator slippy tile coordinates (x, y) and pixel (px, py) in [0..255].
 */
export function latLonToTilePixel(latDeg: number, lonDeg: number, z: number): TilePixelCoord {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, latDeg));
  const n = Math.pow(2, z);

  const xFloat = ((lonDeg + 180) / 360) * n;
  const latRad = (clampedLat * Math.PI) / 180;
  const yFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const txRaw = Math.floor(xFloat);
  const tx = ((txRaw % n) + n) % n;
  const ty = Math.max(0, Math.min(n - 1, Math.floor(yFloat)));

  const px = Math.max(0, Math.min(TILE_SIZE_PX - 1, Math.floor((xFloat - txRaw) * TILE_SIZE_PX)));
  const py = Math.max(
    0,
    Math.min(TILE_SIZE_PX - 1, Math.floor((yFloat - Math.floor(yFloat)) * TILE_SIZE_PX))
  );

  return { z, x: tx, y: ty, px, py };
}

export function buildTerrariumTileUrl(z: number, x: number, y: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
}

/**
 * Note Esri World Imagery uses `{z}/{y}/{x}` tile order.
 */
export function buildEsriImageryTileUrl(z: number, x: number, y: number): string {
  return `https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
}

/**
 * Decodes AWS Terrarium RGB triplet into elevation in meters above sea level:
 * `(R * 256) + G + (B / 256) - 32768`.
 */
export function decodeTerrariumElevationM(r: number, g: number, b: number): number {
  const ele = r * 256 + g + b / 256 - 32768;
  if (!Number.isFinite(ele) || ele < -500 || ele > 9000) {
    return Number.NaN;
  }
  return ele;
}

/**
 * Averages a 3x3 pixel kernel centered at (px, py) on a 256x256 RGBA tile buffer
 * to suppress isolated road/roof noise.
 */
export function sampleRgb3x3Kernel(
  rgba: Uint8ClampedArray,
  px: number,
  py: number
): [number, number, number] | null {
  if (!rgba || rgba.length < TILE_SIZE_PX * TILE_SIZE_PX * 4) return null;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;

  for (let dy = -1; dy <= 1; dy++) {
    const cy = Math.max(0, Math.min(TILE_SIZE_PX - 1, py + dy));
    for (let dx = -1; dx <= 1; dx++) {
      const cx = Math.max(0, Math.min(TILE_SIZE_PX - 1, px + dx));
      const off = (cy * TILE_SIZE_PX + cx) * 4;
      const a = rgba[off + 3];
      if (a < 16) continue;
      rSum += rgba[off];
      gSum += rgba[off + 1];
      bSum += rgba[off + 2];
      count++;
    }
  }

  if (count === 0) return null;
  return [
    Math.round(rSum / count),
    Math.round(gSum / count),
    Math.round(bSum / count),
  ];
}

/**
 * Quantizes an RGB triplet gently onto an 8-step 16-bit palette grid and returns `#rrggbb`.
 */
export function quantizeHexColor(r: number, g: number, b: number): string {
  const q = (v: number): string => {
    const clamped = Math.max(0, Math.min(255, Math.round(v / 8) * 8));
    return clamped.toString(16).padStart(2, '0');
  };
  return `#${q(r)}${q(g)}${q(b)}`;
}

/**
 * Flags water when elevation is <= 2m and satellite RGB is blue-dominant,
 * or for inland flat lakes with a strong blue ratio.
 */
export function detectWaterSample(
  elevationM: number,
  rgb: [number, number, number] | null,
  isLocallyFlat: boolean = false
): boolean {
  if (!Number.isFinite(elevationM) || !rgb) return false;
  const [r, g, b] = rgb;

  // Coastal / ocean water: elevation <= 2m and blue-dominant pixel
  if (elevationM <= 2) {
    const isBlueDominant =
      (b >= r + 10 && b >= g + 3 && b >= 36) ||
      (b > r * 1.15 && b >= g - 4 && b >= 45) ||
      (b >= r + 6 && b >= g && r < 65 && g < 85 && b >= 30);
    if (isBlueDominant) return true;
  }

  // Inland flat lake: locally flat water surface with strong blue ratio
  if (isLocallyFlat && elevationM > 2) {
    const strongBlue =
      b >= r + 24 &&
      b >= g + 10 &&
      b >= 64 &&
      b / Math.max(1, r) >= 1.32 &&
      b / Math.max(1, g) >= 1.12;
    if (strongBlue) return true;
  }

  return false;
}

/**
 * Linearly interpolates NaN elevation gaps from valid neighboring samples
 * (clamping edge NaNs to the nearest valid sample). Returns null if all samples are NaN.
 */
export function interpolateMissingElevations(values: ReadonlyArray<number>): number[] | null {
  const n = values.length;
  if (n === 0) return null;

  const out = new Array<number>(n);
  let firstValid = -1;
  let lastValid = -1;

  for (let i = 0; i < n; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (firstValid === -1) firstValid = i;
      lastValid = i;
      out[i] = v;
    } else {
      out[i] = Number.NaN;
    }
  }

  if (firstValid === -1) {
    // All elevation samples missing — never fabricate 0m ocean!
    return null;
  }

  // Clamp leading missing samples to first valid elevation
  for (let i = 0; i < firstValid; i++) {
    out[i] = out[firstValid];
  }
  // Clamp trailing missing samples to last valid elevation
  for (let i = lastValid + 1; i < n; i++) {
    out[i] = out[lastValid];
  }

  // Linearly interpolate any interior NaN spans
  let left = firstValid;
  while (left < lastValid) {
    let next = left + 1;
    while (next <= lastValid && !Number.isFinite(out[next])) {
      next++;
    }
    if (next > left + 1 && next <= lastValid) {
      const v0 = out[left];
      const v1 = out[next];
      const span = next - left;
      for (let k = left + 1; k < next; k++) {
        const t = (k - left) / span;
        out[k] = v0 + t * (v1 - v0);
      }
    }
    left = next;
  }

  for (let i = 0; i < n; i++) {
    out[i] = Math.round(out[i] * 10) / 10;
  }
  return out;
}

// ==========================================
// 3. Biome-Appropriate Elevation Fallback Colors
// ==========================================

function resolveFallbackBiomeKey(theme?: RouteTheme | SceneryBiomeId | string): SceneryBiomeId {
  const raw = (theme || '').toLowerCase();
  if (raw === 'alpine' || raw === 'alpine-foothills' || raw === 'front-range') return 'alpine';
  if (raw === 'arid') return 'arid';
  if (raw === 'desert' || raw === 'middleeast') return 'desert';
  if (raw === 'tuscany' || raw === 'strade') return 'tuscany';
  if (raw === 'mediterranean' || raw === 'coastal' || raw === 'croatia') return 'mediterranean';
  if (raw === 'east-asia' || raw === 'kyushu' || raw === 'gyeongnam' || raw === 'poyang') return 'east-asia';
  if (raw === 'nordic') return 'nordic';
  if (raw === 'northern-classics' || raw === 'ardennes' || raw === 'roubaix' || raw === 'poland') {
    return 'northern-classics';
  }
  if (raw === 'city') return 'city';
  return 'french-countryside';
}

/**
 * Returns a biome-appropriate quantized hex land color derived from elevation
 * whenever satellite imagery tiles are unavailable or blocked by CORS.
 */
export function fallbackTerrainColorForElevation(
  elevationM: number,
  theme?: RouteTheme | SceneryBiomeId | string
): string {
  const biome = resolveFallbackBiomeKey(theme);
  const ele = Number.isFinite(elevationM) ? elevationM : 200;

  // High alpine snow / glacier band
  if (ele >= 2400 && biome !== 'desert' && biome !== 'arid') {
    return quantizeHexColor(214, 218, 224);
  }
  if (ele >= 1800 && biome !== 'desert' && biome !== 'arid') {
    return quantizeHexColor(152, 156, 162);
  }

  if (biome === 'desert') {
    if (ele >= 900) return quantizeHexColor(158, 134, 108);
    if (ele >= 350) return quantizeHexColor(186, 158, 122);
    return quantizeHexColor(206, 178, 138);
  }

  if (biome === 'arid') {
    if (ele >= 1000) return quantizeHexColor(142, 120, 96);
    if (ele >= 450) return quantizeHexColor(164, 138, 102);
    return quantizeHexColor(152, 140, 98);
  }

  if (biome === 'tuscany') {
    if (ele >= 1000) return quantizeHexColor(124, 128, 104);
    if (ele >= 450) return quantizeHexColor(132, 136, 92);
    return quantizeHexColor(148, 144, 96);
  }

  if (biome === 'mediterranean') {
    if (ele >= 1100) return quantizeHexColor(140, 138, 128);
    if (ele >= 450) return quantizeHexColor(116, 126, 96);
    return quantizeHexColor(126, 134, 94);
  }

  if (biome === 'nordic') {
    if (ele >= 1100) return quantizeHexColor(144, 150, 154);
    if (ele >= 450) return quantizeHexColor(84, 104, 88);
    return quantizeHexColor(94, 114, 88);
  }

  if (biome === 'east-asia') {
    if (ele >= 1200) return quantizeHexColor(116, 124, 116);
    if (ele >= 450) return quantizeHexColor(84, 110, 86);
    return quantizeHexColor(102, 124, 88);
  }

  if (biome === 'alpine') {
    if (ele >= 1250) return quantizeHexColor(126, 130, 122);
    if (ele >= 650) return quantizeHexColor(88, 108, 86);
    return quantizeHexColor(104, 126, 86);
  }

  if (biome === 'city') {
    if (ele >= 600) return quantizeHexColor(128, 134, 124);
    return quantizeHexColor(136, 138, 132);
  }

  // 'french-countryside' & 'northern-classics'
  if (ele >= 1100) return quantizeHexColor(128, 132, 122);
  if (ele >= 500) return quantizeHexColor(96, 116, 88);
  return quantizeHexColor(114, 132, 88);
}

/**
 * Smooths raw satellite RGB samples across a 5-sample sliding box window
 * before quantizing so isolated roads/roofs never introduce harsh single-sample color jumps.
 */
export function boxSmoothSatelliteRgbs(
  rgbs: ReadonlyArray<[number, number, number] | null>,
  windowSize: number = 5
): Array<[number, number, number] | null> {
  const n = rgbs.length;
  const half = Math.max(1, Math.floor(windowSize / 2));
  const out = new Array<[number, number, number] | null>(n);

  for (let i = 0; i < n; i++) {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    const start = Math.max(0, i - half);
    const end = Math.min(n - 1, i + half);

    for (let j = start; j <= end; j++) {
      const sample = rgbs[j];
      if (!sample) continue;
      rSum += sample[0];
      gSum += sample[1];
      bSum += sample[2];
      count++;
    }

    out[i] =
      count > 0
        ? [
            Math.round(rSum / count),
            Math.round(gSum / count),
            Math.round(bSum / count),
          ]
        : null;
  }

  return out;
}

/**
 * Estimates latitude-aware regional treeline and snowline elevations (meters above sea level).
 */
export function estimateRegionalTreelineAndSnowline(meanLat: number): {
  treelineM: number;
  snowlineM: number;
} {
  const lat = Number.isFinite(meanLat) ? meanLat : 45;
  const treelineM = Math.max(850, 3900 - Math.abs(lat) * 45);
  const snowlineM = treelineM + 750;
  return { treelineM, snowlineM };
}

export interface ClassifyMidLandCoverInput {
  elevationM: number;
  roadElevM: number;
  offsetKm: number;
  smoothedRgb: [number, number, number] | null;
  rawMissingEle?: boolean;
  isLocallyFlat?: boolean;
  treelineM: number;
  snowlineM: number;
  theme?: RouteTheme | SceneryBiomeId | string;
}

/**
 * Classifies a midground sample's land cover using elevation, lateral slope ((elev - roadElev) / offsetM),
 * latitude-derived treeline/snowline, and smoothed satellite RGB (with graceful DEM + biome fallback).
 */
export function classifyMidLandCover(input: ClassifyMidLandCoverInput): MidLandCover {
  const {
    elevationM,
    roadElevM,
    offsetKm,
    smoothedRgb,
    rawMissingEle = false,
    isLocallyFlat = false,
    treelineM,
    snowlineM,
    theme,
  } = input;

  const ele = Number.isFinite(elevationM) ? elevationM : 0;
  const rEle = Number.isFinite(roadElevM) ? roadElevM : ele;
  const offsetM = Math.max(50, offsetKm * 1000);
  const lateralSlopeRatio = (ele - rEle) / offsetM;
  const lateralSlopeDeg = Math.atan(Math.abs(lateralSlopeRatio)) * (180 / Math.PI);
  const biome = resolveFallbackBiomeKey(theme);

  // 1. water: elevation <= 2m with blue-dominant RGB, or flat inland blue pixel
  if (!rawMissingEle && detectWaterSample(ele, smoothedRgb, isLocallyFlat)) {
    return 'water';
  }

  // 2. snow: elevation >= snowlineM or very bright cool white above treelineM
  if (ele >= snowlineM) {
    return 'snow';
  }
  if (ele >= treelineM && smoothedRgb) {
    const [r, g, b] = smoothedRgb;
    if (r >= 182 && g >= 188 && b >= 192 && b >= r - 10) {
      return 'snow';
    }
  }

  // 3. rock: steep lateral slope (> 26 deg) or grey/low-saturation rock above treelineM
  if (lateralSlopeDeg > 26) {
    return 'rock';
  }
  if (ele >= treelineM) {
    if (!smoothedRgb) {
      return 'rock';
    }
    const [r, g, b] = smoothedRgb;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const satSpan = maxC - minC;
    // Low-saturation grey/slate rock or non-green alpine scree above treeline
    if (satSpan <= 32 || g <= r + 10) {
      return 'rock';
    }
  }

  // Offline / CORS fallback when satellite imagery is unavailable: classify from DEM + biome
  if (!smoothedRgb) {
    if (biome === 'arid' || biome === 'desert') {
      return 'arid';
    }
    if (
      lateralSlopeDeg < 10 &&
      ele < 450 &&
      (biome === 'french-countryside' || biome === 'northern-classics' || biome === 'tuscany')
    ) {
      return 'farmland';
    }
    if (ele >= 500 || biome === 'alpine' || biome === 'nordic' || biome === 'east-asia') {
      return 'forest';
    }
    return 'meadow';
  }

  const [r, g, b] = smoothedRgb;
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;

  // 4. forest: dark green-dominant RGB below treelineM
  if (
    ele < treelineM &&
    ((g >= r + 6 && g >= b + 8 && luma < 118) ||
      (g > r * 1.1 && g > b * 1.14 && g < 126 && r < 106))
  ) {
    return 'forest';
  }

  // 5. farmland: warm golden/ochre/patchwork light green on gentle slopes (< 10 deg) below treelineM
  if (ele < treelineM && lateralSlopeDeg < 10) {
    const isGoldenOchreCrop =
      r >= 134 &&
      g >= 112 &&
      b <= g - 18 &&
      r >= g - 12 &&
      r <= g + 34 &&
      g >= b * 1.22;
    const isPatchworkLightGreen =
      g >= 132 &&
      r >= 104 &&
      g >= r &&
      g >= b + 22 &&
      luma >= 122;
    if (isGoldenOchreCrop || isPatchworkLightGreen) {
      return 'farmland';
    }
  }

  // 6. arid: dry tan/sand/reddish low-green RGB
  const isDryTanOrReddish =
    (r >= g + 12 && r >= b + 22 && r >= 115) ||
    ((biome === 'arid' || biome === 'desert') && r >= g && r >= b + 14);
  if (isDryTanOrReddish) {
    return 'arid';
  }

  // 7. meadow: default mid/light green below treelineM
  return 'meadow';
}

// ==========================================
// 4. Deduplicated Browser Tile Loader (Reusable 256x256 Canvas)
// ==========================================

interface ReusableTileDecoder {
  drawImageToRgba(img: HTMLImageElement): Uint8ClampedArray | null;
}

function createReusableTileDecoder(): ReusableTileDecoder | null {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = TILE_SIZE_PX;
    canvas.height = TILE_SIZE_PX;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      return {
        drawImageToRgba(img: HTMLImageElement): Uint8ClampedArray | null {
          try {
            ctx.clearRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
            ctx.drawImage(img, 0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
            const data = ctx.getImageData(0, 0, TILE_SIZE_PX, TILE_SIZE_PX).data;
            // Return an independent copy so the single 256x256 canvas can be reused immediately
            return new Uint8ClampedArray(data);
          } catch {
            // SecurityError on CORS-tainted canvas or decode error
            return null;
          }
        },
      };
    }
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        return {
          drawImageToRgba(img: HTMLImageElement): Uint8ClampedArray | null {
            try {
              ctx.clearRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
              ctx.drawImage(img, 0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
              const data = ctx.getImageData(0, 0, TILE_SIZE_PX, TILE_SIZE_PX).data;
              return new Uint8ClampedArray(data);
            } catch {
              return null;
            }
          },
        };
      }
    } catch {
      // OffscreenCanvas unavailable
    }
  }

  return null;
}

function createBrowserTileLoader(perTileTimeoutMs: number): TilePixelLoader {
  const decoder = createReusableTileDecoder();

  return (kind, z, x, y, signal) => {
    if (!decoder || typeof Image === 'undefined') {
      return Promise.resolve(null);
    }
    if (signal?.aborted) {
      return Promise.resolve(null);
    }

    const url =
      kind === 'elevation'
        ? buildTerrariumTileUrl(z, x, y)
        : buildEsriImageryTileUrl(z, x, y);

    return new Promise<Uint8ClampedArray | null>((resolve) => {
      let settled = false;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';

      const finish = (pixels: Uint8ClampedArray | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        img.onload = null;
        img.onerror = null;
        resolve(pixels);
      };

      const onAbort = () => {
        img.src = '';
        finish(null);
      };

      const timer = setTimeout(() => {
        img.src = '';
        finish(null);
      }, perTileTimeoutMs);

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      img.onload = () => {
        if (settled) return;
        finish(decoder.drawImageToRgba(img));
      };
      img.onerror = () => {
        finish(null);
      };

      img.src = url;
    });
  };
}

class RunTileCache {
  private readonly cache = new Map<string, Promise<Uint8ClampedArray | null>>();
  private readonly loader: TilePixelLoader;
  private readonly signal?: AbortSignal;
  private readonly maxConcurrency: number;
  private activeCount = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    loader: TilePixelLoader,
    maxConcurrency: number,
    signal?: AbortSignal
  ) {
    this.loader = loader;
    this.maxConcurrency = Math.max(1, maxConcurrency);
    this.signal = signal;
  }

  private acquireSlot(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(() => {
        this.activeCount++;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  getTile(kind: TileKind, z: number, x: number, y: number): Promise<Uint8ClampedArray | null> {
    const key = `${kind}:${z}/${x}/${y}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    const promise = (async (): Promise<Uint8ClampedArray | null> => {
      if (this.signal?.aborted) return null;
      await this.acquireSlot();
      try {
        if (this.signal?.aborted) return null;
        return await this.loader(kind, z, x, y, this.signal);
      } catch {
        return null;
      } finally {
        this.releaseSlot();
      }
    })();

    this.cache.set(key, promise);
    return promise;
  }
}

// ==========================================
// 5. Look-Side Selection & Multi-Band Sampling
// ==========================================

async function samplePointFromTiles(
  tileCache: RunTileCache,
  lat: number,
  lon: number,
  zoom: number
): Promise<{
  elevationM: number;
  rgb: [number, number, number] | null;
}> {
  const coord = latLonToTilePixel(lat, lon, zoom);
  const [elePixels, satPixels] = await Promise.all([
    tileCache.getTile('elevation', coord.z, coord.x, coord.y),
    tileCache.getTile('satellite', coord.z, coord.x, coord.y),
  ]);

  let elevationM = Number.NaN;
  if (elePixels && elePixels.length >= TILE_SIZE_PX * TILE_SIZE_PX * 4) {
    const off = (coord.py * TILE_SIZE_PX + coord.px) * 4;
    if (elePixels[off + 3] >= 16) {
      elevationM = decodeTerrariumElevationM(
        elePixels[off],
        elePixels[off + 1],
        elePixels[off + 2]
      );
    }
  }

  const rgb = satPixels ? sampleRgb3x3Kernel(satPixels, coord.px, coord.py) : null;
  return { elevationM, rgb };
}

/**
 * Tests both perpendicular sides (+90 deg = 1, -90 deg = -1) at coarse checkpoints
 * and picks the side with stronger elevation relief or coastal water visibility.
 */
async function chooseDominantLookSide(
  geoPoints: ReadonlyArray<[number, number]>,
  macroBearings: ReadonlyArray<number>,
  tileCache: RunTileCache
): Promise<1 | -1> {
  const n = geoPoints.length;
  const checkpointFracs = [0.15, 0.32, 0.5, 0.68, 0.85];
  const checkpointIndices = Array.from(
    new Set(
      checkpointFracs.map((f) => Math.max(0, Math.min(n - 1, Math.round(f * (n - 1)))))
    )
  );

  // Sample 14 km (Z=10) & 28 km (Z=10) so we stay inside the exact Z=10 tiles already needed
  const probeBands = [
    { offsetKm: 14, zoom: 10 },
    { offsetKm: 28, zoom: 10 },
  ];

  const scoreSide = async (side: 1 | -1): Promise<number> => {
    const tasks: Array<
      Promise<{ elevationM: number; rgb: [number, number, number] | null }>
    > = [];

    for (let ci = 0; ci < checkpointIndices.length; ci++) {
      const idx = checkpointIndices[ci];
      const [lat, lon] = geoPoints[idx];
      const perpBearing = macroBearings[idx] + side * (Math.PI * 0.5);
      for (let bi = 0; bi < probeBands.length; bi++) {
        const [tLat, tLon] = destinationLatLon(
          lat,
          lon,
          perpBearing,
          probeBands[bi].offsetKm
        );
        tasks.push(samplePointFromTiles(tileCache, tLat, tLon, probeBands[bi].zoom));
      }
    }

    const results = await Promise.all(tasks);
    const validEles: number[] = [];
    let waterHits = 0;

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!Number.isFinite(r.elevationM)) continue;
      validEles.push(r.elevationM);
      if (detectWaterSample(r.elevationM, r.rgb, false)) {
        waterHits++;
      }
    }

    if (validEles.length === 0) return -Infinity;

    let minEle = Infinity;
    let maxEle = -Infinity;
    let eleSum = 0;
    for (let i = 0; i < validEles.length; i++) {
      const e = validEles[i];
      if (e < minEle) minEle = e;
      if (e > maxEle) maxEle = e;
      eleSum += Math.max(0, e);
    }

    const reliefRange = maxEle - minEle;
    const meanEle = eleSum / validEles.length;
    // Reward dramatic mountain relief and scenic coastal sea visibility
    const waterRatio = waterHits / validEles.length;
    const coastalBonus = waterHits > 0 ? 450 + waterRatio * 650 : 0;

    return reliefRange * 1.25 + meanEle * 0.65 + coastalBonus;
  };

  const [rightScore, leftScore] = await Promise.all([scoreSide(1), scoreSide(-1)]);
  if (!Number.isFinite(rightScore) && !Number.isFinite(leftScore)) {
    return 1;
  }
  return rightScore >= leftScore ? 1 : -1;
}

/**
 * Samples 4 real-world horizon bands (28 km, 14 km, 6 km, 2.5 km) along a 250m-spaced
 * route geo-spine using AWS Terrarium elevation tiles and Esri World Imagery tiles.
 */
export async function sampleFarTerrainForGeoPoints(
  geoPoints: ReadonlyArray<[number, number]>,
  options: FarTerrainSampleOptions = {}
): Promise<FarTerrainProfile | null> {
  if (!Array.isArray(geoPoints) || geoPoints.length < 2) return null;

  const sampleStepM = Math.max(50, Math.round(options.sampleStepM ?? DEFAULT_FAR_TERRAIN_STEP_M));
  const macroWindowM = Math.max(500, options.macroWindowM ?? DEFAULT_MACRO_BEARING_WINDOW_M);
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 25_000);
  const perTileTimeoutMs = Math.max(500, Math.min(timeoutMs, options.perTileTimeoutMs ?? 7_500));
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? 16);

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const overallTimer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

  try {
    const loader = options.tileLoader ?? createBrowserTileLoader(perTileTimeoutMs);
    const tileCache = new RunTileCache(loader, maxConcurrency, controller?.signal);

    const macroBearings = computeSmoothedMacroBearings(geoPoints, sampleStepM, macroWindowM);
    const lookSide = await chooseDominantLookSide(geoPoints, macroBearings, tileCache);

    if (controller?.signal.aborted) {
      return null;
    }

    const routeLen = geoPoints.length;
    const wingPaddingM = Math.max(0, Math.round(options.wingPaddingM ?? WING_PADDING_M));
    const wingSamples = Math.max(0, Math.round(wingPaddingM / sampleStepM));
    const startOffsetM = -wingSamples * sampleStepM;

    const initialBearing = macroBearings[0] ?? 0;
    const finalBearing = macroBearings[routeLen - 1] ?? initialBearing;
    const firstPt = geoPoints[0];
    const lastPt = geoPoints[routeLen - 1];

    // Build concatenated [leadIn (-25000m..-sampleStepM), mainRoute (0..courseLength), leadOut (+sampleStepM..+25000m)]
    const n = wingSamples + routeLen + wingSamples;
    const extendedPoints = new Array<[number, number]>(n);
    const extendedBearings = new Array<number>(n);

    // 1. Lead-in wing: project backward from geoPoints[0] along initialBearing + Math.PI
    for (let w = 0; w < wingSamples; w++) {
      const stepsBack = wingSamples - w;
      const distKm = (stepsBack * sampleStepM) / 1000;
      extendedPoints[w] = destinationLatLon(
        firstPt[0],
        firstPt[1],
        initialBearing + Math.PI,
        distKm
      );
      extendedBearings[w] = initialBearing;
    }

    // 2. Main route spine
    for (let i = 0; i < routeLen; i++) {
      extendedPoints[wingSamples + i] = geoPoints[i];
      extendedBearings[wingSamples + i] = macroBearings[i];
    }

    // 3. Lead-out wing: project forward from geoPoints[routeLen - 1] along finalBearing
    for (let w = 0; w < wingSamples; w++) {
      const stepsForward = w + 1;
      const distKm = (stepsForward * sampleStepM) / 1000;
      const outIdx = wingSamples + routeLen + w;
      extendedPoints[outIdx] = destinationLatLon(
        lastPt[0],
        lastPt[1],
        finalBearing,
        distKm
      );
      extendedBearings[outIdx] = finalBearing;
    }

    // Compute mean route latitude for latitude-aware treeline/snowline estimation
    let latSum = 0;
    for (let i = 0; i < routeLen; i++) {
      latSum += geoPoints[i][0];
    }
    const meanLat = Math.round((latSum / routeLen) * 10000) / 10000;
    const { treelineM, snowlineM } = estimateRegionalTreelineAndSnowline(meanLat);

    // Build 125m-spaced midground spine reusing the exact same smoothed macro-bearings,
    // chosen lookSide, and geographic lead-in / lead-out wing extrapolation as far
    const midSampleStepM = Math.max(
      25,
      Math.round(options.midSampleStepM ?? DEFAULT_MID_TERRAIN_STEP_M)
    );
    const rawMidWingM = Math.max(
      0,
      Math.round(options.midWingPaddingM ?? MID_WING_PADDING_M)
    );
    const midLeadSteps = Math.max(0, Math.round(rawMidWingM / midSampleStepM));
    const midLeadInM = midLeadSteps * midSampleStepM;
    const midLeadOutM = midLeadSteps * midSampleStepM;
    const courseLengthM = (routeLen - 1) * sampleStepM;
    const midRouteSteps = Math.max(1, Math.round(courseLengthM / midSampleStepM));
    const midN = midLeadSteps + midRouteSteps + 1 + midLeadSteps;

    const midDistM = new Array<number>(midN);
    const midSpinePoints = new Array<[number, number]>(midN);
    const midSpineBearings = new Array<number>(midN);

    for (let mi = 0; mi < midN; mi++) {
      const dist = -midLeadInM + mi * midSampleStepM;
      midDistM[mi] = dist;

      if (dist < 0) {
        // Geographic lead-in wing projected backward from KM 0 along initialBearing + PI
        const distKm = -dist / 1000;
        midSpinePoints[mi] = destinationLatLon(
          firstPt[0],
          firstPt[1],
          initialBearing + Math.PI,
          distKm
        );
        midSpineBearings[mi] = initialBearing;
      } else if (dist > courseLengthM) {
        // Geographic lead-out wing projected forward from Finish along finalBearing
        const distKm = (dist - courseLengthM) / 1000;
        midSpinePoints[mi] = destinationLatLon(
          lastPt[0],
          lastPt[1],
          finalBearing,
          distKm
        );
        midSpineBearings[mi] = finalBearing;
      } else {
        // Interpolate along main route geo-spine and smoothed macro-bearings
        const exactIdx = dist / sampleStepM;
        const i0 = Math.max(0, Math.min(routeLen - 1, Math.floor(exactIdx)));
        const i1 = Math.max(0, Math.min(routeLen - 1, i0 + 1));
        const t = exactIdx - i0;
        if (i0 === i1 || t <= 1e-6) {
          midSpinePoints[mi] = geoPoints[i0];
          midSpineBearings[mi] = macroBearings[i0];
        } else {
          const p0 = geoPoints[i0];
          const p1 = geoPoints[i1];
          const b0 = macroBearings[i0];
          const b1 = macroBearings[i1];
          midSpinePoints[mi] = [
            p0[0] + (p1[0] - p0[0]) * t,
            p0[1] + (p1[1] - p0[1]) * t,
          ];
          const sinB = Math.sin(b0) * (1 - t) + Math.sin(b1) * t;
          const cosB = Math.cos(b0) * (1 - t) + Math.cos(b1) * t;
          midSpineBearings[mi] =
            Math.abs(sinB) < 1e-9 && Math.abs(cosB) < 1e-9
              ? b0
              : Math.atan2(sinB, cosB);
        }
      }
    }

    // Precompute all target tile coordinates across all 4 far bands and 3 mid bands + road centerline
    interface BandTargetSpec {
      config: FarTerrainBandConfig;
      coords: TilePixelCoord[];
    }

    const bandSpecs: BandTargetSpec[] = FAR_TERRAIN_BAND_CONFIGS.map((config) => {
      const coords = new Array<TilePixelCoord>(n);
      for (let i = 0; i < n; i++) {
        const [lat, lon] = extendedPoints[i];
        const perpBearing = extendedBearings[i] + lookSide * (Math.PI * 0.5);
        const [tLat, tLon] = destinationLatLon(lat, lon, perpBearing, config.offsetKm);
        coords[i] = latLonToTilePixel(tLat, tLon, config.zoom);
      }
      return { config, coords };
    });

    const midBandSpecs: BandTargetSpec[] = MID_TERRAIN_BAND_CONFIGS.map((config) => {
      const coords = new Array<TilePixelCoord>(midN);
      for (let mi = 0; mi < midN; mi++) {
        const [lat, lon] = midSpinePoints[mi];
        const perpBearing = midSpineBearings[mi] + lookSide * (Math.PI * 0.5);
        const [tLat, tLon] = destinationLatLon(lat, lon, perpBearing, config.offsetKm);
        coords[mi] = latLonToTilePixel(tLat, tLon, config.zoom);
      }
      return { config, coords };
    });

    const midRoadCoords = new Array<TilePixelCoord>(midN);
    for (let mi = 0; mi < midN; mi++) {
      const [lat, lon] = midSpinePoints[mi];
      midRoadCoords[mi] = latLonToTilePixel(lat, lon, 12);
    }

    // Warm deduplicated tile cache for all unique (kind, z, x, y) tiles across far & mid bands
    const uniqueTilePromises: Array<Promise<Uint8ClampedArray | null>> = [];
    const seenKeys = new Set<string>();
    const queueCoordTile = (c: TilePixelCoord, includeSatellite: boolean) => {
      const eleKey = `elevation:${c.z}/${c.x}/${c.y}`;
      if (!seenKeys.has(eleKey)) {
        seenKeys.add(eleKey);
        uniqueTilePromises.push(tileCache.getTile('elevation', c.z, c.x, c.y));
      }
      if (includeSatellite) {
        const satKey = `satellite:${c.z}/${c.x}/${c.y}`;
        if (!seenKeys.has(satKey)) {
          seenKeys.add(satKey);
          uniqueTilePromises.push(tileCache.getTile('satellite', c.z, c.x, c.y));
        }
      }
    };

    for (let bi = 0; bi < bandSpecs.length; bi++) {
      const coords = bandSpecs[bi].coords;
      for (let i = 0; i < coords.length; i++) {
        queueCoordTile(coords[i], true);
      }
    }
    for (let mi = 0; mi < midRoadCoords.length; mi++) {
      queueCoordTile(midRoadCoords[mi], false);
    }
    for (let bi = 0; bi < midBandSpecs.length; bi++) {
      const coords = midBandSpecs[bi].coords;
      for (let mi = 0; mi < coords.length; mi++) {
        queueCoordTile(coords[mi], true);
      }
    }

    await Promise.all(uniqueTilePromises);

    if (controller?.signal.aborted) {
      return null;
    }

    const bands: FarTerrainBand[] = [];

    for (let bi = 0; bi < bandSpecs.length; bi++) {
      const { config, coords } = bandSpecs[bi];
      const rawElevations = new Array<number>(n);
      const rawMissingEle = new Array<boolean>(n);
      const rawRgbs = new Array<[number, number, number] | null>(n);

      for (let i = 0; i < n; i++) {
        const c = coords[i];
        const elePixels = await tileCache.getTile('elevation', c.z, c.x, c.y);
        const satPixels = await tileCache.getTile('satellite', c.z, c.x, c.y);

        let ele = Number.NaN;
        if (elePixels && elePixels.length >= TILE_SIZE_PX * TILE_SIZE_PX * 4) {
          const off = (c.py * TILE_SIZE_PX + c.px) * 4;
          if (elePixels[off + 3] >= 16) {
            ele = decodeTerrariumElevationM(
              elePixels[off],
              elePixels[off + 1],
              elePixels[off + 2]
            );
          }
        }
        rawElevations[i] = ele;
        rawMissingEle[i] = !Number.isFinite(ele);
        rawRgbs[i] = satPixels ? sampleRgb3x3Kernel(satPixels, c.px, c.py) : null;
      }

      const interpolatedElevations = interpolateMissingElevations(rawElevations);
      if (!interpolatedElevations) {
        // Every elevation tile in this band failed; bail cleanly instead of fabricating ocean
        return null;
      }

      const colors = new Array<string>(n);
      const isWater = new Array<boolean>(n);

      for (let i = 0; i < n; i++) {
        const ele = interpolatedElevations[i];
        const rgb = rawRgbs[i];

        // Check local flatness across immediate valid neighbors for inland lake detection
        const prevEle = interpolatedElevations[Math.max(0, i - 1)];
        const nextEle = interpolatedElevations[Math.min(n - 1, i + 1)];
        const isLocallyFlat =
          Math.abs(ele - prevEle) <= 3 && Math.abs(ele - nextEle) <= 3;

        // Never treat missing elevation tile samples as ocean water
        const water = !rawMissingEle[i] && detectWaterSample(ele, rgb, isLocallyFlat);
        isWater[i] = water;

        if (rgb) {
          colors[i] = quantizeHexColor(rgb[0], rgb[1], rgb[2]);
        } else {
          // Graceful fallback to biome-appropriate land colors derived from elevation
          colors[i] = fallbackTerrainColorForElevation(ele, options.theme);
        }
      }

      bands.push({
        offsetKm: config.offsetKm,
        elevationsM: interpolatedElevations,
        colors,
        isWater,
      });
    }

    // Decode road centerline elevations along the 125m mid spine (interpolating any NaN gaps)
    const rawRoadElevs = new Array<number>(midN);
    for (let mi = 0; mi < midN; mi++) {
      const rc = midRoadCoords[mi];
      const elePixels = await tileCache.getTile('elevation', rc.z, rc.x, rc.y);
      let ele = Number.NaN;
      if (elePixels && elePixels.length >= TILE_SIZE_PX * TILE_SIZE_PX * 4) {
        const off = (rc.py * TILE_SIZE_PX + rc.px) * 4;
        if (elePixels[off + 3] >= 16) {
          ele = decodeTerrariumElevationM(
            elePixels[off],
            elePixels[off + 1],
            elePixels[off + 2]
          );
        }
      }
      rawRoadElevs[mi] = ele;
    }

    const interpolatedRoadElevs = interpolateMissingElevations(rawRoadElevs);
    const midBands: MidTerrainBand[] = [];

    for (let bi = 0; bi < midBandSpecs.length; bi++) {
      const { config, coords } = midBandSpecs[bi];
      const rawElevations = new Array<number>(midN);
      const rawMissingEle = new Array<boolean>(midN);
      const rawRgbs = new Array<[number, number, number] | null>(midN);

      for (let mi = 0; mi < midN; mi++) {
        const c = coords[mi];
        const elePixels = await tileCache.getTile('elevation', c.z, c.x, c.y);
        const satPixels = await tileCache.getTile('satellite', c.z, c.x, c.y);

        let ele = Number.NaN;
        if (elePixels && elePixels.length >= TILE_SIZE_PX * TILE_SIZE_PX * 4) {
          const off = (c.py * TILE_SIZE_PX + c.px) * 4;
          if (elePixels[off + 3] >= 16) {
            ele = decodeTerrariumElevationM(
              elePixels[off],
              elePixels[off + 1],
              elePixels[off + 2]
            );
          }
        }
        rawElevations[mi] = ele;
        rawMissingEle[mi] = !Number.isFinite(ele);
        rawRgbs[mi] = satPixels ? sampleRgb3x3Kernel(satPixels, c.px, c.py) : null;
      }

      const interpolatedElevations = interpolateMissingElevations(rawElevations);
      if (!interpolatedElevations) {
        return null;
      }

      const roadElevM = interpolatedRoadElevs
        ? interpolatedRoadElevs.slice()
        : interpolatedElevations.slice();
      const smoothedRgbs = boxSmoothSatelliteRgbs(rawRgbs, 5);
      const tintColors = new Array<string>(midN);
      const cover = new Array<MidLandCover>(midN);

      for (let mi = 0; mi < midN; mi++) {
        const ele = interpolatedElevations[mi];
        const rEle = roadElevM[mi];
        const sRgb = smoothedRgbs[mi];
        const prevEle = interpolatedElevations[Math.max(0, mi - 1)];
        const nextEle = interpolatedElevations[Math.min(midN - 1, mi + 1)];
        const isLocallyFlat =
          Math.abs(ele - prevEle) <= 3 && Math.abs(ele - nextEle) <= 3;

        if (sRgb) {
          tintColors[mi] = quantizeHexColor(sRgb[0], sRgb[1], sRgb[2]);
        } else {
          tintColors[mi] = fallbackTerrainColorForElevation(ele, options.theme);
        }

        cover[mi] = classifyMidLandCover({
          elevationM: ele,
          roadElevM: rEle,
          offsetKm: config.offsetKm,
          smoothedRgb: sRgb,
          rawMissingEle: rawMissingEle[mi],
          isLocallyFlat,
          treelineM,
          snowlineM,
          theme: options.theme,
        });
      }

      midBands.push({
        offsetKm: config.offsetKm,
        distM: midDistM.slice(),
        elevationsM: interpolatedElevations,
        roadElevM,
        tintColors,
        cover,
      });
    }

    return {
      version: FAR_TERRAIN_PROFILE_VERSION,
      startOffsetM,
      sampleStepM,
      lookSide,
      bands,
      meanLat,
      midSampleStepM,
      midLeadInM,
      midLeadOutM,
      midBands,
    };
  } catch {
    return null;
  } finally {
    if (overallTimer) clearTimeout(overallTimer);
  }
}

// ==========================================
// 6. IndexedDB Caching & Course Integration
// ==========================================

function hashString32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Computes a deterministic cache key for IndexedDB storage from course ID and geo-spine signature.
 */
export function computeFarTerrainCacheKey(
  course: Pick<CourseRoute, 'id' | 'totalDistanceKm' | 'geoPoints' | 'gpxTrackPoints' | 'startCoord' | 'finishCoord'>
): string {
  const cleanId = (course.id || 'route').trim().slice(0, 64);
  const pts = course.geoPoints;
  let geoSig = '';

  if (Array.isArray(pts) && pts.length >= 2) {
    const first = pts[0];
    const mid = pts[Math.floor(pts.length / 2)];
    const last = pts[pts.length - 1];
    geoSig = `${first[0].toFixed(3)},${first[1].toFixed(3)}|${mid[0].toFixed(3)},${mid[1].toFixed(3)}|${last[0].toFixed(3)},${last[1].toFixed(3)}|n=${pts.length}`;
  } else if (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) {
    const first = course.gpxTrackPoints[0];
    const mid = course.gpxTrackPoints[Math.floor(course.gpxTrackPoints.length / 2)];
    const last = course.gpxTrackPoints[course.gpxTrackPoints.length - 1];
    geoSig = `${first.lat.toFixed(3)},${first.lon.toFixed(3)}|${mid.lat.toFixed(3)},${mid.lon.toFixed(3)}|${last.lat.toFixed(3)},${last.lon.toFixed(3)}|d=${Math.round((course.totalDistanceKm || 0) * 10)}`;
  } else if (course.startCoord && course.finishCoord) {
    geoSig = `${course.startCoord.lat.toFixed(3)},${course.startCoord.lon.toFixed(3)}|${course.finishCoord.lat.toFixed(3)},${course.finishCoord.lon.toFixed(3)}|d=${Math.round((course.totalDistanceKm || 0) * 10)}`;
  } else {
    geoSig = `d=${Math.round((course.totalDistanceKm || 0) * 10)}`;
  }

  return `ft:${cleanId}:${hashString32(geoSig)}`;
}

export function isValidFarTerrainProfile(profile: unknown): profile is FarTerrainProfile {
  if (!profile || typeof profile !== 'object') return false;
  const p = profile as FarTerrainProfile;
  // Treat any cached entry with version !== 3 or missing midground data as stale so it re-samples automatically
  if (p.version !== FAR_TERRAIN_PROFILE_VERSION) return false;
  if (typeof p.startOffsetM !== 'number' || !Number.isFinite(p.startOffsetM)) return false;
  if (!Number.isFinite(p.sampleStepM) || p.sampleStepM <= 0) return false;
  if (p.lookSide !== 1 && p.lookSide !== -1) return false;
  if (!Array.isArray(p.bands) || p.bands.length === 0) return false;

  for (let i = 0; i < p.bands.length; i++) {
    const b = p.bands[i];
    if (!b || typeof b !== 'object') return false;
    if (!Number.isFinite(b.offsetKm) || b.offsetKm <= 0) return false;
    if (
      !Array.isArray(b.elevationsM) ||
      !Array.isArray(b.colors) ||
      !Array.isArray(b.isWater) ||
      b.elevationsM.length < 2 ||
      b.elevationsM.length !== b.colors.length ||
      b.elevationsM.length !== b.isWater.length
    ) {
      return false;
    }
  }

  if (typeof p.meanLat !== 'number' || !Number.isFinite(p.meanLat)) return false;
  if (typeof p.midSampleStepM !== 'number' || !Number.isFinite(p.midSampleStepM) || p.midSampleStepM <= 0) {
    return false;
  }
  if (typeof p.midLeadInM !== 'number' || !Number.isFinite(p.midLeadInM) || p.midLeadInM < 0) {
    return false;
  }
  if (typeof p.midLeadOutM !== 'number' || !Number.isFinite(p.midLeadOutM) || p.midLeadOutM < 0) {
    return false;
  }
  if (!Array.isArray(p.midBands) || p.midBands.length !== MID_TERRAIN_BAND_CONFIGS.length) {
    return false;
  }

  for (let i = 0; i < p.midBands.length; i++) {
    const mb = p.midBands[i];
    if (!mb || typeof mb !== 'object') return false;
    if (!Number.isFinite(mb.offsetKm) || mb.offsetKm <= 0) return false;
    if (
      !Array.isArray(mb.distM) ||
      !Array.isArray(mb.elevationsM) ||
      !Array.isArray(mb.roadElevM) ||
      !Array.isArray(mb.tintColors) ||
      !Array.isArray(mb.cover) ||
      mb.elevationsM.length < 2 ||
      mb.distM.length !== mb.elevationsM.length ||
      mb.roadElevM.length !== mb.elevationsM.length ||
      mb.tintColors.length !== mb.elevationsM.length ||
      mb.cover.length !== mb.elevationsM.length
    ) {
      return false;
    }
  }

  return true;
}

function readFarTerrainCache(storageArg?: StorageLike | null): Record<string, CachedFarTerrainEntry> {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return {};
  try {
    const raw = storage.getItem(FAR_TERRAIN_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, CachedFarTerrainEntry>)
      : {};
  } catch {
    return {};
  }
}

function writeFarTerrainCache(
  cache: Record<string, CachedFarTerrainEntry>,
  storageArg?: StorageLike | null
): void {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return;
  try {
    const keys = Object.keys(cache);
    if (keys.length > MAX_CACHED_PROFILES) {
      keys
        .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
        .slice(0, keys.length - MAX_CACHED_PROFILES)
        .forEach((k) => delete cache[k]);
    }
    storage.setItem(FAR_TERRAIN_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Reads a cached `FarTerrainProfile` for the given course from IndexedDB (`appHeavyStorage`).
 * Checks exact course-ID+geoHash key first, then falls back to matching any valid cached
 * entry with the same geoHash suffix (so profiles prefetched during GPX import still hit
 * after the user saves the route under a new ID).
 */
export function getCachedFarTerrain(
  course: Pick<CourseRoute, 'id' | 'totalDistanceKm' | 'geoPoints' | 'gpxTrackPoints' | 'startCoord' | 'finishCoord'>,
  storageArg?: StorageLike | null
): FarTerrainProfile | null {
  const cache = readFarTerrainCache(storageArg);
  const key = computeFarTerrainCacheKey(course);
  const now = Date.now();
  const entry = cache[key];
  if (
    entry &&
    now - (entry.ts || 0) < CACHE_TTL_MS &&
    isValidFarTerrainProfile(entry.profile)
  ) {
    return entry.profile;
  }

  // Fallback match by geo-signature hash suffix when course ID changed after import
  const lastColon = key.lastIndexOf(':');
  if (lastColon > 0) {
    const suffix = key.slice(lastColon);
    const hasGeo =
      (Array.isArray(course.geoPoints) && course.geoPoints.length >= 2) ||
      (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) ||
      Boolean(course.startCoord && course.finishCoord);
    if (hasGeo) {
      for (const candidateKey of Object.keys(cache)) {
        if (!candidateKey.endsWith(suffix)) continue;
        const cand = cache[candidateKey];
        if (
          cand &&
          now - (cand.ts || 0) < CACHE_TTL_MS &&
          isValidFarTerrainProfile(cand.profile)
        ) {
          return cand.profile;
        }
      }
    }
  }

  return null;
}

/**
 * Persists a completed `FarTerrainProfile` into IndexedDB (`appHeavyStorage`).
 */
export function saveCachedFarTerrain(
  course: Pick<CourseRoute, 'id' | 'totalDistanceKm' | 'geoPoints' | 'gpxTrackPoints' | 'startCoord' | 'finishCoord'>,
  profile: FarTerrainProfile,
  storageArg?: StorageLike | null
): void {
  if (!isValidFarTerrainProfile(profile)) return;
  const cache = readFarTerrainCache(storageArg);
  const key = computeFarTerrainCacheKey(course);
  cache[key] = {
    profile,
    ts: Date.now(),
  };
  writeFarTerrainCache(cache, storageArg);
}

/**
 * Ensures a `FarTerrainProfile` exists for a loaded course:
 * 1. Returns `course.farTerrain` immediately if already attached and valid.
 * 2. Checks the IndexedDB cache via `appStorage.ts`.
 * 3. Lazily samples AWS Terrarium + Esri World Imagery tiles in the background from
 *    `course.geoPoints` (or derives a 250m spine from `course.gpxTrackPoints` / `course.gpxUrl`),
 *    caches the result in IndexedDB, attaches it to `course.farTerrain`, and invokes `onResolved`.
 */
export async function ensureFarTerrainForCourse(
  course: CourseRoute | null | undefined,
  options: EnsureFarTerrainOptions = {}
): Promise<FarTerrainProfile | null> {
  if (!course) return null;

  const {
    storage = appHeavyStorage,
    onResolved,
    forceRefresh = false,
    ...sampleOptions
  } = options;

  // 1. Already attached on course object
  if (!forceRefresh && isValidFarTerrainProfile(course.farTerrain)) {
    onResolved?.(course.farTerrain);
    return course.farTerrain;
  }

  // Ensure a 250m geoPoints spine is available if track points exist
  let geoPoints =
    Array.isArray(course.geoPoints) && course.geoPoints.length >= 2
      ? course.geoPoints
      : undefined;

  if (!geoPoints && Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) {
    geoPoints = extractGeoPointsSpine(
      course.gpxTrackPoints,
      sampleOptions.sampleStepM ?? DEFAULT_FAR_TERRAIN_STEP_M
    );
    if (geoPoints.length >= 2) {
      course.geoPoints = geoPoints;
    }
  }

  // 2. Check IndexedDB cache via appStorage
  if (!forceRefresh) {
    const cached = getCachedFarTerrain(course, storage);
    if (cached) {
      course.farTerrain = cached;
      onResolved?.(cached);
      return cached;
    }
  }

  // 3. If still missing geoPoints, try resolving GPX trackpoints from gpxUrl if available
  if ((!geoPoints || geoPoints.length < 2) && course.gpxUrl) {
    try {
      const resolvedTrack = await resolveRouteGpxTrackPoints(course);
      if (resolvedTrack && resolvedTrack.length >= 2) {
        geoPoints = extractGeoPointsSpine(
          resolvedTrack,
          sampleOptions.sampleStepM ?? DEFAULT_FAR_TERRAIN_STEP_M
        );
        if (geoPoints.length >= 2) {
          course.geoPoints = geoPoints;
          if (!forceRefresh) {
            const cachedAfterGeo = getCachedFarTerrain(course, storage);
            if (cachedAfterGeo) {
              course.farTerrain = cachedAfterGeo;
              onResolved?.(cachedAfterGeo);
              return cachedAfterGeo;
            }
          }
        }
      }
    } catch {
      // Ignore GPX fetch failure
    }
  }

  if (!geoPoints || geoPoints.length < 2) {
    return null;
  }

  const cacheKey = computeFarTerrainCacheKey(course);
  const existingInFlight = inFlightByKey.get(cacheKey);
  if (existingInFlight) {
    const result = await existingInFlight;
    if (result) {
      course.farTerrain = result;
      onResolved?.(result);
    }
    return result;
  }

  const spineToSample = geoPoints;
  const runPromise = (async (): Promise<FarTerrainProfile | null> => {
    try {
      const profile = await sampleFarTerrainForGeoPoints(spineToSample, {
        ...sampleOptions,
        theme: sampleOptions.theme ?? course.theme,
      });
      if (profile && isValidFarTerrainProfile(profile)) {
        saveCachedFarTerrain(course, profile, storage);
        course.farTerrain = profile;
        onResolved?.(profile);
        return profile;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightByKey.delete(cacheKey);
    }
  })();

  inFlightByKey.set(cacheKey, runPromise);
  return runPromise;
}

/**
 * Non-blocking fire-and-forget trigger for sampling and caching a GPX track's far-terrain
 * profile in the background with a safe timeout. Never throws or blocks GPX import.
 */
export function triggerBackgroundFarTerrainSampling(
  input: {
    id?: string;
    totalDistanceKm?: number;
    theme?: RouteTheme | SceneryBiomeId | string;
    geoPoints?: [number, number][];
    trackPoints?: ReadonlyArray<TrackCoordLike>;
    course?: CourseRoute;
  },
  options: EnsureFarTerrainOptions = {}
): void {
  try {
    // Only auto-trigger network tile fetches in browser environments unless a custom tileLoader is provided
    if (
      !options.tileLoader &&
      (typeof window === 'undefined' || typeof Image === 'undefined')
    ) {
      return;
    }

    if (input.course) {
      void ensureFarTerrainForCourse(input.course, {
        timeoutMs: 25_000,
        ...options,
      }).catch(() => undefined);
      return;
    }

    const geoPoints =
      Array.isArray(input.geoPoints) && input.geoPoints.length >= 2
        ? input.geoPoints
        : extractGeoPointsSpine(
            input.trackPoints,
            options.sampleStepM ?? DEFAULT_FAR_TERRAIN_STEP_M
          );

    if (geoPoints.length < 2) return;

    const syntheticCourse: CourseRoute = {
      id: input.id || `gpx-geo-${hashString32(`${geoPoints[0][0].toFixed(3)},${geoPoints[0][1].toFixed(3)}|${geoPoints[geoPoints.length - 1][0].toFixed(3)},${geoPoints[geoPoints.length - 1][1].toFixed(3)}`)}`,
      name: '',
      description: '',
      totalDistanceKm: input.totalDistanceKm || (geoPoints.length * DEFAULT_FAR_TERRAIN_STEP_M) / 1000,
      totalAscentMeters: 0,
      maxGradient: 0,
      sectors: [],
      theme: (input.theme as RouteTheme) || undefined,
      geoPoints,
    };

    void ensureFarTerrainForCourse(syntheticCourse, {
      timeoutMs: 25_000,
      ...options,
    }).catch(() => undefined);
  } catch {
    // Never propagate errors from background prefetch
  }
}
