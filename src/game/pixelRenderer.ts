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
import { resolveRouteBanners, KOM_CATEGORY_LABELS } from './stageRace.ts';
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
  RoadSurfaceType,
} from './pixelTerrain.ts';

/**
 * 16-bit side-scroller horizontal parallax speed ratios relative to 1.0x road surface pixel speed.
 * - Far Background (Mountains): 0.05x road speed
 * - Midground (Hills/Trees): 0.20x road speed
 */
export const PARALLAX_FAR_SPEED_RATIO = 0.05;
export const PARALLAX_MID_SPEED_RATIO = 0.20;
export const PARALLAX_NEAR_SPEED_RATIO = 0.50;

export function computeParallaxLayerScrollPx(
  sceneryDistanceMeters: number,
  pixelsPerMeter: number,
  speedRatio: number
): number {
  return sceneryDistanceMeters * pixelsPerMeter * speedRatio;
}

const ALL_ROUTE_THEMES: RouteTheme[] = [
  'classic',
  'alpine',
  'ardennes',
  'roubaix',
  'strade',
  'coastal',
  'kyushu',
  'gyeongnam',
  'croatia',
  'poyang',
  'poland',
  'france',
  'middleeast',
];

type ThemeParallaxImages = {
  far: HTMLImageElement | null;
  mid: HTMLImageElement | null;
  near: HTMLImageElement | null;
};

const themeParallaxImages: Partial<Record<RouteTheme, ThemeParallaxImages>> = {};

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
  if (typeof Image === 'undefined') return null;
  const img = new Image();
  const primaryUrl = resolveAssetUrl(src);
  img.src = primaryUrl;
  img.onerror = () => {
    const fallback = src.startsWith('/') ? src : `/${src}`;
    if (img.src !== fallback && !img.src.endsWith(fallback)) {
      img.src = fallback;
    }
  };
  return img;
}

export function reloadThemeBackgroundImages(): void {
  if (typeof Image === 'undefined') return;
  for (const theme of ALL_ROUTE_THEMES) {
    themeParallaxImages[theme] = {
      far: loadThemeImage(`/assets/backgrounds/${theme}/far.png`),
      mid: loadThemeImage(`/assets/backgrounds/${theme}/mid.png`),
      near: loadThemeImage(`/assets/backgrounds/${theme}/near.png`),
    };
  }
}

if (typeof Image !== 'undefined') {
  reloadThemeBackgroundImages();
}

function isImageReady(img: HTMLImageElement | null | undefined): img is HTMLImageElement {
  return Boolean(img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0);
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
  const drawY = Math.round(anchorBottomY) - drawH;
  const scrollX = ((scrollPx % drawW) + drawW) % drawW;
  const startX = Math.floor(-scrollX);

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

const gyeongnamBgImage: HTMLImageElement | null = loadThemeImage(
  '/assets/aistudio/geoje_2_20b86021.jpeg'
);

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
    sector?.roadType || (theme === 'roubaix' ? 'cobbles' : theme === 'strade' ? 'sterrato' : 'tarmac');
  return { theme, roadType };
}

/**
 * Resolves smoothstep crossfade parameters across a 400m window (±200m) centered on sector boundaries.
 */
export function resolveSceneBlend(distanceMeters: number, routeOverride?: CourseRoute | null): SceneBlendState {
  const route = routeOverride ?? getActiveRoute();
  const sectors = route?.sectors ? [...route.sectors].sort((a, b) => a.startKm - b.startKm) : [];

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
}

let smoothedCameraElevation = 0;
let smoothedTiltAngle = 0;
let lastTiltTimestamp = 0;
let smoothedElevRatio = 0;
let elevRatioInitialized = false;
let lastElevRatioRouteId: string | null = null;

export function getSmoothedElevRatio(): number {
  return smoothedElevRatio;
}

export function resetSmoothedElevation(initialEle = 0) {
  smoothedCameraElevation = initialEle;
  smoothedTiltAngle = 0;
  lastTiltTimestamp = 0;
  smoothedElevRatio = 0;
  elevRatioInitialized = false;
  lastElevRatioRouteId = null;
}

export function resetSmoothedTilt(initialAngle = 0) {
  smoothedTiltAngle = initialAngle;
  smoothedCameraElevation = 0;
  lastTiltTimestamp = 0;
  smoothedElevRatio = 0;
  elevRatioInitialized = false;
  lastElevRatioRouteId = null;
}

/**
 * Extracts a cyclist's last name from their full name, respecting multi-word surnames (e.g. "van Aert", "van der Poel", "Van Wilder", "de Jong", "Paret-Peintre").
 */
