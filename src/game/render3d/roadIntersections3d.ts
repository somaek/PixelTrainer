/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute } from '../types.ts';
import type { CourseSpline3D, RoadJunction3D, RoadJunctionLeg3D } from './courseSpline3d.ts';
import { mergePartGeometries, type GeometryPartInput } from './cyclistGeometry3d.ts';

export interface JunctionSurfaceProfileSampler {
  (distM: number, course: CourseRoute): {
    halfWidthM: number;
    crownHeightM: number;
    surfaceIdx: number;
  };
}

export interface JunctionVisibilityEntry {
  apronRoot: THREE.Object3D;
  pass1Props: THREE.Object3D;
  pass2Props: THREE.Object3D;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  passSwitchDistM: number;
}

export interface BuiltRoadIntersections {
  root: THREE.Group;
  entries: JunctionVisibilityEntry[];
  junctionCount: number;
}

interface Vec2 {
  x: number;
  z: number;
}

interface FilletArc {
  fromLegIdx: number;
  toLegIdx: number;
  /** Sampled points from CR of fromLeg to CL of toLeg (inclusive of endpoints) */
  points: Vec2[];
  /** Midpoint/apex of the fillet curve */
  control: Vec2;
  /** Interior angular gap (radians, 0..2*PI) between fromLeg and toLeg */
  angleGapRad: number;
  /** True when this fillet sits in the acute V-pocket between two diverging fork branches */
  isForkGorePocket: boolean;
}

const ROAD_TILE_LENGTH_METERS = 14.0;
const ROAD_CROSS_U: readonly number[] = [0.0, 0.25, 0.5, 0.75, 1.0];
const ROAD_CROSS_SIN: readonly number[] = [
  0.0,
  Math.sin(Math.PI * 0.25),
  1.0,
  Math.sin(Math.PI * 0.75),
  0.0,
];

const VERGE_INNER_Y_OFFSET = 0.10;
const VERGE_MID_Y_OFFSET = -0.34;
const VERGE_OUTER_Y_OFFSET = -2.0;

const FILLET_SUBDIVISIONS = 8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  const noop = () => {};
  const fakeCtx = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: 'bold 24px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    fill: noop,
    stroke: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    fillText: noop,
  };
  return {
    width,
    height,
    getContext: () => fakeCtx,
  } as unknown as HTMLCanvasElement;
}

/**
 * Generates crisp European Grand Tour yellow/black directional chevron board texture.
 */
function createRaceArrowTexture(pointRight: boolean): THREE.CanvasTexture {
  const w = 256;
  const h = 96;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  // Vibrant Grand Tour signage yellow background
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 0, w, h);

  // Dark charcoal outer trim border
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, h - 8);

  // Crisp double-chevron directional arrows
  ctx.fillStyle = '#111827';
  const dir = pointRight ? 1 : -1;
  const drawChevron = (cx: number) => {
    ctx.beginPath();
    ctx.moveTo(cx - 28 * dir, 18);
    ctx.lineTo(cx + 2 * dir, 18);
    ctx.lineTo(cx + 30 * dir, h * 0.5);
    ctx.lineTo(cx + 2 * dir, h - 18);
    ctx.lineTo(cx - 28 * dir, h - 18);
    ctx.lineTo(cx, h * 0.5);
    ctx.closePath();
    ctx.fill();
  };
  drawChevron(w * 0.36);
  drawChevron(w * 0.68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates crisp modular race barrier banner panel texture (diagonal red/white/amber safety chevrons).
 */
function createBarrierPanelTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 64;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d')!;

  // Deep race navy base
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, w, h);

  // Crisp white + red hazard chevron band along center
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 12, w, h - 24);

  ctx.fillStyle = '#dc2626';
  for (let x = -48; x < w + 48; x += 44) {
    ctx.beginPath();
    ctx.moveTo(x, 12);
    ctx.lineTo(x + 20, 12);
    ctx.lineTo(x + 6, h - 12);
    ctx.lineTo(x - 14, h - 12);
    ctx.closePath();
    ctx.fill();
  }

  // Top and bottom thin yellow race accent trim
  ctx.fillStyle = '#facc15';
  ctx.fillRect(0, 8, w, 4);
  ctx.fillRect(0, h - 12, w, 4);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Computes outward left (CCW) and right (CW) horizontal unit vectors for a leg pointing along (dirX, dirZ).
 */
function legLeftRight(leg: RoadJunctionLeg3D): { lx: number; lz: number; rx: number; rz: number } {
  return {
    lx: leg.dirZ,
    lz: -leg.dirX,
    rx: -leg.dirZ,
    rz: leg.dirX,
  };
}

/**
 * Smoothly evaluates ground spline height (before ROAD_SURFACE_ELEV_M) anywhere across a junction
 * by inverse-distance-weighted blending of the hub height and each leg's sloped mouth plane.
 */
function evalJunctionBaseY(junc: RoadJunction3D, x: number, z: number): number {
  const dHubSq = (x - junc.x) * (x - junc.x) + (z - junc.z) * (z - junc.z);
  let wSum = 0.65 / (dHubSq + 10.0);
  let ySum = junc.y * wSum;

  for (let i = 0; i < junc.legs.length; i++) {
    const leg = junc.legs[i];
    const dx = x - leg.mouthX;
    const dz = z - leg.mouthZ;
    const dSq = dx * dx + dz * dz;
    const along = dx * leg.dirX + dz * leg.dirZ;
    const planeY = leg.mouthY + leg.slopeY * clamp(along, -18, 10);
    const w = 1.0 / (dSq + 4.5);
    wSum += w;
    ySum += planeY * w;
  }

  return wSum > 1e-6 ? ySum / wSum : junc.y;
}

/**
 * Evaluates the quadratic Bezier fillet arcs connecting each adjacent pair of clockwise-sorted legs.
 */
