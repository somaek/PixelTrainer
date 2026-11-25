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
} from './track.ts';
import { resolveCourseFeedStations } from './nutrition.ts';
import { resolveRouteBanners, KOM_CATEGORY_LABELS } from './stageRace.ts';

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
  targetH: number
): HTMLCanvasElement | HTMLImageElement {
  if (typeof document === 'undefined') return img;
  if (img.naturalWidth === targetW && img.naturalHeight === targetH) {
    return img;
  }
  const key = `${img.src}_${targetW}_${targetH}`;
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
      offCtx.imageSmoothingEnabled = true;
      offCtx.imageSmoothingQuality = 'medium';
      offCtx.drawImage(img, 0, 0, targetW, targetH);
      parallaxScaledCache.set(key, {
        canvas: offscreen,
        width: targetW,
        height: targetH,
      });
      if (parallaxScaledCache.size > 32) {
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
  cameraDistance: number,
  speedMultiplier: number,
  anchorBottomRatio: number,
  referenceLayerHeight: number = 220
) {
  // If the image was created at high-resolution (e.g. > 350px tall, like 3168x1000 or 4k pixel canvases),
  // scale it down proportionally to match the target reference layer height (220 for mid, 260 for far at 540p)
  // so it fits the intended vertical horizon band rather than clipping off-screen.
  const isHighRes = img.naturalHeight > 350;
  const viewportScale = Math.max(0.65, height / 540);
  const baseScale = isHighRes ? referenceLayerHeight / img.naturalHeight : 1.0;
  const effectiveScale = baseScale * viewportScale;

  const drawW = Math.max(1, Math.round(img.naturalWidth * effectiveScale));
  const drawH = Math.max(1, Math.round(img.naturalHeight * effectiveScale));
  const drawY = Math.round(height * anchorBottomRatio) - drawH;
  const scrollX = ((cameraDistance * speedMultiplier * viewportScale) % drawW + drawW) % drawW;
  const startX = Math.floor(-scrollX);

  const tileSource = isHighRes ? getOrCreateScaledParallaxCanvas(img, drawW, drawH) : img;

  ctx.save();
  ctx.imageSmoothingEnabled = false; // Fast 1:1 blit from cached canvas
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

export function resetSmoothedElevation(initialEle = 0) {
  smoothedCameraElevation = initialEle;
  smoothedTiltAngle = 0;
  lastTiltTimestamp = 0;
}

export function resetSmoothedTilt(initialAngle = 0) {
  smoothedTiltAngle = initialAngle;
  smoothedCameraElevation = 0;
  lastTiltTimestamp = 0;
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
  const zoom = Math.max(0.45, Math.min(2.2, renderCtx.zoom ?? 1.0));
  const finishDistance = renderCtx.finishLineDistance ?? TRACK_TOTAL_DISTANCE_METERS;
  const scrollMultiplier = renderCtx.sceneryScrollMultiplier ?? SCENERY_SCROLL_MULTIPLIER;
  const sceneryDistance = computeSceneryScrollDistance(cameraDistance, scrollMultiplier);

  // Clear canvas
  ctx.save();
  ctx.imageSmoothingEnabled = false;

  const activeRoute = getActiveRoute();
  const sceneBlend = resolveSceneBlend(cameraDistance, activeRoute);

  // 1. Sky & Atmosphere (Fixed level horizon, gradual crossfade)
  drawPixelSky(ctx, width, height, sceneBlend);

  // 2. Parallax Mountain Peaks / Hills (Fixed level horizon, gradual crossfade)
  drawParallaxMountains(ctx, width, height, sceneryDistance, sceneBlend);

  // 3. Rolling Foothills & Meadows (Fixed level horizon, gradual crossfade)
  drawParallaxFoothills(ctx, width, height, sceneryDistance, sceneBlend);

  // 3a. Croatia horizon base fill below mid.png (prevents sky-blue gaps behind verge on steep descents)
  if (sceneBlend.fromTheme === 'croatia' || sceneBlend.toTheme === 'croatia') {
    const croatiaAlpha =
      sceneBlend.fromTheme === 'croatia' && sceneBlend.toTheme === 'croatia'
        ? 1
        : sceneBlend.fromTheme === 'croatia'
        ? 1 - sceneBlend.blendT
        : sceneBlend.blendT;
    if (croatiaAlpha > 0.01) {
      const horizonY = Math.round(height * 0.66) - 2;
      ctx.save();
      ctx.globalAlpha = croatiaAlpha;
      ctx.fillStyle = '#a49540';
      ctx.fillRect(0, horizonY, width, height - horizonY);
      ctx.restore();
    }
  }

  // 3b. Near-roadside parallax layer (optional near.png asset)
  drawParallaxNearRoad(ctx, width, height, sceneryDistance, sceneBlend);

  // Camera horizontal mapping: cameraDistance is centered at cameraX
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24 * zoom;
  const baseRoadY = height * 0.62;
  const roadThickness = Math.round(52 * Math.max(0.72, Math.min(1.30, zoom)));

  // Continuous elevation at camera rider position: perfectly stable camera tracking with zero lag jitter
  const cameraElevation = getElevationAtDistance(cameraDistance);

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

  // 4. Undulating Full Course Road Surface, Embankment, Spectators, and Curbs
  drawUndulatingRoad(
    ctx,
    width,
    height,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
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
  return ['#60a5fa', '#93c5fd', '#dbeafe'];
}

function drawSkyPropsForTheme(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  theme: RouteTheme,
  alpha: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  // Pixel Sun / Atmospheric Light
  if (theme === 'strade') {
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(width * 0.78, height * 0.16, 42, 42);
    ctx.fillStyle = '#fef9c3';
    ctx.fillRect(width * 0.78 + 5, height * 0.16 + 5, 32, 32);
  } else if (theme === 'roubaix') {
    ctx.fillStyle = 'rgba(241, 245, 249, 0.45)';
    ctx.fillRect(width * 0.75, height * 0.10, 32, 32);
  } else if (theme === 'kyushu') {
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(width * 0.80, height * 0.11, 40, 40);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(width * 0.80 + 5, height * 0.11 + 5, 30, 30);
  } else if (theme === 'gyeongnam') {
    // Radiant South Sea coastal sun
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(width * 0.82, height * 0.08, 38, 38);
    ctx.fillStyle = '#fef9c3';
    ctx.fillRect(width * 0.82 + 5, height * 0.08 + 5, 28, 28);
  } else if (theme === 'croatia') {
    // Bright Adriatic summer sun in open sky
    ctx.fillStyle = '#fde047';
    ctx.fillRect(width * 0.66, height * 0.10, 38, 38);
    ctx.fillStyle = '#fef9c3';
    ctx.fillRect(width * 0.66 + 5, height * 0.10 + 5, 28, 28);
  } else {
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(width * 0.82, height * 0.08, 36, 36);
    ctx.fillStyle = '#fef9c3';
    ctx.fillRect(width * 0.82 + 4, height * 0.08 + 4, 28, 28);
  }

  // Pixel Clouds / Sea birds / Falling autumn leaves
  if (theme === 'coastal') {
    drawPixelSeagull(ctx, (width * 0.22) % width, height * 0.12);
    drawPixelSeagull(ctx, (width * 0.38) % width, height * 0.09);
    drawPixelSeagull(ctx, (width * 0.70) % width, height * 0.15);
    drawPixelCloud(ctx, (width * 0.55) % width, height * 0.18, 0.9);
  } else if (theme === 'roubaix') {
    drawPixelDarkCloud(ctx, (width * 0.10) % width, height * 0.12, 1.4);
    drawPixelDarkCloud(ctx, (width * 0.45) % width, height * 0.16, 1.1);
    drawPixelDarkCloud(ctx, (width * 0.78) % width, height * 0.08, 1.3);
  } else if (theme === 'kyushu') {
    drawPixelCloud(ctx, (width * 0.16) % width, height * 0.11, 1.15);
    drawPixelCloud(ctx, (width * 0.52) % width, height * 0.17, 0.85);
    const leafPositions = [
      [0.12, 0.22, '#ef4444'],
      [0.24, 0.15, '#f97316'],
      [0.37, 0.25, '#facc15'],
      [0.48, 0.13, '#dc2626'],
      [0.64, 0.24, '#f97316'],
      [0.73, 0.19, '#facc15'],
      [0.89, 0.26, '#ef4444'],
    ] as const;
    for (const [fx, fy, color] of leafPositions) {
      ctx.fillStyle = color;
      ctx.fillRect(width * fx, height * fy, 4, 3);
      ctx.fillRect(width * fx + 2, height * fy + 2, 3, 2);
    }
  } else if (theme === 'gyeongnam') {
    drawPixelCloud(ctx, (width * 0.14) % width, height * 0.10, 1.25);
    drawPixelCloud(ctx, (width * 0.48) % width, height * 0.15, 0.95);
    drawPixelCloud(ctx, (width * 0.86) % width, height * 0.07, 1.1);
    drawPixelSeagull(ctx, (width * 0.28) % width, height * 0.12);
    drawPixelSeagull(ctx, (width * 0.32) % width, height * 0.10);
    drawPixelSeagull(ctx, (width * 0.68) % width, height * 0.16);
  } else if (theme === 'croatia') {
    drawPixelCloud(ctx, (width * 0.12) % width, height * 0.10, 1.2);
    drawPixelCloud(ctx, (width * 0.46) % width, height * 0.15, 0.95);
    drawPixelCloud(ctx, (width * 0.74) % width, height * 0.09, 0.85);
    drawPixelSeagull(ctx, (width * 0.26) % width, height * 0.13);
    drawPixelSeagull(ctx, (width * 0.61) % width, height * 0.11);
  } else {
    drawPixelCloud(ctx, (width * 0.15) % width, height * 0.12, 1.2);
    drawPixelCloud(ctx, (width * 0.55) % width, height * 0.18, 0.9);
  }

  ctx.restore();
}

function drawPixelSky(ctx: CanvasRenderingContext2D, width: number, height: number, blend: SceneBlendState) {
  const stopsFrom = getSkyStops(blend.fromTheme);
  const stopsTo = getSkyStops(blend.toTheme);

  const skyGrad = ctx.createLinearGradient(0, 0, 0, height);
  skyGrad.addColorStop(0, lerpHexColor(stopsFrom[0], stopsTo[0], blend.blendT));
  skyGrad.addColorStop(0.55, lerpHexColor(stopsFrom[1], stopsTo[1], blend.blendT));
  skyGrad.addColorStop(1, lerpHexColor(stopsFrom[2], stopsTo[2], blend.blendT));

  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, width, height);

  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawSkyPropsForTheme(ctx, width, height, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawSkyPropsForTheme(ctx, width, height, blend.toTheme, 1);
  } else {
    drawSkyPropsForTheme(ctx, width, height, blend.fromTheme, 1 - blend.blendT);
    drawSkyPropsForTheme(ctx, width, height, blend.toTheme, blend.blendT);
  }
}

function drawPixelSeagull(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.fillStyle = '#ffffff';
  // V-shaped bird wings
  ctx.fillRect(x, y + 2, 2, 2);
  ctx.fillRect(x + 2, y, 2, 2);
  ctx.fillRect(x + 4, y + 2, 2, 2);
  ctx.fillRect(x + 6, y, 2, 2);
  ctx.fillRect(x + 8, y + 2, 2, 2);
}

function drawPixelDarkCloud(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1) {
  ctx.fillStyle = '#475569';
  const s = Math.round(12 * scale);
  ctx.fillRect(x, y + s, s * 4, s);
  ctx.fillRect(x + s, y, s * 2, s);
  ctx.fillRect(x - s, y + s * 1.5, s * 6, s);
  ctx.fillStyle = '#334155';
  ctx.fillRect(x, y + s * 1.8, s * 4, s * 0.6);
}

function drawPixelCloud(ctx: CanvasRenderingContext2D, x: number, y: number, scale = 1) {
  ctx.fillStyle = '#ffffff';
  const s = Math.round(12 * scale);
  // Tiered pixel cloud blocks
  ctx.fillRect(x, y + s, s * 4, s);
  ctx.fillRect(x + s, y, s * 2, s);
  ctx.fillRect(x - s, y + s * 1.5, s * 6, s);
}

function drawParallaxMountainsLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  theme: RouteTheme,
  alpha: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  const farImg = themeParallaxImages[theme]?.far;
  if (isImageReady(farImg)) {
    const farSpeed =
      theme === 'roubaix' || theme === 'gyeongnam'
        ? 0.08
        : theme === 'kyushu' || theme === 'croatia'
        ? 0.09
        : 0.10;
    drawTiledParallaxImage(ctx, farImg, width, height, cameraDistance, farSpeed, 0.56, 260);
    ctx.restore();
    return;
  }

  const baseY = height * 0.42;

  if (theme === 'roubaix') {
    const parallaxX = ((cameraDistance * 0.08) % 360 + 360) % 360;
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
    const parallaxX = ((cameraDistance * 0.10) % 280 + 280) % 280;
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
    const parallaxX = ((cameraDistance * 0.10) % 320 + 320) % 320;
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
    const parallaxX = ((cameraDistance * 0.09) % 360 + 360) % 360;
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
      const scrollX = ((cameraDistance * 0.08) % targetW + targetW) % targetW;
      const drawY = baseY - targetH * 0.60;

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      for (let x = -targetW; x < width + targetW; x += targetW) {
        ctx.drawImage(gyeongnamBgImage, x - scrollX, drawY, targetW, targetH);
      }
      ctx.restore();
    } else {
      // Procedural pixel art panorama faithful to Geoje & Gyeongnam South Sea coast
      const parallaxX = ((cameraDistance * 0.08) % 400 + 400) % 400;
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
    const parallaxX = ((cameraDistance * 0.09) % 360 + 360) % 360;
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

  const parallaxX = ((cameraDistance * 0.10) % 360 + 360) % 360;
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
  blend: SceneBlendState
) {
  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawParallaxMountainsLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawParallaxMountainsLayer(ctx, width, height, cameraDistance, blend.toTheme, 1);
  } else {
    drawParallaxMountainsLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1 - blend.blendT);
    drawParallaxMountainsLayer(ctx, width, height, cameraDistance, blend.toTheme, blend.blendT);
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
  theme: RouteTheme,
  alpha: number
) {
  if (alpha <= 0.01) return;
  const nearImg = themeParallaxImages[theme]?.near;
  if (!isImageReady(nearImg)) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  drawTiledParallaxImage(ctx, nearImg, width, height, cameraDistance, 0.72, 0.70, 180);
  ctx.restore();
}

function drawParallaxNearRoad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  blend: SceneBlendState
) {
  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawParallaxNearRoadLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawParallaxNearRoadLayer(ctx, width, height, cameraDistance, blend.toTheme, 1);
  } else {
    drawParallaxNearRoadLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1 - blend.blendT);
    drawParallaxNearRoadLayer(ctx, width, height, cameraDistance, blend.toTheme, blend.blendT);
  }
}

