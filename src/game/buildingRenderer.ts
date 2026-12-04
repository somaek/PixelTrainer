/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  RouteTheme,
  SceneryBiomeId,
  SceneryPresetId,
  UrbanZone,
  UrbanZoneDensity,
} from './types.ts';
import { TRACK_TOTAL_DISTANCE_METERS } from './track.ts';
import { getEffectiveUrbanZones } from './gpxLocation.ts';
import {
  normalizeSceneryPresetId,
  resolveCourseSceneryConfig,
} from './scenerySelector.ts';
import { shadeColor } from './cyclistRendererV2.ts';

// Base world pixel scale at 1.0x zoom (matches pixelRenderer.ts: pixelsPerMeter = 24 * zoom)
const BASE_PIXELS_PER_METER = 24;
const DEFAULT_SCROLL_MULTIPLIER = 2.0;

//Every building carries a stone/concrete foundation plinth below groundAnchorY so vertical walls
// step naturally up and down steep hills with zero floating gaps on the downhill side (~26-34px).
export const BUILDING_PLINTH_DEPTH_PX = 32;

// Architectural scale factor (~1.9x) so ground-floor doorways stand ~34-40px tall beside ~38px spectators
// and ~45px seated cyclists, with street furniture & town signs scaled proportionally (~1.7x).
export const BUILDING_ARCH_SCALE = 1.9;
export const STREET_PROP_SCALE = 1.7;
const INV_ARCH_SCALE = 1 / BUILDING_ARCH_SCALE;

// Outer town-edge transition taper length in true course meters
export const TOWN_EDGE_TAPER_COURSE_METERS = 150;

// Soft dark charcoal-navy outline matching cyclistRendererV2.ts / crowdRenderer.ts (slightly softer alpha)
const OUTLINE_RGBA = 'rgba(26, 24, 38, 0.34)';
const CAST_SHADOW_RGBA = 'rgba(20, 18, 28, 0.30)';
const SHADOW_DEEP_RGBA = 'rgba(20, 18, 28, 0.30)';
const SHADOW_SOFT_RGBA = 'rgba(22, 20, 34, 0.15)';
const SUN_EDGE_RGBA = 'rgba(255, 248, 228, 0.22)';

/**
 * Gently desaturates (~20%) and calms mid-wall and trim hex colors toward a warm-neutral slate/stone
 * luminance so taller facades sitting directly behind overhead rider name badges (~45-85px above the road)
 * remain calm, atmospheric, and high-legibility.
 */
function calmFacadeColor(hex: string, desat: number = 0.2, maxLuma: number = 204): string {
  if (!hex || hex[0] !== '#' || (hex.length !== 7 && hex.length !== 4)) return hex;
  let r: number;
  let g: number;
  let b: number;
  if (hex.length === 4) {
    r = parseInt(hex[1] + hex[1], 16);
    g = parseInt(hex[2] + hex[2], 16);
    b = parseInt(hex[3] + hex[3], 16);
  } else {
    r = parseInt(hex.slice(1, 3), 16);
    g = parseInt(hex.slice(3, 5), 16);
    b = parseInt(hex.slice(5, 7), 16);
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return hex;
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  const clampedLuma = Math.min(maxLuma, luma);
  const scale = luma > maxLuma && luma > 0 ? clampedLuma / luma : 1;
  const sr = r * scale;
  const sg = g * scale;
  const sb = b * scale;
  // Blend toward warm-neutral stone grey at clampedLuma
  const nr = Math.round(sr * (1 - desat) + (clampedLuma + 2) * desat);
  const ng = Math.round(sg * (1 - desat) + clampedLuma * desat);
  const nb = Math.round(sb * (1 - desat) + (clampedLuma - 2) * desat);
  const toHex = (v: number) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
  return `#${toHex(nr)}${toHex(ng)}${toHex(nb)}`;
}

export type BuildingArchetype =
  | 'wide-storefront'
  | 'narrow-cottage'
  | 'tall-hotel'
  | 'low-filler';

export interface BuildingSlot {
  /** Position along the course in scenery-scroll meters (= courseMeters * scrollMultiplier). */
  scrollMeters: number;
  /** True course distance in meters. */
  courseMeters: number;
  /** Biome architecture style for this building. */
  biome: SceneryBiomeId;
  /** Index into the biome's pre-rendered sprite variants. */
  variantIdx: number;
  /** Logical facade width in px at 1.0x zoom (never stretched by scroll multiplier). */
  widthPx: number;
  /** Logical roof height above groundY in px at 1.0x zoom. */
  heightPx: number;
  /** Subtle deterministic horizontal flip for extra variety where appropriate. */
  flipX: boolean;
  /** Urban zone density that spawned this slot. */
  density: UrbanZoneDensity;
  /** Deterministic seed for subtle placement tie-breaks. */
  seed: number;
}

export type StreetPropKind =
  | 'lamppost'
  | 'garden-wall'
  | 'street-tree'
  | 'fence'
  | 'shed'
  | 'bush'
  | 'utility-pole';

export interface StreetPropSlot {
  scrollMeters: number;
  courseMeters: number;
  biome: SceneryBiomeId;
  kind: StreetPropKind;
  widthPx: number;
  variant: number;
  seed: number;
}

export interface TownSignSlot {
  scrollMeters: number;
  courseMeters: number;
  biome: SceneryBiomeId;
  kind: 'entry' | 'exit';
  name: string;
}

export interface OverheadPennantSpan {
  startScrollMeters: number;
  endScrollMeters: number;
  leftAnchorHeightPx: number;
  rightAnchorHeightPx: number;
  biome: SceneryBiomeId;
  seed: number;
}

export interface CourseBuildingLayout {
  cacheKey: string;
  scrollMultiplier: number;
  totalDistanceMeters: number;
  zones: UrbanZone[];
  slots: BuildingSlot[];
  props: StreetPropSlot[];
  signs: TownSignSlot[];
  pennants: OverheadPennantSpan[];
}

export interface DrawCourseBuildingsParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  zoom: number;
  roadThickness: number;
  upperVergeHeight: number;
  getRoadCenterY: (dist: number) => number;
  /** Optional exact floating-point rendered far road-verge Y at a given screen X. */
  getRoadVergeY?: (screenX: number) => number;
  course: CourseRoute | null | undefined;
  activeTheme?: RouteTheme | SceneryPresetId | null;
  sceneryScrollMultiplier?: number;
  finishDistanceMeters?: number;
  urbanZones?: readonly UrbanZone[];
}

export interface DrawUrbanSidewalkAndSignsParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  cameraDistance: number;
  cameraX: number;
  pixelsPerMeter: number;
  zoom: number;
  roadThickness: number;
  upperVergeHeight: number;
  getRoadCenterY: (dist: number) => number;
  /** Optional exact floating-point rendered far road-verge Y at a given screen X. */
  getRoadVergeY?: (screenX: number) => number;
  course: CourseRoute | null | undefined;
  activeTheme?: RouteTheme | SceneryPresetId | null;
  sceneryScrollMultiplier?: number;
  finishDistanceMeters?: number;
  urbanZones?: readonly UrbanZone[];
}

/**
 * Computes the exact floating-point Y coordinate of the rendered far road-verge line at `screenX`,
 * matching `drawUndulatingRoad`'s `vergePts` (`getRoadCenterY(d) - roadThickness * 0.5 - upperVergeHeight`)
 * with full floating-point precision and zero integer snapping.
 */
export function computeRenderedRoadVergeY(
  screenX: number,
  cameraDistance: number,
  cameraX: number,
  pixelsPerMeter: number,
  roadThickness: number,
  upperVergeHeight: number,
  getRoadCenterY: (dist: number) => number
): number {
  const roadDist = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
  return getRoadCenterY(roadDist) - roadThickness * 0.5 - upperVergeHeight;
}

interface BuildingVariantMeta {
  widthPx: number;
  heightPx: number;
  /** Unscaled template dimensions used inside procedural draw callbacks before ~1.9x architectural scaling. */
  templateWidthPx?: number;
  templateHeightPx?: number;
  archetype: BuildingArchetype;
  /** Suitable for outer 150m town edges (detached houses / cottages / low sheds). */
  edgeFriendly: boolean;
  /** Whether horizontal mirroring looks natural. */
  allowFlip: boolean;
  draw: (
    ctx: CanvasRenderingContext2D,
    bx: number,
    groundY: number,
    w: number,
    h: number
  ) => void;
}

interface CachedBuildingSprite {
  canvas: HTMLCanvasElement;
  boxW: number;
  boxH: number;
  anchorX: number;
  anchorY: number;
  widthPx: number;
  heightPx: number;
}

interface CachedBiomeSprites {
  dpr: number;
  sprites: CachedBuildingSprite[];
}

// ============================================================================
// Deterministic PRNG & Biome Resolution Helpers
// ============================================================================

function hashString32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function resolveBuildingScrollMultiplier(sceneryScrollMultiplier?: number): number {
  if (
    typeof sceneryScrollMultiplier === 'number' &&
    Number.isFinite(sceneryScrollMultiplier) &&
    sceneryScrollMultiplier > 0
  ) {
    return sceneryScrollMultiplier;
  }
  return DEFAULT_SCROLL_MULTIPLIER;
}

const VALID_BIOME_IDS = new Set<SceneryBiomeId>([
  'alpine',
  'arid',
  'city',
  'desert',
  'east-asia',
  'french-countryside',
  'mediterranean',
  'nordic',
  'northern-classics',
  'tuscany',
]);

const MID_LAYER_BIOME_REGEX =
  /mid-(alpine|arid|city|desert|east-asia|french-countryside|mediterranean|nordic|northern-classics|tuscany)\.png/i;

/**
 * Resolves any course/sector theme, preset ID, or midLayer override into one of the
 * 10 canonical `SceneryBiomeId` architectural styles.
 */
export function resolveArchitectureBiome(
  course: CourseRoute | null | undefined,
  sectorTheme?: RouteTheme | SceneryPresetId | string | null
): SceneryBiomeId {
  // Honor explicit mid-layer override first so building architecture always harmonizes with mid-*.png
  const midOverride = course?.midLayerOverride?.trim();
  if (midOverride) {
    const match = MID_LAYER_BIOME_REGEX.exec(midOverride);
    if (match) {
      const id = match[1].toLowerCase() as SceneryBiomeId;
      if (VALID_BIOME_IDS.has(id)) return id;
    }
  }

  const presetId = normalizeSceneryPresetId(
    (sectorTheme as RouteTheme | undefined) || course?.theme || 'french-countryside'
  );
  if (VALID_BIOME_IDS.has(presetId as SceneryBiomeId)) {
    return presetId as SceneryBiomeId;
  }

  // Regional mix-and-match presets map to their paired midground biome
  if (presetId === 'front-range') return 'arid';
  if (presetId === 'alpine-foothills') return 'french-countryside';
  if (presetId === 'ardennes') return 'northern-classics';

  // Fallback via resolved scenery config's midLayer path
  const resolved = resolveCourseSceneryConfig(course, sectorTheme as RouteTheme | undefined);
  const midMatch = MID_LAYER_BIOME_REGEX.exec(resolved.midLayer);
  if (midMatch) {
    const id = midMatch[1].toLowerCase() as SceneryBiomeId;
    if (VALID_BIOME_IDS.has(id)) return id;
  }
  return 'french-countryside';
}

// ============================================================================
// Procedural 16-Bit Architectural Drawing Primitives
// (Top-left sunlight, 2-tone shading, muted ~20% desaturated palettes, 1px soft outline at ~1.9x scale)
// ============================================================================

function fillAndOutlineRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  outline: boolean = true
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.round(h * 2) * 0.5;
  ctx.fillStyle = calmFacadeColor(fill, 0.16);
  ctx.fillRect(rx, ry, rw, rh);
  if (outline) {
    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = INV_ARCH_SCALE;
    const inset = INV_ARCH_SCALE * 0.5;
    ctx.strokeRect(
      rx + inset,
      ry + inset,
      Math.max(0, rw - INV_ARCH_SCALE),
      Math.max(0, rh - INV_ARCH_SCALE)
    );
  }
}

/**
 * Draws a crisp dark cast shadow band directly underneath roof eaves, cornices, balconies,
 * and verandah awnings so projecting architectural elements visibly overhang walls.
 */
function drawCastShadowBand(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number = 5
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.max(3, Math.min(6, Math.round(h)));
  ctx.fillStyle = CAST_SHADOW_RGBA;
  ctx.fillRect(rx, ry, rw, rh);
  // Subtle deeper contact line directly beneath the overhanging edge
  ctx.fillStyle = 'rgba(16, 14, 24, 0.18)';
  ctx.fillRect(rx, ry, rw, 1.5);
}

/**
 * Draws the masonry/concrete foundation plinth extending `BUILDING_PLINTH_DEPTH_PX` (32px logical)
 * below `groundY` plus subtle weathering and rooted grass/dirt tufts along the base.
 */
function drawFoundationPlinth(
  ctx: CanvasRenderingContext2D,
  bx: number,
  groundY: number,
  w: number,
  baseColor: string,
  style: 'stone' | 'brick' | 'concrete' | 'sandstone' | 'granite' = 'stone',
  tuftColor?: string
): void {
  const x = Math.round(bx * 2) * 0.5;
  const y = Math.round(groundY * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  // In template coordinates (~1.9x scaled), 18 template units = ~34 logical px (>= BUILDING_PLINTH_DEPTH_PX = 32px)
  const h = Math.ceil(BUILDING_PLINTH_DEPTH_PX / BUILDING_ARCH_SCALE) + 1;
  const calmedBase = calmFacadeColor(baseColor, 0.18);

  // Main plinth fill (slightly darkened below ground)
  ctx.fillStyle = calmedBase;
  ctx.fillRect(x, y, rw, h);

  // Top-left sunlight rim along sill lip
  ctx.fillStyle = shadeColor(calmedBase, 12);
  ctx.fillRect(x, y, rw, 1.5);

  // Subtle downward grounding shadow & damp weathering bands
  ctx.fillStyle = 'rgba(18, 16, 28, 0.14)';
  ctx.fillRect(x, y + 5, rw, h - 5);
  ctx.fillStyle = 'rgba(18, 16, 28, 0.18)';
  ctx.fillRect(x, y + 11, rw, h - 11);

  // Right-side cool shadow edge (top-left light source)
  ctx.fillStyle = SHADOW_SOFT_RGBA;
  ctx.fillRect(x + rw - 4, y, 4, h);

  // Fine native-DPR masonry joints / courses
  if (style === 'stone' || style === 'granite' || style === 'sandstone') {
    const mortar = shadeColor(calmedBase, -15);
    const lightStone = shadeColor(calmedBase, 8);
    const courseH = style === 'sandstone' ? 3.5 : 3;
    for (let row = 0; row < 6; row++) {
      const cy = y + 2 + row * courseH;
      if (cy >= y + h - 1.5) break;
      ctx.fillStyle = mortar;
      ctx.fillRect(x + 1, cy, rw - 2, INV_ARCH_SCALE);
      const step = style === 'granite' ? 7 : 8.5;
      const offset = (row % 2) * (step * 0.5);
      for (let cx = x + 2.5 + offset; cx < x + rw - 3; cx += step) {
        ctx.fillStyle = mortar;
        ctx.fillRect(cx, cy, INV_ARCH_SCALE, courseH);
        if (((Math.round(cx) + row * 7) & 3) === 0) {
          ctx.fillStyle = lightStone;
          ctx.fillRect(cx + 1, cy + 0.6, Math.min(4.5, x + rw - cx - 2.5), 1.4);
        }
      }
    }
  } else if (style === 'brick') {
    const mortar = shadeColor(calmedBase, -14);
    for (let row = 0; row < 7; row++) {
      const cy = y + 2 + row * 2.5;
      if (cy >= y + h - 1) break;
      ctx.fillStyle = mortar;
      ctx.fillRect(x + 1, cy, rw - 2, INV_ARCH_SCALE);
      const offset = (row % 2) * 3;
      for (let cx = x + 2 + offset; cx < x + rw - 3; cx += 6) {
        ctx.fillRect(cx, cy, INV_ARCH_SCALE, 2.5);
      }
    }
  } else {
    ctx.fillStyle = shadeColor(calmedBase, -11);
    ctx.fillRect(x + Math.round(rw * 0.35), y + 1.5, INV_ARCH_SCALE, h - 1.5);
    ctx.fillRect(x + Math.round(rw * 0.7), y + 1.5, INV_ARCH_SCALE, h - 1.5);
    ctx.fillRect(x + 1, y + Math.round(h * 0.48), rw - 2, INV_ARCH_SCALE);
  }

  // Soft vertical side outlines
  ctx.fillStyle = OUTLINE_RGBA;
  ctx.fillRect(x, y, INV_ARCH_SCALE, h);
  ctx.fillRect(x + rw - INV_ARCH_SCALE, y, INV_ARCH_SCALE, h);

  // Subtle base contact darkening & rooted grass/dirt tufts along groundY
  ctx.fillStyle = 'rgba(20, 18, 28, 0.22)';
  ctx.fillRect(x - 1, y - 0.8, rw + 2, 1.5);

  const tuft = calmFacadeColor(tuftColor ?? (style === 'sandstone' ? '#8c7757' : '#5f6f4a'), 0.15);
  const tuftHi = shadeColor(tuft, 12);
  const tuftDark = shadeColor(tuft, -12);
  const clusters = [3, Math.round(rw * 0.28), Math.round(rw * 0.54), Math.round(rw * 0.76), rw - 6];
  for (let i = 0; i < clusters.length; i++) {
    const tx = x + clusters[i];
    if (tx < x + 1 || tx > x + rw - 4) continue;
    ctx.fillStyle = tuftDark;
    ctx.fillRect(tx, y - 1.5, 3.2, 1.5);
    ctx.fillStyle = tuft;
    ctx.fillRect(tx + 0.7, y - 2.4, 1.8, 1.6);
    if ((i & 1) === 0) {
      ctx.fillStyle = tuftHi;
      ctx.fillRect(tx + 1.4, y - 3.2, 0.9, 1.5);
    }
  }
}

/**
 * Draws a 2-tone sunlit main wall box with fine native-DPR 16-bit surface texture (stucco grain,
 * clapboard, stone, brick, timber), optional stone/brick corner quoins, and bottom foundation weathering.
 * Mid-wall colors are calmed & ~20% desaturated so overhead rider name badges (~45-85px) stay super legible.
 */
function drawFacadeWall(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  wallColor: string,
  texture: 'plaster' | 'stone' | 'brick' | 'clapboard' | 'timber' = 'plaster',
  opts: {
    quoins?: string;
    plinthBandColor?: string;
  } = {}
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.round(h * 2) * 0.5;

  // Calm & desaturate wall tone by ~22% so rider silhouettes and name badges pop clearly
  const calmedWall = calmFacadeColor(wallColor, 0.22, 198);
  ctx.fillStyle = calmedWall;
  ctx.fillRect(rx, ry, rw, rh);

  // Fine native-DPR surface textures kept low-contrast so cyclists & overhead name badges pop
  if (texture === 'clapboard') {
    const lineCol = shadeColor(calmedWall, -7);
    const hiCol = shadeColor(calmedWall, 5);
    for (let ly = ry + 2.5; ly < ry + rh - 2; ly += 2.5) {
      ctx.fillStyle = lineCol;
      ctx.fillRect(rx + 1, ly, rw - 2, INV_ARCH_SCALE);
      ctx.fillStyle = hiCol;
      ctx.fillRect(rx + 1, ly + INV_ARCH_SCALE, rw - 5, INV_ARCH_SCALE);
    }
  } else if (texture === 'brick') {
    const mortar = shadeColor(calmedWall, -8);
    const altBrick = shadeColor(calmedWall, 5);
    const darkBrick = shadeColor(calmedWall, -5);
    let row = 0;
    for (let ly = ry + 2.5; ly < ry + rh - 2; ly += 2.5, row++) {
      ctx.fillStyle = mortar;
      ctx.fillRect(rx + 1, ly, rw - 2, INV_ARCH_SCALE);
      const off = (row & 1) * 3.5;
      for (let lx = rx + 2 + off; lx < rx + rw - 5; lx += 7) {
        const hash = (Math.round(lx) * 3 + row * 7) % 7;
        if (hash === 0 || hash === 3) {
          ctx.fillStyle = altBrick;
          ctx.fillRect(lx, ly - 1.9, 3.2, 1.8);
        } else if (hash === 5) {
          ctx.fillStyle = darkBrick;
          ctx.fillRect(lx, ly - 1.9, 2.8, 1.8);
        }
      }
    }
  } else if (texture === 'stone') {
    const stoneDark = shadeColor(calmedWall, -9);
    const stoneLight = shadeColor(calmedWall, 6);
    let row = 0;
    for (let ly = ry + 4; ly < ry + rh - 2.5; ly += 4, row++) {
      ctx.fillStyle = stoneDark;
      ctx.fillRect(rx + 1, ly, rw - 2, INV_ARCH_SCALE);
      const off = (row & 1) * 4.5;
      for (let lx = rx + 2.5 + off; lx < rx + rw - 6; lx += 9) {
        ctx.fillStyle = stoneDark;
        ctx.fillRect(lx, ly - 3.4, INV_ARCH_SCALE, 3.4);
        if (((Math.round(lx) + row) & 3) === 0) {
          ctx.fillStyle = stoneLight;
          ctx.fillRect(lx + 1.2, ly - 2.8, 3.5, 2);
        }
      }
    }
  } else if (texture === 'timber') {
    const grain = shadeColor(calmedWall, -9);
    const knot = shadeColor(calmedWall, 5);
    let row = 0;
    for (let ly = ry + 2.5; ly < ry + rh - 2; ly += 2.5, row++) {
      ctx.fillStyle = grain;
      ctx.fillRect(rx + 1, ly, rw - 2, INV_ARCH_SCALE);
      if ((row & 1) === 0) {
        ctx.fillStyle = knot;
        ctx.fillRect(rx + 2.5, ly - 1.2, Math.max(4, rw - 10), INV_ARCH_SCALE);
      }
    }
  } else {
    // Faint 16-bit stucco/plaster grain stippling
    const speckDark = shadeColor(calmedWall, -5);
    const speckLight = shadeColor(calmedWall, 4);
    for (let ly = ry + 4; ly < ry + rh - 5; ly += 5.5) {
      for (let lx = rx + 3 + ((Math.round(ly) * 5) % 8); lx < rx + rw - 5; lx += 11) {
        ctx.fillStyle = ((Math.round(lx + ly)) & 1) === 0 ? speckDark : speckLight;
        ctx.fillRect(lx, ly, 2.2, INV_ARCH_SCALE);
        ctx.fillRect(lx + 0.6, ly + INV_ARCH_SCALE, 1.4, INV_ARCH_SCALE);
      }
    }
  }

  // Subtle bottom weathering / splashback darkening above foundation plinth
  const plinthCol = opts.plinthBandColor
    ? calmFacadeColor(opts.plinthBandColor, 0.2)
    : shadeColor(calmedWall, -8);
  ctx.fillStyle = plinthCol;
  ctx.fillRect(rx + 1, ry + rh - 4.5, rw - 2, 4.5);
  ctx.fillStyle = 'rgba(20, 18, 28, 0.11)';
  ctx.fillRect(rx + 1, ry + rh - 2.5, rw - 2, 2.5);

  // Optional masonry / brick corner quoins
  if (opts.quoins) {
    const qBase = calmFacadeColor(opts.quoins, 0.2);
    const qHi = shadeColor(qBase, 7);
    const qDark = shadeColor(qBase, -10);
    for (let qy = ry + 1.5, row = 0; qy < ry + rh - 4.5; qy += 4.5, row++) {
      const qw = (row & 1) === 0 ? 4.5 : 2.8;
      // Left corner quoin
      ctx.fillStyle = qBase;
      ctx.fillRect(rx + 0.8, qy, qw, 3.6);
      ctx.fillStyle = qHi;
      ctx.fillRect(rx + 0.8, qy, qw, INV_ARCH_SCALE);
      ctx.fillStyle = qDark;
      ctx.fillRect(rx + 0.8, qy + 3.6 - INV_ARCH_SCALE, qw, INV_ARCH_SCALE);
      // Right corner quoin
      ctx.fillStyle = shadeColor(qBase, -5);
      ctx.fillRect(rx + rw - 0.8 - qw, qy, qw, 3.6);
      ctx.fillStyle = qDark;
      ctx.fillRect(rx + rw - 0.8 - qw, qy + 3.6 - INV_ARCH_SCALE, qw, INV_ARCH_SCALE);
    }
  }

  // Top-left sunlight bevel & cool right-side shade
  ctx.fillStyle = SUN_EDGE_RGBA;
  ctx.fillRect(rx + INV_ARCH_SCALE, ry + INV_ARCH_SCALE, 1.5, rh - 1.5);
  ctx.fillStyle = SHADOW_SOFT_RGBA;
  ctx.fillRect(rx + rw - 4, ry + INV_ARCH_SCALE, 3.5, rh - 1.5);

  // Soft 1px architectural outline
  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = INV_ARCH_SCALE;
  const inset = INV_ARCH_SCALE * 0.5;
  ctx.strokeRect(rx + inset, ry + inset, rw - INV_ARCH_SCALE, rh - INV_ARCH_SCALE);
}

/**
 * Draws a crisp recessed window with wood/stone lintel & sill, soft dark-slate glass (#2c3745),
 * low-contrast casement mullions (never stark black/white checkerboard behind rider name badges),
 * optional open or closed slatted shutters, and wrought-iron rail.
 */
function drawWindow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: {
    frameColor?: string;
    glassColor?: string;
    shutterColor?: string;
    closedShutters?: boolean;
    sillColor?: string;
    lintelColor?: string;
    arched?: boolean;
    mullions?: boolean;
    ironRail?: boolean;
    warmGlint?: boolean;
  } = {}
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.round(h * 2) * 0.5;
  // Soften frame and glass tones so upper-story windows never create stark black/white checkerboards
  const frameCol = calmFacadeColor(opts.frameColor ?? '#c8c2b8', 0.25, 190);
  const glassCol = calmFacadeColor(opts.glassColor ?? '#2c3745', 0.12, 76);
  const mullionCol = shadeColor(glassCol, 24);

  // Top stone/wood lintel with subtle keystone bevel
  if (opts.lintelColor && !opts.arched) {
    const lintelCol = calmFacadeColor(opts.lintelColor, 0.22, 188);
    ctx.fillStyle = lintelCol;
    ctx.fillRect(rx - 1, ry - 1.8, rw + 2, 1.8);
    ctx.fillStyle = SUN_EDGE_RGBA;
    ctx.fillRect(rx - 1, ry - 1.8, rw + 2, INV_ARCH_SCALE);
  }

  // Optional open side shutters with fine native-DPR louver slats
  if (opts.shutterColor && !opts.closedShutters) {
    const sw = Math.max(2.8, Math.round(rw * 0.42 * 2) * 0.5);
    const shCol = calmFacadeColor(opts.shutterColor, 0.2, 175);
    const shDark = shadeColor(shCol, -12);
    // Left shutter
    ctx.fillStyle = shCol;
    ctx.fillRect(rx - sw - 0.8, ry, sw, rh);
    ctx.fillStyle = shDark;
    for (let ly = ry + 1.5; ly < ry + rh - 1; ly += 1.6) {
      ctx.fillRect(rx - sw - 0.2, ly, sw - 1, INV_ARCH_SCALE);
    }
    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = INV_ARCH_SCALE;
    ctx.strokeRect(rx - sw - 0.8, ry, sw, rh);

    // Right shutter
    ctx.fillStyle = shadeColor(shCol, -5);
    ctx.fillRect(rx + rw + 0.8, ry, sw, rh);
    ctx.fillStyle = shDark;
    for (let ly = ry + 1.5; ly < ry + rh - 1; ly += 1.6) {
      ctx.fillRect(rx + rw + 1.3, ly, sw - 1, INV_ARCH_SCALE);
    }
    ctx.strokeRect(rx + rw + 0.8, ry, sw, rh);
  }

  // Closed louvered shutters variant
  if (opts.closedShutters && opts.shutterColor) {
    const shCol = calmFacadeColor(opts.shutterColor, 0.2, 175);
    const shDark = shadeColor(shCol, -13);
    ctx.fillStyle = frameCol;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.fillStyle = shCol;
    ctx.fillRect(rx + 0.8, ry + 0.8, rw - 1.6, rh - 1.6);
    ctx.fillStyle = shDark;
    for (let ly = ry + 2; ly < ry + rh - 1.5; ly += 1.6) {
      ctx.fillRect(rx + 1.5, ly, rw - 3, INV_ARCH_SCALE);
    }
    // Center seam
    ctx.fillRect(rx + rw * 0.5 - INV_ARCH_SCALE * 0.5, ry + 0.8, INV_ARCH_SCALE, rh - 1.6);
    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = INV_ARCH_SCALE;
    ctx.strokeRect(rx, ry, rw, rh);
  } else {
    // Frame + recessed soft dark-slate glass
    ctx.fillStyle = frameCol;
    if (opts.arched) {
      const r = rw / 2;
      ctx.beginPath();
      ctx.arc(rx + r, ry + r, r, Math.PI, 0);
      ctx.lineTo(rx + rw, ry + rh);
      ctx.lineTo(rx, ry + rh);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = glassCol;
      ctx.beginPath();
      ctx.arc(rx + r, ry + r, Math.max(1, r - 1.1), Math.PI, 0);
      ctx.lineTo(rx + rw - 1.1, ry + rh - 0.9);
      ctx.lineTo(rx + 1.1, ry + rh - 0.9);
      ctx.closePath();
      ctx.fill();

      // Subtle glass reflection
      ctx.fillStyle = opts.warmGlint
        ? 'rgba(225, 202, 162, 0.18)'
        : 'rgba(182, 204, 224, 0.16)';
      ctx.fillRect(rx + 1.8, ry + r * 0.68, 0.8, Math.max(2, rh * 0.35));
    } else {
      ctx.fillRect(rx, ry, rw, rh);
      ctx.fillStyle = glassCol;
      ctx.fillRect(rx + 0.9, ry + 0.9, rw - 1.8, rh - 1.8);
      // Top recess cast shadow
      ctx.fillStyle = 'rgba(16, 18, 28, 0.34)';
      ctx.fillRect(rx + 0.9, ry + 0.9, rw - 1.8, 1.5);
      // Subtle warm/sky highlight reflection
      ctx.fillStyle = opts.warmGlint
        ? 'rgba(228, 206, 162, 0.18)'
        : 'rgba(185, 208, 228, 0.17)';
      ctx.fillRect(rx + 1.8, ry + 2.4, 0.8, Math.max(2, (rh - 4) * 0.5));
      ctx.fillRect(rx + 2.6, ry + 2.4, Math.max(1, (rw - 4) * 0.32), 0.7);
    }

    // Soft low-contrast casement mullions (avoids harsh high-contrast grid behind name badges)
    if (opts.mullions !== false && rw >= 6 && rh >= 7) {
      ctx.fillStyle = mullionCol;
      ctx.fillRect(rx + rw * 0.5 - INV_ARCH_SCALE * 0.5, ry + 0.9, INV_ARCH_SCALE, rh - 1.8);
      ctx.fillRect(rx + 0.9, ry + rh * 0.46, rw - 1.8, INV_ARCH_SCALE);
    }
    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = INV_ARCH_SCALE;
    if (!opts.arched) {
      ctx.strokeRect(rx, ry, rw, rh);
    }
  }

  // Optional wrought-iron Juliette railing with fine balusters
  if (opts.ironRail) {
    const railY = ry + rh - 4.5;
    ctx.fillStyle = '#282a34';
    ctx.fillRect(rx - 1.5, railY, rw + 3, 0.8);
    ctx.fillRect(rx - 1.5, ry + rh - 0.8, rw + 3, 0.8);
    for (let bx = rx - 0.8; bx <= rx + rw + 0.8; bx += 2.2) {
      ctx.fillRect(bx, railY, INV_ARCH_SCALE, 4.5);
    }
  }

  // Window sill + under-sill shadow
  ctx.fillStyle = calmFacadeColor(opts.sillColor ?? shadeColor(frameCol, -10), 0.2);
  ctx.fillRect(rx - 1, ry + rh, rw + 2, 1.6);
  ctx.fillStyle = SHADOW_SOFT_RGBA;
  ctx.fillRect(rx - 1, ry + rh + 1.6, rw + 2, 1.6);
}

