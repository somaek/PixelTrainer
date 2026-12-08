/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  CourseRoute,
  CourseSector,
  RouteTheme,
  RaceFinisher,
  NeutralPaceCarState,
  FarTerrainProfile,
} from './types.ts';
import {
  getSectorAtDistance,
  getElevationAtDistance,
  getActiveRoute,
  TRACK_TOTAL_DISTANCE_METERS,
  getCourseElevationBounds,
  computeTargetElevRatio,
  stepSmoothedElevRatio,
} from './track.ts';
import { resolveCourseFeedStations } from './nutrition.ts';
import { resolveRouteBanners, KOM_CATEGORY_LABELS, STAGE_RACE_JERSEY_META } from './stageRace.ts';
import { drawCyclistV2, resolveRiderOnRoadPacelineBadge } from './cyclistRendererV2.ts';
import { drawCourseBuildings } from './buildingRenderer.ts';
import { drawRoadsideCrowds } from './crowdRenderer.ts';
import { drawFarTerrainRidges, selectDistantFarBands } from './farTerrainRenderer.ts';
import {
  drawMidTerrain,
  drawRoadsideDropOffParapets,
  formatMidLayerToggleToast,
  resolveVisibleRoadsideDropOffSpans,
  sampleDropOffVergeSuppression,
  VisibleRoadsideDropOffSpan,
} from './midTerrainRenderer.ts';
import { ensureFarTerrainForCourse, isValidFarTerrainProfile } from './farTerrainSampler.ts';

export { formatMidLayerToggleToast };
import {
  computeHorizonLayout,
  getGroundPalette,
  getAtmosphericPerspectiveStyle,
  getCachedTerrainTiles,
  createScrolledPattern,
  fillSlopedTerrainRibbon,
  drawShearedAtSlope,
  drawGroundContactShadow,
  drawAtmosphericHorizonMist,
  drawContouredVergeHorizonRim,
  drawGravelRoadShoulders,
  drawForegroundParallaxPassby,
  drawRoadSurfaceTransitionSeam,
  resolveRoadsidePaletteKey,
  RoadSurfaceType,
} from './pixelTerrain.ts';
import {
  FAR_LAYER_OPTIONS,
  MID_LAYER_OPTIONS,
  SCENERY_PRESETS,
  getSceneryPreset,
  resolveCourseSceneryConfig,
} from './scenerySelector.ts';

/**
 * 16-bit side-scroller horizontal parallax speed ratios relative to 1.0x road surface pixel speed.
 * - Far Background (Mountains): 0.05x road speed
 * - Midground (Hills/Trees): 0.20x road speed
 */
export const PARALLAX_FAR_SPEED_RATIO = 0.05;
export const PARALLAX_MID_SPEED_RATIO = 0.20;

export function computeParallaxLayerScrollPx(
  sceneryDistanceMeters: number,
  pixelsPerMeter: number,
  speedRatio: number
): number {
  return sceneryDistanceMeters * pixelsPerMeter * speedRatio;
}

const decoupledLayerImages = new Map<string, HTMLImageElement>();

export function resolveAssetUrl(path: string): string {
  if (!path) return '';
  if (/^https?:\/\//i.test(path) || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  const baseUrl =
    typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL
      ? (import.meta as unknown as { env?: { BASE_URL?: string } }).env!.BASE_URL!
      : '/';
  const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const cleanRel = path.replace(/^\/+/, '');
  return `${cleanBase}${cleanRel}`;
}

function loadThemeImage(src: string): HTMLImageElement | null {
  if (typeof Image === 'undefined' || !src) return null;
  const existing = decoupledLayerImages.get(src);
  if (existing) return existing;
  const img = new Image();
  const primaryUrl = resolveAssetUrl(src);
  img.src = primaryUrl;
  img.onerror = () => {
    const fallback = src.startsWith('/') ? src : `/${src}`;
    if (img.src !== fallback && !img.src.endsWith(fallback)) {
      img.src = fallback;
    }
  };
  decoupledLayerImages.set(src, img);
  return img;
}

export function reloadThemeBackgroundImages(): void {
  if (typeof Image === 'undefined') return;
  decoupledLayerImages.clear();
  for (const opt of FAR_LAYER_OPTIONS) {
    loadThemeImage(opt.path);
  }
  for (const opt of MID_LAYER_OPTIONS) {
    loadThemeImage(opt.path);
  }
}

if (typeof Image !== 'undefined') {
  reloadThemeBackgroundImages();
}

function isImageReady(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
}

function getLayerImageForTheme(theme: RouteTheme, layer: 'far' | 'mid'): HTMLImageElement | null {
  const activeRoute = getActiveRoute();
  const cfg = resolveCourseSceneryConfig(activeRoute, theme);
  const path = layer === 'far' ? cfg.farLayer : cfg.midLayer;
  return loadThemeImage(path);
}

interface CachedParallaxCanvas {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

const parallaxScaledCache = new Map<string, CachedParallaxCanvas>();

function getOrCreateScaledParallaxCanvas(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
  atmosphericOverlayRgba?: string
): HTMLCanvasElement | HTMLImageElement {
  if (typeof document === 'undefined') return img;
  if (!atmosphericOverlayRgba && img.naturalWidth === targetW && img.naturalHeight === targetH) {
    return img;
  }
  const key = `${img.src}_${targetW}_${targetH}_nn_${atmosphericOverlayRgba || 'none'}`;
  const cached = parallaxScaledCache.get(key);
  if (cached && cached.width === targetW && cached.height === targetH) {
    return cached.canvas;
  }

  try {
    const offscreen = document.createElement('canvas');
    offscreen.width = targetW;
    offscreen.height = targetH;
    const offCtx = offscreen.getContext('2d');
    if (offCtx) {
      offCtx.imageSmoothingEnabled = false;
      offCtx.drawImage(img, 0, 0, targetW, targetH);
      if (atmosphericOverlayRgba) {
        // Tint only opaque terrain/mountain pixels via source-atop so transparent sky stays untouched
        offCtx.globalCompositeOperation = 'source-atop';
        offCtx.fillStyle = atmosphericOverlayRgba;
        offCtx.fillRect(0, 0, targetW, targetH);
        offCtx.globalCompositeOperation = 'source-over';
      }
      parallaxScaledCache.set(key, {
        canvas: offscreen,
        width: targetW,
        height: targetH,
      });
      if (parallaxScaledCache.size > 48) {
        const firstKey = parallaxScaledCache.keys().next().value;
        if (firstKey) parallaxScaledCache.delete(firstKey);
      }
      return offscreen;
    }
  } catch {
    // Fall back to original image
  }
  return img;
}

export function computeRoadsidePropScreenX(
  propScrollMeters: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number
): number {
  return cameraX + (propScrollMeters - sceneryDistance) * pixelsPerMeter;
}

function drawTiledParallaxImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  width: number,
  height: number,
  scrollPx: number,
  anchorBottomY: number,
  targetRenderHeight: number,
  atmosphericOverlayRgba?: string
) {
  if (width <= 0 || height <= 0 || !img.naturalWidth || !img.naturalHeight) return;

  const drawH = Math.max(1, Math.round(targetRenderHeight));
  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const drawW = Math.max(1, Math.round(drawH * aspect));
  const drawY = anchorBottomY - drawH;
  const scrollX = ((scrollPx % drawW) + drawW) % drawW;
  const startX = -scrollX;

  const tileSource = getOrCreateScaledParallaxCanvas(
    img,
    drawW,
    drawH,
    atmosphericOverlayRgba
  );

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  for (let x = startX; x < width; x += drawW) {
    ctx.drawImage(tileSource, x, drawY, drawW, drawH);
  }
  ctx.restore();
}

export interface SceneBlendState {
  fromTheme: RouteTheme;
  toTheme: RouteTheme;
  fromRoadType: 'tarmac' | 'cobbles' | 'sterrato';
  toRoadType: 'tarmac' | 'cobbles' | 'sterrato';
  blendT: number;
}

function resolveSectorThemeAndRoad(
  sector: CourseSector | undefined,
  routeTheme?: RouteTheme
): { theme: RouteTheme; roadType: 'tarmac' | 'cobbles' | 'sterrato' } {
  const theme: RouteTheme =
    sector?.theme ||
    routeTheme ||
    (sector && (sector.category === 'hc' || sector.category === 'cat1' || sector.category === 'cat2')
      ? 'alpine'
      : 'classic');
  const roadType: 'tarmac' | 'cobbles' | 'sterrato' =
    sector?.roadType ||
    (theme === 'roubaix' || theme === 'northern-classics'
      ? 'cobbles'
      : theme === 'strade' || theme === 'tuscany'
        ? 'sterrato'
        : 'tarmac');
  return { theme, roadType };
}

const EMPTY_COURSE_SECTORS: readonly CourseSector[] = [];
const SORTED_ROUTE_SECTORS_CACHE = new WeakMap<
  CourseSector[],
  { len: number; firstStart: number; lastStart: number; sorted: CourseSector[] }
>();

function getSortedRouteSectors(sectors?: CourseSector[] | null): readonly CourseSector[] {
  if (!sectors || sectors.length === 0) return EMPTY_COURSE_SECTORS;
  const len = sectors.length;
  if (len === 1) return sectors;

  let alreadySorted = true;
  for (let i = 1; i < len; i++) {
    if (sectors[i].startKm < sectors[i - 1].startKm) {
      alreadySorted = false;
      break;
    }
  }
  if (alreadySorted) return sectors;

  const firstStart = sectors[0].startKm;
  const lastStart = sectors[len - 1].startKm;
  const cached = SORTED_ROUTE_SECTORS_CACHE.get(sectors);
  if (
    cached &&
    cached.len === len &&
    cached.firstStart === firstStart &&
    cached.lastStart === lastStart
  ) {
    return cached.sorted;
  }

  const sorted = [...sectors].sort((a, b) => a.startKm - b.startKm);
  SORTED_ROUTE_SECTORS_CACHE.set(sectors, { len, firstStart, lastStart, sorted });
  return sorted;
}

/**
 * Resolves smoothstep crossfade parameters across a 400m window (±200m) centered on sector boundaries.
 */
export function resolveSceneBlend(distanceMeters: number, routeOverride?: CourseRoute | null): SceneBlendState {
  const route = routeOverride ?? getActiveRoute();
  const sectors = getSortedRouteSectors(route?.sectors);

  if (sectors.length >= 2) {
    for (let i = 0; i < sectors.length - 1; i++) {
      const fromSector = sectors[i];
      const toSector = sectors[i + 1];
      const boundaryMeters = fromSector.endKm * 1000;
      const fromSpanMeters = Math.max(20, (fromSector.endKm - fromSector.startKm) * 1000);
      const toSpanMeters = Math.max(20, (toSector.endKm - toSector.startKm) * 1000);
      const halfWindow = Math.max(10, Math.min(200, fromSpanMeters * 0.45, toSpanMeters * 0.45));

      if (distanceMeters >= boundaryMeters - halfWindow && distanceMeters <= boundaryMeters + halfWindow) {
        const fromVis = resolveSectorThemeAndRoad(fromSector, route?.theme);
        const toVis = resolveSectorThemeAndRoad(toSector, route?.theme);
        if (fromVis.theme === toVis.theme && fromVis.roadType === toVis.roadType) {
          return {
            fromTheme: fromVis.theme,
            toTheme: toVis.theme,
            fromRoadType: fromVis.roadType,
            toRoadType: toVis.roadType,
            blendT: 0,
          };
        }
        const rawT = Math.max(0, Math.min(1, (distanceMeters - (boundaryMeters - halfWindow)) / (2 * halfWindow)));
        const blendT = rawT * rawT * (3 - 2 * rawT);
        return {
          fromTheme: fromVis.theme,
          toTheme: toVis.theme,
          fromRoadType: fromVis.roadType,
          toRoadType: toVis.roadType,
          blendT,
        };
      }
    }
  }

  const distanceKm = distanceMeters / 1000;
  const matchedSector =
    sectors.find((s) => distanceKm >= s.startKm && distanceKm <= s.endKm) ||
    sectors[sectors.length - 1] ||
    getSectorAtDistance(distanceMeters);
  const vis = resolveSectorThemeAndRoad(matchedSector, route?.theme);

  return {
    fromTheme: vis.theme,
    toTheme: vis.theme,
    fromRoadType: vis.roadType,
    toRoadType: vis.roadType,
    blendT: 0,
  };
}

export function lerpHexColor(hexA: string, hexB: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0.001 || hexA === hexB) return hexA;
  if (clamped >= 0.999) return hexB;

  const parse = (hex: string): [number, number, number] => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return [128, 128, 128];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };

  const [r1, g1, b1] = parse(hexA);
  const [r2, g2, b2] = parse(hexB);
  const r = Math.round(r1 + (r2 - r1) * clamped);
  const g = Math.round(g1 + (g2 - g1) * clamped);
  const b = Math.round(b1 + (b2 - b1) * clamped);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export interface VisibleSceneSpan {
  theme: RouteTheme;
  roadsideTheme: RouteTheme;
  roadType: RoadSurfaceType;
  startMeters: number;
  endMeters: number;
  startScreenX: number;
  endScreenX: number;
  hasLeftBoundary: boolean;
  leftBoundaryScreenX: number;
  leftBoundaryMeters: number;
  prevRoadType?: RoadSurfaceType;
}

export interface RoadSurfaceBoundary {
  boundaryMeters: number;
  screenX: number;
  fromRoadType: RoadSurfaceType;
  toRoadType: RoadSurfaceType;
}

interface HorizontalRange {
  minX: number;
  maxX: number;
}

interface FeatheredWipeBuffers {
  layerCanvas: HTMLCanvasElement;
  layerCtx: CanvasRenderingContext2D;
  scratchCanvas: HTMLCanvasElement;
  scratchCtx: CanvasRenderingContext2D;
  width: number;
  height: number;
}

let cachedWipeBuffers: FeatheredWipeBuffers | null = null;

function getFeatheredWipeBuffers(width: number, height: number): FeatheredWipeBuffers | null {
  if (typeof document === 'undefined' || width <= 0 || height <= 0) return null;
  const targetW = Math.ceil(width);
  const targetH = Math.ceil(height);
  if (
    cachedWipeBuffers &&
    cachedWipeBuffers.width === targetW &&
    cachedWipeBuffers.height === targetH
  ) {
    return cachedWipeBuffers;
  }

  try {
    const layerCanvas = cachedWipeBuffers?.layerCanvas ?? document.createElement('canvas');
    const scratchCanvas = cachedWipeBuffers?.scratchCanvas ?? document.createElement('canvas');
    layerCanvas.width = targetW;
    layerCanvas.height = targetH;
    scratchCanvas.width = targetW;
    scratchCanvas.height = targetH;
    const layerCtx = layerCanvas.getContext('2d');
    const scratchCtx = scratchCanvas.getContext('2d');
    if (!layerCtx || !scratchCtx) return null;
    layerCtx.imageSmoothingEnabled = false;
    scratchCtx.imageSmoothingEnabled = false;
    cachedWipeBuffers = {
      layerCanvas,
      layerCtx,
      scratchCanvas,
      scratchCtx,
      width: targetW,
      height: targetH,
    };
    return cachedWipeBuffers;
  } catch {
    return null;
  }
}

/**
 * Resolves the ordered list of course sector visual spans currently visible on screen,
 * anchored to exact road scroll speed via `computeBannerScreenX`. Adjacent sectors with
 * identical visual properties (theme, roadside texture, and road surface) are merged so
 * invisible sector boundaries never trigger unnecessary wipe passes.
 */
export function resolveVisibleSceneSpans(params: {
  route?: CourseRoute | null;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  width: number;
  scrollMultiplier?: number;
  marginPx?: number;
}): VisibleSceneSpan[] {
  const {
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    width,
    scrollMultiplier = SCENERY_SCROLL_MULTIPLIER,
    marginPx = 220,
  } = params;
  const route = params.route !== undefined ? params.route : getActiveRoute();
  const sectors = getSortedRouteSectors(route?.sectors);

  if (sectors.length === 0) {
    const vis = resolveSectorThemeAndRoad(getSectorAtDistance(cameraDistance), route?.theme);
    const roadsideTheme = resolveCourseSceneryConfig(route, vis.theme).roadsideTexture;
    return [
      {
        theme: vis.theme,
        roadsideTheme,
        roadType: vis.roadType,
        startMeters: -Infinity,
        endMeters: Infinity,
        startScreenX: -Infinity,
        endScreenX: Infinity,
        hasLeftBoundary: false,
        leftBoundaryScreenX: NaN,
        leftBoundaryMeters: NaN,
      },
    ];
  }

  interface MergedSpan {
    theme: RouteTheme;
    roadsideTheme: RouteTheme;
    roadType: RoadSurfaceType;
    startMeters: number;
    endMeters: number;
  }

  const merged: MergedSpan[] = [];
  for (const sector of sectors) {
    const vis = resolveSectorThemeAndRoad(sector, route?.theme);
    const roadsideTheme = resolveCourseSceneryConfig(route, vis.theme).roadsideTexture;
    const startMeters = sector.startKm * 1000;
    const endMeters = Math.max(startMeters, sector.endKm * 1000);
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.theme === vis.theme &&
      prev.roadsideTheme === roadsideTheme &&
      prev.roadType === vis.roadType
    ) {
      prev.endMeters = Math.max(prev.endMeters, endMeters);
    } else {
      if (prev) {
        // Keep adjacent merged spans strictly contiguous with zero gap
        prev.endMeters = startMeters;
      }
      merged.push({
        theme: vis.theme,
        roadsideTheme,
        roadType: vis.roadType,
        startMeters,
        endMeters,
      });
    }
  }

  const visible: VisibleSceneSpan[] = [];
  for (let i = 0; i < merged.length; i++) {
    const span = merged[i];
    const isFirst = i === 0;
    const isLast = i === merged.length - 1;
    const startScreenX = isFirst
      ? -Infinity
      : computeBannerScreenX(span.startMeters, cameraDistance, cameraX, pixelsPerMeter, scrollMultiplier);
    const endScreenX = isLast
      ? Infinity
      : computeBannerScreenX(span.endMeters, cameraDistance, cameraX, pixelsPerMeter, scrollMultiplier);

    if (endScreenX > -marginPx && startScreenX < width + marginPx) {
      visible.push({
        theme: span.theme,
        roadsideTheme: span.roadsideTheme,
        roadType: span.roadType,
        startMeters: isFirst ? -Infinity : span.startMeters,
        endMeters: isLast ? Infinity : span.endMeters,
        startScreenX,
        endScreenX,
        hasLeftBoundary: false,
        leftBoundaryScreenX: NaN,
        leftBoundaryMeters: NaN,
      });
    }
  }

  if (visible.length === 0) {
    // Fallback if cameraDistance lies outside finite bounds (should not occur due to ±Infinity extension)
    const fallback = cameraDistance <= merged[0].startMeters ? merged[0] : merged[merged.length - 1];
    return [
      {
        theme: fallback.theme,
        roadsideTheme: fallback.roadsideTheme,
        roadType: fallback.roadType,
        startMeters: -Infinity,
        endMeters: Infinity,
        startScreenX: -Infinity,
        endScreenX: Infinity,
        hasLeftBoundary: false,
        leftBoundaryScreenX: NaN,
        leftBoundaryMeters: NaN,
      },
    ];
  }

  // Normalize boundary links across visible spans
  visible[0].startScreenX = -Infinity;
  visible[visible.length - 1].endScreenX = Infinity;
  for (let i = 1; i < visible.length; i++) {
    visible[i].hasLeftBoundary = true;
    visible[i].leftBoundaryScreenX = visible[i].startScreenX;
    visible[i].leftBoundaryMeters = visible[i].startMeters;
    visible[i].prevRoadType = visible[i - 1].roadType;
  }

  return visible;
}

/**
 * Collapses adjacent VisibleSceneSpans that share the same layer-specific visual key so
 * layers unaffected by a boundary (e.g., background mountains during a tarmac-to-sterrato
 * road-only change) stay on the zero-overhead single-pass path.
 */
export function collapseSceneSpans(
  spans: VisibleSceneSpan[],
  keyFn: (span: VisibleSceneSpan) => string
): VisibleSceneSpan[] {
  if (spans.length <= 1) return spans;
  const out: VisibleSceneSpan[] = [];
  for (const span of spans) {
    const key = keyFn(span);
    const prev = out[out.length - 1];
    if (prev && keyFn(prev) === key) {
      prev.endMeters = span.endMeters;
      prev.endScreenX = span.endScreenX;
    } else {
      out.push({ ...span });
    }
  }
  if (out.length > 0) {
    out[0].hasLeftBoundary = false;
    out[0].leftBoundaryScreenX = NaN;
    out[0].leftBoundaryMeters = NaN;
    out[0].prevRoadType = undefined;
    out[0].startScreenX = -Infinity;
    out[out.length - 1].endScreenX = Infinity;
    for (let i = 1; i < out.length; i++) {
      out[i].hasLeftBoundary = true;
      out[i].leftBoundaryScreenX = out[i].startScreenX;
      out[i].leftBoundaryMeters = out[i].startMeters;
      out[i].prevRoadType = out[i - 1].roadType;
    }
  }
  return out;
}

/**
 * Computes clamped left/right feather half-widths for each span so adjacent feathers on
 * short sectors never overlap past each other (guaranteeing exact convex alpha sum = 1).
 */
export function computeSpanFeatherHalfWidths(
  spans: VisibleSceneSpan[],
  requestedHalfPx: number
): Array<{ leftHalf: number; rightHalf: number }> {
  const baseHalf = Math.max(0, requestedHalfPx);
  const n = spans.length;
  if (n <= 1) {
    return spans.map(() => ({ leftHalf: 0, rightHalf: 0 }));
  }

  // Compute safe half-width for each internal boundary i (between span i-1 and span i)
  const boundaryHalves: number[] = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const prevSpan = spans[i - 1];
    const currSpan = spans[i];
    const prevWidth =
      Number.isFinite(prevSpan.startScreenX) && Number.isFinite(prevSpan.endScreenX)
        ? Math.max(0, prevSpan.endScreenX - prevSpan.startScreenX)
        : Infinity;
    const currWidth =
      Number.isFinite(currSpan.startScreenX) && Number.isFinite(currSpan.endScreenX)
        ? Math.max(0, currSpan.endScreenX - currSpan.startScreenX)
        : Infinity;
    boundaryHalves[i] = Math.min(baseHalf, prevWidth * 0.48, currWidth * 0.48);
  }

  return spans.map((_, idx) => ({
    leftHalf: idx > 0 ? boundaryHalves[idx] : 0,
    rightHalf: idx < n - 1 ? boundaryHalves[idx + 1] : 0,
  }));
}

/**
 * Extracts all visible boundaries where the road surface changes (tarmac/cobbles/sterrato).
 */
export function resolveRoadSurfaceBoundaries(
  spans: VisibleSceneSpan[],
  width: number,
  marginPx: number = 40
): RoadSurfaceBoundary[] {
  const result: RoadSurfaceBoundary[] = [];
  for (let i = 1; i < spans.length; i++) {
    const prev = spans[i - 1];
    const curr = spans[i];
    if (prev.roadType !== curr.roadType && Number.isFinite(curr.leftBoundaryScreenX)) {
      if (curr.leftBoundaryScreenX >= -marginPx && curr.leftBoundaryScreenX <= width + marginPx) {
        result.push({
          boundaryMeters: curr.leftBoundaryMeters,
          screenX: curr.leftBoundaryScreenX,
          fromRoadType: prev.roadType,
          toRoadType: curr.roadType,
        });
      }
    }
  }
  return result;
}

export interface SpanFeatherGradientSpec {
  gradStart: number;
  gradEnd: number;
  stops: Array<{ offset: number; alpha: number }>;
}

/**
 * Builds a single full-span horizontal alpha gradient specification across `[drawLeft, drawRight]`
 * so `destination-in` preserves 100% opacity (`alpha = 1`) across the entire body of the span
 * while smoothly feathering `0 -> 1` on `hasLeft` and `1 -> 0` on `hasRight`.
 */
export function buildSpanFeatherGradientStops(params: {
  drawLeft: number;
  drawRight: number;
  startScreenX: number;
  endScreenX: number;
  hasLeft: boolean;
  hasRight: boolean;
  leftHalf: number;
  rightHalf: number;
}): SpanFeatherGradientSpec {
  const {
    drawLeft,
    drawRight,
    startScreenX: lx,
    endScreenX: rx,
    hasLeft,
    hasRight,
    leftHalf,
    rightHalf,
  } = params;

  const leftStart = hasLeft ? lx - leftHalf : drawLeft;
  const leftEnd = hasLeft ? lx + leftHalf : drawLeft;
  const rightStart = hasRight ? rx - rightHalf : drawRight;
  const rightEnd = hasRight ? rx + rightHalf : drawRight;

  const gradStart = Math.min(drawLeft, leftStart, rightStart);
  const gradEnd = Math.max(drawRight, leftEnd, rightEnd, gradStart + 1);
  const gradSpan = Math.max(1, gradEnd - gradStart);

  const rawStops: Array<{ offset: number; alpha: number }> = [];
  let lastOffset = 0;
  const pushStop = (x: number, alpha: number) => {
    const raw = (x - gradStart) / gradSpan;
    const clamped = Math.max(lastOffset, Math.min(1, raw));
    lastOffset = clamped;
    rawStops.push({ offset: clamped, alpha });
  };

  if (hasLeft) {
    if (leftHalf > 0.5) {
      pushStop(gradStart, 0);
      pushStop(lx - leftHalf, 0);
      pushStop(lx - leftHalf * 0.5, 0.15625);
      pushStop(lx, 0.5);
      pushStop(lx + leftHalf * 0.5, 0.84375);
      pushStop(lx + leftHalf, 1);
    } else {
      pushStop(gradStart, 0);
      pushStop(lx, 0);
      pushStop(lx + 0.01, 1);
    }
  } else {
    pushStop(gradStart, 1);
  }

  if (hasRight) {
    if (rightHalf > 0.5) {
      pushStop(rx - rightHalf, 1);
      pushStop(rx - rightHalf * 0.5, 0.84375);
      pushStop(rx, 0.5);
      pushStop(rx + rightHalf * 0.5, 0.15625);
      pushStop(rx + rightHalf, 0);
      pushStop(gradEnd, 0);
    } else {
      pushStop(rx - 0.01, 1);
      pushStop(rx, 0);
      pushStop(gradEnd, 0);
    }
  } else {
    pushStop(gradEnd, 1);
  }

  return { gradStart, gradEnd, stops: rawStops };
}

/**
 * Evaluates a `SpanFeatherGradientSpec` at screen coordinate `x` (used by unit tests to verify
 * full-screen opacity preservation and complementary alpha conservation across boundaries).
 */
export function evaluateSpanFeatherAlphaAtX(spec: SpanFeatherGradientSpec, x: number): number {
  const { gradStart, gradEnd, stops } = spec;
  if (stops.length === 0) return 1;
  const t = Math.max(0, Math.min(1, (x - gradStart) / Math.max(1, gradEnd - gradStart)));
  if (t <= stops[0].offset) return stops[0].alpha;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a.offset && t <= b.offset) {
      const span = b.offset - a.offset;
      if (span <= 1e-9) return b.alpha;
      const localT = (t - a.offset) / span;
      return a.alpha + (b.alpha - a.alpha) * localT;
    }
  }
  return stops[stops.length - 1].alpha;
}

