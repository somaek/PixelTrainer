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

export interface RoadFrame3D {
  position: Vec3;
  tangent: Vec3;
  right: Vec3;
  up: Vec3;
  grade: number;
  curvature: number;
}

export function createRoadFrame3D(): RoadFrame3D {
  return {
    position: { x: 0, y: 0, z: 0 },
    tangent: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
    grade: 0,
    curvature: 0,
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
function smoothGaussian5TapInPlace(arr: Float64Array, passes: number): void {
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

function projectGpxTrackPoints(
  trackPoints: GpxTrackPoint[],
  courseTotalM: number,
  singleLapM: number | null,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number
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

  const rawX = new Float64Array(planar.length);
  const rawZ = new Float64Array(planar.length);
  for (let i = 0; i < planar.length; i++) {
    rawX[i] = planar[i].x;
    rawZ[i] = planar[i].z;
  }
  const fitted = fitSmoothCentripetalPolylineXZ(rawX, rawZ, planar.length);
  const fittedLen = fitted.cumS.length;
  const totalCurveLenM = fitted.totalLenM;

  const wrapLapM =
    singleLapM && singleLapM > 100 && courseTotalM > gpxSpanM * 1.15
      ? Math.min(gpxSpanM, singleLapM)
      : courseTotalM > gpxSpanM * 1.15
      ? gpxSpanM
      : null;

  let cursor = 0;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    let frac: number;
    if (wrapLapM !== null) {
      const wrapped = courseD >= courseTotalM ? wrapLapM : courseD % wrapLapM;
      frac = gpxSpanM > 1e-6 ? Math.max(0, Math.min(1, wrapped / gpxSpanM)) : 0;
    } else {
      frac = courseTotalM > 0 ? Math.max(0, Math.min(1, courseD / courseTotalM)) : 0;
    }
    const targetS = frac * totalCurveLenM;
    if (i > 0 && targetS < fitted.cumS[cursor]) {
      cursor = 0;
    }

    while (cursor < fittedLen - 2 && fitted.cumS[cursor + 1] < targetS) {
      cursor++;
    }
    const nextIdx = Math.min(fittedLen - 1, cursor + 1);
    const s0 = fitted.cumS[cursor];
    const s1 = fitted.cumS[nextIdx];
    const seg = s1 - s0;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;
    outX[offset + i] = fitted.x[cursor] + (fitted.x[nextIdx] - fitted.x[cursor]) * t;
    outZ[offset + i] = fitted.z[cursor] + (fitted.z[nextIdx] - fitted.z[cursor]) * t;
  }

  // Light final polish preserves smooth centripetal arcs while eliminating quantization noise.
  smoothArrayInPlace(outX, offset, offset + coreCount - 1, 1);
  smoothArrayInPlace(outZ, offset, offset + coreCount - 1, 1);
  return { originLat: lat0, originLon: lon0, meanLat, cosMeanLat: cosLat };
}

function projectGeoPointsSpine(
  geoPoints: [number, number][],
  courseTotalM: number,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number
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
  let totalPlanar = 0;

  for (let i = 0; i < valid.length; i++) {
    ctrlX[i] = (valid[i][1] - lon0) * METERS_PER_DEGREE_LAT * cosLat;
    ctrlZ[i] = -(valid[i][0] - lat0) * METERS_PER_DEGREE_LAT;
    if (i > 0) {
      totalPlanar += Math.hypot(ctrlX[i] - ctrlX[i - 1], ctrlZ[i] - ctrlZ[i - 1]);
    }
  }
  if (totalPlanar <= 10) return null;

  const fitted = fitSmoothCentripetalPolylineXZ(ctrlX, ctrlZ, valid.length);
  const fittedLen = fitted.cumS.length;
  const totalCurveLenM = fitted.totalLenM;

  let cursor = 0;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    const frac = courseTotalM > 0 ? Math.max(0, Math.min(1, courseD / courseTotalM)) : 0;
    const targetS = frac * totalCurveLenM;

    while (cursor < fittedLen - 2 && fitted.cumS[cursor + 1] < targetS) {
      cursor++;
    }
    const nextIdx = Math.min(fittedLen - 1, cursor + 1);
    const s0 = fitted.cumS[cursor];
    const s1 = fitted.cumS[nextIdx];
    const seg = s1 - s0;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetS - s0) / seg)) : 0;

    outX[offset + i] = fitted.x[cursor] + (fitted.x[nextIdx] - fitted.x[cursor]) * t;
    outZ[offset + i] = fitted.z[cursor] + (fitted.z[nextIdx] - fitted.z[cursor]) * t;
  }

  smoothArrayInPlace(outX, offset, offset + coreCount - 1, 1);
  smoothArrayInPlace(outZ, offset, offset + coreCount - 1, 1);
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

    // 1. Sample elevation profile across the core course [0 .. totalDistanceM] + gentle window pass
    const coreStart = leadInSamples;
    const coreEnd = leadInSamples + coreSamples - 1;
    for (let i = 0; i < coreSamples; i++) {
      const distM = Math.min(rawTotalM, i * stepM);
      const ele = getElevationAtDistance(distM, course);
      this.posY[coreStart + i] = (Number.isFinite(ele) ? ele : this.baseElevationM) - this.baseElevationM;
    }
    const elevPasses = Math.max(2, Math.round(15 / stepM));
    smoothArrayInPlace(this.posY, coreStart, coreEnd, elevPasses);

    // 2. Build planar (X, Z) path from GPX trackpoints, geoPoints spine, or deterministic synthetic curves
    const singleLapM =
      typeof course.singleLapDistanceKm === 'number' && course.singleLapDistanceKm > 0
        ? course.singleLapDistanceKm * 1000
        : null;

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
        coreStart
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
        coreStart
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
      // Smoothly taper lead-in elevation change so road settles cleanly behind start arch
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

    // 5. Compute signed macro-curvature across a wide ±35m chord (rad/m; positive = right turn, negative = left)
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

      // Index road segment [i -> i+1] into fine 40m x 40m spatial hash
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
   * of 64m x 64m spatial hash cells around world-space (x, z).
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
    const distToCenterM = Math.sqrt(bestDistSq);
    const roadY = this.posY[bestSegIdx] * (1 - bestT) + this.posY[bestSegIdx + 1] * bestT;
    const distAlongCourseM = this.minDistM + (bestSegIdx + bestT) * this.stepM;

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

    return outFrame;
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
