/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { appHeavyStorage, type StorageLike } from './appStorage.ts';
import { getElevationAtDistance } from './track.ts';
import type { CourseRoute, RouteTheme, SceneryBiomeId } from './types.ts';

export type ClimateAridityBand = 'arid' | 'semi-arid' | 'mediterranean' | 'humid';

export type SatelliteGroundCoverKind = 'forest' | 'meadow' | 'bare' | 'water' | 'unknown';

export interface RouteClimateSample {
  distFrac: number;
  lat: number;
  lon: number;
  elevM: number;
  precipMm: number;
  meanTempC: number;
  aridityIndex: number;
  band: ClimateAridityBand;
}

export interface RouteClimateProfile {
  courseId: string;
  courseName: string;
  source: 'cache' | 'open-meteo' | 'fallback';
  samples: RouteClimateSample[];
  meanAridityIndex: number;
  meanTempC: number;
}

export interface RouteClimateInterpolated {
  aridityIndex: number;
  meanTempC: number;
  precipMm: number;
  band: ClimateAridityBand;
}

export interface ClimateClutterWeights {
  treeWeight: number;
  shrubWeight: number;
  rockWeight: number;
  grassWeight: number;
  allowWarmDesertYucca: boolean;
  isAboveTreeline: boolean;
}

export const CLIMATE_CACHE_KEY_PREFIX = 'cp_climate_v1_';
const OPEN_METEO_TIMEOUT_MS = 4500;

const inMemoryProfileCache = new Map<string, RouteClimateProfile>();

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Quantizes latitude or longitude to a 0.25-degree grid (`Math.round(deg * 4) / 4`)
 * so nearby routes share cached climate records permanently.
 */
export function quantizeClimateCoord(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const q = Math.round(deg * 4) / 4;
  return Object.is(q, -0) ? 0 : q;
}

/**
 * Builds the IndexedDB cache key `cp_climate_v1_{qLat}_{qLon}` for a coordinate.
 */
export function buildClimateCacheKey(lat: number, lon: number): string {
  const qLat = quantizeClimateCoord(lat).toFixed(2);
  const qLon = quantizeClimateCoord(lon).toFixed(2);
  return `${CLIMATE_CACHE_KEY_PREFIX}${qLat}_${qLon}`;
}

/**
 * Computes the De Martonne Aridity Index:
 *   `I = annualPrecipMm / Math.max(1, meanTempC + 10)`
 */
export function computeDeMartonneAridityIndex(annualPrecipMm: number, meanTempC: number): number {
  const safePrecip = Number.isFinite(annualPrecipMm) ? Math.max(0, annualPrecipMm) : 0;
  const safeTemp = Number.isFinite(meanTempC) ? meanTempC : 12;
  return safePrecip / Math.max(1, safeTemp + 10);
}

/**
 * Classifies a De Martonne Aridity Index `I` into one of four ecological bands:
 * - `arid`: `I < 10`
 * - `semi-arid`: `10 <= I < 20`
 * - `mediterranean`: `20 <= I < 30`
 * - `humid`: `I >= 30`
 */
export const ARID_SCRUB_CUTOFF_INDEX = 12;
export const SEMI_ARID_SCRUB_CUTOFF_INDEX = 20;

export function classifyClimateAridityBand(aridityIndex: number): ClimateAridityBand {
  if (!Number.isFinite(aridityIndex) || aridityIndex < 10) return 'arid';
  if (aridityIndex < 20) return 'semi-arid';
  if (aridityIndex < 30) return 'mediterranean';
  return 'humid';
}

/**
 * Returns true for arid (`I < 12`) and semi-arid (`12 <= I < 20`, e.g. Sedona) climates where
 * wild terrain transitions from tall forest canopies to desert scrubland & compact juniper pockets.
 */
export function isAridOrSemiAridClimate(aridityIndex: number): boolean {
  return Number.isFinite(aridityIndex) && aridityIndex < SEMI_ARID_SCRUB_CUTOFF_INDEX;
}

/**
 * Computes the wild tree spawn multiplier `[0..1]` from De Martonne Aridity Index,
 * applying a strict scrub override even inside dry OSM `wood`/`forest` polygons.
 */