/**
 * Renders one or more horizontal scene spans with symmetric smoothstep feathered alpha edges.
 * - Single visible span: draws directly onto `ctx` (zero overhead).
 * - Multiple spans: draws each span into a pooled scratch canvas, applies a single full-span
 *   smoothstep `destination-in` alpha mask across `[drawLeft, drawRight]` (keeping the entire
 *   body of each span 100% opaque while feathering only the boundary seam), accumulates
 *   premultiplied RGBA via `'lighter'` into a pooled layer buffer, then composites onto `ctx`.
 */
function drawFeatheredHorizontalSpans(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  spans: VisibleSceneSpan[],
  featherHalfPx: number,
  drawSpan: (targetCtx: CanvasRenderingContext2D, span: VisibleSceneSpan) => void,
  yBounds?: { top: number; bottom: number }
) {
  if (spans.length === 0 || width <= 0 || height <= 0) return;
  if (spans.length === 1) {
    drawSpan(ctx, spans[0]);
    return;
  }

  const buffers = getFeatheredWipeBuffers(width, height);
  if (!buffers) {
    drawSpan(ctx, spans[spans.length - 1]);
    return;
  }

  const { layerCanvas, layerCtx, scratchCanvas, scratchCtx } = buffers;
  const clearY = yBounds ? Math.max(0, Math.floor(yBounds.top)) : 0;
  const clearBottom = yBounds ? Math.min(height, Math.ceil(yBounds.bottom)) : height;
  const clearH = Math.max(0, clearBottom - clearY);
  if (clearH <= 0) return;

  layerCtx.save();
  layerCtx.globalCompositeOperation = 'source-over';
  layerCtx.clearRect(0, clearY, width, clearH);

  const feathers = computeSpanFeatherHalfWidths(spans, featherHalfPx);

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const { leftHalf, rightHalf } = feathers[i];
    const hasLeft = i > 0 && Number.isFinite(span.startScreenX);
    const hasRight = i < spans.length - 1 && Number.isFinite(span.endScreenX);

    const drawLeft = hasLeft ? Math.max(0, Math.floor(span.startScreenX - leftHalf) - 2) : 0;
    const drawRight = hasRight
      ? Math.min(width, Math.ceil(span.endScreenX + rightHalf) + 2)
      : width;
    const drawW = drawRight - drawLeft;
    if (drawW <= 0) continue;

    // 1. Render span strictly inside its active clipped region on scratchCtx
    scratchCtx.save();
    scratchCtx.globalCompositeOperation = 'source-over';
    scratchCtx.clearRect(drawLeft, clearY, drawW, clearH);
    scratchCtx.beginPath();
    scratchCtx.rect(drawLeft, clearY, drawW, clearH);
    scratchCtx.clip();
    scratchCtx.imageSmoothingEnabled = false;
    drawSpan(scratchCtx, span);

    // 2. Apply a single full-span destination-in gradient across [drawLeft, drawRight]
    // so the entire body of the span remains 100% opaque and only the boundary seam feathers.
    if (hasLeft || hasRight) {
      const spec = buildSpanFeatherGradientStops({
        drawLeft,
        drawRight,
        startScreenX: span.startScreenX,
        endScreenX: span.endScreenX,
        hasLeft,
        hasRight,
        leftHalf,
        rightHalf,
      });
      const grad = scratchCtx.createLinearGradient(spec.gradStart, 0, spec.gradEnd, 0);
      for (const stop of spec.stops) {
        grad.addColorStop(stop.offset, `rgba(0,0,0,${stop.alpha})`);
      }
      scratchCtx.globalCompositeOperation = 'destination-in';
      scratchCtx.fillStyle = grad;
      scratchCtx.fillRect(drawLeft, clearY, drawW, clearH);
    }
    scratchCtx.restore();

    // 3. Accumulate into layerCtx using 'lighter' so complementary masks sum to exact 1.0 alpha
    layerCtx.globalCompositeOperation = i === 0 ? 'source-over' : 'lighter';
    layerCtx.drawImage(
      scratchCanvas,
      drawLeft,
      clearY,
      drawW,
      clearH,
      drawLeft,
      clearY,
      drawW,
      clearH
    );
  }

  layerCtx.restore();

  // 4. Composite unified feathered layer onto main canvas
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(layerCanvas, 0, clearY, width, clearH, 0, clearY, width, clearH);
  ctx.restore();
}

export interface RenderContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  cameraDistance: number; // Center camera on player or selected rider
  riders: RiderState[];
  selectedRiderId: string;
  zoom?: number; // Zoom level: 0.45 to 2.2 (default 1.0)
  finishLineDistance?: number;
  finishers?: RaceFinisher[];
  sceneryScrollMultiplier?: number; // 1.0x in Simulation Mode, 2.0x in Smart Trainer Mode
  paceCar?: NeutralPaceCarState;
  neutralEndMeters?: number;
  useCyclistV2?: boolean;
  useSatelliteFar?: boolean;
  useProceduralMid?: boolean;
  roadBaselineOffsetY?: number;
}

/**
 * Computes upward 2D road framing shift (px) so cyclists sit cleanly above the
 * bottom overlaid elevation profile when the HUD is visible, and returns 0 when HUD is hidden.
 */
export function compute2DHudRoadOffsetY(viewportHeight: number, hudVisible: boolean): number {
  if (!hudVisible || !Number.isFinite(viewportHeight) || viewportHeight <= 0) return 0;
  return Math.round(Math.max(60, Math.min(88, viewportHeight * 0.095)));
}

const farTerrainTriggeredRoutes = new Set<string>();

/**
 * Formats the corner toast message when toggling `B` so the user can see at a glance whether
 * the active course is rendering cached satellite ridges (with band count) or falling back to `far-*.png`.
 */
export function formatFarLayerToggleToast(
  useSatelliteFar: boolean,
  route: CourseRoute | null | undefined = getActiveRoute()
): string {
  if (!useSatelliteFar) {
    return 'Far: Static PNG';
  }
  const distantBands = route?.farTerrain?.bands
    ? selectDistantFarBands(route.farTerrain.bands)
    : [];
  if (distantBands.length > 0) {
    return `Far: Satellite Ridges (${distantBands.length} bands)`;
  }
  return 'Far: Satellite Ridges (fallback → Static PNG)';
}

/**
 * Clears the cached `farTerrain` for `route` (defaulting to the active course) and re-samples it
 * fresh in the background (`Shift+B` debug helper).
 */
export async function resampleActiveCourseFarTerrain(
  route: CourseRoute | null | undefined = getActiveRoute()
): Promise<FarTerrainProfile | null> {
  if (!route) return null;
  const triggerKey = route.id || route.name || 'active-route';
  farTerrainTriggeredRoutes.delete(triggerKey);
  delete route.farTerrain;
  return ensureFarTerrainForCourse(route, { forceRefresh: true });
}

let smoothedElevRatio = 0;
let elevRatioInitialized = false;
let lastElevRatioRouteId: string | null = null;

export function resetSmoothedTilt(_initialAngle = 0) {
  smoothedElevRatio = 0;
  elevRatioInitialized = false;
  lastElevRatioRouteId = null;
}

// Recognized multi-word surname prefixes in professional cycling (pre-padded for substring matching)
const SURNAME_PREFIX_PATTERNS = [
  " van 't ",
  ' van der ',
  ' van den ',
  ' van de ',
  ' van ',
  ' de la ',
  ' de los ',
  ' del ',
  ' de ',
  ' der ',
  ' den ',
  ' von ',
  ' du ',
  ' da ',
  ' di ',
  ' la ',
  ' le ',
] as const;

const RIDER_LAST_NAME_CACHE = new Map<string, string>();
const MAX_RIDER_LAST_NAME_CACHE = 2048;

/**
 * Extracts a cyclist's last name from their full name, respecting multi-word surnames (e.g. "van Aert", "van der Poel", "Van Wilder", "de Jong", "Paret-Peintre").
 */
export function getRiderLastName(fullName: string): string {
  if (!fullName) return '';
  const cached = RIDER_LAST_NAME_CACHE.get(fullName);
  if (cached !== undefined) return cached;

  const trimmed = fullName.trim();
  const parts = trimmed.split(/\s+/);
  let result: string;
  if (parts.length <= 1) {
    result = trimmed;
  } else {
    const lower = trimmed.toLowerCase();
    result = parts[parts.length - 1];
    for (let i = 0; i < SURNAME_PREFIX_PATTERNS.length; i++) {
      const matchIdx = lower.lastIndexOf(SURNAME_PREFIX_PATTERNS[i]);
      if (matchIdx !== -1) {
        result = trimmed.substring(matchIdx + 1);
        break;
      }
    }
  }

  if (RIDER_LAST_NAME_CACHE.size >= MAX_RIDER_LAST_NAME_CACHE) {
    RIDER_LAST_NAME_CACHE.clear();
  }
  RIDER_LAST_NAME_CACHE.set(fullName, result);
  return result;
}

/**
 * Locks camera distance at the finish line once the active/viewed rider finishes
 * so the viewport remains stationary to watch the rest of the field cross the line.
 */
export function computeRaceCameraDistance(
  activeRider: Pick<RiderState, 'distance' | 'hasFinished'> | undefined,
  finishLineDistanceMeters: number
): number {
  if (!activeRider) return 0;
  if (activeRider.hasFinished || activeRider.distance >= finishLineDistanceMeters) {
    return finishLineDistanceMeters;
  }
  return activeRider.distance;
}

/**
 * Hit-tests canvas coordinates against rendered user-squad teammate sprites using
 * identical projection math as `renderRaceScene` / `drawPixelCyclist`.
 */
export function findClickedUserTeammateAtPoint(params: {
  x: number;
  y: number;
  width: number;
  height: number;
  cameraDistance: number;
  riders: RiderState[];
  zoom?: number;
  userTeamName?: string;
  roadBaselineOffsetY?: number;
}): RiderState | null {
  const { x, y, width, height, cameraDistance, riders, userTeamName } = params;
  if (width <= 0 || height <= 0 || riders.length === 0) return null;

  const zoom = Math.max(0.45, Math.min(2.2, params.zoom ?? 1.0));
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24 * zoom;
  const roadOffsetY = Math.max(0, Math.min(height * 0.16, params.roadBaselineOffsetY ?? 0));
  const baseRoadY = height * 0.62 - roadOffsetY;
  const roadThickness = Math.round(52 * Math.max(0.72, Math.min(1.30, zoom)));
  const cameraElevation = getElevationAtDistance(cameraDistance);
  const verticalScale = 2.2 * pixelsPerMeter;
  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));

  const getRoadCenterY = (dist: number): number => {
    const elev = getElevationAtDistance(dist);
    const diff = elev - cameraElevation;
    return baseRoadY - diff * verticalScale;
  };

  // Match draw order (ascending laneOffset), so frontmost visual sprites are highest laneOffset
  const candidates = riders
    .filter((r) => Boolean(r.isUserTeam || (userTeamName && r.team === userTeamName)))
    .sort((a, b) => b.laneOffset - a.laneOffset);

  let bestHit: RiderState | null = null;
  let bestDistSq = Infinity;

  for (const rider of candidates) {
    const screenX = cameraX + (rider.distance - cameraDistance) * pixelsPerMeter;
    if (screenX < -100 || screenX > width + 100) continue;

    const yCenter = getRoadCenterY(rider.distance);
    const laneY = yCenter + rider.laneOffset * (roadThickness * 0.28);

    const dx = x - screenX;
    const dy = y - laneY;

    const inHitBox =
      dx >= -26 * spriteScale &&
      dx <= 28 * spriteScale &&
      dy >= -56 * spriteScale &&
      dy <= 16 * spriteScale;

    if (!inHitBox) continue;

    const torsoCenterY = laneY - 16 * spriteScale;
    const distSq = (x - screenX) * (x - screenX) + (y - torsoCenterY) * (y - torsoCenterY);
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestHit = rider;
    }
  }

  return bestHit;
}

/**
 * Visual scenery scroll multiplier relative to 1x real-time bike physics.
 * Moves background mountains, foothills, road surface textures, and repeating
 * roadside props at 2x visual speed for crisp kinetic sensation while keeping
 * rider speeds, gaps, checkpoints, and GPX elevation/gradient strictly 1x real.
 */
export const SCENERY_SCROLL_MULTIPLIER = 2.0;

export function computeSceneryScrollDistance(
  cameraDistanceMeters: number,
  multiplier: number = SCENERY_SCROLL_MULTIPLIER
): number {
  return cameraDistanceMeters * multiplier;
}

/**
 * Computes screen X for fixed course banners, arches, feed zones, and finish lines
 * using the active sceneryScrollMultiplier so banners move at the exact same visual speed
 * as the road surface while still crossing cameraX at cameraDistanceMeters === landmarkDistanceMeters.
 */
export function computeBannerScreenX(
  landmarkDistanceMeters: number,
  cameraDistanceMeters: number,
  cameraX: number,
  pixelsPerMeter: number,
  scrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
): number {
  return (
    cameraX +
    (landmarkDistanceMeters - cameraDistanceMeters) * pixelsPerMeter * scrollMultiplier
  );
}

/**
 * Draws the complete pixel-art race view with actual full-course undulating road elevation
 */
export function renderRaceScene(renderCtx: RenderContext) {
  const { ctx, width, height, cameraDistance, riders, selectedRiderId } = renderCtx;
  if (!ctx || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return;
  }
  const zoom = Math.max(0.45, Math.min(2.2, renderCtx.zoom ?? 1.0));
  const finishDistance = renderCtx.finishLineDistance ?? TRACK_TOTAL_DISTANCE_METERS;
  const scrollMultiplier = renderCtx.sceneryScrollMultiplier ?? SCENERY_SCROLL_MULTIPLIER;
  const sceneryDistance = computeSceneryScrollDistance(cameraDistance, scrollMultiplier);

  // Clear canvas
  ctx.save();
  ctx.imageSmoothingEnabled = false;

  const activeRoute = getActiveRoute();
  const sceneBlend = resolveSceneBlend(cameraDistance, activeRoute);

  // Continuous elevation at camera rider position + silky-smooth frame-lerped elevRatio in [0.0, 1.0]
  const cameraElevation = getElevationAtDistance(cameraDistance);
  const elevBounds = getCourseElevationBounds(activeRoute);
  const targetElevRatio = computeTargetElevRatio(cameraElevation, elevBounds);
  const routeIdKey = activeRoute?.id ?? null;
  if (!elevRatioInitialized || routeIdKey !== lastElevRatioRouteId) {
    smoothedElevRatio = targetElevRatio;
    elevRatioInitialized = true;
    lastElevRatioRouteId = routeIdKey;
  } else {
    smoothedElevRatio = stepSmoothedElevRatio(smoothedElevRatio, targetElevRatio, 0.08);
  }

  // Unified horizon geometry tying sky, far peaks, taller ~550px (~65% viewport) midground, verge, and road together
  const rawHorizon = computeHorizonLayout(height, zoom, smoothedElevRatio);
  const roadOffsetY = Math.max(0, Math.min(height * 0.16, renderCtx.roadBaselineOffsetY ?? 0));
  const horizon =
    roadOffsetY > 0
      ? {
          ...rawHorizon,
          baseRoadY: rawHorizon.baseRoadY - roadOffsetY,
          flatRoadTopY: rawHorizon.flatRoadTopY - roadOffsetY,
          flatRoadBottomY: rawHorizon.flatRoadBottomY - roadOffsetY,
          flatVergeTopY: rawHorizon.flatVergeTopY - roadOffsetY,
          farTopY: rawHorizon.farTopY - roadOffsetY,
          farBottomY: rawHorizon.farBottomY - roadOffsetY,
          midTopY: rawHorizon.midTopY - roadOffsetY,
          midBottomY: rawHorizon.midBottomY - roadOffsetY,
          horizonApronY: rawHorizon.horizonApronY - roadOffsetY,
        }
      : rawHorizon;
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24 * zoom;
  const baseRoadY = horizon.baseRoadY;
  const roadThickness = horizon.roadThickness;

  // Depth-tuned soft feather half-widths for spatial right-to-left road-speed wipes
  const bgFeatherHalf = Math.round(Math.max(64, Math.min(130, width * 0.085)));
  const groundFeatherHalf = Math.round(Math.max(18, Math.min(36, 26 * zoom)));
  const roadFeatherHalf = Math.round(Math.max(12, Math.min(26, 18 * zoom)));

  // Ordered sector visual spans currently visible on screen, anchored to exact road scroll speed
  const visibleSpans = resolveVisibleSceneSpans({
    route: activeRoute,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    width,
    scrollMultiplier,
    marginPx: bgFeatherHalf + 48,
  });

  // 1. 16-Bit Stepped Sky (0px vertical shift, subtly deeper blue at high elevRatio), Sun Halo & Drifting Clouds
  // Sky blends smoothly across sector transitions (no vertical sky cut)
  ctx.imageSmoothingEnabled = false;
  drawPixelSky(ctx, width, height, sceneryDistance, sceneBlend, smoothedElevRatio, Math.ceil(baseRoadY));

  // Trigger background far-terrain sampling once if active course has geoPoints/GPX track points
  // and does not yet have a valid v3 farTerrain profile with midBands
  if (
    activeRoute &&
    !isValidFarTerrainProfile(activeRoute.farTerrain) &&
    ((Array.isArray(activeRoute.geoPoints) && activeRoute.geoPoints.length >= 2) ||
      (Array.isArray(activeRoute.gpxTrackPoints) && activeRoute.gpxTrackPoints.length >= 2))
  ) {
    const triggerKey = activeRoute.id || activeRoute.name || 'active-route';
    if (!farTerrainTriggeredRoutes.has(triggerKey)) {
      farTerrainTriggeredRoutes.add(triggerKey);
      void ensureFarTerrainForCourse(activeRoute);
    }
  }

  // 2. Parallax Mountain Peaks / Hills:
  // Render 16-bit procedural satellite ridges when enabled and available, falling back to static far-*.png
  ctx.imageSmoothingEnabled = false;
  const useSatelliteFar = renderCtx.useSatelliteFar ?? !activeRoute?.farLayerOverride;
  const hasSatelliteFarData = Boolean(
    activeRoute?.farTerrain &&
      Array.isArray(activeRoute.farTerrain.bands) &&
      activeRoute.farTerrain.bands.length > 0
  );
  let drewSatelliteFar = false;
  if (useSatelliteFar && hasSatelliteFarData && activeRoute?.farTerrain) {
    const stopsFrom = getSkyStops(sceneBlend.fromTheme);
    const stopsTo = getSkyStops(sceneBlend.toTheme);
    const skyHorizonColorHex = lerpHexColor(stopsFrom[2], stopsTo[2], sceneBlend.blendT);
    const activeTheme =
      sceneBlend.blendT >= 0.5 ? sceneBlend.toTheme : sceneBlend.fromTheme;
    const elevSpan = Math.max(0, elevBounds.maxElev - elevBounds.minElev);
    const smoothedRiderElevation =
      elevSpan > 0.1 ? elevBounds.minElev + smoothedElevRatio * elevSpan : cameraElevation;

    drewSatelliteFar = drawFarTerrainRidges({
      ctx,
      width,
      height,
      farTerrain: activeRoute.farTerrain,
      cameraDistanceMeters: cameraDistance,
      sceneryDistanceMeters: sceneryDistance,
      riderElevationMeters: smoothedRiderElevation,
      courseBaseElevationMeters: elevBounds.minElev,
      activeTheme,
      skyHorizonColorHex,
      farTopY: horizon.farTopY,
      farRenderHeight: horizon.farRenderHeight,
      farBottomY: horizon.farBottomY,
      midTopY: horizon.midTopY,
      midRenderHeight: horizon.midRenderHeight,
      midBottomY: horizon.midBottomY,
    });
  }
  if (!drewSatelliteFar) {
    drawParallaxMountains(
      ctx,
      width,
      height,
      sceneryDistance,
      pixelsPerMeter,
      sceneBlend,
      horizon.farBottomY,
      horizon.farRenderHeight,
      visibleSpans,
      bgFeatherHalf
    );

    // 2b. Subtle horizon feathering fog band for static far-*.png only
    // (Satellite ridges already use a per-band base gradient fading ~25% toward the horizon sky color)
    if (sceneBlend.fromTheme === sceneBlend.toTheme || sceneBlend.blendT <= 0.001) {
      drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.fromTheme, 1);
    } else if (sceneBlend.blendT >= 0.999) {
      drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.toTheme, 1);
    } else {
      drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.fromTheme, 1 - sceneBlend.blendT);
      drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.toTheme, sceneBlend.blendT);
    }
  }

  // 3. Midground Hills & Trees:
  // Render procedural 16-bit DEM midground when enabled, falling back to static mid-*.png only when toggled off
  ctx.imageSmoothingEnabled = false;
  const useProceduralMid = renderCtx.useProceduralMid ?? !activeRoute?.midLayerOverride;
  let drewProceduralMid = false;
  if (useProceduralMid) {
    const stopsFrom = getSkyStops(sceneBlend.fromTheme);
    const stopsTo = getSkyStops(sceneBlend.toTheme);
    const skyHorizonColorHex = lerpHexColor(stopsFrom[2], stopsTo[2], sceneBlend.blendT);
    const activeTheme =
      sceneBlend.blendT >= 0.5 ? sceneBlend.toTheme : sceneBlend.fromTheme;

    const raceTime =
      (renderCtx as { raceTime?: number }).raceTime ??
      (typeof performance !== 'undefined' ? performance.now() * 0.001 : Date.now() * 0.001);

    drewProceduralMid = drawMidTerrain({
      ctx,
      width,
      height,
      zoom,
      raceTime,
      farTerrain: activeRoute?.farTerrain,
      course: activeRoute,
      urbanZones: activeRoute?.urbanZones,
      sceneryScrollMultiplier: scrollMultiplier,
      getRoadElevationAtDistM: getElevationAtDistance,
      cameraDistanceMeters: cameraDistance,
      sceneryDistanceMeters: sceneryDistance,
      activeTheme,
      skyHorizonColorHex,
      flatVergeTopY: horizon.flatVergeTopY,
      midTopY: horizon.midTopY,
      midBottomY: horizon.midBottomY,
    });
  }

  if (!drewProceduralMid) {
    drawParallaxFoothills(
      ctx,
      width,
      height,
      sceneryDistance,
      pixelsPerMeter,
      sceneBlend,
      horizon.midBottomY,
      horizon.midRenderHeight,
      visibleSpans,
      bgFeatherHalf
    );

    // 3a. Unified 16-bit textured horizon meadow apron below mid.png (protects steep descents for ALL themes)
    {
      const apronY = horizon.horizonApronY;
      const apronH = Math.max(0, height - apronY);
      if (apronH > 0) {
        const apronSpans = collapseSceneSpans(
          visibleSpans,
          (s) => `${s.roadsideTheme}:${s.theme}`
        );
        const scrollPx = computeParallaxLayerScrollPx(
          sceneryDistance,
          pixelsPerMeter,
          PARALLAX_MID_SPEED_RATIO
        );
        drawFeatheredHorizontalSpans(
          ctx,
          width,
          height,
          apronSpans,
          bgFeatherHalf,
          (targetCtx, span) => {
            const tiles = getCachedTerrainTiles(span.roadsideTheme, span.roadType);
            const apronPattern = tiles
              ? createScrolledPattern(targetCtx, tiles.apronTile, scrollPx, apronY)
              : null;
            const apronAtmo = getAtmosphericPerspectiveStyle(span.theme);
            targetCtx.save();
            targetCtx.imageSmoothingEnabled = false;
            targetCtx.fillStyle = apronPattern || getGroundPalette(span.roadsideTheme).meadowApron;
            targetCtx.fillRect(0, apronY, width, apronH);
            // Match midground's subtle atmospheric wash so vibrant foreground grass verge pops cleanly in front
            targetCtx.fillStyle = apronAtmo.midHazeRgba;
            targetCtx.fillRect(0, apronY, width, apronH);
            targetCtx.restore();
          },
          { top: apronY, bottom: height }
        );
      }
    }
  }

  // 3b. Near-roadside parallax layer (optional near.png asset)
  ctx.imageSmoothingEnabled = false;
  drawParallaxNearRoad(
    ctx,
    width,
    height,
    sceneryDistance,
    pixelsPerMeter,
    sceneBlend,
    horizon.flatRoadTopY
  );

  // Gradient exaggeration: 2.2x exaggerated slope on screen for crisp, dynamic grade visualization.
  // Linear off-screen projection preserves steady slopes without flattening at screen edges.
  const gradientExaggeration = 2.2;
  const verticalScale = gradientExaggeration * pixelsPerMeter;

  const getRoadCenterY = (dist: number): number => {
    const elev = getElevationAtDistance(dist);
    const diff = elev - cameraElevation;
    const scaledDisplacement = diff * verticalScale;
    return baseRoadY - scaledDisplacement;
  };

  // 3c. Deterministic Village/Town/City Architecture along far verge (strictly AFTER mid-*.png, BEFORE road verge/crowds/riders)
  const getRoadVergeY = (screenX: number): number => {
    const roadDist = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    return getRoadCenterY(roadDist) - roadThickness * 0.5 - horizon.upperVergeHeight;
  };
  drawCourseBuildings({
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    upperVergeHeight: horizon.upperVergeHeight,
    getRoadCenterY,
    getRoadVergeY,
    course: activeRoute,
    activeTheme: sceneBlend.blendT >= 0.5 ? sceneBlend.toTheme : sceneBlend.fromTheme,
    sceneryScrollMultiplier: scrollMultiplier,
    finishDistanceMeters: finishDistance,
    urbanZones: activeRoute?.urbanZones,
  });

  // Resolve active cliffside drop-off parapet spans once per frame (zero allocations) so
  // drawUndulatingRoad collapses the upper grass verge and suppresses verge props above railings
  const activeMidTheme =
    sceneBlend.blendT >= 0.5 ? sceneBlend.toTheme : sceneBlend.fromTheme;
  const visibleDropOffSpans = drewProceduralMid
    ? resolveVisibleRoadsideDropOffSpans({
        width,
        cameraDistance,
        cameraX,
        pixelsPerMeter,
        farTerrain: activeRoute?.farTerrain,
        course: activeRoute,
        urbanZones: activeRoute?.urbanZones,
        sceneryScrollMultiplier: scrollMultiplier,
        finishDistanceMeters: finishDistance,
        activeTheme: activeMidTheme,
        getRoadElevationAtDistM: getElevationAtDistance,
      })
    : undefined;
  const getDropOffSuppression =
    visibleDropOffSpans && visibleDropOffSpans.length > 0
      ? (screenX: number) => sampleDropOffVergeSuppression(visibleDropOffSpans, screenX)
      : undefined;

  // 4. Undulating Full Course Road Surface, Textured Verge, Embankment, Gravel Shoulders, Seams & Props
  drawUndulatingRoad(
    ctx,
    width,
    height,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    roadThickness,
    horizon.upperVergeHeight,
    getRoadCenterY,
    sceneBlend,
    finishDistance,
    scrollMultiplier,
    visibleSpans,
    groundFeatherHalf,
    roadFeatherHalf,
    visibleDropOffSpans
  );

  // 4a. Regional Valley Drop-Off Guardrails / Parapets hugging the actual sloped far roadside edge
  //     (replaces flat horizontal midground guardrails so barriers smoothly follow climbs & descents)
  if (drewProceduralMid) {
    const stopsFrom = getSkyStops(sceneBlend.fromTheme);
    const stopsTo = getSkyStops(sceneBlend.toTheme);
    const skyHorizonColorHex = lerpHexColor(stopsFrom[2], stopsTo[2], sceneBlend.blendT);
    drawRoadsideDropOffParapets({
      ctx,
      width,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      zoom,
      roadThickness,
      getRoadCenterY,
      farTerrain: activeRoute?.farTerrain,
      course: activeRoute,
      urbanZones: activeRoute?.urbanZones,
      sceneryScrollMultiplier: scrollMultiplier,
      finishDistanceMeters: finishDistance,
      activeTheme: activeMidTheme,
      skyHorizonColorHex,
      getRoadElevationAtDistM: getElevationAtDistance,
    });
  }

  // 4b. Deterministic Course Roadside Crowds & Finish/Sprint Barriers along far roadside verge (behind arches & riders)
  const isGroupRide = riders.some((r) => r.raceMode === 'group-ride');
  const resolvedNeutralEnd =
    renderCtx.neutralEndMeters ?? renderCtx.paceCar?.neutralEndMeters ?? 0;
  drawRoadsideCrowds({
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    getRoadCenterY,
    course: activeRoute,
    isGroupRide,
    neutralEndMeters: resolvedNeutralEnd,
    finishDistanceMeters: finishDistance,
    sceneryScrollMultiplier: scrollMultiplier,
    riders,
    urbanZones: activeRoute?.urbanZones,
    getDropOffSuppression,
  });

  // 5. Road Arches (KM 0, KOM, Flamme Rouge, 500m, Proper Finish Line Gantry)
  drawRoadArches(
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    roadThickness,
    getRoadCenterY,
    finishDistance,
    resolvedNeutralEnd,
    isGroupRide,
    scrollMultiplier
  );

  // 6. Cyclist Sprites + Commissaire Pace Car (cull off-screen riders first, then depth-sort by laneOffset)
  const visibleRiders: RiderState[] = [];
  for (let i = 0; i < riders.length; i++) {
    const rider = riders[i];
    const screenX = cameraX + (rider.distance - cameraDistance) * pixelsPerMeter;
    if (screenX >= -100 && screenX <= width + 100) {
      visibleRiders.push(rider);
    }
  }
  visibleRiders.sort((a, b) => a.laneOffset - b.laneOffset);

  const paceCar = renderCtx.paceCar;
  let paceCarDrawn = !(paceCar && paceCar.visible);

  for (let i = 0; i < visibleRiders.length; i++) {
    const rider = visibleRiders[i];
    if (!paceCarDrawn && paceCar && paceCar.laneOffset <= rider.laneOffset) {
      drawPixelPaceCar(
        ctx,
        width,
        cameraDistance,
        cameraX,
        pixelsPerMeter,
        zoom,
        roadThickness,
        getRoadCenterY,
        paceCar
      );
      paceCarDrawn = true;
    }

    const drawCyclist = renderCtx.useCyclistV2 === false ? drawPixelCyclist : drawCyclistV2;
    drawCyclist(
      ctx,
      width,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      zoom,
      roadThickness,
      getRoadCenterY,
      rider,
      rider.id === selectedRiderId,
      riders
    );
  }

  if (!paceCarDrawn && paceCar) {
    drawPixelPaceCar(
      ctx,
      width,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      zoom,
      roadThickness,
      getRoadCenterY,
      paceCar
    );
  }

  // 7. Subtle 1.28x Fast Foreground Parallax Pass-By along bottom edge (feathered road-speed wipe)
  {
    const fgPassbySpans = collapseSceneSpans(visibleSpans, (s) => s.roadsideTheme);
    drawFeatheredHorizontalSpans(
      ctx,
      width,
      height,
      fgPassbySpans,
      groundFeatherHalf,
      (targetCtx, span) => {
        drawForegroundParallaxPassby(
          targetCtx,
          width,
          height,
          sceneryDistance,
          pixelsPerMeter,
          span.roadsideTheme,
          span.roadType
        );
      },
      { top: Math.max(0, height - 56), bottom: height }
    );
  }

  ctx.restore();
}

