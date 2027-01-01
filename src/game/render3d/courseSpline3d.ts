/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import { getElevationAtDistance } from '../track.ts';
import type { GraphicsPresetTier } from './graphicsPresets.ts';
import {
  buildRacingLineLUTFromArrays,
  DEFAULT_RACING_LINE_CONFIG,
  sampleRacingLineGuidance as sampleRacingLineGuidanceLUT,
  type RacingLineGuidance,
  type RacingLineLUT,
} from '../../engine/racingLineSolver.ts';

export const DEFAULT_SPLINE_STEP_METERS = 2.5;
export const DEFAULT_LEAD_IN_METERS = 150;
export const DEFAULT_LEAD_OUT_METERS = 200;

const METERS_PER_DEGREE_LAT = 111194.92664455873;
const DEG_TO_RAD = Math.PI / 180;
const CORRIDOR_EDGE_MARGIN_M = 0.60;
const RACING_LINE_EDGE_MARGIN_M = 0.90;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type RoadOverlapType3D = 'none' | 'same-dir' | 'opposite-dir' | 'crossing';

export type CircuitMode3D = 'point-to-point' | 'closed-loop' | 'approach-circuit';

export interface TurnaroundBulb3D {
  x: number;
  y: number;
  z: number;
  radiusM: number;
  distM: number;
}

export type RoadJunctionKind3D = 'fork' | 'crossing';

export interface RoadJunctionLeg3D {
  /** World-space centerline position where this leg meets its regular road ribbon */
  mouthX: number;
  mouthY: number;
  mouthZ: number;
  /** Outward horizontal unit direction along this leg away from the junction hub */
  dirX: number;
  dirZ: number;
  /** Local road vertical slope dy/ds along the outward leg direction */
  slopeY: number;
  /** Course distance (m) of this leg's mouth sample */
  mouthDistM: number;
  /** Outward distance (m) from hub center to this leg mouth */
  reachM: number;
  /** True if this leg is the shared trunk stem of a fork (used on both passes) */
  isTrunk: boolean;
  /** True if Pass 1 traverses this leg (entering or exiting) */
  activeOnPass1: boolean;
  /** True if Pass 2 traverses this leg (entering or exiting) */
  activeOnPass2: boolean;
  /** True if Pass 1 exits the junction via this leg */
  exitOnPass1: boolean;
  /** True if Pass 2 exits the junction via this leg */
  exitOnPass2: boolean;
}

export interface RoadJunction3D {
  id: number;
  kind: RoadJunctionKind3D;
  /** World-space hub position at spline centerline height (before ROAD_SURFACE_ELEV_M) */
  x: number;
  y: number;
  z: number;
  /** Local road surface normal at hub */
  upX: number;
  upY: number;
  upZ: number;
  /** Course distance on Pass 1 at the hub */
  pass1DistM: number;
  /** Course distance on Pass 2 at the hub */
  pass2DistM: number;
  /** Midpoint course distance used to switch Pass 1 vs Pass 2 race furniture */
  passSwitchDistM: number;
  /** Footprint radius (m) enclosing the flared apron and rounded fillets */
  radiusM: number;
  /** Outgoing legs sorted clockwise in XZ by atan2(mouthZ - z, mouthX - x) */
  legs: RoadJunctionLeg3D[];
}

const OVERLAP_NONE = 0;
const OVERLAP_SAME_DIR = 1;
const OVERLAP_OPPOSITE_DIR = 2;
const OVERLAP_CROSSING = 3;

const OVERLAP_CODE_TO_TYPE: readonly RoadOverlapType3D[] = [
  'none',
  'same-dir',
  'opposite-dir',
  'crossing',
];

export interface RoadFrame3D {
  position: Vec3;
  tangent: Vec3;
  right: Vec3;
  up: Vec3;
  grade: number;
  curvature: number;
  overlapType: RoadOverlapType3D;
  isCanonicalPass: boolean;
  twoWayBlend: number;
}

export interface TurnCurvatureSample3D {
  /** Smoothed curvature centered at the rider's current distance (rad/m; + = right, - = left). */
  current: number;
  /** Smoothed curvature sampled `lookaheadM` ahead of the rider (rad/m; + = right, - = left). */
  ahead: number;
  /** Blended anticipation curvature for bike lean & corner entry preparation (rad/m). */
  combined: number;
}

export function createTurnCurvatureSample3D(): TurnCurvatureSample3D {
  return {
    current: 0,
    ahead: 0,
    combined: 0,
  };
}

export interface RacingLineSample3D {
  /** Signed road centerline curvature at local cornering resolution (rad/m; + = right, - = left). */
  roadCurvature: number;
  /** Signed curvature along the precomputed minimum-curvature racing line (rad/m; + = right, - = left). */
  idealCurvature: number;
  /** Optimal lateral offset of the racing line from road centerline (meters; + = right, - = left). */
  idealOffset: number;
}

export function createRacingLineSample3D(): RacingLineSample3D {
  return {
    roadCurvature: 0,
    idealCurvature: 0,
    idealOffset: 0,
  };
}

export function createRoadFrame3D(): RoadFrame3D {
  return {
    position: { x: 0, y: 0, z: 0 },
    tangent: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    grade: 0,
    curvature: 0,
    overlapType: 'none',
    isCanonicalPass: true,
    twoWayBlend: 0,
  };
}

export interface CourseSplineOptions {
  stepMeters?: number;
  leadInMeters?: number;
  leadOutMeters?: number;
  wetness?: number;
}

export type RoadSubdivisionQuality = GraphicsPresetTier;

export interface AdaptiveSubdivisionConfig {
  maxStepM: number;
  minStepM: number;
  maxHeadingDeltaRad: number;
  maxChordErrorM: number;
}

export function getAdaptiveSubdivisionConfig(
  quality: RoadSubdivisionQuality = 'high'
): AdaptiveSubdivisionConfig {
  if (quality === 'low') {
    return {
      maxStepM: 15.0,
      minStepM: 3.5,
      maxHeadingDeltaRad: 3.2 * DEG_TO_RAD,
      maxChordErrorM: 0.11,
    };
  }
  if (quality === 'medium') {
    return {
      maxStepM: 13.5,
      minStepM: 2.2,
      maxHeadingDeltaRad: 2.0 * DEG_TO_RAD,
      maxChordErrorM: 0.06,
    };
  }
  return {
    maxStepM: 12.0,
    minStepM: 1.25,
    maxHeadingDeltaRad: 1.25 * DEG_TO_RAD,
    maxChordErrorM: 0.04,
  };
}

export interface AdaptiveRoadStations3D {
  count: number;
  qualityTier: RoadSubdivisionQuality;
  distM: Float64Array;
  arcLengthM: Float64Array;
  posX: Float64Array;
  posY: Float64Array;
  posZ: Float64Array;
  tanX: Float32Array;
  tanY: Float32Array;
  tanZ: Float32Array;
  rightX: Float32Array;
  rightZ: Float32Array;
  upX: Float32Array;
  upY: Float32Array;
  upZ: Float32Array;
  localCurvature: Float32Array;
  innerTurnRadiusM: Float32Array;
}

export interface AdaptiveStationOptions {
  qualityTier?: RoadSubdivisionQuality;
  pinnedDistances?: readonly number[];
}

export interface HairpinCrossSectionLimits {
  leftRoadHalfW: number;
  rightRoadHalfW: number;
  leftEdgeInsetM: number;
  rightEdgeInsetM: number;
  leftBarrierLatM: number;
  rightBarrierLatM: number;
  leftWallScale: number;
  rightWallScale: number;
  leftMaxVergeReachM: number;
  rightMaxVergeReachM: number;
}

export function createHairpinCrossSectionLimits(): HairpinCrossSectionLimits {
  return {
    leftRoadHalfW: 3.75,
    rightRoadHalfW: 3.75,
    leftEdgeInsetM: 0.35,
    rightEdgeInsetM: 0.35,
    leftBarrierLatM: 4.4,
    rightBarrierLatM: 4.4,
    leftWallScale: 1.0,
    rightWallScale: 1.0,
    leftMaxVergeReachM: 12.25,
    rightMaxVergeReachM: 12.25,
  };
}

/**
 * Clamps cross-section lateral offsets on the inside of tight switchbacks/hairpins
 * so inner road edges, white lines, guardrails, retaining walls, and verge aprons
 * never self-intersect or fold past the local turn center.
 */
export function computeHairpinCrossSectionLimits(
  localCurvature: number,
  nominalHalfWidthM: number,
  nominalEdgeInsetM: number,
  barrierOffsetM: number,
  nominalVergeReachM: number,
  out: HairpinCrossSectionLimits
): HairpinCrossSectionLimits {
  const absCurv = Math.abs(localCurvature);
  const turnRadiusM = absCurv > 1e-4 ? 1.0 / absCurv : Infinity;
  const leftIsInside = localCurvature < -1e-4;
  const rightIsInside = localCurvature > 1e-4;

  const evalSide = (isInside: boolean) => {
    if (!isInside || !Number.isFinite(turnRadiusM)) {
      return {
        roadHalfW: nominalHalfWidthM,
        edgeInsetM: nominalEdgeInsetM,
        barrierLatM: nominalHalfWidthM + barrierOffsetM,
        wallScale: 1.0,
        maxVergeReachM: nominalVergeReachM,
      };
    }
    const safeRoadHalfW = Math.min(nominalHalfWidthM, Math.max(1.45, turnRadiusM - 1.35));
    const widthRatio = safeRoadHalfW / Math.max(0.5, nominalHalfWidthM);
    const edgeInsetM = nominalEdgeInsetM * widthRatio;
    const maxBarrierAbsLat = Math.max(safeRoadHalfW + 0.16, turnRadiusM - 0.65);
    const barrierLatM = Math.min(safeRoadHalfW + barrierOffsetM, maxBarrierAbsLat);
    const wallRaw = (turnRadiusM - safeRoadHalfW - 0.55) / 1.0;
    const wallScale = wallRaw < 0.25 ? 0.25 : wallRaw > 1.0 ? 1.0 : wallRaw;
    const maxVergeReachM = Math.max(
      0.35,
      Math.min(nominalVergeReachM, turnRadiusM - safeRoadHalfW - 0.55)
    );
    return { roadHalfW: safeRoadHalfW, edgeInsetM, barrierLatM, wallScale, maxVergeReachM };
  };

  const l = evalSide(leftIsInside);
  const r = evalSide(rightIsInside);
  out.leftRoadHalfW = l.roadHalfW;
  out.rightRoadHalfW = r.roadHalfW;
  out.leftEdgeInsetM = l.edgeInsetM;
  out.rightEdgeInsetM = r.edgeInsetM;
  out.leftBarrierLatM = l.barrierLatM;
  out.rightBarrierLatM = r.barrierLatM;
  out.leftWallScale = l.wallScale;
  out.rightWallScale = r.wallScale;
  out.leftMaxVergeReachM = l.maxVergeReachM;
  out.rightMaxVergeReachM = r.maxVergeReachM;
  return out;
}

/**
 * Deterministic 32-bit FNV-1a string hash for repeatable synthetic S-curves per course ID.
 */
function hashStringFNV1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic [0, 1) value derived from seed + salt.
 */
function seededUnit(seed: number, salt: number): number {
  let x = (seed ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * In-place 1D binomial smoothing pass [0.25, 0.5, 0.25] keeping endpoints anchored.
 */
function smoothArrayInPlace(arr: Float64Array, startIdx: number, endIdx: number, passes: number): void {
  const len = endIdx - startIdx + 1;
  if (len < 3 || passes <= 0) return;
  const scratch = new Float64Array(len);
  for (let p = 0; p < passes; p++) {
    scratch[0] = arr[startIdx];
    scratch[len - 1] = arr[endIdx];
    for (let i = 1; i < len - 1; i++) {
      scratch[i] = 0.25 * arr[startIdx + i - 1] + 0.5 * arr[startIdx + i] + 0.25 * arr[startIdx + i + 1];
    }
    for (let i = 0; i < len; i++) {
      arr[startIdx + i] = scratch[i];
    }
  }
}

/**
 * In-place 5-tap Gaussian smoothing filter ([1, 4, 6, 4, 1] / 16) with clamped endpoints.
 */
function smoothGaussian5TapInPlace(arr: Float64Array | Float32Array, passes: number): void {
  const n = arr.length;
  if (n < 3 || passes <= 0) return;
  const scratch = new Float64Array(n);
  const last = n - 1;
  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      const iM2 = i - 2 < 0 ? 0 : i - 2;
      const iM1 = i - 1 < 0 ? 0 : i - 1;
      const iP1 = i + 1 > last ? last : i + 1;
      const iP2 = i + 2 > last ? last : i + 2;
      scratch[i] =
        (arr[iM2] + 4 * arr[iM1] + 6 * arr[i] + 4 * arr[iP1] + arr[iP2]) * 0.0625;
    }
    arr.set(scratch);
  }
}

/**
 * Wide multi-pass Gaussian smoother across fixed-step curvature LUT samples so
 * bend curvature ramps smoothly over 60-100m regardless of LUT spacing (`stepM`).
 */
function smoothWideGaussianInPlace(arr: Float64Array, stepM: number, passes: number): void {
  const n = arr.length;
  if (n < 3 || passes <= 0) return;
  const scratch = new Float64Array(n);
  const last = n - 1;
  const stride = Math.max(1, Math.round(6 / stepM));

  for (let p = 0; p < passes; p++) {
    for (let i = 0; i < n; i++) {
      const iM2 = i - stride * 2 < 0 ? 0 : i - stride * 2;
      const iM1 = i - stride < 0 ? 0 : i - stride;
      const iP1 = i + stride > last ? last : i + stride;
      const iP2 = i + stride * 2 > last ? last : i + stride * 2;
      scratch[i] =
        (arr[iM2] + 4 * arr[iM1] + 6 * arr[i] + 4 * arr[iP1] + arr[iP2]) * 0.0625;
    }
    arr.set(scratch);
  }

  if (stride > 1) {
    smoothGaussian5TapInPlace(arr, 1);
  }
}

interface CentripetalEvalResult {
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
}

/**
 * Allocation-free Barry-Goldman centripetal Catmull-Rom (`alpha = 0.5`) evaluator in (X, Z)
 * with analytical derivatives (`dx`, `dz`) for exact C1 horizontal tangents on uneven point spacings.
 */
function evalCentripetalCatmullRomXZ(
  p0x: number,
  p0z: number,
  p1x: number,
  p1z: number,
  p2x: number,
  p2z: number,
  p3x: number,
  p3z: number,
  u: number,
  out: CentripetalEvalResult
): CentripetalEvalResult {
  const uc = u < 0 ? 0 : u > 1 ? 1 : u;

  const d01 = Math.hypot(p1x - p0x, p1z - p0z);
  const d12 = Math.hypot(p2x - p1x, p2z - p1z);
  const d23 = Math.hypot(p3x - p2x, p3z - p2z);

  if (d12 < 1e-6) {
    out.x = p1x;
    out.z = p1z;
    out.dx = p3x - p0x;
    out.dz = p3z - p0z;
    return out;
  }

  // Alpha = 0.5 centripetal knot intervals (reflect degenerate boundary spans cleanly)
  const dt12 = Math.sqrt(d12);
  const dt01 = d01 >= 1e-4 ? Math.sqrt(d01) : dt12;
  const dt23 = d23 >= 1e-4 ? Math.sqrt(d23) : dt12;

  const r0x = d01 >= 1e-4 ? p0x : 2 * p1x - p2x;
  const r0z = d01 >= 1e-4 ? p0z : 2 * p1z - p2z;
  const r3x = d23 >= 1e-4 ? p3x : 2 * p2x - p1x;
  const r3z = d23 >= 1e-4 ? p3z : 2 * p2z - p1z;

  const t0 = -dt01;
  const t1 = 0;
  const t2 = dt12;
  const t3 = dt12 + dt23;
  const t = uc * dt12;

  const inv10 = 1 / dt01;
  const inv21 = 1 / dt12;
  const inv32 = 1 / dt23;
  const inv20 = 1 / (dt01 + dt12);
  const inv31 = 1 / (dt12 + dt23);

  const w10a = (t1 - t) * inv10;
  const w10b = (t - t0) * inv10;
  const w21a = (t2 - t) * inv21;
  const w21b = (t - t1) * inv21;
  const w32a = (t3 - t) * inv32;
  const w32b = (t - t2) * inv32;

  const w20a = (t2 - t) * inv20;
  const w20b = (t - t0) * inv20;
  const w31a = (t3 - t) * inv31;
  const w31b = (t - t1) * inv31;

  // X coordinate + derivative wrt t
  const a1x = w10a * r0x + w10b * p1x;
  const a2x = w21a * p1x + w21b * p2x;
  const a3x = w32a * p2x + w32b * r3x;
  const da1x = (p1x - r0x) * inv10;
  const da2x = (p2x - p1x) * inv21;
  const da3x = (r3x - p2x) * inv32;

  const b1x = w20a * a1x + w20b * a2x;
  const b2x = w31a * a2x + w31b * a3x;
  const db1x = (a2x - a1x) * inv20 + w20a * da1x + w20b * da2x;
  const db2x = (a3x - a2x) * inv31 + w31a * da2x + w31b * da3x;

  out.x = w21a * b1x + w21b * b2x;
  out.dx = (b2x - b1x) * inv21 + w21a * db1x + w21b * db2x;

  // Z coordinate + derivative wrt t
  const a1z = w10a * r0z + w10b * p1z;
  const a2z = w21a * p1z + w21b * p2z;
  const a3z = w32a * p2z + w32b * r3z;
  const da1z = (p1z - r0z) * inv10;
  const da2z = (p2z - p1z) * inv21;
  const da3z = (r3z - p2z) * inv32;

  const b1z = w20a * a1z + w20b * a2z;
  const b2z = w31a * a2z + w31b * a3z;
  const db1z = (a2z - a1z) * inv20 + w20a * da1z + w20b * da2z;
  const db2z = (a3z - a2z) * inv31 + w31a * da2z + w31b * da3z;

  out.z = w21a * b1z + w21b * b2z;
  out.dz = (b2z - b1z) * inv21 + w21a * db1z + w21b * db2z;

  return out;
}

interface FittedPlanarCurve {
  x: Float64Array;
  z: Float64Array;
  cumS: Float64Array;
  totalLenM: number;
}

/**
 * Fits a continuous centripetal Catmull-Rom (`alpha = 0.5`) spline directly across raw
 * planar `(x, z)` control points without pre-linearizing chords, guaranteeing zero overshoot
 * or cusps on unevenly spaced GPX coordinates while tracking true arc length `cumS`.
 */
function fitSmoothCentripetalPolylineXZ(
  rawX: Float64Array,
  rawZ: Float64Array,
  rawCount: number,
  closedLoop = false
): FittedPlanarCurve {
  const rawCumS = new Float64Array(rawCount);
  for (let i = 1; i < rawCount; i++) {
    rawCumS[i] = rawCumS[i - 1] + Math.hypot(rawX[i] - rawX[i - 1], rawZ[i] - rawZ[i - 1]);
  }
  const totalRawLenM = rawCumS[rawCount - 1];
  if (totalRawLenM <= 1e-3 || rawCount < 2) {
    return {
      x: rawX.slice(0, rawCount),
      z: rawZ.slice(0, rawCount),
      cumS: rawCumS,
      totalLenM: totalRawLenM,
    };
  }

  // Deduplicate only near-coincident GPX micro-jitter (< 0.45m, always pinning endpoints)
  const minSpacingM = Math.min(0.45, totalRawLenM * 0.004);
  const ctrlXList: number[] = [rawX[0]];
  const ctrlZList: number[] = [rawZ[0]];
  for (let i = 1; i < rawCount - 1; i++) {
    const lastX = ctrlXList[ctrlXList.length - 1];
    const lastZ = ctrlZList[ctrlZList.length - 1];
    if (Math.hypot(rawX[i] - lastX, rawZ[i] - lastZ) >= minSpacingM) {
      ctrlXList.push(rawX[i]);
      ctrlZList.push(rawZ[i]);
    }
  }
  if (rawCount >= 2) {
    const endX = rawX[rawCount - 1];
    const endZ = rawZ[rawCount - 1];
    const lastX = ctrlXList[ctrlXList.length - 1];
    const lastZ = ctrlZList[ctrlZList.length - 1];
    if (ctrlXList.length >= 2 && Math.hypot(endX - lastX, endZ - lastZ) < minSpacingM * 0.5) {
      ctrlXList[ctrlXList.length - 1] = endX;
      ctrlZList[ctrlZList.length - 1] = endZ;
    } else {
      ctrlXList.push(endX);
      ctrlZList.push(endZ);
    }
  }

  // Collapse redundant collinear/micro-jag vertices and short OSM junction/roundabout chords
  // before filleting so tight consecutive vertices do not starve corner reach (keep endpoints pinned).
  // Evaluate sequentially against the last kept vertex and verify all skipped vertices stay within
  // the perpendicular error bound so densely sampled smooth curves are never flattened into chords.
  for (let pass = 0; pass < 3 && ctrlXList.length > 3; pass++) {
    const len = ctrlXList.length;
    const nextX: number[] = [ctrlXList[0]];
    const nextZ: number[] = [ctrlZList[0]];
    let lastKeptIdx = 0;
    let dropped = false;
    for (let i = 1; i < len - 1; i++) {
      const ax = ctrlXList[lastKeptIdx];
      const az = ctrlZList[lastKeptIdx];
      const px = ctrlXList[i];
      const pz = ctrlZList[i];
      const bx = ctrlXList[i + 1];
      const bz = ctrlZList[i + 1];

      const dxIn = px - ax;
      const dzIn = pz - az;
      const dxOut = bx - px;
      const dzOut = bz - pz;
      const lenIn = Math.hypot(dxIn, dzIn);
      const lenOut = Math.hypot(dxOut, dzOut);

      const chordDx = bx - ax;
      const chordDz = bz - az;
      const chordLen = Math.hypot(chordDx, chordDz);
      const perpDist =
        chordLen > 1e-6
          ? Math.abs(chordDx * dzIn - chordDz * dxIn) / chordLen
          : lenIn;

      // Local geometry relative to immediate neighbors P[i-1] -> P[i] -> P[i+1]
      const prevX = ctrlXList[i - 1];
      const prevZ = ctrlZList[i - 1];
      const localDxIn = px - prevX;
      const localDzIn = pz - prevZ;
      const localLenIn = Math.hypot(localDxIn, localDzIn);
      const localChordDx = bx - prevX;
      const localChordDz = bz - prevZ;
      const localChordLen = Math.hypot(localChordDx, localChordDz);
      const localPerpDist =
        localChordLen > 1e-6
          ? Math.abs(localChordDx * localDzIn - localChordDz * localDxIn) / localChordLen
          : localLenIn;
      let localTurnRad = 0;
      if (localLenIn > 1e-6 && lenOut > 1e-6) {
        const cosLocal = (localDxIn * dxOut + localDzIn * dzOut) / (localLenIn * lenOut);
        localTurnRad = Math.acos(cosLocal < -1 ? -1 : cosLocal > 1 ? 1 : cosLocal);
      }

      // Collinear/micro-jag bound stays capped at 2.2m (and <= 0.6% of local chord so smooth arcs
      // and tight hairpins are never flattened into polygonal corners exceeding cornerThreshRad).
      const collinearLimit = Math.min(2.2, 0.006 * localChordLen);
      const isCollinear = perpDist < collinearLimit && localPerpDist < collinearLimit;
      const isMicroJunction =
        Math.min(localLenIn, lenOut) < 10.0 &&
        localTurnRad > 35 * DEG_TO_RAD &&
        localPerpDist < 3.5 &&
        perpDist < 3.5;

      // Preserve smooth S-curve inflection vertices where adjacent legs bend in strictly
      // opposite directions (dropping the inflection vertex sharpens the curvature transition).
      let isInflection = false;
      if (
        isCollinear &&
        !isMicroJunction &&
        i >= 2 &&
        i <= len - 3 &&
        Math.min(localLenIn, lenOut) < 12.0
      ) {
        const cPrev =
          (prevX - ctrlXList[i - 2]) * localDzIn - (prevZ - ctrlZList[i - 2]) * localDxIn;
        const cNext =
          dxOut * (ctrlZList[i + 2] - bz) - dzOut * (ctrlXList[i + 2] - bx);
        isInflection = cPrev * cNext < 0;
      }

      let canDrop = (isCollinear && !isInflection) || isMicroJunction;
      if (canDrop && i - lastKeptIdx > 1) {
        const maxAllowedPerp = isMicroJunction ? 3.5 : collinearLimit;
        for (let k = lastKeptIdx + 1; k < i; k++) {
          const kDx = ctrlXList[k] - ax;
          const kDz = ctrlZList[k] - az;
          const kPerp =
            chordLen > 1e-6
              ? Math.abs(chordDx * kDz - chordDz * kDx) / chordLen
              : Math.hypot(kDx, kDz);
          if (kPerp >= maxAllowedPerp) {
            canDrop = false;
            break;
          }
        }
      }

      if (canDrop) {
        dropped = true;
        continue;
      }

      nextX.push(px);
      nextZ.push(pz);
      lastKeptIdx = i;
    }
    nextX.push(ctrlXList[len - 1]);
    nextZ.push(ctrlZList[len - 1]);
    if (!dropped) break;
    ctrlXList.length = 0;
    ctrlZList.length = 0;
    for (let i = 0; i < nextX.length; i++) {
      ctrlXList.push(nextX[i]);
      ctrlZList.push(nextZ[i]);
    }
  }

  const rawCtrlLen = ctrlXList.length;
  if (rawCtrlLen === 2) {
    const c = new Float64Array(2);
    c[1] = Math.hypot(ctrlXList[1] - ctrlXList[0], ctrlZList[1] - ctrlZList[0]);
    return {
      x: Float64Array.from(ctrlXList),
      z: Float64Array.from(ctrlZList),
      cumS: c,
      totalLenM: c[1],
    };
  }

  // Smoothly fillet angular GPX/route corners (> 5 deg) with a 5-point tangent-continuous
  // quadratic Bézier arc whose reach scales with both turn angle and adjacent chord length
  // (up to ~28m on sparse straightaways while keeping tight hairpins crisp), preventing
  // centripetal Catmull-Rom ringing/overshoot and localized curvature spikes at vertices.
  const smoothXList: number[] = [ctrlXList[0]];
  const smoothZList: number[] = [ctrlZList[0]];
  const cornerThreshRad = 5 * DEG_TO_RAD;
  const cornerThreshCos = Math.cos(cornerThreshRad);
  for (let i = 1; i < rawCtrlLen - 1; i++) {
    const px = ctrlXList[i];
    const pz = ctrlZList[i];
    const dxIn = px - ctrlXList[i - 1];
    const dzIn = pz - ctrlZList[i - 1];
    const dxOut = ctrlXList[i + 1] - px;
    const dzOut = ctrlZList[i + 1] - pz;
    const lenIn = Math.hypot(dxIn, dzIn);
    const lenOut = Math.hypot(dxOut, dzOut);
    if (lenIn > 1.5 && lenOut > 1.5) {
      const cosAng = (dxIn * dxOut + dzIn * dzOut) / (lenIn * lenOut);
      if (cosAng < cornerThreshCos) {
        const turnRad = Math.acos(cosAng < -1 ? -1 : cosAng > 1 ? 1 : cosAng);
        const tW = Math.min(1, Math.max(0, (turnRad - cornerThreshRad) / (15 * DEG_TO_RAD)));
        const weight = tW * tW * (3 - 2 * tW);
        const minLeg = Math.min(lenIn, lenOut);
        const legScale = Math.min(1, Math.max(0, (minLeg - 10) / 48));
        const radiusReach = 9.0 * Math.tan(Math.min(turnRad, 135 * DEG_TO_RAD) * 0.5);
        const targetReach = Math.max(radiusReach, 11.0 + 14.0 * legScale) * weight;
        const reach = Math.min(targetReach, 0.48 * minLeg);
        if (reach >= 0.4) {
          const ax = px - (dxIn / lenIn) * reach;
          const az = pz - (dzIn / lenIn) * reach;
          const bx = px + (dxOut / lenOut) * reach;
          const bz = pz + (dzOut / lenOut) * reach;
          const lastX = smoothXList[smoothXList.length - 1];
          const lastZ = smoothZList[smoothZList.length - 1];
          if (Math.hypot(ax - lastX, az - lastZ) >= 0.25) {
            smoothXList.push(ax);
            smoothZList.push(az);
          }
          // Sample quadratic Bézier interior points so Catmull-Rom tracks a true smooth arc
          // with minimal Gibbs overshoot and far lower peak curvature than a single midpoint.
          const interiorUs: readonly number[] =
            reach >= 4.0 ? [0.25, 0.5, 0.75] : reach >= 2.0 ? [0.5] : [];
          for (let ui = 0; ui < interiorUs.length; ui++) {
            const u = interiorUs[ui];
            const om = 1 - u;
            const qx = om * om * ax + 2 * om * u * px + u * u * bx;
            const qz = om * om * az + 2 * om * u * pz + u * u * bz;
            const prevX = smoothXList[smoothXList.length - 1];
            const prevZ = smoothZList[smoothZList.length - 1];
            if (Math.hypot(qx - prevX, qz - prevZ) >= 0.25 && Math.hypot(bx - qx, bz - qz) >= 0.25) {
              smoothXList.push(qx);
              smoothZList.push(qz);
            }
          }
          smoothXList.push(bx);
          smoothZList.push(bz);
          continue;
        }
      }
    }
    smoothXList.push(px);
    smoothZList.push(pz);
  }
  smoothXList.push(ctrlXList[rawCtrlLen - 1]);
  smoothZList.push(ctrlZList[rawCtrlLen - 1]);

  // Swap smoothed control list into ctrlXList/ctrlZList cleanly
  ctrlXList.length = 0;
  ctrlZList.length = 0;
  for (let i = 0; i < smoothXList.length; i++) {
    ctrlXList.push(smoothXList[i]);
    ctrlZList.push(smoothZList[i]);
  }
  const n = ctrlXList.length;

  const denseXList: number[] = [ctrlXList[0]];
  const denseZList: number[] = [ctrlZList[0]];
  const scratchEval: CentripetalEvalResult = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };

  const loopClosed =
    closedLoop &&
    n >= 4 &&
    Math.hypot(ctrlXList[n - 1] - ctrlXList[0], ctrlZList[n - 1] - ctrlZList[0]) < 25.0;

  for (let seg = 0; seg < n - 1; seg++) {
    const p1x = ctrlXList[seg];
    const p1z = ctrlZList[seg];
    const p2x = ctrlXList[seg + 1];
    const p2z = ctrlZList[seg + 1];

    const p0x =
      seg > 0
        ? ctrlXList[seg - 1]
        : loopClosed
          ? ctrlXList[n - 2]
          : 2 * p1x - p2x;
    const p0z =
      seg > 0
        ? ctrlZList[seg - 1]
        : loopClosed
          ? ctrlZList[n - 2]
          : 2 * p1z - p2z;
    const p3x =
      seg + 2 < n
        ? ctrlXList[seg + 2]
        : loopClosed
          ? ctrlXList[1]
          : 2 * p2x - p1x;
    const p3z =
      seg + 2 < n
        ? ctrlZList[seg + 2]
        : loopClosed
          ? ctrlZList[1]
          : 2 * p2z - p1z;

    const chordM = Math.hypot(p2x - p1x, p2z - p1z);
    const subSteps = Math.max(2, Math.min(80, Math.ceil(chordM / 1.0)));
    for (let s = 1; s <= subSteps; s++) {
      const u = s / subSteps;
      evalCentripetalCatmullRomXZ(p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z, u, scratchEval);
      denseXList.push(scratchEval.x);
      denseZList.push(scratchEval.z);
    }
  }

  const denseCount = denseXList.length;
  const denseX = Float64Array.from(denseXList);
  const denseZ = Float64Array.from(denseZList);

  // Locally relax only samples exceeding MAX_CENTERLINE_CURV (R_min = 8.5m) so
  // turnRadiusM - 1.35 >= 7.15m > 3.75m and computeHairpinCrossSectionLimits never
  // carves cutouts into normal intersections or GPX hairpins.
  if (denseCount >= 3) {
    const MAX_CENTERLINE_CURV = 1 / 8.5;
    const nextX = new Float64Array(denseCount);
    const nextZ = new Float64Array(denseCount);
    const excessBlend = new Float64Array(denseCount);
    const lastInterior = denseCount - 2;

    for (let pass = 0; pass < 120; pass++) {
      excessBlend.fill(0);
      let maxAbsCurv = 0;

      for (let j = 1; j <= lastInterior; j++) {
        const dx1 = denseX[j] - denseX[j - 1];
        const dz1 = denseZ[j] - denseZ[j - 1];
        const dx2 = denseX[j + 1] - denseX[j];
        const dz2 = denseZ[j + 1] - denseZ[j];
        const l1 = Math.hypot(dx1, dz1);
        const l2 = Math.hypot(dx2, dz2);
        if (l1 < 1e-4 || l2 < 1e-4) continue;

        const absCurv =
          Math.abs(Math.atan2(dx1 * dz2 - dz1 * dx2, dx1 * dx2 + dz1 * dz2)) /
          (0.5 * (l1 + l2));
        if (absCurv > maxAbsCurv) maxAbsCurv = absCurv;

        if (absCurv > MAX_CENTERLINE_CURV) {
          const b =
            Math.min(0.45, Math.max(0.08, (absCurv - MAX_CENTERLINE_CURV) / absCurv)) * 0.55;
          if (b > excessBlend[j]) excessBlend[j] = b;
          const b1 = 0.8 * b;
          const b2 = 0.6 * b;
          const b3 = 0.4 * b;
          const b4 = 0.2 * b;
          if (j - 1 >= 1 && b1 > excessBlend[j - 1]) excessBlend[j - 1] = b1;
          if (j + 1 <= lastInterior && b1 > excessBlend[j + 1]) excessBlend[j + 1] = b1;
          if (j - 2 >= 1 && b2 > excessBlend[j - 2]) excessBlend[j - 2] = b2;
          if (j + 2 <= lastInterior && b2 > excessBlend[j + 2]) excessBlend[j + 2] = b2;
          if (j - 3 >= 1 && b3 > excessBlend[j - 3]) excessBlend[j - 3] = b3;
          if (j + 3 <= lastInterior && b3 > excessBlend[j + 3]) excessBlend[j + 3] = b3;
          if (j - 4 >= 1 && b4 > excessBlend[j - 4]) excessBlend[j - 4] = b4;
          if (j + 4 <= lastInterior && b4 > excessBlend[j + 4]) excessBlend[j + 4] = b4;
        }
      }

      if (maxAbsCurv <= MAX_CENTERLINE_CURV * 1.02) break;

      nextX.set(denseX);
      nextZ.set(denseZ);
      for (let j = 1; j <= lastInterior; j++) {
        const b = excessBlend[j];
        if (b > 0) {
          const sp = Math.min(4, j, denseCount - 1 - j);
          const midX = 0.5 * (denseX[j - sp] + denseX[j + sp]);
          const midZ = 0.5 * (denseZ[j - sp] + denseZ[j + sp]);
          nextX[j] = denseX[j] + (midX - denseX[j]) * b;
          nextZ[j] = denseZ[j] + (midZ - denseZ[j]) * b;
        }
      }
      denseX.set(nextX);
      denseZ.set(nextZ);
    }
  }

  const denseCumS = new Float64Array(denseCount);
  for (let j = 1; j < denseCount; j++) {
    denseCumS[j] =
      denseCumS[j - 1] + Math.hypot(denseX[j] - denseX[j - 1], denseZ[j] - denseZ[j - 1]);
  }

  return {
    x: denseX,
    z: denseZ,
    cumS: denseCumS,
    totalLenM: denseCumS[denseCount - 1],
  };
}

