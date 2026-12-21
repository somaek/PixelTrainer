/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  CourseSector,
  GpxTrackPoint,
  RouteTheme,
} from './types.ts';
import {
  detectGpxLoop,
  extractGeoPointsSpine,
  GpxPoint,
  haversineDistanceMeters,
  smoothElevationProfile,
  SmoothedPoint,
} from './gpxParser.ts';

export type ExternalRoadSurface = 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';

export interface ExternalRouteRoad {
  roadType: number; // 0 = regular road, 2 = rural, 3 = gravel, 4 = cobbles, 5 = ribinou / double-track
  roadWidthStart?: number; // 0 = full, 1 = half, 2 = extra narrow, 3 = single track
  roadWidthEnd?: number;
  pointsx10: number[]; // Flat array of integer triplets [x, y, z] in tenths of a meter
}

export interface ExternalRouteJson {
  latMid: number;
  lonMid: number;
  roads: ExternalRouteRoad[];
  route: number[]; // 1-based indices into roads[]; negative reverses that road's point triplets
  name?: string;
  description?: string;
}

export interface ConvertExternalRouteOptions {
  fallbackName?: string;
}

const METERS_PER_DEG_LAT = 111320;
const BOUNDARY_DEDUP_METERS = 0.5;
const SMOOTHING_WINDOW_METERS = 250;
const SAMPLE_STEP_METERS = 30;
const MAX_TRANSITION_RAMP_METERS = 150;

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

