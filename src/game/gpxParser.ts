/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseBanner, CourseRoute, CourseSector, GeoCoord, GpxTrackPoint, RouteTheme } from './types.ts';

export interface GpxPoint {
  lat: number;
  lon: number;
  ele: number;
  time?: string;
  distanceKm: number; // Cumulative distance from start in km
  cumulativeDistanceMeters?: number; // Exact Haversine cumulative distance from start in meters
}

export interface GpxWaypoint {
  lat: number;
  lon: number;
  name: string;
  ele?: number;
  desc?: string;
}

export interface GpxParsedTrack {
  name: string;
  description: string;
  points: GpxPoint[];
  waypoints: GpxWaypoint[];
  totalDistanceKm: number;
  rawAscentMeters: number;
  minElevationM: number;
  maxElevationM: number;
  startCoord?: { lat: number; lon: number };
  finishCoord?: { lat: number; lon: number };
  startElevationM?: number;
  finishElevationM?: number;
  isLoop?: boolean;
  loopGapMeters?: number;
  /** Downsampled [lat, lon] spine (~every 250m) for lightweight far-terrain sampling */
  geoPoints?: [number, number][];
}

export interface SmoothedPoint {
  distanceKm: number;
  rawElevationM: number;
  smoothedElevationM: number;
  gradient: number; // Decimal (e.g. 0.075 = 7.5%)
}

export interface SegmentationOptions {
  smoothingWindowMeters?: number; // e.g. 200m (default)
  sampleStepMeters?: number;      // e.g. 50m (default)
  granularity?: 'fewer' | 'balanced' | 'detailed'; // Sector subdivision density
  preferredTheme?: RouteTheme;
  scaleDistanceKm?: number;       // Optional target total distance to scale real long routes to game length
}

/**
 * Great-circle distance using Haversine formula (returns meters)
 */
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Robust XML regex extractor that works cross-platform in browser and Node.js
 */
function extractTagContent(xml: string, tagName: string): string | null {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = xml.match(regex);
  return match ? match[1].trim() : null;
}

/**
 * Parses raw GPX XML string into structured track points and metadata
 */
export function parseGpx(xmlString: string): GpxParsedTrack {
  if (!xmlString || typeof xmlString !== 'string') {
    throw new Error('Invalid GPX file: Content is empty or not a string.');
  }

  // Extract name & description
  const metaBlock = extractTagContent(xmlString, 'metadata') || '';
  const trkBlock = extractTagContent(xmlString, 'trk') || '';

  const name =
    extractTagContent(metaBlock, 'name') ||
    extractTagContent(trkBlock, 'name') ||
    extractTagContent(xmlString, 'name') ||
    'Imported GPX Route';

  const description =
    extractTagContent(metaBlock, 'desc') ||
    extractTagContent(trkBlock, 'desc') ||
    extractTagContent(xmlString, 'desc') ||
    'Imported GPS course profile';

  // Extract waypoints (<wpt lat="..." lon="...">...</wpt>)
  const waypoints: GpxWaypoint[] = [];
  const wptRegex = /<wpt[^>]+lat=["']([^"']+)["'][^>]+lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/wpt>/gi;
  const wptRegexAlt = /<wpt[^>]+lon=["']([^"']+)["'][^>]+lat=["']([^"']+)["'][^>]*>([\s\S]*?)<\/wpt>/gi;

  let wptMatch: RegExpExecArray | null;
  while ((wptMatch = wptRegex.exec(xmlString)) !== null) {
    const lat = parseFloat(wptMatch[1]);
    const lon = parseFloat(wptMatch[2]);
    const inner = wptMatch[3];
    const wptName = extractTagContent(inner, 'name') || 'Waypoint';
    const eleStr = extractTagContent(inner, 'ele');
    const ele = eleStr ? parseFloat(eleStr) : undefined;
    const desc = extractTagContent(inner, 'desc') || undefined;
    if (!isNaN(lat) && !isNaN(lon)) {
      waypoints.push({ lat, lon, name: wptName, ele, desc });
    }
  }

  if (waypoints.length === 0) {
    while ((wptMatch = wptRegexAlt.exec(xmlString)) !== null) {
      const lon = parseFloat(wptMatch[1]);
      const lat = parseFloat(wptMatch[2]);
      const inner = wptMatch[3];
      const wptName = extractTagContent(inner, 'name') || 'Waypoint';
      const eleStr = extractTagContent(inner, 'ele');
      const ele = eleStr ? parseFloat(eleStr) : undefined;
      const desc = extractTagContent(inner, 'desc') || undefined;
      if (!isNaN(lat) && !isNaN(lon)) {
        waypoints.push({ lat, lon, name: wptName, ele, desc });
      }
    }
  }

  // Extract track points: <trkpt lat="..." lon="...">...</trkpt> or <rtept lat="..." lon="...">
  interface RawPoint {
    lat: number;
    lon: number;
    ele: number;
    time?: string;
  }
  const rawPoints: RawPoint[] = [];

  const ptRegex = /<(?:trkpt|rtept)[^>]+lat=["']([^"']+)["'][^>]+lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|rtept)>/gi;
  const ptRegexAlt = /<(?:trkpt|rtept)[^>]+lon=["']([^"']+)["'][^>]+lat=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:trkpt|rtept)>/gi;

  let ptMatch: RegExpExecArray | null;

  while ((ptMatch = ptRegex.exec(xmlString)) !== null) {
    const lat = parseFloat(ptMatch[1]);
    const lon = parseFloat(ptMatch[2]);
    const inner = ptMatch[3];
    const eleStr = extractTagContent(inner, 'ele');
    const ele = eleStr !== null ? parseFloat(eleStr) : 0;
    const time = extractTagContent(inner, 'time') || undefined;

    if (!isNaN(lat) && !isNaN(lon)) {
      rawPoints.push({ lat, lon, ele: isNaN(ele) ? 0 : ele, time });
    }
  }

  if (rawPoints.length === 0) {
    while ((ptMatch = ptRegexAlt.exec(xmlString)) !== null) {
      const lon = parseFloat(ptMatch[1]);
      const lat = parseFloat(ptMatch[2]);
      const inner = ptMatch[3];
      const eleStr = extractTagContent(inner, 'ele');
      const ele = eleStr !== null ? parseFloat(eleStr) : 0;
      const time = extractTagContent(inner, 'time') || undefined;

      if (!isNaN(lat) && !isNaN(lon)) {
        rawPoints.push({ lat, lon, ele: isNaN(ele) ? 0 : ele, time });
      }
    }
  }

  if (rawPoints.length < 2) {
    throw new Error(
      `GPX file contains insufficient track points (${rawPoints.length} found). Ensure the file contains valid <trkpt> or <rtept> coordinates.`
    );
  }

  // Fill in any zero/missing elevations via forward/backward interpolation
  let lastValidEle = rawPoints.find((p) => p.ele !== 0)?.ele ?? 150;
  for (let i = 0; i < rawPoints.length; i++) {
    if (rawPoints[i].ele === 0 && lastValidEle !== 0) {
      rawPoints[i].ele = lastValidEle;
    } else {
      lastValidEle = rawPoints[i].ele;
    }
  }

  // Calculate cumulative distances and filter stationary jitter (distance < 1.0m)
  const points: GpxPoint[] = [];
  let cumDistanceMeters = 0;
  let rawAscentMeters = 0;
  let minElevationM = rawPoints[0].ele;
  let maxElevationM = rawPoints[0].ele;

  points.push({
    lat: rawPoints[0].lat,
    lon: rawPoints[0].lon,
    ele: rawPoints[0].ele,
    time: rawPoints[0].time,
    distanceKm: 0,
    cumulativeDistanceMeters: 0,
  });

  for (let i = 1; i < rawPoints.length; i++) {
    const prev = rawPoints[i - 1];
    const curr = rawPoints[i];
    const distM = haversineDistanceMeters(prev.lat, prev.lon, curr.lat, curr.lon);

    // Skip stationary jitter points (< 1.5m) unless it's the last point
    if (distM < 1.5 && i < rawPoints.length - 1) {
      continue;
    }

    cumDistanceMeters += distM;
    const eleDiff = curr.ele - prev.ele;
    if (eleDiff > 0) {
      rawAscentMeters += eleDiff;
    }

    if (curr.ele < minElevationM) minElevationM = curr.ele;
    if (curr.ele > maxElevationM) maxElevationM = curr.ele;

    points.push({
      lat: curr.lat,
      lon: curr.lon,
      ele: curr.ele,
      time: curr.time,
      distanceKm: Math.round((cumDistanceMeters / 1000) * 1000) / 1000,
      cumulativeDistanceMeters: Math.round(cumDistanceMeters * 100) / 100,
    });
  }

  const totalDistanceKm = Math.round((cumDistanceMeters / 1000) * 100) / 100;

  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  const startCoord = firstPoint ? { lat: firstPoint.lat, lon: firstPoint.lon } : undefined;
  const finishCoord = lastPoint ? { lat: lastPoint.lat, lon: lastPoint.lon } : undefined;
  const loopInfo = detectGpxLoop({
    startCoord,
    finishCoord,
    totalDistanceKm,
  });

  const geoPoints = extractGeoPointsSpine(points, 250);

  return {
    name,
    description,
    points,
    waypoints,
    totalDistanceKm,
    rawAscentMeters: Math.round(rawAscentMeters),
    minElevationM: Math.round(minElevationM),
    maxElevationM: Math.round(maxElevationM),
    startCoord,
    finishCoord,
    startElevationM: firstPoint ? Math.round(firstPoint.ele) : undefined,
    finishElevationM: lastPoint ? Math.round(lastPoint.ele) : undefined,
    isLoop: loopInfo.isLoop,
    loopGapMeters: loopInfo.gapMeters,
    ...(geoPoints.length >= 2 ? { geoPoints } : {}),
  };
}

