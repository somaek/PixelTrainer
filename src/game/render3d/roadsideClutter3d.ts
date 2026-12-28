/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { resolveRouteBanners } from '../stageRace.ts';
import type { CourseRoute, RouteTheme, SceneryBiomeId, SceneryPresetId } from '../types.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import {
  computeBuildingYardTreeOffsets,
  computeWildAridTreeAllowance,
  getImmediateRouteClimateProfile,
  isAridOrSemiAridClimate,
  sampleRouteClimateAt,
  solveClimateClutterWeights,
  type ClimateClutterWeights,
  type RouteClimateInterpolated,
  type RouteClimateProfile,
} from '../routeClimate.ts';
import {
  FARMLAND_ROADSIDE_CORRIDOR_MAX_M,
  TREE_BUILDING_CLEARANCE_M,
  WATER_SHORELINE_BUFFER_M,
  collectBridgeAndWaterCausewaySpans,
  createBuildingSpatialIndex,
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
  createDistanceFadeUniforms,
  getChunkCullDistance,
} from './distanceFadeShader.ts';
import {
  createRoadProfileSample3D,
  GUARDRAIL_SHOULDER_OFFSET_M,
  isSteepCliffDrop,
  sampleRoadProfileAtDistance,
  type RoadProfileSample3D,
} from './roadMeshBuilder.ts';
import {
  createSatelliteCoverSample,
  type SatelliteCoverSample,
  type Terrain3D,
} from './terrainMeshBuilder.ts';
import {
  AUSTRALIA_CREEKSIDE_BUSH_PALETTE,
  attachFoliageWindShader,
  buildDesertScrubGeo,
  buildLayeredOutcropGeo,
  buildMidgroundOutcropScrubGeo,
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
  createFoliageAtlasTexture,
  createGrassTuftTexture,
  type FoliageTextureFamily,
} from './foliageTextures3d.ts';

export interface RoadsideClutterStats3D {
  activeSlices: number;
  grass: number;
  flowers: number;
  bushes: number;
  desertScrub: number;
  rocks: number;
  outcrops: number;
  furniture: number;
  trees: number;
  midgroundTrees: number;
  midgroundOutcrops: number;
  totalActive: number;
}

const SLICE_LEN_M = 20;
// Far landmarks (midground 18-tri tree silhouettes, poles, guardrails, fences, boulders, outcrops)
const WINDOW_BEHIND_M = 80;
const WINDOW_AHEAD_M = 500; // Covers Ultra tree dither 430 + 35 jitter + 35 margin
const SLICE_RING_COUNT = 34; // Covers 680m (> 580m active far window) with zero aliasing

// Mid-near foliage & hero roadside trees: kept active through treeFadeEnd + jitter + 35m
export const HERO_TREE_WINDOW_AHEAD_M = 500;
const NEAR_WINDOW_BEHIND_M = 28;
const NEAR_WINDOW_AHEAD_M = HERO_TREE_WINDOW_AHEAD_M;
const NEAR_SLICE_RING_COUNT = 30; // Covers 600m (> 528m active near window) with zero aliasing

// Ultra-near grass tufts & wildflowers: grown smoothly from y=0 via shared live preset uniforms
export const GRASS_WINDOW_AHEAD_M = 192; // Covers Ultra grass 145 + 12 jitter + 35 margin
export const GRASS_FADE_START_M = 65;
export const GRASS_FADE_END_M = 105;
const GRASS_WINDOW_BEHIND_M = 20;
const GRASS_SLICE_RING_COUNT = 14; // Covers 280m (> 212m active grass window) with zero aliasing

const INVALID_SLICE_ID = -2147483648;
const TELEPORT_SLICE_JUMP_THRESHOLD = 10; // >200m jump populates synchronously (init/teleport)

const MIN_CLEAR_FURNITURE_M = 4.4;
const MIN_CLEAR_GRASS_M = 4.35;
const MIN_CLEAR_BUSH_ROCK_M = 5.2;
const MIN_CLEAR_TREE_M = 7.5;
const MIN_CHUTE_CLEAR_M = 8.5;

export interface RoadsideFoliageClearances {
  /** Minimum lateral distance from centerline for soft grass tufts. */
  grassMinLatM: number;
  /** Minimum lateral distance from centerline for wildflowers. */
  flowerMinLatM: number;
  /** Minimum lateral distance from centerline for bushes & hedgerows. */
  bushMinLatM: number;
  /** Minimum nearest-road clearance check for grass & wildflowers. */
  grassClearM: number;
  /** Minimum nearest-road clearance check for bushes & hedgerows. */
  bushClearM: number;
}

/**
 * Computes surface-aware minimum lateral offsets and clearances for low roadside
 * vegetation (grass tufts, wildflowers, bushes, and hedgerows) so foliage hugs
 * narrow `ribinou` double-tracks, narrow `cobbles`, and `sterrato` gravel shoulders
 * without entering the playable riding surface, raised town sidewalks, or altering
 * tarmac/tree/obstacle clearances.
 */
export function resolveRoadsideFoliageClearances(
  profile: RoadProfileSample3D,
  hasConcreteSidewalk = false
): RoadsideFoliageClearances {
  const rw = Math.max(0, Math.min(1, profile.ribinouWeight));
  const dw = Math.max(0, Math.min(1, profile.dirtWeight));
  const cw = hasConcreteSidewalk ? 0 : Math.max(0, Math.min(1, profile.cobbleWeight));
  const hugWeight = Math.min(1, rw + dw + cw);
  if (hugWeight <= 1e-4) {
    return {
      grassMinLatM: 4.40,
      flowerMinLatM: 4.95,
      bushMinLatM: 5.60,
      grassClearM: MIN_CLEAR_GRASS_M,
      bushClearM: MIN_CLEAR_BUSH_ROCK_M,
    };
  }

  const wSum = rw + dw + cw;
  const rFrac = rw / wSum;
  const dFrac = dw / wSum;
  const cFrac = cw / wSum;

  const targetGrassMin = profile.halfWidthM + rFrac * 0.14 + dFrac * 0.20 + cFrac * 0.16;
  const targetFlowerMin = profile.halfWidthM + rFrac * 0.34 + dFrac * 0.50 + cFrac * 0.38;
  const targetBushMin = profile.halfWidthM + rFrac * 0.85 + dFrac * 1.05 + cFrac * 0.88;
  const targetGrassClear = profile.halfWidthM + rFrac * 0.10 + dFrac * 0.15 + cFrac * 0.12;
  const targetBushClear = profile.halfWidthM + rFrac * 0.72 + dFrac * 0.90 + cFrac * 0.75;

  return {
    grassMinLatM: 4.40 * (1 - hugWeight) + targetGrassMin * hugWeight,
    flowerMinLatM: 4.95 * (1 - hugWeight) + targetFlowerMin * hugWeight,
    bushMinLatM: 5.60 * (1 - hugWeight) + targetBushMin * hugWeight,
    grassClearM: MIN_CLEAR_GRASS_M * (1 - hugWeight) + targetGrassClear * hugWeight,
    bushClearM: MIN_CLEAR_BUSH_ROCK_M * (1 - hugWeight) + targetBushClear * hugWeight,
  };
}

const GRASS_PER_SLICE = 112; // Dense roadside verge grass within 74m (672 slot cap vs 2,128 previously)
const FLOWER_PER_SLICE = 10; // Wildflower accents within 74m
const BUSH_PER_SLICE = 32; // Botanical bushes & creekside shrubs within 165m
const ROCK_PER_SLICE = 16; // Faceted boulders & shale ledges embedded into steep cut-banks
const GUARDRAIL_PER_SLICE = 10; // Support posts every 3m on steep downhill drop-offs (>18 deg) & bridges
const POST_PER_SLICE = 4; // Sparse highway signs / green mileposts / orange-white snow poles
const FENCE_PER_SLICE = 2; // Occasional broken pastoral segments (~15-20% flat/rolling, one side only)
const POLE_PER_SLICE = 1; // Utility poles every 60m
const TREE_PRIMARY_PER_SLICE = 14; // Primary near-corridor hero trees + sapling companions (-28m..+165m)
const TREE_SECONDARY_PER_SLICE = 8; // Secondary near-corridor hero trees (-28m..+165m)
const MIDGROUND_TREE_PER_SLICE = 40; // Single-draw-call 18-tri midground forest carpet (55m-280m)
const OUTCROP_PER_SLICE = 22; // Multi-slab layered rock outcrops for dry/semi-arid/cut-bank/tundra slopes
const DESERT_SCRUB_PER_SLICE = 42; // Splayed desert scrub / creosote / sagebrush / yucca clusters (-28m..+165m)
const MIDGROUND_OUTCROP_PER_SLICE = 40; // Single-draw-call midground rock-outcrop + scrub silhouette carpet
const CONIFER_VAR_PER_SLICE = 8; // Additional stylized conifer silhouette variants (tall spruce & mountain fir)

const LAYER_GRASS = 0;
const LAYER_FLOWER = 1;
const LAYER_BUSH = 2;
const LAYER_ROCK = 3;
const LAYER_GUARDRAIL = 4;
const LAYER_POST = 5;
const LAYER_FENCE = 6;
const LAYER_POLE = 7;
const LAYER_TREE_A = 8;
const LAYER_TREE_B = 9;
const LAYER_TREE_A_TRUNK = 10;
const LAYER_TREE_B_TRUNK = 11;
const LAYER_MIDGROUND_TREE = 12;
const LAYER_OUTCROP = 13;
const LAYER_DESERT_SCRUB = 14;
const LAYER_MIDGROUND_OUTCROP = 15;
const LAYER_CONIFER_SPRUCE = 16;
const LAYER_CONIFER_FIR = 17;
const LAYER_COUNT = 18;

const TIER_GRASS = 0;
const TIER_NEAR = 1;
const TIER_FAR = 2;

const LAYER_TIER: readonly number[] = [
  TIER_GRASS, // 0: grass (-16m..+74m, GPU fade 57..72m)
  TIER_GRASS, // 1: wildflowers (-16m..+74m)
  TIER_NEAR, // 2: bushes (-28m..+165m, GPU fade 135..160m)
  TIER_FAR, // 3: rocks (-80m..+460m)
  TIER_FAR, // 4: guardrails
  TIER_FAR, // 5: posts
  TIER_FAR, // 6: fences
  TIER_FAR, // 7: poles
  TIER_NEAR, // 8: hero trees A foliage (-28m..+165m, GPU fade 145..165m)
  TIER_NEAR, // 9: hero trees B foliage (-28m..+165m, GPU fade 145..165m)
  TIER_NEAR, // 10: hero trees A trunk (-28m..+165m, GPU fade 145..165m)
  TIER_NEAR, // 11: hero trees B trunk (-28m..+165m, GPU fade 145..165m)
  TIER_FAR, // 12: 18-tri midground forest silhouette carpet (-80m..+460m)
  TIER_FAR, // 13: multi-slab layered rock outcrops
  TIER_NEAR, // 14: splayed desert scrub (-28m..+165m)
  TIER_FAR, // 15: midground rock-outcrop + scrub silhouette carpet
  TIER_NEAR, // 16: opaque stylized tall spruce conifer variant (1 draw call, trunk+foliage merged)
  TIER_NEAR, // 17: opaque stylized mountain fir conifer variant (1 draw call, trunk+foliage merged)
];

const PER_SLICE_CAPS: readonly number[] = [
  GRASS_PER_SLICE,
  FLOWER_PER_SLICE,
  BUSH_PER_SLICE,
  ROCK_PER_SLICE,
  GUARDRAIL_PER_SLICE,
  POST_PER_SLICE,
  FENCE_PER_SLICE,
  POLE_PER_SLICE,
  TREE_PRIMARY_PER_SLICE,
  TREE_SECONDARY_PER_SLICE,
  TREE_PRIMARY_PER_SLICE,
  TREE_SECONDARY_PER_SLICE,
  MIDGROUND_TREE_PER_SLICE,
  OUTCROP_PER_SLICE,
  DESERT_SCRUB_PER_SLICE,
  MIDGROUND_OUTCROP_PER_SLICE,
  CONIFER_VAR_PER_SLICE,
  CONIFER_VAR_PER_SLICE,
];

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
ZERO_MATRIX.setPosition(0, -1e6, 0);
const WHITE_COLOR = new THREE.Color(0xffffff);
const UP_Y = new THREE.Vector3(0, 1, 0);

type TreeArchetype =
  | 'pine'
  | 'snowPine'
  | 'deciduous'
  | 'cypress'
  | 'umbrella'
  | 'aridTree'
  | 'aspen'
  | 'eucalyptus';
type FenceArchetype = 'fence' | 'stoneWall' | 'postFence';
type RailArchetype = 'metal' | 'timber';

// Sun-bleached golden-blonde Australian summer roadside grass (Adelaide Hills / Fox Creek Rd)
const AUSTRALIA_SUMMER_GRASS_PALETTE: readonly number[] = [
  0xd4bd74,
  0xcbb066,
  0xdec982,
  0xc0a35a,
  0xd0b86e,
  0xa5a454,
];

interface BiomeClutterSpec {
  grassPalette: readonly number[];
  flowerPalette: readonly number[];
  bushPalette: readonly number[];
  rockPalette: readonly number[];
  treePrimary: TreeArchetype;
  treeSecondary: TreeArchetype;
  hasSnowPines: boolean;
  fenceKind: FenceArchetype;
  railKind: RailArchetype;
  grassDensity: number;
  flowerDensity: number;
  bushDensity: number;
  treeDensity: number;
  isArid: boolean;
}

const BIOME_CLUTTER_SPECS: Record<SceneryBiomeId, BiomeClutterSpec> = {
  nordic: {
    grassPalette: [0x5d8242, 0x6f8c4a, 0x4f7339, 0x807e4a, 0x7c5e78],
    flowerPalette: [0xa855f7, 0xd946ef, 0xf8fafc, 0xfbbf24],
    bushPalette: [0x3d6636, 0x4b703d, 0x6b5669, 0x5c6e3b],
    rockPalette: [0x6e7682, 0x5a6370, 0x818994, 0x636973],
    treePrimary: 'pine',
    treeSecondary: 'deciduous',
    hasSnowPines: true,
    fenceKind: 'fence',
    railKind: 'timber',
    grassDensity: 0.96,
    flowerDensity: 0.85,
    bushDensity: 0.90,
    treeDensity: 0.95,
    isArid: false,
  },
  alpine: {
    grassPalette: [0x599442, 0x6ba649, 0x4a8238, 0x7db352, 0x86a34b],
    flowerPalette: [0xfacc15, 0xf8fafc, 0xef4444, 0xa855f7, 0x38bdf8],
    bushPalette: [0x356932, 0x447a3b, 0x2f5e2c, 0x558545],
    rockPalette: [0x78818c, 0x68707a, 0x8d959e, 0x73767d],
    treePrimary: 'pine',
    treeSecondary: 'deciduous',
    hasSnowPines: true,
    fenceKind: 'fence',
    railKind: 'timber',
    grassDensity: 1.0,
    flowerDensity: 1.0,
    bushDensity: 0.92,
    treeDensity: 1.0,
    isArid: false,
  },
  'northern-classics': {
    grassPalette: [0x4f912e, 0x5ea337, 0x468227, 0x73ad3f, 0x8bb042],
    flowerPalette: [0xfacc15, 0xf1f5e9, 0xfde047, 0xd8b4b8],
    bushPalette: [0x36662f, 0x457539, 0x2c5727, 0x537d41],
    rockPalette: [0x737880, 0x666a70, 0x85898f],
    treePrimary: 'deciduous',
    treeSecondary: 'pine',
    hasSnowPines: false,
    fenceKind: 'stoneWall',
    railKind: 'metal',
    grassDensity: 1.0,
    flowerDensity: 0.55,
    bushDensity: 1.0,
    treeDensity: 0.92,
    isArid: false,
  },
  'french-countryside': {
    grassPalette: [0x639441, 0x73a349, 0x8aa84c, 0x568539, 0x99a64e],
    flowerPalette: [0xef4444, 0xfacc15, 0xf8fafc, 0x8b5cf6],
    bushPalette: [0x3b6e33, 0x497d3d, 0x578745, 0x345e2d],
    rockPalette: [0x87837a, 0x75726a, 0x969186],
    treePrimary: 'deciduous',
    treeSecondary: 'pine',
    hasSnowPines: false,
    fenceKind: 'fence',
    railKind: 'metal',
    grassDensity: 1.0,
    flowerDensity: 1.0,
    bushDensity: 1.0,
    treeDensity: 0.95,
    isArid: false,
  },
  city: {
    grassPalette: [0x5c8c46, 0x6b9951, 0x517d3d],
    flowerPalette: [0xfacc15, 0xf8fafc, 0xf43f5e],
    bushPalette: [0x3e6b38, 0x4c7a43, 0x355c30],
    rockPalette: [0x7a8087, 0x6d7278, 0x8a9096],
    treePrimary: 'deciduous',
    treeSecondary: 'deciduous',
    hasSnowPines: false,
    fenceKind: 'fence',
    railKind: 'metal',
    grassDensity: 0.55,
    flowerDensity: 0.45,
    bushDensity: 0.50,
    treeDensity: 0.50,
    isArid: false,
  },
  tuscany: {
    grassPalette: [0x8f944b, 0xa3a14f, 0x7d8a45, 0xb5a657, 0x9c8c48],
    flowerPalette: [0xef4444, 0xfacc15, 0xf8fafc, 0xd97706],
    bushPalette: [0x4c6e37, 0x5e7d40, 0x6f8546, 0x3f5e2e],
    rockPalette: [0x9c8d79, 0x877a68, 0xad9d87],
    treePrimary: 'cypress',
    treeSecondary: 'umbrella',
    hasSnowPines: false,
    fenceKind: 'stoneWall',
    railKind: 'metal',
    grassDensity: 0.94,
    flowerDensity: 0.85,
    bushDensity: 0.95,
    treeDensity: 0.88,
    isArid: false,
  },
  mediterranean: {
    grassPalette: [0x9c984d, 0xaba255, 0x848c47, 0xbda85c, 0x7d8546],
    flowerPalette: [0xe6c86e, 0xfacc15, 0xf8fafc, 0xe879f9],
    bushPalette: [0x516e3a, 0x627d44, 0x70854b, 0x445e31],
    rockPalette: [0xa69986, 0x8f8270, 0xb5a793, 0x7d7468],
    treePrimary: 'umbrella',
    treeSecondary: 'cypress',
    hasSnowPines: false,
    fenceKind: 'stoneWall',
    railKind: 'metal',
    grassDensity: 0.92,
    flowerDensity: 0.78,
    bushDensity: 0.96,
    treeDensity: 0.80,
    isArid: false,
  },
  'east-asia': {
    grassPalette: [0x588c42, 0x699c4c, 0x4d7d3a, 0x7ba352],
    flowerPalette: [0xf9a8d4, 0xf8fafc, 0xfacc15, 0xef4444],
    bushPalette: [0x356934, 0x447a3f, 0x2d592b, 0x528249],
    rockPalette: [0x707780, 0x616770, 0x838a94],
    treePrimary: 'pine',
    treeSecondary: 'deciduous',
    hasSnowPines: false,
    fenceKind: 'fence',
    railKind: 'metal',
    grassDensity: 0.96,
    flowerDensity: 0.82,
    bushDensity: 0.95,
    treeDensity: 0.94,
    isArid: false,
  },
  arid: {
    grassPalette: [0xa39752, 0xb5a25b, 0x8d874b, 0xbfa360, 0x8f7e49],
    flowerPalette: [0xd9be6c, 0xf59e0b, 0xc7a354, 0xe5d38c],
    bushPalette: [0x6b7748, 0x7b8352, 0x898956, 0x5d6a3e, 0x747b4a],
    rockPalette: [0x9e7a5a, 0x8a684b, 0xb08a68, 0x7d6149],
    treePrimary: 'aridTree',
    treeSecondary: 'deciduous',
    hasSnowPines: false,
    fenceKind: 'postFence',
    railKind: 'metal',
    grassDensity: 0.82,
    flowerDensity: 0.55,
    bushDensity: 1.0,
    treeDensity: 0.16,
    isArid: true,
  },
  desert: {
    grassPalette: [0xa89260, 0x998356, 0xb29c6e, 0x8f7c54, 0xa28c62],
    flowerPalette: [0xcab072, 0xc78f46, 0xd6c298],
    bushPalette: [0x767457, 0x847a5b, 0x6b6a50, 0x8d7252, 0x7c785c],
    rockPalette: [0xb4845c, 0xa37551, 0xc2936b, 0x946b4b],
    treePrimary: 'aridTree',
    treeSecondary: 'deciduous',
    hasSnowPines: false,
    fenceKind: 'postFence',
    railKind: 'metal',
    grassDensity: 0.36,
    flowerDensity: 0.15,
    bushDensity: 0.55,
    treeDensity: 0.05,
    isArid: true,
  },
};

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

function valueNoise1D(x: number, seed: number): number {
  const ix = Math.floor(x);
  const fx = x - ix;
  const sx = fx * fx * (3 - 2 * fx);
  const n0 = seededRand(seed, ix + 131072);
  const n1 = seededRand(seed, ix + 131073);
  return n0 + (n1 - n0) * sx;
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

function mapPresetToBiomeId(presetId: string, baseElevM?: number): SceneryBiomeId {
  if (presetId === 'alpine-foothills') return 'alpine';
  if (presetId === 'front-range') return (baseElevM ?? 0) >= 2050 ? 'alpine' : 'arid';
  if (presetId === 'ardennes') return 'northern-classics';
  if (presetId in BIOME_CLUTTER_SPECS) return presetId as SceneryBiomeId;
  return 'french-countryside';
}

function resolveBiomeId(
  course: CourseRoute,
  themeOrPreset?: SceneryPresetId | RouteTheme | string | null,
  lat?: number,
  lon?: number,
  baseElevM?: number
): SceneryBiomeId {
  let resolved: SceneryBiomeId;
  if (typeof themeOrPreset === 'string') {
    if (
      themeOrPreset === 'alpine-foothills' ||
      themeOrPreset === 'front-range' ||
      themeOrPreset === 'ardennes' ||
      themeOrPreset in BIOME_CLUTTER_SPECS
    ) {
      resolved = mapPresetToBiomeId(themeOrPreset, baseElevM);
    } else {
      const presetId = resolveCourseSceneryConfig(
        course,
        (themeOrPreset ?? course.theme) as RouteTheme | undefined
      ).preset.id;
      resolved = mapPresetToBiomeId(presetId, baseElevM);
    }
  } else {
    const presetId = resolveCourseSceneryConfig(
      course,
      (themeOrPreset ?? course.theme) as RouteTheme | undefined
    ).preset.id;
    resolved = mapPresetToBiomeId(presetId, baseElevM);
  }
  if (
    (resolved === 'arid' || resolved === 'desert') &&
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    isWesternNorthAmerica(lat, lon) &&
    (baseElevM ?? 0) >= 2050
  ) {
    return 'alpine';
  }
  return resolved;
}

/**
 * Merges colored non-indexed sub-geometries into a single BufferGeometry with `color` attributes.
 */
function mergeColoredParts(
  parts: Array<{ geom: THREE.BufferGeometry; color: number }>
): THREE.BufferGeometry {
  const expanded: Array<{ pos: Float32Array; norm: Float32Array; col: Float32Array }> = [];
  let totalVerts = 0;
  const c = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const count = posAttr.count;
    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    c.setHex(parts[i].color);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);
      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);
      col[k] = c.r;
      col[k + 1] = c.g;
      col[k + 2] = c.b;
    }

    expanded.push({ pos, norm, col });
    totalVerts += count;
    if (src !== parts[i].geom) src.dispose();
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);
  let off = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, off);
    outNorm.set(expanded[i].norm, off);
    outCol.set(expanded[i].col, off);
    off += expanded[i].pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