export function computeWildAridTreeAllowance(
  aridityIndex: number,
  pixelCover: SatelliteGroundCoverKind = 'unknown',
  hasOsmWood = false
): number {
  const safeI = clamp(Number.isFinite(aridityIndex) ? aridityIndex : 30, 0, 80);
  if (safeI < ARID_SCRUB_CUTOFF_INDEX) {
    return hasOsmWood || pixelCover === 'forest' ? 0.06 : 0.0;
  }
  if (safeI < SEMI_ARID_SCRUB_CUTOFF_INDEX) {
    const t = (safeI - ARID_SCRUB_CUTOFF_INDEX) / (SEMI_ARID_SCRUB_CUTOFF_INDEX - ARID_SCRUB_CUTOFF_INDEX);
    if (hasOsmWood || pixelCover === 'forest') {
      return 0.08 + 0.14 * t;
    }
    if (pixelCover === 'bare') {
      return 0.0;
    }
    return 0.02 + 0.06 * t;
  }
  if (safeI < 28) {
    const t = (safeI - SEMI_ARID_SCRUB_CUTOFF_INDEX) / 8;
    return hasOsmWood || pixelCover === 'forest' ? 0.55 + 0.45 * t : 0.30 + 0.70 * t;
  }
  return 1.0;
}

/**
 * Classifies an RGB pixel from the Stage A overview satellite canvas into
 * `'water' | 'forest' | 'meadow' | 'bare'` using green-excess (`g - 0.5 * (r + b)`),
 * luminance, and warmth (`r - b`).
 */
export function classifySatelliteRgbGroundCover(
  r: number,
  g: number,
  b: number
): SatelliteGroundCoverKind {
  if (b > r + 18 && b > g + 6 && b < 210) {
    return 'water';
  }
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const greenExcess = g - 0.5 * (r + b);
  const warmth = r - b;

  // Dark lush green or deep olive conifer canopy
  if (
    (greenExcess >= 9 && lum < 138) ||
    (greenExcess >= 4 && g >= r - 2 && lum >= 26 && lum <= 108)
  ) {
    return 'forest';
  }

  // Bright yellow-green pasture, meadow, or grassy valley floor
  if (greenExcess >= 6 && lum >= 95 && warmth < 48) {
    return 'meadow';
  }

  // Tan, ochre, terracotta, scree, dry scrub, or bare rock
  if (warmth >= 16 || greenExcess < 3.5 || lum > 165) {
    return 'bare';
  }

  return greenExcess >= 4 ? 'meadow' : 'bare';
}

/**
 * Instant, deterministic offline climate fallback from route biome/theme, latitude,
 * longitude, and elevation ASL. Never throws and never blocks race startup.
 */
export function estimateFallbackClimateSample(
  lat: number,
  lon: number,
  elevM: number,
  distFrac = 0.5,
  biomeOrTheme?: RouteTheme | SceneryBiomeId | string | null
): RouteClimateSample {
  const safeLat = Number.isFinite(lat) ? lat : 45.0;
  const safeLon = Number.isFinite(lon) ? lon : 6.0;
  const safeElev = Number.isFinite(elevM) ? Math.max(0, elevM) : 350;
  const absLat = Math.abs(safeLat);

  // Sea-level baseline temperature from latitude + altitude lapse rate (-6.0°C / 1000m)
  const seaLevelTempC = clamp(28.5 - absLat * 0.42, -4, 30);
  let meanTempC = seaLevelTempC - (safeElev / 1000) * 6.0;

  let basePrecipMm = 760;
  const theme = (biomeOrTheme ?? '').toLowerCase();

  if (theme === 'desert') {
    basePrecipMm = 140;
    meanTempC = Math.max(meanTempC, 19.5 - (safeElev / 1000) * 5.2);
  } else if (theme === 'arid') {
    basePrecipMm = 280;
    meanTempC = Math.max(meanTempC, 15.0 - (safeElev / 1000) * 5.5);
  } else if (theme === 'mediterranean' || theme === 'tuscany') {
    basePrecipMm = 560;
    meanTempC = clamp(meanTempC + 2.0, 9, 21);
  } else if (theme === 'front-range') {
    // Colorado Front Range: semi-arid high plains/foothills (~350mm, ~11°C) climbing into subalpine forest (~640mm)
    basePrecipMm = safeElev >= 2100 ? 640 : 350;
    meanTempC = Math.max(meanTempC, 12.2 - Math.max(0, safeElev - 1500) * 0.0062);
  } else if (theme === 'alpine' || theme === 'alpine-foothills' || theme === 'nordic') {
    basePrecipMm = 1050;
  } else {
    // Geographic heuristic when theme is generic
    const isSWDesert =
      safeLon >= -120 && safeLon <= -103 && safeLat >= 24 && safeLat <= 39 && safeElev < 1850;
    const isSubtropicalDryBelt = absLat >= 18 && absLat <= 34 && safeElev < 1600;
    if (isSWDesert) {
      basePrecipMm = safeElev < 1100 ? 175 : 310;
    } else if (isSubtropicalDryBelt && (safeLon < -100 || (safeLon > -15 && safeLon < 55))) {
      basePrecipMm = 240;
    } else if (safeElev >= 1600) {
      basePrecipMm = 880;
    }
  }

  // Orographic precipitation boost with altitude in mountain ranges
  const elevPrecipBoost =
    theme === 'desert' ? 1.0 : 1.0 + clamp((safeElev - 800) / 3200, 0, 0.45);
  const precipMm = Math.round(basePrecipMm * elevPrecipBoost);
  const roundedTempC = Math.round(meanTempC * 10) / 10;
  const aridityIndex =
    Math.round(computeDeMartonneAridityIndex(precipMm, roundedTempC) * 10) / 10;

  return {
    distFrac,
    lat: safeLat,
    lon: safeLon,
    elevM: Math.round(safeElev),
    precipMm,
    meanTempC: roundedTempC,
    aridityIndex,
    band: classifyClimateAridityBand(aridityIndex),
  };
}