/**
 * Draws a large multi-pane storefront / pub / café window with kickboard below and soft dark-slate glass panes.
 */
function drawShopfrontWindow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  frameColor: string,
  glassColor: string = '#2a3542',
  panes: number = 3,
  warmInterior: boolean = false
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.round(h * 2) * 0.5;
  const calmedFrame = calmFacadeColor(frameColor, 0.22, 190);
  const calmedGlass = calmFacadeColor(glassColor, 0.12, 74);

  // Outer timber/painted frame
  fillAndOutlineRect(ctx, rx, ry, rw, rh, calmedFrame);
  // Recessed soft dark-slate glass
  ctx.fillStyle = calmedGlass;
  ctx.fillRect(rx + 1.4, ry + 1.4, rw - 2.8, rh - 2.8);
  // Subtle warm interior hint along lower half
  if (warmInterior) {
    ctx.fillStyle = 'rgba(208, 170, 114, 0.13)';
    ctx.fillRect(rx + 1.4, ry + rh * 0.52, rw - 2.8, rh * 0.45 - 1.4);
  }
  // Top shadow recess
  ctx.fillStyle = 'rgba(14, 16, 26, 0.36)';
  ctx.fillRect(rx + 1.4, ry + 1.4, rw - 2.8, 1.8);

  // Vertical mullions & subtle reflection glints per pane
  const paneW = (rw - 2.8) / Math.max(1, panes);
  const mullionCol = shadeColor(calmedFrame, -16);
  for (let i = 0; i < panes; i++) {
    const px = rx + 1.4 + i * paneW;
    if (i > 0) {
      ctx.fillStyle = mullionCol;
      ctx.fillRect(px, ry + 1.4, INV_ARCH_SCALE, rh - 2.8);
    }
    ctx.fillStyle = 'rgba(195, 214, 232, 0.17)';
    ctx.fillRect(px + 1.6, ry + 3.2, 0.8, Math.max(3, rh * 0.38));
    ctx.fillRect(px + 2.4, ry + 3.2, 1.6, 0.7);
  }
  // Transom horizontal bar
  if (rh >= 12) {
    ctx.fillStyle = mullionCol;
    ctx.fillRect(rx + 1.4, ry + rh * 0.33, rw - 2.8, INV_ARCH_SCALE);
  }
  // Moulded sill
  ctx.fillStyle = shadeColor(calmedFrame, -12);
  ctx.fillRect(rx - 1, ry + rh, rw + 2, 1.8);
}

/**
 * Draws a faded, low-contrast shop/pub fascia signboard above storefronts (muted so rider badges pop).
 */
function drawFasciaSignboard(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  boardColor: string,
  trimColor: string,
  letterColor: string = 'rgba(225, 216, 198, 0.42)'
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.max(5.5, Math.round(h * 2) * 0.5);
  const calmedBoard = calmFacadeColor(boardColor, 0.24, 150);
  const calmedTrim = calmFacadeColor(trimColor, 0.24, 185);

  // Soft drop shadow beneath board
  ctx.fillStyle = SHADOW_SOFT_RGBA;
  ctx.fillRect(rx + 1, ry + rh, rw - 1, 1.6);

  fillAndOutlineRect(ctx, rx, ry, rw, rh, calmedBoard);
  ctx.fillStyle = calmedTrim;
  ctx.fillRect(rx + 0.8, ry + 0.8, rw - 1.6, INV_ARCH_SCALE);
  ctx.fillRect(rx + 0.8, ry + rh - 0.8 - INV_ARCH_SCALE, rw - 1.6, INV_ARCH_SCALE);

  // Subtle faded 1px signage ticks
  ctx.fillStyle = letterColor;
  const midY = ry + rh * 0.5 - 0.4;
  for (let lx = rx + 5; lx < rx + rw - 6; lx += 4.2) {
    const segW = (Math.round(lx * 7) % 3 === 0) ? 2.6 : 1.8;
    ctx.fillRect(lx, midY, segW, 0.8);
    if (((Math.round(lx + ry)) & 3) === 0 && rh >= 6.5) {
      ctx.fillRect(lx, midY - 0.7, 0.8, 1.6);
    }
  }
}

/**
 * Draws a recessed ground-floor doorway (~34-40px tall at ~1.9x scale, matching ~36-40px standing spectators)
 * seated cleanly on `groundY` with recessed jambs, threshold stone, panelled leaf, and optional transom window.
 */