function round4(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function round3(v: number): number {
  return Math.round(v * 1e3) / 1e3;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Type guard detecting external route-editor JSON payloads
 * (e.g., `*.gpx.json` with `latMid`, `lonMid`, `roads[]`, and `route[]`).
 */
export function isExternalEditorJson(data: unknown): data is ExternalRouteJson {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  return (
    typeof obj.latMid === 'number' &&
    Number.isFinite(obj.latMid) &&
    typeof obj.lonMid === 'number' &&
    Number.isFinite(obj.lonMid) &&
    Array.isArray(obj.roads) &&
    Array.isArray(obj.route)
  );
}

/**
 * Maps external route-editor integer `roadType` to Chasse Patate's surface enum:
 * - `3` -> `'sterrato'`
 * - `4` -> `'cobbles'`
 * - `5` -> `'ribinou'`
 * - `0`, `2`, or unknown -> `'tarmac'`
 */
export function mapExternalRoadType(roadType: number | undefined): ExternalRoadSurface {
  if (roadType === 3) return 'sterrato';
  if (roadType === 4) return 'cobbles';
  if (roadType === 5) return 'ribinou';
  return 'tarmac';
}

interface RawRoadSpan {
  startDistM: number;
  endDistM: number;
  roadType: ExternalRoadSurface;
  isWidthTransition: boolean;
}

interface MergedSurfaceSpan {
  startDistM: number;
  endDistM: number;
  roadType: ExternalRoadSurface;
}

/**
 * Absorbs short width-transition ramps (`roadWidthStart !== roadWidthEnd`) into
 * neighboring sectors, then merges consecutive spans sharing the same mapped `roadType`.
 */
function absorbAndMergeSpans(rawSpans: RawRoadSpan[]): MergedSurfaceSpan[] {
  const nonEmpty = rawSpans.filter((s) => s.endDistM > s.startDistM + 1e-6);
  if (nonEmpty.length === 0) return [];

  const hasNonTransition = nonEmpty.some((s) => !s.isWidthTransition);
  let resolved: MergedSurfaceSpan[];

  if (!hasNonTransition) {
    // Degenerate fallback: all segments are transitions — keep them and merge by surface
    resolved = nonEmpty.map((s) => ({
      startDistM: s.startDistM,
      endDistM: s.endDistM,
      roadType: s.roadType,
    }));
  } else {
    // Assign each transition ramp to a neighbor surface:
    // 1. Prefer an adjacent non-transition neighbor whose mapped surface matches the ramp.
    // 2. Otherwise prefer the immediately preceding resolved span (or following if at index 0).
    const assignedSurface: ExternalRoadSurface[] = new Array(nonEmpty.length);
    for (let i = 0; i < nonEmpty.length; i++) {
      const span = nonEmpty[i];
      if (!span.isWidthTransition) {
        assignedSurface[i] = span.roadType;
        continue;
      }

      let prevSurface: ExternalRoadSurface | null = null;
      for (let p = i - 1; p >= 0; p--) {
        if (!nonEmpty[p].isWidthTransition) {
          prevSurface = nonEmpty[p].roadType;
          break;
        }
      }
      let nextSurface: ExternalRoadSurface | null = null;
      for (let n = i + 1; n < nonEmpty.length; n++) {
        if (!nonEmpty[n].isWidthTransition) {
          nextSurface = nonEmpty[n].roadType;
          break;
        }
      }

      if (prevSurface === span.roadType) {
        assignedSurface[i] = prevSurface;
      } else if (nextSurface === span.roadType) {
        assignedSurface[i] = nextSurface;
      } else if (prevSurface !== null) {
        assignedSurface[i] = prevSurface;
      } else if (nextSurface !== null) {
        assignedSurface[i] = nextSurface;
      } else {
        assignedSurface[i] = span.roadType;
      }
    }

    resolved = nonEmpty.map((s, idx) => ({
      startDistM: s.startDistM,
      endDistM: s.endDistM,
      roadType: assignedSurface[idx],
    }));
  }

  // Merge adjacent matching surfaces into contiguous sectors
  const merged: MergedSurfaceSpan[] = [];
  for (const span of resolved) {
    const prev = merged[merged.length - 1];
    if (prev && prev.roadType === span.roadType) {
      prev.endDistM = span.endDistM;
    } else {
      merged.push({ ...span });
    }
  }

  return merged;
}

function interpolateSmoothedEle(smoothed: readonly SmoothedPoint[], targetKm: number): number {
  if (smoothed.length === 0) return 0;
  if (targetKm <= smoothed[0].distanceKm) return smoothed[0].smoothedElevationM;
  const last = smoothed[smoothed.length - 1];
  if (targetKm >= last.distanceKm) return last.smoothedElevationM;

  let lo = 0;
  let hi = smoothed.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (smoothed[mid].distanceKm <= targetKm) lo = mid;
    else hi = mid;
  }
  const p0 = smoothed[lo];
  const p1 = smoothed[hi];
  const span = p1.distanceKm - p0.distanceKm;
  if (span <= 1e-6) return p0.smoothedElevationM;
  const t = Math.max(0, Math.min(1, (targetKm - p0.distanceKm) / span));
  return p0.smoothedElevationM + t * (p1.smoothedElevationM - p0.smoothedElevationM);
}

function buildSectorsFromMergedSpans(
  spans: MergedSurfaceSpan[],
  smoothed: readonly SmoothedPoint[],
  totalDistanceKm: number,
  defaultTheme: RouteTheme
): CourseSector[] {
  const sectors: CourseSector[] = [];
  let cobbleIdx = 0;
  let sterratoIdx = 0;
  let ribinouIdx = 0;

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const isFirst = i === 0;
    const isLast = i === spans.length - 1;
    const prevEndKm = sectors.length > 0 ? sectors[sectors.length - 1].endKm : 0;
    const startKm = isFirst ? 0 : prevEndKm;
    const rawEndKm = isLast ? totalDistanceKm : round2(span.endDistM / 1000);
    const endKm = isLast
      ? totalDistanceKm
      : Math.min(totalDistanceKm, Math.max(startKm + 0.01, rawEndKm));
    const lengthKm = round2(Math.max(0.01, endKm - startKm));

    const startEle = interpolateSmoothedEle(smoothed, startKm);
    const endEle = interpolateSmoothedEle(smoothed, endKm);
    const verticalMeters = endEle - startEle;
    const avgGrade = Math.max(
      -0.14,
      Math.min(0.16, round4(lengthKm > 0.001 ? verticalMeters / (lengthKm * 1000) : 0))
    );

    let maxGrad = Math.abs(avgGrade);
    let ascentM = 0;
    let prevPtEle: number | null = null;
    let gradSumSq = 0;
    let gradCount = 0;

    for (let j = 0; j < smoothed.length; j++) {
      const pt = smoothed[j];
      if (pt.distanceKm < startKm - 0.015 || pt.distanceKm > endKm + 0.015) continue;
      if (Math.abs(pt.gradient) > maxGrad) maxGrad = Math.abs(pt.gradient);
      if (prevPtEle !== null && pt.smoothedElevationM > prevPtEle) {
        ascentM += pt.smoothedElevationM - prevPtEle;
      }
      prevPtEle = pt.smoothedElevationM;
      gradSumSq += (pt.gradient - avgGrade) * (pt.gradient - avgGrade);
      gradCount++;
    }

    const gradStd = gradCount > 1 ? Math.sqrt(gradSumSq / gradCount) : 0;
    const isClimb = avgGrade >= 0.025;
    const isDescent = avgGrade <= -0.02;
    const isUndulated = !isClimb && !isDescent && (gradStd > 0.014 || ascentM > 30);

    let category: CourseSector['category'] = undefined;
    if (isLast && !isClimb) {
      category = 'sprint';
    } else if (isClimb) {
      if (verticalMeters >= 700 || (avgGrade >= 0.08 && lengthKm >= 6.0)) {
        category = 'hc';
      } else if (verticalMeters >= 400 || (avgGrade >= 0.07 && lengthKm >= 4.0)) {
        category = 'cat1';
      } else if (verticalMeters >= 220 || (avgGrade >= 0.055 && lengthKm >= 2.5)) {
        category = 'cat2';
      } else if (verticalMeters >= 100 || (avgGrade >= 0.04 && lengthKm >= 1.5)) {
        category = 'cat3';
      } else if (verticalMeters >= 40 || avgGrade >= 0.03) {
        category = 'cat4';
      }
    }

    let name: string;
    if (span.roadType === 'cobbles') {
      cobbleIdx++;
      name = isClimb
        ? `Cobbles Climb ${cobbleIdx} (${(avgGrade * 100).toFixed(1)}%)`
        : `Cobbles Sector ${cobbleIdx}`;
    } else if (span.roadType === 'sterrato') {
      sterratoIdx++;
      name = isClimb
        ? `Sterrato Climb ${sterratoIdx} (${(avgGrade * 100).toFixed(1)}%)`
        : `Sterrato Sector ${sterratoIdx}`;
    } else if (span.roadType === 'ribinou') {
      ribinouIdx++;
      name = isClimb
        ? `Ribinou Climb ${ribinouIdx} (${(avgGrade * 100).toFixed(1)}%)`
        : `Ribinou Sector ${ribinouIdx}`;
    } else if (isClimb) {
      const catLabel = category ? category.toUpperCase() : 'Climb';
      name = `${catLabel} Ascent (${(avgGrade * 100).toFixed(1)}%)`;
    } else if (isDescent) {
      name = `Descent (${(avgGrade * 100).toFixed(1)}%)`;
    } else if (isUndulated) {
      name = `Rolling Terrain (~${(Math.abs(avgGrade) * 100).toFixed(1)}%)`;
    } else {
      name = isFirst ? 'Start Section' : isLast ? 'Finishing Straight' : `Tarmac Section ${i + 1}`;
    }

    const surfaceDesc =
      span.roadType === 'cobbles'
        ? 'cobblestone'
        : span.roadType === 'sterrato'
        ? 'sterrato gravel'
        : span.roadType === 'ribinou'
        ? 'ribinou double-track'
        : 'tarmac';
    const description = isClimb
      ? `${lengthKm.toFixed(2)}km ${surfaceDesc} climb gaining +${Math.round(Math.max(0, verticalMeters))}m at ${(avgGrade * 100).toFixed(1)}% average gradient.`
      : isDescent
      ? `${lengthKm.toFixed(2)}km ${surfaceDesc} descent dropping ${Math.round(Math.abs(verticalMeters))}m at ${(avgGrade * 100).toFixed(1)}%.`
      : `${lengthKm.toFixed(2)}km ${surfaceDesc} section at ${(avgGrade * 100).toFixed(1)}% grade.`;

    sectors.push({
      id: `ext-sec-${i + 1}`,
      name,
      startKm,
      endKm,
      lengthKm,
      avgGradient: avgGrade,
      maxGradient: round4(Math.max(Math.abs(avgGrade), maxGrad)),
      terrainStyle: isUndulated ? 'undulated' : 'steady',
      undulationFrequency: isUndulated ? 2.5 : 3.0,
      undulationAmplitude: isUndulated ? 16.0 : 12.0,
      seed: ((i + 1) * 1337) % 10000,
      roadType: span.roadType,
      theme: defaultTheme,
      ...(category ? { category } : {}),
      description,
    });
  }

  return sectors;
}