export function getRiderLastName(fullName: string): string {
  if (!fullName) return '';
  const trimmed = fullName.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length <= 1) return trimmed;

  // Recognized multi-word surname prefixes in professional cycling
  const prefixes = [
    "van 't",
    'van der',
    'van den',
    'van de',
    'van',
    'de la',
    'de los',
    'del',
    'de',
    'der',
    'den',
    'von',
    'du',
    'da',
    'di',
    'la',
    'le',
  ];
  const lower = trimmed.toLowerCase();
  for (const pref of prefixes) {
    const matchIdx = lower.lastIndexOf(' ' + pref + ' ');
    if (matchIdx !== -1) {
      return trimmed.substring(matchIdx + 1);
    }
  }

  // Default: return the final word (e.g. "Tadej Pogačar" -> "Pogačar")
  return parts[parts.length - 1];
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
}): RiderState | null {
  const { x, y, width, height, cameraDistance, riders, userTeamName } = params;
  if (width <= 0 || height <= 0 || riders.length === 0) return null;

  const zoom = Math.max(0.45, Math.min(2.2, params.zoom ?? 1.0));
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24 * zoom;
  const baseRoadY = height * 0.62;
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
  const dominantTheme = sceneBlend.blendT >= 0.5 ? sceneBlend.toTheme : sceneBlend.fromTheme;
  const dominantRoadType: RoadSurfaceType =
    sceneBlend.blendT >= 0.5 ? sceneBlend.toRoadType : sceneBlend.fromRoadType;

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
  const horizon = computeHorizonLayout(height, zoom, smoothedElevRatio);
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24 * zoom;
  const baseRoadY = horizon.baseRoadY;
  const roadThickness = horizon.roadThickness;

  // 1. 16-Bit Stepped Sky (0px vertical shift, subtly deeper blue at high elevRatio), Sun Halo & Drifting Clouds
  ctx.imageSmoothingEnabled = false;
  drawPixelSky(ctx, width, height, sceneryDistance, sceneBlend, smoothedElevRatio);

  // 2. Parallax Mountain Peaks / Hills (0.05x road speed horizontal, subtle ~40-60px vertical shift)
  ctx.imageSmoothingEnabled = false;
  drawParallaxMountains(
    ctx,
    width,
    height,
    sceneryDistance,
    pixelsPerMeter,
    sceneBlend,
    horizon.farBottomY,
    horizon.farRenderHeight
  );

  // 2b. Subtle horizon feathering fog band right where the bottom of the Far Background meets the top of the Midground
  if (sceneBlend.fromTheme === sceneBlend.toTheme || sceneBlend.blendT <= 0.001) {
    drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.fromTheme, 1);
  } else if (sceneBlend.blendT >= 0.999) {
    drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.toTheme, 1);
  } else {
    drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.fromTheme, 1 - sceneBlend.blendT);
    drawAtmosphericHorizonMist(ctx, width, horizon, sceneBlend.toTheme, sceneBlend.blendT);
  }

  // 3. Taller ~550px (~65% viewport) Midground Hills & Trees (0.20x road speed horizontal, ~180-220px vertical shift)
  ctx.imageSmoothingEnabled = false;
  drawParallaxFoothills(
    ctx,
    width,
    height,
    sceneryDistance,
    pixelsPerMeter,
    sceneBlend,
    horizon.midBottomY,
    horizon.midRenderHeight
  );

  // 3a. Unified 16-bit textured horizon meadow apron below mid.png (protects steep descents for ALL themes)
  {
    const apronY = horizon.horizonApronY;
    const apronH = Math.max(0, height - apronY);
    if (apronH > 0) {
      const tiles = getCachedTerrainTiles(dominantTheme, dominantRoadType);
      const scrollPx = computeParallaxLayerScrollPx(
        sceneryDistance,
        pixelsPerMeter,
        PARALLAX_MID_SPEED_RATIO
      );
      const apronPattern = tiles
        ? createScrolledPattern(ctx, tiles.apronTile, scrollPx, apronY)
        : null;
      const apronAtmo = getAtmosphericPerspectiveStyle(dominantTheme);
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = apronPattern || getGroundPalette(dominantTheme, dominantRoadType).meadowApron;
      ctx.fillRect(0, apronY, width, apronH);
      // Match midground's subtle atmospheric wash so vibrant foreground grass verge pops cleanly in front
      ctx.fillStyle = apronAtmo.midHazeRgba;
      ctx.fillRect(0, apronY, width, apronH);
      ctx.restore();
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

  // 4. Undulating Full Course Road Surface, Textured Verge, Embankment, Gravel Shoulders, Props & Spectators
  drawUndulatingRoad(
    ctx,
    width,
    height,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    horizon.upperVergeHeight,
    getRoadCenterY,
    sceneBlend,
    finishDistance,
    scrollMultiplier
  );

  // 5. Road Arches (KM 0, KOM, Flamme Rouge, 500m, Proper Finish Line Gantry)
  const isGroupRide = riders.some((r) => r.raceMode === 'group-ride');
  const resolvedNeutralEnd =
    renderCtx.neutralEndMeters ?? renderCtx.paceCar?.neutralEndMeters ?? 0;
  drawRoadArches(
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    getRoadCenterY,
    finishDistance,
    resolvedNeutralEnd,
    isGroupRide,
    scrollMultiplier
  );

  // 6. Cyclist Sprites + Commissaire Pace Car (depth-sorted by laneOffset)
  const sortedRiders = [...riders].sort((a, b) => {
    return a.laneOffset - b.laneOffset;
  });

  const paceCar = renderCtx.paceCar;
  let paceCarDrawn = !(paceCar && paceCar.visible);

  for (const rider of sortedRiders) {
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

    drawPixelCyclist(
      ctx,
      width,
      height,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      zoom,
      roadThickness,
      getRoadCenterY,
      rider,
      rider.id === selectedRiderId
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

  // 7. Subtle 1.28x Fast Foreground Parallax Pass-By along bottom edge (completes 4-plane 16-bit depth)
  drawForegroundParallaxPassby(
    ctx,
    width,
    height,
    sceneryDistance,
    pixelsPerMeter,
    dominantTheme,
    dominantRoadType
  );

  ctx.restore();
}

function getSkyStops(theme: RouteTheme): [string, string, string] {
  if (theme === 'alpine') return ['#0284c7', '#38bdf8', '#bae6fd'];
  if (theme === 'roubaix') return ['#334155', '#475569', '#64748b'];
  if (theme === 'strade') return ['#9a3412', '#ea580c', '#fed7aa'];
  if (theme === 'coastal') return ['#0369a1', '#0284c7', '#7dd3fc'];
  if (theme === 'ardennes') return ['#475569', '#64748b', '#94a3b8'];
  if (theme === 'kyushu') return ['#0284c7', '#7dd3fc', '#fde68a'];
  if (theme === 'gyeongnam') return ['#0284c7', '#38bdf8', '#bae6fd'];
  if (theme === 'croatia') return ['#0284c7', '#38bdf8', '#bae6fd'];
  if (theme === 'poyang') return ['#0369a1', '#38bdf8', '#d1fae5'];
  if (theme === 'poland') return ['#0284c7', '#38bdf8', '#e0f2fe'];
  if (theme === 'france') return ['#0369a1', '#38bdf8', '#fef3c7'];
  if (theme === 'middleeast') return ['#1d74b8', '#68b5dc', '#f7d8a8'];
  return ['#60a5fa', '#93c5fd', '#dbeafe'];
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
  } else if (theme === 'roubaix') {
    drawPixelSunDisc(ctx, width * 0.75, height * 0.12, 'rgba(226, 232, 240, 0.55)', 'rgba(248, 250, 252, 0.65)', 'rgba(203, 213, 225, 0.14)', 14);
  } else if (theme === 'kyushu') {
    drawPixelSunDisc(ctx, width * 0.80, height * 0.13, '#fbbf24', '#fef08a', 'rgba(251, 191, 36, 0.22)', 17);
  } else if (theme === 'croatia') {
    drawPixelSunDisc(ctx, width * 0.68, height * 0.12, '#fde047', '#fef9c3', 'rgba(254, 240, 138, 0.20)', 16);
  } else if (theme === 'france') {
    drawPixelSunDisc(ctx, width * 0.76, height * 0.11, '#facc15', '#fef9c3', 'rgba(250, 204, 21, 0.22)', 17);
  } else if (theme === 'poland') {
    drawPixelSunDisc(ctx, width * 0.77, height * 0.11, '#fde68a', '#fffbeb', 'rgba(254, 243, 199, 0.20)', 15);
  } else if (theme === 'middleeast') {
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
  } else if (theme === 'roubaix') {
    drawPixelDarkCloud(ctx, wrapCloudX(0.10), height * 0.10, 1.35);
    drawPixelDarkCloud(ctx, wrapCloudX(0.45), height * 0.14, 1.1);
    drawPixelDarkCloud(ctx, wrapCloudX(0.78), height * 0.08, 1.25);
  } else if (theme === 'kyushu') {
    drawPixelCloud(ctx, wrapCloudX(0.14), height * 0.08, 1.18);
    drawPixelCloud(ctx, wrapCloudX(0.50), height * 0.13, 0.94);
    drawPixelCloud(ctx, wrapCloudX(0.84), height * 0.09, 0.88);
    drawPixelSeagull(ctx, wrapCloudX(0.28), height * 0.12);
    drawPixelSeagull(ctx, wrapCloudX(0.32), height * 0.14);
  } else if (theme === 'gyeongnam' || theme === 'croatia' || theme === 'poyang') {
    drawPixelCloud(ctx, wrapCloudX(0.14), height * 0.08, 1.2);
    drawPixelCloud(ctx, wrapCloudX(0.48), height * 0.13, 0.95);
    drawPixelCloud(ctx, wrapCloudX(0.84), height * 0.09, 1.0);
    drawPixelSeagull(ctx, wrapCloudX(0.28), height * 0.11);
    drawPixelSeagull(ctx, wrapCloudX(0.31), height * 0.13);
    drawPixelSeagull(ctx, wrapCloudX(0.64), height * 0.10);
  } else if (theme === 'middleeast') {
    // Crisp open Arabian sky with only sparse high-altitude desert wisps
    ctx.globalAlpha = alpha * 0.72;
    drawPixelCloud(ctx, wrapCloudX(0.18), height * 0.09, 0.82);
    drawPixelCloud(ctx, wrapCloudX(0.56), height * 0.12, 0.68);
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
  elevRatio: number = 0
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
  const skyHeight = Math.ceil(height * 0.62);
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

  const farImg = themeParallaxImages[theme]?.far;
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

  if (theme === 'middleeast') {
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
    // If the authentic pixel art inspiration image is loaded in browser, draw it as the panoramic backdrop
    if (gyeongnamBgImage && gyeongnamBgImage.complete && gyeongnamBgImage.naturalWidth > 0) {
      const imgAspect = gyeongnamBgImage.naturalWidth / gyeongnamBgImage.naturalHeight;
      const targetH = Math.max(height * 0.72, 340);
      const targetW = targetH * imgAspect;
      const scrollX = ((farScrollPx % targetW) + targetW) % targetW;
      const drawY = baseY - targetH * 0.60;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      for (let x = -targetW; x < width + targetW; x += targetW) {
        ctx.drawImage(gyeongnamBgImage, x - scrollX, drawY, targetW, targetH);
      }
      ctx.restore();
    } else {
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
  farRenderHeight: number
) {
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
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  pixelsPerMeter: number,
  theme: RouteTheme,
  alpha: number,
  nearBottomY: number
) {
  if (alpha <= 0.01) return;
  const nearImg = themeParallaxImages[theme]?.near;
  if (!isImageReady(nearImg)) return;
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.globalAlpha = alpha;
  const nearScrollPx = computeParallaxLayerScrollPx(
    cameraDistance,
    pixelsPerMeter,
    PARALLAX_NEAR_SPEED_RATIO
  );
  const nearRenderHeight = Math.round(180 * Math.max(0.75, height / 540));
  drawTiledParallaxImage(
    ctx,
    nearImg,
    width,
    height,
    nearScrollPx,
    nearBottomY,
    nearRenderHeight
  );
  ctx.restore();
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

  const midImg = themeParallaxImages[theme]?.mid;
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

  if (theme === 'middleeast') {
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
  midRenderHeight: number
) {
  const drawLayerWithFallbackHaze = (theme: RouteTheme, alpha: number) => {
    drawParallaxFoothillsLayer(
      ctx,
      width,
      height,
      cameraDistance,
      pixelsPerMeter,
      theme,
      alpha,
      midBottomY,
      midRenderHeight
    );
    if (alpha > 0.01 && !isImageReady(themeParallaxImages[theme]?.mid)) {
      const washTop = Math.max(0, Math.round(midBottomY - 34));
      const washH = Math.max(0, height - washTop);
      if (washH > 0) {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = getAtmosphericPerspectiveStyle(theme).midHazeRgba;
        ctx.fillRect(0, washTop, width, washH);
        ctx.restore();
      }
    }
  };

  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawLayerWithFallbackHaze(blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawLayerWithFallbackHaze(blend.toTheme, 1);
  } else {
    drawLayerWithFallbackHaze(blend.fromTheme, 1 - blend.blendT);
    drawLayerWithFallbackHaze(blend.toTheme, blend.blendT);
  }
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Sculpted 16-bit Tuscan pencil cypress with upper-left sunlit needles & shaded right side
  ctx.fillStyle = '#3f2a1d';
  ctx.fillRect(rx + 4, ry + 26, 2, 6);
  const pal = { deep: '#063324', mid: '#0d4f34', sun: '#1f6f46', hi: '#3a8c57' };
  drawPixelFoliageCluster(ctx, rx + 5, ry + 21, 5, 7, pal, 1);
  drawPixelFoliageCluster(ctx, rx + 5, ry + 13, 4, 7, pal, 3);
  drawPixelFoliageCluster(ctx, rx + 5, ry + 5, 3, 5, pal, 5);
  ctx.fillStyle = pal.sun;
  ctx.fillRect(rx + 4, ry - 2, 2, 4);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Gently curved textured palm trunk with sunlit bark rings
  ctx.fillStyle = '#452411';
  ctx.fillRect(rx + 6, ry + 18, 4, 14);
  ctx.fillRect(rx + 4, ry + 10, 4, 10);
  ctx.fillRect(rx + 2, ry + 2, 4, 10);
  ctx.fillStyle = '#854d27';
  ctx.fillRect(rx + 6, ry + 18, 2, 14);
  ctx.fillRect(rx + 4, ry + 10, 2, 10);
  ctx.fillRect(rx + 2, ry + 2, 2, 10);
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
    ctx.fillStyle = col;
    ctx.fillRect(rx + dx, ry + dy, w, h);
  }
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Rounded golden 16-bit hay bale roll with spiral shadow
  ctx.fillStyle = '#713f12';
  ctx.fillRect(rx, ry + 2, 12, 8);
  ctx.fillRect(rx + 2, ry, 8, 10);
  ctx.fillStyle = '#ca8a04';
  ctx.fillRect(rx + 2, ry + 2, 8, 6);
  ctx.fillStyle = '#eab308';
  ctx.fillRect(rx + 2, ry, 8, 4);
  ctx.fillStyle = '#fef08a';
  ctx.fillRect(rx + 2, ry, 4, 2);
  ctx.fillStyle = '#854d0e';
  ctx.fillRect(rx + 4, ry + 4, 4, 2);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  ctx.fillStyle = '#452411';
  ctx.fillRect(rx + 5, ry + 16, 4, 10);
  ctx.fillStyle = '#78350f';
  ctx.fillRect(rx + 5, ry + 16, 2, 10);
  const pal = { deep: '#082f1b', mid: '#14532d', sun: '#227a3e', hi: '#45a358' };
  drawPixelFoliageCluster(ctx, rx + 7, ry + 13, 6, 4, pal, 2);
  drawPixelFoliageCluster(ctx, rx + 7, ry + 7, 5, 4, pal, 4);
  drawPixelFoliageCluster(ctx, rx + 7, ry + 2, 3, 3, pal, 6);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Slender dark-barked momiji trunk with upper branches
  ctx.fillStyle = '#361a0e';
  ctx.fillRect(rx + 6, ry + 14, 4, 14);
  ctx.fillStyle = '#5c311c';
  ctx.fillRect(rx + 6, ry + 14, 2, 14);
  ctx.fillStyle = '#361a0e';
  ctx.fillRect(rx + 4, ry + 12, 4, 2);
  ctx.fillRect(rx + 8, ry + 11, 4, 2);
  // Layered sculpted crimson & vermilion autumn maple canopy
  const pal = { deep: '#7f1d1d', mid: '#b91c1c', sun: '#dc2626', hi: '#f97316' };
  drawPixelFoliageCluster(ctx, rx + 4, ry + 11, 6, 5, pal, 3);
  drawPixelFoliageCluster(ctx, rx + 12, ry + 11, 6, 5, pal, 5);
  drawPixelFoliageCluster(ctx, rx + 8, ry + 5, 7, 5, pal, 7);
}

function drawGoldenGinkgo(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  ctx.fillStyle = '#472c18';
  ctx.fillRect(rx + 5, ry + 14, 4, 14);
  ctx.fillStyle = '#734b2b';
  ctx.fillRect(rx + 5, ry + 14, 2, 14);
  // Sculpted autumn golden ginkgo foliage clusters
  const pal = { deep: '#854d0e', mid: '#ca8a04', sun: '#eab308', hi: '#fef08a' };
  drawPixelFoliageCluster(ctx, rx + 4, ry + 11, 5, 5, pal, 2);
  drawPixelFoliageCluster(ctx, rx + 10, ry + 11, 5, 5, pal, 4);
  drawPixelFoliageCluster(ctx, rx + 7, ry + 4, 6, 5, pal, 6);
}

function drawJapaneseTorii(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Vermilion pillars
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(x + 3, y + 6, 3, 18);
  ctx.fillRect(x + 16, y + 6, 3, 18);
  // Lower beam (nuki)
  ctx.fillRect(x + 1, y + 10, 20, 3);
  // Upper lintel (kasagi) with dark slate top
  ctx.fillRect(x - 1, y + 4, 24, 3);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(x - 2, y + 2, 26, 2);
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
  // Sinuous twisting red-brown trunk (Sonamu)
  ctx.fillStyle = '#78350f';
  ctx.beginPath();
  ctx.moveTo(x + 8, y + 36);
  ctx.quadraticCurveTo(x + 4, y + 24, x + 11, y + 14);
  ctx.lineTo(x + 14, y + 14);
  ctx.quadraticCurveTo(x + 8, y + 24, x + 12, y + 36);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#9a3412';
  ctx.fillRect(x + 7, y + 22, 3, 8);

  // Horizontal cloud-like pads of deep dark-green pine needles
  ctx.fillStyle = '#14532d';
  ctx.fillRect(x + 2, y + 6, 20, 5);
  ctx.fillStyle = '#166534';
  ctx.fillRect(x + 5, y + 3, 14, 4);

  ctx.fillStyle = '#14532d';
  ctx.fillRect(x + 12, y + 14, 16, 5);
  ctx.fillStyle = '#166534';
  ctx.fillRect(x + 14, y + 12, 12, 3);

  ctx.fillStyle = '#14532d';
  ctx.fillRect(x - 4, y + 18, 14, 4);
  ctx.fillStyle = '#166534';
  ctx.fillRect(x - 2, y + 16, 10, 3);
}

function drawCamelliaBush(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Dongbaek flower bush of Geoje & Gyeongnam
  ctx.fillStyle = '#14532d';
  ctx.beginPath();
  ctx.ellipse(x + 10, y + 8, 12, 8, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#166534';
  ctx.beginPath();
  ctx.ellipse(x + 9, y + 6, 9, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  const blossoms = [
    [x + 4, y + 4],
    [x + 12, y + 3],
    [x + 8, y + 8],
    [x + 15, y + 7],
    [x + 5, y + 10],
  ];
  for (const [bx, by] of blossoms) {
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(bx, by, 3, 3);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(bx + 1, by + 1, 2, 2);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(bx + 1, by + 1, 1, 1);
  }
}

function drawStoneFortressWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Ashlar stone masonry fortress ramparts (Sanseong)
  ctx.fillStyle = '#475569';
  ctx.fillRect(x, y + 4, 32, 16);
  ctx.fillStyle = '#64748b';
  ctx.fillRect(x + 1, y, 8, 5);
  ctx.fillRect(x + 13, y, 8, 5);
  ctx.fillRect(x + 25, y, 7, 5);
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(x + 2, y + 6, 12, 4);
  ctx.fillRect(x + 16, y + 6, 14, 4);
  ctx.fillRect(x + 4, y + 12, 13, 4);
  ctx.fillRect(x + 19, y + 12, 11, 4);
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

function getVergeColor(theme: RouteTheme, roadType: 'tarmac' | 'cobbles' | 'sterrato'): string {
  if (roadType === 'sterrato') return '#78350f';
  if (roadType === 'cobbles') return '#3f6212';
  if (theme === 'croatia') return '#a49540';
  if (theme === 'poyang') return '#2d7b2b';
  if (theme === 'poland') return '#2b7423';
  if (theme === 'france') return '#2f6707';
  if (theme === 'middleeast') return '#e7a75f';
  if (theme === 'kyushu') return '#398b04';
  if (theme === 'gyeongnam') return '#15803d';
  return theme === 'alpine' ? '#14532d' : '#15803d';
}

function getDitchColor(roadType: 'tarmac' | 'cobbles' | 'sterrato', theme?: RouteTheme): string {
  if (roadType === 'sterrato') return '#451a03';
  if (roadType === 'cobbles') return '#292524';
  if (theme === 'croatia') return '#a49540';
  if (theme === 'poyang') return '#164e26';
  if (theme === 'poland') return '#14532d';
  if (theme === 'france') return '#1a4308';
  if (theme === 'middleeast') return '#54231e';
  if (theme === 'kyushu') return '#163f04';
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
  roadThickness: number,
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
      const sx = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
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
      const sx = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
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

function drawUndulatingRoad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  zoom: number,
  roadThickness: number,
  upperVergeHeight: number,
  getRoadCenterY: (dist: number) => number,
  blend: SceneBlendState,
  finishDistance: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const dominantTheme = blend.blendT >= 0.5 ? blend.toTheme : blend.fromTheme;
  const dominantRoadType: RoadSurfaceType =
    blend.blendT >= 0.5 ? blend.toRoadType : blend.fromRoadType;

  const vergeColor = lerpHexColor(
    getVergeColor(blend.fromTheme, blend.fromRoadType),
    getVergeColor(blend.toTheme, blend.toRoadType),
    blend.blendT
  );
  const ditchColor = lerpHexColor(
    getDitchColor(blend.fromRoadType, blend.fromTheme),
    getDitchColor(blend.toRoadType, blend.toTheme),
    blend.blendT
  );
  const roadColor = lerpHexColor(
    getRoadRibbonColor(blend.fromRoadType),
    getRoadRibbonColor(blend.toRoadType),
    blend.blendT
  );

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

  const topPts = points.map((p) => ({ x: p.x, y: p.yTop }));
  const bottomPts = points.map((p) => ({ x: p.x, y: p.yBottom }));
  const centerPts = points.map((p) => ({ x: p.x, y: p.yCenter }));
  const vergePts = points.map((p) => ({ x: p.x, y: p.yTop - upperVergeHeight }));

  const sceneryDistance = computeSceneryScrollDistance(cameraDistance, sceneryScrollMultiplier);
  const scrollPx = sceneryDistance * pixelsPerMeter - cameraX;
  const tiles = getCachedTerrainTiles(dominantTheme, dominantRoadType);

  // 1. Under-road textured 16-bit foreground embankment fill — sheared cleanly along the road slope!
  const maxBottomY = Math.max(...bottomPts.map((p) => p.y));
  const deepBottomY = Math.max(height + 2000, maxBottomY + 500);
  const deepBottomPts = points.map((p) => ({ x: p.x, y: deepBottomY }));
  const groundPal = getGroundPalette(dominantTheme, dominantRoadType);

  fillSlopedTerrainRibbon(
    ctx,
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

  // 2. Upper textured 16-bit meadow verge strip — sheared cleanly along the undulating verge!
  fillSlopedTerrainRibbon(
    ctx,
    vergePts,
    topPts,
    tiles ? tiles.vergeTile : null,
    scrollPx,
    vergeColor,
    {
      repetition: 'repeat',
      stride: 3,
      baseFillColor: groundPal.vergeMid || vergeColor,
    }
  );

  // 2b. Organic scalloped 16-bit grass & low-hedgerow rim blending mid.png seamlessly into the verge
  drawContouredVergeHorizonRim(
    ctx,
    width,
    cameraDistance,
    sceneryDistance,
    cameraX,
    pixelsPerMeter,
    getRoadCenterY,
    roadThickness,
    upperVergeHeight,
    dominantTheme,
    dominantRoadType
  );

  // 2c. Mottled pixel gravel/earth shoulders bridging grass cleanly into asphalt
  drawGravelRoadShoulders(
    ctx,
    width,
    cameraDistance,
    sceneryDistance,
    cameraX,
    pixelsPerMeter,
    getRoadCenterY,
    roadThickness,
    dominantTheme,
    dominantRoadType
  );

  // 3. Textured 16-bit Road Surface Ribbon — weathered tarmac / cobbles / sterrato tilted with the grade!
  fillSlopedTerrainRibbon(
    ctx,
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

  // 4. Road markings, cobble joints, or sterrato pebbles (smooth alpha crossfade, 2x scenery scroll)
  if (blend.fromRoadType === blend.toRoadType || blend.blendT <= 0.001) {
    drawRoadSurfaceTexture(ctx, blend.fromRoadType, dominantTheme, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1);
  } else if (blend.blendT >= 0.999) {
    drawRoadSurfaceTexture(ctx, blend.toRoadType, dominantTheme, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1);
  } else {
    drawRoadSurfaceTexture(ctx, blend.fromRoadType, blend.fromTheme, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1 - blend.blendT);
    drawRoadSurfaceTexture(ctx, blend.toRoadType, blend.toTheme, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, blend.blendT);
  }

  // 5. Crisp weathered road edge lines with subtle dark bevel shadow so they sit IN the tarmac
  const edgeFromColor =
    blend.fromRoadType === 'sterrato'
      ? '#b89d76'
      : blend.fromRoadType === 'cobbles'
      ? '#94a3b8'
      : '#cbd5e1';
  const edgeToColor =
    blend.toRoadType === 'sterrato'
      ? '#b89d76'
      : blend.toRoadType === 'cobbles'
      ? '#94a3b8'
      : '#cbd5e1';
  const edgeFromWidth = blend.fromRoadType === 'sterrato' ? 1.8 : 2.2;
  const edgeToWidth = blend.toRoadType === 'sterrato' ? 1.8 : 2.2;

  // Subtle 1px dark tarmac shadow along inner curb edge
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.36)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(topPts[0].x, topPts[0].y + 2);
  traceSmoothCurve(ctx, topPts.map((pt) => ({ x: pt.x, y: pt.y + 2 })));
  ctx.stroke();

  ctx.save();
  ctx.globalAlpha = 0.84;
  ctx.strokeStyle = lerpHexColor(edgeFromColor, edgeToColor, blend.blendT);
  ctx.lineWidth = edgeFromWidth + (edgeToWidth - edgeFromWidth) * blend.blendT;

  // Top edge line
  ctx.beginPath();
  ctx.moveTo(topPts[0].x, topPts[0].y + 0.5);
  traceSmoothCurve(ctx, topPts.map((pt) => ({ x: pt.x, y: pt.y + 0.5 })));
  ctx.stroke();

  // Bottom edge line
  ctx.beginPath();
  ctx.moveTo(bottomPts[0].x, bottomPts[0].y - 0.5);
  traceSmoothCurve(ctx, bottomPts.map((pt) => ({ x: pt.x, y: pt.y - 0.5 })));
  ctx.stroke();
  ctx.restore();

  // 6. Roadside 16-bit shaded props & cheering spectators (grounded with contact shadows)
  if (dominantTheme === 'kyushu') {
    drawKyushuRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'gyeongnam') {
    drawGyeongnamRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'croatia') {
    drawCroatiaRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'poyang') {
    drawPoyangRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'poland') {
    drawPolandRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'france') {
    drawFranceRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else if (dominantTheme === 'middleeast') {
    drawMiddleEastRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight);
  } else {
    drawThematicVergeProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, upperVergeHeight, dominantTheme);
  }
  drawSpectatorsOnVerge(
    ctx,
    width,
    cameraDistance,
    sceneryDistance,
    cameraX,
    pixelsPerMeter,
    getRoadCenterY,
    roadThickness,
    dominantTheme,
    finishDistance,
    sceneryScrollMultiplier
  );

  // 7. Road chalk graffiti writing (crossfaded across transition, 2x scroll speed)
  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawRoadChalkOnSurface(ctx, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawRoadChalkOnSurface(ctx, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, blend.toTheme, 1);
  } else {
    drawRoadChalkOnSurface(ctx, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, blend.fromTheme, 1 - blend.blendT);
    drawRoadChalkOnSurface(ctx, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, blend.toTheme, blend.blendT);
  }
}

function drawRoadsideKmPost(
  ctx: CanvasRenderingContext2D,
  x: number,
  roadTopY: number,
  bandColor: string,
  topCap: boolean = false
) {
  const rx = Math.round(x);
  const ry = Math.round(roadTopY - 4);
  drawGroundContactShadow(ctx, rx + 2, ry, 8, 3);
  // Dark outline + shaded side bevel + crisp white stone body
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(rx - 1, ry - 11, 6, 11);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(rx, ry - 10, 3, 9);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(rx + 3, ry - 10, 1, 9);
  ctx.fillStyle = bandColor;
  if (topCap) {
    ctx.fillRect(rx, ry - 10, 4, 3);
  } else {
    ctx.fillRect(rx, ry - 7, 4, 3);
  }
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
  theme: RouteTheme
) {
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.72);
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
  upperVergeHeight: number
) {
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.72);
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
  upperVergeHeight: number
) {
  const spacingMeters = 12;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.72);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 16, ry + 11, 34, 4);
  ctx.fillStyle = '#44403c';
  ctx.fillRect(rx - 1, ry, 34, 11);
  ctx.fillStyle = '#78716c';
  ctx.fillRect(rx, ry + 1, 32, 9);
  ctx.fillStyle = '#a8a29e';
  ctx.fillRect(rx + 1, ry + 1, 8, 3);
  ctx.fillRect(rx + 11, ry + 1, 9, 3);
  ctx.fillRect(rx + 22, ry + 1, 9, 3);
  ctx.fillStyle = '#e7e5e4';
  ctx.fillRect(rx + 2, ry + 1, 6, 1);
  ctx.fillRect(rx + 12, ry + 1, 7, 1);
  ctx.fillStyle = '#d6d3d1';
  ctx.fillRect(rx + 4, ry + 5, 9, 3);
  ctx.fillRect(rx + 15, ry + 5, 10, 3);
}

function drawMediterraneanOliveTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 12, ry + 26, 20, 5);
  // Gnarled sunlit-left / shaded-right olive trunk with forked branches
  ctx.fillStyle = '#292524';
  ctx.fillRect(rx + 8, ry + 14, 6, 12);
  ctx.fillStyle = '#57534e';
  ctx.fillRect(rx + 8, ry + 14, 4, 12);
  ctx.fillStyle = '#877f76';
  ctx.fillRect(rx + 8, ry + 14, 2, 10);
  ctx.fillStyle = '#44403c';
  ctx.fillRect(rx + 6, ry + 12, 4, 2);
  ctx.fillRect(rx + 12, ry + 12, 4, 2);
  // Sculpted silvery-olive multi-lobe Mediterranean crown
  const pal = { deep: '#2b4214', mid: '#48681f', sun: '#6b8f30', hi: '#a3b86c' };
  drawPixelFoliageCluster(ctx, rx + 6, ry + 9, 6, 5, pal, 2);
  drawPixelFoliageCluster(ctx, rx + 16, ry + 10, 6, 5, pal, 5);
  drawPixelFoliageCluster(ctx, rx + 11, ry + 5, 7, 5, pal, 9);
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
  upperVergeHeight: number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.72);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 8, ry + 34, 18, 4);
  const stalks = [
    { dx: 0, h: 30, col: '#15803d', hi: '#4ade80', sh: '#064e3b' },
    { dx: 6, h: 34, col: '#166534', hi: '#22c55e', sh: '#052e16' },
    { dx: 12, h: 27, col: '#15803d', hi: '#4ade80', sh: '#064e3b' },
  ];
  for (const st of stalks) {
    ctx.fillStyle = st.sh;
    ctx.fillRect(rx + st.dx - 1, ry + (34 - st.h), 5, st.h);
    ctx.fillStyle = st.col;
    ctx.fillRect(rx + st.dx, ry + (34 - st.h), 3, st.h);
    ctx.fillStyle = st.hi;
    ctx.fillRect(rx + st.dx, ry + (34 - st.h), 1, st.h);
    ctx.fillStyle = '#052e16';
    for (let ny = ry + (34 - st.h) + 6; ny < ry + 32; ny += 7) {
      ctx.fillRect(rx + st.dx, ny, 3, 1);
    }
  }
  ctx.fillStyle = '#14532d';
  ctx.fillRect(rx - 4, ry + 4, 10, 5);
  ctx.fillRect(rx + 4, ry + 1, 11, 5);
  ctx.fillRect(rx + 10, ry + 8, 9, 5);
  ctx.fillStyle = '#22c55e';
  ctx.fillRect(rx - 3, ry + 3, 8, 4);
  ctx.fillRect(rx + 5, ry, 9, 4);
  ctx.fillRect(rx + 11, ry + 7, 7, 4);
  ctx.fillStyle = '#86efac';
  ctx.fillRect(rx - 1, ry + 3, 4, 2);
  ctx.fillRect(rx + 6, ry, 5, 2);
}

function drawHuiGardenWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 14, ry + 14, 32, 4);
  ctx.fillStyle = '#334155';
  ctx.fillRect(rx - 1, ry + 2, 30, 12);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(rx, ry + 3, 28, 10);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(rx, ry + 10, 28, 3);
  // Stepped horse-head tile coping (matouqiang)
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(rx - 2, ry + 2, 11, 2);
  ctx.fillRect(rx + 8, ry, 12, 3);
  ctx.fillRect(rx + 19, ry + 2, 11, 2);
  ctx.fillStyle = '#475569';
  ctx.fillRect(rx + 9, ry, 10, 1);
  // Decorative circular moon-window lattice
  ctx.fillStyle = '#334155';
  ctx.fillRect(rx + 12, ry + 5, 4, 4);
  ctx.fillStyle = '#15803d';
  ctx.fillRect(rx + 13, ry + 6, 2, 2);
}

function drawChineseLanternPost(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 6, ry + 25, 12, 4);
  ctx.fillStyle = '#290f02';
  ctx.fillRect(rx + 3, ry + 1, 5, 24);
  ctx.fillStyle = '#5c2408';
  ctx.fillRect(rx + 4, ry + 2, 3, 22);
  ctx.fillRect(rx + 4, ry + 2, 11, 2);
  // Lantern glow body
  ctx.fillStyle = '#991b1b';
  ctx.fillRect(rx + 9, ry + 5, 9, 8);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(rx + 10, ry + 5, 7, 8);
  ctx.fillStyle = '#f87171';
  ctx.fillRect(rx + 11, ry + 6, 3, 5);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(rx + 11, ry + 4, 5, 1);
  ctx.fillRect(rx + 11, ry + 13, 5, 1);
  ctx.fillRect(rx + 13, ry + 14, 1, 3);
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
  upperVergeHeight: number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.72);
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
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Painterly multi-lobe 16-bit Polish silver birch (~42x62px)
  drawGroundContactShadow(ctx, rx + 21, ry + 62, 30, 6);
  // Tapered white-barked trunk with subtle shaded right side & birch lenticels
  ctx.fillStyle = '#475569';
  ctx.fillRect(rx + 18, ry + 26, 6, 36);
  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(rx + 18, ry + 26, 4, 36);
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(rx + 22, ry + 28, 2, 34);
  ctx.fillStyle = '#334155';
  ctx.fillRect(rx + 18, ry + 32, 4, 2);
  ctx.fillRect(rx + 20, ry + 40, 4, 2);
  ctx.fillRect(rx + 18, ry + 48, 4, 2);
  ctx.fillRect(rx + 19, ry + 56, 3, 2);
  // Subtle branching forks into the airy crown
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(rx + 14, ry + 24, 4, 2);
  ctx.fillRect(rx + 24, ry + 22, 4, 2);

  const pal = { deep: '#164720', mid: '#267330', sun: '#47a343', hi: '#82cc5e' };
  drawPixelFoliageCluster(ctx, rx + 11, ry + 20, 9, 8, pal, 1);
  drawPixelFoliageCluster(ctx, rx + 30, ry + 21, 9, 8, pal, 4);
  drawPixelFoliageCluster(ctx, rx + 21, ry + 18, 11, 9, pal, 7);
  drawPixelFoliageCluster(ctx, rx + 16, ry + 9, 9, 7, pal, 11);
  drawPixelFoliageCluster(ctx, rx + 26, ry + 11, 8, 6, pal, 13);
}

