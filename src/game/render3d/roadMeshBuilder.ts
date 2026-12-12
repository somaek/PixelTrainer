/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseBanner, CourseRoute, RouteTheme } from '../types.ts';
import { getSectorAtDistance } from '../track.ts';
import { resolveRouteBanners } from '../stageRace.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { getImmediateRouteClimateProfile } from '../routeClimate.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
} from './courseSpline3d.ts';
import {
  buildRoadIntersectionsGroup,
  type JunctionVisibilityEntry,
} from './roadIntersections3d.ts';

export type Render3DStylePreset = 'n64' | 'gamecube';

export const ROAD_WIDTH_METERS = 7.5;
export const ROAD_HALF_WIDTH_METERS = ROAD_WIDTH_METERS * 0.5; // 3.75m
export const COBBLE_ROAD_WIDTH_METERS = 4.4;
export const COBBLE_ROAD_HALF_WIDTH_METERS = COBBLE_ROAD_WIDTH_METERS * 0.5; // 2.20m
export const STERRATO_ROAD_WIDTH_METERS = 7.1;
export const STERRATO_ROAD_HALF_WIDTH_METERS = STERRATO_ROAD_WIDTH_METERS * 0.5; // 3.55m
export const COBBLE_CROWN_HEIGHT_METERS = 0.08;
export const STERRATO_CROWN_HEIGHT_METERS = 0.03;
export const TARMAC_USABLE_HALF_WIDTH_M = 3.15;
export const STERRATO_USABLE_HALF_WIDTH_M = 2.95;
export const COBBLE_USABLE_HALF_WIDTH_M = 1.75;
export const SURFACE_TRANSITION_APPROACH_M = 18.0;
export const SURFACE_TRANSITION_SETTLE_M = 2.0;

export const ROAD_SURFACE_ELEV_M = 0.12;
export const VERGE_GRAVEL_SHOULDER_WIDTH_METERS = 1.35;
export const VERGE_GRAVEL_HALF_WIDTH_METERS =
  ROAD_HALF_WIDTH_METERS + VERGE_GRAVEL_SHOULDER_WIDTH_METERS; // 5.10m
export const VERGE_WIDTH_METERS = 12.25;
export const VERGE_MID_HALF_WIDTH_METERS = ROAD_HALF_WIDTH_METERS + 3.25; // 7.0m
export const VERGE_OUTER_HALF_WIDTH_METERS = ROAD_HALF_WIDTH_METERS + VERGE_WIDTH_METERS; // 16.0m
export const EMBANKMENT_OUTER_HALF_WIDTH_METERS = VERGE_OUTER_HALF_WIDTH_METERS; // 16.0m

const VERGE_INNER_Y_OFFSET = ROAD_SURFACE_ELEV_M - 0.02; // +0.10m
const VERGE_MID_Y_OFFSET = -0.34;
const VERGE_GRAVEL_Y_OFFSET =
  VERGE_INNER_Y_OFFSET +
  (VERGE_MID_Y_OFFSET - VERGE_INNER_Y_OFFSET) * (VERGE_GRAVEL_SHOULDER_WIDTH_METERS / 3.25);
const VERGE_OUTER_Y_OFFSET = -2.0;

export const RETAINING_WALL_SHOULDER_OFFSET_M = 0.2; // 3.75 + 0.20 = 3.95m on standard tarmac
export const RETAINING_WALL_PARAPET_WIDTH_M = 0.38;
export const RETAINING_WALL_PARAPET_HEIGHT_M = 0.62;
export const RETAINING_WALL_CLIFF_PARAPET_HEIGHT_M = 0.48;
export const RETAINING_WALL_BATTER_TAN = Math.tan((10 * Math.PI) / 180); // ~0.1763
export const RETAINING_WALL_BASE_ANCHOR_DEPTH_M = 3.5;
export const RETAINING_WALL_CLIFF_DROP_THRESHOLD_M = 4.0;
export const RETAINING_WALL_MAX_EXPOSED_SWITCHBACK_M = 6.0;
export const RETAINING_WALL_MAX_EXPOSED_CLIFF_M = 5.5;
export const RETAINING_WALL_CLIPPED_VERGE_REACH_M = 0.35; // terminates flush at ~4.10m on 3.75m tarmac

/**
 * Shared predicate identifying genuine steep mountain cliff drops from UNCARVED DEM heights
 * (never triggered by the artificial Tier 1 road-bed carve trench or gentle grassy meadows).
 */
export function isSteepCliffDrop(
  roadY: number,
  uncarvedNearY: number,
  uncarvedFarY: number
): boolean {
  if (!Number.isFinite(uncarvedNearY)) return false;
  if (uncarvedNearY < roadY - RETAINING_WALL_CLIFF_DROP_THRESHOLD_M) {
    return true;
  }
  if (
    Number.isFinite(uncarvedFarY) &&
    uncarvedFarY < roadY - 8.5 &&
    uncarvedNearY < roadY - 2.5
  ) {
    return true;
  }
  return false;
}

export type RoadSurfaceKind = 'tarmac' | 'cobbles' | 'sterrato';

export interface RoadProfileSample3D {
  surface: RoadSurfaceKind;
  halfWidthM: number;
  crownHeightM: number;
  usableHalfWidthM: number;
  cobbleWeight: number;
  dirtWeight: number;
}

export function createRoadProfileSample3D(): RoadProfileSample3D {
  return {
    surface: 'tarmac',
    halfWidthM: ROAD_HALF_WIDTH_METERS,
    crownHeightM: 0,
    usableHalfWidthM: TARMAC_USABLE_HALF_WIDTH_M,
    cobbleWeight: 0,
    dirtWeight: 0,
  };
}

function smoothstep01(t: number): number {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return u * u * (3 - 2 * u);
}

/**
 * Computes smooth arched crown elevation offset across the road cross-section.
 * Returns 0 at both road edges (|laneM| >= halfWidthM) and +crownHeightM at centerline (laneM = 0).
 */
export function sampleRoadCrownElevationOffset(
  laneM: number,
  halfWidthM: number,
  crownHeightM: number
): number {
  if (crownHeightM <= 1e-5 || halfWidthM <= 1e-5) return 0;
  const u = 0.5 + laneM / (2 * halfWidthM);
  if (u <= 0 || u >= 1) return 0;
  return Math.sin(u * Math.PI) * crownHeightM;
}

/**
 * Pure deterministic query for road surface type, smoothly tapered half-width,
 * 3D crown height, and usable pack half-width at any distance along the course.
 */
export function sampleRoadProfileAtDistance(
  distM: number,
  course: CourseRoute | null | undefined,
  out: RoadProfileSample3D = createRoadProfileSample3D()
): RoadProfileSample3D {
  if (!course || !Array.isArray(course.sectors) || course.sectors.length === 0) {
    out.surface = 'tarmac';
    out.halfWidthM = ROAD_HALF_WIDTH_METERS;
    out.crownHeightM = 0;
    out.usableHalfWidthM = TARMAC_USABLE_HALF_WIDTH_M;
    out.cobbleWeight = 0;
    out.dirtWeight = 0;
    return out;
  }

  const totalM = Math.max(0, (course.totalDistanceKm || 0) * 1000);
  const clampedDist = totalM > 0 ? Math.max(0, Math.min(totalM, distM)) : Math.max(0, distM);

  let cobbleWeight = 0;
  let dirtWeight = 0;
  let activeSurface: RoadSurfaceKind = 'tarmac';

  const sectors = course.sectors;
  for (let i = 0; i < sectors.length; i++) {
    const s = sectors[i];
    const roadType: RoadSurfaceKind = s.roadType || 'tarmac';
    const startM = s.startKm * 1000;
    const endM = s.endKm * 1000;

    if (clampedDist >= startM && clampedDist <= endM) {
      activeSurface = roadType;
    }

    if (roadType !== 'cobbles' && roadType !== 'sterrato') continue;

    const sectorLen = endM - startM;
    if (sectorLen <= 0.1) continue;
    const settle = Math.min(SURFACE_TRANSITION_SETTLE_M, sectorLen * 0.25);
    const rampSpan = SURFACE_TRANSITION_APPROACH_M + settle;

    let w = 0;
    if (clampedDist >= startM + settle && clampedDist <= endM - settle) {
      w = 1;
    } else if (clampedDist >= startM - SURFACE_TRANSITION_APPROACH_M && clampedDist < startM + settle) {
      w = smoothstep01((clampedDist - (startM - SURFACE_TRANSITION_APPROACH_M)) / rampSpan);
    } else if (clampedDist > endM - settle && clampedDist <= endM + SURFACE_TRANSITION_APPROACH_M) {
      w = smoothstep01((endM + SURFACE_TRANSITION_APPROACH_M - clampedDist) / rampSpan);
    }

    if (roadType === 'cobbles') {
      if (w > cobbleWeight) cobbleWeight = w;
    } else {
      if (w > dirtWeight) dirtWeight = w;
    }
  }

  // Normalize weights if cobbles and dirt ever touch directly
  const weightSum = cobbleWeight + dirtWeight;
  if (weightSum > 1) {
    cobbleWeight /= weightSum;
    dirtWeight /= weightSum;
  }
  const tarmacWeight = Math.max(0, 1 - cobbleWeight - dirtWeight);

  out.surface = activeSurface;
  out.cobbleWeight = cobbleWeight;
  out.dirtWeight = dirtWeight;
  out.halfWidthM =
    tarmacWeight * ROAD_HALF_WIDTH_METERS +
    cobbleWeight * COBBLE_ROAD_HALF_WIDTH_METERS +
    dirtWeight * STERRATO_ROAD_HALF_WIDTH_METERS;
  out.crownHeightM =
    cobbleWeight * COBBLE_CROWN_HEIGHT_METERS +
    dirtWeight * STERRATO_CROWN_HEIGHT_METERS;
  out.usableHalfWidthM =
    tarmacWeight * TARMAC_USABLE_HALF_WIDTH_M +
    cobbleWeight * COBBLE_USABLE_HALF_WIDTH_M +
    dirtWeight * STERRATO_USABLE_HALF_WIDTH_M;
  return out;
}

/**
 * Exact elevation profile of the attached +-16m grassy/earth road verge apron
 * so clutter, barriers, and spectators sit flush on the visible shoulder surface.
 */
export function sampleRoadVergeApronY(
  distToCenterM: number,
  roadY: number,
  innerHalfWidthM = ROAD_HALF_WIDTH_METERS
): number {
  const midHalfW = Math.min(VERGE_MID_HALF_WIDTH_METERS, innerHalfWidthM + 3.25);
  if (distToCenterM <= innerHalfWidthM) {
    return roadY + VERGE_INNER_Y_OFFSET;
  }
  if (distToCenterM <= midHalfW) {
    const t = (distToCenterM - innerHalfWidthM) / Math.max(0.1, midHalfW - innerHalfWidthM);
    return roadY + VERGE_INNER_Y_OFFSET + (VERGE_MID_Y_OFFSET - VERGE_INNER_Y_OFFSET) * t;
  }
  if (distToCenterM <= VERGE_OUTER_HALF_WIDTH_METERS) {
    const t = (distToCenterM - midHalfW) / Math.max(0.1, VERGE_OUTER_HALF_WIDTH_METERS - midHalfW);
    return roadY + VERGE_MID_Y_OFFSET + (VERGE_OUTER_Y_OFFSET - VERGE_MID_Y_OFFSET) * t;
  }
  return roadY + VERGE_OUTER_Y_OFFSET;
}

export const ROAD_CHUNK_LENGTH_M = 1600;

const ROAD_TILE_LENGTH_METERS = 8.0;
const VERGE_TILE_LENGTH_METERS = 10.0;
const GROUND_PLANE_SIZE_METERS = 1800;
const GROUND_TILE_SIZE_METERS = 48;

export type ArchKind3D = 'start' | 'kom' | 'sprint' | 'flamme-rouge' | 'finish';

export interface ArchMarker3D {
  kind: ArchKind3D;
  distM: number;
  label: string;
  sublabel?: string;
  worldX: number;
  worldY: number;
  worldZ: number;
}

export interface BuiltCourseMeshes {
  root: THREE.Group;
  groundMesh: THREE.Mesh;
  groundTexture: THREE.CanvasTexture;
  groundTileSizeM: number;
  textures: THREE.Texture[];
  archMarkers: ArchMarker3D[];
  physicalArchCount: number;
  roadChunkCount: number;
  retainingWallChunkCount: number;
  junctionCount: number;
  rebuildRetainingWalls: (
    carvedTerrainSampler: (x: number, z: number) => number,
    uncarvedTerrainSampler?: (x: number, z: number) => number,
    urbanIntensitySampler?: (distM: number) => number,
    metroIntensitySampler?: (distM: number) => number
  ) => void;
  updateVisibility: (
    cameraPos: THREE.Vector3,
    maxRoadDistM: number,
    activeRiderDistM?: number
  ) => void;
  applyStylePreset: (preset: Render3DStylePreset, maxAnisotropy: number) => void;
  dispose: () => void;
}

function deterministicNoise(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function parseHexColor(hex: string): [number, number, number] {
  const c = new THREE.Color(hex);
  const rgb = { r: 0, g: 0, b: 0 };
  c.getRGB(rgb, THREE.SRGBColorSpace);
  return [clampByte(rgb.r * 255), clampByte(rgb.g * 255), clampByte(rgb.b * 255)];
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  const noop = () => {};
  return {
    width,
    height,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData: noop,
      fillRect: noop,
      strokeRect: noop,
      clearRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      closePath: noop,
      fill: noop,
      stroke: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 0 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
    }),
  } as unknown as HTMLCanvasElement;
}

function finalizeTileTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates crisp retro 128x128 tarmac texture with subtle pixel grain,
 * solid white edge lines, and a classic dashed center line.
 */
function createTarmacTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Subtle 2x2 texel grain for crisp retro N64/GC readability
      const gx = x >> 1;
      const gy = y >> 1;
      const n = deterministicNoise(gx, gy, 11) - 0.5;
      // Subtle wheel-track wear darkening around 1/4 and 3/4 road width
      const u = x / size;
      const trackL = Math.exp(-Math.pow((u - 0.28) / 0.11, 2));
      const trackR = Math.exp(-Math.pow((u - 0.72) / 0.11, 2));
      const wear = (trackL + trackR) * 8;
      const base = 84 - wear + n * 16;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(base);
      data[idx + 1] = clampByte(base + 2);
      data[idx + 2] = clampByte(base + 6);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle asphalt edge curb darkening
  ctx.fillStyle = 'rgba(26, 30, 36, 0.55)';
  ctx.fillRect(0, 0, 4, size);
  ctx.fillRect(size - 4, 0, 4, size);

  // Crisp solid edge lines
  ctx.fillStyle = '#e8ecf0';
  ctx.fillRect(6, 0, 3, size);
  ctx.fillRect(size - 9, 0, 3, size);

  // Classic dashed centerline
  ctx.fillStyle = '#f2e8b8';
  ctx.fillRect(size / 2 - 2, 16, 4, 48);
  ctx.fillRect(size / 2 - 2, 80, 4, 32);

  return finalizeTileTexture(canvas);
}

/**
 * Generates high-detail 256x256 classic Northern European crowned cobblestone pavé texture:
 * irregular hand-laid multi-tone granite/sandstone/porphyry blocks, dark earthy-mossy mortar,
 * worn crown highlights along the center, and damp muddy shoulder encroachment along both edges.
 */
function createCobblesTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  // Damp earthy-mossy mortar bed
  const bgImg = ctx.createImageData(size, size);
  const bg = bgImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = deterministicNoise(x >> 1, y >> 1, 29) - 0.5;
      const fine = deterministicNoise(x, y, 41) - 0.5;
      const moss = deterministicNoise(x >> 2, y >> 2, 59) > 0.72 ? 1 : 0;
      const idx = (y * size + x) * 4;
      bg[idx] = clampByte(50 + n * 16 + fine * 8 - moss * 8);
      bg[idx + 1] = clampByte(45 + n * 14 + fine * 8 + moss * 9);
      bg[idx + 2] = clampByte(38 + n * 12 + fine * 6 - moss * 6);
      bg[idx + 3] = 255;
    }
  }
  ctx.putImageData(bgImg, 0, 0);

  // Irregular hand-laid granite, slate, buff sandstone, and weathered reddish porphyry stones
  const rows = 24;
  const rowH = size / rows;
  const stonePalette: ReadonlyArray<[number, number, number]> = [
    [136, 134, 128], // classic weathered grey granite
    [122, 128, 134], // cool blue-slate cobble
    [148, 138, 122], // warm buff sandstone
    [142, 120, 110], // weathered reddish-brown porphyry accent
    [114, 113, 108], // dark basaltic stone
    [156, 152, 144], // sun-bleached crown granite
  ];

  const drawRoundedStone = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    rad: number
  ) => {
    const r = Math.min(rad, sw * 0.35, sh * 0.35);
    ctx.beginPath();
    ctx.moveTo(sx + r, sy);
    ctx.lineTo(sx + sw - r, sy);
    ctx.quadraticCurveTo(sx + sw, sy, sx + sw, sy + r);
    ctx.lineTo(sx + sw, sy + sh - r);
    ctx.quadraticCurveTo(sx + sw, sy + sh, sx + sw - r, sy + sh);
    ctx.lineTo(sx + r, sy + sh);
    ctx.quadraticCurveTo(sx, sy + sh, sx, sy + sh - r);
    ctx.lineTo(sx, sy + r);
    ctx.quadraticCurveTo(sx, sy, sx + r, sy);
    ctx.closePath();
  };

  for (let r = 0; r < rows; r++) {
    const yBase = r * rowH;
    // Slight deterministic stagger per course so seams never align vertically
    let xCursor = -((r * 7 + Math.floor(deterministicNoise(r, 3, 67) * 9)) % 18);
    let colIdx = 0;

    while (xCursor < size + 20) {
      const nW = deterministicNoise(colIdx, r, 101);
      const nCol = deterministicNoise(colIdx + 31, r, 109);
      const nShade = deterministicNoise(colIdx + 71, r, 113);
      const nY = deterministicNoise(colIdx + 19, r, 127) - 0.5;

      const cellW = 14 + nW * 8; // irregular 14..22px stones across the 4.4m track
      const gapX = 2.0 + (nShade > 0.65 ? 1.0 : 0);
      const gapY = 1.9 + (nW < 0.25 ? 0.8 : 0);

      const sx = xCursor + gapX * 0.5;
      const sy = yBase + gapY * 0.5 + nY * 1.1;
      const sw = Math.max(7, cellW - gapX);
      const sh = Math.max(5.5, rowH - gapY);

      const uCenter = Math.max(0, Math.min(1, (sx + sw * 0.5) / size));
      // Worn lighter polished crown along center of the pavé, darker/dirtier near muddy gutters
      const crownPolish = Math.sin(uCenter * Math.PI);
      const edgeDirt = Math.max(0, 1 - Math.min(uCenter, 1 - uCenter) / 0.16);

      const baseTone = stonePalette[Math.floor(nCol * stonePalette.length) % stonePalette.length];
      const shadeJitter = (nShade - 0.5) * 28 + crownPolish * 14 - edgeDirt * 24;
      const sr = clampByte(baseTone[0] + shadeJitter - edgeDirt * 6);
      const sg = clampByte(baseTone[1] + shadeJitter - edgeDirt * 10);
      const sb = clampByte(baseTone[2] + shadeJitter - edgeDirt * 16);

      // Deep dark crevice drop-shadow under stone
      drawRoundedStone(sx + 0.8, sy + 1.1, sw, sh, 2.4);
      ctx.fillStyle = 'rgba(18, 15, 12, 0.52)';
      ctx.fill();

      // Main stone face
      drawRoundedStone(sx, sy, sw, sh, 2.4);
      ctx.fillStyle = `rgb(${sr}, ${sg}, ${sb})`;
      ctx.fill();

      // Top-left weathered highlight bevel catching sunlight on stone dome
      ctx.fillStyle = `rgba(244, 240, 230, ${0.14 + crownPolish * 0.14 + nShade * 0.08})`;
      ctx.fillRect(sx + 2, sy + 1, Math.max(2, sw - 4), Math.max(1.5, sh * 0.26));

      // Inner pebble speck / mineral variation
      ctx.fillStyle = `rgba(38, 34, 28, ${0.12 + (1 - nShade) * 0.12})`;
      ctx.fillRect(sx + 2, sy + sh - 2.2, Math.max(2, sw - 3), 1.6);

      xCursor += cellW;
      colIdx++;
    }
  }

  // Irregular damp muddy/earthy gutter encroachment along both outer edges (matches Roubaix/Flanders pavé)
  const finalImg = ctx.getImageData(0, 0, size, size);
  const px = finalImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const edgeDist = Math.min(u, 1 - u);
      const roughEdge =
        0.095 +
        (deterministicNoise(x >> 2, y >> 2, 223) - 0.5) * 0.045 +
        (deterministicNoise(x >> 3, y >> 3, 239) - 0.5) * 0.04;
      const mudMask = edgeDist < roughEdge ? smoothstep01(1 - edgeDist / Math.max(0.02, roughEdge)) : 0;
      const fineNoise = (deterministicNoise(x, y, 263) - 0.5) * 14;
      const idx = (y * size + x) * 4;

      if (mudMask > 0.01) {
        const mudR = 72 + fineNoise;
        const mudG = 60 + fineNoise * 0.85;
        const mudB = 46 + fineNoise * 0.65;
        const m = mudMask * 0.86;
        px[idx] = clampByte(px[idx] * (1 - m) + mudR * m);
        px[idx + 1] = clampByte(px[idx + 1] * (1 - m) + mudG * m);
        px[idx + 2] = clampByte(px[idx + 2] * (1 - m) + mudB * m);
      } else {
        // Subtle natural dust/grit scatter across all stones
        px[idx] = clampByte(px[idx] + fineNoise * 0.45);
        px[idx + 1] = clampByte(px[idx + 1] + fineNoise * 0.45);
        px[idx + 2] = clampByte(px[idx + 2] + fineNoise * 0.42);
      }
    }
  }
  ctx.putImageData(finalImg, 0, 0);

  return finalizeTileTexture(canvas);
}

function valueNoise2DPeriodic(
  x: number,
  y: number,
  periodX: number,
  periodY: number,
  seed: number
): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const x0 = ((ix % periodX) + periodX) % periodX;
  const x1 = (x0 + 1) % periodX;
  const y0 = ((iy % periodY) + periodY) % periodY;
  const y1 = (y0 + 1) % periodY;

  const n00 = deterministicNoise(x0, y0, seed);
  const n10 = deterministicNoise(x1, y0, seed);
  const n01 = deterministicNoise(x0, y1, seed);
  const n11 = deterministicNoise(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Generates high-detail 256x256 biome-adapted dirt & gravel road texture:
 * - Tuscany (`tuscany`): pale sun-baked Strade Bianche chalk/limestone white-tan gravel
 * - General / Arid / Countryside: warm tan-ochre hardpack gravel with paler compacted tire tracks,
 *   loose sandy-terracotta center/edge aggregate, fine pebble speckles, and soft feathered shoulders.
 */
function createSterratoTexture(biomeId: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const isTuscany = biomeId === 'tuscany';
  // Base compacted dirt RGB + warm loose-edge gravel tint
  const baseR = isTuscany ? 221 : 199;
  const baseG = isTuscany ? 211 : 168;
  const baseB = isTuscany ? 186 : 129;

  const looseR = isTuscany ? 204 : 178;
  const looseG = isTuscany ? 189 : 141;
  const looseB = isTuscany ? 158 : 101;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Multi-octave tileable organic soil mottling & subtle longitudinal sweep striations
      const broadPatch = valueNoise2DPeriodic(u * 6, v * 6, 6, 6, 91) - 0.5;
      const streak = valueNoise2DPeriodic(u * 26, v * 5, 26, 5, 107) - 0.5;
      const grit = valueNoise2DPeriodic(u * 48, v * 48, 48, 48, 131) - 0.5;
      const pebbleRoll = deterministicNoise(x, y, 163);
      const fineSpeck = deterministicNoise(x >> 1, y >> 1, 181) - 0.5;

      // Organic slightly wandering compacted tire tracks at ~u=0.28 and ~u=0.72
      const wander = (valueNoise2DPeriodic(0.5, v * 3, 4, 3, 193) - 0.5) * 0.03;
      const rutL = Math.exp(-Math.pow((u - (0.28 + wander)) / 0.115, 2));
      const rutR = Math.exp(-Math.pow((u - (0.72 + wander)) / 0.115, 2));
      const compactedTrack = Math.min(1, rutL + rutR);

      // Loose sandy gravel collects gently along center spine & outer edges
      const centerRidge = Math.exp(-Math.pow((u - (0.50 + wander * 0.6)) / 0.085, 2));
      const edgeNoise = (valueNoise2DPeriodic(u * 8, v * 12, 8, 12, 211) - 0.5) * 0.04;
      const edgeDist = Math.min(u, 1 - u) + edgeNoise;
      const outerLoose = edgeDist < 0.15 ? smoothstep01(1 - edgeDist / 0.15) : 0;

      const looseBlend = Math.min(1, outerLoose * 0.85 + centerRidge * 0.34);

      // Fine gravel pebbles more pronounced in loose zones and edges
      let pebbleShade = 0;
      const pebbleFreq = 0.09 + looseBlend * 0.09;
      if (pebbleRoll > 1 - pebbleFreq) {
        pebbleShade = isTuscany ? 16 : 14;
      } else if (pebbleRoll < pebbleFreq * 0.85) {
        pebbleShade = isTuscany ? -18 : -17;
      }

      // Subtle paler sun-baked compaction on the tire lines, warmer mottled aggregate elsewhere
      const trackLift = compactedTrack * (isTuscany ? 13 : 15);
      const mottle = broadPatch * 18 + streak * 11 + grit * 13 + fineSpeck * 10 + pebbleShade;

      // Slight dusty grass-edge darkening right at the outermost ~4% feather edge
      const outerFeather = edgeDist < 0.045 ? smoothstep01(1 - edgeDist / 0.045) : 0;

      const r =
        baseR * (1 - looseBlend) + looseR * looseBlend + trackLift + mottle - outerFeather * 14;
      const g =
        baseG * (1 - looseBlend) + looseG * looseBlend + trackLift * 0.92 + mottle * 0.92 - outerFeather * 10;
      const b =
        baseB * (1 - looseBlend) + looseB * looseBlend + trackLift * 0.80 + mottle * 0.78 - outerFeather * 14;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return finalizeTileTexture(canvas);
}

/**
 * Generates crisp retro 64x64 biome-colored verge shoulder texture (narrow gravel lip near tarmac
 * blending smoothly into natural earthy grass/meadow across the 10m sloped apron).
 */
function createVergeTexture(landColorHex: string, isAridShoulder = false): THREE.CanvasTexture {
  const size = 64;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const [rawR, rawG, rawB] = parseHexColor(landColorHex);

  // Soften toward natural earthy roadside foliage/grass (never harsh neon green or bright blue)
  const earthR = isAridShoulder ? 152 : 114;
  const earthG = isAridShoulder ? 132 : 118;
  const earthB = isAridShoulder ? 96 : 82;
  const lr = rawR * 0.78 + earthR * 0.22;
  const lg = Math.min(168, rawG * 0.78 + earthG * 0.22);
  const lb = Math.min(rawG * 0.85, rawB * 0.78 + earthB * 0.22);

  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Arid / semi-arid routes (aridityIndex < 16) get warm sandy ochre/tan shoulder (#b89b78 = rgb(184, 155, 120))
  const gravelBaseR = isAridShoulder ? 184 : 157;
  const gravelBaseG = isAridShoulder ? 155 : 146;
  const gravelBaseB = isAridShoulder ? 120 : 126;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1); // 0 = inner edge near tarmac, 1 = outer 10m verge edge
      const coarse = deterministicNoise(x >> 2, y >> 2, 199) - 0.5;
      const n = deterministicNoise(x >> 1, y >> 1, 211) - 0.5;
      const speck = deterministicNoise(x, y, 251) > 0.86 ? 10 : 0;

      // ~1.35m compacted dusty gravel/sand shoulder right outside white edge line (u <= 0.19)
      const gravelBlend = u <= 0.09 ? 1.0 : Math.max(0, 1 - (u - 0.09) / 0.10);
      const gr = gravelBaseR + n * 16 + coarse * 8;
      const gg = gravelBaseG + n * 15 + coarse * 8;
      const gb = gravelBaseB + n * 13 + coarse * 6;

      // Subtle natural earth-grass mottling across the outer 5.1m..16m apron
      const br = lr + coarse * 18 + n * 14 + speck;
      const bg = lg + coarse * 20 + n * 16 + speck;
      const bb = lb + coarse * 12 + n * 10 + speck * 0.5;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(br * (1 - gravelBlend) + gr * gravelBlend);
      data[idx + 1] = clampByte(bg * (1 - gravelBlend) + gg * gravelBlend);
      data[idx + 2] = clampByte(bb * (1 - gravelBlend) + gb * gravelBlend);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = finalizeTileTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Generates a crisp 64x64 procedural concrete/limestone urban sidewalk texture:
 * dark granite gutter shadow -> raised granite curb stone -> warm Parisian concrete paving slabs.
 */
function createUrbanSidewalkTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1); // 0 = gutter edge, 0.08..0.14 = granite curb, 0.14..1.0 = paving slabs
      const grain = (deterministicNoise(x, y, 419) - 0.5) * 10;
      const coarse = (deterministicNoise(x >> 2, y >> 2, 431) - 0.5) * 8;

      let r = 186 + grain + coarse;
      let g = 183 + grain + coarse;
      let b = 176 + grain + coarse;

      if (u < 0.055) {
        // Gutter shadow line right beside tarmac
        r = 128 + grain * 0.7;
        g = 131 + grain * 0.7;
        b = 135 + grain * 0.7;
      } else if (u < 0.135) {
        // Raised granite curb stone with crisp curbstone joints every 16px
        const joint = (y & 15) === 0 ? -24 : 0;
        r = 198 + grain * 0.8 + joint;
        g = 199 + grain * 0.8 + joint;
        b = 200 + grain * 0.8 + joint;
      } else {
        // Warm concrete/limestone paving slabs with subtle longitudinal & transverse joints
        const seamY = (y & 15) === 0 ? -16 : 0;
        const seamX = (x & 15) === 0 && u < 0.65 ? -12 : 0;
        const outerFade = u > 0.68 ? ((u - 0.68) / 0.32) * -14 : 0;
        r = 185 + grain + coarse + seamY + seamX + outerFade;
        g = 182 + grain + coarse + seamY + seamX + outerFade;
        b = 175 + grain + coarse + seamY + seamX + outerFade;
      }

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = finalizeTileTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function defaultCourseUrbanIntensityAtDistance(course: CourseRoute, distM: number): number {
  const distKm = distM / 1000;
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      if (distKm >= s.startKm && distKm <= s.endKm) {
        if (s.theme === 'city') return 0.90;
        break;
      }
    }
  }
  if (Array.isArray(course.urbanZones)) {
    for (let i = 0; i < course.urbanZones.length; i++) {
      const z = course.urbanZones[i];
      if (distM >= z.startM && distM <= z.endM) {
        return z.density === 'city' ? 0.92 : z.density === 'town' ? 0.66 : 0.36;
      }
    }
  }
  return course.theme === 'city' ? 0.90 : 0.0;
}

function defaultCourseMetroIntensityAtDistance(course: CourseRoute, distM: number): number {
  const distKm = distM / 1000;
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      if (distKm >= s.startKm && distKm <= s.endKm) {
        if (s.theme === 'city') return 0.95;
        break;
      }
    }
  }
  if (Array.isArray(course.urbanZones)) {
    for (let i = 0; i < course.urbanZones.length; i++) {
      const z = course.urbanZones[i];
      if (distM >= z.startM && distM <= z.endM) {
        return z.density === 'city' ? 0.95 : 0.0;
      }
    }
  }
  return course.theme === 'city' ? 0.95 : 0.0;
}

/**
 * Generates a coarse retro 128x128 biome-colored patchwork terrain texture for the base ground plane.
 */
function createBiomeGroundTexture(landColorHex: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const [lr, lg, lb] = parseHexColor(landColorHex);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Subtle low-frequency retro field patches + pixel grain
      const patchX = x >> 4;
      const patchY = y >> 4;
      const patchShift = (deterministicNoise(patchX, patchY, 307) - 0.5) * 18;
      const fine = (deterministicNoise(x >> 2, y >> 2, 353) - 0.5) * 14;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(lr * 0.94 + patchShift + fine);
      data[idx + 1] = clampByte(lg * 0.96 + patchShift + fine);
      data[idx + 2] = clampByte(lb * 0.92 + patchShift * 0.7 + fine * 0.7);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return finalizeTileTexture(canvas);
}

/**
 * Generates a tileable 256x256 weathered alpine stone-masonry / concrete retaining wall texture
 * with staggered stone courses, recessed dark mortar joints, natural warm/cool grey stone variation,
 * and subtle weathering streaks (zero network calls).
 */
