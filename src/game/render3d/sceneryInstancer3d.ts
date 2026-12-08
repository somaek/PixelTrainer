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
  CourseSpline3D,
  createRoadFrame3D,
  type NearestRoadQueryResult,
} from './courseSpline3d.ts';
import type { OsmSceneryDataset3D } from './osmLandcover3d.ts';
import {
  ROAD_HALF_WIDTH_METERS,
  ROAD_SURFACE_ELEV_M,
  VERGE_OUTER_HALF_WIDTH_METERS,
  type Render3DStylePreset,
} from './roadMeshBuilder.ts';
import type { Terrain3D } from './terrainMeshBuilder.ts';

export interface SceneryBuildStats3D {
  source: 'openfreemap' | 'fallback';
  tilesLoaded: number;
  trees: number;
  buildings: number;
  roadsideProps: number;
  spectators: number;
}

const SEGMENT_LENGTH_M = 2000;
const SEGMENT_CULL_RADIUS_M = 3400;

const MIN_CLEAR_TARMAC_M = 5.2;
const MIN_CLEAR_TREE_M = 9.5;
const MIN_CLEAR_BUILDING_M = 10.5;
const MIN_CLEAR_BARRIER_M = 4.15;

const MAX_TOTAL_TREES = 5400;
const MAX_TOTAL_BUILDINGS = 900;
const MAX_TOTAL_SPECTATORS = 3600;
const MAX_TOTAL_ROADSIDE_PROPS = 4200;

const UP_Y = new THREE.Vector3(0, 1, 0);

type TreeVariantId = 'pine' | 'snowPine' | 'deciduous' | 'cypress' | 'umbrella' | 'aridTree';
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

const TREE_CANOPY_TINTS: readonly number[] = [0xffffff, 0xf2fce8, 0xebf5ff, 0xfaf7df, 0xe3f2e1];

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
  if (presetId === 'alpine-foothills') return 'alpine';
  if (presetId === 'front-range') return 'arid';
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

/**
 * Matches roadMeshBuilder.ts's exact 10m shoulder verge apron profile so barriers, fences, poles,
 * and spectators standing along 4.4m–13.75m sit flush on top of the visible apron rather than sinking into the terrain trench.
 */
function sampleVergeApronY(distToCenterM: number, roadY: number): number {
  const innerW = ROAD_HALF_WIDTH_METERS; // 3.75m
  const midW = ROAD_HALF_WIDTH_METERS + 3.0; // 6.75m
  const outerW = VERGE_OUTER_HALF_WIDTH_METERS; // 13.75m
  const innerY = roadY + (ROAD_SURFACE_ELEV_M - 0.02);
  const midY = roadY - 0.34;
  const outerY = roadY - 2.0;

  if (distToCenterM <= innerW) {
    return innerY;
  }
  if (distToCenterM <= midW) {
    const t = (distToCenterM - innerW) / (midW - innerW);
    return innerY + (midY - innerY) * t;
  }
  if (distToCenterM <= outerW) {
    const t = (distToCenterM - midW) / (outerW - midW);
    return midY + (outerY - midY) * t;
  }
  return outerY;
}