function drawWoodenPastureFence(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 22, ry + 17, 46, 5);
  // Weathered 16-bit split-rail timber fence with sunlit top edges
  const posts = [rx + 3, rx + 20, rx + 37];
  for (const px of posts) {
    ctx.fillStyle = '#2e1a0c';
    ctx.fillRect(px, ry, 6, 17);
    ctx.fillStyle = '#6b4223';
    ctx.fillRect(px, ry + 1, 4, 15);
    ctx.fillStyle = '#9e6b3f';
    ctx.fillRect(px, ry + 1, 2, 14);
  }
  ctx.fillStyle = '#2e1a0c';
  ctx.fillRect(rx, ry + 4, 44, 4);
  ctx.fillRect(rx, ry + 11, 44, 4);
  ctx.fillStyle = '#7c4d29';
  ctx.fillRect(rx, ry + 4, 44, 2);
  ctx.fillRect(rx, ry + 11, 44, 2);
  ctx.fillStyle = '#b07b4c';
  ctx.fillRect(rx, ry + 3, 44, 2);
  ctx.fillRect(rx, ry + 10, 44, 2);
}

function drawCarpathianSpruce(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Sculpted painterly 16-bit conifer with feathered drooping boughs (no flat rectangular slabs!)
  drawGroundContactShadow(ctx, rx + 18, ry + 60, 28, 6);
  ctx.fillStyle = '#2e1a0c';
  ctx.fillRect(rx + 15, ry + 44, 6, 16);
  ctx.fillStyle = '#5c3419';
  ctx.fillRect(rx + 15, ry + 44, 4, 16);
  ctx.fillStyle = '#85512c';
  ctx.fillRect(rx + 15, ry + 44, 2, 14);

  const pal = { deep: '#0b2d1b', mid: '#174f2f', sun: '#287542', hi: '#469958' };
  drawPixelFoliageCluster(ctx, rx + 11, ry + 41, 8, 5, pal, 2);
  drawPixelFoliageCluster(ctx, rx + 25, ry + 41, 8, 5, pal, 5);
  drawPixelFoliageCluster(ctx, rx + 18, ry + 38, 10, 6, pal, 7);
  drawPixelFoliageCluster(ctx, rx + 13, ry + 29, 7, 5, pal, 9);
  drawPixelFoliageCluster(ctx, rx + 23, ry + 29, 7, 5, pal, 11);
  drawPixelFoliageCluster(ctx, rx + 18, ry + 25, 8, 5, pal, 13);
  drawPixelFoliageCluster(ctx, rx + 18, ry + 15, 7, 5, pal, 15);
  drawPixelFoliageCluster(ctx, rx + 18, ry + 7, 4, 4, pal, 17);
  ctx.fillStyle = pal.sun;
  ctx.fillRect(rx + 17, ry, 2, 6);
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
  upperVergeHeight: number
) {
  const spacingMeters = 10;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.68);
    const slope = (getRoadCenterY(realD + 36 / pixelsPerMeter) - yCenter) / 36;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Polish white-and-crimson roadside km marker post with bevel & shadow
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, '#dc143c', false);
    }

    if (seed % 4 === 0) {
      // Tall 16-bit Polish silver birch rising across the horizon line into mid.png!
      drawPolishBirchTree(ctx, screenX + 10, vergeAnchorY - 60);
    } else if (seed % 4 === 1) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 26, slope, () => {
        drawWoodenPastureFence(ctx, 0, 0);
      });
    } else if (seed % 4 === 2) {
      drawCarpathianSpruce(ctx, screenX + 10, vergeAnchorY - 58);
    } else {
      drawShearedAtSlope(ctx, screenX + 4, roadTopY - 25, slope, () => {
        drawWoodenPastureFence(ctx, 0, 0);
        // Shaded Polish crimson field poppies along the hillside fence
        drawGroundContactShadow(ctx, 34, 16, 14, 4);
        ctx.fillStyle = '#14532d';
        ctx.fillRect(27, 10, 14, 6);
        ctx.fillStyle = '#22c55e';
        ctx.fillRect(29, 8, 10, 4);
        ctx.fillStyle = '#dc2626';
        ctx.fillRect(28, 4, 4, 4);
        ctx.fillRect(35, 3, 4, 4);
        ctx.fillStyle = '#fca5a5';
        ctx.fillRect(29, 4, 2, 2);
        ctx.fillRect(36, 3, 2, 2);
      });
    }
  }
}