function getSkyStops(theme: RouteTheme): [string, string, string] {
  if (theme in SCENERY_PRESETS) {
    const preset = getSceneryPreset(theme);
    const mid = preset.skyMidColor ?? lerpHexColor(preset.skyTopColor, preset.skyBottomColor, 0.52);
    return [preset.skyTopColor, mid, preset.skyBottomColor];
  }
  if (theme === 'alpine') return ['#2b6cb8', '#9ecff2', '#dff2fb'];
  if (theme === 'roubaix') return ['#334155', '#475569', '#64748b'];
  if (theme === 'strade') return ['#5c9ad2', '#dbe6de', '#f7edd4'];
  if (theme === 'coastal') return ['#0369a1', '#0284c7', '#7dd3fc'];
  if (theme === 'ardennes') return ['#475569', '#64748b', '#94a3b8'];
  if (theme === 'kyushu') return ['#0284c7', '#7dd3fc', '#fde68a'];
  if (theme === 'gyeongnam') return ['#0284c7', '#38bdf8', '#bae6fd'];
  if (theme === 'croatia') return ['#0284c7', '#38bdf8', '#bae6fd'];
  if (theme === 'poyang') return ['#0369a1', '#38bdf8', '#d1fae5'];
  if (theme === 'poland') return ['#0284c7', '#38bdf8', '#e0f2fe'];
  if (theme === 'france') return ['#4589d6', '#c5e2f2', '#f7f3df'];
  if (theme === 'middleeast') return ['#1d74b8', '#68b5dc', '#f7d8a8'];
  return ['#4e92dc', '#bdddf3', '#e4f3fa'];
}

function drawPixelSunDisc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerColor: string,
  coreColor: string,
  haloColor: string,
  radius: number = 16
) {
  const x = Math.round(cx);
  const y = Math.round(cy);
  const r = Math.round(radius);
  // Concentric stepped 16-bit pixel halo
  ctx.fillStyle = haloColor;
  ctx.fillRect(x - r - 8, y - r - 2, (r + 8) * 2, (r + 2) * 2);
  ctx.fillRect(x - r - 2, y - r - 8, (r + 2) * 2, (r + 8) * 2);
  ctx.fillRect(x - r - 5, y - r - 5, (r + 5) * 2, (r + 5) * 2);
  // Rounded pixel sun body
  ctx.fillStyle = outerColor;
  ctx.fillRect(x - r, y - r + 4, r * 2, r * 2 - 8);
  ctx.fillRect(x - r + 4, y - r, r * 2 - 8, r * 2);
  ctx.fillRect(x - r + 2, y - r + 2, r * 2 - 4, r * 2 - 4);
  // Bright core
  const cr = Math.max(6, r - 4);
  ctx.fillStyle = coreColor;
  ctx.fillRect(x - cr, y - cr + 2, cr * 2, cr * 2 - 4);
  ctx.fillRect(x - cr + 2, y - cr, cr * 2 - 4, cr * 2);
}

function drawSkyPropsForTheme(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sceneryDistance: number,
  theme: RouteTheme,
  alpha: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  const cloudDrift = ((sceneryDistance * 0.025) % (width + 260) + (width + 260)) % (width + 260);
  const wrapCloudX = (baseRatio: number) => {
    const span = width + 260;
    return (((width * baseRatio - cloudDrift) % span) + span) % span - 130;
  };

  // 16-Bit Pixel Sun with Soft Stepped Halo
  if (theme === 'strade') {
    drawPixelSunDisc(ctx, width * 0.78, height * 0.16, '#fde047', '#fef9c3', 'rgba(254, 240, 138, 0.22)', 18);
  } else if (theme === 'roubaix' || theme === 'northern-classics') {
    drawPixelSunDisc(ctx, width * 0.75, height * 0.12, 'rgba(226, 232, 240, 0.55)', 'rgba(248, 250, 252, 0.65)', 'rgba(203, 213, 225, 0.14)', 14);
  } else if (theme === 'kyushu') {
    drawPixelSunDisc(ctx, width * 0.80, height * 0.13, '#fbbf24', '#fef08a', 'rgba(251, 191, 36, 0.22)', 17);
  } else if (theme === 'croatia') {
    drawPixelSunDisc(ctx, width * 0.68, height * 0.12, '#fde047', '#fef9c3', 'rgba(254, 240, 138, 0.20)', 16);
  } else if (theme === 'france') {
    drawPixelSunDisc(ctx, width * 0.76, height * 0.11, '#facc15', '#fef9c3', 'rgba(250, 204, 21, 0.22)', 17);
  } else if (theme === 'poland') {
    drawPixelSunDisc(ctx, width * 0.77, height * 0.11, '#fde68a', '#fffbeb', 'rgba(254, 243, 199, 0.20)', 15);
  } else if (theme === 'middleeast' || theme === 'desert' || theme === 'arid' || theme === 'front-range') {
    drawPixelSunDisc(ctx, width * 0.78, height * 0.12, '#fde047', '#fffbeb', 'rgba(253, 224, 71, 0.26)', 19);
  } else {
    drawPixelSunDisc(ctx, width * 0.78, height * 0.11, '#fef08a', '#ffffff', 'rgba(254, 249, 195, 0.18)', 16);
  }

  // Drifting 16-bit shaded pixel clouds & thematic sky wildlife
  if (theme === 'coastal') {
    drawPixelSeagull(ctx, wrapCloudX(0.22), height * 0.11);
    drawPixelSeagull(ctx, wrapCloudX(0.38), height * 0.08);
    drawPixelSeagull(ctx, wrapCloudX(0.70), height * 0.14);
    drawPixelCloud(ctx, wrapCloudX(0.55), height * 0.14, 0.95);
    drawPixelCloud(ctx, wrapCloudX(0.15), height * 0.09, 1.15);
  } else if (theme === 'roubaix' || theme === 'northern-classics') {
    drawPixelDarkCloud(ctx, wrapCloudX(0.10), height * 0.10, 1.35);
    drawPixelDarkCloud(ctx, wrapCloudX(0.45), height * 0.14, 1.1);
    drawPixelDarkCloud(ctx, wrapCloudX(0.78), height * 0.08, 1.25);
  } else if (theme === 'kyushu') {
    drawPixelCloud(ctx, wrapCloudX(0.14), height * 0.08, 1.18);
    drawPixelCloud(ctx, wrapCloudX(0.50), height * 0.13, 0.94);
    drawPixelCloud(ctx, wrapCloudX(0.84), height * 0.09, 0.88);
    drawPixelSeagull(ctx, wrapCloudX(0.28), height * 0.12);
    drawPixelSeagull(ctx, wrapCloudX(0.32), height * 0.14);
  } else if (theme === 'gyeongnam' || theme === 'east-asia' || theme === 'croatia' || theme === 'poyang') {
    drawPixelCloud(ctx, wrapCloudX(0.14), height * 0.08, 1.2);
    drawPixelCloud(ctx, wrapCloudX(0.48), height * 0.13, 0.95);
    drawPixelCloud(ctx, wrapCloudX(0.84), height * 0.09, 1.0);
    drawPixelSeagull(ctx, wrapCloudX(0.28), height * 0.11);
    drawPixelSeagull(ctx, wrapCloudX(0.31), height * 0.13);
    drawPixelSeagull(ctx, wrapCloudX(0.64), height * 0.10);
  } else if (theme === 'middleeast' || theme === 'desert' || theme === 'arid' || theme === 'front-range') {
    // Crisp open Desert / Western sky with sparse high-altitude fair-weather clouds
    ctx.globalAlpha = alpha * 0.76;
    drawPixelCloud(ctx, wrapCloudX(0.18), height * 0.09, 0.84);
    drawPixelCloud(ctx, wrapCloudX(0.56), height * 0.12, 0.70);
  } else {
    drawPixelCloud(ctx, wrapCloudX(0.12), height * 0.09, 1.18);
    drawPixelCloud(ctx, wrapCloudX(0.46), height * 0.13, 0.95);
    drawPixelCloud(ctx, wrapCloudX(0.72), height * 0.07, 0.88);
  }

  ctx.restore();
}

function drawPixelSky(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  sceneryDistance: number,
  blend: SceneBlendState,
  elevRatio: number = 0,
  skyHorizonY?: number
) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;

  const stopsFrom = getSkyStops(blend.fromTheme);
  const stopsTo = getSkyStops(blend.toTheme);

  let topCol = lerpHexColor(stopsFrom[0], stopsTo[0], blend.blendT);
  let midCol = lerpHexColor(stopsFrom[1], stopsTo[1], blend.blendT);
  const lowCol = lerpHexColor(stopsFrom[2], stopsTo[2], blend.blendT);

  // Subtly shift upper sky toward a deeper high-altitude alpine blue as elevRatio approaches 1.0 (0px vertical shift)
  const clampedElev = Math.max(0, Math.min(1, elevRatio));
  if (clampedElev > 0.01) {
    topCol = lerpHexColor(topCol, '#083358', clampedElev * 0.24);
    midCol = lerpHexColor(midCol, '#0369a1', clampedElev * 0.16);
  }

  // Subtle 16-bit stepped sky bands (static 0px vertical shift)
  const skyHeight =
    typeof skyHorizonY === 'number' && Number.isFinite(skyHorizonY)
      ? Math.max(12, Math.ceil(skyHorizonY))
      : Math.ceil(height * 0.62);
  const bandCount = 12;
  const bandH = Math.ceil(skyHeight / bandCount);
  for (let i = 0; i < bandCount; i++) {
    const t = i / (bandCount - 1);
    const col =
      t < 0.52
        ? lerpHexColor(topCol, midCol, t / 0.52)
        : lerpHexColor(midCol, lowCol, (t - 0.52) / 0.48);
    ctx.fillStyle = col;
    ctx.fillRect(0, i * bandH, width, bandH + 1);
  }
  ctx.fillStyle = lowCol;
  ctx.fillRect(0, skyHeight, width, height - skyHeight);

  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawSkyPropsForTheme(ctx, width, height, sceneryDistance, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawSkyPropsForTheme(ctx, width, height, sceneryDistance, blend.toTheme, 1);
  } else {
    drawSkyPropsForTheme(ctx, width, height, sceneryDistance, blend.fromTheme, 1 - blend.blendT);
    drawSkyPropsForTheme(ctx, width, height, sceneryDistance, blend.toTheme, blend.blendT);
  }
  ctx.restore();
}

function drawPixelSeagull(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(rx, ry + 2, 2, 2);
  ctx.fillRect(rx + 2, ry, 2, 2);
  ctx.fillRect(rx + 4, ry + 2, 2, 2);
  ctx.fillRect(rx + 6, ry, 2, 2);
  ctx.fillRect(rx + 8, ry + 2, 2, 2);
}

function drawPixelDarkCloud(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const u = Math.max(2, Math.round(4 * scale));
  // Soft shaded storm cloud layers
  ctx.fillStyle = '#64748b';
  ctx.fillRect(rx + u * 4, ry, u * 6, u * 2);
  ctx.fillRect(rx + u * 2, ry + u * 2, u * 11, u * 2);
  ctx.fillRect(rx, ry + u * 4, u * 15, u * 2);
  ctx.fillStyle = '#475569';
  ctx.fillRect(rx + u, ry + u * 4, u * 13, u * 2);
  ctx.fillStyle = '#334155';
  ctx.fillRect(rx + u * 2, ry + u * 5, u * 11, u * 2);
}

function drawPixelCloud(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  const u = Math.max(2, Math.round(4 * scale));
  // 16-bit layered sunlit pixel cumulus cloud (bright crown, cream body, cool sky-shaded underside)
  // Upper crown highlights
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(rx + u * 5, ry, u * 5, u * 2);
  ctx.fillRect(rx + u * 3, ry + u * 2, u * 10, u * 2);
  ctx.fillRect(rx + u, ry + u * 4, u * 14, u * 2);
  ctx.fillRect(rx, ry + u * 5, u * 16, u * 2);
  // Soft pearlescent mid-puff shading
  ctx.fillStyle = '#e2effb';
  ctx.fillRect(rx + u, ry + u * 6, u * 14, u * 2);
  ctx.fillRect(rx + u * 11, ry + u * 4, u * 3, u * 2);
  // Cool atmospheric shadow belly
  ctx.fillStyle = '#bfd9f2';
  ctx.fillRect(rx + u * 2, ry + u * 7, u * 12, u);
}

function drawParallaxMountainsLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  theme: RouteTheme,
  alpha: number,
  farBottomY: number,
  farRenderHeight: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = alpha;

  const farScrollPx = computeParallaxLayerScrollPx(
    cameraDistance,
    pixelsPerMeter,
    PARALLAX_FAR_SPEED_RATIO
  );

  const farImg = getLayerImageForTheme(theme, 'far');
  if (isImageReady(farImg)) {
    const atmo = getAtmosphericPerspectiveStyle(theme);
    drawTiledParallaxImage(
      ctx,
      farImg,
      width,
      height,
      farScrollPx,
      farBottomY,
      farRenderHeight,
      atmo.farHazeRgba
    );
    ctx.restore();
    return;
  }

  const baseY = farBottomY;

  if (theme === 'middleeast' || theme === 'desert') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      ctx.fillStyle = '#b0624c';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 85, baseY - 82);
      ctx.lineTo(mtnX + 165, baseY - 84);
      ctx.lineTo(mtnX + 230, baseY - 46);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#d89c78';
      ctx.fillRect(mtnX + 85, baseY - 84, 80, 5);
    }
    ctx.restore();
    return;
  }

  if (theme === 'roubaix') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, baseY - 4, width, 6);

    for (let x = -360; x < width + 360; x += 180) {
      const structX = x - parallaxX;
      const seed = Math.floor((x + 1000) / 180);
      if (seed % 2 === 0) {
        drawIndustrialChimney(ctx, structX + 40, baseY);
      } else {
        drawFlemishWindmill(ctx, structX + 60, baseY);
      }
    }
    ctx.restore();
    return;
  }

  if (theme === 'strade') {
    const parallaxX = ((farScrollPx % 280) + 280) % 280;
    for (let x = -280; x < width + 280; x += 140) {
      const hillX = x - parallaxX;
      ctx.fillStyle = '#b45309';
      ctx.beginPath();
      ctx.ellipse(hillX + 70, baseY + 10, 85, 45, 0, Math.PI, 0);
      ctx.fill();

      ctx.fillStyle = '#9a3412';
      ctx.beginPath();
      ctx.ellipse(hillX + 120, baseY + 15, 65, 35, 0, Math.PI, 0);
      ctx.fill();

      ctx.fillStyle = '#14532d';
      ctx.fillRect(hillX + 50, baseY - 38, 4, 18);
      ctx.fillRect(hillX + 58, baseY - 42, 4, 22);
      ctx.fillRect(hillX + 85, baseY - 35, 4, 16);
    }
    ctx.restore();
    return;
  }

  if (theme === 'coastal') {
    const parallaxX = ((farScrollPx % 320) + 320) % 320;
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, baseY - 20, width, 25);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, baseY - 14, width, 4);

    for (let x = -320; x < width + 320; x += 160) {
      const boatX = x - parallaxX;
      drawSailboat(ctx, boatX + 30, baseY - 16);
    }
    ctx.restore();
    return;
  }

  if (theme === 'kyushu') {
    // Sweeping Kyushu volcanic caldera range (Mt. Aso inspired flat-rimmed crater + rising steam plume)
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      // Distant purple-slate ridgeline
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 95, baseY - 92);
      ctx.lineTo(mtnX + 145, baseY - 110);
      ctx.lineTo(mtnX + 185, baseY - 96); // volcanic caldera saddle
      ctx.lineTo(mtnX + 225, baseY - 114);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();

      // Warm autumn ridge highlight & chestnut lower flank
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.moveTo(mtnX + 145, baseY - 110);
      ctx.lineTo(mtnX + 185, baseY - 96);
      ctx.lineTo(mtnX + 225, baseY - 114);
      ctx.lineTo(mtnX + 275, baseY - 62);
      ctx.lineTo(mtnX + 145, baseY - 58);
      ctx.closePath();
      ctx.fill();

      // Subtle rising volcanic steam plume from Mt. Aso crater
      ctx.fillStyle = 'rgba(248, 250, 252, 0.68)';
      ctx.fillRect(mtnX + 177, baseY - 122, 16, 8);
      ctx.fillRect(mtnX + 183, baseY - 134, 22, 10);
      ctx.fillRect(mtnX + 194, baseY - 144, 18, 8);
    }
    ctx.restore();
    return;
  }

  if (theme === 'gyeongnam') {
    // Procedural pixel art panorama faithful to Geoje & Gyeongnam South Sea coast
    const parallaxX = ((farScrollPx % 400) + 400) % 400;
    for (let x = -400; x < width + 400; x += 400) {
      const mtnX = x - parallaxX;
      // Distant slate-blue South Sea mountain ridge
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 80, baseY - 85);
      ctx.lineTo(mtnX + 160, baseY - 115);
      ctx.lineTo(mtnX + 240, baseY - 70);
      ctx.lineTo(mtnX + 320, baseY - 95);
      ctx.lineTo(mtnX + 400, baseY);
      ctx.closePath();
      ctx.fill();

      // Shaded ridge spurs
      ctx.fillStyle = '#475569';
      ctx.beginPath();
      ctx.moveTo(mtnX + 110, baseY);
      ctx.lineTo(mtnX + 160, baseY - 115);
      ctx.lineTo(mtnX + 240, baseY - 70);
      ctx.lineTo(mtnX + 280, baseY);
      ctx.closePath();
      ctx.fill();
    }

    // Sparkling Blue Ocean Bay with glistening ripples
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(0, baseY - 28, width, 32);
    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(0, baseY - 18, width, 8);
    ctx.fillStyle = '#7dd3fc';
    ctx.fillRect(0, baseY - 12, width, 2);

    // Suspension bridge, rocky sea stacks, and coastal boats
    for (let x = -400; x < width + 400; x += 400) {
      const bridgeX = x - parallaxX;
      drawGeogaSuspensionBridge(ctx, bridgeX + 60, baseY - 10);
      drawRockySeaStack(ctx, bridgeX + 270, baseY - 24);
      drawRockySeaStack(ctx, bridgeX + 310, baseY - 22);
      drawSailboat(ctx, bridgeX + 220, baseY - 22);
    }
    ctx.restore();
    return;
  }

  if (theme === 'croatia') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      ctx.fillStyle = '#7c9eb2';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 85, baseY - 82);
      ctx.lineTo(mtnX + 170, baseY - 62);
      ctx.lineTo(mtnX + 265, baseY - 94);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#0ea5e9';
    ctx.fillRect(0, baseY - 12, width, 40);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(0, baseY - 6, width, 6);
    ctx.restore();
    return;
  }

  if (theme === 'poyang') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      ctx.fillStyle = '#5fa29e';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 95, baseY - 92);
      ctx.lineTo(mtnX + 185, baseY - 58);
      ctx.lineTo(mtnX + 275, baseY - 84);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#2da8b8';
    ctx.fillRect(0, baseY - 14, width, 42);
    ctx.fillStyle = '#67e8f9';
    ctx.fillRect(0, baseY - 8, width, 4);
    ctx.restore();
    return;
  }

  if (theme === 'poland') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      ctx.fillStyle = '#526b84';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 90, baseY - 108);
      ctx.lineTo(mtnX + 175, baseY - 68);
      ctx.lineTo(mtnX + 270, baseY - 96);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = '#14532d';
    ctx.fillRect(0, baseY - 14, width, 40);
    ctx.restore();
    return;
  }

  if (theme === 'france') {
    const parallaxX = ((farScrollPx % 360) + 360) % 360;
    for (let x = -360; x < width + 360; x += 360) {
      const mtnX = x - parallaxX;
      ctx.fillStyle = '#6082b6';
      ctx.beginPath();
      ctx.moveTo(mtnX, baseY);
      ctx.lineTo(mtnX + 180, baseY - 115);
      ctx.lineTo(mtnX + 360, baseY);
      ctx.closePath();
      ctx.fill();
      // White Mont Ventoux limestone summit
      ctx.fillStyle = '#f1eee6';
      ctx.beginPath();
      ctx.moveTo(mtnX + 125, baseY - 80);
      ctx.lineTo(mtnX + 180, baseY - 115);
      ctx.lineTo(mtnX + 235, baseY - 80);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  const parallaxX = ((farScrollPx % 360) + 360) % 360;
  const isAlpine = theme === 'alpine';
  ctx.fillStyle = isAlpine ? '#334155' : '#64748b';

  for (let x = -360; x < width + 360; x += 180) {
    const peakX = x - parallaxX;
    const peakHeight = isAlpine ? 150 : 85;

    ctx.beginPath();
    ctx.moveTo(peakX, baseY);
    ctx.lineTo(peakX + 90, baseY - peakHeight);
    ctx.lineTo(peakX + 180, baseY);
    ctx.fill();

    if (isAlpine || theme === 'classic') {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(peakX + 65, baseY - peakHeight * 0.72);
      ctx.lineTo(peakX + 90, baseY - peakHeight);
      ctx.lineTo(peakX + 115, baseY - peakHeight * 0.72);
      ctx.fill();
      ctx.fillStyle = isAlpine ? '#334155' : '#64748b';
    }
  }
  ctx.restore();
}

function drawParallaxMountains(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  blend: SceneBlendState,
  farBottomY: number,
  farRenderHeight: number,
  visibleSpans?: VisibleSceneSpan[],
  featherHalfPx: number = 96
) {
  if (visibleSpans && visibleSpans.length > 0) {
    const farSpans = collapseSceneSpans(visibleSpans, (s) => s.theme);
    const farTop = Math.max(0, Math.floor(farBottomY - Math.max(farRenderHeight, 180) - 8));
    const farBot = Math.min(height, Math.ceil(farBottomY + 48));
    drawFeatheredHorizontalSpans(
      ctx,
      width,
      height,
      farSpans,
      featherHalfPx,
      (targetCtx, span) => {
        drawParallaxMountainsLayer(
          targetCtx,
          width,
          height,
          cameraDistance,
          pixelsPerMeter,
          span.theme,
          1,
          farBottomY,
          farRenderHeight
        );
      },
      { top: farTop, bottom: farBot }
    );
    return;
  }

  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawParallaxMountainsLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.fromTheme,
      1,
      farBottomY,
      farRenderHeight
    );
  } else if (blend.blendT >= 0.999) {
    drawParallaxMountainsLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.toTheme,
      1,
      farBottomY,
      farRenderHeight
    );
  } else {
    drawParallaxMountainsLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.fromTheme,
      1 - blend.blendT,
      farBottomY,
      farRenderHeight
    );
    drawParallaxMountainsLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.toTheme,
      blend.blendT,
      farBottomY,
      farRenderHeight
    );
  }
}

function drawSailboat(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Hull
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(x, y + 4, 12, 3);
  // White triangular sail
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(x + 6, y - 8);
  ctx.lineTo(x + 11, y + 3);
  ctx.lineTo(x + 6, y + 3);
  ctx.fill();
}

