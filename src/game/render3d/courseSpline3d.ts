/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import { getElevationAtDistance } from '../track.ts';

export const DEFAULT_SPLINE_STEP_METERS = 2.5;
export const DEFAULT_LEAD_IN_METERS = 150;
export const DEFAULT_LEAD_OUT_METERS = 200;

const METERS_PER_DEGREE_LAT = 111194.92664455873;
const DEG_TO_RAD = Math.PI / 180;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type RoadOverlapType3D = 'none' | 'same-dir' | 'opposite-dir' | 'crossing';

export interface TurnaroundBulb3D {
  x: number;
  y: number;
  z: number;
  radiusM: number;
  distM: number;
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

interface FittedPlanarCurve {
  x: Float64Array;
  z: Float64Array;
  cumS: Float64Array;
  totalLenM: number;
}

/**
 * Eliminates faceted GPX/geo polygonal chord corners before spline fitting:
 *   1. Arc-length resamples raw (x, z) polyline to uniform ~6m spacing.
 *   2. Runs 6 passes of corner-rounding [0.25, 0.5, 0.25] filtering (endpoints pinned).
 *   3. Fits a Three.js centripetal CatmullRomCurve3 and fast-samples its arc length in O(N).
 */
function fitSmoothCentripetalPolylineXZ(
  rawX: Float64Array,
  rawZ: Float64Array,
  rawCount: number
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

  // Step 1: Arc-length resample to uniform ~6m control spacing
  const resampleCount = Math.max(2, Math.round(totalRawLenM / 6.0) + 1);
  const resX = new Float64Array(resampleCount);
  const resZ = new Float64Array(resampleCount);
  let cursor = 0;
  for (let i = 0; i < resampleCount; i++) {
    const targetS =
      i === resampleCount - 1 ? totalRawLenM : (i / (resampleCount - 1)) * totalRawLenM;
    while (cursor < rawCount - 2 && rawCumS[cursor + 1] < targetS) {
      cursor++;
    }
    const nextIdx = Math.min(rawCount - 1, cursor + 1);
    const s0 = rawCumS[cursor];
    const s1 = rawCumS[nextIdx];
    const seg = s1 - s0;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
    resX[i] = rawX[cursor] + (rawX[nextIdx] - rawX[cursor]) * t;
    resZ[i] = rawZ[cursor] + (rawZ[nextIdx] - rawZ[cursor]) * t;
  }

  // Step 2: 6 passes of corner-rounding Chaikin/Gaussian [0.25, 0.5, 0.25] filtering
  smoothArrayInPlace(resX, 0, resampleCount - 1, 6);
  smoothArrayInPlace(resZ, 0, resampleCount - 1, 6);

  // Step 3: Centripetal Catmull-Rom curve evaluated directly in O(N)
  const controlPts: THREE.Vector3[] = new Array(resampleCount);
  for (let i = 0; i < resampleCount; i++) {
    controlPts[i] = new THREE.Vector3(resX[i], 0, resZ[i]);
  }
  const curve = new THREE.CatmullRomCurve3(controlPts, false, 'centripetal');
  const denseCount = Math.max(resampleCount * 3, Math.ceil(totalRawLenM / 2.0) + 1);
  const denseX = new Float64Array(denseCount);
  const denseZ = new Float64Array(denseCount);
  const denseCumS = new Float64Array(denseCount);
  const tmpPt = new THREE.Vector3();

  for (let j = 0; j < denseCount; j++) {
    const u = j === denseCount - 1 ? 1 : j / (denseCount - 1);
    curve.getPoint(u, tmpPt);
    denseX[j] = tmpPt.x;
    denseZ[j] = tmpPt.z;
    if (j > 0) {
      denseCumS[j] =
        denseCumS[j - 1] + Math.hypot(denseX[j] - denseX[j - 1], denseZ[j] - denseZ[j - 1]);
    }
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

    // Verify entry and exit chords actually double back within 16m horizontally (dead-end reversal vs wide mountain switchback)
    const neckGap = Math.hypot(
      xArr[idx + chordSteps] - xArr[idx - chordSteps],
      zArr[idx + chordSteps] - zArr[idx - chordSteps]
    );
    if (neckGap > 16.0) continue;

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

/**
 * Fits a smooth centripetal polyline across each leg between pinned 180° reversal vertices
 * so downstream `distM` stays 100% synchronized with original course distances.
 */
function smoothPolylineBetweenReversals(
  xArr: Float64Array,
  zArr: Float64Array,
  startIdx: number,
  endIdx: number,
  stepM: number,
  reversals: ReversalCandidate[]
): void {
  const legBounds: number[] = [startIdx];
  for (let i = 0; i < reversals.length; i++) {
    const rIdx = reversals[i].sampleIdx;
    if (rIdx > legBounds[legBounds.length - 1] + 4 && rIdx < endIdx - 4) {
      legBounds.push(rIdx);
    }
  }
  legBounds.push(endIdx);

  for (let leg = 0; leg < legBounds.length - 1; leg++) {
    const sIdx = legBounds[leg];
    const eIdx = legBounds[leg + 1];
    const legCount = eIdx - sIdx + 1;
    if (legCount < 4) continue;

    const rawX = new Float64Array(legCount);
    const rawZ = new Float64Array(legCount);
    for (let i = 0; i < legCount; i++) {
      rawX[i] = xArr[sIdx + i];
      rawZ[i] = zArr[sIdx + i];
    }

    const fitted = fitSmoothCentripetalPolylineXZ(rawX, rawZ, legCount);
    const fittedLen = fitted.cumS.length;
    const totalLegCurveLenM = fitted.totalLenM;
    if (totalLegCurveLenM <= 1e-3) continue;

    let cursor = 0;
    for (let i = 0; i < legCount; i++) {
      const frac = i === legCount - 1 ? 1 : i / (legCount - 1);
      const targetS = frac * totalLegCurveLenM;
      while (cursor < fittedLen - 2 && fitted.cumS[cursor + 1] < targetS) {
        cursor++;
      }
      const nextIdx = Math.min(fittedLen - 1, cursor + 1);
      const s0 = fitted.cumS[cursor];
      const s1 = fitted.cumS[nextIdx];
      const seg = s1 - s0;
      const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
      xArr[sIdx + i] = fitted.x[cursor] + (fitted.x[nextIdx] - fitted.x[cursor]) * t;
      zArr[sIdx + i] = fitted.z[cursor] + (fitted.z[nextIdx] - fitted.z[cursor]) * t;
    }

    smoothArrayInPlace(xArr, sIdx, eIdx, 1);
    smoothArrayInPlace(zArr, sIdx, eIdx, 1);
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

  // Step 1: Sample raw planar coordinates directly at each sample's exact `courseD`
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

  // Step 2: Detect 180° dead-end reversals BEFORE spline smoothing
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

  // Step 3: Fit smooth centripetal curves on each leg between reversals so downstream distM never drifts
  smoothPolylineBetweenReversals(
    outX,
    outZ,
    offset,
    offset + coreCount - 1,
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

  smoothPolylineBetweenReversals(
    outX,
    outZ,
    offset,
    offset + coreCount - 1,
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

  private readonly originLat: number;
  private readonly originLon: number;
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

  private readonly overlapTypeArr: Uint8Array;
  private readonly isCanonicalPassArr: Uint8Array;
  private readonly canonicalSampleIdxArr: Int32Array;
  private readonly canonicalFIdxArr: Float32Array;
  private readonly canonicalSnapWeightArr: Float32Array;
  private readonly twoWayBlendArr: Float32Array;
  private readonly crossingSecondaryLiftArr: Float32Array;
  private readonly distToNearestCrossingArr: Float32Array;
  private readonly crossingWorldPoints: Array<{ x: number; z: number }> = [];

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

  constructor(course: CourseRoute, options: CourseSplineOptions = {}) {
    this.courseId = course.id;
    const stepM = Math.max(1, options.stepMeters ?? DEFAULT_SPLINE_STEP_METERS);
    const leadInM = Math.max(0, Math.round((options.leadInMeters ?? DEFAULT_LEAD_IN_METERS) / stepM) * stepM);
    const leadOutM = Math.max(0, Math.round((options.leadOutMeters ?? DEFAULT_LEAD_OUT_METERS) / stepM) * stepM);

    const rawTotalM = Math.max(100, (course.totalDistanceKm || 10) * 1000);
    const leadInSamples = Math.round(leadInM / stepM);
    const coreSamples = Math.max(2, Math.ceil(rawTotalM / stepM) + 1);
    const leadOutSamples = Math.round(leadOutM / stepM);

    this.stepM = stepM;
    this.totalDistanceM = rawTotalM;
    this.leadInM = leadInSamples * stepM;
    this.leadOutM = leadOutSamples * stepM;
    this.minDistM = -this.leadInM;
    this.sampleCount = leadInSamples + coreSamples + leadOutSamples;
    this.maxDistM = this.minDistM + (this.sampleCount - 1) * stepM;

    const baseEle = getElevationAtDistance(0, course);
    this.baseElevationM = Number.isFinite(baseEle) ? baseEle : 0;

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

    // 1. Sample elevation profile across the core course [0 .. totalDistanceM] + gentle window pass
    const coreStart = leadInSamples;
    const coreEnd = leadInSamples + coreSamples - 1;
    for (let i = 0; i < coreSamples; i++) {
      const distM = Math.min(rawTotalM, i * stepM);
      const ele = getElevationAtDistance(distM, course);
      this.posY[coreStart + i] = (Number.isFinite(ele) ? ele : this.baseElevationM) - this.baseElevationM;
    }
    const elevPasses = Math.max(4, Math.round(25 / stepM));
    smoothArrayInPlace(this.posY, coreStart, coreEnd, elevPasses);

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
        this.posX,
        this.posZ,
        coreStart,
        detectedReversals
      );
    }
    if (!geoParams && Array.isArray(course.geoPoints) && course.geoPoints.length >= 2) {
      geoParams = projectGeoPointsSpine(
        course.geoPoints,
        rawTotalM,
        coreSamples,
        stepM,
        this.posX,
        this.posZ,
        coreStart,
        detectedReversals
      );
    }
    if (!geoParams) {
      generateSyntheticCurves(
        course,
        rawTotalM,
        coreSamples,
        stepM,
        this.posY,
        this.posX,
        this.posZ,
        coreStart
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
        this.posX,
        this.posY,
        this.posZ,
        coreStart,
        coreEnd,
        stepM,
        detectedReversals
      );
      for (let i = 0; i < bulbs.length; i++) {
        this.turnaroundBulbs.push(bulbs[i]);
      }
    }

    // 2C. Classify self-overlaps using spatial hash and snap secondary passes onto canonical centerline & altitude
    this.classifyAndSnapOverlaps(coreStart, coreEnd, stepM);

    // 3. Extend clean tangential lead-in before KM 0 and lead-out past Finish
    const tanLookSteps = Math.max(2, Math.round(15 / stepM));
    const elevLookSteps = Math.max(2, Math.round(25 / stepM));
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

    // 4. Precompute orthonormal Frenet-like road frames across dense samples via central differences
    this.computeFramesAndCurvature(stepM);

    // 5. Enforce exact canonical / anti-canonical tangents & right vectors on fully snapped secondary spans
    this.alignSnappedSecondaryFrames(coreStart, coreEnd);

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

    const minCourseSepSteps = Math.ceil(60.0 / stepM);
    const maxHorizDistM = 11.0;
    const maxHorizDistSq = maxHorizDistM * maxHorizDistM;
    const bulbProtectM = 24.0;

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
            if (Math.abs(j - i) <= minCourseSepSteps) continue;
            if (isInTurnaroundBulb(j)) continue;

            const ddx = this.posX[j] - xi;
            const ddz = this.posZ[j] - zi;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq > maxHorizDistSq) continue;

            const dot = txi * htx[j] + tzi * htz[j];
            if (Math.abs(dot) > 0.5) {
              if (j < i) {
                // Prefer canonical earlier passes so 3+ pass circuits all reference Pass 1
                const candIdx =
                  this.isCanonicalPassArr[j] === 0 && this.canonicalSampleIdxArr[j] >= coreStart
                    ? this.canonicalSampleIdxArr[j]
                    : j;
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

    // Snap contiguous secondary ('same-dir' and 'opposite-dir') spans onto canonical centerline & altitude
    // with a smooth ~25m cosine entry/exit ramp where the span diverges inside the course.
    const rampSteps = Math.max(2, Math.round(25.0 / stepM));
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

      const rampAtEntry = sStart > coreStart + 2;
      const rampAtExit = sEnd < coreEnd - 2;

      for (let i = sStart; i <= sEnd; i++) {
        const hintIdx = this.canonicalSampleIdxArr[i];
        const fCan = projectOntoCanonical(origX[i], origZ[i], hintIdx);
        this.canonicalFIdxArr[i] = fCan;

        let weight = 1.0;
        if (rampAtEntry && i - sStart < rampSteps) {
          const u = (i - sStart + 1) / (rampSteps + 1);
          weight = Math.min(weight, 0.5 * (1 - Math.cos(Math.PI * u)));
        }
        if (rampAtExit && sEnd - i < rampSteps) {
          const u = (sEnd - i + 1) / (rampSteps + 1);
          weight = Math.min(weight, 0.5 * (1 - Math.cos(Math.PI * u)));
        }
        this.canonicalSnapWeightArr[i] = weight;

        const canX = sampleOrigAtFIdx(origX, fCan);
        const canY = sampleOrigAtFIdx(origY, fCan);
        const canZ = sampleOrigAtFIdx(origZ, fCan);

        this.posX[i] = origX[i] + (canX - origX[i]) * weight;
        this.posY[i] = origY[i] + (canY - origY[i]) * weight;
        this.posZ[i] = origZ[i] + (canZ - origZ[i]) * weight;
      }

      sStart = sEnd + 1;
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

  private computeFramesAndCurvature(stepM: number): void {
    for (let i = 0; i < this.sampleCount; i++) {
      const prev = Math.max(0, i - 1);
      const next = Math.min(this.sampleCount - 1, i + 1);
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

      const spanM = Math.max(stepM, (next - prev) * stepM);
      const grade = horizLen > 1e-4 ? dy / horizLen : dy / spanM;
      this.gradeArr[i] = Math.max(-0.25, Math.min(0.25, grade));
    }
    smoothGaussian5TapInPlace(this.gradeArr, 2);

    // Compute signed macro-curvature across a wide ±35m chord (rad/m; positive = right turn, negative = left)
    const rawCurvature = new Float64Array(this.sampleCount);
    const chordHalfM = 35;
    const chordHalfIdx = chordHalfM / stepM;
    const lastIdx = this.sampleCount - 1;

    const sampleCoordAtFIdx = (arr: Float64Array, fIdx: number): number => {
      const clamped = fIdx < 0 ? 0 : fIdx > lastIdx ? lastIdx : fIdx;
      const a = Math.floor(clamped);
      const b = a < lastIdx ? a + 1 : lastIdx;
      const frac = clamped - a;
      return arr[a] * (1 - frac) + arr[b] * frac;
    };

    for (let i = 0; i < this.sampleCount; i++) {
      const backF = Math.max(0, i - chordHalfIdx);
      const aheadF = Math.min(lastIdx, i + chordHalfIdx);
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
   * Allocation-free road frame lookup at any course distance `distM` (including lead-in/lead-out)
   * with lateral offset `laneOffsetM` in meters (+ = right of centerline, - = left).
   */
  public sampleRoadFrame(distM: number, laneOffsetM: number, outFrame: RoadFrame3D): RoadFrame3D {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const fIdx = (clamped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    const invT = 1 - t;
    const nearestIdx = t < 0.5 ? i0 : i1;

    const px = this.posX[i0] * invT + this.posX[i1] * t;
    const py = this.posY[i0] * invT + this.posY[i1] * t;
    const pz = this.posZ[i0] * invT + this.posZ[i1] * t;

    let tx = this.tanX[i0] * invT + this.tanX[i1] * t;
    let ty = this.tanY[i0] * invT + this.tanY[i1] * t;
    let tz = this.tanZ[i0] * invT + this.tanZ[i1] * t;
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    let rx = this.rightX[i0] * invT + this.rightX[i1] * t;
    let rz = this.rightZ[i0] * invT + this.rightZ[i1] * t;
    const rLen = Math.hypot(rx, rz) || 1;
    rx /= rLen;
    rz /= rLen;

    // Re-orthogonalize surface normal from interpolated right & tangent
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
   * Fast O(1) scalar two-way lane split blend (`0.0` normal road -> `1.0` inside opposite-dir spans).
   */
  public sampleTwoWayBlend(distM: number): number {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const fIdx = (clamped - this.minDistM) / this.stepM;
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
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const idx = Math.round((clamped - this.minDistM) / this.stepM);
    return this.getSampleOverlapType(idx);
  }

  public isSampleCanonical(sampleIdx: number): boolean {
    const clamped = Math.max(0, Math.min(this.sampleCount - 1, sampleIdx));
    return this.isCanonicalPassArr[clamped] === 1;
  }

  public isCanonicalAtDistance(distM: number): boolean {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const idx = Math.round((clamped - this.minDistM) / this.stepM);
    return this.isSampleCanonical(idx);
  }

  /**
   * Returns true when `distM` lies inside a secondary `'same-dir'` or `'opposite-dir'`
   * span that has completed its entry merge ramp (`canonicalSnapWeight >= 0.96`) so its
   * duplicate tarmac/verge triangles can be safely omitted.
   */
  public isFullySnappedSecondaryAtDistance(distM: number): boolean {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const idx = Math.max(
      0,
      Math.min(this.sampleCount - 1, Math.round((clamped - this.minDistM) / this.stepM))
    );
    return this.isCanonicalPassArr[idx] === 0 && this.canonicalSnapWeightArr[idx] >= 0.96;
  }

  public getCrossingSecondaryLiftAtDistance(distM: number): number {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const fIdx = (clamped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.crossingSecondaryLiftArr[i0] * (1 - t) + this.crossingSecondaryLiftArr[i1] * t;
  }

  public isNearCrossingAtDistance(distM: number, radiusM = 12.0): boolean {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const idx = Math.max(0, Math.min(this.sampleCount - 1, Math.round((clamped - this.minDistM) / this.stepM)));
    return this.distToNearestCrossingArr[idx] <= radiusM;
  }

  /**
   * Returns true if world position `(x, z)` falls within `clearanceM` of any `'crossing'` junction
   * or inside any turnaround bulb pad (`radiusM + 4.5m` + margin).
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
    return false;
  }

  /**
   * Fast O(1) scalar signed curvature lookup without full frame vector normalization.
   */
  public sampleCurvature(distM: number): number {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const fIdx = (clamped - this.minDistM) / this.stepM;
    const maxIdx = this.sampleCount - 1;
    const i0 = Math.min(maxIdx, Math.max(0, Math.floor(fIdx)));
    const i1 = Math.min(maxIdx, i0 + 1);
    const t = fIdx - i0;
    return this.curvatureArr[i0] * (1 - t) + this.curvatureArr[i1] * t;
  }

  /**
   * Fast O(1) scalar road grade lookup without full frame vector normalization.
   */
  public sampleGrade(distM: number): number {
    const clamped = Math.max(this.minDistM, Math.min(this.maxDistM, distM));
    const fIdx = (clamped - this.minDistM) / this.stepM;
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
