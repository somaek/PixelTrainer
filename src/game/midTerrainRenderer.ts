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
  /** Soft dark outline / underside drop-shadow backing along the barrier */
  outlinePolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Primary parapet wall / upper timber rail / galvanized steel W-beam polygon */
  railBeamPolygon: PrecomputedMidPolygon;
  /** Secondary structural rails (lower open-air timber rail, tapered end terminals/wings) */
  secondaryRailPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Top sunlit coping stones / upper rail edge / W-beam metallic top flange */
  topCopingPolygon: PrecomputedMidPolygon;
  /** Style-specific light detailing: alternating sunlit stone blocks, timber grain glints, or W-beam lower flange */
  detailLightPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Style-specific shadow detailing: shaded masonry blocks & mortar joints, rail undersides, or W-beam center channel */
  detailShadowPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Periodic stone piers/bollards, timber posts, or galvanized steel I-beam posts */
  postPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Sunlit top caps & upper-left bevel highlights on posts and stone piers */
  postHighlightPolygons: ReadonlyArray<PrecomputedMidPolygon>;
  /** Regional accents: weathered moss flecks (stone), verge grass tufts (timber), or amber delineator reflectors (steel) */
  accentPolygons: ReadonlyArray<PrecomputedMidPolygon>;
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
  /** Reusable horizontally mirrored offscreen canvas pre-rendered ONCE for `[bandIndex = 0, 1, 2]` */
  flippedCanvasesByBand: readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement];
  /** Pre-rendered 3 canopy/foliage tint variants (`[0 = -8% cool, 1 = 0% base, 2 = +8% warm]`) per band `[0, 1, 2]` */
  tintedCanvasesByBand?: readonly [
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement],
    readonly [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement]
  ];
  /** Horizontally mirrored 3 canopy/foliage tint variants (`[0 = -8% cool, 1 = 0% base, 2 = +8% warm]`) per band `[0, 1, 2]` */
  flippedTintedCanvasesByBand?: readonly [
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
  /** Precomputed bounded flat-topped lake polygons padded ~2 samples underneath tapering left/right grassy banks */
  lakeSpans: ReadonlyArray<PrecomputedMidLakeSpan>;
  /** World-locked horizontal gradient color stops spaced every ~88-108 logical pixels */
  colorStops: ReadonlyArray<PrecomputedMidColorStop>;
  /** Perspective-angled (25°-45°) curved contour agricultural field patches draped over 0.45km & 0.15km hills */
  fieldPatches: ReadonlyArray<PrecomputedMidFieldPatch>;
  /** Precomputed world-space 16-bit biome prop slots sorted monotonically by worldX */
  propSlots: ReadonlyArray<PrecomputedMidPropSlot>;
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
  const rawShoreBank = desaturateRgb(mixRgb(biomeRockRgb, biomeAridRgb, 0.30), 0.18);
  const litShoreBank = applySunlitWarmHueShift(rawShoreBank, 'rock', SUNLIT_FACET_WARM_SHIFT * 0.34);
  const shorelineEdgeRgb = mixRgb(litShoreBank, skyRgb, hazeRatio * 0.85);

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
  const lowerStrataRgb = mixRgb(lowerStrataRaw, skyRgb, Math.min(0.45, hazeRatio + 0.06));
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

interface ExtendedSampleArrays {
  distM: number[];
  elevationsM: number[];
  roadElevM: number[];
  tintColors: string[];
  cover: MidLandCover[];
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
  biome: SceneryBiomeId = 'french-countryside'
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
      roadElevM: [80, 80],
      tintColors: ['#688458', '#688458'],
      cover: ['meadow', 'meadow'],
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

  const cover = cleanContiguousCoverRuns(rawCover);

  // Add a seamless mirrored continuation up to +60 km so 2x connected trainer mode never hits the end
  const maxMirrorSamples = Math.min(baseLen - 1, Math.floor(60000 / Math.max(25, stepM)));
  let lastDist = distM[distM.length - 1];

  for (let k = 1; k <= maxMirrorSamples; k++) {
    const srcIdx = Math.max(0, baseLen - 1 - k);
    lastDist += stepM;
    distM.push(lastDist);
    elevationsM.push(elevationsM[srcIdx]);
    roadElevM.push(roadElevM[srcIdx]);
    tintColors.push(tintColors[srcIdx]);
    cover.push(cover[srcIdx]);
  }

  const cleanedCover = cleanContiguousCoverRuns(cover);

  // Lock each contiguous water run (>= 3 samples) to the median elevation of its samples
  // so elevated inland lakes (e.g. Lake Como or alpine valley lakes) form a flat water surface
  let wIdx = 0;
  while (wIdx < cleanedCover.length) {
    if (cleanedCover[wIdx] === 'water') {
      const s = wIdx;
      while (wIdx + 1 < cleanedCover.length && cleanedCover[wIdx + 1] === 'water') {
        wIdx++;
      }
      const e = wIdx;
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
    wIdx++;
  }

  const coastalBankTaper = computeCoastalBankTaperFactors(cleanedCover);
  const smoothedLandRgb = preSmoothMidLandColors(cleanedCover, tintColors, biome, 2);

  return {
    distM,
    elevationsM: preSmoothMidElevations(elevationsM, cleanedCover, 2),
    roadElevM: preSmoothMidElevations(roadElevM, undefined, 2),
    tintColors,
    cover: cleanedCover,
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
  const w1 = c1 === 'water';
  const w2 = c2 === 'water';
  const isShorelineSpan = w1 !== w2;

  // Across a land-water transition span, keep the land cover along the cosine bank slope
  // and switch to 'water' only right at the water sample endpoint so the bank reaches shoreline level smoothly
  let cover: MidLandCover;
  if (isShorelineSpan) {
    const atWaterEndpoint = (w1 && t <= 0.08) || (w2 && t >= 0.92);
    cover = atWaterEndpoint ? 'water' : w1 ? c2 : c1;
  } else {
    cover = t < 0.5 ? c1 : c2;
  }

  const nearestIdx = t < 0.5 ? i1 : i2;
  const taper1 = ext.coastalBankTaper[i1] ?? 1;
  const taper2 = ext.coastalBankTaper[i2] ?? taper1;
  const cosineT = 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, t)));
  const bankTaper =
    cover === 'water'
      ? 0
      : Math.max(0, Math.min(1, taper1 + (taper2 - taper1) * (isShorelineSpan ? cosineT : t)));

  const rgb1 = ext.smoothedLandRgb[i1] ?? { r: 96, g: 124, b: 84 };
  const rgb2 = ext.smoothedLandRgb[i2] ?? rgb1;
  const landRgb = mixRgb(rgb1, rgb2, t);

  if (cover === 'water') {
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

    const outlinePolygons: PrecomputedMidPolygon[] = [];
    const secondaryRailPolygons: PrecomputedMidPolygon[] = [];
    const detailLightPolygons: PrecomputedMidPolygon[] = [];
    const detailShadowPolygons: PrecomputedMidPolygon[] = [];
    const postPolygons: PrecomputedMidPolygon[] = [];
    const postHighlightPolygons: PrecomputedMidPolygon[] = [];
    const accentPolygons: PrecomputedMidPolygon[] = [];

    let railBeamPolygon: PrecomputedMidPolygon;
    let topCopingPolygon: PrecomputedMidPolygon;

    if (parapetStyle === 'stone-parapet') {
      // Weathered European dry-stone / mortared roadside parapet with tapered end wings,
      // staggered 2-course masonry blocks, segmented capstones, stout piers, and subtle moss
      const beamTopY = -12;
      const beamBottomY = 4;
      const endWing = Math.min(10, spanW * 0.16);

      outlinePolygons.push(
        buildPolygonFromPoints([
          { worldX: minWorldX - 1, relY: beamBottomY },
          { worldX: minWorldX + endWing - 1, relY: beamTopY - 2.6 },
          { worldX: maxWorldX - endWing + 1, relY: beamTopY - 2.6 },
          { worldX: maxWorldX + 1, relY: beamBottomY },
        ])
      );

      railBeamPolygon = buildPolygonFromPoints([
        { worldX: minWorldX, relY: beamBottomY },
        { worldX: minWorldX + endWing, relY: beamTopY },
        { worldX: maxWorldX - endWing, relY: beamTopY },
        { worldX: maxWorldX, relY: beamBottomY },
      ]);

      topCopingPolygon = buildPolygonFromPoints([
        { worldX: minWorldX + endWing - 1, relY: beamTopY - 2.2 },
        { worldX: maxWorldX - endWing + 1, relY: beamTopY - 2.2 },
        { worldX: maxWorldX - endWing + 2, relY: beamTopY + 1.2 },
        { worldX: minWorldX + endWing - 2, relY: beamTopY + 1.2 },
      ]);

      // Horizontal mortar course seam separating top and bottom stone courses
      const innerStartX = minWorldX + endWing;
      const innerEndX = maxWorldX - endWing;
      if (innerEndX - innerStartX > 8) {
        detailShadowPolygons.push(
          buildPolygonFromPoints([
            { worldX: innerStartX, relY: -4.8 },
            { worldX: innerEndX, relY: -4.8 },
            { worldX: innerEndX, relY: -3.9 },
            { worldX: innerStartX, relY: -3.9 },
          ])
        );
        // Underside shadow lip tucked beneath sunlit stone coping
        detailShadowPolygons.push(
          buildPolygonFromPoints([
            { worldX: innerStartX, relY: beamTopY + 1.2 },
            { worldX: innerEndX, relY: beamTopY + 1.2 },
            { worldX: innerEndX, relY: beamTopY + 2.3 },
            { worldX: innerStartX, relY: beamTopY + 2.3 },
          ])
        );

        // Staggered 2-course masonry blocks + segmented capstone mortar joints
        const courses = [
          { y0: -9.5, y1: -5.0, offset: 0, seed: 1217 },
          { y0: -3.8, y1: 1.8, offset: 7, seed: 1279 },
        ];
        for (const course of courses) {
          let bx = innerStartX + course.offset;
          let idx = 0;
          while (bx < innerEndX - 4) {
            const rW = deterministicHash01(Math.round(bx), course.seed + idx);
            const rTone = deterministicHash01(Math.round(bx), course.seed + 53 + idx);
            const bw = Math.min(innerEndX - bx, 10 + Math.floor(rW * 8));
            if (bw >= 5) {
              // Crisp vertical mortar joint between stones
              detailShadowPolygons.push(
                buildPolygonFromPoints([
                  { worldX: bx, relY: course.y0 },
                  { worldX: bx + 1.1, relY: course.y0 },
                  { worldX: bx + 1.1, relY: course.y1 },
                  { worldX: bx, relY: course.y1 },
                ])
              );
              if (rTone > 0.56) {
                detailLightPolygons.push(
                  buildPolygonFromPoints([
                    { worldX: bx + 1.4, relY: course.y0 + 0.5 },
                    { worldX: bx + bw - 0.8, relY: course.y0 + 0.5 },
                    { worldX: bx + bw - 0.8, relY: course.y1 - 0.5 },
                    { worldX: bx + 1.4, relY: course.y1 - 0.5 },
                  ])
                );
              } else if (rTone < 0.24) {
                detailShadowPolygons.push(
                  buildPolygonFromPoints([
                    { worldX: bx + 1.4, relY: course.y0 + 0.6 },
                    { worldX: bx + bw - 0.8, relY: course.y0 + 0.6 },
                    { worldX: bx + bw - 0.8, relY: course.y1 - 0.5 },
                    { worldX: bx + 1.4, relY: course.y1 - 0.5 },
                  ])
                );
              }
            }
            bx += bw;
            idx++;
          }
        }

        // Coping slab joints + occasional weathered olive-moss flecks tucked under capstones
        for (let cx = innerStartX + 14; cx < innerEndX - 6; cx += 15) {
          detailShadowPolygons.push(
            buildPolygonFromPoints([
              { worldX: cx, relY: beamTopY - 2.2 },
              { worldX: cx + 1.1, relY: beamTopY - 2.2 },
              { worldX: cx + 1.1, relY: beamTopY + 1.2 },
              { worldX: cx, relY: beamTopY + 1.2 },
            ])
          );
          if (deterministicHash01(Math.round(cx), 1307) > 0.64) {
            accentPolygons.push(
              buildPolygonFromPoints([
                { worldX: cx - 3.5, relY: beamTopY + 0.8 },
                { worldX: cx + 2.5, relY: beamTopY + 0.8 },
                { worldX: cx + 1.5, relY: beamTopY + 3.0 },
                { worldX: cx - 2.5, relY: beamTopY + 2.6 },
              ])
            );
          }
        }
      }

      // Stout stone piers / bollards spaced every 36px with sunlit left-top capstones
      const pierStride = 36;
      const pierW = 7;
      const pierTopY = beamTopY - 3.6;
      for (let wx = innerStartX; wx <= innerEndX - pierW; wx += pierStride) {
        outlinePolygons.push(
          buildPolygonFromPoints([
            { worldX: wx - 1, relY: pierTopY - 0.8 },
            { worldX: wx + pierW + 1, relY: pierTopY - 0.8 },
            { worldX: wx + pierW + 1, relY: beamBottomY },
            { worldX: wx - 1, relY: beamBottomY },
          ])
        );
        postPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx, relY: pierTopY },
            { worldX: wx + pierW, relY: pierTopY },
            { worldX: wx + pierW, relY: beamBottomY },
            { worldX: wx, relY: beamBottomY },
          ])
        );
        // Sunlit top cap + left bevel face on each stone pier
        postHighlightPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx - 0.6, relY: pierTopY - 0.6 },
            { worldX: wx + pierW + 0.6, relY: pierTopY - 0.6 },
            { worldX: wx + pierW + 0.6, relY: pierTopY + 1.6 },
            { worldX: wx + 2.2, relY: pierTopY + 1.6 },
            { worldX: wx + 2.2, relY: beamBottomY - 1 },
            { worldX: wx, relY: beamBottomY - 1 },
          ])
        );
      }
    } else if (parapetStyle === 'timber-rail') {
      // Open-air rustic dual-rail timber fence letting the valley drop-off peek between rails
      const upperTopY = -13.2;
      const upperBotY = -9.8;
      const lowerTopY = -6.2;
      const lowerBotY = -3.2;
      const endWing = Math.min(10, spanW * 0.16);
      const innerStartX = minWorldX + endWing;
      const innerEndX = maxWorldX - endWing;

      // Upper & lower rail soft dark outlines
      outlinePolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX - 1, relY: upperTopY - 0.8 },
          { worldX: innerEndX + 1, relY: upperTopY - 0.8 },
          { worldX: innerEndX + 1, relY: upperBotY + 0.8 },
          { worldX: innerStartX - 1, relY: upperBotY + 0.8 },
        ])
      );
      outlinePolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX - 1, relY: lowerTopY - 0.8 },
          { worldX: innerEndX + 1, relY: lowerTopY - 0.8 },
          { worldX: innerEndX + 1, relY: lowerBotY + 0.8 },
          { worldX: innerStartX - 1, relY: lowerBotY + 0.8 },
        ])
      );

      // Upper horizontal timber rail
      railBeamPolygon = buildPolygonFromPoints([
        { worldX: innerStartX, relY: upperTopY },
        { worldX: innerEndX, relY: upperTopY },
        { worldX: innerEndX, relY: upperBotY },
        { worldX: innerStartX, relY: upperBotY },
      ]);

      // Lower horizontal timber rail + angled downturned end rails anchoring into the verge
      secondaryRailPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: lowerTopY },
          { worldX: innerEndX, relY: lowerTopY },
          { worldX: innerEndX, relY: lowerBotY },
          { worldX: innerStartX, relY: lowerBotY },
        ])
      );
      if (endWing >= 4) {
        secondaryRailPolygons.push(
          buildPolygonFromPoints([
            { worldX: minWorldX, relY: 2.5 },
            { worldX: innerStartX + 1, relY: upperTopY },
            { worldX: innerStartX + 1, relY: upperBotY },
            { worldX: minWorldX + 2.5, relY: 4 },
          ])
        );
        secondaryRailPolygons.push(
          buildPolygonFromPoints([
            { worldX: innerEndX - 1, relY: upperTopY },
            { worldX: maxWorldX, relY: 2.5 },
            { worldX: maxWorldX - 2.5, relY: 4 },
            { worldX: innerEndX - 1, relY: upperBotY },
          ])
        );
      }

      // Sunlit upper rail top edge
      topCopingPolygon = buildPolygonFromPoints([
        { worldX: innerStartX, relY: upperTopY - 0.5 },
        { worldX: innerEndX, relY: upperTopY - 0.5 },
        { worldX: innerEndX, relY: upperTopY + 1.3 },
        { worldX: innerStartX, relY: upperTopY + 1.3 },
      ]);

      // Lower rail sunlit edge & undersides shadows for both rails
      detailLightPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: lowerTopY },
          { worldX: innerEndX, relY: lowerTopY },
          { worldX: innerEndX, relY: lowerTopY + 1.1 },
          { worldX: innerStartX, relY: lowerTopY + 1.1 },
        ])
      );
      detailShadowPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: upperBotY - 1.1 },
          { worldX: innerEndX, relY: upperBotY - 1.1 },
          { worldX: innerEndX, relY: upperBotY },
          { worldX: innerStartX, relY: upperBotY },
        ])
      );
      detailShadowPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: lowerBotY - 1.0 },
          { worldX: innerEndX, relY: lowerBotY - 1.0 },
          { worldX: innerEndX, relY: lowerBotY },
          { worldX: innerStartX, relY: lowerBotY },
        ])
      );

      // Sturdy square timber posts spaced every 24px with sunlit bevel caps & base grass tufts
      const postStride = 24;
      const postW = 4.6;
      const postTopY = upperTopY - 2.0;
      const postBotY = 4;
      for (let wx = innerStartX; wx <= innerEndX - postW; wx += postStride) {
        outlinePolygons.push(
          buildPolygonFromPoints([
            { worldX: wx - 0.8, relY: postTopY - 0.8 },
            { worldX: wx + postW + 0.8, relY: postTopY - 0.8 },
            { worldX: wx + postW + 0.8, relY: postBotY },
            { worldX: wx - 0.8, relY: postBotY },
          ])
        );
        postPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx, relY: postTopY },
            { worldX: wx + postW, relY: postTopY },
            { worldX: wx + postW, relY: postBotY },
            { worldX: wx, relY: postBotY },
          ])
        );
        postHighlightPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx, relY: postTopY },
            { worldX: wx + postW, relY: postTopY },
            { worldX: wx + postW, relY: postTopY + 1.4 },
            { worldX: wx + 1.6, relY: postTopY + 1.4 },
            { worldX: wx + 1.6, relY: postBotY - 1 },
            { worldX: wx, relY: postBotY - 1 },
          ])
        );
        if (deterministicHash01(Math.round(wx), 1409) > 0.45) {
          accentPolygons.push(
            buildPolygonFromPoints([
              { worldX: wx - 2.5, relY: postBotY },
              { worldX: wx + 0.5, relY: postBotY - 3.0 },
              { worldX: wx + postW + 2.5, relY: postBotY },
            ])
          );
        }
      }
    } else {
      // European galvanized steel corrugated W-beam highway guardrail on open I-beam posts
      // with downturned end terminals and crisp amber highway delineator reflectors
      const beamTopY = -11.4;
      const beamBotY = -4.6;
      const endWing = Math.min(12, spanW * 0.18);
      const innerStartX = minWorldX + endWing;
      const innerEndX = maxWorldX - endWing;

      outlinePolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX - 1, relY: beamTopY - 0.9 },
          { worldX: innerEndX + 1, relY: beamTopY - 0.9 },
          { worldX: innerEndX + 1, relY: beamBotY + 0.9 },
          { worldX: innerStartX - 1, relY: beamBotY + 0.9 },
        ])
      );

      // Galvanized W-beam body
      railBeamPolygon = buildPolygonFromPoints([
        { worldX: innerStartX, relY: beamTopY },
        { worldX: innerEndX, relY: beamTopY },
        { worldX: innerEndX, relY: beamBotY },
        { worldX: innerStartX, relY: beamBotY },
      ]);

      // Downturned angled steel end-terminals sloping cleanly into the roadside verge
      if (endWing >= 4) {
        secondaryRailPolygons.push(
          buildPolygonFromPoints([
            { worldX: minWorldX, relY: 1.5 },
            { worldX: innerStartX + 1, relY: beamTopY },
            { worldX: innerStartX + 1, relY: beamBotY },
            { worldX: minWorldX + 2.5, relY: 4 },
          ])
        );
        secondaryRailPolygons.push(
          buildPolygonFromPoints([
            { worldX: innerEndX - 1, relY: beamTopY },
            { worldX: maxWorldX, relY: 1.5 },
            { worldX: maxWorldX - 2.5, relY: 4 },
            { worldX: innerEndX - 1, relY: beamBotY },
          ])
        );
      }

      // Bright sunlit metallic top flange of the W-beam
      topCopingPolygon = buildPolygonFromPoints([
        { worldX: innerStartX, relY: beamTopY - 0.4 },
        { worldX: innerEndX, relY: beamTopY - 0.4 },
        { worldX: innerEndX, relY: beamTopY + 1.8 },
        { worldX: innerStartX, relY: beamTopY + 1.8 },
      ]);

      // Deep shaded concave center channel of the W-beam corrugation
      detailShadowPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: -9.0 },
          { worldX: innerEndX, relY: -9.0 },
          { worldX: innerEndX, relY: -6.8 },
          { worldX: innerStartX, relY: -6.8 },
        ])
      );

      // Bright lower flange metallic glint
      detailLightPolygons.push(
        buildPolygonFromPoints([
          { worldX: innerStartX, relY: -6.4 },
          { worldX: innerEndX, relY: -6.4 },
          { worldX: innerEndX, relY: -5.1 },
          { worldX: innerStartX, relY: -5.1 },
        ])
      );

      // Galvanized steel I-beam posts every 22px + amber highway delineator reflectors on every 2nd post
      const postStride = 22;
      const postW = 3.6;
      const postTopY = beamTopY - 0.8;
      const postBotY = 4;
      let pIdx = 0;
      for (let wx = innerStartX; wx <= innerEndX - postW; wx += postStride) {
        outlinePolygons.push(
          buildPolygonFromPoints([
            { worldX: wx - 0.7, relY: postTopY - 0.5 },
            { worldX: wx + postW + 0.7, relY: postTopY - 0.5 },
            { worldX: wx + postW + 0.7, relY: postBotY },
            { worldX: wx - 0.7, relY: postBotY },
          ])
        );
        postPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx, relY: postTopY },
            { worldX: wx + postW, relY: postTopY },
            { worldX: wx + postW, relY: postBotY },
            { worldX: wx, relY: postBotY },
          ])
        );
        postHighlightPolygons.push(
          buildPolygonFromPoints([
            { worldX: wx, relY: postTopY },
            { worldX: wx + 1.3, relY: postTopY },
            { worldX: wx + 1.3, relY: postBotY - 1 },
            { worldX: wx, relY: postBotY - 1 },
          ])
        );
        // Subtle vertical splice seam on rail every 2nd post + crisp amber delineator reflector tab
        if (pIdx % 2 === 1) {
          detailShadowPolygons.push(
            buildPolygonFromPoints([
              { worldX: wx + 1.2, relY: beamTopY },
              { worldX: wx + 2.2, relY: beamTopY },
              { worldX: wx + 2.2, relY: beamBotY },
              { worldX: wx + 1.2, relY: beamBotY },
            ])
          );
          accentPolygons.push(
            buildPolygonFromPoints([
              { worldX: wx + 0.4, relY: -8.9 },
              { worldX: wx + 3.2, relY: -8.9 },
              { worldX: wx + 3.2, relY: -6.9 },
              { worldX: wx + 0.4, relY: -6.9 },
            ])
          );
        }
        pIdx++;
      }
    }

    outlinePolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    secondaryRailPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    detailLightPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    detailShadowPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    postPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    postHighlightPolygons.sort((a, b) => a.minWorldX - b.minWorldX);
    accentPolygons.sort((a, b) => a.minWorldX - b.minWorldX);

    dropOffSpans.push({
      minWorldX,
      maxWorldX,
      startDistM: vertices[sIdx].distM,
      endDistM: vertices[eIdx].distM,
      parapetStyle,
      outlinePolygons,
      railBeamPolygon,
      secondaryRailPolygons,
      topCopingPolygon,
      detailLightPolygons,
      detailShadowPolygons,
      postPolygons,
      postHighlightPolygons,
      accentPolygons,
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

  const ext = buildExtendedBandSamples(band, fallbackStepM, biome);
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

  for (let k = 0; k < numVertices; k++) {
    const worldX = k * PRECOMPUTED_MID_VERTEX_STEP_PX;
    const distM = worldOriginDistM + worldX * metersPerLogicalPx;
    const sampled = sampleExtendedBandAtDistM(ext, distM);
    const relElevM = sampled.elevM - sampled.roadElevM;
    const bankTaper = sampled.bankTaper;

    let relY: number;
    if (sampled.cover === 'water') {
      // Flat shoreline plane for coastal water or elevated inland lakes
      relY = shorelineRelY;
    } else if (bandIndex === 2 && relElevM < DROP_OFF_REL_ELEV_THRESHOLD_M && bankTaper >= 1) {
      // Balcony Drop-Off on 0.15 km band (away from lake shorelines): allow hillside crest to dip
      // below the road verge edge (relY > 0) so the valley and far ridges open up beneath the road!
      const dropDepthM = Math.min(75, Math.abs(relElevM - DROP_OFF_REL_ELEV_THRESHOLD_M));
      relY = 6 + dropDepthM * MID_VERTICAL_SCALE * 0.55;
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

  // Group contiguous vertices by `cover` into PrecomputedMidSegment objects and PrecomputedMidLakeSpan objects
  const segments: PrecomputedMidSegment[] = [];
  const lakeSpans: PrecomputedMidLakeSpan[] = [];
  let segStart = 0;

  const flushSegment = (sIdx: number, eIdx: number) => {
    if (eIdx < sIdx) return;
    const cover = vertices[sIdx].cover;

    // For land segments adjacent to water, include the shared boundary water vertex on the left/right
    // so the tapered grassy bank reaches all the way down to shorelineRelY with zero vertical drop.
    // For water segments, pad ~2 samples (`twoSamplePadVertices`) underneath adjacent tapering grassy banks
    // at constant shorelineRelY so land banks overlap cleanly on top of the flat-topped lake polygon.
    const polyStartIdx =
      cover === 'water'
        ? Math.max(0, sIdx - twoSamplePadVertices)
        : sIdx > 0 && vertices[sIdx - 1].cover === 'water'
          ? sIdx - 1
          : sIdx;
    const drawEndIdx =
      cover === 'water'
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
    let minRelY = cover === 'water' ? shorelineRelY : vertices[polyStartIdx].relY;
    if (cover === 'water') {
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

    if (cover === 'water') {
      const waterY = shorelineRelY;
      const waterInnerMinWX = vertices[sIdx].worldX;
      const waterInnerMaxWX = vertices[Math.min(numVertices - 1, eIdx + 1)].worldX;
      const spanW = waterInnerMaxWX - waterInnerMinWX;

      // 1a. Subtle 1px pale top water edge spanning the flat top of the lake polygon
      const topEdgeLine: PrecomputedWaterHighlightLine = {
        minWorldX,
        maxWorldX,
        relY: waterY,
        isTopEdge: true,
      };
      waterHighlights.push(topEdgeLine);

      // 1b. Sparse horizontal 1px world-locked shimmer dashes across the open water span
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

      // 1c. Thin 2-3px muted rocky/pebble shoreline trim tucked right along the water's edge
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

      lakeSpans.push({
        minWorldX,
        maxWorldX,
        innerMinWorldX: waterInnerMinWX,
        innerMaxWorldX: waterInnerMaxWX,
        startDistM: vertices[polyStartIdx].distM,
        endDistM: vertices[drawEndIdx].distM,
        elevM: vertices[sIdx].elevM,
        shorelineRelY: waterY,
        lakePolygon: basePolygon,
        topEdgeLine,
        shimmerDashes,
        shorelineTrimPolygons: shorelineEdgePolygons,
      });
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
    });
  };

  for (let k = 1; k < numVertices; k++) {
    if (vertices[k].cover !== vertices[segStart].cover) {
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
    lakeSpans,
    colorStops,
    fieldPatches,
    propSlots,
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
 * Draws a high-resolution multi-lobed deciduous canopy crown with soft `#1a1826` outline,
 * brighter warm top-left sunlit leaf clusters, mid-tone foliage volume, and deeper cool-shaded
 * bottom-right under-canopy crescent harmonized with the 3-tone hillside lighting.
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

  // Build an organic 12-vertex multi-lobed crown silhouette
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

  // 1. Soft charcoal-navy outer outline
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  fillCoordPolygon(ctx, buildLobePoints(0.55));

  // 2. Deep cool-shaded bottom-right under-canopy foliage mass (-21% cool pine-teal shift)
  ctx.fillStyle = tone(foliageHex, -0.21);
  fillCoordPolygon(ctx, buildLobePoints(0));

  // 3. Main mid-tone foliage cluster shifted toward upper-left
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

  // 4. Secondary overlapping mid-bright leaf cluster (+9% warm shift)
  ctx.fillStyle = tone(foliageHex, 0.09);
  fillOvalPolygon(ctx, cx - rX * 0.18, cy - rY * 0.16, rX * 0.68, rY * 0.64);
  fillOvalPolygon(ctx, cx + rX * 0.22, cy - rY * 0.24, rX * 0.46, rY * 0.45);

  // 5. Top-left sunlit leaf puffs (+18% warm golden-olive shift)
  ctx.fillStyle = tone(foliageHex, 0.18);
  fillOvalPolygon(ctx, cx - rX * 0.32, cy - rY * 0.34, rX * 0.48, rY * 0.44);
  fillOvalPolygon(ctx, cx + rX * 0.06, cy - rY * 0.48, rX * 0.36, rY * 0.32);

  // 6. Crisp upper-left sunlit crown rim accent (+25% warm shift) and deep cool shadow pocket (-26%)
  ctx.fillStyle = tone(foliageHex, 0.25);
  fillOvalPolygon(ctx, cx - rX * 0.40, cy - rY * 0.48, rX * 0.28, rY * 0.22);

  ctx.fillStyle = tone(foliageHex, -0.26);
  fillOvalPolygon(ctx, cx + rX * 0.18, cy + rY * 0.26, rX * 0.24, rY * 0.18);
}

/**
 * Draws a strictly 0° vertical conifer / spruce / pine tree with a soft oval ground shadow,
 * tapered trunk, and layered conical bough polygons with scalloped branch tips and top-left sunlight.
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
    const midY = tierTopY + tierH * 0.58;

    // 1. Soft outline around conical scalloped bough
    ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
    fillCoordPolygon(ctx, [
      [cx, tierTopY - 0.6],
      [cx + halfW * 0.58 + 0.45, midY],
      [cx + halfW + 0.5, tierBottomY + 0.2],
      [cx + halfW * 0.35, tierBottomY + 0.7],
      [cx, tierBottomY + 0.35],
      [cx - halfW * 0.35, tierBottomY + 0.7],
      [cx - halfW - 0.5, tierBottomY + 0.2],
      [cx - halfW * 0.58 - 0.45, midY],
    ]);

    // 2. Deep cool-shaded leeward right bough (-21% cool pine-teal shift)
    ctx.fillStyle = tone(needleHex, -0.21);
    fillCoordPolygon(ctx, [
      [cx, tierTopY],
      [cx + halfW * 0.56, midY],
      [cx + halfW, tierBottomY],
      [cx + halfW * 0.34, tierBottomY + 0.4],
      [cx, tierBottomY + 0.1],
      [cx - halfW * 0.34, tierBottomY + 0.4],
      [cx - halfW, tierBottomY],
      [cx - halfW * 0.56, midY],
    ]);

    // 3. Mid-tone central bough fan
    ctx.fillStyle = tone(needleHex, 0.02);
    fillCoordPolygon(ctx, [
      [cx, tierTopY],
      [cx + halfW * 0.32, midY + 0.3],
      [cx + halfW * 0.22, tierBottomY + 0.2],
      [cx - halfW * 0.36, tierBottomY + 0.35],
      [cx - halfW, tierBottomY],
      [cx - halfW * 0.56, midY],
    ]);

    // 4. Top-left sunlit needle facet (+18% warm shift, or alpine snow-dusted bough cap)
    ctx.fillStyle = snowHex ? tone(snowHex, 0.12) : tone(needleHex, 0.18);
    fillCoordPolygon(ctx, [
      [cx, tierTopY],
      [cx + halfW * 0.12, tierTopY + tierH * 0.42],
      [cx - halfW * 0.18, tierBottomY - tierH * 0.12],
      [cx - halfW * 0.88, tierBottomY - 0.15],
      [cx - halfW * 0.56, midY],
    ]);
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
 * Draws a strictly 0° vertical rural structure (barn, farmhouse, cabin, hill shed, shrine, or low city rooftop)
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
 * Draws a strictly 0° vertical dry-stone wall, hedgerow, timber fence, or vineyard trellis strip.
 * - Hedgerows (`foundationKind === 'roots'`) sit on a soft translucent oval shadow with organic multi-lobed foliage.
 * - Stone walls and terraces keep their extended lower masonry foundation skirt (`fd`) with refined stone courses.
 */
function drawPixelWallOrHedgeRun(
  ctx: CanvasRenderingContext2D,
  cx: number,
  ay: number,
  w: number,
  h: number,
  fd: number,
  bodyHex: string,
  capHex: string,
  foundationKind: 'stone' | 'roots' | 'earth',
  tone: (hex: string, shift?: number) => string,
  postStridePx: number = 0
): void {
  const x0 = cx - w * 0.5;
  const topY = ay - h;

  if (foundationKind === 'roots') {
    // Organic multi-lobed hedgerow sitting on a soft translucent ground shadow (no blocky rectangle)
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
    }
    return;
  }

  drawExtendedFoundationBase(ctx, cx, ay, w, fd, bodyHex, foundationKind, tone);

  // Soft 16-bit outline around wall/fence body
  ctx.fillStyle = MID_PROP_OUTLINE_RGBA;
  ctx.fillRect(x0 - 0.6, topY - 0.6, w + 1.2, h + 1.2);

  // Shaded lower/right wall face
  ctx.fillStyle = tone(bodyHex, -0.14);
  ctx.fillRect(x0, topY, w, h);

  // Mid-tone main masonry/timber face
  ctx.fillStyle = tone(bodyHex, 0.03);
  ctx.fillRect(x0, topY, Math.max(2, w - 1.4), Math.max(1.5, h - 0.6));

  // Fine horizontal dry-stone courses & staggered vertical joints
  ctx.fillStyle = tone(bodyHex, -0.24);
  for (let cy = topY + 1.8; cy < ay - 0.4; cy += 1.8) {
    ctx.fillRect(x0 + 0.4, cy, w - 0.8, 0.36);
    const offset = Math.round(cy) % 2 === 0 ? 1.6 : 0;
    for (let sx = x0 + 2.2 + offset; sx < x0 + w - 1.5; sx += 3.8) {
      ctx.fillRect(sx, cy - 1.7, 0.36, 1.7);
    }
  }

  // Overhanging sunlit top coping slab / foliage crest
  const copingH = Math.max(1.1, Math.min(2.4, h * 0.34));
  ctx.fillStyle = tone(capHex, 0.15);
  ctx.fillRect(x0 - 0.3, topY - 0.2, w + 0.6, copingH);
  ctx.fillStyle = tone(capHex, 0.22);
  ctx.fillRect(x0 - 0.3, topY - 0.2, w * 0.75, 0.55);

  if (postStridePx > 0) {
    for (let px = x0 + 2; px <= x0 + w - 2.5; px += postStridePx) {
      ctx.fillStyle = tone(bodyHex, -0.24);
      ctx.fillRect(px, topY - 0.8, 1.6, h + Math.min(3.5, fd * 0.6));
      ctx.fillStyle = tone(capHex, 0.18);
      ctx.fillRect(px, topY - 0.8, 0.85, 1.8);
    }
  }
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
 * - Houses, barns, ruins & walls retain strict 0° vertical walls and an extended lower foundation skirt
 *   with refined roof tiles, windows, and muted stone courses at native DPR sharpness.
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
        drawPixelRuralStructure(ctx, cx, ay, 20, 9, 6, fd, '#785a42', '#58606a', '#6e747c', tone);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 6, fd, '#727a82', '#949ea6', 'stone', tone, 7);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 6, fd, '#846c52', '#a2886a', 'earth', tone, 6);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 7, fd, '#78524a', '#9ea4ac', 'stone', tone, 8);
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
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 7, fd, '#3e5c46', '#56785e', 'stone', tone, 0);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 7, fd, '#b08462', '#caa07c', 'stone', tone, 7);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 8, fd, '#6e767c', '#548050', 'stone', tone, 6);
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
        drawPixelRuralStructure(ctx, cx, ay, 20, 8, 7, fd, '#c8c0b0', '#3e4652', '#6c7278', tone);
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
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 7, fd, '#3e6242', '#527a54', 'roots', tone, 0);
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
        drawTreeGroundShadow(ctx, cx, ay + 0.5, 20, 2.8);
        drawPixelCanopyCrown(ctx, cx - 5, ay - 3.6, 4.2, 3.2, '#b89e56', tone);
        drawPixelCanopyCrown(ctx, cx + 4, ay - 3.6, 4.2, 3.2, '#ae9450', tone);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 6, fd, '#bab4a6', '#d6d0c2', 'stone', tone, 7);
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
        drawPixelRuralStructure(ctx, cx, ay, 20, 8, 5, fd, '#d0c6b4', '#a85e46', '#8a8478', tone);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 6, fd, '#6e6254', '#8a7c6c', 'earth', tone, 5);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 28, 6, fd, '#685644', '#826e58', 'earth', tone, 6);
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
        drawPixelRuralStructure(ctx, cx, ay, 22, 9, 6, fd, '#8c4e44', '#464e58', '#686e74', tone);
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
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 7, fd, '#3a5840', '#4e7050', 'roots', tone, 0);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 30, 8, fd, '#587844', '#749454', 'earth', tone, 6);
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
      draw(ctx, cx, ay, fd, tone) {
        drawPixelWallOrHedgeRun(ctx, cx, ay, 26, 6, fd, '#a2947c', '#beb096', 'stone', tone, 7);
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
  const flippedCanvases: [HTMLCanvasElement, HTMLCanvasElement, HTMLCanvasElement] = [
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
  const flippedTintedCanvases: [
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
        flippedTintedCanvases[bIdx][tIdx] = flippedTintedCanvases[bIdx][1];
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

      if (template.allowFlip) {
        const { canvas: fCanvas, ctx: fCtx } = createOffscreenSpriteCanvas(physW, physH);
        fCtx.save();
        fCtx.translate(physW, 0);
        fCtx.scale(-1, 1);
        fCtx.drawImage(canvas, 0, 0);
        fCtx.restore();
        flippedTintedCanvases[bIdx][tIdx] = fCanvas;
      } else {
        flippedTintedCanvases[bIdx][tIdx] = canvas;
      }
    }

    // Fill any skipped tIdx=0 slot when !isTreeLike
    if (!tintedCanvases[bIdx][0]) {
      tintedCanvases[bIdx][0] = tintedCanvases[bIdx][1];
      flippedTintedCanvases[bIdx][0] = flippedTintedCanvases[bIdx][1];
    }
    if (!tintedCanvases[bIdx][2]) {
      tintedCanvases[bIdx][2] = tintedCanvases[bIdx][1];
      flippedTintedCanvases[bIdx][2] = flippedTintedCanvases[bIdx][1];
    }

    canvases[bIdx] = tintedCanvases[bIdx][1];
    flippedCanvases[bIdx] = flippedTintedCanvases[bIdx][1];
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
    flippedCanvasesByBand: flippedCanvases,
    tintedCanvasesByBand: tintedCanvases,
    flippedTintedCanvasesByBand: flippedTintedCanvases,
  };
}