function drawParallaxFoothillsLayer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraDistance: number,
  theme: RouteTheme,
  alpha: number
) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;

  const midImg = themeParallaxImages[theme]?.mid;
  if (isImageReady(midImg)) {
    drawTiledParallaxImage(ctx, midImg, width, height, cameraDistance, 0.34, 0.66);
    ctx.restore();
    return;
  }

  const parallaxX = ((cameraDistance * 0.34) % 240 + 240) % 240;
  const baseY = height * 0.58;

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
    const kyushuHillBaseY = height * 0.49;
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
    const gyeongnamHillBaseY = height * 0.50;
    for (let x = -280; x < width + 280; x += 140) {
      const hillX = x - parallaxX;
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
    const croatiaHillBaseY = height * 0.56;
    ctx.fillStyle = '#a49540';
    ctx.fillRect(0, croatiaHillBaseY - 14, width, height - (croatiaHillBaseY - 14));
    for (let x = -240; x < width + 240; x += 120) {
      const hillX = x - parallaxX;
      drawTuscanCypress(ctx, hillX + 24, croatiaHillBaseY - 40);
      ctx.fillStyle = '#a8a29e';
      ctx.fillRect(hillX + 42, croatiaHillBaseY - 18, 48, 6);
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
  blend: SceneBlendState
) {
  if (blend.fromTheme === blend.toTheme || blend.blendT <= 0.001) {
    drawParallaxFoothillsLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1);
  } else if (blend.blendT >= 0.999) {
    drawParallaxFoothillsLayer(ctx, width, height, cameraDistance, blend.toTheme, 1);
  } else {
    drawParallaxFoothillsLayer(ctx, width, height, cameraDistance, blend.fromTheme, 1 - blend.blendT);
    drawParallaxFoothillsLayer(ctx, width, height, cameraDistance, blend.toTheme, blend.blendT);
  }
}

