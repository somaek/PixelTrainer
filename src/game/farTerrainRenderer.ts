/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { FarTerrainBand, FarTerrainProfile, RouteTheme, SceneryBiomeId } from './types.ts';
import { SCENERY_PRESETS, SceneryPresetConfig } from './scenerySelector.ts';

/**
 * Full 1.0x logical pixel scale matching the crispness of mid-*.png, roadside buildings, and riders.
 * All 3 distant ridge bands render onto a reusable module-level offscreen canvas at this scale
 * using fast Canvas 2D polygons and blit onto the main canvas with `imageSmoothingEnabled = false`.
 */
export const PIXEL_SCALE = 1.0;

/**
 * Toggle to `true` to multiply the offscreen buffer dimensions by `Math.min(window.devicePixelRatio || 1, 2)`
 * for comparing 1.0x pixel-crisp rendering against full native Retina/HiDPI sharpness.
 */
export const USE_NATIVE_DPR = false;

/**
 * Top-of-file vertical projection tuning constants (scaled for PIXEL_SCALE = 1.0):
 * - `VERTICAL_EXAGGERATION`: Buffer pixels per meter of elevation relief.
 * - `HORIZON_Y_RATIO`: Fallback horizon baseline ratio when `farBottomY` is not supplied.
 */
export const VERTICAL_EXAGGERATION = 0.17;
export const HORIZON_Y_RATIO = 0.49;

/**
 * Cohesive palette blend ratio:
 * 25% smoothly averaged regional satellite tint + 75% active biome palette from `scenerySelector.ts`.
 */
export const SATELLITE_PALETTE_WEIGHT = 0.25;
export const BIOME_PALETTE_WEIGHT = 0.75;

/**
 * Outer edge mirror span in meters (~2 km) if an extreme ultrawide viewport ever reaches
 * beyond the ±25 km sampled lead-in/lead-out wings, preventing flat horizontal clamping.
 */
export const EDGE_MIRROR_SPAN_M = 2000;

/**
 * Distance-scaled parallax scroll multipliers for the 3 rendered bands
 * ordered farthest -> nearest: [28 km, 14 km, 6 km].
 * (The overly-close 2.5 km band is intentionally omitted so ridges stay genuinely distant behind mid-*.png.)
 */
export const FAR_BAND_SCROLL_RATES: readonly [number, number, number] = [
  0.06,
  0.12,
  0.22,
];

/**
 * Airy 3-tier atmospheric perspective blend ratios toward the luminous horizon mist color
 * ordered farthest -> nearest: [28 km (~60%), 14 km (~36%), 6 km (~18%)].
 */
export const FAR_BAND_HAZE_RATIOS: readonly [number, number, number] = [
  0.60,
  0.36,
  0.18,
];

/**
 * Constant world meters per 1.0x logical buffer pixel for each band [28 km, 14 km, 6 km].
 * Kept strictly constant (independent of viewport width) so world-space ridge geometry
 * never stretches or re-subdivides when scrolling or resizing.
 */
export const FAR_BAND_METERS_PER_LOGICAL_PX: readonly [number, number, number] = [
  6.39, // 9 * (0.65 + 0.06)
  6.93, // 9 * (0.65 + 0.12)
  7.83, // 9 * (0.65 + 0.22)
];

/**
 * Fixed 1.0x buffer pixel step between precomputed world-space ridge vertices.
 * At 4px (~25.5m–31.3m per vertex), each 250m elevation span is smoothly subdivided into
 * 8 curved world-space vertices via Catmull-Rom spline interpolation.
 */
export const PRECOMPUTED_VERTEX_STEP_PX = 4;

/**
 * Weighted 5-tap Gaussian kernel `[0.1, 0.2, 0.4, 0.2, 0.1]` used to pre-smooth raw 250m
 * elevation samples on the `6 km` (2 passes) and `14 km` (2 passes) bands.
 */
export const GAUSSIAN_5TAP_KERNEL: readonly [number, number, number, number, number] = [
  0.1,
  0.2,
  0.4,
  0.2,
  0.1,
];

/**
 * Light 3-tap kernel `[0.15, 0.7, 0.15]` used on the farthest `28 km` band (1 pass)
 * so distant summits retain dramatic height while losing flat-topped shelf artifacts.
 */
export const GAUSSIAN_3TAP_LIGHT_KERNEL: readonly [number, number, number] = [
  0.15,
  0.70,
  0.15,
];

/**
 * Target 1.0x logical pixel spacing between world-locked horizontal gradient color stops
 * ordered farthest -> nearest: [28 km (~160-220 px), 14 km (~130-160 px), 6 km (~110-140 px)].
 */
export const FAR_BAND_COLOR_STOP_STEP_PX: readonly [number, number, number] = [
  188,
  148,
  124,
];

/**
 * Distance perspective scale per band [28 km, 14 km, 6 km].
 */
const FAR_BAND_PERSPECTIVE_SCALE: readonly [number, number, number] = [
  0.76,
  0.88,
  1.0,
];

/**
 * Small baseline vertical offset (in 1.0x buffer pixels) per band [28 km, 14 km, 6 km]
 * so nearer ranges seat naturally below distant peaks.
 */
const FAR_BAND_BASE_OFFSET_PX: readonly [number, number, number] = [
  -18,
  -8,
  2,
];

/**
 * Soft vertical ceiling compression parameters:
 * - Pure 1:1 linear height up to 45% of available sky height (`SOFT_CEILING_KNEE_RATIO = 0.45`)
 *   so low and medium hills keep their exact natural height.
 * - Smooth `Math.tanh` roll-off above 45% capped at 76% of available sky height (`SOFT_CEILING_CAP_RATIO = 0.76`)
 *   so massive 2,000m+ mountain ranges taper gracefully beneath the top HUD bar with open sky breathing room.
 */
export const DEFAULT_AVAILABLE_SKY_PX = 225;
export const SOFT_CEILING_KNEE_RATIO = 0.45;
export const SOFT_CEILING_CAP_RATIO = 0.76;

/**
 * Water sample classification thresholds:
 * - Sea: `isWater[i] && elevationsM[i] <= 20` (requires >= 4 consecutive sea samples to trigger the infinite ocean backdrop)
 * - Inland Lake: `isWater[i] && elevationsM[i] > 20` (requires >= 3 consecutive samples on the 6 km or 14 km bands)
 */
export const SEA_MAX_ELEVATION_M = 20;
export const MIN_CONTIGUOUS_SEA_SAMPLES = 4;
export const MIN_INLAND_LAKE_SAMPLES = 3;
export const INLAND_LAKE_PAD_SAMPLES = 2;

export interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

export interface BandPolygonPalette {
  /** Base mid-slope shadow fill tone at the top/middle of the ridge silhouette */
  shadowTopHex: string;
  /** Crisp 2-tone richer shadowed lower-slope / valley contour tone (used on 6 km & 14 km bands) */
  lowerSlopeShadowHex: string;
  /** Base shadow fill tone at the very bottom skirt (~25% faded toward sky horizon) */
  shadowBottomHex: string;
  /** Angled sunlit facet tone (~11-13% softer contrast on 28 km; ~22-24% sculptural contrast on 14 km & 6 km) */
  litFacetHex: string;
  /** Intermediate 3-tone mid-flank buttress spur tone on tall peaks (>500m prominence) */
  midFlankFacetHex: string;
  /** Secondary deep-shadow crag tone tucked beneath prominent spurs and buttresses */
  deepCragShadowHex: string;
  /** Thin tapered curved shadow crease tone carved along 40°-55° sunlit slopes (6 km & 14 km bands) */
  litCreaseShadowHex: string;
  /** Faint sunlit curved highlight rib tone along 40°-55° shadowed slopes (6 km & 14 km bands) */
  shadowRibHighlightHex: string;
  /** Tucked upper-slope canopy pocket shadow tone beneath the 6 km forested treeline crest */
  canopyPocketShadowHex: string;
  /** Step 1 of the 2-step bottom range-separation valley mist (14 km & 28 km bands) */
  valleyMistUpperHex: string;
  /** Step 2 (deeper horizon blend) of the 2-step bottom range-separation valley mist (14 km & 28 km bands) */
  valleyMistLowerHex: string;
  /** Pre-formatted transparent rgba(..., 0) string for the top of the luminous valley mist veil */
  valleyMistZeroRgba: string;
  /** Pre-formatted rgba(...) string for the mid-slope valley mist overlay stop (zero per-frame string allocation) */
  valleyMistMidRgba: string;
  /** Pre-formatted rgba(...) string for the bottom valley mist overlay stop (zero per-frame string allocation) */
  valleyMistBottomRgba: string;
  /** Pre-formatted rgba(...) strings for the broad outer sunlit wash vertical gradient */
  litWashTopRgba: string;
  litWashMidRgba: string;
  litWashZeroRgba: string;
  /** Pre-formatted rgba(...) strings for the nested branching ridge-spine core vertical gradient */
  spineWashTopRgba: string;
  spineWashMidRgba: string;
  spineWashZeroRgba: string;
  /** Pre-formatted rgba(...) strings for the soft folded valley-hollow shadow wash vertical gradient */
  cragShadowTopRgba: string;
  cragShadowZeroRgba: string;
  /** Pre-formatted rgba(...) strings for the 6 km crest-anchored woodland shadow wash vertical gradient */
  woodlandWashTopRgba: string;
  woodlandWashZeroRgba: string;
  /** Pre-formatted rgba(...) strings for feathered summit sunlit snow/light striations */
  snowLitTopRgba: string;
  snowLitMidRgba: string;
  snowLitBotRgba: string;
  /** Pre-formatted rgba(...) strings for feathered summit leeward shaded snow striations */
  snowShadeTopRgba: string;
  snowShadeMidRgba: string;
  snowShadeBotRgba: string;
  /** Crisp 1px sunlit left-slope crest rim highlight */
  rimHighlightHex: string;
  /** High-peak sunlit snow/rock crown tone (soft warm off-white tinted ~25%+ toward sky haze) */
  snowCapHex: string;
  /** High-peak leeward shaded snow/rock crown tone (cool pale slate-blue/grey blended from band shadow + sky horizon) */
  snowShadowHex: string;
  /** Flat horizon sea/lake water tone */
  waterHex: string;
  /** Pale misty-blue sheen at the top shoreline of bounded inland lakes */
  lakeTopHex: string;
  /** Mid-depth alpine/valley lake blue tone */
  lakeMidHex: string;
  /** Deeper alpine/valley lake blue lower down */
  lakeDeepBottomHex: string;
  /** Crisp 1px pale shoreline/reflection highlight along the horizontal top edge (`lakeY`) */
  lakeShorelineHighlightHex: string;
  /** Precomputed horizon top hex for the sea/ocean vertical gradient */
  seaHorizonTopHex: string;
  /** Precomputed mid-depth hex for the sea/ocean vertical gradient */
  seaMidHex: string;
  /** Precomputed deep bottom hex for the sea/ocean vertical gradient */
  seaDeepBottomHex: string;
  /** Precomputed 1px wave shimmer highlight hex for the sea/ocean backdrop */
  seaShimmerHighlightHex: string;
  /** Desaturated atmospheric horizon haze RGB used on mountain bands (~60% toward neutral light grey) */
  mountainHazeRgb: RgbTuple;
  /** Numeric RGB of the shadow top tone (exposed for unit tests) */
  shadowTopRgb: RgbTuple;
  /** Numeric RGB of the lit facet tone (exposed for unit tests) */
  litFacetRgb: RgbTuple;
  /** Smooth 8-bit hex colors at each fixed world-space color stop for the upper/mid mountain body */
  colorStopTopHexes?: ReadonlyArray<string>;
  /** Smooth 8-bit hex colors at each fixed world-space color stop for the lower-slope contour body */
  colorStopLowerHexes?: ReadonlyArray<string>;
}

export interface PrecomputedFarColorStop {
  /** Exact integer logical X coordinate in band world-space */
  worldX: number;
  /** Fixed world distance along the band in meters */
  distM: number;
  /** Pre-smoothed 5-tap world-space satellite RGB at this stop */
  satelliteRgb: RgbTuple;
}

export interface PrecomputedWorldVertex {
  /** Fixed world distance along the band in meters */
  distM: number;
  /** Smoothed Catmull-Rom elevation in meters above sea level */
  elevM: number;
  /** Exact integer logical X coordinate in band world-space (`k * PRECOMPUTED_VERTEX_STEP_PX`) */
  worldX: number;
  /** Exact integer logical Y coordinate relative to `bandHorizonY = 0` at `referenceElevM` */
  relY: number;
  /** Gently undulating lower-slope 2-tone contour Y relative to `bandHorizonY = 0` */
  contourRelY: number;
  /** True when this world sample is sea or qualifying inland lake water */
  isWater: boolean;
  /** True ONLY when this world sample belongs to a contiguous Sea stretch (`elevationsM <= 20`, >= 4 samples) */
  isSeaWater?: boolean;
  /** Satellite luminance at this world position (used once during snowcap detection) */
  rawLuma: number;
}

export interface PrecomputedPolygon {
  /** Minimum worldX across all polygon vertices (for fast viewport culling) */
  minWorldX: number;
  /** Maximum worldX across all polygon vertices (for fast viewport culling) */
  maxWorldX: number;
  /** Fixed world-space logical pixel vertices `[(worldX, relY), ...]` */
  points: ReadonlyArray<{ worldX: number; relY: number }>;
}

export interface PrecomputedLakeShimmerDash {
  /** Exact integer logical X coordinate in band world-space */
  worldX: number;
  /** Exact integer horizontal dash length in logical pixels */
  widthPx: number;
  /** Normalized vertical depth fraction [0..1] between `lakeY` and bottom of far viewport */
  depthFrac: number;
}

export interface PrecomputedWaterSpan {
  /** Padded left worldX (~2 sample steps beneath tapered left headland) */
  startWorldX: number;
  /** Padded right worldX (~2 sample steps beneath tapered right headland) */
  endWorldX: number;
  /** Exact integer logical Y coordinate of the flat sea surface relative to `bandHorizonY = 0` */
  relY: number;
  /** Unpadded left worldX of the first contiguous sea water vertex */
  rawStartWorldX?: number;
  /** Unpadded right worldX of the last contiguous sea water vertex */
  rawEndWorldX?: number;
  /** Precomputed 2-4 sparse horizontal 1px world-locked shimmer dashes */
  shimmerDashes?: ReadonlyArray<PrecomputedLakeShimmerDash>;
}

export interface LakeSpan {
  /** World distance (meters) of the padded left edge (~2 sample steps before first lake sample) */
  startDistM: number;
  /** World distance (meters) of the padded right edge (~2 sample steps after last lake sample) */
  endDistM: number;
  /** Median elevation (meters above sea level) of the lake's contiguous water samples */
  elevM: number;
  /** Unpadded world distance (meters) of the first contiguous lake sample */
  rawStartDistM: number;
  /** Unpadded world distance (meters) of the last contiguous lake sample */
  rawEndDistM: number;
  /** Exact integer logical X coordinate of the padded left edge in band world-space */
  startWorldX: number;
  /** Exact integer logical X coordinate of the padded right edge in band world-space */
  endWorldX: number;
  /** Exact integer logical Y coordinate of the flat lake surface relative to `bandHorizonY = 0` */
  relY: number;
  /** Precomputed 2-4 sparse horizontal 1px world-locked shimmer dashes */
  shimmerDashes: ReadonlyArray<PrecomputedLakeShimmerDash>;
}

export interface PrecomputedBand {
  bandIndex: number; // 0 = 28km, 1 = 14km, 2 = 6km
  offsetKm: number;
  scrollRate: number;
  hazeRatio: number;
  perspectiveScale: number;
  baseOffsetPx: number;
  metersPerLogicalPx: number;
  worldOriginDistM: number;
  referenceElevM: number;
  /** Static global minimum `relY` across the entire band (eliminates vertical lurching as peaks enter/exit viewport) */
  bandMinRelTopY: number;
  /** True ONLY when this band contains a genuine contiguous Sea stretch (`>= 4` consecutive sea samples `<= 20m`) */
  hasContiguousSea: boolean;
  /** Stable regional satellite tint averaged ONCE across the entire profile band (excluding all sea & lake water) */
  regionalSatelliteRgb: RgbTuple;
  /** Monotonically ordered world-space ridge polyline vertices (smoothly subdivided with organic 6km treeline crowns) */
  vertices: ReadonlyArray<PrecomputedWorldVertex>;
  /** Sunlit diagonal facet polygons with organic 4-5 point curved spurs & secondary sub-facets */
  sunlitFacets: ReadonlyArray<PrecomputedPolygon>;
  /** Nested 3-tone mid-flank diagonal buttress spurs on tall multi-crested peaks */
  midFlankFacets: ReadonlyArray<PrecomputedPolygon>;
  /** Secondary deep-shadow crag & inner buttress polygons tucked along prominent slopes */
  secondaryShadowCrags: ReadonlyArray<PrecomputedPolygon>;
  /** Thin tapered curved shadow creases angling 40°-55° down sunlit faces on 6 km & 14 km bands */
  slopeShadowCreases: ReadonlyArray<PrecomputedPolygon>;
  /** Faint tapered curved highlight ribs angling 40°-55° down shadowed faces on 6 km & 14 km bands */
  slopeHighlightRibs: ReadonlyArray<PrecomputedPolygon>;
  /** Retained as an empty array for type/test compatibility (floating crest pockets removed) */
  canopyCrestPockets: ReadonlyArray<PrecomputedPolygon>;
  /** Wide (45-110px), soft crest-anchored woodland shadow bands starting directly AT the 6 km ridge relY and draping 8-16px down */
  woodlandCrestBands?: ReadonlyArray<PrecomputedPolygon>;
  /** High-peak sunlit snow/rock accent polygons split cleanly along the mountain's central lighting ridge spur */
  snowCaps: ReadonlyArray<PrecomputedPolygon>;
  /** High-peak shaded leeward snow/rock accent polygons with 2-3 tapered diagonal couloir gullies */
  snowShadowCaps: ReadonlyArray<PrecomputedPolygon>;
  /** Sustained sunlit left-facing 1px rim highlight polylines computed ONCE in fixed world coordinates */
  rimSegments: ReadonlyArray<PrecomputedPolygon>;
  /** Flat horizon sea water spans computed ONCE in fixed world coordinates */
  waterSpans: ReadonlyArray<PrecomputedWaterSpan>;
  /** Bounded elevated inland lake spans (`6 km` and `14 km` bands) computed ONCE in fixed world coordinates */
  lakeSpans: ReadonlyArray<LakeSpan>;
  /** World-locked horizontal gradient color stops computed ONCE from 5-tap pre-smoothed land RGBs */
  colorStops: ReadonlyArray<PrecomputedFarColorStop>;
}

// Module-level WeakMap caching precomputed world-space band geometry ONCE per (FarTerrainProfile, biomeClass)
const precomputedGeometryCache = new WeakMap<
  FarTerrainProfile,
  Map<string, PrecomputedBand[]>
>();

// Module-level WeakMap caching stable per-biome + sky-horizon palettes per FarTerrainProfile
const precomputedPaletteCache = new WeakMap<
  FarTerrainProfile,
  Map<string, BandPolygonPalette[]>
>();

// Module-level reusable offscreen canvas buffer (zero per-frame canvas allocations)
let offscreenCanvas: HTMLCanvasElement | null = null;
let offscreenCtx: CanvasRenderingContext2D | null = null;
let offscreenW = 0;
let offscreenH = 0;

// Offscreen frame dirty-check cache (skips redraw when integer scroll/vertical offsets & theme/sky match)
let lastRenderedFarTerrain: FarTerrainProfile | null = null;
let lastRenderedThemeKey = '';
let lastRenderedSkyHex = '';
let lastRenderedOffW = 0;
let lastRenderedOffH = 0;
let lastRenderedBandHorizonY = 0;
let lastRenderedSkirtBottomY = 0;
let lastRenderedBandCount = 0;
const lastRenderedScrollOffsetsPx = [NaN, NaN, NaN];
const lastRenderedVerticalOffsetsPx = [NaN, NaN, NaN];

// Fast parsed hex color cache
const hexRgbCache = new Map<string, RgbTuple>();

export function parseHexRgb(hex: string): RgbTuple {
  const cached = hexRgbCache.get(hex);
  if (cached) return cached;

  let clean = (hex || '').trim();
  if (clean.startsWith('#')) clean = clean.slice(1);
  let r = 110;
  let g = 132;
  let b = 152;
  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16) || 0;
    g = parseInt(clean[1] + clean[1], 16) || 0;
    b = parseInt(clean[2] + clean[2], 16) || 0;
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16) || 0;
    g = parseInt(clean.slice(2, 4), 16) || 0;
    b = parseInt(clean.slice(4, 6), 16) || 0;
  }
  const rgb: RgbTuple = {
    r: Math.max(0, Math.min(255, r)),
    g: Math.max(0, Math.min(255, g)),
    b: Math.max(0, Math.min(255, b)),
  };
  if (hexRgbCache.size > 4096) {
    hexRgbCache.clear();
  }
  hexRgbCache.set(hex, rgb);
  return rgb;
}

export function rgbToHex(r: number, g: number, b: number): string {
  const cr = Math.max(0, Math.min(255, Math.round(r)));
  const cg = Math.max(0, Math.min(255, Math.round(g)));
  const cb = Math.max(0, Math.min(255, Math.round(b)));
  const hr = cr.toString(16).padStart(2, '0');
  const hg = cg.toString(16).padStart(2, '0');
  const hb = cb.toString(16).padStart(2, '0');
  return `#${hr}${hg}${hb}`;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clampUnit(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const ct = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * ct,
    g: a.g + (b.g - a.g) * ct,
    b: a.b + (b.b - a.b) * ct,
  };
}

/**
 * Snap an 8-bit channel into a crisp 5-bit (32-step) SNES 16-bit palette ramp.
 */
export function quantizeChannel5Bit(value: number): number {
  const clamped = Math.max(0, Math.min(255, value));
  const fiveBit = Math.round((clamped / 255) * 31);
  return Math.round((fiveBit / 31) * 255);
}

function quantizeRgb5Bit(rgb: RgbTuple): RgbTuple {
  return {
    r: quantizeChannel5Bit(clampByte(rgb.r)),
    g: quantizeChannel5Bit(clampByte(rgb.g)),
    b: quantizeChannel5Bit(clampByte(rgb.b)),
  };
}

/**
 * Filters a `FarTerrainProfile`'s bands down to the 3 farthest layers (`28 km`, `14 km`, `6 km`),
 * omitting the closest `2.5 km` band so procedural ridges stay genuinely distant behind `mid-*.png`.
 */
export function selectDistantFarBands(bands: ReadonlyArray<FarTerrainBand>): FarTerrainBand[] {
  if (!Array.isArray(bands) || bands.length === 0) return [];
  const sorted = [...bands].sort((a, b) => b.offsetKm - a.offsetKm);
  const distant = sorted.filter((b) => b.offsetKm >= 4.5);
  return (distant.length > 0 ? distant : sorted).slice(0, 3);
}

/**
 * Resolves the active biome's `SceneryPresetConfig` from `scenerySelector.ts`
 * so ridge colors harmonize with `mid-*.png` and the active sky.
 */