// ============================================================================
// Low-Poly Clutter Geometries
// ============================================================================

function createGrassTuftGeometry(): THREE.BufferGeometry {
  // 2 crossed alpha-cutout multi-blade grass tuft cards (4 triangles total) with baked vertex-color
  // root darkening (0.60 at soil root -> 1.05 sunlit tip) for free ambient occlusion and 33% less overdraw.
  const planes = 2;
  const verts = planes * 6;
  const pos = new Float32Array(verts * 3);
  const norm = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const col = new Float32Array(verts * 3);
  let p = 0;
  let u = 0;

  const pushVert = (
    vx: number,
    vy: number,
    vz: number,
    nx: number,
    ny: number,
    nz: number,
    uCoord: number,
    vCoord: number,
    lum: number
  ) => {
    pos[p] = vx;
    pos[p + 1] = vy;
    pos[p + 2] = vz;
    norm[p] = nx;
    norm[p + 1] = ny;
    norm[p + 2] = nz;
    col[p] = lum;
    col[p + 1] = lum;
    col[p + 2] = lum;
    p += 3;
    uv[u] = uCoord;
    uv[u + 1] = vCoord;
    u += 2;
  };

  for (let k = 0; k < planes; k++) {
    const ang = k * (Math.PI * 0.5) + 0.24;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const hw = 0.72;
    const yBot = -0.10;
    const yTop = 1.04;
    // Slight organic lean per crossed card so clusters look ruffled by summer breeze
    const leanX = -sa * 0.14;
    const leanZ = ca * 0.14;

    const xL = -hw * ca;
    const zL = -hw * sa;
    const xR = hw * ca;
    const zR = hw * sa;

    // Strong vertex-color root darkening for free contact AO against the gravel/verge soil
    const baseLum = 0.60;
    const topLum = 1.05;

    pushVert(xL, yBot, zL, -ca * 0.25, 0.94, -sa * 0.25, 0, 0, baseLum);
    pushVert(xR, yBot, zR, ca * 0.25, 0.94, sa * 0.25, 1, 0, baseLum);
    pushVert(xR + leanX, yTop, zR + leanZ, ca * 0.18, 0.97, sa * 0.18, 1, 1, topLum);

    pushVert(xL, yBot, zL, -ca * 0.25, 0.94, -sa * 0.25, 0, 0, baseLum);
    pushVert(xR + leanX, yTop, zR + leanZ, ca * 0.18, 0.97, sa * 0.18, 1, 1, topLum);
    pushVert(xL + leanX, yTop, zL + leanZ, -ca * 0.18, 0.97, -sa * 0.18, 0, 1, topLum);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

function createWildflowerGeometry(): THREE.BufferGeometry {
  // Compact, grass-level field flower cluster: slim stems (y in [-0.04..0.28])
  // topped with delicate small flower specks (never oversized mushroom umbrellas).
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  for (let k = 0; k < 3; k++) {
    const ang = (k * Math.PI * 2) / 3 + 0.35;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);

    const stemPos = new Float32Array([
      -0.055 * ca,
      -0.04,
      -0.055 * sa,
      0.055 * ca,
      -0.04,
      0.055 * sa,
      0.075 * ca - 0.025 * sa,
      0.24 + (k % 2) * 0.05,
      0.075 * sa + 0.025 * ca,
    ]);
    const stem = new THREE.BufferGeometry();
    stem.setAttribute('position', new THREE.BufferAttribute(stemPos, 3));
    stem.computeVertexNormals();
    parts.push({ geom: stem, color: 0x4a7d34 });

    const bloom = new THREE.OctahedronGeometry(0.065, 0);
    bloom.scale(1.15, 0.72, 1.15);
    bloom.translate(
      0.075 * ca - 0.025 * sa,
      0.26 + (k % 2) * 0.055,
      0.075 * sa + 0.025 * ca
    );
    parts.push({ geom: bloom, color: 0xffffff });
  }

  return mergeColoredParts(parts);
}

function createBushGeometry(): THREE.BufferGeometry {
  // Volumetric crossed alpha-cutout botanical shrub/wattle leaf-cluster cards (4 intersecting cards = 8 triangles)
  // rooted -0.18m into terrain/verge with spherical outward normals for soft organic sunlight shading.
  const cards: ReadonlyArray<{
    cx: number;
    cy: number;
    cz: number;
    hw: number;
    hh: number;
    yaw: number;
    pitch: number;
  }> = [
    { cx: 0.0, cy: 0.44, cz: 0.0, hw: 0.92, hh: 0.66, yaw: 0.18, pitch: 0.16 },
    { cx: 0.0, cy: 0.44, cz: 0.0, hw: 0.90, hh: 0.64, yaw: 1.72, pitch: -0.14 },
    { cx: 0.24, cy: 0.38, cz: 0.16, hw: 0.78, hh: 0.56, yaw: 0.94, pitch: 0.52 },
    { cx: -0.10, cy: 0.64, cz: -0.08, hw: 0.84, hh: 0.70, yaw: 2.38, pitch: 1.05 },
  ];

  const totalVerts = cards.length * 6;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const col = new Float32Array(totalVerts * 3);
  let p = 0;
  let u = 0;

  const pushVert = (vx: number, vy: number, vz: number, uCoord: number, vCoord: number) => {
    pos[p] = vx;
    pos[p + 1] = vy;
    pos[p + 2] = vz;

    let nx = vx;
    let ny = (vy - 0.30) * 0.9 + 0.58;
    let nz = vz;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    norm[p] = nx;
    norm[p + 1] = ny;
    norm[p + 2] = nz;

    const hT = clamp((vy + 0.15) / 1.15, 0, 1);
    const lum = 0.64 + hT * 0.44;
    col[p] = lum * (0.98 + hT * 0.04);
    col[p + 1] = lum * (0.99 + hT * 0.02);
    col[p + 2] = lum * (0.96 - hT * 0.02);
    p += 3;

    uv[u] = uCoord;
    uv[u + 1] = vCoord;
    u += 2;
  };

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const cosY = Math.cos(c.yaw);
    const sinY = Math.sin(c.yaw);
    const cosP = Math.cos(c.pitch);
    const sinP = Math.sin(c.pitch);

    const rx = cosY * c.hw;
    const rz = -sinY * c.hw;
    const ux = sinY * sinP * c.hh;
    const uy = cosP * c.hh;
    const uz = cosY * sinP * c.hh;

    const x00 = c.cx - rx - ux;
    const y00 = c.cy - uy;
    const z00 = c.cz - rz - uz;

    const x10 = c.cx + rx - ux;
    const y10 = c.cy - uy;
    const z10 = c.cz + rz - uz;

    const x11 = c.cx + rx + ux;
    const y11 = c.cy + uy;
    const z11 = c.cz + rz + uz;

    const x01 = c.cx - rx + ux;
    const y01 = c.cy + uy;
    const z01 = c.cz - rz + uz;

    pushVert(x00, y00, z00, 0, 0);
    pushVert(x10, y10, z10, 1, 0);
    pushVert(x11, y11, z11, 1, 1);

    pushVert(x00, y00, z00, 0, 0);
    pushVert(x11, y11, z11, 1, 1);
    pushVert(x01, y01, z01, 0, 1);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

function createBoulderGeometry(): THREE.BufferGeometry {
  // Organic multi-lobe rounded boulders (zero boxes/trapezoids) rooted -0.24m below ground
  const buildRockPart = (
    radius: number,
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number,
    rotY: number,
    phase: number,
    detail: 0 | 1
  ): THREE.BufferGeometry => {
    const g = new THREE.IcosahedronGeometry(radius, detail);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 3) {
      const ux = arr[i];
      const uy = arr[i + 1];
      const uz = arr[i + 2];
      const invR = 1 / Math.max(1e-4, Math.hypot(ux, uy, uz));
      const nx = ux * invR;
      const ny = uy * invR;
      const nz = uz * invR;
      const disp =
        1.0 +
        0.18 * Math.sin(nx * 2.9 + phase) * Math.cos(nz * 2.6 - phase * 0.7) +
        0.11 * Math.cos(ny * 3.4 + nx * 2.1 + phase * 1.3);
      arr[i] = ux * sx * disp;
      arr[i + 1] = uy < 0 ? uy * sy * 0.92 * disp : uy * sy * disp;
      arr[i + 2] = uz * sz * disp;
    }
    g.rotateY(rotY);
    g.translate(tx, ty, tz);
    g.computeVertexNormals();
    return g;
  };

  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [
    { geom: buildRockPart(0.68, 1.28, 0.74, 1.02, 0, 0.14, 0, 0.42, 0.7, 1), color: 0xf6f4f0 },
    { geom: buildRockPart(0.46, 1.20, 0.62, 0.94, 0.48, 0.04, -0.22, 1.65, 2.3, 1), color: 0xe2dfd9 },
    { geom: buildRockPart(0.36, 1.18, 0.58, 0.92, -0.52, -0.02, 0.24, 2.55, 4.1, 0), color: 0xd8d5ce },
  ];

  const merged = mergeColoredParts(parts);
  merged.computeBoundingBox();
  if (merged.boundingBox && merged.boundingBox.min.y > -0.50) {
    merged.translate(0, -0.50 - merged.boundingBox.min.y, 0);
    merged.computeBoundingBox();
  }
  return merged;
}

function createGuardrailGeometry(kind: RailArchetype): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const beamCol = kind === 'timber' ? 0x916a46 : 0xd0d7e0;
  const postCol = kind === 'timber' ? 0x6b4b32 : 0x64748b;

  // Vertical support post placed just behind the continuous extruded rail beam (local -X points outward)
  const post = new THREE.BoxGeometry(0.11, 1.24, 0.12);
  post.translate(-0.08, 0.17, 0); // extends down to -0.45m and rises to +0.79m
  parts.push({ geom: post, color: postCol });

  // Offset blockout bracket bridging the support post to the back face of the continuous beam
  const bracket = new THREE.BoxGeometry(0.08, 0.22, 0.14);
  bracket.translate(-0.03, 0.64, 0);
  parts.push({ geom: bracket, color: beamCol });

  return mergeColoredParts(parts);
}

function createDelineatorPostGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const trunk = new THREE.BoxGeometry(0.14, 1.25, 0.08);
  trunk.translate(0, 0.36, 0); // -0.265m to +0.985m
  parts.push({ geom: trunk, color: 0xf1f5f9 });

  const cap = new THREE.BoxGeometry(0.15, 0.20, 0.10);
  cap.translate(0, 0.80, 0);
  parts.push({ geom: cap, color: 0xf97316 });

  const stripe = new THREE.BoxGeometry(0.15, 0.10, 0.09);
  stripe.translate(0, 0.42, 0);
  parts.push({ geom: stripe, color: 0x334155 });

  return mergeColoredParts(parts);
}

/**
 * Authentic Australian rural white reflective guide post (Adelaide Hills / Fox Creek Rd):
 * Slender white flat-blade post rooted -0.28m below grade with a crisp crimson reflector strip
 * and silver-white delineator tab near the top.
 */
function createAustralianGuidePostGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const post = new THREE.BoxGeometry(0.105, 1.28, 0.048);
  post.translate(0, 0.36, 0); // -0.28m to +1.00m
  parts.push({ geom: post, color: 0xf5f7fa });

  const redReflector = new THREE.BoxGeometry(0.114, 0.13, 0.058);
  redReflector.translate(0, 0.86, 0);
  parts.push({ geom: redReflector, color: 0xdc2626 });

  const whiteReflector = new THREE.BoxGeometry(0.112, 0.07, 0.056);
  whiteReflector.translate(0, 0.72, 0);
  parts.push({ geom: whiteReflector, color: 0xe2e8f0 });

  return mergeColoredParts(parts);
}

function createSafetyConeGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  // Heavy rubber base plinth
  const base = new THREE.BoxGeometry(0.36, 0.05, 0.36);
  base.translate(0, 0.025, 0);
  parts.push({ geom: base, color: 0xc2410c });

  // Lower safety orange skirt
  const lower = new THREE.CylinderGeometry(0.11, 0.145, 0.24, 6);
  lower.translate(0, 0.17, 0);
  parts.push({ geom: lower, color: 0xff5500 });

  // Reflective white safety collar band
  const collar = new THREE.CylinderGeometry(0.082, 0.112, 0.17, 6);
  collar.translate(0, 0.375, 0);
  parts.push({ geom: collar, color: 0xf8fafc });

  // Upper safety orange cone tip
  const tip = new THREE.CylinderGeometry(0.042, 0.082, 0.19, 6);
  tip.translate(0, 0.555, 0);
  parts.push({ geom: tip, color: 0xff5500 });

  return mergeColoredParts(parts);
}

function createFenceOrWallGeometry(kind: FenceArchetype): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  if (kind === 'stoneWall') {
    const wall = new THREE.BoxGeometry(0.46, 1.28, 9.9);
    wall.translate(0, 0.24, 0); // rooted -0.40m
    parts.push({ geom: wall, color: 0x9c968a });

    const cap = new THREE.BoxGeometry(0.54, 0.14, 9.96);
    cap.translate(0, 0.90, 0);
    parts.push({ geom: cap, color: 0xb8b2a6 });
  } else if (kind === 'postFence') {
    // Authentic rural weathered timber-post & 4-strand taut galvanized wire farm fence
    for (const pz of [-3.4, 0.0, 3.4]) {
      const post = new THREE.CylinderGeometry(0.068, 0.088, 1.52, 5);
      post.translate(0, 0.36, pz); // rooted -0.40m to +1.12m
      parts.push({ geom: post, color: 0x7d6c5a });
    }
    // Thin taut galvanized steel farm wire strands
    for (const wy of [0.34, 0.56, 0.78, 1.00]) {
      const strand = new THREE.BoxGeometry(0.022, 0.022, 9.85);
      strand.translate(0, wy, 0);
      parts.push({ geom: strand, color: 0x9aa4ae });
    }
  } else {
    for (const pz of [-4.0, -2.0, 0.0, 2.0, 4.0]) {
      const post = new THREE.BoxGeometry(0.14, 1.55, 0.14);
      post.translate(0, 0.36, pz); // rooted -0.415m
      parts.push({ geom: post, color: 0x6b4c35 });
    }
    const rTop = new THREE.BoxGeometry(0.08, 0.11, 9.9);
    rTop.translate(0, 0.96, 0);
    parts.push({ geom: rTop, color: 0x8a6447 });

    const rBot = new THREE.BoxGeometry(0.08, 0.11, 9.9);
    rBot.translate(0, 0.58, 0);
    parts.push({ geom: rBot, color: 0x7d5a3f });
  }

  return mergeColoredParts(parts);
}

function createUtilityPoleGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const mast = new THREE.CylinderGeometry(0.11, 0.16, 7.0, 5);
  mast.translate(0, 3.05, 0); // -0.45m anchor
  parts.push({ geom: mast, color: 0x664c38 });

  const arm = new THREE.BoxGeometry(1.5, 0.14, 0.14);
  arm.translate(0, 6.2, 0);
  parts.push({ geom: arm, color: 0x544030 });

  for (const ix of [-0.6, 0.6]) {
    const ins = new THREE.CylinderGeometry(0.06, 0.06, 0.16, 5);
    ins.translate(ix, 6.34, 0);
    parts.push({ geom: ins, color: 0xcbd5e1 });
  }

  return mergeColoredParts(parts);
}

/**
 * Dense, camera-centered sliding-window roadside ground cover system (zero per-frame allocations).
 * Populates 6 instanced biome-matched layers across recycled 20m slice ring buffers (`-110m..+520m`):
 * 1. Roadside grass blade tufts & wildflowers (~2,200 active instances)
 * 2. Low-poly bushes, chaparral & organic hedgerows (~850 active instances)
 * 3. Faceted boulders & cut-bank stone outcrops (~360 active instances)
 * 4. Guardrails on drop-offs, reflector delineators, km markers, rural fences/stone walls, & poles (~320 active)
 * 5. Near-corridor accent trees & windbreaks (~220 active)
 */
export class RoadsideClutter3D {
  public readonly root: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.MeshLambertMaterial[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly foliageAtlases = new Map<FoliageTextureFamily, THREE.DataTexture>();
  private readonly layerMeshes: THREE.InstancedMesh[] = [];
  private readonly layerNeedsMatrixUpload = new Uint8Array(LAYER_COUNT);
  private readonly layerNeedsColorUpload = new Uint8Array(LAYER_COUNT);
  private readonly sliceWriteCursors = new Int32Array(LAYER_COUNT);
  private readonly farSlotActiveCounts = new Int32Array(SLICE_RING_COUNT * LAYER_COUNT);
  private readonly nearSlotActiveCounts = new Int32Array(NEAR_SLICE_RING_COUNT * LAYER_COUNT);
  private readonly grassSlotActiveCounts = new Int32Array(GRASS_SLICE_RING_COUNT * LAYER_COUNT);
  private readonly layerActiveTotals = new Int32Array(LAYER_COUNT);
  private readonly tmpConeSphere = new THREE.Sphere();

  private readonly farSlotSliceId = new Int32Array(SLICE_RING_COUNT);
  private readonly nearSlotSliceId = new Int32Array(NEAR_SLICE_RING_COUNT);
  private readonly grassSlotSliceId = new Int32Array(GRASS_SLICE_RING_COUNT);
  private readonly farSlotDirty = new Uint8Array(SLICE_RING_COUNT);
  private readonly nearSlotDirty = new Uint8Array(NEAR_SLICE_RING_COUNT);
  private readonly grassSlotDirty = new Uint8Array(GRASS_SLICE_RING_COUNT);
  private lastMinFarSlice = 1;
  private lastMaxFarSlice = 0;
  private lastMinNearSlice = 1;
  private lastMaxNearSlice = 0;
  private lastMinGrassSlice = 1;
  private lastMaxGrassSlice = 0;
  private lastCamSlice = INVALID_SLICE_ID;
  private hasInitializedWindow = false;
  private hasPendingSliceWork = false;

  private spline: CourseSpline3D | null = null;
  private terrain: Terrain3D | null = null;
  private osmData: OsmSceneryDataset3D | null = null;
  private climateProfile: RouteClimateProfile | null = null;
  private hasWarmYuccaGeom = false;
  private biomeId: SceneryBiomeId = 'french-countryside';
  private spec: BiomeClutterSpec = BIOME_CLUTTER_SPECS['french-countryside'];
  private seed = 0;
  private treelineM = 2250;
  private isWesternMontane = false;
  private isAustralia = false;
  private minValidSlice = 0;
  private maxValidSlice = -1;
  private seaLevelY: number | null = null;
  private disposed = false;

  private readonly buildingCells = new Set<number>();
  private readonly buildingsBySlice = new Map<number, OsmBuildingFootprint3D[]>();
  private osmBuildingIndex: OsmBuildingSpatialIndex | null = null;
  private barrierChutes: Array<{ startM: number; endM: number }> = [];
  private bridgeSpans: Array<{ startM: number; endM: number }> = [];
  private course: CourseRoute | null = null;

  // Course-specific tree, post & scrub meshes (swapped cleanly when biome, region, or snowline changes)
  private readonly foliageTimeUniform = { value: 0 };
  private readonly cameraPosUniform = { value: new THREE.Vector3() };
  private readonly grassFadeUniforms = createDistanceFadeUniforms(65, 105, 10, 0);
  private readonly treeDitherUniforms = createDistanceFadeUniforms(210, 295, 28, 0.55);
  private treePrimaryMat: THREE.MeshLambertMaterial | null = null;
  private treeSecondaryMat: THREE.MeshLambertMaterial | null = null;
  private coniferOpaqueMat: THREE.MeshLambertMaterial | null = null;
  private midgroundTreeMat: THREE.MeshLambertMaterial | null = null;
  private treeTrunkMat: THREE.MeshLambertMaterial | null = null;
  private treePrimaryGeom: THREE.BufferGeometry | null = null;
  private treeSecondaryGeom: THREE.BufferGeometry | null = null;
  private treePrimaryTrunkGeom: THREE.BufferGeometry | null = null;
  private treeSecondaryTrunkGeom: THREE.BufferGeometry | null = null;
  private coniferSpruceGeom: THREE.BufferGeometry | null = null;
  private coniferFirGeom: THREE.BufferGeometry | null = null;
  private treeAIsConifer = false;
  private treeBIsConifer = false;
  private activeTreeA: TreeArchetype = 'deciduous';
  private activeTreeB: TreeArchetype = 'pine';
  private enhancedSceneryV1 = true;
  private midgroundTreeGeom: THREE.BufferGeometry | null = null;
  private outcropGeom: THREE.BufferGeometry | null = null;
  private desertScrubGeom: THREE.BufferGeometry | null = null;
  private midgroundOutcropGeom: THREE.BufferGeometry | null = null;
  private fenceMeshGeom: THREE.BufferGeometry | null = null;
  private railMeshGeom: THREE.BufferGeometry | null = null;
  private postMeshGeom: THREE.BufferGeometry | null = null;
  private coneGeom: THREE.BufferGeometry | null = null;
  private coneMat: THREE.MeshLambertMaterial | null = null;
  private coneMesh: THREE.InstancedMesh | null = null;

  // Scratch buffers for deterministic roadside tree anchors & zero-GC slice updates
  private readonly sliceTreeAnchorsX = new Float32Array(32);
  private readonly sliceTreeAnchorsY = new Float32Array(32);
  private readonly sliceTreeAnchorsZ = new Float32Array(32);
  private readonly sliceTreeAnchorsSalt = new Int32Array(32);
  private readonly sliceTreeAnchorsScale = new Float32Array(32);
  private readonly tmpYardOffsets: Array<{ dx: number; dz: number }> = [
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
  ];
  private readonly tmpFrame = createRoadFrame3D();
  private readonly tmpSwitchback = createSwitchbackSideSample3D();
  private readonly tmpRoadProfile = createRoadProfileSample3D();
  private readonly tmpRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly tmpClimate: RouteClimateInterpolated = {
    aridityIndex: 35,
    meanTempC: 14,
    precipMm: 840,
    band: 'humid',
  };
  private readonly tmpWeights: ClimateClutterWeights = {
    treeWeight: 0.55,
    shrubWeight: 0.2,
    rockWeight: 0.1,
    grassWeight: 0.15,
    allowWarmDesertYucca: false,
    isAboveTreeline: false,
  };
  private readonly tmpSatSample: SatelliteCoverSample = createSatelliteCoverSample();
  private readonly tmpWaterSatSample: SatelliteCoverSample = createSatelliteCoverSample();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpBasis = new THREE.Matrix4();
  private readonly tmpX = new THREE.Vector3();
  private readonly tmpY = new THREE.Vector3();
  private readonly tmpZ = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpSatColor = new THREE.Color();
  private graphicsPreset: GraphicsPresetTier = 'high';

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'roadside-clutter-3d-root';
    this.farSlotSliceId.fill(INVALID_SLICE_ID);
    this.nearSlotSliceId.fill(INVALID_SLICE_ID);
    this.grassSlotSliceId.fill(INVALID_SLICE_ID);
    this.initStaticLayers();
  }