/**
 * Resamples track points onto uniform distance increments and applies
 * distance-weighted Gaussian/moving-average smoothing to eliminate GPS jitter
 * while preserving authentic gradients and total vertical relief.
 */
export function smoothElevationProfile(
  points: GpxPoint[],
  smoothingWindowMeters = 250,
  sampleStepMeters = 30
): SmoothedPoint[] {
  if (points.length < 2) return [];

  const totalDistKm = points[points.length - 1].distanceKm;
  const totalDistMeters = totalDistKm * 1000;
  const numSamples = Math.max(10, Math.floor(totalDistMeters / sampleStepMeters));
  const stepKm = totalDistKm / numSamples;

  // 1. Resample raw elevation along uniform distance steps
  const resampled: Array<{ distanceKm: number; rawEle: number }> = [];
  let ptIdx = 0;

  for (let i = 0; i <= numSamples; i++) {
    const targetKm = Math.min(totalDistKm, i * stepKm);

    while (ptIdx < points.length - 1 && points[ptIdx + 1].distanceKm < targetKm) {
      ptIdx++;
    }

    const p0 = points[ptIdx];
    const p1 = points[Math.min(points.length - 1, ptIdx + 1)];
    const segmentSpan = p1.distanceKm - p0.distanceKm;

    let interpEle = p0.ele;
    if (segmentSpan > 0.00001) {
      const frac = Math.max(0, Math.min(1, (targetKm - p0.distanceKm) / segmentSpan));
      interpEle = p0.ele + frac * (p1.ele - p0.ele);
    }

    resampled.push({
      distanceKm: targetKm,
      rawEle: interpEle,
    });
  }

  // 2. Outlier filtering: clamp unphysical micro-gradients (> 30% or < -30%)
  for (let i = 1; i < resampled.length; i++) {
    const dDistM = (resampled[i].distanceKm - resampled[i - 1].distanceKm) * 1000;
    if (dDistM > 0) {
      const dEle = resampled[i].rawEle - resampled[i - 1].rawEle;
      const slope = dEle / dDistM;
      if (slope > 0.30) {
        resampled[i].rawEle = resampled[i - 1].rawEle + dDistM * 0.30;
      } else if (slope < -0.30) {
        resampled[i].rawEle = resampled[i - 1].rawEle - dDistM * 0.30;
      }
    }
  }

  // 3. Windowed Gaussian-weighted smoothing over smoothingWindowMeters
  const halfWindowKm = (smoothingWindowMeters / 2) / 1000;
  const sigma = halfWindowKm / 2; // ~95% weight within window
  const smoothed: SmoothedPoint[] = [];

  for (let i = 0; i < resampled.length; i++) {
    const curKm = resampled[i].distanceKm;
    let weightSum = 0;
    let eleSum = 0;

    for (let j = 0; j < resampled.length; j++) {
      const otherKm = resampled[j].distanceKm;
      const distDiffKm = Math.abs(curKm - otherKm);
      if (distDiffKm <= halfWindowKm * 1.5) {
        // Gaussian kernel
        const w = Math.exp(-0.5 * Math.pow(distDiffKm / sigma, 2));
        weightSum += w;
        eleSum += resampled[j].rawEle * w;
      }
    }

    const smoothedEle = weightSum > 0 ? eleSum / weightSum : resampled[i].rawEle;
    smoothed.push({
      distanceKm: curKm,
      rawElevationM: Math.round(resampled[i].rawEle * 10) / 10,
      smoothedElevationM: Math.round(smoothedEle * 10) / 10,
      gradient: 0,
    });
  }

  // 4. Calculate smoothed point gradients over full smoothingWindowMeters baseline (e.g. 250m)
  const lookbackM = Math.max(40, Math.round(smoothingWindowMeters / 2)); // e.g. 125m for 250m window
  for (let i = 0; i < smoothed.length; i++) {
    const curDistM = smoothed[i].distanceKm * 1000;
    const minTargetM = Math.max(0, curDistM - lookbackM);
    const maxTargetM = Math.min(totalDistMeters, curDistM + lookbackM);

    // Find indices closest to lookback targets
    let idxA = i;
    while (idxA > 0 && smoothed[idxA].distanceKm * 1000 > minTargetM) idxA--;
    let idxB = i;
    while (idxB < smoothed.length - 1 && smoothed[idxB].distanceKm * 1000 < maxTargetM) idxB++;

    const deltaDistM = (smoothed[idxB].distanceKm - smoothed[idxA].distanceKm) * 1000;
    if (deltaDistM > 5) {
      const deltaEle = smoothed[idxB].smoothedElevationM - smoothed[idxA].smoothedElevationM;
      smoothed[i].gradient = Math.round((deltaEle / deltaDistM) * 1000) / 1000;
    } else {
      smoothed[i].gradient = 0;
    }
  }

  return smoothed;
}