function drawIndustrialChimney(ctx: CanvasRenderingContext2D, x: number, baseY: number) {
  // Red-brick tall chimney
  ctx.fillStyle = '#991b1b';
  ctx.fillRect(x, baseY - 45, 8, 45);
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(x + 4, baseY - 45, 4, 45);
  // White smoke puff
  ctx.fillStyle = 'rgba(226, 232, 240, 0.7)';
  ctx.fillRect(x + 1, baseY - 52, 6, 5);
  ctx.fillRect(x + 4, baseY - 58, 8, 5);
}

function drawFlemishWindmill(ctx: CanvasRenderingContext2D, x: number, baseY: number) {
  // Octagonal wooden mill body
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x, baseY - 30, 16, 30);
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x + 2, baseY - 28, 12, 26);
  // Cap
  ctx.fillStyle = '#1c1917';
  ctx.fillRect(x + 2, baseY - 35, 12, 5);
  // Cross blades
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x + 8 - 14, baseY - 32 - 14);
  ctx.lineTo(x + 8 + 14, baseY - 32 + 14);
  ctx.moveTo(x + 8 - 14, baseY - 32 + 14);
  ctx.lineTo(x + 8 + 14, baseY - 32 - 14);
  ctx.stroke();
}

function drawParallaxNearRoadLayer(
  _ctx: CanvasRenderingContext2D,
  _width: number,
  _height: number,
  _cameraDistance: number,
  _pixelsPerMeter: number,
  _theme: RouteTheme,
  _alpha: number,
  _nearBottomY: number
) {
  // Decoupled 2-layer biome system uses Far + Mid PNG layers plus procedural roadside verge
}

function drawParallaxNearRoad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  blend: SceneBlendState,
  nearBottomY: number
) {
  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawParallaxNearRoadLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.fromTheme,
      1,
      nearBottomY
    );
  } else if (blend.blendT >= 0.999) {
    drawParallaxNearRoadLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.toTheme,
      1,
      nearBottomY
    );
  } else {
    drawParallaxNearRoadLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.fromTheme,
      1 - blend.blendT,
      nearBottomY
    );
    drawParallaxNearRoadLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      blend.toTheme,
      blend.blendT,
      nearBottomY
    );
  }
}

function drawParallaxFoothillsLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  theme: RouteTheme,
  alpha: number,
  midBottomY: number,
  midRenderHeight: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = alpha;

  const midScrollPx = computeParallaxLayerScrollPx(
    cameraDistance,
    pixelsPerMeter,
    PARALLAX_MID_SPEED_RATIO
  );

  const midImg = getLayerImageForTheme(theme, 'mid');
  if (isImageReady(midImg)) {
    const atmo = getAtmosphericPerspectiveStyle(theme);
    drawTiledParallaxImage(
      ctx,
      midImg,
      width,
      height,
      midScrollPx,
      midBottomY,
      midRenderHeight,
      atmo.midHazeRgba
    );
    ctx.restore();
    return;
  }

  const parallaxX = ((midScrollPx % 240) + 240) % 240;
  const baseY = midBottomY;

  if (theme === 'strade') {
    ctx.fillStyle = '#a16207';
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      ctx.fillRect(hillX, baseY - 30, 120, 40);

      drawTuscanCypress(ctx, hillX + 25, baseY - 48);
      drawTuscanCypress(ctx, hillX + 40, baseY - 54);
      drawTuscanCypress(ctx, hillX + 52, baseY - 45);

      if (Math.floor((x + 1000) / 120) % 2 === 0) {
        drawTuscanVilla(ctx, hillX + 75, baseY - 32);
      }
    }
    ctx.restore();
    return;
  }

  if (theme === 'coastal') {
    ctx.fillStyle = '#15803d';
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      ctx.fillRect(hillX, baseY - 32, 120, 42);

      drawSeasidePalm(ctx, hillX + 30, baseY - 48);
      drawSeasidePalm(ctx, hillX + 85, baseY - 52);

      if (Math.floor((x + 1000) / 120) % 2 === 0) {
        drawRivieraVilla(ctx, hillX + 50, baseY - 34);
      }
    }
    ctx.restore();
    return;
  }

  if (theme === 'roubaix') {
    ctx.fillStyle = '#3f6212';
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      ctx.fillRect(hillX, baseY - 26, 120, 36);

      if (Math.floor((x + 1000) / 120) % 2 === 0) {
        drawFlemishBarn(ctx, hillX + 35, baseY - 30);
      }
      drawHayBale(ctx, hillX + 85, baseY - 20);
    }
    ctx.restore();
    return;
  }

  if (theme === 'kyushu') {
    const kyushuHillBaseY = baseY;
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      const seed = Math.floor((x + 1200) / 120);

      // Stepped autumn terraced Kyushu hills rising visibly above the road verge
      ctx.fillStyle = '#92400e';
      ctx.fillRect(hillX, kyushuHillBaseY - 26, 120, 48);
      ctx.fillStyle = '#b45309';
      ctx.fillRect(hillX, kyushuHillBaseY - 18, 120, 10);
      ctx.fillStyle = '#d97706';
      ctx.fillRect(hillX + 6, kyushuHillBaseY - 8, 108, 6);
      ctx.fillStyle = '#78691e';
      ctx.fillRect(hillX, kyushuHillBaseY - 2, 120, 24);

      drawJapaneseMaple(ctx, hillX + 14, kyushuHillBaseY - 46);
      drawGoldenGinkgo(ctx, hillX + 86, kyushuHillBaseY - 48);
      if (seed % 2 === 0) {
        drawJapaneseTorii(ctx, hillX + 48, kyushuHillBaseY - 34);
      } else {
        drawJapaneseFarmhouse(ctx, hillX + 44, kyushuHillBaseY - 32);
      }
    }
    ctx.restore();
    return;
  }

  if (theme === 'gyeongnam') {
    const gyeongnamHillBaseY = baseY;
    const gyeongnamParallaxX = ((midScrollPx % 280) + 280) % 280;
    for (let x = -280; x < width + 280; x += 140) {
      const hillX = x - gyeongnamParallaxX;
      const seed = Math.floor((x + 1400) / 140);

      // Lush rolling South Sea coastal green hills
      ctx.fillStyle = '#15803d';
      ctx.beginPath();
      ctx.ellipse(hillX + 70, gyeongnamHillBaseY + 8, 95, 42, 0, Math.PI, 0);
      ctx.fill();

      ctx.fillStyle = '#16a34a';
      ctx.beginPath();
      ctx.ellipse(hillX + 110, gyeongnamHillBaseY + 12, 75, 34, 0, Math.PI, 0);
      ctx.fill();

      // Hilltop landmarks from inspiration artwork: Windy Hill Windmill & Hanok Pavilions
      if (seed % 3 === 0) {
        drawWindyHillWindmill(ctx, hillX + 50, gyeongnamHillBaseY - 26);
      } else if (seed % 3 === 1) {
        drawKoreanHanokPavilion(ctx, hillX + 55, gyeongnamHillBaseY - 22);
      } else {
        drawRivieraVilla(ctx, hillX + 45, gyeongnamHillBaseY - 18);
        drawKoreanRedPine(ctx, hillX + 90, gyeongnamHillBaseY - 36);
      }
    }
    ctx.restore();
    return;
  }

  if (theme === 'croatia') {
    const croatiaHillBaseY = baseY;
    ctx.fillStyle = '#a49540';
    ctx.fillRect(0, croatiaHillBaseY - 14, width, Math.max(40, height - (croatiaHillBaseY - 14)));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      drawTuscanCypress(ctx, hillX + 24, croatiaHillBaseY - 40);
      ctx.fillStyle = '#a8a29e';
      ctx.fillRect(hillX + 42, croatiaHillBaseY - 18, 48, 6);
    }
    ctx.restore();
    return;
  }

  if (theme === 'poyang') {
    const poyangHillBaseY = baseY;
    ctx.fillStyle = '#2d7b2b';
    ctx.fillRect(0, poyangHillBaseY - 14, width, Math.max(40, height - (poyangHillBaseY - 14)));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      ctx.fillStyle = '#15803d';
      ctx.fillRect(hillX, poyangHillBaseY - 26, 120, 14);
      drawBambooCluster(ctx, hillX + 18, poyangHillBaseY - 44);
      drawHuiGardenWall(ctx, hillX + 54, poyangHillBaseY - 22);
    }
    ctx.restore();
    return;
  }

  if (theme === 'poland') {
    const polandHillBaseY = baseY;
    ctx.fillStyle = '#2b7423';
    ctx.fillRect(0, polandHillBaseY - 14, width, Math.max(40, height - (polandHillBaseY - 14)));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      drawPolishBirchTree(ctx, hillX + 22, polandHillBaseY - 44);
      drawWoodenPastureFence(ctx, hillX + 48, polandHillBaseY - 22);
    }
    ctx.restore();
    return;
  }

  if (theme === 'france') {
    const franceHillBaseY = baseY;
    ctx.fillStyle = '#2f6707';
    ctx.fillRect(0, franceHillBaseY - 14, width, Math.max(40, height - (franceHillBaseY - 14)));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      drawLavenderRow(ctx, hillX + 16, franceHillBaseY - 24);
      drawSunflowerCluster(ctx, hillX + 68, franceHillBaseY - 30);
    }
    ctx.restore();
    return;
  }

  if (theme === 'middleeast' || theme === 'desert') {
    const desertBaseY = baseY;
    ctx.fillStyle = '#e7a75f';
    ctx.fillRect(0, desertBaseY - 14, width, Math.max(40, height - (desertBaseY - 14)));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      ctx.fillStyle = '#cb8047';
      ctx.fillRect(hillX, desertBaseY - 28, 120, 16);
      ctx.fillStyle = '#ac543c';
      ctx.fillRect(hillX + 24, desertBaseY - 38, 42, 12);
    }
    ctx.restore();
    return;
  }

  ctx.fillStyle = theme === 'alpine' ? '#14532d' : '#16a34a';
  for (let x = -240; x < width + 240; x += 120) {
    const hillX = x - parallaxX;
    ctx.fillRect(hillX, baseY - 35, 120, 45);

    drawPixelPineTree(ctx, hillX + 30, baseY - 45);
    drawPixelPineTree(ctx, hillX + 80, baseY - 50);

    if (theme === 'alpine' && Math.floor((x + 1000) / 120) % 2 === 0) {
      drawAlpineChalet(ctx, hillX + 50, baseY - 32);
    } else if (Math.floor((x + 1000) / 120) % 2 === 0) {
      drawPixelCow(ctx, hillX + 50, baseY - 28);
    }
  }
  ctx.restore();
}

function drawParallaxFoothills(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  blend: SceneBlendState,
  midBottomY: number,
  midRenderHeight: number,
  visibleSpans?: VisibleSceneSpan[],
  featherHalfPx: number = 96
) {
  const drawLayerWithFallbackHaze = (
    targetCtx: CanvasRenderingContext2D,
    theme: RouteTheme,
    alpha: number
  ) => {
    drawParallaxFoothillsLayer(
      targetCtx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      theme,
      alpha,
      midBottomY,
      midRenderHeight
    );
    const scenery = resolveCourseSceneryConfig(getActiveRoute(), theme);
    if (alpha > 0.01 && !isImageReady(loadThemeImage(scenery.midLayer))) {
      const washTop = Math.max(0, Math.round(midBottomY - 34));
      const washH = Math.max(0, height - washTop);
      if (washH > 0) {
        targetCtx.save();
        targetCtx.globalAlpha = alpha;
        targetCtx.fillStyle = getAtmosphericPerspectiveStyle(theme).midHazeRgba;
        targetCtx.fillRect(0, washTop, width, washH);
        targetCtx.restore();
      }
    }
  };

  if (visibleSpans && visibleSpans.length > 0) {
    const midSpans = collapseSceneSpans(visibleSpans, (s) => s.theme);
    const midTop = Math.max(0, Math.floor(midBottomY - Math.max(midRenderHeight, 220) - 16));
    drawFeatheredHorizontalSpans(
      ctx,
      width,
      height,
      midSpans,
      featherHalfPx,
      (targetCtx, span) => {
        drawLayerWithFallbackHaze(targetCtx, span.theme, 1);
      },
      { top: midTop, bottom: height }
    );
    return;
  }

  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawLayerWithFallbackHaze(ctx, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawLayerWithFallbackHaze(ctx, blend.toTheme, 1);
  } else {
    drawLayerWithFallbackHaze(ctx, blend.fromTheme, 1 - blend.blendT);
    drawLayerWithFallbackHaze(ctx, blend.toTheme, blend.blendT);
  }
}

interface CachedRoadsidePropSprite {
  canvas: HTMLCanvasElement;
  logicalW: number;
  logicalH: number;
  originX: number;
  originY: number;
}

const roadsidePropSpriteCache = new Map<string, CachedRoadsidePropSprite>();

function drawCachedRoadsideProp(
  ctx: CanvasRenderingContext2D,
  cacheKey: string,
  x: number,
  y: number,
  minXOffset: number,
  minYOffset: number,
  logicalW: number,
  logicalH: number,
  drawFn: (targetCtx: CanvasRenderingContext2D) => void
) {
  if (typeof document === 'undefined') {
    ctx.save();
    ctx.translate(x, y);
    drawFn(ctx);
    ctx.restore();
    return;
  }

  let cached = roadsidePropSpriteCache.get(cacheKey);
  if (!cached) {
    const scale = 2; // 2x supersampled sprite for smooth sub-pixel blitting
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.ceil(logicalW * scale);
    offscreen.height = Math.ceil(logicalH * scale);
    const oCtx = offscreen.getContext('2d');
    if (!oCtx) {
      ctx.save();
      ctx.translate(x, y);
      drawFn(ctx);
      ctx.restore();
      return;
    }
    oCtx.imageSmoothingEnabled = false;
    oCtx.scale(scale, scale);
    oCtx.translate(-minXOffset, -minYOffset);
    drawFn(oCtx);
    cached = {
      canvas: offscreen,
      logicalW,
      logicalH,
      originX: minXOffset,
      originY: minYOffset,
    };
    roadsidePropSpriteCache.set(cacheKey, cached);
  }

  const prevSmoothing = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }
  ctx.drawImage(
    cached.canvas,
    x + cached.originX,
    y + cached.originY,
    cached.logicalW,
    cached.logicalH
  );
  ctx.imageSmoothingEnabled = prevSmoothing;
}

/**
 * Renders a sculpted, 2px-snapped organic 16-bit pixel-art foliage lobe with upper-left
 * directional sunlight (deep shadow -> mid canopy -> sunlit leaf crown -> subtle highlight).
 */
function drawPixelFoliageCluster(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  pal: { deep: string; mid: string; sun: string; hi?: string },
  seed: number = 1
) {
  const px = 2;
  const x0 = Math.round(cx);
  const y0 = Math.round(cy);
  const gxMax = Math.ceil(rx / px);
  const gyMax = Math.ceil(ry / px);
  for (let gy = -gyMax; gy <= gyMax; gy++) {
    for (let gx = -gxMax; gx <= gxMax; gx++) {
      const nx = (gx * px) / Math.max(2, rx);
      const ny = (gy * px) / Math.max(2, ry);
      const d = nx * nx + ny * ny;
      const jitter = ((((gx * 37 + gy * 17 + seed * 53) & 15) / 15) - 0.5) * 0.24;
      if (d <= 1.0 + jitter) {
        const lit = -nx * 0.62 - ny * 0.62 + jitter * 0.45;
        if (pal.hi && lit > 0.58 && d < 0.72) {
          ctx.fillStyle = pal.hi;
        } else if (lit > 0.14) {
          ctx.fillStyle = pal.sun;
        } else if (lit < -0.26 || ny > 0.48) {
          ctx.fillStyle = pal.deep;
        } else {
          ctx.fillStyle = pal.mid;
        }
        ctx.fillRect(x0 + gx * px, y0 + gy * px, px, px);
      }
    }
  }
}

function drawTuscanCypress(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'tuscanCypress', x, y, -8, -8, 28, 48, (tCtx) => {
    // Sculpted 16-bit Tuscan pencil cypress with upper-left sunlit needles & shaded right side
    tCtx.fillStyle = '#3f2a1d';
    tCtx.fillRect(4, 26, 2, 6);
    const pal = { deep: '#063324', mid: '#0d4f34', sun: '#1f6f46', hi: '#3a8c57' };
    drawPixelFoliageCluster(tCtx, 5, 21, 5, 7, pal, 1);
    drawPixelFoliageCluster(tCtx, 5, 13, 4, 7, pal, 3);
    drawPixelFoliageCluster(tCtx, 5, 5, 3, 5, pal, 5);
    tCtx.fillStyle = pal.sun;
    tCtx.fillRect(4, -2, 2, 4);
  });
}

function drawTuscanVilla(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Stone walls
  ctx.fillStyle = '#fef3c7';
  ctx.fillRect(x, y + 6, 22, 14);
  // Terracotta roof
  ctx.fillStyle = '#b45309';
  ctx.beginPath();
  ctx.moveTo(x - 2, y + 6);
  ctx.lineTo(x + 11, y);
  ctx.lineTo(x + 24, y + 6);
  ctx.fill();
  // Windows
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x + 4, y + 10, 3, 4);
  ctx.fillRect(x + 15, y + 10, 3, 4);
}

function drawSeasidePalm(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'seasidePalm', x, y, -14, -12, 36, 48, (tCtx) => {
    // Gently curved textured palm trunk with sunlit bark rings
    tCtx.fillStyle = '#452411';
    tCtx.fillRect(6, 18, 4, 14);
    tCtx.fillRect(4, 10, 4, 10);
    tCtx.fillRect(2, 2, 4, 10);
    tCtx.fillStyle = '#854d27';
    tCtx.fillRect(6, 18, 2, 14);
    tCtx.fillRect(4, 10, 2, 10);
    tCtx.fillRect(2, 2, 2, 10);
    // Arching shaded palm fronds
    const fronds: Array<[number, number, number, number, string]> = [
      [-10, 0, 12, 2, '#14532d'],
      [-8, -2, 10, 2, '#16a34a'],
      [4, 0, 12, 2, '#14532d'],
      [4, -2, 10, 2, '#22c55e'],
      [-8, 4, 10, 2, '#0f3d20'],
      [6, 4, 10, 2, '#0f3d20'],
      [-4, -6, 12, 2, '#22c55e'],
      [-2, -8, 8, 2, '#4ade80'],
    ];
    for (const [dx, dy, w, h, col] of fronds) {
      tCtx.fillStyle = col;
      tCtx.fillRect(dx, dy, w, h);
    }
  });
}

function drawRivieraVilla(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Pastel pink villa
  ctx.fillStyle = '#fbcfe8';
  ctx.fillRect(x, y + 4, 20, 16);
  // Terracotta roof
  ctx.fillStyle = '#ea580c';
  ctx.fillRect(x - 2, y + 2, 24, 4);
  // Blue shutters
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(x + 4, y + 8, 4, 5);
  ctx.fillRect(x + 12, y + 8, 4, 5);
}

function drawFlemishBarn(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Red brick barn
  ctx.fillStyle = '#991b1b';
  ctx.fillRect(x, y + 4, 24, 14);
  // Dark slate steep pitched roof
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.moveTo(x - 2, y + 4);
  ctx.lineTo(x + 12, y - 4);
  ctx.lineTo(x + 26, y + 4);
  ctx.fill();
  // Barn doors
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x + 9, y + 8, 6, 10);
}

function drawHayBale(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'hayBale', x, y, -4, -4, 24, 20, (tCtx) => {
    // Rounded golden 16-bit hay bale roll with spiral shadow
    tCtx.fillStyle = '#713f12';
    tCtx.fillRect(0, 2, 12, 8);
    tCtx.fillRect(2, 0, 8, 10);
    tCtx.fillStyle = '#ca8a04';
    tCtx.fillRect(2, 2, 8, 6);
    tCtx.fillStyle = '#eab308';
    tCtx.fillRect(2, 0, 8, 4);
    tCtx.fillStyle = '#fef08a';
    tCtx.fillRect(2, 0, 4, 2);
    tCtx.fillStyle = '#854d0e';
    tCtx.fillRect(4, 4, 4, 2);
  });
}

function drawAlpineChalet(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Timber logs
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x, y + 6, 22, 14);
  // Overhanging roof
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x - 3, y + 3, 28, 4);
  // Flower box
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(x + 4, y + 14, 6, 2);
}

function drawPixelPineTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'pixelPineTree', x, y, -6, -6, 28, 38, (tCtx) => {
    tCtx.fillStyle = '#452411';
    tCtx.fillRect(5, 16, 4, 10);
    tCtx.fillStyle = '#78350f';
    tCtx.fillRect(5, 16, 2, 10);
    const pal = { deep: '#082f1b', mid: '#14532d', sun: '#227a3e', hi: '#45a358' };
    drawPixelFoliageCluster(tCtx, 7, 13, 6, 4, pal, 2);
    drawPixelFoliageCluster(tCtx, 7, 7, 5, 4, pal, 4);
    drawPixelFoliageCluster(tCtx, 7, 2, 3, 3, pal, 6);
  });
}

function drawPixelCow(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Body (white with black patches)
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x, y, 14, 8);
  // Patches
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x + 2, y + 1, 4, 4);
  ctx.fillRect(x + 8, y + 3, 3, 3);
  // Head
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x + 12, y - 2, 5, 5);
  // Legs
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x + 1, y + 8, 2, 4);
  ctx.fillRect(x + 4, y + 8, 2, 4);
  ctx.fillRect(x + 9, y + 8, 2, 4);
  ctx.fillRect(x + 12, y + 8, 2, 4);
}

function drawJapaneseMaple(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'japaneseMaple', x, y, -8, -6, 32, 40, (tCtx) => {
    // Slender dark-barked momiji trunk with upper branches
    tCtx.fillStyle = '#361a0e';
    tCtx.fillRect(6, 14, 4, 14);
    tCtx.fillStyle = '#5c311c';
    tCtx.fillRect(6, 14, 2, 14);
    tCtx.fillStyle = '#361a0e';
    tCtx.fillRect(4, 12, 4, 2);
    tCtx.fillRect(8, 11, 4, 2);
    // Layered sculpted crimson & vermilion autumn maple canopy
    const pal = { deep: '#7f1d1d', mid: '#b91c1c', sun: '#dc2626', hi: '#f97316' };
    drawPixelFoliageCluster(tCtx, 4, 11, 6, 5, pal, 3);
    drawPixelFoliageCluster(tCtx, 12, 11, 6, 5, pal, 5);
    drawPixelFoliageCluster(tCtx, 8, 5, 7, 5, pal, 7);
  });
}

function drawGoldenGinkgo(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'goldenGinkgo', x, y, -8, -6, 30, 40, (tCtx) => {
    tCtx.fillStyle = '#472c18';
    tCtx.fillRect(5, 14, 4, 14);
    tCtx.fillStyle = '#734b2b';
    tCtx.fillRect(5, 14, 2, 14);
    // Sculpted autumn golden ginkgo foliage clusters
    const pal = { deep: '#854d0e', mid: '#ca8a04', sun: '#eab308', hi: '#fef08a' };
    drawPixelFoliageCluster(tCtx, 4, 11, 5, 5, pal, 2);
    drawPixelFoliageCluster(tCtx, 10, 11, 5, 5, pal, 4);
    drawPixelFoliageCluster(tCtx, 7, 4, 6, 5, pal, 6);
  });
}

function drawJapaneseTorii(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'japaneseTorii', x, y, -4, -4, 32, 32, (tCtx) => {
    // Vermilion pillars
    tCtx.fillStyle = '#dc2626';
    tCtx.fillRect(3, 6, 3, 18);
    tCtx.fillRect(16, 6, 3, 18);
    // Lower beam (nuki)
    tCtx.fillRect(1, 10, 20, 3);
    // Upper lintel (kasagi) with dark slate top
    tCtx.fillRect(-1, 4, 24, 3);
    tCtx.fillStyle = '#1e293b';
    tCtx.fillRect(-2, 2, 26, 2);
  });
}

function drawJapaneseFarmhouse(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Plaster & dark timber walls
  ctx.fillStyle = '#fef3c7';
  ctx.fillRect(x + 2, y + 8, 22, 14);
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x + 9, y + 13, 8, 9); // shoji/wood door
  ctx.fillRect(x + 4, y + 11, 3, 4);
  ctx.fillRect(x + 19, y + 11, 3, 4);
  // Sweeping dark-slate kawara tiled roof
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x - 2, y + 5, 30, 4);
  ctx.fillRect(x + 2, y + 2, 22, 3);
  ctx.fillStyle = '#475569';
  ctx.fillRect(x + 5, y, 16, 2);
}

function drawGeogaSuspensionBridge(ctx: CanvasRenderingContext2D, x: number, baseY: number) {
  // Roadway span deck
  ctx.fillStyle = '#334155';
  ctx.fillRect(x - 20, baseY - 14, 160, 4);
  ctx.fillStyle = '#64748b';
  ctx.fillRect(x - 20, baseY - 15, 160, 1);

  // Twin suspension towers (pylons)
  const towerPositions = [x + 25, x + 105];
  for (const tx of towerPositions) {
    ctx.fillStyle = '#64748b';
    ctx.fillRect(tx, baseY - 56, 5, 42);
    ctx.fillRect(tx + 11, baseY - 56, 5, 42);
    ctx.fillRect(tx, baseY - 50, 16, 3);
    ctx.fillRect(tx, baseY - 34, 16, 3);
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(tx - 1, baseY - 58, 18, 3);
  }

  // Catenary cables (main sweeping suspension cable)
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x - 10, baseY - 14);
  ctx.quadraticCurveTo(x + 7, baseY - 32, x + 25 + 2, baseY - 56);
  ctx.quadraticCurveTo(x + 65, baseY - 18, x + 105 + 8, baseY - 56);
  ctx.quadraticCurveTo(x + 125, baseY - 32, x + 140, baseY - 14);
  ctx.stroke();

  // Vertical suspender cables
  ctx.strokeStyle = 'rgba(203, 213, 225, 0.6)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (let sx = x + 35; sx <= x + 95; sx += 10) {
    const norm = (sx - (x + 65)) / 30;
    const cableY = baseY - 24 - (1 - norm * norm) * 4;
    ctx.moveTo(sx, cableY);
    ctx.lineTo(sx, baseY - 14);
  }
  ctx.stroke();
}

function drawRockySeaStack(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Craggy sea pillar (Haegeumgang / Sinseondae rock)
  ctx.fillStyle = '#334155';
  ctx.fillRect(x + 3, y - 22, 12, 24);
  ctx.fillStyle = '#475569';
  ctx.fillRect(x + 5, y - 18, 6, 20);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x, y - 12, 6, 14);
  ctx.fillRect(x + 11, y - 10, 6, 12);
  // Coastal vegetation crown
  ctx.fillStyle = '#15803d';
  ctx.fillRect(x + 4, y - 24, 10, 3);
  // Sea foam
  ctx.fillStyle = '#e0f2fe';
  ctx.fillRect(x - 2, y + 1, 20, 2);
}