function drawSunflowerCluster(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 16, ry + 26, 30, 5);
  // Subtle grassy foliage cushion at stem base
  ctx.fillStyle = '#204a10';
  ctx.fillRect(rx + 2, ry + 20, 28, 6);
  ctx.fillStyle = '#387518';
  ctx.fillRect(rx + 4, ry + 18, 24, 4);

  const blooms = [
    { dx: 4, dy: 7, h: 19 },
    { dx: 14, dy: 2, h: 24 },
    { dx: 24, dy: 9, h: 17 },
  ];
  for (const b of blooms) {
    ctx.fillStyle = '#1f5212';
    ctx.fillRect(rx + b.dx + 2, ry + b.dy + 8, 2, b.h - 8);
    ctx.fillStyle = '#489122';
    ctx.fillRect(rx + b.dx, ry + b.dy + 13, 2, 2);
    ctx.fillRect(rx + b.dx + 4, ry + b.dy + 15, 2, 2);
    // Rounded 16-bit golden sunflower bloom (no boxy square!)
    ctx.fillStyle = '#b45309';
    ctx.fillRect(rx + b.dx, ry + b.dy + 2, 8, 6);
    ctx.fillRect(rx + b.dx + 2, ry + b.dy, 4, 10);
    ctx.fillStyle = '#eab308';
    ctx.fillRect(rx + b.dx, ry + b.dy + 2, 8, 4);
    ctx.fillRect(rx + b.dx + 2, ry + b.dy, 4, 8);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(rx + b.dx + 2, ry + b.dy, 4, 2);
    ctx.fillStyle = '#451a03';
    ctx.fillRect(rx + b.dx + 2, ry + b.dy + 2, 4, 4);
  }
}

function drawLavenderRow(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Organic muted wild-herb / Provençal lavender verge clump (NOT a neon purple rectangle!)
  drawGroundContactShadow(ctx, rx + 18, ry + 17, 36, 5);
  const basePal = { deep: '#1e4218', mid: '#326324', sun: '#4d8234' };
  drawPixelFoliageCluster(ctx, rx + 10, ry + 12, 9, 4, basePal, 2);
  drawPixelFoliageCluster(ctx, rx + 24, ry + 12, 9, 4, basePal, 5);
  // Delicate feathery muted-lavender flower spikes rising gently out of sage foliage
  const spikes = [6, 10, 14, 20, 24, 28];
  for (let i = 0; i < spikes.length; i++) {
    const sx = rx + spikes[i];
    const sh = i % 2 === 0 ? 6 : 4;
    ctx.fillStyle = '#634f78';
    ctx.fillRect(sx, ry + 10 - sh, 2, sh);
    ctx.fillStyle = '#927ba8';
    ctx.fillRect(sx, ry + 8 - sh, 2, 4);
    if (i % 2 === 0) {
      ctx.fillStyle = '#c5b4d6';
      ctx.fillRect(sx, ry + 8 - sh, 2, 2);
    }
  }
}

function drawFrenchStoneWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  drawGroundContactShadow(ctx, rx + 22, ry + 16, 46, 5);
  // Weathered cream-limestone French dry-stone farm wall with beveled stone courses & moss
  ctx.fillStyle = '#4a4332';
  ctx.fillRect(rx, ry + 2, 44, 14);
  const courses = [
    { y: 3, stones: [[1, 10], [12, 12], [25, 9], [35, 8]] },
    { y: 8, stones: [[1, 8], [10, 11], [22, 12], [35, 8]] },
    { y: 12, stones: [[1, 12], [14, 9], [24, 10], [35, 8]] },
  ];
  for (const c of courses) {
    for (let i = 0; i < c.stones.length; i++) {
      const [sx, sw] = c.stones[i];
      ctx.fillStyle = i % 2 === 0 ? '#bdb092' : '#aba082';
      ctx.fillRect(rx + sx, ry + c.y, sw, 4);
      ctx.fillStyle = '#dfd5bc';
      ctx.fillRect(rx + sx, ry + c.y, Math.max(2, sw - 2), 2);
      ctx.fillStyle = '#756b54';
      ctx.fillRect(rx + sx + 1, ry + c.y + 3, sw - 1, 1);
    }
  }
  // Subtle mossy grass tufts growing along the weathered capstone
  ctx.fillStyle = '#3b6b18';
  ctx.fillRect(rx + 6, ry + 1, 6, 2);
  ctx.fillRect(rx + 28, ry + 1, 8, 2);
  ctx.fillStyle = '#5c9424';
  ctx.fillRect(rx + 8, ry + 1, 2, 2);
}

function drawFrenchPlaneTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Sculpted painterly Tour de France roadside plane tree (~46x64px) with organic rounded boughs!
  drawGroundContactShadow(ctx, rx + 23, ry + 62, 34, 6);

  // Tapered mottled plane-tree trunk (flaking grey-olive & warm cream bark, flared root base)
  ctx.fillStyle = '#3a342c';
  ctx.fillRect(rx + 18, ry + 56, 10, 6);
  ctx.fillRect(rx + 19, ry + 28, 8, 30);
  ctx.fillStyle = '#787166';
  ctx.fillRect(rx + 19, ry + 28, 5, 32);
  ctx.fillStyle = '#a8a293';
  ctx.fillRect(rx + 19, ry + 32, 3, 8);
  ctx.fillRect(rx + 21, ry + 44, 3, 10);
  ctx.fillStyle = '#5c554b';
  ctx.fillRect(rx + 24, ry + 30, 2, 28);
  // Visible upper branches reaching into the canopy
  ctx.fillStyle = '#474036';
  ctx.fillRect(rx + 14, ry + 26, 6, 2);
  ctx.fillRect(rx + 26, ry + 25, 6, 2);

  // Multi-lobe organic sunlit/shaded plane-tree canopy (upper-left sun, zero boxy rectangles!)
  const pal = { deep: '#174214', mid: '#2a691e', sun: '#4b942b', hi: '#7ec43f' };
  drawPixelFoliageCluster(ctx, rx + 12, ry + 22, 10, 8, pal, 2);
  drawPixelFoliageCluster(ctx, rx + 34, ry + 22, 10, 8, pal, 5);
  drawPixelFoliageCluster(ctx, rx + 23, ry + 18, 12, 10, pal, 8);
  drawPixelFoliageCluster(ctx, rx + 17, ry + 10, 10, 8, pal, 11);
  drawPixelFoliageCluster(ctx, rx + 29, ry + 11, 9, 7, pal, 14);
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
  upperVergeHeight: number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.68);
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

function drawDesertSandstoneBoulder(ctx: CanvasRenderingContext2D, x: number, y: number, variant: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Warm desert contact shadow matching Middle_east_d8b86704.png rocks
  ctx.fillStyle = 'rgba(77, 31, 31, 0.34)';
  ctx.fillRect(rx - 2, ry + 12, variant % 2 === 0 ? 30 : 24, 4);

  if (variant % 2 === 0) {
    // Larger stepped AlUla terracotta sandstone outcrop (~28x16px)
    ctx.fillStyle = '#381617';
    ctx.fillRect(rx, ry + 11, 26, 3);
    ctx.fillRect(rx + 2, ry + 3, 22, 9);
    ctx.fillRect(rx + 6, ry, 12, 5);
    // Deep canyon-red shadowed right face
    ctx.fillStyle = '#844033';
    ctx.fillRect(rx + 2, ry + 5, 22, 7);
    ctx.fillRect(rx + 7, ry + 1, 10, 6);
    // Warm terracotta mid facet
    ctx.fillStyle = '#ac543c';
    ctx.fillRect(rx + 2, ry + 5, 16, 6);
    ctx.fillRect(rx + 7, ry + 1, 8, 5);
    // Sunlit ochre left shoulder
    ctx.fillStyle = '#cb8047';
    ctx.fillRect(rx + 2, ry + 5, 10, 4);
    ctx.fillRect(rx + 7, ry + 1, 6, 3);
    // Crisp golden sandstone top highlight
    ctx.fillStyle = '#f1c17a';
    ctx.fillRect(rx + 7, ry + 1, 5, 2);
    ctx.fillRect(rx + 3, ry + 5, 4, 2);
  } else {
    // Twin weathered desert rocks (~22x14px)
    ctx.fillStyle = '#4d1f1f';
    ctx.fillRect(rx, ry + 10, 20, 3);
    ctx.fillStyle = '#844033';
    ctx.fillRect(rx + 1, ry + 5, 12, 6);
    ctx.fillRect(rx + 11, ry + 7, 8, 4);
    ctx.fillStyle = '#ac543c';
    ctx.fillRect(rx + 1, ry + 5, 8, 5);
    ctx.fillRect(rx + 12, ry + 7, 5, 3);
    ctx.fillStyle = '#e7a75f';
    ctx.fillRect(rx + 2, ry + 4, 6, 2);
    ctx.fillRect(rx + 12, ry + 6, 4, 2);
  }
}

function drawDesertScrubBush(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Small windblown sand mound + dark olive arid scrub matching mid.png bottom edge
  ctx.fillStyle = '#cb8047';
  ctx.fillRect(rx, ry + 8, 16, 3);
  ctx.fillStyle = '#f1c17a';
  ctx.fillRect(rx + 1, ry + 8, 7, 2);
  ctx.fillStyle = '#2f300e';
  ctx.fillRect(rx + 2, ry + 6, 12, 3);
  ctx.fillStyle = '#3a461a';
  ctx.fillRect(rx + 3, ry + 3, 10, 4);
  ctx.fillRect(rx + 1, ry + 4, 3, 3);
  ctx.fillStyle = '#5a6c27';
  ctx.fillRect(rx + 3, ry + 2, 4, 3);
  ctx.fillRect(rx + 8, ry + 1, 3, 3);
  ctx.fillStyle = '#7c8e35';
  ctx.fillRect(rx + 3, ry + 2, 2, 2);
  ctx.fillRect(rx + 8, ry + 1, 2, 2);
}

function drawDesertSandstoneWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Low Arabian desert sandstone highway barrier with windblown sand drift at base (~42x14px)
  ctx.fillStyle = 'rgba(77, 31, 31, 0.28)';
  ctx.fillRect(rx - 1, ry + 12, 44, 3);
  ctx.fillStyle = '#4d1f1f';
  ctx.fillRect(rx, ry + 2, 42, 11);
  // Layered warm sandstone blocks
  const blocks = [
    [1, 13],
    [15, 12],
    [28, 13],
  ];
  for (let i = 0; i < blocks.length; i++) {
    const [bx, bw] = blocks[i];
    ctx.fillStyle = i % 2 === 0 ? '#ac543c' : '#9c4c38';
    ctx.fillRect(rx + bx, ry + 3, bw, 9);
    ctx.fillStyle = '#cb8047';
    ctx.fillRect(rx + bx, ry + 3, bw, 4);
    ctx.fillStyle = '#e7a75f';
    ctx.fillRect(rx + bx, ry + 3, Math.max(4, bw - 3), 2);
    ctx.fillStyle = '#6b2f27';
    ctx.fillRect(rx + bx, ry + 10, bw, 2);
  }
  // Windblown golden sand drifted against the base
  ctx.fillStyle = '#e7a75f';
  ctx.fillRect(rx + 4, ry + 11, 14, 2);
  ctx.fillRect(rx + 26, ry + 11, 12, 2);
}

