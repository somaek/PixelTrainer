/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AeroPosture, CourseRoute, RiderState } from './types.ts';
import {
  calculateInstantaneousAcceleration,
  getCrrForRoadType,
} from './physics.ts';
import {
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
} from './track.ts';

export const GEL_INTERVAL_MINUTES = 45;
export const STARTING_GELS = 1;
export const GEL_COOLDOWN_SECONDS = 45;
export const GEL_GLYCOGEN_RESTORE_PERCENT = 30;

export interface RouteNutritionAnalysis {
  expectedMinutes: number;
  estimatedAvgKph: number;
  recommendedFeedStationsKm: number[];
  totalGelsRecommended: number;
}

/**
 * Estimates steady-state peloton cruising power and aero posture for a given slope & surface
 * so course duration predictions accurately reflect flat speed vs sustained climbs vs descents.
 */
function getPelotonCruisingEffort(
  gradient: number,
  roadType?: 'tarmac' | 'cobbles' | 'sterrato'
): { powerWatts: number; posture: AeroPosture } {
  const surfaceBump = roadType === 'cobbles' ? 20 : roadType === 'sterrato' ? 12 : 0;

  if (gradient < -0.025) {
    return {
      powerWatts: 150,
      posture: 'super-tuck',
    };
  }

  if (gradient > 0.015) {
    const climbExtra = Math.min(120, (gradient - 0.015) * 1800);
    return {
      powerWatts: 255 + climbExtra + surfaceBump * 0.5,
      posture: gradient >= 0.07 ? 'standing' : 'hoods',
    };
  }

  return {
    powerWatts: 255 + surfaceBump,
    posture: 'hoods',
  };
}

/**
 * Solves steady-state equilibrium peloton speed (m/s) via binary search on net force balance.
 */
export function solvePelotonSteadySpeedMps(
  gradient: number,
  altitudeMeters: number,
  crr: number,
  roadType?: 'tarmac' | 'cobbles' | 'sterrato'
): number {
  const { powerWatts, posture } = getPelotonCruisingEffort(gradient, roadType);
  const totalMassKg = 77.0; // Representative rider (69kg) + race bike (8kg)
  const cdaBase = 0.305;
  const draftReduction = 0.25; // Average mid-pack drafting shelter

  let low = 1.4;
  let high = 23.0;

  for (let iter = 0; iter < 18; iter++) {
    const mid = (low + high) * 0.5;
    const accel = calculateInstantaneousAcceleration({
      powerWatts,
      speedMps: mid,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction,
      posture,
      altitudeMeters,
      crr,
    });

    if (accel > 0) {
      low = mid;
    } else {
      high = mid;
    }
  }

  let eqSpeed = (low + high) * 0.5;
  // Peloton moderates descending speeds around hairpins and corners (~73.8 km/h max average)
  if (gradient < -0.02) {
    eqSpeed = Math.min(20.5, eqSpeed);
  }
  return Math.max(1.8, eqSpeed);
}

/**
 * Normalizes custom Feed Station distances (km):
 * - Rounds to 0.1 km
 * - Clamps cleanly inside (0.5 km, totalDistanceKm - 0.5 km)
 * - Sorts ascending and removes duplicates closer than 0.5 km
 */
export function normalizeFeedStationsKm(
  stationsKm: number[],
  totalDistanceKm: number
): number[] {
  if (!Array.isArray(stationsKm) || totalDistanceKm <= 1.2) return [];

  const minKm = 0.5;
  const maxKm = Math.max(minKm + 0.1, totalDistanceKm - 0.5);

  const cleaned = stationsKm
    .map((km) => Math.round(Number(km) * 10) / 10)
    .filter((km) => Number.isFinite(km) && km >= minKm && km <= maxKm)
    .sort((a, b) => a - b);

  const deduped: number[] = [];
  for (const km of cleaned) {
    if (deduped.length === 0 || km - deduped[deduped.length - 1] >= 0.5) {
      deduped.push(km);
    }
  }

  return deduped;
}

