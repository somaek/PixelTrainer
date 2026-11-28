/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  RoadsideTextureId,
  RouteTheme,
  SceneryBiomeId,
  SceneryPresetId,
} from './types.ts';

export interface SceneryPresetConfig {
  id: SceneryPresetId;
  label: string;
  shortLabel: string;
  description: string;
  farLayer: string;
  midLayer: string;
  roadsideTexture: RoadsideTextureId;
  skyTopColor: string;
  skyMidColor?: string;
  skyBottomColor: string;
  hazeTint: string;
  accentHex: string;
  landColor: string;
}

export interface LayerAssetOption {
  id: SceneryBiomeId;
  label: string;
  path: string;
}

export interface RoadsideTextureOption {
  id: RoadsideTextureId;
  label: string;
}

/**
 * Decoupled Far Background Layer PNGs in `public/assets/far-*.png` (9 Biomes)
 */
export const FAR_LAYER_OPTIONS: readonly LayerAssetOption[] = [
  { id: 'alpine', label: 'Alpine Peaks (far-alpine.png)', path: '/assets/far-alpine.png' },
  {
    id: 'northern-classics',
    label: 'Northern Classics Horizon (far-northern-classics.png)',
    path: '/assets/far-northern-classics.png',
  },
  {
    id: 'french-countryside',
    label: 'French Countryside Hills (far-french-countryside.png)',
    path: '/assets/far-french-countryside.png',
  },
  { id: 'tuscany', label: 'Tuscan Ridges (far-tuscany.png)', path: '/assets/far-tuscany.png' },
  {
    id: 'mediterranean',
    label: 'Mediterranean Coast (far-mediterranean.png)',
    path: '/assets/far-mediterranean.png',
  },
  {
    id: 'arid',
    label: 'Arid Western & Outback Hills (far-arid.png)',
    path: '/assets/far-arid.png',
  },
  {
    id: 'desert',
    label: 'Desert Canyons & Distant Mesas (far-desert.png)',
    path: '/assets/far-desert.png',
  },
  {
    id: 'east-asia',
    label: 'East Asia Coastal Bay & Headlands (far-east-asia.png)',
    path: '/assets/far-east-asia.png',
  },
  { id: 'nordic', label: 'Nordic Fjords (far-nordic.png)', path: '/assets/far-nordic.png' },
  { id: 'city', label: 'City Skyline (far-city.png)', path: '/assets/far-city.png' },
];

/**
 * Decoupled Midground Layer PNGs in `public/assets/mid-*.png` (10 Biomes, ~500-600px tall)
 */
export const MID_LAYER_OPTIONS: readonly LayerAssetOption[] = [
  { id: 'alpine', label: 'Alpine Conifer Forest (mid-alpine.png)', path: '/assets/mid-alpine.png' },
  {
    id: 'northern-classics',
    label: 'Flemish Farmland & Brick (mid-northern-classics.png)',
    path: '/assets/mid-northern-classics.png',
  },
  {
    id: 'french-countryside',
    label: 'French Hedgerows & Villages (mid-french-countryside.png)',
    path: '/assets/mid-french-countryside.png',
  },
  {
    id: 'tuscany',
    label: 'Tuscan Cypress & Clay Hills (mid-tuscany.png)',
    path: '/assets/mid-tuscany.png',
  },
  {
    id: 'mediterranean',
    label: 'Mediterranean Cliffs & Pines (mid-mediterranean.png)',
    path: '/assets/mid-mediterranean.png',
  },
  {
    id: 'arid',
    label: 'Arid Scrubland, Ranch Fences & Eucalyptus (mid-arid.png)',
    path: '/assets/mid-arid.png',
  },
  {
    id: 'desert',
    label: 'Desert Red-Rock Buttes, Cacti & Oasis (mid-desert.png)',
    path: '/assets/mid-desert.png',
  },
  {
    id: 'east-asia',
    label: 'East Asia Coastal Village & Cliffs (mid-east-asia.png)',
    path: '/assets/mid-east-asia.png',
  },
  {
    id: 'nordic',
    label: 'Nordic Spruce & Heath (mid-nordic.png)',
    path: '/assets/mid-nordic.png',
  },
  {
    id: 'city',
    label: 'Urban Boulevards & Blocks (mid-city.png)',
    path: '/assets/mid-city.png',
  },
];

/**
 * All 14 preserved procedural roadside textures in `src/game/pixelTerrain.ts`
 */