function extractRouteSampleCoords(
  course: CourseRoute
): Array<{ distFrac: number; lat: number; lon: number; elevM: number }> {
  const totalKm = Math.max(0.1, course.totalDistanceKm || 10);
  const totalM = totalKm * 1000;
  const fracs = totalKm >= 25 ? [0.0, 0.5, 1.0] : [0.5];

  const gpx = course.gpxTrackPoints;
  const geo = course.geoPoints;

  return fracs.map((distFrac) => {
    const targetM = distFrac * totalM;
    const elevM = getElevationAtDistance(targetM, course);
    if (Array.isArray(gpx) && gpx.length >= 2) {
      const idx = clamp(Math.round(distFrac * (gpx.length - 1)), 0, gpx.length - 1);
      const pt = gpx[idx];
      return {
        distFrac,
        lat: pt.lat,
        lon: pt.lon,
        elevM: Number.isFinite(pt.ele) ? pt.ele : elevM,
      };
    }
    if (Array.isArray(geo) && geo.length >= 2) {
      const idx = clamp(Math.round(distFrac * (geo.length - 1)), 0, geo.length - 1);
      const pt = geo[idx];
      return {
        distFrac,
        lat: pt[0],
        lon: pt[1],
        elevM,
      };
    }
    return {
      distFrac,
      lat: 45.0,
      lon: 6.0,
      elevM: Number.isFinite(elevM) ? elevM : 400,
    };
  });
}

function buildFallbackProfileForCourse(
  course: CourseRoute,
  biomeOrTheme?: RouteTheme | SceneryBiomeId | string | null
): RouteClimateProfile {
  const coords = extractRouteSampleCoords(course);
  const samples = coords.map((c) =>
    estimateFallbackClimateSample(
      c.lat,
      c.lon,
      c.elevM,
      c.distFrac,
      biomeOrTheme ?? course.theme
    )
  );
  let sumI = 0;
  let sumT = 0;
  for (let i = 0; i < samples.length; i++) {
    sumI += samples[i].aridityIndex;
    sumT += samples[i].meanTempC;
  }
  return {
    courseId: course.id,
    courseName: course.name,
    source: 'fallback',
    samples,
    meanAridityIndex: Math.round((sumI / samples.length) * 10) / 10,
    meanTempC: Math.round((sumT / samples.length) * 10) / 10,
  };
}