export function resolveActiveSceneryPreset(
  theme?: RouteTheme | SceneryBiomeId | string
): SceneryPresetConfig {
  const raw = (theme || '').toLowerCase();
  if (raw in SCENERY_PRESETS) {
    return SCENERY_PRESETS[raw as keyof typeof SCENERY_PRESETS];
  }
  if (raw === 'strade') return SCENERY_PRESETS.tuscany;
  if (raw === 'roubaix') return SCENERY_PRESETS['northern-classics'];
  if (raw === 'coastal' || raw === 'croatia') return SCENERY_PRESETS.mediterranean;
  if (raw === 'middleeast') return SCENERY_PRESETS.desert;
  if (raw === 'kyushu' || raw === 'gyeongnam' || raw === 'poyang') {
    return SCENERY_PRESETS['east-asia'];
  }
  if (raw === 'poland') return SCENERY_PRESETS.nordic;
  if (raw === 'france') return SCENERY_PRESETS['french-countryside'];
  return SCENERY_PRESETS.alpine;
}

/**
 * Returns true if the active biome should render subtle ~1.5–2.5px organic canopy bumps
 * and tucked upper-slope canopy pockets along the nearest (`6 km`) ridge crest
 * on non-water slopes below alpine snowline.
 */
export function shouldApply6KmTreelineCrest(
  theme: RouteTheme | SceneryBiomeId | string | undefined,
  elevationM: number,
  isWater: boolean
): boolean {
  if (isWater || !Number.isFinite(elevationM) || elevationM >= 2050) {
    return false;
  }
  const preset = resolveActiveSceneryPreset(theme);
  const id = preset.id;
  if (id === 'arid' || id === 'desert' || id === 'mediterranean' || id === 'front-range') {
    return false;
  }
  if (id === 'alpine' || id === 'alpine-foothills') {
    // Lower slopes of alpine (< 1750m) have conifer treeline; high rocky alpine crests stay clean
    return elevationM < 1750;
  }
  // east-asia, nordic, french-countryside, tuscany, northern-classics, ardennes, city
  return true;
}

/**
 * Runs a single weighted 5-tap (`[0.1, 0.2, 0.4, 0.2, 0.1]`) or 3-tap (`[0.15, 0.7, 0.15]`)
 * Gaussian smoothing pass over an elevation array while keeping `isWater === true` samples
 * strictly locked to their exact water level so coastlines never blur or lift.
 */
function applyWaterSafeGaussianPass(
  elevations: ReadonlyArray<number>,
  isWater: ReadonlyArray<boolean>,
  kernel: readonly number[]
): number[] {
  const n = elevations.length;
  if (n <= 2) return [...elevations];
  const half = Math.floor(kernel.length / 2);
  const out = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const centerElev = Number.isFinite(elevations[i]) ? elevations[i] : 0;
    if (isWater[i]) {
      // Strictly lock water samples to water level
      out[i] = centerElev;
      continue;
    }

    let acc = 0;
    let weightSum = 0;
    for (let k = -half; k <= half; k++) {
      const idx = Math.max(0, Math.min(n - 1, i + k));
      // If a neighbor is water, substitute centerElev so coastal cliffs don't get pulled below sea level
      // and water samples stay flat at the coastline boundary
      const sampleElev =
        isWater[idx] || !Number.isFinite(elevations[idx]) ? centerElev : elevations[idx];
      const w = kernel[k + half];
      acc += sampleElev * w;
      weightSum += w;
    }
    out[i] = weightSum > 0 ? acc / weightSum : centerElev;
  }
  return out;
}

/**
 * Pre-smooths a band's raw 250m `elevationsM` array inside the one-time `WeakMap` precomputation:
 * - `28 km` band (`bandIndex === 0`): **1 light pass** (`[0.15, 0.7, 0.15]`) so dramatic distant
 *   summits retain their height while losing flat-topped shelf artifacts.
 * - `14 km` band (`bandIndex === 1`): **2 passes** of the weighted 5-tap Gaussian kernel
 *   (`[0.1, 0.2, 0.4, 0.2, 0.1]`) so mid-distance mountains sweep smoothly.
 * - `6 km` band (`bandIndex === 2`): **2 passes** of the weighted 5-tap Gaussian kernel
 *   (`[0.1, 0.2, 0.4, 0.2, 0.1]`) so rolling hills and foothills sweep organically like `mid-*.png`.
 * - Always keeps `isWater === true` samples strictly locked to water level.
 */
export function preSmoothBandElevations(
  band: FarTerrainBand,
  bandIndex: number
): FarTerrainBand {
  if (!band || !Array.isArray(band.elevationsM) || band.elevationsM.length <= 2) {
    return band;
  }

  let smoothed = [...band.elevationsM];
  if (bandIndex === 0) {
    // 28 km band: 1 light 3-tap pass [0.15, 0.7, 0.15]
    smoothed = applyWaterSafeGaussianPass(smoothed, band.isWater, GAUSSIAN_3TAP_LIGHT_KERNEL);
  } else {
    // 14 km & 6 km bands: 2 passes of 5-tap Gaussian [0.1, 0.2, 0.4, 0.2, 0.1]
    const passes = 2;
    for (let p = 0; p < passes; p++) {
      smoothed = applyWaterSafeGaussianPass(smoothed, band.isWater, GAUSSIAN_5TAP_KERNEL);
    }
  }

  return {
    ...band,
    elevationsM: smoothed,
  };
}

/**
 * Pre-smooths a band's sampled `colors` array ONCE inside the `WeakMap` precomputation
 * using 2 passes of the 5-tap weighted kernel `[0.1, 0.2, 0.4, 0.2, 0.1]` across non-water
 * land samples.
 * Strictly EXCLUDES all `isWater` samples (both sea and lake, including any raw water samples
 * indicated by `rawWaterMask`) and back-fills water sample slots with the nearest smoothed
 * non-water land RGB so water blue NEVER bleeds into adjacent mountain gradient stops.
 */
export function preSmoothBandLandColors(
  band: FarTerrainBand,
  rawWaterMask?: ReadonlyArray<boolean>
): FarTerrainBand {
  if (!band || !Array.isArray(band.colors) || band.colors.length === 0) {
    return band;
  }
  const n = band.colors.length;
  const isExcludedWater = (idx: number): boolean =>
    Boolean(band.isWater[idx]) || Boolean(rawWaterMask && rawWaterMask[idx]);

  const current: RgbTuple[] = new Array<RgbTuple>(n);
  for (let i = 0; i < n; i++) {
    current[i] = parseHexRgb(band.colors[i] || '#6e8291');
  }

  // Two-pass nearest-neighbor non-water land RGB propagation so excluded water samples
  // never contribute blue even at shoreline boundaries or on converted 1-2 sample ponds
  const nearestLandRgb: RgbTuple[] = new Array<RgbTuple>(n);
  const nearestLandDist = new Array<number>(n).fill(n + 10);
  const fallbackSlateSage: RgbTuple = { r: 108, g: 122, b: 118 };

  let lastLand: RgbTuple | null = null;
  let distSinceLand = n + 10;
  for (let i = 0; i < n; i++) {
    if (!isExcludedWater(i)) {
      lastLand = current[i];
      distSinceLand = 0;
      nearestLandRgb[i] = current[i];
      nearestLandDist[i] = 0;
    } else {
      distSinceLand++;
      nearestLandRgb[i] = lastLand || fallbackSlateSage;
      nearestLandDist[i] = distSinceLand;
    }
  }
  lastLand = null;
  distSinceLand = n + 10;
  for (let i = n - 1; i >= 0; i--) {
    if (!isExcludedWater(i)) {
      lastLand = current[i];
      distSinceLand = 0;
    } else {
      distSinceLand++;
      if (lastLand && distSinceLand < nearestLandDist[i]) {
        nearestLandRgb[i] = lastLand;
        nearestLandDist[i] = distSinceLand;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    if (isExcludedWater(i)) {
      current[i] = nearestLandRgb[i];
    }
  }

  if (n > 2) {
    const next: RgbTuple[] = new Array<RgbTuple>(n);
    const passes = 2;
    for (let p = 0; p < passes; p++) {
      for (let i = 0; i < n; i++) {
        if (isExcludedWater(i)) {
          next[i] = current[i];
          continue;
        }
        let rAcc = 0;
        let gAcc = 0;
        let bAcc = 0;
        let wSum = 0;
        for (let k = -2; k <= 2; k++) {
          const idx = Math.max(0, Math.min(n - 1, i + k));
          if (isExcludedWater(idx)) continue;
          const w = GAUSSIAN_5TAP_KERNEL[k + 2];
          const rgb = current[idx];
          rAcc += rgb.r * w;
          gAcc += rgb.g * w;
          bAcc += rgb.b * w;
          wSum += w;
        }
        if (wSum > 0) {
          next[i] = {
            r: rAcc / wSum,
            g: gAcc / wSum,
            b: bAcc / wSum,
          };
        } else {
          next[i] = current[i];
        }
      }
      for (let i = 0; i < n; i++) {
        current[i] = next[i];
      }
    }
  }

  // Re-propagate smoothed non-water land RGBs into water sample slots so shoreline interpolation
  // in sampleFarTerrainBandAtDistance can never sample a blue water hex
  let lastSmoothedLand: RgbTuple | null = null;
  let dLeft = n + 10;
  for (let i = 0; i < n; i++) {
    if (!isExcludedWater(i)) {
      lastSmoothedLand = current[i];
      dLeft = 0;
    } else {
      dLeft++;
      if (lastSmoothedLand) {
        current[i] = lastSmoothedLand;
        nearestLandDist[i] = dLeft;
      }
    }
  }
  lastSmoothedLand = null;
  let dRight = n + 10;
  for (let i = n - 1; i >= 0; i--) {
    if (!isExcludedWater(i)) {
      lastSmoothedLand = current[i];
      dRight = 0;
    } else {
      dRight++;
      if (lastSmoothedLand && dRight < nearestLandDist[i]) {
        current[i] = lastSmoothedLand;
      }
    }
  }

  const smoothedHexes = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    smoothedHexes[i] = rgbToHex(current[i].r, current[i].g, current[i].b);
  }

  return {
    ...band,
    colors: smoothedHexes,
  };
}

export interface DetectedInlandLakeRun {
  startSampleIdx: number;
  endSampleIdx: number;
  rawStartDistM: number;
  rawEndDistM: number;
  startDistM: number;
  endDistM: number;
  elevM: number;
}

/**
 * Separates sea-level oceans (`isWater[i] && elevationsM[i] <= 20`) from elevated inland lakes
 * (`isWater[i] && elevationsM[i] > 20`), precomputes bounded inland lake runs (`>= 3` consecutive
 * inland lake samples on the `6 km` and `14 km` bands, ignoring tiny 1–2 sample ponds so they
 * stay smooth valley land), and tapers shorelines smoothly:
 * - Contiguous **Sea** stretches (`>= 4` consecutive sea samples) lock to `0m` and taper the adjacent
 *   4 land samples down to `0m` via a cosine ramp.
 * - Qualifying **Inland Lake** runs (`>= 3` consecutive lake samples on `6 km` or `14 km`) lock to
 *   their median water elevation `lake.elevM`, pad `startDistM`/`endDistM` outward by ~2 sample steps,
 *   and taper the adjacent 2–3 land samples smoothly down to `lake.elevM` at an angled 20°–35° shoreline slope.
 */
export function despeckleAndTaperCoastalBand(
  band: FarTerrainBand,
  bandIndex: number = 1,
  sampleStepM: number = 250,
  startOffsetM: number = 0
): {
  band: FarTerrainBand;
  coastalTaperFactors: number[];
  hasAnyWater: boolean;
  hasContiguousSea: boolean;
  isSeaSample: boolean[];
  isLakeSample: boolean[];
  rawWaterMask: boolean[];
  detectedLakes: DetectedInlandLakeRun[];
} {
  const n = band.elevationsM.length;
  if (n === 0) {
    return {
      band,
      coastalTaperFactors: [],
      hasAnyWater: false,
      hasContiguousSea: false,
      isSeaSample: [],
      isLakeSample: [],
      rawWaterMask: [],
      detectedLakes: [],
    };
  }

  const stepM = Math.max(50, sampleStepM || 250);
  const rawWaterMask = band.isWater.map(Boolean);
  const rawElevs = band.elevationsM.map((e) => (Number.isFinite(e) ? e : 0));
  const elevationsM = [...rawElevs];

  // 1. Classify each raw water sample into Sea (<= 20m) vs. Inland Lake (> 20m)
  const rawSea = new Array<boolean>(n).fill(false);
  const rawLake = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (rawWaterMask[i]) {
      if (rawElevs[i] <= SEA_MAX_ELEVATION_M) {
        rawSea[i] = true;
      } else {
        rawLake[i] = true;
      }
    }
  }

  // Fill isolated 1-2 sample low-elevation land specks surrounded on both sides by sea water
  for (let i = 1; i < n - 1; i++) {
    if (!rawSea[i] && !rawLake[i] && rawElevs[i] <= SEA_MAX_ELEVATION_M && rawSea[i - 1] && rawSea[i + 1]) {
      rawSea[i] = true;
    }
  }
  for (let i = 1; i < n - 2; i++) {
    if (
      !rawSea[i] &&
      !rawSea[i + 1] &&
      !rawLake[i] &&
      !rawLake[i + 1] &&
      rawElevs[i] <= SEA_MAX_ELEVATION_M &&
      rawElevs[i + 1] <= SEA_MAX_ELEVATION_M &&
      rawSea[i - 1] &&
      rawSea[i + 2]
    ) {
      rawSea[i] = true;
      rawSea[i + 1] = true;
    }
  }

  // Helper to estimate smooth valley land elevation across a converted non-qualifying pond
  const estimateNeighborLandElev = (startIdx: number, endIdx: number, fallbackElev: number): number => {
    let leftElev: number | null = null;
    for (let l = startIdx - 1; l >= 0; l--) {
      if (!rawWaterMask[l] && Number.isFinite(rawElevs[l])) {
        leftElev = rawElevs[l];
        break;
      }
    }
    let rightElev: number | null = null;
    for (let r = endIdx + 1; r < n; r++) {
      if (!rawWaterMask[r] && Number.isFinite(rawElevs[r])) {
        rightElev = rawElevs[r];
        break;
      }
    }
    if (leftElev !== null && rightElev !== null) {
      return 0.5 * (leftElev + rightElev);
    }
    if (leftElev !== null) return leftElev;
    if (rightElev !== null) return rightElev;
    return fallbackElev;
  };

  // 2. Identify contiguous Sea stretches (>= 4 consecutive sea samples)
  const isSeaSample = new Array<boolean>(n).fill(false);
  let hasContiguousSea = false;
  let scanIdx = 0;
  while (scanIdx < n) {
    if (rawSea[scanIdx]) {
      const s = scanIdx;
      while (scanIdx + 1 < n && rawSea[scanIdx + 1]) {
        scanIdx++;
      }
      const e = scanIdx;
      const runLen = e - s + 1;
      if (runLen >= MIN_CONTIGUOUS_SEA_SAMPLES) {
        hasContiguousSea = true;
        for (let k = s; k <= e; k++) {
          isSeaSample[k] = true;
          elevationsM[k] = 0;
        }
      } else {
        // Tiny < 4 sample sea puddle: keep as smooth low coastal land
        const bridgedElev = Math.max(4, estimateNeighborLandElev(s, e, 8));
        for (let k = s; k <= e; k++) {
          isSeaSample[k] = false;
          elevationsM[k] = Math.max(4, rawElevs[k] > 2 ? rawElevs[k] : bridgedElev);
        }
      }
    }
    scanIdx++;
  }

  // 3. Identify contiguous Inland Lake runs (>= 3 consecutive samples on 6 km and 14 km bands;
  //    ignore tiny 1-2 sample ponds and 28 km ponds so they stay smooth valley land)
  const isLakeSample = new Array<boolean>(n).fill(false);
  const detectedLakes: DetectedInlandLakeRun[] = [];
  const allowInlandLakesOnBand = bandIndex === 1 || bandIndex === 2;

  scanIdx = 0;
  while (scanIdx < n) {
    if (rawLake[scanIdx]) {
      const s = scanIdx;
      while (scanIdx + 1 < n && rawLake[scanIdx + 1]) {
        scanIdx++;
      }
      const e = scanIdx;
      const runLen = e - s + 1;

      if (allowInlandLakesOnBand && runLen >= MIN_INLAND_LAKE_SAMPLES) {
        // Compute median elevation of the lake's water samples
        const sampleElevs: number[] = [];
        for (let k = s; k <= e; k++) {
          sampleElevs.push(rawElevs[k]);
        }
        sampleElevs.sort((a, b) => a - b);
        const mid = Math.floor(sampleElevs.length / 2);
        const medianElevM =
          sampleElevs.length % 2 === 1
            ? sampleElevs[mid]
            : 0.5 * (sampleElevs[mid - 1] + sampleElevs[mid]);

        for (let k = s; k <= e; k++) {
          isLakeSample[k] = true;
          elevationsM[k] = medianElevM;
        }

        const rawStartDistM = startOffsetM + s * stepM;
        const rawEndDistM = startOffsetM + e * stepM;
        const padDistM = INLAND_LAKE_PAD_SAMPLES * stepM;
        detectedLakes.push({
          startSampleIdx: s,
          endSampleIdx: e,
          rawStartDistM,
          rawEndDistM,
          startDistM: rawStartDistM - padDistM,
          endDistM: rawEndDistM + padDistM,
          elevM: medianElevM,
        });
      } else {
        // Ignore tiny 1-2 sample ponds (or 28km inland ponds) so they stay smooth valley land
        const bridgedValleyElev = estimateNeighborLandElev(s, e, rawElevs[s]);
        for (let k = s; k <= e; k++) {
          isLakeSample[k] = false;
          elevationsM[k] = Math.max(rawElevs[k], bridgedValleyElev * 0.96);
        }
      }
    }
    scanIdx++;
  }

  const isWater = new Array<boolean>(n);
  let hasAnyWater = false;
  for (let i = 0; i < n; i++) {
    isWater[i] = isSeaSample[i] || isLakeSample[i];
    if (isWater[i]) {
      hasAnyWater = true;
    }
  }

  const coastalTaperFactors = new Array<number>(n).fill(1);
  if (!hasAnyWater) {
    return {
      band: {
        ...band,
        elevationsM,
        isWater,
      },
      coastalTaperFactors,
      hasAnyWater: false,
      hasContiguousSea: false,
      isSeaSample,
      isLakeSample,
      rawWaterMask,
      detectedLakes,
    };
  }

  // 4a. Taper land samples adjacent to contiguous Sea stretches down to 0m sea level (4-sample cosine ramp)
  if (hasContiguousSea) {
    const distToSea = new Array<number>(n).fill(n + 10);
    for (let i = 0; i < n; i++) {
      if (isSeaSample[i]) {
        distToSea[i] = 0;
      } else if (i > 0) {
        distToSea[i] = distToSea[i - 1] + 1;
      }
    }
    for (let i = n - 2; i >= 0; i--) {
      if (distToSea[i + 1] + 1 < distToSea[i]) {
        distToSea[i] = distToSea[i + 1] + 1;
      }
    }

    const seaTaperSpanSamples = 4;
    for (let i = 0; i < n; i++) {
      if (isLakeSample[i]) continue;
      const d = distToSea[i];
      if (d <= 0) {
        coastalTaperFactors[i] = 0;
        elevationsM[i] = 0;
      } else if (d <= seaTaperSpanSamples) {
        const t = clampUnit((d - 0.30) / seaTaperSpanSamples);
        const cosineRamp = 0.5 - 0.5 * Math.cos(Math.PI * t);
        coastalTaperFactors[i] = Math.min(coastalTaperFactors[i], cosineRamp);
        elevationsM[i] = Math.max(0, elevationsM[i]) * cosineRamp;
      }
    }
  }

  // 4b. Taper the 2–3 land samples adjacent to each qualifying Inland Lake smoothly down to `lake.elevM`
  //     with angled 20°–35° shoreline slopes (never 90° vertical cliffs, and always above `lake.elevM`
  //     across the ~2-sample padded overlap so the flat lake surface tucks seamlessly underneath)
  const lakeTaperSpanSamples = 3;
  const stepScale = stepM / 250;
  // Gentle low shoreline bank floor (~6m * d above lakeElevM) so flat valley lakes never sprout artificial hills
  const minShoreRisePerStepM = 6 * stepScale;
  const maxShoreRisePerStepM = 122 * stepScale;

  for (let lIdx = 0; lIdx < detectedLakes.length; lIdx++) {
    const lake = detectedLakes[lIdx];
    const lakeElevM = lake.elevM;

    for (let k = lake.startSampleIdx; k <= lake.endSampleIdx; k++) {
      coastalTaperFactors[k] = 0;
      elevationsM[k] = lakeElevM;
    }

    // Left shoreline (d = 1..3 samples before startSampleIdx)
    for (let d = 1; d <= lakeTaperSpanSamples; d++) {
      const idx = lake.startSampleIdx - d;
      if (idx < 0 || isWater[idx]) break;
      const t = clampUnit((d - 0.22) / lakeTaperSpanSamples);
      const cosineRamp = 0.5 - 0.5 * Math.cos(Math.PI * t);
      coastalTaperFactors[idx] = Math.min(coastalTaperFactors[idx], cosineRamp);

      const rawAboveLakeM = Math.max(0, elevationsM[idx] - lakeElevM);
      const minSlopeBankM = minShoreRisePerStepM * d * (0.72 + 0.28 * cosineRamp);
      const maxSlopeBankM = maxShoreRisePerStepM * d;
      const taperedNaturalM = rawAboveLakeM * cosineRamp;
      const shoreRiseM =
        d <= 2
          ? Math.max(minSlopeBankM, Math.min(maxSlopeBankM, taperedNaturalM))
          : Math.max(
              minSlopeBankM,
              taperedNaturalM * 0.65 + Math.min(maxSlopeBankM, taperedNaturalM) * 0.35
            );
      elevationsM[idx] = lakeElevM + shoreRiseM;
    }

    // Right shoreline (d = 1..3 samples after endSampleIdx)
    for (let d = 1; d <= lakeTaperSpanSamples; d++) {
      const idx = lake.endSampleIdx + d;
      if (idx >= n || isWater[idx]) break;
      const t = clampUnit((d - 0.22) / lakeTaperSpanSamples);
      const cosineRamp = 0.5 - 0.5 * Math.cos(Math.PI * t);
      coastalTaperFactors[idx] = Math.min(coastalTaperFactors[idx], cosineRamp);

      const rawAboveLakeM = Math.max(0, elevationsM[idx] - lakeElevM);
      const minSlopeBankM = minShoreRisePerStepM * d * (0.72 + 0.28 * cosineRamp);
      const maxSlopeBankM = maxShoreRisePerStepM * d;
      const taperedNaturalM = rawAboveLakeM * cosineRamp;
      const shoreRiseM =
        d <= 2
          ? Math.max(minSlopeBankM, Math.min(maxSlopeBankM, taperedNaturalM))
          : Math.max(
              minSlopeBankM,
              taperedNaturalM * 0.65 + Math.min(maxSlopeBankM, taperedNaturalM) * 0.35
            );
      elevationsM[idx] = lakeElevM + shoreRiseM;
    }
  }

  return {
    band: {
      ...band,
      elevationsM,
      isWater,
    },
    coastalTaperFactors,
    hasAnyWater,
    hasContiguousSea,
    isSeaSample,
    isLakeSample,
    rawWaterMask,
    detectedLakes,
  };
}

/**
 * Gently mirrors out-of-bounds fractional sample indices across the outer ~2 km (`mirrorSpanSamples`)
 * of the band array so even extreme ultrawide viewports never clamp to a flat horizontal line.
 */