export const ROADSIDE_TEXTURE_OPTIONS: readonly RoadsideTextureOption[] = [
  { id: 'france', label: 'French Countryside Verge (Grass & Hedgerow)' },
  { id: 'alpine', label: 'Alpine Pine & Slate Verge' },
  { id: 'roubaix', label: 'Northern Classics Flemish Verge' },
  { id: 'ardennes', label: 'Ardennes Mossy Forest Verge' },
  { id: 'strade', label: 'Tuscan Ochre & Cypress Verge' },
  { id: 'coastal', label: 'Mediterranean Scrub & Limestone Verge' },
  { id: 'arid', label: 'Arid Dry Grassland & Sagebrush Verge' },
  { id: 'middleeast', label: 'Desert Sand, Red Rock & Cactus Verge' },
  { id: 'kyushu', label: 'East Asia Autumn Maple Verge' },
  { id: 'poland', label: 'Nordic / Boreal Meadow Verge' },
  { id: 'classic', label: 'Classic Green Meadow & Urban Verge' },
  { id: 'croatia', label: 'Adriatic Karst & Pine Verge' },
  { id: 'gyeongnam', label: 'Coastal Pine & Terraced Verge' },
  { id: 'poyang', label: 'Subtropical Lush Wetland Verge' },
];

/**
 * Single Mix-and-Match Scenery Presets Registry (9 Core Biomes + 3 Regional Mix-and-Match Presets)
 */