/**
 * Returns (or builds ONCE per biome + skyHorizonColorHex + DPR) the pre-rendered native-DPR prop sprite atlas
 * containing all 6 regional biome sprite variants + 3 universal rocky cliff-outcrop / scree-boulder sprites.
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

  const atlas: PreRenderedBiomePropAtlas = {
    biome,
    skyHorizonColorHex: cleanSky,
    spritesByKey,
    biomeSprites,
    universalRockSprites,
  };

  if (preRenderedBiomePropAtlasCache.size > 64) {
    preRenderedBiomePropAtlasCache.clear();
  }
  preRenderedBiomePropAtlasCache.set(cacheKey, atlas);
  return atlas;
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
  const byCategory = (cat: MidPropCategory): MidPropSpriteTemplate[] =>
    allTemplates.filter((t) => t.category === cat);

  const treeClusters = byCategory('tree-cluster');
  const treelineConifers = byCategory('treeline-conifer');
  const loneTrees = byCategory('lone-tree');
  const wallTerraces = byCategory('wall-terrace');
  const rockOutcrops = byCategory('rock-outcrop');
  const alpineScrubs = byCategory('alpine-scrub');
  const structures = byCategory('structure');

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
  //         (slopeDepth ~0.45..0.85, 1-2 structures + nearby tree / short wall)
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

        // 3. Optional short stone wall / hedgerow bordering the lower edge of the hamlet
        if (wallPool.length > 0 && prng() < 0.72) {
          emitPropSlot({
            template: pickRandom(wallPool),
            queryDistM: centerDistM + flipDir * ((6 + prng() * 8) * s * mPerPx),
            slopeDepth: Math.min(0.95, centerDepth + 0.03),
            explicitRelY: buildingY + Math.max(2, Math.round(2.5 * s)),
            variationMult: randSizeVar(),
            flipX: prng() < 0.5,
            ignoreExclusions: true,
          });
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

    // Optional short hedgerow / stone terrace wall along the lower contour edge of mid/low meadow groves
    if (bandIndex >= 1 && wallTerraces.length > 0 && centerDepth >= 0.42 && prng() < 0.42) {
      emitPropSlot({
        template: pickRandom(wallTerraces),
        queryDistM: centerDistM + (prng() * 2 - 1) * 24,
        slopeDepth: Math.min(maxSlopeDepthForSpan, centerDepth + 0.035),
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
export function drawMidTerrain(params: DrawMidTerrainParams): boolean {
  const {
    ctx,
    width,
    height,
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
    //               + subtle 1px pale top water edge + sparse horizontal world-locked shimmer dashes,
    //               drawn strictly BEFORE that band's land polygons and props.
    const waterScanStartIdx = Math.max(0, firstSegIdx - 2);
    for (let sIdx = waterScanStartIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.maxWorldX < minVisibleWorldX) continue;
      if (seg.cover !== 'water') continue;
      const pal = segPalettes[sIdx];

      ctx.fillStyle = getOrBuildSegmentBaseFillStyle(
        ctx,
        pal,
        seg.minRelY,
        band.skirtBottomRelY
      );
      fillPolygon(ctx, seg.basePolygon);

      if (seg.waterHighlights.length > 0) {
        for (let wi = 0; wi < seg.waterHighlights.length; wi++) {
          const hl = seg.waterHighlights[wi];
          if (hl.maxWorldX < minVisibleWorldX || hl.minWorldX > maxVisibleWorldX) continue;
          ctx.fillStyle = hl.isTopEdge ? pal.waterTopEdgeHex : pal.waterHighlightHex;
          ctx.beginPath();
          ctx.moveTo(hl.minWorldX, hl.relY);
          ctx.lineTo(hl.maxWorldX, hl.relY);
          ctx.lineTo(hl.maxWorldX, hl.relY + 1);
          ctx.lineTo(hl.minWorldX, hl.relY + 1);
          ctx.closePath();
          ctx.fill();
        }
      }
    }

    //    Stage 3.2: Trace the entire visible non-water land stretch of the band as ONE single continuous polygon path,
    //    fill it with a world-locked horizontal gradient (anchored to integer-snapped projected world/screen X coordinates),
    //    clip all strata ribbons, perspective-angled curved agricultural field patches, slope facets, and the vertical
    //    valley-haze / slope-shading overlay strictly inside the continuous land silhouette!
    const visibleLandSegments: Array<{ seg: PrecomputedMidSegment; pal: ResolvedSegmentPalette }> = [];
    let bandMinLandRelY = Infinity;
    let minLandWX = Infinity;
    let maxLandWX = -Infinity;

    for (let sIdx = firstSegIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.cover === 'water') continue;
      visibleLandSegments.push({ seg, pal: segPalettes[sIdx] });
      if (seg.minRelY < bandMinLandRelY) bandMinLandRelY = seg.minRelY;
      if (seg.minWorldX < minLandWX) minLandWX = seg.minWorldX;
      if (seg.maxWorldX > maxLandWX) maxLandWX = seg.maxWorldX;
    }

    if (visibleLandSegments.length > 0) {
      // Group abutting non-water land segments into single continuous land spans (split only where water intervenes)
      const contiguousLandSpans: Array<{ startVertexIdx: number; endVertexIdx: number }> = [];
      let curStartV = visibleLandSegments[0].seg.startVertexIdx;
      let curEndV = visibleLandSegments[0].seg.endVertexIdx;

      for (let i = 1; i < visibleLandSegments.length; i++) {
        const nextSeg = visibleLandSegments[i].seg;
        if (nextSeg.startVertexIdx <= curEndV + 1) {
          curEndV = Math.max(curEndV, nextSeg.endVertexIdx);
        } else {
          contiguousLandSpans.push({ startVertexIdx: curStartV, endVertexIdx: curEndV });
          curStartV = nextSeg.startVertexIdx;
          curEndV = nextSeg.endVertexIdx;
        }
      }
      contiguousLandSpans.push({ startVertexIdx: curStartV, endVertexIdx: curEndV });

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

      const buildWorldLockedHorizontalGradient = (
        pickHex: (sp: ResolvedMidBandStopPalette) => string,
        fallbackHex: string
      ): string | CanvasGradient => {
        if (
          stops.length < 2 ||
          !stopPalettes ||
          stopPalettes.length !== stops.length ||
          lastStopIdx <= firstStopIdx ||
          typeof ctx.createLinearGradient !== 'function'
        ) {
          return fallbackHex;
        }
        const startStop = stops[firstStopIdx];
        const endStop = stops[lastStopIdx];
        const spanDistM = Math.max(1, endStop.distM - startStop.distM);
        // Anchor gradient endpoints to integer-snapped projected screen X mapped back into translated world space
        const intScrollPx = Math.round(scrollOffsetPx);
        const startScreenX = Math.round(startStop.worldX + intScrollPx);
        const endScreenX = Math.round(endStop.worldX + intScrollPx);
        const gradStartWX = startScreenX - scrollOffsetPx;
        const gradEndWX = endScreenX - scrollOffsetPx;
        const grad = ctx.createLinearGradient(gradStartWX, 0, gradEndWX, 0);
        if (!grad || typeof grad.addColorStop !== 'function') {
          return fallbackHex;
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

      const fallbackPal = visibleLandSegments[0].pal;

      ctx.save();

      // 3A. Trace ONE single continuous land polygon path across the visible band and clip to it
      ctx.beginPath();
      for (let cs = 0; cs < contiguousLandSpans.length; cs++) {
        const { startVertexIdx, endVertexIdx } = contiguousLandSpans[cs];
        const startWX = band.vertices[startVertexIdx].worldX;
        const endWX = band.vertices[endVertexIdx].worldX;
        ctx.moveTo(startWX, band.skirtBottomRelY);
        for (let k = startVertexIdx; k <= endVertexIdx; k++) {
          ctx.lineTo(band.vertices[k].worldX, band.vertices[k].relY);
        }
        ctx.lineTo(endWX, band.skirtBottomRelY);
        ctx.closePath();
      }

      ctx.fillStyle = buildWorldLockedHorizontalGradient(
        (sp) => sp.baseHex,
        fallbackPal.baseHex
      );
      ctx.fill();
      if (typeof ctx.clip === 'function') {
        ctx.clip();
      }

      // 3B. Continuous upper & lower contour strata layers filled with world-locked horizontal gradients (zero vertical seams)
      ctx.beginPath();
      let hasUpperStrata = false;
      for (let i = 0; i < visibleLandSegments.length; i++) {
        const poly = visibleLandSegments[i].seg.upperStrataPolygon;
        if (!poly || poly.points.length < 3) continue;
        hasUpperStrata = true;
        ctx.moveTo(poly.points[0].worldX, poly.points[0].relY);
        for (let p = 1; p < poly.points.length; p++) {
          ctx.lineTo(poly.points[p].worldX, poly.points[p].relY);
        }
        ctx.closePath();
      }
      if (hasUpperStrata) {
        ctx.fillStyle = buildWorldLockedHorizontalGradient(
          (sp) => sp.upperStrataHex,
          fallbackPal.upperStrataHex
        );
        ctx.fill();
      }

      ctx.beginPath();
      let hasLowerStrata = false;
      for (let i = 0; i < visibleLandSegments.length; i++) {
        const poly = visibleLandSegments[i].seg.lowerStrataPolygon;
        if (!poly || poly.points.length < 3) continue;
        hasLowerStrata = true;
        ctx.moveTo(poly.points[0].worldX, poly.points[0].relY);
        for (let p = 1; p < poly.points.length; p++) {
          ctx.lineTo(poly.points[p].worldX, poly.points[p].relY);
        }
        ctx.closePath();
      }
      if (hasLowerStrata) {
        ctx.fillStyle = buildWorldLockedHorizontalGradient(
          (sp) => sp.lowerStrataHex,
          fallbackPal.lowerStrataHex
        );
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
      for (let i = 0; i < visibleLandSegments.length; i++) {
        const { seg, pal } = visibleLandSegments[i];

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
        const skyRgb = parseHexRgb(skyHorizonColorHex);
        const shadeRgb = parseHexRgb(fallbackPal.baseBottomHex);
        const valleyOverlay = ctx.createLinearGradient(0, topY, 0, botY);
        if (valleyOverlay && typeof valleyOverlay.addColorStop === 'function') {
          const topLiftAlpha = bIdx === 0 ? 0.14 : bIdx === 1 ? 0.10 : 0.07;
          const midShadowAlpha = bIdx === 0 ? 0.18 : bIdx === 1 ? 0.16 : 0.14;
          const botMistAlpha = bIdx === 0 ? 0.34 : bIdx === 1 ? 0.26 : 0.20;
          const botBlendRgb = mixRgb(shadeRgb, skyRgb, bIdx === 0 ? 0.48 : bIdx === 1 ? 0.32 : 0.18);

          valleyOverlay.addColorStop(
            0,
            `rgba(${skyRgb.r}, ${skyRgb.g}, ${skyRgb.b}, ${topLiftAlpha})`
          );
          valleyOverlay.addColorStop(0.38, 'rgba(0, 0, 0, 0)');
          valleyOverlay.addColorStop(
            0.74,
            `rgba(${shadeRgb.r}, ${shadeRgb.g}, ${shadeRgb.b}, ${midShadowAlpha})`
          );
          valleyOverlay.addColorStop(
            1,
            `rgba(${botBlendRgb.r}, ${botBlendRgb.g}, ${botBlendRgb.b}, ${botMistAlpha})`
          );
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

    //    Stage 3.3: Thin 2-3px muted rocky/pebble shoreline trim ribbons tucked right along the water's edge
    for (let sIdx = waterScanStartIdx; sIdx < band.segments.length; sIdx++) {
      const seg = band.segments[sIdx];
      if (seg.minWorldX > maxVisibleWorldX) break;
      if (seg.maxWorldX < minVisibleWorldX) continue;
      if (seg.cover !== 'water' || seg.shorelineEdgePolygons.length === 0) continue;
      const pal = segPalettes[sIdx];
      drawVisiblePolygonsBinaryCulled(
        ctx,
        seg.shorelineEdgePolygons,
        pal.shorelineEdgeHex,
        minVisibleWorldX,
        maxVisibleWorldX
      );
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
            const inferredZoom = Math.max(
              0.5,
              Math.min(1.8, (height * 0.62 - flatVergeTopY) / 56)
            );
            const roadPxPerM = 24 * inferredZoom;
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

    // 4. Blit visible 0° vertical biome props in strict pre-sorted back-to-front painter's order
    //    (`slopeDepth` ascending, ties broken by `distM`) with zero per-frame allocations,
    //    subtle high-ridge atmospheric depth fade (`slopeDepth < 0.45`), and grounded contact shadows
    if (band.propSlots.length > 0) {
      const patchPal = palettes.bandFieldPatchPalettes[bIdx];
      let currentAlpha = 1;
      for (let pIdx = 0; pIdx < band.propSlots.length; pIdx++) {
        const slot = band.propSlots[pIdx];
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

        // Draw subtle leveled dirt / dry-grass homestead yard pad ellipse behind cottages/barns,
        // or a soft grounded dark contact shadow directly underneath tree groves and rock outcrops
        if (slot.yardPadRx && slot.yardPadRx > 0) {
          ctx.fillStyle = patchPal.goldenTilledFillHex;
          fillOvalPolygon(ctx, slot.worldX, slot.relY - 0.5, slot.yardPadRx, 2.6);
          ctx.fillStyle = patchPal.warmHarvestFurrowHex;
          fillOvalPolygon(ctx, slot.worldX, slot.relY + 0.4, slot.yardPadRx * 0.86, 1.7);
        } else if (
          slot.category === 'tree-cluster' ||
          slot.category === 'treeline-conifer' ||
          slot.category === 'lone-tree' ||
          slot.category === 'rock-outcrop'
        ) {
          ctx.fillStyle = MID_TREE_GROUND_SHADOW_RGBA;
          fillOvalPolygon(
            ctx,
            slot.worldX,
            slot.relY + 1,
            Math.max(4, slot.drawW * 0.40),
            Math.max(1.8, slot.drawH * 0.065)
          );
        }

        const tintIdx = slot.tintVariant ?? 1;
        const tintedSet = slot.flipX
          ? sprite.flippedTintedCanvasesByBand?.[bIdx] ?? sprite.flippedTintedCanvasesByBand?.[2]
          : sprite.tintedCanvasesByBand?.[bIdx] ?? sprite.tintedCanvasesByBand?.[2];
        const bandCanvas =
          tintedSet?.[tintIdx] ??
          (slot.flipX
            ? sprite.flippedCanvasesByBand[bIdx] ?? sprite.flippedCanvasesByBand[2]
            : sprite.canvasesByBand[bIdx] ?? sprite.canvasesByBand[2]);

        ctx.drawImage(bandCanvas, slot.drawX, slot.drawY, slot.drawW, slot.drawH);
      }
      if (currentAlpha !== 1) {
        ctx.globalAlpha = 1;
      }
    }

    // Note: Cross-slope drop-off guardrails/parapets (`band.dropOffSpans`) are intentionally NOT
    // rendered on the flat horizontal midground layer; they are drawn hugging the actual sloped
    // roadside shoulder at 1.0x road scroll via `drawRoadsideDropOffParapets(...)`.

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

/**
 * Renders regional cross-slope valley drop-off guardrails / parapets (`stone-parapet`,
 * `timber-rail`, or `steel-guardrail`) hugging the actual sloped far roadside edge at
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
  if (!nearBand || nearBand.dropOffSpans.length === 0) {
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

  ctx.restore();
  return drewAny;
}