function drawDoorway(
  ctx: CanvasRenderingContext2D,
  x: number,
  groundY: number,
  w: number,
  h: number,
  doorColor: string,
  trimColor: string,
  arched: boolean = false,
  transom: boolean = false
): void {
  const rx = Math.round(x * 2) * 0.5;
  // Ensure doorway template height is at least 18.5 units so at ~1.9x scale every doorway stands ~35-40px tall
  const effectiveH = Math.max(18.5, h);
  const ry = Math.round((groundY - effectiveH) * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = groundY - ry;
  const calmedDoor = calmFacadeColor(doorColor, 0.18, 155);
  const calmedTrim = calmFacadeColor(trimColor, 0.2, 188);

  if (arched) {
    const r = rw / 2;
    ctx.fillStyle = calmedTrim;
    ctx.beginPath();
    ctx.arc(rx + r, ry + r, r + 1.4, Math.PI, 0);
    ctx.lineTo(rx + rw + 1.4, groundY);
    ctx.lineTo(rx - 1.4, groundY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = calmedDoor;
    ctx.beginPath();
    ctx.arc(rx + r, ry + r, r, Math.PI, 0);
    ctx.lineTo(rx + rw, groundY);
    ctx.lineTo(rx, groundY);
    ctx.closePath();
    ctx.fill();

    // Inner recessed arch shadow & plank seam
    ctx.fillStyle = 'rgba(18, 16, 28, 0.32)';
    ctx.fillRect(rx + 0.8, ry + r, rw - 1.6, 1.5);
    ctx.fillStyle = shadeColor(calmedDoor, -12);
    ctx.fillRect(rx + r - INV_ARCH_SCALE * 0.5, ry + 1, INV_ARCH_SCALE, rh - 2);
    const panelY = ry + r + 2;
    const panelH = Math.max(3, (groundY - panelY - 3) * 0.44);
    ctx.fillRect(rx + 1.8, panelY, rw - 3.6, panelH);
    ctx.fillRect(rx + 1.8, panelY + panelH + 1.4, rw - 3.6, panelH);
    // Latch handle
    ctx.fillStyle = shadeColor(calmedTrim, 18);
    ctx.fillRect(rx + rw - 2.6, ry + rh * 0.56, 0.9, 1.6);
  } else {
    ctx.fillStyle = calmedTrim;
    ctx.fillRect(rx - 1.2, ry - 1.6, rw + 2.4, rh + 1.6);
    ctx.fillStyle = calmedDoor;
    ctx.fillRect(rx, ry, rw, rh);
    // Recessed top & left jamb shadow
    ctx.fillStyle = 'rgba(16, 14, 24, 0.34)';
    ctx.fillRect(rx + 0.8, ry, rw - 1.6, 1.6);
    ctx.fillRect(rx + 0.8, ry, 0.9, rh - 1);

    let panelTop = ry + 2.5;
    if (transom && rh >= 17) {
      ctx.fillStyle = '#2d3846';
      ctx.fillRect(rx + 1.4, ry + 1.4, rw - 2.8, 3.2);
      ctx.fillStyle = shadeColor(calmedTrim, -10);
      ctx.fillRect(rx + rw * 0.5 - INV_ARCH_SCALE * 0.5, ry + 1.4, INV_ARCH_SCALE, 3.2);
      ctx.fillRect(rx + 1, ry + 4.6, rw - 2, 0.8);
      ctx.fillStyle = 'rgba(195, 214, 232, 0.18)';
      ctx.fillRect(rx + 2.2, ry + 1.9, 1.8, 0.9);
      panelTop = ry + 6.4;
    }
    // Fine 2x2 or upper/lower recessed door panels
    const panelDark = shadeColor(calmedDoor, -12);
    const panelHi = shadeColor(calmedDoor, 7);
    const pH = Math.max(3, (groundY - panelTop - 3.6) * 0.44);
    const pW = rw - 3.2;
    ctx.fillStyle = panelDark;
    ctx.fillRect(rx + 1.6, panelTop, pW, pH);
    ctx.fillRect(rx + 1.6, panelTop + pH + 1.4, pW, pH);
    ctx.fillStyle = panelHi;
    ctx.fillRect(rx + 1.6, panelTop + pH - INV_ARCH_SCALE, pW, INV_ARCH_SCALE);
    ctx.fillRect(rx + 1.6, panelTop + pH * 2 + 1.4 - INV_ARCH_SCALE, pW, INV_ARCH_SCALE);

    // Brass/iron handle plate
    ctx.fillStyle = shadeColor(calmedTrim, 16);
    ctx.fillRect(rx + rw - 2.5, ry + rh * 0.55, 0.9, 1.8);

    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = INV_ARCH_SCALE;
    ctx.strokeRect(rx, ry, rw, rh);
  }

  // Stone threshold step
  ctx.fillStyle = shadeColor(calmedTrim, -11);
  ctx.fillRect(rx - 1.8, groundY - 1.6, rw + 3.6, 1.6);
  ctx.fillStyle = SUN_EDGE_RGBA;
  ctx.fillRect(rx - 1.8, groundY - 1.6, rw + 3.6, INV_ARCH_SCALE);
}

/**
 * Draws a low-positioned muted café/shop awning with a crisp cast shadow beneath.
 */
function drawAwning(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  colorA: string,
  colorB: string
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.round(h * 2) * 0.5;
  const stripeW = 3.2;
  const colA = calmFacadeColor(colorA, 0.22, 185);
  const colB = calmFacadeColor(colorB, 0.25, 195);

  // Crisp cast shadow beneath awning onto wall
  drawCastShadowBand(ctx, rx + 0.8, ry + rh, rw - 1.6, 4.5);

  let idx = 0;
  for (let sx = 0; sx < rw; sx += stripeW, idx++) {
    const sw = Math.min(stripeW, rw - sx);
    const isA = (idx & 1) === 0;
    const c = isA ? colA : colB;
    ctx.fillStyle = c;
    ctx.fillRect(rx + sx, ry, sw, rh - 1.2);
    // Scalloped valance bottom edge
    ctx.fillStyle = shadeColor(c, -15);
    ctx.fillRect(rx + sx, ry + rh - 1.6, sw, 1.6);
  }

  ctx.fillStyle = SUN_EDGE_RGBA;
  ctx.fillRect(rx, ry, rw, INV_ARCH_SCALE);

  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = INV_ARCH_SCALE;
  ctx.strokeRect(rx, ry, rw, rh);
}

/**
 * Draws a deep shaded storefront / pub verandah with pitched or bullnose roof, vertical ribs
 * or awning stripes, crisp cast shadow, valance, and thin support posts down to `groundY`.
 */
function drawVerandah(
  ctx: CanvasRenderingContext2D,
  x: number,
  roofTopY: number,
  w: number,
  roofH: number,
  groundY: number,
  opts: {
    roofColor: string;
    stripeColor?: string;
    postColor: string;
    style?: 'corrugated' | 'bullnose' | 'striped' | 'timber';
    postCount?: number;
  }
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(roofTopY * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const rh = Math.max(6.5, Math.round(roofH * 2) * 0.5);
  const style = opts.style ?? 'corrugated';
  const posts = Math.max(2, opts.postCount ?? 4);
  const roofCol = calmFacadeColor(opts.roofColor, 0.2, 185);
  const postCol = calmFacadeColor(opts.postColor, 0.2, 180);

  // Deep shaded recess cast across storefront wall beneath the verandah roof
  drawCastShadowBand(ctx, rx + 1.5, ry + rh, rw - 3, 5);
  // Subtle broader verandah under-shade wash
  ctx.fillStyle = 'rgba(20, 18, 28, 0.12)';
  ctx.fillRect(rx + 1.5, ry + rh + 5, rw - 3, Math.max(0, groundY - (ry + rh + 5)));

  // Thin vertical verandah posts down to groundY with corner fretwork brackets
  for (let i = 0; i < posts; i++) {
    const t = posts === 1 ? 0.5 : i / (posts - 1);
    const px = rx + 3.5 + t * (rw - 9);
    const postH = Math.max(4, groundY - (ry + rh));
    // Soft shadow to right of post
    ctx.fillStyle = SHADOW_SOFT_RGBA;
    ctx.fillRect(px + 1.6, ry + rh, 1.5, postH);
    // Post shaft
    ctx.fillStyle = postCol;
    ctx.fillRect(px, ry + rh, 1.6, postH);
    ctx.fillStyle = shadeColor(postCol, 14);
    ctx.fillRect(px, ry + rh, 0.7, postH);
    // Post base plinth block
    ctx.fillStyle = shadeColor(postCol, -13);
    ctx.fillRect(px - 0.7, groundY - 2.6, 3, 2.6);
    // Decorative corner fretwork brackets
    ctx.fillStyle = shadeColor(postCol, -9);
    if (i > 0) ctx.fillRect(px - 2, ry + rh, 2, 1.6);
    if (i < posts - 1) ctx.fillRect(px + 1.6, ry + rh, 2, 1.6);
  }

  // Verandah roof canopy
  if (style === 'striped' && opts.stripeColor) {
    const stripeCol = calmFacadeColor(opts.stripeColor, 0.24, 195);
    const stripeW = 3.6;
    let idx = 0;
    for (let sx = 0; sx < rw; sx += stripeW, idx++) {
      const sw = Math.min(stripeW, rw - sx);
      const isA = (idx & 1) === 0;
      const c = isA ? roofCol : stripeCol;
      ctx.fillStyle = c;
      ctx.fillRect(rx + sx, ry, sw, rh);
      ctx.fillStyle = shadeColor(c, -16);
      ctx.fillRect(rx + sx, ry + rh - 1.6, sw, 1.6);
    }
  } else {
    ctx.fillStyle = roofCol;
    ctx.fillRect(rx, ry, rw, rh);
    if (style === 'bullnose') {
      ctx.fillStyle = shadeColor(roofCol, 14);
      ctx.fillRect(rx + 0.8, ry + 0.8, rw - 1.6, 1.8);
      ctx.fillStyle = shadeColor(roofCol, -13);
      ctx.fillRect(rx + 0.8, ry + rh - 2.4, rw - 1.6, 2.4);
    } else {
      ctx.fillStyle = shadeColor(roofCol, 10);
      ctx.fillRect(rx + 0.8, ry + 0.8, rw - 1.6, Math.max(1.8, rh * 0.44));
    }
    // Fine vertical corrugated iron ribs or timber seams
    const ribStep = style === 'timber' ? 4.5 : 2.2;
    const ribDark = shadeColor(roofCol, -15);
    const ribHi = shadeColor(roofCol, 11);
    for (let cx = rx + 1.5; cx < rx + rw - 1.5; cx += ribStep) {
      ctx.fillStyle = ribDark;
      ctx.fillRect(cx, ry + 0.8, INV_ARCH_SCALE, rh - 1.6);
      if (style === 'corrugated' || style === 'bullnose') {
        ctx.fillStyle = ribHi;
        ctx.fillRect(cx + INV_ARCH_SCALE, ry + 0.8, INV_ARCH_SCALE, rh - 2.2);
      }
    }
    // Eave fascia trim
    ctx.fillStyle = shadeColor(roofCol, -20);
    ctx.fillRect(rx, ry + rh - 1.6, rw, 1.6);
  }

  // Top-left sunlit roof rim & outline
  ctx.fillStyle = SUN_EDGE_RGBA;
  ctx.fillRect(rx, ry, rw, INV_ARCH_SCALE);
  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = INV_ARCH_SCALE;
  ctx.strokeRect(rx, ry, rw, rh);
}

/**
 * Draws a pitched sloped roof with eaves, fine native-DPR tile/slate/corrugated texture,
 * eave rafter shadow accents, and a crisp cast shadow (sitting above the 45-85px name-badge band).
 */
function drawPitchedRoof(
  ctx: CanvasRenderingContext2D,
  x: number,
  eaveY: number,
  w: number,
  roofH: number,
  roofColor: string,
  style: 'slate' | 'terracotta' | 'timber' | 'hipped' | 'corrugated' = 'slate',
  overhang: number = 4
): void {
  const lx = Math.round((x - overhang) * 2) * 0.5;
  const rx = Math.round((x + w + overhang) * 2) * 0.5;
  const ry = Math.round(eaveY * 2) * 0.5;
  const topY = Math.round((eaveY - roofH) * 2) * 0.5;
  const calmedRoof = calmFacadeColor(roofColor, 0.16, 178);
  const inset =
    style === 'hipped' || style === 'corrugated'
      ? Math.round(w * 0.2)
      : Math.round(w * 0.1);

  // Crisp cast shadow beneath eave on wall
  drawCastShadowBand(ctx, x, ry, w, overhang >= 5 ? 5.5 : 4.5);

  ctx.beginPath();
  ctx.moveTo(lx, ry);
  ctx.lineTo(x + inset, topY);
  ctx.lineTo(x + w - inset, topY);
  ctx.lineTo(rx, ry);
  ctx.closePath();
  ctx.fillStyle = calmedRoof;
  ctx.fill();

  // Sunlit left slope highlight, shaded right slope & fine native-DPR roof tile/rib courses
  if (typeof ctx.clip === 'function') {
    ctx.save();
    ctx.clip();
    ctx.fillStyle = shadeColor(calmedRoof, 10);
    ctx.fillRect(lx, topY, (rx - lx) * 0.45, roofH);
    ctx.fillStyle = shadeColor(calmedRoof, -10);
    ctx.fillRect(lx + (rx - lx) * 0.66, topY, (rx - lx) * 0.34, roofH);

    if (style === 'corrugated') {
      const ribDark = shadeColor(calmedRoof, -15);
      const ribHi = shadeColor(calmedRoof, 11);
      for (let tx = lx + 1.5; tx < rx - 1; tx += 2.2) {
        ctx.fillStyle = ribDark;
        ctx.fillRect(tx, topY, INV_ARCH_SCALE, roofH);
        ctx.fillStyle = ribHi;
        ctx.fillRect(tx + INV_ARCH_SCALE, topY, INV_ARCH_SCALE, roofH);
      }
      ctx.fillStyle = shadeColor(calmedRoof, -12);
      ctx.fillRect(lx, topY + roofH * 0.5, rx - lx, INV_ARCH_SCALE);
    } else {
      const lineCol = shadeColor(calmedRoof, -15);
      const hiCol = shadeColor(calmedRoof, 13);
      const rowStep = style === 'terracotta' ? 2.6 : 3.2;
      let row = 0;
      for (let cy = topY + 2.2; cy < ry - 1.2; cy += rowStep, row++) {
        ctx.fillStyle = lineCol;
        ctx.fillRect(lx, cy, rx - lx, INV_ARCH_SCALE);
        if (style === 'terracotta') {
          for (let tx = lx + ((row & 1) ? 2 : 0); tx < rx; tx += 4) {
            ctx.fillStyle = hiCol;
            ctx.fillRect(tx, cy - 1.4, 1.5, 1.3);
          }
        } else if (style === 'slate' || style === 'hipped') {
          for (let tx = lx + ((row & 1) ? 2.5 : 0); tx < rx; tx += 5) {
            ctx.fillStyle = lineCol;
            ctx.fillRect(tx, cy - rowStep + INV_ARCH_SCALE, INV_ARCH_SCALE, rowStep - INV_ARCH_SCALE);
          }
        }
      }
    }
    ctx.restore();
  }

  // Ridge cap & eave fascia with subtle rafter-tail teeth under wide eaves
  ctx.fillStyle = shadeColor(calmedRoof, 16);
  ctx.fillRect(x + inset, topY, Math.max(2, w - inset * 2), 1.6);
  ctx.fillStyle = shadeColor(calmedRoof, -20);
  ctx.fillRect(lx, ry - 1.6, rx - lx, 1.6);
  if (overhang >= 4) {
    ctx.fillStyle = shadeColor(calmedRoof, -26);
    for (let tx = lx + 3; tx < rx - 3; tx += 6) {
      ctx.fillRect(tx, ry, 1.2, 1.2);
    }
  }

  // Soft 1px outline
  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = INV_ARCH_SCALE;
  ctx.beginPath();
  ctx.moveTo(lx, ry);
  ctx.lineTo(x + inset, topY);
  ctx.lineTo(x + w - inset, topY);
  ctx.lineTo(rx, ry);
  ctx.closePath();
  ctx.stroke();
}

/**
 * Draws a front-facing triangular gable roof with underside shadow and crisp bargeboards.
 */
function drawFrontGable(
  ctx: CanvasRenderingContext2D,
  x: number,
  eaveY: number,
  w: number,
  gableH: number,
  wallColor: string,
  roofTrimColor: string,
  overhang: number = 6,
  texture: 'timber' | 'clapboard' | 'plaster' | 'brick' = 'timber'
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(eaveY * 2) * 0.5;
  const midX = x + w * 0.5;
  const peakY = eaveY - gableH;
  const calmedWall = calmFacadeColor(wallColor, 0.22, 198);
  const calmedTrim = calmFacadeColor(roofTrimColor, 0.16, 175);

  // Subtle horizontal eave shadow where gable meets wall below
  drawCastShadowBand(ctx, rx, ry, w, 3.5);

  // Gable triangle wall
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(rx, ry);
  ctx.lineTo(midX, peakY);
  ctx.lineTo(rx + w, ry);
  ctx.closePath();
  ctx.fillStyle = calmedWall;
  ctx.fill();
  ctx.clip();

  if (texture === 'timber' || texture === 'clapboard' || texture === 'brick') {
    ctx.fillStyle = shadeColor(calmedWall, -9);
    for (let ly = peakY + 2.5; ly < ry; ly += 2.5) {
      ctx.fillRect(rx, ly, w, INV_ARCH_SCALE);
    }
  }
  ctx.fillStyle = 'rgba(22, 20, 34, 0.10)';
  ctx.fillRect(midX, peakY, w * 0.5, gableH);
  // Crisp cast shadow underneath gable bargeboards
  ctx.strokeStyle = CAST_SHADOW_RGBA;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(rx, ry + 1);
  ctx.lineTo(midX, peakY + 2.5);
  ctx.lineTo(rx + w, ry + 1);
  ctx.stroke();
  ctx.restore();

  // Overhanging thick bargeboards / roof slopes
  const slopeDy = (gableH / (w / 2)) * overhang;
  ctx.strokeStyle = calmedTrim;
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'square';
  ctx.beginPath();
  ctx.moveTo(rx - overhang, ry + slopeDy);
  ctx.lineTo(midX, peakY - 0.8);
  ctx.lineTo(rx + w + overhang, ry + slopeDy);
  ctx.stroke();

  // Sunlit left roof rim
  ctx.strokeStyle = shadeColor(calmedTrim, 16);
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(rx - overhang, ry + slopeDy - 1.6);
  ctx.lineTo(midX, peakY - 2);
  ctx.stroke();

  // Soft outer 1px outline
  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = INV_ARCH_SCALE;
  ctx.beginPath();
  ctx.moveTo(rx - overhang - 0.6, ry + slopeDy - 1.6);
  ctx.lineTo(midX, peakY - 2.4);
  ctx.lineTo(rx + w + overhang + 0.6, ry + slopeDy - 1.6);
  ctx.stroke();
}

/**
 * Draws a decorative cornice parapet roofline (for 2-story corner hotels, false-front Outback pubs,
 * and town commercial buildings) with corbel dentils and a crisp shadow band underneath.
 */
function drawParapetCornice(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  w: number,
  parapetH: number,
  wallColor: string,
  trimColor: string,
  pediment: boolean = false
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(topY * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const ph = Math.max(5.5, Math.round(parapetH * 2) * 0.5);
  const calmedWall = calmFacadeColor(wallColor, 0.22, 198);
  const calmedTrim = calmFacadeColor(trimColor, 0.2, 190);

  fillAndOutlineRect(ctx, rx, ry, rw, ph, calmedWall);
  // Top coping ledge
  fillAndOutlineRect(ctx, rx - 1.6, ry - 1.8, rw + 3.2, 2.4, calmedTrim);
  ctx.fillStyle = SUN_EDGE_RGBA;
  ctx.fillRect(rx - 1.6, ry - 1.8, rw + 3.2, INV_ARCH_SCALE);

  // Decorative recessed parapet panel + dentil corbels
  ctx.fillStyle = shadeColor(calmedWall, -9);
  ctx.fillRect(rx + 3.5, ry + 1.6, rw - 7, Math.max(2, ph - 3.2));
  ctx.fillStyle = shadeColor(calmedTrim, -10);
  for (let dx = rx + 3; dx < rx + rw - 3; dx += 4.5) {
    ctx.fillRect(dx, ry + ph - 1.2, 1.8, 1.2);
  }

  // Optional centered curved/stepped hotel pediment
  if (pediment) {
    const pw = Math.round(rw * 0.36);
    const px = rx + (rw - pw) * 0.5;
    fillAndOutlineRect(ctx, px, ry - 6.5, pw, 5.5, calmedWall);
    fillAndOutlineRect(ctx, px - 1, ry - 7.5, pw + 2, 1.8, calmedTrim);
  }

  // Crisp cast shadow beneath cornice ledge onto upper wall
  drawCastShadowBand(ctx, rx, ry + ph, rw, 4.5);
}

/**
 * Draws a Flemish/Dutch stepped gable roof (Northern Classics & historic European town buildings).
 */
function drawSteppedGable(
  ctx: CanvasRenderingContext2D,
  x: number,
  eaveY: number,
  w: number,
  gableH: number,
  wallColor: string,
  copingColor: string,
  steps: number = 4
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(eaveY * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const stepH = Math.max(3.5, gableH / steps);
  const calmedWall = calmFacadeColor(wallColor, 0.22, 198);
  const calmedCoping = calmFacadeColor(copingColor, 0.2, 192);

  drawCastShadowBand(ctx, rx, ry, rw, 3.5);

  for (let i = 0; i < steps; i++) {
    const inset = (rw * 0.42 * i) / steps;
    const sw = Math.max(7, rw - inset * 2);
    const sx = rx + inset;
    const sy = ry - (i + 1) * stepH;
    fillAndOutlineRect(ctx, sx, sy, sw, stepH + 0.8, calmedWall);
    // Stone coping cap on each step
    ctx.fillStyle = calmedCoping;
    ctx.fillRect(sx - 0.8, sy, sw + 1.6, 1.6);
    ctx.fillStyle = SUN_EDGE_RGBA;
    ctx.fillRect(sx - 0.8, sy, sw + 1.6, INV_ARCH_SCALE);
  }
}

function drawChimney(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  pots: number = 0
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const rw = Math.round(w * 2) * 0.5;
  const calmedCol = calmFacadeColor(color, 0.18, 180);
  fillAndOutlineRect(ctx, rx, ry, rw, h, calmedCol);
  ctx.fillStyle = shadeColor(calmedCol, 12);
  ctx.fillRect(rx - 0.8, ry, rw + 1.6, 1.6);
  ctx.fillStyle = SHADOW_SOFT_RGBA;
  ctx.fillRect(rx + rw - 1.6, ry + 1.6, 1.6, Math.max(0, h - 1.6));
  if (pots > 0) {
    const potCol = '#936450';
    for (let i = 0; i < pots; i++) {
      const px = rx + 1 + i * 2.6;
      if (px + 1.8 > rx + rw) break;
      ctx.fillStyle = potCol;
      ctx.fillRect(px, ry - 2.6, 1.8, 2.6);
      ctx.fillStyle = shadeColor(potCol, -14);
      ctx.fillRect(px, ry - 2.6, 1.8, 0.8);
    }
  }
}

/**
 * Draws small rooftop / side architectural accents: galvanized water tank, pitched dormer,
 * or louvered attic vent.
 */
function drawRooftopAccent(
  ctx: CanvasRenderingContext2D,
  kind: 'water-tank' | 'dormer' | 'attic-vent',
  x: number,
  y: number,
  primaryColor: string,
  trimColor: string
): void {
  const rx = Math.round(x * 2) * 0.5;
  const ry = Math.round(y * 2) * 0.5;
  const pCol = calmFacadeColor(primaryColor, 0.2, 188);
  const tCol = calmFacadeColor(trimColor, 0.2, 185);
  if (kind === 'water-tank') {
    // Timber stand legs
    ctx.fillStyle = '#5e4b3c';
    ctx.fillRect(rx + 1, ry - 5, 1.8, 5);
    ctx.fillRect(rx + 11, ry - 5, 1.8, 5);
    ctx.fillRect(rx, ry - 6, 14, 1.6);
    // Corrugated galvanized cylinder
    fillAndOutlineRect(ctx, rx + 1, ry - 18, 12, 12, pCol);
    ctx.fillStyle = shadeColor(pCol, -13);
    for (let ly = ry - 16; ly < ry - 7; ly += 2) {
      ctx.fillRect(rx + 1.8, ly, 10.4, INV_ARCH_SCALE);
    }
    ctx.fillStyle = shadeColor(pCol, 15);
    ctx.fillRect(rx + 2, ry - 17, 1.8, 10);
    // Low conical lid
    ctx.fillStyle = tCol;
    ctx.fillRect(rx, ry - 19, 14, 1.6);
  } else if (kind === 'dormer') {
    fillAndOutlineRect(ctx, rx, ry - 10, 12, 10, pCol);
    drawWindow(ctx, rx + 3, ry - 8, 6, 6, { frameColor: tCol, mullions: true });
    drawFrontGable(ctx, rx - 1, ry - 10, 14, 5, pCol, tCol, 2, 'plaster');
  } else {
    // Louvered gable attic vent
    fillAndOutlineRect(ctx, rx, ry, 8, 6, tCol);
    ctx.fillStyle = '#2a323e';
    ctx.fillRect(rx + 0.8, ry + 0.8, 6.4, 4.4);
    ctx.fillStyle = shadeColor(tCol, -10);
    ctx.fillRect(rx + 0.8, ry + 2, 6.4, INV_ARCH_SCALE);
    ctx.fillRect(rx + 0.8, ry + 3.6, 6.4, INV_ARCH_SCALE);
  }
}

// ============================================================================
// Biome Variant Specifications (7 Distinct Procedural Variants x 10 Biomes = 70 Sprites)
// 4 Structural Archetypes per biome:
//   - Wide 1-story storefront / pub / cafe (w: 96-124px, h: 46-54px)
//   - Narrow 1.5-story gabled cottage / townhouse (w: 50-68px, h: 62-74px)
//   - Taller 2-story corner hotel / town building (w: 76-94px, h: 82-98px, <=72px in city)
//   - Low filler annex / weathered shed / workshop (w: 48-62px, h: 38-46px)
// ============================================================================

function buildAlpineVariants(): BuildingVariantMeta[] {
  const tuft = '#526542';

  const drawWideGasthofCafe = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; timber: string; roof: string; fascia: string; texture: 'plaster' | 'timber' }
  ) => {
    const roofH = 14;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#8b857a', 'stone', tuft);
    drawChimney(ctx, bx + w - 18, gy - h - 2, 7, 13, '#837d73', 1);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, opts.texture, {
      quoins: opts.texture === 'plaster' ? '#9e978b' : undefined,
    });
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'timber', 6);
    drawFasciaSignboard(ctx, bx + 10, gy - bodyH + 5, w - 20, 7, opts.fascia, opts.timber);
    drawShopfrontWindow(ctx, bx + 8, gy - 19, Math.round(w * 0.34), 14, '#cfc6b8', '#2a3442', 3, true);
    drawDoorway(ctx, bx + Math.round(w * 0.48), gy, 12, 19, '#573f2f', '#c7bfb1', false, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.64), gy - 19, Math.round(w * 0.28), 14, '#cfc6b8', '#2a3442', 2, true);
    drawVerandah(ctx, bx - 2, gy - 26, w + 4, 8, gy, {
      roofColor: opts.timber,
      postColor: shadeColor(opts.timber, -14),
      style: 'timber',
      postCount: 5,
    });
  };

  const drawNarrowChaletCottage = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { timber: string; stone: string; roof: string; shutter: string }
  ) => {
    const gableH = Math.round(h * 0.36);
    const bodyH = h - gableH;
    const stoneH = Math.round(bodyH * 0.46);
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.stone, -10), 'stone', tuft);
    drawChimney(ctx, bx + w - 14, eaveY - gableH + 5, 6, 14, shadeColor(opts.stone, -6));
    drawFacadeWall(ctx, bx, gy - stoneH, w, stoneH, opts.stone, 'stone');
    drawFacadeWall(ctx, bx, eaveY, w, bodyH - stoneH, opts.timber, 'timber');
    drawFrontGable(ctx, bx, eaveY, w, gableH, opts.timber, opts.roof, 6, 'timber');
    // Asymmetric ground door + shuttered window
    drawDoorway(ctx, bx + 9, gy, 11, 18, '#533b2c', '#bbb2a4', false);
    drawWindow(ctx, bx + w - 20, gy - 19, 10, 11, {
      frameColor: '#d0c8bb',
      shutterColor: opts.shutter,
      warmGlint: true,
    });
    // Upper gable + second-level windows
    drawWindow(ctx, bx + 11, eaveY + 6, 9, 10, { frameColor: '#d0c8bb', shutterColor: opts.shutter });
    drawWindow(ctx, bx + w - 20, eaveY + 6, 9, 10, {
      frameColor: '#d0c8bb',
      shutterColor: opts.shutter,
      closedShutters: true,
    });
    drawRooftopAccent(ctx, 'attic-vent', bx + Math.round(w / 2 - 4), eaveY - Math.round(gableH * 0.56), opts.timber, '#b7ae9f');
  };

  const drawTallAlpineHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { timber: string; stone: string; roof: string; shutter: string; pitched?: boolean }
  ) => {
    const roofH = Math.round(h * 0.28);
    const bodyH = h - roofH;
    const stoneH = Math.round(bodyH * 0.38);
    const eaveY = gy - bodyH;

    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.stone, -10), 'stone', tuft);
    drawChimney(ctx, bx + 12, gy - h + 3, 7, 15, '#8a847a', 1);
    drawFacadeWall(ctx, bx, gy - stoneH, w, stoneH, opts.stone, 'stone', { quoins: shadeColor(opts.stone, -14) });
    drawFacadeWall(ctx, bx, eaveY, w, bodyH - stoneH, opts.timber, opts.pitched ? 'plaster' : 'timber');

    if (opts.pitched) {
      drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'slate', 6);
      drawRooftopAccent(ctx, 'dormer', bx + Math.round(w * 0.44), eaveY - 4, opts.stone, '#4c464a');
    } else {
      drawFrontGable(ctx, bx, eaveY, w, roofH, opts.timber, opts.roof, 7, 'timber');
      drawWindow(ctx, bx + Math.round(w / 2 - 4), eaveY - Math.round(roofH * 0.55), 8, 8, {
        frameColor: '#cfc6b8',
      });
    }

    // Ground floor arched hotel entry & windows
    drawDoorway(ctx, bx + Math.round(w * 0.42), gy, 13, 20, '#50392a', '#b6aea0', true);
    drawWindow(ctx, bx + 9, gy - 21, 10, 11, { frameColor: '#d0c8bb', shutterColor: opts.shutter });
    drawWindow(ctx, bx + w - 19, gy - 21, 10, 11, { frameColor: '#d0c8bb', shutterColor: opts.shutter });

    // Second-story windows + cantilevered alpine balcony with flower boxes
    const uWinY = eaveY + 10;
    const cols = 3;
    for (let c = 0; c < cols; c++) {
      const wx = bx + 10 + (c * (w - 30)) / (cols - 1);
      drawWindow(ctx, wx, uWinY, 10, 12, {
        frameColor: '#d2c9bc',
        shutterColor: opts.shutter,
        warmGlint: c === 1,
      });
    }
    const balY = gy - stoneH - 2;
    drawCastShadowBand(ctx, bx, balY + 4, w, 5);
    fillAndOutlineRect(ctx, bx - 3, balY - 6, w + 6, 10, shadeColor(opts.timber, -14));
    for (let px = bx; px < bx + w; px += 4) {
      ctx.fillStyle = shadeColor(opts.timber, 4);
      ctx.fillRect(Math.round(px), balY - 5, 2, 7);
    }
    for (let fx = bx + 8; fx < bx + w - 14; fx += 22) {
      ctx.fillStyle = '#485d3d';
      ctx.fillRect(Math.round(fx), balY - 8, 12, 3);
      ctx.fillStyle = '#9e4d4d';
      ctx.fillRect(Math.round(fx + 2), balY - 9, 3, 2);
      ctx.fillRect(Math.round(fx + 7), balY - 9, 3, 2);
    }
  };

  return [
    {
      widthPx: 112,
      heightPx: 52,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideGasthofCafe(ctx, bx, gy, w, h, {
          wall: '#c7bfb0',
          timber: '#7b5d44',
          roof: '#49454c',
          fascia: '#4f5e4b',
          texture: 'plaster',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideGasthofCafe(ctx, bx, gy, w, h, {
          wall: '#88684c',
          timber: '#694e3a',
          roof: '#3f444c',
          fascia: '#6b4942',
          texture: 'timber',
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowChaletCottage(ctx, bx, gy, w, h, {
          timber: '#8a694d',
          stone: '#b8b2a6',
          roof: '#4a464c',
          shutter: '#4b5f4b',
        }),
    },
    {
      widthPx: 64,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowChaletCottage(ctx, bx, gy, w, h, {
          timber: '#725641',
          stone: '#a8a296',
          roof: '#564742',
          shutter: '#6c4942',
        }),
    },
    {
      widthPx: 86,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawTallAlpineHotel(ctx, bx, gy, w, h, {
          timber: '#8e6e52',
          stone: '#beb7aa',
          roof: '#45474e',
          shutter: '#475b66',
        }),
    },
    {
      widthPx: 80,
      heightPx: 88,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawTallAlpineHotel(ctx, bx, gy, w, h, {
          timber: '#c8c0b2',
          stone: '#a7a095',
          roof: '#49454b',
          shutter: '#4c5f4d',
          pitched: true,
        }),
    },
    {
      widthPx: 52,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low weathered alpine firewood barn / shed
        const roofH = 12;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#837d73', 'stone', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#745843', 'timber');
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#484549', 'timber', 5);
        drawDoorway(ctx, bx + 8, gy, 15, 19, '#574131', '#664d3a');
        // Stacked firewood niche on right
        fillAndOutlineRect(ctx, bx + 28, gy - 14, 18, 14, '#47362a');
        for (let ly = gy - 12; ly < gy - 1; ly += 3) {
          for (let lx = bx + 30; lx < bx + 44; lx += 4) {
            ctx.fillStyle = ((lx + ly) & 1) === 0 ? '#a4835e' : '#8d6d4c';
            ctx.fillRect(lx, ly, 3, 2);
          }
        }
      },
    },
  ];
}

function buildAridVariants(): BuildingVariantMeta[] {
  // Authentic Australian Outback & rural arid architecture:
  // Sun-bleached cream & dusty ochre walls, faded terracotta/ochre brick, weathered timber verandahs
  // with thin posts, and rusted/grey corrugated iron hipped & bullnose roofs (ZERO cool-grey boxes).
  const tuft = '#8d7a52';

  const drawOutbackPubStore = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: {
      wall: string;
      trim: string;
      roof: string;
      verandahRoof: string;
      fascia: string;
      texture: 'clapboard' | 'brick' | 'plaster';
      bullnose: boolean;
      waterTank?: boolean;
    }
  ) => {
    const roofH = 13;
    const bodyH = h - roofH;
    const mainW = opts.waterTank ? w - 14 : w;

    drawFoundationPlinth(ctx, bx, gy, mainW, '#968167', 'sandstone', tuft);
    drawChimney(ctx, bx + mainW - 18, gy - h - 2, 7, 13, '#9a6550', 1);
    drawFacadeWall(ctx, bx, gy - bodyH, mainW, bodyH, opts.wall, opts.texture, {
      quoins: opts.texture === 'plaster' ? '#b38d6b' : undefined,
      plinthBandColor: shadeColor(opts.wall, -13),
    });
    drawPitchedRoof(ctx, bx, gy - bodyH, mainW, roofH, opts.roof, 'corrugated', 4);

    // Faded pub / general store fascia signboard right above verandah roof
    drawFasciaSignboard(ctx, bx + 6, gy - bodyH + 4, mainW - 12, 7, opts.fascia, opts.trim);

    // Large paned pub / store windows + central recessed door
    const leftWinW = Math.round(mainW * 0.31);
    const rightWinW = Math.round(mainW * 0.3);
    drawShopfrontWindow(ctx, bx + 7, gy - 18, leftWinW, 13, opts.trim, '#2f353b', 3, true);
    drawDoorway(ctx, bx + Math.round(mainW * 0.44), gy, 12, 19, '#5e4434', opts.trim, false, true);
    drawShopfrontWindow(ctx, bx + mainW - rightWinW - 7, gy - 18, rightWinW, 13, opts.trim, '#2f353b', 3, false);

    // Deep shaded corrugated / bullnose verandah with thin timber posts
    drawVerandah(ctx, bx - 2, gy - 26, mainW + 4, 8, gy, {
      roofColor: opts.verandahRoof,
      postColor: '#6d5540',
      style: opts.bullnose ? 'bullnose' : 'corrugated',
      postCount: mainW >= 98 ? 5 : 4,
    });

    // Optional galvanized rainwater tank on timber stand beside building
    if (opts.waterTank) {
      drawFoundationPlinth(ctx, bx + mainW, gy, 14, '#8d7a64', 'sandstone', tuft);
      drawRooftopAccent(ctx, 'water-tank', bx + mainW, gy, '#888e90', '#6d7375');
    }
  };

  const drawOutbackCottage = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; trim: string; shutter?: string; texture: 'clapboard' | 'brick' }
  ) => {
    const gableH = Math.round(h * 0.34);
    const bodyH = h - gableH;
    const eaveY = gy - bodyH;

    drawFoundationPlinth(ctx, bx, gy, w, '#927e66', 'sandstone', tuft);
    drawChimney(ctx, bx + w - 13, eaveY - gableH + 4, 6, 14, '#9a6550', 1);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, opts.texture, {
      plinthBandColor: shadeColor(opts.wall, -13),
    });

    if (opts.texture === 'brick') {
      drawPitchedRoof(ctx, bx, eaveY, w, gableH, opts.roof, 'corrugated', 5);
    } else {
      drawFrontGable(ctx, bx, eaveY, w, gableH, opts.wall, opts.roof, 5, 'clapboard');
      drawRooftopAccent(ctx, 'attic-vent', bx + Math.round(w / 2 - 4), eaveY - Math.round(gableH * 0.54), opts.wall, opts.trim);
    }

    // Asymmetric doorway + tall sash windows + shallow verandah awning
    drawDoorway(ctx, bx + 9, gy, 11, 18, '#5f4434', opts.trim, false, true);
    drawWindow(ctx, bx + w - 21, gy - 20, 11, 12, {
      frameColor: opts.trim,
      shutterColor: opts.shutter,
      warmGlint: true,
    });
    drawWindow(ctx, bx + 11, eaveY + 8, 9, 10, {
      frameColor: opts.trim,
      shutterColor: opts.shutter,
    });
    drawWindow(ctx, bx + w - 20, eaveY + 8, 9, 10, {
      frameColor: opts.trim,
      shutterColor: opts.shutter,
      closedShutters: true,
    });
    // Ground-floor narrow bullnose porch canopy
    drawVerandah(ctx, bx - 1, gy - 25, w + 2, 6, gy, {
      roofColor: shadeColor(opts.roof, -6),
      postColor: '#6b543f',
      style: 'bullnose',
      postCount: 3,
    });
  };

  const drawOutbackCornerHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: {
      wall: string;
      trim: string;
      roof: string;
      fascia: string;
      texture: 'brick' | 'plaster';
      parapet: boolean;
    }
  ) => {
    const topH = opts.parapet ? 12 : 18;
    const bodyH = h - topH;
    const topY = gy - bodyH;

    drawFoundationPlinth(ctx, bx, gy, w, '#927e67', 'sandstone', tuft);
    drawChimney(ctx, bx + 12, gy - h - 2, 7, 13, '#976450', 2);
    drawFacadeWall(ctx, bx, topY, w, bodyH, opts.wall, opts.texture, {
      quoins: '#c7b495',
      plinthBandColor: shadeColor(opts.wall, -13),
    });

    if (opts.parapet) {
      drawParapetCornice(ctx, bx, gy - h + 4, w, topH - 4, opts.wall, opts.trim, true);
      drawFasciaSignboard(ctx, bx + 10, topY + 6, w - 20, 7, opts.fascia, opts.trim);
    } else {
      drawPitchedRoof(ctx, bx, topY, w, topH, opts.roof, 'corrugated', 5);
    }

    // Upper floor shuttered hotel windows + timber upper verandah balcony
    const upperY = topY + (opts.parapet ? 17 : 10);
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 30)) / 2;
      drawWindow(ctx, wx, upperY, 10, 13, {
        frameColor: opts.trim,
        shutterColor: '#69725d',
        warmGlint: c === 1,
      });
    }
    // 2nd-story lace-iron / timber verandah balcony + upper awning
    const balFloorY = gy - 34;
    drawVerandah(ctx, bx - 2, topY + (opts.parapet ? 13 : 4), w + 4, 6, balFloorY, {
      roofColor: opts.roof,
      postColor: '#6d5540',
      style: 'bullnose',
      postCount: 4,
    });
    // Balcony balustrade
    fillAndOutlineRect(ctx, bx - 2, balFloorY - 6, w + 4, 6, shadeColor(opts.trim, -14));
    for (let px = bx + 1; px < bx + w - 1; px += 4) {
      ctx.fillStyle = '#5a4636';
      ctx.fillRect(Math.round(px), balFloorY - 5, 1, 5);
    }

    // Ground-floor pub doors & shaded verandah
    drawDoorway(ctx, bx + Math.round(w * 0.42), gy, 13, 20, '#5a4132', opts.trim, true);
    drawShopfrontWindow(ctx, bx + 8, gy - 18, 22, 13, opts.trim, '#2f353b', 2, true);
    drawShopfrontWindow(ctx, bx + w - 30, gy - 18, 22, 13, opts.trim, '#2f353b', 2, true);
    drawVerandah(ctx, bx - 2, gy - 26, w + 4, 7, gy, {
      roofColor: shadeColor(opts.roof, -6),
      postColor: '#664f3c',
      style: 'corrugated',
      postCount: 4,
    });
  };

  return [
    {
      widthPx: 120,
      heightPx: 52,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackPubStore(ctx, bx, gy, w, h, {
          wall: '#d1c1a3', // sun-bleached cream weatherboard
          trim: '#7d634a',
          roof: '#8c5d4a', // rusted corrugated iron
          verandahRoof: '#7e6253',
          fascia: '#5e6b54', // muted eucalyptus pub fascia
          texture: 'clapboard',
          bullnose: true,
          waterTank: true,
        }),
    },
    {
      widthPx: 102,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackPubStore(ctx, bx, gy, w, h, {
          wall: '#c29e74', // dusty ochre plaster
          trim: '#735a44',
          roof: '#787c7d', // weathered grey-zinc corrugated iron
          verandahRoof: '#8a5d4b',
          fascia: '#7c4e3e', // faded terracotta signboard
          texture: 'plaster',
          bullnose: false,
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackCottage(ctx, bx, gy, w, h, {
          wall: '#d3c5ab', // sun-bleached cream clapboard
          roof: '#8b5c49', // rusted corrugated iron
          trim: '#775e48',
          shutter: '#5e6b56',
          texture: 'clapboard',
        }),
    },
    {
      widthPx: 64,
      heightPx: 70,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackCottage(ctx, bx, gy, w, h, {
          wall: '#ac7358', // faded terracotta/ochre brick
          roof: '#757a7c', // zinc corrugated hipped roof
          trim: '#cfc2ac',
          shutter: '#5a6354',
          texture: 'brick',
        }),
    },
    {
      widthPx: 88,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackCornerHotel(ctx, bx, gy, w, h, {
          wall: '#c7a479', // dusty sandstone ochre
          trim: '#ded2bc',
          roof: '#8d5d4a', // rusted iron verandah & roof
          fascia: '#5c4b3d',
          texture: 'plaster',
          parapet: true,
        }),
    },
    {
      widthPx: 80,
      heightPx: 86,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawOutbackCornerHotel(ctx, bx, gy, w, h, {
          wall: '#a97057', // faded red-ochre country hotel brick
          trim: '#d2c5ae',
          roof: '#777c7e', // weathered galvanized iron
          fascia: '#655140',
          texture: 'brick',
          parapet: false,
        }),
    },
    {
      widthPx: 56,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low rural corrugated shearing shed + rainwater tank
        const shedW = w - 14;
        const roofH = 11;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, shedW, '#8f7b65', 'sandstone', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, shedW, bodyH, '#9b8770', 'clapboard');
        drawPitchedRoof(ctx, bx, gy - bodyH, shedW, roofH, '#885c4a', 'corrugated', 4);
        drawDoorway(ctx, bx + 8, gy, 15, 19, '#69523f', '#544132');
        drawWindow(ctx, bx + 27, gy - 17, 9, 8, { frameColor: '#725c49', mullions: true });
        drawFoundationPlinth(ctx, bx + shedW, gy, 14, '#8b7862', 'sandstone', tuft);
        drawRooftopAccent(ctx, 'water-tank', bx + shedW, gy, '#868c8e', '#697072');
      },
    },
  ];
}