export const SCENERY_PRESETS: Record<SceneryPresetId, SceneryPresetConfig> = {
  alpine: {
    id: 'alpine',
    label: 'High Alpine Peaks',
    shortLabel: 'Alpine',
    description: 'Snow-capped high peaks, deep conifer valleys & crisp alpine sky',
    farLayer: '/assets/far-alpine.png',
    midLayer: '/assets/mid-alpine.png',
    roadsideTexture: 'alpine',
    skyTopColor: '#2b6cb8',
    skyMidColor: '#9ecff2',
    skyBottomColor: '#dff2fb',
    hazeTint: 'rgba(135, 206, 235, 0.25)',
    accentHex: '#38bdf8',
    landColor: '#6f9654',
  },
  'northern-classics': {
    id: 'northern-classics',
    label: 'Northern Classics (Flanders)',
    shortLabel: 'Classics',
    description: 'Overcast Flemish sky, low farmland horizon, brick villages & cobble country',
    farLayer: '/assets/far-northern-classics.png',
    midLayer: '/assets/mid-northern-classics.png',
    roadsideTexture: 'roubaix',
    skyTopColor: '#475569',
    skyMidColor: '#8d9bae',
    skyBottomColor: '#cbd5e1',
    hazeTint: 'rgba(176, 190, 206, 0.25)',
    accentHex: '#94a3b8',
    landColor: '#4c4030',
  },
  'french-countryside': {
    id: 'french-countryside',
    label: 'French Countryside',
    shortLabel: 'Countryside',
    description: 'Rolling green bocage hedgerows, sunflower fields, church spires & blue sky',
    farLayer: '/assets/far-french-countryside.png',
    midLayer: '/assets/mid-french-countryside.png',
    roadsideTexture: 'france',
    skyTopColor: '#4589d6',
    skyMidColor: '#bdddf3',
    skyBottomColor: '#e4f3fa',
    hazeTint: 'rgba(135, 206, 235, 0.25)',
    accentHex: '#22c55e',
    landColor: '#3f7c4c',
  },
  tuscany: {
    id: 'tuscany',
    label: 'Tuscany (Strade Bianche)',
    shortLabel: 'Tuscany',
    description: 'Golden-hour Tuscan sky, pencil cypress trees & Crete Senesi clay hills',
    farLayer: '/assets/far-tuscany.png',
    midLayer: '/assets/mid-tuscany.png',
    roadsideTexture: 'strade',
    skyTopColor: '#5c9ad2',
    skyMidColor: '#dbe6de',
    skyBottomColor: '#f7edd4',
    hazeTint: 'rgba(235, 214, 178, 0.25)',
    accentHex: '#f59e0b',
    landColor: '#948b14',
  },
  mediterranean: {
    id: 'mediterranean',
    label: 'Mediterranean Coast',
    shortLabel: 'Mediterranean',
    description: 'Azure sea cliffs, coastal pines, terracotta hills & bright coastal sunlight',
    farLayer: '/assets/far-mediterranean.png',
    midLayer: '/assets/mid-mediterranean.png',
    roadsideTexture: 'coastal',
    skyTopColor: '#0284c7',
    skyBottomColor: '#e0f2fe',
    hazeTint: 'rgba(135, 206, 235, 0.25)',
    accentHex: '#06b6d4',
    landColor: '#0369a1',
  },
  arid: {
    id: 'arid',
    label: 'Arid Scrubland (American West & Australia)',
    shortLabel: 'Arid',
    description:
      'Golden dry grasslands, eucalyptus & oak scrub, split-rail ranch fences & rocky foothills',
    farLayer: '/assets/far-arid.png',
    midLayer: '/assets/mid-arid.png',
    roadsideTexture: 'arid',
    skyTopColor: '#2874b8',
    skyMidColor: '#87c7ed',
    skyBottomColor: '#f3e6c8',
    hazeTint: 'rgba(225, 200, 162, 0.24)',
    accentHex: '#d97706',
    landColor: '#c6985e',
  },
  desert: {
    id: 'desert',
    label: 'Desert (Arizona & Middle East)',
    shortLabel: 'Desert',
    description:
      'Red-rock canyons & sandstone mesas, saguaro & prickly pear cacti, sand dunes & desert oasis washes',
    farLayer: '/assets/far-desert.png',
    midLayer: '/assets/mid-desert.png',
    roadsideTexture: 'middleeast',
    skyTopColor: '#1d74b8',
    skyMidColor: '#76bce0',
    skyBottomColor: '#f7ddb4',
    hazeTint: 'rgba(232, 194, 152, 0.25)',
    accentHex: '#ea580c',
    landColor: '#d89854',
  },
  'east-asia': {
    id: 'east-asia',
    label: 'East Asia Coast',
    shortLabel: 'East Asia',
    description: 'Rocky sea cliffs, coastal bays, stone seawalls, terraced hillsides & coastal pine villages',
    farLayer: '/assets/far-east-asia.png',
    midLayer: '/assets/mid-east-asia.png',
    roadsideTexture: 'gyeongnam',
    skyTopColor: '#2474bd',
    skyMidColor: '#87ccf2',
    skyBottomColor: '#daf1fc',
    hazeTint: 'rgba(155, 210, 238, 0.24)',
    accentHex: '#0ea5e9',
    landColor: '#7b8b45',
  },
  nordic: {
    id: 'nordic',
    label: 'Nordic Fjords & Boreal',
    shortLabel: 'Nordic',
    description: 'Glacial fjord peaks, silver birch & spruce forests, and mossy granite boreal hills',
    farLayer: '/assets/far-nordic.png',
    midLayer: '/assets/mid-nordic.png',
    roadsideTexture: 'poland',
    skyTopColor: '#2563a8',
    skyMidColor: '#7eb4dc',
    skyBottomColor: '#d4ebf7',
    hazeTint: 'rgba(135, 206, 235, 0.25)',
    accentHex: '#60a5fa',
    landColor: '#56521b',
  },
  city: {
    id: 'city',
    label: 'Urban City Circuit',
    shortLabel: 'City',
    description: 'Metropolitan skyline towers, urban boulevards & fast criterium blocks',
    farLayer: '/assets/far-city.png',
    midLayer: '/assets/mid-city.png',
    roadsideTexture: 'classic',
    skyTopColor: '#8ba8c4',
    skyMidColor: '#cfdce4',
    skyBottomColor: '#ebe6dc',
    hazeTint: 'rgba(164, 180, 198, 0.25)',
    accentHex: '#eab308',
    landColor: '#313b47',
  },
  // --- 3 Mix-and-Match Regional Presets ---
  'alpine-foothills': {
    id: 'alpine-foothills',
    label: 'Alpine Foothills',
    shortLabel: 'Foothills',
    description: 'Green French countryside valleys framed by towering snow-capped Alpine peaks',
    farLayer: '/assets/far-alpine.png',
    midLayer: '/assets/mid-french-countryside.png',
    roadsideTexture: 'france',
    skyTopColor: '#3678c8',
    skyMidColor: '#a8d4f4',
    skyBottomColor: '#e2f2fb',
    hazeTint: 'rgba(135, 206, 235, 0.25)',
    accentHex: '#34d399',
    landColor: '#356839',
  },
  'front-range': {
    id: 'front-range',
    label: 'Front Range (US Mountain West)',
    shortLabel: 'Front Range',
    description:
      'Dry western ranchland, sagebrush & golden foothills rising beneath snow-capped Rocky Mountain peaks',
    farLayer: '/assets/far-alpine.png',
    midLayer: '/assets/mid-arid.png',
    roadsideTexture: 'arid',
    skyTopColor: '#1e56a0',
    skyMidColor: '#7ebce6',
    skyBottomColor: '#efe3c6',
    hazeTint: 'rgba(215, 198, 172, 0.24)',
    accentHex: '#f59e0b',
    landColor: '#b68850',
  },
  ardennes: {
    id: 'ardennes',
    label: 'Ardennes Hills',
    shortLabel: 'Ardennes',
    description: 'Rolling green forest côtes under a cooler Northern European sky tint',
    farLayer: '/assets/far-northern-classics.png',
    midLayer: '/assets/mid-french-countryside.png',
    roadsideTexture: 'ardennes',
    skyTopColor: '#3b526b',
    skyBottomColor: '#b6c9d9',
    hazeTint: 'rgba(165, 188, 208, 0.25)',
    accentHex: '#10b981',
    landColor: '#2d5a3c',
  },
};

export const SCENERY_PRESET_LIST: readonly SceneryPresetConfig[] = [
  SCENERY_PRESETS.alpine,
  SCENERY_PRESETS['northern-classics'],
  SCENERY_PRESETS['french-countryside'],
  SCENERY_PRESETS.tuscany,
  SCENERY_PRESETS.mediterranean,
  SCENERY_PRESETS.arid,
  SCENERY_PRESETS.desert,
  SCENERY_PRESETS['east-asia'],
  SCENERY_PRESETS.nordic,
  SCENERY_PRESETS.city,
  SCENERY_PRESETS['alpine-foothills'],
  SCENERY_PRESETS['front-range'],
  SCENERY_PRESETS.ardennes,
];