function computeJunctionFillets(
  junc: RoadJunction3D,
  legHalfWidths: number[]
): FilletArc[] {
  const n = junc.legs.length;
  const fillets: FilletArc[] = [];

  // Precompute clockwise angles of legs around hub
  const angles: number[] = [];
  for (let i = 0; i < n; i++) {
    angles.push(Math.atan2(junc.legs[i].mouthZ - junc.z, junc.legs[i].mouthX - junc.x));
  }

  // On a fork, identify the acute V-pocket between the two non-trunk branches
  let forkGoreFromIdx = -1;
  if (junc.kind === 'fork' && n === 3) {
    let bestGap = Infinity;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      if (!junc.legs[i].isTrunk && !junc.legs[next].isTrunk) {
        let gap = angles[next] - angles[i];
        if (gap <= 0) gap += Math.PI * 2;
        if (gap < bestGap) {
          bestGap = gap;
          forkGoreFromIdx = i;
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const legA = junc.legs[i];
    const legB = junc.legs[next];
    const hwA = legHalfWidths[i];
    const hwB = legHalfWidths[next];
    const lrA = legLeftRight(legA);
    const lrB = legLeftRight(legB);

    // P0 = right mouth corner of legA; P2 = left mouth corner of legB
    const p0: Vec2 = { x: legA.mouthX + lrA.rx * hwA, z: legA.mouthZ + lrA.rz * hwA };
    const p2: Vec2 = { x: legB.mouthX + lrB.lx * hwB, z: legB.mouthZ + lrB.lz * hwB };

    // Inward rays along each leg's outer edge
    const v0x = -legA.dirX;
    const v0z = -legA.dirZ;
    const v2x = -legB.dirX;
    const v2z = -legB.dirZ;

    let angleGap = angles[next] - angles[i];
    if (angleGap <= 0) angleGap += Math.PI * 2;

    const det = v0x * -v2z - v0z * -v2x;
    let ctrlX = 0.5 * (p0.x + p2.x);
    let ctrlZ = 0.5 * (p0.z + p2.z);

    if (Math.abs(det) > 0.14) {
      const rhsX = p2.x - p0.x;
      const rhsZ = p2.z - p0.z;
      const t0Raw = (rhsX * -v2z - rhsZ * -v2x) / det;
      const t2Raw = (v0x * rhsZ - v0z * rhsX) / det;

      if (t0Raw > 0.25 && t2Raw > 0.25) {
        const maxT0 = legA.reachM * 0.92;
        const maxT2 = legB.reachM * 0.92;
        const t0 = clamp(t0Raw, 0.5, maxT0);
        const t2 = clamp(t2Raw, 0.5, maxT2);
        const ix0 = p0.x + v0x * t0;
        const iz0 = p0.z + v0z * t0;
        const ix2 = p2.x + v2x * t2;
        const iz2 = p2.z + v2z * t2;
        ctrlX = 0.5 * (ix0 + ix2);
        ctrlZ = 0.5 * (iz0 + iz2);
      } else {
        // Rays diverge slightly (wide obtuse corner): tuck gently toward hub for clean flare
        const midX = 0.5 * (p0.x + p2.x);
        const midZ = 0.5 * (p0.z + p2.z);
        const pull = angleGap > Math.PI * 0.85 ? 0.12 : 0.28;
        ctrlX = midX + (junc.x - midX) * pull;
        ctrlZ = midZ + (junc.z - midZ) * pull;
      }
    }

    // Guard control point from overshooting behind the hub on razor-thin acute forks
    const maxCtrlDist = Math.max(legA.reachM, legB.reachM) * 1.05;
    const cDx = ctrlX - junc.x;
    const cDz = ctrlZ - junc.z;
    const cDist = Math.hypot(cDx, cDz);
    if (cDist > maxCtrlDist && cDist > 1e-4) {
      const s = maxCtrlDist / cDist;
      ctrlX = junc.x + cDx * s;
      ctrlZ = junc.z + cDz * s;
    }

    const points: Vec2[] = [];
    for (let s = 0; s <= FILLET_SUBDIVISIONS; s++) {
      const t = s / FILLET_SUBDIVISIONS;
      const omt = 1 - t;
      points.push({
        x: omt * omt * p0.x + 2 * omt * t * ctrlX + t * t * p2.x,
        z: omt * omt * p0.z + 2 * omt * t * ctrlZ + t * t * p2.z,
      });
    }

    fillets.push({
      fromLegIdx: i,
      toLegIdx: next,
      points,
      control: { x: ctrlX, z: ctrlZ },
      angleGapRad: angleGap,
      isForkGorePocket: i === forkGoreFromIdx && angleGap < Math.PI * 0.68,
    });
  }

  return fillets;
}

/**
 * Helper to append a flat ribbon strip (pairs of left/right vertices along a polyline)
 * into raw position/index arrays for road markings.
 */
function appendMarkingRibbon(
  positions: number[],
  indices: number[],
  pts: Array<{ x: number; y: number; z: number }>,
  halfWidthM: number
): void {
  if (pts.length < 2) return;
  const baseVert = positions.length / 3;

  for (let i = 0; i < pts.length; i++) {
    const pPrev = pts[Math.max(0, i - 1)];
    const pNext = pts[Math.min(pts.length - 1, i + 1)];
    let tx = pNext.x - pPrev.x;
    let tz = pNext.z - pPrev.z;
    const len = Math.hypot(tx, tz);
    if (len > 1e-5) {
      tx /= len;
      tz /= len;
    } else {
      tx = 1;
      tz = 0;
    }
    const rx = -tz;
    const rz = tx;
    const p = pts[i];

    // Left vertex, then right vertex
    positions.push(p.x - rx * halfWidthM, p.y, p.z - rz * halfWidthM);
    positions.push(p.x + rx * halfWidthM, p.y, p.z + rz * halfWidthM);
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a0 = baseVert + i * 2;
    const b0 = a0 + 1;
    const a1 = a0 + 2;
    const b1 = a0 + 3;
    // Upward-facing (+Y) CCW triangles
    indices.push(a0, b0, b1, a0, b1, a1);
  }
}

/**
 * Appends an oriented rectangle bar on the road surface (used for European dashes, stop bars, zebra bars, gore chevrons).
 */
function appendMarkingQuad(
  positions: number[],
  indices: number[],
  cx: number,
  cy: number,
  cz: number,
  dirX: number,
  dirZ: number,
  halfLenM: number,
  halfWidthM: number
): void {
  const rx = -dirZ;
  const rz = dirX;
  const base = positions.length / 3;

  // 4 corners in order: back-left, back-right, front-right, front-left
  positions.push(
    cx - dirX * halfLenM - rx * halfWidthM,
    cy,
    cz - dirZ * halfLenM - rz * halfWidthM,

    cx - dirX * halfLenM + rx * halfWidthM,
    cy,
    cz - dirZ * halfLenM + rz * halfWidthM,

    cx + dirX * halfLenM + rx * halfWidthM,
    cy,
    cz + dirZ * halfLenM + rz * halfWidthM,

    cx + dirX * halfLenM - rx * halfWidthM,
    cy,
    cz + dirZ * halfLenM - rz * halfWidthM
  );
  // Upward-facing (+Y) CCW triangles: (BL, BR, FR), (BL, FR, FL)
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Builds the seamless paved asphalt apron geometry (watertight 2-ring fan with exact 5-vertex
 * crowned leg mouths and curved Bezier fillets) + its outer curved grass verge collar + European road markings.
 */
function buildSingleJunctionSurfaceMeshes(
  junc: RoadJunction3D,
  course: CourseRoute,
  roadSurfaceElevM: number,
  sampleProfile: JunctionSurfaceProfileSampler,
  apronMats: THREE.Material[],
  vergeMat: THREE.Material,
  paintMat: THREE.Material,
  geometriesToDispose: THREE.BufferGeometry[]
): THREE.Group {
  const group = new THREE.Group();
  group.name = `road-junction-surface-${junc.id}`;

  const n = junc.legs.length;
  const legHalfWidths: number[] = [];
  const legCrowns: number[] = [];
  let dominantSurfIdx = 0;

  for (let i = 0; i < n; i++) {
    const prof = sampleProfile(junc.legs[i].mouthDistM, course);
    legHalfWidths.push(prof.halfWidthM);
    legCrowns.push(prof.crownHeightM);
    if (i === 0 || junc.legs[i].isTrunk) {
      dominantSurfIdx = prof.surfaceIdx;
    }
  }
  const hubCrownH = legCrowns.reduce((a, b) => a + b, 0) / Math.max(1, n);
  const interiorClearanceLift = junc.kind === 'crossing' ? 0.036 : 0.015;

  const fillets = computeJunctionFillets(junc, legHalfWidths);

  // Build ordered perimeter ring (clockwise looking from +Y):
  // For each leg: 5 mouth vertices (CL -> center -> CR) + (FILLET_SUBDIVISIONS - 1) interior fillet vertices
  interface PerimVert {
    x: number;
    y: number;
    z: number;
    crownH: number;
  }
  const perimeter: PerimVert[] = [];

  for (let i = 0; i < n; i++) {
    const leg = junc.legs[i];
    const hw = legHalfWidths[i];
    const crownH = legCrowns[i];
    const lr = legLeftRight(leg);

    // 5 cross-section vertices across the leg mouth matching road ribbon dome exactly
    for (let k = 0; k < ROAD_CROSS_U.length; k++) {
      const u = ROAD_CROSS_U[k]; // 0 = left corner (CL), 1 = right corner (CR)
      const lat = u * 2 - 1; // -1 = left, +1 = right
      const px = leg.mouthX + lr.rx * (lat * hw);
      const pz = leg.mouthZ + lr.rz * (lat * hw);
      const localCrown = ROAD_CROSS_SIN[k] * crownH;
      const py = leg.mouthY + roadSurfaceElevM + localCrown + 0.005;
      perimeter.push({ x: px, y: py, z: pz, crownH: localCrown });
    }

    // Interior Bezier fillet curve points (skip endpoint 0 = CR_i and endpoint last = CL_next to avoid duplicates)
    const fillet = fillets[i];
    for (let s = 1; s < fillet.points.length - 1; s++) {
      const pt = fillet.points[s];
      const baseY = evalJunctionBaseY(junc, pt.x, pt.z);
      const py = baseY + roadSurfaceElevM + 0.006;
      perimeter.push({ x: pt.x, y: py, z: pt.z, crownH: 0 });
    }
  }

  const pCount = perimeter.length;
  // Total vertices: 1 (hub) + pCount (mid-ring) + pCount (outer perimeter)
  const totalVerts = 1 + pCount * 2;
  const posArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);

  const hubTopY = junc.y + roadSurfaceElevM + hubCrownH + interiorClearanceLift;

  const mapApronUV = (wx: number, wz: number): [number, number] => {
    const lx = wx - junc.x;
    const lz = wz - junc.z;
    // Triangle-wave periodic mapping inside unstriped asphalt interior band [0.18 .. 0.38]
    const period = 4.2;
    const phase = (((lx / period) % 2) + 2) % 2;
    const tri = phase <= 1 ? phase : 2 - phase;
    const u = 0.18 + tri * 0.20;
    const v = lz / ROAD_TILE_LENGTH_METERS;
    return [u, v];
  };

  // Vertex 0 = hub center
  posArr[0] = junc.x;
  posArr[1] = hubTopY;
  posArr[2] = junc.z;
  const [hu, hv] = mapApronUV(junc.x, junc.z);
  uvArr[0] = hu;
  uvArr[1] = hv;

  for (let i = 0; i < pCount; i++) {
    const pv = perimeter[i];
    // Mid-ring vertex (54% out from hub to perimeter) smoothly domes over overlapping ribbons
    const mx = junc.x + (pv.x - junc.x) * 0.54;
    const mz = junc.z + (pv.z - junc.z) * 0.54;
    const midBaseY = evalJunctionBaseY(junc, mx, mz);
    const midCrown = hubCrownH * 0.55 + pv.crownH * 0.45;
    const my = midBaseY + roadSurfaceElevM + midCrown + interiorClearanceLift * 0.72;

    const midIdx = 1 + i;
    posArr[midIdx * 3] = mx;
    posArr[midIdx * 3 + 1] = my;
    posArr[midIdx * 3 + 2] = mz;
    const [mu, mv] = mapApronUV(mx, mz);
    uvArr[midIdx * 2] = mu;
    uvArr[midIdx * 2 + 1] = mv;

    // Outer perimeter vertex
    const outIdx = 1 + pCount + i;
    posArr[outIdx * 3] = pv.x;
    posArr[outIdx * 3 + 1] = pv.y;
    posArr[outIdx * 3 + 2] = pv.z;
    const [ou, ov] = mapApronUV(pv.x, pv.z);
    uvArr[outIdx * 2] = ou;
    uvArr[outIdx * 2 + 1] = ov;
  }

  // Watertight CCW upward-facing indices
  const triIndices: number[] = [];
  for (let i = 0; i < pCount; i++) {
    const next = (i + 1) % pCount;
    const m0 = 1 + i;
    const m1 = 1 + next;
    const o0 = 1 + pCount + i;
    const o1 = 1 + pCount + next;
    // Inner fan triangle (hub, m1, m0) -> +Y normal
    triIndices.push(0, m1, m0);
    // Outer ring quad (m0, m1, o1) and (m0, o1, o0) -> +Y normal
    triIndices.push(m0, m1, o1, m0, o1, o0);
  }

  const apronGeom = new THREE.BufferGeometry();
  apronGeom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  apronGeom.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  apronGeom.setIndex(triIndices);
  apronGeom.computeVertexNormals();
  apronGeom.computeBoundingSphere();
  geometriesToDispose.push(apronGeom);

  const apronMesh = new THREE.Mesh(apronGeom, apronMats[dominantSurfIdx] ?? apronMats[0]);
  apronMesh.name = `road-junction-apron-${junc.id}`;
  apronMesh.receiveShadow = true;
  apronMesh.frustumCulled = true;
  apronMesh.matrixAutoUpdate = false;
  apronMesh.updateMatrix();
  group.add(apronMesh);

  // 2. Curved Grassy Verge Collar along every outer fillet arc (sealing terrain smoothly around corners)
  const vPositions: number[] = [];
  const vColors: number[] = [];
  const vUvs: number[] = [];
  const vIndices: number[] = [];

  for (let f = 0; f < fillets.length; f++) {
    const fillet = fillets[f];
    const pts = fillet.points;
    if (pts.length < 2) continue;

    // For an acute fork gore pocket, scale the outer collar depth softly so it stays neatly inside the V-wedge
    const chordLen = Math.hypot(
      pts[pts.length - 1].x - pts[0].x,
      pts[pts.length - 1].z - pts[0].z
    );
    const maxCollarOut = fillet.isForkGorePocket
      ? clamp(chordLen * 0.42, 1.8, 7.5)
      : 12.5;
    const midCollarOut = Math.min(2.8, maxCollarOut * 0.38);

    const rowStartVert = vPositions.length / 3;
    let runningDist = 0;
    for (let s = 0; s < pts.length; s++) {
      const p = pts[s];
      if (s > 0) {
        runningDist += Math.hypot(p.x - pts[s - 1].x, p.z - pts[s - 1].z);
      }
      const pPrev = pts[Math.max(0, s - 1)];
      const pNext = pts[Math.min(pts.length - 1, s + 1)];
      let tx = pNext.x - pPrev.x;
      let tz = pNext.z - pPrev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      tx /= tLen;
      tz /= tLen;

      // Outward normal pointing AWAY from asphalt interior: (tz, -tx)
      const ox = tz;
      const oz = -tx;
      const baseY = evalJunctionBaseY(junc, p.x, p.z);
      const vCoord = runningDist / 12.0;

      // 3 collar vertices across: inner lip (0m), mid shoulder, outer grass skirt
      const offs = [0.0, midCollarOut, maxCollarOut];
      const yDrops = [
        VERGE_INNER_Y_OFFSET,
        VERGE_MID_Y_OFFSET,
        fillet.isForkGorePocket ? -2.15 : VERGE_OUTER_Y_OFFSET,
      ];
      const uVals = [0.0, 0.265, 1.0];
      const shades = [1.0, 0.96, 0.84];

      for (let k = 0; k < 3; k++) {
        vPositions.push(p.x + ox * offs[k], baseY + yDrops[k], p.z + oz * offs[k]);
        vColors.push(shades[k], shades[k], shades[k]);
        vUvs.push(uVals[k], vCoord);
      }
    }

    for (let s = 0; s < pts.length - 1; s++) {
      const r0 = rowStartVert + s * 3;
      const r1 = rowStartVert + (s + 1) * 3;
      // Two quads per fillet segment with +Y upward CCW winding
      for (let q = 0; q < 2; q++) {
        const a0 = r0 + q;
        const b0 = r0 + q + 1;
        const a1 = r1 + q;
        const b1 = r1 + q + 1;
        vIndices.push(a0, a1, b1, a0, b1, b0);
      }
    }
  }

  if (vIndices.length > 0) {
    const collarGeom = new THREE.BufferGeometry();
    const collarVertCount = Math.floor(vPositions.length / 3);
    collarGeom.setAttribute('position', new THREE.Float32BufferAttribute(vPositions, 3));
    collarGeom.setAttribute('color', new THREE.Float32BufferAttribute(vColors, 3));
    collarGeom.setAttribute('uv', new THREE.Float32BufferAttribute(vUvs, 2));
    collarGeom.setAttribute(
      'aSatColor',
      new THREE.BufferAttribute(new Float32Array(collarVertCount * 3), 3)
    );
    collarGeom.setAttribute(
      'aSatBlend',
      new THREE.BufferAttribute(new Float32Array(collarVertCount), 1)
    );
    collarGeom.setAttribute(
      'aGutterDirt',
      new THREE.BufferAttribute(new Float32Array(collarVertCount), 1)
    );
    collarGeom.setIndex(vIndices);
    collarGeom.computeVertexNormals();
    collarGeom.computeBoundingSphere();
    geometriesToDispose.push(collarGeom);

    const collarMesh = new THREE.Mesh(collarGeom, vergeMat);
    collarMesh.name = `road-junction-verge-collar-${junc.id}`;
    collarMesh.frustumCulled = true;
    collarMesh.matrixAutoUpdate = false;
    collarMesh.updateMatrix();
    group.add(collarMesh);
  }

  // 3. European Road Markings Layer (only on tarmac junctions; gravel/cobble stays natural)
  if (dominantSurfIdx === 0) {
    const mPositions: number[] = [];
    const mIndices: number[] = [];

    const evalPaintY = (x: number, z: number): number => {
      const baseY = evalJunctionBaseY(junc, x, z);
      const dHub = Math.hypot(x - junc.x, z - junc.z);
      const t = clamp(1 - dHub / Math.max(8, junc.radiusM), 0, 1);
      const smooth = t * t * (3 - 2 * t);
      return (
        baseY +
        roadSurfaceElevM +
        hubCrownH * smooth +
        interiorClearanceLift * smooth +
        0.016
      );
    };

    // 3A. Continuous Curved Outer White Edge Stripes along every rounded fillet
    for (let f = 0; f < fillets.length; f++) {
      const pts = fillets[f].points;
      const stripePts: Array<{ x: number; y: number; z: number }> = [];
      for (let s = 0; s < pts.length; s++) {
        const p = pts[s];
        const pPrev = pts[Math.max(0, s - 1)];
        const pNext = pts[Math.min(pts.length - 1, s + 1)];
        let tx = pNext.x - pPrev.x;
        let tz = pNext.z - pPrev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;
        // Inward normal pointing INTO asphalt: (-tz, tx)
        const ix = -tz;
        const iz = tx;
        const insetM = 0.26;
        const sx = p.x + ix * insetM;
        const sz = p.z + iz * insetM;
        stripePts.push({ x: sx, y: evalPaintY(sx, sz), z: sz });
      }
      appendMarkingRibbon(mPositions, mIndices, stripePts, 0.085);
    }

    // 3B. Y-Fork Gore Chevron Island & European Dashed Continuity / Yield Line
    if (junc.kind === 'fork') {
      const goreFillet = fillets.find((f) => f.isForkGorePocket);
      if (goreFillet) {
        const legA = junc.legs[goreFillet.fromLegIdx];
        const legB = junc.legs[goreFillet.toLegIdx];
        const pts = goreFillet.points;
        const pEndA = pts[0];
        const pEndB = pts[pts.length - 1];
        const chordDist = Math.hypot(pEndB.x - pEndA.x, pEndB.z - pEndA.z);

        if (chordDist >= 2.1) {
          // Apex sits inside the Y-throat near the fillet control/nose
          const midFillet = pts[Math.floor(pts.length / 2)];
          const baseMidX = 0.5 * (pEndA.x + pEndB.x);
          const baseMidZ = 0.5 * (pEndA.z + pEndB.z);

          // Construct sleek triangular gore inset slightly from both branch edges
          let axisX = baseMidX - midFillet.x;
          let axisZ = baseMidZ - midFillet.z;
          const axisLen = Math.hypot(axisX, axisZ);

          if (axisLen >= 2.2) {
            axisX /= axisLen;
            axisZ /= axisLen;
            const apexX = midFillet.x + axisX * 0.45;
            const apexZ = midFillet.z + axisZ * 0.45;
            const insetFrac = 0.12;
            const leftCornerX = pEndA.x + (baseMidX - pEndA.x) * insetFrac - axisX * 0.35;
            const leftCornerZ = pEndA.z + (baseMidZ - pEndA.z) * insetFrac - axisZ * 0.35;
            const rightCornerX = pEndB.x + (baseMidX - pEndB.x) * insetFrac - axisX * 0.35;
            const rightCornerZ = pEndB.z + (baseMidZ - pEndB.z) * insetFrac - axisZ * 0.35;

            // Crisp white V-outline along both diverging edges of the gore triangle
            appendMarkingRibbon(
              mPositions,
              mIndices,
              [
                { x: apexX, y: evalPaintY(apexX, apexZ), z: apexZ },
                { x: leftCornerX, y: evalPaintY(leftCornerX, leftCornerZ), z: leftCornerZ },
              ],
              0.08
            );
            appendMarkingRibbon(
              mPositions,
              mIndices,
              [
                { x: apexX, y: evalPaintY(apexX, apexZ), z: apexZ },
                { x: rightCornerX, y: evalPaintY(rightCornerX, rightCornerZ), z: rightCornerZ },
              ],
              0.08
            );

            // European hatched chevron stripes filling the gore island
            const stripeCount = clamp(Math.floor(axisLen / 1.45), 2, 7);
            for (let k = 1; k <= stripeCount; k++) {
              const frac = (k + 0.15) / (stripeCount + 0.75);
              const lx = apexX + (leftCornerX - apexX) * frac;
              const lz = apexZ + (leftCornerZ - apexZ) * frac;
              const rx = apexX + (rightCornerX - apexX) * frac;
              const rz = apexZ + (rightCornerZ - apexZ) * frac;
              const barLen = Math.hypot(rx - lx, rz - lz);
              if (barLen < 0.45) continue;
              const cx = 0.5 * (lx + rx);
              const cz = 0.5 * (lz + rz);
              const bx = (rx - lx) / barLen;
              const bz = (rz - lz) / barLen;
              appendMarkingQuad(
                mPositions,
                mIndices,
                cx,
                evalPaintY(cx, cz),
                cz,
                bx,
                bz,
                Math.max(0.15, barLen * 0.5 - 0.14),
                0.15
              );
            }
          }
        }

        // Dashed European continuity / yield line across the secondary (branching) leg mouth
        const branchLeg = !legA.activeOnPass1 ? legA : legB;
        const branchIdx = !legA.activeOnPass1 ? goreFillet.fromLegIdx : goreFillet.toLegIdx;
        const hw = legHalfWidths[branchIdx];
        const lr = legLeftRight(branchLeg);
        const barCenterX = branchLeg.mouthX - branchLeg.dirX * Math.min(2.2, branchLeg.reachM * 0.22);
        const barCenterZ = branchLeg.mouthZ - branchLeg.dirZ * Math.min(2.2, branchLeg.reachM * 0.22);
        const dashCount = 4;
        const spanW = hw * 1.65;
        for (let d = 0; d < dashCount; d++) {
          const offset = -spanW * 0.5 + ((d + 0.5) / dashCount) * spanW;
          const dx = barCenterX + lr.rx * offset;
          const dz = barCenterZ + lr.rz * offset;
          appendMarkingQuad(
            mPositions,
            mIndices,
            dx,
            evalPaintY(dx, dz),
            dz,
            lr.rx,
            lr.rz,
            0.46,
            0.16
          );
        }
      }
    }

    // 3C. 4-Way Crossing European Markings: Dashed Yield Bars + Crisp Crosswalk Zebra Bars on cross legs
    if (junc.kind === 'crossing') {
      for (let i = 0; i < n; i++) {
        const leg = junc.legs[i];
        const hw = legHalfWidths[i];
        const lr = legLeftRight(leg);
        const insetDist = Math.min(4.8, leg.reachM * 0.42);
        const baseX = leg.mouthX - leg.dirX * insetDist;
        const baseZ = leg.mouthZ - leg.dirZ * insetDist;

        // European dashed give-way bar across all 4 approaches just outside the center box
        const dashCount = 5;
        const spanW = hw * 1.68;
        for (let d = 0; d < dashCount; d++) {
          const off = -spanW * 0.5 + ((d + 0.5) / dashCount) * spanW;
          const dx = baseX + lr.rx * off;
          const dz = baseZ + lr.rz * off;
          appendMarkingQuad(
            mPositions,
            mIndices,
            dx,
            evalPaintY(dx, dz),
            dz,
            lr.rx,
            lr.rz,
            0.34,
            0.16
          );
        }

        // Crisp zebra crosswalk bars set slightly outward on the secondary crossing approaches
        if (!leg.activeOnPass1) {
          const zX = leg.mouthX - leg.dirX * Math.max(1.8, insetDist - 2.2);
          const zZ = leg.mouthZ - leg.dirZ * Math.max(1.8, insetDist - 2.2);
          const barCount = 5;
          const zSpan = hw * 1.56;
          for (let b = 0; b < barCount; b++) {
            const off = -zSpan * 0.5 + ((b + 0.5) / barCount) * zSpan;
            const bx = zX + lr.rx * off;
            const bz = zZ + lr.rz * off;
            appendMarkingQuad(
              mPositions,
              mIndices,
              bx,
              evalPaintY(bx, bz),
              bz,
              leg.dirX,
              leg.dirZ,
              0.92,
              0.20
            );
          }
        }
      }
    }

    if (mIndices.length > 0) {
      const paintGeom = new THREE.BufferGeometry();
      paintGeom.setAttribute('position', new THREE.Float32BufferAttribute(mPositions, 3));
      paintGeom.setIndex(mIndices);
      paintGeom.computeVertexNormals();
      paintGeom.computeBoundingSphere();
      geometriesToDispose.push(paintGeom);

      const paintMesh = new THREE.Mesh(paintGeom, paintMat);
      paintMesh.name = `road-junction-markings-${junc.id}`;
      paintMesh.receiveShadow = true;
      paintMesh.frustumCulled = true;
      paintMesh.matrixAutoUpdate = false;
      paintMesh.updateMatrix();
      group.add(paintMesh);
    }
  }

  return group;
}

interface SharedPropAssets {
  signFrameGeom: THREE.BufferGeometry;
  boardGeom: THREE.BoxGeometry;
  barrierFrameGeom: THREE.BufferGeometry;
  barrierPanelGeom: THREE.BoxGeometry;
  propFrameMat: THREE.MeshLambertMaterial;
  arrowRightMats: THREE.Material[];
  arrowLeftMats: THREE.Material[];
  barrierPanelMat: THREE.MeshLambertMaterial;
}

function createSharedPropAssets(
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[]
): SharedPropAssets {
  const poleGeom = new THREE.CylinderGeometry(0.042, 0.048, 2.35, 8);
  poleGeom.translate(0, 1.18, 0);
  const basePlateGeom = new THREE.CylinderGeometry(0.18, 0.21, 0.06, 8);
  basePlateGeom.translate(0, 0.03, 0);
  const bracketTopGeom = new THREE.BoxGeometry(0.24, 0.08, 0.09);
  bracketTopGeom.translate(0, 2.08, -0.04);
  const bracketBotGeom = new THREE.BoxGeometry(0.24, 0.08, 0.09);
  bracketBotGeom.translate(0, 1.72, -0.04);
  const capGeom = new THREE.BoxGeometry(1.56, 0.07, 0.08);
  capGeom.translate(0, 2.21, 0.03);

  const signFrameGeom = mergePartGeometries([
    { geom: basePlateGeom, color: 0x334155 },
    { geom: poleGeom, color: 0xb6c0cb },
    { geom: bracketTopGeom, color: 0x334155 },
    { geom: bracketBotGeom, color: 0x334155 },
    { geom: capGeom, color: 0xea580c },
  ]);

  const boardGeom = new THREE.BoxGeometry(1.52, 0.56, 0.06);
  boardGeom.translate(0, 1.90, 0.03);

  const barrierParts: GeometryPartInput[] = [];
  const leftFoot = new THREE.BoxGeometry(0.10, 0.05, 0.58);
  leftFoot.translate(-0.96, 0.025, 0);
  barrierParts.push({ geom: leftFoot, color: 0x334155 });

  const rightFoot = new THREE.BoxGeometry(0.10, 0.05, 0.58);
  rightFoot.translate(0.96, 0.025, 0);
  barrierParts.push({ geom: rightFoot, color: 0x334155 });

  const leftLeg = new THREE.BoxGeometry(0.055, 1.02, 0.055);
  leftLeg.translate(-1.02, 0.52, 0);
  barrierParts.push({ geom: leftLeg, color: 0xb6c0cb });

  const rightLeg = new THREE.BoxGeometry(0.055, 1.02, 0.055);
  rightLeg.translate(1.02, 0.52, 0);
  barrierParts.push({ geom: rightLeg, color: 0xb6c0cb });

  const topRail = new THREE.BoxGeometry(2.12, 0.055, 0.055);
  topRail.translate(0, 1.03, 0);
  barrierParts.push({ geom: topRail, color: 0xb6c0cb });

  const botRail = new THREE.BoxGeometry(2.12, 0.055, 0.055);
  botRail.translate(0, 0.16, 0);
  barrierParts.push({ geom: botRail, color: 0xb6c0cb });

  for (let p = -2; p <= 2; p++) {
    const picket = new THREE.BoxGeometry(0.032, 0.92, 0.032);
    picket.translate(p * 0.36, 0.56, 0);
    barrierParts.push({ geom: picket, color: 0xb6c0cb });
  }

  const barrierFrameGeom = mergePartGeometries(barrierParts);
  const barrierPanelGeom = new THREE.BoxGeometry(1.94, 0.46, 0.038);
  barrierPanelGeom.translate(0, 0.64, 0.03);

  geometriesToDispose.push(signFrameGeom, boardGeom, barrierFrameGeom, barrierPanelGeom);

  const propFrameMat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    flatShading: true,
    fog: true,
  });
  const boardSideMat = new THREE.MeshLambertMaterial({ color: 0x1f2937, fog: true });

  const arrowRightTex = createRaceArrowTexture(true);
  const arrowLeftTex = createRaceArrowTexture(false);
  const barrierTex = createBarrierPanelTexture();
  texturesToDispose.push(arrowRightTex, arrowLeftTex, barrierTex);

  const arrowRightFaceMat = new THREE.MeshLambertMaterial({ map: arrowRightTex, fog: true });
  const arrowLeftFaceMat = new THREE.MeshLambertMaterial({ map: arrowLeftTex, fog: true });
  const barrierPanelMat = new THREE.MeshLambertMaterial({ map: barrierTex, fog: true });

  materialsToDispose.push(
    propFrameMat,
    boardSideMat,
    arrowRightFaceMat,
    arrowLeftFaceMat,
    barrierPanelMat
  );

  // BoxGeometry material order: [+x, -x, +y, -y, +z (front), -z (back)]
  const arrowRightMats = [
    boardSideMat,
    boardSideMat,
    boardSideMat,
    boardSideMat,
    arrowRightFaceMat,
    arrowLeftFaceMat,
  ];
  const arrowLeftMats = [
    boardSideMat,
    boardSideMat,
    boardSideMat,
    boardSideMat,
    arrowLeftFaceMat,
    arrowRightFaceMat,
  ];

  return {
    signFrameGeom,
    boardGeom,
    barrierFrameGeom,
    barrierPanelGeom,
    propFrameMat,
    arrowRightMats,
    arrowLeftMats,
    barrierPanelMat,
  };
}

