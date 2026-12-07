/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, GpxTrackPoint } from '../types.ts';
import { getElevationAtDistance } from '../track.ts';

export const DEFAULT_SPLINE_STEP_METERS = 10;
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
 * Evaluates a uniform Catmull-Rom spline scalar coordinate at t in [0, 1].
 */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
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

function projectGpxTrackPoints(
  trackPoints: GpxTrackPoint[],
  courseTotalM: number,
  singleLapM: number | null,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number
): boolean {
  const valid: GpxTrackPoint[] = [];
  let latSum = 0;
  for (let i = 0; i < trackPoints.length; i++) {
    const pt = trackPoints[i];
    if (pt && isValidLatLon(pt.lat, pt.lon)) {
      valid.push(pt);
      latSum += pt.lat;
    }
  }
  if (valid.length < 2) return false;

  const meanLatRad = (latSum / valid.length) * DEG_TO_RAD;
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
  if (gpxSpanM <= 10) return false;

  const wrapLapM =
    singleLapM && singleLapM > 100 && courseTotalM > gpxSpanM * 1.15
      ? Math.min(gpxSpanM, singleLapM)
      : courseTotalM > gpxSpanM * 1.15
      ? gpxSpanM
      : null;

  let cursor = 0;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    let targetGpxD: number;
    if (wrapLapM !== null) {
      const wrapped = courseD >= courseTotalM ? wrapLapM : courseD % wrapLapM;
      targetGpxD = gpxStartM + wrapped;
      if (i > 0 && targetGpxD < planar[cursor].distM) {
        cursor = 0;
      }
    } else {
      const ratio = courseTotalM > 0 ? courseD / courseTotalM : 0;
      targetGpxD = gpxStartM + ratio * gpxSpanM;
    }

    while (cursor < planar.length - 2 && planar[cursor + 1].distM < targetGpxD) {
      cursor++;
    }
    const p0 = planar[cursor];
    const p1 = planar[Math.min(planar.length - 1, cursor + 1)];
    const seg = p1.distM - p0.distM;
    const t = seg > 1e-6 ? Math.max(0, Math.min(1, (targetGpxD - p0.distM) / seg)) : 0;
    outX[offset + i] = p0.x + (p1.x - p0.x) * t;
    outZ[offset + i] = p0.z + (p1.z - p0.z) * t;
  }

  // Gentle smoothing eliminates GPS jitter while keeping authentic hairpins crisp.
  smoothArrayInPlace(outX, offset, offset + coreCount - 1, 3);
  smoothArrayInPlace(outZ, offset, offset + coreCount - 1, 3);
  return true;
}

