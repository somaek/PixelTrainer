/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { getSectorAtDistance } from '../track.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { resolveRouteBanners } from '../stageRace.ts';
import type { CourseRoute, RouteTheme, SceneryBiomeId, SceneryPresetId } from '../types.ts';
import {
  computeBuildingYardTreeOffsets,
  computeWildAridTreeAllowance,
  getImmediateRouteClimateProfile,
  isAridOrSemiAridClimate,
  sampleRouteClimateAt,
  type RouteClimateInterpolated,
  type RouteClimateProfile,
} from '../routeClimate.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import {
  FARMLAND_ROADSIDE_CORRIDOR_MAX_M,
  TREE_BUILDING_CLEARANCE_M,
  WATER_SHORELINE_BUFFER_M,
  collectBridgeAndWaterCausewaySpans,
  createBuildingSpatialIndex,
  isPointInsideBuildingFootprintObb,
  type OsmBuildingFootprint3D,
  type OsmBuildingSpatialIndex,
  type OsmSceneryDataset3D,
} from './osmLandcover3d.ts';
import {
  getGraphicsPresetConfig,
  type GraphicsPresetTier,
} from './graphicsPresets.ts';
import {
  applyDistanceFade,
  applyTreeLodSilhouetteCrossFade,
  createDistanceFadeUniforms,
  createTreeLodCrossFadeUniforms,
  getChunkCullDistance,
} from './distanceFadeShader.ts';
import { ROAD_SURFACE_ELEV_M } from './roadMeshBuilder.ts';
import {
  createSatelliteCoverSample,
  type SatelliteCoverSample,
  type Terrain3D,
} from './terrainMeshBuilder.ts';
import {
  attachFoliageWindShader,
  buildMidgroundTreeSilhouetteGeo,
  buildPairedTreeGeometry,
  buildStylizedConiferVariantGeometry,
  composeNaturalTreeMatrix,
  computeGeographicTreelineM,
  computeSubalpineTreelineTaper,
  createOpaqueConiferMaterial,
  getFoliageTextureFamilyForTree,
  isAustraliaRegion,
  isWesternNorthAmerica,
  sampleConiferFoliageColor,
  sampleTreeFoliageColor,
  type MidgroundTreeSilhouetteStyle,
} from './treeGeometry3d.ts';
import {
  buildAlpineScrubMoundGeometry,
  buildMidSlopeSlateBoulderGeometry,
  createMidSlopeBoulderMaterial,
  createMidSlopeScrubMaterial,
  MIDSLOPE_CLUTTER_TUNING,
  sampleAlpineGroveField,
} from './midSlopeClutter3d.ts';

export { MIDSLOPE_CLUTTER_TUNING };
import {
  createFoliageAtlasTexture,
  type FoliageTextureFamily,
} from './foliageTextures3d.ts';
import {
  applyMetricFacadeShader,
  buildUrbanArchetypeGeometries,
  computeBuildingSlopeGrounding,
  createUrbanFacadeTexture,
  inferRegionalCityStyle,
  REGIONAL_CITY_PALETTES,
  type RegionalCityPalette,
  type UrbanArchetypeId,
} from './urbanGeometry3d.ts';
import {
  applySceneryAtmosphericHaze,
  type AtmosphericHazeUniforms3D,
} from './skySystem3d.ts';

export interface SceneryBuildStats3D {
  source: 'openfreemap' | 'fallback';
  tilesLoaded: number;
  trees: number;
  buildings: number;
  roadsideProps: number;
  spectators: number;
}

const SEGMENT_LENGTH_M = 2000;
export const BUILDING_CULL_RADIUS_M = 5200;
export const FOREST_CULL_RADIUS_M = 6400;
/** Distance threshold where 250m forest chunks switch from hero trees to 18-tri LOD silhouettes (High preset default: 295 + 28 + 35). */
export const TREE_HERO_LOD_DIST_M = 358;
export const TREE_LOD_CROSS_M = 40;
export const TREE_LOD_FULL_M = TREE_HERO_LOD_DIST_M - TREE_LOD_CROSS_M * 0.5;
export const TREE_LOD_END_M = TREE_LOD_FULL_M + TREE_LOD_CROSS_M;

export interface TreeLodShares {
  detailedShare: number;
  silhouetteShare: number;
}

/**
 * Complementary tree LOD cross-fade shares across [fullM, fullM + crossM].
 * Always satisfies detailedShare + silhouetteShare === 1.
 */
export function computeTreeLodShares(
  distanceM: number,
  fullM = TREE_LOD_FULL_M,
  crossM = TREE_LOD_CROSS_M
): TreeLodShares {
  const span = Math.max(1e-4, crossM);
  if (!(distanceM > fullM)) {
    return { detailedShare: 1, silhouetteShare: 0 };
  }
  if (distanceM >= fullM + span) {
    return { detailedShare: 0, silhouetteShare: 1 };
  }
  const silhouetteShare = Math.min(1, Math.max(0, (distanceM - fullM) / span));
  const detailedShare = 1 - silhouetteShare;
  return { detailedShare, silhouetteShare };
}
const FOREST_SUBCHUNK_COUNT = 8;
const MAX_LIVE_SEGMENTS = 10;
const MAX_LIVE_SEGMENTS_ULTRA = 12;
const STREAM_BEHIND_SEGMENTS = 1;
const STREAM_AHEAD_SEGMENTS = 4;
const STREAM_AHEAD_SEGMENTS_ULTRA = 6;
const CULL_BEHIND_ALLOWANCE_M = 75;
const CULL_BEHIND_ALLOWANCE_REAR_M = 120;

const MIN_CLEAR_TARMAC_M = 5.2;
const MIN_CLEAR_SPECTATOR_M = 4.55;
const MIN_CLEAR_TREE_M = 9.5;
const MIN_CLEAR_BUILDING_M = 10.5;
const MIN_CLEAR_BARRIER_M = 4.15;

const PER_SEG_MAX_TREES = 1200;
const PER_SEG_MAX_BUILDINGS = 1200;
const PER_SEG_MAX_PROPS = 1200;
const PER_SEG_MAX_SPECTATORS = 1800;

const UP_Y = new THREE.Vector3(0, 1, 0);

type TreeVariantId =
  | 'pine'
  | 'snowPine'
  | 'deciduous'
  | 'aspen'
  | 'cypress'
  | 'umbrella'
  | 'aridTree'
  | 'eucalyptus';
type RuralPropKind = 'fence' | 'stoneWall' | 'post';

function getLodStyleForTreeVariant(variant: TreeVariantId): MidgroundTreeSilhouetteStyle {
  if (variant === 'pine' || variant === 'snowPine' || variant === 'cypress') return 'conifer';
  if (variant === 'eucalyptus') return 'eucalyptus';
  return 'broadleaf';
}

interface BiomeScenerySpec {
  trees: [TreeVariantId, TreeVariantId, TreeVariantId?];
  wallPalette: readonly number[];
  roofPalette: readonly number[];
  ruralProp: RuralPropKind;
  hasSnowPines: boolean;
  isArid: boolean;
}

const BIOME_SCENERY_SPECS: Record<SceneryBiomeId, BiomeScenerySpec> = {
  nordic: {
    trees: ['pine', 'deciduous', 'snowPine'],
    wallPalette: [0xa63429, 0xd49b35, 0xeaeef2, 0x3b4d5e, 0x8f2d24],
    roofPalette: [0x2c333d, 0x383d47, 0x1e242b],
    ruralProp: 'fence',
    hasSnowPines: true,
    isArid: false,
  },
  alpine: {
    trees: ['pine', 'deciduous', 'snowPine'],
    wallPalette: [0xe8dfd1, 0xc79a6b, 0x8f6240, 0xd8cdb8],
    roofPalette: [0x47413d, 0x363a42, 0x5c4438],
    ruralProp: 'fence',
    hasSnowPines: true,
    isArid: false,
  },
  'northern-classics': {
    trees: ['deciduous', 'pine'],
    wallPalette: [0x9e513c, 0xb86648, 0xd6c7b2, 0x874534],
    roofPalette: [0x3b3f47, 0x733a2c, 0x2c3038],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  'french-countryside': {
    trees: ['deciduous', 'pine'],
    wallPalette: [0xe2d6be, 0xd4c3a3, 0xc4b08d, 0xebe3d3],
    roofPalette: [0x3f4959, 0x6b4b3e, 0x2f3847],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  city: {
    trees: ['deciduous', 'deciduous'],
    wallPalette: [0xe3dac9, 0xd4cbb9, 0xc7bfb2, 0xb8b2a8],
    roofPalette: [0x475361, 0x3b4552, 0x56606d],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  tuscany: {
    trees: ['cypress', 'umbrella', 'deciduous'],
    wallPalette: [0xe8c78b, 0xd99b66, 0xeddcb9, 0xc97b59],
    roofPalette: [0xa64e33, 0x8f412a, 0xb55d3b],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  mediterranean: {
    trees: ['cypress', 'umbrella', 'deciduous'],
    wallPalette: [0xf2ece1, 0xe8d5b5, 0xdca57d, 0xf0e3cc],
    roofPalette: [0xb35436, 0x99452c, 0xc26942],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  'east-asia': {
    trees: ['pine', 'deciduous'],
    wallPalette: [0xe6e3dc, 0xc9c4b8, 0x8a7d70, 0xd8cfc0],
    roofPalette: [0x262d38, 0x35404f, 0x1e242e],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  arid: {
    trees: ['aridTree', 'aridTree'],
    wallPalette: [0xd9be96, 0xc79e72, 0xe3d1b4, 0xb8865c],
    roofPalette: [0x8c6345, 0xa87754, 0x73523b],
    ruralProp: 'post',
    hasSnowPines: false,
    isArid: true,
  },
  desert: {
    trees: ['aridTree', 'aridTree'],
    wallPalette: [0xe0c094, 0xc9986b, 0xebd3af, 0xb37f56],
    roofPalette: [0x9c6e4b, 0x82593d, 0xb0805c],
    ruralProp: 'post',
    hasSnowPines: false,
    isArid: true,
  },
};

/**
 * Subtle, desaturated matte country/regional palettes for Start & Finish banner barriers.
 * Designed to avoid flat toy-like blocks while subtly nodding to the host nation.
 */
const COUNTRY_BARRIER_PALETTES: Record<string, readonly number[]> = {
  // France: muted slate-navy, warm stone-cream, dusty claret
  FR: [0x3d4d63, 0xd8d3c8, 0x7c3e45],
  // Belgium / Flanders: charcoal-slate, muted ochre-gold, dusty burgundy
  BE: [0x363b42, 0xa88a44, 0x733a3a],
  // Italy: dusty sage-olive, warm parchment, muted terracotta
  IT: [0x4c6852, 0xdbd4c5, 0x8f493e],
  // Spain: muted terracotta-crimson, warm ochre-sand, dusty charcoal
  ES: [0x8c423b, 0xb8934b, 0x3f434a],
  // Netherlands: muted burnt-ochre, slate-navy, warm cream
  NL: [0xa66538, 0x3f5066, 0xd8d3c7],
  // Great Britain / United States / Norway: muted slate-navy, stone-cream, dusty crimson
  GB: [0x3b4d63, 0xd9d5cc, 0x7f3d42],
  US: [0x3b4d63, 0xd9d5cc, 0x7f3d42],
  NO: [0x3a4d61, 0xd9d5cc, 0x843e42],
  // Switzerland / Denmark / Poland / Japan: muted crimson-slate, warm stone-cream
  CH: [0x823e3e, 0xd9d4c9, 0x4b5159],
  DK: [0x844143, 0xd9d4c9, 0x484f57],
  PL: [0xd9d4c9, 0x844246, 0x4a515a],
  JP: [0xdad5ca, 0x7c3d41, 0x3c434d],
  KR: [0xdad5ca, 0x3f526b, 0x7d4346],
  CN: [0x87433f, 0xb08a49, 0x454950],
  // Germany: muted charcoal, dusty burgundy, muted ochre
  DE: [0x353940, 0x783c3c, 0xa88a4a],
  // Croatia: muted Adriatic navy, warm cream, dusty brick-red
  HR: [0x3c4f66, 0xd8d3c8, 0x854340],
  // Australia: muted eucalyptus-slate, warm sand-ochre, deep navy
  AU: [0x384b61, 0xa89262, 0x4b6355],
};

const DEFAULT_BARRIER_PALETTE: readonly number[] = [0x3e4c5e, 0xd6d1c6, 0x6f4346];

/**
 * Resolves a subtle, toned-down host-country banner barrier palette for Start & Finish chutes
 * from route naming cues, coordinates, or active biome.
 */
export function resolveCourseBarrierPalette(
  course: Pick<CourseRoute, 'id' | 'name' | 'description' | 'startLocation' | 'finishLocation' | 'raceSeriesName'> | null | undefined,
  meanLat: number | undefined,
  originLon: number | undefined,
  biomeId: SceneryBiomeId
): readonly number[] {
  const text = `${course?.id ?? ''} ${course?.name ?? ''} ${course?.raceSeriesName ?? ''} ${course?.startLocation ?? ''} ${course?.finishLocation ?? ''} ${course?.description ?? ''}`;

  let cc: string | undefined;
  if (/\b(paris[- ]roubaix|roubaix|tour de france|tdff|dauphin[eé]|paris[- ]nice|ventoux|alpe d['’ ]huez|tourmalet|galibier|izoard|compi[eè]gne|bretagne|strasbourg|lyon|bordeaux|nice|france)\b/i.test(text)) {
    cc = 'FR';
  } else if (/\b(flanders|vlaanderen|ronde|gent[- ]wevelgem|omloop|kuurne|brussel|oudenaarde|muur|wallon|li[eè]ge|luik|ardennes|antwerp|waregem|belgium)\b/i.test(text)) {
    cc = 'BE';
  } else if (/\b(giro|strade bianche|sanremo|san remo|milano|milan|lombardia|stelvio|siena|tuscany|toscana|tirreno|italy|italia)\b/i.test(text)) {
    cc = 'IT';
  } else if (/\b(vuelta|catalunya|barcelona|madrid|bilbao|san sebasti[aá]n|angliru|spain|espa[nñ]a)\b/i.test(text)) {
    cc = 'ES';
  } else if (/\b(amstel|limburg|valkenburg|rotterdam|utrecht|amsterdam|netherlands)\b/i.test(text)) {
    cc = 'NL';
  } else if (/\b(britain|yorkshire|london|england|scotland|wales|united kingdom)\b/i.test(text)) {
    cc = 'GB';
  } else if (/\b(suisse|romandie|switzerland|zurich|zürich|geneva|lausanne)\b/i.test(text)) {
    cc = 'CH';
  } else if (/\b(deutschland|germany|hamburg|frankfurt|eschborn|munich|münchen)\b/i.test(text)) {
    cc = 'DE';
  } else if (/\b(poland|pologne|polska|warsaw|krakow|kraków)\b/i.test(text)) {
    cc = 'PL';
  } else if (/\b(cro race|croatia|zagreb|split|dubrovnik|istria)\b/i.test(text)) {
    cc = 'HR';
  } else if (/\b(arctic race|norway|norge|oslo|bergen|trondheim|troms[oø])\b/i.test(text)) {
    cc = 'NO';
  } else if (/\b(denmark|danmark|copenhagen|aarhus)\b/i.test(text)) {
    cc = 'DK';
  } else if (/\b(tour down under|tdu|willunga|adelaide|melbourne|sydney|australia)\b/i.test(text)) {
    cc = 'AU';
  } else if (/\b(kyushu|okinawa|tokyo|fuji|saga|fukuoka|osaka|japan)\b/i.test(text)) {
    cc = 'JP';
  } else if (/\b(gyeongnam|seoul|busan|korea)\b/i.test(text)) {
    cc = 'KR';
  } else if (/\b(poyang|beijing|shanghai|hainan|china)\b/i.test(text)) {
    cc = 'CN';
  } else if (/\b(california|colorado|utah|arizona|virginia|boulder|usa|united states)\b/i.test(text)) {
    cc = 'US';
  }

  if (!cc && typeof meanLat === 'number' && typeof originLon === 'number' && Number.isFinite(meanLat) && Number.isFinite(originLon)) {
    if (originLon >= 122 && originLon <= 148 && meanLat >= 24 && meanLat <= 46) cc = 'JP';
    else if (originLon >= 124 && originLon <= 131 && meanLat >= 33 && meanLat <= 39) cc = 'KR';
    else if (originLon >= 98 && originLon < 124 && meanLat >= 18 && meanLat <= 45) cc = 'CN';
    else if (originLon >= 112 && originLon <= 155 && meanLat >= -44 && meanLat <= -10) cc = 'AU';
    else if (originLon >= -130 && originLon <= -65 && meanLat >= 24 && meanLat <= 52) cc = 'US';
    else if (originLon >= -8.5 && originLon <= 1.8 && meanLat >= 49.9 && meanLat <= 59.5) cc = 'GB';
    else if (originLon >= 2.5 && originLon <= 6.4 && meanLat >= 49.5 && meanLat <= 51.45) cc = 'BE';
    else if (originLon >= 3.3 && originLon <= 7.2 && meanLat > 51.45 && meanLat <= 53.6) cc = 'NL';
    else if (originLon >= 8.0 && originLon <= 15.2 && meanLat >= 54.5 && meanLat <= 57.8) cc = 'DK';
    else if (originLon >= 4.5 && originLon <= 31.0 && meanLat > 57.8 && meanLat <= 71.5) cc = 'NO';
    else if (originLon >= -9.5 && originLon <= 3.3 && meanLat >= 36.0 && meanLat <= 43.8) cc = 'ES';
    else if (originLon >= 6.0 && originLon <= 10.5 && meanLat >= 45.8 && meanLat <= 47.8) cc = 'CH';
    else if (originLon >= 7.6 && originLon <= 18.6 && meanLat >= 36.6 && meanLat <= 46.8) cc = 'IT';
    else if (originLon >= 13.5 && originLon <= 19.4 && meanLat >= 42.4 && meanLat <= 46.5) cc = 'HR';
    else if (originLon >= 14.1 && originLon <= 24.1 && meanLat >= 49.0 && meanLat <= 54.9) cc = 'PL';
    else if (originLon >= -5.2 && originLon <= 8.2 && meanLat >= 42.3 && meanLat <= 51.1) cc = 'FR';
    else if (originLon >= 6.0 && originLon <= 15.1 && meanLat >= 47.3 && meanLat <= 55.0) cc = 'DE';
  }

  if (!cc) {
    if (biomeId === 'northern-classics') cc = 'BE';
    else if (biomeId === 'tuscany' || biomeId === 'mediterranean') cc = 'IT';
    else if (biomeId === 'nordic') cc = 'NO';
    else if (biomeId === 'east-asia') cc = 'JP';
    else if (biomeId === 'arid' || biomeId === 'desert') cc = 'US';
    else cc = 'FR';
  }

  return COUNTRY_BARRIER_PALETTES[cc] ?? DEFAULT_BARRIER_PALETTE;
}

/**
 * Natural everyday spectator jacket/hoodie/coat wardrobe (~75% muted neutrals,
 * ~20% muted team/fan colors, ~5% crisp cycling/hi-vis accent).
 */
export const SPECTATOR_WARDROBE_COLORS: readonly number[] = [
  0x2c333d, // Charcoal coat
  0x26354a, // Deep navy windbreaker
  0x4b5563, // Slate fleece
  0x3f4e3c, // Olive field jacket
  0x9e886c, // Khaki / camel coat
  0x5e4537, // Warm earth brown
  0x767e89, // Heather grey hoodie
  0x3c5875, // Denim / muted blue jacket
  0xcfc8ba, // Natural cream knit
  0x6b323a, // Muted burgundy jacket
  0x333c48, // Dark slate shell
  0x52606e, // Blue-grey rain jacket
  0x857560, // Taupe parka
  0x2c3b47, // Deep petrol jacket
  0x963d3c, // Muted crimson fan jacket
  0x3d5c8c, // Muted cobalt fan jacket
  0x4d6b52, // Muted sage team hoodie
  0xae8138, // Muted ochre / gold knit
  0xbfb942, // Subtle hi-vis marshalling accent
];

const FARM_BARN_WALL_PALETTE: readonly number[] = [
  0x9e7d62,
  0xb8a48c,
  0x8d5244,
  0xc7b9a2,
  0x7d766b,
];

const FARM_BARN_ROOF_PALETTE: readonly number[] = [
  0x4d4642,
  0x6b3e33,
  0x3b424c,
  0x5c4f44,
];

const FARM_TRACTOR_PALETTE: readonly number[] = [
  0x9c3d35, // Muted Barn Red
  0x3f6b3c, // Muted Tractor Green
  0x3b5c85, // Muted Utility Blue
];

function mapPresetToBiomeId(presetId: string, baseElevM?: number): SceneryBiomeId {
  if (presetId === 'alpine-foothills') return 'alpine';
  if (presetId === 'front-range') return (baseElevM ?? 0) >= 2050 ? 'alpine' : 'arid';
  if (presetId === 'ardennes') return 'northern-classics';
  if (presetId in BIOME_SCENERY_SPECS) return presetId as SceneryBiomeId;
  return 'french-countryside';
}

function resolveBiomeId(
  course: CourseRoute,
  themeOrPreset?: SceneryPresetId | RouteTheme | string | null,
  baseElevM?: number
): SceneryBiomeId {
  if (typeof themeOrPreset === 'string') {
    if (
      themeOrPreset === 'alpine-foothills' ||
      themeOrPreset === 'front-range' ||
      themeOrPreset === 'ardennes' ||
      themeOrPreset in BIOME_SCENERY_SPECS
    ) {
      return mapPresetToBiomeId(themeOrPreset, baseElevM);
    }
  }
  const presetId = resolveCourseSceneryConfig(
    course,
    (themeOrPreset ?? course.theme) as RouteTheme | undefined
  ).preset.id;
  return mapPresetToBiomeId(presetId, baseElevM);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function seededRand(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function packCellKey(gx: number, gz: number): number {
  return (gx + 131072) * 262144 + (gz + 131072);
}

function estimateTerrainSlopeDeg(x: number, z: number, terrain: Terrain3D): number {
  const step = 8.0;
  const hx0 = terrain.sampleTerrainHeight(x - step, z);
  const hx1 = terrain.sampleTerrainHeight(x + step, z);
  const hz0 = terrain.sampleTerrainHeight(x, z - step);
  const hz1 = terrain.sampleTerrainHeight(x, z + step);
  const gx = (hx1 - hx0) / (step * 2);
  const gz = (hz1 - hz0) / (step * 2);
  const grad = Math.hypot(gx, gz);
  return Math.atan(grad) * (180 / Math.PI);
}

/**
 * Merges indexed/non-indexed sub-geometries into a single colored BufferGeometry (with normalized UVs
 * and an optional per-vertex `aTintMask` attribute when any part specifies `tint`).
 */
function mergeColoredGeometries(
  parts: Array<{ geom: THREE.BufferGeometry; color: number; tint?: number; anim?: number }>
): THREE.BufferGeometry {
  const expanded: Array<{
    pos: Float32Array;
    norm: Float32Array;
    uv: Float32Array;
    col: Float32Array;
    tint: Float32Array | null;
    anim: Float32Array | null;
  }> = [];
  let totalVerts = 0;
  let hasAnyTint = false;
  let hasAnyAnim = false;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].tint !== undefined) hasAnyTint = true;
    if (parts[i].anim !== undefined) hasAnyAnim = true;
  }
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const uvAttr = src.getAttribute('uv');
    const count = posAttr.count;

    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const col = new Float32Array(count * 3);
    const tint = hasAnyTint ? new Float32Array(count) : null;
    if (tint) tint.fill(parts[i].tint ?? 0);
    const anim = hasAnyAnim ? new Float32Array(count) : null;
    if (anim) anim.fill(parts[i].anim ?? 0);
    tmpColor.setHex(parts[i].color);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      const uIdx = v * 2;
      if (uvAttr) {
        uv[uIdx] = uvAttr.getX(v);
        uv[uIdx + 1] = uvAttr.getY(v);
      }

      col[k] = tmpColor.r;
      col[k + 1] = tmpColor.g;
      col[k + 2] = tmpColor.b;
    }

    expanded.push({ pos, norm, uv, col, tint, anim });
    totalVerts += count;

    if (src !== parts[i].geom) src.dispose();
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = new Float32Array(totalVerts * 3);
  const outTint = hasAnyTint ? new Float32Array(totalVerts) : null;
  const outAnim = hasAnyAnim ? new Float32Array(totalVerts) : null;

  let off3 = 0;
  let off2 = 0;
  let off1 = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, off3);
    outNorm.set(expanded[i].norm, off3);
    outCol.set(expanded[i].col, off3);
    outUv.set(expanded[i].uv, off2);
    if (outTint && expanded[i].tint) {
      outTint.set(expanded[i].tint!, off1);
    }
    if (outAnim && expanded[i].anim) {
      outAnim.set(expanded[i].anim!, off1);
    }
    off3 += expanded[i].pos.length;
    off2 += expanded[i].uv.length;
    off1 += expanded[i].pos.length / 3;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  if (outTint) {
    merged.setAttribute('aTintMask', new THREE.BufferAttribute(outTint, 1));
  }
  if (outAnim) {
    merged.setAttribute('aAnimMask', new THREE.BufferAttribute(outAnim, 1));
  }
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Low-poly galvanized grain silo placed sparingly beside rural farmhouses/barns.
 * Includes a -1.6m foundation skirt so hillside bases never float.
 */
export function createFarmSiloGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  const body = new THREE.CylinderGeometry(1.65, 1.68, 7.4, 8);
  body.translate(0, 2.1, 0);
  parts.push({ geom: body, color: 0xb5b3aa });

  for (const bandY of [2.0, 4.2]) {
    const band = new THREE.CylinderGeometry(1.72, 1.72, 0.22, 8);
    band.translate(0, bandY, 0);
    parts.push({ geom: band, color: 0x7f858d });
  }

  const dome = new THREE.ConeGeometry(1.85, 1.65, 8);
  dome.translate(0, 6.625, 0);
  parts.push({ geom: dome, color: 0x8c939c });

  return mergeColoredGeometries(parts);
}

/**
 * Low-poly agricultural tractor with blocky engine hood/chassis (`aTintMask = 1.0`),
 * cab glass & stack (`aTintMask = 0.0`), oversized rear tires (0.78m radius), and smaller front wheels (0.44m radius).
 */
export function createFarmTractorGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number; tint?: number }> = [];

  // Blocky main engine hood + lower frame (tinted per instance in muted red/green/blue)
  const chassis = new THREE.BoxGeometry(1.10, 0.52, 2.55);
  chassis.translate(0, 0.72, 0.15);
  parts.push({ geom: chassis, color: 0xffffff, tint: 1.0 });

  const hood = new THREE.BoxGeometry(0.92, 0.56, 1.38);
  hood.translate(0, 1.18, 0.72);
  parts.push({ geom: hood, color: 0xffffff, tint: 1.0 });

  // Rear wheel mudguard fenders & cab roof cap (tinted)
  for (const side of [-1, 1] as const) {
    const fender = new THREE.BoxGeometry(0.48, 0.22, 1.24);
    fender.translate(side * 0.86, 1.56, -0.68);
    parts.push({ geom: fender, color: 0xffffff, tint: 1.0 });
  }
  const cabRoof = new THREE.BoxGeometry(1.26, 0.18, 1.24);
  cabRoof.translate(0, 2.50, -0.58);
  parts.push({ geom: cabRoof, color: 0xffffff, tint: 1.0 });

  // Dark tinted cab cabin, front grille & exhaust pipe (untinted)
  const cabGlass = new THREE.BoxGeometry(1.08, 0.94, 1.08);
  cabGlass.translate(0, 1.94, -0.58);
  parts.push({ geom: cabGlass, color: 0x2f3b4a, tint: 0.0 });

  const grille = new THREE.BoxGeometry(0.84, 0.48, 0.12);
  grille.translate(0, 1.16, 1.42);
  parts.push({ geom: grille, color: 0x252a30, tint: 0.0 });

  const stack = new THREE.CylinderGeometry(0.06, 0.07, 1.05, 5);
  stack.translate(0.32, 1.88, 0.58);
  parts.push({ geom: stack, color: 0x343a42, tint: 0.0 });

  // Oversized rear tires (r = 0.78m) & wheel hubs
  for (const side of [-1, 1] as const) {
    const rearTire = new THREE.CylinderGeometry(0.78, 0.78, 0.42, 8);
    rearTire.rotateZ(Math.PI * 0.5);
    rearTire.translate(side * 0.88, 0.72, -0.68);
    parts.push({ geom: rearTire, color: 0x22262b, tint: 0.0 });

    const rearHub = new THREE.CylinderGeometry(0.36, 0.36, 0.46, 6);
    rearHub.rotateZ(Math.PI * 0.5);
    rearHub.translate(side * 0.88, 0.72, -0.68);
    parts.push({ geom: rearHub, color: 0xd2c8b4, tint: 0.0 });

    // Smaller front wheels (r = 0.44m) & wheel hubs
    const frontTire = new THREE.CylinderGeometry(0.44, 0.44, 0.26, 8);
    frontTire.rotateZ(Math.PI * 0.5);
    frontTire.translate(side * 0.72, 0.38, 1.12);
    parts.push({ geom: frontTire, color: 0x22262b, tint: 0.0 });

    const frontHub = new THREE.CylinderGeometry(0.20, 0.20, 0.30, 6);
    frontHub.rotateZ(Math.PI * 0.5);
    frontHub.translate(side * 0.72, 0.38, 1.12);
    parts.push({ geom: frontHub, color: 0xd2c8b4, tint: 0.0 });
  }

  return mergeColoredGeometries(parts);
}

// ============================================================================
// Procedural Low-Poly 3D Asset Geometries
// ============================================================================

/**
 * Low-poly building walls with a -3.5m extended stone foundation skirt below y=0
 * so buildings placed on fjord hillsides or road embankments NEVER float.
 */
function createBuildingWallsGeometry(
  hasGable: boolean,
  groundedBase = false
): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  if (!groundedBase) {
    // Legacy concrete/stone plinth from -3.5m up to +0.25m
    const plinth = new THREE.BoxGeometry(1.04, 3.75, 1.04);
    plinth.translate(0, -1.625, 0);
    parts.push({ geom: plinth, color: 0x878d96 });
  }

  // Main textured walls from 0.0 to 1.0m (scaled per building height)
  const body = new THREE.BoxGeometry(1.0, 1.0, 1.0);
  body.translate(0, 0.5, 0);
  parts.push({ geom: body, color: 0xffffff });

  if (hasGable) {
    // End-wall gable triangles along ±Z faces (from y=1.0 to y=1.34)
    const apex = 1.34;
    const gPos = new Float32Array([
      // +Z gable triangle
      -0.5, 1.0, 0.5, 0.5, 1.0, 0.5, 0.0, apex, 0.5,
      // -Z gable triangle
      0.5, 1.0, -0.5, -0.5, 1.0, -0.5, 0.0, apex, -0.5,
    ]);
    const gUv = new Float32Array([0, 0, 1, 0, 0.5, 0.3, 0, 0, 1, 0, 0.5, 0.3]);
    const gable = new THREE.BufferGeometry();
    gable.setAttribute('position', new THREE.BufferAttribute(gPos, 3));
    gable.setAttribute('uv', new THREE.BufferAttribute(gUv, 2));
    gable.computeVertexNormals();
    parts.push({ geom: gable, color: 0xf4f4f5 });
  }

  return mergeColoredGeometries(parts);
}

function createBuildingRoofGeometry(hasGable: boolean): THREE.BufferGeometry {
  if (!hasGable) {
    // Low parapet roof block sitting cleanly atop y = 1.0m
    const flat = new THREE.BoxGeometry(1.08, 0.14, 1.08);
    flat.translate(0, 1.07, 0);
    return flat;
  }

  // Overhanging pitched gable roof slopes + eaves capping y = 0.98..1.38
  const hw = 0.59;
  const hz = 0.56;
  const eaveY = 0.98;
  const ridgeY = 1.38;

  const verts = new Float32Array([
    // Left roof slope (x = -hw -> 0)
    -hw, eaveY, hz, 0, ridgeY, hz, 0, ridgeY, -hz,
    -hw, eaveY, hz, 0, ridgeY, -hz, -hw, eaveY, -hz,
    // Right roof slope (x = 0 -> +hw)
    0, ridgeY, hz, hw, eaveY, hz, hw, eaveY, -hz,
    0, ridgeY, hz, hw, eaveY, -hz, 0, ridgeY, -hz,
    // Underside soffit so tilted views stay watertight
    -hw, eaveY, -hz, hw, eaveY, hz, -hw, eaveY, hz,
    -hw, eaveY, -hz, hw, eaveY, -hz, hw, eaveY, hz,
  ]);
  const uvs = new Float32Array([
    0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1,
    0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1,
  ]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

function createRuralFenceGeometry(kind: RuralPropKind): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  if (kind === 'stoneWall') {
    const wall = new THREE.BoxGeometry(0.45, 1.15, 4.2);
    wall.translate(0, 0.22, 0);
    parts.push({ geom: wall, color: 0x9c988e });

    const cap = new THREE.BoxGeometry(0.52, 0.14, 4.24);
    cap.translate(0, 0.86, 0);
    parts.push({ geom: cap, color: 0xb5b0a4 });
  } else if (kind === 'post') {
    const post = new THREE.CylinderGeometry(0.08, 0.10, 1.35, 5);
    post.translate(0, 0.35, 0);
    parts.push({ geom: post, color: 0xe2e8f0 });

    const reflector = new THREE.BoxGeometry(0.18, 0.16, 0.18);
    reflector.translate(0, 0.88, 0);
    parts.push({ geom: reflector, color: 0xf97316 });
  } else {
    // 2-rail rustic timber roadside fence spanning 4.0m along Z
    for (const pz of [-1.6, 0, 1.6]) {
      const post = new THREE.BoxGeometry(0.14, 1.45, 0.14);
      post.translate(0, 0.38, pz);
      parts.push({ geom: post, color: 0x6b4c35 });
    }
    const rTop = new THREE.BoxGeometry(0.08, 0.11, 4.1);
    rTop.translate(0, 0.92, 0);
    parts.push({ geom: rTop, color: 0x856247 });

    const rBot = new THREE.BoxGeometry(0.08, 0.11, 4.1);
    rBot.translate(0, 0.56, 0);
    parts.push({ geom: rBot, color: 0x7a593f });
  }

  return mergeColoredGeometries(parts);
}

function createUtilityPoleGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const mast = new THREE.CylinderGeometry(0.11, 0.16, 6.8, 5);
  mast.translate(0, 3.05, 0);
  parts.push({ geom: mast, color: 0x664c38 });

  const arm = new THREE.BoxGeometry(1.5, 0.14, 0.14);
  arm.translate(0, 6.1, 0);
  parts.push({ geom: arm, color: 0x544030 });

  for (const ix of [-0.6, 0.6]) {
    const ins = new THREE.CylinderGeometry(0.06, 0.06, 0.16, 5);
    ins.translate(ix, 6.24, 0);
    parts.push({ geom: ins, color: 0xcbd5e1 });
  }
  return mergeColoredGeometries(parts);
}

function createStreetLightGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const mast = new THREE.CylinderGeometry(0.08, 0.13, 5.8, 6);
  mast.translate(0, 2.55, 0);
  parts.push({ geom: mast, color: 0x334155 });

  const arm = new THREE.BoxGeometry(1.15, 0.10, 0.10);
  arm.translate(0.5, 5.35, 0);
  parts.push({ geom: arm, color: 0x475569 });

  const lamp = new THREE.BoxGeometry(0.36, 0.12, 0.24);
  lamp.translate(0.95, 5.28, 0);
  parts.push({ geom: lamp, color: 0xfef08a });
  return mergeColoredGeometries(parts);
}

function createBushBoulderGeometry(isArid: boolean): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const rock = new THREE.IcosahedronGeometry(0.74, 1);
  const rPos = rock.getAttribute('position') as THREE.BufferAttribute;
  const rArr = rPos.array as Float32Array;
  for (let i = 0; i < rArr.length; i += 3) {
    const ux = rArr[i];
    const uy = rArr[i + 1];
    const uz = rArr[i + 2];
    const disp =
      1.0 +
      0.16 * Math.sin(ux * 3.1 + uz * 2.4) +
      0.10 * Math.cos(uy * 3.8 - ux * 2.2);
    rArr[i] = ux * 1.24 * disp;
    rArr[i + 1] = uy < 0 ? uy * 0.42 * disp : uy * 0.68 * disp;
    rArr[i + 2] = uz * 0.98 * disp;
  }
  rock.computeVertexNormals();
  rock.translate(-0.35, 0.14, 0.1);
  parts.push({ geom: rock, color: isArid ? 0x9c7250 : 0x737b84 });

  const bush = new THREE.IcosahedronGeometry(0.62, 1);
  const bPos = bush.getAttribute('position') as THREE.BufferAttribute;
  const bArr = bPos.array as Float32Array;
  for (let i = 0; i < bArr.length; i += 3) {
    const ux = bArr[i];
    const uy = bArr[i + 1];
    const uz = bArr[i + 2];
    const disp = 1.0 + 0.18 * Math.sin(ux * 4.1 - uz * 3.5 + uy * 2.3);
    bArr[i] = ux * 1.12 * disp;
    bArr[i + 1] = uy * 0.78 * disp;
    bArr[i + 2] = uz * 1.08 * disp;
  }
  bush.computeVertexNormals();
  bush.translate(0.38, 0.24, -0.1);
  parts.push({ geom: bush, color: isArid ? 0x808c54 : 0x3b6e38 });
  return mergeColoredGeometries(parts);
}

