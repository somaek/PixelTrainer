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
  computeHairpinCrossSectionLimits,
  CourseSpline3D,
  createHairpinCrossSectionLimits,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type AdaptiveRoadStations3D,
  type RoadSubdivisionQuality,
} from './courseSpline3d.ts';
import {
  buildRoadIntersectionsGroup,
  type JunctionVisibilityEntry,
} from './roadIntersections3d.ts';
import { mergePartGeometries } from './cyclistGeometry3d.ts';
import { isAustraliaRegion } from './treeGeometry3d.ts';
import {
  buildNormalMapFromHeightfield,
  buildVergeNormalMap,
} from './terrainNormalMaps3d.ts';

export const ROAD_WIDTH_METERS = 7.5;
export const ROAD_HALF_WIDTH_METERS = ROAD_WIDTH_METERS * 0.5; // 3.75m
export const COBBLE_ROAD_WIDTH_METERS = 4.4;
export const COBBLE_ROAD_HALF_WIDTH_METERS = COBBLE_ROAD_WIDTH_METERS * 0.5; // 2.20m
export const STERRATO_ROAD_WIDTH_METERS = 7.1;
export const STERRATO_ROAD_HALF_WIDTH_METERS = STERRATO_ROAD_WIDTH_METERS * 0.5; // 3.55m
export const RIBINOU_ROAD_WIDTH_METERS = 3.8;
export const RIBINOU_ROAD_HALF_WIDTH_METERS = RIBINOU_ROAD_WIDTH_METERS * 0.5; // 1.90m (narrow double-track)
export const COBBLE_CROWN_HEIGHT_METERS = 0.08;
export const STERRATO_CROWN_HEIGHT_METERS = 0.03;
export const RIBINOU_CROWN_HEIGHT_METERS = 0.05;
export const TARMAC_USABLE_HALF_WIDTH_M = 3.15;
export const STERRATO_USABLE_HALF_WIDTH_M = 2.95;
export const COBBLE_USABLE_HALF_WIDTH_M = 1.75;
export const RIBINOU_USABLE_HALF_WIDTH_M = 1.45;
export const SURFACE_TRANSITION_APPROACH_M = 18.0;
export const SURFACE_TRANSITION_SETTLE_M = 2.0;

export const ROAD_SURFACE_ELEV_M = 0.12;
export const ROAD_MARKING_Y_OFFSET_M = 0.015;
export const ROAD_EDGE_LINE_INSET_M = 0.24;
export const ROAD_EDGE_LINE_WIDTH_M = 0.15;
export const ROAD_CENTER_LINE_WIDTH_M = 0.14;
export const CENTER_DASH_CYCLE_M = 8.0;
export const GUARDRAIL_SHOULDER_OFFSET_M = 0.65; // inner rail face at 3.75 + 0.65 = 4.40m on standard tarmac
export const GUARDRAIL_BEAM_THICKNESS_M = 0.11;
export const GUARDRAIL_BEAM_CENTER_Y_M = 0.64;
export const GUARDRAIL_BEAM_HALF_HEIGHT_M = 0.12;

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

export type RoadSurfaceKind = 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';

export interface RoadProfileSample3D {
  surface: RoadSurfaceKind;
  halfWidthM: number;
  crownHeightM: number;
  usableHalfWidthM: number;
  cobbleWeight: number;
  dirtWeight: number;
  ribinouWeight: number;
}

export function createRoadProfileSample3D(): RoadProfileSample3D {
  return {
    surface: 'tarmac',
    halfWidthM: ROAD_HALF_WIDTH_METERS,
    crownHeightM: 0,
    usableHalfWidthM: TARMAC_USABLE_HALF_WIDTH_M,
    cobbleWeight: 0,
    dirtWeight: 0,
    ribinouWeight: 0,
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
    out.ribinouWeight = 0;
    return out;
  }

  const totalM = Math.max(0, (course.totalDistanceKm || 0) * 1000);
  const clampedDist = totalM > 0 ? Math.max(0, Math.min(totalM, distM)) : Math.max(0, distM);

  let cobbleWeight = 0;
  let dirtWeight = 0;
  let ribinouWeight = 0;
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

    if (roadType !== 'cobbles' && roadType !== 'sterrato' && roadType !== 'ribinou') continue;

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
    } else if (roadType === 'ribinou') {
      if (w > ribinouWeight) ribinouWeight = w;
    } else {
      if (w > dirtWeight) dirtWeight = w;
    }
  }

  // Normalize weights if non-tarmac surfaces touch directly
  const weightSum = cobbleWeight + dirtWeight + ribinouWeight;
  if (weightSum > 1) {
    cobbleWeight /= weightSum;
    dirtWeight /= weightSum;
    ribinouWeight /= weightSum;
  }
  const tarmacWeight = Math.max(0, 1 - cobbleWeight - dirtWeight - ribinouWeight);

  out.surface = activeSurface;
  out.cobbleWeight = cobbleWeight;
  out.dirtWeight = dirtWeight;
  out.ribinouWeight = ribinouWeight;
  out.halfWidthM =
    tarmacWeight * ROAD_HALF_WIDTH_METERS +
    cobbleWeight * COBBLE_ROAD_HALF_WIDTH_METERS +
    dirtWeight * STERRATO_ROAD_HALF_WIDTH_METERS +
    ribinouWeight * RIBINOU_ROAD_HALF_WIDTH_METERS;
  out.crownHeightM =
    cobbleWeight * COBBLE_CROWN_HEIGHT_METERS +
    dirtWeight * STERRATO_CROWN_HEIGHT_METERS +
    ribinouWeight * RIBINOU_CROWN_HEIGHT_METERS;
  out.usableHalfWidthM =
    tarmacWeight * TARMAC_USABLE_HALF_WIDTH_M +
    cobbleWeight * COBBLE_USABLE_HALF_WIDTH_M +
    dirtWeight * STERRATO_USABLE_HALF_WIDTH_M +
    ribinouWeight * RIBINOU_USABLE_HALF_WIDTH_M;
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

export interface BuildCourseRoadOptions {
  qualityTier?: RoadSubdivisionQuality;
  bridgeSpanChecker?: (distM: number) => boolean;
  urbanIntensitySampler?: (distM: number) => number;
  metroIntensitySampler?: (distM: number) => number;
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
  guardrailChunkCount: number;
  junctionCount: number;
  rebuildRetainingWalls: (
    carvedTerrainSampler: (x: number, z: number) => number,
    uncarvedTerrainSampler?: (x: number, z: number) => number,
    urbanIntensitySampler?: (distM: number) => number,
    metroIntensitySampler?: (distM: number) => number,
    bridgeSpanChecker?: (distM: number) => boolean
  ) => void;
  rebuildV2EmbankmentSkirts: (
    terrainSampler: (x: number, z: number) => number | null,
    bridgeSpanChecker?: (distM: number) => boolean,
    urbanSampler?: ((x: number, z: number) => number) | null
  ) => number;
  getV2MaxSkirtDepthM: () => number;
  setGraphicsPreset: (tier: RoadSubdivisionQuality) => void;
  getGraphicsPreset: () => RoadSubdivisionQuality;
  getRoadStationCount: () => number;
  updateVisibility: (
    cameraPos: THREE.Vector3,
    maxRoadDistM: number,
    activeRiderDistM?: number,
    camFwdX?: number,
    camFwdZ?: number,
    sceneryDrawDistanceM?: number
  ) => void;
  applyMaxAnisotropy: (maxAnisotropy: number) => void;
  setV2AsphaltMode: (enabled: boolean) => void;
  updateVergeSatelliteColors: (
    sampler: ((x: number, z: number, out: { r: number; g: number; b: number }) => boolean) | null
  ) => number;
  setVergeSatelliteBlendEnabled: (enabled: boolean) => void;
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
 * Generates crisp 256x256 weathered chip-seal asphalt surface texture with multi-scale
 * mineral aggregate grain, sunlit wheel-track polish, subtle resurfacing patches, and
 * soft dusty edge blending (white edge lines & center dashes are extruded smoothly as
 * dedicated arc-length UV ribbons in buildRoadMarkingsChunkGeometry).
 */
function createTarmacTexture(isSunlitBiome = false): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Sun-bleached rural chip-seal in sunlit/arid/Mediterranean/Australian biomes vs classic cool grey elsewhere
  const baseMid = isSunlitBiome ? 124 : 106;
  const dustR = isSunlitBiome ? 194 : 162;
  const dustG = isSunlitBiome ? 174 : 154;
  const dustB = isSunlitBiome ? 140 : 136;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      // Multi-scale mineral aggregate grain (fine 1px grit + 2px chip-seal + broad resurfacing mottle)
      const fineChip = deterministicNoise(x, y, 17) - 0.5;
      const medChip = deterministicNoise(x >> 1, y >> 1, 11) - 0.5;
      const broadPatch = valueNoise2DPeriodic(u * 5, v * 5, 5, 5, 37) - 0.5;
      const longStreak = valueNoise2DPeriodic(u * 24, v * 4, 24, 4, 53) - 0.5;

      // Subtle tire-polished wheel tracks around u=0.27 and u=0.73: slightly smoother & brighter in sun
      const trackL = Math.exp(-Math.pow((u - 0.27) / 0.105, 2));
      const trackR = Math.exp(-Math.pow((u - 0.73) / 0.105, 2));
      const wheelTrack = Math.min(1, trackL + trackR);
      const centerDark = Math.exp(-Math.pow((u - 0.50) / 0.085, 2)) * 5.0;

      // Occasional pale quartz / dark basalt aggregate flecks in chip-seal
      const mineralRoll = deterministicNoise(x, y, 71);
      const mineralFlecks =
        mineralRoll > 0.91 ? 15 : mineralRoll < 0.08 ? -14 : 0;

      // Subtle centerline tar-joint hairline
      const tarSeam = Math.abs(u - 0.50) < 0.008 ? -9 : 0;

      const grainAmp = 1.0 - wheelTrack * 0.25;
      const lum =
        baseMid +
        wheelTrack * (isSunlitBiome ? 9 : 6) -
        centerDark +
        broadPatch * 12 +
        longStreak * 7 +
        (medChip * 14 + fineChip * 12 + mineralFlecks) * grainAmp +
        tarSeam;

      // Slight cool blue-grey cast in temperate biomes, warmer sun-baked mineral grey in sunlit biomes
      let r = lum + (isSunlitBiome ? 3 : -1);
      let g = lum + (isSunlitBiome ? 3 : 1);
      let b = lum + (isSunlitBiome ? 4 : 6);

      // Soft organic dusty shoulder encroachment along outer 5% road edges (replaces harsh black gutter bars)
      const edgeNoise = (valueNoise2DPeriodic(u * 10, v * 14, 10, 14, 83) - 0.5) * 0.022;
      const edgeDist = Math.min(u, 1 - u) + edgeNoise;
      if (edgeDist < 0.055) {
        const dustMix = smoothstep01(1 - edgeDist / 0.055) * (isSunlitBiome ? 0.58 : 0.36);
        r = r * (1 - dustMix) + (dustR + medChip * 14) * dustMix;
        g = g * (1 - dustMix) + (dustG + medChip * 13) * dustMix;
        b = b * (1 - dustMix) + (dustB + medChip * 10) * dustMix;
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

/**
 * Generates a dedicated 128x128 RGBA texture for road-surface markings:
 *   - Left band  (u in [0.00..0.44]): continuous solid edge paint (#edf1f5)
 *   - Right band (u in [0.56..1.00]): dashed centerline stripe (#f3eccb), 37.5% duty cycle along V
 */
function createRoadMarkingsTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const dashRows = Math.round(size * 0.375); // 3.0m painted dash per 8.0m cycle
  for (let y = 0; y < size; y++) {
    const inDash = y < dashRows;
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const grain = (deterministicNoise(x >> 1, y >> 1, 19) - 0.5) * 6;
      if (x <= 56) {
        data[idx] = clampByte(237 + grain);
        data[idx + 1] = clampByte(241 + grain);
        data[idx + 2] = clampByte(245 + grain);
        data[idx + 3] = 255;
      } else if (x >= 72 && inDash) {
        data[idx] = clampByte(243 + grain);
        data[idx + 1] = clampByte(236 + grain);
        data[idx + 2] = clampByte(203 + grain);
        data[idx + 3] = 255;
      } else {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return finalizeTileTexture(canvas);
}

/**
 * Generates a tileable 128x128 corrugated galvanized steel W-beam (or weathered timber)
 * guardrail texture parameterized across beam height U and arc length V.
 */
function createGuardrailTexture(isTimber: boolean): THREE.CanvasTexture {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      // Double W-beam corrugation profile across height (U) vs longitudinal wood plank grain
      const wave = isTimber
        ? Math.sin(u * Math.PI * 5.0) * 8
        : Math.cos((u - 0.5) * Math.PI * 3.0) * 18;
      const noise = (deterministicNoise(x >> 1, y >> 1, 419) - 0.5) * (isTimber ? 18 : 10);
      const boltSpot =
        !isTimber && y % 64 >= 29 && y % 64 <= 34 && Math.abs(u - 0.5) < 0.08 ? -26 : 0;
      const idx = (y * size + x) * 4;
      if (isTimber) {
        data[idx] = clampByte(142 + wave + noise);
        data[idx + 1] = clampByte(106 + wave * 0.8 + noise);
        data[idx + 2] = clampByte(72 + wave * 0.6 + noise);
      } else {
        const lum = 204 + wave + noise + boltSpot;
        data[idx] = clampByte(lum - 4);
        data[idx + 1] = clampByte(lum + 1);
        data[idx + 2] = clampByte(lum + 8);
      }
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finalizeTileTexture(canvas);
}

interface CobbleStoneDef {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  uCenter: number;
  nCol: number;
  nShade: number;
  grassTuft: number;
}

const COBBLE_ROWS = 40;

/**
 * Shared deterministic Northern France / Flanders pavé stone layout (smaller ~16-18cm worn stones)
 * so both `createCobblesTexture()` albedo and `buildCobblesNormalMap()` align pixel-for-pixel.
 */
function buildCobbleLayout(size: number): CobbleStoneDef[] {
  const stones: CobbleStoneDef[] = [];
  const scale = size / 256;
  const rowH = size / COBBLE_ROWS;

  for (let r = 0; r < COBBLE_ROWS; r++) {
    const yBase = r * rowH;
    let xCursor = -((r * 5 + Math.floor(deterministicNoise(r, 3, 67) * 7)) % 11) * scale;
    let colIdx = 0;

    while (xCursor < size + 12 * scale) {
      const nW = deterministicNoise(colIdx, r, 101);
      const nCol = deterministicNoise(colIdx + 31, r, 109);
      const nShade = deterministicNoise(colIdx + 71, r, 113);
      const nY = deterministicNoise(colIdx + 19, r, 127) - 0.5;
      const nGrass = deterministicNoise(colIdx + 53, r + 11, 149);

      // Smaller irregular hand-laid Belgian/French pavé (~24-28 stones across 4.4m track)
      const cellW = (8.0 + nW * 4.8) * scale;
      const gapX = (1.15 + (nShade > 0.62 ? 0.55 : 0)) * scale;
      const gapY = (1.1 + (nW < 0.28 ? 0.5 : 0)) * scale;

      const sx = xCursor + gapX * 0.5;
      const sy = yBase + gapY * 0.5 + nY * 0.75 * scale;
      const sw = Math.max(3.8 * scale, cellW - gapX);
      const sh = Math.max(3.2 * scale, rowH - gapY);
      const uCenter = Math.max(0, Math.min(1, (sx + sw * 0.5) / size));

      // Subtle grass encroachment in outer joints & sparse worn center-seam tufts
      const edgeProx = Math.max(0, 1 - Math.min(uCenter, 1 - uCenter) / 0.26);
      const centerProx = Math.max(0, 1 - Math.abs(uCenter - 0.5) / 0.14);
      const grassTuft =
        edgeProx > 0.15 && nGrass > 0.56
          ? Math.min(1, edgeProx * 1.15)
          : centerProx > 0.25 && nGrass > 0.88
            ? 0.55
            : 0;

      stones.push({ sx, sy, sw, sh, uCenter, nCol, nShade, grassTuft });
      xCursor += cellW;
      colIdx++;
    }
  }
  return stones;
}

/**
 * Generates a tileable linear tangent-space normal map (`THREE.NoColorSpace`) matching
 * `createCobblesTexture()`'s smaller irregular pavé stones so overcast sunlight sculpts
 * rounded stone domes instead of relying on harsh painted black outlines.
 */
export function buildCobblesNormalMap(size = 256): THREE.DataTexture {
  const heights = new Float32Array(size * size);

  // Base sandy mortar bed height
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const grit = (deterministicNoise(x, y, 41) - 0.5) * 0.08;
      const grain = (deterministicNoise(x >> 1, y >> 1, 29) - 0.5) * 0.06;
      heights[y * size + x] = 0.20 + grit + grain;
    }
  }

  const stones = buildCobbleLayout(size);
  for (let i = 0; i < stones.length; i++) {
    const st = stones[i];
    const x0 = Math.max(0, Math.floor(st.sx));
    const x1 = Math.min(size - 1, Math.ceil(st.sx + st.sw));
    const y0 = Math.max(0, Math.floor(st.sy));
    const y1 = Math.min(size - 1, Math.ceil(st.sy + st.sh));
    const crownBoost = 0.62 + (st.nShade - 0.5) * 0.18;
    const hw = Math.max(1, st.sw * 0.5);
    const hh = Math.max(1, st.sh * 0.5);
    const cx = st.sx + hw;
    const cy = st.sy + hh;

    for (let y = y0; y <= y1; y++) {
      const dy = (y - cy) / hh;
      const dy2 = dy * dy;
      if (dy2 >= 1.0) continue;
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / hw;
        const dx2 = dx * dx;
        if (dx2 >= 1.0) continue;
        // Soft worn pillowed dome (flatter across worn top, gently rounded shoulders)
        const edgeX = Math.max(0, 1 - dx2 * dx2);
        const edgeY = Math.max(0, 1 - dy2 * dy2);
        const dome = Math.sqrt(Math.max(0, edgeX * edgeY));
        const micro = (deterministicNoise(x, y, 173) - 0.5) * 0.04;
        const h = 0.24 + dome * crownBoost + micro;
        const idx = y * size + x;
        if (h > heights[idx]) heights[idx] = h;
      }
    }
  }

  // Recessed roadside dirt-gutter rim + grass-tuft micro-relief along creeping outer cobble edges
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const edgeDist = Math.min(u, 1 - u);
      const waveLo = valueNoise2DPeriodic(u * 4, v * 8, 4, 8, 223) - 0.5;
      const waveHi = valueNoise2DPeriodic(u * 12, v * 20, 12, 20, 239) - 0.5;
      const gutterEdge = 0.036 + waveLo * 0.024 + waveHi * 0.014;
      if (edgeDist < gutterEdge) {
        const gT = smoothstep01(1 - edgeDist / Math.max(0.01, gutterEdge));
        const clod = (deterministicNoise(x >> 1, y >> 1, 283) - 0.5) * 0.16;
        heights[y * size + x] = heights[y * size + x] * (1 - gT * 0.65) + (0.14 + clod) * (gT * 0.65);
      } else if (edgeDist < 0.16) {
        const blade = (deterministicNoise(x, y >> 1, 271) - 0.5) * 0.16;
        const edgeT = smoothstep01(1 - edgeDist / 0.16);
        heights[y * size + x] += Math.max(0, blade) * edgeT;
      }
    }
  }

  const resScale = size / 256;
  return buildNormalMapFromHeightfield(
    heights,
    size,
    5.8 * resScale,
    THREE.RepeatWrapping,
    THREE.RepeatWrapping
  );
}

/**
 * Generates high-detail 256x256 Northern France / Flanders (Mons-en-Pévèle style) pavé texture:
 * smaller irregular worn sandy-beige sandstone & granite stones set in pale dusty earth mortar,
 * dry ochre wheel-track dust wash, and creeping bright spring-green grass tufts along both edges
 * and sparse worn center seams.
 */
function createCobblesTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;

  // Pale dusty sandy-earth mortar bed (never harsh black grout)
  const bgImg = ctx.createImageData(size, size);
  const bg = bgImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = deterministicNoise(x >> 1, y >> 1, 29) - 0.5;
      const fine = deterministicNoise(x, y, 41) - 0.5;
      const moss = deterministicNoise(x >> 2, y >> 2, 59) > 0.72 ? 1 : 0;
      const idx = (y * size + x) * 4;
      bg[idx] = clampByte(142 + n * 18 + fine * 10 - moss * 26);
      bg[idx + 1] = clampByte(130 + n * 16 + fine * 9 + moss * 12);
      bg[idx + 2] = clampByte(106 + n * 12 + fine * 8 - moss * 24);
      bg[idx + 3] = 255;
    }
  }
  ctx.putImageData(bgImg, 0, 0);

  // Warm dust-coated sandstone, beige-grey granite, and worn buff ochre stones
  const stonePalette: ReadonlyArray<[number, number, number]> = [
    [178, 168, 146], // warm sandy-beige granite
    [164, 156, 138], // pale buff sandstone
    [150, 146, 136], // dusty neutral grey granite
    [188, 176, 150], // sun-bleached dusty crown stone
    [158, 144, 126], // weathered ochre stone
    [138, 132, 120], // muted darker worn cobble
  ];

  const drawRoundedStone = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    rad: number
  ) => {
    const r = Math.min(rad, sw * 0.38, sh * 0.38);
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

  const stones = buildCobbleLayout(size);
  for (let i = 0; i < stones.length; i++) {
    const st = stones[i];
    const crownDust = Math.sin(st.uCenter * Math.PI);
    const edgeFade = Math.max(0, 1 - Math.min(st.uCenter, 1 - st.uCenter) / 0.14);

    const baseTone = stonePalette[Math.floor(st.nCol * stonePalette.length) % stonePalette.length];
    const shadeJitter = (st.nShade - 0.5) * 24 + crownDust * 12 - edgeFade * 10;
    const sr = clampByte(baseTone[0] + shadeJitter);
    const sg = clampByte(baseTone[1] + shadeJitter - edgeFade * 2);
    const sb = clampByte(baseTone[2] + shadeJitter - edgeFade * 8);

    // Subtle soft soil-recess shadow (replaces harsh dark comic outlines)
    drawRoundedStone(st.sx + 0.45, st.sy + 0.6, st.sw, st.sh, 1.8);
    ctx.fillStyle = 'rgba(72, 60, 44, 0.24)';
    ctx.fill();

    // Main worn stone face
    drawRoundedStone(st.sx, st.sy, st.sw, st.sh, 1.8);
    ctx.fillStyle = `rgb(${sr}, ${sg}, ${sb})`;
    ctx.fill();

    // Subtle sun-dusted crown dome highlight
    ctx.fillStyle = `rgba(240, 232, 210, ${0.14 + crownDust * 0.10 + st.nShade * 0.06})`;
    ctx.fillRect(st.sx + 1.0, st.sy + 0.7, Math.max(1.5, st.sw - 2.0), Math.max(1.0, st.sh * 0.28));

    // Subtle muted moss/earth specks strictly tucked along stone joint seams (no bright green wash on stones)
    if (st.grassTuft > 0.35) {
      const gx = st.sx - 0.5 + (st.nCol > 0.5 ? st.sw * 0.88 : 0);
      const gy = st.sy + st.sh * 0.45;
      ctx.fillStyle = `rgba(${96 + Math.round(st.nShade * 20)}, ${112 + Math.round(st.nCol * 18)}, ${58}, ${0.32 + st.grassTuft * 0.22})`;
      ctx.fillRect(gx, gy, 1.6, 1.4);
    }
  }

  // Dry sandy wheel-track dust wash + local roadside dirt bleeding unevenly inward from the outer gutter
  const finalImg = ctx.getImageData(0, 0, size, size);
  const px = finalImg.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const v = y / size;
      const edgeDist = Math.min(u, 1 - u);
      const waveLo = valueNoise2DPeriodic(u * 4, v * 8, 4, 8, 223) - 0.5;
      const waveHi = valueNoise2DPeriodic(u * 12, v * 20, 12, 20, 239) - 0.5;
      const fineNoise = (deterministicNoise(x, y, 263) - 0.5) * 14;

      // Irregular roadside dirt gutter along the outermost ~2..5% rim, softening into dusty brown earth inward (~5..12%)
      const gutterReach = 0.030 + waveLo * 0.022 + waveHi * 0.014;
      const gutterMask =
        edgeDist < gutterReach
          ? smoothstep01(1 - edgeDist / Math.max(0.01, gutterReach))
          : 0;
      const dirtBleedReach = 0.095 + waveLo * 0.055 + waveHi * 0.035;
      const dirtBleed =
        edgeDist < dirtBleedReach
          ? smoothstep01(1 - edgeDist / Math.max(0.02, dirtBleedReach)) * (0.48 + waveHi * 0.24)
          : 0;

      // Dry ochre dust wash across the worn center/ruts (strongest on tracks & center)
      const rutL = Math.exp(-Math.pow((u - 0.32) / 0.18, 2));
      const rutR = Math.exp(-Math.pow((u - 0.68) / 0.18, 2));
      const dustPatch = 0.55 + waveLo * 0.55 + waveHi * 0.28;
      const dustAlpha = Math.max(0, Math.min(0.48, (0.20 + (rutL + rutR) * 0.14) * dustPatch));

      const idx = (y * size + x) * 4;
      let r = px[idx] * (1 - dustAlpha) + (186 + fineNoise) * dustAlpha;
      let g = px[idx + 1] * (1 - dustAlpha) + (170 + fineNoise * 0.9) * dustAlpha;
      let b = px[idx + 2] * (1 - dustAlpha) + (136 + fineNoise * 0.72) * dustAlpha;

      // Sparse muted moss/grass specks tucked strictly in the center crown seam
      const centerCrack = Math.exp(-Math.pow((u - 0.5) / 0.055, 2));
      const centerTuft = centerCrack > 0.42 && waveHi > 0.18 && fineNoise > 2.5 ? 0.52 : 0;
      if (centerTuft > 0.01) {
        const grassR = 92 + waveLo * 20 + fineNoise * 0.4;
        const grassG = 120 + waveLo * 22 + fineNoise * 0.45;
        const grassB = 54 + waveLo * 10;
        r = r * (1 - centerTuft) + grassR * centerTuft;
        g = g * (1 - centerTuft) + grassG * centerTuft;
        b = b * (1 - centerTuft) + grassB * centerTuft;
      }

      // Warm soil-dust & dark damp dirt gutter bleeding inward from the roadside edge (zero green bleed)
      const clodN = (deterministicNoise(x >> 1, y >> 1, 283) - 0.5) * 18;
      if (dirtBleed > 0.01) {
        const bleedR = 116 + clodN * 0.7 + fineNoise * 0.85;
        const bleedG = 98 + clodN * 0.6 + fineNoise * 0.72;
        const bleedB = 72 + clodN * 0.45 + fineNoise * 0.55;
        r = r * (1 - dirtBleed) + bleedR * dirtBleed;
        g = g * (1 - dirtBleed) + bleedG * dirtBleed;
        b = b * (1 - dirtBleed) + bleedB * dirtBleed;
      }
      if (gutterMask > 0.01) {
        const dirtR = 80 + clodN + fineNoise * 0.85;
        const dirtG = 65 + clodN * 0.85 + fineNoise * 0.70;
        const dirtB = 46 + clodN * 0.65 + fineNoise * 0.52;
        r = r * (1 - gutterMask) + dirtR * gutterMask;
        g = g * (1 - gutterMask) + dirtG * gutterMask;
        b = b * (1 - gutterMask) + dirtB * gutterMask;
      }

      px[idx] = clampByte(r);
      px[idx + 1] = clampByte(g);
      px[idx + 2] = clampByte(b);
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
export interface BiomeVergeGrassRGB {
  lr: number;
  lg: number;
  lb: number;
  patchR: number;
  patchG: number;
  patchB: number;
}

/**
 * Shared biome grass base + organic patch tones used by unpaved road edges
 * (`sterrato`, `ribinou`) and the adjacent verge apron so their edge colors match
 * seamlessly without a stark straight seam.
 */
export function computeBiomeVergeGrassRGB(
  landColorHex: string,
  isAridShoulder = false,
  isAustralia = false,
  biomeId?: string
): BiomeVergeGrassRGB {
  // Northern Classics (Flanders / Mons-en-Pévèle) fallback grass for Vertex Colors mode
  if (!isAridShoulder && !isAustralia && biomeId === 'northern-classics') {
    return {
      lr: 102,
      lg: 132,
      lb: 66,
      patchR: 118,
      patchG: 134,
      patchB: 70,
    };
  }

  // Mediterranean coastal hills/shrubs: avoid mixing ocean-blue landColor (#0369a1) into teal
  if (!isAridShoulder && !isAustralia && biomeId === 'mediterranean') {
    return {
      lr: 126,
      lg: 132,
      lb: 74,
      patchR: 146,
      patchG: 136,
      patchB: 82,
    };
  }

  const [rawR, rawG, rawB] = parseHexColor(landColorHex);

  const grassTargetR = isAustralia ? 196 : isAridShoulder ? 186 : 114;
  const grassTargetG = isAustralia ? 174 : isAridShoulder ? 160 : 134;
  const grassTargetB = isAustralia ? 112 : isAridShoulder ? 104 : 82;

  const lr = isAustralia
    ? grassTargetR
    : isAridShoulder
      ? rawR * 0.45 + grassTargetR * 0.55
      : rawR * 0.68 + grassTargetR * 0.32;
  const lg = isAustralia
    ? grassTargetG
    : isAridShoulder
      ? rawG * 0.45 + grassTargetG * 0.55
      : Math.min(176, rawG * 0.68 + grassTargetG * 0.32);
  const lb = isAustralia
    ? grassTargetB
    : isAridShoulder
      ? rawB * 0.45 + grassTargetB * 0.55
      : Math.min(lg * 0.72, rawB * 0.68 + grassTargetB * 0.32);

  const patchR = isAustralia ? 156 : isAridShoulder ? 158 : 96;
  const patchG = isAustralia ? 142 : isAridShoulder ? 132 : 112;
  const patchB = isAustralia ? 92 : isAridShoulder ? 88 : 66;

  return { lr, lg, lb, patchR, patchG, patchB };
}

function createSterratoTexture(
  biomeId: string,
  vergeGrassRGB?: BiomeVergeGrassRGB
): THREE.CanvasTexture {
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

  // Match outer feathered grass edge to the adjacent unpaved verge apron (scaled ~0.96 for verge vertex tint)
  const edgeTint = 0.96;
  const edgeGrassR = vergeGrassRGB ? (vergeGrassRGB.lr * 0.82 + vergeGrassRGB.patchR * 0.18) * edgeTint : looseR * 0.72;
  const edgeGrassG = vergeGrassRGB ? (vergeGrassRGB.lg * 0.82 + vergeGrassRGB.patchG * 0.18) * edgeTint : looseG * 0.78;
  const edgeGrassB = vergeGrassRGB ? (vergeGrassRGB.lb * 0.82 + vergeGrassRGB.patchB * 0.18) * edgeTint : looseB * 0.65;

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
      const bladeNoise = valueNoise2DPeriodic(u * 38, v * 16, 38, 16, 229) - 0.5;

      // Organic slightly wandering compacted tire tracks at ~u=0.28 and ~u=0.72
      const wander = (valueNoise2DPeriodic(0.5, v * 3, 4, 3, 193) - 0.5) * 0.03;
      const rutL = Math.exp(-Math.pow((u - (0.28 + wander)) / 0.115, 2));
      const rutR = Math.exp(-Math.pow((u - (0.72 + wander)) / 0.115, 2));
      const compactedTrack = Math.min(1, rutL + rutR);

      // Loose sandy gravel collects gently along center spine & outer edges
      const centerRidge = Math.exp(-Math.pow((u - (0.50 + wander * 0.6)) / 0.085, 2));
      const edgeNoise =
        (valueNoise2DPeriodic(u * 8, v * 12, 8, 12, 211) - 0.5) * 0.055 +
        (grit * 0.025);
      const edgeDist = Math.min(u, 1 - u) + edgeNoise;
      const outerLoose = edgeDist < 0.17 ? smoothstep01(1 - Math.max(0, edgeDist) / 0.17) : 0;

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

      // Smooth noise-broken sandy-soil-to-grass feather along outermost ~12% margin (replaces dark lip)
      const grassFeather =
        edgeDist < 0.12 ? smoothstep01(1 - Math.max(0, edgeDist) / 0.12) : 0;
      const soilBand = Math.sin(grassFeather * Math.PI) * 0.30;

      let r = baseR * (1 - looseBlend) + looseR * looseBlend + trackLift + mottle;
      let g = baseG * (1 - looseBlend) + looseG * looseBlend + trackLift * 0.92 + mottle * 0.92;
      let b = baseB * (1 - looseBlend) + looseB * looseBlend + trackLift * 0.80 + mottle * 0.78;

      if (soilBand > 0.001) {
        r = r * (1 - soilBand) + (looseR - 22) * soilBand;
        g = g * (1 - soilBand) + (looseG - 22) * soilBand;
        b = b * (1 - soilBand) + (looseB - 20) * soilBand;
      }
      if (grassFeather > 0.001) {
        const tuftJitter = bladeNoise * 18 + fineSpeck * 10;
        const gr = edgeGrassR + tuftJitter * 0.9;
        const gg = edgeGrassG + tuftJitter * 0.95;
        const gb = edgeGrassB + tuftJitter * 0.7;
        r = r * (1 - grassFeather) + gr * grassFeather;
        g = g * (1 - grassFeather) + gg * grassFeather;
        b = b * (1 - grassFeather) + gb * grassFeather;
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

/**
 * Generates high-detail 256x256 Tro Bro Léon ribinou / narrow double-track texture:
 * two pale sandy-buff worn wheel ruts framed by a ragged grassy/mossy center strip
 * and organic encroaching turf edges blended seamlessly into the surrounding grass banks.
 */
function createRibinouTexture(
  biomeId: string,
  isAridShoulder = false,
  vergeGrassRGB?: BiomeVergeGrassRGB
): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // Compacted pale sandy wheel-rut RGB (slightly warmer ochre in arid/Tuscan biomes)
  const isWarm = isAridShoulder || biomeId === 'tuscany' || biomeId === 'mediterranean';
  const sandR = isWarm ? 208 : 206;
  const sandG = isWarm ? 190 : 196;
  const sandB = isWarm ? 150 : 168;

  // Deeper damp edge dirt/soil peeking beneath grass tufts
  const soilR = isWarm ? 152 : 128;
  const soilG = isWarm ? 132 : 114;
  const soilB = isWarm ? 94 : 84;

  // Subtle olive/moss grass center crown (unchanged)
  const centerGrassR = isAridShoulder ? 136 : 92;
  const centerGrassG = isAridShoulder ? 132 : 116;
  const centerGrassB = isAridShoulder ? 76 : 56;

  const dryStrawR = isAridShoulder ? 168 : 138;
  const dryStrawG = isAridShoulder ? 152 : 136;
  const dryStrawB = isAridShoulder ? 96 : 74;

  // Outer feathered edge matches the adjacent unpaved verge apron color precisely
  const edgeTint = 0.96;
  const edgeGrassBaseR = vergeGrassRGB ? (vergeGrassRGB.lr * 0.82 + vergeGrassRGB.patchR * 0.18) * edgeTint : centerGrassR;
  const edgeGrassBaseG = vergeGrassRGB ? (vergeGrassRGB.lg * 0.82 + vergeGrassRGB.patchG * 0.18) * edgeTint : centerGrassG;
  const edgeGrassBaseB = vergeGrassRGB ? (vergeGrassRGB.lb * 0.82 + vergeGrassRGB.patchB * 0.18) * edgeTint : centerGrassB;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;

      const wander = (valueNoise2DPeriodic(0.5, v * 3, 4, 3, 241) - 0.5) * 0.044;
      const centerPatch = valueNoise2DPeriodic(u * 14, v * 10, 14, 10, 257);
      const fineTuft = valueNoise2DPeriodic(u * 36, v * 36, 36, 36, 271);
      const streak = valueNoise2DPeriodic(u * 28, v * 6, 28, 6, 283) - 0.5;
      const grit = valueNoise2DPeriodic(u * 52, v * 52, 52, 52, 293) - 0.5;
      const pebbleRoll = deterministicNoise(x, y, 307);

      // Two clean worn sandy ruts centered at ~0.25 and ~0.75
      const rutDistL = Math.abs(u - (0.25 + wander));
      const rutDistR = Math.abs(u - (0.75 + wander));
      const nearestRut = Math.min(rutDistL, rutDistR);
      const rutClean = smoothstep01(1 - Math.max(0, (nearestRut - 0.065) / 0.11));

      // Ragged mossy/grassy center ridge running down u ≈ 0.50 (kept subtle as-is)
      const centerDist = Math.abs(u - (0.50 + wander * 0.85));
      const centerShape =
        centerDist < 0.165 ? smoothstep01(1 - Math.max(0, (centerDist - 0.03) / 0.135)) : 0;
      const centerMaskRaw = centerShape * (0.48 + 0.68 * centerPatch + 0.25 * (fineTuft - 0.5));
      const centerGrass = Math.max(0, Math.min(1, (centerMaskRaw - 0.24) / 0.42));

      // Feathered sandy-soil-to-grass blend across the outermost ~16% on each side
      const edgeNoise = (centerPatch - 0.5) * 0.075 + (fineTuft - 0.5) * 0.04;
      const edgeDist = Math.min(u, 1 - u) + edgeNoise;
      const edgeGrass = edgeDist < 0.16 ? smoothstep01(1 - Math.max(0, edgeDist) / 0.16) : 0;

      const grassMask = Math.max(centerGrass, edgeGrass);
      const soilRim = Math.max(
        0,
        Math.min(
          1,
          centerGrass * (1 - centerGrass) * 3.1 +
            edgeGrass * (1 - edgeGrass) * 2.2 +
            (1 - rutClean) * 0.16 * (1 - grassMask)
        )
      );

      // Tiny sandy pebbles & grit along wheel ruts
      let pebbleShade = 0;
      if (grassMask < 0.45) {
        if (pebbleRoll > 0.91) pebbleShade = 15;
        else if (pebbleRoll < 0.08) pebbleShade = -18;
      }

      const rutLift = rutClean * 10;
      const sandMottle = streak * 10 + grit * 14 + pebbleShade;
      let r = sandR * (1 - soilRim * 0.52) + soilR * (soilRim * 0.52) + rutLift + sandMottle;
      let g = sandG * (1 - soilRim * 0.52) + soilG * (soilRim * 0.52) + rutLift * 0.92 + sandMottle * 0.93;
      let b = sandB * (1 - soilRim * 0.52) + soilB * (soilRim * 0.52) + rutLift * 0.80 + sandMottle * 0.84;

      // Apply subtle mossy center grass first
      if (centerGrass > 0.001) {
        const strawMix = Math.max(0, Math.min(1, fineTuft * 1.15 - 0.32));
        const bladeJitter = (deterministicNoise(x, y, 319) - 0.5) * 26;
        const gr = centerGrassR * (1 - strawMix) + dryStrawR * strawMix + bladeJitter * 0.7;
        const gg = centerGrassG * (1 - strawMix) + dryStrawG * strawMix + bladeJitter * 0.85;
        const gb = centerGrassB * (1 - strawMix) + dryStrawB * strawMix + bladeJitter * 0.55;
        r = r * (1 - centerGrass) + gr * centerGrass;
        g = g * (1 - centerGrass) + gg * centerGrass;
        b = b * (1 - centerGrass) + gb * centerGrass;
      }

      // Apply feathered outer dirt-to-grass edge matching the adjacent unpaved verge
      if (edgeGrass > 0.001) {
        const bladeJitter = (deterministicNoise(x, y, 331) - 0.5) * 20;
        const er = edgeGrassBaseR + (fineTuft - 0.5) * 16 + bladeJitter * 0.65;
        const eg = edgeGrassBaseG + (fineTuft - 0.5) * 16 + bladeJitter * 0.75;
        const eb = edgeGrassBaseB + (fineTuft - 0.5) * 12 + bladeJitter * 0.50;
        r = r * (1 - edgeGrass) + er * edgeGrass;
        g = g * (1 - edgeGrass) + eg * edgeGrass;
        b = b * (1 - edgeGrass) + eb * edgeGrass;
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

/**
 * Generates high-detail 256x256 biome-colored verge shoulder texture:
 * dusty crushed-gravel lip hugging the tarmac edge (u ~ 0..0.11) with an organic
 * noise-broken grass-root transition into rich mottled grassland/bushland (u ~ 0.12..1.0)
 * that harmonizes seamlessly with the adjacent Tier 1 terrain mesh.
 */
function createVergeTexture(
  landColorHex: string,
  isAridShoulder = false,
  isAustralia = false,
  omitGravelLip = false,
  biomeId?: string
): THREE.CanvasTexture {
  const size = 256;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d')!;
  const isNorthernClassics = biomeId === 'northern-classics';
  const { lr, lg, lb, patchR, patchG, patchB } = computeBiomeVergeGrassRGB(
    landColorHex,
    isAridShoulder,
    isAustralia,
    biomeId
  );

  const isDesertHardpan = isAridShoulder && !isAustralia && biomeId === 'desert';
  // Compacted dusty limestone / warm reddish-ochre hardpan shoulder right outside white edge line
  const gravelBaseR = isAustralia ? 194 : isDesertHardpan ? 178 : isAridShoulder ? 186 : 144;
  const gravelBaseG = isAustralia ? 176 : isDesertHardpan ? 136 : isAridShoulder ? 160 : 132;
  const gravelBaseB = isAustralia ? 142 : isDesertHardpan ? 100 : isAridShoulder ? 124 : 110;

  // Soft warm soil-dust whisper hugging the inner edge of unpaved tracks (ribinou/sterrato)
  const dustR = isAustralia ? 182 : isDesertHardpan ? 168 : isAridShoulder ? 174 : 142;
  const dustG = isAustralia ? 166 : isDesertHardpan ? 128 : isAridShoulder ? 148 : 130;
  const dustB = isAustralia ? 124 : isDesertHardpan ? 92 : isAridShoulder ? 108 : 96;

  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1); // 0 = inner edge near road, 1 = outer 16m verge edge

      const broadPatch = valueNoise2DPeriodic(u * 5, v * 6, 5, 6, 199) - 0.5;
      const medClump = valueNoise2DPeriodic(u * 14, v * 16, 14, 16, 211) - 0.5;
      const bladeStreak = valueNoise2DPeriodic(u * 42, v * 14, 42, 14, 229) - 0.5;
      const fineGrit = deterministicNoise(x, y, 241) - 0.5;
      const pebbleRoll = deterministicNoise(x, y, 251);

      // Outer grass & bushland mottling (warm straw vs sage/earth pockets + directional blade grain)
      const patchMix = smoothstep01((broadPatch + medClump * 0.55 + 0.18) * 1.45);
      const strawHighlight =
        (isAustralia || isAridShoulder) && u > 0.12 && u < 0.55
          ? smoothstep01(1 - Math.abs(u - 0.28) / 0.26) * 12
          : 0;
      const tuftDelta =
        broadPatch * 18 + medClump * 18 + bladeStreak * 18 + fineGrit * 12 + (pebbleRoll > 0.90 ? 11 : 0);

      let br = lr * (1 - patchMix * 0.42) + patchR * (patchMix * 0.42) + tuftDelta + strawHighlight;
      let bg = lg * (1 - patchMix * 0.42) + patchG * (patchMix * 0.42) + tuftDelta * 0.96 + strawHighlight * 0.88;
      let bb = lb * (1 - patchMix * 0.42) + patchB * (patchMix * 0.42) + tuftDelta * 0.74 + strawHighlight * 0.42;

      const idx = (y * size + x) * 4;
      if (omitGravelLip) {
        // Continuous organic grass all the way to u=0 with only a faint feathered soil whisper
        const edgeWave =
          (valueNoise2DPeriodic(0.3, v * 7, 4, 7, 263) - 0.5) * 0.032 +
          (valueNoise2DPeriodic(0.7, v * 19, 4, 19, 277) - 0.5) * 0.018;
        const dustSpan = 0.07 + edgeWave;
        const dustFade = u < dustSpan ? (1 - smoothstep01(u / Math.max(0.01, dustSpan))) * 0.18 : 0;
        const dr = dustR + medClump * 12 + fineGrit * 10;
        const dg = dustG + medClump * 11 + fineGrit * 9;
        const db = dustB + medClump * 9 + fineGrit * 8;
        data[idx] = clampByte(br * (1 - dustFade) + dr * dustFade);
        data[idx + 1] = clampByte(bg * (1 - dustFade) + dg * dustFade);
        data[idx + 2] = clampByte(bb * (1 - dustFade) + db * dustFade);
        data[idx + 3] = 255;
        continue;
      }

      // Organic wavy boundary between dusty gravel shoulder and encroaching grass
      // (tighter on Northern Classics so spring grass hugs the pavé/road edge)
      const edgeWave =
        (valueNoise2DPeriodic(0.3, v * 7, 4, 7, 263) - 0.5) * 0.048 +
        (valueNoise2DPeriodic(0.7, v * 19, 4, 19, 277) - 0.5) * 0.026;
      const gravelEnd =
        (isNorthernClassics ? 0.032 : isDesertHardpan ? 0.145 : 0.095) +
        edgeWave * (isNorthernClassics ? 0.5 : 1.0);
      const gravelFade = isNorthernClassics ? 0.055 : isDesertHardpan ? 0.13 : 0.095;
      const gravelBlend =
        u <= gravelEnd
          ? 1.0
          : u < gravelEnd + gravelFade
            ? 1.0 - smoothstep01((u - gravelEnd) / gravelFade)
            : 0.0;

      // Gravel pebble texture with scattered pale limestone / darker grit specks
      let pebbleShade = 0;
      if (pebbleRoll > 0.89) pebbleShade = 16;
      else if (pebbleRoll < 0.11) pebbleShade = -16;
      const gr = gravelBaseR + medClump * 16 + fineGrit * 16 + pebbleShade;
      const gg = gravelBaseG + medClump * 14 + fineGrit * 15 + pebbleShade * 0.94;
      const gb = gravelBaseB + medClump * 12 + fineGrit * 12 + pebbleShade * 0.84;

      // Recessed dirt/root transition band right along the grass-gravel seam
      const seamWeight = isNorthernClassics ? 0.24 : 0.30;
      const seamBand = Math.exp(-Math.pow((u - (gravelEnd + 0.035)) / 0.042, 2));
      br = br * (1 - seamBand * seamWeight) + (gravelBaseR - 42) * (seamBand * seamWeight);
      bg = bg * (1 - seamBand * seamWeight) + (gravelBaseG - 44) * (seamBand * seamWeight);
      bb = bb * (1 - seamBand * seamWeight) + (gravelBaseB - 42) * (seamBand * seamWeight);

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
  if (roadType === 'ribinou') return 3;
  return 0;
}

function collectCoursePinDistances(course: CourseRoute): number[] {
  const pins: number[] = [];
  if (Array.isArray(course.sectors)) {
    for (let i = 0; i < course.sectors.length; i++) {
      const s = course.sectors[i];
      const isOffTarmac =
        s.roadType === 'cobbles' || s.roadType === 'sterrato' || s.roadType === 'ribinou';
      if (Number.isFinite(s.startKm)) {
        const sm = s.startKm * 1000;
        pins.push(sm);
        if (isOffTarmac) {
          pins.push(sm - SURFACE_TRANSITION_APPROACH_M);
          pins.push(sm - SURFACE_TRANSITION_APPROACH_M * 0.5);
          pins.push(sm - 4);
          pins.push(sm + SURFACE_TRANSITION_SETTLE_M);
        }
      }
      if (Number.isFinite(s.endKm)) {
        const em = s.endKm * 1000;
        pins.push(em);
        if (isOffTarmac) {
          pins.push(em - SURFACE_TRANSITION_SETTLE_M);
          pins.push(em + 4);
          pins.push(em + SURFACE_TRANSITION_APPROACH_M * 0.5);
          pins.push(em + SURFACE_TRANSITION_APPROACH_M);
        }
      }
    }
  }
  return pins;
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
const ROAD_CROSS_COS: readonly number[] = [
  1.0,
  Math.cos(Math.PI * 0.25),
  0.0,
  Math.cos(Math.PI * 0.75),
  -1.0,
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
  stations: AdaptiveRoadStations3D,
  startRow: number,
  endRow: number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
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
  const normals = new Float32Array(localRows * vertsPerRow * 3);
  const uvs = new Float32Array(localRows * vertsPerRow * 2);

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();

  for (let localRow = 0; localRow < localRows; localRow++) {
    const gRow = startRow + localRow;
    const distM = dists[gRow];
    const px = stations.posX[gRow];
    const py = stations.posY[gRow];
    const pz = stations.posZ[gRow];
    const rx = stations.rightX[gRow];
    const rz = stations.rightZ[gRow];
    const ux = stations.upX[gRow];
    const uy = stations.upY[gRow];
    const uz = stations.upZ[gRow];

    sampleRoadProfileAtDistance(distM, course, profile);
    computeHairpinCrossSectionLimits(
      stations.localCurvature[gRow],
      profile.halfWidthM,
      ROAD_EDGE_LINE_INSET_M,
      GUARDRAIL_SHOULDER_OFFSET_M,
      VERGE_WIDTH_METERS,
      hairpinLimits
    );

    const leftHalfW = hairpinLimits.leftRoadHalfW;
    const rightHalfW = hairpinLimits.rightRoadHalfW;
    const crownH = profile.crownHeightM;
    const crossingLift = spline.getCrossingSecondaryLiftAtDistance(distM);
    const baseSurfaceY = py + ROAD_SURFACE_ELEV_M + crossingLift;
    const vCoord = stations.arcLengthM[gRow] / ROAD_TILE_LENGTH_METERS;

    for (let k = 0; k < vertsPerRow; k++) {
      const u = ROAD_CROSS_U[k];
      const lat =
        k <= 2
          ? -leftHalfW * (1 - k * 0.5)
          : rightHalfW * ((k - 2) * 0.5);
      const crownY = ROAD_CROSS_SIN[k] * crownH;

      const vIdx = localRow * vertsPerRow + k;
      const pIdx = vIdx * 3;
      positions[pIdx] = px + rx * lat + ux * crownY;
      positions[pIdx + 1] = baseSurfaceY + uy * crownY;
      positions[pIdx + 2] = pz + rz * lat + uz * crownY;

      // Analytical surface normal tilted by crown slope along right axis (zero segment seam jumps)
      const sideW = k < 2 ? leftHalfW : k > 2 ? rightHalfW : 0.5 * (leftHalfW + rightHalfW);
      const dYdLat = crownH > 1e-5 ? ROAD_CROSS_COS[k] * crownH * (Math.PI * 0.5 / Math.max(0.5, sideW)) : 0;
      let nx = ux - rx * dYdLat;
      let ny = uy;
      let nz = uz - rz * dYdLat;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      normals[pIdx] = nx / nLen;
      normals[pIdx + 1] = ny / nLen;
      normals[pIdx + 2] = nz / nLen;

      const uvIdx = vIdx * 2;
      uvs[uvIdx] = u;
      uvs[uvIdx + 1] = vCoord;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  for (let g = 0; g < groups.length; g++) {
    geom.addGroup(groups[g].start, groups[g].count, groups[g].matIdx);
  }
  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
  geom.computeBoundingSphere();
  return geom;
}

export const V2_GRAVEL_LIP_WIDTH_M = 0.55;
export const V2_GRAVEL_LIP_DROP_M = 0.05;
export const V2_EARTH_TAPER_MID_OUT_M = 0.90;
export const V2_EARTH_TAPER_MID_DROP_M = 0.18;
export const V2_EARTH_TAPER_OUT_M = 1.25;
export const V2_EARTH_TAPER_DROP_M = 0.45;
export const V2_SAFETY_TUCK_OUT_M = 1.45;
export const V2_SAFETY_TUCK_DROP_M = 1.80;
export const V2_MAX_SKIRT_DEPTH_M = 28.0;
export const V2_SKIRT_BATTER_SLOPE = 0.22;
export const V2_SKIRT_MAX_BATTER_RUN_M = 4.5;
export const V2_URBAN_CURB_HEIGHT_M = 0.12;
export const V2_URBAN_SIDEWALK_WIDTH_M = 1.25;

function isCourseTunnelAtDistance(course: CourseRoute, distM: number): boolean {
  const spans = course.structureSpans;
  if (!spans || spans.length === 0) return false;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    if (s.type === 'tunnel' && distM >= s.startM && distM <= s.endM) {
      return true;
    }
  }
  return false;
}

/**
 * Builds one continuous, opaque V2-only terrain-rooted battered shoulder & retaining wall profile
 * off both edges of the road ribbon (skipping bridges and tunnels):
 *   1. Rural: tight matte crushed-gravel lip (0.0 -> 0.55 m outside white line, -0.05 m drop)
 *      and smooth ground-plunging verge tuck (0.55 -> 1.25 m, curving -0.05 -> -0.18 -> -0.45 m).
 *   2. Town/Urban (`aUrbanMix` driven by live V2 urban splat): smoothly morphs the exact same
 *      5-vertex profile into a gutter seam, raised `+0.12 m` granite curbstone (`0.14..0.34 m`),
 *      and level `1.25 m` weathered concrete sidewalk slab with zero extra draw calls.
 *   3. Battered terrain-rooted retaining wall / safety curtain dropping `skirtDepth`
 *      (`clamp(max(1.8, (roadY - terrainEdgeY) + 2.2), 1.8, 28.0)`) with a ~10-12 deg outward
 *      batter (`outwardRun = min(skirtDepth * 0.22, 4.5)`), anchored firmly below the hillside.
 * Uses clean world-scale UVs (`uv.x = lateralM`, `uv.y = arcLengthM`, `aWallDropM = dropM`)
 * so tall cliff retaining walls never stretch vertically.
 */
export function buildV2EmbankmentSkirtChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  startRow: number,
  endRow: number,
  bridgeSpanChecker?: (distM: number) => boolean,
  terrainSampler?: ((x: number, z: number) => number | null) | null,
  statsOut?: { maxSkirtDepthM: number },
  urbanSampler?: ((x: number, z: number) => number) | null
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  // Per side per row: 5 vertices = [edgeIn(0m), lipOut(0.55m), tuckMid(0.90m), tuckOut(1.25m), batteredBase]
  const vertsPerSide = 5;
  const vertsPerRow = vertsPerSide * 2;
  const quadsPerSide = vertsPerSide - 1;
  const segCount = localRows - 1;
  // 4 quads per side * 2 sides * 6 indices = 48 indices per segment
  const maxIndices = new Uint32Array(segCount * quadsPerSide * 2 * 6);
  let out = 0;

  for (let localSeg = 0; localSeg < segCount; localSeg++) {
    const gSeg = startRow + localSeg;
    if (shouldSkipSecondarySegment(spline, dists, gSeg)) continue;
    const midD = 0.5 * (dists[gSeg] + dists[gSeg + 1]);
    const canonicalD =
      spline.hasWrappedLeadOut && spline.circuitLoopLengthM > 0
        ? spline.mapToCanonicalCircuitDistance(midD)
        : midD;
    if (bridgeSpanChecker && bridgeSpanChecker(canonicalD)) continue;
    if (isCourseTunnelAtDistance(course, canonicalD)) continue;

    const r0 = localSeg * vertsPerRow;
    const r1 = (localSeg + 1) * vertsPerRow;

    // Left side: quads facing outward-left & up
    for (let q = 0; q < quadsPerSide; q++) {
      const a = q;
      maxIndices[out++] = r0 + a;
      maxIndices[out++] = r1 + a;
      maxIndices[out++] = r1 + a + 1;
      maxIndices[out++] = r0 + a;
      maxIndices[out++] = r1 + a + 1;
      maxIndices[out++] = r0 + a + 1;
    }

    // Right side: quads facing outward-right & up
    for (let q = 0; q < quadsPerSide; q++) {
      const a = vertsPerSide + q;
      maxIndices[out++] = r0 + a;
      maxIndices[out++] = r0 + a + 1;
      maxIndices[out++] = r1 + a + 1;
      maxIndices[out++] = r0 + a;
      maxIndices[out++] = r1 + a + 1;
      maxIndices[out++] = r1 + a;
    }
  }
  if (out === 0) return null;

  const vertCount = localRows * vertsPerRow;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const surfaceMix = new Float32Array(vertCount); // 1.0 on sterrato/gravel sectors, 0.0 on tarmac
  const wallDropM = new Float32Array(vertCount);
  const urbanMix = new Float32Array(vertCount); // 0.0 rural verge -> 1.0 concrete curb & sidewalk

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();

  // Smoothly curving outward normals across the lip -> tuck -> battered wall (zero highlight seam)
  const makeNormPair = (lat: number, up: number): [number, number] => {
    const l = Math.hypot(lat, up) || 1;
    return [lat / l, up / l];
  };
  const n0 = makeNormPair(0.04, 0.999);
  const n1 = makeNormPair(0.16, 0.987);
  const n2 = makeNormPair(0.38, 0.925);
  const n3 = makeNormPair(0.68, 0.733);
  const n4Default = makeNormPair(0.95, 0.312);
  const n4Battered = makeNormPair(0.976, 0.218);

  // Urban curb & sidewalk normal targets (inward-upward granite curb face + level concrete walk)
  const n0Urban = makeNormPair(-0.18, 0.984);
  const n1Urban = makeNormPair(-0.32, 0.947);
  const n2Urban = makeNormPair(0.03, 0.9995);
  const n3Urban = makeNormPair(0.05, 0.9987);

  const mixNormPair = (
    a: [number, number],
    b: [number, number],
    t: number
  ): [number, number] => {
    if (t <= 0.0001) return a;
    if (t >= 0.9999) return b;
    return makeNormPair(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
  };

  const sampleSideUrbanBlend = (
    px: number,
    pz: number,
    rx: number,
    rz: number,
    sideSign: -1 | 1,
    absEdgeLat: number,
    isSterrato: number,
    skirtDepth: number
  ): number => {
    if (!urbanSampler || isSterrato > 0.5) return 0;
    const edgeOff = absEdgeLat + 0.6;
    const outerOff = absEdgeLat + 2.8;
    const uEdge = urbanSampler(px + rx * (sideSign * edgeOff), pz + rz * (sideSign * edgeOff));
    const uOuter = urbanSampler(px + rx * (sideSign * outerOff), pz + rz * (sideSign * outerOff));
    const safeEdge = Number.isFinite(uEdge) ? Math.max(0, Math.min(1, uEdge)) : 0;
    const safeOuter = Number.isFinite(uOuter) ? Math.max(0, Math.min(1, uOuter)) : 0;
    const raw = Math.max(safeEdge, safeOuter * 0.92);
    if (raw <= 0.35) return 0;
    const t = Math.max(0, Math.min(1, (raw - 0.35) / 0.37));
    let blend = t * t * (3 - 2 * t);
    // Steep alpine cliff retaining walls (>3.2m drop) stay stone masonry rather than sidewalks
    if (skirtDepth > 3.2) {
      const cliffFade = Math.max(0, Math.min(1, (5.5 - skirtDepth) / 2.3));
      blend *= cliffFade * cliffFade * (3 - 2 * cliffFade);
    }
    return blend;
  };

  const resolveSkirtMetrics = (
    px: number,
    pz: number,
    rx: number,
    rz: number,
    topY: number,
    sideSign: -1 | 1,
    absEdgeLat: number,
    hairpinMaxOutM: number
  ): { skirtDepth: number; botOutM: number; baseShade: number; botNorm: [number, number] } => {
    let skirtDepth = V2_SAFETY_TUCK_DROP_M;
    if (terrainSampler) {
      const sampleOffsetM = absEdgeLat + 2.0;
      const sx = px + rx * (sideSign * sampleOffsetM);
      const sz = pz + rz * (sideSign * sampleOffsetM);
      const terrainEdgeY = terrainSampler(sx, sz);
      if (typeof terrainEdgeY === 'number' && Number.isFinite(terrainEdgeY)) {
        const computed = topY - terrainEdgeY + 2.2;
        skirtDepth = Math.max(
          V2_SAFETY_TUCK_DROP_M,
          Math.min(V2_MAX_SKIRT_DEPTH_M, computed)
        );
      }
    }
    if (statsOut && skirtDepth > statsOut.maxSkirtDepthM) {
      statsOut.maxSkirtDepthM = skirtDepth;
    }
    const outwardRun = Math.min(skirtDepth * V2_SKIRT_BATTER_SLOPE, V2_SKIRT_MAX_BATTER_RUN_M);
    const unclampedBotOutM = Math.max(V2_SAFETY_TUCK_OUT_M, V2_EARTH_TAPER_OUT_M + outwardRun);
    const safeCapM = Math.max(V2_EARTH_TAPER_OUT_M + 0.15, hairpinMaxOutM);
    const botOutM = Math.min(unclampedBotOutM, safeCapM);
    const baseShade = Math.max(0.56, 0.80 - skirtDepth * 0.014);
    const botNorm = skirtDepth > 2.6 ? n4Battered : n4Default;
    return { skirtDepth, botOutM, baseShade, botNorm };
  };

  for (let localRow = 0; localRow < localRows; localRow++) {
    const gRow = startRow + localRow;
    const distM = dists[gRow];
    const px = stations.posX[gRow];
    const py = stations.posY[gRow];
    const pz = stations.posZ[gRow];
    const rx = stations.rightX[gRow];
    const rz = stations.rightZ[gRow];
    const ux = stations.upX[gRow];
    const uy = stations.upY[gRow];
    const uz = stations.upZ[gRow];

    sampleRoadProfileAtDistance(distM, course, profile);
    const isSterrato = resolveSurfaceIndex(distM, course) === 2 ? 1.0 : 0.0;
    computeHairpinCrossSectionLimits(
      stations.localCurvature[gRow],
      profile.halfWidthM,
      ROAD_EDGE_LINE_INSET_M,
      GUARDRAIL_SHOULDER_OFFSET_M,
      VERGE_WIDTH_METERS,
      hairpinLimits
    );

    const crossingLift = spline.getCrossingSecondaryLiftAtDistance(distM);
    const topY = py + ROAD_SURFACE_ELEV_M + crossingLift - 0.01;
    const lipOutY = topY - V2_GRAVEL_LIP_DROP_M;
    const tuckMidY = topY - V2_EARTH_TAPER_MID_DROP_M;
    const tuckOutY = topY - V2_EARTH_TAPER_DROP_M;
    const vCoord = stations.arcLengthM[gRow];

    const makeNormal = (sideSign: -1 | 1, pair: [number, number]): [number, number, number] => {
      const nx = sideSign * rx * pair[0] + ux * pair[1];
      const ny = uy * pair[1];
      const nz = sideSign * rz * pair[0] + uz * pair[1];
      const len = Math.hypot(nx, ny, nz) || 1;
      return [nx / len, ny / len, nz / len];
    };

    const baseV = localRow * vertsPerRow;
    const setV = (
      idx: number,
      lat: number,
      y: number,
      n: [number, number, number],
      shade: number,
      uDistM: number,
      dropM: number,
      uMix: number
    ) => {
      const p3 = idx * 3;
      positions[p3] = px + rx * lat;
      positions[p3 + 1] = y;
      positions[p3 + 2] = pz + rz * lat;
      normals[p3] = n[0];
      normals[p3 + 1] = n[1];
      normals[p3 + 2] = n[2];
      colors[p3] = shade;
      colors[p3 + 1] = shade;
      colors[p3 + 2] = shade;
      const u2 = idx * 2;
      uvs[u2] = uDistM;
      uvs[u2 + 1] = vCoord;
      surfaceMix[idx] = isSterrato;
      wallDropM[idx] = dropM;
      urbanMix[idx] = uMix;
    };

    const leftAbsEdgeLat = Math.max(0.5, hairpinLimits.leftRoadHalfW - 0.10);
    const rightAbsEdgeLat = Math.max(0.5, hairpinLimits.rightRoadHalfW - 0.10);
    const leftEdgeLat = -leftAbsEdgeLat;
    const rightEdgeLat = rightAbsEdgeLat;

    const leftMetrics = resolveSkirtMetrics(
      px,
      pz,
      rx,
      rz,
      topY,
      -1,
      leftAbsEdgeLat,
      hairpinLimits.leftMaxVergeReachM
    );
    const rightMetrics = resolveSkirtMetrics(
      px,
      pz,
      rx,
      rz,
      topY,
      1,
      rightAbsEdgeLat,
      hairpinLimits.rightMaxVergeReachM
    );

    const leftUrban = sampleSideUrbanBlend(
      px,
      pz,
      rx,
      rz,
      -1,
      leftAbsEdgeLat,
      isSterrato,
      leftMetrics.skirtDepth
    );
    const rightUrban = sampleSideUrbanBlend(
      px,
      pz,
      rx,
      rz,
      1,
      rightAbsEdgeLat,
      isSterrato,
      rightMetrics.skirtDepth
    );

    const writeSide = (
      startIdx: number,
      sideSign: -1 | 1,
      edgeLat: number,
      metrics: { skirtDepth: number; botOutM: number; baseShade: number; botNorm: [number, number] },
      u: number
    ) => {
      const curbTopY = topY + V2_URBAN_CURB_HEIGHT_M;
      const out1 = V2_GRAVEL_LIP_WIDTH_M + (0.14 - V2_GRAVEL_LIP_WIDTH_M) * u;
      const out2 = V2_EARTH_TAPER_MID_OUT_M + (0.34 - V2_EARTH_TAPER_MID_OUT_M) * u;
      const out3 = V2_EARTH_TAPER_OUT_M + (V2_URBAN_SIDEWALK_WIDTH_M - V2_EARTH_TAPER_OUT_M) * u;

      const y0 = topY - 0.012 * u;
      const y1 = lipOutY + (curbTopY - lipOutY) * u;
      const y2 = tuckMidY + (curbTopY - tuckMidY) * u;
      const y3 = tuckOutY + (curbTopY - 0.015 - tuckOutY) * u;

      const drop1 = V2_GRAVEL_LIP_DROP_M * (1 - u);
      const drop2 = V2_EARTH_TAPER_MID_DROP_M * (1 - u);
      const drop3 = V2_EARTH_TAPER_DROP_M + (0.04 - V2_EARTH_TAPER_DROP_M) * u;

      setV(startIdx + 0, edgeLat, y0, makeNormal(sideSign, mixNormPair(n0, n0Urban, u)), 0.95, 0.0, 0.0, u);
      setV(
        startIdx + 1,
        edgeLat + sideSign * out1,
        y1,
        makeNormal(sideSign, mixNormPair(n1, n1Urban, u)),
        0.98 + 0.02 * u,
        out1,
        drop1,
        u
      );
      setV(
        startIdx + 2,
        edgeLat + sideSign * out2,
        y2,
        makeNormal(sideSign, mixNormPair(n2, n2Urban, u)),
        0.96 + 0.03 * u,
        out2,
        drop2,
        u
      );
      setV(
        startIdx + 3,
        edgeLat + sideSign * out3,
        y3,
        makeNormal(sideSign, mixNormPair(n3, n3Urban, u)),
        0.90 + 0.06 * u,
        out3,
        drop3,
        u
      );
      setV(
        startIdx + 4,
        edgeLat + sideSign * metrics.botOutM,
        topY - metrics.skirtDepth,
        makeNormal(sideSign, metrics.botNorm),
        metrics.baseShade,
        metrics.botOutM,
        metrics.skirtDepth,
        u * 0.65
      );
    };

    writeSide(baseV + 0, -1, leftEdgeLat, leftMetrics, leftUrban);
    writeSide(baseV + 5, 1, rightEdgeLat, rightMetrics, rightUrban);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aSurfaceMix', new THREE.BufferAttribute(surfaceMix, 1));
  geom.setAttribute('aWallDropM', new THREE.BufferAttribute(wallDropM, 1));
  geom.setAttribute('aUrbanMix', new THREE.BufferAttribute(urbanMix, 1));
  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds crisp white edge lines and dashed centerline strips from the EXACT same
 * adaptive station array as the tarmac ribbon (`+ROAD_MARKING_Y_OFFSET_M` vertical lift
 * plus `polygonOffset`, strict arc-length `V` UVs so dashes never squish on curves).
 */
/**
 * Computes World Engine V2 width-adaptive lane marking visibility (`0..1`):
 *  - Narrow country lanes (`<= 5.5 m`): no centerline dash (`0.0`), very faint weathered edge paint (`0.16`).
 *  - Standard rural country roads (`~6.0..7.6 m`, e.g. French D-roads): subtle sun-faded markings (`0.22..0.38`)
 *    instead of stark highway stripes.
 *  - Wide highways / arterials (`>= 8.2 m`) or urban roads: crisp standard markings (`0.84..0.92`).
 */
export function computeV2RoadMarkingVisibility(
  fullWidthM: number,
  isUrban = false
): { centerOpacity: number; edgeOpacity: number } {
  const w = Number.isFinite(fullWidthM) ? fullWidthM : ROAD_WIDTH_METERS;
  if (isUrban) {
    const urbanW = smoothstep01((w - 4.8) / 2.2);
    return {
      centerOpacity: 0.45 + urbanW * 0.43,
      edgeOpacity: 0.52 + urbanW * 0.36,
    };
  }
  if (w <= 5.5) {
    return { centerOpacity: 0.0, edgeOpacity: 0.16 };
  }
  if (w < 7.6) {
    // Narrow-to-medium rural lane ramp: keeps D-roads subtle and weathered
    const t = smoothstep01((w - 5.5) / 2.1);
    return {
      centerOpacity: t * 0.24,
      edgeOpacity: 0.16 + t * 0.22,
    };
  }
  // Wide regional highways / multi-lane arterials (7.6m -> 8.6m+)
  const wideT = smoothstep01((w - 7.6) / 1.0);
  return {
    centerOpacity: 0.24 + wideT * 0.64,
    edgeOpacity: 0.38 + wideT * 0.50,
  };
}

function buildRoadMarkingsChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  startRow: number,
  endRow: number,
  urbanSampler?: (x: number, z: number) => number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const vertsPerRow = 6; // [leftEdgeL, leftEdgeR, centerL, centerR, rightEdgeL, rightEdgeR]
  const stripsPerSeg = 3;
  const segCount = localRows - 1;
  const maxIndices = new Uint32Array(segCount * stripsPerSeg * 6);
  const hasJunctions = spline.roadJunctions.length > 0;

  let out = 0;
  for (let localSeg = 0; localSeg < segCount; localSeg++) {
    const globalSeg = startRow + localSeg;
    if (shouldSkipSecondarySegment(spline, dists, globalSeg)) {
      continue;
    }
    const midDist = 0.5 * (dists[globalSeg] + dists[globalSeg + 1]);
    if (resolveSurfaceIndex(midDist, course) !== 0) {
      continue; // tarmac markings only (skip cobbles & sterrato)
    }
    if (spline.isNearCrossingAtDistance(midDist, 10.0)) {
      continue;
    }
    if (hasJunctions) {
      const mx = 0.5 * (stations.posX[globalSeg] + stations.posX[globalSeg + 1]);
      const mz = 0.5 * (stations.posZ[globalSeg] + stations.posZ[globalSeg + 1]);
      if (spline.isPointInJunctionFootprint(mx, mz, -0.5)) {
        continue;
      }
    }

    const row0 = localSeg * vertsPerRow;
    const row1 = (localSeg + 1) * vertsPerRow;
    for (let s = 0; s < stripsPerSeg; s++) {
      const a0 = row0 + s * 2;
      const b0 = a0 + 1;
      const a1 = row1 + s * 2;
      const b1 = a1 + 1;
      maxIndices[out++] = a0;
      maxIndices[out++] = b0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a0;
      maxIndices[out++] = b1;
      maxIndices[out++] = a1;
    }
  }

  if (out === 0) return null;

  const positions = new Float32Array(localRows * vertsPerRow * 3);
  const normals = new Float32Array(localRows * vertsPerRow * 3);
  const uvs = new Float32Array(localRows * vertsPerRow * 2);
  const markingAlphas = new Float32Array(localRows * vertsPerRow);

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();
  const edgeHalfW = ROAD_EDGE_LINE_WIDTH_M * 0.5;
  const centerHalfW = ROAD_CENTER_LINE_WIDTH_M * 0.5;
  const latOffsets = new Float64Array(vertsPerRow);
  const stripUCoords: readonly number[] = [0.08, 0.36, 0.64, 0.92, 0.08, 0.36];

  for (let localRow = 0; localRow < localRows; localRow++) {
    const gRow = startRow + localRow;
    const distM = dists[gRow];
    const px = stations.posX[gRow];
    const py = stations.posY[gRow];
    const pz = stations.posZ[gRow];
    const rx = stations.rightX[gRow];
    const rz = stations.rightZ[gRow];
    const ux = stations.upX[gRow];
    const uy = stations.upY[gRow];
    const uz = stations.upZ[gRow];

    sampleRoadProfileAtDistance(distM, course, profile);
    computeHairpinCrossSectionLimits(
      stations.localCurvature[gRow],
      profile.halfWidthM,
      ROAD_EDGE_LINE_INSET_M,
      GUARDRAIL_SHOULDER_OFFSET_M,
      VERGE_WIDTH_METERS,
      hairpinLimits
    );

    const fullWidthM = hairpinLimits.leftRoadHalfW + hairpinLimits.rightRoadHalfW;
    const isUrbanRow = urbanSampler ? urbanSampler(px, pz) > 0.45 : false;
    const vis = computeV2RoadMarkingVisibility(fullWidthM, isUrbanRow);

    const leftCenter = -(hairpinLimits.leftRoadHalfW - hairpinLimits.leftEdgeInsetM);
    const rightCenter = hairpinLimits.rightRoadHalfW - hairpinLimits.rightEdgeInsetM;
    const scaledLeftHalf =
      edgeHalfW * (hairpinLimits.leftRoadHalfW / Math.max(0.5, profile.halfWidthM));
    const scaledRightHalf =
      edgeHalfW * (hairpinLimits.rightRoadHalfW / Math.max(0.5, profile.halfWidthM));

    latOffsets[0] = leftCenter - scaledLeftHalf;
    latOffsets[1] = leftCenter + scaledLeftHalf;
    latOffsets[2] = -centerHalfW;
    latOffsets[3] = centerHalfW;
    latOffsets[4] = rightCenter - scaledRightHalf;
    latOffsets[5] = rightCenter + scaledRightHalf;

    const crossingLift = spline.getCrossingSecondaryLiftAtDistance(distM);
    const baseSurfaceY = py + ROAD_SURFACE_ELEV_M + crossingLift + ROAD_MARKING_Y_OFFSET_M;
    const vCoord = stations.arcLengthM[gRow] / CENTER_DASH_CYCLE_M;
    const crownH = profile.crownHeightM;

    for (let k = 0; k < vertsPerRow; k++) {
      const lat = latOffsets[k];
      const sideW = lat < 0 ? hairpinLimits.leftRoadHalfW : hairpinLimits.rightRoadHalfW;
      const crownY = sampleRoadCrownElevationOffset(lat, sideW, crownH);

      const vIdx = localRow * vertsPerRow + k;
      const pIdx = vIdx * 3;
      positions[pIdx] = px + rx * lat + ux * crownY;
      positions[pIdx + 1] = baseSurfaceY + uy * crownY;
      positions[pIdx + 2] = pz + rz * lat + uz * crownY;

      normals[pIdx] = ux;
      normals[pIdx + 1] = uy;
      normals[pIdx + 2] = uz;

      const uvIdx = vIdx * 2;
      uvs[uvIdx] = stripUCoords[k];
      uvs[uvIdx + 1] = vCoord;

      markingAlphas[vIdx] = k === 2 || k === 3 ? vis.centerOpacity : vis.edgeOpacity;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aMarkingAlpha', new THREE.BufferAttribute(markingAlphas, 1));
  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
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
  normalVergeReachM: Float32Array;
}

interface RetainingWallRowState {
  left: RetainingWallSideRowState;
  right: RetainingWallSideRowState;
}

/**
 * Probes carved terrain around an outer skirt vertex (at the vertex itself plus slight outward
 * and inward offsets) and returns the lowest finite height so 20m Tier 1 diagonal triangle sag
 * never opens a visible slit underneath sidewalk or retaining-wall outer lips.
 */
function sampleSafeSkirtFloorY(
  carvedTerrainSampler: ((x: number, z: number) => number) | undefined,
  vx: number,
  vz: number,
  outX: number,
  outZ: number
): number {
  if (!carvedTerrainSampler) return NaN;
  let minY = NaN;
  const s0 = carvedTerrainSampler(vx, vz);
  if (Number.isFinite(s0)) minY = s0;
  const sOut = carvedTerrainSampler(vx + outX * 3.0, vz + outZ * 3.0);
  if (Number.isFinite(sOut) && (Number.isNaN(minY) || sOut < minY)) minY = sOut;
  const sIn = carvedTerrainSampler(vx - outX * 2.0, vz - outZ * 2.0);
  if (Number.isFinite(sIn) && (Number.isNaN(minY) || sIn < minY)) minY = sIn;
  return minY;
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
  stations: AdaptiveRoadStations3D,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number
): RetainingWallRowState {
  const dists = stations.distM;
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
      normalVergeReachM: new Float32Array(rowCount),
    };
  };
  const left = makeSide();
  const right = makeSide();
  left.clearanceM.fill(Infinity);
  right.clearanceM.fill(Infinity);

  const profile = createRoadProfileSample3D();
  const sb = createSwitchbackSideSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();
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
    const px = stations.posX[row];
    const roadY = stations.posY[row];
    const pz = stations.posZ[row];
    const rx = stations.rightX[row];
    const rz = stations.rightZ[row];
    sampleRoadProfileAtDistance(d, course, profile);
    const innerW = profile.halfWidthM;
    roadYArr[row] = roadY;
    innerWArr[row] = innerW;

    const skipWall =
      spline.isFullySnappedSecondaryAtDistance(d) ||
      spline.isNearCrossingAtDistance(d, 12.0) ||
      (hasJunctions && spline.isPointInJunctionFootprint(px, pz, -1.0));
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
        const sNear = carvedTerrainSampler(px + rx * (side * 4.6), pz + rz * (side * 4.6));
        if (Number.isFinite(sNear)) carvedNearY = sNear;
        // Also probe at 6.8m where the battered wall base (p4) lands on steep cut/fill slopes
        const sBase = carvedTerrainSampler(px + rx * (side * 6.8), pz + rz * (side * 6.8));
        if (Number.isFinite(sBase) && (Number.isNaN(carvedNearY) || sBase < carvedNearY)) {
          carvedNearY = sBase;
        }
      }

      let uncarvedNearY = NaN;
      let uncarvedFarY = NaN;
      if (cliffSampler) {
        const uxNear = px + rx * (side * 5.0);
        const uzNear = pz + rz * (side * 5.0);
        const uxFar = px + rx * (side * 14.0);
        const uzFar = pz + rz * (side * 14.0);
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
          // Also populate toeFootY so any horizontal gap between the wall foot and lower road is sealed.
          const anchorRef = Math.min(
            localLowY,
            Number.isFinite(carvedNearY) ? carvedNearY : localLowY
          );
          sideState.toeFootY[row] = Math.min(localLowY - 0.15, roadY - 0.65);
          sideState.bottomY[row] = anchorRef - RETAINING_WALL_BASE_ANCHOR_DEPTH_M;
        } else {
          // Medium switchback (>9.5m gap): capped alpine masonry wall + sealed toe-slope skirt below
          const visibleFootY = Math.max(
            localLowY - 0.15,
            roadY - RETAINING_WALL_MAX_EXPOSED_SWITCHBACK_M
          );
          const anchorRef = Number.isFinite(carvedNearY)
            ? Math.min(visibleFootY, carvedNearY)
            : visibleFootY;
          sideState.toeFootY[row] = visibleFootY;
          sideState.bottomY[row] = Math.min(visibleFootY - 2.4, anchorRef - 2.4);
        }
      } else if (!skipWall && isCliffDrop) {
        if (side < 0) rawCliffLeft[row] = 1;
        else rawCliffRight[row] = 1;
        const anchorRef = Number.isFinite(carvedNearY)
          ? Math.min(cappedCliffFootY, carvedNearY)
          : cappedCliffFootY;
        sideState.toeFootY[row] = cappedCliffFootY;
        sideState.bottomY[row] = Math.min(cappedCliffFootY - 2.4, anchorRef - 2.4);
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

  // Strip isolated 1-row wall spikes (which have zero span length in buildRetainingWallChunkGeometry)
  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const sideState = sIdx === 0 ? left : right;
    for (let row = 0; row < rowCount; row++) {
      if (sideState.active[row] !== 1) continue;
      const prevActive = row > 0 && sideState.active[row - 1] === 1;
      const nextActive = row < rowCount - 1 && sideState.active[row + 1] === 1;
      if (!prevActive && !nextActive) {
        sideState.active[row] = 0;
        sideState.isSwitchback[row] = 0;
      }
    }
  }

  // Compute dynamic verge apron outer reach and wall toe-skirt reach per row and per side
  for (let row = 0; row < rowCount; row++) {
    const nominalOuterReach = Math.max(
      RETAINING_WALL_CLIPPED_VERGE_REACH_M,
      VERGE_OUTER_HALF_WIDTH_METERS - innerWArr[row]
    );
    computeHairpinCrossSectionLimits(
      stations.localCurvature[row],
      innerWArr[row],
      ROAD_EDGE_LINE_INSET_M,
      RETAINING_WALL_SHOULDER_OFFSET_M,
      nominalOuterReach,
      hairpinLimits
    );

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const sideState = sIdx === 0 ? left : right;
      const sideMaxVergeReach =
        sIdx === 0 ? hairpinLimits.leftMaxVergeReachM : hairpinLimits.rightMaxVergeReachM;
      const normalOuterReach = Math.min(nominalOuterReach, sideMaxVergeReach);
      const unclippedVergeReach =
        sideState.clearanceM[row] < 36.0
          ? Math.max(0.0, Math.min(normalOuterReach, sideState.clearanceM[row] - 0.9))
          : normalOuterReach;
      sideState.normalVergeReachM[row] = unclippedVergeReach;

      if (sideState.active[row] === 1) {
        // Retaining wall active: terminate upper shoulder strip cleanly inside stone parapet (~4.10m)
        sideState.vergeReachM[row] = Math.min(
          RETAINING_WALL_CLIPPED_VERGE_REACH_M,
          sideMaxVergeReach
        );
        // Always emit a sealed toe-slope skirt outside the retaining wall foot whenever horizontal
        // room exists (clamped cleanly before lower switchback edges and hairpin turn centers).
        if (!Number.isNaN(sideState.toeFootY[row])) {
          if (sideState.clearanceM[row] < 36.0) {
            sideState.toeReachM[row] = Math.max(
              0.0,
              Math.min(normalOuterReach, sideState.clearanceM[row] - 0.35)
            );
          } else {
            sideState.toeReachM[row] = normalOuterReach;
          }
        } else {
          sideState.toeReachM[row] = 0.0;
        }
      } else {
        sideState.vergeReachM[row] = unclippedVergeReach;
        sideState.toeReachM[row] = 0.0;
      }
    }
  }

  return { left, right };
}

function computeCrossSectionSegmentNormal(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  tx: number,
  ty: number,
  tz: number,
  fbx: number,
  fby: number,
  fbz: number
): [number, number, number] {
  const ex = bx - ax;
  const ey = by - ay;
  const ez = bz - az;
  const nx = ey * tz - ez * ty;
  const ny = ez * tx - ex * tz;
  const nz = ex * ty - ey * tx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) {
    return [fbx, fby, fbz];
  }
  return [nx / len, ny / len, nz / len];
}

function normalizeNormalPair(
  nx0: number,
  ny0: number,
  nz0: number,
  nx1: number,
  ny1: number,
  nz1: number,
  fbx: number,
  fby: number,
  fbz: number
): [number, number, number] {
  const nx = nx0 + nx1;
  const ny = ny0 + ny1;
  const nz = nz0 + nz1;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-6) {
    return [fbx, fby, fbz];
  }
  return [nx / len, ny / len, nz / len];
}

/**
 * Builds wide sloped grassy/earth verge aprons on BOTH sides of the road (to +-16m) for a single chunk,
 * dynamically hugging the road's tapered (and hairpin-clamped) edge width, using the exact same
 * AdaptiveRoadStations3D cross-section as the tarmac ribbon, split urban curb crest normals,
 * arc-length UVs, and smooth analytical curve normals.
 */
function buildVergeAndEmbankmentChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  isTuscanyDirt: boolean,
  wallState: RetainingWallRowState,
  startRow: number,
  endRow: number,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number,
  urbanIntensitySampler?: (distM: number) => number,
  metroIntensitySampler?: (distM: number) => number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  // 10 vertices per cross-section (split curb top crest so urban deck & curb riser never smear normals):
  // Left apron (5):  0=outer (-16m), 1=mid (-7m), 2=curbTopDeck, 3=curbTopRiser, 4=innerEdge
  // Right apron (5): 5=innerEdge, 6=curbTopRiser, 7=curbTopDeck, 8=mid (+7m), 9=outer (+16m)
  const vertsPerRow = 10;
  const segCount = localRows - 1;
  // 6 quads per segment (3 left, 3 right) => 6 * 6 = 36 indices per segment
  const maxIndices = new Uint32Array(segCount * 36);
  const groups: Array<{ start: number; count: number; matIdx: number }> = [];
  let groupStartOut = 0;
  let runMatIdx = -1;
  const quadPairs: ReadonlyArray<[number, number]> = [
    [0, 1],
    [1, 2],
    [3, 4],
    [5, 6],
    [7, 8],
    [8, 9],
  ];

  const hasJunctions = spline.roadJunctions.length > 0;
  const checkFrame = createRoadFrame3D();
  const segProfile = createRoadProfileSample3D();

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
      wallState.left.normalVergeReachM[globalSeg] <= 0.02 &&
      wallState.left.normalVergeReachM[globalSeg + 1] <= 0.02 &&
      wallState.left.active[globalSeg] === 0 &&
      wallState.left.active[globalSeg + 1] === 0;
    let suppressRight =
      wallState.right.normalVergeReachM[globalSeg] <= 0.02 &&
      wallState.right.normalVergeReachM[globalSeg + 1] <= 0.02 &&
      wallState.right.active[globalSeg] === 0 &&
      wallState.right.active[globalSeg + 1] === 0;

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

    // Only skip outer/mid verge quads when BOTH segment endpoints are inside an active retaining
    // wall span (transition segments 0->1 and 1->0 keep full-width verge/sidewalk right up to the
    // wall end-cap, while dedicated wall toe-skirts and vertical end-curtains seal the wall span).
    const leftBothWall =
      wallState.left.active[globalSeg] === 1 && wallState.left.active[globalSeg + 1] === 1;
    const rightBothWall =
      wallState.right.active[globalSeg] === 1 && wallState.right.active[globalSeg + 1] === 1;

    const segUrbanU = urbanIntensitySampler
      ? urbanIntensitySampler(midDist)
      : defaultCourseUrbanIntensityAtDistance(course, midDist);
    let segMatIdx = 0;
    if (segUrbanU >= 0.42) {
      segMatIdx = 1;
    } else {
      sampleRoadProfileAtDistance(midDist, course, segProfile);
      if (
        segProfile.ribinouWeight >= 0.35 ||
        segProfile.dirtWeight >= 0.35 ||
        resolveSurfaceIndex(midDist, course) === 1
      ) {
        segMatIdx = 2;
      }
    }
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
      if (leftBothWall && (q === 0 || q === 1)) continue;
      if (rightBothWall && (q === 4 || q === 5)) continue;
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
  const normals = new Float32Array(localRows * vertsPerRow * 3);
  const colors = new Float32Array(localRows * vertsPerRow * 3);
  const uvs = new Float32Array(localRows * vertsPerRow * 2);
  const satColors = new Float32Array(localRows * vertsPerRow * 3);
  const satBlends = new Float32Array(localRows * vertsPerRow);
  const gutterDirt = new Float32Array(localRows * vertsPerRow);
  const satSampleXZ = new Float32Array(localRows * vertsPerRow * 2);
  const satEligible = new Uint8Array(localRows * vertsPerRow);

  // Clamped [0..1] U coordinates across the apron:
  // [0.0 .. 0.11] = ±roadEdge..±5.10m dusty gravel shoulder (#9d927e)
  // [0.11 .. 1.0] = ±5.10m..±16.0m earthy grass transition
  const uCoords = [1.0, 0.28, 0.105, 0.105, 0.0, 0.0, 0.105, 0.105, 0.28, 1.0];
  // Map split curb vertices back to the 8 logical color bands so non-urban gravel/grass stays 100% seamless
  const logicalColorBand = [0, 1, 2, 2, 3, 4, 5, 5, 6, 7];

  const baseRowRGB: ReadonlyArray<readonly [number, number, number]> = [
    [0.84, 0.85, 0.82], // outer grass
    [0.95, 0.97, 0.92], // mid earthy grass
    [0.98, 0.94, 0.86], // curb top deck (split)
    [0.98, 0.94, 0.86], // curb top riser (split)
    [1.03, 0.98, 0.89], // left inner lip
    [1.03, 0.98, 0.89], // right inner lip
    [0.98, 0.94, 0.86], // right curb top riser (split)
    [0.98, 0.94, 0.86], // right curb top deck (split)
    [0.95, 0.97, 0.92], // mid earthy grass
    [0.84, 0.85, 0.82], // outer grass
  ];

  // Bright green grass bank right outside the shader-driven organic dirt gutter seam beside cobbles
  const cobbleInnerRGB: readonly [number, number, number] = [0.92, 0.94, 0.88];
  const cobbleMidRGB: readonly [number, number, number] = [0.95, 0.97, 0.92];

  // Soft grass-matched shoulder tint beside dirt/sterrato roads (eliminates flat light lip seam)
  const dirtInnerRGB: readonly [number, number, number] = isTuscanyDirt
    ? [0.99, 0.98, 0.94]
    : [0.99, 0.97, 0.93];
  const dirtMidRGB: readonly [number, number, number] = isTuscanyDirt
    ? [0.96, 0.97, 0.93]
    : [0.96, 0.97, 0.92];

  // Seamless biome-matched grass tint beside narrow ribinou double-track
  const ribinouInnerRGB: readonly [number, number, number] = [0.96, 0.98, 0.93];
  const ribinouMidRGB: readonly [number, number, number] = [0.94, 0.96, 0.91];

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();
  const rowPosX = new Float64Array(vertsPerRow);
  const rowPosY = new Float64Array(vertsPerRow);
  const rowPosZ = new Float64Array(vertsPerRow);

  for (let localRow = 0; localRow < localRows; localRow++) {
    const globalRow = startRow + localRow;
    const distM = dists[globalRow];
    const px = stations.posX[globalRow];
    const py = stations.posY[globalRow];
    const pz = stations.posZ[globalRow];
    const rx = stations.rightX[globalRow];
    const rz = stations.rightZ[globalRow];
    const tx = stations.tanX[globalRow];
    const ty = stations.tanY[globalRow];
    const tz = stations.tanZ[globalRow];
    const ux = stations.upX[globalRow];
    const uy = stations.upY[globalRow];
    const uz = stations.upZ[globalRow];

    sampleRoadProfileAtDistance(distM, course, profile);
    computeHairpinCrossSectionLimits(
      stations.localCurvature[globalRow],
      profile.halfWidthM,
      ROAD_EDGE_LINE_INSET_M,
      GUARDRAIL_SHOULDER_OFFSET_M,
      VERGE_WIDTH_METERS,
      hairpinLimits
    );

    const vCoord = stations.arcLengthM[globalRow] / VERGE_TILE_LENGTH_METERS;
    const leftInnerW = hairpinLimits.leftRoadHalfW;
    const rightInnerW = hairpinLimits.rightRoadHalfW;
    const leftNormalMidSpan = Math.max(
      0.1,
      Math.min(VERGE_MID_HALF_WIDTH_METERS, profile.halfWidthM + 3.25) - profile.halfWidthM
    );
    const rightNormalMidSpan = leftNormalMidSpan;

    const totalRowCount = dists.length;
    const leftHasWall = wallState.left.active[globalRow] === 1;
    const rightHasWall = wallState.right.active[globalRow] === 1;
    const leftIsWallBoundary =
      leftHasWall &&
      ((globalRow > 0 && wallState.left.active[globalRow - 1] === 0) ||
        (globalRow < totalRowCount - 1 && wallState.left.active[globalRow + 1] === 0));
    const rightIsWallBoundary =
      rightHasWall &&
      ((globalRow > 0 && wallState.right.active[globalRow - 1] === 0) ||
        (globalRow < totalRowCount - 1 && wallState.right.active[globalRow + 1] === 0));
    const leftWallInterior = leftHasWall && !leftIsWallBoundary;
    const rightWallInterior = rightHasWall && !rightIsWallBoundary;

    const leftReach = Math.min(
      wallState.left.normalVergeReachM[globalRow],
      hairpinLimits.leftMaxVergeReachM
    );
    const leftGutterReach = leftWallInterior
      ? Math.min(wallState.left.vergeReachM[globalRow], hairpinLimits.leftMaxVergeReachM)
      : leftReach;
    const leftGravelSpan = Math.min(VERGE_GRAVEL_SHOULDER_WIDTH_METERS, leftGutterReach * 0.45);
    const leftMidSpan = Math.min(leftNormalMidSpan, leftReach * 0.72);

    const rightReach = Math.min(
      wallState.right.normalVergeReachM[globalRow],
      hairpinLimits.rightMaxVergeReachM
    );
    const rightGutterReach = rightWallInterior
      ? Math.min(wallState.right.vergeReachM[globalRow], hairpinLimits.rightMaxVergeReachM)
      : rightReach;
    const rightGravelSpan = Math.min(VERGE_GRAVEL_SHOULDER_WIDTH_METERS, rightGutterReach * 0.45);
    const rightMidSpan = Math.min(rightNormalMidSpan, rightReach * 0.72);

    const cw = profile.cobbleWeight;
    const dw = profile.dirtWeight;
    const rw = profile.ribinouWeight;

    const rowOffsets = [
      -(leftInnerW + leftReach),
      -(leftInnerW + leftMidSpan),
      -(leftInnerW + leftGravelSpan),
      -(leftInnerW + leftGravelSpan),
      -leftInnerW,
      rightInnerW,
      rightInnerW + rightGravelSpan,
      rightInnerW + rightGravelSpan,
      rightInnerW + rightMidSpan,
      rightInnerW + rightReach,
    ];
    // On clipped inside bends (reach < 8m), plunge outer skirt lip strictly below the -1.6m carved
    // Tier 1 road-bed shelf so narrow inside shoulders form a closed curtain rather than floating.
    const leftOuterBaseDrop =
      leftReach < 8.0
        ? Math.min(sampleVergeDropForReach(leftReach), -1.95)
        : sampleVergeDropForReach(leftReach);
    const rightOuterBaseDrop =
      rightReach < 8.0
        ? Math.min(sampleVergeDropForReach(rightReach), -1.95)
        : sampleVergeDropForReach(rightReach);

    const rowDrops = [
      leftOuterBaseDrop,
      sampleVergeDropForReach(leftMidSpan),
      sampleVergeDropForReach(leftGravelSpan),
      sampleVergeDropForReach(leftGravelSpan),
      VERGE_INNER_Y_OFFSET,
      VERGE_INNER_Y_OFFSET,
      sampleVergeDropForReach(rightGravelSpan),
      sampleVergeDropForReach(rightGravelSpan),
      sampleVergeDropForReach(rightMidSpan),
      rightOuterBaseDrop,
    ];

    const urbanIntensity = urbanIntensitySampler
      ? urbanIntensitySampler(distM)
      : defaultCourseUrbanIntensityAtDistance(course, distM);
    const metroIntensity = metroIntensitySampler
      ? metroIntensitySampler(distM)
      : defaultCourseMetroIntensityAtDistance(course, distM);
    const urbanWeight = Math.max(0, Math.min(1, (urbanIntensity - 0.36) / 0.34));
    const metroWeight = Math.max(0, Math.min(1, (metroIntensity - 0.35) / 0.30));
    const leftUrbanSidewalk = !leftWallInterior && urbanWeight > 0.05 && leftReach >= 0.85;
    const rightUrbanSidewalk = !rightWallInterior && urbanWeight > 0.05 && rightReach >= 0.85;

    // Raised granite curb (+0.14m) + flat concrete sidewalk deck:
    // Narrower (~2.25m) sidewalks on small-town streets vs grand ~4.4m Parisian boulevards.
    // Smoothly tapers down on tight bends (0.85..1.8m) and always plunges outer lip cleanly into ground.
    const targetWalkSpan = 2.25 + 2.15 * metroWeight;
    if (leftUrbanSidewalk) {
      const widthBlend = smoothstep01((leftReach - 0.85) / 0.95);
      const curbOffset = Math.min(0.26, leftReach * 0.22);
      const walkSpan = Math.min(
        Math.max(curbOffset + 0.35, targetWalkSpan * (0.45 + 0.55 * widthBlend)),
        leftReach * 0.72
      );
      const curbRise = ROAD_SURFACE_ELEV_M + 0.14 * urbanWeight * widthBlend;
      rowOffsets[3] = -(leftInnerW + curbOffset);
      rowOffsets[2] = -(leftInnerW + curbOffset);
      rowOffsets[1] = -(leftInnerW + walkSpan);
      rowDrops[4] = ROAD_SURFACE_ELEV_M - 0.015;
      rowDrops[3] = curbRise;
      rowDrops[2] = curbRise;
      rowDrops[1] = curbRise;
      rowDrops[0] = Math.min(leftOuterBaseDrop, -1.90);
    }
    if (rightUrbanSidewalk) {
      const widthBlend = smoothstep01((rightReach - 0.85) / 0.95);
      const curbOffset = Math.min(0.26, rightReach * 0.22);
      const walkSpan = Math.min(
        Math.max(curbOffset + 0.35, targetWalkSpan * (0.45 + 0.55 * widthBlend)),
        rightReach * 0.72
      );
      const curbRise = ROAD_SURFACE_ELEV_M + 0.14 * urbanWeight * widthBlend;
      rowOffsets[6] = rightInnerW + curbOffset;
      rowOffsets[7] = rightInnerW + curbOffset;
      rowOffsets[8] = rightInnerW + walkSpan;
      rowDrops[5] = ROAD_SURFACE_ELEV_M - 0.015;
      rowDrops[6] = curbRise;
      rowDrops[7] = curbRise;
      rowDrops[8] = curbRise;
      rowDrops[9] = Math.min(rightOuterBaseDrop, -1.90);
    }

    for (let k = 0; k < vertsPerRow; k++) {
      const vIdx = localRow * vertsPerRow + k;
      const pIdx = vIdx * 3;
      const lat = rowOffsets[k];
      const vx = px + rx * lat;
      const vz = pz + rz * lat;
      let vy = py + rowDrops[k];

      const isLeft = k < 5;
      const sideState = isLeft ? wallState.left : wallState.right;
      const sideWallInterior = isLeft ? leftWallInterior : rightWallInterior;
      const sideUrban = isLeft ? leftUrbanSidewalk : rightUrbanSidewalk;
      const isOuter = k === 0 || k === 9;
      const isMidVert = k === 1 || k === 8;

      if (!sideWallInterior && (isOuter || (isMidVert && !sideUrban))) {
        const lowerY = sideState.lowerRoadY[globalRow];
        const hasLowerSlope = !Number.isNaN(lowerY) && sideState.clearanceM[globalRow] < 36.0;
        const outSign = isLeft ? -1 : 1;
        const uncarvedY = uncarvedTerrainSampler ? uncarvedTerrainSampler(vx, vz) : NaN;
        const carvedMinY = isOuter
          ? sampleSafeSkirtFloorY(carvedTerrainSampler, vx, vz, rx * outSign, rz * outSign)
          : carvedTerrainSampler
            ? carvedTerrainSampler(vx, vz)
            : NaN;

        if (hasLowerSlope) {
          if (isOuter) {
            let targetY = Math.min(vy, lowerY - 0.35);
            if (Number.isFinite(carvedMinY)) {
              targetY = Math.min(targetY, carvedMinY - 1.15);
            }
            vy = Math.max(py - 38.0, targetY);
          } else {
            const slopeTarget = py + (lowerY - 0.25 - py) * 0.42;
            vy = Math.max(py - 12.0, Math.min(vy, slopeTarget));
          }
        } else if (isOuter) {
          if (Number.isFinite(carvedMinY)) {
            vy = Math.max(py - 38.0, Math.min(vy, carvedMinY - 1.15));
          } else if (Number.isFinite(uncarvedY) && uncarvedY < vy - 0.25) {
            vy = Math.max(py - 38.0, Math.min(vy, uncarvedY - 1.15));
          }
        } else if (Number.isFinite(uncarvedY) && uncarvedY < vy - 0.25) {
          vy = Math.max(py - 12.0, Math.min(vy, uncarvedY - 0.15));
        }
      }

      rowPosX[k] = vx;
      rowPosY[k] = vy;
      rowPosZ[k] = vz;
      positions[pIdx] = vx;
      positions[pIdx + 1] = vy;
      positions[pIdx + 2] = vz;

      const isGravelStrip = k >= 2 && k <= 7;
      const isInner = k === 4 || k === 5;
      const isMid = k === 1 || k === 2 || k === 3 || k === 6 || k === 7 || k === 8;
      const bandK = logicalColorBand[k];

      // Subtle deterministic longitudinal grit variation along the gravel shoulder strip
      const gritJitter = isGravelStrip
        ? 1.0 + (deterministicNoise(globalRow, bandK, 313) - 0.5) * 0.08
        : 1.0 + (deterministicNoise(globalRow, bandK, 317) - 0.5) * 0.04;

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
      if (rw > 0.001 && !sideUrban) {
        const rRGB = isInner ? ribinouInnerRGB : isMid ? ribinouMidRGB : null;
        if (rRGB) {
          cr = cr * (1 - rw) + rRGB[0] * gritJitter * rw;
          cg = cg * (1 - rw) + rRGB[1] * gritJitter * rw;
          cb = cb * (1 - rw) + rRGB[2] * gritJitter * rw;
        }
      }

      if (sideUrban) {
        // Warm Parisian limestone / concrete sidewalk tones harmonized with createUrbanSidewalkTexture
        const urbanR = isInner ? 0.78 : k === 2 || k === 3 || k === 6 || k === 7 ? 1.02 : isMidVert ? 0.98 : 0.88;
        const urbanG = isInner ? 0.80 : k === 2 || k === 3 || k === 6 || k === 7 ? 1.02 : isMidVert ? 0.97 : 0.88;
        const urbanB = isInner ? 0.82 : k === 2 || k === 3 || k === 6 || k === 7 ? 1.01 : isMidVert ? 0.95 : 0.87;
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

      // Sample adjacent field/pasture color safely outside the road tarmac corridor on the matching side
      const outSign = isLeft ? -1 : 1;
      const sideInnerW = isLeft ? leftInnerW : rightInnerW;
      const sampleLat = outSign * Math.max(Math.abs(lat), sideInnerW + 9.5);
      satSampleXZ[uvIdx] = px + rx * sampleLat;
      satSampleXZ[uvIdx + 1] = pz + rz * sampleLat;
      const isRural = !(sideUrban || (isLeft ? leftWallInterior : rightWallInterior));
      satEligible[vIdx] = isRural ? 1 : 0;
      if (isRural) {
        const tarmacW = Math.max(0, 1 - cw - dw - rw);
        gutterDirt[vIdx] = Math.min(1, cw * 1.0 + tarmacW * 0.68 + dw * 0.34 + rw * 0.28);
      }
    }

    // Analytical smooth curve normals per cross-section strip:
    // keeps longitudinal shading continuous around curves while holding crisp urban curb edges.
    const n01 = computeCrossSectionSegmentNormal(
      rowPosX[0], rowPosY[0], rowPosZ[0],
      rowPosX[1], rowPosY[1], rowPosZ[1],
      tx, ty, tz, ux, uy, uz
    );
    const n12 = computeCrossSectionSegmentNormal(
      rowPosX[1], rowPosY[1], rowPosZ[1],
      rowPosX[2], rowPosY[2], rowPosZ[2],
      tx, ty, tz, ux, uy, uz
    );
    const n34: readonly [number, number, number] = leftUrbanSidewalk
      ? [rx, 0, rz]
      : computeCrossSectionSegmentNormal(
          rowPosX[3], rowPosY[3], rowPosZ[3],
          rowPosX[4], rowPosY[4], rowPosZ[4],
          tx, ty, tz, ux, uy, uz
        );
    const n56: readonly [number, number, number] = rightUrbanSidewalk
      ? [-rx, 0, -rz]
      : computeCrossSectionSegmentNormal(
          rowPosX[5], rowPosY[5], rowPosZ[5],
          rowPosX[6], rowPosY[6], rowPosZ[6],
          tx, ty, tz, ux, uy, uz
        );
    const n78 = computeCrossSectionSegmentNormal(
      rowPosX[7], rowPosY[7], rowPosZ[7],
      rowPosX[8], rowPosY[8], rowPosZ[8],
      tx, ty, tz, ux, uy, uz
    );
    const n89 = computeCrossSectionSegmentNormal(
      rowPosX[8], rowPosY[8], rowPosZ[8],
      rowPosX[9], rowPosY[9], rowPosZ[9],
      tx, ty, tz, ux, uy, uz
    );

    const n0 = n01;
    const n1 = leftWallInterior ? n01 : normalizeNormalPair(n01[0], n01[1], n01[2], n12[0], n12[1], n12[2], ux, uy, uz);
    const n2 = leftUrbanSidewalk || leftWallInterior
      ? n12
      : normalizeNormalPair(n12[0], n12[1], n12[2], n34[0], n34[1], n34[2], ux, uy, uz);
    const n3 = leftUrbanSidewalk || leftWallInterior ? n34 : n2;
    const n4 = n34;

    const n5 = n56;
    const n7 = rightUrbanSidewalk || rightWallInterior
      ? n78
      : normalizeNormalPair(n56[0], n56[1], n56[2], n78[0], n78[1], n78[2], ux, uy, uz);
    const n6 = rightUrbanSidewalk || rightWallInterior ? n56 : n7;
    const n8 = rightWallInterior ? n89 : normalizeNormalPair(n78[0], n78[1], n78[2], n89[0], n89[1], n89[2], ux, uy, uz);
    const n9 = n89;

    const rowNorms = [n0, n1, n2, n3, n4, n5, n6, n7, n8, n9];
    const rowBase = localRow * vertsPerRow * 3;
    for (let k = 0; k < vertsPerRow; k++) {
      const pIdx = rowBase + k * 3;
      normals[pIdx] = rowNorms[k][0];
      normals[pIdx + 1] = rowNorms[k][1];
      normals[pIdx + 2] = rowNorms[k][2];
    }
  }

  const trimmedIndices = out === maxIndices.length ? maxIndices : maxIndices.slice(0, out);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setAttribute('aSatColor', new THREE.BufferAttribute(satColors, 3));
  geom.setAttribute('aSatBlend', new THREE.BufferAttribute(satBlends, 1));
  geom.setAttribute('aGutterDirt', new THREE.BufferAttribute(gutterDirt, 1));
  geom.userData.vergeSatSampleXZ = satSampleXZ;
  geom.userData.vergeSatEligible = satEligible;
  for (let g = 0; g < groups.length; g++) {
    geom.addGroup(groups[g].start, groups[g].count, groups[g].matIdx);
  }
  geom.setIndex(new THREE.BufferAttribute(trimmedIndices, 1));
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds chunked battered alpine stone/concrete retaining walls with crisp top parapet curbs
 * and closed vertical end-caps along every stacked switchback and steep cliffside drop-off.
 * Uses arc-length UVs (`u = arcLengthM * 0.25`, `v = worldY * 0.35`), vertical AO vertex colors,
 * hairpin inner-radius clamping, and smooth analytical longitudinal curve normals with sharp
 * cross-section creases (`FrontSide`).
 */
function buildRetainingWallChunkGeometry(
  _spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  wallState: RetainingWallRowState,
  startRow: number,
  endRow: number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const colOut: number[] = [];
  const uvOut: number[] = [];
  const idxOut: number[] = [];

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();

  const pushVert = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    u: number,
    v: number
  ): number => {
    const idx = posOut.length / 3;
    posOut.push(x, y, z);
    normOut.push(nx, ny, nz);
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
    arcLengthM: number;
    parapetW: number;
    tanX: number;
    tanY: number;
    tanZ: number;
    rx: number;
    rz: number;
    upX: number;
    upY: number;
    upZ: number;
    batterNormX: number;
    batterNormY: number;
    batterNormZ: number;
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
        const cx = stations.posX[gRow];
        const cy = stations.posY[gRow];
        const cz = stations.posZ[gRow];
        const rx = stations.rightX[gRow];
        const rz = stations.rightZ[gRow];
        const tx = stations.tanX[gRow];
        const ty = stations.tanY[gRow];
        const tz = stations.tanZ[gRow];
        const ux = stations.upX[gRow];
        const uy = stations.upY[gRow];
        const uz = stations.upZ[gRow];

        sampleRoadProfileAtDistance(d, course, profile);
        computeHairpinCrossSectionLimits(
          stations.localCurvature[gRow],
          profile.halfWidthM,
          ROAD_EDGE_LINE_INSET_M,
          RETAINING_WALL_SHOULDER_OFFSET_M,
          VERGE_WIDTH_METERS,
          hairpinLimits
        );

        const roadHalfW = side < 0 ? hairpinLimits.leftRoadHalfW : hairpinLimits.rightRoadHalfW;
        const wallScale = side < 0 ? hairpinLimits.leftWallScale : hairpinLimits.rightWallScale;
        const innerTurnRadius = stations.innerTurnRadiusM[gRow];
        const isInsideTurn =
          (side < 0 && stations.localCurvature[gRow] < -1e-4) ||
          (side > 0 && stations.localCurvature[gRow] > 1e-4);

        const shoulderW = roadHalfW + RETAINING_WALL_SHOULDER_OFFSET_M * wallScale;
        const parapetW = RETAINING_WALL_PARAPET_WIDTH_M * wallScale;
        const outerTopW = shoulderW + parapetW;
        const shoulderY = cy + 0.02;
        const bottomY = Math.min(shoulderY - 0.6, sideState.bottomY[gRow]);
        const wallDrop = Math.max(0.6, shoulderY - bottomY);
        const batterOutM = Math.min(wallDrop * RETAINING_WALL_BATTER_TAN, sideState.maxBatterM[gRow]);
        let baseOuterW = outerTopW + batterOutM;
        if (isInsideTurn && Number.isFinite(innerTurnRadius)) {
          baseOuterW = Math.min(baseOuterW, Math.max(outerTopW + 0.02, innerTurnRadius - 0.35));
        }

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

        const p3x = cx + rx * outerTopLat;
        const p3y = shoulderY;
        const p3z = cz + rz * outerTopLat;
        const p4x = cx + rx * baseLat;
        const p4y = bottomY;
        const p4z = cz + rz * baseLat;

        // Analytical outward curve normal on battered slope face: normalize(side * cross(P4 - P3, T))
        const svx = p4x - p3x;
        const svy = p4y - p3y;
        const svz = p4z - p3z;
        let bnx = side * (svy * tz - svz * ty);
        let bny = side * (svz * tx - svx * tz);
        let bnz = side * (svx * ty - svy * tx);
        const bnLen = Math.hypot(bnx, bny, bnz);
        if (bnLen > 1e-6) {
          bnx /= bnLen;
          bny /= bnLen;
          bnz /= bnLen;
        } else {
          bnx = side * rx;
          bny = 0;
          bnz = side * rz;
        }

        sections[i] = {
          distM: d,
          arcLengthM: stations.arcLengthM[gRow],
          parapetW,
          tanX: tx,
          tanY: ty,
          tanZ: tz,
          rx,
          rz,
          upX: ux,
          upY: uy,
          upZ: uz,
          batterNormX: bnx,
          batterNormY: bny,
          batterNormZ: bnz,
          p0x: cx + rx * innerLat,
          p0y: cy - 0.12,
          p0z: cz + rz * innerLat,
          p1x: cx + rx * innerLat,
          p1y: shoulderY + parapetH,
          p1z: cz + rz * innerLat,
          p2x: cx + rx * outerTopLat,
          p2y: shoulderY + parapetH,
          p2z: cz + rz * outerTopLat,
          p3x,
          p3y,
          p3z,
          p4x,
          p4y,
          p4z,
          ibx: cx + rx * innerLat,
          iby: bottomY,
          ibz: cz + rz * innerLat,
        };
      }

      // Emit 4 separate-normal quad strips so 90° parapet corners stay razor crisp while
      // longitudinal shading flows smoothly around bends with zero vertical segment seams:
      // Strip 0: P0 -> P1 (inner parapet face, facing road)
      // Strip 1: P1 -> P2 (parapet top cap, facing road up)
      // Strip 2: P2 -> P3 (outer parapet face, facing valley)
      // Strip 3: P3 -> P4 (battered retaining wall face, facing valley & slightly up)
      const emitStrip = (
        getNorm: (s: WallCrossSection) => [number, number, number],
        getA: (s: WallCrossSection) => [number, number, number, number, number, number, number],
        getB: (s: WallCrossSection) => [number, number, number, number, number, number, number]
      ): void => {
        const baseV = posOut.length / 3;
        for (let i = 0; i < spanLen; i++) {
          const s = sections[i];
          const u = s.arcLengthM * uScale;
          const n = getNorm(s);
          const a = getA(s);
          const b = getB(s);
          pushVert(a[0], a[1], a[2], n[0], n[1], n[2], a[3], a[4], a[5], u, a[6]);
          pushVert(b[0], b[1], b[2], n[0], n[1], n[2], b[3], b[4], b[5], u, b[6]);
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
        (s) => [-side * s.rx, 0, -side * s.rz],
        (s) => [s.p0x, s.p0y, s.p0z, colInnerR, colInnerG, colInnerB, s.p0y * vScale],
        (s) => [s.p1x, s.p1y, s.p1z, colCapR, colCapG, colCapB, s.p1y * vScale]
      );
      emitStrip(
        (s) => [s.upX, s.upY, s.upZ],
        (s) => [s.p1x, s.p1y, s.p1z, colCapR, colCapG, colCapB, 0],
        (s) => [s.p2x, s.p2y, s.p2z, colCapR, colCapG, colCapB, s.parapetW * vScale]
      );
      emitStrip(
        (s) => [side * s.rx, 0, side * s.rz],
        (s) => [s.p2x, s.p2y, s.p2z, colCapR, colCapG, colCapB, s.p2y * vScale],
        (s) => [s.p3x, s.p3y, s.p3z, colMidR, colMidG, colMidB, s.p3y * vScale]
      );
      emitStrip(
        (s) => [s.batterNormX, s.batterNormY, s.batterNormZ],
        (s) => [s.p3x, s.p3y, s.p3z, colMidR, colMidG, colMidB, s.p3y * vScale],
        (s) => [s.p4x, s.p4y, s.p4z, colBaseR, colBaseG, colBaseB, s.p4y * vScale]
      );

      // Closed vertical end-caps (solid polygon sealing front & back ends of every wall span)
      const emitEndCap = (s: WallCrossSection, normalSign: -1 | 1): void => {
        const nx = s.tanX * normalSign;
        const ny = s.tanY * normalSign;
        const nz = s.tanZ * normalSign;
        const uInner = 0;
        const uOuter = s.parapetW * uScale;
        const uBase = Math.hypot(s.p4x - s.ibx, s.p4z - s.ibz) * uScale;

        const vIB = pushVert(s.ibx, s.iby, s.ibz, nx, ny, nz, colBaseR, colBaseG, colBaseB, uInner, s.iby * vScale);
        const vP1 = pushVert(s.p1x, s.p1y, s.p1z, nx, ny, nz, colCapR, colCapG, colCapB, uInner, s.p1y * vScale);
        const vP2 = pushVert(s.p2x, s.p2y, s.p2z, nx, ny, nz, colCapR, colCapG, colCapB, uOuter, s.p2y * vScale);
        const vP3 = pushVert(s.p3x, s.p3y, s.p3z, nx, ny, nz, colMidR, colMidG, colMidB, uOuter, s.p3y * vScale);
        const vP4 = pushVert(s.p4x, s.p4y, s.p4z, nx, ny, nz, colBaseR, colBaseG, colBaseB, uBase, s.p4y * vScale);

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
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvOut, 2));
  geom.setIndex(idxOut);
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds dedicated watertight retaining-wall outer toe-skirts and closed vertical end-curtains
 * at every retaining-wall start/end boundary row. Keeping these in their own geometry prevents
 * vertex-row conflicts with the main 10-vertex verge/sidewalk ribbon and guarantees zero open
 * holes around wall end-caps, switchbacks, and curved urban corners.
 */
function buildWallSkirtAndTransitionChunkGeometry(
  spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  wallState: RetainingWallRowState,
  startRow: number,
  endRow: number,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number,
  urbanIntensitySampler?: (distM: number) => number,
  metroIntensitySampler?: (distM: number) => number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const totalRowCount = dists.length;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const colOut: number[] = [];
  const uvOut: number[] = [];
  const vergeIdxOut: number[] = [];
  const sidewalkIdxOut: number[] = [];

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();
  const hasJunctions = spline.roadJunctions.length > 0;
  const checkFrame = createRoadFrame3D();

  const pushVert = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    u: number,
    v: number
  ): number => {
    const idx = posOut.length / 3;
    posOut.push(x, y, z);
    normOut.push(nx, ny, nz);
    colOut.push(r, g, b);
    uvOut.push(u, v);
    return idx;
  };

  const pushOrientedTri = (
    targetIdx: number[],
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
      targetIdx.push(a, b, c);
    } else {
      targetIdx.push(a, c, b);
    }
  };

  // Emit a closed vertical bulkhead beneath the upper verge/sidewalk cross-section at a wall
  // start or end boundary row, facing into the retaining-wall span so looking back toward a
  // sidewalk or grass shoulder never reveals an open underside.
  const emitTransitionCurtain = (
    gRow: number,
    side: -1 | 1,
    normalSign: -1 | 1
  ): void => {
    const sideState = side < 0 ? wallState.left : wallState.right;
    const distM = dists[gRow];
    const px = stations.posX[gRow];
    const py = stations.posY[gRow];
    const pz = stations.posZ[gRow];
    const rx = stations.rightX[gRow];
    const rz = stations.rightZ[gRow];
    const tx = stations.tanX[gRow];
    const ty = stations.tanY[gRow];
    const tz = stations.tanZ[gRow];

    sampleRoadProfileAtDistance(distM, course, profile);
    computeHairpinCrossSectionLimits(
      stations.localCurvature[gRow],
      profile.halfWidthM,
      ROAD_EDGE_LINE_INSET_M,
      GUARDRAIL_SHOULDER_OFFSET_M,
      VERGE_WIDTH_METERS,
      hairpinLimits
    );

    const innerW = side < 0 ? hairpinLimits.leftRoadHalfW : hairpinLimits.rightRoadHalfW;
    const maxVergeReach =
      side < 0 ? hairpinLimits.leftMaxVergeReachM : hairpinLimits.rightMaxVergeReachM;
    const reach = Math.min(sideState.normalVergeReachM[gRow], maxVergeReach);
    if (reach <= 0.12) return;

    const normalMidSpan = Math.max(
      0.1,
      Math.min(VERGE_MID_HALF_WIDTH_METERS, profile.halfWidthM + 3.25) - profile.halfWidthM
    );
    const urbanIntensity = urbanIntensitySampler
      ? urbanIntensitySampler(distM)
      : defaultCourseUrbanIntensityAtDistance(course, distM);
    const metroIntensity = metroIntensitySampler
      ? metroIntensitySampler(distM)
      : defaultCourseMetroIntensityAtDistance(course, distM);
    const urbanWeight = Math.max(0, Math.min(1, (urbanIntensity - 0.36) / 0.34));
    const metroWeight = Math.max(0, Math.min(1, (metroIntensity - 0.35) / 0.30));
    const isUrban = urbanWeight > 0.05 && reach >= 0.85;
    const targetIdx = urbanIntensity >= 0.42 ? sidewalkIdxOut : vergeIdxOut;

    let innerOff = Math.min(VERGE_GRAVEL_SHOULDER_WIDTH_METERS, reach * 0.45);
    let midOff = Math.min(normalMidSpan, reach * 0.72);
    let innerY = py + sampleVergeDropForReach(innerOff);
    let midY = py + sampleVergeDropForReach(midOff);
    let outerY =
      py + (reach < 8.0 ? Math.min(sampleVergeDropForReach(reach), -1.95) : sampleVergeDropForReach(reach));

    if (isUrban) {
      const widthBlend = smoothstep01((reach - 0.85) / 0.95);
      const targetWalkSpan = 2.25 + 2.15 * metroWeight;
      innerOff = Math.min(0.26, reach * 0.22);
      midOff = Math.min(
        Math.max(innerOff + 0.35, targetWalkSpan * (0.45 + 0.55 * widthBlend)),
        reach * 0.72
      );
      const curbRise = ROAD_SURFACE_ELEV_M + 0.14 * urbanWeight * widthBlend;
      innerY = py + curbRise;
      midY = py + curbRise;
      outerY = py + Math.min(outerY - py, -1.90);
    }

    const outX = rx * side;
    const outZ = rz * side;
    const ox = px + outX * (innerW + reach);
    const oz = pz + outZ * (innerW + reach);
    const mx = px + outX * (innerW + midOff);
    const mz = pz + outZ * (innerW + midOff);
    const ix = px + outX * (innerW + innerOff);
    const iz = pz + outZ * (innerW + innerOff);

    const lowerY = sideState.lowerRoadY[gRow];
    const hasLowerSlope = !Number.isNaN(lowerY) && sideState.clearanceM[gRow] < 36.0;
    const outerFloor = sampleSafeSkirtFloorY(carvedTerrainSampler, ox, oz, outX, outZ);
    const uncarvedOuter = uncarvedTerrainSampler ? uncarvedTerrainSampler(ox, oz) : NaN;
    if (hasLowerSlope) {
      let targetY = Math.min(outerY, lowerY - 0.35);
      if (Number.isFinite(outerFloor)) targetY = Math.min(targetY, outerFloor - 1.15);
      outerY = Math.max(py - 38.0, targetY);
      if (!isUrban) {
        const slopeTarget = py + (lowerY - 0.25 - py) * 0.42;
        midY = Math.max(py - 12.0, Math.min(midY, slopeTarget));
      }
    } else if (Number.isFinite(outerFloor)) {
      outerY = Math.max(py - 38.0, Math.min(outerY, outerFloor - 1.15));
    } else if (Number.isFinite(uncarvedOuter) && uncarvedOuter < outerY - 0.25) {
      outerY = Math.max(py - 38.0, Math.min(outerY, uncarvedOuter - 1.15));
    }

    const toeRef = !Number.isNaN(sideState.toeFootY[gRow]) ? sideState.toeFootY[gRow] : sideState.bottomY[gRow];
    const curtainBottomY = Math.max(
      py - 40.0,
      Math.min(
        sideState.bottomY[gRow] - 0.5,
        toeRef - 1.8,
        outerY - 1.5,
        Number.isFinite(outerFloor) ? outerFloor - 2.2 : py - 4.5
      )
    );

    const nx = tx * normalSign;
    const ny = ty * normalSign;
    const nz = tz * normalSign;
    const topR = isUrban ? 0.80 : 0.78;
    const topG = isUrban ? 0.80 : 0.80;
    const topB = isUrban ? 0.79 : 0.75;
    const botR = topR * 0.68;
    const botG = topG * 0.68;
    const botB = topB * 0.68;

    const topPts = [
      [ix, innerY, iz, 0.14],
      [mx, midY, mz, 0.36],
      [ox, outerY, oz, 0.92],
    ];
    for (let seg = 0; seg < 2; seg++) {
      const a = topPts[seg];
      const b = topPts[seg + 1];
      const vTA = pushVert(a[0], a[1], a[2], nx, ny, nz, topR, topG, topB, a[3], 0.0);
      const vTB = pushVert(b[0], b[1], b[2], nx, ny, nz, topR, topG, topB, b[3], 0.0);
      const vBA = pushVert(a[0], curtainBottomY, a[2], nx, ny, nz, botR, botG, botB, a[3], 1.0);
      const vBB = pushVert(b[0], curtainBottomY, b[2], nx, ny, nz, botR, botG, botB, b[3], 1.0);
      pushOrientedTri(targetIdx, vTA, vTB, vBB, nx, ny, nz);
      pushOrientedTri(targetIdx, vTA, vBB, vBA, nx, ny, nz);
    }
  };

  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const side: -1 | 1 = sIdx === 0 ? -1 : 1;
    const sideState = side < 0 ? wallState.left : wallState.right;

    let row = startRow;
    while (row < endRow) {
      if (sideState.active[row] !== 1) {
        row++;
        continue;
      }

      const spanStart = row;
      let spanEnd = row;
      while (spanEnd + 1 <= endRow && sideState.active[spanEnd + 1] === 1) {
        spanEnd++;
      }
      row = spanEnd + 1;
      if (spanEnd <= spanStart) continue;

      // 1. Closed vertical transition end-curtains where the retaining wall meets a normal sidewalk/verge
      if (spanStart > 0 && sideState.active[spanStart - 1] === 0) {
        emitTransitionCurtain(spanStart, side, 1);
      }
      if (spanEnd < totalRowCount - 1 && sideState.active[spanEnd + 1] === 0) {
        emitTransitionCurtain(spanEnd, side, -1);
      }

      // 2. Continuous outer toe-skirt strip tucked inside the retaining wall foot and draped into ground
      const spanLen = spanEnd - spanStart + 1;
      const inX = new Float64Array(spanLen);
      const inY = new Float64Array(spanLen);
      const inZ = new Float64Array(spanLen);
      const outXArr = new Float64Array(spanLen);
      const outYArr = new Float64Array(spanLen);
      const outZArr = new Float64Array(spanLen);
      const validRow = new Uint8Array(spanLen);

      for (let i = 0; i < spanLen; i++) {
        const gRow = spanStart + i;
        const toeFootY = sideState.toeFootY[gRow];
        if (Number.isNaN(toeFootY) || sideState.toeReachM[gRow] <= 0.15) continue;

        const distM = dists[gRow];
        const px = stations.posX[gRow];
        const py = stations.posY[gRow];
        const pz = stations.posZ[gRow];
        const rx = stations.rightX[gRow];
        const rz = stations.rightZ[gRow];

        sampleRoadProfileAtDistance(distM, course, profile);
        computeHairpinCrossSectionLimits(
          stations.localCurvature[gRow],
          profile.halfWidthM,
          ROAD_EDGE_LINE_INSET_M,
          RETAINING_WALL_SHOULDER_OFFSET_M,
          VERGE_WIDTH_METERS,
          hairpinLimits
        );

        const innerW = side < 0 ? hairpinLimits.leftRoadHalfW : hairpinLimits.rightRoadHalfW;
        const wallScale = side < 0 ? hairpinLimits.leftWallScale : hairpinLimits.rightWallScale;
        const maxVergeReach =
          side < 0 ? hairpinLimits.leftMaxVergeReachM : hairpinLimits.rightMaxVergeReachM;

        const dropToFoot = Math.max(0.5, py + 0.55 - toeFootY);
        const batterM = Math.min(
          dropToFoot * RETAINING_WALL_BATTER_TAN,
          sideState.maxBatterM[gRow]
        );
        const wallFootReach =
          (RETAINING_WALL_SHOULDER_OFFSET_M + RETAINING_WALL_PARAPET_WIDTH_M) * wallScale +
          batterM;

        let toeOuterReach = Math.min(maxVergeReach, sideState.toeReachM[gRow]);
        if (sideState.clearanceM[gRow] < 36.0) {
          toeOuterReach = Math.min(toeOuterReach, Math.max(0.0, sideState.clearanceM[gRow] - 0.30));
        }
        const toeInnerReach = Math.max(
          0.25,
          Math.min(wallFootReach - 0.35, toeOuterReach - 0.15)
        );
        if (toeOuterReach <= toeInnerReach + 0.10) continue;

        const dirX = rx * side;
        const dirZ = rz * side;
        const ix = px + dirX * (innerW + toeInnerReach);
        const iz = pz + dirZ * (innerW + toeInnerReach);
        const ox = px + dirX * (innerW + toeOuterReach);
        const oz = pz + dirZ * (innerW + toeOuterReach);

        const iy = Math.min(py - 0.25, toeFootY + 0.18);
        let oy = toeFootY - 0.85;
        const lowerY = sideState.lowerRoadY[gRow];
        if (!Number.isNaN(lowerY) && sideState.clearanceM[gRow] < 36.0) {
          oy = Math.min(oy, lowerY - 0.35);
        }
        const floorY = sampleSafeSkirtFloorY(carvedTerrainSampler, ox, oz, dirX, dirZ);
        if (Number.isFinite(floorY)) {
          oy = Math.min(oy, floorY - 1.20);
        }
        oy = Math.max(py - 38.0, oy);

        inX[i] = ix;
        inY[i] = iy;
        inZ[i] = iz;
        outXArr[i] = ox;
        outYArr[i] = oy;
        outZArr[i] = oz;
        validRow[i] = 1;
      }

      // Emit continuous toe-skirt quads for every valid adjacent pair in the span
      let i = 0;
      while (i < spanLen - 1) {
        if (validRow[i] !== 1 || validRow[i + 1] !== 1) {
          i++;
          continue;
        }
        const runStart = i;
        let runEnd = i + 1;
        while (runEnd + 1 < spanLen && validRow[runEnd + 1] === 1) {
          runEnd++;
        }
        i = runEnd + 1;

        const baseV = posOut.length / 3;
        for (let k = runStart; k <= runEnd; k++) {
          const gRow = spanStart + k;
          const tx = stations.tanX[gRow];
          const ty = stations.tanY[gRow];
          const tz = stations.tanZ[gRow];
          const ux = stations.upX[gRow];
          const uy = stations.upY[gRow];
          const uz = stations.upZ[gRow];
          const vCoord = stations.arcLengthM[gRow] / VERGE_TILE_LENGTH_METERS;

          // Ensure cross-section segment normal points strictly upward/outward
          const ax = side < 0 ? outXArr[k] : inX[k];
          const ay = side < 0 ? outYArr[k] : inY[k];
          const az = side < 0 ? outZArr[k] : inZ[k];
          const bx = side < 0 ? inX[k] : outXArr[k];
          const by = side < 0 ? inY[k] : outYArr[k];
          const bz = side < 0 ? inZ[k] : outZArr[k];
          const [nx, ny, nz] = computeCrossSectionSegmentNormal(
            ax, ay, az, bx, by, bz, tx, ty, tz, ux, uy, uz
          );

          pushVert(inX[k], inY[k], inZ[k], nx, ny, nz, 0.90, 0.92, 0.87, 0.28, vCoord);
          pushVert(outXArr[k], outYArr[k], outZArr[k], nx, ny, nz, 0.82, 0.84, 0.80, 1.0, vCoord);
        }

        const runVertPairs = runEnd - runStart + 1;
        for (let k = 0; k < runVertPairs - 1; k++) {
          const gSeg = spanStart + runStart + k;
          const midDist = 0.5 * (dists[gSeg] + dists[gSeg + 1]);
          if (shouldSkipSecondarySegment(spline, dists, gSeg)) continue;
          if (spline.isNearCrossingAtDistance(midDist, 12.0)) continue;
          if (hasJunctions) {
            spline.sampleRoadFrame(midDist, 0, checkFrame);
            if (spline.isPointInJunctionFootprint(checkFrame.position.x, checkFrame.position.z, -2.5)) {
              continue;
            }
          }

          const a0 = baseV + k * 2;
          const b0 = a0 + 1;
          const a1 = a0 + 2;
          const b1 = a0 + 3;
          const midG = spanStart + runStart + k;
          const upX = stations.upX[midG];
          const upY = stations.upY[midG];
          const upZ = stations.upZ[midG];
          pushOrientedTri(vergeIdxOut, a0, b0, b1, upX, upY, upZ);
          pushOrientedTri(vergeIdxOut, a0, b1, a1, upX, upY, upZ);
        }
      }
    }
  }

  const totalIdxCount = vergeIdxOut.length + sidewalkIdxOut.length;
  if (totalIdxCount === 0) return null;

  const combinedIdx = new Uint32Array(totalIdxCount);
  for (let i = 0; i < vergeIdxOut.length; i++) {
    combinedIdx[i] = vergeIdxOut[i];
  }
  const sidewalkStart = vergeIdxOut.length;
  for (let i = 0; i < sidewalkIdxOut.length; i++) {
    combinedIdx[sidewalkStart + i] = sidewalkIdxOut[i];
  }

  const geom = new THREE.BufferGeometry();
  const skirtVertCount = Math.floor(posOut.length / 3);
  geom.setAttribute('position', new THREE.Float32BufferAttribute(posOut, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvOut, 2));
  geom.setAttribute('aSatColor', new THREE.BufferAttribute(new Float32Array(skirtVertCount * 3), 3));
  geom.setAttribute('aSatBlend', new THREE.BufferAttribute(new Float32Array(skirtVertCount), 1));
  geom.setAttribute('aGutterDirt', new THREE.BufferAttribute(new Float32Array(skirtVertCount), 1));
  if (vergeIdxOut.length > 0) {
    geom.addGroup(0, vergeIdxOut.length, 0);
  }
  if (sidewalkIdxOut.length > 0) {
    geom.addGroup(sidewalkStart, sidewalkIdxOut.length, 1);
  }
  geom.setIndex(new THREE.BufferAttribute(combinedIdx, 1));
  geom.computeBoundingSphere();
  return geom;
}