function buildCityVariants(): BuildingVariantMeta[] {
  // Compact urban storefronts & corner buildings capped <= 72px so mid-city.png skyline stays clear above!
  const tuft = '#626962';

  const drawWideCityCafe = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; cornice: string; awningA: string; awningB: string; fascia: string; texture: 'stone' | 'brick' }
  ) => {
    const corniceH = 7;
    const bodyH = h - corniceH;
    drawFoundationPlinth(ctx, bx, gy, w, '#6e737a', 'concrete', tuft);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, opts.texture, {
      quoins: opts.texture === 'brick' ? '#bfb7a9' : undefined,
    });
    drawParapetCornice(ctx, bx, gy - h + 2, w, corniceH - 2, opts.wall, opts.cornice, false);
    drawFasciaSignboard(ctx, bx + 8, gy - bodyH + 6, w - 16, 7, opts.fascia, opts.cornice);
    drawShopfrontWindow(ctx, bx + 7, gy - 18, Math.round(w * 0.34), 14, '#cfc9be', '#2a3442', 3, true);
    drawDoorway(ctx, bx + Math.round(w * 0.45), gy, 12, 19, '#3e4752', '#b9b2a6', false, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.61), gy - 18, Math.round(w * 0.32), 14, '#cfc9be', '#2a3442', 3, true);
    drawVerandah(ctx, bx + 2, gy - 25, w - 4, 7, gy, {
      roofColor: opts.awningA,
      stripeColor: opts.awningB,
      postColor: '#3f454f',
      style: 'striped',
      postCount: 4,
    });
  };

  const drawNarrowTownhouse = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; ground: string; roof: string; awningA: string; awningB: string; texture: 'brick' | 'plaster' }
  ) => {
    const roofH = 14;
    const bodyH = h - roofH;
    const shopH = 22;
    drawFoundationPlinth(ctx, bx, gy, w, '#6b7077', 'concrete', tuft);
    drawChimney(ctx, bx + w - 13, gy - h + 2, 6, 12, '#7d6e66', 1);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH - shopH, opts.wall, opts.texture);
    drawFacadeWall(ctx, bx, gy - shopH, w, shopH, opts.ground, 'stone');
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'slate', 2);
    drawDoorway(ctx, bx + 7, gy, 11, 18, '#3f4752', '#bbb4a8', false, true);
    drawShopfrontWindow(ctx, bx + 21, gy - 17, w - 27, 13, '#c8c2b7', '#2b3542', 2, true);
    drawAwning(ctx, bx + 4, gy - 23, w - 8, 6, opts.awningA, opts.awningB);
    drawWindow(ctx, bx + 9, gy - bodyH + 7, 10, 12, { frameColor: '#d0c9be', ironRail: true });
    drawWindow(ctx, bx + w - 19, gy - bodyH + 7, 10, 12, { frameColor: '#d0c9be', ironRail: true, warmGlint: true });
  };

  const drawCornerBoulevardHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; ground: string; cornice: string; awningA: string; awningB: string; mansard: boolean }
  ) => {
    const capH = opts.mansard ? 13 : 7;
    const bodyH = h - capH;
    const shopH = 23;
    drawFoundationPlinth(ctx, bx, gy, w, '#6e737a', 'concrete', tuft);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH - shopH, opts.wall, 'stone', {
      quoins: shadeColor(opts.wall, -10),
    });
    drawFacadeWall(ctx, bx, gy - shopH, w, shopH, opts.ground, 'stone');

    if (opts.mansard) {
      drawPitchedRoof(ctx, bx, gy - bodyH, w, capH, '#49515c', 'slate', 2);
      drawRooftopAccent(ctx, 'dormer', bx + 18, gy - bodyH - 1, opts.wall, '#49515c');
      drawRooftopAccent(ctx, 'dormer', bx + w - 30, gy - bodyH - 1, opts.wall, '#49515c');
    } else {
      drawParapetCornice(ctx, bx, gy - h + 2, w, capH - 2, opts.wall, opts.cornice, true);
    }

    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 12, 19, '#39424d', '#c3bcb0', true);
    drawShopfrontWindow(ctx, bx + 7, gy - 17, Math.round(w * 0.31), 13, '#c8c2b7', '#2b3542', 2, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 17, Math.round(w * 0.3), 13, '#c8c2b7', '#2b3542', 2, false);
    drawAwning(ctx, bx + 4, gy - 23, w - 8, 6, opts.awningA, opts.awningB);

    // Upper floor shuttered / iron-railed hotel windows
    const uY = gy - bodyH + 9;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 30)) / 2;
      drawWindow(ctx, wx, uY, 10, 14, {
        frameColor: '#d2cbc0',
        ironRail: true,
        warmGlint: c === 0,
      });
    }
  };

  return [
    {
      widthPx: 110,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideCityCafe(ctx, bx, gy, w, h, {
          wall: '#b8b1a4',
          cornice: '#9b9589',
          awningA: '#7a4545',
          awningB: '#c5beb2',
          fascia: '#424c58',
          texture: 'stone',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideCityCafe(ctx, bx, gy, w, h, {
          wall: '#9f6e60',
          cornice: '#8a8076',
          awningA: '#3e5568',
          awningB: '#c4c7ca',
          fascia: '#47594c',
          texture: 'brick',
        }),
    },
    {
      widthPx: 54,
      heightPx: 62,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowTownhouse(ctx, bx, gy, w, h, {
          wall: '#a77664',
          ground: '#7e756d',
          roof: '#49505a',
          awningA: '#4a5f4e',
          awningB: '#cac5b8',
          texture: 'brick',
        }),
    },
    {
      widthPx: 62,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowTownhouse(ctx, bx, gy, w, h, {
          wall: '#beb6a5',
          ground: '#8f897e',
          roof: '#464d56',
          awningA: '#7c5343',
          awningB: '#c9c2b5',
          texture: 'plaster',
        }),
    },
    {
      widthPx: 86,
      heightPx: 72,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerBoulevardHotel(ctx, bx, gy, w, h, {
          wall: '#c2bcaa',
          ground: '#948e82',
          cornice: '#aba496',
          awningA: '#3f5666',
          awningB: '#c6c9cc',
          mansard: true,
        }),
    },
    {
      widthPx: 78,
      heightPx: 70,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerBoulevardHotel(ctx, bx, gy, w, h, {
          wall: '#b1aba0',
          ground: '#837f78',
          cornice: '#989288',
          awningA: '#7d4747',
          awningB: '#c7c1b6',
          mansard: false,
        }),
    },
    {
      widthPx: 50,
      heightPx: 44,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Compact 1-story urban corner kiosk / bike shop annex
        drawFoundationPlinth(ctx, bx, gy, w, '#6c7178', 'concrete', tuft);
        drawFacadeWall(ctx, bx, gy - h + 6, w, h - 6, '#969c9e', 'plaster');
        drawParapetCornice(ctx, bx, gy - h + 2, w, 5, '#969c9e', '#7b8187', false);
        drawFasciaSignboard(ctx, bx + 5, gy - h + 11, w - 10, 6, '#48545e', '#b9b4a8');
        drawShopfrontWindow(ctx, bx + 6, gy - 18, 22, 13, '#c8c3b8', '#2a3542', 2, true);
        drawDoorway(ctx, bx + 32, gy, 11, 18, '#3e4752', '#b9b4a8');
        drawAwning(ctx, bx + 4, gy - 23, w - 8, 5, '#544a62', '#c5c1c6');
      },
    },
  ];
}

function buildDesertVariants(): BuildingVariantMeta[] {
  const tuft = '#927f58';

  const drawDesertSouk = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; trim: string; awningA: string; awningB: string; texture: 'plaster' | 'stone' }
  ) => {
    const parapetH = 6;
    const bodyH = h - parapetH;
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -16), 'sandstone', tuft);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, opts.texture, {
      quoins: shadeColor(opts.wall, -12),
    });
    drawParapetCornice(ctx, bx, gy - h + 2, w, parapetH - 2, opts.wall, opts.trim, false);
    // Projecting cedar roof vigas
    ctx.fillStyle = '#5e4635';
    for (let vx = bx + 7; vx < bx + w - 6; vx += 10) {
      ctx.fillRect(Math.round(vx), gy - bodyH + 5, 3, 2);
    }
    // Arched bazaar openings + shaded doorway
    drawDoorway(ctx, bx + 10, gy, 15, 21, '#3e2f25', opts.trim, true);
    drawShopfrontWindow(ctx, bx + 30, gy - 18, Math.round(w * 0.28), 13, opts.trim, '#2c2724', 2, true);
    drawDoorway(ctx, bx + Math.round(w * 0.64), gy, 14, 21, '#4a382b', opts.trim, true);
    if (w >= 106) {
      drawWindow(ctx, bx + w - 22, gy - 19, 12, 12, {
        frameColor: opts.trim,
        glassColor: '#2c2724',
        arched: true,
        warmGlint: true,
      });
    }
    // Deep woven-cloth / timber-post souk verandah
    drawVerandah(ctx, bx - 2, gy - 26, w + 4, 7, gy, {
      roofColor: opts.awningA,
      stripeColor: opts.awningB,
      postColor: '#6b523d',
      style: 'striped',
      postCount: w >= 108 ? 5 : 4,
    });
  };

  const drawDesertCottage = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; trim: string; crenellated: boolean }
  ) => {
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -16), 'sandstone', tuft);
    drawFacadeWall(ctx, bx, gy - h + 6, w, h - 6, opts.wall, 'plaster');
    drawParapetCornice(ctx, bx, gy - h + 2, w, 5, opts.wall, opts.trim, false);
    if (opts.crenellated) {
      for (let cx = bx + 2; cx < bx + w - 4; cx += 9) {
        fillAndOutlineRect(ctx, cx, gy - h - 3, 5, 4, opts.wall);
      }
    }
    ctx.fillStyle = '#5f4837';
    for (let vx = bx + 7; vx < bx + w - 6; vx += 10) {
      ctx.fillRect(Math.round(vx), gy - h + 10, 3, 2);
    }
    // Asymmetric arched doorway & recessed arched windows
    drawDoorway(ctx, bx + 9, gy, 13, 20, '#49372a', opts.trim, true);
    drawWindow(ctx, bx + w - 21, gy - 20, 10, 12, {
      frameColor: opts.trim,
      glassColor: '#2c2724',
      arched: true,
    });
    drawWindow(ctx, bx + 10, gy - h + 18, 9, 11, {
      frameColor: opts.trim,
      glassColor: '#2c2724',
      arched: true,
      warmGlint: true,
    });
    drawWindow(ctx, bx + w - 19, gy - h + 18, 9, 11, {
      frameColor: opts.trim,
      shutterColor: '#6d5742',
      closedShutters: true,
    });
  };

  const drawKasbahInn = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; trim: string; turretRight: boolean }
  ) => {
    const baseH = Math.round(h * 0.74);
    const turretH = h - baseH;
    const turretW = Math.round(w * 0.42);
    const turretX = opts.turretRight ? bx + w - turretW - 4 : bx + 4;

    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -16), 'sandstone', tuft);
    drawFacadeWall(ctx, bx, gy - baseH, w, baseH, opts.wall, 'stone', {
      quoins: shadeColor(opts.wall, -12),
    });
    drawParapetCornice(ctx, bx, gy - baseH, w, 5, opts.wall, opts.trim, false);
    // Stepped upper wind-tower / turret
    drawFacadeWall(ctx, turretX, gy - h + 4, turretW, turretH, shadeColor(opts.wall, 5), 'plaster');
    drawParapetCornice(ctx, turretX, gy - h, turretW, 4, shadeColor(opts.wall, 5), opts.trim, false);
    for (let cx = turretX + 2; cx < turretX + turretW - 4; cx += 8) {
      fillAndOutlineRect(ctx, cx, gy - h - 4, 4, 4, opts.wall);
    }
    drawWindow(ctx, turretX + Math.round(turretW / 2 - 4), gy - h + 9, 8, 9, {
      frameColor: opts.trim,
      glassColor: '#2a2522',
      arched: true,
    });

    // Upper floor shaded mashrabiya / arched windows
    const uY = gy - baseH + 12;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 29)) / 2;
      drawWindow(ctx, wx, uY, 9, 12, {
        frameColor: opts.trim,
        glassColor: '#2a2522',
        arched: true,
        warmGlint: c === 1,
      });
    }
    // Ground floor 3-arch colonnade
    for (let a = 0; a < 3; a++) {
      const ax = bx + 9 + (a * (w - 32)) / 2;
      drawDoorway(ctx, ax, gy, 14, 21, a === 1 ? '#4d3a2c' : '#3a2d24', opts.trim, true);
    }
  };

  return [
    {
      widthPx: 114,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawDesertSouk(ctx, bx, gy, w, h, {
          wall: '#cbb38f',
          trim: '#a48a68',
          awningA: '#8b5a42',
          awningB: '#ccb999',
          texture: 'plaster',
        }),
    },
    {
      widthPx: 100,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawDesertSouk(ctx, bx, gy, w, h, {
          wall: '#bf9a75',
          trim: '#987556',
          awningA: '#5c6b5d',
          awningB: '#cabaa0',
          texture: 'stone',
        }),
    },
    {
      widthPx: 56,
      heightPx: 64,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawDesertCottage(ctx, bx, gy, w, h, {
          wall: '#c7aa84',
          trim: '#a38662',
          crenellated: true,
        }),
    },
    {
      widthPx: 64,
      heightPx: 70,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawDesertCottage(ctx, bx, gy, w, h, {
          wall: '#b98f6c',
          trim: '#926d4f',
          crenellated: false,
        }),
    },
    {
      widthPx: 86,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawKasbahInn(ctx, bx, gy, w, h, {
          wall: '#c5a47e',
          trim: '#9e7e5b',
          turretRight: false,
        }),
    },
    {
      widthPx: 78,
      heightPx: 86,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawKasbahInn(ctx, bx, gy, w, h, {
          wall: '#ccba9b',
          trim: '#a59274',
          turretRight: true,
        }),
    },
    {
      widthPx: 54,
      heightPx: 40,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low adobe courtyard storehouse & arched gate
        drawFoundationPlinth(ctx, bx, gy, w, '#9d8667', 'sandstone', tuft);
        drawFacadeWall(ctx, bx, gy - h + 4, w, h - 4, '#c1a581', 'plaster');
        drawParapetCornice(ctx, bx, gy - h, w, 4, '#c1a581', '#9c805f', false);
        drawDoorway(ctx, bx + 10, gy, 14, 19, '#4c3a2c', '#9c805f', true);
        // Clay amphorae beside wall
        ctx.fillStyle = '#9c684d';
        ctx.fillRect(Math.round(bx + 34), gy - 9, 6, 9);
        ctx.fillRect(Math.round(bx + 35), gy - 11, 4, 2);
        ctx.fillStyle = '#8b5a42';
        ctx.fillRect(Math.round(bx + 42), gy - 7, 5, 7);
      },
    },
  ];
}