const LEGACY_THEME_TO_PRESET: Record<string, SceneryPresetId> = {
  classic: 'french-countryside',
  france: 'french-countryside',
  roubaix: 'northern-classics',
  strade: 'tuscany',
  coastal: 'mediterranean',
  croatia: 'mediterranean',
  middleeast: 'desert',
  kyushu: 'east-asia',
  gyeongnam: 'east-asia',
  poyang: 'east-asia',
  poland: 'nordic',
};

const VALID_ROADSIDE_TEXTURES = new Set<RoadsideTextureId>(
  ROADSIDE_TEXTURE_OPTIONS.map((o) => o.id)
);

export function isRoadsideTextureId(val: unknown): val is RoadsideTextureId {
  return typeof val === 'string' && VALID_ROADSIDE_TEXTURES.has(val as RoadsideTextureId);
}

/**
 * Normalizes any RouteTheme (including legacy theme IDs) to one of the 12 canonical SceneryPresetIds.
 */
export function normalizeSceneryPresetId(theme?: RouteTheme | string | null): SceneryPresetId {
  if (!theme) return 'french-countryside';
  const trimmed = theme.trim();
  if (trimmed in SCENERY_PRESETS) {
    return trimmed as SceneryPresetId;
  }
  if (trimmed in LEGACY_THEME_TO_PRESET) {
    return LEGACY_THEME_TO_PRESET[trimmed];
  }
  return 'french-countryside';
}

/**
 * Looks up the full SceneryPresetConfig for a preset ID or legacy RouteTheme.
 */
export function getSceneryPreset(theme?: RouteTheme | string | null): SceneryPresetConfig {
  const id = normalizeSceneryPresetId(theme);
  return SCENERY_PRESETS[id] || SCENERY_PRESETS['french-countryside'];
}

export interface ResolvedCourseScenery {
  presetId: SceneryPresetId;
  preset: SceneryPresetConfig;
  farLayer: string;
  midLayer: string;
  roadsideTexture: RoadsideTextureId;
  skyTopColor: string;
  skyBottomColor: string;
  hazeTint: string;
}

/**
 * Resolves the effective Far Layer, Mid Layer, and Roadside Texture for a CourseRoute,
 * honoring any manual overrides configured in the Route Editor while keeping the roadside
 * texture locked to the course's Scenery Preset (or manual override).
 */
export function resolveCourseSceneryConfig(
  route?: Pick<
    CourseRoute,
    'theme' | 'farLayerOverride' | 'midLayerOverride' | 'roadsideTextureOverride' | 'sectors'
  > | null,
  activeSectorTheme?: RouteTheme | null
): ResolvedCourseScenery {
  const courseTheme =
    route?.theme ||
    route?.sectors?.find((s) => Boolean(s.theme))?.theme ||
    activeSectorTheme ||
    'french-countryside';
  const sectorOrCourseTheme = activeSectorTheme || courseTheme;
  const preset = getSceneryPreset(sectorOrCourseTheme);
  const coursePreset = getSceneryPreset(courseTheme);

  // Honor explicit manual roadside override; otherwise follow the active sector's theme
  // (falling back to the course theme) so background and roadside verge transition cohesively.
  let resolvedRoadside: RoadsideTextureId = preset.roadsideTexture;
  if (route?.roadsideTextureOverride && isRoadsideTextureId(route.roadsideTextureOverride)) {
    resolvedRoadside = route.roadsideTextureOverride;
  } else if (isRoadsideTextureId(sectorOrCourseTheme)) {
    resolvedRoadside = sectorOrCourseTheme;
  } else if (!activeSectorTheme && isRoadsideTextureId(courseTheme)) {
    resolvedRoadside = courseTheme;
  } else if (!activeSectorTheme) {
    resolvedRoadside = coursePreset.roadsideTexture;
  }

  return {
    presetId: preset.id,
    preset,
    farLayer: route?.farLayerOverride?.trim() || preset.farLayer,
    midLayer: route?.midLayerOverride?.trim() || preset.midLayer,
    roadsideTexture: resolvedRoadside,
    skyTopColor: preset.skyTopColor,
    skyBottomColor: preset.skyBottomColor,
    hazeTint: preset.hazeTint,
  };
}

// ============================================================================
// 5) Location & Elevation Auto-Selection (Default Scenery on GPX Upload)
// ============================================================================