function drawWindyHillWindmill(ctx: CanvasRenderingContext2D, x: number, baseY: number) {
  // Octagonal wooden windmill tower body (inspired by Windy Hill in Geoje)
  ctx.fillStyle = '#78350f';
  ctx.beginPath();
  ctx.moveTo(x + 4, baseY);
  ctx.lineTo(x + 7, baseY - 32);
  ctx.lineTo(x + 19, baseY - 32);
  ctx.lineTo(x + 22, baseY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#451a03';
  ctx.beginPath();
  ctx.moveTo(x + 13, baseY);
  ctx.lineTo(x + 13, baseY - 32);
  ctx.lineTo(x + 19, baseY - 32);
  ctx.lineTo(x + 22, baseY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#fef08a';
  ctx.fillRect(x + 9, baseY - 20, 3, 4);

  // Conical dark gray cap
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.moveTo(x + 5, baseY - 32);
  ctx.lineTo(x + 13, baseY - 40);
  ctx.lineTo(x + 21, baseY - 32);
  ctx.closePath();
  ctx.fill();

  // 4 white cross blades
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x + 13 - 16, baseY - 35 - 16);
  ctx.lineTo(x + 13 + 16, baseY - 35 + 16);
  ctx.moveTo(x + 13 - 16, baseY - 35 + 16);
  ctx.lineTo(x + 13 + 16, baseY - 35 - 16);
  ctx.stroke();

  ctx.fillStyle = '#b45309';
  ctx.fillRect(x + 11, baseY - 37, 4, 4);
}

function drawKoreanHanokPavilion(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Raised stone base
  ctx.fillStyle = '#64748b';
  ctx.fillRect(x + 2, y + 16, 26, 4);
  // Reddish-brown timber pillars
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x + 5, y + 6, 3, 11);
  ctx.fillRect(x + 14, y + 6, 3, 11);
  ctx.fillRect(x + 22, y + 6, 3, 11);
  // White paper walls
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x + 8, y + 8, 6, 8);
  ctx.fillRect(x + 17, y + 8, 5, 8);
  // Korean curved Giwa tiled roof with upturned eaves
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.moveTo(x - 4, y + 6);
  ctx.quadraticCurveTo(x + 15, y + 1, x + 34, y + 6);
  ctx.lineTo(x + 29, y);
  ctx.quadraticCurveTo(x + 15, y - 3, x + 1, y);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#475569';
  ctx.fillRect(x + 4, y + 1, 22, 2);
}

function drawKoreanRedPine(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'koreanRedPine', x, y, -8, -4, 42, 44, (tCtx) => {
    // Sinuous twisting red-brown trunk (Sonamu)
    tCtx.fillStyle = '#78350f';
    tCtx.beginPath();
    tCtx.moveTo(8, 36);
    tCtx.quadraticCurveTo(4, 24, 11, 14);
    tCtx.lineTo(14, 14);
    tCtx.quadraticCurveTo(8, 24, 12, 36);
    tCtx.closePath();
    tCtx.fill();

    tCtx.fillStyle = '#9a3412';
    tCtx.fillRect(7, 22, 3, 8);

    // Horizontal cloud-like pads of deep dark-green pine needles
    tCtx.fillStyle = '#14532d';
    tCtx.fillRect(2, 6, 20, 5);
    tCtx.fillStyle = '#166534';
    tCtx.fillRect(5, 3, 14, 4);

    tCtx.fillStyle = '#14532d';
    tCtx.fillRect(12, 14, 16, 5);
    tCtx.fillStyle = '#166534';
    tCtx.fillRect(14, 12, 12, 3);

    tCtx.fillStyle = '#14532d';
    tCtx.fillRect(-4, 18, 14, 4);
    tCtx.fillStyle = '#166534';
    tCtx.fillRect(-2, 16, 10, 3);
  });
}

function drawCamelliaBush(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'camelliaBush', x, y, -6, -4, 32, 24, (tCtx) => {
    // Dongbaek flower bush of Geoje & Gyeongnam
    tCtx.fillStyle = '#14532d';
    tCtx.beginPath();
    tCtx.ellipse(10, 8, 12, 8, 0, 0, Math.PI * 2);
    tCtx.fill();

    tCtx.fillStyle = '#166534';
    tCtx.beginPath();
    tCtx.ellipse(9, 6, 9, 6, 0, 0, Math.PI * 2);
    tCtx.fill();

    const blossoms = [
      [4, 4],
      [12, 3],
      [8, 8],
      [15, 7],
      [5, 10],
    ];
    for (const [bx, by] of blossoms) {
      tCtx.fillStyle = '#dc2626';
      tCtx.fillRect(bx, by, 3, 3);
      tCtx.fillStyle = '#ef4444';
      tCtx.fillRect(bx + 1, by + 1, 2, 2);
      tCtx.fillStyle = '#facc15';
      tCtx.fillRect(bx + 1, by + 1, 1, 1);
    }
  });
}

function drawStoneFortressWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'stoneFortressWall', x, y, -4, -4, 40, 28, (tCtx) => {
    // Ashlar stone masonry fortress ramparts (Sanseong)
    tCtx.fillStyle = '#475569';
    tCtx.fillRect(0, 4, 32, 16);
    tCtx.fillStyle = '#64748b';
    tCtx.fillRect(1, 0, 8, 5);
    tCtx.fillRect(13, 0, 8, 5);
    tCtx.fillRect(25, 0, 7, 5);
    tCtx.fillStyle = '#94a3b8';
    tCtx.fillRect(2, 6, 12, 4);
    tCtx.fillRect(16, 6, 14, 4);
    tCtx.fillRect(4, 12, 13, 4);
    tCtx.fillRect(19, 12, 11, 4);
  });
}

/**
 * Traces a smooth C1-continuous quadratic Bezier curve through sample points using midpoints.
 */
function traceSmoothCurve(
  ctx: CanvasRenderingContext2D,
  pts: Array<{ x: number; y: number }>,
  reverse = false
) {
  if (pts.length < 2) return;
  const len = pts.length;
  if (!reverse) {
    ctx.lineTo(pts[0].x, pts[0].y);
    for (let i = 0; i < len - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const midX = (p0.x + p1.x) * 0.5;
      const midY = (p0.y + p1.y) * 0.5;
      ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
    }
    ctx.lineTo(pts[len - 1].x, pts[len - 1].y);
  } else {
    ctx.lineTo(pts[len - 1].x, pts[len - 1].y);
    for (let i = len - 1; i > 0; i--) {
      const p0 = pts[i];
      const p1 = pts[i - 1];
      const midX = (p0.x + p1.x) * 0.5;
      const midY = (p0.y + p1.y) * 0.5;
      ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
    }
    ctx.lineTo(pts[0].x, pts[0].y);
  }
}

function getVergeColor(theme: RouteTheme, _roadType?: 'tarmac' | 'cobbles' | 'sterrato'): string {
  const key = resolveRoadsidePaletteKey(theme);
  if (key === 'croatia') return '#a49540';
  if (key === 'poyang') return '#2d7b2b';
  if (key === 'poland') return '#56521b';
  if (key === 'france') return '#2f6707';
  if (key === 'arid') return '#c6985e';
  if (key === 'middleeast') return '#d89854';
  if (key === 'kyushu') return '#398b04';
  if (key === 'gyeongnam') return '#7c8b46';
  if (key === 'strade') return '#968d12';
  if (key === 'roubaix') return '#524634';
  return key === 'alpine' ? '#689050' : '#15803d';
}

function getDitchColor(_roadType?: 'tarmac' | 'cobbles' | 'sterrato', theme?: RouteTheme): string {
  const key = resolveRoadsidePaletteKey(theme || 'classic');
  if (key === 'croatia') return '#a49540';
  if (key === 'poyang') return '#164e26';
  if (key === 'poland') return '#31290a';
  if (key === 'france') return '#1a4308';
  if (key === 'arid') return '#3d4223';
  if (key === 'middleeast') return '#763e24';
  if (key === 'kyushu') return '#163f04';
  if (key === 'gyeongnam') return '#384b1f';
  if (key === 'strade') return '#534f0b';
  if (key === 'roubaix') return '#2e251c';
  return '#0f3d1b';
}

function getRoadRibbonColor(roadType: 'tarmac' | 'cobbles' | 'sterrato'): string {
  if (roadType === 'cobbles') return '#475569';
  if (roadType === 'sterrato') return '#8c5835';
  return '#334155';
}

function drawRoadSurfaceTexture(
  ctx: CanvasRenderingContext2D,
  roadType: 'tarmac' | 'cobbles' | 'sterrato',
  theme: RouteTheme,
  width: number,
  centerPts: Array<{ x: number; y: number }>,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  minX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  alpha: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  if (roadType === 'cobbles') {
    // Subtle sunlit granite highlights & deep joint accents layered gently over the 512px pavé tile
    const cobbleStepMeters = 2.0;
    const startD =
      Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / cobbleStepMeters) *
      cobbleStepMeters;
    const endD = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

    for (let d = startD; d <= endD; d += cobbleStepMeters) {
      const sx = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
      if (sx < -20 || sx > width + 20) continue;
      const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
      const yCenter = getRoadCenterY(realD);
      const tileIdx = Math.round(d / cobbleStepMeters);
      const w = Math.max(6, Math.round(cobbleStepMeters * pixelsPerMeter * 0.44));
      const yNext = getRoadCenterY(realD + w / pixelsPerMeter);
      const slope = (yNext - yCenter) / w;
      drawShearedAtSlope(ctx, sx + 2, yCenter, slope, () => {
        if (Math.abs(tileIdx) % 2 === 0) {
          ctx.fillStyle = 'rgba(226, 232, 240, 0.16)';
          ctx.fillRect(0, -10, w, 2);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
          ctx.fillRect(2, -2, w - 2, 2);
        } else {
          ctx.fillStyle = 'rgba(226, 232, 240, 0.14)';
          ctx.fillRect(0, 4, w, 2);
          ctx.fillStyle = 'rgba(15, 23, 42, 0.20)';
          ctx.fillRect(2, 12, w - 2, 2);
        }
      });
    }
  } else if (roadType === 'sterrato') {
    const gravelStepMeters = 1.8;
    const startD =
      Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / gravelStepMeters) *
      gravelStepMeters;
    const endD = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

    for (let d = startD; d <= endD; d += gravelStepMeters) {
      const sx = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
      if (sx < -20 || sx > width + 20) continue;
      const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
      const yCenter = getRoadCenterY(realD);
      const seed = Math.abs(Math.round(d / gravelStepMeters));

      ctx.fillStyle = 'rgba(245, 233, 210, 0.55)';
      ctx.fillRect(sx, yCenter - 10 + (seed % 3) * 2, 4, 2);
      ctx.fillRect(sx + 8, yCenter + 8 - (seed % 2) * 3, 4, 2);
      ctx.fillStyle = 'rgba(108, 79, 52, 0.42)';
      ctx.fillRect(sx + 4, yCenter - 15 + (seed % 2) * 4, 4, 2);
      ctx.fillRect(sx + 10, yCenter + 13 - (seed % 3) * 2, 4, 2);
    }
  } else {
    const p = getGroundPalette(theme, roadType);
    const dashMeters = 3.0;
    const gapMeters = 5.0;
    const dashPx = Math.round(dashMeters * pixelsPerMeter);
    const gapPx = Math.round(gapMeters * pixelsPerMeter);
    const periodPx = dashPx + gapPx;

    const worldOffsetPx =
      ((sceneryDistance * pixelsPerMeter - (cameraX - minX)) % periodPx + periodPx) % periodPx;

    // Subtle dark asphalt recessed shadow beneath painted center dashes
    ctx.strokeStyle = p.centerLineShadow;
    ctx.globalAlpha = alpha * 0.48;
    ctx.lineWidth = 3.0;
    ctx.setLineDash([dashPx, gapPx]);
    ctx.lineDashOffset = worldOffsetPx;
    ctx.beginPath();
    ctx.moveTo(centerPts[0].x, centerPts[0].y + 1.5);
    traceSmoothCurve(
      ctx,
      centerPts.map((pt) => ({ x: pt.x, y: pt.y + 1.5 }))
    );
    ctx.stroke();

    // Slightly weathered, chalky painted center line (baked naturally into the 16-bit tarmac!)
    ctx.globalAlpha = alpha * 0.84;
    ctx.strokeStyle = p.centerLineColor;
    ctx.lineWidth = 2.4;
    ctx.setLineDash([dashPx, gapPx]);
    ctx.lineDashOffset = worldOffsetPx;
    ctx.beginPath();
    ctx.moveTo(centerPts[0].x, centerPts[0].y);
    traceSmoothCurve(ctx, centerPts);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

function isRoadsidePropSuppressedByDropOff(
  getDropOffSuppression: ((screenX: number) => number) | undefined,
  screenX: number
): boolean {
  if (!getDropOffSuppression) return false;
  return (
    getDropOffSuppression(screenX) > 0.04 ||
    getDropOffSuppression(screenX + 22) > 0.04 ||
    getDropOffSuppression(screenX + 44) > 0.04
  );
}

function drawRoadsidePropsForThemeKey(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  roadsideKey: RouteTheme,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  if (roadsideKey === 'kyushu') {
    drawKyushuRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'gyeongnam') {
    drawGyeongnamRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'croatia') {
    drawCroatiaRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'poyang') {
    drawPoyangRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'poland') {
    drawPolandRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'france') {
    drawFranceRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'arid') {
    drawAridRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else if (roadsideKey === 'middleeast') {
    drawMiddleEastRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, xRange, getDropOffSuppression);
  } else {
    drawThematicVergeProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, roadsideKey, xRange, getDropOffSuppression);
  }
}

function drawUndulatingRoad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  upperVergeHeight: number,
  getRoadCenterY: (dist: number) => number,
  blend: SceneBlendState,
  _finishDistance: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER,
  visibleSpansInput?: VisibleSceneSpan[],
  groundFeatherHalf: number = 24,
  roadFeatherHalf: number = 18,
  dropOffSpans?: ReadonlyArray<VisibleRoadsideDropOffSpan>
) {
  const dominantTheme = blend.blendT >= 0.5 ? blend.toTheme : blend.fromTheme;
  const dominantRoadType: RoadSurfaceType =
    blend.blendT >= 0.5 ? blend.toRoadType : blend.fromRoadType;

  const fallbackRoadsideTheme: RouteTheme = resolveCourseSceneryConfig(
    getActiveRoute(),
    dominantTheme
  ).roadsideTexture;

  const visibleSpans: VisibleSceneSpan[] =
    visibleSpansInput && visibleSpansInput.length > 0
      ? visibleSpansInput
      : [
          {
            theme: dominantTheme,
            roadsideTheme: fallbackRoadsideTheme,
            roadType: dominantRoadType,
            startMeters: -Infinity,
            endMeters: Infinity,
            startScreenX: -Infinity,
            endScreenX: Infinity,
            hasLeftBoundary: false,
            leftBoundaryScreenX: NaN,
            leftBoundaryMeters: NaN,
          },
        ];

  // Sample points across the canvas with generous margin
  const minX = -50;
  const maxX = width + 50;
  const step = 6;
  const count = Math.ceil((maxX - minX) / step) + 1;

  const points: Array<{ x: number; yCenter: number; yTop: number; yBottom: number; d: number }> = [];

  for (let i = 0; i < count; i++) {
    const x = minX + i * step;
    const d = cameraDistance + (x - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(d);
    const yTop = yCenter - roadThickness / 2;
    const yBottom = yCenter + roadThickness / 2;
    points.push({ x, yCenter, yTop, yBottom, d });
  }

  if (points.length < 2) return;

  const hasDropOffs = Boolean(dropOffSpans && dropOffSpans.length > 0);
  const getDropOffSuppression = hasDropOffs
    ? (screenX: number) => sampleDropOffVergeSuppression(dropOffSpans, screenX)
    : undefined;

  const topPts = points.map((p) => ({ x: p.x, y: p.yTop }));
  const bottomPts = points.map((p) => ({ x: p.x, y: p.yBottom }));
  const centerPts = points.map((p) => ({ x: p.x, y: p.yCenter }));
  const vergePts = points.map((p) => {
    const dropSupp = hasDropOffs ? sampleDropOffVergeSuppression(dropOffSpans, p.x) : 0;
    return { x: p.x, y: p.yTop - upperVergeHeight * (1 - dropSupp) };
  });

  const sceneryDistance = computeSceneryScrollDistance(cameraDistance, sceneryScrollMultiplier);
  const scrollPx = sceneryDistance * pixelsPerMeter - cameraX;

  const maxBottomY = Math.max(...bottomPts.map((p) => p.y));
  const minVergeY = Math.min(...vergePts.map((p) => p.y));
  const minRoadTopY = Math.min(...topPts.map((p) => p.y));
  const deepBottomY = Math.max(height + 2000, maxBottomY + 500);
  const deepBottomPts = points.map((p) => ({ x: p.x, y: deepBottomY }));

  // Collapse spans per layer group so untouched layers stay on the single-pass fast path
  const roadsideSpans = collapseSceneSpans(visibleSpans, (s) => s.roadsideTheme);
  const shoulderSpans = collapseSceneSpans(visibleSpans, (s) => `${s.roadsideTheme}:${s.roadType}`);
  const roadSpans = collapseSceneSpans(visibleSpans, (s) => `${s.roadType}:${s.theme}`);

  // 1 & 2. Under-road foreground embankment + Upper meadow verge + Contoured verge horizon rim
  // Wiped smoothly right-to-left at exact road scroll speed
  drawFeatheredHorizontalSpans(
    ctx,
    width,
    height,
    roadsideSpans,
    groundFeatherHalf,
    (targetCtx, span) => {
      const tiles = getCachedTerrainTiles(span.roadsideTheme, span.roadType);
      const vergeColor = getVergeColor(span.roadsideTheme);
      const ditchColor = getDitchColor(span.roadType, span.roadsideTheme);
      const groundPal = getGroundPalette(span.roadsideTheme);

      // 1. Under-road textured 16-bit foreground embankment fill — sheared cleanly along the road slope!
      fillSlopedTerrainRibbon(
        targetCtx,
        bottomPts,
        deepBottomPts,
        tiles ? tiles.foregroundTile : null,
        scrollPx,
        ditchColor,
        {
          repetition: 'repeat-x',
          stride: 3,
          baseFillColor: groundPal.fgShadow || ditchColor,
        }
      );

      // 2. Upper textured 16-bit meadow verge strip — sheared cleanly along the undulating verge
      //    and smoothly tapered down to 0px along cliffside drop-off parapets/guardrails
      fillSlopedTerrainRibbon(
        targetCtx,
        vergePts,
        topPts,
        tiles ? tiles.vergeTile : null,
        scrollPx,
        vergeColor,
        {
          repetition: 'repeat',
          stride: hasDropOffs ? 1 : 3,
          baseFillColor: groundPal.vergeMid || vergeColor,
        }
      );

      // 2b. Organic scalloped 16-bit grass & low-hedgerow rim blending mid.png seamlessly into the verge
      drawContouredVergeHorizonRim(
        targetCtx,
        width,
        cameraDistance,
        sceneryDistance,
        cameraX,
        pixelsPerMeter,
        getRoadCenterY,
        roadThickness,
        upperVergeHeight,
        span.roadsideTheme,
        span.roadType,
        getDropOffSuppression
      );
    },
    { top: Math.max(0, Math.floor(minVergeY - 28)), bottom: height }
  );

  // 2c. Mottled pixel gravel/earth shoulders bridging grass cleanly into asphalt/cobbles/sterrato
  drawFeatheredHorizontalSpans(
    ctx,
    width,
    height,
    shoulderSpans,
    groundFeatherHalf,
    (targetCtx, span) => {
      drawGravelRoadShoulders(
        targetCtx,
        width,
        cameraDistance,
        sceneryDistance,
        cameraX,
        pixelsPerMeter,
        getRoadCenterY,
        roadThickness,
        span.roadsideTheme,
        span.roadType,
        getDropOffSuppression
      );
    },
    {
      top: Math.max(0, Math.floor(minRoadTopY - 24)),
      bottom: Math.min(height, Math.ceil(maxBottomY + 24)),
    }
  );

  // 3, 4 & 5. Textured 16-bit Road Surface Ribbon + Markings/Cobbles/Sterrato + Edge Lines
  // Wiped smoothly right-to-left at exact road scroll speed with a soft feathered seam
  drawFeatheredHorizontalSpans(
    ctx,
    width,
    height,
    roadSpans,
    roadFeatherHalf,
    (targetCtx, span) => {
      const tiles = getCachedTerrainTiles(span.roadsideTheme, span.roadType);
      const roadColor = getRoadRibbonColor(span.roadType);

      // 3. Textured 16-bit Road Surface Ribbon — weathered tarmac / cobbles / sterrato tilted with the grade!
      fillSlopedTerrainRibbon(
        targetCtx,
        topPts,
        bottomPts,
        tiles ? tiles.asphaltTile : null,
        scrollPx,
        roadColor,
        {
          repetition: 'repeat',
          stride: 3,
          baseFillColor: roadColor,
        }
      );

      // 4. Road markings, cobble highlights, or sterrato pebbles
      drawRoadSurfaceTexture(
        targetCtx,
        span.roadType,
        span.theme,
        width,
        centerPts,
        cameraDistance,
        sceneryDistance,
        cameraX,
        minX,
        pixelsPerMeter,
        getRoadCenterY,
        1
      );

      // 5. Crisp weathered road edge lines with subtle dark bevel shadow so they sit IN the tarmac
      const edgeColor =
        span.roadType === 'sterrato'
          ? '#b89d76'
          : span.roadType === 'cobbles'
          ? '#94a3b8'
          : '#cbd5e1';
      const edgeWidth = span.roadType === 'sterrato' ? 1.8 : 2.2;

      targetCtx.strokeStyle = 'rgba(15, 23, 42, 0.36)';
      targetCtx.lineWidth = 1.5;
      targetCtx.beginPath();
      targetCtx.moveTo(topPts[0].x, topPts[0].y + 2);
      traceSmoothCurve(targetCtx, topPts.map((pt) => ({ x: pt.x, y: pt.y + 2 })));
      targetCtx.stroke();

      targetCtx.save();
      targetCtx.globalAlpha = 0.84;
      targetCtx.strokeStyle = edgeColor;
      targetCtx.lineWidth = edgeWidth;

      targetCtx.beginPath();
      targetCtx.moveTo(topPts[0].x, topPts[0].y + 0.5);
      traceSmoothCurve(targetCtx, topPts.map((pt) => ({ x: pt.x, y: pt.y + 0.5 })));
      targetCtx.stroke();

      targetCtx.beginPath();
      targetCtx.moveTo(bottomPts[0].x, bottomPts[0].y - 0.5);
      traceSmoothCurve(targetCtx, bottomPts.map((pt) => ({ x: pt.x, y: pt.y - 0.5 })));
      targetCtx.stroke();
      targetCtx.restore();
    },
    {
      top: Math.max(0, Math.floor(minRoadTopY - 16)),
      bottom: Math.min(height, Math.ceil(maxBottomY + 16)),
    }
  );

  // 5b. Subtle physical road surface transition seam (tarmac <-> cobbles / sterrato) right at boundaryX
  const surfaceBoundaries = resolveRoadSurfaceBoundaries(visibleSpans, width, 44);
  for (const boundary of surfaceBoundaries) {
    drawRoadSurfaceTransitionSeam(
      ctx,
      boundary.screenX,
      boundary.boundaryMeters,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      roadThickness,
      getRoadCenterY,
      boundary.fromRoadType,
      boundary.toRoadType
    );
  }

  // 6. Roadside 16-bit shaded props — assigned whole-sprite by world boundary (spectators rendered via crowdRenderer)
  if (roadsideSpans.length === 1) {
    const roadsideKey = resolveRoadsidePaletteKey(roadsideSpans[0].roadsideTheme);
    drawRoadsidePropsForThemeKey(
      ctx,
      width,
      cameraDistance,
      sceneryDistance,
      cameraX,
      pixelsPerMeter,
      getRoadCenterY,
      roadThickness,
      upperVergeHeight,
      roadsideKey,
      undefined,
      getDropOffSuppression
    );
  } else {
    for (let i = 0; i < roadsideSpans.length; i++) {
      const span = roadsideSpans[i];
      const roadsideKey = resolveRoadsidePaletteKey(span.roadsideTheme);
      const xRange: HorizontalRange = { minX: span.startScreenX, maxX: span.endScreenX };
      drawRoadsidePropsForThemeKey(
        ctx,
        width,
        cameraDistance,
        sceneryDistance,
        cameraX,
        pixelsPerMeter,
        getRoadCenterY,
        roadThickness,
        upperVergeHeight,
        roadsideKey,
        xRange,
        getDropOffSuppression
      );
    }
  }

  // 7. Road chalk graffiti writing — anchored cleanly per sector span (no ghosting across boundaries)
  const themeSpans = collapseSceneSpans(visibleSpans, (s) => s.theme);
  if (themeSpans.length === 1) {
    drawRoadChalkOnSurface(
      ctx,
      cameraDistance,
      sceneryDistance,
      cameraX,
      pixelsPerMeter,
      getRoadCenterY,
      themeSpans[0].theme,
      1
    );
  } else {
    for (const span of themeSpans) {
      drawRoadChalkOnSurface(
        ctx,
        cameraDistance,
        sceneryDistance,
        cameraX,
        pixelsPerMeter,
        getRoadCenterY,
        span.theme,
        1,
        { minX: span.startScreenX, maxX: span.endScreenX }
      );
    }
  }
}

function drawRoadsideKmPost(
  ctx: CanvasRenderingContext2D,
  x: number,
  roadTopY: number,
  bandColor: string,
  topCap: boolean = false
) {
  drawCachedRoadsideProp(
    ctx,
    `kmPost:${bandColor}:${topCap ? 1 : 0}`,
    x,
    roadTopY - 4,
    -6,
    -14,
    18,
    20,
    (tCtx) => {
      drawGroundContactShadow(tCtx, 2, 0, 8, 3);
      // Dark outline + shaded side bevel + crisp white stone body
      tCtx.fillStyle = '#1e293b';
      tCtx.fillRect(-1, -11, 6, 11);
      tCtx.fillStyle = '#f8fafc';
      tCtx.fillRect(0, -10, 3, 9);
      tCtx.fillStyle = '#cbd5e1';
      tCtx.fillRect(3, -10, 1, 9);
      tCtx.fillStyle = bandColor;
      if (topCap) {
        tCtx.fillRect(0, -10, 4, 3);
      } else {
        tCtx.fillRect(0, -7, 4, 3);
      }
    }
  );
}

function drawThematicVergeProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  theme: RouteTheme,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.72;
    const seed = Math.abs(Math.round(d / spacingMeters));

    const bandCol = theme === 'coastal' ? '#0284c7' : theme === 'roubaix' ? '#facc15' : '#ef4444';
    drawRoadsideKmPost(ctx, screenX, roadTopY, bandCol, false);

    if (seed % 2 === 0) {
      if (theme === 'strade') {
        drawGroundContactShadow(ctx, screenX + 14, vergeAnchorY + 2, 12, 4);
        drawTuscanCypress(ctx, screenX + 10, vergeAnchorY - 28);
      } else if (theme === 'coastal') {
        drawGroundContactShadow(ctx, screenX + 14, vergeAnchorY + 2, 14, 4);
        drawSeasidePalm(ctx, screenX + 10, vergeAnchorY - 30);
      } else if (theme === 'roubaix') {
        drawGroundContactShadow(ctx, screenX + 13, roadTopY - 12, 14, 4);
        drawHayBale(ctx, screenX + 8, roadTopY - 20);
      } else {
        drawCarpathianSpruce(ctx, screenX + 10, vergeAnchorY - 58);
      }
    }
  }
}

function drawKyushuRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.72;
    const seed = Math.abs(Math.round(d / spacingMeters));

    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, '#f59e0b', false);
    }

    if (seed % 5 === 0) {
      drawGroundContactShadow(ctx, screenX + 15, vergeAnchorY + 2, 16, 4);
      drawJapaneseMaple(ctx, screenX + 7, vergeAnchorY - 26);
    } else if (seed % 5 === 1) {
      drawGroundContactShadow(ctx, screenX + 14, vergeAnchorY + 2, 14, 4);
      drawGoldenGinkgo(ctx, screenX + 7, vergeAnchorY - 26);
    } else if (seed % 5 === 3) {
      const lanternY = roadTopY - 24;
      drawGroundContactShadow(ctx, screenX + 14, roadTopY - 8, 12, 4);
      ctx.fillStyle = '#334155';
      ctx.fillRect(screenX + 10, lanternY + 10, 8, 6);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(screenX + 11, lanternY + 10, 6, 5);
      ctx.fillRect(screenX + 12, lanternY + 4, 4, 6);
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(screenX + 12, lanternY + 1, 4, 3);
      ctx.fillStyle = '#475569';
      ctx.fillRect(screenX + 9, lanternY - 1, 10, 2);
      ctx.fillRect(screenX + 12, lanternY - 3, 4, 2);
    } else if (seed % 10 === 4) {
      drawGroundContactShadow(ctx, screenX + 16, vergeAnchorY + 2, 22, 4);
      drawJapaneseTorii(ctx, screenX + 5, vergeAnchorY - 22);
    }
  }
}

function drawGyeongnamRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 12;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.72;
    const seed = Math.abs(Math.round(d / spacingMeters));

    drawRoadsideKmPost(ctx, screenX, roadTopY, '#0284c7', false);

    if (seed % 4 === 0) {
      drawGroundContactShadow(ctx, screenX + 16, vergeAnchorY + 2, 16, 4);
      drawKoreanRedPine(ctx, screenX + 6, vergeAnchorY - 34);
    } else if (seed % 4 === 1) {
      drawGroundContactShadow(ctx, screenX + 16, roadTopY - 11, 20, 4);
      drawCamelliaBush(ctx, screenX + 6, roadTopY - 24);
    } else if (seed % 4 === 2) {
      drawGroundContactShadow(ctx, screenX + 20, roadTopY - 10, 32, 4);
      drawStoneFortressWall(ctx, screenX + 4, roadTopY - 28);
    } else {
      drawGroundContactShadow(ctx, screenX + 15, vergeAnchorY + 2, 16, 4);
      drawKoreanRedPine(ctx, screenX + 5, vergeAnchorY - 32);
      drawGroundContactShadow(ctx, screenX + 28, roadTopY - 10, 18, 4);
      drawCamelliaBush(ctx, screenX + 18, roadTopY - 23);
    }
  }
}

function drawCroatiaDryStoneWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'croatiaDryStoneWall', x, y, -6, -4, 46, 22, (tCtx) => {
    drawGroundContactShadow(tCtx, 16, 11, 34, 4);
    tCtx.fillStyle = '#44403c';
    tCtx.fillRect(-1, 0, 34, 11);
    tCtx.fillStyle = '#78716c';
    tCtx.fillRect(0, 1, 32, 9);
    tCtx.fillStyle = '#a8a29e';
    tCtx.fillRect(1, 1, 8, 3);
    tCtx.fillRect(11, 1, 9, 3);
    tCtx.fillRect(22, 1, 9, 3);
    tCtx.fillStyle = '#e7e5e4';
    tCtx.fillRect(2, 1, 6, 1);
    tCtx.fillRect(12, 1, 7, 1);
    tCtx.fillStyle = '#d6d3d1';
    tCtx.fillRect(4, 5, 9, 3);
    tCtx.fillRect(15, 5, 10, 3);
  });
}

function drawMediterraneanOliveTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'mediterraneanOliveTree', x, y, -8, -6, 38, 40, (tCtx) => {
    drawGroundContactShadow(tCtx, 12, 26, 20, 5);
    // Gnarled sunlit-left / shaded-right olive trunk with forked branches
    tCtx.fillStyle = '#292524';
    tCtx.fillRect(8, 14, 6, 12);
    tCtx.fillStyle = '#57534e';
    tCtx.fillRect(8, 14, 4, 12);
    tCtx.fillStyle = '#877f76';
    tCtx.fillRect(8, 14, 2, 10);
    tCtx.fillStyle = '#44403c';
    tCtx.fillRect(6, 12, 4, 2);
    tCtx.fillRect(12, 12, 4, 2);
    // Sculpted silvery-olive multi-lobe Mediterranean crown
    const pal = { deep: '#2b4214', mid: '#48681f', sun: '#6b8f30', hi: '#a3b86c' };
    drawPixelFoliageCluster(tCtx, 6, 9, 6, 5, pal, 2);
    drawPixelFoliageCluster(tCtx, 16, 10, 6, 5, pal, 5);
    drawPixelFoliageCluster(tCtx, 11, 5, 7, 5, pal, 9);
  });
}

function drawCroatiaRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.72;
    const slope = (getRoadCenterY(realD + 30 / pixelsPerMeter) - yCenter) / 30;
    const seed = Math.abs(Math.round(d / spacingMeters));

    drawRoadsideKmPost(ctx, screenX, roadTopY, seed % 2 === 0 ? '#dc2626' : '#1d4ed8', false);

    if (seed % 4 === 0) {
      drawGroundContactShadow(ctx, screenX + 14, vergeAnchorY + 2, 12, 4);
      drawTuscanCypress(ctx, screenX + 10, vergeAnchorY - 28);
    } else if (seed % 4 === 1) {
      drawShearedAtSlope(ctx, screenX + 7, roadTopY - 22, slope, () => {
        drawCroatiaDryStoneWall(ctx, 0, 0);
      });
    } else if (seed % 4 === 2) {
      drawMediterraneanOliveTree(ctx, screenX + 8, vergeAnchorY - 24);
    } else {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 20, slope, () => {
        drawCroatiaDryStoneWall(ctx, 0, 0);
      });
      drawGroundContactShadow(ctx, screenX + 28, vergeAnchorY + 2, 12, 4);
      drawTuscanCypress(ctx, screenX + 24, vergeAnchorY - 28);
    }
  }
}

function drawBambooCluster(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'bambooCluster', x, y, -8, -4, 32, 44, (tCtx) => {
    drawGroundContactShadow(tCtx, 8, 34, 18, 4);
    const stalks = [
      { dx: 0, h: 30, col: '#15803d', hi: '#4ade80', sh: '#064e3b' },
      { dx: 6, h: 34, col: '#166534', hi: '#22c55e', sh: '#052e16' },
      { dx: 12, h: 27, col: '#15803d', hi: '#4ade80', sh: '#064e3b' },
    ];
    for (const st of stalks) {
      tCtx.fillStyle = st.sh;
      tCtx.fillRect(st.dx - 1, 34 - st.h, 5, st.h);
      tCtx.fillStyle = st.col;
      tCtx.fillRect(st.dx, 34 - st.h, 3, st.h);
      tCtx.fillStyle = st.hi;
      tCtx.fillRect(st.dx, 34 - st.h, 1, st.h);
      tCtx.fillStyle = '#052e16';
      for (let ny = 34 - st.h + 6; ny < 32; ny += 7) {
        tCtx.fillRect(st.dx, ny, 3, 1);
      }
    }
    tCtx.fillStyle = '#14532d';
    tCtx.fillRect(-4, 4, 10, 5);
    tCtx.fillRect(4, 1, 11, 5);
    tCtx.fillRect(10, 8, 9, 5);
    tCtx.fillStyle = '#22c55e';
    tCtx.fillRect(-3, 3, 8, 4);
    tCtx.fillRect(5, 0, 9, 4);
    tCtx.fillRect(11, 7, 7, 4);
    tCtx.fillStyle = '#86efac';
    tCtx.fillRect(-1, 3, 4, 2);
    tCtx.fillRect(6, 0, 5, 2);
  });
}

function drawHuiGardenWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'huiGardenWall', x, y, -6, -4, 42, 24, (tCtx) => {
    drawGroundContactShadow(tCtx, 14, 14, 32, 4);
    tCtx.fillStyle = '#334155';
    tCtx.fillRect(-1, 2, 30, 12);
    tCtx.fillStyle = '#f8fafc';
    tCtx.fillRect(0, 3, 28, 10);
    tCtx.fillStyle = '#cbd5e1';
    tCtx.fillRect(0, 10, 28, 3);
    // Stepped horse-head tile coping (matouqiang)
    tCtx.fillStyle = '#1e293b';
    tCtx.fillRect(-2, 2, 11, 2);
    tCtx.fillRect(8, 0, 12, 3);
    tCtx.fillRect(19, 2, 11, 2);
    tCtx.fillStyle = '#475569';
    tCtx.fillRect(9, 0, 10, 1);
    // Decorative circular moon-window lattice
    tCtx.fillStyle = '#334155';
    tCtx.fillRect(12, 5, 4, 4);
    tCtx.fillStyle = '#15803d';
    tCtx.fillRect(13, 6, 2, 2);
  });
}

function drawChineseLanternPost(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'chineseLanternPost', x, y, -4, -4, 26, 36, (tCtx) => {
    drawGroundContactShadow(tCtx, 6, 25, 12, 4);
    tCtx.fillStyle = '#290f02';
    tCtx.fillRect(3, 1, 5, 24);
    tCtx.fillStyle = '#5c2408';
    tCtx.fillRect(4, 2, 3, 22);
    tCtx.fillRect(4, 2, 11, 2);
    // Lantern glow body
    tCtx.fillStyle = '#991b1b';
    tCtx.fillRect(9, 5, 9, 8);
    tCtx.fillStyle = '#dc2626';
    tCtx.fillRect(10, 5, 7, 8);
    tCtx.fillStyle = '#f87171';
    tCtx.fillRect(11, 6, 3, 5);
    tCtx.fillStyle = '#facc15';
    tCtx.fillRect(11, 4, 5, 1);
    tCtx.fillRect(11, 13, 5, 1);
    tCtx.fillRect(13, 14, 1, 3);
  });
}

function drawPoyangRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.72;
    const seed = Math.abs(Math.round(d / spacingMeters));

    drawRoadsideKmPost(ctx, screenX, roadTopY, seed % 2 === 0 ? '#dc2626' : '#f59e0b', false);

    if (seed % 4 === 0) {
      drawBambooCluster(ctx, screenX + 8, vergeAnchorY - 32);
    } else if (seed % 4 === 1) {
      drawHuiGardenWall(ctx, screenX + 7, roadTopY - 25);
    } else if (seed % 4 === 2) {
      drawChineseLanternPost(ctx, screenX + 9, roadTopY - 32);
    } else {
      drawBambooCluster(ctx, screenX + 7, vergeAnchorY - 31);
      drawGroundContactShadow(ctx, screenX + 26, roadTopY - 12, 10, 3);
      ctx.fillStyle = '#14532d';
      ctx.fillRect(screenX + 21, roadTopY - 16, 10, 4);
      ctx.fillStyle = '#ec4899';
      ctx.fillRect(screenX + 23, roadTopY - 19, 6, 3);
      ctx.fillStyle = '#fbcfe8';
      ctx.fillRect(screenX + 24, roadTopY - 20, 4, 2);
    }
  }
}

function drawPolishBirchTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'polishBirchTree', x, y, -6, -4, 54, 74, (tCtx) => {
    // Painterly multi-lobe 16-bit Polish silver birch (~42x62px)
    drawGroundContactShadow(tCtx, 21, 62, 30, 6);
    // Tapered white-barked trunk with subtle shaded right side & birch lenticels
    tCtx.fillStyle = '#475569';
    tCtx.fillRect(18, 26, 6, 36);
    tCtx.fillStyle = '#f1f5f9';
    tCtx.fillRect(18, 26, 4, 36);
    tCtx.fillStyle = '#cbd5e1';
    tCtx.fillRect(22, 28, 2, 34);
    tCtx.fillStyle = '#334155';
    tCtx.fillRect(18, 32, 4, 2);
    tCtx.fillRect(20, 40, 4, 2);
    tCtx.fillRect(18, 48, 4, 2);
    tCtx.fillRect(19, 56, 3, 2);
    // Subtle branching forks into the airy crown
    tCtx.fillStyle = '#cbd5e1';
    tCtx.fillRect(14, 24, 4, 2);
    tCtx.fillRect(24, 22, 4, 2);

    const pal = { deep: '#164720', mid: '#267330', sun: '#47a343', hi: '#82cc5e' };
    drawPixelFoliageCluster(tCtx, 11, 20, 9, 8, pal, 1);
    drawPixelFoliageCluster(tCtx, 30, 21, 9, 8, pal, 4);
    drawPixelFoliageCluster(tCtx, 21, 18, 11, 9, pal, 7);
    drawPixelFoliageCluster(tCtx, 16, 9, 9, 7, pal, 11);
    drawPixelFoliageCluster(tCtx, 26, 11, 8, 6, pal, 13);
  });
}

function drawWoodenPastureFence(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'woodenPastureFence', x, y, -6, -4, 56, 28, (tCtx) => {
    drawGroundContactShadow(tCtx, 22, 17, 46, 5);
    // Weathered 16-bit split-rail timber fence with sunlit top edges
    const posts = [3, 20, 37];
    for (const px of posts) {
      tCtx.fillStyle = '#2e1a0c';
      tCtx.fillRect(px, 0, 6, 17);
      tCtx.fillStyle = '#6b4223';
      tCtx.fillRect(px, 1, 4, 15);
      tCtx.fillStyle = '#9e6b3f';
      tCtx.fillRect(px, 1, 2, 14);
    }
    tCtx.fillStyle = '#2e1a0c';
    tCtx.fillRect(0, 4, 44, 4);
    tCtx.fillRect(0, 11, 44, 4);
    tCtx.fillStyle = '#7c4d29';
    tCtx.fillRect(0, 4, 44, 2);
    tCtx.fillRect(0, 11, 44, 2);
    tCtx.fillStyle = '#b07b4c';
    tCtx.fillRect(0, 3, 44, 2);
    tCtx.fillRect(0, 10, 44, 2);
  });
}

function drawCarpathianSpruce(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'carpathianSpruce', x, y, -6, -4, 48, 72, (tCtx) => {
    // Sculpted painterly 16-bit conifer with feathered drooping boughs (no flat rectangular slabs!)
    drawGroundContactShadow(tCtx, 18, 60, 28, 6);
    tCtx.fillStyle = '#2e1a0c';
    tCtx.fillRect(15, 44, 6, 16);
    tCtx.fillStyle = '#5c3419';
    tCtx.fillRect(15, 44, 4, 16);
    tCtx.fillStyle = '#85512c';
    tCtx.fillRect(15, 44, 2, 14);

    const pal = { deep: '#0b2d1b', mid: '#174f2f', sun: '#287542', hi: '#469958' };
    drawPixelFoliageCluster(tCtx, 11, 41, 8, 5, pal, 2);
    drawPixelFoliageCluster(tCtx, 25, 41, 8, 5, pal, 5);
    drawPixelFoliageCluster(tCtx, 18, 38, 10, 6, pal, 7);
    drawPixelFoliageCluster(tCtx, 13, 29, 7, 5, pal, 9);
    drawPixelFoliageCluster(tCtx, 23, 29, 7, 5, pal, 11);
    drawPixelFoliageCluster(tCtx, 18, 25, 8, 5, pal, 13);
    drawPixelFoliageCluster(tCtx, 18, 15, 7, 5, pal, 15);
    drawPixelFoliageCluster(tCtx, 18, 7, 4, 4, pal, 17);
    tCtx.fillStyle = pal.sun;
    tCtx.fillRect(17, 0, 2, 6);
  });
}

function drawNordicMossyGraniteBoulder(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'nordicMossyGraniteBoulder', x, y, -6, -4, 38, 24, (tCtx) => {
    // Mossy grey Nordic granite boulder & olive moss cushion matching bottom of mid-nordic.png
    drawGroundContactShadow(tCtx, 13, 13, 28, 4);
    // Olive moss cushion around stone base
    tCtx.fillStyle = '#3d350f';
    tCtx.fillRect(-1, 10, 26, 4);
    tCtx.fillStyle = '#666e22';
    tCtx.fillRect(0, 8, 24, 4);
    tCtx.fillStyle = '#788128';
    tCtx.fillRect(1, 7, 8, 2);
    tCtx.fillRect(17, 8, 6, 2);

    // Sculpted grey granite boulder
    tCtx.fillStyle = '#2d302e';
    tCtx.fillRect(3, 5, 18, 7);
    tCtx.fillRect(6, 2, 11, 5);
    tCtx.fillStyle = '#5a5e5c';
    tCtx.fillRect(4, 5, 16, 6);
    tCtx.fillRect(7, 3, 9, 4);
    tCtx.fillStyle = '#7a7e7b';
    tCtx.fillRect(5, 4, 10, 4);
    tCtx.fillRect(7, 3, 6, 2);
    tCtx.fillStyle = '#9a9e9a';
    tCtx.fillRect(7, 3, 4, 2);
  });
}

function drawPolandRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 10;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.68;
    const slope = (getRoadCenterY(realD + 36 / pixelsPerMeter) - yCenter) / 36;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Nordic/boreal roadside km marker post with bevel & shadow
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, '#dc143c', false);
    }

    if (seed % 4 === 0) {
      // Tall 16-bit silver birch rising across the horizon line into mid-nordic.png!
      drawPolishBirchTree(ctx, screenX + 10, vergeAnchorY - 60);
      drawShearedAtSlope(ctx, screenX + 26, roadTopY - 22, slope, () => {
        drawNordicMossyGraniteBoulder(ctx, 0, 0);
      });
    } else if (seed % 4 === 1) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 26, slope, () => {
        drawWoodenPastureFence(ctx, 0, 0);
      });
    } else if (seed % 4 === 2) {
      drawCarpathianSpruce(ctx, screenX + 10, vergeAnchorY - 58);
    } else {
      drawShearedAtSlope(ctx, screenX + 4, roadTopY - 23, slope, () => {
        drawNordicMossyGraniteBoulder(ctx, 0, 0);
        drawNordicMossyGraniteBoulder(ctx, 26, 2);
      });
    }
  }
}

function drawSunflowerCluster(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'sunflowerCluster', x, y, -4, -4, 40, 36, (tCtx) => {
    drawGroundContactShadow(tCtx, 16, 26, 30, 5);
    // Subtle grassy foliage cushion at stem base
    tCtx.fillStyle = '#204a10';
    tCtx.fillRect(2, 20, 28, 6);
    tCtx.fillStyle = '#387518';
    tCtx.fillRect(4, 18, 24, 4);

    const blooms = [
      { dx: 4, dy: 7, h: 19 },
      { dx: 14, dy: 2, h: 24 },
      { dx: 24, dy: 9, h: 17 },
    ];
    for (const b of blooms) {
      tCtx.fillStyle = '#1f5212';
      tCtx.fillRect(b.dx + 2, b.dy + 8, 2, b.h - 8);
      tCtx.fillStyle = '#489122';
      tCtx.fillRect(b.dx, b.dy + 13, 2, 2);
      tCtx.fillRect(b.dx + 4, b.dy + 15, 2, 2);
      // Rounded 16-bit golden sunflower bloom (no boxy square!)
      tCtx.fillStyle = '#b45309';
      tCtx.fillRect(b.dx, b.dy + 2, 8, 6);
      tCtx.fillRect(b.dx + 2, b.dy, 4, 10);
      tCtx.fillStyle = '#eab308';
      tCtx.fillRect(b.dx, b.dy + 2, 8, 4);
      tCtx.fillRect(b.dx + 2, b.dy, 4, 8);
      tCtx.fillStyle = '#fef08a';
      tCtx.fillRect(b.dx + 2, b.dy, 4, 2);
      tCtx.fillStyle = '#451a03';
      tCtx.fillRect(b.dx + 2, b.dy + 2, 4, 4);
    }
  });
}

function drawLavenderRow(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'lavenderRow', x, y, -4, -4, 44, 28, (tCtx) => {
    // Organic muted wild-herb / Provençal lavender verge clump (NOT a neon purple rectangle!)
    drawGroundContactShadow(tCtx, 18, 17, 36, 5);
    const basePal = { deep: '#1e4218', mid: '#326324', sun: '#4d8234' };
    drawPixelFoliageCluster(tCtx, 10, 12, 9, 4, basePal, 2);
    drawPixelFoliageCluster(tCtx, 24, 12, 9, 4, basePal, 5);
    // Delicate feathery muted-lavender flower spikes rising gently out of sage foliage
    const spikes = [6, 10, 14, 20, 24, 28];
    for (let i = 0; i < spikes.length; i++) {
      const sx = spikes[i];
      const sh = i % 2 === 0 ? 6 : 4;
      tCtx.fillStyle = '#634f78';
      tCtx.fillRect(sx, 10 - sh, 2, sh);
      tCtx.fillStyle = '#927ba8';
      tCtx.fillRect(sx, 8 - sh, 2, 4);
      if (i % 2 === 0) {
        tCtx.fillStyle = '#c5b4d6';
        tCtx.fillRect(sx, 8 - sh, 2, 2);
      }
    }
  });
}

function drawFrenchStoneWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'frenchStoneWall', x, y, -6, -4, 56, 28, (tCtx) => {
    drawGroundContactShadow(tCtx, 22, 16, 46, 5);
    // Weathered cream-limestone French dry-stone farm wall with beveled stone courses & moss
    tCtx.fillStyle = '#4a4332';
    tCtx.fillRect(0, 2, 44, 14);
    const courses = [
      { y: 3, stones: [[1, 10], [12, 12], [25, 9], [35, 8]] },
      { y: 8, stones: [[1, 8], [10, 11], [22, 12], [35, 8]] },
      { y: 12, stones: [[1, 12], [14, 9], [24, 10], [35, 8]] },
    ];
    for (const c of courses) {
      for (let i = 0; i < c.stones.length; i++) {
        const [sx, sw] = c.stones[i];
        tCtx.fillStyle = i % 2 === 0 ? '#bdb092' : '#aba082';
        tCtx.fillRect(sx, c.y, sw, 4);
        tCtx.fillStyle = '#dfd5bc';
        tCtx.fillRect(sx, c.y, Math.max(2, sw - 2), 2);
        tCtx.fillStyle = '#756b54';
        tCtx.fillRect(sx + 1, c.y + 3, sw - 1, 1);
      }
    }
    // Subtle mossy grass tufts growing along the weathered capstone
    tCtx.fillStyle = '#3b6b18';
    tCtx.fillRect(6, 1, 6, 2);
    tCtx.fillRect(28, 1, 8, 2);
    tCtx.fillStyle = '#5c9424';
    tCtx.fillRect(8, 1, 2, 2);
  });
}

function drawFrenchPlaneTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'frenchPlaneTree', x, y, -6, -4, 58, 74, (tCtx) => {
    // Sculpted painterly Tour de France roadside plane tree (~46x64px) with organic rounded boughs!
    drawGroundContactShadow(tCtx, 23, 62, 34, 6);

    // Tapered mottled plane-tree trunk (flaking grey-olive & warm cream bark, flared root base)
    tCtx.fillStyle = '#3a342c';
    tCtx.fillRect(18, 56, 10, 6);
    tCtx.fillRect(19, 28, 8, 30);
    tCtx.fillStyle = '#787166';
    tCtx.fillRect(19, 28, 5, 32);
    tCtx.fillStyle = '#a8a293';
    tCtx.fillRect(19, 32, 3, 8);
    tCtx.fillRect(21, 44, 3, 10);
    tCtx.fillStyle = '#5c554b';
    tCtx.fillRect(24, 30, 2, 28);
    // Visible upper branches reaching into the canopy
    tCtx.fillStyle = '#474036';
    tCtx.fillRect(14, 26, 6, 2);
    tCtx.fillRect(26, 25, 6, 2);

    // Multi-lobe organic sunlit/shaded plane-tree canopy (upper-left sun, zero boxy rectangles!)
    const pal = { deep: '#174214', mid: '#2a691e', sun: '#4b942b', hi: '#7ec43f' };
    drawPixelFoliageCluster(tCtx, 12, 22, 10, 8, pal, 2);
    drawPixelFoliageCluster(tCtx, 34, 22, 10, 8, pal, 5);
    drawPixelFoliageCluster(tCtx, 23, 18, 12, 10, pal, 8);
    drawPixelFoliageCluster(tCtx, 17, 10, 10, 8, pal, 11);
    drawPixelFoliageCluster(tCtx, 29, 11, 9, 7, pal, 14);
  });
}

function drawFranceRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - upperVergeHeight * 0.68;
    const slope = (getRoadCenterY(realD + 40 / pixelsPerMeter) - yCenter) / 40;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Iconic French yellow-topped departmental kilometer stone with shadow
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, '#facc15', true);
    }

    if (seed % 5 === 0) {
      drawFrenchPlaneTree(ctx, screenX + 8, vergeAnchorY - 60);
    } else if (seed % 5 === 1) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 24, slope, () => {
        drawFrenchStoneWall(ctx, 0, 0);
      });
    } else if (seed % 5 === 2) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 32, slope, () => {
        drawSunflowerCluster(ctx, 0, 0);
      });
    } else if (seed % 5 === 3) {
      drawFrenchPlaneTree(ctx, screenX + 4, vergeAnchorY - 58);
      drawShearedAtSlope(ctx, screenX + 42, roadTopY - 23, slope, () => {
        drawLavenderRow(ctx, 0, 0);
      });
    } else {
      drawShearedAtSlope(ctx, screenX + 8, roadTopY - 22, slope, () => {
        drawGroundContactShadow(ctx, 10, 12, 16, 4);
        drawHayBale(ctx, 4, 2);
      });
    }
  }
}

function drawAridOutcropBoulder(ctx: CanvasRenderingContext2D, x: number, y: number, variant: number) {
  const v = Math.abs(variant) % 2;
  drawCachedRoadsideProp(ctx, `aridOutcropBoulder:${v}`, x, y, -4, -4, 36, 22, (tCtx) => {
    // Ground shadow on dry sandy ranch earth
    tCtx.fillStyle = 'rgba(56, 42, 22, 0.28)';
    tCtx.fillRect(-2, 11, v === 0 ? 30 : 24, 3);

    if (v === 0) {
      // Weathered buff/tan outcrop boulder + golden bunchgrass tuft (matches mid-arid.png rocks!)
      tCtx.fillStyle = '#382c1e';
      tCtx.fillRect(0, 10, 26, 3);
      tCtx.fillRect(2, 3, 22, 9);
      tCtx.fillRect(6, 0, 12, 5);
      // Shaded lower-right rock facet
      tCtx.fillStyle = '#705a42';
      tCtx.fillRect(2, 5, 22, 7);
      tCtx.fillRect(7, 1, 10, 6);
      // Warm tan mid facet
      tCtx.fillStyle = '#967c5c';
      tCtx.fillRect(2, 5, 16, 6);
      tCtx.fillRect(7, 1, 8, 5);
      // Sunlit buff left shoulder
      tCtx.fillStyle = '#b89a74';
      tCtx.fillRect(2, 5, 10, 4);
      tCtx.fillRect(7, 1, 6, 3);
      // Crisp sunlit top highlight
      tCtx.fillStyle = '#d4b892';
      tCtx.fillRect(7, 1, 5, 2);
      tCtx.fillRect(3, 5, 4, 2);
    } else {
      // Twin weathered buff rocks with golden dry grass blades (~22x14px)
      tCtx.fillStyle = '#382c1e';
      tCtx.fillRect(0, 10, 20, 3);
      tCtx.fillStyle = '#705a42';
      tCtx.fillRect(1, 5, 12, 6);
      tCtx.fillRect(11, 7, 8, 4);
      tCtx.fillStyle = '#967c5c';
      tCtx.fillRect(1, 5, 8, 5);
      tCtx.fillRect(12, 7, 5, 3);
      tCtx.fillStyle = '#c4a67e';
      tCtx.fillRect(2, 4, 6, 2);
      tCtx.fillRect(12, 6, 4, 2);
    }
  });
}