function buildEastAsiaVariants(): BuildingVariantMeta[] {
  const tuft = '#526348';

  const drawCurvedEave = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    roofH: number,
    tileColor: string
  ) => {
    const lx = Math.round(x - 6);
    const rx = Math.round(x + w + 6);
    const ry = Math.round(y);
    const topY = Math.round(y - roofH);
    const inset = Math.round(w * 0.14);

    // Crisp 6px cast shadow under deep ceramic eave
    drawCastShadowBand(ctx, x, ry, w, 6);

    ctx.beginPath();
    ctx.moveTo(lx, ry - 2);
    ctx.quadraticCurveTo(x + inset * 0.5, topY + roofH * 0.65, x + inset, topY);
    ctx.lineTo(x + w - inset, topY);
    ctx.quadraticCurveTo(x + w - inset * 0.5, topY + roofH * 0.65, rx, ry - 2);
    ctx.lineTo(rx - 2, ry + 1);
    ctx.lineTo(lx + 2, ry + 1);
    ctx.closePath();
    ctx.fillStyle = tileColor;
    ctx.fill();

    ctx.save();
    ctx.clip();
    ctx.fillStyle = shadeColor(tileColor, 14);
    for (let tx = lx + 3; tx < rx; tx += 4) {
      ctx.fillRect(tx, topY + 2, 1, roofH);
    }
    ctx.fillStyle = shadeColor(tileColor, -14);
    ctx.fillRect(lx, ry - 3, rx - lx, 3);
    ctx.restore();

    ctx.fillStyle = shadeColor(tileColor, 20);
    ctx.fillRect(Math.round(x + inset - 1), topY - 1, Math.round(w - inset * 2 + 2), 3);

    ctx.strokeStyle = OUTLINE_RGBA;
    ctx.lineWidth = 1;
    ctx.stroke();
  };

  const drawNoren = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    color: string
  ) => {
    const panels = 3;
    const pw = Math.floor(w / panels);
    ctx.fillStyle = '#4e3f32';
    ctx.fillRect(Math.round(x - 1), Math.round(y - 1), w + 2, 1);
    for (let p = 0; p < panels; p++) {
      const px = Math.round(x + p * pw);
      ctx.fillStyle = color;
      ctx.fillRect(px, Math.round(y), pw - 1, 8);
      ctx.fillStyle = 'rgba(235, 232, 224, 0.36)';
      ctx.fillRect(px + 1, Math.round(y + 3), Math.max(1, pw - 3), 2);
    }
  };

  const drawWideTeahouse = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { timber: string; plaster: string; roof: string; noren: string }
  ) => {
    const roofH = 14;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#686b70', 'granite', tuft);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.timber, 'timber');
    // Upper shikkui plaster band beneath main eave
    drawFacadeWall(ctx, bx + 1, gy - bodyH, w - 2, 10, opts.plaster, 'plaster');
    drawCurvedEave(ctx, bx, gy - bodyH, w, roofH, opts.roof);

    // Wide shoji storefront windows + cedar koshi lattice + noren doorway
    drawShopfrontWindow(ctx, bx + 7, gy - 19, Math.round(w * 0.33), 14, opts.timber, '#3a342c', 4, true);
    const doorX = bx + Math.round(w * 0.44);
    drawDoorway(ctx, doorX, gy, 15, 19, '#3d3229', shadeColor(opts.timber, 16));
    drawNoren(ctx, doorX - 1, gy - 20, 17, opts.noren);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.63), gy - 19, Math.round(w * 0.3), 14, opts.timber, '#3a342c', 3, true);

    // Projecting ceramic-tile hisashi verandah with thin cedar posts
    drawVerandah(ctx, bx - 2, gy - 26, w + 4, 7, gy, {
      roofColor: opts.roof,
      postColor: opts.timber,
      style: 'corrugated',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowMachiya = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { timber: string; plaster: string; roof: string; noren?: string; kura?: boolean }
  ) => {
    const roofH = Math.round(h * 0.25);
    const bodyH = h - roofH;
    const groundH = Math.round(bodyH * 0.52);
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#686b70', 'granite', tuft);
    drawFacadeWall(ctx, bx, gy - groundH, w, groundH, opts.kura ? opts.plaster : opts.timber, opts.kura ? 'plaster' : 'timber');
    drawFacadeWall(ctx, bx, eaveY, w, bodyH - groundH, opts.plaster, 'plaster');
    ctx.fillStyle = opts.timber;
    ctx.fillRect(Math.round(bx + 1), eaveY, 3, bodyH - groundH);
    ctx.fillRect(Math.round(bx + w - 4), eaveY, 3, bodyH - groundH);

    drawCurvedEave(ctx, bx, eaveY, w, roofH, opts.roof);
    drawCurvedEave(ctx, bx + 1, gy - groundH + 1, w - 2, 7, opts.roof);

    // Asymmetric sliding door + wooden koshi slats
    drawDoorway(ctx, bx + 8, gy, 13, 19, '#3b3028', shadeColor(opts.timber, 16));
    if (opts.noren) drawNoren(ctx, bx + 7, gy - 20, 15, opts.noren);
    ctx.fillStyle = '#2d2722';
    ctx.fillRect(Math.round(bx + 25), gy - 18, Math.round(w - 31), 15);
    ctx.fillStyle = shadeColor(opts.timber, 14);
    for (let lx = bx + 26; lx < bx + w - 6; lx += 3) {
      ctx.fillRect(Math.round(lx), gy - 18, 1, 15);
    }

    drawWindow(ctx, bx + 10, eaveY + 8, 13, 10, { frameColor: opts.timber, glassColor: '#35312c', warmGlint: true });
    if (w >= 60) {
      drawWindow(ctx, bx + w - 22, eaveY + 8, 12, 10, { frameColor: opts.timber, glassColor: '#35312c' });
    }
  };

  const drawCornerRyokan = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { timber: string; plaster: string; roof: string; noren: string }
  ) => {
    const roofH = 20;
    const bodyH = h - roofH;
    const groundH = 30;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#676a70', 'granite', tuft);
    drawFacadeWall(ctx, bx, gy - groundH, w, groundH, opts.timber, 'timber');
    drawFacadeWall(ctx, bx, eaveY, w, bodyH - groundH, opts.plaster, 'plaster');
    ctx.fillStyle = opts.timber;
    ctx.fillRect(Math.round(bx + 1), eaveY, 3, bodyH - groundH);
    ctx.fillRect(Math.round(bx + w - 4), eaveY, 3, bodyH - groundH);

    drawCurvedEave(ctx, bx, eaveY, w, roofH, opts.roof);
    drawCurvedEave(ctx, bx - 1, gy - groundH + 2, w + 2, 9, opts.roof);

    // Upper floor wooden veranda railing & shoji windows
    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 32)) / 2;
      drawWindow(ctx, wx, uY, 12, 13, { frameColor: opts.timber, glassColor: '#38332c', warmGlint: c === 1 });
    }
    const railY = gy - groundH - 8;
    ctx.fillStyle = opts.timber;
    ctx.fillRect(Math.round(bx - 1), railY, Math.round(w + 2), 2);
    for (let px = bx + 2; px < bx + w - 2; px += 4) {
      ctx.fillRect(Math.round(px), railY + 2, 1, 5);
    }

    // Ground floor entry with noren + koshi lattice bays
    const doorX = bx + Math.round(w * 0.42);
    drawDoorway(ctx, doorX, gy, 15, 20, '#3a2f27', shadeColor(opts.timber, 16));
    drawNoren(ctx, doorX - 1, gy - 21, 17, opts.noren);
    drawShopfrontWindow(ctx, bx + 7, gy - 18, 22, 13, opts.timber, '#35302a', 3, true);
    drawShopfrontWindow(ctx, bx + w - 29, gy - 18, 22, 13, opts.timber, '#35302a', 3, false);
  };

  return [
    {
      widthPx: 112,
      heightPx: 52,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTeahouse(ctx, bx, gy, w, h, {
          timber: '#514137',
          plaster: '#ccc6ba',
          roof: '#3b4048',
          noren: '#3b4e69',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTeahouse(ctx, bx, gy, w, h, {
          timber: '#5c493d',
          plaster: '#c8c0b3',
          roof: '#40454e',
          noren: '#7a4b41',
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowMachiya(ctx, bx, gy, w, h, {
          timber: '#4e3f35',
          plaster: '#cbc5b9',
          roof: '#3c4149',
          noren: '#485b52',
        }),
    },
    {
      widthPx: 64,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowMachiya(ctx, bx, gy, w, h, {
          timber: '#463a33',
          plaster: '#d0cbc0',
          roof: '#383d45',
          kura: true,
        }),
    },
    {
      widthPx: 86,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerRyokan(ctx, bx, gy, w, h, {
          timber: '#4b3d34',
          plaster: '#c9c3b8',
          roof: '#3b4048',
          noren: '#46546a',
        }),
    },
    {
      widthPx: 78,
      heightPx: 86,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerRyokan(ctx, bx, gy, w, h, {
          timber: '#5d4a3d',
          plaster: '#cbc4b6',
          roof: '#3e4249',
          noren: '#745644',
        }),
    },
    {
      widthPx: 52,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low cedar garden tea-pavilion / storage annex
        const roofH = 12;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#676a70', 'granite', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#534237', 'timber');
        drawCurvedEave(ctx, bx, gy - bodyH, w, roofH, '#3d424a');
        drawDoorway(ctx, bx + 8, gy, 13, 18, '#3b3028', '#6e594a');
        drawShopfrontWindow(ctx, bx + 25, gy - 17, 20, 12, '#695547', '#35302a', 3, true);
      },
    },
  ];
}

function buildFrenchCountrysideVariants(): BuildingVariantMeta[] {
  const tuft = '#5b6c48';

  const drawWideBoulangerieCafe = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; roofStyle: 'slate' | 'terracotta'; awningA: string; awningB: string; fascia: string }
  ) => {
    const roofH = 14;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -18), 'stone', tuft);
    drawChimney(ctx, bx + w - 18, gy - h - 2, 7, 13, shadeColor(opts.wall, -12), 2);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, 'stone', {
      quoins: shadeColor(opts.wall, 9),
    });
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, opts.roofStyle, 4);
    drawFasciaSignboard(ctx, bx + 8, gy - bodyH + 5, w - 16, 7, opts.fascia, '#cfc8bb');
    drawShopfrontWindow(ctx, bx + 8, gy - 18, Math.round(w * 0.33), 13, '#d2cbc0', '#2b3542', 3, true);
    drawDoorway(ctx, bx + Math.round(w * 0.46), gy, 12, 19, '#554439', '#d2cbc0', false, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 18, Math.round(w * 0.3), 13, '#d2cbc0', '#2b3542', 2, true);
    drawVerandah(ctx, bx + 2, gy - 25, w - 4, 7, gy, {
      roofColor: opts.awningA,
      stripeColor: opts.awningB,
      postColor: '#484c52',
      style: 'striped',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowMaison = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; roofStyle: 'slate' | 'terracotta'; shutter: string }
  ) => {
    const roofH = Math.round(h * 0.3);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -18), 'stone', tuft);
    drawChimney(ctx, bx + w - 14, eaveY - roofH + 2, 6, 13, shadeColor(opts.wall, -12), 1);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'stone', {
      quoins: shadeColor(opts.wall, 9),
    });
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, opts.roofStyle, 4);
    // Asymmetric door + shuttered windows
    drawDoorway(ctx, bx + 9, gy, 11, 19, '#59473b', '#cfc8bc', false, true);
    drawWindow(ctx, bx + w - 20, gy - 20, 9, 12, {
      frameColor: '#d7d1c6',
      shutterColor: opts.shutter,
      warmGlint: true,
    });
    drawWindow(ctx, bx + 11, eaveY + 8, 9, 12, {
      frameColor: '#d7d1c6',
      shutterColor: opts.shutter,
      ironRail: true,
    });
    drawWindow(ctx, bx + w - 20, eaveY + 8, 9, 12, {
      frameColor: '#d7d1c6',
      shutterColor: opts.shutter,
      closedShutters: true,
    });
  };

  const drawCornerAuberge = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string; awningA: string; awningB: string; hipped: boolean }
  ) => {
    const roofH = Math.round(h * 0.25);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, shadeColor(opts.wall, -18), 'stone', tuft);
    drawChimney(ctx, bx + 12, eaveY - roofH + 1, 7, 14, shadeColor(opts.wall, -12), 2);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'stone', {
      quoins: shadeColor(opts.wall, 10),
    });
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, opts.hipped ? 'hipped' : 'slate', 4);
    drawRooftopAccent(ctx, 'dormer', bx + Math.round(w * 0.26), eaveY - 2, opts.wall, opts.roof);
    drawRooftopAccent(ctx, 'dormer', bx + Math.round(w * 0.62), eaveY - 2, opts.wall, opts.roof);

    // Upper floor French shuttered windows + Juliette iron rails
    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 11 + (c * (w - 31)) / 2;
      drawWindow(ctx, wx, uY, 9, 14, {
        frameColor: '#d7d2c8',
        shutterColor: opts.shutter,
        ironRail: true,
        warmGlint: c === 1,
      });
    }
    // Ground floor café-tabac
    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 12, 19, '#534338', '#d2cbc0', true);
    drawShopfrontWindow(ctx, bx + 8, gy - 17, 21, 12, '#d2cbc0', '#2b3542', 2, true);
    drawShopfrontWindow(ctx, bx + w - 29, gy - 17, 21, 12, '#d2cbc0', '#2b3542', 2, false);
    drawAwning(ctx, bx + 5, gy - 23, w - 10, 6, opts.awningA, opts.awningB);
  };

  return [
    {
      widthPx: 112,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideBoulangerieCafe(ctx, bx, gy, w, h, {
          wall: '#cfc6b4',
          roof: '#4b5664',
          roofStyle: 'slate',
          awningA: '#597082',
          awningB: '#d2ccc0',
          fascia: '#4b5c6b',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideBoulangerieCafe(ctx, bx, gy, w, h, {
          wall: '#c7bca6',
          roof: '#8b5d4b',
          roofStyle: 'terracotta',
          awningA: '#70524c',
          awningB: '#cfc8bc',
          fascia: '#664a44',
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowMaison(ctx, bx, gy, w, h, {
          wall: '#c8bea9',
          roof: '#8e5e4b',
          roofStyle: 'terracotta',
          shutter: '#74899a',
        }),
    },
    {
      widthPx: 64,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowMaison(ctx, bx, gy, w, h, {
          wall: '#d0c8b6',
          roof: '#495360',
          roofStyle: 'slate',
          shutter: '#77887b',
        }),
    },
    {
      widthPx: 88,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerAuberge(ctx, bx, gy, w, h, {
          wall: '#d2cab8',
          roof: '#48525f',
          shutter: '#6c8194',
          awningA: '#586e80',
          awningB: '#d2ccc0',
          hipped: true,
        }),
    },
    {
      widthPx: 78,
      heightPx: 86,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerAuberge(ctx, bx, gy, w, h, {
          wall: '#c9bfab',
          roof: '#525b68',
          shutter: '#7c8790',
          awningA: '#6f524c',
          awningB: '#cec8bc',
          hipped: false,
        }),
    },
    {
      widthPx: 52,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low limestone vintner barn / stone shed
        const roofH = 11;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#9c9282', 'stone', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#bfb49f', 'stone', { quoins: '#cec5b2' });
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#885c4b', 'terracotta', 4);
        drawDoorway(ctx, bx + 9, gy, 15, 20, '#5a493c', '#cfc8bc', true);
        drawWindow(ctx, bx + 31, gy - 17, 10, 9, { frameColor: '#d0c9bd', shutterColor: '#758894' });
      },
    },
  ];
}

function buildMediterraneanVariants(): BuildingVariantMeta[] {
  const tuft = '#747c55';

  const drawWideTaverna = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; awningA: string; awningB: string; shutter: string }
  ) => {
    const roofH = 12;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#a89f92', 'stone', tuft);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, 'plaster');
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'terracotta', 5);
    drawDoorway(ctx, bx + Math.round(w * 0.44), gy, 13, 20, '#54453a', shadeColor(opts.wall, -14), true);
    drawShopfrontWindow(ctx, bx + 8, gy - 18, Math.round(w * 0.31), 13, '#d4cfc6', '#2c3842', 3, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 18, Math.round(w * 0.3), 13, '#d4cfc6', '#2c3842', 3, true);
    drawVerandah(ctx, bx - 1, gy - 25, w + 2, 7, gy, {
      roofColor: opts.awningA,
      stripeColor: opts.awningB,
      postColor: '#b9b2a5',
      style: 'striped',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowVillaCottage = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string }
  ) => {
    const roofH = Math.round(h * 0.24);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#a79e90', 'stone', tuft);
    drawChimney(ctx, bx + w - 13, eaveY - roofH + 1, 6, 12, '#c8c0b2', 1);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'plaster');
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'terracotta', 5);
    drawDoorway(ctx, bx + 9, gy, 12, 20, '#594a3e', shadeColor(opts.wall, -14), true);
    drawWindow(ctx, bx + w - 20, gy - 20, 9, 12, { shutterColor: opts.shutter, warmGlint: true });
    drawWindow(ctx, bx + 10, eaveY + 8, 9, 12, { shutterColor: opts.shutter });
    drawWindow(ctx, bx + w - 19, eaveY + 8, 9, 12, { shutterColor: opts.shutter, closedShutters: true });
  };

  const drawCornerCoastalHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string; awningA: string; awningB: string }
  ) => {
    const roofH = Math.round(h * 0.2);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#a89f92', 'stone', tuft);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'plaster', {
      quoins: shadeColor(opts.wall, -10),
    });
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'terracotta', 5);

    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 11 + (c * (w - 31)) / 2;
      drawWindow(ctx, wx, uY, 9, 14, {
        frameColor: '#d7d3cb',
        shutterColor: opts.shutter,
        ironRail: true,
        warmGlint: c === 1,
      });
    }
    const balY = uY + 14;
    drawCastShadowBand(ctx, bx + 8, balY + 3, w - 16, 5);
    fillAndOutlineRect(ctx, bx + 8, balY, w - 16, 3, shadeColor(opts.wall, -16));

    // Arched ground loggia doors + awning
    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 13, 20, '#55473c', '#cfc9be', true);
    drawWindow(ctx, bx + 10, gy - 20, 12, 12, { frameColor: '#d6d1c8', arched: true, warmGlint: true });
    drawWindow(ctx, bx + w - 22, gy - 20, 12, 12, { frameColor: '#d6d1c8', arched: true });
    drawAwning(ctx, bx + 5, gy - 25, w - 10, 6, opts.awningA, opts.awningB);
  };

  return [
    {
      widthPx: 112,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTaverna(ctx, bx, gy, w, h, {
          wall: '#d5d0c5',
          roof: '#9e624d',
          awningA: '#4d7378',
          awningB: '#d3cec4',
          shutter: '#537b7a',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTaverna(ctx, bx, gy, w, h, {
          wall: '#cba992',
          roof: '#955c49',
          awningA: '#8e5a49',
          awningB: '#d2ccc0',
          shutter: '#5b6c52',
        }),
    },
    {
      widthPx: 56,
      heightPx: 64,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowVillaCottage(ctx, bx, gy, w, h, {
          wall: '#d6d2c8',
          roof: '#9b644e',
          shutter: '#537b7a',
        }),
    },
    {
      widthPx: 64,
      heightPx: 70,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowVillaCottage(ctx, bx, gy, w, h, {
          wall: '#cdb398',
          roof: '#915b48',
          shutter: '#617154',
        }),
    },
    {
      widthPx: 86,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerCoastalHotel(ctx, bx, gy, w, h, {
          wall: '#d2c9b8',
          roof: '#a16650',
          shutter: '#4d7378',
          awningA: '#4d7378',
          awningB: '#d3cec4',
        }),
    },
    {
      widthPx: 78,
      heightPx: 86,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerCoastalHotel(ctx, bx, gy, w, h, {
          wall: '#c9a993',
          roof: '#965c49',
          shutter: '#596b50',
          awningA: '#8e5a49',
          awningB: '#d2ccc0',
        }),
    },
    {
      widthPx: 52,
      heightPx: 40,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low limewashed olive-press shed with terracotta roof
        const roofH = 10;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#a79e90', 'stone', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#d3cec3', 'plaster');
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#9b634e', 'terracotta', 4);
        drawDoorway(ctx, bx + 10, gy, 14, 19, '#55473c', '#beb8ac', true);
        drawWindow(ctx, bx + 31, gy - 17, 9, 10, { shutterColor: '#537b7a', closedShutters: true });
      },
    },
  ];
}

function buildNordicVariants(): BuildingVariantMeta[] {
  const tuft = '#52654c';

  const drawWideNordicStore = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; trim: string; fascia: string }
  ) => {
    const roofH = 15;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#676b72', 'granite', tuft);
    drawChimney(ctx, bx + w - 18, gy - h - 2, 7, 13, '#585c64');
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, 'clapboard');
    ctx.fillStyle = opts.trim;
    ctx.fillRect(Math.round(bx + 1), gy - bodyH, 3, bodyH);
    ctx.fillRect(Math.round(bx + w - 4), gy - bodyH, 3, bodyH);
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'slate', 5);
    drawFasciaSignboard(ctx, bx + 10, gy - bodyH + 5, w - 20, 7, opts.fascia, opts.trim);
    drawShopfrontWindow(ctx, bx + 8, gy - 18, Math.round(w * 0.33), 13, opts.trim, '#2c3542', 3, true);
    drawDoorway(ctx, bx + Math.round(w * 0.45), gy, 12, 19, shadeColor(opts.wall, -22), opts.trim, false, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 18, Math.round(w * 0.3), 13, opts.trim, '#2c3542', 2, true);
    drawVerandah(ctx, bx - 1, gy - 25, w + 2, 7, gy, {
      roofColor: opts.roof,
      postColor: opts.trim,
      style: 'timber',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowNordicCottage = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; trim: string }
  ) => {
    const gableH = Math.round(h * 0.36);
    const bodyH = h - gableH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#676b72', 'granite', tuft);
    drawChimney(ctx, bx + w - 14, eaveY - gableH + 4, 6, 14, '#585c64');
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'clapboard');
    ctx.fillStyle = opts.trim;
    ctx.fillRect(Math.round(bx + 1), eaveY, 3, bodyH);
    ctx.fillRect(Math.round(bx + w - 4), eaveY, 3, bodyH);
    drawFrontGable(ctx, bx, eaveY, w, gableH, opts.wall, opts.roof, 5, 'clapboard');
    drawWindow(ctx, bx + Math.round(w / 2 - 4), eaveY - Math.round(gableH * 0.54), 8, 9, {
      frameColor: opts.trim,
      glassColor: '#2c3542',
    });
    drawDoorway(ctx, bx + 9, gy, 11, 18, shadeColor(opts.wall, -22), opts.trim, false, true);
    drawWindow(ctx, bx + w - 20, gy - 20, 10, 11, { frameColor: opts.trim, warmGlint: true });
    drawWindow(ctx, bx + 11, eaveY + 7, 9, 10, { frameColor: opts.trim });
    drawWindow(ctx, bx + w - 20, eaveY + 7, 9, 10, { frameColor: opts.trim });
  };

  const drawCornerNordicHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; trim: string; frontGable: boolean }
  ) => {
    const roofH = Math.round(h * 0.3);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#676b72', 'granite', tuft);
    drawChimney(ctx, bx + 12, eaveY - roofH + 2, 7, 15, '#585c64');
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'clapboard');
    ctx.fillStyle = opts.trim;
    ctx.fillRect(Math.round(bx + 1), eaveY, 3, bodyH);
    ctx.fillRect(Math.round(bx + w - 4), eaveY, 3, bodyH);

    if (opts.frontGable) {
      drawFrontGable(ctx, bx, eaveY, w, roofH, opts.wall, opts.roof, 6, 'clapboard');
      drawWindow(ctx, bx + Math.round(w / 2 - 5), eaveY - Math.round(roofH * 0.52), 10, 10, {
        frameColor: opts.trim,
      });
    } else {
      drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'slate', 5);
      drawRooftopAccent(ctx, 'dormer', bx + Math.round(w * 0.43), eaveY - 3, opts.wall, opts.trim);
    }

    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 30)) / 2;
      drawWindow(ctx, wx, uY, 10, 12, { frameColor: opts.trim, warmGlint: c === 1 });
    }
    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 12, 19, shadeColor(opts.wall, -22), opts.trim, false, true);
    drawWindow(ctx, bx + 10, gy - 21, 11, 11, { frameColor: opts.trim });
    drawWindow(ctx, bx + w - 21, gy - 21, 11, 11, { frameColor: opts.trim });
  };

  return [
    {
      widthPx: 110,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideNordicStore(ctx, bx, gy, w, h, {
          wall: '#8c4e46', // muted Falu red
          roof: '#3a3f48',
          trim: '#d4d0c7',
          fascia: '#3f4852',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideNordicStore(ctx, bx, gy, w, h, {
          wall: '#b59a63', // muted Nordic ochre
          roof: '#3d424b',
          trim: '#d6d2c9',
          fascia: '#4b5c52',
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowNordicCottage(ctx, bx, gy, w, h, {
          wall: '#5c7285', // muted slate blue
          roof: '#383d46',
          trim: '#d4d2cc',
        }),
    },
    {
      widthPx: 64,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowNordicCottage(ctx, bx, gy, w, h, {
          wall: '#854a44',
          roof: '#353941',
          trim: '#d2cec6',
        }),
    },
    {
      widthPx: 86,
      heightPx: 92,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerNordicHotel(ctx, bx, gy, w, h, {
          wall: '#9b9e98', // pale boreal sage-grey
          roof: '#3e434b',
          trim: '#d8d5ce',
          frontGable: false,
        }),
    },
    {
      widthPx: 78,
      heightPx: 88,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerNordicHotel(ctx, bx, gy, w, h, {
          wall: '#ae9462',
          roof: '#3a3e46',
          trim: '#d6d2c9',
          frontGable: true,
        }),
    },
    {
      widthPx: 52,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low Falu-red Nordic boat/wood shed
        const roofH = 12;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#676b72', 'granite', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#6e7e71', 'clapboard');
        ctx.fillStyle = '#d4d1c8';
        ctx.fillRect(Math.round(bx + 1), gy - bodyH, 2, bodyH);
        ctx.fillRect(Math.round(bx + w - 3), gy - bodyH, 2, bodyH);
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#3c4048', 'slate', 4);
        drawDoorway(ctx, bx + 9, gy, 14, 19, '#49564c', '#d4d1c8');
        drawWindow(ctx, bx + 29, gy - 18, 10, 9, { frameColor: '#d4d1c8' });
      },
    },
  ];
}

function buildNorthernClassicsVariants(): BuildingVariantMeta[] {
  const tuft = '#56644a';

  const drawWideEstaminet = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { brick: string; cap: string; roof: string; awningA: string; awningB: string; fascia: string }
  ) => {
    const roofH = 14;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#5e5958', 'brick', tuft);
    drawChimney(ctx, bx + w - 18, gy - h - 2, 7, 13, shadeColor(opts.brick, -10), 2);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.brick, 'brick', { quoins: opts.cap });
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'slate', 4);
    drawFasciaSignboard(ctx, bx + 8, gy - bodyH + 5, w - 16, 7, opts.fascia, opts.cap);
    drawShopfrontWindow(ctx, bx + 8, gy - 18, Math.round(w * 0.33), 13, opts.cap, '#2a333e', 3, true);
    drawDoorway(ctx, bx + Math.round(w * 0.46), gy, 12, 19, '#3d312a', opts.cap, false, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 18, Math.round(w * 0.3), 13, opts.cap, '#2a333e', 2, true);
    drawVerandah(ctx, bx + 2, gy - 25, w - 4, 7, gy, {
      roofColor: opts.awningA,
      stripeColor: opts.awningB,
      postColor: '#413a36',
      style: 'striped',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowFlemishTownhouse = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { brick: string; cap: string; stepped: boolean; roof: string }
  ) => {
    const roofH = Math.round(h * 0.31);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#5e5958', 'brick', tuft);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.brick, 'brick', { quoins: opts.cap });

    if (opts.stepped) {
      drawSteppedGable(ctx, bx, eaveY, w, roofH, opts.brick, opts.cap, 4);
      drawWindow(ctx, bx + Math.round(w / 2 - 4), eaveY - Math.round(roofH * 0.56), 8, 9, {
        frameColor: opts.cap,
        glassColor: '#29303b',
      });
    } else {
      drawChimney(ctx, bx + w - 13, eaveY - roofH + 2, 6, 13, shadeColor(opts.brick, -12), 1);
      drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'slate', 3);
    }

    drawDoorway(ctx, bx + 8, gy, 11, 19, '#443a35', opts.cap, false, true);
    drawWindow(ctx, bx + w - 21, gy - 20, 12, 12, {
      frameColor: '#cbc6bc',
      lintelColor: opts.cap,
      sillColor: opts.cap,
      warmGlint: true,
    });
    drawWindow(ctx, bx + 9, eaveY + 8, 9, 12, { frameColor: '#cbc6bc', lintelColor: opts.cap, sillColor: opts.cap });
    drawWindow(ctx, bx + w - 18, eaveY + 8, 9, 12, { frameColor: '#cbc6bc', lintelColor: opts.cap, sillColor: opts.cap });
  };

  const drawCornerFlemishHotel = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { brick: string; cap: string; roof: string; stepped: boolean; awningA: string; awningB: string }
  ) => {
    const roofH = Math.round(h * 0.27);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#5e5958', 'brick', tuft);
    drawChimney(ctx, bx + 11, eaveY - roofH + 1, 7, 14, shadeColor(opts.brick, -12), 2);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.brick, 'brick', { quoins: opts.cap });

    if (opts.stepped) {
      drawSteppedGable(ctx, bx, eaveY, w, roofH, opts.brick, opts.cap, 5);
      drawWindow(ctx, bx + Math.round(w / 2 - 4), eaveY - Math.round(roofH * 0.56), 8, 9, {
        frameColor: opts.cap,
        glassColor: '#29303b',
      });
    } else {
      drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'slate', 3);
      drawRooftopAccent(ctx, 'dormer', bx + Math.round(w * 0.43), eaveY - 2, opts.brick, opts.cap);
    }

    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 10 + (c * (w - 29)) / 2;
      drawWindow(ctx, wx, uY, 9, 13, {
        frameColor: '#cbc6bc',
        lintelColor: opts.cap,
        sillColor: opts.cap,
        ironRail: true,
        warmGlint: c === 1,
      });
    }

    // Timber estaminet ground floor
    drawFacadeWall(ctx, bx, gy - 24, w, 24, '#4b3f39', 'timber');
    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 12, 19, '#362c27', opts.cap, false, true);
    drawShopfrontWindow(ctx, bx + 7, gy - 17, 21, 12, opts.cap, '#2b3440', 2, true);
    drawShopfrontWindow(ctx, bx + w - 28, gy - 17, 21, 12, opts.cap, '#2b3440', 2, false);
    drawAwning(ctx, bx + 5, gy - 23, w - 10, 5, opts.awningA, opts.awningB);
  };

  return [
    {
      widthPx: 112,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideEstaminet(ctx, bx, gy, w, h, {
          brick: '#835147',
          cap: '#bfb8aa',
          roof: '#424750',
          awningA: '#465d4e',
          awningB: '#c5bfb3',
          fascia: '#3e4d43',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideEstaminet(ctx, bx, gy, w, h, {
          brick: '#a58a64',
          cap: '#cac3b6',
          roof: '#464b54',
          awningA: '#6e4943',
          awningB: '#c8c2b6',
          fascia: '#533f3a',
        }),
    },
    {
      widthPx: 54,
      heightPx: 68,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowFlemishTownhouse(ctx, bx, gy, w, h, {
          brick: '#8c564b',
          cap: '#bfb8aa',
          roof: '#424750',
          stepped: true,
        }),
    },
    {
      widthPx: 62,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowFlemishTownhouse(ctx, bx, gy, w, h, {
          brick: '#9d9386',
          cap: '#c9c2b5',
          roof: '#454a52',
          stepped: false,
        }),
    },
    {
      widthPx: 84,
      heightPx: 94,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerFlemishHotel(ctx, bx, gy, w, h, {
          brick: '#7c4e48',
          cap: '#c4bdb0',
          roof: '#3f444d',
          stepped: true,
          awningA: '#465d4e',
          awningB: '#c5bfb3',
        }),
    },
    {
      widthPx: 78,
      heightPx: 88,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerFlemishHotel(ctx, bx, gy, w, h, {
          brick: '#a98a62',
          cap: '#cbc4b7',
          roof: '#444952',
          stepped: false,
          awningA: '#6c4942',
          awningB: '#cac4b8',
        }),
    },
    {
      widthPx: 52,
      heightPx: 42,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low Flemish brick coach-house / shed
        const roofH = 12;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#5e5958', 'brick', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#88584d', 'brick', { quoins: '#bfb8aa' });
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#424750', 'slate', 4);
        drawDoorway(ctx, bx + 9, gy, 16, 20, '#463b35', '#bfb8aa', true);
        drawWindow(ctx, bx + 31, gy - 17, 10, 9, { frameColor: '#cbc6bc', lintelColor: '#bfb8aa' });
      },
    },
  ];
}

