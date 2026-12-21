/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { SceneryBiomeId } from '../types.ts';
import type { FoliageTextureFamily } from './foliageTextures3d.ts';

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
  const radialSides = 6;
  const ringHeights: number[] = [
    -1.4,
    -0.42,
    0.0,
    height * 0.25,
    height * 0.52,
    height * 0.78,
    height,
  ];
  const ringRadii: number[] = [
    baseRadius * 1.62, // Wide flared root skirt at -1.4m
    baseRadius * 1.24,
    baseRadius,
    baseRadius + (topRadius - baseRadius) * 0.28,
    baseRadius + (topRadius - baseRadius) * 0.56,
    baseRadius + (topRadius - baseRadius) * 0.82,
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

  // Add 2-3 angled upper fork limbs
  const branchSides = 5;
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

    const segs = 2;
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

/**
 * Builds a volumetric cloud of crossed, organically tilted alpha-cutout botanical leaf-cluster cards.
 * Each cluster uses 3 intersecting quads (6 non-indexed triangles) with UVs in [0..1] and smooth
 * spherical outward-upward normals so crossed cards shade softly like real sunlit leaf sprays
 * without harsh planar X-seams.
 */
function buildAlphaLeafClusterGeo(
  clusters: readonly LeafClusterCardSpec[],
  seed: number,
  snowTipped = false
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

  const cardsPerCluster = 3;
  const totalVerts = clusters.length * cardsPerCluster * 6;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let pOff = 0;
  let uOff = 0;
  const pushVert = (vx: number, vy: number, vz: number, uCoord: number, vCoord: number) => {
    pos[pOff] = vx;
    pos[pOff + 1] = vy;
    pos[pOff + 2] = vz;

    // Spherical outward normal biased upward for warm sky-bounce shading across crossed cards
    let nx = vx - crownCx;
    let ny = (vy - crownCy) * 0.85 + 0.55;
    let nz = vz - crownCz;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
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
      const yaw = baseYaw + (k * Math.PI) / cardsPerCluster + (seededRand(seed, salt + 1) - 0.5) * 0.28;
      // Third card tilts flatter (umbrella/canopy cap) so overhead and low angles both stay lush
      const pitch =
        k === 2
          ? 0.72 + (seededRand(seed, salt + 2) - 0.5) * 0.32 + tiltBias * 0.35
          : (seededRand(seed, salt + 2) - 0.5) * 0.45 + tiltBias * (k === 0 ? 0.45 : -0.35);

      const hw = c.radiusXZ * (0.94 + seededRand(seed, salt + 3) * 0.16);
      const hh = c.radiusY * (0.92 + seededRand(seed, salt + 4) * 0.18);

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

      pushVert(x00, y00, z00, u0, 0);
      pushVert(x10, y10, z10, u1, 0);
      pushVert(x11, y11, z11, u1, 1);

      pushVert(x00, y00, z00, u0, 0);
      pushVert(x11, y11, z11, u1, 1);
      pushVert(x01, y01, z01, u0, 1);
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
export function buildBroadleafTreeGeometry(seed = 101): PairedTreeGeometry {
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
    // Inner core & crown dome
    { x: 0.10, y: 5.05, z: -0.06, radiusXZ: 1.85, radiusY: 1.48 },
    { x: -0.28, y: 5.95, z: 0.16, radiusXZ: 1.55, radiusY: 1.28 },
    { x: 0.42, y: 5.62, z: -0.46, radiusXZ: 1.48, radiusY: 1.22 },
    // Lower spreading bough clusters
    { x: 1.38, y: 4.02, z: 0.52, radiusXZ: 1.58, radiusY: 1.24 },
    { x: -1.32, y: 3.88, z: 0.64, radiusXZ: 1.54, radiusY: 1.22 },
    { x: -0.34, y: 4.14, z: -1.38, radiusXZ: 1.52, radiusY: 1.20 },
    { x: 0.92, y: 4.22, z: -1.04, radiusXZ: 1.44, radiusY: 1.18 },
    { x: 0.45, y: 3.78, z: 1.26, radiusXZ: 1.42, radiusY: 1.14 },
    { x: -1.14, y: 4.46, z: -0.68, radiusXZ: 1.46, radiusY: 1.18 },
    // Mid-upper shoulder sprays
    { x: 1.06, y: 5.08, z: 0.24, radiusXZ: 1.38, radiusY: 1.16 },
    { x: -0.92, y: 5.18, z: 0.36, radiusXZ: 1.34, radiusY: 1.14 },
    { x: -0.12, y: 5.26, z: -0.96, radiusXZ: 1.32, radiusY: 1.12 },
    { x: 0.22, y: 6.38, z: -0.10, radiusXZ: 1.18, radiusY: 1.04 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
  return { trunkGeo, foliageGeo };
}

/**
 * 1b. Australian Eucalyptus / Gum Tree (`buildEucalyptusTreeGeometry()`):
 * Tall, graceful open-crowned South Australian / Adelaide Hills gum tree with pale
 * creamy-silver peeling bark, high-forking wide limbs, and feathery pendulous leaf clusters
 * that let sunlit summer sky shine through the branches.
 */
export function buildEucalyptusTreeGeometry(seed = 657): PairedTreeGeometry {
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

  // Open, asymmetric, multi-tiered airy gum foliage clusters perched on high limbs (y = 4.6m..9.8m)
  const clusters: LeafClusterCardSpec[] = [
    // Limb 1 outer & mid feathery droop
    { x: 1.85, y: 5.85, z: 0.82, radiusXZ: 1.85, radiusY: 1.42, tiltBias: 0.24 },
    { x: 1.15, y: 6.55, z: 0.46, radiusXZ: 1.62, radiusY: 1.32, tiltBias: 0.28 },
    // Limb 2 sweeping opposite spray
    { x: -1.52, y: 6.32, z: 1.48, radiusXZ: 1.82, radiusY: 1.40, tiltBias: 0.22 },
    { x: -0.95, y: 6.95, z: 0.85, radiusXZ: 1.56, radiusY: 1.28, tiltBias: 0.26 },
    // Limb 3 back-side open tier
    { x: -1.18, y: 6.82, z: -1.56, radiusXZ: 1.76, radiusY: 1.36, tiltBias: 0.25 },
    { x: -0.58, y: 7.42, z: -0.88, radiusXZ: 1.48, radiusY: 1.24, tiltBias: 0.28 },
    // Limb 4 & sunlit upper gum crest
    { x: 1.12, y: 7.56, z: -1.18, radiusXZ: 1.68, radiusY: 1.34, tiltBias: 0.26 },
    { x: 0.28, y: 7.95, z: 0.18, radiusXZ: 1.92, radiusY: 1.46, tiltBias: 0.30 },
    { x: -0.55, y: 8.38, z: 0.45, radiusXZ: 1.54, radiusY: 1.26, tiltBias: 0.28 },
    { x: 0.72, y: 8.58, z: -0.32, radiusXZ: 1.48, radiusY: 1.22, tiltBias: 0.30 },
    { x: 0.12, y: 9.15, z: -0.05, radiusXZ: 1.38, radiusY: 1.16, tiltBias: 0.32 },
    // Lower wispy hanging sub-bough
    { x: 0.88, y: 5.12, z: -0.62, radiusXZ: 1.35, radiusY: 1.15, tiltBias: 0.20 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
  return { trunkGeo, foliageGeo };
}

/**
 * 2. Cypress (Mediterranean / Tuscan Cypress):
 * Short sturdy base trunk supporting stacked feathery columnar foliage clusters
 * that bulge gently in the lower-middle third and taper to a soft tip.
 */
export function buildCypressTreeGeometry(seed = 202): PairedTreeGeometry {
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
    { x: 0.02, y: 2.25, z: -0.02, radiusXZ: 1.02, radiusY: 1.18, tiltBias: 0.12 },
    { x: 0.06, y: 3.25, z: 0.04, radiusXZ: 1.18, radiusY: 1.30, tiltBias: 0.12 },
    { x: -0.05, y: 4.35, z: 0.05, radiusXZ: 1.14, radiusY: 1.32, tiltBias: 0.12 },
    { x: 0.05, y: 5.45, z: -0.04, radiusXZ: 0.98, radiusY: 1.22, tiltBias: 0.10 },
    { x: 0.08, y: 6.48, z: 0.02, radiusXZ: 0.78, radiusY: 1.08, tiltBias: 0.10 },
    { x: 0.11, y: 7.36, z: -0.03, radiusXZ: 0.56, radiusY: 0.92, tiltBias: 0.08 },
    { x: 0.12, y: 8.02, z: -0.02, radiusXZ: 0.36, radiusY: 0.68, tiltBias: 0.06 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
  return { trunkGeo, foliageGeo };
}

/**
 * 3. Umbrella Pine (Mediterranean / Coastal Stone Pine):
 * Slightly leaning bare lower trunk splitting into 3 spreading upper limbs supporting
 * a wide flat-topped parasol crown of feathery alpha-textured Mediterranean pine clusters.
 */
export function buildUmbrellaPineTreeGeometry(seed = 303): PairedTreeGeometry {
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
    { x: 1.55, y: 5.05, z: 0.38, radiusXZ: 1.72, radiusY: 0.88, tiltBias: 0.55 },
    { x: -1.16, y: 4.98, z: 1.18, radiusXZ: 1.66, radiusY: 0.86, tiltBias: 0.55 },
    { x: -0.98, y: 5.10, z: -1.24, radiusXZ: 1.62, radiusY: 0.85, tiltBias: 0.55 },
    { x: 1.02, y: 5.16, z: -1.10, radiusXZ: 1.58, radiusY: 0.84, tiltBias: 0.55 },
    { x: 0.22, y: 5.02, z: 1.48, radiusXZ: 1.52, radiusY: 0.82, tiltBias: 0.55 },
    { x: -1.58, y: 5.14, z: -0.14, radiusXZ: 1.52, radiusY: 0.84, tiltBias: 0.55 },
    { x: 0.28, y: 5.58, z: -0.14, radiusXZ: 1.88, radiusY: 0.92, tiltBias: 0.58 },
    { x: -0.58, y: 5.52, z: 0.38, radiusXZ: 1.62, radiusY: 0.88, tiltBias: 0.58 },
    { x: 0.18, y: 6.02, z: 0.08, radiusXZ: 1.68, radiusY: 0.86, tiltBias: 0.60 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
  return { trunkGeo, foliageGeo };
}

/**
 * 4. Conifer (Alpine / Nordic Spruce & Pine):
 * Tapered trunk supporting layered horizontal/drooping feathered pine-bough clusters
 * tapering organically to a soft spruce apex.
 */
export function buildConiferTreeGeometry(
  seed = 404,
  snowTipped = false
): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    4.8,
    0.32,
    0.12,
    0.12,
    -0.08,
    [
      {
        startFrac: 0.35,
        length: 1.15,
        radiusBottom: 0.12,
        radiusTop: 0.05,
        yawRad: 0.6,
        tiltRad: 1.18,
      },
      {
        startFrac: 0.52,
        length: 0.95,
        radiusBottom: 0.10,
        radiusTop: 0.04,
        yawRad: 2.8,
        tiltRad: 1.12,
      },
      {
        startFrac: 0.68,
        length: 0.78,
        radiusBottom: 0.09,
        radiusTop: 0.04,
        yawRad: 4.9,
        tiltRad: 1.05,
      },
    ],
    0x4d3625,
    0x694b35
  );

  const clusters: LeafClusterCardSpec[] = [
    // Lower broad bough skirt (y = 2.0..2.8m)
    { x: 1.18, y: 2.25, z: 0.35, radiusXZ: 1.52, radiusY: 0.98, tiltBias: 0.42 },
    { x: -0.96, y: 2.18, z: 0.82, radiusXZ: 1.50, radiusY: 0.96, tiltBias: 0.42 },
    { x: -0.32, y: 2.30, z: -1.18, radiusXZ: 1.48, radiusY: 0.96, tiltBias: 0.42 },
    { x: 0.56, y: 2.48, z: -0.92, radiusXZ: 1.42, radiusY: 0.94, tiltBias: 0.42 },
    // Mid-lower boughs (y = 3.3..4.0m)
    { x: -1.04, y: 3.45, z: -0.35, radiusXZ: 1.38, radiusY: 0.95, tiltBias: 0.40 },
    { x: 0.94, y: 3.55, z: 0.56, radiusXZ: 1.34, radiusY: 0.94, tiltBias: 0.40 },
    { x: 0.12, y: 3.62, z: -0.98, radiusXZ: 1.32, radiusY: 0.92, tiltBias: 0.40 },
    { x: -0.22, y: 3.50, z: 0.96, radiusXZ: 1.34, radiusY: 0.92, tiltBias: 0.40 },
    // Mid-upper whorls (y = 4.6..5.8m)
    { x: 0.68, y: 4.82, z: -0.46, radiusXZ: 1.24, radiusY: 0.92, tiltBias: 0.36 },
    { x: -0.66, y: 4.92, z: 0.48, radiusXZ: 1.22, radiusY: 0.90, tiltBias: 0.36 },
    { x: 0.04, y: 5.55, z: 0.04, radiusXZ: 1.32, radiusY: 0.98, tiltBias: 0.34 },
    // Upper tapered leader & spire (y = 6.3..8.1m)
    { x: -0.22, y: 6.42, z: -0.18, radiusXZ: 1.05, radiusY: 0.94, tiltBias: 0.28 },
    { x: 0.16, y: 7.22, z: 0.12, radiusXZ: 0.82, radiusY: 0.88, tiltBias: 0.22 },
    { x: 0.04, y: 7.92, z: 0.02, radiusXZ: 0.56, radiusY: 0.78, tiltBias: 0.16 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, snowTipped);
  return { trunkGeo, foliageGeo };
}

/**
 * 5. Quaking Aspen (Populus tremuloides - Western North American Montane):
 * Tall, slender pale silver-white barked trunk with dark base scar shading,
 * supporting an airy high-set crown of fluttering sunlit leaf-cluster cards.
 */
export function buildAspenTreeGeometry(seed = 505): PairedTreeGeometry {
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
    { x: 0.08, y: 5.35, z: -0.05, radiusXZ: 1.48, radiusY: 1.36 },
    { x: 0.92, y: 4.35, z: 0.36, radiusXZ: 1.24, radiusY: 1.15 },
    { x: -0.84, y: 4.24, z: 0.44, radiusXZ: 1.22, radiusY: 1.12 },
    { x: -0.20, y: 4.58, z: -0.92, radiusXZ: 1.18, radiusY: 1.14 },
    { x: 0.62, y: 5.20, z: -0.62, radiusXZ: 1.16, radiusY: 1.12 },
    { x: -0.68, y: 5.45, z: -0.26, radiusXZ: 1.14, radiusY: 1.14 },
    { x: 0.52, y: 5.95, z: -0.38, radiusXZ: 1.12, radiusY: 1.16 },
    { x: -0.22, y: 6.62, z: 0.14, radiusXZ: 1.04, radiusY: 1.12 },
    { x: 0.10, y: 7.12, z: -0.04, radiusXZ: 0.86, radiusY: 0.96 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
  return { trunkGeo, foliageGeo };
}

/**
 * 5b. Compact Arid Juniper / Scrub Tree (`buildAridJuniperTreeGeometry()`):
 * Low-stature (~3.0–3.4m), gnarled multi-stemmed juniper or pinyon scrub tree built for arid
 * and semi-arid deserts (replaces tall savanna/Mediterranean umbrella canopies in open desert).
 * Keeps the `-1.4m` flared root skirt so trees on red-rock cut-banks never float.
 */
export function buildAridJuniperTreeGeometry(seed = 606): PairedTreeGeometry {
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

  // Compact asymmetrical alpha-textured juniper foliage tufts (max.y ~ 3.25m)
  const clusters: LeafClusterCardSpec[] = [
    { x: 0.82, y: 1.52, z: 0.30, radiusXZ: 1.06, radiusY: 0.62, tiltBias: 0.40 },
    { x: -0.62, y: 1.44, z: 0.68, radiusXZ: 1.00, radiusY: 0.58, tiltBias: 0.40 },
    { x: -0.66, y: 1.66, z: -0.54, radiusXZ: 0.96, radiusY: 0.56, tiltBias: 0.40 },
    { x: 0.48, y: 1.88, z: -0.68, radiusXZ: 0.88, radiusY: 0.54, tiltBias: 0.40 },
    { x: 0.08, y: 2.22, z: 0.06, radiusXZ: 1.04, radiusY: 0.68, tiltBias: 0.42 },
    { x: -0.36, y: 2.52, z: 0.24, radiusXZ: 0.78, radiusY: 0.52, tiltBias: 0.42 },
    { x: 0.22, y: 2.72, z: -0.14, radiusXZ: 0.72, radiusY: 0.52, tiltBias: 0.42 },
  ];

  const foliageGeo = buildAlphaLeafClusterGeo(clusters, seed, false);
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
 * Multi-Slab Layered Rock Outcrop (`buildLayeredOutcropGeo()`):
 * 3 interlocking angular stone slabs (~36 triangles total) rooted down to `y = -0.26m`
 * with darker base soil AO and sunlit flat upper facets, colored in neutral white/light-grey
 * so `setColorAt` can tint each outcrop ~55% local Esri satellite pixel color + 45% neutral stone.
 */
export function buildLayeredOutcropGeo(seed = 809): THREE.BufferGeometry {
  const slabSpecs: Array<{
    wTop: number;
    dTop: number;
    wBot: number;
    dBot: number;
    yBot: number;
    yTop: number;
    cx: number;
    cz: number;
    yaw: number;
    tiltX: number;
    tiltZ: number;
  }> = [
    // Primary wide stratified lower ledge slab
    {
      wTop: 1.52,
      dTop: 1.04,
      wBot: 1.88,
      dBot: 1.32,
      yBot: -0.26,
      yTop: 0.44,
      cx: -0.10,
      cz: 0.04,
      yaw: 0.24,
      tiltX: 0.06,
      tiltZ: -0.09,
    },
    // Secondary interlocking upper tilted stone shelf
    {
      wTop: 1.06,
      dTop: 0.78,
      wBot: 1.34,
      dBot: 0.98,
      yBot: 0.06,
      yTop: 0.78,
      cx: 0.24,
      cz: -0.14,
      yaw: 0.88,
      tiltX: -0.11,
      tiltZ: 0.08,
    },
    // Third angular flank boulder slab
    {
      wTop: 0.78,
      dTop: 0.64,
      wBot: 1.04,
      dBot: 0.86,
      yBot: -0.20,
      yTop: 0.36,
      cx: -0.58,
      cz: -0.26,
      yaw: 1.92,
      tiltX: 0.09,
      tiltZ: 0.12,
    },
  ];

  const tris: number[] = [];
  const cols: number[] = [];

  const pushTri = (
    a: { x: number; y: number; z: number; lum: number },
    b: { x: number; y: number; z: number; lum: number },
    c: { x: number; y: number; z: number; lum: number }
  ) => {
    tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    cols.push(
      a.lum,
      a.lum * 0.99,
      a.lum * 0.97,
      b.lum,
      b.lum * 0.99,
      b.lum * 0.97,
      c.lum,
      c.lum * 0.99,
      c.lum * 0.97
    );
  };

  for (let s = 0; s < slabSpecs.length; s++) {
    const sp = slabSpecs[s];
    const ca = Math.cos(sp.yaw);
    const sa = Math.sin(sp.yaw);

    const makeCorner = (
      sx: number,
      sz: number,
      isTop: boolean,
      cornerIdx: number
    ): { x: number; y: number; z: number; lum: number } => {
      const jit = 0.88 + seededRand(seed, s * 31 + cornerIdx * 7 + (isTop ? 13 : 3)) * 0.24;
      const hw = (isTop ? sp.wTop : sp.wBot) * 0.5 * jit;
      const hd = (isTop ? sp.dTop : sp.dBot) * 0.5 * jit;
      const lx = sx * hw;
      const lz = sz * hd;
      const rx = lx * ca - lz * sa;
      const rz = lx * sa + lz * ca;
      const yJit = isTop
        ? (seededRand(seed, s * 31 + cornerIdx * 7 + 19) - 0.5) * 0.08
        : 0;
      const y = (isTop ? sp.yTop : sp.yBot) + rx * sp.tiltZ + rz * sp.tiltX + yJit;
      const lum = isTop
        ? clamp(0.98 + (y / 0.9) * 0.10, 0.94, 1.10)
        : clamp(0.56 + ((y + 0.26) / 0.5) * 0.16, 0.52, 0.74);
      return {
        x: sp.cx + rx,
        y,
        z: sp.cz + rz,
        lum,
      };
    };

    const b0 = makeCorner(-1, -1, false, 0);
    const b1 = makeCorner(1, -1, false, 1);
    const b2 = makeCorner(1, 1, false, 2);
    const b3 = makeCorner(-1, 1, false, 3);

    const t0 = makeCorner(-1, -1, true, 0);
    const t1 = makeCorner(1, -1, true, 1);
    const t2 = makeCorner(1, 1, true, 2);
    const t3 = makeCorner(-1, 1, true, 3);

    // 4 side faces (8 triangles) + sunlit top face (2 triangles) + underside cap (2 triangles) = 12 tris/slab (36 total)
    pushTri(b0, b1, t1);
    pushTri(b0, t1, t0);
    pushTri(b1, b2, t2);
    pushTri(b1, t2, t1);
    pushTri(b2, b3, t3);
    pushTri(b2, t3, t2);
    pushTri(b3, b0, t0);
    pushTri(b3, t0, t3);
    // Sunlit upper facet
    pushTri(t0, t1, t2);
    pushTri(t0, t2, t3);
    // Underside cap
    pushTri(b0, b2, b1);
    pushTri(b0, b3, b2);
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
 * Ultra-cheap (18 triangles total) merged rock outcrop + low scrub silhouette for the
 * `55m–280m` midground carpet on dry/bare/alpine-tundra slopes.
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

  // 1. Primary 5-sided faceted rock outcrop pyramid + flat shelf (10 triangles, y = -0.35m..1.55m)
  const rockSides = 5;
  const rBase = 2.05;
  const rTop = 0.85;
  const yBase = -0.35;
  const yTop = 1.45;
  const basePts: Array<{ x: number; z: number }> = [];
  const topPts: Array<{ x: number; y: number; z: number }> = [];
  for (let s = 0; s < rockSides; s++) {
    const ang = (s / rockSides) * Math.PI * 2 + 0.18;
    const rJit = 0.86 + seededRand(seed, s * 7 + 1) * 0.28;
    basePts.push({
      x: Math.cos(ang) * rBase * rJit,
      z: Math.sin(ang) * rBase * rJit,
    });
    topPts.push({
      x: Math.cos(ang) * rTop * rJit + 0.12,
      y: yTop + (seededRand(seed, s * 7 + 2) - 0.5) * 0.24,
      z: Math.sin(ang) * rTop * rJit - 0.08,
    });
  }

  for (let s = 0; s < rockSides; s++) {
    const n = (s + 1) % rockSides;
    pushColoredTri(
      basePts[s].x,
      yBase,
      basePts[s].z,
      0.62,
      basePts[n].x,
      yBase,
      basePts[n].z,
      0.62,
      topPts[n].x,
      topPts[n].y,
      topPts[n].z,
      0.96
    );
    pushColoredTri(
      basePts[s].x,
      yBase,
      basePts[s].z,
      0.62,
      topPts[n].x,
      topPts[n].y,
      topPts[n].z,
      0.96,
      topPts[s].x,
      topPts[s].y,
      topPts[s].z,
      1.04
    );
  }

  // 2. Two low 4-sided scrub / boulder mounds flanking the outcrop (4 + 4 = 8 triangles, total = 18 tris)
  const mounds: Array<{ cx: number; cz: number; rad: number; h: number; lum: number }> = [
    { cx: 1.35, cz: 0.45, rad: 1.25, h: 0.92, lum: 0.84 },
    { cx: -1.15, cz: -0.55, rad: 1.05, h: 0.78, lum: 0.88 },
  ];
  for (let m = 0; m < mounds.length; m++) {
    const md = mounds[m];
    const sides = 4;
    for (let s = 0; s < sides; s++) {
      const a0 = (s / sides) * Math.PI * 2 + m * 0.4;
      const a1 = ((s + 1) / sides) * Math.PI * 2 + m * 0.4;
      pushColoredTri(
        md.cx + Math.cos(a0) * md.rad,
        -0.22,
        md.cz + Math.sin(a0) * md.rad,
        md.lum * 0.72,
        md.cx + Math.cos(a1) * md.rad,
        -0.22,
        md.cz + Math.sin(a1) * md.rad,
        md.lum * 0.72,
        md.cx,
        md.h,
        md.cz,
        md.lum * 1.05
      );
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cols), 3));
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

/**
 * Builds paired `{ trunkGeo, foliageGeo }` for any canonical archetype or legacy variant ID.
 */
export function buildPairedTreeGeometry(
  variantOrArchetype: TreeArchetypeId | LegacyTreeVariantId
): PairedTreeGeometry {
  if (variantOrArchetype === 'snowPine') {
    return buildConiferTreeGeometry(461, true);
  }
  const archetype = mapVariantToArchetype(variantOrArchetype);
  switch (archetype) {
    case 'eucalyptus':
      return buildEucalyptusTreeGeometry(657);
    case 'aspen':
      return buildAspenTreeGeometry(505);
    case 'broadleaf':
      return buildBroadleafTreeGeometry(101);
    case 'cypress':
      return buildCypressTreeGeometry(202);
    case 'umbrellaPine':
      return buildUmbrellaPineTreeGeometry(303);
    case 'juniper':
      return buildAridJuniperTreeGeometry(606);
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

/**
 * Attaches a lightweight zero-CPU vertex-shader foliage breeze (`onBeforeCompile`)
 * to a `MeshLambertMaterial` driven by a shared `uTime` uniform.
 * Gently sways upper crown vertices (`y > 2.0m`) with a slow sinusoidal wind wave
 * offset by world/instance `(x, z)` coordinates.
 */
export function attachFoliageWindShader(
  material: THREE.MeshLambertMaterial,
  timeUniform: { value: number },
  cacheKey = 'tree-foliage-wind-v2',
  options?: {
    swayStartY?: number;
    swayStrength?: number;
    trunkUvBypass?: boolean;
  }
): void {
  const swayStartY = options?.swayStartY ?? 1.8;
  const swayStrength = options?.swayStrength ?? 1.0;
  const trunkUvBypass = Boolean(options?.trunkUvBypass);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.vertexShader =
      `uniform float uTime;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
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
        }`
      );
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
  material.customProgramCacheKey = () => `${cacheKey}-${trunkUvBypass ? 'trk' : 'leaf'}`;
}
