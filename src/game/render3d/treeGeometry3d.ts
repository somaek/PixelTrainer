/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { SceneryBiomeId } from '../types.ts';
import type { FoliageTextureFamily } from './foliageTextures3d.ts';
import {
  PORTABLE_BAYER4_GLSL,
  type DistanceFadeUniforms,
  type TreeLodCrossFadeUniforms,
} from './distanceFadeShader.ts';

export type ConiferVariantIndex = 0 | 1 | 2;

/**
 * Exposed tuning constants for the stylized opaque stacked scalloped 3D conifers:
 * silhouette tiers, drooping lobe scalloping, conical normal blending, wrap lighting,
 * alpine foliage palette, distance-gated wind sway, and horizon pop-in scale fade.
 */
export const CONIFER_STYLE_TUNING = {
  /** Number of distinct stylized conifer silhouette variants (tall spruce, classic pine, mountain fir). */
  variantCount: 3 as const,
  /** Stacked bough-tier counts per variant (tall slender spruce: 6, classic pine: 5, mountain fir: 4). */
  tierCounts: [6, 5, 4] as readonly [number, number, number],
  /** Alternating scalloped lobes per tier rim (7-9 lobes: drooping outer tips + tucked-in notches). */
  scallopLobes: [7, 8, 9] as readonly [number, number, number],
  /** Radial indent fraction for tucked-in notches relative to outer drooping branch tips. */
  scallopDepth: 0.30,
  /** Downward droop of outer branch tips relative to tier vertical span. */
  droopAmount: 0.24,
  /** Vertical overlap fraction of each upper tier over the tier beneath it (35-40%). */
  tierOverlap: 0.38,
  /** Blend factor of outward-upward conical normals vs crisp facet normals (70% conical / 30% facet). */
  conicalNormalBlend: 0.70,
  /** Wrap diffuse lighting factor: max(0.0, (NdotL + wrap) / (1.0 + wrap)). */
  wrapLightingFactor: 0.35,
  /** Cool alpine forest-green / pine-teal shadow irradiance floor so backlit trees never turn black. */
  coolShadowFloor: [0.075, 0.145, 0.125] as readonly [number, number, number],
  /** Subtle warm sun-through-needles rim lift strength on sun-facing silhouette edges. */
  sunRimStrength: 0.18,
  /** Alpine conifer foliage tint palette applied only to foliage vertices (`aFoliageMask = 1`). */
  foliagePaletteHexes: ['#23422b', '#25453d', '#2f502c', '#385230'] as readonly string[],
  /** Per-instance brightness jitter (±10%). */
  brightnessJitter: 0.10,
  /** Distance (m) from camera beyond which conifer vertex wind sway smoothly reaches 0.0. */
  swayCutoffDistM: 50.0,
  /** Distance (m) from camera where conifer wind sway begins ramping down toward cutoff. */
  swayFadeStartDistM: 32.0,
  /** Vertex scale-to-zero pop-in fade span (m) across the final stretch before the draw horizon. */
  popInFadeSpanM: 45.0,
} as const;

export type TreeArchetypeId =
  | 'broadleaf'
  | 'cypress'
  | 'umbrellaPine'
  | 'conifer'
  | 'aspen'
  | 'juniper'
  | 'eucalyptus';

export type LegacyTreeVariantId =
  | 'pine'
  | 'snowPine'
  | 'deciduous'
  | 'cypress'
  | 'umbrella'
  | 'aridTree'
  | 'aspen'
  | 'eucalyptus';

export type MidgroundTreeSilhouetteStyle = 'conifer' | 'eucalyptus' | 'broadleaf';

export interface PairedTreeGeometry {
  trunkGeo: THREE.BufferGeometry;
  foliageGeo: THREE.BufferGeometry;
}

export interface BranchSpec {
  /** Fractional height along trunk (0..1) where the limb forks */
  startFrac: number;
  /** Length of the limb in meters */
  length: number;
  /** Radius at fork attachment */
  radiusBottom: number;
  /** Radius at branch tip */
  radiusTop: number;
  /** Azimuth angle around trunk in radians */
  yawRad: number;
  /** Outward tilt angle from vertical (+Y) in radians */
  tiltRad: number;
}

/**
 * Curated desaturated natural foliage palettes designed to harmonize with
 * Esri World Imagery satellite terrain tiles across every course biome.
 */
export const BIOME_SATELLITE_TREE_PALETTES: Record<SceneryBiomeId, readonly number[]> = {
  tuscany: [0x6f7b4c, 0x4c623d, 0x364933, 0x7e8759, 0x8c874c],
  mediterranean: [0x6f7b4c, 0x4c623d, 0x364933, 0x7e8759, 0x8c874c],
  alpine: [0x344c41, 0x3e5842, 0x4c6343, 0x5e7163],
  nordic: [0x344c41, 0x3e5842, 0x4c6343, 0x5e7163],
  'french-countryside': [0x4d683b, 0x667d44, 0x3a5235, 0x7a8245],
  'northern-classics': [0x4d683b, 0x667d44, 0x3a5235, 0x7a8245],
  city: [0x4d683b, 0x667d44, 0x3a5235, 0x7a8245],
  'east-asia': [0x3a5640, 0x4b6446, 0x6d804c],
  arid: [0x66724c, 0x767a50, 0x5b6745, 0x808560],
  desert: [0x66724c, 0x767a50, 0x5b6745, 0x808560],
};

const DEG_TO_RAD = Math.PI / 180;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

// Pre-allocated module scratch objects for zero-GC matrix & color composition
const _scratchPos = new THREE.Vector3();
const _scratchScale = new THREE.Vector3();
const _scratchYawQuat = new THREE.Quaternion();
const _scratchLeanQuat = new THREE.Quaternion();
const _scratchLeanAxis = new THREE.Vector3();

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

function hashVertex3D(qx: number, qy: number, qz: number, seed: number): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  h = Math.imul(h ^ (qx & 0xffff), 0x01000193) >>> 0;
  h = Math.imul(h ^ (qy & 0xffff), 0x01000193) >>> 0;
  h = Math.imul(h ^ (qz & 0xffff), 0x01000193) >>> 0;
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * Sunlit yellow-green, olive-gold, and warm spring/autumn quaking aspen palette
 * for Western North American montane routes (1,600m-3,400m).
 */
export const WESTERN_NA_ASPEN_PALETTE: readonly number[] = [
  0x8fa347,
  0xa4b342,
  0x788e3e,
  0xbaa944,
  0x99ab4b,
];

/**
 * Rich Engelmann spruce, subalpine fir, and lodgepole pine conifer palette
 * for Western North American montane routes.
 */
export const WESTERN_NA_CONIFER_PALETTE: readonly number[] = [
  0x334d3e,
  0x3d5942,
  0x486243,
  0x2c4437,
];

/**
 * Richer watered green palette for irrigated yard, residential, and town-park shade trees
 * inside arid and semi-arid climates.
 */
export const IRRIGATED_YARD_TREE_PALETTE: readonly number[] = [
  0x4c703c,
  0x5c8044,
  0x3e6134,
  0x67884a,
];

/**
 * Authentic Australian Eucalyptus / Gum foliage palette: dusty silver-sage green,
 * sunlit olive-gum, and warm grey-green Adelaide Hills bushland tones.
 */
export const AUSTRALIA_EUCALYPTUS_PALETTE: readonly number[] = [
  0x738c58,
  0x627c50,
  0x819662,
  0x56704b,
  0x8a9a68,
];

/**
 * Brighter fresh olive-green native creekside bush & wattle shrub palette for Australian gullies.
 */
export const AUSTRALIA_CREEKSIDE_BUSH_PALETTE: readonly number[] = [
  0x6f9646,
  0x5d853d,
  0x7fa24e,
  0x889e4e,
  0x517838,
];

const AUSTRALIA_TEXT_REGEX =
  /\b(australia|australian|adelaide|south australia|tour down under|cudlee creek|uraidla|willunga|mount lofty|mt lofty|barossa|lobethal|stirling|victor harbor|mclaren vale|tanunda|gumeracha|fox creek|woodside|hahndorf|corkscrew|norton summit|paracombe|melbourne|sydney|tasmania|canberra|perth|brisbane|geelong|wollongong)\b/i;

/**
 * Returns true when coordinates lie inside Western North America / Rockies / Sierra
 * (`lon >= -126 && lon <= -100 && lat >= 31 && lat <= 50`).
 */
export function isWesternNorthAmerica(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lon >= -126 &&
    lon <= -100 &&
    lat >= 31 &&
    lat <= 50
  );
}

/**
 * Returns true when coordinates or course metadata identify an Australian course
 * (e.g., Adelaide Hills / Tour Down Under / South Australia).
 */
export function isAustraliaRegion(
  lat?: number,
  lon?: number,
  courseNameOrId?: string,
  country?: string
): boolean {
  if (country && /^(au|aus|australia)$/i.test(country.trim())) {
    return true;
  }
  if (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -44.5 &&
    lat <= -10.0 &&
    lon >= 112.0 &&
    lon <= 155.0
  ) {
    return true;
  }
  if (courseNameOrId && AUSTRALIA_TEXT_REGEX.test(courseNameOrId)) {
    return true;
  }
  return false;
}

/**
 * Geographic & latitude-aware alpine treeline (meters ASL):
 * - Western North America / Rockies / Sierra (`lon -126..-100, lat 31..50`): 3,450m
 *   (tapers slightly lower north of 44°N).
 * - European Alps / Pyrenees / Dolomites (`lon -10..25, lat 41..49`): 2,250m.
 * - Nordic / Scandinavia / Scotland (`lat > 54, lon -15..35`): 1,050m.
 * - Andes / Equatorial & Subtropical Highlands (`|lat| < 28`): 3,950m.
 * - Fallback for other regions: `clamp(4100 - |lat| * 44, 1000, 3800)`.
 */
export function computeGeographicTreelineM(lat: number, lon: number): number {
  const safeLat = Number.isFinite(lat) ? lat : 45;
  const safeLon = Number.isFinite(lon) ? lon : 0;

  if (isWesternNorthAmerica(safeLat, safeLon)) {
    const northTaper = safeLat > 44 ? (safeLat - 44) * 115 : 0;
    return Math.round(3450 - northTaper);
  }
  if (safeLon >= -10 && safeLon <= 25 && safeLat >= 41 && safeLat <= 49) {
    return 2250;
  }
  if (safeLat > 54 && safeLon >= -15 && safeLon <= 35) {
    return 1050;
  }
  if (Math.abs(safeLat) < 28) {
    return 3950;
  }
  return Math.max(1000, Math.min(3800, Math.round(4100 - Math.abs(safeLat) * 44)));
}

/**
 * Gradual subalpine treeline taper across `[treelineM - 350m, treelineM + 100m]`.
 * Smoothly tapers tree density to 0 and height down to hardy low krummholz pines (`0.34x`)
 * near the top so high mountain passes transition naturally into alpine tundra.
 */
export function computeSubalpineTreelineTaper(
  absElevM: number,
  treelineM: number
): { densityScale: number; heightScale: number; isKrummholzZone: boolean } {
  const startTaperM = treelineM - 350;
  const endTaperM = treelineM + 100;
  if (absElevM <= startTaperM) {
    return { densityScale: 1.0, heightScale: 1.0, isKrummholzZone: false };
  }
  if (absElevM >= endTaperM) {
    return { densityScale: 0.0, heightScale: 0.34, isKrummholzZone: true };
  }
  const u = clamp((absElevM - startTaperM) / (endTaperM - startTaperM), 0, 1);
  const s = u * u * (3 - 2 * u);
  return {
    densityScale: Math.max(0, 1.0 - s),
    heightScale: 1.0 - s * 0.66,
    isKrummholzZone: absElevM >= treelineM - 130,
  };
}

/**
 * Maps legacy tree variant IDs onto the canonical organic tree archetypes.
 */
export function mapVariantToArchetype(
  variant: LegacyTreeVariantId | TreeArchetypeId
): TreeArchetypeId {
  switch (variant) {
    case 'eucalyptus':
      return 'eucalyptus';
    case 'aspen':
      return 'aspen';
    case 'broadleaf':
    case 'deciduous':
      return 'broadleaf';
    case 'cypress':
      return 'cypress';
    case 'umbrellaPine':
    case 'umbrella':
      return 'umbrellaPine';
    case 'juniper':
    case 'aridTree':
      return 'juniper';
    case 'conifer':
    case 'pine':
    case 'snowPine':
    default:
      return 'conifer';
  }
}

/**
 * Returns the procedural alpha-cutout botanical leaf texture family matching a tree archetype.
 */
export function getFoliageTextureFamilyForTree(
  variantOrArchetype: LegacyTreeVariantId | TreeArchetypeId
): FoliageTextureFamily {
  const archetype = mapVariantToArchetype(variantOrArchetype);
  switch (archetype) {
    case 'eucalyptus':
      return 'eucalyptus';
    case 'conifer':
      return 'conifer';
    case 'umbrellaPine':
    case 'cypress':
    case 'juniper':
      return 'mediterranean';
    case 'broadleaf':
    case 'aspen':
    default:
      return 'broadleaf';
  }
}

/**
 * Merges an array of non-indexed BufferGeometries (preserving existing `color` attributes if present).
 * Disposes the input part geometries after copying.
 */
function mergeNonIndexedGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const expanded: Array<{
    pos: Float32Array;
    norm: Float32Array;
    col: Float32Array;
  }> = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    const src = raw.index ? raw.toNonIndexed() : raw;
    src.computeVertexNormals();

    const posAttr = src.getAttribute('position');
    const normAttr = src.getAttribute('normal');
    const colAttr = src.getAttribute('color');
    const count = posAttr.count;

    const pos = new Float32Array(count * 3);
    const norm = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);

    for (let v = 0; v < count; v++) {
      const k = v * 3;
      pos[k] = posAttr.getX(v);
      pos[k + 1] = posAttr.getY(v);
      pos[k + 2] = posAttr.getZ(v);

      norm[k] = normAttr.getX(v);
      norm[k + 1] = normAttr.getY(v);
      norm[k + 2] = normAttr.getZ(v);

      if (colAttr) {
        col[k] = colAttr.getX(v);
        col[k + 1] = colAttr.getY(v);
        col[k + 2] = colAttr.getZ(v);
      } else {
        col[k] = 1.0;
        col[k + 1] = 1.0;
        col[k + 2] = 1.0;
      }
    }

    expanded.push({ pos, norm, col });
    totalVerts += count;

    if (src !== raw) src.dispose();
    raw.dispose();
  }

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (let i = 0; i < expanded.length; i++) {
    outPos.set(expanded[i].pos, offset);
    outNorm.set(expanded[i].norm, offset);
    outCol.set(expanded[i].col, offset);
    offset += expanded[i].pos.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds a tapered 6-sided organic trunk with a wider flared root skirt extending -1.4m
 * below y = 0 (so hillside trees never float), slight natural curve, 2-3 angled upper
 * fork branches, and baked vertex-color bark shading (darker soil AO at the root base,
 * slightly warmer weathered bark higher up).
 */
export function buildOrganicTrunk(
  height: number,
  baseRadius: number,
  topRadius: number,
  bendX: number,
  bendZ: number,
  branchSpecs: readonly BranchSpec[],
  barkBaseHex = 0x573f2c,
  barkTopHex = 0x73563d
): THREE.BufferGeometry {
  const radialSides = 5;
  const ringHeights: number[] = [
    -1.4,
    -0.36,
    0.0,
    height * 0.34,
    height * 0.68,
    height,
  ];
  const ringRadii: number[] = [
    baseRadius * 1.62, // Wide flared root skirt at -1.4m
    baseRadius * 1.24,
    baseRadius,
    baseRadius + (topRadius - baseRadius) * 0.36,
    baseRadius + (topRadius - baseRadius) * 0.72,
    topRadius,
  ];

  const trunkCenterAtY = (y: number): { cx: number; cz: number } => {
    if (y <= 0) {
      return { cx: 0, cz: 0 };
    }
    const t = clamp(y / Math.max(0.1, height), 0, 1);
    // Smooth quadratic S-lean
    const curve = t * t * (1.35 - 0.35 * t);
    return {
      cx: bendX * curve,
      cz: bendZ * curve,
    };
  };

  const ringPoints: Array<Array<{ x: number; y: number; z: number }>> = [];
  for (let r = 0; r < ringHeights.length; r++) {
    const ry = ringHeights[r];
    const rad = ringRadii[r];
    const { cx, cz } = trunkCenterAtY(ry);
    const twist = r * 0.12;
    const ring: Array<{ x: number; y: number; z: number }> = [];
    for (let s = 0; s < radialSides; s++) {
      const ang = (s / radialSides) * Math.PI * 2 + twist;
      // Slight fluted root buttress modulation near base
      const flute = r <= 2 ? 1.0 + ((s % 2 === 0 ? 1 : -1) * 0.08) : 1.0;
      ring.push({
        x: cx + Math.cos(ang) * rad * flute,
        y: ry,
        z: cz + Math.sin(ang) * rad * flute,
      });
    }
    ringPoints.push(ring);
  }

  const tris: number[] = [];
  const pushTri = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    c: { x: number; y: number; z: number }
  ) => {
    tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };

  for (let r = 0; r < ringPoints.length - 1; r++) {
    const lower = ringPoints[r];
    const upper = ringPoints[r + 1];
    for (let s = 0; s < radialSides; s++) {
      const sNext = (s + 1) % radialSides;
      pushTri(lower[s], lower[sNext], upper[sNext]);
      pushTri(lower[s], upper[sNext], upper[s]);
    }
  }

  // Cap top of main trunk
  const topRing = ringPoints[ringPoints.length - 1];
  const topCenter = trunkCenterAtY(height);
  const topCapPt = { x: topCenter.cx, y: height + 0.06, z: topCenter.cz };
  for (let s = 0; s < radialSides; s++) {
    const sNext = (s + 1) % radialSides;
    pushTri(topRing[s], topRing[sNext], topCapPt);
  }

  // Add 2-4 angled upper fork limbs (4-sided single-segment tapered limbs for low vertex cost)
  const branchSides = 4;
  for (let b = 0; b < branchSpecs.length; b++) {
    const spec = branchSpecs[b];
    const startY = clamp(spec.startFrac, 0.15, 0.96) * height;
    const { cx: sx, cz: sz } = trunkCenterAtY(startY);

    const dirX = Math.sin(spec.tiltRad) * Math.cos(spec.yawRad);
    const dirY = Math.cos(spec.tiltRad);
    const dirZ = Math.sin(spec.tiltRad) * Math.sin(spec.yawRad);

    // Orthonormal basis perpendicular to branch axis
    const upRef = Math.abs(dirY) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const axis = new THREE.Vector3(dirX, dirY, dirZ).normalize();
    const tangentU = new THREE.Vector3().crossVectors(upRef, axis).normalize();
    const tangentV = new THREE.Vector3().crossVectors(axis, tangentU).normalize();

    const segs = 1;
    const bRings: Array<Array<{ x: number; y: number; z: number }>> = [];
    for (let k = 0; k <= segs; k++) {
      const frac = k / segs;
      const dist = frac * spec.length;
      const rad = spec.radiusBottom + (spec.radiusTop - spec.radiusBottom) * frac;
      // Slight upward curve toward branch tip
      const liftY = frac * frac * 0.14 * spec.length;
      const px = sx + axis.x * dist;
      const py = startY + axis.y * dist + liftY;
      const pz = sz + axis.z * dist;

      const ring: Array<{ x: number; y: number; z: number }> = [];
      for (let s = 0; s < branchSides; s++) {
        const ang = (s / branchSides) * Math.PI * 2;
        const ca = Math.cos(ang) * rad;
        const sa = Math.sin(ang) * rad;
        ring.push({
          x: px + tangentU.x * ca + tangentV.x * sa,
          y: py + tangentU.y * ca + tangentV.y * sa,
          z: pz + tangentU.z * ca + tangentV.z * sa,
        });
      }
      bRings.push(ring);
    }

    for (let k = 0; k < segs; k++) {
      const r0 = bRings[k];
      const r1 = bRings[k + 1];
      for (let s = 0; s < branchSides; s++) {
        const sNext = (s + 1) % branchSides;
        pushTri(r0[s], r0[sNext], r1[sNext]);
        pushTri(r0[s], r1[sNext], r1[s]);
      }
    }
  }

  const posArray = new Float32Array(tris);
  const vertCount = posArray.length / 3;
  const colArray = new Float32Array(vertCount * 3);

  const baseCol = new THREE.Color(barkBaseHex);
  const topCol = new THREE.Color(barkTopHex);
  const maxY = Math.max(height + 1.0, 2.5);

  for (let f = 0; f < vertCount; f += 3) {
    // Deterministic per-face bark micro-variation (±3.5%)
    const faceJitter = 1.0 + (seededRand(f + 17, Math.round(height * 100)) - 0.5) * 0.07;

    for (let v = 0; v < 3; v++) {
      const idx = (f + v) * 3;
      const y = posArray[idx + 1];

      // Root AO: darker earthy soil shadow below y = 0.45m, warming up along upper trunk
      const rootAo =
        y < 0.0
          ? clamp(0.46 + ((y + 1.4) / 1.4) * 0.22, 0.44, 0.68)
          : y < 0.65
            ? 0.68 + (y / 0.65) * 0.24
            : 0.92 + clamp((y - 0.65) / maxY, 0, 1) * 0.14;

      const tBark = clamp((y + 0.4) / (maxY + 0.4), 0, 1);
      const r = (baseCol.r + (topCol.r - baseCol.r) * tBark) * rootAo * faceJitter;
      const g = (baseCol.g + (topCol.g - baseCol.g) * tBark) * rootAo * faceJitter;
      const b = (baseCol.b + (topCol.b - baseCol.b) * tBark) * rootAo * faceJitter;

      colArray[idx] = clamp(r, 0, 1);
      colArray[idx + 1] = clamp(g, 0, 1);
      colArray[idx + 2] = clamp(b, 0, 1);
    }
  }

  const trunkGeo = new THREE.BufferGeometry();
  trunkGeo.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
  trunkGeo.setAttribute('color', new THREE.BufferAttribute(colArray, 3));
  trunkGeo.computeVertexNormals();
  trunkGeo.computeBoundingBox();
  trunkGeo.computeBoundingSphere();
  return trunkGeo;
}

/**
 * Starts from `IcosahedronGeometry(1, 1)` (faceted low-poly organic look—never a smooth sphere
 * or crude 6-sided box), deterministically jitters vertices along their normals so facets break
 * up cleanly while remaining watertight, and flattens/irregularizes the silhouette.
 */
export function buildPerturbedLobe(
  radiusX: number,
  radiusY: number,
  radiusZ: number,
  seed: number,
  jitterAmount = 0.16
): THREE.BufferGeometry {
  const baseGeo = new THREE.IcosahedronGeometry(1, 1);
  const nonIndexed = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo;
  if (nonIndexed !== baseGeo) {
    baseGeo.dispose();
  }

  const posAttr = nonIndexed.getAttribute('position');
  const count = posAttr.count;

  for (let i = 0; i < count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const nx = vx / len;
    const ny = vy / len;
    const nz = vz / len;

    // Quantize unit direction so all triangles sharing a vertex jitter identically (watertight)
    const qx = Math.round(nx * 1024);
    const qy = Math.round(ny * 1024);
    const qz = Math.round(nz * 1024);
    const n1 = hashVertex3D(qx, qy, qz, seed);
    const n2 = hashVertex3D(qy, qz, qx, seed + 73);

    const radialDisp = 1.0 + (n1 - 0.5) * 2.0 * jitterAmount;
    // Gently flatten underside of foliage lobes so leaf clusters sit naturally on branches
    const verticalProfile = ny < 0 ? 0.82 + 0.18 * (1 + ny) : 1.0 - ny * 0.04;
    // Subtle lateral organic asymmetry
    const asymX = (n2 - 0.5) * 0.08 * jitterAmount;

    const px = (nx * radialDisp + asymX) * radiusX;
    const py = ny * radialDisp * verticalProfile * radiusY;
    const pz = nz * radialDisp * radiusZ;

    posAttr.setXYZ(i, px, py, pz);
  }

  posAttr.needsUpdate = true;
  nonIndexed.computeVertexNormals();
  nonIndexed.computeBoundingBox();
  nonIndexed.computeBoundingSphere();
  return nonIndexed;
}

/**
 * Baked Volumetric Canopy AO:
 * After merging all foliage lobes for a tree archetype, computes the crown bounding box
 * (minY..maxY) and crown center (cx, cy, cz), then sets per-vertex neutral grayscale+warmth
 * tint on `foliageGeo` (designed to multiply cleanly with `instanceColor` from `setColorAt`):
 * - Bottom & inner-core vertices: darker cool shadow (~0.52-0.65 luminance)
 * - Mid-outer vertices: neutral (~0.85-0.92)
 * - Upper sunlit crown tips: bright warm highlight (~1.05-1.12 slightly warm-tinted)
 * - Small per-face micro-variation (±4%) so adjacent flat facets read like layered leaf clusters.
 */
export function applyVolumetricCanopyAO(
  foliageGeo: THREE.BufferGeometry,
  seed = 101,
  snowTipped = false
): THREE.BufferGeometry {
  if (!foliageGeo.getAttribute('normal')) {
    foliageGeo.computeVertexNormals();
  }
  foliageGeo.computeBoundingBox();
  const bbox = foliageGeo.boundingBox!;
  const minY = bbox.min.y;
  const maxY = bbox.max.y;
  const spanY = Math.max(0.25, maxY - minY);

  const cx = (bbox.min.x + bbox.max.x) * 0.5;
  const cy = minY + spanY * 0.44;
  const cz = (bbox.min.z + bbox.max.z) * 0.5;
  const rx = Math.max(0.25, (bbox.max.x - bbox.min.x) * 0.5);
  const ry = Math.max(0.25, spanY * 0.55);
  const rz = Math.max(0.25, (bbox.max.z - bbox.min.z) * 0.5);

  const posAttr = foliageGeo.getAttribute('position');
  const normAttr = foliageGeo.getAttribute('normal');
  const count = posAttr.count;
  const colors = new Float32Array(count * 3);

  for (let f = 0; f < count; f += 3) {
    // Per-face micro-variation (±4%) so adjacent flat facets read like layered leaf clusters
    const faceIndex = Math.floor(f / 3);
    const faceDelta = (seededRand(seed, faceIndex * 17 + 5) - 0.5) * 0.08;

    for (let v = 0; v < 3 && f + v < count; v++) {
      const i = f + v;
      const px = posAttr.getX(i);
      const py = posAttr.getY(i);
      const pz = posAttr.getZ(i);
      const ny = normAttr.getY(i);

      const heightFrac = clamp((py - minY) / spanY, 0, 1);
      const ndx = (px - cx) / rx;
      const ndy = (py - cy) / ry;
      const ndz = (pz - cz) / rz;
      const shellFrac = clamp(
        Math.max(Math.hypot(ndx, ndy * 0.95, ndz), heightFrac * 0.96),
        0,
        1.15
      );

      // Combine vertical height (0..1), radial shell exposure (0..1), and upward normal bias
      const upNormalFactor = clamp((ny + 0.55) / 1.55, 0, 1);
      const exposure = clamp(
        heightFrac * 0.52 + Math.min(1.0, shellFrac) * 0.32 + upNormalFactor * 0.16,
        0,
        1
      );

      // Piecewise remap into target luminance ranges:
      // Bottom & inner-core (exposure 0..0.35) -> ~0.52..0.68
      // Mid-outer (exposure 0.35..0.75) -> ~0.68..0.94
      // Upper sunlit crown tips (exposure 0.75..1.0) -> ~0.94..1.12
      let lum: number;
      if (exposure < 0.35) {
        lum = 0.53 + (exposure / 0.35) * 0.14;
      } else if (exposure < 0.75) {
        lum = 0.67 + ((exposure - 0.35) / 0.40) * 0.27;
      } else {
        lum = 0.94 + ((exposure - 0.75) / 0.25) * 0.17;
      }

      lum = clamp(lum * (1.0 + faceDelta), 0.50, 1.14);

      // Cool blue-green tint in deep inner shadow, warm sunlit gold-green tint at crown tips
      const warmth = (exposure - 0.45) * 2.0; // -0.9 (shadow) to +1.1 (sunlit tip)
      let r = lum * (1.0 + warmth * 0.042);
      let g = lum * (1.0 + warmth * 0.014);
      let b = lum * (1.0 - warmth * 0.055);

      if (snowTipped && heightFrac > 0.56 && ny > 0.18) {
        const snowWeight = clamp(((heightFrac - 0.56) / 0.44) * ((ny - 0.18) / 0.82), 0, 0.85);
        r = r * (1 - snowWeight) + 1.32 * snowWeight;
        g = g * (1 - snowWeight) + 1.38 * snowWeight;
        b = b * (1 - snowWeight) + 1.46 * snowWeight;
      }

      const k = i * 3;
      colors[k] = r;
      colors[k + 1] = g;
      colors[k + 2] = b;
    }
  }

  foliageGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return foliageGeo;
}

/// ============================================================================
// Alpha-Textured Crossed Botanical Leaf-Cluster Card Builder
// ============================================================================

interface LeafClusterCardSpec {
  x: number;
  y: number;
  z: number;
  radiusXZ: number;
  radiusY: number;
  yaw?: number;
  tiltBias?: number;
}

