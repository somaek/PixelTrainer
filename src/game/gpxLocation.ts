/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  CourseSector,
  GeoCoord,
  RaceClassification,
  RouteTheme,
  SceneryPresetId,
  UrbanZone,
  UrbanZoneDensity,
} from './types.ts';
import { GpxParsedTrack, haversineDistanceMeters } from './gpxParser.ts';
import { StorageLike } from './savedRoutes.ts';
import { appHeavyStorage } from './appStorage.ts';
import { triggerBackgroundFarTerrainSampling } from './farTerrainSampler.ts';

export const OSM_PLACE_CACHE_KEY = 'velopixel_osm_place_cache_v1';
export const OSM_URBAN_ZONES_CACHE_KEY = 'velopixel_osm_urban_zones_cache_v1';
const OSM_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const OSM_MIN_INTERVAL_MS = 1100; // Respect Nominatim 1 req/sec rate limit
const URBAN_ZONE_MERGE_GAP_M = 350;
const URBAN_ZONE_MIN_LENGTH_M = 250;

export interface RouteLocationMetadata {
  startLocation: string;
  finishLocation: string;
  finishFeature?: string;
  finishElevationM?: number;
  isSummitFinish: boolean;
  raceClassification: RaceClassification;
  stageNumber?: number;
  raceSeriesName?: string;
  /** ISO 3166-1 alpha-2 country code from start-point reverse geocoding (e.g. 'FR', 'IT', 'BE') */
  startCountryCode?: string;
  /** State / region / province from start-point reverse geocoding (e.g. 'Tuscany', 'Toscana') */
  startRegion?: string;
  /** Optional county / sub-region from start-point reverse geocoding (e.g. 'Siena') */
  startCounty?: string;
  /** Populated village/town/city stretches detected along the route via OSM */
  urbanZones?: UrbanZone[];
  source: 'osm' | 'gpx-fallback';
}

export interface GpxContextHint {
  fileName?: string;
  folder?: string;
  gpxUrl?: string;
  rawName?: string;
  raceSeriesHint?: string;
  stageNumberHint?: number;
  classificationHint?: RaceClassification;
}

interface CachedOsmEntry {
  name: string;
  feature?: string;
  countryCode?: string;
  region?: string;
  county?: string;
  geoResolved?: boolean;
  ts: number;
}

const FOLDER_RACE_NAME_ALIASES: Record<string, string> = {
  TDFF26: 'Tour de France Femmes',
  'TDF 26': 'Tour de France',
  'CRO Race 2026': 'CRO Race',
  'Tour of Poyang 2026': 'Tour of Poyang',
  'Tour of Poland': 'Tour of Poland',
  'Tour de Kyushu': 'Tour de Kyushu',
};

const MOUNTAIN_PASS_KEYWORDS =
  /\b(col|collet|côte|cote|passo|mont|monte|mount|peak|summit|cima|puerto|port|alto|joux|pass|berg|horn|kopf|spitze|tête|puy|ballon|planche|alpe|ventoux|stelvio|tourmalet|galibier|izoard|bonette|madeleine|loze|saddle|crest)\b/i;