function drawAridSagebrushAndGrass(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'aridSagebrushAndGrass', x, y, -4, -4, 34, 20, (tCtx) => {
    // Blue-grey sagebrush shrub + fanning golden dry bunchgrass clump matching mid-arid.png bottom edge
    tCtx.fillStyle = 'rgba(56, 42, 22, 0.25)';
    tCtx.fillRect(-1, 9, 26, 3);

    // Left: rounded silvery blue-grey sagebrush bush
    tCtx.fillStyle = '#342e1c';
    tCtx.fillRect(0, 6, 14, 4);
    tCtx.fillStyle = '#58523c';
    tCtx.fillRect(1, 3, 12, 5);
    tCtx.fillRect(-1, 4, 3, 4);
    tCtx.fillStyle = '#746c52';
    tCtx.fillRect(1, 1, 9, 4);
    tCtx.fillStyle = '#928a6e';
    tCtx.fillRect(2, 1, 4, 2);
    tCtx.fillRect(7, 0, 3, 2);

    // Right: fanning golden dry bunchgrass tuft
    tCtx.fillStyle = '#48361c';
    tCtx.fillRect(13, 7, 11, 3);
    tCtx.fillStyle = '#986c34';
    tCtx.fillRect(13, 4, 11, 4);
    tCtx.fillStyle = '#c89048';
    tCtx.fillRect(12, 1, 2, 5);
    tCtx.fillRect(15, -1, 3, 6);
    tCtx.fillRect(19, 0, 2, 5);
    tCtx.fillRect(22, 2, 2, 4);
    tCtx.fillStyle = '#e6b664';
    tCtx.fillRect(15, -1, 2, 3);
    tCtx.fillRect(19, 0, 2, 2);
  });
}

function drawAridSplitRailFence(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'aridSplitRailFence', x, y, -4, -4, 52, 22, (tCtx) => {
    // Weathered wooden split-rail ranch fence with golden bunchgrass tufts at the posts (~44x15px, matches mid-arid.png fences!)
    tCtx.fillStyle = 'rgba(56, 42, 22, 0.25)';
    tCtx.fillRect(-1, 12, 46, 2);

    // Horizontal split rails (upper and lower weathered timber rails)
    tCtx.fillStyle = '#2e2014';
    tCtx.fillRect(2, 3, 40, 3);
    tCtx.fillRect(2, 8, 40, 3);
    tCtx.fillStyle = '#684e34';
    tCtx.fillRect(2, 4, 40, 2);
    tCtx.fillRect(2, 9, 40, 2);
    tCtx.fillStyle = '#8c6c4a';
    tCtx.fillRect(3, 3, 38, 1);
    tCtx.fillRect(3, 8, 38, 1);

    // Vertical wooden fence posts
    const posts = [1, 20, 39];
    for (const px of posts) {
      tCtx.fillStyle = '#2e2014';
      tCtx.fillRect(px, 0, 4, 13);
      tCtx.fillStyle = '#5c422c';
      tCtx.fillRect(px + 1, 1, 2, 11);
      tCtx.fillStyle = '#967450';
      tCtx.fillRect(px + 1, 1, 1, 10);
    }

    // Dry golden bunchgrass tufts growing around fence post bases
    tCtx.fillStyle = '#c89048';
    tCtx.fillRect(0, 9, 3, 4);
    tCtx.fillRect(19, 10, 4, 3);
    tCtx.fillRect(38, 9, 4, 4);
    tCtx.fillStyle = '#e4b260';
    tCtx.fillRect(0, 8, 2, 2);
    tCtx.fillRect(20, 9, 2, 2);
  });
}

function drawAridRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  _upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  // Natural Western / Outback spacing (14m) with sagebrush, golden bunchgrass, split-rail fences & buff rocks
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const slope = (getRoadCenterY(realD + 40 / pixelsPerMeter) - yCenter) / 40;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Sun-bleached highway km post with warm gold/amber stripe
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, seed % 4 === 0 ? '#d97706' : '#65a30d', true);
    }

    const slot = seed % 5;
    if (slot === 0) {
      drawShearedAtSlope(ctx, screenX + 8, roadTopY - 19, slope, () => {
        drawAridSagebrushAndGrass(ctx, 0, 0);
        drawAridSagebrushAndGrass(ctx, 26, -2);
      });
    } else if (slot === 1) {
      drawShearedAtSlope(ctx, screenX + 10, roadTopY - 21, slope, () => {
        drawAridOutcropBoulder(ctx, 0, 0, seed);
        drawAridSagebrushAndGrass(ctx, 24, 1);
      });
    } else if (slot === 2) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 21, slope, () => {
        drawAridSplitRailFence(ctx, 0, 0);
      });
    } else if (slot === 3) {
      drawShearedAtSlope(ctx, screenX + 12, roadTopY - 18, slope, () => {
        drawAridSagebrushAndGrass(ctx, 0, 0);
        drawAridOutcropBoulder(ctx, 24, -2, seed + 1);
      });
    } else {
      drawShearedAtSlope(ctx, screenX + 14, roadTopY - 18, slope, () => {
        drawAridSagebrushAndGrass(ctx, 0, 0);
      });
    }
  }
}

function drawDesertRedRockBoulder(ctx: CanvasRenderingContext2D, x: number, y: number, variant: number) {
  const v = Math.abs(variant) % 2;
  drawCachedRoadsideProp(ctx, `desertRedRockBoulder:${v}`, x, y, -4, -4, 36, 22, (tCtx) => {
    // Warm ground shadow on golden desert sand
    tCtx.fillStyle = 'rgba(72, 32, 16, 0.28)';
    tCtx.fillRect(-2, 11, v === 0 ? 30 : 24, 3);

    if (v === 0) {
      // Sculpted terracotta / red-rock sandstone boulder matching mid-desert.png rocks
      tCtx.fillStyle = '#4a1e12';
      tCtx.fillRect(0, 10, 26, 3);
      tCtx.fillRect(2, 3, 22, 9);
      tCtx.fillRect(6, 0, 12, 5);
      // Shaded lower-right terracotta facet
      tCtx.fillStyle = '#8c422a';
      tCtx.fillRect(2, 5, 22, 7);
      tCtx.fillRect(7, 1, 10, 6);
      // Warm sandstone mid facet
      tCtx.fillStyle = '#b55e3c';
      tCtx.fillRect(2, 5, 16, 6);
      tCtx.fillRect(7, 1, 8, 5);
      // Sunlit ochre left shoulder
      tCtx.fillStyle = '#d88452';
      tCtx.fillRect(2, 5, 10, 4);
      tCtx.fillRect(7, 1, 6, 3);
      // Crisp sunlit top highlight
      tCtx.fillStyle = '#f0b074';
      tCtx.fillRect(7, 1, 5, 2);
      tCtx.fillRect(3, 5, 4, 2);
    } else {
      // Twin weathered desert sandstone stones (~22x14px)
      tCtx.fillStyle = '#4a1e12';
      tCtx.fillRect(0, 10, 20, 3);
      tCtx.fillStyle = '#8c422a';
      tCtx.fillRect(1, 5, 12, 6);
      tCtx.fillRect(11, 7, 8, 4);
      tCtx.fillStyle = '#b55e3c';
      tCtx.fillRect(1, 5, 8, 5);
      tCtx.fillRect(12, 7, 5, 3);
      tCtx.fillStyle = '#e0945c';
      tCtx.fillRect(2, 4, 6, 2);
      tCtx.fillRect(12, 6, 4, 2);
    }
  });
}

function drawDesertCactusAndScrub(ctx: CanvasRenderingContext2D, x: number, y: number, withCactus: boolean) {
  drawCachedRoadsideProp(
    ctx,
    `desertCactusAndScrub:${withCactus ? 1 : 0}`,
    x,
    y,
    -4,
    -4,
    34,
    20,
    (tCtx) => {
      tCtx.fillStyle = 'rgba(72, 32, 16, 0.25)';
      tCtx.fillRect(-1, 9, withCactus ? 28 : 20, 3);

      // Compact olive desert scrub bush matching mid-desert.png foreground flora
      tCtx.fillStyle = '#263012';
      tCtx.fillRect(0, 6, 14, 4);
      tCtx.fillStyle = '#3d4c1c';
      tCtx.fillRect(1, 3, 12, 5);
      tCtx.fillRect(-1, 4, 3, 4);
      tCtx.fillStyle = '#586c28';
      tCtx.fillRect(1, 1, 9, 4);
      tCtx.fillStyle = '#788e38';
      tCtx.fillRect(2, 1, 4, 2);
      tCtx.fillRect(7, 0, 3, 2);

      if (withCactus) {
        // Prickly pear cactus pad cluster with tiny magenta fruit buds (matches mid-desert.png!)
        tCtx.fillStyle = '#1f3618';
        tCtx.fillRect(15, 4, 10, 6);
        tCtx.fillRect(16, 0, 6, 6);
        tCtx.fillRect(21, 1, 5, 5);
        tCtx.fillStyle = '#3c6e2c';
        tCtx.fillRect(16, 4, 8, 5);
        tCtx.fillRect(17, 1, 4, 4);
        tCtx.fillRect(22, 2, 3, 4);
        tCtx.fillStyle = '#629c42';
        tCtx.fillRect(17, 1, 2, 3);
        tCtx.fillRect(22, 2, 2, 2);
        // Tiny prickly-pear bloom buds
        tCtx.fillStyle = '#db4d75';
        tCtx.fillRect(17, -1, 2, 2);
        tCtx.fillRect(23, 0, 2, 2);
      }
    }
  );
}

function drawDesertSandstoneLedge(ctx: CanvasRenderingContext2D, x: number, y: number) {
  drawCachedRoadsideProp(ctx, 'desertSandstoneLedge', x, y, -4, -4, 48, 20, (tCtx) => {
    // Low stratified red-rock desert sandstone retaining blocks / marker wall (~40x13px)
    tCtx.fillStyle = 'rgba(72, 32, 16, 0.25)';
    tCtx.fillRect(-1, 10, 42, 3);

    tCtx.fillStyle = '#4a1e12';
    tCtx.fillRect(0, 2, 40, 9);
    tCtx.fillStyle = '#96482c';
    tCtx.fillRect(1, 3, 38, 7);
    tCtx.fillStyle = '#c46c42';
    tCtx.fillRect(1, 3, 18, 4);
    tCtx.fillRect(21, 3, 18, 4);
    tCtx.fillStyle = '#e69d62';
    tCtx.fillRect(1, 2, 18, 2);
    tCtx.fillRect(21, 2, 17, 2);
    // Vertical mortar seam
    tCtx.fillStyle = '#5c2818';
    tCtx.fillRect(19, 2, 2, 8);
  });
}

function drawMiddleEastRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  _upperVergeHeight: number,
  xRange?: HorizontalRange,
  getDropOffSuppression?: (screenX: number) => number
) {
  // Desert verge spacing (14m) with red-rock sandstone outcrops, prickly pear cactus & olive desert scrub
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = computeRoadsidePropScreenX(d, sceneryDistance, cameraX, pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;
    if (xRange && (screenX < xRange.minX || screenX >= xRange.maxX)) continue;
    if (isRoadsidePropSuppressedByDropOff(getDropOffSuppression, screenX)) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const slope = (getRoadCenterY(realD + 40 / pixelsPerMeter) - yCenter) / 40;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Sun-baked highway km post with warm desert orange/terracotta stripe
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, seed % 4 === 0 ? '#ea580c' : '#d97706', true);
    }

    const slot = seed % 5;
    if (slot === 0) {
      drawShearedAtSlope(ctx, screenX + 8, roadTopY - 19, slope, () => {
        drawDesertCactusAndScrub(ctx, 0, 0, true);
        drawDesertRedRockBoulder(ctx, 28, -2, seed);
      });
    } else if (slot === 1) {
      drawShearedAtSlope(ctx, screenX + 10, roadTopY - 21, slope, () => {
        drawDesertRedRockBoulder(ctx, 0, 0, seed);
        drawDesertCactusAndScrub(ctx, 26, 1, false);
      });
    } else if (slot === 2) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 20, slope, () => {
        drawDesertSandstoneLedge(ctx, 0, 0);
      });
    } else if (slot === 3) {
      drawShearedAtSlope(ctx, screenX + 12, roadTopY - 18, slope, () => {
        drawDesertCactusAndScrub(ctx, 0, 0, true);
      });
    } else {
      drawShearedAtSlope(ctx, screenX + 14, roadTopY - 19, slope, () => {
        drawDesertRedRockBoulder(ctx, 0, 0, seed + 1);
      });
    }
  }
}

