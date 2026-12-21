/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseBanner, CourseSector } from './types.ts';

export type ProfileRoadSurface = 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';

export interface RoadSurfaceStripStyle {
  id: ProfileRoadSurface;
  label: string;
  shortLabel: string;
  stripColor: string;
  textColor: string;
}

/**
 * Shared road surface strip colors and labels used by both the Course Editor
 * and the live in-race elevation profile so visual encoding stays in sync.
 */
export const ROAD_SURFACE_STRIP_STYLE: Record<ProfileRoadSurface, RoadSurfaceStripStyle> = {
  tarmac: {
    id: 'tarmac',
    label: 'Tarmac',
    shortLabel: 'Tarmac',
    stripColor: '#78716c',
    textColor: '#94a3b8',
  },
  cobbles: {
    id: 'cobbles',
    label: 'Pavé Cobbles',
    shortLabel: 'Pavé',
    stripColor: '#cbd5e1',
    textColor: '#e2e8f0',
  },
  sterrato: {
    id: 'sterrato',
    label: 'Sterrato Gravel',
    shortLabel: 'Gravel',
    stripColor: '#d97706',
    textColor: '#fbbf24',
  },
  ribinou: {
    id: 'ribinou',
    label: 'Ribinou / Double-Track',
    shortLabel: 'Ribinou',
    stripColor: '#65a30d',
    textColor: '#a3e635',
  },
};

export interface NonTarmacSurfaceSegment {
  roadType: 'cobbles' | 'sterrato' | 'ribinou';
  startKm: number;
  endKm: number;
  label: string;
}

export interface ClippedNonTarmacSurfaceSegment extends NonTarmacSurfaceSegment {
  originalStartKm: number;
  originalEndKm: number;
}

/**
 * Extracts non-tarmac road surface sectors (cobbles / sterrato) from a course
 * and merges contiguous sectors of the same surface type into clean profile bands.
 */
export function extractNonTarmacSurfaceSegments(
  sectors: CourseSector[] | undefined,
  totalDistanceKm: number
): NonTarmacSurfaceSegment[] {
  if (!Array.isArray(sectors) || sectors.length === 0 || totalDistanceKm <= 0) {
    return [];
  }

  const raw: NonTarmacSurfaceSegment[] = [];
  for (const sec of sectors) {
    if (sec.roadType !== 'cobbles' && sec.roadType !== 'sterrato' && sec.roadType !== 'ribinou') continue;
    const startKm = Math.max(0, Math.min(totalDistanceKm, sec.startKm));
    const endKm = Math.max(startKm, Math.min(totalDistanceKm, sec.endKm));
    if (endKm - startKm < 0.02) continue;
    raw.push({
      roadType: sec.roadType,
      startKm,
      endKm,
      label: sec.name || ROAD_SURFACE_STRIP_STYLE[sec.roadType].label,
    });
  }

  raw.sort((a, b) => a.startKm - b.startKm);

  const merged: NonTarmacSurfaceSegment[] = [];
  for (const seg of raw) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.roadType === seg.roadType &&
      seg.startKm <= prev.endKm + 0.05
    ) {
      prev.endKm = Math.max(prev.endKm, seg.endKm);
      if (prev.label !== seg.label) {
        prev.label = ROAD_SURFACE_STRIP_STYLE[seg.roadType].label;
      }
    } else {
      merged.push({ ...seg });
    }
  }

  return merged;
}

/**
 * Clips merged non-tarmac surface segments to the currently visible elevation
 * profile range [viewStartKm, viewEndKm], supporting both full and zoomed views.
 */
export function clipNonTarmacSurfaceSegments(
  segments: NonTarmacSurfaceSegment[],
  viewStartKm: number,
  viewEndKm: number
): ClippedNonTarmacSurfaceSegment[] {
  if (!Array.isArray(segments) || segments.length === 0 || viewEndKm <= viewStartKm) {
    return [];
  }

  const clipped: ClippedNonTarmacSurfaceSegment[] = [];
  for (const seg of segments) {
    if (seg.endKm <= viewStartKm || seg.startKm >= viewEndKm) continue;
    const startKm = Math.max(viewStartKm, seg.startKm);
    const endKm = Math.min(viewEndKm, seg.endKm);
    if (endKm <= startKm) continue;
    clipped.push({
      roadType: seg.roadType,
      startKm,
      endKm,
      originalStartKm: seg.startKm,
      originalEndKm: seg.endKm,
      label: seg.label,
    });
  }
  return clipped;
}

