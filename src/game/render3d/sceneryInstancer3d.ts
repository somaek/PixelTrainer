/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import { getSectorAtDistance } from '../track.ts';
import { resolveCourseSceneryConfig } from '../scenerySelector.ts';
import { resolveRouteBanners } from '../stageRace.ts';
import type { CourseRoute, RouteTheme, SceneryBiomeId, SceneryPresetId } from '../types.ts';
import {
  getImmediateRouteClimateProfile,
  sampleRouteClimateAt,
  type RouteClimateInterpolated,
  type RouteClimateProfile,
} from '../routeClimate.ts';
import {
  CourseSpline3D,
  createRoadFrame3D,
  createSwitchbackSideSample3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import type { OsmBuildingFootprint3D, OsmSceneryDataset3D } from './osmLandcover3d.ts';
import { ROAD_SURFACE_ELEV_M, type Render3DStylePreset } from './roadMeshBuilder.ts';
import {
  createSatelliteCoverSample,
  type SatelliteCoverSample,
  type Terrain3D,
} from './terrainMeshBuilder.ts';
import {
  attachFoliageWindShader,
  buildPairedTreeGeometry,
  composeNaturalTreeMatrix,
  computeGeographicTreelineM,
  computeSubalpineTreelineTaper,
  isWesternNorthAmerica,
  sampleTreeFoliageColor,
} from './treeGeometry3d.ts';

export interface SceneryBuildStats3D {
  source: 'openfreemap' | 'fallback';
  tilesLoaded: number;
  trees: number;
  buildings: number;
  roadsideProps: number;
  spectators: number;
}

const SEGMENT_LENGTH_M = 2000;
export const BUILDING_CULL_RADIUS_M = 5200;
export const FOREST_CULL_RADIUS_M = 6400;
const MAX_LIVE_SEGMENTS = 10;
const STREAM_BEHIND_SEGMENTS = 2;
const STREAM_AHEAD_SEGMENTS = 4;

const MIN_CLEAR_TARMAC_M = 5.2;
const MIN_CLEAR_TREE_M = 9.5;
const MIN_CLEAR_BUILDING_M = 10.5;
const MIN_CLEAR_BARRIER_M = 4.15;

const PER_SEG_MAX_TREES = 900;
const PER_SEG_MAX_BUILDINGS = 240;
const PER_SEG_MAX_PROPS = 1100;
const PER_SEG_MAX_SPECTATORS = 1200;

const UP_Y = new THREE.Vector3(0, 1, 0);

type TreeVariantId = 'pine' | 'snowPine' | 'deciduous' | 'aspen' | 'cypress' | 'umbrella' | 'aridTree';
type RuralPropKind = 'fence' | 'stoneWall' | 'post';

interface BiomeScenerySpec {
  trees: [TreeVariantId, TreeVariantId, TreeVariantId?];
  wallPalette: readonly number[];
  roofPalette: readonly number[];
  ruralProp: RuralPropKind;
  hasSnowPines: boolean;
  isArid: boolean;
}

const BIOME_SCENERY_SPECS: Record<SceneryBiomeId, BiomeScenerySpec> = {
  nordic: {
    trees: ['pine', 'deciduous', 'snowPine'],
    wallPalette: [0xa63429, 0xd49b35, 0xeaeef2, 0x3b4d5e, 0x8f2d24],
    roofPalette: [0x2c333d, 0x383d47, 0x1e242b],
    ruralProp: 'fence',
    hasSnowPines: true,
    isArid: false,
  },
  alpine: {
    trees: ['pine', 'deciduous', 'snowPine'],
    wallPalette: [0xe8dfd1, 0xc79a6b, 0x8f6240, 0xd8cdb8],
    roofPalette: [0x47413d, 0x363a42, 0x5c4438],
    ruralProp: 'fence',
    hasSnowPines: true,
    isArid: false,
  },
  'northern-classics': {
    trees: ['deciduous', 'pine'],
    wallPalette: [0x9e513c, 0xb86648, 0xd6c7b2, 0x874534],
    roofPalette: [0x3b3f47, 0x733a2c, 0x2c3038],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  'french-countryside': {
    trees: ['deciduous', 'pine'],
    wallPalette: [0xe2d6be, 0xd4c3a3, 0xc4b08d, 0xebe3d3],
    roofPalette: [0x3f4959, 0x6b4b3e, 0x2f3847],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  city: {
    trees: ['deciduous', 'pine'],
    wallPalette: [0xd9d3c7, 0xb8b2a8, 0xc99c80, 0x9aa3ad],
    roofPalette: [0x363c47, 0x4b525e, 0x5c3e36],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  tuscany: {
    trees: ['cypress', 'umbrella', 'deciduous'],
    wallPalette: [0xe8c78b, 0xd99b66, 0xeddcb9, 0xc97b59],
    roofPalette: [0xa64e33, 0x8f412a, 0xb55d3b],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  mediterranean: {
    trees: ['cypress', 'umbrella', 'deciduous'],
    wallPalette: [0xf2ece1, 0xe8d5b5, 0xdca57d, 0xf0e3cc],
    roofPalette: [0xb35436, 0x99452c, 0xc26942],
    ruralProp: 'stoneWall',
    hasSnowPines: false,
    isArid: false,
  },
  'east-asia': {
    trees: ['pine', 'deciduous'],
    wallPalette: [0xe6e3dc, 0xc9c4b8, 0x8a7d70, 0xd8cfc0],
    roofPalette: [0x262d38, 0x35404f, 0x1e242e],
    ruralProp: 'fence',
    hasSnowPines: false,
    isArid: false,
  },
  arid: {
    trees: ['aridTree', 'umbrella'],
    wallPalette: [0xd9be96, 0xc79e72, 0xe3d1b4, 0xb8865c],
    roofPalette: [0x8c6345, 0xa87754, 0x73523b],
    ruralProp: 'post',
    hasSnowPines: false,
    isArid: true,
  },
  desert: {
    trees: ['aridTree', 'umbrella'],
    wallPalette: [0xe0c094, 0xc9986b, 0xebd3af, 0xb37f56],
    roofPalette: [0x9c6e4b, 0x82593d, 0xb0805c],
    ruralProp: 'post',
    hasSnowPines: false,
    isArid: true,
  },
};

const BARRIER_COLORS: readonly number[] = [
  0xfacc15, // Tour Yellow
  0xef4444, // KOM Red
  0xf8fafc, // Crisp White
  0x10b981, // Sprint Emerald
  0x2563eb, // Team Royal Blue
  0xf97316, // Warm Orange
];

const SPECTATOR_SHIRT_COLORS: readonly number[] = [
  0xef4444,
  0xfacc15,
  0x38bdf8,
  0xf97316,
  0x22c55e,
  0xe879f9,
  0xf8fafc,
  0x2563eb,
  0xf43f5e,
];

function mapPresetToBiomeId(presetId: string): SceneryBiomeId {
  if (presetId === 'alpine-foothills' || presetId === 'front-range') return 'alpine';
  if (presetId === 'ardennes') return 'northern-classics';
  if (presetId in BIOME_SCENERY_SPECS) return presetId as SceneryBiomeId;
  return 'french-countryside';
}

function resolveBiomeId(
  course: CourseRoute,
  themeOrPreset?: SceneryPresetId | RouteTheme | string | null
): SceneryBiomeId {
  if (typeof themeOrPreset === 'string') {
    if (
      themeOrPreset === 'alpine-foothills' ||
      themeOrPreset === 'front-range' ||
      themeOrPreset === 'ardennes' ||
      themeOrPreset in BIOME_SCENERY_SPECS
    ) {
      return mapPresetToBiomeId(themeOrPreset);
    }
  }
  const presetId = resolveCourseSceneryConfig(
    course,
    (themeOrPreset ?? course.theme) as RouteTheme | undefined
  ).preset.id;
  return mapPresetToBiomeId(presetId);
}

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

function estimateTerrainSlopeDeg(x: number, z: number, terrain: Terrain3D): number {
  const step = 8.0;
  const hx0 = terrain.sampleTerrainHeight(x - step, z);
  const hx1 = terrain.sampleTerrainHeight(x + step, z);
  const hz0 = terrain.sampleTerrainHeight(x, z - step);
  const hz1 = terrain.sampleTerrainHeight(x, z + step);
  const gx = (hx1 - hx0) / (step * 2);
  const gz = (hz1 - hz0) / (step * 2);
  const grad = Math.hypot(gx, gz);
  return Math.atan(grad) * (180 / Math.PI);
}

/**
 * Merges indexed/non-indexed sub-geometries into a single colored BufferGeometry (with normalized UVs).
 */
function mergeColoredGeometries(
  parts: Array<{ geom: THREE.BufferGeometry; color: number }>
): THREE.BufferGeometry {
  const expanded: Array<{
    pos: Float32Array;
    norm: Float32Array;
    uv: Float32Array;
    col: Float32Array;
  }> = [];
  let totalVerts = 0;
  const tmpColor = new THREE.Color();

  for (let i = 0; i < parts.length; i++) {
    const src = parts[i].geom.index ? parts[i].geom.toNonIndexed() : parts[i].geom;
    if (!src.getAttribute('normal')) {
      src.computeVertexNormals();
    }
    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const uvAttr = src.getAttribute('uv');
    const count = posAttr.count;

    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    const col = new Float32Array(count * 3);
    tmpColor.setHex(parts[i].color);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      const uIdx = v * 2;
      if (uvAttr) {
        uv[uIdx] = uvAttr.getX(v);
        uv[uIdx + 1] = uvAttr.getY(v);
      }

      col[k] = tmpColor.r;
      col[k + 1] = tmpColor.g;
      col[k + 2] = tmpColor.b;
    }

    expanded.push({ pos, norm, uv, col });
    totalVerts += count;

    if (src !== parts[i].geom) src.dispose();
    parts[i].geom.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = new Float32Array(totalVerts * 3);

  let off3 = 0;
  let off2 = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, off3);
    outNorm.set(expanded[i].norm, off3);
    outCol.set(expanded[i].col, off3);
    outUv.set(expanded[i].uv, off2);
    off3 += expanded[i].pos.length;
    off2 += expanded[i].uv.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingSphere();
  return merged;
}

// ============================================================================
// Procedural Low-Poly N64 / GameCube Asset Geometries
// ============================================================================

/**
 * Low-poly building walls with a -3.5m extended stone foundation skirt below y=0
 * so buildings placed on fjord hillsides or road embankments NEVER float.
 */
function createBuildingWallsGeometry(hasGable: boolean): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  // Concrete/stone plinth from -3.5m up to +0.25m
  const plinth = new THREE.BoxGeometry(1.04, 3.75, 1.04);
  plinth.translate(0, -1.625, 0);
  parts.push({ geom: plinth, color: 0x878d96 });

  // Main textured walls from 0.0 to 1.0m (scaled per building height)
  const body = new THREE.BoxGeometry(1.0, 1.0, 1.0);
  body.translate(0, 0.5, 0);
  parts.push({ geom: body, color: 0xffffff });

  if (hasGable) {
    // End-wall gable triangles along ±Z faces (from y=1.0 to y=1.34)
    const apex = 1.34;
    const gPos = new Float32Array([
      // +Z gable triangle
      -0.5, 1.0, 0.5, 0.5, 1.0, 0.5, 0.0, apex, 0.5,
      // -Z gable triangle
      0.5, 1.0, -0.5, -0.5, 1.0, -0.5, 0.0, apex, -0.5,
    ]);
    const gUv = new Float32Array([0, 0, 1, 0, 0.5, 0.3, 0, 0, 1, 0, 0.5, 0.3]);
    const gable = new THREE.BufferGeometry();
    gable.setAttribute('position', new THREE.BufferAttribute(gPos, 3));
    gable.setAttribute('uv', new THREE.BufferAttribute(gUv, 2));
    gable.computeVertexNormals();
    parts.push({ geom: gable, color: 0xf4f4f5 });
  }

  return mergeColoredGeometries(parts);
}

function createBuildingRoofGeometry(hasGable: boolean): THREE.BufferGeometry {
  if (!hasGable) {
    // Low parapet roof block sitting cleanly atop y = 1.0m
    const flat = new THREE.BoxGeometry(1.08, 0.14, 1.08);
    flat.translate(0, 1.07, 0);
    return flat;
  }

  // Overhanging pitched gable roof slopes + eaves capping y = 0.98..1.38
  const hw = 0.59;
  const hz = 0.56;
  const eaveY = 0.98;
  const ridgeY = 1.38;

  const verts = new Float32Array([
    // Left roof slope (x = -hw -> 0)
    -hw, eaveY, hz, 0, ridgeY, hz, 0, ridgeY, -hz,
    -hw, eaveY, hz, 0, ridgeY, -hz, -hw, eaveY, -hz,
    // Right roof slope (x = 0 -> +hw)
    0, ridgeY, hz, hw, eaveY, hz, hw, eaveY, -hz,
    0, ridgeY, hz, hw, eaveY, -hz, 0, ridgeY, -hz,
    // Underside soffit so tilted views stay watertight
    -hw, eaveY, -hz, hw, eaveY, hz, -hw, eaveY, hz,
    -hw, eaveY, -hz, hw, eaveY, -hz, hw, eaveY, hz,
  ]);
  const uvs = new Float32Array([
    0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0,
    0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1,
    0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1,
  ]);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

function createRuralFenceGeometry(kind: RuralPropKind): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  if (kind === 'stoneWall') {
    const wall = new THREE.BoxGeometry(0.45, 1.15, 4.2);
    wall.translate(0, 0.22, 0);
    parts.push({ geom: wall, color: 0x9c988e });

    const cap = new THREE.BoxGeometry(0.52, 0.14, 4.24);
    cap.translate(0, 0.86, 0);
    parts.push({ geom: cap, color: 0xb5b0a4 });
  } else if (kind === 'post') {
    const post = new THREE.CylinderGeometry(0.08, 0.10, 1.35, 5);
    post.translate(0, 0.35, 0);
    parts.push({ geom: post, color: 0xe2e8f0 });

    const reflector = new THREE.BoxGeometry(0.18, 0.16, 0.18);
    reflector.translate(0, 0.88, 0);
    parts.push({ geom: reflector, color: 0xf97316 });
  } else {
    // 2-rail rustic timber roadside fence spanning 4.0m along Z
    for (const pz of [-1.6, 0, 1.6]) {
      const post = new THREE.BoxGeometry(0.14, 1.45, 0.14);
      post.translate(0, 0.38, pz);
      parts.push({ geom: post, color: 0x6b4c35 });
    }
    const rTop = new THREE.BoxGeometry(0.08, 0.11, 4.1);
    rTop.translate(0, 0.92, 0);
    parts.push({ geom: rTop, color: 0x856247 });

    const rBot = new THREE.BoxGeometry(0.08, 0.11, 4.1);
    rBot.translate(0, 0.56, 0);
    parts.push({ geom: rBot, color: 0x7a593f });
  }

  return mergeColoredGeometries(parts);
}

function createUtilityPoleGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const mast = new THREE.CylinderGeometry(0.11, 0.16, 6.8, 5);
  mast.translate(0, 3.05, 0);
  parts.push({ geom: mast, color: 0x664c38 });

  const arm = new THREE.BoxGeometry(1.5, 0.14, 0.14);
  arm.translate(0, 6.1, 0);
  parts.push({ geom: arm, color: 0x544030 });

  for (const ix of [-0.6, 0.6]) {
    const ins = new THREE.CylinderGeometry(0.06, 0.06, 0.16, 5);
    ins.translate(ix, 6.24, 0);
    parts.push({ geom: ins, color: 0xcbd5e1 });
  }
  return mergeColoredGeometries(parts);
}

function createStreetLightGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const mast = new THREE.CylinderGeometry(0.08, 0.13, 5.8, 6);
  mast.translate(0, 2.55, 0);
  parts.push({ geom: mast, color: 0x334155 });

  const arm = new THREE.BoxGeometry(1.15, 0.10, 0.10);
  arm.translate(0.5, 5.35, 0);
  parts.push({ geom: arm, color: 0x475569 });

  const lamp = new THREE.BoxGeometry(0.36, 0.12, 0.24);
  lamp.translate(0.95, 5.28, 0);
  parts.push({ geom: lamp, color: 0xfef08a });
  return mergeColoredGeometries(parts);
}

function createBushBoulderGeometry(isArid: boolean): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  const rock = new THREE.DodecahedronGeometry(0.75, 0);
  rock.scale(1.25, 0.72, 1.0);
  rock.translate(-0.35, 0.18, 0.1);
  parts.push({ geom: rock, color: isArid ? 0x9c7250 : 0x737b84 });

  const bush = new THREE.IcosahedronGeometry(0.65, 0);
  bush.scale(1.1, 0.85, 1.1);
  bush.translate(0.38, 0.28, -0.1);
  parts.push({ geom: bush, color: isArid ? 0x808c54 : 0x3b6e38 });
  return mergeColoredGeometries(parts);
}

function createRaceBarrierGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];
  // Vertical metal end legs extending -0.25m into soil
  for (const lz of [-1.05, 1.05]) {
    const leg = new THREE.CylinderGeometry(0.04, 0.04, 1.32, 5);
    leg.translate(0, 0.41, lz);
    parts.push({ geom: leg, color: 0xcbd5e1 });
  }
  // Top & bottom metal frame rails
  const topRail = new THREE.BoxGeometry(0.08, 0.07, 2.32);
  topRail.translate(0, 1.06, 0);
  parts.push({ geom: topRail, color: 0xe2e8f0 });

  // Sponsor advertising banner apron
  const banner = new THREE.BoxGeometry(0.07, 0.68, 2.24);
  banner.translate(0, 0.62, 0);
  parts.push({ geom: banner, color: 0xffffff });

  return mergeColoredGeometries(parts);
}

/**
 * Low-poly standing racing spectator oriented facing +X (rotated onto road center),
 * with pants < 0.68m, tintable shirt/arms in [0.68..1.38]m, and head > 1.38m.
 */
function createSpectatorGeometry(): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  // Legs (-0.20m -> 0.66m)
  for (const side of [-0.11, 0.11]) {
    const leg = new THREE.CylinderGeometry(0.075, 0.065, 0.86, 5);
    leg.translate(0, 0.23, side);
    parts.push({ geom: leg, color: 0x1e293b });
  }

  // Torso (0.68m -> 1.34m) — shaded white so shader swaps in vibrant team/fan color
  const torso = new THREE.CylinderGeometry(0.18, 0.14, 0.66, 6);
  torso.scale(0.82, 1.0, 1.15);
  torso.translate(0, 1.01, 0);
  parts.push({ geom: torso, color: 0xffffff });

  // Raised cheering arms (0.98m -> 1.37m)
  for (const side of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.055, 0.045, 0.46, 5);
    arm.rotateX(side * -0.45);
    arm.translate(0.08, 1.18, side * 0.25);
    parts.push({ geom: arm, color: 0xf8fafc });
  }

  // Head + cap (1.42m -> 1.72m)
  const head = new THREE.IcosahedronGeometry(0.125, 0);
  head.translate(0, 1.50, 0);
  parts.push({ geom: head, color: 0xefc29e });

  const cap = new THREE.CylinderGeometry(0.12, 0.135, 0.08, 6);
  cap.translate(0.02, 1.62, 0);
  parts.push({ geom: cap, color: 0xfef08a });

  return mergeColoredGeometries(parts);
}