/**
 * Classifies a terrain region into tactical cycling categories:
 * - 'climb': sustained positive gradient (avg >= +2.5% or steep ramps)
 * - 'descent': sustained negative gradient (avg <= -2.0%)
 * - 'flat': gentle/valley terrain (-1.5% to +1.5% with low variance)
 * - 'rolling': undulating terrain with oscillating grades but low net slope
 */
export type SegmentType = 'climb' | 'descent' | 'flat' | 'rolling';

interface CandidateSegment {
  startIndex: number;
  endIndex: number;
  startKm: number;
  endKm: number;
  type: SegmentType;
  avgGradient: number;
  maxGradient: number;
  elevationVariance: number;
  ascentMeters: number;
}

/**
 * Segments smoothed elevation profile into in-game CourseSectors
 * that match the game's tactical pacing, pacelines, and visual themes.
 */
export function segmentProfileIntoSectors(
  smoothedPoints: SmoothedPoint[],
  options: SegmentationOptions = {},
  waypoints: GpxWaypoint[] = []
): CourseSector[] {
  if (smoothedPoints.length < 2) return [];

  const totalDistKm = smoothedPoints[smoothedPoints.length - 1].distanceKm;

  // Configure minimum & maximum sector lengths based on granularity
  let minSectorKm = 1.2;
  let maxSectorKm = 7.5;
  if (options.granularity === 'detailed') {
    minSectorKm = 0.8;
    maxSectorKm = 4.5;
  } else if (options.granularity === 'fewer') {
    minSectorKm = 2.5;
    maxSectorKm = 12.0;
  }

  // 1. Initial micro-classification: classify consecutive windows of ~0.5km - 1.0km
  const windowPoints = Math.max(3, Math.round(0.6 / (totalDistKm / smoothedPoints.length)));
  const candidates: CandidateSegment[] = [];

  let curStart = 0;
  while (curStart < smoothedPoints.length - 1) {
    let curEnd = Math.min(smoothedPoints.length - 1, curStart + windowPoints);
    const startKm = smoothedPoints[curStart].distanceKm;
    let endKm = smoothedPoints[curEnd].distanceKm;

    // Calculate characteristics
    const dDistM = (endKm - startKm) * 1000;
    const startEle = smoothedPoints[curStart].smoothedElevationM;
    const endEle = smoothedPoints[curEnd].smoothedElevationM;
    const netGrade = dDistM > 0 ? (endEle - startEle) / dDistM : 0;

    // Gradient range and variance within window
    let maxG = netGrade;
    let minG = netGrade;
    let posAscent = 0;
    let gradeFlips = 0;

    for (let k = curStart; k < curEnd; k++) {
      const g = smoothedPoints[k].gradient;
      if (g > maxG) maxG = g;
      if (g < minG) minG = g;
      const dEle = smoothedPoints[k + 1].smoothedElevationM - smoothedPoints[k].smoothedElevationM;
      if (dEle > 0) posAscent += dEle;
      if (k > curStart && Math.sign(smoothedPoints[k].gradient) !== Math.sign(smoothedPoints[k - 1].gradient)) {
        gradeFlips++;
      }
    }

    let type: SegmentType = 'flat';
    if (netGrade >= 0.025) {
      type = 'climb';
    } else if (netGrade <= -0.02) {
      type = 'descent';
    } else if (gradeFlips >= 1 || (maxG - minG) >= 0.025 || posAscent > 20) {
      type = 'rolling';
    } else {
      type = 'flat';
    }

    candidates.push({
      startIndex: curStart,
      endIndex: curEnd,
      startKm,
      endKm,
      type,
      avgGradient: netGrade,
      maxGradient: Math.max(Math.abs(maxG), Math.abs(minG)),
      elevationVariance: maxG - minG,
      ascentMeters: posAscent,
    });

    curStart = curEnd;
  }

  // 2. Merge adjacent candidate blocks with the same or compatible type
  const merged: CandidateSegment[] = [];
  if (candidates.length > 0) {
    let current = { ...candidates[0] };

    for (let i = 1; i < candidates.length; i++) {
      const next = candidates[i];
      const combinedSpanKm = next.endKm - current.startKm;

      // Merge if same type and under maxSectorKm
      const sameType = next.type === current.type;
      const bothFlatOrRolling = (current.type === 'flat' && next.type === 'rolling') || (current.type === 'rolling' && next.type === 'flat');

      if ((sameType || (bothFlatOrRolling && combinedSpanKm < minSectorKm * 1.5)) && combinedSpanKm <= maxSectorKm) {
        current.endIndex = next.endIndex;
        current.endKm = next.endKm;
        const totalDistM = (current.endKm - current.startKm) * 1000;
        const startEle = smoothedPoints[current.startIndex].smoothedElevationM;
        const endEle = smoothedPoints[current.endIndex].smoothedElevationM;
        current.avgGradient = totalDistM > 0 ? (endEle - startEle) / totalDistM : 0;
        current.maxGradient = Math.max(current.maxGradient, next.maxGradient);
        current.ascentMeters += next.ascentMeters;
        if (next.type === 'rolling') current.type = 'rolling';
      } else {
        merged.push(current);
        current = { ...next };
      }
    }
    merged.push(current);
  }

  // 3. Enforce minSectorKm by merging tiny segments (< minSectorKm) into their best neighbor
  const consolidated: CandidateSegment[] = [];
  for (let i = 0; i < merged.length; i++) {
    const seg = merged[i];
    const span = seg.endKm - seg.startKm;

    if (span < minSectorKm && consolidated.length > 0) {
      // Merge with previous
      const prev = consolidated[consolidated.length - 1];
      prev.endIndex = seg.endIndex;
      prev.endKm = seg.endKm;
      const totalDistM = (prev.endKm - prev.startKm) * 1000;
      const startEle = smoothedPoints[prev.startIndex].smoothedElevationM;
      const endEle = smoothedPoints[prev.endIndex].smoothedElevationM;
      prev.avgGradient = totalDistM > 0 ? (endEle - startEle) / totalDistM : 0;
      prev.maxGradient = Math.max(prev.maxGradient, seg.maxGradient);
      prev.ascentMeters += seg.ascentMeters;
      // Inherit climb or rolling priority
      if (seg.type === 'climb' && prev.type === 'flat') prev.type = 'climb';
      if (seg.type === 'rolling' && prev.type === 'flat') prev.type = 'rolling';
    } else if (span < minSectorKm && i < merged.length - 1) {
      // Merge into next
      const next = merged[i + 1];
      next.startIndex = seg.startIndex;
      next.startKm = seg.startKm;
      const totalDistM = (next.endKm - next.startKm) * 1000;
      const startEle = smoothedPoints[next.startIndex].smoothedElevationM;
      const endEle = smoothedPoints[next.endIndex].smoothedElevationM;
      next.avgGradient = totalDistM > 0 ? (endEle - startEle) / totalDistM : 0;
      next.maxGradient = Math.max(next.maxGradient, seg.maxGradient);
      next.ascentMeters += seg.ascentMeters;
    } else {
      consolidated.push(seg);
    }
  }

  // Ensure at least 1 sector exists
  if (consolidated.length === 0 && smoothedPoints.length >= 2) {
    consolidated.push({
      startIndex: 0,
      endIndex: smoothedPoints.length - 1,
      startKm: 0,
      endKm: totalDistKm,
      type: 'flat',
      avgGradient: 0,
      maxGradient: 0.02,
      elevationVariance: 0,
      ascentMeters: 50,
    });
  }

  // 4. Convert consolidated segments into game CourseSector objects with rich cycling metadata
  const maxTrackEle = Math.max(...smoothedPoints.map((p) => p.smoothedElevationM));
  const defaultTheme: RouteTheme =
    options.preferredTheme ||
    (maxTrackEle > 1200 ? 'alpine' : totalDistKm > 50 ? 'classic' : 'ardennes');

  const sectors: CourseSector[] = [];

  for (let i = 0; i < consolidated.length; i++) {
    const c = consolidated[i];
    const lenKm = Math.max(0.5, Math.round((c.endKm - c.startKm) * 10) / 10);
    const startKm = Math.round(c.startKm * 10) / 10;
    const endKm = Math.round((c.startKm + lenKm) * 10) / 10;

    const startEle = smoothedPoints[c.startIndex].smoothedElevationM;
    const endEle = smoothedPoints[c.endIndex].smoothedElevationM;
    const verticalMeters = endEle - startEle;
    const avgGrade = Math.max(-0.14, Math.min(0.16, Math.round(c.avgGradient * 1000) / 1000));
    const isLast = i === consolidated.length - 1;

    // Detect if this sector is rolling
    const isUndulated = c.type === 'rolling' || (c.type === 'flat' && c.ascentMeters > 30);
    let undulationFreq = 3.0;
    let undulationAmp = 18.0;

    if (isUndulated) {
      // Estimate amplitude from vertical ripple relief
      undulationAmp = Math.max(8.0, Math.min(28.0, Math.round((c.elevationVariance * 400 + 12) * 10) / 10));
      undulationFreq = Math.max(2.0, Math.min(4.5, Math.round((lenKm > 0 ? (c.ascentMeters / (undulationAmp * 0.5)) / lenKm : 3.0) * 10) / 10));
    }

    // Climb category determination (Cat 4 -> HC)
    let category: CourseSector['category'] = undefined;
    if (isLast && avgGrade >= 0.04) {
      category = 'sprint';
    } else if (c.type === 'climb' || avgGrade >= 0.03) {
      if (verticalMeters >= 700 || (avgGrade >= 0.08 && lenKm >= 6.0)) {
        category = 'hc';
      } else if (verticalMeters >= 400 || (avgGrade >= 0.07 && lenKm >= 4.0)) {
        category = 'cat1';
      } else if (verticalMeters >= 220 || (avgGrade >= 0.055 && lenKm >= 2.5)) {
        category = 'cat2';
      } else if (verticalMeters >= 100 || (avgGrade >= 0.04 && lenKm >= 1.5)) {
        category = 'cat3';
      } else if (verticalMeters >= 40 || avgGrade >= 0.03) {
        category = 'cat4';
      }
    } else if (isLast) {
      category = 'sprint';
    }

    // Name generation: check if any waypoints are inside or near this segment
    const nearbyWaypoint = waypoints.find(
      (w) => w.ele !== undefined && Math.abs(w.ele - endEle) < 30
    );

    let name = '';
    if (nearbyWaypoint) {
      name = nearbyWaypoint.name;
    } else if (c.type === 'climb') {
      const catLabel = category ? category.toUpperCase() : 'Climb';
      name = `${catLabel} Ascent (${(avgGrade * 100).toFixed(1)}%)`;
    } else if (c.type === 'descent') {
      name = `Descent (${(avgGrade * 100).toFixed(1)}%)`;
    } else if (isUndulated) {
      name = `Rolling Terrain (~${(Math.abs(avgGrade) * 100).toFixed(1)}%)`;
    } else {
      name = i === 0 ? 'Start Valley Flat' : isLast ? 'Finishing Straight' : `Flat Transition`;
    }

    // Sector description
    let description = '';
    if (c.type === 'climb') {
      description = `${lenKm.toFixed(1)}km climb gaining +${Math.round(Math.max(0, verticalMeters))}m at ${(avgGrade * 100).toFixed(1)}% average gradient.`;
    } else if (c.type === 'descent') {
      description = `Fast ${lenKm.toFixed(1)}km descent dropping ${Math.round(Math.abs(verticalMeters))}m at ${(avgGrade * 100).toFixed(1)}%. Super-tuck for top speed.`;
    } else if (isUndulated) {
      description = `${lenKm.toFixed(1)}km undulating terrain with rolling crests and punchy rhythm.`;
    } else {
      description = `${lenKm.toFixed(1)}km steady section at ${(avgGrade * 100).toFixed(1)}% grade.`;
    }

    sectors.push({
      id: `gpx-sec-${i + 1}`,
      name,
      startKm,
      endKm,
      avgGradient: avgGrade,
      maxGradient: Math.max(Math.abs(avgGrade), Math.round(c.maxGradient * 1000) / 1000),
      terrainStyle: isUndulated ? 'undulated' : 'steady',
      undulationFrequency: isUndulated ? undulationFreq : 3.0,
      undulationAmplitude: isUndulated ? undulationAmp : 18.0,
      seed: Math.floor(Math.random() * 10000),
      roadType: 'tarmac',
      theme: defaultTheme,
      category,
      description,
    });
  }

  // Adjust contiguous sector start/end km to eliminate rounding gaps
  for (let i = 0; i < sectors.length; i++) {
    if (i === 0) {
      sectors[i].startKm = 0.0;
    } else {
      sectors[i].startKm = sectors[i - 1].endKm;
    }
    const len = Math.max(0.5, Math.round((consolidated[i].endKm - consolidated[i].startKm) * 10) / 10);
    sectors[i].endKm = Math.round((sectors[i].startKm + len) * 10) / 10;
    (sectors[i] as any).lengthKm = len;
  }

  return sectors;
}