  private initStaticLayers(): void {

    const makeRingMesh = (
      name: string,
      layerIdx: number,
      geom: THREE.BufferGeometry,
      mat: THREE.MeshLambertMaterial
    ): THREE.InstancedMesh => {
      const tier = LAYER_TIER[layerIdx];
      const ringCount =
        tier === TIER_GRASS
          ? GRASS_SLICE_RING_COUNT
          : tier === TIER_NEAR
            ? NEAR_SLICE_RING_COUNT
            : SLICE_RING_COUNT;
      const cap = ringCount * PER_SLICE_CAPS[layerIdx];
      const mesh = new THREE.InstancedMesh(geom, mat, cap);
      mesh.name = name;
      mesh.visible = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      for (let i = 0; i < cap; i++) {
        mesh.setMatrixAt(i, ZERO_MATRIX);
        mesh.setColorAt(i, WHITE_COLOR);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor.needsUpdate = true;
      }
      this.layerMeshes[layerIdx] = mesh;
      this.root.add(mesh);
      return mesh;
    };

    // Bake procedural alpha-cutout botanical foliage & grass atlases (zero network calls)
    const grassTex = createGrassTuftTexture(4);
    this.textures.push(grassTex);
    const families: readonly FoliageTextureFamily[] = [
      'broadleaf',
      'conifer',
      'mediterranean',
      'eucalyptus',
      'shrub',
    ];
    for (let fi = 0; fi < families.length; fi++) {
      const fam = families[fi];
      const tex = createFoliageAtlasTexture(fam, 4);
      this.foliageAtlases.set(fam, tex);
      this.textures.push(tex);
    }

    // 1. Alpha-textured multi-blade swaying roadside grass tufts (grow from y=0 with per-instance jitter)
    const grassMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: grassTex,
      transparent: false,
      alphaTest: 0.42,
      vertexColors: true,
      flatShading: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    attachFoliageWindShader(grassMat, this.foliageTimeUniform, 'clutter-grass-wind', {
      swayStartY: 0.04,
      swayStrength: 0.85,
    });
    applyDistanceFade(grassMat, {
      mode: 'grow',
      uniforms: this.grassFadeUniforms,
      cacheKey: 'clutter-grass',
    });
    const grassGeom = createGrassTuftGeometry();
    this.materials.push(grassMat);
    this.geometries.push(grassGeom);
    makeRingMesh('clutter-grass', LAYER_GRASS, grassGeom, grassMat);

    // 2. Wildflowers (DoubleSide leaves + blossom tint shader on upper tips y > 0.48 + grow fade)
    const flowerMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: false,
      vertexColors: true,
      flatShading: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    flowerMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
          float isBloom = step(0.48, position.y);
          vColor.rgb = mix(color.rgb, instanceColor.rgb, isBloom);
        #endif`
      );
    };
    flowerMat.customProgramCacheKey = () => 'clutter-wildflower';
    applyDistanceFade(flowerMat, {
      mode: 'grow',
      uniforms: this.grassFadeUniforms,
      cacheKey: 'clutter-flower',
    });
    const flowerGeom = createWildflowerGeometry();
    this.materials.push(flowerMat);
    this.geometries.push(flowerGeom);
    makeRingMesh('clutter-wildflowers', LAYER_FLOWER, flowerGeom, flowerMat);

    // 3. Alpha-textured botanical bushes & creekside native shrubs (smooth GPU grow fade)
    const bushMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: this.foliageAtlases.get('shrub')!,
      transparent: false,
      alphaTest: 0.44,
      vertexColors: true,
      flatShading: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    attachFoliageWindShader(bushMat, this.foliageTimeUniform, 'clutter-bush-wind', {
      swayStartY: 0.14,
      swayStrength: 0.55,
    });
    applyDistanceFade(bushMat, {
      mode: 'grow',
      uniforms: this.grassFadeUniforms,
      cacheKey: 'clutter-bush',
    });
    const bushGeom = createBushGeometry();
    this.materials.push(bushMat);
    this.geometries.push(bushGeom);
    makeRingMesh('clutter-bushes', LAYER_BUSH, bushGeom, bushMat);

    // 3B. Untextured faceted desert scrub material (for non-UV buildDesertScrubGeo)
    const desertScrubMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    applyDistanceFade(desertScrubMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-desert-scrub',
    });
    this.materials.push(desertScrubMat);

    // 4. Rocks & cut-bank boulders
    const rockMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    applyDistanceFade(rockMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-rock',
    });
    const rockGeom = createBoulderGeometry();
    this.materials.push(rockMat);
    this.geometries.push(rockGeom);
    makeRingMesh('clutter-rocks', LAYER_ROCK, rockGeom, rockMat);

    // 5. Furniture material (guardrails, regional guide posts, post-and-wire fences/walls, poles)
    const propMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    applyDistanceFade(propMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-prop',
    });
    this.materials.push(propMat);

    const railGeom = createGuardrailGeometry('metal');
    const postGeom = createDelineatorPostGeometry();
    const fenceGeom = createFenceOrWallGeometry('fence');
    const poleGeom = createUtilityPoleGeometry();
    this.railMeshGeom = railGeom;
    this.postMeshGeom = postGeom;
    this.fenceMeshGeom = fenceGeom;
    this.geometries.push(poleGeom);

    makeRingMesh('clutter-guardrails', LAYER_GUARDRAIL, railGeom, propMat);
    makeRingMesh('clutter-posts', LAYER_POST, postGeom, propMat);
    makeRingMesh('clutter-fences', LAYER_FENCE, fenceGeom, propMat);
    makeRingMesh('clutter-poles', LAYER_POLE, poleGeom, propMat);

    // 6. Hero roadside accent trees (opaque Bayer 4x4 dither with per-instance jitter & horizon haze)
    const treePrimaryMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: this.foliageAtlases.get('broadleaf')!,
      transparent: false,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    attachFoliageWindShader(treePrimaryMat, this.foliageTimeUniform, 'clutter-tree-a-foliage-wind');
    applyDistanceFade(treePrimaryMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-tree-a',
    });
    this.treePrimaryMat = treePrimaryMat;
    this.materials.push(treePrimaryMat);

    const treeSecondaryMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: this.foliageAtlases.get('conifer')!,
      transparent: false,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    attachFoliageWindShader(treeSecondaryMat, this.foliageTimeUniform, 'clutter-tree-b-foliage-wind');
    applyDistanceFade(treeSecondaryMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-tree-b',
    });
    this.treeSecondaryMat = treeSecondaryMat;
    this.materials.push(treeSecondaryMat);

    const treeTrunkMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      transparent: false,
      vertexColors: true,
      flatShading: true,
      fog: true,
    });
    applyDistanceFade(treeTrunkMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-tree-trunk',
    });
    this.treeTrunkMat = treeTrunkMat;
    this.materials.push(treeTrunkMat);

    const coniferOpaqueMat = createOpaqueConiferMaterial(
      this.foliageTimeUniform,
      this.treeDitherUniforms,
      'clutter-conifer-opaque'
    );
    this.coniferOpaqueMat = coniferOpaqueMat;
    this.materials.push(coniferOpaqueMat);

    const pairA = buildPairedTreeGeometry('deciduous', {
      blendCrownNormals: this.enhancedSceneryV1,
    });
    const pairB = buildPairedTreeGeometry('pine', {
      blendCrownNormals: this.enhancedSceneryV1,
    });
    this.treePrimaryGeom = pairA.foliageGeo;
    this.treeSecondaryGeom = pairB.foliageGeo;
    this.treePrimaryTrunkGeom = pairA.trunkGeo;
    this.treeSecondaryTrunkGeom = pairB.trunkGeo;
    this.coniferSpruceGeom = buildStylizedConiferVariantGeometry(0, 401, false);
    this.coniferFirGeom = buildStylizedConiferVariantGeometry(2, 409, false);

    makeRingMesh('clutter-trees-a', LAYER_TREE_A, this.treePrimaryGeom, treePrimaryMat);
    makeRingMesh('clutter-trees-b', LAYER_TREE_B, this.treeSecondaryGeom, treeSecondaryMat);
    makeRingMesh('clutter-trees-a-trunk', LAYER_TREE_A_TRUNK, this.treePrimaryTrunkGeom, treeTrunkMat);
    makeRingMesh('clutter-trees-b-trunk', LAYER_TREE_B_TRUNK, this.treeSecondaryTrunkGeom, treeTrunkMat);
    makeRingMesh('clutter-conifer-spruce', LAYER_CONIFER_SPRUCE, this.coniferSpruceGeom, coniferOpaqueMat);
    makeRingMesh('clutter-conifer-fir', LAYER_CONIFER_FIR, this.coniferFirGeom, coniferOpaqueMat);

    // 6B. Single-draw-call Biome-Aware Midground Forest Silhouette Carpet (dithered smoothly into fog)
    const midgroundTreeMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      map: this.foliageAtlases.get('conifer')!,
      transparent: false,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    attachFoliageWindShader(midgroundTreeMat, this.foliageTimeUniform, 'clutter-midground-tree-wind', {
      swayStartY: 2.2,
      swayStrength: 0.75,
      trunkUvBypass: true,
    });
    applyDistanceFade(midgroundTreeMat, {
      mode: 'dither',
      uniforms: this.treeDitherUniforms,
      cacheKey: 'clutter-midground-tree',
    });
    this.midgroundTreeMat = midgroundTreeMat;
    this.materials.push(midgroundTreeMat);

    this.midgroundTreeGeom = buildMidgroundTreeSilhouetteGeo(707, 'conifer');
    makeRingMesh('clutter-midground-trees', LAYER_MIDGROUND_TREE, this.midgroundTreeGeom, midgroundTreeMat);

    // 6C. Multi-slab layered rock outcrops, splayed desert scrub, and midground outcrop+scrub silhouettes
    this.outcropGeom = buildLayeredOutcropGeo(809);
    this.geometries.push(this.outcropGeom);
    makeRingMesh('clutter-outcrops', LAYER_OUTCROP, this.outcropGeom, rockMat);

    this.desertScrubGeom = buildDesertScrubGeo(false, 853);
    makeRingMesh('clutter-desert-scrub', LAYER_DESERT_SCRUB, this.desertScrubGeom, desertScrubMat);

    this.midgroundOutcropGeom = buildMidgroundOutcropScrubGeo(911);
    this.geometries.push(this.midgroundOutcropGeom);
    makeRingMesh('clutter-midground-outcrops', LAYER_MIDGROUND_OUTCROP, this.midgroundOutcropGeom, rockMat);

    // 7. Centerline safety cones for out-and-back / turnaround courses
    this.coneGeom = createSafetyConeGeometry();
    this.coneMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: false,
      fog: true,
    });
    this.materials.push(this.coneMat);
  }

  public configureForCourse(
    spline: CourseSpline3D,
    terrain: Terrain3D,
    osmData: OsmSceneryDataset3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    climateProfile?: RouteClimateProfile
  ): void {
    if (this.disposed) return;

    const biomeId = resolveBiomeId(
      course,
      biome ?? course.theme,
      spline.meanLat,
      spline.originLon,
      spline.baseElevationM
    );
    const nextSpec = BIOME_CLUTTER_SPECS[biomeId] ?? BIOME_CLUTTER_SPECS['french-countryside'];

    this.spline = spline;
    this.terrain = terrain;
    this.course = course;
    this.biomeId = biomeId;
    this.spec = nextSpec;
    this.climateProfile =
      climateProfile ?? getImmediateRouteClimateProfile(course, biome ?? course.theme);
    this.syncDesertScrubYuccaVariant();
    this.seed = hashString(course.id || course.name || biomeId);
    this.treelineM = computeGeographicTreelineM(spline.meanLat, spline.originLon);
    this.isWesternMontane =
      !nextSpec.isArid &&
      isWesternNorthAmerica(spline.meanLat, spline.originLon) &&
      spline.baseElevationM >= 1500 &&
      spline.baseElevationM <= 3550;
    this.isAustralia = isAustraliaRegion(
      spline.meanLat,
      spline.originLon,
      `${course.id} ${course.name} ${course.description ?? ''}`
    );
    this.minValidSlice = Math.floor(spline.minDistM / SLICE_LEN_M);
    this.maxValidSlice = Math.floor(spline.maxDistM / SLICE_LEN_M);
    this.seaLevelY = terrain.getSeaLevelSceneY();

    // Precompute barrier chutes so Start, Sprint, KOM, and Finish chutes keep crisp clean shoulders
    const totalM = spline.totalDistanceM;
    const isCircuit = spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0;
    const canonicalEndM = isCircuit
      ? Math.min(totalM, spline.circuitRejoinDistM + spline.circuitLoopLengthM)
      : totalM;
    const banners = resolveRouteBanners(course);
    const chutes: Array<{ startM: number; endM: number }> = [];
    if (!spline.hasWrappedLeadIn) {
      chutes.push({ startM: -40, endM: 140 });
    }
    if (!isCircuit) {
      chutes.push({ startM: Math.max(0, totalM - 1200), endM: totalM + 60 });
    } else {
      const finishChuteLenM = Math.min(1200, Math.max(250, spline.circuitLoopLengthM * 0.45));
      chutes.push({
        startM: Math.max(spline.circuitRejoinDistM, canonicalEndM - finishChuteLenM),
        endM: canonicalEndM,
      });
      chutes.push({
        startM: spline.circuitRejoinDistM,
        endM: Math.min(canonicalEndM, spline.circuitRejoinDistM + 60),
      });
    }
    for (let i = 0; i < banners.length; i++) {
      const rawBm = banners[i].distanceKm * 1000;
      const bm = isCircuit ? spline.mapToCanonicalCircuitDistance(rawBm) : rawBm;
      chutes.push({ startM: bm - 65, endM: bm + 35 });
    }
    this.barrierChutes = chutes;

    // Swap dynamic biome- & region-specific geometries (rail, post, fence, paired trees & midground silhouettes)
    const useSnow = nextSpec.hasSnowPines && spline.baseElevationM > this.treelineM - 550;
    const treeA: TreeArchetype = this.isAustralia
      ? 'eucalyptus'
      : this.isWesternMontane
        ? useSnow
          ? 'snowPine'
          : 'pine'
        : useSnow && nextSpec.treePrimary === 'pine'
          ? 'snowPine'
          : nextSpec.treePrimary;
    const treeB: TreeArchetype = this.isAustralia
      ? 'deciduous'
      : this.isWesternMontane
        ? 'aspen'
        : useSnow && nextSpec.treeSecondary === 'pine'
          ? 'snowPine'
          : nextSpec.treeSecondary;

    const treeAIsConifer = treeA === 'pine' || treeA === 'snowPine';
    const treeBIsConifer = treeB === 'pine' || treeB === 'snowPine';
    this.treeAIsConifer = treeAIsConifer;
    this.treeBIsConifer = treeBIsConifer;
    this.activeTreeA = treeA;
    this.activeTreeB = treeB;
    const coniferSnow = treeA === 'snowPine' || treeB === 'snowPine';

    const normalOpts = { blendCrownNormals: this.enhancedSceneryV1 };
    const pairA = treeAIsConifer ? null : buildPairedTreeGeometry(treeA, normalOpts);
    const pairB = treeBIsConifer ? null : buildPairedTreeGeometry(treeB, normalOpts);
    const effectiveRailKind: RailArchetype =
      this.isWesternMontane || biomeId === 'alpine' ? 'metal' : nextSpec.railKind;
    const effectiveFenceKind: FenceArchetype = this.isAustralia ? 'postFence' : nextSpec.fenceKind;

    // Select biome-matched midground hillside silhouette (no alpine pine cones on Australian or deciduous hills!)
    const midStyle: MidgroundTreeSilhouetteStyle = this.isAustralia
      ? 'eucalyptus'
      : this.isWesternMontane || biomeId === 'alpine' || biomeId === 'nordic' || biomeId === 'east-asia'
        ? 'conifer'
        : 'broadleaf';
    const midAtlasFamily: FoliageTextureFamily = this.isAustralia
      ? 'eucalyptus'
      : midStyle === 'conifer'
        ? 'conifer'
        : biomeId === 'mediterranean' || biomeId === 'tuscany' || biomeId === 'arid' || biomeId === 'desert'
          ? 'mediterranean'
          : 'broadleaf';

    if (this.treePrimaryMat && this.coniferOpaqueMat) {
      if (treeAIsConifer) {
        this.layerMeshes[LAYER_TREE_A].material = this.coniferOpaqueMat;
      } else {
        this.treePrimaryMat.map = this.foliageAtlases.get(getFoliageTextureFamilyForTree(treeA))!;
        this.treePrimaryMat.needsUpdate = true;
        this.layerMeshes[LAYER_TREE_A].material = this.treePrimaryMat;
      }
    }
    if (this.treeSecondaryMat && this.coniferOpaqueMat) {
      if (treeBIsConifer) {
        this.layerMeshes[LAYER_TREE_B].material = this.coniferOpaqueMat;
      } else {
        this.treeSecondaryMat.map = this.foliageAtlases.get(getFoliageTextureFamilyForTree(treeB))!;
        this.treeSecondaryMat.needsUpdate = true;
        this.layerMeshes[LAYER_TREE_B].material = this.treeSecondaryMat;
      }
    }
    if (this.midgroundTreeMat) {
      this.midgroundTreeMat.map = this.foliageAtlases.get(midAtlasFamily)!;
      this.midgroundTreeMat.needsUpdate = true;
    }

    this.swapLayerGeometry(LAYER_GUARDRAIL, createGuardrailGeometry(effectiveRailKind), 'railMeshGeom');
    this.swapLayerGeometry(
      LAYER_POST,
      this.isAustralia ? createAustralianGuidePostGeometry() : createDelineatorPostGeometry(),
      'postMeshGeom'
    );
    this.swapLayerGeometry(LAYER_FENCE, createFenceOrWallGeometry(effectiveFenceKind), 'fenceMeshGeom');
    if (treeAIsConifer) {
      this.swapLayerGeometry(
        LAYER_TREE_A,
        buildStylizedConiferVariantGeometry(1, treeA === 'snowPine' ? 464 : 404, treeA === 'snowPine'),
        'treePrimaryGeom'
      );
    } else if (pairA) {
      this.swapLayerGeometry(LAYER_TREE_A, pairA.foliageGeo, 'treePrimaryGeom');
      this.swapLayerGeometry(LAYER_TREE_A_TRUNK, pairA.trunkGeo, 'treePrimaryTrunkGeom');
    }
    if (treeBIsConifer) {
      this.swapLayerGeometry(
        LAYER_TREE_B,
        buildStylizedConiferVariantGeometry(0, treeB === 'snowPine' ? 461 : 401, treeB === 'snowPine'),
        'treeSecondaryGeom'
      );
    } else if (pairB) {
      this.swapLayerGeometry(LAYER_TREE_B, pairB.foliageGeo, 'treeSecondaryGeom');
      this.swapLayerGeometry(LAYER_TREE_B_TRUNK, pairB.trunkGeo, 'treeSecondaryTrunkGeom');
    }
    if (treeAIsConifer || treeBIsConifer) {
      this.swapLayerGeometry(
        LAYER_CONIFER_SPRUCE,
        buildStylizedConiferVariantGeometry(0, coniferSnow ? 461 : 401, coniferSnow),
        'coniferSpruceGeom'
      );
      this.swapLayerGeometry(
        LAYER_CONIFER_FIR,
        buildStylizedConiferVariantGeometry(2, coniferSnow ? 469 : 409, coniferSnow),
        'coniferFirGeom'
      );
    }
    this.swapLayerGeometry(
      LAYER_MIDGROUND_TREE,
      buildMidgroundTreeSilhouetteGeo(707, midStyle),
      'midgroundTreeGeom'
    );

    this.buildCourseSafetyCones(spline);
    this.setOsmData(osmData);
  }

  private disposeCourseSafetyCones(): void {
    if (this.coneMesh) {
      this.root.remove(this.coneMesh);
      this.coneMesh.dispose();
      this.coneMesh = null;
    }
  }

  private buildCourseSafetyCones(spline: CourseSpline3D): void {
    this.disposeCourseSafetyCones();
    if (!this.coneGeom || !this.coneMat) return;

    const totalM =
      spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0
        ? Math.min(spline.totalDistanceM, spline.circuitRejoinDistM + spline.circuitLoopLengthM)
        : spline.totalDistanceM;
    const bulbs = spline.turnaroundBulbs;
    const coneCoords: number[] = [];
    const CONE_STEP_M = 18.0;
    const SURFACE_LIFT_M = 0.08;

    // 1. Place centerline cones every ~18m along canonical 'opposite-dir' spans
    for (let d = 18.0; d < totalM - 18.0; d += CONE_STEP_M) {
      if (spline.getOverlapTypeAtDistance(d) !== 'opposite-dir') continue;
      if (!spline.isCanonicalAtDistance(d)) continue;
      if (spline.isNearCrossingAtDistance(d, 10.0)) continue;

      let nearBulb = false;
      for (let b = 0; b < bulbs.length; b++) {
        if (Math.abs(d - bulbs[b].distM) < 22.0) {
          nearBulb = true;
          break;
        }
      }
      if (nearBulb) continue;

      spline.sampleRoadFrame(d, 0, this.tmpFrame);
      coneCoords.push(
        this.tmpFrame.position.x,
        this.tmpFrame.position.y + SURFACE_LIFT_M,
        this.tmpFrame.position.z
      );
    }

    // 2. Place a 5-cone island ring at the center of each 180-degree turnaround bulb
    for (let b = 0; b < bulbs.length; b++) {
      const bulb = bulbs[b];
      const ringRadius = Math.max(1.6, bulb.radiusM * 0.30);
      const ringCount = 5;
      for (let k = 0; k < ringCount; k++) {
        const angle = (k / ringCount) * Math.PI * 2;
        coneCoords.push(
          bulb.x + Math.cos(angle) * ringRadius,
          bulb.y + SURFACE_LIFT_M,
          bulb.z + Math.sin(angle) * ringRadius
        );
      }
    }

    const totalCones = Math.floor(coneCoords.length / 3);
    if (totalCones <= 0) return;

    const mesh = new THREE.InstancedMesh(this.coneGeom, this.coneMat, totalCones);
    mesh.name = 'clutter-safety-cones';
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    for (let i = 0; i < totalCones; i++) {
      const off = i * 3;
      this.composeUpYawMat(
        coneCoords[off],
        coneCoords[off + 1],
        coneCoords[off + 2],
        (i * 1.1) % (Math.PI * 2),
        1.0,
        1.0,
        1.0
      );
      mesh.setMatrixAt(i, this.tmpMat);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    this.coneMesh = mesh;
    this.root.add(mesh);
  }

  private swapLayerGeometry(
    layerIdx: number,
    nextGeom: THREE.BufferGeometry,
    field:
      | 'railMeshGeom'
      | 'postMeshGeom'
      | 'fenceMeshGeom'
      | 'treePrimaryGeom'
      | 'treeSecondaryGeom'
      | 'treePrimaryTrunkGeom'
      | 'treeSecondaryTrunkGeom'
      | 'coniferSpruceGeom'
      | 'coniferFirGeom'
      | 'midgroundTreeGeom'
      | 'desertScrubGeom'
  ): void {
    const oldGeom = this[field];
    this[field] = nextGeom;
    this.layerMeshes[layerIdx].geometry = nextGeom;
    if (oldGeom) {
      oldGeom.dispose();
    }
  }

  private syncDesertScrubYuccaVariant(): void {
    const samples = this.climateProfile?.samples ?? [];
    let allowYucca = false;
    for (let i = 0; i < samples.length; i++) {
      if (
        samples[i].aridityIndex < 12 &&
        samples[i].meanTempC > 13 &&
        samples[i].elevM < 2100
      ) {
        allowYucca = true;
        break;
      }
    }
    if (allowYucca !== this.hasWarmYuccaGeom) {
      this.hasWarmYuccaGeom = allowYucca;
      this.swapLayerGeometry(
        LAYER_DESERT_SCRUB,
        buildDesertScrubGeo(allowYucca, 853),
        'desertScrubGeom'
      );
    }
  }

  /**
   * Updates the active climate profile (e.g., when async Open-Meteo historical fetch resolves)
   * and queues a smooth <=1 slice/frame background refresh of active roadside clutter slices.
   */
  public setClimateProfile(profile: RouteClimateProfile): void {
    if (this.disposed) return;
    this.climateProfile = profile;
    this.syncDesertScrubYuccaVariant();
    this.queueActiveSlicesRefresh();
  }

  public getClimateProfile(): RouteClimateProfile | null {
    return this.climateProfile;
  }

  /**
   * Invoked when Stage A overview Esri satellite pixels become ready on Terrain3D.
   * Marks currently populated clutter slices dirty so they refresh at <=1 slice/frame.
   */
  public notifySatelliteOverviewReady(): void {
    if (this.disposed) return;
    this.queueActiveSlicesRefresh();
  }

  private queueActiveSlicesRefresh(): void {
    let anyActive = false;
    for (let slot = 0; slot < SLICE_RING_COUNT; slot++) {
      if (this.farSlotSliceId[slot] !== INVALID_SLICE_ID) {
        this.farSlotDirty[slot] = 1;
        anyActive = true;
      }
    }
    for (let slot = 0; slot < NEAR_SLICE_RING_COUNT; slot++) {
      if (this.nearSlotSliceId[slot] !== INVALID_SLICE_ID) {
        this.nearSlotDirty[slot] = 1;
        anyActive = true;
      }
    }
    for (let slot = 0; slot < GRASS_SLICE_RING_COUNT; slot++) {
      if (this.grassSlotSliceId[slot] !== INVALID_SLICE_ID) {
        this.grassSlotDirty[slot] = 1;
        anyActive = true;
      }
    }
    if (anyActive) {
      this.hasPendingSliceWork = true;
    }
  }

  public setOsmData(osmData: OsmSceneryDataset3D): void {
    this.osmData = osmData;
    this.buildingCells.clear();
    this.buildingsBySlice.clear();
    this.osmBuildingIndex = createBuildingSpatialIndex(osmData.buildings);
    if (this.spline && this.course) {
      this.bridgeSpans = collectBridgeAndWaterCausewaySpans(
        this.spline,
        osmData,
        this.terrain,
        this.course
      );
    }
    const buildings = osmData.buildings;
    const spline = this.spline;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const span = Math.max(1, Math.ceil(Math.max(b.widthM, b.depthM) / 22));
      const gx0 = Math.floor(b.x / 12);
      const gz0 = Math.floor(b.z / 12);
      for (let dx = -span; dx <= span; dx++) {
        for (let dz = -span; dz <= span; dz++) {
          this.buildingCells.add(packCellKey(gx0 + dx, gz0 + dz));
        }
      }
      if (spline && b.distToRoadM <= 75) {
        const hit = spline.queryNearestRoad(b.x, b.z, this.tmpRoadHit);
        const distM = hit
          ? spline.hasWrappedLeadOut
            ? spline.mapToCanonicalCircuitDistance(hit.distAlongCourseM)
            : hit.distAlongCourseM
          : -1;
        if (distM >= 0) {
          const bSlice = Math.floor(distM / SLICE_LEN_M);
          let list = this.buildingsBySlice.get(bSlice);
          if (!list) {
            list = [];
            this.buildingsBySlice.set(bSlice, list);
          }
          list.push(b);
        }
      }
    }
    this.invalidateAllSlices();
  }

  public setGraphicsPreset(tier: GraphicsPresetTier): void {
    const cfg = getGraphicsPresetConfig(tier);
    this.grassFadeUniforms.uFadeStart.value = cfg.grassFadeStartM;
    this.grassFadeUniforms.uFadeEnd.value = cfg.grassFadeEndM;
    this.grassFadeUniforms.uJitterM.value = cfg.grassFadeJitterM;
    this.treeDitherUniforms.uFadeStart.value = cfg.treeFadeStartM;
    this.treeDitherUniforms.uFadeEnd.value = cfg.treeFadeEndM;
    this.treeDitherUniforms.uJitterM.value = cfg.treeFadeJitterM;
    if (this.graphicsPreset === tier) return;
    this.graphicsPreset = tier;
    this.invalidateAllSlices();
  }

  public getGraphicsPreset(): GraphicsPresetTier {
    return this.graphicsPreset;
  }

  public getEnhancedSceneryV1(): boolean {
    return this.enhancedSceneryV1;
  }

  public setEnhancedSceneryV1(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.enhancedSceneryV1 === next) return;
    this.enhancedSceneryV1 = next;
    const normalOpts = { blendCrownNormals: next };
    if (!this.treeAIsConifer) {
      const pairA = buildPairedTreeGeometry(this.activeTreeA, normalOpts);
      this.swapLayerGeometry(LAYER_TREE_A, pairA.foliageGeo, 'treePrimaryGeom');
      pairA.trunkGeo.dispose();
    }
    if (!this.treeBIsConifer) {
      const pairB = buildPairedTreeGeometry(this.activeTreeB, normalOpts);
      this.swapLayerGeometry(LAYER_TREE_B, pairB.foliageGeo, 'treeSecondaryGeom');
      pairB.trunkGeo.dispose();
    }
    this.invalidateAllSlices();
  }

  private invalidateAllSlices(): void {
    for (let slot = 0; slot < SLICE_RING_COUNT; slot++) {
      this.clearFarSlot(slot);
    }
    for (let slot = 0; slot < NEAR_SLICE_RING_COUNT; slot++) {
      this.clearNearSlot(slot);
    }
    for (let slot = 0; slot < GRASS_SLICE_RING_COUNT; slot++) {
      this.clearGrassSlot(slot);
    }
    this.farSlotDirty.fill(0);
    this.nearSlotDirty.fill(0);
    this.grassSlotDirty.fill(0);
    this.layerActiveTotals.fill(0);
    for (let l = 0; l < this.layerMeshes.length; l++) {
      this.layerMeshes[l].visible = false;
    }
    this.lastMinFarSlice = 1;
    this.lastMaxFarSlice = 0;
    this.lastMinNearSlice = 1;
    this.lastMaxNearSlice = 0;
    this.lastMinGrassSlice = 1;
    this.lastMaxGrassSlice = 0;
    this.lastCamSlice = INVALID_SLICE_ID;
    this.hasInitializedWindow = false;
    this.hasPendingSliceWork = false;
  }

  private clearFarSlot(slot: number): void {
    this.farSlotDirty[slot] = 0;
    if (this.farSlotSliceId[slot] === INVALID_SLICE_ID) return;
    this.farSlotSliceId[slot] = INVALID_SLICE_ID;
    const activeOff = slot * LAYER_COUNT;
    for (let l = 0; l < LAYER_COUNT; l++) {
      if (LAYER_TIER[l] !== TIER_FAR) continue;
      const prevCount = this.farSlotActiveCounts[activeOff + l];
      if (prevCount === 0) continue;
      const cap = PER_SLICE_CAPS[l];
      const base = slot * cap;
      const mesh = this.layerMeshes[l];
      for (let k = 0; k < prevCount; k++) {
        mesh.setMatrixAt(base + k, ZERO_MATRIX);
      }
      this.farSlotActiveCounts[activeOff + l] = 0;
      this.layerActiveTotals[l] = Math.max(0, this.layerActiveTotals[l] - prevCount);
      this.layerNeedsMatrixUpload[l] = 1;
    }
  }

  private clearNearSlot(slot: number): void {
    this.nearSlotDirty[slot] = 0;
    if (this.nearSlotSliceId[slot] === INVALID_SLICE_ID) return;
    this.nearSlotSliceId[slot] = INVALID_SLICE_ID;
    const activeOff = slot * LAYER_COUNT;
    for (let l = 0; l < LAYER_COUNT; l++) {
      if (LAYER_TIER[l] !== TIER_NEAR) continue;
      const prevCount = this.nearSlotActiveCounts[activeOff + l];
      if (prevCount === 0) continue;
      const cap = PER_SLICE_CAPS[l];
      const base = slot * cap;
      const mesh = this.layerMeshes[l];
      for (let k = 0; k < prevCount; k++) {
        mesh.setMatrixAt(base + k, ZERO_MATRIX);
      }
      this.nearSlotActiveCounts[activeOff + l] = 0;
      this.layerActiveTotals[l] = Math.max(0, this.layerActiveTotals[l] - prevCount);
      this.layerNeedsMatrixUpload[l] = 1;
    }
  }

  private clearGrassSlot(slot: number): void {
    this.grassSlotDirty[slot] = 0;
    if (this.grassSlotSliceId[slot] === INVALID_SLICE_ID) return;
    this.grassSlotSliceId[slot] = INVALID_SLICE_ID;
    const activeOff = slot * LAYER_COUNT;
    for (let l = 0; l < LAYER_COUNT; l++) {
      if (LAYER_TIER[l] !== TIER_GRASS) continue;
      const prevCount = this.grassSlotActiveCounts[activeOff + l];
      if (prevCount === 0) continue;
      const cap = PER_SLICE_CAPS[l];
      const base = slot * cap;
      const mesh = this.layerMeshes[l];
      for (let k = 0; k < prevCount; k++) {
        mesh.setMatrixAt(base + k, ZERO_MATRIX);
      }
      this.grassSlotActiveCounts[activeOff + l] = 0;
      this.layerActiveTotals[l] = Math.max(0, this.layerActiveTotals[l] - prevCount);
      this.layerNeedsMatrixUpload[l] = 1;
    }
  }

  private updateSafetyConeVisibility(
    sceneryDrawDistanceM?: number,
    cameraPos?: THREE.Vector3,
    cameraFrustum?: THREE.Frustum
  ): void {
    const mesh = this.coneMesh;
    if (!mesh) return;
    const bs = mesh.boundingSphere;
    if (!bs) {
      mesh.visible = true;
      return;
    }
    if (
      cameraPos &&
      typeof sceneryDrawDistanceM === 'number' &&
      Number.isFinite(sceneryDrawDistanceM) &&
      sceneryDrawDistanceM > 0
    ) {
      const lim = sceneryDrawDistanceM + bs.radius;
      const dx = bs.center.x - cameraPos.x;
      const dy = bs.center.y - cameraPos.y;
      const dz = bs.center.z - cameraPos.z;
      if (dx * dx + dy * dy + dz * dz > lim * lim) {
        mesh.visible = false;
        return;
      }
    }
    if (cameraFrustum && !cameraFrustum.intersectsSphere(this.tmpConeSphere.copy(bs))) {
      mesh.visible = false;
      return;
    }
    mesh.visible = true;
  }

  /**
   * Updates the 3-tier sliding-window clutter ring buffers for `cameraDistM` with strictly zero heap allocations:
   * - Grass/wildflowers: `-16m..+74m` (GPU scale-to-zero fade `57m..72m`)
   * - Bushes/scrub/hero roadside trees: `-28m..+165m` (GPU fade `135m..165m`)
   * - Far landmarks & 18-tri midground silhouettes: `-80m..+460m`
   * During continuous riding, rebuilds at most 1 newly entered 20m slice per frame to eliminate frame spikes.
   */
  public update(
    cameraDistM: number,
    raceTime?: number,
    sceneryDrawDistanceM?: number,
    cameraPos?: THREE.Vector3,
    cameraFrustum?: THREE.Frustum,
    isRearView = false
  ): void {
    if (this.disposed || !this.spline || !this.terrain) return;
    if (typeof raceTime === 'number' && Number.isFinite(raceTime)) {
      this.foliageTimeUniform.value = raceTime;
    }
    if (cameraPos) {
      this.cameraPosUniform.value.copy(cameraPos);
    } else {
      this.spline.sampleRoadFrame(cameraDistM, 0, this.tmpFrame);
      this.cameraPosUniform.value.copy(this.tmpFrame.position);
    }
    this.updateSafetyConeVisibility(sceneryDrawDistanceM, cameraPos, cameraFrustum);
    if (this.maxValidSlice < this.minValidSlice) return;

    const qualityCfg = getGraphicsPresetConfig(this.graphicsPreset);
    this.grassFadeUniforms.uFadeStart.value = qualityCfg.grassFadeStartM;
    this.grassFadeUniforms.uFadeEnd.value = qualityCfg.grassFadeEndM;
    this.grassFadeUniforms.uJitterM.value = qualityCfg.grassFadeJitterM;
    this.treeDitherUniforms.uFadeStart.value = qualityCfg.treeFadeStartM;
    this.treeDitherUniforms.uFadeEnd.value = qualityCfg.treeFadeEndM;
    this.treeDitherUniforms.uJitterM.value = qualityCfg.treeFadeJitterM;
    const drawDistFactor =
      typeof sceneryDrawDistanceM === 'number' &&
      Number.isFinite(sceneryDrawDistanceM) &&
      sceneryDrawDistanceM > 0
        ? Math.min(1.0, sceneryDrawDistanceM / 2600)
        : 1.0;
    const drawScale = Math.min(1.0, qualityCfg.drawDistanceScale, drawDistFactor);
    const farBehindBase = Math.min(WINDOW_BEHIND_M, 80) * drawScale;
    const requiredTreeAhead = Math.min(
      WINDOW_AHEAD_M,
      getChunkCullDistance(qualityCfg.treeFadeEndM, qualityCfg.treeFadeJitterM)
    );
    const farAheadBase = Math.max(requiredTreeAhead, WINDOW_AHEAD_M * drawScale);
    const farBehind = isRearView ? farAheadBase : farBehindBase;
    const farAhead = isRearView ? farBehindBase : farAheadBase;

    const nearBehindBase = NEAR_WINDOW_BEHIND_M * drawScale;
    const requiredGrassAhead = Math.min(
      GRASS_WINDOW_AHEAD_M,
      getChunkCullDistance(qualityCfg.grassFadeEndM, qualityCfg.grassFadeJitterM)
    );
    const nearAheadBase = Math.min(
      NEAR_WINDOW_AHEAD_M,
      Math.max(requiredTreeAhead, requiredGrassAhead)
    );
    const nearBehind = isRearView ? nearAheadBase : nearBehindBase;
    const nearAhead = isRearView ? nearBehindBase : nearAheadBase;
    const grassAheadBase = requiredGrassAhead;
    const grassBehindBase = Math.min(GRASS_WINDOW_BEHIND_M, Math.max(16, GRASS_WINDOW_BEHIND_M * drawScale));
    const grassBehind = isRearView ? grassAheadBase : grassBehindBase;
    const grassAhead = isRearView ? grassBehindBase : grassAheadBase;

    const camSlice = Math.floor(cameraDistM / SLICE_LEN_M);
    const rawMinFar = Math.floor((cameraDistM - farBehind) / SLICE_LEN_M);
    const rawMaxFar = Math.floor((cameraDistM + farAhead) / SLICE_LEN_M);
    const rawMinNear = Math.floor((cameraDistM - nearBehind) / SLICE_LEN_M);
    const rawMaxNear = Math.floor((cameraDistM + nearAhead) / SLICE_LEN_M);
    const rawMinGrass = Math.floor((cameraDistM - grassBehind) / SLICE_LEN_M);
    const rawMaxGrass = Math.floor((cameraDistM + grassAhead) / SLICE_LEN_M);

    const minFarSlice = this.spline.hasWrappedLeadIn
      ? rawMinFar
      : Math.max(this.minValidSlice, rawMinFar);
    const maxFarSlice = this.spline.hasWrappedLeadOut
      ? rawMaxFar
      : Math.min(this.maxValidSlice, rawMaxFar);
    const minNearSlice = this.spline.hasWrappedLeadIn
      ? rawMinNear
      : Math.max(this.minValidSlice, rawMinNear);
    const maxNearSlice = this.spline.hasWrappedLeadOut
      ? rawMaxNear
      : Math.min(this.maxValidSlice, rawMaxNear);
    const minGrassSlice = this.spline.hasWrappedLeadIn
      ? rawMinGrass
      : Math.max(this.minValidSlice, rawMinGrass);
    const maxGrassSlice = this.spline.hasWrappedLeadOut
      ? rawMaxGrass
      : Math.min(this.maxValidSlice, rawMaxGrass);

    if (
      this.hasInitializedWindow &&
      !this.hasPendingSliceWork &&
      minFarSlice === this.lastMinFarSlice &&
      maxFarSlice === this.lastMaxFarSlice &&
      minNearSlice === this.lastMinNearSlice &&
      maxNearSlice === this.lastMaxNearSlice &&
      minGrassSlice === this.lastMinGrassSlice &&
      maxGrassSlice === this.lastMaxGrassSlice
    ) {
      return;
    }

    const isTeleportOrInit =
      !this.hasInitializedWindow ||
      this.lastCamSlice === INVALID_SLICE_ID ||
      Math.abs(camSlice - this.lastCamSlice) > TELEPORT_SLICE_JUMP_THRESHOLD;

    this.lastCamSlice = camSlice;
    this.lastMinFarSlice = minFarSlice;
    this.lastMaxFarSlice = maxFarSlice;
    this.lastMinNearSlice = minNearSlice;
    this.lastMaxNearSlice = maxNearSlice;
    this.lastMinGrassSlice = minGrassSlice;
    this.lastMaxGrassSlice = maxGrassSlice;
    this.layerNeedsMatrixUpload.fill(0);
    this.layerNeedsColorUpload.fill(0);

    // 1. Clear evicted slices immediately so no stale instances persist outside active windows
    for (let slot = 0; slot < SLICE_RING_COUNT; slot++) {
      const existing = this.farSlotSliceId[slot];
      if (existing !== INVALID_SLICE_ID && (existing < minFarSlice || existing > maxFarSlice)) {
        this.clearFarSlot(slot);
      }
    }
    for (let slot = 0; slot < NEAR_SLICE_RING_COUNT; slot++) {
      const existing = this.nearSlotSliceId[slot];
      if (existing !== INVALID_SLICE_ID && (existing < minNearSlice || existing > maxNearSlice)) {
        this.clearNearSlot(slot);
      }
    }
    for (let slot = 0; slot < GRASS_SLICE_RING_COUNT; slot++) {
      const existing = this.grassSlotSliceId[slot];
      if (existing !== INVALID_SLICE_ID && (existing < minGrassSlice || existing > maxGrassSlice)) {
        this.clearGrassSlot(slot);
      }
    }

    // 2. Populate missing or dirty slices (synchronously on initial mount / teleport; max 1 slice/frame during riding)
    if (isTeleportOrInit) {
      for (let sliceIdx = minFarSlice; sliceIdx <= maxFarSlice; sliceIdx++) {
        const farSlot = ((sliceIdx % SLICE_RING_COUNT) + SLICE_RING_COUNT) % SLICE_RING_COUNT;
        const needFar =
          this.farSlotSliceId[farSlot] !== sliceIdx || this.farSlotDirty[farSlot] === 1;
        const inNear = sliceIdx >= minNearSlice && sliceIdx <= maxNearSlice;
        const nearSlot = inNear
          ? ((sliceIdx % NEAR_SLICE_RING_COUNT) + NEAR_SLICE_RING_COUNT) % NEAR_SLICE_RING_COUNT
          : -1;
        const needNear =
          inNear &&
          (this.nearSlotSliceId[nearSlot] !== sliceIdx || this.nearSlotDirty[nearSlot] === 1);
        const inGrass = sliceIdx >= minGrassSlice && sliceIdx <= maxGrassSlice;
        const grassSlot = inGrass
          ? ((sliceIdx % GRASS_SLICE_RING_COUNT) + GRASS_SLICE_RING_COUNT) % GRASS_SLICE_RING_COUNT
          : -1;
        const needGrass =
          inGrass &&
          (this.grassSlotSliceId[grassSlot] !== sliceIdx || this.grassSlotDirty[grassSlot] === 1);
        if (needFar || needNear || needGrass) {
          this.buildSlice(
            sliceIdx,
            needFar ? farSlot : -1,
            needNear ? nearSlot : -1,
            needGrass ? grassSlot : -1
          );
        }
      }
      this.hasInitializedWindow = true;
      this.hasPendingSliceWork = false;
    } else {
      // Budgeted continuous mode: find the closest single missing or dirty slice (prefer grass -> near -> far)
      let chosenSlice = INVALID_SLICE_ID;
      let bestDist = Infinity;
      let remainingMissing = 0;

      for (let sliceIdx = minGrassSlice; sliceIdx <= maxGrassSlice; sliceIdx++) {
        const grassSlot =
          ((sliceIdx % GRASS_SLICE_RING_COUNT) + GRASS_SLICE_RING_COUNT) % GRASS_SLICE_RING_COUNT;
        if (this.grassSlotSliceId[grassSlot] !== sliceIdx || this.grassSlotDirty[grassSlot] === 1) {
          remainingMissing++;
          const d = Math.abs(sliceIdx - camSlice);
          if (d < bestDist) {
            bestDist = d;
            chosenSlice = sliceIdx;
          }
        }
      }

      if (chosenSlice === INVALID_SLICE_ID) {
        for (let sliceIdx = minNearSlice; sliceIdx <= maxNearSlice; sliceIdx++) {
          const nearSlot =
            ((sliceIdx % NEAR_SLICE_RING_COUNT) + NEAR_SLICE_RING_COUNT) % NEAR_SLICE_RING_COUNT;
          if (this.nearSlotSliceId[nearSlot] !== sliceIdx || this.nearSlotDirty[nearSlot] === 1) {
            remainingMissing++;
            const d = Math.abs(sliceIdx - camSlice);
            if (d < bestDist) {
              bestDist = d;
              chosenSlice = sliceIdx;
            }
          }
        }
      } else {
        for (let sliceIdx = minNearSlice; sliceIdx <= maxNearSlice; sliceIdx++) {
          if (sliceIdx === chosenSlice) continue;
          const nearSlot =
            ((sliceIdx % NEAR_SLICE_RING_COUNT) + NEAR_SLICE_RING_COUNT) % NEAR_SLICE_RING_COUNT;
          if (this.nearSlotSliceId[nearSlot] !== sliceIdx || this.nearSlotDirty[nearSlot] === 1) {
            remainingMissing++;
            break;
          }
        }
      }

      if (chosenSlice === INVALID_SLICE_ID) {
        for (let sliceIdx = minFarSlice; sliceIdx <= maxFarSlice; sliceIdx++) {
          const farSlot = ((sliceIdx % SLICE_RING_COUNT) + SLICE_RING_COUNT) % SLICE_RING_COUNT;
          if (this.farSlotSliceId[farSlot] !== sliceIdx || this.farSlotDirty[farSlot] === 1) {
            remainingMissing++;
            const d = Math.abs(sliceIdx - camSlice);
            if (d < bestDist) {
              bestDist = d;
              chosenSlice = sliceIdx;
            }
          }
        }
      } else {
        for (let sliceIdx = minFarSlice; sliceIdx <= maxFarSlice; sliceIdx++) {
          if (sliceIdx === chosenSlice) continue;
          const farSlot = ((sliceIdx % SLICE_RING_COUNT) + SLICE_RING_COUNT) % SLICE_RING_COUNT;
          if (this.farSlotSliceId[farSlot] !== sliceIdx || this.farSlotDirty[farSlot] === 1) {
            remainingMissing++;
            break;
          }
        }
      }

      if (chosenSlice !== INVALID_SLICE_ID) {
        const farSlot = ((chosenSlice % SLICE_RING_COUNT) + SLICE_RING_COUNT) % SLICE_RING_COUNT;
        const needFar =
          chosenSlice >= minFarSlice &&
          chosenSlice <= maxFarSlice &&
          (this.farSlotSliceId[farSlot] !== chosenSlice || this.farSlotDirty[farSlot] === 1);
        const nearSlot =
          ((chosenSlice % NEAR_SLICE_RING_COUNT) + NEAR_SLICE_RING_COUNT) % NEAR_SLICE_RING_COUNT;
        const needNear =
          chosenSlice >= minNearSlice &&
          chosenSlice <= maxNearSlice &&
          (this.nearSlotSliceId[nearSlot] !== chosenSlice || this.nearSlotDirty[nearSlot] === 1);
        const grassSlot =
          ((chosenSlice % GRASS_SLICE_RING_COUNT) + GRASS_SLICE_RING_COUNT) % GRASS_SLICE_RING_COUNT;
        const needGrass =
          chosenSlice >= minGrassSlice &&
          chosenSlice <= maxGrassSlice &&
          (this.grassSlotSliceId[grassSlot] !== chosenSlice || this.grassSlotDirty[grassSlot] === 1);
        this.buildSlice(
          chosenSlice,
          needFar ? farSlot : -1,
          needNear ? nearSlot : -1,
          needGrass ? grassSlot : -1
        );
      }

      this.hasPendingSliceWork = remainingMissing > 1;
    }

    // 3. Upload dirty GPU instance buffers only for layers actually modified this frame & skip empty layers
    for (let l = 0; l < LAYER_COUNT; l++) {
      const mesh = this.layerMeshes[l];
      mesh.visible = this.layerActiveTotals[l] > 0;
      if (this.layerNeedsMatrixUpload[l]) {
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (this.layerNeedsColorUpload[l] && mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public getActiveStats(): RoadsideClutterStats3D {
    let activeSlices = 0;
    let grass = 0;
    let flowers = 0;
    let bushes = 0;
    let desertScrub = 0;
    let rocks = 0;
    let outcrops = 0;
    let furniture = 0;
    let trees = 0;
    let midgroundTrees = 0;
    let midgroundOutcrops = 0;

    for (let slot = 0; slot < GRASS_SLICE_RING_COUNT; slot++) {
      if (this.grassSlotSliceId[slot] === INVALID_SLICE_ID) continue;
      const off = slot * LAYER_COUNT;
      grass += this.grassSlotActiveCounts[off + LAYER_GRASS];
      flowers += this.grassSlotActiveCounts[off + LAYER_FLOWER];
    }

    for (let slot = 0; slot < NEAR_SLICE_RING_COUNT; slot++) {
      if (this.nearSlotSliceId[slot] === INVALID_SLICE_ID) continue;
      const off = slot * LAYER_COUNT;
      const bCount = this.nearSlotActiveCounts[off + LAYER_BUSH];
      const dsCount = this.nearSlotActiveCounts[off + LAYER_DESERT_SCRUB];
      desertScrub += dsCount;
      bushes += bCount + dsCount;
      trees +=
        this.nearSlotActiveCounts[off + LAYER_TREE_A] +
        this.nearSlotActiveCounts[off + LAYER_TREE_B] +
        this.nearSlotActiveCounts[off + LAYER_CONIFER_SPRUCE] +
        this.nearSlotActiveCounts[off + LAYER_CONIFER_FIR];
    }

    for (let slot = 0; slot < SLICE_RING_COUNT; slot++) {
      if (this.farSlotSliceId[slot] === INVALID_SLICE_ID) continue;
      activeSlices++;
      const off = slot * LAYER_COUNT;
      const rCount = this.farSlotActiveCounts[off + LAYER_ROCK];
      const oCount = this.farSlotActiveCounts[off + LAYER_OUTCROP];
      outcrops += oCount;
      rocks += rCount + oCount;
      furniture +=
        this.farSlotActiveCounts[off + LAYER_GUARDRAIL] +
        this.farSlotActiveCounts[off + LAYER_POST] +
        this.farSlotActiveCounts[off + LAYER_FENCE] +
        this.farSlotActiveCounts[off + LAYER_POLE];
      midgroundTrees += this.farSlotActiveCounts[off + LAYER_MIDGROUND_TREE];
      midgroundOutcrops += this.farSlotActiveCounts[off + LAYER_MIDGROUND_OUTCROP];
    }

    return {
      activeSlices,
      grass,
      flowers,
      bushes,
      desertScrub,
      rocks,
      outcrops,
      furniture,
      trees,
      midgroundTrees,
      midgroundOutcrops,
      totalActive:
        grass +
        flowers +
        bushes +
        rocks +
        furniture +
        trees +
        midgroundTrees +
        midgroundOutcrops,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buildingCells.clear();
    this.buildingsBySlice.clear();
    this.barrierChutes = [];
    this.bridgeSpans = [];
    this.course = null;
    this.spline = null;
    this.terrain = null;
    this.osmData = null;
    this.climateProfile = null;

    for (let i = 0; i < this.layerMeshes.length; i++) {
      const m = this.layerMeshes[i];
      this.root.remove(m);
      m.dispose();
    }
    this.layerMeshes.length = 0;

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    this.geometries.length = 0;
    this.railMeshGeom?.dispose();
    this.railMeshGeom = null;
    this.postMeshGeom?.dispose();
    this.postMeshGeom = null;
    this.fenceMeshGeom?.dispose();
    this.fenceMeshGeom = null;
    this.treePrimaryGeom?.dispose();
    this.treePrimaryGeom = null;
    this.treeSecondaryGeom?.dispose();
    this.treeSecondaryGeom = null;
    this.treePrimaryTrunkGeom?.dispose();
    this.treePrimaryTrunkGeom = null;
    this.treeSecondaryTrunkGeom?.dispose();
    this.treeSecondaryTrunkGeom = null;
    this.coniferSpruceGeom?.dispose();
    this.coniferSpruceGeom = null;
    this.coniferFirGeom?.dispose();
    this.coniferFirGeom = null;
    this.desertScrubGeom?.dispose();
    this.desertScrubGeom = null;
    this.midgroundTreeGeom?.dispose();
    this.midgroundTreeGeom = null;
    this.outcropGeom = null;
    this.midgroundOutcropGeom = null;
    this.disposeCourseSafetyCones();
    this.coneGeom?.dispose();
    this.coneGeom = null;
    this.coneMat = null;

    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.textures.length = 0;
    this.foliageAtlases.clear();

    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    this.materials.length = 0;
    this.treePrimaryMat = null;
    this.treeSecondaryMat = null;
    this.coniferOpaqueMat = null;
    this.midgroundTreeMat = null;
    this.treeTrunkMat = null;

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  private pushSliceInstanceColor(
    layerIdx: number,
    slot: number,
    mat: THREE.Matrix4,
    color: THREE.Color
  ): boolean {
    const cap = PER_SLICE_CAPS[layerIdx];
    const cursor = this.sliceWriteCursors[layerIdx];
    if (cursor >= cap) return false;

    const idx = slot * cap + cursor;
    const mesh = this.layerMeshes[layerIdx];
    mesh.setMatrixAt(idx, mat);

    const ic = mesh.instanceColor;
    if (ic) {
      const cOff = idx * 3;
      const arr = ic.array as Float32Array;
      if (
        Math.abs(arr[cOff] - color.r) > 1e-4 ||
        Math.abs(arr[cOff + 1] - color.g) > 1e-4 ||
        Math.abs(arr[cOff + 2] - color.b) > 1e-4
      ) {
        mesh.setColorAt(idx, color);
        this.layerNeedsColorUpload[layerIdx] = 1;
      }
    } else {
      mesh.setColorAt(idx, color);
      this.layerNeedsColorUpload[layerIdx] = 1;
    }

    this.sliceWriteCursors[layerIdx] = cursor + 1;
    this.layerNeedsMatrixUpload[layerIdx] = 1;
    return true;
  }

  private pushSliceInstance(
    layerIdx: number,
    slot: number,
    mat: THREE.Matrix4,
    colorHex: number,
    shadeMult = 1.0
  ): boolean {
    this.tmpColor.setHex(colorHex);
    if (shadeMult !== 1.0) {
      this.tmpColor.multiplyScalar(shadeMult);
    }
    return this.pushSliceInstanceColor(layerIdx, slot, mat, this.tmpColor);
  }

  private isInBarrierChute(distM: number): boolean {
    const checkM =
      this.spline && this.spline.hasWrappedLeadOut
        ? this.spline.mapToCanonicalCircuitDistance(distM)
        : distM;
    for (let i = 0; i < this.barrierChutes.length; i++) {
      const c = this.barrierChutes[i];
      if (checkM >= c.startM && checkM <= c.endM) return true;
    }
    return false;
  }

  private isOnBridgeSpan(distM: number): boolean {
    const checkM =
      this.spline && this.spline.hasWrappedLeadOut
        ? this.spline.mapToCanonicalCircuitDistance(distM)
        : distM;
    for (let i = 0; i < this.bridgeSpans.length; i++) {
      const b = this.bridgeSpans[i];
      if (checkM >= b.startM && checkM <= b.endM) return true;
    }
    return false;
  }

  private isSuppressedWaterXZ(
    wx: number,
    wz: number,
    bufferM = WATER_SHORELINE_BUFFER_M
  ): boolean {
    if (this.osmData && this.osmData.isWaterNear(wx, wz, bufferM)) return true;
    if (this.terrain) {
      if (this.terrain.sampleTerrainCover(wx, wz) === 'water') return true;
      if (
        this.terrain.sampleSatelliteGroundCover(wx, wz, this.tmpWaterSatSample) &&
        this.tmpWaterSatSample.cover === 'water'
      ) {
        return true;
      }
    }
    return false;
  }

  private isSuppressedWater(
    wx: number,
    wz: number,
    groundY: number,
    bufferM = WATER_SHORELINE_BUFFER_M
  ): boolean {
    if (this.isSuppressedWaterXZ(wx, wz, bufferM)) return true;
    if (this.seaLevelY !== null && groundY <= this.seaLevelY + 0.45) return true;
    if (
      (this.terrain?.hasCoastalWater() || this.osmData?.hasCoastalWater) &&
      this.spline &&
      this.terrain
    ) {
      const absUncarvedM = this.spline.baseElevationM + this.terrain.sampleUncarvedTerrainHeight(wx, wz);
      if (absUncarvedM <= 0.15) return true;
    }
    return false;
  }

  private isBuildingBlocked(wx: number, wz: number): boolean {
    if (this.enhancedSceneryV1) {
      return this.osmBuildingIndex
        ? this.osmBuildingIndex.isPointBlocked(wx, wz, TREE_BUILDING_CLEARANCE_M)
        : false;
    }
    if (this.buildingCells.size === 0) return false;
    return this.buildingCells.has(packCellKey(Math.floor(wx / 12), Math.floor(wz / 12)));
  }

  private isInsideAnyBuildingFootprint(
    wx: number,
    wz: number,
    canonicalSliceIdx: number,
    marginM = 1.8
  ): boolean {
    if (this.enhancedSceneryV1) {
      return this.osmBuildingIndex
        ? this.osmBuildingIndex.isPointBlocked(wx, wz, Math.max(marginM, TREE_BUILDING_CLEARANCE_M))
        : false;
    }
    if (this.buildingsBySlice.size === 0) return false;
    for (let ds = -2; ds <= 2; ds++) {
      const list = this.buildingsBySlice.get(canonicalSliceIdx + ds);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        const minClear = Math.hypot(b.widthM, b.depthM) * 0.5 + marginM;
        const dx = wx - b.x;
        const dz = wz - b.z;
        if (dx * dx + dz * dz < minClear * minClear) {
          return true;
        }
      }
    }
    return false;
  }

  private estimateSlopeDeg(wx: number, wz: number): number {
    const t = this.terrain!;
    const h = 3.5;
    const gx = (t.sampleTerrainHeight(wx + h, wz) - t.sampleTerrainHeight(wx - h, wz)) / (h * 2);
    const gz = (t.sampleTerrainHeight(wx, wz + h) - t.sampleTerrainHeight(wx, wz - h)) / (h * 2);
    return Math.atan(Math.hypot(gx, gz)) * (180 / Math.PI);
  }

  private composeUpYawMat(
    wx: number,
    wy: number,
    wz: number,
    yaw: number,
    sx: number,
    sy: number,
    sz: number,
    tiltX = 0,
    tiltZ = 0
  ): void {
    this.tmpPos.set(wx, wy, wz);
    this.tmpQuat.setFromAxisAngle(UP_Y, yaw);
    if (tiltX !== 0 || tiltZ !== 0) {
      // Small subtle organic tilt without allocating extra Quaternions
      this.tmpY.set(Math.sin(tiltZ), Math.cos(tiltZ) * Math.cos(tiltX), Math.sin(tiltX)).normalize();
      this.tmpX.set(Math.cos(yaw), 0, -Math.sin(yaw));
      this.tmpZ.crossVectors(this.tmpX, this.tmpY).normalize();
      this.tmpX.crossVectors(this.tmpY, this.tmpZ).normalize();
      this.tmpBasis.makeBasis(this.tmpX, this.tmpY, this.tmpZ);
      this.tmpQuat.setFromRotationMatrix(this.tmpBasis);
    }
    this.tmpScale.set(sx, sy, sz);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
  }

  private composeGradeAlignedMat(
    wx: number,
    wy: number,
    wz: number,
    sx: number,
    sy: number,
    sz: number,
    faceSign = 1
  ): void {
    const f = this.tmpFrame;
    this.tmpZ.set(f.tangent.x * faceSign, f.tangent.y * faceSign, f.tangent.z * faceSign).normalize();
    this.tmpX.set(-f.right.x * faceSign, 0, -f.right.z * faceSign).normalize();
    this.tmpY.crossVectors(this.tmpZ, this.tmpX).normalize();
    this.tmpBasis.makeBasis(this.tmpX, this.tmpY, this.tmpZ);
    this.tmpQuat.setFromRotationMatrix(this.tmpBasis);
    this.tmpPos.set(wx, wy, wz);
    this.tmpScale.set(sx, sy, sz);
    this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
  }

  private buildSlice(
    sliceIdx: number,
    farSlot: number,
    nearSlot: number,
    grassSlot: number
  ): void {
    const spline = this.spline!;
    const terrain = this.terrain!;
    const spec = this.spec;
    const seed = this.seed;
    const buildFar = farSlot >= 0;
    const buildNear = nearSlot >= 0;
    const buildGrass = grassSlot >= 0;
    if (!buildFar && !buildNear && !buildGrass) return;

    if (buildFar) {
      if (this.farSlotSliceId[farSlot] !== INVALID_SLICE_ID) {
        this.clearFarSlot(farSlot);
      }
      this.farSlotSliceId[farSlot] = sliceIdx;
      this.farSlotDirty[farSlot] = 0;
    }
    if (buildNear) {
      if (this.nearSlotSliceId[nearSlot] !== INVALID_SLICE_ID) {
        this.clearNearSlot(nearSlot);
      }
      this.nearSlotSliceId[nearSlot] = sliceIdx;
      this.nearSlotDirty[nearSlot] = 0;
    }
    if (buildGrass) {
      if (this.grassSlotSliceId[grassSlot] !== INVALID_SLICE_ID) {
        this.clearGrassSlot(grassSlot);
      }
      this.grassSlotSliceId[grassSlot] = sliceIdx;
      this.grassSlotDirty[grassSlot] = 0;
    }
    this.sliceWriteCursors.fill(0);

    const sliceStartM = sliceIdx * SLICE_LEN_M;
    const sliceMidM = sliceStartM + SLICE_LEN_M * 0.5;
    const canonicalMidM = spline.hasWrappedLeadOut
      ? spline.mapToCanonicalCircuitDistance(sliceMidM)
      : sliceMidM;
    const canonicalSliceIdx = spline.hasWrappedLeadOut
      ? Math.floor(canonicalMidM / SLICE_LEN_M)
      : sliceIdx;
    const sliceSaltBase = (canonicalSliceIdx + 131072) * 397;

    spline.sampleRoadFrame(sliceMidM, 0, this.tmpFrame);
    const roadMidX = this.tmpFrame.position.x;
    const roadMidY = this.tmpFrame.position.y;
    const roadMidZ = this.tmpFrame.position.z;
    const midRightX = this.tmpFrame.right.x;
    const midRightZ = this.tmpFrame.right.z;

    const inChute = this.isInBarrierChute(canonicalMidM);
    const onBridgeMid = this.isOnBridgeSpan(canonicalMidM);
    const urbanU = this.osmData ? this.osmData.sampleUrbanIntensityAtDistance(canonicalMidM) : 0;
    const metroU = this.osmData ? this.osmData.sampleMetroIntensityAtDistance(canonicalMidM) : 0;
    const inDenseCity = urbanU >= 0.45;
    const inTown = urbanU >= 0.36 || (this.osmData ? this.osmData.isTownAt(roadMidX, roadMidZ) : false);
    const hasSidewalkAt = (dM: number): boolean => {
      if (!this.osmData) return false;
      const canonD = spline.hasWrappedLeadOut ? spline.mapToCanonicalCircuitDistance(dM) : dM;
      return this.osmData.sampleUrbanIntensityAtDistance(canonD) > 0.377;
    };

    // Sample local De Martonne Aridity Index & Esri satellite ground cover for constant-budget clutter recipe
    const distFrac = clamp(canonicalMidM / Math.max(1, spline.totalDistanceM), 0, 1);
    sampleRouteClimateAt(this.climateProfile, distFrac, this.tmpClimate);
    const localAridityI = this.tmpClimate.aridityIndex;
    const localMeanTempC = this.tmpClimate.meanTempC;
    const midAbsElevM = spline.baseElevationM + roadMidY;
    const midHasOsmWood = this.osmData ? this.osmData.isForestAt(roadMidX, roadMidZ) : false;
    terrain.sampleSatelliteGroundCover(
      roadMidX + midRightX * 22,
      roadMidZ + midRightZ * 22,
      this.tmpSatSample
    );
    solveClimateClutterWeights(
      localAridityI,
      localMeanTempC,
      midAbsElevM,
      this.treelineM,
      this.tmpSatSample.cover,
      midHasOsmWood,
      this.tmpWeights
    );
    const sliceTreeWeight = this.tmpWeights.treeWeight;
    const sliceShrubWeight = this.tmpWeights.shrubWeight;
    const sliceRockWeight = this.tmpWeights.rockWeight;
    const sliceGrassWeight = this.tmpWeights.grassWeight;

    const slot = farSlot;

    // Sample side terrain at 18m and 28m to classify steep downhill drop-offs (>18°) vs uphill cut-banks
    const leftH18 = terrain.sampleTerrainHeight(roadMidX - midRightX * 18, roadMidZ - midRightZ * 18);
    const rightH18 = terrain.sampleTerrainHeight(roadMidX + midRightX * 18, roadMidZ + midRightZ * 18);
    const leftH28 = terrain.sampleTerrainHeight(roadMidX - midRightX * 28, roadMidZ - midRightZ * 28);
    const rightH28 = terrain.sampleTerrainHeight(roadMidX + midRightX * 28, roadMidZ + midRightZ * 28);

    const leftDownSlopeDeg = Math.atan2(Math.max(0, roadMidY - leftH18), 14.0) * (180 / Math.PI);
    const rightDownSlopeDeg = Math.atan2(Math.max(0, roadMidY - rightH18), 14.0) * (180 / Math.PI);
    const leftIsDropOff = onBridgeMid || leftDownSlopeDeg > 18.0;
    const rightIsDropOff = onBridgeMid || rightDownSlopeDeg > 18.0;

    const leftIsCutBank = leftH28 > roadMidY + 1.8;
    const rightIsCutBank = rightH28 > roadMidY + 1.8;

    // -------------------------------------------------------------------------
    // 1. Road Furniture & Edge Rhythm (Far Window: Guardrails, Mileposts/Snow Poles, Sparse Fences, Poles)
    // -------------------------------------------------------------------------
    if (buildFar && !inChute) {
      // Support posts every ~3m along steep downhill drop-offs (>18°) and bridges
      // supporting the smooth continuous extruded W-beam rails in roadMeshBuilder.ts
      const railBays = 5;
      const bayStepM = SLICE_LEN_M / railBays;
      for (const side of [-1, 1] as const) {
        const isDrop = side < 0 ? leftIsDropOff : rightIsDropOff;
        if (!isDrop || (inTown && !onBridgeMid)) continue;
        for (let b = 0; b < railBays; b++) {
          const distM = sliceStartM + (b + 0.5) * bayStepM;
          const bayOnBridge = this.isOnBridgeSpan(distM);
          if (!bayOnBridge && spline.hasSwitchbackDropZoneAtDistance(distM, side, 22.0)) continue;
          const profile = sampleRoadProfileAtDistance(distM, this.course, this.tmpRoadProfile);
          const railLatM = profile.halfWidthM + GUARDRAIL_SHOULDER_OFFSET_M;
          spline.sampleRoadFrame(distM, side * railLatM, this.tmpFrame);
          const rx = this.tmpFrame.position.x;
          const rz = this.tmpFrame.position.z;
          if (spline.isNearCrossingOrTurnaroundBulb(rx, rz, 14.0)) continue;
          if (!bayOnBridge && this.isSuppressedWaterXZ(rx, rz, 3.0)) continue;
          const hit = spline.queryNearestRoad(rx, rz, this.tmpRoadHit);
          const minRailClearM = Math.min(MIN_CLEAR_FURNITURE_M, railLatM - 0.12);
          if (hit && hit.distToCenterM < minRailClearM) continue;
          if (!bayOnBridge && spline.isPointInSwitchbackDropZone(rx, rz, hit, 22.0)) continue;
          // Skip metal guardrails wherever the stone cliffside retaining-wall parapet activates
          // (checked against uncarved DEM so the carved road trench never triggers false positives)
          if (!bayOnBridge) {
            const uNear = terrain.sampleUncarvedTerrainHeight(
              rx + this.tmpFrame.right.x * (side * 0.55),
              rz + this.tmpFrame.right.z * (side * 0.55)
            );
            const uFar = terrain.sampleUncarvedTerrainHeight(
              rx + this.tmpFrame.right.x * (side * 9.55),
              rz + this.tmpFrame.right.z * (side * 9.55)
            );
            if (isSteepCliffDrop(this.tmpFrame.position.y, uNear, uFar)) {
              continue;
            }
          }
          const gy = bayOnBridge
            ? this.tmpFrame.position.y - 0.04
            : terrain.sampleVisualGroundHeight(rx, rz, hit);
          if (!Number.isFinite(gy) || (!bayOnBridge && this.isSuppressedWater(rx, rz, gy))) continue;

          this.composeGradeAlignedMat(rx, gy, rz, 1.0, 1.0, 1.0, side);
          this.pushSliceInstance(LAYER_GUARDRAIL, slot, this.tmpMat, 0xffffff);
        }
      }

      const isOpenDesertHighway = this.biomeId === 'desert' && !this.isAustralia;

      // Sparse highway milepost markers (every 1000m or 400m green highway milepost) + orange-white snow poles / Australian white guide posts
      // Omit European/highway mileposts & delineators on open desert highways (keep Australian guide posts in `arid`).
      const kmCrossed =
        !isOpenDesertHighway &&
        sliceStartM >= 980 &&
        Math.floor((sliceStartM + SLICE_LEN_M) / 1000) > Math.floor(sliceStartM / 1000);
      const isGreenMilepostSlice =
        !isOpenDesertHighway && !this.isAustralia && !kmCrossed && ((sliceIdx % 18) + 18) % 18 === 0;
      if (kmCrossed || isGreenMilepostSlice) {
        const markerDistM = kmCrossed
          ? Math.floor((sliceStartM + SLICE_LEN_M) / 1000) * 1000
          : sliceMidM;
        if (!this.isOnBridgeSpan(markerDistM) && !spline.hasSwitchbackDropZoneAtDistance(markerDistM, 1, 28.0)) {
          spline.sampleRoadFrame(markerDistM, 4.75, this.tmpFrame);
          const kx = this.tmpFrame.position.x;
          const kz = this.tmpFrame.position.z;
          if (!spline.isNearCrossingOrTurnaroundBulb(kx, kz, 14.0) && !this.isSuppressedWaterXZ(kx, kz)) {
            const hit = spline.queryNearestRoad(kx, kz, this.tmpRoadHit);
            if (
              (!hit || hit.distToCenterM >= MIN_CLEAR_FURNITURE_M) &&
              !spline.isPointInSwitchbackDropZone(kx, kz, hit, 28.0)
            ) {
              const gy = terrain.sampleVisualGroundHeight(kx, kz, hit);
              if (Number.isFinite(gy) && !this.isSuppressedWater(kx, kz, gy)) {
                if (kmCrossed) {
                  this.composeGradeAlignedMat(kx, gy, kz, this.isAustralia ? 1.25 : 2.2, 1.2, this.isAustralia ? 1.25 : 2.2, 1);
                  this.pushSliceInstance(LAYER_POST, slot, this.tmpMat, this.isAustralia ? 0xffffff : 0xfef08a);
                } else {
                  // Realistic green highway milepost sign
                  this.composeGradeAlignedMat(kx, gy, kz, 1.35, 1.35, 1.35, 1);
                  this.pushSliceInstance(LAYER_POST, slot, this.tmpMat, 0x228b4e);
                }
              }
            }
          }
        }
      }

      // Sparse orange-white snow poles (mountain routes) or clean delineators / Australian white reflective guide posts every 40m
      // Omit chunky highway delineators on rural gravel/dirt (`sterrato`) roads and open desert highways.
      const isSnowPoleZone =
        !this.isAustralia &&
        !spec.isArid &&
        (this.isWesternMontane ||
          this.biomeId === 'alpine' ||
          this.biomeId === 'nordic' ||
          spline.baseElevationM + roadMidY >= this.treelineM - 1100);
      if (!isOpenDesertHighway && ((sliceIdx % 2) + 2) % 2 === 0) {
        for (const side of [-1, 1] as const) {
          const isDrop = side < 0 ? leftIsDropOff : rightIsDropOff;
          if (isDrop) continue;
          const pDist = sliceStartM + (side > 0 ? 6.0 : 14.0);
          if (this.isOnBridgeSpan(pDist) || spline.hasSwitchbackDropZoneAtDistance(pDist, side, 28.0)) continue;
          const pProf = sampleRoadProfileAtDistance(pDist, this.course, this.tmpRoadProfile);
          if (pProf.surface === 'sterrato' || pProf.surface === 'ribinou') continue;
          spline.sampleRoadFrame(pDist, side * (this.isAustralia ? 4.45 : 4.65), this.tmpFrame);
          const px = this.tmpFrame.position.x;
          const pz = this.tmpFrame.position.z;
          if (spline.isNearCrossingOrTurnaroundBulb(px, pz, 14.0) || this.isSuppressedWaterXZ(px, pz)) continue;
          const hit = spline.queryNearestRoad(px, pz, this.tmpRoadHit);
          if (hit && hit.distToCenterM < MIN_CLEAR_FURNITURE_M) continue;
          if (spline.isPointInSwitchbackDropZone(px, pz, hit, 28.0)) continue;
          const gy = terrain.sampleVisualGroundHeight(px, pz, hit);
          if (!Number.isFinite(gy) || this.isSuppressedWater(px, pz, gy)) continue;

          // Tall slender orange-white snow pole on mountain highways vs clean white Australian guide post / standard reflector post
          const poleScaleY = isSnowPoleZone ? 1.68 : 1.0;
          const poleScaleXZ = isSnowPoleZone ? 0.84 : 1.0;
          const poleTint = isSnowPoleZone ? 0xfff3e6 : 0xffffff;
          this.composeGradeAlignedMat(px, gy, pz, poleScaleXZ, poleScaleY, poleScaleXZ, side);
          this.pushSliceInstance(LAYER_POST, slot, this.tmpMat, poleTint);
        }
      }

      // Occasional broken pastoral / rural post-and-wire farm fence segments (~18-36% of countryside / Australian rural sections,
      // strictly on one side only, NEVER on steep mountain forest cuts or open desert highways)
      const isMountainForestCut =
        (!this.isAustralia && (leftIsCutBank || rightIsCutBank)) ||
        leftIsDropOff ||
        rightIsDropOff ||
        this.isWesternMontane ||
        this.biomeId === 'alpine' ||
        this.biomeId === 'nordic';
      if (!inTown && !onBridgeMid && !isMountainForestCut && !isOpenDesertHighway) {
        const singleSide: -1 | 1 =
          valueNoise1D(sliceMidM * 0.007, seed + 503) < 0.5 ? -1 : 1;
        const stretchNoise = valueNoise1D(sliceMidM * 0.013 + singleSide * 71.3, seed + 511);
        const midInFarmland = this.osmData
          ? this.osmData.isFarmlandAt(roadMidX + midRightX * 22, roadMidZ + midRightZ * 22) ||
            this.osmData.isFarmlandAt(roadMidX - midRightX * 22, roadMidZ - midRightZ * 22)
          : false;
        const fenceThreshold = this.isAustralia
          ? 0.64
          : spec.isArid || localAridityI < 22
            ? 0.62
            : midInFarmland
              ? 0.72
              : 0.82;
        if (stretchNoise >= fenceThreshold) {
          const fLat = singleSide * (6.2 + (singleSide > 0 ? 0.25 : 0.0));
          for (let sub = 0; sub < 2; sub++) {
            // Broken gap on ~25% of sub-bays for natural weathered pastoral fencing
            if (sub === 1 && seededRand(seed, sliceSaltBase + 523) < 0.25) continue;
            const fDist = sliceStartM + (sub === 0 ? 5.0 : 15.0);
            if (this.isOnBridgeSpan(fDist) || spline.hasSwitchbackDropZoneAtDistance(fDist, singleSide, 28.0)) continue;
            spline.sampleRoadFrame(fDist, fLat, this.tmpFrame);
            const fx = this.tmpFrame.position.x;
            const fz = this.tmpFrame.position.z;
            if (
              this.isBuildingBlocked(fx, fz) ||
              spline.isNearCrossingOrTurnaroundBulb(fx, fz, 14.0) ||
              this.isSuppressedWaterXZ(fx, fz)
            ) {
              continue;
            }
            const hit = spline.queryNearestRoad(fx, fz, this.tmpRoadHit);
            if (hit && hit.distToCenterM < MIN_CLEAR_BUSH_ROCK_M) continue;
            if (spline.isPointInSwitchbackDropZone(fx, fz, hit, 28.0)) continue;
            const gy = terrain.sampleVisualGroundHeight(fx, fz, hit);
            if (!Number.isFinite(gy) || this.isSuppressedWater(fx, fz, gy)) continue;
            if (this.estimateSlopeDeg(fx, fz) > (this.isAustralia ? 16.5 : 10.5)) continue;

            this.composeGradeAlignedMat(fx, gy, fz, 1.0, 1.0, 1.0, singleSide);
            this.pushSliceInstance(LAYER_FENCE, slot, this.tmpMat, 0xffffff);
          }
        }
      }

      // Utility pole every 60m outside towns & bridges
      if (
        !inTown &&
        !onBridgeMid &&
        !this.isOnBridgeSpan(sliceMidM) &&
        ((sliceIdx % 3) + 3) % 3 === 0 &&
        !spline.hasSwitchbackDropZoneAtDistance(sliceMidM, 1, 28.0)
      ) {
        spline.sampleRoadFrame(sliceMidM, 7.6, this.tmpFrame);
        const ux = this.tmpFrame.position.x;
        const uz = this.tmpFrame.position.z;
        if (
          !this.isBuildingBlocked(ux, uz) &&
          !spline.isNearCrossingOrTurnaroundBulb(ux, uz, 14.0) &&
          !this.isSuppressedWaterXZ(ux, uz)
        ) {
          const hit = spline.queryNearestRoad(ux, uz, this.tmpRoadHit);
          if (
            (!hit || hit.distToCenterM >= MIN_CLEAR_BUSH_ROCK_M) &&
            !spline.isPointInSwitchbackDropZone(ux, uz, hit, 28.0)
          ) {
            const gy = terrain.sampleVisualGroundHeight(ux, uz, hit);
            if (Number.isFinite(gy) && !this.isSuppressedWater(ux, uz, gy)) {
              const fwdYaw = Math.atan2(this.tmpFrame.tangent.x, this.tmpFrame.tangent.z);
              this.composeUpYawMat(ux, gy, uz, fwdYaw, 1.0, 1.0, 1.0);
              this.pushSliceInstance(LAYER_POLE, slot, this.tmpMat, 0xffffff);
            }
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // Precompute Near-Road Forest & Cut-Bank Ridge Tree Anchors (6.8m..55m)
    // Driven by constant-budget `sliceTreeWeight`, arid cutoff & satellite pixel checks.
    // -------------------------------------------------------------------------
    const isAridClimate = isAridOrSemiAridClimate(localAridityI);
    const isAustraliaBushland = this.isAustralia;
    let sliceTreeAnchorCount = 0;
    const climateTreeScale = clamp(sliceTreeWeight / 0.42, isAustraliaBushland ? 0.55 : 0, 1.35);
    const effectiveTreeDensity = isAustraliaBushland
      ? Math.max(spec.treeDensity, 0.52)
      : isAridClimate || spec.isArid
        ? spec.treeDensity
        : Math.max(spec.treeDensity, 0.55);
    const clutterDensityScale = getGraphicsPresetConfig(this.graphicsPreset).clutterDensityScale;
    let baseTreeBudget = Math.min(
      14,
      Math.round(
        (this.isWesternMontane ? 13 : 11) *
          effectiveTreeDensity *
          climateTreeScale *
          clutterDensityScale *
          (inTown ? 0.25 : 1.0)
      )
    );
    if (isAridClimate && !isAustraliaBushland) {
      baseTreeBudget = Math.min(baseTreeBudget, localAridityI < 12 ? 1 : 2);
    } else if (isAustraliaBushland) {
      baseTreeBudget = Math.min(baseTreeBudget, 6);
    }
    const pocketRoll = valueNoise1D(sliceMidM * 0.018, seed + 881);
    const pocketThreshold = isAustraliaBushland
      ? 0.22
      : isAridClimate
        ? localAridityI < 12
          ? 0.74
          : 0.58
        : 0.04;
    if (buildNear && baseTreeBudget > 0 && pocketRoll > pocketThreshold) {
      const maxTries = 28;
      for (let t = 0; t < maxTries && sliceTreeAnchorCount < baseTreeBudget; t++) {
        const salt = sliceSaltBase + 9000 + t * 13;
        const tDist = sliceStartM + seededRand(seed, salt + 1) * SLICE_LEN_M;
        const side: -1 | 1 = seededRand(seed, salt + 2) < 0.5 ? -1 : 1;
        const sideIsCutBank = side < 0 ? leftIsCutBank : rightIsCutBank;

        const zoneRoll = seededRand(seed, salt + 3);
        let latAbs: number;
        if (sideIsCutBank) {
          latAbs =
            zoneRoll < 0.68
              ? 14.0 + seededRand(seed, salt + 11) * 34.0 // 14m..48m cut-bank crest crown
              : 7.7 + seededRand(seed, salt + 11) * 8.0; // lower bank toe
        } else {
          latAbs =
            zoneRoll < 0.52
              ? 7.6 + seededRand(seed, salt + 11) * 14.4 // 7.6m..22m tight ditch-edge forest wall
              : 22.0 + seededRand(seed, salt + 11) * 32.0; // 22m..54m outer corridor grove
        }
        const tLat = side * latAbs;
        if (this.isOnBridgeSpan(tDist) && latAbs < 22.0) continue;
        if (latAbs <= 34.0 && spline.hasSwitchbackDropZoneAtDistance(tDist, side, 28.0)) continue;

        spline.sampleRoadFrame(tDist, tLat, this.tmpFrame);
        const wx = this.tmpFrame.position.x;
        const wz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(wx, wz) ||
          spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
          this.isSuppressedWaterXZ(wx, wz)
        ) {
          continue;
        }
        const ptInPark = this.osmData ? this.osmData.isParkAt(wx, wz) : false;
        // Keep wide city boulevard sidewalks clear of stray clutter trees (< 12.5m),
        // and keep narrow small-town sidewalks & front-row houses clear (< 22.0m) while letting parks burst with trees
        if (!ptInPark) {
          if (inTown && metroU < 0.52 && latAbs < 22.0) continue;
          if (inDenseCity && latAbs < 12.5) continue;
        }
        if (!ptInPark && this.osmData?.isTownAt(wx, wz) && seededRand(seed, salt + 4) < 0.72) continue;

        // OpenFreeMap wood/farmland check prior to expensive terrain/road queries:
        // Keep roadside framing strip active (<= FARMLAND_ROADSIDE_CORRIDOR_MAX_M) and suppress interior field trees
        const ptInForest = this.osmData ? this.osmData.isForestAt(wx, wz) : false;
        const ptInFarmland =
          !ptInForest && !ptInPark && this.osmData ? this.osmData.isFarmlandAt(wx, wz) : false;
        if (ptInFarmland) {
          if (latAbs <= FARMLAND_ROADSIDE_CORRIDOR_MAX_M) {
            if (seededRand(seed, salt + 13) > 0.22) continue;
          } else if (
            !this.osmData?.isFarmlandBoundaryAt(wx, wz) ||
            seededRand(seed, salt + 13) > 0.05
          ) {
            continue;
          }
        }

        const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
        if (hit && hit.distToCenterM < MIN_CLEAR_TREE_M) continue;
        if (spline.isPointInSwitchbackDropZone(wx, wz, hit, 28.0)) continue;

        const gy = terrain.sampleVisualGroundHeight(wx, wz, hit);
        if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

        const absElev = spline.baseElevationM + gy;
        const taper = computeSubalpineTreelineTaper(absElev, this.treelineM);
        if (taper.densityScale <= 0.01) continue;
        if (taper.densityScale < 0.999 && seededRand(seed, salt + 5) > taper.densityScale) {
          continue;
        }

        const hasPtSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
        if (isAridClimate && !isAustraliaBushland && !ptInPark) {
          const satCover = hasPtSat ? this.tmpSatSample.cover : 'unknown';
          const wildAllow = computeWildAridTreeAllowance(localAridityI, satCover, ptInForest);
          if (wildAllow <= 0.001 || seededRand(seed, salt + 14) > wildAllow * 2.2) {
            continue;
          }
        } else if (!ptInForest && hasPtSat) {
          if (
            localAridityI >= 20 &&
            this.tmpSatSample.cover === 'bare' &&
            seededRand(seed, salt + 12) > 0.12
          ) {
            continue;
          }
        }

        const slopeDeg = this.estimateSlopeDeg(wx, wz);
        if (slopeDeg > 37) continue;

        this.sliceTreeAnchorsX[sliceTreeAnchorCount] = wx;
        this.sliceTreeAnchorsY[sliceTreeAnchorCount] = gy;
        this.sliceTreeAnchorsZ[sliceTreeAnchorCount] = wz;
        this.sliceTreeAnchorsSalt[sliceTreeAnchorCount] = salt;
        this.sliceTreeAnchorsScale[sliceTreeAnchorCount] =
          taper.heightScale *
          (isAustraliaBushland
            ? 0.92 + seededRand(seed, salt + 15) * 0.34
            : isAridClimate && !ptInPark
              ? 0.72 + seededRand(seed, salt + 15) * 0.24
              : 1.0);
        sliceTreeAnchorCount++;
      }
    }

    // -------------------------------------------------------------------------
    // 2. Ultra-Near Grass & Wildflowers (-16m..+74m, GPU scale-to-zero fade 57m..72m)
    // -------------------------------------------------------------------------
    const townFactor = inTown ? 0.30 : 1.0;
    const isLowQuality = this.graphicsPreset === 'low';
    const nearFoliageScale = isLowQuality ? 0.16 : clutterDensityScale;
    const isSemiAridPrairie = !isAustraliaBushland && (spec.isArid || localAridityI < 24) && localAridityI >= 12;
    const isTrueDesert = !isAustraliaBushland && (this.biomeId === 'desert' || localAridityI < 12);
    if (buildGrass) {
      const climateGrassScale = clamp(
        sliceGrassWeight / 0.14,
        isAustraliaBushland ? 0.95 : isSemiAridPrairie ? 1.15 : isTrueDesert ? 0.42 : 0.38,
        isTrueDesert ? 0.68 : 1.45
      );
      const effectiveGrassDensity = isAustraliaBushland || isSemiAridPrairie ? 1.0 : spec.grassDensity;
      const grassCount = Math.min(
        GRASS_PER_SLICE,
        Math.round(GRASS_PER_SLICE * effectiveGrassDensity * climateGrassScale * townFactor * nearFoliageScale)
      );
      const dryGrassPalette = isAustraliaBushland
        ? AUSTRALIA_SUMMER_GRASS_PALETTE
        : this.biomeId === 'desert'
          ? BIOME_CLUTTER_SPECS.desert.grassPalette
          : BIOME_CLUTTER_SPECS.arid.grassPalette;
      const farmStubblePalette = [0xb59c4a, 0x9fa34a, 0x799f44, 0xc4ad56, 0x8d9746];
      const useDryBunchgrass = isAustraliaBushland || spec.isArid || localAridityI < 24;
      for (let g = 0; g < grassCount; g++) {
        const salt = sliceSaltBase + g * 13;
        const distM = sliceStartM + seededRand(seed, salt + 1) * SLICE_LEN_M;
        if (this.isOnBridgeSpan(distM)) continue;
        const itemInChute = this.isInBarrierChute(distM);
        const side = seededRand(seed, salt + 3) < 0.5 ? -1 : 1;
        const gProfile = sampleRoadProfileAtDistance(distM, this.course, this.tmpRoadProfile);
        const gClear = resolveRoadsideFoliageClearances(gProfile, hasSidewalkAt(distM));
        // Pack roadside grass thickly across the shoulder seam, except sparse true desert where dusty shoulder stays wide & patchy
        const ditchRibbon = seededRand(seed, salt + 4) < (isTrueDesert ? 0.38 : isSemiAridPrairie ? 0.62 : 0.82);
        const minLat = itemInChute
          ? MIN_CHUTE_CLEAR_M
          : isTrueDesert
            ? Math.max(gClear.grassMinLatM, 5.15)
            : gClear.grassMinLatM;
        const latAbs = ditchRibbon
          ? minLat + Math.pow(seededRand(seed, salt + 5), isTrueDesert ? 0.85 : 1.15) * Math.max(0.5, 15.5 - minLat)
          : 15.5 + seededRand(seed, salt + 5) * (isTrueDesert ? 26.0 : isSemiAridPrairie ? 24.5 : 16.5);
        if (latAbs <= 28.0 && spline.hasSwitchbackDropZoneAtDistance(distM, side, 22.0)) continue;

        spline.sampleRoadFrame(distM, side * latAbs, this.tmpFrame);
        const wx = this.tmpFrame.position.x;
        const wz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(wx, wz) ||
          spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
          this.isSuppressedWaterXZ(wx, wz)
        ) {
          continue;
        }
        if (inDenseCity && !(this.osmData && this.osmData.isParkAt(wx, wz))) continue;
        const grassInFarm = this.osmData ? this.osmData.isFarmlandAt(wx, wz) : false;
        // Along open farmland, keep crop stubble/grass in the immediate roadside ditch (<=14.5m) so plowed rows stay clean
        if (grassInFarm && latAbs > 14.5) continue;

        const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
        if (hit && hit.distToCenterM < (itemInChute ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_GRASS_M)) {
          if (itemInChute) continue;
          const hitProfile = sampleRoadProfileAtDistance(
            hit.distAlongCourseM,
            this.course,
            this.tmpRoadProfile
          );
          if (
            hit.distToCenterM <
            resolveRoadsideFoliageClearances(hitProfile, hasSidewalkAt(hit.distAlongCourseM)).grassClearM
          ) {
            continue;
          }
        }
        if (spline.isPointInSwitchbackDropZone(wx, wz, hit, 22.0)) continue;

        const gy = terrain.sampleVisualGroundHeight(wx, wz, hit);
        if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

        const absElev = spline.baseElevationM + gy;
        if (absElev > this.treelineM + 680) continue;

        // Lush, taller multi-blade swaying roadside grass tufts (shorter & sparser on open desert plains)
        const vergeHugBoost = !isTrueDesert && latAbs < gProfile.halfWidthM + 4.75 ? 1.14 : 1.0;
        const wScale = (0.78 + seededRand(seed, salt + 6) * 0.92) * vergeHugBoost * (isTrueDesert ? 0.85 : 1.0);
        const hScale =
          (isAustraliaBushland
            ? 0.58 + seededRand(seed, salt + 7) * 0.62
            : isTrueDesert
              ? 0.34 + seededRand(seed, salt + 7) * 0.36
              : 0.48 + seededRand(seed, salt + 7) * 0.52) *
          (grassInFarm ? 0.85 : 1.0);
        const yaw = seededRand(seed, salt + 8) * Math.PI * 2;
        const tiltX = (seededRand(seed, salt + 9) - 0.5) * 0.20;
        const tiltZ = (seededRand(seed, salt + 10) - 0.5) * 0.20;

        const activeGrassPal = grassInFarm
          ? farmStubblePalette
          : useDryBunchgrass
            ? dryGrassPalette
            : spec.grassPalette;
        const hex = activeGrassPal[Math.floor(seededRand(seed, salt + 11) * activeGrassPal.length)];
        const shade = (isAustraliaBushland ? 0.94 : isTrueDesert ? 0.86 : 0.90) + seededRand(seed, salt + 12) * 0.20;
        this.composeUpYawMat(wx, gy, wz, yaw, wScale, hScale, wScale, tiltX, tiltZ);
        this.pushSliceInstance(LAYER_GRASS, grassSlot, this.tmpMat, hex, shade);
      }

      const flowerScale = localAridityI < 12 ? 0.18 : localAridityI < 20 ? 0.25 : localAridityI < 24 ? 0.45 : 1.0;
      const flowerCount = isLowQuality
        ? 0
        : Math.round(
            FLOWER_PER_SLICE * spec.flowerDensity * flowerScale * townFactor * nearFoliageScale
          );
      for (let fl = 0; fl < flowerCount; fl++) {
        const salt = sliceSaltBase + 2000 + fl * 11;
        const distM = sliceStartM + seededRand(seed, salt + 1) * SLICE_LEN_M;
        if (this.isOnBridgeSpan(distM)) continue;
        const itemInChute = this.isInBarrierChute(distM);
        const side = seededRand(seed, salt + 2) < 0.5 ? -1 : 1;
        const fProfile = sampleRoadProfileAtDistance(distM, this.course, this.tmpRoadProfile);
        const fClear = resolveRoadsideFoliageClearances(fProfile, hasSidewalkAt(distM));
        const minLat = itemInChute ? MIN_CHUTE_CLEAR_M : fClear.flowerMinLatM;
        const latAbs = minLat + seededRand(seed, salt + 3) * 16.0;
        if (latAbs <= 28.0 && spline.hasSwitchbackDropZoneAtDistance(distM, side, 22.0)) continue;

        spline.sampleRoadFrame(distM, side * latAbs, this.tmpFrame);
        const wx = this.tmpFrame.position.x;
        const wz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(wx, wz) ||
          spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
          this.isSuppressedWaterXZ(wx, wz)
        ) {
          continue;
        }
        if (inDenseCity && !(this.osmData && this.osmData.isParkAt(wx, wz))) continue;
        if (latAbs > 14.5 && this.osmData?.isFarmlandAt(wx, wz)) continue;

        const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
        if (hit && hit.distToCenterM < (itemInChute ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_GRASS_M)) {
          if (itemInChute) continue;
          const hitProfile = sampleRoadProfileAtDistance(
            hit.distAlongCourseM,
            this.course,
            this.tmpRoadProfile
          );
          if (
            hit.distToCenterM <
            resolveRoadsideFoliageClearances(hitProfile, hasSidewalkAt(hit.distAlongCourseM)).grassClearM
          ) {
            continue;
          }
        }
        if (spline.isPointInSwitchbackDropZone(wx, wz, hit, 22.0)) continue;

        const gy = terrain.sampleVisualGroundHeight(wx, wz, hit);
        if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

        const absElev = spline.baseElevationM + gy;
        if (absElev > this.treelineM + 500) continue;

        const scaleW = 0.45 + seededRand(seed, salt + 4) * 0.34;
        const scaleH = 0.36 + seededRand(seed, salt + 5) * 0.28;
        const yaw = seededRand(seed, salt + 6) * Math.PI * 2;
        const activeFlowerPal =
          spec.isArid || localAridityI < 24 ? BIOME_CLUTTER_SPECS.arid.flowerPalette : spec.flowerPalette;
        const hex = activeFlowerPal[Math.floor(seededRand(seed, salt + 7) * activeFlowerPal.length)];
        this.composeUpYawMat(wx, gy, wz, yaw, scaleW, scaleH, scaleW);
        this.pushSliceInstance(LAYER_FLOWER, grassSlot, this.tmpMat, hex);
      }
    }

    // -------------------------------------------------------------------------
    // 3. Mid-Near Shrubs & Splayed Desert Scrub (-28m..+165m)
    // -------------------------------------------------------------------------
    if (buildNear) {

      // Constant-budget shrub & splayed desert scrub allocation:
      // Open true desert keeps low, widely spaced dusty scrub cushions; semi-arid prairie favors golden grass.
      const climateShrubScale = isSemiAridPrairie
        ? clamp(sliceShrubWeight / 0.36, 0.25, 0.65)
        : isTrueDesert
          ? clamp(sliceShrubWeight / 0.34, 0.45, 1.25)
          : isAridClimate || spec.isArid
            ? clamp(sliceShrubWeight / 0.20, 0.55, 2.75)
            : clamp(sliceShrubWeight / 0.22, 0.55, 2.05);
      const shrubQualityScale = isLowQuality ? 0.18 : clutterDensityScale;
      const totalShrubTarget = Math.min(
        BUSH_PER_SLICE + DESERT_SCRUB_PER_SLICE,
        Math.round(
          BUSH_PER_SLICE *
            Math.max(spec.bushDensity, isSemiAridPrairie ? 0.45 : isTrueDesert ? 0.52 : 0.78) *
            climateShrubScale *
            shrubQualityScale *
            (inTown ? 0.32 : 1.0)
        )
      );
      const desertScrubShare =
        midAbsElevM > this.treelineM
          ? 0.62
          : isTrueDesert
            ? 0.84
            : isAridClimate || spec.isArid
              ? clamp((28 - localAridityI) / 14, 0.35, 0.85)
              : clamp((28 - localAridityI) / 18, 0.0, 0.88);
      const desertScrubPal =
        this.biomeId === 'desert' ? BIOME_CLUTTER_SPECS.desert.bushPalette : BIOME_CLUTTER_SPECS.arid.bushPalette;
      let bushesWritten = 0;

      // Bias 1-2 low roadside undergrowth skirt bushes near the base of roadside trees to hide trunk-to-ground seam
      for (let t = 0; t < sliceTreeAnchorCount && bushesWritten < totalShrubTarget; t++) {
        const tx = this.sliceTreeAnchorsX[t];
        const tz = this.sliceTreeAnchorsZ[t];
        const tSalt = this.sliceTreeAnchorsSalt[t];
        const skirtCount = seededRand(seed, tSalt + 41) < 0.65 ? 2 : 1;
        for (let sb = 0; sb < skirtCount && bushesWritten < totalShrubTarget; sb++) {
          const bSalt = tSalt + 50 + sb * 11;
          const bAng = seededRand(seed, bSalt + 1) * Math.PI * 2;
          const bRad = 0.55 + seededRand(seed, bSalt + 2) * 0.85;
          const bx = tx + Math.cos(bAng) * bRad;
          const bz = tz + Math.sin(bAng) * bRad;
          if (
            this.isBuildingBlocked(bx, bz) ||
            spline.isNearCrossingOrTurnaroundBulb(bx, bz, 14.0) ||
            this.isSuppressedWaterXZ(bx, bz)
          ) {
            continue;
          }

          const hit = spline.queryNearestRoad(bx, bz, this.tmpRoadHit);
          if (hit && hit.distToCenterM < MIN_CLEAR_BUSH_ROCK_M) {
            const hitProfile = sampleRoadProfileAtDistance(
              hit.distAlongCourseM,
              this.course,
              this.tmpRoadProfile
            );
            if (
              hit.distToCenterM <
              resolveRoadsideFoliageClearances(hitProfile, hasSidewalkAt(hit.distAlongCourseM)).bushClearM
            ) {
              continue;
            }
          }
          if (
            this.osmData?.isFarmlandAt(bx, bz) &&
            (!hit || hit.distToCenterM > FARMLAND_ROADSIDE_CORRIDOR_MAX_M)
          ) {
            continue;
          }
          if (spline.isPointInSwitchbackDropZone(bx, bz, hit, 28.0)) continue;
          const gy = terrain.sampleVisualGroundHeight(bx, bz, hit);
          if (!Number.isFinite(gy) || this.isSuppressedWater(bx, bz, gy)) continue;

          const scaleH = 0.65 + seededRand(seed, bSalt + 3) * 0.65;
          const scaleW = scaleH * (0.95 + seededRand(seed, bSalt + 4) * 0.35);
          const yaw = seededRand(seed, bSalt + 5) * Math.PI * 2;
          const skirtPal = spec.isArid || localAridityI < 24 ? desertScrubPal : spec.bushPalette;
          const hex = skirtPal[Math.floor(seededRand(seed, bSalt + 6) * skirtPal.length)];
          const shade = 0.82 + seededRand(seed, bSalt + 7) * 0.22;
          this.composeUpYawMat(bx, gy, bz, yaw, scaleW, scaleH, scaleW);
          if (this.pushSliceInstance(LAYER_BUSH, nearSlot, this.tmpMat, hex, shade)) {
            bushesWritten++;
          }
        }
      }

      // Organic patches of low scrub bushes & splayed desert scrub across embankments (5.5m-52m)
      const numClusters = isSemiAridPrairie ? 6 : isTrueDesert ? 7 : isAridClimate || spec.isArid ? 18 : 10;
      const latBandSpan = isTrueDesert ? 46.0 : isAridClimate || spec.isArid ? 40.0 : 35.0;
      const latMax = isTrueDesert ? 54.0 : isAridClimate || spec.isArid ? 48.0 : 42.0;
      const midFarmU = this.osmData ? this.osmData.sampleFarmlandIntensityAtDistance(canonicalMidM) : 0;
      const farmlandHedgerowBias = midFarmU >= 0.35 && !isAridClimate && !spec.isArid;
      for (let cl = 0; cl < numClusters && bushesWritten < totalShrubTarget; cl++) {
        const clSalt = sliceSaltBase + 4000 + cl * 37;
        const clDist = sliceStartM + seededRand(seed, clSalt + 1) * SLICE_LEN_M;
        const clSide = seededRand(seed, clSalt + 2) < 0.5 ? -1 : 1;
        const clProfile = sampleRoadProfileAtDistance(clDist, this.course, this.tmpRoadProfile);
        const clHasSidewalk = hasSidewalkAt(clDist);
        const clSoftW = Math.min(
          1,
          clProfile.ribinouWeight + clProfile.dirtWeight + (clHasSidewalk ? 0 : clProfile.cobbleWeight)
        );
        const clClear = resolveRoadsideFoliageClearances(clProfile, clHasSidewalk);
        const clBaseDefault = farmlandHedgerowBias
          ? 5.6
          : isTrueDesert
            ? 6.6
            : isAridClimate || spec.isArid
              ? 5.5
              : 6.0;
        const clMinBase = inChute
          ? MIN_CHUTE_CLEAR_M + 1.0
          : clSoftW > 1e-4
            ? clBaseDefault * (1 - clSoftW) + clClear.bushMinLatM * clSoftW
            : clBaseDefault;
        const clBaseLat = farmlandHedgerowBias
          ? clMinBase + seededRand(seed, clSalt + 3) * Math.max(0.5, 14.8 - clMinBase)
          : clMinBase + seededRand(seed, clSalt + 3) * latBandSpan;
        const clSize = isTrueDesert
          ? 2 + Math.floor(seededRand(seed, clSalt + 4) * 3)
          : (isAridClimate || spec.isArid ? 4 : 3) + Math.floor(seededRand(seed, clSalt + 4) * 4);

        for (let k = 0; k < clSize && bushesWritten < totalShrubTarget; k++) {
          const salt = clSalt + 5 + k * 7;
          const bDist = clDist + (seededRand(seed, salt + 1) - 0.5) * 6.5;
          if (this.isOnBridgeSpan(bDist)) continue;
          const bLatAbs = clamp(clBaseLat + (seededRand(seed, salt + 2) - 0.5) * 5.8, clMinBase, latMax);
          spline.sampleSwitchbackSideAtDistance(bDist, clSide, this.tmpSwitchback);
          // Tight switchback drop zones (<14m) and immediate retaining wall ledges (<7.8m) stay 100% clear
          if (this.tmpSwitchback.clearanceM < 14.0 && bLatAbs <= 22.0) continue;
          if (this.tmpSwitchback.hasRetainingWall && bLatAbs < 7.8) continue;

          const bLat = clSide * bLatAbs;
          spline.sampleRoadFrame(bDist, bLat, this.tmpFrame);
          const wx = this.tmpFrame.position.x;
          const wz = this.tmpFrame.position.z;
          if (
            this.isBuildingBlocked(wx, wz) ||
            spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
            this.isSuppressedWaterXZ(wx, wz)
          ) {
            continue;
          }
          if (inDenseCity && !(this.osmData && this.osmData.isParkAt(wx, wz))) continue;
          if (bLatAbs > FARMLAND_ROADSIDE_CORRIDOR_MAX_M && this.osmData?.isFarmlandAt(wx, wz)) {
            continue;
          }

          const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
          const bushInChute = inChute && this.isInBarrierChute(bDist);
          if (hit && hit.distToCenterM < (bushInChute ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_BUSH_ROCK_M)) {
            if (bushInChute) continue;
            const hitProfile = sampleRoadProfileAtDistance(
              hit.distAlongCourseM,
              this.course,
              this.tmpRoadProfile
            );
            if (
              hit.distToCenterM <
              resolveRoadsideFoliageClearances(hitProfile, hasSidewalkAt(hit.distAlongCourseM)).bushClearM
            ) {
              continue;
            }
          }

          // Inspect whether this shrub sits inside a between-leg switchback slope
          let inWideSwitchbackSlope = false;
          if (hit && hit.distToCenterM <= 26.0) {
            spline.sampleRoadFrame(hit.distAlongCourseM, 0, this.tmpFrame);
            const hitLat =
              (wx - this.tmpFrame.position.x) * this.tmpFrame.right.x +
              (wz - this.tmpFrame.position.z) * this.tmpFrame.right.z;
            const hitSide: -1 | 1 = hitLat < 0 ? -1 : 1;
            const hitSb = spline.sampleSwitchbackSideAtDistance(hit.distAlongCourseM, hitSide, this.tmpSwitchback);
            if (hitSb.hasRetainingWall || hitSb.hasUpperRoad || hitSb.clearanceM < 36.0) {
              // Suppress 100% inside tight drop chutes (<14m) or directly along retaining walls (<7.8m)
              if (hitSb.clearanceM < 14.0 || (hitSb.hasRetainingWall && hit.distToCenterM < 7.8)) {
                continue;
              }
              // Wider between-leg switchback hillside (14m..36m): sparse low alpine scrub only
              inWideSwitchbackSlope = true;
              if (seededRand(seed, salt + 19) > 0.30) continue;
            }
          }

          // Ground wide switchback hillside scrub directly on carved terrain so it never floats on a clipped verge
          const gy = inWideSwitchbackSlope
            ? terrain.sampleTerrainHeight(wx, wz)
            : terrain.sampleVisualGroundHeight(wx, wz, hit);
          if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

          const absElev = spline.baseElevationM + gy;
          if (absElev > this.treelineM + 520) continue;

          const useDesertScrub =
            !isAustraliaBushland &&
            (inWideSwitchbackSlope || seededRand(seed, salt + 8) < desertScrubShare) &&
            this.sliceWriteCursors[LAYER_DESERT_SCRUB] < DESERT_SCRUB_PER_SLICE;
          const targetLayer = useDesertScrub ? LAYER_DESERT_SCRUB : LAYER_BUSH;

          const scaleH = inWideSwitchbackSlope
            ? 0.44 + seededRand(seed, salt + 3) * 0.38 // low alpine scrub on switchback slopes
            : isAustraliaBushland
              ? 0.62 + seededRand(seed, salt + 3) * 1.15 // native Australian creekside bush & wattle shrubs
              : isTrueDesert
                ? 0.34 + seededRand(seed, salt + 3) * 0.58 // low dusty desert creosote & sage cushions
                : isAridClimate || spec.isArid
                  ? 0.42 + seededRand(seed, salt + 3) * 0.93 // multi-scale desert creosote, sagebrush & chaparral
                  : useDesertScrub
                    ? 0.50 + seededRand(seed, salt + 3) * 0.72
                    : 0.70 + seededRand(seed, salt + 3) * 1.10;
          const scaleW =
            isTrueDesert
              ? scaleH * (1.28 + seededRand(seed, salt + 4) * 0.55)
              : useDesertScrub || isAridClimate || spec.isArid
                ? scaleH * (1.12 + seededRand(seed, salt + 4) * 0.58)
                : scaleH * (0.95 + seededRand(seed, salt + 4) * 0.45);
          const yaw = seededRand(seed, salt + 5) * Math.PI * 2;
          // In Australia, lower creekside/gully banks get fresher olive-green native bush; dry ridges stay sage
          const isAustralianCreekBank = isAustraliaBushland && gy <= roadMidY + 1.5;
          const pal = isAustralianCreekBank
            ? AUSTRALIA_CREEKSIDE_BUSH_PALETTE
            : useDesertScrub || spec.isArid || localAridityI < 24
              ? desertScrubPal
              : spec.bushPalette;
          const hex = pal[Math.floor(seededRand(seed, salt + 6) * pal.length)];
          const shade = 0.88 + seededRand(seed, salt + 7) * 0.24;
          this.composeUpYawMat(wx, gy, wz, yaw, scaleW, scaleH, scaleW);
          if (this.pushSliceInstance(targetLayer, nearSlot, this.tmpMat, hex, shade)) {
            bushesWritten++;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 4. Faceted Roadside Boulders & Multi-Slab Layered Rock Outcrops (Far Window)
    // Tinted ~55% local Esri satellite pixel color + 45% neutral stone when satellite pixels exist.
    // -------------------------------------------------------------------------
    if (buildFar) {
      const tintRockColorAt = (wx: number, wz: number, salt: number): void => {
        const hex = spec.rockPalette[Math.floor(seededRand(seed, salt + 9) * spec.rockPalette.length)];
        const shade = 0.86 + seededRand(seed, salt + 10) * 0.24;
        this.tmpColor.setHex(hex).multiplyScalar(shade);
        if (
          terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample) &&
          this.tmpSatSample.cover !== 'water'
        ) {
          this.tmpSatColor
            .setRGB(
              this.tmpSatSample.r / 255,
              this.tmpSatSample.g / 255,
              this.tmpSatSample.b / 255,
              THREE.SRGBColorSpace
            )
            .multiplyScalar(shade);
          // Blend ~55% local Esri satellite pixel color + 45% neutral stone
          this.tmpColor.lerp(this.tmpSatColor, 0.55);
        }
      };

      const climateRockScale = clamp(sliceRockWeight / 0.12, 0.65, 3.0);
      const boulderTries = inDenseCity
        ? 0
        : Math.min(
            ROCK_PER_SLICE + 6,
            Math.round(
              ROCK_PER_SLICE *
                climateRockScale *
                (isTrueDesert ? 0.55 : isSemiAridPrairie ? 0.55 : 1.0) *
                clutterDensityScale
            )
          );
      for (let rk = 0; rk < boulderTries && this.sliceWriteCursors[LAYER_ROCK] < ROCK_PER_SLICE; rk++) {
        const salt = sliceSaltBase + 7000 + rk * 11;
        const rDist = sliceStartM + seededRand(seed, salt + 1) * SLICE_LEN_M;
        if (this.isOnBridgeSpan(rDist)) continue;
        const side = seededRand(seed, salt + 2) < 0.5 ? -1 : 1;
        const minLat = inChute ? MIN_CHUTE_CLEAR_M : isTrueDesert ? 6.4 : 5.4;
        const rLatAbs = minLat + seededRand(seed, salt + 3) * (isTrueDesert ? 42.0 : 34.0);
        if (rLatAbs <= 34.0 && spline.hasSwitchbackDropZoneAtDistance(rDist, side, 28.0)) continue;
        const rLat = side * rLatAbs;

        spline.sampleRoadFrame(rDist, rLat, this.tmpFrame);
        const wx = this.tmpFrame.position.x;
        const wz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(wx, wz) ||
          spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
          this.isSuppressedWaterXZ(wx, wz) ||
          this.osmData?.isFarmlandAt(wx, wz)
        ) {
          continue;
        }

        const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
        const requiredClear = inChute && this.isInBarrierChute(rDist) ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_BUSH_ROCK_M;
        if (hit && hit.distToCenterM < requiredClear) continue;
        if (spline.isPointInSwitchbackDropZone(wx, wz, hit, 28.0)) continue;

        const gy = terrain.sampleVisualGroundHeight(wx, wz, hit);
        if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

        const slopeDeg = this.estimateSlopeDeg(wx, wz);
        if (slopeDeg > 46.0) continue;
        const isSteepCutBank = slopeDeg > 20.0;
        const prairieRockDamp =
          isTrueDesert && slopeDeg < 14.0
            ? 0.16
            : isSemiAridPrairie && slopeDeg < 14.0
              ? 0.18
              : 1.0;
        const baseSpawnProb = isSteepCutBank
          ? isAustraliaBushland
            ? 0.65
            : 1.0
          : clamp(0.38 * climateRockScale * prairieRockDamp * (isAustraliaBushland ? 0.35 : 1.0), 0.06, 0.96);
        if (seededRand(seed, salt + 4) > baseSpawnProb * (inTown ? 0.35 : 0.95)) continue;

        const sizeRoll = seededRand(seed, salt + 5);
        const rScale =
          (isSteepCutBank
            ? 0.68 + sizeRoll * 1.15
            : isTrueDesert
              ? 0.28 + sizeRoll * 0.44
              : 0.36 + sizeRoll * 0.64) *
          (isAustraliaBushland ? 0.78 : 1.0);
        const sx = isSteepCutBank
          ? rScale * (1.15 + seededRand(seed, salt + 6) * 0.52)
          : rScale * (0.85 + seededRand(seed, salt + 6) * 0.35);
        const sz = isSteepCutBank
          ? rScale * (0.95 + seededRand(seed, salt + 7) * 0.45)
          : rScale * (0.85 + seededRand(seed, salt + 7) * 0.35);
        const yaw = seededRand(seed, salt + 8) * Math.PI * 2;

        const footR = Math.max(0.65, Math.max(sx, sz) * 0.72);
        const gyX0 = terrain.sampleVisualGroundHeight(wx - footR, wz);
        const gyX1 = terrain.sampleVisualGroundHeight(wx + footR, wz);
        const gyZ0 = terrain.sampleVisualGroundHeight(wx, wz - footR);
        const gyZ1 = terrain.sampleVisualGroundHeight(wx, wz + footR);
        const minFootY = Math.min(gy, gyX0, gyX1, gyZ0, gyZ1);
        if (!Number.isFinite(minFootY) || gy - minFootY > 2.2) continue;
        const slopeSinkM = Math.min(0.85, Math.max(0.0, (gy - minFootY) * 0.55));

        this.composeUpYawMat(wx, gy - slopeSinkM, wz, yaw, sx, rScale, sz);
        tintRockColorAt(wx, wz, salt);
        this.pushSliceInstanceColor(LAYER_ROCK, slot, this.tmpMat, this.tmpColor);
      }

      // Multi-Slab Layered Rock Outcrops (`LAYER_OUTCROP`, 5.6m..52m):
      // Scales up strongly on steep cut-banks and above treeline, while keeping flat desert plains open and wide
      const outcropTarget = inDenseCity
        ? 0
        : Math.min(
            OUTCROP_PER_SLICE,
            Math.round(
              (sliceRockWeight * (isAustraliaBushland ? 16 : isTrueDesert ? 11 : isSemiAridPrairie ? 6 : 36) +
                (leftIsCutBank || rightIsCutBank ? 3 : 0)) *
                (inTown ? 0.25 : 1.0)
            )
          );
      const outcropMaxTries = outcropTarget > 0 ? outcropTarget + (isTrueDesert ? 18 : 10) : 0;
      for (
        let oc = 0;
        oc < outcropMaxTries && this.sliceWriteCursors[LAYER_OUTCROP] < outcropTarget;
        oc++
      ) {
        const salt = sliceSaltBase + 11500 + oc * 13;
        const oDist = sliceStartM + seededRand(seed, salt + 1) * SLICE_LEN_M;
        if (this.isOnBridgeSpan(oDist)) continue;
        const side = seededRand(seed, salt + 2) < 0.5 ? -1 : 1;
        const minLat = inChute ? MIN_CHUTE_CLEAR_M + 0.5 : isTrueDesert ? 7.4 : 5.6;
        const oLatAbs = minLat + seededRand(seed, salt + 3) * (isTrueDesert ? 46.0 : 44.0);
        if (oLatAbs <= 34.0 && spline.hasSwitchbackDropZoneAtDistance(oDist, side, 28.0)) continue;
        const oLat = side * oLatAbs;

        spline.sampleRoadFrame(oDist, oLat, this.tmpFrame);
        const wx = this.tmpFrame.position.x;
        const wz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(wx, wz) ||
          spline.isNearCrossingOrTurnaroundBulb(wx, wz, 14.0) ||
          this.isSuppressedWaterXZ(wx, wz) ||
          this.osmData?.isFarmlandAt(wx, wz)
        ) {
          continue;
        }

        const hit = spline.queryNearestRoad(wx, wz, this.tmpRoadHit);
        const requiredClear = inChute && this.isInBarrierChute(oDist) ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_BUSH_ROCK_M;
        if (hit && hit.distToCenterM < requiredClear) continue;
        if (spline.isPointInSwitchbackDropZone(wx, wz, hit, 28.0)) continue;

        const gy = terrain.sampleVisualGroundHeight(wx, wz, hit);
        if (!Number.isFinite(gy) || this.isSuppressedWater(wx, wz, gy)) continue;

        const oSlopeDeg = isTrueDesert ? this.estimateSlopeDeg(wx, wz) : 20.0;
        const sizeRoll = seededRand(seed, salt + 4);
        const sy = isTrueDesert && oSlopeDeg < 14.0 ? 0.38 + sizeRoll * 0.46 : 0.68 + sizeRoll * 1.15;
        const sx = sy * (isTrueDesert && oSlopeDeg < 14.0 ? 1.30 + seededRand(seed, salt + 5) * 0.55 : 1.05 + seededRand(seed, salt + 5) * 0.55);
        const sz = sy * (isTrueDesert && oSlopeDeg < 14.0 ? 1.15 + seededRand(seed, salt + 6) * 0.50 : 0.95 + seededRand(seed, salt + 6) * 0.48);
        const yaw = seededRand(seed, salt + 7) * Math.PI * 2;

        this.composeUpYawMat(wx, gy, wz, yaw, sx, sy, sz);
        tintRockColorAt(wx, wz, salt);
        this.pushSliceInstanceColor(LAYER_OUTCROP, slot, this.tmpMat, this.tmpColor);
      }

      // -------------------------------------------------------------------------
      // 5. Dense Near-Corridor Hero Trees (-28m..+165m), Cut-Bank Ridge Groves & Arid Irrigated Yard Pass
      // -------------------------------------------------------------------------
    }

    if (buildNear) {
      const placePairedTreeInstance = (
        wx: number,
        gy: number,
        wz: number,
        useSecondary: boolean,
        tSalt: number,
        ageMultiplier: number,
        isIrrigatedYard = false
      ): boolean => {
        const isConiferInstance = (!useSecondary && this.treeAIsConifer) || (useSecondary && this.treeBIsConifer);
        if (isConiferInstance) {
          const baseLayer = useSecondary ? LAYER_TREE_B : LAYER_TREE_A;
          const variantRoll = seededRand(seed, tSalt * 19 + 11);
          let targetLayer =
            variantRoll < 0.36
              ? LAYER_CONIFER_SPRUCE
              : variantRoll < 0.72
                ? baseLayer
                : LAYER_CONIFER_FIR;
          if (this.sliceWriteCursors[targetLayer] >= PER_SLICE_CAPS[targetLayer]) {
            if (this.sliceWriteCursors[baseLayer] < PER_SLICE_CAPS[baseLayer]) {
              targetLayer = baseLayer;
            } else {
              return false;
            }
          }
          composeNaturalTreeMatrix(wx, gy, wz, seed, tSalt, this.tmpMat, ageMultiplier);
          sampleConiferFoliageColor(seed, tSalt, this.tmpColor);
          // Single opaque draw call per conifer variant (no separate trunk push!)
          this.pushSliceInstanceColor(targetLayer, nearSlot, this.tmpMat, this.tmpColor);
          return true;
        }

        const foliageLayer = useSecondary ? LAYER_TREE_B : LAYER_TREE_A;
        const trunkLayer = useSecondary ? LAYER_TREE_B_TRUNK : LAYER_TREE_A_TRUNK;
        if (this.sliceWriteCursors[foliageLayer] >= PER_SLICE_CAPS[foliageLayer]) return false;

        composeNaturalTreeMatrix(wx, gy, wz, seed, tSalt, this.tmpMat, ageMultiplier);
        const isAspenInstance = this.isWesternMontane && useSecondary;
        sampleTreeFoliageColor(
          this.biomeId,
          seed,
          tSalt,
          this.tmpColor,
          isAspenInstance,
          this.isWesternMontane,
          isIrrigatedYard,
          isAustraliaBushland && !useSecondary
        );
        this.pushSliceInstanceColor(foliageLayer, nearSlot, this.tmpMat, this.tmpColor);
        this.pushSliceInstanceColor(trunkLayer, nearSlot, this.tmpMat, WHITE_COLOR);
        return true;
      };

      // ~72% conifer (primary) / ~28% quaking aspen (secondary) on Western NA mountain routes;
      // in Australia, ~82% tall open Eucalyptus / ~18% native creekside broadleaf;
      // in non-AU arid/semi-arid biomes, LAYER_TREE_A = wild juniper and LAYER_TREE_B = irrigated broadleaf yard trees
      const secondaryThreshold = isAustraliaBushland ? 0.82 : this.isWesternMontane ? 0.72 : 0.62;

      for (let t = 0; t < sliceTreeAnchorCount; t++) {
        const wx = this.sliceTreeAnchorsX[t];
        const gy = this.sliceTreeAnchorsY[t];
        const wz = this.sliceTreeAnchorsZ[t];
        const salt = this.sliceTreeAnchorsSalt[t];
        const taperHeightScale = this.sliceTreeAnchorsScale[t];
        const anchorInPark = this.osmData ? this.osmData.isParkAt(wx, wz) : false;
        const useSecondary =
          !isAustraliaBushland && (isAridClimate || spec.isArid)
            ? anchorInPark
            : seededRand(seed, salt + 6) > secondaryThreshold;

        if (
          !placePairedTreeInstance(
            wx,
            gy,
            wz,
            useSecondary,
            salt,
            taperHeightScale,
            (isAridClimate || spec.isArid) && anchorInPark
          )
        ) {
          continue;
        }

        // Spawn 1-2 multi-age companion saplings (restricted to sparse 0-1 small junipers in open desert)
        const companionRoll = seededRand(seed, salt + 21);
        const companionCount =
          (isAridClimate || spec.isArid) && !anchorInPark
            ? companionRoll < 0.32
              ? 1
              : 0
            : companionRoll < 0.42
              ? 2
              : companionRoll < 0.85
                ? 1
                : 0;
        for (let c = 0; c < companionCount; c++) {
          const cSalt = salt + 100 + c * 19;
          const cAng = seededRand(seed, cSalt + 1) * Math.PI * 2;
          const cDist = 2.5 + seededRand(seed, cSalt + 2) * 4.0;
          const cx = wx + Math.cos(cAng) * cDist;
          const cz = wz + Math.sin(cAng) * cDist;
          if (
            this.isBuildingBlocked(cx, cz) ||
            spline.isNearCrossingOrTurnaroundBulb(cx, cz, 14.0) ||
            this.isSuppressedWaterXZ(cx, cz)
          ) {
            continue;
          }

          const cHit = spline.queryNearestRoad(cx, cz, this.tmpRoadHit);
          if (cHit) {
            let cMinClear = MIN_CLEAR_TREE_M;
            if (this.enhancedSceneryV1) {
              if (this.isInBarrierChute(cHit.distAlongCourseM)) {
                cMinClear = Math.max(cMinClear, MIN_CHUTE_CLEAR_M);
              }
              if (this.isOnBridgeSpan(cHit.distAlongCourseM)) {
                cMinClear = Math.max(cMinClear, 14.0);
              }
            }
            if (cHit.distToCenterM < cMinClear) continue;
          }
          if (
            this.osmData?.isFarmlandAt(cx, cz) &&
            !this.osmData.isForestAt(cx, cz) &&
            !this.osmData.isParkAt(cx, cz) &&
            (!cHit || cHit.distToCenterM > FARMLAND_ROADSIDE_CORRIDOR_MAX_M) &&
            !this.osmData.isFarmlandBoundaryAt(cx, cz)
          ) {
            continue;
          }
          if (spline.isPointInSwitchbackDropZone(cx, cz, cHit, 28.0)) continue;

          const cGy = terrain.sampleVisualGroundHeight(cx, cz, cHit);
          if (!Number.isFinite(cGy) || this.isSuppressedWater(cx, cz, cGy)) continue;
          const cTaper = computeSubalpineTreelineTaper(
            spline.baseElevationM + cGy,
            this.treelineM
          );
          if (cTaper.densityScale <= 0.01) continue;
          if (this.estimateSlopeDeg(cx, cz) > 37) continue;

          const saplingScale =
            (isAridClimate || spec.isArid) && !anchorInPark
              ? (0.50 + seededRand(seed, cSalt + 3) * 0.24) * cTaper.heightScale * 0.85
              : (0.55 + seededRand(seed, cSalt + 3) * 0.27) * cTaper.heightScale;
          placePairedTreeInstance(
            cx,
            cGy,
            cz,
            useSecondary,
            cSalt,
            saplingScale,
            (isAridClimate || spec.isArid) && anchorInPark
          );
        }
      }

      // 5B. Irrigated Settlement & Building-Edge Yard Shade Trees in Arid/Semi-Arid Climates
      // Clusters watered broadleaf shade trees snugly around homes, desert ranches, yards, and town parks.
      if (isAridClimate || spec.isArid) {
        const sliceBuildings = this.buildingsBySlice.get(canonicalSliceIdx);
        if (sliceBuildings && sliceBuildings.length > 0) {
          for (
            let bIdx = 0;
            bIdx < sliceBuildings.length &&
            this.sliceWriteCursors[LAYER_TREE_B] < PER_SLICE_CAPS[LAYER_TREE_B];
            bIdx++
          ) {
            const b = sliceBuildings[bIdx];
            if (b.heightM >= 25.0) continue;
            const yardSalt = sliceSaltBase + 13000 + bIdx * 31;
            const yardCount = computeBuildingYardTreeOffsets(
              b.widthM,
              b.depthM,
              b.yawRad,
              seed,
              yardSalt,
              this.tmpYardOffsets
            );
            for (let yk = 0; yk < yardCount; yk++) {
              const tSalt = yardSalt + 100 + yk * 17;
              const tx = b.x + this.tmpYardOffsets[yk].dx;
              const tz = b.z + this.tmpYardOffsets[yk].dz;
              if (this.isInsideAnyBuildingFootprint(tx, tz, canonicalSliceIdx, 1.8)) continue;
              if (spline.isNearCrossingOrTurnaroundBulb(tx, tz, 14.0) || this.isSuppressedWaterXZ(tx, tz)) continue;

              const hit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
              const hitDistM = hit ? hit.distAlongCourseM : canonicalMidM;
              let reqClear = this.isInBarrierChute(hitDistM) ? MIN_CHUTE_CLEAR_M : MIN_CLEAR_TREE_M;
              if (this.enhancedSceneryV1 && hit && this.isOnBridgeSpan(hit.distAlongCourseM)) {
                reqClear = Math.max(reqClear, 14.0);
              }
              if (hit && hit.distToCenterM < reqClear) continue;
              if (spline.isPointInSwitchbackDropZone(tx, tz, hit, 28.0)) continue;

              const gy = terrain.sampleVisualGroundHeight(tx, tz, hit);
              if (!Number.isFinite(gy) || this.isSuppressedWater(tx, tz, gy)) continue;
              const taper = computeSubalpineTreelineTaper(
                spline.baseElevationM + gy,
                this.treelineM
              );
              if (taper.densityScale <= 0.01) continue;
              if (this.estimateSlopeDeg(tx, tz) > 34) continue;

              const shadeScale = (0.78 + seededRand(seed, tSalt + 3) * 0.36) * taper.heightScale;
              placePairedTreeInstance(tx, gy, tz, true, tSalt, shadeScale, true);
            }
          }
        } else if (inTown && this.osmData) {
          // Sparse OSM town / park yard fallback inside arid settlements without building footprints
          for (
            let tw = 0;
            tw < 4 && this.sliceWriteCursors[LAYER_TREE_B] < PER_SLICE_CAPS[LAYER_TREE_B];
            tw++
          ) {
            const tSalt = sliceSaltBase + 13700 + tw * 23;
            const tDist = sliceStartM + seededRand(seed, tSalt + 1) * SLICE_LEN_M;
            const tSide: -1 | 1 = seededRand(seed, tSalt + 2) < 0.5 ? -1 : 1;
            const tLatAbs = 22.0 + seededRand(seed, tSalt + 3) * 26.0;
            spline.sampleRoadFrame(tDist, tSide * tLatAbs, this.tmpFrame);
            const tx = this.tmpFrame.position.x;
            const tz = this.tmpFrame.position.z;
            const inYardOrPark = this.osmData.isParkAt(tx, tz) || this.osmData.isTownAt(tx, tz);
            if (!inYardOrPark) continue;
            if (
              this.isBuildingBlocked(tx, tz) ||
              spline.isNearCrossingOrTurnaroundBulb(tx, tz, 14.0) ||
              this.isSuppressedWaterXZ(tx, tz)
            ) {
              continue;
            }

            const hit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
            if (hit) {
              let townMinClear = MIN_CLEAR_TREE_M;
              if (this.enhancedSceneryV1) {
                if (this.isInBarrierChute(hit.distAlongCourseM)) {
                  townMinClear = Math.max(townMinClear, MIN_CHUTE_CLEAR_M);
                }
                if (this.isOnBridgeSpan(hit.distAlongCourseM)) {
                  townMinClear = Math.max(townMinClear, 14.0);
                }
              }
              if (hit.distToCenterM < townMinClear) continue;
            }
            if (spline.isPointInSwitchbackDropZone(tx, tz, hit, 28.0)) continue;

            const gy = terrain.sampleVisualGroundHeight(tx, tz, hit);
            if (!Number.isFinite(gy) || this.isSuppressedWater(tx, tz, gy)) continue;
            const taper = computeSubalpineTreelineTaper(spline.baseElevationM + gy, this.treelineM);
            if (taper.densityScale <= 0.01 || this.estimateSlopeDeg(tx, tz) > 34) continue;

            const shadeScale = (0.76 + seededRand(seed, tSalt + 4) * 0.34) * taper.heightScale;
            placePairedTreeInstance(tx, gy, tz, true, tSalt, shadeScale, true);
          }
        }
      }

    }

    if (buildFar) {
      // -------------------------------------------------------------------------
      // 6. Constant-Budget Midground Carpet (55m-280m, 18-tri silhouettes):
      // Wooded pixels below treeline spawn 3D tree silhouettes (`LAYER_MIDGROUND_TREE`);
      // dry 'bare', arid/semi-arid, or above-treeline slopes spawn 3D rock-outcrop + scrub silhouettes (`LAYER_MIDGROUND_OUTCROP`).
      // -------------------------------------------------------------------------
      const tintRockColorAt = (wx: number, wz: number, salt: number): void => {
        const hex = spec.rockPalette[Math.floor(seededRand(seed, salt + 9) * spec.rockPalette.length)];
        const shade = 0.86 + seededRand(seed, salt + 10) * 0.24;
        this.tmpColor.setHex(hex).multiplyScalar(shade);
        if (
          terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample) &&
          this.tmpSatSample.cover !== 'water'
        ) {
          this.tmpSatColor
            .setRGB(
              this.tmpSatSample.r / 255,
              this.tmpSatSample.g / 255,
              this.tmpSatSample.b / 255,
              THREE.SRGBColorSpace
            )
            .multiplyScalar(shade);
          this.tmpColor.lerp(this.tmpSatColor, 0.55);
        }
      };
      const midCarpetBudget = Math.min(
        MIDGROUND_TREE_PER_SLICE,
        Math.round(
          MIDGROUND_TREE_PER_SLICE *
            (inTown ? 0.38 : isTrueDesert ? 0.42 : 0.96) *
            clutterDensityScale
        )
      );
      const midMaxTries = midCarpetBudget + 20;
      let midPlaced = 0;
      const aridScrubOutcropPal =
        this.biomeId === 'desert' ? BIOME_CLUTTER_SPECS.desert.bushPalette : BIOME_CLUTTER_SPECS.arid.bushPalette;
      for (let m = 0; m < midMaxTries && midPlaced < midCarpetBudget; m++) {
        const mSalt = sliceSaltBase + 15000 + m * 17;
        const mDist = sliceStartM + seededRand(seed, mSalt + 1) * SLICE_LEN_M;
        const mSide: -1 | 1 = seededRand(seed, mSalt + 2) < 0.5 ? -1 : 1;
        // Pack denser between 55m-165m and taper smoothly out to 280m
        const uLat = seededRand(seed, mSalt + 3);
        const mLatAbs = 55.0 + uLat * uLat * 225.0; // 55m..280m

        spline.sampleRoadFrame(mDist, mSide * mLatAbs, this.tmpFrame);
        const mx = this.tmpFrame.position.x;
        const mz = this.tmpFrame.position.z;
        if (
          this.isBuildingBlocked(mx, mz) ||
          spline.isNearCrossingOrTurnaroundBulb(mx, mz, 18.0) ||
          this.isSuppressedWaterXZ(mx, mz)
        ) {
          continue;
        }
        const mInPark = this.osmData ? this.osmData.isParkAt(mx, mz) : false;
        const mInTown = this.osmData ? this.osmData.isTownAt(mx, mz) : false;
        if (!mInPark && mInTown && seededRand(seed, mSalt + 4) < 0.72) {
          continue;
        }
        const mInForest = this.osmData ? this.osmData.isForestAt(mx, mz) : false;
        const mInFarmland =
          !mInForest && !mInPark && this.osmData ? this.osmData.isFarmlandAt(mx, mz) : false;
        // Keep open agricultural field interiors 100% clear; allow only rare outer boundary framing trees before terrain queries
        if (
          mInFarmland &&
          (!this.osmData?.isFarmlandBoundaryAt(mx, mz) || seededRand(seed, mSalt + 15) >= 0.05)
        ) {
          continue;
        }

        const mHit = spline.queryNearestRoad(mx, mz, this.tmpRoadHit);
        if (mHit && mHit.distToCenterM < 52.0) continue;
        if (spline.isPointInSwitchbackDropZone(mx, mz, mHit, 28.0)) continue;

        const mGy = terrain.sampleVisualGroundHeight(mx, mz, mHit);
        if (!Number.isFinite(mGy) || this.isSuppressedWater(mx, mz, mGy)) continue;
        const mSlopeDeg = this.estimateSlopeDeg(mx, mz);
        if (mSlopeDeg > 42) continue;

        const mAbsElev = spline.baseElevationM + mGy;
        const mTaper = computeSubalpineTreelineTaper(mAbsElev, this.treelineM);
        if (mInFarmland) {
          if (
            mTaper.densityScale > 0.01 &&
            this.sliceWriteCursors[LAYER_MIDGROUND_TREE] < MIDGROUND_TREE_PER_SLICE
          ) {
            const midAgeScale = (0.85 + seededRand(seed, mSalt + 7) * 0.35) * mTaper.heightScale;
            composeNaturalTreeMatrix(mx, mGy, mz, seed, mSalt, this.tmpMat, midAgeScale);
            sampleTreeFoliageColor(
              this.biomeId,
              seed,
              mSalt,
              this.tmpColor,
              false,
              this.isWesternMontane
            );
            if (
              this.pushSliceInstanceColor(
                LAYER_MIDGROUND_TREE,
                slot,
                this.tmpMat,
                this.tmpColor
              )
            ) {
              midPlaced++;
            }
          }
          continue;
        }
        terrain.sampleSatelliteGroundCover(mx, mz, this.tmpSatSample);
        solveClimateClutterWeights(
          localAridityI,
          localMeanTempC,
          mAbsElev,
          this.treelineM,
          this.tmpSatSample.cover,
          mInForest || mInPark,
          this.tmpWeights
        );

        const midTreeProb =
          (this.tmpWeights.treeWeight /
            Math.max(
              1e-4,
              this.tmpWeights.treeWeight +
                this.tmpWeights.rockWeight +
                this.tmpWeights.shrubWeight * 0.65
            )) *
          mTaper.densityScale *
          (isAustraliaBushland
            ? 1.15
            : isAridClimate && !mInPark && !mInTown
              ? 0.55
              : 1.0);

        const isIrrigatedMid = (isAridClimate || spec.isArid) && (mInPark || mInTown);
        const spawnMidTree =
          mTaper.densityScale > 0.01 &&
          (mInPark || seededRand(seed, mSalt + 5) < midTreeProb) &&
          this.sliceWriteCursors[LAYER_MIDGROUND_TREE] < MIDGROUND_TREE_PER_SLICE;

        if (spawnMidTree) {
          const isAspenMid =
            this.isWesternMontane && seededRand(seed, mSalt + 6) > 0.72;
          const midAgeScale = isAustraliaBushland
            ? (0.78 + seededRand(seed, mSalt + 7) * 0.42) * mTaper.heightScale
            : isAridClimate && !isIrrigatedMid
              ? (0.42 + seededRand(seed, mSalt + 7) * 0.26) * mTaper.heightScale
              : (0.85 + seededRand(seed, mSalt + 7) * 0.45) * mTaper.heightScale;
          composeNaturalTreeMatrix(mx, mGy, mz, seed, mSalt, this.tmpMat, midAgeScale);
          sampleTreeFoliageColor(
            this.biomeId,
            seed,
            mSalt,
            this.tmpColor,
            isAspenMid,
            this.isWesternMontane,
            isIrrigatedMid,
            isAustraliaBushland
          );
          if (
            this.pushSliceInstanceColor(
              LAYER_MIDGROUND_TREE,
              slot,
              this.tmpMat,
              this.tmpColor
            )
          ) {
            midPlaced++;
          }
        } else if (
          !inDenseCity &&
          this.sliceWriteCursors[LAYER_MIDGROUND_OUTCROP] < MIDGROUND_OUTCROP_PER_SLICE &&
          (!isSemiAridPrairie || seededRand(seed, mSalt + 15) < 0.10)
        ) {
          const midOutcropScale = isSemiAridPrairie
            ? 0.50 + seededRand(seed, mSalt + 8) * 0.45
            : isTrueDesert
              ? 0.70 + seededRand(seed, mSalt + 8) * 0.65
              : 0.85 + seededRand(seed, mSalt + 8) * 1.15;
          const midYScale =
            isTrueDesert && mSlopeDeg < 14.0
              ? midOutcropScale * (0.46 + seededRand(seed, mSalt + 16) * 0.26)
              : midOutcropScale;
          const yaw = seededRand(seed, mSalt + 9) * Math.PI * 2;
          this.composeUpYawMat(
            mx,
            mGy,
            mz,
            yaw,
            midOutcropScale * (1.02 + seededRand(seed, mSalt + 10) * 0.40),
            midYScale,
            midOutcropScale * (1.02 + seededRand(seed, mSalt + 11) * 0.40)
          );
          if ((isAridClimate || spec.isArid) && seededRand(seed, mSalt + 12) < 0.45) {
            const scrubHex =
              aridScrubOutcropPal[
                Math.floor(seededRand(seed, mSalt + 13) * aridScrubOutcropPal.length)
              ];
            const shade = 0.88 + seededRand(seed, mSalt + 14) * 0.20;
            this.tmpColor.setHex(scrubHex).multiplyScalar(shade);
          } else {
            tintRockColorAt(mx, mz, mSalt);
          }
          if (
            this.pushSliceInstanceColor(
              LAYER_MIDGROUND_OUTCROP,
              slot,
              this.tmpMat,
              this.tmpColor
            )
          ) {
            midPlaced++;
          }
        }
      }
    }

    // Record exact written counts per layer so clearFarSlot / clearNearSlot / clearGrassSlot clear efficiently
    if (buildFar) {
      const farOff = farSlot * LAYER_COUNT;
      for (let l = 0; l < LAYER_COUNT; l++) {
        if (LAYER_TIER[l] === TIER_FAR) {
          const written = this.sliceWriteCursors[l];
          this.farSlotActiveCounts[farOff + l] = written;
          this.layerActiveTotals[l] += written;
        }
      }
    }
    if (buildNear) {
      const nearOff = nearSlot * LAYER_COUNT;
      for (let l = 0; l < LAYER_COUNT; l++) {
        if (LAYER_TIER[l] === TIER_NEAR) {
          const written = this.sliceWriteCursors[l];
          this.nearSlotActiveCounts[nearOff + l] = written;
          this.layerActiveTotals[l] += written;
        }
      }
    }
    if (buildGrass) {
      const grassOff = grassSlot * LAYER_COUNT;
      for (let l = 0; l < LAYER_COUNT; l++) {
        if (LAYER_TIER[l] === TIER_GRASS) {
          const written = this.sliceWriteCursors[l];
          this.grassSlotActiveCounts[grassOff + l] = written;
          this.layerActiveTotals[l] += written;
        }
      }
    }
  }
}