export interface SceneryGeoData {
  /** ISO 3166-1 alpha-2 country code (e.g. 'FR', 'IT', 'BE', 'US', 'JP') */
  countryCode?: string | null;
  /** Region / State / Province from reverse geocoding (e.g. 'Tuscany', 'Toscana', 'Colorado', 'Wallonia') */
  region?: string | null;
  /** Optional explicit state field alias */
  state?: string | null;
  /** Optional county / department / sub-region (e.g. 'Siena', 'Liège') */
  county?: string | null;
  /** Start latitude in decimal degrees */
  lat?: number | null;
  /** Start longitude in decimal degrees */
  lon?: number | null;
}

export interface GpxSceneryStats {
  /** Maximum route elevation in meters */
  maxElevation: number;
  /** Average vertical gain per kilometer (totalElevationGainMeters / totalDistanceKm) */
  elevationGainPerKm: number;
  /** Optional total ascent in meters */
  totalAscentMeters?: number;
  /** Total route distance in kilometers */
  totalDistanceKm?: number;
}

export type GpxTerrainStats = GpxSceneryStats;

export interface ScenerySelectionResult {
  theme: SceneryPresetId;
  tier: 1 | 2 | 3;
  reason: string;
  logMessage: string;
}

/**
 * European Alpine countries eligible for Tier 1 High Alpine trigger.
 */
export const EUROPEAN_ALPINE_COUNTRIES = new Set<string>([
  'FR',
  'IT',
  'CH',
  'AT',
  'AD',
  'SI',
]);

/**
 * US Mountain West / Front Range states (postal abbreviations and full state names)
 */
const US_MOUNTAIN_WEST_CODES = new Set<string>(['CO', 'UT', 'NM', 'WY', 'MT', 'ID']);
const US_MOUNTAIN_WEST_REGEX =
  /\b(colorado|utah|new\s+mexico|wyoming|montana|idaho|front\s+range|rocky\s+mountain)\b/i;

/**
 * US Desert regions (Arizona & Sonoran Desert)
 */
const US_DESERT_CODES = new Set<string>(['AZ']);
const US_DESERT_REGEX =
  /\b(arizona|phoenix|tucson|scottsdale|sedona|sonoran|saguaro|maricopa|pima|yuma)\b/i;

/**
 * American West & Australian Scrubland / Outback states & regions
 */
const US_AMERICAN_WEST_CODES = new Set<string>(['CA', 'NV', 'TX', 'OR', 'WA', 'OK']);
const US_AMERICAN_WEST_REGEX =
  /\b(california|nevada|texas|oregon|washington|oklahoma|mojave|sierra\s+foothills|central\s+valley)\b/i;
const AUSTRALIA_ARID_SCRUB_REGEX =
  /\b(south\s+australia|adelaide|willunga|barossa|victoria|new\s+south\s+wales|queensland|western\s+australia|northern\s+territory|outback|flinders|grampians)\b/i;

/**
 * Eastern & Midwest US states for Tier 2 `french-countryside` vs `arid` distinction
 */
const US_EASTERN_MIDWEST_CODES = new Set<string>([
  'ME',
  'NH',
  'VT',
  'MA',
  'RI',
  'CT',
  'NY',
  'NJ',
  'PA',
  'DE',
  'MD',
  'DC',
  'VA',
  'WV',
  'NC',
  'SC',
  'GA',
  'FL',
  'AL',
  'MS',
  'TN',
  'KY',
  'OH',
  'MI',
  'IN',
  'IL',
  'WI',
  'MN',
  'IA',
  'MO',
  'AR',
  'LA',
  'ND',
  'SD',
  'NE',
  'KS',
]);
const US_EASTERN_MIDWEST_REGEX =
  /\b(east|eastern|midwest|new\s+england|mid[\s-]*atlantic|appalachia|maine|new\s+hampshire|vermont|massachusetts|rhode\s+island|connecticut|new\s+york|new\s+jersey|pennsylvania|delaware|maryland|virginia|west\s+virginia|north\s+carolina|south\s+carolina|georgia|florida|alabama|mississippi|tennessee|kentucky|ohio|michigan|indiana|illinois|wisconsin|minnesota|iowa|missouri|arkansas|louisiana|north\s+dakota|south\s+dakota|nebraska|kansas)\b/i;

/**
 * Tier 2 Country Defaults lookup table
 */