export function createRetainingWallTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const courses = 8; // 32px per stone course
  const courseH = size / courses;
  const mortarPx = 2;

  for (let y = 0; y < size; y++) {
    const courseIdx = Math.floor(y / courseH);
    const localY = y - courseIdx * courseH;
    const staggerPx = (courseIdx % 2) * 32 + ((courseIdx * 19) % 23);

    for (let x = 0; x < size; x++) {
      // Deterministic variable block widths (56-72px) that wrap cleanly at 256px
      const blocksPerCourse = courseIdx % 3 === 0 ? 4 : 5;
      const blockW = size / blocksPerCourse;
      const sx = (x + staggerPx) % size;
      const blockIdx = Math.floor(sx / blockW);
      const localX = sx - blockIdx * blockW;

      const isHorizMortar = localY < mortarPx || localY >= courseH - 1;
      const isVertMortar = localX < mortarPx || localX >= blockW - 1;
      const isMortar = isHorizMortar || isVertMortar;

      const fine = (deterministicNoise(x, y, 701) - 0.5) * 14;
      const med = (deterministicNoise(x >> 2, y >> 2, 709) - 0.5) * 10;
      // Subtle vertical alpine rain-wash weathering streaks
      const streak = (deterministicNoise(x >> 3, 13, 719) - 0.5) * 12;

      let r: number;
      let g: number;
      let b: number;

      if (isMortar) {
        r = 78 + fine * 0.5;
        g = 76 + fine * 0.5;
        b = 71 + fine * 0.5;
      } else {
        const blockHash = deterministicNoise(blockIdx + 17, courseIdx + 31, 733);
        const warmTint = (deterministicNoise(blockIdx + 41, courseIdx + 7, 739) - 0.5) * 16;
        const baseLuma = 128 + (blockHash - 0.5) * 34;

        // Crisp bevel: sunlit top edge & subtle shadow near bottom mortar joint
        const bevel =
          localY < mortarPx + 3 ? 11 : localY > courseH - 4 ? -12 : 0;

        r = baseLuma + warmTint * 0.75 + bevel + fine + med + streak * 0.5;
        g = baseLuma + warmTint * 0.35 + bevel + fine + med + streak * 0.45;
        b = baseLuma - warmTint * 0.45 + bevel + fine + med + streak * 0.35;
      }

      const idx = (y * size + x) * 4;
      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  return finalizeTileTexture(canvas);
}

interface ArchSpec {
  kind: ArchKind3D;
  distM: number;
  label: string;
  sublabel?: string;
  isSharedStartFinish?: boolean;
  finishSublabel?: string;
  totalDistM?: number;
  finalLapOnly?: boolean;
}

interface SharedStartFinishController {
  bannerBoard: THREE.Mesh;
  stripMesh: THREE.Mesh;
  pillarMat: THREE.MeshLambertMaterial;
  capMat: THREE.MeshLambertMaterial;
  startBannerMats: THREE.Material[];
  finishBannerMats: THREE.Material[];
  startStripMat: THREE.MeshLambertMaterial;
  finishStripMat: THREE.MeshLambertMaterial;
  marker: ArchMarker3D;
  startLabel: string;
  startSublabel?: string;
  finishSublabel?: string;
  totalDistM: number;
  switchDistM: number;
  isFinishMode: boolean;
}

/**
 * Generates crisp high-contrast 512x128 overhead arch banner textures legible from 80m+ down the road.
 */
function createArchBannerTexture(spec: ArchSpec): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  if (spec.kind === 'start') {
    ctx.fillStyle = '#153675';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(0, 0, w, 14);
    ctx.fillRect(0, h - 14, w, 14);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, 14, 34, h - 28);
    ctx.fillRect(w - 34, 14, 34, h - 28);
  } else if (spec.kind === 'kom') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, h);
    // Classic Tour polka dots framing the central dark plaque
    ctx.fillStyle = '#dc2626';
    for (let y = 14; y < h; y += 30) {
      const rowOffset = (Math.floor(y / 30) % 2) * 24;
      for (let x = 14 + rowOffset; x < w; x += 48) {
        ctx.beginPath();
        ctx.arc(x, y, 10.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.fillStyle = 'rgba(15, 23, 42, 0.94)';
    ctx.fillRect(46, 16, w - 92, h - 32);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 6;
    ctx.strokeRect(46, 16, w - 92, h - 32);
  } else if (spec.kind === 'sprint') {
    ctx.fillStyle = '#0d8242';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 0, w, 14);
    ctx.fillRect(0, h - 14, w, 14);
    // High-contrast speed chevrons at ends
    ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(16 + i * 20, 18, 10, h - 36);
      ctx.fillRect(w - 26 - i * 20, 18, 10, h - 36);
    }
  } else if (spec.kind === 'flamme-rouge') {
    // Classic red 1 KM Flamme Rouge banner
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, w, 12);
    ctx.fillRect(0, h - 12, w, 12);
    // Iconic red kite diamond badges flanking the center
    const drawKite = (cx: number) => {
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.moveTo(cx, 24);
      ctx.lineTo(cx + 24, h * 0.5);
      ctx.lineTo(cx, h - 24);
      ctx.lineTo(cx - 24, h * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.moveTo(cx, 32);
      ctx.lineTo(cx + 16, h * 0.5);
      ctx.lineTo(cx, h - 32);
      ctx.lineTo(cx - 16, h * 0.5);
      ctx.closePath();
      ctx.fill();
    };
    drawKite(62);
    drawKite(w - 62);
  } else {
    // Finish checkered banner
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, w, h);
    const sq = 16;
    for (let x = 0; x < w; x += sq) {
      const even = (x / sq) % 2 === 0;
      ctx.fillStyle = even ? '#f8fafc' : '#0f172a';
      ctx.fillRect(x, 0, sq, sq);
      ctx.fillStyle = even ? '#0f172a' : '#f8fafc';
      ctx.fillRect(x, h - sq, sq, sq);
    }
    ctx.fillStyle = '#b91c1c';
    ctx.fillRect(0, sq, w, h - sq * 2);
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  const mainText = spec.label.slice(0, 18);
  ctx.font = 'bold 48px monospace';
  const mainY = spec.sublabel ? h * 0.40 : h * 0.52;
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(9, 13, 22, 0.85)';
  ctx.strokeText(mainText, w * 0.5, mainY);
  ctx.fillStyle = spec.kind === 'flamme-rouge' ? '#fef08a' : '#ffffff';
  ctx.fillText(mainText, w * 0.5, mainY);

  if (spec.sublabel) {
    const subText = spec.sublabel.toUpperCase().slice(0, 26);
    ctx.font = 'bold 22px monospace';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(9, 13, 22, 0.85)';
    ctx.strokeText(subText, w * 0.5, h * 0.74);
    ctx.fillStyle =
      spec.kind === 'finish' || spec.kind === 'sprint' ? '#fde047' : '#f1f5f9';
    ctx.fillText(subText, w * 0.5, h * 0.74);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createRoadStripTexture(kind: ArchKind3D): THREE.CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  if (kind === 'finish') {
    const sq = 8;
    for (let y = 0; y < h; y += sq) {
      for (let x = 0; x < w; x += sq) {
        const white = ((x / sq + y / sq) & 1) === 0;
        ctx.fillStyle = white ? '#f8fafc' : '#111827';
        ctx.fillRect(x, y, sq, sq);
      }
    }
  } else if (kind === 'flamme-rouge') {
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 11, w, 10);
  } else if (kind === 'kom') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillRect(0, h - 6, w, 6);
  } else if (kind === 'sprint') {
    ctx.fillStyle = '#10b981';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 10, w, 12);
  } else {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 8, w, 16);
    ctx.fillStyle = '#1d4ed8';
    ctx.fillRect(0, 0, w, 6);
    ctx.fillRect(0, h - 6, w, 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a single 4-row 256x256 road-chalk texture atlas for sparse climb markings
 * (batched into 1 merged BufferGeometry = 1 draw call for the entire course).
 */
function createRoadChalkAtlasTexture(): THREE.CanvasTexture {
  const size = 256;
  const rows = 4;
  const rowH = size / rows;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const labels = ['ALLEZ!', 'VAMOS!', 'ALLEZ! ALLEZ!', 'KOM ▲'];
  const colors = ['#f8fafc', '#fef08a', '#f8fafc', '#fecaca'];

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let r = 0; r < rows; r++) {
    const cy = r * rowH + rowH * 0.5;
    ctx.font = r === 2 ? 'bold 30px monospace' : 'bold 38px monospace';
    ctx.fillStyle = colors[r];
    ctx.fillText(labels[r], size * 0.5, cy);
  }

  // Subtle hand-painted asphalt chalk grain erosion
  const img = ctx.getImageData(0, 0, size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      if (data[idx + 3] > 20) {
        const grain = deterministicNoise(x >> 1, y >> 1, 977);
        if (grain < 0.22) {
          data[idx + 3] = Math.round(data[idx + 3] * 0.35);
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function resolveSurfaceIndex(distM: number, course: CourseRoute): number {
  const clamped = Math.max(0, Math.min(course.totalDistanceKm * 1000, distM));
  const sector = getSectorAtDistance(clamped, course);
  const roadType: RoadSurfaceKind = sector?.roadType || 'tarmac';
  if (roadType === 'cobbles') return 1;
  if (roadType === 'sterrato') return 2;
  return 0;
}

function collectAdaptiveRoadDistances(spline: CourseSpline3D, course: CourseRoute): Float64Array {
  const minD = spline.minDistM;
  const maxD = spline.hasWrappedLeadOut ? spline.totalDistanceM : spline.maxDistM;

  const rawPins: number[] = [0, spline.totalDistanceM];
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      const isOffTarmac = s.roadType === 'cobbles' || s.roadType === 'sterrato';
      if (Number.isFinite(s.startKm)) {
        const sm = s.startKm * 1000;
        rawPins.push(sm);
        if (isOffTarmac) {
          rawPins.push(sm - SURFACE_TRANSITION_APPROACH_M);
          rawPins.push(sm - SURFACE_TRANSITION_APPROACH_M * 0.5);
          rawPins.push(sm - 4);
          rawPins.push(sm + SURFACE_TRANSITION_SETTLE_M);
        }
      }
      if (Number.isFinite(s.endKm)) {
        const em = s.endKm * 1000;
        rawPins.push(em);
        if (isOffTarmac) {
          rawPins.push(em - SURFACE_TRANSITION_SETTLE_M);
          rawPins.push(em + 4);
          rawPins.push(em + SURFACE_TRANSITION_APPROACH_M * 0.5);
          rawPins.push(em + SURFACE_TRANSITION_APPROACH_M);
        }
      }
    }
  }
  // Also pin self-overlap transitions, crossing spans, and turnaround bulb bounds
  for (let i = 1; i < spline.sampleCount; i++) {
    const prevCan = spline.isSampleCanonical(i - 1);
    const currCan = spline.isSampleCanonical(i);
    const prevOv = spline.getSampleOverlapType(i - 1);
    const currOv = spline.getSampleOverlapType(i);
    if (prevCan !== currCan || prevOv !== currOv) {
      rawPins.push(spline.getSampleDistance(i));
    }
  }
  for (let b = 0; b < spline.turnaroundBulbs.length; b++) {
    const bd = spline.turnaroundBulbs[b].distM;
    rawPins.push(bd - 28, bd, bd + 28);
  }
  for (let j = 0; j < spline.roadJunctions.length; j++) {
    const junc = spline.roadJunctions[j];
    rawPins.push(junc.pass1DistM, junc.pass2DistM);
    for (let l = 0; l < junc.legs.length; l++) {
      rawPins.push(junc.legs[l].mouthDistM);
    }
  }

  rawPins.sort((a, b) => a - b);

  const pins: number[] = [];
  for (let i = 0; i < rawPins.length; i++) {
    const p = rawPins[i];
    if (p <= minD + 0.25 || p >= maxD - 0.25) continue;
    if (pins.length === 0 || p - pins[pins.length - 1] >= 0.25) {
      pins.push(p);
    }
  }

  const dists: number[] = [minD];
  let d = minD;
  let pinIdx = 0;

  while (d < maxD - 0.15) {
    let maxAbsCurv = Math.abs(spline.sampleCurvature(d));
    maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d + 8)));
    maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d + 16)));
    if (d - 8 > minD) {
      maxAbsCurv = Math.max(maxAbsCurv, Math.abs(spline.sampleCurvature(d - 8)));
    }

    let nearBulbOrCrossing =
      spline.isNearCrossingAtDistance(d, 20.0) || spline.isNearJunctionAtDistance(d, 6.0);
    if (!nearBulbOrCrossing) {
      for (let b = 0; b < spline.turnaroundBulbs.length; b++) {
        if (Math.abs(d - spline.turnaroundBulbs[b].distM) <= 35.0) {
          nearBulbOrCrossing = true;
          break;
        }
      }
    }

    const step = maxAbsCurv > 0.001 || nearBulbOrCrossing ? 2.0 : 6.0;
    let nextD = Math.min(maxD, d + step);

    while (pinIdx < pins.length && pins[pinIdx] <= d + 0.15) {
      pinIdx++;
    }
    if (pinIdx < pins.length && pins[pinIdx] <= nextD + 0.25) {
      nextD = pins[pinIdx];
      pinIdx++;
    }

    if (maxD - nextD < 0.2) {
      nextD = maxD;
    }

    if (nextD > dists[dists.length - 1] + 0.01) {
      dists.push(nextD);
    }
    d = nextD;
  }

  if (dists.length < 2) {
    dists.push(maxD);
  } else {
    dists[dists.length - 1] = maxD;
  }

  return Float64Array.from(dists);
}

/**
 * Returns true if segment `segIdx` (`dists[segIdx] .. dists[segIdx + 1]`) lies strictly inside
 * a secondary `'same-dir'` or `'opposite-dir'` shared-road span (`isCanonicalPass === false`
 * with full canonical snap), leaving 1-2 boundary segments intact so there are zero hairline gaps.
 */
function shouldSkipSecondarySegment(
  spline: CourseSpline3D,
  dists: Float64Array,
  segIdx: number
): boolean {
  const n = dists.length;
  // On multi-lap circuits, skip every fully snapped secondary segment past Pass 1's closed loop
  // (including seam boundary rows) so repeated laps never z-fight over Pass 1's Start/Finish line.
  if (
    spline.hasWrappedLeadOut &&
    spline.circuitLoopLengthM > 0 &&
    spline.circuitRejoinDistM >= 0 &&
    segIdx >= 0 &&
    segIdx + 1 < n &&
    dists[segIdx] >= spline.circuitRejoinDistM + spline.circuitLoopLengthM - 0.05 &&
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx]) &&
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx + 1])
  ) {
    return true;
  }
  if (segIdx < 2 || segIdx + 2 >= n) return false;
  return (
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx - 1]) &&
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx]) &&
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx + 1]) &&
    spline.isFullySnappedSecondaryAtDistance(dists[segIdx + 2])
  );
}

const ROAD_CROSS_U: readonly number[] = [0.0, 0.25, 0.5, 0.75, 1.0];
const ROAD_CROSS_SIN: readonly number[] = [
  0.0,
  Math.sin(Math.PI * 0.25),
  1.0,
  Math.sin(Math.PI * 0.75),
  0.0,
];

/**
 * Partitions adaptive road distance rows into contiguous ~1.6km chunks that share
 * boundary row indices (`endRow === nextStartRow`) so adjacent chunks stitch with zero cracks.
 */
function partitionRoadChunkRanges(
  dists: Float64Array,
  chunkLenM: number
): Array<[number, number]> {
  const n = dists.length;
  if (n < 2) return [];
  const ranges: Array<[number, number]> = [];
  let start = 0;
  while (start < n - 1) {
    let end = start + 1;
    const startDist = dists[start];
    while (end < n - 1 && dists[end] - startDist < chunkLenM) {
      end++;
    }
    ranges.push([start, end]);
    start = end;
  }
  // Merge a tiny tail sliver (< 220m) into the preceding chunk to avoid micro draw calls
  if (ranges.length >= 2) {
    const last = ranges[ranges.length - 1];
    if (dists[last[1]] - dists[last[0]] < 220) {
      ranges[ranges.length - 2][1] = last[1];
      ranges.pop();
    }
  }
  return ranges;
}

function buildRoadRibbonChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  dists: Float64Array,
  startRow: number,
  endRow: number
): THREE.BufferGeometry | null {
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const vertsPerRow = ROAD_CROSS_U.length; // 5 vertices across for true 3D domed crown
  const quadsPerSeg = vertsPerRow - 1; // 4 quads = 24 indices per segment
  const indicesPerSeg = quadsPerSeg * 6;
  const segCount = localRows - 1;

  const maxIndices = new Uint32Array(segCount * indicesPerSeg);
  const groups: Array<{ start: number; count: number; matIdx: number }> = [];
  let groupStartOut = 0;
  let runSurface = resolveSurfaceIndex(0.5 * (dists[startRow] + dists[startRow + 1]), course);

  let out = 0;
  for (let localSeg = 0; localSeg < segCount; localSeg++) {
    const globalSeg = startRow + localSeg;
    if (shouldSkipSecondarySegment(spline, dists, globalSeg)) {
      continue;
    }

    const midDist = 0.5 * (dists[globalSeg] + dists[globalSeg + 1]);
    const surface = resolveSurfaceIndex(midDist, course);

    if (surface !== runSurface) {
      if (out > groupStartOut) {
        groups.push({ start: groupStartOut, count: out - groupStartOut, matIdx: runSurface });
      }
      groupStartOut = out;
      runSurface = surface;
    }

    const row0 = localSeg * vertsPerRow;
    const row1 = (localSeg + 1) * vertsPerRow;
    for (let q = 0; q < quadsPerSeg; q++) {
      const a0 = row0 + q;
      const b0 = a0 + 1;
      const a1 = row1 + q;
      const b1 = a1 + 1;
      // Counter-clockwise upward-facing triangles
      maxIndices[out++] = a0;
      maxIndices[out++] = b0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a1;
    }
  }
  if (out > groupStartOut) {
    groups.push({ start: groupStartOut, count: out - groupStartOut, matIdx: runSurface });
  }
  if (out === 0) return null;

  const positions = new Float32Array(localRows * vertsPerRow * 3);
  const uvs = new Float32Array(localRows * vertsPerRow * 2);

  const frame = createRoadFrame3D();
  const profile = createRoadProfileSample3D();

  for (let localRow = 0; localRow < localRows; localRow++) {
    const distM = dists[startRow + localRow];
    spline.sampleRoadFrame(distM, 0, frame);
    sampleRoadProfileAtDistance(distM, course, profile);

    const halfW = profile.halfWidthM;
    const crownH = profile.crownHeightM;
    const crossingLift = spline.getCrossingSecondaryLiftAtDistance(distM);
    const baseSurfaceY = frame.position.y + ROAD_SURFACE_ELEV_M + crossingLift;
    const vCoord = distM / ROAD_TILE_LENGTH_METERS;

    for (let k = 0; k < vertsPerRow; k++) {
      const u = ROAD_CROSS_U[k];
      const lat = (u * 2 - 1) * halfW;
      const crownY = ROAD_CROSS_SIN[k] * crownH;

      const vIdx = localRow * vertsPerRow + k;
      const pIdx = vIdx * 3;
      positions[pIdx] = frame.position.x + frame.right.x * lat + frame.up.x * crownY;
      positions[pIdx + 1] = baseSurfaceY + frame.up.y * crownY;
      positions[pIdx + 2] = frame.position.z + frame.right.z * lat + frame.up.z * crownY;

      const uvIdx = vIdx * 2;
      uvs[uvIdx] = u;
      uvs[uvIdx + 1] = vCoord;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  for (let g = 0; g < groups.length; g++) {
    geom.addGroup(groups[g].start, groups[g].count, groups[g].matIdx);
  }
  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

interface RetainingWallSideRowState {
  active: Uint8Array;
  isSwitchback: Uint8Array;
  bottomY: Float32Array;
  lowerRoadY: Float32Array;
  toeFootY: Float32Array;
  toeReachM: Float32Array;
  clearanceM: Float32Array;
  maxBatterM: Float32Array;
  vergeReachM: Float32Array;
}

interface RetainingWallRowState {
  left: RetainingWallSideRowState;
  right: RetainingWallSideRowState;
}

/**
 * Evaluates the normal verge Y offset for an arbitrary lateral offset `reachFromEdgeM`
 * measured outward from the road's inner shoulder edge (`innerW`).
 */
function sampleVergeDropForReach(reachFromEdgeM: number): number {
  if (reachFromEdgeM <= 0) return VERGE_INNER_Y_OFFSET;
  const midSpan = 3.25;
  if (reachFromEdgeM <= midSpan) {
    const t = reachFromEdgeM / midSpan;
    return VERGE_INNER_Y_OFFSET + (VERGE_MID_Y_OFFSET - VERGE_INNER_Y_OFFSET) * t;
  }
  const outerSpan = Math.max(0.1, VERGE_WIDTH_METERS - midSpan);
  const t = Math.min(1, (reachFromEdgeM - midSpan) / outerSpan);
  return VERGE_MID_Y_OFFSET + (VERGE_OUTER_Y_OFFSET - VERGE_MID_Y_OFFSET) * t;
}

/**
 * Computes per-row, per-side retaining wall activation, anchored base depth, batter limits,
 * and dynamically clipped verge reach across all adaptive road rows.
 */
function computeRetainingWallRowState(
  spline: CourseSpline3D,
  course: CourseRoute,
  dists: Float64Array,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number
): RetainingWallRowState {
  const rowCount = dists.length;
  const makeSide = (): RetainingWallSideRowState => {
    const lowerRoadY = new Float32Array(rowCount);
    const toeFootY = new Float32Array(rowCount);
    lowerRoadY.fill(NaN);
    toeFootY.fill(NaN);
    return {
      active: new Uint8Array(rowCount),
      isSwitchback: new Uint8Array(rowCount),
      bottomY: new Float32Array(rowCount),
      lowerRoadY,
      toeFootY,
      toeReachM: new Float32Array(rowCount),
      clearanceM: new Float32Array(rowCount),
      maxBatterM: new Float32Array(rowCount),
      vergeReachM: new Float32Array(rowCount),
    };
  };
  const left = makeSide();
  const right = makeSide();
  left.clearanceM.fill(Infinity);
  right.clearanceM.fill(Infinity);

  const frame = createRoadFrame3D();
  const profile = createRoadProfileSample3D();
  const sb = createSwitchbackSideSample3D();
  const hasJunctions = spline.roadJunctions.length > 0;
  const cliffSampler = uncarvedTerrainSampler ?? carvedTerrainSampler;

  const rawCliffLeft = new Uint8Array(rowCount);
  const rawCliffRight = new Uint8Array(rowCount);
  const cliffFootLeft = new Float32Array(rowCount);
  const cliffFootRight = new Float32Array(rowCount);
  cliffFootLeft.fill(NaN);
  cliffFootRight.fill(NaN);
  const roadYArr = new Float32Array(rowCount);
  const innerWArr = new Float32Array(rowCount);
  const suppressedRow = new Uint8Array(rowCount);

  for (let row = 0; row < rowCount; row++) {
    const d = dists[row];
    spline.sampleRoadFrame(d, 0, frame);
    sampleRoadProfileAtDistance(d, course, profile);
    const roadY = frame.position.y;
    const innerW = profile.halfWidthM;
    roadYArr[row] = roadY;
    innerWArr[row] = innerW;

    const skipWall =
      spline.isFullySnappedSecondaryAtDistance(d) ||
      spline.isNearCrossingAtDistance(d, 12.0) ||
      (hasJunctions && spline.isPointInJunctionFootprint(frame.position.x, frame.position.z, -1.0));
    if (skipWall) {
      suppressedRow[row] = 1;
    }

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side: -1 | 1 = sIdx === 0 ? -1 : 1;
      const sideState = side < 0 ? left : right;
      spline.sampleSwitchbackSideAtDistance(d, side, sb);
      sideState.clearanceM[row] = sb.clearanceM;
      sideState.lowerRoadY[row] = sb.lowerRoadY;

      let carvedNearY = NaN;
      if (carvedTerrainSampler) {
        const pxNear = frame.position.x + frame.right.x * (side * 4.6);
        const pzNear = frame.position.z + frame.right.z * (side * 4.6);
        const sNear = carvedTerrainSampler(pxNear, pzNear);
        if (Number.isFinite(sNear)) carvedNearY = sNear;
      }

      let uncarvedNearY = NaN;
      let uncarvedFarY = NaN;
      if (cliffSampler) {
        const uxNear = frame.position.x + frame.right.x * (side * 5.0);
        const uzNear = frame.position.z + frame.right.z * (side * 5.0);
        const uxFar = frame.position.x + frame.right.x * (side * 14.0);
        const uzFar = frame.position.z + frame.right.z * (side * 14.0);
        const uN = cliffSampler(uxNear, uzNear);
        const uF = cliffSampler(uxFar, uzFar);
        if (Number.isFinite(uN)) uncarvedNearY = uN;
        if (Number.isFinite(uF)) uncarvedFarY = uF;
      }

      const cliffRefY = Number.isFinite(uncarvedNearY)
        ? uncarvedNearY
        : Number.isFinite(carvedNearY)
          ? carvedNearY
          : roadY - 4.5;
      const cappedCliffFootY = Math.max(
        cliffRefY - 0.35,
        roadY - RETAINING_WALL_MAX_EXPOSED_CLIFF_M
      );
      if (side < 0) cliffFootLeft[row] = cappedCliffFootY;
      else cliffFootRight[row] = cappedCliffFootY;

      const hasLowerWall = sb.hasRetainingWall;
      const isCliffDrop =
        !sb.hasUpperRoad && isSteepCliffDrop(roadY, uncarvedNearY, uncarvedFarY);

      if (!skipWall && hasLowerWall) {
        sideState.active[row] = 1;
        sideState.isSwitchback[row] = 1;
        const localLowY = !Number.isNaN(sb.lowerRoadY) ? sb.lowerRoadY : roadY - 5.0;
        if (sb.clearanceM <= 9.5) {
          // Tight stacked switchback: full wall down to lower road + deep anchor (zero sky leakage)
          const anchorRef = Math.min(
            localLowY,
            Number.isFinite(carvedNearY) ? carvedNearY : localLowY
          );
          sideState.bottomY[row] = anchorRef - RETAINING_WALL_BASE_ANCHOR_DEPTH_M;
        } else {
          // Medium switchback (>9.5m gap): handsome capped alpine masonry wall + grassy toe-slope skirt below
          const visibleFootY = Math.max(
            localLowY - 0.15,
            roadY - RETAINING_WALL_MAX_EXPOSED_SWITCHBACK_M
          );
          sideState.toeFootY[row] = visibleFootY;
          sideState.bottomY[row] = visibleFootY - 2.4;
        }
      } else if (!skipWall && isCliffDrop) {
        if (side < 0) rawCliffLeft[row] = 1;
        else rawCliffRight[row] = 1;
        sideState.toeFootY[row] = cappedCliffFootY;
        sideState.bottomY[row] = cappedCliffFootY - 2.4;
      } else {
        sideState.bottomY[row] = roadY - 4.0;
      }

      // Clamp horizontal batter so wall base NEVER encroaches within 0.60m of a lower road's edge
      if (Number.isFinite(sb.clearanceM)) {
        const wallOuterFromRoadEdge =
          RETAINING_WALL_SHOULDER_OFFSET_M + RETAINING_WALL_PARAPET_WIDTH_M; // 0.58m
        sideState.maxBatterM[row] = Math.max(0.0, sb.clearanceM - wallOuterFromRoadEdge - 0.6);
      } else {
        sideState.maxBatterM[row] = 12.0;
      }
    }
  }

  // Smoothly pad cliffside cut-out walls by ±10m along roadDists so cliff walls tuck cleanly into hillsides
  const padCliffSide = (
    rawCliff: Uint8Array,
    cliffFoot: Float32Array,
    sideState: RetainingWallSideRowState
  ): void => {
    const padDistM = 10.0;
    for (let row = 0; row < rowCount; row++) {
      if (rawCliff[row] !== 1) continue;
      const centerD = dists[row];
      const footY = Number.isFinite(cliffFoot[row])
        ? cliffFoot[row]
        : roadYArr[row] - RETAINING_WALL_MAX_EXPOSED_CLIFF_M;
      const anchorY = footY - 2.4;
      // Forward pad
      for (let k = row; k < rowCount && dists[k] - centerD <= padDistM; k++) {
        if (suppressedRow[k] === 1) break;
        sideState.active[k] = 1;
        if (sideState.isSwitchback[k] === 0) {
          const localFootY = Math.max(footY, roadYArr[k] - RETAINING_WALL_MAX_EXPOSED_CLIFF_M);
          if (Number.isNaN(sideState.toeFootY[k]) || localFootY < sideState.toeFootY[k]) {
            sideState.toeFootY[k] = localFootY;
          }
          if (anchorY < sideState.bottomY[k]) {
            sideState.bottomY[k] = Math.max(anchorY, localFootY - 2.4);
          }
        }
      }
      // Backward pad
      for (let k = row - 1; k >= 0 && centerD - dists[k] <= padDistM; k--) {
        if (suppressedRow[k] === 1) break;
        sideState.active[k] = 1;
        if (sideState.isSwitchback[k] === 0) {
          const localFootY = Math.max(footY, roadYArr[k] - RETAINING_WALL_MAX_EXPOSED_CLIFF_M);
          if (Number.isNaN(sideState.toeFootY[k]) || localFootY < sideState.toeFootY[k]) {
            sideState.toeFootY[k] = localFootY;
          }
          if (anchorY < sideState.bottomY[k]) {
            sideState.bottomY[k] = Math.max(anchorY, localFootY - 2.4);
          }
        }
      }
    }
  };

  padCliffSide(rawCliffLeft, cliffFootLeft, left);
  padCliffSide(rawCliffRight, cliffFootRight, right);

  // Compute dynamic verge apron outer reach and wall toe-skirt reach per row and per side
  for (let row = 0; row < rowCount; row++) {
    const normalOuterReach = Math.max(
      RETAINING_WALL_CLIPPED_VERGE_REACH_M,
      VERGE_OUTER_HALF_WIDTH_METERS - innerWArr[row]
    );
    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const sideState = sIdx === 0 ? left : right;
      if (sideState.active[row] === 1) {
        // Retaining wall active: terminate upper shoulder strip cleanly inside stone parapet (~4.10m)
        sideState.vergeReachM[row] = RETAINING_WALL_CLIPPED_VERGE_REACH_M;
        // On cliffs and wider (>9.5m) switchbacks, emit a grassy toe-slope skirt from the buried
        // wall foot out to visible terrain / lower shoulder so the <=13m omitted terrain ring NEVER shows as a pit!
        if (!Number.isNaN(sideState.toeFootY[row])) {
          if (sideState.clearanceM[row] < 36.0) {
            sideState.toeReachM[row] = Math.max(
              0.0,
              Math.min(normalOuterReach, sideState.clearanceM[row] - 0.8)
            );
          } else {
            sideState.toeReachM[row] = normalOuterReach;
          }
        } else {
          sideState.toeReachM[row] = 0.0;
        }
      } else if (sideState.clearanceM[row] < 36.0) {
        // Nearby stacked lower/upper leg within 36m (gentle non-wall switchback): clip verge apron cleanly
        sideState.vergeReachM[row] = Math.max(
          0.0,
          Math.min(normalOuterReach, sideState.clearanceM[row] - 0.9)
        );
        sideState.toeReachM[row] = 0.0;
      } else {
        sideState.vergeReachM[row] = normalOuterReach;
        sideState.toeReachM[row] = 0.0;
      }
    }
  }

  return { left, right };
}

/**
 * Builds wide sloped grassy/earth verge aprons on BOTH sides of the road (to +-16m) for a single chunk,
 * dynamically hugging the road's tapered edge width (3.75m tarmac, 3.55m dirt, 2.20m cobbles),
 * clipping cleanly against stacked switchback legs, and terminating at the shoulder edge whenever
 * a battered retaining wall is active.
 */
function buildVergeAndEmbankmentChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  dists: Float64Array,
  isTuscanyDirt: boolean,
  wallState: RetainingWallRowState,
  startRow: number,
  endRow: number,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number,
  urbanIntensitySampler?: (distM: number) => number,
  metroIntensitySampler?: (distM: number) => number
): THREE.BufferGeometry | null {
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  // 8 vertices per cross-section:
  // Left apron (4): outer (-16.0m), mid (-7.0m), gravelEdge (-5.10m), innerEdge (-3.75m)
  // Right apron (4): innerEdge (+3.75m), gravelEdge (+5.10m), mid (+7.0m), outer (+16.0m)
  const vertsPerRow = 8;
  const segCount = localRows - 1;
  // 6 quads per segment (3 left, 3 right) => 6 * 6 = 36 indices per segment
  const maxIndices = new Uint32Array(segCount * 36);
  const groups: Array<{ start: number; count: number; matIdx: number }> = [];
  let groupStartOut = 0;
  let runMatIdx = -1;
  const quadPairs: ReadonlyArray<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [4, 5],
    [5, 6],
    [6, 7],
  ];

  const hasJunctions = spline.roadJunctions.length > 0;
  const checkFrame = createRoadFrame3D();

  let out = 0;
  for (let localSeg = 0; localSeg < segCount; localSeg++) {
    const globalSeg = startRow + localSeg;
    if (shouldSkipSecondarySegment(spline, dists, globalSeg)) {
      continue;
    }
    const midDist = 0.5 * (dists[globalSeg] + dists[globalSeg + 1]);
    // Suppress +-16m grassy verge apron within 12m of any 'crossing' sample so neither road's verge buries the other's asphalt
    if (spline.isNearCrossingAtDistance(midDist, 12.0)) {
      continue;
    }

    let suppressLeft =
      wallState.left.vergeReachM[globalSeg] <= 0.02 &&
      wallState.left.vergeReachM[globalSeg + 1] <= 0.02;
    let suppressRight =
      wallState.right.vergeReachM[globalSeg] <= 0.02 &&
      wallState.right.vergeReachM[globalSeg + 1] <= 0.02;

    if (hasJunctions) {
      spline.sampleRoadFrame(midDist, 0, checkFrame);
      const cx = checkFrame.position.x;
      const cz = checkFrame.position.z;
      // Suppress ribbon verges inside a detected junction's apron footprint where the junction's
      // curved Bezier verge collar takes over cleanly (zero grass wedges poking into tarmac!)
      if (spline.isPointInJunctionFootprint(cx, cz, -2.5)) {
        continue;
      }
      const rx = checkFrame.right.x;
      const rz = checkFrame.right.z;
      const sideProbeM = ROAD_HALF_WIDTH_METERS + 2.2;
      suppressLeft =
        suppressLeft ||
        spline.isPointInJunctionFootprint(cx - rx * sideProbeM, cz - rz * sideProbeM, -1.2);
      suppressRight =
        suppressRight ||
        spline.isPointInJunctionFootprint(cx + rx * sideProbeM, cz + rz * sideProbeM, -1.2);
    }

    if (suppressLeft && suppressRight) {
      continue;
    }

    const leftWallSeg =
      wallState.left.active[globalSeg] === 1 || wallState.left.active[globalSeg + 1] === 1;
    const rightWallSeg =
      wallState.right.active[globalSeg] === 1 || wallState.right.active[globalSeg + 1] === 1;
    const leftHasToe =
      wallState.left.active[globalSeg] === 1 &&
      wallState.left.active[globalSeg + 1] === 1 &&
      wallState.left.toeReachM[globalSeg] > 1.2 &&
      wallState.left.toeReachM[globalSeg + 1] > 1.2;
    const rightHasToe =
      wallState.right.active[globalSeg] === 1 &&
      wallState.right.active[globalSeg + 1] === 1 &&
      wallState.right.toeReachM[globalSeg] > 1.2 &&
      wallState.right.toeReachM[globalSeg + 1] > 1.2;

    const segUrbanU = urbanIntensitySampler
      ? urbanIntensitySampler(midDist)
      : defaultCourseUrbanIntensityAtDistance(course, midDist);
    const segMatIdx = segUrbanU >= 0.42 ? 1 : 0;
    if (runMatIdx === -1) {
      runMatIdx = segMatIdx;
      groupStartOut = out;
    } else if (segMatIdx !== runMatIdx) {
      if (out > groupStartOut) {
        groups.push({ start: groupStartOut, count: out - groupStartOut, matIdx: runMatIdx });
      }
      groupStartOut = out;
      runMatIdx = segMatIdx;
    }

    const row0 = localSeg * vertsPerRow;
    const row1 = (localSeg + 1) * vertsPerRow;
    for (let q = 0; q < quadPairs.length; q++) {
      if (q < 3 && suppressLeft) continue;
      if (q >= 3 && suppressRight) continue;
      // When a retaining wall is active, skip the vertical mid-quad behind the wall face;
      // emit the outer quad as a grassy toe-slope skirt whenever toeReachM > 1.2m!
      if (leftWallSeg && (q === 1 || (q === 0 && !leftHasToe))) continue;
      if (rightWallSeg && (q === 4 || (q === 5 && !rightHasToe))) continue;
      const [aOff, bOff] = quadPairs[q];
      const a0 = row0 + aOff;
      const b0 = row0 + bOff;
      const a1 = row1 + aOff;
      const b1 = row1 + bOff;
      maxIndices[out++] = a0;
      maxIndices[out++] = b0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a1;
    }
  }
  if (out > groupStartOut && runMatIdx >= 0) {
    groups.push({ start: groupStartOut, count: out - groupStartOut, matIdx: runMatIdx });
  }
  if (out === 0) return null;

  const positions = new Float32Array(localRows * vertsPerRow * 3);
  const colors = new Float32Array(localRows * vertsPerRow * 3);
  const uvs = new Float32Array(localRows * vertsPerRow * 2);

  // Clamped [0..1] U coordinates across the apron:
  // [0.0 .. 0.11] = ±3.75m..±5.10m dusty gravel shoulder (#9d927e)
  // [0.11 .. 1.0] = ±5.10m..±16.0m earthy grass transition
  const uCoords = [1.0, 0.28, 0.105, 0.0, 0.0, 0.105, 0.28, 1.0];

  // Vertex color profile:
  // - Inner gravel shoulder strip (±3.75m to ±5.10m, k=2,3,4,5): dusty gravel/sand shoulder (#9d927e)
  // - Mid earthy grass transition (±7.0m, k=1,6) and outer skirt (±16.0m, k=0,7)
  const baseRowRGB: ReadonlyArray<readonly [number, number, number]> = [
    [0.84, 0.85, 0.82], // -16.0m outer grass
    [0.95, 0.97, 0.92], // -7.0m mid earthy grass
    [0.98, 0.94, 0.86], // -5.10m outer gravel shoulder edge
    [1.03, 0.98, 0.89], // -3.75m inner gravel shoulder lip (#9d927e harmonized)
    [1.03, 0.98, 0.89], // +3.75m inner gravel shoulder lip (#9d927e harmonized)
    [0.98, 0.94, 0.86], // +5.10m outer gravel shoulder edge
    [0.95, 0.97, 0.92], // +7.0m mid earthy grass
    [0.84, 0.85, 0.82], // +16.0m outer grass
  ];

  // Muddy gutter tint beside narrow cobbles (rich damp earth/mud banks)
  const cobbleInnerRGB: readonly [number, number, number] = [0.48, 0.42, 0.34];
  const cobbleMidRGB: readonly [number, number, number] = [0.76, 0.72, 0.64];

  // Dusty feathered shoulder tint beside dirt/sterrato roads
  const dirtInnerRGB: readonly [number, number, number] = isTuscanyDirt
    ? [1.15, 1.11, 1.01]
    : [1.14, 0.98, 0.79];
  const dirtMidRGB: readonly [number, number, number] = isTuscanyDirt
    ? [1.04, 1.02, 0.97]
    : [1.04, 0.97, 0.88];

  const frame = createRoadFrame3D();
  const profile = createRoadProfileSample3D();

  for (let localRow = 0; localRow < localRows; localRow++) {
    const globalRow = startRow + localRow;
    const distM = dists[globalRow];
    spline.sampleRoadFrame(distM, 0, frame);
    sampleRoadProfileAtDistance(distM, course, profile);
    const vCoord = distM / VERGE_TILE_LENGTH_METERS;

    const innerW = profile.halfWidthM;
    const normalMidSpan = Math.max(0.1, Math.min(VERGE_MID_HALF_WIDTH_METERS, innerW + 3.25) - innerW);

    const leftReach = wallState.left.vergeReachM[globalRow];
    const leftGravelSpan = Math.min(VERGE_GRAVEL_SHOULDER_WIDTH_METERS, leftReach * 0.45);
    const leftMidSpan = Math.min(normalMidSpan, leftReach * 0.72);

    const rightReach = wallState.right.vergeReachM[globalRow];
    const rightGravelSpan = Math.min(VERGE_GRAVEL_SHOULDER_WIDTH_METERS, rightReach * 0.45);
    const rightMidSpan = Math.min(normalMidSpan, rightReach * 0.72);

    const cw = profile.cobbleWeight;
    const dw = profile.dirtWeight;

    const rowOffsets = [
      -(innerW + leftReach),
      -(innerW + leftMidSpan),
      -(innerW + leftGravelSpan),
      -innerW,
      innerW,
      innerW + rightGravelSpan,
      innerW + rightMidSpan,
      innerW + rightReach,
    ];
    const rowDrops = [
      sampleVergeDropForReach(leftReach),
      sampleVergeDropForReach(leftMidSpan),
      sampleVergeDropForReach(leftGravelSpan),
      VERGE_INNER_Y_OFFSET,
      VERGE_INNER_Y_OFFSET,
      sampleVergeDropForReach(rightGravelSpan),
      sampleVergeDropForReach(rightMidSpan),
      sampleVergeDropForReach(rightReach),
    ];

    const leftHasWall = wallState.left.active[globalRow] === 1;
    const rightHasWall = wallState.right.active[globalRow] === 1;
    const leftHasToe = leftHasWall && wallState.left.toeReachM[globalRow] > 1.2 && !Number.isNaN(wallState.left.toeFootY[globalRow]);
    const rightHasToe = rightHasWall && wallState.right.toeReachM[globalRow] > 1.2 && !Number.isNaN(wallState.right.toeFootY[globalRow]);

    const urbanIntensity = urbanIntensitySampler
      ? urbanIntensitySampler(distM)
      : defaultCourseUrbanIntensityAtDistance(course, distM);
    const metroIntensity = metroIntensitySampler
      ? metroIntensitySampler(distM)
      : defaultCourseMetroIntensityAtDistance(course, distM);
    const urbanWeight = Math.max(0, Math.min(1, (urbanIntensity - 0.36) / 0.34));
    const metroWeight = Math.max(0, Math.min(1, (metroIntensity - 0.35) / 0.30));
    const leftUrbanSidewalk = !leftHasWall && urbanWeight > 0.05 && leftReach >= 1.8;
    const rightUrbanSidewalk = !rightHasWall && urbanWeight > 0.05 && rightReach >= 1.8;

    // Raised granite curb (+0.14m) + flat concrete sidewalk deck:
    // Narrower (~2.25m) sidewalks on small-town streets (e.g. Oudenaarde) vs grand ~4.4m Parisian boulevards.
    const targetWalkSpan = 2.25 + 2.15 * metroWeight;
    if (leftUrbanSidewalk) {
      const curbOffset = Math.min(0.26, leftReach * 0.22);
      const walkSpan = Math.min(Math.max(curbOffset + 0.6, targetWalkSpan), leftReach * 0.72);
      const curbRise = ROAD_SURFACE_ELEV_M + 0.14 * urbanWeight;
      rowOffsets[2] = -(innerW + curbOffset);
      rowOffsets[1] = -(innerW + walkSpan);
      rowDrops[3] = ROAD_SURFACE_ELEV_M - 0.015;
      rowDrops[2] = curbRise;
      rowDrops[1] = curbRise;
      rowDrops[0] = Math.min(curbRise - 0.12, sampleVergeDropForReach(leftReach) * (1 - urbanWeight * 0.72));
    }
    if (rightUrbanSidewalk) {
      const curbOffset = Math.min(0.26, rightReach * 0.22);
      const walkSpan = Math.min(Math.max(curbOffset + 0.6, targetWalkSpan), rightReach * 0.72);
      const curbRise = ROAD_SURFACE_ELEV_M + 0.14 * urbanWeight;
      rowOffsets[5] = innerW + curbOffset;
      rowOffsets[6] = innerW + walkSpan;
      rowDrops[4] = ROAD_SURFACE_ELEV_M - 0.015;
      rowDrops[5] = curbRise;
      rowDrops[6] = curbRise;
      rowDrops[7] = Math.min(curbRise - 0.12, sampleVergeDropForReach(rightReach) * (1 - urbanWeight * 0.72));
    }

    // When a retaining wall has a grassy toe-skirt, position k=1/6 tucked inside the wall foot
    // and k=0/7 reaching out to visible Tier 1 terrain / lower shoulder so the <=13m omitted hole is sealed.
    if (leftHasToe) {
      const toeFootY = wallState.left.toeFootY[globalRow];
      const dropToFoot = Math.max(0.5, frame.position.y + 0.55 - toeFootY);
      const batterM = Math.min(dropToFoot * RETAINING_WALL_BATTER_TAN, wallState.left.maxBatterM[globalRow]);
      const wallFootReach =
        RETAINING_WALL_SHOULDER_OFFSET_M + RETAINING_WALL_PARAPET_WIDTH_M + batterM;
      const toeInnerReach = Math.max(0.45, wallFootReach - 0.35);
      const toeOuterReach = Math.max(wallFootReach + 0.65, wallState.left.toeReachM[globalRow]);
      rowOffsets[1] = -(innerW + toeInnerReach);
      rowOffsets[0] = -(innerW + toeOuterReach);
      rowDrops[1] = toeFootY + 0.12 - frame.position.y;
      rowDrops[0] = toeFootY - 0.55 - frame.position.y;
    }
    if (rightHasToe) {
      const toeFootY = wallState.right.toeFootY[globalRow];
      const dropToFoot = Math.max(0.5, frame.position.y + 0.55 - toeFootY);
      const batterM = Math.min(dropToFoot * RETAINING_WALL_BATTER_TAN, wallState.right.maxBatterM[globalRow]);
      const wallFootReach =
        RETAINING_WALL_SHOULDER_OFFSET_M + RETAINING_WALL_PARAPET_WIDTH_M + batterM;
      const toeInnerReach = Math.max(0.45, wallFootReach - 0.35);
      const toeOuterReach = Math.max(wallFootReach + 0.65, wallState.right.toeReachM[globalRow]);
      rowOffsets[6] = innerW + toeInnerReach;
      rowOffsets[7] = innerW + toeOuterReach;
      rowDrops[6] = toeFootY + 0.12 - frame.position.y;
      rowDrops[7] = toeFootY - 0.55 - frame.position.y;
    }

    for (let k = 0; k < vertsPerRow; k++) {
      const vIdx = localRow * vertsPerRow + k;
      const pIdx = vIdx * 3;
      const lat = rowOffsets[k];
      const vx = frame.position.x + frame.right.x * lat;
      const vz = frame.position.z + frame.right.z * lat;
      let vy = frame.position.y + rowDrops[k];

      const isLeft = k < 4;
      const sideState = isLeft ? wallState.left : wallState.right;
      const sideHasWall = isLeft ? leftHasWall : rightHasWall;
      const sideHasToe = isLeft ? leftHasToe : rightHasToe;
      const sideUrban = isLeft ? leftUrbanSidewalk : rightUrbanSidewalk;
      const isOuter = k === 0 || k === 7;
      const isMidVert = k === 1 || k === 6;

      if (sideHasToe && isOuter) {
        // Drape outer edge of wall toe-skirt cleanly into lower switchback shoulder or visible terrain
        const lowerY = sideState.lowerRoadY[globalRow];
        let targetY = vy;
        if (!Number.isNaN(lowerY) && sideState.clearanceM[globalRow] < 36.0) {
          targetY = Math.min(targetY, lowerY - 0.25);
        }
        if (carvedTerrainSampler) {
          const cY = carvedTerrainSampler(vx, vz);
          if (Number.isFinite(cY) && cY < targetY) {
            targetY = Math.min(targetY, cY - 0.65);
          }
        }
        vy = Math.max(frame.position.y - 26.0, targetY);
      } else if (!sideHasWall && (isOuter || (isMidVert && !sideUrban))) {
        // Non-wall embankments:
        // - Wider gentle switchbacks slope cleanly toward lowerRoadY.
        // - Outer edge (k=0,7 at ±16m, nominal -2.0m): on flat ground & uphill cut-banks carvedY ≈ -1.6m > -2.0m
        //   so zero pit is created; whenever visible carved terrain actually drops below vy, tuck -0.65m into it.
        // - Mid edge (k=1,6 at ±7m, inside <=13m hole): follow uncarved mountainside so flat/uphill stays flush.
        const lowerY = sideState.lowerRoadY[globalRow];
        const hasLowerSlope = !Number.isNaN(lowerY) && sideState.clearanceM[globalRow] < 36.0;
        const uncarvedY = uncarvedTerrainSampler ? uncarvedTerrainSampler(vx, vz) : NaN;
        const carvedY = carvedTerrainSampler ? carvedTerrainSampler(vx, vz) : NaN;

        if (hasLowerSlope) {
          if (isOuter) {
            let targetY = Math.min(vy, lowerY - 0.25);
            if (Number.isFinite(carvedY) && carvedY < targetY) {
              targetY = Math.min(targetY, carvedY - 0.65);
            }
            vy = Math.max(frame.position.y - 26.0, targetY);
          } else {
            const slopeTarget = frame.position.y + (lowerY - 0.25 - frame.position.y) * 0.42;
            vy = Math.max(frame.position.y - 12.0, Math.min(vy, slopeTarget));
          }
        } else if (isOuter) {
          if (Number.isFinite(carvedY) && carvedY < vy) {
            vy = Math.max(frame.position.y - 26.0, Math.min(vy, carvedY - 0.65));
          } else if (Number.isFinite(uncarvedY) && uncarvedY < vy - 0.25) {
            vy = Math.max(frame.position.y - 26.0, Math.min(vy, uncarvedY - 0.65));
          }
        } else if (Number.isFinite(uncarvedY) && uncarvedY < vy - 0.25) {
          vy = Math.max(frame.position.y - 12.0, Math.min(vy, uncarvedY - 0.15));
        }
      }

      positions[pIdx] = vx;
      positions[pIdx + 1] = vy;
      positions[pIdx + 2] = vz;

      const isGravelStrip = k >= 2 && k <= 5;
      const isInner = k === 3 || k === 4;
      const isMid = k === 1 || k === 2 || k === 5 || k === 6;

      // Subtle deterministic longitudinal grit variation along the gravel shoulder strip
      const gritJitter = isGravelStrip
        ? 1.0 + (deterministicNoise(globalRow, k, 313) - 0.5) * 0.08
        : 1.0 + (deterministicNoise(globalRow, k, 317) - 0.5) * 0.04;

      const baseRGB = baseRowRGB[k];
      let cr = baseRGB[0] * gritJitter;
      let cg = baseRGB[1] * gritJitter;
      let cb = baseRGB[2] * gritJitter;

      if (cw > 0.001 && !sideUrban) {
        const tRGB = isInner ? cobbleInnerRGB : isMid ? cobbleMidRGB : null;
        if (tRGB) {
          cr = cr * (1 - cw) + tRGB[0] * gritJitter * cw;
          cg = cg * (1 - cw) + tRGB[1] * gritJitter * cw;
          cb = cb * (1 - cw) + tRGB[2] * gritJitter * cw;
        }
      }
      if (dw > 0.001 && !sideUrban) {
        const dRGB = isInner ? dirtInnerRGB : isMid ? dirtMidRGB : null;
        if (dRGB) {
          cr = cr * (1 - dw) + dRGB[0] * gritJitter * dw;
          cg = cg * (1 - dw) + dRGB[1] * gritJitter * dw;
          cb = cb * (1 - dw) + dRGB[2] * gritJitter * dw;
        }
      }

      if (sideUrban) {
        // Warm Parisian limestone / concrete sidewalk tones harmonized with createUrbanSidewalkTexture
        const urbanR = isInner ? 0.78 : k === 2 || k === 5 ? 1.02 : isMidVert ? 0.98 : 0.88;
        const urbanG = isInner ? 0.80 : k === 2 || k === 5 ? 1.02 : isMidVert ? 0.97 : 0.88;
        const urbanB = isInner ? 0.82 : k === 2 || k === 5 ? 1.01 : isMidVert ? 0.95 : 0.87;
        cr = cr * (1 - urbanWeight) + urbanR * gritJitter * urbanWeight;
        cg = cg * (1 - urbanWeight) + urbanG * gritJitter * urbanWeight;
        cb = cb * (1 - urbanWeight) + urbanB * gritJitter * urbanWeight;
      }

      colors[pIdx] = cr;
      colors[pIdx + 1] = cg;
      colors[pIdx + 2] = cb;

      const uvIdx = vIdx * 2;
      uvs[uvIdx] = uCoords[k];
      uvs[uvIdx + 1] = vCoord;
    }
  }

  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  for (let g = 0; g < groups.length; g++) {
    geom.addGroup(groups[g].start, groups[g].count, groups[g].matIdx);
  }
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds chunked battered alpine stone/concrete retaining walls with crisp top parapet curbs
 * and closed vertical end-caps along every stacked switchback and steep cliffside drop-off.
 * Uses world-meter UVs (`u = distM * 0.25`, `v = worldY * 0.35`), vertical AO vertex colors,
 * and strictly verified outward-facing `FrontSide` normals on both left and right sides.
 */
function buildRetainingWallChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  dists: Float64Array,
  wallState: RetainingWallRowState,
  startRow: number,
  endRow: number
): THREE.BufferGeometry | null {
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const posOut: number[] = [];
  const colOut: number[] = [];
  const uvOut: number[] = [];
  const idxOut: number[] = [];

  const frame = createRoadFrame3D();
  const profile = createRoadProfileSample3D();

  const pushVert = (
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    u: number,
    v: number
  ): number => {
    const idx = posOut.length / 3;
    posOut.push(x, y, z);
    colOut.push(r, g, b);
    uvOut.push(u, v);
    return idx;
  };

  // Helper emitting a triangle strictly oriented toward expected outward normal (nx, ny, nz)
  const pushOrientedTri = (
    a: number,
    b: number,
    c: number,
    enx: number,
    eny: number,
    enz: number
  ): void => {
    const ax = posOut[a * 3];
    const ay = posOut[a * 3 + 1];
    const az = posOut[a * 3 + 2];
    const abx = posOut[b * 3] - ax;
    const aby = posOut[b * 3 + 1] - ay;
    const abz = posOut[b * 3 + 2] - az;
    const acx = posOut[c * 3] - ax;
    const acy = posOut[c * 3 + 1] - ay;
    const acz = posOut[c * 3 + 2] - az;
    const cx = aby * acz - abz * acy;
    const cy = abz * acx - abx * acz;
    const cz = abx * acy - aby * acx;
    if (cx * enx + cy * eny + cz * enz >= 0) {
      idxOut.push(a, b, c);
    } else {
      idxOut.push(a, c, b);
    }
  };

  // Vertical AO vertex-color tints (dark weathered stone base -> warm sunlit stone parapet cap)
  const colBaseR = 0.62;
  const colBaseG = 0.60;
  const colBaseB = 0.57;
  const colMidR = 0.90;
  const colMidG = 0.89;
  const colMidB = 0.86;
  const colCapR = 1.02;
  const colCapG = 1.00;
  const colCapB = 0.96;
  const colInnerR = 0.84;
  const colInnerG = 0.83;
  const colInnerB = 0.80;

  const uScale = 0.25;
  const vScale = 0.35;
  const parapetTaperM = 6.0;

  interface WallCrossSection {
    distM: number;
    tanX: number;
    tanY: number;
    tanZ: number;
    p0x: number;
    p0y: number;
    p0z: number;
    p1x: number;
    p1y: number;
    p1z: number;
    p2x: number;
    p2y: number;
    p2z: number;
    p3x: number;
    p3y: number;
    p3z: number;
    p4x: number;
    p4y: number;
    p4z: number;
    ibx: number;
    iby: number;
    ibz: number;
  }

  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const side: -1 | 1 = sIdx === 0 ? -1 : 1;
    const sideState = side < 0 ? wallState.left : wallState.right;

    let row = startRow;
    while (row < endRow) {
      if (sideState.active[row] !== 1) {
        row++;
        continue;
      }

      // Find contiguous active span [spanStart .. spanEnd] within this chunk
      const spanStart = row;
      let spanEnd = row;
      while (spanEnd + 1 <= endRow && sideState.active[spanEnd + 1] === 1) {
        spanEnd++;
      }
      row = spanEnd + 1;
      if (spanEnd <= spanStart) continue;

      // Check whether span continues across chunk boundaries so parapet doesn't dip mid-wall at 1.6km chunk seams
      let fullStartRow = spanStart;
      while (fullStartRow > 0 && sideState.active[fullStartRow - 1] === 1 && dists[spanStart] - dists[fullStartRow - 1] <= parapetTaperM + 1.0) {
        fullStartRow--;
      }
      let fullEndRow = spanEnd;
      while (fullEndRow < dists.length - 1 && sideState.active[fullEndRow + 1] === 1 && dists[fullEndRow + 1] - dists[spanEnd] <= parapetTaperM + 1.0) {
        fullEndRow++;
      }
      const fullStartD = dists[fullStartRow];
      const fullEndD = dists[fullEndRow];
      const closeStartCap = spanStart === fullStartRow;
      const closeEndCap = spanEnd === fullEndRow;

      const spanLen = spanEnd - spanStart + 1;
      const sections: WallCrossSection[] = new Array(spanLen);

      for (let i = 0; i < spanLen; i++) {
        const gRow = spanStart + i;
        const d = dists[gRow];
        spline.sampleRoadFrame(d, 0, frame);
        sampleRoadProfileAtDistance(d, course, profile);

        const rx = frame.right.x;
        const rz = frame.right.z;
        const cx = frame.position.x;
        const cy = frame.position.y;
        const cz = frame.position.z;

        const shoulderW = profile.halfWidthM + RETAINING_WALL_SHOULDER_OFFSET_M; // 3.95m on standard tarmac
        const outerTopW = shoulderW + RETAINING_WALL_PARAPET_WIDTH_M; // 4.33m
        const shoulderY = cy + 0.02;
        const bottomY = Math.min(shoulderY - 0.6, sideState.bottomY[gRow]);
        const wallDrop = Math.max(0.6, shoulderY - bottomY);
        const batterOutM = Math.min(wallDrop * RETAINING_WALL_BATTER_TAN, sideState.maxBatterM[gRow]);
        const baseOuterW = outerTopW + batterOutM;

        // Smoothly taper parapet height down to ground level over the first & last 6m of the full span
        const tStart = smoothstep01((d - fullStartD) / parapetTaperM);
        const tEnd = smoothstep01((fullEndD - d) / parapetTaperM);
        const taperT = tStart * tEnd;
        const maxParapetH =
          sideState.isSwitchback[gRow] === 1
            ? RETAINING_WALL_PARAPET_HEIGHT_M
            : RETAINING_WALL_CLIFF_PARAPET_HEIGHT_M;
        const parapetH = maxParapetH * taperT;

        const innerLat = side * shoulderW;
        const outerTopLat = side * outerTopW;
        const baseLat = side * baseOuterW;

        sections[i] = {
          distM: d,
          tanX: frame.tangent.x,
          tanY: frame.tangent.y,
          tanZ: frame.tangent.z,
          p0x: cx + rx * innerLat,
          p0y: cy - 0.12,
          p0z: cz + rz * innerLat,
          p1x: cx + rx * innerLat,
          p1y: shoulderY + parapetH,
          p1z: cz + rz * innerLat,
          p2x: cx + rx * outerTopLat,
          p2y: shoulderY + parapetH,
          p2z: cz + rz * outerTopLat,
          p3x: cx + rx * outerTopLat,
          p3y: shoulderY,
          p3z: cz + rz * outerTopLat,
          p4x: cx + rx * baseLat,
          p4y: bottomY,
          p4z: cz + rz * baseLat,
          ibx: cx + rx * innerLat,
          iby: bottomY,
          ibz: cz + rz * innerLat,
        };
      }

      // Emit 4 separate-normal quad strips so 90° parapet corners stay razor crisp:
      // Strip 0: P0 -> P1 (inner parapet face, facing road)
      // Strip 1: P1 -> P2 (parapet top cap, facing +Y)
      // Strip 2: P2 -> P3 (outer parapet face, facing valley)
      // Strip 3: P3 -> P4 (battered retaining wall face, facing valley & slightly up)
      const emitStrip = (
        getA: (s: WallCrossSection) => [number, number, number, number, number, number, number],
        getB: (s: WallCrossSection) => [number, number, number, number, number, number, number]
      ): void => {
        const baseV = posOut.length / 3;
        for (let i = 0; i < spanLen; i++) {
          const s = sections[i];
          const u = s.distM * uScale;
          const a = getA(s);
          const b = getB(s);
          pushVert(a[0], a[1], a[2], a[3], a[4], a[5], u, a[6]);
          pushVert(b[0], b[1], b[2], b[3], b[4], b[5], u, b[6]);
        }
        for (let i = 0; i < spanLen - 1; i++) {
          const a0 = baseV + i * 2;
          const b0 = a0 + 1;
          const a1 = a0 + 2;
          const b1 = a0 + 3;
          if (side > 0) {
            // Verified FrontSide CCW for right side (+1): E_prof x E_fwd points strictly outward
            idxOut.push(a0, b0, b1, a0, b1, a1);
          } else {
            // Verified FrontSide CCW for left side (-1): E_fwd x E_prof points strictly outward
            idxOut.push(a0, b1, b0, a0, a1, b1);
          }
        }
      };

      emitStrip(
        (s) => [s.p0x, s.p0y, s.p0z, colInnerR, colInnerG, colInnerB, s.p0y * vScale],
        (s) => [s.p1x, s.p1y, s.p1z, colCapR, colCapG, colCapB, s.p1y * vScale]
      );
      emitStrip(
        (s) => [s.p1x, s.p1y, s.p1z, colCapR, colCapG, colCapB, 0],
        (s) => [s.p2x, s.p2y, s.p2z, colCapR, colCapG, colCapB, RETAINING_WALL_PARAPET_WIDTH_M * vScale]
      );
      emitStrip(
        (s) => [s.p2x, s.p2y, s.p2z, colCapR, colCapG, colCapB, s.p2y * vScale],
        (s) => [s.p3x, s.p3y, s.p3z, colMidR, colMidG, colMidB, s.p3y * vScale]
      );
      emitStrip(
        (s) => [s.p3x, s.p3y, s.p3z, colMidR, colMidG, colMidB, s.p3y * vScale],
        (s) => [s.p4x, s.p4y, s.p4z, colBaseR, colBaseG, colBaseB, s.p4y * vScale]
      );

      // Closed vertical end-caps (solid polygon sealing front & back ends of every wall span)
      const emitEndCap = (s: WallCrossSection, normalSign: -1 | 1): void => {
        const nx = s.tanX * normalSign;
        const ny = s.tanY * normalSign;
        const nz = s.tanZ * normalSign;
        const uInner = 0;
        const uOuter = RETAINING_WALL_PARAPET_WIDTH_M * uScale;
        const uBase = Math.hypot(s.p4x - s.ibx, s.p4z - s.ibz) * uScale;

        const vIB = pushVert(s.ibx, s.iby, s.ibz, colBaseR, colBaseG, colBaseB, uInner, s.iby * vScale);
        const vP1 = pushVert(s.p1x, s.p1y, s.p1z, colCapR, colCapG, colCapB, uInner, s.p1y * vScale);
        const vP2 = pushVert(s.p2x, s.p2y, s.p2z, colCapR, colCapG, colCapB, uOuter, s.p2y * vScale);
        const vP3 = pushVert(s.p3x, s.p3y, s.p3z, colMidR, colMidG, colMidB, uOuter, s.p3y * vScale);
        const vP4 = pushVert(s.p4x, s.p4y, s.p4z, colBaseR, colBaseG, colBaseB, uBase, s.p4y * vScale);

        pushOrientedTri(vIB, vP4, vP3, nx, ny, nz);
        pushOrientedTri(vIB, vP3, vP2, nx, ny, nz);
        pushOrientedTri(vIB, vP2, vP1, nx, ny, nz);
      };

      if (closeStartCap) {
        emitEndCap(sections[0], -1);
      }
      if (closeEndCap) {
        emitEndCap(sections[spanLen - 1], 1);
      }
    }
  }

  if (idxOut.length === 0) return null;

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(posOut, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvOut, 2));
  geom.setIndex(idxOut);
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