function drawTuscanCypress(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Dark green narrow pencil cypress
  ctx.fillStyle = '#064e3b';
  ctx.fillRect(x + 2, y, 4, 30);
  ctx.fillRect(x + 1, y + 4, 6, 22);
  ctx.fillRect(x, y + 8, 8, 14);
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
  // Curved trunk
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x + 4, y + 16, 4, 16);
  ctx.fillRect(x + 3, y + 8, 4, 8);
  ctx.fillRect(x + 2, y, 4, 8);
  // Palm fan fronds
  ctx.fillStyle = '#15803d';
  ctx.fillRect(x - 8, y - 4, 8, 4);
  ctx.fillRect(x + 6, y - 4, 8, 4);
  ctx.fillRect(x - 6, y + 2, 7, 3);
  ctx.fillRect(x + 5, y + 2, 7, 3);
  ctx.fillRect(x, y - 8, 6, 6);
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
  ctx.fillStyle = '#fde047';
  ctx.fillRect(x, y, 10, 8);
  ctx.fillStyle = '#ca8a04';
  ctx.fillRect(x + 2, y + 2, 6, 4);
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
  // Trunk
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x + 5, y + 15, 4, 10);
  // Foliage
  ctx.fillStyle = '#14532d';
  ctx.fillRect(x + 2, y + 8, 10, 8);
  ctx.fillRect(x + 4, y + 2, 6, 7);
  ctx.fillRect(x + 6, y - 2, 2, 5);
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
  // Dark trunk
  ctx.fillStyle = '#451a03';
  ctx.fillRect(x + 6, y + 16, 4, 12);
  // Crimson & scarlet momiji crown
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(x, y + 8, 16, 10);
  ctx.fillStyle = '#ef4444';
  ctx.fillRect(x + 2, y + 2, 12, 8);
  ctx.fillStyle = '#f97316';
  ctx.fillRect(x + 5, y, 6, 4);
}