interface GeoProjectionParams {
  originLat: number;
  originLon: number;
  meanLat: number;
  cosMeanLat: number;
}

export interface NearestRoadQueryResult {
  distToCenterM: number;
  roadY: number;
  distAlongCourseM: number;
}

export interface SwitchbackSideSample3D {
  /** Minimum horizontal edge-to-edge gap (m) to any elevation-separated road leg on this side (`Infinity` if none). */
  clearanceM: number;
  /** Elevation (spline Y, m) of the lowest nearby stacked road leg (`y[j] <= y[i] - 1.4m`) on this side (`NaN` if none). */
  lowerRoadY: number;
  /** True when a higher stacked road leg (`y[j] >= y[i] + 1.4m`) sits above this side. */
  hasUpperRoad: boolean;
  /** True when this side requires a stacked switchback retaining wall (smoothly padded ±10m along the spline). */
  hasRetainingWall: boolean;
}

export function createSwitchbackSideSample3D(): SwitchbackSideSample3D {
  return {
    clearanceM: Infinity,
    lowerRoadY: NaN,
    hasUpperRoad: false,
    hasRetainingWall: false,
  };
}

export interface SplineWorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface PlanarPoint {
  x: number;
  z: number;
  distM: number;
}

function isValidLatLon(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

function packCellKey(cx: number, cz: number): number {
  return (cx + 131072) * 262144 + (cz + 131072);
}

interface ReversalCandidate {
  sampleIdx: number;
  distM: number;
}

/**
 * Finds sharp dead-end 180° reversals (`dot(dirIn, dirOut) < -0.76`, i.e. > ~140° turn
 * within a 15m-35m chord window where entry and exit pass close to each other) on a uniform
 * `stepM`-spaced polyline [startIdx .. endIdx].
 */
function detectSharpReversalIndices(
  xArr: Float64Array,
  zArr: Float64Array,
  startIdx: number,
  endIdx: number,
  stepM: number
): ReversalCandidate[] {
  const count = endIdx - startIdx + 1;
  const chordM = 20.0;
  const chordSteps = Math.max(3, Math.round(chordM / stepM));
  if (count < chordSteps * 2 + 5) return [];

  const minDots = new Float64Array(count);
  minDots.fill(1.0);

  for (let localI = chordSteps; localI < count - chordSteps; localI++) {
    const idx = startIdx + localI;
    const inDx = xArr[idx] - xArr[idx - chordSteps];
    const inDz = zArr[idx] - zArr[idx - chordSteps];
    const outDx = xArr[idx + chordSteps] - xArr[idx];
    const outDz = zArr[idx + chordSteps] - zArr[idx];

    const lenIn = Math.hypot(inDx, inDz);
    const lenOut = Math.hypot(outDx, outDz);
    if (lenIn < 5.0 || lenOut < 5.0) continue;

    const dot = (inDx * outDx + inDz * outDz) / (lenIn * lenOut);
    if (dot >= -0.76) continue;

    // Verify entry and exit chords actually double back along the SAME carriageway within 7.5m
    // (dead-end out-and-back reversal vs mountain switchback where parallel hairpins are 10m-18m apart)
    const neckGap = Math.hypot(
      xArr[idx + chordSteps] - xArr[idx - chordSteps],
      zArr[idx + chordSteps] - zArr[idx - chordSteps]
    );
    if (neckGap > 7.5) continue;

    const farSteps = Math.min(Math.round(35.0 / stepM), localI, count - 1 - localI);
    if (farSteps > chordSteps) {
      const farNeckGap = Math.hypot(
        xArr[idx + farSteps] - xArr[idx - farSteps],
        zArr[idx + farSteps] - zArr[idx - farSteps]
      );
      if (farNeckGap > 8.5) continue;
    }

    minDots[localI] = dot;
  }

  const suppressSteps = Math.max(chordSteps * 2, Math.round(45.0 / stepM));
  const candidates: ReversalCandidate[] = [];

  for (let localI = chordSteps; localI < count - chordSteps; localI++) {
    const d = minDots[localI];
    if (d >= -0.76) continue;

    // Find sharpest vertex (furthest from neck midpoint) inside the local reversal cluster
    let clusterEnd = localI;
    while (
      clusterEnd + 1 < count - chordSteps &&
      minDots[clusterEnd + 1] < -0.76 &&
      clusterEnd + 1 - localI <= suppressSteps
    ) {
      clusterEnd++;
    }

    const midAnchorBack = Math.max(0, localI - chordSteps);
    const midAnchorAhead = Math.min(count - 1, clusterEnd + chordSteps);
    const baseMx = 0.5 * (xArr[startIdx + midAnchorBack] + xArr[startIdx + midAnchorAhead]);
    const baseMz = 0.5 * (zArr[startIdx + midAnchorBack] + zArr[startIdx + midAnchorAhead]);

    let bestLocal = Math.floor(0.5 * (localI + clusterEnd));
    let bestApexDistSq = -1;
    for (let k = localI; k <= clusterEnd; k++) {
      const dx = xArr[startIdx + k] - baseMx;
      const dz = zArr[startIdx + k] - baseMz;
      const dSq = dx * dx + dz * dz;
      if (dSq > bestApexDistSq) {
        bestApexDistSq = dSq;
        bestLocal = k;
      }
    }

    candidates.push({
      sampleIdx: startIdx + bestLocal,
      distM: bestLocal * stepM,
    });
    localI = clusterEnd + Math.round(25.0 / stepM);
  }

  return candidates;
}

function interpolatePlanarAtDistance(
  rawX: Float64Array,
  rawZ: Float64Array,
  rawDist: Float64Array,
  rawCount: number,
  targetD: number,
  hintIdx: number
): { x: number; z: number; idx: number } {
  let cursor = Math.max(0, Math.min(rawCount - 2, hintIdx));
  if (targetD < rawDist[cursor]) cursor = 0;
  while (cursor < rawCount - 2 && rawDist[cursor + 1] < targetD) {
    cursor++;
  }
  const nextIdx = Math.min(rawCount - 1, cursor + 1);
  const d0 = rawDist[cursor];
  const d1 = rawDist[nextIdx];
  const seg = d1 - d0;
  const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetD - d0) / seg)) : 0;
  return {
    x: rawX[cursor] + (rawX[nextIdx] - rawX[cursor]) * t,
    z: rawZ[cursor] + (rawZ[nextIdx] - rawZ[cursor]) * t,
    idx: cursor,
  };
}

/**
 * Fits centripetal Catmull-Rom (`alpha = 0.5`) directly across raw unevenly-spaced
 * GPX/geoPoints planar legs between detected 180° reversals, then arc-length maps
 * onto the dense course lookup table `outX, outZ`.
 */
function sampleSmoothRawLegsToUniform(
  rawX: Float64Array,
  rawZ: Float64Array,
  rawDist: Float64Array,
  rawCount: number,
  rawSpanStart: number,
  rawSpanLen: number,
  courseTotalM: number,
  wrapLapM: number | null,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number,
  coreCount: number,
  stepM: number,
  reversals: ReversalCandidate[]
): void {
  if (rawCount < 2 || rawSpanLen <= 1e-3 || coreCount < 2) return;

  if (wrapLapM !== null) {
    const fittedLap = fitSmoothCentripetalPolylineXZ(rawX, rawZ, rawCount, true);
    const fittedLen = fittedLap.cumS.length;
    if (fittedLen < 2 || fittedLap.totalLenM <= 1e-3) return;

    let cursor = 0;
    for (let i = 0; i < coreCount; i++) {
      const courseD = Math.min(courseTotalM, i * stepM);
      const wrapped = courseD >= courseTotalM ? wrapLapM : courseD % wrapLapM;
      const frac = rawSpanLen > 1e-6 ? Math.max(0, Math.min(1, wrapped / rawSpanLen)) : 0;
      const targetS = frac * fittedLap.totalLenM;
      if (i > 0 && targetS < fittedLap.cumS[cursor]) {
        cursor = 0;
      }
      while (cursor < fittedLen - 2 && fittedLap.cumS[cursor + 1] < targetS) {
        cursor++;
      }
      const nextIdx = Math.min(fittedLen - 1, cursor + 1);
      const s0 = fittedLap.cumS[cursor];
      const s1 = fittedLap.cumS[nextIdx];
      const seg = s1 - s0;
      const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
      outX[offset + i] = fittedLap.x[cursor] + (fittedLap.x[nextIdx] - fittedLap.x[cursor]) * t;
      outZ[offset + i] = fittedLap.z[cursor] + (fittedLap.z[nextIdx] - fittedLap.z[cursor]) * t;
    }
    return;
  }

  const startIdx = offset;
  const endIdx = offset + coreCount - 1;
  const legBounds: number[] = [startIdx];
  for (let i = 0; i < reversals.length; i++) {
    const rIdx = reversals[i].sampleIdx;
    if (rIdx > legBounds[legBounds.length - 1] + 4 && rIdx < endIdx - 4) {
      legBounds.push(rIdx);
    }
  }
  legBounds.push(endIdx);

  let rawCursorHint = 0;
  for (let leg = 0; leg < legBounds.length - 1; leg++) {
    const sIdx = legBounds[leg];
    const eIdx = legBounds[leg + 1];
    const legSampleCount = eIdx - sIdx + 1;
    if (legSampleCount < 2) continue;

    const sCourse = Math.min(courseTotalM, (sIdx - offset) * stepM);
    const eCourse = Math.min(courseTotalM, (eIdx - offset) * stepM);
    const sRawD = rawSpanStart + (courseTotalM > 0 ? sCourse / courseTotalM : 0) * rawSpanLen;
    const eRawD = rawSpanStart + (courseTotalM > 0 ? eCourse / courseTotalM : 1) * rawSpanLen;

    const pStart = interpolatePlanarAtDistance(rawX, rawZ, rawDist, rawCount, sRawD, rawCursorHint);
    rawCursorHint = pStart.idx;
    const pEnd = interpolatePlanarAtDistance(rawX, rawZ, rawDist, rawCount, eRawD, rawCursorHint);

    const legPtsX: number[] = [pStart.x];
    const legPtsZ: number[] = [pStart.z];
    for (let k = pStart.idx; k < rawCount; k++) {
      const dk = rawDist[k];
      if (dk <= sRawD + 1e-4) continue;
      if (dk >= eRawD - 1e-4) break;
      legPtsX.push(rawX[k]);
      legPtsZ.push(rawZ[k]);
    }
    legPtsX.push(pEnd.x);
    legPtsZ.push(pEnd.z);

    const fitted = fitSmoothCentripetalPolylineXZ(
      Float64Array.from(legPtsX),
      Float64Array.from(legPtsZ),
      legPtsX.length,
      false
    );
    const fittedLen = fitted.cumS.length;
    const totalLegCurveLenM = fitted.totalLenM;
    if (fittedLen < 2 || totalLegCurveLenM <= 1e-3) continue;

    let cursor = 0;
    for (let i = 0; i < legSampleCount; i++) {
      const frac = i === legSampleCount - 1 ? 1 : i / (legSampleCount - 1);
      const targetS = frac * totalLegCurveLenM;
      while (cursor < fittedLen - 2 && fitted.cumS[cursor + 1] < targetS) {
        cursor++;
      }
      const nextIdx = Math.min(fittedLen - 1, cursor + 1);
      const s0 = fitted.cumS[cursor];
      const s1 = fitted.cumS[nextIdx];
      const seg = s1 - s0;
      const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
      outX[sIdx + i] = fitted.x[cursor] + (fitted.x[nextIdx] - fitted.x[cursor]) * t;
      outZ[sIdx + i] = fitted.z[cursor] + (fitted.z[nextIdx] - fitted.z[cursor]) * t;
    }
  }
}

/**
 * Replaces each sharp 180° reversal vertex with a smooth circular/teardrop turnaround bulb
 * (`radius ≈ 7.0m`, gently offset right-hand so entry and exit tangents connect smoothly
 * without a cusp or bowtie twist) across the local `±25m` span while keeping all downstream
 * `distM` indices 100% unchanged.
 */
function synthesizeTurnaroundBulbsInPlace(
  posX: Float64Array,
  posY: Float64Array,
  posZ: Float64Array,
  coreStart: number,
  coreEnd: number,
  stepM: number,
  reversals: ReversalCandidate[]
): TurnaroundBulb3D[] {
  const bulbs: TurnaroundBulb3D[] = [];
  const halfSpanM = 25.0;
  const halfSpanSteps = Math.max(4, Math.round(halfSpanM / stepM));
  const bulbRadiusM = 7.0;

  for (let r = 0; r < reversals.length; r++) {
    const iRev = reversals[r].sampleIdx;
    const i0 = Math.max(coreStart + 1, iRev - halfSpanSteps);
    const i1 = Math.min(coreEnd - 1, iRev + halfSpanSteps);
    const spanBack = iRev - i0;
    const spanAhead = i1 - iRev;
    if (spanBack < 3 || spanAhead < 3) continue;

    const entryX = posX[i0];
    const entryZ = posZ[i0];
    const exitX = posX[i1];
    const exitZ = posZ[i1];
    const baseX = 0.5 * (entryX + exitX);
    const baseZ = 0.5 * (entryZ + exitZ);

    const apexX = posX[iRev];
    const apexZ = posZ[iRev];

    let tx = apexX - baseX;
    let tz = apexZ - baseZ;
    let apexReachM = Math.hypot(tx, tz);
    if (apexReachM > 1e-4) {
      tx /= apexReachM;
      tz /= apexReachM;
    } else {
      const inDx = posX[i0] - posX[Math.max(coreStart, i0 - 3)];
      const inDz = posZ[i0] - posZ[Math.max(coreStart, i0 - 3)];
      const inLen = Math.hypot(inDx, inDz) || 1;
      tx = inDx / inLen;
      tz = inDz / inLen;
      apexReachM = halfSpanM * 0.8;
    }

    // Right-hand perpendicular vector in XZ: right = (-tz, tx)
    const rx = -tz;
    const rz = tx;

    const entryL = (entryX - baseX) * tx + (entryZ - baseZ) * tz;
    const entryW = (entryX - baseX) * rx + (entryZ - baseZ) * rz;
    const exitL = (exitX - baseX) * tx + (exitZ - baseZ) * tz;
    const exitW = (exitX - baseX) * rx + (exitZ - baseZ) * rz;

    const peakLM = Math.max(12.0, apexReachM);

    for (let idx = i0; idx <= i1; idx++) {
      const u =
        idx <= iRev
          ? (idx - iRev) / spanBack // [-1 .. 0]
          : (idx - iRev) / spanAhead; // [0 .. +1]
      const s = 0.5 * (u + 1);

      const baseL = entryL * (1 - s) + exitL * s;
      const baseW = entryW * (1 - s) + exitW * s;

      // Smooth parabolic longitudinal advance + double-rooted right-hand teardrop swing:
      // At u = -1: W_bulb = 0, W_bulb' = 0, L' > 0 (smooth entry along +T)
      // At u =  0: L = baseL + peakLM, L' = 0, W_bulb = 0, W_bulb' < 0 (pure -R tangent at apex, zero cusp)
      // At u = +1: W_bulb = 0, W_bulb' = 0, L' < 0 (smooth exit along -T)
      const longOffset = peakLM * (1 - u * u);
      const latOffset =
        -1.30 * bulbRadiusM * Math.sin(u * Math.PI) * Math.cos(u * Math.PI * 0.5);

      const totalL = baseL + longOffset;
      const totalW = baseW + latOffset;

      posX[idx] = baseX + tx * totalL + rx * totalW;
      posZ[idx] = baseZ + tz * totalL + rz * totalW;
    }

    // Smooth elevation across the turnaround span so there is zero vertical kink
    smoothArrayInPlace(posY, i0, i1, 2);

    const bulbCenterL = 0.5 * (entryL + exitL) + Math.max(bulbRadiusM, peakLM - bulbRadiusM * 0.65);
    const bulbCenterW = 0.5 * (entryW + exitW);
    bulbs.push({
      x: baseX + tx * bulbCenterL + rx * bulbCenterW,
      y: posY[iRev],
      z: baseZ + tz * bulbCenterL + rz * bulbCenterW,
      radiusM: bulbRadiusM,
      distM: (iRev - coreStart) * stepM,
    });
  }

  return bulbs;
}

function projectGpxTrackPoints(
  trackPoints: GpxTrackPoint[],
  courseTotalM: number,
  singleLapM: number | null,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number,
  outReversals: ReversalCandidate[]
): GeoProjectionParams | null {
  const valid: GpxTrackPoint[] = [];
  let latSum = 0;
  for (let i = 0; i < trackPoints.length; i++) {
    const pt = trackPoints[i];
    if (pt && isValidLatLon(pt.lat, pt.lon)) {
      valid.push(pt);
      latSum += pt.lat;
    }
  }
  if (valid.length < 2) return null;

  const meanLat = latSum / valid.length;
  const meanLatRad = meanLat * DEG_TO_RAD;
  const cosLat = Math.max(0.05, Math.cos(meanLatRad));
  const lat0 = valid[0].lat;
  const lon0 = valid[0].lon;

  const planar: PlanarPoint[] = [];
  let accumPlanar = 0;
  const hasCumDist =
    typeof valid[valid.length - 1].cumulativeDistanceMeters === 'number' &&
    Number.isFinite(valid[valid.length - 1].cumulativeDistanceMeters) &&
    valid[valid.length - 1].cumulativeDistanceMeters > 10;

  for (let i = 0; i < valid.length; i++) {
    const pt = valid[i];
    const x = (pt.lon - lon0) * METERS_PER_DEGREE_LAT * cosLat;
    const z = -(pt.lat - lat0) * METERS_PER_DEGREE_LAT;
    if (i > 0) {
      const prev = planar[planar.length - 1];
      accumPlanar += Math.hypot(x - prev.x, z - prev.z);
    }
    const distM =
      hasCumDist && Number.isFinite(pt.cumulativeDistanceMeters)
        ? pt.cumulativeDistanceMeters
        : accumPlanar;
    planar.push({ x, z, distM });
  }

  const gpxStartM = planar[0].distM;
  const gpxEndM = planar[planar.length - 1].distM;
  const gpxSpanM = gpxEndM - gpxStartM;
  if (gpxSpanM <= 10) return null;

  const wrapLapM =
    singleLapM && singleLapM > 100 && courseTotalM > gpxSpanM * 1.15
      ? Math.min(gpxSpanM, singleLapM)
      : courseTotalM > gpxSpanM * 1.15
      ? gpxSpanM
      : null;

  // Step 1: Sample raw coordinates uniformly first solely to detect any 180° dead-end reversals
  let rawCursor = 0;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    let frac: number;
    if (wrapLapM !== null) {
      const wrapped = courseD >= courseTotalM ? wrapLapM : courseD % wrapLapM;
      frac = gpxSpanM > 1e-6 ? Math.max(0, Math.min(1, wrapped / gpxSpanM)) : 0;
    } else {
      frac = courseTotalM > 0 ? Math.max(0, Math.min(1, courseD / courseTotalM)) : 0;
    }
    const targetD = gpxStartM + frac * gpxSpanM;
    if (i > 0 && targetD < planar[rawCursor].distM) {
      rawCursor = 0;
    }
    while (rawCursor < planar.length - 2 && planar[rawCursor + 1].distM < targetD) {
      rawCursor++;
    }
    const nextIdx = Math.min(planar.length - 1, rawCursor + 1);
    const d0 = planar[rawCursor].distM;
    const d1 = planar[nextIdx].distM;
    const seg = d1 - d0;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetD - d0) / seg)) : 0;
    outX[offset + i] = planar[rawCursor].x + (planar[nextIdx].x - planar[rawCursor].x) * t;
    outZ[offset + i] = planar[rawCursor].z + (planar[nextIdx].z - planar[rawCursor].z) * t;
  }

  // Step 2: Detect 180° dead-end reversals BEFORE spline fitting
  const detected = detectSharpReversalIndices(
    outX,
    outZ,
    offset,
    offset + coreCount - 1,
    stepM
  );
  for (let i = 0; i < detected.length; i++) {
    outReversals.push(detected[i]);
  }

  // Step 3: Fit centripetal Catmull-Rom directly through the raw GPX vertices per leg
  const rawXArr = new Float64Array(planar.length);
  const rawZArr = new Float64Array(planar.length);
  const rawDistArr = new Float64Array(planar.length);
  for (let i = 0; i < planar.length; i++) {
    rawXArr[i] = planar[i].x;
    rawZArr[i] = planar[i].z;
    rawDistArr[i] = planar[i].distM;
  }
  sampleSmoothRawLegsToUniform(
    rawXArr,
    rawZArr,
    rawDistArr,
    planar.length,
    gpxStartM,
    gpxSpanM,
    courseTotalM,
    wrapLapM,
    outX,
    outZ,
    offset,
    coreCount,
    stepM,
    detected
  );

  return { originLat: lat0, originLon: lon0, meanLat, cosMeanLat: cosLat };
}