/**
 * Pre-computes cumulative Haversine distances in meters for an array of GPX points.
 * Uses precomputed `cumulativeDistanceMeters` if already present, or computes from Haversine.
 */
export function precomputeGpxTrackPoints(
  points: Array<{ lat: number; lon: number; ele: number; cumulativeDistanceMeters?: number; distanceKm?: number }>
): GpxTrackPoint[] {
  if (!Array.isArray(points) || points.length === 0) return [];
  const result: GpxTrackPoint[] = [];
  let cumDist = 0;

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    if (i === 0) {
      cumDist = typeof pt.cumulativeDistanceMeters === 'number' ? pt.cumulativeDistanceMeters : 0;
    } else if (typeof pt.cumulativeDistanceMeters === 'number') {
      cumDist = pt.cumulativeDistanceMeters;
    } else {
      const prev = points[i - 1];
      cumDist += haversineDistanceMeters(prev.lat, prev.lon, pt.lat, pt.lon);
    }
    result.push({
      lat: pt.lat,
      lon: pt.lon,
      ele: pt.ele,
      cumulativeDistanceMeters: Math.round(cumDist * 100) / 100,
    });
  }
  return result;
}

/**
 * Extracts a lightweight [lat, lon] spine sampled roughly every `sampleStepM` meters
 * (default 250m) along a GPX track while preserving exact start and finish points.
 */