export interface BroadleafNormalOptions {
  /** When true (default), blend outward crown-center normals (+upward bias) with card planar normals. When false, keep original card planar normals. */
  blendCrownNormals?: boolean;
  /** Blend weight for crown-center outward normal (default 0.75; remaining 0.25 is original card face normal). */
  crownNormalBlendWeight?: number;
  /** Upward Y bias added to (vertex - crownCenter) before normalizing (default 0.25). */
  crownUpwardBias?: number;
}

export const DEFAULT_BROADLEAF_CROWN_NORMAL_BLEND = 0.75;
export const DEFAULT_BROADLEAF_CROWN_UPWARD_BIAS = 0.25;

/**
 * Computes a unit vertex normal for a broadleaf leaf-cluster card vertex.
 * When `blendCrownNormals` is false, returns the card's planar face normal (`cardN`).
 * When true (default), blends `crownNormalBlendWeight` (0.75) of the normalized outward
 * crown-center vector (biased upward by `crownUpwardBias` = +0.25 Y) with `(1 - w)` of `cardN`.
 */
export function computeBroadleafVertexNormal(
  vx: number,
  vy: number,
  vz: number,
  crownCx: number,
  crownCy: number,
  crownCz: number,
  cardNx: number,
  cardNy: number,
  cardNz: number,
  options?: BroadleafNormalOptions
): [number, number, number] {
  const cLen = Math.hypot(cardNx, cardNy, cardNz);
  const cnx = cLen > 1e-5 ? cardNx / cLen : 0;
  const cny = cLen > 1e-5 ? cardNy / cLen : 1;
  const cnz = cLen > 1e-5 ? cardNz / cLen : 0;

  if (options?.blendCrownNormals === false) {
    return [cnx, cny, cnz];
  }

  const upwardBias = options?.crownUpwardBias ?? DEFAULT_BROADLEAF_CROWN_UPWARD_BIAS;
  const rawW = options?.crownNormalBlendWeight ?? DEFAULT_BROADLEAF_CROWN_NORMAL_BLEND;
  const w = rawW < 0 ? 0 : rawW > 1 ? 1 : rawW;

  const ox = vx - crownCx;
  const oy = vy - crownCy + upwardBias;
  const oz = vz - crownCz;
  const oLen = Math.hypot(ox, oy, oz);
  const onx = oLen > 1e-5 ? ox / oLen : 0;
  const ony = oLen > 1e-5 ? oy / oLen : 1;
  const onz = oLen > 1e-5 ? oz / oLen : 0;

  const bx = onx * w + cnx * (1 - w);
  const by = ony * w + cny * (1 - w);
  const bz = onz * w + cnz * (1 - w);
  const bLen = Math.hypot(bx, by, bz);
  if (bLen <= 1e-5) {
    return [0, 1, 0];
  }
  return [bx / bLen, by / bLen, bz / bLen];
}

/**
 * Builds a volumetric cloud of crossed, organically tilted alpha-cutout botanical leaf-cluster cards.
 * Each cluster uses 2 intersecting quads (4 non-indexed triangles) with UVs in [0..1] and
 * crown-center blended normals (75% outward +0.25 Y sky-fill bias, 25% card planar normal)
 * so crossed cards shade softly like real sunlit leaf sprays without harsh planar X-seams.
 */
function buildAlphaLeafClusterGeo(
  clusters: readonly LeafClusterCardSpec[],
  seed: number,
  snowTipped = false,
  normalOptions?: BroadleafNormalOptions
): THREE.BufferGeometry {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    if (c.x - c.radiusXZ < minX) minX = c.x - c.radiusXZ;
    if (c.x + c.radiusXZ > maxX) maxX = c.x + c.radiusXZ;
    if (c.y - c.radiusY < minY) minY = c.y - c.radiusY;
    if (c.y + c.radiusY > maxY) maxY = c.y + c.radiusY;
    if (c.z - c.radiusXZ < minZ) minZ = c.z - c.radiusXZ;
    if (c.z + c.radiusXZ > maxZ) maxZ = c.z + c.radiusXZ;
  }
  const crownCx = (minX + maxX) * 0.5;
  const crownCy = minY + (maxY - minY) * 0.42;
  const crownCz = (minZ + maxZ) * 0.5;

  // 2 crossed orthogonal/tilted cards per cluster (4 tris/cluster instead of 6) cuts alpha-test
  // fragment overdraw by 33% while slightly fuller card radii preserve volumetric silhouette density.
  const cardsPerCluster = 2;
  const totalVerts = clusters.length * cardsPerCluster * 6;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let pOff = 0;
  let uOff = 0;
  const pushVert = (
    vx: number,
    vy: number,
    vz: number,
    uCoord: number,
    vCoord: number,
    cardNx: number,
    cardNy: number,
    cardNz: number
  ) => {
    pos[pOff] = vx;
    pos[pOff + 1] = vy;
    pos[pOff + 2] = vz;

    const [nx, ny, nz] = computeBroadleafVertexNormal(
      vx,
      vy,
      vz,
      crownCx,
      crownCy,
      crownCz,
      cardNx,
      cardNy,
      cardNz,
      normalOptions
    );
    norm[pOff] = nx;
    norm[pOff + 1] = ny;
    norm[pOff + 2] = nz;
    pOff += 3;

    uv[uOff] = uCoord;
    uv[uOff + 1] = vCoord;
    uOff += 2;
  };

  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    const baseYaw = c.yaw ?? seededRand(seed, i * 29 + 1) * Math.PI * 2;
    const tiltBias = c.tiltBias ?? 0.34;

    for (let k = 0; k < cardsPerCluster; k++) {
      const salt = i * 41 + k * 13;
      const yaw = baseYaw + (k * Math.PI) * 0.5 + (seededRand(seed, salt + 1) - 0.5) * 0.28;
      // Second card tilts gently flatter like an angled canopy cap so overhead & road views stay full
      const pitch =
        k === 1
          ? 0.52 + (seededRand(seed, salt + 2) - 0.5) * 0.30 + tiltBias * 0.38
          : (seededRand(seed, salt + 2) - 0.5) * 0.38 + tiltBias * 0.25;

      const hw = c.radiusXZ * (1.02 + seededRand(seed, salt + 3) * 0.14);
      const hh = c.radiusY * (0.98 + seededRand(seed, salt + 4) * 0.15);

      // Local right & up basis vectors for this tilted leaf card
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);

      const rx = cosY * hw;
      const ry = 0;
      const rz = -sinY * hw;

      const ux = sinY * sinP * hh;
      const uy = cosP * hh;
      const uz = cosY * sinP * hh;

      // Original geometric face normal = normalize(cross(R, U)), oriented outward from crown center
      let cardNx = -rz * uy;
      let cardNy = rz * ux - rx * uz;
      let cardNz = rx * uy;
      const cardNLen = Math.hypot(cardNx, cardNy, cardNz);
      if (cardNLen > 1e-5) {
        cardNx /= cardNLen;
        cardNy /= cardNLen;
        cardNz /= cardNLen;
      } else {
        cardNx = 0;
        cardNy = 1;
        cardNz = 0;
      }
      const outDot =
        cardNx * (c.x - crownCx) + cardNy * (c.y - crownCy) + cardNz * (c.z - crownCz);
      if (outDot < 0) {
        cardNx = -cardNx;
        cardNy = -cardNy;
        cardNz = -cardNz;
      }

      const flipU = seededRand(seed, salt + 5) < 0.5;
      const u0 = flipU ? 1 : 0;
      const u1 = flipU ? 0 : 1;

      const x00 = c.x - rx - ux;
      const y00 = c.y - ry - uy;
      const z00 = c.z - rz - uz;

      const x10 = c.x + rx - ux;
      const y10 = c.y + ry - uy;
      const z10 = c.z + rz - uz;

      const x11 = c.x + rx + ux;
      const y11 = c.y + ry + uy;
      const z11 = c.z + rz + uz;

      const x01 = c.x - rx + ux;
      const y01 = c.y - ry + uy;
      const z01 = c.z - rz + uz;

      pushVert(x00, y00, z00, u0, 0, cardNx, cardNy, cardNz);
      pushVert(x10, y10, z10, u1, 0, cardNx, cardNy, cardNz);
      pushVert(x11, y11, z11, u1, 1, cardNx, cardNy, cardNz);

      pushVert(x00, y00, z00, u0, 0, cardNx, cardNy, cardNz);
      pushVert(x11, y11, z11, u1, 1, cardNx, cardNy, cardNz);
      pushVert(x01, y01, z01, u0, 1, cardNx, cardNy, cardNz);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return applyVolumetricCanopyAO(geom, seed, snowTipped);
}

// ============================================================================
// Natural Alpha-Textured Tree Archetypes
// ============================================================================

/**
 * 1. Broadleaf (Oak / Beech / Countryside Deciduous):
 * Gently crooked forked trunk with 3 visible limbs supporting layered
 * alpha-cutout leafy crown clusters.
 */