export const COUNTRY_DEFAULT_SCENERY: Readonly<Record<string, SceneryPresetId>> = {
  // FR, DE, CZ, AT, CH -> french-countryside (or alpine-foothills if maxElevation >= 900)
  FR: 'french-countryside',
  DE: 'french-countryside',
  CZ: 'french-countryside',
  AT: 'french-countryside',
  CH: 'french-countryside',
  // IT, HR, GR, PT -> mediterranean
  IT: 'mediterranean',
  HR: 'mediterranean',
  GR: 'mediterranean',
  PT: 'mediterranean',
  // US, AU, MX, AR, ZA, ES -> arid (American West, Australian bushland, dry ranchland & Iberian meseta; Eastern/Midwest US -> french-countryside)
  US: 'arid',
  AU: 'arid',
  MX: 'arid',
  AR: 'arid',
  ZA: 'arid',
  ES: 'arid',
  // Middle East & North African desert countries -> desert
  AE: 'desert',
  SA: 'desert',
  OM: 'desert',
  QA: 'desert',
  BH: 'desert',
  KW: 'desert',
  JO: 'desert',
  IL: 'desert',
  EG: 'desert',
  IQ: 'desert',
  YE: 'desert',
  MA: 'desert',
  TN: 'desert',
  DZ: 'desert',
  LY: 'desert',
  NA: 'desert',
  // BE, NL, DK, PL, GB -> northern-classics
  BE: 'northern-classics',
  NL: 'northern-classics',
  DK: 'northern-classics',
  PL: 'northern-classics',
  GB: 'northern-classics',
  // JP, KR, TW -> east-asia
  JP: 'east-asia',
  KR: 'east-asia',
  TW: 'east-asia',
  // NO, SE, FI, IE, CA -> nordic
  NO: 'nordic',
  SE: 'nordic',
  FI: 'nordic',
  IE: 'nordic',
  CA: 'nordic',
};

export function getSceneryDisplayLabel(theme: RouteTheme): string {
  return getSceneryPreset(theme).label;
}

function isUsDesertRegion(geo?: SceneryGeoData | null): boolean {
  const tokens = [geo?.region, geo?.state, geo?.county]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (US_DESERT_CODES.has(tok.toUpperCase())) return true;
    if (US_DESERT_REGEX.test(tok)) return true;
  }
  return false;
}

function isUsMountainWestRegion(geo?: SceneryGeoData | null): boolean {
  const tokens = [geo?.region, geo?.state, geo?.county]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (US_MOUNTAIN_WEST_CODES.has(tok.toUpperCase())) return true;
    if (US_MOUNTAIN_WEST_REGEX.test(tok)) return true;
  }
  return false;
}

function isUsAmericanWestRegion(geo?: SceneryGeoData | null): boolean {
  const tokens = [geo?.region, geo?.state, geo?.county]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (US_AMERICAN_WEST_CODES.has(tok.toUpperCase())) return true;
    if (US_AMERICAN_WEST_REGEX.test(tok)) return true;
  }
  return false;
}

function isAustraliaAridScrubRegion(geo?: SceneryGeoData | null): boolean {
  const tokens = [geo?.region, geo?.state, geo?.county]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (AUSTRALIA_ARID_SCRUB_REGEX.test(tok)) return true;
  }
  return false;
}

function isUsEasternOrMidwestRegion(geo?: SceneryGeoData | null): boolean {
  const tokens = [geo?.region, geo?.state, geo?.county]
    .filter((s): s is string => Boolean(s && s.trim()))
    .map((s) => s.trim());
  for (const tok of tokens) {
    if (US_EASTERN_MIDWEST_CODES.has(tok.toUpperCase())) return true;
    if (US_EASTERN_MIDWEST_REGEX.test(tok)) return true;
  }
  if (
    tokens.length === 0 &&
    typeof geo?.lon === 'number' &&
    Number.isFinite(geo.lon) &&
    geo.lon > -100 &&
    geo.lon < -65
  ) {
    return true;
  }
  return false;
}

/**
 * Helper to compute `GpxSceneryStats` from a parsed GPX track and/or computed course sectors.
 */
export function computeGpxTerrainStats(
  parsed: {
    maxElevationM?: number;
    rawAscentMeters?: number;
    totalDistanceKm?: number;
    points?: Array<{ ele?: number; smoothedElevationM?: number }>;
  },
  sectorTotalAscentMeters?: number
): GpxSceneryStats {
  let maxElevation = Number.isFinite(parsed.maxElevationM) ? Number(parsed.maxElevationM) : 0;
  if ((!maxElevation || maxElevation <= 0) && Array.isArray(parsed.points) && parsed.points.length > 0) {
    let highest = -Infinity;
    for (const pt of parsed.points) {
      const e = pt.smoothedElevationM ?? pt.ele;
      if (typeof e === 'number' && Number.isFinite(e) && e > highest) {
        highest = e;
      }
    }
    if (Number.isFinite(highest)) {
      maxElevation = highest;
    }
  }

  const totalAscent =
    typeof sectorTotalAscentMeters === 'number' &&
    Number.isFinite(sectorTotalAscentMeters) &&
    sectorTotalAscentMeters > 0
      ? sectorTotalAscentMeters
      : Number.isFinite(parsed.rawAscentMeters)
        ? Number(parsed.rawAscentMeters)
        : 0;

  const distKm =
    typeof parsed.totalDistanceKm === 'number' &&
    Number.isFinite(parsed.totalDistanceKm) &&
    parsed.totalDistanceKm > 0
      ? parsed.totalDistanceKm
      : 0;

  const elevationGainPerKm = distKm > 0.05 ? totalAscent / distKm : 0;

  return {
    maxElevation: Math.round(maxElevation),
    elevationGainPerKm: Math.round(elevationGainPerKm * 10) / 10,
    totalAscentMeters: Math.round(totalAscent),
    ...(distKm > 0 ? { totalDistanceKm: Math.round(distKm * 100) / 100 } : {}),
  };
}