function projectGeoPointsSpine(
  geoPoints: [number, number][],
  courseTotalM: number,
  coreCount: number,
  stepM: number,
  outX: Float64Array,
  outZ: Float64Array,
  offset: number
): boolean {
  const valid: Array<[number, number]> = [];
  let latSum = 0;
  for (let i = 0; i < geoPoints.length; i++) {
    const pair = geoPoints[i];
    if (Array.isArray(pair) && pair.length >= 2 && isValidLatLon(pair[0], pair[1])) {
      valid.push([pair[0], pair[1]]);
      latSum += pair[0];
    }
  }
  if (valid.length < 2) return false;

  const meanLatRad = (latSum / valid.length) * DEG_TO_RAD;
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
  if (totalPlanar <= 10) return false;

  const n = valid.length;
  for (let i = 0; i < coreCount; i++) {
    const courseD = Math.min(courseTotalM, i * stepM);
    const u = courseTotalM > 0 ? (courseD / courseTotalM) * (n - 1) : 0;
    const segIdx = Math.min(n - 2, Math.max(0, Math.floor(u)));
    const t = Math.max(0, Math.min(1, u - segIdx));

    const i0 = Math.max(0, segIdx - 1);
    const i1 = segIdx;
    const i2 = Math.min(n - 1, segIdx + 1);
    const i3 = Math.min(n - 1, segIdx + 2);

    outX[offset + i] = catmullRom(ctrlX[i0], ctrlX[i1], ctrlX[i2], ctrlX[i3], t);
    outZ[offset + i] = catmullRom(ctrlZ[i0], ctrlZ[i1], ctrlZ[i2], ctrlZ[i3], t);
  }

  smoothArrayInPlace(outX, offset, offset + coreCount - 1, 2);
  smoothArrayInPlace(outZ, offset, offset + coreCount - 1, 2);
  return true;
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

  constructor(course: CourseRoute, options: CourseSplineOptions = {}) {
    this.courseId = course.id;
    const stepM = Math.max(2, options.stepMeters ?? DEFAULT_SPLINE_STEP_METERS);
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

    // 1. Sample elevation profile across the core course [0 .. totalDistanceM]
    const coreStart = leadInSamples;
    const coreEnd = leadInSamples + coreSamples - 1;
    for (let i = 0; i < coreSamples; i++) {
      const distM = Math.min(rawTotalM, i * stepM);
      const ele = getElevationAtDistance(distM, course);
      this.posY[coreStart + i] = (Number.isFinite(ele) ? ele : this.baseElevationM) - this.baseElevationM;
    }
    smoothArrayInPlace(this.posY, coreStart, coreEnd, 2);

    // 2. Build planar (X, Z) path from GPX trackpoints, geoPoints spine, or deterministic synthetic curves
    const singleLapM =
      typeof course.singleLapDistanceKm === 'number' && course.singleLapDistanceKm > 0
        ? course.singleLapDistanceKm * 1000
        : null;

    let projectedFromGeo = false;
    if (Array.isArray(course.gpxTrackPoints) && course.gpxTrackPoints.length >= 2) {
      projectedFromGeo = projectGpxTrackPoints(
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
    if (!projectedFromGeo && Array.isArray(course.geoPoints) && course.geoPoints.length >= 2) {
      projectedFromGeo = projectGeoPointsSpine(
        course.geoPoints,
        rawTotalM,
        coreSamples,
        stepM,
        this.posX,
        this.posZ,
        coreStart
      );
    }
    if (!projectedFromGeo) {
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
    this.isGpxSourced = projectedFromGeo;

    // 3. Extend clean tangential lead-in before KM 0 and lead-out past Finish
    const startLook = Math.min(coreEnd, coreStart + 3);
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
      Math.min(0.06, (this.posY[startLook] - this.posY[coreStart]) / Math.max(stepM, (startLook - coreStart) * stepM))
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

    const endLook = Math.max(coreStart, coreEnd - 3);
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
      Math.min(0.06, (this.posY[coreEnd] - this.posY[endLook]) / Math.max(stepM, (coreEnd - endLook) * stepM))
    );

    for (let i = 1; i <= leadOutSamples; i++) {
      const idx = coreEnd + i;
      const distAhead = i * stepM;
      this.posX[idx] = this.posX[coreEnd] + endDx * distAhead;
      this.posZ[idx] = this.posZ[coreEnd] + endDz * distAhead;
      const taper = 1 - Math.min(1, distAhead / Math.max(stepM, this.leadOutM)) * 0.5;
      this.posY[idx] = this.posY[coreEnd] + endGrade * distAhead * taper;
    }

    // 4. Precompute orthonormal Frenet-like road frames (horizontal right, gravity-up surface normal)
    const horizTx = new Float64Array(this.sampleCount);
    const horizTz = new Float64Array(this.sampleCount);

    for (let i = 0; i < this.sampleCount; i++) {
      const prev = Math.max(0, i - 1);
      const next = Math.min(this.sampleCount - 1, i + 1);
      const dx = this.posX[next] - this.posX[prev];
      const dy = this.posY[next] - this.posY[prev];
      const dz = this.posZ[next] - this.posZ[prev];

      const horizLen = Math.hypot(dx, dz);
      const htx = horizLen > 1e-6 ? dx / horizLen : 0;
      const htz = horizLen > 1e-6 ? dz / horizLen : -1;
      horizTx[i] = htx;
      horizTz[i] = htz;

      const totalLen = Math.hypot(dx, dy, dz);
      const tx = totalLen > 1e-6 ? dx / totalLen : htx;
      const ty = totalLen > 1e-6 ? dy / totalLen : 0;
      const tz = totalLen > 1e-6 ? dz / totalLen : htz;

      this.tanX[i] = tx;
      this.tanY[i] = ty;
      this.tanZ[i] = tz;

      // right = normalize(tangent x worldUp(0, 1, 0)) = (-tz, 0, tx) normalized in XZ
      // Check: (0, 0, -1) x (0, 1, 0) = (+1, 0, 0).
      const rx = -htz;
      const rz = htx;
      this.rightX[i] = rx;
      this.rightZ[i] = rz;

      // up = normalize(right x tangent)
      // Check: (1, 0, 0) x (0, 0, -1) = (0, 1, 0).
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

    // 5. Compute signed horizontal curvature (rad/m; positive = turning right, negative = turning left)
    const rawCurvature = new Float64Array(this.sampleCount);
    for (let i = 1; i < this.sampleCount - 1; i++) {
      const px = horizTx[i - 1];
      const pz = horizTz[i - 1];
      const nx = horizTx[i + 1];
      const nz = horizTz[i + 1];
      const cross = px * nz - pz * nx;
      const dot = px * nx + pz * nz;
      const deltaAngle = Math.atan2(cross, dot);
      rawCurvature[i] = deltaAngle / (2 * stepM);
    }
    if (this.sampleCount > 2) {
      rawCurvature[0] = rawCurvature[1];
      rawCurvature[this.sampleCount - 1] = rawCurvature[this.sampleCount - 2];
    }
    smoothArrayInPlace(rawCurvature, 0, this.sampleCount - 1, 2);
    for (let i = 0; i < this.sampleCount; i++) {
      this.curvatureArr[i] = rawCurvature[i];
    }
  }

  public getSampleDistance(index: number): number {
    return this.minDistM + index * this.stepM;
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