function toTitleCase(input: string): string {
  const minor = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'd', 'et', 'en', 'sur', 'aux', 'del', 'della', 'dello', 'di', 'da', 'a', 'to', 'van', 'het']);
  return input
    .trim()
    .split(/\s+/)
    .map((word, idx) => {
      if (!word) return word;
      const lower = word.toLowerCase();
      if (idx > 0 && minor.has(lower)) return lower;
      // Preserve Roman numerals & common uppercase acronyms
      if (/^(I|II|III|IV|V|VI|HC|GP|WC|TT|ITT|UCI|TDFF|TDF)$/i.test(word)) {
        return word.toUpperCase();
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

/**
 * Strips GPX noise like distance/elevation suffixes, years, circuit suffixes, and underscores.
 */
function sanitizeHintText(raw: string): string {
  return raw
    .replace(/\.gpx$/i, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b20\d{2}\b/g, ' ')
    .replace(/\b\d+\s*(?:k|km)\b(?:\s*\d+\s*m)?/gi, ' ')
    .replace(/\b\d+\s*m\b/gi, ' ')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detects whether a GPX track/route finishes on a summit or mountain pass ascent.
 */
export function detectSummitFinish(params: {
  sectors?: CourseSector[];
  points?: Array<{ distanceKm: number; smoothedElevationM?: number; ele?: number; gradient?: number }>;
  waypoints?: Array<{ name: string; lat?: number; lon?: number; ele?: number }>;
  finishCoord?: GeoCoord;
  finishElevationM?: number;
  rawName?: string;
}): {
  isSummitFinish: boolean;
  finishElevationM?: number;
  summitHintName?: string;
} {
  const { sectors = [], points = [], waypoints = [], finishCoord, rawName } = params;
  let finishEle = params.finishElevationM;

  if (finishEle === undefined && points.length > 0) {
    const lastPt = points[points.length - 1];
    const ele = lastPt.smoothedElevationM ?? lastPt.ele;
    if (ele !== undefined && Number.isFinite(ele)) {
      finishEle = Math.round(ele);
    }
  }

  // Check waypoint right at the finish (within 1.5km) for mountain pass/summit cues
  let summitWaypointName: string | undefined;
  if (finishCoord && waypoints.length > 0) {
    let bestDist = Infinity;
    for (const w of waypoints) {
      if (typeof w.lat === 'number' && typeof w.lon === 'number') {
        const d = haversineDistanceMeters(finishCoord.lat, finishCoord.lon, w.lat, w.lon);
        if (d <= 1500 && d < bestDist && MOUNTAIN_PASS_KEYWORDS.test(w.name)) {
          bestDist = d;
          summitWaypointName = w.name
            .replace(/\s+(Summit|Finish|Start)$/i, '')
            .replace(/\bFinish$/i, '')
            .trim();
        }
      }
    }
  }

  // Check last sector gradient & climb category
  const lastSector = sectors[sectors.length - 1];
  const prevSector = sectors.length >= 2 ? sectors[sectors.length - 2] : undefined;
  const climbCats = new Set(['hc', 'cat1', 'cat2', 'cat3']);

  const lastClimb =
    lastSector &&
    ((lastSector.category && climbCats.has(lastSector.category)) || lastSector.avgGradient >= 0.032);

  // Also check steep ramp right before a short sprint crest
  const tailClimb =
    lastSector &&
    lastSector.avgGradient >= 0.025 &&
    ((lastSector.endKm - lastSector.startKm) >= 1.5 ||
      (prevSector && prevSector.avgGradient >= 0.04 && (finishEle ?? 0) >= 400));

  // Check smoothed/raw elevation profile over the final ~3 km
  let finalAscentGain = 0;
  let nearMaxPeak = false;
  if (points.length >= 2) {
    const lastDistKm = points[points.length - 1].distanceKm;
    const endEle = points[points.length - 1].smoothedElevationM ?? points[points.length - 1].ele ?? 0;
    const windowStartKm = Math.max(0, lastDistKm - 3.5);
    let minEleInTail = endEle;
    let maxEleOverall = endEle;

    for (const pt of points) {
      const e = pt.smoothedElevationM ?? pt.ele ?? 0;
      if (e > maxEleOverall) maxEleOverall = e;
      if (pt.distanceKm >= windowStartKm && e < minEleInTail) {
        minEleInTail = e;
      }
    }
    finalAscentGain = endEle - minEleInTail;
    nearMaxPeak = maxEleOverall - endEle <= 30 && endEle >= 450 && finalAscentGain >= 110;
  }

  const isSummitFinish = Boolean(
    summitWaypointName ||
      lastClimb ||
      tailClimb ||
      nearMaxPeak ||
      (finalAscentGain >= 140 && (finishEle ?? 0) >= 350) ||
      (rawName && /\bSummit\b/i.test(rawName) && finalAscentGain >= 60)
  );

  return {
    isSummitFinish,
    finishElevationM: finishEle,
    summitHintName: summitWaypointName,
  };
}

/**
 * Classifies a GPX track as a stage race stage vs a one-day classic and extracts
 * normalized series name and stage number from folder/filename/GPX metadata.
 */
export function classifyRaceFromHints(hint: GpxContextHint = {}): {
  raceClassification: RaceClassification;
  stageNumber?: number;
  raceSeriesName?: string;
} {
  if (hint.classificationHint === 'stage-race') {
    const series =
      hint.raceSeriesHint ||
      (hint.folder && FOLDER_RACE_NAME_ALIASES[hint.folder]) ||
      (hint.folder && hint.folder !== 'Pro Bike Races' ? sanitizeHintText(hint.folder) : undefined);
    return {
      raceClassification: 'stage-race',
      stageNumber: hint.stageNumberHint || 1,
      raceSeriesName: series || 'Stage Race',
    };
  }
  if (hint.classificationHint === 'classic') {
    return { raceClassification: 'classic' };
  }

  const folderRaw = (hint.folder || '').trim();
  const folderClean = folderRaw === 'Pro Bike Races' ? '' : folderRaw;
  const folderAlias = folderClean ? FOLDER_RACE_NAME_ALIASES[folderClean] : undefined;

  const urlFile = hint.gpxUrl
    ? decodeURIComponent(hint.gpxUrl.split('/').pop() || '')
    : '';

  const candidates = [hint.fileName, urlFile, hint.rawName, folderClean].filter(
    (s): s is string => Boolean(s && s.trim())
  );

  let detectedStageNumber: number | undefined = hint.stageNumberHint;
  let stageMatchSource = '';

  for (const cand of candidates) {
    const m1 = cand.match(/\b(?:Stage|Etape|Étape|Tappa|E)\s*0*(\d+)\b/i);
    const m2 = !m1 ? cand.match(/\bS0*(\d+)(?=\b|_)/i) : null;
    const match = m1 || m2;
    if (match) {
      detectedStageNumber = parseInt(match[1], 10);
      stageMatchSource = cand;
      break;
    }
  }

  const combinedText = `${folderClean} ${hint.fileName || ''} ${hint.rawName || ''}`;
  const hasStageCue =
    detectedStageNumber !== undefined ||
    /\b(?:Tour|Giro|Vuelta|Critérium|Criterium|Dauphine|Dauphiné|Suisse|Catalunya|Romandie|Basque|Pologne|Poland|Britain|Kyushu|Arctic|Renewi|Burgos|Luxembourg|Okinawa|Gyeongnam|CRO|TDU|TDFF|TDF)\b/i.test(
      combinedText
    ) && /\b(?:Stage|Etape|Étape|Tappa|S\d+)\b/i.test(combinedText);

  if (hasStageCue) {
    let series = hint.raceSeriesHint || folderAlias || '';

    if (!series && folderClean) {
      series = sanitizeHintText(folderClean);
    }

    if (!series) {
      const basis = stageMatchSource || hint.fileName || hint.rawName || '';
      const beforeStage = basis
        .split(/\b(?:Stage|Etape|Étape|Tappa|S0*\d+)\b/i)[0]
        .replace(/[-–·:\s]+$/, '');
      const cleanedBefore = sanitizeHintText(beforeStage);
      if (cleanedBefore.length >= 3) {
        series = cleanedBefore;
      } else {
        const afterStage = basis
          .replace(/\b(?:Stage|Etape|Étape|Tappa|S0*\d+)\b/i, ' ')
          .replace(/^\s*\d+\s*/, '');
        const cleanedAfter = sanitizeHintText(afterStage)
          .replace(/\b(?:Finish|Circuit|Final Loop|First Half|2nd Half|Updated|LU|iTT)\b/gi, '')
          .trim();
        if (cleanedAfter.length >= 3) {
          series = cleanedAfter;
        }
      }
    }

    series = series
      .replace(/\bTDFF26\b/i, 'Tour de France Femmes')
      .replace(/\bTDF\s*26\b/i, 'Tour de France')
      .replace(/\bTDU\b/i, 'Tour Down Under')
      .replace(/\bPN\b/i, 'Paris-Nice')
      .replace(/\bTA\b/i, 'Tirreno-Adriatico')
      .replace(/\s+/g, ' ')
      .trim();

    if (series) {
      series = toTitleCase(series);
    }

    return {
      raceClassification: 'stage-race',
      stageNumber: detectedStageNumber || 1,
      raceSeriesName: series || 'Stage Race',
    };
  }

  // Extract clean race name hint for one-day classic subtitle/reference
  const rawSeries = sanitizeHintText(hint.fileName || hint.rawName || '');
  return {
    raceClassification: 'classic',
    raceSeriesName: rawSeries ? toTitleCase(rawSeries) : undefined,
  };
}

/**
 * Formats canonical route names:
 * - Stage race: `Stage X - [Race Name] - [Start]-[Finish]`
 * - One-day classic: `Classic - [Start]-[Finish]`
 */
export function formatStandardRaceRouteName(params: {
  raceClassification: RaceClassification;
  stageNumber?: number;
  raceSeriesName?: string;
  startLocation: string;
  finishLocation: string;
}): string {
  const start = (params.startLocation || 'Start').trim();
  const finish = (params.finishLocation || 'Finish').trim();

  if (params.raceClassification === 'stage-race') {
    const stageNum = Math.max(1, Math.round(params.stageNumber || 1));
    const raceName = (params.raceSeriesName || 'Stage Race').trim();
    return `Stage ${stageNum} - ${raceName} - ${start}-${finish}`;
  }

  return `Classic - ${start}-${finish}`;
}

/**
 * Cleans GPX waypoint/place labels (stripping "Start", "Finish", elevation tags, etc.)
 */
function cleanWaypointPlaceName(raw: string): string {
  return raw
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(?:Start|Finish|Arrival|Departure|Observatory|Bend|Crest|Flat Approach|Approach|Sea Level)\b/gi, '')
    .replace(/\b\d+%\s*Wall\b/gi, '')
    .replace(/\bHC\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Synchronous GPX fallback resolver: builds plausible start/finish place names from
 * GPX `<wpt>` waypoints, hyphenated title pairs (e.g. `SAGA-FUKUOKA`), and elevation profile
 * whenever OSM hasn't returned yet or network is unavailable.
 */
export function extractGpxFallbackLocations(
  parsed: Pick<
    GpxParsedTrack,
    'name' | 'description' | 'points' | 'waypoints' | 'startCoord' | 'finishCoord' | 'finishElevationM'
  >,
  sectors: CourseSector[] = [],
  hint: GpxContextHint = {}
): RouteLocationMetadata {
  const classification = classifyRaceFromHints({
    ...hint,
    rawName: hint.rawName || parsed.name,
  });

  const summitInfo = detectSummitFinish({
    sectors,
    points: parsed.points,
    waypoints: parsed.waypoints,
    finishCoord: parsed.finishCoord,
    finishElevationM: parsed.finishElevationM,
    rawName: parsed.name,
  });

  let startLocation = '';
  let finishLocation = '';
  let finishFeature: string | undefined = summitInfo.summitHintName;

  // 1. Check <wpt> waypoints closest to startCoord and finishCoord
  if (parsed.waypoints.length > 0 && parsed.startCoord && parsed.finishCoord) {
    let bestStartDist = Infinity;
    let bestFinishDist = Infinity;

    for (const w of parsed.waypoints) {
      const dStart = haversineDistanceMeters(parsed.startCoord.lat, parsed.startCoord.lon, w.lat, w.lon);
      if (dStart < 3500 && dStart < bestStartDist) {
        const cleaned = cleanWaypointPlaceName(w.name);
        if (cleaned) {
          bestStartDist = dStart;
          startLocation = cleaned;
        }
      }

      const dFinish = haversineDistanceMeters(parsed.finishCoord.lat, parsed.finishCoord.lon, w.lat, w.lon);
      if (dFinish < 3500 && dFinish < bestFinishDist) {
        const cleaned = cleanWaypointPlaceName(w.name);
        if (cleaned) {
          bestFinishDist = dFinish;
          finishLocation = cleaned;
          if (summitInfo.isSummitFinish && MOUNTAIN_PASS_KEYWORDS.test(w.name)) {
            finishFeature = cleaned;
          }
        }
      }
    }
  }

  // 2. Check explicit pair in filename or raw GPX name like "SAGA-FUKUOKA", "Kuurne Brussel Kuurne", "Milano San Remo"
  const rawBasis = sanitizeHintText(hint.fileName || parsed.name || '');
  if (!startLocation || !finishLocation) {
    const dashPair = rawBasis.match(/([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ\s'’]{2,}?)\s*[-–›→]\s*([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ\s'’]{2,})$/);
    if (dashPair) {
      const leftWords = dashPair[1].trim().split(/\s+/);
      const right = dashPair[2].trim();
      const leftTail = leftWords.length > 2 ? leftWords.slice(-1).join(' ') : leftWords.join(' ');
      if (!startLocation && leftTail && !/\b(?:Stage|Tour|Classic|Race|S\d+)\b/i.test(leftTail)) {
        startLocation = toTitleCase(leftTail);
      }
      if (!finishLocation && right) {
        finishLocation = toTitleCase(right);
      }
    } else {
      const toPair = rawBasis.match(/([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ\s'’]{2,}?)\s+to\s+([A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ\s'’]{2,})$/i);
      if (toPair) {
        if (!startLocation) startLocation = toTitleCase(toPair[1]);
        if (!finishLocation) finishLocation = toTitleCase(toPair[2]);
      }
    }
  }

  // 3. Final graceful fallback derived cleanly from race/course title or coordinates
  const cleanedTitle = sanitizeHintText(parsed.name || hint.fileName || '')
    .replace(/\b(?:Stage|Etape|Étape|Tappa)\s*\d+\b/gi, '')
    .replace(/\b(?:S0*\d+|Classic|Finish|Circuit|Route)\b/gi, '')
    .trim();

  if (!startLocation) {
    startLocation = cleanedTitle ? toTitleCase(cleanedTitle) : 'Start';
  }
  if (!finishLocation) {
    if (finishFeature) {
      finishLocation = finishFeature;
    } else if (summitInfo.isSummitFinish && parsed.name && MOUNTAIN_PASS_KEYWORDS.test(parsed.name)) {
      finishLocation = toTitleCase(sanitizeHintText(parsed.name));
      finishFeature = finishLocation;
    } else {
      finishLocation = startLocation;
    }
  }

  return {
    startLocation,
    finishLocation: finishFeature || finishLocation,
    ...(finishFeature ? { finishFeature } : {}),
    ...(summitInfo.finishElevationM !== undefined ? { finishElevationM: summitInfo.finishElevationM } : {}),
    isSummitFinish: summitInfo.isSummitFinish,
    raceClassification: classification.raceClassification,
    ...(classification.stageNumber !== undefined ? { stageNumber: classification.stageNumber } : {}),
    ...(classification.raceSeriesName ? { raceSeriesName: classification.raceSeriesName } : {}),
    source: 'gpx-fallback',
  };
}

// ---------- Persistent Coordinate Cache & Rate-Limited Queue ----------

let lastOsmRequestAt = 0;
let osmQueueTail: Promise<unknown> = Promise.resolve();

function coordCacheKey(coord: GeoCoord, mode: 'town' | 'finish-feature'): string {
  return `${coord.lat.toFixed(2)},${coord.lon.toFixed(2)}:${mode}`;
}

function readOsmCache(storageArg?: StorageLike | null): Record<string, CachedOsmEntry> {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return {};
  try {
    const raw = storage.getItem(OSM_PLACE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, CachedOsmEntry>) : {};
  } catch {
    return {};
  }
}

function writeOsmCache(cache: Record<string, CachedOsmEntry>, storageArg?: StorageLike | null): void {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return;
  try {
    // Keep cache compact (~250 entries max)
    const keys = Object.keys(cache);
    if (keys.length > 250) {
      keys
        .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
        .slice(0, keys.length - 250)
        .forEach((k) => delete cache[k]);
    }
    storage.setItem(OSM_PLACE_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

function enqueueOsmTask<T>(task: () => Promise<T>, minIntervalMs: number): Promise<T> {
  const next = osmQueueTail.then(async () => {
    const now = Date.now();
    const waitMs = Math.max(0, lastOsmRequestAt + minIntervalMs - now);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    try {
      return await task();
    } finally {
      lastOsmRequestAt = Date.now();
    }
  });
  osmQueueTail = next.catch(() => undefined);
  return next;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<any>;
}>;

export interface NominatimGeoDetails {
  town: string | null;
  countryCode?: string;
  region?: string;
  county?: string;
}

/**
 * Extracts town name, ISO 2-letter countryCode (uppercase), and region/state/county
 * from a Nominatim reverse-geocoding response payload.
 */
export function extractGeoDetailsFromNominatimJson(payload: any): NominatimGeoDetails {
  const town = extractTownFromNominatimJson(payload);
  if (!payload || typeof payload !== 'object') {
    return { town };
  }
  const addr = payload.address || {};
  const rawCode = typeof addr.country_code === 'string' ? addr.country_code.trim().toUpperCase() : '';
  const countryCode = /^[A-Z]{2}$/.test(rawCode) ? rawCode : undefined;

  const rawRegion =
    addr.state ||
    addr.region ||
    addr.province ||
    addr.state_district ||
    addr.county;
  const region =
    typeof rawRegion === 'string' && rawRegion.trim() ? rawRegion.trim() : undefined;

  const rawCounty = addr.county || addr.province;
  const county =
    typeof rawCounty === 'string' && rawCounty.trim() && rawCounty.trim() !== region
      ? rawCounty.trim()
      : undefined;

  return {
    town,
    ...(countryCode ? { countryCode } : {}),
    ...(region ? { region } : {}),
    ...(county ? { county } : {}),
  };
}

/**
 * Extracts the cleanest settlement/town name from a Nominatim reverse response payload.
 */
export function extractTownFromNominatimJson(payload: any): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const addr = payload.address || {};
  const candidate =
    addr.town ||
    addr.city ||
    addr.village ||
    addr.municipality ||
    addr.hamlet ||
    addr.suburb ||
    addr.locality ||
    addr.county ||
    payload.name ||
    (typeof payload.display_name === 'string' ? payload.display_name.split(',')[0] : null);

  if (!candidate || typeof candidate !== 'string') return null;
  return candidate.replace(/\s+(Ward|City|Town|Prefecture)$/i, '').trim() || candidate.trim();
}

/**
 * Picks the closest mountain pass or peak from Overpass QL JSON response elements.
 */
export function extractMountainFeatureFromOverpassJson(
  payload: any,
  targetCoord: GeoCoord
): { name: string; kind: 'mountain_pass' | 'peak' } | null {
  const elements = Array.isArray(payload?.elements) ? payload.elements : [];
  let bestScore = -Infinity;
  let best: { name: string; kind: 'mountain_pass' | 'peak' } | null = null;

  for (const el of elements) {
    const tags = el?.tags;
    if (!tags || typeof tags.name !== 'string' || !tags.name.trim()) continue;
    const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const lon = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    const distM = haversineDistanceMeters(targetCoord.lat, targetCoord.lon, lat, lon);
    if (distM > 2800) continue;

    const isPass = tags.mountain_pass === 'yes' || tags.highway === 'mountain_pass' || tags.natural === 'saddle';
    const isPeak = tags.natural === 'peak';
    if (!isPass && !isPeak) continue;

    // Prefer named mountain passes within 1.5km, or close prominent peaks
    let score = (isPass ? 2000 : 1200) - distM;
    if (MOUNTAIN_PASS_KEYWORDS.test(tags.name)) score += 300;
    if (score > bestScore) {
      bestScore = score;
      best = {
        name: tags.name.trim(),
        kind: isPass ? 'mountain_pass' : 'peak',
      };
    }
  }

  return best;
}

async function fetchNominatimPlace(
  coord: GeoCoord,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<NominatimGeoDetails | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${coord.lat.toFixed(5)}&lon=${coord.lon.toFixed(5)}&zoom=12&addressdetails=1&accept-language=en`;
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return extractGeoDetailsFromNominatimJson(data);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchOverpassFinishFeature(
  coord: GeoCoord,
  fetchFn: FetchLike,
  timeoutMs: number
): Promise<{ name: string; kind: 'mountain_pass' | 'peak' } | null> {
  const query = `[out:json][timeout:6];(node["mountain_pass"="yes"](around:2200,${coord.lat.toFixed(5)},${coord.lon.toFixed(5)});node["highway"="mountain_pass"](around:2200,${coord.lat.toFixed(5)},${coord.lon.toFixed(5)});way["mountain_pass"="yes"](around:2200,${coord.lat.toFixed(5)},${coord.lon.toFixed(5)});node["natural"="peak"](around:2200,${coord.lat.toFixed(5)},${coord.lon.toFixed(5)}););out center tags 20;`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: '*/*',
        },
        body: `data=${encodeURIComponent(query)}`,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.ok) {
        const data = await res.json();
        const extracted = extractMountainFeatureFromOverpassJson(data, coord);
        if (extracted) return extracted;
      }
    } catch {
      // Try mirror or fallback cleanly
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Backup Nominatim zoom=16 peak/road name lookup when Overpass is overloaded (502/timeout)
  const nomController = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const nomTimer = nomController ? setTimeout(() => nomController.abort(), timeoutMs) : undefined;
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${coord.lat.toFixed(5)}&lon=${coord.lon.toFixed(5)}&zoom=16&addressdetails=1&accept-language=en`;
    const res = await fetchFn(url, {
      headers: { Accept: 'application/json' },
      ...(nomController ? { signal: nomController.signal } : {}),
    });
    if (res.ok) {
      const data = await res.json();
      const rawName = typeof data?.name === 'string' ? data.name.trim() : '';
      const cleanedPeak = rawName
        .replace(/^(?:Route\s+du|Route\s+de\s+la|Route\s+de|Chemin\s+du|D\d+)\s+/i, '')
        .trim();
      if (cleanedPeak && MOUNTAIN_PASS_KEYWORDS.test(cleanedPeak)) {
        const isPass = /\b(col|passo|puerto|port|pass|saddle)\b/i.test(cleanedPeak);
        return { name: cleanedPeak, kind: isPass ? 'mountain_pass' : 'peak' };
      }
    }
  } catch {
    // Ignore backup lookup failure
  } finally {
    if (nomTimer) clearTimeout(nomTimer);
  }

  return null;
}

export interface RouteTrackPointInput {
  lat: number;
  lon: number;
  cumulativeDistanceMeters?: number;
  distanceKm?: number;
}

export interface NormalizedTrackSample {
  lat: number;
  lon: number;
  distanceMeters: number;
}

interface CachedUrbanZonesEntry {
  zones: UrbanZone[];
  ts: number;
}

const URBAN_DENSITY_RANK: Record<UrbanZoneDensity, number> = {
  village: 1,
  town: 2,
  city: 3,
};

function readUrbanZonesCache(storageArg?: StorageLike | null): Record<string, CachedUrbanZonesEntry> {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return {};
  try {
    const raw = storage.getItem(OSM_URBAN_ZONES_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, CachedUrbanZonesEntry>) : {};
  } catch {
    return {};
  }
}

function writeUrbanZonesCache(
  cache: Record<string, CachedUrbanZonesEntry>,
  storageArg?: StorageLike | null
): void {
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return;
  try {
    const keys = Object.keys(cache);
    if (keys.length > 80) {
      keys
        .sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0))
        .slice(0, keys.length - 80)
        .forEach((k) => delete cache[k]);
    }
    storage.setItem(OSM_URBAN_ZONES_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Normalizes GPX track points into cumulative-distance samples and downsamples evenly
 * to `maxSamples` vertices (always preserving start and finish).
 */
export function simplifyTrackPointsForUrbanLookup(
  trackPoints: ReadonlyArray<RouteTrackPointInput>,
  maxSamples: number = 32
): NormalizedTrackSample[] {
  if (!Array.isArray(trackPoints) || trackPoints.length === 0) return [];

  const normalized: NormalizedTrackSample[] = [];
  let runningDist = 0;
  let prevLat: number | null = null;
  let prevLon: number | null = null;

  for (let i = 0; i < trackPoints.length; i++) {
    const pt = trackPoints[i];
    if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
    let distM: number;
    if (typeof pt.cumulativeDistanceMeters === 'number' && Number.isFinite(pt.cumulativeDistanceMeters)) {
      distM = pt.cumulativeDistanceMeters;
    } else if (typeof pt.distanceKm === 'number' && Number.isFinite(pt.distanceKm)) {
      distM = pt.distanceKm * 1000;
    } else {
      if (prevLat !== null && prevLon !== null) {
        runningDist += haversineDistanceMeters(prevLat, prevLon, pt.lat, pt.lon);
      }
      distM = runningDist;
    }
    prevLat = pt.lat;
    prevLon = pt.lon;
    runningDist = distM;
    normalized.push({ lat: pt.lat, lon: pt.lon, distanceMeters: distM });
  }

  if (normalized.length <= maxSamples || maxSamples < 2) {
    return normalized;
  }

  const totalDist = normalized[normalized.length - 1].distanceMeters;
  const sampled: NormalizedTrackSample[] = [normalized[0]];
  if (totalDist > 0) {
    const stepM = totalDist / (maxSamples - 1);
    let targetM = stepM;
    for (let i = 1; i < normalized.length - 1 && sampled.length < maxSamples - 1; i++) {
      if (normalized[i].distanceMeters >= targetM) {
        sampled.push(normalized[i]);
        targetM = normalized[i].distanceMeters + stepM;
      }
    }
  } else {
    const stepIdx = (normalized.length - 1) / (maxSamples - 1);
    for (let k = 1; k < maxSamples - 1; k++) {
      sampled.push(normalized[Math.round(k * stepIdx)]);
    }
  }
  sampled.push(normalized[normalized.length - 1]);
  return sampled;
}

/**
 * Merges nearby urban detections (within `mergeGapMeters`, default 350m) into clean contiguous
 * `UrbanZone` spans, enforcing a minimum span length (`minLengthMeters`, default 250m) and
 * preserving the highest density and cleanest settlement name.
 */
export function mergeUrbanZoneSpans(
  rawSpans: ReadonlyArray<UrbanZone>,
  totalDistanceMeters: number,
  options: { mergeGapMeters?: number; minLengthMeters?: number } = {}
): UrbanZone[] {
  const maxM = Math.max(100, Math.round(totalDistanceMeters));
  const mergeGapM = options.mergeGapMeters ?? URBAN_ZONE_MERGE_GAP_M;
  const minLengthM = Math.min(maxM, options.minLengthMeters ?? URBAN_ZONE_MIN_LENGTH_M);

  const valid: UrbanZone[] = [];
  for (let i = 0; i < rawSpans.length; i++) {
    const z = rawSpans[i];
    if (!z || !Number.isFinite(z.startM) || !Number.isFinite(z.endM)) continue;
    const startM = Math.max(0, Math.min(maxM, z.startM));
    const endM = Math.max(0, Math.min(maxM, z.endM));
    if (endM <= startM) continue;
    valid.push({
      startM,
      endM,
      density: z.density,
      ...(z.name && z.name.trim() ? { name: z.name.trim() } : {}),
    });
  }

  if (valid.length === 0) return [];

  const mergePass = (items: UrbanZone[], gapM: number): UrbanZone[] => {
    items.sort((a, b) => (a.startM !== b.startM ? a.startM - b.startM : a.endM - b.endM));
    const merged: UrbanZone[] = [];
    for (let i = 0; i < items.length; i++) {
      const cur = items[i];
      const prev = merged[merged.length - 1];
      if (prev && cur.startM <= prev.endM + gapM) {
        const prevRank = URBAN_DENSITY_RANK[prev.density];
        const curRank = URBAN_DENSITY_RANK[cur.density];
        prev.endM = Math.max(prev.endM, cur.endM);
        if (curRank > prevRank) {
          prev.density = cur.density;
          if (cur.name) prev.name = cur.name;
        } else if (!prev.name && cur.name) {
          prev.name = cur.name;
        }
      } else {
        merged.push({ ...cur });
      }
    }
    return merged;
  };

  let merged = mergePass(valid, mergeGapM);

  // Enforce minimum span length (~250m) centered on short detections, then re-merge only if spans touch/overlap
  let expandedAny = false;
  for (let i = 0; i < merged.length; i++) {
    const z = merged[i];
    const len = z.endM - z.startM;
    if (len < minLengthM) {
      const mid = (z.startM + z.endM) * 0.5;
      let startM = mid - minLengthM * 0.5;
      let endM = mid + minLengthM * 0.5;
      if (startM < 0) {
        endM = Math.min(maxM, endM - startM);
        startM = 0;
      } else if (endM > maxM) {
        startM = Math.max(0, startM - (endM - maxM));
        endM = maxM;
      }
      z.startM = startM;
      z.endM = endM;
      expandedAny = true;
    }
  }

  if (expandedAny && merged.length > 1) {
    merged = mergePass(merged, 0);
  }

  // Upgrade wide unnamed residential stretches slightly so large towns read authentically
  return merged
    .map((z) => {
      const startM = Math.round(Math.max(0, Math.min(maxM, z.startM)));
      const endM = Math.round(Math.max(0, Math.min(maxM, z.endM)));
      const spanLen = endM - startM;
      let density = z.density;
      if (density === 'village' && spanLen >= 1800) {
        density = 'town';
      } else if (density === 'town' && spanLen >= 4500 && !z.name) {
        density = 'city';
      }
      return {
        startM,
        endM,
        density,
        ...(z.name ? { name: z.name } : {}),
      };
    })
    .filter((z) => z.endM > z.startM);
}

function classifyOsmElementUrbanInfo(tags: Record<string, any>): {
  density: UrbanZoneDensity;
  captureRadiusM: number;
  halfSpanM: number;
  name?: string;
} | null {
  if (!tags || typeof tags !== 'object') return null;

  const place = typeof tags.place === 'string' ? tags.place.toLowerCase() : '';
  const landuse = typeof tags.landuse === 'string' ? tags.landuse.toLowerCase() : '';
  const rawName =
    typeof tags['name:en'] === 'string' && tags['name:en'].trim()
      ? tags['name:en'].trim()
      : typeof tags.name === 'string' && tags.name.trim()
      ? tags.name.trim()
      : undefined;
  const popRaw = typeof tags.population === 'string' ? parseInt(tags.population.replace(/[^0-9]/g, ''), 10) : NaN;
  const population = Number.isFinite(popRaw) ? popRaw : 0;

  if (place) {
    if (place === 'city' || population >= 50000) {
      return { density: 'city', captureRadiusM: 1500, halfSpanM: 650, name: rawName };
    }
    if (
      place === 'town' ||
      place === 'borough' ||
      place === 'suburb' ||
      place === 'quarter' ||
      population >= 5000
    ) {
      return { density: 'town', captureRadiusM: 800, halfSpanM: 350, name: rawName };
    }
    if (place === 'village' || place === 'hamlet') {
      return { density: 'village', captureRadiusM: 480, halfSpanM: 180, name: rawName };
    }
  }

  if (landuse === 'commercial' || landuse === 'retail') {
    return { density: 'town', captureRadiusM: 280, halfSpanM: 190, name: rawName };
  }
  if (landuse === 'residential') {
    return { density: 'village', captureRadiusM: 240, halfSpanM: 165, name: rawName };
  }

  return null;
}

/**
 * Projects OSM Overpass place/landuse elements onto a GPX track and merges nearby hits
 * into clean contiguous `UrbanZone` spans.
 */
export function extractUrbanZonesFromOverpassJson(
  payload: any,
  trackPoints: ReadonlyArray<RouteTrackPointInput>,
  totalDistanceMeters?: number
): UrbanZone[] {
  const elements = Array.isArray(payload?.elements) ? payload.elements : [];
  if (elements.length === 0 || trackPoints.length < 2) return [];

  const refSamples = simplifyTrackPointsForUrbanLookup(trackPoints, 240);
  if (refSamples.length < 2) return [];

  const resolvedTotalM = Math.max(
    100,
    totalDistanceMeters ?? refSamples[refSamples.length - 1].distanceMeters
  );
  const rawSpans: UrbanZone[] = [];

  for (let e = 0; e < elements.length; e++) {
    const el = elements[e];
    const info = classifyOsmElementUrbanInfo(el?.tags);
    if (!info) continue;

    const lat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
    const lon = typeof el.lon === 'number' ? el.lon : el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;

    let closestDist = Infinity;
    let closestRouteM = 0;
    let minHitM = Infinity;
    let maxHitM = -Infinity;

    for (let i = 0; i < refSamples.length; i++) {
      const s = refSamples[i];
      // Fast bounding-box pre-filter (~0.02 deg ~ 2.2km) before haversine
      if (Math.abs(s.lat - lat) > 0.025 || Math.abs(s.lon - lon) > 0.035) continue;
      const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (d < closestDist) {
        closestDist = d;
        closestRouteM = s.distanceMeters;
      }
      if (d <= info.captureRadiusM) {
        if (s.distanceMeters < minHitM) minHitM = s.distanceMeters;
        if (s.distanceMeters > maxHitM) maxHitM = s.distanceMeters;
      }
    }

    if (closestDist > info.captureRadiusM) continue;

    const spanStart =
      minHitM <= maxHitM
        ? Math.min(minHitM, closestRouteM - info.halfSpanM * 0.5)
        : closestRouteM - info.halfSpanM;
    const spanEnd =
      minHitM <= maxHitM
        ? Math.max(maxHitM, closestRouteM + info.halfSpanM * 0.5)
        : closestRouteM + info.halfSpanM;

    rawSpans.push({
      startM: Math.max(0, spanStart),
      endM: Math.min(resolvedTotalM, spanEnd),
      density: info.density,
      ...(info.name ? { name: info.name } : {}),
    });
  }

  return mergeUrbanZoneSpans(rawSpans, resolvedTotalM);
}

/**
 * Queries OpenStreetMap Overpass once along a simplified polyline of the GPX track to detect
 * populated villages, towns, and cities. Uses a fast timeout, persistent cache, and zero-failure
 * graceful fallback (`[]`) so GPX import never stalls when offline or rate-limited.
 */
export async function detectOsmUrbanZones(params: {
  trackPoints: ReadonlyArray<RouteTrackPointInput>;
  totalDistanceMeters?: number;
  fetchFn?: FetchLike;
  storage?: StorageLike | null;
  timeoutMs?: number;
}): Promise<UrbanZone[]> {
  const {
    trackPoints,
    totalDistanceMeters,
    fetchFn = typeof fetch !== 'undefined' ? (fetch as unknown as FetchLike) : undefined,
    storage = appHeavyStorage,
    timeoutMs = 3800,
  } = params;

  if (!fetchFn || !Array.isArray(trackPoints) || trackPoints.length < 2) {
    return [];
  }

  const polySamples = simplifyTrackPointsForUrbanLookup(trackPoints, 32);
  if (polySamples.length < 2) return [];

  const resolvedTotalM = Math.max(
    100,
    totalDistanceMeters ?? polySamples[polySamples.length - 1].distanceMeters
  );

  const first = polySamples[0];
  const mid = polySamples[Math.floor(polySamples.length / 2)];
  const last = polySamples[polySamples.length - 1];
  const cacheKey = `u:${first.lat.toFixed(2)},${first.lon.toFixed(2)}:${mid.lat.toFixed(2)},${mid.lon.toFixed(2)}:${last.lat.toFixed(2)},${last.lon.toFixed(2)}:${Math.round(resolvedTotalM / 250)}`;

  const cache = readUrbanZonesCache(storage);
  const cached = cache[cacheKey];
  if (cached && Date.now() - cached.ts < OSM_CACHE_TTL_MS && Array.isArray(cached.zones)) {
    return cached.zones;
  }

  const polyCoordList = polySamples
    .map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`)
    .join(',');

  const query = `[out:json][timeout:6];(node["place"~"^(city|town|village|suburb|borough|quarter|hamlet)$"](around:650,${polyCoordList});way["landuse"~"^(residential|commercial|retail)$"](around:160,${polyCoordList}););out center tags 180;`;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  const perEndpointTimeout = Math.max(800, Math.min(timeoutMs, 3800));

  for (let i = 0; i < endpoints.length; i++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), perEndpointTimeout) : undefined;
    try {
      const res = await fetchFn(endpoints[i], {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: '*/*',
        },
        body: `data=${encodeURIComponent(query)}`,
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (res.ok) {
        const data = await res.json();
        const zones = extractUrbanZonesFromOverpassJson(data, trackPoints, resolvedTotalM);
        cache[cacheKey] = { zones, ts: Date.now() };
        writeUrbanZonesCache(cache, storage);
        return zones;
      }
    } catch {
      // Try mirror or fall back cleanly with []
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return [];
}

/**
 * Resolves nearest Start Town, Finish Town or Mountain Pass/Summit, and (when GPX trackPoints are
 * provided) populated `urbanZones` via OpenStreetMap (with persistent caching + polite rate-limiting),
 * falling back cleanly to GPX metadata if offline or rate-limited.
 */
export async function resolveOsmRouteLocations(params: {
  startCoord?: GeoCoord;
  finishCoord?: GeoCoord;
  fallback: RouteLocationMetadata;
  trackPoints?: ReadonlyArray<RouteTrackPointInput>;
  totalDistanceMeters?: number;
  fetchFn?: FetchLike;
  storage?: StorageLike | null;
  minIntervalMs?: number;
  timeoutMs?: number;
  onStartGeoResolved?: (geo: {
    town: string | null;
    countryCode?: string;
    region?: string;
    county?: string;
  }) => void;
}): Promise<RouteLocationMetadata> {
  const {
    startCoord,
    finishCoord,
    fallback,
    trackPoints,
    totalDistanceMeters,
    fetchFn = (typeof fetch !== 'undefined' ? (fetch as unknown as FetchLike) : undefined),
    storage = appHeavyStorage,
    minIntervalMs = OSM_MIN_INTERVAL_MS,
    timeoutMs = 4500,
    onStartGeoResolved,
  } = params;

  if (!fetchFn || !startCoord || !finishCoord) {
    return fallback;
  }

  // Kick off non-blocking background far-terrain sampling alongside GPX OSM resolution
  if (trackPoints && trackPoints.length >= 2) {
    triggerBackgroundFarTerrainSampling(
      {
        trackPoints,
        totalDistanceKm:
          typeof totalDistanceMeters === 'number' && Number.isFinite(totalDistanceMeters)
            ? totalDistanceMeters / 1000
            : undefined,
      },
      { storage }
    );
  }

  const now = Date.now();
  const cache = readOsmCache(storage);

  const startKey = coordCacheKey(startCoord, 'town');
  const finishKey = coordCacheKey(
    finishCoord,
    fallback.isSummitFinish ? 'finish-feature' : 'town'
  );

  let startTown: string | null = null;
  let startCountryCode: string | undefined = fallback.startCountryCode;
  let startRegion: string | undefined = fallback.startRegion;
  let startCounty: string | undefined = fallback.startCounty;
  let finishName: string | null = null;
  let finishFeature: string | undefined = fallback.finishFeature;
  let anyOsmHit = false;

  const cachedStart = cache[startKey];
  if (
    cachedStart &&
    now - cachedStart.ts < OSM_CACHE_TTL_MS &&
    cachedStart.name &&
    (cachedStart.geoResolved || cachedStart.countryCode !== undefined)
  ) {
    startTown = cachedStart.name;
    if (cachedStart.countryCode) startCountryCode = cachedStart.countryCode;
    if (cachedStart.region) startRegion = cachedStart.region;
    if (cachedStart.county) startCounty = cachedStart.county;
    anyOsmHit = true;
  }

  const cachedFinish = cache[finishKey];
  if (cachedFinish && now - cachedFinish.ts < OSM_CACHE_TTL_MS && cachedFinish.name) {
    finishName = cachedFinish.name;
    if (cachedFinish.feature) finishFeature = cachedFinish.feature;
    anyOsmHit = true;
  }

  if (!startTown) {
    const startPlace = await enqueueOsmTask(
      () => fetchNominatimPlace(startCoord, fetchFn, timeoutMs),
      minIntervalMs
    );
    if (startPlace) {
      if (startPlace.countryCode) startCountryCode = startPlace.countryCode;
      if (startPlace.region) startRegion = startPlace.region;
      if (startPlace.county) startCounty = startPlace.county;
      if (startPlace.town) {
        startTown = startPlace.town;
        anyOsmHit = true;
        cache[startKey] = {
          name: startTown,
          ...(startCountryCode ? { countryCode: startCountryCode } : {}),
          ...(startRegion ? { region: startRegion } : {}),
          ...(startCounty ? { county: startCounty } : {}),
          geoResolved: true,
          ts: Date.now(),
        };
        writeOsmCache(cache, storage);
      } else if (startCountryCode || startRegion) {
        anyOsmHit = true;
      }
    } else if (cachedStart && now - cachedStart.ts < OSM_CACHE_TTL_MS && cachedStart.name) {
      // If network refresh of a legacy cache entry fails, gracefully keep the cached town name
      startTown = cachedStart.name;
      anyOsmHit = true;
    }
  }

  if (onStartGeoResolved && (startCountryCode || startRegion || startTown)) {
    onStartGeoResolved({
      town: startTown,
      ...(startCountryCode ? { countryCode: startCountryCode } : {}),
      ...(startRegion ? { region: startRegion } : {}),
      ...(startCounty ? { county: startCounty } : {}),
    });
  }

  if (!finishName) {
    let resolvedFeature: { name: string; kind: 'mountain_pass' | 'peak' } | null = null;
    if (fallback.isSummitFinish || (fallback.finishElevationM ?? 0) >= 600) {
      resolvedFeature = await enqueueOsmTask(
        () => fetchOverpassFinishFeature(finishCoord, fetchFn, timeoutMs),
        minIntervalMs
      );
    }

    if (resolvedFeature?.name) {
      finishName = resolvedFeature.name;
      finishFeature = resolvedFeature.name;
    } else {
      const finishPlace = await enqueueOsmTask(
        () => fetchNominatimPlace(finishCoord, fetchFn, timeoutMs),
        minIntervalMs
      );
      finishName = finishPlace?.town || null;
      if (!startCountryCode && finishPlace?.countryCode) {
        startCountryCode = finishPlace.countryCode;
      }
      if (!startRegion && finishPlace?.region) {
        startRegion = finishPlace.region;
      }
      if (!startCounty && finishPlace?.county) {
        startCounty = finishPlace.county;
      }
    }

    if (finishName) {
      anyOsmHit = true;
      cache[finishKey] = {
        name: finishName,
        ...(finishFeature ? { feature: finishFeature } : {}),
        ts: Date.now(),
      };
      writeOsmCache(cache, storage);
    }
  }

  let urbanZones: UrbanZone[] | undefined = fallback.urbanZones;
  if (trackPoints && trackPoints.length >= 2) {
    try {
      const detected = await detectOsmUrbanZones({
        trackPoints,
        totalDistanceMeters,
        fetchFn,
        storage,
        timeoutMs: Math.min(timeoutMs, 3800),
      });
      if (detected.length > 0) {
        const lastPt = trackPoints[trackPoints.length - 1];
        const routeTotalM =
          totalDistanceMeters ??
          lastPt?.cumulativeDistanceMeters ??
          (lastPt?.distanceKm !== undefined ? lastPt.distanceKm * 1000 : undefined);

        // Enrich unnamed start/finish urban zones with resolved Nominatim town names when applicable
        urbanZones = detected.map((z) => {
          if (z.name) return z;
          if (z.startM <= 400 && startTown) {
            return { ...z, name: startTown };
          }
          if (routeTotalM && z.endM >= routeTotalM - 400 && finishName && !finishFeature) {
            return { ...z, name: finishName };
          }
          return z;
        });
      }
    } catch {
      // Never block or fail GPX import when urban-zone Overpass lookup fails
    }
  }

  return {
    ...fallback,
    startLocation: startTown || fallback.startLocation,
    finishLocation: finishName || fallback.finishLocation,
    ...(finishFeature ? { finishFeature } : {}),
    ...(startCountryCode ? { startCountryCode } : {}),
    ...(startRegion ? { startRegion } : {}),
    ...(startCounty ? { startCounty } : {}),
    ...(urbanZones && urbanZones.length > 0 ? { urbanZones } : {}),
    isSummitFinish: fallback.isSummitFinish || Boolean(finishFeature && MOUNTAIN_PASS_KEYWORDS.test(finishFeature)),
    source: anyOsmHit ? 'osm' : 'gpx-fallback',
  };
}

/**
 * Deterministic runtime helper returning the active `UrbanZone[]` spans for any course:
 * 1. If `course.urbanZones` is present and non-empty, returns a clean sorted copy of it.
 * 2. If the active biome is `'city'`, returns a continuous `'city'` zone across the full course.
 * 3. Otherwise, synthesizes realistic town zones around the Start (first 600m), Finish
 *    (final 900m), and any Intermediate Sprint banners (±250m) so every shipped/legacy course
 *    shows towns immediately without needing to re-import GPX.
 */
export function getEffectiveUrbanZones(
  course: CourseRoute | null | undefined,
  biome?: SceneryPresetId | RouteTheme | string | null
): UrbanZone[] {
  const totalMeters = Math.max(
    400,
    Math.round((course?.totalDistanceKm && Number.isFinite(course.totalDistanceKm) ? course.totalDistanceKm : 10) * 1000)
  );

  // 1. Saved/imported explicit urbanZones take priority
  if (Array.isArray(course?.urbanZones) && course.urbanZones.length > 0) {
    const cleaned = course.urbanZones
      .filter(
        (z): z is UrbanZone =>
          Boolean(z && typeof z === 'object' && Number.isFinite(z.startM) && Number.isFinite(z.endM))
      )
      .map((z) => {
        const startM = Math.round(Math.max(0, Math.min(totalMeters, z.startM)));
        const endM = Math.round(Math.max(0, Math.min(totalMeters, z.endM)));
        const density: UrbanZoneDensity =
          z.density === 'village' || z.density === 'town' || z.density === 'city'
            ? z.density
            : 'town';
        return {
          startM,
          endM,
          density,
          ...(z.name && z.name.trim() ? { name: z.name.trim() } : {}),
        };
      })
      .filter((z) => z.endM > z.startM)
      .sort((a, b) => (a.startM !== b.startM ? a.startM - b.startM : a.endM - b.endM));

    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  // 2. Active 'city' biome -> continuous city zone across the full course
  const normalizedBiome = (biome || course?.theme || '').toLowerCase();
  if (normalizedBiome === 'city') {
    return [
      {
        startM: 0,
        endM: totalMeters,
        density: 'city',
        ...(course?.startLocation ? { name: course.startLocation } : {}),
      },
    ];
  }

  // 3. Deterministic fallback for shipped/legacy courses: Start (0..600m), Intermediate Sprints (±250m), Finish (final 900m)
  const rawZones: UrbanZone[] = [
    {
      startM: 0,
      endM: Math.min(600, totalMeters),
      density: 'town',
      ...(course?.startLocation ? { name: course.startLocation } : {}),
    },
    {
      startM: Math.max(0, totalMeters - 900),
      endM: totalMeters,
      density: 'town',
      ...(course?.finishLocation ? { name: course.finishLocation } : {}),
    },
  ];

  const banners = Array.isArray(course?.banners) ? course.banners : [];
  for (let i = 0; i < banners.length; i++) {
    const b = banners[i];
    if (b && b.type === 'sprint' && Number.isFinite(b.distanceKm)) {
      const centerM = b.distanceKm * 1000;
      rawZones.push({
        startM: Math.max(0, Math.round(centerM - 250)),
        endM: Math.min(totalMeters, Math.round(centerM + 250)),
        density: 'town',
        ...(b.name && b.name.trim() ? { name: b.name.trim() } : {}),
      });
    }
  }

  // Merge strictly overlapping or touching synthesized spans (mergeGapMeters: 0)
  return mergeUrbanZoneSpans(rawZones, totalMeters, { mergeGapMeters: 0, minLengthMeters: 0 });
}

/**
 * Applies resolved start/finish/summit/urban-zone metadata to a CourseRoute and optionally
 * updates its formatted display name (`Stage X - ...` or `Classic - ...`).
 */
export function applyLocationMetadataToRoute(
  route: CourseRoute,
  meta: RouteLocationMetadata,
  options: { updateName?: boolean } = {}
): CourseRoute {
  const { updateName = true } = options;
  const formattedName = formatStandardRaceRouteName({
    raceClassification: meta.raceClassification,
    stageNumber: meta.stageNumber,
    raceSeriesName: meta.raceSeriesName,
    startLocation: meta.startLocation,
    finishLocation: meta.finishLocation,
  });

  return {
    ...route,
    name: updateName ? formattedName : route.name,
    startLocation: meta.startLocation,
    finishLocation: meta.finishLocation,
    ...(meta.finishFeature ? { finishFeature: meta.finishFeature } : {}),
    ...(meta.finishElevationM !== undefined ? { finishElevationM: meta.finishElevationM } : {}),
    ...(meta.urbanZones && meta.urbanZones.length > 0 ? { urbanZones: meta.urbanZones } : {}),
    isSummitFinish: meta.isSummitFinish,
    raceClassification: meta.raceClassification,
    ...(meta.stageNumber !== undefined ? { stageNumber: meta.stageNumber } : {}),
    ...(meta.raceSeriesName ? { raceSeriesName: meta.raceSeriesName } : {}),
  };
}

/**
 * Formats a concise Start -> Finish line for unboxed route cards.
 */
export function formatStartFinishSummary(
  item: Pick<CourseRoute, 'startLocation' | 'finishLocation'> | null | undefined
): string | null {
  if (!item?.startLocation && !item?.finishLocation) return null;
  const start = item.startLocation || 'Start';
  const finish = item.finishLocation || 'Finish';
  return `${start} → ${finish}`;
}

/**
 * Formats a concise Summit / Mountain Pass highlight label when a course finishes atop a climb.
 */
export function formatSummitFinishHighlight(
  item: Pick<CourseRoute, 'isSummitFinish' | 'finishFeature' | 'finishLocation' | 'finishElevationM'> | null | undefined
): string | null {
  if (!item?.isSummitFinish) return null;
  const place = item.finishFeature || item.finishLocation;
  const isPass = place ? /\b(col|passo|puerto|port|pass|saddle)\b/i.test(place) : false;
  const label = isPass ? 'Mountain Pass Finish' : 'Summit Finish';
  const eleStr = item.finishElevationM !== undefined ? ` (${Math.round(item.finishElevationM)}m)` : '';
  return place ? `${label} · ${place}${eleStr}` : `${label}${eleStr}`;
}
