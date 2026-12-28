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

  // 1. Fused pass: copy Float32 positions, compute up-locked right vectors, raw grade,
  //    centerline Float64 curvature (skipping atan2 on straight segments), and active bend spans.
  const margin = Math.max(0, cfg.edgeMargin);
  const padSteps = Math.max(30, Math.ceil(70 / ds));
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

    // Check active bend / asymmetric-width trigger
    const ak = k < 0 ? -k : k;
    const wl = halfWidthL[i];
    const wr = halfWidthR[i];
    const widthAsym = wl - wr > 0.05 || wr - wl > 0.05;
    const widthGrad =
      Math.abs(wl - halfWidthL[i - 1]) > 0.02 || Math.abs(wr - halfWidthR[i - 1]) > 0.02;
    if (ak > 0.00045 || widthAsym || widthGrad) {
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
  const strideWide = Math.max(4, Math.round(22 / ds));
  const strideCoarse = Math.max(3, Math.round(14 / ds));
  const strideMed = Math.max(2, Math.round(7 / ds));
  const localCap = maxSpanLen + strideWide * 2 + 16;

  const qxLocal = new Float64Array(localCap);
  const qzLocal = new Float64Array(localCap);
  const scratchLocal = new Float32Array(localCap);
  const minDLocal = new Float32Array(localCap);
  const maxDLocal = new Float32Array(localCap);
  const minDShortLocal = new Float32Array(localCap);
  const maxDShortLocal = new Float32Array(localCap);
  const prevOffLocal = new Float32Array(localCap);
  const yOffLocal = new Float32Array(localCap);
  const curKappaLocal = new Float32Array(localCap);

  const shortStages: ReadonlyArray<readonly [number, number]> = [
    [4, 14],
    [2, 10],
  ];
  const fastStages: ReadonlyArray<readonly [number, number]> = [
    [strideWide, 14],
    [strideCoarse, 14],
    [strideMed, 14],
    [1, 22],
  ];
  const invDs = 1.0 / ds;

  // 2. Solve each active bend span completely in L1 cache (smooth grade/curv -> dShort -> dFast -> late apex -> kappa)
  for (let sp = 0; sp < spanCount; sp += 2) {
    const sStart = activeSpans[sp];
    const sEnd = activeSpans[sp + 1];
    const padStart = sStart - strideWide > 0 ? sStart - strideWide : 0;
    const padEnd = sEnd + strideWide < n - 1 ? sEnd + strideWide : n - 1;

    // Smooth grade & curvature within span (two passes diffuse localized GPX kinks cleanly)
    gaussianSmooth5Range(grade, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(curvature, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(curvature, sStart, sEnd, scratchLocal);

    // Local bounds for this span (indexed by i - padStart)
    for (let i = padStart; i <= padEnd; i++) {
      const li = i - padStart;
      let bLo = -halfWidthL[i] + margin;
      let bHi = halfWidthR[i] - margin;
      if (bLo > bHi) {
        const mid = 0.5 * (bLo + bHi);
        bLo = mid;
        bHi = mid;
      }
      minDLocal[li] = bLo;
      maxDLocal[li] = bHi;

      let sLo = bLo;
      let sHi = bHi;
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

      const initOff = clamp(0, bLo, bHi);
      dShort[i] = clamp(initOff, sLo, sHi);
      dFast[i] = initOff;
    }

    // 2A. Shortest-path `dShort`: 2nd-order in-place Gauss-Seidel chord relaxation
    for (let stg = 0; stg < shortStages.length; stg++) {
      const h = shortStages[stg][0];
      const iters = shortStages[stg][1];
      if (sEnd - sStart < 2 * h + 1) continue;

      const qStart = sStart - h > 0 ? sStart - h : 0;
      const qEnd = sEnd + h < n - 1 ? sEnd + h : n - 1;
      const loopStart = sStart > h ? sStart : h;
      const loopEnd = sEnd < n - 1 - h ? sEnd : n - 1 - h;

      for (let i = qStart; i <= qEnd; i++) {
        const qi = i - qStart;
        const d = dShort[i];
        qxLocal[qi] = posX64[i] + d * rightX[i];
        qzLocal[qi] = posZ64[i] + d * rightZ[i];
      }
      for (let it = 0; it < iters; it++) {
        for (let i = loopStart; i <= loopEnd; i++) {
          const qi = i - qStart;
          const li = i - padStart;
          const rx = rightX[i];
          const rz = rightZ[i];
          const midX = 0.5 * (qxLocal[qi - h] + qxLocal[qi + h]);
          const midZ = 0.5 * (qzLocal[qi - h] + qzLocal[qi + h]);
          const delta = (midX - qxLocal[qi]) * rx + (midZ - qzLocal[qi]) * rz;
          let cand = dShort[i] + 0.65 * delta;
          const lo = minDShortLocal[li];
          const hi = maxDShortLocal[li];
          if (cand < lo) cand = lo;
          else if (cand > hi) cand = hi;
          dShort[i] = cand;
          qxLocal[qi] = posX64[i] + cand * rx;
          qzLocal[qi] = posZ64[i] + cand * rz;
        }
        if (sStart === 1) {
          const edgeVal = dShort[loopStart];
          for (let j = 0; j < loopStart; j++) {
            dShort[j] = edgeVal;
            if (j >= qStart && j <= qEnd) {
              const qj = j - qStart;
              qxLocal[qj] = posX64[j] + edgeVal * rightX[j];
              qzLocal[qj] = posZ64[j] + edgeVal * rightZ[j];
            }
          }
        }
        if (sEnd === n - 2) {
          const edgeVal = dShort[loopEnd];
          for (let j = loopEnd + 1; j < n; j++) {
            dShort[j] = edgeVal;
            if (j >= qStart && j <= qEnd) {
              const qj = j - qStart;
              qxLocal[qj] = posX64[j] + edgeVal * rightX[j];
              qzLocal[qj] = posZ64[j] + edgeVal * rightZ[j];
            }
          }
        }
      }
    }
    if (sStart === 1) dShort[0] = dShort[1];
    if (sEnd === n - 2) dShort[n - 1] = dShort[n - 2];
    gaussianSmooth5Range(dShort, sStart, sEnd, scratchLocal);
    for (let i = sStart; i <= sEnd; i++) {
      const li = i - padStart;
      dShort[i] = clamp(dShort[i], minDShortLocal[li], maxDShortLocal[li]);
    }
    if (sStart === 1) dShort[0] = dShort[1];
    if (sEnd === n - 2) dShort[n - 1] = dShort[n - 2];

    // 2B. Minimum-curvature `dFast`: multi-scale projected FISTA biharmonic solver
    for (let stg = 0; stg < fastStages.length; stg++) {
      const h = fastStages[stg][0];
      const passes = fastStages[stg][1];
      if (sEnd - sStart < 2 * h + 1) continue;

      const L = h * ds;
      const L2 = L * L;
      const invL2 = 1.0 / L2;
      const alpha = (L2 * L2) / 22.0;
      let tNest = 1.0;

      for (let i = padStart; i <= padEnd; i++) {
        const li = i - padStart;
        const v = dFast[i];
        prevOffLocal[li] = v;
        yOffLocal[li] = v;
        curKappaLocal[li] = 0;
      }

      for (let pass = 0; pass < passes; pass++) {
        // Natural zero-slope Neumann boundary when bend touches course endpoints (e.g. closed loops)
        if (sStart === 1) {
          yOffLocal[0] = yOffLocal[1];
        }
        if (sEnd === n - 2) {
          yOffLocal[padEnd - padStart] = yOffLocal[sEnd - padStart];
        }

        for (let i = sStart; i <= sEnd; i++) {
          const li = i - padStart;
          const iM1 = i - h >= padStart ? i - h : padStart;
          const iP1 = i + h <= padEnd ? i + h : padEnd;
          const kr = curvature[i];
          const o = yOffLocal[li];
          let d = 1.0 - kr * o;
          if (d < 0.45) d = 0.45;
          const oDD = (yOffLocal[iM1 - padStart] - 2.0 * o + yOffLocal[iP1 - padStart]) * invL2;
          curKappaLocal[li] = (kr * d + oDD) / (d * d);
        }
        if (sStart === 1) curKappaLocal[0] = curKappaLocal[1];
        if (sEnd === n - 2) curKappaLocal[padEnd - padStart] = curKappaLocal[sEnd - padStart];

        let restartDot = 0;
        for (let i = sStart; i <= sEnd; i++) {
          const li = i - padStart;
          const iM1 = i - h >= padStart ? i - h : padStart;
          const iP1 = i + h <= padEnd ? i + h : padEnd;
          const lM = iM1 - padStart;
          const lP = iP1 - padStart;

          let d = 1.0 - curvature[i] * yOffLocal[li];
          if (d < 0.45) d = 0.45;
          let dM = 1.0 - curvature[iM1] * yOffLocal[lM];
          if (dM < 0.45) dM = 0.45;
          let dP = 1.0 - curvature[iP1] * yOffLocal[lP];
          if (dP < 0.45) dP = 0.45;

          const grad =
            (curKappaLocal[lM] / (dM * dM) -
              (2.0 * curKappaLocal[li]) / (d * d) +
              curKappaLocal[lP] / (dP * dP)) *
            invL2;

          let dMin = dM < d ? dM : d;
          if (dP < dMin) dMin = dP;
          const dScale = dMin < 1.0 ? dMin : 1.0;
          const dScale2 = dScale * dScale;
          let cand = yOffLocal[li] - alpha * dScale2 * dScale2 * grad;

          const lo = minDLocal[li];
          const hi = maxDLocal[li];
          if (cand < lo) cand = lo;
          else if (cand > hi) cand = hi;

          const oldO = dFast[i];
          restartDot += (yOffLocal[li] - cand) * (cand - oldO);
          prevOffLocal[li] = oldO;
          dFast[i] = cand;
        }
        if (sStart === 1) dFast[0] = dFast[1];
        if (sEnd === n - 2) dFast[n - 1] = dFast[n - 2];

        if (restartDot > 0) {
          tNest = 1.0;
          for (let i = sStart; i <= sEnd; i++) {
            yOffLocal[i - padStart] = dFast[i];
          }
        } else {
          const tNext = 0.5 * (1.0 + Math.sqrt(1.0 + 4.0 * tNest * tNest));
          const beta = Math.min(0.90, (tNest - 1.0) / tNext);
          tNest = tNext;
          for (let i = sStart; i <= sEnd; i++) {
            const li = i - padStart;
            let extrap = dFast[i] + beta * (dFast[i] - prevOffLocal[li]);
            const lo = minDLocal[li];
            const hi = maxDLocal[li];
            if (extrap < lo) extrap = lo;
            else if (extrap > hi) extrap = hi;
            yOffLocal[li] = extrap;
          }
        }
      }
    }

    if (sStart === 1) dFast[0] = dFast[1];
    if (sEnd === n - 2) dFast[n - 1] = dFast[n - 2];
    gaussianSmooth5Range(dFast, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(dFast, sStart, sEnd, scratchLocal);
    for (let i = sStart; i <= sEnd; i++) {
      const li = i - padStart;
      dFast[i] = clamp(dFast[i], minDLocal[li], maxDLocal[li]);
    }
    if (sStart === 1) dFast[0] = dFast[1];
    if (sEnd === n - 2) dFast[n - 1] = dFast[n - 2];

    // 2C. Subtle downhill late-apex shift (up to 3.0m backward lookup on descents)
    for (let i = padStart; i <= padEnd; i++) {
      scratchLocal[i - padStart] = dFast[i];
    }
    for (let i = sStart; i <= sEnd; i++) {
      const g = grade[i];
      if (g < -0.005) {
        const shiftM = clamp(-g * 30.0, 0.0, 3.0);
        const srcF = i - shiftM * invDs;
        const clampedF = srcF < padStart ? padStart : srcF > padEnd ? padEnd : srcF;
        const i0 = Math.floor(clampedF);
        const i1 = i0 < padEnd ? i0 + 1 : padEnd;
        const frac = clampedF - i0;
        const shifted =
          scratchLocal[i0 - padStart] * (1.0 - frac) + scratchLocal[i1 - padStart] * frac;
        const li = i - padStart;
        dFast[i] = clamp(shifted, minDLocal[li], maxDLocal[li]);
      }
    }
    if (sStart === 1) dFast[0] = dFast[1];
    if (sEnd === n - 2) dFast[n - 1] = dFast[n - 2];

    // 2D. Effective curvature along dShort and dFast within span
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
    gaussianSmooth5Range(kappaShort, sStart, sEnd, scratchLocal);
    if (sStart === 1) kappaShort[0] = kappaShort[1];
    if (sEnd === n - 2) kappaShort[n - 1] = kappaShort[n - 2];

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
    gaussianSmooth5Range(kappaFast, sStart, sEnd, scratchLocal);
    gaussianSmooth5Range(kappaFast, sStart, sEnd, scratchLocal);
    if (sStart === 1) kappaFast[0] = kappaFast[1];
    if (sEnd === n - 2) kappaFast[n - 1] = kappaFast[n - 2];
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

  // 3. Speed-dependent blend between shortest-path (dShort) and minimum-curvature (dFast)
  const latDemand = (v * v * peakAbsKappaForBlend) / (lut.aLatMax > 1e-3 ? lut.aLatMax : 1e-3);
  const lambda = smoothstep(0.14, 0.42, latDemand);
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