export function resolveMirroredSampleIndex(
  rawIdx: number,
  sampleCount: number,
  mirrorSpanSamples: number = 8
): number {
  if (sampleCount <= 1) return 0;
  const maxIdx = sampleCount - 1;
  if (rawIdx >= 0 && rawIdx <= maxIdx) {
    return rawIdx;
  }

  const span = Math.max(1, Math.min(maxIdx, mirrorSpanSamples));
  const period = 2 * span;

  if (rawIdx < 0) {
    const d = -rawIdx;
    const mod = d % period;
    const reflected = mod <= span ? mod : period - mod;
    return Math.max(0, Math.min(maxIdx, reflected));
  }

  const d = rawIdx - maxIdx;
  const mod = d % period;
  const reflected = mod <= span ? mod : period - mod;
  return Math.max(0, Math.min(maxIdx, maxIdx - reflected));
}

/**
 * Computes ONE stable regional satellite tint across the profile's samples for a band
 * (or within an optional `[startDistanceM, endDistanceM]` range when called by unit tests).
 * Strictly excludes all `isWater` samples (both sea and lake) so water blue never tints mountains.
 */
export function computeWindowRegionalSatelliteTint(
  band: FarTerrainBand,
  sampleStepM: number,
  startDistanceM?: number,
  endDistanceM?: number,
  startOffsetM: number = 0,
  rawWaterMask?: ReadonlyArray<boolean>
): { avgRgb: RgbTuple; avgLuma: number } {
  const colors = band.colors;
  const n = colors.length;
  if (n === 0) {
    return { avgRgb: { r: 108, g: 122, b: 118 }, avgLuma: 118 };
  }

  const step = Math.max(1, sampleStepM || 250);
  let iStart = 0;
  let iEnd = n - 1;
  if (
    typeof startDistanceM === 'number' &&
    Number.isFinite(startDistanceM) &&
    typeof endDistanceM === 'number' &&
    Number.isFinite(endDistanceM)
  ) {
    const minD = Math.min(startDistanceM, endDistanceM);
    const maxD = Math.max(minD + step, Math.max(startDistanceM, endDistanceM));
    iStart = Math.max(0, Math.min(n - 1, Math.floor((minD - startOffsetM) / step)));
    iEnd = Math.max(iStart, Math.min(n - 1, Math.ceil((maxD - startOffsetM) / step)));
  }

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let i = iStart; i <= iEnd; i++) {
    if (band.isWater[i] || (rawWaterMask && rawWaterMask[i])) continue;
    const rgb = parseHexRgb(colors[i] || '#6c7a76');
    sumR += rgb.r;
    sumG += rgb.g;
    sumB += rgb.b;
    count++;
  }

  if (count === 0) {
    // Search the entire band for any non-water land sample before falling back to neutral slate-sage
    for (let i = 0; i < n; i++) {
      if (band.isWater[i] || (rawWaterMask && rawWaterMask[i])) continue;
      const rgb = parseHexRgb(colors[i] || '#6c7a76');
      sumR += rgb.r;
      sumG += rgb.g;
      sumB += rgb.b;
      count++;
    }
  }

  if (count === 0) {
    const fallback: RgbTuple = { r: 108, g: 122, b: 118 };
    const luma = 0.299 * fallback.r + 0.587 * fallback.g + 0.114 * fallback.b;
    return { avgRgb: fallback, avgLuma: luma };
  }

  const avgRgb: RgbTuple = {
    r: sumR / count,
    g: sumG / count,
    b: sumB / count,
  };
  const avgLuma = 0.299 * avgRgb.r + 0.587 * avgRgb.g + 0.114 * avgRgb.b;
  return { avgRgb, avgLuma };
}

const NEUTRAL_WARM_ROCK_GREY: RgbTuple = { r: 126, g: 124, b: 118 };

/**
 * Neutralizes any excess atmospheric blue cast in raw Esri satellite land samples so shaded
 * valley tiles never inject water-blue/cyan into mountain ridge colors.
 */
function neutralizeSatelliteLandBlueCast(sat: RgbTuple): RgbTuple {
  const maxRg = Math.max(sat.r, sat.g);
  if (sat.b <= maxRg) {
    return sat;
  }
  return {
    r: sat.r,
    g: sat.g,
    b: maxRg,
  };
}

/**
 * Desaturates the atmospheric horizon haze color used on mountain bands via true RGB
 * desaturation toward luminance (82% toward neutral light mist `{ r: luma, g: luma, b: luma }`
 * blended lightly with bright mist ~195 so low sky-red is lifted up to match green/blue):
 * - Slightly warm stone-grey (`r + 4, g + 2, b - 4`) for `arid`, `tuscany`, `desert`, `front-range`
 * - Neutral mist (`r + 0, g + 1, b + 0`) for temperate, `mediterranean`, and `east-asia` biomes
 * - Very light cool grey (`r - 2, g + 0, b + 3`) for `alpine`, `alpine-foothills`, and `nordic`
 */
export function computeDesaturatedMountainHazeRgb(
  rawHorizonRgb: RgbTuple,
  presetId: SceneryBiomeId | string
): RgbTuple {
  const luma =
    0.299 * rawHorizonRgb.r + 0.587 * rawHorizonRgb.g + 0.114 * rawHorizonRgb.b;
  const mistLuma = luma * 0.88 + 195 * 0.12;
  const neutralMist: RgbTuple = {
    r: mistLuma,
    g: mistLuma,
    b: mistLuma,
  };
  const desaturated = lerpRgb(rawHorizonRgb, neutralMist, 0.82);

  const isCoolBiome =
    presetId === 'alpine' ||
    presetId === 'alpine-foothills' ||
    presetId === 'nordic';
  const isWarmBiome =
    presetId === 'arid' ||
    presetId === 'tuscany' ||
    presetId === 'desert' ||
    presetId === 'front-range';

  if (isWarmBiome) {
    return {
      r: clampByte(desaturated.r + 4),
      g: clampByte(desaturated.g + 2),
      b: clampByte(desaturated.b - 4),
    };
  }
  if (isCoolBiome) {
    return {
      r: clampByte(desaturated.r - 2),
      g: clampByte(desaturated.g),
      b: clampByte(desaturated.b + 3),
    };
  }
  return {
    r: clampByte(desaturated.r),
    g: clampByte(desaturated.g + 1),
    b: clampByte(desaturated.b),
  };
}

function clampRgb8Bit(rgb: RgbTuple): RgbTuple {
  return {
    r: clampByte(rgb.r),
    g: clampByte(rgb.g),
    b: clampByte(rgb.b),
  };
}

/**
 *Applies the airy 3-tier atmospheric color staircase tint to a band's harmonized base:
 * - **28 km Band (`bandIndex === 0`, Grand Far Massif):** High-value, low-saturation pale misty slate /
 *   soft periwinkle-grey (`{ r: 150, g: 158, b: 168 }` at 30% blend) before ~60% horizon mist.
 * - **14 km Band (`bandIndex === 1`, Mid-Far Foothills):** Muted cool slate-sage / misty blue-green
 *   (`{ r: 122, g: 138, b: 134 }` at 22% blend) bridging between the pale distant massif and warmer front hills.
 * - **6 km Band (`bandIndex === 2`, Near-Far Wooded Hills):** Deeper, richer muted forest-sage / earthy
 *   hillside tone (`{ r: 102, g: 118, b: 98 }` at 14% blend) with soft rolling sunlit shoulders.
 */
function applyAtmosphericTierTint(harmonizedBase: RgbTuple, clampedBandIdx: number): RgbTuple {
  if (clampedBandIdx === 0) {
    return lerpRgb(harmonizedBase, { r: 150, g: 158, b: 168 }, 0.30);
  }
  if (clampedBandIdx === 1) {
    return lerpRgb(harmonizedBase, { r: 122, g: 138, b: 134 }, 0.22);
  }
  return lerpRgb(harmonizedBase, { r: 102, g: 118, b: 98 }, 0.14);
}

/**
 * Builds the cohesive atmospheric painterly mountain palette for a single band by blending:
 * - **25% regional satellite tint** (with excess blue cast neutralized) + **75% active biome palette**
 * - Airy 3-tier atmospheric color staircase (`60%`, `36%`, `18%` haze) with smooth 8-bit RGB tones
 *   so distant peaks read as painted anime/Ghibli mountain ranges distinct from richer lake/ocean blue.
 * - Pre-formatted RGBA strings for translucent top-to-bottom fading ridge washes, feathered summit
 *   snow striations, and luminous milky valley-mist veils (zero per-frame string allocations).
 */
export function buildBandPolygonPalette(params: {
  regionalSatelliteRgb: RgbTuple;
  biomeTheme?: RouteTheme | SceneryBiomeId | string;
  skyHorizonColorHex: string;
  bandIndex: number; // 0 = 28km, 1 = 14km, 2 = 6km
}): BandPolygonPalette {
  const { regionalSatelliteRgb, biomeTheme, skyHorizonColorHex, bandIndex } = params;
  const clampedIdx = Math.max(0, Math.min(2, bandIndex));
  const hazeRatio = FAR_BAND_HAZE_RATIOS[clampedIdx];

  const preset = resolveActiveSceneryPreset(biomeTheme);
  const horizonRgb = parseHexRgb(skyHorizonColorHex || preset.skyBottomColor);
  const mountainHazeRgb = computeDesaturatedMountainHazeRgb(horizonRgb, preset.id);
  const biomeLandRgb = parseHexRgb(preset.landColor);
  const biomeSkyTopRgb = parseHexRgb(preset.skyTopColor);

  // Blend biome land color lightly (~0.18) toward neutral warm rock grey (no double-dipped sky haze)
  const biomeMountainBase = lerpRgb(biomeLandRgb, NEUTRAL_WARM_ROCK_GREY, 0.18);

  const neutralizedSat = neutralizeSatelliteLandBlueCast(regionalSatelliteRgb);
  const satLuma =
    0.299 * neutralizedSat.r +
    0.587 * neutralizedSat.g +
    0.114 * neutralizedSat.b;
  const boostedSat: RgbTuple = {
    r: clampByte(satLuma + (neutralizedSat.r - satLuma) * 1.12),
    g: clampByte(satLuma + (neutralizedSat.g - satLuma) * 1.12),
    b: clampByte(satLuma + (neutralizedSat.b - satLuma) * 1.12),
  };

  // 25% regional satellite tint + 75% active biome palette, sculpted into the 3-tier atmospheric staircase
  const rawHarmonized: RgbTuple = {
    r: boostedSat.r * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.r * BIOME_PALETTE_WEIGHT,
    g: boostedSat.g * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.g * BIOME_PALETTE_WEIGHT,
    b: boostedSat.b * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.b * BIOME_PALETTE_WEIGHT,
  };
  const harmonizedBase = applyAtmosphericTierTint(rawHarmonized, clampedIdx);

  // Hue-neutral mid-slope shadowed mountain body tone (softened value compression on 28 km)
  const shadowMult = clampedIdx === 0 ? 0.88 : clampedIdx === 1 ? 0.84 : 0.81;
  const rawShadow: RgbTuple = {
    r: harmonizedBase.r * shadowMult,
    g: harmonizedBase.g * shadowMult,
    b: harmonizedBase.b * shadowMult,
  };

  // Hue-neutral lower-slope / valley contour shadow step
  const lowerMult = clampedIdx === 0 ? 0.94 : 0.90;
  const rawLowerContourShadow: RgbTuple = {
    r: rawShadow.r * lowerMult,
    g: rawShadow.g * lowerMult,
    b: rawShadow.b * lowerMult,
  };

  // Soft folded valley-hollow shadow tone tucked between branching ridge spines
  const rawDeepCrag: RgbTuple = {
    r: rawShadow.r * 0.85,
    g: rawShadow.g * 0.86,
    b: rawShadow.b * 0.88,
  };

  // Painterly sunlit wash tone: luminous pale warm-white/mist-blue on 28 km, soft warm sage/stone on 14 km & 6 km
  const isFarthest28Km = clampedIdx === 0;
  const rawLit: RgbTuple = isFarthest28Km
    ? {
        r: rawShadow.r * 1.15 + 16,
        g: rawShadow.g * 1.14 + 15,
        b: rawShadow.b * 1.10 + 11,
      }
    : clampedIdx === 1
      ? {
          r: rawShadow.r * 1.24 + 26,
          g: rawShadow.g * 1.23 + 22,
          b: rawShadow.b * 1.14 + 12,
        }
      : {
          r: rawShadow.r * 1.27 + 28,
          g: rawShadow.g * 1.26 + 22,
          b: rawShadow.b * 1.14 + 10,
        };

  // Smooth 8-bit RGB values (NO 5-bit quantization) so painted gradients and washes stay silky
  const shadowTopRgb = clampRgb8Bit(lerpRgb(rawShadow, mountainHazeRgb, hazeRatio));
  const lowerSlopeShadowRgb = clampRgb8Bit(
    lerpRgb(rawLowerContourShadow, mountainHazeRgb, Math.min(0.86, hazeRatio + 0.04))
  );
  const deepCragShadowRgb = clampRgb8Bit(
    lerpRgb(rawDeepCrag, mountainHazeRgb, Math.max(0, hazeRatio - 0.04))
  );
  const litFacetHazeFactor = isFarthest28Km ? 0.94 : clampedIdx === 1 ? 0.86 : 0.80;
  const litFacetRgb = clampRgb8Bit(
    lerpRgb(rawLit, mountainHazeRgb, hazeRatio * litFacetHazeFactor)
  );
  const shadowBottomRgb = clampRgb8Bit(lerpRgb(lowerSlopeShadowRgb, mountainHazeRgb, 0.30));

  // Nested branching ridge-spine core highlight tone (luminous arête glow brighter than the broad outer wash)
  const spineCoreRgb = clampRgb8Bit(
    lerpRgb(
      litFacetRgb,
      {
        r: Math.min(250, mountainHazeRgb.r + 30),
        g: Math.min(248, mountainHazeRgb.g + 26),
        b: Math.min(242, mountainHazeRgb.b + 18),
      },
      isFarthest28Km ? 0.44 : clampedIdx === 1 ? 0.34 : 0.26
    )
  );

  // Keep midFlankFacetRgb between litFacetRgb and shadowTopRgb for backwards-compatible hex accessors
  const midFlankFacetRgb = clampRgb8Bit(
    lerpRgb(litFacetRgb, shadowTopRgb, isFarthest28Km ? 0.42 : 0.36)
  );

  // Tapered curved shadow crease tone on tall sunlit faces (sits softly between litFacetRgb and shadowTopRgb)
  const litCreaseShadowRgb = clampRgb8Bit(lerpRgb(litFacetRgb, shadowTopRgb, 0.56));

  // Faint curved highlight rib tone on tall shadowed faces
  const shadowRibHighlightRgb = clampRgb8Bit(lerpRgb(shadowTopRgb, litFacetRgb, 0.30));

  // Tucked upper-slope canopy pocket / woodland crest shadow tone beneath the 6 km treeline crest
  const canopyPocketShadowRgb = clampRgb8Bit(lerpRgb(shadowTopRgb, deepCragShadowRgb, 0.68));

  // Luminous pale milky atmospheric valley-mist veil between mountain ranges:
  // Lifted toward pale luminous horizon mist so each range floats out of soft valley fog behind the hills in front.
  const luminousMistRgb = clampRgb8Bit(
    lerpRgb(
      mountainHazeRgb,
      {
        r: Math.min(248, Math.round(mountainHazeRgb.r * 0.45 + 236 * 0.55)),
        g: Math.min(249, Math.round(mountainHazeRgb.g * 0.45 + 240 * 0.55)),
        b: Math.min(250, Math.round(mountainHazeRgb.b * 0.45 + 242 * 0.55)),
      },
      clampedIdx === 0 ? 0.54 : clampedIdx === 1 ? 0.44 : 0.34
    )
  );
  const valleyMistUpperRgb = clampRgb8Bit(lerpRgb(shadowTopRgb, luminousMistRgb, 0.68));
  const valleyMistLowerRgb = luminousMistRgb;
  const midMistAlpha = clampedIdx === 0 ? 0.38 : clampedIdx === 1 ? 0.34 : 0.14;
  const bottomMistAlpha = clampedIdx === 0 ? 0.78 : clampedIdx === 1 ? 0.58 : 0.32;
  const valleyMistZeroRgba = `rgba(${luminousMistRgb.r}, ${luminousMistRgb.g}, ${luminousMistRgb.b}, 0)`;
  const valleyMistMidRgba = `rgba(${luminousMistRgb.r}, ${luminousMistRgb.g}, ${luminousMistRgb.b}, ${midMistAlpha})`;
  const valleyMistBottomRgba = `rgba(${luminousMistRgb.r}, ${luminousMistRgb.g}, ${luminousMistRgb.b}, ${bottomMistAlpha})`;

  // Pre-formatted RGBA stops for translucent top-to-bottom fading painterly light washes (zero hard bottom edges)
  const litTopAlpha = clampedIdx === 0 ? 0.48 : clampedIdx === 1 ? 0.42 : 0.34;
  const litMidAlpha = Number((litTopAlpha * 0.52).toFixed(3));
  const litWashTopRgba = `rgba(${litFacetRgb.r}, ${litFacetRgb.g}, ${litFacetRgb.b}, ${litTopAlpha})`;
  const litWashMidRgba = `rgba(${litFacetRgb.r}, ${litFacetRgb.g}, ${litFacetRgb.b}, ${litMidAlpha})`;
  const litWashZeroRgba = `rgba(${litFacetRgb.r}, ${litFacetRgb.g}, ${litFacetRgb.b}, 0)`;

  const spineTopAlpha = clampedIdx === 0 ? 0.58 : clampedIdx === 1 ? 0.46 : 0.36;
  const spineMidAlpha = Number((spineTopAlpha * 0.48).toFixed(3));
  const spineWashTopRgba = `rgba(${spineCoreRgb.r}, ${spineCoreRgb.g}, ${spineCoreRgb.b}, ${spineTopAlpha})`;
  const spineWashMidRgba = `rgba(${spineCoreRgb.r}, ${spineCoreRgb.g}, ${spineCoreRgb.b}, ${spineMidAlpha})`;
  const spineWashZeroRgba = `rgba(${spineCoreRgb.r}, ${spineCoreRgb.g}, ${spineCoreRgb.b}, 0)`;

  const cragTopAlpha = clampedIdx === 0 ? 0.18 : clampedIdx === 1 ? 0.22 : 0.24;
  const cragShadowTopRgba = `rgba(${deepCragShadowRgb.r}, ${deepCragShadowRgb.g}, ${deepCragShadowRgb.b}, ${cragTopAlpha})`;
  const cragShadowZeroRgba = `rgba(${deepCragShadowRgb.r}, ${deepCragShadowRgb.g}, ${deepCragShadowRgb.b}, 0)`;

  const woodlandWashTopRgba = `rgba(${canopyPocketShadowRgb.r}, ${canopyPocketShadowRgb.g}, ${canopyPocketShadowRgb.b}, 0.38)`;
  const woodlandWashZeroRgba = `rgba(${canopyPocketShadowRgb.r}, ${canopyPocketShadowRgb.g}, ${canopyPocketShadowRgb.b}, 0)`;

  const rimHighlightRgb = clampRgb8Bit(
    isFarthest28Km
      ? {
          r: litFacetRgb.r * 1.06 + 7,
          g: litFacetRgb.g * 1.05 + 6,
          b: litFacetRgb.b * 1.04 + 5,
        }
      : {
          r: litFacetRgb.r * 1.14 + 20,
          g: litFacetRgb.g * 1.12 + 18,
          b: litFacetRgb.b * 1.09 + 15,
        }
  );

  // Feathered Summit Snow & High-Peak Striations (smooth 8-bit RGB + translucent vertical gradient stops):
  const rawSnowWarmOffWhite: RgbTuple = { r: 245, g: 243, b: 238 };
  const snowLitHazeT = isFarthest28Km
    ? Math.min(0.58, 0.24 + hazeRatio * 0.38)
    : Math.min(0.50, 0.22 + hazeRatio * 0.32);
  const snowCapRgb = clampRgb8Bit(lerpRgb(rawSnowWarmOffWhite, mountainHazeRgb, snowLitHazeT));

  const coolAlpineSlate: RgbTuple = { r: 168, g: 188, b: 210 };
  const shadowInfusedSnowBase = lerpRgb(coolAlpineSlate, shadowTopRgb, 0.38);
  const snowShadeHazeT = isFarthest28Km
    ? Math.min(0.64, 0.28 + hazeRatio * 0.38)
    : Math.min(0.56, 0.24 + hazeRatio * 0.34);
  const snowShadowRgb = clampRgb8Bit(
    lerpRgb(shadowInfusedSnowBase, mountainHazeRgb, snowShadeHazeT)
  );

  const snowLitTopRgba = `rgba(${snowCapRgb.r}, ${snowCapRgb.g}, ${snowCapRgb.b}, 0.72)`;
  const snowLitMidRgba = `rgba(${snowCapRgb.r}, ${snowCapRgb.g}, ${snowCapRgb.b}, 0.28)`;
  const snowLitBotRgba = `rgba(${snowCapRgb.r}, ${snowCapRgb.g}, ${snowCapRgb.b}, 0.08)`;

  const snowShadeTopRgba = `rgba(${snowShadowRgb.r}, ${snowShadowRgb.g}, ${snowShadowRgb.b}, 0.64)`;
  const snowShadeMidRgba = `rgba(${snowShadowRgb.r}, ${snowShadowRgb.g}, ${snowShadowRgb.b}, 0.24)`;
  const snowShadeBotRgba = `rgba(${snowShadowRgb.r}, ${snowShadowRgb.g}, ${snowShadowRgb.b}, 0.06)`;

  // Richer alpine/valley lake & sea water palette so flat water surfaces contrast clearly
  // against the desaturated slate/sage mountain ranges behind and around them
  const rawWater = lerpRgb(biomeSkyTopRgb, { r: 28, g: 108, b: 174 }, 0.62);
  const waterRgb = quantizeRgb5Bit(lerpRgb(rawWater, horizonRgb, hazeRatio * 0.42));
  const lakeTopRgb = quantizeRgb5Bit(
    lerpRgb(waterRgb, lerpRgb(horizonRgb, { r: 198, g: 228, b: 248 }, 0.45), 0.38)
  );
  const lakeMidRgb = waterRgb;
  const lakeDeepBottomRgb = quantizeRgb5Bit(
    lerpRgb(waterRgb, { r: 18, g: 64, b: 112 }, 0.30)
  );
  const lakeShorelineHighlightRgb = quantizeRgb5Bit(
    lerpRgb(lakeTopRgb, { r: 238, g: 248, b: 255 }, 0.46)
  );

  // Precompute sea backdrop gradient hexes in palette (zero per-frame allocations)
  const farWaterBaseRgb = quantizeRgb5Bit(lerpRgb(rawWater, horizonRgb, FAR_BAND_HAZE_RATIOS[0] * 0.42));
  const nearWaterBaseRgb = quantizeRgb5Bit(lerpRgb(rawWater, horizonRgb, FAR_BAND_HAZE_RATIOS[2] * 0.42));
  const seaHorizonTopRgb = quantizeRgb5Bit(lerpRgb(farWaterBaseRgb, horizonRgb, 0.34));
  const seaMidRgb = quantizeRgb5Bit(lerpRgb(farWaterBaseRgb, nearWaterBaseRgb, 0.52));
  const seaDeepBottomRgb = quantizeRgb5Bit(lerpRgb(nearWaterBaseRgb, { r: 22, g: 64, b: 102 }, 0.24));
  const seaShimmerHighlightRgb = quantizeRgb5Bit(
    lerpRgb(horizonRgb, { r: 245, g: 250, b: 255 }, 0.35)
  );

  return {
    shadowTopHex: rgbToHex(shadowTopRgb.r, shadowTopRgb.g, shadowTopRgb.b),
    lowerSlopeShadowHex: rgbToHex(
      lowerSlopeShadowRgb.r,
      lowerSlopeShadowRgb.g,
      lowerSlopeShadowRgb.b
    ),
    shadowBottomHex: rgbToHex(shadowBottomRgb.r, shadowBottomRgb.g, shadowBottomRgb.b),
    litFacetHex: rgbToHex(litFacetRgb.r, litFacetRgb.g, litFacetRgb.b),
    midFlankFacetHex: rgbToHex(midFlankFacetRgb.r, midFlankFacetRgb.g, midFlankFacetRgb.b),
    deepCragShadowHex: rgbToHex(
      deepCragShadowRgb.r,
      deepCragShadowRgb.g,
      deepCragShadowRgb.b
    ),
    litCreaseShadowHex: rgbToHex(
      litCreaseShadowRgb.r,
      litCreaseShadowRgb.g,
      litCreaseShadowRgb.b
    ),
    shadowRibHighlightHex: rgbToHex(
      shadowRibHighlightRgb.r,
      shadowRibHighlightRgb.g,
      shadowRibHighlightRgb.b
    ),
    canopyPocketShadowHex: rgbToHex(
      canopyPocketShadowRgb.r,
      canopyPocketShadowRgb.g,
      canopyPocketShadowRgb.b
    ),
    valleyMistUpperHex: rgbToHex(
      valleyMistUpperRgb.r,
      valleyMistUpperRgb.g,
      valleyMistUpperRgb.b
    ),
    valleyMistLowerHex: rgbToHex(
      valleyMistLowerRgb.r,
      valleyMistLowerRgb.g,
      valleyMistLowerRgb.b
    ),
    valleyMistZeroRgba,
    valleyMistMidRgba,
    valleyMistBottomRgba,
    litWashTopRgba,
    litWashMidRgba,
    litWashZeroRgba,
    spineWashTopRgba,
    spineWashMidRgba,
    spineWashZeroRgba,
    cragShadowTopRgba,
    cragShadowZeroRgba,
    woodlandWashTopRgba,
    woodlandWashZeroRgba,
    snowLitTopRgba,
    snowLitMidRgba,
    snowLitBotRgba,
    snowShadeTopRgba,
    snowShadeMidRgba,
    snowShadeBotRgba,
    rimHighlightHex: rgbToHex(rimHighlightRgb.r, rimHighlightRgb.g, rimHighlightRgb.b),
    snowCapHex: rgbToHex(snowCapRgb.r, snowCapRgb.g, snowCapRgb.b),
    snowShadowHex: rgbToHex(snowShadowRgb.r, snowShadowRgb.g, snowShadowRgb.b),
    waterHex: rgbToHex(waterRgb.r, waterRgb.g, waterRgb.b),
    lakeTopHex: rgbToHex(lakeTopRgb.r, lakeTopRgb.g, lakeTopRgb.b),
    lakeMidHex: rgbToHex(lakeMidRgb.r, lakeMidRgb.g, lakeMidRgb.b),
    lakeDeepBottomHex: rgbToHex(
      lakeDeepBottomRgb.r,
      lakeDeepBottomRgb.g,
      lakeDeepBottomRgb.b
    ),
    lakeShorelineHighlightHex: rgbToHex(
      lakeShorelineHighlightRgb.r,
      lakeShorelineHighlightRgb.g,
      lakeShorelineHighlightRgb.b
    ),
    seaHorizonTopHex: rgbToHex(seaHorizonTopRgb.r, seaHorizonTopRgb.g, seaHorizonTopRgb.b),
    seaMidHex: rgbToHex(seaMidRgb.r, seaMidRgb.g, seaMidRgb.b),
    seaDeepBottomHex: rgbToHex(seaDeepBottomRgb.r, seaDeepBottomRgb.g, seaDeepBottomRgb.b),
    seaShimmerHighlightHex: rgbToHex(
      seaShimmerHighlightRgb.r,
      seaShimmerHighlightRgb.g,
      seaShimmerHighlightRgb.b
    ),
    mountainHazeRgb,
    shadowTopRgb,
    litFacetRgb,
  };
}