/**
 * Builds a consolidated 2-part European Grand Tour yellow/black directional arrow signpost.
 * Pivot is at bottom-center (y = 0) so it sits flush on the road/verge surface.
 */
function buildDirectionArrowSign(
  assets: SharedPropAssets,
  pointRight: boolean
): THREE.Group {
  const sign = new THREE.Group();

  const frameMesh = new THREE.Mesh(assets.signFrameGeom, assets.propFrameMat);
  frameMesh.castShadow = false;
  sign.add(frameMesh);

  const board = new THREE.Mesh(
    assets.boardGeom,
    pointRight ? assets.arrowRightMats : assets.arrowLeftMats
  );
  board.castShadow = false;
  sign.add(board);

  return sign;
}

const TMP_BARRIER_MAT = new THREE.Matrix4();
const TMP_BARRIER_POS = new THREE.Vector3();
const TMP_BARRIER_QUAT = new THREE.Quaternion();
const TMP_BARRIER_SCALE = new THREE.Vector3(1, 1, 1);
const BARRIER_UP_Y = new THREE.Vector3(0, 1, 0);

/**
 * Builds the pass-specific race furniture sub-group (instanced light barriers across closed legs +
 * consolidated Grand Tour direction arrow pointing down the active exit leg).
 */
function buildPassFurnitureGroup(
  junc: RoadJunction3D,
  passIndex: 1 | 2,
  course: CourseRoute,
  roadSurfaceElevM: number,
  sampleProfile: JunctionSurfaceProfileSampler,
  assets: SharedPropAssets
): THREE.Group {
  const group = new THREE.Group();
  group.name = `road-junction-${junc.id}-pass${passIndex}-props`;

  const isLegActive = (leg: RoadJunctionLeg3D) =>
    passIndex === 1 ? leg.activeOnPass1 : leg.activeOnPass2;
  const isLegExit = (leg: RoadJunctionLeg3D) =>
    passIndex === 1 ? leg.exitOnPass1 : leg.exitOnPass2;

  const entryLeg = junc.legs.find((l) => isLegActive(l) && !isLegExit(l)) ?? null;
  const exitLeg = junc.legs.find((l) => isLegExit(l)) ?? null;

  // 1. Collect closed-leg barrier transforms and batch them into 2 InstancedMeshes (frame + panel)
  const barrierPlacements: Array<{ x: number; y: number; z: number; yaw: number }> = [];
  for (let i = 0; i < junc.legs.length; i++) {
    const leg = junc.legs[i];
    if (isLegActive(leg)) continue;

    const prof = sampleProfile(leg.mouthDistM, course);
    const hw = prof.halfWidthM;
    const lr = legLeftRight(leg);

    // Position the barrier row just inside the closed leg mouth so it never encroaches on the open route
    const backFromMouth = Math.min(2.2, Math.max(0.8, leg.reachM * 0.15));
    const rowCx = leg.mouthX - leg.dirX * backFromMouth;
    const rowCz = leg.mouthZ - leg.dirZ * backFromMouth;

    // Orient barrier face toward approaching riders (-leg.dir)
    const yaw = Math.atan2(-leg.dirX, -leg.dirZ);
    const usableSpan = hw * 1.72;
    const barrierCount = clamp(Math.round(usableSpan / 2.25), 2, 3);
    const spacing = Math.min(2.24, usableSpan / barrierCount);

    for (let b = 0; b < barrierCount; b++) {
      const lat = (b - (barrierCount - 1) * 0.5) * spacing;
      const bx = rowCx + lr.rx * lat;
      const bz = rowCz + lr.rz * lat;
      const by = evalJunctionBaseY(junc, bx, bz) + roadSurfaceElevM + 0.015;
      barrierPlacements.push({ x: bx, y: by, z: bz, yaw });
    }
  }

  if (barrierPlacements.length > 0) {
    const frameInst = new THREE.InstancedMesh(
      assets.barrierFrameGeom,
      assets.propFrameMat,
      barrierPlacements.length
    );
    const panelInst = new THREE.InstancedMesh(
      assets.barrierPanelGeom,
      assets.barrierPanelMat,
      barrierPlacements.length
    );
    frameInst.name = `road-junction-${junc.id}-pass${passIndex}-barrier-frames`;
    panelInst.name = `road-junction-${junc.id}-pass${passIndex}-barrier-panels`;
    frameInst.castShadow = false;
    panelInst.castShadow = false;
    frameInst.matrixAutoUpdate = false;
    panelInst.matrixAutoUpdate = false;

    for (let k = 0; k < barrierPlacements.length; k++) {
      const bp = barrierPlacements[k];
      TMP_BARRIER_POS.set(bp.x, bp.y, bp.z);
      TMP_BARRIER_QUAT.setFromAxisAngle(BARRIER_UP_Y, bp.yaw);
      TMP_BARRIER_MAT.compose(TMP_BARRIER_POS, TMP_BARRIER_QUAT, TMP_BARRIER_SCALE);
      frameInst.setMatrixAt(k, TMP_BARRIER_MAT);
      panelInst.setMatrixAt(k, TMP_BARRIER_MAT);
    }
    frameInst.instanceMatrix.needsUpdate = true;
    panelInst.instanceMatrix.needsUpdate = true;
    frameInst.computeBoundingSphere();
    panelInst.computeBoundingSphere();
    group.add(frameInst);
    group.add(panelInst);
  }

  // 2. Place a crisp yellow/black Grand Tour direction arrow board facing approaching riders
  if (entryLeg && exitLeg) {
    // Approach heading vector = INTO the junction along -entryLeg.dir
    const appX = -entryLeg.dirX;
    const appZ = -entryLeg.dirZ;
    // Signed turn cross product: positive = exit is to the RIGHT of approach, negative = LEFT
    // In XZ: right of (appX, appZ) is (-appZ, appX)
    const rightDot = exitLeg.dirX * -appZ + exitLeg.dirZ * appX;
    const pointRight = rightDot >= 0;

    // Position the arrow sign prominently beside the first closed leg (near the fork gore / far corner)
    // so approaching riders see it cleanly dead-ahead without blocking the active carriageway
    const closedLeg = junc.legs.find((l) => !isLegActive(l)) ?? null;
    let signX: number;
    let signZ: number;
    if (closedLeg) {
      const closedProf = sampleProfile(closedLeg.mouthDistM, course);
      const backM = Math.min(1.6, closedLeg.reachM * 0.12);
      const lr = legLeftRight(closedLeg);
      // Tuck slightly toward the outer edge of the closed leg mouth facing incoming riders
      const sideShift = closedProf.halfWidthM * 0.15 * (pointRight ? -1 : 1);
      signX = closedLeg.mouthX - closedLeg.dirX * backM + lr.rx * sideShift;
      signZ = closedLeg.mouthZ - closedLeg.dirZ * backM + lr.rz * sideShift;
    } else {
      const exitProf = sampleProfile(exitLeg.mouthDistM, course);
      const lr = legLeftRight(exitLeg);
      const side = pointRight ? -1 : 1;
      signX = exitLeg.mouthX + lr.rx * (exitProf.halfWidthM + 1.15) * side;
      signZ = exitLeg.mouthZ + lr.rz * (exitProf.halfWidthM + 1.15) * side;
    }

    const signY = evalJunctionBaseY(junc, signX, signZ) + roadSurfaceElevM + 0.015;
    const sign = buildDirectionArrowSign(assets, pointRight);
    sign.position.set(signX, signY, signZ);
    // Face directly back toward approaching riders (+entryLeg.dir)
    sign.rotation.y = Math.atan2(entryLeg.dirX, entryLeg.dirZ);
    sign.matrixAutoUpdate = false;
    sign.updateMatrix();
    group.add(sign);
  }

  return group;
}