function buildTuscanyVariants(): BuildingVariantMeta[] {
  const tuft = '#6b754c';

  const drawWideTrattoria = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string; fascia: string; texture: 'stone' | 'plaster' }
  ) => {
    const roofH = 11;
    const bodyH = h - roofH;
    drawFoundationPlinth(ctx, bx, gy, w, '#958672', 'stone', tuft);
    drawChimney(ctx, bx + w - 18, gy - h - 2, 7, 12, '#a8967e', 2);
    drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, opts.wall, opts.texture, {
      quoins: shadeColor(opts.wall, -11),
    });
    drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, opts.roof, 'terracotta', 5);
    drawFasciaSignboard(ctx, bx + 10, gy - bodyH + 5, w - 20, 7, opts.fascia, '#cfc6b5');
    drawDoorway(ctx, bx + Math.round(w * 0.44), gy, 14, 21, '#4c3c31', shadeColor(opts.wall, -15), true);
    drawShopfrontWindow(ctx, bx + 8, gy - 18, Math.round(w * 0.31), 13, '#cfc6b6', '#2c343c', 3, true);
    drawShopfrontWindow(ctx, bx + Math.round(w * 0.62), gy - 18, Math.round(w * 0.3), 13, '#cfc6b6', '#2c343c', 3, true);
    // Shaded timber pergola verandah
    drawVerandah(ctx, bx - 2, gy - 25, w + 4, 7, gy, {
      roofColor: '#6f533c',
      postColor: '#5c4532',
      style: 'timber',
      postCount: w >= 106 ? 5 : 4,
    });
  };

  const drawNarrowTuscanCasale = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string; stone: boolean }
  ) => {
    const roofH = Math.round(h * 0.22);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#958672', 'stone', tuft);
    drawChimney(ctx, bx + w - 13, eaveY - roofH + 1, 6, 12, '#a7957e', 2);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, opts.stone ? 'stone' : 'plaster', {
      quoins: shadeColor(opts.wall, -12),
    });
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'terracotta', 5);
    ctx.fillStyle = '#4e3c30';
    for (let rx = bx + 2; rx < bx + w - 2; rx += 7) {
      ctx.fillRect(Math.round(rx), eaveY + 1, 2, 2);
    }
    drawDoorway(ctx, bx + 9, gy, 13, 20, '#4c3c31', shadeColor(opts.wall, -16), true);
    drawWindow(ctx, bx + w - 20, gy - 20, 9, 12, { frameColor: '#cfc6b6', shutterColor: opts.shutter, warmGlint: true });
    drawWindow(ctx, bx + 10, eaveY + 8, 9, 12, { frameColor: '#cfc6b6', shutterColor: opts.shutter });
    drawWindow(ctx, bx + w - 19, eaveY + 8, 9, 12, {
      frameColor: '#cfc6b6',
      shutterColor: opts.shutter,
      closedShutters: true,
    });
  };

  const drawCornerTuscanPalazzo = (
    ctx: CanvasRenderingContext2D,
    bx: number,
    gy: number,
    w: number,
    h: number,
    opts: { wall: string; roof: string; shutter: string; archedUpper: boolean }
  ) => {
    const roofH = Math.round(h * 0.19);
    const bodyH = h - roofH;
    const eaveY = gy - bodyH;
    drawFoundationPlinth(ctx, bx, gy, w, '#958672', 'stone', tuft);
    drawChimney(ctx, bx + 12, eaveY - roofH + 1, 7, 13, '#a4937c', 2);
    drawFacadeWall(ctx, bx, eaveY, w, bodyH, opts.wall, 'plaster', {
      quoins: shadeColor(opts.wall, -12),
    });
    drawFacadeWall(ctx, bx, gy - 26, w, 26, shadeColor(opts.wall, -8), 'stone');
    drawPitchedRoof(ctx, bx, eaveY, w, roofH, opts.roof, 'terracotta', 5);
    ctx.fillStyle = '#4e3c30';
    for (let rx = bx + 2; rx < bx + w - 2; rx += 8) {
      ctx.fillRect(Math.round(rx), eaveY + 1, 2, 2);
    }

    // Stringcourse + upper shuttered windows
    ctx.fillStyle = shadeColor(opts.wall, -16);
    ctx.fillRect(Math.round(bx + 1), gy - 27, Math.round(w - 2), 2);
    const uY = eaveY + 10;
    for (let c = 0; c < 3; c++) {
      const wx = bx + 11 + (c * (w - 31)) / 2;
      drawWindow(ctx, wx, uY, 9, 13, {
        frameColor: '#cfc6b6',
        shutterColor: opts.shutter,
        arched: opts.archedUpper,
        warmGlint: c === 1,
      });
    }
    // Arched stone loggia openings on ground floor
    drawDoorway(ctx, bx + 10, gy, 14, 21, '#473930', '#a99a85', true);
    drawDoorway(ctx, bx + Math.round(w * 0.43), gy, 14, 21, '#4f3f33', '#a99a85', true);
    drawDoorway(ctx, bx + w - 24, gy, 14, 21, '#473930', '#a99a85', true);
  };

  return [
    {
      widthPx: 112,
      heightPx: 50,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTrattoria(ctx, bx, gy, w, h, {
          wall: '#c29e74',
          roof: '#945945',
          shutter: '#455947',
          fascia: '#5d473a',
          texture: 'plaster',
        }),
    },
    {
      widthPx: 98,
      heightPx: 48,
      archetype: 'wide-storefront',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawWideTrattoria(ctx, bx, gy, w, h, {
          wall: '#bfb096',
          roof: '#975d49',
          shutter: '#4c5f4c',
          fascia: '#475948',
          texture: 'stone',
        }),
    },
    {
      widthPx: 56,
      heightPx: 66,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowTuscanCasale(ctx, bx, gy, w, h, {
          wall: '#b88565',
          roof: '#8c5340',
          shutter: '#3f5343',
          stone: false,
        }),
    },
    {
      widthPx: 64,
      heightPx: 72,
      archetype: 'narrow-cottage',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawNarrowTuscanCasale(ctx, bx, gy, w, h, {
          wall: '#bfb096',
          roof: '#945a46',
          shutter: '#485b48',
          stone: true,
        }),
    },
    {
      widthPx: 86,
      heightPx: 94,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerTuscanPalazzo(ctx, bx, gy, w, h, {
          wall: '#c6a87d',
          roof: '#925a46',
          shutter: '#455947',
          archedUpper: true,
        }),
    },
    {
      widthPx: 78,
      heightPx: 88,
      archetype: 'tall-hotel',
      edgeFriendly: false,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) =>
        drawCornerTuscanPalazzo(ctx, bx, gy, w, h, {
          wall: '#bc8d6b',
          roof: '#8b5542',
          shutter: '#425545',
          archedUpper: false,
        }),
    },
    {
      widthPx: 52,
      heightPx: 40,
      archetype: 'low-filler',
      edgeFriendly: true,
      allowFlip: true,
      draw: (ctx, bx, gy, w, h) => {
        // Low Tuscan stone wine-cellar / olive barn
        const roofH = 10;
        const bodyH = h - roofH;
        drawFoundationPlinth(ctx, bx, gy, w, '#8e806d', 'stone', tuft);
        drawFacadeWall(ctx, bx, gy - bodyH, w, bodyH, '#b8a68d', 'stone', { quoins: '#a39179' });
        drawPitchedRoof(ctx, bx, gy - bodyH, w, roofH, '#925a46', 'terracotta', 4);
        drawDoorway(ctx, bx + 9, gy, 15, 20, '#4a3a2f', '#a1917c', true);
        drawWindow(ctx, bx + 31, gy - 17, 9, 9, { frameColor: '#cfc6b6', shutterColor: '#465a47', closedShutters: true });
      },
    },
  ];
}

/**
 * Scales a biome's 7 procedural building variants to true-to-life ~1.9x architectural proportions
 * beside ~45px seated cyclists and ~36-40px standing spectators:
 * - Ground-floor doorways stand ~34-40px tall
 * - 1-story rural/shop facades (`wide-storefront`, `low-filler`): ~85-110px tall
 * - 2- to 3-story town rowhouses, cottages & machiya (`narrow-cottage`, `tall-hotel`): ~125-175px tall
 * - `city` biome storefronts: ~105-140px tall (leaving room above for the `mid-city` skyline / far ridges)
 */
function scaleBiomeVariants(
  variants: readonly BuildingVariantMeta[],
  biome: SceneryBiomeId
): BuildingVariantMeta[] {
  return variants.map((v) => {
    const templateWidthPx = v.widthPx;
    const templateHeightPx = v.heightPx;
    const widthPx = Math.round(templateWidthPx * BUILDING_ARCH_SCALE);

    let heightPx: number;
    if (biome === 'city') {
      // City biome storefronts: ~105-140px tall (leaving room above for mid-city skyline & far ridges)
      if (v.archetype === 'wide-storefront') {
        heightPx = Math.max(106, Math.min(116, Math.round(templateHeightPx * 2.18)));
      } else if (v.archetype === 'narrow-cottage') {
        heightPx = Math.max(118, Math.min(130, Math.round(templateHeightPx * BUILDING_ARCH_SCALE)));
      } else if (v.archetype === 'tall-hotel') {
        heightPx = Math.max(132, Math.min(138, Math.round(templateHeightPx * BUILDING_ARCH_SCALE)));
      } else {
        // low-filler urban corner shopfront / bike shop annex
        heightPx = Math.max(105, Math.min(112, Math.round(templateHeightPx * 2.4)));
      }
    } else {
      if (v.archetype === 'wide-storefront') {
        // 1-story rural/shop facades: ~85-110px tall
        heightPx = Math.max(90, Math.min(108, Math.round(templateHeightPx * BUILDING_ARCH_SCALE)));
      } else if (v.archetype === 'low-filler') {
        // 1-story rural annex / workshop / barn: ~85-94px tall
        heightPx = Math.max(85, Math.min(94, Math.round(templateHeightPx * 2.08)));
      } else if (v.archetype === 'narrow-cottage') {
        // 2-story town cottages, townhouses & machiya: ~125-142px tall
        heightPx = Math.max(125, Math.min(142, Math.round(templateHeightPx * 1.95)));
      } else {
        // 2.5- to 3-story town rowhouses, corner hotels & machiya: ~162-175px tall
        heightPx = Math.max(162, Math.min(175, Math.round(templateHeightPx * BUILDING_ARCH_SCALE)));
      }
    }

    return {
      ...v,
      widthPx,
      heightPx,
      templateWidthPx,
      templateHeightPx,
    };
  });
}

const BIOME_VARIANT_SPECS: Record<SceneryBiomeId, readonly BuildingVariantMeta[]> = {
  alpine: scaleBiomeVariants(buildAlpineVariants(), 'alpine'),
  arid: scaleBiomeVariants(buildAridVariants(), 'arid'),
  city: scaleBiomeVariants(buildCityVariants(), 'city'),
  desert: scaleBiomeVariants(buildDesertVariants(), 'desert'),
  'east-asia': scaleBiomeVariants(buildEastAsiaVariants(), 'east-asia'),
  'french-countryside': scaleBiomeVariants(buildFrenchCountrysideVariants(), 'french-countryside'),
  mediterranean: scaleBiomeVariants(buildMediterraneanVariants(), 'mediterranean'),
  nordic: scaleBiomeVariants(buildNordicVariants(), 'nordic'),
  'northern-classics': scaleBiomeVariants(buildNorthernClassicsVariants(), 'northern-classics'),
  tuscany: scaleBiomeVariants(buildTuscanyVariants(), 'tuscany'),
};

export function getBiomeBuildingVariantCount(biome: SceneryBiomeId): number {
  return BIOME_VARIANT_SPECS[biome]?.length ?? 0;
}

// ============================================================================
// DPR-Sharp Offscreen Sprite Cache (Lazy Per-Biome, Zero Per-Frame Geometry Cost)
// ============================================================================

const biomeSpriteCache = new Map<SceneryBiomeId, CachedBiomeSprites>();

function getOrBuildBiomeSprites(biome: SceneryBiomeId): CachedBiomeSprites | null {
  if (typeof document === 'undefined') return null;

  // Always bake building sprites at >= 2x supersampling so sub-pixel floating-point compositing
  // glides smoothly on slopes and zoom changes with zero nearest-neighbor 1-2px vertical hopping
  // while keeping crisp 16-bit architectural silhouettes.
  const rawDpr =
    typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 2;
  const dpr = Math.max(2, Math.min(3, Math.ceil(rawDpr)));

  const existing = biomeSpriteCache.get(biome);
  if (existing && existing.dpr === dpr) {
    return existing;
  }

  const specs = BIOME_VARIANT_SPECS[biome] || BIOME_VARIANT_SPECS['french-countryside'];
  const sprites: CachedBuildingSprite[] = [];

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const templateW = spec.templateWidthPx ?? Math.round(spec.widthPx / BUILDING_ARCH_SCALE);
    const templateH = spec.templateHeightPx ?? Math.round(spec.heightPx / BUILDING_ARCH_SCALE);
    const scaleX = spec.widthPx / Math.max(1, templateW);
    const scaleY = spec.heightPx / Math.max(1, templateH);

    // Scaled padding so ~1.9x overhanging eaves, gable bargeboards, and chimneys never clip
    const padX = 24;
    const padTop = 34;
    const boxW = Math.ceil(spec.widthPx + padX * 2);
    const boxH = Math.ceil(spec.heightPx + padTop + BUILDING_PLINTH_DEPTH_PX + 4);
    const anchorX = boxW * 0.5;
    const anchorY = padTop + spec.heightPx;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(boxW * dpr);
    canvas.height = Math.round(boxH * dpr);
    const sctx = canvas.getContext('2d');
    if (sctx) {
      sctx.save();
      sctx.scale(dpr, dpr);
      sctx.translate(anchorX, anchorY);
      sctx.scale(scaleX, scaleY);
      sctx.imageSmoothingEnabled = false;
      spec.draw(sctx, -templateW * 0.5, 0, templateW, templateH);
      sctx.restore();
    }

    sprites.push({
      canvas,
      boxW,
      boxH,
      anchorX,
      anchorY,
      widthPx: spec.widthPx,
      heightPx: spec.heightPx,
    });
  }

  const entry: CachedBiomeSprites = { dpr, sprites };
  biomeSpriteCache.set(biome, entry);
  return entry;
}

export function clearBuildingSpriteCache(): void {
  biomeSpriteCache.clear();
}

// ============================================================================
// Deterministic Course Building Layout & Binary Search Culling
// ============================================================================

const courseLayoutCache = new Map<string, CourseBuildingLayout>();

function buildLayoutCacheKey(
  course: CourseRoute | null | undefined,
  activeBiome: SceneryBiomeId,
  scrollMultiplier: number,
  zones: readonly UrbanZone[]
): string {
  const courseId = course?.id || 'default-course';
  const totalKm = course?.totalDistanceKm ?? TRACK_TOTAL_DISTANCE_METERS / 1000;
  const zoneSig = zones
    .map((z) => `${Math.round(z.startM)}-${Math.round(z.endM)}:${z.density[0]}:${z.name || ''}`)
    .join(',');
  const sectorSig = (course?.sectors || []).map((s) => `${s.endKm}:${s.theme || ''}`).join('|');
  return `v2-1.9x|${courseId}|${totalKm.toFixed(2)}|${activeBiome}|${course?.midLayerOverride || ''}|s=${scrollMultiplier.toFixed(2)}|z=${zoneSig}|sec=${sectorSig}`;
}

function isOpenRuralBiome(biome: SceneryBiomeId): boolean {
  return biome === 'arid' || biome === 'desert' || biome === 'alpine';
}

/**
 * Picks how many varied buildings (1–3) form the next organic roadside cluster before an open
 * side-street gap appears.
 */
function pickClusterTargetSize(
  density: UrbanZoneDensity,
  edgeFactor: number,
  biome: SceneryBiomeId,
  rng: () => number
): number {
  const t = clamp01(edgeFactor);
  const openRural = isOpenRuralBiome(biome);
  if (t < 0.5) {
    // Outer town entry/exit fringe: mostly isolated structures with occasional cozy pairs
    return rng() < 0.78 ? 1 : 2;
  }
  if (t < 0.85) {
    // Inner transition ring: mix of solo and 2-building clusters
    return rng() < 0.45 ? 1 : rng() < 0.85 ? 2 : 3;
  }
  const r = rng();
  if (density === 'city') {
    return r < 0.1 ? 1 : r < 0.42 ? 2 : 3;
  }
  if (density === 'town') {
    if (openRural) {
      return r < 0.28 ? 1 : r < 0.72 ? 2 : 3;
    }
    return r < 0.14 ? 1 : r < 0.56 ? 2 : 3;
  }
  // 'village'
  return r < (openRural ? 0.45 : 0.36) ? 1 : r < 0.84 ? 2 : 3;
}

/**
 * Computes gap (in logical px at 1.0x zoom) between consecutive buildings:
 * - Non-overlapping intra-cluster spacing inside 1–3 building groups (tight rowhouse fronts in `city`,
 *   snug clusters in `town`, organic gaps in `village`)
 * - Irregular 35–130px open side-street gaps between clusters (wider for village, outskirts & arid/desert/alpine)
 */
function computeBuildingGapPx(
  density: UrbanZoneDensity,
  edgeFactor: number,
  biome: SceneryBiomeId,
  rng: () => number,
  endOfCluster: boolean
): number {
  const t = clamp01(edgeFactor);
  const edgeTaper = 1 - t;
  const openRural = isOpenRuralBiome(biome);
  const ruralBonus = openRural ? 16 + rng() * 20 : 0;

  if (!endOfCluster) {
    // Strictly non-overlapping intra-cluster rhythm so wide ~1.9x buildings never collide or stack
    if (density === 'city') {
      return 0 + rng() * 5 + edgeTaper * 12 + (openRural ? 4 : 0);
    }
    if (density === 'town') {
      return 3 + rng() * 10 + edgeTaper * 18 + (openRural ? 4 + rng() * 6 : 0);
    }
    // Village cluster pair/trio
    return 8 + rng() * 14 + edgeTaper * 22 + (openRural ? 4 + rng() * 6 : 0);
  }

  // Open side-street / paddock gap between clusters (35–130px range, smoothly wider at outer 150m town edges)
  if (density === 'city') {
    if (t >= 0.7) {
      return 35 + rng() * 34 + ruralBonus * 0.35;
    }
    return Math.min(130, 52 + edgeTaper * 54 + rng() * 24);
  }

  if (density === 'town') {
    const baseMin = openRural ? 48 : 35;
    const baseSpan = openRural ? 48 : 38;
    const edgeExtra = edgeTaper * 58;
    return Math.min(130, baseMin + rng() * baseSpan + edgeExtra);
  }

  // 'village': generous 55–130px open gaps with fences, trees, bushes, and utility poles
  const baseMin = openRural ? 64 : 52;
  const baseSpan = openRural ? 48 : 44;
  const edgeExtra = edgeTaper * 40;
  return Math.min(130, baseMin + rng() * baseSpan + edgeExtra);
}

function findCourseSectorThemeAtMeters(
  course: CourseRoute | null | undefined,
  courseMeters: number
): RouteTheme | undefined {
  const sectors = course?.sectors;
  if (!Array.isArray(sectors) || sectors.length === 0) return undefined;
  const km = courseMeters / 1000;
  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    if (km >= s.startKm && km <= s.endKm) {
      return s.theme;
    }
  }
  return sectors[sectors.length - 1]?.theme;
}

/**
 * Precomputes a deterministic sorted array of roadside building slots for the course
 * scaled by `scrollMultiplier` (1.0x AI Simulation, 2.0x Smart Trainer) while preserving
 * fixed logical sprite widths so town boundaries align with exact course kilometers.
 */