/**
 * Lightweight 2-color helper for precomputing smooth 8-bit `colorStopTopHexes` and `colorStopLowerHexes`
 * at each world-space color stop without running the full `buildBandPolygonPalette`.
 */
function computeColorStopShadowHexes(
  satelliteRgb: RgbTuple,
  biomeMountainBase: RgbTuple,
  mountainHazeRgb: RgbTuple,
  hazeRatio: number,
  clampedBandIdx: number
): { shadowTopHex: string; lowerSlopeShadowHex: string } {
  const neutralizedSat = neutralizeSatelliteLandBlueCast(satelliteRgb);
  const satLuma =
    0.299 * neutralizedSat.r + 0.587 * neutralizedSat.g + 0.114 * neutralizedSat.b;
  const boostedR = clampByte(satLuma + (neutralizedSat.r - satLuma) * 1.12);
  const boostedG = clampByte(satLuma + (neutralizedSat.g - satLuma) * 1.12);
  const boostedB = clampByte(satLuma + (neutralizedSat.b - satLuma) * 1.12);

  const rawHarmonized: RgbTuple = {
    r: boostedR * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.r * BIOME_PALETTE_WEIGHT,
    g: boostedG * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.g * BIOME_PALETTE_WEIGHT,
    b: boostedB * SATELLITE_PALETTE_WEIGHT + biomeMountainBase.b * BIOME_PALETTE_WEIGHT,
  };
  const harmonizedBase = applyAtmosphericTierTint(rawHarmonized, clampedBandIdx);

  const shadowMult = clampedBandIdx === 0 ? 0.88 : clampedBandIdx === 1 ? 0.84 : 0.81;
  const rawShadow: RgbTuple = {
    r: harmonizedBase.r * shadowMult,
    g: harmonizedBase.g * shadowMult,
    b: harmonizedBase.b * shadowMult,
  };
  const lowerMult = clampedBandIdx === 0 ? 0.94 : 0.90;
  const rawLowerContourShadow: RgbTuple = {
    r: rawShadow.r * lowerMult,
    g: rawShadow.g * lowerMult,
    b: rawShadow.b * lowerMult,
  };

  const shadowTopRgb = clampRgb8Bit(lerpRgb(rawShadow, mountainHazeRgb, hazeRatio));
  const lowerSlopeShadowRgb = clampRgb8Bit(
    lerpRgb(rawLowerContourShadow, mountainHazeRgb, Math.min(0.86, hazeRatio + 0.04))
  );

  return {
    shadowTopHex: rgbToHex(shadowTopRgb.r, shadowTopRgb.g, shadowTopRgb.b),
    lowerSlopeShadowHex: rgbToHex(
      lowerSlopeShadowRgb.r,
      lowerSlopeShadowRgb.g,
      lowerSlopeShadowRgb.b
    ),
  };
}

export interface InterpolatedBandSample {
  elevationM: number;
  slopeDeltaM: number;
  rawRgb: RgbTuple;
  isWater: boolean;
}

/**
 * Smooth Catmull-Rom spline scalar interpolation (tension 0.5) that subdivides each 250m
 * elevation span into a true continuous curve without straight chords or sharp triangle corners.
 */
function catmullRomElev(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  const v =
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  const minLocal = Math.min(p1, p2);
  const maxLocal = Math.max(p1, p2);
  const margin = (maxLocal - minLocal) * 0.12;
  return Math.max(minLocal - margin, Math.min(maxLocal + margin, v));
}

/**
 * Soft-knee asymptotic vertical ceiling compression curve:
 * - Pure 1:1 linear height up to 45% of available sky height (`SOFT_CEILING_KNEE_RATIO = 0.45`)
 *   so low and medium hills keep their exact natural height.
 * - Smooth, wide-scale `Math.tanh` roll-off above 45% capped at 76% of available sky height
 *   (`SOFT_CEILING_CAP_RATIO = 0.76`) using `rollOffSpanPx = headRoom * 2.35` so massive
 *   2,000m–3,800m Alpine massifs retain sharp summit-to-col contrast instead of saturating into flat plateaus.
 */
export function compressRidgeHeightPx(
  rawHeightPx: number,
  availableSkyHeightPx: number = DEFAULT_AVAILABLE_SKY_PX
): number {
  if (!Number.isFinite(rawHeightPx) || rawHeightPx <= 0) {
    return rawHeightPx;
  }
  const skyH = Math.max(80, availableSkyHeightPx);
  const kneePx = skyH * SOFT_CEILING_KNEE_RATIO;
  const maxCapPx = skyH * SOFT_CEILING_CAP_RATIO;
  if (rawHeightPx <= kneePx) {
    return rawHeightPx;
  }
  const headRoom = Math.max(1, maxCapPx - kneePx);
  const rollOffSpanPx = headRoom * 2.35;
  return kneePx + headRoom * Math.tanh((rawHeightPx - kneePx) / rollOffSpanPx);
}

/**
 * Relief-adaptive massif sculpting:
 * - Keeps low rolling hills (`reliefAboveBaseM <= 500m`) smoothly curved.
 * - When a ridge section rises high (`reliefAboveBaseM > 500m`), blends in subtle, deterministic
 *   secondary shoulder peaks and gentle rocky ridge notches so massive peaks read as multi-crested
 *   mountain massifs instead of giant smooth volcano cones.
 */
function computeHighReliefMassifSculptOffsetM(
  exactIdx: number,
  slopeDeltaM: number,
  reliefAboveBaseM: number,
  enableAlpineBase: boolean
): number {
  const absSlope = Math.abs(slopeDeltaM);
  let baseAlpineOffset = 0;
  if (enableAlpineBase && absSlope >= 22) {
    const wave =
      Math.sin(exactIdx * Math.PI * 1.5) * 0.65 +
      Math.cos(exactIdx * Math.PI * 0.75 + 0.8) * 0.35;
    const strength = Math.min(7, (absSlope - 22) * 0.12);
    baseAlpineOffset = wave * strength;
  }

  if (reliefAboveBaseM <= 500) {
    return baseAlpineOffset;
  }

  // High-relief prominence factor in [0..1] as elevation above band baseline rises from 500m to 1400m+
  const highReliefFactor = Math.min(1, (reliefAboveBaseM - 500) / 900);
  // Multi-crested secondary shoulder harmonics + gentle rocky ridge notches (continuous in exactIdx)
  const primaryShoulder = Math.sin(exactIdx * Math.PI * 1.15 + 0.35) * 22;
  const secondaryCrest = Math.cos(exactIdx * Math.PI * 2.1 - 0.6) * 11;
  const rockyColNotch =
    -Math.pow(Math.max(0, Math.sin(exactIdx * Math.PI * 1.65 + 1.1)), 2) * 16;
  const slopeMod = 0.65 + 0.35 * Math.min(1, absSlope / 60);

  return (
    baseAlpineOffset +
    (primaryShoulder + secondaryCrest + rockyColNotch) * highReliefFactor * slopeMod
  );
}

/**
 * Deterministic integer hash in `[0..31]` for a fixed world vertex index and salt.
 */
function deterministicWorldHash5Bit(worldVertexIdx: number, salt: number): number {
  return ((Math.imul(worldVertexIdx ^ salt, 1664525) + 1013904223) >>> 27) & 31;
}

/**
 * Smoothly interpolates a single band at a continuous world course distance `worldDistanceM`
 * using `idx = (worldDistanceM - startOffsetM) / sampleStepM`, with Catmull-Rom curve subdivision,
 * relief-adaptive multi-crested massif sculpting on tall peaks (>500m above `referenceElevM`),
 * and outer ~2 km mirroring if `worldDistanceM` ever reaches beyond the ±25 km wings.
 * Preserves elevated inland lake water levels (`lake.elevM`) as well as `0m` sea level,
 * and prevents water colors from bleeding into shoreline `rawRgb`.
 */
export function sampleFarTerrainBandAtDistance(
  band: FarTerrainBand,
  sampleStepM: number,
  worldDistanceM: number,
  enableCragDetail: boolean = false,
  startOffsetM: number = 0,
  _fixedWorldVertexIndex?: number,
  referenceElevM?: number
): InterpolatedBandSample {
  const n = band.elevationsM.length;
  if (n === 0) {
    return {
      elevationM: 0,
      slopeDeltaM: 0,
      rawRgb: { r: 110, g: 130, b: 145 },
      isWater: false,
    };
  }
  if (n === 1) {
    const e0 = Number.isFinite(band.elevationsM[0]) ? band.elevationsM[0] : 0;
    return {
      elevationM: e0,
      slopeDeltaM: 0,
      rawRgb: parseHexRgb(band.colors[0] || '#6e8291'),
      isWater: Boolean(band.isWater[0]),
    };
  }

  const step = Math.max(1, sampleStepM || 250);
  const rawIdx = (worldDistanceM - startOffsetM) / step;
  const mirrorSpanSamples = Math.max(2, Math.round(EDGE_MIRROR_SPAN_M / step));
  const exactIdx = resolveMirroredSampleIndex(rawIdx, n, mirrorSpanSamples);

  const i1 = Math.min(n - 1, Math.floor(exactIdx));
  const i2 = Math.min(n - 1, i1 + 1);
  const i0 = Math.max(0, i1 - 1);
  const i3 = Math.min(n - 1, i2 + 1);
  const frac = exactIdx - i1;

  const w1 = Boolean(band.isWater[i1]);
  const w2 = Boolean(band.isWater[i2]);
  const hasExplicitRefElev =
    typeof referenceElevM === 'number' && Number.isFinite(referenceElevM);
  const isShorelineTransition = w1 !== w2;
  const isWater = isShorelineTransition
    ? (w1 && frac <= 0.08) || (w2 && frac >= 0.92)
    : frac < 0.5
      ? w1
      : w2;

  const sampleElevAt = (idx: number, fallback: number): number => {
    const val = band.elevationsM[idx];
    if (!Number.isFinite(val)) return fallback;
    if (band.isWater[idx]) {
      // Sea samples (<= 20m) lock to 0m; elevated inland lake samples keep their lake.elevM
      return val <= SEA_MAX_ELEVATION_M ? 0 : val;
    }
    return val;
  };

  const e1Raw = sampleElevAt(i1, 0);
  const e2Raw = sampleElevAt(i2, e1Raw);
  const e0 =
    band.isWater[i0] && !isWater
      ? hasExplicitRefElev
        ? sampleElevAt(i0, e1Raw)
        : e1Raw
      : sampleElevAt(i0, e1Raw);
  const e1 = e1Raw;
  const e2 = e2Raw;
  const e3 =
    band.isWater[i3] && !isWater
      ? hasExplicitRefElev
        ? sampleElevAt(i3, e2Raw)
        : e2Raw
      : sampleElevAt(i3, e2Raw);

  const slope0 = e1 - e0;
  const slope1 = e2 - e1;
  const slopeDeltaM = isWater || isShorelineTransition ? 0 : slope0 + (slope1 - slope0) * frac;

  let elevationM: number;
  if (isWater) {
    elevationM = w1 && w2 ? e1Raw + (e2Raw - e1Raw) * frac : w1 ? e1Raw : e2Raw;
  } else if (isShorelineTransition) {
    // Smooth cosine shoreline ramp all the way from the land sample down to waterElev (0m for sea, lake.elevM for lakes)
    const waterElev = w1 ? Math.max(0, e1Raw) : Math.max(0, e2Raw);
    const landElev = w1 ? Math.max(waterElev, e2Raw) : Math.max(waterElev, e1Raw);
    const landFrac = w1 ? frac : 1 - frac;
    const shoreCosine = 0.5 - 0.5 * Math.cos(Math.PI * clampUnit(landFrac));
    elevationM = waterElev + (landElev - waterElev) * shoreCosine;
  } else {
    const smoothElev = catmullRomElev(e0, e1, e2, e3, frac);
    const reliefAboveBaseM = hasExplicitRefElev
      ? Math.max(0, smoothElev - referenceElevM)
      : 0;
    const massifOffset =
      enableCragDetail || hasExplicitRefElev
        ? computeHighReliefMassifSculptOffsetM(
            exactIdx,
            slopeDeltaM,
            reliefAboveBaseM,
            enableCragDetail
          )
        : 0;
    elevationM = Math.max(0, smoothElev + massifOffset);
  }

  // Strictly avoid blending a water sample's color into a land shoreline sample
  const c1Raw = parseHexRgb(band.colors[i1] || '#6e8291');
  const c2Raw = parseHexRgb(band.colors[i2] || '#6e8291');
  const c1 = w1 && !w2 ? c2Raw : c1Raw;
  const c2 = w2 && !w1 ? c1Raw : c2Raw;
  const rawRgb: RgbTuple = {
    r: c1.r + (c2.r - c1.r) * frac,
    g: c1.g + (c2.g - c1.g) * frac,
    b: c1.b + (c2.b - c1.b) * frac,
  };

  return {
    elevationM,
    slopeDeltaM,
    rawRgb,
    isWater,
  };
}

/**
 * Legacy helper retained for unit test compatibility: stylizes a slice color using the cohesive
 * 30% satellite + 70% biome palette and atmospheric perspective.
 */
export function stylizeRidgeSliceColor(params: {
  rawRgb: RgbTuple;
  slopeDeltaM: number;
  horizonRgb: RgbTuple;
  hazeRatio: number;
  toneBias?: 'crest' | 'upper' | 'body' | 'deepShadow' | 'snow';
  biomeTheme?: RouteTheme | SceneryBiomeId | string;
}): RgbTuple {
  const { rawRgb, slopeDeltaM, horizonRgb, hazeRatio, toneBias = 'body', biomeTheme } = params;
  const bandIndex = hazeRatio >= 0.35 ? 0 : hazeRatio >= 0.20 ? 1 : 2;
  const pal = buildBandPolygonPalette({
    regionalSatelliteRgb: rawRgb,
    biomeTheme,
    skyHorizonColorHex: rgbToHex(horizonRgb.r, horizonRgb.g, horizonRgb.b),
    bandIndex,
  });

  if (toneBias === 'snow') {
    return parseHexRgb(pal.snowCapHex);
  }
  if (toneBias === 'crest') {
    return parseHexRgb(pal.rimHighlightHex);
  }
  if (slopeDeltaM > 4 || toneBias === 'upper') {
    return pal.litFacetRgb;
  }
  return pal.shadowTopRgb;
}

/**
 * Computes the logical offscreen Y coordinate of a ridge vertex using a constant vertical
 * elevation scale factor per band and soft-knee asymptotic ceiling compression (`compressRidgeHeightPx`)
 * so low/medium hills keep their exact natural height while massive 2,000m+ peaks taper gracefully
 * beneath the top HUD bar with open sky breathing room.
 */
export function computeRidgeScreenY(params: {
  sampleElevM: number;
  riderElevM: number;
  bandHorizonY: number;
  bandIndex: number;
  offscreenHeight: number;
  isWater?: boolean;
}): number {
  const { sampleElevM, riderElevM, bandHorizonY, bandIndex, offscreenHeight, isWater } = params;
  const clampedBandIdx = Math.max(0, Math.min(2, bandIndex));
  const baseOffset = FAR_BAND_BASE_OFFSET_PX[clampedBandIdx];

  if (isWater) {
    return Math.round(Math.max(4, Math.min(offscreenHeight - 2, bandHorizonY + baseOffset)));
  }

  const relElev = sampleElevM - riderElevM;
  const perspectiveScale = FAR_BAND_PERSPECTIVE_SCALE[clampedBandIdx];
  const effectiveRelElev = relElev + 16;
  const rawDeltaPx = effectiveRelElev * VERTICAL_EXAGGERATION * perspectiveScale;
  const availableSkyH = Math.max(80, bandHorizonY + baseOffset);
  const compressedDeltaPx = compressRidgeHeightPx(rawDeltaPx, availableSkyH);

  const rawY = bandHorizonY + baseOffset - compressedDeltaPx;
  const minCeilingY = Math.max(12, Math.round(availableSkyH * (1 - SOFT_CEILING_CAP_RATIO)));
  return Math.round(Math.max(minCeilingY, Math.min(offscreenHeight + 4, rawY)));
}

function buildPolygonFromPoints(
  pts: ReadonlyArray<{ worldX: number; relY: number }>
): PrecomputedPolygon {
  let minWX = Infinity;
  let maxWX = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].worldX < minWX) minWX = pts[i].worldX;
    if (pts[i].worldX > maxWX) maxWX = pts[i].worldX;
  }
  return {
    minWorldX: minWX,
    maxWorldX: maxWX,
    points: pts,
  };
}

/**
 * Builds a thin, tapered, gently curved 6-vertex geological crease or rib polygon starting at
 * `(anchorWX, anchorRY)` and sweeping downward along a 40°–55° slope arc that curves slightly
 * outward/flatter as it descends toward the valley floor.
 * All coordinates are exact integer logical pixels (`Math.round`) in world space.
 */
function buildCurvedTaperedSlopeCreasePolygon(params: {
  anchorWX: number;
  anchorRY: number;
  lengthPx: number;
  seedIdx: number;
  salt: number;
  directionX: 1 | -1;
}): PrecomputedPolygon {
  const { anchorWX, anchorRY, lengthPx, seedIdx, salt, directionX } = params;
  const h = deterministicWorldHash5Bit(seedIdx, salt);
  // Natural 40° to 55° initial slope angle
  const angleDeg = 40 + (h % 16);
  const angleRad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);

  // Curve flares slightly outward/flatter toward the bottom tip (+18% horizontal flare)
  const totalDx = Math.round(cosA * lengthPx * 1.16 * directionX);
  const totalDy = Math.max(6, Math.round(sinA * lengthPx * 0.94));
  const topWidthPx = lengthPx >= 24 ? 2 : 1;

  // 4-point upper curve (flaring outward as t goes 0 -> 1: xFrac = t^0.84, yFrac = t^1.12)
  const x33 = Math.round(totalDx * Math.pow(0.35, 0.84));
  const y33 = Math.round(totalDy * Math.pow(0.35, 1.12));
  const x68 = Math.round(totalDx * Math.pow(0.70, 0.84));
  const y68 = Math.round(totalDy * Math.pow(0.70, 1.12));

  const p0 = {
    worldX: Math.round(anchorWX),
    relY: Math.round(anchorRY),
  };
  const p1 = {
    worldX: Math.round(anchorWX + (x33 + topWidthPx) * directionX),
    relY: Math.round(anchorRY + y33),
  };
  const p2 = {
    worldX: Math.round(anchorWX + (x68 + 1) * directionX),
    relY: Math.round(anchorRY + y68),
  };
  // Tapered bottom tip
  const p3 = {
    worldX: Math.round(anchorWX + totalDx),
    relY: Math.round(anchorRY + totalDy),
  };
  // Curved lower belly returning to p0
  const p4 = {
    worldX: Math.round(anchorWX + x68 * directionX),
    relY: Math.round(anchorRY + y68 + 1),
  };
  const p5 = {
    worldX: Math.round(anchorWX + x33 * directionX),
    relY: Math.round(anchorRY + y33 + 1),
  };

  return buildPolygonFromPoints([p0, p1, p2, p3, p4, p5]);
}