export interface ProfileElevationBounds {
  minEle: number;
  maxEle: number;
  gridElevations: number[];
}

/**
 * Computes padded vertical elevation bounds and clean interior grid lines for a course profile.
 * Enforces a sensible minimum elevation span so pancake-flat routes remain visually accurate.
 */
export function computeProfileElevationBounds(
  points: Array<{ elevationM: number }>,
  maxGridLines: number = 4
): ProfileElevationBounds {
  if (!points || points.length === 0) {
    return { minEle: 0, maxEle: 100, gridElevations: [50] };
  }

  let rawMin = Infinity;
  let rawMax = -Infinity;
  for (const p of points) {
    if (Number.isFinite(p.elevationM)) {
      if (p.elevationM < rawMin) rawMin = p.elevationM;
      if (p.elevationM > rawMax) rawMax = p.elevationM;
    }
  }

  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
    return { minEle: 0, maxEle: 100, gridElevations: [50] };
  }

  const rawSpan = Math.max(0, rawMax - rawMin);
  const minSpan = 60;
  const paddedMin = rawMin - Math.max(10, rawSpan * 0.12);
  const paddedMax = Math.max(paddedMin + minSpan, rawMax + Math.max(18, rawSpan * 0.24));

  const minEle = Math.floor(paddedMin / 10) * 10;
  const maxEle = Math.ceil(paddedMax / 10) * 10;
  const span = Math.max(20, maxEle - minEle);

  const step =
    span <= 100 ? 25 :
    span <= 260 ? 50 :
    span <= 600 ? 100 :
    span <= 1400 ? 250 : 500;

  const gridElevations: number[] = [];
  const first = Math.ceil((minEle + step * 0.35) / step) * step;
  for (let ele = first; ele < maxEle - step * 0.2; ele += step) {
    gridElevations.push(ele);
    if (gridElevations.length >= maxGridLines) break;
  }

  return { minEle, maxEle, gridElevations };
}

export interface StaggeredBannerPin {
  banner: CourseBanner;
  xFraction: number;
  staggerRow: number; // 0 = top row, 1 = middle row, 2 = lower row
}

/**
 * Assigns deterministic horizontal fractions and vertical stagger rows (0..2)
 * so closely clustered KOM and Sprint pins never collide visually.
 */
export function computeStaggeredBannerPins(
  banners: CourseBanner[] | undefined,
  totalDistanceKm: number,
  minSpacingFraction: number = 0.085
): StaggeredBannerPin[] {
  if (!Array.isArray(banners) || banners.length === 0 || totalDistanceKm <= 0) {
    return [];
  }

  const sorted = [...banners].sort((a, b) => a.distanceKm - b.distanceKm);
  const rowLastFraction = [-1, -1, -1];
  const pins: StaggeredBannerPin[] = [];

  for (const banner of sorted) {
    const xFraction = Math.max(0.01, Math.min(0.99, banner.distanceKm / totalDistanceKm));
    let chosenRow = 0;
    for (let r = 0; r < rowLastFraction.length; r++) {
      if (rowLastFraction[r] < 0 || xFraction - rowLastFraction[r] >= minSpacingFraction) {
        chosenRow = r;
        break;
      }
      // If all rows are tight, pick the row with the largest gap from its previous pin
      if (r === rowLastFraction.length - 1) {
        let bestRow = 0;
        let bestGap = -Infinity;
        for (let k = 0; k < rowLastFraction.length; k++) {
          const gap = xFraction - rowLastFraction[k];
          if (gap > bestGap) {
            bestGap = gap;
            bestRow = k;
          }
        }
        chosenRow = bestRow;
      }
    }
    rowLastFraction[chosenRow] = xFraction;
    pins.push({ banner, xFraction, staggerRow: chosenRow });
  }

  return pins;
}

/**
 * Computes evenly spaced rounded kilometer ticks along the bottom X-axis.
 */
export function computeDistanceAxisTicks(
  totalDistanceKm: number,
  targetTicks: number = 5
): number[] {
  if (!Number.isFinite(totalDistanceKm) || totalDistanceKm <= 0) {
    return [0];
  }
  const roughStep = totalDistanceKm / Math.max(2, targetTicks);
  const niceSteps = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100];
  const step =
    niceSteps.find((s) => s >= roughStep) ?? Math.ceil(roughStep / 50) * 50;

  const ticks: number[] = [0];
  for (let km = step; km < totalDistanceKm - step * 0.35; km += step) {
    ticks.push(km);
  }
  ticks.push(Math.round(totalDistanceKm * 10) / 10);
  return ticks;
}