function sampleVisibleGroundY(
  x: number,
  z: number,
  terrain: Terrain3D,
  roadHit: NearestRoadQueryResult | null
): number {
  const terrainY = terrain.sampleTerrainHeight(x, z);
  if (roadHit && roadHit.distToCenterM <= VERGE_OUTER_HALF_WIDTH_METERS) {
    const apronY = sampleVergeApronY(roadHit.distToCenterM, roadHit.roadY);
    return Math.max(terrainY, apronY);
  }
  return terrainY;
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

function createTreeGeometry(variant: TreeVariantId): THREE.BufferGeometry {
  const parts: Array<{ geom: THREE.BufferGeometry; color: number }> = [];

  if (variant === 'pine' || variant === 'snowPine') {
    const trunk = new THREE.CylinderGeometry(0.24, 0.40, 2.8, 5);
    trunk.translate(0, 0.95, 0);
    parts.push({ geom: trunk, color: 0x5c4028 });

    const tierCols =
      variant === 'snowPine'
        ? [0x264d36, 0x386649, 0xdbe8f0]
        : [0x214a2f, 0x2b5e3b, 0x357046];

    const c1 = new THREE.ConeGeometry(2.15, 3.6, 6);
    c1.translate(0, 3.3, 0);
    parts.push({ geom: c1, color: tierCols[0] });

    const c2 = new THREE.ConeGeometry(1.65, 3.2, 6);
    c2.rotateY(0.5);
    c2.translate(0, 5.1, 0);
    parts.push({ geom: c2, color: tierCols[1] });

    const c3 = new THREE.ConeGeometry(1.10, 2.7, 6);
    c3.translate(0, 6.7, 0);
    parts.push({ geom: c3, color: tierCols[2] });
  } else if (variant === 'cypress') {
    const trunk = new THREE.CylinderGeometry(0.18, 0.28, 1.8, 5);
    trunk.translate(0, 0.5, 0);
    parts.push({ geom: trunk, color: 0x5c4430 });

    const spireLower = new THREE.ConeGeometry(0.95, 6.4, 6);
    spireLower.translate(0, 4.4, 0);
    parts.push({ geom: spireLower, color: 0x244729 });

    const spireTip = new THREE.ConeGeometry(0.62, 3.8, 6);
    spireTip.translate(0, 6.8, 0);
    parts.push({ geom: spireTip, color: 0x2d5733 });
  } else if (variant === 'umbrella') {
    const trunk = new THREE.CylinderGeometry(0.22, 0.34, 4.8, 5);
    trunk.translate(0, 2.0, 0);
    parts.push({ geom: trunk, color: 0x6b4c35 });

    const crownA = new THREE.CylinderGeometry(2.6, 1.2, 1.35, 7);
    crownA.translate(0, 4.8, 0);
    parts.push({ geom: crownA, color: 0x3b6e3c });

    const crownB = new THREE.DodecahedronGeometry(1.75, 0);
    crownB.scale(1.3, 0.55, 1.3);
    crownB.translate(0.15, 5.5, -0.1);
    parts.push({ geom: crownB, color: 0x488046 });
  } else if (variant === 'aridTree') {
    const trunk = new THREE.CylinderGeometry(0.16, 0.28, 3.0, 5);
    trunk.translate(0, 1.1, 0);
    parts.push({ geom: trunk, color: 0x735943 });

    const p1 = new THREE.IcosahedronGeometry(1.45, 0);
    p1.scale(1.2, 0.65, 1.1);
    p1.translate(-0.25, 2.9, 0.15);
    parts.push({ geom: p1, color: 0x6a804d });

    const p2 = new THREE.IcosahedronGeometry(1.05, 0);
    p2.scale(1.1, 0.6, 1.0);
    p2.translate(0.65, 2.6, -0.25);
    parts.push({ geom: p2, color: 0x7c9159 });
  } else {
    // Deciduous oak / poplar cluster
    const trunk = new THREE.CylinderGeometry(0.25, 0.38, 3.2, 5);
    trunk.translate(0, 1.2, 0);
    parts.push({ geom: trunk, color: 0x66462e });

    const c1 = new THREE.DodecahedronGeometry(1.95, 0);
    c1.scale(1.05, 0.92, 1.05);
    c1.translate(0, 4.2, 0);
    parts.push({ geom: c1, color: 0x3b7338 });

    const c2 = new THREE.DodecahedronGeometry(1.38, 0);
    c2.translate(-1.05, 3.65, 0.42);
    parts.push({ geom: c2, color: 0x498541 });

    const c3 = new THREE.DodecahedronGeometry(1.32, 0);
    c3.translate(0.95, 3.8, -0.38);
    parts.push({ geom: c3, color: 0x54914a });
  }

  return mergeColoredGeometries(parts);
}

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

interface SegmentBuildData {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  buckets: Map<string, PlacementBucket>;
}

interface SegmentRuntime {
  group: THREE.Group;
  centerX: number;
  centerZ: number;
  cullRadiusSq: number;
}

function pushPlacement(
  segMap: Map<number, SegmentBuildData>,
  segIdx: number,
  slotKey: string,
  mat: THREE.Matrix4,
  color: THREE.Color,
  x: number,
  z: number
): void {
  let seg = segMap.get(segIdx);
  if (!seg) {
    seg = {
      minX: x,
      maxX: x,
      minZ: z,
      maxZ: z,
      buckets: new Map(),
    };
    segMap.set(segIdx, seg);
  } else {
    if (x < seg.minX) seg.minX = x;
    if (x > seg.maxX) seg.maxX = x;
    if (z < seg.minZ) seg.minZ = z;
    if (z > seg.maxZ) seg.maxZ = z;
  }

  let bucket = seg.buckets.get(slotKey);
  if (!bucket) {
    bucket = { matrices: [], colors: [] };
    seg.buckets.set(slotKey, bucket);
  }

  const e = mat.elements;
  for (let k = 0; k < 16; k++) {
    bucket.matrices.push(e[k]);
  }
  bucket.colors.push(color.r, color.g, color.b);
}

/**
 * High-performance 3-band instanced 3D scenery builder & segment culler:
 *  - Band A: Biome trees & OpenFreeMap forest polygons
 *  - Band B: Regional houses/chalets & OpenFreeMap building footprints with -3.5m foundation skirts
 *  - Band C: Fences, stone walls, poles, streetlights, sponsor barriers, and shader-cheering spectators
 * Strictly zero per-frame allocations inside `update()`, zero overlap with tarmac/water.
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

  private segments: SegmentRuntime[] = [];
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

    // 1. Tree archetypes + shared vertex-color material
    const treeMat = makeLambert('tree', { color: 0xffffff, vertexColors: true, fog: true });
    for (const v of ['pine', 'snowPine', 'deciduous', 'cypress', 'umbrella', 'aridTree'] as const) {
      const g = createTreeGeometry(v);
      this.geometries.push(g);
      this.sharedGeoms.set(`tree:${v}`, g);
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

    // 3. Roadside furniture & race barriers
    const propMat = makeLambert('prop', { color: 0xffffff, vertexColors: true, fog: true });
    for (const rk of ['fence', 'stoneWall', 'post'] as const) {
      const fg = createRuralFenceGeometry(rk);
      this.geometries.push(fg);
      this.sharedGeoms.set(`rural:${rk}`, fg);
    }

    const poleG = createUtilityPoleGeometry();
    const lightG = createStreetLightGeometry();
    const bushG = createBushBoulderGeometry(false);
    const bushAridG = createBushBoulderGeometry(true);
    const barrierG = createRaceBarrierGeometry();
    this.geometries.push(poleG, lightG, bushG, bushAridG, barrierG);
    this.sharedGeoms.set('prop:pole', poleG);
    this.sharedGeoms.set('prop:streetLight', lightG);
    this.sharedGeoms.set('prop:bush', bushG);
    this.sharedGeoms.set('prop:bushArid', bushAridG);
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

    // Keep reference to treeMat & propMat used below via map lookup
    void treeMat;
    void propMat;
  }

  public buildForCourse(
    spline: CourseSpline3D,
    terrain: Terrain3D,
    osmData: OsmSceneryDataset3D,
    course: CourseRoute,
    biome: RouteTheme | string | undefined,
    stylePreset: Render3DStylePreset,
    maxAnisotropy = 4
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

    const biomeId = resolveBiomeId(course, biome ?? course.theme);
    const spec = BIOME_SCENERY_SPECS[biomeId] ?? BIOME_SCENERY_SPECS['french-countryside'];
    const seed = hashString(course.id || course.name || biomeId);
    const totalDistM = spline.totalDistanceM;
    const treelineM = clamp(3900 - Math.abs(spline.meanLat) * 45, 850, 3400);

    const segMap = new Map<number, SegmentBuildData>();
    const buildingOccupancy = new Set<number>(); // 16m cells
    const treeDedupeGrid = new Set<number>(); // 12m cells

    const frame = createRoadFrame3D();
    const tmpPos = new THREE.Vector3();
    const tmpQuat = new THREE.Quaternion();
    const tmpScale = new THREE.Vector3();
    const tmpMat = new THREE.Matrix4();
    const tmpColor = new THREE.Color();

    let buildingCount = 0;
    let treeCount = 0;
    let roadsideCount = 0;
    let spectatorCount = 0;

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
      if (buildingCount >= MAX_TOTAL_BUILDINGS) return false;
      const roadHit = spline.queryNearestRoad(x, z);
      let bx = x;
      let bz = z;
      let hit = roadHit;

      // Nudge buildings within 10.5m of centerline safely outward onto roadside shoulder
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
      if (terrain.sampleTerrainCover(bx, bz) === 'water') return false;

      const groundY = sampleVisibleGroundY(bx, bz, terrain, hit);
      if (!Number.isFinite(groundY)) return false;

      const segDist = hit
        ? hit.distAlongCourseM
        : clamp(((bx + 1000) / 1000) * 1000, 0, totalDistM);
      const segIdx = Math.max(0, Math.floor(segDist / SEGMENT_LENGTH_M));
      const archKind = seededRand(seed, salt * 13 + 1) < 0.72 || biomeId !== 'city' ? 'gable' : 'block';

      tmpPos.set(bx, groundY, bz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(wM, hM, dM);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const wallHex = spec.wallPalette[Math.floor(seededRand(seed, salt * 13 + 2) * spec.wallPalette.length)];
      tmpColor.setHex(wallHex);
      pushPlacement(segMap, segIdx, `building:${archKind}:wall`, tmpMat, tmpColor, bx, bz);

      const roofHex = spec.roofPalette[Math.floor(seededRand(seed, salt * 13 + 3) * spec.roofPalette.length)];
      tmpColor.setHex(roofHex);
      pushPlacement(segMap, segIdx, `building:${archKind}:roof`, tmpMat, tmpColor, bx, bz);

      markBuildingCell(bx, bz, wM, dM);
      buildingCount++;
      return true;
    };

    // =========================================================================
    // Band B: Real OSM Buildings or Procedural Town / Farmstead Fallback
    // =========================================================================
    if (osmData.buildings.length > 0) {
      for (let i = 0; i < osmData.buildings.length; i++) {
        const b = osmData.buildings[i];
        const w = clamp(b.widthM, 5.5, 22.0);
        const d = clamp(b.depthM, 5.0, 18.0);
        const h = clamp(b.heightM, 4.5, 16.0);
        addBuildingAt(b.x, b.z, w, d, h, b.yawRad, i + 101);
      }
    } else {
      // Procedural houses along urbanZones + scattered rural cottages along route
      const urbanZones = Array.isArray(course.urbanZones) ? course.urbanZones : [];
      let bIdx = 0;
      for (let u = 0; u < urbanZones.length && buildingCount < MAX_TOTAL_BUILDINGS; u++) {
        const zZone = urbanZones[u];
        const spacing = zZone.density === 'city' ? 22 : zZone.density === 'town' ? 28 : 38;
        for (let d = zZone.startM; d <= zZone.endM && buildingCount < MAX_TOTAL_BUILDINGS; d += spacing) {
          for (const side of [-1, 1]) {
            if (seededRand(seed, ++bIdx * 17) < 0.25) continue;
            const latDist = side * (13.5 + seededRand(seed, bIdx * 17 + 1) * 16.0);
            spline.sampleRoadFrame(d, latDist, frame);
            const roadYaw = Math.atan2(frame.right.x, frame.right.z) + (side > 0 ? Math.PI : 0);
            const w = 7.0 + seededRand(seed, bIdx * 17 + 2) * 7.0;
            const dep = 6.0 + seededRand(seed, bIdx * 17 + 3) * 5.0;
            const h = (zZone.density === 'city' ? 8.5 : 5.8) + seededRand(seed, bIdx * 17 + 4) * 5.2;
            addBuildingAt(frame.position.x, frame.position.z, w, dep, h, roadYaw, bIdx + 5000);
          }
        }
      }

      // Scattered rural farmhouses & chalets every ~420m outside towns
      const ruralStep = clamp(totalDistM / 180, 180, 520);
      for (let d = 140; d < totalDistM - 140 && buildingCount < MAX_TOTAL_BUILDINGS; d += ruralStep) {
        if (seededRand(seed, Math.round(d) + 911) < 0.38) continue;
        const side = seededRand(seed, Math.round(d) + 912) < 0.5 ? -1 : 1;
        const latDist = side * (18 + seededRand(seed, Math.round(d) + 913) * 42);
        spline.sampleRoadFrame(d, latDist, frame);
        const roadYaw = Math.atan2(frame.right.x, frame.right.z) + (seededRand(seed, Math.round(d) + 914) - 0.5) * 0.5;
        const w = 7.5 + seededRand(seed, Math.round(d) + 915) * 5.0;
        const dep = 6.5 + seededRand(seed, Math.round(d) + 916) * 4.0;
        const h = 5.4 + seededRand(seed, Math.round(d) + 917) * 3.8;
        addBuildingAt(frame.position.x, frame.position.z, w, dep, h, roadYaw, Math.round(d) + 9000);
      }
    }

    // =========================================================================
    // Band A: Regional Low-Poly Trees & OSM Forest Polygons (Full-Route Span)
    // =========================================================================
    const tryPlaceTree = (
      tx: number,
      tz: number,
      approxDistM: number,
      salt: number
    ): boolean => {
      if (treeCount >= MAX_TOTAL_TREES) return false;
      const cellKey = packCellKey(Math.floor(tx / 12), Math.floor(tz / 12));
      if (treeDedupeGrid.has(cellKey)) return false;

      if (buildingOccupancy.has(packCellKey(Math.floor(tx / 16), Math.floor(tz / 16)))) {
        return false;
      }

      const roadHit = spline.queryNearestRoad(tx, tz);
      if (roadHit && roadHit.distToCenterM < MIN_CLEAR_TREE_M) return false;
      if (terrain.sampleTerrainCover(tx, tz) === 'water') return false;

      const groundY = sampleVisibleGroundY(tx, tz, terrain, roadHit);
      const absElevM = spline.baseElevationM + groundY;
      if (absElevM > treelineM) return false;

      const slopeDeg = estimateTerrainSlopeDeg(tx, tz, terrain);
      if (slopeDeg > 34) return false;

      treeDedupeGrid.add(cellKey);

      const variantRoll = seededRand(seed, salt * 19 + 1);
      let variant: TreeVariantId = spec.trees[0];
      if (spec.hasSnowPines && spec.trees[2] && absElevM > treelineM - 480 && variantRoll < 0.65) {
        variant = spec.trees[2];
      } else if (variantRoll > 0.56) {
        variant = spec.trees[1];
      }

      const scaleBase = variant === 'cypress' ? 0.92 + seededRand(seed, salt * 19 + 2) * 0.55 : 0.85 + seededRand(seed, salt * 19 + 2) * 0.72;
      const xzScale = scaleBase * (0.88 + seededRand(seed, salt * 19 + 3) * 0.24);
      const yaw = seededRand(seed, salt * 19 + 4) * Math.PI * 2;

      tmpPos.set(tx, groundY, tz);
      tmpQuat.setFromAxisAngle(UP_Y, yaw);
      tmpScale.set(xzScale, scaleBase, xzScale);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const tintHex = TREE_CANOPY_TINTS[Math.floor(seededRand(seed, salt * 19 + 5) * TREE_CANOPY_TINTS.length)];
      tmpColor.setHex(tintHex);

      const segIdx = Math.max(
        0,
        Math.floor((roadHit ? roadHit.distAlongCourseM : approxDistM) / SEGMENT_LENGTH_M)
      );
      pushPlacement(segMap, segIdx, `tree:${variant}`, tmpMat, tmpColor, tx, tz);
      treeCount++;
      return true;
    };

    // Scale longitudinal slice steps smoothly to route length so every km has forest & roadside trees
    const closeForestStepM = clamp(totalDistM / 340, 14, 160);
    const deepForestStepM = clamp(totalDistM / 110, 42, 420);
    let treeSalt = 10000;

    // A1. Immediate forest belts & roadside hedgerows along 10m..72m
    for (let d = -60; d <= totalDistM + 60 && treeCount < MAX_TOTAL_TREES; d += closeForestStepM) {
      for (const side of [-1, 1]) {
        for (let k = 0; k < 4 && treeCount < MAX_TOTAL_TREES; k++) {
          treeSalt++;
          const jitterD = d + (seededRand(seed, treeSalt * 7 + 1) - 0.5) * closeForestStepM;
          const latM = side * (10.5 + k * 15.0 + seededRand(seed, treeSalt * 7 + 2) * 12.0);
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;

          const inForest = osmData.isForestAt(wx, wz);
          const inTown = osmData.isTownAt(wx, wz);
          if (inTown && seededRand(seed, treeSalt * 7 + 3) < 0.72) continue;

          if (inForest) {
            tryPlaceTree(wx, wz, jitterD, treeSalt);
          } else if (k === 0 && Math.abs(latM) <= 25.0) {
            // Rural roadside hedgerows & solitary shade trees (sparser in arid biomes)
            const hedgeChance = spec.isArid ? 0.16 : 0.42;
            if (seededRand(seed, treeSalt * 7 + 4) < hedgeChance) {
              tryPlaceTree(wx, wz, jitterD, treeSalt);
            }
          }
        }
      }
    }

    // A2. Deeper forest backdrop carpet across 75m..380m off the road
    for (let d = 0; d <= totalDistM && treeCount < MAX_TOTAL_TREES; d += deepForestStepM) {
      for (const side of [-1, 1]) {
        for (let latBase = 82; latBase <= 365 && treeCount < MAX_TOTAL_TREES; latBase += 52) {
          treeSalt++;
          const jitterD = d + (seededRand(seed, treeSalt * 11 + 1) - 0.5) * deepForestStepM;
          const latM = side * (latBase + (seededRand(seed, treeSalt * 11 + 2) - 0.5) * 40);
          spline.sampleRoadFrame(jitterD, latM, frame);
          const wx = frame.position.x;
          const wz = frame.position.z;
          if (osmData.isForestAt(wx, wz)) {
            tryPlaceTree(wx, wz, jitterD, treeSalt);
          }
        }
      }
    }

    // =========================================================================
    // Band C: Roadside Furniture, Race Barriers & Cheering Spectators
    // =========================================================================
    const whiteColor = new THREE.Color(0xffffff);
    const propStepM = clamp(totalDistM / 550, 18, 95);

    const addRoadsideProp = (
      slotKey: string,
      px: number,
      pz: number,
      yawRad: number,
      scaleVal: number,
      distM: number,
      minClearM: number,
      color: THREE.Color
    ): boolean => {
      const roadHit = spline.queryNearestRoad(px, pz);
      if (roadHit && roadHit.distToCenterM < minClearM) return false;
      if (terrain.sampleTerrainCover(px, pz) === 'water') return false;

      const groundY = sampleVisibleGroundY(px, pz, terrain, roadHit);
      if (!Number.isFinite(groundY)) return false;

      tmpPos.set(px, groundY, pz);
      tmpQuat.setFromAxisAngle(UP_Y, yawRad);
      tmpScale.set(scaleVal, scaleVal, scaleVal);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);

      const segIdx = Math.max(
        0,
        Math.floor((roadHit ? roadHit.distAlongCourseM : distM) / SEGMENT_LENGTH_M)
      );
      pushPlacement(segMap, segIdx, slotKey, tmpMat, color, px, pz);
      return true;
    };

    // Compute Finish, Start, and Banner barrier chutes
    const banners = resolveRouteBanners(course);
    const barrierChutes: Array<{ startM: number; endM: number }> = [
      { startM: -40, endM: 140 },
      { startM: Math.max(0, totalDistM - 1200), endM: totalDistM + 60 },
    ];
    for (let i = 0; i < banners.length; i++) {
      const bm = banners[i].distanceKm * 1000;
      barrierChutes.push({ startM: bm - 65, endM: bm + 35 });
    }

    const isInBarrierChute = (d: number): boolean => {
      for (let i = 0; i < barrierChutes.length; i++) {
        if (d >= barrierChutes[i].startM && d <= barrierChutes[i].endM) return true;
      }
      return false;
    };

    // C1. Repeating rural fences / stone walls / town streetlights / utility poles / bushes
    let poleCounter = 0;
    for (let d = -20; d <= totalDistM + 20 && roadsideCount < MAX_TOTAL_ROADSIDE_PROPS; d += propStepM) {
      spline.sampleRoadFrame(d, 0, frame);
      const forwardYaw = Math.atan2(frame.tangent.x, frame.tangent.z);
      const inChute = isInBarrierChute(d);
      const inTown = osmData.isTownAt(frame.position.x, frame.position.z);

      if (!inChute) {
        if (inTown) {
          // Streetlights along both shoulders in town zones
          const side = poleCounter % 2 === 0 ? 1 : -1;
          const sx = frame.position.x + frame.right.x * (side * 5.65);
          const sz = frame.position.z + frame.right.z * (side * 5.65);
          const lampYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
          if (
            addRoadsideProp(
              'prop:streetLight',
              sx,
              sz,
              lampYaw,
              1.0,
              d,
              MIN_CLEAR_TARMAC_M,
              whiteColor
            )
          ) {
            roadsideCount++;
          }
        } else {
          // Rural repeating fence / stone wall / marker posts + occasional utility pole
          for (const side of [-1, 1]) {
            if (seededRand(seed, Math.round(d * 3) + side * 7) < 0.42) continue;
            const lat = side * (6.1 + seededRand(seed, Math.round(d * 5) + side) * 0.7);
            const fx = frame.position.x + frame.right.x * lat;
            const fz = frame.position.z + frame.right.z * lat;
            if (
              addRoadsideProp(
                `rural:${spec.ruralProp}`,
                fx,
                fz,
                forwardYaw,
                1.0,
                d,
                MIN_CLEAR_TARMAC_M,
                whiteColor
              )
            ) {
              roadsideCount++;
            }
          }

          if (poleCounter % 3 === 0) {
            const px = frame.position.x + frame.right.x * 7.6;
            const pz = frame.position.z + frame.right.z * 7.6;
            if (
              addRoadsideProp(
                'prop:pole',
                px,
                pz,
                forwardYaw,
                1.0,
                d,
                MIN_CLEAR_TARMAC_M,
                whiteColor
              )
            ) {
              roadsideCount++;
            }
          }
        }
      }

      // Low-poly roadside boulders / bushes along embankments (6.5m..13m)
      if (seededRand(seed, poleCounter * 29 + 3) < 0.48 && roadsideCount < MAX_TOTAL_ROADSIDE_PROPS) {
        const bSide = seededRand(seed, poleCounter * 29 + 4) < 0.5 ? -1 : 1;
        const bLat = bSide * (6.6 + seededRand(seed, poleCounter * 29 + 5) * 6.0);
        const bx = frame.position.x + frame.right.x * bLat;
        const bz = frame.position.z + frame.right.z * bLat;
        const bScale = 0.75 + seededRand(seed, poleCounter * 29 + 6) * 0.75;
        const bYaw = seededRand(seed, poleCounter * 29 + 7) * Math.PI * 2;
        if (
          addRoadsideProp(
            spec.isArid ? 'prop:bushArid' : 'prop:bush',
            bx,
            bz,
            bYaw,
            bScale,
            d,
            MIN_CLEAR_TARMAC_M,
            whiteColor
          )
        ) {
          roadsideCount++;
        }
      }

      poleCounter++;
    }

    // C2. Sponsor Race Barriers + Packed Crowd Rows along Finish / Start / KOM / Sprint Chutes
    let chuteItemIdx = 0;
    for (let c = 0; c < barrierChutes.length; c++) {
      const chute = barrierChutes[c];
      const len = chute.endM - chute.startM;
      const barrierStep = len > 400 ? 2.6 : 2.4;

      for (let d = chute.startM; d <= chute.endM; d += barrierStep) {
        spline.sampleRoadFrame(d, 0, frame);
        const forwardYaw = Math.atan2(frame.tangent.x, frame.tangent.z);

        for (const side of [-1, 1]) {
          chuteItemIdx++;
          // Barrier right along shoulder margin (4.4m)
          if (roadsideCount < MAX_TOTAL_ROADSIDE_PROPS) {
            const bx = frame.position.x + frame.right.x * (side * 4.4);
            const bz = frame.position.z + frame.right.z * (side * 4.4);
            tmpColor.setHex(BARRIER_COLORS[chuteItemIdx % BARRIER_COLORS.length]);
            if (
              addRoadsideProp(
                'prop:barrier',
                bx,
                bz,
                forwardYaw,
                1.0,
                d,
                MIN_CLEAR_BARRIER_M,
                tmpColor
              )
            ) {
              roadsideCount++;
            }
          }

          // Front & second row cheering spectators strictly >= 5.2m off centerline
          if (spectatorCount < MAX_TOTAL_SPECTATORS) {
            const specLat1 = side * (5.35 + seededRand(seed, chuteItemIdx * 11 + 1) * 0.35);
            const sx1 = frame.position.x + frame.right.x * specLat1;
            const sz1 = frame.position.z + frame.right.z * specLat1;
            const faceRoadYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
            const shirt1 = SPECTATOR_SHIRT_COLORS[Math.floor(seededRand(seed, chuteItemIdx * 11 + 2) * SPECTATOR_SHIRT_COLORS.length)];
            tmpColor.setHex(shirt1);
            const sScale1 = 0.94 + seededRand(seed, chuteItemIdx * 11 + 3) * 0.14;
            if (
              addRoadsideProp(
                'prop:spectator',
                sx1,
                sz1,
                faceRoadYaw + (seededRand(seed, chuteItemIdx * 11 + 4) - 0.5) * 0.3,
                sScale1,
                d,
                MIN_CLEAR_TARMAC_M,
                tmpColor
              )
            ) {
              spectatorCount++;
            }
          }

          // Second row behind main finish/banner crowds
          if (
            spectatorCount < MAX_TOTAL_SPECTATORS &&
            (d > totalDistM - 450 || len <= 120) &&
            seededRand(seed, chuteItemIdx * 11 + 5) < 0.72
          ) {
            const specLat2 = side * (6.35 + seededRand(seed, chuteItemIdx * 11 + 6) * 0.55);
            const sx2 = frame.position.x + frame.right.x * specLat2;
            const sz2 = frame.position.z + frame.right.z * specLat2;
            const faceRoadYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
            const shirt2 = SPECTATOR_SHIRT_COLORS[Math.floor(seededRand(seed, chuteItemIdx * 11 + 7) * SPECTATOR_SHIRT_COLORS.length)];
            tmpColor.setHex(shirt2);
            const sScale2 = 0.94 + seededRand(seed, chuteItemIdx * 11 + 8) * 0.14;
            if (
              addRoadsideProp(
                'prop:spectator',
                sx2,
                sz2,
                faceRoadYaw + (seededRand(seed, chuteItemIdx * 11 + 9) - 0.5) * 0.4,
                sScale2,
                d,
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

    // C3. Climb-fan hotspots (grade > 5%) and town cheering pockets
    const climbStepM = clamp(totalDistM / 360, 14, 120);
    let pocketIdx = 0;
    for (let d = 160; d < totalDistM - 1250 && spectatorCount < MAX_TOTAL_SPECTATORS; d += climbStepM) {
      if (isInBarrierChute(d)) continue;
      spline.sampleRoadFrame(d, 0, frame);
      const sector = getSectorAtDistance(d, course);
      const isSteep = frame.grade > 0.05 || sector.avgGradient > 0.055;
      const inTown = osmData.isTownAt(frame.position.x, frame.position.z);

      if (!isSteep && !inTown) continue;
      const spawnProb = isSteep ? 0.58 : 0.28;
      if (seededRand(seed, ++pocketIdx * 31 + 1) > spawnProb) continue;

      const clusterCount = isSteep ? 3 : 2;
      for (let k = 0; k < clusterCount && spectatorCount < MAX_TOTAL_SPECTATORS; k++) {
        const sd = d + (k - 1) * 1.9 + (seededRand(seed, pocketIdx * 31 + k + 2) - 0.5) * 0.6;
        spline.sampleRoadFrame(sd, 0, frame);
        const side = seededRand(seed, pocketIdx * 31 + k + 6) < 0.5 ? -1 : 1;
        const lat = side * (5.3 + seededRand(seed, pocketIdx * 31 + k + 10) * 1.1);
        const sx = frame.position.x + frame.right.x * lat;
        const sz = frame.position.z + frame.right.z * lat;
        const faceYaw = Math.atan2(-side * frame.right.x, -side * frame.right.z);
        const shirt = SPECTATOR_SHIRT_COLORS[Math.floor(seededRand(seed, pocketIdx * 31 + k + 14) * SPECTATOR_SHIRT_COLORS.length)];
        tmpColor.setHex(shirt);
        if (
          addRoadsideProp(
            'prop:spectator',
            sx,
            sz,
            faceYaw,
            0.96 + seededRand(seed, pocketIdx * 31 + k + 18) * 0.12,
            sd,
            MIN_CLEAR_TARMAC_M,
            tmpColor
          )
        ) {
          spectatorCount++;
        }
      }
    }

    // =========================================================================
    // Emit Segment-Chunked THREE.InstancedMeshes for Automatic Frustum Culling
    // =========================================================================
    const buildMat = new THREE.Matrix4();
    const buildColor = new THREE.Color();

    const materialForSlot = (slotKey: string): THREE.Material => {
      if (slotKey.startsWith('tree:')) return this.sharedMats.get('tree')!;
      if (slotKey.endsWith(':wall')) return this.sharedMats.get('buildingWall')!;
      if (slotKey.endsWith(':roof')) return this.sharedMats.get('buildingRoof')!;
      if (slotKey === 'prop:barrier') return this.sharedMats.get('barrier')!;
      if (slotKey === 'prop:spectator') return this.sharedMats.get('spectator')!;
      return this.sharedMats.get('prop')!;
    };

    const sortedSegKeys = Array.from(segMap.keys()).sort((a, b) => a - b);
    for (let s = 0; s < sortedSegKeys.length; s++) {
      const segIdx = sortedSegKeys[s];
      const segData = segMap.get(segIdx)!;
      const group = new THREE.Group();
      group.name = `scenery-seg-${segIdx}`;

      segData.buckets.forEach((bucket, slotKey) => {
        const count = bucket.matrices.length / 16;
        if (count === 0) return;
        const geom = this.sharedGeoms.get(slotKey);
        if (!geom) return;
        const mat = materialForSlot(slotKey);
        const mesh = new THREE.InstancedMesh(geom, mat, count);
        mesh.name = `scenery-${segIdx}-${slotKey}`;

        const usesInstanceColor =
          slotKey.startsWith('tree:') ||
          slotKey.endsWith(':wall') ||
          slotKey.endsWith(':roof') ||
          slotKey === 'prop:barrier' ||
          slotKey === 'prop:spectator';

        for (let i = 0; i < count; i++) {
          const mOff = i * 16;
          buildMat.fromArray(bucket.matrices, mOff);
          mesh.setMatrixAt(i, buildMat);
          if (usesInstanceColor) {
            const cOff = i * 3;
            buildColor.setRGB(bucket.colors[cOff], bucket.colors[cOff + 1], bucket.colors[cOff + 2]);
            mesh.setColorAt(i, buildColor);
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
      });

      const cx = (segData.minX + segData.maxX) * 0.5;
      const cz = (segData.minZ + segData.maxZ) * 0.5;
      const halfDiag = Math.hypot((segData.maxX - segData.minX) * 0.5, (segData.maxZ - segData.minZ) * 0.5);
      const effRadius = SEGMENT_CULL_RADIUS_M + halfDiag;

      this.root.add(group);
      this.segments.push({
        group,
        centerX: cx,
        centerZ: cz,
        cullRadiusSq: effRadius * effRadius,
      });
    }

    return {
      source: osmData.source,
      tilesLoaded: osmData.tilesLoaded,
      trees: treeCount,
      buildings: buildingCount,
      roadsideProps: roadsideCount,
      spectators: spectatorCount,
    };
  }

  public setStylePreset(preset: Render3DStylePreset, maxAnisotropy?: number): void {
    this.stylePreset = preset;
    if (typeof maxAnisotropy === 'number' && Number.isFinite(maxAnisotropy)) {
      this.maxAnisotropy = Math.max(1, maxAnisotropy);
    }
    this.applyMaterialStylePreset();
  }

  /**
   * Zero-GC distance-visibility culling of 2km scenery segments and GPU spectator cheer clock update.
   */
  public update(cameraPos: THREE.Vector3, raceTime: number, _dt: number): void {
    if (this.disposed) return;
    this.spectatorTimeUniform.value = Number.isFinite(raceTime) ? raceTime : 0;

    const camX = cameraPos.x;
    const camZ = cameraPos.z;
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      const dx = seg.centerX - camX;
      const dz = seg.centerZ - camZ;
      seg.group.visible = dx * dx + dz * dz <= seg.cullRadiusSq;
    }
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

  private clearSegments(): void {
    for (let i = 0; i < this.segments.length; i++) {
      const seg = this.segments[i];
      for (let c = 0; c < seg.group.children.length; c++) {
        const child = seg.group.children[c];
        if (child instanceof THREE.InstancedMesh) {
          child.dispose();
        }
      }
      this.root.remove(seg.group);
    }
    this.segments = [];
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