function drawDesertDatePalm(ctx: CanvasRenderingContext2D, x: number, y: number) {
  const rx = Math.round(x);
  const ry = Math.round(y);
  // Sculpted 16-bit Arabian oasis date palm (~42x62px)
  ctx.fillStyle = 'rgba(77, 31, 31, 0.34)';
  ctx.fillRect(rx + 10, ry + 58, 22, 4);

  // Gently curving segmented palm trunk (dark outline + terracotta-ochre rings)
  const segs: Array<[number, number, number]> = [
    [17, 52, 7],
    [18, 46, 6],
    [19, 40, 6],
    [20, 34, 5],
    [21, 28, 5],
    [21, 22, 5],
  ];
  for (const [sx, sy, sw] of segs) {
    ctx.fillStyle = '#4d1f1f';
    ctx.fillRect(rx + sx - 1, ry + sy, sw + 2, 6);
    ctx.fillStyle = '#844033';
    ctx.fillRect(rx + sx, ry + sy, sw, 6);
    ctx.fillStyle = '#b67242';
    ctx.fillRect(rx + sx, ry + sy, Math.max(2, sw - 2), 4);
    ctx.fillStyle = '#d89a5b';
    ctx.fillRect(rx + sx, ry + sy, 2, 2);
  }

  // Hanging golden Arabian date bunches beneath crown
  ctx.fillStyle = '#cb8047';
  ctx.fillRect(rx + 18, ry + 22, 4, 5);
  ctx.fillRect(rx + 25, ry + 22, 4, 5);
  ctx.fillStyle = '#f1c17a';
  ctx.fillRect(rx + 18, ry + 22, 2, 3);
  ctx.fillRect(rx + 25, ry + 22, 2, 3);

  // Iconic sweeping arched 16-bit Arabian date palm fronds (6 distinct fanning feathered leaves!)
  // Left drooping lower frond
  ctx.fillStyle = '#2f300e';
  ctx.fillRect(rx + 10, ry + 18, 12, 3);
  ctx.fillRect(rx + 4, ry + 20, 8, 3);
  ctx.fillRect(rx + 1, ry + 23, 5, 4);
  ctx.fillStyle = '#5a6c27';
  ctx.fillRect(rx + 10, ry + 17, 11, 2);
  ctx.fillRect(rx + 4, ry + 19, 7, 2);
  ctx.fillRect(rx + 2, ry + 22, 3, 2);

  // Right drooping lower frond
  ctx.fillStyle = '#2f300e';
  ctx.fillRect(rx + 25, ry + 18, 12, 3);
  ctx.fillRect(rx + 35, ry + 20, 8, 3);
  ctx.fillRect(rx + 41, ry + 23, 5, 4);
  ctx.fillStyle = '#3a461a';
  ctx.fillRect(rx + 26, ry + 17, 11, 2);
  ctx.fillRect(rx + 36, ry + 19, 7, 2);
  ctx.fillRect(rx + 42, ry + 22, 3, 2);

  // Wide sweeping mid-left frond
  ctx.fillStyle = '#3a461a';
  ctx.fillRect(rx + 9, ry + 13, 14, 3);
  ctx.fillRect(rx + 3, ry + 15, 8, 3);
  ctx.fillRect(rx, ry + 18, 4, 3);
  ctx.fillStyle = '#7c8e35';
  ctx.fillRect(rx + 10, ry + 12, 12, 2);
  ctx.fillRect(rx + 4, ry + 14, 7, 2);

  // Wide sweeping mid-right frond
  ctx.fillStyle = '#3a461a';
  ctx.fillRect(rx + 24, ry + 13, 14, 3);
  ctx.fillRect(rx + 36, ry + 15, 8, 3);
  ctx.fillRect(rx + 43, ry + 18, 4, 3);
  ctx.fillStyle = '#5a6c27';
  ctx.fillRect(rx + 25, ry + 12, 12, 2);
  ctx.fillRect(rx + 36, ry + 14, 7, 2);

  // Tall arcing crown fronds (upper-left & upper-right)
  ctx.fillStyle = '#3a461a';
  ctx.fillRect(rx + 15, ry + 8, 9, 4);
  ctx.fillRect(rx + 9, ry + 7, 8, 3);
  ctx.fillRect(rx + 6, ry + 9, 5, 3);
  ctx.fillRect(rx + 24, ry + 8, 9, 4);
  ctx.fillRect(rx + 31, ry + 7, 8, 3);
  ctx.fillRect(rx + 36, ry + 9, 5, 3);
  // Sunlit olive highlights along upper frond spines
  ctx.fillStyle = '#7c8e35';
  ctx.fillRect(rx + 10, ry + 6, 12, 2);
  ctx.fillRect(rx + 24, ry + 6, 10, 2);
  ctx.fillRect(rx + 19, ry + 10, 9, 3);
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
  upperVergeHeight: number
) {
  // Generous desert spacing (16m) so the monumental sandstone mesas of mid.png stay open & readable
  const spacingMeters = 16;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 80) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 80) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -54 || screenX > width + 54) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeAnchorY = roadTopY - Math.round(upperVergeHeight * 0.66);
    const slope = (getRoadCenterY(realD + 40 / pixelsPerMeter) - yCenter) / 40;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Sun-bleached desert highway km post with emerald/gold stripe
    if (seed % 2 === 0) {
      drawRoadsideKmPost(ctx, screenX, roadTopY, seed % 4 === 0 ? '#16a34a' : '#d97706', true);
    }

    const slot = seed % 6;
    if (slot === 0) {
      drawDesertDatePalm(ctx, screenX + 8, vergeAnchorY - 58);
      drawDesertScrubBush(ctx, screenX + 38, vergeAnchorY - 4);
    } else if (slot === 1 || slot === 4) {
      drawShearedAtSlope(ctx, screenX + 10, roadTopY - 22, slope, () => {
        drawDesertSandstoneBoulder(ctx, 0, 0, seed);
      });
    } else if (slot === 2) {
      drawShearedAtSlope(ctx, screenX + 6, roadTopY - 20, slope, () => {
        drawDesertSandstoneWall(ctx, 0, 0);
      });
    } else if (slot === 3) {
      drawShearedAtSlope(ctx, screenX + 12, roadTopY - 18, slope, () => {
        drawDesertScrubBush(ctx, 0, 0);
        drawDesertSandstoneBoulder(ctx, 20, -2, seed + 1);
      });
    } else {
      // Sparse open desert gap with just a low scrub cluster so the dunes breathe
      drawShearedAtSlope(ctx, screenX + 14, roadTopY - 18, slope, () => {
        drawDesertScrubBush(ctx, 0, 0);
      });
    }
  }
}

function drawSinglePixelFan(
  ctx: CanvasRenderingContext2D,
  x: number,
  roadTopY: number,
  specSeed: number,
  theme: RouteTheme,
  withFlag: boolean,
  wavePhase: number
) {
  const rx = Math.round(x);
  const footY = Math.round(roadTopY - 6);

  // Ground contact shadow right under boots so spectator is firmly planted in the verge
  drawGroundContactShadow(ctx, rx + 5, footY, 13, 4);

  const shirtPalettes = [
    { main: '#dc2626', hi: '#f87171', sh: '#991b1b' },
    { main: '#2563eb', hi: '#60a5fa', sh: '#1e3a8a' },
    { main: '#16a34a', hi: '#4ade80', sh: '#14532d' },
    { main: '#eab308', hi: '#fef08a', sh: '#a16207' },
    { main: '#f8fafc', hi: '#ffffff', sh: '#cbd5e1' },
  ];
  const shirt = shirtPalettes[specSeed % shirtPalettes.length];
  const skin = specSeed % 4 === 0 ? '#f1c29b' : '#fed7aa';
  const hair = specSeed % 3 === 0 ? '#1e293b' : specSeed % 3 === 1 ? '#78350f' : '#d97706';

  // Boots & shaded trousers
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(rx + 1, footY - 2, 3, 2);
  ctx.fillRect(rx + 6, footY - 2, 3, 2);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(rx + 1, footY - 8, 3, 6);
  ctx.fillRect(rx + 6, footY - 8, 3, 6);
  ctx.fillStyle = '#334155';
  ctx.fillRect(rx + 1, footY - 8, 1, 5);
  ctx.fillRect(rx + 6, footY - 8, 1, 5);

  // Shaded torso/jersey with dark pixel outline
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(rx - 1, footY - 18, 12, 11);
  ctx.fillStyle = shirt.main;
  ctx.fillRect(rx, footY - 17, 10, 9);
  ctx.fillStyle = shirt.hi;
  ctx.fillRect(rx + 1, footY - 17, 4, 8);
  ctx.fillStyle = shirt.sh;
  ctx.fillRect(rx + 7, footY - 17, 3, 9);

  // Head & hair / cycling cap
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(rx + 1, footY - 25, 8, 8);
  ctx.fillStyle = skin;
  ctx.fillRect(rx + 2, footY - 24, 6, 6);
  ctx.fillStyle = hair;
  ctx.fillRect(rx + 2, footY - 25, 6, 2);

  // Thematic headwear
  if (theme === 'alpine' || theme === 'france') {
    ctx.fillStyle = theme === 'france' && specSeed % 2 === 0 ? '#facc15' : '#ffffff';
    ctx.fillRect(rx + 1, footY - 26, 8, 3);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(rx + 3, footY - 25, 2, 2);
  } else if (theme === 'coastal') {
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(rx + 3, footY - 22, 4, 2);
  } else if (theme === 'middleeast') {
    if (specSeed % 2 === 0) {
      // Traditional white & red desert sun headscarf (ghutra/keffiyeh) with dark agal band
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(rx + 1, footY - 26, 8, 5);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(rx + 2, footY - 25, 2, 1);
      ctx.fillRect(rx + 6, footY - 25, 2, 1);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rx + 1, footY - 26, 8, 1);
    } else {
      // Sun cap & shades
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(rx + 1, footY - 26, 8, 2);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rx + 3, footY - 22, 4, 2);
    }
  }

  // Cheering arm (bobbing subtly with wavePhase)
  const armLift = wavePhase ? 1 : 0;
  ctx.fillStyle = skin;
  ctx.fillRect(rx - 2, footY - 21 - armLift, 3, 6);
  if (!withFlag) {
    // Second raised cheering arm for non-flag spectator in a fan pair
    ctx.fillRect(rx + 9, footY - 22 + armLift, 3, 6);
    return;
  }

  // Flagpole + fluttering 16-bit flag
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(rx - 4, footY - 31 - armLift, 2, 15);
  const fy = footY - 31 - armLift;
  const ripple = wavePhase ? 1 : 0;

  if (theme === 'roubaix') {
    ctx.fillStyle = '#facc15';
    ctx.fillRect(rx - 13, fy, 9, 6);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(rx - 10, fy + 2, 3, 3);
  } else if (theme === 'kyushu') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 13, fy, 9, 6);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(rx - 10, fy + 1, 3, 4);
  } else if (theme === 'gyeongnam') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 13, fy, 9, 6);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(rx - 10, fy + 1, 3, 2);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(rx - 10, fy + 3, 3, 2);
  } else if (theme === 'croatia') {
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(rx - 13, fy, 9, 2);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 13, fy + 2, 9, 2);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(rx - 13, fy + 4, 9, 2);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(rx - 10, fy + 1, 3, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 9, fy + 2, 1, 1);
  } else if (theme === 'poyang') {
    ctx.fillStyle = '#de2910';
    ctx.fillRect(rx - 13, fy, 9, 6);
    ctx.fillStyle = '#ffde00';
    ctx.fillRect(rx - 12, fy + 1, 2, 2);
    ctx.fillRect(rx - 9, fy + 1, 1, 1);
    ctx.fillRect(rx - 9, fy + 3, 1, 1);
  } else if (theme === 'poland') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(rx - 13, fy + ripple, 4, 3);
    ctx.fillRect(rx - 9, fy, 5, 3);
    ctx.fillStyle = '#dc143c';
    ctx.fillRect(rx - 13, fy + 3 + ripple, 4, 3);
    ctx.fillRect(rx - 9, fy + 3, 5, 3);
  } else if (theme === 'france') {
    if (specSeed % 3 === 0) {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(rx - 13, fy + ripple, 4, 6);
      ctx.fillRect(rx - 9, fy, 5, 6);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rx - 10, fy + 2, 3, 2);
    } else {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(rx - 13, fy + ripple, 3, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 10, fy, 3, 6);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(rx - 7, fy, 3, 6);
    }
  } else if (theme === 'middleeast') {
    if (specSeed % 3 === 0) {
      // UAE flag motif (vertical red bar + green/white/black stripes)
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(rx - 13, fy + ripple, 3, 6);
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(rx - 10, fy, 6, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 10, fy + 2, 6, 2);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(rx - 10, fy + 4, 6, 2);
    } else if (specSeed % 3 === 1) {
      // Saudi green banner with crisp white emblem line
      ctx.fillStyle = '#15803d';
      ctx.fillRect(rx - 13, fy + ripple, 4, 6);
      ctx.fillRect(rx - 9, fy, 5, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 11, fy + 2, 5, 2);
    } else {
      // Oman red/white/green motif
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(rx - 13, fy + ripple, 3, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(rx - 10, fy, 6, 2);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(rx - 10, fy + 2, 6, 2);
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(rx - 10, fy + 4, 6, 2);
    }
  } else {
    ctx.fillStyle = specSeed % 2 === 0 ? '#facc15' : '#ef4444';
    ctx.fillRect(rx - 13, fy + ripple, 4, 6);
    ctx.fillRect(rx - 9, fy, 5, 6);
  }
}

