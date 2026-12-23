/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Lightweight, keyless Open-Meteo Historical Weather Archive climate lookup
 * with IndexedDB caching (via `tileCache.ts`), a 2.5 s timeout, and offline
 * latitude/elevation fallback.
 *
 * Computes the De Martonne Aridity Index over the trailing 365 days ending
 * 7 days before today (clearing ERA5-Land's ~5-day archive lag), maps it to
 * normalized `aridity` in `[0, 1]`, and derives conifer/height/density profiles
 * for World Engine V2 biomes and forest corridors.
 */

import { makeClimateCacheKey, sharedTileCache } from './tileCache.ts';

export const OPEN_METEO_ARCHIVE_ENDPOINT = 'https://archive-api.open-meteo.com/v1/archive';
export const CLIMATE_FETCH_TIMEOUT_MS = 2500;
export const CLIMATE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export type ClimateSource = 'open-meteo' | 'cache' | 'fallback';

export const ROCK_TINT_MEDITERRANEAN_HEX = '#d8d4c8';
export const ROCK_TINT_ALPINE_HEX = '#7d838a';
export const ROCK_TINT_TEMPERATE_HEX = '#a39c90';

export interface RockTintSpec {
  hex: string;
  /** Linear-space RGB matching `new THREE.Color(hex)`. */
  r: number;
  g: number;
  b: number;
}

export interface ClimateSummary {
  annualPrecipMm: number;
  meanTempC: number;
  martonne: number;
  /** Normalized aridity in `[0, 1]` (`0` = humid coastal/conifer, `1` = arid/desert). */
  aridity: number;
  /** Regional cliff rock tint hex matching local geology (`#d8d4c8`, `#7d838a`, `#a39c90`). */
  rockTint: string;
  latBucket: number;
  lonBucket: number;
  source: ClimateSource;
  fetchedAtMs: number;
}

export interface ClimateForestProfile {
  aridity: number;
  coniferRatio: number;
  treeHeightScale: number;
  forestDensityScale: number;
  band: 'humid_conifer' | 'humid_temperate' | 'mediterranean' | 'arid';
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function srgbByteToLinear(byteVal: number): number {
  const c = clamp(byteVal / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexToLinearRgb(hex: string): RockTintSpec {
  const clean = hex.replace('#', '');
  const r = srgbByteToLinear(parseInt(clean.slice(0, 2), 16));
  const g = srgbByteToLinear(parseInt(clean.slice(2, 4), 16));
  const b = srgbByteToLinear(parseInt(clean.slice(4, 6), 16));
  return { hex, r, g, b };
}

/**
 * Derives regional cliff rock geology tint from climate temperature, aridity, and latitude:
 *  - Warm Mediterranean / Southern Europe (`meanTempC >= 13.0 && aridity >= 0.35`): `#d8d4c8` pale limestone
 *  - Humid / Alpine / Arctic (`meanTempC < 10.0 || abs(lat) >= 50`): `#7d838a` weathered granite/slate
 *  - Default temperate / US West: `#a39c90` warm grey-tan sandstone/granite
 */
export function deriveRegionalRockTint(params: {
  meanTempC: number;
  aridity: number;
  lat: number;
}): RockTintSpec {
  const meanTempC = Number.isFinite(params.meanTempC) ? params.meanTempC : 12.0;
  const aridity = clamp(Number.isFinite(params.aridity) ? params.aridity : 0.30, 0, 1);
  const absLat = Math.abs(Number.isFinite(params.lat) ? params.lat : 46);

  if (meanTempC >= 13.0 && aridity >= 0.35) {
    return hexToLinearRgb(ROCK_TINT_MEDITERRANEAN_HEX);
  }
  if (meanTempC < 10.0 || absLat >= 50.0) {
    return hexToLinearRgb(ROCK_TINT_ALPINE_HEX);
  }
  return hexToLinearRgb(ROCK_TINT_TEMPERATE_HEX);
}

function formatUtcDateIso(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function roundToQuarterDegree(deg: number): number {
  return Math.round(deg * 4) / 4;
}

/**
 * Builds the Open-Meteo archive URL covering the trailing 365 days ending
 * 7 days prior to `nowDate` (UTC) to avoid ERA5-Land publication lag.
 */
export function buildOpenMeteoArchiveUrl(
  lat: number,
  lon: number,
  nowDate = new Date()
): string {
  const end = new Date(
    Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate() - 7)
  );
  const start = new Date(end.getTime() - 364 * 24 * 60 * 60 * 1000);
  const startStr = formatUtcDateIso(start);
  const endStr = formatUtcDateIso(end);
  return (
    `${OPEN_METEO_ARCHIVE_ENDPOINT}` +
    `?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&start_date=${startStr}&end_date=${endStr}` +
    `&daily=precipitation_sum,temperature_2m_mean&timezone=UTC`
  );
}

/**
 * Computes De Martonne aridity index and normalized `[0, 1]` aridity factor
 * from daily precipitation totals (mm) and daily mean temperatures (°C).
 */
export function computeDeMartonneClimate(
  precipDaily: ReadonlyArray<number | null | undefined>,
  tempDaily: ReadonlyArray<number | null | undefined>,
  lat: number,
  lon: number,
  source: ClimateSource = 'open-meteo',
  fetchedAtMs = Date.now()
): ClimateSummary | null {
  let precipSum = 0;
  let validPrecipDays = 0;
  for (let i = 0; i < precipDaily.length; i++) {
    const v = precipDaily[i];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      precipSum += v;
      validPrecipDays++;
    }
  }

  let tempSum = 0;
  let validTempDays = 0;
  for (let i = 0; i < tempDaily.length; i++) {
    const v = tempDaily[i];
    if (typeof v === 'number' && Number.isFinite(v)) {
      tempSum += v;
      validTempDays++;
    }
  }

  if (validPrecipDays < 30 || validTempDays < 30) {
    return null;
  }

  // Annualize gently if a handful of trailing days were null
  const annualPrecipMm = precipSum * (365 / validPrecipDays);
  const meanTempC = tempSum / validTempDays;
  const martonne = annualPrecipMm / Math.max(meanTempC + 10.0, 1.0);
  const aridity = clamp(1.0 - (martonne - 8.0) / 47.0, 0.0, 1.0);

  const roundedTempC = Math.round(meanTempC * 10) / 10;
  const roundedAridity = Math.round(aridity * 1000) / 1000;
  const rockTint = deriveRegionalRockTint({
    meanTempC: roundedTempC,
    aridity: roundedAridity,
    lat,
  }).hex;

  return {
    annualPrecipMm: Math.round(annualPrecipMm),
    meanTempC: roundedTempC,
    martonne: Math.round(martonne * 10) / 10,
    aridity: roundedAridity,
    rockTint,
    latBucket: roundToQuarterDegree(lat),
    lonBucket: roundToQuarterDegree(lon),
    source,
    fetchedAtMs,
  };
}

/**
 * Estimates regional alpine/arctic treeline elevation (m ASL) from latitude.
 * Examples:
 *  - Southern Spain / Jaén (37.8°N): ~2,949 m
 *  - Alps (46.0°N): ~2,250 m
 *  - Arctic Norway (68.7°N): ~320 m
 */
export function computeTreelineElevationM(originLatRaw: number): number {
  const absLat = Math.abs(Number.isFinite(originLatRaw) ? originLatRaw : 46);
  return Math.round(clamp(3100 - Math.max(absLat - 36, 0) * 85, 220, 3100));
}

/**
 * Returns true for humid West-Coast temperate rainforest conifer belts (Pacific NW,
 * Humboldt/Northern California, British Columbia, Southern Chile, NZ West Coast).
 * When `lon` is omitted by legacy callers, defaults to true for backward compatibility.
 */
function isPacificCoastalConiferBelt(lat: number, lon?: number): boolean {
  if (!Number.isFinite(lon)) return true;
  const l = lon!;
  if (lat >= 36 && lat <= 56 && l >= -145 && l <= -114) return true;
  if (lat <= -36 && lat >= -56 && ((l >= -76 && l <= -68) || (l >= 164 && l <= 179))) return true;
  return false;
}

/**
 * Returns true for humid/temperate Atlantic & Western/Central European lowlands
 * (Brittany, Normandy, UK, Ireland, Flanders, Benelux, Northern France, Western Germany)
 * where natural lowland woodland & bocage hedgerows are predominantly deciduous broadleaf.
 */
function isTemperateAtlanticEurope(lat: number, lon?: number): boolean {
  if (!Number.isFinite(lon)) return false;
  const l = lon!;
  return lat >= 41 && lat < 55 && l >= -12 && l <= 35;
}

/**
 * Computes climate-, latitude-, longitude-, and elevation-aware conifer fraction (`0..1`)
 * so warm lowlands (e.g. Jaén olive hills) and humid Atlantic European lowlands (Brittany,
 * Normandy, UK, Flanders) stay deciduous broadleaf while Pacific NW coastal belts (Humboldt)
 * and boreal/alpine regions (Norway, Alps) remain conifer-rich.
 */
export function computeElevationConiferRatio(params: {
  aridity: number;
  meanTempC: number;
  lat: number;
  lon?: number;
  elevationM: number;
}): number {
  const aridity = clamp(Number.isFinite(params.aridity) ? params.aridity : 0.35, 0, 1);
  const meanTempC = Number.isFinite(params.meanTempC) ? params.meanTempC : 12;
  const lat = Number.isFinite(params.lat) ? params.lat : 46;
  const absLat = Math.abs(lat);
  const elevationM = Number.isFinite(params.elevationM) ? params.elevationM : 200;

  // 1. Humid coastal conifer belts (e.g. Humboldt / Pacific NW) stay conifer-rich down to sea level
  if (
    aridity < 0.25 &&
    absLat < 52 &&
    meanTempC >= 8.5 &&
    isPacificCoastalConiferBelt(lat, params.lon)
  ) {
    const t = aridity / 0.25;
    const elevBoost = clamp((elevationM - 300) / 1000, 0, 0.06);
    return clamp(lerp(0.88, 0.75, t) + elevBoost, 0.75, 0.88);
  }

  // 1b. Humid/temperate Atlantic & Western/Central European lowlands (Brittany, Normandy, UK,
  //     Flanders, Benelux): oak/beech/ash deciduous countryside below ~420 m (0.08..0.16 conifers),
  //     ramping smoothly into montane spruce/pine across 420 m -> 1250 m (Vosges, Jura, Alps).
  if (isTemperateAtlanticEurope(lat, params.lon) && meanTempC >= 8.5 && elevationM < 1250) {
    const lowConifer = clamp(lerp(0.14, 0.08, clamp((meanTempC - 9.0) / 5.0, 0, 1)), 0.08, 0.16);
    if (elevationM <= 420) {
      return lowConifer;
    }
    const montaneT = clamp((elevationM - 420) / 830, 0, 1);
    const montaneSmooth = montaneT * montaneT * (3 - 2 * montaneT);
    return clamp(lerp(lowConifer, 0.64, montaneSmooth), 0.08, 0.66);
  }

  // 2. Cool temperate / boreal / sub-arctic (e.g. Norway, Alps): 0.55-0.80 below treeline,
  //    mixing hardy broadleaves/birch near low coastal valleys
  if (meanTempC < 10.0 || absLat >= 52) {
    const treelineM = computeTreelineElevationM(absLat);
    const valleyMix = clamp(elevationM / Math.max(180, treelineM * 0.55), 0, 1);
    const coolFactor = clamp((10.0 - meanTempC) / 10.0, 0, 1) * 0.08;
    const humFactor = clamp((0.5 - aridity) / 0.5, 0, 1) * 0.05;
    return clamp(lerp(0.55, 0.78, valleyMix) + coolFactor + humFactor, 0.55, 0.80);
  }

  // 3. Warm Mediterranean / dry regions (meanTempC >= 13.5°C):
  //    Lowlands (<900m) stay 0.00-0.06; mountain ramp 900m->1500m climbs 0.06->0.55
  if (meanTempC >= 13.5) {
    if (elevationM < 900) {
      const lowFrac = clamp(elevationM / 900, 0, 1);
      // Slight cooling relief near 900m, near-zero pines on lowland olive hills
      return clamp(lerp(0.0, 0.06, lowFrac * lowFrac), 0.0, 0.06);
    }
    const mtnFrac = clamp((elevationM - 900) / 600, 0, 1);
    return clamp(lerp(0.06, 0.55, mtnFrac), 0.06, 0.55);
  }

  // 4. Moderate temperate (10.0 <= meanTempC < 13.5°C, aridity >= 0.25, absLat < 52)
  const warmT = (meanTempC - 10.0) / 3.5; // 0 = cool, 1 = warm
  const elevBoost = clamp((elevationM - 500) / 1000, 0, 0.30);
  const aridPenalty = clamp((aridity - 0.25) / 0.65, 0, 0.20);
  return clamp(lerp(0.54, 0.28, warmT) + elevBoost - aridPenalty, 0.06, 0.68);
}

/**
 * Maps `(aridity, meanTempC, avgElevationM, lat, lon)` directly to conifer share,
 * tree height scaling, and forest density factor for worker scatter.
 */
export function deriveClimateForestProfile(
  aridityRaw: number,
  meanTempCRaw = 12,
  avgElevationMRaw = 200,
  latRaw = 46,
  lonRaw?: number
): ClimateForestProfile {
  const aridity = clamp(Number.isFinite(aridityRaw) ? aridityRaw : 0.35, 0, 1);
  const meanTempC = Number.isFinite(meanTempCRaw) ? meanTempCRaw : 12;
  const avgElevationM = Number.isFinite(avgElevationMRaw) ? avgElevationMRaw : 200;
  const lat = Number.isFinite(latRaw) ? latRaw : 46;

  const coniferRatio = computeElevationConiferRatio({
    aridity,
    meanTempC,
    lat,
    lon: lonRaw,
    elevationM: avgElevationM,
  });

  if (aridity < 0.25) {
    const t = aridity / 0.25; // 0 = rainiest coastal, 1 = edge of humid temperate
    if (isTemperateAtlanticEurope(lat, lonRaw) && meanTempC >= 8.5 && avgElevationM < 750) {
      return {
        aridity,
        coniferRatio,
        treeHeightScale: clamp(lerp(1.18, 1.08, t), 1.06, 1.20),
        forestDensityScale: clamp(lerp(1.24, 1.12, t), 1.10, 1.26),
        band: 'humid_temperate',
      };
    }
    return {
      aridity,
      coniferRatio,
      treeHeightScale: clamp(lerp(1.60, 1.35, t), 1.35, 1.60),
      forestDensityScale: clamp(lerp(1.32, 1.18, t), 1.15, 1.35),
      band: 'humid_conifer',
    };
  }

  if (aridity < 0.45) {
    const t = (aridity - 0.25) / 0.20;
    return {
      aridity,
      coniferRatio,
      treeHeightScale: lerp(1.22, 1.06, t),
      forestDensityScale: lerp(1.08, 0.96, t),
      band: 'humid_temperate',
    };
  }

  if (aridity < 0.68) {
    const t = (aridity - 0.45) / 0.23;
    return {
      aridity,
      coniferRatio,
      treeHeightScale: lerp(1.15, 0.95, t),
      forestDensityScale: lerp(0.92, 0.72, t),
      band: 'mediterranean',
    };
  }

  const t = (aridity - 0.68) / 0.32;
  return {
    aridity,
    coniferRatio,
    treeHeightScale: lerp(0.96, 0.78, t),
    forestDensityScale: lerp(0.68, 0.42, t),
    band: 'arid',
  };
}

/**
 * Offline fallback climate estimate derived from latitude and elevation so
 * route loading never stalls when Open-Meteo is unreachable.
 */
export function buildFallbackClimateSummary(
  lat: number,
  lon: number,
  avgElevationM = 200
): ClimateSummary {
  const absLat = Math.abs(Number.isFinite(lat) ? lat : 46);
  const elev = Number.isFinite(avgElevationM) ? avgElevationM : 200;

  let annualPrecipMm = 820;
  let meanTempC = 12.5;
  if (absLat >= 48) {
    annualPrecipMm = 850;
    meanTempC = 10.5;
  } else if (absLat >= 40 && elev >= 900) {
    annualPrecipMm = 950;
    meanTempC = 7.5;
  } else if (absLat >= 32 && absLat < 44) {
    annualPrecipMm = elev >= 1100 ? 480 : 620;
    meanTempC = elev >= 1100 ? 9.5 : 15.0;
  } else if (absLat < 32) {
    annualPrecipMm = 420;
    meanTempC = 20.5;
  }

  const martonne = annualPrecipMm / Math.max(meanTempC + 10.0, 1.0);
  const aridity = clamp(1.0 - (martonne - 8.0) / 47.0, 0.0, 1.0);

  const roundedTempC = Math.round(meanTempC * 10) / 10;
  const roundedAridity = Math.round(aridity * 1000) / 1000;
  const rockTint = deriveRegionalRockTint({
    meanTempC: roundedTempC,
    aridity: roundedAridity,
    lat,
  }).hex;

  return {
    annualPrecipMm: Math.round(annualPrecipMm),
    meanTempC: roundedTempC,
    martonne: Math.round(martonne * 10) / 10,
    aridity: roundedAridity,
    rockTint,
    latBucket: roundToQuarterDegree(lat),
    lonBucket: roundToQuarterDegree(lon),
    source: 'fallback',
    fetchedAtMs: Date.now(),
  };
}

function encodeJsonBuffer(value: unknown): ArrayBuffer {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function decodeJsonBuffer<T>(buffer: ArrayBuffer): T | null {
  try {
    const text = new TextDecoder().decode(new Uint8Array(buffer));
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

const memoryClimateCache = new Map<string, ClimateSummary>();
const inFlightClimate = new Map<string, Promise<ClimateSummary>>();

/**
 * Fetches (or loads from IndexedDB cache) the trailing 365-day De Martonne
 * climate summary for `(midLat, midLon)` with a strict `2.5 s` timeout and
 * non-blocking fallback.
 */
export async function fetchRouteClimateSummary(
  midLat: number,
  midLon: number,
  avgElevationM = 200,
  options: { timeoutMs?: number; skipNetwork?: boolean } = {}
): Promise<ClimateSummary> {
  if (!Number.isFinite(midLat) || !Number.isFinite(midLon)) {
    return buildFallbackClimateSummary(46, 6, avgElevationM);
  }

  const key = makeClimateCacheKey(midLat, midLon);
  const now = Date.now();

  const mem = memoryClimateCache.get(key);
  if (mem && now - mem.fetchedAtMs < CLIMATE_CACHE_TTL_MS) {
    return { ...mem, source: 'cache' };
  }

  const pending = inFlightClimate.get(key);
  if (pending) return pending;

  const task = (async (): Promise<ClimateSummary> => {
    try {
      // 1. Check IndexedDB cache first (instant offline hit)
      const cachedBuf = await sharedTileCache.get(key);
      if (cachedBuf) {
        const parsed = decodeJsonBuffer<ClimateSummary>(cachedBuf);
        if (
          parsed &&
          Number.isFinite(parsed.annualPrecipMm) &&
          Number.isFinite(parsed.meanTempC) &&
          Number.isFinite(parsed.aridity) &&
          now - parsed.fetchedAtMs < CLIMATE_CACHE_TTL_MS
        ) {
          const rockTint =
            typeof parsed.rockTint === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.rockTint)
              ? parsed.rockTint
              : deriveRegionalRockTint({
                  meanTempC: parsed.meanTempC,
                  aridity: parsed.aridity,
                  lat: midLat,
                }).hex;
          const hit: ClimateSummary = { ...parsed, rockTint, source: 'cache' };
          memoryClimateCache.set(key, hit);
          return hit;
        }
      }

      if (options.skipNetwork || typeof fetch === 'undefined') {
        return buildFallbackClimateSummary(midLat, midLon, avgElevationM);
      }

      // 2. Query Open-Meteo Archive API with strict 2.5 s timeout
      const url = buildOpenMeteoArchiveUrl(midLat, midLon);
      const timeoutMs = options.timeoutMs ?? CLIMATE_FETCH_TIMEOUT_MS;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;

      interface OpenMeteoArchiveResponse {
        daily?: {
          precipitation_sum?: Array<number | null>;
          temperature_2m_mean?: Array<number | null>;
        };
      }

      let daily: OpenMeteoArchiveResponse['daily'] | undefined;
      try {
        const resp = await fetch(url, { mode: 'cors', signal: controller?.signal });
        if (resp.ok) {
          const parsed = (await resp.json()) as OpenMeteoArchiveResponse;
          daily = parsed?.daily;
        }
      } finally {
        if (timer !== null) clearTimeout(timer);
      }

      const computed =
        daily && Array.isArray(daily.precipitation_sum) && Array.isArray(daily.temperature_2m_mean)
          ? computeDeMartonneClimate(
              daily.precipitation_sum,
              daily.temperature_2m_mean,
              midLat,
              midLon,
              'open-meteo',
              Date.now()
            )
          : null;

      if (computed) {
        memoryClimateCache.set(key, computed);
        void sharedTileCache.put(key, encodeJsonBuffer(computed));
        return computed;
      }

      return buildFallbackClimateSummary(midLat, midLon, avgElevationM);
    } catch {
      return buildFallbackClimateSummary(midLat, midLon, avgElevationM);
    } finally {
      inFlightClimate.delete(key);
    }
  })();

  inFlightClimate.set(key, task);
  return task;
}

/**
 * Formats the concise telemetry overlay string: `Clim: {mm}mm {temp}C arid={0.00}`
 */
export function formatClimateTelemetry(summary: ClimateSummary | null | undefined): string {
  if (!summary) return '--';
  const mm = Math.round(summary.annualPrecipMm);
  const temp = summary.meanTempC.toFixed(1);
  const arid = summary.aridity.toFixed(2);
  return `${mm}mm ${temp}C arid=${arid}`;
}