export function extractGeoPointsSpine(
  trackPoints:
    | ReadonlyArray<{
        lat: number;
        lon: number;
        cumulativeDistanceMeters?: number;
        distanceKm?: number;
      }>
    | undefined,
  sampleStepM: number = 250
): [number, number][] {
  if (!Array.isArray(trackPoints) || trackPoints.length < 2) return [];
  const stepM = Math.max(50, sampleStepM);
  const roundCoord = (v: number) => Math.round(v * 1e5) / 1e5;

  const normalized: Array<{ lat: number; lon: number; distM: number }> = [];
  let runningDist = 0;

  for (let i = 0; i < trackPoints.length; i++) {
    const pt = trackPoints[i];
    if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) continue;
    if (pt.lat < -90 || pt.lat > 90 || pt.lon < -180 || pt.lon > 180) continue;

    let distM: number;
    if (
      typeof pt.cumulativeDistanceMeters === 'number' &&
      Number.isFinite(pt.cumulativeDistanceMeters)
    ) {
      distM = pt.cumulativeDistanceMeters;
    } else if (typeof pt.distanceKm === 'number' && Number.isFinite(pt.distanceKm)) {
      distM = pt.distanceKm * 1000;
    } else if (normalized.length > 0) {
      const prev = normalized[normalized.length - 1];
      runningDist += haversineDistanceMeters(prev.lat, prev.lon, pt.lat, pt.lon);
      distM = runningDist;
    } else {
      distM = 0;
    }

    runningDist = distM;
    normalized.push({ lat: pt.lat, lon: pt.lon, distM });
  }

  if (normalized.length < 2) return [];

  const totalDistM = normalized[normalized.length - 1].distM;
  if (totalDistM <= 1) {
    const first = normalized[0];
    const last = normalized[normalized.length - 1];
    return [
      [roundCoord(first.lat), roundCoord(first.lon)],
      [roundCoord(last.lat), roundCoord(last.lon)],
    ];
  }

  const sampleCount = Math.max(1, Math.round(totalDistM / stepM));
  const actualStepM = totalDistM / sampleCount;
  const spine: [number, number][] = [];
  let srcIdx = 0;

  for (let s = 0; s <= sampleCount; s++) {
    const targetM = s === sampleCount ? totalDistM : s * actualStepM;
    while (srcIdx < normalized.length - 2 && normalized[srcIdx + 1].distM < targetM) {
      srcIdx++;
    }
    const p0 = normalized[srcIdx];
    const p1 = normalized[Math.min(normalized.length - 1, srcIdx + 1)];
    const span = p1.distM - p0.distM;
    const t = span > 1e-6 ? Math.max(0, Math.min(1, (targetM - p0.distM) / span)) : 0;
    const lat = p0.lat + t * (p1.lat - p0.lat);
    const lon = p0.lon + t * (p1.lon - p0.lon);
    spine.push([roundCoord(lat), roundCoord(lon)]);
  }

  return spine;
}

/**
 * Linearly interpolates lat, lon, and elevation along GPX trackpoints based on
 * cumulative rider distance in meters. Wraps via modulo when distance exceeds course length
 * (looping courses) while preserving the final endpoint at exact course completion.
 */