/**
 * Precomputes all world-space ridge vertices (from 5-tap Gaussian pre-smoothed elevations
 * and Catmull-Rom curve subdivision), organic curved 4–5 point diagonal sunlit facets,
 * curved slope-aligned ridge creases/gullies (`6 km` & `14 km`), tucked crest canopy pockets (`6 km`),
 * 2-tone snow/rock summit accents, 1px sunlit rim segments, and undulating lower-slope
 * 2-tone contour lines ONCE for `(farTerrain, activeTheme)` and caches them in a `WeakMap`.
 */
export function getOrBuildPrecomputedFarBands(
  farTerrain: FarTerrainProfile,
  activeTheme?: RouteTheme | SceneryBiomeId | string
): PrecomputedBand[] {
  let byTheme = precomputedGeometryCache.get(farTerrain);
  if (!byTheme) {
    byTheme = new Map<string, PrecomputedBand[]>();
    precomputedGeometryCache.set(farTerrain, byTheme);
  }
  const presetId = resolveActiveSceneryPreset(activeTheme).id;
  const cached = byTheme.get(presetId);
  if (cached) return cached;

  const distantBands = selectDistantFarBands(farTerrain.bands);
  const sampleStepM = Math.max(50, farTerrain.sampleStepM || 250);
  const startOffsetM =
    typeof farTerrain.startOffsetM === 'number' && Number.isFinite(farTerrain.startOffsetM)
      ? farTerrain.startOffsetM
      : 0;

  // Enable subtle smooth shoulder undulations ONLY on alpine peaks; all other biomes
  // render pure smooth Catmull-Rom curves with zero high-frequency crag jitter
  const isAlpineBiome = presetId === 'alpine' || presetId === 'alpine-foothills';

  const precomputed: PrecomputedBand[] = [];

  for (let bIdx = 0; bIdx < distantBands.length; bIdx++) {
    const rawBand = distantBands[bIdx];
    if (!rawBand || !Array.isArray(rawBand.elevationsM) || rawBand.elevationsM.length === 0) {
      continue;
    }

    const rateIdx = Math.min(2, bIdx);
    // Requirement 1: Run `despeckleAndTaperCoastalBand` BEFORE `preSmoothBandElevations`
    // so tiny 1–2 sample ponds converted back to land get properly smoothed alongside adjacent land,
    // while contiguous sea stretches (0m) and qualifying inland lakes (lake.elevM) remain strictly locked.
    const {
      band: taperedBand,
      coastalTaperFactors,
      hasAnyWater,
      hasContiguousSea,
      rawWaterMask,
      detectedLakes,
    } = despeckleAndTaperCoastalBand(rawBand, rateIdx, sampleStepM, startOffsetM);
    const smoothedBand = preSmoothBandElevations(taperedBand, rateIdx);
    const band = preSmoothBandLandColors(smoothedBand, rawWaterMask);

    const scrollRate = FAR_BAND_SCROLL_RATES[rateIdx];
    const hazeRatio = FAR_BAND_HAZE_RATIOS[rateIdx];
    const perspectiveScale = FAR_BAND_PERSPECTIVE_SCALE[rateIdx];
    const baseOffsetPx = FAR_BAND_BASE_OFFSET_PX[rateIdx];
    const metersPerLogicalPx = FAR_BAND_METERS_PER_LOGICAL_PX[rateIdx];

    // Compute ONE stable regional satellite tint across the entire profile band (excluding all water samples)
    const { avgRgb: regionalSatelliteRgb } = computeWindowRegionalSatelliteTint(
      band,
      sampleStepM,
      undefined,
      undefined,
      startOffsetM,
      rawWaterMask
    );

    // Choose a robust valley baseline (12th-percentile non-water elevation, or 0m sea level ONLY when
    // a genuine contiguous Sea stretch exists on this band) and measure the 98th-percentile relief span (`p98ReliefM`)
    const sortedNonWaterElevs: number[] = [];
    for (let i = 0; i < band.elevationsM.length; i++) {
      const e = band.elevationsM[i];
      if (Number.isFinite(e) && !band.isWater[i]) {
        sortedNonWaterElevs.push(e);
      }
    }
    sortedNonWaterElevs.sort((a, b) => a - b);

    let referenceElevM = 0;
    let p98ReliefM = 0;
    if (sortedNonWaterElevs.length > 0) {
      const p12Idx = Math.min(
        sortedNonWaterElevs.length - 1,
        Math.floor(sortedNonWaterElevs.length * 0.12)
      );
      const p98Idx = Math.min(
        sortedNonWaterElevs.length - 1,
        Math.floor(sortedNonWaterElevs.length * 0.98)
      );
      if (hasContiguousSea) {
        referenceElevM = 0;
      } else {
        referenceElevM = sortedNonWaterElevs[p12Idx];
        for (let lIdx = 0; lIdx < detectedLakes.length; lIdx++) {
          if (detectedLakes[lIdx].elevM < referenceElevM) {
            referenceElevM = detectedLakes[lIdx].elevM;
          }
        }
      }
      p98ReliefM = Math.max(0, sortedNonWaterElevs[p98Idx] - referenceElevM);
    }

    // Band-adaptive relief scale:
    // Routes with <= 1,150m of relief (rolling hills, foothills, Colorado Front Range) stay at 1.0x.
    // Extreme-relief Alpine routes (> 1,150m up to 3,200m+ relief) compress smoothly so
    // peaks between 2,000m and 3,600m preserve sharp summit-to-col contrast beneath the ceiling cap.
    const targetMaxReliefM =
      p98ReliefM > 1150 ? 1150 + Math.pow(p98ReliefM - 1150, 0.78) * 2.85 : p98ReliefM;
    const bandReliefScale =
      p98ReliefM > 1150 ? Math.max(0.45, Math.min(1.0, targetMaxReliefM / p98ReliefM)) : 1.0;

    // Cover the entire sampled span plus 6 km mirrored padding on each side in fixed world steps
    const sampleCount = band.elevationsM.length;
    const totalBandSpanM = Math.max(sampleStepM, (sampleCount - 1) * sampleStepM);
    const extraMirrorPadM = 6000;
    const worldOriginDistM = startOffsetM - extraMirrorPadM;
    const worldMaxDistM = startOffsetM + totalBandSpanM + extraMirrorPadM;
    const worldStepM = PRECOMPUTED_VERTEX_STEP_PX * metersPerLogicalPx;
    const totalVertices = Math.max(4, Math.ceil((worldMaxDistM - worldOriginDistM) / worldStepM) + 1);
    const mirrorSpanSamples = Math.max(2, Math.round(EDGE_MIRROR_SPAN_M / sampleStepM));

    // First compute continuous floating-point Y coordinates along the Catmull-Rom curve
    // with band-adaptive relief scaling, soft-knee vertical ceiling compression, and smooth coastal pedestal tapering
    const rawSamples = new Array<InterpolatedBandSample>(totalVertices);
    const floatRelY = new Array<number>(totalVertices);
    const vertexTaperFactors = new Array<number>(totalVertices);
    const availableBandSkyPx = DEFAULT_AVAILABLE_SKY_PX + Math.max(0, baseOffsetPx);

    // Exact band elevation projection for inland lake surfaces, clamped safely below the upper sky
    const maxSafeLakeDeltaPx = Math.round(availableBandSkyPx * 0.52);
    const projectLakeElevToRelY = (lakeElevM: number): number => {
      const rawRelElev = Math.max(0, lakeElevM - referenceElevM);
      const effectiveRelElev = rawRelElev * bandReliefScale;
      const rawDeltaPx = effectiveRelElev * VERTICAL_EXAGGERATION * perspectiveScale;
      const compressedDeltaPx = compressRidgeHeightPx(rawDeltaPx, availableBandSkyPx);
      return Math.round(baseOffsetPx - Math.min(maxSafeLakeDeltaPx, compressedDeltaPx));
    };

    // Precompute bounded Inland Lake Spans (`6 km` and `14 km` bands) in fixed world coordinates
    const lakeSpans: LakeSpan[] = [];
    for (let lIdx = 0; lIdx < detectedLakes.length; lIdx++) {
      const det = detectedLakes[lIdx];
      const startWorldX = Math.round((det.startDistM - worldOriginDistM) / metersPerLogicalPx);
      const endWorldX = Math.max(
        startWorldX + PRECOMPUTED_VERTEX_STEP_PX * 4,
        Math.round((det.endDistM - worldOriginDistM) / metersPerLogicalPx)
      );
      const rawStartWorldX = Math.round((det.rawStartDistM - worldOriginDistM) / metersPerLogicalPx);
      const rawEndWorldX = Math.max(
        rawStartWorldX + PRECOMPUTED_VERTEX_STEP_PX * 2,
        Math.round((det.rawEndDistM - worldOriginDistM) / metersPerLogicalPx)
      );
      const lakeRelY = projectLakeElevToRelY(det.elevM);

      // Precompute 2–4 sparse horizontal 1px world-locked shimmer dashes snapped to integer pixels
      const openSpanPx = Math.max(24, rawEndWorldX - rawStartWorldX);
      const dashCount = openSpanPx >= 140 ? 4 : openSpanPx >= 85 ? 3 : 2;
      const depthFracs: ReadonlyArray<number> = [0.22, 0.42, 0.58, 0.32];
      const shimmerDashes: PrecomputedLakeShimmerDash[] = [];
      for (let d = 0; d < dashCount; d++) {
        const hShimmer = deterministicWorldHash5Bit(det.startSampleIdx + d * 11, 0x6c4 + rateIdx * 31);
        const slotFrac = (d + 0.65) / (dashCount + 0.3);
        const jitterFrac = ((hShimmer & 7) - 3.5) * 0.03;
        const u = Math.max(0.14, Math.min(0.84, slotFrac + jitterFrac));
        const widthPx = Math.max(
          8,
          Math.min(24, Math.round(10 + (hShimmer >> 2) * 1.5))
        );
        const worldX = Math.round(rawStartWorldX + openSpanPx * u - widthPx * 0.5);
        shimmerDashes.push({
          worldX,
          widthPx,
          depthFrac: depthFracs[d % depthFracs.length],
        });
      }

      lakeSpans.push({
        startDistM: det.startDistM,
        endDistM: det.endDistM,
        elevM: det.elevM,
        rawStartDistM: det.rawStartDistM,
        rawEndDistM: det.rawEndDistM,
        startWorldX,
        endWorldX,
        relY: lakeRelY,
        shimmerDashes,
      });
    }

    for (let k = 0; k < totalVertices; k++) {
      const distM = worldOriginDistM + k * worldStepM;
      const sample = sampleFarTerrainBandAtDistance(
        band,
        sampleStepM,
        distM,
        isAlpineBiome,
        startOffsetM,
        k,
        referenceElevM
      );
      rawSamples[k] = sample;

      // Interpolate coastal taper factor [0 at water edge .. 1 inland] so the +14m inland pedestal
      // tapers smoothly to 0m at the shoreline (never a vertical pedestal step next to sea or lake water)
      let vertexCoastalTaper = 1;
      if (hasAnyWater && sampleCount > 0) {
        const rawIdx = (distM - startOffsetM) / sampleStepM;
        const exactIdx = resolveMirroredSampleIndex(rawIdx, sampleCount, mirrorSpanSamples);
        const idx0 = Math.min(sampleCount - 1, Math.floor(exactIdx));
        const idx1 = Math.min(sampleCount - 1, idx0 + 1);
        const f = exactIdx - idx0;
        const t0 = coastalTaperFactors[idx0] ?? 1;
        const t1 = coastalTaperFactors[idx1] ?? t0;
        vertexCoastalTaper = t0 + (t1 - t0) * f;
      }
      vertexTaperFactors[k] = vertexCoastalTaper;

      if (sample.isWater) {
        if (sample.elevationM <= SEA_MAX_ELEVATION_M && hasContiguousSea) {
          floatRelY[k] = baseOffsetPx;
        } else {
          floatRelY[k] = projectLakeElevToRelY(sample.elevationM);
        }
      } else {
        const rawRelElev = Math.max(0, sample.elevationM - referenceElevM);
        const effectiveRelElev = rawRelElev * bandReliefScale + 14 * vertexCoastalTaper;
        const rawDeltaPx = effectiveRelElev * VERTICAL_EXAGGERATION * perspectiveScale;
        const compressedDeltaPx = compressRidgeHeightPx(rawDeltaPx, availableBandSkyPx);
        floatRelY[k] = baseOffsetPx - compressedDeltaPx;
      }
    }

    // Apply relief-adaptive sub-pixel corner polishing on non-water vertices:
    // Low foothills stay silky-smooth [0.20, 0.60, 0.20], while high mountain massifs (>500m above band base)
    // progressively retain crisp secondary shoulder peaks and gentle rocky ridge notches
    const vertices: PrecomputedWorldVertex[] = new Array<PrecomputedWorldVertex>(totalVertices);
    const woodlandSwellFactors = new Array<number>(totalVertices).fill(0);
    let bandMinRelTopY = Infinity;

    for (let k = 0; k < totalVertices; k++) {
      const worldX = k * PRECOMPUTED_VERTEX_STEP_PX;
      const distM = worldOriginDistM + k * worldStepM;
      const sample = rawSamples[k];
      const isSeaWater =
        sample.isWater && sample.elevationM <= SEA_MAX_ELEVATION_M && hasContiguousSea;

      let relY: number;
      if (sample.isWater) {
        relY = Math.round(floatRelY[k]);
      } else {
        const prevY =
          k > 0 && (hasAnyWater || !rawSamples[k - 1].isWater) ? floatRelY[k - 1] : floatRelY[k];
        const nextY =
          k + 1 < totalVertices && (hasAnyWater || !rawSamples[k + 1].isWater)
            ? floatRelY[k + 1]
            : floatRelY[k];
        const reliefAboveBaseM = Math.max(0, sample.elevationM - referenceElevM);
        const highReliefFactor = clampUnit((reliefAboveBaseM - 500) / 900);
        const neighborWeight = 0.20 - highReliefFactor * 0.14; // 0.20 on foothills -> 0.06 on tall massifs
        const centerWeight = 1 - neighborWeight * 2;
        let smoothY =
          neighborWeight * prevY + centerWeight * floatRelY[k] + neighborWeight * nextY;

        // Broad, smooth wooded hillcap swells (~2-3.5px) across ~35-45% of the 6 km ridge in forested biomes,
        // leaving the remaining 55-65% as clean, smooth open grassy rolling hillside
        if (
          rateIdx === 2 &&
          vertexTaperFactors[k] > 0.35 &&
          shouldApply6KmTreelineCrest(presetId, sample.elevationM, sample.isWater)
        ) {
          const woodlandSignal = Math.sin(distM * 0.0014) + Math.cos(distM * 0.00063);
          if (woodlandSignal > 0.22) {
            const wNorm = clampUnit((woodlandSignal - 0.22) / 1.15);
            const wSmooth = wNorm * wNorm * (3 - 2 * wNorm);
            const crownMod = 0.5 + 0.5 * Math.sin(distM * 0.0038 + 0.7);
            const canopySwellPx = (2.0 + 1.5 * crownMod) * wSmooth * vertexTaperFactors[k];
            smoothY -= canopySwellPx;
            woodlandSwellFactors[k] = wSmooth * vertexTaperFactors[k];
          }
        }

        relY = Math.round(smoothY);

        // Ensure non-water land vertices overlapping a padded LakeSpan stay at or above the flat
        // lake surface (`relY <= lake.relY - 1`) so the padded lake wings tuck seamlessly underneath
        // the tapering left and right shorelines with zero gap or water protrusion
        for (let lIdx = 0; lIdx < lakeSpans.length; lIdx++) {
          const lake = lakeSpans[lIdx];
          if (worldX >= lake.startWorldX - PRECOMPUTED_VERTEX_STEP_PX && worldX <= lake.endWorldX + PRECOMPUTED_VERTEX_STEP_PX) {
            relY = Math.min(relY, lake.relY - 1);
          }
        }
      }

      if (relY < bandMinRelTopY) {
        bandMinRelTopY = relY;
      }

      // Broad, slow two-harmonic rolling contour curve (~48% down from ridge top toward base horizon)
      // so the 2-tone lower-slope shadow band sweeps across 6 km and 14 km hills like rolling valleys and shoulders
      const reliefAboveBase = Math.max(8, baseOffsetPx + 36 - relY);
      const waveOffset = Math.round(Math.sin(k * 0.045) * 6 + Math.cos(k * 0.021) * 4);
      const contourRelY = Math.round(relY + reliefAboveBase * 0.48 + waveOffset);

      const rawLuma =
        0.299 * sample.rawRgb.r + 0.587 * sample.rawRgb.g + 0.114 * sample.rawRgb.b;

      vertices[k] = {
        distM,
        elevM: sample.elevationM,
        worldX,
        relY,
        contourRelY,
        isWater: sample.isWater,
        isSeaWater,
        rawLuma,
      };
    }

    // Helper to detect vertices near a land-water boundary so sunlit facets and rim highlights
    // are never drawn along the coastal transition edge where land meets water
    const isNearWaterVertex = (idx: number, radiusVerts: number = 3): boolean => {
      if (!hasAnyWater) return false;
      const lo = Math.max(0, idx - radiusVerts);
      const hi = Math.min(totalVertices - 1, idx + radiusVerts);
      for (let m = lo; m <= hi; m++) {
        if (vertices[m].isWater) return true;
      }
      return false;
    };

    // Precompute ONCE:
    // - Primary sunlit face polygons (`sunlitFacets`)
    // - 3-tone faceted sculpting on tall peaks (`midFlankFacets` mid-tone buttress spurs + `secondaryShadowCrags` inner rock shadows)
    // - Curved slope-aligned shadow creases & highlight ribs (`slopeShadowCreases`, `slopeHighlightRibs`)
    // - Ridge-split 2-tone snowcaps (`snowCaps`, `snowShadowCaps`) locked to the summit ridge span with monotonic-X couloirs
    const sunlitFacets: PrecomputedPolygon[] = [];
    const midFlankFacets: PrecomputedPolygon[] = [];
    const secondaryShadowCrags: PrecomputedPolygon[] = [];
    const slopeShadowCreases: PrecomputedPolygon[] = [];
    const slopeHighlightRibs: PrecomputedPolygon[] = [];
    const snowCaps: PrecomputedPolygon[] = [];
    const snowShadowCaps: PrecomputedPolygon[] = [];
    let lastSnowRightWorldX = -Infinity;

    let i = 0;
    while (i < totalVertices - 2) {
      if (
        vertices[i + 1].relY < vertices[i].relY &&
        !vertices[i].isWater &&
        !vertices[i + 1].isWater &&
        !isNearWaterVertex(i, 3)
      ) {
        const runStart = i;
        let peakIdx = i + 1;
        // Widen peak-detection lookahead across 3 vertices so smooth shoulder plateaus
        // and gentle secondary shoulders merge into one cohesive mountain massif
        while (peakIdx < totalVertices - 1 && !vertices[peakIdx + 1].isWater) {
          if (vertices[peakIdx + 1].relY < vertices[peakIdx].relY) {
            peakIdx++;
          } else if (
            peakIdx + 2 < totalVertices &&
            !vertices[peakIdx + 2].isWater &&
            vertices[peakIdx + 2].relY < vertices[peakIdx].relY
          ) {
            peakIdx += 2;
          } else if (
            peakIdx + 3 < totalVertices &&
            !vertices[peakIdx + 3].isWater &&
            vertices[peakIdx + 3].relY < vertices[peakIdx].relY
          ) {
            peakIdx += 3;
          } else {
            break;
          }
        }

        const startV = vertices[runStart];
        const peakV = vertices[peakIdx];
        const risePx = startV.relY - peakV.relY;
        const runVerts = peakIdx - runStart;

        // Walk the shadowed right-hand descending slope after `peakIdx`
        let shadowEndIdx = peakIdx;
        while (
          shadowEndIdx < totalVertices - 1 &&
          vertices[shadowEndIdx + 1].relY >= vertices[shadowEndIdx].relY - 1 &&
          !vertices[shadowEndIdx + 1].isWater &&
          shadowEndIdx - peakIdx < 32
        ) {
          shadowEndIdx++;
        }

        // Require a meaningful slope rise and horizontal span, and skip facets right at a water edge
        const minRisePx = rateIdx === 0 ? 5 : 6;
        if (risePx >= minRisePx && runVerts >= 2 && !isNearWaterVertex(peakIdx, 3)) {
          // 1. Broad Soft Outer Light Wash (`sunlitFacets`):
          //    A wider, gently curved organic drape sweeping down the upper-left flank and curving
          //    outward along the mountain shoulder (rendered with a translucent vertical fade so
          //    lower polygon edges dissolve seamlessly into the slope).
          const dropH = Math.max(38, Math.min(440, Math.round(risePx * 2.55 + 34)));
          const spurShiftRight = Math.round(dropH * (rateIdx === 2 ? 1.14 : 1.02));

          const pts: Array<{ worldX: number; relY: number }> = [];
          for (let k = runStart; k <= peakIdx; k++) {
            pts.push({ worldX: vertices[k].worldX, relY: vertices[k].relY });
          }

          // Shape the outer lighting ridge boundary as a wide, gently curved 6-point concave shoulder drape
          const spurSteps = 6;
          const spurOuterPts: Array<{ worldX: number; relY: number }> = [];
          const hBow = deterministicWorldHash5Bit(peakIdx, 0x29a);
          const bowMagPx = Math.round((5 + (hBow & 3)) * (dropH / 88));
          let prevSpurX = peakV.worldX;

          for (let s = 1; s <= spurSteps; s++) {
            const t = s / spurSteps;
            const xCurve = Math.pow(t, 0.78) + 0.16 * t * (1 - t);
            const yCurve = Math.pow(t, 1.08);
            const smoothArcBow = Math.round(Math.sin(t * Math.PI) * bowMagPx);

            const candidateX = Math.round(peakV.worldX + spurShiftRight * xCurve + smoothArcBow);
            const sx = Math.max(prevSpurX + 2, candidateX);
            const sy = Math.round(peakV.relY + dropH * yCurve);
            prevSpurX = sx;
            spurOuterPts.push({ worldX: sx, relY: sy });
            pts.push({ worldX: sx, relY: sy });
          }

          // Broad, sweeping 4-point inner valley return arc back to the foot of the sunlit left slope
          const returnSteps = 4;
          for (let r = returnSteps; r >= 1; r--) {
            const rt = r / (returnSteps + 1);
            const anchorIdx = Math.min(
              totalVertices - 1,
              runStart + Math.round((peakIdx - runStart) * (0.16 + rt * 0.52))
            );
            const anchorV = vertices[anchorIdx];
            const rx = Math.round(
              anchorV.worldX + spurShiftRight * (0.10 + Math.pow(rt, 1.10) * 0.62)
            );
            const ry = Math.round(
              startV.relY + dropH * (0.26 + Math.pow(rt, 0.88) * 0.60)
            );
            pts.push({ worldX: rx, relY: ry });
          }

          sunlitFacets.push(buildPolygonFromPoints(pts));

          // 2. Narrower Branching Ridge Spines (`midFlankFacets`) & Soft Folded Valley Hollows (`secondaryShadowCrags`):
          //    From each primary peak and secondary shoulder, radiate 2–3 thinner, tapered curved highlight
          //    ribbons (arêtes) fanning downward along natural 35°–55° drainage contours, with soft folded
          //    valley shadow troughs tucked between adjacent branching ridge spines.
          //    On the `6 km` rolling foothills (`rateIdx === 2`), keep shoulders broader, smoother, and rounded.
          const peakReliefAboveBaseM = Math.max(0, peakV.elevM - referenceElevM);
          const branchCount =
            rateIdx === 2
              ? risePx >= 15 && runVerts >= 5
                ? 2
                : 1
              : risePx >= 16 || peakReliefAboveBaseM >= 550 || runVerts >= 6
                ? 3
                : 2;

          for (let bIdxSpur = 0; bIdxSpur < branchCount; bIdxSpur++) {
            const hBranch = deterministicWorldHash5Bit(peakIdx, 0x51c + bIdxSpur * 89);
            // Fan branches from the summit crest (bIdxSpur === 0) and upper/mid shoulders (bIdxSpur >= 1)
            const ridgeFrac =
              bIdxSpur === 0
                ? 0.94
                : branchCount === 2
                  ? 0.56 + ((hBranch & 3) - 1.5) * 0.04
                  : bIdxSpur === 1
                    ? 0.66 + ((hBranch & 3) - 1.5) * 0.03
                    : 0.38 + ((hBranch & 3) - 1.5) * 0.03;

            const shoulderIdx =
              bIdxSpur === 0
                ? peakIdx
                : Math.max(
                    runStart + 1,
                    Math.min(peakIdx - 1, runStart + Math.round(runVerts * ridgeFrac))
                  );
            const shoulderV = vertices[shoulderIdx];

            // Natural 35°–55° drainage fan angle: primary summit arête sweeps farthest right,
            // lower shoulder arêtes angle slightly steeper so they fan apart gracefully
            const fanSpread = bIdxSpur === 0 ? 0.78 : bIdxSpur === 1 ? 0.54 : 0.36;
            const spineDropPx = Math.max(
              20,
              Math.round(dropH * (bIdxSpur === 0 ? 0.74 : bIdxSpur === 1 ? 0.58 : 0.44))
            );
            const spineShiftX = Math.max(
              14,
              Math.round(spurShiftRight * fanSpread * (0.92 + (hBranch & 3) * 0.04))
            );
            // Broader, softer rounded shoulders on 6 km foothills; slimmer sculpted arête ribbons on 14 km & 28 km
            const baseRibbonWidthPx =
              rateIdx === 2
                ? Math.max(11, Math.round(spineShiftX * 0.36))
                : Math.max(7, Math.round(spineShiftX * 0.24));

            // 5-point curved centerline + tapered left/right ribbon edges
            const spineRightEdge: Array<{ worldX: number; relY: number }> = [];
            const spineLeftEdge: Array<{ worldX: number; relY: number }> = [];
            const curveSteps = 4;
            for (let cs = 0; cs <= curveSteps; cs++) {
              const u = cs / curveSteps;
              const xProg = Math.pow(u, 0.84) + 0.12 * u * (1 - u);
              const yProg = Math.pow(u, 1.06);
              const arcBendPx = Math.round(Math.sin(u * Math.PI) * (3 + (hBranch & 3)));
              const cx = Math.round(shoulderV.worldX + spineShiftX * xProg + arcBendPx);
              const cy = Math.round(shoulderV.relY + spineDropPx * yProg);
              // Taper gracefully from crest anchor to a soft rounded tip at the lower valley
              const widthFactor = cs === 0 ? 0.45 : Math.sin(Math.PI * Math.pow(u, 0.72)) * (1.05 - u * 0.45);
              const halfW = Math.max(2, Math.round(baseRibbonWidthPx * 0.5 * widthFactor));
              spineRightEdge.push({ worldX: cx + halfW, relY: cy });
              spineLeftEdge.push({ worldX: cx - halfW, relY: cy + 1 });
            }

            const spinePolyPts: Array<{ worldX: number; relY: number }> = [];
            for (let p = 0; p < spineRightEdge.length; p++) {
              spinePolyPts.push(spineRightEdge[p]);
            }
            for (let p = spineLeftEdge.length - 1; p >= 0; p--) {
              spinePolyPts.push(spineLeftEdge[p]);
            }
            midFlankFacets.push(buildPolygonFromPoints(spinePolyPts));

            // Soft Folded Valley Hollow (`secondaryShadowCrags`) tucked along the leeward fold
            // right beside each branching ridge spine so adjacent arêtes read as folded topography
            const hollowWidthPx = Math.max(6, Math.round(baseRibbonWidthPx * 0.78));
            const hollowPts: Array<{ worldX: number; relY: number }> = [
              { worldX: spineRightEdge[0].worldX + 1, relY: spineRightEdge[0].relY + 2 },
              {
                worldX: spineRightEdge[1].worldX + Math.round(hollowWidthPx * 0.75),
                relY: spineRightEdge[1].relY + 1,
              },
              {
                worldX: spineRightEdge[2].worldX + hollowWidthPx,
                relY: spineRightEdge[2].relY + 2,
              },
              {
                worldX: spineRightEdge[3].worldX + Math.round(hollowWidthPx * 0.55),
                relY: spineRightEdge[3].relY + 3,
              },
              { worldX: spineRightEdge[3].worldX, relY: spineRightEdge[3].relY + 2 },
              { worldX: spineRightEdge[2].worldX, relY: spineRightEdge[2].relY + 1 },
              { worldX: spineRightEdge[1].worldX, relY: spineRightEdge[1].relY + 1 },
            ];
            secondaryShadowCrags.push(buildPolygonFromPoints(hollowPts));
          }

          // Secondary leeward shoulder wash on prominent 14 km and 6 km peaks
          if (rateIdx >= 1 && risePx >= 11 && spurOuterPts.length >= 5) {
            const p1 = spurOuterPts[1];
            const p2 = spurOuterPts[2];
            const p3 = spurOuterPts[3];
            const subW = Math.max(10, Math.round(spurShiftRight * 0.26));
            const subH = Math.max(11, Math.round(dropH * 0.24));

            const subFacetPts = [
              { worldX: p1.worldX + 2, relY: p1.relY + 1 },
              { worldX: p1.worldX + Math.round(subW * 0.65), relY: p1.relY + Math.round(subH * 0.42) },
              { worldX: p2.worldX + subW, relY: p2.relY + Math.round(subH * 0.78) },
              { worldX: p3.worldX + Math.round(subW * 0.48), relY: p3.relY + subH },
              { worldX: p2.worldX + 2, relY: p2.relY + 2 },
            ];
            sunlitFacets.push(buildPolygonFromPoints(subFacetPts));
          }

          if (rateIdx >= 1 && risePx >= 18 && peakReliefAboveBaseM >= 350) {
            // Precompute 2–3 thin, curved shadow creases on tall steep sunlit faces angling 40°–55° down-slope
            const spanVertices = Math.max(1, peakIdx - runStart);
            const creaseCount =
              (deterministicWorldHash5Bit(peakIdx, 0x33a) & 1) === 1 ? 3 : 2;
            for (let c = 0; c < creaseCount; c++) {
              const hCrease = deterministicWorldHash5Bit(peakIdx, 0x410 + c * 73);
              const tBase = (c + 1) / (creaseCount + 1);
              const tJitter = ((hCrease & 7) - 3.5) * 0.04;
              const tSlope = Math.max(0.18, Math.min(0.88, tBase + tJitter));
              const anchorIdx = Math.max(
                runStart,
                Math.min(peakIdx, runStart + Math.round(spanVertices * tSlope))
              );
              const anchorV = vertices[anchorIdx];
              const insetY = 3 + (hCrease & 3);
              const insetX = 2 + ((hCrease >> 2) & 3);
              const creaseLen = Math.max(
                14,
                Math.min(54, Math.round(dropH * (0.25 + ((hCrease & 7) * 0.028))))
              );
              slopeShadowCreases.push(
                buildCurvedTaperedSlopeCreasePolygon({
                  anchorWX: anchorV.worldX + insetX,
                  anchorRY: anchorV.relY + insetY,
                  lengthPx: creaseLen,
                  seedIdx: anchorIdx,
                  salt: 0x89b + c * 41,
                  directionX: 1,
                })
              );
            }

            const shadowSpan = Math.max(2, shadowEndIdx - peakIdx);
            const ribCount =
              (deterministicWorldHash5Bit(peakIdx, 0x91d) & 1) === 0 ? 3 : 2;
            for (let r = 0; r < ribCount; r++) {
              const hRib = deterministicWorldHash5Bit(peakIdx, 0x620 + r * 59);
              const frac = Math.max(
                0.15,
                Math.min(0.88, (r + 1) / (ribCount + 1) + ((hRib & 7) - 3.5) * 0.04)
              );
              const ribAnchorIdx = Math.min(
                totalVertices - 1,
                peakIdx + Math.max(1, Math.round(shadowSpan * frac))
              );
              const ribV = vertices[ribAnchorIdx];
              if (!ribV.isWater && !isNearWaterVertex(ribAnchorIdx, 3)) {
                const ribInsetY = 3 + (hRib & 3);
                const ribOffsetX = 2 + ((hRib >> 2) & 3);
                const ribLen = Math.max(
                  12,
                  Math.min(44, Math.round(dropH * (0.21 + ((hRib & 7) * 0.024))))
                );
                slopeHighlightRibs.push(
                  buildCurvedTaperedSlopeCreasePolygon({
                    anchorWX: ribV.worldX + ribOffsetX,
                    anchorRY: ribV.relY + ribInsetY,
                    lengthPx: ribLen,
                    seedIdx: ribAnchorIdx,
                    salt: 0xb47 + r * 37,
                    directionX: 1,
                  })
                );
              }
            }
          }

          // Requirement 3: Ridge-Locked 2-Tone Snowcaps with Monotonic-X Couloir Gullies on Peaks Above 1850m
          // - Top boundary traces actual summit ridge vertices (`snowLeftIdx .. peakIdx .. snowRightIdx`)
          // - Central split line between sunlit & shadowed snow is strictly bounded inside `[peakV.worldX, rightSnowV.worldX)`
          // - Lower snowline steps monotonically in `worldX` with every couloir vertex anchored relative to the local ridge `relY`
          const peakReliefPx = baseOffsetPx - peakV.relY;
          const qualifiesForAlpineSnow =
            (rateIdx <= 1 || (rateIdx === 2 && peakV.elevM >= 2100)) &&
            peakReliefPx >= 24 &&
            risePx >= 8 &&
            peakV.worldX >= lastSnowRightWorldX - 8 &&
            (peakV.elevM >= 1850 || (peakV.rawLuma >= 158 && peakReliefPx >= 36));

          if (qualifiesForAlpineSnow && spurOuterPts.length >= 3) {
            const elevFactor = clampUnit((Math.max(1850, peakV.elevM) - 1850) / 1200);
            const rawTargetSnowDepthPx = Math.max(
              14,
              Math.min(46, Math.round(peakReliefPx * (0.26 + elevFactor * 0.12)))
            );

            // Walk down the sunlit left ridge from peakIdx (up to 12 vertices / 48px)
            // allowing minor 1px shoulder steps as long as the flank descends below the summit
            let snowLeftIdx = peakIdx;
            const leftMaxWalkY = peakV.relY + Math.round(rawTargetSnowDepthPx * 0.85);
            while (
              snowLeftIdx > 1 &&
              peakIdx - snowLeftIdx < 12 &&
              !vertices[snowLeftIdx - 1].isWater &&
              vertices[snowLeftIdx - 1].relY >= peakV.relY + 1 &&
              vertices[snowLeftIdx - 1].relY >= vertices[snowLeftIdx].relY - 1 &&
              vertices[snowLeftIdx - 1].relY <= leftMaxWalkY
            ) {
              snowLeftIdx--;
            }

            // Walk down the shadowed right ridge from peakIdx (up to 14 vertices / 56px)
            let snowRightIdx = peakIdx;
            const rightMaxWalkY = peakV.relY + Math.round(rawTargetSnowDepthPx * 0.96);
            while (
              snowRightIdx < totalVertices - 2 &&
              snowRightIdx - peakIdx < 14 &&
              !vertices[snowRightIdx + 1].isWater &&
              vertices[snowRightIdx + 1].relY >= peakV.relY + 1 &&
              vertices[snowRightIdx + 1].relY >= vertices[snowRightIdx].relY - 1 &&
              vertices[snowRightIdx + 1].relY <= rightMaxWalkY
            ) {
              snowRightIdx++;
            }

            const leftSpanVerts = peakIdx - snowLeftIdx;
            const rightSpanVerts = snowRightIdx - peakIdx;
            const leftFlankDropPx = vertices[snowLeftIdx].relY - peakV.relY;
            const rightFlankDropPx = vertices[snowRightIdx].relY - peakV.relY;

            // Require a genuine two-sided summit crest (at least 3 vertices and >= 5px drop on both flanks)
            // so flat plateau micro-bumps can never spawn stretched or inverted triangles
            if (
              leftSpanVerts >= 3 &&
              rightSpanVerts >= 3 &&
              leftFlankDropPx >= 5 &&
              rightFlankDropPx >= 5
            ) {
              const leftSnowV = vertices[snowLeftIdx];
              const rightSnowV = vertices[snowRightIdx];
              const leftSpanX = Math.max(12, peakV.worldX - leftSnowV.worldX);
              const rightSpanX = Math.max(12, rightSnowV.worldX - peakV.worldX);

              // Constrain snowpack depth to match actual summit flank relief
              const snowDepthPx = Math.max(
                11,
                Math.min(
                  rawTargetSnowDepthPx,
                  Math.max(leftFlankDropPx, rightFlankDropPx) + 12,
                  Math.round((leftSpanX + rightSpanX) * 0.48)
                )
              );

              // Helper to look up exact ridge relY at any worldX within [leftSnowV.worldX .. rightSnowV.worldX]
              const ridgeRelYAtWorldX = (wx: number): number => {
                const rawK = wx / PRECOMPUTED_VERTEX_STEP_PX;
                const k0 = Math.max(snowLeftIdx, Math.min(snowRightIdx, Math.floor(rawK)));
                const k1 = Math.max(snowLeftIdx, Math.min(snowRightIdx, k0 + 1));
                const f = clampUnit(rawK - k0);
                return vertices[k0].relY + (vertices[k1].relY - vertices[k0].relY) * f;
              };

              // Central lighting ridge split spine: strictly clamped inside [peakV.worldX + 2, peakV.worldX + rightSpanX * 0.38]
              // so the split spine can NEVER overshoot rightSnowV.worldX or form an inverted triangle
              const maxSplitDriftX = Math.max(
                4,
                Math.min(Math.round(rightSpanX * 0.38), Math.round(snowDepthPx * 0.55))
              );
              const buildClampedSplitPt = (frac: number): { worldX: number; relY: number } => {
                const wx = Math.round(peakV.worldX + maxSplitDriftX * Math.pow(frac, 0.92));
                const minBelowRidgeY = Math.round(ridgeRelYAtWorldX(wx) + 3 + frac * 4);
                const targetY = Math.round(peakV.relY + snowDepthPx * frac);
                return {
                  worldX: wx,
                  relY: Math.max(minBelowRidgeY, targetY),
                };
              };

              const spurUpper = buildClampedSplitPt(0.36);
              const spurMid = buildClampedSplitPt(0.70);
              const spurTip = buildClampedSplitPt(1.0);
              const hSnow = deterministicWorldHash5Bit(peakIdx, 0x7a3);

              // A. Sunlit left snowcap polygon (worldX strictly within [leftSnowV.worldX .. spurTip.worldX])
              const litSnowPts: Array<{ worldX: number; relY: number }> = [];
              for (let k = snowLeftIdx; k <= peakIdx; k++) {
                litSnowPts.push({ worldX: vertices[k].worldX, relY: vertices[k].relY });
              }
              litSnowPts.push(spurUpper);
              litSnowPts.push(spurMid);
              litSnowPts.push(spurTip);

              // Monotonically decreasing worldX from spurTip.worldX back to leftSnowV.worldX
              // with 2 diagonal couloir tongues and recessed rock ribs anchored below the local ridge
              const litTotalSpanX = Math.max(12, spurTip.worldX - leftSnowV.worldX);
              const litStops: ReadonlyArray<{ u: number; depthMult: number }> = [
                { u: 0.76, depthMult: 0.58 }, // recessed rock rib beside central spur
                { u: 0.60, depthMult: 1.08 + (hSnow & 3) * 0.05 }, // primary sunlit diagonal couloir tip
                { u: 0.42, depthMult: 0.52 }, // recessed rock rib between couloirs
                { u: 0.24, depthMult: 0.92 + ((hSnow >> 2) & 3) * 0.04 }, // secondary upper-left couloir tip
              ];

              for (let s = 0; s < litStops.length; s++) {
                const { u, depthMult } = litStops[s];
                const wx = Math.round(leftSnowV.worldX + litTotalSpanX * u);
                const rY = ridgeRelYAtWorldX(wx);
                const chordBaseY = leftSnowV.relY + (spurTip.relY - leftSnowV.relY) * u;
                const localThickness = Math.max(4, (chordBaseY - rY) * depthMult);
                litSnowPts.push({
                  worldX: wx,
                  relY: Math.max(Math.round(rY + 2), Math.round(rY + localThickness)),
                });
              }

              snowCaps.push(buildPolygonFromPoints(litSnowPts));

              // B. Shadowed right snowcap polygon (worldX strictly within [peakV.worldX .. rightSnowV.worldX])
              const shadeSnowPts: Array<{ worldX: number; relY: number }> = [];
              shadeSnowPts.push({ worldX: peakV.worldX, relY: peakV.relY });
              shadeSnowPts.push(spurUpper);
              shadeSnowPts.push(spurMid);
              shadeSnowPts.push(spurTip);

              // Monotonically increasing worldX from spurTip.worldX to rightSnowV.worldX
              // with 2–3 deep tapered diagonal couloir gullies anchored below the actual right-flank ridge
              const shadeRemSpanX = Math.max(10, rightSnowV.worldX - spurTip.worldX);
              const shadeStops: ReadonlyArray<{ u: number; depthMult: number }> =
                rightSpanVerts >= 6
                  ? [
                      { u: 0.22, depthMult: 1.24 + (hSnow & 3) * 0.05 }, // deep upper-center couloir gully 1
                      { u: 0.38, depthMult: 0.54 }, // dark exposed rock rib 1
                      { u: 0.56, depthMult: 1.18 + ((hSnow >> 2) & 3) * 0.05 }, // deep mid-flank couloir gully 2
                      { u: 0.72, depthMult: 0.52 }, // dark exposed rock rib 2
                      { u: 0.86, depthMult: 1.04 }, // outer leeward couloir gully 3
                    ]
                  : [
                      { u: 0.30, depthMult: 1.20 + (hSnow & 3) * 0.05 }, // deep couloir gully 1
                      { u: 0.54, depthMult: 0.54 }, // exposed rock rib
                      { u: 0.78, depthMult: 1.10 + ((hSnow >> 2) & 3) * 0.04 }, // deep couloir gully 2
                    ];

              for (let s = 0; s < shadeStops.length; s++) {
                const { u, depthMult } = shadeStops[s];
                const wx = Math.round(spurTip.worldX + shadeRemSpanX * u);
                const rY = ridgeRelYAtWorldX(wx);
                const chordBaseY = spurTip.relY + (rightSnowV.relY - spurTip.relY) * u;
                const localThickness = Math.max(4, (chordBaseY - rY) * depthMult);
                shadeSnowPts.push({
                  worldX: wx,
                  relY: Math.max(Math.round(rY + 2), Math.round(rY + localThickness)),
                });
              }

              // Trace actual right-hand ridge vertices back up to peakIdx
              for (let k = snowRightIdx; k > peakIdx; k--) {
                shadeSnowPts.push({ worldX: vertices[k].worldX, relY: vertices[k].relY });
              }

              snowShadowCaps.push(buildPolygonFromPoints(shadeSnowPts));
              lastSnowRightWorldX = rightSnowV.worldX;
            }
          }
        }

        i = peakIdx + 1;
      } else {
        i++;
      }
    }

    // 2. Floating `canopyCrestPockets` are intentionally omitted (`[]`); on the `6 km` band in
    //    forested biomes, precompute wide (45–110px), soft crest-anchored woodland shadow bands
    //    starting directly AT the ridge `relY` and curving smoothly down 8–16px (never detached below the crest).
    const canopyCrestPockets: PrecomputedPolygon[] = [];
    const woodlandCrestBands: PrecomputedPolygon[] = [];
    if (rateIdx === 2) {
      let k = 2;
      while (k < totalVertices - 12) {
        if (woodlandSwellFactors[k] <= 0.12 || isNearWaterVertex(k, 3)) {
          k++;
          continue;
        }
        const hWood = deterministicWorldHash5Bit(k, 0x4c19);
        // Target 45–110px wide (12..27 vertices at 4px per vertex)
        const targetSpanVerts = 12 + (hWood % 16);
        let endK = k;
        while (
          endK < totalVertices - 3 &&
          endK - k < targetSpanVerts &&
          woodlandSwellFactors[endK + 1] > 0.08 &&
          !isNearWaterVertex(endK + 1, 3)
        ) {
          endK++;
        }
        const spanVerts = endK - k;
        if (spanVerts >= 11) {
          const midK = Math.floor((k + endK) * 0.5);
          const vMid = vertices[midK];
          const reliefPx = baseOffsetPx + 28 - vMid.relY;
          if (reliefPx >= 18) {
            const maxDepthPx = Math.min(
              Math.max(8, Math.floor(reliefPx * 0.34)),
              9 + ((hWood >> 2) % 8) // 9..16px deep
            );
            const bandPts: Array<{ worldX: number; relY: number }> = [];
            // Top edge: trace the exact ridge crest vertices from k to endK (zero gap below crest)
            for (let m = k; m <= endK; m++) {
              bandPts.push({ worldX: vertices[m].worldX, relY: vertices[m].relY });
            }
            // Lower edge: curve smoothly down 8–16px across the interior and taper cleanly back to relY at both ends
            for (let m = endK - 1; m >= k + 1; m--) {
              const t = (m - k) / spanVerts;
              const arch = Math.sin(Math.PI * t);
              const swell = 0.65 + 0.35 * woodlandSwellFactors[m];
              const dropPx = Math.max(
                1,
                Math.round(maxDepthPx * Math.pow(arch, 0.78) * swell)
              );
              bandPts.push({
                worldX: vertices[m].worldX,
                relY: vertices[m].relY + dropPx,
              });
            }
            woodlandCrestBands.push(buildPolygonFromPoints(bandPts));
          }
        }
        const gapVerts = 5 + (deterministicWorldHash5Bit(endK, 0x7e23) % 8);
        k = endK + gapVerts;
      }
    }

    // 4. Hard 1px cutout rim segments are intentionally omitted (`rimSegments: []` kept for type/test compatibility)
    //    so mountain silhouettes meet the sky cleanly through soft value contrast instead of paper-cutout outlines.
    const rimSegments: PrecomputedPolygon[] = [];

    // 5. Flat horizon sea water spans in fixed world coordinates (padded ~2 samples beneath tapered headlands
    //    so Band 1 & Band 2 bays and straits tuck seamlessly underneath coastal slopes in front of Band 0 mountains)
    const seaPadWorldPx = Math.round((INLAND_LAKE_PAD_SAMPLES * sampleStepM) / metersPerLogicalPx);
    const maxBandWorldX = vertices[totalVertices - 1].worldX;
    const waterSpans: PrecomputedWaterSpan[] = [];
    let wIdx = 0;
    while (wIdx < totalVertices) {
      if (vertices[wIdx].isSeaWater) {
        const startVertIdx = wIdx;
        const rawStartWX = vertices[wIdx].worldX;
        const waterRelY = vertices[wIdx].relY;
        let rawEndWX = rawStartWX + PRECOMPUTED_VERTEX_STEP_PX;
        while (wIdx + 1 < totalVertices && vertices[wIdx + 1].isSeaWater) {
          wIdx++;
          rawEndWX = vertices[wIdx].worldX;
        }
        const paddedStartWX = Math.max(0, rawStartWX - seaPadWorldPx);
        const paddedEndWX = Math.min(
          maxBandWorldX,
          Math.max(rawStartWX + PRECOMPUTED_VERTEX_STEP_PX, rawEndWX) + seaPadWorldPx
        );

        // Precompute 2–4 sparse horizontal 1px world-locked shimmer dashes for bays/straits on Band 1 & Band 2
        const openSpanPx = Math.max(24, rawEndWX - rawStartWX);
        const dashCount = openSpanPx >= 140 ? 4 : openSpanPx >= 85 ? 3 : 2;
        const depthFracs: ReadonlyArray<number> = [0.22, 0.42, 0.58, 0.32];
        const shimmerDashes: PrecomputedLakeShimmerDash[] = [];
        for (let d = 0; d < dashCount; d++) {
          const hShimmer = deterministicWorldHash5Bit(startVertIdx + d * 13, 0x7a2 + rateIdx * 37);
          const slotFrac = (d + 0.65) / (dashCount + 0.3);
          const jitterFrac = ((hShimmer & 7) - 3.5) * 0.03;
          const u = Math.max(0.14, Math.min(0.84, slotFrac + jitterFrac));
          const widthPx = Math.max(
            8,
            Math.min(24, Math.round(10 + (hShimmer >> 2) * 1.5))
          );
          const worldX = Math.round(rawStartWX + openSpanPx * u - widthPx * 0.5);
          shimmerDashes.push({
            worldX,
            widthPx,
            depthFrac: depthFracs[d % depthFracs.length],
          });
        }

        waterSpans.push({
          startWorldX: paddedStartWX,
          endWorldX: Math.max(paddedStartWX + PRECOMPUTED_VERTEX_STEP_PX, paddedEndWX),
          relY: waterRelY,
          rawStartWorldX: rawStartWX,
          rawEndWorldX: rawEndWX,
          shimmerDashes,
        });
      }
      wIdx++;
    }

    // Ensure non-water coastal headland vertices overlapping a padded sea waterSpan on Band 1 or Band 2
    // stay at or above the flat water surface (`relY <= waterSpan.relY - 1`) so the padded bay/strait
    // tucks seamlessly underneath the tapering headland with zero water protrusion
    if (rateIdx >= 1 && waterSpans.length > 0) {
      for (let wsIdx = 0; wsIdx < waterSpans.length; wsIdx++) {
        const ws = waterSpans[wsIdx];
        const kStart = Math.max(
          0,
          Math.floor((ws.startWorldX - PRECOMPUTED_VERTEX_STEP_PX) / PRECOMPUTED_VERTEX_STEP_PX)
        );
        const kEnd = Math.min(
          totalVertices - 1,
          Math.ceil((ws.endWorldX + PRECOMPUTED_VERTEX_STEP_PX) / PRECOMPUTED_VERTEX_STEP_PX)
        );
        for (let k = kStart; k <= kEnd; k++) {
          if (!vertices[k].isWater && vertices[k].relY > ws.relY - 1) {
            vertices[k].relY = ws.relY - 1;
            if (vertices[k].relY < bandMinRelTopY) {
              bandMinRelTopY = vertices[k].relY;
            }
          }
        }
      }
    }

    // Sort all polygon lists by `minWorldX` ascending ONCE so `drawVisiblePolygonList` can safely
    // early-exit (`break`) as soon as `poly.minWorldX > maxVisibleWorldX`
    const sortByMinWorldX = (list: PrecomputedPolygon[]) => {
      if (list.length > 1) {
        list.sort((a, b) => a.minWorldX - b.minWorldX);
      }
    };
    sortByMinWorldX(sunlitFacets);
    sortByMinWorldX(midFlankFacets);
    sortByMinWorldX(secondaryShadowCrags);
    sortByMinWorldX(slopeShadowCreases);
    sortByMinWorldX(slopeHighlightRibs);
    sortByMinWorldX(canopyCrestPockets);
    sortByMinWorldX(woodlandCrestBands);
    sortByMinWorldX(snowCaps);
    sortByMinWorldX(snowShadowCaps);
    sortByMinWorldX(rimSegments);

    // 6. Precompute fixed world-space color stops for the band's world-locked horizontal gradient
    //    spaced at FAR_BAND_COLOR_STOP_STEP_PX[rateIdx] (28 km: 188px, 14 km: 148px, 6 km: 124px),
    //    strictly excluding all sea & lake water vertices so water blue never bleeds into mountain stops
    const stopStepPx = FAR_BAND_COLOR_STOP_STEP_PX[rateIdx];
    const maxWorldX = vertices[totalVertices - 1].worldX;
    const colorStops: PrecomputedFarColorStop[] = [];
    let lastNonWaterRgb: RgbTuple = regionalSatelliteRgb;

    for (let wx = 0; wx <= maxWorldX + stopStepPx; wx += stopStepPx) {
      const clampedWX = Math.min(maxWorldX, wx);
      const vIdx = Math.min(
        totalVertices - 1,
        Math.max(0, Math.round(clampedWX / PRECOMPUTED_VERTEX_STEP_PX))
      );
      const distM = worldOriginDistM + clampedWX * metersPerLogicalPx;
      // Average a local non-water window of pre-smoothed land samples around vIdx
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let count = 0;
      for (let dv = -4; dv <= 4; dv += 2) {
        const nv = Math.max(0, Math.min(totalVertices - 1, vIdx + dv));
        if (!rawSamples[nv].isWater && !isNearWaterVertex(nv, 2)) {
          rSum += rawSamples[nv].rawRgb.r;
          gSum += rawSamples[nv].rawRgb.g;
          bSum += rawSamples[nv].rawRgb.b;
          count++;
        }
      }
      const satRgb: RgbTuple =
        count > 0
          ? { r: rSum / count, g: gSum / count, b: bSum / count }
          : lastNonWaterRgb;
      if (count > 0) {
        lastNonWaterRgb = satRgb;
      }
      colorStops.push({
        worldX: clampedWX,
        distM,
        satelliteRgb: satRgb,
      });
      if (clampedWX === maxWorldX) break;
    }

    precomputed.push({
      bandIndex: rateIdx,
      offsetKm: band.offsetKm,
      scrollRate,
      hazeRatio,
      perspectiveScale,
      baseOffsetPx,
      metersPerLogicalPx,
      worldOriginDistM,
      referenceElevM,
      bandMinRelTopY: Number.isFinite(bandMinRelTopY) ? bandMinRelTopY : baseOffsetPx,
      hasContiguousSea,
      regionalSatelliteRgb,
      vertices,
      sunlitFacets,
      midFlankFacets,
      secondaryShadowCrags,
      slopeShadowCreases,
      slopeHighlightRibs,
      canopyCrestPockets,
      woodlandCrestBands,
      snowCaps,
      snowShadowCaps,
      rimSegments,
      waterSpans,
      lakeSpans,
      colorStops,
    });
  }

  if (byTheme.size > 16) {
    byTheme.clear();
  }
  byTheme.set(presetId, precomputed);
  return precomputed;
}