function projectGeoPointsSpine(
  geoPoints: [number, number][],
  courseTotalM: number,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number,
  outReversals: ReversalCandidate[]
): GeoProjectionParams | null {
  const valid: Array<[number, number]> = [];
  let latSum = 0;
  for (let i = 0; i < geoPoints.length; i++) {
    const pair = geoPoints[i];
    if (Array.isArray(pair) && pair.length >= 2 && isValidLatLon(pair[0], pair[1])) {
      valid.push([pair[0], pair[1]]);
      latSum += pair[0];
    }
  }
  if (valid.length < 2) return null;

  const meanLat = latSum / valid.length;
  const meanLatRad = meanLat * DEG_TO_RAD;
  const cosLat = Math.max(0.05, Math.cos(meanLatRad));
  const lat0 = valid[0][0];
  const lon0 = valid[0][1];

  const ctrlX = new Float64Array(valid.length);
  const ctrlZ = new Float64Array(valid.length);
  const cumPlanar = new Float64Array(valid.length);
  let totalPlanar = 0;

  for (let i = 0; i < valid.length; i++) {
    ctrlX[i] = (valid[i][1] - lon0) * METERS_PER_DEGREE_LAT * cosLat;
    ctrlZ[i] = -(valid[i][0] - lat0) * METERS_PER_DEGREE_LAT;
    if (i > 0) {
      totalPlanar += Math.hypot(ctrlX[i] - ctrlX[i - 1], ctrlZ[i] - ctrlZ[i - 1]);
    }
    cumPlanar[i] = totalPlanar;
  }
  if (totalPlanar <= 10) return null;

  let rawCursor = 0;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    const frac = courseTotalM > 0 ? Math.max(0, Math.min(1, courseD / courseTotalM)) : 0;
    const targetS = frac * totalPlanar;
    while (rawCursor < valid.length - 2 && cumPlanar[rawCursor + 1] < targetS) {
      rawCursor++;
    }
    const nextIdx = Math.min(valid.length - 1, rawCursor + 1);
    const s0 = cumPlanar[rawCursor];
    const s1 = cumPlanar[nextIdx];
    const seg = s1 - s0;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
    outX[offset + i] = ctrlX[rawCursor] + (ctrlX[nextIdx] - ctrlX[rawCursor]) * t;
    outZ[offset + i] = ctrlZ[rawCursor] + (ctrlZ[nextIdx] - ctrlZ[rawCursor]) * t;
  }

  const detected = detectSharpReversalIndices(
    outX,
    outZ,
    offset,
    offset + coreCount - 1,
    stepM
  );
  for (let i = 0; i < detected.length; i++) {
    outReversals.push(detected[i]);
  }

  sampleSmoothRawLegsToUniform(
    ctrlX,
    ctrlZ,
    cumPlanar,
    valid.length,
    0,
    totalPlanar,
    courseTotalM,
    null,
    outX,
    outZ,
    offset,
    coreCount,
    stepM,
    detected
  );

  return { originLat: lat0, originLon: lon0, meanLat, cosMeanLat: cosLat };
}

function generateSyntheticCurves(
  course: CourseRoute,
  courseTotalM: number,
  coreCount: number,
  stepM: number,
  elevY: Float64Array,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number
): void {
  const seed = hashStringFNV1a(course.id || course.name || 'chasse-patate');

  const phase1 = seededUnit(seed, 1) * Math.PI * 2;
  const phase2 = seededUnit(seed, 2) * Math.PI * 2;
  const phase3 = seededUnit(seed, 3) * Math.PI * 2;
  const phase4 = seededUnit(seed, 4) * Math.PI * 2;

  const freq1 = (2 * Math.PI) / (2600 + seededUnit(seed, 5) * 1400); // sweeping valley curves
  const freq2 = (2 * Math.PI) / (1050 + seededUnit(seed, 6) * 550);  // medium S-bends
  const freq3 = (2 * Math.PI) / (460 + seededUnit(seed, 7) * 220);   // tighter technical bends
  const freq4 = (2 * Math.PI) / (240 + seededUnit(seed, 8) * 110);   // climb switchback ripple

  let x = 0;
  let z = 0;
  outX[offset] = x;
  outZ[offset] = z;

  for (let i = 1; i < coreCount; i++) {
    const d = Math.min(courseTotalM, (i - 0.5) * stepM);
    const dy = elevY[offset + i] - elevY[offset + i - 1];
    const absGrade = Math.abs(dy / stepM);
    const climbFactor = Math.min(1, Math.max(0, (absGrade - 0.035) / 0.06));

    // Keep yaw bounded so synthetic courses sweep gracefully without self-intersecting.
    const rawYaw =
      0.52 * Math.sin(d * freq1 + phase1) +
      0.34 * Math.sin(d * freq2 + phase2) +
      (0.16 + 0.14 * climbFactor) * Math.sin(d * freq3 + phase3) +
      0.16 * climbFactor * Math.sin(d * freq4 + phase4);
    const yaw = Math.max(-1.08, Math.min(1.08, rawYaw));

    x += Math.sin(yaw) * stepM;
    z -= Math.cos(yaw) * stepM;
    outX[offset + i] = x;
    outZ[offset + i] = z;
  }

  smoothArrayInPlace(outX, offset, offset + coreCount - 1, 2);
  smoothArrayInPlace(outZ, offset, offset + coreCount - 1, 2);
}

/**
 * Uniformly sampled 3D road spline built from a CourseRoute's GPX coordinates
 * (equirectangular projection) or deterministic sweeping synthetic S-curves,
 * combined with the smoothed course elevation profile plus lead-in / lead-out extensions.
 */
export class CourseSpline3D {
  public readonly courseId: string;
  public readonly totalDistanceM: number;
  public readonly stepM: number;
  public readonly leadInM: number;
  public readonly leadOutM: number;
  public readonly minDistM: number;
  public readonly maxDistM: number;
  public readonly sampleCount: number;
  public readonly baseElevationM: number;
  public readonly isGpxSourced: boolean;
  public readonly hasRealGeo: boolean;
  public readonly meanLat: number;
  public readonly turnaroundBulbs: TurnaroundBulb3D[] = [];
  public readonly roadJunctions: RoadJunction3D[] = [];
  public readonly circuitMode: CircuitMode3D;
  public readonly hasWrappedLeadIn: boolean;
  public readonly hasWrappedLeadOut: boolean;
  public readonly isStartFinishShared: boolean;
  public readonly circuitRejoinDistM: number;
  public readonly circuitLoopLengthM: number;
  public readonly finalLapStartDistM: number;

  public readonly originLat: number;
  public readonly originLon: number;
  private readonly cosMeanLat: number;

  private readonly posX: Float64Array;
  private readonly posY: Float64Array;
  private readonly posZ: Float64Array;

  private readonly tanX: Float32Array;
  private readonly tanY: Float32Array;
  private readonly tanZ: Float32Array;

  private readonly rightX: Float32Array;
  private readonly rightZ: Float32Array;

  private readonly upX: Float32Array;
  private readonly upY: Float32Array;
  private readonly upZ: Float32Array;

  private readonly gradeArr: Float32Array;
  private readonly curvatureArr: Float32Array;
  private readonly roadCurvatureArr: Float32Array;
  private readonly idealCurvatureArr: Float32Array;
  private readonly idealOffsetArr: Float32Array;
  private racingLineLUT!: RacingLineLUT;
  private racingLineWetness = 0;

  private readonly overlapTypeArr: Uint8Array;
  private readonly isCanonicalPassArr: Uint8Array;
  private readonly canonicalSampleIdxArr: Int32Array;
  private readonly canonicalFIdxArr: Float32Array;
  private readonly canonicalSnapWeightArr: Float32Array;
  private readonly twoWayBlendArr: Float32Array;
  private readonly crossingSecondaryLiftArr: Float32Array;
  private readonly distToNearestCrossingArr: Float32Array;
  private readonly crossingWorldPoints: Array<{ x: number; z: number }> = [];

  // Per-sample, per-side stacked switchback adjacency metadata (computed once at course load)
  private readonly leftNeighborClearanceArr: Float32Array;
  private readonly rightNeighborClearanceArr: Float32Array;
  private readonly leftLowerRoadYArr: Float32Array;
  private readonly rightLowerRoadYArr: Float32Array;
  private readonly leftHasUpperRoadArr: Uint8Array;
  private readonly rightHasUpperRoadArr: Uint8Array;
  private readonly leftRetainingWallArr: Uint8Array;
  private readonly rightRetainingWallArr: Uint8Array;

  // Fine 64m x 64m spatial hash guarantees full exact segment coverage out to >=64m (>55m carve radius) in O(1) 3x3 lookup
  private readonly roadHashCellM = 64;
  private readonly roadSegmentGrid = new Map<number, number[]>();

  // Coarse 480m x 480m spatial hash for O(1) near-corridor chunk selection & far-vista depression
  private readonly corridorHashCellM = 480;
  private readonly corridorPointGrid = new Map<number, number[]>();

  private readonly worldBounds: SplineWorldBounds = {
    minX: 0,
    maxX: 0,
    minZ: 0,
    maxZ: 0,
  };

  private readonly coreStartIdx: number;
  private readonly coreEndIdx: number;
  private readonly endCoreSampleIdx: number;
  private readonly circuitLoopSteps: number;
  private readonly circuitRejoinSampleIdx: number;
  private readonly tmpEvalXZ: CentripetalEvalResult = { x: 0, y: 0, z: 0, dx: 0, dy: 0, dz: 0 };
  private readonly tmpPointFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpCurvBehindFrame: RoadFrame3D = createRoadFrame3D();
  private readonly tmpCurvAheadFrame: RoadFrame3D = createRoadFrame3D();

  constructor(course: CourseRoute, options: CourseSplineOptions = {}) {
    this.courseId = course.id;
    this.racingLineWetness = Math.max(
      0,
      Math.min(1, Number.isFinite(options.wetness) ? options.wetness! : 0)
    );
    const stepM = Math.max(1, options.stepMeters ?? DEFAULT_SPLINE_STEP_METERS);
    const requestedLeadInM = Math.max(
      0,
      Math.round((options.leadInMeters ?? DEFAULT_LEAD_IN_METERS) / stepM) * stepM
    );
    const requestedLeadOutM = Math.max(
      0,
      Math.round((options.leadOutMeters ?? DEFAULT_LEAD_OUT_METERS) / stepM) * stepM
    );

    const rawTotalM = Math.max(100, (course.totalDistanceKm || 10) * 1000);
    const coreSamples = Math.max(2, Math.ceil(rawTotalM / stepM) + 1);

    this.stepM = stepM;
    this.totalDistanceM = rawTotalM;

    const baseEle = getElevationAtDistance(0, course);
    this.baseElevationM = Number.isFinite(baseEle) ? baseEle : 0;

    // 1. Sample elevation & planar (X, Z) path into temporary core arrays first so we can
    //    detect closed-loop / approach-circuit topology before allocating any lead-in/lead-out wings.
    const coreX = new Float64Array(coreSamples);
    const coreY = new Float64Array(coreSamples);
    const coreZ = new Float64Array(coreSamples);
    for (let i = 0; i < coreSamples; i++) {
      const distM = Math.min(rawTotalM, i * stepM);
      const ele = getElevationAtDistance(distM, course);
      coreY[i] = (Number.isFinite(ele) ? ele : this.baseElevationM) - this.baseElevationM;
    }
    const elevPasses = Math.max(4, Math.round(25 / stepM));
    smoothArrayInPlace(coreY, 0, coreSamples - 1, elevPasses);

    // 2. Build planar (X, Z) path from GPX trackpoints, geoPoints spine, or deterministic synthetic curves
    const singleLapM =
      typeof course.singleLapDistanceKm === 'number' && course.singleLapDistanceKm > 0
        ? course.singleLapDistanceKm * 1000
        : null;

    const detectedReversals: ReversalCandidate[] = [];
    let geoParams: GeoProjectionParams | null = null;
    if (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) {
      geoParams = projectGpxTrackPoints(
        course.gpxTrackPoints,
        rawTotalM,
        singleLapM,
        coreSamples,
        stepM,
        coreX,
        coreZ,
        0,
        detectedReversals
      );
    }
    if (!geoParams && Array.isArray(course.geoPoints) && course.geoPoints.length >= 2) {
      geoParams = projectGeoPointsSpine(
        course.geoPoints,
        rawTotalM,
        coreSamples,
        stepM,
        coreX,
        coreZ,
        0,
        detectedReversals
      );
    }
    if (!geoParams) {
      generateSyntheticCurves(
        course,
        rawTotalM,
        coreSamples,
        stepM,
        coreY,
        coreX,
        coreZ,
        0
      );
    }
    this.hasRealGeo = geoParams !== null;
    this.isGpxSourced = this.hasRealGeo;
    this.originLat = geoParams ? geoParams.originLat : 45.0;
    this.originLon = geoParams ? geoParams.originLon : 0.0;
    this.meanLat = geoParams ? geoParams.meanLat : 45.0;
    this.cosMeanLat = geoParams ? geoParams.cosMeanLat : Math.cos(45.0 * DEG_TO_RAD);

    // 2B. Synthesize smooth 180° turnaround bulbs across detected dead-end reversals
    if (detectedReversals.length > 0) {
      const bulbs = synthesizeTurnaroundBulbsInPlace(
        coreX,
        coreY,
        coreZ,
        0,
        coreSamples - 1,
        stepM,
        detectedReversals
      );
      for (let i = 0; i < bulbs.length; i++) {
        this.turnaroundBulbs.push(bulbs[i]);
      }
    }

    // 2C. Detect circuit topology (closed-loop vs approach-circuit vs point-to-point) and
    //     smoothly close small GPS closure offsets onto the canonical loop seam.
    const circuitInfo = this.detectAndCloseCircuitSeam(
      coreX,
      coreY,
      coreZ,
      coreSamples,
      rawTotalM,
      stepM,
      singleLapM,
      course
    );
    this.circuitMode = circuitInfo.mode;
    this.hasWrappedLeadIn = circuitInfo.mode === 'closed-loop';
    this.hasWrappedLeadOut = circuitInfo.mode === 'closed-loop' || circuitInfo.mode === 'approach-circuit';
    this.isStartFinishShared = circuitInfo.mode === 'closed-loop';
    this.circuitRejoinDistM = circuitInfo.rejoinDistM;
    this.circuitLoopLengthM = circuitInfo.loopLengthM;
    this.finalLapStartDistM = circuitInfo.finalLapStartDistM;

    // Suppress phantom straight lead-in on closed loops and phantom straight lead-out on all circuits
    const leadInM = this.hasWrappedLeadIn ? 0 : requestedLeadInM;
    const leadOutM = this.hasWrappedLeadOut ? 0 : requestedLeadOutM;
    const leadInSamples = Math.round(leadInM / stepM);
    const leadOutSamples = Math.round(leadOutM / stepM);

    this.leadInM = leadInSamples * stepM;
    this.leadOutM = leadOutSamples * stepM;
    this.minDistM = -this.leadInM;
    this.sampleCount = leadInSamples + coreSamples + leadOutSamples;
    this.maxDistM = this.minDistM + (this.sampleCount - 1) * stepM;

    this.posX = new Float64Array(this.sampleCount);
    this.posY = new Float64Array(this.sampleCount);
    this.posZ = new Float64Array(this.sampleCount);

    this.tanX = new Float32Array(this.sampleCount);
    this.tanY = new Float32Array(this.sampleCount);
    this.tanZ = new Float32Array(this.sampleCount);

    this.rightX = new Float32Array(this.sampleCount);
    this.rightZ = new Float32Array(this.sampleCount);

    this.upX = new Float32Array(this.sampleCount);
    this.upY = new Float32Array(this.sampleCount);
    this.upZ = new Float32Array(this.sampleCount);

    this.gradeArr = new Float32Array(this.sampleCount);
    this.curvatureArr = new Float32Array(this.sampleCount);
    this.roadCurvatureArr = new Float32Array(this.sampleCount);
    this.idealCurvatureArr = new Float32Array(this.sampleCount);
    this.idealOffsetArr = new Float32Array(this.sampleCount);

    this.overlapTypeArr = new Uint8Array(this.sampleCount);
    this.isCanonicalPassArr = new Uint8Array(this.sampleCount);
    this.isCanonicalPassArr.fill(1);
    this.canonicalSampleIdxArr = new Int32Array(this.sampleCount);
    this.canonicalSampleIdxArr.fill(-1);
    this.canonicalFIdxArr = new Float32Array(this.sampleCount);
    this.canonicalFIdxArr.fill(-1);
    this.canonicalSnapWeightArr = new Float32Array(this.sampleCount);
    this.twoWayBlendArr = new Float32Array(this.sampleCount);
    this.crossingSecondaryLiftArr = new Float32Array(this.sampleCount);
    this.distToNearestCrossingArr = new Float32Array(this.sampleCount);
    this.distToNearestCrossingArr.fill(1e6);

    this.leftNeighborClearanceArr = new Float32Array(this.sampleCount);
    this.leftNeighborClearanceArr.fill(Infinity);
    this.rightNeighborClearanceArr = new Float32Array(this.sampleCount);
    this.rightNeighborClearanceArr.fill(Infinity);
    this.leftLowerRoadYArr = new Float32Array(this.sampleCount);
    this.leftLowerRoadYArr.fill(NaN);
    this.rightLowerRoadYArr = new Float32Array(this.sampleCount);
    this.rightLowerRoadYArr.fill(NaN);
    this.leftHasUpperRoadArr = new Uint8Array(this.sampleCount);
    this.rightHasUpperRoadArr = new Uint8Array(this.sampleCount);
    this.leftRetainingWallArr = new Uint8Array(this.sampleCount);
    this.rightRetainingWallArr = new Uint8Array(this.sampleCount);

    const coreStart = leadInSamples;
    const coreEnd = leadInSamples + coreSamples - 1;
    this.coreStartIdx = coreStart;
    this.coreEndIdx = coreEnd;
    this.endCoreSampleIdx = Math.min(coreEnd, coreStart + Math.round(this.totalDistanceM / stepM));
    this.circuitLoopSteps =
      this.circuitLoopLengthM > 0
        ? Math.max(4, Math.min(coreEnd - coreStart, Math.round(this.circuitLoopLengthM / stepM)))
        : 0;
    this.circuitRejoinSampleIdx =
      this.circuitLoopLengthM > 0
        ? Math.max(
            coreStart,
            Math.min(coreEnd, coreStart + Math.round(this.circuitRejoinDistM / stepM))
          )
        : coreStart;

    this.posX.set(coreX, coreStart);
    this.posY.set(coreY, coreStart);
    this.posZ.set(coreZ, coreStart);

    // 2D. Classify self-overlaps using spatial hash and snap secondary passes onto canonical centerline & altitude
    this.classifyAndSnapOverlaps(coreStart, coreEnd, stepM);

    // 2E. Re-enforce exact circuit seam alignment after overlap snapping so multi-lap & 1-lap
    //     closed loops never develop a vertical/lateral step or crossing-lift jump at totalDistanceM.
    if (this.hasWrappedLeadOut && this.circuitLoopLengthM > 0) {
      this.recloseCircuitSeamAfterSnap(coreStart, coreEnd, stepM);
    }

    // 3. Extend clean tangential lead-in before KM 0 and lead-out past Finish ONLY when non-wrapped
    const tanLookSteps = Math.max(2, Math.round(15 / stepM));
    const elevLookSteps = Math.max(2, Math.round(25 / stepM));
    if (leadInSamples > 0) {
      const startLook = Math.min(coreEnd, coreStart + tanLookSteps);
      const startElevLook = Math.min(coreEnd, coreStart + elevLookSteps);
      let startDx = this.posX[startLook] - this.posX[coreStart];
      let startDz = this.posZ[startLook] - this.posZ[coreStart];
      const startLen = Math.hypot(startDx, startDz);
      if (startLen > 1e-6) {
        startDx /= startLen;
        startDz /= startLen;
      } else {
        startDx = 0;
        startDz = -1;
      }
      const startGrade = Math.max(
        -0.06,
        Math.min(
          0.06,
          (this.posY[startElevLook] - this.posY[coreStart]) /
            Math.max(stepM, (startElevLook - coreStart) * stepM)
        )
      );

      for (let i = 1; i <= leadInSamples; i++) {
        const idx = coreStart - i;
        const distBack = i * stepM;
        this.posX[idx] = this.posX[coreStart] - startDx * distBack;
        this.posZ[idx] = this.posZ[coreStart] - startDz * distBack;
        const taper = 1 - Math.min(1, distBack / Math.max(stepM, this.leadInM)) * 0.5;
        this.posY[idx] = this.posY[coreStart] - startGrade * distBack * taper;
      }
    }

    if (leadOutSamples > 0) {
      const endLook = Math.max(coreStart, coreEnd - tanLookSteps);
      const endElevLook = Math.max(coreStart, coreEnd - elevLookSteps);
      let endDx = this.posX[coreEnd] - this.posX[endLook];
      let endDz = this.posZ[coreEnd] - this.posZ[endLook];
      const endLen = Math.hypot(endDx, endDz);
      if (endLen > 1e-6) {
        endDx /= endLen;
        endDz /= endLen;
      } else {
        endDx = 0;
        endDz = -1;
      }
      const endGrade = Math.max(
        -0.06,
        Math.min(
          0.06,
          (this.posY[coreEnd] - this.posY[endElevLook]) /
            Math.max(stepM, (coreEnd - endElevLook) * stepM)
        )
      );

      for (let i = 1; i <= leadOutSamples; i++) {
        const idx = coreEnd + i;
        const distAhead = i * stepM;
        this.posX[idx] = this.posX[coreEnd] + endDx * distAhead;
        this.posZ[idx] = this.posZ[coreEnd] + endDz * distAhead;
        const taper = 1 - Math.min(1, distAhead / Math.max(stepM, this.leadOutM)) * 0.5;
        this.posY[idx] = this.posY[coreEnd] + endGrade * distAhead * taper;
      }
    }

    // 4. Precompute orthonormal Frenet-like road frames across dense samples (cyclic across circuit seams)
    this.computeFramesAndCurvature(stepM, coreStart, coreEnd);

    // 5. Enforce exact canonical / anti-canonical tangents & right vectors on fully snapped secondary spans
    this.alignSnappedSecondaryFrames(coreStart, coreEnd);

    // 5A. Precompute minimum-curvature ideal racing line (outside -> inside apex -> outside)
    //     plus local centerline & racing-line signed curvatures once at route load.
    this.computeIdealRacingLine(course, stepM, coreStart, coreEnd);

    // 5B. Detect realistic 3-leg fork (split/merge) and 4-leg crossing intersections
    this.detectRoadJunctions(coreStart, coreEnd, stepM);

    // 6. Compute world XZ bounds and build O(1) spatial hash grids (including lead-in & lead-out)
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    const invRoadCell = 1 / this.roadHashCellM;
    const invCorridorCell = 1 / this.corridorHashCellM;
    const corridorStride = Math.max(1, Math.round(80 / stepM));

    for (let i = 0; i < this.sampleCount; i++) {
      const x = this.posX[i];
      const z = this.posZ[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;

      // Index road segment [i -> i+1] into fine 64m x 64m spatial hash
      if (i < this.sampleCount - 1) {
        const x1 = this.posX[i + 1];
        const z1 = this.posZ[i + 1];
        const cx0 = Math.floor(Math.min(x, x1) * invRoadCell);
        const cx1 = Math.floor(Math.max(x, x1) * invRoadCell);
        const cz0 = Math.floor(Math.min(z, z1) * invRoadCell);
        const cz1 = Math.floor(Math.max(z, z1) * invRoadCell);
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cz = cz0; cz <= cz1; cz++) {
            const key = packCellKey(cx, cz);
            let bucket = this.roadSegmentGrid.get(key);
            if (!bucket) {
              bucket = [];
              this.roadSegmentGrid.set(key, bucket);
            }
            bucket.push(i);
          }
        }
      }

      // Index coarse road nodes every ~80m into 480m x 480m corridor spatial hash
      if (i % corridorStride === 0 || i === this.sampleCount - 1) {
        const ccx = Math.floor(x * invCorridorCell);
        const ccz = Math.floor(z * invCorridorCell);
        const cKey = packCellKey(ccx, ccz);
        let cBucket = this.corridorPointGrid.get(cKey);
        if (!cBucket) {
          cBucket = [];
          this.corridorPointGrid.set(cKey, cBucket);
        }
        cBucket.push(i);
      }
    }

    this.worldBounds.minX = Number.isFinite(minX) ? minX : 0;
    this.worldBounds.maxX = Number.isFinite(maxX) ? maxX : 0;
    this.worldBounds.minZ = Number.isFinite(minZ) ? minZ : 0;
    this.worldBounds.maxZ = Number.isFinite(maxZ) ? maxZ : 0;