/**
 * Converts an external route-editor `.json` object (`latMid`, `lonMid`, `roads[]`, `route[]`)
 * into a full-fidelity `CourseRoute` compatible with Chasse Patate's GPX pipeline,
 * 3D road renderer, and portable route JSON format.
 */
export function convertExternalJsonToCourseRoute(
  data: ExternalRouteJson,
  options?: ConvertExternalRouteOptions
): CourseRoute {
  if (!isExternalEditorJson(data)) {
    throw new Error('Invalid external route JSON: missing latMid, lonMid, roads, or route.');
  }

  const { latMid, lonMid, roads, route } = data;
  if (roads.length === 0 || route.length === 0) {
    throw new Error('External route JSON has no roads or route segments.');
  }

  const cosLat = Math.cos((latMid * Math.PI) / 180);
  const safeCosLat = Math.abs(cosLat) > 1e-6 ? cosLat : 1e-6;
  const lonMetersPerDeg = METERS_PER_DEG_LAT * safeCosLat;

  const trackPoints: GpxTrackPoint[] = [];
  const rawSpans: RawRoadSpan[] = [];

  let cumDistM = 0;
  let prevRawLat: number | null = null;
  let prevRawLon: number | null = null;
  let prevEle: number | null = null;
  let rawAscentM = 0;

  for (let rIdx = 0; rIdx < route.length; rIdx++) {
    const rawIndex = route[rIdx];
    if (typeof rawIndex !== 'number' || !Number.isInteger(rawIndex) || rawIndex === 0) {
      continue;
    }

    const reversed = rawIndex < 0;
    const roadIdx = Math.abs(rawIndex) - 1;
    const road = roads[roadIdx];
    if (!road || !Array.isArray(road.pointsx10)) {
      continue;
    }

    const tripletCount = Math.floor(road.pointsx10.length / 3);
    if (tripletCount === 0) continue;

    const segStartDistM = cumDistM;

    for (let t = 0; t < tripletCount; t++) {
      const tripletIdx = reversed ? tripletCount - 1 - t : t;
      const base = tripletIdx * 3;
      const px = road.pointsx10[base];
      const py = road.pointsx10[base + 1];
      const pz = road.pointsx10[base + 2];
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        continue;
      }

      const x = px / 10;
      const y = py / 10;
      const z = pz / 10;

      const rawLat = latMid + z / METERS_PER_DEG_LAT;
      const rawLon = lonMid + x / lonMetersPerDeg;
      const rawEle = y;

      if (prevRawLat !== null && prevRawLon !== null) {
        const stepDistM = haversineDistanceMeters(prevRawLat, prevRawLon, rawLat, rawLon);
        if (stepDistM < BOUNDARY_DEDUP_METERS) {
          continue;
        }
        cumDistM += stepDistM;
        if (prevEle !== null && rawEle > prevEle) {
          rawAscentM += rawEle - prevEle;
        }
      }

      prevRawLat = rawLat;
      prevRawLon = rawLon;
      prevEle = rawEle;

      trackPoints.push({
        lat: round6(rawLat),
        lon: round6(rawLon),
        ele: round1(rawEle),
        cumulativeDistanceMeters: round1(cumDistM),
      });
    }

    const segEndDistM = cumDistM;
    const segLenM = segEndDistM - segStartDistM;
    const hasWidthChange =
      typeof road.roadWidthStart === 'number' &&
      typeof road.roadWidthEnd === 'number' &&
      road.roadWidthStart !== road.roadWidthEnd;
    const isWidthTransition =
      hasWidthChange && (tripletCount <= 2 || segLenM <= MAX_TRANSITION_RAMP_METERS);

    if (segLenM > 1e-6) {
      rawSpans.push({
        startDistM: segStartDistM,
        endDistM: segEndDistM,
        roadType: mapExternalRoadType(road.roadType),
        isWidthTransition,
      });
    }
  }

  if (trackPoints.length < 2 || cumDistM <= 1) {
    throw new Error(
      `External route JSON produced insufficient track points (${trackPoints.length} points, ${Math.round(cumDistM)}m).`
    );
  }

  const totalDistanceKm = round2(Math.max(0.1, cumDistM / 1000));

  // Feed reconstructed track points into the existing GPX smoothing pipeline (250m window, 30m step)
  const gpxPoints: GpxPoint[] = trackPoints.map((pt) => ({
    lat: pt.lat,
    lon: pt.lon,
    ele: pt.ele,
    distanceKm: pt.cumulativeDistanceMeters / 1000,
    cumulativeDistanceMeters: pt.cumulativeDistanceMeters,
  }));

  const smoothed = smoothElevationProfile(
    gpxPoints,
    SMOOTHING_WINDOW_METERS,
    SAMPLE_STEP_METERS
  );

  let smoothedAscent = 0;
  let maxGradient = 0;
  let maxTrackEle = trackPoints[0].ele;
  for (let i = 0; i < smoothed.length; i++) {
    const pt = smoothed[i];
    if (pt.smoothedElevationM > maxTrackEle) maxTrackEle = pt.smoothedElevationM;
    if (Math.abs(pt.gradient) > maxGradient) maxGradient = Math.abs(pt.gradient);
    if (i > 0) {
      const dEle = pt.smoothedElevationM - smoothed[i - 1].smoothedElevationM;
      if (dEle > 0) smoothedAscent += dEle;
    }
  }

  const mergedSpans = absorbAndMergeSpans(rawSpans);
  const hasCobbles = mergedSpans.some((s) => s.roadType === 'cobbles');
  const hasSterrato = mergedSpans.some((s) => s.roadType === 'sterrato');
  const hasRibinou = mergedSpans.some((s) => s.roadType === 'ribinou');
  const defaultTheme: RouteTheme =
    maxTrackEle > 1200
      ? 'alpine'
      : hasCobbles
      ? 'northern-classics'
      : hasSterrato
      ? 'strade'
      : hasRibinou
      ? 'french-countryside'
      : 'classic';

  const sectors = buildSectorsFromMergedSpans(
    mergedSpans.length > 0
      ? mergedSpans
      : [{ startDistM: 0, endDistM: cumDistM, roadType: 'tarmac' }],
    smoothed,
    totalDistanceKm,
    defaultTheme
  );

  for (const s of sectors) {
    if (Math.abs(s.maxGradient) > maxGradient) {
      maxGradient = Math.abs(s.maxGradient);
    }
  }

  const firstPt = trackPoints[0];
  const lastPt = trackPoints[trackPoints.length - 1];
  const startCoord = { lat: firstPt.lat, lon: firstPt.lon };
  const finishCoord = { lat: lastPt.lat, lon: lastPt.lon };
  const loopInfo = detectGpxLoop({
    startCoord,
    finishCoord,
    gpxTrackPoints: trackPoints,
    totalDistanceKm,
  });
  const geoPoints = extractGeoPointsSpine(trackPoints, 250);

  const totalAscentMeters = Math.round(smoothedAscent > 0 ? smoothedAscent : rawAscentM);
  const resolvedName =
    (typeof data.name === 'string' && data.name.trim()) ||
    (options?.fallbackName && options.fallbackName.trim()) ||
    'Imported External Route';
  const resolvedDescription =
    (typeof data.description === 'string' && data.description.trim()) ||
    `${totalDistanceKm} km · +${totalAscentMeters} m D+ · Imported external route`;

  return {
    id: `ext-route-${Date.now()}`,
    name: resolvedName,
    description: resolvedDescription,
    totalDistanceKm,
    totalAscentMeters,
    maxGradient: round4(maxGradient),
    sectors,
    isCustom: true,
    sourceOrigin: 'upload',
    theme: defaultTheme,
    startCoord,
    finishCoord,
    finishElevationM: Math.round(lastPt.ele),
    isLoop: loopInfo.isLoop,
    ...(Number.isFinite(loopInfo.gapMeters) ? { loopGapMeters: loopInfo.gapMeters } : {}),
    ...(geoPoints.length >= 2 ? { geoPoints } : {}),
    gpxTrackPoints: trackPoints,
    gpxProfile: {
      smoothingWindowMeters: SMOOTHING_WINDOW_METERS,
      sampleStepMeters: SAMPLE_STEP_METERS,
      points: smoothed.map((pt) => ({
        distanceKm: round3(pt.distanceKm),
        rawElevationM: round1(pt.rawElevationM),
        smoothedElevationM: round1(pt.smoothedElevationM),
        gradient: round4(pt.gradient),
      })),
    },
  };
}