/**
 * Returns the cached per-band palettes for `(farTerrain, activeTheme, skyHorizonColorHex)`,
 * building them ONCE per unique biome/sky key so palettes never flicker or shift while scrolling.
 */
function getOrBuildPrecomputedPalettes(
  farTerrain: FarTerrainProfile,
  precomputedBands: ReadonlyArray<PrecomputedBand>,
  activeTheme: RouteTheme | SceneryBiomeId | string | undefined,
  skyHorizonColorHex: string
): BandPolygonPalette[] {
  let themeMap = precomputedPaletteCache.get(farTerrain);
  if (!themeMap) {
    themeMap = new Map<string, BandPolygonPalette[]>();
    precomputedPaletteCache.set(farTerrain, themeMap);
  }
  const key = `${(activeTheme || 'alpine').toLowerCase()}|${(skyHorizonColorHex || '').toLowerCase()}`;
  const existing = themeMap.get(key);
  if (existing && existing.length === precomputedBands.length) {
    return existing;
  }

  const preset = resolveActiveSceneryPreset(activeTheme);
  const horizonRgb = parseHexRgb(skyHorizonColorHex || preset.skyBottomColor);
  const mountainHazeRgb = computeDesaturatedMountainHazeRgb(horizonRgb, preset.id);
  const biomeLandRgb = parseHexRgb(preset.landColor);
  const biomeMountainBase = lerpRgb(biomeLandRgb, NEUTRAL_WARM_ROCK_GREY, 0.18);

  const palettes = precomputedBands.map((b) => {
    const basePal = buildBandPolygonPalette({
      regionalSatelliteRgb: b.regionalSatelliteRgb,
      biomeTheme: activeTheme,
      skyHorizonColorHex,
      bandIndex: b.bandIndex,
    });
    const clampedBandIdx = Math.max(0, Math.min(2, b.bandIndex));
    const hazeRatio = FAR_BAND_HAZE_RATIOS[clampedBandIdx];
    const colorStopTopHexes = new Array<string>(b.colorStops.length);
    const colorStopLowerHexes = new Array<string>(b.colorStops.length);
    for (let i = 0; i < b.colorStops.length; i++) {
      const stopHexes = computeColorStopShadowHexes(
        b.colorStops[i].satelliteRgb,
        biomeMountainBase,
        mountainHazeRgb,
        hazeRatio,
        clampedBandIdx
      );
      colorStopTopHexes[i] = stopHexes.shadowTopHex;
      colorStopLowerHexes[i] = stopHexes.lowerSlopeShadowHex;
    }
    return {
      ...basePal,
      colorStopTopHexes,
      colorStopLowerHexes,
    };
  });
  if (themeMap.size > 64) {
    themeMap.clear();
  }
  themeMap.set(key, palettes);
  return palettes;
}