export function getInterpolatedGpxPoint(
  currentDistanceMeters: number,
  trackPoints: GpxTrackPoint[] | undefined
): { lat: number; lon: number; ele: number } | null {
  if (!trackPoints || trackPoints.length === 0) return null;
  if (trackPoints.length === 1) {
    return { lat: trackPoints[0].lat, lon: trackPoints[0].lon, ele: trackPoints[0].ele };
  }

  const firstDist = trackPoints[0].cumulativeDistanceMeters;
  const totalCourseDistance = trackPoints[trackPoints.length - 1].cumulativeDistanceMeters;

  if (totalCourseDistance <= firstDist) {
    return { lat: trackPoints[0].lat, lon: trackPoints[0].lon, ele: trackPoints[0].ele };
  }

  let targetDist = currentDistanceMeters;
  if (targetDist <= firstDist) {
    return { lat: trackPoints[0].lat, lon: trackPoints[0].lon, ele: trackPoints[0].ele };
  }
  if (targetDist > totalCourseDistance) {
    targetDist = targetDist % totalCourseDistance;
  } else if (targetDist === totalCourseDistance) {
    const last = trackPoints[trackPoints.length - 1];
    return { lat: last.lat, lon: last.lon, ele: last.ele };
  }

  // Binary search for surrounding trackpoints p1 and p2 where p1.dist <= targetDist <= p2.dist
  let low = 0;
  let high = trackPoints.length - 1;
  while (low < high - 1) {
    const mid = (low + high) >> 1;
    if (trackPoints[mid].cumulativeDistanceMeters <= targetDist) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const p1 = trackPoints[low];
  const p2 = trackPoints[high];
  const span = p2.cumulativeDistanceMeters - p1.cumulativeDistanceMeters;
  if (span <= 1e-6) {
    return { lat: p1.lat, lon: p1.lon, ele: p1.ele };
  }

  const t = Math.max(0, Math.min(1, (targetDist - p1.cumulativeDistanceMeters) / span));
  return {
    lat: p1.lat + t * (p2.lat - p1.lat),
    lon: p1.lon + t * (p2.lon - p1.lon),
    ele: p1.ele + t * (p2.ele - p1.ele),
  };
}

const routeGpxTrackCache = new Map<string, GpxTrackPoint[]>();

function resolveAssetFetchCandidates(gpxUrl: string): string[] {
  const candidates: string[] = [];
  const baseUrl =
    typeof import.meta !== 'undefined' && (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL
      ? (import.meta as unknown as { env?: { BASE_URL?: string } }).env!.BASE_URL!
      : '/';

  if (gpxUrl.startsWith('/') && baseUrl && baseUrl !== '/') {
    const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const cleanRel = gpxUrl.replace(/^\/+/, '');
    candidates.push(`${cleanBase}${cleanRel}`);
  }
  candidates.push(gpxUrl);
  return candidates;
}

/**
 * Resolves full GPS trackpoints for any GPX-backed CourseRoute.
 * Uses attached `route.gpxTrackPoints` if available, or fetches `route.gpxUrl` and caches it.
 */
export async function resolveRouteGpxTrackPoints(
  route: CourseRoute | null | undefined
): Promise<GpxTrackPoint[] | undefined> {
  if (!route) return undefined;
  if (route.gpxTrackPoints && route.gpxTrackPoints.length >= 2) {
    routeGpxTrackCache.set(route.id, route.gpxTrackPoints);
    return route.gpxTrackPoints;
  }

  const cachedById = routeGpxTrackCache.get(route.id);
  if (cachedById && cachedById.length >= 2) return cachedById;

  if (route.gpxUrl) {
    const cachedByUrl = routeGpxTrackCache.get(route.gpxUrl);
    if (cachedByUrl && cachedByUrl.length >= 2) {
      routeGpxTrackCache.set(route.id, cachedByUrl);
      return cachedByUrl;
    }

    if (typeof fetch === 'function') {
      const candidates = resolveAssetFetchCandidates(route.gpxUrl);
      for (const candidateUrl of candidates) {
        try {
          const res = await fetch(candidateUrl);
          if (!res.ok) continue;
          const xml = await res.text();
          if (!xml || !xml.includes('<')) continue;
          const parsed = parseGpx(xml);
          const track = precomputeGpxTrackPoints(parsed.points);
          if (track.length >= 2) {
            routeGpxTrackCache.set(route.gpxUrl, track);
            routeGpxTrackCache.set(route.id, track);
            return track;
          }
        } catch {
          // Try next URL candidate
        }
      }
    }
  }

  return undefined;
}

export const MAX_GPX_LAPS = 20;

export interface LoopDetectionResult {
  isLoop: boolean;
  gapMeters: number;
  singleLapDistanceKm: number;
}

/**
 * Determines whether a GPX track or CourseRoute forms a closed circuit loop.
 * A course counts as a loop when its total single-lap distance is >= 0.3 km and
 * its start & finish GPS coordinates lie within max(350m, min(1200m, 5% of lap)).
 */
export function detectGpxLoop(input: {
  startCoord?: GeoCoord;
  finishCoord?: GeoCoord;
  gpxTrackPoints?: GpxTrackPoint[];
  totalDistanceKm?: number;
  singleLapDistanceKm?: number;
  lapCount?: number;
  isLoop?: boolean;
  loopGapMeters?: number;
} | null | undefined): LoopDetectionResult {
  if (!input) {
    return { isLoop: false, gapMeters: Infinity, singleLapDistanceKm: 0 };
  }

  const lapCount = Math.max(1, Math.round(input.lapCount || 1));
  const singleLapDistanceKm =
    typeof input.singleLapDistanceKm === 'number' && input.singleLapDistanceKm > 0
      ? input.singleLapDistanceKm
      : typeof input.totalDistanceKm === 'number' && input.totalDistanceKm > 0
      ? Math.round((input.totalDistanceKm / lapCount) * 100) / 100
      : 0;

  const start =
    input.startCoord ||
    (input.gpxTrackPoints && input.gpxTrackPoints.length >= 2
      ? { lat: input.gpxTrackPoints[0].lat, lon: input.gpxTrackPoints[0].lon }
      : undefined);
  const finish =
    input.finishCoord ||
    (input.gpxTrackPoints && input.gpxTrackPoints.length >= 2
      ? {
          lat: input.gpxTrackPoints[input.gpxTrackPoints.length - 1].lat,
          lon: input.gpxTrackPoints[input.gpxTrackPoints.length - 1].lon,
        }
      : undefined);

  if (!start || !finish || !Number.isFinite(start.lat) || !Number.isFinite(finish.lat)) {
    return {
      isLoop: Boolean(input.isLoop),
      gapMeters: typeof input.loopGapMeters === 'number' ? input.loopGapMeters : Infinity,
      singleLapDistanceKm,
    };
  }

  const gapMeters = Math.round(haversineDistanceMeters(start.lat, start.lon, finish.lat, finish.lon));
  const maxAllowedGapMeters = Math.max(350, Math.min(1200, singleLapDistanceKm * 1000 * 0.05));
  const isLoop = singleLapDistanceKm >= 0.3 && gapMeters <= maxAllowedGapMeters;

  return {
    isLoop,
    gapMeters,
    singleLapDistanceKm,
  };
}

/**
 * Strips any trailing " (N Laps)" suffix from a route name so changing lap counts
 * never duplicates suffixes.
 */
export function stripLapSuffix(name: string): string {
  return (name || '').replace(/\s*\(\d+\s+Laps?\)\s*$/i, '').trim();
}

/**
 * Losslessly extracts Lap 1 from a multi-lap CourseRoute (or returns a clean
 * single-lap copy if the route is already 1 lap).
 */
export function extractSingleLapRoute(route: CourseRoute): CourseRoute {
  const loopInfo = detectGpxLoop(route);
  const currentLaps = Math.max(1, Math.round(route.lapCount || 1));
  const baseName = stripLapSuffix(route.name);

  if (currentLaps <= 1) {
    return {
      ...route,
      name: baseName || route.name,
      isLoop: loopInfo.isLoop || route.isLoop,
      ...(Number.isFinite(loopInfo.gapMeters) ? { loopGapMeters: loopInfo.gapMeters } : {}),
      lapCount: 1,
      singleLapDistanceKm: route.singleLapDistanceKm || route.totalDistanceKm,
    };
  }

  const singleLapKm =
    typeof route.singleLapDistanceKm === 'number' && route.singleLapDistanceKm > 0
      ? route.singleLapDistanceKm
      : Math.round((route.totalDistanceKm / currentLaps) * 100) / 100;
  const singleLapMeters = singleLapKm * 1000;
  const epsKm = 0.05;

  // Recover lap-1 sectors (strip -lap1 suffix if present)
  const sectorsPerLap =
    route.sectors.length >= currentLaps && route.sectors.length % currentLaps === 0
      ? route.sectors.length / currentLaps
      : null;

  const rawLap1Sectors = sectorsPerLap
    ? route.sectors.slice(0, sectorsPerLap)
    : route.sectors.filter((s) => s.startKm < singleLapKm - epsKm);

  const lap1Sectors: CourseSector[] = (rawLap1Sectors.length > 0 ? rawLap1Sectors : route.sectors.slice(0, 1)).map(
    (s, idx, arr) => {
      const cleanId = s.id.replace(/-lap\d+$/i, '');
      const startKm = idx === 0 ? 0 : Math.round(s.startKm * 100) / 100;
      const endKm = idx === arr.length - 1 ? singleLapKm : Math.min(singleLapKm, Math.round(s.endKm * 100) / 100);
      return {
        ...s,
        id: cleanId,
        startKm,
        endKm,
        lengthKm: Math.round(Math.max(0.1, endKm - startKm) * 100) / 100,
      };
    }
  );

  // Recover lap-1 GPX profile
  const lap1Profile = route.gpxProfile?.points?.length
    ? {
        ...route.gpxProfile,
        points: route.gpxProfile.points.filter((pt) => pt.distanceKm <= singleLapKm + 0.02),
      }
    : undefined;

  // Recover lap-1 GPX track points
  const lap1TrackPoints = route.gpxTrackPoints?.length
    ? route.gpxTrackPoints.filter((pt) => pt.cumulativeDistanceMeters <= singleLapMeters + 25)
    : undefined;

  // Recover lap-1 banners
  const lap1Banners: CourseBanner[] | undefined = Array.isArray(route.banners)
    ? route.banners
        .filter((b) => b.distanceKm <= singleLapKm + 0.02)
        .map((b) => ({
          ...b,
          id: b.id.replace(/-lap\d+$/i, ''),
          name: b.name.replace(/^L\d+\s*·\s*/i, ''),
        }))
    : undefined;

  // Recover lap-1 feed stations
  const lap1Feeds = Array.isArray(route.feedStationsKm)
    ? route.feedStationsKm.filter((km) => km <= singleLapKm + 0.02)
    : undefined;

  // Recover lap-1 bridge/tunnel structure spans
  const lap1StructureSpans = Array.isArray(route.structureSpans)
    ? route.structureSpans
        .filter((s) => s.startM < singleLapMeters - 1)
        .map((s) => ({
          ...s,
          endM: Math.min(singleLapMeters, s.endM),
        }))
    : undefined;

  return {
    ...route,
    name: baseName || route.name,
    totalDistanceKm: singleLapKm,
    totalAscentMeters: Math.max(0, Math.round(route.totalAscentMeters / currentLaps)),
    sectors: lap1Sectors,
    isLoop: loopInfo.isLoop || route.isLoop,
    ...(Number.isFinite(loopInfo.gapMeters) ? { loopGapMeters: loopInfo.gapMeters } : {}),
    lapCount: 1,
    singleLapDistanceKm: singleLapKm,
    ...(lap1Profile ? { gpxProfile: lap1Profile } : {}),
    ...(lap1TrackPoints ? { gpxTrackPoints: lap1TrackPoints } : {}),
    ...(lap1Banners !== undefined ? { banners: lap1Banners } : {}),
    ...(lap1Feeds !== undefined ? { feedStationsKm: lap1Feeds } : {}),
    ...(lap1StructureSpans !== undefined ? { structureSpans: lap1StructureSpans } : {}),
  };
}

/**
 * Repeats a loop CourseRoute cleanly for `requestedLaps` (1..20) laps.
 * Repeats sectors, gpxProfile points, gpxTrackPoints, banners, and explicit
 * feed stations seamlessly with strictly ascending distances and zero seam gaps.
 * Calling with a different lap count on an already multi-lap route is lossless.
 */
export function buildMultiLapRoute(route: CourseRoute, requestedLaps: number): CourseRoute {
  const laps = Math.max(1, Math.min(MAX_GPX_LAPS, Math.round(requestedLaps || 1)));
  const singleLap = extractSingleLapRoute(route);

  if (laps === 1) {
    return singleLap;
  }

  const lapKm = singleLap.singleLapDistanceKm || singleLap.totalDistanceKm;
  const totalDistanceKm = Math.round(lapKm * laps * 100) / 100;
  const totalAscentMeters = Math.round(singleLap.totalAscentMeters * laps);

  // Repeat sectors contiguously across all laps
  const sectors: CourseSector[] = [];
  for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
    const offsetKm = lapIdx * lapKm;
    const baseSectors = singleLap.sectors;
    for (let sIdx = 0; sIdx < baseSectors.length; sIdx++) {
      const s = baseSectors[sIdx];
      const isVeryFirst = lapIdx === 0 && sIdx === 0;
      const isVeryLast = lapIdx === laps - 1 && sIdx === baseSectors.length - 1;
      const prevEnd = sectors.length > 0 ? sectors[sectors.length - 1].endKm : 0;
      const startKm = isVeryFirst ? 0 : prevEnd;
      const rawEndKm =
        sIdx === baseSectors.length - 1
          ? Math.round((lapIdx + 1) * lapKm * 100) / 100
          : Math.round((offsetKm + s.endKm) * 100) / 100;
      const endKm = isVeryLast ? totalDistanceKm : Math.max(startKm + 0.05, rawEndKm);
      sectors.push({
        ...s,
        id: `${s.id.replace(/-lap\d+$/i, '')}-lap${lapIdx + 1}`,
        startKm,
        endKm,
        lengthKm: Math.round(Math.max(0.05, endKm - startKm) * 100) / 100,
      });
    }
  }

  // Repeat smoothed GPX elevation profile points with strictly ascending distanceKm
  let gpxProfile = singleLap.gpxProfile;
  if (singleLap.gpxProfile?.points && singleLap.gpxProfile.points.length >= 2) {
    const basePts = singleLap.gpxProfile.points;
    const baseSpanKm = basePts[basePts.length - 1].distanceKm || lapKm;
    const repeatedPts: typeof basePts = [];
    for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
      const offsetKm = lapIdx * baseSpanKm;
      const startIndex = lapIdx === 0 ? 0 : 1; // avoid duplicate seam point at 0
      for (let i = startIndex; i < basePts.length; i++) {
        const pt = basePts[i];
        repeatedPts.push({
          ...pt,
          distanceKm: Math.round((offsetKm + pt.distanceKm) * 1000) / 1000,
        });
      }
    }
    gpxProfile = {
      ...singleLap.gpxProfile,
      points: repeatedPts,
    };
  }

  // Repeat raw GPX trackpoints with strictly ascending cumulativeDistanceMeters (for FIT export)
  let gpxTrackPoints = singleLap.gpxTrackPoints;
  if (singleLap.gpxTrackPoints && singleLap.gpxTrackPoints.length >= 2) {
    const baseTrack = singleLap.gpxTrackPoints;
    const baseSpanMeters = baseTrack[baseTrack.length - 1].cumulativeDistanceMeters || lapKm * 1000;
    const repeatedTrack: GpxTrackPoint[] = [];
    for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
      const offsetMeters = lapIdx * baseSpanMeters;
      const startIndex = lapIdx === 0 ? 0 : 1;
      for (let i = startIndex; i < baseTrack.length; i++) {
        const pt = baseTrack[i];
        repeatedTrack.push({
          ...pt,
          cumulativeDistanceMeters: Math.round((offsetMeters + pt.cumulativeDistanceMeters) * 100) / 100,
        });
      }
    }
    gpxTrackPoints = repeatedTrack;
  }

  // Repeat KOM & Sprint banners cleanly on every lap
  let banners: CourseBanner[] | undefined = singleLap.banners;
  if (Array.isArray(singleLap.banners) && singleLap.banners.length > 0) {
    const repeatedBanners: CourseBanner[] = [];
    for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
      const offsetKm = lapIdx * lapKm;
      for (const b of singleLap.banners) {
        const distKm = Math.round((offsetKm + b.distanceKm) * 10) / 10;
        if (distKm <= totalDistanceKm - 0.3) {
          repeatedBanners.push({
            ...b,
            id: `${b.id.replace(/-lap\d+$/i, '')}-lap${lapIdx + 1}`,
            distanceKm: distKm,
            name: `L${lapIdx + 1} · ${b.name.replace(/^L\d+\s*·\s*/i, '')}`,
          });
        }
      }
    }
    banners = repeatedBanners;
  }

  // Repeat explicit feed stations if configured
  let feedStationsKm = singleLap.feedStationsKm;
  if (Array.isArray(singleLap.feedStationsKm) && singleLap.feedStationsKm.length > 0) {
    const repeatedFeeds: number[] = [];
    for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
      const offsetKm = lapIdx * lapKm;
      for (const km of singleLap.feedStationsKm) {
        const nextKm = Math.round((offsetKm + km) * 10) / 10;
        if (nextKm < totalDistanceKm - 0.5) {
          repeatedFeeds.push(nextKm);
        }
      }
    }
    feedStationsKm = repeatedFeeds;
  }

  // Repeat bridge/tunnel structure spans cleanly across every lap
  let structureSpans = singleLap.structureSpans;
  if (Array.isArray(singleLap.structureSpans) && singleLap.structureSpans.length > 0) {
    const lapMeters = lapKm * 1000;
    const repeatedSpans: NonNullable<CourseRoute['structureSpans']> = [];
    for (let lapIdx = 0; lapIdx < laps; lapIdx++) {
      const offsetM = lapIdx * lapMeters;
      for (const s of singleLap.structureSpans) {
        repeatedSpans.push({
          ...s,
          startM: Math.round((offsetM + s.startM) * 10) / 10,
          endM: Math.round((offsetM + s.endM) * 10) / 10,
        });
      }
    }
    structureSpans = repeatedSpans;
  }

  const baseName = stripLapSuffix(singleLap.name);

  return {
    ...singleLap,
    name: `${baseName} (${laps} Laps)`,
    totalDistanceKm,
    totalAscentMeters,
    sectors,
    isLoop: true,
    lapCount: laps,
    singleLapDistanceKm: lapKm,
    ...(gpxProfile ? { gpxProfile } : {}),
    ...(gpxTrackPoints ? { gpxTrackPoints } : {}),
    ...(banners !== undefined ? { banners } : {}),
    ...(feedStationsKm !== undefined ? { feedStationsKm } : {}),
    ...(structureSpans !== undefined ? { structureSpans } : {}),
  };
}

/**
 * Computes the rider's current 1-indexed lap number on a multi-lap route,
 * or null if the route is a single-lap / point-to-point course.
 */
export function getActiveLapNumber(
  distanceMeters: number,
  route: Pick<CourseRoute, 'lapCount' | 'singleLapDistanceKm' | 'totalDistanceKm'> | null | undefined
): { currentLap: number; totalLaps: number } | null {
  if (!route || !route.lapCount || route.lapCount <= 1) return null;
  const totalLaps = Math.max(1, Math.round(route.lapCount));
  const lapMeters =
    (route.singleLapDistanceKm && route.singleLapDistanceKm > 0
      ? route.singleLapDistanceKm
      : route.totalDistanceKm / totalLaps) * 1000;
  if (lapMeters <= 0) return null;

  const clampedDist = Math.max(0, distanceMeters);
  const currentLap = Math.min(totalLaps, Math.floor(clampedDist / lapMeters) + 1);
  return { currentLap, totalLaps };
}


