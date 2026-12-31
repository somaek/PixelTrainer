/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * World Engine v1 Two-Line Racing Solver & Three-Horizon Lookahead Guidance
 *
 * Precomputes two speed-extreme racing lines synchronously at course load (< 20 ms):
 *  - `dShort`: Shortest-path inside-hugging line (climbing / low lateral load)
 *              with steep-hairpin (>10% grade) inner-curb relief.
 *  - `dFast`:  Minimum-curvature outside-inside-outside line (descending / fast corners),
 *              naturally S-curve linked via multi-scale 4th-order biharmonic FISTA + subtle
 *              downhill late-apex shift.
 *
 * Also precomputes backward traction-circle feathered braking envelopes (`maxSpeedShort`,
 * `maxSpeedFast`) and provides a zero-allocation per-rider query (`sampleRacingLineGuidance`)
 * using three speed-scaled horizons (`L_steer`, `L_brake`, `L_link`).
 *
 * Coordinate Convention (Three.js Y-up right-handed XZ ground plane):
 *  - Forward tangent: (tanX, tanZ)
 *  - Right vector:    rightX = -tanZ, rightZ = tanX
 *  - Signed offset:   +d = right of centerline, -d = left of centerline
 *  - Signed curvature: kappa > 0 = Right turn, kappa < 0 = Left turn
 */

export interface RawCoursePoint {
  x: number;
  y: number;
  z: number;
  halfWidthL?: number; // Default 3.5 m
  halfWidthR?: number; // Default 3.5 m
}

export interface RacingLineConfig {
  ds: number;                  // Uniform arc-length step (m), default 2.0
  edgeMargin: number;          // Safety margin from tarmac edge/barriers (m), default 0.55
  dryMu: number;               // Base dry tire grip coefficient, default 0.90
  wetness: number;             // 0..1 weather wetness factor, default 0.0
  maxBrakeAccel: number;       // Upright max deceleration (m/s^2), default 5.2
  maxSpeedCap: number;         // Terminal speed cap (m/s), default 30.0 (~108 km/h)
  pedalStrikeAngleRad: number; // Lean threshold to lock pedaling & drop outside foot (~26 deg)
}

export interface RacingLineLUT {
  readonly sampleCount: number;
  readonly ds: number;
  readonly totalLength: number;
  readonly aLatMax: number;

  // Centerline & horizontal right axis
  posX: Float32Array;
  posY: Float32Array;
  posZ: Float32Array;
  rightX: Float32Array;
  rightZ: Float32Array;

  // Smoothed road geometry
  curvature: Float32Array;     // Signed centerline kappa (1/m), +right / -left
  grade: Float32Array;         // sin(theta) longitudinal slope
  halfWidthL: Float32Array;
  halfWidthR: Float32Array;

  // Precomputed extreme racing lines
  dFast: Float32Array;         // Minimum-curvature line (outside-inside-outside, S-curve linked)
  dShort: Float32Array;        // Shortest-path line (inside-hugging for climbs / low lateral load)
  kappaFast: Float32Array;     // Effective curvature along dFast
  kappaShort: Float32Array;    // Effective curvature along dShort

  // Backward feathered braking envelopes (m/s)
  maxSpeedFast: Float32Array;
  maxSpeedShort: Float32Array;
}

/** Mutable output struct reused per rider each tick (0 allocations). */
export interface RacingLineGuidance {
  targetOffset: number;        // Speed-blended lateral target d*(s + L_steer) in meters
  maxCornerSpeed: number;      // Feathered braking target speed (m/s) across L_brake
  blendLambda: number;         // 0 = pure shortest-path, 1 = pure minimum-curvature
  cornerCompression: number;   // 0..1 pack-narrowing / apex-clamping factor
  targetLeanRad: number;       // Signed bike lean angle (+right, -left) for pelotonRenderer3d
  outsideFootDown: boolean;    // True when |lean| exceeds pedalStrikeAngleRad
  turnDirection: number;       // +1 right turn (left foot down), -1 left turn (right foot down), 0 straight
  isSCurveLinked: boolean;     // True when an opposite-sign bend sits inside L_link
  steerLookaheadM: number;
  brakeLookaheadM: number;
  linkLookaheadM: number;
}

const GRAVITY = 9.81;
const DEFAULT_HALF_WIDTH_M = 3.5;

export const DEFAULT_RACING_LINE_CONFIG: RacingLineConfig = {
  ds: 2.0,
  edgeMargin: 0.55,
  dryMu: 0.90,
  wetness: 0.0,
  maxBrakeAccel: 5.2,
  maxSpeedCap: 30.0,
  pedalStrikeAngleRad: 0.454, // ~26 degrees
};