export function buildCourseBuildings(
  course: CourseRoute | null | undefined,
  activeTheme?: RouteTheme | SceneryPresetId | null,
  sceneryScrollMultiplier: number = DEFAULT_SCROLL_MULTIPLIER,
  finishDistanceOverride?: number,
  urbanZonesOverride?: readonly UrbanZone[]
): CourseBuildingLayout {
  const scrollMultiplier = resolveBuildingScrollMultiplier(sceneryScrollMultiplier);
  const totalDistanceMeters = Math.max(
    400,
    Math.round(
      finishDistanceOverride ??
        (((course?.totalDistanceKm && Number.isFinite(course.totalDistanceKm)
          ? course.totalDistanceKm
          : TRACK_TOTAL_DISTANCE_METERS / 1000) || 10) *
          1000)
    )
  );
  const activeBiome = resolveArchitectureBiome(course, activeTheme);
  const zones: UrbanZone[] =
    urbanZonesOverride && urbanZonesOverride.length > 0
      ? [...urbanZonesOverride]
      : getEffectiveUrbanZones(course, activeBiome);
  const cacheKey = `${buildLayoutCacheKey(course, activeBiome, scrollMultiplier, zones)}|fin=${totalDistanceMeters}`;

  const cached = courseLayoutCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const slots: BuildingSlot[] = [];
  const props: StreetPropSlot[] = [];
  const signs: TownSignSlot[] = [];
  const pennants: OverheadPennantSpan[] = [];
  const baseSeed = hashString32(`${course?.id || 'default'}|buildings|${scrollMultiplier.toFixed(2)}`);

  for (let zi = 0; zi < zones.length; zi++) {
    const zone = zones[zi];
    const zoneStartCourseM = Math.max(0, zone.startM);
    const zoneEndCourseM = Math.min(totalDistanceMeters, zone.endM);
    if (zoneEndCourseM - zoneStartCourseM < 30) continue;

    // Scale zone span into scenery-scroll meters (buildings keep fixed logical pixel widths!)
    const scrollStartM = zoneStartCourseM * scrollMultiplier;
    const scrollEndM = zoneEndCourseM * scrollMultiplier;

    const isFullCourseCity =
      zone.density === 'city' &&
      zoneStartCourseM <= 5 &&
      zoneEndCourseM >= totalDistanceMeters - 5;
    const touchesCourseStart = zoneStartCourseM <= 5;
    const touchesCourseFinish = zoneEndCourseM >= totalDistanceMeters - 5;

    // Town Entry / Exit Signs whenever an UrbanZone carries a settlement name (skip on endless full-course city)
    const trimmedName = typeof zone.name === 'string' ? zone.name.trim() : '';
    if (trimmedName && !isFullCourseCity) {
      const startSectorTheme = findCourseSectorThemeAtMeters(course, zoneStartCourseM);
      const startBiome = resolveArchitectureBiome(course, startSectorTheme || activeTheme);
      signs.push({
        scrollMeters: scrollStartM,
        courseMeters: zoneStartCourseM,
        biome: startBiome,
        kind: 'entry',
        name: trimmedName,
      });

      const endSectorTheme = findCourseSectorThemeAtMeters(course, zoneEndCourseM);
      const endBiome = resolveArchitectureBiome(course, endSectorTheme || activeTheme);
      signs.push({
        scrollMeters: scrollEndM,
        courseMeters: zoneEndCourseM,
        biome: endBiome,
        kind: 'exit',
        name: trimmedName,
      });
    }

    const rng = createRng(baseSeed ^ Math.imul(zi + 1, 0x9e3779b1));
    let cursorScrollM = scrollStartM + (isFullCourseCity ? 0 : (10 + rng() * 18) / BASE_PIXELS_PER_METER);
    let lastVariantIdx = -1;
    let lastArchetype: BuildingArchetype | null = null;
    let clusterCount = 0;
    let clusterTarget = 2;
    const zoneSlotsStartIdx = slots.length;

    while (cursorScrollM < scrollEndM) {
      const courseM = cursorScrollM / scrollMultiplier;

      // Determine smooth 150m edge taper factor in true course meters
      let edgeFactor = 1.0;
      if (!isFullCourseCity) {
        const distFromStartM = touchesCourseStart
          ? TOWN_EDGE_TAPER_COURSE_METERS * 0.7 + (courseM - zoneStartCourseM)
          : courseM - zoneStartCourseM;
        const distFromEndM = touchesCourseFinish
          ? TOWN_EDGE_TAPER_COURSE_METERS * 0.8 + (zoneEndCourseM - courseM)
          : zoneEndCourseM - courseM;
        const nearestEdgeM = Math.min(distFromStartM, distFromEndM);
        edgeFactor = clamp01(nearestEdgeM / TOWN_EDGE_TAPER_COURSE_METERS);
      }

      // Resolve biome at this building's true course distance so multi-biome stages adapt cleanly
      const sectorTheme = findCourseSectorThemeAtMeters(course, courseM);
      const biome = resolveArchitectureBiome(course, sectorTheme || activeTheme);
      const variants = BIOME_VARIANT_SPECS[biome] || BIOME_VARIANT_SPECS['french-countryside'];

      if (clusterCount === 0) {
        clusterTarget = pickClusterTargetSize(zone.density, edgeFactor, biome, rng);
      }

      // At outer town edges, prefer detached / edge-friendly houses, cottages, storefronts, and sheds
      const preferEdge = edgeFactor < 0.45;
      let pool: number[] = [];
      for (let vi = 0; vi < variants.length; vi++) {
        if (preferEdge && !variants[vi].edgeFriendly) continue;
        // Never allow two identical building templates side by side
        if (vi === lastVariantIdx) continue;
        pool.push(vi);
      }
      if (pool.length === 0) {
        for (let vi = 0; vi < variants.length; vi++) {
          if (vi !== lastVariantIdx) pool.push(vi);
        }
      }
      if (pool.length === 0) {
        pool = [0];
      }

      // Strongly encourage varied silhouettes inside each cluster (avoid back-to-back same archetype)
      const prevArchetype: BuildingArchetype | null = lastArchetype;
      let variedPool: number[] =
        prevArchetype !== null
          ? pool.filter((vi) => variants[vi].archetype !== prevArchetype)
          : pool;
      if (variedPool.length === 0) {
        variedPool = pool;
      }

      const variantIdx: number = variedPool[Math.floor(rng() * variedPool.length)];
      const spec: BuildingVariantMeta = variants[variantIdx];
      lastVariantIdx = variantIdx;
      lastArchetype = spec.archetype;

      const halfWidthScrollM = (spec.widthPx * 0.5) / BASE_PIXELS_PER_METER;
      const centerScrollM = cursorScrollM + halfWidthScrollM;
      if (centerScrollM + halfWidthScrollM > scrollEndM + 1.0) {
        break;
      }

      const flipX = spec.allowFlip && rng() < 0.45;
      slots.push({
        scrollMeters: centerScrollM,
        courseMeters: centerScrollM / scrollMultiplier,
        biome,
        variantIdx,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        flipX,
        density: zone.density,
        seed: (Math.floor(rng() * 0xffffffff) >>> 0),
      });

      clusterCount += 1;
      const endOfCluster = clusterCount >= clusterTarget;
      const gapPx = computeBuildingGapPx(zone.density, edgeFactor, biome, rng, endOfCluster);
      if (endOfCluster) {
        clusterCount = 0;
      }

      cursorScrollM = centerScrollM + halfWidthScrollM + gapPx / BASE_PIXELS_PER_METER;
    }

    // Populate inter-building & open side-street gap props (~1.7x scaled) + overhead race pennants
    const propRng = createRng(baseSeed ^ Math.imul(zi + 17, 0x85ebca6b));
    let buildingsSinceLamp = Math.floor(propRng() * 2);
    let gapsSincePole = Math.floor(propRng() * 2);

    for (let si = zoneSlotsStartIdx; si < slots.length - 1; si++) {
      const leftB = slots[si];
      const rightB = slots[si + 1];
      const leftEdgeM = leftB.scrollMeters + (leftB.widthPx * 0.5) / BASE_PIXELS_PER_METER;
      const rightEdgeM = rightB.scrollMeters - (rightB.widthPx * 0.5) / BASE_PIXELS_PER_METER;
      const gapPx = (rightEdgeM - leftEdgeM) * BASE_PIXELS_PER_METER;
      const midScrollM = (leftEdgeM + rightEdgeM) * 0.5;
      const midCourseM = midScrollM / scrollMultiplier;
      const distToFinishM = totalDistanceMeters - midCourseM;
      const openRural = isOpenRuralBiome(leftB.biome);

      buildingsSinceLamp += 1;
      if (gapPx >= 34) {
        gapsSincePole += 1;
      }

      // 1. Open side-street & paddock gaps (35–130px): weathered fences, garden walls, small sheds,
      //    trees, bushes, and wooden utility poles (all scaled ~1.7x to match ~1.9x buildings)
      if (gapPx >= 34) {
        // Low timber fence or stone/brick garden wall bridging part of the open gap
        if (zone.density !== 'city' || propRng() < 0.35) {
          const useTimberFence =
            openRural ||
            leftB.biome === 'nordic' ||
            (leftB.biome === 'french-countryside' && propRng() < 0.45);
          const spanW = Math.min(82, Math.max(28, Math.round(gapPx * 0.62)));
          const maxJitter = Math.max(0, gapPx - spanW - 8);
          const offsetPx = (propRng() - 0.5) * maxJitter * 0.5;
          const wallScrollM = midScrollM + offsetPx / BASE_PIXELS_PER_METER;
          props.push({
            scrollMeters: wallScrollM,
            courseMeters: wallScrollM / scrollMultiplier,
            biome: leftB.biome,
            kind: useTimberFence ? 'fence' : 'garden-wall',
            widthPx: spanW,
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }

        // Occasional small weathered shed tucked into wide 78–130px rural/town gaps
        if (gapPx >= 78 && zone.density !== 'city' && propRng() < (openRural ? 0.42 : 0.28)) {
          const shedW = Math.min(Math.round(gapPx - 16), Math.round((28 + Math.floor(propRng() * 6)) * STREET_PROP_SCALE));
          const maxShedOffset = Math.max(0, (gapPx - shedW) * 0.32);
          const sideSign = propRng() < 0.5 ? -1 : 1;
          const shedScrollM = midScrollM + (sideSign * maxShedOffset) / BASE_PIXELS_PER_METER;
          props.push({
            scrollMeters: shedScrollM,
            courseMeters: shedScrollM / scrollMultiplier,
            biome: leftB.biome,
            kind: 'shed',
            widthPx: shedW,
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }

        // Biome street tree in side-street / paddock gap
        const treeW = Math.round(20 * STREET_PROP_SCALE);
        if (gapPx >= treeW + 4 && propRng() < (openRural ? 0.72 : 0.65)) {
          const maxTreeOffset = Math.max(0, (gapPx - treeW) * 0.42);
          const treeOffsetPx = (propRng() - 0.5) * maxTreeOffset;
          const treeScrollM = midScrollM + treeOffsetPx / BASE_PIXELS_PER_METER;
          props.push({
            scrollMeters: treeScrollM,
            courseMeters: treeScrollM / scrollMultiplier,
            biome: leftB.biome,
            kind: 'street-tree',
            widthPx: treeW,
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }

        // Low biome bush / scrub clump along the gap edge
        const bushW = Math.round(16 * STREET_PROP_SCALE);
        if (gapPx >= bushW + 4 && propRng() < 0.62) {
          const maxBushOffset = Math.max(0, (gapPx - bushW) * 0.46);
          const bushOffsetPx = (propRng() - 0.5) * maxBushOffset;
          const bushScrollM = midScrollM + bushOffsetPx / BASE_PIXELS_PER_METER;
          props.push({
            scrollMeters: bushScrollM,
            courseMeters: bushScrollM / scrollMultiplier,
            biome: leftB.biome,
            kind: 'bush',
            widthPx: bushW,
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }

        // Weathered wooden utility pole in rural/town/village open gaps
        const poleW = Math.round(14 * STREET_PROP_SCALE);
        if (
          zone.density !== 'city' &&
          gapsSincePole >= (openRural ? 2 : 3) &&
          propRng() < (openRural ? 0.75 : 0.52)
        ) {
          gapsSincePole = 0;
          const maxPoleOffset = Math.max(0, Math.min(20, (gapPx - poleW) * 0.35));
          const poleOffsetPx = (propRng() < 0.5 ? -1 : 1) * maxPoleOffset;
          const poleScrollM = midScrollM + poleOffsetPx / BASE_PIXELS_PER_METER;
          props.push({
            scrollMeters: poleScrollM,
            courseMeters: poleScrollM / scrollMultiplier,
            biome: leftB.biome,
            kind: 'utility-pole',
            widthPx: poleW,
            variant: Math.floor(propRng() * 2),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }
      } else {
        // Moderate intra-cluster gaps (18–33px): garden wall or single street tree
        if (gapPx >= 24 && zone.density !== 'city' && propRng() < 0.45) {
          const wallW = Math.max(18, Math.round(gapPx - 4));
          props.push({
            scrollMeters: midScrollM,
            courseMeters: midCourseM,
            biome: leftB.biome,
            kind: openRural ? 'fence' : 'garden-wall',
            widthPx: wallW,
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        } else if (gapPx >= 20 && propRng() < 0.45) {
          props.push({
            scrollMeters: midScrollM,
            courseMeters: midCourseM,
            biome: leftB.biome,
            kind: 'street-tree',
            widthPx: Math.round(18 * STREET_PROP_SCALE),
            variant: Math.floor(propRng() * 3),
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }
      }

      // 2. Slim vintage/modern lamppost spaced rhythmically along the town street
      const lampCadence = zone.density === 'city' ? 2 : zone.density === 'town' ? 3 : 4;
      if (buildingsSinceLamp >= lampCadence && gapPx >= 4) {
        buildingsSinceLamp = 0;
        const lampScrollM =
          gapPx >= 18
            ? midScrollM + (propRng() < 0.5 ? -5 : 5) / BASE_PIXELS_PER_METER
            : midScrollM;
        props.push({
          scrollMeters: lampScrollM,
          courseMeters: lampScrollM / scrollMultiplier,
          biome: leftB.biome,
          kind: 'lamppost',
          widthPx: Math.round(10 * STREET_PROP_SCALE),
          variant: Math.floor(propRng() * 2),
          seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
        });
      }

      // 3. Festive overhead race pennants strung between adjacent roofs near finish or inside city zones
      const nearFinish = distToFinishM <= 450 && distToFinishM >= -25;
      const isCityFestive = zone.density === 'city' && propRng() < 0.34;
      if ((nearFinish || isCityFestive) && gapPx >= 4 && gapPx <= 96) {
        if (!nearFinish || propRng() < 0.65) {
          pennants.push({
            startScrollMeters: leftEdgeM - 3 / BASE_PIXELS_PER_METER,
            endScrollMeters: rightEdgeM + 3 / BASE_PIXELS_PER_METER,
            leftAnchorHeightPx: leftB.heightPx * 0.78,
            rightAnchorHeightPx: rightB.heightPx * 0.78,
            biome: leftB.biome,
            seed: (Math.floor(propRng() * 0xffffffff) >>> 0),
          });
        }
      }
    }
  }

  slots.sort((a, b) => a.scrollMeters - b.scrollMeters);
  props.sort((a, b) => a.scrollMeters - b.scrollMeters);
  signs.sort((a, b) => a.scrollMeters - b.scrollMeters);
  pennants.sort((a, b) => a.startScrollMeters - b.startScrollMeters);

  const layout: CourseBuildingLayout = {
    cacheKey,
    scrollMultiplier,
    totalDistanceMeters,
    zones,
    slots,
    props,
    signs,
    pennants,
  };

  if (courseLayoutCache.size > 16) {
    const oldestKey = courseLayoutCache.keys().next().value;
    if (oldestKey !== undefined) {
      courseLayoutCache.delete(oldestKey);
    }
  }
  courseLayoutCache.set(cacheKey, layout);
  return layout;
}

/**
 * Binary search returning the first index in `slots` with `scrollMeters >= targetScrollMeters`.
 */
export function lowerBoundBuildingSlot<T extends { scrollMeters: number }>(
  slots: readonly T[],
  targetScrollMeters: number
): number {
  let lo = 0;
  let hi = slots.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (slots[mid].scrollMeters < targetScrollMeters) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function lowerBoundPennantSpan(
  spans: readonly OverheadPennantSpan[],
  targetScrollMeters: number
): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid].endScrollMeters < targetScrollMeters) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

// ============================================================================
// Street Furniture, Overhead Pennants, Urban Sidewalk & Town-Limit Sign Drawers
// ============================================================================

function drawStreetProp(
  ctx: CanvasRenderingContext2D,
  prop: StreetPropSlot,
  screenX: number,
  groundY: number,
  scale: number
): void {
  const propScale = scale * STREET_PROP_SCALE;
  ctx.save();
  ctx.translate(screenX, groundY);
  ctx.scale(propScale, propScale);

  // Convert logical slot widthPx into local template width so spans fit their exact inter-building gap
  const localWidth = Math.max(12, prop.widthPx / STREET_PROP_SCALE);

  if (prop.kind === 'fence') {
    // Weathered timber post-and-rail / paddock fence rooted with dirt/grass tufts
    const w = localWidth;
    const h = 12 + (prop.variant % 2) * 2;
    const x = -w * 0.5;
    const wood =
      prop.biome === 'arid' || prop.biome === 'desert'
        ? '#8c745a'
        : prop.biome === 'nordic'
        ? '#776b5e'
        : '#735c47';
    const woodHi = shadeColor(wood, 14);
    const woodDark = shadeColor(wood, -16);
    const tuft =
      prop.biome === 'arid' || prop.biome === 'desert' ? '#8c7952' : '#586947';

    // Horizontal rails
    const rail1Y = -h + 3;
    const rail2Y = -Math.round(h * 0.42);
    ctx.fillStyle = wood;
    ctx.fillRect(Math.round(x), rail1Y, Math.round(w), 2);
    ctx.fillRect(Math.round(x), rail2Y, Math.round(w), 2);
    ctx.fillStyle = woodHi;
    ctx.fillRect(Math.round(x), rail1Y, Math.round(w), 1);
    ctx.fillStyle = woodDark;
    ctx.fillRect(Math.round(x), rail1Y + 2, Math.round(w), 1);
    ctx.fillRect(Math.round(x), rail2Y + 2, Math.round(w), 1);

    // Fence posts extending into ground plinth
    const postStep = Math.max(8, Math.round(w / Math.max(3, Math.round(w / 10))));
    for (let px = x; px <= x + w - 2; px += postStep) {
      const rx = Math.round(px);
      ctx.fillStyle = wood;
      ctx.fillRect(rx, -h, 2.5, h + 14);
      ctx.fillStyle = woodHi;
      ctx.fillRect(rx, -h, 1, h);
      ctx.fillStyle = woodDark;
      ctx.fillRect(rx + 1.8, -h, 0.8, h + 14);
    }
    // Base contact shadow + tufts
    ctx.fillStyle = 'rgba(20, 18, 28, 0.2)';
    ctx.fillRect(Math.round(x), -1, Math.round(w), 2);
    ctx.fillStyle = tuft;
    ctx.fillRect(Math.round(x + 2), -2.5, 3.5, 2.5);
    ctx.fillRect(Math.round(x + w - 6), -2.5, 4, 2.5);
  } else if (prop.kind === 'shed') {
    // Small weathered roadside shed / corrugated lean-to in wide open town gaps
    const w = localWidth;
    const h = 24 + (prop.variant % 2) * 4;
    const roofH = 7;
    const bodyH = h - roofH;
    const x = -w * 0.5;
    const isArid = prop.biome === 'arid' || prop.biome === 'desert';
    const wallCol = isArid ? '#a99378' : prop.biome === 'nordic' ? '#824d46' : '#856c54';
    const roofCol = isArid ? '#855a49' : '#4a4e56';
    const tuft = isArid ? '#8c7952' : '#586947';

    drawFoundationPlinth(ctx, x, 0, w, isArid ? '#8f7c66' : '#736f6a', isArid ? 'sandstone' : 'stone', tuft);
    drawFacadeWall(ctx, x, -bodyH, w, bodyH, wallCol, isArid ? 'clapboard' : 'timber');
    drawPitchedRoof(ctx, x, -bodyH, w, roofH, roofCol, isArid ? 'corrugated' : 'slate', 3);
    drawDoorway(ctx, x + Math.round(w * 0.34), 0, 10, 15, shadeColor(wallCol, -22), shadeColor(wallCol, -10));
  } else if (prop.kind === 'bush') {
    // Low biome scrub / hedgerow bush rooted at groundY
    const isArid = prop.biome === 'arid' || prop.biome === 'desert';
    const base = isArid
      ? '#7c815a'
      : prop.biome === 'mediterranean' || prop.biome === 'tuscany'
      ? '#5b6c4a'
      : '#4b6344';
    const hi = shadeColor(base, 14);
    const dark = shadeColor(base, -15);
    const r = 6 + (prop.variant % 3) * 1.5;

    ctx.fillStyle = 'rgba(20, 18, 28, 0.22)';
    ctx.fillRect(-r - 2, -1, r * 2 + 4, 2);
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.arc(3, -r * 0.6, r * 0.85, 0, Math.PI * 2);
    ctx.arc(-4, -r * 0.55, r * 0.78, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = base;
    ctx.beginPath();
    ctx.arc(0, -r * 0.78, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = hi;
    ctx.beginPath();
    ctx.arc(-2.5, -r * 1.0, r * 0.55, 0, Math.PI * 2);
    ctx.fill();
  } else if (prop.kind === 'utility-pole') {
    // Slim weathered wooden utility/telegraph pole with timber crossarm & ceramic insulators
    const poleH = 54 + (prop.variant % 2) * 6;
    ctx.fillStyle = '#5c4b3b';
    ctx.fillRect(-1.5, -poleH, 3, poleH + 16);
    ctx.fillStyle = '#7b6652';
    ctx.fillRect(-1.5, -poleH, 1, poleH);
    ctx.fillStyle = 'rgba(20, 18, 28, 0.24)';
    ctx.fillRect(1.5, -poleH + 2, 1, poleH - 2);
    // Upper crossarm + diagonal brace
    ctx.fillStyle = '#5a4939';
    ctx.fillRect(-8, -poleH + 6, 16, 2);
    ctx.fillStyle = '#786450';
    ctx.fillRect(-8, -poleH + 6, 16, 1);
    // Tiny pale ceramic insulators
    ctx.fillStyle = '#cfc9be';
    ctx.fillRect(-7, -poleH + 4, 2, 2);
    ctx.fillRect(5, -poleH + 4, 2, 2);
    if (prop.variant === 1) {
      ctx.fillStyle = '#5a4939';
      ctx.fillRect(-6, -poleH + 12, 12, 2);
      ctx.fillStyle = '#cfc9be';
      ctx.fillRect(-5, -poleH + 10, 2, 2);
      ctx.fillRect(3, -poleH + 10, 2, 2);
    }
  } else if (prop.kind === 'garden-wall') {
    const w = localWidth;
    const h = 16 + (prop.variant % 2) * 3;
    const x = -w * 0.5;
    let wallColor = '#b4aa98';
    let capColor = '#93897a';
    let plinthStyle: 'stone' | 'brick' | 'sandstone' | 'granite' = 'stone';

    switch (prop.biome) {
      case 'northern-classics':
        wallColor = '#84554b';
        capColor = '#bbb4a6';
        plinthStyle = 'brick';
        break;
      case 'desert':
      case 'arid':
        wallColor = '#bfa482';
        capColor = '#9b8162';
        plinthStyle = 'sandstone';
        break;
      case 'mediterranean':
        wallColor = '#cfc9be';
        capColor = '#9b624d';
        break;
      case 'east-asia':
        wallColor = '#cac4b8';
        capColor = '#3f454e';
        plinthStyle = 'granite';
        break;
      case 'nordic':
        wallColor = '#7d8084';
        capColor = '#c9c4ba';
        plinthStyle = 'granite';
        break;
      case 'tuscany':
        wallColor = '#b89a76';
        capColor = '#945b47';
        break;
      default:
        break;
    }

    drawFoundationPlinth(ctx, x, 0, w, shadeColor(wallColor, -14), plinthStyle);
    drawFacadeWall(
      ctx,
      x,
      -h,
      w,
      h,
      wallColor,
      prop.biome === 'northern-classics' ? 'brick' : 'stone'
    );
    ctx.fillStyle = capColor;
    ctx.fillRect(Math.round(x - 1), -h - 2, Math.round(w + 2), 2.5);
    ctx.fillStyle = SUN_EDGE_RGBA;
    ctx.fillRect(Math.round(x - 1), -h - 2, Math.round(w + 2), INV_ARCH_SCALE);
  } else if (prop.kind === 'street-tree') {
    const isCypress =
      prop.biome === 'tuscany' ||
      (prop.biome === 'mediterranean' && prop.variant % 2 === 0);
    const isEucalyptus = prop.biome === 'arid';
    const isPalm = prop.biome === 'desert';
    const isMaple = prop.biome === 'east-asia';

    if (isEucalyptus) {
      // Australian Outback gum / eucalyptus tree rooted cleanly into dusty verge
      const trunkH = 26 + (prop.variant % 2) * 5;
      ctx.fillStyle = 'rgba(20, 18, 28, 0.22)';
      ctx.fillRect(-5, -1, 10, 2);
      ctx.fillStyle = '#9b8f7f'; // pale bark eucalyptus trunk
      ctx.fillRect(-2, -trunkH, 4, trunkH + 14);
      ctx.fillStyle = '#b9afa0';
      ctx.fillRect(-2, -trunkH, 1.5, trunkH);
      // Forking limbs
      ctx.fillStyle = '#8e8273';
      ctx.fillRect(-5, -trunkH - 2, 4, 2);
      ctx.fillRect(1, -trunkH - 4, 5, 2);
      // Airy dusty sage-eucalyptus canopy clusters
      const cy = -trunkH - 10;
      const leaf = '#647656';
      ctx.fillStyle = shadeColor(leaf, -14);
      ctx.beginPath();
      ctx.arc(5, cy + 3, 9, 0, Math.PI * 2);
      ctx.arc(-6, cy + 4, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = leaf;
      ctx.beginPath();
      ctx.arc(0, cy, 11, 0, Math.PI * 2);
      ctx.arc(7, cy + 1, 7.5, 0, Math.PI * 2);
      ctx.arc(-7, cy + 2, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = shadeColor(leaf, 14);
      ctx.beginPath();
      ctx.arc(-3, cy - 3, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = OUTLINE_RGBA;
      ctx.lineWidth = INV_ARCH_SCALE;
      ctx.beginPath();
      ctx.arc(0, cy, 11, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // Compact terracotta pot or stone planter box + subtle plinth so tree anchors on hills
      drawFoundationPlinth(ctx, -6, 0, 12, '#7c766d', 'stone');
      const potColor =
        prop.biome === 'tuscany' || prop.biome === 'mediterranean' || prop.biome === 'desert'
          ? '#9d624c'
          : '#7c7f85';
      fillAndOutlineRect(ctx, -6, -9, 12, 9, potColor);
      ctx.fillStyle = shadeColor(potColor, 12);
      ctx.fillRect(-7, -10, 14, 2);

      if (isCypress) {
        const treeH = 44 + (prop.variant % 2) * 8;
        ctx.fillStyle = '#4f3e32';
        ctx.fillRect(-1.5, -14, 3, 6);
        ctx.beginPath();
        ctx.moveTo(0, -10 - treeH);
        ctx.quadraticCurveTo(8, -10 - treeH * 0.4, 5.5, -12);
        ctx.lineTo(-5.5, -12);
        ctx.quadraticCurveTo(-8, -10 - treeH * 0.4, 0, -10 - treeH);
        ctx.closePath();
        ctx.fillStyle = '#3d523a';
        ctx.fill();
        ctx.fillStyle = '#536b4d';
        ctx.fillRect(-4, -10 - treeH * 0.72, 3, Math.round(treeH * 0.56));
        ctx.strokeStyle = OUTLINE_RGBA;
        ctx.lineWidth = INV_ARCH_SCALE;
        ctx.stroke();
      } else if (isPalm) {
        ctx.fillStyle = '#6b5742';
        ctx.fillRect(-2, -24, 4, 15);
        ctx.fillStyle = '#53684a';
        ctx.fillRect(-11, -29, 22, 4);
        ctx.fillRect(-8, -33, 16, 4);
        ctx.fillStyle = '#697e5c';
        ctx.fillRect(-9, -31, 9, 3);
        ctx.fillStyle = '#405239';
        ctx.fillRect(-12, -25, 5, 3);
        ctx.fillRect(7, -25, 5, 3);
      } else {
        const trunkH = 18;
        ctx.fillStyle = '#57463a';
        ctx.fillRect(-1.5, -9 - trunkH, 3, trunkH);
        const leafBase = isMaple
          ? prop.variant === 0
            ? '#8e4d42'
            : '#495f47'
          : prop.biome === 'alpine' || prop.biome === 'nordic'
          ? '#3f5747'
          : '#4e6648';
        const leafHi = shadeColor(leafBase, 14);
        const leafDark = shadeColor(leafBase, -14);
        const cy = -9 - trunkH - 9;

        ctx.fillStyle = leafDark;
        ctx.beginPath();
        ctx.arc(2, cy + 2, 10, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = leafBase;
        ctx.beginPath();
        ctx.arc(0, cy, 10.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = leafHi;
        ctx.beginPath();
        ctx.arc(-3, cy - 3, 6.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = OUTLINE_RGBA;
        ctx.lineWidth = INV_ARCH_SCALE;
        ctx.beginPath();
        ctx.arc(0, cy, 10.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  } else {
    // Slim vintage/modern lamppost (dark charcoal shaft, stays unobtrusive behind riders)
    const isVintage =
      prop.biome === 'french-countryside' ||
      prop.biome === 'tuscany' ||
      prop.biome === 'mediterranean' ||
      prop.biome === 'northern-classics' ||
      prop.biome === 'alpine';
    const isEastAsia = prop.biome === 'east-asia';
    const poleH = isVintage ? 46 : 50;

    ctx.fillStyle = '#383d46';
    ctx.fillRect(-2, -3, 4, 16);

    ctx.fillStyle = isEastAsia ? '#433933' : '#2f343d';
    ctx.fillRect(-1, -poleH, 2, poleH);
    ctx.fillStyle = '#555c68';
    ctx.fillRect(-1, -poleH + 2, 0.8, poleH - 4);

    if (isEastAsia) {
      ctx.fillStyle = '#3a3f48';
      ctx.fillRect(-5, -poleH - 2, 10, 2);
      ctx.fillRect(-3, -poleH - 4, 6, 2);
      ctx.fillStyle = '#dcd1b4';
      ctx.fillRect(-3, -poleH, 6, 6);
      ctx.strokeStyle = OUTLINE_RGBA;
      ctx.lineWidth = INV_ARCH_SCALE;
      ctx.strokeRect(-3, -poleH, 6, 6);
    } else if (isVintage) {
      ctx.fillStyle = '#2d323b';
      ctx.fillRect(-3, -6, 6, 6);
      ctx.fillRect(-3, -poleH + 2, 6, 2);
      ctx.fillStyle = '#dcd4bd';
      ctx.fillRect(-2.5, -poleH - 5, 5, 6);
      ctx.fillStyle = '#2d323b';
      ctx.fillRect(-4, -poleH - 6, 8, 2);
      ctx.fillRect(-1, -poleH - 9, 2, 3);
    } else {
      ctx.fillStyle = '#343a44';
      ctx.fillRect(-1, -poleH - 2, 8, 2);
      ctx.fillStyle = '#cfd6de';
      ctx.fillRect(3, -poleH, 5, 2);
    }
  }

  ctx.restore();
}

const FESTIVE_PENNANT_PALETTE = ['#b54942', '#c8a349', '#496e8f', '#d4cec0', '#4f7658'];

function drawOverheadPennants(
  ctx: CanvasRenderingContext2D,
  span: OverheadPennantSpan,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  scale: number
): void {
  const dx = x2 - x1;
  if (dx < 6 * scale) return;
  const sag = Math.min(18 * scale, Math.max(5 * scale, dx * 0.14));
  const midX = (x1 + x2) * 0.5;
  const ctrlY = (y1 + y2) * 0.5 + sag * 2;

  // Thin dark hanging cord
  ctx.strokeStyle = 'rgba(32, 34, 46, 0.55)';
  ctx.lineWidth = Math.max(0.9, 1.1 * scale);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.quadraticCurveTo(midX, ctrlY, x2, y2);
  ctx.stroke();

  // Alternating muted triangular race pennants along the catenary curve
  const flagCount = Math.max(3, Math.min(12, Math.floor(dx / (10 * scale))));
  const flagW = 5.6 * scale;
  const flagH = 7.2 * scale;
  const colorOffset = span.seed % FESTIVE_PENNANT_PALETTE.length;

  for (let i = 0; i < flagCount; i++) {
    const t = (i + 0.5) / flagCount;
    const omt = 1 - t;
    const px = omt * omt * x1 + 2 * omt * t * midX + t * t * x2;
    const py = omt * omt * y1 + 2 * omt * t * ctrlY + t * t * y2;
    ctx.fillStyle = FESTIVE_PENNANT_PALETTE[(colorOffset + i) % FESTIVE_PENNANT_PALETTE.length];
    ctx.beginPath();
    ctx.moveTo(px - flagW * 0.5, py);
    ctx.lineTo(px + flagW * 0.5, py);
    ctx.lineTo(px, py + flagH);
    ctx.closePath();
    ctx.fill();
  }
}

interface SidewalkPalette {
  paver: string;
  paverAlt: string;
  joint: string;
  curbTop: string;
  curbFace: string;
}

function getSidewalkPalette(biome: SceneryBiomeId): SidewalkPalette {
  switch (biome) {
    case 'city':
      return {
        paver: '#92979e',
        paverAlt: '#9ca1a8',
        joint: '#787d85',
        curbTop: '#babfc6',
        curbFace: '#5d626a',
      };
    case 'northern-classics':
      return {
        paver: '#88837e',
        paverAlt: '#928c86',
        joint: '#6e6965',
        curbTop: '#b0aba4',
        curbFace: '#56524e',
      };
    case 'arid':
    case 'desert':
      return {
        paver: '#b5a288',
        paverAlt: '#beac92',
        joint: '#96846d',
        curbTop: '#cbbba3',
        curbFace: '#7a6955',
      };
    case 'east-asia':
      return {
        paver: '#8e9399',
        paverAlt: '#979ca2',
        joint: '#72777e',
        curbTop: '#b4b9bf',
        curbFace: '#555a62',
      };
    case 'alpine':
    case 'nordic':
      return {
        paver: '#8c9096',
        paverAlt: '#95999f',
        joint: '#71757c',
        curbTop: '#b2b6bc',
        curbFace: '#595d64',
      };
    case 'french-countryside':
    case 'tuscany':
    case 'mediterranean':
    default:
      return {
        paver: '#a69e91',
        paverAlt: '#b0a89a',
        joint: '#877f73',
        curbTop: '#c4bdb0',
        curbFace: '#686259',
      };
  }
}

function drawRegionalTownSign(
  ctx: CanvasRenderingContext2D,
  sign: TownSignSlot,
  screenX: number,
  curbY: number,
  scale: number
): void {
  const rawLabel = sign.name.trim().toUpperCase();
  const label = rawLabel.length > 14 ? `${rawLabel.slice(0, 13)}…` : rawLabel;
  if (!label) return;

  const signScale = scale * STREET_PROP_SCALE;
  ctx.save();
  ctx.translate(screenX, curbY);
  ctx.scale(signScale, signScale);

  // Measure crisp rectangular plate width (clamped so signs stay neat and proportionate at ~1.7x scale)
  const plateW = Math.max(36, Math.min(72, Math.round(label.length * 4.4 + 12)));
  const plateH = 13;
  const postH = 26;
  const plateX = -Math.round(plateW / 2);
  const plateY = -postH - plateH + 2;

  // Ground shadow
  ctx.fillStyle = 'rgba(20, 22, 32, 0.24)';
  ctx.fillRect(-3, -1, 7, 2);

  // Slim galvanized metal signpost (strictly vertical)
  ctx.fillStyle = '#565d68';
  ctx.fillRect(-1, -postH, 2, postH);
  ctx.fillStyle = '#8d95a1';
  ctx.fillRect(-1, -postH, 0.9, postH);

  // Subtle drop shadow behind plate
  ctx.fillStyle = 'rgba(20, 22, 32, 0.22)';
  ctx.fillRect(plateX + 1, plateY + 1, plateW, plateH);

  // Regional border palette
  const isRedBorder =
    sign.biome === 'french-countryside' ||
    sign.biome === 'alpine' ||
    sign.biome === 'northern-classics' ||
    sign.biome === 'tuscany' ||
    sign.biome === 'mediterranean';
  const borderCol = isRedBorder
    ? '#b53a36'
    : sign.biome === 'east-asia' || sign.biome === 'nordic'
    ? '#334d6e'
    : '#2e3542';

  // White plate fill
  ctx.fillStyle = '#ebe8e0';
  ctx.fillRect(plateX, plateY, plateW, plateH);

  // Crisp regional border inset inside white rim
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(plateX + 1.2, plateY + 1.2, plateW - 2.4, plateH - 2.4);

  // Soft outer 1px outline
  ctx.strokeStyle = OUTLINE_RGBA;
  ctx.lineWidth = 0.65;
  ctx.strokeRect(plateX + 0.35, plateY + 0.35, plateW - 0.7, plateH - 0.7);

  // Crisp readable town name
  ctx.fillStyle = '#1f2430';
  ctx.font = 'bold 6.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 0, plateY + plateH * 0.53, plateW - 6);

  // Classic diagonal red slash across exit sign
  if (sign.kind === 'exit') {
    ctx.strokeStyle = '#c13a35';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(plateX + 3, plateY + plateH - 2.5);
    ctx.lineTo(plateX + plateW - 3, plateY + 2.5);
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Draws the subtle paved sidewalk & curb edge along the far roadside verge throughout active
 * `urbanZones` (so buildings sit on a street edge rather than raw grass) plus regional pixel-art
 * Town Entry / Slashed-Out Exit signs at each named zone's `startM` / `endM`.
 * Invoked after `drawUndulatingRoad` and strictly before spectators & barriers in `crowdRenderer.ts`.
 */
export function drawUrbanSidewalkAndSigns(params: DrawUrbanSidewalkAndSignsParams): void {
  const {
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    upperVergeHeight,
    getRoadCenterY,
    getRoadVergeY,
    course,
    activeTheme,
    sceneryScrollMultiplier,
    finishDistanceMeters,
    urbanZones,
  } = params;

  if (!ctx || width <= 0 || pixelsPerMeter <= 0) return;

  const effectiveScroll = resolveBuildingScrollMultiplier(sceneryScrollMultiplier);
  const layout = buildCourseBuildings(
    course,
    activeTheme,
    effectiveScroll,
    finishDistanceMeters,
    urbanZones
  );
  if (layout.zones.length === 0) return;

  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));
  const sceneryDistance = cameraDistance * effectiveScroll;
  const minScrollM = sceneryDistance - (cameraX + 160) / pixelsPerMeter;
  const maxScrollM = sceneryDistance + (width - cameraX + 160) / pixelsPerMeter;

  ctx.save();

  // 1. Subtle paved sidewalk & curb ribbon along the far verge for every visible urban zone
  // Keep full floating-point heights so the sidewalk top edge aligns seamlessly with building anchorY
  const sidewalkH = Math.max(12, upperVergeHeight);
  const curbH = Math.max(2, 3.2 * spriteScale);
  const resolveSidewalkTopY = (x: number, roadTopY: number): number =>
    getRoadVergeY ? getRoadVergeY(x) : roadTopY - sidewalkH;

  for (let zi = 0; zi < layout.zones.length; zi++) {
    const zone = layout.zones[zi];
    const scrollStart = zone.startM * effectiveScroll;
    const scrollEnd = zone.endM * effectiveScroll;
    if (scrollEnd < minScrollM || scrollStart > maxScrollM) continue;

    const zoneStartX = cameraX + (scrollStart - sceneryDistance) * pixelsPerMeter;
    const zoneEndX = cameraX + (scrollEnd - sceneryDistance) * pixelsPerMeter;
    const visStartX = Math.max(-16, zoneStartX);
    const visEndX = Math.min(width + 16, zoneEndX);
    if (visEndX - visStartX < 2) continue;

    const midCourseM = (zone.startM + zone.endM) * 0.5;
    const zoneSectorTheme = findCourseSectorThemeAtMeters(course, midCourseM);
    const biome = resolveArchitectureBiome(course, zoneSectorTheme || activeTheme);
    const pal = getSidewalkPalette(biome);

    const stepPx = 6;
    const pts: Array<{ x: number; roadTopY: number; topY: number }> = [];
    for (let x = visStartX; x < visEndX; x += stepPx) {
      const realD = cameraDistance + (x - cameraX) / pixelsPerMeter;
      const roadTopY = getRoadCenterY(realD) - roadThickness * 0.5;
      pts.push({ x, roadTopY, topY: resolveSidewalkTopY(x, roadTopY) });
    }
    const endRealD = cameraDistance + (visEndX - cameraX) / pixelsPerMeter;
    const endRoadTopY = getRoadCenterY(endRealD) - roadThickness * 0.5;
    pts.push({ x: visEndX, roadTopY: endRoadTopY, topY: resolveSidewalkTopY(visEndX, endRoadTopY) });
    if (pts.length < 2) continue;

    // Paved sidewalk polygon hugging the far road verge up to building bases
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].topY);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].topY);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(pts[i].x, pts[i].roadTopY + 1);
    }
    ctx.closePath();
    ctx.fillStyle = pal.paver;
    ctx.fill();

    // Subtle upper shadow along building-wall drip line
    ctx.strokeStyle = 'rgba(24, 22, 34, 0.14)';
    ctx.lineWidth = Math.max(1.5, 2.5 * spriteScale);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].topY + 1);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].topY + 1);
    }
    ctx.stroke();

    // Scroll-locked sidewalk paving joints (every ~1.2 scroll-meters -> never skates!)
    const jointStepM = 1.25;
    const firstJointM = Math.ceil(Math.max(scrollStart, minScrollM) / jointStepM) * jointStepM;
    const lastJointM = Math.min(scrollEnd, maxScrollM);
    ctx.strokeStyle = pal.joint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let jm = firstJointM; jm <= lastJointM; jm += jointStepM) {
      const jx = cameraX + (jm - sceneryDistance) * pixelsPerMeter;
      if (jx < visStartX + 1 || jx > visEndX - 1) continue;
      const realD = cameraDistance + (jx - cameraX) / pixelsPerMeter;
      const rTopY = getRoadCenterY(realD) - roadThickness * 0.5;
      const topY = resolveSidewalkTopY(jx, rTopY);
      ctx.moveTo(jx, topY + 2);
      ctx.lineTo(jx, rTopY - curbH);
    }
    ctx.stroke();

    // Crisp sunlit curbstone bevel & dark curb drop right along roadTopY
    ctx.strokeStyle = pal.curbTop;
    ctx.lineWidth = curbH;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].roadTopY - curbH * 0.5);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].roadTopY - curbH * 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = pal.curbFace;
    ctx.lineWidth = Math.max(1, 1.3 * spriteScale);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].roadTopY + 0.5);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x, pts[i].roadTopY + 0.5);
    }
    ctx.stroke();
  }

  // 2. Crisp regional pixel-art Town Entry / Exit signs right on the curb edge (~1.7x scaled)
  const signs = layout.signs;
  if (signs.length > 0) {
    const firstSignIdx = lowerBoundBuildingSlot(signs, minScrollM);
    for (let i = firstSignIdx; i < signs.length; i++) {
      const sign = signs[i];
      if (sign.scrollMeters > maxScrollM) break;
      const screenX = cameraX + (sign.scrollMeters - sceneryDistance) * pixelsPerMeter;
      if (screenX < -140 || screenX > width + 140) continue;

      const realD = cameraDistance + (screenX - cameraX) / pixelsPerMeter;
      const curbY = getRoadCenterY(realD) - roadThickness / 2 - 2 * spriteScale;
      drawRegionalTownSign(ctx, sign, screenX, curbY, spriteScale);
    }
  }

  ctx.restore();
}

// ============================================================================
// Viewport Draw Pass (Strictly Vertical Walls, Exact Roadside Scroll Sync)
// ============================================================================

/**
 * Renders only viewport-visible roadside buildings, inter-building street furniture,
 * and festive overhead roof pennants strictly AFTER `mid-*.png` and BEFORE
 * the undulating verge/road & `crowdRenderer.ts` pass.
 * - Horizontal position locks to `sceneryDistance = cameraDistance * effectiveScroll` (2x Trainer / 1x AI).
 * - Walls remain strictly vertical (0° tilt) on climbs and descents, anchored to the road verge Y
 *   at each building's center X with a 32px stone/concrete foundation plinth extending below ground.
 */
export function drawCourseBuildings(params: DrawCourseBuildingsParams): void {
  const {
    ctx,
    width,
    cameraDistance,
    cameraX,
    pixelsPerMeter,
    zoom,
    roadThickness,
    upperVergeHeight,
    getRoadCenterY,
    getRoadVergeY,
    course,
    activeTheme,
    sceneryScrollMultiplier,
    finishDistanceMeters,
    urbanZones,
  } = params;

  if (!ctx || width <= 0 || pixelsPerMeter <= 0) return;

  const effectiveScroll = resolveBuildingScrollMultiplier(sceneryScrollMultiplier);
  const layout = buildCourseBuildings(
    course,
    activeTheme,
    effectiveScroll,
    finishDistanceMeters,
    urbanZones
  );
  const slots = layout.slots;
  if (slots.length === 0) return;

  const spriteScale = Math.max(0.68, Math.min(1.35, zoom));
  const sceneryDistance = cameraDistance * effectiveScroll;
  const marginPx = Math.ceil(280 * spriteScale);

  const minScrollM = sceneryDistance - (cameraX + marginPx) / pixelsPerMeter;
  const maxScrollM = sceneryDistance + (width - cameraX + marginPx) / pixelsPerMeter;

  // Exact floating-point rendered far road-verge line Y at any screenX (ZERO rounding/snapping)
  const resolveVergeY = (screenX: number): number =>
    getRoadVergeY
      ? getRoadVergeY(screenX)
      : computeRenderedRoadVergeY(
          screenX,
          cameraDistance,
          cameraX,
          pixelsPerMeter,
          roadThickness,
          upperVergeHeight,
          getRoadCenterY
        );

  ctx.save();
  const prevSmoothing = ctx.imageSmoothingEnabled;
  const prevQuality =
    'imageSmoothingQuality' in ctx ? ctx.imageSmoothingQuality : undefined;
  // Enable sub-pixel filtering over >=2x supersampled building sprites so buildings glide
  // smoothly along sloped road verges at any zoom level with zero 1-2px nearest-neighbor hopping.
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = 'high';
  }

  // 1. Buildings (binary-search viewport culled)
  const startIdx = lowerBoundBuildingSlot(slots, minScrollM);
  for (let i = startIdx; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.scrollMeters > maxScrollM) break;

    // Exact floating-point roadside scroll coordinate synchronized with road surface, verge & props
    const anchorX = cameraX + (slot.scrollMeters - sceneryDistance) * pixelsPerMeter;
    if (anchorX < -marginPx || anchorX > width + marginPx) continue;

    // Bottom-center anchor directly on the exact floating-point rendered road-verge plane
    // (0 deg strictly vertical walls, NO Math.round/Math.floor snapping, 32px plinth below anchorY)
    const anchorY = resolveVergeY(anchorX);

    const biomeCache = getOrBuildBiomeSprites(slot.biome);
    if (biomeCache && biomeCache.sprites.length > 0) {
      const sprite = biomeCache.sprites[slot.variantIdx % biomeCache.sprites.length];
      const destW = sprite.boxW * spriteScale;
      const destH = sprite.boxH * spriteScale;

      ctx.save();
      ctx.translate(anchorX, anchorY);
      if (slot.flipX) {
        ctx.scale(-1, 1);
      }
      ctx.drawImage(
        sprite.canvas,
        -sprite.anchorX * spriteScale,
        -sprite.anchorY * spriteScale,
        destW,
        destH
      );
      ctx.restore();
    } else {
      // Headless fallback for non-DOM test environments (exact floating-point translation, 0 deg walls)
      const w = slot.widthPx * spriteScale;
      const h = slot.heightPx * spriteScale;
      const plinth = BUILDING_PLINTH_DEPTH_PX * spriteScale;
      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.fillStyle = '#9e9588';
      ctx.fillRect(-w * 0.5, -h, w, h + plinth);
      ctx.restore();
    }
  }

  // 2. Inter-building biome-matched street props (garden walls, street trees, slim lampposts)
  const props = layout.props;
  if (props.length > 0) {
    const propStartIdx = lowerBoundBuildingSlot(props, minScrollM);
    for (let i = propStartIdx; i < props.length; i++) {
      const prop = props[i];
      if (prop.scrollMeters > maxScrollM) break;

      const anchorX = cameraX + (prop.scrollMeters - sceneryDistance) * pixelsPerMeter;
      if (anchorX < -marginPx || anchorX > width + marginPx) continue;

      const anchorY = resolveVergeY(anchorX);
      drawStreetProp(ctx, prop, anchorX, anchorY, spriteScale);
    }
  }

  // 3. Festive overhead race pennants strung between adjacent roofs near finish lines or inside city zones
  const pennants = layout.pennants;
  if (pennants.length > 0) {
    const penStartIdx = lowerBoundPennantSpan(pennants, minScrollM);
    for (let i = penStartIdx; i < pennants.length; i++) {
      const pen = pennants[i];
      if (pen.startScrollMeters > maxScrollM) break;

      const x1 = cameraX + (pen.startScrollMeters - sceneryDistance) * pixelsPerMeter;
      const x2 = cameraX + (pen.endScrollMeters - sceneryDistance) * pixelsPerMeter;
      if (x2 < -marginPx || x1 > width + marginPx) continue;

      const y1 = resolveVergeY(x1) - pen.leftAnchorHeightPx * spriteScale;
      const y2 = resolveVergeY(x2) - pen.rightAnchorHeightPx * spriteScale;
      drawOverheadPennants(ctx, pen, x1, y1, x2, y2, spriteScale);
    }
  }

  ctx.imageSmoothingEnabled = prevSmoothing;
  if (prevQuality !== undefined && 'imageSmoothingQuality' in ctx) {
    ctx.imageSmoothingQuality = prevQuality;
  }
  ctx.restore();
}