interface GuardrailSideRowState {
  active: Uint8Array;
  beamCenterY: Float32Array;
}

interface GuardrailRowState {
  left: GuardrailSideRowState;
  right: GuardrailSideRowState;
}

/**
 * Computes per-row, per-side continuous guardrail activation along steep downhill drop-offs (>18°)
 * and bridges/causeways, keeping retaining walls, Start/Finish/KOM/Sprint chutes, junctions,
 * crossings, turnaround bulbs, and town centers clear.
 */
function computeGuardrailRowState(
  spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  wallState: RetainingWallRowState,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number,
  urbanIntensitySampler?: (distM: number) => number,
  bridgeSpanChecker?: (distM: number) => boolean
): GuardrailRowState {
  const dists = stations.distM;
  const rowCount = dists.length;
  const left: GuardrailSideRowState = {
    active: new Uint8Array(rowCount),
    beamCenterY: new Float32Array(rowCount),
  };
  const right: GuardrailSideRowState = {
    active: new Uint8Array(rowCount),
    beamCenterY: new Float32Array(rowCount),
  };

  // Precompute barrier chutes matching roadsideClutter3d so rails never clip Start/Finish/KOM/Sprint gantries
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

  const isInChute = (canonicalD: number): boolean => {
    for (let i = 0; i < chutes.length; i++) {
      if (canonicalD >= chutes[i].startM && canonicalD <= chutes[i].endM) {
        return true;
      }
    }
    return false;
  };

  const hasJunctions = spline.roadJunctions.length > 0;
  const slopeSampler = carvedTerrainSampler ?? uncarvedTerrainSampler;
  const roadHit = { distAlongCourseM: 0, distToCenterM: 0, roadY: 0 };

  for (let row = 0; row < rowCount; row++) {
    const d = dists[row];
    const canonicalD = isCircuit ? spline.mapToCanonicalCircuitDistance(d) : d;
    const px = stations.posX[row];
    const roadY = stations.posY[row];
    const pz = stations.posZ[row];
    const rx = stations.rightX[row];
    const rz = stations.rightZ[row];

    const onBridge = bridgeSpanChecker ? bridgeSpanChecker(canonicalD) : false;
    const baseShoulderY = onBridge
      ? roadY - 0.04
      : roadY + sampleVergeDropForReach(GUARDRAIL_SHOULDER_OFFSET_M);
    const railY = baseShoulderY + GUARDRAIL_BEAM_CENTER_Y_M;
    left.beamCenterY[row] = railY;
    right.beamCenterY[row] = railY;

    if (
      spline.isFullySnappedSecondaryAtDistance(d) ||
      spline.isNearCrossingAtDistance(d, 14.0) ||
      isInChute(canonicalD) ||
      (hasJunctions && spline.isPointInJunctionFootprint(px, pz, 1.5)) ||
      spline.isNearCrossingOrTurnaroundBulb(px, pz, 14.0)
    ) {
      continue;
    }

    const urbanU = urbanIntensitySampler
      ? urbanIntensitySampler(canonicalD)
      : defaultCourseUrbanIntensityAtDistance(course, canonicalD);
    const inTown = urbanU >= 0.36;

    for (let sIdx = 0; sIdx < 2; sIdx++) {
      const side: -1 | 1 = sIdx === 0 ? -1 : 1;
      const wallSide = side < 0 ? wallState.left : wallState.right;
      const outSide = side < 0 ? left : right;
      if (wallSide.active[row] === 1) continue;

      if (!onBridge) {
        if (inTown) continue;
        if (spline.hasSwitchbackDropZoneAtDistance(d, side, 22.0)) continue;
        if (!slopeSampler) continue;

        const sideX = px + rx * (side * 4.4);
        const sideZ = pz + rz * (side * 4.4);
        const hit = spline.queryNearestRoad(sideX, sideZ, roadHit);
        if (hit && hit.distToCenterM < 2.2) continue;
        if (spline.isPointInSwitchbackDropZone(sideX, sideZ, hit, 22.0)) continue;

        const h18 = slopeSampler(px + rx * (side * 18.0), pz + rz * (side * 18.0));
        if (!Number.isFinite(h18)) continue;
        const downSlopeDeg = Math.atan2(Math.max(0, roadY - h18), 14.0) * (180 / Math.PI);
        if (downSlopeDeg <= 18.0) continue;
      }

      if (hasJunctions) {
        const probeX = px + rx * (side * 4.4);
        const probeZ = pz + rz * (side * 4.4);
        if (spline.isPointInJunctionFootprint(probeX, probeZ, 1.0)) continue;
      }

      outSide.active[row] = 1;
    }
  }

  return { left, right };
}