export function buildBroadleafTreeGeometry(
  seed = 101,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    3.65,
    0.34,
    0.18,
    0.22,
    -0.14,
    [
      {
        startFrac: 0.60,
        length: 1.75,
        radiusBottom: 0.17,
        radiusTop: 0.08,
        yawRad: 0.35,
        tiltRad: 0.66,
      },
      {
        startFrac: 0.70,
        length: 1.65,
        radiusBottom: 0.15,
        radiusTop: 0.07,
        yawRad: 2.45,
        tiltRad: 0.60,
      },
      {
        startFrac: 0.78,
        length: 1.55,
        radiusBottom: 0.14,
        radiusTop: 0.07,
        yawRad: 4.52,
        tiltRad: 0.56,
      },
    ],
    0x523b29,
    0x6e523a
  );

  const clusters: LeafClusterCardSpec[] = [
    // Inner core & sunlit crown crest (9 trimmed clusters = 36 alpha-test tris)
    { x: 0.08, y: 5.15, z: -0.06, radiusXZ: 1.98, radiusY: 1.56 },
    { x: -0.26, y: 6.08, z: 0.14, radiusXZ: 1.54, radiusY: 1.32 },
    { x: 0.24, y: 6.38, z: -0.14, radiusXZ: 1.24, radiusY: 1.08 },
    // Lower & mid spreading boughs
    { x: 1.38, y: 4.10, z: 0.52, radiusXZ: 1.66, radiusY: 1.30 },
    { x: -1.32, y: 3.96, z: 0.64, radiusXZ: 1.62, radiusY: 1.28 },
    { x: -0.34, y: 4.22, z: -1.36, radiusXZ: 1.58, radiusY: 1.26 },
    { x: 0.96, y: 4.42, z: -0.98, radiusXZ: 1.52, radiusY: 1.24 },
    { x: 0.48, y: 3.92, z: 1.24, radiusXZ: 1.50, radiusY: 1.22 },
    { x: -1.04, y: 4.86, z: -0.46, radiusXZ: 1.48, radiusY: 1.22 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

/**
 * 1b. Australian Eucalyptus / Gum Tree (`buildEucalyptusTreeGeometry()`):
 * Tall, graceful open-crowned South Australian / Adelaide Hills gum tree with pale
 * creamy-silver peeling bark, high-forking wide limbs, and feathery pendulous leaf clusters
 * that let sunlit summer sky shine through the branches.
 */
export function buildEucalyptusTreeGeometry(
  seed = 657,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    6.4,
    0.34,
    0.15,
    0.36,
    -0.24,
    [
      {
        startFrac: 0.56,
        length: 2.85,
        radiusBottom: 0.16,
        radiusTop: 0.06,
        yawRad: 0.42,
        tiltRad: 0.62,
      },
      {
        startFrac: 0.66,
        length: 2.65,
        radiusBottom: 0.15,
        radiusTop: 0.06,
        yawRad: 2.28,
        tiltRad: 0.58,
      },
      {
        startFrac: 0.74,
        length: 2.45,
        radiusBottom: 0.13,
        radiusTop: 0.05,
        yawRad: 4.18,
        tiltRad: 0.54,
      },
      {
        startFrac: 0.84,
        length: 2.05,
        radiusBottom: 0.11,
        radiusTop: 0.04,
        yawRad: 5.55,
        tiltRad: 0.44,
      },
    ],
    0x8b7e6d, // Weathered rough grey-tan lower bark
    0xdfd9cb  // Iconic pale creamy-silver Australian gum upper bark
  );

  // Open, asymmetric, multi-tiered airy gum foliage clusters perched on high limbs (8 trimmed clusters = 32 alpha-test tris)
  const clusters: LeafClusterCardSpec[] = [
    // Limb 1 outer feathery droop
    { x: 1.78, y: 5.95, z: 0.78, radiusXZ: 1.94, radiusY: 1.48, tiltBias: 0.24 },
    // Limb 2 sweeping opposite spray
    { x: -1.48, y: 6.42, z: 1.42, radiusXZ: 1.90, radiusY: 1.46, tiltBias: 0.22 },
    // Limb 3 back-side open tier
    { x: -1.12, y: 6.92, z: -1.48, radiusXZ: 1.84, radiusY: 1.42, tiltBias: 0.25 },
    // Limb 4 & sunlit upper gum crest
    { x: 1.10, y: 7.58, z: -1.12, radiusXZ: 1.76, radiusY: 1.38, tiltBias: 0.26 },
    { x: 0.24, y: 7.95, z: 0.16, radiusXZ: 2.02, radiusY: 1.52, tiltBias: 0.30 },
    { x: -0.54, y: 8.42, z: 0.42, radiusXZ: 1.62, radiusY: 1.32, tiltBias: 0.28 },
    { x: 0.14, y: 9.15, z: -0.06, radiusXZ: 1.46, radiusY: 1.22, tiltBias: 0.32 },
    // Lower wispy hanging sub-bough
    { x: 0.88, y: 5.20, z: -0.60, radiusXZ: 1.44, radiusY: 1.22, tiltBias: 0.20 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

/**
 * 2. Cypress (Mediterranean / Tuscan Cypress):
 * Short sturdy base trunk supporting stacked feathery columnar foliage clusters
 * that bulge gently in the lower-middle third and taper to a soft tip.
 */
export function buildCypressTreeGeometry(
  seed = 202,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    2.45,
    0.26,
    0.14,
    0.10,
    0.06,
    [
      {
        startFrac: 0.65,
        length: 0.85,
        radiusBottom: 0.11,
        radiusTop: 0.06,
        yawRad: 0.8,
        tiltRad: 0.28,
      },
      {
        startFrac: 0.78,
        length: 0.75,
        radiusBottom: 0.10,
        radiusTop: 0.05,
        yawRad: 3.9,
        tiltRad: 0.25,
      },
    ],
    0x543f2e,
    0x6e543e
  );

  const clusters: LeafClusterCardSpec[] = [
    { x: 0.02, y: 2.35, z: -0.02, radiusXZ: 1.08, radiusY: 1.34, tiltBias: 0.12 },
    { x: 0.06, y: 3.72, z: 0.04, radiusXZ: 1.22, radiusY: 1.48, tiltBias: 0.12 },
    { x: -0.04, y: 5.18, z: 0.04, radiusXZ: 1.08, radiusY: 1.42, tiltBias: 0.10 },
    { x: 0.08, y: 6.52, z: -0.02, radiusXZ: 0.80, radiusY: 1.24, tiltBias: 0.08 },
    { x: 0.12, y: 7.75, z: -0.02, radiusXZ: 0.46, radiusY: 0.92, tiltBias: 0.06 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

/**
 * 3. Umbrella Pine (Mediterranean / Coastal Stone Pine):
 * Slightly leaning bare lower trunk splitting into 3 spreading upper limbs supporting
 * a wide flat-topped parasol crown of feathery alpha-textured Mediterranean pine clusters.
 */
export function buildUmbrellaPineTreeGeometry(
  seed = 303,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    4.65,
    0.33,
    0.20,
    0.34,
    -0.18,
    [
      {
        startFrac: 0.74,
        length: 2.15,
        radiusBottom: 0.17,
        radiusTop: 0.08,
        yawRad: 0.25,
        tiltRad: 0.78,
      },
      {
        startFrac: 0.78,
        length: 2.05,
        radiusBottom: 0.16,
        radiusTop: 0.08,
        yawRad: 2.35,
        tiltRad: 0.74,
      },
      {
        startFrac: 0.82,
        length: 1.95,
        radiusBottom: 0.15,
        radiusTop: 0.07,
        yawRad: 4.45,
        tiltRad: 0.76,
      },
    ],
    0x5e412d,
    0x7d583f
  );

  const clusters: LeafClusterCardSpec[] = [
    { x: 1.52, y: 5.05, z: 0.42, radiusXZ: 1.82, radiusY: 0.94, tiltBias: 0.55 },
    { x: -1.24, y: 5.02, z: 1.12, radiusXZ: 1.78, radiusY: 0.92, tiltBias: 0.55 },
    { x: -1.04, y: 5.12, z: -1.22, radiusXZ: 1.76, radiusY: 0.92, tiltBias: 0.55 },
    { x: 1.06, y: 5.16, z: -1.08, radiusXZ: 1.72, radiusY: 0.90, tiltBias: 0.55 },
    { x: 0.14, y: 5.56, z: 0.12, radiusXZ: 2.02, radiusY: 0.98, tiltBias: 0.58 },
    { x: 0.16, y: 6.02, z: 0.04, radiusXZ: 1.76, radiusY: 0.90, tiltBias: 0.60 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

interface StylizedConiferVariantSpec {
  readonly totalHeight: number;
  readonly visibleTrunkFrac: number;
  readonly baseRadius: number;
  readonly trunkBaseRadius: number;
  readonly tierCount: number;
  readonly tierLobes: readonly number[];
  readonly undersideTiers: number;
  readonly maxTiltDeg: number;
  readonly radiusProfilePow: number;
  readonly irregularJitter: number;
}

const CONIFER_VARIANT_SPECS: readonly [
  StylizedConiferVariantSpec,
  StylizedConiferVariantSpec,
  StylizedConiferVariantSpec,
] = [
  // Variant 0: Tall slender alpine spruce (6 tiers, 149 tris: 25 trunk + 124 foliage)
  {
    totalHeight: 9.0,
    visibleTrunkFrac: 0.175,
    baseRadius: 1.62,
    trunkBaseRadius: 0.27,
    tierCount: CONIFER_STYLE_TUNING.tierCounts[0],
    tierLobes: [7, 7, 7, 7, 7, 6],
    undersideTiers: 3,
    maxTiltDeg: 3.4,
    radiusProfilePow: 1.12,
    irregularJitter: 0.09,
  },
  // Variant 1: Fuller classic alpine pine (5 tiers, 145 tris: 25 trunk + 120 foliage)
  {
    totalHeight: 8.2,
    visibleTrunkFrac: 0.185,
    baseRadius: 2.02,
    trunkBaseRadius: 0.30,
    tierCount: CONIFER_STYLE_TUNING.tierCounts[1],
    tierLobes: [8, 8, 7, 7, 7],
    undersideTiers: 3,
    maxTiltDeg: 4.0,
    radiusProfilePow: 1.04,
    irregularJitter: 0.10,
  },
  // Variant 2: Medium irregular mountain fir (4 tiers, 143 tris: 25 trunk + 118 foliage)
  {
    totalHeight: 7.4,
    visibleTrunkFrac: 0.20,
    baseRadius: 2.18,
    trunkBaseRadius: 0.31,
    tierCount: CONIFER_STYLE_TUNING.tierCounts[2],
    tierLobes: [9, 9, 8, 7],
    undersideTiers: 3,
    maxTiltDeg: 4.8,
    radiusProfilePow: 0.96,
    irregularJitter: 0.13,
  },
];

const GOLDEN_ANGLE_RAD = 2.399963229728653;

function buildStylizedConiferParts(
  variantIndex: ConiferVariantIndex,
  seed: number,
  snowTipped: boolean
): PairedTreeGeometry {
  const spec = CONIFER_VARIANT_SPECS[variantIndex];
  const scallopDepth = CONIFER_STYLE_TUNING.scallopDepth;
  const droopAmount = CONIFER_STYLE_TUNING.droopAmount;
  const overlap = CONIFER_STYLE_TUNING.tierOverlap;
  const conicalBlend = CONIFER_STYLE_TUNING.conicalNormalBlend;

  const crownBottomY = spec.totalHeight * spec.visibleTrunkFrac;
  const crownSpanY = spec.totalHeight - crownBottomY;
  const tierH = crownSpanY / (1 + (spec.tierCount - 1) * (1 - overlap));

  // --- 1. Tapered 5-sided trunk with root flare at y=0, -1.4m hillside skirt, and narrow inner crown core ---
  const trunkSides = 5;
  const trunkPos: number[] = [];
  const trunkNorm: number[] = [];
  const trunkCol: number[] = [];
  const trunkMask: number[] = [];

  const baseBark = new THREE.Color(0x634530);
  const visibleTopY = crownBottomY + 0.18;
  const coreTipY = spec.totalHeight * 0.56;

  // 3 full rings + needle apex inside crown = 25 tris (zero bare thick stick in upper foliage)
  const rings: Array<{ y: number; r: number; ao: number }> = [
    { y: -1.4, r: spec.trunkBaseRadius * 1.24, ao: 0.76 }, // Hillside anchor skirt
    { y: 0.0, r: spec.trunkBaseRadius * 1.15, ao: 1.02 }, // Subtle ground root flare
    { y: visibleTopY, r: spec.trunkBaseRadius * 0.62, ao: 0.65 }, // Contact AO directly beneath lowest bough tier
  ];

  const ringPts: Array<Array<[number, number, number]>> = [];
  for (let ri = 0; ri < rings.length; ri++) {
    const ring = rings[ri];
    const pts: Array<[number, number, number]> = [];
    for (let si = 0; si < trunkSides; si++) {
      const ang = (si / trunkSides) * Math.PI * 2 + seededRand(seed, 31 + ri * 7 + si) * 0.12;
      const radJitter = 0.94 + seededRand(seed, 71 + ri * 11 + si) * 0.12;
      const r = ring.r * radJitter;
      pts.push([Math.cos(ang) * r, ring.y, Math.sin(ang) * r]);
    }
    ringPts.push(pts);
  }
  const coreApex: [number, number, number] = [0, coreTipY, 0];

  const pushTrunkTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    aoA: number,
    aoB: number,
    aoC: number
  ): void => {
    const e1x = b[0] - a[0];
    const e1y = b[1] - a[1];
    const e1z = b[2] - a[2];
    const e2x = c[0] - a[0];
    const e2y = c[1] - a[1];
    const e2z = c[2] - a[2];
    let fx = e1y * e2z - e1z * e2y;
    let fy = e1z * e2x - e1x * e2z;
    let fz = e1x * e2y - e1y * e2x;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;

    const verts: Array<[[number, number, number], number]> = [
      [a, aoA],
      [b, aoB],
      [c, aoC],
    ];
    for (let vi = 0; vi < 3; vi++) {
      const [p, ao] = verts[vi];
      trunkPos.push(p[0], p[1], p[2]);
      const rl = Math.hypot(p[0], 0.08, p[2]) || 1;
      const rx = p[0] / rl;
      const ry = 0.08 / rl;
      const rz = p[2] / rl;
      let nx = fx * 0.35 + rx * 0.65;
      let ny = fy * 0.35 + ry * 0.65;
      let nz = fz * 0.35 + rz * 0.65;
      const nl = Math.hypot(nx, ny, nz) || 1;
      trunkNorm.push(nx / nl, ny / nl, nz / nl);
      trunkCol.push(baseBark.r * ao, baseBark.g * ao, baseBark.b * ao);
      trunkMask.push(0.0);
    }
  };

  for (let ri = 0; ri < rings.length - 1; ri++) {
    const lo = ringPts[ri];
    const hi = ringPts[ri + 1];
    const aoLo = rings[ri].ao;
    const aoHi = rings[ri + 1].ao;
    for (let si = 0; si < trunkSides; si++) {
      const sn = (si + 1) % trunkSides;
      // Outward winding: (L0, U0, L1) & (U0, U1, L1)
      pushTrunkTri(lo[si], hi[si], lo[sn], aoLo, aoHi, aoLo);
      pushTrunkTri(hi[si], hi[sn], lo[sn], aoHi, aoHi, aoLo);
    }
  }
  const topRing = ringPts[rings.length - 1];
  const topRingAo = rings[rings.length - 1].ao;
  for (let si = 0; si < trunkSides; si++) {
    const sn = (si + 1) % trunkSides;
    pushTrunkTri(topRing[si], coreApex, topRing[sn], topRingAo, 0.55, topRingAo);
  }

  const trunkGeo = new THREE.BufferGeometry();
  trunkGeo.setAttribute('position', new THREE.Float32BufferAttribute(trunkPos, 3));
  trunkGeo.setAttribute('normal', new THREE.Float32BufferAttribute(trunkNorm, 3));
  trunkGeo.setAttribute('color', new THREE.Float32BufferAttribute(trunkCol, 3));
  trunkGeo.setAttribute('aFoliageMask', new THREE.Float32BufferAttribute(trunkMask, 1));
  trunkGeo.computeBoundingBox();
  trunkGeo.computeBoundingSphere();

  // --- 2. Stacked overlapping scalloped bough tiers + crisp pointed spire ---
  const folPos: number[] = [];
  const folNorm: number[] = [];
  const folCol: number[] = [];
  const folMask: number[] = [];

  const baseYaw = seededRand(seed, 101 + variantIndex * 17) * Math.PI * 2;

  const pushFoliageTri = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    colA: [number, number, number],
    colB: [number, number, number],
    colC: [number, number, number],
    tierMidY: number,
    isUnderside: boolean
  ): void => {
    const e1x = b[0] - a[0];
    const e1y = b[1] - a[1];
    const e1z = b[2] - a[2];
    const e2x = c[0] - a[0];
    const e2y = c[1] - a[1];
    const e2z = c[2] - a[2];
    let fx = e1y * e2z - e1z * e2y;
    let fy = e1z * e2x - e1x * e2z;
    let fz = e1x * e2y - e1y * e2x;
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl;
    fy /= fl;
    fz /= fl;

    const verts: Array<[[number, number, number], [number, number, number]]> = [
      [a, colA],
      [b, colB],
      [c, colC],
    ];
    for (let vi = 0; vi < 3; vi++) {
      const [p, col] = verts[vi];
      folPos.push(p[0], p[1], p[2]);

      // Conical outward-and-upward smooth normal blended 70% with crisp geometric facet normal (30%)
      let cx = p[0];
      let cy = isUnderside ? -0.38 : (p[1] - tierMidY) * 0.4 + 0.35;
      let cz = p[2];
      const cl = Math.hypot(cx, cy, cz);
      if (cl > 1e-4) {
        cx /= cl;
        cy /= cl;
        cz /= cl;
      } else {
        cx = 0;
        cy = isUnderside ? -1 : 1;
        cz = 0;
      }

      let nx = fx * (1 - conicalBlend) + cx * conicalBlend;
      let ny = fy * (1 - conicalBlend) + cy * conicalBlend;
      let nz = fz * (1 - conicalBlend) + cz * conicalBlend;
      const nl = Math.hypot(nx, ny, nz) || 1;
      folNorm.push(nx / nl, ny / nl, nz / nl);

      folCol.push(col[0], col[1], col[2]);
      folMask.push(1.0);
    }
  };

  for (let ti = 0; ti < spec.tierCount; ti++) {
    const tFrac = spec.tierCount > 1 ? ti / (spec.tierCount - 1) : 1;
    const isSpire = ti === spec.tierCount - 1;
    const lobes = spec.tierLobes[ti];
    const rimCount = lobes * 2;

    const yBase = crownBottomY + ti * tierH * (1 - overlap);
    // Give the topmost spire tier slightly extra vertical reach for a crisp alpine peak
    const yTop = isSpire ? spec.totalHeight : yBase + tierH * (1.03 - tFrac * 0.04);
    const tierSpan = yTop - yBase;
    const tierMidY = (yBase + yTop) * 0.5;

    // Taper radius cleanly from broad lower skirt up to narrow ruffled spire base
    const radiusScale = Math.pow(1 - tFrac * 0.74, spec.radiusProfilePow);
    const outerRadius = spec.baseRadius * radiusScale;

    // Golden-angle stagger + subtle organic tier tilt (±3–5°)
    const tierYaw = baseYaw + ti * GOLDEN_ANGLE_RAD + (seededRand(seed, 200 + ti * 13) - 0.5) * 0.25;
    const tiltRad =
      (seededRand(seed, 250 + ti * 17) - 0.5) * 2 * spec.maxTiltDeg * DEG_TO_RAD * (isSpire ? 0.35 : 1.0);
    const tiltAz = seededRand(seed, 290 + ti * 19) * Math.PI * 2;
    const tiltCos = Math.cos(tiltAz);
    const tiltSin = Math.sin(tiltAz);
    const sinTilt = Math.sin(tiltRad);

    // Slight horizontal centroid offset on middle tiers for organic non-robotic breakup
    const offMag = isSpire ? 0.02 : (seededRand(seed, 310 + ti * 23) - 0.5) * 0.14 * (1 - tFrac * 0.5);
    const offAng = seededRand(seed, 340 + ti * 29) * Math.PI * 2;
    const offX = Math.cos(offAng) * offMag;
    const offZ = Math.sin(offAng) * offMag;

    const apex: [number, number, number] = [offX * 0.35, yTop, offZ * 0.35];
    const innerCollar: [number, number, number] = [offX * 0.2, yBase + tierSpan * 0.20, offZ * 0.2];

    const rimPts: Array<[number, number, number]> = [];
    const rimTopCols: Array<[number, number, number]> = [];
    const rimUnderCols: Array<[number, number, number]> = [];

    for (let ri = 0; ri < rimCount; ri++) {
      const isOuterTip = ri % 2 === 0;
      const angJitter = (seededRand(seed, 500 + ti * 97 + ri * 7) - 0.5) * (Math.PI / lobes) * 0.18;
      const ang = tierYaw + (ri / rimCount) * Math.PI * 2 + angJitter;
      const rJitter = 1.0 + (seededRand(seed, 600 + ti * 89 + ri * 11) - 0.5) * 2 * spec.irregularJitter;
      const yJitter = (seededRand(seed, 700 + ti * 83 + ri * 13) - 0.5) * tierSpan * 0.11;

      const rBase = isOuterTip
        ? outerRadius
        : outerRadius * (1 - scallopDepth * (isSpire ? 0.72 : 1.0));
      const r = rBase * rJitter;

      const droopDelta = isOuterTip
        ? -droopAmount * tierSpan * (isSpire ? 0.55 : 1.0)
        : droopAmount * 0.42 * tierSpan;

      const lx = Math.cos(ang) * r;
      const lz = Math.sin(ang) * r;
      const tiltY = (lx * tiltCos + lz * tiltSin) * sinTilt;
      const y = yBase + droopDelta + tiltY + yJitter;

      rimPts.push([lx + offX, y, lz + offZ]);

      // Baked AO vertex colors:
      // - Outer branch tips & upper crown lifted (1.05..1.15)
      // - Tucked-in notches & lower crown softly shaded (0.72..0.90)
      // - Underside soffits darkened (0.54..0.65)
      const tipAo = 1.04 + tFrac * 0.10 + (seededRand(seed, 800 + ti * 53 + ri) - 0.5) * 0.03;
      const notchAo = 0.70 + tFrac * 0.16;
      const topAo = isOuterTip ? tipAo : notchAo;

      if (snowTipped && isOuterTip && tFrac >= 0.45) {
        const snowMix = clamp((tFrac - 0.35) * 0.85, 0.15, 0.55);
        const rCol = topAo * (1.03 * (1 - snowMix) + 1.02 * snowMix);
        const gCol = topAo * (1.01 * (1 - snowMix) + 1.05 * snowMix);
        const bCol = topAo * (0.96 * (1 - snowMix) + 1.10 * snowMix);
        rimTopCols.push([rCol, gCol, bCol]);
      } else if (isOuterTip) {
        // Warm sunlit needle-tip lift
        rimTopCols.push([topAo * 1.03, topAo * 1.01, topAo * 0.96]);
      } else {
        // Slightly cooler recessed bough notch
        rimTopCols.push([topAo * 0.96, topAo * 1.00, topAo * 1.04]);
      }

      const underAo = 0.55 + tFrac * 0.09 + (isOuterTip ? 0.04 : -0.02);
      rimUnderCols.push([underAo * 0.93, underAo * 1.00, underAo * 1.07]);
    }

    const apexAo = isSpire ? 1.14 : 0.78 + tFrac * 0.16;
    const apexCol: [number, number, number] =
      snowTipped && tFrac >= 0.5
        ? [apexAo * 1.00, apexAo * 1.03, apexAo * 1.07]
        : isSpire
          ? [apexAo * 1.03, apexAo * 1.01, apexAo * 0.96]
          : [apexAo * 0.97, apexAo * 1.00, apexAo * 1.03];

    const collarAo = 0.54 + tFrac * 0.06;
    const collarCol: [number, number, number] = [collarAo * 0.92, collarAo * 1.00, collarAo * 1.08];

    const hasUnderside = ti < spec.undersideTiers && !isSpire;
    for (let ri = 0; ri < rimCount; ri++) {
      const rn = (ri + 1) % rimCount;
      // Top umbrella cone face (outward & upward winding: P0, Apex, P1)
      pushFoliageTri(
        rimPts[ri],
        apex,
        rimPts[rn],
        rimTopCols[ri],
        apexCol,
        rimTopCols[rn],
        tierMidY,
        false
      );
      // Watertight dark-AO underside soffit (downward winding: P0, P1, InnerCollar)
      if (hasUnderside) {
        pushFoliageTri(
          rimPts[ri],
          rimPts[rn],
          innerCollar,
          rimUnderCols[ri],
          rimUnderCols[rn],
          collarCol,
          tierMidY,
          true
        );
      }
    }
  }

  const foliageGeo = new THREE.BufferGeometry();
  foliageGeo.setAttribute('position', new THREE.Float32BufferAttribute(folPos, 3));
  foliageGeo.setAttribute('normal', new THREE.Float32BufferAttribute(folNorm, 3));
  foliageGeo.setAttribute('color', new THREE.Float32BufferAttribute(folCol, 3));
  foliageGeo.setAttribute('aFoliageMask', new THREE.Float32BufferAttribute(folMask, 1));
  foliageGeo.computeBoundingBox();
  foliageGeo.computeBoundingSphere();

  return { trunkGeo, foliageGeo };
}

/**
 * Builds a single merged, non-indexed opaque BufferGeometry for 1-draw-call instancing
 * of a stylized alpine conifer variant (0 = tall slender spruce, 1 = classic full pine,
 * 2 = medium irregular mountain fir). Batches trunk (`aFoliageMask = 0`) + stacked
 * scalloped bough tiers (`aFoliageMask = 1`) together with baked AO and conical normals.
 */
export function buildStylizedConiferVariantGeometry(
  variantIndex: ConiferVariantIndex,
  seed = 404 + variantIndex * 97,
  snowTipped = false
): THREE.BufferGeometry {
  const { trunkGeo, foliageGeo } = buildStylizedConiferParts(variantIndex, seed, snowTipped);

  const tPos = trunkGeo.getAttribute('position') as THREE.BufferAttribute;
  const fPos = foliageGeo.getAttribute('position') as THREE.BufferAttribute;
  const tNorm = trunkGeo.getAttribute('normal') as THREE.BufferAttribute;
  const fNorm = foliageGeo.getAttribute('normal') as THREE.BufferAttribute;
  const tCol = trunkGeo.getAttribute('color') as THREE.BufferAttribute;
  const fCol = foliageGeo.getAttribute('color') as THREE.BufferAttribute;
  const tMask = trunkGeo.getAttribute('aFoliageMask') as THREE.BufferAttribute;
  const fMask = foliageGeo.getAttribute('aFoliageMask') as THREE.BufferAttribute;

  const totalVerts = tPos.count + fPos.count;
  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const colArr = new Float32Array(totalVerts * 3);
  const maskArr = new Float32Array(totalVerts);

  posArr.set(tPos.array as Float32Array, 0);
  posArr.set(fPos.array as Float32Array, tPos.count * 3);
  normArr.set(tNorm.array as Float32Array, 0);
  normArr.set(fNorm.array as Float32Array, tNorm.count * 3);
  colArr.set(tCol.array as Float32Array, 0);
  colArr.set(fCol.array as Float32Array, tCol.count * 3);
  maskArr.set(tMask.array as Float32Array, 0);
  maskArr.set(fMask.array as Float32Array, tMask.count);

  trunkGeo.dispose();
  foliageGeo.dispose();

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
  merged.setAttribute('aFoliageMask', new THREE.BufferAttribute(maskArr, 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * 4. Conifer (Alpine / Nordic Spruce & Pine):
 * Tapered root-flared trunk supporting stacked, overlapping scalloped drooping
 * 3D bough tiers capped by a crisp alpine spire (paired split view for legacy callers/tests).
 */
export function buildConiferTreeGeometry(
  seed = 404,
  snowTipped = false
): PairedTreeGeometry {
  return buildStylizedConiferParts(1, seed, snowTipped);
}

/**
 * 5. Quaking Aspen (Populus tremuloides - Western North American Montane):
 * Tall, slender pale silver-white barked trunk with dark base scar shading,
 * supporting an airy high-set crown of fluttering sunlit leaf-cluster cards.
 */
export function buildAspenTreeGeometry(
  seed = 505,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    4.95,
    0.22,
    0.11,
    0.16,
    -0.11,
    [
      {
        startFrac: 0.58,
        length: 1.45,
        radiusBottom: 0.10,
        radiusTop: 0.05,
        yawRad: 0.55,
        tiltRad: 0.50,
      },
      {
        startFrac: 0.68,
        length: 1.35,
        radiusBottom: 0.09,
        radiusTop: 0.04,
        yawRad: 2.65,
        tiltRad: 0.46,
      },
      {
        startFrac: 0.78,
        length: 1.15,
        radiusBottom: 0.08,
        radiusTop: 0.04,
        yawRad: 4.72,
        tiltRad: 0.44,
      },
    ],
    0x8b867c,
    0xe6e2d8
  );

  const clusters: LeafClusterCardSpec[] = [
    { x: 0.08, y: 5.38, z: -0.04, radiusXZ: 1.56, radiusY: 1.44 },
    { x: 0.92, y: 4.38, z: 0.36, radiusXZ: 1.34, radiusY: 1.22 },
    { x: -0.84, y: 4.28, z: 0.44, radiusXZ: 1.32, radiusY: 1.20 },
    { x: -0.18, y: 4.68, z: -0.90, radiusXZ: 1.28, radiusY: 1.20 },
    { x: 0.46, y: 6.08, z: -0.32, radiusXZ: 1.22, radiusY: 1.22 },
    { x: -0.06, y: 7.05, z: 0.06, radiusXZ: 0.98, radiusY: 1.08 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

/**
 * 5b. Compact Arid Juniper / Scrub Tree (`buildAridJuniperTreeGeometry()`):
 * Low-stature (~3.0–3.4m), gnarled multi-stemmed juniper or pinyon scrub tree built for arid
 * and semi-arid deserts (replaces tall savanna/Mediterranean umbrella canopies in open desert).
 * Keeps the `-1.4m` flared root skirt so trees on red-rock cut-banks never float.
 */
export function buildAridJuniperTreeGeometry(
  seed = 606,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    1.65,
    0.24,
    0.11,
    0.28,
    -0.19,
    [
      {
        startFrac: 0.42,
        length: 1.25,
        radiusBottom: 0.12,
        radiusTop: 0.05,
        yawRad: 0.45,
        tiltRad: 0.88,
      },
      {
        startFrac: 0.46,
        length: 1.18,
        radiusBottom: 0.11,
        radiusTop: 0.05,
        yawRad: 2.15,
        tiltRad: 0.85,
      },
      {
        startFrac: 0.50,
        length: 1.12,
        radiusBottom: 0.10,
        radiusTop: 0.04,
        yawRad: 3.95,
        tiltRad: 0.78,
      },
      {
        startFrac: 0.64,
        length: 0.96,
        radiusBottom: 0.09,
        radiusTop: 0.04,
        yawRad: 5.40,
        tiltRad: 0.62,
      },
    ],
    0x635549,
    0x7d6e5f
  );

  // Compact asymmetrical alpha-textured juniper foliage tufts (max.y ~ 3.25m, 5 clusters = 20 alpha-test tris)
  const clusters: LeafClusterCardSpec[] = [
    { x: 0.80, y: 1.54, z: 0.30, radiusXZ: 1.12, radiusY: 0.64, tiltBias: 0.40 },
    { x: -0.64, y: 1.48, z: 0.64, radiusXZ: 1.06, radiusY: 0.60, tiltBias: 0.40 },
    { x: -0.58, y: 1.72, z: -0.58, radiusXZ: 1.02, radiusY: 0.58, tiltBias: 0.40 },
    { x: 0.12, y: 2.18, z: 0.04, radiusXZ: 1.14, radiusY: 0.72, tiltBias: 0.42 },
    { x: 0.14, y: 2.68, z: -0.08, radiusXZ: 0.82, radiusY: 0.54, tiltBias: 0.42 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false, normalOptions);
  return { trunkGeo, foliageGeo };
}

/**
 * Ultra-lightweight single-draw-call Biome-Aware Midground Forest Silhouette geometry (18 triangles total):
 * - 6 triangles: 3-sided tapered trunk anchored down to `y = -1.2m` with `uv = (-1, -1)` so the
 *   foliage shader renders solid bark color without alpha-cutout clipping.
 * - 12 triangles: 3 crossed alpha-textured botanical crown cards (`uv in [0..1]`) shaped per biome
 *   style (`'conifer'`, `'eucalyptus'`, `'broadleaf'`) so Australian/Mediterranean/Countryside hills
 *   show authentic open gum or deciduous crowns instead of alpine pine cones.
 */
export function buildMidgroundTreeSilhouetteGeo(
  seed = 707,
  style: MidgroundTreeSilhouetteStyle = 'conifer'
): THREE.BufferGeometry {
  const tris: number[] = [];
  const norms: number[] = [];
  const uvs: number[] = [];
  const cols: number[] = [];

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    anx: number,
    any: number,
    anz: number,
    au: number,
    av: number,
    ar: number,
    ag: number,
    ab: number,
    bx: number,
    by: number,
    bz: number,
    bnx: number,
    bny: number,
    bnz: number,
    bu: number,
    bv: number,
    br: number,
    bg: number,
    bb: number,
    cx: number,
    cy: number,
    cz: number,
    cnx: number,
    cny: number,
    cnz: number,
    cu: number,
    cv: number,
    cr: number,
    cg: number,
    cb: number
  ) => {
    tris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    norms.push(anx, any, anz, bnx, bny, bnz, cnx, cny, cnz);
    uvs.push(au, av, bu, bv, cu, cv);
    cols.push(ar, ag, ab, br, bg, bb, cr, cg, cb);
  };

  // 1. 3-sided tapered trunk (6 triangles, rooted at y = -1.2m, uv = (-1, -1) solid bark bypass)
  const isEuc = style === 'eucalyptus';
  const isBroad = style === 'broadleaf';
  const trunkSides = 3;
  const rBase = isEuc ? 0.30 : 0.28;
  const rTop = isEuc ? 0.14 : 0.14;
  const yBase = -1.2;
  const yTop = isEuc ? 5.2 : isBroad ? 3.5 : 2.7;

  const basePts: Array<{ x: number; z: number; nx: number; nz: number }> = [];
  const topPts: Array<{ x: number; z: number; nx: number; nz: number }> = [];
  for (let s = 0; s < trunkSides; s++) {
    const a = (s / trunkSides) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    basePts.push({ x: ca * rBase, z: sa * rBase, nx: ca, nz: sa });
    topPts.push({ x: ca * rTop, z: sa * rTop, nx: ca, nz: sa });
  }

  // Pale creamy-silver gum bark for eucalyptus vs weathered brown bark for conifer/broadleaf
  const trkLoR = isEuc ? 0.68 : 0.32;
  const trkLoG = isEuc ? 0.64 : 0.24;
  const trkLoB = isEuc ? 0.56 : 0.18;
  const trkHiR = isEuc ? 0.94 : 0.46;
  const trkHiG = isEuc ? 0.91 : 0.36;
  const trkHiB = isEuc ? 0.84 : 0.27;

  for (let s = 0; s < trunkSides; s++) {
    const n = (s + 1) % trunkSides;
    pushTri(
      basePts[s].x, yBase, basePts[s].z, basePts[s].nx, 0.1, basePts[s].nz, -1, -1, trkLoR, trkLoG, trkLoB,
      basePts[n].x, yBase, basePts[n].z, basePts[n].nx, 0.1, basePts[n].nz, -1, -1, trkLoR, trkLoG, trkLoB,
      topPts[n].x, yTop, topPts[n].z, topPts[n].nx, 0.1, topPts[n].nz, -1, -1, trkHiR, trkHiG, trkHiB
    );
    pushTri(
      basePts[s].x, yBase, basePts[s].z, basePts[s].nx, 0.1, basePts[s].nz, -1, -1, trkLoR, trkLoG, trkLoB,
      topPts[n].x, yTop, topPts[n].z, topPts[n].nx, 0.1, topPts[n].nz, -1, -1, trkHiR, trkHiG, trkHiB,
      topPts[s].x, yTop, topPts[s].z, topPts[s].nx, 0.1, topPts[s].nz, -1, -1, trkHiR, trkHiG, trkHiB
    );
  }

  // 2. 6 crossed & tiered alpha-cutout botanical crown cards (6 quads = 12 triangles, total = 18 triangles)
  const crownBottomY = isEuc ? 3.8 : isBroad ? 2.15 : 1.35;
  const crownTopY = isEuc ? 9.8 : isBroad ? 7.65 : 7.85;
  const crownMidY = (crownBottomY + crownTopY) * 0.5;
  const halfWidthBot = isEuc ? 3.15 : isBroad ? 2.55 : 2.35;
  const halfWidthTop = isEuc ? 3.25 : isBroad ? 2.35 : 0.78; // Tapered for conifer, full airy canopy for eucalyptus/broadleaf

  const makeNorm = (vx: number, vy: number, vz: number): [number, number, number] => {
    const nx = vx;
    const ny = (vy - crownMidY) * 0.6 + 1.25;
    const nz = vz;
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  };

  // 4 radial vertical cards (8 triangles) for 360-degree silhouette fullness
  for (let k = 0; k < 4; k++) {
    const yaw = (k * Math.PI) / 4 + (seededRand(seed, k * 17 + 3) - 0.5) * 0.14;
    const ca = Math.cos(yaw);
    const sa = Math.sin(yaw);
    const tiltOff = isEuc && (k & 1) === 1 ? 0.32 : 0.0;
    const widthScale = k === 3 ? 0.88 : 1.0;

    const xBL = -ca * halfWidthBot * widthScale;
    const zBL = -sa * halfWidthBot * widthScale;
    const xBR = ca * halfWidthBot * widthScale;
    const zBR = sa * halfWidthBot * widthScale;
    const xTL = -ca * halfWidthTop * widthScale + sa * tiltOff;
    const zTL = -sa * halfWidthTop * widthScale - ca * tiltOff;
    const xTR = ca * halfWidthTop * widthScale + sa * tiltOff;
    const zTR = sa * halfWidthTop * widthScale - ca * tiltOff;

    const botLum = 0.68 + seededRand(seed, k * 19 + 5) * 0.06;
    const topLum = 1.05 + seededRand(seed, k * 19 + 7) * 0.07;

    const [nBLx, nBLy, nBLz] = makeNorm(xBL, crownBottomY, zBL);
    const [nBRx, nBRy, nBRz] = makeNorm(xBR, crownBottomY, zBR);
    const [nTLx, nTLy, nTLz] = makeNorm(xTL, crownTopY, zTL);
    const [nTRx, nTRy, nTRz] = makeNorm(xTR, crownTopY, zTR);

    pushTri(
      xBL, crownBottomY, zBL, nBLx, nBLy, nBLz, 0, 0, botLum * 0.96, botLum, botLum * 0.94,
      xBR, crownBottomY, zBR, nBRx, nBRy, nBRz, 1, 0, botLum * 0.96, botLum, botLum * 0.94,
      xTR, crownTopY, zTR, nTRx, nTRy, nTRz, 1, 1, topLum * 1.03, topLum * 1.01, topLum * 0.94
    );
    pushTri(
      xBL, crownBottomY, zBL, nBLx, nBLy, nBLz, 0, 0, botLum * 0.96, botLum, botLum * 0.94,
      xTR, crownTopY, zTR, nTRx, nTRy, nTRz, 1, 1, topLum * 1.03, topLum * 1.01, topLum * 0.94,
      xTL, crownTopY, zTL, nTLx, nTLy, nTLz, 0, 1, topLum * 1.03, topLum * 1.01, topLum * 0.94
    );
  }

  // 2 gently tilted horizontal canopy rosette cards (4 triangles) for rich helicopter / downhill volume
  const capSpecs = isEuc
    ? [
        { y: 6.1, r: 2.85, tilt: 0.24, yaw: 0.4, lum: 0.88 },
        { y: 8.2, r: 2.45, tilt: -0.22, yaw: 1.9, lum: 1.08 },
      ]
    : isBroad
      ? [
          { y: 4.2, r: 2.35, tilt: 0.20, yaw: 0.3, lum: 0.86 },
          { y: 6.2, r: 1.95, tilt: -0.18, yaw: 1.8, lum: 1.06 },
        ]
      : [
          { y: 3.1, r: 2.05, tilt: 0.22, yaw: 0.5, lum: 0.84 },
          { y: 5.4, r: 1.35, tilt: -0.18, yaw: 2.0, lum: 1.04 },
        ];

  for (let c = 0; c < capSpecs.length; c++) {
    const sp = capSpecs[c];
    const cy = Math.cos(sp.yaw);
    const sy = Math.sin(sp.yaw);
    const ux = cy * sp.r;
    const uz = sy * sp.r;
    const vx = -sy * sp.r;
    const vz = cy * sp.r;
    const dy = sp.r * sp.tilt;

    const p0x = -ux - vx;
    const p0y = sp.y - dy;
    const p0z = -uz - vz;
    const p1x = ux - vx;
    const p1y = sp.y + dy;
    const p1z = uz - vz;
    const p2x = ux + vx;
    const p2y = sp.y + dy;
    const p2z = uz + vz;
    const p3x = -ux + vx;
    const p3y = sp.y - dy;
    const p3z = -uz + vz;

    const [n0x, n0y, n0z] = makeNorm(p0x, p0y, p0z);
    const [n1x, n1y, n1z] = makeNorm(p1x, p1y, p1z);
    const [n2x, n2y, n2z] = makeNorm(p2x, p2y, p2z);
    const [n3x, n3y, n3z] = makeNorm(p3x, p3y, p3z);

    pushTri(
      p0x, p0y, p0z, n0x, n0y, n0z, 0, 0, sp.lum * 0.99, sp.lum, sp.lum * 0.94,
      p1x, p1y, p1z, n1x, n1y, n1z, 1, 0, sp.lum * 0.99, sp.lum, sp.lum * 0.94,
      p2x, p2y, p2z, n2x, n2y, n2z, 1, 1, sp.lum * 1.02, sp.lum * 1.01, sp.lum * 0.95
    );
    pushTri(
      p0x, p0y, p0z, n0x, n0y, n0z, 0, 0, sp.lum * 0.99, sp.lum, sp.lum * 0.94,
      p2x, p2y, p2z, n2x, n2y, n2z, 1, 1, sp.lum * 1.02, sp.lum * 1.01, sp.lum * 0.95,
      p3x, p3y, p3z, n3x, n3y, n3z, 0, 1, sp.lum * 1.02, sp.lum * 1.01, sp.lum * 0.95
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(norms), 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cols), 3));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Helper: perturbs a non-indexed unit sphere / icosahedron into a natural weathered boulder
 * with a gently flattened underside rooted below ground and baked soil-AO vertex colors.
 */
function buildOrganicBoulderLobe(
  rx: number,
  ry: number,
  rz: number,
  yOffset: number,
  seed: number,
  detail: 0 | 1,
  roughness = 0.24
): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1, detail);
  const geom = raw.index ? raw.toNonIndexed() : raw;
  if (raw.index) raw.dispose();

  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const arr = pos.array as Float32Array;
  const p1 = seededRand(seed, 11) * Math.PI * 2;
  const p2 = seededRand(seed, 23) * Math.PI * 2;
  const p3 = seededRand(seed, 37) * Math.PI * 2;
  const p4 = seededRand(seed, 53) * Math.PI * 2;

  for (let i = 0; i < arr.length; i += 3) {
    const ux = arr[i];
    const uy = arr[i + 1];
    const uz = arr[i + 2];

    // Multi-frequency harmonic displacement for organic granite/sandstone contours (no boxy faces)
    const nA =
      Math.sin(ux * 2.7 + p1) * Math.cos(uz * 2.5 + p2) * 0.55 +
      Math.sin(uy * 3.1 + ux * 1.9 + p3) * 0.45;
    const nB = Math.cos(uz * 4.3 - uy * 2.8 + p4) * Math.sin(ux * 3.7 + p2);
    const disp = 1.0 + (nA * 0.68 + nB * 0.32) * roughness;

    let x = ux * rx * disp;
    let y = uy * ry * disp;
    let z = uz * rz * disp;

    // Subtle ridge compression & natural grounded underside (never flat-topped like a box/trapezoid)
    if (y < 0) {
      y *= 0.58;
    } else {
      y *= 0.92 + 0.14 * Math.cos(ux * 1.8 - uz * 1.5 + p1);
    }

    arr[i] = x;
    arr[i + 1] = y + yOffset;
    arr[i + 2] = z;
  }

  geom.computeVertexNormals();
  const norm = geom.getAttribute('normal') as THREE.BufferAttribute;
  const nArr = norm.array as Float32Array;
  const colors = new Float32Array(pos.count * 3);
  for (let v = 0; v < pos.count; v++) {
    const vx = arr[v * 3];
    const vy = arr[v * 3 + 1];
    const vz = arr[v * 3 + 2];
    const ny = nArr[v * 3 + 1];
    const hT = clamp((vy + 0.28) / Math.max(0.25, ry * 1.45), 0, 1);
    const slopeShade = clamp(0.84 + ny * 0.18, 0.72, 1.08);
    const micro = 0.94 + Math.sin(vx * 5.2 + vz * 4.7 + p3) * 0.06;
    const lum = clamp((0.56 + hT * 0.50) * slopeShade * micro, 0.48, 1.12);
    colors[v * 3] = lum;
    colors[v * 3 + 1] = lum * 0.99;
    colors[v * 3 + 2] = lum * 0.96;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geom;
}

/**
 * Natural Multi-Boulder Rock Outcrop (`buildLayeredOutcropGeo()`):
 * 3 interlocking organically sculpted boulders (180 tris total, non-indexed, rooted down to <= -0.26m)
 * with darker base soil AO and sunlit upper facets, colored in neutral white/light-grey
 * so `setColorAt` can tint each outcrop ~55% local Esri satellite pixel color + 45% neutral stone.
 */
export function buildLayeredOutcropGeo(seed = 809): THREE.BufferGeometry {
  const specs: Array<{
    rx: number;
    ry: number;
    rz: number;
    cx: number;
    cy: number;
    cz: number;
    yaw: number;
    tiltX: number;
    tiltZ: number;
    detail: 0 | 1;
    roughness: number;
  }> = [
    // Primary wide rounded-angular boulder deeply rooted into soil
    {
      rx: 1.02,
      ry: 0.62,
      rz: 0.80,
      cx: -0.06,
      cy: 0.12,
      cz: 0.04,
      yaw: 0.34,
      tiltX: 0.06,
      tiltZ: -0.08,
      detail: 1,
      roughness: 0.25,
    },
    // Secondary shoulder stone nestling against the main boulder
    {
      rx: 0.68,
      ry: 0.48,
      rz: 0.58,
      cx: 0.46,
      cy: 0.18,
      cz: -0.22,
      yaw: 1.42,
      tiltX: -0.10,
      tiltZ: 0.11,
      detail: 1,
      roughness: 0.27,
    },
    // Third low flank cobble anchoring the cluster edge
    {
      rx: 0.52,
      ry: 0.34,
      rz: 0.44,
      cx: -0.58,
      cy: -0.02,
      cz: -0.26,
      yaw: 2.38,
      tiltX: 0.09,
      tiltZ: 0.12,
      detail: 0,
      roughness: 0.22,
    },
  ];

  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const lobe = buildOrganicBoulderLobe(
      sp.rx,
      sp.ry,
      sp.rz,
      0,
      seed + i * 41,
      sp.detail,
      sp.roughness
    );
    lobe.rotateX(sp.tiltX);
    lobe.rotateZ(sp.tiltZ);
    lobe.rotateY(sp.yaw);
    lobe.translate(sp.cx, sp.cy, sp.cz);
    parts.push(lobe);
  }

  const geom = mergeNonIndexedGeometries(parts);
  geom.computeBoundingBox();
  if (geom.boundingBox && geom.boundingBox.min.y > -0.26) {
    // Ensure skirt root extends reliably to <= -0.26m for terrain slope embedding
    geom.translate(0, -0.26 - geom.boundingBox.min.y, 0);
    geom.computeBoundingBox();
  }
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Splayed Desert Scrub / Chaparral (`buildDesertScrubGeo(includeWarmYucca = false)`):
 * Irregular wide low-poly desert bush cluster (`0.45m–1.2m` tall, wide splayed shape with
 * baked inner shadow AO), plus an optional spiky yucca/agave rosette accent strictly for
 * warm deserts (`aridityIndex < 12 && meanTempC > 13`).
 */
export function buildDesertScrubGeo(
  includeWarmYucca = false,
  seed = 853
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 4 wide splayed low-profile desert scrub lobes rooted down to y = -0.16m
  const lobeSpecs: Array<{
    rx: number;
    ry: number;
    rz: number;
    x: number;
    y: number;
    z: number;
    rotY: number;
  }> = [
    { rx: 0.92, ry: 0.44, rz: 0.86, x: 0.0, y: 0.28, z: 0.0, rotY: 0.2 },
    { rx: 0.74, ry: 0.38, rz: 0.68, x: 0.52, y: 0.22, z: 0.28, rotY: 1.5 },
    { rx: 0.70, ry: 0.36, rz: 0.72, x: -0.48, y: 0.20, z: 0.24, rotY: 2.9 },
    { rx: 0.66, ry: 0.42, rz: 0.62, x: 0.06, y: 0.34, z: -0.46, rotY: 4.3 },
  ];

  for (let i = 0; i < lobeSpecs.length; i++) {
    const s = lobeSpecs[i];
    const lobe = buildPerturbedLobe(s.rx, s.ry, s.rz, seed + i * 29, 0.22);
    lobe.rotateY(s.rotY);
    lobe.translate(s.x, s.y, s.z);
    parts.push(lobe);
  }

  if (includeWarmYucca) {
    // Spiky yucca / agave rosette blades splaying upward from center
    const bladeCount = 6;
    const bladeTris: number[] = [];
    for (let b = 0; b < bladeCount; b++) {
      const yaw = (b / bladeCount) * Math.PI * 2 + 0.25;
      const ca = Math.cos(yaw);
      const sa = Math.sin(yaw);
      const px = -sa * 0.09;
      const pz = ca * 0.09;
      const tipR = 0.56 + (b % 2) * 0.14;
      const tipY = 0.74 + (b % 2) * 0.22;
      const tipX = ca * tipR;
      const tipZ = sa * tipR;
      bladeTris.push(
        -px,
        0.05,
        -pz,
        px,
        0.05,
        pz,
        tipX,
        tipY,
        tipZ,
        px,
        0.05,
        pz,
        -px,
        0.05,
        -pz,
        tipX,
        tipY,
        tipZ
      );
    }
    const yuccaGeo = new THREE.BufferGeometry();
    yuccaGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bladeTris), 3));
    yuccaGeo.computeVertexNormals();
    parts.push(yuccaGeo);
  }

  return applyVolumetricCanopyAO(mergeNonIndexedGeometries(parts), seed, false);
}

/**
 * Midground Rock-Outcrop + Scrub Silhouette (`buildMidgroundOutcropScrubGeo()`):
 * Ultra-cheap (exactly 18 triangles total) cluster of 3 irregular rounded low mounds
 * (6-sided faceted domes, zero flat-topped trapezoid frustums) for the `55m–280m` carpet.
 */
export function buildMidgroundOutcropScrubGeo(seed = 911): THREE.BufferGeometry {
  const tris: number[] = [];
  const cols: number[] = [];

  const pushColoredTri = (
    ax: number,
    ay: number,
    az: number,
    aLum: number,
    bx: number,
    by: number,
    bz: number,
    bLum: number,
    cx: number,
    cy: number,
    cz: number,
    cLum: number
  ) => {
    tris.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    cols.push(
      aLum,
      aLum * 0.99,
      aLum * 0.96,
      bLum,
      bLum * 0.99,
      bLum * 0.96,
      cLum,
      cLum * 0.99,
      cLum * 0.96
    );
  };

  // 3 irregular low rounded hummock mounds (3 x 6 tris = 18 triangles total)
  const mounds: Array<{
    cx: number;
    cz: number;
    rx: number;
    rz: number;
    h: number;
    apexX: number;
    apexZ: number;
    lum: number;
  }> = [
    { cx: -0.10, cz: 0.04, rx: 1.78, rz: 1.48, h: 0.44, apexX: 0.24, apexZ: -0.14, lum: 0.96 },
    { cx: 1.24, cz: 0.38, rx: 1.32, rz: 1.12, h: 0.30, apexX: -0.16, apexZ: 0.14, lum: 0.89 },
    { cx: -1.22, cz: -0.46, rx: 1.18, rz: 1.04, h: 0.26, apexX: 0.18, apexZ: -0.12, lum: 0.91 },
  ];

  const sides = 6;
  for (let m = 0; m < mounds.length; m++) {
    const md = mounds[m];
    const pts: Array<{ x: number; z: number; lum: number }> = [];
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * Math.PI * 2 + m * 0.55 + seededRand(seed, m * 19 + s * 5) * 0.22;
      const rJit = 0.78 + seededRand(seed, m * 19 + s * 7 + 1) * 0.38;
      pts.push({
        x: md.cx + Math.cos(ang) * md.rx * rJit,
        z: md.cz + Math.sin(ang) * md.rz * rJit,
        lum: md.lum * (0.64 + seededRand(seed, m * 19 + s * 11 + 2) * 0.14),
      });
    }
    for (let s = 0; s < sides; s++) {
      const n = (s + 1) % sides;
      pushColoredTri(
        pts[s].x,
        -0.28,
        pts[s].z,
        pts[s].lum,
        pts[n].x,
        -0.28,
        pts[n].z,
        pts[n].lum,
        md.cx + md.apexX,
        md.h,
        md.cz + md.apexZ,
        Math.min(1.08, md.lum * 1.07)
      );
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cols), 3));
  geom.computeVertexNormals();
  geom.computeBoundingBox();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds paired `{ trunkGeo, foliageGeo }` for any canonical archetype or legacy variant ID.
 */
export function buildPairedTreeGeometry(
  variantOrArchetype: TreeArchetypeId | LegacyTreeVariantId,
  normalOptions?: BroadleafNormalOptions
): PairedTreeGeometry {
  if (variantOrArchetype === 'snowPine') {
    return buildConiferTreeGeometry(461, true);
  }
  const archetype = mapVariantToArchetype(variantOrArchetype);
  switch (archetype) {
    case 'eucalyptus':
      return buildEucalyptusTreeGeometry(657, normalOptions);
    case 'aspen':
      return buildAspenTreeGeometry(505, normalOptions);
    case 'broadleaf':
      return buildBroadleafTreeGeometry(101, normalOptions);
    case 'cypress':
      return buildCypressTreeGeometry(202, normalOptions);
    case 'umbrellaPine':
      return buildUmbrellaPineTreeGeometry(303, normalOptions);
    case 'juniper':
      return buildAridJuniperTreeGeometry(606, normalOptions);
    case 'conifer':
    default:
      return buildConiferTreeGeometry(404, false);
  }
}

// ============================================================================
// Per-Instance Satellite Palette Variation, Natural Lean & GPU Wind Sway
// ============================================================================

/**
 * Selects a base color from the biome's satellite-harmonized palette (or Australian Eucalyptus,
 * Western North American conifer/aspen, or irrigated yard palettes) and applies deterministic
 * per-instance hue/luminance jitter into `outColor` with zero heap allocations.
 */
export function sampleTreeFoliageColor(
  biomeId: SceneryBiomeId,
  seed: number,
  salt: number,
  outColor: THREE.Color,
  isAspen = false,
  isWesternMontane = false,
  isIrrigatedYard = false,
  isAustralia = false
): THREE.Color {
  const palette = isAspen
    ? WESTERN_NA_ASPEN_PALETTE
    : isIrrigatedYard
      ? IRRIGATED_YARD_TREE_PALETTE
      : isAustralia
        ? AUSTRALIA_EUCALYPTUS_PALETTE
        : isWesternMontane
          ? WESTERN_NA_CONIFER_PALETTE
          : (BIOME_SATELLITE_TREE_PALETTES[biomeId] ??
            BIOME_SATELLITE_TREE_PALETTES['french-countryside']);
  const idx = Math.floor(seededRand(seed, salt * 13 + 1) * palette.length) % palette.length;
  outColor.setHex(palette[idx]);

  // Luminance jitter in [-8%, +8%]
  const lumDelta = (seededRand(seed, salt * 13 + 2) - 0.5) * 0.16;
  // Subtle warm/cool tint shift
  const warmShift = (seededRand(seed, salt * 13 + 3) - 0.5) * 0.06;
  const lumMul = 1.0 + lumDelta;

  outColor.r = clamp(outColor.r * lumMul + warmShift * 0.65, 0.05, 1.0);
  outColor.g = clamp(outColor.g * lumMul + warmShift * 0.20, 0.05, 1.0);
  outColor.b = clamp(outColor.b * lumMul - warmShift * 0.55, 0.05, 1.0);
  return outColor;
}

/**
 * Composes a deterministic per-instance transform matrix with:
 * - Random Y-rotation (0..2π)
 * - Subtle natural trunk lean (±2° to ±5.5° along a random horizontal axis)
 * - Non-uniform scale (independent horizontal 0.78-1.35x and vertical 0.72-1.42x scaling,
 *   multiplied by `ageMultiplier` so sapling companions scale down proportionally).
 * Strictly zero heap allocations.
 */
export function composeNaturalTreeMatrix(
  x: number,
  y: number,
  z: number,
  seed: number,
  salt: number,
  outMatrix: THREE.Matrix4,
  ageMultiplier = 1.0
): THREE.Matrix4 {
  const yaw = seededRand(seed, salt * 17 + 1) * Math.PI * 2;
  const leanAzimuth = seededRand(seed, salt * 17 + 2) * Math.PI * 2;
  const leanDeg = 2.0 + seededRand(seed, salt * 17 + 3) * 3.5; // 2.0°..5.5°
  const leanSign = seededRand(seed, salt * 17 + 4) < 0.5 ? -1 : 1;
  const leanRad = leanDeg * DEG_TO_RAD * leanSign;

  const scaleXZ = (0.78 + seededRand(seed, salt * 17 + 5) * 0.57) * ageMultiplier;
  const scaleY = (0.72 + seededRand(seed, salt * 17 + 6) * 0.70) * ageMultiplier;
  // Subtle X/Z crown ellipticity (±6%) so no two trees share circular cross-sections
  const aspectZ = 0.94 + seededRand(seed, salt * 17 + 7) * 0.12;

  _scratchPos.set(x, y, z);
  _scratchYawQuat.setFromAxisAngle(UP_AXIS, yaw);
  _scratchLeanAxis.set(Math.cos(leanAzimuth), 0, Math.sin(leanAzimuth));
  _scratchLeanQuat.setFromAxisAngle(_scratchLeanAxis, leanRad);
  _scratchLeanQuat.multiply(_scratchYawQuat);
  _scratchScale.set(scaleXZ, scaleY, scaleXZ * aspectZ);

  return outMatrix.compose(_scratchPos, _scratchLeanQuat, _scratchScale);
}

const BAYER4_DITHER_FN_GLSL = /* glsl */ `
float vpBayer4x4(vec2 fragCoord) {
  float x = mod(floor(fragCoord.x), 4.0);
  float y = mod(floor(fragCoord.y), 4.0);
  float m0 = 0.0;
  if (y < 0.5) {
    m0 = x < 0.5 ? 0.0 : (x < 1.5 ? 8.0 : (x < 2.5 ? 2.0 : 10.0));
  } else if (y < 1.5) {
    m0 = x < 0.5 ? 12.0 : (x < 1.5 ? 4.0 : (x < 2.5 ? 14.0 : 6.0));
  } else if (y < 2.5) {
    m0 = x < 0.5 ? 3.0 : (x < 1.5 ? 11.0 : (x < 2.5 ? 1.0 : 9.0));
  } else {
    m0 = x < 0.5 ? 15.0 : (x < 1.5 ? 7.0 : (x < 2.5 ? 13.0 : 5.0));
  }
  return (m0 + 0.5) / 16.0;
}
`;

/**
 * Attaches a lightweight zero-CPU vertex-shader foliage breeze (`onBeforeCompile`)
 * to a `MeshLambertMaterial` driven by a shared `uTime` uniform.
 * Supports:
 * - Smooth vertex scale-to-zero fade (`fadeStartM`/`fadeEndM` or live uniforms)
 * - Optional opaque 4x4 Bayer screen-door distance dither in the fragment shader
 *   (keeps `transparent: false` so Early-Z and depth writes remain intact).
 */
export function attachFoliageWindShader(
  material: THREE.MeshLambertMaterial,
  timeUniform: { value: number },
  cacheKey = 'tree-foliage-wind-v2',
  options?: {
    swayStartY?: number;
    swayStrength?: number;
    trunkUvBypass?: boolean;
    cameraPosUniform?: { value: THREE.Vector3 };
    fadeStartM?: number;
    fadeEndM?: number;
    fadeStartUniform?: { value: number };
    fadeEndUniform?: { value: number };
    ditherStartUniform?: { value: number };
    ditherEndUniform?: { value: number };
  }
): void {
  const swayStartY = options?.swayStartY ?? 1.8;
  const swayStrength = options?.swayStrength ?? 1.0;
  const trunkUvBypass = Boolean(options?.trunkUvBypass);
  const cameraPosUniform = options?.cameraPosUniform;
  const fadeStartUniform = options?.fadeStartUniform;
  const fadeEndUniform = options?.fadeEndUniform;
  const fadeStartM = options?.fadeStartM;
  const fadeEndM = options?.fadeEndM;
  const hasUniformFade = Boolean(cameraPosUniform && fadeStartUniform && fadeEndUniform);
  const hasStaticFade =
    !hasUniformFade &&
    Boolean(cameraPosUniform) &&
    typeof fadeStartM === 'number' &&
    typeof fadeEndM === 'number' &&
    fadeEndM > fadeStartM;
  const hasDistanceFade = hasUniformFade || hasStaticFade;
  const ditherStartUniform = options?.ditherStartUniform;
  const ditherEndUniform = options?.ditherEndUniform;
  const hasDitherFade = Boolean(cameraPosUniform && ditherStartUniform && ditherEndUniform);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    if ((hasDistanceFade || hasDitherFade) && cameraPosUniform) {
      shader.uniforms.uCamPos = cameraPosUniform;
    }
    if (hasUniformFade && fadeStartUniform && fadeEndUniform) {
      shader.uniforms.uFadeStartM = fadeStartUniform;
      shader.uniforms.uFadeEndM = fadeEndUniform;
    }
    if (hasDitherFade && ditherStartUniform && ditherEndUniform) {
      shader.uniforms.uDitherStartM = ditherStartUniform;
      shader.uniforms.uDitherEndM = ditherEndUniform;
    }

    let uniformDecl = `uniform float uTime;\n`;
    if (hasDistanceFade || hasDitherFade) {
      uniformDecl += `uniform vec3 uCamPos;\n`;
    }
    if (hasUniformFade) {
      uniformDecl += `uniform float uFadeStartM;\nuniform float uFadeEndM;\n`;
    }
    if (hasDitherFade) {
      uniformDecl += `varying float vDitherCamDist;\n`;
    }

    let fadeSnippet = '';
    if (hasDistanceFade) {
      const fadeStartExpr = hasUniformFade ? 'uFadeStartM' : fadeStartM!.toFixed(1);
      const fadeEndExpr = hasUniformFade ? 'max(uFadeStartM + 1.0, uFadeEndM)' : fadeEndM!.toFixed(1);
      fadeSnippet = `
        float instFade = 1.0;
        #ifdef USE_INSTANCING
          vec3 instWorldPos = instanceMatrix[3].xyz;
          float camDist = length(instWorldPos - uCamPos);
          instFade = 1.0 - smoothstep(${fadeStartExpr}, ${fadeEndExpr}, camDist);
        #endif
        if (instFade <= 0.002) {
          transformed = vec3(0.0);
        } else {
          transformed *= instFade;`;
    }

    const fadeClose = hasDistanceFade ? `\n        }` : '';
    const ditherVertAssign = hasDitherFade
      ? `\n        vec3 _ditherWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #ifdef USE_INSTANCING
          _ditherWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #endif
        vDitherCamDist = length(_ditherWorldPos - uCamPos);`
      : '';

    shader.vertexShader =
      uniformDecl +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>${fadeSnippet}
        float crownFlex = clamp((position.y - ${swayStartY.toFixed(2)}) * ${(0.24 * swayStrength).toFixed(3)}, 0.0, 1.0);
        if (crownFlex > 0.0) {
          vec2 worldAnchor = vec2(0.0);
          #ifdef USE_INSTANCING
            worldAnchor = instanceMatrix[3].xz;
          #endif
          float phase = uTime * 1.35 + worldAnchor.x * 0.17 + worldAnchor.y * 0.13;
          float gust = sin(phase) * 0.095 + cos(phase * 0.63 + position.x * 0.8) * 0.045;
          transformed.x += gust * crownFlex;
          transformed.z += sin(phase * 0.82 + position.z * 0.7) * 0.075 * crownFlex;
        }${fadeClose}${ditherVertAssign}`
      );
    if (hasDitherFade) {
      shader.fragmentShader =
        `uniform float uDitherStartM;\nuniform float uDitherEndM;\nvarying float vDitherCamDist;\n` +
        BAYER4_DITHER_FN_GLSL +
        shader.fragmentShader.replace(
          '#include <alphatest_fragment>',
          `#include <alphatest_fragment>
          if (vDitherCamDist > uDitherStartM) {
            float ditherKeep = 1.0 - smoothstep(uDitherStartM, max(uDitherStartM + 1.0, uDitherEndM), vDitherCamDist);
            if (ditherKeep <= 0.001 || vpBayer4x4(gl_FragCoord.xy) > ditherKeep) discard;
          }`
        );
    }
    if (trunkUvBypass) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          if (vMapUv.x >= 0.0) {
            vec4 sampledDiffuseColor = texture2D( map, vMapUv );
            #ifdef DECODE_VIDEO_TEXTURE
              sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
            #endif
            diffuseColor *= sampledDiffuseColor;
          }
        #endif`
      );
    }
  };
  material.customProgramCacheKey = () =>
    `${cacheKey}-${trunkUvBypass ? 'trk' : 'leaf'}-${hasUniformFade ? 'ufade' : hasStaticFade ? `fade${Math.round(fadeStartM!)}_${Math.round(fadeEndM!)}` : 'nofade'}-${hasDitherFade ? 'bayer4' : 'nodith'}`;
}

/**
 * Attaches an opaque 4x4 Bayer screen-door distance crossfade to a plain MeshLambertMaterial
 * (without existing custom `onBeforeCompile` hooks). Preserves `transparent: false` and Early-Z
 * while fading outer props/trunks cleanly inside the horizon fog band.
 */
export function attachDistanceDitherShader(
  material: THREE.MeshLambertMaterial,
  cameraPosUniform: { value: THREE.Vector3 },
  ditherStartUniform: { value: number },
  ditherEndUniform: { value: number },
  cacheKey = 'opaque-dither-bayer4'
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCamPos = cameraPosUniform;
    shader.uniforms.uDitherStartM = ditherStartUniform;
    shader.uniforms.uDitherEndM = ditherEndUniform;

    shader.vertexShader =
      `uniform vec3 uCamPos;\nvarying float vDitherCamDist;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 _ditherWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #ifdef USE_INSTANCING
          _ditherWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #endif
        vDitherCamDist = length(_ditherWorldPos - uCamPos);`
      );

    shader.fragmentShader =
      `uniform float uDitherStartM;\nuniform float uDitherEndM;\nvarying float vDitherCamDist;\n` +
      BAYER4_DITHER_FN_GLSL +
      shader.fragmentShader.replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        if (vDitherCamDist > uDitherStartM) {
          float ditherKeep = 1.0 - smoothstep(uDitherStartM, max(uDitherStartM + 1.0, uDitherEndM), vDitherCamDist);
          if (ditherKeep <= 0.001 || vpBayer4x4(gl_FragCoord.xy) > ditherKeep) discard;
        }`
      );
  };
  material.customProgramCacheKey = () => `${cacheKey}-bayer4`;
}

// Pre-parsed alpine conifer palette colors for zero-GC per-instance tinting
const CONIFER_PALETTE_COLORS: readonly THREE.Color[] =
  CONIFER_STYLE_TUNING.foliagePaletteHexes.map((hex) => new THREE.Color(hex));

/**
 * Deterministically samples a deep alpine conifer foliage color from
 * `CONIFER_STYLE_TUNING.foliagePaletteHexes` with ±10% brightness jitter
 * into `outColor` (zero heap allocations). Bark vertices remain unaffected
 * because the conifer shader masks instance color by `aFoliageMask`.
 */
export function sampleConiferFoliageColor(
  seed: number,
  salt: number,
  outColor: THREE.Color
): THREE.Color {
  const idx =
    Math.floor(seededRand(seed, salt * 17 + 5) * CONIFER_PALETTE_COLORS.length) %
    CONIFER_PALETTE_COLORS.length;
  outColor.copy(CONIFER_PALETTE_COLORS[idx]);

  const jitter = CONIFER_STYLE_TUNING.brightnessJitter;
  const brightMul = 1.0 + (seededRand(seed, salt * 17 + 9) * 2.0 - 1.0) * jitter;
  outColor.r = clamp(outColor.r * brightMul, 0.01, 1.0);
  outColor.g = clamp(outColor.g * brightMul, 0.01, 1.0);
  outColor.b = clamp(outColor.b * brightMul, 0.01, 1.0);
  return outColor;
}

/**
 * Creates a single opaque `MeshLambertMaterial` (`transparent: false`, `alphaTest: 0`,
 * `depthWrite: true`, `side: THREE.FrontSide`) for stylized 1-draw-call conifers:
 * - Masks `instanceColor` strictly to foliage vertices (`aFoliageMask = 1.0`), leaving bark untouched.
 * - Distance-gated vertex wind sway ONLY on upper/outer foliage, smoothly fading to 0.0 beyond 50m.
 * - Smooth vertex scale-to-zero horizon pop-in fade across the last 45m before `uFadeEnd` (no discard/overdraw).
 * - Wrap diffuse lighting (`wrapFactor = 0.35`), cool forest-green/pine-teal ambient shadow floor,
 *   and subtle warm sun-through-needles silhouette rim highlight.
 */
export function createOpaqueConiferMaterial(
  timeUniform: { value: number },
  fadeUniforms: DistanceFadeUniforms,
  cacheKey = 'stylized-conifer-opaque-v1',
  lodCrossFade?: TreeLodCrossFadeUniforms
): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    transparent: false,
    alphaTest: 0,
    depthWrite: true,
    side: THREE.FrontSide,
    vertexColors: true,
    flatShading: false,
    fog: true,
  });

  const shadowFloorVec = new THREE.Vector3(
    CONIFER_STYLE_TUNING.coolShadowFloor[0],
    CONIFER_STYLE_TUNING.coolShadowFloor[1],
    CONIFER_STYLE_TUNING.coolShadowFloor[2]
  );

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uConiferFadeEnd = fadeUniforms.uFadeEnd;
    shader.uniforms.uConiferJitterM = fadeUniforms.uJitterM;
    shader.uniforms.uConiferPopInSpan = { value: CONIFER_STYLE_TUNING.popInFadeSpanM };
    shader.uniforms.uConiferSwayFadeStart = { value: CONIFER_STYLE_TUNING.swayFadeStartDistM };
    shader.uniforms.uConiferSwayCutoff = { value: CONIFER_STYLE_TUNING.swayCutoffDistM };
    shader.uniforms.uConiferWrap = { value: CONIFER_STYLE_TUNING.wrapLightingFactor };
    shader.uniforms.uConiferSunRim = { value: CONIFER_STYLE_TUNING.sunRimStrength };
    shader.uniforms.uConiferShadowFloor = { value: shadowFloorVec };
    if (lodCrossFade) {
      shader.uniforms.uTreeLodV2Enabled = lodCrossFade.uTreeLodV2Enabled;
      shader.uniforms.uTreeLodFullM = lodCrossFade.uTreeLodFullM;
      shader.uniforms.uTreeLodCrossM = lodCrossFade.uTreeLodCrossM;
    }

    const lodVertDecls = lodCrossFade
      ? `uniform float uTreeLodV2Enabled;\nuniform float uTreeLodFullM;\nuniform float uTreeLodCrossM;\nvarying float vConiferDetailedShare;\n`
      : '';
    const lodVertCalc = lodCrossFade
      ? `vConiferDetailedShare = 1.0 - clamp( ( _cfCamDist - uTreeLodFullM ) / max( 0.001, uTreeLodCrossM ), 0.0, 1.0 );
          float _cfInstScale = uTreeLodV2Enabled >= 0.5
            ? ( vConiferDetailedShare <= 0.0 ? 0.0 : 1.0 )
            : ( 1.0 - smoothstep( _cfFadeStart, _cfFadeEnd, _cfCamDist ) );`
      : `float _cfInstScale = 1.0 - smoothstep( _cfFadeStart, _cfFadeEnd, _cfCamDist );`;

    shader.vertexShader =
      `attribute float aFoliageMask;\n` +
      `varying float vFoliageMask;\n` +
      `uniform float uTime;\n` +
      `uniform float uConiferFadeEnd;\n` +
      `uniform float uConiferJitterM;\n` +
      `uniform float uConiferPopInSpan;\n` +
      `uniform float uConiferSwayFadeStart;\n` +
      `uniform float uConiferSwayCutoff;\n` +
      lodVertDecls +
      shader.vertexShader
        .replace(
          '#include <color_vertex>',
          `#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
            vColor = vec4( 1.0 );
          #endif
          #ifdef USE_COLOR_ALPHA
            vColor *= color;
          #elif defined( USE_COLOR )
            vColor.rgb *= color;
          #endif
          #ifdef USE_INSTANCING_COLOR
            vColor.rgb = mix( vColor.rgb, vColor.rgb * instanceColor.rgb, aFoliageMask );
          #endif
          #ifdef USE_BATCHING_COLOR
            vColor *= getBatchingColor( getIndirectIndex( gl_DrawID ) );
          #endif
          vFoliageMask = aFoliageMask;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vec4 _cfOriginLocal = vec4( 0.0, 0.0, 0.0, 1.0 );
          #ifdef USE_INSTANCING
            _cfOriginLocal = instanceMatrix * _cfOriginLocal;
          #endif
          vec3 _cfOriginWorld = ( modelMatrix * _cfOriginLocal ).xyz;
          float _cfHash = fract( sin( dot( _cfOriginWorld.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
          float _cfJitter = ( _cfHash * 2.0 - 1.0 ) * uConiferJitterM;
          float _cfCamDist = length( _cfOriginWorld - cameraPosition );
          float _cfFadeEnd = max( 40.0, uConiferFadeEnd + _cfJitter );
          float _cfFadeStart = max( 0.0, _cfFadeEnd - uConiferPopInSpan );
          ${lodVertCalc}
          if ( _cfInstScale <= 0.002 ) {
            transformed = vec3( 0.0 );
          } else {
            float _cfSwayDistFade = 1.0 - smoothstep( uConiferSwayFadeStart, uConiferSwayCutoff, _cfCamDist );
            if ( aFoliageMask > 0.5 && _cfSwayDistFade > 0.001 ) {
              float _cfCrownFlex = clamp( ( position.y - 1.40 ) * 0.16, 0.0, 1.0 );
              float _cfRadialFlex = clamp( length( position.xz ) * 0.42 + 0.35, 0.35, 1.25 );
              float _cfFlex = _cfCrownFlex * _cfRadialFlex * _cfSwayDistFade * aFoliageMask;
              float _cfPhase = uTime * 1.42 + _cfOriginWorld.x * 0.19 + _cfOriginWorld.z * 0.15;
              float _cfGustX = sin( _cfPhase ) * 0.085 + cos( _cfPhase * 0.67 + position.y * 0.45 ) * 0.038;
              float _cfGustZ = sin( _cfPhase * 0.83 + position.z * 0.65 ) * 0.068;
              transformed.x += _cfGustX * _cfFlex;
              transformed.z += _cfGustZ * _cfFlex;
            }
            transformed *= _cfInstScale;
          }`
        );

    let nextFrag =
      `varying float vFoliageMask;\n` +
      `uniform float uConiferWrap;\n` +
      `uniform float uConiferSunRim;\n` +
      `uniform vec3 uConiferShadowFloor;\n` +
      (lodCrossFade
        ? `uniform float uTreeLodV2Enabled;\nvarying float vConiferDetailedShare;\n` +
          PORTABLE_BAYER4_GLSL
        : '') +
      shader.fragmentShader.replace(
        '#include <lights_lambert_pars_fragment>',
        `varying vec3 vViewPosition;
        struct LambertMaterial {
          vec3 diffuseColor;
          float specularStrength;
        };
        void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
          float rawDotNL = dot( geometryNormal, directLight.direction );
          float wrapDotNL = max( 0.0, ( rawDotNL + uConiferWrap ) / ( 1.0 + uConiferWrap ) );
          vec3 irradiance = wrapDotNL * directLight.color;
          reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
          float rimFresnel = pow( 1.0 - saturate( dot( geometryNormal, geometryViewDir ) ), 2.25 );
          float sunRimGate = saturate( rawDotNL * 0.55 + 0.45 ) * rimFresnel * vFoliageMask;
          vec3 warmNeedleRim = vec3( 1.12, 1.04, 0.76 );
          reflectedLight.directDiffuse += ( sunRimGate * uConiferSunRim ) * directLight.color * warmNeedleRim * BRDF_Lambert( material.diffuseColor );
        }
        void RE_IndirectDiffuse_Lambert( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
          vec3 coolAlpineFloor = uConiferShadowFloor * PI * mix( 0.50, 1.0, vFoliageMask );
          vec3 liftedIrradiance = max( irradiance, coolAlpineFloor ) + coolAlpineFloor * ( 0.35 * vFoliageMask );
          reflectedLight.indirectDiffuse += liftedIrradiance * BRDF_Lambert( material.diffuseColor );
        }
        #define RE_Direct RE_Direct_Lambert
        #define RE_IndirectDiffuse RE_IndirectDiffuse_Lambert`
      );

    if (lodCrossFade) {
      nextFrag = nextFrag.replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if ( uTreeLodV2Enabled >= 0.5 ) {
          if ( vConiferDetailedShare <= 0.001 ) discard;
          if ( vConiferDetailedShare < 0.999 && dfBayer4x4( gl_FragCoord.xy ) >= vConiferDetailedShare ) discard;
        }`
      );
    }

    shader.fragmentShader = nextFrag;
  };

  material.customProgramCacheKey = () => (lodCrossFade ? `${cacheKey}|lodcf-v2` : cacheKey);
  return material;
}