export function createGuidanceScratch(): RacingLineGuidance {
  return {
    targetOffset: 0,
    maxCornerSpeed: 30,
    blendLambda: 0,
    cornerCompression: 0,
    targetLeanRad: 0,
    outsideFootDown: false,
    turnDirection: 0,
    isSCurveLinked: false,
    steerLookaheadM: 10,
    brakeLookaheadM: 20,
    linkLookaheadM: 35,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function gaussianSmooth5Range(
  arr: Float32Array,
  start: number,
  end: number,
  scratch: Float32Array
): void {
  const n = arr.length;
  if (n < 5) return;
  const s0 = start > 2 ? start : 2;
  const s1 = end < n - 3 ? end : n - 3;
  if (s0 > s1) return;
  for (let i = s0; i <= s1; i++) {
    scratch[i - s0] =
      0.06 * arr[i - 2] +
      0.24 * arr[i - 1] +
      0.40 * arr[i] +
      0.24 * arr[i + 1] +
      0.06 * arr[i + 2];
  }
  for (let i = s0; i <= s1; i++) {
    arr[i] = scratch[i - s0];
  }
}

/**
 * Computes signed curvature along an offset curve inside a single span `[spanStart .. spanEnd]`
 * using tiny L1-cache-resident Float64 local buffers (`qx`, `qz`).
 * Sign convention: +kappa = Right turn, -kappa = Left turn (Three.js Y-up XZ).
 */
function computeSpanOffsetCurvature64(
  posX64: Float64Array,
  posZ64: Float64Array,
  rightX: Float32Array,
  rightZ: Float32Array,
  offset: Float32Array,
  outKappa: Float32Array,
  spanStart: number,
  spanEnd: number,
  qx: Float64Array,
  qz: Float64Array
): void {
  const n = posX64.length;
  const qStart = spanStart > 0 ? spanStart - 1 : 0;
  const qEnd = spanEnd < n - 1 ? spanEnd + 1 : n - 1;
  for (let i = qStart; i <= qEnd; i++) {
    const off = offset[i];
    const li = i - qStart;
    qx[li] = posX64[i] + off * rightX[i];
    qz[li] = posZ64[i] + off * rightZ[i];
  }
  const loopStart = spanStart > 1 ? spanStart : 1;
  const loopEnd = spanEnd < n - 2 ? spanEnd : n - 2;
  for (let i = loopStart; i <= loopEnd; i++) {
    const li = i - qStart;
    const dx1 = qx[li] - qx[li - 1];
    const dz1 = qz[li] - qz[li - 1];
    const dx2 = qx[li + 1] - qx[li];
    const dz2 = qz[li + 1] - qz[li];
    const len1Sq = dx1 * dx1 + dz1 * dz1;
    const len2Sq = dx2 * dx2 + dz2 * dz2;
    if (len1Sq < 1e-6 || len2Sq < 1e-6) {
      outKappa[i] = 0;
      continue;
    }
    const cross = dx1 * dz2 - dz1 * dx2;
    const dot = dx1 * dx2 + dz1 * dz2;
    if (cross === 0 && dot >= 0) {
      outKappa[i] = 0;
      continue;
    }
    const avgLen = 0.5 * (Math.sqrt(len1Sq) + Math.sqrt(len2Sq));
    outKappa[i] = Math.atan2(cross, dot) / avgLen;
  }
}

/**
 * Span-accelerated backward traction-circle feathered braking envelope.
 * Straightaways stay at `maxSpeedCap` with zero wasted sqrt calls; backward waves
 * propagate out of every curved span until `vPrev >= maxSpeedCap`.
 */
function computeFeatheredBrakingEnvelope(
  kappa: Float32Array,
  grade: Float32Array,
  spans: Int32Array,
  ds: number,
  aLatMax: number,
  maxBrakeAccel: number,
  maxSpeedCap: number,
  outMaxSpeed: Float32Array
): void {
  const n = kappa.length;
  if (n === 0) return;
  outMaxSpeed.fill(maxSpeedCap);
  if (spans.length === 0) return;

  const invALatMax = 1.0 / Math.max(aLatMax, 1e-3);
  const twoDs = 2.0 * ds;
  const maxSpeedCapSq = maxSpeedCap * maxSpeedCap;

  // 1. Local friction limit inside active curved spans
  for (let sp = 0; sp < spans.length; sp += 2) {
    const s0 = spans[sp] > 0 ? spans[sp] : 0;
    const s1 = spans[sp + 1] < n - 1 ? spans[sp + 1] : n - 1;
    for (let i = s0; i <= s1; i++) {
      const k = kappa[i];
      const ak = k < 0 ? -k : k;
      if (ak > 1e-4) {
        const vGripSq = aLatMax / ak;
        if (vGripSq < maxSpeedCapSq) {
          outMaxSpeed[i] = Math.sqrt(vGripSq);
        }
      }
    }
  }

  // 2. Backward traction-circle braking waves from each active span (right-to-left)
  for (let sp = spans.length - 2; sp >= 0; sp -= 2) {
    const s0 = spans[sp];
    const s1 = spans[sp + 1] < n - 2 ? spans[sp + 1] : n - 2;
    for (let i = s1; i >= 0; i--) {
      const vNext = outMaxSpeed[i + 1];
      if (vNext >= maxSpeedCap) {
        if (i < s0) break;
        continue;
      }
      const k = kappa[i];
      const ak = k < 0 ? -k : k;
      const latLoad = vNext * vNext * ak * invALatMax;
      const latRatio = latLoad > 1.0 ? 1.0 : latLoad < 0.0 ? 0.0 : latLoad;
      const brakeFactor = 1.0 - latRatio > 0.25 ? 1.0 - latRatio : 0.25;
      let aBrakeEff = maxBrakeAccel * brakeFactor + GRAVITY * grade[i];
      if (aBrakeEff < 1.2) aBrakeEff = 1.2;
      const vPrevSq = vNext * vNext + twoDs * aBrakeEff;
      if (vPrevSq >= maxSpeedCapSq) {
        if (i < s0) break;
        continue;
      }
      const vPrev = Math.sqrt(vPrevSq);
      if (vPrev < outMaxSpeed[i]) {
        outMaxSpeed[i] = vPrev;
      } else if (i < s0) {
        break;
      }
    }
  }
}

/**
 * Core synchronous racing-line solver operating on Float64 uniform-ds resampled coordinates.
 * Uses fused single-pass geometry extraction + L1-cache span-local buffers so even a 180 km
 * stage (90,000 samples @ 2m) precomputes synchronously in < 20 ms.
 */
function solveRacingLineLUTCore(
  posX64: Float64Array,
  posY64: Float64Array,
  posZ64: Float64Array,
  halfWidthL: Float32Array,
  halfWidthR: Float32Array,
  ds: number,
  totalLength: number,
  cfg: RacingLineConfig
): RacingLineLUT {
  const n = posX64.length;
  const posX = new Float32Array(n);
  const posY = new Float32Array(n);
  const posZ = new Float32Array(n);
  const rightX = new Float32Array(n);
  const rightZ = new Float32Array(n);
  const curvature = new Float32Array(n);
  const grade = new Float32Array(n);
  const dShort = new Float32Array(n);
  const dFast = new Float32Array(n);
  const kappaShort = new Float32Array(n);
  const kappaFast = new Float32Array(n);
  const maxSpeedShort = new Float32Array(n);
  const maxSpeedFast = new Float32Array(n);

  const wetness = clamp(cfg.wetness, 0, 1);
  const effectiveMu = cfg.dryMu * (1.0 - 0.35 * wetness);
  const aLatMax = Math.max(2.0, effectiveMu * GRAVITY);

  if (n < 2) {
    if (n === 1) {
      posX[0] = posX64[0];
      posY[0] = posY64[0];
      posZ[0] = posZ64[0];
      rightX[0] = 1;
      rightZ[0] = 0;
      maxSpeedShort[0] = cfg.maxSpeedCap;
      maxSpeedFast[0] = cfg.maxSpeedCap;
    }
    return {
      sampleCount: n,
      ds,
      totalLength,
      aLatMax,
      posX,
      posY,
      posZ,
      rightX,
      rightZ,
      curvature,
      grade,
      halfWidthL,
      halfWidthR,
      dFast,
      dShort,
      kappaFast,
      kappaShort,
      maxSpeedFast,
      maxSpeedShort,
    };
  }

  // 1. Fused pass: copy Float32 positions, compute raw up-locked right vectors, raw grade,
  //    centerline Float64 curvature (skipping atan2 on straight segments), and active bend spans.
  const margin = Math.max(0, cfg.edgeMargin);
  const padSteps = Math.max(36, Math.ceil(80 / ds));
  const rawSpans: number[] = [];
  let inSpan = false;
  let spanStart = 0;
  let spanEnd = 0;

  // Endpoint 0
  posX[0] = posX64[0];
  posY[0] = posY64[0];
  posZ[0] = posZ64[0];
  {
    const dx = posX64[1] - posX64[0];
    const dy = posY64[1] - posY64[0];
    const dz = posZ64[1] - posZ64[0];
    const hLenSq = dx * dx + dz * dz;
    if (hLenSq > 1e-10) {
      const invH = 1.0 / Math.sqrt(hLenSq);
      rightX[0] = -dz * invH;
      rightZ[0] = dx * invH;
      const segLen = Math.sqrt(hLenSq + dy * dy);
      grade[0] = segLen > 1e-5 ? clamp(dy / segLen, -0.35, 0.35) : 0;
    } else {
      rightX[0] = 1;
      rightZ[0] = 0;
      grade[0] = 0;
    }
  }

  let prevDx = posX64[1] - posX64[0];
  let prevDz = posZ64[1] - posZ64[0];
  let prevLenSq = prevDx * prevDx + prevDz * prevDz;
  let prevLen = prevLenSq > 1e-10 ? Math.sqrt(prevLenSq) : 0;

  for (let i = 1; i < n - 1; i++) {
    const px = posX64[i];
    const py = posY64[i];
    const pz = posZ64[i];
    posX[i] = px;
    posY[i] = py;
    posZ[i] = pz;

    const dx2 = posX64[i + 1] - px;
    const dz2 = posZ64[i + 1] - pz;
    const len2Sq = dx2 * dx2 + dz2 * dz2;
    const len2 = len2Sq > 1e-10 ? Math.sqrt(len2Sq) : 0;

    // Centered tangent for smooth right vector & grade
    const cdx = prevDx + dx2;
    const cdz = prevDz + dz2;
    const cdy = posY64[i + 1] - posY64[i - 1];
    const chLenSq = cdx * cdx + cdz * cdz;
    if (chLenSq > 1e-10) {
      const chLen = Math.sqrt(chLenSq);
      const invH = 1.0 / chLen;
      rightX[i] = -cdz * invH;
      rightZ[i] = cdx * invH;
      if (cdy === 0) {
        grade[i] = 0;
      } else {
        const segLen = Math.sqrt(chLenSq + cdy * cdy);
        grade[i] = segLen > 1e-5 ? clamp(cdy / segLen, -0.35, 0.35) : 0;
      }
    } else {
      rightX[i] = rightX[i - 1];
      rightZ[i] = rightZ[i - 1];
      grade[i] = grade[i - 1];
    }

    // Centerline signed curvature (fast branch skips atan2 on straight segments)
    let k = 0;
    if (prevLen > 1e-3 && len2 > 1e-3) {
      const cross = prevDx * dz2 - prevDz * dx2;
      const dot = prevDx * dx2 + prevDz * dz2;
      const absCross = cross < 0 ? -cross : cross;
      if (absCross > 1e-7 * (dot > 0 ? dot : -dot) || dot < 0) {
        k = Math.atan2(cross, dot) / (0.5 * (prevLen + len2));
      }
    }
    curvature[i] = k;

    // Check active bend / wiggle / asymmetric-width trigger
    const ak = k < 0 ? -k : k;
    const wl = halfWidthL[i];
    const wr = halfWidthR[i];
    const widthAsym = wl - wr > 0.05 || wr - wl > 0.05;
    const widthGrad =
      Math.abs(wl - halfWidthL[i - 1]) > 0.02 || Math.abs(wr - halfWidthR[i - 1]) > 0.02;
    if (ak > 0.00035 || widthAsym || widthGrad) {
      const s0 = i - padSteps > 1 ? i - padSteps : 1;
      const s1 = i + padSteps < n - 2 ? i + padSteps : n - 2;
      if (!inSpan) {
        spanStart = s0;
        spanEnd = s1;
        inSpan = true;
      } else if (s0 <= spanEnd + 1) {
        if (s1 > spanEnd) spanEnd = s1;
      } else {
        rawSpans.push(spanStart, spanEnd);
        spanStart = s0;
        spanEnd = s1;
      }
    } else if (wl < margin || wr < margin) {
      // Ensure even narrow straight two-way split roads initialize inside feasible bounds
      const lo = -wl + margin;
      const hi = wr - margin;
      const clamped = lo > hi ? 0.5 * (lo + hi) : lo > 0 ? lo : hi < 0 ? hi : 0;
      dShort[i] = clamped;
      dFast[i] = clamped;
    }

    prevDx = dx2;
    prevDz = dz2;
    prevLenSq = len2Sq;
    prevLen = len2;
  }

  // Endpoint n - 1
  const last = n - 1;
  posX[last] = posX64[last];
  posY[last] = posY64[last];
  posZ[last] = posZ64[last];
  rightX[last] = rightX[last - 1];
  rightZ[last] = rightZ[last - 1];
  grade[last] = grade[last - 1];
  if (n > 2) {
    curvature[0] = curvature[1];
    curvature[last] = curvature[last - 1];
  }
  if (inSpan) {
    rawSpans.push(spanStart, spanEnd);
  }

  const activeSpans = Int32Array.from(rawSpans);
  const spanCount = activeSpans.length;

  // If the entire route is perfectly straight & symmetric, fill braking caps and return immediately
  if (spanCount === 0) {
    maxSpeedShort.fill(cfg.maxSpeedCap);
    maxSpeedFast.fill(cfg.maxSpeedCap);
    return {
      sampleCount: n,
      ds,
      totalLength,
      aLatMax,
      posX,
      posY,
      posZ,
      rightX,
      rightZ,
      curvature,
      grade,
      halfWidthL,
      halfWidthR,
      dFast,
      dShort,
      kappaFast,
      kappaShort,
      maxSpeedFast,
      maxSpeedShort,
    };
  }

  // Allocate tiny L1-cache-resident local scratch buffers sized to the largest active span
  let maxSpanLen = 0;
  for (let sp = 0; sp < spanCount; sp += 2) {
    const len = activeSpans[sp + 1] - activeSpans[sp] + 1;
    if (len > maxSpanLen) maxSpanLen = len;
  }

  // Coarse-to-fine multigrid strides (~24m -> 12m -> 6m -> ds)
  const stride24 = Math.max(4, Math.round(24 / ds));
  const stride12 = Math.max(2, Math.round(12 / ds));
  const stride6 = Math.max(2, Math.round(6 / ds));
  const mgStridesRaw = [stride24, stride12, stride6, 1];
  const mgStrides: number[] = [];
  for (let k = 0; k < mgStridesRaw.length; k++) {
    const s = mgStridesRaw[k];
    if (mgStrides.length === 0 || s < mgStrides[mgStrides.length - 1]) {
      mgStrides.push(s);
    }
  }
  const envHalfWin = Math.max(1, Math.round(3.5 / ds)); // ~7 m rolling inner corridor envelope
  const maxPad = Math.max(stride24, envHalfWin) + 4;
  const localCap = maxSpanLen + maxPad * 2 + 16;

  const qxLocal = new Float64Array(localCap);
  const qzLocal = new Float64Array(localCap);
  const cXLocal = new Float64Array(localCap);
  const cZLocal = new Float64Array(localCap);
  const nxLocal = new Float64Array(localCap);
  const nzLocal = new Float64Array(localCap);
  const lCoarse = new Float64Array(localCap);
  const kxLocal = new Float64Array(localCap);
  const kzLocal = new Float64Array(localCap);
  const s1Local = new Float64Array(localCap);
  const s2Local = new Float64Array(localCap);
  const t1xLocal = new Float64Array(localCap);
  const t1zLocal = new Float64Array(localCap);
  const t2xLocal = new Float64Array(localCap);
  const t2zLocal = new Float64Array(localCap);
  const qLocal = new Float64Array(localCap);
  const scratchLocal = new Float32Array(localCap);
  const rawMinLocal = new Float32Array(localCap);
  const rawMaxLocal = new Float32Array(localCap);
  const minDLocal = new Float32Array(localCap);
  const maxDLocal = new Float32Array(localCap);
  const minDShortLocal = new Float32Array(localCap);
  const maxDShortLocal = new Float32Array(localCap);
  const minDCoarse = new Float32Array(localCap);
  const maxDCoarse = new Float32Array(localCap);
  const invDs = 1.0 / ds;

  const coarseIdxLocal = new Int32Array(localCap);

  // Helper: build exact coarse index array covering [solveStartIdx, solveEndIdx] inclusive
  const buildCoarseIndices = (startIdx: number, endIdx: number, stride: number): number => {
    let ck = 0;
    for (let fi = startIdx; fi < endIdx; fi += stride) {
      coarseIdxLocal[ck++] = fi;
    }
    if (ck > 1 && endIdx - coarseIdxLocal[ck - 1] < Math.floor(stride * 0.45)) {
      coarseIdxLocal[ck - 1] = endIdx;
    } else {
      coarseIdxLocal[ck++] = endIdx;
    }
    return ck;
  };

  // Helper: update exact world-space elastica turning-angle vector
  // K_k = stageH * (t2_k - t1_k). Strictly 0 on any collinear world-space points,
  // scale-balanced across inside/outside radii so 90°/S-bends sweep wide -> apex -> wide
  // AND 150°–180° hairpins clip the inside apex cleanly without wall collapse.
  let extHasPrev = false;
  let extPrevX = 0;
  let extPrevZ = 0;
  let extHasNext = false;
  let extNextX = 0;
  let extNextZ = 0;
  let stageScaleH = ds;

  const updateCurvNode = (k: number, m: number): void => {
    let prevX: number;
    let prevZ: number;
    let nextX: number;
    let nextZ: number;
    if (k === 0) {
      if (!extHasPrev || m < 2) {
        kxLocal[0] = 0;
        kzLocal[0] = 0;
        qLocal[0] = 0;
        return;
      }
      prevX = extPrevX;
      prevZ = extPrevZ;
      nextX = qxLocal[1];
      nextZ = qzLocal[1];
    } else if (k === m - 1) {
      if (!extHasNext || m < 2) {
        kxLocal[k] = 0;
        kzLocal[k] = 0;
        qLocal[k] = 0;
        return;
      }
      prevX = qxLocal[m - 2];
      prevZ = qzLocal[m - 2];
      nextX = extNextX;
      nextZ = extNextZ;
    } else {
      prevX = qxLocal[k - 1];
      prevZ = qzLocal[k - 1];
      nextX = qxLocal[k + 1];
      nextZ = qzLocal[k + 1];
    }
    const px = qxLocal[k];
    const pz = qzLocal[k];
    const dx1 = px - prevX;
    const dz1 = pz - prevZ;
    const dx2 = nextX - px;
    const dz2 = nextZ - pz;
    const s1 = Math.sqrt(dx1 * dx1 + dz1 * dz1);
    const s2 = Math.sqrt(dx2 * dx2 + dz2 * dz2);
    if (s1 <= 1e-4 || s2 <= 1e-4) {
      kxLocal[k] = 0;
      kzLocal[k] = 0;
      qLocal[k] = 0;
      return;
    }
    const invS1 = 1.0 / s1;
    const invS2 = 1.0 / s2;
    const t1x = dx1 * invS1;
    const t1z = dz1 * invS1;
    const t2x = dx2 * invS2;
    const t2z = dz2 * invS2;
    // Exact continuous bending energy integral: |K_k|^2 = h^3 * |t2-t1|^2 / ds_k = h^3 * kappa^2 * ds_k
    const q = stageScaleH * Math.sqrt((2.0 * stageScaleH) / (s1 + s2));
    s1Local[k] = s1;
    s2Local[k] = s2;
    t1xLocal[k] = t1x;
    t1zLocal[k] = t1z;
    t2xLocal[k] = t2x;
    t2zLocal[k] = t2z;
    qLocal[k] = q;
    kxLocal[k] = q * (t2x - t1x);
    kzLocal[k] = q * (t2z - t1z);
  };

  // World-space linear prolongation from coarse grid directly onto target offset array.
  // Places every fine station on the straight world-space chord between coarse points,
  // avoiding road-relative wiggle re-injection during prolongation.
  const prolongateWorldSpace = (
    coarseLen: number,
    padStart: number,
    minArr: Float32Array,
    maxArr: Float32Array,
    outOffset: Float32Array
  ): void => {
    for (let ck = 0; ck < coarseLen - 1; ck++) {
      const i0 = coarseIdxLocal[ck];
      const i1 = coarseIdxLocal[ck + 1];
      const span = i1 - i0;
      const x0 = qxLocal[ck];
      const z0 = qzLocal[ck];
      const x1 = qxLocal[ck + 1];
      const z1 = qzLocal[ck + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segLen = Math.sqrt(dx * dx + dz * dz);
      outOffset[i0] = clamp(lCoarse[ck], minArr[i0 - padStart], maxArr[i0 - padStart]);
      if (span <= 1) continue;
      const ux = -dz;
      const uz = dx;
      for (let j = i0 + 1; j < i1; j++) {
        const li = j - padStart;
        const rx = rightX[j];
        const rz = rightZ[j];
        const denom = rx * ux + rz * uz;
        let cand: number;
        if (segLen > 1e-4 && Math.abs(denom) > 0.25 * segLen) {
          cand = ((x0 - posX64[j]) * ux + (z0 - posZ64[j]) * uz) / denom;
        } else {
          const frac = (j - i0) / span;
          const mx = x0 + dx * frac;
          const mz = z0 + dz * frac;
          cand = (mx - posX64[j]) * rx + (mz - posZ64[j]) * rz;
        }
        outOffset[j] = clamp(cand, minArr[li], maxArr[li]);
      }
    }
    const lastFine = coarseIdxLocal[coarseLen - 1];
    outOffset[lastFine] = clamp(
      lCoarse[coarseLen - 1],
      minArr[lastFine - padStart],
      maxArr[lastFine - padStart]
    );
  };

  // C1 Cubic Hermite world-space prolongation for `dFast`.
  // Exact to machine precision on straight lines (zero wiggle re-injection) AND C1 curvature-continuous
  // on bends (zero coarse-grid vertex kinks when refining 24m -> 12m -> 6m -> 2m).
  const prolongateWorldSpaceCubic = (
    coarseLen: number,
    padStart: number,
    minArr: Float32Array,
    maxArr: Float32Array,
    outOffset: Float32Array
  ): void => {
    for (let ck = 0; ck < coarseLen - 1; ck++) {
      const i0 = coarseIdxLocal[ck];
      const i1 = coarseIdxLocal[ck + 1];
      const h = i1 - i0;
      const x0 = qxLocal[ck];
      const z0 = qzLocal[ck];
      const x1 = qxLocal[ck + 1];
      const z1 = qzLocal[ck + 1];
      outOffset[i0] = clamp(lCoarse[ck], minArr[i0 - padStart], maxArr[i0 - padStart]);
      if (h <= 1) continue;

      // 3-point Lagrange world-space derivatives w.r.t. station index (exact on lines & quadratics)
      let t0x: number;
      let t0z: number;
      if (ck > 0) {
        const hp = i0 - coarseIdxLocal[ck - 1];
        const invSum = 1.0 / (hp + h);
        const w1 = h / hp;
        const w2 = hp / h;
        t0x = h * ((x0 - qxLocal[ck - 1]) * w1 + (x1 - x0) * w2) * invSum;
        t0z = h * ((z0 - qzLocal[ck - 1]) * w1 + (z1 - z0) * w2) * invSum;
      } else if (extHasPrev) {
        const hp = h;
        t0x = 0.5 * (x1 - extPrevX);
        t0z = 0.5 * (z1 - extPrevZ);
        void hp;
      } else {
        t0x = x1 - x0;
        t0z = z1 - z0;
      }

      let t1x: number;
      let t1z: number;
      if (ck + 2 < coarseLen) {
        const hn = coarseIdxLocal[ck + 2] - i1;
        const invSum = 1.0 / (h + hn);
        const w1 = hn / h;
        const w2 = h / hn;
        t1x = h * ((x1 - x0) * w1 + (qxLocal[ck + 2] - x1) * w2) * invSum;
        t1z = h * ((z1 - z0) * w1 + (qzLocal[ck + 2] - z1) * w2) * invSum;
      } else if (extHasNext) {
        t1x = 0.5 * (extNextX - x0);
        t1z = 0.5 * (extNextZ - z0);
      } else {
        t1x = x1 - x0;
        t1z = z1 - z0;
      }

      const invH = 1.0 / h;
      for (let j = i0 + 1; j < i1; j++) {
        const li = j - padStart;
        const t = (j - i0) * invH;
        const t2 = t * t;
        const t3 = t2 * t;
        const h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        const h10 = t3 - 2.0 * t2 + t;
        const h01 = -2.0 * t3 + 3.0 * t2;
        const h11 = t3 - t2;
        const mx = h00 * x0 + h10 * t0x + h01 * x1 + h11 * t1x;
        const mz = h00 * z0 + h10 * t0z + h01 * z1 + h11 * t1z;

        const dh00 = 6.0 * t2 - 6.0 * t;
        const dh10 = 3.0 * t2 - 4.0 * t + 1.0;
        const dh01 = -dh00;
        const dh11 = 3.0 * t2 - 2.0 * t;
        const dx = dh00 * x0 + dh10 * t0x + dh01 * x1 + dh11 * t1x;
        const dz = dh00 * z0 + dh10 * t0z + dh01 * z1 + dh11 * t1z;
        const segLen = Math.sqrt(dx * dx + dz * dz);
        const rx = rightX[j];
        const rz = rightZ[j];
        const ux = -dz;
        const uz = dx;
        const denom = rx * ux + rz * uz;
        let cand: number;
        if (segLen > 1e-4 && Math.abs(denom) > 0.25 * segLen) {
          cand = ((mx - posX64[j]) * ux + (mz - posZ64[j]) * uz) / denom;
        } else {
          cand = (mx - posX64[j]) * rx + (mz - posZ64[j]) * rz;
        }
        outOffset[j] = clamp(cand, minArr[li], maxArr[li]);
      }
    }
    const lastFine = coarseIdxLocal[coarseLen - 1];
    outOffset[lastFine] = clamp(
      lCoarse[coarseLen - 1],
      minArr[lastFine - padStart],
      maxArr[lastFine - padStart]
    );
  };

  // 2. Solve each active bend/wiggle span completely in L1 cache
  for (let sp = 0; sp < spanCount; sp += 2) {
    const sStart = activeSpans[sp];
    const sEnd = activeSpans[sp + 1];
    const padStart = sStart - maxPad > 0 ? sStart - maxPad : 0;
    const padEnd = sEnd + maxPad < n - 1 ? sEnd + maxPad : n - 1;
    const freeStart = sStart === 1;
    const freeEnd = sEnd === n - 2;

    // 2.0 Corridor & Normal Hygiene:
    // Lightly smooth road normals within the span so isolated GPX vertex kinks do not spike N_i,
    // then re-normalize to strict unit length.
    gaussianSmooth5Range(rightX, padStart, padEnd, scratchLocal);
    gaussianSmooth5Range(rightZ, padStart, padEnd, scratchLocal);
    for (let i = padStart; i <= padEnd; i++) {
      const rx = rightX[i];
      const rz = rightZ[i];
      const len = Math.sqrt(rx * rx + rz * rz);
      if (len > 1e-6) {
        const inv = 1.0 / len;
        rightX[i] = rx * inv;
        rightZ[i] = rz * inv;
      }
    }

    // Smooth grade & curvature within span (two passes diffuse localized GPX kinks cleanly)
    gaussianSmooth5Range(grade, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(curvature, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(curvature, sStart, sEnd, scratchLocal);

    // Compute raw usable bounds, then apply tight ~7 m rolling inner corridor envelope
    for (let i = padStart; i <= padEnd; i++) {
      const li = i - padStart;
      let bLo = -halfWidthL[i] + margin;
      let bHi = halfWidthR[i] - margin;
      if (bLo > bHi) {
        const mid = 0.5 * (bLo + bHi);
        bLo = mid;
        bHi = mid;
      }
      rawMinLocal[li] = bLo;
      rawMaxLocal[li] = bHi;
    }
    const padLen = padEnd - padStart + 1;
    for (let li = 0; li < padLen; li++) {
      const w0 = li - envHalfWin > 0 ? li - envHalfWin : 0;
      const w1 = li + envHalfWin < padLen - 1 ? li + envHalfWin : padLen - 1;
      let innerLo = rawMinLocal[li];
      let innerHi = rawMaxLocal[li];
      for (let w = w0; w <= w1; w++) {
        if (rawMinLocal[w] > innerLo) innerLo = rawMinLocal[w];
        if (rawMaxLocal[w] < innerHi) innerHi = rawMaxLocal[w];
      }
      if (innerLo > innerHi) {
        const mid = 0.5 * (innerLo + innerHi);
        innerLo = mid;
        innerHi = mid;
      }
      minDLocal[li] = innerLo;
      maxDLocal[li] = innerHi;

      const i = padStart + li;
      let sLo = innerLo;
      let sHi = innerHi;
      const k = curvature[i];
      if (grade[i] > 0.10 && (k > 0.04 || k < -0.04)) {
        if (k > 0 && sHi > 0) {
          sHi *= 0.60;
          if (sLo > sHi) sLo = sHi;
        } else if (k < 0 && sLo < 0) {
          sLo *= 0.60;
          if (sLo > sHi) sHi = sLo;
        }
      }
      minDShortLocal[li] = sLo;
      maxDShortLocal[li] = sHi;

      const initOff = clamp(0, innerLo, innerHi);
      dShort[i] = clamp(initOff, sLo, sHi);
      dFast[i] = initOff;
    }

    // 2A. Coarse-to-Fine 2D World-Space `dShort` (flattens 35-150m wiggles & hugs real apexes)
    const solveStartIdx = freeStart ? 0 : sStart;
    const solveEndIdx = freeEnd ? n - 1 : sEnd;
    for (let stg = 0; stg < mgStrides.length; stg++) {
      const stride = mgStrides[stg];
      const spanDistIdx = solveEndIdx - solveStartIdx;
      if (spanDistIdx < 2 * stride && stride > 1) continue;
      const coarseCount = buildCoarseIndices(solveStartIdx, solveEndIdx, stride);
      if (coarseCount < 3) continue;

      for (let ck = 0; ck < coarseCount; ck++) {
        const fi = coarseIdxLocal[ck];
        const li = fi - padStart;
        const cx = posX64[fi];
        const cz = posZ64[fi];
        const rx = rightX[fi];
        const rz = rightZ[fi];
        const lo = minDShortLocal[li];
        const hi = maxDShortLocal[li];
        const lv =
          (ck === 0 && !freeStart) || (ck === coarseCount - 1 && !freeEnd)
            ? clamp(0, lo, hi)
            : clamp(dShort[fi], lo, hi);
        cXLocal[ck] = cx;
        cZLocal[ck] = cz;
        nxLocal[ck] = rx;
        nzLocal[ck] = rz;
        minDCoarse[ck] = lo;
        maxDCoarse[ck] = hi;
        lCoarse[ck] = lv;
        qxLocal[ck] = cx + lv * rx;
        qzLocal[ck] = cz + lv * rz;
      }

      const iters = stride >= stride24 ? 56 : stride >= stride12 ? 36 : stride >= stride6 ? 24 : 14;
      const omega = stride > 1 ? 1.28 : 1.05;
      const kFirst = freeStart ? 0 : 1;
      const kLast = freeEnd ? coarseCount - 1 : coarseCount - 2;

      for (let it = 0; it < iters; it++) {
        // Interior chord-normal intersection (exact collinearity in 1 step)
        for (let ck = 1; ck < coarseCount - 1; ck++) {
          const xPrev = qxLocal[ck - 1];
          const zPrev = qzLocal[ck - 1];
          const dx = qxLocal[ck + 1] - xPrev;
          const dz = qzLocal[ck + 1] - zPrev;
          const segLen = Math.sqrt(dx * dx + dz * dz);
          const rx = nxLocal[ck];
          const rz = nzLocal[ck];
          const ux = -dz;
          const uz = dx;
          const denom = rx * ux + rz * uz;
          let targetL: number;
          if (segLen > 1e-4 && Math.abs(denom) > 0.25 * segLen) {
            targetL = ((xPrev - cXLocal[ck]) * ux + (zPrev - cZLocal[ck]) * uz) / denom;
          } else {
            const midX = 0.5 * (xPrev + qxLocal[ck + 1]);
            const midZ = 0.5 * (zPrev + qzLocal[ck + 1]);
            targetL = (midX - cXLocal[ck]) * rx + (midZ - cZLocal[ck]) * rz;
          }
          const cand = clamp(
            lCoarse[ck] + omega * (targetL - lCoarse[ck]),
            minDCoarse[ck],
            maxDCoarse[ck]
          );
          lCoarse[ck] = cand;
          qxLocal[ck] = cXLocal[ck] + cand * rx;
          qzLocal[ck] = cZLocal[ck] + cand * rz;
        }
        // Free-endpoint tangent extrapolation so routes starting/ending mid-wiggle stay straight
        if (kFirst === 0 && coarseCount >= 3) {
          const dx = qxLocal[2] - qxLocal[1];
          const dz = qzLocal[2] - qzLocal[1];
          const segLen = Math.sqrt(dx * dx + dz * dz);
          const ux = -dz;
          const uz = dx;
          const rx = nxLocal[0];
          const rz = nzLocal[0];
          const denom = rx * ux + rz * uz;
          if (segLen > 1e-4 && Math.abs(denom) > 0.25 * segLen) {
            const targetL = ((qxLocal[1] - cXLocal[0]) * ux + (qzLocal[1] - cZLocal[0]) * uz) / denom;
            const cand = clamp(lCoarse[0] + 0.85 * (targetL - lCoarse[0]), minDCoarse[0], maxDCoarse[0]);
            lCoarse[0] = cand;
            qxLocal[0] = cXLocal[0] + cand * rx;
            qzLocal[0] = cZLocal[0] + cand * rz;
          }
        }
        if (kLast === coarseCount - 1 && coarseCount >= 3) {
          const lastC = coarseCount - 1;
          const dx = qxLocal[lastC - 1] - qxLocal[lastC - 2];
          const dz = qzLocal[lastC - 1] - qzLocal[lastC - 2];
          const segLen = Math.sqrt(dx * dx + dz * dz);
          const ux = -dz;
          const uz = dx;
          const rx = nxLocal[lastC];
          const rz = nzLocal[lastC];
          const denom = rx * ux + rz * uz;
          if (segLen > 1e-4 && Math.abs(denom) > 0.25 * segLen) {
            const targetL =
              ((qxLocal[lastC - 1] - cXLocal[lastC]) * ux +
                (qzLocal[lastC - 1] - cZLocal[lastC]) * uz) /
              denom;
            const cand = clamp(
              lCoarse[lastC] + 0.85 * (targetL - lCoarse[lastC]),
              minDCoarse[lastC],
              maxDCoarse[lastC]
            );
            lCoarse[lastC] = cand;
            qxLocal[lastC] = cXLocal[lastC] + cand * rx;
            qzLocal[lastC] = cZLocal[lastC] + cand * rz;
          }
        }
      }

      prolongateWorldSpace(
        coarseCount,
        padStart,
        minDShortLocal,
        maxDShortLocal,
        dShort
      );
    }

    // 2B. Coarse-to-Fine 2D World-Space Minimum-Curvature + Jerk Projected SOR for `dFast`
    // Minimizes 0.5 * sum ||K_k||^2 + 0.5 * wJerk * sum ||K_{k+1} - K_k||^2 + 0.5 * wCenter * sum (l_k - mid)^2
    // over 2D world-space trajectory points P_k(l_k) = C_k + l_k * N_k clamped to [lMin_k, lMax_k].
    // Warm-start from centered corridor (clamped to dFast bounds) so diagonal SOR relaxes
    // symmetrically into a wide parabolic arc instead of sticking near inside-hugging dShort.
    for (let i = solveStartIdx; i <= solveEndIdx; i++) {
      const li = i - padStart;
      dFast[i] = clamp(0, minDLocal[li], maxDLocal[li]);
    }

    const JERK_LEN_M = 11.0; // Physical jerk-smoothing length L_j in integral(kappa^2 + L_j^2 * (dkappa/ds)^2) ds
    const W_CENTER = 1e-6; // Ultra-tiny flat-corridor tie-breaker (<= 1e-5); zero pull on curved/wiggly roads

    for (let stg = 0; stg < mgStrides.length; stg++) {
      const stride = mgStrides[stg];
      const spanDistIdx = solveEndIdx - solveStartIdx;
      if (spanDistIdx < 2 * stride && stride > 1) continue;
      const coarseCount = buildCoarseIndices(solveStartIdx, solveEndIdx, stride);
      if (coarseCount < 4) continue;
      const stageH = stride * ds;
      stageScaleH = stageH;
      const wJerkRatio = JERK_LEN_M / stageH;
      const W_JERK = clamp(wJerkRatio * wJerkRatio, 0.2, 16.0);

      for (let ck = 0; ck < coarseCount; ck++) {
        const fi = coarseIdxLocal[ck];
        const li = fi - padStart;
        const cx = posX64[fi];
        const cz = posZ64[fi];
        const rx = rightX[fi];
        const rz = rightZ[fi];
        const lo = minDLocal[li];
        const hi = maxDLocal[li];
        const lv =
          (ck === 0 && !freeStart) || (ck === coarseCount - 1 && !freeEnd)
            ? clamp(0, lo, hi)
            : clamp(dFast[fi], lo, hi);
        cXLocal[ck] = cx;
        cZLocal[ck] = cz;
        nxLocal[ck] = rx;
        nzLocal[ck] = rz;
        minDCoarse[ck] = lo;
        maxDCoarse[ck] = hi;
        lCoarse[ck] = lv;
        qxLocal[ck] = cx + lv * rx;
        qzLocal[ck] = cz + lv * rz;
      }

      // Attach outer straightaway anchors when span meets an uncurved straightaway so dFast joins C1-smoothly
      extHasPrev = !freeStart && solveStartIdx >= stride;
      if (extHasPrev) {
        const prevAnchor = solveStartIdx - stride;
        extPrevX = posX64[prevAnchor];
        extPrevZ = posZ64[prevAnchor];
      }
      extHasNext = !freeEnd && solveEndIdx + stride < n;
      if (extHasNext) {
        const nextAnchor = solveEndIdx + stride;
        extNextX = posX64[nextAnchor];
        extNextZ = posZ64[nextAnchor];
      }

      for (let ck = 0; ck < coarseCount; ck++) {
        updateCurvNode(ck, coarseCount);
      }

      const iters = stride >= stride24 ? 84 : stride >= stride12 ? 56 : stride >= stride6 ? 40 : 24;
      const omega = stride >= stride12 ? 1.18 : stride >= stride6 ? 1.10 : 1.02;
      const kBegin = freeStart ? 0 : 1;
      const kEnd = freeEnd ? coarseCount - 1 : coarseCount - 2;
      const bMinIdx = extHasPrev ? 0 : 1;
      const bMaxIdx = extHasNext ? coarseCount - 1 : coarseCount - 2;

      for (let it = 0; it < iters; it++) {
        let maxDelta = 0;
        for (let ck = kBegin; ck <= kEnd; ck++) {
          const rx = nxLocal[ck];
          const rz = nzLocal[ck];
          // Exact analytical directional derivatives d(K_j)/d(l_ck) for continuous bending energy
          // K_j = h * sqrt(2*h / (s1+s2)) * (t2_j - t1_j)
          let dKmX = 0;
          let dKmZ = 0;
          const jm = ck - 1;
          if (jm >= bMinIdx && qLocal[jm] > 0) {
            const s2 = s2Local[jm];
            const sSum = s1Local[jm] + s2;
            const q = qLocal[jm];
            const qInvS2 = q / s2;
            const t2x = t2xLocal[jm];
            const t2z = t2zLocal[jm];
            const dot = rx * t2x + rz * t2z;
            const dq = (-0.5 * dot) / sSum;
            dKmX = dq * kxLocal[jm] + (rx - dot * t2x) * qInvS2;
            dKmZ = dq * kzLocal[jm] + (rz - dot * t2z) * qInvS2;
          }

          let dK0X = 0;
          let dK0Z = 0;
          if (ck >= bMinIdx && ck <= bMaxIdx && qLocal[ck] > 0) {
            const s1 = s1Local[ck];
            const s2 = s2Local[ck];
            const sSum = s1 + s2;
            const q = qLocal[ck];
            const qInvS1 = q / s1;
            const qInvS2 = q / s2;
            const t1x = t1xLocal[ck];
            const t1z = t1zLocal[ck];
            const t2x = t2xLocal[ck];
            const t2z = t2zLocal[ck];
            const dot1 = rx * t1x + rz * t1z;
            const dot2 = rx * t2x + rz * t2z;
            const dq = (-0.5 * (dot1 - dot2)) / sSum;
            dK0X = dq * kxLocal[ck] - (rx - dot2 * t2x) * qInvS2 - (rx - dot1 * t1x) * qInvS1;
            dK0Z = dq * kzLocal[ck] - (rz - dot2 * t2z) * qInvS2 - (rz - dot1 * t1z) * qInvS1;
          }

          let dKpX = 0;
          let dKpZ = 0;
          const jp = ck + 1;
          if (jp <= bMaxIdx && qLocal[jp] > 0) {
            const s1 = s1Local[jp];
            const sSum = s1 + s2Local[jp];
            const q = qLocal[jp];
            const qInvS1 = q / s1;
            const t1x = t1xLocal[jp];
            const t1z = t1zLocal[jp];
            const dot = rx * t1x + rz * t1z;
            const dq = (0.5 * dot) / sSum;
            dKpX = dq * kxLocal[jp] + (rx - dot * t1x) * qInvS1;
            dKpZ = dq * kzLocal[jp] + (rz - dot * t1z) * qInvS1;
          }

          // Exact Gauss-Newton gradient & positive-definite diagonal Hessian
          const lo = minDCoarse[ck];
          const hi = maxDCoarse[ck];
          const prevL = lCoarse[ck];
          const midL = 0.5 * (lo + hi);
          let gradL = W_CENTER * (prevL - midL);
          let diagH = W_CENTER;

          if (jm >= bMinIdx) {
            gradL += kxLocal[jm] * dKmX + kzLocal[jm] * dKmZ;
            diagH += dKmX * dKmX + dKmZ * dKmZ;
          }
          if (ck >= bMinIdx && ck <= bMaxIdx) {
            gradL += kxLocal[ck] * dK0X + kzLocal[ck] * dK0Z;
            diagH += dK0X * dK0X + dK0Z * dK0Z;
          }
          if (jp <= bMaxIdx) {
            gradL += kxLocal[jp] * dKpX + kzLocal[jp] * dKpZ;
            diagH += dKpX * dKpX + dKpZ * dKpZ;
          }

          if (ck - 2 >= bMinIdx) {
            const jx = kxLocal[jm] - kxLocal[ck - 2];
            const jz = kzLocal[jm] - kzLocal[ck - 2];
            gradL += W_JERK * (jx * dKmX + jz * dKmZ);
            diagH += W_JERK * (dKmX * dKmX + dKmZ * dKmZ);
          }
          if (jm >= bMinIdx && ck <= bMaxIdx) {
            const jx = kxLocal[ck] - kxLocal[jm];
            const jz = kzLocal[ck] - kzLocal[jm];
            const dx = dK0X - dKmX;
            const dz = dK0Z - dKmZ;
            gradL += W_JERK * (jx * dx + jz * dz);
            diagH += W_JERK * (dx * dx + dz * dz);
          }
          if (ck >= bMinIdx && jp <= bMaxIdx) {
            const jx = kxLocal[jp] - kxLocal[ck];
            const jz = kzLocal[jp] - kzLocal[ck];
            const dx = dKpX - dK0X;
            const dz = dKpZ - dK0Z;
            gradL += W_JERK * (jx * dx + jz * dz);
            diagH += W_JERK * (dx * dx + dz * dz);
          }
          if (ck + 2 <= bMaxIdx) {
            const jx = kxLocal[ck + 2] - kxLocal[jp];
            const jz = kzLocal[ck + 2] - kzLocal[jp];
            gradL -= W_JERK * (jx * dKpX + jz * dKpZ);
            diagH += W_JERK * (dKpX * dKpX + dKpZ * dKpZ);
          }

          if (diagH <= 1e-6) continue;
          const step = -omega * (gradL / diagH);
          const cand = clamp(prevL + step, lo, hi);
          const delta = Math.abs(cand - prevL);
          if (delta > 1e-5) {
            if (delta > maxDelta) maxDelta = delta;
            lCoarse[ck] = cand;
            qxLocal[ck] = cXLocal[ck] + cand * rx;
            qzLocal[ck] = cZLocal[ck] + cand * rz;
            if (jm >= bMinIdx) updateCurvNode(jm, coarseCount);
            if (ck >= bMinIdx && ck <= bMaxIdx) updateCurvNode(ck, coarseCount);
            if (jp <= bMaxIdx) updateCurvNode(jp, coarseCount);
          }
        }
        if (maxDelta < 2e-5) break;
      }

      prolongateWorldSpaceCubic(
        coarseCount,
        padStart,
        minDLocal,
        maxDLocal,
        dFast
      );
    }

    // 2C. Compute pre-shift world-space curvature along dFast so downhill late-apex shift applies
    // ONLY on genuine bends (never shifting a straight-lined downhill wiggly road out of phase).
    computeSpanOffsetCurvature64(
      posX64,
      posZ64,
      rightX,
      rightZ,
      dFast,
      kappaFast,
      sStart,
      sEnd,
      qxLocal,
      qzLocal
    );

    // Subtle downhill late-apex shift (up to 3.0m backward lookup on real curved descents)
    for (let i = padStart; i <= padEnd; i++) {
      scratchLocal[i - padStart] = dFast[i];
    }
    let shiftedAny = false;
    for (let i = sStart; i <= sEnd; i++) {
      const g = grade[i];
      if (g < -0.005) {
        const pathCurveBlend = smoothstep(0.0025, 0.0085, Math.abs(kappaFast[i]));
        if (pathCurveBlend > 1e-4) {
          const shiftM = clamp(-g * 16.0, 0.0, 1.5) * pathCurveBlend;
          const srcF = i - shiftM * invDs;
          const clampedF = srcF < padStart ? padStart : srcF > padEnd ? padEnd : srcF;
          const i0 = Math.floor(clampedF);
          const i1 = i0 < padEnd ? i0 + 1 : padEnd;
          const frac = clampedF - i0;
          const shifted =
            scratchLocal[i0 - padStart] * (1.0 - frac) + scratchLocal[i1 - padStart] * frac;
          const li = i - padStart;
          dFast[i] = clamp(shifted, minDLocal[li], maxDLocal[li]);
          shiftedAny = true;
        }
      }
    }

    // 2D. Final world-space curvature along dShort and dFast within span
    computeSpanOffsetCurvature64(
      posX64,
      posZ64,
      rightX,
      rightZ,
      dShort,
      kappaShort,
      sStart,
      sEnd,
      qxLocal,
      qzLocal
    );
    if (freeStart) kappaShort[0] = kappaShort[1];
    if (freeEnd) kappaShort[n - 1] = kappaShort[n - 2];

    if (shiftedAny) {
      // Brief anchored world-space polish after downhill late-apex shift so tight hairpin entries
      // remain curvature-monotone while preserving the macro late-apex geometry.
      const fineCount = solveEndIdx - solveStartIdx + 1;
      if (fineCount >= 4) {
        stageScaleH = ds;
        for (let ck = 0; ck < fineCount; ck++) {
          const fi = solveStartIdx + ck;
          const li = fi - padStart;
          const lo = minDLocal[li];
          const hi = maxDLocal[li];
          const lv =
            (ck === 0 && !freeStart) || (ck === fineCount - 1 && !freeEnd)
              ? clamp(0, lo, hi)
              : clamp(dFast[fi], lo, hi);
          cXLocal[ck] = posX64[fi];
          cZLocal[ck] = posZ64[fi];
          nxLocal[ck] = rightX[fi];
          nzLocal[ck] = rightZ[fi];
          minDCoarse[ck] = lo;
          maxDCoarse[ck] = hi;
          lCoarse[ck] = lv;
          scratchLocal[ck] = lv;
          qxLocal[ck] = cXLocal[ck] + lv * nxLocal[ck];
          qzLocal[ck] = cZLocal[ck] + lv * nzLocal[ck];
        }
        extHasPrev = !freeStart && solveStartIdx >= 1;
        if (extHasPrev) {
          extPrevX = posX64[solveStartIdx - 1];
          extPrevZ = posZ64[solveStartIdx - 1];
        }
        extHasNext = !freeEnd && solveEndIdx + 1 < n;
        if (extHasNext) {
          extNextX = posX64[solveEndIdx + 1];
          extNextZ = posZ64[solveEndIdx + 1];
        }
        for (let ck = 0; ck < fineCount; ck++) {
          updateCurvNode(ck, fineCount);
        }
        const kBeginP = freeStart ? 0 : 1;
        const kEndP = freeEnd ? fineCount - 1 : fineCount - 2;
        const bMinP = extHasPrev ? 0 : 1;
        const bMaxP = extHasNext ? fineCount - 1 : fineCount - 2;
        const W_ANCHOR = 0.08;
        const fineJerkRatio = JERK_LEN_M / ds;
        const W_JERK_FINE = clamp(fineJerkRatio * fineJerkRatio, 0.2, 16.0);
        for (let it = 0; it < 14; it++) {
          let maxDeltaP = 0;
          for (let ck = kBeginP; ck <= kEndP; ck++) {
            const rx = nxLocal[ck];
            const rz = nzLocal[ck];
            let dKmX = 0;
            let dKmZ = 0;
            const jm = ck - 1;
            if (jm >= bMinP && qLocal[jm] > 0) {
              const s2 = s2Local[jm];
              const sSum = s1Local[jm] + s2;
              const q = qLocal[jm];
              const qInvS2 = q / s2;
              const t2x = t2xLocal[jm];
              const t2z = t2zLocal[jm];
              const dot = rx * t2x + rz * t2z;
              const dq = (-0.5 * dot) / sSum;
              dKmX = dq * kxLocal[jm] + (rx - dot * t2x) * qInvS2;
              dKmZ = dq * kzLocal[jm] + (rz - dot * t2z) * qInvS2;
            }
            let dK0X = 0;
            let dK0Z = 0;
            if (ck >= bMinP && ck <= bMaxP && qLocal[ck] > 0) {
              const s1 = s1Local[ck];
              const s2 = s2Local[ck];
              const sSum = s1 + s2;
              const q = qLocal[ck];
              const qInvS1 = q / s1;
              const qInvS2 = q / s2;
              const t1x = t1xLocal[ck];
              const t1z = t1zLocal[ck];
              const t2x = t2xLocal[ck];
              const t2z = t2zLocal[ck];
              const dot1 = rx * t1x + rz * t1z;
              const dot2 = rx * t2x + rz * t2z;
              const dq = (-0.5 * (dot1 - dot2)) / sSum;
              dK0X = dq * kxLocal[ck] - (rx - dot2 * t2x) * qInvS2 - (rx - dot1 * t1x) * qInvS1;
              dK0Z = dq * kzLocal[ck] - (rz - dot2 * t2z) * qInvS2 - (rz - dot1 * t1z) * qInvS1;
            }
            let dKpX = 0;
            let dKpZ = 0;
            const jp = ck + 1;
            if (jp <= bMaxP && qLocal[jp] > 0) {
              const s1 = s1Local[jp];
              const sSum = s1 + s2Local[jp];
              const q = qLocal[jp];
              const qInvS1 = q / s1;
              const t1x = t1xLocal[jp];
              const t1z = t1zLocal[jp];
              const dot = rx * t1x + rz * t1z;
              const dq = (0.5 * dot) / sSum;
              dKpX = dq * kxLocal[jp] + (rx - dot * t1x) * qInvS1;
              dKpZ = dq * kzLocal[jp] + (rz - dot * t1z) * qInvS1;
            }

            const prevL = lCoarse[ck];
            let gradL = W_ANCHOR * (prevL - scratchLocal[ck]);
            let diagH = W_ANCHOR;
            if (jm >= bMinP) {
              gradL += kxLocal[jm] * dKmX + kzLocal[jm] * dKmZ;
              diagH += dKmX * dKmX + dKmZ * dKmZ;
            }
            if (ck >= bMinP && ck <= bMaxP) {
              gradL += kxLocal[ck] * dK0X + kzLocal[ck] * dK0Z;
              diagH += dK0X * dK0X + dK0Z * dK0Z;
            }
            if (jp <= bMaxP) {
              gradL += kxLocal[jp] * dKpX + kzLocal[jp] * dKpZ;
              diagH += dKpX * dKpX + dKpZ * dKpZ;
            }
            if (ck - 2 >= bMinP) {
              const jx = kxLocal[jm] - kxLocal[ck - 2];
              const jz = kzLocal[jm] - kzLocal[ck - 2];
              gradL += W_JERK_FINE * (jx * dKmX + jz * dKmZ);
              diagH += W_JERK_FINE * (dKmX * dKmX + dKmZ * dKmZ);
            }
            if (jm >= bMinP && ck <= bMaxP) {
              const jx = kxLocal[ck] - kxLocal[jm];
              const jz = kzLocal[ck] - kzLocal[jm];
              const dx = dK0X - dKmX;
              const dz = dK0Z - dKmZ;
              gradL += W_JERK_FINE * (jx * dx + jz * dz);
              diagH += W_JERK_FINE * (dx * dx + dz * dz);
            }
            if (ck >= bMinP && jp <= bMaxP) {
              const jx = kxLocal[jp] - kxLocal[ck];
              const jz = kzLocal[jp] - kzLocal[ck];
              const dx = dKpX - dK0X;
              const dz = dKpZ - dK0Z;
              gradL += W_JERK_FINE * (jx * dx + jz * dz);
              diagH += W_JERK_FINE * (dx * dx + dz * dz);
            }
            if (ck + 2 <= bMaxP) {
              const jx = kxLocal[ck + 2] - kxLocal[jp];
              const jz = kzLocal[ck + 2] - kzLocal[jp];
              gradL -= W_JERK_FINE * (jx * dKpX + jz * dKpZ);
              diagH += W_JERK_FINE * (dKpX * dKpX + dKpZ * dKpZ);
            }
            if (diagH <= 1e-6) continue;
            const cand = clamp(prevL - 1.02 * (gradL / diagH), minDCoarse[ck], maxDCoarse[ck]);
            const deltaP = Math.abs(cand - prevL);
            if (deltaP > 1e-5) {
              if (deltaP > maxDeltaP) maxDeltaP = deltaP;
              lCoarse[ck] = cand;
              qxLocal[ck] = cXLocal[ck] + cand * rx;
              qzLocal[ck] = cZLocal[ck] + cand * rz;
              if (jm >= bMinP) updateCurvNode(jm, fineCount);
              if (ck >= bMinP && ck <= bMaxP) updateCurvNode(ck, fineCount);
              if (jp <= bMaxP) updateCurvNode(jp, fineCount);
            }
          }
          if (maxDeltaP < 5e-5) break;
        }
        for (let ck = 0; ck < fineCount; ck++) {
          dFast[solveStartIdx + ck] = lCoarse[ck];
        }
      }

      computeSpanOffsetCurvature64(
        posX64,
        posZ64,
        rightX,
        rightZ,
        dFast,
        kappaFast,
        sStart,
        sEnd,
        qxLocal,
        qzLocal
      );
    }
    if (freeStart) kappaFast[0] = kappaFast[1];
    if (freeEnd) kappaFast[n - 1] = kappaFast[n - 2];
  }

  if (n > 2) {
    kappaShort[0] = kappaShort[1];
    kappaShort[last] = kappaShort[last - 1];
    kappaFast[0] = kappaFast[1];
    kappaFast[last] = kappaFast[last - 1];
  }

  // 3. Precompute backward feathered braking envelopes
  computeFeatheredBrakingEnvelope(
    kappaShort,
    grade,
    activeSpans,
    ds,
    aLatMax,
    cfg.maxBrakeAccel,
    cfg.maxSpeedCap,
    maxSpeedShort
  );
  computeFeatheredBrakingEnvelope(
    kappaFast,
    grade,
    activeSpans,
    ds,
    aLatMax,
    cfg.maxBrakeAccel,
    cfg.maxSpeedCap,
    maxSpeedFast
  );

  return {
    sampleCount: n,
    ds,
    totalLength,
    aLatMax,
    posX,
    posY,
    posZ,
    rightX,
    rightZ,
    curvature,
    grade,
    halfWidthL,
    halfWidthR,
    dFast,
    dShort,
    kappaFast,
    kappaShort,
    maxSpeedFast,
    maxSpeedShort,
  };
}

/**
 * Synchronous one-shot course precompute from RawCoursePoint[].
 */
export function buildRacingLineLUT(
  rawPoints: ReadonlyArray<RawCoursePoint>,
  config?: Partial<RacingLineConfig>
): RacingLineLUT {
  const cfg: RacingLineConfig = { ...DEFAULT_RACING_LINE_CONFIG, ...config };
  const ds = Math.max(0.5, cfg.ds);
  const rawCount = rawPoints.length;

  if (rawCount === 0) {
    return solveRacingLineLUTCore(
      new Float64Array(0),
      new Float64Array(0),
      new Float64Array(0),
      new Float32Array(0),
      new Float32Array(0),
      ds,
      0,
      cfg
    );
  }
  if (rawCount === 1) {
    const p0 = rawPoints[0];
    return solveRacingLineLUTCore(
      Float64Array.of(p0.x),
      Float64Array.of(p0.y),
      Float64Array.of(p0.z),
      Float32Array.of(p0.halfWidthL ?? DEFAULT_HALF_WIDTH_M),
      Float32Array.of(p0.halfWidthR ?? DEFAULT_HALF_WIDTH_M),
      ds,
      0,
      cfg
    );
  }

  // Cumulative arc length along input polyline
  const cumS = new Float64Array(rawCount);
  cumS[0] = 0;
  for (let i = 1; i < rawCount; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    const dx = curr.x - prev.x;
    const dy = curr.y - prev.y;
    const dz = curr.z - prev.z;
    cumS[i] = cumS[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const totalLength = cumS[rawCount - 1];
  const n = Math.max(2, Math.floor(totalLength / ds) + 1);
  const actualDs = totalLength > 1e-4 ? totalLength / (n - 1) : ds;

  const posX64 = new Float64Array(n);
  const posY64 = new Float64Array(n);
  const posZ64 = new Float64Array(n);
  const halfWidthL = new Float32Array(n);
  const halfWidthR = new Float32Array(n);

  let seg = 0;
  for (let i = 0; i < n; i++) {
    const targetS = i === n - 1 ? totalLength : i * actualDs;
    while (seg < rawCount - 2 && cumS[seg + 1] < targetS) {
      seg++;
    }
    const s0 = cumS[seg];
    const s1 = cumS[seg + 1];
    const span = s1 - s0;
    const t = span > 1e-6 ? clamp((targetS - s0) / span, 0, 1) : 0;
    const p0 = rawPoints[seg];
    const p1 = rawPoints[seg + 1];
    posX64[i] = p0.x + (p1.x - p0.x) * t;
    posY64[i] = p0.y + (p1.y - p0.y) * t;
    posZ64[i] = p0.z + (p1.z - p0.z) * t;
    const wl0 = p0.halfWidthL ?? DEFAULT_HALF_WIDTH_M;
    const wl1 = p1.halfWidthL ?? DEFAULT_HALF_WIDTH_M;
    const wr0 = p0.halfWidthR ?? DEFAULT_HALF_WIDTH_M;
    const wr1 = p1.halfWidthR ?? DEFAULT_HALF_WIDTH_M;
    halfWidthL[i] = wl0 + (wl1 - wl0) * t;
    halfWidthR[i] = wr0 + (wr1 - wr0) * t;
  }

  return solveRacingLineLUTCore(
    posX64,
    posY64,
    posZ64,
    halfWidthL,
    halfWidthR,
    actualDs,
    totalLength,
    cfg
  );
}

/**
 * Zero-object-allocation synchronous adapter for CourseSpline3D typed arrays.
 * Avoids allocating per-sample JS objects on 200 km stages while sharing the exact solver core.
 */
export function buildRacingLineLUTFromArrays(
  srcX: ArrayLike<number>,
  srcY: ArrayLike<number>,
  srcZ: ArrayLike<number>,
  srcHalfWidthL: ArrayLike<number>,
  srcHalfWidthR: ArrayLike<number>,
  srcStepM: number,
  config?: Partial<RacingLineConfig>
): RacingLineLUT {
  const cfg: RacingLineConfig = { ...DEFAULT_RACING_LINE_CONFIG, ...config };
  const rawCount = srcX.length;
  const targetDs = Math.max(0.5, cfg.ds);

  if (rawCount < 2) {
    const posX64 = new Float64Array(rawCount);
    const posY64 = new Float64Array(rawCount);
    const posZ64 = new Float64Array(rawCount);
    const wl = new Float32Array(rawCount);
    const wr = new Float32Array(rawCount);
    if (rawCount === 1) {
      posX64[0] = srcX[0];
      posY64[0] = srcY[0];
      posZ64[0] = srcZ[0];
      wl[0] = srcHalfWidthL[0];
      wr[0] = srcHalfWidthR[0];
    }
    return solveRacingLineLUTCore(posX64, posY64, posZ64, wl, wr, targetDs, 0, cfg);
  }

  const totalLength = (rawCount - 1) * srcStepM;

  // Fast path: source is already uniformly spaced at desired ds
  if (Math.abs(srcStepM - targetDs) < 1e-3) {
    const posX64 = srcX instanceof Float64Array ? srcX : Float64Array.from(srcX);
    const posY64 = srcY instanceof Float64Array ? srcY : Float64Array.from(srcY);
    const posZ64 = srcZ instanceof Float64Array ? srcZ : Float64Array.from(srcZ);
    const wl =
      srcHalfWidthL instanceof Float32Array ? new Float32Array(srcHalfWidthL) : Float32Array.from(srcHalfWidthL);
    const wr =
      srcHalfWidthR instanceof Float32Array ? new Float32Array(srcHalfWidthR) : Float32Array.from(srcHalfWidthR);
    return solveRacingLineLUTCore(posX64, posY64, posZ64, wl, wr, srcStepM, totalLength, cfg);
  }

  // Uniform resample along uniform source station distance
  const n = Math.max(2, Math.floor(totalLength / targetDs) + 1);
  const actualDs = totalLength / (n - 1);
  const invSrcStep = 1.0 / srcStepM;
  const maxSrcIdx = rawCount - 1;

  const posX64 = new Float64Array(n);
  const posY64 = new Float64Array(n);
  const posZ64 = new Float64Array(n);
  const wl = new Float32Array(n);
  const wr = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const fIdx = i === n - 1 ? maxSrcIdx : i * actualDs * invSrcStep;
    const i0 = fIdx < 0 ? 0 : fIdx >= maxSrcIdx ? maxSrcIdx : Math.floor(fIdx);
    const i1 = i0 < maxSrcIdx ? i0 + 1 : maxSrcIdx;
    const t = fIdx - i0;
    const invT = 1.0 - t;
    posX64[i] = srcX[i0] * invT + srcX[i1] * t;
    posY64[i] = srcY[i0] * invT + srcY[i1] * t;
    posZ64[i] = srcZ[i0] * invT + srcZ[i1] * t;
    wl[i] = srcHalfWidthL[i0] * invT + srcHalfWidthL[i1] * t;
    wr[i] = srcHalfWidthR[i0] * invT + srcHalfWidthR[i1] * t;
  }

  return solveRacingLineLUTCore(posX64, posY64, posZ64, wl, wr, actualDs, totalLength, cfg);
}

function sampleLinear(arr: Float32Array, s: number, invDs: number, maxIdx: number): number {
  const fIdx = s * invDs;
  if (fIdx <= 0) return arr[0];
  if (fIdx >= maxIdx) return arr[maxIdx];
  const i0 = fIdx | 0;
  const t = fIdx - i0;
  return arr[i0] * (1.0 - t) + arr[i0 + 1] * t;
}

/**
 * Zero-allocation per-rider hot-loop query using three speed-scaled horizons:
 *  - L_steer: lateral steering target horizon (6..28 m)
 *  - L_brake: feathered braking horizon (8..85 m)
 *  - L_link:  S-curve linkage & lateral demand horizon (25..85 m)
 *
 * Mutates `out` in-place and returns `out`. Performs zero heap allocations.
 */
export function sampleRacingLineGuidance(
  lut: RacingLineLUT,
  s: number,
  speedMs: number,
  riderDescendSkill: number,
  out: RacingLineGuidance,
  pedalStrikeAngleRad: number = DEFAULT_RACING_LINE_CONFIG.pedalStrikeAngleRad
): RacingLineGuidance {
  const n = lut.sampleCount;
  if (n === 0) {
    out.targetOffset = 0;
    out.maxCornerSpeed = DEFAULT_RACING_LINE_CONFIG.maxSpeedCap;
    out.blendLambda = 0;
    out.cornerCompression = 0;
    out.targetLeanRad = 0;
    out.outsideFootDown = false;
    out.turnDirection = 0;
    out.isSCurveLinked = false;
    out.steerLookaheadM = 6;
    out.brakeLookaheadM = 8;
    out.linkLookaheadM = 25;
    return out;
  }

  const maxIdx = n - 1;
  const ds = lut.ds;
  const invDs = 1.0 / ds;
  const totalLen = lut.totalLength;
  const sClamped = s < 0 ? 0 : s > totalLen ? totalLen : s;
  const v = speedMs > 1.0 ? speedMs : 1.0;

  // 1. Three speed-scaled lookahead horizons
  const lSteer = clamp(1.1 * v, 6.0, 28.0);
  const lBrake = clamp((v * v) / 7.5 + 0.45 * v, 8.0, 130.0);
  const lLink = clamp(5.5 * v, 68.0, 110.0);

  const iStartRaw = Math.floor(sClamped * invDs);
  const iStart = iStartRaw < 0 ? 0 : iStartRaw > maxIdx ? maxIdx : iStartRaw;
  const iLinkEndRaw = Math.ceil((sClamped + lLink) * invDs);
  const iLinkEnd = iLinkEndRaw < iStart ? iStart : iLinkEndRaw > maxIdx ? maxIdx : iLinkEndRaw;
  const iBrakeEndRaw = Math.ceil((sClamped + lBrake) * invDs);
  const iBrakeEnd = iBrakeEndRaw < iStart ? iStart : iBrakeEndRaw > maxIdx ? maxIdx : iBrakeEndRaw;

  // 2. Scan L_link horizon for peak curvature & opposite-sign S-curve linkage,
  //    plus a short trailing exit window for blendLambda so fast riders unwind smoothly along
  //    dFast past the apex instead of snapping back to dShort right as the road straightens.
  const curvArr = lut.curvature;
  let peakAbsKappa = 0;
  let peakAbsKappaForBlend = 0;
  let firstSign = 0;
  let firstSignLastIdx = -1;
  let isSCurveLinked = false;
  const maxLinkGapSteps = Math.ceil((3.0 * v) * invDs);
  const blendRampDistM = Math.min(22.0, lLink * 0.32);

  for (let i = iStart; i <= iLinkEnd; i++) {
    const k = curvArr[i];
    const ak = k < 0 ? -k : k;
    if (ak > peakAbsKappa) peakAbsKappa = ak;
    const distAhead = i * ds - sClamped;
    const farWeight =
      distAhead > lLink - blendRampDistM
        ? clamp((lLink - distAhead) / Math.max(1e-3, blendRampDistM), 0, 1)
        : 1.0;
    const weightedAk = ak * farWeight;
    if (weightedAk > peakAbsKappaForBlend) peakAbsKappaForBlend = weightedAk;
    if (ak > 0.008) {
      const sgn = k > 0 ? 1 : -1;
      if (firstSign === 0) {
        firstSign = sgn;
        firstSignLastIdx = i;
      } else if (sgn === firstSign) {
        firstSignLastIdx = i;
      } else if (i - firstSignLastIdx <= maxLinkGapSteps) {
        isSCurveLinked = true;
      }
    }
  }

  const lExitTrail = clamp(2.8 * v, 28.0, 52.0);
  const exitRampDistM = Math.min(18.0, lExitTrail * 0.42);
  const iTrailStartRaw = Math.floor((sClamped - lExitTrail) * invDs);
  const iTrailStart = iTrailStartRaw < 0 ? 0 : iTrailStartRaw > iStart ? iStart : iTrailStartRaw;
  for (let i = iTrailStart; i < iStart; i++) {
    const k = curvArr[i];
    const ak = k < 0 ? -k : k;
    const distBehind = sClamped - i * ds;
    const trailWeight =
      distBehind > lExitTrail - exitRampDistM
        ? clamp((lExitTrail - distBehind) / Math.max(1e-3, exitRampDistM), 0, 1)
        : 1.0;
    const weightedTrailAk = ak * trailWeight;
    if (weightedTrailAk > peakAbsKappaForBlend) peakAbsKappaForBlend = weightedTrailAk;
  }

  // 3. Speed & lateral-demand blend between shortest-path (dShort) and minimum-curvature (dFast).
  //    Slow climbs (<~22 km/h) stay driven by lateral-acceleration demand (favoring dShort), while
  //    moderate-to-fast riding (~22->34 km/h+) smoothly transitions onto dFast so 45 km/h rollers
  //    and gentle bends track the minimum-curvature ribbon instead of snapping onto the inside edge.
  const latDemand = (v * v * peakAbsKappaForBlend) / (lut.aLatMax > 1e-3 ? lut.aLatMax : 1e-3);
  const demandLambda = smoothstep(0.14, 0.42, latDemand);
  const speedLambda = smoothstep(4.5, 6.8, v);
  const localGrade = sampleLinear(lut.grade, sClamped, invDs, maxIdx);
  const flatDescentLambda = smoothstep(0.035, 0.015, localGrade) * smoothstep(3.5, 5.5, v);
  const lambda = Math.max(demandLambda, speedLambda, flatDescentLambda);
  const invLambda = 1.0 - lambda;

  // 4. Lateral target at s + L_steer
  const sSteer = sClamped + lSteer > totalLen ? totalLen : sClamped + lSteer;
  const dShortSteer = sampleLinear(lut.dShort, sSteer, invDs, maxIdx);
  const dFastSteer = sampleLinear(lut.dFast, sSteer, invDs, maxIdx);
  const targetOffset = invLambda * dShortSteer + lambda * dFastSteer;

  // 5. Feathered braking target across [iStart .. iBrakeEnd]
  const vShortArr = lut.maxSpeedShort;
  const vFastArr = lut.maxSpeedFast;
  let minAllowedSpeed = invLambda * vShortArr[iStart] + lambda * vFastArr[iStart];
  for (let i = iStart + 1; i <= iBrakeEnd; i++) {
    const vBlended = invLambda * vShortArr[i] + lambda * vFastArr[i];
    if (vBlended < minAllowedSpeed) {
      minAllowedSpeed = vBlended;
    }
  }
  const skill = riderDescendSkill > 0.5 ? riderDescendSkill : 0.5;
  const maxCornerSpeed = minAllowedSpeed * skill;

  // 6. Current station effective curvature, bike lean, outside-foot-down & pack compression
  const kShortNow = sampleLinear(lut.kappaShort, sClamped, invDs, maxIdx);
  const kFastNow = sampleLinear(lut.kappaFast, sClamped, invDs, maxIdx);
  const kEffNow = invLambda * kShortNow + lambda * kFastNow;

  const rawLean = Math.atan((v * v * kEffNow) / GRAVITY);
  const targetLeanRad = clamp(rawLean, -0.65, 0.65);
  const absLean = targetLeanRad < 0 ? -targetLeanRad : targetLeanRad;
  const cornerCompression = smoothstep(0.006, 0.030, peakAbsKappa);
  const outsideFootDown = absLean >= pedalStrikeAngleRad;
  const turnDirection = kEffNow > 0.002 ? 1 : kEffNow < -0.002 ? -1 : 0;

  out.targetOffset = targetOffset;
  out.maxCornerSpeed = maxCornerSpeed;
  out.blendLambda = lambda;
  out.cornerCompression = cornerCompression;
  out.targetLeanRad = targetLeanRad;
  out.outsideFootDown = outsideFootDown;
  out.turnDirection = turnDirection;
  out.isSCurveLinked = isSCurveLinked;
  out.steerLookaheadM = lSteer;
  out.brakeLookaheadM = lBrake;
  out.linkLookaheadM = lLink;

  return out;
}
