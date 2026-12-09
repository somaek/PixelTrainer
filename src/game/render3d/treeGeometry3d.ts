/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { SceneryBiomeId } from '../types.ts';

export type TreeArchetypeId = 'broadleaf' | 'cypress' | 'umbrellaPine' | 'conifer';

export type LegacyTreeVariantId =
  | 'pine'
  | 'snowPine'
  | 'deciduous'
  | 'cypress'
  | 'umbrella'
  | 'aridTree';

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
  arid: [0x6e7754, 0x7c7c52, 0x888c6b],
  desert: [0x6e7754, 0x7c7c52, 0x888c6b],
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
 * Maps legacy 6-variant tree IDs onto the 4 canonical organic tree archetypes.
 */
export function mapVariantToArchetype(
  variant: LegacyTreeVariantId | TreeArchetypeId
): TreeArchetypeId {
  switch (variant) {
    case 'broadleaf':
    case 'deciduous':
      return 'broadleaf';
    case 'cypress':
      return 'cypress';
    case 'umbrellaPine':
    case 'umbrella':
    case 'aridTree':
      return 'umbrellaPine';
    case 'conifer':
    case 'pine':
    case 'snowPine':
    default:
      return 'conifer';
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

// ============================================================================
// 4 Distinct Natural Tree Archetypes
// ============================================================================

/**
 * 1. Broadleaf (Oak / Beech / Countryside Deciduous):
 * Gently crooked forked trunk with 3 visible limbs supporting 6 overlapping,
 * asymmetrically placed faceted canopy lobes of varying radii and heights.
 */
export function buildBroadleafTreeGeometry(seed = 101): PairedTreeGeometry {
  const trunkGeo = buildOrganicTrunk(
    3.55,
    0.34,
    0.19,
    0.22,
    -0.14,
    [
      {
        startFrac: 0.62,
        length: 1.55,
        radiusBottom: 0.17,
        radiusTop: 0.08,
        yawRad: 0.35,
        tiltRad: 0.64,
      },
      {
        startFrac: 0.72,
        length: 1.45,
        radiusBottom: 0.15,
        radiusTop: 0.07,
        yawRad: 2.45,
        tiltRad: 0.58,
      },
      {
        startFrac: 0.80,
        length: 1.35,
        radiusBottom: 0.14,
        radiusTop: 0.07,
        yawRad: 4.52,
        tiltRad: 0.54,
      },
    ],
    0x523b29,
    0x6e523a
  );

  const lobeSpecs: Array<{
    rx: number;
    ry: number;
    rz: number;
    x: number;
    y: number;
    z: number;
    rotY: number;
    rotZ: number;
  }> = [
    // Central main dome
    { rx: 1.88, ry: 1.52, rz: 1.82, x: 0.12, y: 4.95, z: -0.08, rotY: 0.3, rotZ: 0.06 },
    // Lower spreading bough lobes (asymmetric)
    { rx: 1.52, ry: 1.18, rz: 1.44, x: 1.18, y: 3.92, z: 0.42, rotY: 1.2, rotZ: -0.08 },
    { rx: 1.46, ry: 1.15, rz: 1.50, x: -1.12, y: 3.78, z: 0.55, rotY: 2.3, rotZ: 0.09 },
    { rx: 1.42, ry: 1.14, rz: 1.38, x: -0.28, y: 4.05, z: -1.16, rotY: 3.7, rotZ: -0.05 },
    // Mid-upper shoulder lobe
    { rx: 1.36, ry: 1.16, rz: 1.32, x: 0.74, y: 4.72, z: -0.78, rotY: 4.8, rotZ: 0.07 },
    // Sunlit crown crest lobe
    { rx: 1.28, ry: 1.12, rz: 1.24, x: -0.35, y: 5.78, z: 0.18, rotY: 5.5, rotZ: -0.04 },
  ];

  const lobes: THREE.BufferGeometry[] = [];
  for (let i = 0; i < lobeSpecs.length; i++) {
    const s = lobeSpecs[i];
    const lobe = buildPerturbedLobe(s.rx, s.ry, s.rz, seed + i * 37, 0.17);
    lobe.rotateZ(s.rotZ);
    lobe.rotateY(s.rotY);
    lobe.translate(s.x, s.y, s.z);
    lobes.push(lobe);
  }

  const foliageGeo = applyVolumetricCanopyAO(mergeNonIndexedGeometries(lobes), seed);
  return { trunkGeo, foliageGeo };
}

/**
 * 2. Cypress (Mediterranean / Tuscan Cypress):
 * Short sturdy base trunk supporting 6 stacked, overlapping, perturbed narrow
 * teardrop/oval puffs that bulge gently in the lower-middle third and taper to
 * a soft, slightly rounded asymmetrical tip (never a sharp needle pyramid).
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

  // 6 stacked overlapping teardrop puffs with organic lower-middle swell & soft tip
  const puffSpecs: Array<{
    rx: number;
    ry: number;
    rz: number;
    x: number;
    y: number;
    z: number;
    rotY: number;
  }> = [
    { rx: 0.82, ry: 1.15, rz: 0.80, x: 0.02, y: 2.25, z: -0.02, rotY: 0.2 },
    { rx: 0.98, ry: 1.32, rz: 0.95, x: 0.06, y: 3.35, z: 0.03, rotY: 1.3 },
    { rx: 0.94, ry: 1.35, rz: 0.91, x: -0.04, y: 4.55, z: 0.05, rotY: 2.5 },
    { rx: 0.80, ry: 1.26, rz: 0.78, x: 0.05, y: 5.72, z: -0.04, rotY: 3.8 },
    { rx: 0.62, ry: 1.12, rz: 0.60, x: 0.08, y: 6.78, z: 0.02, rotY: 4.9 },
    { rx: 0.42, ry: 0.88, rz: 0.40, x: 0.12, y: 7.62, z: -0.03, rotY: 5.7 },
  ];

  const puffs: THREE.BufferGeometry[] = [];
  for (let i = 0; i < puffSpecs.length; i++) {
    const s = puffSpecs[i];
    const puff = buildPerturbedLobe(s.rx, s.ry, s.rz, seed + i * 41, 0.15);
    puff.rotateY(s.rotY);
    puff.translate(s.x, s.y, s.z);
    puffs.push(puff);
  }

  const foliageGeo = applyVolumetricCanopyAO(mergeNonIndexedGeometries(puffs), seed);
  return { trunkGeo, foliageGeo };
}

/**
 * 3. Umbrella Pine (Mediterranean / Coastal Stone Pine):
 * Slightly leaning bare lower trunk splitting into 3 spreading upper limbs supporting
 * a multi-tiered, uneven flat-topped crown made of 7 wide overlapping irregular foliage pads.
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

  // 7 wide overlapping irregular foliage pads forming a layered parasol canopy
  const padSpecs: Array<{
    rx: number;
    ry: number;
    rz: number;
    x: number;
    y: number;
    z: number;
    rotY: number;
  }> = [
    // Lower perimeter pads resting on the 3 spreading limbs
    { rx: 1.68, ry: 0.68, rz: 1.52, x: 1.42, y: 4.95, z: 0.35, rotY: 0.4 },
    { rx: 1.62, ry: 0.66, rz: 1.55, x: -1.05, y: 4.88, z: 1.12, rotY: 1.7 },
    { rx: 1.58, ry: 0.65, rz: 1.48, x: -0.92, y: 5.02, z: -1.18, rotY: 3.1 },
    { rx: 1.52, ry: 0.64, rz: 1.44, x: 0.95, y: 5.08, z: -1.05, rotY: 4.3 },
    // Mid-crown bridging pads
    { rx: 1.85, ry: 0.74, rz: 1.76, x: 0.28, y: 5.45, z: -0.14, rotY: 2.2 },
    { rx: 1.55, ry: 0.68, rz: 1.48, x: -0.52, y: 5.42, z: 0.36, rotY: 5.1 },
    // Sunlit upper parasol cap
    { rx: 1.65, ry: 0.66, rz: 1.58, x: 0.18, y: 5.88, z: 0.08, rotY: 0.9 },
  ];

  const pads: THREE.BufferGeometry[] = [];
  for (let i = 0; i < padSpecs.length; i++) {
    const s = padSpecs[i];
    const pad = buildPerturbedLobe(s.rx, s.ry, s.rz, seed + i * 47, 0.16);
    pad.rotateY(s.rotY);
    pad.translate(s.x, s.y, s.z);
    pads.push(pad);
  }

  const foliageGeo = applyVolumetricCanopyAO(mergeNonIndexedGeometries(pads), seed);
  return { trunkGeo, foliageGeo };
}

/**
 * Helper that builds a single irregular, slightly drooping conifer bough whorl tier
 * with a star-modulated jagged outer rim (6-8 uneven branch tips per tier).
 */
function buildConiferBoughWhorl(
  outerRadius: number,
  tierHeight: number,
  droopM: number,
  branchTips: number,
  yawOffsetRad: number,
  apexOffsetX: number,
  apexOffsetZ: number,
  seed: number
): THREE.BufferGeometry {
  const rimSteps = branchTips * 2; // Alternating branch tips and recessed inner notches
  const rimPts: Array<{ x: number; y: number; z: number }> = [];
  const innerSkirtPts: Array<{ x: number; y: number; z: number }> = [];

  for (let i = 0; i < rimSteps; i++) {
    const isTip = i % 2 === 0;
    const baseAng = (i / rimSteps) * Math.PI * 2 + yawOffsetRad;
    const angJitter = (seededRand(seed, i * 11 + 1) - 0.5) * (Math.PI / rimSteps) * 0.42;
    const ang = baseAng + angJitter;

    const rFactor = isTip
      ? 0.90 + seededRand(seed, i * 11 + 2) * 0.22
      : 0.54 + seededRand(seed, i * 11 + 3) * 0.16;
    const r = outerRadius * rFactor;

    // Tips droop lower than recessed notches for natural weighted spruce boughs
    const yRim = isTip
      ? -droopM * (0.75 + seededRand(seed, i * 11 + 4) * 0.45)
      : -droopM * 0.25 + (seededRand(seed, i * 11 + 5) - 0.5) * 0.14;

    rimPts.push({
      x: Math.cos(ang) * r,
      y: yRim,
      z: Math.sin(ang) * r,
    });

    const rInner = r * 0.42;
    innerSkirtPts.push({
      x: Math.cos(ang) * rInner,
      y: yRim - 0.18,
      z: Math.sin(ang) * rInner,
    });
  }

  // Mid-slope shoulder ring gives the bough whorl a rounded, layered volume instead of a flat cone
  const shoulderPts: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < rimSteps; i++) {
    const rim = rimPts[i];
    const shScale = 0.54 + (i % 2 === 0 ? 0.06 : -0.04);
    shoulderPts.push({
      x: apexOffsetX * 0.45 + rim.x * shScale,
      y: tierHeight * 0.52 + rim.y * 0.35,
      z: apexOffsetZ * 0.45 + rim.z * shScale,
    });
  }

  const apex = { x: apexOffsetX, y: tierHeight, z: apexOffsetZ };
  const tris: number[] = [];
  const pushTri = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    c: { x: number; y: number; z: number }
  ) => {
    tris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };

  for (let i = 0; i < rimSteps; i++) {
    const next = (i + 1) % rimSteps;
    // Upper crown cone from shoulder ring to apex
    pushTri(shoulderPts[i], shoulderPts[next], apex);
    // Lower bough slope from jagged outer rim to shoulder ring
    pushTri(rimPts[i], rimPts[next], shoulderPts[next]);
    pushTri(rimPts[i], shoulderPts[next], shoulderPts[i]);
    // Underside shadowed bough skirt so low camera angles see thick foliage volume
    pushTri(innerSkirtPts[i], rimPts[next], rimPts[i]);
    pushTri(innerSkirtPts[i], innerSkirtPts[next], rimPts[next]);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris), 3));
  geom.computeVertexNormals();
  return geom;
}

