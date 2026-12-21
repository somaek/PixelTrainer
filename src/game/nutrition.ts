/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AeroPosture, CourseRoute, RiderState } from './types.ts';
import {
  calculateInstantaneousAcceleration,
  getCrrForRoadType,
} from './physics.ts';
import { updateMetabolism } from './physiology.ts';
import {
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
} from './track.ts';

export const GEL_INTERVAL_MINUTES = 60;
export const STARTING_GELS = 2;
export const MAX_GELS = 2;
export const GEL_GLYCOGEN_FRACTION = 0.12;
export const GEL_GLYCOGEN_RESTORE_PERCENT = 12;
export const GEL_ABSORPTION_DURATION_SEC = 900;
export const GEL_BASE_ABSORPTION_RATE_PER_SEC =
  GEL_GLYCOGEN_FRACTION / GEL_ABSORPTION_DURATION_SEC; // 0.12 / 900 (~0.008 / 0.8% per race minute)
export const GEL_HIGH_INTENSITY_ABSORPTION_MULTIPLIER = 0.5;
export const FEED_ZONE_MAX_CLEAN_CP_RATIO = 1.25;
export const GEL_COOLDOWN_SECONDS = 0; // Replaced by strict 1-gel gut cap (activeGelRemaining === 0)

export interface RouteNutritionAnalysis {
  expectedMinutes: number;
  estimatedAvgKph: number;
  recommendedFeedStationsKm: number[];
  totalGelsRecommended: number;
}

export interface GelAbsorptionStepResult {
  absorbedFraction: number;
  absorbedPercentPoints: number;
  activeGelRemaining: number;
  isAboveCp: boolean;
  clearedBonk: boolean;
}

export interface FeedStationPickupResult {
  collectedCount: number;
  collectedKm: number[];
  missedCount: number;
  missedKm: number[];
}

/**
 * Reads the rider's current integer gel count (`0` to `maxGels`), falling back to `gelsRemaining`
 * if `gels` is not yet populated.
 */
export function getRiderGels(
  rider: Pick<RiderState, 'gels' | 'gelsRemaining' | 'maxGels'>
): number {
  const maxCap = Math.max(1, Math.floor(rider.maxGels ?? MAX_GELS));
  const raw =
    typeof rider.gels === 'number' && Number.isFinite(rider.gels)
      ? rider.gels
      : typeof rider.gelsRemaining === 'number' && Number.isFinite(rider.gelsRemaining)
      ? rider.gelsRemaining
      : 0;
  return Math.max(0, Math.min(maxCap, Math.floor(raw)));
}

/**
 * Sets both `rider.gels` and `rider.gelsRemaining` to the clamped integer value (`0` to `maxGels`).
 */
export function setRiderGels(
  rider: Pick<RiderState, 'gels' | 'gelsRemaining' | 'maxGels'>,
  nextGels: number
): number {
  const maxCap = Math.max(1, Math.floor(rider.maxGels ?? MAX_GELS));
  const clamped = Math.max(0, Math.min(maxCap, Math.floor(nextGels)));
  rider.gels = clamped;
  rider.gelsRemaining = clamped;
  if (rider.maxGels === undefined) {
    rider.maxGels = maxCap;
  }
  return clamped;
}

/**
 * Reads the rider's unabsorbed glycogen fraction (`0.0` to `0.12`) currently in the gut.
 */
export function getRiderActiveGelRemaining(
  rider: Pick<RiderState, 'activeGelRemaining'>
): number {
  const raw = rider.activeGelRemaining;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 1e-7) return 0;
  return Math.max(0, Math.min(GEL_GLYCOGEN_FRACTION, raw));
}

/**
 * Per-tick gradual gut absorption step:
 * - Base absorption rate = `0.12 / 900` per second of race time.
 * - High-intensity penalty: if riding above Critical Power (burning W'), cuts absorption rate to 50% (`0.5x`).
 * - Transfers absorbed fraction from `activeGelRemaining` into `rider.glycogenPercent` (clamped at 100%; overflow wasted).
 */
