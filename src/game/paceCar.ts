/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute, NeutralPaceCarState, RiderState } from './types.ts';
import { stepPhysics, getCrrForRoadType } from './physics.ts';
import { getGradientAtDistance, getSectorAtDistance } from './track.ts';

export const PACE_CAR_MASS_KG = 65;
export const PACE_CAR_START_WATTS = 250;
export const PACE_CAR_END_WATTS = 350;
export const PACE_CAR_MAX_ZONE_METERS = 2500;
export const PACE_CAR_COURSE_FRACTION = 0.05;
export const PACE_CAR_CDA = 0.30;
export const PACE_CAR_BUMPER_GAP_METERS = 3.0;
export const PACE_CAR_LEAD_START_OFFSET_METERS = 5.0;
export const PACE_CAR_EXIT_DURATION_SEC = 3.0;
export const PACE_CAR_EXIT_LANE_M = -2.52;

/**
 * Neutralized rollout ends at 5% of course distance, capped at 2.5 km (2500 m).
 */
export function getNeutralZoneDistanceMeters(totalDistanceKm: number): number {
  if (!Number.isFinite(totalDistanceKm) || totalDistanceKm <= 0) return 0;
  return Math.min(PACE_CAR_MAX_ZONE_METERS, totalDistanceKm * 1000 * PACE_CAR_COURSE_FRACTION);
}

/**
 * Linear power ramp from 250W at 0m to 350W at the end of the neutralized zone (KM 0).
 */
export function calculatePaceCarPowerWatts(
  distanceMeters: number,
  neutralEndMeters: number
): number {
  if (!Number.isFinite(neutralEndMeters) || neutralEndMeters <= 0) {
    return PACE_CAR_END_WATTS;
  }
  const progress = Math.max(0, Math.min(1, distanceMeters / neutralEndMeters));
  return PACE_CAR_START_WATTS + (PACE_CAR_END_WATTS - PACE_CAR_START_WATTS) * progress;
}

/**
 * Initializes the Commissaire Pace Car state ahead of the starting peloton.
 * If the peloton has already passed KM 0 (e.g. mid-stage resume past 2.5km), starts inactive.
 */
export function createNeutralPaceCar(
  riders: Pick<RiderState, 'distance' | 'speed'>[],
  totalDistanceKm: number,
  options?: { standingStart?: boolean }
): NeutralPaceCarState {
  const neutralEndMeters = getNeutralZoneDistanceMeters(totalDistanceKm);
  const standingStart = Boolean(options?.standingStart);

  let maxRiderDist = 0;
  let leadSpeed = standingStart ? 0 : 8.5;
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    if (i === 0 || r.distance > maxRiderDist) {
      maxRiderDist = r.distance;
      if (!standingStart) {
        leadSpeed = Number.isFinite(r.speed) && r.speed > 1.4 ? r.speed : 8.5;
      }
    }
  }

  if (neutralEndMeters <= 0 || maxRiderDist >= neutralEndMeters) {
    return {
      active: false,
      distance: maxRiderDist + PACE_CAR_LEAD_START_OFFSET_METERS,
      speed: leadSpeed,
      powerWatts: standingStart ? 0 : PACE_CAR_END_WATTS,
      massKg: PACE_CAR_MASS_KG,
      cdaBase: PACE_CAR_CDA,
      neutralEndMeters,
      laneM: PACE_CAR_EXIT_LANE_M,
      exitElapsedSec: PACE_CAR_EXIT_DURATION_SEC,
      visible: false,
    };
  }

  const startDistance = Math.min(
    neutralEndMeters - 0.5,
    maxRiderDist + PACE_CAR_LEAD_START_OFFSET_METERS
  );
  const clampedStartDistance = Math.max(maxRiderDist + 0.5, startDistance);

  return {
    active: true,
    distance: clampedStartDistance,
    speed: standingStart ? 0 : leadSpeed,
    powerWatts: standingStart
      ? 0
      : calculatePaceCarPowerWatts(clampedStartDistance, neutralEndMeters),
    massKg: PACE_CAR_MASS_KG,
    cdaBase: PACE_CAR_CDA,
    neutralEndMeters,
    laneM: 0,
    exitElapsedSec: 0,
    visible: true,
  };
}