/**
 * 3-Tier Location & Elevation Scenery Selector (`selectDefaultScenery(geoData, gpxStats)`):
 *
 * Tier 1 (Region + Elevation combos):
 * - High Alpine (`maxElevation >= 1500` or `elevationGainPerKm >= 22`) in `FR, IT, CH, AT, AD, SI` -> `alpine`
 * - US Mountain West / Front Range (`US` with `maxElevation >= 1500` or states `CO, UT, NM, WY, MT, ID`) -> `front-range` (or `alpine` if `maxElevation >= 2600`)
 * - American West & Australian Scrubland (`US` states `CA, AZ, NV, TX, OR, WA, OK` < 1500m or `AU` Outback/Adelaide/Victoria/NSW regions) -> `arid`
 * - Tuscany (`IT` + Tuscany/Siena region) -> `tuscany`
 * - Ardennes (`BE` with `elevationGainPerKm >= 12` or Wallonia/Liège region) -> `ardennes`
 * - Short flat loops (`totalDistanceKm <= 15` and `elevationGainPerKm < 8`) -> `city`
 * - Flanders / Cobbles (`BE` or `FR` with latitude > 49.5) -> `northern-classics`
 *
 * Tier 2 (Country Defaults):
 * - `FR, DE, CZ, AT, CH` -> `french-countryside` (or `alpine-foothills` if `maxElevation >= 900`)
 * - `IT, HR, GR, PT` -> `mediterranean`
 * - `US, AU, MX, AR, ZA, ES` -> `arid` (or `french-countryside` for Eastern/Midwest US)
 * - `BE, NL, DK, PL, GB` -> `northern-classics`
 * - `JP, KR, TW` -> `east-asia`
 * - `NO, SE, FI, IE, CA` -> `nordic`
 *
 * Tier 3 (Offline or Unmapped Country Elevation Fallback):
 * - `maxElevation >= 1400` or `elevationGainPerKm >= 20` -> `alpine`
 * - `elevationGainPerKm >= 10` -> `french-countryside`
 * - otherwise -> `northern-classics`
 */