/**
 * Analyzes expected peloton riding duration across every climb, flat, descent, and surface
 * of a route, determines the number of 45-minute feed zones needed (`floor(expectedMinutes / 45)`),
 * and distributes them evenly across the course (`i / (N + 1)` fractions).
 */
export function analyzeRouteNutrition(route: CourseRoute): RouteNutritionAnalysis {
  const totalKm = Math.max(0.5, route.totalDistanceKm || 0);
  const totalMeters = totalKm * 1000;
  const sliceCount = Math.max(24, Math.min(400, Math.round(totalMeters / 220)));
  const sliceMeters = totalMeters / sliceCount;

  let cumulativeMinutes = 0;

  for (let i = 0; i < sliceCount; i++) {
    const startM = i * sliceMeters;
    const endM = (i + 1) * sliceMeters;
    const midM = (startM + endM) * 0.5;

    const altitudeM = getElevationAtDistance(midM, route);
    const gradient = getGradientAtDistance(midM, route);
    const sector = getSectorAtDistance(midM, route);
    const crr = getCrrForRoadType(sector?.roadType);

    const speedMps = solvePelotonSteadySpeedMps(
      gradient,
      altitudeM,
      crr,
      sector?.roadType
    );

    const sliceMinutes = sliceMeters / speedMps / 60;
    cumulativeMinutes += sliceMinutes;
  }

  const expectedMinutes = Math.max(1, Math.round(cumulativeMinutes));
  const stationCount = Math.floor(expectedMinutes / GEL_INTERVAL_MINUTES);

  const rawEvenStationsKm: number[] = [];
  for (let i = 1; i <= stationCount; i++) {
    rawEvenStationsKm.push((i / (stationCount + 1)) * totalKm);
  }
  const recommendedFeedStationsKm = normalizeFeedStationsKm(rawEvenStationsKm, totalKm);

  const estimatedAvgKph =
    cumulativeMinutes > 0
      ? Math.round((totalKm / (cumulativeMinutes / 60)) * 10) / 10
      : 40;

  return {
    expectedMinutes,
    estimatedAvgKph,
    recommendedFeedStationsKm,
    totalGelsRecommended: STARTING_GELS + recommendedFeedStationsKm.length,
  };
}

/**
 * Resolves the active Feed Station kilometer list for a course.
 * Uses explicit `route.feedStationsKm` when specified (including `[]`),
 * otherwise falls back dynamically to the physics route duration analyzer.
 */
export function resolveCourseFeedStations(route: CourseRoute): number[] {
  if (Array.isArray(route.feedStationsKm)) {
    return normalizeFeedStationsKm(route.feedStationsKm, route.totalDistanceKm);
  }
  return analyzeRouteNutrition(route).recommendedFeedStationsKm;
}

/**
 * Formats riding duration in minutes cleanly (e.g. "1h 14m" or "38m").
 */
export function formatDurationMinutes(totalMinutes: number): string {
  const rounded = Math.max(1, Math.round(totalMinutes));
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  if (hrs <= 0) return `${mins}m`;
  return `${hrs}h ${mins.toString().padStart(2, '0')}m`;
}

/**
 * Awards +1 gel refill for each Feed Station crossed by a rider since the previous tick,
 * updating `nextFeedStationIndex` monotonically so stations are never double-collected.
 */
export function checkRiderFeedStationPickup(
  rider: RiderState,
  feedStationsMeters: number[]
): { collectedCount: number; collectedKm: number[] } {
  let nextIdx = rider.nextFeedStationIndex ?? 0;
  let collectedCount = 0;
  const collectedKm: number[] = [];

  while (
    nextIdx < feedStationsMeters.length &&
    rider.distance >= feedStationsMeters[nextIdx]
  ) {
    rider.gelsRemaining = (rider.gelsRemaining ?? 0) + 1;
    collectedCount += 1;
    collectedKm.push(Math.round((feedStationsMeters[nextIdx] / 1000) * 10) / 10);
    nextIdx += 1;
  }

  rider.nextFeedStationIndex = nextIdx;
  return { collectedCount, collectedKm };
}