/**
 * 4. Conifer (Alpine / Nordic Spruce & Pine):
 * Tapered trunk supporting 6 irregular, slightly drooping bough whorls built with
 * star-modulated jagged outer rims (6-8 uneven branch tips per tier, rotated offset
 * from tier to tier, with a fuller lower skirt and gently tapered irregular crown).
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

  const whorlSpecs: Array<{
    baseY: number;
    outerRadius: number;
    height: number;
    droopM: number;
    tips: number;
    yawOffset: number;
    offsetX: number;
    offsetZ: number;
  }> = [
    {
      baseY: 1.85,
      outerRadius: 2.32,
      height: 1.95,
      droopM: 0.42,
      tips: 8,
      yawOffset: 0.0,
      offsetX: 0.04,
      offsetZ: -0.03,
    },
    {
      baseY: 2.95,
      outerRadius: 2.05,
      height: 1.85,
      droopM: 0.38,
      tips: 8,
      yawOffset: 0.42,
      offsetX: -0.05,
      offsetZ: 0.04,
    },
    {
      baseY: 4.05,
      outerRadius: 1.72,
      height: 1.72,
      droopM: 0.33,
      tips: 7,
      yawOffset: 0.91,
      offsetX: 0.06,
      offsetZ: 0.02,
    },
    {
      baseY: 5.10,
      outerRadius: 1.38,
      height: 1.58,
      droopM: 0.27,
      tips: 7,
      yawOffset: 1.44,
      offsetX: -0.04,
      offsetZ: -0.05,
    },
    {
      baseY: 6.08,
      outerRadius: 1.02,
      height: 1.42,
      droopM: 0.21,
      tips: 6,
      yawOffset: 2.02,
      offsetX: 0.05,
      offsetZ: -0.02,
    },
    {
      baseY: 6.95,
      outerRadius: 0.66,
      height: 1.35,
      droopM: 0.15,
      tips: 6,
      yawOffset: 2.65,
      offsetX: 0.08,
      offsetZ: 0.04,
    },
  ];

  const whorls: THREE.BufferGeometry[] = [];
  for (let i = 0; i < whorlSpecs.length; i++) {
    const s = whorlSpecs[i];
    const whorl = buildConiferBoughWhorl(
      s.outerRadius,
      s.height,
      s.droopM,
      s.tips,
      s.yawOffset,
      s.offsetX,
      s.offsetZ,
      seed + i * 53
    );
    whorl.translate(s.offsetX * 0.5, s.baseY, s.offsetZ * 0.5);
    whorls.push(whorl);
  }

  const foliageGeo = applyVolumetricCanopyAO(
    mergeNonIndexedGeometries(whorls),
    seed,
    snowTipped
  );
  return { trunkGeo, foliageGeo };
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
    case 'broadleaf':
      return buildBroadleafTreeGeometry(101);
    case 'cypress':
      return buildCypressTreeGeometry(202);
    case 'umbrellaPine':
      return buildUmbrellaPineTreeGeometry(303);
    case 'conifer':
    default:
      return buildConiferTreeGeometry(404, false);
  }
}

// ============================================================================
// Per-Instance Satellite Palette Variation, Natural Lean & GPU Wind Sway
// ============================================================================

/**
 * Selects a base color from the biome's satellite-harmonized palette and applies
 * deterministic per-instance hue/luminance jitter (±8% brightness, subtle warm/cool shift)
 * into `outColor` with zero heap allocations.
 */
export function sampleTreeFoliageColor(
  biomeId: SceneryBiomeId,
  seed: number,
  salt: number,
  outColor: THREE.Color
): THREE.Color {
  const palette =
    BIOME_SATELLITE_TREE_PALETTES[biomeId] ??
    BIOME_SATELLITE_TREE_PALETTES['french-countryside'];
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
  cacheKey = 'tree-foliage-wind-v1'
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.vertexShader =
      `uniform float uTime;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float crownFlex = clamp((position.y - 2.0) * 0.24, 0.0, 1.0);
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
  };
  material.customProgramCacheKey = () => cacheKey;
}