function drawRoadChalkOnSurface(
  ctx: CanvasRenderingContext2D,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  theme: RouteTheme,
  alpha = 1,
  xRange?: HorizontalRange
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const spacingMeters = 80;
  const startDist = Math.floor((sceneryDistance - cameraX / pixelsPerMeter) / spacingMeters) * spacingMeters;

  for (let d = startDist; d <= sceneryDistance + 600; d += spacingMeters) {
    const chalkX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (chalkX < -100 || chalkX > 1600) continue;
    if (xRange && (chalkX < xRange.minX || chalkX >= xRange.maxX)) continue;

    const realD = cameraDistance + (chalkX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const samplePx = 40;
    const yNext = getRoadCenterY(realD + samplePx / pixelsPerMeter);
    const angle = Math.atan2(yNext - yCenter, samplePx);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.font = 'bold 9px monospace';

    let chalkMsg = '⚡ ALLEZ! ⚡';
    const idx = Math.abs(Math.round(d / spacingMeters));
    if (theme === 'roubaix') {
      chalkMsg = 'ENFER DU NORD ⚡';
    } else if (theme === 'strade') {
      chalkMsg = 'STERRATO 🚴';
    } else if (theme === 'alpine') {
      chalkMsg = "ALPE D'HUEZ 🏔️";
    } else if (theme === 'coastal') {
      chalkMsg = 'POGGIO! ⚡';
    } else if (theme === 'ardennes') {
      chalkMsg = 'MUR DE HUY 🇧🇪';
    } else if (theme === 'kyushu') {
      chalkMsg = idx % 2 === 0 ? 'GANBARE! 🍁' : 'TOUR DE KYUSHU 🇯🇵';
    } else if (theme === 'gyeongnam') {
      const chalkMessages = [
        '화이팅! 🇰🇷',
        'TOUR DE GYEONGNAM 🌊',
        '거제 파이팅! 🚴',
        '통영 바다 ⚡',
        '남해 힐클라임! 🏔️',
        'ALLEZ! VAMOS! ⚡',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    } else if (theme === 'middleeast' || theme === 'desert') {
      const chalkMessages = [
        'YALLA! 🏜️',
        'ALULA TOUR ⚡',
        'UAE TOUR 🚴',
        'DESERT CLASSIC 🌵',
        'JEBEL HAFEET! ⚡',
        'VALLEY OF THE SUN ☀️',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    } else if (theme === 'croatia') {
      const chalkMessages = [
        'AJMO! 🇭🇷',
        'CRO RACE 2026 🌊',
        'NAPRIJED! 🚴',
        'ISTRA · DALMACIJA ⚡',
        'UČKA HC! 🏔️',
        'ZAGREB FINALE! ⚡',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    } else if (theme === 'poyang') {
      const chalkMessages = [
        'JIAYOU! 🇨🇳',
        'TOUR OF POYANG 🏮',
        '加油! 🚴',
        'POYANG LAKE 🌊',
        'SANBAISHAN! ⛰️',
        'JIANGXI FINALE! ⚡',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    } else if (theme === 'poland') {
      const chalkMessages = [
        'JAZDA! 🇵🇱',
        'TOUR DE POLOGNE ⚡',
        'DAWAJ! 🚴',
        'TATRY! 🏔️',
        'KARKONOSZE ⛰️',
        'POLSKA! 🇵🇱',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    } else if (theme === 'france') {
      const chalkMessages = [
        'ALLEZ! 🇫🇷',
        'TDFF 2026 💛',
        'MONT VENTOUX! 🏔️',
        'ALLEZ LES FILLES! 🚴',
        'MAILLOT JAUNE ⚡',
        'NICE FINALE! 🌊',
      ];
      chalkMsg = chalkMessages[idx % chalkMessages.length];
    }

    ctx.save();
    ctx.translate(chalkX, yCenter);
    ctx.rotate(angle);
    ctx.fillText(chalkMsg, 0, -4);
    ctx.restore();
  }
  ctx.restore();
}

function drawRoadArches(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  finishDistanceMeters: number,
  neutralEndMeters: number = 0,
  isGroupRide: boolean = false,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  // KM 0 Flag Drop Start Line Marker (end of Neutralized Zone)
  if (!isGroupRide && neutralEndMeters > 100 && neutralEndMeters < finishDistanceMeters - 200) {
    drawKmZeroMarker(
      ctx,
      width,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      roadThickness,
      getRoadCenterY,
      neutralEndMeters,
      sceneryScrollMultiplier
    );
  }

  // Feed Zone Ravitaillement Stations resolved from active route (1 gel per ~45m / custom markers)
  const activeRoute = getActiveRoute();
  const feedStationsKm = activeRoute ? resolveCourseFeedStations(activeRoute) : [];
  for (let i = 0; i < feedStationsKm.length; i++) {
    drawFeedZoneStation(
      ctx,
      width,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      roadThickness,
      getRoadCenterY,
      feedStationsKm[i] * 1000,
      feedStationsKm[i],
      sceneryScrollMultiplier
    );
  }

  // Placed KOM & Intermediate Sprint Competition Banners (race modes only)
  if (!isGroupRide) {
    const routeBanners = resolveRouteBanners(activeRoute);
    for (let i = 0; i < routeBanners.length; i++) {
      const b = routeBanners[i];
      if (b.type === 'kom') {
        const catTag = b.category ? KOM_CATEGORY_LABELS[b.category].toUpperCase() : 'CAT 3';
        drawSingleArch(
          ctx,
          width,
          cameraDistance,
          cameraX,
          pixelsPerMeter,
          roadThickness,
          getRoadCenterY,
          b.distanceKm * 1000,
          `🔴 KOM (${catTag}) · ${b.name.toUpperCase()} 🔴`,
          '#dc2626',
          '#ffffff',
          sceneryScrollMultiplier
        );
      } else {
        drawSingleArch(
          ctx,
          width,
          cameraDistance,
          cameraX,
          pixelsPerMeter,
          roadThickness,
          getRoadCenterY,
          b.distanceKm * 1000,
          `🟢 SPRINT · ${b.name.toUpperCase()} 🟢`,
          '#059669',
          '#ffffff',
          sceneryScrollMultiplier
        );
      }
    }

    // Flamme Rouge (1km to go)
    if (finishDistanceMeters > 3000) {
      drawFlammeRouge(
        ctx,
        width,
        cameraDistance,
        cameraX,
        pixelsPerMeter,
        roadThickness,
        getRoadCenterY,
        finishDistanceMeters - 1000,
        sceneryScrollMultiplier
      );
    }

    // 500m to go banner
    if (finishDistanceMeters > 2000) {
      drawSingleArch(
        ctx,
        width,
        cameraDistance,
        cameraX,
        pixelsPerMeter,
        roadThickness,
        getRoadCenterY,
        finishDistanceMeters - 500,
        '🚩 500M TO GO · FINAL SPRINT 🚩',
        '#b91c1c',
        '#fef08a',
        sceneryScrollMultiplier
      );
    }
  }

  // Proper Finish Line Gantry at finishDistanceMeters
  drawProperFinishGantry(
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    roadThickness,
    getRoadCenterY,
    finishDistanceMeters,
    sceneryScrollMultiplier
  );
}

function drawKmZeroMarker(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  kmZeroDistanceMeters: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const screenX = computeBannerScreenX(
    kmZeroDistanceMeters,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    sceneryScrollMultiplier
  );
  if (screenX < -220 || screenX > width + 220) return;

  const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(realD + deltaD);
  const yBehind = getRoadCenterY(realD - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, yCenter);
  ctx.rotate(tilt);

  // Crisp painted white/red KM 0 road line
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(-3, -roadThickness / 2, 6, roadThickness);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(-1, -roadThickness / 2, 2, roadThickness);

  // Roadside Commissaire KM 0 Flagpole & Arch Sign
  const vergeY = -roadThickness / 2;
  ctx.fillStyle = '#334155';
  ctx.fillRect(-2, vergeY - 46, 4, 46);

  // Waving red/amber flag
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(2, vergeY - 45, 16, 10);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(6, vergeY - 42, 6, 4);

  // Compact overhead KM 0 sign
  ctx.fillStyle = '#b91c1c';
  ctx.fillRect(-44, vergeY - 64, 92, 18);
  ctx.strokeStyle = '#fef08a';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-44, vergeY - 64, 92, 18);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`KM 0 · LIVE (${(kmZeroDistanceMeters / 1000).toFixed(2)}km)`, 2, vergeY - 52);

  ctx.restore();
}

function drawPixelPaceCar(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  zoom: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  paceCar: NeutralPaceCarState
) {
  if (!paceCar.visible) return;
  const screenX = cameraX + (paceCar.distance - cameraDistance) * pixelsPerMeter;
  if (screenX < -160 || screenX > width + 160) return;

  const yCenter = getRoadCenterY(paceCar.distance);
  const yBase = yCenter + paceCar.laneOffset * (roadThickness * 0.28);
  const deltaD = 0.6;
  const yAhead = getRoadCenterY(paceCar.distance + deltaD);
  const yBehind = getRoadCenterY(paceCar.distance - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  const scale = Math.max(0.7, Math.min(1.38, zoom));
  const fadeAlpha = paceCar.active
    ? 1
    : Math.max(0, Math.min(1, 1 - Math.max(0, paceCar.exitElapsedSec - 1.9) / 1.1));
  if (fadeAlpha <= 0.02) return;

  ctx.save();
  ctx.globalAlpha = fadeAlpha;
  ctx.translate(screenX, yBase);
  ctx.rotate(tilt);
  ctx.scale(scale, scale);

  // Road contact shadow
  ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.fillRect(-30, -2, 60, 5);

  // Main Red Commissaire Sedan / Estate Body
  ctx.fillStyle = '#991b1b'; // lower chassis trim
  ctx.fillRect(-29, -11, 58, 7);
  ctx.fillStyle = '#dc2626'; // vibrant Tour Direttore crimson
  ctx.fillRect(-28, -16, 55, 8);
  ctx.fillStyle = '#ef4444'; // hood highlight
  ctx.fillRect(10, -17, 17, 3);

  // Cabin & Dark Tinted Glass
  ctx.fillStyle = '#b91c1c';
  ctx.fillRect(-21, -24, 34, 9);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(-19, -22, 12, 6); // rear side window
  ctx.fillRect(-4, -22, 14, 6); // front windshield / side window
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(6, -21, 3, 4); // windshield glare

  // Official White Racing Door Stripe
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(-25, -13, 48, 2);

  // Headlight & Taillight
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(26, -13, 3, 3);
  ctx.fillStyle = '#fca5a5';
  ctx.fillRect(-29, -13, 2, 3);

  // Roof Beacon Lightbar (alternating amber flash)
  const flashOn = Math.floor(Date.now() / 240) % 2 === 0;
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(-8, -27, 12, 3);
  ctx.fillStyle = flashOn ? '#fef08a' : '#f59e0b';
  ctx.fillRect(-7, -27, 5, 3);
  ctx.fillStyle = flashOn ? '#f59e0b' : '#fef08a';
  ctx.fillRect(-2, -27, 5, 3);

  // Commissaire Flag on Rear Roof
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(-18, -32, 1.5, 8);
  ctx.fillStyle = paceCar.active ? '#ef4444' : '#f8fafc';
  ctx.fillRect(-25, -32, 7, 5);

  // Rotating Wheels & Alloy Spokes
  const wheelAngle = (paceCar.distance * 2.8) % (Math.PI * 2);
  const wheelXs = [-16, 15];
  for (const wx of wheelXs) {
    ctx.fillStyle = '#09090b';
    ctx.beginPath();
    ctx.arc(wx, -4, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.arc(wx, -4, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wx + Math.cos(wheelAngle) * 2.5, -4 + Math.sin(wheelAngle) * 2.5);
    ctx.lineTo(wx - Math.cos(wheelAngle) * 2.5, -4 - Math.sin(wheelAngle) * 2.5);
    ctx.stroke();
  }

  // Compact Pixel Badge Above Car
  const tagText = paceCar.active
    ? `PACE CAR · ${Math.round(paceCar.powerWatts)}W`
    : 'KM 0 · LIVE!';
  ctx.font = 'bold 8px monospace';
  const tagW = Math.max(76, ctx.measureText(tagText).width + 10);
  ctx.fillStyle = paceCar.active ? 'rgba(15, 23, 42, 0.88)' : 'rgba(185, 28, 28, 0.92)';
  ctx.fillRect(-tagW / 2, -46, tagW, 12);
  ctx.strokeStyle = paceCar.active ? '#f59e0b' : '#fef08a';
  ctx.lineWidth = 1;
  ctx.strokeRect(-tagW / 2, -46, tagW, 12);
  ctx.fillStyle = '#fef08a';
  ctx.textAlign = 'center';
  ctx.fillText(tagText, 0, -37.5);

  ctx.restore();
}

function drawSingleArch(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  archDistanceMeters: number,
  bannerText: string,
  bannerColor: string,
  textColor: string,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const screenX = computeBannerScreenX(
    archDistanceMeters,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    sceneryScrollMultiplier
  );
  if (screenX < -220 || screenX > width + 220) return;

  const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(realD + deltaD);
  const yBehind = getRoadCenterY(realD - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, yCenter);
  ctx.rotate(tilt);

  const archHeight = roadThickness + 64;
  const topY = -roadThickness / 2 - 58;

  // Pillars
  ctx.fillStyle = '#475569';
  ctx.fillRect(-12, topY, 14, archHeight);
  ctx.fillRect(44, topY, 14, archHeight);

  // Crossbar Banner
  ctx.fillStyle = bannerColor;
  ctx.fillRect(-22, topY - 14, 90, 26);
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 2;
  ctx.strokeRect(-22, topY - 14, 90, 26);

  ctx.fillStyle = textColor;
  ctx.font = 'bold 8.5px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(bannerText, 23, topY + 3);

  ctx.restore();
}

function drawFeedZoneStation(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  stationDistanceMeters: number,
  stationKm: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const screenX = computeBannerScreenX(
    stationDistanceMeters,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    sceneryScrollMultiplier
  );
  if (screenX < -280 || screenX > width + 280) return;

  const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(realD + deltaD);
  const yBehind = getRoadCenterY(realD - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, yCenter);
  ctx.rotate(tilt);

  const vergeY = -roadThickness / 2;

  // 1. Emerald & gold tarmac edge strip marking the active Feed Zone corridor
  ctx.fillStyle = 'rgba(16, 185, 129, 0.36)';
  ctx.fillRect(-105, vergeY, 210, 7);
  ctx.fillStyle = '#fbbf24';
  for (let stripeX = -100; stripeX <= 92; stripeX += 20) {
    ctx.fillRect(stripeX, vergeY + 1, 10, 2);
  }

  // 2. Flanking roadside hospitality tents behind trestle tables
  const tentOffsets = [-82, 46];
  tentOffsets.forEach((tx, idx) => {
    const canopyW = 46;
    const roofY = vergeY - 46;

    // Tent interior shadow & poles
    ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
    ctx.fillRect(tx + 3, roofY + 10, canopyW - 6, 36);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(tx + 2, roofY + 10, 2, 36);
    ctx.fillRect(tx + canopyW - 4, roofY + 10, 2, 36);

    // Striped canopy awning
    const stripeColors = idx === 0 ? ['#059669', '#fef08a'] : ['#0284c7', '#fbbf24'];
    const stripeCount = 6;
    const stripeW = canopyW / stripeCount;
    for (let s = 0; s < stripeCount; s++) {
      ctx.fillStyle = stripeColors[s % 2];
      ctx.fillRect(tx + s * stripeW, roofY, Math.ceil(stripeW), 11);
    }
    ctx.strokeStyle = '#064e3b';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(tx, roofY, canopyW, 11);
  });

  // 3. Trestle supply tables stocked with colorful bidons & gel boxes + musette helpers
  const tableOffsets = [-76, -24, 52];
  tableOffsets.forEach((bx, idx) => {
    // Table legs & wooden top
    ctx.fillStyle = '#78350f';
    ctx.fillRect(bx + 2, vergeY - 12, 2, 12);
    ctx.fillRect(bx + 26, vergeY - 12, 2, 12);
    ctx.fillStyle = '#b45309';
    ctx.fillRect(bx, vergeY - 14, 30, 4);

    // Bidons & energy gel packs on table
    const bottleColors = ['#38bdf8', '#facc15', '#10b981', '#f97316'];
    for (let b = 0; b < 5; b++) {
      ctx.fillStyle = bottleColors[(b + idx) % bottleColors.length];
      ctx.fillRect(bx + 3 + b * 5, vergeY - 19, 3, 5);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(bx + 3 + b * 5, vergeY - 20, 3, 1.5);
    }

    // Soigneur / team helper holding out a musette bag toward passing riders
    const hx = bx + 14;
    // Helper legs
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(hx - 2, vergeY - 10, 3, 8);
    ctx.fillRect(hx + 2, vergeY - 10, 3, 8);
    // Helper bright hi-vis vest
    ctx.fillStyle = idx === 1 ? '#fbbf24' : '#10b981';
    ctx.fillRect(hx - 3, vergeY - 22, 9, 12);
    // Head & cap
    ctx.fillStyle = '#fed7aa';
    ctx.fillRect(hx - 2, vergeY - 28, 6, 6);
    ctx.fillStyle = '#065f46';
    ctx.fillRect(hx - 3, vergeY - 30, 8, 3);
    // Extended arm + canvas musette bag
    ctx.fillStyle = '#fed7aa';
    ctx.fillRect(hx + 4, vergeY - 19, 7, 3);
    ctx.fillStyle = '#fef3c7';
    ctx.fillRect(hx + 8, vergeY - 16, 7, 7);
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 1;
    ctx.strokeRect(hx + 8, vergeY - 16, 7, 7);
  });

  // 4. Overhead Emerald & Gold Feed Zone Arch Gantry
  const archHeight = roadThickness + 68;
  const topY = vergeY - 62;

  ctx.fillStyle = '#065f46';
  ctx.fillRect(-10, topY, 10, archHeight);
  ctx.fillRect(36, topY, 10, archHeight);

  // Banner box
  const bannerW = 136;
  const bannerH = 26;
  const bannerX = 18 - bannerW / 2;
  const bannerY = topY - 14;

  ctx.fillStyle = '#059669';
  ctx.fillRect(bannerX, bannerY, bannerW, bannerH);
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 2;
  ctx.strokeRect(bannerX, bannerY, bannerW, bannerH);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 8.5px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`FEED ZONE · ${stationKm.toFixed(1)} KM`, 18, bannerY + 11);

  ctx.fillStyle = '#fef08a';
  ctx.font = 'bold 7px monospace';
  ctx.fillText('RAVITAILLEMENT · +1 GEL', 18, bannerY + 21);

  ctx.restore();
}

function drawFlammeRouge(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  distanceMeters: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const screenX = computeBannerScreenX(
    distanceMeters,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    sceneryScrollMultiplier
  );
  if (screenX < -220 || screenX > width + 220) return;

  const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(realD + deltaD);
  const yBehind = getRoadCenterY(realD - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, yCenter);
  ctx.rotate(tilt);

  const archH = roadThickness + 65;
  const topY = -roadThickness / 2 - 60;

  // Red steel pillars
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(-12, topY, 12, archH);
  ctx.fillRect(38, topY, 12, archH);

  // Wire
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-12, topY);
  ctx.lineTo(50, topY);
  ctx.stroke();

  // Red triangular Flamme Rouge flag
  ctx.fillStyle = '#ef4444';
  ctx.beginPath();
  ctx.moveTo(4, topY);
  ctx.lineTo(32, topY);
  ctx.lineTo(18, topY + 30);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Flamme banner
  ctx.fillStyle = '#b91c1c';
  ctx.fillRect(-18, topY - 16, 74, 18);
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(-18, topY - 16, 74, 18);

  ctx.fillStyle = '#fef08a';
  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('🚩 1 KM TO GO', 19, topY - 4);

  ctx.restore();
}

function drawProperFinishGantry(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  finishDistanceMeters: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const screenX = computeBannerScreenX(
    finishDistanceMeters,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    sceneryScrollMultiplier
  );
  if (screenX < -320 || screenX > width + 320) return;

  const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  const yCenter = getRoadCenterY(realD);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(realD + deltaD);
  const yBehind = getRoadCenterY(realD - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, yCenter);
  ctx.rotate(tilt);

  // 1. Painted Checkerboard Finish line on the road surface
  const checkWidth = 24;
  const checkRows = 6;
  const checkRowHeight = roadThickness / checkRows;
  for (let r = 0; r < checkRows; r++) {
    const rowY = -roadThickness / 2 + r * checkRowHeight;
    for (let c = 0; c < 3; c++) {
      const colX = -checkWidth / 2 + c * 8;
      const isBlack = (r + c) % 2 === 0;
      ctx.fillStyle = isBlack ? '#09090b' : '#f8fafc';
      ctx.fillRect(colX, rowY, 8, checkRowHeight);
    }
  }

  // High-contrast orange transponder sensor line strip
  ctx.fillStyle = '#f97316';
  ctx.fillRect(-1, -roadThickness / 2, 2, roadThickness);

  // 2. Steel Truss Gantry Structure
  const gantryH = roadThickness + 90;
  const archTopY = -roadThickness / 2 - 80;

  // Steel lattice pillars
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(-18, archTopY, 14, gantryH);
  ctx.fillRect(38, archTopY, 14, gantryH);

  // Lattice struts
  ctx.strokeStyle = '#64748b';
  ctx.lineWidth = 1.5;
  for (let py = archTopY; py < roadThickness / 2 + 10; py += 16) {
    ctx.strokeRect(-18, py, 14, 16);
    ctx.strokeRect(38, py, 14, 16);
  }

  // 3. Main Finish Banner
  const bannerW = 154;
  const bannerH = 44;
  const bannerX = 17 - bannerW / 2;
  const bannerY = archTopY - 24;

  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(bannerX, bannerY, bannerW, bannerH);
  ctx.strokeStyle = '#451a03';
  ctx.lineWidth = 2.5;
  ctx.strokeRect(bannerX, bannerY, bannerW, bannerH);

  ctx.fillStyle = '#451a03';
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('🏁 FINISH · ARRIVÉE 🏁', 17, bannerY + 16);

  // Digital timing clock display below banner
  ctx.fillStyle = '#09090b';
  ctx.fillRect(bannerX + 25, bannerY + 22, bannerW - 50, 16);
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 1;
  ctx.strokeRect(bannerX + 25, bannerY + 22, bannerW - 50, 16);

  ctx.fillStyle = '#22c55e';
  ctx.font = 'bold 10px monospace';
  ctx.fillText('⏱ 00:00:00 · TISSOT', 17, bannerY + 34);

  // Overhead sensors
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(bannerX + 10, bannerY + bannerH, 4, 10);
  ctx.fillRect(bannerX + bannerW - 14, bannerY + bannerH, 4, 10);

  ctx.restore();
}

/**
 * Resolves the active emoticon badge rendered above a rider sprite.
 * Persistent low-harmony alert badges only pin continuously in team races; in non-team races
 * harmony emoticons only display while rider.statusEmojiTimer keeps rider.statusEmoji active.
 */
export interface NameCardRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes the aligned bounding box for a rider's overhead status emoji badge so that
 * its top edge aligns with the bottom edge of the rider's name card and its left edge
 * aligns with the left edge of the rider's name card.
 */
export function getRiderOverheadBadgeRect(
  nameCard: NameCardRect,
  badgeWidth: number = 18,
  badgeHeight: number = 16
): NameCardRect {
  return {
    x: nameCard.x,
    y: nameCard.y + nameCard.height,
    width: badgeWidth,
    height: badgeHeight,
  };
}

export function getRiderActiveBadgeEmoji(rider: RiderState): string | null {
  const isBrokenHarmony =
    rider.raceMode === 'team' &&
    !(rider.isPlayer && rider.isTrainerControlled !== false) &&
    rider.posture !== 'super-tuck' &&
    ((rider.harmony !== undefined && rider.harmony < 35) ||
      (rider.harmony !== undefined && rider.harmony < 50 && rider.targetRole === 'pull'));
  return rider.statusEmoji || (isBrokenHarmony ? '😠' : null);
}

/**
 * Draws an individual retro pixel-art cyclist sprite with pedaling legs, bike tubes, jersey, and animations
 */
function drawPixelCyclist(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  zoom: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  rider: RiderState,
  isSelected: boolean,
  allRiders?: RiderState[]
) {
  // Screen X position relative to camera
  const screenX = cameraX + (rider.distance - cameraDistance) * pixelsPerMeter;

  // Don't draw off-screen
  if (screenX < -100 || screenX > width + 100) return;

  const pacelineBadge = resolveRiderOnRoadPacelineBadge(rider, allRiders);
  const visualLaneOffset =
    rider.laneOffset + (pacelineBadge?.isSlackerEchelon ? 0.12 : 0);

  const yCenter = getRoadCenterY(rider.distance);
  const laneY = yCenter + visualLaneOffset * (roadThickness * 0.28);
  const deltaD = 0.5;
  const yAhead = getRoadCenterY(rider.distance + deltaD);
  const yBehind = getRoadCenterY(rider.distance - deltaD);
  const tilt = Math.atan2(yAhead - yBehind, 2 * deltaD * pixelsPerMeter);

  ctx.save();
  ctx.translate(screenX, laneY);
  ctx.rotate(tilt);

  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));
  if (spriteScale !== 1.0) {
    ctx.scale(spriteScale, spriteScale);
  }

  // 1. Slipstream wind lines if drafting
  if (rider.draftBenefit > 0.15) {
    ctx.strokeStyle = `rgba(56, 189, 248, ${Math.min(0.7, rider.draftBenefit * 1.5)})`;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(-18, -12);
    ctx.lineTo(-4, -12);
    ctx.moveTo(-22, -18);
    ctx.lineTo(-6, -18);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // 2. Attack aura / sparks
  if (rider.targetRole === 'attack') {
    ctx.fillStyle = '#facc15';
    ctx.fillRect(-14, -36, 4, 4);
    ctx.fillRect(20, -32, 3, 3);
    ctx.fillRect(6, -42, 3, 3);
  }

  // 3. Bicycle Wheels (Pixel Circles)
  const rearWheelX = -12;
  const frontWheelX = 16;
  const wheelY = 0;

  // Rear Wheel
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(rearWheelX - 7, wheelY - 7, 14, 14);
  ctx.fillStyle = '#94a3b8'; // Rim
  ctx.fillRect(rearWheelX - 5, wheelY - 5, 10, 10);
  ctx.fillStyle = '#475569'; // Spokes
  ctx.fillRect(rearWheelX - 1, wheelY - 1, 3, 3);

  // Front Wheel
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(frontWheelX - 7, wheelY - 7, 14, 14);
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(frontWheelX - 5, wheelY - 5, 10, 10);
  ctx.fillStyle = '#475569';
  ctx.fillRect(frontWheelX - 1, wheelY - 1, 3, 3);

  // 4. Bicycle Frame (Diamond geometry)
  const bottomBracketX = 1;
  const bottomBracketY = -2;
  const seatTubeTopX = -3;
  const seatTubeTopY = -16;
  const headTubeTopX = 12;
  const headTubeTopY = -18;

  ctx.strokeStyle = rider.jerseyColor; // Bike matches team color
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  // Chainstay
  ctx.moveTo(rearWheelX, wheelY);
  ctx.lineTo(bottomBracketX, bottomBracketY);
  // Seat tube
  ctx.lineTo(seatTubeTopX, seatTubeTopY);
  // Down tube
  ctx.lineTo(headTubeTopX, headTubeTopY);
  // Top tube
  ctx.lineTo(seatTubeTopX, seatTubeTopY);
  // Fork
  ctx.moveTo(headTubeTopX, headTubeTopY);
  ctx.lineTo(frontWheelX, wheelY);
  // Seat stay
  ctx.moveTo(seatTubeTopX, seatTubeTopY);
  ctx.lineTo(rearWheelX, wheelY);
  ctx.stroke();

  // Saddle
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(seatTubeTopX - 4, seatTubeTopY - 2, 8, 3);

  // Handlebars (Drop bars)
  ctx.fillStyle = '#334155';
  ctx.fillRect(headTubeTopX - 1, headTubeTopY - 4, 3, 5);
  ctx.fillRect(headTubeTopX + 1, headTubeTopY - 1, 4, 3);

  // 5. Rider Body & Pedaling Legs
  const pedalPhase = rider.pedalAngle; // Continuous rotation angle
  const crankLength = 5;
  const pedalLeftX = bottomBracketX + Math.cos(pedalPhase) * crankLength;
  const pedalLeftY = bottomBracketY + Math.sin(pedalPhase) * crankLength;

  // Crank Arm
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bottomBracketX, bottomBracketY);
  ctx.lineTo(pedalLeftX, pedalLeftY);
  ctx.stroke();

  const isWinnerCelebrating = Boolean(
    rider.raceMode !== 'group-ride' && rider.hasFinished && rider.finishRank === 1
  );

  // Hip point based on posture (1st-place winner sits upright for victory salute)
  let hipX = seatTubeTopX;
  let hipY = seatTubeTopY - 2;
  let shoulderX = 6;
  let shoulderY = -28;
  let headX = 9;
  let headY = -34;

  if (isWinnerCelebrating) {
    hipX = seatTubeTopX;
    hipY = seatTubeTopY - 2;
    shoulderX = 0;
    shoulderY = -30;
    headX = 1;
    headY = -36;
  } else if (rider.posture === 'super-tuck') {
    hipX = 2;
    hipY = -18;
    shoulderX = 10;
    shoulderY = -20;
    headX = 14;
    headY = -22;
  } else if (rider.posture === 'drops') {
    shoulderY = -24;
    headY = -28;
    headX = 11;
  } else if (rider.posture === 'standing') {
    hipY = seatTubeTopY - 6;
    shoulderY = -32;
    headY = -38;
  }

  // Leg (Hip to Knee to Pedal)
  const kneeX = (hipX + pedalLeftX) / 2 + (Math.sin(pedalPhase) > 0 ? 3 : -1);
  const kneeY = (hipY + pedalLeftY) / 2 - 3;

  // Bib Shorts (Thigh)
  ctx.strokeStyle = '#0f172a'; // Black bib shorts
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(hipX, hipY);
  ctx.lineTo(kneeX, kneeY);
  ctx.stroke();

  // Shin & Sock
  ctx.strokeStyle = rider.skinTone;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(kneeX, kneeY);
  ctx.lineTo(pedalLeftX, pedalLeftY);
  ctx.stroke();

  // Cycling Shoe
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(pedalLeftX - 2, pedalLeftY - 1, 5, 3);

  // Rider Torso / Jersey
  ctx.fillStyle = rider.jerseyColor;
  ctx.beginPath();
  ctx.moveTo(hipX - 2, hipY);
  ctx.lineTo(shoulderX, shoulderY);
  ctx.lineTo(shoulderX + 5, shoulderY + 2);
  ctx.lineTo(hipX + 3, hipY);
  ctx.closePath();
  ctx.fill();

  // Jersey Trim / Accent stripe
  ctx.fillStyle = rider.accentColor;
  ctx.fillRect((hipX + shoulderX) / 2, (hipY + shoulderY) / 2, 4, 3);

  // Arms: Raised V Victory Salute strictly for 1st place, or reaching to handlebars for everyone else
  if (isWinnerCelebrating) {
    const wave = Math.sin(Date.now() * 0.01) * 1.8;

    // Back arm raised in celebration
    ctx.strokeStyle = rider.skinTone;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(shoulderX - 1, shoulderY + 1);
    ctx.lineTo(shoulderX - 6, shoulderY - 9);
    ctx.lineTo(shoulderX - 9, shoulderY - 18 + wave);
    ctx.stroke();

    // Front arm raised in celebration
    ctx.beginPath();
    ctx.moveTo(shoulderX + 4, shoulderY + 1);
    ctx.lineTo(shoulderX + 9, shoulderY - 9);
    ctx.lineTo(shoulderX + 12, shoulderY - 18 - wave);
    ctx.stroke();

    // Jersey sleeves along upper arms
    ctx.strokeStyle = rider.jerseyColor;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(shoulderX - 1, shoulderY + 1);
    ctx.lineTo(shoulderX - 4, shoulderY - 5);
    ctx.moveTo(shoulderX + 4, shoulderY + 1);
    ctx.lineTo(shoulderX + 7, shoulderY - 5);
    ctx.stroke();

    // Victory sparkles above raised fists
    ctx.fillStyle = '#fde047';
    ctx.fillRect(shoulderX - 11, shoulderY - 22 + wave, 3, 3);
    ctx.fillRect(shoulderX + 11, shoulderY - 22 - wave, 3, 3);
  } else {
    ctx.strokeStyle = rider.skinTone;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(shoulderX + 2, shoulderY + 2);
    ctx.lineTo(headTubeTopX + 2, headTubeTopY - 2);
    ctx.stroke();
  }

  // Rider Head & Helmet
  // Face
  ctx.fillStyle = rider.skinTone;
  ctx.fillRect(headX - 3, headY, 6, 6);
  // Sunglasses / Visor
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(headX, headY + 1, 4, 2);

  // Helmet
  ctx.fillStyle = rider.helmetColor;
  ctx.fillRect(headX - 4, headY - 4, 9, 5);
  ctx.fillStyle = '#ffffff'; // Helmet aero vent highlight
  ctx.fillRect(headX - 2, headY - 3, 4, 2);

  // 6. Overhead HUD Indicator / Rider Last Name Badges & Paceline Tags
  const lastName = getRiderLastName(rider.name);
  const jerseyMeta = rider.activeJersey ? STAGE_RACE_JERSEY_META[rider.activeJersey] : null;
  let nameCardRect: NameCardRect;

  if (isSelected || rider.isPlayer) {
    // Player / Selected camera target glowing chevron
    ctx.fillStyle = rider.isPlayer ? '#f59e0b' : '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(0, headY - 14);
    ctx.lineTo(5, headY - 19);
    ctx.lineTo(-5, headY - 19);
    ctx.closePath();
    ctx.fill();

    // Prominent last name badge above chevron
    const displayName = rider.isPlayer ? `${lastName} (YOU)` : lastName;
    ctx.font = 'bold 8px monospace';
    const textW = ctx.measureText(displayName).width;
    const dotRadius = 2.8;
    const dotGap = 3.4;
    const dotBlockW = jerseyMeta ? dotRadius * 2 + dotGap : 0;
    const badgeW = jerseyMeta ? Math.max(42, textW + dotBlockW + 8) : Math.max(34, textW + 8);
    const badgeH = 11;
    const badgeY = headY - 31;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = rider.isPlayer ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    let textCenterX = 0;
    if (jerseyMeta) {
      const contentW = dotBlockW + textW;
      const contentStartX = -contentW / 2;
      const dotCenterX = contentStartX + dotRadius;
      const dotCenterY = badgeY + badgeH / 2;
      ctx.beginPath();
      ctx.arc(dotCenterX, dotCenterY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = jerseyMeta.color;
      ctx.fill();
      ctx.strokeStyle = jerseyMeta.strokeColor;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      textCenterX = contentStartX + dotBlockW + textW / 2;
    }

    ctx.fillStyle = rider.isPlayer ? '#fde047' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.fillText(displayName, textCenterX, badgeY + 8);

    // Paceline turn & slacker status for player / selected rider
    if (pacelineBadge) {
      ctx.font = 'bold 7px monospace';
      const tagW = Math.max(44, ctx.measureText(pacelineBadge.label).width + 8);
      ctx.fillStyle = pacelineBadge.bgColor;
      ctx.fillRect(-tagW / 2, headY - 43, tagW, 9);
      if (pacelineBadge.borderColor) {
        ctx.strokeStyle = pacelineBadge.borderColor;
        ctx.lineWidth = 1;
        ctx.strokeRect(-tagW / 2, headY - 43, tagW, 9);
      }
      ctx.fillStyle = pacelineBadge.textColor;
      ctx.fillText(pacelineBadge.label, 0, headY - 36);
    }
  } else {
    // Competitor Pro Rider Last Name Tag
    ctx.font = 'bold 7.5px monospace';
    const textW = ctx.measureText(lastName).width;
    const dotRadius = 2.4;
    const dotGap = 3.0;
    const dotBlockW = jerseyMeta ? dotRadius * 2 + dotGap : 0;
    const badgeW = jerseyMeta ? Math.max(34, textW + dotBlockW + 6) : Math.max(26, textW + 6);
    const badgeH = 10;
    const badgeY = headY - 21;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    const isSquadMate = Boolean(rider.isUserTeam);
    ctx.fillStyle = isSquadMate ? 'rgba(12, 74, 110, 0.88)' : 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = isSquadMate ? '#38bdf8' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = isSquadMate ? 1.2 : 1;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    let textCenterX = 0;
    if (jerseyMeta) {
      const contentW = dotBlockW + textW;
      const contentStartX = -contentW / 2;
      const dotCenterX = contentStartX + dotRadius;
      const dotCenterY = badgeY + badgeH / 2;
      ctx.beginPath();
      ctx.arc(dotCenterX, dotCenterY, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = jerseyMeta.color;
      ctx.fill();
      ctx.strokeStyle = jerseyMeta.strokeColor;
      ctx.lineWidth = 0.85;
      ctx.stroke();
      textCenterX = contentStartX + dotBlockW + textW / 2;
    }

    ctx.fillStyle = isSquadMate ? '#e0f2fe' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(lastName, textCenterX, badgeY + 7.5);

    // Paceline indicator tag for AI riders (PULL, 3s TOKEN, ROTATE, or SIT-IN slacker tag)
    if (pacelineBadge) {
      ctx.font = 'bold 6px monospace';
      const tagW = Math.max(28, ctx.measureText(pacelineBadge.label).width + 6);
      ctx.fillStyle = pacelineBadge.bgColor;
      ctx.fillRect(-tagW / 2, headY - 31, tagW, 8);
      if (pacelineBadge.borderColor) {
        ctx.strokeStyle = pacelineBadge.borderColor;
        ctx.lineWidth = 0.9;
        ctx.strokeRect(-tagW / 2, headY - 31, tagW, 8);
      }
      ctx.fillStyle = pacelineBadge.textColor;
      ctx.fillText(pacelineBadge.label, 0, headY - 25);
    }
  }

  // Finisher placing badge (if crossed finish line)
  if (rider.hasFinished) {
    const rank = rider.finishRank || 1;
    const rankLabel = rank === 1 ? '🥇 1ST' : rank === 2 ? '🥈 2ND' : rank === 3 ? '🥉 3RD' : `🏁 #${rank}`;
    const badgeColor = rank === 1 ? '#f59e0b' : rank === 2 ? '#cbd5e1' : rank === 3 ? '#b45309' : '#0284c7';
    const textW = ctx.measureText(rankLabel).width;
    const badgeW = Math.max(30, textW + 8);
    const badgeY = isSelected || rider.isPlayer ? headY - 44 : headY - 32;

    ctx.fillStyle = badgeColor;
    ctx.fillRect(-badgeW / 2, badgeY, badgeW, 10);
    ctx.strokeStyle = '#09090b';
    ctx.lineWidth = 1;
    ctx.strokeRect(-badgeW / 2, badgeY, badgeW, 10);

    ctx.fillStyle = rank === 1 ? '#451a03' : '#ffffff';
    ctx.font = 'bold 7px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(rankLabel, 0, badgeY + 7.5);
  }

  // 7. Expressive Emoticon Bubble & Angry Cooperation Alert Badge
  const activeEmoji = getRiderActiveBadgeEmoji(rider);

  if (activeEmoji) {
    const emoRect = getRiderOverheadBadgeRect(nameCardRect, 18, 16);
    const isAngry = activeEmoji === '😠' || activeEmoji === '💢' || activeEmoji === '😤';
    ctx.fillStyle = isAngry ? 'rgba(254, 242, 242, 0.95)' : 'rgba(255, 255, 255, 0.95)';
    ctx.strokeStyle = isAngry ? '#dc2626' : '#334155';
    ctx.lineWidth = isAngry ? 1.5 : 1;
    ctx.fillRect(emoRect.x, emoRect.y, emoRect.width, emoRect.height);
    ctx.strokeRect(emoRect.x, emoRect.y, emoRect.width, emoRect.height);
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(activeEmoji, emoRect.x + emoRect.width / 2, emoRect.y + 12);
  }

  // 8. Speech Bubble (when talking or rotating)
  if (rider.recentSpeech) {
    ctx.fillStyle = '#fffbeb';
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 1.5;
    const textWidth = ctx.measureText(rider.recentSpeech).width;
    const bubbleWidth = Math.max(50, textWidth + 12);
    ctx.fillRect(-bubbleWidth / 2, headY - 44, bubbleWidth, 14);
    ctx.strokeRect(-bubbleWidth / 2, headY - 44, bubbleWidth, 14);

    ctx.fillStyle = '#78350f';
    ctx.font = 'bold 8px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(rider.recentSpeech, 0, headY - 34);
  }

  ctx.restore();
}