function collectCourseArchSpecs(course: CourseRoute, spline: CourseSpline3D): ArchSpec[] {
  const specs: ArchSpec[] = [];
  const totalM = Math.max(100, (course.totalDistanceKm || 10) * 1000);
  const finishSublabel =
    course.finishFeature || course.finishLocation || `${course.totalDistanceKm.toFixed(1)} KM`;

  // 1. Start / KM 0 Arch (or Shared Start/Finish Gantry on Closed Loops)
  if (spline.isStartFinishShared) {
    specs.push({
      kind: 'start',
      distM: 0,
      label: 'START / FINISH',
      sublabel: course.startLocation || course.name,
      isSharedStartFinish: true,
      finishSublabel,
      totalDistM: totalM,
    });
  } else {
    specs.push({
      kind: 'start',
      distM: 0,
      label: 'KM 0',
      sublabel: course.startLocation || course.name,
    });
  }

  // 2. Intermediate KOM & Sprint arches from course data
  const banners: CourseBanner[] = resolveRouteBanners(course);
  for (const banner of banners) {
    const distM = banner.distanceKm * 1000;
    if (distM <= 30 || distM >= totalM - 30) continue;
    if (banner.type === 'kom') {
      const catLabel = banner.category ? banner.category.toUpperCase() : 'KOM';
      specs.push({
        kind: 'kom',
        distM,
        label: `KOM • ${catLabel}`,
        sublabel: banner.name,
      });
    } else {
      specs.push({
        kind: 'sprint',
        distM,
        label: 'SPRINT',
        sublabel: banner.name,
      });
    }
  }

  // 3. 1 KM Flamme Rouge Arch (when stage is >= 2.5 km and clear of other arches;
  //    on circuits, gated to the final lap so early laps stay clean)
  const flammeDistM = totalM - 1000;
  if (totalM >= 2500 && flammeDistM > 300) {
    const conflictsWithBanner = specs.some((s) => Math.abs(s.distM - flammeDistM) < 140);
    if (!conflictsWithBanner) {
      specs.push({
        kind: 'flamme-rouge',
        distM: flammeDistM,
        label: '1 KM',
        sublabel: 'FLAMME ROUGE',
        finalLapOnly: spline.hasWrappedLeadOut,
      });
    }
  }

  // 4. Separate Finish Arch ONLY when Start and Finish are not the same shared closed-loop line
  if (!spline.isStartFinishShared) {
    specs.push({
      kind: 'finish',
      distM: totalM,
      label: 'FINISH',
      sublabel: finishSublabel,
    });
  }

  specs.sort((a, b) => a.distM - b.distM);
  return specs;
}