    // 7. Detect stacked switchback road legs using the fine spatial hash & pad retaining-wall metadata
    this.detectStackedSwitchbacks(stepM);
  }

  /**
   * One-time switchback adjacency pass over the uniform road lookup table.
   * For every sample `i`, queries all non-adjacent segments `j` (`|dist[j] - dist[i]| > 28m`)
   * within `28.0m` horizontally that are vertically separated (`|y[i] - y[j]| >= 1.4m`),
   * classifies left vs right via local `right[i]`, records edge-to-edge clearance / lowerRoadY /
   * hasUpperRoad, and pads retaining-wall flags ±10m so walls tuck cleanly into hillsides.
   */
  private detectStackedSwitchbacks(stepM: number): void {
    const n = this.sampleCount;
    if (n < 4) return;

    const minCourseSepM = 28.0;
    const maxHorizDistM = 38.0;
    const maxHorizDistSq = maxHorizDistM * maxHorizDistM;
    const minElevSepM = 1.4;
    const combinedRoadWidthM = 7.5; // two 3.75m half-widths
    const invRoadCell = 1 / this.roadHashCellM;

    for (let i = 0; i < n; i++) {
      const xi = this.posX[i];
      const yi = this.posY[i];
      const zi = this.posZ[i];
      const rx = this.rightX[i];
      const rz = this.rightZ[i];
      const distI = i * stepM;

      const cx = Math.floor(xi * invRoadCell);
      const cz = Math.floor(zi * invRoadCell);

      let leftClear = Infinity;
      let rightClear = Infinity;
      let leftClosestLowerGap = Infinity;
      let rightClosestLowerGap = Infinity;
      let leftLowerY = NaN;
      let rightLowerY = NaN;
      let leftUpper = 0;
      let rightUpper = 0;

      for (let dcx = -1; dcx <= 1; dcx++) {
        for (let dcz = -1; dcz <= 1; dcz++) {
          const bucket = this.roadSegmentGrid.get(packCellKey(cx + dcx, cz + dcz));
          if (!bucket) continue;

          for (let b = 0; b < bucket.length; b++) {
            const j = bucket[b];
            if (Math.abs(j * stepM - distI) <= minCourseSepM) continue;

            const ax = this.posX[j];
            const az = this.posZ[j];
            const segDx = this.posX[j + 1] - ax;
            const segDz = this.posZ[j + 1] - az;
            const segLenSq = segDx * segDx + segDz * segDz;

            let t = 0;
            if (segLenSq > 1e-8) {
              t = ((xi - ax) * segDx + (zi - az) * segDz) / segLenSq;
              if (t < 0) t = 0;
              else if (t > 1) t = 1;
            }

            // Re-check exact course separation at projected point on segment [j, j+1]
            if (Math.abs((j + t) * stepM - distI) <= minCourseSepM) continue;

            const px = ax + segDx * t;
            const pz = az + segDz * t;
            const ddx = px - xi;
            const ddz = pz - zi;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq > maxHorizDistSq || dSq < 1e-6) continue;

            const py = this.posY[j] * (1 - t) + this.posY[j + 1] * t;
            const dy = py - yi;
            if (Math.abs(dy) < minElevSepM) continue;

            const centerDist = Math.sqrt(dSq);
            const lat = ddx * rx + ddz * rz;
            // Require neighbor to be genuinely laterally adjacent (not strictly straight ahead/behind)
            if (Math.abs(lat) < centerDist * 0.35) continue;

            const edgeGapM = Math.max(0, centerDist - combinedRoadWidthM);
            if (lat < 0) {
              if (edgeGapM < leftClear) leftClear = edgeGapM;
              if (dy <= -minElevSepM) {
                // Record the CLOSEST lower road directly across the gap (not a distant 3rd switchback 35m down!)
                if (
                  edgeGapM < leftClosestLowerGap - 1.0 ||
                  (Math.abs(edgeGapM - leftClosestLowerGap) <= 1.0 &&
                    (Number.isNaN(leftLowerY) || py < leftLowerY))
                ) {
                  leftClosestLowerGap = edgeGapM;
                  leftLowerY = py;
                }
              } else if (dy >= minElevSepM) {
                leftUpper = 1;
              }
            } else {
              if (edgeGapM < rightClear) rightClear = edgeGapM;
              if (dy <= -minElevSepM) {
                if (
                  edgeGapM < rightClosestLowerGap - 1.0 ||
                  (Math.abs(edgeGapM - rightClosestLowerGap) <= 1.0 &&
                    (Number.isNaN(rightLowerY) || py < rightLowerY))
                ) {
                  rightClosestLowerGap = edgeGapM;
                  rightLowerY = py;
                }
              } else if (dy >= minElevSepM) {
                rightUpper = 1;
              }
            }
          }
        }
      }

      this.leftNeighborClearanceArr[i] = leftClear;
      this.rightNeighborClearanceArr[i] = rightClear;
      this.leftLowerRoadYArr[i] = leftLowerY;
      this.rightLowerRoadYArr[i] = rightLowerY;
      this.leftHasUpperRoadArr[i] = leftUpper;
      this.rightHasUpperRoadArr[i] = rightUpper;
    }

    // Activate stone retaining walls ONLY on tight or genuinely steep stacked switchbacks
    // (gentle wide hairpins stay natural sloped grassy alpine hillsides!), pad by ±10m so walls
    // tuck cleanly into the hillside, and bridge tiny (<=16m) same-side wall flickers.
    const padSteps = Math.max(1, Math.round(10.0 / stepM));
    const maxBridgeGapSteps = Math.max(1, Math.round(16.0 / stepM));
    const padSide = (
      lowerYArr: Float32Array,
      clearanceArr: Float32Array,
      wallArr: Uint8Array
    ): void => {
      const rawNeedsWall = new Uint8Array(n);
      const rawLowerY = new Float32Array(lowerYArr);
      const rawClear = new Float32Array(clearanceArr);
      for (let i = 0; i < n; i++) {
        if (Number.isNaN(rawLowerY[i])) continue;
        const dropM = this.posY[i] - rawLowerY[i];
        const gapM = rawClear[i];
        const isTightStacked =
          (gapM <= 13.5 && dropM >= 1.8) || (gapM <= 15.0 && dropM >= 3.5);
        const isSteepStacked =
          (gapM <= 24.0 && dropM >= 3.5 && dropM / Math.max(1.0, gapM) >= 0.45) ||
          (gapM <= 30.5 && dropM >= 12.0 && dropM / Math.max(1.0, gapM) >= 0.85);
        if (isTightStacked || isSteepStacked) {
          rawNeedsWall[i] = 1;
        }
      }

      for (let i = 0; i < n; i++) {
        if (rawNeedsWall[i] === 1) {
          wallArr[i] = 1;
          continue;
        }
        // Search nearest raw wall sample within ±padSteps
        let nearestDelta = padSteps + 1;
        let nearestIdx = -1;
        const lo = Math.max(0, i - padSteps);
        const hi = Math.min(n - 1, i + padSteps);
        for (let k = lo; k <= hi; k++) {
          if (rawNeedsWall[k] === 1) {
            const delta = Math.abs(k - i);
            if (delta < nearestDelta) {
              nearestDelta = delta;
              nearestIdx = k;
            }
          }
        }
        if (nearestIdx >= 0) {
          wallArr[i] = 1;
          // Propagate nearest lower-road Y across the ±10m transition pad so wall depth stays anchored
          if (Number.isNaN(lowerYArr[i])) {
            lowerYArr[i] = rawLowerY[nearestIdx];
          }
          // Preserve tight clearance awareness along the pad shoulder without over-clamping distant legs
          if (!Number.isFinite(clearanceArr[i])) {
            clearanceArr[i] = rawClear[nearestIdx] + nearestDelta * stepM * 0.5;
          }
        }
      }

      // Bridge short (<=16m) inactive gaps between two active wall runs on the same side
      let i = 0;
      while (i < n) {
        if (wallArr[i] === 1) {
          i++;
          continue;
        }
        const gapStart = i;
        while (i < n && wallArr[i] === 0) {
          i++;
        }
        const gapEnd = i - 1;
        const gapLen = gapEnd - gapStart + 1;
        if (gapStart > 0 && i < n && gapLen <= maxBridgeGapSteps) {
          const leftY = lowerYArr[gapStart - 1];
          const rightY = lowerYArr[i];
          const leftClr = clearanceArr[gapStart - 1];
          const rightClr = clearanceArr[i];
          for (let k = gapStart; k <= gapEnd; k++) {
            const t = (k - gapStart + 1) / (gapLen + 1);
            wallArr[k] = 1;
            if (Number.isNaN(lowerYArr[k])) {
              if (!Number.isNaN(leftY) && !Number.isNaN(rightY)) {
                lowerYArr[k] = leftY + (rightY - leftY) * t;
              } else if (!Number.isNaN(leftY)) {
                lowerYArr[k] = leftY;
              } else if (!Number.isNaN(rightY)) {
                lowerYArr[k] = rightY;
              }
            }
            if (!Number.isFinite(clearanceArr[k])) {
              if (Number.isFinite(leftClr) && Number.isFinite(rightClr)) {
                clearanceArr[k] = leftClr + (rightClr - leftClr) * t;
              }
            }
          }
        }
      }
    };

    padSide(this.leftLowerRoadYArr, this.leftNeighborClearanceArr, this.leftRetainingWallArr);
    padSide(this.rightLowerRoadYArr, this.rightNeighborClearanceArr, this.rightRetainingWallArr);
  }

  private classifyAndSnapOverlaps(coreStart: number, coreEnd: number, stepM: number): void {
    const coreLen = coreEnd - coreStart + 1;
    if (coreLen < 10) return;

    // Horizontal unit tangents on core samples prior to snapping
    const htx = new Float32Array(this.sampleCount);
    const htz = new Float32Array(this.sampleCount);
    for (let i = coreStart; i <= coreEnd; i++) {
      const prev = Math.max(coreStart, i - 1);
      const next = Math.min(coreEnd, i + 1);
      const dx = this.posX[next] - this.posX[prev];
      const dz = this.posZ[next] - this.posZ[prev];
      const len = Math.hypot(dx, dz) || 1;
      htx[i] = dx / len;
      htz[i] = dz / len;
    }

    // Build 16m spatial hash over core samples
    const cellM = 16.0;
    const invCell = 1 / cellM;
    const sampleGrid = new Map<number, number[]>();
    for (let i = coreStart; i <= coreEnd; i++) {
      const cx = Math.floor(this.posX[i] * invCell);
      const cz = Math.floor(this.posZ[i] * invCell);
      const key = packCellKey(cx, cz);
      let bucket = sampleGrid.get(key);
      if (!bucket) {
        bucket = [];
        sampleGrid.set(key, bucket);
      }
      bucket.push(i);
    }

    const minCourseSepStepsNormal = Math.ceil(160.0 / stepM);
    const minCourseSepStepsNearBulb = Math.ceil(60.0 / stepM);
    const maxHorizDistM = 11.0;
    const maxHorizDistSq = maxHorizDistM * maxHorizDistM;
    const bulbProtectM = 24.0;
    const maxLongitudinalSkewM = stepM * 1.25;

    // Standard closed-loop start/finish join protection: if start and end meet in same direction,
    // don't treat the final 12m meeting the start line as a multi-pass road unless a real span exists.
    const isInTurnaroundBulb = (idx: number): boolean => {
      const dM = (idx - coreStart) * stepM;
      for (let b = 0; b < this.turnaroundBulbs.length; b++) {
        if (Math.abs(dM - this.turnaroundBulbs[b].distM) <= bulbProtectM) {
          return true;
        }
      }
      return false;
    };

    const isNearTurnaroundBulbNeck = (idx: number): boolean => {
      const dM = (idx - coreStart) * stepM;
      for (let b = 0; b < this.turnaroundBulbs.length; b++) {
        if (Math.abs(dM - this.turnaroundBulbs[b].distM) <= 95.0) {
          return true;
        }
      }
      return false;
    };

    for (let i = coreStart; i <= coreEnd; i++) {
      if (isInTurnaroundBulb(i)) {
        this.overlapTypeArr[i] = OVERLAP_NONE;
        this.isCanonicalPassArr[i] = 1;
        this.canonicalSampleIdxArr[i] = -1;
        continue;
      }

      const xi = this.posX[i];
      const zi = this.posZ[i];
      const txi = htx[i];
      const tzi = htz[i];
      const cx = Math.floor(xi * invCell);
      const cz = Math.floor(zi * invCell);
      const minSepSteps = isNearTurnaroundBulbNeck(i)
        ? minCourseSepStepsNearBulb
        : minCourseSepStepsNormal;

      let bestEarlierParIdx = -1;
      let bestEarlierParDistSq = maxHorizDistSq;
      let bestEarlierParDot = 0;

      let bestLaterParIdx = -1;
      let bestLaterParDistSq = maxHorizDistSq;
      let bestLaterParDot = 0;

      let bestCrossingIdx = -1;
      let bestCrossingDistSq = maxHorizDistSq;

      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = sampleGrid.get(packCellKey(cx + dx, cz + dz));
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const j = bucket[b];
            if (Math.abs(j - i) <= minSepSteps) continue;
            if (isInTurnaroundBulb(j)) continue;

            const ddx = this.posX[j] - xi;
            const ddz = this.posZ[j] - zi;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq > maxHorizDistSq) continue;

            const dot = txi * htx[j] + tzi * htz[j];
            if (Math.abs(dot) > 0.5) {
              // Prevent samples strictly behind KM 0 or past Finish from collapsing onto the seam endpoints.
              // Any candidate near coreStart / coreEnd (within maxHorizDistM) must not accept an out-of-bounds
              // sample across the start/finish boundary, and canonical redirects must stay within maxHorizDistM.
              const boundaryLookSteps = Math.ceil(maxHorizDistM / stepM) + 1;
              const endpointMarginM = 0.05;
              if (j <= coreStart + boundaryLookSteps) {
                const sFromStart =
                  (xi - this.posX[coreStart]) * htx[coreStart] +
                  (zi - this.posZ[coreStart]) * htz[coreStart];
                if (sFromStart < -endpointMarginM) {
                  continue;
                }
              }
              if (j >= coreEnd - boundaryLookSteps) {
                const sPastEnd =
                  (xi - this.posX[coreEnd]) * htx[coreEnd] +
                  (zi - this.posZ[coreEnd]) * htz[coreEnd];
                if (sPastEnd > endpointMarginM) {
                  continue;
                }
              }

              if (j < i) {
                // Prefer canonical earlier passes so 3+ pass circuits all reference Pass 1,
                // but only redirect when the canonical sample itself is within search bounds
                // and does not cross the KM 0 / Finish seam boundary.
                let candIdx = j;
                if (
                  this.isCanonicalPassArr[j] === 0 &&
                  this.canonicalSampleIdxArr[j] >= coreStart
                ) {
                  const mappedIdx = this.canonicalSampleIdxArr[j];
                  const mDx = this.posX[mappedIdx] - xi;
                  const mDz = this.posZ[mappedIdx] - zi;
                  if (mDx * mDx + mDz * mDz > maxHorizDistSq) {
                    continue;
                  }
                  if (mappedIdx <= coreStart + boundaryLookSteps) {
                    const sFromStart =
                      (xi - this.posX[coreStart]) * htx[coreStart] +
                      (zi - this.posZ[coreStart]) * htz[coreStart];
                    if (sFromStart < -endpointMarginM) {
                      continue;
                    }
                  }
                  if (mappedIdx >= coreEnd - boundaryLookSteps) {
                    const sPastEnd =
                      (xi - this.posX[coreEnd]) * htx[coreEnd] +
                      (zi - this.posZ[coreEnd]) * htz[coreEnd];
                    if (sPastEnd > endpointMarginM) {
                      continue;
                    }
                  }
                  candIdx = mappedIdx;
                }
                if (dSq < bestEarlierParDistSq) {
                  bestEarlierParDistSq = dSq;
                  bestEarlierParIdx = candIdx;
                  bestEarlierParDot =
                    txi * htx[candIdx] + tzi * htz[candIdx];
                }
              } else if (dSq < bestLaterParDistSq) {
                bestLaterParDistSq = dSq;
                bestLaterParIdx = j;
                bestLaterParDot = dot;
              }
            } else if (dSq < bestCrossingDistSq) {
              bestCrossingDistSq = dSq;
              bestCrossingIdx = j;
            }
          }
        }
      }

      if (bestEarlierParIdx >= 0) {
        this.overlapTypeArr[i] =
          bestEarlierParDot > 0 ? OVERLAP_SAME_DIR : OVERLAP_OPPOSITE_DIR;
        this.isCanonicalPassArr[i] = 0;
        this.canonicalSampleIdxArr[i] = bestEarlierParIdx;
      } else if (bestLaterParIdx >= 0) {
        this.overlapTypeArr[i] =
          bestLaterParDot > 0 ? OVERLAP_SAME_DIR : OVERLAP_OPPOSITE_DIR;
        this.isCanonicalPassArr[i] = 1;
        this.canonicalSampleIdxArr[i] = bestLaterParIdx;
      } else if (bestCrossingIdx >= 0) {
        this.overlapTypeArr[i] = OVERLAP_CROSSING;
        this.isCanonicalPassArr[i] = 1;
        this.canonicalSampleIdxArr[i] = bestCrossingIdx;
      } else {
        this.overlapTypeArr[i] = OVERLAP_NONE;
        this.isCanonicalPassArr[i] = 1;
        this.canonicalSampleIdxArr[i] = -1;
      }
    }

    // Filter out tiny isolated secondary blips (< 4 samples = 10m, e.g. single closed-loop finish touch)
    let spanStart = coreStart;
    while (spanStart <= coreEnd) {
      if (this.isCanonicalPassArr[spanStart] !== 0) {
        spanStart++;
        continue;
      }
      let spanEnd = spanStart;
      while (spanEnd + 1 <= coreEnd && this.isCanonicalPassArr[spanEnd + 1] === 0) {
        spanEnd++;
      }
      const spanLen = spanEnd - spanStart + 1;
      if (spanLen < 4) {
        for (let k = spanStart; k <= spanEnd; k++) {
          this.isCanonicalPassArr[k] = 1;
          this.overlapTypeArr[k] = OVERLAP_NONE;
          this.canonicalSampleIdxArr[k] = -1;
        }
      }
      spanStart = spanEnd + 1;
    }

    // Snapshot canonical pass coordinates before modifying secondary passes
    const origX = new Float64Array(this.posX);
    const origY = new Float64Array(this.posY);
    const origZ = new Float64Array(this.posZ);

    const searchHalfSteps = Math.max(8, Math.ceil(35.0 / stepM));
    const projectOntoCanonical = (x: number, z: number, hintIdx: number): number => {
      const s0 = Math.max(coreStart, hintIdx - searchHalfSteps);
      const s1 = Math.min(coreEnd - 1, hintIdx + searchHalfSteps);
      let bestFIdx = hintIdx;
      let bestDSq = Infinity;
      for (let k = s0; k <= s1; k++) {
        const ax = origX[k];
        const az = origZ[k];
        const segDx = origX[k + 1] - ax;
        const segDz = origZ[k + 1] - az;
        const segLenSq = segDx * segDx + segDz * segDz;
        let t = 0;
        if (segLenSq > 1e-8) {
          t = Math.max(0, Math.min(1, ((x - ax) * segDx + (z - az) * segDz) / segLenSq));
        }
        const px = ax + segDx * t;
        const pz = az + segDz * t;
        const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (dSq < bestDSq) {
          bestDSq = dSq;
          bestFIdx = k + t;
        }
      }
      return bestFIdx;
    };

    const sampleOrigAtFIdx = (arr: Float64Array, fIdx: number): number => {
      const clamped = Math.max(coreStart, Math.min(coreEnd, fIdx));
      const i0 = Math.floor(clamped);
      const i1 = Math.min(coreEnd, i0 + 1);
      const t = clamped - i0;
      return arr[i0] * (1 - t) + arr[i1] * t;
    };

    // Snap contiguous secondary ('same-dir' and 'opposite-dir') spans onto canonical centerline & altitude.
    // Crucially: trim diverging branch tails off the entry/exit of each span back to the true fork apex
    // where the two passes actually share the trunk road, and feather ONLY the fork-apex GPS drift offset
    // along the diverging branch outside the span so riders never follow the wrong road into an intersection!
    const rampSteps = Math.max(2, Math.round(25.0 / stepM));
    let rawStart = coreStart;
    while (rawStart <= coreEnd) {
      if (this.isCanonicalPassArr[rawStart] !== 0) {
        rawStart++;
        continue;
      }
      let rawEnd = rawStart;
      const spanOverlapType = this.overlapTypeArr[rawStart];
      while (
        rawEnd + 1 <= coreEnd &&
        this.isCanonicalPassArr[rawEnd + 1] === 0 &&
        this.overlapTypeArr[rawEnd + 1] === spanOverlapType
      ) {
        rawEnd++;
      }

      // Compute projection onto canonical pass across [rawStart .. rawEnd]
      for (let i = rawStart; i <= rawEnd; i++) {
        const hintIdx = this.canonicalSampleIdxArr[i];
        const fCan = projectOntoCanonical(origX[i], origZ[i], hintIdx);
        this.canonicalFIdxArr[i] = fCan;
      }

      const midIdx = Math.floor(0.5 * (rawStart + rawEnd));
      const midFCan = this.canonicalFIdxArr[midIdx];
      const midSepM = Math.hypot(
        sampleOrigAtFIdx(origX, midFCan) - origX[midIdx],
        sampleOrigAtFIdx(origZ, midFCan) - origZ[midIdx]
      );
      const maxTrunkSepM = Math.min(4.8, Math.max(2.2, midSepM + 1.1));
      const minTrunkAbsDot = 0.96; // <= ~16 deg divergence on shared trunk
      const isSharedTrunkSample = (idx: number): boolean => {
        const fCan = this.canonicalFIdxArr[idx];
        const canX = sampleOrigAtFIdx(origX, fCan);
        const canZ = sampleOrigAtFIdx(origZ, fCan);
        const sepM = Math.hypot(canX - origX[idx], canZ - origZ[idx]);
        if (sepM > maxTrunkSepM) return false;
        const cIdx = Math.max(coreStart, Math.min(coreEnd, Math.round(fCan)));
        const absDot = Math.abs(htx[idx] * htx[cIdx] + htz[idx] * htz[cIdx]);
        return absDot >= minTrunkAbsDot;
      };

      let sStart = rawStart;
      while (sStart <= rawEnd && !isSharedTrunkSample(sStart)) {
        this.isCanonicalPassArr[sStart] = 1;
        this.overlapTypeArr[sStart] = OVERLAP_NONE;
        this.canonicalSampleIdxArr[sStart] = -1;
        this.canonicalFIdxArr[sStart] = -1;
        this.canonicalSnapWeightArr[sStart] = 0;
        sStart++;
      }

      let sEnd = rawEnd;
      while (sEnd >= sStart && !isSharedTrunkSample(sEnd)) {
        this.isCanonicalPassArr[sEnd] = 1;
        this.overlapTypeArr[sEnd] = OVERLAP_NONE;
        this.canonicalSampleIdxArr[sEnd] = -1;
        this.canonicalFIdxArr[sEnd] = -1;
        this.canonicalSnapWeightArr[sEnd] = 0;
        sEnd--;
      }

      if (sEnd - sStart + 1 < 4) {
        for (let k = sStart; k <= sEnd; k++) {
          this.isCanonicalPassArr[k] = 1;
          this.overlapTypeArr[k] = OVERLAP_NONE;
          this.canonicalSampleIdxArr[k] = -1;
          this.canonicalFIdxArr[k] = -1;
          this.canonicalSnapWeightArr[k] = 0;
        }
        rawStart = rawEnd + 1;
        continue;
      }

      // Snap shared trunk [sStart .. sEnd] 100% onto canonical centerline & altitude
      for (let i = sStart; i <= sEnd; i++) {
        const fCan = this.canonicalFIdxArr[i];
        this.canonicalSnapWeightArr[i] = 1.0;
        this.posX[i] = sampleOrigAtFIdx(origX, fCan);
        this.posY[i] = sampleOrigAtFIdx(origY, fCan);
        this.posZ[i] = sampleOrigAtFIdx(origZ, fCan);
      }

      // Feather ONLY the constant fork-apex GPS drift offset over rampSteps OUTSIDE [sStart .. sEnd]
      // along the diverging branch's own trajectory so there is zero kink at the fork apex and zero jump!
      if (sStart > coreStart + 2) {
        const fCanEntry = this.canonicalFIdxArr[sStart];
        const entryDx = sampleOrigAtFIdx(origX, fCanEntry) - origX[sStart];
        const entryDy = sampleOrigAtFIdx(origY, fCanEntry) - origY[sStart];
        const entryDz = sampleOrigAtFIdx(origZ, fCanEntry) - origZ[sStart];
        for (let step = 1; step <= rampSteps; step++) {
          const idx = sStart - step;
          if (idx < coreStart || this.isCanonicalPassArr[idx] === 0) break;
          const u = (rampSteps - step + 1) / (rampSteps + 1);
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          this.posX[idx] = origX[idx] + entryDx * w;
          this.posY[idx] = origY[idx] + entryDy * w;
          this.posZ[idx] = origZ[idx] + entryDz * w;
        }
      }

      if (sEnd < coreEnd - 2) {
        const fCanExit = this.canonicalFIdxArr[sEnd];
        const exitDx = sampleOrigAtFIdx(origX, fCanExit) - origX[sEnd];
        const exitDy = sampleOrigAtFIdx(origY, fCanExit) - origY[sEnd];
        const exitDz = sampleOrigAtFIdx(origZ, fCanExit) - origZ[sEnd];
        for (let step = 1; step <= rampSteps; step++) {
          const idx = sEnd + step;
          if (idx > coreEnd || this.isCanonicalPassArr[idx] === 0) break;
          const u = (rampSteps - step + 1) / (rampSteps + 1);
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          this.posX[idx] = origX[idx] + exitDx * w;
          this.posY[idx] = origY[idx] + exitDy * w;
          this.posZ[idx] = origZ[idx] + exitDz * w;
        }
      }

      rawStart = rawEnd + 1;
    }

    // Precompute twoWayBlend (0.0 normal road -> smoothly ramped over 40m to 1.0 inside 'opposite-dir' spans)
    const rawTwoWay = new Uint8Array(this.sampleCount);
    for (let i = coreStart; i <= coreEnd; i++) {
      if (this.overlapTypeArr[i] === OVERLAP_OPPOSITE_DIR || isInTurnaroundBulb(i)) {
        rawTwoWay[i] = 1;
      }
    }
    if (rawTwoWay[coreStart] === 1) {
      for (let i = 0; i < coreStart; i++) rawTwoWay[i] = 1;
    }
    if (rawTwoWay[coreEnd] === 1) {
      for (let i = coreEnd + 1; i < this.sampleCount; i++) rawTwoWay[i] = 1;
    }

    // Find distance to nearest transition between rawTwoWay=0 and rawTwoWay=1
    const transitionHalfM = 20.0; // 40m full cosine ramp across boundary
    const transitions: number[] = [];
    for (let i = 1; i < this.sampleCount; i++) {
      if (rawTwoWay[i] !== rawTwoWay[i - 1]) {
        transitions.push(i - 0.5);
      }
    }

    for (let i = 0; i < this.sampleCount; i++) {
      const base = rawTwoWay[i];
      if (transitions.length === 0) {
        this.twoWayBlendArr[i] = base;
        continue;
      }
      let minDistM = Infinity;
      for (let t = 0; t < transitions.length; t++) {
        const dM = Math.abs(i - transitions[t]) * stepM;
        if (dM < minDistM) minDistM = dM;
      }
      if (minDistM >= transitionHalfM) {
        this.twoWayBlendArr[i] = base;
      } else {
        const frac = minDistM / transitionHalfM; // 0 at boundary -> 1 at 20m inside/outside
        const signed = base === 1 ? 0.5 + 0.5 * frac : 0.5 - 0.5 * frac;
        this.twoWayBlendArr[i] = 0.5 * (1 - Math.cos(Math.PI * signed));
      }
    }

    // Precompute crossing proximity & +0.025m secondary crossing lift (ramped over ±15m)
    const crossingIndices: number[] = [];
    const secondaryCrossingIndices: number[] = [];
    for (let i = coreStart; i <= coreEnd; i++) {
      if (this.overlapTypeArr[i] === OVERLAP_CROSSING) {
        crossingIndices.push(i);
        this.crossingWorldPoints.push({ x: this.posX[i], z: this.posZ[i] });
        if (this.canonicalSampleIdxArr[i] >= 0 && this.canonicalSampleIdxArr[i] < i) {
          secondaryCrossingIndices.push(i);
        }
      }
    }

    if (crossingIndices.length > 0) {
      for (let i = 0; i < this.sampleCount; i++) {
        let minCrossDistM = 1e6;
        for (let c = 0; c < crossingIndices.length; c++) {
          const dM = Math.abs(i - crossingIndices[c]) * stepM;
          if (dM < minCrossDistM) minCrossDistM = dM;
        }
        this.distToNearestCrossingArr[i] = minCrossDistM;

        let minSecDistM = 1e6;
        for (let c = 0; c < secondaryCrossingIndices.length; c++) {
          const dM = Math.abs(i - secondaryCrossingIndices[c]) * stepM;
          if (dM < minSecDistM) minSecDistM = dM;
        }
        if (minSecDistM <= 15.0) {
          const u = minSecDistM / 15.0;
          this.crossingSecondaryLiftArr[i] = 0.025 * 0.5 * (1 + Math.cos(Math.PI * u));
        }
      }
    }
  }

  /**
   * Detects whether the core GPX course forms a pure closed loop (`start ≈ finish` in same
   * direction), an approach-into-finishing-circuit (`finish ≈ earlier same-direction pass`),
   * or a standard point-to-point route, and smoothly closes any small GPS seam gap so
   * crossing `totalDistanceM` wraps with exact positional and directional continuity.
   */
  private detectAndCloseCircuitSeam(
    coreX: Float64Array,
    coreY: Float64Array,
    coreZ: Float64Array,
    coreSamples: number,
    rawTotalM: number,
    stepM: number,
    singleLapM: number | null,
    course: CourseRoute
  ): {
    mode: CircuitMode3D;
    rejoinDistM: number;
    loopLengthM: number;
    finalLapStartDistM: number;
  } {
    const none = {
      mode: 'point-to-point' as CircuitMode3D,
      rejoinDistM: -1,
      loopLengthM: 0,
      finalLapStartDistM: 0,
    };
    if (coreSamples < 16 || rawTotalM < 300) return none;

    const last = coreSamples - 1;
    const tanSpan = Math.max(2, Math.round(14 / stepM));

    const unitHorizTan = (idx: number): { x: number; z: number } => {
      const a = Math.max(0, idx - tanSpan);
      const b = Math.min(last, idx + tanSpan);
      const dx = coreX[b] - coreX[a];
      const dz = coreZ[b] - coreZ[a];
      const len = Math.hypot(dx, dz);
      if (len > 1e-6) return { x: dx / len, z: dz / len };
      return { x: 0, z: -1 };
    };

    const isNearTurnaroundBulb = (distM: number): boolean => {
      for (let b = 0; b < this.turnaroundBulbs.length; b++) {
        if (Math.abs(distM - this.turnaroundBulbs[b].distM) <= 45) return true;
      }
      return false;
    };

    const sampleCoreAtFIdx = (arr: Float64Array, fIdx: number): number => {
      const c = Math.max(0, Math.min(last, fIdx));
      const i0 = Math.floor(c);
      const i1 = Math.min(last, i0 + 1);
      const t = c - i0;
      return arr[i0] * (1 - t) + arr[i1] * t;
    };

    const featherEndToTarget = (
      endFIdx: number,
      targetFIdx: number,
      maxRampM: number
    ): void => {
      const targetX = sampleCoreAtFIdx(coreX, targetFIdx);
      const targetY = sampleCoreAtFIdx(coreY, targetFIdx);
      const targetZ = sampleCoreAtFIdx(coreZ, targetFIdx);

      const i0 = Math.min(last, Math.max(0, Math.floor(endFIdx)));
      const i1 = Math.min(last, i0 + 1);
      const frac = endFIdx - i0;

      // Align the exact interpolated point at `endFIdx` onto `(targetX, targetY, targetZ)`
      // and place the final overhanging sample `i1` (when `rawTotalM` isn't a multiple of `stepM`)
      // naturally along the loop continuation past `targetFIdx`.
      if (i1 > i0 && frac > 1e-4 && frac <= 0.85) {
        const overhangSteps = 1 - frac;
        const contFIdx = Math.min(last, targetFIdx + overhangSteps);
        const contX = sampleCoreAtFIdx(coreX, contFIdx);
        const contY = sampleCoreAtFIdx(coreY, contFIdx);
        const contZ = sampleCoreAtFIdx(coreZ, contFIdx);
        coreX[i1] = contX;
        coreY[i1] = contY;
        coreZ[i1] = contZ;

        const curEndX = coreX[i0] * (1 - frac) + contX * frac;
        const curEndY = coreY[i0] * (1 - frac) + contY * frac;
        const curEndZ = coreZ[i0] * (1 - frac) + contZ * frac;
        const needDx = (targetX - curEndX) / (1 - frac);
        const needDy = (targetY - curEndY) / (1 - frac);
        const needDz = (targetZ - curEndZ) / (1 - frac);
        const gapM = Math.hypot(needDx, needDz);
        const effectiveRampM = Math.min(
          maxRampM,
          Math.max(30, gapM * 3.2, Math.abs(needDy) * 140)
        );
        const rampSteps = Math.min(
          Math.max(4, Math.floor(i0 * 0.25)),
          Math.max(8, Math.round(effectiveRampM / stepM))
        );
        for (let k = 0; k <= rampSteps; k++) {
          const idx = i0 - k;
          if (idx <= 0) break;
          const u = (rampSteps - k) / rampSteps;
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          coreX[idx] += needDx * w;
          coreY[idx] += needDy * w;
          coreZ[idx] += needDz * w;
        }
      } else {
        const anchorIdx = frac > 0.5 ? i1 : i0;
        const needDx = targetX - coreX[anchorIdx];
        const needDy = targetY - coreY[anchorIdx];
        const needDz = targetZ - coreZ[anchorIdx];
        const gapM = Math.hypot(needDx, needDz);
        const effectiveRampM = Math.min(
          maxRampM,
          Math.max(30, gapM * 3.2, Math.abs(needDy) * 140)
        );
        const rampSteps = Math.min(
          Math.max(4, Math.floor(anchorIdx * 0.25)),
          Math.max(8, Math.round(effectiveRampM / stepM))
        );
        for (let k = 0; k <= rampSteps; k++) {
          const idx = anchorIdx - k;
          if (idx <= 0) break;
          const u = (rampSteps - k) / rampSteps;
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          coreX[idx] += needDx * w;
          coreY[idx] += needDy * w;
          coreZ[idx] += needDz * w;
        }
        if (i1 > i0 && frac > 0.85) {
          // Ensure exact linear interpolation at `endFIdx` equals `target`
          coreX[i1] = (targetX - (1 - frac) * coreX[i0]) / frac;
          coreY[i1] = (targetY - (1 - frac) * coreY[i0]) / frac;
          coreZ[i1] = (targetZ - (1 - frac) * coreZ[i0]) / frac;
        } else if (i1 > i0 && frac <= 1e-4) {
          const contFIdx = Math.min(last, targetFIdx + 1);
          coreX[i1] = sampleCoreAtFIdx(coreX, contFIdx);
          coreY[i1] = sampleCoreAtFIdx(coreY, contFIdx);
          coreZ[i1] = sampleCoreAtFIdx(coreZ, contFIdx);
        }
      }
    };

    const endFIdx = Math.min(last, rawTotalM / stepM);
    const endX = sampleCoreAtFIdx(coreX, endFIdx);
    const endY = sampleCoreAtFIdx(coreY, endFIdx);
    const endZ = sampleCoreAtFIdx(coreZ, endFIdx);
    const startTan = unitHorizTan(0);
    const endTan = unitHorizTan(Math.min(last, Math.round(endFIdx)));
    const startEndDot = startTan.x * endTan.x + startTan.z * endTan.z;
    const startEndGapM = Math.hypot(endX - coreX[0], endZ - coreZ[0]);
    const startEndElevDiffM = Math.abs(endY - coreY[0]);

    // Helper: scan earlier same-direction passes near `(endX, endZ)` separated by >= 550m
    const findEarlierFinishPassClusters = (maxGapM: number, minDot: number): number[] => {
      const minSepSteps = Math.max(20, Math.ceil(550 / stepM));
      const scanEnd = Math.min(last, Math.round(endFIdx)) - minSepSteps;
      const maxGapSq = maxGapM * maxGapM;
      const matches: number[] = [];
      let j = 0;
      while (j <= scanEnd) {
        const dx = coreX[j] - endX;
        const dz = coreZ[j] - endZ;
        const dSq = dx * dx + dz * dz;
        if (dSq <= maxGapSq && Math.abs(coreY[j] - endY) <= 22 && !isNearTurnaroundBulb(j * stepM)) {
          const jTan = unitHorizTan(j);
          const dot = jTan.x * endTan.x + jTan.z * endTan.z;
          if (dot >= minDot) {
            let bestJ = j;
            let bestDSq = dSq;
            let k = j + 1;
            while (k <= scanEnd) {
              const kdx = coreX[k] - endX;
              const kdz = coreZ[k] - endZ;
              const kDSq = kdx * kdx + kdz * kdz;
              if (kDSq > maxGapSq * 1.4) break;
              const kTan = unitHorizTan(k);
              if (kTan.x * endTan.x + kTan.z * endTan.z >= minDot && kDSq < bestDSq) {
                bestDSq = kDSq;
                bestJ = k;
              }
              k++;
            }
            matches.push(bestJ);
            j = Math.max(k, bestJ + Math.ceil(250 / stepM));
            continue;
          }
        }
        j++;
      }
      return matches;
    };

    const explicitLoop = Boolean(course.isLoop) || (typeof course.lapCount === 'number' && course.lapCount > 1);
    const allowGeoLoopCheck = this.hasRealGeo || explicitLoop;
    const isStrongClosedLoop =
      allowGeoLoopCheck &&
      startEndGapM <= 85 &&
      startEndDot >= 0.35 &&
      startEndElevDiffM <= 25;
    const maxExplicitGapM = Math.max(110, Math.min(240, (singleLapM ?? rawTotalM) * 0.04));
    const isExplicitClosedLoop =
      explicitLoop &&
      startEndGapM <= maxExplicitGapM &&
      startEndDot >= 0.15 &&
      startEndElevDiffM <= 30;

    if (isStrongClosedLoop || isExplicitClosedLoop) {
      let loopLengthM = rawTotalM;
      let finalLapStartDistM = rawTotalM * 0.5;

      if (singleLapM !== null && singleLapM >= 300 && rawTotalM >= singleLapM * 1.35) {
        loopLengthM = singleLapM;
        finalLapStartDistM = Math.max(0, rawTotalM - loopLengthM);
      } else {
        const clusters = findEarlierFinishPassClusters(35, 0.5);
        // Ignore cluster at j ≈ 0 (start itself) when checking for multi-lap repeats
        const midLapClusters = clusters.filter((idx) => idx * stepM >= 450);
        if (midLapClusters.length > 0) {
          const prevFinishIdx = midLapClusters[midLapClusters.length - 1];
          loopLengthM = Math.max(300, rawTotalM - prevFinishIdx * stepM);
          finalLapStartDistM = prevFinishIdx * stepM;
        }
      }

      // If multi-lap closed loop, ensure Lap 1 itself closes cleanly onto core[0]
      if (rawTotalM >= loopLengthM * 1.35) {
        const lap1FIdx = Math.min(last, loopLengthM / stepM);
        const lap1Gap = Math.hypot(
          sampleCoreAtFIdx(coreX, lap1FIdx) - coreX[0],
          sampleCoreAtFIdx(coreZ, lap1FIdx) - coreZ[0]
        );
        const lap1ElevGap = Math.abs(sampleCoreAtFIdx(coreY, lap1FIdx) - coreY[0]);
        if (Math.hypot(lap1Gap, lap1ElevGap) > 1e-4 && lap1Gap <= maxExplicitGapM) {
          const lap1Idx = Math.min(last, Math.round(lap1FIdx));
          const needDx = coreX[0] - coreX[lap1Idx];
          const needDy = coreY[0] - coreY[lap1Idx];
          const needDz = coreZ[0] - coreZ[lap1Idx];
          const effectiveRampM = Math.min(
            120,
            Math.max(30, lap1Gap * 3.0, Math.abs(needDy) * 140)
          );
          const rampSteps = Math.min(
            Math.max(4, Math.floor(lap1Idx * 0.2)),
            Math.max(8, Math.round(effectiveRampM / stepM))
          );
          for (let k = 0; k <= rampSteps; k++) {
            const idx = lap1Idx - k;
            if (idx <= 0) break;
            const u = (rampSteps - k) / rampSteps;
            const w = 0.5 * (1 - Math.cos(Math.PI * u));
            coreX[idx] += needDx * w;
            coreY[idx] += needDy * w;
            coreZ[idx] += needDz * w;
          }
        }
      }

      featherEndToTarget(endFIdx, 0, 140);

      return {
        mode: 'closed-loop',
        rejoinDistM: 0,
        loopLengthM,
        finalLapStartDistM,
      };
    }

    // Check for approach-into-finishing-circuit (start is external, finish rejoins earlier same-direction pass)
    if (this.hasRealGeo && rawTotalM >= 1000) {
      const clusters = findEarlierFinishPassClusters(38, 0.55);
      if (clusters.length > 0) {
        const firstPassIdx = clusters[0];
        const prevPassIdx = clusters[clusters.length - 1];
        const rejoinDistM = firstPassIdx * stepM;
        const loopLengthM = Math.max(550, rawTotalM - prevPassIdx * stepM);
        const finalLapStartDistM = prevPassIdx * stepM;

        featherEndToTarget(endFIdx, firstPassIdx, 120);

        return {
          mode: 'approach-circuit',
          rejoinDistM,
          loopLengthM,
          finalLapStartDistM,
        };
      }
    }

    return none;
  }

  /**
   * Re-enforces exact positional, vertical, and crossing-lift alignment at the finish wrap seam
   * (`totalDistanceM` -> `circuitRejoinDistM`) after `classifyAndSnapOverlaps` has modified
   * secondary multi-lap samples.
   */
  private recloseCircuitSeamAfterSnap(coreStart: number, coreEnd: number, stepM: number): void {
    const sampleArr = (arr: Float64Array, fIdx: number): number => {
      const clamped = Math.max(coreStart, Math.min(coreEnd, fIdx));
      const a = Math.floor(clamped);
      const b = Math.min(coreEnd, a + 1);
      const t = clamped - a;
      return arr[a] * (1 - t) + arr[b] * t;
    };

    const endFIdx = Math.min(coreEnd, Math.max(coreStart, coreStart + this.totalDistanceM / stepM));
    const rejoinFIdx = Math.min(
      coreEnd,
      Math.max(coreStart, coreStart + Math.max(0, this.circuitRejoinDistM) / stepM)
    );
    const targetX = sampleArr(this.posX, rejoinFIdx);
    const targetY = sampleArr(this.posY, rejoinFIdx);
    const targetZ = sampleArr(this.posZ, rejoinFIdx);

    const i0 = Math.min(coreEnd, Math.max(coreStart, Math.floor(endFIdx)));
    const i1 = Math.min(coreEnd, i0 + 1);
    const frac = endFIdx - i0;

    if (frac <= 1e-4) {
      const needDx = targetX - this.posX[i0];
      const needDy = targetY - this.posY[i0];
      const needDz = targetZ - this.posZ[i0];
      const gapM = Math.hypot(needDx, needDy, needDz);
      if (gapM > 1e-4) {
        const effectiveRampM = Math.min(
          120,
          Math.max(28, gapM * 4.0, Math.abs(needDy) * 140)
        );
        const rampSteps = Math.min(
          Math.max(4, Math.floor((i0 - coreStart) * 0.25)),
          Math.max(8, Math.round(effectiveRampM / stepM))
        );
        for (let k = 0; k <= rampSteps; k++) {
          const idx = i0 - k;
          if (idx <= coreStart) break;
          const u = (rampSteps - k) / rampSteps;
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          this.posX[idx] += needDx * w;
          this.posY[idx] += needDy * w;
          this.posZ[idx] += needDz * w;
        }
      }
      if (i1 > i0) {
        const contFIdx = Math.min(coreEnd, rejoinFIdx + 1);
        this.posX[i1] = sampleArr(this.posX, contFIdx);
        this.posY[i1] = sampleArr(this.posY, contFIdx);
        this.posZ[i1] = sampleArr(this.posZ, contFIdx);
      }
    } else if (i1 > i0) {
      // Place overhanging sample i1 smoothly along the post-rejoin continuation and feather i0
      // toward the exact natural point `frac * stepM` behind the rejoin seam.
      const contFIdx = Math.min(coreEnd, rejoinFIdx + (1 - frac));
      const contX = sampleArr(this.posX, contFIdx);
      const contY = sampleArr(this.posY, contFIdx);
      const contZ = sampleArr(this.posZ, contFIdx);
      this.posX[i1] = contX;
      this.posY[i1] = contY;
      this.posZ[i1] = contZ;

      const aheadFIdx = Math.min(coreEnd, rejoinFIdx + 1);
      const stepDx = sampleArr(this.posX, aheadFIdx) - targetX;
      const stepDy = sampleArr(this.posY, aheadFIdx) - targetY;
      const stepDz = sampleArr(this.posZ, aheadFIdx) - targetZ;
      const desiredI0X = targetX - stepDx * frac;
      const desiredI0Y = targetY - stepDy * frac;
      const desiredI0Z = targetZ - stepDz * frac;

      const needDx = desiredI0X - this.posX[i0];
      const needDy = desiredI0Y - this.posY[i0];
      const needDz = desiredI0Z - this.posZ[i0];
      const gapM = Math.hypot(needDx, needDy, needDz);
      if (gapM > 1e-4) {
        const effectiveRampM = Math.min(
          120,
          Math.max(28, gapM * 4.0, Math.abs(needDy) * 140)
        );
        const rampSteps = Math.min(
          Math.max(4, Math.floor((i0 - coreStart) * 0.25)),
          Math.max(8, Math.round(effectiveRampM / stepM))
        );
        for (let k = 0; k <= rampSteps; k++) {
          const idx = i0 - k;
          if (idx <= coreStart) break;
          const u = (rampSteps - k) / rampSteps;
          const w = 0.5 * (1 - Math.cos(Math.PI * u));
          this.posX[idx] += needDx * w;
          this.posY[idx] += needDy * w;
          this.posZ[idx] += needDz * w;
        }
      }
    }

    // Match crossingSecondaryLiftArr across the finish wrap seam to prevent any 2.5cm step jump
    const rejoinIdx = Math.min(coreEnd, Math.max(coreStart, Math.round(rejoinFIdx)));
    const rejoinLift = this.crossingSecondaryLiftArr[rejoinIdx];
    const liftRamp = Math.max(2, Math.round(12 / stepM));
    for (let k = 0; k <= liftRamp; k++) {
      const idx = i0 - k;
      if (idx <= coreStart) break;
      const u = (liftRamp - k) / liftRamp;
      const w = 0.5 * (1 - Math.cos(Math.PI * u));
      this.crossingSecondaryLiftArr[idx] =
        this.crossingSecondaryLiftArr[idx] * (1 - w) + rejoinLift * w;
    }
    if (i1 > i0) {
      this.crossingSecondaryLiftArr[i1] = rejoinLift;
    }
  }

  private computeFramesAndCurvature(stepM: number, coreStart: number, coreEnd: number): void {
    const isClosedLoop = this.circuitMode === 'closed-loop' && this.circuitLoopLengthM > 0;
    const isApproachCircuit = this.circuitMode === 'approach-circuit' && this.circuitLoopLengthM > 0;
    const loopSteps = Math.max(
      4,
      Math.min(coreEnd - coreStart, Math.round(this.circuitLoopLengthM / stepM))
    );
    const rejoinIdx = Math.max(
      coreStart,
      Math.min(coreEnd, coreStart + Math.round(this.circuitRejoinDistM / stepM))
    );
    const endCoreIdx = Math.min(coreEnd, coreStart + Math.round(this.totalDistanceM / stepM));

    for (let i = 0; i < this.sampleCount; i++) {
      let prev = Math.max(0, i - 1);
      let next = Math.min(this.sampleCount - 1, i + 1);
      if (isClosedLoop) {
        if (i === coreStart) {
          prev = Math.max(coreStart, Math.min(coreEnd, coreStart + loopSteps - 1));
        } else if (i >= endCoreIdx) {
          next = Math.min(coreEnd, coreStart + 1 + (i - endCoreIdx));
        }
      } else if (isApproachCircuit && i >= endCoreIdx) {
        next = Math.min(coreEnd, rejoinIdx + 1 + (i - endCoreIdx));
      }

      const dx = this.posX[next] - this.posX[prev];
      const dy = this.posY[next] - this.posY[prev];
      const dz = this.posZ[next] - this.posZ[prev];

      const horizLen = Math.hypot(dx, dz);
      const htx = horizLen > 1e-6 ? dx / horizLen : 0;
      const htz = horizLen > 1e-6 ? dz / horizLen : -1;

      const totalLen = Math.hypot(dx, dy, dz);
      const tx = totalLen > 1e-6 ? dx / totalLen : htx;
      const ty = totalLen > 1e-6 ? dy / totalLen : 0;
      const tz = totalLen > 1e-6 ? dz / totalLen : htz;

      this.tanX[i] = tx;
      this.tanY[i] = ty;
      this.tanZ[i] = tz;

      // right = normalize(tangent x worldUp(0, 1, 0)) = (-tz, 0, tx) normalized in XZ
      const rx = -htz;
      const rz = htx;
      this.rightX[i] = rx;
      this.rightZ[i] = rz;

      // up = normalize(right x tangent)
      const ux = -rz * ty;
      const uy = rz * tx - rx * tz;
      const uz = rx * ty;
      const uLen = Math.hypot(ux, uy, uz) || 1;
      this.upX[i] = ux / uLen;
      this.upY[i] = uy / uLen;
      this.upZ[i] = uz / uLen;

      const spanM = Math.max(stepM, 2 * stepM);
      const grade = horizLen > 1e-4 ? dy / horizLen : dy / spanM;
      this.gradeArr[i] = Math.max(-0.25, Math.min(0.25, grade));
    }
    smoothGaussian5TapInPlace(this.gradeArr, 2);

    // Compute signed macro-curvature across a wide ±35m chord (rad/m; positive = right turn, negative = left)
    const rawCurvature = new Float64Array(this.sampleCount);
    const chordHalfM = 35;
    const chordHalfIdx = chordHalfM / stepM;
    const lastIdx = this.sampleCount - 1;
    const loopStepsF = this.circuitLoopLengthM / stepM;
    const rejoinFIdx = coreStart + this.circuitRejoinDistM / stepM;
    const endFIdx = coreStart + this.totalDistanceM / stepM;

    const sampleCoordAtFIdx = (arr: Float64Array, fIdx: number): number => {
      let mapped = fIdx;
      if (isClosedLoop && loopStepsF > 1) {
        if (mapped < coreStart) {
          const offset = ((mapped - coreStart) % loopStepsF + loopStepsF) % loopStepsF;
          mapped = coreStart + offset;
        } else if (mapped > endFIdx) {
          const offset = (mapped - endFIdx) % loopStepsF;
          mapped = coreStart + offset;
        }
      } else if (isApproachCircuit && loopStepsF > 1 && mapped > endFIdx) {
        const offset = (mapped - endFIdx) % loopStepsF;
        mapped = rejoinFIdx + offset;
      }
      const clamped = mapped < 0 ? 0 : mapped > lastIdx ? lastIdx : mapped;
      const a = Math.floor(clamped);
      const b = a < lastIdx ? a + 1 : lastIdx;
      const frac = clamped - a;
      return arr[a] * (1 - frac) + arr[b] * frac;
    };

    for (let i = 0; i < this.sampleCount; i++) {
      const backF = isClosedLoop ? i - chordHalfIdx : Math.max(0, i - chordHalfIdx);
      const aheadF =
        isClosedLoop || isApproachCircuit ? i + chordHalfIdx : Math.min(lastIdx, i + chordHalfIdx);
      const bx = sampleCoordAtFIdx(this.posX, backF);
      const bz = sampleCoordAtFIdx(this.posZ, backF);
      const cx = this.posX[i];
      const cz = this.posZ[i];
      const ax = sampleCoordAtFIdx(this.posX, aheadF);
      const az = sampleCoordAtFIdx(this.posZ, aheadF);

      const inDx = cx - bx;
      const inDz = cz - bz;
      const outDx = ax - cx;
      const outDz = az - cz;
      const lenBack = Math.hypot(inDx, inDz);
      const lenAhead = Math.hypot(outDx, outDz);

      if (lenBack > 1e-4 && lenAhead > 1e-4) {
        const invBack = 1 / lenBack;
        const invAhead = 1 / lenAhead;
        const inTx = inDx * invBack;
        const inTz = inDz * invBack;
        const outTx = outDx * invAhead;
        const outTz = outDz * invAhead;

        const cross = inTx * outTz - inTz * outTx;
        const dot = inTx * outTx + inTz * outTz;
        const deltaAngle = Math.atan2(cross, dot);
        const avgSpan = 0.5 * (lenBack + lenAhead);
        rawCurvature[i] = deltaAngle / avgSpan;
      } else {
        rawCurvature[i] = 0;
      }
    }

    // 4 passes of wide Gaussian smoothing so bend curvature ramps smoothly over 60-100m
    smoothWideGaussianInPlace(rawCurvature, stepM, 4);
    for (let i = 0; i < this.sampleCount; i++) {
      this.curvatureArr[i] = rawCurvature[i];
    }

    // Match seam end frames & scalars cleanly to canonical target so crossing finish has zero hitch
    if (isClosedLoop || isApproachCircuit) {
      const targetIdx = isClosedLoop ? coreStart : rejoinIdx;
      const copyEnd = Math.min(coreEnd, endCoreIdx + 1);
      for (let i = endCoreIdx; i <= copyEnd; i++) {
        const src = Math.min(coreEnd, targetIdx + (i - endCoreIdx));
        this.tanX[i] = this.tanX[src];
        this.tanY[i] = this.tanY[src];
        this.tanZ[i] = this.tanZ[src];
        this.rightX[i] = this.rightX[src];
        this.rightZ[i] = this.rightZ[src];
        this.upX[i] = this.upX[src];
        this.upY[i] = this.upY[src];
        this.upZ[i] = this.upZ[src];
        this.gradeArr[i] = this.gradeArr[src];
        this.curvatureArr[i] = this.curvatureArr[src];
      }
    }
  }

  private alignSnappedSecondaryFrames(coreStart: number, coreEnd: number): void {
    const origTanX = new Float32Array(this.tanX);
    const origTanY = new Float32Array(this.tanY);
    const origTanZ = new Float32Array(this.tanZ);
    const origRightX = new Float32Array(this.rightX);
    const origRightZ = new Float32Array(this.rightZ);
    const origGrade = new Float32Array(this.gradeArr);
    const origCurv = new Float32Array(this.curvatureArr);

    const lerpArr = (arr: Float32Array, fIdx: number): number => {
      const clamped = Math.max(coreStart, Math.min(coreEnd, fIdx));
      const i0 = Math.floor(clamped);
      const i1 = Math.min(coreEnd, i0 + 1);
      const t = clamped - i0;
      return arr[i0] * (1 - t) + arr[i1] * t;
    };

    for (let i = coreStart; i <= coreEnd; i++) {
      if (this.isCanonicalPassArr[i] !== 0) continue;
      const w = this.canonicalSnapWeightArr[i];
      const fCan = this.canonicalFIdxArr[i];
      if (w <= 1e-4 || fCan < coreStart) continue;

      const sign = this.overlapTypeArr[i] === OVERLAP_OPPOSITE_DIR ? -1 : 1;

      const canTx = lerpArr(origTanX, fCan) * sign;
      const canTy = lerpArr(origTanY, fCan) * sign;
      const canTz = lerpArr(origTanZ, fCan) * sign;

      const canRx = lerpArr(origRightX, fCan) * sign;
      const canRz = lerpArr(origRightZ, fCan) * sign;

      let tx = this.tanX[i] * (1 - w) + canTx * w;
      let ty = this.tanY[i] * (1 - w) + canTy * w;
      let tz = this.tanZ[i] * (1 - w) + canTz * w;
      const tLen = Math.hypot(tx, ty, tz) || 1;
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;

      let rx = this.rightX[i] * (1 - w) + canRx * w;
      let rz = this.rightZ[i] * (1 - w) + canRz * w;
      const rLen = Math.hypot(rx, rz) || 1;
      rx /= rLen;
      rz /= rLen;

      const ux = -rz * ty;
      const uy = rz * tx - rx * tz;
      const uz = rx * ty;
      const uLen = Math.hypot(ux, uy, uz) || 1;

      this.tanX[i] = tx;
      this.tanY[i] = ty;
      this.tanZ[i] = tz;
      this.rightX[i] = rx;
      this.rightZ[i] = rz;
      this.upX[i] = ux / uLen;
      this.upY[i] = uy / uLen;
      this.upZ[i] = uz / uLen;

      const canGrade = lerpArr(origGrade, fCan) * sign;
      const canCurv = lerpArr(origCurv, fCan) * sign;
      this.gradeArr[i] = this.gradeArr[i] * (1 - w) + canGrade * w;
      this.curvatureArr[i] = this.curvatureArr[i] * (1 - w) + canCurv * w;
    }
  }

  /**
   * Precomputes the optimal minimum-curvature racing line (`idealOffsetArr`, `idealCurvatureArr`)
   * and local centerline cornering curvature (`roadCurvatureArr`) once at route load.
   *
   * Uses a damped multi-scale biharmonic + elastic-band 2D world smoother clamped laterally to
   * usable road width (`[-halfWidth + 0.60m, +halfWidth - 0.60m]`, respecting cobbles/sterrato
   * width and two-way split lanes) so single corners, hairpins, and linked S-bends form smooth
   * outside -> inside apex -> outside minimum-curvature trajectories.
   */
  private computeIdealRacingLine(
    course: CourseRoute,
    stepM: number,
    coreStart: number,
    coreEnd: number
  ): void {
    const n = this.sampleCount;
    if (n < 3) return;

    const isClosedLoop = this.circuitMode === 'closed-loop' && this.circuitLoopLengthM > 0;
    const isApproachCircuit =
      this.circuitMode === 'approach-circuit' && this.circuitLoopLengthM > 0;
    const lastIdx = n - 1;
    const loopStepsF = this.circuitLoopLengthM / stepM;
    const rejoinFIdx = coreStart + this.circuitRejoinDistM / stepM;
    const endFIdx = coreStart + this.totalDistanceM / stepM;
    const endCoreIdx = Math.min(coreEnd, coreStart + Math.round(this.totalDistanceM / stepM));
    const rejoinIdx = Math.max(
      coreStart,
      Math.min(coreEnd, coreStart + Math.round(this.circuitRejoinDistM / stepM))
    );

    const wrapSampleIdx = (rawIdx: number): number => {
      if (isClosedLoop && loopStepsF > 1) {
        if (rawIdx < coreStart) {
          const off = (((rawIdx - coreStart) % loopStepsF) + loopStepsF) % loopStepsF;
          return Math.min(lastIdx, Math.max(0, Math.round(coreStart + off)));
        }
        if (rawIdx > endCoreIdx) {
          const off = (rawIdx - endCoreIdx) % loopStepsF;
          return Math.min(lastIdx, Math.max(0, Math.round(coreStart + off)));
        }
      } else if (isApproachCircuit && loopStepsF > 1 && rawIdx > endCoreIdx) {
        const off = (rawIdx - endCoreIdx) % loopStepsF;
        return Math.min(lastIdx, Math.max(0, Math.round(rejoinIdx + off)));
      }
      return rawIdx < 0 ? 0 : rawIdx > lastIdx ? lastIdx : rawIdx;
    };

    const samplePathAtFIdx = (arr: Float64Array, fIdx: number): number => {
      let mapped = fIdx;
      if (isClosedLoop && loopStepsF > 1) {
        if (mapped < coreStart) {
          const off = (((mapped - coreStart) % loopStepsF) + loopStepsF) % loopStepsF;
          mapped = coreStart + off;
        } else if (mapped > endFIdx) {
          const off = (mapped - endFIdx) % loopStepsF;
          mapped = coreStart + off;
        }
      } else if (isApproachCircuit && loopStepsF > 1 && mapped > endFIdx) {
        const off = (mapped - endFIdx) % loopStepsF;
        mapped = rejoinFIdx + off;
      }
      const clamped = mapped < 0 ? 0 : mapped > lastIdx ? lastIdx : mapped;
      const a = Math.floor(clamped);
      const b = a < lastIdx ? a + 1 : lastIdx;
      const frac = clamped - a;
      return arr[a] * (1 - frac) + arr[b] * frac;
    };

    // Helper: compute local signed curvature along any 2D path (xArr, zArr) across ±5.0m chord
    const computeSignedPathCurvature = (
      xArr: Float64Array,
      zArr: Float64Array,
      outArr: Float32Array
    ): void => {
      const chordHalfM = 5.0;
      const chordHalfIdx = Math.max(1.0, chordHalfM / stepM);
      for (let i = 0; i < n; i++) {
        const backF = isClosedLoop ? i - chordHalfIdx : Math.max(0, i - chordHalfIdx);
        const aheadF =
          isClosedLoop || isApproachCircuit
            ? i + chordHalfIdx
            : Math.min(lastIdx, i + chordHalfIdx);
        const bx = samplePathAtFIdx(xArr, backF);
        const bz = samplePathAtFIdx(zArr, backF);
        const cx = xArr[i];
        const cz = zArr[i];
        const ax = samplePathAtFIdx(xArr, aheadF);
        const az = samplePathAtFIdx(zArr, aheadF);

        const inDx = cx - bx;
        const inDz = cz - bz;
        const outDx = ax - cx;
        const outDz = az - cz;
        const lenBack = Math.hypot(inDx, inDz);
        const lenAhead = Math.hypot(outDx, outDz);

        if (lenBack > 1e-4 && lenAhead > 1e-4) {
          const inTx = inDx / lenBack;
          const inTz = inDz / lenBack;
          const outTx = outDx / lenAhead;
          const outTz = outDz / lenAhead;
          const cross = inTx * outTz - inTz * outTx;
          const dot = inTx * outTx + inTz * outTz;
          const deltaAngle = Math.atan2(cross, dot);
          const avgSpan = 0.5 * (lenBack + lenAhead);
          outArr[i] = deltaAngle / avgSpan;
        } else {
          outArr[i] = 0;
        }
      }
      smoothGaussian5TapInPlace(outArr, 1);
      if (isClosedLoop || isApproachCircuit) {
        const targetIdx = isClosedLoop ? coreStart : rejoinIdx;
        const copyEnd = Math.min(coreEnd, endCoreIdx + 1);
        for (let i = endCoreIdx; i <= copyEnd; i++) {
          const src = Math.min(coreEnd, targetIdx + (i - endCoreIdx));
          outArr[i] = outArr[src];
        }
      }
    };

    // 1. Precompute local signed centerline curvature (preserves tight hairpin radii accurately)
    computeSignedPathCurvature(this.posX, this.posZ, this.roadCurvatureArr);

    // 2. Compute usable lateral corridor bounds [-halfWidth + 0.60m, +halfWidth - 0.60m] per station
    const minOff = new Float32Array(n);
    const maxOff = new Float32Array(n);
    const rawUsableHalfW = new Float32Array(n);
    const sectors = course.sectors;
    const sectorCount = sectors ? sectors.length : 0;
    let sectorCursor = 0;

    for (let i = 0; i < n; i++) {
      const distKm = Math.max(0, Math.min(this.totalDistanceM, this.minDistM + i * stepM)) * 0.001;
      let roadHalfW = 3.75; // Standard tarmac half-width
      if (sectorCount > 0) {
        while (sectorCursor < sectorCount - 1 && distKm > sectors[sectorCursor].endKm) {
          sectorCursor++;
        }
        while (sectorCursor > 0 && distKm < sectors[sectorCursor].startKm) {
          sectorCursor--;
        }
        const rt = sectors[sectorCursor]?.roadType;
        if (rt === 'cobbles') roadHalfW = 2.20;
        else if (rt === 'ribinou') roadHalfW = 1.90;
        else if (rt === 'sterrato') roadHalfW = 3.55;
      }
      rawUsableHalfW[i] = Math.max(1.25, roadHalfW - CORRIDOR_EDGE_MARGIN_M);
    }
    smoothGaussian5TapInPlace(rawUsableHalfW, 3);

    const lutHalfWidthL = new Float32Array(n);
    const lutHalfWidthR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const usableW = rawUsableHalfW[i];
      const twoWay = this.twoWayBlendArr[i];
      const widthScale = usableW / 3.15;
      const minL = (-3.15 + (0.48 - -3.15) * twoWay) * widthScale;
      const maxL = usableW;
      const bMin = Math.min(minL, maxL - 0.1);
      minOff[i] = bMin;
      maxOff[i] = maxL;
      lutHalfWidthL[i] = -bMin + CORRIDOR_EDGE_MARGIN_M;
      lutHalfWidthR[i] = maxL + CORRIDOR_EDGE_MARGIN_M;
    }

    // 2B. Synchronously build World Engine v1 Two-Line Racing LUT (dShort + dFast + feathered braking envelopes)
    this.racingLineLUT = buildRacingLineLUTFromArrays(
      this.posX,
      this.posY,
      this.posZ,
      lutHalfWidthL,
      lutHalfWidthR,
      stepM,
      {
        ds: stepM,
        edgeMargin: RACING_LINE_EDGE_MARGIN_M,
        wetness: this.racingLineWetness,
      }
    );
    if (isClosedLoop || isApproachCircuit) {
      const targetIdx = isClosedLoop ? coreStart : rejoinIdx;
      const copyEnd = Math.min(coreEnd, endCoreIdx + 1);
      const lut = this.racingLineLUT;
      for (let i = endCoreIdx; i <= copyEnd; i++) {
        const src = Math.min(coreEnd, targetIdx + (i - endCoreIdx));
        if (i < lut.sampleCount && src < lut.sampleCount) {
          lut.dFast[i] = lut.dFast[src];
          lut.dShort[i] = lut.dShort[src];
          lut.kappaFast[i] = lut.kappaFast[src];
          lut.kappaShort[i] = lut.kappaShort[src];
          lut.maxSpeedFast[i] = lut.maxSpeedFast[src];
          lut.maxSpeedShort[i] = lut.maxSpeedShort[src];
        }
      }
    }

    // 3. Unify CourseSpline3D idealOffsetArr / idealCurvatureArr directly onto the world-space
    //    RacingLineLUT (eliminating the duplicate legacy curvilinear FISTA pass & straightaway centering pull).
    const lutUnified = this.racingLineLUT;
    const syncCount = Math.min(n, lutUnified.sampleCount);
    for (let i = 0; i < syncCount; i++) {
      this.idealOffsetArr[i] = Math.max(minOff[i], Math.min(maxOff[i], lutUnified.dFast[i]));
      this.idealCurvatureArr[i] = lutUnified.kappaFast[i];
    }
    if (isClosedLoop || isApproachCircuit) {
      const targetIdx = isClosedLoop ? coreStart : rejoinIdx;
      const copyEnd = Math.min(coreEnd, endCoreIdx + 1);
      for (let i = endCoreIdx; i <= copyEnd; i++) {
        const src = Math.min(coreEnd, targetIdx + (i - endCoreIdx));
        if (i < n && src < n) {
          this.idealOffsetArr[i] = this.idealOffsetArr[src];
          this.idealCurvatureArr[i] = this.idealCurvatureArr[src];
        }
      }
    }
  }

  /**
   * Detects 3-leg fork (split/merge) and 4-leg crossing intersections from classified
   * self-overlap transitions and crossing clusters so roadMeshBuilder can construct
   * seamless flared asphalt aprons, European road markings, and pass-aware race props.
   */
  private detectRoadJunctions(coreStart: number, coreEnd: number, stepM: number): void {
    const isNearTurnaround = (x: number, z: number): boolean => {
      for (let b = 0; b < this.turnaroundBulbs.length; b++) {
        const bulb = this.turnaroundBulbs[b];
        const r = bulb.radiusM + 18.0;
        const dx = x - bulb.x;
        const dz = z - bulb.z;
        if (dx * dx + dz * dz <= r * r) return true;
      }
      return false;
    };

    const hasNearbyJunction = (x: number, z: number, minDistM: number): boolean => {
      const minSq = minDistM * minDistM;
      for (let i = 0; i < this.roadJunctions.length; i++) {
        const j = this.roadJunctions[i];
        const dx = x - j.x;
        const dz = z - j.z;
        if (dx * dx + dz * dz <= minSq) return true;
      }
      return false;
    };

    const sampleOutwardLeg = (
      sampleIdx: number,
      outwardSign: 1 | -1,
      hubX: number,
      hubZ: number,
      flags: {
        isTrunk: boolean;
        activeOnPass1: boolean;
        activeOnPass2: boolean;
        exitOnPass1: boolean;
        exitOnPass2: boolean;
      }
    ): RoadJunctionLeg3D => {
      const idx = Math.max(coreStart, Math.min(coreEnd, sampleIdx));
      const mouthX = this.posX[idx];
      const mouthY = this.posY[idx];
      const mouthZ = this.posZ[idx];
      const rawTx = this.tanX[idx] * outwardSign;
      const rawTz = this.tanZ[idx] * outwardSign;
      const rawTy = this.tanY[idx] * outwardSign;
      const hLen = Math.hypot(rawTx, rawTz);
      let dirX = hLen > 1e-5 ? rawTx / hLen : 0;
      let dirZ = hLen > 1e-5 ? rawTz / hLen : -1;
      const toMouthX = mouthX - hubX;
      const toMouthZ = mouthZ - hubZ;
      const reachM = Math.max(4.0, Math.hypot(toMouthX, toMouthZ));
      if (toMouthX * dirX + toMouthZ * dirZ < 0.2 * reachM) {
        dirX = toMouthX / reachM;
        dirZ = toMouthZ / reachM;
      }
      const slopeY = hLen > 1e-5 ? Math.max(-0.22, Math.min(0.22, rawTy / hLen)) : 0;

      return {
        mouthX,
        mouthY,
        mouthZ,
        dirX,
        dirZ,
        slopeY,
        mouthDistM: this.minDistM + idx * stepM,
        reachM,
        isTrunk: flags.isTrunk,
        activeOnPass1: flags.activeOnPass1,
        activeOnPass2: flags.activeOnPass2,
        exitOnPass1: flags.exitOnPass1,
        exitOnPass2: flags.exitOnPass2,
      };
    };

    const findClosestCanonicalNear = (secIdx: number, hintCanIdx: number): { canIdx: number; sepM: number } => {
      const searchSpan = Math.max(10, Math.ceil(40.0 / stepM));
      const c0 = Math.max(coreStart, hintCanIdx - searchSpan);
      const c1 = Math.min(coreEnd, hintCanIdx + searchSpan);
      const sx = this.posX[secIdx];
      const sz = this.posZ[secIdx];
      let bestIdx = Math.max(coreStart, Math.min(coreEnd, hintCanIdx));
      let bestDSq = Infinity;
      for (let c = c0; c <= c1; c++) {
        const dx = sx - this.posX[c];
        const dz = sz - this.posZ[c];
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDSq) {
          bestDSq = dSq;
          bestIdx = c;
        }
      }
      return { canIdx: bestIdx, sepM: Math.sqrt(bestDSq) };
    };

    const buildForkBoundary = (
      sAnchor: number,
      secOutwardSign: 1 | -1,
      spanOverlapType: number
    ) => {
      const canStepSign: 1 | -1 = spanOverlapType === OVERLAP_OPPOSITE_DIR ? -1 : 1;
      const canOutwardSign: 1 | -1 = (secOutwardSign * canStepSign) as 1 | -1;
      const fCanAnchor = this.canonicalFIdxArr[sAnchor];
      if (fCanAnchor < coreStart) return;
      const cAnchor = Math.max(coreStart, Math.min(coreEnd, Math.round(fCanAnchor)));
      // Ignore the continuous lap-wrap boundary at KM 0 on closed loops (it is a straight continuation, not a fork)
      if (
        this.circuitMode === 'closed-loop' &&
        ((cAnchor <= coreStart + 4 && canOutwardSign < 0) ||
          (cAnchor >= coreEnd - 4 && canOutwardSign > 0))
      ) {
        return;
      }

      const maxSearchSteps = Math.ceil(75.0 / stepM);
      let hubSecIdx = -1;
      let hubCanIdx = cAnchor;
      let clearSecIdx = -1;
      let clearCanIdx = cAnchor;
      let maxObservedSep = 0;

      let prevCanHint = cAnchor;
      for (let k = 1; k <= maxSearchSteps; k++) {
        const secIdx = sAnchor + k * secOutwardSign;
        if (secIdx < coreStart + 2 || secIdx > coreEnd - 2) break;
        const expectedCan = prevCanHint + canOutwardSign;
        const { canIdx, sepM } = findClosestCanonicalNear(secIdx, expectedCan);
        prevCanHint = canIdx;
        if (sepM > maxObservedSep) maxObservedSep = sepM;

        if (hubSecIdx < 0 && sepM >= 1.55) {
          hubSecIdx = secIdx;
          hubCanIdx = canIdx;
        }
        if (hubSecIdx >= 0 && clearSecIdx < 0 && sepM >= 10.6) {
          clearSecIdx = secIdx;
          clearCanIdx = canIdx;
          break;
        }
      }

      if (hubSecIdx < 0 || maxObservedSep < 6.5) return;

      const hubX = this.posX[hubCanIdx] * 0.65 + this.posX[hubSecIdx] * 0.35;
      const hubY = this.posY[hubCanIdx] * 0.65 + this.posY[hubSecIdx] * 0.35;
      const hubZ = this.posZ[hubCanIdx] * 0.65 + this.posZ[hubSecIdx] * 0.35;

      if (isNearTurnaround(hubX, hubZ) || hasNearbyJunction(hubX, hubZ, 26.0)) return;

      const minBranchSteps = Math.max(4, Math.round(13.0 / stepM));
      const maxBranchSteps = Math.max(minBranchSteps + 2, Math.round(30.0 / stepM));
      const rawBranchSteps =
        clearSecIdx >= 0 ? Math.abs(clearSecIdx - hubSecIdx) + 1 : Math.round(18.0 / stepM);
      const branchSteps = Math.max(minBranchSteps, Math.min(maxBranchSteps, rawBranchSteps));

      const secMouthIdx = Math.max(
        coreStart,
        Math.min(coreEnd, hubSecIdx + secOutwardSign * branchSteps)
      );
      const canBranchFromClear =
        clearSecIdx >= 0 ? Math.abs(clearCanIdx - hubCanIdx) + 1 : branchSteps;
      const canBranchSteps = Math.max(minBranchSteps, Math.min(maxBranchSteps, canBranchFromClear));
      const canMouthIdx = Math.max(
        coreStart,
        Math.min(coreEnd, hubCanIdx + canOutwardSign * canBranchSteps)
      );

      const trunkSteps = Math.max(4, Math.round(12.5 / stepM));
      const trunkMouthIdx = Math.max(
        coreStart,
        Math.min(coreEnd, hubCanIdx - canOutwardSign * trunkSteps)
      );
      const trunkOutwardSign: 1 | -1 = (canOutwardSign * -1) as 1 | -1;

      const pass1DistM = this.minDistM + hubCanIdx * stepM;
      const pass2DistM = this.minDistM + hubSecIdx * stepM;
      const passSwitchDistM = 0.5 * (pass1DistM + pass2DistM);

      const canMouthDist = this.minDistM + canMouthIdx * stepM;
      const secMouthDist = this.minDistM + secMouthIdx * stepM;
      const trunkMouthDist = this.minDistM + trunkMouthIdx * stepM;

      const trunkExitOnPass1 = trunkMouthDist > pass1DistM;
      const trunkExitOnPass2 =
        spanOverlapType === OVERLAP_OPPOSITE_DIR ? !trunkExitOnPass1 : trunkExitOnPass1;

      const legTrunk = sampleOutwardLeg(trunkMouthIdx, trunkOutwardSign, hubX, hubZ, {
        isTrunk: true,
        activeOnPass1: true,
        activeOnPass2: true,
        exitOnPass1: trunkExitOnPass1,
        exitOnPass2: trunkExitOnPass2,
      });
      const legCanonical = sampleOutwardLeg(canMouthIdx, canOutwardSign, hubX, hubZ, {
        isTrunk: false,
        activeOnPass1: true,
        activeOnPass2: false,
        exitOnPass1: canMouthDist > pass1DistM,
        exitOnPass2: false,
      });
      const legSecondary = sampleOutwardLeg(secMouthIdx, secOutwardSign, hubX, hubZ, {
        isTrunk: false,
        activeOnPass1: false,
        activeOnPass2: true,
        exitOnPass1: false,
        exitOnPass2: secMouthDist > pass2DistM,
      });

      const branchDot = legCanonical.dirX * legSecondary.dirX + legCanonical.dirZ * legSecondary.dirZ;
      if (branchDot > 0.996) return;

      const legs = [legTrunk, legCanonical, legSecondary];
      legs.sort(
        (a, b) =>
          Math.atan2(a.mouthZ - hubZ, a.mouthX - hubX) -
          Math.atan2(b.mouthZ - hubZ, b.mouthX - hubX)
      );

      let maxReach = 14.0;
      for (let i = 0; i < legs.length; i++) {
        if (legs[i].reachM > maxReach) maxReach = legs[i].reachM;
      }

      this.roadJunctions.push({
        id: this.roadJunctions.length,
        kind: 'fork',
        x: hubX,
        y: hubY,
        z: hubZ,
        upX: this.upX[hubCanIdx],
        upY: this.upY[hubCanIdx],
        upZ: this.upZ[hubCanIdx],
        pass1DistM,
        pass2DistM,
        passSwitchDistM,
        radiusM: maxReach + 4.5,
        legs,
      });
    };

    // A. Detect 3-leg fork junctions at entry/exit boundaries of every contiguous secondary span
    let sStart = coreStart;
    while (sStart <= coreEnd) {
      if (this.isCanonicalPassArr[sStart] !== 0) {
        sStart++;
        continue;
      }
      let sEnd = sStart;
      const spanOverlapType = this.overlapTypeArr[sStart];
      while (
        sEnd + 1 <= coreEnd &&
        this.isCanonicalPassArr[sEnd + 1] === 0 &&
        this.overlapTypeArr[sEnd + 1] === spanOverlapType
      ) {
        sEnd++;
      }

      if (sStart > coreStart + 2) {
        buildForkBoundary(sStart, -1, spanOverlapType);
      }
      if (sEnd < coreEnd - 2) {
        buildForkBoundary(sEnd, 1, spanOverlapType);
      }

      sStart = sEnd + 1;
    }

    // B. Detect 4-leg crossing intersections by clustering secondary OVERLAP_CROSSING runs
    let cStart = coreStart;
    while (cStart <= coreEnd) {
      if (
        this.overlapTypeArr[cStart] !== OVERLAP_CROSSING ||
        this.canonicalSampleIdxArr[cStart] < 0 ||
        this.canonicalSampleIdxArr[cStart] >= cStart
      ) {
        cStart++;
        continue;
      }
      let cEnd = cStart;
      while (
        cEnd + 1 <= coreEnd &&
        this.overlapTypeArr[cEnd + 1] === OVERLAP_CROSSING &&
        this.canonicalSampleIdxArr[cEnd + 1] >= 0 &&
        this.canonicalSampleIdxArr[cEnd + 1] < cEnd + 1
      ) {
        cEnd++;
      }

      let bestIdx2 = Math.round(0.5 * (cStart + cEnd));
      let bestIdx1 = this.canonicalSampleIdxArr[bestIdx2];
      let bestDistSq = Infinity;
      for (let i = cStart; i <= cEnd; i++) {
        const partner = this.canonicalSampleIdxArr[i];
        if (partner < coreStart || partner > coreEnd) continue;
        const dx = this.posX[i] - this.posX[partner];
        const dz = this.posZ[i] - this.posZ[partner];
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx2 = i;
          bestIdx1 = partner;
        }
      }

      const hubX = 0.5 * (this.posX[bestIdx1] + this.posX[bestIdx2]);
      const hubY = 0.5 * (this.posY[bestIdx1] + this.posY[bestIdx2]);
      const hubZ = 0.5 * (this.posZ[bestIdx1] + this.posZ[bestIdx2]);

      if (!isNearTurnaround(hubX, hubZ) && !hasNearbyJunction(hubX, hubZ, 24.0)) {
        const crossDot = Math.abs(
          this.tanX[bestIdx1] * this.tanX[bestIdx2] + this.tanZ[bestIdx1] * this.tanZ[bestIdx2]
        );
        const reachM = crossDot > 0.45 ? 16.5 : 13.5;
        const reachSteps = Math.max(4, Math.round(reachM / stepM));

        const p1Back = Math.max(coreStart, bestIdx1 - reachSteps);
        const p1Fwd = Math.min(coreEnd, bestIdx1 + reachSteps);
        const p2Back = Math.max(coreStart, bestIdx2 - reachSteps);
        const p2Fwd = Math.min(coreEnd, bestIdx2 + reachSteps);

        const pass1DistM = this.minDistM + bestIdx1 * stepM;
        const pass2DistM = this.minDistM + bestIdx2 * stepM;

        const legs: RoadJunctionLeg3D[] = [
          sampleOutwardLeg(p1Back, -1, hubX, hubZ, {
            isTrunk: false,
            activeOnPass1: true,
            activeOnPass2: false,
            exitOnPass1: false,
            exitOnPass2: false,
          }),
          sampleOutwardLeg(p1Fwd, 1, hubX, hubZ, {
            isTrunk: false,
            activeOnPass1: true,
            activeOnPass2: false,
            exitOnPass1: true,
            exitOnPass2: false,
          }),
          sampleOutwardLeg(p2Back, -1, hubX, hubZ, {
            isTrunk: false,
            activeOnPass1: false,
            activeOnPass2: true,
            exitOnPass1: false,
            exitOnPass2: false,
          }),
          sampleOutwardLeg(p2Fwd, 1, hubX, hubZ, {
            isTrunk: false,
            activeOnPass1: false,
            activeOnPass2: true,
            exitOnPass1: false,
            exitOnPass2: true,
          }),
        ];

        legs.sort(
          (a, b) =>
            Math.atan2(a.mouthZ - hubZ, a.mouthX - hubX) -
            Math.atan2(b.mouthZ - hubZ, b.mouthX - hubX)
        );

        let maxReach = reachM;
        for (let i = 0; i < legs.length; i++) {
          if (legs[i].reachM > maxReach) maxReach = legs[i].reachM;
        }

        this.roadJunctions.push({
          id: this.roadJunctions.length,
          kind: 'crossing',
          x: hubX,
          y: hubY,
          z: hubZ,
          upX: this.upX[bestIdx1],
          upY: this.upY[bestIdx1],
          upZ: this.upZ[bestIdx1],
          pass1DistM,
          pass2DistM,
          passSwitchDistM: 0.5 * (pass1DistM + pass2DistM),
          radiusM: maxReach + 4.0,
          legs,
        });
      }

      cStart = cEnd + 1;
    }
  }

  public getSampleDistance(index: number): number {
    return this.minDistM + index * this.stepM;
  }

  public getWorldBounds(): Readonly<SplineWorldBounds> {
    return this.worldBounds;
  }

  /**
   * Exact inverse of the equirectangular projection used to build the 3D spline.
   */
  public localXZToLatLon(x: number, z: number): { lat: number; lon: number } {
    return {
      lat: this.originLat - z / METERS_PER_DEGREE_LAT,
      lon: this.originLon + x / (METERS_PER_DEGREE_LAT * this.cosMeanLat),
    };
  }

  /**
   * Iterates every road spline segment overlapping the given world-space XZ rectangle
   * using the 64m x 64m spatial hash, deduplicating segments that span multiple cells.
   */
  public forEachRoadSegmentInRect(
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
    visitor: (ax: number, az: number, bx: number, bz: number) => void
  ): void {
    const cx0 = Math.floor(minX / this.roadHashCellM);
    const cx1 = Math.floor(maxX / this.roadHashCellM);
    const cz0 = Math.floor(minZ / this.roadHashCellM);
    const cz1 = Math.floor(maxZ / this.roadHashCellM);
    const seen = new Set<number>();

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const bucket = this.roadSegmentGrid.get(packCellKey(cx, cz));
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          if (seen.has(i)) continue;
          seen.add(i);
          const ax = this.posX[i];
          const az = this.posZ[i];
          const bx = this.posX[i + 1];
          const bz = this.posZ[i + 1];
          if (
            Math.max(ax, bx) < minX ||
            Math.min(ax, bx) > maxX ||
            Math.max(az, bz) < minZ ||
            Math.min(az, bz) > maxZ
          ) {
            continue;
          }
          visitor(ax, az, bx, bz);
        }
      }
    }
  }

  /**
   * O(1) hairpin-safe lookup of the closest road segment within the 3x3 neighborhood
   * of 64m x 64m spatial hash cells around world-space (x, z), including turnaround pads.
   * Pass `out` to avoid allocating a result object inside hot paths.
   */
  public queryNearestRoad(
    x: number,
    z: number,
    out?: NearestRoadQueryResult
  ): NearestRoadQueryResult | null {
    const cx = Math.floor(x / this.roadHashCellM);
    const cz = Math.floor(z / this.roadHashCellM);

    let bestDistSq = Infinity;
    let bestSegIdx = -1;
    let bestT = 0;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = this.roadSegmentGrid.get(packCellKey(cx + dx, cz + dz));
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          const ax = this.posX[i];
          const az = this.posZ[i];
          const segDx = this.posX[i + 1] - ax;
          const segDz = this.posZ[i + 1] - az;
          const segLenSq = segDx * segDx + segDz * segDz;

          let t = 0;
          if (segLenSq > 1e-8) {
            t = ((x - ax) * segDx + (z - az) * segDz) / segLenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }

          const px = ax + segDx * t;
          const pz = az + segDz * t;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSegIdx = i;
            bestT = t;
          }
        }
      }
    }

    if (bestSegIdx < 0) return null;
    let distToCenterM = Math.sqrt(bestDistSq);
    let roadY = this.posY[bestSegIdx] * (1 - bestT) + this.posY[bestSegIdx + 1] * bestT;
    let distAlongCourseM = this.minDistM + (bestSegIdx + bestT) * this.stepM;

    // Also include turnaround bulb paved pads so center islands and pad aprons are treated as road surface
    for (let b = 0; b < this.turnaroundBulbs.length; b++) {
      const bulb = this.turnaroundBulbs[b];
      const dBulb = Math.hypot(x - bulb.x, z - bulb.z);
      const padRadius = bulb.radiusM + 4.5;
      const effectiveDist = Math.max(0, dBulb - bulb.radiusM * 0.65);
      if (dBulb <= padRadius + 40.0 && effectiveDist < distToCenterM) {
        distToCenterM = effectiveDist;
        roadY = bulb.y;
        distAlongCourseM = bulb.distM;
      }
    }

    // Also include paved intersection aprons (forks & 4-way crossings) so terrain stays smoothly seated beneath flared fillets
    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      const dJunc = Math.hypot(x - junc.x, z - junc.z);
      const effectiveDist = Math.max(0, dJunc - junc.radiusM * 0.45);
      if (dJunc <= junc.radiusM + 30.0 && effectiveDist < distToCenterM) {
        distToCenterM = effectiveDist;
        roadY = junc.y;
        distAlongCourseM = junc.pass1DistM;
      }
    }

    if (out) {
      out.distToCenterM = distToCenterM;
      out.roadY = roadY;
      out.distAlongCourseM = distAlongCourseM;
      return out;
    }

    return {
      distToCenterM,
      roadY,
      distAlongCourseM,
    };
  }

  /**
   * O(1) multi-leg road query returning the **lowest** road leg (`minimum roadY`) whose
   * centerline lies within `maxRadiusM` of world-space `(x, z)` (including turnaround pads
   * and junction aprons). Used by Tier 1 terrain carving so stacked switchback triangles
   * clamp strictly to the lowest leg and never poke up through lower asphalt.
   */
  public queryLowestCarveRoad(
    x: number,
    z: number,
    maxRadiusM: number,
    out?: NearestRoadQueryResult
  ): NearestRoadQueryResult | null {
    const cx = Math.floor(x / this.roadHashCellM);
    const cz = Math.floor(z / this.roadHashCellM);
    const maxRadiusSq = maxRadiusM * maxRadiusM;

    let found = false;
    let lowestY = Infinity;
    let lowestDistM = Infinity;
    let lowestCourseDistM = 0;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = this.roadSegmentGrid.get(packCellKey(cx + dx, cz + dz));
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          const ax = this.posX[i];
          const az = this.posZ[i];
          const segDx = this.posX[i + 1] - ax;
          const segDz = this.posZ[i + 1] - az;
          const segLenSq = segDx * segDx + segDz * segDz;

          let t = 0;
          if (segLenSq > 1e-8) {
            t = ((x - ax) * segDx + (z - az) * segDz) / segLenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }

          const px = ax + segDx * t;
          const pz = az + segDz * t;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq > maxRadiusSq) continue;

          const py = this.posY[i] * (1 - t) + this.posY[i + 1] * t;
          if (!found || py < lowestY - 0.02 || (Math.abs(py - lowestY) <= 0.02 && dSq < lowestDistM * lowestDistM)) {
            found = true;
            lowestY = py;
            lowestDistM = Math.sqrt(dSq);
            lowestCourseDistM = this.minDistM + (i + t) * this.stepM;
          }
        }
      }
    }

    for (let b = 0; b < this.turnaroundBulbs.length; b++) {
      const bulb = this.turnaroundBulbs[b];
      const dBulb = Math.hypot(x - bulb.x, z - bulb.z);
      const effectiveDist = Math.max(0, dBulb - bulb.radiusM * 0.65);
      if (effectiveDist <= maxRadiusM && (!found || bulb.y < lowestY)) {
        found = true;
        lowestY = bulb.y;
        lowestDistM = effectiveDist;
        lowestCourseDistM = bulb.distM;
      }
    }

    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      const dJunc = Math.hypot(x - junc.x, z - junc.z);
      const effectiveDist = Math.max(0, dJunc - junc.radiusM * 0.45);
      if (effectiveDist <= maxRadiusM && (!found || junc.y < lowestY)) {
        found = true;
        lowestY = junc.y;
        lowestDistM = effectiveDist;
        lowestCourseDistM = junc.pass1DistM;
      }
    }

    if (!found) return null;

    if (out) {
      out.distToCenterM = lowestDistM;
      out.roadY = lowestY;
      out.distAlongCourseM = lowestCourseDistM;
      return out;
    }

    return {
      distToCenterM: lowestDistM,
      roadY: lowestY,
      distAlongCourseM: lowestCourseDistM,
    };
  }

  /**
   * Zero-allocation per-side switchback metadata lookup at course distance `distM`.
   * `side = -1` for left of centerline, `+1` for right of centerline.
   */
  public sampleSwitchbackSideAtDistance(
    distM: number,
    side: -1 | 1,
    out: SwitchbackSideSample3D
  ): SwitchbackSideSample3D {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM))
    );
    if (side < 0) {
      out.clearanceM = this.leftNeighborClearanceArr[idx];
      out.lowerRoadY = this.leftLowerRoadYArr[idx];
      out.hasUpperRoad = this.leftHasUpperRoadArr[idx] === 1;
      out.hasRetainingWall = this.leftRetainingWallArr[idx] === 1;
    } else {
      out.clearanceM = this.rightNeighborClearanceArr[idx];
      out.lowerRoadY = this.rightLowerRoadYArr[idx];
      out.hasUpperRoad = this.rightHasUpperRoadArr[idx] === 1;
      out.hasRetainingWall = this.rightRetainingWallArr[idx] === 1;
    }
    return out;
  }

  public getSwitchbackNeighborClearanceAtDistance(distM: number, side: -1 | 1): number {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM))
    );
    return side < 0 ? this.leftNeighborClearanceArr[idx] : this.rightNeighborClearanceArr[idx];
  }

  public hasRetainingWallAtDistance(distM: number, side: -1 | 1): boolean {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM))
    );
    return side < 0 ? this.leftRetainingWallArr[idx] === 1 : this.rightRetainingWallArr[idx] === 1;
  }

  public hasSwitchbackDropZoneAtDistance(
    distM: number,
    side: -1 | 1,
    maxClearanceM = 18.0
  ): boolean {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM))
    );
    if (side < 0) {
      return (
        this.leftRetainingWallArr[idx] === 1 ||
        this.leftNeighborClearanceArr[idx] < maxClearanceM
      );
    }
    return (
      this.rightRetainingWallArr[idx] === 1 ||
      this.rightNeighborClearanceArr[idx] < maxClearanceM
    );
  }

  /**
   * Returns true if world position `(x, z)` sits inside the narrow vertical drop zone
   * between stacked switchback legs (or directly along a retaining-wall face), so trees,
   * bushes, grass, fences, and buildings never spawn floating between upper and lower roads.
   */
  public isPointInSwitchbackDropZone(
    x: number,
    z: number,
    roadHit?: NearestRoadQueryResult | null,
    maxClearanceM = 18.0
  ): boolean {
    const hit = roadHit ?? this.queryNearestRoad(x, z);
    if (!hit || hit.distToCenterM > 26.0) return false;
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, hit.distAlongCourseM));
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((clamped - this.minDistM) / this.stepM))
    );
    const lat = (x - this.posX[idx]) * this.rightX[idx] + (z - this.posZ[idx]) * this.rightZ[idx];
    const isLeft = lat < 0;
    const hasWall = isLeft ? this.leftRetainingWallArr[idx] === 1 : this.rightRetainingWallArr[idx] === 1;
    const clearance = isLeft ? this.leftNeighborClearanceArr[idx] : this.rightNeighborClearanceArr[idx];
    const hasUpper = isLeft ? this.leftHasUpperRoadArr[idx] === 1 : this.rightHasUpperRoadArr[idx] === 1;
    if (!hasWall && clearance >= maxClearanceM && !hasUpper) return false;

    // Candidate lies on the switchback-facing side of the nearest road:
    // if within the gap toward the stacked leg (or within 10m of the wall shoulder), suppress!
    const absLat = Math.abs(lat);
    const zoneOuterM = Number.isFinite(clearance)
      ? Math.max(10.0, 3.75 + clearance + 1.5)
      : 10.5;
    return absLat <= zoneOuterM;
  }

  /**
   * Fast O(1) coarse distance query against road corridor nodes (480m cells, configurable search radius in cells)
   * used for near-corridor chunk selection, far-vista depression, and synthetic terrain anchoring.
   */
  public queryCorridorDistance(
    x: number,
    z: number,
    cellRadius = 3
  ): { distToRoadM: number; roadY: number } | null {
    const cx = Math.floor(x / this.corridorHashCellM);
    const cz = Math.floor(z / this.corridorHashCellM);

    let bestDistSq = Infinity;
    let bestIdx = -1;

    for (let dx = -cellRadius; dx <= cellRadius; dx++) {
      for (let dz = -cellRadius; dz <= cellRadius; dz++) {
        const bucket = this.corridorPointGrid.get(packCellKey(cx + dx, cz + dz));
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          const rx = x - this.posX[i];
          const rz = z - this.posZ[i];
          const dSq = rx * rx + rz * rz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
          }
        }
      }
    }

    if (bestIdx < 0) return null;
    return {
      distToRoadM: Math.sqrt(bestDistSq),
      roadY: this.posY[bestIdx],
    };
  }

  /**
   * Returns an array of all unique world-space chunk coordinates `(chunkX, chunkZ)`
   * whose bounds fall within `corridorHalfWidthM` of any road point.
   */
  public collectCorridorChunks(
    chunkSizeM: number,
    corridorHalfWidthM: number
  ): Array<{ cx: number; cz: number }> {
    const chunkSet = new Set<number>();
    const result: Array<{ cx: number; cz: number }> = [];
    const stride = Math.max(1, Math.round(60 / this.stepM));
    const padChunks = Math.ceil(corridorHalfWidthM / chunkSizeM);
    const maxDistSq = (corridorHalfWidthM + chunkSizeM * 0.72) ** 2;

    for (let i = 0; i < this.sampleCount; i += stride) {
      const rx = this.posX[i];
      const rz = this.posZ[i];
      const baseCx = Math.floor(rx / chunkSizeM);
      const baseCz = Math.floor(rz / chunkSizeM);

      for (let dx = -padChunks; dx <= padChunks; dx++) {
        for (let dz = -padChunks; dz <= padChunks; dz++) {
          const cx = baseCx + dx;
          const cz = baseCz + dz;
          const key = packCellKey(cx, cz);
          if (chunkSet.has(key)) continue;

          // Exact distance from road point to chunk AABB
          const minX = cx * chunkSizeM;
          const maxX = minX + chunkSizeM;
          const minZ = cz * chunkSizeM;
          const maxZ = minZ + chunkSizeM;
          const nearX = Math.max(minX, Math.min(rx, maxX));
          const nearZ = Math.max(minZ, Math.min(rz, maxZ));
          const dSq = (rx - nearX) * (rx - nearX) + (rz - nearZ) * (rz - nearZ);
          if (dSq <= maxDistSq) {
            chunkSet.add(key);
            result.push({ cx, cz });
          }
        }
      }
    }

    // Ensure final sample is always covered
    if (this.sampleCount > 0) {
      const last = this.sampleCount - 1;
      const rx = this.posX[last];
      const rz = this.posZ[last];
      const baseCx = Math.floor(rx / chunkSizeM);
      const baseCz = Math.floor(rz / chunkSizeM);
      for (let dx = -padChunks; dx <= padChunks; dx++) {
        for (let dz = -padChunks; dz <= padChunks; dz++) {
          const cx = baseCx + dx;
          const cz = baseCz + dz;
          const key = packCellKey(cx, cz);
          if (!chunkSet.has(key)) {
            chunkSet.add(key);
            result.push({ cx, cz });
          }
        }
      }
    }

    return result;
  }

  /**
   * Maps any monotonic course distance `distM` (including `d < 0` behind KM 0 on closed loops
   * and `d > totalDistanceM` post-finish rollout on closed loops and approach-circuits)
   * onto the physical spline domain `[minDistM, maxDistM]`.
   */
  public wrapCourseDistance(distM: number): number {
    if (distM >= 0 && distM <= this.totalDistanceM) {
      return distM;
    }
    if (distM < 0) {
      if (this.hasWrappedLeadIn && this.circuitLoopLengthM > 0) {
        const m =
          ((distM % this.circuitLoopLengthM) + this.circuitLoopLengthM) %
          this.circuitLoopLengthM;
        return Math.max(this.minDistM, Math.min(this.maxDistM, this.circuitRejoinDistM + m));
      }
      return Math.max(this.minDistM, distM);
    }
    if (this.hasWrappedLeadOut && this.circuitLoopLengthM > 0) {
      const overflow = distM - this.totalDistanceM;
      const m = overflow % this.circuitLoopLengthM;
      return Math.max(this.minDistM, Math.min(this.maxDistM, this.circuitRejoinDistM + m));
    }
    return Math.min(this.maxDistM, distM);
  }

  /**
   * Maps any course distance (including multi-lap secondary passes or post-finish rollout)
   * onto its canonical Pass-1 road distance for scenery streaming and surface/grade queries.
   */
  public mapToCanonicalCircuitDistance(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    if (
      this.circuitLoopLengthM > 0 &&
      this.circuitRejoinDistM >= 0 &&
      wrapped >= this.circuitRejoinDistM + this.circuitLoopLengthM
    ) {
      const offset = (wrapped - this.circuitRejoinDistM) % this.circuitLoopLengthM;
      return this.circuitRejoinDistM + offset;
    }
    return wrapped;
  }

  private sampleSmoothXZAndTangent(
    i0: number,
    i1: number,
    t: number,
    out: CentripetalEvalResult
  ): CentripetalEvalResult {
    const maxIdx = this.sampleCount - 1;
    if (i0 === i1) {
      out.x = this.posX[i0];
      out.y = this.posY[i0];
      out.z = this.posZ[i0];
      out.dx = this.tanX[i0];
      const tY = this.tanY[i0];
      out.dy = tY / Math.sqrt(Math.max(1e-6, 1 - tY * tY));
      out.dz = this.tanZ[i0];
      return out;
    }

    const isClosedLoop = this.circuitMode === 'closed-loop' && this.circuitLoopSteps >= 4;
    const isApproachCircuit = this.circuitMode === 'approach-circuit' && this.circuitLoopSteps >= 4;

    // Exact C0+C1 wrap evaluation on the final fractional interval [endI0*stepM, totalDistanceM]
    // for closed-loop and approach-circuit routes when totalDistanceM is not a multiple of stepM.
    if (this.hasWrappedLeadOut && this.circuitLoopLengthM > 0) {
      const endFIdx = Math.min(
        this.coreEndIdx,
        Math.max(this.coreStartIdx, this.coreStartIdx + this.totalDistanceM / this.stepM)
      );
      const endI0 = Math.floor(endFIdx);
      const endFrac = endFIdx - endI0;
      if (endFrac > 1e-4 && i0 === endI0 && t <= endFrac + 1e-6) {
        const u = Math.max(0, Math.min(1, t / endFrac));
        const spanM = endFrac * this.stepM;

        const rejoinFIdx = Math.min(
          this.coreEndIdx,
          Math.max(this.coreStartIdx, this.coreStartIdx + Math.max(0, this.circuitRejoinDistM) / this.stepM)
        );
        const r0 = Math.floor(rejoinFIdx);
        const r1 = Math.min(this.coreEndIdx, r0 + 1);
        const rFrac = rejoinFIdx - r0;
        const p2x = this.posX[r0] * (1 - rFrac) + this.posX[r1] * rFrac;
        const p2y = this.posY[r0] * (1 - rFrac) + this.posY[r1] * rFrac;
        const p2z = this.posZ[r0] * (1 - rFrac) + this.posZ[r1] * rFrac;

        const nextFIdx = Math.min(this.coreEndIdx, rejoinFIdx + 1);
        const n0 = Math.floor(nextFIdx);
        const n1 = Math.min(this.coreEndIdx, n0 + 1);
        const nFrac = nextFIdx - n0;
        const p3x = this.posX[n0] * (1 - nFrac) + this.posX[n1] * nFrac;
        const p3y = this.posY[n0] * (1 - nFrac) + this.posY[n1] * nFrac;
        const p3z = this.posZ[n0] * (1 - nFrac) + this.posZ[n1] * nFrac;

        const p1x = this.posX[i0];
        const p1y = this.posY[i0];
        const p1z = this.posZ[i0];
        const iPrevEnd = i0 > this.coreStartIdx ? i0 - 1 : i0;
        const p0x = iPrevEnd === i0 ? 2 * p1x - p2x : this.posX[iPrevEnd];
        const p0y = iPrevEnd === i0 ? 2 * p1y - p2y : this.posY[iPrevEnd];
        const p0z = iPrevEnd === i0 ? 2 * p1z - p2z : this.posZ[iPrevEnd];

        // Chord-length-normalized C1 cubic Hermite for elevation Y so y(1) === rejoinY identically
        const dy1 = (p2y - p0y) / (this.stepM + spanM);
        const dy2 = (p3y - p1y) / (this.stepM + spanM);
        const m1 = dy1 * spanM;
        const m2 = dy2 * spanM;
        const u2 = u * u;
        const u3 = u2 * u;
        out.y =
          (2 * u3 - 3 * u2 + 1) * p1y +
          (u3 - 2 * u2 + u) * m1 +
          (-2 * u3 + 3 * u2) * p2y +
          (u3 - u2) * m2;
        const dyDu =
          (6 * u2 - 6 * u) * p1y +
          (3 * u2 - 4 * u + 1) * m1 +
          (-6 * u2 + 6 * u) * p2y +
          (3 * u2 - 2 * u) * m2;
        out.dy = spanM > 1e-4 ? dyDu / spanM : dy2;

        return evalCentripetalCatmullRomXZ(p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z, u, out);
      }
    }

    let iPrev = i0 > 0 ? i0 - 1 : 0;
    let iNext = i1 < maxIdx ? i1 + 1 : maxIdx;
    if (isClosedLoop) {
      if (i0 === this.coreStartIdx) {
        const endFIdx = Math.min(
          this.coreEndIdx,
          Math.max(this.coreStartIdx, this.coreStartIdx + this.totalDistanceM / this.stepM)
        );
        const endI0 = Math.floor(endFIdx);
        const endFrac = endFIdx - endI0;
        const seamPrev = endFrac > 0.25 ? endI0 : Math.max(this.coreStartIdx, endI0 - 1);
        iPrev =
          seamPrev > this.coreStartIdx
            ? seamPrev
            : Math.max(
                this.coreStartIdx,
                Math.min(this.coreEndIdx, this.coreStartIdx + this.circuitLoopSteps - 1)
              );
      }
      if (i1 >= this.endCoreSampleIdx) {
        iNext = Math.min(this.coreEndIdx, this.coreStartIdx + 1 + (i1 - this.endCoreSampleIdx));
      }
    } else if (isApproachCircuit && i1 >= this.endCoreSampleIdx) {
      iNext = Math.min(this.coreEndIdx, this.circuitRejoinSampleIdx + 1 + (i1 - this.endCoreSampleIdx));
    }

    const p1x = this.posX[i0];
    const p1z = this.posZ[i0];
    const p2x = this.posX[i1];
    const p2z = this.posZ[i1];
    const p0x = iPrev === i0 ? 2 * p1x - p2x : this.posX[iPrev];
    const p0z = iPrev === i0 ? 2 * p1z - p2z : this.posZ[iPrev];
    const p3x = iNext === i1 ? 2 * p2x - p1x : this.posX[iNext];
    const p3z = iNext === i1 ? 2 * p2z - p1z : this.posZ[iNext];

    // Evaluate smooth C1 cubic Catmull-Rom along vertical elevation Y & slope dy/ds
    const y1 = this.posY[i0];
    const y2 = this.posY[i1];
    const y0 = iPrev === i0 ? 2 * y1 - y2 : this.posY[iPrev];
    const y3 = iNext === i1 ? 2 * y2 - y1 : this.posY[iNext];
    const uc = t < 0 ? 0 : t > 1 ? 1 : t;
    const c0 = 2 * y1;
    const c1 = -y0 + y2;
    const c2 = 2 * y0 - 5 * y1 + 4 * y2 - y3;
    const c3 = -y0 + 3 * y1 - 3 * y2 + y3;
    const uc2 = uc * uc;
    out.y = 0.5 * (c0 + c1 * uc + c2 * uc2 + c3 * uc2 * uc);
    const dyDt = 0.5 * (c1 + 2 * c2 * uc + 3 * c3 * uc2);
    out.dy = dyDt / this.stepM;

    return evalCentripetalCatmullRomXZ(p0x, p0z, p1x, p1z, p2x, p2z, p3x, p3z, t, out);
  }

  /**
   * Allocation-free road frame lookup at any course distance `distM` (including lead-in/lead-out
   * and continuous modular circuit wrapping past finish or behind KM 0)
   * with lateral offset `laneOffsetM` in meters (+ = right of centerline, - = left).
   * Horizontal `(X, Z)` coordinates and tangents use C1 centripetal Catmull-Rom interpolation
   * (`alpha = 0.5`), and vertical `Y` / `tangent.y` use smooth C1 Catmull-Rom interpolation.
   */
  public sampleRoadFrame(distM: number, laneOffsetM: number, outFrame: RoadFrame3D): RoadFrame3D {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    const invT = 1 - t;
    const nearestIdx = t < 0.5 ? i0 : i1;

    const xzEval = this.sampleSmoothXZAndTangent(i0, i1, t, this.tmpEvalXZ);
    const px = xzEval.x;
    const py = xzEval.y;
    const pz = xzEval.z;

    const inSnapTransition =
      (this.isCanonicalPassArr[i0] === 0 && this.canonicalSnapWeightArr[i0] < 0.96) ||
      (this.isCanonicalPassArr[i1] === 0 && this.canonicalSnapWeightArr[i1] < 0.96);

    let htx: number;
    let htz: number;
    const dLen = Math.hypot(xzEval.dx, xzEval.dz);
    if (!inSnapTransition && dLen > 1e-6) {
      htx = xzEval.dx / dLen;
      htz = xzEval.dz / dLen;
    } else {
      const lx = this.tanX[i0] * invT + this.tanX[i1] * t;
      const lz = this.tanZ[i0] * invT + this.tanZ[i1] * t;
      const lLen = Math.hypot(lx, lz);
      if (lLen > 1e-6) {
        htx = lx / lLen;
        htz = lz / lLen;
      } else {
        htx = 0;
        htz = -1;
      }
    }

    const smoothTy = !inSnapTransition
      ? xzEval.dy / Math.sqrt(1 + xzEval.dy * xzEval.dy)
      : this.tanY[i0] * invT + this.tanY[i1] * t;
    const ty = Math.max(-0.35, Math.min(0.35, smoothTy));
    const horizScale = Math.sqrt(Math.max(1e-6, 1 - ty * ty));
    const tx = htx * horizScale;
    const tz = htz * horizScale;

    // Clean horizontal lateral vector: right = normalize(cross(tangent, WORLD_UP))
    const rx = -htz;
    const rz = htx;

    // Re-orthogonalize surface normal from horizontal right & tangent
    let ux = -rz * ty;
    let uy = rz * tx - rx * tz;
    let uz = rx * ty;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen;
    uy /= uLen;
    uz /= uLen;

    outFrame.position.x = px + rx * laneOffsetM;
    outFrame.position.y = py;
    outFrame.position.z = pz + rz * laneOffsetM;

    outFrame.tangent.x = tx;
    outFrame.tangent.y = ty;
    outFrame.tangent.z = tz;

    outFrame.right.x = rx;
    outFrame.right.y = 0;
    outFrame.right.z = rz;

    outFrame.up.x = ux;
    outFrame.up.y = uy;
    outFrame.up.z = uz;

    outFrame.grade = this.gradeArr[i0] * invT + this.gradeArr[i1] * t;
    outFrame.curvature = this.curvatureArr[i0] * invT + this.curvatureArr[i1] * t;

    outFrame.overlapType = OVERLAP_CODE_TO_TYPE[this.overlapTypeArr[nearestIdx]] ?? 'none';
    outFrame.isCanonicalPass = this.isCanonicalPassArr[nearestIdx] === 1;
    outFrame.twoWayBlend = this.twoWayBlendArr[i0] * invT + this.twoWayBlendArr[i1] * t;

    return outFrame;
  }

  /**
   * Fast arc-length lookup of the smooth 3D centerline point at course distance `s` (meters).
   */
  public getPointAtDistance(
    distM: number,
    out: THREE.Vector3 = new THREE.Vector3()
  ): THREE.Vector3 {
    this.sampleRoadFrame(distM, 0, this.tmpPointFrame);
    out.set(
      this.tmpPointFrame.position.x,
      this.tmpPointFrame.position.y,
      this.tmpPointFrame.position.z
    );
    return out;
  }

  /**
   * Fast arc-length lookup of the smooth unit 3D forward tangent at course distance `s` (meters).
   */
  public getTangentAtDistance(
    distM: number,
    out: THREE.Vector3 = new THREE.Vector3()
  ): THREE.Vector3 {
    this.sampleRoadFrame(distM, 0, this.tmpPointFrame);
    out.set(
      this.tmpPointFrame.tangent.x,
      this.tmpPointFrame.tangent.y,
      this.tmpPointFrame.tangent.z
    );
    return out;
  }

  /**
   * Allocation-free smoothed local turn curvature (rad/m; positive = right, negative = left)
   * computed across interpolated spline tangents `halfWindowM` behind and ahead of `distM`
   * (default ±6.5m, ~13m total lookahead window) so bike lean and front-wheel steer track
   * sweeping curves continuously with zero segment-boundary ticking.
   */
  public sampleSmoothedTurnCurvature(distM: number, halfWindowM = 6.5): number {
    const h = Math.max(1.0, Math.min(25.0, Number.isFinite(halfWindowM) ? halfWindowM : 6.5));
    const dBehind = this.hasWrappedLeadIn ? distM - h : Math.max(this.minDistM, distM - h);
    const dAhead = this.hasWrappedLeadOut ? distM + h : Math.min(this.maxDistM, distM + h);
    const span = dAhead - dBehind;
    if (span < 0.5) return 0;

    this.sampleRoadFrame(dBehind, 0, this.tmpCurvBehindFrame);
    this.sampleRoadFrame(dAhead, 0, this.tmpCurvAheadFrame);

    const bTx = this.tmpCurvBehindFrame.tangent.x;
    const bTz = this.tmpCurvBehindFrame.tangent.z;
    const aTx = this.tmpCurvAheadFrame.tangent.x;
    const aTz = this.tmpCurvAheadFrame.tangent.z;
    const bLen = Math.hypot(bTx, bTz);
    const aLen = Math.hypot(aTx, aTz);
    if (bLen < 1e-6 || aLen < 1e-6) return 0;

    const inTx = bTx / bLen;
    const inTz = bTz / bLen;
    const outTx = aTx / aLen;
    const outTz = aTz / aLen;
    const cross = inTx * outTz - inTz * outTx;
    const dot = inTx * outTx + inTz * outTz;
    return Math.atan2(cross, dot) / span;
  }

  /**
   * Allocation-free lookahead turn curvature combining smoothed curvature at `distM` with
   * an anticipation sample `lookaheadM` ahead (default 12.5m) so cyclists begin tucking,
   * parking the outside crank, and leaning slightly before hitting a sharp apex.
   */
  public sampleAnticipatedTurnCurvature(
    distM: number,
    lookaheadM = 12.5,
    halfWindowM = 6.5,
    out?: TurnCurvatureSample3D
  ): number {
    const la = Math.max(0, Math.min(30.0, Number.isFinite(lookaheadM) ? lookaheadM : 12.5));
    const current = this.sampleSmoothedTurnCurvature(distM, halfWindowM);
    const ahead = la > 0.25 ? this.sampleSmoothedTurnCurvature(distM + la, halfWindowM) : current;

    let combined: number;
    if (current * ahead >= 0) {
      // Same turn direction: lean early into building corners, hold smoothly through exit
      combined =
        Math.abs(ahead) > Math.abs(current)
          ? 0.42 * current + 0.58 * ahead
          : 0.78 * current + 0.22 * ahead;
    } else {
      // Inflection between opposite bends (S-curve): avoid flipping prematurely
      combined = 0.72 * current + 0.28 * ahead;
    }

    if (out) {
      out.current = current;
      out.ahead = ahead;
      out.combined = combined;
    }
    return combined;
  }

  /**
   * Generates a curvature-adaptive sequence of road cross-section stations driven by
   * the graphics preset (`high` | `medium` | `low`): keeps coarse ~12-15m spacing
   * on straightaways while subdividing bends and tight hairpins dynamically down to ~1.5-5m
   * whenever heading delta or chord deviation exceeds quality tolerances.
   */
  public buildAdaptiveStations(options: AdaptiveStationOptions = {}): AdaptiveRoadStations3D {
    const qualityTier: RoadSubdivisionQuality = options.qualityTier ?? 'high';
    const cfg = getAdaptiveSubdivisionConfig(qualityTier);
    const minD = this.minDistM;
    const maxD = this.hasWrappedLeadOut ? this.totalDistanceM : this.maxDistM;

    const rawPins: number[] = [0, this.totalDistanceM];
    if (options.pinnedDistances) {
      for (let i = 0; i < options.pinnedDistances.length; i++) {
        const pd = options.pinnedDistances[i];
        if (Number.isFinite(pd)) rawPins.push(pd);
      }
    }
    for (let i = 1; i < this.sampleCount; i++) {
      const prevCan = this.isSampleCanonical(i - 1);
      const currCan = this.isSampleCanonical(i);
      const prevOv = this.getSampleOverlapType(i - 1);
      const currOv = this.getSampleOverlapType(i);
      if (prevCan !== currCan || prevOv !== currOv) {
        rawPins.push(this.getSampleDistance(i));
      }
    }
    for (let b = 0; b < this.turnaroundBulbs.length; b++) {
      const bd = this.turnaroundBulbs[b].distM;
      rawPins.push(bd - 28, bd, bd + 28);
    }
    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      rawPins.push(junc.pass1DistM, junc.pass2DistM);
      for (let l = 0; l < junc.legs.length; l++) {
        rawPins.push(junc.legs[l].mouthDistM);
      }
    }
    rawPins.sort((a, b) => a - b);

    const anchors: number[] = [minD];
    let pinCursor = 0;
    while (pinCursor < rawPins.length && rawPins[pinCursor] <= minD + 0.2) {
      pinCursor++;
    }

    let cursorD = minD;
    while (cursorD < maxD - 0.15) {
      let nextD = Math.min(maxD, cursorD + cfg.maxStepM);
      if (pinCursor < rawPins.length && rawPins[pinCursor] <= nextD + 0.25) {
        const p = rawPins[pinCursor++];
        if (p < maxD - 0.15) {
          nextD = p;
        }
      }
      if (maxD - nextD < 0.2) {
        nextD = maxD;
      }
      if (nextD > anchors[anchors.length - 1] + 0.15) {
        anchors.push(nextD);
      }
      cursorD = nextD;
    }
    if (anchors.length < 2) {
      anchors.push(maxD);
    } else {
      anchors[anchors.length - 1] = maxD;
    }

    const fA = createRoadFrame3D();
    const fB = createRoadFrame3D();
    const fM = createRoadFrame3D();
    const distList: number[] = [anchors[0]];
    const stackD0: number[] = [];
    const stackD1: number[] = [];
    const stackDepth: number[] = [];

    const horizAngleDelta = (a: RoadFrame3D, b: RoadFrame3D): number => {
      const la = Math.hypot(a.tangent.x, a.tangent.z) || 1;
      const lb = Math.hypot(b.tangent.x, b.tangent.z) || 1;
      const dot = (a.tangent.x * b.tangent.x + a.tangent.z * b.tangent.z) / (la * lb);
      const clamped = dot < -1 ? -1 : dot > 1 ? 1 : dot;
      return Math.acos(clamped);
    };

    const isNearTurnaroundBulb = (distM: number): boolean => {
      for (let b = 0; b < this.turnaroundBulbs.length; b++) {
        if (Math.abs(distM - this.turnaroundBulbs[b].distM) <= 32.0) {
          return true;
        }
      }
      return false;
    };

    for (let a = 0; a < anchors.length - 1; a++) {
      stackD0.push(anchors[a]);
      stackD1.push(anchors[a + 1]);
      stackDepth.push(0);

      while (stackD0.length > 0) {
        const d0 = stackD0.pop()!;
        const d1 = stackD1.pop()!;
        const depth = stackDepth.pop()!;
        const span = d1 - d0;

        let shouldSplit = false;
        const dMid = 0.5 * (d0 + d1);
        if (depth < 6 && span * 0.5 >= cfg.minStepM * 0.72) {
          this.sampleRoadFrame(d0, 0, fA);
          this.sampleRoadFrame(d1, 0, fB);
          this.sampleRoadFrame(dMid, 0, fM);

          const ang01 = horizAngleDelta(fA, fB);
          const ang0M = horizAngleDelta(fA, fM);
          const angM1 = horizAngleDelta(fM, fB);
          const maxAng = Math.max(ang01, ang0M, angM1);

          const chordMidX = 0.5 * (fA.position.x + fB.position.x);
          const chordMidY = 0.5 * (fA.position.y + fB.position.y);
          const chordMidZ = 0.5 * (fA.position.z + fB.position.z);
          const chordErrXZ = Math.hypot(fM.position.x - chordMidX, fM.position.z - chordMidZ);
          const chordErrY = Math.abs(fM.position.y - chordMidY);

          const inSharpFeature =
            this.isNearCrossingAtDistance(dMid, 16.0) || isNearTurnaroundBulb(dMid);
          const featureRefine = inSharpFeature && span > Math.max(cfg.minStepM * 1.4, 3.0);
          const maxVertChordErrM =
            qualityTier === 'low' ? 0.016 : qualityTier === 'medium' ? 0.012 : 0.009;

          if (
            maxAng > cfg.maxHeadingDeltaRad ||
            chordErrXZ > cfg.maxChordErrorM ||
            chordErrY > maxVertChordErrM ||
            featureRefine
          ) {
            shouldSplit = true;
          }
        }

        if (shouldSplit) {
          stackD0.push(dMid);
          stackD1.push(d1);
          stackDepth.push(depth + 1);
          stackD0.push(d0);
          stackD1.push(dMid);
          stackDepth.push(depth + 1);
        } else {
          if (d1 > distList[distList.length - 1] + 1e-4) {
            distList.push(d1);
          }
        }
      }
    }

    const count = distList.length;
    const distM = Float64Array.from(distList);
    const arcLengthM = new Float64Array(count);
    const posX = new Float64Array(count);
    const posY = new Float64Array(count);
    const posZ = new Float64Array(count);
    const tanX = new Float32Array(count);
    const tanY = new Float32Array(count);
    const tanZ = new Float32Array(count);
    const rightX = new Float32Array(count);
    const rightZ = new Float32Array(count);
    const upX = new Float32Array(count);
    const upY = new Float32Array(count);
    const upZ = new Float32Array(count);
    const localCurvature = new Float32Array(count);
    const innerTurnRadiusM = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      this.sampleRoadFrame(distM[i], 0, fM);
      posX[i] = fM.position.x;
      posY[i] = fM.position.y;
      posZ[i] = fM.position.z;
      tanX[i] = fM.tangent.x;
      tanY[i] = fM.tangent.y;
      tanZ[i] = fM.tangent.z;
      rightX[i] = fM.right.x;
      rightZ[i] = fM.right.z;
      upX[i] = fM.up.x;
      upY[i] = fM.up.y;
      upZ[i] = fM.up.z;

      if (i > 0) {
        arcLengthM[i] =
          arcLengthM[i - 1] +
          Math.hypot(posX[i] - posX[i - 1], posY[i] - posY[i - 1], posZ[i] - posZ[i - 1]);
      }
    }

    // Anchor arc length s = 0 cleanly at distM = 0 so road/dash UVs start evenly at KM 0
    if (distM[0] < 0 && distM[count - 1] >= 0) {
      let arcAtZero = 0;
      for (let i = 0; i < count - 1; i++) {
        if (distM[i] <= 0 && distM[i + 1] >= 0) {
          const span = distM[i + 1] - distM[i];
          const alpha = span > 1e-6 ? -distM[i] / span : 0;
          arcAtZero = arcLengthM[i] + (arcLengthM[i + 1] - arcLengthM[i]) * alpha;
          break;
        }
      }
      if (Math.abs(arcAtZero) > 1e-6) {
        for (let i = 0; i < count; i++) {
          arcLengthM[i] -= arcAtZero;
        }
      }
    }

    // Compute per-segment horizontal curvature (+ = right, - = left) and assign each station
    // the tighter incident segment curvature so BOTH endpoints of a bend stay inside turnRadius - 0.55.
    const segCount = Math.max(1, count - 1);
    const segCurv = new Float64Array(segCount);
    for (let s = 0; s < count - 1; s++) {
      const dsXZ = Math.max(
        0.25,
        Math.hypot(posX[s + 1] - posX[s], posZ[s + 1] - posZ[s])
      );
      const hax = tanX[s];
      const haz = tanZ[s];
      const hbx = tanX[s + 1];
      const hbz = tanZ[s + 1];
      const la = Math.hypot(hax, haz) || 1;
      const lb = Math.hypot(hbx, hbz) || 1;
      const nax = hax / la;
      const naz = haz / la;
      const nbx = hbx / lb;
      const nbz = hbz / lb;
      const cross = nax * nbz - naz * nbx;
      const dot = nax * nbx + naz * nbz;
      segCurv[s] = Math.atan2(cross, dot) / dsXZ;
    }

    for (let i = 0; i < count; i++) {
      const kPrev = i > 0 ? segCurv[i - 1] : segCurv[0];
      const kNext = i < count - 1 ? segCurv[i] : segCurv[segCount - 1];
      const k = Math.abs(kPrev) >= Math.abs(kNext) ? kPrev : kNext;
      localCurvature[i] = k;
      const absK = Math.abs(k);
      innerTurnRadiusM[i] = absK > 1e-4 ? 1.0 / absK : Infinity;
    }

    return {
      count,
      qualityTier,
      distM,
      arcLengthM,
      posX,
      posY,
      posZ,
      tanX,
      tanY,
      tanZ,
      rightX,
      rightZ,
      upX,
      upY,
      upZ,
      localCurvature,
      innerTurnRadiusM,
    };
  }

  /**
   * Fast O(1) scalar two-way lane split blend (`0.0` normal road -> `1.0` inside opposite-dir spans).
   */
  public sampleTwoWayBlend(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.twoWayBlendArr[i0] * (1 - t) + this.twoWayBlendArr[i1] * t;
  }

  public getSampleOverlapType(sampleIdx: number): RoadOverlapType3D {
    const clamped = Math.max(0, Math.min(this.sampleCount - 1, sampleIdx));
    return OVERLAP_CODE_TO_TYPE[this.overlapTypeArr[clamped]] ?? 'none';
  }

  public getOverlapTypeAtDistance(distM: number): RoadOverlapType3D {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.round((wrapped - this.minDistM) / this.stepM);
    return this.getSampleOverlapType(idx);
  }

  public isSampleCanonical(sampleIdx: number): boolean {
    const clamped = Math.max(0, Math.min(this.sampleCount - 1, sampleIdx));
    return this.isCanonicalPassArr[clamped] === 1;
  }

  public isCanonicalAtDistance(distM: number): boolean {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.round((wrapped - this.minDistM) / this.stepM);
    return this.isSampleCanonical(idx);
  }

  /**
   * Returns true when `distM` lies inside a secondary `'same-dir'` or `'opposite-dir'`
   * span that has completed its entry merge ramp (`canonicalSnapWeight >= 0.96`) so its
   * duplicate tarmac/verge triangles can be safely omitted.
   */
  public isFullySnappedSecondaryAtDistance(distM: number): boolean {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM))
    );
    return this.isCanonicalPassArr[idx] === 0 && this.canonicalSnapWeightArr[idx] >= 0.96;
  }

  public getCrossingSecondaryLiftAtDistance(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.crossingSecondaryLiftArr[i0] * (1 - t) + this.crossingSecondaryLiftArr[i1] * t;
  }

  public isNearCrossingAtDistance(distM: number, radiusM = 12.0): boolean {
    const wrapped = this.wrapCourseDistance(distM);
    const idx = Math.max(0, Math.min(this.sampleCount - 1, Math.round((wrapped - this.minDistM) / this.stepM)));
    return this.distToNearestCrossingArr[idx] <= radiusM;
  }

  /**
   * Returns true if world position `(x, z)` falls within `clearanceM` of any `'crossing'` junction,
   * any detected fork/4-way intersection apron, or inside any turnaround bulb pad.
   */
  public isNearCrossingOrTurnaroundBulb(x: number, z: number, clearanceM = 14.0): boolean {
    const clearSq = clearanceM * clearanceM;
    for (let i = 0; i < this.crossingWorldPoints.length; i++) {
      const pt = this.crossingWorldPoints[i];
      const dx = x - pt.x;
      const dz = z - pt.z;
      if (dx * dx + dz * dz <= clearSq) return true;
    }
    for (let b = 0; b < this.turnaroundBulbs.length; b++) {
      const bulb = this.turnaroundBulbs[b];
      const padClearance = Math.max(clearanceM, bulb.radiusM + 6.5);
      const dx = x - bulb.x;
      const dz = z - bulb.z;
      if (dx * dx + dz * dz <= padClearance * padClearance) return true;
    }
    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      const jClear = Math.max(clearanceM, junc.radiusM + 3.0);
      const dx = x - junc.x;
      const dz = z - junc.z;
      if (dx * dx + dz * dz <= jClear * jClear) return true;
    }
    return false;
  }

  /**
   * Returns true if course distance `distM` lies within any detected fork or 4-way intersection span.
   */
  public isNearJunctionAtDistance(distM: number, padM = 3.0): boolean {
    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      const r = junc.radiusM + padM;
      if (Math.abs(distM - junc.pass1DistM) <= r || Math.abs(distM - junc.pass2DistM) <= r) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true if world position `(x, z)` lies inside any detected junction's paved apron footprint.
   */
  public isPointInJunctionFootprint(x: number, z: number, padM = 0): boolean {
    for (let j = 0; j < this.roadJunctions.length; j++) {
      const junc = this.roadJunctions[j];
      const r = junc.radiusM + padM;
      const dx = x - junc.x;
      const dz = z - junc.z;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  /**
   * Fast O(1) scalar signed curvature lookup without full frame vector normalization.
   */
  public sampleCurvature(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.curvatureArr[i0] * (1 - t) + this.curvatureArr[i1] * t;
  }

  /**
   * Fast O(1) precomputed local signed centerline curvature κ_road(s) (rad/m; + = right, - = left).
   */
  public sampleRoadCurvature(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.roadCurvatureArr[i0] * (1 - t) + this.roadCurvatureArr[i1] * t;
  }

  /**
   * Fast O(1) precomputed signed curvature along the optimal minimum-curvature racing line κ_ideal(s).
   */
  public sampleIdealCurvature(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.idealCurvatureArr[i0] * (1 - t) + this.idealCurvatureArr[i1] * t;
  }

  /**
   * Fast O(1) precomputed ideal lateral racing-line offset from road centerline (meters; + = right, - = left).
   */
  public sampleIdealLateralOffset(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.idealOffsetArr[i0] * (1 - t) + this.idealOffsetArr[i1] * t;
  }

  /**
   * Allocation-free single-lookup query of all three precomputed racing-line station values.
   */
  public sampleRacingLineData(distM: number, out: RacingLineSample3D): RacingLineSample3D {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    const invT = 1 - t;
    out.roadCurvature = this.roadCurvatureArr[i0] * invT + this.roadCurvatureArr[i1] * t;
    out.idealCurvature = this.idealCurvatureArr[i0] * invT + this.idealCurvatureArr[i1] * t;
    out.idealOffset = this.idealOffsetArr[i0] * invT + this.idealOffsetArr[i1] * t;
    return out;
  }

  /**
   * Returns the synchronously precomputed World Engine v1 Two-Line Racing LUT.
   */
  public getRacingLineLUT(): RacingLineLUT {
    return this.racingLineLUT;
  }

  /**
   * Updates weather wetness [0..1] on the precomputed RacingLineLUT synchronously when
   * wetness changes materially (e.g., transitioning between dry and rain weather).
   */
  public setRacingLineWetness(wetness: number): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(wetness) ? wetness : 0));
    if (Math.abs(clamped - this.racingLineWetness) < 0.05) return;
    this.racingLineWetness = clamped;
    const prevLut = this.racingLineLUT;
    this.racingLineLUT = buildRacingLineLUTFromArrays(
      this.posX,
      this.posY,
      this.posZ,
      prevLut.halfWidthL,
      prevLut.halfWidthR,
      this.stepM,
      {
        ds: this.stepM,
        edgeMargin: RACING_LINE_EDGE_MARGIN_M,
        wetness: clamped,
      }
    );
    const isClosedLoop = this.circuitMode === 'closed-loop' && this.circuitLoopLengthM > 0;
    const isApproachCircuit =
      this.circuitMode === 'approach-circuit' && this.circuitLoopLengthM > 0;
    const lut = this.racingLineLUT;
    const syncN = Math.min(this.sampleCount, lut.sampleCount);
    for (let i = 0; i < syncN; i++) {
      this.idealOffsetArr[i] = lut.dFast[i];
      this.idealCurvatureArr[i] = lut.kappaFast[i];
    }
    if (isClosedLoop || isApproachCircuit) {
      const targetIdx = isClosedLoop ? this.coreStartIdx : this.circuitRejoinSampleIdx;
      const copyEnd = Math.min(this.coreEndIdx, this.endCoreSampleIdx + 1);
      for (let i = this.endCoreSampleIdx; i <= copyEnd; i++) {
        const src = Math.min(this.coreEndIdx, targetIdx + (i - this.endCoreSampleIdx));
        if (i < lut.sampleCount && src < lut.sampleCount) {
          lut.dFast[i] = lut.dFast[src];
          lut.dShort[i] = lut.dShort[src];
          lut.kappaFast[i] = lut.kappaFast[src];
          lut.kappaShort[i] = lut.kappaShort[src];
          lut.maxSpeedFast[i] = lut.maxSpeedFast[src];
          lut.maxSpeedShort[i] = lut.maxSpeedShort[src];
          this.idealOffsetArr[i] = this.idealOffsetArr[src];
          this.idealCurvatureArr[i] = this.idealCurvatureArr[src];
        }
      }
    }
  }

  /**
   * Zero-allocation three-horizon racing-line guidance query at course distance `distM`.
   * Wraps circuit distances and translates `minDistM` lead-in offset automatically.
   */
  public sampleRacingLineGuidance(
    distM: number,
    speedMs: number,
    riderDescendSkill: number,
    out: RacingLineGuidance,
    pedalStrikeAngleRad: number = DEFAULT_RACING_LINE_CONFIG.pedalStrikeAngleRad
  ): RacingLineGuidance {
    const wrapped = this.wrapCourseDistance(distM);
    const s = wrapped - this.minDistM;
    return sampleRacingLineGuidanceLUT(
      this.racingLineLUT,
      s,
      speedMs,
      riderDescendSkill,
      out,
      pedalStrikeAngleRad
    );
  }

  /**
   * Zero-allocation O(1) lookup of the speed-blended lateral offset `(1 - lambda) * dShort + lambda * dFast`
   * at exact course station `distM`.
   */
  public sampleBlendedRacingOffset(distM: number, blendLambda: number): number {
    const lut = this.racingLineLUT;
    const maxIdx = lut.sampleCount - 1;
    if (maxIdx <= 0) return 0;
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / lut.ds;
    const i0 = fIdx <= 0 ? 0 : fIdx >= maxIdx ? maxIdx : Math.floor(fIdx);
    const i1 = i0 < maxIdx ? i0 + 1 : maxIdx;
    const t = fIdx <= 0 ? 0 : fIdx >= maxIdx ? 0 : fIdx - i0;
    const invT = 1 - t;
    const dShort = lut.dShort[i0] * invT + lut.dShort[i1] * t;
    const dFast = lut.dFast[i0] * invT + lut.dFast[i1] * t;
    const lam = blendLambda < 0 ? 0 : blendLambda > 1 ? 1 : blendLambda;
    return dShort * (1 - lam) + dFast * lam;
  }

  /**
   * Zero-allocation O(1) lookup of the speed-blended world-space path curvature
   * `(1 - lambda) * kappaShort + lambda * kappaFast` at exact course station `distM`.
   */
  public sampleBlendedRacingCurvature(distM: number, blendLambda: number): number {
    const lut = this.racingLineLUT;
    const maxIdx = lut.sampleCount - 1;
    if (maxIdx <= 0) return 0;
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / lut.ds;
    const i0 = fIdx <= 0 ? 0 : fIdx >= maxIdx ? maxIdx : Math.floor(fIdx);
    const i1 = i0 < maxIdx ? i0 + 1 : maxIdx;
    const t = fIdx <= 0 ? 0 : fIdx >= maxIdx ? 0 : fIdx - i0;
    const invT = 1 - t;
    const kShort = lut.kappaShort[i0] * invT + lut.kappaShort[i1] * t;
    const kFast = lut.kappaFast[i0] * invT + lut.kappaFast[i1] * t;
    const lam = blendLambda < 0 ? 0 : blendLambda > 1 ? 1 : blendLambda;
    return kShort * (1 - lam) + kFast * lam;
  }

  /**
   * Fast O(1) scalar road grade lookup without full frame vector normalization.
   */
  public sampleGrade(distM: number): number {
    const wrapped = this.wrapCourseDistance(distM);
    const fIdx = (wrapped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.gradeArr[i0] * (1 - t) + this.gradeArr[i1] * t;
  }

  /**
   * Returns the minimum spline Y (relative elevation) across [startDistM, endDistM]
   * so the base ground plane can track beneath steep descents without clipping the road.
   */
  public getMinYInRange(startDistM: number, endDistM: number): number {
    if (this.hasWrappedLeadIn || this.hasWrappedLeadOut) {
      const span = Math.max(this.stepM, endDistM - startDistM);
      const steps = Math.min(2000, Math.max(1, Math.ceil(span / this.stepM)));
      let minY = Infinity;
      for (let i = 0; i <= steps; i++) {
        const d = this.wrapCourseDistance(startDistM + (span * i) / steps);
        const idx = Math.max(0, Math.min(this.sampleCount - 1, Math.round((d - this.minDistM) / this.stepM)));
        const y = this.posY[idx];
        if (y < minY) minY = y;
      }
      return Number.isFinite(minY) ? minY : 0;
    }
    const s0 = Math.max(0, Math.floor((startDistM - this.minDistM) / this.stepM));
    const s1 = Math.min(this.sampleCount - 1, Math.ceil((endDistM - this.minDistM) / this.stepM));
    let minY = Infinity;
    for (let i = s0; i <= s1; i++) {
      const y = this.posY[i];
      if (y < minY) minY = y;
    }
    return Number.isFinite(minY) ? minY : 0;
  }
}