// ============================================================================
// Procedural 64x64 Building Facade & Shingle Roof CanvasTextures
// ============================================================================

function createBuildingWallTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f2f0eb';
  ctx.fillRect(0, 0, size, size);

  // Subtle horizontal plaster/clapboard bands
  ctx.fillStyle = 'rgba(0, 0, 0, 0.06)';
  for (let y = 0; y < size; y += 8) {
    ctx.fillRect(0, y, size, 1);
  }

  // Retro lit & shaded window grid (2 rows x 3 cols)
  const cols = [10, 27, 44];
  const rows = [14, 38];
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < cols.length; c++) {
      const wx = cols[c];
      const wy = rows[r];
      ctx.fillStyle = '#3b4252';
      ctx.fillRect(wx - 1, wy - 1, 12, 14);
      const isLit = (r + c) % 3 === 0;
      ctx.fillStyle = isLit ? '#f8e6a0' : '#4f6d8a';
      ctx.fillRect(wx, wy, 10, 12);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(wx + 1, wy + 1, 4, 5);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function createBuildingRoofTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#e8e6e1';
  ctx.fillRect(0, 0, size, size);

  for (let y = 0; y < size; y += 8) {
    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(0, y, size, 2);
    const offset = (y / 8) % 2 === 0 ? 0 : 4;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.10)';
    for (let x = offset; x < size; x += 8) {
      ctx.fillRect(x, y, 1, 8);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function applyTextureFiltering(
  tex: THREE.CanvasTexture | null,
  preset: Render3DStylePreset,
  maxAnisotropy: number
): void {
  if (!tex) return;
  if (preset === 'n64') {
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapNearestFilter;
    tex.anisotropy = 1;
  } else {
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = Math.min(4, Math.max(1, maxAnisotropy));
  }
  tex.needsUpdate = true;
}

// ============================================================================
// Segment Bucket Storage Helpers (Used Only During Build Time)
// ============================================================================

interface PlacementBucket {
  matrices: number[];
  colors: number[];
}

interface SegmentRuntime {
  segIdx: number;
  group: THREE.Group;
  townGroup: THREE.Group;
  forestGroup: THREE.Group;
  townCenterX: number;
  townCenterZ: number;
  townRadius: number;
  hasTown: boolean;
  forestCenterX: number;
  forestCenterZ: number;
  forestRadius: number;
  hasForest: boolean;
  trees: number;
  buildings: number;
  props: number;
  spectators: number;
}

/**
 * High-performance 3-band instanced 3D scenery builder & camera-windowed 2km streamer:
 *  - Band A: Biome trees & OpenFreeMap forest polygons
 *  - Band B: Regional houses/chalets & OpenFreeMap building footprints with -3.5m foundation skirts
 *  - Band C: Town streetlights, sponsor barriers, and shader-cheering spectators (chutes built first)
 * Streams at most 1 new 2km segment per frame in [camSeg - 1 .. camSeg + 2] and evicts far segments
 * past MAX_LIVE_SEGMENTS (10) so 150km+ routes have full density at every kilometer with zero GC when idle.
 */
export class SceneryInstancer3D {
  public readonly root: THREE.Group;

  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly lambertMaterials: THREE.MeshLambertMaterial[] = [];
  private readonly textures: THREE.CanvasTexture[] = [];

  private readonly spectatorTimeUniform = { value: 0 };
  private readonly sharedGeoms = new Map<string, THREE.BufferGeometry>();
  private readonly sharedMats = new Map<string, THREE.Material>();

  private readonly liveSegments = new Map<number, SegmentRuntime>();
  private segmentsList: SegmentRuntime[] = [];

  // Course streaming state (populated during buildForCourse)
  private activeSpline: CourseSpline3D | null = null;
  private activeTerrain: Terrain3D | null = null;
  private activeOsmData: OsmSceneryDataset3D | null = null;
  private activeCourse: CourseRoute | null = null;
  private activeBiomeId: SceneryBiomeId = 'french-countryside';
  private activeSpec: BiomeScenerySpec = BIOME_SCENERY_SPECS['french-countryside'];
  private activeSeed = 0;
  private activeTreelineM = 2250;
  private activeIsWesternMontane = false;
  private activeTotalDistM = 0;
  private activeSeaLevelY: number | null = null;
  private activeClimateProfile: RouteClimateProfile | null = null;
  private maxSegIdx = -1;
  private barrierChutes: Array<{ startM: number; endM: number }> = [];
  private osmBuildingsBySeg = new Map<number, OsmBuildingFootprint3D[]>();

  // Scratch objects reused across segment builds (zero per-frame allocs during update)
  private readonly tmpFrame = createRoadFrame3D();
  private readonly tmpRoadHit: NearestRoadQueryResult = {
    distToCenterM: 0,
    roadY: 0,
    distAlongCourseM: 0,
  };
  private readonly tmpSatSample: SatelliteCoverSample = createSatelliteCoverSample();
  private readonly tmpClimate: RouteClimateInterpolated = {
    aridityIndex: 37,
    meanTempC: 11,
    precipMm: 780,
    band: 'humid',
  };
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  private readonly whiteColor = new THREE.Color(0xffffff);
  private readonly buildMat = new THREE.Matrix4();
  private readonly buildColor = new THREE.Color();
  private readonly tmpSwitchback = createSwitchbackSideSample3D();

  private stylePreset: Render3DStylePreset = 'gamecube';
  private maxAnisotropy = 4;
  private disposed = false;

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'scenery-3d-root';
    this.initSharedAssets();
  }

  private initSharedAssets(): void {
    const makeLambert = (
      key: string,
      params: THREE.MeshLambertMaterialParameters,
      onBeforeCompile?: THREE.MeshLambertMaterial['onBeforeCompile']
    ): THREE.MeshLambertMaterial => {
      const mat = new THREE.MeshLambertMaterial(params);
      if (onBeforeCompile) {
        mat.onBeforeCompile = onBeforeCompile;
        mat.customProgramCacheKey = () => `scenery-${key}`;
      }
      this.materials.push(mat);
      this.lambertMaterials.push(mat);
      this.sharedMats.set(key, mat);
      return mat;
    };

    // 1. Paired organic tree archetypes (trunk + foliage layers) + zero-CPU wind sway shader
    const treeTrunkMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: true,
      fog: true,
    });
    this.materials.push(treeTrunkMat);
    this.sharedMats.set('treeTrunk', treeTrunkMat);

    const treeFoliageMat = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      vertexColors: true,
      flatShading: true,
      fog: true,
    });
    attachFoliageWindShader(treeFoliageMat, this.spectatorTimeUniform, 'scenery-tree-foliage-wind');
    this.materials.push(treeFoliageMat);
    this.sharedMats.set('treeFoliage', treeFoliageMat);

    for (const v of [
      'pine',
      'snowPine',
      'deciduous',
      'aspen',
      'cypress',
      'umbrella',
      'aridTree',
    ] as const) {
      const { trunkGeo, foliageGeo } = buildPairedTreeGeometry(v);
      this.geometries.push(trunkGeo, foliageGeo);
      this.sharedGeoms.set(`tree:${v}:trunk`, trunkGeo);
      this.sharedGeoms.set(`tree:${v}:foliage`, foliageGeo);
    }

    // 2. Building wall & roof textures/materials (both gable & block archetypes)
    const wallTex = createBuildingWallTexture();
    const roofTex = createBuildingRoofTexture();
    if (wallTex) this.textures.push(wallTex);
    if (roofTex) this.textures.push(roofTex);

    makeLambert('buildingWall', {
      color: 0xffffff,
      map: wallTex,
      vertexColors: true,
      fog: true,
    });
    makeLambert('buildingRoof', {
      color: 0xffffff,
      map: roofTex,
      fog: true,
    });

    for (const kind of ['gable', 'block'] as const) {
      const wg = createBuildingWallsGeometry(kind === 'gable');
      const rg = createBuildingRoofGeometry(kind === 'gable');
      this.geometries.push(wg, rg);
      this.sharedGeoms.set(`building:${kind}:wall`, wg);
      this.sharedGeoms.set(`building:${kind}:roof`, rg);
    }

    // 3. Roadside furniture (town streetlights & sponsor barriers)
    makeLambert('prop', { color: 0xffffff, vertexColors: true, fog: true });
    const lightG = createStreetLightGeometry();
    const barrierG = createRaceBarrierGeometry();
    this.geometries.push(lightG, barrierG);
    this.sharedGeoms.set('prop:streetLight', lightG);
    this.sharedGeoms.set('prop:barrier', barrierG);

    // Barrier shader preserves silver frame legs & top rail while tinting only the banner panel
    makeLambert(
      'barrier',
      { color: 0xffffff, vertexColors: true, fog: true },
      (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
          '#include <color_vertex>',
          `#include <color_vertex>
          #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
            float isBanner = step(0.24, position.y) * step(position.y, 0.98);
            vColor.rgb = mix(color.rgb, instanceColor.rgb, isBanner);
          #endif`
        );
      }
    );

    // 4. Spectators with zero-CPU GPU cheer animation & shirt-only team tinting
    const specG = createSpectatorGeometry();
    this.geometries.push(specG);
    this.sharedGeoms.set('prop:spectator', specG);

    const timeUniform = this.spectatorTimeUniform;
    makeLambert(
      'spectator',
      { color: 0xffffff, vertexColors: true, fog: true },
      (shader) => {
        shader.uniforms.uSpectatorTime = timeUniform;
        shader.vertexShader = `uniform float uSpectatorTime;\n${shader.vertexShader}`
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            #ifdef USE_INSTANCING
              float specPhase = instanceMatrix[3][0] * 0.43 + instanceMatrix[3][2] * 0.67;
              float armMask = clamp((transformed.y - 1.08) * 3.5, 0.0, 1.0);
              float wave = sin(uSpectatorTime * 5.6 + specPhase);
              transformed.y += max(0.0, wave) * 0.14 * armMask + max(0.0, sin(uSpectatorTime * 2.9 + specPhase)) * 0.05;
            #endif`
          )
          .replace(
            '#include <color_vertex>',
            `#include <color_vertex>
            #if defined( USE_COLOR ) && defined( USE_INSTANCING_COLOR )
              float isShirt = step(0.68, position.y) * step(position.y, 1.38);
              vColor.rgb = mix(color.rgb, instanceColor.rgb, isShirt);
            #endif`
          );
      }
    );

    void createRuralFenceGeometry;
    void createUtilityPoleGeometry;
    void createBushBoulderGeometry;
  }

    public buildForCourse(
    spline: CourseSpline3D,
    terrain: Terrain3D,
    osmData: OsmSceneryDataset3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    stylePreset: Render3DStylePreset,
    maxAnisotropy = 4,
    climateProfile?: RouteClimateProfile
  ): SceneryBuildStats3D {
    if (this.disposed) {
      return {
        source: osmData.source,
        tilesLoaded: osmData.tilesLoaded,
        trees: 0,
        buildings: 0,
        roadsideProps: 0,
        spectators: 0,
      };
    }

    this.clearSegments();
    this.stylePreset = stylePreset;
    this.maxAnisotropy = Math.max(1, maxAnisotropy);
    this.applyMaterialStylePreset();

    let biomeId = resolveBiomeId(course, biome ?? course.theme);
    const isWesternNA = isWesternNorthAmerica(spline.meanLat, spline.originLon);
    if (isWesternNA && (biomeId === 'arid' || biomeId === 'desert') && spline.baseElevationM >= 1600) {
      biomeId = 'alpine';
    }
    const spec = BIOME_SCENERY_SPECS[biomeId] ?? BIOME_SCENERY_SPECS['french-countryside'];
    const totalDistM = spline.totalDistanceM;

    this.activeSpline = spline;
    this.activeTerrain = terrain;
    this.activeOsmData = osmData;
    this.activeCourse = course;
    this.activeBiomeId = biomeId;
    this.activeSpec = spec;
    this.activeSeed = hashString(course.id || course.name || biomeId);
    this.activeTreelineM = computeGeographicTreelineM(spline.meanLat, spline.originLon);
    this.activeIsWesternMontane = isWesternNA && !spec.isArid && spline.baseElevationM >= 1450;
    this.activeTotalDistM = totalDistM;
    this.activeSeaLevelY = terrain.getSeaLevelSceneY();
    this.activeClimateProfile =
      climateProfile ?? getImmediateRouteClimateProfile(course, biome ?? course.theme);
    this.maxSegIdx = Math.max(0, Math.floor((totalDistM + 60) / SEGMENT_LENGTH_M));

    // Precompute Finish, Start, and Sprint/KOM barrier chutes
    const banners = resolveRouteBanners(course);
    const chutes: Array<{ startM: number; endM: number }> = [
      { startM: -40, endM: 140 },
      { startM: Math.max(0, totalDistM - 1200), endM: totalDistM + 60 },
    ];
    for (let i = 0; i < banners.length; i++) {
      const bm = banners[i].distanceKm * 1000;
      chutes.push({ startM: bm - 65, endM: bm + 35 });
    }
    this.barrierChutes = chutes;

    // Pre-bucket OSM buildings once by 2km segment index so segment builds are O(local buildings)
    this.osmBuildingsBySeg.clear();
    for (let i = 0; i < osmData.buildings.length; i++) {
      const b = osmData.buildings[i];
      const hit = spline.queryNearestRoad(b.x, b.z, this.tmpRoadHit);
      const distM = hit
        ? hit.distAlongCourseM
        : clamp(((b.x + 1000) / 1000) * 1000, 0, totalDistM);
      const sIdx = clamp(Math.floor(distM / SEGMENT_LENGTH_M), 0, this.maxSegIdx);
      let list = this.osmBuildingsBySeg.get(sIdx);
      if (!list) {
        list = [];
        this.osmBuildingsBySeg.set(sIdx, list);
      }
      list.push(b);
    }

    // Build initial segments [0 .. STREAM_AHEAD_SEGMENTS] synchronously for frame 1
    let initTrees = 0;
    let initBuildings = 0;
    let initProps = 0;
    let initSpectators = 0;
    const initMax = Math.min(this.maxSegIdx, STREAM_AHEAD_SEGMENTS);
    for (let s = 0; s <= initMax; s++) {
      const seg = this.buildSegment(s);
      if (seg) {
        initTrees += seg.trees;
        initBuildings += seg.buildings;
        initProps += seg.props;
        initSpectators += seg.spectators;
      }
    }

    return {
      source: osmData.source,
      tilesLoaded: osmData.tilesLoaded,
      trees: initTrees,
      buildings: initBuildings,
      roadsideProps: initProps,
      spectators: initSpectators,
    };
  }

  public setStylePreset(preset: Render3DStylePreset, maxAnisotropy?: number): void {
    this.stylePreset = preset;
    if (typeof maxAnisotropy === 'number' && Number.isFinite(maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, maxAnisotropy);
    }
    this.applyMaterialStylePreset();
  }

  public getLiveSegmentIndices(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.segmentsList.length; i++) {
      out.push(this.segmentsList[i].segIdx);
    }
    out.sort((a, b) => a - b);
    return out;
  }

  public getTotalLiveCounts(): {
    trees: number;
    buildings: number;
    roadsideProps: number;
    spectators: number;
  } {
    let trees = 0;
    let buildings = 0;
    let roadsideProps = 0;
    let spectators = 0;
    for (let i = 0; i < this.segmentsList.length; i++) {
      const s = this.segmentsList[i];
      trees += s.trees;
      buildings += s.buildings;
      roadsideProps += s.props;
      spectators += s.spectators;
    }
    return { trees, buildings, roadsideProps, spectators };
  }

  /**
   * Zero-GC per-category distance-visibility culling (buildings/town ~2.6km, trees ~3.2km,
   * clamped dynamically to live fog range), GPU spectator cheer clock, and camera-windowed 2km streaming.
   * Builds at most 1 missing segment per frame in [camSeg - 1 .. camSeg + 2] and evicts far segments
   * beyond MAX_LIVE_SEGMENTS (10).
   */
  public update(
    cameraPos: THREE.Vector3,
    raceTime: number,
    _dt: number,
    cameraDistM?: number,
    maxFogDistM?: number
  ): void {
    if (this.disposed) return;
    this.spectatorTimeUniform.value = Number.isFinite(raceTime) ? raceTime : 0;

    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    const hasFogCap = typeof maxFogDistM === 'number' && Number.isFinite(maxFogDistM);
    const effTownDist = hasFogCap
      ? Math.min(BUILDING_CULL_RADIUS_M, Math.max(900, maxFogDistM!))
      : BUILDING_CULL_RADIUS_M;
    const effForestDist = hasFogCap
      ? Math.min(FOREST_CULL_RADIUS_M, Math.max(1100, maxFogDistM!))
      : FOREST_CULL_RADIUS_M;

    for (let i = 0; i < this.segmentsList.length; i++) {
      this.applySegmentVisibility(this.segmentsList[i], camX, camZ, effTownDist, effForestDist);
    }

    if (
      typeof cameraDistM === 'number' &&
      Number.isFinite(cameraDistM) &&
      this.activeSpline &&
      this.maxSegIdx >= 0
    ) {
      const camSeg = clamp(Math.floor(cameraDistM / SEGMENT_LENGTH_M), 0, this.maxSegIdx);
      const winMin = Math.max(0, camSeg - STREAM_BEHIND_SEGMENTS);
      const winMax = Math.min(this.maxSegIdx, camSeg + STREAM_AHEAD_SEGMENTS);

      // Find closest missing segment to camSeg and build at most 1 segment this frame
      let bestMissing = -1;
      let bestDist = Infinity;
      for (let s = winMin; s <= winMax; s++) {
        if (this.liveSegments.has(s)) continue;
        const d = Math.abs(s - camSeg);
        if (d < bestDist) {
          bestDist = d;
          bestMissing = s;
        }
      }

      if (bestMissing >= 0) {
        const built = this.buildSegment(bestMissing);
        if (built) {
          this.applySegmentVisibility(built, camX, camZ, effTownDist, effForestDist);
        }
        this.evictFarthestSegmentIfNeeded(camSeg, winMin, winMax);
      }
    }
  }

  private applySegmentVisibility(
    seg: SegmentRuntime,
    camX: number,
    camZ: number,
    effTownDist: number,
    effForestDist: number
  ): void {
    let townVis = false;
    if (seg.hasTown) {
      const dx = seg.townCenterX - camX;
      const dz = seg.townCenterZ - camZ;
      const lim = effTownDist + seg.townRadius;
      townVis = dx * dx + dz * dz <= lim * lim;
    }
    seg.townGroup.visible = townVis;

    let forestVis = false;
    if (seg.hasForest) {
      const dx = seg.forestCenterX - camX;
      const dz = seg.forestCenterZ - camZ;
      const lim = effForestDist + seg.forestRadius;
      forestVis = dx * dx + dz * dz <= lim * lim;
    }
    seg.forestGroup.visible = forestVis;
    seg.group.visible = townVis || forestVis;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSegments();

    for (let i = 0; i < this.geometries.length; i++) {
      this.geometries[i].dispose();
    }
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].dispose();
    }
    for (let i = 0; i < this.textures.length; i++) {
      this.textures[i].dispose();
    }
    this.sharedGeoms.clear();
    this.sharedMats.clear();
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  private disposeSegmentMeshes(seg: SegmentRuntime): void {
    const groups = [seg.townGroup, seg.forestGroup, seg.group];
    for (let g = 0; g < groups.length; g++) {
      const children = groups[g].children;
      for (let c = 0; c < children.length; c++) {
        const child = children[c];
        if (child instanceof THREE.InstancedMesh) {
          child.dispose();
        }
      }
    }
  }

  private clearSegments(): void {
    for (let i = 0; i < this.segmentsList.length; i++) {
      const seg = this.segmentsList[i];
      this.disposeSegmentMeshes(seg);
      this.root.remove(seg.group);
    }
    this.liveSegments.clear();
    this.segmentsList = [];
    this.osmBuildingsBySeg.clear();
    this.barrierChutes = [];
    this.activeSpline = null;
    this.activeTerrain = null;
    this.activeOsmData = null;
    this.activeCourse = null;
    this.maxSegIdx = -1;
  }

  private evictFarthestSegmentIfNeeded(camSeg: number, winMin: number, winMax: number): void {
    while (this.liveSegments.size > MAX_LIVE_SEGMENTS) {
      let victimIdx = -1;
      let farthestDist = -1;
      for (let i = 0; i < this.segmentsList.length; i++) {
        const seg = this.segmentsList[i];
        if (seg.segIdx >= winMin && seg.segIdx <= winMax) continue;
        const d = Math.abs(seg.segIdx - camSeg);
        if (d > farthestDist) {
          farthestDist = d;
          victimIdx = i;
        }
      }
      if (victimIdx < 0) break;

      const victim = this.segmentsList[victimIdx];
      this.disposeSegmentMeshes(victim);
      this.root.remove(victim.group);
      this.liveSegments.delete(victim.segIdx);
      this.segmentsList.splice(victimIdx, 1);
    }
  }

  private isInBarrierChute(distM: number): boolean {
    for (let i = 0; i < this.barrierChutes.length; i++) {
      if (distM >= this.barrierChutes[i].startM && distM <= this.barrierChutes[i].endM) return true;
    }
    return false;
  }

  private isWaterAt(x: number, z: number, groundY: number): boolean {
    if (this.activeTerrain && this.activeTerrain.sampleTerrainCover(x, z) === 'water') return true;
    if (this.activeSeaLevelY !== null && groundY <= this.activeSeaLevelY + 0.35) return true;
    return false;
  }

  private buildSegment(segIdx: number): SegmentRuntime | null {
    if (this.liveSegments.has(segIdx)) return this.liveSegments.get(segIdx) ?? null;
    const spline = this.activeSpline;
    const terrain = this.activeTerrain;
    const osmData = this.activeOsmData;
    const course = this.activeCourse;
    if (!spline || !terrain || !osmData || !course) return null;

    const spec = this.activeSpec;
    const biomeId = this.activeBiomeId;
    const seed = this.activeSeed;
    const treelineM = this.activeTreelineM;
    const isWesternMontane = this.activeIsWesternMontane;
    const totalDistM = this.activeTotalDistM;

    const segStartM = segIdx === 0 ? -60 : segIdx * SEGMENT_LENGTH_M;
    const segEndM = Math.min(totalDistM + 60, (segIdx + 1) * SEGMENT_LENGTH_M);
    const isLastSeg = segIdx >= this.maxSegIdx;

    const buckets = new Map<string, PlacementBucket>();
    const buildingOccupancy = new Set<number>();
    const treeDedupeGrid = new Set<number>();

    let townMinX = Infinity;
    let townMaxX = -Infinity;
    let townMinZ = Infinity;
    let townMaxZ = -Infinity;

    let forestMinX = Infinity;
    let forestMaxX = -Infinity;
    let forestMinZ = Infinity;
    let forestMaxZ = -Infinity;

    let buildingCount = 0;
    let treeCount = 0;
    let propCount = 0;
    let spectatorCount = 0;

    const frame = this.tmpFrame;
    const tmpPos = this.tmpPos;
    const tmpQuat = this.tmpQuat;
    const tmpScale = this.tmpScale;
    const tmpMat = this.tmpMat;
    const tmpColor = this.tmpColor;
    const whiteColor = this.whiteColor;

    const pushLocal = (slotKey: string, x: number, z: number) => {
      if (slotKey.startsWith('tree:')) {
        if (x < forestMinX) forestMinX = x;
        if (x > forestMaxX) forestMaxX = x;
        if (z < forestMinZ) forestMinZ = z;
        if (z > forestMaxZ) forestMaxZ = z;
      } else {
        if (x < townMinX) townMinX = x;
        if (x > townMaxX) townMaxX = x;
        if (z < townMinZ) townMinZ = z;
        if (z > townMaxZ) townMaxZ = z;
      }
      let bucket = buckets.get(slotKey);
      if (!bucket) {
        bucket = { matrices: [], colors: [] };
        buckets.set(slotKey, bucket);
      }
      const e = tmpMat.elements;
      for (let k = 0; k < 16; k++) bucket.matrices.push(e[k]);
      bucket.colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    };

    const markBuildingCell = (bx: number, bz: number, wM: number, dM: number) => {
      const spanCells = Math.max(1, Math.ceil(Math.max(wM, dM) / 16));
      const gx0 = Math.floor(bx / 16);
      const gz0 = Math.floor(bz / 16);
      for (let dx = -spanCells; dx <= spanCells; dx++) {
        for (let dz = -spanCells; dz <= spanCells; dz++) {
          buildingOccupancy.add(packCellKey(gx0 + dx, gz0 + dz));
        }
      }
    };

    const addBuildingAt = (
      x: number,
      z: number,
      wM: number,
      dM: number,
      hM: number,
      yawRad: number,
      salt: number
    ): boolean => {
      if (buildingCount >= PER_SEG_MAX_BUILDINGS) return false;
      let bx = x;
      let bz = z;
      let hit = spline.queryNearestRoad(bx, bz);

      if (hit && hit.distToCenterM < MIN_CLEAR_BUILDING_M) {
        spline.sampleRoadFrame(hit.distAlongCourseM, 0, frame);
        const dx = bx - frame.position.x;
        const dz = bz - frame.position.z;
        const sideSign = dx * frame.right.x + dz * frame.right.z >= 0 ? 1 : -1;
        const pushExtra = MIN_CLEAR_BUILDING_M - hit.distToCenterM + 1.5;
        bx += frame.right.x * sideSign * pushExtra;
        bz += frame.right.z * sideSign * pushExtra;
        hit = spline.queryNearestRoad(bx, bz);
      }

      if (hit && hit.distToCenterM < MIN_CLEAR_TARMAC_M + 3.5) return false;
      if (spline.isPointInSwitchbackDropZone(bx, bz, hit, 28.0)) return false;
      const groundY = terrain.sampleVisualGroundHeight(bx, bz, hit);
      if (!Number.isFinite(groundY) || this.isWaterAt(bx, bz, groundY)) return false;

      const archKind =
        seededRand(seed, salt * 13 + 1) < 0.72 || biomeId !== 'city' ? 'gable' : 'block';

      tmpPos.set(bx, groundY, bz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(wM, hM, dM);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const wallHex =
        spec.wallPalette[Math.floor(seededRand(seed, salt * 13 + 2) * spec.wallPalette.length)];
      tmpColor.setHex(wallHex);
      pushLocal(`building:${archKind}:wall`, bx, bz);

      const roofHex =
        spec.roofPalette[Math.floor(seededRand(seed, salt * 13 + 3) * spec.roofPalette.length)];
      tmpColor.setHex(roofHex);
      pushLocal(`building:${archKind}:roof`, bx, bz);

      markBuildingCell(bx, bz, wM, dM);
      buildingCount++;
      return true;
    };

    const addPropAt = (
      slotKey: string,
      px: number,
      pz: number,
      yawRad: number,
      scaleVal: number,
      minClearM: number,
      color: THREE.Color,
      overrideGroundY?: number
    ): boolean => {
      const roadHit = spline.queryNearestRoad(px, pz, this.tmpRoadHit);
      if (roadHit && roadHit.distToCenterM < minClearM) return false;
      const groundY =
        overrideGroundY !== undefined
          ? overrideGroundY
          : terrain.sampleVisualGroundHeight(px, pz, roadHit);
      if (!Number.isFinite(groundY) || this.isWaterAt(px, pz, groundY)) return false;

      tmpPos.set(px, groundY, pz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(scaleVal, scaleVal, scaleVal);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      tmpColor.copy(color);
      pushLocal(slotKey, px, pz);
      return true;
    };

    const placeSingleTree = (
      tx: number,
      tz: number,
      salt: number,
      forcedVariant: TreeVariantId | null,
      ageMultiplier: number,
      dedupeCellM: number
    ): TreeVariantId | null => {
      if (treeCount >= PER_SEG_MAX_TREES) return null;
      const cellKey = packCellKey(Math.floor(tx / dedupeCellM), Math.floor(tz / dedupeCellM));
      if (treeDedupeGrid.has(cellKey)) return null;

      if (buildingOccupancy.has(packCellKey(Math.floor(tx / 16), Math.floor(tz / 16)))) {
        return null;
      }

      if (spline.isNearCrossingOrTurnaroundBulb(tx, tz, 14.0)) return null;
      const roadHit = spline.queryNearestRoad(tx, tz, this.tmpRoadHit);
      if (roadHit && roadHit.distToCenterM < MIN_CLEAR_TREE_M) return null;
      if (spline.isPointInSwitchbackDropZone(tx, tz, roadHit, 28.0)) return null;
      const groundY = terrain.sampleVisualGroundHeight(tx, pzOrTz(tz), roadHit);
      if (!Number.isFinite(groundY) || this.isWaterAt(tx, tz, groundY)) return null;

      const absElevM = spline.baseElevationM + groundY;
      const taper = computeSubalpineTreelineTaper(absElevM, treelineM);
      if (taper.densityScale <= 0.01) return null;
      if (taper.densityScale < 0.999 && seededRand(seed, salt * 37 + 11) > taper.densityScale) {
        return null;
      }

      const slopeDeg = estimateTerrainSlopeDeg(tx, tz, terrain);
      if (slopeDeg > 36) return null;

      treeDedupeGrid.add(cellKey);

      let variant: TreeVariantId;
      if (forcedVariant) {
        variant = forcedVariant;
      } else {
        const variantRoll = seededRand(seed, salt * 19 + 1);
        if (isWesternMontane && absElevM >= 1550 && absElevM <= treelineM - 80) {
          // Western North American montane mix (~72% conifer, ~28% quaking aspen clusters)
          if (variantRoll < 0.72) {
            variant =
              spec.hasSnowPines && spec.trees[2] && absElevM > treelineM - 520 && variantRoll < 0.42
                ? spec.trees[2]
                : 'pine';
          } else {
            variant = 'aspen';
          }
        } else {
          variant = spec.trees[0];
          if (
            spec.hasSnowPines &&
            spec.trees[2] &&
            absElevM > treelineM - 480 &&
            variantRoll < 0.65
          ) {
            variant = spec.trees[2];
          } else if (variantRoll > 0.56) {
            variant = spec.trees[1];
          }
        }
      }

      composeNaturalTreeMatrix(
        tx,
        groundY,
        tz,
        seed,
        salt,
        tmpMat,
        ageMultiplier * taper.heightScale
      );
      tmpColor.copy(whiteColor);
      pushLocal(`tree:${variant}:trunk`, tx, tz);

      sampleTreeFoliageColor(
        biomeId,
        seed,
        salt,
        tmpColor,
        variant === 'aspen',
        isWesternMontane
      );
      pushLocal(`tree:${variant}:foliage`, tx, tz);

      treeCount++;
      return variant;
    };

    const pzOrTz = (val: number): number => val;

    const tryPlaceTree = (tx: number, tz: number, salt: number): boolean => {
      const primaryVariant = placeSingleTree(tx, tz, salt, null, 1.0, 9);
      if (!primaryVariant) return false;

      // Spawn 1-2 shorter companion trees / saplings (0.55-0.80x height, 2.5-6.5m away)
      // to form natural multi-age groves instead of isolated solo stalks
      const companionRoll = seededRand(seed, salt * 23 + 1);
      const companionCount = companionRoll < 0.35 ? 2 : companionRoll < 0.82 ? 1 : 0;
      for (let c = 0; c < companionCount && treeCount < PER_SEG_MAX_TREES; c++) {
        const cSalt = salt * 31 + c * 7 + 3;
        const cAng = seededRand(seed, cSalt + 1) * Math.PI * 2;
        const cDist = 2.5 + seededRand(seed, cSalt + 2) * 4.0;
        const cx = tx + Math.cos(cAng) * cDist;
        const cz = tz + Math.sin(cAng) * cDist;
        const saplingScale = 0.55 + seededRand(seed, cSalt + 3) * 0.25;
        placeSingleTree(cx, cz, cSalt, primaryVariant, saplingScale, 2.4);
      }
      return true;
    };

    // =========================================================================
    // 1. Band B: Real OSM Buildings or Procedural Urban/Rural Cottages in Segment
    // =========================================================================
    if (osmData.buildings.length > 0) {
      const segBuildings = this.osmBuildingsBySeg.get(segIdx);
      if (segBuildings) {
        for (let i = 0; i < segBuildings.length && buildingCount < PER_SEG_MAX_BUILDINGS; i++) {
          const b = segBuildings[i];
          addBuildingAt(
            b.x,
            b.z,
            clamp(b.widthM, 5.5, 22.0),
            clamp(b.depthM, 5.0, 18.0),
            clamp(b.heightM, 4.5, 16.0),
            b.yawRad,
            segIdx * 1000 + i + 101
          );
        }
      }
    } else {
      const urbanZones = Array.isArray(course.urbanZones) ? course.urbanZones : [];
      for (let u = 0; u < urbanZones.length && buildingCount < PER_SEG_MAX_BUILDINGS; u++) {
        const zZone = urbanZones[u];
        if (zZone.endM < segStartM || zZone.startM > segEndM) continue;
        const spacing = zZone.density === 'city' ? 22 : zZone.density === 'town' ? 28 : 38;
        const firstStep = Math.max(0, Math.ceil((segStartM - zZone.startM) / spacing));
        for (let stepIdx = firstStep; buildingCount < PER_SEG_MAX_BUILDINGS; stepIdx++) {
          const d = zZone.startM + stepIdx * spacing;
          if (d > zZone.endM || (isLastSeg ? d > segEndM : d >= segEndM)) break;
          const bSeedBase = (u + 1) * 50000 + stepIdx * 17;
          for (const side of [-1, 1]) {
            const bSalt = bSeedBase + (side > 0 ? 1 : 0);
            if (seededRand(seed, bSalt * 17) < 0.25) continue;
            const latDist = side * (13.5 + seededRand(seed, bSalt * 17 + 1) * 16.0);
            spline.sampleRoadFrame(d, latDist, frame);
            const roadYaw = Math.atan2(frame.right.x, frame.right.z) + (side > 0 ? Math.PI : 0);
            const w = 7.0 + seededRand(seed, bSalt * 17 + 2) * 7.0;
            const dep = 6.0 + seededRand(seed, bSalt * 17 + 3) * 5.0;
            const h = (zZone.density === 'city' ? 8.5 : 5.8) + seededRand(seed, bSalt * 17 + 4) * 5.2;
            addBuildingAt(frame.position.x, frame.position.z, w, dep, h, roadYaw, bSalt + 5000);
          }
        }
      }

      const ruralStep = 360;
      const firstRuralD = Math.ceil(Math.max(140, segStartM) / ruralStep) * ruralStep;
      const lastRuralMaxD = Math.min(totalDistM - 140, segEndM);
      for (
        let d = firstRuralD;
        (isLastSeg ? d <= lastRuralMaxD : d < segEndM && d <= lastRuralMaxD) &&
        buildingCount < PER_SEG_MAX_BUILDINGS;
        d += ruralStep
      ) {
        if (seededRand(seed, Math.round(d) + 911) < 0.38) continue;
        const side = seededRand(seed, Math.round(d) + 912) < 0.5 ? -1 : 1;
        const latDist = side * (18 + seededRand(seed, Math.round(d) + 913) * 42);
        spline.sampleRoadFrame(d, latDist, frame);
        const roadYaw =
          Math.atan2(frame.right.x, frame.right.z) +
          (seededRand(seed, Math.round(d) + 914) - 0.5) * 0.5;
        const w = 7.5 + seededRand(seed, Math.round(d) + 915) * 5.0;
        const dep = 6.5 + seededRand(seed, Math.round(d) + 916) * 4.0;
        const h = 5.4 + seededRand(seed, Math.round(d) + 917) * 3.8;
        addBuildingAt(frame.position.x, frame.position.z, w, dep, h, roadYaw, Math.round(d) + 9000);
      }
    }

    // =========================================================================
    // 2. Band C1: Sponsor Barriers & Chute Crowds FIRST (never starved!)
    // =========================================================================
    for (let c = 0; c < this.barrierChutes.length; c++) {
      const chute = this.barrierChutes[c];
      if (chute.endM < segStartM || chute.startM > segEndM) continue;
      const len = chute.endM - chute.startM;
      const barrierStep = len > 400 ? 2.6 : 2.4;
      const firstStep = Math.max(0, Math.ceil((segStartM - chute.startM) / barrierStep));

      for (let k = firstStep; ; k++) {
        const d = chute.startM + k * barrierStep;
        if (d > chute.endM || (isLastSeg ? d > segEndM : d >= segEndM)) break;
        spline.sampleRoadFrame(d, 0, frame);
        const forwardYaw = Math.atan2(frame.tangent.x, frame.tangent.z);

        for (let sIdx = 0; sIdx < 2; sIdx++) {
          const side: -1 | 1 = sIdx === 0 ? -1 : 1;
          const itemSeed = (c + 1) * 100000 + k * 2 + sIdx;
          const sb = spline.sampleSwitchbackSideAtDistance(d, side, this.tmpSwitchback);
          const onRetainingWall = sb.hasRetainingWall;
          const facingUpperWall = !onRetainingWall && (sb.hasUpperRoad || sb.clearanceM < 18.0);

          // Skip sponsor barriers on top of a stone retaining-wall parapet (the parapet is the barrier)
          // and on tight lower-switchback inner shoulders facing an upper battered retaining wall.
          const tightFacingWall = facingUpperWall && sb.clearanceM < 12.0;
          if (!onRetainingWall && !tightFacingWall && propCount < PER_SEG_MAX_PROPS) {
            const bx = frame.position.x + frame.right.x * (side * 4.4);
            const bz = frame.position.z + frame.right.z * (side * 4.4);
            tmpColor.setHex(BARRIER_COLORS[itemSeed % BARRIER_COLORS.length]);
            if (addPropAt('prop:barrier', bx, bz, forwardYaw, 1.0, MIN_CLEAR_BARRIER_M, tmpColor)) {
              propCount++;
            }
          }

          if (spectatorCount < PER_SEG_MAX_SPECTATORS && !tightFacingWall) {
            const specLat1 = onRetainingWall
              ? side * 4.12
              : side * (5.35 + seededRand(seed, itemSeed * 11 + 1) * 0.35);
            const sx1 = frame.position.x + frame.right.x * specLat1;
            const sz1 = frame.position.z + frame.right.z * specLat1;
            const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
            const shirt1 =
              SPECTATOR_SHIRT_COLORS[
                Math.floor(seededRand(seed, itemSeed * 11 + 2) * SPECTATOR_SHIRT_COLORS.length)
              ];
            tmpColor.setHex(shirt1);
            const sScale1 = 0.94 + seededRand(seed, itemSeed * 11 + 3) * 0.14;
            const overrideY = onRetainingWall ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined;
            const minClear1 = onRetainingWall ? 3.95 : MIN_CLEAR_TARMAC_M;
            if (
              addPropAt(
                'prop:spectator',
                sx1,
                sz1,
                faceYaw + (seededRand(seed, itemSeed * 11 + 4) - 0.5) * 0.3,
                sScale1,
                minClear1,
                tmpColor,
                overrideY
              )
            ) {
              spectatorCount++;
            }
          }

          if (
            !onRetainingWall &&
            !tightFacingWall &&
            spectatorCount < PER_SEG_MAX_SPECTATORS &&
            (d > totalDistM - 450 || len <= 120) &&
            seededRand(seed, itemSeed * 11 + 5) < 0.72
          ) {
            const specLat2 = side * (6.35 + seededRand(seed, itemSeed * 11 + 6) * 0.55);
            const sx2 = frame.position.x + frame.right.x * specLat2;
            const sz2 = frame.position.z + frame.right.z * specLat2;
            const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
            const shirt2 =
              SPECTATOR_SHIRT_COLORS[
                Math.floor(seededRand(seed, itemSeed * 11 + 7) * SPECTATOR_SHIRT_COLORS.length)
              ];
            tmpColor.setHex(shirt2);
            const sScale2 = 0.94 + seededRand(seed, itemSeed * 11 + 8) * 0.14;
            if (
              addPropAt(
                'prop:spectator',
                sx2,
                sz2,
                faceYaw + (seededRand(seed, itemSeed * 11 + 9) - 0.5) * 0.4,
                sScale2,
                MIN_CLEAR_TARMAC_M,
                tmpColor
              )
            ) {
              spectatorCount++;
            }
          }
        }
      }
    }

    // =========================================================================
    // 3. Band C2 & C3: Town Streetlights & Climb Spectators in Segment
    // =========================================================================
    const lightStep = 36;
    const firstLightD = Math.ceil(Math.max(-20, segStartM) / lightStep) * lightStep;
    for (
      let d = firstLightD;
      (isLastSeg ? d <= segEndM : d < segEndM) && propCount < PER_SEG_MAX_PROPS;
      d += lightStep
    ) {
      if (this.isInBarrierChute(d)) continue;
      spline.sampleRoadFrame(d, 0, frame);
      if (!osmData.isTownAt(frame.position.x, frame.position.z)) continue;
      const side: -1 | 1 = Math.round(d / lightStep) % 2 === 0 ? 1 : -1;
      if (spline.hasSwitchbackDropZoneAtDistance(d, side, 28.0)) continue;
      const sx = frame.position.x + frame.right.x * (side * 5.65);
      const sz = frame.position.z + frame.right.z * (side * 5.65);
      if (spline.isPointInSwitchbackDropZone(sx, sz, null, 28.0)) continue;
      const lampYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
      if (addPropAt('prop:streetLight', sx, sz, lampYaw, 1.0, MIN_CLEAR_TARMAC_M, whiteColor)) {
        propCount++;
      }
    }

    const climbStep = 32;
    const firstClimbD = Math.ceil(Math.max(160, segStartM) / climbStep) * climbStep;
    const maxClimbD = Math.min(totalDistM - 1250, segEndM);
    for (
      let d = firstClimbD;
      (isLastSeg ? d <= maxClimbD : d < segEndM && d <= maxClimbD) &&
      spectatorCount < PER_SEG_MAX_SPECTATORS;
      d += climbStep
    ) {
      if (this.isInBarrierChute(d)) continue;
      spline.sampleRoadFrame(d, 0, frame);
      const sector = getSectorAtDistance(d, course);
      const isSteep = frame.grade > 0.05 || sector.avgGradient > 0.055;
      const inTown = osmData.isTownAt(frame.position.x, frame.position.z);
      if (!isSteep && !inTown) continue;

      const pocketSeed = Math.round(d / climbStep) + 1;
      const spawnProb = isSteep ? 0.58 : 0.28;
      if (seededRand(seed, pocketSeed * 31 + 1) > spawnProb) continue;

      const clusterCount = isSteep ? 3 : 2;
      for (let k = 0; k < clusterCount && spectatorCount < PER_SEG_MAX_SPECTATORS; k++) {
        const sd =
          d + (k - 1) * 1.9 + (seededRand(seed, pocketSeed * 31 + k + 2) - 0.5) * 0.6;
        spline.sampleRoadFrame(sd, 0, frame);
        let side: -1 | 1 = seededRand(seed, pocketSeed * 31 + k + 6) < 0.5 ? -1 : 1;
        let sb = spline.sampleSwitchbackSideAtDistance(sd, side, this.tmpSwitchback);

        // On lower switchback leg facing an upper retaining wall, move spectator to the solid outside shoulder
        if (!sb.hasRetainingWall && (sb.hasUpperRoad || sb.clearanceM < 12.0)) {
          const oppSide: -1 | 1 = side < 0 ? 1 : -1;
          const oppSb = spline.sampleSwitchbackSideAtDistance(sd, oppSide, this.tmpSwitchback);
          if (!oppSb.hasUpperRoad && oppSb.clearanceM >= 12.0) {
            side = oppSide;
            sb = oppSb;
          } else {
            continue;
          }
        }

        const onRetainingWall = sb.hasRetainingWall;
        const lat = onRetainingWall
          ? side * 4.12
          : side * (5.3 + seededRand(seed, pocketSeed * 31 + k + 10) * 1.1);
        const sx = frame.position.x + frame.right.x * lat;
        const sz = frame.position.z + frame.right.z * lat;
        if (!onRetainingWall && spline.isPointInSwitchbackDropZone(sx, sz, null, 28.0)) continue;

        const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
        const shirt =
          SPECTATOR_SHIRT_COLORS[
            Math.floor(seededRand(seed, pocketSeed * 31 + k + 14) * SPECTATOR_SHIRT_COLORS.length)
          ];
        tmpColor.setHex(shirt);
        const overrideY = onRetainingWall ? frame.position.y + ROAD_SURFACE_ELEV_M : undefined;
        const minClearSpec = onRetainingWall ? 3.95 : MIN_CLEAR_TARMAC_M;
        if (
          addPropAt(
            'prop:spectator',
            sx,
            sz,
            faceYaw,
            0.96 + seededRand(seed, pocketSeed * 31 + k + 18) * 0.12,
            minClearSpec,
            tmpColor,
            overrideY
          )
        ) {
          spectatorCount++;
        }
      }
    }

    // =========================================================================
    // 4. Band A: Constant-Density Forests & Midground Trees in Segment
    // =========================================================================
    const closeForestStepM = 24;
    const firstCloseD = Math.ceil(segStartM / closeForestStepM) * closeForestStepM;
    for (
      let d = firstCloseD;
      (isLastSeg ? d <= segEndM : d < segEndM) && treeCount < PER_SEG_MAX_TREES;
      d += closeForestStepM
    ) {
      let localAridityI = spec.isArid ? 9.5 : 32;
      if (this.activeClimateProfile) {
        sampleRouteClimateAt(
          this.activeClimateProfile,
          clamp(d / Math.max(1, totalDistM), 0, 1),
          this.tmpClimate
        );
        localAridityI = this.tmpClimate.aridityIndex;
      }
      const aridityTreeScale = clamp((localAridityI - 6) / 22, 0.04, 1.0);
      const stepIdx = Math.round(d / closeForestStepM) + 10000;
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const side = sIdx === 0 ? -1 : 1;
        for (let k = 0; k < 4 && treeCount < PER_SEG_MAX_TREES; k++) {
          const salt = stepIdx * 11 + sIdx * 5 + k;
          const jitterD = d + (seededRand(seed, salt * 7 + 1) - 0.5) * closeForestStepM;
          const latM = side * (10.5 + k * 15.0 + seededRand(seed, salt * 7 + 2) * 12.0);
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;

          const inForest = osmData.isForestAt(wx, wz);
          const inTown = osmData.isTownAt(wx, wz);
          if (inTown && seededRand(seed, salt * 7 + 3) < 0.72) continue;

          if (inForest) {
            tryPlaceTree(wx, wz, salt);
          } else if (!inTown) {
            const hasSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
            if (hasSat && this.tmpSatSample.cover === 'bare' && localAridityI < 20) {
              continue;
            }
            const baseChance = spec.isArid
              ? k === 0
                ? 0.14
                : 0.04
              : biomeId === 'alpine' || biomeId === 'nordic' || isWesternMontane
                ? 0.68
                : k === 0
                  ? 0.42
                  : 0.24;
            const satForestBoost =
              hasSat && this.tmpSatSample.cover === 'forest' ? 1.35 : 1.0;
            const naturalChance = baseChance * aridityTreeScale * satForestBoost;
            if (seededRand(seed, salt * 7 + 4) < naturalChance) {
              tryPlaceTree(wx, wz, salt);
            }
          }
        }
      }
    }

    const deepForestStepM = 65;
    const firstDeepD = Math.ceil(Math.max(0, segStartM) / deepForestStepM) * deepForestStepM;
    for (
      let d = firstDeepD;
      (isLastSeg ? d <= totalDistM : d < segEndM && d <= totalDistM) && treeCount < PER_SEG_MAX_TREES;
      d += deepForestStepM
    ) {
      let localAridityI = spec.isArid ? 9.5 : 32;
      if (this.activeClimateProfile) {
        sampleRouteClimateAt(
          this.activeClimateProfile,
          clamp(d / Math.max(1, totalDistM), 0, 1),
          this.tmpClimate
        );
        localAridityI = this.tmpClimate.aridityIndex;
      }
      const aridityTreeScale = clamp((localAridityI - 6) / 22, 0.03, 1.0);
      const stepIdx = Math.round(d / deepForestStepM) + 50000;
      for (let sIdx = 0; sIdx < 2; sIdx++) {
        const side = sIdx === 0 ? -1 : 1;
        let latSlot = 0;
        for (let latBase = 82; latBase <= 365 && treeCount < PER_SEG_MAX_TREES; latBase += 52) {
          const salt = stepIdx * 19 + sIdx * 8 + latSlot++;
          const jitterD = d + (seededRand(seed, salt * 11 + 1) - 0.5) * deepForestStepM;
          const latM = side * (latBase + (seededRand(seed, salt * 11 + 2) - 0.5) * 40);
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;
          const inForest = osmData.isForestAt(wx, wz);
          const inTown = osmData.isTownAt(wx, wz);
          const hasSat = terrain.sampleSatelliteGroundCover(wx, wz, this.tmpSatSample);
          const isBareDry = hasSat && this.tmpSatSample.cover === 'bare' && localAridityI < 20;
          const deepNaturalProb =
            (biomeId === 'alpine' || biomeId === 'nordic' || isWesternMontane ? 0.58 : 0.28) *
            aridityTreeScale *
            (hasSat && this.tmpSatSample.cover === 'forest' ? 1.3 : 1.0);
          if (
            inForest ||
            (!inTown &&
              !spec.isArid &&
              !isBareDry &&
              localAridityI >= 10 &&
              seededRand(seed, salt * 11 + 5) < deepNaturalProb)
          ) {
            tryPlaceTree(wx, wz, salt);
          }
        }
      }
    }

    const group = new THREE.Group();
    group.name = `scenery-seg-${segIdx}`;
    group.matrixAutoUpdate = false;
    group.updateMatrix();

    const townGroup = new THREE.Group();
    townGroup.name = `scenery-seg-${segIdx}-town`;
    townGroup.matrixAutoUpdate = false;
    townGroup.updateMatrix();
    group.add(townGroup);

    const forestGroup = new THREE.Group();
    forestGroup.name = `scenery-seg-${segIdx}-forest`;
    forestGroup.matrixAutoUpdate = false;
    forestGroup.updateMatrix();
    group.add(forestGroup);

    const materialForSlot = (slotKey: string): THREE.Material => {
      if (slotKey.endsWith(':trunk')) return this.sharedMats.get('treeTrunk')!;
      if (slotKey.endsWith(':foliage')) return this.sharedMats.get('treeFoliage')!;
      if (slotKey.endsWith(':wall')) return this.sharedMats.get('buildingWall')!;
      if (slotKey.endsWith(':roof')) return this.sharedMats.get('buildingRoof')!;
      if (slotKey === 'prop:barrier') return this.sharedMats.get('barrier')!;
      if (slotKey === 'prop:spectator') return this.sharedMats.get('spectator')!;
      return this.sharedMats.get('prop')!;
    };

    buckets.forEach((bucket, slotKey) => {
      const count = bucket.matrices.length / 16;
      if (count === 0) return;
      const geom = this.sharedGeoms.get(slotKey);
      if (!geom) return;
      const mat = materialForSlot(slotKey);
      const mesh = new THREE.InstancedMesh(geom, mat, count);
      mesh.name = `scenery-${segIdx}-${slotKey}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();

      const usesInstanceColor =
        slotKey.endsWith(':foliage') ||
        slotKey.endsWith(':wall') ||
        slotKey.endsWith(':roof') ||
        slotKey === 'prop:barrier' ||
        slotKey === 'prop:spectator';

      for (let i = 0; i < count; i++) {
        this.buildMat.fromArray(bucket.matrices, i * 16);
        mesh.setMatrixAt(i, this.buildMat);
        if (usesInstanceColor) {
          const cOff = i * 3;
          this.buildColor.setRGB(
            bucket.colors[cOff],
            bucket.colors[cOff + 1],
            bucket.colors[cOff + 2]
          );
          mesh.setColorAt(i, this.buildColor);
        }
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      if (slotKey.startsWith('tree:')) {
        forestGroup.add(mesh);
      } else {
        townGroup.add(mesh);
      }
    });

    const hasTown = Number.isFinite(townMinX);
    const hasForest = Number.isFinite(forestMinX);
    const townCenterX = hasTown ? (townMinX + townMaxX) * 0.5 : 0;
    const townCenterZ = hasTown ? (townMinZ + townMaxZ) * 0.5 : 0;
    const townRadius = hasTown
      ? Math.hypot((townMaxX - townMinX) * 0.5, (townMaxZ - townMinZ) * 0.5)
      : 0;
    const forestCenterX = hasForest ? (forestMinX + forestMaxX) * 0.5 : 0;
    const forestCenterZ = hasForest ? (forestMinZ + forestMaxZ) * 0.5 : 0;
    const forestRadius = hasForest
      ? Math.hypot((forestMaxX - forestMinX) * 0.5, (forestMaxZ - forestMinZ) * 0.5)
      : 0;

    const runtime: SegmentRuntime = {
      segIdx,
      group,
      townGroup,
      forestGroup,
      townCenterX,
      townCenterZ,
      townRadius,
      hasTown,
      forestCenterX,
      forestCenterZ,
      forestRadius,
      hasForest,
      trees: treeCount,
      buildings: buildingCount,
      props: propCount,
      spectators: spectatorCount,
    };

    this.root.add(group);
    this.liveSegments.set(segIdx, runtime);
    this.segmentsList.push(runtime);
    return runtime;
  }

  private applyMaterialStylePreset(): void {
    const isN64 = this.stylePreset === 'n64';
    for (let i = 0; i < this.lambertMaterials.length; i++) {
      const mat = this.lambertMaterials[i];
      if (mat.flatShading !== isN64) {
        mat.flatShading = isN64;
        mat.needsUpdate = true;
      }
    }
    for (let i = 0; i < this.textures.length; i++) {
      applyTextureFiltering(this.textures[i], this.stylePreset, this.maxAnisotropy);
    }
  }
}