function drawSpectatorsOnVerge(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  theme: RouteTheme,
  finishDistance: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
  const spacingMeters = 18;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;
  const animBeat = Math.floor(sceneryDistance * 0.45) % 2;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = Math.round(cameraX + (d - sceneryDistance) * pixelsPerMeter);
    if (screenX < -36 || screenX > width + 36) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const specSeed = Math.abs(Math.round(d / spacingMeters));
    const wavePhase = (animBeat + specSeed) % 2;

    drawSinglePixelFan(ctx, screenX, roadTopY, specSeed, theme, true, wavePhase);

    // Occasional cheering companion standing right beside the flag-waver for organic roadside crowds
    if (specSeed % 2 === 0) {
      drawSinglePixelFan(ctx, screenX + 14, roadTopY - 2, specSeed + 3, theme, false, 1 - wavePhase);
    }
  }

  // Crowd barriers in final 250m before finish line
  if (finishDistance > 500) {
    const barrierStart = finishDistance - 250;
    const barrierEnd = finishDistance + 80;
    const bStartScreenX = computeBannerScreenX(
      barrierStart,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      sceneryScrollMultiplier
    );
    const bEndScreenX = computeBannerScreenX(
      barrierEnd,
      cameraDistance,
      cameraX,
      pixelsPerMeter,
      sceneryScrollMultiplier
    );

    if (bEndScreenX > -40 && bStartScreenX < width + 40) {
      const effectiveScroll = Math.max(0.25, sceneryScrollMultiplier);
      const barrierSpacingMeters = 8 / effectiveScroll;
      const visibleMinD = cameraDistance - (cameraX + 40) / (pixelsPerMeter * effectiveScroll);
      const visibleMaxD = cameraDistance + (width - cameraX + 40) / (pixelsPerMeter * effectiveScroll);
      const stepsFromStart = Math.max(0, Math.floor((visibleMinD - barrierStart) / barrierSpacingMeters));
      const loopStart = barrierStart + stepsFromStart * barrierSpacingMeters;
      const loopEnd = Math.min(barrierEnd, visibleMaxD);
      for (let d = loopStart; d <= loopEnd; d += barrierSpacingMeters) {
        const sx = computeBannerScreenX(
          d,
          cameraDistance,
          cameraX,
          pixelsPerMeter,
          sceneryScrollMultiplier
        );
        const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
        const cy = getRoadCenterY(realD);
        const ty = cy - roadThickness / 2;
        // Metal barrier rail
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(sx, ty - 14, 8, 2);
        ctx.fillRect(sx + 3, ty - 14, 2, 14);
        // Tour sponsor banner hanging on barrier
        const colorIdx = Math.floor(Math.round((d - barrierStart) / barrierSpacingMeters) / 2);
        ctx.fillStyle = Math.abs(colorIdx) % 2 === 0 ? '#f59e0b' : '#dc2626';
        ctx.fillRect(sx, ty - 12, 8, 8);
      }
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
  alpha = 1
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const spacingMeters = 80;
  const startDist = Math.floor((sceneryDistance - cameraX / pixelsPerMeter) / spacingMeters) * spacingMeters;

  for (let d = startDist; d <= sceneryDistance + 600; d += spacingMeters) {
    const chalkX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (chalkX < -100 || chalkX > 1600) continue;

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
    } else if (theme === 'middleeast') {
      const chalkMessages = [
        'YALLA! 🏜️',
        'ALULA TOUR ⚡',
        'UAE TOUR 🚴',
        'TOUR OF OMAN 🏔️',
        'JEBEL HAFEET! ⚡',
        'GREEN MOUNTAIN ⛰️',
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
  zoom: number,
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
          zoom,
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
          zoom,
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
        zoom,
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
        zoom,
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
    zoom,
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
  zoom: number,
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
  zoom: number,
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
  zoom: number,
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
  height: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  zoom: number,
  roadThickness: number,
  getRoadCenterY: (dist: number) => number,
  rider: RiderState,
  isSelected: boolean
) {
  // Screen X position relative to camera
  const screenX = cameraX + (rider.distance - cameraDistance) * pixelsPerMeter;

  // Don't draw off-screen
  if (screenX < -100 || screenX > width + 100) return;

  const yCenter = getRoadCenterY(rider.distance);
  const laneY = yCenter + rider.laneOffset * (roadThickness * 0.28);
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
  const wheelRadius = 8;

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
    const badgeW = Math.max(34, textW + 8);
    const badgeH = 11;
    const badgeY = headY - 31;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = rider.isPlayer ? '#f59e0b' : '#38bdf8';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    ctx.fillStyle = rider.isPlayer ? '#fde047' : '#e0f2fe';
    ctx.textAlign = 'center';
    ctx.fillText(displayName, 0, badgeY + 8);

    // Paceline turn status for player
    if (rider.pacelinePhase === 'pulling') {
      ctx.fillStyle = '#ea580c';
      ctx.fillRect(-22, headY - 43, 44, 9);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 7px monospace';
      ctx.fillText('🔥 PULLING', 0, headY - 36);
    } else if (rider.pacelinePhase === 'rotating-off') {
      ctx.fillStyle = '#7c2d12';
      ctx.fillRect(-24, headY - 43, 48, 9);
      ctx.fillStyle = '#fef08a';
      ctx.font = 'bold 7px monospace';
      ctx.fillText('↩️ ROTATING', 0, headY - 36);
    }
  } else {
    // Competitor Pro Rider Last Name Tag
    ctx.font = 'bold 7.5px monospace';
    const textW = ctx.measureText(lastName).width;
    const badgeW = Math.max(26, textW + 6);
    const badgeH = 10;
    const badgeY = headY - 21;
    nameCardRect = { x: -badgeW / 2, y: badgeY, width: badgeW, height: badgeH };

    const isSquadMate = Boolean(rider.isUserTeam);
    ctx.fillStyle = isSquadMate ? 'rgba(12, 74, 110, 0.88)' : 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);
    ctx.strokeStyle = isSquadMate ? '#38bdf8' : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = isSquadMate ? 1.2 : 1;
    ctx.strokeRect(nameCardRect.x, nameCardRect.y, nameCardRect.width, nameCardRect.height);

    ctx.fillStyle = isSquadMate ? '#e0f2fe' : '#f8fafc';
    ctx.textAlign = 'center';
    ctx.fillText(lastName, 0, badgeY + 7.5);

    // Paceline indicator tag for AI riders (positioned above name badge)
    if (rider.pacelinePhase === 'pulling') {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(-14, headY - 31, 28, 8);
      ctx.fillStyle = '#1e293b';
      ctx.font = 'bold 6px monospace';
      ctx.fillText('PULL', 0, headY - 25);
    } else if (rider.pacelinePhase === 'rotating-off') {
      ctx.fillStyle = '#ea580c';
      ctx.fillRect(-16, headY - 31, 32, 8);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 6px monospace';
      ctx.fillText('ROTATE', 0, headY - 25);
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