function ensureOffscreenBuffer(
  targetW: number,
  targetH: number
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!offscreenCanvas || !offscreenCtx) {
    offscreenCanvas = document.createElement('canvas');
    offscreenCtx = offscreenCanvas.getContext('2d');
    lastRenderedFarTerrain = null;
  }
  if (!offscreenCanvas || !offscreenCtx) return null;

  if (offscreenW !== targetW || offscreenH !== targetH) {
    offscreenCanvas.width = targetW;
    offscreenCanvas.height = targetH;
    offscreenW = targetW;
    offscreenH = targetH;
    lastRenderedFarTerrain = null;
  }
  return { canvas: offscreenCanvas, ctx: offscreenCtx };
}

function drawVisiblePolygonList(
  octx: CanvasRenderingContext2D,
  polygons: ReadonlyArray<PrecomputedPolygon>,
  fillStyle: string | CanvasGradient,
  minVisibleWorldX: number,
  maxVisibleWorldX: number
): void {
  if (polygons.length === 0) return;
  octx.fillStyle = fillStyle;
  octx.beginPath();
  let drewAny = false;
  for (let i = 0; i < polygons.length; i++) {
    const poly = polygons[i];
    if (poly.minWorldX > maxVisibleWorldX) break;
    if (poly.maxWorldX < minVisibleWorldX) continue;
    const pts = poly.points;
    if (pts.length < 3) continue;
    octx.moveTo(pts[0].worldX, pts[0].relY);
    for (let p = 1; p < pts.length; p++) {
      octx.lineTo(pts[p].worldX, pts[p].relY);
    }
    octx.closePath();
    drewAny = true;
  }
  if (drewAny) {
    octx.fill();
  }
}

export interface DrawFarTerrainRidgesParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  farTerrain: FarTerrainProfile;
  /** Rider's current course distance in meters */
  cameraDistanceMeters: number;
  /** Visual scenery scroll distance in meters (respects 1x/2x trainer scroll multiplier) */
  sceneryDistanceMeters: number;
  /** Rider's current smoothed course elevation in meters above sea level */
  riderElevationMeters: number;
  /** Course minimum/valley baseline elevation in meters so climbing reveals ridges above mid-*.png */
  courseBaseElevationMeters?: number;
  /** Active biome theme id for 30% satellite + 70% biome palette harmony */
  activeTheme?: RouteTheme | SceneryBiomeId | string;
  /** Active biome's sky horizon hex color (blended across sector transitions) */
  skyHorizonColorHex: string;
  /** Screen-space top Y of the far layer (`horizon.farTopY`) */
  farTopY?: number;
  /** Screen-space render height of the far layer (`horizon.farRenderHeight`) */
  farRenderHeight?: number;
  /** Screen-space bottom Y of the far layer (`horizon.farBottomY`) */
  farBottomY?: number;
  /** Screen-space top Y of the midground layer (`horizon.midTopY`) */
  midTopY?: number;
  /** Screen-space render height of the midground layer (`horizon.midRenderHeight`) */
  midRenderHeight?: number;
  /** Screen-space bottom Y of the midground layer (`horizon.midBottomY`) to ensure full skirt coverage */
  midBottomY?: number;
}

/**
 * Renders the 3 precomputed world-space satellite ridge bands (`28 km`, `14 km`, `6 km`) onto
 * a reusable `PIXEL_SCALE = 1.0` (or native DPR when `USE_NATIVE_DPR = true`) offscreen canvas
 * by pure integer-snapped pixel translation (`Math.round`), with soft-knee vertical ceiling
 * compression, relief-adaptive 3-tone massif sculpting, ridge-split 2-tone snowcaps with
 * couloir gullies, one unified continuous ocean backdrop ONLY when Band 0 (`28 km`) has contiguous sea,
 * and depth-ordered bays, straits, and bounded Inland Lakes framed by tapered shorelines on the `14 km` and `6 km` bands.
 */
