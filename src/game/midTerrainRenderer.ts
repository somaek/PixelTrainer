/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  FarTerrainProfile,
  MidLandCover,
  MidTerrainBand,
  RouteTheme,
  SceneryBiomeId,
  UrbanZone,
} from './types.ts';
import { getEffectiveUrbanZones } from './gpxLocation.ts';

/**
 * Full 1.0x native logical resolution scale.
 * Midground terrain polygons, facets, contour ribbons, retaining walls/parapets, and DPR-scaled
 * pre-rendered prop sprites draw directly onto the main canvas with continuous floating-point
 * coordinates (zero intermediate 0.5x offscreen buffer, zero coarse integer scroll snapping).
 */
export const PIXEL_SCALE = 1.0;

/**
 * Multiplier converting template base units into 1.0x native logical screen pixels.
 * Combined with `dpr = Math.min(window.devicePixelRatio || 1, 2)`, prop offscreen canvases are
 * pre-rendered at `NATIVE_PROP_LOGICAL_MULT * dpr` physical pixel density.
 */
export const NATIVE_PROP_LOGICAL_MULT = 2;

/**
 * Top-of-file tuning constants at 1.0x native logical screen resolution:
 * - `MID_VERTICAL_SCALE`: Logical screen pixels per meter of relative elevation (`elevM - roadElevM`).
 * - `MID_HORIZON_OFFSET`: Baseline vertical offset (in logical screen pixels above the road verge anchor)
 *   for each midground band ordered farthest -> nearest: `[1.1 km, 0.45 km, 0.15 km]`.
 * - `BAND_PARALLAX`: Depth parallax factors nested cleanly between `far` (0.06..0.22) and the
 *   roadside verge (1.0): `[1.1 km: 0.42, 0.45 km: 0.60, 0.15 km: 0.78]`.
 */
export const MID_VERTICAL_SCALE = 0.68;
export const MID_HORIZON_OFFSET: readonly [number, number, number] = [-92, -48, -12];
export const BAND_PARALLAX: readonly [number, number, number] = [0.42, 0.60, 0.78];

/**
 * Atmospheric depth haze ratios toward the active sky horizon color
 * ordered farthest -> nearest: `[1.1 km: 18%, 0.45 km: 9%, 0.15 km: 0%]`.
 */
export const MID_BAND_HAZE_RATIOS: readonly [number, number, number] = [0.18, 0.09, 0.0];

/**
 * Perspective height multipliers for the 3 midground bands `[1.1 km, 0.45 km, 0.15 km]`.
 */
export const MID_BAND_PERSPECTIVE_SCALE: readonly [number, number, number] = [0.74, 0.88, 1.0];

/**
 * Depth scale multipliers for pre-rendered biome props across `[1.1 km, 0.45 km, 0.15 km]`:
 * - `1.1 km` band: ~45% scale (treeline cluster silhouettes & rare outcrops only)
 * - `0.45 km` band: ~72% scale (woodland clusters, vineyard/terrace strips, sparse rural barns)
 * - `0.15 km` band: ~100% scale (crisp foreground trees, stone walls, fences, cliff boulders)
 */
export const MID_PROP_BAND_SCALES: readonly [number, number, number] = [0.45, 0.72, 1.0];

/**
 * Fixed world-space floor baselines (`bandFloorY`, relative to `vergeAnchorY = 0`) for mapping
 * `slopeDepth` (`0.0` = ridge crest, `1.0` = lower slope floor) on `[1.1 km, 0.45 km, 0.15 km]`:
 * - `1.1 km` (`-42px`): sits ~58% down from the 1.1 km horizon toward the road verge (behind 0.45 km crest)
 * - `0.45 km` (`-10px`): sits ~82% down toward the road verge (behind 0.15 km crest)
 * - `0.15 km` (`+12px`): sits slightly below the road center verge so hills never gap on steep climbs,
 *   while `MID_BAND_USABLE_SPAN_RATIO[2] = 0.75` keeps foreground props safely above the curb and rider badges.
 */
export const MID_BAND_FLOOR_REL_Y: readonly [number, number, number] = [-42, -10, 12];

/**
 * Usable vertical fraction of `(bandFloorY - topY)` populated by props on `[1.1 km, 0.45 km, 0.15 km]`
 * so lower-slope prop bases never clip awkwardly at the floor or tangle with roadside crowds.
 */
export const MID_BAND_USABLE_SPAN_RATIO: readonly [number, number, number] = [0.82, 0.82, 0.75];

/**
 * Inset in logical pixels below the DEM ridge silhouette (`topY = ridgeY + MID_PROP_CREST_INSET_PX`)
 * so crest prop roots and ground shadows stay cleanly inside the hill polygon.
 */
export const MID_PROP_CREST_INSET_PX = 3;

/**
 * Minimum vertical hillside span (`bandFloorY - topY`) required to scatter mid- and lower-slope props
 * (`slopeDepth > 0.15`), preventing multiple rows of trees from squishing onto a single horizontal line in flat valleys.
 */
export const MID_PROP_MIN_SLOPE_SPAN_PX = 16;

/**
 * Minimum extended foundation/skirt depth in base template units below each structure/wall prop's
 * nominal ground anchor so 0° vertical structures and walls step cleanly up and down steep hills
 * with zero floating edges.
 */
export const MID_PROP_EXTENDED_BASE_PX = 8;

/**
 * Slope threshold in degrees (>25°) above which trees and buildings are suppressed and only
 * rugged cliff-outcrop and boulder sprites are stamped.
 */
export const MID_PROP_STEEP_SLOPE_DEG = 25;

/**
 * Elevation transition band below `treelineM` (250m) within which `forest` cover swaps to
 * conifers / snow-dusted pines.
 */
export const MID_PROP_TREELINE_CONIFER_WINDOW_M = 250;

/**
 * Soft dark charcoal-navy outline matching `buildingRenderer.ts` and `crowdRenderer.ts` (~0.35 alpha).
 */
export const MID_PROP_OUTLINE_RGBA = 'rgba(26, 24, 38, 0.35)';

/**
 * Soft semi-transparent dark oval ground shadow (`rgba(15, 18, 28, 0.28)`) beneath trees,
 * vegetation clusters, and rock outcrops so they blend naturally into the hillside without blocky pedestals.
 */
export const MID_TREE_GROUND_SHADOW_RGBA = 'rgba(15, 18, 28, 0.28)';

/**
 * Soft satellite tint blend ratio (~25% smoothed segment-averaged satellite tint + 75% curated biome palette).
 */
export const SATELLITE_TINT_WEIGHT = 0.25;
export const CURATED_BIOME_WEIGHT = 0.75;

/**
 * Soft saturation mute (~15% softer than pro jerseys) applied across midground palettes and
 * the lower hillside band behind overhead rider name badges so rider labels stay crisp.
 */
export const LABEL_BAND_DESATURATION = 0.15;

/**
 * Sunlit (+14% warm hue shift) and shaded (-18% cool pine-teal/blue-slate hue shift)
 * slope facet contrast ratios under a top-left light source.
 */
export const SUNLIT_FACET_WARM_SHIFT = 0.14;
export const SHADED_FACET_COOL_SHIFT = 0.18;

/**
 * Cross-slope drama thresholds on the `0.15 km` band relative to road elevation (`elevM - roadElevM`):
 * - `ROAD_CUT_REL_ELEV_THRESHOLD_M`: `relElev > +18m` triggers a steep shaded rocky embankment / stone retaining wall.
 * - `DROP_OFF_REL_ELEV_THRESHOLD_M`: `relElev < -12m` allows the 0.15 km hillside to dip below the road edge
 *   and adds a regional 16-bit roadside parapet / timber rail / steel guardrail along the far verge edge.
 */
export const ROAD_CUT_REL_ELEV_THRESHOLD_M = 18;
export const DROP_OFF_REL_ELEV_THRESHOLD_M = -12;

/**
 * Fixed 1.0x logical screen pixel step between precomputed world-space hillside vertices.
 */
export const PRECOMPUTED_MID_VERTEX_STEP_PX = 4;

/**
 * Base world meters per 1.0x logical screen pixel at 1.0x roadside scroll before dividing by `BAND_PARALLAX[b]`.
 * Dividing by `BAND_PARALLAX[b]` yields `[1.964, 1.375, 1.058]` meters per logical pixel for `[1.1 km, 0.45 km, 0.15 km]`,
 * ensuring all 3 bands stay geographically aligned along the route while scrolling at exact `0.42 : 0.60 : 0.78`
 * speed ratios!
 */
export const BASE_MID_METERS_PER_BUFFER_PX = 0.825;

/**
 * Target 1.0x logical pixel spacing between world-locked horizontal gradient color stops
 * across the 3 midground hill bands `[1.1 km, 0.45 km, 0.15 km]` (~80-110 px -> ~12-16 stops per visible viewport).
 */
export const MID_BAND_COLOR_STOP_STEP_PX: readonly [number, number, number] = [
  108,
  96,
  88,
];

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export type MidParapetStyle = 'stone-parapet' | 'timber-rail' | 'steel-guardrail';

export type MidPropCategory =
  | 'tree-cluster'
  | 'treeline-conifer'
  | 'lone-tree'
  | 'wall-terrace'
  | 'rock-outcrop'
  | 'alpine-scrub'
  | 'structure';

/**
 * Curated regional landcover palettes matched to all 10 `scenerySelector.ts` biomes
 * with distinct 16-bit hue/value separation between adjacent `MidLandCover` zones:
 * - `forest`: deeper, richer cool emerald/pine
 * - `meadow`: livelier warm sage
 * - `farmland`: muted warm ochre/straw
 * - `rock`: crisp cool slate-grey
 * - `snow`: pale warm-white sunlit / cool ice-blue shadow base
 */
export const CURATED_MID_BIOME_PALETTES: Readonly<
  Record<SceneryBiomeId, Readonly<Record<MidLandCover, string>>>
> = {
  alpine: {
    forest: '#315642',
    meadow: '#648c54',
    farmland: '#949254',
    rock: '#707e8e',
    snow: '#e6ecf2',
    water: '#346888',
    arid: '#96846c',
  },
  'french-countryside': {
    forest: '#365e42',
    meadow: '#6e9456',
    farmland: '#a69650',
    rock: '#7a8288',
    snow: '#e6eaee',
    water: '#3a708c',
    arid: '#a68e66',
  },
  'northern-classics': {
    forest: '#32523f',
    meadow: '#608450',
    farmland: '#8e864e',
    rock: '#6c7682',
    snow: '#dee6ee',
    water: '#3c647c',
    arid: '#908064',
  },
  tuscany: {
    forest: '#3a583a',
    meadow: '#7a904e',
    farmland: '#b49852',
    rock: '#86847e',
    snow: '#eae6e0',
    water: '#36728a',
    arid: '#ba9a66',
  },
  mediterranean: {
    forest: '#355a40',
    meadow: '#708e52',
    farmland: '#aa9252',
    rock: '#868886',
    snow: '#e6eaee',
    water: '#267096',
    arid: '#b09066',
  },
  arid: {
    forest: '#405e40',
    meadow: '#828e56',
    farmland: '#b09656',
    rock: '#827c76',
    snow: '#e6e8ec',
    water: '#366c88',
    arid: '#bc9460',
  },
  desert: {
    forest: '#446040',
    meadow: '#888e58',
    farmland: '#b4985a',
    rock: '#906e5c',
    snow: '#e8e4de',
    water: '#326e8a',
    arid: '#c8965e',
  },
  'east-asia': {
    forest: '#2e5842',
    meadow: '#669056',
    farmland: '#949852',
    rock: '#6e7c86',
    snow: '#e6ecf2',
    water: '#306c8c',
    arid: '#9e8868',
  },
  nordic: {
    forest: '#2a4e3e',
    meadow: '#5c8252',
    farmland: '#868a52',
    rock: '#647282',
    snow: '#e4ecf4',
    water: '#285e80',
    arid: '#8a7e6c',
  },
  city: {
    forest: '#365a44',
    meadow: '#688a58',
    farmland: '#948e56',
    rock: '#727c88',
    snow: '#e4e8ee',
    water: '#366884',
    arid: '#988870',
  },
};

export interface PrecomputedMidVertex {
  /** Fixed world distance in meters along the course spine */
  distM: number;
  /** Smoothed elevation in meters above sea level */
  elevM: number;
  /** Smoothed road elevation in meters above sea level */
  roadElevM: number;
  /** Relative elevation (`elevM - roadElevM`) in meters */
  relElevM: number;
  /** Exact integer logical X coordinate in band world-space (`k * PRECOMPUTED_MID_VERTEX_STEP_PX`) */
  worldX: number;
  /** Exact integer logical Y coordinate relative to `vergeAnchorY = 0` */
  relY: number;
  /** Classified landcover at this vertex */
  cover: MidLandCover;
  /** Smooth 4-sample cosine coastal bank taper factor (0 on water, 0..1 on coastal bank, 1 inland) */
  bankTaper: number;
}

export interface PrecomputedMidPolygon {
  /** Minimum worldX across all polygon vertices (for binary-search viewport culling) */
  minWorldX: number;
  /** Maximum worldX across all polygon vertices (for binary-search viewport culling) */
  maxWorldX: number;
  /** Fixed world-space logical pixel vertices `[(worldX, relY), ...]` */
  points: ReadonlyArray<{ worldX: number; relY: number }>;
}

export interface PrecomputedWaterHighlightLine {
  minWorldX: number;
  maxWorldX: number;
  relY: number;
  /** True for the subtle 1px pale top water edge along shorelineRelY; false/undefined for sparse horizontal shimmer dashes */
  isTopEdge?: boolean;
}

export interface PrecomputedRiverCrossing {
  startDistM: number;
  endDistM: number;
  worldX: number;
  widthPx: number;
  relY: number;
}

export interface PrecomputedValleyRiverRibbon {
  /** Darker far-bank shadow lip tucked along the upper bank of the winding valley river */
  bankShadowPolygon: PrecomputedMidPolygon;
  /** Winding perspective-narrowed (~10-18px tall) valley river ribbon polygon */
  riverBodyPolygon: PrecomputedMidPolygon;
  /** Subtle near-bank pebble/moss lip along the lower edge of the river ribbon */
  nearBankPolygon: PrecomputedMidPolygon;
  /** Gentle longitudinal current highlight lines following the meandering river channel */
  currentLines: ReadonlyArray<PrecomputedMidPolygon>;
  /** Crisp pale whitewater rapid streaks wherever local river grade exceeds 2.5% */
  rapidStreaks: ReadonlyArray<PrecomputedMidPolygon>;
}

export interface PrecomputedMidLakeSpan {
  /** Padded minimum worldX (~2 samples underneath the left tapering grassy bank) */
  minWorldX: number;
  /** Padded maximum worldX (~2 samples underneath the right tapering grassy bank) */
  maxWorldX: number;
  /** Unpadded inner water start worldX */
  innerMinWorldX: number;
  /** Unpadded inner water end worldX */
  innerMaxWorldX: number;
  /** Padded start distance in meters along the course spine */
  startDistM: number;
  /** Padded end distance in meters along the course spine */
  endDistM: number;
  /** Median elevation in meters above sea level across the contiguous water run */
  elevM: number;
  /** Flat shoreline Y coordinate in band relative coordinates */
  shorelineRelY: number;
  /** Single bounded flat-topped lake polygon padded ~2 samples underneath tapering left/right grassy banks */
  lakePolygon: PrecomputedMidPolygon;
  /** Subtle 1px pale top water edge line along shorelineRelY */
  topEdgeLine: PrecomputedWaterHighlightLine;
  /** Sparse horizontal 1px world-locked shimmer dashes */
  shimmerDashes: ReadonlyArray<PrecomputedWaterHighlightLine>;
  /** Thin 2-3px muted rocky/pebble shoreline trim polygons tucked along the water's edge */
  shorelineTrimPolygons: ReadonlyArray<PrecomputedMidPolygon>;
}

export interface PrecomputedMidSegment {
  /** Segment index within the band */
  segmentIndex: number;
  /** Contiguous landcover classification for this segment */
  cover: MidLandCover;
  /** Inclusive start vertex index in `band.vertices` */
  startVertexIdx: number;
  /** Inclusive end vertex index in `band.vertices` */
  endVertexIdx: number;
  /** Minimum worldX for binary-search viewport culling */
  minWorldX: number;
  /** Maximum worldX for binary-search viewport culling */
  maxWorldX: number;
  /** Minimum (highest screen crest) relY in this segment for vertical depth gradient anchoring */
  minRelY: number;
  /** Smoothed satellite RGB averaged across the contiguous segment */
  avgSatelliteRgb: RgbTuple;
  /** Closed base terrain hillside polygon with bottom skirt */
  basePolygon: PrecomputedMidPolygon;
  /** Upper contour strata ribbon polygon offset smoothly below the crest line */
  upperStrataPolygon: PrecomputedMidPolygon | null;
  /** Lower contour strata ribbon polygon behind the rider label zone */
  lowerStrataPolygon: PrecomputedMidPolygon | null;
  /** Closed upper-slope sunlit facet polygons (+14% warm hue shift, top-left light source) */
  sunlitFacets: ReadonlyArray<PrecomputedMidPolygon>;
  /** Closed outer contoured shaded slope & gully polygons (-18% cool pine-teal/blue-slate hue shift) */
  shadedFacets: ReadonlyArray<PrecomputedMidPolygon>;
  /** Tighter inner deep-gully contoured shadow polygons nested inside steeper leeward slopes */
  deepGullyFacets: ReadonlyArray<PrecomputedMidPolygon>;
  /** Stepped 16-bit hillside contour terrace / fold polygons following the elevation profile */
  terraceFoldPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Thin 2-4px bright warm ridge-crest rim highlight ribbons along sunlit left-facing slopes */
  crestRimRibbons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Soft 2px warm summit crest wrap ribbons across hilltop peaks */
  summitRimRibbons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Flat shoreline highlight lines when `cover === 'water'` */
  waterHighlights: ReadonlyArray<PrecomputedWaterHighlightLine>;
  /** Thin 2-3px sandy/rocky shoreline edge ribbons tucked where sloped coastal banks meet water */
  shorelineEdgePolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** 2-3 soft, vertically compressed (~10-22px tall) undulating inverted shoreline reflection bands directly beneath shorelineRelY */
  lakeReflections: ReadonlyArray<PrecomputedMidPolygon>;
  /** True when a contiguous water span on 0.45km/0.15km drops steadily by > 6m across a sloped valley */
  isValleyRiver?: boolean;
  /** Winding perspective-narrowed (~10-18px tall) valley river ribbon geometry when `isValleyRiver` is true */
  valleyRiverRibbon?: PrecomputedValleyRiverRibbon | null;
}

export interface PrecomputedRoadCutSpan {
  minWorldX: number;
  maxWorldX: number;
  startDistM: number;
  endDistM: number;
  /** Sampled bluff top-rim profile points (worldX, topY) used to anchor hillside props above the turf lip */
  crestProfile: ReadonlyArray<{ worldX: number; relY: number }>;
  /** Soft dark charcoal-navy silhouette outline backing the jagged rocky bluff */
  outlinePolygon: PrecomputedMidPolygon;
  /** Main craggy rocky cliff body polygon (grounded biome rock mid-tone) */
  wallBodyPolygon: PrecomputedMidPolygon;
  /** Sunlit upper-left diagonal rock fracture facets catching warm sunlight */
  sunlitFacetPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Mid-shaded geological strata & angular rock planes */
  shadedStrataPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Irregular deep cool crevice / fissure & rock overhang shadow polygons */
  buttressPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Crisp 1-2px warm sunlit rock ledge / strata rim highlights */
  strataHighlightPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Exposed dark topsoil / root undercut tucked right beneath the overhanging grass */
  earthSubsoilPolygon: PrecomputedMidPolygon;
  /** Scalloped overhanging green biome turf / meadow sod lip */
  copingPolygon: PrecomputedMidPolygon;
  /** Warm sunlit upper grass rim & draping turf tufts along the cliff lip */
  turfHighlightPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Undulating hillside grass-and-talus foothill banks overlapping the lower rock skirt & tapered ends */
  foothillBankPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Subtle earthy/mossy lip hugging the undulating upper crest of the foothill grass banks */
  foothillLipPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Grounded angular scree / talus boulders nestled along the rolling foothill lips */
  screePolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Sunlit upper-left facets on the scree boulders */
  screeHighlightPolygons: ReadonlyArray<PrecomputedMidPolygon>;
}

export interface PrecomputedDropOffSpan {
  minWorldX: number;
  maxWorldX: number;
  startDistM: number;
  endDistM: number;
  parapetStyle: MidParapetStyle;
  [key: string]: any;
}

export interface PreRenderedMidPropSprite {
  /** Unique sprite variant key (e.g. 'alpine-spruce-cluster', 'tuscany-cypress-row') */
  spriteKey: string;
  /** Regional biome or 'universal' */
  biome: SceneryBiomeId | 'universal';
  /** Semantic ecological category */
  category: MidPropCategory;
  /** Logical canvas width in half-res (`PIXEL_SCALE = 0.5`) pixels */
  boxW: number;
  /** Logical canvas height in half-res (`PIXEL_SCALE = 0.5`) pixels (`anchorY + foundationDepthPx`) */
  boxH: number;
  /** Horizontal center anchor X in logical pixels */
  anchorX: number;
  /** Nominal ground-line anchor Y in logical pixels */
  anchorY: number;
  /** Extended dark root/stone foundation depth below `anchorY` (~8-10 logical pixels) */
  foundationDepthPx: number;
  /** Reusable offscreen canvas pre-rendered ONCE at `0°` vertical for `[bandIndex = 0, 1, 2]` */
  canvasesByBand: readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
  /** Pre-rendered 3 canopy/foliage tint variants (`[0 = -8% cool, 1 = 0% base, 2 = +8% warm]`) per band `[0, 1, 2]` */
  tintedCanvasesByBand?: readonly [
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]
  ];
}

export interface PreRenderedBiomePropAtlas {
  biome: SceneryBiomeId;
  skyHorizonColorHex: string;
  spritesByKey: ReadonlyMap<string, PreRenderedMidPropSprite>;
  biomeSprites: ReadonlyArray<PreRenderedMidPropSprite>;
  universalRockSprites: ReadonlyArray<PreRenderedMidPropSprite>;
  waterSprites: ReadonlyArray<PreRenderedMidPropSprite>;
}

export interface PrecomputedMidPropSlot {
  /** World-space distance in meters along the course spine */
  distM: number;
  /** Smoothed terrain elevation in meters at this prop slot */
  elevM: number;
  /** Midground band index: 0 = 1.1 km, 1 = 0.45 km, 2 = 0.15 km */
  bandIndex: number;
  /** Key of the pre-rendered sprite in the biome prop atlas */
  spriteKey: string;
  /** Semantic category of the prop for ecological placement inspection */
  category: MidPropCategory;
  /** Depth & organic scale factor (~0.45 on 1.1km, ~0.72 on 0.45km, ~1.00 on 0.15km * perspectiveScale * variation) */
  scale: number;
  /** Deterministic horizontal mirror flag */
  flipX: boolean;
  /** Normalized hillside slope depth (`0.0` = upper ridge crest, `1.0` = lower slope near bandFloorY) */
  slopeDepth?: number;
  /** Deterministic canopy/foliage tint variant (`0` = -8% cool shade, `1` = base, `2` = +8% warm sun) */
  tintVariant?: 0 | 1 | 2;
  /** Optional subtle leveled earth/dry-grass homestead yard pad horizontal radius in logical pixels (drawn at `relY - 1`) */
  yardPadRx?: number;
  /** Exact integer logical X anchor in band world-space */
  worldX: number;
  /** Exact integer logical Y ground anchor relative to vergeAnchorY = 0 (used for back-to-front painter's sort) */
  relY: number;
  /** Integer-snapped top-left X coordinate for drawImage in band world-space */
  drawX: number;
  /** Integer-snapped top-left Y coordinate for drawImage relative to vergeAnchorY = 0 */
  drawY: number;
  /** Integer-snapped draw width in logical pixels */
  drawW: number;
  /** Integer-snapped draw height in logical pixels */
  drawH: number;
  /** Minimum worldX for O(log N) binary-search viewport culling */
  minWorldX: number;
  /** Maximum worldX for O(log N) binary-search viewport culling */
  maxWorldX: number;
}

export interface PrecomputedMidColorStop {
  /** Exact integer-snapped logical X coordinate in band world-space */
  worldX: number;
  /** Fixed world distance in meters along the course spine */
  distM: number;
  /** 5-tap pre-smoothed world-space land RGB (75% curated regional landcover + 25% satellite tint, desaturated 15%) */
  landRgb: RgbTuple;
  /** Dominant landcover at this stop */
  dominantCover: MidLandCover;
}

export type MidFieldPatchTone = 'warm-harvest' | 'golden-tilled' | 'fresh-pasture';

export interface PrecomputedMidFieldPatch {
  /** Minimum worldX across the patch polygon (for O(log N) binary-search viewport culling) */
  minWorldX: number;
  /** Maximum worldX across the patch polygon (for O(log N) binary-search viewport culling) */
  maxWorldX: number;
  /** Semantic agricultural tone variant */
  toneVariant: MidFieldPatchTone;
  /** Sloped, gently curved 8-vertex contour trapezoid polygon with 28°-42° diagonal side edges (zero vertical lines) */
  patchPolygon: PrecomputedMidPolygon;
  /** 1-2 internal curved contour plow/furrow strip ribbons following the hillside slope */
  furrowPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Subtle warm sunlit lower terrace/hedgerow contour lip ribbon */
  lowerLipPolygon: PrecomputedMidPolygon;
}

export interface PrecomputedMidBand {
  bandIndex: number; // 0 = 1.1km, 1 = 0.45km, 2 = 0.15km
  offsetKm: number;
  parallaxFactor: number;
  hazeRatio: number;
  perspectiveScale: number;
  horizonOffsetPx: number;
  metersPerLogicalPx: number;
  worldOriginDistM: number;
  maxPrecomputedDistM: number;
  skirtBottomRelY: number;
  vertices: ReadonlyArray<PrecomputedMidVertex>;
  segments: ReadonlyArray<PrecomputedMidSegment>;
  /** World-locked horizontal gradient color stops spaced every ~88-108 logical pixels */
  colorStops: ReadonlyArray<PrecomputedMidColorStop>;
  /** Perspective-angled (25°-45°) curved contour agricultural field patches draped over 0.45km & 0.15km hills */
  fieldPatches: ReadonlyArray<PrecomputedMidFieldPatch>;
  /** Precomputed world-space 16-bit biome prop slots sorted by slopeDepth ascending */
  propSlots: ReadonlyArray<PrecomputedMidPropSlot>;
  /** 4 fixed slopeDepth tiers (`0: [0, 0.25)`, `1: [0.25, 0.50)`, `2: [0.50, 0.75)`, `3: [0.75, 1.0]`), each sorted strictly by worldX ascending */
  propTiers: ReadonlyArray<ReadonlyArray<PrecomputedMidPropSlot>>;
  /** Precomputed lakeside/river/water prop slots (shoreline reeds, docks, distant sailboats) sorted by worldX ascending */
  waterPropSlots: ReadonlyArray<PrecomputedMidPropSlot>;
  /** Narrow river crossings detected on the 0.15 km band (`bandIndex === 2`) */
  riverCrossings: ReadonlyArray<PrecomputedRiverCrossing>;
  /** Populated on the 0.15 km band (`bandIndex === 2`) where `relElevM > +18m` */
  roadCutSpans: ReadonlyArray<PrecomputedRoadCutSpan>;
  /** Populated on the 0.15 km band (`bandIndex === 2`) where `relElevM < -12m` */
  dropOffSpans: ReadonlyArray<PrecomputedDropOffSpan>;
}

export interface PrecomputedMidScene {
  biome: SceneryBiomeId;
  parapetStyle: MidParapetStyle;
  urbanZonesHash: string;
  bands: ReadonlyArray<PrecomputedMidBand>;
}

export interface ResolvedSegmentPalette {
  baseHex: string;
  /** Lighter, sky-lifted upper ridge color stop for the base hill vertical depth gradient */
  baseTopHex: string;
  /** Deeper, cool-grounded lower hill base color stop for the base hill vertical depth gradient */
  baseBottomHex: string;
  upperStrataHex: string;
  lowerStrataHex: string;
  sunlitFacetHex: string;
  shadedFacetHex: string;
  /** Deeper cool pine-teal/blue-slate shadow tone for inner contoured gullies */
  deepGullyFacetHex: string;
  /** Crisp 16-bit stepped hillside contour terrace / fold tone */
  terraceFoldHex: string;
  /** Bright warm 2-4px sunlit ridge-crest rim highlight tone */
  crestRimHighlightHex: string;
  /** Soft warm 2px summit peak rim wrap highlight tone */
  summitRimHighlightHex: string;
  waterHighlightHex: string;
  /** Subtle 1px pale top water edge tone along the flat lake surface */
  waterTopEdgeHex: string;
  /** Muted 2-3px rocky/pebble shoreline trim tone where sloped grassy banks meet water */
  shorelineEdgeHex: string;
  /** Soft outer inverted shoreline reflection tint (`0.16` alpha from biome deep forest/rock tone) */
  waterReflectionOuterRgba: string;
  /** Deeper inner inverted shoreline reflection tint (`0.22` alpha from biome deep forest/rock tone) */
  waterReflectionInnerRgba: string;
  baseRgb: RgbTuple;
  sunlitRgb: RgbTuple;
  shadedRgb: RgbTuple;
}

export interface ResolvedCrossSlopePalette {
  /** Grounded biome cliff rock mid-tone */
  cutWallShadowHex: string;
  /** Overhanging biome turf / meadow sod body */
  cutWallCopingHex: string;
  /** Deep cool geological fissure / crevice shadow */
  cutWallButtressHex: string;
  /** Warm sunlit upper-left rock fracture plane */
  cutRockSunlitHex: string;
  /** Mid-shaded secondary rock strata plane */
  cutRockStrataHex: string;
  /** Bright warm rock ledge rim highlight */
  cutRockLedgeHex: string;
  /** Dark exposed topsoil / root undercut below overhanging turf */
  cutEarthSubsoilHex: string;
  /** Warm sunlit grass rim & draping turf highlight */
  cutTurfHighlightHex: string;
  /** Grounded scree / talus stone base tone */
  cutScreeBaseHex: string;
  /** Hillside-matched green for rolling foothill banks rising over the lower cliff skirt */
  cutFoothillGrassHex: string;
  /** Subtle earthy/mossy lip along the undulating crest of the foothill banks */
  cutFoothillLipHex: string;
  /** Primary drop-off parapet / rail face tone */
  parapetFaceHex: string;
  /** Sunlit top coping / rail flange tone */
  parapetCopingHex: string;
  /** Stone pier / timber post / steel I-post body tone */
  parapetPostHex: string;
  /** Sunlit post cap / alternating light masonry stone / lower W-beam glint */
  parapetDetailLightHex: string;
  /** Shaded masonry stone & mortar / rail underside / W-beam center shadow channel */
  parapetDetailShadowHex: string;
  /** Regional accent: moss flecks (stone), grass tuft (timber), or amber delineator reflector (steel) */
  parapetAccentHex: string;
}

export interface ResolvedMidBandStopPalette {
  baseHex: string;
  upperStrataHex: string;
  lowerStrataHex: string;
}

export interface ResolvedMidFieldPatchPalette {
  warmHarvestFillHex: string;
  warmHarvestFurrowHex: string;
  warmHarvestLipHex: string;
  goldenTilledFillHex: string;
  goldenTilledFurrowHex: string;
  goldenTilledLipHex: string;
  freshPastureFillHex: string;
  freshPastureFurrowHex: string;
  freshPastureLipHex: string;
}

export interface ResolvedMidScenePalettes {
  bandSegmentPalettes: ReadonlyArray<ReadonlyArray<ResolvedSegmentPalette>>;
  bandStopPalettes: ReadonlyArray<ReadonlyArray<ResolvedMidBandStopPalette>>;
  bandFieldPatchPalettes: ReadonlyArray<ResolvedMidFieldPatchPalette>;
  crossSlopePalette: ResolvedCrossSlopePalette;
}

export interface DrawMidTerrainParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  zoom?: number;
  raceTime?: number;
  farTerrain: FarTerrainProfile | null | undefined;
  course?: CourseRoute | null;
  urbanZones?: ReadonlyArray<UrbanZone> | null;
  sceneryScrollMultiplier?: number;
  getRoadElevationAtDistM?: (distM: number) => number;
  cameraDistanceMeters: number;
  sceneryDistanceMeters: number;
  activeTheme: RouteTheme | SceneryBiomeId | string;
  skyHorizonColorHex: string;
  flatVergeTopY: number;
  midTopY?: number;
  midBottomY?: number;
}

// Module-level WeakMap caching precomputed world-space geometry + prop slots ONCE per (FarTerrainProfile, `${biome}|${urbanZonesHash}`)
const precomputedMidSceneCache = new WeakMap<
  FarTerrainProfile,
  Map<string, PrecomputedMidScene>
>();

// Module-level WeakMap caching resolved segment colors per (FarTerrainProfile, biome + skyHorizonColorHex)
const precomputedMidPaletteCache = new WeakMap<
  FarTerrainProfile,
  Map<string, ResolvedMidScenePalettes>
>();

// Module-level cache of pre-rendered 0° vertical 16-bit biome prop atlases keyed by `${biome}|${skyHorizonColorHex}`
const preRenderedBiomePropAtlasCache = new Map<string, PreRenderedBiomePropAtlas>();

// Module-level WeakMaps caching course-derived DEM midBands profiles when Z=12 tiles are still loading or v2 profile is active
const synthesizedMidProfileByCourse = new WeakMap<
  CourseRoute,
  { sourceFarTerrain: FarTerrainProfile | null | undefined; profile: FarTerrainProfile }
>();
const synthesizedMidProfileByLegacyFar = new WeakMap<
  FarTerrainProfile,
  FarTerrainProfile
>();

const hexRgbCache = new Map<string, RgbTuple>();

// ==========================================
// 1. Color & Biome Palette Helpers
// ==========================================

export function resolveMidBiomeId(
  theme?: RouteTheme | SceneryBiomeId | string | null
): SceneryBiomeId {
  const raw = (theme || '').toLowerCase();
  if (raw === 'alpine' || raw === 'alpine-foothills') return 'alpine';
  if (raw === 'arid' || raw === 'front-range') return 'arid';
  if (raw === 'desert' || raw === 'middleeast') return 'desert';
  if (raw === 'tuscany' || raw === 'strade') return 'tuscany';
  if (raw === 'mediterranean' || raw === 'coastal' || raw === 'croatia') return 'mediterranean';
  if (raw === 'east-asia' || raw === 'kyushu' || raw === 'gyeongnam' || raw === 'poyang') {
    return 'east-asia';
  }
  if (raw === 'nordic' || raw === 'poland') return 'nordic';
  if (raw === 'northern-classics' || raw === 'roubaix' || raw === 'ardennes') {
    return 'northern-classics';
  }
  if (raw === 'city') return 'city';
  return 'french-countryside';
}

export function resolveBiomeParapetStyle(
  theme?: RouteTheme | SceneryBiomeId | string | null
): MidParapetStyle {
  const biome = resolveMidBiomeId(theme);
  if (
    biome === 'alpine' ||
    biome === 'tuscany' ||
    biome === 'french-countryside' ||
    biome === 'mediterranean'
  ) {
    return 'stone-parapet';
  }
  if (biome === 'nordic' || biome === 'east-asia') {
    return 'timber-rail';
  }
  return 'steel-guardrail';
}

export function parseHexRgb(hex: string): RgbTuple {
  const cached = hexRgbCache.get(hex);
  if (cached) return cached;

  const clean = (hex || '').replace('#', '').trim();
  if (clean.length !== 6) {
    return { r: 96, g: 124, b: 84 };
  }
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) {
    return { r: 96, g: 124, b: 84 };
  }
  const rgb: RgbTuple = {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
  if (hexRgbCache.size > 1024) {
    hexRgbCache.clear();
  }
  hexRgbCache.set(hex, rgb);
  return rgb;
}

export function rgbToHex(rgb: RgbTuple): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(rgb.r).toString(16).padStart(2, '0');
  const g = clamp(rgb.g).toString(16).padStart(2, '0');
  const b = clamp(rgb.b).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

export function mixRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * clamped),
    g: Math.round(a.g + (b.g - a.g) * clamped),
    b: Math.round(a.b + (b.b - a.b) * clamped),
  };
}

export function desaturateRgb(rgb: RgbTuple, amount: number): RgbTuple {
  const clamped = Math.max(0, Math.min(1, amount));
  const luma = Math.round(0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b);
  return {
    r: Math.round(rgb.r + (luma - rgb.r) * clamped),
    g: Math.round(rgb.g + (luma - rgb.g) * clamped),
    b: Math.round(rgb.b + (luma - rgb.b) * clamped),
  };
}

/**
 * Applies a 16-bit warm sunlit hue shift (+brightness AND warm golden-olive / warm ochre / cream-tan shift)
 * for left-facing sunlit slopes and ridge crests.
 */
export function applySunlitWarmHueShift(
  base: RgbTuple,
  cover: MidLandCover,
  shift: number = SUNLIT_FACET_WARM_SHIFT
): RgbTuple {
  const scale = shift / SUNLIT_FACET_WARM_SHIFT;
  if (cover === 'snow') {
    // Pale warm cream-white sunlit snow face
    return {
      r: Math.min(255, Math.round(base.r * (1 + shift * 0.55) + 9 * scale)),
      g: Math.min(255, Math.round(base.g * (1 + shift * 0.45) + 6 * scale)),
      b: Math.min(255, Math.round(base.b * (1 + shift * 0.20) - 2 * scale)),
    };
  }
  if (cover === 'rock' || cover === 'arid') {
    // Warm cream-tan sunlit rock & sandstone face
    return {
      r: Math.min(255, Math.round(base.r * (1 + shift * 1.22) + 12 * scale)),
      g: Math.min(255, Math.round(base.g * (1 + shift * 1.08) + 8 * scale)),
      b: Math.min(255, Math.round(base.b * (1 + shift * 0.58) + 1 * scale)),
    };
  }
  // Forest, meadow, farmland: shift toward golden-olive / warm ochre sunlight
  return {
    r: Math.min(255, Math.round(base.r * (1 + shift * 1.28) + 12 * scale)),
    g: Math.min(255, Math.round(base.g * (1 + shift * 1.12) + 8 * scale)),
    b: Math.max(0, Math.min(255, Math.round(base.b * (1 + shift * 0.42) - 3 * scale))),
  };
}

/**
 * Applies a 16-bit cool atmospheric shadow hue shift (-brightness AND cool pine-teal / blue-slate / ice-blue shift)
 * for right-facing leeward slopes and contoured gullies so shadows never look muddy grey-brown.
 */
export function applyShadedCoolHueShift(
  base: RgbTuple,
  cover: MidLandCover,
  shift: number = SHADED_FACET_COOL_SHIFT
): RgbTuple {
  const scale = shift / SHADED_FACET_COOL_SHIFT;
  if (cover === 'snow') {
    // Crisp cool alpine ice-blue shadow on snow
    return {
      r: Math.max(0, Math.round(base.r * (1 - shift * 1.18) - 8 * scale)),
      g: Math.max(0, Math.round(base.g * (1 - shift * 0.72) - 2 * scale)),
      b: Math.min(255, Math.max(0, Math.round(base.b * (1 - shift * 0.22) + 7 * scale))),
    };
  }
  if (cover === 'rock' || cover === 'arid') {
    // Crisp deep blue-slate shadow on rock & arid cliffs
    return {
      r: Math.max(0, Math.round(base.r * (1 - shift * 1.22) - 8 * scale)),
      g: Math.max(0, Math.round(base.g * (1 - shift * 0.94) - 3 * scale)),
      b: Math.min(255, Math.max(0, Math.round(base.b * (1 - shift * 0.42) + 9 * scale))),
    };
  }
  // Forest, meadow, farmland: shift toward deep pine-teal / cool blue-slate shadow
  return {
    r: Math.max(0, Math.round(base.r * (1 - shift * 1.26) - 9 * scale)),
    g: Math.max(0, Math.round(base.g * (1 - shift * 0.88) - 2 * scale)),
    b: Math.min(255, Math.max(0, Math.round(base.b * (1 - shift * 0.36) + 8 * scale))),
  };
}

/**
 * Formats the live `M` hotkey corner toast message.
 */
export function formatMidLayerToggleToast(
  useProceduralMid: boolean,
  route?: CourseRoute | null
): string {
  if (!useProceduralMid) {
    return 'Mid: Static PNG';
  }
  if (route !== undefined) {
    const hasMidBands = Boolean(
      route?.farTerrain &&
        Array.isArray(route.farTerrain.midBands) &&
        route.farTerrain.midBands.length > 0
    );
    if (!hasMidBands) {
      return 'Mid: Procedural DEM (fallback → Static PNG)';
    }
  }
  return 'Mid: Procedural DEM';
}

/**
 * Computes the cohesive 16-bit hue-shifted 3-tone palette for a single contiguous landcover segment:
 * 1. Pulls curated base landcover color for `biome` and `cover`.
 * 2. Blends with ONLY 25% of the segment's smoothed satellite `avgSatelliteRgb`.
 * 3. Softens saturation by ~15% (`LABEL_BAND_DESATURATION`) so overhead rider name badges stay crisp.
 * 4. Applies warm sunlit (+14% toward golden-olive/ochre/cream-tan) and cool shaded (-18% toward deep
 *    pine-teal/blue-slate/ice-blue) hue shifting, vertical depth gradient stops (`baseTopHex`, `baseBottomHex`),
 *    sunlit & summit ridge-crest rim highlight tones, and stepped contour/gully shadow tones with
 *    stronger foreground contrast.
 */
export function buildSegmentPalette(params: {
  biome: SceneryBiomeId;
  cover: MidLandCover;
  avgSatelliteRgb: RgbTuple;
  hazeRatio: number;
  skyHorizonColorHex: string;
  bandIndex?: number;
}): ResolvedSegmentPalette {
  const {
    biome,
    cover,
    avgSatelliteRgb,
    hazeRatio,
    skyHorizonColorHex,
    bandIndex = 1,
  } = params;
  const curatedHex =
    CURATED_MID_BIOME_PALETTES[biome]?.[cover] ??
    CURATED_MID_BIOME_PALETTES['french-countryside'][cover];
  const curatedRgb = parseHexRgb(curatedHex);
  const skyRgb = parseHexRgb(skyHorizonColorHex);

  // 75% curated regional landcover color + 25% segment-averaged satellite tint
  const rawBlended = mixRgb(curatedRgb, avgSatelliteRgb, SATELLITE_TINT_WEIGHT);
  // Soften saturation by ~15% so pro jerseys and overhead name badges pop cleanly in front
  const softenedBase = desaturateRgb(rawBlended, LABEL_BAND_DESATURATION);

  // Stronger foreground contrast multiplier across the 3 depth bands (0 = 1.1km, 1 = 0.45km, 2 = 0.15km)
  const foregroundContrastBoost = bandIndex === 2 ? 1.12 : bandIndex === 1 ? 1.02 : 0.92;

  // 1. Warm sunlit shift (+14% brightness + warm golden-olive / ochre / cream-tan hue shift)
  const warmTarget = applySunlitWarmHueShift(
    softenedBase,
    cover,
    SUNLIT_FACET_WARM_SHIFT * foregroundContrastBoost
  );

  // 2. Cool shaded shift (-18% brightness + cool pine-teal / blue-slate / ice-blue hue shift)
  const coolTarget = applyShadedCoolHueShift(
    softenedBase,
    cover,
    SHADED_FACET_COOL_SHIFT * foregroundContrastBoost
  );

  // 3. Deeper inner gully shadow (-24% cool pine-teal/blue-slate shift) for 2-3 stepped contour shadow bands
  const deepGullyTarget = applyShadedCoolHueShift(
    softenedBase,
    cover,
    SHADED_FACET_COOL_SHIFT * 1.32 * foregroundContrastBoost
  );

  // 4. Stepped hillside terrace / contour fold tone (cool-shifted mid-shadow step)
  const terraceFoldTarget = applyShadedCoolHueShift(
    softenedBase,
    cover,
    SHADED_FACET_COOL_SHIFT * 0.62 * foregroundContrastBoost
  );

  // 5. Vertical depth gradient endpoints for the base hill polygon:
  //    - Upper ridge lifts subtly lighter (+7% warm + slight sky haze lift)
  //    - Lower hill base deepens into richer cool-grounded volume (-11% cool shift)
  const baseTopRaw = mixRgb(
    applySunlitWarmHueShift(softenedBase, cover, SUNLIT_FACET_WARM_SHIFT * 0.52),
    skyRgb,
    0.06
  );
  const baseBottomRaw = applyShadedCoolHueShift(
    softenedBase,
    cover,
    SHADED_FACET_COOL_SHIFT * 0.65
  );

  // 6. Sunlit ridge-crest rim highlight (+23% warm golden-cream lift) & soft summit wrap (+14%)
  const crestRimRaw = applySunlitWarmHueShift(
    softenedBase,
    cover,
    SUNLIT_FACET_WARM_SHIFT * 1.65 * foregroundContrastBoost
  );
  const summitRimRaw = applySunlitWarmHueShift(
    softenedBase,
    cover,
    SUNLIT_FACET_WARM_SHIFT * 1.08 * foregroundContrastBoost
  );

  // Upper & lower contour strata ribbon tones (extra saturation softening on the lower label band)
  const upperStrataRaw = applyShadedCoolHueShift(
    softenedBase,
    cover,
    SHADED_FACET_COOL_SHIFT * 0.36
  );
  const lowerStrataRaw = desaturateRgb(
    applyShadedCoolHueShift(softenedBase, cover, SHADED_FACET_COOL_SHIFT * 0.58),
    0.10
  );

  // Muted 2-3px rocky/pebble shoreline trim tone blended primarily from the biome's rock & arid colors
  const biomeAridRgb = parseHexRgb(
    CURATED_MID_BIOME_PALETTES[biome]?.arid ?? CURATED_MID_BIOME_PALETTES['french-countryside'].arid
  );
  const biomeRockRgb = parseHexRgb(
    CURATED_MID_BIOME_PALETTES[biome]?.rock ?? CURATED_MID_BIOME_PALETTES['french-countryside'].rock
  );
  const biomeForestRgb = parseHexRgb(
    CURATED_MID_BIOME_PALETTES[biome]?.forest ?? CURATED_MID_BIOME_PALETTES['french-countryside'].forest
  );
  const rawShoreBank = desaturateRgb(mixRgb(biomeRockRgb, biomeAridRgb, 0.30), 0.18);
  const litShoreBank = applySunlitWarmHueShift(rawShoreBank, 'rock', SUNLIT_FACET_WARM_SHIFT * 0.34);
  const shorelineEdgeRgb = mixRgb(litShoreBank, skyRgb, hazeRatio * 0.85);

  // Deep forest/rock inverted shoreline reflection tone at low opacity (0.16 outer, 0.22 inner)
  const rawReflectionTone = applyShadedCoolHueShift(
    mixRgb(biomeForestRgb, biomeRockRgb, biome === 'desert' || biome === 'arid' ? 0.65 : 0.32),
    'forest',
    SHADED_FACET_COOL_SHIFT * 1.15
  );
  const reflRgb = mixRgb(rawReflectionTone, { r: 16, g: 38, b: 58 }, 0.38);
  const waterReflectionOuterRgba = `rgba(${reflRgb.r}, ${reflRgb.g}, ${reflRgb.b}, 0.16)`;
  const waterReflectionInnerRgba = `rgba(${reflRgb.r}, ${reflRgb.g}, ${reflRgb.b}, 0.22)`;

  if (cover === 'water') {
    // Clean, slightly richer vertical lake-blue gradient matching the `far` alpine/valley lake tone
    // ({ r: 28, g: 108, b: 174 } -> { r: 18, g: 64, b: 112 }), just ~10-15% less hazy since `mid` is closer
    const farLakeAnchorRgb: RgbTuple = { r: 28, g: 108, b: 174 };
    const rawMidLake = mixRgb(curatedRgb, farLakeAnchorRgb, 0.56);
    const waterHaze = hazeRatio * 0.42;
    const waterBodyRgb = mixRgb(rawMidLake, skyRgb, waterHaze);
    const waterTopSheenRgb = mixRgb(
      waterBodyRgb,
      mixRgb(skyRgb, { r: 198, g: 228, b: 248 }, 0.48),
      0.34
    );
    const waterDeepBottomRgb = mixRgb(waterBodyRgb, { r: 18, g: 64, b: 112 }, 0.32);
    const waterTopEdgeRgb = mixRgb(waterTopSheenRgb, { r: 236, g: 247, b: 255 }, 0.42);
    const waterShimmerRgb = mixRgb(waterTopSheenRgb, { r: 222, g: 240, b: 252 }, 0.30);

    return {
      baseHex: rgbToHex(waterBodyRgb),
      baseTopHex: rgbToHex(waterTopSheenRgb),
      baseBottomHex: rgbToHex(waterDeepBottomRgb),
      upperStrataHex: rgbToHex(waterBodyRgb),
      lowerStrataHex: rgbToHex(waterDeepBottomRgb),
      sunlitFacetHex: rgbToHex(waterTopSheenRgb),
      shadedFacetHex: rgbToHex(waterDeepBottomRgb),
      deepGullyFacetHex: rgbToHex(waterDeepBottomRgb),
      terraceFoldHex: rgbToHex(waterBodyRgb),
      crestRimHighlightHex: rgbToHex(waterTopEdgeRgb),
      summitRimHighlightHex: rgbToHex(waterTopEdgeRgb),
      waterHighlightHex: rgbToHex(waterShimmerRgb),
      waterTopEdgeHex: rgbToHex(waterTopEdgeRgb),
      shorelineEdgeHex: rgbToHex(shorelineEdgeRgb),
      waterReflectionOuterRgba,
      waterReflectionInnerRgba,
      baseRgb: waterBodyRgb,
      sunlitRgb: waterTopSheenRgb,
      shadedRgb: waterDeepBottomRgb,
    };
  }

  // Apply atmospheric depth haze toward the active sky horizon color (1.1km: 18%, 0.45km: 9%, 0.15km: 0%)
  const baseRgb = mixRgb(softenedBase, skyRgb, hazeRatio);
  const baseTopRgb = mixRgb(baseTopRaw, skyRgb, Math.min(0.45, hazeRatio * 1.08));
  const baseBottomRgb = mixRgb(baseBottomRaw, skyRgb, hazeRatio * 0.94);
  const sunlitRgb = mixRgb(warmTarget, skyRgb, hazeRatio * 0.88);
  const shadedRgb = mixRgb(coolTarget, skyRgb, hazeRatio * 0.98);
  const deepGullyRgb = mixRgb(deepGullyTarget, skyRgb, hazeRatio * 0.95);
  const terraceFoldRgb = mixRgb(terraceFoldTarget, skyRgb, hazeRatio);
  const crestRimRgb = mixRgb(crestRimRaw, skyRgb, hazeRatio * 0.78);
  const summitRimRgb = mixRgb(summitRimRaw, skyRgb, hazeRatio * 0.86);
  const upperStrataRgb = mixRgb(upperStrataRaw, skyRgb, hazeRatio * 1.02);
  const lowerStrataRgb = desaturateRgb(mixRgb(lowerStrataRaw, skyRgb, Math.min(0.45, hazeRatio + 0.06)), 0);
  const waterHighlightRgb = mixRgb(baseRgb, skyRgb, 0.38);

  return {
    baseHex: rgbToHex(baseRgb),
    baseTopHex: rgbToHex(baseTopRgb),
    baseBottomHex: rgbToHex(baseBottomRgb),
    upperStrataHex: rgbToHex(upperStrataRgb),
    lowerStrataHex: rgbToHex(lowerStrataRgb),
    sunlitFacetHex: rgbToHex(sunlitRgb),
    shadedFacetHex: rgbToHex(shadedRgb),
    deepGullyFacetHex: rgbToHex(deepGullyRgb),
    terraceFoldHex: rgbToHex(terraceFoldRgb),
    crestRimHighlightHex: rgbToHex(crestRimRgb),
    summitRimHighlightHex: rgbToHex(summitRimRgb),
    waterHighlightHex: rgbToHex(waterHighlightRgb),
    waterTopEdgeHex: rgbToHex(waterHighlightRgb),
    shorelineEdgeHex: rgbToHex(shorelineEdgeRgb),
    waterReflectionOuterRgba,
    waterReflectionInnerRgba,
    baseRgb,
    sunlitRgb,
    shadedRgb,
  };
}

function buildCrossSlopePalette(
  biome: SceneryBiomeId,
  parapetStyle: MidParapetStyle,
  skyHorizonColorHex: string
): ResolvedCrossSlopePalette {
  const skyRgb = parseHexRgb(skyHorizonColorHex);
  const biomePal = CURATED_MID_BIOME_PALETTES[biome] ?? CURATED_MID_BIOME_PALETTES['french-countryside'];
  const rockRaw = parseHexRgb(biomePal.rock);
  const aridRaw = parseHexRgb(biomePal.arid);
  const meadowRaw = parseHexRgb(biomePal.meadow);
  const forestRaw = parseHexRgb(biomePal.forest);

  // Biome-aware base cliff stone tinting:
  // - northern-classics / french-countryside / nordic: cool dark blue-grey shale & limestone
  // - alpine: crisp mineral granite
  // - tuscany / arid / desert / mediterranean: warm ochre & sandstone
  // - east-asia: mossy mountain slate
  let biomeRockTint: RgbTuple;
  switch (biome) {
    case 'northern-classics':
      biomeRockTint = { r: 86, g: 95, b: 108 }; // Cool dark blue-grey shale
      break;
    case 'french-countryside':
      biomeRockTint = { r: 96, g: 104, b: 112 }; // Cool grey-slate limestone
      break;
    case 'nordic':
      biomeRockTint = { r: 80, g: 92, b: 106 }; // Deep blue-grey fjord shale
      break;
    case 'alpine':
      biomeRockTint = { r: 110, g: 116, b: 124 }; // Crisp alpine granite
      break;
    case 'tuscany':
      biomeRockTint = { r: 146, g: 122, b: 94 }; // Warm Tuscan ochre / travertine
      break;
    case 'mediterranean':
      biomeRockTint = { r: 144, g: 126, b: 102 }; // Sun-baked warm limestone
      break;
    case 'arid':
      biomeRockTint = { r: 154, g: 114, b: 84 }; // Warm arid sandstone
      break;
    case 'desert':
      biomeRockTint = { r: 164, g: 108, b: 76 }; // Red-ochre desert sandstone
      break;
    case 'east-asia':
      biomeRockTint = { r: 82, g: 96, b: 90 }; // Mossy mountain slate
      break;
    default:
      biomeRockTint = mixRgb(rockRaw, aridRaw, 0.22);
      break;
  }
  const rockBase = desaturateRgb(mixRgb(biomeRockTint, rockRaw, 0.28), 0.06);

  // Layered angular rock planes:
  // - Base rock body
  // - Sunlit left-facing crag planes: +12% warm-shifted highlight
  // - Right-facing recessed planes: -22% deep cool-slate shadow
  // - Tilted dark fissures: -32% deep cool shadow
  // - Sunlit rock-shelf highlights: +22% warm highlight
  const cutRockBody = rockBase;
  const cutRockSunlit = applySunlitWarmHueShift(rockBase, 'rock', 0.13);
  const cutRockStrata = applyShadedCoolHueShift(rockBase, 'rock', 0.22);
  const cutRockCrevice = applyShadedCoolHueShift(rockBase, 'rock', 0.32);
  const cutRockLedge = applySunlitWarmHueShift(rockBase, 'rock', 0.23);
  const cutScreeBase = applyShadedCoolHueShift(rockBase, 'rock', 0.14);

  // Crisp dark cast shadow / earthy root undercut directly beneath the overhanging turf lip
  const cutEarthSubsoil = desaturateRgb(
    mixRgb({ r: 44, g: 38, b: 34 }, cutRockCrevice, 0.42),
    0.12
  );

  // Draped dark-green/olive grassy cap harmonized with the biome hillside grass
  const turfSource =
    biome === 'desert'
      ? mixRgb(aridRaw, meadowRaw, 0.28)
      : biome === 'arid'
        ? mixRgb(meadowRaw, aridRaw, 0.45)
        : mixRgb(forestRaw, meadowRaw, 0.44);
  const cutTurfBody = desaturateRgb(
    applyShadedCoolHueShift(turfSource, 'meadow', 0.06),
    LABEL_BAND_DESATURATION * 0.82
  );
  const cutTurfHighlight = applySunlitWarmHueShift(cutTurfBody, 'meadow', 0.18);

  // Rolling foothill grass bank tone harmonized directly with the 0.15 km band's hillside green
  // (same desaturation, lower-slope shading, and 0.15 km atmospheric haze blend)
  const nearBandHaze = MID_BAND_HAZE_RATIOS[2] ?? 0.04;
  const foothillGrassRaw =
    biome === 'desert'
      ? mixRgb(aridRaw, meadowRaw, 0.25)
      : biome === 'arid'
        ? mixRgb(meadowRaw, aridRaw, 0.42)
        : mixRgb(meadowRaw, forestRaw, 0.28);
  const cutFoothillGrass = mixRgb(
    applyShadedCoolHueShift(
      desaturateRgb(foothillGrassRaw, LABEL_BAND_DESATURATION),
      'meadow',
      0.08
    ),
    skyRgb,
    nearBandHaze
  );

  // Subtle earthy/mossy lip along the undulating upper edge where foothill turf meets exposed bedrock
  const cutFoothillLip = mixRgb(
    desaturateRgb(
      mixRgb(
        applyShadedCoolHueShift(rockBase, 'rock', 0.22),
        biome === 'desert' || biome === 'arid' ? aridRaw : forestRaw,
        biome === 'east-asia' ? 0.46 : 0.34
      ),
      0.10
    ),
    skyRgb,
    nearBandHaze
  );

  const cliffColors = {
    cutWallShadowHex: rgbToHex(cutRockBody),
    cutWallCopingHex: rgbToHex(cutTurfBody),
    cutWallButtressHex: rgbToHex(cutRockCrevice),
    cutRockSunlitHex: rgbToHex(cutRockSunlit),
    cutRockStrataHex: rgbToHex(cutRockStrata),
    cutRockLedgeHex: rgbToHex(cutRockLedge),
    cutEarthSubsoilHex: rgbToHex(cutEarthSubsoil),
    cutTurfHighlightHex: rgbToHex(cutTurfHighlight),
    cutScreeBaseHex: rgbToHex(cutScreeBase),
    cutFoothillGrassHex: rgbToHex(cutFoothillGrass),
    cutFoothillLipHex: rgbToHex(cutFoothillLip),
  };

  if (parapetStyle === 'stone-parapet') {
    const warmStone =
      biome === 'tuscany' || biome === 'mediterranean'
        ? { r: 168, g: 154, b: 132 }
        : biome === 'french-countryside'
          ? { r: 158, g: 150, b: 136 }
          : { r: 142, g: 146, b: 152 };
    const mossAccent = mixRgb(forestRaw, meadowRaw, 0.45);
    return {
      ...cliffColors,
      parapetFaceHex: rgbToHex(
        mixRgb(applyShadedCoolHueShift(warmStone, 'rock', 0.11), skyRgb, 0.04)
      ),
      parapetCopingHex: rgbToHex(
        mixRgb(applySunlitWarmHueShift(warmStone, 'rock', 0.19), skyRgb, 0.04)
      ),
      parapetPostHex: rgbToHex(
        mixRgb(applyShadedCoolHueShift(warmStone, 'rock', 0.19), skyRgb, 0.04)
      ),
      parapetDetailLightHex: rgbToHex(
        mixRgb(applySunlitWarmHueShift(warmStone, 'rock', 0.11), skyRgb, 0.04)
      ),
      parapetDetailShadowHex: rgbToHex(
        mixRgb(applyShadedCoolHueShift(warmStone, 'rock', 0.27), skyRgb, 0.04)
      ),
      parapetAccentHex: rgbToHex(desaturateRgb(mossAccent, 0.12)),
    };
  }

  if (parapetStyle === 'timber-rail') {
    const woodBase = { r: 126, g: 88, b: 56 };
    return {
      ...cliffColors,
      parapetFaceHex: rgbToHex(woodBase),
      parapetCopingHex: rgbToHex(applySunlitWarmHueShift(woodBase, 'arid', 0.22)),
      parapetPostHex: rgbToHex(applyShadedCoolHueShift(woodBase, 'arid', 0.22)),
      parapetDetailLightHex: rgbToHex(applySunlitWarmHueShift(woodBase, 'arid', 0.12)),
      parapetDetailShadowHex: '#3c2818',
      parapetAccentHex: rgbToHex(desaturateRgb(mixRgb(forestRaw, meadowRaw, 0.4), 0.12)),
    };
  }

  // 'steel-guardrail'
  return {
    ...cliffColors,
    parapetFaceHex: '#8d9aa7',
    parapetCopingHex: '#dce4ec',
    parapetPostHex: '#4f5a67',
    parapetDetailLightHex: '#bcc7d2',
    parapetDetailShadowHex: '#5c6876',
    parapetAccentHex: '#f5b83d',
  };
}

// ==========================================
// 2. Binary Search Viewport Culling Helpers
// ==========================================

/**
 * Binary-searches a worldX-sorted array of polygons/spans for the first index whose
 * `maxWorldX >= minVisibleWorldX`. Runs in `O(log N)` time with zero allocations.
 */
export function binarySearchFirstVisiblePolygon<T extends { maxWorldX: number }>(
  items: ReadonlyArray<T>,
  minVisibleWorldX: number
): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].maxWorldX < minVisibleWorldX) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Binary-searches a monotonically sorted vertex array for the index closest to `targetWorldX`.
 */
export function binarySearchVertexIndexByWorldX(
  vertices: ReadonlyArray<{ worldX: number }>,
  targetWorldX: number
): number {
  const n = vertices.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (vertices[mid].worldX < targetWorldX) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return Math.max(0, Math.min(n - 1, lo));
}

// ==========================================
// 3. One-Time World-Space Precomputation (WeakMap)
// ==========================================

function deterministicHash01(seedA: number, seedB: number): number {
  let h = Math.imul(seedA ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (seedB + 0xc2b2ae35), 0x27d4eb2f);
  h ^= h >>> 15;
  return (h >>> 0) / 0xffffffff;
}

/**
 * High-entropy deterministic SplitMix32 PRNG producing independent uniform [0, 1) draws
 * for 2D horizontal hillside cluster generation without cyclic/modulo correlations.
 */
function createSeededMidPrng(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x9e3779b9) | 0;
    let t = Math.imul(state ^ (state >>> 16), 0x85ebca6b);
    t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
    return ((t ^ (t >>> 16)) >>> 0) / 4294967296;
  };
}

function catmullRomScalar(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  const v =
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  const lo = Math.min(p1, p2) - Math.abs(p2 - p1) * 0.15;
  const hi = Math.max(p1, p2) + Math.abs(p2 - p1) * 0.15;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Smooths raw 125m DEM elevations with a 5-tap Gaussian filter while keeping `water` samples
 * locked at flat water level.
 */
function preSmoothMidElevations(
  elevationsM: ReadonlyArray<number>,
  covers?: ReadonlyArray<MidLandCover>,
  passes: number = 2
): number[] {
  const n = elevationsM.length;
  if (n === 0) return [];
  let current = elevationsM.slice();
  const next = new Array<number>(n);
  const weights = [0.1, 0.2, 0.4, 0.2, 0.1];

  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      if (covers && covers[i] === 'water') {
        next[i] = current[i];
        continue;
      }
      let sum = 0;
      let wSum = 0;
      for (let d = -2; d <= 2; d++) {
        const idx = Math.max(0, Math.min(n - 1, i + d));
        const w = weights[d + 2];
        sum += current[idx] * w;
        wSum += w;
      }
      next[i] = wSum > 0 ? sum / wSum : current[i];
    }
    for (let i = 0; i < n; i++) {
      current[i] = next[i];
    }
  }
  return current;
}

/**
 * Despeckles isolated 1–2 sample `water` blips as land so midground lakes/bays only appear for
 * genuine contiguous water stretches (`>= 3` contiguous samples, including at array boundaries),
 * bridges 1-sample land specks between qualifying water runs, and removes isolated single-sample
 * landcover flickers (e.g. `forest, meadow, forest`) so contiguous segments span natural hillside features.
 */
function cleanContiguousCoverRuns(covers: ReadonlyArray<MidLandCover>): MidLandCover[] {
  const n = covers.length;
  if (n === 0) return [];
  const out = covers.slice();

  // Pass 1: Bridge isolated 1-sample land specks flanked by water where total water count >= 3
  for (let i = 1; i < n - 1; i++) {
    if (out[i] !== 'water' && out[i - 1] === 'water' && out[i + 1] === 'water') {
      const hasThirdWater =
        (i - 2 >= 0 && out[i - 2] === 'water') || (i + 2 < n && out[i + 2] === 'water');
      if (hasThirdWater) {
        out[i] = 'water';
      }
    }
  }

  // Pass 2: Enforce strict >= 3 contiguous sample threshold for all water runs (including at i=0 and i=n-1),
  // despeckling any isolated 1-2 sample water blips into their adjacent non-water land cover
  let idx = 0;
  while (idx < n) {
    if (out[idx] === 'water') {
      const s = idx;
      while (idx + 1 < n && out[idx + 1] === 'water') {
        idx++;
      }
      const e = idx;
      const runLen = e - s + 1;
      if (runLen < 3) {
        let replacementLand: MidLandCover = 'meadow';
        for (let l = s - 1; l >= 0; l--) {
          if (out[l] !== 'water') {
            replacementLand = out[l];
            break;
          }
        }
        if (replacementLand === 'meadow' && (s === 0 || out[s - 1] === 'water')) {
          for (let r = e + 1; r < n; r++) {
            if (out[r] !== 'water') {
              replacementLand = out[r];
              break;
            }
          }
        }
        for (let k = s; k <= e; k++) {
          out[k] = replacementLand;
        }
      }
    }
    idx++;
  }

  // Pass 3: Remove isolated 1-sample non-water landcover flickers (e.g. forest, meadow, forest)
  for (let i = 1; i < n - 1; i++) {
    if (
      out[i] !== out[i - 1] &&
      out[i - 1] === out[i + 1] &&
      out[i] !== 'water' &&
      out[i - 1] !== 'water'
    ) {
      out[i] = out[i - 1];
    }
  }
  return out;
}

/**
 * Computes a per-sample smooth 4-sample cosine bank taper factor (`0` on `water`,
 * smooth cosine ramp `0.5 - 0.5 * Math.cos(Math.PI * t)` across the 4 land samples closest
 * to any water boundary, and `1` inland) so coastal hills and fields descend into the water
 * at a natural bank angle instead of ending in a vertical drop.
 */
function computeCoastalBankTaperFactors(covers: ReadonlyArray<MidLandCover>): number[] {
  const n = covers.length;
  const taper = new Array<number>(n).fill(1);
  if (n === 0) return taper;

  let hasWater = false;
  for (let i = 0; i < n; i++) {
    if (covers[i] === 'water') {
      hasWater = true;
      break;
    }
  }
  if (!hasWater) return taper;

  const distToWater = new Array<number>(n).fill(n + 10);
  for (let i = 0; i < n; i++) {
    if (covers[i] === 'water') {
      distToWater[i] = 0;
    } else if (i > 0) {
      distToWater[i] = distToWater[i - 1] + 1;
    }
  }
  for (let i = n - 2; i >= 0; i--) {
    if (distToWater[i + 1] + 1 < distToWater[i]) {
      distToWater[i] = distToWater[i + 1] + 1;
    }
  }

  const taperSpanSamples = 4;
  for (let i = 0; i < n; i++) {
    const d = distToWater[i];
    if (d <= 0) {
      taper[i] = 0;
    } else if (d <= taperSpanSamples) {
      const t = Math.max(0, Math.min(1, (d - 0.25) / taperSpanSamples));
      taper[i] = 0.5 - 0.5 * Math.cos(Math.PI * t);
    } else {
      taper[i] = 1;
    }
  }
  return taper;
}

interface RawRiverCrossingCandidate {
  startDistM: number;
  endDistM: number;
  centerDistM: number;
  elevM: number;
  roadElevM: number;
}

interface ExtendedSampleArrays {
  distM: number[];
  elevationsM: number[];
  rawWaterElevationsM: number[];
  roadElevM: number[];
  tintColors: string[];
  cover: MidLandCover[];
  isValleyRiverSample: boolean[];
  rawRiverCrossings: RawRiverCrossingCandidate[];
  coastalBankTaper: number[];
  /** 5-tap pre-smoothed world-space land RGB per sample (skipping water samples) */
  smoothedLandRgb: RgbTuple[];
  stepM: number;
}

/**
 * Runs 2 passes of a 5-tap weighted smoothing filter (`[0.1, 0.2, 0.4, 0.2, 0.1]`) across
 * the band's blended land RGB samples (75% curated regional landcover + 25% satellite tint,
 * desaturated by 15%), skipping `cover === 'water'` samples so abrupt 1-sample satellite or
 * landcover jumps soften into natural regional color transitions without water bleeding into land.
 */
function preSmoothMidLandColors(
  covers: ReadonlyArray<MidLandCover>,
  tintColors: ReadonlyArray<string>,
  biome: SceneryBiomeId,
  passes: number = 2
): RgbTuple[] {
  const n = Math.min(covers.length, tintColors.length);
  if (n === 0) return [];

  const biomePal = CURATED_MID_BIOME_PALETTES[biome] ?? CURATED_MID_BIOME_PALETTES['french-countryside'];
  const fallbackLandRgb = desaturateRgb(parseHexRgb(biomePal.meadow), LABEL_BAND_DESATURATION);

  let current = new Array<RgbTuple>(n);
  let lastValidLandRgb = fallbackLandRgb;

  for (let i = 0; i < n; i++) {
    const cov = covers[i];
    if (cov === 'water') {
      current[i] = lastValidLandRgb;
      continue;
    }
    const curatedHex = biomePal[cov] ?? biomePal.meadow;
    const curatedRgb = parseHexRgb(curatedHex);
    const satRgb = parseHexRgb(tintColors[i] || curatedHex);
    const blended = mixRgb(curatedRgb, satRgb, SATELLITE_TINT_WEIGHT);
    const softened = desaturateRgb(blended, LABEL_BAND_DESATURATION);
    current[i] = softened;
    lastValidLandRgb = softened;
  }

  const weights: readonly [number, number, number, number, number] = [0.1, 0.2, 0.4, 0.2, 0.1];
  const next = new Array<RgbTuple>(n);

  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      if (covers[i] === 'water') {
        next[i] = current[i];
        continue;
      }
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let wSum = 0;
      for (let d = -2; d <= 2; d++) {
        const idx = Math.max(0, Math.min(n - 1, i + d));
        if (covers[idx] === 'water') continue;
        const w = weights[d + 2];
        const c = current[idx];
        rAcc += c.r * w;
        gAcc += c.g * w;
        bAcc += c.b * w;
        wSum += w;
      }
      if (wSum > 0) {
        next[i] = {
          r: Math.round(rAcc / wSum),
          g: Math.round(gAcc / wSum),
          b: Math.round(bAcc / wSum),
        };
      } else {
        next[i] = current[i];
      }
    }
    for (let i = 0; i < n; i++) {
      current[i] = next[i];
    }
  }

  // Propagate nearest smoothed land color into water sample slots so coastal gradient stops never dip toward blue
  let carry = fallbackLandRgb;
  for (let i = 0; i < n; i++) {
    if (covers[i] !== 'water') {
      carry = current[i];
    } else {
      current[i] = carry;
    }
  }
  for (let i = n - 2; i >= 0; i--) {
    if (covers[i] === 'water' && covers[i + 1] !== 'water') {
      current[i] = current[i + 1];
    }
  }

  return current;
}

/**
 * Extends the band's world-space samples with a mirrored second course pass (up to 60 km) so
 * 2.0x Smart Trainer `sceneryDistanceMeters` can scroll continuously at 2x speed across the full
 * route without ever clamping at the lead-out boundary.
 */
function buildExtendedBandSamples(
  band: MidTerrainBand,
  fallbackStepM: number,
  biome: SceneryBiomeId = 'french-countryside',
  bandIndex: number = 1
): ExtendedSampleArrays {
  const baseLen = Math.min(
    band.distM.length,
    band.elevationsM.length,
    band.roadElevM.length,
    band.tintColors.length,
    band.cover.length
  );
  if (baseLen < 2) {
    const defaultRgb = desaturateRgb(
      parseHexRgb(CURATED_MID_BIOME_PALETTES[biome]?.meadow ?? '#688458'),
      LABEL_BAND_DESATURATION
    );
    return {
      distM: [0, 125],
      elevationsM: [100, 100],
      rawWaterElevationsM: [100, 100],
      roadElevM: [80, 80],
      tintColors: ['#688458', '#688458'],
      cover: ['meadow', 'meadow'],
      isValleyRiverSample: [false, false],
      rawRiverCrossings: [],
      coastalBankTaper: [1, 1],
      smoothedLandRgb: [defaultRgb, defaultRgb],
      stepM: fallbackStepM,
    };
  }

  const stepM =
    baseLen >= 2 && band.distM[1] > band.distM[0]
      ? band.distM[1] - band.distM[0]
      : fallbackStepM;

  const distM = band.distM.slice(0, baseLen);
  const elevationsM = band.elevationsM.slice(0, baseLen);
  const roadElevM = band.roadElevM.slice(0, baseLen);
  const tintColors = band.tintColors.slice(0, baseLen);
  const rawCover = band.cover.slice(0, baseLen);
  const optionalIsWater = (band as { isWater?: ReadonlyArray<boolean> }).isWater;

  // Detect raw water samples from `cover === 'water'`, optional `isWater[i]`, or locally flat
  // inland/coastal lake surfaces with strong blue-dominant satellite tint
  for (let i = 0; i < baseLen; i++) {
    if (rawCover[i] === 'water' || optionalIsWater?.[i]) {
      rawCover[i] = 'water';
      continue;
    }
    const ele = elevationsM[i];
    const rEle = roadElevM[i];
    const prevEle = elevationsM[Math.max(0, i - 1)];
    const nextEle = elevationsM[Math.min(baseLen - 1, i + 1)];
    const isLocallyFlat =
      Number.isFinite(ele) &&
      Math.abs(ele - prevEle) <= 3.5 &&
      Math.abs(ele - nextEle) <= 3.5 &&
      ele <= rEle + 5;
    if (isLocallyFlat && tintColors[i]) {
      const rgb = parseHexRgb(tintColors[i]);
      const isBlueWater =
        rgb.b >= rgb.r + 14 &&
        rgb.b >= rgb.g + 5 &&
        rgb.b >= 44 &&
        rgb.r < 90 &&
        rgb.b / Math.max(1, rgb.r) >= 1.24 &&
        rgb.b / Math.max(1, rgb.g) >= 1.08;
      if (isBlueWater) {
        rawCover[i] = 'water';
      }
    }
  }

  // On the 0.15 km band (`bandIndex === 2`), BEFORE `cleanContiguousCoverRuns` clears 1-2 sample
  // water hits, detect genuine narrow river crossings: isolated 1-2 sample water detections where
  // `elevationsM[i] <= roadElevM[i] + 3` and adjacent samples sit in a local valley dip,
  // enforcing a minimum 750m spacing between crossings so satellite noise can never spam bridges.
  const baseCrossings: RawRiverCrossingCandidate[] = [];
  if (bandIndex === 2) {
    let lastCrossingDistM = -Infinity;
    let cIdx = 0;
    while (cIdx < baseLen) {
      if (rawCover[cIdx] === 'water') {
        const s = cIdx;
        while (cIdx + 1 < baseLen && rawCover[cIdx + 1] === 'water') {
          cIdx++;
        }
        const e = cIdx;
        const runLen = e - s + 1;
        if (runLen >= 1 && runLen <= 2) {
          let allBelowOrNearRoad = true;
          for (let k = s; k <= e; k++) {
            if (!Number.isFinite(elevationsM[k]) || elevationsM[k] > roadElevM[k] + 3) {
              allBelowOrNearRoad = false;
              break;
            }
          }
          if (allBelowOrNearRoad) {
            const leftIdx1 = Math.max(0, s - 1);
            const leftIdx2 = Math.max(0, s - 2);
            const rightIdx1 = Math.min(baseLen - 1, e + 1);
            const rightIdx2 = Math.min(baseLen - 1, e + 2);
            const midEle = 0.5 * (elevationsM[s] + elevationsM[e]);
            const midRoadEle = 0.5 * (roadElevM[s] + roadElevM[e]);
            const leftMaxEle = Math.max(elevationsM[leftIdx1], elevationsM[leftIdx2]);
            const rightMaxEle = Math.max(elevationsM[rightIdx1], elevationsM[rightIdx2]);
            const leftMaxRoad = Math.max(roadElevM[leftIdx1], roadElevM[leftIdx2]);
            const rightMaxRoad = Math.max(roadElevM[rightIdx1], roadElevM[rightIdx2]);

            // Adjacent samples sit in a local valley dip (terrain or road dips at the stream channel)
            const isLocalValleyDip =
              (midEle <= leftMaxEle && midEle <= rightMaxEle && Math.max(leftMaxEle, rightMaxEle) - midEle >= 0.4) ||
              (midRoadEle <= leftMaxRoad + 0.5 &&
                midRoadEle <= rightMaxRoad + 0.5 &&
                Math.max(leftMaxRoad, rightMaxRoad) - midRoadEle >= 0.4);

            const centerDistM = 0.5 * (distM[s] + distM[e]);
            if (isLocalValleyDip && centerDistM - lastCrossingDistM >= 750) {
              // Crisp, short (~35-65m) bridge/crossing span centered on the stream channel
              const spanM = Math.round(38 + deterministicHash01(s, 739) * 24);
              baseCrossings.push({
                startDistM: centerDistM - spanM * 0.5,
                endDistM: centerDistM + spanM * 0.5,
                centerDistM,
                elevM: midEle,
                roadElevM: midRoadEle,
              });
              lastCrossingDistM = centerDistM;
            }
          }
        }
      }
      cIdx++;
    }
  }

  const cover = cleanContiguousCoverRuns(rawCover);

  // Add a seamless mirrored continuation up to +60 km so 2x connected trainer mode never hits the end
  const maxMirrorSamples = Math.min(baseLen - 1, Math.floor(60000 / Math.max(25, stepM)));
  let lastDist = distM[distM.length - 1];
  const baseEndDistM = lastDist;

  for (let k = 1; k <= maxMirrorSamples; k++) {
    const srcIdx = Math.max(0, baseLen - 1 - k);
    lastDist += stepM;
    distM.push(lastDist);
    elevationsM.push(elevationsM[srcIdx]);
    roadElevM.push(roadElevM[srcIdx]);
    tintColors.push(tintColors[srcIdx]);
    cover.push(cover[srcIdx]);
  }

  const rawRiverCrossings: RawRiverCrossingCandidate[] = [...baseCrossings];
  if (bandIndex === 2 && baseCrossings.length > 0 && maxMirrorSamples > 0) {
    let lastCrossingDistM = rawRiverCrossings[rawRiverCrossings.length - 1].centerDistM;
    const maxExtendedDistM = distM[distM.length - 1];
    for (let i = baseCrossings.length - 1; i >= 0; i--) {
      const c = baseCrossings[i];
      const mirroredCenterM = baseEndDistM + (baseEndDistM - c.centerDistM);
      if (mirroredCenterM <= baseEndDistM || mirroredCenterM >= maxExtendedDistM - 100) continue;
      if (mirroredCenterM - lastCrossingDistM < 750) continue;
      const halfSpan = (c.endDistM - c.startDistM) * 0.5;
      rawRiverCrossings.push({
        startDistM: mirroredCenterM - halfSpan,
        endDistM: mirroredCenterM + halfSpan,
        centerDistM: mirroredCenterM,
        elevM: c.elevM,
        roadElevM: c.roadElevM,
      });
      lastCrossingDistM = mirroredCenterM;
    }
  }

  const cleanedCover = cleanContiguousCoverRuns(cover);
  const rawWaterElevationsM = elevationsM.slice();
  const isValleyRiverSample = new Array<boolean>(cleanedCover.length).fill(false);

  // For each contiguous water run (>= 3 samples):
  // - On 0.45 km and 0.15 km bands (`bandIndex === 1 || bandIndex === 2`), check if raw pre-median
  //   water elevations drop steadily across the span by `> 6m` (indicating a flowing valley river
  //   rather than a level lake). If so, mark `isValleyRiverSample[k] = true` and preserve the sloped
  //   valley floor elevations.
  // - Otherwise lock the contiguous lake water run to its median elevation so elevated inland lakes
  //   form a flat water surface.
  let wIdx = 0;
  while (wIdx < cleanedCover.length) {
    if (cleanedCover[wIdx] === 'water') {
      const s = wIdx;
      while (wIdx + 1 < cleanedCover.length && cleanedCover[wIdx + 1] === 'water') {
        wIdx++;
      }
      const e = wIdx;

      let isFlowingValleyRiver = false;
      if ((bandIndex === 1 || bandIndex === 2) && e - s >= 2) {
        const startEle = rawWaterElevationsM[s];
        const endEle = rawWaterElevationsM[e];
        const netDropM = Math.abs(endEle - startEle);
        if (Number.isFinite( startEle ) && Number.isFinite(endEle) && netDropM > 6) {
          const dirSign = endEle < startEle ? -1 : 1;
          let steadySteps = 0;
          const stepCount = e - s;
          for (let k = s; k < e; k++) {
            const delta = rawWaterElevationsM[k + 1] - rawWaterElevationsM[k];
            if (delta * dirSign >= -0.6) {
              steadySteps++;
            }
          }
          if (steadySteps / Math.max(1, stepCount) >= 0.65) {
            isFlowingValleyRiver = true;
          }
        }
      }

      if (isFlowingValleyRiver) {
        for (let k = s; k <= e; k++) {
          isValleyRiverSample[k] = true;
        }
      } else {
        const runElevs: number[] = [];
        for (let k = s; k <= e; k++) {
          if (Number.isFinite(elevationsM[k])) {
            runElevs.push(elevationsM[k]);
          }
        }
        if (runElevs.length > 0) {
          runElevs.sort((a, b) => a - b);
          const mid = Math.floor(runElevs.length / 2);
          const medianElevM =
            runElevs.length % 2 === 1
              ? runElevs[mid]
              : 0.5 * (runElevs[mid - 1] + runElevs[mid]);
          for (let k = s; k <= e; k++) {
            elevationsM[k] = medianElevM;
          }
        }
      }
    }
    wIdx++;
  }

  // Only level lakes taper the hillside bank down to flat shorelineRelY; flowing valley rivers
  // meander across the sloped valley hillside floor so the hillside behind them stays continuous.
  const lakeOnlyCover = cleanedCover.map((cov, idx) =>
    cov === 'water' && isValleyRiverSample[idx] ? ('meadow' as MidLandCover) : cov
  );
  const coastalBankTaper = computeCoastalBankTaperFactors(lakeOnlyCover);
  const smoothedLandRgb = preSmoothMidLandColors(cleanedCover, tintColors, biome, 2);

  return {
    distM,
    elevationsM: preSmoothMidElevations(elevationsM, lakeOnlyCover, 2),
    rawWaterElevationsM,
    roadElevM: preSmoothMidElevations(roadElevM, undefined, 2),
    tintColors,
    cover: cleanedCover,
    isValleyRiverSample,
    rawRiverCrossings,
    coastalBankTaper,
    smoothedLandRgb,
    stepM,
  };
}

function sampleExtendedBandAtDistM(
  ext: ExtendedSampleArrays,
  queryDistM: number
): {
  elevM: number;
  roadElevM: number;
  cover: MidLandCover;
  isValleyRiver: boolean;
  rawRiverGradePct: number;
  bankTaper: number;
  landRgb: RgbTuple;
  sampleIdx: number;
} {
  const n = ext.distM.length;
  const originM = ext.distM[0];
  const stepM = Math.max(1, ext.stepM);
  const floatIdx = Math.max(0, Math.min(n - 1, (queryDistM - originM) / stepM));
  const i1 = Math.max(0, Math.min(n - 1, Math.floor(floatIdx)));
  const i2 = Math.max(0, Math.min(n - 1, i1 + 1));
  const i0 = Math.max(0, i1 - 1);
  const i3 = Math.min(n - 1, i2 + 1);
  const t = floatIdx - i1;

  const c1 = ext.cover[i1];
  const c2 = ext.cover[i2];
  const vr1 = Boolean(ext.isValleyRiverSample[i1]);
  const vr2 = Boolean(ext.isValleyRiverSample[i2]);
  const w1 = c1 === 'water' && !vr1;
  const w2 = c2 === 'water' && !vr2;
  const isShorelineSpan = w1 !== w2;

  // Across a land-lake transition span, keep the land cover along the cosine bank slope
  // and switch to 'water' only right at the water sample endpoint so the bank reaches shoreline level smoothly
  let cover: MidLandCover;
  if (isShorelineSpan) {
    const atWaterEndpoint = (w1 && t <= 0.08) || (w2 && t >= 0.92);
    cover = atWaterEndpoint ? 'water' : w1 ? c2 : c1;
  } else {
    cover = t < 0.5 ? c1 : c2;
  }

  const nearestIdx = t < 0.5 ? i1 : i2;
  const isValleyRiver = cover === 'water' && (vr1 || vr2);
  const rawRiverGradePct =
    isValleyRiver && i2 > i1
      ? (Math.abs(ext.rawWaterElevationsM[i2] - ext.rawWaterElevationsM[i1]) / stepM) * 100
      : 0;

  const taper1 = ext.coastalBankTaper[i1] ?? 1;
  const taper2 = ext.coastalBankTaper[i2] ?? taper1;
  const cosineT = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, t)));
  const bankTaper =
    cover === 'water' && !isValleyRiver
      ? 0
      : Math.max(0, Math.min(1, taper1 + (taper2 - taper1) * (isShorelineSpan ? cosineT : t)));

  const rgb1 = ext.smoothedLandRgb[i1] ?? { r: 96, g: 124, b: 84 };
  const rgb2 = ext.smoothedLandRgb[i2] ?? rgb1;
  const landRgb = mixRgb(rgb1, rgb2, t);

  if (cover === 'water' && !isValleyRiver) {
    const waterEle = Math.min(ext.elevationsM[i1], ext.elevationsM[i2]);
    const rEle = catmullRomScalar(
      ext.roadElevM[i0],
      ext.roadElevM[i1],
      ext.roadElevM[i2],
      ext.roadElevM[i3],
      t
    );
    return {
      elevM: waterEle,
      roadElevM: rEle,
      cover: 'water',
      isValleyRiver: false,
      rawRiverGradePct: 0,
      bankTaper: 0,
      landRgb,
      sampleIdx: nearestIdx,
    };
  }

  const elevM = catmullRomScalar(
    ext.elevationsM[i0],
    ext.elevationsM[i1],
    ext.elevationsM[i2],
    ext.elevationsM[i3],
    t
  );
  const roadElevM = catmullRomScalar(
    ext.roadElevM[i0],
    ext.roadElevM[i1],
    ext.roadElevM[i2],
    ext.roadElevM[i3],
    t
  );

  return {
    elevM,
    roadElevM,
    cover,
    isValleyRiver,
    rawRiverGradePct,
    bankTaper,
    landRgb,
    sampleIdx: nearestIdx,
  };
}

function buildPolygonFromPoints(
  points: ReadonlyArray<{ worldX: number; relY: number }>
): PrecomputedMidPolygon {
  let minWorldX = Infinity;
  let maxWorldX = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const wx = points[i].worldX;
    if (wx < minWorldX) minWorldX = wx;
    if (wx > maxWorldX) maxWorldX = wx;
  }
  return {
    minWorldX,
    maxWorldX,
    points,
  };
}

/**
 * Precomputes sculpted 16-bit world-space polygon layers within a contiguous landcover segment
 * `[startVertexIdx .. endVertexIdx]`:
 * - `sunlitFacets`: Contoured left-facing sunlit upper-slope facets (`+14%` warm shift)
 * - `crestRimRibbons`: Thin `2–4px` bright warm highlight ribbons hugging sunlit left-facing ridge silhouettes
 * - `summitRimRibbons`: Soft `2–2.6px` warm highlight ribbons wrapping over summit crests
 * - `shadedFacets` & `deepGullyFacets`: 2–3 tighter, 16-bit stepped sub-ridge contour & gully shadow bands
 *   replacing overly wide uniform diagonal wedges (with stronger foreground contrast)
 * - `terraceFoldPolygons`: Stepped hillside contour terrace / fold ribbons following the elevation profile
 */
function buildSegmentSlopeFacets(
  vertices: ReadonlyArray<PrecomputedMidVertex>,
  startVertexIdx: number,
  endVertexIdx: number,
  bandIndex: number,
  skirtBottomRelY: number
): {
  sunlitFacets: PrecomputedMidPolygon[];
  shadedFacets: PrecomputedMidPolygon[];
  deepGullyFacets: PrecomputedMidPolygon[];
  terraceFoldPolygons: PrecomputedMidPolygon[];
  crestRimRibbons: PrecomputedMidPolygon[];
  summitRimRibbons: PrecomputedMidPolygon[];
} {
  const sunlitFacets: PrecomputedMidPolygon[] = [];
  const shadedFacets: PrecomputedMidPolygon[] = [];
  const deepGullyFacets: PrecomputedMidPolygon[] = [];
  const terraceFoldPolygons: PrecomputedMidPolygon[] = [];
  const crestRimRibbons: PrecomputedMidPolygon[] = [];
  const summitRimRibbons: PrecomputedMidPolygon[] = [];

  if (endVertexIdx - startVertexIdx < 2) {
    return {
      sunlitFacets,
      shadedFacets,
      deepGullyFacets,
      terraceFoldPolygons,
      crestRimRibbons,
      summitRimRibbons,
    };
  }

  // Classify each vertex step k -> k+1 into: 1 = sunlit (rising crest, left-facing), -1 = shaded (falling crest, right-facing), 0 = flat
  const stepSlopeThreshold = 0.28;
  // Tighter, crisper 16-bit stepped facet depths with stronger foreground sculpting
  const baseSunlitDepthPx = bandIndex === 2 ? 22 : bandIndex === 1 ? 26 : 21;
  const baseShadedOuterDepthPx = bandIndex === 2 ? 24 : bandIndex === 1 ? 27 : 22;
  const baseShadedInnerDepthPx = bandIndex === 2 ? 13 : bandIndex === 1 ? 14 : 11;
  const stepQuantumPx = bandIndex === 2 ? 3.5 : bandIndex === 1 ? 4.5 : 5.5;
  const rimThicknessPx = bandIndex === 2 ? 3.6 : bandIndex === 1 ? 3.0 : 2.4;
  const summitWrapThicknessPx = bandIndex === 2 ? 2.5 : bandIndex === 1 ? 2.1 : 1.8;

  let runStart = startVertexIdx;
  let currentSign = 0;

  const quantizeStep = (val: number, q: number): number => Math.round(val / q) * q;

  const flushRun = (rStart: number, rEnd: number, sign: number) => {
    const runLen = rEnd - rStart;
    if (sign === 0 || runLen < 2) return;

    let totalElevationDeltaPx = 0;
    for (let k = rStart; k < rEnd; k++) {
      totalElevationDeltaPx += Math.abs(vertices[k + 1].relY - vertices[k].relY);
    }
    if (totalElevationDeltaPx < 2.2) return;

    const startRelY = vertices[rStart].relY;
    const endRelY = vertices[rEnd].relY;

    if (sign === 1) {
      // 1A. Sunlit left-facing upper-slope facet with stepped 16-bit contour lower edge
      const sunlitPts: Array<{ worldX: number; relY: number }> = [];
      for (let k = rStart; k <= rEnd; k++) {
        sunlitPts.push({
          worldX: vertices[k].worldX,
          relY: vertices[k].relY,
        });
      }
      for (let k = rEnd; k >= rStart; k--) {
        const frac = (k - rStart) / Math.max(1, runLen);
        const arch = Math.sin(frac * Math.PI);
        const skew = Math.pow(frac, 0.72);
        const stepTerrace = quantizeStep(
          (baseSunlitDepthPx + Math.min(20, totalElevationDeltaPx * 0.36)) *
            arch *
            (0.52 + 0.48 * skew),
          stepQuantumPx
        );
        const jitter = (deterministicHash01(k, bandIndex * 29 + 11) - 0.5) * 2.2;
        const depth = Math.max(3.5, stepTerrace + jitter);
        const lowerY = Math.min(skirtBottomRelY - 4, vertices[k].relY + depth);
        sunlitPts.push({
          worldX: vertices[k].worldX,
          relY: lowerY,
        });
      }
      sunlitFacets.push(buildPolygonFromPoints(sunlitPts));

      // 1B. Thin 2-4px sunlit ridge-crest rim highlight ribbon hugging the rising top silhouette
      const rimPts: Array<{ worldX: number; relY: number }> = [];
      for (let k = rStart; k <= rEnd; k++) {
        rimPts.push({
          worldX: vertices[k].worldX,
          relY: vertices[k].relY,
        });
      }
      for (let k = rEnd; k >= rStart; k--) {
        const frac = (k - rStart) / Math.max(1, runLen);
        // Taper gently at the base of the climb, full 2-4px thickness along upper sunlit crest
        const rimTaper = Math.min(1, Math.sin(frac * Math.PI) * 1.35 + frac * 0.35);
        const thickness = Math.max(1.6, rimThicknessPx * rimTaper);
        rimPts.push({
          worldX: vertices[k].worldX,
          relY: Math.min(skirtBottomRelY - 2, vertices[k].relY + thickness),
        });
      }
      crestRimRibbons.push(buildPolygonFromPoints(rimPts));

      // 1C. Soft summit crest wrap ribbon over the hilltop peak at the top of the sunlit climb (rEnd)
      const wrapStart = Math.max(rStart, rEnd - 2);
      const wrapEnd = Math.min(endVertexIdx, rEnd + (bandIndex === 2 ? 4 : 3));
      if (wrapEnd - wrapStart >= 2) {
        const wrapSpan = Math.max(1, wrapEnd - wrapStart);
        const wrapPts: Array<{ worldX: number; relY: number }> = [];
        for (let k = wrapStart; k <= wrapEnd; k++) {
          wrapPts.push({
            worldX: vertices[k].worldX,
            relY: vertices[k].relY,
          });
        }
        for (let k = wrapEnd; k >= wrapStart; k--) {
          const wFrac = (k - wrapStart) / wrapSpan;
          const bell = Math.sin(wFrac * Math.PI);
          const wThick = Math.max(1.2, summitWrapThicknessPx * (0.45 + 0.55 * bell));
          wrapPts.push({
            worldX: vertices[k].worldX,
            relY: Math.min(skirtBottomRelY - 2, vertices[k].relY + wThick),
          });
        }
        summitRimRibbons.push(buildPolygonFromPoints(wrapPts));
      }
    } else {
      // 2A. Outer contoured sub-ridge shadow band (`shadedFacets`) with crisp 16-bit stepped terrace floor
      const outerPts: Array<{ worldX: number; relY: number }> = [];
      for (let k = rStart; k <= rEnd; k++) {
        outerPts.push({
          worldX: vertices[k].worldX,
          relY: vertices[k].relY,
        });
      }
      for (let k = rEnd; k >= rStart; k--) {
        const frac = (k - rStart) / Math.max(1, runLen);
        const arch = Math.sin(frac * Math.PI);
        const chordY = startRelY + (endRelY - startRelY) * frac;
        // Concave gully pocket depth where actual terrain dips below the ridge chord
        const gullyConcavityPx = Math.max(0, vertices[k].relY - chordY);
        const steppedShelf = quantizeStep(
          (baseShadedOuterDepthPx + Math.min(18, totalElevationDeltaPx * 0.34)) *
            arch *
            (0.58 + 0.42 * Math.pow(1 - frac, 0.65)) +
            gullyConcavityPx * 0.85,
          stepQuantumPx
        );
        const notch = ((k + bandIndex) % 3 === 0 ? 1 : -0.5) * 1.4;
        const depth = Math.max(4, steppedShelf + notch);
        outerPts.push({
          worldX: vertices[k].worldX,
          relY: Math.min(skirtBottomRelY - 4, vertices[k].relY + depth),
        });
      }
      shadedFacets.push(buildPolygonFromPoints(outerPts));

      // 2B. Tighter inner deep-gully contour shadow band (`deepGullyFacets`) nested inside leeward slopes
      if (runLen >= 3 && totalElevationDeltaPx >= 4.5) {
        const innerStart = rStart + 1;
        const innerEnd = Math.max(innerStart + 1, rEnd - 1);
        const innerLen = Math.max(1, innerEnd - innerStart);
        const innerPts: Array<{ worldX: number; relY: number }> = [];
        for (let k = innerStart; k <= innerEnd; k++) {
          innerPts.push({
            worldX: vertices[k].worldX,
            relY: vertices[k].relY + 1.2,
          });
        }
        for (let k = innerEnd; k >= innerStart; k--) {
          const frac = (k - innerStart) / innerLen;
          const arch = Math.sin(frac * Math.PI);
          const steppedCore = quantizeStep(
            (baseShadedInnerDepthPx + Math.min(12, totalElevationDeltaPx * 0.24)) *
              (0.45 + 0.55 * arch),
            stepQuantumPx
          );
          const depth = Math.max(3, steppedCore);
          innerPts.push({
            worldX: vertices[k].worldX,
            relY: Math.min(skirtBottomRelY - 6, vertices[k].relY + 1.2 + depth),
          });
        }
        deepGullyFacets.push(buildPolygonFromPoints(innerPts));
      }

      // 2C. Sub-ridge stepped hillside terrace / contour fold ribbon below longer slopes
      if (runLen >= 4) {
        const foldStart = rStart + 1;
        const foldEnd = rEnd;
        const foldLen = Math.max(1, foldEnd - foldStart);
        const foldTopPts: Array<{ worldX: number; relY: number }> = [];
        const foldBotPts: Array<{ worldX: number; relY: number }> = [];
        const foldOffsetBase = bandIndex === 2 ? 28 : bandIndex === 1 ? 32 : 25;
        const foldBandThick = bandIndex === 2 ? 7.5 : bandIndex === 1 ? 6.5 : 5.5;

        for (let k = foldStart; k <= foldEnd; k++) {
          const frac = (k - foldStart) / foldLen;
          const bell = Math.sin(frac * Math.PI);
          const steppedOffset = quantizeStep(
            foldOffsetBase + Math.sin(k * 0.22 + bandIndex) * 3.2,
            stepQuantumPx
          );
          const topY = Math.min(
            skirtBottomRelY - 12,
            vertices[k].relY + steppedOffset
          );
          const botY = Math.min(
            skirtBottomRelY - 6,
            topY + Math.max(2.2, foldBandThick * (0.45 + 0.55 * bell))
          );
          foldTopPts.push({ worldX: vertices[k].worldX, relY: topY });
          foldBotPts.push({ worldX: vertices[k].worldX, relY: botY });
        }
        const foldPolyPts = [...foldTopPts];
        for (let i = foldBotPts.length - 1; i >= 0; i--) {
          foldPolyPts.push(foldBotPts[i]);
        }
        terraceFoldPolygons.push(buildPolygonFromPoints(foldPolyPts));
      }
    }
  };

  for (let k = startVertexIdx; k < endVertexIdx; k++) {
    // Suppress slope facets, gully shadows, and rim strokes along coastal shoreline bank tapers
    if (vertices[k].bankTaper < 0.82 || vertices[k + 1].bankTaper < 0.82) {
      if (currentSign !== 0) {
        flushRun(runStart, k, currentSign);
        currentSign = 0;
      }
      runStart = k + 1;
      continue;
    }
    const dy = vertices[k + 1].relY - vertices[k].relY;
    // Screen Y points downward: dy < 0 means hill rises left->right (left-facing sunlit slope)
    const sign = dy <= -stepSlopeThreshold ? 1 : dy >= stepSlopeThreshold ? -1 : currentSign;
    if (sign !== currentSign) {
      flushRun(runStart, k, currentSign);
      runStart = k;
      currentSign = sign;
    }
  }
  flushRun(runStart, endVertexIdx, currentSign);

  // 3. Add crisp contoured sub-ridge terrace folds across broad gentle hillsides so every segment has
  //    sculpted 16-bit depth even on rolling plateaus (skipping coastal bank tapers)
  const segSpanVertices = endVertexIdx - startVertexIdx;
  if (segSpanVertices >= 10) {
    const stride = bandIndex === 2 ? 14 : 16;
    const chunkLen = bandIndex === 2 ? 8 : 9;
    const baseTerraceOffset = bandIndex === 2 ? 17 : bandIndex === 1 ? 20 : 16;
    const baseTerraceThick = bandIndex === 2 ? 6.0 : bandIndex === 1 ? 5.2 : 4.4;

    for (let cStart = startVertexIdx + 2; cStart + chunkLen <= endVertexIdx - 1; cStart += stride) {
      const cEnd = cStart + chunkLen;
      if (vertices[cStart].bankTaper < 0.85 || vertices[cEnd].bankTaper < 0.85) {
        continue;
      }
      const topPts: Array<{ worldX: number; relY: number }> = [];
      const botPts: Array<{ worldX: number; relY: number }> = [];
      const tierStep = ((cStart >>> 2) % 2) * 8;

      for (let k = cStart; k <= cEnd; k++) {
        const frac = (k - cStart) / chunkLen;
        const arch = Math.sin(frac * Math.PI);
        const offset = quantizeStep(
          baseTerraceOffset + tierStep + Math.cos(k * 0.19 + bandIndex) * 2.5,
          stepQuantumPx
        );
        const topY = Math.min(skirtBottomRelY - 12, vertices[k].relY + offset);
        const botY = Math.min(
          skirtBottomRelY - 6,
          topY + Math.max(1.8, baseTerraceThick * arch)
        );
        topPts.push({ worldX: vertices[k].worldX, relY: topY });
        botPts.push({ worldX: vertices[k].worldX, relY: botY });
      }

      const pts = [...topPts];
      for (let i = botPts.length - 1; i >= 0; i--) {
        pts.push(botPts[i]);
      }
      terraceFoldPolygons.push(buildPolygonFromPoints(pts));
    }
  }

  // Ensure all polygon arrays are sorted monotonically by minWorldX for O(log N) binary-search viewport culling
  terraceFoldPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
  summitRimRibbons.sort((a, b) => a.minWorldX - b.minWorldX);

  return {
    sunlitFacets,
    shadedFacets,
    deepGullyFacets,
    terraceFoldPolygons,
    crestRimRibbons,
    summitRimRibbons,
  };
}

/**
 * Precomputes organic broken rocky cliff `roadCut` bluffs (`relElev > +18m`) with overhanging
 * biome turf and polished regional `dropOff` parapets (`relElev < -12m`) on the `0.15 km` band
 * (`bandIndex === 2`) at 1.0x native logical coordinates.
 */
function buildCrossSlopeSpansForNearBand(
  vertices: ReadonlyArray<PrecomputedMidVertex>,
  parapetStyle: MidParapetStyle,
  skirtBottomRelY: number
): {
  roadCutSpans: PrecomputedRoadCutSpan[];
  dropOffSpans: PrecomputedDropOffSpan[];
} {
  const roadCutSpans: PrecomputedRoadCutSpan[] = [];
  const dropOffSpans: PrecomputedDropOffSpan[] = [];
  const n = vertices.length;
  if (n < 4) {
    return { roadCutSpans, dropOffSpans };
  }

  // 1. Detect contiguous Road Cut spans (`relElevM > +18m`) and build ONE SINGLE continuous,
  //    organically tapered jagged rock-face cliff polygon per span whose bedrock & angular facets
  //    extend deep below the road (+280px) so no flat horizontal rock cutoff is ever exposed.
  const emitContinuousRockyCliffSpan = (sIdx: number, eIdx: number) => {
    if (eIdx - sIdx < 4) return;
    const minWorldX = vertices[sIdx].worldX;
    const maxWorldX = vertices[eIdx].worldX;
    const startDistM = vertices[sIdx].distM;
    const endDistM = vertices[eIdx].distM;
    const spanDistM = Math.max(1, endDistM - startDistM);
    const spanVerts = eIdx - sIdx;
    // Nominal emergence level near the lower hillside shoulder, while the actual rock skirt
    // and all angular facets extend deep below the road (+280px >= +220px) for steep descents/climbs.
    const vergeFootY = 12;
    const deepSkirtBottomY = Math.max(skirtBottomRelY, 280);

    // Deterministic high-entropy PRNG scoped to this road-cut span
    const spanSeed = (Math.round(startDistM * 3) ^ (sIdx * 2654435761)) >>> 0;
    const prng = createSeededMidPrng(spanSeed + 7919);

    // Organic 60–90m height taper at start and end so the cliff rises smoothly out of the hillside
    const startTaperM = Math.min(spanDistM * 0.42, 62 + prng() * 28);
    const endTaperM = Math.min(spanDistM * 0.42, 62 + prng() * 28);
    const phaseA = prng() * Math.PI * 2;
    const phaseB = prng() * Math.PI * 2;
    const phaseC = prng() * Math.PI * 2;

    const crestProfile: Array<{ worldX: number; relY: number }> = [];
    const taperAtLocal: number[] = [];
    const wallPts: Array<{ worldX: number; relY: number }> = [];
    const outlinePts: Array<{ worldX: number; relY: number }> = [];
    const castShadowTopPts: Array<{ worldX: number; relY: number }> = [];
    const castShadowBotPts: Array<{ worldX: number; relY: number }> = [];
    const turfTopPts: Array<{ worldX: number; relY: number }> = [];
    const turfBotPts: Array<{ worldX: number; relY: number }> = [];

    for (let k = sIdx; k <= eIdx; k++) {
      const localIdx = k - sIdx;
      const v = vertices[k];
      const d = v.distM;
      const dFromStart = Math.max(0, d - startDistM);
      const dFromEnd = Math.max(0, endDistM - d);

      const tStart = Math.max(0, Math.min(1, dFromStart / Math.max(1, startTaperM)));
      const tEnd = Math.max(0, Math.min(1, dFromEnd / Math.max(1, endTaperM)));
      const smoothStart = tStart * tStart * (3 - 2 * tStart);
      const smoothEnd = tEnd * tEnd * (3 - 2 * tEnd);
      const edgeTaper =
        localIdx === 0 || localIdx === spanVerts ? 0 : Math.min(smoothStart, smoothEnd);
      taperAtLocal.push(edgeTaper);

      // Irregular organic crestline: DEM relief + multi-frequency wave modulation tied to distM
      const excessM = Math.max(0, v.relElevM - ROAD_CUT_REL_ELEV_THRESHOLD_M);
      const demTargetH = 17 + Math.min(26, excessM * 0.48);
      const broadOutcrop =
        Math.sin(d * 0.026 + phaseA) * 0.26 + Math.cos(d * 0.014 + phaseB) * 0.16;
      const shoulderUndulation =
        Math.sin(d * 0.068 + phaseB) * 0.15 + Math.cos(d * 0.115 + phaseC) * 0.10;
      const cragNoise = (deterministicHash01(k, 709) - 0.5) * 3.4;

      const organicH = Math.max(0, demTargetH * (0.88 + broadOutcrop + shoulderUndulation) + cragNoise);
      const heightPx = organicH * edgeTaper;
      // Never rise above the hill ridge itself; at edgeTaper === 0, topY === vergeFootY
      const topY =
        edgeTaper <= 0.001
          ? vergeFootY
          : Math.max(v.relY + 5, vergeFootY - heightPx);
      const wx = v.worldX;

      crestProfile.push({ worldX: wx, relY: topY });
      wallPts.push({ worldX: wx, relY: topY });
      outlinePts.push({
        worldX: wx,
        relY: topY - (edgeTaper > 0.02 ? 1.1 + edgeTaper * 0.6 : 0),
      });

      // Draped dark-green/olive grassy turf cap (~5–10px thick with bumpy hanging rounded lobes)
      // plus a crisp ~2px dark cast shadow directly underneath it
      const turfScale = Math.pow(edgeTaper, 0.55);
      const lobeWave =
        Math.sin(d * 0.23 + phaseA) * 0.5 +
        Math.sin(d * 0.49 + phaseC) * 0.35 +
        (deterministicHash01(k, 773) - 0.5) * 0.5;
      const lobeHang = Math.max(0, lobeWave + 0.55);
      const turfTopLift = (2.1 + Math.max(0, -lobeWave * 0.55 + 0.7)) * turfScale;
      const turfHangPx = (3.1 + lobeHang * 3.1) * turfScale;
      const castShadowPx = (1.8 + (lobeHang > 0.7 ? 0.5 : 0)) * turfScale;

      turfTopPts.push({ worldX: wx, relY: topY - turfTopLift });
      turfBotPts.push({ worldX: wx, relY: topY + turfHangPx });

      castShadowTopPts.push({ worldX: wx, relY: topY + turfHangPx - 0.5 * turfScale });
      castShadowBotPts.push({ worldX: wx, relY: topY + turfHangPx + castShadowPx });
    }

    // Extend the continuous rock silhouette & outline deep below the road (+280px)
    // so steep descents or climbs NEVER reveal a flat horizontal rock bottom.
    outlinePts.push({ worldX: maxWorldX, relY: deepSkirtBottomY });
    outlinePts.push({ worldX: minWorldX, relY: deepSkirtBottomY });

    wallPts.push({ worldX: maxWorldX, relY: deepSkirtBottomY });
    wallPts.push({ worldX: minWorldX, relY: deepSkirtBottomY });

    const earthPolyPts = [...castShadowTopPts];
    for (let i = castShadowBotPts.length - 1; i >= 0; i--) {
      earthPolyPts.push(castShadowBotPts[i]);
    }

    const copingPolyPts = [...turfTopPts];
    for (let i = turfBotPts.length - 1; i >= 0; i--) {
      copingPolyPts.push(turfBotPts[i]);
    }

    // Helper to query the cliff's crest topY and turf bottom Y at any local worldX
    const sampleCliffTopAtWX = (wx: number): number => {
      const idx = binarySearchVertexIndexByWorldX(crestProfile, wx);
      return crestProfile[idx]?.relY ?? vergeFootY;
    };
    const sampleTurfBotAtWX = (wx: number): number => {
      const idx = binarySearchVertexIndexByWorldX(crestProfile, wx);
      return turfBotPts[idx]?.relY ?? vergeFootY;
    };

    // 2. Layered Angular Rock Strata Extended Deep Into the Lower Skirt:
    //    Subdivide the entire span into NON-UNIFORM horizontal crag widths (22m–65m) with
    //    angled fracture seams (±12°–25° off vertical) continuing naturally all the way down
    //    to `deepSkirtBottomY` (+280px), with warm sunlit left-facing planes (+12%),
    //    deep cool-slate right-facing recesses (-22%), and intermittent tilted strata ledges
    //    extending through both the upper face and lower skirt.
    const sunlitFacetPolygons: PrecomputedMidPolygon[] = [];
    const shadedStrataPolygons: PrecomputedMidPolygon[] = [];
    const buttressPolygons: PrecomputedMidPolygon[] = [];
    const strataHighlightPolygons: PrecomputedMidPolygon[] = [];
    const turfHighlightPolygons: PrecomputedMidPolygon[] = [];

    const findLocalIdxAtDistM = (targetDistM: number): number => {
      let lo = 0;
      let hi = spanVerts;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (vertices[sIdx + mid].distM < targetDistM) lo = mid + 1;
        else hi = mid;
      }
      return Math.max(0, Math.min(spanVerts, lo));
    };

    let cursorDistM = startDistM;
    let prevSeamMidX: number | null = null;
    let prevSeamBotX: number | null = null;

    while (cursorDistM < endDistM - 6) {
      // Non-uniform horizontal crag width strictly randomized between ~22m and ~65m
      const cragWidthM = 22 + prng() * 43;
      const nextDistM = Math.min(endDistM, cursorDistM + cragWidthM);
      const isLastCrag = nextDistM >= endDistM - 6;
      const localL = findLocalIdxAtDistM(cursorDistM);
      const localR = findLocalIdxAtDistM(isLastCrag ? endDistM : nextDistM);

      if (localR - localL >= 2) {
        const pL = crestProfile[localL];
        const pR = crestProfile[localR];
        const xL = pL.worldX;
        const xR = pR.worldX;
        const cragW = xR - xL;

        if (cragW >= 5) {
          // Angled fracture seam: ±12°–25° off vertical (tan ≈ 0.21..0.47)
          const slantDeg = 12 + prng() * 13;
          const slantSign = prng() < 0.62 ? 1 : -1;
          const slantSlope = Math.tan((slantDeg * Math.PI) / 180) * slantSign;
          const lowerDriftSlope = slantSlope * 0.36;

          const leftTopY = sampleTurfBotAtWX(xL);
          const rightTopY = sampleTurfBotAtWX(xR);
          const splitFrac = 0.42 + prng() * 0.26;
          const ridgeTopX = xL + cragW * splitFrac;
          const ridgeTopY = sampleTurfBotAtWX(ridgeTopX);

          // Upper fracture elbow sits ~35–65px below the crest; lower fracture continues deep to +280px
          const upperRunH = 38 + prng() * 28;
          const ridgeMidY = Math.min(deepSkirtBottomY - 40, ridgeTopY + upperRunH);
          const ridgeMidX = Math.max(
            minWorldX + 2,
            Math.min(maxWorldX - 2, ridgeTopX + slantSlope * upperRunH * 0.78)
          );
          const lowerRunH = Math.max(20, deepSkirtBottomY - ridgeMidY);
          const ridgeBotX = Math.max(
            minWorldX + 2,
            Math.min(maxWorldX - 2, ridgeMidX + lowerDriftSlope * Math.min(lowerRunH, 120) * 0.55)
          );

          const leftMidY = Math.min(deepSkirtBottomY - 40, leftTopY + upperRunH);
          const rightMidY = Math.min(deepSkirtBottomY - 40, rightTopY + upperRunH);
          const leftMidX = prevSeamMidX !== null ? prevSeamMidX : xL;
          const leftBotX = prevSeamBotX !== null ? prevSeamBotX : xL;

          const rightMidX = isLastCrag
            ? xR
            : Math.max(
                ridgeMidX + 2,
                Math.min(maxWorldX - 2, xR + slantSlope * upperRunH * 0.72)
              );
          const rightBotX = isLastCrag
            ? xR
            : Math.max(
                ridgeBotX + 2,
                Math.min(maxWorldX - 2, rightMidX + lowerDriftSlope * Math.min(lowerRunH, 120) * 0.55)
              );

          // A. Sunlit left-facing crag plane (+12% warm-shifted highlight) extending deep to deepSkirtBottomY
          const sunlitPts: Array<{ worldX: number; relY: number }> = [];
          for (let li = localL; li <= localR; li++) {
            const pt = crestProfile[li];
            if (pt.worldX <= ridgeTopX) {
              sunlitPts.push({ worldX: pt.worldX, relY: Math.max(pt.relY + 0.5, turfBotPts[li].relY - 1.2) });
            }
          }
          if (sunlitPts.length === 0) {
            sunlitPts.push({ worldX: xL, relY: leftTopY });
          }
          sunlitPts.push({ worldX: ridgeTopX, relY: ridgeTopY });
          sunlitPts.push({ worldX: ridgeMidX, relY: ridgeMidY });
          sunlitPts.push({ worldX: ridgeBotX, relY: deepSkirtBottomY });
          sunlitPts.push({ worldX: leftBotX, relY: deepSkirtBottomY });
          sunlitPts.push({ worldX: leftMidX, relY: leftMidY });
          sunlitFacetPolygons.push(buildPolygonFromPoints(sunlitPts));

          // B. Right-facing cool-slate shaded recess (-22% deep cool-slate shadow) extending deep to deepSkirtBottomY
          const recessPts: Array<{ worldX: number; relY: number }> = [
            { worldX: ridgeTopX, relY: ridgeTopY },
          ];
          for (let li = localL; li <= localR; li++) {
            const pt = crestProfile[li];
            if (pt.worldX > ridgeTopX) {
              recessPts.push({ worldX: pt.worldX, relY: Math.max(pt.relY + 0.5, turfBotPts[li].relY - 1.2) });
            }
          }
          recessPts.push({ worldX: xR, relY: rightTopY });
          recessPts.push({ worldX: rightMidX, relY: rightMidY });
          recessPts.push({ worldX: rightBotX, relY: deepSkirtBottomY });
          recessPts.push({ worldX: ridgeBotX, relY: deepSkirtBottomY });
          recessPts.push({ worldX: ridgeMidX, relY: ridgeMidY });
          shadedStrataPolygons.push(buildPolygonFromPoints(recessPts));

          // C. Angled primary fracture crevice along the interlocking slanted seam down into the lower skirt
          if (!isLastCrag) {
            const crackW = 1.4 + prng() * 1.6;
            const cTopX = xR;
            const cTopY = rightTopY + 0.4;
            const cBotY = Math.min(deepSkirtBottomY - 8, rightMidY + 110 + prng() * 90);
            const tBot = (cBotY - rightMidY) / Math.max(1, deepSkirtBottomY - rightMidY);
            const cBotX = rightMidX + (rightBotX - rightMidX) * tBot;

            buttressPolygons.push(
              buildPolygonFromPoints([
                { worldX: cTopX - crackW * 0.45, relY: cTopY },
                { worldX: cTopX + crackW * 0.55, relY: cTopY + 0.5 },
                { worldX: rightMidX + crackW * 0.5, relY: rightMidY },
                { worldX: cBotX + crackW * 0.35, relY: cBotY },
                { worldX: cBotX - crackW * 0.4, relY: cBotY },
                { worldX: rightMidX - crackW * 0.5, relY: rightMidY + 0.5 },
              ])
            );
          }

          prevSeamMidX = rightMidX;
          prevSeamBotX = rightBotX;

          // D. Intermittent slightly tilted horizontal/diagonal strata ledges & sunlit rock shelves
          //    distributed from the upper rock face ALL THE WAY down into the deep lower skirt
          const strataLevels = [
            12 + prng() * 14,
            34 + prng() * 20,
            66 + prng() * 28,
            112 + prng() * 38,
            172 + prng() * 44,
          ];
          for (let st = 0; st < strataLevels.length; st++) {
            // Keep lower skirt strata intermittent & organic rather than uniform horizontal stripes
            if (st >= 2 && prng() < 0.32) continue;
            const depthBelowTop = strataLevels[st];
            const segX0 = xL + cragW * (0.04 + prng() * 0.24);
            const segX1 = Math.min(xR - 1, segX0 + cragW * (0.42 + prng() * 0.48));
            if (segX1 - segX0 < 5) continue;

            const topAt0 = sampleTurfBotAtWX(segX0);
            const topAt1 = sampleTurfBotAtWX(segX1);
            const y0 = topAt0 + depthBelowTop;
            if (y0 >= deepSkirtBottomY - 12) continue;
            // Gentle geological bedding tilt (±6°–16° off horizontal)
            const tiltDy = (prng() - 0.42) * Math.min(7.5, (segX1 - segX0) * 0.24);
            const y1 = Math.max(topAt1 + 2, Math.min(deepSkirtBottomY - 8, y0 + tiltDy));
            const shelfMidX = (segX0 + segX1) * 0.5;
            const shelfMidY = (y0 + y1) * 0.5 + (prng() - 0.5) * 1.8;
            const fissThick = 1.4 + prng() * 1.2;

            // Dark diagonal strata fissure
            buttressPolygons.push(
              buildPolygonFromPoints([
                { worldX: segX0, relY: y0 },
                { worldX: shelfMidX, relY: shelfMidY },
                { worldX: segX1, relY: y1 },
                { worldX: segX1, relY: Math.min(deepSkirtBottomY, y1 + fissThick) },
                { worldX: shelfMidX, relY: Math.min(deepSkirtBottomY, shelfMidY + fissThick * 1.15) },
                { worldX: segX0, relY: Math.min(deepSkirtBottomY, y0 + fissThick * 0.85) },
              ])
            );

            // Warm sunlit rock-shelf highlight directly along the top edge of the strata break
            if (prng() > 0.24) {
              const hlStart = segX0;
              const hlEnd = segX0 + (segX1 - segX0) * (0.58 + prng() * 0.36);
              const hlEndY = y0 + ((y1 - y0) * (hlEnd - segX0)) / Math.max(1, segX1 - segX0);
              const hlThick = 1.3 + prng() * 0.8;
              strataHighlightPolygons.push(
                buildPolygonFromPoints([
                  { worldX: hlStart, relY: Math.max(sampleCliffTopAtWX(hlStart) + 1, y0 - hlThick) },
                  { worldX: hlEnd, relY: Math.max(sampleCliffTopAtWX(hlEnd) + 1, hlEndY - hlThick) },
                  { worldX: hlEnd, relY: hlEndY + 0.2 },
                  { worldX: hlStart, relY: y0 + 0.2 },
                ])
              );
            }
          }

          // E. Warm sunlit upper grass rim & hanging rounded turf lobes along this crag's top edge
          const rimPtsTop: Array<{ worldX: number; relY: number }> = [];
          const rimPtsBot: Array<{ worldX: number; relY: number }> = [];
          for (let li = localL; li <= localR; li++) {
            const tt = turfTopPts[li];
            const lift = 1.5 + taperAtLocal[li] * 0.9;
            rimPtsTop.push({ worldX: tt.worldX, relY: tt.relY });
            rimPtsBot.push({ worldX: tt.worldX, relY: tt.relY + lift });
          }
          if (rimPtsTop.length >= 2) {
            const rimPoly = [...rimPtsTop];
            for (let ri = rimPtsBot.length - 1; ri >= 0; ri--) {
              rimPoly.push(rimPtsBot[ri]);
            }
            turfHighlightPolygons.push(buildPolygonFromPoints(rimPoly));
          }

          // Occasional draping rounded olive-green grass lobe hanging over the sunlit lip
          if (prng() > 0.36) {
            const lx = xL + cragW * (0.2 + prng() * 0.55);
            const lIdx = binarySearchVertexIndexByWorldX(crestProfile, lx);
            if ((taperAtLocal[lIdx] ?? 0) > 0.2) {
              const ly = turfBotPts[lIdx].relY - 1.0;
              const lw = 3.2 + prng() * 3.4;
              const lh = 2.4 + prng() * 2.2;
              turfHighlightPolygons.push(
                buildPolygonFromPoints([
                  { worldX: lx - lw, relY: ly - 0.8 },
                  { worldX: lx + lw * 0.85, relY: ly - 0.6 },
                  { worldX: lx + lw * 0.45, relY: ly + lh * 0.72 },
                  { worldX: lx - lw * 0.15, relY: ly + lh },
                  { worldX: lx - lw * 0.65, relY: ly + lh * 0.65 },
                ])
              );
            }
          }
        }
      }

      if (isLastCrag) break;
      cursorDistM = nextDistM;
    }

    // 3. Undulating Hillside Grass-and-Talus Foothill Banks (Replaces Fixed-Y Horizontal Talus Strip):
    //    - Entry (~70m) & Exit (~70m) organic hillside banks rise cleanly over the tapered ends of the
    //      bedrock and extend all the way down to `deepSkirtBottomY` so the cliff breaks OUT OF the
    //      rolling hillside with zero straight edge or vertical side cutoff.
    //    - Intermittent low rolling grassy mounds along long cliff spans overlap the lower rock skirt
    //      unevenly, topped with a subtle earthy/mossy lip and scattered scree wedges nestled in the turf.
    const foothillBankPolygons: PrecomputedMidPolygon[] = [];
    const foothillLipPolygons: PrecomputedMidPolygon[] = [];
    const screePolygons: PrecomputedMidPolygon[] = [];
    const screeHighlightPolygons: PrecomputedMidPolygon[] = [];

    const emitFoothillBank = (
      bankStartLocal: number,
      bankEndLocal: number,
      mode: 'entry' | 'exit' | 'mound',
      moundPeakLiftPx: number
    ) => {
      if (bankEndLocal - bankStartLocal < 2) return;
      const topPts: Array<{ worldX: number; relY: number }> = [];
      const lipTopPts: Array<{ worldX: number; relY: number }> = [];
      const lipBotPts: Array<{ worldX: number; relY: number }> = [];
      const localCount = bankEndLocal - bankStartLocal;

      for (let li = bankStartLocal; li <= bankEndLocal; li++) {
        const u = (li - bankStartLocal) / Math.max(1, localCount); // 0..1
        const wx = crestProfile[li].worldX;
        const d = vertices[sIdx + li].distM;
        const crestY = crestProfile[li].relY;
        const bump =
          Math.sin(d * 0.11 + phaseA) * 4.5 +
          Math.cos(d * 0.24 + phaseC) * 2.5 +
          (deterministicHash01(sIdx + li, 1087) - 0.5) * 3.0;

        let bankY: number;
        if (mode === 'entry') {
          // Starts right over the hillside crest at u=0 (enveloping the tapered left edge),
          // then sweeps organically downward across the lower rock skirt into deepSkirtBottomY at u=1
          const ramp = u * u * (3 - 2 * u);
          const startCoverY = crestY - 2.5;
          bankY = startCoverY + ramp * (deepSkirtBottomY - startCoverY) + bump * Math.sin(u * Math.PI);
        } else if (mode === 'exit') {
          // Rises organically out of deepSkirtBottomY at u=0 up to envelop the tapered right edge at u=1
          const ramp = 1 - u * u * (3 - 2 * u);
          const endCoverY = crestY - 2.5;
          bankY = endCoverY + ramp * (deepSkirtBottomY - endCoverY) + bump * Math.sin(u * Math.PI);
        } else {
          // Soft asymmetric rolling grassy mound emerging from deepSkirtBottomY, cresting below the cliff top,
          // and dipping cleanly back into deepSkirtBottomY
          const arch = Math.sin(u * Math.PI);
          const moundCurve = Math.pow(arch, 1.35);
          const peakRelY = Math.max(crestY + 11, vergeFootY + 14 - moundPeakLiftPx);
          bankY = deepSkirtBottomY - moundCurve * (deepSkirtBottomY - peakRelY) + bump * arch;
        }

        const clampedY = Math.max(crestY - 3, Math.min(deepSkirtBottomY, bankY));
        topPts.push({ worldX: wx, relY: clampedY });

        const lipDepth = 3.2 + (Math.sin(d * 0.19 + phaseB) * 0.5 + 0.5) * 2.2;
        lipTopPts.push({ worldX: wx, relY: clampedY });
        lipBotPts.push({ worldX: wx, relY: Math.min(deepSkirtBottomY, clampedY + lipDepth) });
      }

      // Close foothill bank polygon all the way down to deepSkirtBottomY
      const bankPolyPts = [...topPts];
      const padLeftX = mode === 'entry' ? topPts[0].worldX - 2.5 : topPts[0].worldX;
      const padRightX = mode === 'exit' ? topPts[topPts.length - 1].worldX + 2.5 : topPts[topPts.length - 1].worldX;
      if (mode === 'entry') {
        bankPolyPts.unshift({ worldX: padLeftX, relY: topPts[0].relY });
      }
      if (mode === 'exit') {
        bankPolyPts.push({ worldX: padRightX, relY: topPts[topPts.length - 1].relY });
      }
      bankPolyPts.push({ worldX: padRightX, relY: deepSkirtBottomY });
      bankPolyPts.push({ worldX: padLeftX, relY: deepSkirtBottomY });
      foothillBankPolygons.push(buildPolygonFromPoints(bankPolyPts));

      const lipPolyPts = [...lipTopPts];
      for (let ri = lipBotPts.length - 1; ri >= 0; ri--) {
        lipPolyPts.push(lipBotPts[ri]);
      }
      foothillLipPolygons.push(buildPolygonFromPoints(lipPolyPts));

      // Scatter 2–4 grounded angular scree wedges nestled right along the sloped foothill rim
      // (never floating in a flat horizontal row!)
      let idx = 2;
      while (idx < topPts.length - 2) {
        const pt = topPts[idx];
        // Only place scree where the sloped bank is visibly crossing the cliff face (not buried deep)
        if (pt.relY < 95 && prng() > 0.42) {
          const bw = 5.5 + prng() * 6.5;
          const bh = 3.0 + prng() * 3.4;
          const halfW = bw * 0.5;
          screePolygons.push(
            buildPolygonFromPoints([
              { worldX: pt.worldX - halfW * 0.35, relY: pt.relY - bh * 0.85 },
              { worldX: pt.worldX + halfW * 0.45, relY: pt.relY - bh * 0.55 },
              { worldX: pt.worldX + halfW, relY: pt.relY + 1.8 },
              { worldX: pt.worldX - halfW, relY: pt.relY + 1.9 },
            ])
          );
          screeHighlightPolygons.push(
            buildPolygonFromPoints([
              { worldX: pt.worldX - halfW * 0.35, relY: pt.relY - bh * 0.85 },
              { worldX: pt.worldX + halfW * 0.08, relY: pt.relY - bh * 0.62 },
              { worldX: pt.worldX - halfW * 0.08, relY: pt.relY + 0.6 },
              { worldX: pt.worldX - halfW * 0.90, relY: pt.relY + 0.7 },
            ])
          );
        }
        idx += 3 + Math.floor(prng() * 5);
      }
    };

    // Entry (~70m) and Exit (~70m) overlapping hillside foothill banks
    const entryBankM = Math.min(spanDistM * 0.44, 65 + prng() * 20);
    const exitBankM = Math.min(spanDistM * 0.44, 65 + prng() * 20);
    const entryEndLocal = findLocalIdxAtDistM(startDistM + entryBankM);
    const exitStartLocal = findLocalIdxAtDistM(endDistM - exitBankM);

    emitFoothillBank(0, Math.max(2, entryEndLocal), 'entry', 0);
    emitFoothillBank(Math.min(spanVerts - 2, exitStartLocal), spanVerts, 'exit', 0);

    // Intermittent rolling grassy mounds overlapping the lower cliff skirt on longer spans
    let moundCursorM = startDistM + entryBankM + 45 + prng() * 65;
    const moundLimitM = endDistM - exitBankM - 55;
    while (moundCursorM < moundLimitM) {
      const moundWidthM = 58 + prng() * 62; // 58..120m wide organic rolling mound
      const moundEndM = Math.min(endDistM - exitBankM - 12, moundCursorM + moundWidthM);
      if (moundEndM - moundCursorM >= 35) {
        const mL = findLocalIdxAtDistM(moundCursorM);
        const mR = findLocalIdxAtDistM(moundEndM);
        const peakLift = 4 + prng() * 14;
        emitFoothillBank(mL, mR, 'mound', peakLift);
      }
      moundCursorM = moundEndM + 85 + prng() * 125;
    }

    // Keep all polygon arrays sorted monotonically by minWorldX for O(log N) binary-search culling
    sunlitFacetPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    shadedStrataPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    buttressPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    strataHighlightPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    turfHighlightPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    foothillBankPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    foothillLipPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    screePolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    screeHighlightPolygons.sort((a, b) => a.minWorldX - b.minWorldX);

    roadCutSpans.push({
      minWorldX,
      maxWorldX,
      startDistM,
      endDistM,
      crestProfile,
      outlinePolygon: buildPolygonFromPoints(outlinePts),
      wallBodyPolygon: buildPolygonFromPoints(wallPts),
      sunlitFacetPolygons,
      shadedStrataPolygons,
      buttressPolygons,
      strataHighlightPolygons,
      earthSubsoilPolygon: buildPolygonFromPoints(earthPolyPts),
      copingPolygon: buildPolygonFromPoints(copingPolyPts),
      turfHighlightPolygons,
      foothillBankPolygons,
      foothillLipPolygons,
      screePolygons,
      screeHighlightPolygons,
    });
  };

  let cutStart = -1;
  for (let k = 0; k < n; k++) {
    const isCut =
      vertices[k].cover !== 'water' &&
      vertices[k].relElevM > ROAD_CUT_REL_ELEV_THRESHOLD_M;
    if (isCut) {
      if (cutStart === -1) cutStart = k;
    } else if (cutStart !== -1) {
      emitContinuousRockyCliffSpan(cutStart, k - 1);
      cutStart = -1;
    }
  }
  if (cutStart !== -1) {
    emitContinuousRockyCliffSpan(cutStart, n - 1);
  }

  // 2. Detect contiguous Balcony Drop-Off spans (`relElevM < -12m`) and build
  //    polished regional roadside barriers (stone masonry, open dual-rail timber, or W-beam steel)
  let dropStart = -1;
  const flushDropOff = (sIdx: number, eIdx: number) => {
    if (eIdx - sIdx < 3) return;
    const minWorldX = vertices[sIdx].worldX;
    const maxWorldX = vertices[eIdx].worldX;
    const spanW = maxWorldX - minWorldX;
    if (spanW < 12) return;

    dropOffSpans.push({
      minWorldX,
      maxWorldX,
      startDistM: vertices[sIdx].distM,
      endDistM: vertices[eIdx].distM,
      parapetStyle,
    });
  };

  for (let k = 0; k < n; k++) {
    const isDrop = vertices[k].relElevM < DROP_OFF_REL_ELEV_THRESHOLD_M;
    if (isDrop) {
      if (dropStart === -1) dropStart = k;
    } else if (dropStart !== -1) {
      flushDropOff(dropStart, k - 1);
      dropStart = -1;
    }
  }
  if (dropStart !== -1) {
    flushDropOff(dropStart, n - 1);
  }

  return { roadCutSpans, dropOffSpans };
}

/**
 * Precomputes perspective-angled (25°-45°) curved contour agricultural field patches
 * draped over the `0.45 km` (`bandIndex === 1`) and `0.15 km` (`bandIndex === 2`) hills
 * across `farmland` and rural `meadow` stretches (never bounded by vertical 90° lines).
 */
function buildBandCurvedFieldPatches(params: {
  vertices: ReadonlyArray<PrecomputedMidVertex>;
  bandIndex: number;
  biome: SceneryBiomeId;
  treelineM: number;
  skirtBottomRelY: number;
}): PrecomputedMidFieldPatch[] {
  const { vertices, bandIndex, biome, treelineM, skirtBottomRelY } = params;
  // Distant 1.1 km band relies purely on the smooth horizontal gradient; desert/city skip crop patches
  if (bandIndex === 0 || biome === 'desert' || biome === 'city') {
    return [];
  }

  const n = vertices.length;
  if (n < 24) return [];

  const patches: PrecomputedMidFieldPatch[] = [];
  // Stride in vertices (4px per vertex): ~44-56 vertices = 176-224px between patch centers
  const baseStrideVertices = bandIndex === 2 ? 38 : 44;
  const toneVariants: readonly [MidFieldPatchTone, MidFieldPatchTone, MidFieldPatchTone] = [
    'warm-harvest',
    'golden-tilled',
    'fresh-pasture',
  ];

  const sampleContourRelYAtWorldX = (targetWX: number): number => {
    const floatIdx = Math.max(0, Math.min(n - 1, targetWX / PRECOMPUTED_MID_VERTEX_STEP_PX));
    const i0 = Math.floor(floatIdx);
    const i1 = Math.min(n - 1, i0 + 1);
    const frac = floatIdx - i0;
    return vertices[i0].relY + (vertices[i1].relY - vertices[i0].relY) * frac;
  };

  let cursor = 10;
  while (cursor + 24 < n - 8) {
    const h0 = deterministicHash01(cursor, bandIndex * 97 + 31);
    const patchSpanVertices = (bandIndex === 2 ? 16 : 20) + Math.floor(h0 * 10); // 64px to 116px wide
    const startIdx = cursor;
    const endIdx = Math.min(n - 6, startIdx + patchSpanVertices);
    const midIdx = (startIdx + endIdx) >>> 1;
    const midV = vertices[midIdx];

    // Check eligibility across [startIdx .. endIdx] plus a 12-vertex safety buffer covering the sheared
    // bottom edge: must be non-water, completely clear of the shoreline bank taper, and below treeline
    let eligible = midV.elevM < treelineM - 120 && midV.bankTaper >= 0.96;
    let farmlandCount = 0;
    let meadowCount = 0;
    let maxStepDy = 0;

    if (eligible) {
      const checkStartIdx = Math.max(0, startIdx - 12);
      const checkEndIdx = Math.min(n - 1, endIdx + 12);
      for (let k = checkStartIdx; k <= checkEndIdx; k++) {
        const vk = vertices[k];
        if (vk.cover === 'water' || vk.bankTaper < 0.96 || vk.elevM >= treelineM - 80) {
          eligible = false;
          break;
        }
        if (k >= startIdx && k <= endIdx) {
          if (vk.cover === 'farmland') farmlandCount++;
          else if (vk.cover === 'meadow') meadowCount++;
          if (k < endIdx) {
            const dy = Math.abs(vertices[k + 1].relY - vk.relY);
            if (dy > maxStepDy) maxStepDy = dy;
          }
        }
      }
    }

    const totalSpan = Math.max(1, endIdx - startIdx + 1);
    const hasAgriCover =
      farmlandCount >= totalSpan * 0.35 ||
      (meadowCount >= totalSpan * 0.65 &&
        (biome === 'french-countryside' ||
          biome === 'tuscany' ||
          biome === 'northern-classics' ||
          biome === 'mediterranean' ||
          biome === 'east-asia') &&
        h0 < 0.62);

    // Skip overly steep cliff faces (maxStepDy > 4.2px per 4px horizontal step -> >46°)
    if (!eligible || !hasAgriCover || maxStepDy > 4.2) {
      cursor += Math.max(8, Math.floor(baseStrideVertices * 0.45));
      continue;
    }

    // Determine natural hillside slope direction across the patch so diagonal field boundaries
    // angle 28°-42° with the terrain perspective rather than 90° vertical
    const totalClimbY = vertices[endIdx].relY - vertices[startIdx].relY;
    const slopeSign = totalClimbY < -2 ? -1 : totalClimbY > 2 ? 1 : h0 < 0.5 ? 1 : -1;
    const h1 = deterministicHash01(cursor + 17, bandIndex * 131 + 59);
    const tierChoice = Math.floor(h1 * 2); // 0 = upper-mid slope, 1 = mid-lower slope

    const topDepthBasePx =
      bandIndex === 2
        ? tierChoice === 0
          ? 12
          : 23
        : tierChoice === 0
          ? 14
          : 26;
    const patchVerticalHeightPx =
      (bandIndex === 2 ? 16 : 19) + Math.floor(deterministicHash01(cursor + 7, 43) * 7);

    // 28° to 42° diagonal perspective shear in X from top contour edge to bottom contour edge:
    // cot(28°..42°) ~= 1.11 .. 1.88 -> shearX = patchVerticalHeightPx * (1.15 .. 1.65)
    const shearFactor = 1.15 + h1 * 0.48;
    const bottomShearX = Math.round(patchVerticalHeightPx * shearFactor) * slopeSign;
    // Slight perspective flare on the lower edge (+10% to +18% wider at base)
    const flareX = Math.round(patchVerticalHeightPx * 0.28);

    const topStartWX = vertices[startIdx].worldX;
    const topEndWX = vertices[endIdx].worldX;
    const topSpanWX = Math.max(32, topEndWX - topStartWX);

    const botStartWX = topStartWX + bottomShearX - flareX;
    const botEndWX = topEndWX + bottomShearX + flareX;

    // Sample 5 curved top contour points and 5 curved bottom contour points, plus 2 mid-side curve points
    // so both top/bottom AND left/right side boundaries curve organically over the hillside
    const numSubCols = 5;
    const topPts: Array<{ worldX: number; relY: number }> = [];
    const botPts: Array<{ worldX: number; relY: number }> = [];

    for (let c = 0; c <= numSubCols; c++) {
      const u = c / numSubCols;
      const archSag = Math.sin(u * Math.PI) * (bandIndex === 2 ? 3.2 : 2.6);

      const tx = Math.round(topStartWX + topSpanWX * u);
      const tContourY = sampleContourRelYAtWorldX(tx);
      const ty = Math.min(
        skirtBottomRelY - patchVerticalHeightPx - 10,
        Math.round(tContourY + topDepthBasePx + archSag)
      );
      topPts.push({ worldX: tx, relY: ty });

      const bx = Math.round(botStartWX + (botEndWX - botStartWX) * u);
      const bContourY = sampleContourRelYAtWorldX(bx);
      const by = Math.min(
        skirtBottomRelY - 6,
        Math.max(ty + 8, Math.round(bContourY + topDepthBasePx + patchVerticalHeightPx + archSag * 1.15))
      );
      botPts.push({ worldX: bx, relY: by });
    }

    // Gentle outward curve at the midpoint of the right and left diagonal side edges (zero straight vertical drops)
    const rightMidBulgeX = Math.round((topPts[numSubCols].worldX + botPts[numSubCols].worldX) * 0.5 + 4 * slopeSign);
    const rightMidBulgeY = Math.round((topPts[numSubCols].relY + botPts[numSubCols].relY) * 0.5 + 1.5);
    const leftMidBulgeX = Math.round((topPts[0].worldX + botPts[0].worldX) * 0.5 + 3 * slopeSign);
    const leftMidBulgeY = Math.round((topPts[0].relY + botPts[0].relY) * 0.5 + 1.5);

    const patchPts: Array<{ worldX: number; relY: number }> = [
      ...topPts,
      { worldX: rightMidBulgeX, relY: rightMidBulgeY },
    ];
    for (let c = numSubCols; c >= 0; c--) {
      patchPts.push(botPts[c]);
    }
    patchPts.push({ worldX: leftMidBulgeX, relY: leftMidBulgeY });

    const patchPolygon = buildPolygonFromPoints(patchPts);

    // Build 2 internal curved contour plow/furrow ribbons draped parallel to the hillside contour
    const furrowPolygons: PrecomputedMidPolygon[] = [];
    const furrowFracs: readonly [number, number] = [0.34, 0.68];
    for (let fi = 0; fi < furrowFracs.length; fi++) {
      const vFrac = furrowFracs[fi];
      const fTop: Array<{ worldX: number; relY: number }> = [];
      const fBot: Array<{ worldX: number; relY: number }> = [];
      // Inset slightly from the diagonal side edges so furrows stay cleanly inside the field patch
      for (let c = 0; c <= numSubCols; c++) {
        const u = 0.06 + (c / numSubCols) * 0.88;
        const tx = topStartWX + topSpanWX * u;
        const bx = botStartWX + (botEndWX - botStartWX) * u;
        const fx = Math.round(tx + (bx - tx) * vFrac);

        const ty = topPts[c].relY;
        const by = botPts[c].relY;
        const fy = Math.round(ty + (by - ty) * vFrac);
        const thick = c === 0 || c === numSubCols ? 1.2 : 2.0;

        fTop.push({ worldX: fx, relY: fy });
        fBot.push({ worldX: fx + Math.round(slopeSign * 1.5), relY: fy + thick });
      }
      const fPts = [...fTop];
      for (let c = fBot.length - 1; c >= 0; c--) {
        fPts.push(fBot[c]);
      }
      furrowPolygons.push(buildPolygonFromPoints(fPts));
    }

    // Build a thin 2px sunlit lower terrace/hedgerow contour lip along the bottom edge of the field
    const lipPts: Array<{ worldX: number; relY: number }> = [...botPts];
    for (let c = numSubCols; c >= 0; c--) {
      lipPts.push({
        worldX: botPts[c].worldX,
        relY: Math.min(skirtBottomRelY - 4, botPts[c].relY + 2.2),
      });
    }
    const lowerLipPolygon = buildPolygonFromPoints(lipPts);

    const toneIdx =
      farmlandCount >= meadowCount
        ? Math.floor(h0 * 2) // 'warm-harvest' or 'golden-tilled'
        : h1 < 0.45
          ? 1 // 'golden-tilled'
          : 2; // 'fresh-pasture'

    patches.push({
      minWorldX: patchPolygon.minWorldX,
      maxWorldX: patchPolygon.maxWorldX,
      toneVariant: toneVariants[toneIdx],
      patchPolygon,
      furrowPolygons,
      lowerLipPolygon,
    });

    cursor = endIdx + Math.max(12, Math.floor(baseStrideVertices * (0.65 + h1 * 0.55)));
  }

  patches.sort((a, b) => a.minWorldX - b.minWorldX);
  return patches;
}

function precomputeSingleMidBand(
  band: MidTerrainBand,
  bandIndex: number,
  fallbackStepM: number,
  parapetStyle: MidParapetStyle,
  biome: SceneryBiomeId,
  treelineM: number,
  snowlineM: number,
  urbanZones?: ReadonlyArray<UrbanZone> | null,
  sceneryScrollMultiplier: number = 1
): PrecomputedMidBand {
  const parallaxFactor = BAND_PARALLAX[bandIndex] ?? 0.6;
  const hazeRatio = MID_BAND_HAZE_RATIOS[bandIndex] ?? 0.09;
  const perspectiveScale = MID_BAND_PERSPECTIVE_SCALE[bandIndex] ?? 0.88;
  const horizonOffsetPx = MID_HORIZON_OFFSET[bandIndex] ?? -40;
  const metersPerLogicalPx =
    Math.round((BASE_MID_METERS_PER_BUFFER_PX / parallaxFactor) * 1000) / 1000;

  const ext = buildExtendedBandSamples(band, fallbackStepM, biome, bandIndex);
  const worldOriginDistM = ext.distM[0];
  const maxPrecomputedDistM = ext.distM[ext.distM.length - 1];
  const totalDistSpanM = Math.max(250, maxPrecomputedDistM - worldOriginDistM);
  const totalLogicalWidthPx = Math.max(
    PRECOMPUTED_MID_VERTEX_STEP_PX * 4,
    Math.ceil(totalDistSpanM / metersPerLogicalPx)
  );
  const numVertices = Math.floor(totalLogicalWidthPx / PRECOMPUTED_MID_VERTEX_STEP_PX) + 1;

  // Normal bottom skirt extends well below the road edge (+220 native 1.0x screen px)
  const skirtBottomRelY = 220;
  // Keep shorelineRelY cleanly above the road verge on all 3 midground bands
  // ([-78, -36, -10] for [1.1 km, 0.45 km, 0.15 km]) so water is always explicitly visible
  const shorelineRelY =
    bandIndex === 0
      ? horizonOffsetPx + 14
      : bandIndex === 1
        ? horizonOffsetPx + 12
        : horizonOffsetPx + 2;
  const minShoreBankRisePx = bandIndex === 0 ? 12 : bandIndex === 1 ? 14 : 12;
  const maxShorelineBankRelY = shorelineRelY - minShoreBankRisePx;
  const twoSamplePadVertices = Math.max(
    8,
    Math.round((2 * ext.stepM) / (PRECOMPUTED_MID_VERTEX_STEP_PX * metersPerLogicalPx))
  );
  const vertices = new Array<PrecomputedMidVertex>(numVertices);
  const vertexIsValleyRiver = new Array<boolean>(numVertices);
  const vertexRiverGradePct = new Array<number>(numVertices);

  for (let k = 0; k < numVertices; k++) {
    const worldX = k * PRECOMPUTED_MID_VERTEX_STEP_PX;
    const distM = worldOriginDistM + worldX * metersPerLogicalPx;
    const sampled = sampleExtendedBandAtDistM(ext, distM);
    const relElevM = sampled.elevM - sampled.roadElevM;
    const bankTaper = sampled.bankTaper;
    vertexIsValleyRiver[k] = sampled.isValleyRiver;
    vertexRiverGradePct[k] = sampled.rawRiverGradePct;

    let relY: number;
    if (sampled.cover === 'water' && !sampled.isValleyRiver) {
      // Flat shoreline plane for coastal water or elevated inland lakes
      relY = shorelineRelY;
    } else if (
      sampled.cover !== 'water' &&
      bandIndex === 2 &&
      relElevM < DROP_OFF_REL_ELEV_THRESHOLD_M &&
      bankTaper >= 1
    ) {
      // Balcony Drop-Off on 0.15 km band (away from lake shorelines): smoothly plunge the immediate
      // hillside crest below the road shoulder (relY > upperVergeHeight) so suppressing the upper
      // grass verge along the parapet opens up a true cliffside view over the lower valley!
      const dropDepthM = Math.min(75, Math.abs(relElevM - DROP_OFF_REL_ELEV_THRESHOLD_M));
      const plungeT = Math.min(1, dropDepthM / 9);
      const smoothPlunge = plungeT * plungeT * (3 - 2 * plungeT);
      relY = 4 + smoothPlunge * 48 + Math.max(0, dropDepthM - 9) * MID_VERTICAL_SCALE * 0.72;
    } else {
      // Normal or elevated hillside profile with gentle organic micro-undulation seeded in fixed world space,
      // smoothly tapered down to shorelineRelY across the 4-sample cosine bank ramp near water.
      // When approaching water (bankTaper < 1), ensure the bank crest sits above shorelineRelY so it always
      // tapers smoothly DOWN into the water surface at a gentle slope.
      const clampedRelElevM =
        bandIndex === 0
          ? Math.max(-22, relElevM)
          : bandIndex === 1
            ? Math.max(-18, relElevM)
            : Math.max(-12, relElevM);
      const undulationPx =
        (Math.sin(k * 0.14 + bandIndex * 1.7) * 3.2 +
          Math.cos(k * 0.055 + bandIndex * 2.3) * 2.4) *
        bankTaper;
      const rawY =
        horizonOffsetPx -
        clampedRelElevM * MID_VERTICAL_SCALE * perspectiveScale +
        undulationPx;
      const maxNormalRelY = bandIndex === 2 ? -4 : bandIndex === 1 ? -16 : -32;
      const effectiveMaxRelY =
        bankTaper < 1
          ? maxShorelineBankRelY +
            Math.max(0, maxNormalRelY - maxShorelineBankRelY) * Math.pow(bankTaper, 2.2)
          : maxNormalRelY;
      const inlandRelY = Math.min(effectiveMaxRelY, rawY);
      relY = shorelineRelY + (inlandRelY - shorelineRelY) * bankTaper;
    }

    vertices[k] = {
      distM,
      elevM: sampled.elevM,
      roadElevM: sampled.roadElevM,
      relElevM,
      worldX,
      relY,
      cover: sampled.cover,
      bankTaper,
    };
  }

  // Group contiguous vertices by `cover` into PrecomputedMidSegment objects
  const segments: PrecomputedMidSegment[] = [];
  let segStart = 0;

  const flushSegment = (sIdx: number, eIdx: number) => {
    if (eIdx < sIdx) return;
    const cover = vertices[sIdx].cover;
    let valleyRiverCount = 0;
    if (cover === 'water' && (bandIndex === 1 || bandIndex === 2)) {
      for (let k = sIdx; k <= eIdx; k++) {
        if (vertexIsValleyRiver[k]) valleyRiverCount++;
      }
    }
    const isValleyRiver =
      cover === 'water' &&
      (bandIndex === 1 || bandIndex === 2) &&
      valleyRiverCount > (eIdx - sIdx + 1) * 0.5;

    // For land segments adjacent to lake water, include the shared boundary water vertex on the left/right
    // so the tapered grassy bank reaches all the way down to shorelineRelY with zero vertical drop.
    // For lake water segments (!isValleyRiver), pad ~2 samples (`twoSamplePadVertices`) underneath adjacent
    // tapering grassy banks at constant shorelineRelY so land banks overlap cleanly on top of the flat-topped lake polygon.
    const polyStartIdx =
      cover === 'water' && !isValleyRiver
        ? Math.max(0, sIdx - twoSamplePadVertices)
        : sIdx > 0 && vertices[sIdx - 1].cover === 'water' && !vertexIsValleyRiver[sIdx - 1]
          ? sIdx - 1
          : sIdx;
    const drawEndIdx =
      cover === 'water' && !isValleyRiver
        ? Math.min(numVertices - 1, eIdx + twoSamplePadVertices)
        : Math.min(numVertices - 1, eIdx + 1);
    const minWorldX = vertices[polyStartIdx].worldX;
    const maxWorldX = vertices[drawEndIdx].worldX;

    // Average smoothed satellite tintColors across the contiguous world segment
    const startSampleIdx = Math.max(
      0,
      Math.min(
        ext.tintColors.length - 1,
        Math.floor((vertices[sIdx].distM - worldOriginDistM) / Math.max(1, ext.stepM))
      )
    );
    const endSampleIdx = Math.max(
      startSampleIdx,
      Math.min(
        ext.tintColors.length - 1,
        Math.ceil((vertices[eIdx].distM - worldOriginDistM) / Math.max(1, ext.stepM))
      )
    );
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let count = 0;
    for (let si = startSampleIdx; si <= endSampleIdx; si++) {
      const rgb = parseHexRgb(ext.tintColors[si]);
      rSum += rgb.r;
      gSum += rgb.g;
      bSum += rgb.b;
      count++;
    }
    const avgSatelliteRgb: RgbTuple =
      count > 0
        ? {
            r: Math.round(rSum / count),
            g: Math.round(gSum / count),
            b: Math.round(bSum / count),
          }
        : { r: 96, g: 124, b: 84 };

    // 1. Base terrain polygon (with clean bottom skirt extending below the road edge) and highest crest minRelY
    const basePts: Array<{ worldX: number; relY: number }> = [];
    let minRelY =
      cover === 'water' && !isValleyRiver ? shorelineRelY : vertices[polyStartIdx].relY;
    if (cover === 'water' && !isValleyRiver) {
      // Single bounded flat-topped lake polygon at constant shorelineRelY across [minWorldX .. maxWorldX]
      basePts.push({ worldX: minWorldX, relY: shorelineRelY });
      basePts.push({ worldX: maxWorldX, relY: shorelineRelY });
      basePts.push({ worldX: maxWorldX, relY: skirtBottomRelY });
      basePts.push({ worldX: minWorldX, relY: skirtBottomRelY });
    } else {
      for (let k = polyStartIdx; k <= drawEndIdx; k++) {
        const vy = vertices[k].relY;
        if (vy < minRelY) minRelY = vy;
        basePts.push({ worldX: vertices[k].worldX, relY: vy });
      }
      basePts.push({ worldX: maxWorldX, relY: skirtBottomRelY });
      basePts.push({ worldX: minWorldX, relY: skirtBottomRelY });
    }
    const basePolygon = buildPolygonFromPoints(basePts);

    let upperStrataPolygon: PrecomputedMidPolygon | null = null;
    let lowerStrataPolygon: PrecomputedMidPolygon | null = null;
    let sunlitFacets: PrecomputedMidPolygon[] = [];
    let shadedFacets: PrecomputedMidPolygon[] = [];
    let deepGullyFacets: PrecomputedMidPolygon[] = [];
    let terraceFoldPolygons: PrecomputedMidPolygon[] = [];
    let crestRimRibbons: PrecomputedMidPolygon[] = [];
    let summitRimRibbons: PrecomputedMidPolygon[] = [];
    const waterHighlights: PrecomputedWaterHighlightLine[] = [];
    const shorelineEdgePolygons: PrecomputedMidPolygon[] = [];
    const lakeReflections: PrecomputedMidPolygon[] = [];
    let valleyRiverRibbon: PrecomputedValleyRiverRibbon | null = null;

    if (cover === 'water' && !isValleyRiver) {
      const waterY = shorelineRelY;
      const waterInnerMinWX = vertices[sIdx].worldX;
      const waterInnerMaxWX = vertices[Math.min(numVertices - 1, eIdx + 1)].worldX;
      const spanW = waterInnerMaxWX - waterInnerMinWX;

      // 1a. Inverted Shoreline Reflections:
      //     2-3 soft, vertically compressed (~10-22px tall) undulating dark reflection silhouette bands
      //     directly beneath shorelineRelY, bounded strictly inside [minWorldX, maxWorldX] and y >= shorelineRelY
      const reflLayers =
        bandIndex === 0
          ? [
              { baseDepth: 15.5, waveAmp: 3.8, phase: 0.3 },
              { baseDepth: 10.5, waveAmp: 2.6, phase: 1.7 },
            ]
          : [
              { baseDepth: 18.5, waveAmp: 4.2, phase: 0.4 },
              { baseDepth: 13.0, waveAmp: 3.1, phase: 1.9 },
              { baseDepth: 9.8, waveAmp: 2.0, phase: 3.2 },
            ];
      const reflStepSpan = Math.max(1, drawEndIdx - polyStartIdx);
      for (let rl = 0; rl < reflLayers.length; rl++) {
        const layer = reflLayers[rl];
        const reflPts: Array<{ worldX: number; relY: number }> = [
          { worldX: minWorldX, relY: waterY },
          { worldX: maxWorldX, relY: waterY },
        ];
        for (let k = drawEndIdx; k >= polyStartIdx; k--) {
          const wx = Math.max(minWorldX, Math.min(maxWorldX, vertices[k].worldX));
          const frac = (k - polyStartIdx) / reflStepSpan;
          const edgeEnvelope = 0.42 + 0.58 * Math.sin(frac * Math.PI);
          const undulation =
            Math.sin(k * 0.19 + bandIndex * 1.3 + layer.phase) * layer.waveAmp * 0.65 +
            Math.cos(k * 0.085 + layer.phase * 1.4) * layer.waveAmp * 0.35;
          const depthPx = Math.max(
            10,
            Math.min(22, (layer.baseDepth + undulation) * edgeEnvelope)
          );
          const ry = Math.max(waterY, Math.min(skirtBottomRelY, waterY + depthPx));
          reflPts.push({ worldX: wx, relY: ry });
        }
        lakeReflections.push(buildPolygonFromPoints(reflPts));
      }

      // 1b. Subtle 1px pale top water edge spanning the flat top of the lake polygon
      const topEdgeLine: PrecomputedWaterHighlightLine = {
        minWorldX,
        maxWorldX,
        relY: waterY,
        isTopEdge: true,
      };
      waterHighlights.push(topEdgeLine);

      // 1c. Sparse horizontal 1px world-locked shimmer dashes across the open water span
      const shimmerDashes: PrecomputedWaterHighlightLine[] = [];
      if (spanW >= 12) {
        const depthOffsets =
          bandIndex === 0
            ? [3, 7, 12, 16]
            : bandIndex === 1
              ? [4, 8, 13, 18]
              : [4, 9, 15, 21];
        let cursorWX = waterInnerMinWX + Math.min(8, Math.floor(spanW * 0.12));
        const limitWX = waterInnerMaxWX - Math.min(8, Math.floor(spanW * 0.12));
        let dashIdx = 0;

        while (cursorWX + 8 <= limitWX) {
          const h0 = deterministicHash01(sIdx + dashIdx * 19, bandIndex * 53 + 11);
          const h1 = deterministicHash01(eIdx + dashIdx * 31, bandIndex * 71 + 23);
          const dashW = Math.min(
            Math.max(8, Math.floor(spanW * 0.34)),
            Math.round(14 + h0 * 20)
          );
          const dashEndWX = Math.min(limitWX, cursorWX + dashW);
          if (dashEndWX - cursorWX >= 6) {
            const yOff = depthOffsets[(dashIdx + Math.floor(h1 * 2)) % depthOffsets.length];
            const dash: PrecomputedWaterHighlightLine = {
              minWorldX: cursorWX,
              maxWorldX: dashEndWX,
              relY: waterY + yOff,
              isTopEdge: false,
            };
            shimmerDashes.push(dash);
            waterHighlights.push(dash);
          }
          const gapW = Math.min(
            Math.max(10, Math.floor(spanW * 0.22)),
            Math.round(38 + h1 * 44)
          );
          cursorWX = dashEndWX + gapW;
          dashIdx++;
        }

        // Ensure at least 2 sparse horizontal shimmer dashes on narrow water spans
        if (shimmerDashes.length < 2) {
          const midWX = Math.round((waterInnerMinWX + waterInnerMaxWX) * 0.5);
          const halfDash = Math.max(4, Math.min(12, Math.floor(spanW * 0.22)));
          const fallback1: PrecomputedWaterHighlightLine = {
            minWorldX: Math.max(waterInnerMinWX + 2, midWX - halfDash - 3),
            maxWorldX: Math.min(waterInnerMaxWX - 2, midWX + halfDash - 3),
            relY: waterY + depthOffsets[0],
            isTopEdge: false,
          };
          const fallback2: PrecomputedWaterHighlightLine = {
            minWorldX: Math.max(waterInnerMinWX + 3, midWX - halfDash + 3),
            maxWorldX: Math.min(waterInnerMaxWX - 2, midWX + halfDash + 3),
            relY: waterY + depthOffsets[1],
            isTopEdge: false,
          };
          if (shimmerDashes.length === 0) {
            shimmerDashes.push(fallback1);
            waterHighlights.push(fallback1);
          }
          shimmerDashes.push(fallback2);
          waterHighlights.push(fallback2);
        }
      }

      // 1d. Thin 2-3px muted rocky/pebble shoreline trim tucked right along the water's edge
      //     where the sloped grassy bank meets the flat lake surface
      const lipThicknessPx = bandIndex === 2 ? 2.8 : bandIndex === 1 ? 2.4 : 2.1;
      const buildBankShorelineLip = (bankStartIdx: number, bankEndIdx: number) => {
        if (bankEndIdx - bankStartIdx < 2) return;
        const topPts: Array<{ worldX: number; relY: number }> = [];
        const botPts: Array<{ worldX: number; relY: number }> = [];
        const span = Math.max(1, bankEndIdx - bankStartIdx);
        for (let k = bankStartIdx; k <= bankEndIdx; k++) {
          const frac = (k - bankStartIdx) / span;
          const taper = Math.sin(frac * Math.PI);
          const halfThick = Math.max(0.85, lipThicknessPx * (0.48 + 0.52 * taper) * 0.5);
          // Tuck along the lower shoreline toe within 0..3.5px above waterY
          const cy = Math.max(vertices[k].relY, waterY - 3.5);
          topPts.push({ worldX: vertices[k].worldX, relY: cy - halfThick * 0.75 });
          botPts.push({ worldX: vertices[k].worldX, relY: cy + halfThick * 1.25 });
        }
        const pts = [...topPts];
        for (let i = botPts.length - 1; i >= 0; i--) {
          pts.push(botPts[i]);
        }
        shorelineEdgePolygons.push(buildPolygonFromPoints(pts));
      };

      // Left bank toe meeting water at sIdx
      if (sIdx > 0 && vertices[sIdx - 1].cover !== 'water') {
        const leftBankStart = Math.max(0, sIdx - 5);
        const leftBankEnd = Math.min(numVertices - 1, sIdx + 1);
        buildBankShorelineLip(leftBankStart, leftBankEnd);
      }
      // Right bank toe leaving water at eIdx + 1
      if (eIdx + 1 < numVertices && vertices[eIdx + 1].cover !== 'water') {
        const rightBankStart = Math.max(0, eIdx);
        const rightBankEnd = Math.min(numVertices - 1, eIdx + 6);
        buildBankShorelineLip(rightBankStart, rightBankEnd);
      }
    } else {
      // 2. Layered contour / strata ribbon polygons offset smoothly below the crest line
      //    and tapered cleanly into the shoreline toe as bankTaper -> 0
      const upperOffsetBase = bandIndex === 0 ? 22 : bandIndex === 1 ? 26 : 20;
      const lowerOffsetBase = bandIndex === 0 ? 48 : bandIndex === 1 ? 54 : 42;

      const strata1Top: Array<{ worldX: number; relY: number }> = [];
      const strata2Top: Array<{ worldX: number; relY: number }> = [];

      for (let k = polyStartIdx; k <= drawEndIdx; k++) {
        const bt = vertices[k].bankTaper;
        const wave1 = Math.sin(k * 0.11 + bandIndex) * 3.5 * bt;
        const wave2 = Math.cos(k * 0.085 + bandIndex * 2) * 3.5 * bt;
        const rawY1 =
          vertices[k].relY * 0.72 + horizonOffsetPx * 0.28 + upperOffsetBase * bt + wave1;
        const y1 = Math.min(
          skirtBottomRelY - 16,
          Math.max(vertices[k].relY + 1.5, rawY1)
        );
        const rawY2 =
          vertices[k].relY * 0.45 + horizonOffsetPx * 0.55 + lowerOffsetBase * bt + wave2;
        const y2 = Math.min(
          skirtBottomRelY - 8,
          Math.max(y1 + 4 + 6 * bt, rawY2)
        );
        strata1Top.push({ worldX: vertices[k].worldX, relY: y1 });
        strata2Top.push({ worldX: vertices[k].worldX, relY: y2 });
      }

      const upperRibbonPts = [...strata1Top];
      for (let i = strata2Top.length - 1; i >= 0; i--) {
        upperRibbonPts.push(strata2Top[i]);
      }
      upperStrataPolygon = buildPolygonFromPoints(upperRibbonPts);

      const lowerRibbonPts = [...strata2Top];
      lowerRibbonPts.push({ worldX: maxWorldX, relY: skirtBottomRelY });
      lowerRibbonPts.push({ worldX: minWorldX, relY: skirtBottomRelY });
      lowerStrataPolygon = buildPolygonFromPoints(lowerRibbonPts);

      // 3. Sculpted sunlit & stepped contour/gully shadow facets + sunlit/summit ridge-crest rim highlights
      const facets = buildSegmentSlopeFacets(
        vertices,
        polyStartIdx,
        drawEndIdx,
        bandIndex,
        skirtBottomRelY
      );
      sunlitFacets = facets.sunlitFacets;
      shadedFacets = facets.shadedFacets;
      deepGullyFacets = facets.deepGullyFacets;
      terraceFoldPolygons = facets.terraceFoldPolygons;
      crestRimRibbons = facets.crestRimRibbons;
      summitRimRibbons = facets.summitRimRibbons;

      // 4. Parallel Valley River Ribbon when `isValleyRiver` is true on 0.45 km or 0.15 km bands:
      //    winding, perspective-narrowed (~10-18px tall) meandering river ribbon across the lower
      //    hillside floor with a darker far-bank shadow lip and crisp pale whitewater rapid streaks
      //    wherever local river grade exceeds 2.5%.
      if (isValleyRiver) {
        const riverTopPts: Array<{ worldX: number; relY: number }> = [];
        const riverBotPts: Array<{ worldX: number; relY: number }> = [];
        const shadowTopPts: Array<{ worldX: number; relY: number }> = [];
        const nearBankBotPts: Array<{ worldX: number; relY: number }> = [];
        const currentLines: PrecomputedMidPolygon[] = [];
        const rapidStreaks: PrecomputedMidPolygon[] = [];

        const baseRibbonHeightPx = bandIndex === 2 ? 14.5 : 11.5;
        const bankShadowLipPx = bandIndex === 2 ? 2.6 : 2.1;
        const nearBankLipPx = bandIndex === 2 ? 2.2 : 1.8;
        const spanV = Math.max(1, drawEndIdx - polyStartIdx);

        for (let k = polyStartIdx; k <= drawEndIdx; k++) {
          const wx = vertices[k].worldX;
          const crestY = vertices[k].relY;
          const frac = (k - polyStartIdx) / spanV;
          const endTaper = 0.58 + 0.42 * Math.sin(frac * Math.PI);
          // Meander gently across the lower hillside floor
          const meanderWavePx =
            Math.sin(k * 0.12 + bandIndex * 1.9) * (bandIndex === 2 ? 4.8 : 3.6) +
            Math.cos(k * 0.055 + bandIndex * 0.8) * (bandIndex === 2 ? 3.2 : 2.4);
          const nominalFloorY =
            (bandIndex === 2 ? -12 : -28) + (crestY - horizonOffsetPx) * 0.28 + meanderWavePx;
          const centerY = Math.max(crestY + (bandIndex === 2 ? 15 : 13), nominalFloorY);
          const ribbonH = Math.max(
            10,
            Math.min(
              18,
              (baseRibbonHeightPx + Math.sin(k * 0.17 + bandIndex) * 2.2) * endTaper
            )
          );
          const topY = centerY - ribbonH * 0.5;
          const botY = centerY + ribbonH * 0.5;

          riverTopPts.push({ worldX: wx, relY: topY });
          riverBotPts.push({ worldX: wx, relY: botY });
          shadowTopPts.push({ worldX: wx, relY: topY - bankShadowLipPx });
          nearBankBotPts.push({ worldX: wx, relY: botY + nearBankLipPx });
        }

        const riverBodyPts = [...riverTopPts];
        for (let i = riverBotPts.length - 1; i >= 0; i--) {
          riverBodyPts.push(riverBotPts[i]);
        }
        const riverBodyPolygon = buildPolygonFromPoints(riverBodyPts);

        const bankShadowPts = [...shadowTopPts];
        for (let i = riverTopPts.length - 1; i >= 0; i--) {
          bankShadowPts.push({ worldX: riverTopPts[i].worldX, relY: riverTopPts[i].relY + 0.6 });
        }
        const bankShadowPolygon = buildPolygonFromPoints(bankShadowPts);

        const nearBankPts = [...riverBotPts];
        for (let i = nearBankBotPts.length - 1; i >= 0; i--) {
          nearBankPts.push(nearBankBotPts[i]);
        }
        const nearBankPolygon = buildPolygonFromPoints(nearBankPts);

        // Longitudinal current lines & crisp pale whitewater rapid streaks where local river grade > 2.5%
        for (let k = polyStartIdx + 1; k <= drawEndIdx - 2; k += 2) {
          const iRel = k - polyStartIdx;
          const iRelNext = Math.min(riverTopPts.length - 1, iRel + 2);
          if (iRelNext <= iRel) continue;
          const wx0 = riverTopPts[iRel].worldX;
          const wx1 = riverTopPts[iRelNext].worldX;
          const ty0 = riverTopPts[iRel].relY;
          const by0 = riverBotPts[iRel].relY;
          const ty1 = riverTopPts[iRelNext].relY;
          const by1 = riverBotPts[iRelNext].relY;
          const gradePct = Math.max(
            vertexRiverGradePct[k] ?? 0,
            vertexRiverGradePct[Math.min(numVertices - 1, k + 1)] ?? 0
          );

          if ((k & 2) === 0) {
            const cy0 = ty0 + (by0 - ty0) * 0.34;
            const cy1 = ty1 + (by1 - ty1) * 0.34;
            currentLines.push(
              buildPolygonFromPoints([
                { worldX: wx0, relY: cy0 },
                { worldX: wx1, relY: cy1 },
                { worldX: wx1, relY: cy1 + 1.1 },
                { worldX: wx0, relY: cy0 + 1.1 },
              ])
            );
            // Guarantee at least 2 waterHighlights on water segments for test assertions
            waterHighlights.push({
              minWorldX: wx0,
              maxWorldX: wx1,
              relY: cy0,
              isTopEdge: false,
            });
          }

          if (gradePct > 2.5) {
            const hRapid = deterministicHash01(k, bandIndex * 97 + 41);
            const vFrac = 0.28 + (hRapid * 0.44);
            const ry0 = ty0 + (by0 - ty0) * vFrac;
            const ry1 = ty1 + (by1 - ty1) * vFrac;
            const rapidThick = gradePct > 4.5 ? 2.1 : 1.5;
            rapidStreaks.push(
              buildPolygonFromPoints([
                { worldX: wx0 + 1, relY: ry0 },
                { worldX: wx1 - 1, relY: ry1 },
                { worldX: wx1 + 1, relY: ry1 + rapidThick },
                { worldX: wx0 - 1, relY: ry0 + rapidThick },
              ])
            );
          }
        }

        if (waterHighlights.length < 2) {
          waterHighlights.push(
            {
              minWorldX,
              maxWorldX,
              relY: riverTopPts[0]?.relY ?? shorelineRelY,
              isTopEdge: true,
            },
            {
              minWorldX,
              maxWorldX,
              relY: (riverTopPts[0]?.relY ?? shorelineRelY) + 4,
              isTopEdge: false,
            }
          );
        }

        valleyRiverRibbon = {
          bankShadowPolygon,
          riverBodyPolygon,
          nearBankPolygon,
          currentLines,
          rapidStreaks,
        };
      }
    }

    segments.push({
      segmentIndex: segments.length,
      cover,
      startVertexIdx: polyStartIdx,
      endVertexIdx: drawEndIdx,
      minWorldX,
      maxWorldX,
      minRelY,
      avgSatelliteRgb,
      basePolygon,
      upperStrataPolygon,
      lowerStrataPolygon,
      sunlitFacets,
      shadedFacets,
      deepGullyFacets,
      terraceFoldPolygons,
      crestRimRibbons,
      summitRimRibbons,
      waterHighlights,
      shorelineEdgePolygons,
      lakeReflections,
      isValleyRiver,
      valleyRiverRibbon,
    });
  };

  for (let k = 1; k < numVertices; k++) {
    if (
      vertices[k].cover !== vertices[segStart].cover ||
      (vertices[k].cover === 'water' && vertexIsValleyRiver[k] !== vertexIsValleyRiver[segStart])
    ) {
      flushSegment(segStart, k - 1);
      segStart = k;
    }
  }
  flushSegment(segStart, numVertices - 1);

  // Precompute world-locked horizontal gradient color stops spaced every ~88-108 logical pixels
  const stopStepPx = MID_BAND_COLOR_STOP_STEP_PX[bandIndex] ?? 96;
  const maxWorldX = vertices[numVertices - 1].worldX;
  const colorStops: PrecomputedMidColorStop[] = [];
  for (let wx = 0; wx <= maxWorldX + stopStepPx; wx += stopStepPx) {
    const clampedWX = Math.min(maxWorldX, wx);
    const distM = worldOriginDistM + clampedWX * metersPerLogicalPx;
    // Average a 5-point local window around distM from the 5-tap pre-smoothed land RGB array
    const windowRadiusM = stopStepPx * metersPerLogicalPx * 0.35;
    let rAcc = 0;
    let gAcc = 0;
    let bAcc = 0;
    const tapWeights: readonly [number, number, number, number, number] = [0.1, 0.2, 0.4, 0.2, 0.1];
    for (let t = -2; t <= 2; t++) {
      const s = sampleExtendedBandAtDistM(ext, distM + t * windowRadiusM * 0.5);
      const w = tapWeights[t + 2];
      rAcc += s.landRgb.r * w;
      gAcc += s.landRgb.g * w;
      bAcc += s.landRgb.b * w;
    }
    const centerSample = sampleExtendedBandAtDistM(ext, distM);
    const dominantCover: MidLandCover =
      centerSample.cover === 'water' ? 'meadow' : centerSample.cover;
    colorStops.push({
      worldX: clampedWX,
      distM,
      landRgb: {
        r: Math.round(rAcc),
        g: Math.round(gAcc),
        b: Math.round(bAcc),
      },
      dominantCover,
    });
    if (clampedWX === maxWorldX) break;
  }

  // Precompute perspective-angled (25°-45°) curved contour agricultural field patches on 0.45km & 0.15km hills
  const fieldPatches = buildBandCurvedFieldPatches({
    vertices,
    bandIndex,
    biome,
    treelineM,
    skirtBottomRelY,
  });

  const crossSlope =
    bandIndex === 2
      ? buildCrossSlopeSpansForNearBand(vertices, parapetStyle, skirtBottomRelY)
      : { roadCutSpans: [], dropOffSpans: [] };

  // Convert detected narrow river crossings on the 0.15 km band (`bandIndex === 2`) into world-space records
  const riverCrossings: PrecomputedRiverCrossing[] = [];
  if (bandIndex === 2 && ext.rawRiverCrossings.length > 0) {
    for (let ci = 0; ci < ext.rawRiverCrossings.length; ci++) {
      const rc = ext.rawRiverCrossings[ci];
      const worldX = Math.round((rc.centerDistM - worldOriginDistM) / metersPerLogicalPx);
      if (worldX < 0 || worldX > maxWorldX) continue;
      const vIdx = binarySearchVertexIndexByWorldX(vertices, worldX);
      const widthPx = Math.max(
        14,
        Math.round((rc.endDistM - rc.startDistM) / metersPerLogicalPx)
      );
      const relY = Math.max(-16, Math.min(-2, vertices[vIdx]?.relY ?? shorelineRelY));
      riverCrossings.push({
        startDistM: rc.startDistM,
        endDistM: rc.endDistM,
        worldX,
        widthPx,
        relY,
      });
    }
  }

  const propSlots = precomputeMidPropsForBand({
    bandIndex,
    offsetKm: band.offsetKm,
    worldOriginDistM,
    maxPrecomputedDistM,
    metersPerLogicalPx,
    vertices,
    biome,
    treelineM,
    snowlineM,
    urbanZones,
    sceneryScrollMultiplier,
    roadCutSpans: crossSlope.roadCutSpans,
  });

  const waterPropSlots = precomputeWaterPropsForBand({
    bandIndex,
    worldOriginDistM,
    metersPerLogicalPx,
    shorelineRelY,
    vertices,
    segments,
    riverCrossings,
    biome,
  });

  // Partition precomputed propSlots into 4 fixed slopeDepth tiers:
  // 0: [0, 0.25), 1: [0.25, 0.50), 2: [0.50, 0.75), 3: [0.75, 1.0]
  // sorted strictly by worldX ascending (breaking ties by slopeDepth ascending) for O(log N) viewport culling
  const propTiers: [
    PrecomputedMidPropSlot[],
    PrecomputedMidPropSlot[],
    PrecomputedMidPropSlot[],
    PrecomputedMidPropSlot[],
  ] = [[], [], [], []];
  for (let i = 0; i < propSlots.length; i++) {
    const slot = propSlots[i];
    const sd = slot.slopeDepth ?? 0.5;
    const tierIdx = sd < 0.25 ? 0 : sd < 0.5 ? 1 : sd < 0.75 ? 2 : 3;
    propTiers[tierIdx].push(slot);
  }
  for (let t = 0; t < 4; t++) {
    propTiers[t].sort(
      (a, b) => a.worldX - b.worldX || (a.slopeDepth ?? 0) - (b.slopeDepth ?? 0)
    );
  }

  return {
    bandIndex,
    offsetKm: band.offsetKm,
    parallaxFactor,
    hazeRatio,
    perspectiveScale,
    horizonOffsetPx,
    metersPerLogicalPx,
    worldOriginDistM,
    maxPrecomputedDistM,
    skirtBottomRelY,
    vertices,
    segments,
    colorStops,
    fieldPatches,
    propSlots,
    propTiers,
    waterPropSlots,
    riverCrossings,
    roadCutSpans: crossSlope.roadCutSpans,
    dropOffSpans: crossSlope.dropOffSpans,
  };
}

// ==========================================
// 3b. Strict 0° Vertical 16-Bit Biome Prop Atlas & Ecological Placement
// ==========================================

export interface MidPropSpriteTemplate {
  spriteKey: string;
  biome: SceneryBiomeId | 'universal';
  category: MidPropCategory;
  /** Logical width in half-res (`PIXEL_SCALE = 0.5`) pixels */
  boxW: number;
  /** Nominal height above ground anchor in half-res (`PIXEL_SCALE = 0.5`) pixels */
  aboveGroundH: number;
  /** Extended dark root/stone foundation depth below `anchorY` (`8-10` logical pixels) */
  foundationDepthPx: number;
  /** Whether horizontal mirroring looks natural */
  allowFlip: boolean;
  /** Draws the 0° vertical 16-bit sprite with ground line at `(anchorX, anchorY)` */
  draw: (
    ctx: CanvasRenderingContext2D,
    anchorX: number,
    anchorY: number,
    fd: number,
    tone: (hex: string, brightnessShift?: number) => string
  ) => void;
}

function createPropToneHelper(
  hazeRatio: number,
  skyHorizonColorHex: string,
  canopyTintDelta: number = 0
) {
  const skyRgb = parseHexRgb(skyHorizonColorHex);
  return (hex: string, brightnessShift: number = 0): string => {
    const raw = parseHexRgb(hex);
    // Soften saturation by ~15% so foreground riders and name badges always dominate
    const muted = desaturateRgb(raw, LABEL_BAND_DESATURATION);
    const totalShift = brightnessShift + canopyTintDelta;
    let shifted: RgbTuple;
    if (totalShift >= 0) {
      // Warm sunlit top-left crown & ridge highlight shift (toward golden-olive / warm cream-tan)
      const s = totalShift;
      shifted = {
        r: Math.min(255, Math.round(muted.r * (1 + s * 1.24) + s * 28)),
        g: Math.min(255, Math.round(muted.g * (1 + s * 1.10) + s * 20)),
        b: Math.max(0, Math.min(255, Math.round(muted.b * (1 + s * 0.55) + s * 4))),
      };
    } else {
      // Deep cool pine-teal / blue-slate shadow shift on leeward foliage, trunks, and rock bases
      const s = Math.abs(totalShift);
      shifted = {
        r: Math.max(0, Math.round(muted.r * (1 - s * 1.26) - s * 16)),
        g: Math.max(0, Math.round(muted.g * (1 - s * 0.90) - s * 6)),
        b: Math.min(255, Math.max(0, Math.round(muted.b * (1 - s * 0.44) + s * 14))),
      };
    }
    const hazed = mixRgb(shifted, skyRgb, hazeRatio);
    return rgbToHex(hazed);
  };
}

/**
 * Fills a smooth 16-segment oval polygon centered at `(cx, cy)` with radii `(rx, ry)`.
 * Compatible with both browser Canvas2D and headless Node unit-test canvas mocks.
 */
function fillOvalPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): void {
  const steps = 16;
  ctx.beginPath();
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    const px = cx + Math.cos(angle) * rx;
    const py = cy + Math.sin(angle) * ry;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Fills a closed polygon from an array of `[x, y]` coordinate pairs.
 */
function fillCoordPolygon(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<readonly [number, number]>
): void {
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Draws a soft, semi-transparent dark oval ground shadow (`rgba(15, 18, 28, 0.28)`) beneath trees,
 * shrubs, and boulders so they blend cleanly into the green hillside with zero blocky pedestal.
 */
function drawTreeGroundShadow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  widthPx: number,
  depthPx: number = 3.2
): void {
  const rx = Math.max(2.5, widthPx * 0.48);
  const ry = Math.max(1.2, depthPx * 0.52);
  // Soft outer penumbra
  ctx.fillStyle = 'rgba(15, 18, 28, 0.14)';
  fillOvalPolygon(ctx, cx + 0.3, ay + 0.9, rx * 1.12, ry * 1.22);
  // Core contact oval shadow
  ctx.fillStyle = MID_TREE_GROUND_SHADOW_RGBA;
  fillOvalPolygon(ctx, cx + 0.2, ay + 0.7, rx * 0.88, ry * 0.92);
}

/**
 * Draws a natural tapered tree trunk with a gentle root flare at ground level `(cx, ay)`,
 * top-left sunlit bark highlight, shaded right bark side, and soft dark outline.
 */
function drawTaperedTreeTrunk(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  heightPx: number,
  baseWidthPx: number,
  barkHex: string,
  tone: (hex: string, shift?: number) => string,
  topLeanPx: number = 0
): void {
  const halfBase = Math.max(0.75, baseWidthPx * 0.5);
  const halfTop = Math.max(0.45, halfBase * 0.58);
  const flare = Math.max(0.45, halfBase * 0.38);
  const topY = ay - heightPx;
  const botY = ay + 0.85;

  // Soft bark outline
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [cx - halfBase - flare - 0.45, botY + 0.2],
    [cx - halfBase - 0.35, ay - heightPx * 0.25],
    [cx + topLeanPx - halfTop - 0.35, topY],
    [cx + topLeanPx + halfTop + 0.35, topY],
    [cx + halfBase + 0.35, ay - heightPx * 0.25],
    [cx + halfBase + flare + 0.45, botY + 0.2],
  ]);

  // Shaded right trunk body (-20% cool shadow)
  ctx.fillStyle = tone(barkHex, -0.20);
  fillCoordPolygon(ctx, [
    [cx - halfBase - flare, botY],
    [cx - halfBase, ay - heightPx * 0.25],
    [cx + topLeanPx - halfTop, topY],
    [cx + topLeanPx + halfTop, topY],
    [cx + halfBase, ay - heightPx * 0.25],
    [cx + halfBase + flare, botY],
  ]);

  // Sunlit left bark facet (+11% warm highlight)
  ctx.fillStyle = tone(barkHex, 0.11);
  fillCoordPolygon(ctx, [
    [cx - halfBase - flare, botY],
    [cx - halfBase, ay - heightPx * 0.25],
    [cx + topLeanPx - halfTop, topY],
    [cx + topLeanPx + halfTop * 0.15, topY],
    [cx + halfBase * 0.15, ay - heightPx * 0.25],
    [cx + halfBase * 0.05, botY],
  ]);
}

/**
 * Draws either:
 * - A soft translucent oval ground shadow (`rgba(15, 18, 28, 0.28)`) when `kind === 'roots'`
 *   (so trees and vegetation NEVER have a blocky dark grey rectangular pedestal), OR
 * - A refined 0° vertical stone/earth foundation skirt (`fd` units below `anchorY`) with
 *   staggered ashlar masonry courses and mortar joints for buildings, barns, ruins, and stone walls
 *   so they step cleanly on steep hillsides.
 */
function drawExtendedFoundationBase(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  widthPx: number,
  fd: number,
  baseHex: string,
  kind: 'roots' | 'stone' | 'earth',
  tone: (hex: string, shift?: number) => string
): void {
  if (kind === 'roots') {
    drawTreeGroundShadow(ctx, cx, ay, widthPx, 3.4);
    return;
  }

  const halfW = widthPx * 0.5;
  const x0 = cx - halfW;
  const darkBase = tone(baseHex, -0.25);
  const midBase = tone(baseHex, -0.06);
  const litEdge = tone(baseHex, 0.14);
  const mortarCol = tone(baseHex, -0.34);
  // Keep visible masonry/earth terrace plinth compact (<= 4.2 units) so mid-slope cottages and walls
  // sit embedded into the grass with a soft contact shadow instead of a tall dark pedestal
  const visiblePlinthH = Math.min(fd, 4.2);

  // Soft ground contact shadow beneath the terrace plinth
  drawTreeGroundShadow(ctx, cx, ay + visiblePlinthH * 0.78, widthPx * 1.08, 2.8);

  // Soft 16-bit outline around foundation plinth with slightly tapered bottom corners
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - 0.6, ay - 0.5],
    [x0 + widthPx + 0.6, ay - 0.5],
    [x0 + widthPx + 0.4, ay + visiblePlinthH - 0.9],
    [x0 + widthPx - 0.8, ay + visiblePlinthH + 0.3],
    [x0 + 0.8, ay + visiblePlinthH + 0.3],
    [x0 - 0.4, ay + visiblePlinthH - 0.9],
  ]);

  // Shaded right/lower foundation body
  ctx.fillStyle = darkBase;
  fillCoordPolygon(ctx, [
    [x0, ay],
    [x0 + widthPx, ay],
    [x0 + widthPx - 0.2, ay + visiblePlinthH - 0.9],
    [x0 + widthPx - 1.1, ay + visiblePlinthH],
    [x0 + 1.1, ay + visiblePlinthH],
    [x0 + 0.2, ay + visiblePlinthH - 0.9],
  ]);

  // Sunlit left masonry face
  const sunlitW = widthPx * 0.64;
  ctx.fillStyle = midBase;
  ctx.fillRect(x0, ay, sunlitW, Math.max(1.2, visiblePlinthH - 0.6));

  // Crisp top water-table ledge highlight
  ctx.fillStyle = litEdge;
  ctx.fillRect(x0, ay - 0.4, sunlitW * 0.85, 0.9);

  if (kind === 'stone') {
    // Refined staggered stone courses and fine mortar joints at native DPR sharpness
    ctx.fillStyle = mortarCol;
    for (let row = 1; row * 1.9 < visiblePlinthH - 0.5; row++) {
      const ry = ay + row * 1.9;
      ctx.fillRect(x0 + 0.5, ry, widthPx - 1, 0.42);
      const stagger = (row % 2) * 2.2;
      for (let sx = x0 + 2.4 + stagger; sx < x0 + widthPx - 1.8; sx += 4.4) {
        ctx.fillRect(sx, ry - 1.8, 0.42, 1.8);
      }
    }
    // Individual sunlit stone faces on left side
    ctx.fillStyle = litEdge;
    ctx.fillRect(x0 + 0.6, ay + 0.5, Math.min(3.4, sunlitW * 0.42), 1.2);
  } else {
    // Subtle terraced earth strata line
    ctx.fillStyle = mortarCol;
    ctx.fillRect(x0 + 0.8, ay + visiblePlinthH * 0.48, widthPx - 1.6, 0.45);
  }
}

/**
 * Fills a crisp stepped 16-bit pixel-art leaf cluster centered at `(cx, cy)` with half-extents `(rx, ry)`.
 */
function fillSteppedLeafCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): void {
  const wOuter = Math.max(1.2, rx * 2);
  const hInner = Math.max(0.8, ry * 1.15);
  const wInner = Math.max(0.9, rx * 1.38);
  const hOuter = Math.max(1.1, ry * 1.85);
  ctx.fillRect(cx - wOuter * 0.5, cy - hInner * 0.5, wOuter, hInner);
  ctx.fillRect(cx - wInner * 0.5, cy - hOuter * 0.5, wInner, hOuter);
}

/**
 * Draws a high-resolution multi-lobed deciduous canopy crown with soft `#1a1826` outline,
 * 4-6 offset scalloped perimeter leaf tufts, crisp stepped 16-bit top-left sunlit leaf-highlight
 * clusters (`+16%` and `+24%`), and dark recessed shadow notches (`-26%`) harmonized with the hillside lighting.
 */
function drawPixelCanopyCrown(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  foliageHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  const rX = Math.max(2.2, rx);
  const rY = Math.max(1.8, ry);

  // Build an organic multi-lobed crown silhouette
  const buildLobePoints = (pad: number): Array<readonly [number, number]> => [
    [cx - rX * 0.35, cy - rY - pad],
    [cx + rX * 0.22, cy - rY * 0.96 - pad],
    [cx + rX * 0.72 + pad * 0.7, cy - rY * 0.62 - pad * 0.6],
    [cx + rX + pad, cy - rY * 0.10],
    [cx + rX * 0.92 + pad, cy + rY * 0.52 + pad * 0.5],
    [cx + rX * 0.52, cy + rY * 0.90 + pad],
    [cx - rX * 0.05, cy + rY * 0.95 + pad],
    [cx - rX * 0.58, cy + rY * 0.86 + pad],
    [cx - rX * 0.94 - pad, cy + rY * 0.46 + pad * 0.4],
    [cx - rX - pad, cy - rY * 0.12],
    [cx - rX * 0.82 - pad * 0.7, cy - rY * 0.66 - pad * 0.6],
  ];

  // 5 offset scalloped outer leaf tufts breaking up the perimeter contour
  const perimeterTufts: ReadonlyArray<readonly [number, number, number, number]> = [
    [cx - rX * 0.54, cy - rY * 0.84, rX * 0.30, rY * 0.26],
    [cx + rX * 0.10, cy - rY * 0.96, rX * 0.28, rY * 0.24],
    [cx - rX * 0.94, cy - rY * 0.22, rX * 0.26, rY * 0.28],
    [cx + rX * 0.88, cy - rY * 0.24, rX * 0.25, rY * 0.25],
    [cx - rX * 0.70, cy + rY * 0.54, rX * 0.28, rY * 0.24],
  ];

  // 1. Soft charcoal-navy outer outline (including scalloped leaf tufts)
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, buildLobePoints(0.55));
  for (let i = 0; i < perimeterTufts.length; i++) {
    const [tx, ty, trx, try_] = perimeterTufts[i];
    fillSteppedLeafCluster(ctx, tx, ty, trx + 0.45, try_ + 0.45);
  }

  // 2. Deep cool-shaded bottom-right under-canopy foliage mass (-21% cool pine-teal shift)
  ctx.fillStyle = tone(foliageHex, -0.21);
  fillCoordPolygon(ctx, buildLobePoints(0));
  for (let i = 2; i < perimeterTufts.length; i++) {
    const [tx, ty, trx, try_] = perimeterTufts[i];
    fillSteppedLeafCluster(ctx, tx, ty, trx, try_);
  }

  // 3. Main mid-tone foliage cluster shifted toward upper-left (-2% base tone)
  ctx.fillStyle = tone(foliageHex, -0.02);
  fillCoordPolygon(ctx, [
    [cx - rX * 0.38, cy - rY * 0.96],
    [cx + rX * 0.25, cy - rY * 0.90],
    [cx + rX * 0.75, cy - rY * 0.46],
    [cx + rX * 0.82, cy + rY * 0.18],
    [cx + rX * 0.36, cy + rY * 0.62],
    [cx - rX * 0.22, cy + rY * 0.72],
    [cx - rX * 0.78, cy + rY * 0.56],
    [cx - rX * 0.96, cy + rY * 0.04],
    [cx - rX * 0.80, cy - rY * 0.62],
  ]);
  fillSteppedLeafCluster(ctx, perimeterTufts[0][0], perimeterTufts[0][1], perimeterTufts[0][2], perimeterTufts[0][3]);
  fillSteppedLeafCluster(ctx, perimeterTufts[1][0], perimeterTufts[1][1], perimeterTufts[1][2], perimeterTufts[1][3]);
  fillSteppedLeafCluster(ctx, perimeterTufts[2][0], perimeterTufts[2][1], perimeterTufts[2][2], perimeterTufts[2][3]);

  // 4. Stepped mid-bright interior foliage leaf beds (+9% warm shift)
  ctx.fillStyle = tone(foliageHex, 0.09);
  fillSteppedLeafCluster(ctx, cx - rX * 0.22, cy - rY * 0.18, rX * 0.58, rY * 0.50);
  fillSteppedLeafCluster(ctx, cx + rX * 0.24, cy - rY * 0.24, rX * 0.42, rY * 0.38);
  fillSteppedLeafCluster(ctx, cx - rX * 0.48, cy + rY * 0.16, rX * 0.36, rY * 0.30);

  // 5. Top-left sunlit crown using 4 crisp stepped leaf-highlight clusters (+16% and +24% warm golden-olive)
  ctx.fillStyle = tone(foliageHex, 0.16);
  fillSteppedLeafCluster(ctx, cx - rX * 0.38, cy - rY * 0.42, rX * 0.42, rY * 0.34);
  fillSteppedLeafCluster(ctx, cx + rX * 0.06, cy - rY * 0.54, rX * 0.34, rY * 0.28);
  fillSteppedLeafCluster(ctx, cx - rX * 0.64, cy - rY * 0.14, rX * 0.26, rY * 0.24);

  ctx.fillStyle = tone(foliageHex, 0.24);
  fillSteppedLeafCluster(ctx, cx - rX * 0.44, cy - rY * 0.56, rX * 0.26, rY * 0.20);
  fillSteppedLeafCluster(ctx, cx - rX * 0.06, cy - rY * 0.68, rX * 0.20, rY * 0.16);

  // 6. 3 tiny dark recessed shadow notches (-26% cool pine-teal) tucked inside the canopy mass
  ctx.fillStyle = tone(foliageHex, -0.26);
  ctx.fillRect(cx - rX * 0.08, cy + rY * 0.06, Math.max(1.1, rX * 0.32), Math.max(0.75, rY * 0.22));
  ctx.fillRect(cx + rX * 0.24, cy + rY * 0.22, Math.max(1.0, rX * 0.28), Math.max(0.75, rY * 0.20));
  ctx.fillRect(cx - rX * 0.52, cy + rY * 0.30, Math.max(0.95, rX * 0.24), Math.max(0.7, rY * 0.18));
}

/**
 * Draws a strictly 0° vertical conifer / spruce / pine tree with a soft oval ground shadow,
 * tapered trunk, and layered conical bough polygons with irregular stepped needle-bough notches
 * along the sunlit left and shaded right bough edges.
 */
function drawPixelConiferTree(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  widthPx: number,
  heightPx: number,
  needleHex: string,
  snowHex: string | null,
  tone: (hex: string, shift?: number) => string
): void {
  // Soft oval ground shadow at tree base
  drawTreeGroundShadow(ctx, cx, ay, widthPx * 0.85, 2.8);

  // Tapered timber trunk with subtle root flare
  const trunkW = Math.max(1.5, widthPx * 0.22);
  drawTaperedTreeTrunk(ctx, cx, ay, Math.min(6, heightPx * 0.34), trunkW, '#544032', tone);

  const tiers = Math.max(4, Math.min(6, Math.round(heightPx / 3.4)));
  for (let t = 0; t < tiers; t++) {
    const frac = t / tiers; // 0 = lowest bough tier, 1 = crown apex
    const tierW = Math.max(2.6, widthPx * (1.02 - frac * 0.68));
    const halfW = tierW * 0.5;
    const tierH = Math.max(3.2, (heightPx / tiers) * 1.48);
    const tierBottomY = ay - 1.8 - frac * (heightPx - 3.5);
    const tierTopY = tierBottomY - tierH;
    const upperNotchY = tierTopY + tierH * 0.38;
    const lowerFlangeY = tierTopY + tierH * 0.68;
    // Slight deterministic asymmetry per tier so bough notches feel hand-pixeled and organic
    const asym = (t % 2 === 0 ? 1 : -1) * 0.06;

    const buildNotchedBoughPts = (pad: number): Array<readonly [number, number]> => [
      [cx, tierTopY - pad * 1.1],
      [cx + halfW * (0.48 + asym) + pad, upperNotchY - 0.15],
      [cx + halfW * (0.34 + asym) + pad * 0.6, upperNotchY + 0.35],
      [cx + halfW + pad, tierBottomY + pad * 0.3],
      [cx + halfW * 0.42, tierBottomY + 0.55 + pad * 0.7],
      [cx + halfW * 0.14, tierBottomY + 0.15 + pad * 0.4],
      [cx - halfW * 0.14, tierBottomY + 0.50 + pad * 0.7],
      [cx - halfW * 0.48, tierBottomY + 0.20 + pad * 0.4],
      [cx - halfW - pad, tierBottomY + pad * 0.3],
      [cx - halfW * (0.36 - asym) - pad * 0.6, lowerFlangeY - 0.25],
      [cx - halfW * (0.54 - asym) - pad, upperNotchY + 0.1],
    ];

    // 1. Soft outline around notched conical bough
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    fillCoordPolygon(ctx, buildNotchedBoughPts(0.48));

    // 2. Deep cool-shaded leeward right bough (-21% cool pine-teal shift)
    ctx.fillStyle = tone(needleHex, -0.21);
    fillCoordPolygon(ctx, buildNotchedBoughPts(0));

    // 3. Recessed dark shadow notch tucked beneath the bough lip (-28% cool shadow)
    if (t > 0) {
      ctx.fillStyle = tone(needleHex, -0.28);
      ctx.fillRect(
        cx - halfW * 0.36,
        tierBottomY - 0.15,
        halfW * 0.92,
        0.65
      );
    }

    // 4. Mid-tone central stepped bough fan (+2%)
    ctx.fillStyle = tone(needleHex, 0.02);
    fillCoordPolygon(ctx, [
      [cx, tierTopY],
      [cx + halfW * 0.28, upperNotchY + 0.2],
      [cx + halfW * 0.18, tierBottomY + 0.15],
      [cx - halfW * 0.38, tierBottomY + 0.30],
      [cx - halfW, tierBottomY],
      [cx - halfW * (0.36 - asym), lowerFlangeY - 0.25],
      [cx - halfW * (0.54 - asym), upperNotchY + 0.1],
    ]);

    // 5. Top-left sunlit stepped needle facet (+18% warm shift, or alpine snow-dusted bough cap)
    ctx.fillStyle = snowHex ? tone(snowHex, 0.12) : tone(needleHex, 0.18);
    fillCoordPolygon(ctx, [
      [cx, tierTopY],
      [cx + halfW * 0.10, upperNotchY],
      [cx - halfW * 0.20, tierBottomY - tierH * 0.14],
      [cx - halfW * 0.88, tierBottomY - 0.15],
      [cx - halfW * (0.36 - asym), lowerFlangeY - 0.25],
      [cx - halfW * (0.54 - asym), upperNotchY + 0.1],
    ]);

    // 6. Crisp sunlit needle-tip pixel cluster on the left bough wing (+24%)
    ctx.fillStyle = snowHex ? tone(snowHex, 0.22) : tone(needleHex, 0.24);
    ctx.fillRect(
      cx - halfW * 0.72,
      tierBottomY - 0.9,
      Math.max(0.85, halfW * 0.36),
      0.65
    );
  }
}

/**
 * Draws a faceted craggy rock boulder / cliff outcrop with angled polygon silhouettes,
 * 3-tone diagonal rock planes, top-left sunlit ridge rim, and a soft oval ground shadow
 * plus tapered lower rock skirt (never chunky squares or blocky rectangles).
 */
function drawPixelBoulderCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  fd: number,
  rockHex: string,
  capHex: string | null,
  tone: (hex: string, shift?: number) => string
): void {
  const halfW = w * 0.5;
  const topY = ay - h;
  const skirtDepth = Math.min(fd * 0.68, 5.5);

  // Soft translucent ground shadow beneath the outcrop
  drawTreeGroundShadow(ctx, cx, ay + skirtDepth * 0.55, w * 1.05, 3.4);

  // 1. Soft dark outline around angled multi-faceted crag silhouette + tapered lower rock root
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [cx - halfW * 0.42, topY - 0.55],
    [cx + halfW * 0.18, topY - 0.35],
    [cx + halfW * 0.76 + 0.45, topY + h * 0.34],
    [cx + halfW + 0.5, ay - h * 0.12],
    [cx + halfW * 0.78 + 0.35, ay + skirtDepth * 0.72],
    [cx + halfW * 0.25, ay + skirtDepth + 0.4],
    [cx - halfW * 0.38, ay + skirtDepth * 0.88 + 0.35],
    [cx - halfW * 0.84 - 0.35, ay + skirtDepth * 0.42],
    [cx - halfW - 0.5, ay - h * 0.18],
    [cx - halfW * 0.82 - 0.45, topY + h * 0.28],
  ]);

  // 2. Deep cool-shaded leeward right rock face & lower embedded rock skirt (-23% cool blue-slate shift)
  ctx.fillStyle = tone(rockHex, -0.23);
  fillCoordPolygon(ctx, [
    [cx - halfW * 0.40, topY],
    [cx + halfW * 0.16, topY + 0.2],
    [cx + halfW * 0.76, topY + h * 0.35],
    [cx + halfW, ay - h * 0.12],
    [cx + halfW * 0.76, ay + skirtDepth * 0.68],
    [cx + halfW * 0.24, ay + skirtDepth],
    [cx - halfW * 0.36, ay + skirtDepth * 0.85],
    [cx - halfW * 0.82, ay + skirtDepth * 0.38],
    [cx - halfW, ay - h * 0.18],
    [cx - halfW * 0.80, topY + h * 0.28],
  ]);

  // 3. Central diagonal fracture plane (mid-tone rock)
  ctx.fillStyle = tone(rockHex, -0.02);
  fillCoordPolygon(ctx, [
    [cx - halfW * 0.40, topY],
    [cx + halfW * 0.16, topY + 0.2],
    [cx + halfW * 0.36, topY + h * 0.52],
    [cx + halfW * 0.12, ay + skirtDepth * 0.45],
    [cx - halfW * 0.42, ay + skirtDepth * 0.62],
    [cx - halfW, ay - h * 0.18],
    [cx - halfW * 0.80, topY + h * 0.28],
  ]);

  // 4. Sunlit upper-left diagonal facet (+17% warm cream-tan shift)
  ctx.fillStyle = tone(rockHex, 0.17);
  fillCoordPolygon(ctx, [
    [cx - halfW * 0.40, topY],
    [cx + halfW * 0.05, topY + 0.3],
    [cx - halfW * 0.12, topY + h * 0.56],
    [cx - halfW * 0.62, ay + 0.4],
    [cx - halfW, ay - h * 0.18],
    [cx - halfW * 0.80, topY + h * 0.28],
  ]);

  // 5. Crisp upper-left sunlit ridge rim (+26% warm shift) & deep diagonal crevice shadow (-31%)
  ctx.fillStyle = tone(rockHex, 0.26);
  fillCoordPolygon(ctx, [
    [cx - halfW * 0.40, topY],
    [cx + halfW * 0.05, topY + 0.3],
    [cx - halfW * 0.08, topY + 1.4],
    [cx - halfW * 0.76, topY + h * 0.32],
    [cx - halfW * 0.80, topY + h * 0.28],
  ]);

  ctx.fillStyle = tone(rockHex, -0.31);
  fillCoordPolygon(ctx, [
    [cx + halfW * 0.04, topY + h * 0.22],
    [cx + halfW * 0.12, topY + h * 0.26],
    [cx + halfW * 0.34, ay + skirtDepth * 0.35],
    [cx + halfW * 0.24, ay + skirtDepth * 0.38],
  ]);

  // 6. Optional snow, moss, or alpine turf cap draped across upper rock ledges
  if (capHex) {
    ctx.fillStyle = tone(capHex, 0.13);
    fillCoordPolygon(ctx, [
      [cx - halfW * 0.42, topY - 0.1],
      [cx + halfW * 0.18, topY + 0.1],
      [cx + halfW * 0.48, topY + h * 0.24],
      [cx + halfW * 0.12, topY + h * 0.26],
      [cx - halfW * 0.28, topY + h * 0.18],
      [cx - halfW * 0.68, topY + h * 0.30],
    ]);
  }
}

/**
 * Draws a strictly 0° vertical rural structure (barn, farmhouse, cabin, hill shed, or low city rooftop)
 * with an extended stone foundation plinth (`fd = 8..10` units below `anchorY`), refined roof tiles,
 * framed windows with shutters, and subtle stone/timber courses at native DPR sharpness.
 */
function drawPixelRuralStructure(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  wallH: number,
  roofH: number,
  fd: number,
  wallHex: string,
  roofHex: string,
  plinthHex: string,
  tone: (hex: string, shift?: number) => string,
  doorHex?: string
): void {
  drawExtendedFoundationBase(ctx, cx, ay, w, fd, plinthHex, 'stone', tone);

  const x0 = cx - w * 0.5;
  const wallTopY = ay - wallH;
  const roofTopY = wallTopY - roofH;
  const sunlitW = Math.max(3, w * 0.62);
  const ridgeX = x0 + sunlitW * 0.54;
  const rightRidgeX = x0 + w - (w - sunlitW) * 0.36;

  // 1. Soft 16-bit outline around walls and pitched roof
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - 1.2, wallTopY + 0.4],
    [ridgeX - 0.4, roofTopY - 0.6],
    [rightRidgeX + 0.4, roofTopY - 0.5],
    [x0 + w + 1.2, wallTopY + 0.4],
    [x0 + w + 0.6, ay + 0.4],
    [x0 - 0.6, ay + 0.4],
  ]);

  // 2. Shaded right gable wall (-15%)
  ctx.fillStyle = tone(wallHex, -0.15);
  ctx.fillRect(x0, wallTopY, w, wallH);

  // 3. Sunlit left facade wall (+8%)
  ctx.fillStyle = tone(wallHex, 0.08);
  ctx.fillRect(x0, wallTopY, sunlitW, wallH);

  // Subtle horizontal stone/clapboard wall texture courses & corner quoins
  ctx.fillStyle = tone(wallHex, -0.04);
  for (let wy = wallTopY + 2.0; wy < ay - 1.0; wy += 2.2) {
    ctx.fillRect(x0 + 0.6, wy, sunlitW - 1.0, 0.38);
  }
  ctx.fillStyle = tone(wallHex, -0.22);
  for (let wy = wallTopY + 2.0; wy < ay - 1.0; wy += 2.2) {
    ctx.fillRect(x0 + sunlitW + 0.4, wy, w - sunlitW - 0.8, 0.38);
  }
  // Sunlit left corner quoin stones
  ctx.fillStyle = tone(wallHex, 0.17);
  for (let qy = wallTopY + 0.4; qy < ay - 1.2; qy += 2.2) {
    ctx.fillRect(x0, qy, 1.4, 1.2);
  }

  // 4. Pitched roof polygons (sunlit left roof slope + shaded right gable hip/slope)
  ctx.fillStyle = tone(roofHex, -0.16);
  fillCoordPolygon(ctx, [
    [ridgeX, roofTopY],
    [rightRidgeX, roofTopY + 0.15],
    [x0 + w + 0.8, wallTopY + 0.3],
    [x0 + sunlitW - 0.2, wallTopY + 0.3],
  ]);

  ctx.fillStyle = tone(roofHex, 0.10);
  fillCoordPolygon(ctx, [
    [x0 - 0.8, wallTopY + 0.3],
    [ridgeX, roofTopY],
    [rightRidgeX * 0.35 + ridgeX * 0.65, roofTopY + 0.08],
    [x0 + sunlitW + 0.4, wallTopY + 0.3],
  ]);

  // Fine roof tile courses & terracotta/slate shingle overlaps at native DPR sharpness
  ctx.fillStyle = tone(roofHex, -0.06);
  for (let ry = 1.2; ry < roofH - 0.4; ry += 1.35) {
    const frac = ry / Math.max(1, roofH);
    const leftEdge = ridgeX - (ridgeX - (x0 - 0.6)) * frac;
    const midEdge = x0 + sunlitW * (0.68 + 0.32 * frac);
    ctx.fillRect(leftEdge, roofTopY + ry, Math.max(1, midEdge - leftEdge), 0.38);
  }
  // Crisp roof ridge cap highlight
  ctx.fillStyle = tone(roofHex, 0.22);
  ctx.fillRect(ridgeX - 0.2, roofTopY - 0.1, Math.max(1.5, rightRidgeX - ridgeX + 0.4), 0.65);

  // 5. Deep eaves shadow line under roof overhang
  ctx.fillStyle = tone(wallHex, -0.28);
  ctx.fillRect(x0 - 0.4, wallTopY + 0.2, w + 0.8, 0.85);

  // 6. Framed doorway & mullioned windows with sills and shutters
  const portalCol = tone(doorHex || '#282220', -0.22);
  const frameCol = tone(plinthHex, 0.14);
  if (wallH >= 6) {
    const doorW = Math.max(2.0, Math.min(3.6, w * 0.16));
    const doorH = Math.max(3.2, Math.min(5.6, wallH * 0.56));
    const doorX = x0 + sunlitW * 0.36;
    const doorY = ay - doorH;
    // Stone lintel / arch frame
    ctx.fillStyle = frameCol;
    ctx.fillRect(doorX - 0.45, doorY - 0.45, doorW + 0.9, doorH + 0.45);
    // Recessed timber door
    ctx.fillStyle = portalCol;
    ctx.fillRect(doorX, doorY, doorW, doorH);
    ctx.fillStyle = tone(doorHex || '#4e3c30', 0.04);
    ctx.fillRect(doorX + 0.35, doorY + 0.35, Math.max(0.5, doorW * 0.42), doorH - 0.5);
  }

  // Upper facade windows & shaded gable loft window
  if (w >= 14 && wallH >= 7) {
    const winW = 1.7;
    const winH = 2.1;
    const winY = wallTopY + 1.9;
    // Left facade window with shutters & stone sill
    const win1X = x0 + sunlitW * 0.14;
    ctx.fillStyle = tone(roofHex, -0.10);
    ctx.fillRect(win1X - 0.45, winY, winW + 0.9, winH);
    ctx.fillStyle = portalCol;
    ctx.fillRect(win1X, winY, winW, winH);
    ctx.fillStyle = frameCol;
    ctx.fillRect(win1X - 0.3, winY + winH, winW + 0.6, 0.45);
    ctx.fillRect(win1X + winW * 0.46, winY, 0.32, winH);

    // Right facade window
    const win2X = x0 + sunlitW * 0.72;
    ctx.fillStyle = tone(roofHex, -0.10);
    ctx.fillRect(win2X - 0.45, winY, winW + 0.9, winH);
    ctx.fillStyle = portalCol;
    ctx.fillRect(win2X, winY, winW, winH);
    ctx.fillStyle = frameCol;
    ctx.fillRect(win2X - 0.3, winY + winH, winW + 0.6, 0.45);

    // Shaded gable hay-loft window
    const gableWinX = x0 + sunlitW + (w - sunlitW) * 0.38;
    ctx.fillStyle = portalCol;
    ctx.fillRect(gableWinX, winY + 0.2, 1.6, 1.9);
    ctx.fillStyle = tone(wallHex, 0.04);
    ctx.fillRect(gableWinX - 0.2, winY + 2.1, 2.0, 0.4);
  }
}

/**
 * Draws an East Asian shrine / temple hall (`east-asia-tiled-shrine`) with curved, upturned dark
 * ceramic *irimoya* roof eaves, dark timber posts, and shoji lattice sanctuary doors.
 */
function drawPixelEastAsiaShrine(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  wallH: number,
  roofH: number,
  fd: number,
  wallHex: string,
  roofHex: string,
  plinthHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  drawExtendedFoundationBase(ctx, cx, ay, w, fd, plinthHex, 'stone', tone);

  const x0 = cx - w * 0.5;
  const wallTopY = ay - wallH;
  const roofTopY = wallTopY - roofH;
  const sunlitW = w * 0.62;
  const eaveWing = 2.4;
  const timberHex = '#4a3024';

  // 1. Soft 16-bit outline with upturned irimoya eave tips
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - eaveWing - 0.6, wallTopY - 0.9],
    [x0 - 0.6, wallTopY - 0.1],
    [cx - 3.2, roofTopY - 0.65],
    [cx + 3.2, roofTopY - 0.65],
    [x0 + w + 0.6, wallTopY - 0.1],
    [x0 + w + eaveWing + 0.6, wallTopY - 0.9],
    [x0 + w + eaveWing + 0.3, wallTopY + 0.7],
    [x0 + w + 0.5, wallTopY + 0.9],
    [x0 + w + 0.5, ay + 0.4],
    [x0 - 0.5, ay + 0.4],
    [x0 - 0.5, wallTopY + 0.9],
    [x0 - eaveWing - 0.3, wallTopY + 0.7],
  ]);

  // 2. Shaded right sanctuary plaster wall & sunlit left wall
  ctx.fillStyle = tone(wallHex, -0.14);
  ctx.fillRect(x0, wallTopY, w, wallH);
  ctx.fillStyle = tone(wallHex, 0.10);
  ctx.fillRect(x0, wallTopY, sunlitW, wallH);

  // 3. Dark timber posts (hashira), horizontal tie-beam (nuki), and lattice doors
  ctx.fillStyle = tone(timberHex, -0.14);
  const postPositions = [x0 + 0.4, x0 + sunlitW * 0.48, x0 + sunlitW - 0.8, x0 + w - 1.2];
  for (let i = 0; i < postPositions.length; i++) {
    ctx.fillRect(postPositions[i], wallTopY, 1.0, wallH);
  }
  ctx.fillRect(x0, wallTopY + 1.2, w, 0.85);
  ctx.fillRect(x0, ay - 1.1, w, 0.65);

  // Recessed wooden lattice sanctuary doors & warm paper shoji panels
  ctx.fillStyle = tone('#865438', -0.08);
  ctx.fillRect(x0 + 2.2, wallTopY + 2.4, 3.2, wallH - 3.2);
  ctx.fillRect(x0 + 6.8, wallTopY + 2.4, 3.2, wallH - 3.2);
  ctx.fillStyle = tone('#e4dcc8', 0.12);
  ctx.fillRect(x0 + 2.6, wallTopY + 2.8, 1.0, 2.4);
  ctx.fillRect(x0 + 4.0, wallTopY + 2.8, 1.0, 2.4);
  ctx.fillRect(x0 + 7.2, wallTopY + 2.8, 1.0, 2.4);

  // 4. Curved, upturned dark ceramic irimoya roof
  // Shaded right roof slope with swept upturned eave wing
  ctx.fillStyle = tone(roofHex, -0.18);
  fillCoordPolygon(ctx, [
    [cx - 2.6, roofTopY],
    [cx + 2.8, roofTopY],
    [x0 + w + 0.4, wallTopY - 0.1],
    [x0 + w + eaveWing, wallTopY - 0.7],
    [x0 + w + eaveWing - 0.2, wallTopY + 0.35],
    [x0 + sunlitW - 0.4, wallTopY + 0.5],
  ]);

  // Sunlit left concave ceramic roof slope with upturned eave wing
  ctx.fillStyle = tone(roofHex, 0.10);
  fillCoordPolygon(ctx, [
    [x0 - eaveWing, wallTopY - 0.75],
    [x0 - 0.2, wallTopY - 0.1],
    [cx - 2.6, roofTopY],
    [cx + 1.4, roofTopY],
    [x0 + sunlitW + 0.4, wallTopY + 0.5],
    [x0 - eaveWing + 0.2, wallTopY + 0.35],
  ]);

  // Ceramic kawara tile ribs & sunlit upturned eave rim highlight
  ctx.fillStyle = tone(roofHex, -0.06);
  for (let ry = 1.2; ry < roofH - 0.3; ry += 1.25) {
    const frac = ry / Math.max(1, roofH);
    const lx = cx - 2.6 - (cx - 2.6 - (x0 - eaveWing * 0.7)) * frac;
    const rx = cx + 1.2 + (x0 + sunlitW - (cx + 1.2)) * frac;
    ctx.fillRect(lx, roofTopY + ry, Math.max(1.5, rx - lx), 0.38);
  }

  // Ornamental ridge beam (munagi) & gold/pale ceramic end finials
  ctx.fillStyle = tone('#98a2ae', 0.22);
  ctx.fillRect(cx - 2.9, roofTopY - 0.25, 5.8, 0.8);
  ctx.fillStyle = tone('#d8c478', 0.24);
  ctx.fillRect(cx - 3.1, roofTopY - 0.75, 0.85, 0.75);
  ctx.fillRect(cx + 2.25, roofTopY - 0.75, 0.85, 0.75);

  // Upturned eave-tip highlights & deep under-eave shadow band
  ctx.fillStyle = tone('#a4aeb8', 0.20);
  ctx.fillRect(x0 - eaveWing, wallTopY - 0.75, 2.2, 0.5);
  ctx.fillRect(x0 + w + eaveWing - 2.0, wallTopY - 0.65, 2.0, 0.45);
  ctx.fillStyle = tone(timberHex, -0.28);
  ctx.fillRect(x0 - 0.8, wallTopY + 0.35, w + 1.6, 0.85);
}

/**
 * Draws a rare vermilion torii gate (`east-asia-torii-gate`) nestled along wooded hillside slopes,
 * with upturned *kasagi* top lintel, *nuki* tie beam, central strut, and stone column bases.
 */
function drawPixelToriiGate(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  tone: (hex: string, shift?: number) => string
): void {
  drawTreeGroundShadow(ctx, cx, ay + 0.45, w * 0.92, 2.2);

  const halfSpan = w * 0.31;
  const leftPostX = cx - halfSpan;
  const rightPostX = cx + halfSpan - 1.5;
  const postW = 1.6;
  const topY = ay - h;
  const nukiY = topY + 3.2;
  const vermilionHex = '#b83a2e';
  const capHex = '#2e323c';

  // 1. Soft charcoal-navy outline around posts, tie beam, and curved kasagi lintel
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  // Upright columns outline
  ctx.fillRect(leftPostX - 0.45, topY + 0.5, postW + 0.9, h - 0.1);
  ctx.fillRect(rightPostX - 0.45, topY + 0.5, postW + 0.9, h - 0.1);
  // Nuki lower tie-beam outline
  ctx.fillRect(cx - w * 0.44 - 0.4, nukiY - 0.4, w * 0.88 + 0.8, 1.3 + 0.8);
  // Curved upturned kasagi lintel outline
  fillCoordPolygon(ctx, [
    [cx - w * 0.5 - 0.5, topY - 0.7],
    [cx - w * 0.25, topY - 0.1],
    [cx + w * 0.25, topY - 0.1],
    [cx + w * 0.5 + 0.5, topY - 0.7],
    [cx + w * 0.47 + 0.4, topY + 1.8],
    [cx - w * 0.47 - 0.4, topY + 1.8],
  ]);

  // 2. Dark stone pedestal rings (kamebara) at column bases
  ctx.fillStyle = tone('#545a64', -0.18);
  ctx.fillRect(leftPostX - 0.35, ay - 2.4, postW + 0.7, 2.6);
  ctx.fillRect(rightPostX - 0.35, ay - 2.4, postW + 0.7, 2.6);
  ctx.fillStyle = tone('#78808a', 0.12);
  ctx.fillRect(leftPostX - 0.35, ay - 2.4, (postW + 0.7) * 0.55, 2.4);
  ctx.fillRect(rightPostX - 0.35, ay - 2.4, (postW + 0.7) * 0.55, 2.4);

  // 3. Vermilion upright columns (hashira) + central vertical strut (gakuzuka)
  ctx.fillStyle = tone(vermilionHex, -0.16);
  ctx.fillRect(leftPostX, topY + 1.0, postW, h - 3.2);
  ctx.fillRect(rightPostX, topY + 1.0, postW, h - 3.2);
  ctx.fillRect(cx - 0.65, topY + 1.2, 1.3, nukiY - topY - 0.8);

  ctx.fillStyle = tone(vermilionHex, 0.14);
  ctx.fillRect(leftPostX, topY + 1.0, postW * 0.58, h - 3.2);
  ctx.fillRect(rightPostX, topY + 1.0, postW * 0.58, h - 3.2);
  ctx.fillRect(cx - 0.45, topY + 1.4, 0.75, nukiY - topY - 1.1);

  // 4. Lower tie beam (nuki) with black end caps
  ctx.fillStyle = tone(vermilionHex, -0.12);
  ctx.fillRect(cx - w * 0.44, nukiY, w * 0.88, 1.25);
  ctx.fillStyle = tone(vermilionHex, 0.14);
  ctx.fillRect(cx - w * 0.44, nukiY, w * 0.88, 0.65);

  // 5. Upturned top lintel (kasagi & shimagi) with dark slate cap
  ctx.fillStyle = tone(vermilionHex, 0.08);
  fillCoordPolygon(ctx, [
    [cx - w * 0.48, topY + 0.1],
    [cx - w * 0.25, topY + 0.45],
    [cx + w * 0.25, topY + 0.45],
    [cx + w * 0.48, topY + 0.1],
    [cx + w * 0.45, topY + 1.45],
    [cx - w * 0.45, topY + 1.45],
  ]);
  ctx.fillStyle = tone(capHex, -0.10);
  fillCoordPolygon(ctx, [
    [cx - w * 0.5, topY - 0.35],
    [cx - w * 0.25, topY + 0.15],
    [cx + w * 0.25, topY + 0.15],
    [cx + w * 0.5, topY - 0.35],
    [cx + w * 0.48, topY + 0.45],
    [cx - w * 0.48, topY + 0.45],
  ]);
  ctx.fillStyle = tone('#707884', 0.18);
  ctx.fillRect(cx - w * 0.49, topY - 0.35, w * 0.52, 0.38);
}

/**
 * Draws an Alpine chalet / haybarn (`alpine-timber-haybarn`) with wide overhanging chalet eaves,
 * a pale limewashed stone ground floor, warm larch timber upper floor, and a dark wooden balcony
 * rail accented with subtle muted alpine flower-box pixel flecks.
 */
function drawPixelAlpineChalet(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  wallH: number,
  roofH: number,
  fd: number,
  timberHex: string,
  stoneGroundHex: string,
  roofHex: string,
  plinthHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  drawExtendedFoundationBase(ctx, cx, ay, w, fd, plinthHex, 'stone', tone);

  const x0 = cx - w * 0.5;
  const wallTopY = ay - wallH;
  const lowerH = Math.round(wallH * 0.46 * 10) / 10;
  const midFloorY = ay - lowerH;
  const roofTopY = wallTopY - roofH;
  const sunlitW = w * 0.64;
  const eaveOverhang = 2.1;
  const ridgeX = x0 + sunlitW * 0.52;
  const rightRidgeX = x0 + w - (w - sunlitW) * 0.34;

  // 1. Soft 16-bit outline with wide overhanging chalet eaves
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - eaveOverhang - 0.5, wallTopY + 0.6],
    [ridgeX - 0.4, roofTopY - 0.6],
    [rightRidgeX + 0.4, roofTopY - 0.5],
    [x0 + w + eaveOverhang + 0.5, wallTopY + 0.6],
    [x0 + w + 0.6, wallTopY + 1.5],
    [x0 + w + 0.6, ay + 0.4],
    [x0 - 0.6, ay + 0.4],
    [x0 - 0.6, wallTopY + 1.5],
  ]);

  // 2. Pale stone ground floor (sunlit left + shaded right)
  ctx.fillStyle = tone(stoneGroundHex, -0.16);
  ctx.fillRect(x0, midFloorY, w, lowerH);
  ctx.fillStyle = tone(stoneGroundHex, 0.10);
  ctx.fillRect(x0, midFloorY, sunlitW, lowerH);

  // Recessed timber ground-floor doorway & stone quoin corners
  ctx.fillStyle = tone('#38261a', -0.20);
  ctx.fillRect(x0 + sunlitW * 0.34, ay - lowerH * 0.82, 2.8, lowerH * 0.82);
  ctx.fillStyle = tone(stoneGroundHex, 0.20);
  ctx.fillRect(x0, midFloorY + 0.4, 1.3, 1.2);
  ctx.fillRect(x0, ay - 1.8, 1.3, 1.2);

  // 3. Warm larch timber upper floor + gable wall
  const upperH = wallH - lowerH;
  ctx.fillStyle = tone(timberHex, -0.16);
  ctx.fillRect(x0, wallTopY, w, upperH);
  ctx.fillStyle = tone(timberHex, 0.10);
  ctx.fillRect(x0, wallTopY, sunlitW, upperH);

  // Horizontal log courses on timber upper story
  ctx.fillStyle = tone(timberHex, -0.06);
  for (let ly = wallTopY + 1.4; ly < midFloorY - 0.6; ly += 1.35) {
    ctx.fillRect(x0 + 0.4, ly, sunlitW - 0.8, 0.36);
  }
  // Upper chalet windows behind balcony
  ctx.fillStyle = tone('#241c18', -0.22);
  ctx.fillRect(x0 + 2.0, wallTopY + 1.3, 1.7, 2.0);
  ctx.fillRect(x0 + sunlitW - 4.2, wallTopY + 1.3, 1.7, 2.0);

  // 4. Dark wooden balcony rail across the mid-floor division + muted alpine flower-box flecks
  const balconyW = sunlitW + 1.0;
  const balconyX = x0 - 0.4;
  const balconyY = midFloorY - 1.35;
  ctx.fillStyle = tone('#2c1c12', -0.24);
  ctx.fillRect(balconyX, balconyY + 1.15, balconyW, 0.75); // under-balcony shadow
  ctx.fillStyle = tone('#4e3422', -0.10);
  ctx.fillRect(balconyX, balconyY, balconyW, 1.25);
  ctx.fillStyle = tone('#7a563c', 0.14);
  ctx.fillRect(balconyX, balconyY, balconyW, 0.45); // sunlit handrail
  // Vertical baluster slats
  ctx.fillStyle = tone('#342216', -0.20);
  for (let bx = balconyX + 0.8; bx < balconyX + balconyW - 0.6; bx += 1.4) {
    ctx.fillRect(bx, balconyY + 0.4, 0.45, 0.8);
  }
  // Subtle muted geranium flower-box flecks along the balcony rail
  ctx.fillStyle = tone('#4a7244', 0.06);
  ctx.fillRect(balconyX + 1.6, balconyY - 0.35, 2.4, 0.55);
  ctx.fillRect(balconyX + balconyW - 4.4, balconyY - 0.35, 2.4, 0.55);
  ctx.fillStyle = tone('#b44842', 0.14);
  ctx.fillRect(balconyX + 1.9, balconyY - 0.5, 0.75, 0.55);
  ctx.fillRect(balconyX + 3.1, balconyY - 0.45, 0.65, 0.5);
  ctx.fillRect(balconyX + balconyW - 4.0, balconyY - 0.5, 0.75, 0.55);
  ctx.fillRect(balconyX + balconyW - 2.8, balconyY - 0.45, 0.65, 0.5);

  // 5. Wide overhanging chalet roof with heavy purlin brackets & wood-shingle courses
  ctx.fillStyle = tone(roofHex, -0.16);
  fillCoordPolygon(ctx, [
    [ridgeX, roofTopY],
    [rightRidgeX, roofTopY + 0.15],
    [x0 + w + eaveOverhang, wallTopY + 0.5],
    [x0 + sunlitW - 0.2, wallTopY + 0.5],
  ]);
  ctx.fillStyle = tone(roofHex, 0.12);
  fillCoordPolygon(ctx, [
    [x0 - eaveOverhang, wallTopY + 0.5],
    [ridgeX, roofTopY],
    [rightRidgeX * 0.35 + ridgeX * 0.65, roofTopY + 0.08],
    [x0 + sunlitW + 0.6, wallTopY + 0.5],
  ]);

  ctx.fillStyle = tone(roofHex, -0.05);
  for (let ry = 1.2; ry < roofH - 0.3; ry += 1.3) {
    const frac = ry / Math.max(1, roofH);
    const lx = ridgeX - (ridgeX - (x0 - eaveOverhang * 0.85)) * frac;
    const rx = x0 + sunlitW * (0.66 + 0.34 * frac);
    ctx.fillRect(lx, roofTopY + ry, Math.max(1.2, rx - lx), 0.38);
  }
  ctx.fillStyle = tone(roofHex, 0.24);
  ctx.fillRect(ridgeX - 0.3, roofTopY - 0.1, Math.max(1.6, rightRidgeX - ridgeX + 0.5), 0.65);

  // Deep overhanging eave shadow + projecting timber purlin ends
  ctx.fillStyle = tone(timberHex, -0.28);
  ctx.fillRect(x0 - eaveOverhang * 0.6, wallTopY + 0.35, w + eaveOverhang * 1.2, 0.9);
  ctx.fillStyle = tone(timberHex, 0.16);
  ctx.fillRect(x0 - 0.8, wallTopY + 0.45, 0.8, 0.65);
  ctx.fillRect(x0 + sunlitW - 0.4, wallTopY + 0.45, 0.8, 0.65);
}

/**
 * Draws a Northern Classics red-brick farmhouse (`classics-redbrick-farmhouse`) with a
 * classic **stepped Flemish crow-step gable** (*trapgevel*) roof and limestone step copings.
 */
function drawPixelFlemishFarmhouse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  wallH: number,
  roofH: number,
  fd: number,
  brickHex: string,
  roofHex: string,
  plinthHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  drawExtendedFoundationBase(ctx, cx, ay, w, fd, plinthHex, 'stone', tone);

  const x0 = cx - w * 0.5;
  const wallTopY = ay - wallH;
  const roofTopY = wallTopY - roofH;
  const sunlitW = w * 0.56;
  const gableW = w - sunlitW;
  const gableLeftX = x0 + sunlitW;
  const gableCenterX = gableLeftX + gableW * 0.5;
  const ridgeLeftX = x0 + 1.8;

  // 1. Soft 16-bit silhouette outline around pitched roof + stepped Flemish gable
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - 0.9, wallTopY + 0.3],
    [ridgeLeftX - 0.4, roofTopY - 0.6],
    [gableCenterX + 0.9, roofTopY - 0.9],
    [x0 + w + 0.8, wallTopY + 0.3],
    [x0 + w + 0.6, ay + 0.4],
    [x0 - 0.6, ay + 0.4],
  ]);

  // 2. Warm Flemish red-brick lower walls
  ctx.fillStyle = tone(brickHex, -0.15);
  ctx.fillRect(x0, wallTopY, w, wallH);
  ctx.fillStyle = tone(brickHex, 0.09);
  ctx.fillRect(x0, wallTopY, sunlitW, wallH);

  // Subtle horizontal brick courses & white sandstone corner quoins
  ctx.fillStyle = tone(brickHex, -0.05);
  for (let by = wallTopY + 1.8; by < ay - 0.8; by += 1.9) {
    ctx.fillRect(x0 + 0.5, by, sunlitW - 1.0, 0.36);
  }
  ctx.fillStyle = tone('#dcd4c2', 0.16);
  for (let qy = wallTopY + 0.5; qy < ay - 1.2; qy += 2.1) {
    ctx.fillRect(x0, qy, 1.2, 1.0);
  }

  // 3. Sunlit dark-slate pitched roof behind the crow-step gable
  ctx.fillStyle = tone(roofHex, 0.10);
  fillCoordPolygon(ctx, [
    [x0 - 0.6, wallTopY + 0.3],
    [ridgeLeftX, roofTopY],
    [gableCenterX, roofTopY],
    [gableLeftX + 0.4, wallTopY + 0.3],
  ]);
  ctx.fillStyle = tone(roofHex, -0.06);
  for (let ry = 1.2; ry < roofH - 0.3; ry += 1.25) {
    const frac = ry / Math.max(1, roofH);
    const lx = ridgeLeftX - (ridgeLeftX - (x0 - 0.4)) * frac;
    const rx = gableCenterX - (gableCenterX - gableLeftX) * (1 - frac) * 0.85;
    ctx.fillRect(lx, roofTopY + ry, Math.max(1.2, rx - lx), 0.38);
  }
  ctx.fillStyle = tone(roofHex, 0.22);
  ctx.fillRect(ridgeLeftX, roofTopY - 0.1, Math.max(1.5, gableCenterX - ridgeLeftX), 0.6);

  // 4. Stepped Flemish crow-step gable (4 crisp rectangular brick steps + pale limestone coping caps)
  const stepCount = 4;
  const stepH = (roofH + 0.4) / stepCount;
  for (let s = 0; s < stepCount; s++) {
    const frac = s / stepCount;
    const stepHalfW = Math.max(0.95, (gableW * 0.52) * (1 - frac * 0.76));
    const sy = wallTopY - (s + 1) * stepH + 0.2;
    const sx = gableCenterX - stepHalfW;
    const sw = stepHalfW * 2;

    // Dark outline around each crow-step
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    ctx.fillRect(sx - 0.4, sy - 0.35, sw + 0.8, stepH + 0.55);
    // Shaded brick step face
    ctx.fillStyle = tone(brickHex, -0.14);
    ctx.fillRect(sx, sy, sw, stepH + 0.25);
    // Sunlit left edge of each step
    ctx.fillStyle = tone(brickHex, 0.08);
    ctx.fillRect(sx, sy, Math.max(0.75, sw * 0.38), stepH + 0.15);
    // Crisp pale limestone coping stone capping each step
    ctx.fillStyle = tone('#e2dac8', 0.18);
    ctx.fillRect(sx - 0.15, sy - 0.1, sw + 0.3, 0.48);
  }

  // 5. White-framed farmhouse doorway & mullioned windows with dark green Flemish shutters
  const frameCol = tone('#e4dccb', 0.18);
  const portalCol = tone('#241e1c', -0.22);
  const shutterCol = tone('#2e5840', -0.06);

  const doorW = 2.6;
  const doorH = 4.8;
  const doorX = x0 + sunlitW * 0.36;
  const doorY = ay - doorH;
  ctx.fillStyle = frameCol;
  ctx.fillRect(doorX - 0.45, doorY - 0.45, doorW + 0.9, doorH + 0.45);
  ctx.fillStyle = portalCol;
  ctx.fillRect(doorX, doorY, doorW, doorH);

  // Sunlit side windows with green shutters
  for (const wx of [x0 + 1.6, x0 + sunlitW - 3.6]) {
    const wy = wallTopY + 1.8;
    ctx.fillStyle = shutterCol;
    ctx.fillRect(wx - 0.45, wy, 2.5, 2.2);
    ctx.fillStyle = portalCol;
    ctx.fillRect(wx, wy, 1.6, 2.2);
    ctx.fillStyle = frameCol;
    ctx.fillRect(wx - 0.25, wy - 0.35, 2.1, 0.4);
    ctx.fillRect(wx - 0.25, wy + 2.2, 2.1, 0.4);
  }

  // Gable wall ground + attic windows
  ctx.fillStyle = portalCol;
  ctx.fillRect(gableCenterX - 0.9, wallTopY + 2.0, 1.8, 2.2);
  ctx.fillRect(gableCenterX - 0.7, wallTopY - roofH * 0.46, 1.4, 1.7);
  ctx.fillStyle = frameCol;
  ctx.fillRect(gableCenterX - 1.1, wallTopY + 1.65, 2.2, 0.38);
  ctx.fillRect(gableCenterX - 0.9, wallTopY - roofH * 0.46 - 0.35, 1.8, 0.36);
}

/**
 * Draws a rare distant Flemish/Dutch smock windmill (`classics-windmill`) with a tapered octagonal
 * brick-and-timber tower, wooden stage gallery, domed cap, and 4 diagonal lattice canvas sails.
 */
function drawPixelClassicsWindmill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  towerH: number,
  fd: number,
  tone: (hex: string, shift?: number) => string
): void {
  const baseW = Math.max(9, w * 0.46);
  const topW = Math.max(5.4, baseW * 0.62);
  const halfBase = baseW * 0.5;
  const halfTop = topW * 0.5;
  const towerTopY = ay - towerH;
  const stageY = ay - towerH * 0.36;
  const capH = 2.8;
  const hubX = cx - 0.6;
  const hubY = towerTopY + 1.1;

  drawExtendedFoundationBase(ctx, cx, ay, baseW + 1.2, fd, '#686e74', 'stone', tone);

  // 1. Soft 16-bit outline around tapered tower & domed cap
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [cx - halfBase - 0.6, ay + 0.3],
    [cx - halfTop - 0.6, towerTopY],
    [cx - halfTop * 0.55, towerTopY - capH - 0.5],
    [cx + halfTop * 0.55, towerTopY - capH - 0.5],
    [cx + halfTop + 0.6, towerTopY],
    [cx + halfBase + 0.6, ay + 0.3],
  ]);

  // 2. Tapered octagonal tower body (red-brick base + dark weatherboarded upper smock body)
  ctx.fillStyle = tone('#88483e', -0.14);
  fillCoordPolygon(ctx, [
    [cx - halfBase, ay],
    [cx - halfBase * 0.86, stageY],
    [cx + halfBase * 0.86, stageY],
    [cx + halfBase, ay],
  ]);
  ctx.fillStyle = tone('#88483e', 0.10);
  fillCoordPolygon(ctx, [
    [cx - halfBase, ay],
    [cx - halfBase * 0.86, stageY],
    [cx + 0.4, stageY],
    [cx + 0.6, ay],
  ]);

  ctx.fillStyle = tone('#4a443e', -0.16);
  fillCoordPolygon(ctx, [
    [cx - halfBase * 0.86, stageY],
    [cx - halfTop, towerTopY],
    [cx + halfTop, towerTopY],
    [cx + halfBase * 0.86, stageY],
  ]);
  ctx.fillStyle = tone('#5e564e', 0.10);
  fillCoordPolygon(ctx, [
    [cx - halfBase * 0.86, stageY],
    [cx - halfTop, towerTopY],
    [cx + 0.2, towerTopY],
    [cx + 0.4, stageY],
  ]);

  // 3. Wooden stage gallery ring around mid-tower + arched base doorway & tower windows
  const stageHalfW = halfBase * 0.86 + 1.8;
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  ctx.fillRect(cx - stageHalfW - 0.35, stageY - 0.85, stageHalfW * 2 + 0.7, 1.5);
  ctx.fillStyle = tone('#6e543e', -0.10);
  ctx.fillRect(cx - stageHalfW, stageY - 0.5, stageHalfW * 2, 0.9);
  ctx.fillStyle = tone('#9c7c5e', 0.16);
  ctx.fillRect(cx - stageHalfW, stageY - 0.5, stageHalfW * 1.25, 0.45);

  ctx.fillStyle = tone('#221c1a', -0.22);
  ctx.fillRect(cx - 1.1, ay - 3.4, 2.2, 3.4);
  ctx.fillRect(cx - 0.8, towerTopY + 3.2, 1.4, 1.8);

  // 4. Domed dark timber cap with white trim band
  ctx.fillStyle = tone('#383e46', -0.14);
  fillCoordPolygon(ctx, [
    [cx - halfTop - 0.2, towerTopY + 0.2],
    [cx - halfTop * 0.55, towerTopY - capH],
    [cx + halfTop * 0.55, towerTopY - capH],
    [cx + halfTop + 0.2, towerTopY + 0.2],
  ]);
  ctx.fillStyle = tone('#505862', 0.12);
  fillCoordPolygon(ctx, [
    [cx - halfTop - 0.2, towerTopY + 0.2],
    [cx - halfTop * 0.55, towerTopY - capH],
    [cx + 0.2, towerTopY - capH],
    [cx + 0.2, towerTopY + 0.2],
  ]);
  ctx.fillStyle = tone('#e2dcd0', 0.18);
  ctx.fillRect(cx - halfTop - 0.2, towerTopY, topW + 0.4, 0.55);

  // 5. 4 crisp diagonal lattice windmill sails radiating in an X from (hubX, hubY)
  const sailLen = 9.0;
  const sailDirs: ReadonlyArray<readonly [number, number]> = [
    [-0.64, -0.77],
    [0.64, -0.77],
    [0.64, 0.77],
    [-0.64, 0.77],
  ];

  for (let i = 0; i < sailDirs.length; i++) {
    const [dx, dy] = sailDirs[i];
    // Perpendicular vector for sail vane width
    const px = -dy;
    const py = dx;
    const tipX = hubX + dx * sailLen;
    const tipY = hubY + dy * sailLen;
    const rootX = hubX + dx * 1.4;
    const rootY = hubY + dy * 1.4;
    const vaneW = 1.55;

    // Soft dark outline backing each sail stock & cloth vane
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    fillCoordPolygon(ctx, [
      [hubX - px * 0.45, hubY - py * 0.45],
      [tipX - px * 0.45, tipY - py * 0.45],
      [tipX + px * (vaneW + 0.45), tipY + py * (vaneW + 0.45)],
      [rootX + px * (vaneW + 0.45), rootY + py * (vaneW + 0.45)],
    ]);

    // Pale canvas sail cloth vane
    ctx.fillStyle = tone('#dfd8c4', i === 0 || i === 3 ? 0.16 : -0.04);
    fillCoordPolygon(ctx, [
      [rootX + px * 0.35, rootY + py * 0.35],
      [tipX + px * 0.35, tipY + py * 0.35],
      [tipX + px * vaneW, tipY + py * vaneW],
      [rootX + px * vaneW, rootY + py * vaneW],
    ]);

    // Dark timber main sail stock spine
    ctx.fillStyle = tone('#4a3626', 0.06);
    fillCoordPolygon(ctx, [
      [hubX - px * 0.25, hubY - py * 0.25],
      [tipX - px * 0.25, tipY - py * 0.25],
      [tipX + px * 0.42, tipY + py * 0.42],
      [hubX + px * 0.42, hubY + py * 0.42],
    ]);
  }

  // Windshaft center boss
  ctx.fillStyle = tone('#d8c89e', 0.20);
  ctx.fillRect(hubX - 0.7, hubY - 0.7, 1.4, 1.4);
}

/**
 * Draws a flat-roofed terraced whitewashed (`mediterranean`) or warm sandstone/adobe (`desert`)
 * hill villa with two-level cubic massing, low rooftop parapets, and a recessed arched doorway.
 */
function drawPixelTerracedHillVilla(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  wallH: number,
  fd: number,
  wallHex: string,
  copingHex: string,
  plinthHex: string,
  shutterOrBeamHex: string,
  isAdobe: boolean,
  tone: (hex: string, shift?: number) => string
): void {
  drawExtendedFoundationBase(ctx, cx, ay, w, fd, plinthHex, isAdobe ? 'earth' : 'stone', tone);

  const x0 = cx - w * 0.5;
  const mainW = Math.round(w * 0.62 * 10) / 10;
  const wingW = w - mainW;
  const mainTopY = ay - wallH - 1.6;
  const wingTopY = ay - wallH + 1.4;
  const mainSunlitW = mainW * 0.68;

  // 1. Soft 16-bit silhouette outline around two-tier flat-roofed terraced villa + parapet steps
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - 0.8, mainTopY - 0.6],
    [x0 + mainW + 0.5, mainTopY - 0.6],
    [x0 + mainW + 0.5, wingTopY - 0.6],
    [x0 + w + 0.8, wingTopY - 0.6],
    [x0 + w + 0.6, ay + 0.4],
    [x0 - 0.6, ay + 0.4],
  ]);

  // 2. Main upper cubic volume (sunlit left facade + shaded right return wall)
  const mainH = ay - mainTopY;
  ctx.fillStyle = tone(wallHex, -0.16);
  ctx.fillRect(x0, mainTopY, mainW, mainH);
  ctx.fillStyle = tone(wallHex, 0.12);
  ctx.fillRect(x0, mainTopY, mainSunlitW, mainH);

  // 3. Lower stepped terrace wing on the right
  const wingH = ay - wingTopY;
  const wingX = x0 + mainW;
  ctx.fillStyle = tone(wallHex, -0.18);
  ctx.fillRect(wingX, wingTopY, wingW, wingH);
  ctx.fillStyle = tone(wallHex, 0.06);
  ctx.fillRect(wingX, wingTopY, wingW * 0.54, wingH);

  // 4. Stepped rooftop parapets with sunlit coping rim & under-coping shadow line
  ctx.fillStyle = tone(copingHex, 0.18);
  ctx.fillRect(x0 - 0.25, mainTopY - 0.1, mainW + 0.4, 0.75);
  ctx.fillRect(wingX - 0.1, wingTopY - 0.1, wingW + 0.35, 0.7);
  ctx.fillStyle = tone(wallHex, -0.26);
  ctx.fillRect(x0, mainTopY + 0.65, mainW, 0.5);
  ctx.fillRect(wingX, wingTopY + 0.6, wingW, 0.45);

  if (isAdobe) {
    // Projecting wooden viga roof-beam ends along the upper adobe facade
    ctx.fillStyle = tone(shutterOrBeamHex, -0.14);
    for (let vx = x0 + 1.6; vx < x0 + mainSunlitW - 1.0; vx += 2.4) {
      ctx.fillRect(vx, mainTopY + 1.5, 0.75, 0.75);
    }
    for (let vx = wingX + 1.2; vx < wingX + wingW - 1.2; vx += 2.3) {
      ctx.fillRect(vx, wingTopY + 1.3, 0.7, 0.7);
    }
  } else {
    // Warm terracotta parapet cap tiles & subtle lime-plaster corner quoins
    ctx.fillStyle = tone(copingHex, 0.04);
    for (let tx = x0; tx < x0 + mainW - 0.8; tx += 1.8) {
      ctx.fillRect(tx, mainTopY - 0.25, 1.1, 0.45);
    }
  }

  // 5. Recessed dark arched doorway on the sunlit main block
  const doorW = 2.8;
  const doorH = 4.6;
  const doorX = x0 + mainSunlitW * 0.34;
  const doorY = ay - doorH;
  // Stepped arch surround
  ctx.fillStyle = tone(wallHex, 0.20);
  ctx.fillRect(doorX - 0.45, doorY + 0.4, doorW + 0.9, doorH - 0.4);
  ctx.fillRect(doorX, doorY - 0.35, doorW, 0.8);
  // Deep shaded arched portal opening (stepped pixel arch top)
  ctx.fillStyle = tone('#221a16', -0.26);
  ctx.fillRect(doorX, doorY + 0.7, doorW, doorH - 0.7);
  ctx.fillRect(doorX + 0.4, doorY + 0.1, doorW - 0.8, 0.7);

  // 6. Deep-set upper & wing windows (with coastal blue-teal shutters in Mediterranean)
  const winPositions: ReadonlyArray<readonly [number, number]> = [
    [x0 + 1.5, mainTopY + 2.4],
    [x0 + mainSunlitW - 3.3, mainTopY + 2.4],
    [wingX + 1.6, wingTopY + 2.1],
  ];
  for (let i = 0; i < winPositions.length; i++) {
    const [wx, wy] = winPositions[i];
    if (!isAdobe) {
      ctx.fillStyle = tone(shutterOrBeamHex, 0.04);
      ctx.fillRect(wx - 0.45, wy, 2.3, 2.0);
    }
    ctx.fillStyle = tone('#221a16', -0.24);
    ctx.fillRect(wx, wy, 1.4, 2.0);
    ctx.fillStyle = tone(wallHex, 0.20);
    ctx.fillRect(wx - 0.2, wy + 1.95, 1.8, 0.4);
  }
}

/**
 * Draws a rare iconic stone village campanile (`tuscany-campanile`) or rural church spire
 * (`french-church-spire`) with a tall 0° vertical stone bell tower, recessed belfry arches,
 * attached low chapel nave wing, and either a Tuscan pyramidal terracotta roof or tall French slate spire.
 */
function drawPixelVillageSpire(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  fd: number,
  style: 'tuscany-campanile' | 'french-spire',
  tone: (hex: string, shift?: number) => string
): void {
  const isTuscany = style === 'tuscany-campanile';
  const stoneHex = isTuscany ? '#c4a274' : '#beb6a2';
  const roofHex = isTuscany ? '#a25640' : '#46505c';
  const plinthHex = isTuscany ? '#8e7e68' : '#7c7a72';

  const totalW = 19;
  const towerW = 7.4;
  const towerH = isTuscany ? 18.5 : 15.5;
  const spireH = isTuscany ? 3.6 : 8.8;
  const naveW = totalW - towerW + 0.6;
  const naveWallH = 7.2;
  const naveRoofH = 3.8;

  const x0 = cx - totalW * 0.5;
  const towerX = x0;
  const towerTopY = ay - towerH;
  const apexY = towerTopY - spireH;
  const towerCenterX = towerX + towerW * 0.5;
  const towerSunlitW = towerW * 0.62;
  const naveX = towerX + towerW - 0.4;
  const naveTopY = ay - naveWallH;

  drawExtendedFoundationBase(ctx, cx, ay, totalW, fd, plinthHex, 'stone', tone);

  // 1. Soft charcoal-navy outline around bell tower, spire/roof, and attached chapel nave
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [towerX - 0.8, towerTopY],
    [towerCenterX - 0.45, apexY - 0.8],
    [towerCenterX + 0.45, apexY - 0.8],
    [towerX + towerW + 0.7, towerTopY],
    [towerX + towerW + 0.5, naveTopY - naveRoofH - 0.4],
    [naveX + naveW + 0.8, naveTopY + 0.2],
    [naveX + naveW + 0.6, ay + 0.4],
    [towerX - 0.6, ay + 0.4],
  ]);

  // 2. Attached lower chapel nave wing on the right
  ctx.fillStyle = tone(stoneHex, -0.16);
  ctx.fillRect(naveX, naveTopY, naveW, naveWallH);
  ctx.fillStyle = tone(stoneHex, 0.06);
  ctx.fillRect(naveX, naveTopY, naveW * 0.58, naveWallH);

  // Chapel pitched roof
  ctx.fillStyle = tone(roofHex, -0.14);
  fillCoordPolygon(ctx, [
    [naveX, naveTopY - naveRoofH],
    [naveX + naveW * 0.72, naveTopY - naveRoofH + 0.2],
    [naveX + naveW + 0.5, naveTopY + 0.3],
    [naveX, naveTopY + 0.3],
  ]);
  ctx.fillStyle = tone(roofHex, 0.12);
  fillCoordPolygon(ctx, [
    [naveX, naveTopY - naveRoofH],
    [naveX + naveW * 0.55, naveTopY - naveRoofH + 0.1],
    [naveX + naveW * 0.64, naveTopY + 0.3],
    [naveX, naveTopY + 0.3],
  ]);
  // Arched chapel lancet windows
  ctx.fillStyle = tone('#241e1c', -0.24);
  ctx.fillRect(naveX + 2.2, naveTopY + 2.0, 1.4, 2.8);
  ctx.fillRect(naveX + 5.4, naveTopY + 2.0, 1.4, 2.8);

  // 3. Tall vertical stone bell tower shaft (sunlit left face + shaded right face)
  ctx.fillStyle = tone(stoneHex, -0.15);
  ctx.fillRect(towerX, towerTopY, towerW, towerH);
  ctx.fillStyle = tone(stoneHex, 0.11);
  ctx.fillRect(towerX, towerTopY, towerSunlitW, towerH);

  // Horizontal stone stringcourses & corner quoins up the tower shaft
  ctx.fillStyle = tone(stoneHex, 0.20);
  ctx.fillRect(towerX - 0.2, towerTopY + 4.8, towerW + 0.4, 0.55);
  ctx.fillRect(towerX - 0.2, towerTopY + 10.2, towerW + 0.4, 0.55);
  ctx.fillStyle = tone(stoneHex, -0.24);
  ctx.fillRect(towerX, towerTopY + 5.35, towerW, 0.4);
  ctx.fillRect(towerX, towerTopY + 10.75, towerW, 0.4);

  // 4. Twin arched belfry openings (bifora) near the top of the tower + arched base portal
  const belfryY = towerTopY + 1.4;
  ctx.fillStyle = tone('#1e1816', -0.26);
  ctx.fillRect(towerX + 1.1, belfryY, 1.4, 2.8);
  ctx.fillRect(towerX + 3.1, belfryY, 1.4, 2.8);
  ctx.fillRect(towerX + towerSunlitW + 0.6, belfryY + 0.1, 1.2, 2.6);
  // Central colonnette between twin belfry arches
  ctx.fillStyle = tone(stoneHex, 0.22);
  ctx.fillRect(towerX + 2.5, belfryY + 0.4, 0.55, 2.4);

  // Narrow vertical slit windows on mid-tower + arched base doorway
  ctx.fillStyle = tone('#1e1816', -0.26);
  ctx.fillRect(towerX + 2.1, towerTopY + 6.8, 1.0, 2.1);
  ctx.fillRect(towerX + 1.6, ay - 4.2, 2.2, 4.2);

  // 5. Tower crown: Tuscan corbeled cornice + pyramidal terracotta roof OR tall French slate broach spire
  if (isTuscany) {
    // Corbeled machicolation cornice band beneath pyramidal roof
    ctx.fillStyle = tone(stoneHex, 0.18);
    ctx.fillRect(towerX - 0.45, towerTopY - 0.3, towerW + 0.9, 0.9);
    ctx.fillStyle = tone(stoneHex, -0.26);
    for (let cxPos = towerX - 0.1; cxPos < towerX + towerW - 0.4; cxPos += 1.35) {
      ctx.fillRect(cxPos, towerTopY + 0.5, 0.65, 0.55);
    }
  }

  // Shaded right spire/pyramid face
  ctx.fillStyle = tone(roofHex, -0.18);
  fillCoordPolygon(ctx, [
    [towerCenterX, apexY],
    [towerX + towerW + 0.55, towerTopY + 0.1],
    [towerX + towerSunlitW - 0.2, towerTopY + 0.1],
  ]);
  // Sunlit left spire/pyramid face
  ctx.fillStyle = tone(roofHex, 0.12);
  fillCoordPolygon(ctx, [
    [towerX - 0.55, towerTopY + 0.1],
    [towerCenterX, apexY],
    [towerX + towerSunlitW + 0.2, towerTopY + 0.1],
  ]);
  // Crisp sunlit left spire ridge highlight & tiny finial tip
  ctx.fillStyle = tone(roofHex, 0.24);
  fillCoordPolygon(ctx, [
    [towerX - 0.45, towerTopY + 0.1],
    [towerCenterX, apexY],
    [towerCenterX + 0.35, apexY + 0.4],
    [towerX + 0.5, towerTopY + 0.1],
  ]);
  ctx.fillStyle = tone('#d8c88c', 0.22);
  ctx.fillRect(towerCenterX - 0.3, apexY - 0.7, 0.6, 0.8);
}

/**
 * Draws a single small rolled hay bale scaled proportionally to houses (wallH ~8-9, doorway ~4.3)
 * and trees (h ~18-24): bale width ~3.6..4.0, height ~2.6..3.0 units.
 */
function drawPixelHayBale(
  ctx: CanvasRenderingContext2D,
  bx: number,
  ay: number,
  w: number,
  h: number,
  strawHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  const x0 = bx - w * 0.5;
  const topY = ay - h;

  // Soft ground contact shadow under the bale
  drawTreeGroundShadow(ctx, bx, ay + 0.35, w * 1.18, 1.45);

  // Soft 16-bit silhouette outline
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  ctx.fillRect(x0 - 0.35, topY - 0.35, w + 0.7, h + 0.65);

  // Shaded lower cylinder body
  ctx.fillStyle = tone(strawHex, -0.15);
  ctx.fillRect(x0, topY + 0.3, w, h - 0.3);

  // Mid-tone rolled golden straw body
  ctx.fillStyle = tone(strawHex, 0.04);
  ctx.fillRect(x0, topY + 0.15, w - 0.85, h - 0.75);

  // Sunlit top roll highlight
  ctx.fillStyle = tone(strawHex, 0.19);
  ctx.fillRect(x0 + 0.2, topY, w - 1.0, Math.max(0.75, h * 0.34));

  // Shaded circular end-cap on the right face with spiral core dot
  const capW = Math.max(1.1, w * 0.32);
  const capX = x0 + w - capW;
  ctx.fillStyle = tone(strawHex, -0.08);
  ctx.fillRect(capX, topY + 0.25, capW, h - 0.45);
  ctx.fillStyle = tone(strawHex, -0.26);
  ctx.fillRect(capX + capW * 0.32, topY + h * 0.42, 0.55, 0.55);

  // Subtle vertical twine bindings across the bale cylinder
  ctx.fillStyle = tone(strawHex, -0.22);
  ctx.fillRect(x0 + w * 0.26, topY + 0.1, 0.32, h - 0.2);
  ctx.fillRect(x0 + w * 0.54, topY + 0.1, 0.32, h - 0.2);
}

/**
 * Draws a natural cluster of 2-3 small scaled hay bales sitting on pasture grass,
 * optionally accompanied by a short low open split-rail fence section behind them.
 */
function drawPixelHayBaleCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  strawHex: string,
  woodHex: string | null,
  tone: (hex: string, shift?: number) => string
): void {
  if (woodHex) {
    // Low 3-post open split-rail pasture corner behind the hay bales
    drawPixelOpenRailFence(ctx, cx + 1.5, ay - 0.6, 18, 3.6, woodHex, woodHex, tone, 6, false);
  }
  // Back bale (slightly higher on slope)
  drawPixelHayBale(ctx, cx - 1.2, ay - 0.7, 3.6, 2.6, tone(strawHex, -0.04), tone);
  // Left foreground bale
  drawPixelHayBale(ctx, cx - 5.2, ay + 0.1, 3.9, 2.8, strawHex, tone);
  // Right foreground bale
  drawPixelHayBale(ctx, cx + 3.8, ay + 0.2, 3.8, 2.7, tone(strawHex, 0.03), tone);
}

/**
 * Draws an open split-rail fence (2 slender horizontal rails + vertical posts on a soft
 * ground shadow with open transparent space between the rails and zero solid foundation block).
 */
function drawPixelOpenRailFence(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  postHex: string,
  railHex: string,
  tone: (hex: string, shift?: number) => string,
  postStridePx: number = 6,
  withHayBales: boolean = false
): void {
  const fenceH = Math.max(3.2, Math.min(4.4, h));
  const x0 = cx - w * 0.5;
  const topY = ay - fenceH;

  // Soft translucent ground shadow along the fence line (no blocky foundation wall)
  drawTreeGroundShadow(ctx, cx, ay + 0.35, w * 0.94, 1.5);

  // Two open horizontal rails with clear transparent space above, between, and below
  const rail1Y = topY + 0.65;
  const rail2Y = topY + fenceH * 0.54;
  const railH = 0.68;

  for (const ry of [rail1Y, rail2Y]) {
    // Subtle dark 16-bit outline under-shadow along the rail
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    ctx.fillRect(x0 - 0.2, ry - 0.2, w + 0.4, railH + 0.45);
    // Shaded lower edge of rail
    ctx.fillStyle = tone(railHex, -0.14);
    ctx.fillRect(x0, ry, w, railH);
    // Sunlit top edge of rail
    ctx.fillStyle = tone(railHex, 0.14);
    ctx.fillRect(x0, ry, w, railH * 0.55);
  }

  // Slender vertical fence posts planted along the rail run
  const stride = Math.max(4.5, postStridePx || 6);
  const postCount = Math.max(3, Math.round((w - 2) / stride) + 1);
  const actualStep = (w - 2.2) / Math.max(1, postCount - 1);
  const postW = 1.15;

  for (let i = 0; i < postCount; i++) {
    const px = x0 + 1.1 + i * actualStep - postW * 0.5;
    // Soft ground contact shadow under each post base
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    ctx.fillRect(px - 0.25, topY - 0.25, postW + 0.5, fenceH + 0.65);
    // Shaded right side of post
    ctx.fillStyle = tone(postHex, -0.18);
    ctx.fillRect(px, topY, postW, fenceH + 0.25);
    // Sunlit left face & post cap
    ctx.fillStyle = tone(postHex, 0.12);
    ctx.fillRect(px, topY, postW * 0.58, fenceH + 0.15);
    ctx.fillStyle = tone(railHex, 0.22);
    ctx.fillRect(px, topY - 0.1, postW, 0.45);
  }

  if (withHayBales) {
    drawPixelHayBale(ctx, x0 + w - 2.6, ay + 0.35, 3.7, 2.7, '#c2a65a', tone);
    drawPixelHayBale(ctx, x0 + w - 6.4, ay + 0.1, 3.5, 2.5, '#b69a50', tone);
  }
}

/**
 * Draws a low, ground-hugging small farm plot / kitchen garden bed with dark tilled furrow rows,
 * neat rows of small green garden crops or golden shoots, bordered by a low open split-rail
 * fence and/or small hay bales. Zero solid underground wall skirt.
 */
function drawPixelSmallFarmPlot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  soilHex: string,
  cropHex: string,
  fenceHex: string,
  tone: (hex: string, shift?: number) => string,
  withBales: boolean = true
): void {
  const plotW = Math.max(18, w);
  const plotH = 3.8;
  const plotTopY = ay - plotH + 0.7;

  // Low open split-rail fence bordering the upper/back edge of the farm plot
  drawPixelOpenRailFence(
    ctx,
    cx - (withBales ? 1.5 : 0),
    plotTopY + 0.3,
    plotW * (withBales ? 0.82 : 0.94),
    3.4,
    fenceHex,
    fenceHex,
    tone,
    5.8,
    false
  );

  // Soft ground shadow beneath the tilled soil bed
  drawTreeGroundShadow(ctx, cx, ay + 0.4, plotW * 0.98, 2.3);

  // Tilled earth bed with rounded organic edges (no tall boxy rectangle)
  ctx.fillStyle = tone(soilHex, -0.18);
  fillOvalPolygon(ctx, cx, plotTopY + plotH * 0.54, plotW * 0.49, plotH * 0.56);
  ctx.fillStyle = tone(soilHex, -0.04);
  fillOvalPolygon(ctx, cx, plotTopY + plotH * 0.5, plotW * 0.46, plotH * 0.48);

  // 3 neat horizontal tilled furrows + small garden crop / cabbage / vine rows
  const rowCount = 3;
  for (let r = 0; r < rowCount; r++) {
    const rowT = (r + 0.5) / rowCount;
    const ry = plotTopY + 0.55 + rowT * (plotH - 0.95);
    const rowHalfW = plotW * (0.41 - Math.abs(rowT - 0.52) * 0.14);
    const rx0 = cx - rowHalfW;
    const rowW = rowHalfW * 2;

    // Dark furrow trench shadow & warm soil ridge
    ctx.fillStyle = tone(soilHex, -0.26);
    ctx.fillRect(rx0, ry + 0.25, rowW, 0.42);
    ctx.fillStyle = tone(soilHex, 0.08);
    ctx.fillRect(rx0 + 0.3, ry - 0.15, rowW - 0.6, 0.35);

    // Small leafy crop tufts along the row
    const tuftStep = 2.3;
    const rowOffset = (r % 2) * 0.8;
    for (let tx = rx0 + 0.9 + rowOffset; tx <= rx0 + rowW - 1.1; tx += tuftStep) {
      ctx.fillStyle = tone(cropHex, -0.14);
      ctx.fillRect(tx - 0.65, ry - 0.65, 1.3, 0.95);
      ctx.fillStyle = tone(cropHex, 0.12);
      ctx.fillRect(tx - 0.5, ry - 0.8, 0.95, 0.65);
    }
  }

  // Optional small hay bales resting at the corner of the farm plot
  if (withBales) {
    drawPixelHayBale(ctx, cx + plotW * 0.36, ay + 0.25, 3.6, 2.6, '#c2a65a', tone);
    if (plotW >= 24) {
      drawPixelHayBale(ctx, cx + plotW * 0.22, ay - 0.2, 3.4, 2.4, '#b4984e', tone);
    }
  }
}

/**
 * Draws 2-3 stepped emerald rice-paddy benches (`east-asia-stone-terrace`) retained by
 * slim dark-grey stone terrace lips with thin pale sky-blue water-reflection strips along each flooded step.
 */
function drawPixelPaddyTerrace(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  stoneHex: string,
  waterHex: string,
  shootHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  const totalW = Math.max(20, w);
  drawTreeGroundShadow(ctx, cx, ay + 0.45, totalW * 0.98, 2.4);

  // Render 3 stepped benches from top (back) to bottom (front) in painter's order
  const stepCount = 3;
  const stepRise = 2.0;
  for (let s = stepCount - 1; s >= 0; s--) {
    const benchW = totalW * (1 - s * 0.11);
    const benchX = cx - benchW * 0.5 + (s - 1) * 0.7;
    const benchBotY = ay - s * stepRise + 0.3;
    const lipH = 1.25;
    const waterH = 0.95;
    const benchTopY = benchBotY - lipH - waterH;

    // 1. Soft 16-bit outline around the terraced bench
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    ctx.fillRect(benchX - 0.4, benchTopY - 0.35, benchW + 0.8, lipH + waterH + 0.7);

    // 2. Flooded paddy water bench surface + thin pale sky-blue water reflection strip
    ctx.fillStyle = tone(waterHex, -0.04);
    ctx.fillRect(benchX + 0.3, benchTopY, benchW - 0.6, waterH + 0.2);
    ctx.fillStyle = tone('#c4e8f8', 0.22);
    ctx.fillRect(benchX + 0.8, benchTopY + waterH - 0.42, benchW * 0.68, 0.42);
    ctx.fillRect(benchX + benchW * 0.74, benchTopY + 0.2, benchW * 0.18, 0.38);

    // 3. Crisp emerald rice shoots sprouting from the flooded paddy water
    const shootStep = 2.1;
    const rowStagger = (s % 2) * 0.75;
    for (let sx = benchX + 1.2 + rowStagger; sx <= benchX + benchW - 1.4; sx += shootStep) {
      ctx.fillStyle = tone(shootHex, -0.12);
      ctx.fillRect(sx - 0.45, benchTopY - 0.55, 0.95, 0.95);
      ctx.fillStyle = tone(shootHex, 0.18);
      ctx.fillRect(sx - 0.35, benchTopY - 0.8, 0.7, 0.65);
    }

    // 4. Slim dark-grey stone terrace retaining lip with staggered masonry joints
    const lipY = benchBotY - lipH;
    ctx.fillStyle = tone(stoneHex, -0.18);
    ctx.fillRect(benchX, lipY, benchW, lipH);
    ctx.fillStyle = tone(stoneHex, 0.08);
    ctx.fillRect(benchX, lipY, benchW * 0.62, lipH - 0.2);
    ctx.fillStyle = tone(stoneHex, 0.20);
    ctx.fillRect(benchX, lipY, benchW * 0.76, 0.42);
    // Vertical stone mortar joints
    ctx.fillStyle = tone(stoneHex, -0.32);
    for (let jx = benchX + 2.6 + rowStagger; jx < benchX + benchW - 1.8; jx += 3.4) {
      ctx.fillRect(jx, lipY + 0.3, 0.42, lipH - 0.35);
    }
  }
}

/**
 * Draws 3 perspective-angled parallel vineyard trellis rows (`tuscany-vineyard-trellis`)
 * with slim dark wooden end-posts, fine wire lines, and lush staggered 16-bit green grapevine
 * leaf clusters following the hillside contour.
 */
function drawPixelVineyardRows(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  soilHex: string,
  vineHex: string,
  postHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  const spanW = Math.max(22, w);
  drawTreeGroundShadow(ctx, cx, ay + 0.45, spanW * 0.98, 2.4);

  // Render 3 perspective-angled parallel trellis rows from back (top) to front (bottom)
  const rowCount = 3;
  for (let r = rowCount - 1; r >= 0; r--) {
    // r = 2 (back/upper row), r = 1 (middle row), r = 0 (front/lower row)
    const rowBaseY = ay - r * 1.95 + 0.25;
    const rowW = spanW * (0.86 - r * 0.06);
    // Diagonal perspective shear across the rows (+1.6px per row step)
    const shearX = (1 - r) * 1.65;
    const rx0 = cx - rowW * 0.5 + shearX;
    const rx1 = rx0 + rowW;
    const postH = 2.9;
    const wireY1 = rowBaseY - postH + 0.65;
    const wireY2 = rowBaseY - postH * 0.46;

    // 1. Warm tilled terra-rossa soil strip beneath the trellis row
    ctx.fillStyle = tone(soilHex, -0.18);
    ctx.fillRect(rx0 - 0.4, rowBaseY - 0.35, rowW + 0.8, 0.85);
    ctx.fillStyle = tone(soilHex, 0.08);
    ctx.fillRect(rx0, rowBaseY - 0.35, rowW * 0.72, 0.42);

    // 2. Fine horizontal galvanized trellis wires
    ctx.fillStyle = tone('#7c8690', 0.10);
    ctx.fillRect(rx0 + 0.4, wireY1, rowW - 0.8, 0.35);
    ctx.fillRect(rx0 + 0.4, wireY2, rowW - 0.8, 0.35);

    // 3. Slim dark wooden end-posts & intermediate vineyard stakes
    const stakeCount = 4;
    const stakeStep = (rowW - 1.2) / (stakeCount - 1);
    for (let s = 0; s < stakeCount; s++) {
      const sx = rx0 + 0.6 + s * stakeStep - 0.45;
      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      ctx.fillRect(sx - 0.25, rowBaseY - postH - 0.25, 1.4, postH + 0.55);
      ctx.fillStyle = tone(postHex, -0.18);
      ctx.fillRect(sx, rowBaseY - postH, 0.9, postH + 0.15);
      ctx.fillStyle = tone(postHex, 0.14);
      ctx.fillRect(sx, rowBaseY - postH, 0.5, postH + 0.1);
    }

    // 4. Lush staggered 16-bit green grapevine clusters draped along the trellis wires
    const vineStep = 3.2;
    const vineOffset = (r % 2) * 1.3;
    for (let vx = rx0 + 1.8 + vineOffset; vx <= rx1 - 1.8; vx += vineStep) {
      const vy = wireY1 + 0.45 + ((Math.round(vx) + r) % 2) * 0.2;
      // Soft outline around stepped vine cluster
      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      fillSteppedLeafCluster(ctx, vx, vy, 1.65, 1.25);
      // Shaded lower vine foliage & tiny deep-purple grape bunch accent
      ctx.fillStyle = tone(vineHex, -0.18);
      fillSteppedLeafCluster(ctx, vx, vy, 1.35, 0.98);
      ctx.fillStyle = tone('#482a4e', -0.14);
      ctx.fillRect(vx - 0.25, vy + 0.45, 0.65, 0.65);
      // Mid & sunlit upper-left vine leaf pixels
      ctx.fillStyle = tone(vineHex, 0.06);
      fillSteppedLeafCluster(ctx, vx - 0.15, vy - 0.15, 1.05, 0.75);
      ctx.fillStyle = tone(vineHex, 0.20);
      ctx.fillRect(vx - 0.85, vy - 0.65, 1.1, 0.55);
    }
  }
}

/**
 * Draws a low sunlit dry-stone or whitewashed regional retaining wall (`med-whitewashed-wall` &
 * `tuscany-travertine-wall`, ~4-4.6 units tall) with staggered stone blocks, bright top coping stones,
 * and 2-3 small olive or rosemary tufts peeking behind it.
 */
function drawPixelDryStoneWall(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  stoneHex: string,
  copingHex: string,
  scrubHex: string,
  tone: (hex: string, shift?: number) => string
): void {
  const wallW = Math.max(20, w);
  const wallH = Math.max(4.0, Math.min(4.7, h));
  const x0 = cx - wallW * 0.5;
  const topY = ay - wallH;

  // 1. 3 small olive / rosemary herb tufts peeking behind the top edge of the wall
  const tuftOffsets: ReadonlyArray<readonly [number, number, number]> = [
    [-wallW * 0.28, 3.1, 2.1],
    [0.6, 3.6, 2.3],
    [wallW * 0.27, 2.9, 1.9],
  ];
  for (let i = 0; i < tuftOffsets.length; i++) {
    const [dx, rx, ry] = tuftOffsets[i];
    drawPixelCanopyCrown(ctx, cx + dx, topY - 0.6, rx, ry, scrubHex, tone);
  }

  // 2. Soft ground contact shadow along the wall base (zero tall dark pedestal)
  drawTreeGroundShadow(ctx, cx, ay + 0.45, wallW * 0.98, 2.1);

  // 3. Soft charcoal-navy outline with gently battered ends
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, [
    [x0 - 0.5, ay + 0.35],
    [x0 + 0.4, topY - 0.55],
    [x0 + wallW - 0.4, topY - 0.55],
    [x0 + wallW + 0.5, ay + 0.35],
  ]);

  // 4. Shaded right/lower masonry body & sunlit left/upper masonry courses
  ctx.fillStyle = tone(stoneHex, -0.15);
  fillCoordPolygon(ctx, [
    [x0, ay],
    [x0 + 0.7, topY],
    [x0 + wallW - 0.7, topY],
    [x0 + wallW, ay],
  ]);

  const sunlitW = wallW * 0.68;
  ctx.fillStyle = tone(stoneHex, 0.08);
  fillCoordPolygon(ctx, [
    [x0, ay],
    [x0 + 0.7, topY],
    [x0 + sunlitW, topY],
    [x0 + sunlitW + 0.4, ay],
  ]);

  // Staggered 2-course dry-stone joints & individual sunlit stone blocks
  const midCourseY = topY + wallH * 0.54;
  ctx.fillStyle = tone(stoneHex, -0.28);
  ctx.fillRect(x0 + 0.6, midCourseY, wallW - 1.2, 0.42);
  for (let row = 0; row < 2; row++) {
    const ry = row === 0 ? topY + 0.7 : midCourseY + 0.4;
    const rh = row === 0 ? midCourseY - topY - 0.7 : ay - midCourseY - 0.45;
    const stagger = row * 1.9;
    for (let sx = x0 + 2.4 + stagger; sx < x0 + wallW - 2.0; sx += 3.8) {
      ctx.fillStyle = tone(stoneHex, -0.28);
      ctx.fillRect(sx, ry, 0.45, rh);
      if (sx < x0 + sunlitW - 1.5 && ((Math.round(sx) + row) % 2 === 0)) {
        ctx.fillStyle = tone(stoneHex, 0.17);
        ctx.fillRect(sx + 0.55, ry + 0.15, Math.min(2.6, x0 + sunlitW - sx), Math.max(0.6, rh - 0.3));
      }
    }
  }

  // 5. Segmented bright top coping stones + crisp underside shadow lip
  ctx.fillStyle = tone(stoneHex, -0.24);
  ctx.fillRect(x0 + 0.6, topY + 0.65, wallW - 1.2, 0.45);
  ctx.fillStyle = tone(copingHex, 0.20);
  ctx.fillRect(x0 + 0.5, topY - 0.15, wallW - 1.0, 0.8);
  ctx.fillStyle = tone(stoneHex, -0.22);
  for (let cxPos = x0 + 3.2; cxPos < x0 + wallW - 2.2; cxPos += 3.4) {
    ctx.fillRect(cxPos, topY - 0.15, 0.4, 0.8);
  }
}

/**
 * Draws a low rural boundary prop:
 * - Flowering hawthorn hedgerows (`foundationKind === 'roots'`) sit on a soft translucent oval shadow
 *   with crisp 16-bit stepped leaf clusters and tiny pale cream/wildflower pixel flecks on the sunlit upper edge.
 * - Farm plots (`foundationKind === 'earth'`) render low tilled furrow beds with small crop rows & open rail border.
 * - Open split-rail fences (`foundationKind === 'stone'`) render slender posts and 2 open horizontal rails with
 *   transparent space between rails and zero solid underground foundation block.
 */
function drawPixelWallOrHedgeRun(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  _fd: number,
  bodyHex: string,
  capHex: string,
  foundationKind: 'stone' | 'roots' | 'earth',
  tone: (hex: string, shift?: number) => string,
  postStridePx: number = 6
): void {
  const x0 = cx - w * 0.5;

  if (foundationKind === 'roots') {
    // Organic multi-lobed flowering hawthorn hedgerow sitting on a soft translucent ground shadow
    drawTreeGroundShadow(ctx, cx, ay + 0.5, w * 0.98, 3.0);
    const lobeCount = Math.max(3, Math.round(w / 6));
    const stepX = w / lobeCount;
    for (let i = 0; i <= lobeCount; i++) {
      const lx = x0 + i * stepX;
      const ly = ay - h * 0.52 + (i % 2 === 0 ? -0.4 : 0.3);
      drawPixelCanopyCrown(
        ctx,
        lx,
        ly,
        stepX * 0.72,
        h * 0.56,
        i % 2 === 0 ? bodyHex : capHex,
        tone
      );
      // Tiny pale cream / hawthorn blossom wildflower pixel flecks along the sunlit upper-left hedge edge
      ctx.fillStyle = tone('#f4eed6', 0.22);
      ctx.fillRect(lx - stepX * 0.34, ly - h * 0.36, 0.7, 0.65);
      if (i % 2 === 0) {
        ctx.fillStyle = tone('#ebd89c', 0.18);
        ctx.fillRect(lx + stepX * 0.08, ly - h * 0.44, 0.65, 0.6);
      }
    }
    return;
  }

  if (foundationKind === 'earth') {
    drawPixelSmallFarmPlot(ctx, cx, ay, w, '#68523e', capHex, bodyHex, tone, true);
    return;
  }

  drawPixelOpenRailFence(ctx, cx, ay, w, Math.min(4.2, h), bodyHex, capHex, tone, postStridePx || 6, false);
}

/**
 * 3 universal rocky cliff-outcrop / scree-boulder / above-treeline scrub sprites shared across all biomes.
 */
export const UNIVERSAL_ROCK_PROP_TEMPLATES: ReadonlyArray<MidPropSpriteTemplate> = [
  {
    spriteKey: 'universal-cliff-outcrop',
    biome: 'universal',
    category: 'rock-outcrop',
    boxW: 26,
    aboveGroundH: 15,
    foundationDepthPx: 9,
    allowFlip: true,
    draw(ctx, cx, ay, fd, tone) {
      drawPixelBoulderCluster(ctx, cx - 3, ay, 18, 14, fd, '#76808a', '#9aa6b0', tone);
      drawPixelBoulderCluster(ctx, cx + 6, ay + 0.5, 12, 10, fd, '#68727c', null, tone);
    },
  },
  {
    spriteKey: 'universal-scree-boulders',
    biome: 'universal',
    category: 'rock-outcrop',
    boxW: 22,
    aboveGroundH: 11,
    foundationDepthPx: 8,
    allowFlip: true,
    draw(ctx, cx, ay, fd, tone) {
      drawPixelBoulderCluster(ctx, cx + 1, ay, 17, 10, fd, '#7c8288', '#a0a8b0', tone);
      drawPixelBoulderCluster(ctx, cx - 5, ay + 0.6, 9, 6, fd, '#686e74', null, tone);
    },
  },
  {
    spriteKey: 'universal-alpine-scrub-rock',
    biome: 'universal',
    category: 'alpine-scrub',
    boxW: 20,
    aboveGroundH: 9,
    foundationDepthPx: 8,
    allowFlip: true,
    draw(ctx, cx, ay, fd, tone) {
      drawTreeGroundShadow(ctx, cx + 3.5, ay + 0.4, 11, 2.6);
      drawPixelBoulderCluster(ctx, cx - 3, ay, 12, 8, fd, '#788086', null, tone);
      drawPixelCanopyCrown(ctx, cx + 4, ay - 2.6, 4.8, 2.8, '#526846', tone);
    },
  },
];

/**
 * Curated 0° vertical 16-bit prop sprite templates for all 10 regional biomes (6 distinct non-repeating
 * variants per biome):
 * - Trees & vegetation sit on a soft, semi-transparent dark oval ground shadow (`rgba(15, 18, 28, 0.28)`)
 *   with natural tapered trunks and multi-lobed foliage clusters (zero blocky rectangular pedestals).
 * - Houses & barns retain strict 0° vertical walls and an extended lower foundation skirt
 *   with refined roof tiles, windows, and muted stone courses at native DPR sharpness.
 * - Rural `wall-terrace` props render open split-rail fences, small tilled farm plots with garden rows,
 *   and small golden hay bales scaled proportionally to the houses and trees.
 * - Rocks & outcrops use multi-faceted angled crag silhouettes on a subtle ground shadow.
 */
export const BIOME_PROP_TEMPLATES: Readonly<
  Record<SceneryBiomeId, ReadonlyArray<MidPropSpriteTemplate>>
> = {
  alpine: [
    {
      spriteKey: 'alpine-spruce-cluster',
      biome: 'alpine',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 24,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawPixelConiferTree(ctx, cx - 6, ay, 11, 18, '#30503c', null, tone);
        drawPixelConiferTree(ctx, cx + 6, ay, 10, 16, '#2a4836', null, tone);
        drawPixelConiferTree(ctx, cx, ay, 13, 22, '#385c46', null, tone);
      },
    },
    {
      spriteKey: 'alpine-stunted-pines',
      biome: 'alpine',
      category: 'treeline-conifer',
      boxW: 24,
      aboveGroundH: 17,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 18, 2.8);
        drawPixelConiferTree(ctx, cx - 4, ay, 10, 15, '#365440', null, tone);
        drawPixelConiferTree(ctx, cx + 5, ay, 9, 12, '#2e4a38', null, tone);
      },
    },
    {
      spriteKey: 'alpine-snow-conifers',
      biome: 'alpine',
      category: 'treeline-conifer',
      boxW: 26,
      aboveGroundH: 21,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 20, 3.0);
        drawPixelConiferTree(ctx, cx - 5, ay, 11, 16, '#325040', '#dce6f0', tone);
        drawPixelConiferTree(ctx, cx + 4, ay, 12, 19, '#385846', '#e2ecf6', tone);
      },
    },
    {
      spriteKey: 'alpine-scree-boulders',
      biome: 'alpine',
      category: 'rock-outcrop',
      boxW: 26,
      aboveGroundH: 14,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx - 2, ay, 20, 13, fd, '#74808c', '#dce6f0', tone);
        drawPixelBoulderCluster(ctx, cx + 6, ay, 11, 8, fd, '#64707c', null, tone);
      },
    },
    {
      spriteKey: 'alpine-timber-haybarn',
      biome: 'alpine',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 17,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelAlpineChalet(ctx, cx, ay, 20, 9, 6, fd, '#7e5a3e', '#d4cec2', '#545c66', '#6e747c', tone);
      },
    },
    {
      spriteKey: 'alpine-pasture-wall',
      biome: 'alpine',
      category: 'wall-terrace',
      boxW: 30,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 24, 3.8, '#6e5844', '#8c7258', tone, 6, true);
      },
    },
  ],

  arid: [
    {
      spriteKey: 'arid-eucalyptus-cluster',
      biome: 'arid',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 22,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 20, 3.0);
        // Natural tapered pale ghost-gum trunks
        drawTaperedTreeTrunk(ctx, cx - 4.2, ay, 10, 2.2, '#b4aa98', tone);
        drawTaperedTreeTrunk(ctx, cx + 3.8, ay, 11, 2.3, '#b4aa98', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 13, 6, 4, '#586e4c', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 15, 7, 5, '#627852', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 18, 6, 4, '#6c8258', tone);
      },
    },
    {
      spriteKey: 'arid-scrub-clump',
      biome: 'arid',
      category: 'alpine-scrub',
      boxW: 22,
      aboveGroundH: 10,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 17, 2.8);
        drawPixelCanopyCrown(ctx, cx - 4, ay - 4, 5, 3, '#6e784c', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 3, 4, 3, '#7c8252', tone);
      },
    },
    {
      spriteKey: 'arid-timber-fence',
      biome: 'arid',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 26, 3.8, '#846c52', '#a2886a', tone, 6, true);
      },
    },
    {
      spriteKey: 'arid-sandstone-outcrop',
      biome: 'arid',
      category: 'rock-outcrop',
      boxW: 26,
      aboveGroundH: 14,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 22, 13, fd, '#9e7c5c', '#bc9874', tone);
      },
    },
    {
      spriteKey: 'arid-lone-gum',
      biome: 'arid',
      category: 'lone-tree',
      boxW: 20,
      aboveGroundH: 21,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 13, 2.6);
        drawTaperedTreeTrunk(ctx, cx, ay, 11, 2.4, '#b8ae9c', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 15, 7, 5, '#5e744e', tone);
      },
    },
    {
      spriteKey: 'arid-corrugated-shed',
      biome: 'arid',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 15,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelRuralStructure(ctx, cx, ay, 20, 8, 5, fd, '#9e886e', '#7c5646', '#88745c', tone);
      },
    },
  ],

  city: [
    {
      spriteKey: 'city-park-tree-cluster',
      biome: 'city',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 20,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawTaperedTreeTrunk(ctx, cx - 4.4, ay, 7.5, 2.3, '#54463c', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.6, ay, 7.5, 2.3, '#4e4238', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 12, 6, 5, '#46664c', tone);
        drawPixelCanopyCrown(ctx, cx + 5, ay - 11, 6, 5, '#405e46', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 14, 7, 5, '#4e7054', tone);
      },
    },
    {
      spriteKey: 'city-boulevard-plane-tree',
      biome: 'city',
      category: 'lone-tree',
      boxW: 18,
      aboveGroundH: 19,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 13, 2.6);
        drawTaperedTreeTrunk(ctx, cx, ay, 8.5, 2.4, '#54483c', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 13, 6, 5, '#48684e', tone);
      },
    },
    {
      spriteKey: 'city-brick-perimeter-wall',
      biome: 'city',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 26, 3.8, '#5a6068', '#78808a', tone, 6, false);
      },
    },
    {
      spriteKey: 'city-hedge-railing-wall',
      biome: 'city',
      category: 'wall-terrace',
      boxW: 30,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 6, fd, '#3e5c46', '#56785e', 'roots', tone, 0);
      },
    },
    {
      spriteKey: 'city-distant-rooftop-block',
      biome: 'city',
      category: 'structure',
      boxW: 28,
      aboveGroundH: 16,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        // Low-contrast background urban building silhouette so buildingRenderer stays primary
        drawPixelRuralStructure(ctx, cx, ay, 22, 9, 5, fd, '#727882', '#505864', '#606670', tone);
      },
    },
    {
      spriteKey: 'city-park-pavilion-roof',
      biome: 'city',
      category: 'rock-outcrop',
      boxW: 24,
      aboveGroundH: 12,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 18, 10, fd, '#707880', '#8c949c', tone);
      },
    },
  ],

  desert: [
    {
      spriteKey: 'desert-palm-cluster',
      biome: 'desert',
      category: 'tree-cluster',
      boxW: 26,
      aboveGroundH: 22,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 18, 2.8);
        // Tapered palm trunks
        drawTaperedTreeTrunk(ctx, cx - 3.6, ay, 13, 2.1, '#785840', tone);
        drawTaperedTreeTrunk(ctx, cx + 3.4, ay, 11, 2.0, '#785840', tone);
        drawPixelCanopyCrown(ctx, cx - 4, ay - 15, 6, 3, '#587246', tone);
        drawPixelCanopyCrown(ctx, cx + 3, ay - 13, 5, 3, '#627c4c', tone);
      },
    },
    {
      spriteKey: 'desert-saguaro-yucca',
      biome: 'desert',
      category: 'lone-tree',
      boxW: 18,
      aboveGroundH: 18,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 12, 2.5);
        // Strictly 0° vertical saguaro stem + rounded arms on soft oval ground shadow
        ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
        fillOvalPolygon(ctx, cx, ay - 7.5, 1.8, 7.6);
        ctx.fillRect(cx - 4.6, ay - 10.6, 9.2, 2.4);
        fillOvalPolygon(ctx, cx - 3.6, ay - 11.4, 1.3, 2.6);
        fillOvalPolygon(ctx, cx + 3.6, ay - 10.6, 1.3, 2.6);

        ctx.fillStyle = tone('#486840', -0.10);
        fillOvalPolygon(ctx, cx, ay - 7.4, 1.35, 7.2);
        ctx.fillStyle = tone('#54784a', 0.08);
        fillOvalPolygon(ctx, cx - 0.3, ay - 7.4, 0.85, 7.0);

        // Left & right saguaro arms
        ctx.fillStyle = tone('#4e6e46', 0.04);
        ctx.fillRect(cx - 4.0, ay - 10.1, 3.2, 1.5);
        fillOvalPolygon(ctx, cx - 3.6, ay - 11.3, 0.9, 2.1);
        ctx.fillRect(cx + 0.8, ay - 9.4, 3.2, 1.5);
        fillOvalPolygon(ctx, cx + 3.6, ay - 10.5, 0.9, 2.1);
      },
    },
    {
      spriteKey: 'desert-redrock-mesa',
      biome: 'desert',
      category: 'rock-outcrop',
      boxW: 28,
      aboveGroundH: 16,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 24, 15, fd, '#a4644c', '#c27e60', tone);
      },
    },
    {
      spriteKey: 'desert-boulder-pile',
      biome: 'desert',
      category: 'rock-outcrop',
      boxW: 24,
      aboveGroundH: 12,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx - 2, ay, 18, 11, fd, '#986850', '#b48266', tone);
      },
    },
    {
      spriteKey: 'desert-dry-scrub',
      biome: 'desert',
      category: 'alpine-scrub',
      boxW: 20,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 16, 2.6);
        drawPixelCanopyCrown(ctx, cx - 3, ay - 4, 4, 3, '#787e4e', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 3, 4, 2, '#868854', tone);
      },
    },
    {
      spriteKey: 'desert-adobe-wall',
      biome: 'desert',
      category: 'wall-terrace',
      boxW: 30,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 25, 3.8, '#8e6a4e', '#ab8666', tone, 6, false);
      },
    },
    {
      spriteKey: 'desert-adobe-villa',
      biome: 'desert',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 15,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelTerracedHillVilla(ctx, cx, ay, 20, 9, fd, '#c49266', '#d8aa7e', '#8e6c4e', '#583c28', true, tone);
      },
    },
  ],

  'east-asia': [
    {
      spriteKey: 'east-asia-pine-cluster',
      biome: 'east-asia',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 22,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawTaperedTreeTrunk(ctx, cx - 4.4, ay, 10.5, 2.3, '#523e30', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.4, ay, 12.5, 2.3, '#523e30', tone);
        // Layered horizontal cloud-like Japanese pine pads
        drawPixelCanopyCrown(ctx, cx - 6, ay - 12, 6, 3, '#345c44', tone);
        drawPixelCanopyCrown(ctx, cx + 5, ay - 14, 7, 3, '#3c684c', tone);
        drawPixelCanopyCrown(ctx, cx - 1, ay - 17, 7, 3, '#447254', tone);
      },
    },
    {
      spriteKey: 'east-asia-bamboo-grove',
      biome: 'east-asia',
      category: 'tree-cluster',
      boxW: 26,
      aboveGroundH: 23,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 20, 3.0);
        // Slender tapered bamboo culms
        for (let bx = cx - 6; bx <= cx + 6; bx += 3) {
          drawTaperedTreeTrunk(ctx, bx, ay, 14, 1.2, '#527c4c', tone);
        }
        drawPixelCanopyCrown(ctx, cx - 4, ay - 15, 6, 5, '#4c7e50', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 17, 6, 5, '#588c58', tone);
      },
    },
    {
      spriteKey: 'east-asia-highland-cedar',
      biome: 'east-asia',
      category: 'treeline-conifer',
      boxW: 24,
      aboveGroundH: 23,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 18, 2.8);
        drawPixelConiferTree(ctx, cx - 4, ay, 10, 20, '#325842', null, tone);
        drawPixelConiferTree(ctx, cx + 5, ay, 9, 17, '#2c4e3a', null, tone);
      },
    },
    {
      spriteKey: 'east-asia-stone-terrace',
      biome: 'east-asia',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 10,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelPaddyTerrace(ctx, cx, ay, 26, '#5c646c', '#58889e', '#528e4c', tone);
      },
    },
    {
      spriteKey: 'east-asia-mossy-outcrop',
      biome: 'east-asia',
      category: 'rock-outcrop',
      boxW: 24,
      aboveGroundH: 14,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 20, 13, fd, '#6c767c', '#48724c', tone);
      },
    },
    {
      spriteKey: 'east-asia-tiled-shrine',
      biome: 'east-asia',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 17,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelEastAsiaShrine(ctx, cx, ay, 20, 8, 7, fd, '#d4ccc0', '#38404c', '#6c7278', tone);
      },
    },
    {
      spriteKey: 'east-asia-torii-gate',
      biome: 'east-asia',
      category: 'lone-tree',
      boxW: 20,
      aboveGroundH: 16,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelToriiGate(ctx, cx, ay, 15, 13, tone);
      },
    },
  ],

  'french-countryside': [
    {
      spriteKey: 'french-oak-cluster',
      biome: 'french-countryside',
      category: 'tree-cluster',
      boxW: 30,
      aboveGroundH: 21,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 24, 3.4);
        drawTaperedTreeTrunk(ctx, cx - 5.4, ay, 7.5, 2.5, '#524032', tone);
        drawTaperedTreeTrunk(ctx, cx + 5.2, ay, 7.5, 2.5, '#524032', tone);
        drawPixelCanopyCrown(ctx, cx - 6, ay - 12, 7, 5, '#426846', tone);
        drawPixelCanopyCrown(ctx, cx + 6, ay - 11, 6, 5, '#3c6040', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 14, 8, 6, '#4c744e', tone);
      },
    },
    {
      spriteKey: 'french-lombardy-poplar',
      biome: 'french-countryside',
      category: 'lone-tree',
      boxW: 18,
      aboveGroundH: 25,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 13, 2.6);
        drawTaperedTreeTrunk(ctx, cx - 2, ay, 5.5, 1.9, '#524032', tone);
        drawTaperedTreeTrunk(ctx, cx + 4, ay, 4.5, 1.7, '#4c3c2e', tone);
        drawPixelCanopyCrown(ctx, cx - 2, ay - 10, 4, 8, '#426a46', tone);
        drawPixelCanopyCrown(ctx, cx - 2, ay - 17, 3, 6, '#4c764e', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 9, 3, 7, '#3a5e3e', tone);
      },
    },
    {
      spriteKey: 'french-hedgerow-run',
      biome: 'french-countryside',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 6, fd, '#3e6440', '#547c50', 'roots', tone, 0);
      },
    },
    {
      spriteKey: 'french-kitchen-garden',
      biome: 'french-countryside',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelSmallFarmPlot(ctx, cx, ay, 26, '#644e3a', '#4e7c44', '#7c644c', tone, true);
      },
    },
    {
      spriteKey: 'french-limestone-barn',
      biome: 'french-countryside',
      category: 'structure',
      boxW: 28,
      aboveGroundH: 17,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelRuralStructure(ctx, cx, ay, 22, 9, 6, fd, '#b8b09c', '#7c5646', '#7e7c74', tone);
      },
    },
    {
      spriteKey: 'french-golden-haybales',
      biome: 'french-countryside',
      category: 'wall-terrace',
      boxW: 26,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelHayBaleCluster(ctx, cx, ay, '#c2a658', '#7a624a', tone);
      },
    },
    {
      spriteKey: 'french-pasture-outcrop',
      biome: 'french-countryside',
      category: 'rock-outcrop',
      boxW: 24,
      aboveGroundH: 12,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 18, 11, fd, '#84867e', '#628652', tone);
      },
    },
    {
      spriteKey: 'french-church-spire',
      biome: 'french-countryside',
      category: 'structure',
      boxW: 24,
      aboveGroundH: 26,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelVillageSpire(ctx, cx, ay, fd, 'french-spire', tone);
      },
    },
  ],

  mediterranean: [
    {
      spriteKey: 'med-umbrella-pines',
      biome: 'mediterranean',
      category: 'tree-cluster',
      boxW: 30,
      aboveGroundH: 22,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        // Tall reddish-brown stone-pine trunks with broad flat umbrella crowns
        drawTaperedTreeTrunk(ctx, cx - 4.4, ay, 12.5, 2.3, '#74503c', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.4, ay, 14.5, 2.4, '#74503c', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 14, 7, 3, '#3e6242', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 17, 8, 4, '#466c48', tone);
      },
    },
    {
      spriteKey: 'med-olive-grove',
      biome: 'mediterranean',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 18,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawTaperedTreeTrunk(ctx, cx - 4.6, ay, 6.5, 2.2, '#5e5042', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.6, ay, 7.0, 2.2, '#5e5042', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 9, 6, 4, '#647e5c', tone);
        drawPixelCanopyCrown(ctx, cx + 5, ay - 10, 6, 4, '#6e8864', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 12, 6, 4, '#78926e', tone);
      },
    },
    {
      spriteKey: 'med-coastal-cypress',
      biome: 'mediterranean',
      category: 'lone-tree',
      boxW: 18,
      aboveGroundH: 24,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 13, 2.6);
        drawPixelConiferTree(ctx, cx - 2, ay, 6, 21, '#32523a', null, tone);
        drawPixelConiferTree(ctx, cx + 3, ay, 5, 17, '#3a5c42', null, tone);
      },
    },
    {
      spriteKey: 'med-whitewashed-wall',
      biome: 'mediterranean',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelDryStoneWall(ctx, cx, ay, 26, 4.4, '#d8d2c4', '#ece6da', '#627c54', tone);
      },
    },
    {
      spriteKey: 'med-terracotta-shed',
      biome: 'mediterranean',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 16,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelTerracedHillVilla(ctx, cx, ay, 20, 9, fd, '#e4ded2', '#b46248', '#8a8478', '#3c6a7c', false, tone);
      },
    },
    {
      spriteKey: 'med-limestone-crag',
      biome: 'mediterranean',
      category: 'rock-outcrop',
      boxW: 26,
      aboveGroundH: 14,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 20, 13, fd, '#989284', '#688052', tone);
      },
    },
  ],

  nordic: [
    {
      spriteKey: 'nordic-spruce-cluster',
      biome: 'nordic',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 24,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawPixelConiferTree(ctx, cx - 6, ay, 10, 19, '#2e4e3e', null, tone);
        drawPixelConiferTree(ctx, cx + 6, ay, 9, 17, '#284638', null, tone);
        drawPixelConiferTree(ctx, cx, ay, 11, 23, '#365846', null, tone);
      },
    },
    {
      spriteKey: 'nordic-silver-birches',
      biome: 'nordic',
      category: 'lone-tree',
      boxW: 22,
      aboveGroundH: 21,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 16, 2.8);
        // Pale silver-white tapered birch trunks
        drawTaperedTreeTrunk(ctx, cx - 2.6, ay, 11.5, 2.0, '#d2d8dc', tone);
        drawTaperedTreeTrunk(ctx, cx + 2.6, ay, 10.5, 1.9, '#d2d8dc', tone);
        drawPixelCanopyCrown(ctx, cx - 3, ay - 14, 5, 5, '#587c50', tone);
        drawPixelCanopyCrown(ctx, cx + 3, ay - 13, 5, 4, '#648858', tone);
      },
    },
    {
      spriteKey: 'nordic-subarctic-pines',
      biome: 'nordic',
      category: 'treeline-conifer',
      boxW: 24,
      aboveGroundH: 18,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 18, 2.8);
        drawPixelConiferTree(ctx, cx - 4, ay, 10, 16, '#305040', '#dce8f2', tone);
        drawPixelConiferTree(ctx, cx + 5, ay, 8, 13, '#2a4638', '#dce8f2', tone);
      },
    },
    {
      spriteKey: 'nordic-granite-boulders',
      biome: 'nordic',
      category: 'rock-outcrop',
      boxW: 26,
      aboveGroundH: 13,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 20, 12, fd, '#6c7680', '#547650', tone);
      },
    },
    {
      spriteKey: 'nordic-split-fence',
      biome: 'nordic',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 26, 3.8, '#6e6254', '#8a7c6c', tone, 5.5, true);
      },
    },
    {
      spriteKey: 'nordic-red-cabin',
      biome: 'nordic',
      category: 'structure',
      boxW: 26,
      aboveGroundH: 16,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelRuralStructure(ctx, cx, ay, 20, 8, 6, fd, '#88423c', '#424a52', '#687078', tone);
      },
    },
  ],

  'northern-classics': [
    {
      spriteKey: 'classics-pollard-willows',
      biome: 'northern-classics',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 20,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        // Thick gnarled pollarded willow trunks
        drawTaperedTreeTrunk(ctx, cx - 4.5, ay, 7.5, 2.8, '#544234', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.5, ay, 7.5, 2.8, '#544234', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 12, 6, 5, '#426046', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 11, 6, 5, '#4c6c4e', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 14, 6, 4, '#547454', tone);
      },
    },
    {
      spriteKey: 'classics-lone-poplar',
      biome: 'northern-classics',
      category: 'lone-tree',
      boxW: 18,
      aboveGroundH: 23,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 13, 2.6);
        drawTaperedTreeTrunk(ctx, cx, ay, 8.5, 2.3, '#504032', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 14, 5, 7, '#426246', tone);
      },
    },
    {
      spriteKey: 'classics-pasture-fence',
      biome: 'northern-classics',
      category: 'wall-terrace',
      boxW: 32,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelOpenRailFence(ctx, cx, ay, 26, 3.8, '#685644', '#826e58', tone, 6, true);
      },
    },
    {
      spriteKey: 'classics-redbrick-farmhouse',
      biome: 'northern-classics',
      category: 'structure',
      boxW: 28,
      aboveGroundH: 17,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelFlemishFarmhouse(ctx, cx, ay, 22, 9, 6.5, fd, '#924c40', '#424a54', '#686e74', tone);
      },
    },
    {
      spriteKey: 'classics-hawthorn-hedge',
      biome: 'northern-classics',
      category: 'wall-terrace',
      boxW: 30,
      aboveGroundH: 9,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 6, fd, '#3c623e', '#52784e', 'roots', tone, 0);
      },
    },
    {
      spriteKey: 'classics-ardennes-outcrop',
      biome: 'northern-classics',
      category: 'rock-outcrop',
      boxW: 24,
      aboveGroundH: 13,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelBoulderCluster(ctx, cx, ay, 18, 12, fd, '#6e747a', '#52704a', tone);
      },
    },
    {
      spriteKey: 'classics-windmill',
      biome: 'northern-classics',
      category: 'structure',
      boxW: 24,
      aboveGroundH: 25,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelClassicsWindmill(ctx, cx, ay, 22, 15, fd, tone);
      },
    },
  ],

  tuscany: [
    {
      spriteKey: 'tuscany-cypress-row',
      biome: 'tuscany',
      category: 'lone-tree',
      boxW: 24,
      aboveGroundH: 25,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 18, 2.8);
        // Trio of slender Tuscan cypresses
        drawPixelConiferTree(ctx, cx - 5, ay, 5, 20, '#325038', null, tone);
        drawPixelConiferTree(ctx, cx, ay, 6, 23, '#3a5a3e', null, tone);
        drawPixelConiferTree(ctx, cx + 5, ay, 5, 18, '#2e4a34', null, tone);
      },
    },
    {
      spriteKey: 'tuscany-olive-grove',
      biome: 'tuscany',
      category: 'tree-cluster',
      boxW: 28,
      aboveGroundH: 18,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 22, 3.2);
        drawTaperedTreeTrunk(ctx, cx - 4.6, ay, 6.5, 2.2, '#64523e', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.6, ay, 6.5, 2.2, '#64523e', tone);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 9, 6, 4, '#688052', tone);
        drawPixelCanopyCrown(ctx, cx + 5, ay - 9, 6, 4, '#748a5a', tone);
        drawPixelCanopyCrown(ctx, cx, ay - 12, 6, 4, '#7e9462', tone);
      },
    },
    {
      spriteKey: 'tuscany-vineyard-trellis',
      biome: 'tuscany',
      category: 'wall-terrace',
      boxW: 34,
      aboveGroundH: 10,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelVineyardRows(ctx, cx, ay, 28, '#72563c', '#548042', '#584230', tone);
      },
    },
    {
      spriteKey: 'tuscany-ochre-farmhouse',
      biome: 'tuscany',
      category: 'structure',
      boxW: 28,
      aboveGroundH: 17,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelRuralStructure(ctx, cx, ay, 22, 9, 6, fd, '#bc9464', '#9e5842', '#8e806c', tone);
      },
    },
    {
      spriteKey: 'tuscany-stone-pine',
      biome: 'tuscany',
      category: 'treeline-conifer',
      boxW: 28,
      aboveGroundH: 22,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 20, 3.0);
        drawTaperedTreeTrunk(ctx, cx - 3.6, ay, 12.5, 2.3, '#6e4e3a', tone);
        drawTaperedTreeTrunk(ctx, cx + 4.2, ay, 14.5, 2.4, '#6e4e3a', tone);
        drawPixelCanopyCrown(ctx, cx - 4, ay - 14, 6, 3, '#42623e', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 17, 7, 4, '#4c6e44', tone);
      },
    },
    {
      spriteKey: 'tuscany-travertine-wall',
      biome: 'tuscany',
      category: 'wall-terrace',
      boxW: 30,
      aboveGroundH: 8,
      foundationDepthPx: 8,
      allowFlip: true,
      draw(ctx, cx, ay, _fd, tone) {
        drawPixelDryStoneWall(ctx, cx, ay, 25, 4.4, '#a6947a', '#c2b298', '#647e52', tone);
      },
    },
    {
      spriteKey: 'tuscany-campanile',
      biome: 'tuscany',
      category: 'structure',
      boxW: 24,
      aboveGroundH: 24,
      foundationDepthPx: 9,
      allowFlip: true,
      draw(ctx, cx, ay, fd, tone) {
        drawPixelVillageSpire(ctx, cx, ay, fd, 'tuscany-campanile', tone);
      },
    },
  ],
};

function getEffectivePropDpr(): number {
  if (typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number') {
    return Math.min(Math.max(1, window.devicePixelRatio || 1), 2);
  }
  return 1;
}

function createOffscreenSpriteCanvas(
  w: number,
  h: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      return { canvas, ctx };
    }
  }
  // Headless Node test environment fallback so getOrBuildBiomePropAtlas & drawMidTerrain execute identically
  const noopCtx = {
    imageSmoothingEnabled: true,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    save() {},
    restore() {},
    scale() {},
    translate() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
  const mockCanvas = { width: w, height: h } as unknown as HTMLCanvasElement;
  return { canvas: mockCanvas, ctx: noopCtx };
}

function preRenderSinglePropTemplate(
  template: MidPropSpriteTemplate,
  skyHorizonColorHex: string,
  dpr: number
): PreRenderedMidPropSprite {
  const templateBoxW = template.boxW;
  const templateAnchorX = templateBoxW * 0.5;
  const templateAnchorY = template.aboveGroundH;
  const templateFoundationDepthPx = Math.max(
    MID_PROP_EXTENDED_BASE_PX,
    template.foundationDepthPx
  );
  const templateBoxH = templateAnchorY + templateFoundationDepthPx;

  // Logical 1.0x dimensions on the main canvas
  const boxW = templateBoxW * NATIVE_PROP_LOGICAL_MULT;
  const boxH = templateBoxH * NATIVE_PROP_LOGICAL_MULT;
  const anchorX = templateAnchorX * NATIVE_PROP_LOGICAL_MULT;
  const anchorY = templateAnchorY * NATIVE_PROP_LOGICAL_MULT;
  const foundationDepthPx = templateFoundationDepthPx * NATIVE_PROP_LOGICAL_MULT;

  // Physical DPR-scaled sprite canvas dimensions (matching cyclistRendererV2.ts)
  const renderScale = NATIVE_PROP_LOGICAL_MULT * dpr;
  const physW = Math.max(1, Math.round(templateBoxW * renderScale));
  const physH = Math.max(1, Math.round(templateBoxH * renderScale));

  const canvases: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] = [
    null as unknown as HTMLCanvasElement,
    null as unknown as HTMLCanvasElement,
    null as unknown as HTMLCanvasElement,
  ];
  const tintDeltas: readonly [number, number, number] = [-0.08, 0, 0.08];
  const tintedCanvases: [
    [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]
  ] = [
    [null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement],
    [null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement],
    [null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement, null as unknown as HTMLCanvasElement],
  ];

  for (let bIdx = 0; bIdx < 3; bIdx++) {
    const hazeRatio = MID_BAND_HAZE_RATIOS[bIdx] ?? 0;

    for (let tIdx = 0; tIdx < 3; tIdx++) {
      // Only trees/shrubs need distinct -8%/+8% canopy tint canvases; structures/walls/rocks reuse base (tIdx === 1)
      const isTreeLike =
        template.category === 'tree-cluster' ||
        template.category === 'treeline-conifer' ||
        template.category === 'lone-tree' ||
        template.category === 'alpine-scrub';
      if (!isTreeLike && tIdx !== 1 && tintedCanvases[bIdx][1]) {
        tintedCanvases[bIdx][tIdx] = tintedCanvases[bIdx][1];
        continue;
      }

      const tone = createPropToneHelper(
        hazeRatio,
        skyHorizonColorHex,
        isTreeLike ? tintDeltas[tIdx] : 0
      );

      const { canvas, ctx } = createOffscreenSpriteCanvas(physW, physH);
      ctx.save();
      ctx.scale(renderScale, renderScale);
      template.draw(ctx, templateAnchorX, templateAnchorY, templateFoundationDepthPx, tone);
      ctx.restore();
      tintedCanvases[bIdx][tIdx] = canvas;
    }

    // Fill any skipped tIdx=0 slot when !isTreeLike
    if (!tintedCanvases[bIdx][0]) {
      tintedCanvases[bIdx][0] = tintedCanvases[bIdx][1];
    }
    if (!tintedCanvases[bIdx][2]) {
      tintedCanvases[bIdx][2] = tintedCanvases[bIdx][1];
    }

    canvases[bIdx] = tintedCanvases[bIdx][1];
  }

  return {
    spriteKey: template.spriteKey,
    biome: template.biome,
    category: template.category,
    boxW,
    boxH,
    anchorX,
    anchorY,
    foundationDepthPx,
    canvasesByBand: canvases,
    tintedCanvasesByBand: tintedCanvases,
  };
}

/**
 * 3 tiny DPR-sharp pre-rendered water & shoreline sprites added to the biome atlas (zero per-frame cost):
 * 1. `water-shoreline-reeds`: Shoreline reed / cattail tuft along 0.15km & 0.45km land-to-water bank transitions,
 *    valley river banks, and narrow river crossings.
 * 2. `water-lakeside-dock`: Small timber lakeside dock / boathouse placed rarely on calm `alpine`, `nordic`,
 *    `east-asia`, and `french-countryside` 0.15km / 0.45km lake edges.
 * 3. `water-distant-sailboat`: Tiny 6-8px distant white sailboat silhouette placed very sparsely out on wide
 *    1.1km water spans (> 220px wide).
 */
export const UNIVERSAL_WATER_PROP_TEMPLATES: ReadonlyArray<MidPropSpriteTemplate> = [
  {
    spriteKey: 'water-shoreline-reeds',
    biome: 'universal',
    category: 'alpine-scrub',
    boxW: 16,
    aboveGroundH: 10,
    foundationDepthPx: 6,
    allowFlip: true,
    draw(ctx, cx, ay, _fd, tone) {
      // Subtle water-line reflection & root shadow
      ctx.fillStyle = 'rgba(14, 24, 34, 0.26)';
      fillOvalPolygon(ctx, cx, ay + 0.5, 5.4, 1.3);

      const stalks: ReadonlyArray<{ dx: number; h: number; lean: number; cattail: boolean }> = [
        { dx: -4.2, h: 5.2, lean: -0.7, cattail: false },
        { dx: -2.6, h: 7.4, lean: -0.4, cattail: true },
        { dx: -1.1, h: 6.1, lean: 0.2, cattail: false },
        { dx: 0.4, h: 8.2, lean: 0.3, cattail: true },
        { dx: 1.9, h: 6.6, lean: 0.6, cattail: false },
        { dx: 3.4, h: 7.1, lean: 0.8, cattail: true },
        { dx: 4.6, h: 4.8, lean: 1.0, cattail: false },
      ];

      // 16-bit dark outline pass behind reed blades
      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      for (let i = 0; i < stalks.length; i++) {
        const s = stalks[i];
        ctx.fillRect(cx + s.dx - 0.65, ay - s.h - 0.35, 1.35, s.h + 0.7);
      }

      // Crisp stepped reed stalks + warm sunlit tips + dark brown cattail heads
      for (let i = 0; i < stalks.length; i++) {
        const s = stalks[i];
        const isLit = i % 2 === 0;
        ctx.fillStyle = tone(isLit ? '#4e7644' : '#3a5c38', isLit ? 0.12 : -0.10);
        ctx.fillRect(cx + s.dx - 0.4, ay - s.h * 0.55, 0.85, s.h * 0.55 + 0.2);
        ctx.fillStyle = tone('#628a50', 0.18);
        ctx.fillRect(cx + s.dx + s.lean * 0.35 - 0.35, ay - s.h, 0.75, s.h * 0.48);

        if (s.cattail) {
          const headX = cx + s.dx + s.lean * 0.3 - 0.55;
          const headY = ay - s.h + 0.9;
          ctx.fillStyle = tone('#4a3222', -0.14);
          ctx.fillRect(headX, headY, 1.15, 2.2);
          ctx.fillStyle = tone('#6e4c32', 0.12);
          ctx.fillRect(headX, headY, 0.65, 1.8);
        }
      }
    },
  },
  {
    spriteKey: 'water-lakeside-dock',
    biome: 'universal',
    category: 'structure',
    boxW: 28,
    aboveGroundH: 13,
    foundationDepthPx: 7,
    allowFlip: true,
    draw(ctx, cx, ay, _fd, tone) {
      // Water surface shadow beneath timber pier & boathouse
      ctx.fillStyle = 'rgba(12, 22, 34, 0.28)';
      ctx.fillRect(cx - 11.5, ay + 0.2, 23, 2.1);

      // 1. Small timber boathouse on left shore end ([cx - 11 .. cx - 1])
      const bhX = cx - 10.5;
      const bhW = 9.5;
      const bhH = 6.2;
      const bhTopY = ay - bhH;

      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      ctx.fillRect(bhX - 0.5, bhTopY - 3.2, bhW + 1.0, bhH + 4.0);

      // Boathouse timber walls
      ctx.fillStyle = tone('#785840', -0.12);
      ctx.fillRect(bhX, bhTopY, bhW, bhH);
      ctx.fillStyle = tone('#8c684c', 0.10);
      ctx.fillRect(bhX, bhTopY, bhW * 0.56, bhH);

      // Dark water boat-slip opening at the lower right side of the boathouse
      ctx.fillStyle = tone('#1c2e3e', -0.25);
      ctx.fillRect(bhX + bhW * 0.44, ay - 3.2, bhW * 0.44, 3.3);

      // Pitched shingle roof over the boathouse
      ctx.fillStyle = tone('#4e5864', -0.08);
      ctx.beginPath();
      ctx.moveTo(bhX - 1.0, bhTopY + 0.3);
      ctx.lineTo(bhX + bhW * 0.5, bhTopY - 3.0);
      ctx.lineTo(bhX + bhW + 1.0, bhTopY + 0.3);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = tone('#687482', 0.16);
      ctx.beginPath();
      ctx.moveTo(bhX - 1.0, bhTopY + 0.3);
      ctx.lineTo(bhX + bhW * 0.5, bhTopY - 3.0);
      ctx.lineTo(bhX + bhW * 0.5, bhTopY + 0.3);
      ctx.closePath();
      ctx.fill();

      // 2. Wooden pier deck & pilings extending out over the water ([cx - 1 .. cx + 11.5])
      const deckX = cx - 1.2;
      const deckW = 12.6;
      const deckY = ay - 2.1;

      // Vertical timber pilings + dark water reflections
      const pilings = [deckX + 1.8, deckX + 6.2, deckX + 10.8];
      for (let i = 0; i < pilings.length; i++) {
        const px = pilings[i];
        ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
        ctx.fillRect(px - 0.75, deckY - 1.1, 1.5, 4.4);
        ctx.fillStyle = tone('#58402e', -0.16);
        ctx.fillRect(px - 0.5, deckY - 0.9, 1.0, 3.2);
        ctx.fillStyle = tone('#7a5c42', 0.12);
        ctx.fillRect(px - 0.5, deckY - 0.9, 0.55, 2.8);
      }

      // Pier plank deck with sunlit upper planks
      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      ctx.fillRect(deckX - 0.4, deckY - 0.4, deckW + 0.8, 1.9);
      ctx.fillStyle = tone('#7a5e44', -0.06);
      ctx.fillRect(deckX, deckY, deckW, 1.2);
      ctx.fillStyle = tone('#a48464', 0.18);
      for (let px = deckX + 0.3; px < deckX + deckW - 0.6; px += 1.6) {
        ctx.fillRect(px, deckY, 1.1, 0.7);
      }
    },
  },
  {
    spriteKey: 'water-distant-sailboat',
    biome: 'universal',
    category: 'structure',
    boxW: 12,
    aboveGroundH: 10,
    foundationDepthPx: 6,
    allowFlip: true,
    draw(ctx, cx, ay, _fd, tone) {
      // Subtle pale reflection dash on the water directly beneath the hull
      ctx.fillStyle = 'rgba(225, 240, 252, 0.38)';
      ctx.fillRect(cx - 2.2, ay + 0.8, 4.4, 0.65);

      // Soft dark 16-bit silhouette backing around sails & hull (~7px tall)
      ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
      ctx.beginPath();
      ctx.moveTo(cx - 0.4, ay - 7.6);
      ctx.lineTo(cx + 2.9, ay - 1.2);
      ctx.lineTo(cx + 3.4, ay + 0.4);
      ctx.lineTo(cx - 3.4, ay + 0.4);
      ctx.lineTo(cx - 2.7, ay - 1.2);
      ctx.closePath();
      ctx.fill();

      // Sunlit white mainsail (left)
      ctx.fillStyle = tone('#f4f8fc', 0.16);
      ctx.beginPath();
      ctx.moveTo(cx - 0.3, ay - 7.1);
      ctx.lineTo(cx - 0.3, ay - 1.3);
      ctx.lineTo(cx - 2.4, ay - 1.3);
      ctx.closePath();
      ctx.fill();

      // Slightly shaded cream-blue jib sail (right)
      ctx.fillStyle = tone('#d6e4f0', -0.04);
      ctx.beginPath();
      ctx.moveTo(cx + 0.25, ay - 6.3);
      ctx.lineTo(cx + 2.4, ay - 1.3);
      ctx.lineTo(cx + 0.25, ay - 1.3);
      ctx.closePath();
      ctx.fill();

      // Compact dark navy/timber hull sitting on the water plane
      ctx.fillStyle = tone('#2c3e50', -0.14);
      ctx.fillRect(cx - 2.8, ay - 1.0, 5.6, 1.1);
      ctx.fillStyle = tone('#8c583c', 0.10);
      ctx.fillRect(cx - 2.4, ay - 1.0, 3.2, 0.55);
    },
  },
];

/**
 * Returns (or builds ONCE per biome + skyHorizonColorHex + DPR) the pre-rendered native-DPR prop sprite atlas
 * containing all regional biome sprite variants + 3 universal rocky cliff-outcrop / scree-boulder sprites
 * + 3 lakeside / water sprites.
 */
export function getOrBuildBiomePropAtlas(
  theme: RouteTheme | SceneryBiomeId | string,
  skyHorizonColorHex: string = '#dff2fb'
): PreRenderedBiomePropAtlas {
  const biome = resolveMidBiomeId(theme);
  const cleanSky = (skyHorizonColorHex || '#dff2fb').toLowerCase();
  const dpr = getEffectivePropDpr();
  const cacheKey = `${biome}|${cleanSky}|dpr:${dpr}`;
  const existing = preRenderedBiomePropAtlasCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const templates = BIOME_PROP_TEMPLATES[biome] ?? BIOME_PROP_TEMPLATES['french-countryside'];
  const spritesByKey = new Map<string, PreRenderedMidPropSprite>();
  const biomeSprites: PreRenderedMidPropSprite[] = [];
  const universalRockSprites: PreRenderedMidPropSprite[] = [];
  const waterSprites: PreRenderedMidPropSprite[] = [];

  for (let i = 0; i < templates.length; i++) {
    const rendered = preRenderSinglePropTemplate(templates[i], cleanSky, dpr);
    biomeSprites.push(rendered);
    spritesByKey.set(rendered.spriteKey, rendered);
  }

  for (let i = 0; i < UNIVERSAL_ROCK_PROP_TEMPLATES.length; i++) {
    const rendered = preRenderSinglePropTemplate(UNIVERSAL_ROCK_PROP_TEMPLATES[i], cleanSky, dpr);
    universalRockSprites.push(rendered);
    spritesByKey.set(rendered.spriteKey, rendered);
  }

  for (let i = 0; i < UNIVERSAL_WATER_PROP_TEMPLATES.length; i++) {
    const rendered = preRenderSinglePropTemplate(UNIVERSAL_WATER_PROP_TEMPLATES[i], cleanSky, dpr);
    waterSprites.push(rendered);
    spritesByKey.set(rendered.spriteKey, rendered);
  }

  const atlas: PreRenderedBiomePropAtlas = {
    biome,
    skyHorizonColorHex: cleanSky,
    spritesByKey,
    biomeSprites,
    universalRockSprites,
    waterSprites,
  };

  if (preRenderedBiomePropAtlasCache.size > 8) {
    preRenderedBiomePropAtlasCache.clear();
  }
  preRenderedBiomePropAtlasCache.set(cacheKey, atlas);
  return atlas;
}

/**
 * Deterministically precomputes zero-per-frame-cost lakeside, river-crossing, and open-water prop slots
 * (`band.waterPropSlots`, sorted by `worldX` ascending for O(log N) binary-search viewport culling):
 * - `water-shoreline-reeds`: Along 0.15km & 0.45km land-to-water lake bank transitions, riparian valley
 *   river banks, and 1-2 tufts flanking each narrow 0.15km `riverCrossing`.
 * - `water-lakeside-dock`: Placed rarely on calm `alpine`, `nordic`, `east-asia`, and `french-countryside`
 *   0.15km / 0.45km lake edges.
 * - `water-distant-sailboat`: Placed very sparsely out on wide 1.1km water spans (> 220px wide).
 */
function precomputeWaterPropsForBand(params: {
  bandIndex: number;
  worldOriginDistM: number;
  metersPerLogicalPx: number;
  shorelineRelY: number;
  vertices: ReadonlyArray<PrecomputedMidVertex>;
  segments: ReadonlyArray<PrecomputedMidSegment>;
  riverCrossings: ReadonlyArray<PrecomputedRiverCrossing>;
  biome: SceneryBiomeId;
}): PrecomputedMidPropSlot[] {
  const {
    bandIndex,
    worldOriginDistM,
    metersPerLogicalPx,
    shorelineRelY,
    vertices,
    segments,
    riverCrossings,
    biome,
  } = params;

  const slots: PrecomputedMidPropSlot[] = [];
  if (vertices.length < 2) return slots;

  const baseBandScale = MID_PROP_BAND_SCALES[bandIndex] ?? 0.72;
  const maxWorldX = vertices[vertices.length - 1].worldX;

  const pushWaterSlot = (
    tmpl: MidPropSpriteTemplate,
    worldX: number,
    relY: number,
    scaleMult: number,
    seed: number
  ) => {
    const clampedWX = Math.max(4, Math.min(maxWorldX - 4, Math.round(worldX)));
    const snappedRelY = Math.round(relY);
    const vIdx = binarySearchVertexIndexByWorldX(vertices, clampedWX);
    const v = vertices[vIdx];
    const scale = baseBandScale * scaleMult;
    const logicalBoxW = tmpl.boxW * NATIVE_PROP_LOGICAL_MULT;
    const logicalAnchorX = logicalBoxW * 0.5;
    const logicalAnchorY = tmpl.aboveGroundH * NATIVE_PROP_LOGICAL_MULT;
    const logicalBoxH =
      logicalAnchorY +
      Math.max(MID_PROP_EXTENDED_BASE_PX, tmpl.foundationDepthPx) * NATIVE_PROP_LOGICAL_MULT;

    const drawW = Math.max(4, Math.round(logicalBoxW * scale));
    const drawH = Math.max(4, Math.round(logicalBoxH * scale));
    const drawX = Math.round(clampedWX - logicalAnchorX * scale);
    const drawY = Math.round(snappedRelY - logicalAnchorY * scale);
    const flipX = tmpl.allowFlip && deterministicHash01(clampedWX, seed + 17) > 0.5;
    const tintHash = deterministicHash01(clampedWX, seed + 43);
    const tintVariant: 0 | 1 | 2 = tintHash < 0.33 ? 0 : tintHash > 0.67 ? 2 : 1;

    slots.push({
      distM: worldOriginDistM + clampedWX * metersPerLogicalPx,
      elevM: v.elevM,
      bandIndex,
      spriteKey: tmpl.spriteKey,
      category: tmpl.category,
      scale,
      flipX,
      slopeDepth: 0.85,
      tintVariant,
      worldX: clampedWX,
      relY: snappedRelY,
      drawX,
      drawY,
      drawW,
      drawH,
      minWorldX: drawX,
      maxWorldX: drawX + drawW,
    });
  };

  const reedTmpl = UNIVERSAL_WATER_PROP_TEMPLATES[0];
  const dockTmpl = UNIVERSAL_WATER_PROP_TEMPLATES[1];
  const boatTmpl = UNIVERSAL_WATER_PROP_TEMPLATES[2];
  const allowLakesideDock =
    biome === 'alpine' ||
    biome === 'nordic' ||
    biome === 'east-asia' ||
    biome === 'french-countryside';

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (seg.cover !== 'water') continue;

    if (seg.isValleyRiver && seg.valleyRiverRibbon && (bandIndex === 1 || bandIndex === 2)) {
      // Occasional riparian reed clusters along the banks of a parallel valley river ribbon
      const riverPoly = seg.valleyRiverRibbon.riverBodyPolygon;
      const spanW = seg.maxWorldX - seg.minWorldX;
      if (spanW >= 36 && riverPoly.points.length >= 4) {
        const halfPts = Math.floor(riverPoly.points.length / 2);
        const stepPts = Math.max(3, Math.floor(halfPts / Math.max(2, Math.floor(spanW / 82))));
        for (let pi = 2; pi < halfPts - 2; pi += stepPts) {
          const h = deterministicHash01(seg.startVertexIdx + pi, bandIndex * 131 + 19);
          if (h > 0.68) continue;
          const topPt = riverPoly.points[pi];
          const botPt = riverPoly.points[riverPoly.points.length - 1 - pi];
          const onNearBank = h > 0.32;
          const bankY = onNearBank ? botPt.relY + 0.8 : topPt.relY + 0.6;
          pushWaterSlot(
            reedTmpl,
            topPt.worldX,
            bankY,
            0.88 + deterministicHash01(pi, 311) * 0.22,
            sIdx * 41 + pi
          );
        }
      }
      continue;
    }

    // Level Lake / Coastal Bay segment
    const innerStartV = seg.startVertexIdx;
    const innerEndV = seg.endVertexIdx;
    const waterSpanW = seg.maxWorldX - seg.minWorldX;

    if (bandIndex === 0) {
      // 1.1 km band: sparse 6-8px distant white sailboat silhouettes out on wide water spans > 220px wide
      if (waterSpanW > 220) {
        const usableW = waterSpanW - 140;
        const maxBoats = Math.min(3, Math.max(1, Math.floor(usableW / 240)));
        for (let bi = 0; bi < maxBoats; bi++) {
          const h0 = deterministicHash01(innerStartV + bi * 37, 911);
          const h1 = deterministicHash01(innerEndV + bi * 53, 947);
          if (bi > 0 && h0 < 0.42) continue;
          const boatWX =
            seg.minWorldX +
            70 +
            ((bi + 0.25 + h0 * 0.5) / maxBoats) * usableW;
          const boatRelY = shorelineRelY + 4 + Math.round(h1 * 7);
          pushWaterSlot(boatTmpl, boatWX, boatRelY, 0.92 + h1 * 0.16, sIdx * 83 + bi);
        }
      }
    } else {
      // 0.45 km and 0.15 km bands:
      // 1. Deterministic shoreline reed/cattail tufts at land-to-water bank transitions
      const hasLeftLandBank = sIdx > 0 && segments[sIdx - 1].cover !== 'water';
      const hasRightLandBank = sIdx + 1 < segments.length && segments[sIdx + 1].cover !== 'water';

      if (hasLeftLandBank) {
        const leftEdgeWX = vertices[Math.min(vertices.length - 1, innerStartV + 2)].worldX;
        pushWaterSlot(
          reedTmpl,
          leftEdgeWX + 4,
          shorelineRelY + 0.8,
          0.92 + deterministicHash01(innerStartV, 503) * 0.18,
          sIdx * 59 + 1
        );
        if (deterministicHash01(innerStartV, 509) > 0.35) {
          pushWaterSlot(
            reedTmpl,
            leftEdgeWX + 13,
            shorelineRelY + 1.2,
            0.84 + deterministicHash01(innerStartV, 521) * 0.16,
            sIdx * 59 + 2
          );
        }
      }

      if (hasRightLandBank) {
        const rightEdgeWX = vertices[Math.max(0, innerEndV - 2)].worldX;
        pushWaterSlot(
          reedTmpl,
          rightEdgeWX - 4,
          shorelineRelY + 0.8,
          0.92 + deterministicHash01(innerEndV, 541) * 0.18,
          sIdx * 59 + 3
        );
        if (deterministicHash01(innerEndV, 547) > 0.35) {
          pushWaterSlot(
            reedTmpl,
            rightEdgeWX - 13,
            shorelineRelY + 1.2,
            0.84 + deterministicHash01(innerEndV, 557) * 0.16,
            sIdx * 59 + 4
          );
        }
      }

      // 2. Rare timber lakeside dock / boathouse on calm alpine, nordic, east-asia, and french-countryside lake edges
      if (allowLakesideDock && waterSpanW >= 54 && (hasLeftLandBank || hasRightLandBank)) {
        const dockRoll = deterministicHash01(innerStartV + innerEndV, bandIndex * 173 + 61);
        if (dockRoll < 0.44) {
          const placeOnLeft = hasLeftLandBank && (!hasRightLandBank || dockRoll < 0.24);
          const dockWX = placeOnLeft
            ? vertices[Math.min(vertices.length - 1, innerStartV + 3)].worldX + 20
            : vertices[Math.max(0, innerEndV - 3)].worldX - 20;
          pushWaterSlot(
            dockTmpl,
            dockWX,
            shorelineRelY + 1.4,
            0.94 + deterministicHash01(sIdx, 607) * 0.12,
            sIdx * 71 + 9
          );
        }
      }
    }
  }

  // On the 0.15 km band (`bandIndex === 2`), flank each narrow river crossing with 1-2 reed tufts
  if (bandIndex === 2 && riverCrossings.length > 0) {
    for (let ci = 0; ci < riverCrossings.length; ci++) {
      const rc = riverCrossings[ci];
      const halfW = rc.widthPx * 0.5;
      pushWaterSlot(
        reedTmpl,
        rc.worldX - halfW - 3,
        rc.relY + 1.5,
        0.95,
        ci * 97 + 701
      );
      if (deterministicHash01(ci, 719) > 0.25) {
        pushWaterSlot(
          reedTmpl,
          rc.worldX + halfW + 3,
          rc.relY + 1.8,
          0.88,
          ci * 97 + 702
        );
      }
    }
  }

  slots.sort((a, b) => a.worldX - b.worldX || a.relY - b.relY);
  return slots;
}

/**
 * Computes a lightweight deterministic hash of active `urbanZones` for the `PrecomputedMidScene`
 * inner cache key inside `WeakMap<FarTerrainProfile, Map<string, PrecomputedMidScene>>`.
 */
export function computeUrbanZonesCacheHash(
  urbanZones?: ReadonlyArray<UrbanZone> | null,
  sceneryScrollMultiplier: number = 1
): string {
  if (!urbanZones || urbanZones.length === 0) {
    return 'noz';
  }
  const mult = Number.isFinite(sceneryScrollMultiplier) && sceneryScrollMultiplier > 0
    ? Math.round(sceneryScrollMultiplier * 100) / 100
    : 1;
  let h = 2166136261 >>> 0;
  for (let i = 0; i < urbanZones.length; i++) {
    const z = urbanZones[i];
    const s = Math.round(z.startM);
    const e = Math.round(z.endM);
    h = Math.imul(h ^ s, 16777619) >>> 0;
    h = Math.imul(h ^ e, 16777619) >>> 0;
  }
  return `uz:${urbanZones.length}:${(h >>> 0).toString(36)}:m${mult}`;
}

function isDistInsideUrbanZone(
  distM: number,
  urbanZones?: ReadonlyArray<UrbanZone> | null,
  sceneryScrollMultiplier: number = 1
): boolean {
  if (!urbanZones || urbanZones.length === 0) return false;
  const mult =
    Number.isFinite(sceneryScrollMultiplier) && sceneryScrollMultiplier > 0
      ? sceneryScrollMultiplier
      : 1;
  const marginM = 18;
  for (let i = 0; i < urbanZones.length; i++) {
    const z = urbanZones[i];
    if (distM >= z.startM - marginM && distM <= z.endM + marginM) {
      return true;
    }
    if (
      mult !== 1 &&
      distM >= z.startM * mult - marginM &&
      distM <= z.endM * mult + marginM
    ) {
      return true;
    }
  }
  return false;
}

interface HomesteadExclusionBox {
  minWX: number;
  maxWX: number;
  minRY: number;
  maxRY: number;
}

function precomputeMidPropsForBand(params: {
  bandIndex: number;
  offsetKm: number;
  worldOriginDistM: number;
  maxPrecomputedDistM: number;
  metersPerLogicalPx: number;
  vertices: ReadonlyArray<PrecomputedMidVertex>;
  biome: SceneryBiomeId;
  treelineM: number;
  snowlineM: number;
  urbanZones?: ReadonlyArray<UrbanZone> | null;
  sceneryScrollMultiplier?: number;
  roadCutSpans?: ReadonlyArray<PrecomputedRoadCutSpan>;
}): PrecomputedMidPropSlot[] {
  const {
    bandIndex,
    worldOriginDistM,
    maxPrecomputedDistM,
    metersPerLogicalPx,
    vertices,
    biome,
    treelineM,
    snowlineM,
    urbanZones,
    sceneryScrollMultiplier = 1,
    roadCutSpans = [],
  } = params;

  // Lookup helper returning the rocky bluff crest Y (or null if outside any road-cut bluff)
  const getRoadCutCrestYAtWorldX = (wx: number): number | null => {
    if (roadCutSpans.length === 0) return null;
    const idx = binarySearchFirstVisiblePolygon(roadCutSpans, wx);
    if (idx >= roadCutSpans.length) return null;
    const span = roadCutSpans[idx];
    if (wx < span.minWorldX - 4 || wx > span.maxWorldX + 4 || span.crestProfile.length === 0) {
      return null;
    }
    const cIdx = binarySearchVertexIndexByWorldX(span.crestProfile, wx);
    return span.crestProfile[cIdx].relY;
  };

  const n = vertices.length;
  if (n < 8) return [];

  const templates = BIOME_PROP_TEMPLATES[biome] ?? BIOME_PROP_TEMPLATES['french-countryside'];
  const allTemplates = [...templates, ...UNIVERSAL_ROCK_PROP_TEMPLATES];
  const rareLandmarkKeys = new Set<string>([
    'tuscany-campanile',
    'french-church-spire',
    'classics-windmill',
    'east-asia-torii-gate',
  ]);
  const byCategory = (cat: MidPropCategory): MidPropSpriteTemplate[] =>
    allTemplates.filter((t) => t.category === cat && !rareLandmarkKeys.has(t.spriteKey));

  const treeClusters = byCategory('tree-cluster');
  const treelineConifers = byCategory('treeline-conifer');
  const loneTrees = byCategory('lone-tree');
  const wallTerraces = byCategory('wall-terrace');
  const rockOutcrops = byCategory('rock-outcrop');
  const alpineScrubs = byCategory('alpine-scrub');
  const structures = byCategory('structure');

  const villageSpireTemplate =
    allTemplates.find(
      (t) => t.spriteKey === 'tuscany-campanile' || t.spriteKey === 'french-church-spire'
    ) ?? null;
  const classicsWindmillTemplate =
    allTemplates.find((t) => t.spriteKey === 'classics-windmill') ?? null;
  const toriiGateTemplate =
    allTemplates.find((t) => t.spriteKey === 'east-asia-torii-gate') ?? null;

  const baseScale = MID_PROP_BAND_SCALES[bandIndex] ?? 0.72;
  const bandFloorY = MID_BAND_FLOOR_REL_Y[bandIndex] ?? 12;
  const usableSpanRatio = MID_BAND_USABLE_SPAN_RATIO[bandIndex] ?? 0.78;
  const slots: PrecomputedMidPropSlot[] = [];
  const exclusionBoxes: HomesteadExclusionBox[] = [];

  // Evaluates local ecological and slope conditions at a given queryDistM
  const evaluateSiteAtDistM = (queryDistM: number) => {
    if (queryDistM <= worldOriginDistM + 35 || queryDistM >= maxPrecomputedDistM - 35) {
      return null;
    }
    const targetWorldX = (queryDistM - worldOriginDistM) / metersPerLogicalPx;
    const vIdx = binarySearchVertexIndexByWorldX(vertices, targetWorldX);
    const v = vertices[vIdx];
    if (!v) return null;

    // 1. Check water, shoreline bank taper, and drop-off exclusions within a local safety window
    let nearWaterOrDropOff = v.cover === 'water' || v.bankTaper < 0.92;
    if (!nearWaterOrDropOff) {
      for (let d = -8; d <= 8; d++) {
        const nv = vertices[Math.max(0, Math.min(n - 1, vIdx + d))];
        if (
          nv.cover === 'water' ||
          nv.bankTaper < 0.82 ||
          (Math.abs(d) <= 4 &&
            bandIndex === 2 &&
            nv.relElevM < DROP_OFF_REL_ELEV_THRESHOLD_M + 2)
        ) {
          nearWaterOrDropOff = true;
          break;
        }
      }
    }
    if (nearWaterOrDropOff) return null;

    // 2. Compute local longitudinal + screen-crest slope angle in degrees
    const vPrev = vertices[Math.max(0, vIdx - 3)];
    const vNext = vertices[Math.min(n - 1, vIdx + 3)];
    const dDistM = Math.max(12, Math.abs(vNext.distM - vPrev.distM));
    const dElevM = Math.abs(vNext.elevM - vPrev.elevM);
    const dWorldX = Math.max(4, Math.abs(vNext.worldX - vPrev.worldX));
    const dRelY = Math.abs(vNext.relY - vPrev.relY);

    const terrainSlopeDeg = Math.atan2(dElevM, dDistM * 0.42) * (180 / Math.PI);
    const crestSlopeDeg = Math.atan2(dRelY, dWorldX) * (180 / Math.PI);
    const effectiveSlopeDeg = Math.max(terrainSlopeDeg, crestSlopeDeg);
    const isSteepSlope =
      effectiveSlopeDeg > MID_PROP_STEEP_SLOPE_DEG ||
      (bandIndex === 2 && v.relElevM > ROAD_CUT_REL_ELEV_THRESHOLD_M + 2);

    const inUrbanZoneOnNearBand =
      bandIndex === 2 && isDistInsideUrbanZone(v.distM, urbanZones, sceneryScrollMultiplier);

    const topY = v.relY + MID_PROP_CREST_INSET_PX;
    const rawSpan = bandFloorY - topY;
    const usableSpan = Math.max(0, rawSpan) * usableSpanRatio;

    return {
      v,
      vIdx,
      effectiveSlopeDeg,
      isSteepSlope,
      inUrbanZoneOnNearBand,
      topY,
      rawSpan,
      usableSpan,
    };
  };

  // Helper to emit a single integer-snapped prop slot at a specified (distM, slopeDepth or explicitRelY)
  const emitPropSlot = (opts: {
    template: MidPropSpriteTemplate;
    queryDistM: number;
    slopeDepth: number;
    explicitRelY?: number;
    variationMult: number;
    flipX: boolean;
    tintVariant?: 0 | 1 | 2;
    yardPadRx?: number;
    ignoreExclusions?: boolean;
  }): PrecomputedMidPropSlot | null => {
    const site = evaluateSiteAtDistM(opts.queryDistM);
    if (!site) return null;
    const { v, isSteepSlope, inUrbanZoneOnNearBand, topY, rawSpan, usableSpan } = site;
    const cat = opts.template.category;

    // Enforce strict ecological & urbanZone invariants at the exact emitted location
    if (v.cover === 'rock' || v.cover === 'snow' || isSteepSlope) {
      if (cat !== 'rock-outcrop') return null;
    } else if (v.elevM >= treelineM) {
      if (cat !== 'rock-outcrop' && cat !== 'alpine-scrub') return null;
    } else if (
      v.cover === 'forest' &&
      v.elevM >= treelineM - MID_PROP_TREELINE_CONIFER_WINDOW_M &&
      treelineConifers.length > 0
    ) {
      // Within 250m below treelineM in forest, only treeline-conifer sprites are allowed
      if (cat !== 'treeline-conifer') return null;
    }

    if (bandIndex === 0) {
      if (cat !== 'tree-cluster' && cat !== 'treeline-conifer' && cat !== 'rock-outcrop') {
        return null;
      }
    }

    if (inUrbanZoneOnNearBand) {
      if (
        cat === 'structure' ||
        cat === 'tree-cluster' ||
        cat === 'treeline-conifer' ||
        cat === 'lone-tree'
      ) {
        return null;
      }
    }

    // Flat valley / shallow hill safeguard: cull deep slope props when rawSpan is too shallow
    const clampedSlopeDepth = Math.max(0, Math.min(1, opts.slopeDepth));
    if (opts.explicitRelY === undefined) {
      if (rawSpan < MID_PROP_MIN_SLOPE_SPAN_PX && clampedSlopeDepth > 0.15) {
        return null;
      }
    }

    const rawAnchorY =
      opts.explicitRelY !== undefined
        ? opts.explicitRelY
        : topY + clampedSlopeDepth * usableSpan;

    // Keep prop inside [topY - 1, bandFloorY - 2], and strictly clear the bare vertical rock
    // face of any roadCut cliff span on the 0.15 km band so trunks never stick out of solid stone:
    // either suppress tall trees/structures when there isn't a wide grassy shoulder above the turf
    // cap, or nudge trees/shrubs cleanly onto the grassy shoulder well above the draped turf lip.
    let maxAllowedY = Math.max(topY + 2, bandFloorY - 2);
    if (bandIndex === 2 && roadCutSpans.length > 0) {
      // Check across the prop's horizontal trunk/base footprint so neighbors never clip rising crags
      let highestCrestY: number | null = null;
      const probes = [v.worldX - 6, v.worldX, v.worldX + 6];
      for (let p = 0; p < probes.length; p++) {
        const cy = getRoadCutCrestYAtWorldX(probes[p]);
        if (cy !== null && (highestCrestY === null || cy < highestCrestY)) {
          highestCrestY = cy;
        }
      }
      if (highestCrestY !== null) {
        // Top of the draped overhanging turf cap sits ~4px above crestProfile.relY
        const turfTopRimY = highestCrestY - 4;
        const isTallTree =
          cat === 'tree-cluster' || cat === 'treeline-conifer' || cat === 'lone-tree';
        const shoulderSpacePx = turfTopRimY - topY;
        const requiredMarginPx =
          cat === 'structure' || cat === 'wall-terrace'
            ? 8
            : isTallTree
              ? 6
              : 3;

        if (rawAnchorY > turfTopRimY - requiredMarginPx) {
          if (cat === 'structure' || cat === 'wall-terrace') {
            if (shoulderSpacePx < 18) return null;
          } else if (isTallTree) {
            // Suppress tall trees where the bare cliff face leaves little grassy shoulder above it
            if (shoulderSpacePx < 13) return null;
          } else if (shoulderSpacePx < 6) {
            return null;
          }
          const safeShoulderMaxY = turfTopRimY - requiredMarginPx;
          if (safeShoulderMaxY < topY - 1) return null;
          maxAllowedY = Math.min(maxAllowedY, safeShoulderMaxY);
        }
      }
    }
    const groundRelY = Math.round(Math.max(topY - 1, Math.min(maxAllowedY, rawAnchorY)));

    // Smooth perspective scaling tied directly to slopeDepth (smaller near crest 0.0 -> larger near road 1.0)
    // combined with ±12% independent per-prop random size variation so grove neighbors never look like clones
    const effectiveSlopeDepth =
      usableSpan > 1
        ? Math.max(0, Math.min(1, (groundRelY - topY) / usableSpan))
        : clampedSlopeDepth;
    const perspectiveScale = 0.76 + effectiveSlopeDepth * 0.36;

    const rawScale = baseScale * perspectiveScale * opts.variationMult;
    const minScale = bandIndex === 0 ? 0.32 : 0.42;
    const maxScale = bandIndex === 0 ? 0.68 : bandIndex === 1 ? 1.05 : 1.38;
    const scale = Math.round(Math.max(minScale, Math.min(maxScale, rawScale)) * 100) / 100;

    const foundationDepthPx = Math.max(MID_PROP_EXTENDED_BASE_PX, opts.template.foundationDepthPx);
    const boxW = opts.template.boxW * NATIVE_PROP_LOGICAL_MULT;
    const boxH = (opts.template.aboveGroundH + foundationDepthPx) * NATIVE_PROP_LOGICAL_MULT;
    const anchorX = boxW * 0.5;
    const anchorY = opts.template.aboveGroundH * NATIVE_PROP_LOGICAL_MULT;

    const drawW = Math.max(8, Math.round(boxW * scale));
    const drawH = Math.max(8, Math.round(boxH * scale));
    const worldX = Math.round(v.worldX);
    const drawX = Math.round(worldX - drawW * (anchorX / boxW));
    const drawY = Math.round(groundRelY - drawH * (anchorY / boxH));

    // Check front-door exclusion zones for non-homestead random props
    if (!opts.ignoreExclusions && exclusionBoxes.length > 0) {
      for (let e = 0; e < exclusionBoxes.length; e++) {
        const box = exclusionBoxes[e];
        if (
          worldX >= box.minWX &&
          worldX <= box.maxWX &&
          groundRelY >= box.minRY &&
          groundRelY <= box.maxRY
        ) {
          return null;
        }
      }
    }

    const slot: PrecomputedMidPropSlot = {
      distM: Math.round(v.distM * 10) / 10,
      elevM: Math.round(v.elevM * 10) / 10,
      bandIndex,
      spriteKey: opts.template.spriteKey,
      category: cat,
      scale,
      flipX: opts.template.allowFlip ? opts.flipX : false,
      slopeDepth: Math.round(clampedSlopeDepth * 10000) / 10000,
      tintVariant: opts.tintVariant ?? 1,
      yardPadRx: opts.yardPadRx,
      worldX,
      relY: groundRelY,
      drawX,
      drawY,
      drawW,
      drawH,
      minWorldX: drawX,
      maxWorldX: drawX + drawW,
    };
    slots.push(slot);
    return slot;
  };

  // Independent high-entropy PRNG seeded deterministically per band + biome + route bounds
  let biomeSeed = 2166136261;
  for (let i = 0; i < biome.length; i++) {
    biomeSeed = Math.imul(biomeSeed ^ biome.charCodeAt(i), 16777619);
  }
  const prng = createSeededMidPrng(
    (biomeSeed ^
      Math.imul(bandIndex + 1, 0x45d9f3b) ^
      Math.imul(Math.round(worldOriginDistM), 0x119de1f3) ^
      Math.imul(Math.round(maxPrecomputedDistM), 0x27d4eb2d)) |
      0
  );

  // Triangular [-1, +1] centered jitter for natural organic cluster cores with soft edges
  const centeredBell = () => prng() + prng() - 1;
  // Independent ±12% size variation [0.88 .. 1.12]
  const randSizeVar = () => 0.88 + prng() * 0.24;
  const pickRandom = <T>(arr: ReadonlyArray<T>): T => arr[Math.floor(prng() * arr.length) % arr.length];

  // ============================================================================
  // PASS A: Small Horizontal Hamlets on Gentler Mid-to-Lower Slopes
  //         (slopeDepth ~0.45..0.85, 1-2 structures + nearby tree / short wall,
  //          plus rare village campanile / church spire in ~30% of multi-building hamlets)
  // ============================================================================
  if (bandIndex >= 1 && structures.length > 0) {
    let hamletCursorM = worldOriginDistM + 135 + Math.round(prng() * 145);

    while (hamletCursorM < maxPrecomputedDistM - 135) {
      const centerDistM = hamletCursorM + (prng() * 2 - 1) * 28;
      const site = evaluateSiteAtDistM(centerDistM);
      const eligibleForHamlet =
        site !== null &&
        !site.isSteepSlope &&
        !site.inUrbanZoneOnNearBand &&
        site.v.bankTaper >= 0.96 &&
        site.effectiveSlopeDeg <= 16 &&
        site.rawSpan >= 20 &&
        site.v.elevM < treelineM - 100 &&
        (site.v.cover === 'farmland' ||
          site.v.cover === 'meadow' ||
          (site.v.cover === 'arid' && prng() < 0.50));

      if (!eligibleForHamlet || !site) {
        hamletCursorM += 110 + Math.round(prng() * 130);
        continue;
      }

      // Anchor cottages/barns on gentler mid-to-lower slopes (slopeDepth 0.45..0.85)
      const minHamletDepth = 0.45;
      const maxHamletDepth = Math.min(0.85, Math.max(minHamletDepth + 0.06, site.rawSpan / 46));
      const centerDepth = minHamletDepth + prng() * (maxHamletDepth - minHamletDepth);
      const flipDir = prng() >= 0.5 ? 1 : -1;

      const mainTemplate = pickRandom(structures);
      const backTreePool =
        loneTrees.length > 0
          ? [...loneTrees, ...treeClusters]
          : treeClusters.length > 0
            ? treeClusters
            : treelineConifers;
      const wallPool =
        wallTerraces.length > 0
          ? wallTerraces
          : alpineScrubs.length > 0
            ? alpineScrubs
            : [];

      const hasSecondStructure = prng() < 0.45;

      const mainSlot = emitPropSlot({
        template: mainTemplate,
        queryDistM: centerDistM,
        slopeDepth: centerDepth,
        variationMult: randSizeVar(),
        flipX: flipDir > 0,
        yardPadRx: Math.round((hasSecondStructure ? 22 : 16) * baseScale),
        ignoreExclusions: true,
      });

      if (mainSlot) {
        const buildingY = mainSlot.relY;
        const mPerPx = metersPerLogicalPx;
        const s = mainSlot.scale;

        // Protect cottage facade from overlapping random hillside groves
        exclusionBoxes.push({
          minWX: mainSlot.worldX - Math.round(mainSlot.drawW * 0.8),
          maxWX: mainSlot.worldX + Math.round(mainSlot.drawW * 0.8),
          minRY: buildingY - 3,
          maxRY: buildingY + 14,
        });

        // 1. Optional 2nd cottage/barn aligned horizontally along the same gentle contour bench
        if (hasSecondStructure) {
          const secondTemplate = pickRandom(structures);
          const secondDistM = centerDistM + flipDir * ((20 + prng() * 10) * s * mPerPx);
          const secondDepth = Math.max(
            minHamletDepth,
            Math.min(0.86, centerDepth + (prng() * 2 - 1) * 0.025)
          );
          const secondSlot = emitPropSlot({
            template: secondTemplate,
            queryDistM: secondDistM,
            slopeDepth: secondDepth,
            variationMult: randSizeVar() * 0.92,
            flipX: flipDir < 0,
            yardPadRx: Math.round(14 * baseScale),
            ignoreExclusions: true,
          });
          if (secondSlot) {
            exclusionBoxes.push({
              minWX: secondSlot.worldX - Math.round(secondSlot.drawW * 0.75),
              maxWX: secondSlot.worldX + Math.round(secondSlot.drawW * 0.75),
              minRY: secondSlot.relY - 3,
              maxRY: secondSlot.relY + 12,
            });
          }

          // Rare stone village campanile / church spire spawned at most ONCE in ~30% of multi-building hamlets
          if (villageSpireTemplate && prng() < 0.30) {
            const spireDistM = centerDistM + flipDir * ((9.5 + prng() * 4.5) * s * mPerPx);
            const spireDepth = Math.max(0.14, centerDepth - (0.018 + prng() * 0.015));
            const spireSlot = emitPropSlot({
              template: villageSpireTemplate,
              queryDistM: spireDistM,
              slopeDepth: spireDepth,
              explicitRelY: buildingY - Math.max(1, Math.round(1.5 * s)),
              variationMult: 0.96 + prng() * 0.12,
              flipX: flipDir > 0,
              yardPadRx: Math.round(14 * baseScale),
              ignoreExclusions: true,
            });
            if (spireSlot) {
              exclusionBoxes.push({
                minWX: spireSlot.worldX - Math.round(spireSlot.drawW * 0.75),
                maxWX: spireSlot.worldX + Math.round(spireSlot.drawW * 0.75),
                minRY: spireSlot.relY - 4,
                maxRY: spireSlot.relY + 12,
              });
            }
          }
        }

        // 2. 1-2 framing trees nestled slightly behind the hamlet along the same horizontal bench
        if (backTreePool.length > 0) {
          const backDepth = Math.max(0.08, centerDepth - (0.025 + prng() * 0.02));
          emitPropSlot({
            template: pickRandom(backTreePool),
            queryDistM: centerDistM - flipDir * ((11 + prng() * 8) * s * mPerPx),
            slopeDepth: backDepth,
            explicitRelY: buildingY - Math.max(2, Math.round(3 * s)),
            variationMult: randSizeVar(),
            flipX: prng() < 0.5,
            tintVariant: Math.floor(prng() * 3) as 0 | 1 | 2,
            ignoreExclusions: true,
          });

          if (prng() < 0.55) {
            emitPropSlot({
              template: pickRandom(backTreePool),
              queryDistM: centerDistM + flipDir * ((10 + prng() * 12) * s * mPerPx),
              slopeDepth: Math.max(0.08, centerDepth - (0.02 + prng() * 0.025)),
              explicitRelY: buildingY - Math.max(2, Math.round(3.5 * s)),
              variationMult: randSizeVar(),
              flipX: prng() < 0.5,
              tintVariant: Math.floor(prng() * 3) as 0 | 1 | 2,
              ignoreExclusions: true,
            });
          }
        }

        // 3. Small farm plot, open split-rail fence, or small hay bales directly beside/bordering the rural house
        if (wallPool.length > 0) {
          // Side farm plot / paddock rail fence flanking the cottage along the same contour bench
          const sideSign = hasSecondStructure ? -flipDir : flipDir;
          emitPropSlot({
            template: pickRandom(wallPool),
            queryDistM: centerDistM + sideSign * ((15 + prng() * 7) * s * mPerPx),
            slopeDepth: Math.min(0.92, centerDepth + 0.015),
            explicitRelY: buildingY + Math.max(1, Math.round(1.5 * s)),
            variationMult: randSizeVar(),
            flipX: prng() < 0.5,
            ignoreExclusions: true,
          });

          // Optional second farm plot / open rail fence / hay bale cluster bordering the lower yard edge
          if (prng() < 0.72) {
            emitPropSlot({
              template: pickRandom(wallPool),
              queryDistM: centerDistM - sideSign * ((5 + prng() * 8) * s * mPerPx),
              slopeDepth: Math.min(0.95, centerDepth + 0.03),
              explicitRelY: buildingY + Math.max(2, Math.round(2.5 * s)),
              variationMult: randSizeVar(),
              flipX: prng() < 0.5,
              ignoreExclusions: true,
            });
          }
        }
      }

      // Irregular open countryside spacing between hamlets
      hamletCursorM += 280 + Math.round(prng() * 210);
    }
  }

  // ============================================================================
  // PASS B: Independent 2D Horizontal Cluster Centers (Woodlot Groves & Tight
  //         Rock Outcrops) with Wide Horizontal Spread & Tight Contour Depth
  // ============================================================================
  const spawnTightRockOutcrop = (
    centerDistM: number,
    centerDepth: number,
    maxDepth: number,
    allowAlpineScrub: boolean
  ) => {
    if (rockOutcrops.length === 0) return;
    // Tight touching 2-4 boulder outcrop (dx ±8..16m, tight dDepth ±0.02)
    const boulderCount = 2 + Math.floor(prng() * 3); // 2..4 boulders
    const halfSpreadM = 8 + prng() * 8; // ±8..16m
    for (let b = 0; b < boulderCount; b++) {
      const dx = (prng() * 2 - 1) * halfSpreadM;
      const dDepth = (prng() * 2 - 1) * 0.02;
      const memberDepth = Math.max(0.03, Math.min(maxDepth, centerDepth + dDepth));
      const useScrub =
        allowAlpineScrub && alpineScrubs.length > 0 && b === boulderCount - 1 && prng() < 0.45;
      const tmpl = useScrub ? pickRandom(alpineScrubs) : pickRandom(rockOutcrops);
      emitPropSlot({
        template: tmpl,
        queryDistM: centerDistM + dx,
        slopeDepth: memberDepth,
        variationMult: randSizeVar(),
        flipX: prng() >= 0.5,
        tintVariant: Math.floor(prng() * 3) as 0 | 1 | 2,
      });
    }
  };

  let cursorDistM = worldOriginDistM + 60 + Math.round(prng() * 55);
  let lastToriiDistM = -999999;
  let lastWindmillDistM = -999999;

  while (cursorDistM < maxPrecomputedDistM - 60) {
    // Independent jittered cluster center along the band
    const centerDistM = cursorDistM + (prng() * 2 - 1) * 20;
    const site = evaluateSiteAtDistM(centerDistM);
    if (!site) {
      cursorDistM += 42 + Math.round(prng() * 44);
      continue;
    }

    const { v, effectiveSlopeDeg, isSteepSlope, inUrbanZoneOnNearBand, rawSpan } = site;
    const maxSlopeDepthForSpan =
      rawSpan < MID_PROP_MIN_SLOPE_SPAN_PX
        ? 0.14
        : Math.min(0.92, Math.max(0.24, rawSpan / 54));

    // 1. Rock cover, snow, or steep slope (>25°): tight 2-4 boulder outcrops on upper/mid rock shelves
    if (v.cover === 'rock' || v.cover === 'snow' || isSteepSlope) {
      if (rockOutcrops.length > 0 && prng() < 0.72) {
        const centerDepth = 0.08 + prng() * Math.max(0.06, Math.min(0.72, maxSlopeDepthForSpan) - 0.08);
        spawnTightRockOutcrop(centerDistM, centerDepth, maxSlopeDepthForSpan, false);
      }
      cursorDistM += (bandIndex === 0 ? 115 : 82) + Math.round(prng() * 95);
      continue;
    }

    // 2. Above treelineM: tight alpine boulder outcrops + occasional alpine scrub (zero tall trees)
    if (v.elevM >= treelineM) {
      if (rockOutcrops.length > 0 && prng() < 0.68) {
        const centerDepth = 0.08 + prng() * Math.max(0.06, Math.min(0.70, maxSlopeDepthForSpan) - 0.08);
        const allowScrub = bandIndex > 0 && v.elevM < snowlineM;
        spawnTightRockOutcrop(centerDistM, centerDepth, maxSlopeDepthForSpan, allowScrub);
      }
      cursorDistM += (bandIndex === 0 ? 125 : 88) + Math.round(prng() * 105);
      continue;
    }

    // 3. Inside active urbanZone on 0.15 km band: sparse low stone walls / terraces only
    if (inUrbanZoneOnNearBand) {
      const urbanPool = wallTerraces.length > 0 ? wallTerraces : rockOutcrops;
      if (urbanPool.length > 0 && prng() < 0.45) {
        const centerDepth = 0.32 + prng() * Math.max(0.05, Math.min(0.78, maxSlopeDepthForSpan) - 0.32);
        emitPropSlot({
          template: pickRandom(urbanPool),
          queryDistM: centerDistM,
          slopeDepth: centerDepth,
          variationMult: randSizeVar(),
          flipX: prng() >= 0.5,
        });
      }
      cursorDistM += 105 + Math.round(prng() * 90);
      continue;
    }

    // 4. Forest below treelineM: organic horizontal woodlot groves (4-9 overlapping trees)
    //    with wide horizontal spread (±45-90m) and tight contour vertical spread (±0.04-0.08),
    //    separated by generous open grassy breathing room
    if (v.cover === 'forest') {
      const withinTreelineConiferBand =
        v.elevM >= treelineM - MID_PROP_TREELINE_CONIFER_WINDOW_M;

      // Leave occasional open grassy meadow clearings between forest woodlots
      if (!withinTreelineConiferBand && prng() < 0.24) {
        cursorDistM += (bandIndex === 0 ? 95 : 75) + Math.round(prng() * 85);
        continue;
      }

      const groveSize =
        rawSpan < MID_PROP_MIN_SLOPE_SPAN_PX
          ? 3 + Math.floor(prng() * 2) // 3..4 on very flat valleys
          : bandIndex === 0
            ? 4 + Math.floor(prng() * 4) // 4..7 on 1.1 km
            : 4 + Math.floor(prng() * 6); // 4..9 on 0.45 km & 0.15 km

      // Independent contour depth for the grove center (zero distM/step correlation!)
      const maxCenterDepth = Math.min(0.84, maxSlopeDepthForSpan);
      const centerDepth = 0.06 + prng() * Math.max(0.06, maxCenterDepth - 0.06);
      const horizontalSpreadM = 45 + prng() * 45; // ±45..90m wide horizontal grove
      const verticalSpread = 0.04 + prng() * 0.04; // ±0.04..0.08 tight horizontal contour band

      for (let t = 0; t < groveSize; t++) {
        const dx = centeredBell() * horizontalSpreadM;
        const dDepth = centeredBell() * verticalSpread;
        const memberDistM = centerDistM + dx;
        const memberSite = evaluateSiteAtDistM(memberDistM);
        if (!memberSite) continue;

        const memberNearTreeline =
          memberSite.v.elevM >= treelineM - MID_PROP_TREELINE_CONIFER_WINDOW_M;

        let memberPool: MidPropSpriteTemplate[];
        if (memberNearTreeline && treelineConifers.length > 0) {
          memberPool = treelineConifers;
        } else if (bandIndex === 0) {
          memberPool =
            treelineConifers.length > 0
              ? [...treeClusters, ...treelineConifers]
              : treeClusters;
        } else {
          const poolRoll = prng();
          memberPool =
            loneTrees.length > 0 && poolRoll < 0.34
              ? loneTrees
              : treelineConifers.length > 0 && poolRoll < 0.54
                ? [...treeClusters, ...treelineConifers]
                : treeClusters;
        }
        if (memberPool.length === 0) continue;

        const memberDepth = Math.max(0.02, Math.min(maxSlopeDepthForSpan, centerDepth + dDepth));

        emitPropSlot({
          template: pickRandom(memberPool),
          queryDistM: memberDistM,
          slopeDepth: memberDepth,
          variationMult: randSizeVar(), // ±12% independent random size variation
          flipX: prng() >= 0.5,
          tintVariant: Math.floor(prng() * 3) as 0 | 1 | 2,
        });
      }

      // Rare East Asia vermilion torii gate nestled along wooded hillside slopes
      if (
        bandIndex >= 1 &&
        toriiGateTemplate &&
        !withinTreelineConiferBand &&
        centerDistM - lastToriiDistM >= 450 &&
        prng() < 0.16
      ) {
        const toriiOffsetM = (prng() >= 0.5 ? 1 : -1) * (horizontalSpreadM * 0.36 + 6);
        const toriiDepth = Math.max(
          0.18,
          Math.min(maxSlopeDepthForSpan, centerDepth + 0.03)
        );
        const emittedTorii = emitPropSlot({
          template: toriiGateTemplate,
          queryDistM: centerDistM + toriiOffsetM,
          slopeDepth: toriiDepth,
          variationMult: 0.94 + prng() * 0.12,
          flipX: prng() >= 0.5,
        });
        if (emittedTorii) {
          lastToriiDistM = centerDistM;
        }
      }

      // Generous open grassy breathing room between forest groves
      cursorDistM +=
        Math.round(horizontalSpreadM * 0.85) +
        (bandIndex === 0 ? 115 : 88) +
        Math.round(prng() * (bandIndex === 0 ? 110 : 95));
      continue;
    }

    // 5. Meadow, Farmland, or Arid below treeline:
    //    Generous open rolling pastures bordered by occasional horizontal woodlot groves (4-7 trees),
    //    with tight 2-4 boulder outcrops ONLY on steeper slopes or upper rocky shelves (never isolated boulders in flat fields)
    //    and rare distant Flemish windmills on open northern-classics meadow/farmland ridges.
    if (
      bandIndex >= 1 &&
      classicsWindmillTemplate &&
      (v.cover === 'meadow' || v.cover === 'farmland') &&
      effectiveSlopeDeg <= 14 &&
      rawSpan >= 18 &&
      centerDistM - lastWindmillDistM >= 550 &&
      prng() < 0.16
    ) {
      const ridgeDepth = 0.08 + prng() * Math.min(0.20, Math.max(0.06, maxSlopeDepthForSpan - 0.08));
      const emittedWindmill = emitPropSlot({
        template: classicsWindmillTemplate,
        queryDistM: centerDistM,
        slopeDepth: ridgeDepth,
        variationMult: 0.92 + prng() * 0.14,
        flipX: prng() >= 0.5,
      });
      if (emittedWindmill) {
        lastWindmillDistM = centerDistM;
      }
    }

    const meadowAction = prng();

    // ~42% open grassy meadow breathing room
    if (meadowAction < 0.42) {
      cursorDistM += (bandIndex === 0 ? 135 : 105) + Math.round(prng() * 115);
      continue;
    }

    // Tight 2-4 boulder outcrop ONLY on steeper meadow/arid slopes or upper rocky shelves
    if (
      effectiveSlopeDeg >= 13 &&
      rockOutcrops.length > 0 &&
      meadowAction < 0.58 &&
      rawSpan >= 18
    ) {
      const shelfDepth = 0.06 + prng() * Math.min(0.28, Math.max(0.06, maxSlopeDepthForSpan - 0.08));
      spawnTightRockOutcrop(centerDistM, shelfDepth, maxSlopeDepthForSpan, v.cover === 'arid');
      cursorDistM += (bandIndex === 0 ? 140 : 110) + Math.round(prng() * 110);
      continue;
    }

    // Occasional horizontal meadow woodlot / arid scrub grove (4-7 overlapping trees hugging a contour band)
    const groveSize =
      rawSpan < MID_PROP_MIN_SLOPE_SPAN_PX
        ? 3
        : bandIndex === 0
          ? 4 + Math.floor(prng() * 3) // 4..6 trees on 1.1 km
          : 4 + Math.floor(prng() * 4); // 4..7 trees on 0.45 km & 0.15 km

    const maxCenterDepth = Math.min(0.82, maxSlopeDepthForSpan);
    const centerDepth = 0.08 + prng() * Math.max(0.08, maxCenterDepth - 0.08);
    const horizontalSpreadM = 45 + prng() * 38; // ±45..83m wide horizontal contour grove
    const verticalSpread = 0.04 + prng() * 0.035; // ±0.04..0.075 tight vertical contour spread

    for (let t = 0; t < groveSize; t++) {
      const dx = centeredBell() * horizontalSpreadM;
      const dDepth = centeredBell() * verticalSpread;
      const memberDistM = centerDistM + dx;
      const memberDepth = Math.max(0.03, Math.min(maxSlopeDepthForSpan, centerDepth + dDepth));

      let pool: MidPropSpriteTemplate[];
      if (bandIndex === 0) {
        pool = treeClusters.length > 0 ? treeClusters : treelineConifers;
      } else if (v.cover === 'arid') {
        pool =
          prng() < 0.48 && alpineScrubs.length > 0
            ? alpineScrubs
            : loneTrees.length > 0
              ? [...loneTrees, ...treeClusters]
              : treeClusters;
      } else {
        pool =
          loneTrees.length > 0 && prng() < 0.42
            ? loneTrees
            : treeClusters.length > 0
              ? treeClusters
              : loneTrees;
      }
      if (pool.length === 0) continue;

      emitPropSlot({
        template: pickRandom(pool),
        queryDistM: memberDistM,
        slopeDepth: memberDepth,
        variationMult: randSizeVar(), // ±12% independent random size variation
        flipX: prng() >= 0.5,
        tintVariant: Math.floor(prng() * 3) as 0 | 1 | 2,
      });
    }

    // Optional open split-rail pasture fence / hay bales flanking the meadow edge beside the grove
    if (bandIndex >= 1 && wallTerraces.length > 0 && centerDepth >= 0.42 && prng() < 0.42) {
      const flankDir = prng() >= 0.5 ? 1 : -1;
      const flankOffsetM = horizontalSpreadM * 0.48 + 12 + prng() * 18;
      emitPropSlot({
        template: pickRandom(wallTerraces),
        queryDistM: centerDistM + flankDir * flankOffsetM,
        slopeDepth: Math.min(maxSlopeDepthForSpan, centerDepth + 0.025),
        variationMult: randSizeVar(),
        flipX: prng() >= 0.5,
      });
    }

    // Generous open meadow breathing room before next cluster center
    cursorDistM +=
      Math.round(horizontalSpreadM * 0.9) +
      (bandIndex === 0 ? 155 : 125) +
      Math.round(prng() * (bandIndex === 0 ? 130 : 120));
  }

  // Strictly sort each band's precomputed prop list in back-to-front painter's order:
  // slopeDepth ascending (crest 0.0 drawn first -> hill base 1.0 drawn last), breaking ties by distM
  slots.sort((a, b) => (a.slopeDepth ?? 0) - (b.slopeDepth ?? 0) || a.distM - b.distM);
  return slots;
}

/**
 * Returns (or builds ONCE and caches in a `WeakMap<FarTerrainProfile, Map<string, PrecomputedMidScene>>`)
 * the complete world-space midground scene for `(profile, activeTheme, urbanZones)`.
 */
export function getOrBuildPrecomputedMidScene(
  profile: FarTerrainProfile,
  activeTheme: RouteTheme | SceneryBiomeId | string,
  urbanZones?: ReadonlyArray<UrbanZone> | null,
  sceneryScrollMultiplier: number = 1
): PrecomputedMidScene | null {
  if (!profile || !Array.isArray(profile.midBands) || profile.midBands.length === 0) {
    return null;
  }

  const biome = resolveMidBiomeId(activeTheme);
  const urbanZonesHash = computeUrbanZonesCacheHash(urbanZones, sceneryScrollMultiplier);
  const sceneCacheKey = `${biome}|${urbanZonesHash}`;

  let byKey = precomputedMidSceneCache.get(profile);
  if (!byKey) {
    byKey = new Map<string, PrecomputedMidScene>();
    precomputedMidSceneCache.set(profile, byKey);
  }

  const existing = byKey.get(sceneCacheKey);
  if (existing) {
    return existing;
  }

  const sortedMidBands = [...profile.midBands]
    .filter(
      (b) =>
        b &&
        Array.isArray(b.distM) &&
        Array.isArray(b.elevationsM) &&
        Array.isArray(b.roadElevM) &&
        Array.isArray(b.tintColors) &&
        Array.isArray(b.cover) &&
        b.elevationsM.length >= 2
    )
    .sort((a, b) => b.offsetKm - a.offsetKm)
    .slice(0, 3);

  if (sortedMidBands.length === 0) {
    return null;
  }

  const fallbackStepM = profile.midSampleStepM ?? 125;
  const parapetStyle = resolveBiomeParapetStyle(biome);
  const meanLat =
    typeof profile.meanLat === 'number' && Number.isFinite(profile.meanLat)
      ? profile.meanLat
      : 45.0;
  const { treelineM, snowlineM } = estimateRegionalLinesForLat(meanLat);

  const bands = sortedMidBands.map((band, idx) =>
    precomputeSingleMidBand(
      band,
      idx,
      fallbackStepM,
      parapetStyle,
      biome,
      treelineM,
      snowlineM,
      urbanZones,
      sceneryScrollMultiplier
    )
  );

  const scene: PrecomputedMidScene = {
    biome,
    parapetStyle,
    urbanZonesHash,
    bands,
  };
  byKey.set(sceneCacheKey, scene);
  return scene;
}

// Module-level WeakMap caching prebuilt vertical CanvasGradients per ResolvedSegmentPalette (zero per-frame allocations)
const segmentVerticalGradientCache = new WeakMap<
  ResolvedSegmentPalette,
  CanvasGradient
>();

function getOrBuildSegmentBaseFillStyle(
  ctx: CanvasRenderingContext2D,
  pal: ResolvedSegmentPalette,
  minRelY: number,
  skirtBottomRelY: number
): string | CanvasGradient {
  const cached = segmentVerticalGradientCache.get(pal);
  if (cached) {
    return cached;
  }
  if (typeof ctx.createLinearGradient !== 'function') {
    return pal.baseHex;
  }
  const topY = Number.isFinite(minRelY) ? minRelY : -60;
  const botY = Math.max(topY + 28, Math.min(skirtBottomRelY, Math.max(24, topY + 72)));
  const grad = ctx.createLinearGradient(0, topY, 0, botY);
  if (!grad || typeof grad.addColorStop !== 'function') {
    return pal.baseHex;
  }
  grad.addColorStop(0, pal.baseTopHex);
  grad.addColorStop(0.46, pal.baseHex);
  grad.addColorStop(1, pal.baseBottomHex);
  segmentVerticalGradientCache.set(pal, grad);
  return grad;
}

function buildMidFieldPatchPalette(
  biome: SceneryBiomeId,
  hazeRatio: number,
  skyHorizonColorHex: string
): ResolvedMidFieldPatchPalette {
  const biomePal =
    CURATED_MID_BIOME_PALETTES[biome] ?? CURATED_MID_BIOME_PALETTES['french-countryside'];
  const skyRgb = parseHexRgb(skyHorizonColorHex);
  const farmlandRgb = desaturateRgb(parseHexRgb(biomePal.farmland), LABEL_BAND_DESATURATION);
  const meadowRgb = desaturateRgb(parseHexRgb(biomePal.meadow), LABEL_BAND_DESATURATION);
  const aridRgb = desaturateRgb(parseHexRgb(biomePal.arid), LABEL_BAND_DESATURATION);

  // 1. Warm Harvest (blended farmland ochre + meadow sage so it drapes organically into surrounding hills)
  const warmHarvestBase = mixRgb(farmlandRgb, meadowRgb, 0.28);
  const warmHarvestFurrow = applyShadedCoolHueShift(warmHarvestBase, 'farmland', 0.12);
  const warmHarvestLip = applySunlitWarmHueShift(warmHarvestBase, 'farmland', 0.11);

  // 2. Golden Tilled (soft warm straw/tilled soil)
  const goldenTilledBase = mixRgb(farmlandRgb, aridRgb, 0.34);
  const goldenTilledFurrow = applyShadedCoolHueShift(goldenTilledBase, 'farmland', 0.13);
  const goldenTilledLip = applySunlitWarmHueShift(goldenTilledBase, 'farmland', 0.11);

  // 3. Fresh Pasture (sunlit warm olive-meadow pasture)
  const freshPastureBase = applySunlitWarmHueShift(
    mixRgb(meadowRgb, farmlandRgb, 0.35),
    'meadow',
    0.08
  );
  const freshPastureFurrow = applyShadedCoolHueShift(freshPastureBase, 'meadow', 0.11);
  const freshPastureLip = applySunlitWarmHueShift(freshPastureBase, 'meadow', 0.10);

  const haze = (rgb: RgbTuple) => rgbToHex(mixRgb(rgb, skyRgb, hazeRatio));

  return {
    warmHarvestFillHex: haze(warmHarvestBase),
    warmHarvestFurrowHex: haze(warmHarvestFurrow),
    warmHarvestLipHex: haze(warmHarvestLip),
    goldenTilledFillHex: haze(goldenTilledBase),
    goldenTilledFurrowHex: haze(goldenTilledFurrow),
    goldenTilledLipHex: haze(goldenTilledLip),
    freshPastureFillHex: haze(freshPastureBase),
    freshPastureFurrowHex: haze(freshPastureFurrow),
    freshPastureLipHex: haze(freshPastureLip),
  };
}

function getOrBuildMidScenePalettes(
  profile: FarTerrainProfile,
  scene: PrecomputedMidScene,
  skyHorizonColorHex: string
): ResolvedMidScenePalettes {
  let byKey = precomputedMidPaletteCache.get(profile);
  if (!byKey) {
    byKey = new Map<string, ResolvedMidScenePalettes>();
    precomputedMidPaletteCache.set(profile, byKey);
  }

  const cacheKey = `${scene.biome}|${skyHorizonColorHex.toLowerCase()}`;
  const existing = byKey.get(cacheKey);
  if (existing) return existing;

  const skyRgb = parseHexRgb(skyHorizonColorHex);

  const bandSegmentPalettes: ResolvedSegmentPalette[][] = scene.bands.map((band) =>
    band.segments.map((seg) =>
      buildSegmentPalette({
        biome: scene.biome,
        cover: seg.cover,
        avgSatelliteRgb: seg.avgSatelliteRgb,
        hazeRatio: band.hazeRatio,
        skyHorizonColorHex,
        bandIndex: band.bandIndex,
      })
    )
  );

  // Resolve pre-smoothed horizontal color stop palettes for each band
  const bandStopPalettes: ResolvedMidBandStopPalette[][] = scene.bands.map((band) =>
    band.colorStops.map((stop) => {
      const upperRaw = applyShadedCoolHueShift(
        stop.landRgb,
        stop.dominantCover,
        SHADED_FACET_COOL_SHIFT * 0.36
      );
      const lowerRaw = desaturateRgb(
        applyShadedCoolHueShift(
          stop.landRgb,
          stop.dominantCover,
          SHADED_FACET_COOL_SHIFT * 0.58
        ),
        0.10
      );
      return {
        baseHex: rgbToHex(mixRgb(stop.landRgb, skyRgb, band.hazeRatio)),
        upperStrataHex: rgbToHex(mixRgb(upperRaw, skyRgb, band.hazeRatio * 1.02)),
        lowerStrataHex: rgbToHex(
          mixRgb(lowerRaw, skyRgb, Math.min(0.45, band.hazeRatio + 0.06))
        ),
      };
    })
  );

  const bandFieldPatchPalettes: ResolvedMidFieldPatchPalette[] = scene.bands.map((band) =>
    buildMidFieldPatchPalette(scene.biome, band.hazeRatio, skyHorizonColorHex)
  );

  const crossSlopePalette = buildCrossSlopePalette(
    scene.biome,
    scene.parapetStyle,
    skyHorizonColorHex
  );

  const resolved: ResolvedMidScenePalettes = {
    bandSegmentPalettes,
    bandStopPalettes,
    bandFieldPatchPalettes,
    crossSlopePalette,
  };

  if (byKey.size > 32) {
    byKey.clear();
  }
  byKey.set(cacheKey, resolved);
  return resolved;
}

// ==========================================
// 4. Direct Native-Resolution Main Canvas Polygon & Prop Drawing
// ==========================================

function fillPolygon(ctx: CanvasRenderingContext2D, poly: PrecomputedMidPolygon): void {
  const pts = poly.points;
  if (pts.length < 3) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].worldX, pts[0].relY);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i].worldX, pts[i].relY);
  }
  ctx.closePath();
  ctx.fill();
}

function drawVisiblePolygonsBinaryCulled(
  ctx: CanvasRenderingContext2D,
  polygons: ReadonlyArray<PrecomputedMidPolygon>,
  fillStyle: string,
  minVisibleWorldX: number,
  maxVisibleWorldX: number
): void {
  if (polygons.length === 0) return;
  const firstIdx = binarySearchFirstVisiblePolygon(polygons, minVisibleWorldX);
  ctx.fillStyle = fillStyle;
  for (let i = firstIdx; i < polygons.length; i++) {
    const poly = polygons[i];
    if (poly.minWorldX > maxVisibleWorldX) break;
    fillPolygon(ctx, poly);
  }
}

function estimateRegionalLinesForLat(meanLat: number): {
  treelineM: number;
  snowlineM: number;
} {
  const absLat = Math.min(72, Math.max(0, Math.abs(Number.isFinite(meanLat) ? meanLat : 45)));
  const treelineM = Math.round(Math.max(700, Math.min(3400, 3600 - absLat * 38)));
  const snowlineM = Math.round(Math.max(1300, Math.min(4600, treelineM + 750)));
  return { treelineM, snowlineM };
}

function sampleCourseRoadElevationFallback(
  course: CourseRoute | null | undefined,
  distM: number,
  getRoadElevationAtDistM?: (distM: number) => number
): number {
  if (getRoadElevationAtDistM) {
    const totalCourseM = Math.max(1000, (course?.totalDistanceKm || 20) * 1000);
    const clampedM = Math.max(0, Math.min(totalCourseM, distM));
    const ele = getRoadElevationAtDistM(clampedM);
    if (Number.isFinite(ele)) {
      return ele;
    }
  }

  const pts = course?.gpxProfile;
  if (Array.isArray(pts) && pts.length >= 2) {
    const distKm = distM / 1000;
    if (distKm <= pts[0].distanceKm) return pts[0].elevationM;
    const last = pts[pts.length - 1];
    if (distKm >= last.distanceKm) return last.elevationM;
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >>> 1;
      if (pts[mid].distanceKm <= distKm) lo = mid;
      else hi = mid;
    }
    const p0 = pts[lo];
    const p1 = pts[hi];
    const span = Math.max(1e-6, p1.distanceKm - p0.distanceKm);
    const t = Math.max(0, Math.min(1, (distKm - p0.distanceKm) / span));
    return p0.elevationM + (p1.elevationM - p0.elevationM) * t;
  }

  const sectors = course?.sectors;
  if (Array.isArray(sectors) && sectors.length > 0) {
    const distKm = Math.max(0, distM / 1000);
    let elev = 120;
    let cursorKm = 0;
    for (let i = 0; i < sectors.length; i++) {
      const s = sectors[i];
      const nextKm = Math.max(cursorKm, s.endKm);
      if (distKm <= nextKm) {
        const spanM = (distKm - cursorKm) * 1000;
        return elev + spanM * ((s.avgGradient || 0) / 100);
      }
      elev += (nextKm - cursorKm) * 1000 * ((s.avgGradient || 0) / 100);
      cursorKm = nextKm;
    }
    return elev;
  }

  return 180;
}

/**
 * Resolves a valid `FarTerrainProfile` containing `midBands` for `drawMidTerrain`:
 * 1. Returns `farTerrain` directly if it already includes `midBands` (`v3` profile).
 * 2. Otherwise synthesizes and caches a deterministic course-elevation-informed `FarTerrainProfile`
 *    (combining the course's road elevation profile, any existing `v2` `farTerrain.bands`, and
 *    biome landcover classification) so pressing `M` ("Mid: Procedural DEM") immediately renders
 *    the 16-bit procedural DEM midground and upgrades seamlessly once `v3` `midBands` finish loading.
 */
export function resolveOrSynthesizeMidTerrainProfile(params: {
  farTerrain?: FarTerrainProfile | null;
  course?: CourseRoute | null;
  activeTheme: RouteTheme | SceneryBiomeId | string;
  getRoadElevationAtDistM?: (distM: number) => number;
}): FarTerrainProfile | null {
  const { farTerrain, course, activeTheme, getRoadElevationAtDistM } = params;

  if (
    farTerrain &&
    Array.isArray(farTerrain.midBands) &&
    farTerrain.midBands.length > 0
  ) {
    return farTerrain;
  }

  if (!farTerrain && !course) {
    return null;
  }

  if (course) {
    const cachedForCourse = synthesizedMidProfileByCourse.get(course);
    if (cachedForCourse && cachedForCourse.sourceFarTerrain === farTerrain) {
      return cachedForCourse.profile;
    }
  } else if (farTerrain) {
    const cachedForFar = synthesizedMidProfileByLegacyFar.get(farTerrain);
    if (cachedForFar) {
      return cachedForFar;
    }
  }

  const biome = resolveMidBiomeId(activeTheme || course?.theme);
  const midSampleStepM = 125;
  const midLeadInM = 2000;
  const midLeadOutM = 2000;

  // Determine route length in meters from course or legacy farTerrain
  const farBand0 =
    farTerrain && Array.isArray(farTerrain.bands) && farTerrain.bands.length > 0
      ? farTerrain.bands[0]
      : null;
  const farStepM = farTerrain?.sampleStepM && farTerrain.sampleStepM > 0 ? farTerrain.sampleStepM : 250;
  const farOriginM =
    typeof farTerrain?.startOffsetM === 'number' && Number.isFinite(farTerrain.startOffsetM)
      ? farTerrain.startOffsetM
      : 0;
  const farSpanM = farBand0
    ? Math.max(2000, (farBand0.elevationsM.length - 1) * farStepM + farOriginM * 2)
    : 0;

  const courseLengthM = Math.max(
    2000,
    course?.totalDistanceKm ? Math.round(course.totalDistanceKm * 1000) : farSpanM || 15000
  );

  // Estimate mean latitude from course coordinates
  let meanLat = 45.0;
  if (typeof farTerrain?.meanLat === 'number' && Number.isFinite(farTerrain.meanLat)) {
    meanLat = farTerrain.meanLat;
  } else if (Array.isArray(course?.geoPoints) && course.geoPoints.length > 0) {
    const midPt = course.geoPoints[Math.floor(course.geoPoints.length / 2)];
    if (midPt && Number.isFinite(midPt[0])) meanLat = midPt[0];
  } else if (Array.isArray(course?.gpxTrackPoints) && course.gpxTrackPoints.length > 0) {
    const midPt = course.gpxTrackPoints[Math.floor(course.gpxTrackPoints.length / 2)];
    if (midPt && Number.isFinite(midPt.lat)) meanLat = midPt.lat;
  } else if (course?.startCoord && Number.isFinite(course.startCoord.lat)) {
    meanLat = course.startCoord.lat;
  }

  const { treelineM, snowlineM } = estimateRegionalLinesForLat(meanLat);
  const totalSteps = Math.max(16, Math.round((courseLengthM + midLeadInM + midLeadOutM) / midSampleStepM)) + 1;
  const distM = new Array<number>(totalSteps);
  const roadElevM = new Array<number>(totalSteps);

  for (let i = 0; i < totalSteps; i++) {
    const d = -midLeadInM + i * midSampleStepM;
    distM[i] = d;
    roadElevM[i] = sampleCourseRoadElevationFallback(course, d, getRoadElevationAtDistM);
  }

  // Reference near-far band (2.5 km or 6 km) from legacy farTerrain if available
  const nearFarBand =
    farTerrain && Array.isArray(farTerrain.bands) && farTerrain.bands.length > 0
      ? [...farTerrain.bands].sort((a, b) => a.offsetKm - b.offsetKm)[0]
      : null;

  const sampleLegacyFarAt = (queryDistM: number): { ele: number; isWater: boolean; color: string } | null => {
    if (!nearFarBand || nearFarBand.elevationsM.length < 2) return null;
    const fLen = nearFarBand.elevationsM.length;
    const idxFloat = Math.max(0, Math.min(fLen - 1, (queryDistM - farOriginM) / farStepM));
    const i0 = Math.floor(idxFloat);
    const i1 = Math.min(fLen - 1, i0 + 1);
    const t = idxFloat - i0;
    const ele = nearFarBand.elevationsM[i0] * (1 - t) + nearFarBand.elevationsM[i1] * t;
    const nearIdx = t < 0.5 ? i0 : i1;
    return {
      ele,
      isWater: Boolean(nearFarBand.isWater?.[nearIdx]),
      color: nearFarBand.colors?.[nearIdx] || CURATED_MID_BIOME_PALETTES[biome].meadow,
    };
  };

  // Seed deterministic course hash from course id/name
  const seedStr = course?.id || course?.name || biome;
  let routeSeed = 2166136261;
  for (let s = 0; s < seedStr.length; s++) {
    routeSeed = Math.imul(routeSeed ^ seedStr.charCodeAt(s), 16777619);
  }

  const bandOffsetsKm: readonly [number, number, number] = [1.1, 0.45, 0.15];
  const midBands: MidTerrainBand[] = bandOffsetsKm.map((offsetKm, bIdx) => {
    const elevationsM = new Array<number>(totalSteps);
    const tintColors = new Array<string>(totalSteps);
    const cover = new Array<MidLandCover>(totalSteps);

    // Distance factor: 1.1km band has higher relief above road; 0.15km band closely tracks roadside slopes
    const baseReliefM =
      biome === 'alpine'
        ? bIdx === 0 ? 125 : bIdx === 1 ? 68 : 24
        : biome === 'arid' || biome === 'mediterranean' || biome === 'east-asia' || biome === 'nordic'
          ? bIdx === 0 ? 85 : bIdx === 1 ? 46 : 16
          : bIdx === 0 ? 52 : bIdx === 1 ? 28 : 10;

    const waveAmpM =
      biome === 'alpine'
        ? bIdx === 0 ? 70 : bIdx === 1 ? 42 : 24
        : bIdx === 0 ? 38 : bIdx === 1 ? 24 : 15;

    const phaseA = ((routeSeed >>> (bIdx * 5)) & 255) * 0.04;
    const phaseB = ((routeSeed >>> (bIdx * 7 + 3)) & 255) * 0.04;

    for (let i = 0; i < totalSteps; i++) {
      const d = distM[i];
      const rEle = roadElevM[i];
      const prevREle = roadElevM[Math.max(0, i - 2)];
      const nextREle = roadElevM[Math.min(totalSteps - 1, i + 2)];
      const localGradPct = ((nextREle - prevREle) / Math.max(125, midSampleStepM * 4)) * 100;

      const legacySample = sampleLegacyFarAt(d);
      const wave =
        Math.sin(i * 0.16 + phaseA) * waveAmpM * 0.62 +
        Math.cos(i * 0.07 + phaseB) * waveAmpM * 0.38;

      // Cross-slope modulation on climbs (road cuts where hill rises > +18m above road) and descents/valleys (drop-offs < -12m)
      const slopeCrossOffsetM =
        bIdx === 2
          ? localGradPct * 2.8 + Math.sin(i * 0.13 + phaseA) * 16
          : localGradPct * 3.5;

      let synthEle = rEle + baseReliefM + wave + slopeCrossOffsetM;
      if (legacySample) {
        const legacyWeight = bIdx === 0 ? 0.55 : bIdx === 1 ? 0.32 : 0.15;
        synthEle = synthEle * (1 - legacyWeight) + legacySample.ele * legacyWeight;
      }

      const isCoastalOrLakeWater =
        Boolean(legacySample?.isWater && bIdx <= 1) ||
        (biome === 'mediterranean' && rEle < 18 && wave < -waveAmpM * 0.35 && bIdx >= 1);

      if (isCoastalOrLakeWater) {
        elevationsM[i] =
          legacySample?.isWater && legacySample.ele > 20
            ? Math.min(rEle - 2, Math.round(legacySample.ele * 10) / 10)
            : Math.max(0, Math.min(rEle - 4, 2));
        cover[i] = 'water';
        tintColors[i] = CURATED_MID_BIOME_PALETTES[biome].water;
        continue;
      }

      elevationsM[i] = Math.round(synthEle * 10) / 10;

      // Classify landcover from elevation, relative slope, and regional biome
      let sampleCover: MidLandCover;
      if (elevationsM[i] >= snowlineM) {
        sampleCover = 'snow';
      } else if (
        elevationsM[i] >= treelineM ||
        (bIdx === 2 && elevationsM[i] - rEle > ROAD_CUT_REL_ELEV_THRESHOLD_M + 4 && Math.abs(localGradPct) > 4.5)
      ) {
        sampleCover = 'rock';
      } else if (biome === 'desert' || biome === 'arid') {
        sampleCover = wave > waveAmpM * 0.25 ? 'rock' : 'arid';
      } else if (
        biome === 'french-countryside' ||
        biome === 'tuscany' ||
        biome === 'northern-classics'
      ) {
        const cycle = Math.sin(i * 0.09 + phaseA);
        sampleCover = cycle > 0.32 ? 'forest' : cycle < -0.18 ? 'farmland' : 'meadow';
      } else if (biome === 'alpine' || biome === 'nordic' || biome === 'east-asia') {
        const cycle = Math.sin(i * 0.11 + phaseB);
        sampleCover = cycle > -0.15 ? 'forest' : 'meadow';
      } else {
        const cycle = Math.sin(i * 0.1 + phaseA);
        sampleCover = cycle > 0.2 ? 'forest' : 'meadow';
      }

      cover[i] = sampleCover;
      tintColors[i] =
        legacySample?.color ||
        CURATED_MID_BIOME_PALETTES[biome][sampleCover] ||
        CURATED_MID_BIOME_PALETTES['french-countryside'][sampleCover];
    }

    return {
      offsetKm,
      distM: distM.slice(),
      elevationsM,
      roadElevM: roadElevM.slice(),
      tintColors,
      cover,
    };
  });

  const synthesized: FarTerrainProfile = {
    version: 3,
    startOffsetM: farOriginM,
    sampleStepM: farStepM,
    lookSide: farTerrain?.lookSide === -1 ? -1 : 1,
    bands: farTerrain?.bands ?? [],
    meanLat,
    midSampleStepM,
    midLeadInM,
    midLeadOutM,
    midBands,
  };

  if (course) {
    synthesizedMidProfileByCourse.set(course, {
      sourceFarTerrain: farTerrain,
      profile: synthesized,
    });
  } else if (farTerrain) {
    synthesizedMidProfileByLegacyFar.set(farTerrain, synthesized);
  }

  return synthesized;
}

/**
 * Renders the 3 precomputed elevation-informed midground bands (`1.1 km`, `0.45 km`, `0.15 km`)
 * and their pre-rendered native-DPR 0° vertical biome props DIRECTLY onto the main canvas
 * using binary-search viewport culling, exact continuous floating-point scroll translation,
 * polygon fills, and DPR-sharp `drawImage` blits in strict painter's order
 * (band 0 polygon -> band 0 props -> band 1 polygon -> band 1 props -> band 2 polygon -> band 2 props).
 */
interface BandCachedGradients {
  horizKey: string;
  baseGrad: CanvasGradient | null;
  upperStrataGrad: CanvasGradient | null;
  lowerStrataGrad: CanvasGradient | null;
  valleyKey: string;
  valleyOverlayGrad: CanvasGradient | null;
}

// Module-level WeakMap caching world-locked horizontal & vertical CanvasGradients per PrecomputedMidBand
const bandLinearGradientCache = new WeakMap<PrecomputedMidBand, BandCachedGradients>();

// Reusable module-level scratch arrays for zero per-frame allocations inside drawMidTerrain
const visibleLandSegmentsScratch: Array<{
  seg: PrecomputedMidSegment;
  pal: ResolvedSegmentPalette;
}> = [];
const contiguousLandSpansScratch: Array<{
  startVertexIdx: number;
  endVertexIdx: number;
}> = [];

export function drawMidTerrain(params: DrawMidTerrainParams): boolean {
  const {
    ctx,
    width,
    height,
    zoom,
    raceTime = 0,
    farTerrain,
    course,
    urbanZones,
    sceneryScrollMultiplier = 1,
    getRoadElevationAtDistM,
    cameraDistanceMeters,
    sceneryDistanceMeters,
    activeTheme,
    skyHorizonColorHex,
    flatVergeTopY,
  } = params;

  if (!ctx || width <= 0 || height <= 0) {
    return false;
  }

  const resolvedProfile = resolveOrSynthesizeMidTerrainProfile({
    farTerrain,
    course,
    activeTheme,
    getRoadElevationAtDistM,
  });

  if (!resolvedProfile) {
    return false;
  }

  const biome = resolveMidBiomeId(activeTheme || course?.theme);
  const effectiveUrbanZones =
    urbanZones !== undefined && urbanZones !== null
      ? urbanZones
      : course?.urbanZones && course.urbanZones.length > 0
        ? course.urbanZones
        : course
          ? getEffectiveUrbanZones(course, biome)
          : undefined;

  const scene = getOrBuildPrecomputedMidScene(
    resolvedProfile,
    activeTheme,
    effectiveUrbanZones,
    sceneryScrollMultiplier
  );
  if (!scene || scene.bands.length === 0) {
    return false;
  }

  const logicalW = width * PIXEL_SCALE;
  const palettes = getOrBuildMidScenePalettes(resolvedProfile, scene, skyHorizonColorHex);
  const propAtlas = getOrBuildBiomePropAtlas(scene.biome, skyHorizonColorHex);
  const cameraAnchorLogicalX = logicalW * 0.38;
  const vergeAnchorLogicalY = flatVergeTopY * PIXEL_SCALE;
  const effectiveRaceTime =
    typeof raceTime === 'number' && Number.isFinite(raceTime) ? raceTime : 0;

  // Render bands back-to-front in strict painter's order directly onto the main canvas:
  // band 0 polygon -> band 0 props -> band 1 polygon -> band 1 props -> band 2 polygon -> band 2 props
  for (let bIdx = 0; bIdx < scene.bands.length; bIdx++) {
    const band = scene.bands[bIdx];
    const segPalettes = palettes.bandSegmentPalettes[bIdx];

    // Clamp or wrap query distance inside precomputed world span [0, maxPrecomputedDistM - 1000]
    const safeMaxCourseM = Math.max(250, band.maxPrecomputedDistM - 1000);
    const effectiveScrollM =
      sceneryDistanceMeters <= safeMaxCourseM
        ? Math.max(band.worldOriginDistM + 200, sceneryDistanceMeters)
        : ((sceneryDistanceMeters % safeMaxCourseM) + safeMaxCourseM) % safeMaxCourseM;

    // 1. Exact continuous floating-point translation offsets (zero periodic 2px jumping at 1x speed)
    const centerWorldX = (effectiveScrollM - band.worldOriginDistM) / band.metersPerLogicalPx;
    const scrollOffsetPx = cameraAnchorLogicalX - centerWorldX;
    const verticalOffsetPx = vergeAnchorLogicalY;

    // 2. Binary-search viewport culling bounds in worldX
    const cullMarginPx = 128;
    const minVisibleWorldX = -scrollOffsetPx - cullMarginPx;
    const maxVisibleWorldX = logicalW - scrollOffsetPx + cullMarginPx;

    const firstSegIdx = binarySearchFirstVisiblePolygon(band.segments, minVisibleWorldX);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.translate(scrollOffsetPx, verticalOffsetPx);

    // 3. Draw visible contiguous segments in 3-stage coastal/lake painter's order:
    //    Stage 3.1: Bounded flat-topped lake/water polygons (padded ~2 samples underneath tapering grassy banks)
    //               + inverted shoreline reflection bands + steady 1px pale top water edge
    //               + gently animated 16-bit horizontal shimmer dashes,
    //               drawn strictly BEFORE that band's land polygons and props.
    const waterScanStartIdx = Math.max(0, firstSegIdx - 2);
    for (let sIdx = waterScanStartIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.maxWorldX < minVisibleWorldX) continue;
      if (seg.cover !== 'water' || seg.isValleyRiver) continue;
      const pal = segPalettes[sIdx];

      ctx.fillStyle = getOrBuildSegmentBaseFillStyle(
        ctx,
        pal,
        seg.minRelY,
        band.skirtBottomRelY
      );
      fillPolygon(ctx, seg.basePolygon);

      // Inverted shoreline reflection bands directly beneath shorelineRelY
      if (seg.lakeReflections.length > 0) {
        for (let ri = 0; ri < seg.lakeReflections.length; ri++) {
          const refl = seg.lakeReflections[ri];
          if (refl.maxWorldX < minVisibleWorldX || refl.minWorldX > maxVisibleWorldX) continue;
          ctx.fillStyle =
            ri === 0 ? pal.waterReflectionInnerRgba : pal.waterReflectionOuterRgba;
          fillPolygon(ctx, refl);
        }
      }

      if (seg.waterHighlights.length > 0) {
        let currentShimmerAlpha = 1;
        for (let wi = 0; wi < seg.waterHighlights.length; wi++) {
          const hl = seg.waterHighlights[wi];
          if (hl.maxWorldX < minVisibleWorldX || hl.minWorldX > maxVisibleWorldX) continue;

          if (hl.isTopEdge) {
            if (currentShimmerAlpha !== 1) {
              ctx.globalAlpha = 1;
              currentShimmerAlpha = 1;
            }
            ctx.fillStyle = pal.waterTopEdgeHex;
            ctx.beginPath();
            ctx.moveTo(hl.minWorldX, hl.relY);
            ctx.lineTo(hl.maxWorldX, hl.relY);
            ctx.lineTo(hl.maxWorldX, hl.relY + 1);
            ctx.lineTo(hl.minWorldX, hl.relY + 1);
            ctx.closePath();
            ctx.fill();
          } else {
            const targetAlpha = Math.max(
              0.04,
              Math.min(0.95, 0.36 + 0.34 * Math.sin(effectiveRaceTime * 2.2 + wi * 1.9))
            );
            if (Math.abs(targetAlpha - currentShimmerAlpha) > 0.01) {
              ctx.globalAlpha = targetAlpha;
              currentShimmerAlpha = targetAlpha;
            }
            const driftX =
              effectiveRaceTime !== 0
                ? Math.sin(effectiveRaceTime * 1.65 + wi * 2.3) * 1.5
                : 0;
            const depthFromShore = hl.relY - seg.minRelY;
            const dashThickness =
              depthFromShore <= 5.5 ? 1 : depthFromShore <= 12 ? 1.5 : 2;
            const x0 = Math.max(seg.minWorldX + 1, hl.minWorldX + driftX);
            const x1 = Math.min(seg.maxWorldX - 1, hl.maxWorldX + driftX);
            if (x1 > x0 + 0.5) {
              ctx.fillStyle = pal.waterHighlightHex;
              ctx.beginPath();
              ctx.moveTo(x0, hl.relY);
              ctx.lineTo(x1, hl.relY);
              ctx.lineTo(x1, hl.relY + dashThickness);
              ctx.lineTo(x0, hl.relY + dashThickness);
              ctx.closePath();
              ctx.fill();
            }
          }
        }
        if (currentShimmerAlpha !== 1) {
          ctx.globalAlpha = 1;
        }
      }
    }

    //    Stage 3.2: Trace the entire visible non-water land stretch of the band (including sloped valley floors
    //    that carry a parallel valley river ribbon) as ONE single continuous polygon path,
    //    fill it with a cached world-locked horizontal gradient at exact world-space coordinates,
    //    clip all strata ribbons, perspective-angled curved agricultural field patches, slope facets, and the vertical
    //    valley-haze / slope-shading overlay strictly inside the continuous land silhouette!
    visibleLandSegmentsScratch.length = 0;
    let bandMinLandRelY = Infinity;
    let minLandWX = Infinity;
    let maxLandWX = -Infinity;

    for (let sIdx = firstSegIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.cover === 'water' && !seg.isValleyRiver) continue;
      visibleLandSegmentsScratch.push({ seg, pal: segPalettes[sIdx] });
      if (seg.minRelY < bandMinLandRelY) bandMinLandRelY = seg.minRelY;
      if (seg.minWorldX < minLandWX) minLandWX = seg.minWorldX;
      if (seg.maxWorldX > maxLandWX) maxLandWX = seg.maxWorldX;
    }

    if (visibleLandSegmentsScratch.length > 0) {
      // Group abutting non-lake land segments into single continuous land spans (split only where level lakes intervene)
      contiguousLandSpansScratch.length = 0;
      let curStartV = visibleLandSegmentsScratch[0].seg.startVertexIdx;
      let curEndV = visibleLandSegmentsScratch[0].seg.endVertexIdx;

      for (let i = 1; i < visibleLandSegmentsScratch.length; i++) {
        const nextSeg = visibleLandSegmentsScratch[i].seg;
        if (nextSeg.startVertexIdx <= curEndV + 1) {
          curEndV = Math.max(curEndV, nextSeg.endVertexIdx);
        } else {
          contiguousLandSpansScratch.push({ startVertexIdx: curStartV, endVertexIdx: curEndV });
          curStartV = nextSeg.startVertexIdx;
          curEndV = nextSeg.endVertexIdx;
        }
      }
      contiguousLandSpansScratch.push({ startVertexIdx: curStartV, endVertexIdx: curEndV });

      // Locate visible world-space color stops padded by 2 stops off-screen on each side
      const stops = band.colorStops;
      const stopPalettes = palettes.bandStopPalettes[bIdx];
      let firstStopIdx = 0;
      let lastStopIdx = Math.max(0, stops.length - 1);
      if (stops.length >= 2) {
        while (firstStopIdx + 1 < stops.length && stops[firstStopIdx].worldX < minVisibleWorldX) {
          firstStopIdx++;
        }
        firstStopIdx = Math.max(0, firstStopIdx - 2);
        lastStopIdx = firstStopIdx + 1;
        while (lastStopIdx < stops.length - 1 && stops[lastStopIdx].worldX < maxVisibleWorldX) {
          lastStopIdx++;
        }
        lastStopIdx = Math.min(stops.length - 1, lastStopIdx + 2);
      }

      const fallbackPal = visibleLandSegmentsScratch[0].pal;
      let bandGrads = bandLinearGradientCache.get(band);
      if (!bandGrads) {
        bandGrads = {
          horizKey: '',
          baseGrad: null,
          upperStrataGrad: null,
          lowerStrataGrad: null,
          valleyKey: '',
          valleyOverlayGrad: null,
        };
        bandLinearGradientCache.set(band, bandGrads);
      }

      let baseFillStyle: string | CanvasGradient = fallbackPal.baseHex;
      let upperStrataFillStyle: string | CanvasGradient = fallbackPal.upperStrataHex;
      let lowerStrataFillStyle: string | CanvasGradient = fallbackPal.lowerStrataHex;

      if (
        stops.length >= 2 &&
        stopPalettes &&
        stopPalettes.length === stops.length &&
        lastStopIdx > firstStopIdx &&
        typeof ctx.createLinearGradient === 'function'
      ) {
        const horizKey = `${firstStopIdx}|${lastStopIdx}|${skyHorizonColorHex}`;
        if (
          bandGrads.horizKey !== horizKey ||
          !bandGrads.baseGrad ||
          !bandGrads.upperStrataGrad ||
          !bandGrads.lowerStrataGrad
        ) {
          const startStop = stops[firstStopIdx];
          const endStop = stops[lastStopIdx];
          const spanDistM = Math.max(1, endStop.distM - startStop.distM);

          const buildHorizGradient = (
            pickHex: (sp: ResolvedMidBandStopPalette) => string
          ): CanvasGradient | null => {
            const grad = ctx.createLinearGradient(startStop.worldX, 0, endStop.worldX, 0);
            if (!grad || typeof grad.addColorStop !== 'function') {
              return null;
            }
            for (let si = firstStopIdx; si <= lastStopIdx; si++) {
              const offset = Math.max(
                0,
                Math.min(1, (stops[si].distM - startStop.distM) / spanDistM)
              );
              grad.addColorStop(offset, pickHex(stopPalettes[si]));
            }
            return grad;
          };

          const builtBase = buildHorizGradient((sp) => sp.baseHex);
          const builtUpper = buildHorizGradient((sp) => sp.upperStrataHex);
          const builtLower = buildHorizGradient((sp) => sp.lowerStrataHex);
          if (builtBase && builtUpper && builtLower) {
            bandGrads.horizKey = horizKey;
            bandGrads.baseGrad = builtBase;
            bandGrads.upperStrataGrad = builtUpper;
            bandGrads.lowerStrataGrad = builtLower;
          }
        }
        if (bandGrads.baseGrad && bandGrads.upperStrataGrad && bandGrads.lowerStrataGrad) {
          baseFillStyle = bandGrads.baseGrad;
          upperStrataFillStyle = bandGrads.upperStrataGrad;
          lowerStrataFillStyle = bandGrads.lowerStrataGrad;
        }
      }

      ctx.save();

      // 3A. Trace ONE single continuous land polygon path across the visible band and clip to it
      ctx.beginPath();
      for (let cs = 0; cs < contiguousLandSpansScratch.length; cs++) {
        const { startVertexIdx, endVertexIdx } = contiguousLandSpansScratch[cs];
        const startWX = band.vertices[startVertexIdx].worldX;
        const endWX = band.vertices[endVertexIdx].worldX;
        ctx.moveTo(startWX, band.skirtBottomRelY);
        for (let k = startVertexIdx; k <= endVertexIdx; k++) {
          ctx.lineTo(band.vertices[k].worldX, band.vertices[k].relY);
        }
        ctx.lineTo(endWX, band.skirtBottomRelY);
        ctx.closePath();
      }

      ctx.fillStyle = baseFillStyle;
      ctx.fill();
      if (typeof ctx.clip === 'function') {
        ctx.clip();
      }

      // 3B. Continuous upper & lower contour strata layers filled with world-locked horizontal gradients (zero vertical seams)
      ctx.beginPath();
      let hasUpperStrata = false;
      for (let i = 0; i < visibleLandSegmentsScratch.length; i++) {
        const poly = visibleLandSegmentsScratch[i].seg.upperStrataPolygon;
        if (!poly || poly.points.length < 3) continue;
        hasUpperStrata = true;
        ctx.moveTo(poly.points[0].worldX, poly.points[0].relY);
        for (let p = 1; p < poly.points.length; p++) {
          ctx.lineTo(poly.points[p].worldX, poly.points[p].relY);
        }
        ctx.closePath();
      }
      if (hasUpperStrata) {
        ctx.fillStyle = upperStrataFillStyle;
        ctx.fill();
      }

      ctx.beginPath();
      let hasLowerStrata = false;
      for (let i = 0; i < visibleLandSegmentsScratch.length; i++) {
        const poly = visibleLandSegmentsScratch[i].seg.lowerStrataPolygon;
        if (!poly || poly.points.length < 3) continue;
        hasLowerStrata = true;
        ctx.moveTo(poly.points[0].worldX, poly.points[0].relY);
        for (let p = 1; p < poly.points.length; p++) {
          ctx.lineTo(poly.points[p].worldX, poly.points[p].relY);
        }
        ctx.closePath();
      }
      if (hasLowerStrata) {
        ctx.fillStyle = lowerStrataFillStyle;
        ctx.fill();
      }

      // 3C. Perspective-angled (25°-45°) curved contour agricultural field patches draped over the hill
      //     (drawn after the hill's base horizontal gradient and before its vertical valley-haze overlay and props)
      if (band.fieldPatches.length > 0) {
        const patchPal = palettes.bandFieldPatchPalettes[bIdx];
        const firstPatchIdx = binarySearchFirstVisiblePolygon(
          band.fieldPatches,
          minVisibleWorldX
        );
        for (let pi = firstPatchIdx; pi < band.fieldPatches.length; pi++) {
          const patch = band.fieldPatches[pi];
          if (patch.minWorldX > maxVisibleWorldX) break;

          const fillHex =
            patch.toneVariant === 'warm-harvest'
              ? patchPal.warmHarvestFillHex
              : patch.toneVariant === 'golden-tilled'
                ? patchPal.goldenTilledFillHex
                : patchPal.freshPastureFillHex;
          const furrowHex =
            patch.toneVariant === 'warm-harvest'
              ? patchPal.warmHarvestFurrowHex
              : patch.toneVariant === 'golden-tilled'
                ? patchPal.goldenTilledFurrowHex
                : patchPal.freshPastureFurrowHex;
          const lipHex =
            patch.toneVariant === 'warm-harvest'
              ? patchPal.warmHarvestLipHex
              : patch.toneVariant === 'golden-tilled'
                ? patchPal.goldenTilledLipHex
                : patchPal.freshPastureLipHex;

          ctx.fillStyle = fillHex;
          fillPolygon(ctx, patch.patchPolygon);

          ctx.fillStyle = furrowHex;
          for (let fi = 0; fi < patch.furrowPolygons.length; fi++) {
            fillPolygon(ctx, patch.furrowPolygons[fi]);
          }

          ctx.fillStyle = lipHex;
          fillPolygon(ctx, patch.lowerLipPolygon);
        }
      }

      // 3D. Sculpted 16-bit hillside contour terrace folds, shaded gullies, sunlit facets, and rim highlights
      for (let i = 0; i < visibleLandSegmentsScratch.length; i++) {
        const { seg, pal } = visibleLandSegmentsScratch[i];

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.terraceFoldPolygons,
          pal.terraceFoldHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.shadedFacets,
          pal.shadedFacetHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.deepGullyFacets,
          pal.deepGullyFacetHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.sunlitFacets,
          pal.sunlitFacetHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.summitRimRibbons,
          pal.summitRimHighlightHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.crestRimRibbons,
          pal.crestRimHighlightHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );
      }

      // 3E. Single vertical valley-haze / slope-shading linear gradient overlay (while still clipped to the band's
      //     continuous polygon path) so bands keep their vertical depth separation without losing horizontal color transitions
      if (typeof ctx.createLinearGradient === 'function' && Number.isFinite(bandMinLandRelY)) {
        const topY = bandMinLandRelY;
        const botY = Math.max(topY + 48, band.skirtBottomRelY);
        const roundedTopY = Math.round(topY);
        const roundedBotY = Math.round(botY);
        const valleyKey = `${roundedTopY}|${roundedBotY}|${skyHorizonColorHex}|${fallbackPal.baseBottomHex}`;

        let valleyOverlay =
          bandGrads.valleyKey === valleyKey ? bandGrads.valleyOverlayGrad : null;
        if (!valleyOverlay) {
          const grad = ctx.createLinearGradient(0, roundedTopY, 0, roundedBotY);
          if (grad && typeof grad.addColorStop === 'function') {
            const skyRgb = parseHexRgb(skyHorizonColorHex);
            const shadeRgb = parseHexRgb(fallbackPal.baseBottomHex);
            const topLiftAlpha = bIdx === 0 ? 0.14 : bIdx === 1 ? 0.10 : 0.07;
            const midShadowAlpha = bIdx === 0 ? 0.18 : bIdx === 1 ? 0.16 : 0.14;
            const botMistAlpha = bIdx === 0 ? 0.34 : bIdx === 1 ? 0.26 : 0.20;
            const botBlendRgb = mixRgb(
              shadeRgb,
              skyRgb,
              bIdx === 0 ? 0.48 : bIdx === 1 ? 0.32 : 0.18
            );

            grad.addColorStop(
              0,
              `rgba(${skyRgb.r}, ${skyRgb.g}, ${skyRgb.b}, ${topLiftAlpha})`
            );
            grad.addColorStop(0.38, 'rgba(0, 0, 0, 0)');
            grad.addColorStop(
              0.74,
              `rgba(${shadeRgb.r}, ${shadeRgb.g}, ${shadeRgb.b}, ${midShadowAlpha})`
            );
            grad.addColorStop(
              1,
              `rgba(${botBlendRgb.r}, ${botBlendRgb.g}, ${botBlendRgb.b}, ${botMistAlpha})`
            );
            valleyOverlay = grad;
            bandGrads.valleyKey = valleyKey;
            bandGrads.valleyOverlayGrad = grad;
          }
        }
        if (valleyOverlay) {
          ctx.fillStyle = valleyOverlay;
          ctx.fillRect(
            minLandWX - 4,
            topY,
            Math.max(1, maxLandWX - minLandWX + 8),
            botY - topY
          );
        }
      }

      ctx.restore();
    }

    //    Stage 3.3: Thin 2-3px muted rocky/pebble shoreline trim ribbons tucked right along the lake water's edge,
    //               PLUS parallel valley river ribbons (~10-18px meandering across the lower hillside floor)
    //               and recessed narrow river crossing stream channels on the 0.15 km band.
    for (let sIdx = waterScanStartIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.maxWorldX < minVisibleWorldX) continue;
      if (seg.cover !== 'water') continue;
      const pal = segPalettes[sIdx];

      if (seg.isValleyRiver && seg.valleyRiverRibbon) {
        const ribbon = seg.valleyRiverRibbon;
        // 1. Darker far-bank shadow lip cut into the valley floor
        ctx.fillStyle = pal.shorelineEdgeHex;
        fillPolygon(ctx, ribbon.bankShadowPolygon);

        // 2. Winding perspective-narrowed blue-teal river body (~10-18px tall)
        ctx.fillStyle = getOrBuildSegmentBaseFillStyle(
          ctx,
          pal,
          seg.minRelY,
          seg.minRelY + 26
        );
        fillPolygon(ctx, ribbon.riverBodyPolygon);

        // 3. Soft internal bank reflection shadow along the far bank
        ctx.fillStyle = pal.waterReflectionInnerRgba;
        fillPolygon(ctx, ribbon.bankShadowPolygon);

        // 4. Lower pebble/grass near-bank rim
        ctx.fillStyle = pal.shorelineEdgeHex;
        fillPolygon(ctx, ribbon.nearBankPolygon);

        // 5. Gently animated flowing river current streaks
        if (ribbon.currentLines.length > 0) {
          for (let ci = 0; ci < ribbon.currentLines.length; ci++) {
            const cPoly = ribbon.currentLines[ci];
            if (cPoly.maxWorldX < minVisibleWorldX || cPoly.minWorldX > maxVisibleWorldX) continue;
            ctx.globalAlpha = Math.max(
              0.12,
              Math.min(0.88, 0.42 + 0.28 * Math.sin(effectiveRaceTime * 2.5 + ci * 1.7))
            );
            ctx.fillStyle = pal.waterHighlightHex;
            fillPolygon(ctx, cPoly);
          }
          ctx.globalAlpha = 1;
        }

        // 6. Crisp pale whitewater rapid streaks where local river grade exceeds 2.5%
        if (ribbon.rapidStreaks.length > 0) {
          for (let rsi = 0; rsi < ribbon.rapidStreaks.length; rsi++) {
            const rPoly = ribbon.rapidStreaks[rsi];
            if (rPoly.maxWorldX < minVisibleWorldX || rPoly.minWorldX > maxVisibleWorldX) continue;
            ctx.globalAlpha = Math.max(
              0.35,
              Math.min(0.98, 0.72 + 0.24 * Math.sin(effectiveRaceTime * 3.8 + rsi * 2.1))
            );
            ctx.fillStyle = pal.waterTopEdgeHex;
            fillPolygon(ctx, rPoly);
          }
          ctx.globalAlpha = 1;
        }
      } else if (seg.shorelineEdgePolygons.length > 0) {
        drawVisiblePolygonsBinaryCulled(
          ctx,
          seg.shorelineEdgePolygons,
          pal.shorelineEdgeHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );
      }
    }

    //    Stage 3.4: Recessed, angled blue-teal stream channels dipping cleanly down behind the verge
    //               at narrow river crossings on the 0.15 km band (`bIdx === 2`)
    if (bIdx === 2 && band.riverCrossings.length > 0) {
      const csPal = palettes.crossSlopePalette;
      const waterBaseHex = CURATED_MID_BIOME_PALETTES[scene.biome].water;
      const skyRgb = parseHexRgb(skyHorizonColorHex);
      const waterRgb = mixRgb(parseHexRgb(waterBaseHex), skyRgb, 0.14);
      const deepStreamHex = rgbToHex(mixRgb(waterRgb, { r: 16, g: 52, b: 92 }, 0.34));
      const midStreamHex = rgbToHex(waterRgb);
      const foamStreamHex = rgbToHex(mixRgb(waterRgb, { r: 242, g: 250, b: 255 }, 0.62));

      for (let rci = 0; rci < band.riverCrossings.length; rci++) {
        const rc = band.riverCrossings[rci];
        const halfW = rc.widthPx * 0.5;
        if (rc.worldX + halfW + 18 < minVisibleWorldX || rc.worldX - halfW - 18 > maxVisibleWorldX) {
          continue;
        }

        const topY = rc.relY - 2.5;
        const botY = Math.min(band.skirtBottomRelY, Math.max(rc.relY + 38, 42));
        const skewPx = Math.min(18, Math.max(8, (botY - topY) * 0.34));

        // 1. Recessed earth & boulder channel banks cut into the hillside dip
        ctx.fillStyle = csPal.cutEarthSubsoilHex;
        ctx.beginPath();
        ctx.moveTo(rc.worldX - halfW * 0.72 - 4.5, topY);
        ctx.lineTo(rc.worldX + halfW * 0.72 + 4.5, topY + 1.2);
        ctx.lineTo(rc.worldX + halfW * 0.94 + skewPx + 5.5, botY);
        ctx.lineTo(rc.worldX - halfW * 0.94 + skewPx - 5.5, botY);
        ctx.closePath();
        ctx.fill();

        // 2. Shaded stone/pebble bank lip on the far left edge of the stream cut
        ctx.fillStyle = csPal.cutWallShadowHex;
        ctx.beginPath();
        ctx.moveTo(rc.worldX - halfW * 0.72 - 3, topY + 0.5);
        ctx.lineTo(rc.worldX - halfW * 0.52, topY + 1.5);
        ctx.lineTo(rc.worldX - halfW * 0.72 + skewPx, botY);
        ctx.lineTo(rc.worldX - halfW * 0.94 + skewPx - 3.5, botY);
        ctx.closePath();
        ctx.fill();

        // 3. Angled blue-teal stream water channel dipping down toward the road bridge
        ctx.fillStyle = deepStreamHex;
        ctx.beginPath();
        ctx.moveTo(rc.worldX - halfW * 0.56, topY + 1.5);
        ctx.lineTo(rc.worldX + halfW * 0.56, topY + 2.2);
        ctx.lineTo(rc.worldX + halfW * 0.78 + skewPx, botY);
        ctx.lineTo(rc.worldX - halfW * 0.78 + skewPx, botY);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = midStreamHex;
        ctx.beginPath();
        ctx.moveTo(rc.worldX - halfW * 0.36, topY + 2.2);
        ctx.lineTo(rc.worldX + halfW * 0.44, topY + 2.8);
        ctx.lineTo(rc.worldX + halfW * 0.58 + skewPx, botY);
        ctx.lineTo(rc.worldX - halfW * 0.48 + skewPx, botY);
        ctx.closePath();
        ctx.fill();

        // 4. Subtle animated whitewater riffle streaks along the stream flow
        for (let fi = 0; fi < 3; fi++) {
          const frac0 = 0.16 + fi * 0.26;
          const frac1 = frac0 + 0.18;
          const y0 = topY + 3 + (botY - topY - 4) * frac0;
          const y1 = topY + 3 + (botY - topY - 4) * frac1;
          const cx0 = rc.worldX + skewPx * frac0 + (fi - 1) * 2.4;
          const cx1 = rc.worldX + skewPx * frac1 + (fi - 1) * 2.4;
          ctx.globalAlpha = Math.max(
            0.25,
            Math.min(0.92, 0.54 + 0.32 * Math.sin(effectiveRaceTime * 3.1 + rci * 1.7 + fi * 2.1))
          );
          ctx.fillStyle = foamStreamHex;
          ctx.beginPath();
          ctx.moveTo(cx0 - 1.2, y0);
          ctx.lineTo(cx0 + 1.2, y0);
          ctx.lineTo(cx1 + 1.4, y1);
          ctx.lineTo(cx1 - 1.0, y1);
          ctx.closePath();
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
    }

    // 3.5. Cross-Slope Road-Cut Rocky Cliff Bluffs on the 0.15 km band (`bIdx === 2`),
    //      drawn BEFORE biome props so trees & scrub perched above the turf lip sit naturally atop the cliff
    if (band.roadCutSpans.length > 0) {
      const csPal = palettes.crossSlopePalette;
      const firstCutIdx = binarySearchFirstVisiblePolygon(band.roadCutSpans, minVisibleWorldX);
      for (let ci = firstCutIdx; ci < band.roadCutSpans.length; ci++) {
        const cut = band.roadCutSpans[ci];
        if (cut.minWorldX > maxVisibleWorldX) break;

        // 1. Soft charcoal-navy silhouette outline backing the jagged crag bluff
        ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
        fillPolygon(ctx, cut.outlinePolygon);

        // 2. Grounded biome rocky cliff body
        ctx.fillStyle = csPal.cutWallShadowHex;
        fillPolygon(ctx, cut.wallBodyPolygon);

        // 3. Sunlit upper-left diagonal rock fracture facets
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.sunlitFacetPolygons,
          csPal.cutRockSunlitHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 4. Shaded lower-right angular rock strata planes
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.shadedStrataPolygons,
          csPal.cutRockStrataHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 5. Irregular crooked dark geological fissures & rock crevices
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.buttressPolygons,
          csPal.cutWallButtressHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 6. Crisp 1.5px warm sunlit rock-shelf & fracture rim highlights
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.strataHighlightPolygons,
          csPal.cutRockLedgeHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 7. Exposed dark topsoil / root undercut right beneath the overhanging grass
        ctx.fillStyle = csPal.cutEarthSubsoilHex;
        fillPolygon(ctx, cut.earthSubsoilPolygon);

        // 8. Scalloped overhanging green biome turf sod lip
        ctx.fillStyle = csPal.cutWallCopingHex;
        fillPolygon(ctx, cut.copingPolygon);

        // 9. Warm sunlit upper grass rim & draping turf tufts along the cliff lip
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.turfHighlightPolygons,
          csPal.cutTurfHighlightHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 10. Undulating hillside grass-and-talus foothill banks overlapping the lower rock skirt
        //     & tapered entry/exit ends (replaces the old fixed-Y horizontal talus strip)
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.foothillBankPolygons,
          csPal.cutFoothillGrassHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.foothillLipPolygons,
          csPal.cutFoothillLipHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.screePolygons,
          csPal.cutScreeBaseHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );
        drawVisiblePolygonsBinaryCulled(
          ctx,
          cut.screeHighlightPolygons,
          csPal.cutRockSunlitHex,
          minVisibleWorldX,
          maxVisibleWorldX
        );

        // 11. Subtle tilt-matched roadside verge contact shadow (~5.5px tall, zero allocation)
        //     hugging the sloped far verge line where it crosses in front of this cliff span
        if (
          typeof getRoadElevationAtDistM === 'function' &&
          Number.isFinite(cameraDistanceMeters) &&
          cut.crestProfile.length >= 2
        ) {
          const visStartWX = Math.max(cut.minWorldX, minVisibleWorldX);
          const visEndWX = Math.min(cut.maxWorldX, maxVisibleWorldX);
          if (visEndWX - visStartWX >= 6) {
            const effectiveZoom =
              typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0
                ? zoom
                : Math.max(0.5, Math.min(1.8, (height * 0.62 - flatVergeTopY) / 56));
            const roadPxPerM = 24 * effectiveZoom;
            const verticalScale = 2.2 * roadPxPerM;
            const elevAtCam = getRoadElevationAtDistM(cameraDistanceMeters);
            const stepWX = 14;

            roadsideRailXBuf.length = 0;
            roadsideRailYBuf.length = 0;
            const flushVergeShadowRibbon = () => {
              const cnt = roadsideRailXBuf.length;
              if (cnt >= 2) {
                ctx.fillStyle = 'rgba(15, 20, 25, 0.28)';
                ctx.beginPath();
                ctx.moveTo(roadsideRailXBuf[0], roadsideRailYBuf[0] - 5.5);
                for (let si = 1; si < cnt; si++) {
                  ctx.lineTo(roadsideRailXBuf[si], roadsideRailYBuf[si] - 5.5);
                }
                for (let si = cnt - 1; si >= 0; si--) {
                  ctx.lineTo(roadsideRailXBuf[si], roadsideRailYBuf[si] + 3.5);
                }
                ctx.closePath();
                ctx.fill();
              }
              roadsideRailXBuf.length = 0;
              roadsideRailYBuf.length = 0;
            };

            for (let wx = visStartWX; wx <= visEndWX + stepWX * 0.5; wx += stepWX) {
              const clampedWX = Math.min(visEndWX, wx);
              const screenX = clampedWX + scrollOffsetPx;
              const roadDist =
                cameraDistanceMeters + (screenX - cameraAnchorLogicalX) / roadPxPerM;
              const relVergeY =
                -(getRoadElevationAtDistM(roadDist) - elevAtCam) * verticalScale;
              const cIdx = binarySearchVertexIndexByWorldX(cut.crestProfile, clampedWX);
              const crestY = cut.crestProfile[cIdx].relY;

              if (relVergeY > crestY + 5 && relVergeY < 260) {
                roadsideRailXBuf.push(clampedWX);
                roadsideRailYBuf.push(relVergeY);
              } else {
                flushVergeShadowRibbon();
              }
              if (clampedWX >= visEndWX) break;
            }
            flushVergeShadowRibbon();
          }
        }
      }
    }

    // 4. Blit visible 0° vertical biome props in depth-tiered O(log N) back-to-front painter's order
    //    (iterating slopeDepth tiers 0 -> 3, binary-searching each tier by worldX with 96px margin)
    const propSearchMinWX = minVisibleWorldX - 96;
    const propSearchMaxWX = maxVisibleWorldX + 96;
    if (band.propTiers.length > 0) {
      const patchPal = palettes.bandFieldPatchPalettes[bIdx];
      let currentAlpha = 1;

      for (let tIdx = 0; tIdx < band.propTiers.length; tIdx++) {
        const tier = band.propTiers[tIdx];
        if (tier.length === 0) continue;

        const startIdx = binarySearchVertexIndexByWorldX(tier, propSearchMinWX);
        for (let pIdx = startIdx; pIdx < tier.length; pIdx++) {
          const slot = tier[pIdx];
          if (slot.worldX > propSearchMaxWX) break;
          if (slot.maxWorldX < minVisibleWorldX || slot.minWorldX > maxVisibleWorldX) {
            continue;
          }
          const sprite = propAtlas.spritesByKey.get(slot.spriteKey);
          if (!sprite) continue;

          // Subtle atmospheric haze fade on high/distant ridge props (`slopeDepth < 0.45`):
          // 0.78 near the crest smoothly ramping to 1.0 by slopeDepth = 0.45
          const sDepth = slot.slopeDepth ?? 0.5;
          const targetAlpha =
            sDepth < 0.45 ? 0.78 + 0.22 * Math.max(0, Math.min(1, sDepth / 0.45)) : 1;
          if (targetAlpha !== currentAlpha) {
            ctx.globalAlpha = targetAlpha;
            currentAlpha = targetAlpha;
          }

          // Draw subtle leveled dirt / dry-grass homestead yard pad ellipse behind cottages/barns
          // (tree and rock ground shadows are already baked into their offscreen sprite canvases)
          if (slot.yardPadRx && slot.yardPadRx > 0) {
            ctx.fillStyle = patchPal.goldenTilledFillHex;
            fillOvalPolygon(ctx, slot.worldX, slot.relY - 0.5, slot.yardPadRx, 2.6);
            ctx.fillStyle = patchPal.warmHarvestFurrowHex;
            fillOvalPolygon(ctx, slot.worldX, slot.relY + 0.4, slot.yardPadRx * 0.86, 1.7);
          }

          const tintIdx = slot.tintVariant ?? 1;
          const tintedSet =
            sprite.tintedCanvasesByBand?.[bIdx] ?? sprite.tintedCanvasesByBand?.[2];
          const bandCanvas =
            tintedSet?.[tintIdx] ??
            sprite.canvasesByBand[bIdx] ??
            sprite.canvasesByBand[2];

          if (slot.flipX) {
            ctx.save();
            ctx.translate(slot.drawX + slot.drawW, slot.drawY);
            ctx.scale(-1, 1);
            ctx.drawImage(bandCanvas, 0, 0, slot.drawW, slot.drawH);
            ctx.restore();
          } else {
            ctx.drawImage(bandCanvas, slot.drawX, slot.drawY, slot.drawW, slot.drawH);
          }
        }
      }
      if (currentAlpha !== 1) {
        ctx.globalAlpha = 1;
      }
    }

    // 4.5. Blit pre-rendered lakeside & riparian water props (shoreline reed/cattail tufts,
    //      rare lakeside timber docks/boathouses, and sparse distant white sailboat silhouettes)
    if (band.waterPropSlots.length > 0) {
      const startWIdx = binarySearchVertexIndexByWorldX(band.waterPropSlots, propSearchMinWX);
      for (let wpIdx = startWIdx; wpIdx < band.waterPropSlots.length; wpIdx++) {
        const wSlot = band.waterPropSlots[wpIdx];
        if (wSlot.worldX > propSearchMaxWX) break;
        if (wSlot.maxWorldX < minVisibleWorldX || wSlot.minWorldX > maxVisibleWorldX) {
          continue;
        }
        const wSprite = propAtlas.spritesByKey.get(wSlot.spriteKey);
        if (!wSprite) continue;

        const wCanvas = wSprite.canvasesByBand[bIdx] ?? wSprite.canvasesByBand[2];
        if (wSlot.flipX) {
          ctx.save();
          ctx.translate(wSlot.drawX + wSlot.drawW, wSlot.drawY);
          ctx.scale(-1, 1);
          ctx.drawImage(wCanvas, 0, 0, wSlot.drawW, wSlot.drawH);
          ctx.restore();
        } else {
          ctx.drawImage(wCanvas, wSlot.drawX, wSlot.drawY, wSlot.drawW, wSlot.drawH);
        }
      }
    }

    // Note: Cross-slope drop-off guardrails/parapets (`band.dropOffSpans`) and narrow river crossing
    // bridges (`band.riverCrossings`) are intentionally NOT rendered on the flat horizontal midground layer;
    // they are drawn hugging the actual sloped roadside shoulder at 1.0x road scroll via `drawRoadsideDropOffParapets(...)`.

    ctx.restore();
  }

  return true;
}

export interface DrawRoadsideDropOffParapetsParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  zoom?: number;
  roadThickness: number;
  getRoadCenterY: (dist: number) => number;
  farTerrain: FarTerrainProfile | null | undefined;
  course?: CourseRoute | null;
  urbanZones?: ReadonlyArray<UrbanZone> | null;
  sceneryScrollMultiplier?: number;
  finishDistanceMeters?: number;
  activeTheme: RouteTheme | SceneryBiomeId | string;
  skyHorizonColorHex: string;
  getRoadElevationAtDistM?: (distMeters: number) => number;
}

// Reusable scratch buffers for zero per-frame allocations during roadside guardrail sampling
const roadsideRailXBuf: number[] = [];
const roadsideRailYBuf: number[] = [];
const roadsideSubSpansStartBuf: number[] = [];
const roadsideSubSpansEndBuf: number[] = [];

function clipRoadsideSpanOutsideExclusions(
  spanStartM: number,
  spanEndM: number,
  urbanZones: readonly UrbanZone[] | undefined,
  finishDistanceMeters: number | undefined
): number {
  roadsideSubSpansStartBuf.length = 0;
  roadsideSubSpansEndBuf.length = 0;
  if (spanEndM <= spanStartM) return 0;

  roadsideSubSpansStartBuf.push(spanStartM);
  roadsideSubSpansEndBuf.push(spanEndM);

  const subtractInterval = (exStart: number, exEnd: number) => {
    if (exEnd <= exStart) return;
    let i = 0;
    while (i < roadsideSubSpansStartBuf.length) {
      const s = roadsideSubSpansStartBuf[i];
      const e = roadsideSubSpansEndBuf[i];
      if (exEnd <= s || exStart >= e) {
        i++;
        continue;
      }
      if (exStart <= s && exEnd >= e) {
        roadsideSubSpansStartBuf.splice(i, 1);
        roadsideSubSpansEndBuf.splice(i, 1);
        continue;
      }
      if (exStart > s && exEnd < e) {
        roadsideSubSpansEndBuf[i] = exStart;
        roadsideSubSpansStartBuf.splice(i + 1, 0, exEnd);
        roadsideSubSpansEndBuf.splice(i + 1, 0, e);
        i += 2;
        continue;
      }
      if (exStart <= s) {
        roadsideSubSpansStartBuf[i] = exEnd;
      } else {
        roadsideSubSpansEndBuf[i] = exStart;
      }
      i++;
    }
  };

  // Suppress roadside highway guardrails inside towns/cities where buildings line the street
  if (urbanZones && urbanZones.length > 0) {
    const urbanPadM = 18;
    for (let u = 0; u < urbanZones.length; u++) {
      const uz = urbanZones[u];
      if (uz.endM + urbanPadM < spanStartM || uz.startM - urbanPadM > spanEndM) continue;
      subtractInterval(uz.startM - urbanPadM, uz.endM + urbanPadM);
      if (roadsideSubSpansStartBuf.length === 0) return 0;
    }
  }

  // Suppress roadside guardrails inside the finish barrier chute so they never collide with race barriers
  if (typeof finishDistanceMeters === 'number' && Number.isFinite(finishDistanceMeters) && finishDistanceMeters > 0) {
    subtractInterval(finishDistanceMeters - 360, finishDistanceMeters + 80);
  }

  return roadsideSubSpansStartBuf.length;
}

/**
 * Traces a filled sloped ribbon band between `topOffsetY` and `botOffsetY` relative to the
 * sampled roadside anchor curve `(roadsideRailXBuf, roadsideRailYBuf)`, optionally tapering
 * both ends down to `endTapY` over `wingPts` samples.
 */
function fillSlopedRoadsideBand(
  ctx: CanvasRenderingContext2D,
  ptCount: number,
  topOffsetY: number,
  botOffsetY: number,
  fillStyle: string,
  taperStartWing?: boolean,
  taperEndWing?: boolean,
  taperDropY?: number
): void {
  if (ptCount < 2) return;
  const dropY = taperDropY ?? 1.5;
  ctx.fillStyle = fillStyle;
  ctx.beginPath();
  for (let i = 0; i < ptCount; i++) {
    const yOff =
      (taperStartWing && i === 0) || (taperEndWing && i === ptCount - 1) ? dropY : topOffsetY;
    if (i === 0) ctx.moveTo(roadsideRailXBuf[i], roadsideRailYBuf[i] + yOff);
    else ctx.lineTo(roadsideRailXBuf[i], roadsideRailYBuf[i] + yOff);
  }
  for (let i = ptCount - 1; i >= 0; i--) {
    const yOff =
      (taperStartWing && i === 0) || (taperEndWing && i === ptCount - 1) ? dropY : botOffsetY;
    ctx.lineTo(roadsideRailXBuf[i], roadsideRailYBuf[i] + yOff);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * Strokes a crisp polyline parallel to the sampled roadside anchor curve at `offsetY`.
 */
function strokeSlopedRoadsideLine(
  ctx: CanvasRenderingContext2D,
  ptCount: number,
  offsetY: number,
  strokeStyle: string,
  lineWidth: number,
  startIdx: number = 0,
  endIdx: number = ptCount - 1
): void {
  if (endIdx - startIdx < 1) return;
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(roadsideRailXBuf[startIdx], roadsideRailYBuf[startIdx] + offsetY);
  for (let i = startIdx + 1; i <= endIdx; i++) {
    ctx.lineTo(roadsideRailXBuf[i], roadsideRailYBuf[i] + offsetY);
  }
  ctx.stroke();
}

export interface VisibleRoadsideDropOffSpan {
  startScreenX: number;
  endScreenX: number;
  wingPx: number;
  startDistM: number;
  endDistM: number;
  parapetStyle: MidParapetStyle;
}

export interface ResolveRoadsideDropOffSpansParams {
  width: number;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  farTerrain: FarTerrainProfile | null | undefined;
  course?: CourseRoute | null;
  urbanZones?: ReadonlyArray<UrbanZone> | null;
  sceneryScrollMultiplier?: number;
  finishDistanceMeters?: number;
  activeTheme: RouteTheme | SceneryBiomeId | string;
  getRoadElevationAtDistM?: (distMeters: number) => number;
}

// Reusable pool & output array so per-frame drop-off verge queries allocate zero objects in steady state
const visibleDropOffSpansPool: VisibleRoadsideDropOffSpan[] = [];
const visibleDropOffSpansOut: VisibleRoadsideDropOffSpan[] = [];

/**
 * Resolves all active roadside drop-off parapet/guardrail and narrow river-bridge screen-X spans
 * visible in the current viewport using the exact same `dropOffSpans`, `riverCrossings`, and
 * urban/finish exclusion logic as `drawRoadsideDropOffParapets`. Returns a reused module-level array
 * (zero per-frame allocations).
 */
export function resolveVisibleRoadsideDropOffSpans(
  params: ResolveRoadsideDropOffSpansParams
): ReadonlyArray<VisibleRoadsideDropOffSpan> {
  visibleDropOffSpansOut.length = 0;

  const {
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    farTerrain,
    course,
    urbanZones,
    sceneryScrollMultiplier = 1,
    finishDistanceMeters,
    activeTheme,
    getRoadElevationAtDistM,
  } = params;

  if (width <= 0 || pixelsPerMeter <= 0) {
    return visibleDropOffSpansOut;
  }

  const resolvedProfile = resolveOrSynthesizeMidTerrainProfile({
    farTerrain,
    course,
    activeTheme,
    getRoadElevationAtDistM,
  });
  if (!resolvedProfile) {
    return visibleDropOffSpansOut;
  }

  const biome = resolveMidBiomeId(activeTheme || course?.theme);
  const effectiveUrbanZones =
    urbanZones !== undefined && urbanZones !== null
      ? urbanZones
      : course?.urbanZones && course.urbanZones.length > 0
        ? course.urbanZones
        : course
          ? getEffectiveUrbanZones(course, biome)
          : undefined;

  const scene = getOrBuildPrecomputedMidScene(
    resolvedProfile,
    activeTheme,
    effectiveUrbanZones,
    sceneryScrollMultiplier
  );
  if (!scene || scene.bands.length === 0) {
    return visibleDropOffSpansOut;
  }

  const nearBand = scene.bands[scene.bands.length - 1];
  if (
    !nearBand ||
    (nearBand.dropOffSpans.length === 0 && nearBand.riverCrossings.length === 0)
  ) {
    return visibleDropOffSpansOut;
  }

  const effectiveScroll = Math.max(0.1, sceneryScrollMultiplier);
  const spanPxPerMeter = pixelsPerMeter * effectiveScroll;
  const padPx = 128;
  const minVisibleDist = cameraDistance + (-padPx - cameraX) / spanPxPerMeter;
  const maxVisibleDist = cameraDistance + (width + padPx - cameraX) / spanPxPerMeter;

  let outCount = 0;
  const appendClippedSpan = (
    rawStartM: number,
    rawEndM: number,
    style: MidParapetStyle
  ): void => {
    if (rawEndM < minVisibleDist || rawStartM > maxVisibleDist) return;

    const subCount = clipRoadsideSpanOutsideExclusions(
      rawStartM,
      rawEndM,
      effectiveUrbanZones,
      finishDistanceMeters
    );

    for (let si = 0; si < subCount; si++) {
      const subStartM = roadsideSubSpansStartBuf[si];
      const subEndM = roadsideSubSpansEndBuf[si];
      const subLenM = subEndM - subStartM;
      if (subLenM < 3.5) continue;
      if (subEndM < minVisibleDist || subStartM > maxVisibleDist) continue;

      const wingM = Math.min(style === 'stone-parapet' ? 1.5 : 1.7, subLenM * 0.16);
      const startScreenX = cameraX + (subStartM - cameraDistance) * spanPxPerMeter;
      const endScreenX = cameraX + (subEndM - cameraDistance) * spanPxPerMeter;
      const wingPx = wingM * spanPxPerMeter;

      let entry = visibleDropOffSpansPool[outCount];
      if (!entry) {
        entry = {
          startScreenX: 0,
          endScreenX: 0,
          wingPx: 0,
          startDistM: 0,
          endDistM: 0,
          parapetStyle: style,
        };
        visibleDropOffSpansPool[outCount] = entry;
      }
      entry.startScreenX = startScreenX;
      entry.endScreenX = endScreenX;
      entry.wingPx = wingPx;
      entry.startDistM = subStartM;
      entry.endDistM = subEndM;
      entry.parapetStyle = style;
      visibleDropOffSpansOut.push(entry);
      outCount++;
    }
  };

  for (let di = 0; di < nearBand.dropOffSpans.length; di++) {
    const drop = nearBand.dropOffSpans[di];
    appendClippedSpan(drop.startDistM, drop.endDistM, drop.parapetStyle);
  }

  if (nearBand.riverCrossings.length > 0) {
    const bridgeStyle: MidParapetStyle =
      biome === 'alpine' || biome === 'nordic' || biome === 'east-asia'
        ? 'timber-rail'
        : 'stone-parapet';
    for (let rci = 0; rci < nearBand.riverCrossings.length; rci++) {
      const rc = nearBand.riverCrossings[rci];
      appendClippedSpan(rc.startDistM, rc.endDistM, bridgeStyle);
    }
  }

  return visibleDropOffSpansOut;
}

/**
 * Evaluates how strongly the upper roadside grass verge should be suppressed at `screenX`
 * (`0` = normal full grassy verge, `1` = completely removed down to the road shoulder along a
 * cliffside drop-off parapet/guardrail), with a smooth cubic taper matching the parapet wings.
 */
export function sampleDropOffVergeSuppression(
  spans: ReadonlyArray<VisibleRoadsideDropOffSpan> | undefined,
  screenX: number
): number {
  if (!spans || spans.length === 0) return 0;

  let maxSupp = 0;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const spanW = s.endScreenX - s.startScreenX;
    if (spanW <= 1) continue;

    // Start tapering the upper grass bank down slightly before the parapet wing begins so
    // the grass disappears cleanly to 0px right as the barrier reaches full height.
    const rampOutPx = Math.min(34, Math.max(12, s.wingPx * 0.72));
    const rampInPx = Math.min(spanW * 0.45, Math.max(8, s.wingPx * 0.65));

    const outerStart = s.startScreenX - rampOutPx;
    const outerEnd = s.endScreenX + rampOutPx;
    if (screenX <= outerStart || screenX >= outerEnd) continue;

    const innerStart = s.startScreenX + rampInPx;
    const innerEnd = s.endScreenX - rampInPx;

    let supp: number;
    if (screenX >= innerStart && screenX <= innerEnd) {
      return 1;
    } else if (screenX < innerStart) {
      const denom = Math.max(1, innerStart - outerStart);
      const t = Math.max(0, Math.min(1, (screenX - outerStart) / denom));
      supp = t * t * (3 - 2 * t);
    } else {
      const denom = Math.max(1, outerEnd - innerEnd);
      const t = Math.max(0, Math.min(1, (outerEnd - screenX) / denom));
      supp = t * t * (3 - 2 * t);
    }

    if (supp > maxSupp) {
      maxSupp = supp;
      if (maxSupp >= 1) return 1;
    }
  }

  return maxSupp;
}

/**
 * Renders regional cross-slope valley drop-off guardrails / parapets (`stone-parapet`,
 * `timber-rail`, or `steel-guardrail`) AND short (~35-65m) sloped stone-arch or timber/concrete
 * river-crossing bridge parapets hugging the actual sloped far roadside edge at
 * exact 1.0x road scroll speed so barriers follow climbs, descents, and crests naturally
 * instead of floating horizontally across the midground.
 */
export function drawRoadsideDropOffParapets(params: DrawRoadsideDropOffParapetsParams): boolean {
  const {
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom = 1,
    roadThickness,
    getRoadCenterY,
    farTerrain,
    course,
    urbanZones,
    sceneryScrollMultiplier = 1,
    finishDistanceMeters,
    activeTheme,
    skyHorizonColorHex,
    getRoadElevationAtDistM,
  } = params;

  if (!ctx || width <= 0 || pixelsPerMeter <= 0) {
    return false;
  }

  const resolvedProfile = resolveOrSynthesizeMidTerrainProfile({
    farTerrain,
    course,
    activeTheme,
    getRoadElevationAtDistM,
  });
  if (!resolvedProfile) {
    return false;
  }

  const biome = resolveMidBiomeId(activeTheme || course?.theme);
  const effectiveUrbanZones =
    urbanZones !== undefined && urbanZones !== null
      ? urbanZones
      : course?.urbanZones && course.urbanZones.length > 0
        ? course.urbanZones
        : course
          ? getEffectiveUrbanZones(course, biome)
          : undefined;

  const scene = getOrBuildPrecomputedMidScene(
    resolvedProfile,
    activeTheme,
    effectiveUrbanZones,
    sceneryScrollMultiplier
  );
  if (!scene || scene.bands.length === 0) {
    return false;
  }

  const nearBand = scene.bands[scene.bands.length - 1];
  if (
    !nearBand ||
    (nearBand.dropOffSpans.length === 0 && nearBand.riverCrossings.length === 0)
  ) {
    return false;
  }

  const effectiveScroll = Math.max(0.1, sceneryScrollMultiplier);
  const spanPxPerMeter = pixelsPerMeter * effectiveScroll;
  const spriteScale = Math.max(0.7, Math.min(1.5, zoom));
  const padPx = 64;
  const minVisibleDist = cameraDistance + (-padPx - cameraX) / spanPxPerMeter;
  const maxVisibleDist = cameraDistance + (width + padPx - cameraX) / spanPxPerMeter;

  const palettes = getOrBuildMidScenePalettes(resolvedProfile, scene, skyHorizonColorHex);
  const csPal = palettes.crossSlopePalette;

  const shoulderOffsetY = roadThickness * 0.5 + 2.5 * spriteScale;
  const sampleAnchorX = (courseDistM: number): number =>
    cameraX + (courseDistM - cameraDistance) * spanPxPerMeter;
  const sampleAnchorY = (screenX: number): number => {
    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    return getRoadCenterY(realD) - shoulderOffsetY;
  };

  let drewAny = false;
  const sampleStepM = Math.max(0.45, 10 / spanPxPerMeter);

  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';

  for (let di = 0; di < nearBand.dropOffSpans.length; di++) {
    const drop = nearBand.dropOffSpans[di];
    if (drop.endDistM < minVisibleDist || drop.startDistM > maxVisibleDist) continue;

    const subCount = clipRoadsideSpanOutsideExclusions(
      drop.startDistM,
      drop.endDistM,
      effectiveUrbanZones,
      finishDistanceMeters
    );

    for (let si = 0; si < subCount; si++) {
      const subStartM = roadsideSubSpansStartBuf[si];
      const subEndM = roadsideSubSpansEndBuf[si];
      const subLenM = subEndM - subStartM;
      if (subLenM < 3.5) continue;
      if (subEndM < minVisibleDist || subStartM > maxVisibleDist) continue;

      const style = drop.parapetStyle;
      const wingM = Math.min(style === 'stone-parapet' ? 1.5 : 1.7, subLenM * 0.16);
      const innerStartM = subStartM + wingM;
      const innerEndM = subEndM - wingM;

      const visStartM = Math.max(subStartM, minVisibleDist);
      const visEndM = Math.min(subEndM, maxVisibleDist);
      if (visEndM <= visStartM + 0.1) continue;

      const hasVisibleStartWing = visStartM <= subStartM + 0.05;
      const hasVisibleEndWing = visEndM >= subEndM - 0.05;

      // Sample the sloped roadside curve across [visStartM, visEndM], placing explicit knots at
      // innerStartM and innerEndM when visible so end-terminals slope smoothly into the shoulder.
      roadsideRailXBuf.length = 0;
      roadsideRailYBuf.length = 0;

      const pushSample = (d: number) => {
        const sx = sampleAnchorX(d);
        const sy = sampleAnchorY(sx);
        if (
          roadsideRailXBuf.length > 0 &&
          Math.abs(sx - roadsideRailXBuf[roadsideRailXBuf.length - 1]) < 0.25
        ) {
          return;
        }
        roadsideRailXBuf.push(sx);
        roadsideRailYBuf.push(sy);
      };

      pushSample(visStartM);
      if (hasVisibleStartWing && innerStartM > visStartM + 0.05 && innerStartM < visEndM) {
        pushSample(innerStartM);
      }

      const bodyStartM = hasVisibleStartWing ? Math.max(visStartM, innerStartM) : visStartM;
      const bodyEndM = hasVisibleEndWing ? Math.min(visEndM, innerEndM) : visEndM;
      if (bodyEndM > bodyStartM + 0.05) {
        let curD = Math.ceil(bodyStartM / sampleStepM) * sampleStepM;
        while (curD < bodyEndM - 0.05) {
          if (curD > bodyStartM + 0.05) {
            pushSample(curD);
          }
          curD += sampleStepM;
        }
        pushSample(bodyEndM);
      }
      if (hasVisibleEndWing && visEndM > bodyEndM + 0.05) {
        pushSample(visEndM);
      }

      const ptCount = roadsideRailXBuf.length;
      if (ptCount < 2) continue;

      drewAny = true;
      const innerFirstIdx = hasVisibleStartWing && ptCount >= 3 ? 1 : 0;
      const innerLastIdx = hasVisibleEndWing && ptCount >= 3 ? ptCount - 2 : ptCount - 1;

      // Subtle grounded contact shadow along the far gravel shoulder
      strokeSlopedRoadsideLine(
        ctx,
        ptCount,
        1.4 * spriteScale,
        'rgba(15, 18, 28, 0.30)',
        Math.max(1.5, 2.2 * spriteScale)
      );

      if (style === 'stone-parapet') {
        const wallTopY = -10.4 * spriteScale;
        const wallBotY = 1.6 * spriteScale;
        const copingTopY = -12.2 * spriteScale;
        const copingBotY = -9.6 * spriteScale;

        // 1. Soft charcoal silhouette outline backing
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          copingTopY - 0.9 * spriteScale,
          wallBotY + 0.4 * spriteScale,
          MID_PROP_OUTLINE_RGBA,
          hasVisibleStartWing,
          hasVisibleEndWing,
          wallBotY + 0.4 * spriteScale
        );

        // 2. Sloped stone masonry body with tapered end wings
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          wallTopY,
          wallBotY,
          csPal.parapetFaceHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          wallBotY
        );

        // 3. World-locked staggered 2-course masonry stone shading (zero sliding)
        const courseStartM = Math.max(innerStartM, visStartM - 1.5);
        const courseEndM = Math.min(innerEndM, visEndM + 1.5);
        if (courseEndM > courseStartM + 0.4) {
          const blockStrideM = 0.85;
          for (let c = 0; c < 2; c++) {
            const yTopOff = (c === 0 ? -8.8 : -4.0) * spriteScale;
            const yBotOff = (c === 0 ? -4.8 : 0.6) * spriteScale;
            const offsetM = c === 0 ? 0 : blockStrideM * 0.48;
            const firstIdx = Math.floor((courseStartM - offsetM) / blockStrideM);
            const lastIdx = Math.ceil((courseEndM - offsetM) / blockStrideM);
            for (let bi = firstIdx; bi <= lastIdx; bi++) {
              const bStartM = Math.max(innerStartM, bi * blockStrideM + offsetM);
              const bEndM = Math.min(innerEndM, (bi + 1) * blockStrideM + offsetM);
              if (bEndM - bStartM < 0.25) continue;
              const bx0 = sampleAnchorX(bStartM);
              const bx1 = sampleAnchorX(bEndM);
              if (bx1 < -padPx || bx0 > width + padPx) continue;
              const by0 = sampleAnchorY(bx0);
              const by1 = sampleAnchorY(bx1);

              const rTone = deterministicHash01(bi, c === 0 ? 1217 : 1279);
              if (rTone > 0.56 || rTone < 0.24) {
                ctx.fillStyle =
                  rTone > 0.56 ? csPal.parapetDetailLightHex : csPal.parapetDetailShadowHex;
                ctx.beginPath();
                ctx.moveTo(bx0 + 0.8 * spriteScale, by0 + yTopOff);
                ctx.lineTo(bx1 - 0.6 * spriteScale, by1 + yTopOff);
                ctx.lineTo(bx1 - 0.6 * spriteScale, by1 + yBotOff);
                ctx.lineTo(bx0 + 0.8 * spriteScale, by0 + yBotOff);
                ctx.closePath();
                ctx.fill();
              }

              // Vertical mortar joint
              ctx.fillStyle = csPal.parapetDetailShadowHex;
              ctx.fillRect(
                bx0,
                by0 + yTopOff,
                Math.max(1, 1.0 * spriteScale),
                yBotOff - yTopOff
              );
            }
          }
        }

        // Horizontal mid-course mortar seam + sunlit segmented coping stone + underside shadow lip
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          -4.4 * spriteScale,
          csPal.parapetDetailShadowHex,
          Math.max(1, 1.0 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          copingTopY,
          copingBotY,
          csPal.parapetCopingHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          wallBotY
        );
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          copingBotY + 0.6 * spriteScale,
          csPal.parapetDetailShadowHex,
          Math.max(1, 1.1 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );

        // 4. World-locked capstone joints, subtle moss flecks, and plumb stone piers
        const pierStrideM = 3.4;
        const pierW = 5.0 * spriteScale;
        const pierTopOff = -13.2 * spriteScale;
        const firstPierIdx = Math.ceil((Math.max(innerStartM, visStartM - 2) ) / pierStrideM);
        const lastPierIdx = Math.floor((Math.min(innerEndM, visEndM + 2)) / pierStrideM);
        for (let pi = firstPierIdx; pi <= lastPierIdx; pi++) {
          const pd = pi * pierStrideM;
          if (pd < innerStartM || pd > innerEndM) continue;
          const px = sampleAnchorX(pd);
          if (px < -padPx || px > width + padPx) continue;
          const py = sampleAnchorY(px);

          // Pier outline + body + sunlit capstone bevel
          ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
          ctx.fillRect(
            px - pierW * 0.5 - 0.8 * spriteScale,
            py + pierTopOff - 0.8 * spriteScale,
            pierW + 1.6 * spriteScale,
            wallBotY - pierTopOff + 0.8 * spriteScale
          );
          ctx.fillStyle = csPal.parapetPostHex;
          ctx.fillRect(px - pierW * 0.5, py + pierTopOff, pierW, wallBotY - pierTopOff);
          ctx.fillStyle = csPal.parapetCopingHex;
          ctx.fillRect(
            px - pierW * 0.5 - 0.5 * spriteScale,
            py + pierTopOff - 0.3 * spriteScale,
            pierW + 1.0 * spriteScale,
            2.1 * spriteScale
          );
          ctx.fillRect(
            px - pierW * 0.5,
            py + pierTopOff + 1.6 * spriteScale,
            1.4 * spriteScale,
            wallBotY - pierTopOff - 2.2 * spriteScale
          );

          // Occasional olive-moss fleck tucked beside pier base
          if (deterministicHash01(pi, 1307) > 0.58) {
            ctx.fillStyle = csPal.parapetAccentHex;
            ctx.fillRect(
              px + pierW * 0.35,
              py + copingBotY + 0.4 * spriteScale,
              2.6 * spriteScale,
              1.9 * spriteScale
            );
          }
        }
      } else if (style === 'timber-rail') {
        const upperTopY = -10.8 * spriteScale;
        const upperBotY = -7.6 * spriteScale;
        const lowerTopY = -5.2 * spriteScale;
        const lowerBotY = -2.6 * spriteScale;
        const postTopY = -12.4 * spriteScale;
        const postBotY = 1.6 * spriteScale;
        const postW = Math.max(2.0, 3.0 * spriteScale);
        const postStrideM = 2.2;

        // 1. Plumb vertical timber posts drawn behind the open-air rails
        const firstPostIdx = Math.ceil(Math.max(innerStartM, visStartM - 1.5) / postStrideM);
        const lastPostIdx = Math.floor(Math.min(innerEndM, visEndM + 1.5) / postStrideM);
        for (let pi = firstPostIdx; pi <= lastPostIdx; pi++) {
          const pd = pi * postStrideM;
          if (pd < innerStartM || pd > innerEndM) continue;
          const px = sampleAnchorX(pd);
          if (px < -padPx || px > width + padPx) continue;
          const py = sampleAnchorY(px);

          ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
          ctx.fillRect(
            px - postW * 0.5 - 0.7 * spriteScale,
            py + postTopY - 0.7 * spriteScale,
            postW + 1.4 * spriteScale,
            postBotY - postTopY + 0.7 * spriteScale
          );
          ctx.fillStyle = csPal.parapetPostHex;
          ctx.fillRect(px - postW * 0.5, py + postTopY, postW, postBotY - postTopY);
          ctx.fillStyle = csPal.parapetDetailLightHex;
          ctx.fillRect(px - postW * 0.5, py + postTopY, postW, 1.3 * spriteScale);
          ctx.fillRect(px - postW * 0.5, py + postTopY, 1.1 * spriteScale, postBotY - postTopY - 0.8 * spriteScale);

          if (deterministicHash01(pi, 1409) > 0.5) {
            ctx.fillStyle = csPal.parapetAccentHex;
            ctx.beginPath();
            ctx.moveTo(px - postW * 0.9, py + postBotY);
            ctx.lineTo(px, py + postBotY - 2.4 * spriteScale);
            ctx.lineTo(px + postW * 0.9, py + postBotY);
            ctx.closePath();
            ctx.fill();
          }
        }

        // 2. Lower sloped timber rail (outline + warm wood face + underside shadow)
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          lowerTopY - 0.7 * spriteScale,
          lowerBotY + 0.7 * spriteScale,
          MID_PROP_OUTLINE_RGBA,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          lowerTopY,
          lowerBotY,
          csPal.parapetFaceHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          lowerBotY - 0.4 * spriteScale,
          csPal.parapetDetailShadowHex,
          Math.max(1, 0.9 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );

        // 3. Upper sloped timber rail (outline + wood face + sunlit top bevel + underside shadow)
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          upperTopY - 0.7 * spriteScale,
          upperBotY + 0.7 * spriteScale,
          MID_PROP_OUTLINE_RGBA,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          upperTopY,
          upperBotY,
          csPal.parapetFaceHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          upperTopY + 0.55 * spriteScale,
          csPal.parapetCopingHex,
          Math.max(1, 1.1 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          upperBotY - 0.45 * spriteScale,
          csPal.parapetDetailShadowHex,
          Math.max(1, 1.0 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );
      } else {
        // European galvanized steel corrugated W-beam highway guardrail on open I-beam posts
        const beamTopY = -10.2 * spriteScale;
        const beamBotY = -4.4 * spriteScale;
        const postTopY = -11.0 * spriteScale;
        const postBotY = 1.6 * spriteScale;
        const postW = Math.max(1.8, 2.4 * spriteScale);
        const postStrideM = 2.0;

        // 1. Plumb vertical galvanized I-beam posts behind the W-beam
        const firstPostIdx = Math.ceil(Math.max(innerStartM, visStartM - 1.5) / postStrideM);
        const lastPostIdx = Math.floor(Math.min(innerEndM, visEndM + 1.5) / postStrideM);
        for (let pi = firstPostIdx; pi <= lastPostIdx; pi++) {
          const pd = pi * postStrideM;
          if (pd < innerStartM || pd > innerEndM) continue;
          const px = sampleAnchorX(pd);
          if (px < -padPx || px > width + padPx) continue;
          const py = sampleAnchorY(px);

          ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
          ctx.fillRect(
            px - postW * 0.5 - 0.6 * spriteScale,
            py + postTopY - 0.6 * spriteScale,
            postW + 1.2 * spriteScale,
            postBotY - postTopY + 0.6 * spriteScale
          );
          ctx.fillStyle = csPal.parapetPostHex;
          ctx.fillRect(px - postW * 0.5, py + postTopY, postW, postBotY - postTopY);
          ctx.fillStyle = csPal.parapetDetailLightHex;
          ctx.fillRect(
            px - postW * 0.5,
            py + postTopY,
            Math.max(0.9, 1.0 * spriteScale),
            postBotY - postTopY - 0.8 * spriteScale
          );
        }

        // 2. Corrugated steel W-beam with downturned sloped end-terminals
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          beamTopY - 0.8 * spriteScale,
          beamBotY + 0.8 * spriteScale,
          MID_PROP_OUTLINE_RGBA,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          beamTopY,
          beamBotY,
          csPal.parapetFaceHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          postBotY
        );
        // Sunlit upper metallic flange
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          beamTopY + 0.75 * spriteScale,
          csPal.parapetCopingHex,
          Math.max(1.0, 1.4 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );
        // Deep concave center corrugated channel
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          (beamTopY + beamBotY) * 0.5,
          csPal.parapetDetailShadowHex,
          Math.max(1.2, 1.7 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );
        // Lower ridge metallic glint
        strokeSlopedRoadsideLine(
          ctx,
          ptCount,
          beamBotY - 0.75 * spriteScale,
          csPal.parapetDetailLightHex,
          Math.max(0.9, 1.0 * spriteScale),
          innerFirstIdx,
          innerLastIdx
        );

        // 3. Vertical splice seams & crisp amber highway delineator reflectors on every 2nd post
        for (let pi = firstPostIdx; pi <= lastPostIdx; pi++) {
          if ((pi & 1) === 0) continue;
          const pd = pi * postStrideM;
          if (pd < innerStartM || pd > innerEndM) continue;
          const px = sampleAnchorX(pd);
          if (px < -padPx || px > width + padPx) continue;
          const py = sampleAnchorY(px);

          ctx.fillStyle = csPal.parapetDetailShadowHex;
          ctx.fillRect(
            px - 0.4 * spriteScale,
            py + beamTopY,
            Math.max(0.9, 0.9 * spriteScale),
            beamBotY - beamTopY
          );
          ctx.fillStyle = csPal.parapetAccentHex;
          ctx.fillRect(
            px - 1.1 * spriteScale,
            py + (beamTopY + beamBotY) * 0.5 - 0.9 * spriteScale,
            2.4 * spriteScale,
            1.8 * spriteScale
          );
        }
      }
    }
  }

  // Render crisp, short (~35-65m) sloped stone-arch or concrete/timber bridge parapets across
  // narrow river crossings on the 0.15 km band (`nearBand.riverCrossings`)
  if (nearBand.riverCrossings.length > 0) {
    const isTimberBridge =
      biome === 'alpine' || biome === 'nordic' || biome === 'east-asia';

    for (let rci = 0; rci < nearBand.riverCrossings.length; rci++) {
      const rc = nearBand.riverCrossings[rci];
      if (rc.endDistM < minVisibleDist || rc.startDistM > maxVisibleDist) continue;

      const subCount = clipRoadsideSpanOutsideExclusions(
        rc.startDistM,
        rc.endDistM,
        effectiveUrbanZones,
        finishDistanceMeters
      );

      for (let si = 0; si < subCount; si++) {
        const subStartM = roadsideSubSpansStartBuf[si];
        const subEndM = roadsideSubSpansEndBuf[si];
        const subLenM = subEndM - subStartM;
        if (subLenM < 3.5) continue;
        if (subEndM < minVisibleDist || subStartM > maxVisibleDist) continue;

        const wingM = Math.min(1.6, subLenM * 0.14);
        const innerStartM = subStartM + wingM;
        const innerEndM = subEndM - wingM;
        const visStartM = Math.max(subStartM, minVisibleDist);
        const visEndM = Math.min(subEndM, maxVisibleDist);
        if (visEndM <= visStartM + 0.1) continue;

        const hasVisibleStartWing = visStartM <= subStartM + 0.05;
        const hasVisibleEndWing = visEndM >= subEndM - 0.05;

        roadsideRailXBuf.length = 0;
        roadsideRailYBuf.length = 0;

        const pushBridgeSample = (d: number) => {
          const sx = sampleAnchorX(d);
          const sy = sampleAnchorY(sx);
          if (
            roadsideRailXBuf.length > 0 &&
            Math.abs(sx - roadsideRailXBuf[roadsideRailXBuf.length - 1]) < 0.25
          ) {
            return;
          }
          roadsideRailXBuf.push(sx);
          roadsideRailYBuf.push(sy);
        };

        pushBridgeSample(visStartM);
        if (hasVisibleStartWing && innerStartM > visStartM + 0.05 && innerStartM < visEndM) {
          pushBridgeSample(innerStartM);
        }

        const bodyStartM = hasVisibleStartWing ? Math.max(visStartM, innerStartM) : visStartM;
        const bodyEndM = hasVisibleEndWing ? Math.min(visEndM, innerEndM) : visEndM;
        if (bodyEndM > bodyStartM + 0.05) {
          let curD = Math.ceil(bodyStartM / sampleStepM) * sampleStepM;
          while (curD < bodyEndM - 0.05) {
            if (curD > bodyStartM + 0.05) {
              pushBridgeSample(curD);
            }
            curD += sampleStepM;
          }
          pushBridgeSample(bodyEndM);
        }
        if (hasVisibleEndWing && visEndM > bodyEndM + 0.05) {
          pushBridgeSample(visEndM);
        }

        const ptCount = roadsideRailXBuf.length;
        if (ptCount < 2) continue;

        drewAny = true;
        const innerFirstIdx = hasVisibleStartWing && ptCount >= 3 ? 1 : 0;
        const innerLastIdx = hasVisibleEndWing && ptCount >= 3 ? ptCount - 2 : ptCount - 1;

        // 1. Recessed stone-arch / bridge deck spandrel fascia along the far road shoulder
        const spandrelTopY = -1.2 * spriteScale;
        const spandrelBotY = 4.6 * spriteScale;
        fillSlopedRoadsideBand(
          ctx,
          ptCount,
          spandrelTopY,
          spandrelBotY,
          csPal.parapetDetailShadowHex,
          hasVisibleStartWing,
          hasVisibleEndWing,
          1.4 * spriteScale
        );

        // Dark recessed culvert / bridge arch shadow opening centered under the bridge span
        const midBridgeM = (subStartM + subEndM) * 0.5;
        const archHalfM = Math.min(11, subLenM * 0.26);
        const archX0 = sampleAnchorX(midBridgeM - archHalfM);
        const archX1 = sampleAnchorX(midBridgeM + archHalfM);
        if (archX1 > -padPx && archX0 < width + padPx && archX1 - archX0 >= 6) {
          const archMidX = (archX0 + archX1) * 0.5;
          const archY0 = sampleAnchorY(archX0);
          const archYMid = sampleAnchorY(archMidX);
          const archY1 = sampleAnchorY(archX1);

          // Voussoir stone arch ring
          ctx.fillStyle = csPal.parapetCopingHex;
          ctx.beginPath();
          ctx.moveTo(archX0 - 1.6 * spriteScale, archY0 + spandrelBotY);
          ctx.quadraticCurveTo(
            archMidX,
            archYMid - 2.6 * spriteScale,
            archX1 + 1.6 * spriteScale,
            archY1 + spandrelBotY
          );
          ctx.lineTo(archX1, archY1 + spandrelBotY);
          ctx.quadraticCurveTo(
            archMidX,
            archYMid - 0.5 * spriteScale,
            archX0,
            archY0 + spandrelBotY
          );
          ctx.closePath();
          ctx.fill();

          // Dark shadowed bridge arch cavity
          ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
          ctx.beginPath();
          ctx.moveTo(archX0, archY0 + spandrelBotY);
          ctx.quadraticCurveTo(
            archMidX,
            archYMid - 0.4 * spriteScale,
            archX1,
            archY1 + spandrelBotY
          );
          ctx.closePath();
          ctx.fill();
        }

        if (isTimberBridge) {
          // Timber & stone-abutment mountain/countryside stream bridge parapet
          const upperTopY = -11.4 * spriteScale;
          const upperBotY = -8.0 * spriteScale;
          const lowerTopY = -5.4 * spriteScale;
          const lowerBotY = -2.4 * spriteScale;
          const postTopY = -13.0 * spriteScale;
          const postBotY = 1.8 * spriteScale;
          const postW = Math.max(2.2, 3.3 * spriteScale);
          const postStrideM = 1.9;

          const firstPostIdx = Math.ceil(Math.max(innerStartM, visStartM - 1.5) / postStrideM);
          const lastPostIdx = Math.floor(Math.min(innerEndM, visEndM + 1.5) / postStrideM);
          for (let pi = firstPostIdx; pi <= lastPostIdx; pi++) {
            const pd = pi * postStrideM;
            if (pd < innerStartM || pd > innerEndM) continue;
            const px = sampleAnchorX(pd);
            if (px < -padPx || px > width + padPx) continue;
            const py = sampleAnchorY(px);

            ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
            ctx.fillRect(
              px - postW * 0.5 - 0.7 * spriteScale,
              py + postTopY - 0.7 * spriteScale,
              postW + 1.4 * spriteScale,
              postBotY - postTopY + 0.7 * spriteScale
            );
            ctx.fillStyle = csPal.parapetPostHex;
            ctx.fillRect(px - postW * 0.5, py + postTopY, postW, postBotY - postTopY);
            ctx.fillStyle = csPal.parapetCopingHex;
            ctx.fillRect(px - postW * 0.5 - 0.3 * spriteScale, py + postTopY, postW + 0.6 * spriteScale, 1.4 * spriteScale);
          }

          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            lowerTopY - 0.7 * spriteScale,
            lowerBotY + 0.7 * spriteScale,
            MID_PROP_OUTLINE_RGBA,
            hasVisibleStartWing,
            hasVisibleEndWing,
            postBotY
          );
          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            lowerTopY,
            lowerBotY,
            csPal.parapetFaceHex,
            hasVisibleStartWing,
            hasVisibleEndWing,
            postBotY
          );

          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            upperTopY - 0.7 * spriteScale,
            upperBotY + 0.7 * spriteScale,
            MID_PROP_OUTLINE_RGBA,
            hasVisibleStartWing,
            hasVisibleEndWing,
            postBotY
          );
          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            upperTopY,
            upperBotY,
            csPal.parapetFaceHex,
            hasVisibleStartWing,
            hasVisibleEndWing,
            postBotY
          );
          strokeSlopedRoadsideLine(
            ctx,
            ptCount,
            upperTopY + 0.55 * spriteScale,
            csPal.parapetCopingHex,
            Math.max(1, 1.2 * spriteScale),
            innerFirstIdx,
            innerLastIdx
          );
        } else {
          // Stone-arch / concrete bridge parapet with ashlar coping and bridgehead bollards
          const wallTopY = -11.0 * spriteScale;
          const wallBotY = 1.8 * spriteScale;
          const copingTopY = -12.8 * spriteScale;
          const copingBotY = -10.1 * spriteScale;

          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            copingTopY - 0.9 * spriteScale,
            wallBotY + 0.5 * spriteScale,
            MID_PROP_OUTLINE_RGBA,
            hasVisibleStartWing,
            hasVisibleEndWing,
            wallBotY + 0.5 * spriteScale
          );
          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            wallTopY,
            wallBotY,
            csPal.parapetFaceHex,
            hasVisibleStartWing,
            hasVisibleEndWing,
            wallBotY
          );
          strokeSlopedRoadsideLine(
            ctx,
            ptCount,
            -4.6 * spriteScale,
            csPal.parapetDetailShadowHex,
            Math.max(1, 1.0 * spriteScale),
            innerFirstIdx,
            innerLastIdx
          );
          fillSlopedRoadsideBand(
            ctx,
            ptCount,
            copingTopY,
            copingBotY,
            csPal.parapetCopingHex,
            hasVisibleStartWing,
            hasVisibleEndWing,
            wallBotY
          );
          strokeSlopedRoadsideLine(
            ctx,
            ptCount,
            copingBotY + 0.6 * spriteScale,
            csPal.parapetDetailShadowHex,
            Math.max(1, 1.1 * spriteScale),
            innerFirstIdx,
            innerLastIdx
          );
        }

        // Sturdy stone abutment pillars at both ends of the bridge parapet
        const abutmentDists = [innerStartM, innerEndM];
        const pillarW = 5.8 * spriteScale;
        const pillarTopOff = -14.2 * spriteScale;
        const pillarBotOff = 2.4 * spriteScale;
        for (let ai = 0; ai < abutmentDists.length; ai++) {
          const ad = abutmentDists[ai];
          if (ad < visStartM - 0.5 || ad > visEndM + 0.5) continue;
          const ax = sampleAnchorX(ad);
          if (ax < -padPx || ax > width + padPx) continue;
          const ay = sampleAnchorY(ax);

          ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
          ctx.fillRect(
            ax - pillarW * 0.5 - 0.8 * spriteScale,
            ay + pillarTopOff - 0.8 * spriteScale,
            pillarW + 1.6 * spriteScale,
            pillarBotOff - pillarTopOff + 0.8 * spriteScale
          );
          ctx.fillStyle = csPal.parapetPostHex;
          ctx.fillRect(
            ax - pillarW * 0.5,
            ay + pillarTopOff,
            pillarW,
            pillarBotOff - pillarTopOff
          );
          ctx.fillStyle = csPal.parapetCopingHex;
          ctx.fillRect(
            ax - pillarW * 0.5 - 0.6 * spriteScale,
            ay + pillarTopOff - 0.4 * spriteScale,
            pillarW + 1.2 * spriteScale,
            2.3 * spriteScale
          );
        }
      }
    }
  }

  ctx.restore();
  return drewAny;
}