function buildOverheadArchGroup(
  spec: ArchSpec,
  spline: CourseSpline3D,
  course: CourseRoute,
  sharedPillarGeom: THREE.BoxGeometry,
  sharedCapGeom: THREE.BoxGeometry,
  sharedBannerGeom: THREE.BoxGeometry,
  sharedLineGeom: THREE.PlaneGeometry,
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[],
  outMarkers: ArchMarker3D[],
  outSharedControllers: SharedStartFinishController[]
): THREE.Group {
  const group = new THREE.Group();
  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(spec.distM, 0, frame);
  const archProfile = sampleRoadProfileAtDistance(spec.distM, course);

  // Build plumb vertical basis aligned strictly perpendicular to road spline:
  // X = frame.right (horizontal across road), Y = worldUp (0,1,0), Z = -horizForward
  const xAxis = new THREE.Vector3(frame.right.x, 0, frame.right.z).normalize();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();

  const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  const gantry = new THREE.Group();
  const gantryY = frame.position.y + ROAD_SURFACE_ELEV_M;
  gantry.position.set(frame.position.x, gantryY, frame.position.z);
  gantry.quaternion.setFromRotationMatrix(basis);

  const marker: ArchMarker3D = {
    kind: spec.kind,
    distM: spec.distM,
    label: spec.label,
    sublabel: spec.sublabel,
    worldX: frame.position.x,
    worldY: gantryY + 6.7,
    worldZ: frame.position.z,
  };
  outMarkers.push(marker);

  const pillarColor =
    spec.kind === 'finish'
      ? 0xe2e8f0
      : spec.kind === 'flamme-rouge'
      ? 0xb91c1c
      : spec.kind === 'kom'
      ? 0xdc2626
      : spec.kind === 'sprint'
      ? 0x10b981
      : 0x2563eb;
  const accentColor =
    spec.kind === 'finish'
      ? 0xfacc15
      : spec.kind === 'flamme-rouge'
      ? 0xf8fafc
      : spec.kind === 'kom'
      ? 0xf8fafc
      : spec.kind === 'sprint'
      ? 0xfacc15
      : 0xf5c430;

  const pillarMat = new THREE.MeshLambertMaterial({ color: pillarColor, fog: true });
  const capMat = new THREE.MeshLambertMaterial({ color: accentColor, fog: true });
  materialsToDispose.push(pillarMat, capMat);

  const pillarHalfSpan = ROAD_HALF_WIDTH_METERS + 0.72; // 4.47m outside tarmac edges
  const leftPillar = new THREE.Mesh(sharedPillarGeom, pillarMat);
  leftPillar.position.set(-pillarHalfSpan, 2.3, 0);
  gantry.add(leftPillar);

  const rightPillar = new THREE.Mesh(sharedPillarGeom, pillarMat);
  rightPillar.position.set(pillarHalfSpan, 2.3, 0);
  gantry.add(rightPillar);

  const leftCap = new THREE.Mesh(sharedCapGeom, capMat);
  leftCap.position.set(-pillarHalfSpan, 6.22, 0);
  gantry.add(leftCap);

  const rightCap = new THREE.Mesh(sharedCapGeom, capMat);
  rightCap.position.set(pillarHalfSpan, 6.22, 0);
  gantry.add(rightCap);

  const bannerTex = createArchBannerTexture(spec);
  texturesToDispose.push(bannerTex);

  const sideBannerMat = new THREE.MeshLambertMaterial({ color: pillarColor, fog: true });
  const faceBannerMat = new THREE.MeshLambertMaterial({
    map: bannerTex,
    emissive: new THREE.Color(0x2a2a2a),
    fog: true,
  });
  materialsToDispose.push(sideBannerMat, faceBannerMat);

  const startBannerMats: THREE.Material[] = [
    sideBannerMat,
    sideBannerMat,
    sideBannerMat,
    sideBannerMat,
    faceBannerMat,
    faceBannerMat,
  ];

  // BoxGeometry material order: +X, -X, +Y, -Y, +Z (facing oncoming riders), -Z (rear)
  const bannerBoard = new THREE.Mesh(sharedBannerGeom, startBannerMats);
  bannerBoard.position.set(0, 5.25, 0);
  gantry.add(bannerBoard);
  group.add(gantry);

  // Road painted timing strip lying strictly flush along the road plane (right, up, -tangent)
  const roadTex = createRoadStripTexture(spec.kind);
  texturesToDispose.push(roadTex);
  const roadStripMat = new THREE.MeshLambertMaterial({
    map: roadTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    fog: true,
  });
  materialsToDispose.push(roadStripMat);

  const rRight = new THREE.Vector3(frame.right.x, frame.right.y, frame.right.z).normalize();
  const rUp = new THREE.Vector3(frame.up.x, frame.up.y, frame.up.z).normalize();
  const rBack = new THREE.Vector3(-frame.tangent.x, -frame.tangent.y, -frame.tangent.z).normalize();
  const roadBasis = new THREE.Matrix4().makeBasis(rRight, rUp, rBack);

  const stripMesh = new THREE.Mesh(sharedLineGeom, roadStripMat);
  const widthScale = Math.max(0.55, Math.min(1.0, (archProfile.halfWidthM * 2 - 0.15) / (ROAD_WIDTH_METERS - 0.15)));
  const stripLift = 0.03 + archProfile.crownHeightM;
  stripMesh.position.set(
    frame.position.x + frame.up.x * stripLift,
    frame.position.y + ROAD_SURFACE_ELEV_M + frame.up.y * stripLift,
    frame.position.z + frame.up.z * stripLift
  );
  // PlaneGeometry lies in XY facing +Z; rotate -90 deg around X in local road space so it lies in XZ facing +Y (road up)
  const localLayFlat = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  roadBasis.multiply(localLayFlat);
  stripMesh.quaternion.setFromRotationMatrix(roadBasis);
  stripMesh.scale.set(widthScale, 1, 1);
  group.add(stripMesh);

  // On closed loops, pre-build Finish-mode banner & checkered strip materials so the single shared
  // Start/Finish gantry transitions cleanly to FINISH styling on the final lap with zero overlapping meshes.
  if (spec.isSharedStartFinish) {
    const finishSpec: ArchSpec = {
      kind: 'finish',
      distM: spec.totalDistM ?? spline.totalDistanceM,
      label: 'FINISH',
      sublabel: spec.finishSublabel,
    };
    const finishBannerTex = createArchBannerTexture(finishSpec);
    const finishStripTex = createRoadStripTexture('finish');
    texturesToDispose.push(finishBannerTex, finishStripTex);

    const finishSideMat = new THREE.MeshLambertMaterial({ color: 0xe2e8f0, fog: true });
    const finishFaceMat = new THREE.MeshLambertMaterial({
      map: finishBannerTex,
      emissive: new THREE.Color(0x2a2a2a),
      fog: true,
    });
    const finishStripMat = new THREE.MeshLambertMaterial({
      map: finishStripTex,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
      fog: true,
    });
    materialsToDispose.push(finishSideMat, finishFaceMat, finishStripMat);

    outSharedControllers.push({
      bannerBoard,
      stripMesh,
      pillarMat,
      capMat,
      startBannerMats,
      finishBannerMats: [
        finishSideMat,
        finishSideMat,
        finishSideMat,
        finishSideMat,
        finishFaceMat,
        finishFaceMat,
      ],
      startStripMat: roadStripMat,
      finishStripMat,
      marker,
      startLabel: spec.label,
      startSublabel: spec.sublabel,
      finishSublabel: spec.finishSublabel,
      totalDistM: spec.totalDistM ?? spline.totalDistanceM,
      switchDistM: Math.max(120, spline.finalLapStartDistM),
      isFinishMode: false,
    });
  }

  void geometriesToDispose; // shared geometries disposed once by parent
  return group;
}

/**
 * Builds one single batched BufferGeometry (1 draw call total) of sparse road-surface climb chalk decals
 * (`ALLEZ!`, `VAMOS!`, `KOM ▲`) painted flush onto climbing tarmac stretches.
 */
function buildClimbChalkMesh(
  spline: CourseSpline3D,
  course: CourseRoute,
  archSpecs: ArchSpec[],
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[]
): THREE.Mesh | null {
  const totalM = spline.totalDistanceM;
  if (totalM < 600) return null;

  const placements: Array<{ distM: number; row: number }> = [];
  const frame = createRoadFrame3D();
  const isClearOfArches = (d: number) => archSpecs.every((a) => Math.abs(a.distM - d) > 55);
  const isTarmacAt = (d: number) => resolveSurfaceIndex(d, course) === 0;

  // Add a crisp KOM chalk callout 180m before each KOM arch and ALLEZ! 220m before Finish
  for (let i = 0; i < archSpecs.length; i++) {
    const a = archSpecs[i];
    if (a.kind === 'kom' && a.distM > 260) {
      const d = a.distM - 180;
      if (isClearOfArches(d) && isTarmacAt(d)) {
        placements.push({ distM: d, row: 3 }); // KOM ▲
      }
    } else if (a.kind === 'finish' && a.distM > 320) {
      const d = a.distM - 220;
      if (isClearOfArches(d) && isTarmacAt(d)) {
        placements.push({ distM: d, row: 2 }); // ALLEZ! ALLEZ!
      }
    }
  }

  // Sparse climb chalk every ~380m on steep climbing tarmac (>= 4.5% grade), capped to 40 decals
  for (let d = 320; d < totalM - 260 && placements.length < 40; d += 380) {
    if (!isClearOfArches(d) || !isTarmacAt(d)) continue;
    if (placements.some((p) => Math.abs(p.distM - d) < 160)) continue;
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.grade >= 0.045) {
      const row = Math.floor(deterministicNoise(Math.round(d), 17, 613) * 3); // 0..2
      placements.push({ distM: d, row });
    }
  }

  if (placements.length === 0) return null;

  const decalHalfW = 2.4;
  const decalHalfL = 0.72;
  const vertCount = placements.length * 4;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = new Uint32Array(placements.length * 6);

  for (let i = 0; i < placements.length; i++) {
    const { distM, row } = placements[i];
    spline.sampleRoadFrame(distM, 0, frame);
    const cx = frame.position.x + frame.up.x * 0.028;
    const cy = frame.position.y + ROAD_SURFACE_ELEV_M + frame.up.y * 0.028;
    const cz = frame.position.z + frame.up.z * 0.028;

    const rx = frame.right.x * decalHalfW;
    const ry = frame.right.y * decalHalfW;
    const rz = frame.right.z * decalHalfW;
    const tx = frame.tangent.x * decalHalfL;
    const ty = frame.tangent.y * decalHalfL;
    const tz = frame.tangent.z * decalHalfL;

    // 4 corners oriented so oncoming riders read chalk right-side-up along +tangent
    const baseV = i * 4;
    const p = baseV * 3;
    // v0: back-left, v1: back-right, v2: front-right, v3: front-left
    positions[p] = cx - rx - tx;
    positions[p + 1] = cy - ry - ty;
    positions[p + 2] = cz - rz - tz;

    positions[p + 3] = cx + rx - tx;
    positions[p + 4] = cy + ry - ty;
    positions[p + 5] = cz + rz - tz;

    positions[p + 6] = cx + rx + tx;
    positions[p + 7] = cy + ry + ty;
    positions[p + 8] = cz + rz + tz;

    positions[p + 9] = cx - rx + tx;
    positions[p + 10] = cy - ry + ty;
    positions[p + 11] = cz - rz + tz;

    // Atlas row r (0 = top row -> v in [0.75..1.0] with CanvasTexture flipY = true)
    const vTop = 1 - row * 0.25;
    const vBot = vTop - 0.25;
    const uv = baseV * 2;
    uvs[uv] = 0;
    uvs[uv + 1] = vBot;
    uvs[uv + 2] = 1;
    uvs[uv + 3] = vBot;
    uvs[uv + 4] = 1;
    uvs[uv + 5] = vTop;
    uvs[uv + 6] = 0;
    uvs[uv + 7] = vTop;

    const idx = i * 6;
    indices[idx] = baseV;
    indices[idx + 1] = baseV + 1;
    indices[idx + 2] = baseV + 2;
    indices[idx + 3] = baseV;
    indices[idx + 4] = baseV + 2;
    indices[idx + 5] = baseV + 3;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.computeBoundingSphere();
  geometriesToDispose.push(geom);

  const chalkTex = createRoadChalkAtlasTexture();
  texturesToDispose.push(chalkTex);

  const chalkMat = new THREE.MeshBasicMaterial({
    map: chalkTex,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    fog: true,
  });
  materialsToDispose.push(chalkMat);

  const mesh = new THREE.Mesh(geom, chalkMat);
  mesh.name = 'road-climb-chalk-decals';
  mesh.frustumCulled = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

/**
 * Builds circular paved turnaround pads (`radius = radiusM + 4.5m`) flush with the road
 * surface for each 180° turnaround bulb on the course.
 */
interface DistanceCullEntry {
  obj: THREE.Object3D;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  minActiveRiderDistM?: number;
}

interface RoadChunkCullEntry {
  chunkIndex: number;
  ribbonMesh: THREE.Mesh | null;
  vergeMesh: THREE.Mesh | null;
  wallMesh: THREE.Mesh | null;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
}

function buildTurnaroundPadsGroup(
  spline: CourseSpline3D,
  course: CourseRoute,
  tarmacTex: THREE.Texture,
  cobblesTex: THREE.Texture,
  sterratoTex: THREE.Texture,
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  outPadCullEntries: DistanceCullEntry[]
): THREE.Group | null {
  if (spline.turnaroundBulbs.length === 0) return null;

  const group = new THREE.Group();
  group.name = 'road-turnaround-pads';

  const padTarmacMat = new THREE.MeshLambertMaterial({
    map: tarmacTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    fog: true,
  });
  const padCobblesMat = new THREE.MeshLambertMaterial({
    map: cobblesTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    fog: true,
  });
  const padSterratoMat = new THREE.MeshLambertMaterial({
    map: sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    fog: true,
  });
  materialsToDispose.push(padTarmacMat, padCobblesMat, padSterratoMat);
  const padMats = [padTarmacMat, padCobblesMat, padSterratoMat];

  const frame = createRoadFrame3D();
  for (let i = 0; i < spline.turnaroundBulbs.length; i++) {
    const bulb = spline.turnaroundBulbs[i];
    const padRadius = bulb.radiusM + 4.5;
    const segments = 32;

    const discGeom = new THREE.CircleGeometry(padRadius, segments);
    discGeom.rotateX(-Math.PI / 2);

    // Map UVs into the unstriped asphalt interior band [0.15 .. 0.41] so road edge/center stripes
    // from the ribbon texture do not cut across the circular turnaround pad.
    const posAttr = discGeom.getAttribute('position') as THREE.BufferAttribute;
    const uvAttr = discGeom.getAttribute('uv') as THREE.BufferAttribute;
    for (let v = 0; v < posAttr.count; v++) {
      const lx = posAttr.getX(v);
      const lz = posAttr.getZ(v);
      const uNorm = 0.5 + (lx / (padRadius * 2)) * 0.95;
      const uMapped = 0.15 + Math.max(0, Math.min(1, uNorm)) * 0.26;
      const vMapped = lz / ROAD_TILE_LENGTH_METERS;
      uvAttr.setXY(v, uMapped, vMapped);
    }
    uvAttr.needsUpdate = true;
    discGeom.computeVertexNormals();
    discGeom.computeBoundingSphere();
    geometriesToDispose.push(discGeom);

    spline.sampleRoadFrame(bulb.distM, 0, frame);
    const surfIdx = resolveSurfaceIndex(bulb.distM, course);
    const padMesh = new THREE.Mesh(discGeom, padMats[surfIdx] ?? padTarmacMat);
    padMesh.name = `road-turnaround-pad-${i}`;
    const padY = bulb.y + ROAD_SURFACE_ELEV_M - 0.004;
    padMesh.position.set(bulb.x, padY, bulb.z);

    // Align disc normal with the local road surface normal at the turnaround
    const roadUp = new THREE.Vector3(frame.up.x, frame.up.y, frame.up.z).normalize();
    padMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), roadUp);
    padMesh.frustumCulled = true;
    padMesh.matrixAutoUpdate = false;
    padMesh.updateMatrix();
    group.add(padMesh);

    outPadCullEntries.push({
      obj: padMesh,
      centerX: bulb.x,
      centerY: padY,
      centerZ: bulb.z,
      radius: padRadius,
    });
  }

  return group;
}

/**
 * Builds the chunked extruded 3D road ribbon (~1.6km chunks), verge/embankment apron chunks,
 * overhead course arches, sparse climb road chalk decals, and biome-colored base ground plane.
 */