export function drawFarTerrainRidges(params: DrawFarTerrainRidgesParams): boolean {
  const {
    ctx,
    width,
    height,
    farTerrain,
    cameraDistanceMeters,
    sceneryDistanceMeters,
    riderElevationMeters,
    courseBaseElevationMeters,
    activeTheme,
    skyHorizonColorHex,
    farTopY,
    farRenderHeight,
    farBottomY,
    midBottomY,
  } = params;

  if (
    !farTerrain ||
    !Array.isArray(farTerrain.bands) ||
    farTerrain.bands.length === 0 ||
    width <= 0 ||
    height <= 0
  ) {
    return false;
  }

  const precomputedBands = getOrBuildPrecomputedFarBands(farTerrain, activeTheme);
  if (precomputedBands.length === 0) return false;

  const dprMultiplier =
    USE_NATIVE_DPR && typeof window !== 'undefined'
      ? Math.min(window.devicePixelRatio || 1, 2)
      : 1;
  const logicalW = Math.max(1, Math.ceil(width * PIXEL_SCALE));
  const logicalH = Math.max(1, Math.ceil(height * PIXEL_SCALE));
  const offW = Math.max(1, Math.ceil(logicalW * dprMultiplier));
  const offH = Math.max(1, Math.ceil(logicalH * dprMultiplier));
  const buffer = ensureOffscreenBuffer(offW, offH);
  if (!buffer) return false;

  const { canvas: offCanvas, ctx: octx } = buffer;

  const farHorizonScreenY =
    typeof farTopY === 'number' &&
    Number.isFinite(farTopY) &&
    typeof farRenderHeight === 'number' &&
    Number.isFinite(farRenderHeight)
      ? farTopY + farRenderHeight * 0.62
      : typeof farBottomY === 'number' && Number.isFinite(farBottomY)
        ? farBottomY - 38
        : height * HORIZON_Y_RATIO;

  const bandHorizonY = Math.round(farHorizonScreenY * PIXEL_SCALE);

  const effectiveReferenceElevM =
    typeof courseBaseElevationMeters === 'number' && Number.isFinite(courseBaseElevationMeters)
      ? courseBaseElevationMeters * 0.85 + riderElevationMeters * 0.15
      : riderElevationMeters;

  const skirtBottomScreenY =
    typeof midBottomY === 'number' && Number.isFinite(midBottomY)
      ? Math.min(height, midBottomY)
      : Math.min(height, farHorizonScreenY + height * 0.26);
  const skirtBottomY = Math.max(
    bandHorizonY + 24,
    Math.min(logicalH, Math.ceil(skirtBottomScreenY * PIXEL_SCALE))
  );

  const palettes = getOrBuildPrecomputedPalettes(
    farTerrain,
    precomputedBands,
    activeTheme,
    skyHorizonColorHex
  );

  const cameraAnchorLogicalX = Math.round(logicalW * 0.38);
  // Minimum top sky breathing room above the highest summits (~24% of sky height above horizon)
  const minSummitTopSkyY = Math.max(
    18,
    Math.round(bandHorizonY * (1 - SOFT_CEILING_CAP_RATIO))
  );

  interface VisibleBandRenderState {
    band: PrecomputedBand;
    palette: BandPolygonPalette;
    scrollOffsetPx: number;
    verticalOffsetPx: number;
    minVisibleWorldX: number;
    maxVisibleWorldX: number;
    startIdx: number;
    endIdx: number;
    minRelTopY: number;
    hasLand: boolean;
    hasVisibleSeaWater: boolean;
  }

  const bandRenderStates: VisibleBandRenderState[] = [];
  let band0HasVisibleContiguousSea = false;
  let band0WaterHorizonY = bandHorizonY;
  let band0ScrollOffsetPx = 0;

  for (let bIdx = 0; bIdx < precomputedBands.length; bIdx++) {
    const band = precomputedBands[bIdx];
    const palette = palettes[bIdx];
    const vertices = band.vertices;
    const n = vertices.length;
    if (n < 2) continue;

    // 1. Compute exact integer-snapped logical pixel translation offsets `(scrollOffsetPx, verticalOffsetPx)`
    const bandCenterCourseM =
      cameraDistanceMeters * 0.35 + sceneryDistanceMeters * band.scrollRate * 1.65;
    const centerWorldX = (bandCenterCourseM - band.worldOriginDistM) / band.metersPerLogicalPx;
    const scrollOffsetPx = Math.round(cameraAnchorLogicalX - centerWorldX);

    const rawElevDeltaPx =
      (effectiveReferenceElevM - band.referenceElevM) *
      VERTICAL_EXAGGERATION *
      band.perspectiveScale;
    const elevDeltaPx = Math.max(-18, Math.min(28, rawElevDeltaPx * 0.35));

    // Clamp upward camera shift against the band's static global `bandMinRelTopY`
    // so peaks entering or exiting the viewport never cause the mountain band to lurch vertically
    const rawVerticalOffsetPx = Math.round(bandHorizonY + elevDeltaPx);
    const verticalOffsetPx =
      Number.isFinite(band.bandMinRelTopY) &&
      band.bandMinRelTopY + rawVerticalOffsetPx < minSummitTopSkyY
        ? minSummitTopSkyY - band.bandMinRelTopY
        : rawVerticalOffsetPx;

    // 2. Cull visible worldX range `[minVisibleWorldX, maxVisibleWorldX]` with off-screen margin
    const cullMarginPx = 360;
    const minVisibleWorldX = -scrollOffsetPx - cullMarginPx;
    const maxVisibleWorldX = logicalW - scrollOffsetPx + cullMarginPx;

    const startIdx = Math.max(
      0,
      Math.min(n - 2, Math.floor(minVisibleWorldX / PRECOMPUTED_VERTEX_STEP_PX))
    );
    const endIdx = Math.max(
      startIdx + 1,
      Math.min(n - 1, Math.ceil(maxVisibleWorldX / PRECOMPUTED_VERTEX_STEP_PX))
    );

    let minRelTopY = Infinity;
    let hasLand = false;
    let hasVisibleSeaWater = false;
    for (let k = startIdx; k <= endIdx; k++) {
      const ry = vertices[k].relY;
      if (ry < minRelTopY) minRelTopY = ry;
      if (vertices[k].isWater) {
        if (vertices[k].isSeaWater && band.hasContiguousSea) {
          hasVisibleSeaWater = true;
        }
      } else {
        hasLand = true;
      }
    }

    // Lock ocean shimmer scrolling strictly to Band 0's `scrollOffsetPx` and trigger the full-width
    // horizon ocean backdrop behind Band 0 ONLY when Band 0 (`28 km`) itself has visible contiguous sea water
    if (band.bandIndex === 0) {
      band0ScrollOffsetPx = scrollOffsetPx;
      if (band.hasContiguousSea && hasVisibleSeaWater) {
        band0HasVisibleContiguousSea = true;
        band0WaterHorizonY = verticalOffsetPx + band.baseOffsetPx;
      }
    }

    bandRenderStates.push({
      band,
      palette,
      scrollOffsetPx,
      verticalOffsetPx,
      minVisibleWorldX,
      maxVisibleWorldX,
      startIdx,
      endIdx,
      minRelTopY,
      hasLand,
      hasVisibleSeaWater,
    });
  }

  // Offscreen Frame Dirty-Check: If all integer scroll/vertical offsets and scene parameters
  // match the previous frame, skip clearing/redrawing `offCanvas` and blit immediately.
  const cleanThemeKey = (activeTheme || 'alpine').toLowerCase();
  const cleanSkyHex = (skyHorizonColorHex || '').toLowerCase();
  let isOffscreenClean =
    lastRenderedFarTerrain === farTerrain &&
    lastRenderedThemeKey === cleanThemeKey &&
    lastRenderedSkyHex === cleanSkyHex &&
    lastRenderedOffW === offW &&
    lastRenderedOffH === offH &&
    lastRenderedBandHorizonY === bandHorizonY &&
    lastRenderedSkirtBottomY === skirtBottomY &&
    lastRenderedBandCount === bandRenderStates.length;

  if (isOffscreenClean) {
    for (let sIdx = 0; sIdx < bandRenderStates.length; sIdx++) {
      if (
        bandRenderStates[sIdx].scrollOffsetPx !== lastRenderedScrollOffsetsPx[sIdx] ||
        bandRenderStates[sIdx].verticalOffsetPx !== lastRenderedVerticalOffsetsPx[sIdx]
      ) {
        isOffscreenClean = false;
        break;
      }
    }
  }

  if (isOffscreenClean) {
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(offCanvas, 0, 0, offW, offH, 0, 0, width, height);
    ctx.restore();
    return true;
  }

  lastRenderedFarTerrain = farTerrain;
  lastRenderedThemeKey = cleanThemeKey;
  lastRenderedSkyHex = cleanSkyHex;
  lastRenderedOffW = offW;
  lastRenderedOffH = offH;
  lastRenderedBandHorizonY = bandHorizonY;
  lastRenderedSkirtBottomY = skirtBottomY;
  lastRenderedBandCount = bandRenderStates.length;
  for (let sIdx = 0; sIdx < bandRenderStates.length; sIdx++) {
    lastRenderedScrollOffsetsPx[sIdx] = bandRenderStates[sIdx].scrollOffsetPx;
    lastRenderedVerticalOffsetsPx[sIdx] = bandRenderStates[sIdx].verticalOffsetPx;
  }

  octx.clearRect(0, 0, offW, offH);
  octx.imageSmoothingEnabled = false;

  // Render ONE continuous horizontal ocean backdrop across the full width of the offscreen buffer
  // strictly behind Band 0 ONLY when Band 0 (`28 km`) itself has visible contiguous sea water
  if (band0HasVisibleContiguousSea) {
    const seaTopY = Math.max(12, Math.min(bandHorizonY, Math.round(band0WaterHorizonY)));
    if (skirtBottomY > seaTopY) {
      const seaPalette = palettes[0] || palettes[palettes.length - 1];

      octx.save();
      if (dprMultiplier !== 1) {
        octx.scale(dprMultiplier, dprMultiplier);
      }

      if (typeof octx.createLinearGradient === 'function') {
        const seaGrad = octx.createLinearGradient(0, seaTopY, 0, skirtBottomY);
        if (seaGrad && typeof seaGrad.addColorStop === 'function') {
          seaGrad.addColorStop(0, seaPalette.seaHorizonTopHex);
          seaGrad.addColorStop(0.45, seaPalette.seaMidHex);
          seaGrad.addColorStop(1, seaPalette.seaDeepBottomHex);
          octx.fillStyle = seaGrad;
        } else {
          octx.fillStyle = seaPalette.waterHex;
        }
      } else {
        octx.fillStyle = seaPalette.waterHex;
      }
      octx.fillRect(0, seaTopY, logicalW, skirtBottomY - seaTopY);

      // 4 subtle, sparse HORIZONTAL 1px sunlit shimmer/wave dashes locked strictly to Band 0's `scrollOffsetPx`
      const seaDepthPx = Math.max(8, skirtBottomY - seaTopY);
      const shimmerRowFracs: ReadonlyArray<number> = [0.14, 0.31, 0.52, 0.74];
      const shimmerSpacingsPx: ReadonlyArray<number> = [148, 184, 216, 252];
      const shimmerLengthsPx: ReadonlyArray<number> = [14, 20, 26, 32];

      octx.fillStyle = seaPalette.seaShimmerHighlightHex;
      for (let r = 0; r < shimmerRowFracs.length; r++) {
        const dashY = Math.round(seaTopY + seaDepthPx * shimmerRowFracs[r]);
        if (dashY <= seaTopY + 1 || dashY >= skirtBottomY - 1) continue;
        const spacing = shimmerSpacingsPx[r];
        const dashLen = shimmerLengthsPx[r];
        const rowPhase = (r * 67) % spacing;
        const firstWorldBucket = Math.floor((-band0ScrollOffsetPx - spacing) / spacing);
        const lastWorldBucket = Math.ceil((logicalW - band0ScrollOffsetPx + spacing) / spacing);

        for (let b = firstWorldBucket; b <= lastWorldBucket; b++) {
          const hDash = deterministicWorldHash5Bit(b, 0x710 + r * 53);
          if ((hDash & 3) !== 0) continue; // keep wave shimmer sparse and understated
          const jitterX = (hDash >> 2) * 3;
          const worldX = b * spacing + rowPhase + jitterX;
          const screenX = Math.round(worldX + band0ScrollOffsetPx);
          if (screenX + dashLen < 0 || screenX > logicalW) continue;
          octx.fillRect(screenX, dashY, dashLen, 1);
        }
      }

      octx.restore();
    }
  }

  // Minimum safe screen Y for elevated inland lake surfaces (clamped safely below the upper sky)
  const minSafeLakeScreenY = Math.max(24, minSummitTopSkyY + 10);

  for (let sIdx = 0; sIdx < bandRenderStates.length; sIdx++) {
    const {
      band,
      palette,
      scrollOffsetPx,
      verticalOffsetPx,
      minVisibleWorldX,
      maxVisibleWorldX,
      startIdx,
      endIdx,
      minRelTopY,
      hasLand,
    } = bandRenderStates[sIdx];

    // During each band's draw pass on Band 1 (`14 km`) and Band 2 (`6 km`), draw that band's visible
    // sea `waterSpans` (bays, straits, coastal inlets) and elevated `lakeSpans` AFTER the farther
    // mountain bands have drawn, and BEFORE the current band's land hills draw on top.
    const drawBandWaterSpans = band.bandIndex >= 1 && band.waterSpans.length > 0;
    const drawBandLakeSpans = band.lakeSpans.length > 0;
    if (drawBandWaterSpans || drawBandLakeSpans) {
      octx.save();
      if (dprMultiplier !== 1) {
        octx.scale(dprMultiplier, dprMultiplier);
      }

      const drawWaterBodySpan = (
        startWorldX: number,
        endWorldX: number,
        relY: number,
        minTopScreenY: number,
        shimmerDashes: ReadonlyArray<PrecomputedLakeShimmerDash> | undefined
      ) => {
        if (endWorldX < minVisibleWorldX || startWorldX > maxVisibleWorldX) {
          return;
        }
        const rawLeftX = Math.round(startWorldX + scrollOffsetPx);
        const rawRightX = Math.round(endWorldX + scrollOffsetPx);
        const drawLeftX = Math.max(0, rawLeftX);
        const drawRightX = Math.min(logicalW, rawRightX);
        const drawWidthPx = drawRightX - drawLeftX;
        if (drawWidthPx <= 0) return;

        const waterY = Math.max(
          minTopScreenY,
          Math.min(skirtBottomY - 4, Math.round(relY + verticalOffsetPx))
        );
        const waterHeightPx = skirtBottomY - waterY;
        if (waterHeightPx <= 1) return;

        if (typeof octx.createLinearGradient === 'function') {
          const waterGrad = octx.createLinearGradient(0, waterY, 0, skirtBottomY);
          if (waterGrad && typeof waterGrad.addColorStop === 'function') {
            waterGrad.addColorStop(0, palette.lakeTopHex);
            waterGrad.addColorStop(0.38, palette.lakeMidHex);
            waterGrad.addColorStop(1, palette.lakeDeepBottomHex);
            octx.fillStyle = waterGrad;
          } else {
            octx.fillStyle = palette.waterHex;
          }
        } else {
          octx.fillStyle = palette.waterHex;
        }
        octx.fillRect(drawLeftX, waterY, drawWidthPx, waterHeightPx);

        // Crisp 1px pale shoreline/reflection highlight strictly along the horizontal top edge (`waterY`)
        octx.fillStyle = palette.lakeShorelineHighlightHex;
        octx.fillRect(drawLeftX, waterY, drawWidthPx, 1);

        // 2–4 sparse horizontal 1px world-locked shimmer dashes snapped to integer pixels
        if (shimmerDashes) {
          for (let dIdx = 0; dIdx < shimmerDashes.length; dIdx++) {
            const dash = shimmerDashes[dIdx];
            const dashY = Math.round(
              waterY + Math.max(2, Math.round(waterHeightPx * dash.depthFrac))
            );
            if (dashY <= waterY + 1 || dashY >= skirtBottomY - 1) continue;
            const dashScreenX = Math.round(dash.worldX + scrollOffsetPx);
            const dashLeft = Math.max(drawLeftX, dashScreenX);
            const dashRight = Math.min(drawRightX, dashScreenX + dash.widthPx);
            if (dashRight > dashLeft) {
              octx.fillRect(dashLeft, dashY, dashRight - dashLeft, 1);
            }
          }
        }
      };

      if (drawBandWaterSpans) {
        for (let wIdx = 0; wIdx < band.waterSpans.length; wIdx++) {
          const ws = band.waterSpans[wIdx];
          drawWaterBodySpan(ws.startWorldX, ws.endWorldX, ws.relY, 12, ws.shimmerDashes);
        }
      }

      if (drawBandLakeSpans) {
        for (let lIdx = 0; lIdx < band.lakeSpans.length; lIdx++) {
          const lake = band.lakeSpans[lIdx];
          drawWaterBodySpan(
            lake.startWorldX,
            lake.endWorldX,
            lake.relY,
            minSafeLakeScreenY,
            lake.shimmerDashes
          );
        }
      }

      octx.restore();
    }

    // Draw the current band's non-water land silhouettes on top so the tapered shorelines naturally frame both ends of the lake/bay
    if (!hasLand) continue;

    const vertices = band.vertices;
    const totalVerts = vertices.length;
    const minScreenTopY = minRelTopY + verticalOffsetPx;
    if (minScreenTopY >= skirtBottomY) continue;

    const worldSkirtBottomY = skirtBottomY - verticalOffsetPx;

    // Collect discrete contiguous non-water land sub-spans in [startIdx .. endIdx].
    // Check `landStart > 0` and `landEnd < totalVerts - 1` (not `startIdx`/`endIdx`) for water adjacency
    // and angle each lower shoreline skirt along a gentle coastal slope (`Math.round(dropH * 1.8)`,
    // capped at ~35% of the adjacent water span width).
    const landSpans: Array<{
      polyStart: number;
      polyEnd: number;
      leftBottomWorldX: number;
      rightBottomWorldX: number;
    }> = [];
    let scanK = startIdx;
    while (scanK <= endIdx) {
      while (scanK <= endIdx && vertices[scanK].isWater) {
        scanK++;
      }
      if (scanK > endIdx) break;
      const landStart = scanK;
      while (scanK + 1 <= endIdx && !vertices[scanK + 1].isWater) {
        scanK++;
      }
      const landEnd = scanK;
      const touchesWaterLeft = landStart > 0 && vertices[landStart - 1].isWater;
      const touchesWaterRight = landEnd < totalVerts - 1 && vertices[landEnd + 1].isWater;
      const polyStart = touchesWaterLeft ? landStart - 1 : landStart;
      const polyEnd = touchesWaterRight ? landEnd + 1 : landEnd;
      if (polyEnd > polyStart) {
        const startWX = vertices[polyStart].worldX;
        const endWX = vertices[polyEnd].worldX;
        const leftDropH = Math.max(0, worldSkirtBottomY - vertices[polyStart].relY);
        const rightDropH = Math.max(0, worldSkirtBottomY - vertices[polyEnd].relY);

        let leftToeRunPx = 0;
        if (touchesWaterLeft) {
          let wLeftIdx = landStart - 1;
          while (wLeftIdx > 0 && vertices[wLeftIdx - 1].isWater) {
            wLeftIdx--;
          }
          const leftWaterSpanWidthPx = Math.max(
            PRECOMPUTED_VERTEX_STEP_PX * 2,
            startWX - vertices[wLeftIdx].worldX
          );
          const maxLeftToePx = Math.max(12, Math.round(leftWaterSpanWidthPx * 0.35));
          leftToeRunPx = Math.min(maxLeftToePx, Math.max(6, Math.round(leftDropH * 1.8)));
        }

        let rightToeRunPx = 0;
        if (touchesWaterRight) {
          let wRightIdx = landEnd + 1;
          while (wRightIdx + 1 < totalVerts && vertices[wRightIdx + 1].isWater) {
            wRightIdx++;
          }
          const rightWaterSpanWidthPx = Math.max(
            PRECOMPUTED_VERTEX_STEP_PX * 2,
            vertices[wRightIdx].worldX - endWX
          );
          const maxRightToePx = Math.max(12, Math.round(rightWaterSpanWidthPx * 0.35));
          rightToeRunPx = Math.min(maxRightToePx, Math.max(6, Math.round(rightDropH * 1.8)));
        }

        landSpans.push({
          polyStart,
          polyEnd,
          leftBottomWorldX: startWX - leftToeRunPx,
          rightBottomWorldX: endWX + rightToeRunPx,
        });
      }
      scanK = landEnd + 1;
    }

    if (landSpans.length === 0) continue;

    // Translate context by exact integer (scrollOffsetPx, verticalOffsetPx) so ALL polygons,
    // creases, canopy pockets, snowcaps, and contour steps stay 100% locked in world space!
    octx.save();
    if (dprMultiplier !== 1) {
      octx.scale(dprMultiplier, dprMultiplier);
    }
    octx.translate(scrollOffsetPx, verticalOffsetPx);

    // 3. Trace & clip to the band's continuous land-mass silhouette polygon path in world coordinates
    octx.beginPath();
    for (let ls = 0; ls < landSpans.length; ls++) {
      const { polyStart, polyEnd, leftBottomWorldX, rightBottomWorldX } = landSpans[ls];
      octx.moveTo(leftBottomWorldX, worldSkirtBottomY);
      for (let k = polyStart; k <= polyEnd; k++) {
        octx.lineTo(vertices[k].worldX, vertices[k].relY);
      }
      octx.lineTo(rightBottomWorldX, worldSkirtBottomY);
      octx.closePath();
    }

    // Build world-locked horizontal gradient across the visible world-space color stops in O(1)
    // (padded by 2 stops off-screen on each side so gradient endpoints & stops stay 100% locked to world distances)
    const stops = band.colorStops;
    const stopTopHexes = palette.colorStopTopHexes;
    const stopLowerHexes = palette.colorStopLowerHexes;
    const stopStepPx = FAR_BAND_COLOR_STOP_STEP_PX[band.bandIndex];
    let firstStopIdx = 0;
    let lastStopIdx = Math.max(0, stops.length - 1);
    if (stops.length >= 2 && stopStepPx > 0) {
      firstStopIdx = Math.max(
        0,
        Math.min(stops.length - 2, Math.floor(minVisibleWorldX / stopStepPx) - 2)
      );
      lastStopIdx = Math.max(
        firstStopIdx + 1,
        Math.min(stops.length - 1, Math.ceil(maxVisibleWorldX / stopStepPx) + 2)
      );
    }

    if (
      stops.length >= 2 &&
      stopTopHexes &&
      stopTopHexes.length === stops.length &&
      lastStopIdx > firstStopIdx &&
      typeof octx.createLinearGradient === 'function'
    ) {
      const startStop = stops[firstStopIdx];
      const endStop = stops[lastStopIdx];
      const spanDistM = Math.max(1, endStop.distM - startStop.distM);
      const horizGrad = octx.createLinearGradient(startStop.worldX, 0, endStop.worldX, 0);
      if (horizGrad && typeof horizGrad.addColorStop === 'function') {
        for (let si = firstStopIdx; si <= lastStopIdx; si++) {
          const offset = clampUnit((stops[si].distM - startStop.distM) / spanDistM);
          horizGrad.addColorStop(offset, stopTopHexes[si]);
        }
        octx.fillStyle = horizGrad;
      } else {
        octx.fillStyle = palette.shadowTopHex;
      }
    } else {
      octx.fillStyle = palette.shadowTopHex;
    }

    octx.fill();
    octx.clip();

    // Step B (for 14 km and 6 km bands): Fill richer shadowed lower-slope tone below the
    // gently undulating precomputed contour line using a world-locked horizontal gradient
    if (band.bandIndex >= 1) {
      octx.beginPath();
      for (let ls = 0; ls < landSpans.length; ls++) {
        const { polyStart, polyEnd, leftBottomWorldX, rightBottomWorldX } = landSpans[ls];
        octx.moveTo(leftBottomWorldX, worldSkirtBottomY);
        for (let k = polyStart; k <= polyEnd; k++) {
          octx.lineTo(vertices[k].worldX, vertices[k].contourRelY);
        }
        octx.lineTo(rightBottomWorldX, worldSkirtBottomY);
        octx.closePath();
      }

      if (
        stops.length >= 2 &&
        stopLowerHexes &&
        stopLowerHexes.length === stops.length &&
        lastStopIdx > firstStopIdx &&
        typeof octx.createLinearGradient === 'function'
      ) {
        const startStop = stops[firstStopIdx];
        const endStop = stops[lastStopIdx];
        const spanDistM = Math.max(1, endStop.distM - startStop.distM);
        const lowerHorizGrad = octx.createLinearGradient(startStop.worldX, 0, endStop.worldX, 0);
        if (lowerHorizGrad && typeof lowerHorizGrad.addColorStop === 'function') {
          for (let si = firstStopIdx; si <= lastStopIdx; si++) {
            const offset = clampUnit((stops[si].distM - startStop.distM) / spanDistM);
            lowerHorizGrad.addColorStop(offset, stopLowerHexes[si]);
          }
          octx.fillStyle = lowerHorizGrad;
        } else {
          octx.fillStyle = palette.lowerSlopeShadowHex;
        }
      } else {
        octx.fillStyle = palette.lowerSlopeShadowHex;
      }
      octx.fill();
    }

    // Construct band-level top-to-bottom vertical fading washes (ONE gradient per pass across the band)
    // so all ridge washes, valley hollows, woodland caps, and snow striations dissolve smoothly into the slope
    // with ZERO hard bottom polygon edges while keeping batched single-beginPath() / single-fill() speed.
    const gradTopY = Math.min(worldSkirtBottomY - 24, minRelTopY);
    const canMakeVertGrad =
      typeof octx.createLinearGradient === 'function' && worldSkirtBottomY > gradTopY;

    // 5. Soft Folded Valley Hollows (`secondaryShadowCrags`) tucked between adjacent branching ridge spines
    let cragFillStyle: string | CanvasGradient = palette.cragShadowTopRgba;
    if (canMakeVertGrad && band.secondaryShadowCrags.length > 0) {
      const cragGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
      if (cragGrad && typeof cragGrad.addColorStop === 'function') {
        cragGrad.addColorStop(0, palette.cragShadowTopRgba);
        cragGrad.addColorStop(0.72, palette.cragShadowZeroRgba);
        cragGrad.addColorStop(1, palette.cragShadowZeroRgba);
        cragFillStyle = cragGrad;
      }
    }
    drawVisiblePolygonList(
      octx,
      band.secondaryShadowCrags,
      cragFillStyle,
      minVisibleWorldX,
      maxVisibleWorldX
    );

    // 6. Faint Curved Highlight Ribs on Tall Shadowed Faces (40°-55° slope contour on 14 km & 6 km)
    drawVisiblePolygonList(
      octx,
      band.slopeHighlightRibs,
      palette.shadowRibHighlightHex,
      minVisibleWorldX,
      maxVisibleWorldX
    );

    // 7. Broad Soft Outer Light Wash (`sunlitFacets`) fading smoothly to transparent by ~68% down the band
    let litWashFillStyle: string | CanvasGradient = palette.litWashTopRgba;
    if (canMakeVertGrad && band.sunlitFacets.length > 0) {
      const litGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
      if (litGrad && typeof litGrad.addColorStop === 'function') {
        litGrad.addColorStop(0, palette.litWashTopRgba);
        litGrad.addColorStop(0.36, palette.litWashMidRgba);
        litGrad.addColorStop(0.70, palette.litWashZeroRgba);
        litGrad.addColorStop(1, palette.litWashZeroRgba);
        litWashFillStyle = litGrad;
      }
    }
    drawVisiblePolygonList(
      octx,
      band.sunlitFacets,
      litWashFillStyle,
      minVisibleWorldX,
      maxVisibleWorldX
    );

    // 7b. Narrower Branching Ridge-Spine Core Pass (`midFlankFacets`) fading smoothly to transparent by ~55% down the band
    let spineWashFillStyle: string | CanvasGradient = palette.spineWashTopRgba;
    if (canMakeVertGrad && band.midFlankFacets.length > 0) {
      const spineGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
      if (spineGrad && typeof spineGrad.addColorStop === 'function') {
        spineGrad.addColorStop(0, palette.spineWashTopRgba);
        spineGrad.addColorStop(0.28, palette.spineWashMidRgba);
        spineGrad.addColorStop(0.55, palette.spineWashZeroRgba);
        spineGrad.addColorStop(1, palette.spineWashZeroRgba);
        spineWashFillStyle = spineGrad;
      }
    }
    drawVisiblePolygonList(
      octx,
      band.midFlankFacets,
      spineWashFillStyle,
      minVisibleWorldX,
      maxVisibleWorldX
    );

    // 8. Thin Tapered Curved Shadow Creases / Gullies on Tall Sunlit Faces (40°-55° slope contour on 14 km & 6 km)
    drawVisiblePolygonList(
      octx,
      band.slopeShadowCreases,
      palette.litCreaseShadowHex,
      minVisibleWorldX,
      maxVisibleWorldX
    );

    // 9. Wide (45-110px), soft crest-anchored woodland shadow bands on the 6 km band
    if (band.woodlandCrestBands && band.woodlandCrestBands.length > 0) {
      let woodlandFillStyle: string | CanvasGradient = palette.woodlandWashTopRgba;
      if (canMakeVertGrad) {
        const woodGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
        if (woodGrad && typeof woodGrad.addColorStop === 'function') {
          woodGrad.addColorStop(0, palette.woodlandWashTopRgba);
          woodGrad.addColorStop(0.55, palette.woodlandWashZeroRgba);
          woodGrad.addColorStop(1, palette.woodlandWashZeroRgba);
          woodlandFillStyle = woodGrad;
        }
      }
      drawVisiblePolygonList(
        octx,
        band.woodlandCrestBands,
        woodlandFillStyle,
        minVisibleWorldX,
        maxVisibleWorldX
      );
    }

    // 10. Feathered Summit Snow & High-Peak Striations (translucent top-to-bottom fading vertical gradients)
    if (band.snowShadowCaps.length > 0) {
      let snowShadeFillStyle: string | CanvasGradient = palette.snowShadeTopRgba;
      if (canMakeVertGrad) {
        const snowShadeGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
        if (snowShadeGrad && typeof snowShadeGrad.addColorStop === 'function') {
          snowShadeGrad.addColorStop(0, palette.snowShadeTopRgba);
          snowShadeGrad.addColorStop(0.28, palette.snowShadeMidRgba);
          snowShadeGrad.addColorStop(0.52, palette.snowShadeBotRgba);
          snowShadeGrad.addColorStop(1, palette.snowShadeBotRgba);
          snowShadeFillStyle = snowShadeGrad;
        }
      }
      drawVisiblePolygonList(
        octx,
        band.snowShadowCaps,
        snowShadeFillStyle,
        minVisibleWorldX,
        maxVisibleWorldX
      );
    }

    if (band.snowCaps.length > 0) {
      let snowLitFillStyle: string | CanvasGradient = palette.snowLitTopRgba;
      if (canMakeVertGrad) {
        const snowLitGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
        if (snowLitGrad && typeof snowLitGrad.addColorStop === 'function') {
          snowLitGrad.addColorStop(0, palette.snowLitTopRgba);
          snowLitGrad.addColorStop(0.28, palette.snowLitMidRgba);
          snowLitGrad.addColorStop(0.52, palette.snowLitBotRgba);
          snowLitGrad.addColorStop(1, palette.snowLitBotRgba);
          snowLitFillStyle = snowLitGrad;
        }
      }
      drawVisiblePolygonList(
        octx,
        band.snowCaps,
        snowLitFillStyle,
        minVisibleWorldX,
        maxVisibleWorldX
      );
    }

    // 11. Luminous Milky Atmospheric Valley-Mist Veil Between Ranges (clipped to the band's silhouette):
    //     Transparent through the upper 45% of the band, rising gently to ~0.38 around 75% down,
    //     and peaking at ~0.78 (28 km) / ~0.58 (14 km) / ~0.32 (6 km) at the bottom so each mountain
    //     range floats out of soft valley fog behind the hills in front of it.
    const mistLeftWX = vertices[startIdx].worldX;
    const mistWidthPx = Math.max(1, vertices[endIdx].worldX - mistLeftWX);
    if (canMakeVertGrad) {
      const vertOverlayGrad = octx.createLinearGradient(0, gradTopY, 0, worldSkirtBottomY);
      if (vertOverlayGrad && typeof vertOverlayGrad.addColorStop === 'function') {
        vertOverlayGrad.addColorStop(0, palette.valleyMistZeroRgba);
        vertOverlayGrad.addColorStop(0.45, palette.valleyMistZeroRgba);
        vertOverlayGrad.addColorStop(0.75, palette.valleyMistMidRgba);
        vertOverlayGrad.addColorStop(1, palette.valleyMistBottomRgba);
        octx.fillStyle = vertOverlayGrad;
        octx.fillRect(mistLeftWX, gradTopY, mistWidthPx, worldSkirtBottomY - gradTopY);
      }
    }

    octx.restore();
  }

  // Blit offscreen canvas onto main canvas with crisp nearest-neighbor scaling
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offCanvas, 0, 0, offW, offH, 0, 0, width, height);
  ctx.restore();
  return true;
}