function drawGoldenGinkgo(ctx: CanvasRenderingContext2D, x: number, y: number) {
  // Trunk
  ctx.fillStyle = '#78350f';
  ctx.fillRect(x + 5, y + 16, 4, 12);
  // Bright autumn ginkgo yellow crown
  ctx.fillStyle = '#eab308';
  ctx.fillRect(x, y + 6, 14, 12);
  ctx.fillStyle = '#facc15';
  ctx.fillRect(x + 2, y + 1, 10, 8);
  ctx.fillStyle = '#fde047';
  ctx.fillRect(x + 4, y - 2, 6, 4);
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
  if (theme === 'kyushu') return '#78691e';
  if (theme === 'gyeongnam') return '#15803d';
  return theme === 'alpine' ? '#14532d' : '#15803d';
}

function getDitchColor(roadType: 'tarmac' | 'cobbles' | 'sterrato', theme?: RouteTheme): string {
  if (roadType === 'sterrato') return '#451a03';
  if (roadType === 'cobbles') return '#292524';
  if (theme === 'croatia') return '#a49540';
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
    const cobbleStepMeters = 1.6;
    const startD =
      Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / cobbleStepMeters) *
      cobbleStepMeters;
    const endD = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1.25;
    for (let d = startD; d <= endD; d += cobbleStepMeters) {
      const sx = cameraX + (d - sceneryDistance) * pixelsPerMeter;
      if (sx < -20 || sx > width + 20) continue;
      const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
      const yCenter = getRoadCenterY(realD);
      const yTop = yCenter - roadThickness / 2;
      const yBottom = yCenter + roadThickness / 2;

      ctx.beginPath();
      ctx.moveTo(sx, yTop);
      ctx.lineTo(sx, yBottom);
      ctx.stroke();

      const tileIdx = Math.round(d / cobbleStepMeters);
      if (Math.abs(tileIdx) % 2 === 0) {
        ctx.fillStyle = 'rgba(100, 116, 139, 0.42)';
        ctx.fillRect(sx + 2, yCenter - 10, Math.max(4, cobbleStepMeters * pixelsPerMeter * 0.55), 8);
      } else {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.fillRect(sx + 2, yCenter + 2, Math.max(4, cobbleStepMeters * pixelsPerMeter * 0.55), 8);
      }
    }
  } else if (roadType === 'sterrato') {
    const gravelStepMeters = 1.4;
    const startD =
      Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / gravelStepMeters) *
      gravelStepMeters;
    const endD = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

    for (let d = startD; d <= endD; d += gravelStepMeters) {
      const sx = cameraX + (d - sceneryDistance) * pixelsPerMeter;
      if (sx < -20 || sx > width + 20) continue;
      const realD = cameraDistance + (sx - cameraX) / pixelsPerMeter;
      const yCenter = getRoadCenterY(realD);
      const seed = Math.abs(Math.round(d / gravelStepMeters));

      ctx.fillStyle = '#b37e52';
      ctx.fillRect(sx, yCenter - 8 + (seed % 3) * 2, 4, 2);
      ctx.fillRect(sx + 8, yCenter + 6 - (seed % 2) * 3, 5, 3);
      ctx.fillStyle = '#6e4122';
      ctx.fillRect(sx + 4, yCenter - 14 + (seed % 2) * 4, 6, 2);
      ctx.fillRect(sx + 10, yCenter + 12 - (seed % 3) * 2, 4, 2);
    }
  } else {
    const dashMeters = 3.2;
    const gapMeters = 4.8;
    const dashPx = Math.round(dashMeters * pixelsPerMeter);
    const gapPx = Math.round(gapMeters * pixelsPerMeter);
    const periodPx = dashPx + gapPx;

    const worldOffsetPx =
      ((sceneryDistance * pixelsPerMeter - (cameraX - minX)) % periodPx + periodPx) % periodPx;

    ctx.strokeStyle = '#fef08a';
    ctx.lineWidth = 3.0;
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
  getRoadCenterY: (dist: number) => number,
  blend: SceneBlendState,
  finishDistance: number,
  sceneryScrollMultiplier: number = SCENERY_SCROLL_MULTIPLIER
) {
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
  const vergePts = points.map((p) => ({ x: p.x, y: p.yTop - 55 }));

  // 1. Under-road terrain embankment fill (deep anchor so steep descents never reveal gaps)
  const maxBottomY = Math.max(...bottomPts.map((p) => p.y));
  const deepBottomY = Math.max(height + 2000, maxBottomY + 500);

  ctx.fillStyle = ditchColor;
  ctx.beginPath();
  ctx.moveTo(points[0].x, deepBottomY);
  ctx.lineTo(bottomPts[0].x, bottomPts[0].y);
  traceSmoothCurve(ctx, bottomPts);
  ctx.lineTo(points[points.length - 1].x, deepBottomY);
  ctx.closePath();
  ctx.fill();

  // 2. Upper hillside verge strip (grass/dirt above top edge of road)
  ctx.fillStyle = vergeColor;
  ctx.beginPath();
  ctx.moveTo(vergePts[0].x, vergePts[0].y);
  traceSmoothCurve(ctx, vergePts);
  ctx.lineTo(topPts[topPts.length - 1].x, topPts[topPts.length - 1].y);
  traceSmoothCurve(ctx, topPts, true);
  ctx.closePath();
  ctx.fill();

  // 3. Road surface ribbon (smoothly interpolated between surfaces)
  ctx.fillStyle = roadColor;
  ctx.beginPath();
  ctx.moveTo(topPts[0].x, topPts[0].y);
  traceSmoothCurve(ctx, topPts);
  ctx.lineTo(bottomPts[bottomPts.length - 1].x, bottomPts[bottomPts.length - 1].y);
  traceSmoothCurve(ctx, bottomPts, true);
  ctx.closePath();
  ctx.fill();

  // 4. Cobbles / Sterrato texture or Asphalt Lines (smooth alpha crossfade, 2x scenery scroll)
  const sceneryDistance = computeSceneryScrollDistance(cameraDistance, sceneryScrollMultiplier);
  if (blend.fromRoadType === blend.toRoadType || blend.blendT <= 0.001) {
    drawRoadSurfaceTexture(ctx, blend.fromRoadType, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1);
  } else if (blend.blendT >= 0.999) {
    drawRoadSurfaceTexture(ctx, blend.toRoadType, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1);
  } else {
    drawRoadSurfaceTexture(ctx, blend.fromRoadType, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, 1 - blend.blendT);
    drawRoadSurfaceTexture(ctx, blend.toRoadType, width, centerPts, cameraDistance, sceneryDistance, cameraX, minX, pixelsPerMeter, roadThickness, getRoadCenterY, blend.blendT);
  }

  // 5. Road Edge Lines along top and bottom verges (interpolated)
  const edgeFromColor = blend.fromRoadType === 'sterrato' ? '#6b4122' : '#f8fafc';
  const edgeToColor = blend.toRoadType === 'sterrato' ? '#6b4122' : '#f8fafc';
  const edgeFromWidth = blend.fromRoadType === 'sterrato' ? 2.0 : 3.0;
  const edgeToWidth = blend.toRoadType === 'sterrato' ? 2.0 : 3.0;
  ctx.strokeStyle = lerpHexColor(edgeFromColor, edgeToColor, blend.blendT);
  ctx.lineWidth = edgeFromWidth + (edgeToWidth - edgeFromWidth) * blend.blendT;

  // Top edge line
  ctx.beginPath();
  ctx.moveTo(topPts[0].x, topPts[0].y);
  traceSmoothCurve(ctx, topPts);
  ctx.stroke();

  // Bottom edge line
  ctx.beginPath();
  ctx.moveTo(bottomPts[0].x, bottomPts[0].y);
  traceSmoothCurve(ctx, bottomPts);
  ctx.stroke();

  // 6. Roadside cheering spectators & thematic roadside props (2x scroll speed, anchored to 1x terrain slope)
  const dominantTheme = blend.blendT >= 0.5 ? blend.toTheme : blend.fromTheme;
  if (dominantTheme === 'kyushu') {
    drawKyushuRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness);
  } else if (dominantTheme === 'gyeongnam') {
    drawGyeongnamRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness);
  } else if (dominantTheme === 'croatia') {
    drawCroatiaRoadsideProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness);
  } else {
    drawThematicVergeProps(ctx, width, cameraDistance, sceneryDistance, cameraX, pixelsPerMeter, getRoadCenterY, roadThickness, dominantTheme);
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

function drawThematicVergeProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number,
  theme: RouteTheme
) {
  const spacingMeters = 14;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (screenX < -32 || screenX > width + 32) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Roadside reflector bollard / kilometer post every prop step for crisp speed feedback
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(screenX, roadTopY - 12, 3, 9);
    ctx.fillStyle = theme === 'coastal' ? '#0284c7' : theme === 'roubaix' ? '#facc15' : '#ef4444';
    ctx.fillRect(screenX, roadTopY - 10, 3, 3);

    if (seed % 2 === 0) {
      const propY = roadTopY - 52;
      if (theme === 'strade') {
        drawTuscanCypress(ctx, screenX + 10, propY + 2);
      } else if (theme === 'coastal') {
        drawSeasidePalm(ctx, screenX + 10, propY + 2);
      } else if (theme === 'roubaix') {
        drawHayBale(ctx, screenX + 8, roadTopY - 26);
      } else {
        drawPixelPineTree(ctx, screenX + 10, propY + 6);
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
  roadThickness: number
) {
  const spacingMeters = 12;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (screenX < -32 || screenX > width + 32) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const vergeBackY = yCenter - roadThickness / 2 - 54;
    const seed = Math.abs(Math.round(d / spacingMeters));

    if (seed % 4 === 0) {
      drawJapaneseMaple(ctx, screenX, vergeBackY);
    } else if (seed % 4 === 1) {
      drawGoldenGinkgo(ctx, screenX, vergeBackY);
    } else if (seed % 4 === 2) {
      drawJapaneseTorii(ctx, screenX - 2, vergeBackY + 4);
    } else {
      // Traditional Japanese tōrō stone lantern + autumn maple sapling
      const lanternY = vergeBackY + 12;
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(screenX + 4, lanternY + 10, 6, 6); // base
      ctx.fillRect(screenX + 5, lanternY + 4, 4, 6); // post
      ctx.fillStyle = '#fef08a';
      ctx.fillRect(screenX + 5, lanternY + 1, 4, 3); // warm lantern glow
      ctx.fillStyle = '#475569';
      ctx.fillRect(screenX + 2, lanternY - 1, 10, 2); // eaves
      ctx.fillRect(screenX + 5, lanternY - 3, 4, 2); // finial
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
  roadThickness: number
) {
  const spacingMeters = 12;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (screenX < -32 || screenX > width + 32) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeBackY = roadTopY - 54;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Roadside reflector post with ocean-blue top marker
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(screenX, roadTopY - 12, 3, 9);
    ctx.fillStyle = '#0284c7';
    ctx.fillRect(screenX, roadTopY - 10, 3, 3);

    if (seed % 4 === 0) {
      drawKoreanRedPine(ctx, screenX, vergeBackY);
    } else if (seed % 4 === 1) {
      drawCamelliaBush(ctx, screenX, roadTopY - 24);
    } else if (seed % 4 === 2) {
      drawStoneFortressWall(ctx, screenX, roadTopY - 26);
    } else {
      drawKoreanRedPine(ctx, screenX, vergeBackY + 4);
      drawCamelliaBush(ctx, screenX + 16, roadTopY - 22);
    }
  }
}

function drawCroatiaDryStoneWall(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.fillStyle = '#78716c';
  ctx.fillRect(x, y, 28, 8);
  ctx.fillStyle = '#a8a29e';
  ctx.fillRect(x + 1, y + 1, 7, 3);
  ctx.fillRect(x + 10, y + 1, 8, 3);
  ctx.fillRect(x + 20, y + 1, 7, 3);
  ctx.fillStyle = '#d6d3d1';
  ctx.fillRect(x + 4, y + 4, 8, 3);
  ctx.fillRect(x + 14, y + 4, 9, 3);
}

function drawMediterraneanOliveTree(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.fillStyle = '#57534e';
  ctx.fillRect(x + 7, y + 12, 3, 10);
  ctx.fillStyle = '#4d7c0f';
  ctx.fillRect(x + 1, y + 4, 15, 9);
  ctx.fillStyle = '#65a30d';
  ctx.fillRect(x + 3, y + 1, 11, 6);
  ctx.fillStyle = '#a3e635';
  ctx.fillRect(x + 5, y + 2, 5, 2);
}

function drawCroatiaRoadsideProps(
  ctx: CanvasRenderingContext2D,
  width: number,
  cameraDistance: number,
  sceneryDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  getRoadCenterY: (dist: number) => number,
  roadThickness: number
) {
  const spacingMeters = 13;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (screenX < -32 || screenX > width + 32) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;
    const vergeBackY = roadTopY - 52;
    const seed = Math.abs(Math.round(d / spacingMeters));

    // Roadside reflector post with Croatian red-blue band
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(screenX, roadTopY - 12, 3, 9);
    ctx.fillStyle = seed % 2 === 0 ? '#dc2626' : '#1d4ed8';
    ctx.fillRect(screenX, roadTopY - 10, 3, 3);

    if (seed % 4 === 0) {
      drawTuscanCypress(ctx, screenX + 8, vergeBackY + 4);
    } else if (seed % 4 === 1) {
      drawCroatiaDryStoneWall(ctx, screenX + 4, roadTopY - 22);
    } else if (seed % 4 === 2) {
      drawMediterraneanOliveTree(ctx, screenX + 8, roadTopY - 38);
    } else {
      drawCroatiaDryStoneWall(ctx, screenX + 2, roadTopY - 20);
      drawTuscanCypress(ctx, screenX + 18, vergeBackY + 6);
    }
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
  const spacingMeters = 16;
  const startDist =
    Math.floor((sceneryDistance - (cameraX + 60) / pixelsPerMeter) / spacingMeters) * spacingMeters;
  const endDist = sceneryDistance + (width - cameraX + 60) / pixelsPerMeter;

  for (let d = startDist; d <= endDist; d += spacingMeters) {
    const screenX = cameraX + (d - sceneryDistance) * pixelsPerMeter;
    if (screenX < -30 || screenX > width + 30) continue;

    const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
    const yCenter = getRoadCenterY(realD);
    const roadTopY = yCenter - roadThickness / 2;

    const specSeed = Math.abs(Math.round(d / spacingMeters));
    const shirtColor = specSeed % 3 === 0 ? '#ef4444' : specSeed % 3 === 1 ? '#3b82f6' : '#22c55e';

    // Little pixel fan standing on upper verge
    // Head
    ctx.fillStyle = '#fed7aa';
    ctx.fillRect(screenX + 2, roadTopY - 26, 6, 6);
    // Shirt
    ctx.fillStyle = shirtColor;
    ctx.fillRect(screenX, roadTopY - 20, 10, 10);
    // Pants
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(screenX + 1, roadTopY - 10, 3, 6);
    ctx.fillRect(screenX + 6, roadTopY - 10, 3, 6);

    // Thematic headwear or accessories
    if (theme === 'alpine') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(screenX + 1, roadTopY - 28, 8, 3);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(screenX + 3, roadTopY - 27, 2, 2);
    } else if (theme === 'coastal') {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(screenX + 3, roadTopY - 24, 4, 2);
    }

    // Cheering arm & flag
    ctx.fillStyle = '#fed7aa';
    ctx.fillRect(screenX - 2, roadTopY - 24, 3, 6);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(screenX - 4, roadTopY - 32, 2, 14);

    if (theme === 'roubaix') {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(screenX - 12, roadTopY - 32, 8, 6);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(screenX - 9, roadTopY - 30, 3, 3);
    } else if (theme === 'kyushu') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(screenX - 12, roadTopY - 32, 9, 6);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(screenX - 9, roadTopY - 31, 3, 4);
    } else if (theme === 'gyeongnam') {
      // Korean Taegeukgi flag (white field with red/blue circle)
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(screenX - 12, roadTopY - 32, 9, 6);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(screenX - 9, roadTopY - 31, 3, 2);
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(screenX - 9, roadTopY - 29, 3, 2);
    } else if (theme === 'croatia') {
      // Croatian tricolor flag with šahovnica crest
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(screenX - 12, roadTopY - 32, 9, 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(screenX - 12, roadTopY - 30, 9, 2);
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(screenX - 12, roadTopY - 28, 9, 2);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(screenX - 9, roadTopY - 31, 3, 3);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(screenX - 8, roadTopY - 30, 1, 1);
    } else {
      ctx.fillStyle = specSeed % 2 === 0 ? '#facc15' : '#ef4444';
      ctx.fillRect(screenX - 12, roadTopY - 32, 8, 6);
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
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.font = 'bold 9px monospace';

    if (theme === 'roubaix') {
      ctx.fillText('ENFER DU NORD ⚡', chalkX, yCenter - 4);
    } else if (theme === 'strade') {
      ctx.fillText('STERRATO 🚴', chalkX, yCenter - 4);
    } else if (theme === 'alpine') {
      ctx.fillText('ALPE D\'HUEZ 🏔️', chalkX, yCenter - 4);
    } else if (theme === 'coastal') {
      ctx.fillText('POGGIO! ⚡', chalkX, yCenter - 4);
    } else if (theme === 'ardennes') {
      ctx.fillText('MUR DE HUY 🇧🇪', chalkX, yCenter - 4);
    } else if (theme === 'kyushu') {
      const idx = Math.abs(Math.round(d / spacingMeters));
      ctx.fillText(idx % 2 === 0 ? 'GANBARE! 🍁' : 'TOUR DE KYUSHU 🇯🇵', chalkX, yCenter - 4);
    } else if (theme === 'gyeongnam') {
      const idx = Math.abs(Math.round(d / spacingMeters));
      const chalkMessages = [
        '화이팅! 🇰🇷',
        'TOUR DE GYEONGNAM 🌊',
        '거제 파이팅! 🚴',
        '통영 바다 ⚡',
        '남해 힐클라임! 🏔️',
        'ALLEZ! VAMOS! ⚡',
      ];
      ctx.fillText(chalkMessages[idx % chalkMessages.length], chalkX, yCenter - 4);
    } else if (theme === 'croatia') {
      const idx = Math.abs(Math.round(d / spacingMeters));
      const chalkMessages = [
        'AJMO! 🇭🇷',
        'CRO RACE 2026 🌊',
        'NAPRIJED! 🚴',
        'ISTRA · DALMACIJA ⚡',
        'UČKA HC! 🏔️',
        'ZAGREB FINALE! ⚡',
      ];
      ctx.fillText(chalkMessages[idx % chalkMessages.length], chalkX, yCenter - 4);
    } else {
      ctx.fillText('⚡ ALLEZ! ⚡', chalkX, yCenter - 4);
    }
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