/**
 * Returns an inactive, hidden pace car state (used for non-competitive Team Group Rides).
 */
export function createInactiveNeutralPaceCar(): NeutralPaceCarState {
  return {
    active: false,
    distance: 0,
    speed: 8.5,
    powerWatts: PACE_CAR_END_WATTS,
    massKg: PACE_CAR_MASS_KG,
    cdaBase: PACE_CAR_CDA,
    neutralEndMeters: 0,
    laneM: PACE_CAR_EXIT_LANE_M,
    exitElapsedSec: PACE_CAR_EXIT_DURATION_SEC,
    visible: false,
  };
}

/**
 * Steps the 65kg pace car forward using live course grade & surface physics during
 * neutralized start, then accelerates and pulls onto the shoulder upon crossing KM 0.
 */
export function stepNeutralPaceCar(
  paceCar: NeutralPaceCarState,
  dtSeconds: number,
  route?: CourseRoute
): { crossedKmZero: boolean } {
  if ((!paceCar.active && !paceCar.visible) || dtSeconds <= 0) {
    return { crossedKmZero: false };
  }

  if (paceCar.active) {
    paceCar.powerWatts = calculatePaceCarPowerWatts(
      paceCar.distance,
      paceCar.neutralEndMeters
    );
    const sector = getSectorAtDistance(paceCar.distance, route);
    const gradient = getGradientAtDistance(paceCar.distance, route);
    const roadCrr = getCrrForRoadType(sector.roadType);

    const phys = stepPhysics({
      speedMps: paceCar.speed,
      powerWatts: paceCar.powerWatts,
      totalMassKg: paceCar.massKg,
      gradient,
      cdaBase: paceCar.cdaBase,
      draftReduction: 0,
      posture: 'hoods',
      dtSeconds,
      crr: roadCrr,
    });

    paceCar.speed = phys.nextSpeedMps;
    paceCar.distance += phys.distanceTraveledMeters;
    paceCar.laneM = 0;

    if (paceCar.distance >= paceCar.neutralEndMeters) {
      paceCar.active = false;
      paceCar.powerWatts = PACE_CAR_END_WATTS;
      paceCar.exitElapsedSec = 0;
      return { crossedKmZero: true };
    }

    return { crossedKmZero: false };
  }

  // Post-KM 0 exit: car accelerates clear of the peloton and pulls left onto the shoulder
  paceCar.exitElapsedSec += dtSeconds;
  paceCar.speed = Math.min(24.0, paceCar.speed + 5.5 * dtSeconds);
  paceCar.distance += paceCar.speed * dtSeconds;
  paceCar.laneM += (PACE_CAR_EXIT_LANE_M - paceCar.laneM) * Math.min(1.0, 3.0 * dtSeconds);

  if (paceCar.exitElapsedSec >= PACE_CAR_EXIT_DURATION_SEC) {
    paceCar.visible = false;
  }

  return { crossedKmZero: false };
}

/**
 * Prevents any rider (AI or Smart Trainer player) from passing the pace car bumper
 * while the neutralized start is active.
 */
export function enforceNeutralPaceCarCeiling(
  riders: RiderState[],
  paceCar: NeutralPaceCarState,
  bumperGapMeters: number = PACE_CAR_BUMPER_GAP_METERS
): void {
  if (!paceCar.active) return;
  const maxAllowedDistance = paceCar.distance - bumperGapMeters;

  for (let i = 0; i < riders.length; i++) {
    const rider = riders[i];
    if (rider.hasFinished) continue;

    if (rider.distance > maxAllowedDistance) {
      rider.distance = maxAllowedDistance;
      if (rider.speed > paceCar.speed) {
        rider.speed = paceCar.speed;
      }
    } else if (rider.distance >= maxAllowedDistance - 0.15 && rider.speed > paceCar.speed) {
      rider.speed = paceCar.speed;
    }
  }
}
