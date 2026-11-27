/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { RouteTheme } from './types.ts';
import type { GpxParsedTrack } from './gpxParser.ts';

export interface SceneryGeoData {
  /** ISO 3166-1 alpha-2 country code (e.g., 'FR', 'BE', 'IT', 'US', 'JP', 'ES', 'GB') */
  countryCode?: string | null;
  /** Region / state / province from reverse geocoding (e.g., 'Tuscany', 'Toscana', 'Lombardy') */
  region?: string | null;
  /** Optional county / sub-region from reverse geocoding (e.g., 'Siena') */
  county?: string | null;
  /** Start latitude in decimal degrees (used for regional rules such as Northern France > 49.5°N) */
  lat?: number | null;
  /** Start longitude in decimal degrees */
  lon?: number | null;
}

export interface GpxTerrainStats {
  /** Maximum elevation along the GPX course in meters */
  maxElevation: number;
  /** Total elevation gain in meters divided by total distance in km (m/km) */
  elevationGainPerKm: number;
  /** Optional total distance in km for reference */
  totalDistanceKm?: number;
  /** Optional total ascent in meters for reference */
  totalAscentMeters?: number;
}

export interface ScenerySelectionResult {
  theme: RouteTheme;
  tier: 1 | 2 | 3;
  ruleSummary: string;
  logMessage: string;
}

// ---------- Tunable Thresholds & Easy-to-Edit Country Lookup ----------

export const EUROPEAN_ALPINE_COUNTRIES = new Set(['FR', 'IT', 'CH', 'AT', 'ES', 'AD']);

export const TIER1_ALPINE_MAX_ELEV_M = 1500;
export const TIER1_ALPINE_GAIN_PER_KM = 22;
export const NORTHERN_FRANCE_COBBLES_LAT = 49.5;

export const TIER3_ALPINE_MAX_ELEV_M = 1400;
export const TIER3_ALPINE_GAIN_PER_KM = 20;
export const TIER3_ROLLING_GAIN_PER_KM = 10;

const TUSCANY_REGION_PATTERN = /\b(tuscany|toscana|siena)\b/i;

/**
 * Tier 2 lookup table mapping ISO 2-letter country codes to their best-matching
 * scenery theme ID. Add or change entries here as new regional themes are added.
 */
export const COUNTRY_DEFAULT_SCENERY: Record<string, RouteTheme> = {
  // Major European cycling countries
  FR: 'france',
  IT: 'strade',
  BE: 'roubaix',
  NL: 'roubaix',
  ES: 'coastal',
  PT: 'coastal',
  GB: 'ardennes',
  IE: 'ardennes',
  DE: 'classic',
  CH: 'alpine',
  AT: 'alpine',
  AD: 'alpine',
  PL: 'poland',
  HR: 'croatia',
  SI: 'alpine',
  NO: 'alpine',
  DK: 'classic',
  LU: 'ardennes',
  CZ: 'poland',
  SK: 'poland',
  GR: 'coastal',

  // Middle East
  AE: 'middleeast',
  SA: 'middleeast',
  OM: 'middleeast',
  QA: 'middleeast',
  BH: 'middleeast',
  KW: 'middleeast',
  JO: 'middleeast',
  IL: 'middleeast',
  PS: 'middleeast',
  LB: 'middleeast',
  SY: 'middleeast',
  IQ: 'middleeast',
  IR: 'middleeast',
  YE: 'middleeast',
  EG: 'middleeast',

  // Asia-Pacific & Americas
  JP: 'kyushu',
  KR: 'gyeongnam',
  CN: 'poyang',
  TW: 'kyushu',
  US: 'classic',
  CA: 'classic',
  AU: 'coastal',
  CO: 'alpine',
};

export const SCENERY_THEME_LABELS: Record<RouteTheme, string> = {
  classic: 'Classic Countryside',
  alpine: 'Alpine',
  ardennes: 'Ardennes',
  roubaix: 'Flanders / Roubaix',
  strade: 'Tuscan Strade',
  coastal: 'Coastal',
  kyushu: 'Kyushu',
  gyeongnam: 'Gyeongnam',
  croatia: 'Croatia',
  poyang: 'Poyang',
  poland: 'Poland',
  france: 'France',
  middleeast: 'Middle East Desert',
};

function normalizeCountryCode(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(trimmed) ? trimmed : null;
}

function buildResult(theme: RouteTheme, tier: 1 | 2 | 3, ruleDetail: string): ScenerySelectionResult {
  const label = SCENERY_THEME_LABELS[theme] || theme;
  const ruleSummary = `Tier ${tier}: ${ruleDetail}`;
  return {
    theme,
    tier,
    ruleSummary,
    logMessage: `Auto-selected scenery: ${label} (${ruleSummary})`,
  };
}

/**
 * Computes basic GPX terrain stats (`maxElevation` and `elevationGainPerKm`) from a parsed GPX track
 * and an optional smoothed total ascent value.
 */