export function stepGelAbsorption(
  rider: RiderState,
  dtSeconds: number
): GelAbsorptionStepResult {
  const currentGut = getRiderActiveGelRemaining(rider);
  const cp = Math.max(100, rider.criticalPower || 300);
  const isAboveCp = (rider.power || 0) > cp;

  if (currentGut <= 0 || dtSeconds <= 0 || !Number.isFinite(dtSeconds)) {
    rider.activeGelRemaining = 0;
    return {
      absorbedFraction: 0,
      absorbedPercentPoints: 0,
      activeGelRemaining: 0,
      isAboveCp,
      clearedBonk: false,
    };
  }

  const durationSec = Math.max(
    1,
    rider.gelAbsorptionDurationSec || GEL_ABSORPTION_DURATION_SEC
  );
  const baseRatePerSec = GEL_GLYCOGEN_FRACTION / durationSec;
  const intensityFactor = isAboveCp ? GEL_HIGH_INTENSITY_ABSORPTION_MULTIPLIER : 1.0;
  const potentialAbsorbed = baseRatePerSec * intensityFactor * dtSeconds;
  const absorbedFraction = Math.min(currentGut, potentialAbsorbed);
  const nextGut = currentGut - absorbedFraction;
  rider.activeGelRemaining = nextGut <= 1e-7 ? 0 : nextGut;

  const prevGlycogen = Math.max(0, Math.min(100, rider.glycogenPercent ?? 100));
  const nextGlycogen = Math.min(100, prevGlycogen + absorbedFraction * 100);
  rider.glycogenPercent = nextGlycogen;
  const absorbedPercentPoints = Math.max(0, nextGlycogen - prevGlycogen);

  let clearedBonk = false;
  if (
    rider.isBonked &&
    (rider.bonkTimer ?? 0) <= 0 &&
    nextGlycogen >= 5 &&
    (rider.wPrimeBal ?? 0) > (rider.wPrimeMax || 20000) * 0.25
  ) {
    rider.isBonked = false;
    rider.bonkTimer = 0;
    clearedBonk = true;
  }

  return {
    absorbedFraction,
    absorbedPercentPoints,
    activeGelRemaining: rider.activeGelRemaining,
    isAboveCp,
    clearedBonk,
  };
}

/**
 * Projects remaining metabolic glycogen drain and active gut absorption over `remainingTimeSec`
 * for an unfinished rider when the player clicks PODIUM early, and then discards any still-unabsorbed
 * `activeGelRemaining` at the finish line (anti-cheese rule).
 */
export function projectUnfinishedRiderEndOfStageGlycogen(
  rider: RiderState,
  remainingTimeSec: number,
  drainMultiplier = 1.0
): void {
  const dt = Math.max(0, remainingTimeSec);
  if (dt > 0) {
    // Cruising power to finish (sub-CP steady effort or current power capped at CP)
    const cp = Math.max(100, rider.criticalPower || 300);
    const cruiseWatts = Math.min(cp, Math.max(cp * 0.65, rider.power || cp * 0.78));
    const prevPower = rider.power;
    rider.power = cruiseWatts;

    const metab = updateMetabolism({
      powerWatts: cruiseWatts,
      dtSeconds: dt,
      currentGlycogenPercent: rider.glycogenPercent,
      weightKg: rider.weightKg,
      glycogenMultiplier: rider.glycogenMultiplier,
      drainMultiplier,
    });
    rider.glycogenPercent = metab.nextGlycogenPercent;

    if (getRiderActiveGelRemaining(rider) > 0) {
      stepGelAbsorption(rider, dt);
    }

    rider.power = prevPower;
  }

  // Anti-cheese rule: discard any unabsorbed gel remaining in the gut at the finish line
  rider.activeGelRemaining = 0;
}

/**
 * Estimates steady-state peloton cruising power and aero posture for a given slope & surface
 * so course duration predictions accurately reflect flat speed vs sustained climbs vs descents.
 */
function getPelotonCruisingEffort(
  gradient: number,
  roadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou'
): { powerWatts: number; posture: AeroPosture } {
  const surfaceBump =
    roadType === 'cobbles' ? 20 : roadType === 'ribinou' ? 16 : roadType === 'sterrato' ? 12 : 0;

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
  roadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou'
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
 * of a route, determines the number of ~1-hour (60-minute) feed zones needed (`floor(expectedMinutes / 60)`),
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
 * Awards +1 gel refill (clamped to `maxGels = 2`) for each Feed Station crossed by a rider since the previous tick,
 * requiring effort at or below 125% Critical Power (`power <= criticalPower * 1.25`) to collect cleanly.
 * Updates `nextFeedStationIndex` monotonically so stations are never double-collected.
 */
export function checkRiderFeedStationPickup(
  rider: RiderState,
  feedStationsMeters: number[]
): FeedStationPickupResult {
  let nextIdx = rider.nextFeedStationIndex ?? 0;
  let collectedCount = 0;
  const collectedKm: number[] = [];
  let missedCount = 0;
  const missedKm: number[] = [];

  const cp = Math.max(100, rider.criticalPower || 300);
  const maxCleanWatts = cp * FEED_ZONE_MAX_CLEAN_CP_RATIO;

  while (
    nextIdx < feedStationsMeters.length &&
    rider.distance >= feedStationsMeters[nextIdx]
  ) {
    const stationKm = Math.round((feedStationsMeters[nextIdx] / 1000) * 10) / 10;
    const currentPower = rider.power || 0;
    if (currentPower <= maxCleanWatts) {
      const currentGels = getRiderGels(rider);
      const maxGels = rider.maxGels ?? MAX_GELS;
      setRiderGels(rider, Math.min(maxGels, currentGels + 1));
      collectedCount += 1;
      collectedKm.push(stationKm);
    } else {
      // Missed pickup due to attacking/sprinting above 125% CP through the feed zone
      missedCount += 1;
      missedKm.push(stationKm);
    }
    nextIdx += 1;
  }

  rider.nextFeedStationIndex = nextIdx;
  return { collectedCount, collectedKm, missedCount, missedKm };
}