/**
 * Builds continuous extruded horizontal steel W-beam (or Nordic timber) guardrail spans
 * sharing the exact same adaptive road stations (`AdaptiveRoadStations3D`), hairpin clamping,
 * arc-length UVs (`v = arcLengthM / 4.0`), 3m flared end terminals, and smooth analytical
 * longitudinal curve normals with sharp cross-section creases.
 */
function buildGuardrailChunkGeometry(
  _spline: CourseSpline3D,
  course: CourseRoute,
  stations: AdaptiveRoadStations3D,
  guardrailState: GuardrailRowState,
  startRow: number,
  endRow: number
): THREE.BufferGeometry | null {
  const dists = stations.distM;
  const localRows = endRow - startRow + 1;
  if (localRows < 2) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const colOut: number[] = [];
  const uvOut: number[] = [];
  const idxOut: number[] = [];

  const profile = createRoadProfileSample3D();
  const hairpinLimits = createHairpinCrossSectionLimits();
  const halfThickM = GUARDRAIL_BEAM_THICKNESS_M * 0.5;
  const railTileLengthM = 4.0;
  const maxTaperM = 3.0;

  const pushVert = (
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    u: number,
    v: number
  ): number => {
    const idx = posOut.length / 3;
    posOut.push(x, y, z);
    normOut.push(nx, ny, nz);
    colOut.push(r, g, b);
    uvOut.push(u, v);
    return idx;
  };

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

  interface RailSection {
    arcLengthM: number;
    tanX: number;
    tanY: number;
    tanZ: number;
    rx: number;
    rz: number;
    upX: number;
    upY: number;
    upZ: number;
    ibx: number;
    iby: number;
    ibz: number;
    itx: number;
    ity: number;
    itz: number;
    otx: number;
    oty: number;
    otz: number;
    obx: number;
    oby: number;
    obz: number;
  }

  for (let sIdx = 0; sIdx < 2; sIdx++) {
    const side: -1 | 1 = sIdx === 0 ? -1 : 1;
    const sideState = side < 0 ? guardrailState.left : guardrailState.right;

    let row = startRow;
    while (row < endRow) {
      if (sideState.active[row] !== 1) {
        row++;
        continue;
      }

      const spanStart = row;
      let spanEnd = row;
      while (spanEnd + 1 <= endRow && sideState.active[spanEnd + 1] === 1) {
        spanEnd++;
      }
      row = spanEnd + 1;
      if (spanEnd <= spanStart) continue;

      let fullStartRow = spanStart;
      while (
        fullStartRow > 0 &&
        sideState.active[fullStartRow - 1] === 1 &&
        dists[spanStart] - dists[fullStartRow - 1] <= maxTaperM + 1.0
      ) {
        fullStartRow--;
      }
      let fullEndRow = spanEnd;
      while (
        fullEndRow < dists.length - 1 &&
        sideState.active[fullEndRow + 1] === 1 &&
        dists[fullEndRow + 1] - dists[spanEnd] <= maxTaperM + 1.0
      ) {
        fullEndRow++;
      }
      const fullStartD = dists[fullStartRow];
      const fullEndD = dists[fullEndRow];
      const taperLen = Math.min(maxTaperM, Math.max(0.5, 0.25 * (fullEndD - fullStartD)));
      const closeStartCap = spanStart === fullStartRow;
      const closeEndCap = spanEnd === fullEndRow;

      const spanLen = spanEnd - spanStart + 1;
      const sections: RailSection[] = new Array(spanLen);

      for (let i = 0; i < spanLen; i++) {
        const gRow = spanStart + i;
        const d = dists[gRow];
        const px = stations.posX[gRow];
        const pz = stations.posZ[gRow];
        const rx = stations.rightX[gRow];
        const rz = stations.rightZ[gRow];

        sampleRoadProfileAtDistance(d, course, profile);
        computeHairpinCrossSectionLimits(
          stations.localCurvature[gRow],
          profile.halfWidthM,
          ROAD_EDGE_LINE_INSET_M,
          GUARDRAIL_SHOULDER_OFFSET_M,
          VERGE_WIDTH_METERS,
          hairpinLimits
        );

        const baseLatAbs =
          side < 0 ? hairpinLimits.leftBarrierLatM : hairpinLimits.rightBarrierLatM;
        const tStart = smoothstep01((d - fullStartD) / taperLen);
        const tEnd = smoothstep01((fullEndD - d) / taperLen);
        const endTaper = tStart * tEnd;

        // 3m tapered end terminals dip slightly downward and flare outward cleanly into shoulder
        const centerLatAbs = baseLatAbs + (1.0 - endTaper) * 0.16;
        const centerY = sideState.beamCenterY[gRow] - (1.0 - endTaper) * 0.24;
        const halfH = GUARDRAIL_BEAM_HALF_HEIGHT_M * (0.45 + 0.55 * endTaper);

        const latIn = side * (centerLatAbs - halfThickM);
        const latOut = side * (centerLatAbs + halfThickM);
        const yBot = centerY - halfH;
        const yTop = centerY + halfH;

        sections[i] = {
          arcLengthM: stations.arcLengthM[gRow],
          tanX: stations.tanX[gRow],
          tanY: stations.tanY[gRow],
          tanZ: stations.tanZ[gRow],
          rx,
          rz,
          upX: stations.upX[gRow],
          upY: stations.upY[gRow],
          upZ: stations.upZ[gRow],
          ibx: px + rx * latIn,
          iby: yBot,
          ibz: pz + rz * latIn,
          itx: px + rx * latIn,
          ity: yTop,
          itz: pz + rz * latIn,
          otx: px + rx * latOut,
          oty: yTop,
          otz: pz + rz * latOut,
          obx: px + rx * latOut,
          oby: yBot,
          obz: pz + rz * latOut,
        };
      }

      const emitStrip = (
        getNorm: (s: RailSection) => [number, number, number],
        getA: (s: RailSection) => [number, number, number, number, number],
        getB: (s: RailSection) => [number, number, number, number, number]
      ): void => {
        const baseV = posOut.length / 3;
        for (let i = 0; i < spanLen; i++) {
          const s = sections[i];
          const v = s.arcLengthM / railTileLengthM;
          const n = getNorm(s);
          const a = getA(s);
          const b = getB(s);
          pushVert(a[0], a[1], a[2], n[0], n[1], n[2], a[3], a[3] * 0.99, a[3] * 0.97, a[4], v);
          pushVert(b[0], b[1], b[2], n[0], n[1], n[2], b[3], b[3] * 0.99, b[3] * 0.97, b[4], v);
        }
        for (let i = 0; i < spanLen - 1; i++) {
          const a0 = baseV + i * 2;
          const b0 = a0 + 1;
          const a1 = a0 + 2;
          const b1 = a0 + 3;
          if (side > 0) {
            idxOut.push(a0, b0, b1, a0, b1, a1);
          } else {
            idxOut.push(a0, b1, b0, a0, a1, b1);
          }
        }
      };

      // 4 closed beam faces with sharp cross-section creases and smooth longitudinal curve normals:
      // Strip 0: inner corrugated beam face (I_bot -> I_top)
      emitStrip(
        (s) => [-side * s.rx, 0, -side * s.rz],
        (s) => [s.ibx, s.iby, s.ibz, 0.90, 0.0],
        (s) => [s.itx, s.ity, s.itz, 1.04, 1.0]
      );
      // Strip 1: top rail flange (I_top -> O_top)
      emitStrip(
        (s) => [s.upX, s.upY, s.upZ],
        (s) => [s.itx, s.ity, s.itz, 1.06, 0.48],
        (s) => [s.otx, s.oty, s.otz, 1.04, 0.52]
      );
      // Strip 2: outer beam face (O_top -> O_bot)
      emitStrip(
        (s) => [side * s.rx, 0, side * s.rz],
        (s) => [s.otx, s.oty, s.otz, 0.98, 1.0],
        (s) => [s.obx, s.oby, s.obz, 0.84, 0.0]
      );
      // Strip 3: bottom rail underside (O_bot -> I_bot)
      emitStrip(
        (s) => [-s.upX, -s.upY, -s.upZ],
        (s) => [s.obx, s.oby, s.obz, 0.72, 0.48],
        (s) => [s.ibx, s.iby, s.ibz, 0.72, 0.52]
      );

      const emitEndCap = (s: RailSection, normalSign: -1 | 1): void => {
        const nx = s.tanX * normalSign;
        const ny = s.tanY * normalSign;
        const nz = s.tanZ * normalSign;
        const vTex = s.arcLengthM / railTileLengthM;
        const vIB = pushVert(s.ibx, s.iby, s.ibz, nx, ny, nz, 0.82, 0.82, 0.82, 0.48, vTex);
        const vIT = pushVert(s.itx, s.ity, s.itz, nx, ny, nz, 0.96, 0.96, 0.96, 0.52, vTex);
        const vOT = pushVert(s.otx, s.oty, s.otz, nx, ny, nz, 0.96, 0.96, 0.96, 0.52, vTex);
        const vOB = pushVert(s.obx, s.oby, s.obz, nx, ny, nz, 0.82, 0.82, 0.82, 0.48, vTex);
        pushOrientedTri(vIB, vIT, vOT, nx, ny, nz);
        pushOrientedTri(vIB, vOT, vOB, nx, ny, nz);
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
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvOut, 2));
  geom.setIndex(idxOut);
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
  sharedDualPillarGeom: THREE.BufferGeometry,
  sharedDualCapGeom: THREE.BufferGeometry,
  sharedBannerGeom: THREE.BoxGeometry,
  sharedLineGeom: THREE.PlaneGeometry,
  sharedSolidColorMats: Map<number, THREE.MeshLambertMaterial>,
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

  const getCachedSolidMat = (hex: number): THREE.MeshLambertMaterial => {
    let mat = sharedSolidColorMats.get(hex);
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({ color: hex, fog: true });
      sharedSolidColorMats.set(hex, mat);
      materialsToDispose.push(mat);
    }
    return mat;
  };

  let pillarMat: THREE.MeshLambertMaterial;
  let capMat: THREE.MeshLambertMaterial;
  if (spec.isSharedStartFinish) {
    // Shared Start/Finish arch mutates pillar/cap colors live on the final lap
    pillarMat = new THREE.MeshLambertMaterial({ color: pillarColor, fog: true });
    capMat = new THREE.MeshLambertMaterial({ color: accentColor, fog: true });
    materialsToDispose.push(pillarMat, capMat);
  } else {
    pillarMat = getCachedSolidMat(pillarColor);
    capMat = getCachedSolidMat(accentColor);
  }

  const dualPillars = new THREE.Mesh(sharedDualPillarGeom, pillarMat);
  dualPillars.castShadow = true;
  dualPillars.matrixAutoUpdate = false;
  dualPillars.updateMatrix();
  gantry.add(dualPillars);

  const dualCaps = new THREE.Mesh(sharedDualCapGeom, capMat);
  dualCaps.castShadow = true;
  dualCaps.matrixAutoUpdate = false;
  dualCaps.updateMatrix();
  gantry.add(dualCaps);

  const bannerTex = createArchBannerTexture(spec);
  texturesToDispose.push(bannerTex);

  const faceBannerMat = new THREE.MeshLambertMaterial({
    map: bannerTex,
    emissive: new THREE.Color(0x2a2a2a),
    fog: true,
  });
  materialsToDispose.push(faceBannerMat);

  // Reuse pillarMat for banner sides (identical color) to save material switches
  const startBannerMats: THREE.Material[] = [
    pillarMat,
    pillarMat,
    pillarMat,
    pillarMat,
    faceBannerMat,
    faceBannerMat,
  ];

  // BoxGeometry material order: +X, -X, +Y, -Y, +Z (facing oncoming riders), -Z (rear)
  const bannerBoard = new THREE.Mesh(sharedBannerGeom, startBannerMats);
  bannerBoard.position.set(0, 5.25, 0);
  bannerBoard.castShadow = true;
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
  stripMesh.receiveShadow = true;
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
  markingsMesh: THREE.Mesh | null;
  vergeMesh: THREE.Mesh | null;
  wallMesh: THREE.Mesh | null;
  wallSkirtMesh: THREE.Mesh | null;
  guardrailMesh: THREE.Mesh | null;
  v2SkirtMesh: THREE.Mesh | null;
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
  outPadCullEntries: DistanceCullEntry[],
  ribinouTex?: THREE.Texture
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
  const padRibinouMat = new THREE.MeshLambertMaterial({
    map: ribinouTex ?? sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    fog: true,
  });
  materialsToDispose.push(padTarmacMat, padCobblesMat, padSterratoMat, padRibinouMat);
  const padMats = [padTarmacMat, padCobblesMat, padSterratoMat, padRibinouMat];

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
 * Builds the chunked extruded 3D road ribbon (~1.6km chunks), lifted edge/center road markings,
 * verge/embankment apron chunks, battered retaining walls, continuous guardrails, overhead course
 * arches, sparse climb road chalk decals, and biome-colored base ground plane.
 */
export function buildCourseRoadMeshes(
  spline: CourseSpline3D,
  course: CourseRoute,
  themeOverride?: RouteTheme,
  carvedTerrainSampler?: (x: number, z: number) => number,
  uncarvedTerrainSampler?: (x: number, z: number) => number,
  options?: BuildCourseRoadOptions
): BuiltCourseMeshes {
  const root = new THREE.Group();
  root.name = `course-road-${course.id}`;

  const scenery = resolveCourseSceneryConfig(course, themeOverride ?? course.theme);
  const biomeId = scenery.preset.id;
  const landColorHex = scenery.preset.landColor || '#4d7c4a';

  const geometries: THREE.BufferGeometry[] = [];
  const dynamicRibbonAndMarkingsGeometries: THREE.BufferGeometry[] = [];
  const dynamicVergeAndWallGeometries: THREE.BufferGeometry[] = [];
  const v2SkirtGeometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const archMarkers: ArchMarker3D[] = [];
  const roadChunks: RoadChunkCullEntry[] = [];
  const extraCullEntries: DistanceCullEntry[] = [];

  // 1. Road Surface Textures & Materials (Sun-Faded Tarmac, Cobbles, Biome-Adapted Sterrato)
  const climateEst = getImmediateRouteClimateProfile(course, themeOverride ?? course.theme);
  const isAustralia = isAustraliaRegion(
    spline.meanLat,
    spline.originLon,
    `${course.id} ${course.name} ${course.description ?? ''}`
  );
  const isAridShoulder =
    climateEst.meanAridityIndex < 22 || biomeId === 'arid' || biomeId === 'desert' || isAustralia;
  const isSunlitRoadBiome =
    isAridShoulder || biomeId === 'mediterranean' || biomeId === 'tuscany';
  const vergeGrassRGB = computeBiomeVergeGrassRGB(
    landColorHex,
    isAridShoulder,
    isAustralia,
    biomeId
  );
  const tarmacTex = createTarmacTexture(isSunlitRoadBiome);
  const cobblesTex = createCobblesTexture();
  const cobblesNormalMap = buildCobblesNormalMap(256);
  const sterratoTex = createSterratoTexture(biomeId, vergeGrassRGB);
  const ribinouTex = createRibinouTexture(biomeId, isAridShoulder, vergeGrassRGB);
  const markingsTex = createRoadMarkingsTexture();
  const guardrailTex = createGuardrailTexture(biomeId === 'nordic');
  textures.push(
    tarmacTex,
    cobblesTex,
    cobblesNormalMap,
    sterratoTex,
    ribinouTex,
    markingsTex,
    guardrailTex
  );

  const v2WeatheredTarmacUniform = { value: 0.0 };
  let v2ModeActive = false;
  const tarmacMat = new THREE.MeshLambertMaterial({
    map: tarmacTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    fog: true,
  });
  tarmacMat.customProgramCacheKey = () => 'chasse-tarmac-v2-weathering';
  tarmacMat.onBeforeCompile = (shader) => {
    shader.uniforms.uV2WeatheredTarmac = v2WeatheredTarmacUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vTarmacWorldXZ;
varying float vTarmacCrossU;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 tarmacWorldPos = modelMatrix * vec4(transformed, 1.0);
vTarmacWorldXZ = tarmacWorldPos.xz;
vTarmacCrossU = uv.x;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uV2WeatheredTarmac;
varying vec2 vTarmacWorldXZ;
varying float vTarmacCrossU;
float tarmacHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}
float tarmacNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(tarmacHash(i), tarmacHash(i + vec2(1.0, 0.0)), u.x),
    mix(tarmacHash(i + vec2(0.0, 1.0)), tarmacHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
if (uV2WeatheredTarmac > 0.5) {
  // Low-frequency sun-faded/patched asphalt variation
  float macroPatch = tarmacNoise(vTarmacWorldXZ * 0.045);
  float midPatch = tarmacNoise(vTarmacWorldXZ * 0.22 + vec2(9.1, 4.7));
  // Fine aggregate grit up close (smooth value noise — zero square floor-hash checker grids)
  float fineGrain = tarmacNoise(vTarmacWorldXZ * 3.4);
  float microGrit = tarmacNoise(vTarmacWorldXZ * 7.8 + vec2(4.3, 12.1));
  // Faint dual tire-track wear lanes centered around road UV u=0.27 & u=0.73
  float trackL = exp(-pow((vTarmacCrossU - 0.27) / 0.11, 2.0));
  float trackR = exp(-pow((vTarmacCrossU - 0.73) / 0.11, 2.0));
  float tireWear = clamp(trackL + trackR, 0.0, 1.0);
  // Subtle dark debris/gutter darkening (~0.86x) right along the white edge line
  float edgeDist = abs(vTarmacCrossU - 0.5);
  float gutterBand = exp(-pow((edgeDist - 0.456) / 0.018, 2.0));
  // 2-frequency world-XZ procedural noise (1.4m & 0.25m) to feather outer lip cleanly into terrain
  float lipNoise =
    (tarmacNoise(vTarmacWorldXZ * 0.714 + vec2(3.7, 11.3)) - 0.5) * 0.65 +
    (tarmacNoise(vTarmacWorldXZ * 4.0 + vec2(19.1, 5.9)) - 0.5) * 0.35;
  if (edgeDist > 0.483 + lipNoise * 0.018) {
    discard;
  }
  // Weathered dusty earth / crumbling asphalt lip along the organic grass verge edge
  float edgeDust = smoothstep(0.420, 0.486, edgeDist + lipNoise * 0.020);
  float lipGrit = tarmacNoise(vTarmacWorldXZ * 3.8) * 0.18 + tarmacNoise(vTarmacWorldXZ * 9.2 + vec2(7.1, 2.9)) * 0.09;
  // Sun-bleached rural chip-seal asphalt: warmer mineral aggregate grey with subtle wheel-track polish
  float tarmacTone = 1.12 + (macroPatch - 0.5) * 0.22 + (midPatch - 0.5) * 0.12 + (fineGrain - 0.5) * 0.12 + (microGrit - 0.5) * 0.06;
  tarmacTone *= mix(1.0, 0.92, tireWear);
  tarmacTone *= mix(1.0, 0.88, gutterBand);
  diffuseColor.rgb *= tarmacTone * vec3(1.04, 1.01, 0.94);
  vec3 lipEarth = vec3(0.36, 0.34, 0.25) * (0.86 + lipGrit);
  diffuseColor.rgb = mix(diffuseColor.rgb, lipEarth, edgeDust * 0.72);
}`
      );
  };
  const cobblesMat = new THREE.MeshLambertMaterial({
    map: cobblesTex,
    normalMap: cobblesNormalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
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
  const ribinouMat = new THREE.MeshLambertMaterial({
    map: ribinouTex,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
    fog: true,
  });
  const markingsMat = new THREE.MeshLambertMaterial({
    map: markingsTex,
    alphaTest: 0.5,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    fog: true,
  });
  markingsMat.customProgramCacheKey = () => 'chasse-markings-v2-adaptive';
  markingsMat.onBeforeCompile = (shader) => {
    shader.uniforms.uV2WeatheredTarmac = v2WeatheredTarmacUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aMarkingAlpha;
varying float vMarkingAlpha;
varying vec2 vMarkingWorldXZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vMarkingAlpha = aMarkingAlpha;
vec4 markingWp = modelMatrix * vec4(transformed, 1.0);
vMarkingWorldXZ = markingWp.xz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uV2WeatheredTarmac;
varying float vMarkingAlpha;
varying vec2 vMarkingWorldXZ;
float markHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}
float markNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(markHash(i), markHash(i + vec2(1.0, 0.0)), u.x),
    mix(markHash(i + vec2(0.0, 1.0)), markHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
if (uV2WeatheredTarmac > 0.5) {
  if (vMarkingAlpha < 0.03) {
    discard;
  }
  // Weathered rural road paint: aggregate chips & sun-faded chalk patina
  float macroWear = markNoise(vMarkingWorldXZ * 0.14 + vec2(3.1, 7.9));
  float chipWear = markNoise(vMarkingWorldXZ * 5.2 + vec2(11.3, 4.7));
  float wearMask = smoothstep(0.18, 0.78, chipWear * 0.65 + macroWear * 0.35 + vMarkingAlpha * 0.42);
  diffuseColor.rgb *= vec3(0.86, 0.85, 0.81);
  diffuseColor.a *= vMarkingAlpha * mix(0.45, 1.0, wearMask);
}`
      );
  };
  materials.push(tarmacMat, cobblesMat, sterratoMat, ribinouMat, markingsMat);
  const roadSurfaceMaterials = [tarmacMat, cobblesMat, sterratoMat, ribinouMat];

  // 2. Dynamic-Edge Grassy/Muddy/Dusty Verge Apron Material
  const vergeTex = createVergeTexture(landColorHex, isAridShoulder, isAustralia, false, biomeId);
  const unpavedVergeTex = createVergeTexture(landColorHex, isAridShoulder, isAustralia, true, biomeId);
  const vergeNormalMap = buildVergeNormalMap({
    isAridShoulder,
    isAustralia,
    omitGravelLip: false,
  });
  const unpavedVergeNormalMap = buildVergeNormalMap({
    isAridShoulder,
    isAustralia,
    omitGravelLip: true,
  });
  textures.push(vergeTex, unpavedVergeTex, vergeNormalMap, unpavedVergeNormalMap);
  const vergeSatEnabledUniform = { value: 1.0 };
  const gutterEarthSrgb: readonly [number, number, number] = isAustralia
    ? [142, 92, 60]
    : isAridShoulder
      ? [138, 112, 78]
      : biomeId === 'tuscany' || biomeId === 'mediterranean'
        ? [122, 100, 72]
        : [80, 65, 46];
  const gutterEarthLinear = new THREE.Color().setRGB(
    gutterEarthSrgb[0] / 255,
    gutterEarthSrgb[1] / 255,
    gutterEarthSrgb[2] / 255,
    THREE.SRGBColorSpace
  );
  const gutterEarthUniform = { value: gutterEarthLinear };
  const applyVergeSatelliteBlendShader = (
    mat: THREE.MeshLambertMaterial,
    cacheKey: string
  ) => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uVergeSatEnabled = vergeSatEnabledUniform;
      shader.uniforms.uGutterEarthColor = gutterEarthUniform;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec3 aSatColor;
attribute float aSatBlend;
attribute float aGutterDirt;
varying vec2 vVergeWorldXZ;
varying float vVergeU;
varying vec3 vVergeSatColor;
varying float vVergeSatBlend;
varying float vVergeGutter;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vec4 vergeWorldPos = modelMatrix * vec4(transformed, 1.0);
vVergeWorldXZ = vergeWorldPos.xz;
vVergeU = uv.x;
vVergeSatColor = aSatColor;
vVergeSatBlend = aSatBlend;
vVergeGutter = aGutterDirt;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uVergeSatEnabled;
uniform vec3 uGutterEarthColor;
varying vec2 vVergeWorldXZ;
varying float vVergeU;
varying vec3 vVergeSatColor;
varying float vVergeSatBlend;
varying float vVergeGutter;
float vergeHash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float vergeNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = vergeHash2(i);
  float b = vergeHash2(i + vec2(1.0, 0.0));
  float c = vergeHash2(i + vec2(0.0, 1.0));
  float d = vergeHash2(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
if (uVergeSatEnabled > 0.5 && vVergeSatBlend > 0.001) {
  float satMix = clamp(vVergeSatBlend, 0.0, 1.0);
  float texLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float satMicro = (vergeNoise2(vVergeWorldXZ * 3.8) - 0.5) * 0.10 + (vergeNoise2(vVergeWorldXZ * 14.5) - 0.5) * 0.08;
  float normGrain = clamp(1.0 + clamp(texLum - 0.22, -0.14, 0.14) * 0.75 + satMicro, 0.78, 1.22);
  float edgeGrain = mix(normGrain, 1.0, smoothstep(0.45, 0.92, vVergeU));
  vec3 matchedSat = vVergeSatColor * edgeGrain;
  diffuseColor.rgb = mix(diffuseColor.rgb, matchedSat, satMix);
}
if (vVergeGutter > 0.001 && vVergeU < 0.095) {
  float gLo = vergeNoise2(vVergeWorldXZ * 0.48 + vec2(5.1, 19.3));
  float gMid = vergeNoise2(vVergeWorldXZ * 1.85 + vec2(31.7, 11.9));
  float gFine = vergeNoise2(vVergeWorldXZ * 7.2 + vec2(2.3, 47.1));
  float gSpeck = vergeNoise2(vVergeWorldXZ * 22.0 + vec2(17.9, 61.3));
  float gStr = clamp(vVergeGutter, 0.0, 1.0);
  float gutterEdge = 0.018 + 0.016 * gStr
    + (gLo - 0.5) * 0.014 + (gMid - 0.5) * 0.012 + (gFine - 0.5) * 0.008;
  float gutterMask = (1.0 - smoothstep(max(0.004, gutterEdge - 0.014), gutterEdge + 0.008, vVergeU)) * gStr;
  float troughCenter = max(0.006, gutterEdge * 0.46);
  float troughAO = exp(-pow((vVergeU - troughCenter) / max(0.008, gutterEdge * 0.42), 2.0));
  float bankLipShadow = exp(-pow((vVergeU - gutterEdge) / 0.012, 2.0)) * gStr;
  vec3 baseGutterEarth = uGutterEarthColor;
  if (uVergeSatEnabled > 0.5 && vVergeSatBlend > 0.001) {
    vec3 localSatEarth = vVergeSatColor * vec3(0.62, 0.54, 0.40);
    baseGutterEarth = mix(uGutterEarthColor, localSatEarth, smoothstep(0.0, 0.045, vVergeU) * 0.42 * clamp(vVergeSatBlend, 0.0, 1.0));
  }
  vec3 earthMottle = baseGutterEarth * (0.76 + gMid * 0.34 + gSpeck * 0.24 - troughAO * 0.22);
  vec3 sandyGrit = baseGutterEarth * vec3(1.38, 1.32, 1.18);
  earthMottle = mix(earthMottle, sandyGrit, smoothstep(0.68, 0.92, gFine * 0.4 + gSpeck * 0.6) * 0.45);
  diffuseColor.rgb *= (1.0 - bankLipShadow * 0.24);
  diffuseColor.rgb = mix(diffuseColor.rgb, earthMottle, gutterMask);
}`
        );
    };
  };
  const vergeMat = new THREE.MeshLambertMaterial({
    map: vergeTex,
    normalMap: vergeNormalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    vertexColors: true,
    fog: true,
  });
  const unpavedVergeMat = new THREE.MeshLambertMaterial({
    map: unpavedVergeTex,
    normalMap: unpavedVergeNormalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    vertexColors: true,
    fog: true,
  });
  applyVergeSatelliteBlendShader(vergeMat, 'chasse-verge-sat-blend-v3');
  applyVergeSatelliteBlendShader(unpavedVergeMat, 'chasse-unpaved-verge-sat-blend-v3');
  materials.push(vergeMat, unpavedVergeMat);

  // 2A-urban. Crisp Concrete/Limestone Sidewalk & Granite Curb Material
  const sidewalkTex = createUrbanSidewalkTexture();
  textures.push(sidewalkTex);
  const sidewalkMat = new THREE.MeshLambertMaterial({
    map: sidewalkTex,
    vertexColors: true,
    fog: true,
  });
  materials.push(sidewalkMat);
  const vergeMaterials: THREE.Material[] = [vergeMat, sidewalkMat, unpavedVergeMat];

  // 2B. Weathered Alpine Stone/Concrete Retaining Wall Material (fog: true, FrontSide)
  const wallTex = createRetainingWallTexture();
  textures.push(wallTex);
  const wallMat = new THREE.MeshLambertMaterial({
    map: wallTex,
    vertexColors: true,
    side: THREE.FrontSide,
    fog: true,
  });
  const guardrailMat = new THREE.MeshLambertMaterial({
    map: guardrailTex,
    vertexColors: true,
    side: THREE.FrontSide,
    fog: true,
  });
  // V2-only opaque terrain-rooted shoulder & battered retaining wall material (zero transparency, zero sheen):
  //   0.00..0.55m -> matte crushed gravel lip (roughness 0.96, matched to tarmac or sterrato)
  //   0.55..1.25m -> matte climate earth/verge tuck entering terrain (roughness 0.96)
  //   >0.42m drop -> weathered coursed stone/concrete masonry retaining wall with world-scale UVs
  const v2EarthColor = new THREE.Color(
    isAridShoulder || biomeId === 'tuscany' || biomeId === 'mediterranean'
      ? '#8a7e5a'
      : landColorHex
  ).lerp(
    new THREE.Color(isAridShoulder || biomeId === 'tuscany' || biomeId === 'mediterranean' ? '#7d734f' : '#5f6448'),
    isAridShoulder || biomeId === 'tuscany' || biomeId === 'mediterranean' ? 0.35 : 0.48
  );
  const v2GravelLipColor = new THREE.Color(isAridShoulder ? '#9c927f' : '#6a6656');
  const v2SterratoLipColor = new THREE.Color('#b69e74');
  const v2MasonryColor = new THREE.Color(isAridShoulder ? '#8d8373' : '#7a776f');
  const v2EmbankmentSkirtMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    metalness: 0.0,
    vertexColors: true,
    transparent: false,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: THREE.DoubleSide,
    fog: true,
  });
  v2EmbankmentSkirtMat.customProgramCacheKey = () => 'chasse-v2-opaque-plunge-shoulder-v6';
  v2EmbankmentSkirtMat.onBeforeCompile = (shader) => {
    shader.uniforms.uV2EarthColor = { value: v2EarthColor };
    shader.uniforms.uV2GravelLipColor = { value: v2GravelLipColor };
    shader.uniforms.uV2SterratoLipColor = { value: v2SterratoLipColor };
    shader.uniforms.uV2MasonryColor = { value: v2MasonryColor };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aSurfaceMix;
attribute float aWallDropM;
attribute float aUrbanMix;
varying vec2 vSkirtWorldXZ;
varying float vSkirtAcross;
varying float vSkirtArcM;
varying float vSkirtDropM;
varying float vSkirtSterrato;
varying float vSkirtUrbanMix;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 skirtWp = modelMatrix * vec4(transformed, 1.0);
vSkirtWorldXZ = skirtWp.xz;
vSkirtAcross = uv.x;
vSkirtArcM = uv.y;
vSkirtDropM = aWallDropM;
vSkirtSterrato = aSurfaceMix;
vSkirtUrbanMix = aUrbanMix;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uV2EarthColor;
uniform vec3 uV2GravelLipColor;
uniform vec3 uV2SterratoLipColor;
uniform vec3 uV2MasonryColor;
varying vec2 vSkirtWorldXZ;
varying float vSkirtAcross;
varying float vSkirtArcM;
varying float vSkirtDropM;
varying float vSkirtSterrato;
varying float vSkirtUrbanMix;
float skirtHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}
float skirtNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(skirtHash(i), skirtHash(i + vec2(1.0, 0.0)), u.x),
    mix(skirtHash(i + vec2(0.0, 1.0)), skirtHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
// World-XZ multi-scale noise (zero diagonal UV striping)
float snMacro = skirtNoise(vSkirtWorldXZ * 0.24 + vec2(2.3, 8.7));
float snMid = skirtNoise(vSkirtWorldXZ * 1.65 + vec2(11.1, 4.9));
float snFine = skirtNoise(vSkirtWorldXZ * 6.8 + vec2(6.4, 15.2));
float snAgg = skirtNoise(vSkirtWorldXZ * 14.5 + vec2(19.7, 3.1));

float gravelMask = 1.0 - smoothstep(0.18, 0.44, vSkirtAcross + (snMid - 0.5) * 0.14);
vec3 lipCol = mix(uV2GravelLipColor, uV2SterratoLipColor, vSkirtSterrato);
lipCol *= 0.86 + (snFine - 0.5) * 0.16 + (snAgg - 0.5) * 0.18 + (snMid - 0.5) * 0.10;

vec3 earthCol = uV2EarthColor * (0.85 + (snMacro - 0.5) * 0.20 + (snMid - 0.5) * 0.16 + (snFine - 0.5) * 0.12);

// World-scale (meters) coursed weathered masonry & earth tone down retaining wall faces
float courseId = floor(vSkirtDropM / 0.52);
float rowF = fract(vSkirtDropM / 0.52);
float colCoord = vSkirtArcM / 1.15 + mod(courseId, 2.0) * 0.5;
float colF = fract(colCoord);
float blockRand = skirtHash(vec2(floor(colCoord), courseId));
float wallGrain = skirtNoise(vec2(vSkirtArcM * 1.75, vSkirtDropM * 1.75));
float wallWeather = skirtNoise(vec2(vSkirtArcM * 0.22 + 4.1, vSkirtDropM * 0.14 + 1.9));
float hJoint = smoothstep(0.0, 0.08, rowF) * smoothstep(1.0, 0.92, rowF);
float vJoint = smoothstep(0.0, 0.045, colF) * smoothstep(1.0, 0.955, colF);
float jointShade = mix(0.68, 1.0, hJoint * vJoint);
vec3 masonryBase = mix(uV2MasonryColor, uV2EarthColor * 0.92, 0.26 + (wallWeather - 0.5) * 0.22);
vec3 wallCol = masonryBase * (0.84 + blockRand * 0.16 + (wallGrain - 0.5) * 0.12) * jointShade;

float wallMix = smoothstep(0.42, 0.95, vSkirtDropM);
vec3 slopeCol = mix(earthCol, wallCol, wallMix);
vec3 ruralCol = mix(slopeCol, lipCol, gravelMask);

// European town concrete sidewalk & dressed granite curbstone (V2 urban blend)
float uMix = clamp(vSkirtUrbanMix, 0.0, 1.0);
if (uMix > 0.005) {
  float gutterMask = 1.0 - smoothstep(0.04, 0.11, vSkirtAcross);
  float curbBand = smoothstep(0.08, 0.13, vSkirtAcross) * (1.0 - smoothstep(0.30, 0.36, vSkirtAcross));
  float curbJointF = fract(vSkirtArcM);
  float curbJoint = smoothstep(0.0, 0.025, curbJointF) * smoothstep(1.0, 0.975, curbJointF);
  float curbTopBevel = smoothstep(0.11, 0.16, vSkirtAcross) * (1.0 - smoothstep(0.18, 0.25, vSkirtAcross));
  vec3 curbCol = vec3(0.66, 0.65, 0.61) * (0.90 + (snFine - 0.5) * 0.12 + (snAgg - 0.5) * 0.08);
  curbCol *= mix(0.76, 1.0, curbJoint) * (1.0 + curbTopBevel * 0.08);

  float slabJointF = fract(vSkirtArcM / 1.8);
  float slabJoint = smoothstep(0.0, 0.018, slabJointF) * smoothstep(1.0, 0.982, slabJointF);
  float slabId = floor(vSkirtArcM / 1.8);
  float slabTone = 0.94 + skirtHash(vec2(slabId, 17.3)) * 0.10;
  vec3 walkCol = vec3(0.55, 0.54, 0.51) * slabTone;
  walkCol *= 0.90 + (snMacro - 0.5) * 0.14 + (snFine - 0.5) * 0.10 + (snAgg - 0.5) * 0.10;
  walkCol *= mix(0.80, 1.0, slabJoint);

  vec3 gutterCol = vec3(0.30, 0.30, 0.29) * (0.88 + (snFine - 0.5) * 0.16);
  vec3 urbanCol = mix(walkCol, curbCol, curbBand);
  urbanCol = mix(urbanCol, gutterCol, gutterMask);
  urbanCol = mix(urbanCol, wallCol, smoothstep(0.24, 0.72, vSkirtDropM));
  ruralCol = mix(ruralCol, urbanCol, uMix * (1.0 - wallMix));
}

diffuseColor.rgb *= ruralCol;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(0.96, 0.84, clamp(vSkirtUrbanMix, 0.0, 1.0));`
      );
  };
  materials.push(wallMat, guardrailMat, v2EmbankmentSkirtMat);

  const ribbonChunksGroup = new THREE.Group();
  ribbonChunksGroup.name = 'road-ribbon';
  ribbonChunksGroup.matrixAutoUpdate = false;
  ribbonChunksGroup.updateMatrix();

  const markingsChunksGroup = new THREE.Group();
  markingsChunksGroup.name = 'road-markings';
  markingsChunksGroup.matrixAutoUpdate = false;
  markingsChunksGroup.updateMatrix();

  const vergeChunksGroup = new THREE.Group();
  vergeChunksGroup.name = 'road-verge-apron';
  vergeChunksGroup.matrixAutoUpdate = false;
  vergeChunksGroup.updateMatrix();

  const wallChunksGroup = new THREE.Group();
  wallChunksGroup.name = 'road-retaining-walls';
  wallChunksGroup.matrixAutoUpdate = false;
  wallChunksGroup.updateMatrix();

  const wallSkirtChunksGroup = new THREE.Group();
  wallSkirtChunksGroup.name = 'road-wall-skirts';
  wallSkirtChunksGroup.matrixAutoUpdate = false;
  wallSkirtChunksGroup.updateMatrix();

  const guardrailChunksGroup = new THREE.Group();
  guardrailChunksGroup.name = 'road-guardrails';
  guardrailChunksGroup.matrixAutoUpdate = false;
  guardrailChunksGroup.updateMatrix();

  const v2EmbankmentSkirtGroup = new THREE.Group();
  v2EmbankmentSkirtGroup.name = 'road-v2-embankment-skirts';
  v2EmbankmentSkirtGroup.visible = false;
  v2EmbankmentSkirtGroup.matrixAutoUpdate = false;
  v2EmbankmentSkirtGroup.updateMatrix();

  // Split road ribbon, markings, verge apron, retaining walls, and guardrails into ~1.6km culled chunks
  const pinDists = collectCoursePinDistances(course);
  const isTuscanyDirt = biomeId === 'tuscany';
  let currentQualityTier: RoadSubdivisionQuality = options?.qualityTier ?? 'high';
  let activeCarvedSampler = carvedTerrainSampler;
  let activeUncarvedSampler = uncarvedTerrainSampler;
  let activeV2TerrainSampler: ((x: number, z: number) => number | null) | null =
    uncarvedTerrainSampler ?? null;
  let activeV2UrbanSampler: ((x: number, z: number) => number) | null = null;
  let maxV2SkirtDepthM = V2_SAFETY_TUCK_DROP_M;
  let activeUrbanSampler = options?.urbanIntensitySampler;
  let activeMetroSampler = options?.metroIntensitySampler;
  let activeBridgeSpanChecker = options?.bridgeSpanChecker;
  let activeVergeSatSampler:
    | ((x: number, z: number, out: { r: number; g: number; b: number }) => boolean)
    | null = null;
  const vergeSatSampleScratch = { r: 0, g: 0, b: 0 };
  const vergeSatTmpColor = new THREE.Color();

  const applyVergeSatelliteColors = (
    sampler: ((x: number, z: number, out: { r: number; g: number; b: number }) => boolean) | null
  ): number => {
    activeVergeSatSampler = sampler;
    let updatedVerts = 0;
    for (let i = 0; i < vergeChunksGroup.children.length; i++) {
      const obj = vergeChunksGroup.children[i];
      if (!(obj instanceof THREE.Mesh)) continue;
      const geom = obj.geometry;
      const satColorAttr = geom.getAttribute('aSatColor') as THREE.BufferAttribute | undefined;
      const satBlendAttr = geom.getAttribute('aSatBlend') as THREE.BufferAttribute | undefined;
      const sampleXZ = geom.userData?.vergeSatSampleXZ as Float32Array | undefined;
      const eligible = geom.userData?.vergeSatEligible as Uint8Array | undefined;
      if (!satColorAttr || !satBlendAttr || !sampleXZ || !eligible) continue;

      const colorArr = satColorAttr.array as Float32Array;
      const blendArr = satBlendAttr.array as Float32Array;
      const vertCount = eligible.length;
      let dirty = false;

      for (let v = 0; v < vertCount; v++) {
        if (!sampler || eligible[v] === 0) {
          if (blendArr[v] !== 0) {
            blendArr[v] = 0;
            dirty = true;
          }
          continue;
        }
        const sx = sampleXZ[v * 2];
        const sz = sampleXZ[v * 2 + 1];
        if (sampler(sx, sz, vergeSatSampleScratch)) {
          vergeSatTmpColor.setRGB(
            vergeSatSampleScratch.r / 255,
            vergeSatSampleScratch.g / 255,
            vergeSatSampleScratch.b / 255,
            THREE.SRGBColorSpace
          );
          const cIdx = v * 3;
          colorArr[cIdx] = vergeSatTmpColor.r;
          colorArr[cIdx + 1] = vergeSatTmpColor.g;
          colorArr[cIdx + 2] = vergeSatTmpColor.b;
          blendArr[v] = 1.0;
          updatedVerts++;
          dirty = true;
        } else if (blendArr[v] !== 0) {
          blendArr[v] = 0;
          dirty = true;
        }
      }

      if (dirty) {
        satColorAttr.needsUpdate = true;
        satBlendAttr.needsUpdate = true;
      }
    }
    return updatedVerts;
  };

  let roadStations = spline.buildAdaptiveStations({
    qualityTier: currentQualityTier,
    pinnedDistances: pinDists,
  });
  let chunkRanges = partitionRoadChunkRanges(roadStations.distM, ROAD_CHUNK_LENGTH_M);
  let wallState = computeRetainingWallRowState(
    spline,
    course,
    roadStations,
    activeCarvedSampler,
    activeUncarvedSampler
  );
  let guardrailState = computeGuardrailRowState(
    spline,
    course,
    roadStations,
    wallState,
    activeCarvedSampler,
    activeUncarvedSampler,
    activeUrbanSampler,
    activeBridgeSpanChecker
  );

  const chunkCounts = {
    road: 0,
    wall: 0,
    rail: 0,
  };
  let liveResult: BuiltCourseMeshes | null = null;

  const syncResultCounts = () => {
    if (liveResult) {
      liveResult.roadChunkCount = chunkCounts.road;
      liveResult.retainingWallChunkCount = chunkCounts.wall;
      liveResult.guardrailChunkCount = chunkCounts.rail;
    }
  };

  const rebuildV2SkirtsOnly = () => {
    v2EmbankmentSkirtGroup.clear();
    for (let i = 0; i < v2SkirtGeometries.length; i++) {
      v2SkirtGeometries[i].dispose();
    }
    v2SkirtGeometries.length = 0;

    const skirtStats = { maxSkirtDepthM: V2_SAFETY_TUCK_DROP_M };
    for (let i = 0; i < roadChunks.length; i++) {
      const ch = roadChunks[i];
      const [startRow, endRow] = chunkRanges[ch.chunkIndex];
      const wasVisible = ch.ribbonMesh
        ? ch.ribbonMesh.visible
        : ch.v2SkirtMesh
          ? ch.v2SkirtMesh.visible
          : true;

      const v2SkirtGeom = buildV2EmbankmentSkirtChunkGeometry(
        spline,
        course,
        roadStations,
        startRow,
        endRow,
        activeBridgeSpanChecker,
        activeV2TerrainSampler,
        skirtStats,
        activeV2UrbanSampler
      );
      if (v2SkirtGeom) {
        v2SkirtGeometries.push(v2SkirtGeom);
        if (ch.v2SkirtMesh) {
          ch.v2SkirtMesh.geometry = v2SkirtGeom;
          ch.v2SkirtMesh.visible = wasVisible && v2ModeActive;
          v2EmbankmentSkirtGroup.add(ch.v2SkirtMesh);
        } else {
          const v2SkirtMesh = new THREE.Mesh(v2SkirtGeom, v2EmbankmentSkirtMat);
          v2SkirtMesh.name = `road-v2-skirt-chunk-${ch.chunkIndex}`;
          v2SkirtMesh.receiveShadow = true;
          v2SkirtMesh.frustumCulled = true;
          v2SkirtMesh.visible = wasVisible && v2ModeActive;
          v2SkirtMesh.matrixAutoUpdate = false;
          v2SkirtMesh.updateMatrix();
          v2EmbankmentSkirtGroup.add(v2SkirtMesh);
          ch.v2SkirtMesh = v2SkirtMesh;
        }
      } else {
        ch.v2SkirtMesh = null;
      }
    }
    maxV2SkirtDepthM = skirtStats.maxSkirtDepthM;
    return maxV2SkirtDepthM;
  };

  const rebuildDynamicShoulderChunks = () => {
    wallState = computeRetainingWallRowState(
      spline,
      course,
      roadStations,
      activeCarvedSampler,
      activeUncarvedSampler
    );
    guardrailState = computeGuardrailRowState(
      spline,
      course,
      roadStations,
      wallState,
      activeCarvedSampler,
      activeUncarvedSampler,
      activeUrbanSampler,
      activeBridgeSpanChecker
    );

    vergeChunksGroup.clear();
    wallChunksGroup.clear();
    wallSkirtChunksGroup.clear();
    guardrailChunksGroup.clear();
    v2EmbankmentSkirtGroup.clear();
    for (let i = 0; i < dynamicVergeAndWallGeometries.length; i++) {
      dynamicVergeAndWallGeometries[i].dispose();
    }
    dynamicVergeAndWallGeometries.length = 0;
    for (let i = 0; i < v2SkirtGeometries.length; i++) {
      v2SkirtGeometries[i].dispose();
    }
    v2SkirtGeometries.length = 0;

    let nextWallChunkCount = 0;
    let nextGuardrailChunkCount = 0;
    const skirtStats = { maxSkirtDepthM: V2_SAFETY_TUCK_DROP_M };
    for (let i = 0; i < roadChunks.length; i++) {
      const ch = roadChunks[i];
      const [startRow, endRow] = chunkRanges[ch.chunkIndex];
      const wasVisible = ch.ribbonMesh
        ? ch.ribbonMesh.visible
        : ch.vergeMesh
          ? ch.vergeMesh.visible
          : true;

      const vergeGeom = buildVergeAndEmbankmentChunkGeometry(
        spline,
        course,
        roadStations,
        isTuscanyDirt,
        wallState,
        startRow,
        endRow,
        activeCarvedSampler,
        activeUncarvedSampler,
        activeUrbanSampler,
        activeMetroSampler
      );
      if (vergeGeom) {
        dynamicVergeAndWallGeometries.push(vergeGeom);
        const vergeMesh = new THREE.Mesh(vergeGeom, vergeMaterials);
        vergeMesh.name = `road-verge-chunk-${ch.chunkIndex}`;
        vergeMesh.receiveShadow = true;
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
        roadStations,
        wallState,
        startRow,
        endRow
      );
      if (wallGeom) {
        dynamicVergeAndWallGeometries.push(wallGeom);
        const wallMesh = new THREE.Mesh(wallGeom, wallMat);
        wallMesh.name = `road-retaining-wall-chunk-${ch.chunkIndex}`;
        wallMesh.receiveShadow = true;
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

      const wallSkirtGeom = buildWallSkirtAndTransitionChunkGeometry(
        spline,
        course,
        roadStations,
        wallState,
        startRow,
        endRow,
        activeCarvedSampler,
        activeUncarvedSampler,
        activeUrbanSampler,
        activeMetroSampler
      );
      if (wallSkirtGeom) {
        dynamicVergeAndWallGeometries.push(wallSkirtGeom);
        const wallSkirtMesh = new THREE.Mesh(wallSkirtGeom, vergeMaterials);
        wallSkirtMesh.name = `road-wall-skirt-chunk-${ch.chunkIndex}`;
        wallSkirtMesh.receiveShadow = true;
        wallSkirtMesh.frustumCulled = true;
        wallSkirtMesh.visible = wasVisible;
        wallSkirtMesh.matrixAutoUpdate = false;
        wallSkirtMesh.updateMatrix();
        wallSkirtChunksGroup.add(wallSkirtMesh);
        ch.wallSkirtMesh = wallSkirtMesh;
      } else {
        ch.wallSkirtMesh = null;
      }

      const guardrailGeom = buildGuardrailChunkGeometry(
        spline,
        course,
        roadStations,
        guardrailState,
        startRow,
        endRow
      );
      if (guardrailGeom) {
        dynamicVergeAndWallGeometries.push(guardrailGeom);
        const guardrailMesh = new THREE.Mesh(guardrailGeom, guardrailMat);
        guardrailMesh.name = `road-guardrail-chunk-${ch.chunkIndex}`;
        guardrailMesh.receiveShadow = true;
        guardrailMesh.frustumCulled = true;
        guardrailMesh.visible = wasVisible && !v2ModeActive;
        guardrailMesh.matrixAutoUpdate = false;
        guardrailMesh.updateMatrix();
        guardrailChunksGroup.add(guardrailMesh);
        ch.guardrailMesh = guardrailMesh;
        nextGuardrailChunkCount++;
      } else {
        ch.guardrailMesh = null;
      }

      const v2SkirtGeom = buildV2EmbankmentSkirtChunkGeometry(
        spline,
        course,
        roadStations,
        startRow,
        endRow,
        activeBridgeSpanChecker,
        activeV2TerrainSampler,
        skirtStats,
        activeV2UrbanSampler
      );
      if (v2SkirtGeom) {
        v2SkirtGeometries.push(v2SkirtGeom);
        const v2SkirtMesh = new THREE.Mesh(v2SkirtGeom, v2EmbankmentSkirtMat);
        v2SkirtMesh.name = `road-v2-skirt-chunk-${ch.chunkIndex}`;
        v2SkirtMesh.receiveShadow = true;
        v2SkirtMesh.frustumCulled = true;
        v2SkirtMesh.visible = wasVisible && v2ModeActive;
        v2SkirtMesh.matrixAutoUpdate = false;
        v2SkirtMesh.updateMatrix();
        v2EmbankmentSkirtGroup.add(v2SkirtMesh);
        ch.v2SkirtMesh = v2SkirtMesh;
      } else {
        ch.v2SkirtMesh = null;
      }
    }

    maxV2SkirtDepthM = skirtStats.maxSkirtDepthM;
    chunkCounts.wall = nextWallChunkCount;
    chunkCounts.rail = nextGuardrailChunkCount;
    if (activeVergeSatSampler) {
      applyVergeSatelliteColors(activeVergeSatSampler);
    }
    syncResultCounts();
  };

  const rebuildAllRoadChunks = () => {
    ribbonChunksGroup.clear();
    markingsChunksGroup.clear();
    vergeChunksGroup.clear();
    wallChunksGroup.clear();
    wallSkirtChunksGroup.clear();
    guardrailChunksGroup.clear();
    v2EmbankmentSkirtGroup.clear();
    for (let i = 0; i < dynamicRibbonAndMarkingsGeometries.length; i++) {
      dynamicRibbonAndMarkingsGeometries[i].dispose();
    }
    dynamicRibbonAndMarkingsGeometries.length = 0;
    for (let i = 0; i < dynamicVergeAndWallGeometries.length; i++) {
      dynamicVergeAndWallGeometries[i].dispose();
    }
    dynamicVergeAndWallGeometries.length = 0;
    for (let i = 0; i < v2SkirtGeometries.length; i++) {
      v2SkirtGeometries[i].dispose();
    }
    v2SkirtGeometries.length = 0;
    roadChunks.length = 0;

    roadStations = spline.buildAdaptiveStations({
      qualityTier: currentQualityTier,
      pinnedDistances: pinDists,
    });
    chunkRanges = partitionRoadChunkRanges(roadStations.distM, ROAD_CHUNK_LENGTH_M);
    wallState = computeRetainingWallRowState(
      spline,
      course,
      roadStations,
      activeCarvedSampler,
      activeUncarvedSampler
    );
    guardrailState = computeGuardrailRowState(
      spline,
      course,
      roadStations,
      wallState,
      activeCarvedSampler,
      activeUncarvedSampler,
      activeUrbanSampler,
      activeBridgeSpanChecker
    );

    let nextWallChunkCount = 0;
    let nextGuardrailChunkCount = 0;
    const allSkirtStats = { maxSkirtDepthM: V2_SAFETY_TUCK_DROP_M };

    for (let c = 0; c < chunkRanges.length; c++) {
      const [startRow, endRow] = chunkRanges[c];
      const ribbonGeom = buildRoadRibbonChunkGeometry(
        spline,
        course,
        roadStations,
        startRow,
        endRow
      );
      const markingsGeom = buildRoadMarkingsChunkGeometry(
        spline,
        course,
        roadStations,
        startRow,
        endRow,
        activeUrbanSampler
      );
      const vergeGeom = buildVergeAndEmbankmentChunkGeometry(
        spline,
        course,
        roadStations,
        isTuscanyDirt,
        wallState,
        startRow,
        endRow,
        activeCarvedSampler,
        activeUncarvedSampler,
        activeUrbanSampler,
        activeMetroSampler
      );
      const wallGeom = buildRetainingWallChunkGeometry(
        spline,
        course,
        roadStations,
        wallState,
        startRow,
        endRow
      );
      const wallSkirtGeom = buildWallSkirtAndTransitionChunkGeometry(
        spline,
        course,
        roadStations,
        wallState,
        startRow,
        endRow,
        activeCarvedSampler,
        activeUncarvedSampler,
        activeUrbanSampler,
        activeMetroSampler
      );
      const guardrailGeom = buildGuardrailChunkGeometry(
        spline,
        course,
        roadStations,
        guardrailState,
        startRow,
        endRow
      );
      const v2SkirtGeom = buildV2EmbankmentSkirtChunkGeometry(
        spline,
        course,
        roadStations,
        startRow,
        endRow,
        activeBridgeSpanChecker,
        activeV2TerrainSampler,
        allSkirtStats,
        activeV2UrbanSampler
      );
      if (!ribbonGeom && !markingsGeom && !vergeGeom && !wallGeom && !wallSkirtGeom && !guardrailGeom && !v2SkirtGeom) continue;

      let ribbonMesh: THREE.Mesh | null = null;
      if (ribbonGeom) {
        dynamicRibbonAndMarkingsGeometries.push(ribbonGeom);
        ribbonMesh = new THREE.Mesh(ribbonGeom, roadSurfaceMaterials);
        ribbonMesh.name = `road-ribbon-chunk-${c}`;
        ribbonMesh.receiveShadow = true;
        ribbonMesh.frustumCulled = true;
        ribbonMesh.matrixAutoUpdate = false;
        ribbonMesh.updateMatrix();
        ribbonChunksGroup.add(ribbonMesh);
      }

      let markingsMesh: THREE.Mesh | null = null;
      if (markingsGeom) {
        dynamicRibbonAndMarkingsGeometries.push(markingsGeom);
        markingsMesh = new THREE.Mesh(markingsGeom, markingsMat);
        markingsMesh.name = `road-markings-chunk-${c}`;
        markingsMesh.renderOrder = 1;
        markingsMesh.receiveShadow = true;
        markingsMesh.frustumCulled = true;
        markingsMesh.matrixAutoUpdate = false;
        markingsMesh.updateMatrix();
        markingsChunksGroup.add(markingsMesh);
      }

      let vergeMesh: THREE.Mesh | null = null;
      if (vergeGeom) {
        dynamicVergeAndWallGeometries.push(vergeGeom);
        vergeMesh = new THREE.Mesh(vergeGeom, vergeMaterials);
        vergeMesh.name = `road-verge-chunk-${c}`;
        vergeMesh.receiveShadow = true;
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
        wallMesh.receiveShadow = true;
        wallMesh.frustumCulled = true;
        wallMesh.matrixAutoUpdate = false;
        wallMesh.updateMatrix();
        wallChunksGroup.add(wallMesh);
        nextWallChunkCount++;
      }

      let wallSkirtMesh: THREE.Mesh | null = null;
      if (wallSkirtGeom) {
        dynamicVergeAndWallGeometries.push(wallSkirtGeom);
        wallSkirtMesh = new THREE.Mesh(wallSkirtGeom, vergeMaterials);
        wallSkirtMesh.name = `road-wall-skirt-chunk-${c}`;
        wallSkirtMesh.receiveShadow = true;
        wallSkirtMesh.frustumCulled = true;
        wallSkirtMesh.matrixAutoUpdate = false;
        wallSkirtMesh.updateMatrix();
        wallSkirtChunksGroup.add(wallSkirtMesh);
      }

      let guardrailMesh: THREE.Mesh | null = null;
      if (guardrailGeom) {
        dynamicVergeAndWallGeometries.push(guardrailGeom);
        guardrailMesh = new THREE.Mesh(guardrailGeom, guardrailMat);
        guardrailMesh.name = `road-guardrail-chunk-${c}`;
        guardrailMesh.receiveShadow = true;
        guardrailMesh.frustumCulled = true;
        guardrailMesh.matrixAutoUpdate = false;
        guardrailMesh.updateMatrix();
        guardrailChunksGroup.add(guardrailMesh);
        nextGuardrailChunkCount++;
      }

      let v2SkirtMesh: THREE.Mesh | null = null;
      if (v2SkirtGeom) {
        v2SkirtGeometries.push(v2SkirtGeom);
        v2SkirtMesh = new THREE.Mesh(v2SkirtGeom, v2EmbankmentSkirtMat);
        v2SkirtMesh.name = `road-v2-skirt-chunk-${c}`;
        v2SkirtMesh.receiveShadow = true;
        v2SkirtMesh.frustumCulled = true;
        v2SkirtMesh.visible = v2ModeActive;
        v2SkirtMesh.matrixAutoUpdate = false;
        v2SkirtMesh.updateMatrix();
        v2EmbankmentSkirtGroup.add(v2SkirtMesh);
      }

      const refSphere =
        vergeGeom?.boundingSphere ??
        ribbonGeom?.boundingSphere ??
        markingsGeom?.boundingSphere ??
        wallGeom?.boundingSphere ??
        wallSkirtGeom?.boundingSphere ??
        guardrailGeom?.boundingSphere ??
        v2SkirtGeom?.boundingSphere;
      if (refSphere) {
        roadChunks.push({
          chunkIndex: c,
          ribbonMesh,
          markingsMesh,
          vergeMesh,
          wallMesh,
          wallSkirtMesh,
          guardrailMesh,
          v2SkirtMesh,
          centerX: refSphere.center.x,
          centerY: refSphere.center.y,
          centerZ: refSphere.center.z,
          radius: refSphere.radius + (vergeGeom ? 0 : VERGE_OUTER_HALF_WIDTH_METERS),
        });
      }
    }

    maxV2SkirtDepthM = allSkirtStats.maxSkirtDepthM;
    chunkCounts.road = roadChunks.length;
    chunkCounts.wall = nextWallChunkCount;
    chunkCounts.rail = nextGuardrailChunkCount;
    if (activeVergeSatSampler) {
      applyVergeSatelliteColors(activeVergeSatSampler);
    }
    syncResultCounts();
  };

  rebuildAllRoadChunks();

  root.add(ribbonChunksGroup);
  root.add(markingsChunksGroup);
  root.add(vergeChunksGroup);
  root.add(wallChunksGroup);
  root.add(wallSkirtChunksGroup);
  root.add(guardrailChunksGroup);
  root.add(v2EmbankmentSkirtGroup);

  // 1B. Circular Paved Turnaround Pads for 180° Out-and-Back Bulbs
  const turnaroundPadsGroup = buildTurnaroundPadsGroup(
    spline,
    course,
    tarmacTex,
    cobblesTex,
    sterratoTex,
    geometries,
    materials,
    extraCullEntries,
    ribinouTex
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
    textures,
    ribinouTex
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
  const pillarHalfSpan = ROAD_HALF_WIDTH_METERS + 0.72;
  const leftPillarG = new THREE.BoxGeometry(0.42, 7.6, 0.42);
  leftPillarG.translate(-pillarHalfSpan, 2.3, 0);
  const rightPillarG = new THREE.BoxGeometry(0.42, 7.6, 0.42);
  rightPillarG.translate(pillarHalfSpan, 2.3, 0);
  const sharedDualPillarGeom = mergePartGeometries([{ geom: leftPillarG }, { geom: rightPillarG }]);

  const leftCapG = new THREE.BoxGeometry(0.62, 0.34, 0.62);
  leftCapG.translate(-pillarHalfSpan, 6.22, 0);
  const rightCapG = new THREE.BoxGeometry(0.62, 0.34, 0.62);
  rightCapG.translate(pillarHalfSpan, 6.22, 0);
  const sharedDualCapGeom = mergePartGeometries([{ geom: leftCapG }, { geom: rightCapG }]);

  const sharedBannerGeom = new THREE.BoxGeometry(ROAD_WIDTH_METERS + 2.1, 1.45, 0.48);
  const sharedLineGeom = new THREE.PlaneGeometry(ROAD_WIDTH_METERS - 0.15, 1.45);
  const sharedSolidColorMats = new Map<number, THREE.MeshLambertMaterial>();
  geometries.push(sharedDualPillarGeom, sharedDualCapGeom, sharedBannerGeom, sharedLineGeom);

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
      sharedDualPillarGeom,
      sharedDualCapGeom,
      sharedBannerGeom,
      sharedLineGeom,
      sharedSolidColorMats,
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
    chalkMesh.receiveShadow = true;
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
  groundMesh.receiveShadow = true;
  groundMesh.frustumCulled = false;

  // Zero-GC distance & behind-camera directional culling for chunked road ribbon, markings, verge apron, walls, guardrails, arches & intersections
  const updateVisibility = (
    cameraPos: THREE.Vector3,
    maxRoadDistM: number,
    activeRiderDistM = 0,
    camFwdX?: number,
    camFwdZ?: number,
    sceneryDrawDistanceM?: number
  ) => {
    const camX = cameraPos.x;
    const camY = cameraPos.y;
    const camZ = cameraPos.z;
    const safeMax = Math.max(400, Number.isFinite(maxRoadDistM) ? maxRoadDistM : 3500);
    const propMaxDistM =
      typeof sceneryDrawDistanceM === 'number' &&
      Number.isFinite(sceneryDrawDistanceM) &&
      sceneryDrawDistanceM > 0
        ? Math.min(safeMax, Math.max(400, sceneryDrawDistanceM))
        : safeMax;
    const safeRiderDistM = Number.isFinite(activeRiderDistM) ? activeRiderDistM : 0;
    const hasDir =
      typeof camFwdX === 'number' &&
      typeof camFwdZ === 'number' &&
      Number.isFinite(camFwdX) &&
      Number.isFinite(camFwdZ);

    for (let i = 0; i < roadChunks.length; i++) {
      const ch = roadChunks[i];
      const dx = ch.centerX - camX;
      const dy = ch.centerY - camY;
      const dz = ch.centerZ - camZ;
      const limit = safeMax + ch.radius;
      const inRange = dx * dx + dy * dy + dz * dz <= limit * limit;
      const visible =
        inRange && (!hasDir || dx * camFwdX! + dz * camFwdZ! >= -(ch.radius + 85));
      if (ch.ribbonMesh) ch.ribbonMesh.visible = visible;
      if (ch.markingsMesh) ch.markingsMesh.visible = visible;
      if (ch.vergeMesh) ch.vergeMesh.visible = visible && !v2ModeActive;
      if (ch.wallMesh) ch.wallMesh.visible = visible;
      if (ch.wallSkirtMesh) ch.wallSkirtMesh.visible = visible && !v2ModeActive;
      if (ch.guardrailMesh) ch.guardrailMesh.visible = visible && !v2ModeActive;
      if (ch.v2SkirtMesh) ch.v2SkirtMesh.visible = visible && v2ModeActive;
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
      const limit = propMaxDistM + entry.radius;
      const inRange = dx * dx + dy * dy + dz * dz <= limit * limit;
      entry.obj.visible =
        inRange && (!hasDir || dx * camFwdX! + dz * camFwdZ! >= -(entry.radius + 45));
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
      const inRange = dx * dx + dy * dy + dz * dz <= limit * limit;
      const visible =
        inRange && (!hasDir || dx * camFwdX! + dz * camFwdZ! >= -(jEntry.radius + 65));
      jEntry.apronRoot.visible = visible;
      const propLim = propMaxDistM + jEntry.radius;
      const propsInRange = visible && dx * dx + dy * dy + dz * dz <= propLim * propLim;
      const onPass2 = safeRiderDistM >= jEntry.passSwitchDistM;
      jEntry.pass1Props.visible = propsInRange && !onPass2;
      jEntry.pass2Props.visible = propsInRange && onPass2;
    }
  };

  const applyMaxAnisotropy = (maxAnisotropy: number) => {
    const aniso = Math.min(8, Math.max(1, maxAnisotropy));
    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i];
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  };

  const dispose = () => {
    for (let i = 0; i < geometries.length; i++) {
      geometries[i].dispose();
    }
    for (let i = 0; i < dynamicRibbonAndMarkingsGeometries.length; i++) {
      dynamicRibbonAndMarkingsGeometries[i].dispose();
    }
    dynamicRibbonAndMarkingsGeometries.length = 0;
    for (let i = 0; i < dynamicVergeAndWallGeometries.length; i++) {
      dynamicVergeAndWallGeometries[i].dispose();
    }
    dynamicVergeAndWallGeometries.length = 0;
    for (let i = 0; i < v2SkirtGeometries.length; i++) {
      v2SkirtGeometries[i].dispose();
    }
    v2SkirtGeometries.length = 0;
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
    roadChunkCount: chunkCounts.road,
    retainingWallChunkCount: chunkCounts.wall,
    guardrailChunkCount: chunkCounts.rail,
    junctionCount: junctionCullEntries.length,
    rebuildRetainingWalls(
      nextCarvedSampler: (x: number, z: number) => number,
      nextUncarvedSampler?: (x: number, z: number) => number,
      urbanIntensitySampler?: (distM: number) => number,
      metroIntensitySampler?: (distM: number) => number,
      bridgeSpanChecker?: (distM: number) => boolean
    ) {
      activeCarvedSampler = nextCarvedSampler;
      activeUncarvedSampler = nextUncarvedSampler;
      if (nextUncarvedSampler !== undefined) {
        activeV2TerrainSampler = nextUncarvedSampler;
      }
      activeUrbanSampler = urbanIntensitySampler;
      activeMetroSampler = metroIntensitySampler;
      if (bridgeSpanChecker !== undefined) {
        activeBridgeSpanChecker = bridgeSpanChecker;
      }
      rebuildDynamicShoulderChunks();
    },
    rebuildV2EmbankmentSkirts(
      terrainSampler: (x: number, z: number) => number | null,
      bridgeSpanChecker?: (distM: number) => boolean,
      urbanSampler?: ((x: number, z: number) => number) | null
    ) {
      activeV2TerrainSampler = terrainSampler;
      if (bridgeSpanChecker !== undefined) {
        activeBridgeSpanChecker = bridgeSpanChecker;
      }
      if (urbanSampler !== undefined) {
        activeV2UrbanSampler = urbanSampler;
      }
      return rebuildV2SkirtsOnly();
    },
    getV2MaxSkirtDepthM() {
      return maxV2SkirtDepthM;
    },
    setGraphicsPreset(tier: RoadSubdivisionQuality) {
      if (tier === currentQualityTier) return;
      currentQualityTier = tier;
      rebuildAllRoadChunks();
    },
    getGraphicsPreset() {
      return currentQualityTier;
    },
    getRoadStationCount() {
      return roadStations.count;
    },
    updateVisibility,
    applyMaxAnisotropy,
    updateVergeSatelliteColors(
      sampler: ((x: number, z: number, out: { r: number; g: number; b: number }) => boolean) | null
    ): number {
      return applyVergeSatelliteColors(sampler);
    },
    setVergeSatelliteBlendEnabled(enabled: boolean) {
      vergeSatEnabledUniform.value = enabled ? 1.0 : 0.0;
    },
    setV2AsphaltMode(enabled: boolean) {
      v2ModeActive = enabled;
      v2WeatheredTarmacUniform.value = enabled ? 1.0 : 0.0;
      const ribbonFactor = enabled ? -2 : -1;
      const ribbonUnits = -2;
      for (let i = 0; i < roadSurfaceMaterials.length; i++) {
        roadSurfaceMaterials[i].polygonOffset = true;
        roadSurfaceMaterials[i].polygonOffsetFactor = ribbonFactor;
        roadSurfaceMaterials[i].polygonOffsetUnits = ribbonUnits;
      }
      markingsMat.polygonOffsetFactor = enabled ? -3 : -2;
      markingsMat.polygonOffsetUnits = -4;
      markingsMat.transparent = enabled;
      markingsMat.alphaTest = enabled ? 0.02 : 0.5;
      markingsMat.needsUpdate = true;
      vergeChunksGroup.visible = !enabled;
      wallSkirtChunksGroup.visible = !enabled;
      guardrailChunksGroup.visible = !enabled;
      v2EmbankmentSkirtGroup.visible = enabled;
      vergeMat.visible = !enabled;
      unpavedVergeMat.visible = !enabled;
    },
    dispose,
  };
  liveResult = result;

  return result;
}