/**
 * Builds all realistic European 3D intersections (seamless paved aprons with rounded Bezier fillets,
 * curved verge collars, European lane markings & gore chevrons, and pass-aware Grand Tour direction
 * signs & light race barriers) for every detected fork and 4-way crossing on the course.
 */
export function buildRoadIntersectionsGroup(
  spline: CourseSpline3D,
  course: CourseRoute,
  roadSurfaceElevM: number,
  sampleProfile: JunctionSurfaceProfileSampler,
  tarmacTex: THREE.Texture,
  cobblesTex: THREE.Texture,
  sterratoTex: THREE.Texture,
  vergeMat: THREE.Material,
  geometriesToDispose: THREE.BufferGeometry[],
  materialsToDispose: THREE.Material[],
  texturesToDispose: THREE.Texture[],
  ribinouTex?: THREE.Texture
): BuiltRoadIntersections | null {
  const junctions = spline.roadJunctions;
  if (junctions.length === 0) return null;

  const root = new THREE.Group();
  root.name = 'road-intersections';

  const apronTarmacMat = new THREE.MeshLambertMaterial({
    map: tarmacTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
    fog: true,
  });
  const apronCobblesMat = new THREE.MeshLambertMaterial({
    map: cobblesTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
    fog: true,
  });
  const apronSterratoMat = new THREE.MeshLambertMaterial({
    map: sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
    fog: true,
  });
  const apronRibinouMat = new THREE.MeshLambertMaterial({
    map: ribinouTex ?? sterratoTex,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
    fog: true,
  });
  const paintMat = new THREE.MeshLambertMaterial({
    color: 0xe6ebf0,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -5,
    fog: true,
  });
  materialsToDispose.push(apronTarmacMat, apronCobblesMat, apronSterratoMat, apronRibinouMat, paintMat);
  const apronMats = [apronTarmacMat, apronCobblesMat, apronSterratoMat, apronRibinouMat];

  const propAssets = createSharedPropAssets(
    geometriesToDispose,
    materialsToDispose,
    texturesToDispose
  );

  const entries: JunctionVisibilityEntry[] = [];

  for (let i = 0; i < junctions.length; i++) {
    const junc = junctions[i];
    const surfaceGroup = buildSingleJunctionSurfaceMeshes(
      junc,
      course,
      roadSurfaceElevM,
      sampleProfile,
      apronMats,
      vergeMat,
      paintMat,
      geometriesToDispose
    );
    root.add(surfaceGroup);

    const pass1Props = buildPassFurnitureGroup(
      junc,
      1,
      course,
      roadSurfaceElevM,
      sampleProfile,
      propAssets
    );
    const pass2Props = buildPassFurnitureGroup(
      junc,
      2,
      course,
      roadSurfaceElevM,
      sampleProfile,
      propAssets
    );
    pass1Props.visible = true;
    pass2Props.visible = false;
    root.add(pass1Props);
    root.add(pass2Props);

    entries.push({
      apronRoot: surfaceGroup,
      pass1Props,
      pass2Props,
      centerX: junc.x,
      centerY: junc.y + roadSurfaceElevM,
      centerZ: junc.z,
      radius: junc.radiusM + 8.0,
      passSwitchDistM: junc.passSwitchDistM,
    });
  }

  return {
    root,
    entries,
    junctionCount: junctions.length,
  };
}