export function selectDefaultScenery(
  geoData?: SceneryGeoData | null,
  gpxStats?: Partial<GpxSceneryStats> | null
): ScenerySelectionResult {
  const cc = (geoData?.countryCode || '').trim().toUpperCase();
  const regionText = [geoData?.region, geoData?.state, geoData?.county]
    .filter(Boolean)
    .join(' ')
    .trim();
  const lat =
    typeof geoData?.lat === 'number' && Number.isFinite(geoData.lat) ? geoData.lat : undefined;

  const maxElevation =
    typeof gpxStats?.maxElevation === 'number' && Number.isFinite(gpxStats.maxElevation)
      ? gpxStats.maxElevation
      : 0;
  const elevationGainPerKm =
    typeof gpxStats?.elevationGainPerKm === 'number' && Number.isFinite(gpxStats.elevationGainPerKm)
      ? gpxStats.elevationGainPerKm
      : 0;
  const totalDistanceKm =
    typeof gpxStats?.totalDistanceKm === 'number' &&
    Number.isFinite(gpxStats.totalDistanceKm) &&
    gpxStats.totalDistanceKm > 0
      ? gpxStats.totalDistanceKm
      : undefined;

  const buildResult = (
    theme: SceneryPresetId,
    tier: 1 | 2 | 3,
    reason: string
  ): ScenerySelectionResult => {
    const label = getSceneryDisplayLabel(theme);
    const logMessage = `Auto-selected Scenery: ${label} (Tier ${tier}: ${reason})`;
    return { theme, tier, reason, logMessage };
  };

  // --- TIER 1: Region + Elevation Specific Overrides ---
  // 1a. High Alpine (FR, IT, CH, AT, AD, SI with maxElevation >= 1500 or elevationGainPerKm >= 22)
  if (cc && EUROPEAN_ALPINE_COUNTRIES.has(cc)) {
    if (maxElevation >= 1500 || elevationGainPerKm >= 22) {
      const metricCue =
        maxElevation >= 1500
          ? `${Math.round(maxElevation)}m max elev`
          : `${elevationGainPerKm.toFixed(1)}m/km gain`;
      return buildResult('alpine', 1, `${cc} + ${metricCue}`);
    }
  }

  // 1b. Arizona / Sonoran Desert (US + AZ/Arizona/Phoenix/Tucson/Sedona -> desert unless >= 2600m alpine peak)
  if (cc === 'US' && isUsDesertRegion(geoData)) {
    const stateLabel = geoData?.state || geoData?.region || 'Arizona';
    if (maxElevation >= 2600) {
      return buildResult('alpine', 1, `US ${stateLabel} + ${Math.round(maxElevation)}m max elev`);
    }
    return buildResult('desert', 1, `US ${stateLabel} desert`);
  }

  // 1c. US Mountain West / Front Range (US with maxElevation >= 1500 or states CO, UT, NM, WY, MT, ID)
  if (cc === 'US' && (maxElevation >= 1500 || isUsMountainWestRegion(geoData))) {
    const stateLabel = geoData?.state || geoData?.region || 'Mountain West';
    if (maxElevation >= 2600) {
      return buildResult('alpine', 1, `US ${stateLabel} + ${Math.round(maxElevation)}m max elev`);
    }
    return buildResult(
      'front-range',
      1,
      `US ${stateLabel} + ${Math.round(maxElevation)}m max elev`
    );
  }

  // 1c. Tuscany / Strade Bianche (IT + Tuscany/Toscana/Siena region)
  if (cc === 'IT' && /\b(tuscany|toscana|siena|crete\s+senesi)\b/i.test(regionText)) {
    const matchedRegion = geoData?.region || geoData?.state || geoData?.county || 'Tuscany';
    return buildResult('tuscany', 1, `IT + ${matchedRegion} region`);
  }

  // 1d. Ardennes (BE with elevationGainPerKm >= 12 or Wallonia/Liège region)
  if (
    cc === 'BE' &&
    (elevationGainPerKm >= 12 ||
      /\b(wallonia|wallonie|walloon|li[eè]ge|luik|namur|luxembourg|ardennes)\b/i.test(regionText))
  ) {
    const cue =
      elevationGainPerKm >= 12
        ? `${elevationGainPerKm.toFixed(1)}m/km gain`
        : geoData?.region || geoData?.county || 'Wallonia/Liège';
    return buildResult('ardennes', 1, `BE + ${cue}`);
  }

  // 1e. Short flat loops (totalDistanceKm <= 15 and elevationGainPerKm < 8) -> city
  if (
    totalDistanceKm !== undefined &&
    totalDistanceKm <= 15 &&
    elevationGainPerKm < 8
  ) {
    return buildResult(
      'city',
      1,
      `Short flat loop (${totalDistanceKm.toFixed(1)}km, ${elevationGainPerKm.toFixed(1)}m/km)`
    );
  }

  // 1f. American West & Australian Scrubland regional match
  if (cc === 'US' && isUsAmericanWestRegion(geoData)) {
    const stateLabel = geoData?.state || geoData?.region || 'American West';
    return buildResult('arid', 1, `US ${stateLabel} American West scrubland`);
  }
  if (cc === 'AU' && isAustraliaAridScrubRegion(geoData)) {
    const stateLabel = geoData?.state || geoData?.region || 'Australian Bushland';
    return buildResult('arid', 1, `AU ${stateLabel} scrubland`);
  }

  // 1g. Flanders / Cobbles (BE or Northern France with lat > 49.5) -> northern-classics
  if (cc === 'BE') {
    return buildResult('northern-classics', 1, 'BE Flanders / Cobbles');
  }
  if (cc === 'FR' && typeof lat === 'number' && lat > 49.5) {
    return buildResult(
      'northern-classics',
      1,
      `FR Northern Classics (lat ${lat.toFixed(2)}°N > 49.5°)`
    );
  }

  // --- TIER 2: Country-Level Defaults ---
  if (cc && cc in COUNTRY_DEFAULT_SCENERY) {
    if (cc === 'FR' || cc === 'DE' || cc === 'CZ' || cc === 'AT' || cc === 'CH') {
      if (maxElevation >= 900) {
        return buildResult(
          'alpine-foothills',
          2,
          `${cc} country default + ${Math.round(maxElevation)}m max elev`
        );
      }
      return buildResult('french-countryside', 2, `${cc} country default`);
    }

    if (cc === 'US') {
      if (isUsEasternOrMidwestRegion(geoData)) {
        return buildResult('french-countryside', 2, 'US Eastern/Midwest default');
      }
      return buildResult('arid', 2, 'US American West default');
    }

    return buildResult(COUNTRY_DEFAULT_SCENERY[cc], 2, `${cc} country default`);
  }

  // --- TIER 3: Elevation-Only Fallback (Offline or Unmapped Country) ---
  const prefix = cc ? `Unmapped country ${cc}` : 'Offline/No-Geo';
  if (maxElevation >= 1400 || elevationGainPerKm >= 20) {
    return buildResult(
      'alpine',
      3,
      `${prefix} · ${Math.round(maxElevation)}m max elev, ${elevationGainPerKm.toFixed(1)}m/km`
    );
  }
  if (elevationGainPerKm >= 10) {
    return buildResult(
      'french-countryside',
      3,
      `${prefix} · ${elevationGainPerKm.toFixed(1)}m/km rolling terrain`
    );
  }
  return buildResult(
    'northern-classics',
    3,
    `${prefix} · ${elevationGainPerKm.toFixed(1)}m/km flat/rolling terrain`
  );
}