export function computeGpxTerrainStats(
  parsed: Pick<GpxParsedTrack, 'maxElevationM' | 'rawAscentMeters' | 'totalDistanceKm'>,
  smoothedAscentMeters?: number
): GpxTerrainStats {
  const maxElevation = Number.isFinite(parsed.maxElevationM)
    ? Math.round(parsed.maxElevationM)
    : 0;
  const totalDistanceKm =
    Number.isFinite(parsed.totalDistanceKm) && parsed.totalDistanceKm > 0
      ? parsed.totalDistanceKm
      : 0;
  const totalAscentMeters =
    typeof smoothedAscentMeters === 'number' && Number.isFinite(smoothedAscentMeters) && smoothedAscentMeters > 0
      ? smoothedAscentMeters
      : Number.isFinite(parsed.rawAscentMeters) && parsed.rawAscentMeters > 0
      ? parsed.rawAscentMeters
      : 0;

  const elevationGainPerKm =
    totalDistanceKm > 0
      ? Math.round((totalAscentMeters / totalDistanceKm) * 10) / 10
      : 0;

  return {
    maxElevation,
    elevationGainPerKm,
    totalDistanceKm,
    totalAscentMeters: Math.round(totalAscentMeters),
  };
}

/**
 * 3-tier waterfall that selects the best default scenery theme for an uploaded GPX route
 * based on reverse-geocoded location metadata and GPX elevation stats:
 *
 * - Tier 1: High-Altitude European Alpine & Iconic Regional Overrides (Alpine, Tuscany/Siena, Flanders/Cobbles)
 * - Tier 2: Country-code defaults (`COUNTRY_DEFAULT_SCENERY`)
 * - Tier 3: Elevation-based fallbacks for unmapped countries or offline uploads
 */
export function selectDefaultScenery(
  geoData: SceneryGeoData | null | undefined,
  gpxStats: GpxTerrainStats
): ScenerySelectionResult {
  const countryCode = normalizeCountryCode(geoData?.countryCode);
  const regionText = [geoData?.region, geoData?.county]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' / ');
  const lat =
    typeof geoData?.lat === 'number' && Number.isFinite(geoData.lat) ? geoData.lat : null;

  const maxElevation = Number.isFinite(gpxStats.maxElevation) ? gpxStats.maxElevation : 0;
  const elevationGainPerKm = Number.isFinite(gpxStats.elevationGainPerKm)
    ? gpxStats.elevationGainPerKm
    : 0;

  // ---------- Tier 1: High-Altitude & Iconic Region Overrides ----------

  if (countryCode && EUROPEAN_ALPINE_COUNTRIES.has(countryCode)) {
    if (maxElevation >= TIER1_ALPINE_MAX_ELEV_M) {
      return buildResult('alpine', 1, `${countryCode} + ${Math.round(maxElevation)}m max elev`);
    }
    if (elevationGainPerKm >= TIER1_ALPINE_GAIN_PER_KM) {
      return buildResult(
        'alpine',
        1,
        `${countryCode} + ${elevationGainPerKm.toFixed(1)}m/km gain`
      );
    }
  }

  if (countryCode === 'IT' && regionText && TUSCANY_REGION_PATTERN.test(regionText)) {
    return buildResult('strade', 1, `IT + ${regionText}`);
  }

  if (countryCode === 'BE') {
    return buildResult('roubaix', 1, 'BE Flanders / Cobbles');
  }

  if (countryCode === 'FR' && lat !== null && lat > NORTHERN_FRANCE_COBBLES_LAT) {
    return buildResult('roubaix', 1, `FR + lat ${lat.toFixed(2)}°N > ${NORTHERN_FRANCE_COBBLES_LAT}°`);
  }

  // ---------- Tier 2: Country Defaults ----------

  if (countryCode && COUNTRY_DEFAULT_SCENERY[countryCode]) {
    return buildResult(
      COUNTRY_DEFAULT_SCENERY[countryCode],
      2,
      `${countryCode} country default`
    );
  }

  // ---------- Tier 3: Elevation Fallbacks (Unmapped Countries / Offline) ----------

  const countryPrefix = countryCode ? `${countryCode} unmapped, ` : '';

  if (maxElevation >= TIER3_ALPINE_MAX_ELEV_M) {
    return buildResult(
      'alpine',
      3,
      `${countryPrefix}${Math.round(maxElevation)}m max elev fallback`
    );
  }

  if (elevationGainPerKm >= TIER3_ALPINE_GAIN_PER_KM) {
    return buildResult(
      'alpine',
      3,
      `${countryPrefix}${elevationGainPerKm.toFixed(1)}m/km gain fallback`
    );
  }

  if (elevationGainPerKm >= TIER3_ROLLING_GAIN_PER_KM) {
    return buildResult(
      'ardennes',
      3,
      `${countryPrefix}${elevationGainPerKm.toFixed(1)}m/km rolling hills fallback`
    );
  }

  return buildResult('classic', 3, `${countryPrefix}flat countryside fallback`);
}