function appendBarrierAFrameFeet(
  parts: Array<{ geom: THREE.BufferGeometry; color: number; tint?: number }>
): void {
  // Grounded A-frame feet at both ends + subtle ground anchor pin so angled verges never float
  for (const lz of [-1.04, 1.04]) {
    const footFront = new THREE.CylinderGeometry(0.022, 0.024, 0.34, 5);
    footFront.rotateZ(0.88);
    footFront.translate(0.11, 0.10, lz);
    parts.push({ geom: footFront, color: 0x8e97a1, tint: 0.0 });

    const footBack = new THREE.CylinderGeometry(0.022, 0.024, 0.34, 5);
    footBack.rotateZ(-0.88);
    footBack.translate(-0.11, 0.10, lz);
    parts.push({ geom: footBack, color: 0x8e97a1, tint: 0.0 });

    const baseSkid = new THREE.BoxGeometry(0.46, 0.03, 0.045);
    baseSkid.translate(0, 0.015, lz);
    parts.push({ geom: baseSkid, color: 0x2b3038, tint: 0.0 });

    const anchorPin = new THREE.CylinderGeometry(0.024, 0.024, 0.22, 5);
    anchorPin.translate(0, -0.09, lz);
    parts.push({ geom: anchorPin, color: 0x767f89, tint: 0.0 });
  }
}

/**
 * Start & Finish chute barrier: realistic galvanized tubular steel frame with A-frame feet
 * and a recessed matte fabric scrim (`aTintMask = 1.0`) tinted subtly by host country palette.
 */
export function createRaceBarrierGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number; tint?: number }> = [];
  appendBarrierAFrameFeet(parts);

  // Galvanized tubular end uprights & continuous top/bottom rails
  for (const lz of [-1.06, 1.06]) {
    const upright = new THREE.CylinderGeometry(0.028, 0.028, 1.08, 6);
    upright.translate(0, 0.54, lz);
    parts.push({ geom: upright, color: 0x9ea7b1, tint: 0.0 });
  }
  const topRail = new THREE.CylinderGeometry(0.028, 0.028, 2.30, 6);
  topRail.rotateX(Math.PI * 0.5);
  topRail.translate(0, 1.06, 0);
  parts.push({ geom: topRail, color: 0xb2bac4, tint: 0.0 });

  const botRail = new THREE.CylinderGeometry(0.022, 0.022, 2.16, 5);
  botRail.rotateX(Math.PI * 0.5);
  botRail.translate(0, 0.30, 0);
  parts.push({ geom: botRail, color: 0x8f98a2, tint: 0.0 });

  // Matte scrim banner recessed cleanly inside the galvanized steel frame
  const banner = new THREE.BoxGeometry(0.036, 0.60, 2.06);
  banner.translate(0, 0.66, 0);
  parts.push({ geom: banner, color: 0xf4f2ec, tint: 1.0 });

  // Dark stitched upper/lower hem bands framing the country panel without hard neon edges
  for (const hy of [0.38, 0.94]) {
    const hem = new THREE.BoxGeometry(0.042, 0.032, 2.07);
    hem.translate(0, hy, 0);
    parts.push({ geom: hem, color: 0x2f3640, tint: 0.0 });
  }

  return mergeColoredGeometries(parts);
}

/**
 * Sprint & KOM open galvanized metal crowd barrier (`Vauban` style):
 * wide transparent picket gaps reveal grass, dirt gutter, and spectator legs/shoes behind.
 */
export function createOpenBarrierGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  appendBarrierAFrameFeet(parts);

  // Outer tubular steel uprights
  for (const lz of [-1.06, 1.06]) {
    const upright = new THREE.CylinderGeometry(0.026, 0.026, 1.06, 6);
    upright.translate(0, 0.53, lz);
    parts.push({ geom: upright, color: 0xa2abb5 });
  }

  // Top & bottom horizontal rails
  const topRail = new THREE.CylinderGeometry(0.026, 0.026, 2.30, 6);
  topRail.rotateX(Math.PI * 0.5);
  topRail.translate(0, 1.06, 0);
  parts.push({ geom: topRail, color: 0xb5bdc7 });

  const botRail = new THREE.CylinderGeometry(0.022, 0.022, 2.16, 5);
  botRail.rotateX(Math.PI * 0.5);
  botRail.translate(0, 0.28, 0);
  parts.push({ geom: botRail, color: 0x8d96a0 });

  // 9 vertical galvanized steel pickets leaving ~85% see-through openness
  for (let i = 0; i < 9; i++) {
    const pz = -0.84 + i * 0.21;
    const picket = new THREE.CylinderGeometry(0.013, 0.013, 0.78, 4);
    picket.translate(0, 0.67, pz);
    parts.push({ geom: picket, color: 0x929ba5 });
  }

  return mergeColoredGeometries(parts);
}

export type SpectatorPoseKind = 'stand' | 'lean' | 'cheerPhone';

/**
 * Natural low-poly racing spectator oriented facing +Z (toward road center, shoulders along ±X).
 * Uses `aTintMask` (jacket/sleeves only) and `aAnimMask` (animated cheer/head sway)
 * so legs, skin, hair, hats, and phones never receive shirt tinting.
 */
export function createSpectatorGeometry(pose: SpectatorPoseKind = 'stand'): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number; tint?: number; anim?: number }> = [];

  if (pose === 'lean') {
    // Grounded legs along ±X angled gently forward (+Z)
    for (const sideX of [-0.105, 0.105]) {
      const leg = new THREE.CylinderGeometry(0.072, 0.058, 0.88, 5);
      leg.rotateX(0.08);
      leg.translate(sideX, 0.28, 0.02);
      parts.push({ geom: leg, color: 0x202733, tint: 0.0, anim: 0.0 });
    }

    // Forward-leaning jacket torso (wider across X shoulders, tilted toward +Z barrier)
    const torso = new THREE.CylinderGeometry(0.165, 0.145, 0.62, 6);
    torso.scale(1.18, 1.0, 0.84);
    torso.rotateX(0.24);
    torso.translate(0, 0.99, 0.10);
    parts.push({ geom: torso, color: 0xf2f0eb, tint: 1.0, anim: 0.15 });

    // Forearms reaching forward onto / over barrier top rail (+Z, y ~ 1.04m)
    for (const sideX of [-1, 1]) {
      const upperArm = new THREE.CylinderGeometry(0.054, 0.046, 0.34, 5);
      upperArm.rotateX(-1.26);
      upperArm.translate(sideX * 0.20, 1.10, 0.25);
      parts.push({ geom: upperArm, color: 0xf2f0eb, tint: 1.0, anim: 0.15 });

      const hand = new THREE.IcosahedronGeometry(0.042, 0);
      hand.translate(sideX * 0.18, 1.04, 0.40);
      parts.push({ geom: hand, color: 0xdca884, tint: 0.0, anim: 0.1 });
    }

    // Neck + head + cozy knit beanie angled toward the road
    const neck = new THREE.CylinderGeometry(0.055, 0.065, 0.12, 5);
    neck.rotateX(0.18);
    neck.translate(0, 1.32, 0.18);
    parts.push({ geom: neck, color: 0xdba783, tint: 0.0, anim: 0.2 });

    const head = new THREE.IcosahedronGeometry(0.118, 0);
    head.translate(0, 1.44, 0.21);
    parts.push({ geom: head, color: 0xe3b18d, tint: 0.0, anim: 0.22 });

    const beanie = new THREE.CylinderGeometry(0.088, 0.124, 0.11, 6);
    beanie.rotateX(0.14);
    beanie.translate(0, 1.54, 0.20);
    parts.push({ geom: beanie, color: 0x3b434e, tint: 0.0, anim: 0.22 });
  } else if (pose === 'cheerPhone') {
    // Upright casual stance
    for (const sideX of [-0.105, 0.105]) {
      const leg = new THREE.CylinderGeometry(0.072, 0.06, 0.88, 5);
      leg.translate(sideX, 0.28, 0);
      parts.push({ geom: leg, color: 0x263245, tint: 0.0, anim: 0.0 });
    }

    // Tapered jacket torso
    const torso = new THREE.CylinderGeometry(0.175, 0.145, 0.65, 6);
    torso.scale(1.18, 1.0, 0.84);
    torso.translate(0, 1.02, 0);
    parts.push({ geom: torso, color: 0xf2f0eb, tint: 1.0, anim: 0.2 });

    // Left arm raised up filming with a smartphone (-X shoulder, +Z forward)
    const phoneSleeve = new THREE.CylinderGeometry(0.052, 0.044, 0.40, 5);
    phoneSleeve.rotateX(0.82);
    phoneSleeve.translate(-0.22, 1.33, 0.16);
    parts.push({ geom: phoneSleeve, color: 0xf2f0eb, tint: 1.0, anim: 0.35 });

    const phoneHand = new THREE.IcosahedronGeometry(0.040, 0);
    phoneHand.translate(-0.21, 1.47, 0.29);
    parts.push({ geom: phoneHand, color: 0xe6b692, tint: 0.0, anim: 0.35 });

    const phone = new THREE.BoxGeometry(0.065, 0.115, 0.018);
    phone.rotateX(-0.18);
    phone.translate(-0.20, 1.52, 0.31);
    parts.push({ geom: phone, color: 0x161a20, tint: 0.0, anim: 0.35 });

    // Right arm pumping in the air cheering (+X side)
    const cheerSleeve = new THREE.CylinderGeometry(0.052, 0.044, 0.44, 5);
    cheerSleeve.rotateX(0.36);
    cheerSleeve.rotateZ(-0.24);
    cheerSleeve.translate(0.25, 1.40, 0.07);
    parts.push({ geom: cheerSleeve, color: 0xf2f0eb, tint: 1.0, anim: 1.0 });

    const cheerHand = new THREE.IcosahedronGeometry(0.042, 0);
    cheerHand.translate(0.30, 1.61, 0.14);
    parts.push({ geom: cheerHand, color: 0xe6b692, tint: 0.0, anim: 1.0 });

    // Neck + head + dark baseball cap with forward (+Z) visor brim
    const neck = new THREE.CylinderGeometry(0.055, 0.065, 0.12, 5);
    neck.translate(0, 1.36, 0);
    parts.push({ geom: neck, color: 0xdeb08d, tint: 0.0, anim: 0.2 });

    const head = new THREE.IcosahedronGeometry(0.118, 0);
    head.translate(0, 1.48, 0.01);
    parts.push({ geom: head, color: 0xe6b692, tint: 0.0, anim: 0.22 });

    const capCrown = new THREE.CylinderGeometry(0.105, 0.124, 0.085, 6);
    capCrown.translate(0, 1.57, 0.01);
    parts.push({ geom: capCrown, color: 0x2d3a4b, tint: 0.0, anim: 0.22 });

    const capBrim = new THREE.BoxGeometry(0.16, 0.018, 0.12);
    capBrim.rotateX(0.12);
    capBrim.translate(0, 1.54, 0.11);
    parts.push({ geom: capBrim, color: 0x25303f, tint: 0.0, anim: 0.22 });
  } else {
    // Relaxed standing spectator with dark denim, jacket collar, natural arms & bare hair
    for (const sideX of [-0.105, 0.105]) {
      const leg = new THREE.CylinderGeometry(0.072, 0.06, 0.88, 5);
      leg.translate(sideX, 0.28, 0);
      parts.push({ geom: leg, color: 0x232d3d, tint: 0.0, anim: 0.0 });
    }

    const torso = new THREE.CylinderGeometry(0.175, 0.145, 0.65, 6);
    torso.scale(1.18, 1.0, 0.84);
    torso.translate(0, 1.02, 0);
    parts.push({ geom: torso, color: 0xf2f0eb, tint: 1.0, anim: 0.15 });

    // Subtle collar / scarf trim
    const collar = new THREE.CylinderGeometry(0.12, 0.145, 0.08, 6);
    collar.scale(1.14, 1.0, 0.86);
    collar.translate(0, 1.33, 0.01);
    parts.push({ geom: collar, color: 0x414954, tint: 0.0, anim: 0.15 });

    // Left arm resting casually down along jacket (-X)
    const leftArm = new THREE.CylinderGeometry(0.052, 0.044, 0.48, 5);
    leftArm.rotateZ(-0.10);
    leftArm.rotateX(0.08);
    leftArm.translate(-0.22, 1.04, 0.02);
    parts.push({ geom: leftArm, color: 0xf2f0eb, tint: 1.0, anim: 0.15 });

    const leftHand = new THREE.IcosahedronGeometry(0.040, 0);
    leftHand.translate(-0.24, 0.79, 0.04);
    parts.push({ geom: leftHand, color: 0xdeb08c, tint: 0.0, anim: 0.15 });

    // Right arm gently bent / clapping softly forward (+X, +Z)
    const rightArm = new THREE.CylinderGeometry(0.052, 0.044, 0.40, 5);
    rightArm.rotateX(-0.55);
    rightArm.rotateZ(0.16);
    rightArm.translate(0.22, 1.12, 0.10);
    parts.push({ geom: rightArm, color: 0xf2f0eb, tint: 1.0, anim: 0.35 });

    const rightHand = new THREE.IcosahedronGeometry(0.040, 0);
    rightHand.translate(0.19, 0.96, 0.21);
    parts.push({ geom: rightHand, color: 0xdeb08c, tint: 0.0, anim: 0.35 });

    // Neck + head + dark brown natural hair (no bright yellow disc hat!)
    const neck = new THREE.CylinderGeometry(0.055, 0.065, 0.12, 5);
    neck.translate(0, 1.36, 0);
    parts.push({ geom: neck, color: 0xd9a884, tint: 0.0, anim: 0.18 });

    const head = new THREE.IcosahedronGeometry(0.118, 0);
    head.translate(0, 1.48, 0.01);
    parts.push({ geom: head, color: 0xe4b490, tint: 0.0, anim: 0.20 });

    const hair = new THREE.IcosahedronGeometry(0.122, 0);
    hair.scale(1.04, 0.72, 1.02);
    hair.translate(0, 1.545, -0.015);
    parts.push({ geom: hair, color: 0x3b2b22, tint: 0.0, anim: 0.20 });
  }

  return mergeColoredGeometries(parts);
}

// ============================================================================
// Procedural 64x64 Building Facade & Shingle Roof CanvasTextures
// ============================================================================

function createBuildingWallTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f2f0eb';
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal plaster/clapboard bands
  ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
  for (let y = 0; y < size; y += 8) {
    ctx.fillRect(0, y, size, 1);
  }

  // Retro lit & shaded window grid (2 rows x 3 cols)
  const cols = [10, 27, 44];
  const rows = [14, 38];
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++) {
      const wx = cols[c];
      const wy = rows[r];
      ctx.fillStyle = '#3b4252';
      ctx.fillRect(wx - 1, wy - 1, 12, 14);
      const isLit = (r + c) % 3 === 0;
      ctx.fillStyle = isLit ? '#f8e6a0' : '#4f6d8a';
      ctx.fillRect(wx, wy, 10, 12);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(wx + 1, wy + 1, 4, 5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function createBuildingRoofTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#e8e6e1';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 8) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(0, y, size, 2);
    const offset = (y / 8) % 2 === 0 ? 0 : 4;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.10)';
    for (let x = offset; x < size; x += 8) {
      ctx.fillRect(x, y, 1, 8);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function applyTextureFiltering(
  tex: THREE.Texture | null,
  maxAnisotropy: number
): void {
  if (!tex) return;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
}

// ============================================================================
// Segment Bucket Storage Helpers (Used Only During Build Time)
// ============================================================================

interface PlacementBucket {
  matrices: number[];
  colors: number[];
  bldgMetrics?: number[];
  bldgSeeds?: number[];
}

interface SegmentRuntime {
  segIdx: number;
  group: THREE.Group;
  townGroup: THREE.Group;
  forestGroup: THREE.Group;
  farmHeroGroup: THREE.Group;
  townCenterX: number;
  townCenterZ: number;
  townRadius: number;
  hasTown: boolean;
  forestCenterX: number;
  forestCenterZ: number;
  forestRadius: number;
  hasForest: boolean;
  farmHeroCenterX: number;
  farmHeroCenterZ: number;
  farmHeroRadius: number;
  hasFarmHero: boolean;
  trees: number;
  buildings: number;
  props: number;
  spectators: number;
}

/**
 * High-performance 3-band instanced 3D scenery builder & camera-windowed 2km streamer:
 *  - Band A: Biome trees & OpenFreeMap forest polygons
 *  - Band B: Regional houses/chalets & OpenFreeMap building footprints with -3.5m foundation skirts
 *  - Band C: Town streetlights, sponsor barriers, and shader-cheering spectators (chutes built first)
 * Streams at most 1 new 2km segment per frame in [camSeg - 1 .. camSeg + 2] and evicts far segments
 * past MAX_LIVE_SEGMENTS (10) so 150km+ routes have full density at every kilometer with zero GC when idle.
 */
export class SceneryInstancer3D {
  public readonly root: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly lambertMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];

  private readonly spectatorTimeUniform = { value: 0 };
  private readonly cameraPosUniform = { value: new THREE.Vector3() };
  private readonly heroTreeFadeUniforms = createDistanceFadeUniforms(210, 295, 28, 0.55);
  private readonly forestHeroTreeFadeUniforms = createDistanceFadeUniforms(
    TREE_LOD_FULL_M,
    TREE_LOD_END_M,
    0,
    0.35
  );
  private readonly treeLodCrossFadeUniforms = createTreeLodCrossFadeUniforms(
    TREE_LOD_FULL_M,
    TREE_LOD_CROSS_M,
    true
  );
  private readonly facadeV2EnabledUniform = { value: 1 };
  private readonly farHorizonFadeUniforms = createDistanceFadeUniforms(5080, 5180, 45, 0.65);
  private readonly sharedGeoms = new Map<string, THREE.BufferGeometry>();
  private readonly sharedMats = new Map<string, THREE.Material>();

  private readonly liveSegments = new Map<number, SegmentRuntime>();
  private segmentsList: SegmentRuntime[] = [];

  // Course streaming state (populated during buildForCourse)
  private activeSpline: CourseSpline3D | null = null;
  private activeTerrain: Terrain3D | null = null;
  private activeOsmData: OsmSceneryDataset3D | null = null;
  private activeCourse: CourseRoute | null = null;
  private activeBiomeId: SceneryBiomeId = 'french-countryside';
  private activeSpec: BiomeScenerySpec = BIOME_SCENERY_SPECS['french-countryside'];
  private activeRegionalPalette: RegionalCityPalette = REGIONAL_CITY_PALETTES['european-classic'];
  private activeBarrierPalette: readonly number[] = DEFAULT_BARRIER_PALETTE;
  private activeSeed = 0;
  private activeTreelineM = 2250;
  private activeIsWesternMontane = false;
  private activeIsAustralia = false;
  private activeTotalDistM = 0;
  private activeCanonicalEndDistM = 0;
  private activeSeaLevelY: number | null = null;
  private activeClimateProfile: RouteClimateProfile | null = null;
  private maxSegIdx = -1;
  private circuitRejoinSegIdx = -1;
  private barrierChutes: Array<{ startM: number; endM: number; kind: 'start' | 'finish' | 'sprint_kom' }> = [];
  private reservedChuteClearances: Array<{ startM: number; endM: number }> = [];
  private bridgeSpans: Array<{ startM: number; endM: number }> = [];
  private osmBuildingsBySeg = new Map<number, OsmBuildingFootprint3D[]>();
  private osmBuildingIndex: OsmBuildingSpatialIndex | null = null;

  // Dedicated toggleable final-lap finish chute for closed loops and approach-into-circuit finishes
  private finishChuteGroup: THREE.Group | null = null;
  private finishChuteCenterX = 0;
  private finishChuteCenterZ = 0;
  private finishChuteRadius = 0;
  private finishChuteRevealDistM = 0;
  private finishChuteProps = 0;
  private finishChuteSpectators = 0;
  private readonly wantedSegScratch: number[] = [];

  // Scratch objects reused across segment builds (zero per-frame allocs during update)
  private readonly tmpFrame = createRoadFrame3D();
  private readonly tmpRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly tmpSatSample: SatelliteCoverSample = createSatelliteCoverSample();
  private readonly tmpWaterSatSample: SatelliteCoverSample = createSatelliteCoverSample();
  private readonly tmpClimate: RouteClimateInterpolated = {
    aridityIndex: 37,
    meanTempC: 11,
    precipMm: 780,
    band: 'humid',
  };
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  private readonly whiteColor = new THREE.Color(0xffffff);
  private readonly buildMat = new THREE.Matrix4();
  private readonly buildColor = new THREE.Color();
  private readonly tmpSphere = new THREE.Sphere();
  private readonly tmpSwitchback = createSwitchbackSideSample3D();

  private readonly hazeUniforms: AtmosphericHazeUniforms3D | null;
  private graphicsPreset: GraphicsPresetTier = 'high';
  private enhancedSceneryV1 = true;
  private enhancedSceneryV2 = true;
  private maxAnisotropy = 4;
  private disposed = false;

  constructor(hazeUniforms: AtmosphericHazeUniforms3D | null = null) {
    this.hazeUniforms = hazeUniforms;
    this.root = new THREE.Group();
    this.root.name = 'scenery-3d-root';
    this.initSharedAssets();
  }

  private computeScaledInstanceCount(fullCount: number, slotKey?: string): number {
    if (fullCount <= 0) return 0;
    if (this.graphicsPreset === 'high' || this.graphicsPreset === 'ultra') return fullCount;
    const density = getGraphicsPresetConfig(this.graphicsPreset).sceneryDensityScale;
    if (this.graphicsPreset === 'low' && slotKey) {
      // On Low, keep sparse landmark trees & buildings (~22%) and suppress dense roadside clutter props
      if (
        slotKey === 'prop:cafetable' ||
        slotKey.startsWith('prop:spectator') ||
        slotKey === 'prop:bannerboard' ||
        slotKey === 'prop:streetlight'
      ) {
        return Math.min(fullCount, Math.floor(fullCount * 0.12));
      }
    }
    return Math.min(fullCount, Math.max(1, Math.round(fullCount * density)));
  }

  private applyDensityScalingToGroup(group: THREE.Group): void {
    const children = group.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child instanceof THREE.InstancedMesh) {
        const fullCount =
          typeof child.userData.fullCount === 'number' ? child.userData.fullCount : child.count;
        const slotKey =
          typeof child.userData.slotKey === 'string' ? child.userData.slotKey : undefined;
        child.count = this.computeScaledInstanceCount(fullCount, slotKey);
      }
    }
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    this.graphicsPreset = tier;
    const cfg = getGraphicsPresetConfig(tier);
    this.heroTreeFadeUniforms.uFadeStart.value = cfg.treeFadeStartM;
    this.heroTreeFadeUniforms.uFadeEnd.value = cfg.treeFadeEndM;
    this.heroTreeFadeUniforms.uJitterM.value = cfg.treeFadeJitterM;
    const showFarmHero = tier !== 'low';
    for (let i = 0; i < this.segmentsList.length; i++) {
      const seg = this.segmentsList[i];
      this.applyDensityScalingToGroup(seg.townGroup);
      this.applyDensityScalingToGroup(seg.forestGroup);
      seg.farmHeroGroup.visible = showFarmHero && seg.hasFarmHero;
      seg.group.visible =
        seg.townGroup.visible || seg.forestGroup.visible || seg.farmHeroGroup.visible;
    }
  }

  public getGraphicsPreset(): GraphicsPresetTier {
    return this.graphicsPreset;
  }

  public getEnhancedSceneryV1(): boolean {
    return this.enhancedSceneryV1;
  }

  private disposeTrackedGeometry(oldGeom: THREE.BufferGeometry | undefined): void {
    if (!oldGeom) return;
    const idx = this.geometries.indexOf(oldGeom);
    if (idx !== -1) {
      this.geometries.splice(idx, 1);
    }
    oldGeom.dispose();
  }

  private rebuildBroadleafTreeGeometries(): void {
    const normalOpts = { blendCrownNormals: this.enhancedSceneryV1 };
    for (const v of [
      'deciduous',
      'aspen',
      'cypress',
      'umbrella',
      'aridTree',
      'eucalyptus',
    ] as const) {
      const foliageKey = `tree:${v}:foliage`;
      const trunkKey = `tree:${v}:trunk`;
      const prevFoliage = this.sharedGeoms.get(foliageKey);
      const prevTrunk = this.sharedGeoms.get(trunkKey);
      const { trunkGeo, foliageGeo } = buildPairedTreeGeometry(v, normalOpts);
      if (prevTrunk) {
        trunkGeo.dispose();
      } else {
        this.geometries.push(trunkGeo);
        this.sharedGeoms.set(trunkKey, trunkGeo);
      }
      this.disposeTrackedGeometry(prevFoliage);
      this.geometries.push(foliageGeo);
      this.sharedGeoms.set(foliageKey, foliageGeo);
    }
  }

  private rebuildLiveSegmentsInPlace(): void {
    if (!this.activeSpline || !this.activeTerrain || !this.activeOsmData || !this.activeCourse) {
      return;
    }
    const prevSegs = this.getLiveSegmentIndices();
    for (let i = 0; i < this.segmentsList.length; i++) {
      const seg = this.segmentsList[i];
      this.disposeSegmentMeshes(seg);
      this.root.remove(seg.group);
    }
    this.liveSegments.clear();
    this.segmentsList = [];
    for (let i = 0; i < prevSegs.length; i++) {
      this.buildSegment(prevSegs[i]);
    }
  }

  public setEnhancedSceneryV1(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.enhancedSceneryV1 === next) return;
    this.enhancedSceneryV1 = next;
    this.rebuildBroadleafTreeGeometries();
    this.rebuildLiveSegmentsInPlace();
  }

  public getEnhancedSceneryV2(): boolean {
    return this.enhancedSceneryV2;
  }

  private rebuildBuildingWallGeometries(): void {
    const groundedBase = this.enhancedSceneryV2;
    for (const kind of ['gable', 'block'] as const) {
      const wallKey = `building:${kind}:wall`;
      const roofKey = `building:${kind}:roof`;
      const prevWall = this.sharedGeoms.get(wallKey);
      const wg = createBuildingWallsGeometry(kind === 'gable', groundedBase);
      this.disposeTrackedGeometry(prevWall);
      this.geometries.push(wg);
      this.sharedGeoms.set(wallKey, wg);
      if (!this.sharedGeoms.has(roofKey)) {
        const rg = createBuildingRoofGeometry(kind === 'gable');
        this.geometries.push(rg);
        this.sharedGeoms.set(roofKey, rg);
      }
    }

    for (const urbanKind of ['haussmann', 'townhouse', 'commercial', 'tower', 'towerBroad'] as const) {
      const wallKey = `building:${urbanKind}:wall`;
      const roofKey = `building:${urbanKind}:roof`;
      const prevWall = this.sharedGeoms.get(wallKey);
      const { wall, roof } = buildUrbanArchetypeGeometries(urbanKind, { groundedBase });
      this.disposeTrackedGeometry(prevWall);
      this.geometries.push(wall);
      this.sharedGeoms.set(wallKey, wall);
      if (this.sharedGeoms.has(roofKey)) {
        roof.dispose();
      } else {
        this.geometries.push(roof);
        this.sharedGeoms.set(roofKey, roof);
      }
    }
  }

  public setEnhancedSceneryV2(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.enhancedSceneryV2 === next) return;
    this.enhancedSceneryV2 = next;
    this.facadeV2EnabledUniform.value = next ? 1 : 0;
    this.treeLodCrossFadeUniforms.uTreeLodV2Enabled.value = next ? 1 : 0;
    this.rebuildBuildingWallGeometries();
    this.rebuildLiveSegmentsInPlace();
  }

  private initSharedAssets(): void {
    const makeLambert = (
      key: string,
      params: THREE.MeshLambertMaterialParameters,
      onBeforeCompile?: THREE.MeshLambertMaterial['onBeforeCompile']
    ): THREE.MeshLambertMaterial => {
      const mat = new THREE.MeshLambertMaterial(params);
      if (onBeforeCompile) {
        mat.onBeforeCompile = onBeforeCompile;
        mat.customProgramCacheKey = () => `scenery-${key}`;
      }
      this.materials.push(mat);
      this.lambertMaterials.push(mat);
      this.sharedMats.set(key, mat);
      return mat;
    };

    // 1. Paired organic tree archetypes (trunk + alpha-cutout botanical leaf-cluster foliage) + GPU wind sway & complementary 40m Bayer cross-fade
    const applyHaze = <T extends THREE.Material>(mat: T, key: string): T =>
      this.hazeUniforms ? applySceneryAtmosphericHaze(mat, this.hazeUniforms, key) : mat;

    const treeTrunkMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: true,
      fog: true,
    });
    applyDistanceFade(treeTrunkMat, {
      mode: 'dither',
      uniforms: this.forestHeroTreeFadeUniforms,
      linear: true,
      collapseWhenZero: true,
      softenIntoFog: false,
      cacheKey: 'scenery-tree-trunk',
    });
    applyHaze(treeTrunkMat, 'scenery-tree-trunk');
    this.materials.push(treeTrunkMat);
    this.sharedMats.set('treeTrunk', treeTrunkMat);

    const foliageFamilies: readonly FoliageTextureFamily[] = [
      'broadleaf',
      'conifer',
      'mediterranean',
      'eucalyptus',
    ];
    for (let fi = 0; fi < foliageFamilies.length; fi++) {
      const fam = foliageFamilies[fi];
      const atlasTex = createFoliageAtlasTexture(fam, this.maxAnisotropy);
      this.textures.push(atlasTex);
      const famMat = new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: atlasTex,
        transparent: false,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
        vertexColors: true,
        flatShading: false,
        fog: true,
      });
      attachFoliageWindShader(famMat, this.spectatorTimeUniform, `scenery-tree-foliage-${fam}`);
      applyDistanceFade(famMat, {
        mode: 'dither',
        uniforms: this.forestHeroTreeFadeUniforms,
        linear: true,
        collapseWhenZero: true,
        softenIntoFog: false,
        cacheKey: `scenery-tree-foliage-${fam}`,
      });
      applyHaze(famMat, `scenery-tree-foliage-${fam}`);
      this.materials.push(famMat);
      this.lambertMaterials.push(famMat);
      this.sharedMats.set(`treeFoliage:${fam}`, famMat);

      // Shared 18-tri distant LOD silhouette material reusing the exact same foliage atlas (0 extra VRAM)
      const lodMat = new THREE.MeshLambertMaterial({
        color: 0xffffff,
        map: atlasTex,
        transparent: false,
        alphaTest: 0.44,
        side: THREE.DoubleSide,
        vertexColors: true,
        flatShading: false,
        fog: true,
      });
      attachFoliageWindShader(lodMat, this.spectatorTimeUniform, `scenery-tree-lod-${fam}`, {
        trunkUvBypass: true,
        swayStartY: 2.2,
      });
      applyTreeLodSilhouetteCrossFade(
        lodMat,
        this.treeLodCrossFadeUniforms,
        `scenery-tree-lod-cf-${fam}`
      );
      applyDistanceFade(lodMat, {
        mode: 'dither',
        uniforms: this.farHorizonFadeUniforms,
        cacheKey: `scenery-tree-lod-${fam}`,
      });
      applyHaze(lodMat, `scenery-tree-lod-${fam}`);
      this.materials.push(lodMat);
      this.lambertMaterials.push(lodMat);
      this.sharedMats.set(`treeLodMat:${fam}`, lodMat);
    }
    this.sharedMats.set('treeFoliage', this.sharedMats.get('treeFoliage:broadleaf')!);

    // Opaque single-draw-call stylized conifer material (wrap-lit, 50m sway cutoff, complementary 40m LOD cross-fade, zero alpha overdraw)
    const coniferOpaqueMat = createOpaqueConiferMaterial(
      this.spectatorTimeUniform,
      this.heroTreeFadeUniforms,
      'scenery-conifer-opaque',
      this.treeLodCrossFadeUniforms
    );
    applyHaze(coniferOpaqueMat, 'scenery-conifer-opaque');
    this.materials.push(coniferOpaqueMat);
    this.lambertMaterials.push(coniferOpaqueMat);
    this.sharedMats.set('treeConiferOpaque', coniferOpaqueMat);

    // 3 distinct stacked scalloped 3D conifer variants batched as 1 opaque mesh each (trunk + foliage combined)
    const pineSpruceGeo = buildStylizedConiferVariantGeometry(0, 401, false);
    const pineClassicGeo = buildStylizedConiferVariantGeometry(1, 404, false);
    const pineFirGeo = buildStylizedConiferVariantGeometry(2, 409, false);
    const snowSpruceGeo = buildStylizedConiferVariantGeometry(0, 461, true);
    const snowClassicGeo = buildStylizedConiferVariantGeometry(1, 464, true);
    const snowFirGeo = buildStylizedConiferVariantGeometry(2, 469, true);
    this.geometries.push(
      pineSpruceGeo,
      pineClassicGeo,
      pineFirGeo,
      snowSpruceGeo,
      snowClassicGeo,
      snowFirGeo
    );
    this.sharedGeoms.set('tree:pine-spruce:foliage', pineSpruceGeo);
    this.sharedGeoms.set('tree:pine:foliage', pineClassicGeo);
    this.sharedGeoms.set('tree:pine-fir:foliage', pineFirGeo);
    this.sharedGeoms.set('tree:snowPine-spruce:foliage', snowSpruceGeo);
    this.sharedGeoms.set('tree:snowPine:foliage', snowClassicGeo);
    this.sharedGeoms.set('tree:snowPine-fir:foliage', snowFirGeo);

    // Opaque low-poly mid-slope clutter (alpine juniper/heather scrub mounds + faceted slate boulders)
    // with zero-CPU vertex-shader shrink-cull across 160-220m
    const midSlopeScrubMat = createMidSlopeScrubMaterial('scenery-midslope-scrub-v1');
    const midSlopeBoulderMat = createMidSlopeBoulderMaterial('scenery-midslope-boulder-v1');
    applyHaze(midSlopeScrubMat, 'scenery-midslope-scrub');
    applyHaze(midSlopeBoulderMat, 'scenery-midslope-boulder');
    this.materials.push(midSlopeScrubMat, midSlopeBoulderMat);
    this.lambertMaterials.push(midSlopeScrubMat, midSlopeBoulderMat);
    this.sharedMats.set('midSlope:scrub', midSlopeScrubMat);
    this.sharedMats.set('midSlope:boulder', midSlopeBoulderMat);

    const scrubGeo0 = buildAlpineScrubMoundGeometry(0);
    const scrubGeo1 = buildAlpineScrubMoundGeometry(1);
    const boulderGeo0 = buildMidSlopeSlateBoulderGeometry(0);
    const boulderGeo1 = buildMidSlopeSlateBoulderGeometry(1);
    this.geometries.push(scrubGeo0, scrubGeo1, boulderGeo0, boulderGeo1);
    this.sharedGeoms.set('midSlope:scrub0', scrubGeo0);
    this.sharedGeoms.set('midSlope:scrub1', scrubGeo1);
    this.sharedGeoms.set('midSlope:boulder0', boulderGeo0);
    this.sharedGeoms.set('midSlope:boulder1', boulderGeo1);

    this.rebuildBroadleafTreeGeometries();

    for (const lodStyle of ['conifer', 'eucalyptus', 'broadleaf'] as const) {
      const lodGeo = buildMidgroundTreeSilhouetteGeo(707, lodStyle);
      this.geometries.push(lodGeo);
      this.sharedGeoms.set(`treeLod:${lodStyle}`, lodGeo);
    }

    // 2. Building wall & roof textures/materials (both gable & block archetypes + regional urban archetypes)
    const wallTex = createBuildingWallTexture();
    const roofTex = createBuildingRoofTexture();
    if (wallTex) this.textures.push(wallTex);
    if (roofTex) this.textures.push(roofTex);

    const buildingWallMat = makeLambert('buildingWall', {
      color: 0xffffff,
      map: wallTex,
      vertexColors: true,
      fog: true,
    });
    applyMetricFacadeShader(buildingWallMat, {
      archKind: 'gable',
      enabledUniform: this.facadeV2EnabledUniform,
      cacheKey: 'rural-wall',
    });
    applyDistanceFade(buildingWallMat, {
      mode: 'dither',
      uniforms: this.farHorizonFadeUniforms,
      cacheKey: 'scenery-building-wall',
    });
    applyHaze(buildingWallMat, 'scenery-building-wall');
    const buildingRoofMat = makeLambert('buildingRoof', {
      color: 0xffffff,
      map: roofTex,
      fog: true,
    });
    applyDistanceFade(buildingRoofMat, {
      mode: 'dither',
      uniforms: this.farHorizonFadeUniforms,
      cacheKey: 'scenery-building-roof',
    });
    applyHaze(buildingRoofMat, 'scenery-building-roof');

    // 2B. Regional urban architectural archetypes (Haussmann, townhouse, commercial mid-rise, clean flat-top skyline towers)
    for (const urbanKind of ['haussmann', 'townhouse', 'commercial', 'tower', 'towerBroad'] as const) {
      const facadeTex = createUrbanFacadeTexture(urbanKind, this.maxAnisotropy);
      if (facadeTex) this.textures.push(facadeTex);
      const urbanWallMat = makeLambert(`buildingWall:${urbanKind}`, {
        color: 0xffffff,
        map: facadeTex,
        vertexColors: false,
        fog: true,
      });
      applyMetricFacadeShader(urbanWallMat, {
        archKind: urbanKind,
        enabledUniform: this.facadeV2EnabledUniform,
        cacheKey: urbanKind,
      });
      applyDistanceFade(urbanWallMat, {
        mode: 'dither',
        uniforms: this.farHorizonFadeUniforms,
        cacheKey: `scenery-building-${urbanKind}`,
      });
      applyHaze(urbanWallMat, `scenery-building-${urbanKind}`);
    }

    this.rebuildBuildingWallGeometries();

    // 3. Roadside furniture & farmland hero props (streetlights, race barriers, farm silos, tractors)
    const propMat = makeLambert('prop', { color: 0xffffff, vertexColors: true, fog: true });
    applyDistanceFade(propMat, {
      mode: 'dither',
      uniforms: this.heroTreeFadeUniforms,
      cacheKey: 'scenery-prop',
    });
    const lightG = createStreetLightGeometry();
    const barrierG = createRaceBarrierGeometry();
    const openBarrierG = createOpenBarrierGeometry();
    const farmSiloG = createFarmSiloGeometry();
    const tractorG = createFarmTractorGeometry();
    this.geometries.push(lightG, barrierG, openBarrierG, farmSiloG, tractorG);
    this.sharedGeoms.set('prop:streetLight', lightG);
    this.sharedGeoms.set('prop:barrier', barrierG);
    this.sharedGeoms.set('prop:barrierOpen', openBarrierG);
    this.sharedGeoms.set('prop:farmSilo', farmSiloG);
    this.sharedGeoms.set('prop:tractor', tractorG);

    const tractorMat = makeLambert(
      'tractor',
      { color: 0xffffff, vertexColors: true, fog: true },
      (shader) => {
        shader.vertexShader = `attribute float aTintMask;\n${shader.vertexShader}`.replace(
          '#include <color_vertex>',
          `#include <color_vertex>
          #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
            vColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, aTintMask);
          #endif`
        );
      }
    );
    applyDistanceFade(tractorMat, {
      mode: 'dither',
      uniforms: this.heroTreeFadeUniforms,
      cacheKey: 'scenery-tractor',
    });

    // Barrier shader preserves galvanized frame & dark hem while tinting only the recessed scrim panel (`aTintMask`)
    const barrierMat = makeLambert(
      'barrier',
      { color: 0xffffff, vertexColors: true, fog: true },
      (shader) => {
        shader.vertexShader = `attribute float aTintMask;\n${shader.vertexShader}`.replace(
          '#include <color_vertex>',
          `#include <color_vertex>
          #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
            vColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, aTintMask);
          #endif`
        );
      }
    );
    applyDistanceFade(barrierMat, {
      mode: 'dither',
      uniforms: this.heroTreeFadeUniforms,
      cacheKey: 'scenery-barrier',
    });

    // 4. Multi-pose spectators with zero-CPU GPU cheer sway (`aAnimMask`) & jacket-only wardrobe tinting (`aTintMask`)
    const specStandG = createSpectatorGeometry('stand');
    const specLeanG = createSpectatorGeometry('lean');
    const specPhoneG = createSpectatorGeometry('cheerPhone');
    this.geometries.push(specStandG, specLeanG, specPhoneG);
    this.sharedGeoms.set('prop:spectator', specStandG);
    this.sharedGeoms.set('prop:spectatorLean', specLeanG);
    this.sharedGeoms.set('prop:spectatorPhone', specPhoneG);

    const timeUniform = this.spectatorTimeUniform;
    const spectatorMat = makeLambert(
      'spectator',
      { color: 0xffffff, vertexColors: true, fog: true },
      (shader) => {
        shader.uniforms.uSpectatorTime = timeUniform;
        shader.vertexShader = `uniform float uSpectatorTime;\nattribute float aTintMask;\nattribute float aAnimMask;\n${shader.vertexShader}`
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            #ifdef USE_INSTANCING
              float specPhase = instanceMatrix[3][0] * 0.43 + instanceMatrix[3][2] * 0.67;
              float wave = sin(uSpectatorTime * 5.2 + specPhase);
              float bob = sin(uSpectatorTime * 2.7 + specPhase * 1.3);
              transformed.y += (max(0.0, wave) * 0.11 + max(0.0, bob) * 0.035) * aAnimMask;
            #endif`
          )
          .replace(
            '#include <color_vertex>',
            `#include <color_vertex>
            #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
              vColor.rgb = mix(color.rgb, color.rgb * instanceColor.rgb, aTintMask);
            #endif`
          );
      }
    );
    applyDistanceFade(spectatorMat, {
      mode: 'dither',
      uniforms: this.heroTreeFadeUniforms,
      cacheKey: 'scenery-spectator',
    });

    void createRuralFenceGeometry;
    void createUtilityPoleGeometry;
    void createBushBoulderGeometry;
  }

  public buildForCourse(
    spline: CourseSpline3D,
    terrain: Terrain3D,
    osmData: OsmSceneryDataset3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    maxAnisotropy = 4,
    climateProfile?: RouteClimateProfile
  ): SceneryBuildStats3D {
    if (this.disposed) {
      return {
        source: osmData.source,
        tilesLoaded: osmData.tilesLoaded,
        trees: 0,
        buildings: 0,
        roadsideProps: 0,
        spectators: 0,
      };
    }

    this.clearSegments();
    this.maxAnisotropy = Math.max(1, maxAnisotropy);
    this.applyTextureAnisotropy();

    let biomeId = resolveBiomeId(course, biome ?? course.theme, spline.baseElevationM);
    const isWesternNA = isWesternNorthAmerica(spline.meanLat, spline.originLon);
    if (isWesternNA && (biomeId === 'arid' || biomeId === 'desert') && spline.baseElevationM >= 2050) {
      biomeId = 'alpine';
    }
    const spec = BIOME_SCENERY_SPECS[biomeId] ?? BIOME_SCENERY_SPECS['french-countryside'];
    const totalDistM = spline.totalDistanceM;

    this.activeSpline = spline;
    this.activeTerrain = terrain;
    this.activeOsmData = osmData;
    this.activeCourse = course;
    this.activeBiomeId = biomeId;
    this.activeSpec = spec;
    this.activeRegionalPalette =
      REGIONAL_CITY_PALETTES[inferRegionalCityStyle(spline.meanLat, spline.originLon, biomeId)];
    this.activeBarrierPalette = resolveCourseBarrierPalette(
      course,
      spline.meanLat,
      spline.originLon,
      biomeId
    );
    this.activeSeed = hashString(course.id || course.name || biomeId);
    this.activeTreelineM = computeGeographicTreelineM(spline.meanLat, spline.originLon);
    this.activeIsWesternMontane = isWesternNA && !spec.isArid && spline.baseElevationM >= 1450;
    this.activeIsAustralia = isAustraliaRegion(
      spline.meanLat,
      spline.originLon,
      `${course.id} ${course.name} ${course.description ?? ''}`
    );
    this.activeTotalDistM = totalDistM;
    this.activeSeaLevelY = terrain.getSeaLevelSceneY();
    this.activeClimateProfile =
      climateProfile ?? getImmediateRouteClimateProfile(course, biome ?? course.theme);

    const isCircuit = spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0;
    const canonicalEndDistM = isCircuit
      ? Math.min(totalDistM, spline.circuitRejoinDistM + spline.circuitLoopLengthM)
      : totalDistM + 60;
    this.activeCanonicalEndDistM = canonicalEndDistM;
    this.maxSegIdx = isCircuit
      ? Math.max(0, Math.floor(Math.max(0, canonicalEndDistM - 1e-3) / SEGMENT_LENGTH_M))
      : Math.max(0, Math.floor((totalDistM + 60) / SEGMENT_LENGTH_M));
    this.circuitRejoinSegIdx = isCircuit
      ? clamp(Math.floor(spline.circuitRejoinDistM / SEGMENT_LENGTH_M), 0, this.maxSegIdx)
      : -1;

    this.bridgeSpans = collectBridgeAndWaterCausewaySpans(spline, osmData, terrain, course);

    // Precompute Start, Sprint/KOM, and Finish barrier chutes.
    // On circuits, the finish chute lives in a dedicated toggleable group revealed only on the final lap,
    // and closed loops omit static start barriers so early laps pass cleanly through the shared Start/Finish arch.
    const banners = resolveRouteBanners(course);
    const chutes: Array<{ startM: number; endM: number; kind: 'start' | 'finish' | 'sprint_kom' }> = [];
    const clearances: Array<{ startM: number; endM: number }> = [];

    if (!spline.hasWrappedLeadIn) {
      const startChute = { startM: -40, endM: 140, kind: 'start' as const };
      chutes.push(startChute);
      clearances.push(startChute);
    }

    if (!isCircuit) {
      const finishChute = {
        startM: Math.max(0, totalDistM - 1200),
        endM: totalDistM + 60,
        kind: 'finish' as const,
      };
      chutes.push(finishChute);
      clearances.push(finishChute);
    } else {
      const finishChuteLenM = Math.min(1200, Math.max(250, spline.circuitLoopLengthM * 0.45));
      const finishStartM = Math.max(spline.circuitRejoinDistM, totalDistM - finishChuteLenM);
      const finishEndM = totalDistM + 60;

      // Reserve canonical street furniture clearance along the final-lap finish chute & post-finish runout
      clearances.push({
        startM: Math.max(spline.circuitRejoinDistM, canonicalEndDistM - finishChuteLenM),
        endM: canonicalEndDistM,
      });
      clearances.push({
        startM: spline.circuitRejoinDistM,
        endM: Math.min(canonicalEndDistM, spline.circuitRejoinDistM + 60),
      });

      this.finishChuteRevealDistM =
        spline.finalLapStartDistM > 0
          ? Math.max(120, spline.finalLapStartDistM)
          : spline.hasWrappedLeadIn
            ? Math.max(120, Math.min(totalDistM * 0.35, totalDistM - finishChuteLenM - 250))
            : Math.max(120, spline.circuitRejoinDistM);
      this.buildCircuitFinishChute(finishStartM, finishEndM);
    }

    for (let i = 0; i < banners.length; i++) {
      const rawBm = banners[i].distanceKm * 1000;
      const bm = isCircuit ? spline.mapToCanonicalCircuitDistance(rawBm) : rawBm;
      // Deduplicate co-located multi-lap Sprint/KOM chutes (allowing for 0.1km rounding drift across laps)
      let dup = false;
      for (let j = 0; j < chutes.length; j++) {
        if (Math.abs((chutes[j].startM + 65) - bm) < (isCircuit ? 65 : 25)) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        const bc = { startM: bm - 65, endM: bm + 35, kind: 'sprint_kom' as const };
        chutes.push(bc);
        clearances.push(bc);
      }
    }
    this.barrierChutes = chutes;
    this.reservedChuteClearances = clearances;

    // Pre-bucket OSM buildings once by canonical 2km segment index so segment builds are O(local buildings)
    this.osmBuildingsBySeg.clear();
    this.osmBuildingIndex = createBuildingSpatialIndex(osmData.buildings);
    for (let i = 0; i < osmData.buildings.length; i++) {
      const b = osmData.buildings[i];
      const hit = spline.queryNearestRoad(b.x, b.z, this.tmpRoadHit);
      const rawDistM = hit
        ? hit.distAlongCourseM
        : clamp(((b.x + 1000) / 1000) * 1000, 0, totalDistM);
      const distM = isCircuit ? spline.mapToCanonicalCircuitDistance(rawDistM) : rawDistM;
      const sIdx = clamp(Math.floor(distM / SEGMENT_LENGTH_M), 0, this.maxSegIdx);
      let list = this.osmBuildingsBySeg.get(sIdx);
      if (!list) {
        list = [];
        this.osmBuildingsBySeg.set(sIdx, list);
      }
      list.push(b);
    }

    // Build initial segments [0 .. STREAM_AHEAD_SEGMENTS] synchronously for frame 1
    // On closed loops, also build the closing segment immediately behind KM 0 so rear-view & seam framing have zero pop-in.
    let initTrees = 0;
    let initBuildings = 0;
    let initProps = 0;
    let initSpectators = 0;
    const initMax = Math.min(this.maxSegIdx, STREAM_AHEAD_SEGMENTS);
    for (let s = 0; s <= initMax; s++) {
      const seg = this.buildSegment(s);
      if (seg) {
        initTrees += seg.trees;
        initBuildings += seg.buildings;
        initProps += seg.props;
        initSpectators += seg.spectators;
      }
    }
    if (spline.hasWrappedLeadIn && this.maxSegIdx > initMax) {
      const tailSeg = this.buildSegment(this.maxSegIdx);
      if (tailSeg) {
        initTrees += tailSeg.trees;
        initBuildings += tailSeg.buildings;
        initProps += tailSeg.props;
        initSpectators += tailSeg.spectators;
      }
    }

    return {
      source: osmData.source,
      tilesLoaded: osmData.tilesLoaded,
      trees: initTrees,
      buildings: initBuildings,
      roadsideProps: initProps + this.finishChuteProps,
      spectators: initSpectators + this.finishChuteSpectators,
    };
  }

  public hasCircuitFinishChute(): boolean {
    return this.finishChuteGroup !== null;
  }

  public isFinishChuteVisible(): boolean {
    return this.finishChuteGroup !== null && this.finishChuteGroup.visible;
  }

  public setMaxAnisotropy(maxAnisotropy: number): void {
    if (typeof maxAnisotropy === 'number' && Number.isFinite(maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, maxAnisotropy);
    }
    this.applyTextureAnisotropy();
  }

  public getLiveSegmentIndices(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.segmentsList.length; i++) {
      out.push(this.segmentsList[i].segIdx);
    }
    out.sort((a, b) => a - b);
    return out;
  }

  public getTotalLiveCounts(): {
    trees: number;
    buildings: number;
    roadsideProps: number;
    spectators: number;
  } {
    let trees = 0;
    let buildings = 0;
    let roadsideProps = 0;
    let spectators = 0;
    for (let i = 0; i < this.segmentsList.length; i++) {
      const s = this.segmentsList[i];
      trees += s.trees;
      buildings += s.buildings;
      roadsideProps += s.props;
      spectators += s.spectators;
    }
    return { trees, buildings, roadsideProps, spectators };
  }

  /**
   * Zero-GC per-category distance-visibility culling (buildings/town ~2.6km, trees ~3.2km,
   * clamped dynamically to live fog range), GPU spectator cheer clock, and camera-windowed 2km streaming.
   * Builds at most 1 missing segment per frame in [camSeg - 1 .. camSeg + 2] and evicts far segments
   * beyond MAX_LIVE_SEGMENTS (10).
   */
  public update(
    cameraPos: THREE.Vector3,
    raceTime: number,
    _dt: number,
    cameraDistM?: number,
    maxFogDistM?: number,
    activeRiderDistM?: number,
    camFwdX?: number,
    camFwdZ?: number,
    sceneryDrawDistanceM?: number,
    cameraFrustum?: THREE.Frustum,
    isRearView = false
  ): void {
    if (this.disposed) return;
    this.spectatorTimeUniform.value = Number.isFinite(raceTime) ? raceTime : 0;
    this.cameraPosUniform.value.copy(cameraPos);

    const qualityCfg = getGraphicsPresetConfig(this.graphicsPreset);
    const drawScale = qualityCfg.drawDistanceScale;
    const minHeroCullM = getChunkCullDistance(qualityCfg.treeFadeEndM, qualityCfg.treeFadeJitterM);
    const treeHeroLodDistM = Math.max(qualityCfg.treeHeroLodDistM, minHeroCullM);
    const farOverlapStartM = Math.max(0, qualityCfg.treeFadeStartM - qualityCfg.treeFadeJitterM);
    const behindAllowanceM = isRearView ? CULL_BEHIND_ALLOWANCE_REAR_M : CULL_BEHIND_ALLOWANCE_M;
    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    const hasFogCap = typeof maxFogDistM === 'number' && Number.isFinite(maxFogDistM);
    const hasExplicitDrawDist =
      typeof sceneryDrawDistanceM === 'number' &&
      Number.isFinite(sceneryDrawDistanceM) &&
      sceneryDrawDistanceM > 0;
    const scaledTownBase = hasExplicitDrawDist
      ? sceneryDrawDistanceM!
      : BUILDING_CULL_RADIUS_M * drawScale;
    const scaledForestBase = hasExplicitDrawDist
      ? sceneryDrawDistanceM!
      : FOREST_CULL_RADIUS_M * drawScale;
    const effTownDist = hasFogCap
      ? Math.min(scaledTownBase, Math.max(600, maxFogDistM!))
      : scaledTownBase;
    const effForestDist = hasFogCap
      ? Math.min(scaledForestBase, Math.max(700, maxFogDistM!))
      : scaledForestBase;

    // Live roadside prop Bayer dither band + jitter from active graphics preset
    this.heroTreeFadeUniforms.uFadeStart.value = qualityCfg.treeFadeStartM;
    this.heroTreeFadeUniforms.uFadeEnd.value = qualityCfg.treeFadeEndM;
    this.heroTreeFadeUniforms.uJitterM.value = qualityCfg.treeFadeJitterM;

    // Complementary 40m forest Hero <-> 18-tri silhouette cross-fade band centered on treeHeroLodDistM
    const lodFullM = Math.max(40, treeHeroLodDistM - TREE_LOD_CROSS_M * 0.5);
    const lodEndM = lodFullM + TREE_LOD_CROSS_M;
    this.treeLodCrossFadeUniforms.uTreeLodV2Enabled.value = this.enhancedSceneryV2 ? 1 : 0;
    this.treeLodCrossFadeUniforms.uTreeLodFullM.value = lodFullM;
    this.treeLodCrossFadeUniforms.uTreeLodCrossM.value = TREE_LOD_CROSS_M;
    if (this.enhancedSceneryV2) {
      this.forestHeroTreeFadeUniforms.uFadeStart.value = lodFullM;
      this.forestHeroTreeFadeUniforms.uFadeEnd.value = lodEndM;
      this.forestHeroTreeFadeUniforms.uJitterM.value = 0;
    } else {
      this.forestHeroTreeFadeUniforms.uFadeStart.value = qualityCfg.treeFadeStartM;
      this.forestHeroTreeFadeUniforms.uFadeEnd.value = qualityCfg.treeFadeEndM;
      this.forestHeroTreeFadeUniforms.uJitterM.value = qualityCfg.treeFadeJitterM;
    }

    // Smooth far-horizon dither for distant 18-tri forest silhouettes and buildings
    const effectiveHeroEndM = this.enhancedSceneryV2 ? lodEndM : treeHeroLodDistM;
    const farEndM = Math.max(effectiveHeroEndM + 60, effForestDist - 45);
    this.farHorizonFadeUniforms.uFadeEnd.value = farEndM;
    this.farHorizonFadeUniforms.uFadeStart.value = Math.max(effectiveHeroEndM, farEndM - 120);
    this.farHorizonFadeUniforms.uJitterM.value = Math.max(25, qualityCfg.treeFadeJitterM * 1.25);

    const hasDir =
      typeof camFwdX === 'number' &&
      typeof camFwdZ === 'number' &&
      Number.isFinite(camFwdX) &&
      Number.isFinite(camFwdZ);

    for (let i = 0; i < this.segmentsList.length; i++) {
      this.applySegmentVisibility(
        this.segmentsList[i],
        camX,
        camZ,
        effTownDist,
        effForestDist,
        hasDir,
        camFwdX ?? 0,
        camFwdZ ?? 0,
        cameraFrustum,
        treeHeroLodDistM,
        behindAllowanceM,
        farOverlapStartM
      );
    }

    // Toggle dedicated circuit final-lap finish chute based on active rider progress, camera distance, & frustum
    if (this.finishChuteGroup) {
      const gateDistM =
        typeof activeRiderDistM === 'number' && Number.isFinite(activeRiderDistM)
          ? activeRiderDistM
          : typeof cameraDistM === 'number' && Number.isFinite(cameraDistM)
            ? cameraDistM
            : 0;
      if (gateDistM < this.finishChuteRevealDistM) {
        this.finishChuteGroup.visible = false;
      } else {
        const dx = this.finishChuteCenterX - camX;
        const dz = this.finishChuteCenterZ - camZ;
        const lim = effTownDist + this.finishChuteRadius;
        const inRange =
          dx * dx + dz * dz <= lim * lim &&
          (!hasDir || dx * camFwdX! + dz * camFwdZ! >= -(this.finishChuteRadius + behindAllowanceM));
        this.finishChuteGroup.visible = inRange
          ? this.cullGroupChildren(
              this.finishChuteGroup,
              camX,
              camZ,
              effTownDist,
              hasDir,
              camFwdX ?? 0,
              camFwdZ ?? 0,
              cameraFrustum,
              treeHeroLodDistM,
              behindAllowanceM,
              farOverlapStartM
            )
          : false;
      }
    }

    if (
      typeof cameraDistM === 'number' &&
      Number.isFinite(cameraDistM) &&
      this.activeSpline &&
      this.maxSegIdx >= 0
    ) {
      const spline = this.activeSpline;
      const isCircuit = spline.hasWrappedLeadOut && this.circuitRejoinSegIdx >= 0;
      const canonicalCamDistM = isCircuit
        ? spline.mapToCanonicalCircuitDistance(cameraDistM)
        : cameraDistM;
      const camSeg = clamp(Math.floor(canonicalCamDistM / SEGMENT_LENGTH_M), 0, this.maxSegIdx);
      const baseAheadSegs =
        this.graphicsPreset === 'low'
          ? 2
          : this.graphicsPreset === 'ultra'
            ? STREAM_AHEAD_SEGMENTS_ULTRA
            : STREAM_AHEAD_SEGMENTS;
      const streamAheadSegs = isRearView ? STREAM_BEHIND_SEGMENTS : baseAheadSegs;
      const streamBehindSegs = isRearView ? baseAheadSegs : STREAM_BEHIND_SEGMENTS;
      const winMin = Math.max(0, camSeg - streamBehindSegs);
      const winMax = Math.min(this.maxSegIdx, camSeg + streamAheadSegs);

      const wanted = this.wantedSegScratch;
      wanted.length = 0;
      for (let s = winMin; s <= winMax; s++) {
        wanted.push(s);
      }
      if (isCircuit) {
        // Wrap ahead across the circuit finish seam into the loop rejoin segments
        const overflowAhead = camSeg + streamAheadSegs - this.maxSegIdx;
        if (overflowAhead > 0) {
          for (let k = 0; k < overflowAhead; k++) {
            const ws = this.circuitRejoinSegIdx + k;
            if (ws <= this.maxSegIdx && wanted.indexOf(ws) === -1) {
              wanted.push(ws);
            }
          }
        }
        // Wrap behind across the loop start/rejoin seam into the loop tail segments
        const underflowBehind = this.circuitRejoinSegIdx - (camSeg - streamBehindSegs);
        const canWrapBehind =
          spline.hasWrappedLeadIn ||
          cameraDistM >= spline.circuitRejoinDistM + spline.circuitLoopLengthM * 0.5;
        if (underflowBehind > 0 && canWrapBehind) {
          for (let k = 0; k < underflowBehind; k++) {
            const ws = this.maxSegIdx - k;
            if (ws >= this.circuitRejoinSegIdx && wanted.indexOf(ws) === -1) {
              wanted.push(ws);
            }
          }
        }
      }

      // Find closest missing segment to camSeg and build at most 1 segment this frame
      let bestMissing = -1;
      let bestDist = Infinity;
      const loopSpanSegs = Math.max(1, this.maxSegIdx - Math.max(0, this.circuitRejoinSegIdx) + 1);
      for (let i = 0; i < wanted.length; i++) {
        const s = wanted[i];
        if (this.liveSegments.has(s)) continue;
        let d = Math.abs(s - camSeg);
        if (isCircuit && s >= this.circuitRejoinSegIdx && camSeg >= this.circuitRejoinSegIdx) {
          d = Math.min(d, loopSpanSegs - d);
        }
        if (d < bestDist) {
          bestDist = d;
          bestMissing = s;
        }
      }

      if (bestMissing >= 0) {
        const built = this.buildSegment(bestMissing);
        if (built) {
          this.applySegmentVisibility(
            built,
            camX,
            camZ,
            effTownDist,
            effForestDist,
            hasDir,
            camFwdX ?? 0,
            camFwdZ ?? 0,
            cameraFrustum,
            treeHeroLodDistM,
            behindAllowanceM
          );
        }
        this.evictFarthestSegmentIfNeeded(camSeg, wanted);
      }
    }
  }

  private cullGroupChildren(
    group: THREE.Group,
    camX: number,
    camZ: number,
    maxDistM: number,
    hasDir: boolean,
    camFwdX: number,
    camFwdZ: number,
    cameraFrustum?: THREE.Frustum,
    treeHeroLodDistM = TREE_HERO_LOD_DIST_M,
    behindAllowanceM = CULL_BEHIND_ALLOWANCE_M,
    farOverlapStartM = Math.max(0, treeHeroLodDistM - 90)
  ): boolean {
    const children = group.children;
    let anyVisible = false;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child instanceof THREE.InstancedMesh && child.count <= 0) {
        child.visible = false;
        continue;
      }
      const bs = child instanceof THREE.InstancedMesh ? child.boundingSphere : null;
      if (!bs) {
        child.visible = true;
        anyVisible = true;
        continue;
      }

      // Per-250m forest sub-chunk Hero <-> 18-tri LOD silhouette handoff with overlap strictly across the 40m dither band
      const lodBand = child.userData?.lodBand as 'hero' | 'far' | undefined;
      if (lodBand === 'hero' || lodBand === 'far') {
        const cx = child.userData.chunkCenterX as number;
        const cz = child.userData.chunkCenterZ as number;
        const cr = child.userData.chunkRadius as number;
        const centerDist = Math.hypot(cx - camX, cz - camZ);
        if (this.enhancedSceneryV2) {
          const minEdgeDist = centerDist - cr;
          const maxEdgeDist = centerDist + cr;
          const lodFullM = Math.max(40, treeHeroLodDistM - TREE_LOD_CROSS_M * 0.5);
          const lodEndM = lodFullM + TREE_LOD_CROSS_M;
          if (lodBand === 'hero') {
            if (minEdgeDist >= lodEndM) {
              child.visible = false;
              continue;
            }
          } else if (maxEdgeDist <= lodFullM || minEdgeDist > maxDistM) {
            child.visible = false;
            continue;
          }
        } else {
          const edgeDist = centerDist - cr;
          if (lodBand === 'hero') {
            if (edgeDist > treeHeroLodDistM) {
              child.visible = false;
              continue;
            }
          } else if (edgeDist <= farOverlapStartM || edgeDist > maxDistM) {
            child.visible = false;
            continue;
          }
        }
      }

      const dx = bs.center.x - camX;
      const dz = bs.center.z - camZ;
      const lim = maxDistM + bs.radius;
      const inRange =
        dx * dx + dz * dz <= lim * lim &&
        (!hasDir || dx * camFwdX + dz * camFwdZ >= -(bs.radius + behindAllowanceM));
      if (!inRange) {
        child.visible = false;
        continue;
      }
      if (cameraFrustum && !cameraFrustum.intersectsSphere(this.tmpSphere.copy(bs))) {
        child.visible = false;
        continue;
      }
      child.visible = true;
      anyVisible = true;
    }
    return anyVisible;
  }

  private applySegmentVisibility(
    seg: SegmentRuntime,
    camX: number,
    camZ: number,
    effTownDist: number,
    effForestDist: number,
    hasDir: boolean,
    camFwdX: number,
    camFwdZ: number,
    cameraFrustum?: THREE.Frustum,
    treeHeroLodDistM = TREE_HERO_LOD_DIST_M,
    behindAllowanceM = CULL_BEHIND_ALLOWANCE_M,
    farOverlapStartM = Math.max(0, treeHeroLodDistM - 90)
  ): void {
    let townVis = false;
    if (seg.hasTown) {
      const dx = seg.townCenterX - camX;
      const dz = seg.townCenterZ - camZ;
      const lim = effTownDist + seg.townRadius;
      if (
        dx * dx + dz * dz <= lim * lim &&
        (!hasDir || dx * camFwdX + dz * camFwdZ >= -(seg.townRadius + behindAllowanceM))
      ) {
        townVis = this.cullGroupChildren(
          seg.townGroup,
          camX,
          camZ,
          effTownDist,
          hasDir,
          camFwdX,
          camFwdZ,
          cameraFrustum,
          treeHeroLodDistM,
          behindAllowanceM,
          farOverlapStartM
        );
      }
    }
    seg.townGroup.visible = townVis;

    let forestVis = false;
    if (seg.hasForest) {
      const dx = seg.forestCenterX - camX;
      const dz = seg.forestCenterZ - camZ;
      const lim = effForestDist + seg.forestRadius;
      if (
        dx * dx + dz * dz <= lim * lim &&
        (!hasDir || dx * camFwdX + dz * camFwdZ >= -(seg.forestRadius + behindAllowanceM))
      ) {
        forestVis = this.cullGroupChildren(
          seg.forestGroup,
          camX,
          camZ,
          effForestDist,
          hasDir,
          camFwdX,
          camFwdZ,
          cameraFrustum,
          treeHeroLodDistM,
          behindAllowanceM,
          farOverlapStartM
        );
      }
    }
    seg.forestGroup.visible = forestVis;

    let farmHeroVis = false;
    if (this.graphicsPreset !== 'low' && seg.hasFarmHero) {
      const dx = seg.farmHeroCenterX - camX;
      const dz = seg.farmHeroCenterZ - camZ;
      const lim = effTownDist + seg.farmHeroRadius;
      if (
        dx * dx + dz * dz <= lim * lim &&
        (!hasDir || dx * camFwdX + dz * camFwdZ >= -(seg.farmHeroRadius + behindAllowanceM))
      ) {
        farmHeroVis = this.cullGroupChildren(
          seg.farmHeroGroup,
          camX,
          camZ,
          effTownDist,
          hasDir,
          camFwdX,
          camFwdZ,
          cameraFrustum,
          treeHeroLodDistM,
          behindAllowanceM,
          farOverlapStartM
        );
      }
    }
    seg.farmHeroGroup.visible = farmHeroVis;
    seg.group.visible = townVis || forestVis || farmHeroVis;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSegments();

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.sharedGeoms.clear();
    this.sharedMats.clear();
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  private disposeSegmentMeshes(seg: SegmentRuntime): void {
    const groups = [seg.townGroup, seg.forestGroup, seg.farmHeroGroup, seg.group];
    for (let g = 0; g < groups.length; g++) {
      const children = groups[g].children;
      for (let c = 0; c < children.length; c++) {
        const child = children[c];
        if (child instanceof THREE.InstancedMesh) {
          if (child.userData?.ownsGeometry === true) {
            child.geometry.dispose();
          }
          child.dispose();
        }
      }
    }
  }

  private disposeFinishChute(): void {
    if (!this.finishChuteGroup) return;
    const children = this.finishChuteGroup.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child instanceof THREE.InstancedMesh) {
        child.dispose();
      }
    }
    this.root.remove(this.finishChuteGroup);
    this.finishChuteGroup = null;
    this.finishChuteCenterX = 0;
    this.finishChuteCenterZ = 0;
    this.finishChuteRadius = 0;
    this.finishChuteRevealDistM = 0;
    this.finishChuteProps = 0;
    this.finishChuteSpectators = 0;
  }

  private buildCircuitFinishChute(chuteStartM: number, chuteEndM: number): void {
    this.disposeFinishChute();
    const spline = this.activeSpline;
    const terrain = this.activeTerrain;
    if (!spline || !terrain || chuteEndM <= chuteStartM) return;

    const seed = this.activeSeed;
    const frame = this.tmpFrame;
    const tmpPos = this.tmpPos;
    const tmpQuat = this.tmpQuat;
    const tmpScale = this.tmpScale;
    const tmpMat = this.tmpMat;
    const tmpColor = this.tmpColor;
    const totalDistM = this.activeTotalDistM;

    const barrierMats: number[] = [];
    const barrierCols: number[] = [];
    const specStandMats: number[] = [];
    const specStandCols: number[] = [];
    const specLeanMats: number[] = [];
    const specLeanCols: number[] = [];
    const specPhoneMats: number[] = [];
    const specPhoneCols: number[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    const recordBounds = (x: number, z: number) => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    };

    const tryPushChuteProp = (
      kind: 'prop:barrier' | 'prop:spectator' | 'prop:spectatorLean' | 'prop:spectatorPhone',
      px: number,
      pz: number,
      yawRad: number,
      scaleVal: number,
      minClearM: number,
      color: THREE.Color,
      overrideGroundY?: number,
      allowOnBridge = false
    ): boolean => {
      if (!allowOnBridge && this.isWaterAtXZ(px, pz)) return false;
      const roadHit = spline.queryNearestRoad(px, pz, this.tmpRoadHit);
      if (roadHit && roadHit.distToCenterM < minClearM) return false;
      const groundY =
        overrideGroundY !== undefined
          ? overrideGroundY
          : terrain.sampleVisualGroundHeight(px, pz, roadHit);
      if (!Number.isFinite(groundY) || (!allowOnBridge && this.isWaterAt(px, pz, groundY))) {
        return false;
      }

      tmpPos.set(px, groundY, pz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(scaleVal, scaleVal, scaleVal);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      recordBounds(px, pz);
      const e = tmpMat.elements;
      if (kind === 'prop:barrier') {
        for (let i = 0; i < 16; i++) barrierMats.push(e[i]);
        barrierCols.push(color.r, color.g, color.b);
      } else if (kind === 'prop:spectatorLean') {
        for (let i = 0; i < 16; i++) specLeanMats.push(e[i]);
        specLeanCols.push(color.r, color.g, color.b);
      } else if (kind === 'prop:spectatorPhone') {
        for (let i = 0; i < 16; i++) specPhoneMats.push(e[i]);
        specPhoneCols.push(color.r, color.g, color.b);
      } else {
        for (let i = 0; i < 16; i++) specStandMats.push(e[i]);
        specStandCols.push(color.r, color.g, color.b);
      }
      return true;
    };

    const barrierPalette = this.activeBarrierPalette;
    const len = chuteEndM - chuteStartM;
    const barrierStep = len > 400 ? 2.6 : 2.4;
    let propCount = 0;
    let spectatorCount = 0;

    for (let k = 0; ; k++) {
      const d = chuteStartM + k * barrierStep;
      if (d > chuteEndM) break;
      const onBridge = this.isOnBridgeSpan(d);
      spline.sampleRoadFrame(d, 0, frame);
      const forwardYaw = Math.atan2(frame.tangent.x, frame.tangent.z);

      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const side: -1 | 1 = sIdx === 0 ? -1 : 1;
        const itemSeed = 900000 + k * 2 + sIdx;
        const sb = spline.sampleSwitchbackSideAtDistance(d, side, this.tmpSwitchback);
        const onRetainingWall = sb.hasRetainingWall;
        const facingUpperWall = !onRetainingWall && (sb.hasUpperRoad || sb.clearanceM < 18.0);
        const tightFacingWall = facingUpperWall && sb.clearanceM < 12.0;

        if (!onRetainingWall && !tightFacingWall && propCount < 1400) {
          const bx = frame.position.x + frame.right.x * (side * 4.4);
          const bz = frame.position.z + frame.right.z * (side * 4.4);
          tmpColor.setHex(barrierPalette[itemSeed % barrierPalette.length]);
          if (
            tryPushChuteProp(
              'prop:barrier',
              bx,
              bz,
              forwardYaw,
              1.0,
              MIN_CLEAR_BARRIER_M,
              tmpColor,
              onBridge ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined,
              onBridge
            )
          ) {
            propCount++;
          }
        }

        if (!onBridge && spectatorCount < 2200 && !tightFacingWall) {
          const clusterWave = seededRand(seed, Math.floor(k / 2) * 19 + sIdx * 7 + 3);
          const nearFinish = d > totalDistM - 450;
          const pocketChance = nearFinish ? 0.90 : 0.68;
          if (clusterWave < pocketChance) {
            const frontCount =
              nearFinish && seededRand(seed, itemSeed * 11 + 1) < 0.48
                ? 3
                : seededRand(seed, itemSeed * 11 + 2) < 0.65
                  ? 2
                  : 1;
            const overrideY = onRetainingWall ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined;
            const minClear1 = onRetainingWall ? 3.95 : MIN_CLEAR_SPECTATOR_M;
            const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);

            for (let p = 0; p < frontCount && spectatorCount < 2200; p++) {
              const pSalt = itemSeed * 37 + p * 13;
              const du =
                frontCount === 1
                  ? (seededRand(seed, pSalt + 1) - 0.5) * 0.9
                  : (p - (frontCount - 1) * 0.5) * 0.66 + (seededRand(seed, pSalt + 1) - 0.5) * 0.18;
              const posePick = seededRand(seed, pSalt + 2);
              const poseKey: 'prop:spectatorLean' | 'prop:spectatorPhone' | 'prop:spectator' =
                !onRetainingWall && posePick < 0.45
                  ? 'prop:spectatorLean'
                  : posePick < 0.77
                    ? 'prop:spectatorPhone'
                    : 'prop:spectator';
              const latAbs = onRetainingWall
                ? 4.08 + (seededRand(seed, pSalt + 3) - 0.5) * 0.14
                : poseKey === 'prop:spectatorLean'
                  ? 4.74 + seededRand(seed, pSalt + 3) * 0.14
                  : 4.82 + seededRand(seed, pSalt + 3) * 0.24;
              const sx = frame.position.x + frame.tangent.x * du + frame.right.x * (side * latAbs);
              const sz = frame.position.z + frame.tangent.z * du + frame.right.z * (side * latAbs);
              const jacketHex =
                SPECTATOR_WARDROBE_COLORS[
                  Math.floor(seededRand(seed, pSalt + 4) * SPECTATOR_WARDROBE_COLORS.length)
                ];
              tmpColor.setHex(jacketHex);
              const sScale = 0.93 + seededRand(seed, pSalt + 5) * 0.15;
              const yawJitter = (seededRand(seed, pSalt + 6) - 0.5) * 0.36;
              if (
                tryPushChuteProp(
                  poseKey,
                  sx,
                  sz,
                  faceYaw + yawJitter,
                  sScale,
                  minClear1,
                  tmpColor,
                  overrideY
                )
              ) {
                spectatorCount++;
              }
            }

            if (
              !onRetainingWall &&
              frontCount >= 2 &&
              spectatorCount < 2200 &&
              (nearFinish || seededRand(seed, itemSeed * 11 + 8) < 0.34)
            ) {
              const rearCount = nearFinish && seededRand(seed, itemSeed * 11 + 9) < 0.42 ? 2 : 1;
              for (let r = 0; r < rearCount && spectatorCount < 2200; r++) {
                const rSalt = itemSeed * 53 + r * 17 + 7;
                const du =
                  (r - (rearCount - 1) * 0.5) * 0.72 + (seededRand(seed, rSalt + 1) - 0.5) * 0.45;
                const latAbs = 5.36 + seededRand(seed, rSalt + 2) * 0.42;
                const sx2 = frame.position.x + frame.tangent.x * du + frame.right.x * (side * latAbs);
                const sz2 = frame.position.z + frame.tangent.z * du + frame.right.z * (side * latAbs);
                const rearPose: 'prop:spectatorPhone' | 'prop:spectator' =
                  seededRand(seed, rSalt + 3) < 0.58 ? 'prop:spectatorPhone' : 'prop:spectator';
                const jacketHex2 =
                  SPECTATOR_WARDROBE_COLORS[
                    Math.floor(seededRand(seed, rSalt + 4) * SPECTATOR_WARDROBE_COLORS.length)
                  ];
                tmpColor.setHex(jacketHex2);
                const sScale2 = 0.94 + seededRand(seed, rSalt + 5) * 0.14;
                if (
                  tryPushChuteProp(
                    rearPose,
                    sx2,
                    sz2,
                    faceYaw + (seededRand(seed, rSalt + 6) - 0.5) * 0.42,
                    sScale2,
                    MIN_CLEAR_SPECTATOR_M,
                    tmpColor
                  )
                ) {
                  spectatorCount++;
                }
              }
            }
          }
        }
      }
    }

    if (propCount === 0 && spectatorCount === 0) return;

    const group = new THREE.Group();
    group.name = 'scenery-circuit-finish-chute';
    group.visible = false; // Hidden until active rider reaches the final lap
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const addChuteMesh = (
      slotKey: 'prop:barrier' | 'prop:spectator' | 'prop:spectatorLean' | 'prop:spectatorPhone',
      matKey: 'barrier' | 'spectator',
      mats: number[],
      cols: number[]
    ) => {
      const count = mats.length / 16;
      if (count === 0) return;
      const geom = this.sharedGeoms.get(slotKey);
      const mat = this.sharedMats.get(matKey);
      if (!geom || !mat) return;
      const mesh = new THREE.InstancedMesh(geom, mat, count);
      mesh.name = `scenery-finish-chute-${slotKey}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      for (let i = 0; i < count; i++) {
        this.buildMat.fromArray(mats, i * 16);
        mesh.setMatrixAt(i, this.buildMat);
        const cOff = i * 3;
        this.buildColor.setRGB(cols[cOff], cols[cOff + 1], cols[cOff + 2]);
        mesh.setColorAt(i, this.buildColor);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    };

    addChuteMesh('prop:barrier', 'barrier', barrierMats, barrierCols);
    addChuteMesh('prop:spectator', 'spectator', specStandMats, specStandCols);
    addChuteMesh('prop:spectatorLean', 'spectator', specLeanMats, specLeanCols);
    addChuteMesh('prop:spectatorPhone', 'spectator', specPhoneMats, specPhoneCols);

    this.finishChuteGroup = group;
    this.finishChuteCenterX = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
    this.finishChuteCenterZ = Number.isFinite(minZ) ? (minZ + maxZ) * 0.5 : 0;
    this.finishChuteRadius = Number.isFinite(minX)
      ? Math.hypot((maxX - minX) * 0.5, (maxZ - minZ) * 0.5)
      : 0;
    this.finishChuteProps = propCount;
    this.finishChuteSpectators = spectatorCount;
    this.root.add(group);
  }

  private clearSegments(): void {
    this.disposeFinishChute();
    for (let i = 0; i < this.segmentsList.length; i++) {
      const seg = this.segmentsList[i];
      this.disposeSegmentMeshes(seg);
      this.root.remove(seg.group);
    }
    this.liveSegments.clear();
    this.segmentsList = [];
    this.osmBuildingsBySeg.clear();
    this.barrierChutes = [];
    this.reservedChuteClearances = [];
    this.bridgeSpans = [];
    this.activeSpline = null;
    this.activeTerrain = null;
    this.activeOsmData = null;
    this.activeCourse = null;
    this.maxSegIdx = -1;
    this.circuitRejoinSegIdx = -1;
    this.activeCanonicalEndDistM = 0;
  }

  private evictFarthestSegmentIfNeeded(camSeg: number, wantedSegs: number[]): void {
    const maxLive = this.graphicsPreset === 'ultra' ? MAX_LIVE_SEGMENTS_ULTRA : MAX_LIVE_SEGMENTS;
    while (this.liveSegments.size > maxLive) {
      let victimIdx = -1;
      let farthestDist = -1;
      for (let i = 0; i < this.segmentsList.length; i++) {
        const seg = this.segmentsList[i];
        if (wantedSegs.indexOf(seg.segIdx) !== -1) continue;
        const d = Math.abs(seg.segIdx - camSeg);
        if (d > farthestDist) {
          farthestDist = d;
          victimIdx = i;
        }
      }
      if (victimIdx < 0) break;

      const victim = this.segmentsList[victimIdx];
      this.disposeSegmentMeshes(victim);
      this.root.remove(victim.group);
      this.liveSegments.delete(victim.segIdx);
      this.segmentsList.splice(victimIdx, 1);
    }
  }

  private isInBarrierChute(distM: number): boolean {
    const checkList = this.reservedChuteClearances.length > 0
      ? this.reservedChuteClearances
      : this.barrierChutes;
    for (let i = 0; i < checkList.length; i++) {
      if (distM >= checkList[i].startM && distM <= checkList[i].endM) return true;
    }
    return false;
  }

  private isOnBridgeSpan(distM: number): boolean {
    const checkM =
      this.activeSpline && this.activeSpline.hasWrappedLeadOut
        ? this.activeSpline.mapToCanonicalCircuitDistance(distM)
        : distM;
    for (let i = 0; i < this.bridgeSpans.length; i++) {
      const b = this.bridgeSpans[i];
      if (checkM >= b.startM && checkM <= b.endM) return true;
    }
    return false;
  }

  private isWaterAtXZ(
    x: number,
    z: number,
    bufferM = WATER_SHORELINE_BUFFER_M
  ): boolean {
    if (this.activeOsmData && this.activeOsmData.isWaterNear(x, z, bufferM)) return true;
    if (this.activeTerrain) {
      if (this.activeTerrain.sampleTerrainCover(x, z) === 'water') return true;
      if (
        this.activeTerrain.sampleSatelliteGroundCover(x, z, this.tmpWaterSatSample) &&
        this.tmpWaterSatSample.cover === 'water'
      ) {
        return true;
      }
    }
    return false;
  }

  private isWaterAt(
    x: number,
    z: number,
    groundY: number,
    bufferM = WATER_SHORELINE_BUFFER_M
  ): boolean {
    if (this.isWaterAtXZ(x, z, bufferM)) return true;
    if (this.activeSeaLevelY !== null && groundY <= this.activeSeaLevelY + 0.45) return true;
    if (
      (this.activeTerrain?.hasCoastalWater() || this.activeOsmData?.hasCoastalWater) &&
      this.activeSpline &&
      this.activeTerrain
    ) {
      const absUncarvedM =
        this.activeSpline.baseElevationM + this.activeTerrain.sampleUncarvedTerrainHeight(x, z);
      if (absUncarvedM <= 0.15) return true;
    }
    return false;
  }

  private buildSegment(segIdx: number): SegmentRuntime | null {
    if (this.liveSegments.has(segIdx)) return this.liveSegments.get(segIdx) ?? null;
    const spline = this.activeSpline;
    const terrain = this.activeTerrain;
    const osmData = this.activeOsmData;
    const course = this.activeCourse;
    if (!spline || !terrain || !osmData || !course) return null;

    const spec = this.activeSpec;
    const biomeId = this.activeBiomeId;
    const seed = this.activeSeed;
    const treelineM = this.activeTreelineM;
    const isWesternMontane = this.activeIsWesternMontane;
    const totalDistM = this.activeTotalDistM;
    const canonicalEndDistM = this.activeCanonicalEndDistM;

    const segStartM = segIdx === 0 && !spline.hasWrappedLeadIn ? -60 : segIdx * SEGMENT_LENGTH_M;
    const segEndM = Math.min(canonicalEndDistM, (segIdx + 1) * SEGMENT_LENGTH_M);
    const isLastSeg = segIdx >= this.maxSegIdx;

    const buckets = new Map<string, PlacementBucket>();
    const buildingOccupancy = new Set<number>();
    const treeDedupeGrid = new Set<number>();
    const placedBldgX: number[] = [];
    const placedBldgZ: number[] = [];
    const placedBldgR: number[] = [];
    const placedBldgW: number[] = [];
    const placedBldgD: number[] = [];
    const placedBldgH: number[] = [];
    const placedBldgYaw: number[] = [];
    const placedBldgHash = new Map<number, number[]>();
    const regionalPalette = this.activeRegionalPalette;

    let townMinX = Infinity;
    let townMaxX = -Infinity;
    let townMinZ = Infinity;
    let townMaxZ = -Infinity;

    let forestMinX = Infinity;
    let forestMaxX = -Infinity;
    let forestMinZ = Infinity;
    let forestMaxZ = -Infinity;

    // 8 x 250m spatial sub-chunk bounds for tight frustum culling & 170m Hero->LOD handoff
    const subMinX = new Float64Array(FOREST_SUBCHUNK_COUNT).fill(Infinity);
    const subMaxX = new Float64Array(FOREST_SUBCHUNK_COUNT).fill(-Infinity);
    const subMinZ = new Float64Array(FOREST_SUBCHUNK_COUNT).fill(Infinity);
    const subMaxZ = new Float64Array(FOREST_SUBCHUNK_COUNT).fill(-Infinity);

    let farmHeroMinX = Infinity;
    let farmHeroMaxX = -Infinity;
    let farmHeroMinZ = Infinity;
    let farmHeroMaxZ = -Infinity;

    let buildingCount = 0;
    let treeCount = 0;
    let propCount = 0;
    let spectatorCount = 0;

    const frame = this.tmpFrame;
    const tmpPos = this.tmpPos;
    const tmpQuat = this.tmpQuat;
    const tmpScale = this.tmpScale;
    const tmpMat = this.tmpMat;
    const tmpColor = this.tmpColor;
    const whiteColor = this.whiteColor;

    const pushLocal = (slotKey: string, x: number, z: number) => {
      if (slotKey.startsWith('tree:') || slotKey.startsWith('treeLod:') || slotKey.startsWith('midSlope:')) {
        if (x < forestMinX) forestMinX = x;
        if (x > forestMaxX) forestMaxX = x;
        if (z < forestMinZ) forestMinZ = z;
        if (z > forestMaxZ) forestMaxZ = z;
      } else if (slotKey.startsWith('farmHero:')) {
        if (x < farmHeroMinX) farmHeroMinX = x;
        if (x > farmHeroMaxX) farmHeroMaxX = x;
        if (z < farmHeroMinZ) farmHeroMinZ = z;
        if (z > farmHeroMaxZ) farmHeroMaxZ = z;
      } else {
        if (x < townMinX) townMinX = x;
        if (x > townMaxX) townMaxX = x;
        if (z < townMinZ) townMinZ = z;
        if (z > townMaxZ) townMaxZ = z;
      }
      let bucket = buckets.get(slotKey);
      if (!bucket) {
        bucket = { matrices: [], colors: [] };
        buckets.set(slotKey, bucket);
      }
      const e = tmpMat.elements;
      for (let k = 0; k < 16; k++) bucket.matrices.push(e[k]);
      bucket.colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    };

    const markBuildingCell = (bx: number, bz: number, wM: number, dM: number) => {
      const halfSpan = Math.max(wM, dM) * 0.5 + 2.0;
      const gxMin = Math.floor((bx - halfSpan) / 12);
      const gxMax = Math.floor((bx + halfSpan) / 12);
      const gzMin = Math.floor((bz - halfSpan) / 12);
      const gzMax = Math.floor((bz + halfSpan) / 12);
      for (let gx = gxMin; gx <= gxMax; gx++) {
        for (let gz = gzMin; gz <= gzMax; gz++) {
          buildingOccupancy.add(packCellKey(gx, gz));
        }
      }
    };

    const overlapsExistingBuilding = (bx: number, bz: number, footAvgR: number): boolean => {
      const cgx = Math.floor(bx / 28);
      const cgz = Math.floor(bz / 28);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = placedBldgHash.get(packCellKey(cgx + dx, cgz + dz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const idx = list[i];
            const minSep = (footAvgR + placedBldgR[idx]) * 0.90;
            const ddx = bx - placedBldgX[idx];
            const ddz = bz - placedBldgZ[idx];
            if (ddx * ddx + ddz * ddz < minSep * minSep) {
              return true;
            }
          }
        }
      }
      return false;
    };

    const isInsidePlacedBuildingObb = (
      px: number,
      pz: number,
      bufferM = TREE_BUILDING_CLEARANCE_M
    ): boolean => {
      const cgx = Math.floor(px / 28);
      const cgz = Math.floor(pz / 28);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = placedBldgHash.get(packCellKey(cgx + dx, cgz + dz));
          if (!list) continue;
          for (let i = 0; i < list.length; i++) {
            const idx = list[i];
            if (
              isPointInsideBuildingFootprintObb(
                px,
                pz,
                placedBldgX[idx],
                placedBldgZ[idx],
                placedBldgW[idx],
                placedBldgD[idx],
                placedBldgYaw[idx],
                bufferM
              )
            ) {
              return true;
            }
          }
        }
      }
      return false;
    };

    const recordPlacedBuilding = (
      bx: number,
      bz: number,
      footAvgR: number,
      wM: number,
      dM: number,
      hM: number,
      yawRad: number
    ): void => {
      const idx = placedBldgX.length;
      placedBldgX.push(bx);
      placedBldgZ.push(bz);
      placedBldgR.push(footAvgR);
      placedBldgW.push(wM);
      placedBldgD.push(dM);
      placedBldgH.push(hM);
      placedBldgYaw.push(yawRad);
      const key = packCellKey(Math.floor(bx / 28), Math.floor(bz / 28));
      let list = placedBldgHash.get(key);
      if (!list) {
        list = [];
        placedBldgHash.set(key, list);
      }
      list.push(idx);
    };

    const addBuildingAt = (
      x: number,
      z: number,
      wM: number,
      dM: number,
      hM: number,
      yawRad: number,
      salt: number,
      forcedArch?: UrbanArchetypeId,
      allowPush = true,
      customWallPal?: readonly number[],
      customRoofPal?: readonly number[],
      bucketPrefix = ''
    ): boolean => {
      if (buildingCount >= PER_SEG_MAX_BUILDINGS) return false;
      let bx = x;
      let bz = z;

      const cornerRadius = Math.hypot(wM, dM) * 0.5;
      const cosY = Math.cos(yawRad);
      const sinY = Math.sin(yawRad);

      const computeClearanceForHit = (
        cx: number,
        cz: number,
        nearHit: NearestRoadQueryResult | null
      ): { minCenterClear: number; localUrban: number; localMetro: number; isSmallTown: boolean; edgeRadius: number } => {
        const localUrban = nearHit
          ? osmData.sampleUrbanIntensityAtDistance(nearHit.distAlongCourseM)
          : osmData.isTownAt(cx, cz)
            ? 0.65
            : 0;
        const localMetro = nearHit
          ? osmData.sampleMetroIntensityAtDistance(nearHit.distAlongCourseM)
          : 0;
        const isSmallTown = localUrban >= 0.34 && localMetro < 0.48;

        if (isSmallTown && nearHit) {
          // Oriented half-depth projection toward the nearest road centerline so close-set small-town
          // rowhouses hug the narrow ~2.25m sidewalk cleanly without ever overhanging any road leg.
          spline.sampleRoadFrame(nearHit.distAlongCourseM, 0, frame);
          let nx = cx - frame.position.x;
          let nz = cz - frame.position.z;
          const nLen = Math.hypot(nx, nz);
          if (nLen > 1e-4) {
            nx /= nLen;
            nz /= nLen;
          } else {
            nx = frame.right.x;
            nz = frame.right.z;
          }
          const projHalfExtent =
            Math.abs(cosY * nx - sinY * nz) * (wM * 0.5) +
            Math.abs(sinY * nx + cosY * nz) * (dM * 0.5);
          return {
            minCenterClear: Math.max(8.2, projHalfExtent + 5.75),
            localUrban,
            localMetro,
            isSmallTown,
            edgeRadius: projHalfExtent,
          };
        }

        // Major cities & rural roads keep generous boulevard / verge clearance against ALL legs of the spline.
        return {
          minCenterClear: Math.max(MIN_CLEAR_BUILDING_M, cornerRadius + 5.8),
          localUrban,
          localMetro,
          isSmallTown: false,
          edgeRadius: cornerRadius,
        };
      };

      let hit = spline.queryNearestRoad(bx, bz);
      let clearInfo = computeClearanceForHit(bx, bz, hit);

      if (allowPush && hit && hit.distToCenterM < clearInfo.minCenterClear) {
        spline.sampleRoadFrame(hit.distAlongCourseM, 0, frame);
        const dx = bx - frame.position.x;
        const dz = bz - frame.position.z;
        const sideSign = dx * frame.right.x + dz * frame.right.z >= 0 ? 1 : -1;
        const pushExtra = clearInfo.minCenterClear - hit.distToCenterM + (clearInfo.isSmallTown ? 0.8 : 1.4);
        bx += frame.right.x * sideSign * pushExtra;
        bz += frame.right.z * sideSign * pushExtra;
        hit = spline.queryNearestRoad(bx, bz);
        clearInfo = computeClearanceForHit(bx, bz, hit);
      }

      if (hit && hit.distToCenterM < clearInfo.minCenterClear - 0.1) return false;
      const bulbClearM = clearInfo.isSmallTown
        ? Math.max(13.0, clearInfo.edgeRadius + 6.5)
        : Math.max(15.0, cornerRadius + 7.2);
      if (spline.isNearCrossingOrTurnaroundBulb(bx, bz, bulbClearM)) {
        return false;
      }
      if (osmData.isParkAt(bx, bz)) return false;
      if (spline.isPointInSwitchbackDropZone(bx, bz, hit, 28.0)) return false;

      const footAvgR = (wM + dM) * 0.25;
      if (overlapsExistingBuilding(bx, bz, footAvgR)) return false;

      const waterBufM = Math.max(WATER_SHORELINE_BUFFER_M, footAvgR + 2.5);
      if (this.isWaterAtXZ(bx, bz, waterBufM)) return false;

      const groundY = terrain.sampleVisualGroundHeight(bx, bz, hit);
      if (!Number.isFinite(groundY) || this.isWaterAt(bx, bz, groundY, waterBufM)) return false;

      const distToRoadM = hit ? hit.distToCenterM : 60;
      const { localUrban, localMetro } = clearInfo;

      let archKind: UrbanArchetypeId;
      if (forcedArch) {
        archKind = forcedArch;
      } else if (hM >= 38.0 && localMetro >= 0.45) {
        archKind = seededRand(seed, salt * 13 + 4) < 0.52 ? 'tower' : 'towerBroad';
      } else if (hM >= 22.0 && localMetro >= 0.40) {
        archKind =
          regionalPalette.style === 'european-classic' && distToRoadM < 56
            ? 'haussmann'
            : seededRand(seed, salt * 13 + 1) < 0.56
              ? 'haussmann'
              : 'commercial';
      } else if (hM >= 13.5 && localMetro >= 0.48) {
        archKind =
          localMetro >= 0.56
            ? 'haussmann'
            : seededRand(seed, salt * 13 + 1) < 0.55
              ? 'townhouse'
              : 'commercial';
      } else if (localUrban >= 0.34) {
        archKind = seededRand(seed, salt * 13 + 1) < 0.72 ? 'townhouse' : 'gable';
      } else {
        archKind = seededRand(seed, salt * 13 + 1) < 0.76 ? 'gable' : 'block';
      }

      let placedBaseY = groundY;
      let placedScaleY = hM;
      let plinthHeightM = 0;
      if (this.enhancedSceneryV2) {
        const grounded = computeBuildingSlopeGrounding({
          x: bx,
          z: bz,
          widthM: wM,
          depthM: dM,
          nominalHeightM: hM,
          yawRad,
          archKind,
          centerGroundY: groundY,
          sampleGroundHeight: (sx, sz) => terrain.sampleVisualGroundHeight(sx, sz),
        });
        if (grounded) {
          placedBaseY = grounded.baseY;
          placedScaleY = grounded.totalScaleY;
          plinthHeightM = grounded.plinthHeightM;
        }
      }

      tmpPos.set(bx, placedBaseY, bz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(wM, placedScaleY, dM);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      let wallPal: readonly number[];
      let roofPal: readonly number[];
      if (archKind === 'haussmann') {
        wallPal = regionalPalette.streetwallWallPalette;
        roofPal = regionalPalette.streetwallRoofPalette;
      } else if (archKind === 'townhouse') {
        wallPal = regionalPalette.townhouseWallPalette;
        roofPal = regionalPalette.townhouseRoofPalette;
      } else if (archKind === 'commercial') {
        wallPal = regionalPalette.commercialWallPalette;
        roofPal = regionalPalette.commercialRoofPalette;
      } else if (archKind === 'tower' || archKind === 'towerBroad') {
        wallPal = regionalPalette.towerWallPalette;
        roofPal = regionalPalette.towerRoofPalette;
      } else {
        wallPal = spec.wallPalette;
        roofPal = spec.roofPalette;
      }
      if (customWallPal) wallPal = customWallPal;
      if (customRoofPal) roofPal = customRoofPal;

      const wallSlotKey = `${bucketPrefix}building:${archKind}:wall`;
      const wallHex = wallPal[Math.floor(seededRand(seed, salt * 13 + 2) * wallPal.length)];
      tmpColor.setHex(wallHex);
      pushLocal(wallSlotKey, bx, bz);
      const wallBucket = buckets.get(wallSlotKey);
      if (wallBucket) {
        if (!wallBucket.bldgMetrics) wallBucket.bldgMetrics = [];
        if (!wallBucket.bldgSeeds) wallBucket.bldgSeeds = [];
        wallBucket.bldgMetrics.push(wM, dM, placedScaleY, plinthHeightM);
        const bSeed = (((seed ^ (salt * 2654435761)) >>> 0) % 4093) + 0.5;
        wallBucket.bldgSeeds.push(bSeed);
      }

      const roofHex = roofPal[Math.floor(seededRand(seed, salt * 13 + 3) * roofPal.length)];
      tmpColor.setHex(roofHex);
      pushLocal(`${bucketPrefix}building:${archKind}:roof`, bx, bz);

      markBuildingCell(bx, bz, wM, dM);
      recordPlacedBuilding(bx, bz, footAvgR, wM, dM, placedScaleY, yawRad);
      buildingCount++;
      return true;
    };

    const addPropAt = (
      slotKey: string,
      px: number,
      pz: number,
      yawRad: number,
      scaleVal: number,
      minClearM: number,
      color: THREE.Color,
      overrideGroundY?: number,
      allowOnBridge = false
    ): boolean => {
      if (!allowOnBridge && this.isWaterAtXZ(px, pz)) return false;
      const roadHit = spline.queryNearestRoad(px, pz, this.tmpRoadHit);
      if (roadHit && roadHit.distToCenterM < minClearM) return false;
      const groundY =
        overrideGroundY !== undefined
          ? overrideGroundY
          : terrain.sampleVisualGroundHeight(px, pz, roadHit);
      if (!Number.isFinite(groundY) || (!allowOnBridge && this.isWaterAt(px, pz, groundY))) {
        return false;
      }

      tmpPos.set(px, groundY, pz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(scaleVal, scaleVal, scaleVal);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      tmpColor.copy(color);
      pushLocal(slotKey, px, pz);
      return true;
    };

    const placeSingleTree = (
      tx: number,
      tz: number,
      salt: number,
      forcedVariant: TreeVariantId | null,
      ageMultiplier: number,
      dedupeCellM: number,
      minRoadClearM = MIN_CLEAR_TREE_M,
      isIrrigatedYard = false,
      skipCoarseBuildingGrid = false
    ): TreeVariantId | null => {
      if (treeCount >= PER_SEG_MAX_TREES) return null;
      const cellKey = packCellKey(Math.floor(tx / dedupeCellM), Math.floor(tz / dedupeCellM));
      if (treeDedupeGrid.has(cellKey)) return null;
      if (this.isWaterAtXZ(tx, tz)) return null;

      if (this.enhancedSceneryV1) {
        if (!skipCoarseBuildingGrid && buildingOccupancy.has(packCellKey(Math.floor(tx / 12), Math.floor(tz / 12)))) {
          return null;
        }
        if (isInsidePlacedBuildingObb(tx, tz, TREE_BUILDING_CLEARANCE_M)) return null;
        if (this.osmBuildingIndex?.isPointBlocked(tx, tz, TREE_BUILDING_CLEARANCE_M)) return null;
      } else if (skipCoarseBuildingGrid) {
        if (overlapsExistingBuilding(tx, tz, 2.0)) return null;
      } else if (buildingOccupancy.has(packCellKey(Math.floor(tx / 12), Math.floor(tz / 12)))) {
        return null;
      }

      if (spline.isNearCrossingOrTurnaroundBulb(tx, tz, 14.0)) return null;
      const roadHit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
      if (roadHit) {
        let effMinClear = minRoadClearM;
        if (this.enhancedSceneryV1) {
          if (this.isInBarrierChute(roadHit.distAlongCourseM)) {
            effMinClear = Math.max(effMinClear, MIN_CLEAR_TREE_M + 2.0);
          }
          if (this.isOnBridgeSpan(roadHit.distAlongCourseM)) {
            effMinClear = Math.max(effMinClear, 14.0);
          }
        }
        if (roadHit.distToCenterM < effMinClear) return null;
      }
      if (spline.isPointInSwitchbackDropZone(tx, tz, roadHit, 28.0)) return null;
      const groundY = terrain.sampleVisualGroundHeight(tx, pzOrTz(tz), roadHit);
      if (!Number.isFinite(groundY) || this.isWaterAt(tx, tz, groundY)) return null;

      const absElevM = spline.baseElevationM + groundY;
      const taper = computeSubalpineTreelineTaper(absElevM, treelineM);
      if (taper.densityScale <= 0.01) return null;
      if (taper.densityScale < 0.999 && seededRand(seed, salt * 37 + 11) > taper.densityScale) {
        return null;
      }

      const slopeDeg = estimateTerrainSlopeDeg(tx, tz, terrain);
      if (slopeDeg > 36) return null;

      treeDedupeGrid.add(cellKey);

      let variant: TreeVariantId;
      if (forcedVariant) {
        variant = forcedVariant;
      } else {
        const variantRoll = seededRand(seed, salt * 19 + 1);
        if (this.activeIsAustralia) {
          // Australian / Adelaide Hills bushland: tall open Eucalyptus / Gum trees + native wattle/gully broadleaf
          variant = variantRoll < 0.84 ? 'eucalyptus' : 'deciduous';
        } else if (isWesternMontane && absElevM >= 1550 && absElevM <= treelineM - 80) {
          // Western North American montane mix (~72% conifer, ~28% quaking aspen clusters)
          if (variantRoll < 0.72) {
            variant =
              spec.hasSnowPines && spec.trees[2] && absElevM > treelineM - 520 && variantRoll < 0.42
                ? spec.trees[2]
                : 'pine';
          } else {
            variant = 'aspen';
          }
        } else {
          variant = spec.trees[0];
          if (
            spec.hasSnowPines &&
            spec.trees[2] &&
            absElevM > treelineM - 480 &&
            variantRoll < 0.65
          ) {
            variant = spec.trees[2];
          } else if (variantRoll > 0.56) {
            variant = spec.trees[1];
          }
        }
      }

      composeNaturalTreeMatrix(
        tx,
        groundY,
        tz,
        seed,
        salt,
        tmpMat,
        ageMultiplier * taper.heightScale
      );

      const alongM = roadHit ? roadHit.distAlongCourseM : segStartM;
      const subIdx = clamp(
        Math.floor(((alongM - segStartM) / SEGMENT_LENGTH_M) * FOREST_SUBCHUNK_COUNT),
        0,
        FOREST_SUBCHUNK_COUNT - 1
      );
      if (tx < subMinX[subIdx]) subMinX[subIdx] = tx;
      if (tx > subMaxX[subIdx]) subMaxX[subIdx] = tx;
      if (tz < subMinZ[subIdx]) subMinZ[subIdx] = tz;
      if (tz > subMaxZ[subIdx]) subMaxZ[subIdx] = tz;

      if (variant === 'pine' || variant === 'snowPine') {
        const coniferRoll = seededRand(seed, salt * 29 + 7);
        const coniferSlotVariant = isIrrigatedYard
          ? variant
          : coniferRoll < 0.36
            ? `${variant}-spruce`
            : coniferRoll < 0.72
              ? variant
              : `${variant}-fir`;
        sampleConiferFoliageColor(seed, salt, tmpColor);
        // Single-draw-call opaque conifer (trunk + scalloped bough tiers merged; bark unshifted via aFoliageMask)
        pushLocal(`tree:c${subIdx}:${coniferSlotVariant}:foliage`, tx, tz);
      } else {
        tmpColor.copy(whiteColor);
        pushLocal(`tree:c${subIdx}:${variant}:trunk`, tx, tz);

        sampleTreeFoliageColor(
          biomeId,
          seed,
          salt,
          tmpColor,
          variant === 'aspen',
          isWesternMontane,
          isIrrigatedYard,
          this.activeIsAustralia && variant === 'eucalyptus'
        );
        pushLocal(`tree:c${subIdx}:${variant}:foliage`, tx, tz);
      }

      // Matching 18-tri far LOD silhouette in the same 250m sub-chunk for distances > TREE_HERO_LOD_DIST_M
      const lodStyle = getLodStyleForTreeVariant(variant);
      const lodFam = getFoliageTextureFamilyForTree(variant);
      pushLocal(`treeLod:c${subIdx}:${lodStyle}:${lodFam}`, tx, tz);

      treeCount++;
      return variant;
    };

    const pzOrTz = (val: number): number => val;

    const PER_SEG_MAX_SCRUB = Math.round(380 * MIDSLOPE_CLUTTER_TUNING.scrubDensity);
    const PER_SEG_MAX_BOULDERS = Math.round(150 * MIDSLOPE_CLUTTER_TUNING.boulderClusterDensity);
    let midSlopeScrubCount = 0;
    let midSlopeBoulderCount = 0;
    const clutterDedupeGrid = new Set<number>();
    const scrubPaletteColors = MIDSLOPE_CLUTTER_TUNING.scrubPaletteHexes.map((hex) => new THREE.Color(hex));
    const boulderPaletteColors = MIDSLOPE_CLUTTER_TUNING.boulderPaletteHexes.map((hex) => new THREE.Color(hex));
    const tmpTiltEuler = new THREE.Euler();
    const tmpBoulderSlopeN = new THREE.Vector3();
    const tmpBoulderAlignQuat = new THREE.Quaternion();

    const addMidSlopeScrubAt = (
      sx: number,
      sz: number,
      sSalt: number,
      minRoadM: number = MIDSLOPE_CLUTTER_TUNING.clutterMinRoadDistM,
      maxRoadM: number = MIDSLOPE_CLUTTER_TUNING.clutterMaxRoadDistM
    ): boolean => {
      if (midSlopeScrubCount >= PER_SEG_MAX_SCRUB) return false;
      const cKey = packCellKey(Math.floor(sx / 2.2), Math.floor(sz / 2.2));
      if (clutterDedupeGrid.has(cKey)) return false;
      if (this.isWaterAtXZ(sx, sz)) return false;
      if (buildingOccupancy.has(packCellKey(Math.floor(sx / 12), Math.floor(sz / 12)))) return false;

      const roadHit = spline.queryNearestRoad(sx, sz, this.tmpRoadHit);
      if (!roadHit) return false;
      if (roadHit.distToCenterM < minRoadM || roadHit.distToCenterM > maxRoadM) return false;
      if (spline.isPointInSwitchbackDropZone(sx, sz, roadHit, 26.0)) return false;

      const groundY = terrain.sampleVisualGroundHeight(sx, sz, roadHit);
      if (!Number.isFinite(groundY) || this.isWaterAt(sx, sz, groundY)) return false;
      const slopeDeg = estimateTerrainSlopeDeg(sx, sz, terrain);
      if (slopeDeg > 42) return false;

      clutterDedupeGrid.add(cKey);
      const yaw = seededRand(seed, sSalt * 19 + 1) * Math.PI * 2.0;
      const sXZ = 0.78 + seededRand(seed, sSalt * 19 + 2) * 0.72;
      const sY = 0.68 + seededRand(seed, sSalt * 19 + 3) * 0.58;
      tmpPos.set(sx, groundY - 0.05, sz);
      tmpQuat.setFromAxisAngle(UP_Y, yaw);
      tmpScale.set(sXZ, sY, sXZ * (0.85 + seededRand(seed, sSalt * 19 + 4) * 0.30));
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const palCol =
        scrubPaletteColors[Math.floor(seededRand(seed, sSalt * 19 + 5) * scrubPaletteColors.length)];
      const shadeJitter = 0.90 + seededRand(seed, sSalt * 19 + 6) * 0.20;
      tmpColor.copy(palCol).multiplyScalar(shadeJitter);

      const variantSlot = seededRand(seed, sSalt * 19 + 7) < 0.52 ? 'midSlope:scrub0' : 'midSlope:scrub1';
      pushLocal(variantSlot, sx, sz);
      midSlopeScrubCount++;
      return true;
    };

    const addMidSlopeBoulderAt = (
      bx: number,
      bz: number,
      bSalt: number,
      minSlopeDeg = 10
    ): boolean => {
      if (midSlopeBoulderCount >= PER_SEG_MAX_BOULDERS) return false;
      const cKey = packCellKey(Math.floor(bx / 2.6), Math.floor(bz / 2.6));
      if (clutterDedupeGrid.has(cKey)) return false;
      if (this.isWaterAtXZ(bx, bz)) return false;
      if (buildingOccupancy.has(packCellKey(Math.floor(bx / 12), Math.floor(bz / 12)))) return false;

      const roadHit = spline.queryNearestRoad(bx, bz, this.tmpRoadHit);
      if (!roadHit) return false;
      if (
        roadHit.distToCenterM < MIDSLOPE_CLUTTER_TUNING.clutterMinRoadDistM ||
        roadHit.distToCenterM > MIDSLOPE_CLUTTER_TUNING.clutterMaxRoadDistM
      ) {
        return false;
      }
      if (spline.isPointInSwitchbackDropZone(bx, bz, roadHit, 26.0)) return false;

      const groundY = terrain.sampleVisualGroundHeight(bx, bz, roadHit);
      if (!Number.isFinite(groundY) || this.isWaterAt(bx, bz, groundY)) return false;
      const slopeDeg = estimateTerrainSlopeDeg(bx, bz, terrain);
      if (slopeDeg < minSlopeDeg || slopeDeg > 52) return false;

      // Reject boulders straddling a sharp cliff or switchback drop edge
      const footR = 0.90;
      const gX0 = terrain.sampleVisualGroundHeight(bx - footR, bz);
      const gX1 = terrain.sampleVisualGroundHeight(bx + footR, bz);
      const gZ0 = terrain.sampleVisualGroundHeight(bx, bz - footR);
      const gZ1 = terrain.sampleVisualGroundHeight(bx, bz + footR);
      const minFootY = Math.min(groundY, gX0, gX1, gZ0, gZ1);
      if (!Number.isFinite(minFootY) || groundY - minFootY > 2.0) return false;

      clutterDedupeGrid.add(cKey);
      // Embed 0.25-0.40m into local ground elevation so boulders sit firmly on 20m slopes and never float
      const embedM =
        MIDSLOPE_CLUTTER_TUNING.boulderEmbedMinM +
        seededRand(seed, bSalt * 23 + 1) *
          (MIDSLOPE_CLUTTER_TUNING.boulderEmbedMaxM - MIDSLOPE_CLUTTER_TUNING.boulderEmbedMinM);
      const gx = (gX1 - gX0) / (footR * 2.0);
      const gz = (gZ1 - gZ0) / (footR * 2.0);
      tmpBoulderSlopeN.set(-gx * 0.48, 1.0, -gz * 0.48).normalize();
      tmpBoulderAlignQuat.setFromUnitVectors(UP_Y, tmpBoulderSlopeN);
      const yaw = seededRand(seed, bSalt * 23 + 2) * Math.PI * 2.0;
      const tiltX = (seededRand(seed, bSalt * 23 + 3) - 0.5) * 0.24;
      const tiltZ = (seededRand(seed, bSalt * 23 + 4) - 0.5) * 0.24;
      const sBase = 0.68 + seededRand(seed, bSalt * 23 + 5) * 0.88;
      tmpPos.set(bx, groundY - embedM, bz);
      tmpTiltEuler.set(tiltX, yaw, tiltZ, 'YXZ');
      tmpQuat.setFromEuler(tmpTiltEuler).premultiply(tmpBoulderAlignQuat);
      tmpScale.set(
        sBase * (0.85 + seededRand(seed, bSalt * 23 + 6) * 0.34),
        sBase * (0.72 + seededRand(seed, bSalt * 23 + 7) * 0.42),
        sBase * (0.85 + seededRand(seed, bSalt * 23 + 8) * 0.34)
      );
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const palCol =
        boulderPaletteColors[
          Math.floor(seededRand(seed, bSalt * 23 + 9) * boulderPaletteColors.length)
        ];
      const shadeJitter = 0.90 + seededRand(seed, bSalt * 23 + 10) * 0.20;
      tmpColor.copy(palCol).multiplyScalar(shadeJitter);

      const variantSlot = seededRand(seed, bSalt * 23 + 11) < 0.52 ? 'midSlope:boulder0' : 'midSlope:boulder1';
      pushLocal(variantSlot, bx, bz);
      midSlopeBoulderCount++;
      return true;
    };

    const usesConiferGroveClumping =
      biomeId === 'alpine' || biomeId === 'nordic' || isWesternMontane;

    const tryPlaceTree = (
      tx: number,
      tz: number,
      salt: number,
      forcedVariant: TreeVariantId | null = null,
      isIrrigatedYard = false
    ): boolean => {
      // Gate natural conifer candidates with low-frequency world-space grove noise (~92m wavelength)
      // so conifers clump into realistic dense alpine groves separated by open sunlit meadows
      // without inflating total conifer instance count.
      const isNaturalConiferPass =
        !isIrrigatedYard &&
        (forcedVariant === null
          ? usesConiferGroveClumping
          : forcedVariant === 'pine' || forcedVariant === 'snowPine');

      let primaryAgeMult = 1.0;
      let primaryDedupeM = 9.0;
      let groveDensity = 0.5;
      if (isNaturalConiferPass) {
        const grove = sampleAlpineGroveField(tx, tz, seed);
        groveDensity = grove.density;
        // Steep gating: strongly suppress isolated pin-cushion scatter in open meadows
        const acceptProb = grove.density < 0.08 ? 0.06 : 0.24 + grove.density * 0.76;
        if (seededRand(seed, salt * 41 + 9) > acceptProb) {
          return false;
        }
        primaryAgeMult = grove.heightMultiplier;
        primaryDedupeM = Math.max(4.8, 9.0 * grove.spacingScale);
      }

      const primaryVariant = placeSingleTree(
        tx,
        tz,
        salt,
        forcedVariant,
        primaryAgeMult,
        primaryDedupeM,
        MIN_CLEAR_TREE_M,
        isIrrigatedYard
      );
      if (!primaryVariant) return false;

      // Spawn multi-age companion trees: tighter denser clusters inside conifer grove cores,
      // tapering down to smaller saplings along grove fringes
      const isConiferPlaced = primaryVariant === 'pine' || primaryVariant === 'snowPine';
      const companionRoll = seededRand(seed, salt * 23 + 1);
      let companionCount: number;
      if (isNaturalConiferPass && isConiferPlaced) {
        companionCount =
          groveDensity >= 0.62
            ? companionRoll < 0.55
              ? 4
              : 3
            : groveDensity >= 0.28
              ? companionRoll < 0.50
                ? 3
                : 2
              : companionRoll < 0.65
                ? 1
                : 0;
      } else {
        companionCount = companionRoll < 0.35 ? 2 : companionRoll < 0.82 ? 1 : 0;
      }

      for (let c = 0; c < companionCount && treeCount < PER_SEG_MAX_TREES; c++) {
        const cSalt = salt * 31 + c * 7 + 3;
        const cAng = seededRand(seed, cSalt + 1) * Math.PI * 2;
        const cDist =
          isNaturalConiferPass && isConiferPlaced
            ? 2.8 + seededRand(seed, cSalt + 2) * (groveDensity >= 0.55 ? 6.8 : 4.5)
            : 2.5 + seededRand(seed, cSalt + 2) * 4.0;
        const cx = tx + Math.cos(cAng) * cDist;
        const cz = tz + Math.sin(cAng) * cDist;
        let compScale = 0.55 + seededRand(seed, cSalt + 3) * 0.25;
        if (isNaturalConiferPass && isConiferPlaced) {
          const cGrove = sampleAlpineGroveField(cx, cz, seed);
          // Mature interior trees stay taller; perimeter saplings feather softly into the meadow
          const edgeFrac = c / Math.max(1, companionCount);
          const saplingTaper = 0.95 - edgeFrac * 0.32;
          compScale = clamp(
            cGrove.heightMultiplier * saplingTaper * (0.86 + seededRand(seed, cSalt + 4) * 0.24),
            0.48,
            1.26
          );
        }
        placeSingleTree(
          cx,
          cz,
          cSalt,
          primaryVariant,
          compScale,
          2.4,
          MIN_CLEAR_TREE_M,
          isIrrigatedYard
        );
      }

      // Tuck 1-2 alpine scrub mounds around natural conifer grove edges
      if (isNaturalConiferPass && isConiferPlaced && midSlopeScrubCount < PER_SEG_MAX_SCRUB) {
        const bushCount = groveDensity >= 0.35 ? 2 : 1;
        for (let b = 0; b < bushCount; b++) {
          const bSalt = salt * 43 + b * 11 + 5;
          const bAng = seededRand(seed, bSalt + 1) * Math.PI * 2;
          const bDist = 3.2 + seededRand(seed, bSalt + 2) * 5.2;
          addMidSlopeScrubAt(tx + Math.cos(bAng) * bDist, tz + Math.sin(bAng) * bDist, bSalt, 11.0, 200.0);
        }
      }

      return true;
    };

    // =========================================================================
    // 1. Band B: Real OSM Footprints + 3-Band Regional Urban Streetwall / Blocks / Skyline Towers
    // =========================================================================
    const segBuildings = this.osmBuildingsBySeg.get(segIdx);
    if (segBuildings && segBuildings.length > 0) {
      for (let i = 0; i < segBuildings.length && buildingCount < PER_SEG_MAX_BUILDINGS; i++) {
        const b = segBuildings[i];
        const bHit = spline.queryNearestRoad(b.x, b.z, this.tmpRoadHit);
        const bMetro = bHit ? osmData.sampleMetroIntensityAtDistance(bHit.distAlongCourseM) : 0;
        let resolvedH = clamp(
          this.enhancedSceneryV1 ? b.heightM : (b.legacyHeightM ?? b.heightM),
          4.5,
          140.0
        );
        // Only lift untagged low-rise OSM footprints to mid-rise Haussmann height inside true major cities
        if (resolvedH <= 9.5 && b.hasExplicitHeight !== true && bMetro >= 0.52) {
          const liftRoll = seededRand(seed, segIdx * 4099 + i * 7 + 3);
          if (liftRoll < 0.68) {
            resolvedH =
              regionalPalette.streetwallHeightMinM +
              seededRand(seed, segIdx * 4099 + i * 7 + 5) *
                (regionalPalette.streetwallHeightMaxM - regionalPalette.streetwallHeightMinM);
          }
        }
        addBuildingAt(
          b.x,
          b.z,
          clamp(b.widthM, 6.0, 34.0),
          clamp(b.depthM, 5.5, 28.0),
          resolvedH,
          b.yawRad,
          segIdx * 2000 + i + 101
        );
      }
    }

    // 1B. Dense 3-Band Regional Urban Infill (major cities get grand Haussmann/commercial boulevards + distant
    // flat-top skyline towers; smaller towns like Oudenaarde get intimate close-set 2–3.5 story rowhouses)
    let dUrban = Math.ceil(Math.max(-40, segStartM) / 12) * 12;
    while (
      (isLastSeg ? dUrban <= segEndM : dUrban < segEndM) &&
      buildingCount < PER_SEG_MAX_BUILDINGS
    ) {
      const urbanU = osmData.sampleUrbanIntensityAtDistance(dUrban);
      const metroU = osmData.sampleMetroIntensityAtDistance(dUrban);
      const isMajorCity = metroU >= 0.52;
      const stepAdv = isMajorCity ? 17 : 12;

      if (this.isOnBridgeSpan(dUrban)) {
        dUrban += stepAdv;
        continue;
      }

      if (urbanU >= 0.30) {
        const stepIdx = Math.round(dUrban) + 20000;
        for (let sIdx = 0; sIdx < 2 && buildingCount < PER_SEG_MAX_BUILDINGS; sIdx++) {
          const side: -1 | 1 = sIdx === 0 ? -1 : 1;
          const bSalt = stepIdx * 29 + sIdx * 13;
          const frontChance = isMajorCity ? 0.94 : urbanU >= 0.55 ? 0.90 : 0.72;
          if (seededRand(seed, bSalt + 1) > frontChance) continue;

          const wM = isMajorCity
            ? 13.5 + seededRand(seed, bSalt + 2) * 5.2
            : 8.4 + seededRand(seed, bSalt + 2) * 3.2;
          const dM = isMajorCity
            ? 11.0 + seededRand(seed, bSalt + 3) * 4.0
            : 7.4 + seededRand(seed, bSalt + 3) * 2.6;
          const hM = isMajorCity
            ? regionalPalette.streetwallHeightMinM +
              seededRand(seed, bSalt + 4) *
                (regionalPalette.streetwallHeightMaxM - regionalPalette.streetwallHeightMinM)
            : 6.8 + seededRand(seed, bSalt + 4) * 5.2;

          // Major cities step back behind wide ~4.4m sidewalks + boulevard trees;
          // small towns sit right up against the narrow ~2.25m sidewalk edge.
          const latAbs = isMajorCity
            ? 18.2 + dM * 0.45 + (seededRand(seed, bSalt + 5) - 0.5) * 2.2
            : 6.05 + dM * 0.5 + seededRand(seed, bSalt + 5) * 1.1;
          spline.sampleRoadFrame(dUrban, side * latAbs, frame);
          // Point +Z (front facade/dormers) directly toward the cyclists
          const faceRoadYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
          const frontArch: UrbanArchetypeId = isMajorCity
            ? seededRand(seed, bSalt + 6) < 0.80
              ? 'haussmann'
              : 'commercial'
            : seededRand(seed, bSalt + 6) < 0.72
              ? 'townhouse'
              : 'gable';

          addBuildingAt(
            frame.position.x,
            frame.position.z,
            wM,
            dM,
            hM,
            faceRoadYaw,
            bSalt + 5000,
            frontArch,
            false
          );
        }
      }

      dUrban += stepAdv;
    }

    // Band 2: Secondary Urban Blocks (deep mid-rise blocks in major cities vs intimate 2–3 story town blocks)
    const midBlockStepM = 25;
    const firstMidBlockD = Math.ceil(Math.max(-20, segStartM) / midBlockStepM) * midBlockStepM;
    for (
      let d = firstMidBlockD;
      (isLastSeg ? d <= segEndM : d < segEndM) && buildingCount < PER_SEG_MAX_BUILDINGS;
      d += midBlockStepM
    ) {
      const urbanU = osmData.sampleUrbanIntensityAtDistance(d);
      if (urbanU < 0.42) continue;
      const metroU = osmData.sampleMetroIntensityAtDistance(d);
      const isMajorCity = metroU >= 0.52;
      const stepIdx = Math.round(d / midBlockStepM) + 40000;
      const rowLats = isMajorCity
        ? urbanU >= 0.70
          ? [44, 76, 114]
          : [42, 74]
        : [24, 48];

      for (let sIdx = 0; sIdx < 2 && buildingCount < PER_SEG_MAX_BUILDINGS; sIdx++) {
        const side: -1 | 1 = sIdx === 0 ? -1 : 1;
        for (let rIdx = 0; rIdx < rowLats.length && buildingCount < PER_SEG_MAX_BUILDINGS; rIdx++) {
          const bSalt = stepIdx * 43 + sIdx * 17 + rIdx * 7;
          const blockChance = isMajorCity
            ? urbanU >= 0.68
              ? 0.84
              : 0.56
            : urbanU >= 0.62
              ? 0.72
              : 0.46;
          if (seededRand(seed, bSalt + 1) > blockChance) continue;

          const latJitter = isMajorCity ? 16.0 : 9.0;
          const latAbs = rowLats[rIdx] + (seededRand(seed, bSalt + 2) - 0.5) * latJitter;
          const jitterD = d + (seededRand(seed, bSalt + 3) - 0.5) * 14.0;
          spline.sampleRoadFrame(jitterD, side * latAbs, frame);

          const isCloseTower =
            isMajorCity &&
            metroU >= 0.60 &&
            rIdx >= 1 &&
            seededRand(seed, bSalt + 4) < regionalPalette.closeTowerShare;
          const closeTowerArch: UrbanArchetypeId =
            seededRand(seed, bSalt + 10) < 0.52 ? 'tower' : 'towerBroad';

          const wM = isCloseTower
            ? closeTowerArch === 'towerBroad'
              ? 20.0 + seededRand(seed, bSalt + 5) * 11.0
              : 16.0 + seededRand(seed, bSalt + 5) * 9.0
            : isMajorCity
              ? 13.5 + seededRand(seed, bSalt + 5) * 9.0
              : 8.4 + seededRand(seed, bSalt + 5) * 4.2;
          const dM = isCloseTower
            ? 14.5 + seededRand(seed, bSalt + 6) * 8.5
            : isMajorCity
              ? 12.0 + seededRand(seed, bSalt + 6) * 7.5
              : 7.4 + seededRand(seed, bSalt + 6) * 3.2;
          const hM = isCloseTower
            ? regionalPalette.towerHeightMinM * 0.82 +
              seededRand(seed, bSalt + 7) * 28.0
            : isMajorCity
              ? 16.5 + seededRand(seed, bSalt + 7) * 19.0
              : 6.6 + seededRand(seed, bSalt + 7) * 4.8;

          const baseYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
          const rot90 = seededRand(seed, bSalt + 8) < 0.32 ? Math.PI * 0.5 : 0;
          const arch: UrbanArchetypeId = isCloseTower
            ? closeTowerArch
            : isMajorCity
              ? seededRand(seed, bSalt + 9) < 0.55
                ? 'haussmann'
                : 'commercial'
              : seededRand(seed, bSalt + 9) < 0.68
                ? 'townhouse'
                : 'gable';

          addBuildingAt(
            frame.position.x,
            frame.position.z,
            wM,
            dM,
            hM,
            baseYaw + rot90,
            bSalt + 12000,
            arch,
            false
          );
        }
      }
    }

    // Band 3: Distant Flat-Top Skyline Towers (104m..266m lateral) STRICTLY in major metropolises / tall OSM districts
    const skylineStepM = 46;
    const firstSkylineD = Math.ceil(Math.max(0, segStartM) / skylineStepM) * skylineStepM;
    for (
      let d = firstSkylineD;
      (isLastSeg ? d <= segEndM : d < segEndM) && buildingCount < PER_SEG_MAX_BUILDINGS;
      d += skylineStepM
    ) {
      const metroU = osmData.sampleMetroIntensityAtDistance(d);
      if (metroU < 0.55) continue;
      const localMaxH = osmData.sampleUrbanMaxHeightAtDistance(d);
      const stepIdx = Math.round(d / skylineStepM) + 60000;
      // Cluster skyline districts organically so towers form realistic business-district silhouettes
      const districtWave = 0.5 + 0.5 * Math.sin(d * 0.0028 + (seed % 97));
      const towersPerSide = districtWave > 0.35 ? 2 : 1;

      for (let sIdx = 0; sIdx < 2 && buildingCount < PER_SEG_MAX_BUILDINGS; sIdx++) {
        const side: -1 | 1 = sIdx === 0 ? -1 : 1;
        for (let tIdx = 0; tIdx < towersPerSide && buildingCount < PER_SEG_MAX_BUILDINGS; tIdx++) {
          const bSalt = stepIdx * 53 + sIdx * 19 + tIdx * 11;
          if (seededRand(seed, bSalt + 1) > 0.78) continue;

          const latAbs = 104 + tIdx * 78 + seededRand(seed, bSalt + 2) * 84;
          const jitterD = d + (seededRand(seed, bSalt + 3) - 0.5) * 34.0;
          spline.sampleRoadFrame(jitterD, side * latAbs, frame);

          const towerArch: UrbanArchetypeId =
            seededRand(seed, bSalt + 8) < 0.52 ? 'tower' : 'towerBroad';
          const wM =
            towerArch === 'towerBroad'
              ? 22.0 + seededRand(seed, bSalt + 4) * 14.0
              : 16.0 + seededRand(seed, bSalt + 4) * 11.0;
          const dM =
            towerArch === 'towerBroad'
              ? 15.0 + seededRand(seed, bSalt + 5) * 10.0
              : 15.0 + seededRand(seed, bSalt + 5) * 11.0;
          const minTowerH = Math.max(46, regionalPalette.towerHeightMinM);
          const maxTowerH = Math.min(138, Math.max(regionalPalette.towerHeightMaxM, localMaxH * 1.05));
          const hM = minTowerH + seededRand(seed, bSalt + 6) * Math.max(12, maxTowerH - minTowerH);
          // Orthogonal city-grid alignment (0° or 90°) so repeated rectangular slabs look clean & natural
          const rot90 = seededRand(seed, bSalt + 7) < 0.5 ? Math.PI * 0.5 : 0;
          const towerYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z) + rot90;

          addBuildingAt(
            frame.position.x,
            frame.position.z,
            wM,
            dM,
            hM,
            towerYaw,
            bSalt + 24000,
            towerArch,
            false
          );
        }
      }
    }

    // 1C. Sparse Farmland Hero Farmhouses/Barns + Silos (hidden on Low preset) and Non-Farmland Offline Cottages
    {
      const osmEmpty = osmData.buildings.length === 0;
      const lastRuralMaxD = Math.min(
        spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM - 140,
        segEndM
      );

      // 1C-a. Sparse weathered barns/farmhouses (+ optional companion silo) set back 25m..60m in farmland
      const farmBarnStep = 480;
      const firstFarmBarnD =
        Math.ceil(Math.max(spline.hasWrappedLeadIn ? 0 : 140, segStartM) / farmBarnStep) * farmBarnStep;
      for (
        let d = firstFarmBarnD;
        (isLastSeg ? d <= lastRuralMaxD : d < segEndM && d <= lastRuralMaxD) &&
        buildingCount < PER_SEG_MAX_BUILDINGS;
        d += farmBarnStep
      ) {
        if (this.isOnBridgeSpan(d)) continue;
        if (osmData.sampleUrbanIntensityAtDistance(d) >= 0.28) continue;
        const farmU = osmData.sampleFarmlandIntensityAtDistance(d);
        if (farmU < 0.35) continue;
        const stepSalt = Math.round(d);
        if (seededRand(seed, stepSalt + 911) < 0.15) continue;

        const primarySide: -1 | 1 = seededRand(seed, stepSalt + 912) < 0.5 ? -1 : 1;
        const latAbs = 25 + seededRand(seed, stepSalt + 913) * 35;
        spline.sampleRoadFrame(d, primarySide * latAbs, frame);
        let fx = frame.position.x;
        let fz = frame.position.z;
        if (!osmData.isFarmlandAt(fx, fz)) {
          spline.sampleRoadFrame(d, -primarySide * latAbs, frame);
          fx = frame.position.x;
          fz = frame.position.z;
        }
        if (
          !osmData.isFarmlandAt(fx, fz) ||
          osmData.isForestAt(fx, fz) ||
          osmData.isParkAt(fx, fz) ||
          osmData.isTownAt(fx, fz) ||
          this.isWaterAtXZ(fx, fz, 12.0) ||
          overlapsExistingBuilding(fx, fz, 26)
        ) {
          continue;
        }

        const roadYaw =
          Math.atan2(frame.tangent.x, frame.tangent.z) +
          (seededRand(seed, stepSalt + 914) - 0.5) * 0.24;
        const w = 9.2 + seededRand(seed, stepSalt + 915) * 5.2;
        const dep = 7.2 + seededRand(seed, stepSalt + 916) * 4.0;
        const h = 5.6 + seededRand(seed, stepSalt + 917) * 3.2;
        const placed = addBuildingAt(
          fx,
          fz,
          w,
          dep,
          h,
          roadYaw,
          stepSalt + 9000,
          'gable',
          true,
          FARM_BARN_WALL_PALETTE,
          FARM_BARN_ROOF_PALETTE,
          'farmHero:'
        );
        if (
          placed &&
          propCount < PER_SEG_MAX_PROPS &&
          seededRand(seed, stepSalt + 918) < 0.55
        ) {
          const siloOffset = w * 0.5 + 2.4;
          const siloSideSign = seededRand(seed, stepSalt + 919) < 0.5 ? -1 : 1;
          const cosY = Math.cos(roadYaw);
          const sinY = Math.sin(roadYaw);
          const sx = fx + cosY * siloOffset * siloSideSign;
          const sz = fz - sinY * siloOffset * siloSideSign;
          if (
            !this.isWaterAtXZ(sx, sz, 6.0) &&
            osmData.isFarmlandAt(sx, sz) &&
            addPropAt(
              'farmHero:prop:farmSilo',
              sx,
              sz,
              roadYaw,
              0.88 + seededRand(seed, stepSalt + 920) * 0.28,
              20.0,
              whiteColor
            )
          ) {
            propCount++;
          }
        }
      }

      // 1C-b. Offline rural cottages outside farmland (when no OSM buildings exist)
      if (osmEmpty) {
        const ruralStep = 360;
        const firstRuralD =
          Math.ceil(Math.max(spline.hasWrappedLeadIn ? 0 : 140, segStartM) / ruralStep) * ruralStep;
        for (
          let d = firstRuralD;
          (isLastSeg ? d <= lastRuralMaxD : d < segEndM && d <= lastRuralMaxD) &&
          buildingCount < PER_SEG_MAX_BUILDINGS;
          d += ruralStep
        ) {
          if (this.isOnBridgeSpan(d)) continue;
          if (osmData.sampleUrbanIntensityAtDistance(d) >= 0.28) continue;
          if (osmData.sampleFarmlandIntensityAtDistance(d) >= 0.35) continue;
          if (seededRand(seed, Math.round(d) + 911) < 0.38) continue;

          const side = seededRand(seed, Math.round(d) + 912) < 0.5 ? -1 : 1;
          const latDist = side * (18 + seededRand(seed, Math.round(d) + 913) * 42);
          spline.sampleRoadFrame(d, latDist, frame);
          const fx = frame.position.x;
          const fz = frame.position.z;
          if (osmData.isFarmlandAt(fx, fz) || this.isWaterAtXZ(fx, fz, 12.0)) continue;
          const roadYaw =
            Math.atan2(frame.right.x, frame.right.z) +
            (seededRand(seed, Math.round(d) + 914) - 0.5) * 0.42;
          const w = 8.2 + seededRand(seed, Math.round(d) + 915) * 5.2;
          const dep = 6.8 + seededRand(seed, Math.round(d) + 916) * 4.2;
          const h = 5.4 + seededRand(seed, Math.round(d) + 917) * 3.6;
          addBuildingAt(fx, fz, w, dep, h, roadYaw, Math.round(d) + 9000, 'gable');
        }
      }
    }

    // 1D. Irrigated Building-Edge & Rural Yard Shade Trees in Arid/Semi-Arid Climates
    // Clusters watered broadleaf/evergreen shade trees snugly around homes, ranches & town buildings.
    {
      let segMidAridityI = spec.isArid ? 9.5 : 32;
      if (this.activeClimateProfile) {
        const segMidDistM = clamp((segStartM + segEndM) * 0.5, 0, Math.max(1, totalDistM));
        sampleRouteClimateAt(
          this.activeClimateProfile,
          clamp(segMidDistM / Math.max(1, totalDistM), 0, 1),
          this.tmpClimate
        );
        segMidAridityI = this.tmpClimate.aridityIndex;
      }
      if ((isAridOrSemiAridClimate(segMidAridityI) || spec.isArid) && placedBldgX.length > 0) {
        const yardOffsets = [
          { dx: 0, dz: 0 },
          { dx: 0, dz: 0 },
          { dx: 0, dz: 0 },
        ];
        for (let bIdx = 0; bIdx < placedBldgX.length && treeCount < PER_SEG_MAX_TREES; bIdx++) {
          if (placedBldgH[bIdx] >= 25.0) continue;
          const bSalt = segIdx * 9001 + bIdx * 37;
          const yardCount = computeBuildingYardTreeOffsets(
            placedBldgW[bIdx],
            placedBldgD[bIdx],
            placedBldgYaw[bIdx],
            seed,
            bSalt,
            yardOffsets
          );
          for (let yk = 0; yk < yardCount && treeCount < PER_SEG_MAX_TREES; yk++) {
            const tSalt = bSalt + 101 + yk * 13;
            const tx = placedBldgX[bIdx] + yardOffsets[yk].dx;
            const tz = placedBldgZ[bIdx] + yardOffsets[yk].dz;
            const hit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
            if (
              hit &&
              this.isInBarrierChute(hit.distAlongCourseM) &&
              hit.distToCenterM < MIN_CLEAR_TREE_M + 1.5
            ) {
              continue;
            }
            if (
              osmData.isFarmlandAt(tx, tz) &&
              !osmData.isForestAt(tx, tz) &&
              !osmData.isParkAt(tx, tz) &&
              (!hit || hit.distToCenterM > FARMLAND_ROADSIDE_CORRIDOR_MAX_M)
            ) {
              continue;
            }
            const shadeVariant: TreeVariantId = seededRand(seed, tSalt + 1) < 0.75 ? 'deciduous' : 'pine';
            const shadeScale = 0.78 + seededRand(seed, tSalt + 2) * 0.34;
            placeSingleTree(
              tx,
              tz,
              tSalt,
              shadeVariant,
              shadeScale,
              3.6,
              MIN_CLEAR_TREE_M,
              true,
              true
            );
          }
        }
      }
    }

    // 1E. Sparse Low-Poly Agricultural Tractors in Open Farmland Interiors (hidden on Low preset)
    {
      const tractorStep = 600;
      const firstTractorD =
        Math.ceil(Math.max(spline.hasWrappedLeadIn ? 0 : 180, segStartM) / tractorStep) *
        tractorStep;
      const maxTractorD = Math.min(
        spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM - 140,
        segEndM
      );
      for (
        let d = firstTractorD;
        (isLastSeg ? d <= maxTractorD : d < segEndM && d <= maxTractorD) &&
        propCount < PER_SEG_MAX_PROPS;
        d += tractorStep
      ) {
        if (this.isOnBridgeSpan(d)) continue;
        if (osmData.sampleUrbanIntensityAtDistance(d) >= 0.25) continue;
        if (osmData.sampleFarmlandIntensityAtDistance(d) < 0.30) continue;
        const tSalt = Math.round(d) + 1900;
        if (seededRand(seed, tSalt + 1) > 0.85) continue;

        const primarySide: -1 | 1 = seededRand(seed, tSalt + 2) < 0.5 ? -1 : 1;
        const latAbs = 26 + seededRand(seed, tSalt + 3) * 56;
        spline.sampleRoadFrame(d, primarySide * latAbs, frame);
        let tx = frame.position.x;
        let tz = frame.position.z;
        if (!osmData.isFarmlandAt(tx, tz)) {
          spline.sampleRoadFrame(d, -primarySide * latAbs, frame);
          tx = frame.position.x;
          tz = frame.position.z;
        }
        if (
          !osmData.isFarmlandAt(tx, tz) ||
          osmData.isForestAt(tx, tz) ||
          osmData.isParkAt(tx, tz) ||
          osmData.isTownAt(tx, tz) ||
          this.isWaterAtXZ(tx, tz, 6.0) ||
          overlapsExistingBuilding(tx, tz, 8.0) ||
          spline.isNearCrossingOrTurnaroundBulb(tx, tz, 18.0)
        ) {
          continue;
        }

        const tHit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
        if (tHit && tHit.distToCenterM < 22.0) continue;
        if (spline.isPointInSwitchbackDropZone(tx, tz, tHit, 28.0)) continue;
        const groundY = terrain.sampleVisualGroundHeight(tx, tz, tHit);
        if (!Number.isFinite(groundY) || this.isWaterAt(tx, tz, groundY, 6.0)) continue;
        if (estimateTerrainSlopeDeg(tx, tz, terrain) > 12.0) continue;

        const baseYaw = Math.atan2(frame.tangent.x, frame.tangent.z);
        const rot90 = seededRand(seed, tSalt + 4) < 0.5 ? 0 : Math.PI * 0.5;
        const tYaw = baseYaw + rot90 + (seededRand(seed, tSalt + 5) - 0.5) * 0.16;
        const tScale = 0.95 + seededRand(seed, tSalt + 6) * 0.15;
        const tractorHex =
          FARM_TRACTOR_PALETTE[
            Math.floor(seededRand(seed, tSalt + 7) * FARM_TRACTOR_PALETTE.length)
          ];

        tmpPos.set(tx, groundY, tz);
        tmpQuat.setFromAxisAngle(UP_Y, tYaw);
        tmpScale.set(tScale, tScale, tScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        tmpColor.setHex(tractorHex);
        pushLocal('farmHero:prop:tractor', tx, tz);
        propCount++;
      }
    }

    // =========================================================================
    // 2. Band C1: Sponsor/Open Barriers & Clustered Chute Crowds FIRST
    // =========================================================================
    const barrierPalette = this.activeBarrierPalette;
    for (let c = 0; c < this.barrierChutes.length; c++) {
      const chute = this.barrierChutes[c];
      if (chute.endM < segStartM || chute.startM > segEndM) continue;
      const isOpenChute = chute.kind === 'sprint_kom';
      const barrierSlot = isOpenChute ? 'prop:barrierOpen' : 'prop:barrier';
      const len = chute.endM - chute.startM;
      const barrierStep = len > 400 ? 2.6 : 2.4;
      const firstStep = Math.max(0, Math.ceil((segStartM - chute.startM) / barrierStep));

      for (let k = firstStep; ; k++) {
        const d = chute.startM + k * barrierStep;
        if (d > chute.endM || (isLastSeg ? d > segEndM : d >= segEndM)) break;
        const onBridge = this.isOnBridgeSpan(d);
        spline.sampleRoadFrame(d, 0, frame);
        const forwardYaw = Math.atan2(frame.tangent.x, frame.tangent.z);

        for (let sIdx = 0; sIdx < 2; sIdx++) {
          const side: -1 | 1 = sIdx === 0 ? -1 : 1;
          const itemSeed = (c + 1) * 100000 + k * 2 + sIdx;
          const sb = spline.sampleSwitchbackSideAtDistance(d, side, this.tmpSwitchback);
          const onRetainingWall = sb.hasRetainingWall;
          const facingUpperWall = !onRetainingWall && (sb.hasUpperRoad || sb.clearanceM < 18.0);

          // Skip barriers on top of a stone retaining-wall parapet (the parapet is the barrier)
          // and on tight lower-switchback inner shoulders facing an upper battered retaining wall.
          const tightFacingWall = facingUpperWall && sb.clearanceM < 12.0;
          if (!onRetainingWall && !tightFacingWall && propCount < PER_SEG_MAX_PROPS) {
            const bx = frame.position.x + frame.right.x * (side * 4.4);
            const bz = frame.position.z + frame.right.z * (side * 4.4);
            if (isOpenChute) {
              tmpColor.copy(whiteColor);
            } else {
              tmpColor.setHex(barrierPalette[itemSeed % barrierPalette.length]);
            }
            if (
              addPropAt(
                barrierSlot,
                bx,
                bz,
                forwardYaw,
                1.0,
                MIN_CLEAR_BARRIER_M,
                tmpColor,
                onBridge ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined,
                onBridge
              )
            ) {
              propCount++;
            }
          }

          if (!onBridge && spectatorCount < PER_SEG_MAX_SPECTATORS && !tightFacingWall) {
            const nearFinishOrApex =
              (chute.kind === 'finish' && d > totalDistM - 450) ||
              (isOpenChute && d > chute.endM - 48) ||
              (chute.kind === 'start' && d < 65);
            const clusterWave = seededRand(seed, Math.floor(k / 2) * 19 + sIdx * 7 + (c + 1) * 31);
            const pocketChance = nearFinishOrApex ? 0.88 : isOpenChute ? 0.68 : 0.66;
            if (clusterWave < pocketChance) {
              const frontCount =
                nearFinishOrApex && seededRand(seed, itemSeed * 11 + 1) < 0.48
                  ? 3
                  : seededRand(seed, itemSeed * 11 + 2) < 0.62
                    ? 2
                    : 1;
              const overrideY = onRetainingWall ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined;
              const minClear1 = onRetainingWall ? 3.95 : MIN_CLEAR_SPECTATOR_M;
              const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);

              for (let p = 0; p < frontCount && spectatorCount < PER_SEG_MAX_SPECTATORS; p++) {
                const pSalt = itemSeed * 37 + p * 13;
                const du =
                  frontCount === 1
                    ? (seededRand(seed, pSalt + 1) - 0.5) * 0.9
                    : (p - (frontCount - 1) * 0.5) * 0.66 + (seededRand(seed, pSalt + 1) - 0.5) * 0.18;
                const posePick = seededRand(seed, pSalt + 2);
                const poseKey: 'prop:spectatorLean' | 'prop:spectatorPhone' | 'prop:spectator' =
                  !onRetainingWall && posePick < 0.45
                    ? 'prop:spectatorLean'
                    : posePick < 0.77
                      ? 'prop:spectatorPhone'
                      : 'prop:spectator';
                const latAbs = onRetainingWall
                  ? 4.08 + (seededRand(seed, pSalt + 3) - 0.5) * 0.14
                  : poseKey === 'prop:spectatorLean'
                    ? 4.74 + seededRand(seed, pSalt + 3) * 0.14
                    : 4.82 + seededRand(seed, pSalt + 3) * 0.24;
                const sx = frame.position.x + frame.tangent.x * du + frame.right.x * (side * latAbs);
                const sz = frame.position.z + frame.tangent.z * du + frame.right.z * (side * latAbs);
                const jacketHex =
                  SPECTATOR_WARDROBE_COLORS[
                    Math.floor(seededRand(seed, pSalt + 4) * SPECTATOR_WARDROBE_COLORS.length)
                  ];
                tmpColor.setHex(jacketHex);
                const sScale = 0.93 + seededRand(seed, pSalt + 5) * 0.15;
                const yawJitter = (seededRand(seed, pSalt + 6) - 0.5) * 0.38;
                if (
                  addPropAt(
                    poseKey,
                    sx,
                    sz,
                    faceYaw + yawJitter,
                    sScale,
                    minClear1,
                    tmpColor,
                    overrideY
                  )
                ) {
                  spectatorCount++;
                }
              }

              if (
                !onRetainingWall &&
                frontCount >= 2 &&
                spectatorCount < PER_SEG_MAX_SPECTATORS &&
                (nearFinishOrApex || seededRand(seed, itemSeed * 11 + 8) < 0.30)
              ) {
                const rearCount = nearFinishOrApex && seededRand(seed, itemSeed * 11 + 9) < 0.40 ? 2 : 1;
                for (let r = 0; r < rearCount && spectatorCount < PER_SEG_MAX_SPECTATORS; r++) {
                  const rSalt = itemSeed * 53 + r * 17 + 7;
                  const du =
                    (r - (rearCount - 1) * 0.5) * 0.72 + (seededRand(seed, rSalt + 1) - 0.5) * 0.45;
                  const latAbs = 5.36 + seededRand(seed, rSalt + 2) * 0.42;
                  const sx2 = frame.position.x + frame.tangent.x * du + frame.right.x * (side * latAbs);
                  const sz2 = frame.position.z + frame.tangent.z * du + frame.right.z * (side * latAbs);
                  const rearPose: 'prop:spectatorPhone' | 'prop:spectator' =
                    seededRand(seed, rSalt + 3) < 0.58 ? 'prop:spectatorPhone' : 'prop:spectator';
                  const jacketHex2 =
                    SPECTATOR_WARDROBE_COLORS[
                      Math.floor(seededRand(seed, rSalt + 4) * SPECTATOR_WARDROBE_COLORS.length)
                    ];
                  tmpColor.setHex(jacketHex2);
                  const sScale2 = 0.94 + seededRand(seed, rSalt + 5) * 0.14;
                  if (
                    addPropAt(
                      rearPose,
                      sx2,
                      sz2,
                      faceYaw + (seededRand(seed, rSalt + 6) - 0.5) * 0.42,
                      sScale2,
                      MIN_CLEAR_SPECTATOR_M,
                      tmpColor
                    )
                  ) {
                    spectatorCount++;
                  }
                }
              }
            }
          }
        }
      }
    }

    // =========================================================================
    // 3. Band C2 & C3: Major-City Boulevard Trees, Streetlights & Spectators in Segment
    // =========================================================================
    const blvdStep = 19;
    const firstBlvdD = Math.ceil(Math.max(-20, segStartM) / blvdStep) * blvdStep;
    for (
      let d = firstBlvdD;
      (isLastSeg ? d <= segEndM : d < segEndM) && treeCount < PER_SEG_MAX_TREES;
      d += blvdStep
    ) {
      if (this.isOnBridgeSpan(d)) continue;
      // Rhythmic boulevard sidewalk trees ONLY on wide major-city avenues (narrow small-town sidewalks stay tree-free)
      const metroU = osmData.sampleMetroIntensityAtDistance(d);
      if (metroU < 0.52) continue;
      if (this.isInBarrierChute(d)) continue;
      const urbanU = osmData.sampleUrbanIntensityAtDistance(d);
      const stepIdx = Math.round(d / blvdStep) + 70000;
      const isGrandBoulevard = metroU >= 0.68 || urbanU >= 0.65;
      for (let sIdx = 0; sIdx < 2 && treeCount < PER_SEG_MAX_TREES; sIdx++) {
        const side: -1 | 1 = sIdx === 0 ? -1 : 1;
        const salt = stepIdx * 17 + sIdx * 7;
        if (!isGrandBoulevard && seededRand(seed, salt + 1) > 0.68) continue;
        if (spline.hasSwitchbackDropZoneAtDistance(d, side, 22.0)) continue;
        const latAbs = 8.4 + (seededRand(seed, salt + 2) - 0.5) * 0.8;
        spline.sampleRoadFrame(d, side * latAbs, frame);
        const ageScale = 0.86 + seededRand(seed, salt + 3) * 0.22;
        const blvdVariant: TreeVariantId =
          biomeId === 'mediterranean' || biomeId === 'tuscany'
            ? seededRand(seed, salt + 4) < 0.65
              ? 'deciduous'
              : 'umbrella'
            : 'deciduous';
        placeSingleTree(
          frame.position.x,
          frame.position.z,
          salt + 31,
          blvdVariant,
          ageScale,
          6.5,
          7.4,
          spec.isArid
        );
      }
    }

    const lightStep = 24;
    const firstLightD = Math.ceil(Math.max(-20, segStartM) / lightStep) * lightStep;
    for (
      let d = firstLightD;
      (isLastSeg ? d <= segEndM : d < segEndM) && propCount < PER_SEG_MAX_PROPS;
      d += lightStep
    ) {
      if (this.isOnBridgeSpan(d) || this.isInBarrierChute(d)) continue;
      const urbanU = osmData.sampleUrbanIntensityAtDistance(d);
      const metroU = osmData.sampleMetroIntensityAtDistance(d);
      spline.sampleRoadFrame(d, 0, frame);
      if (urbanU < 0.35 && !osmData.isTownAt(frame.position.x, frame.position.z)) continue;
      const side: -1 | 1 = Math.round(d / lightStep) % 2 === 0 ? 1 : -1;
      if (spline.hasSwitchbackDropZoneAtDistance(d, side, 28.0)) continue;
      const isNarrowTown = metroU < 0.52;
      const lampLat = isNarrowTown ? 4.45 : 5.65;
      const lampMinClear = isNarrowTown ? MIN_CLEAR_BARRIER_M : MIN_CLEAR_TARMAC_M;
      const sx = frame.position.x + frame.right.x * (side * lampLat);
      const sz = frame.position.z + frame.right.z * (side * lampLat);
      if (spline.isPointInSwitchbackDropZone(sx, sz, null, 28.0)) continue;
      const lampYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
      if (addPropAt('prop:streetLight', sx, sz, lampYaw, 1.0, lampMinClear, whiteColor)) {
        propCount++;
      }
    }

    const climbStep = 32;
    const firstClimbD = Math.ceil(Math.max(spline.hasWrappedLeadIn ? 0 : 160, segStartM) / climbStep) * climbStep;
    const maxClimbD = Math.min(
      spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM - 1250,
      segEndM
    );
    for (
      let d = firstClimbD;
      (isLastSeg ? d <= maxClimbD : d < segEndM && d <= maxClimbD) &&
      spectatorCount < PER_SEG_MAX_SPECTATORS;
      d += climbStep
    ) {
      if (this.isOnBridgeSpan(d) || this.isInBarrierChute(d)) continue;
      spline.sampleRoadFrame(d, 0, frame);
      const sector = getSectorAtDistance(d, course);
      const isSteep = frame.grade > 0.05 || sector.avgGradient > 0.055;
      const inTown = osmData.isTownAt(frame.position.x, frame.position.z);
      if (!isSteep && !inTown) continue;

      const pocketSeed = Math.round(d / climbStep) + 1;
      const spawnProb = isSteep ? 0.58 : 0.28;
      if (seededRand(seed, pocketSeed * 31 + 1) > spawnProb) continue;

      const clusterCount = isSteep ? 4 : 3;
      const pocketSide: -1 | 1 = seededRand(seed, pocketSeed * 31 + 3) < 0.5 ? -1 : 1;
      for (let k = 0; k < clusterCount && spectatorCount < PER_SEG_MAX_SPECTATORS; k++) {
        const sd =
          d + (k - (clusterCount - 1) * 0.5) * 0.78 + (seededRand(seed, pocketSeed * 31 + k + 2) - 0.5) * 0.24;
        if (this.isOnBridgeSpan(sd)) continue;
        spline.sampleRoadFrame(sd, 0, frame);
        let side: -1 | 1 =
          k === clusterCount - 1 && seededRand(seed, pocketSeed * 31 + k + 6) < 0.25
            ? (-pocketSide as -1 | 1)
            : pocketSide;
        let sb = spline.sampleSwitchbackSideAtDistance(sd, side, this.tmpSwitchback);

        // On lower switchback leg facing an upper retaining wall, move spectator to the solid outside shoulder
        if (!sb.hasRetainingWall && (sb.hasUpperRoad || sb.clearanceM < 12.0)) {
          const oppSide: -1 | 1 = side < 0 ? 1 : -1;
          const oppSb = spline.sampleSwitchbackSideAtDistance(sd, oppSide, this.tmpSwitchback);
          if (!oppSb.hasUpperRoad && oppSb.clearanceM >= 12.0) {
            side = oppSide;
            sb = oppSb;
          } else {
            continue;
          }
        }

        const onRetainingWall = sb.hasRetainingWall;
        const lat = onRetainingWall
          ? side * (4.08 + (seededRand(seed, pocketSeed * 31 + k + 9) - 0.5) * 0.14)
          : side * (4.68 + seededRand(seed, pocketSeed * 31 + k + 10) * 0.78);
        const sx = frame.position.x + frame.right.x * lat;
        const sz = frame.position.z + frame.right.z * lat;
        if (!onRetainingWall && spline.isPointInSwitchbackDropZone(sx, sz, null, 28.0)) continue;

        const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
        const jacketHex =
          SPECTATOR_WARDROBE_COLORS[
            Math.floor(seededRand(seed, pocketSeed * 31 + k + 14) * SPECTATOR_WARDROBE_COLORS.length)
          ];
        tmpColor.setHex(jacketHex);
        const posePick = seededRand(seed, pocketSeed * 31 + k + 22);
        const poseSlot: 'prop:spectatorPhone' | 'prop:spectator' | 'prop:spectatorLean' =
          posePick < 0.42
            ? 'prop:spectatorPhone'
            : posePick < 0.78
              ? 'prop:spectator'
              : 'prop:spectatorLean';
        const overrideY = onRetainingWall ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined;
        const minClearSpec = onRetainingWall ? 3.95 : MIN_CLEAR_SPECTATOR_M;
        if (
          addPropAt(
            poseSlot,
            sx,
            sz,
            faceYaw + (seededRand(seed, pocketSeed * 31 + k + 18) - 0.5) * 0.42,
            0.94 + seededRand(seed, pocketSeed * 31 + k + 20) * 0.14,
            minClearSpec,
            tmpColor,
            overrideY
          )
        ) {
          spectatorCount++;
        }
      }
    }

    // =========================================================================
    // 4. Band A: Constant-Density Forests & Midground Trees in Segment
    // =========================================================================
    const closeForestStepM = 24;
    const firstCloseD = Math.ceil(segStartM / closeForestStepM) * closeForestStepM;
    for (
      let d = firstCloseD;
      (isLastSeg ? d <= segEndM : d < segEndM) && treeCount < PER_SEG_MAX_TREES;
      d += closeForestStepM
    ) {
      let localAridityI = spec.isArid ? 9.5 : 32;
      if (this.activeClimateProfile) {
        sampleRouteClimateAt(
          this.activeClimateProfile,
          clamp(d / Math.max(1, totalDistM), 0, 1),
          this.tmpClimate
        );
        localAridityI = this.tmpClimate.aridityIndex;
      }
      const isAridSlice = isAridOrSemiAridClimate(localAridityI);
      const aridityTreeScale = clamp((localAridityI - 6) / 22, 0.04, 1.0);
      const stepIdx = Math.round(d / closeForestStepM) + 10000;
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const side = sIdx === 0 ? -1 : 1;
        for (let k = 0; k < 4 && treeCount < PER_SEG_MAX_TREES; k++) {
          const salt = stepIdx * 11 + sIdx * 5 + k;
          const jitterD = d + (seededRand(seed, salt * 7 + 1) - 0.5) * closeForestStepM;
          const latM = side * (10.5 + k * 15.0 + seededRand(seed, salt * 7 + 2) * 12.0);
          if (this.isOnBridgeSpan(jitterD) && Math.abs(latM) < 22.0) continue;
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;
          if (this.isWaterAtXZ(wx, wz)) continue;

          const inForest = osmData.isForestAt(wx, wz);
          const inPark = osmData.isParkAt(wx, wz);
          const inTown = osmData.isTownAt(wx, wz);
          const inFarmland = !inForest && !inPark && !inTown && osmData.isFarmlandAt(wx, wz);
          const localUrbanU = osmData.sampleUrbanIntensityAtDistance(jitterD);
          const localMetroU = osmData.sampleMetroIntensityAtDistance(jitterD);
          const inSmallTownStreetBand =
            !inPark && !inForest && (inTown || localUrbanU >= 0.34) && localMetroU < 0.52 && Math.abs(latM) < 22.0;

          if (inPark) {
            // Lush multi-age deciduous/evergreen park groves in both major cities and small towns (irrigated in arid zones)
            if (seededRand(seed, salt * 7 + 3) < 0.78) {
              const aridPark = isAridSlice || spec.isArid;
              const parkVariant: TreeVariantId | null = aridPark
                ? seededRand(seed, salt * 7 + 5) < 0.78
                  ? 'deciduous'
                  : 'pine'
                : biomeId === 'city'
                  ? 'deciduous'
                  : null;
              tryPlaceTree(wx, wz, salt, parkVariant, aridPark);
            }
          } else if (inSmallTownStreetBand) {
            // Narrow small-town streets keep sidewalks & rowhouse frontages tree-free; trees live in parks & backyards
            continue;
          } else if (inForest) {
            if (isAridSlice) {
              const hasSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
              const satCover = hasSat ? this.tmpSatSample.cover : 'unknown';
              const dryAllow = computeWildAridTreeAllowance(localAridityI, satCover, true);
              if (seededRand(seed, salt * 7 + 4) < dryAllow * 0.45) {
                placeSingleTree(
                  wx,
                  wz,
                  salt,
                  'aridTree',
                  0.68 + seededRand(seed, salt * 7 + 5) * 0.26,
                  12
                );
              }
            } else {
              tryPlaceTree(wx, wz, salt);
            }
          } else if (inTown) {
            // Courtyard & backyard irrigated shade trees tucked behind blocks
            const aridTown = isAridSlice || spec.isArid;
            const townProb = aridTown ? 0.36 : 0.24;
            if (seededRand(seed, salt * 7 + 3) < townProb) {
              const townVariant: TreeVariantId | null = aridTown
                ? seededRand(seed, salt * 7 + 5) < 0.78
                  ? 'deciduous'
                  : 'pine'
                : biomeId === 'city'
                  ? 'deciduous'
                  : null;
              tryPlaceTree(wx, wz, salt, townVariant, aridTown);
            }
          } else if (inFarmland) {
            // Keep open agricultural interiors 100% clear; allow occasional roadside corridor or rare boundary framing trees
            if (Math.abs(latM) <= FARMLAND_ROADSIDE_CORRIDOR_MAX_M && !this.isOnBridgeSpan(jitterD)) {
              if (seededRand(seed, salt * 7 + 4) < 0.12) {
                placeSingleTree(wx, wz, salt, 'deciduous', 0.90, 14);
              }
            } else if (
              osmData.isFarmlandBoundaryAt(wx, wz) &&
              seededRand(seed, salt * 7 + 4) < 0.04
            ) {
              placeSingleTree(wx, wz, salt, 'deciduous', 0.92, 18);
            }
          } else {
            const hasSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
            const satCover = hasSat ? this.tmpSatSample.cover : 'unknown';
            if (isAridSlice) {
              const wildAllow = computeWildAridTreeAllowance(localAridityI, satCover, false);
              if (wildAllow > 0 && seededRand(seed, salt * 7 + 4) < wildAllow * 0.35) {
                placeSingleTree(
                  wx,
                  wz,
                  salt,
                  'aridTree',
                  0.65 + seededRand(seed, salt * 7 + 5) * 0.25,
                  14
                );
              }
            } else {
              if (hasSat && satCover === 'bare' && localAridityI < 20) {
                continue;
              }
              const baseChance = spec.isArid
                ? k === 0
                  ? 0.14
                  : 0.04
                : biomeId === 'alpine' || biomeId === 'nordic' || isWesternMontane
                  ? 0.68
                  : k === 0
                    ? 0.42
                    : 0.24;
              const satForestBoost =
                hasSat && satCover === 'forest' ? 1.35 : 1.0;
              const naturalChance = baseChance * aridityTreeScale * satForestBoost;
              if (seededRand(seed, salt * 7 + 4) < naturalChance) {
                tryPlaceTree(wx, wz, salt);
              }
            }
          }
        }
      }
    }

    const deepForestStepM = 65;
    const firstDeepD = Math.ceil(Math.max(0, segStartM) / deepForestStepM) * deepForestStepM;
    const deepForestMaxD = spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM;
    for (
      let d = firstDeepD;
      (isLastSeg ? d <= deepForestMaxD : d < segEndM && d <= deepForestMaxD) && treeCount < PER_SEG_MAX_TREES;
      d += deepForestStepM
    ) {
      let localAridityI = spec.isArid ? 9.5 : 32;
      if (this.activeClimateProfile) {
        sampleRouteClimateAt(
          this.activeClimateProfile,
          clamp(d / Math.max(1, totalDistM), 0, 1),
          this.tmpClimate
        );
        localAridityI = this.tmpClimate.aridityIndex;
      }
      const isAridSlice = isAridOrSemiAridClimate(localAridityI);
      const aridityTreeScale = clamp((localAridityI - 6) / 22, 0.03, 1.0);
      const stepIdx = Math.round(d / deepForestStepM) + 50000;
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const side = sIdx === 0 ? -1 : 1;
        let latSlot = 0;
        for (let latBase = 82; latBase <= 365 && treeCount < PER_SEG_MAX_TREES; latBase += 52) {
          const salt = stepIdx * 19 + sIdx * 8 + latSlot++;
          const jitterD = d + (seededRand(seed, salt * 11 + 1) - 0.5) * deepForestStepM;
          const latM = side * (latBase + (seededRand(seed, salt * 11 + 2) - 0.5) * 40);
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;
          if (this.isWaterAtXZ(wx, wz)) continue;

          const inForest = osmData.isForestAt(wx, wz);
          const inPark = osmData.isParkAt(wx, wz);
          const inTown = osmData.isTownAt(wx, wz);
          const inFarmland = !inForest && !inPark && !inTown && osmData.isFarmlandAt(wx, wz);
          if (inPark) {
            if (seededRand(seed, salt * 11 + 5) < 0.72) {
              const aridPark = isAridSlice || spec.isArid;
              const parkVariant: TreeVariantId | null = aridPark
                ? seededRand(seed, salt * 11 + 6) < 0.78
                  ? 'deciduous'
                  : 'pine'
                : biomeId === 'city'
                  ? 'deciduous'
                  : null;
              tryPlaceTree(wx, wz, salt, parkVariant, aridPark);
            }
          } else if (inFarmland) {
            // Wide open agricultural fields: zero interior trees; rare boundary trees only
            if (osmData.isFarmlandBoundaryAt(wx, wz) && seededRand(seed, salt * 11 + 5) < 0.03) {
              placeSingleTree(wx, wz, salt, 'deciduous', 0.95, 22);
            }
          } else {
            const hasSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
            const satCover = hasSat ? this.tmpSatSample.cover : 'unknown';
            const isBareDry = hasSat && satCover === 'bare' && localAridityI < 20;
            const deepNaturalProb =
              (biomeId === 'alpine' || biomeId === 'nordic' || isWesternMontane ? 0.58 : 0.28) *
              aridityTreeScale *
              (hasSat && satCover === 'forest' ? 1.3 : 1.0);
            if (inForest) {
              if (isAridSlice) {
                const dryAllow = computeWildAridTreeAllowance(localAridityI, satCover, true);
                if (seededRand(seed, salt * 11 + 5) < dryAllow * 0.28) {
                  placeSingleTree(
                    wx,
                    wz,
                    salt,
                    'aridTree',
                    0.65 + seededRand(seed, salt * 11 + 6) * 0.25,
                    18
                  );
                }
              } else {
                tryPlaceTree(wx, wz, salt);
              }
            } else if (isAridSlice) {
              if (!inTown && satCover === 'forest') {
                const wildAllow = computeWildAridTreeAllowance(localAridityI, satCover, false);
                if (wildAllow > 0 && seededRand(seed, salt * 11 + 5) < wildAllow * 0.25) {
                  placeSingleTree(
                    wx,
                    wz,
                    salt,
                    'aridTree',
                    0.62 + seededRand(seed, salt * 11 + 6) * 0.24,
                    22
                  );
                }
              }
            } else if (
              !inTown &&
              !spec.isArid &&
              !isBareDry &&
              localAridityI >= 10 &&
              seededRand(seed, salt * 11 + 5) < deepNaturalProb
            ) {
              tryPlaceTree(wx, wz, salt);
            }
          }
        }
      }
    }

    // 4B. Compact Mid-Slope Conifer Copses (both flanks, 45-185m open visible hillsides)
    if (usesConiferGroveClumping && !spec.isArid) {
      const copseStepM = 40;
      const firstCopseD = Math.ceil(Math.max(0, segStartM) / copseStepM) * copseStepM;
      const copseMaxD = spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM;
      for (
        let d = firstCopseD;
        (isLastSeg ? d <= copseMaxD : d < segEndM && d <= copseMaxD) && treeCount < PER_SEG_MAX_TREES;
        d += copseStepM
      ) {
        const stepIdx = Math.round(d / copseStepM) + 84000;
        for (let sIdx = 0; sIdx < 2 && treeCount < PER_SEG_MAX_TREES; sIdx++) {
          const side = sIdx === 0 ? -1 : 1;
          for (let band = 0; band < 2 && treeCount < PER_SEG_MAX_TREES; band++) {
            const salt = stepIdx * 17 + sIdx * 9 + band * 3;
            const jitterD = d + (seededRand(seed, salt * 7 + 1) - 0.5) * copseStepM;
            const latM = side * (48.0 + band * 64.0 + seededRand(seed, salt * 7 + 2) * 56.0);
            spline.sampleRoadFrame(jitterD, latM, frame);
            const wx = frame.position.x;
            const wz = frame.position.z;
            if (this.isWaterAtXZ(wx, wz)) continue;
            if (osmData.isTownAt(wx, wz) || osmData.isFarmlandAt(wx, wz)) continue;

            const grove = sampleAlpineGroveField(wx, wz, seed);
            if (grove.density < 0.42) continue;

            // Spawn a compact 5-12 tree alpine copse (tall core tapering to perimeter saplings)
            const copseTrees = 5 + Math.floor(grove.density * 7.0);
            const placedPrimary = placeSingleTree(
              wx,
              wz,
              salt,
              null,
              grove.heightMultiplier,
              5.2,
              MIN_CLEAR_TREE_M,
              false
            );
            if (!placedPrimary) continue;

            for (let t = 1; t < copseTrees && treeCount < PER_SEG_MAX_TREES; t++) {
              const tSalt = salt * 29 + t * 13 + 7;
              const ringFrac = t / copseTrees;
              const ang = (t * 2.3999632) + seededRand(seed, tSalt + 1) * 0.55;
              const rad = 3.2 + Math.sqrt(ringFrac) * (10.5 + grove.density * 5.0);
              const tx = wx + Math.cos(ang) * rad;
              const tz = wz + Math.sin(ang) * rad;
              const edgeTaper = 1.0 - ringFrac * 0.44;
              const hScale = clamp(
                grove.heightMultiplier * edgeTaper * (0.88 + seededRand(seed, tSalt + 2) * 0.24),
                0.50,
                1.26
              );
              placeSingleTree(tx, tz, tSalt, placedPrimary, hScale, 2.8, MIN_CLEAR_TREE_M, false);
            }

            // Feather copse base with 2-3 low alpine juniper/heather scrub mounds
            for (let b = 0; b < 3 && midSlopeScrubCount < PER_SEG_MAX_SCRUB; b++) {
              const bSalt = salt * 37 + b * 11 + 4;
              const bAng = seededRand(seed, bSalt + 1) * Math.PI * 2;
              const bRad = 6.5 + seededRand(seed, bSalt + 2) * 7.5;
              addMidSlopeScrubAt(wx + Math.cos(bAng) * bRad, wz + Math.sin(bAng) * bRad, bSalt);
            }
          }
        }
      }
    }

    // 4C. Ultra-Cheap Opaque Mid-Slope Scrub Mounds & Faceted Slate Boulder Clusters (15-200m)
    if (biomeId !== 'city' && !spec.isArid) {
      const clutterStepM = 28;
      const firstClutterD = Math.ceil(Math.max(0, segStartM) / clutterStepM) * clutterStepM;
      const clutterMaxD = spline.hasWrappedLeadOut ? canonicalEndDistM : totalDistM;

      for (
        let d = firstClutterD;
        (isLastSeg ? d <= clutterMaxD : d < segEndM && d <= clutterMaxD) &&
        (midSlopeScrubCount < PER_SEG_MAX_SCRUB || midSlopeBoulderCount < PER_SEG_MAX_BOULDERS);
        d += clutterStepM
      ) {
        const stepIdx = Math.round(d / clutterStepM) + 92000;
        for (let sIdx = 0; sIdx < 2; sIdx++) {
          const side = sIdx === 0 ? -1 : 1;

          // Loose multi-shrub clumps across open mid-ground hillsides (15-200m)
          for (let band = 0; band < 3 && midSlopeScrubCount < PER_SEG_MAX_SCRUB; band++) {
            const salt = stepIdx * 23 + sIdx * 11 + band * 5;
            if (seededRand(seed, salt * 7 + 1) > 0.68 * MIDSLOPE_CLUTTER_TUNING.scrubDensity) continue;
            const jitterD = d + (seededRand(seed, salt * 7 + 2) - 0.5) * clutterStepM;
            const latAbs = 18.0 + band * 58.0 + seededRand(seed, salt * 7 + 3) * 52.0;
            spline.sampleRoadFrame(jitterD, side * latAbs, frame);
            const cx = frame.position.x;
            const cz = frame.position.z;
            if (this.isWaterAtXZ(cx, cz)) continue;
            if (osmData.isTownAt(cx, cz) || osmData.isFarmlandAt(cx, cz)) continue;

            const clumpSize = 3 + Math.floor(seededRand(seed, salt * 7 + 4) * 4); // 3-6 shrubs
            for (let m = 0; m < clumpSize && midSlopeScrubCount < PER_SEG_MAX_SCRUB; m++) {
              const mSalt = salt * 31 + m * 9 + 2;
              const mAng = seededRand(seed, mSalt + 1) * Math.PI * 2;
              const mRad = m === 0 ? 0 : 1.6 + seededRand(seed, mSalt + 2) * 5.6;
              addMidSlopeScrubAt(cx + Math.cos(mAng) * mRad, cz + Math.sin(mAng) * mRad, mSalt);
            }
          }

          // Tight slate boulder clusters biased toward cliff-foot talus aprons & rocky banks
          if (midSlopeBoulderCount < PER_SEG_MAX_BOULDERS) {
            const bSalt = stepIdx * 29 + sIdx * 13 + 7;
            const jitterD = d + (seededRand(seed, bSalt * 7 + 2) - 0.5) * clutterStepM;
            const latAbs = 20.0 + seededRand(seed, bSalt * 7 + 3) * 165.0;
            spline.sampleRoadFrame(jitterD, side * latAbs, frame);
            const bx = frame.position.x;
            const bz = frame.position.z;
            if (!this.isWaterAtXZ(bx, bz) && !osmData.isTownAt(bx, bz) && !osmData.isFarmlandAt(bx, bz)) {
              const centerSlopeDeg = estimateTerrainSlopeDeg(bx, bz, terrain);
              spline.sampleRoadFrame(jitterD, side * (latAbs + 15.0), frame);
              const upslopeDeg = estimateTerrainSlopeDeg(frame.position.x, frame.position.z, terrain);
              const isTalusZone = centerSlopeDeg >= 13 && centerSlopeDeg <= 42 && upslopeDeg >= 30;
              const baseClusterProb = isTalusZone
                ? 0.90
                : centerSlopeDeg >= 20
                  ? 0.62
                  : centerSlopeDeg < 16 && upslopeDeg < 24
                    ? 0.28
                    : 0.52;
              if (seededRand(seed, bSalt * 7 + 1) < baseClusterProb * MIDSLOPE_CLUTTER_TUNING.boulderClusterDensity) {
                const rockCount = isTalusZone
                  ? 3 + Math.floor(seededRand(seed, bSalt * 7 + 4) * 3) // 3-5 talus boulders
                  : 2 + Math.floor(seededRand(seed, bSalt * 7 + 4) * 3); // 2-4 boulders
                let placedAnyRock = false;
                for (let r = 0; r < rockCount && midSlopeBoulderCount < PER_SEG_MAX_BOULDERS; r++) {
                  const rSalt = bSalt * 37 + r * 11 + 3;
                  const rAng = seededRand(seed, rSalt + 1) * Math.PI * 2;
                  const rRad = r === 0 ? 0 : 1.1 + seededRand(seed, rSalt + 2) * 3.1;
                  if (addMidSlopeBoulderAt(bx + Math.cos(rAng) * rRad, bz + Math.sin(rAng) * rRad, rSalt, 10)) {
                    placedAnyRock = true;
                  }
                }
                // Tuck 1-2 alpine scrub mounds right against the boulder cluster base
                if (placedAnyRock) {
                  for (let sb = 0; sb < 2 && midSlopeScrubCount < PER_SEG_MAX_SCRUB; sb++) {
                    const sbSalt = bSalt * 47 + sb * 7 + 5;
                    const sbAng = seededRand(seed, sbSalt + 1) * Math.PI * 2;
                    const sbRad = 1.4 + seededRand(seed, sbSalt + 2) * 2.4;
                    addMidSlopeScrubAt(bx + Math.cos(sbAng) * sbRad, bz + Math.sin(sbAng) * sbRad, sbSalt);
                  }
                }
              }
            }
          }
        }
      }
    }

    const group = new THREE.Group();
    group.name = `scenery-seg-${segIdx}`;
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const townGroup = new THREE.Group();
    townGroup.name = `scenery-seg-${segIdx}-town`;
    townGroup.matrixAutoUpdate = false;
    townGroup.updateMatrix();
    group.add(townGroup);

    const forestGroup = new THREE.Group();
    forestGroup.name = `scenery-seg-${segIdx}-forest`;
    forestGroup.matrixAutoUpdate = false;
    forestGroup.updateMatrix();
    group.add(forestGroup);

    const farmHeroGroup = new THREE.Group();
    farmHeroGroup.name = `scenery-seg-${segIdx}-farmHero`;
    farmHeroGroup.visible = this.graphicsPreset !== 'low';
    farmHeroGroup.matrixAutoUpdate = false;
    farmHeroGroup.updateMatrix();
    group.add(farmHeroGroup);

    const subCenterX = new Float64Array(FOREST_SUBCHUNK_COUNT);
    const subCenterZ = new Float64Array(FOREST_SUBCHUNK_COUNT);
    const subRadius = new Float64Array(FOREST_SUBCHUNK_COUNT);
    for (let s = 0; s < FOREST_SUBCHUNK_COUNT; s++) {
      if (Number.isFinite(subMinX[s])) {
        subCenterX[s] = (subMinX[s] + subMaxX[s]) * 0.5;
        subCenterZ[s] = (subMinZ[s] + subMaxZ[s]) * 0.5;
        subRadius[s] =
          Math.hypot((subMaxX[s] - subMinX[s]) * 0.5, (subMaxZ[s] - subMinZ[s]) * 0.5) + 14;
      }
    }

    const materialForSlot = (slotKey: string): THREE.Material => {
      if (slotKey.startsWith('treeLod:')) {
        const lastColon = slotKey.lastIndexOf(':');
        const fam = lastColon >= 0 ? slotKey.slice(lastColon + 1) : 'broadleaf';
        return this.sharedMats.get(`treeLodMat:${fam}`) ?? this.sharedMats.get('treeLodMat:broadleaf')!;
      }
      if (slotKey.endsWith(':trunk')) return this.sharedMats.get('treeTrunk')!;
      if (slotKey.startsWith('tree:') && slotKey.endsWith(':foliage')) {
        if (slotKey.startsWith('tree:pine') || slotKey.startsWith('tree:snowPine')) {
          return this.sharedMats.get('treeConiferOpaque')!;
        }
        const variant = slotKey.slice(5, -8) as TreeVariantId;
        const fam = getFoliageTextureFamilyForTree(variant);
        return this.sharedMats.get(`treeFoliage:${fam}`) ?? this.sharedMats.get('treeFoliage')!;
      }
      if (slotKey.startsWith('midSlope:scrub')) return this.sharedMats.get('midSlope:scrub')!;
      if (slotKey.startsWith('midSlope:boulder')) return this.sharedMats.get('midSlope:boulder')!;
      if (slotKey === 'building:haussmann:wall') return this.sharedMats.get('buildingWall:haussmann')!;
      if (slotKey === 'building:townhouse:wall') return this.sharedMats.get('buildingWall:townhouse')!;
      if (slotKey === 'building:commercial:wall') return this.sharedMats.get('buildingWall:commercial')!;
      if (slotKey === 'building:tower:wall') return this.sharedMats.get('buildingWall:tower')!;
      if (slotKey === 'building:towerBroad:wall') return this.sharedMats.get('buildingWall:towerBroad')!;
      if (slotKey.endsWith(':wall')) return this.sharedMats.get('buildingWall')!;
      if (slotKey.endsWith(':roof')) return this.sharedMats.get('buildingRoof')!;
      if (slotKey === 'prop:barrier') return this.sharedMats.get('barrier')!;
      if (slotKey.startsWith('prop:spectator')) return this.sharedMats.get('spectator')!;
      if (slotKey === 'prop:tractor') return this.sharedMats.get('tractor')!;
      return this.sharedMats.get('prop')!;
    };

    const gcd = (a: number, b: number): number => {
      let x = a;
      let y = b;
      while (y !== 0) {
        const t = x % y;
        x = y;
        y = t;
      }
      return x;
    };

    buckets.forEach((bucket, slotKey) => {
      const count = bucket.matrices.length / 16;
      if (count === 0) return;

      let baseSlotKey = slotKey;
      let geomKey = slotKey;
      let lodBand: 'hero' | 'far' | undefined;
      let chunkIdx = -1;

      if (slotKey.startsWith('farmHero:')) {
        baseSlotKey = slotKey.slice('farmHero:'.length);
        geomKey = baseSlotKey;
      } else if (slotKey.startsWith('tree:c')) {
        const secondColon = slotKey.indexOf(':', 6);
        chunkIdx = Number.parseInt(slotKey.slice(6, secondColon), 10);
        baseSlotKey = `tree:${slotKey.slice(secondColon + 1)}`;
        geomKey = baseSlotKey;
        lodBand = 'hero';
      } else if (slotKey.startsWith('treeLod:c')) {
        const secondColon = slotKey.indexOf(':', 9);
        chunkIdx = Number.parseInt(slotKey.slice(9, secondColon), 10);
        const rest = slotKey.slice(secondColon + 1); // `${lodStyle}:${lodFam}`
        const styleColon = rest.indexOf(':');
        const lodStyle = styleColon >= 0 ? rest.slice(0, styleColon) : rest;
        baseSlotKey = `treeLod:${rest}`;
        geomKey = `treeLod:${lodStyle}`;
        lodBand = 'far';
      }

      const geom = this.sharedGeoms.get(geomKey);
      if (!geom) return;
      const mat = materialForSlot(baseSlotKey);
      const hasBldgMetrics = Boolean(
        bucket.bldgMetrics &&
          bucket.bldgSeeds &&
          bucket.bldgSeeds.length === count &&
          bucket.bldgMetrics.length === count * 4
      );
      const meshGeom = hasBldgMetrics ? geom.clone() : geom;
      const mesh = new THREE.InstancedMesh(meshGeom, mat, count);
      if (hasBldgMetrics) {
        mesh.userData.ownsGeometry = true;
      }
      mesh.name = `scenery-${segIdx}-${slotKey}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.userData.fullCount = count;
      mesh.userData.slotKey = baseSlotKey;

      if (slotKey.startsWith('midSlope:')) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
      }

      if (lodBand !== undefined && chunkIdx >= 0 && chunkIdx < FOREST_SUBCHUNK_COUNT) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.userData.lodBand = lodBand;
        mesh.userData.chunkCenterX = subCenterX[chunkIdx];
        mesh.userData.chunkCenterZ = subCenterZ[chunkIdx];
        mesh.userData.chunkRadius = subRadius[chunkIdx];
        mesh.visible = lodBand !== 'far';
      }

      const usesInstanceColor =
        baseSlotKey.endsWith(':foliage') ||
        baseSlotKey.startsWith('treeLod:') ||
        baseSlotKey.startsWith('midSlope:') ||
        baseSlotKey.endsWith(':wall') ||
        baseSlotKey.endsWith(':roof') ||
        baseSlotKey === 'prop:barrier' ||
        baseSlotKey.startsWith('prop:spectator') ||
        baseSlotKey === 'prop:tractor';

      // Coprime golden-ratio stride distributes thinned counts evenly over the sub-chunk/segment
      let stride = count > 2 ? Math.max(1, Math.floor(count * 0.6180339)) : 1;
      while (stride > 1 && gcd(stride, count) !== 1) {
        stride--;
      }

      const metricsArr = hasBldgMetrics ? new Float32Array(count * 4) : null;
      const seedsArr = hasBldgMetrics ? new Float32Array(count) : null;
      const srcMetrics = bucket.bldgMetrics;
      const srcSeeds = bucket.bldgSeeds;

      for (let i = 0; i < count; i++) {
        const srcIdx = count > 2 ? (i * stride) % count : i;
        this.buildMat.fromArray(bucket.matrices, srcIdx * 16);
        mesh.setMatrixAt(i, this.buildMat);
        if (usesInstanceColor) {
          const cOff = srcIdx * 3;
          this.buildColor.setRGB(
            bucket.colors[cOff],
            bucket.colors[cOff + 1],
            bucket.colors[cOff + 2]
          );
          mesh.setColorAt(i, this.buildColor);
        }
        if (metricsArr && seedsArr && srcMetrics && srcSeeds) {
          const mSrc = srcIdx * 4;
          const mDst = i * 4;
          metricsArr[mDst] = srcMetrics[mSrc];
          metricsArr[mDst + 1] = srcMetrics[mSrc + 1];
          metricsArr[mDst + 2] = srcMetrics[mSrc + 2];
          metricsArr[mDst + 3] = srcMetrics[mSrc + 3];
          seedsArr[i] = srcSeeds[srcIdx];
        }
      }
      if (metricsArr && seedsArr) {
        meshGeom.setAttribute('aBuildingMetrics', new THREE.InstancedBufferAttribute(metricsArr, 4));
        meshGeom.setAttribute('aBuildingSeed', new THREE.InstancedBufferAttribute(seedsArr, 1));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.count = slotKey.startsWith('farmHero:')
        ? count
        : this.computeScaledInstanceCount(count, baseSlotKey);
      if (slotKey.startsWith('tree:') || slotKey.startsWith('treeLod:') || slotKey.startsWith('midSlope:')) {
        forestGroup.add(mesh);
      } else if (slotKey.startsWith('farmHero:')) {
        farmHeroGroup.add(mesh);
      } else {
        townGroup.add(mesh);
      }
    });

    const hasTown = Number.isFinite(townMinX);
    const hasForest = Number.isFinite(forestMinX);
    const hasFarmHero = Number.isFinite(farmHeroMinX);
    const townCenterX = hasTown ? (townMinX + townMaxX) * 0.5 : 0;
    const townCenterZ = hasTown ? (townMinZ + townMaxZ) * 0.5 : 0;
    const townRadius = hasTown
      ? Math.hypot((townMaxX - townMinX) * 0.5, (townMaxZ - townMinZ) * 0.5)
      : 0;
    const forestCenterX = hasForest ? (forestMinX + forestMaxX) * 0.5 : 0;
    const forestCenterZ = hasForest ? (forestMinZ + forestMaxZ) * 0.5 : 0;
    const forestRadius = hasForest
      ? Math.hypot((forestMaxX - forestMinX) * 0.5, (forestMaxZ - forestMinZ) * 0.5)
      : 0;
    const farmHeroCenterX = hasFarmHero ? (farmHeroMinX + farmHeroMaxX) * 0.5 : 0;
    const farmHeroCenterZ = hasFarmHero ? (farmHeroMinZ + farmHeroMaxZ) * 0.5 : 0;
    const farmHeroRadius = hasFarmHero
      ? Math.hypot((farmHeroMaxX - farmHeroMinX) * 0.5, (farmHeroMaxZ - farmHeroMinZ) * 0.5)
      : 0;

    const runtime: SegmentRuntime = {
      segIdx,
      group,
      townGroup,
      forestGroup,
      farmHeroGroup,
      townCenterX,
      townCenterZ,
      townRadius,
      hasTown,
      forestCenterX,
      forestCenterZ,
      forestRadius,
      hasForest,
      farmHeroCenterX,
      farmHeroCenterZ,
      farmHeroRadius,
      hasFarmHero,
      trees: treeCount,
      buildings: buildingCount,
      props: propCount,
      spectators: spectatorCount,
    };

    this.root.add(group);
    this.liveSegments.set(segIdx, runtime);
    this.segmentsList.push(runtime);
    return runtime;
  }

  private applyTextureAnisotropy(): void {
    for (let i = 0; i < this.textures.length; i++) {
      applyTextureFiltering(this.textures[i], this.maxAnisotropy);
    }
  }
}