function formatUtcDateYYYYMMDD(ms: number): string {
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface CachedCoordClimateRecord {
  qLat: number;
  qLon: number;
  precipMm: number;
  meanTempC: number;
  aridityIndex: number;
  band: ClimateAridityBand;
  updatedAt: number;
}

async function fetchOrLoadCoordClimate(
  lat: number,
  lon: number,
  elevM: number,
  distFrac: number,
  biomeOrTheme: RouteTheme | SceneryBiomeId | string | null | undefined,
  storage: StorageLike,
  fetchImpl?: typeof fetch
): Promise<{ sample: RouteClimateSample; source: 'cache' | 'open-meteo' | 'fallback' }> {
  const cacheKey = buildClimateCacheKey(lat, lon);
  try {
    const raw = storage.getItem(cacheKey);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CachedCoordClimateRecord>;
      if (
        typeof parsed.precipMm === 'number' &&
        typeof parsed.meanTempC === 'number' &&
        typeof parsed.aridityIndex === 'number' &&
        Number.isFinite(parsed.aridityIndex)
      ) {
        return {
          source: 'cache',
          sample: {
            distFrac,
            lat,
            lon,
            elevM: Math.round(elevM),
            precipMm: parsed.precipMm,
            meanTempC: parsed.meanTempC,
            aridityIndex: parsed.aridityIndex,
            band: classifyClimateAridityBand(parsed.aridityIndex),
          },
        };
      }
    }
  } catch {
    // Ignore malformed cache entry
  }

  const activeFetch = fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!activeFetch) {
    return {
      source: 'fallback',
      sample: estimateFallbackClimateSample(lat, lon, elevM, distFrac, biomeOrTheme),
    };
  }

  const qLat = quantizeClimateCoord(lat);
  const qLon = quantizeClimateCoord(lon);
  const nowMs = Date.now();
  const dayMs = 86_400_000;
  // Trailing 365 days ending 7 days ago to stay inside ERA5 archive completeness window
  const endMs = nowMs - 7 * dayMs;
  const startMs = endMs - 364 * dayMs;
  const startDate = formatUtcDateYYYYMMDD(startMs);
  const endDate = formatUtcDateYYYYMMDD(endMs);

  const url =
    `https://archive-api.open-meteo.com/v1/archive` +
    `?latitude=${qLat.toFixed(2)}&longitude=${qLon.toFixed(2)}` +
    `&start_date=${startDate}&end_date=${endDate}` +
    `&daily=precipitation_sum,temperature_2m_mean&timezone=UTC`;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), OPEN_METEO_TIMEOUT_MS);

  try {
    const resp = await activeFetch(url, controller ? { signal: controller.signal } : undefined);
    if (!resp.ok) {
      throw new Error(`Open-Meteo HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      daily?: {
        precipitation_sum?: Array<number | null>;
        temperature_2m_mean?: Array<number | null>;
      };
    };

    const precipArr = data?.daily?.precipitation_sum;
    const tempArr = data?.daily?.temperature_2m_mean;
    if (!Array.isArray(precipArr) || !Array.isArray(tempArr) || precipArr.length === 0) {
      throw new Error('Missing daily arrays');
    }

    let precipSum = 0;
    let precipValidDays = 0;
    for (let i = 0; i < precipArr.length; i++) {
      const v = precipArr[i];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        precipSum += v;
        precipValidDays++;
      }
    }

    let tempSum = 0;
    let tempValidDays = 0;
    for (let i = 0; i < tempArr.length; i++) {
      const v = tempArr[i];
      if (typeof v === 'number' && Number.isFinite(v)) {
        tempSum += v;
        tempValidDays++;
      }
    }

    if (precipValidDays < 30 || tempValidDays < 30) {
      throw new Error('Insufficient valid climate days');
    }

    const annualPrecipMm = Math.round((precipSum * 365) / precipValidDays);
    const meanTempC = Math.round((tempSum / tempValidDays) * 10) / 10;
    const aridityIndex =
      Math.round(computeDeMartonneAridityIndex(annualPrecipMm, meanTempC) * 10) / 10;
    const band = classifyClimateAridityBand(aridityIndex);

    const record: CachedCoordClimateRecord = {
      qLat,
      qLon,
      precipMm: annualPrecipMm,
      meanTempC,
      aridityIndex,
      band,
      updatedAt: nowMs,
    };
    try {
      storage.setItem(cacheKey, JSON.stringify(record));
    } catch {
      // Ignore storage quota errors
    }

    return {
      source: 'open-meteo',
      sample: {
        distFrac,
        lat,
        lon,
        elevM: Math.round(elevM),
        precipMm: annualPrecipMm,
        meanTempC,
        aridityIndex,
        band,
      },
    };
  } catch {
    return {
      source: 'fallback',
      sample: estimateFallbackClimateSample(lat, lon, elevM, distFrac, biomeOrTheme),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Returns an instant synchronous climate profile (from memory cache, IndexedDB write-through
 * cache, or biome/latitude/altitude fallback) so 3D terrain and roadside clutter never block on network I/O.
 */
export function getImmediateRouteClimateProfile(
  course: CourseRoute,
  biomeOrTheme?: RouteTheme | SceneryBiomeId | string | null,
  storage: StorageLike = appHeavyStorage
): RouteClimateProfile {
  const existing = inMemoryProfileCache.get(course.id);
  if (existing) return existing;

  const hasGeo =
    (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) ||
    (Array.isArray(course.geoPoints) && course.geoPoints.length >= 2);

  if (hasGeo) {
    const coords = extractRouteSampleCoords(course);
    const cachedSamples: RouteClimateSample[] = [];
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i];
      const raw = storage.getItem(buildClimateCacheKey(c.lat, c.lon));
      if (!raw) break;
      try {
        const parsed = JSON.parse(raw) as Partial<CachedCoordClimateRecord>;
        if (
          typeof parsed.precipMm === 'number' &&
          typeof parsed.meanTempC === 'number' &&
          typeof parsed.aridityIndex === 'number'
        ) {
          cachedSamples.push({
            distFrac: c.distFrac,
            lat: c.lat,
            lon: c.lon,
            elevM: Math.round(c.elevM),
            precipMm: parsed.precipMm,
            meanTempC: parsed.meanTempC,
            aridityIndex: parsed.aridityIndex,
            band: classifyClimateAridityBand(parsed.aridityIndex),
          });
        }
      } catch {
        break;
      }
    }

    if (cachedSamples.length === coords.length && cachedSamples.length > 0) {
      let sumI = 0;
      let sumT = 0;
      for (let i = 0; i < cachedSamples.length; i++) {
        sumI += cachedSamples[i].aridityIndex;
        sumT += cachedSamples[i].meanTempC;
      }
      const profile: RouteClimateProfile = {
        courseId: course.id,
        courseName: course.name,
        source: 'cache',
        samples: cachedSamples,
        meanAridityIndex: Math.round((sumI / cachedSamples.length) * 10) / 10,
        meanTempC: Math.round((sumT / cachedSamples.length) * 10) / 10,
      };
      inMemoryProfileCache.set(course.id, profile);
      return profile;
    }
  }

  return buildFallbackProfileForCourse(course, biomeOrTheme);
}

/**
 * Resolves the route's De Martonne Aridity Profile asynchronously via IndexedDB cache or
 * Open-Meteo Historical Archive API (1 sample for <25km routes, 3 samples for >=25km routes),
 * falling back cleanly to biome/latitude/altitude estimation if offline or timed out.
 */
export async function resolveRouteClimateProfile(
  course: CourseRoute,
  options?: {
    biomeOrTheme?: RouteTheme | SceneryBiomeId | string | null;
    storage?: StorageLike;
    fetchImpl?: typeof fetch;
    silentLog?: boolean;
  }
): Promise<RouteClimateProfile> {
  const storage = options?.storage ?? appHeavyStorage;
  const biomeOrTheme = options?.biomeOrTheme ?? course.theme;
  const hasGeo =
    (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) ||
    (Array.isArray(course.geoPoints) && course.geoPoints.length >= 2);

  if (!hasGeo) {
    const fallback = buildFallbackProfileForCourse(course, biomeOrTheme);
    inMemoryProfileCache.set(course.id, fallback);
    if (!options?.silentLog && typeof console !== 'undefined') {
      console.info('[RouteClimate]', {
        courseName: course.name,
        source: fallback.source,
        samples: fallback.samples.map((s) => ({
          distFrac: s.distFrac,
          precipMm: s.precipMm,
          meanTempC: s.meanTempC,
          aridityIndex: s.aridityIndex,
          band: s.band,
        })),
      });
    }
    return fallback;
  }

  const coords = extractRouteSampleCoords(course);
  const results = await Promise.all(
    coords.map((c) =>
      fetchOrLoadCoordClimate(
        c.lat,
        c.lon,
        c.elevM,
        c.distFrac,
        biomeOrTheme,
        storage,
        options?.fetchImpl
      )
    )
  );

  const samples = results.map((r) => r.sample);
  let source: 'cache' | 'open-meteo' | 'fallback' = 'cache';
  if (results.some((r) => r.source === 'open-meteo')) {
    source = 'open-meteo';
  } else if (results.some((r) => r.source === 'fallback')) {
    source = 'fallback';
  }

  let sumI = 0;
  let sumT = 0;
  for (let i = 0; i < samples.length; i++) {
    sumI += samples[i].aridityIndex;
    sumT += samples[i].meanTempC;
  }

  const profile: RouteClimateProfile = {
    courseId: course.id,
    courseName: course.name,
    source,
    samples,
    meanAridityIndex: Math.round((sumI / samples.length) * 10) / 10,
    meanTempC: Math.round((sumT / samples.length) * 10) / 10,
  };
  inMemoryProfileCache.set(course.id, profile);

  if (!options?.silentLog && typeof console !== 'undefined') {
    console.info('[RouteClimate]', {
      courseName: course.name,
      source: profile.source,
      samples: profile.samples.map((s) => ({
        distFrac: s.distFrac,
        precipMm: s.precipMm,
        meanTempC: s.meanTempC,
        aridityIndex: s.aridityIndex,
        band: s.band,
      })),
    });
  }

  return profile;
}

const defaultInterpolatedScratch: RouteClimateInterpolated = {
  aridityIndex: 35,
  meanTempC: 14,
  precipMm: 840,
  band: 'humid',
};

/**
 * Zero-allocation linear interpolator for `aridityIndex`, `meanTempC`, and `precipMm`
 * at normalized distance `distFrac` in `[0..1]` along the stage.
 */
export function sampleRouteClimateAt(
  profile: RouteClimateProfile | null | undefined,
  distFrac: number,
  out: RouteClimateInterpolated = defaultInterpolatedScratch
): RouteClimateInterpolated {
  if (!profile || profile.samples.length === 0) {
    out.aridityIndex = 35;
    out.meanTempC = 14;
    out.precipMm = 840;
    out.band = 'humid';
    return out;
  }

  const samples = profile.samples;
  if (samples.length === 1) {
    const s = samples[0];
    out.aridityIndex = s.aridityIndex;
    out.meanTempC = s.meanTempC;
    out.precipMm = s.precipMm;
    out.band = s.band;
    return out;
  }

  const f = clamp(Number.isFinite(distFrac) ? distFrac : 0.5, 0, 1);
  for (let i = 0; i < samples.length - 1; i++) {
    const s0 = samples[i];
    const s1 = samples[i + 1];
    if (f <= s1.distFrac || i === samples.length - 2) {
      const span = Math.max(1e-6, s1.distFrac - s0.distFrac);
      const t = clamp((f - s0.distFrac) / span, 0, 1);
      const aridity = s0.aridityIndex + (s1.aridityIndex - s0.aridityIndex) * t;
      out.aridityIndex = aridity;
      out.meanTempC = s0.meanTempC + (s1.meanTempC - s0.meanTempC) * t;
      out.precipMm = s0.precipMm + (s1.precipMm - s0.precipMm) * t;
      out.band = classifyClimateAridityBand(aridity);
      return out;
    }
  }

  const last = samples[samples.length - 1];
  out.aridityIndex = last.aridityIndex;
  out.meanTempC = last.meanTempC;
  out.precipMm = last.precipMm;
  out.band = last.band;
  return out;
}

const defaultWeightsScratch: ClimateClutterWeights = {
  treeWeight: 0.55,
  shrubWeight: 0.2,
  rockWeight: 0.1,
  grassWeight: 0.15,
  allowWarmDesertYucca: false,
  isAboveTreeline: false,
};

/**
 * Constant-Budget Clutter Weight Solver:
 * Keeps total visual density constant (`treeWeight + shrubWeight + rockWeight + grassWeight === 1.0`)
 * across all aridity bands, local satellite ground-cover pixels, and subalpine/alpine elevations,
 * smoothly swapping wild trees for dense desert scrubland and rock outcrops across arid & semi-arid zones.
 */
export function solveClimateClutterWeights(
  aridityIndex: number,
  meanTempC: number,
  absElevM: number,
  treelineM: number,
  pixelCover: SatelliteGroundCoverKind = 'unknown',
  hasOsmWood = false,
  out: ClimateClutterWeights = defaultWeightsScratch
): ClimateClutterWeights {
  const safeI = clamp(Number.isFinite(aridityIndex) ? aridityIndex : 30, 0, 80);

  // 1. Continuous piecewise-linear interpolation across the De Martonne aridity bands:
  //    - Arid (I <= 5):          tree=0.005, shrub=0.475, rock=0.47, grass=0.05
  //    - Arid Cutoff (I = 12):   tree=0.015, shrub=0.565, rock=0.32, grass=0.10
  //    - Semi-Arid (I = 20):     tree=0.04,  shrub=0.28,  rock=0.14, grass=0.54 (open shortgrass prairie/steppe)
  //    - Mediterranean (I = 25): tree=0.22,  shrub=0.32,  rock=0.16, grass=0.30
  //    - Humid (I >= 35):        tree=0.55,  shrub=0.20,  rock=0.10, grass=0.15
  let treeW: number;
  let shrubW: number;
  let rockW: number;
  let grassW: number;

  if (safeI <= 5) {
    treeW = 0.005;
    shrubW = 0.475;
    rockW = 0.47;
    grassW = 0.05;
  } else if (safeI < ARID_SCRUB_CUTOFF_INDEX) {
    const t = (safeI - 5) / (ARID_SCRUB_CUTOFF_INDEX - 5);
    treeW = 0.005 + (0.015 - 0.005) * t;
    shrubW = 0.475 + (0.565 - 0.475) * t;
    rockW = 0.47 + (0.32 - 0.47) * t;
    grassW = 0.05 + (0.10 - 0.05) * t;
  } else if (safeI < SEMI_ARID_SCRUB_CUTOFF_INDEX) {
    const t = (safeI - ARID_SCRUB_CUTOFF_INDEX) / (SEMI_ARID_SCRUB_CUTOFF_INDEX - ARID_SCRUB_CUTOFF_INDEX);
    treeW = 0.015 + (0.04 - 0.015) * t;
    shrubW = 0.565 + (0.28 - 0.565) * t;
    rockW = 0.32 + (0.14 - 0.32) * t;
    grassW = 0.10 + (0.54 - 0.10) * t;
  } else if (safeI < 25) {
    const t = (safeI - SEMI_ARID_SCRUB_CUTOFF_INDEX) / (25 - SEMI_ARID_SCRUB_CUTOFF_INDEX);
    treeW = 0.04 + (0.22 - 0.04) * t;
    shrubW = 0.28 + (0.32 - 0.28) * t;
    rockW = 0.14 + (0.16 - 0.14) * t;
    grassW = 0.54 + (0.30 - 0.54) * t;
  } else if (safeI < 35) {
    const t = (safeI - 25) / 10;
    treeW = 0.22 + (0.55 - 0.22) * t;
    shrubW = 0.32 + (0.20 - 0.32) * t;
    rockW = 0.16 + (0.10 - 0.16) * t;
    grassW = 0.30 + (0.15 - 0.30) * t;
  } else {
    treeW = 0.55;
    shrubW = 0.20;
    rockW = 0.10;
    grassW = 0.15;
  }

  // 2. Local satellite pixel & dry-forest scrub override modulation (preserving constant sum = 1.0)
  if (!hasOsmWood) {
    if (safeI < ARID_SCRUB_CUTOFF_INDEX) {
      // Arid desert: zero wild trees except tiny localized juniper/riparian pockets
      if (pixelCover !== 'forest') {
        const freed = treeW;
        treeW = 0;
        shrubW += freed * 0.55;
        rockW += freed * 0.45;
      } else {
        const nextTree = Math.min(0.06, treeW + 0.045);
        treeW = nextTree;
        shrubW += 0.08;
        rockW = Math.max(0.18, rockW - 0.125);
      }
    } else if (safeI < SEMI_ARID_SCRUB_CUTOFF_INDEX) {
      // Semi-arid: scrubland & rare gnarled juniper pockets
      if (pixelCover === 'bare') {
        const freed = treeW;
        treeW = 0;
        shrubW += freed * 0.40;
        rockW += freed * 0.60;
      } else if (pixelCover === 'forest') {
        treeW = Math.min(0.11, treeW + 0.045);
        shrubW += 0.08;
        rockW = Math.max(0.16, rockW - 0.125);
      }
    } else {
      // Mediterranean & Humid: suppress trees on bare rock / open meadow pastures
      if (pixelCover === 'bare') {
        const keepFrac = 0.08;
        const freed = treeW * (1 - keepFrac);
        treeW *= keepFrac;
        rockW += freed * 0.65;
        shrubW += freed * 0.35;
      } else if (pixelCover === 'meadow') {
        const keepFrac = 0.28;
        const freed = treeW * (1 - keepFrac);
        treeW *= keepFrac;
        grassW += freed * 0.55;
        shrubW += freed * 0.45;
      } else if (pixelCover === 'forest' && safeI < 30) {
        const boost = 0.14;
        treeW += boost;
        rockW = Math.max(0.08, rockW - boost * 0.5);
        shrubW = Math.max(0.18, shrubW - boost * 0.5);
      }
    }
  } else {
    // Dry-Forest Scrub Override inside arid / semi-arid OSM wood polygons (e.g. Coconino NF -> juniper scrubland)
    if (safeI < ARID_SCRUB_CUTOFF_INDEX) {
      treeW = Math.min(0.06, Math.max(treeW, 0.045));
      shrubW = Math.max(shrubW, 0.58);
      rockW = Math.max(0.20, rockW - 0.10);
    } else if (safeI < SEMI_ARID_SCRUB_CUTOFF_INDEX) {
      const t = (safeI - ARID_SCRUB_CUTOFF_INDEX) / (SEMI_ARID_SCRUB_CUTOFF_INDEX - ARID_SCRUB_CUTOFF_INDEX);
      const dryCap = 0.06 + 0.08 * t;
      treeW = Math.min(dryCap, Math.max(treeW, dryCap * 0.85));
      shrubW = Math.min(0.72, shrubW + 0.14);
      rockW = Math.max(0.14, rockW - 0.12);
    } else if (treeW < 0.38) {
      const boost = 0.38 - treeW;
      treeW = 0.38;
      rockW = Math.max(0.06, rockW - boost * 0.55);
      shrubW = Math.max(0.15, shrubW - boost * 0.45);
    }
  }

  // 3. Above-Treeline Alpine Tundra Rule: smoothly transition to high-rock / low-scrub / zero-tree tundra
  const isAboveTreeline = absElevM > treelineM;
  if (absElevM > treelineM - 220) {
    const tundraBlend = smoothstep01((absElevM - (treelineM - 220)) / 300);
    const tundraTree = 0.0;
    const tundraRock = 0.56;
    const tundraShrub = 0.34;
    const tundraGrass = 0.1;

    treeW = treeW + (tundraTree - treeW) * tundraBlend;
    rockW = rockW + (tundraRock - rockW) * tundraBlend;
    shrubW = shrubW + (tundraShrub - shrubW) * tundraBlend;
    grassW = grassW + (tundraGrass - grassW) * tundraBlend;
    if (absElevM >= treelineM + 80) {
      treeW = 0;
    }
  }

  // Normalize strictly to sum = 1.0
  const sum = Math.max(1e-6, treeW + shrubW + rockW + grassW);
  out.treeWeight = treeW / sum;
  out.shrubWeight = shrubW / sum;
  out.rockWeight = rockW / sum;
  out.grassWeight = grassW / sum;
  out.isAboveTreeline = isAboveTreeline;
  out.allowWarmDesertYucca =
    !isAboveTreeline && safeI < 12 && meanTempC > 13 && absElevM < 2100;

  return out;
}

function climateSeededRand(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * Computes 1–3 deterministic yard-tree perimeter offsets around a building footprint `(widthM x depthM)`
 * rotated by `yawRad`, placing irrigated shade trees snugly outside the walls without overlapping the roof.
 * Strictly zero heap allocations when `outOffsets` is reused across calls.
 */
export function computeBuildingYardTreeOffsets(
  widthM: number,
  depthM: number,
  yawRad: number,
  seed: number,
  salt: number,
  outOffsets: Array<{ dx: number; dz: number }>
): number {
  const maxSlots = Math.min(3, outOffsets.length);
  if (maxSlots <= 0) return 0;

  const safeW = Number.isFinite(widthM) ? Math.max(2, widthM) : 8;
  const safeD = Number.isFinite(depthM) ? Math.max(2, depthM) : 8;
  const baseRadius = Math.hypot(safeW, safeD) * 0.5;
  const targetCount = Math.min(maxSlots, 1 + Math.floor(climateSeededRand(seed, salt + 1) * 3));

  let angle = yawRad + climateSeededRand(seed, salt + 2) * Math.PI * 2;
  for (let i = 0; i < targetCount; i++) {
    if (i > 0) {
      angle += 1.45 + climateSeededRand(seed, salt + 10 + i * 7) * 1.15;
    }
    const radialDist = baseRadius + 2.4 + climateSeededRand(seed, salt + 20 + i * 7) * 3.6;
    outOffsets[i].dx = Math.cos(angle) * radialDist;
    outOffsets[i].dz = Math.sin(angle) * radialDist;
  }

  return targetCount;
}