export function buildCourseRoadMeshes(
  spline: CourseSpline3D,
  course: CourseRoute,
  themeOverride?: RouteTheme,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number
): BuiltCourseMeshes {
  const root = new THREE.Group();
  root.name = `course-road-${course.id}`;

  const scenery = resolveCourseSceneryConfig(course, themeOverride ?? course.theme);
  const biomeId = scenery.preset.id;
  const landColorHex = scenery.preset.landColor || '#4d7c4a';

  const geometries: THREE.BufferGeometry[] = [];
  const dynamicVergeAndWallGeometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const archMarkers: ArchMarker3D[] = [];
  const roadChunks: RoadChunkCullEntry[] = [];
  const extraCullEntries: DistanceCullEntry[] = [];

  // 1. Road Surface Textures & Materials (Tarmac, Cobbles, Biome-Adapted Sterrato)
  const tarmacTex = createTarmacTexture();
  const cobblesTex = createCobblesTexture();
  const sterratoTex = createSterratoTexture(biomeId);
  textures.push(tarmacTex, cobblesTex, sterratoTex);

  const tarmacMat = new THREE.MeshLambertMaterial({
    map: tarmacTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    fog: true,
  });
  const cobblesMat = new THREE.MeshLambertMaterial({
    map: cobblesTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    fog: true,
  });
  const sterratoMat = new THREE.MeshLambertMaterial({
    map: sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    fog: true,
  });
  materials.push(tarmacMat, cobblesMat, sterratoMat);
  const roadSurfaceMaterials = [tarmacMat, cobblesMat, sterratoMat];

  // 2. Dynamic-Edge Grassy/Muddy/Dusty Verge Apron Material
  const climateEst = getImmediateRouteClimateProfile(course, themeOverride ?? course.theme);
  const isAridShoulder = climateEst.meanAridityIndex < 16 || biomeId === 'arid' || biomeId === 'desert';
  const vergeTex = createVergeTexture(landColorHex, isAridShoulder);
  textures.push(vergeTex);
  const vergeMat = new THREE.MeshLambertMaterial({
    map: vergeTex,
    vertexColors: true,
    fog: true,
  });
  materials.push(vergeMat);

  // 2A-urban. Crisp Concrete/Limestone Sidewalk & Granite Curb Material
  const sidewalkTex = createUrbanSidewalkTexture();
  textures.push(sidewalkTex);
  const sidewalkMat = new THREE.MeshLambertMaterial({
    map: sidewalkTex,
    vertexColors: true,
    fog: true,
  });
  materials.push(sidewalkMat);
  const vergeMaterials: THREE.Material[] = [vergeMat, sidewalkMat];

  // 2B. Weathered Alpine Stone/Concrete Retaining Wall Material (fog: true, FrontSide)
  const wallTex = createRetainingWallTexture();
  textures.push(wallTex);
  const wallMat = new THREE.MeshLambertMaterial({
    map: wallTex,
    vertexColors: true,
    side: THREE.FrontSide,
    fog: true,
  });
  materials.push(wallMat);

  // Split road ribbon, clipped verge apron, and retaining walls into ~1.6km frustum- & distance-culled chunks
  const roadDists = collectAdaptiveRoadDistances(spline, course);
  const chunkRanges = partitionRoadChunkRanges(roadDists, ROAD_CHUNK_LENGTH_M);
  const isTuscanyDirt = biomeId === 'tuscany';
  let wallState = computeRetainingWallRowState(
    spline,
    course,
    roadDists,
    carvedTerrainSampler,
    uncarvedTerrainSampler
  );

  const ribbonChunksGroup = new THREE.Group();
  ribbonChunksGroup.name = 'road-ribbon';
  ribbonChunksGroup.matrixAutoUpdate = false;
  ribbonChunksGroup.updateMatrix();

  const vergeChunksGroup = new THREE.Group();
  vergeChunksGroup.name = 'road-verge-apron';
  vergeChunksGroup.matrixAutoUpdate = false;
  vergeChunksGroup.updateMatrix();

  const wallChunksGroup = new THREE.Group();
  wallChunksGroup.name = 'road-retaining-walls';
  wallChunksGroup.matrixAutoUpdate = false;
  wallChunksGroup.updateMatrix();

  let retainingWallChunkCount = 0;

  for (let c = 0; c < chunkRanges.length; c++) {
    const [startRow, endRow] = chunkRanges[c];
    const ribbonGeom = buildRoadRibbonChunkGeometry(spline, course, roadDists, startRow, endRow);
    const vergeGeom = buildVergeAndEmbankmentChunkGeometry(
      spline,
      course,
      roadDists,
      isTuscanyDirt,
      wallState,
      startRow,
      endRow,
      carvedTerrainSampler,
      uncarvedTerrainSampler
    );
    const wallGeom = buildRetainingWallChunkGeometry(
      spline,
      course,
      roadDists,
      wallState,
      startRow,
      endRow
    );
    if (!ribbonGeom && !vergeGeom && !wallGeom) continue;

    let ribbonMesh: THREE.Mesh | null = null;
    if (ribbonGeom) {
      geometries.push(ribbonGeom);
      ribbonMesh = new THREE.Mesh(ribbonGeom, roadSurfaceMaterials);
      ribbonMesh.name = `road-ribbon-chunk-${c}`;
      ribbonMesh.frustumCulled = true;
      ribbonMesh.matrixAutoUpdate = false;
      ribbonMesh.updateMatrix();
      ribbonChunksGroup.add(ribbonMesh);
    }

    let vergeMesh: THREE.Mesh | null = null;
    if (vergeGeom) {
      dynamicVergeAndWallGeometries.push(vergeGeom);
      vergeMesh = new THREE.Mesh(vergeGeom, vergeMaterials);
      vergeMesh.name = `road-verge-chunk-${c}`;
      vergeMesh.frustumCulled = true;
      vergeMesh.matrixAutoUpdate = false;
      vergeMesh.updateMatrix();
      vergeChunksGroup.add(vergeMesh);
    }

    let wallMesh: THREE.Mesh | null = null;
    if (wallGeom) {
      dynamicVergeAndWallGeometries.push(wallGeom);
      wallMesh = new THREE.Mesh(wallGeom, wallMat);
      wallMesh.name = `road-retaining-wall-chunk-${c}`;
      wallMesh.frustumCulled = true;
      wallMesh.matrixAutoUpdate = false;
      wallMesh.updateMatrix();
      wallChunksGroup.add(wallMesh);
      retainingWallChunkCount++;
    }

    const refSphere =
      vergeGeom?.boundingSphere ?? ribbonGeom?.boundingSphere ?? wallGeom?.boundingSphere;
    if (refSphere) {
      roadChunks.push({
        chunkIndex: c,
        ribbonMesh,
        vergeMesh,
        wallMesh,
        centerX: refSphere.center.x,
        centerY: refSphere.center.y,
        centerZ: refSphere.center.z,
        radius: refSphere.radius + (vergeGeom ? 0 : VERGE_OUTER_HALF_WIDTH_METERS),
      });
    }
  }

  root.add(ribbonChunksGroup);
  root.add(vergeChunksGroup);
  root.add(wallChunksGroup);

  // 1B. Circular Paved Turnaround Pads for 180° Out-and-Back Bulbs
  const turnaroundPadsGroup = buildTurnaroundPadsGroup(
    spline,
    course,
    tarmacTex,
    cobblesTex,
    sterratoTex,
    geometries,
    materials,
    extraCullEntries
  );
  if (turnaroundPadsGroup) {
    root.add(turnaroundPadsGroup);
  }

  // 1C. Realistic European Road Intersections (Flared Aprons, Markings & Pass-Aware Race Furniture)
  const junctionProfileScratch = createRoadProfileSample3D();
  const builtIntersections = buildRoadIntersectionsGroup(
    spline,
    course,
    ROAD_SURFACE_ELEV_M,
    (distM, c) => {
      sampleRoadProfileAtDistance(distM, c, junctionProfileScratch);
      return {
        halfWidthM: junctionProfileScratch.halfWidthM,
        crownHeightM: junctionProfileScratch.crownHeightM,
        surfaceIdx: resolveSurfaceIndex(distM, c),
      };
    },
    tarmacTex,
    cobblesTex,
    sterratoTex,
    vergeMat,
    geometries,
    materials,
    textures
  );
  const junctionCullEntries: JunctionVisibilityEntry[] = builtIntersections
    ? builtIntersections.entries
    : [];
  if (builtIntersections) {
    root.add(builtIntersections.root);
  }

  // 3. Overhead Arches (Start/KM 0, KOM, Sprint, 1 KM Flamme Rouge, Finish)
  const archesGroup = new THREE.Group();
  archesGroup.name = 'course-arches';
  const sharedPillarGeom = new THREE.BoxGeometry(0.42, 7.6, 0.42);
  const sharedCapGeom = new THREE.BoxGeometry(0.62, 0.34, 0.62);
  const sharedBannerGeom = new THREE.BoxGeometry(ROAD_WIDTH_METERS + 2.1, 1.45, 0.48);
  const sharedLineGeom = new THREE.PlaneGeometry(ROAD_WIDTH_METERS - 0.15, 1.45);
  geometries.push(sharedPillarGeom, sharedCapGeom, sharedBannerGeom, sharedLineGeom);

  const archSpecs = collectCourseArchSpecs(course, spline);
  const sharedStartFinishControllers: SharedStartFinishController[] = [];
  const placedPhysicalArches: Array<{ kind: ArchKind3D; x: number; z: number }> = [];
  const archProbeFrame = createRoadFrame3D();
  let physicalArchCount = 0;

  const archDedupeRadiusM = spline.hasWrappedLeadOut ? 65.0 : 14.0;
  for (const spec of archSpecs) {
    spline.sampleRoadFrame(spec.distM, 0, archProbeFrame);
    // Avoid stacking duplicate physical gantries at identical world coordinates across multi-lap repeats
    const duplicatePhysical =
      !spec.isSharedStartFinish &&
      placedPhysicalArches.some(
        (p) =>
          p.kind === spec.kind &&
          Math.hypot(p.x - archProbeFrame.position.x, p.z - archProbeFrame.position.z) < archDedupeRadiusM
      );
    if (duplicatePhysical) {
      archMarkers.push({
        kind: spec.kind,
        distM: spec.distM,
        label: spec.label,
        sublabel: spec.sublabel,
        worldX: archProbeFrame.position.x,
        worldY: archProbeFrame.position.y + ROAD_SURFACE_ELEV_M + 6.7,
        worldZ: archProbeFrame.position.z,
      });
      continue;
    }

    const markerIdxBefore = archMarkers.length;
    const archGroup = buildOverheadArchGroup(
      spec,
      spline,
      course,
      sharedPillarGeom,
      sharedCapGeom,
      sharedBannerGeom,
      sharedLineGeom,
      geometries,
      materials,
      textures,
      archMarkers,
      sharedStartFinishControllers
    );
    archGroup.name = spec.isSharedStartFinish ? 'arch-shared-start-finish' : `arch-${spec.kind}`;
    archesGroup.add(archGroup);
    physicalArchCount++;
    const marker = archMarkers[markerIdxBefore];
    if (marker) {
      placedPhysicalArches.push({ kind: spec.kind, x: marker.worldX, z: marker.worldZ });
      extraCullEntries.push({
        obj: archGroup,
        centerX: marker.worldX,
        centerY: marker.worldY - 3.5,
        centerZ: marker.worldZ,
        radius: 14,
        minActiveRiderDistM: spec.finalLapOnly
          ? Math.max(120, spline.finalLapStartDistM)
          : undefined,
      });
    }
  }
  root.add(archesGroup);

  // 4. Batched Climb Road-Surface Chalk Decals (1 single draw call)
  const chalkMesh = buildClimbChalkMesh(
    spline,
    course,
    archSpecs,
    geometries,
    materials,
    textures
  );
  if (chalkMesh) {
    root.add(chalkMesh);
  }

  // 5. Coarse Biome Base Ground Plane (horizon foundation before Step 3 DEM terrain)
  const groundTexture = createBiomeGroundTexture(landColorHex);
  groundTexture.repeat.set(
    GROUND_PLANE_SIZE_METERS / GROUND_TILE_SIZE_METERS,
    GROUND_PLANE_SIZE_METERS / GROUND_TILE_SIZE_METERS
  );
  textures.push(groundTexture);

  const groundGeom = new THREE.PlaneGeometry(GROUND_PLANE_SIZE_METERS, GROUND_PLANE_SIZE_METERS, 1, 1);
  groundGeom.rotateX(-Math.PI / 2);
  geometries.push(groundGeom);

  const groundMat = new THREE.MeshLambertMaterial({ map: groundTexture, fog: true });
  materials.push(groundMat);

  const groundMesh = new THREE.Mesh(groundGeom, groundMat);
  groundMesh.name = 'biome-base-ground';
  groundMesh.position.y = -3.0;
  groundMesh.frustumCulled = false;

  // Zero-GC distance-visibility culling for chunked road ribbon, verge apron, arches, turnaround pads & intersections
  const updateVisibility = (
    cameraPos: THREE.Vector3,
    maxRoadDistM: number,
    activeRiderDistM = 0
  ) => {
    const camX = cameraPos.x;
    const camY = cameraPos.y;
    const camZ = cameraPos.z;
    const safeMax = Math.max(400, Number.isFinite(maxRoadDistM) ? maxRoadDistM : 3500);
    const safeRiderDistM = Number.isFinite(activeRiderDistM) ? activeRiderDistM : 0;

    for (let i = 0; i < roadChunks.length; i++) {
      const ch = roadChunks[i];
      const dx = ch.centerX - camX;
      const dy = ch.centerY - camY;
      const dz = ch.centerZ - camZ;
      const limit = safeMax + ch.radius;
      const visible = dx * dx + dy * dy + dz * dz <= limit * limit;
      if (ch.ribbonMesh) ch.ribbonMesh.visible = visible;
      if (ch.vergeMesh) ch.vergeMesh.visible = visible;
      if (ch.wallMesh) ch.wallMesh.visible = visible;
    }

    for (let i = 0; i < extraCullEntries.length; i++) {
      const entry = extraCullEntries[i];
      if (
        entry.minActiveRiderDistM !== undefined &&
        safeRiderDistM < entry.minActiveRiderDistM
      ) {
        entry.obj.visible = false;
        continue;
      }
      const dx = entry.centerX - camX;
      const dy = entry.centerY - camY;
      const dz = entry.centerZ - camZ;
      const limit = safeMax + entry.radius;
      entry.obj.visible = dx * dx + dy * dy + dz * dz <= limit * limit;
    }

    // Update closed-loop shared Start/Finish gantry appearance when transitioning to Final Lap
    for (let i = 0; i < sharedStartFinishControllers.length; i++) {
      const ctrl = sharedStartFinishControllers[i];
      const nextFinishMode = safeRiderDistM >= ctrl.switchDistM;
      if (nextFinishMode !== ctrl.isFinishMode) {
        ctrl.isFinishMode = nextFinishMode;
        ctrl.bannerBoard.material = nextFinishMode ? ctrl.finishBannerMats : ctrl.startBannerMats;
        ctrl.stripMesh.material = nextFinishMode ? ctrl.finishStripMat : ctrl.startStripMat;
        ctrl.pillarMat.color.setHex(nextFinishMode ? 0xe2e8f0 : 0x2563eb);
        ctrl.capMat.color.setHex(nextFinishMode ? 0xfacc15 : 0xf5c430);
        ctrl.marker.kind = nextFinishMode ? 'finish' : 'start';
        ctrl.marker.distM = nextFinishMode ? ctrl.totalDistM : 0;
        ctrl.marker.label = nextFinishMode ? 'FINISH' : ctrl.startLabel;
        ctrl.marker.sublabel = nextFinishMode ? ctrl.finishSublabel : ctrl.startSublabel;
      }
    }

    for (let i = 0; i < junctionCullEntries.length; i++) {
      const jEntry = junctionCullEntries[i];
      const dx = jEntry.centerX - camX;
      const dy = jEntry.centerY - camY;
      const dz = jEntry.centerZ - camZ;
      const limit = safeMax + jEntry.radius;
      const visible = dx * dx + dy * dy + dz * dz <= limit * limit;
      jEntry.apronRoot.visible = visible;
      const onPass2 = safeRiderDistM >= jEntry.passSwitchDistM;
      jEntry.pass1Props.visible = visible && !onPass2;
      jEntry.pass2Props.visible = visible && onPass2;
    }
  };

  const applyStylePreset = (preset: Render3DStylePreset, maxAnisotropy: number) => {
    const isN64 = preset === 'n64';
    const aniso = isN64 ? 1 : Math.min(8, Math.max(1, maxAnisotropy));
    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i];
      if (isN64) {
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
      } else {
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
      }
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  };

  const dispose = () => {
    for (let i = 0; i < geometries.length; i++) {
      geometries[i].dispose();
    }
    for (let i = 0; i < dynamicVergeAndWallGeometries.length; i++) {
      dynamicVergeAndWallGeometries[i].dispose();
    }
    dynamicVergeAndWallGeometries.length = 0;
    for (let i = 0; i < materials.length; i++) {
      materials[i].dispose();
    }
    for (let i = 0; i < textures.length; i++) {
      textures[i].dispose();
    }
  };

  const result: BuiltCourseMeshes = {
    root,
    groundMesh,
    groundTexture,
    groundTileSizeM: GROUND_TILE_SIZE_METERS,
    textures,
    archMarkers,
    physicalArchCount,
    roadChunkCount: roadChunks.length,
    retainingWallChunkCount,
    junctionCount: junctionCullEntries.length,
    rebuildRetainingWalls(
      nextCarvedSampler: (x: number, z: number) => number,
      nextUncarvedSampler?: (x: number, z: number) => number,
      urbanIntensitySampler?: (distM: number) => number,
      metroIntensitySampler?: (distM: number) => number
    ) {
      wallState = computeRetainingWallRowState(
        spline,
        course,
        roadDists,
        nextCarvedSampler,
        nextUncarvedSampler
      );

      // Cleanly dispose previous verge & wall chunk geometries before rebuilding
      vergeChunksGroup.clear();
      wallChunksGroup.clear();
      for (let i = 0; i < dynamicVergeAndWallGeometries.length; i++) {
        dynamicVergeAndWallGeometries[i].dispose();
      }
      dynamicVergeAndWallGeometries.length = 0;

      let nextWallChunkCount = 0;
      for (let i = 0; i < roadChunks.length; i++) {
        const ch = roadChunks[i];
        const [startRow, endRow] = chunkRanges[ch.chunkIndex];
        const wasVisible = ch.ribbonMesh ? ch.ribbonMesh.visible : true;

        const vergeGeom = buildVergeAndEmbankmentChunkGeometry(
          spline,
          course,
          roadDists,
          isTuscanyDirt,
          wallState,
          startRow,
          endRow,
          nextCarvedSampler,
          nextUncarvedSampler,
          urbanIntensitySampler,
          metroIntensitySampler
        );
        if (vergeGeom) {
          dynamicVergeAndWallGeometries.push(vergeGeom);
          const vergeMesh = new THREE.Mesh(vergeGeom, vergeMaterials);
          vergeMesh.name = `road-verge-chunk-${ch.chunkIndex}`;
          vergeMesh.frustumCulled = true;
          vergeMesh.visible = wasVisible;
          vergeMesh.matrixAutoUpdate = false;
          vergeMesh.updateMatrix();
          vergeChunksGroup.add(vergeMesh);
          ch.vergeMesh = vergeMesh;
        } else {
          ch.vergeMesh = null;
        }

        const wallGeom = buildRetainingWallChunkGeometry(
          spline,
          course,
          roadDists,
          wallState,
          startRow,
          endRow
        );
        if (wallGeom) {
          dynamicVergeAndWallGeometries.push(wallGeom);
          const wallMesh = new THREE.Mesh(wallGeom, wallMat);
          wallMesh.name = `road-retaining-wall-chunk-${ch.chunkIndex}`;
          wallMesh.frustumCulled = true;
          wallMesh.visible = wasVisible;
          wallMesh.matrixAutoUpdate = false;
          wallMesh.updateMatrix();
          wallChunksGroup.add(wallMesh);
          ch.wallMesh = wallMesh;
          nextWallChunkCount++;
        } else {
          ch.wallMesh = null;
        }
      }
      result.retainingWallChunkCount = nextWallChunkCount;
    },
    updateVisibility,
    applyStylePreset,
    dispose,
  };

  return result;
}
