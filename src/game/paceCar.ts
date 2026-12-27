/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute, NeutralPaceCarState, RiderState } from './types.ts';
import { stepPhysics, getCrrForRoadType } from './physics.ts';
import { getGradientAtDistance, getSectorAtDistance } from './track.ts';
import {
  CORNER_COMFORT_DECEL_MPS2,
  CORNER_LOOKAHEAD_MAX_M,
  CORNER_LOOKAHEAD_MIN_M,
  CORNER_STEP_FINE_M,
  computeMaxCornerSpeedMps,
  computeProgressiveBrakeDecelMps2,
  resolveCornerGripMu,
  resolveMaxBrakeDecelMps2,
} from './corneringPhysics.ts';
import type { RacingLineSample3D } from './render3d/courseSpline3d.ts';

export const PACE_CAR_MASS_KG = 65;
export const PACE_CAR_START_WATTS = 200;
export const PACE_CAR_END_WATTS = 300;
export const PACE_CAR_WARMUP_DIST_M = 600;
export const PACE_CAR_WARMUP_START_FACTOR = 0.72;
export const PACE_CAR_MAX_ZONE_METERS = 2500;
export const PACE_CAR_COURSE_FRACTION = 0.05;
export const PACE_CAR_CDA = 0.30;
export const PACE_CAR_BUMPER_GAP_METERS = 3.0;
export const PACE_CAR_LEAD_START_OFFSET_METERS = 5.0;
export const PACE_CAR_EXIT_DURATION_SEC = 3.0;
export const PACE_CAR_EXIT_LANE_M = -2.52;

export interface PaceCarCornerSpline {
  sampleRacingLineData(distM: number, out: RacingLineSample3D): RacingLineSample3D;
}

export interface StepNeutralPaceCarOptions {
  spline?: PaceCarCornerSpline | null;
  isWetRoad?: boolean;
}

const tmpPaceCarLineSample: RacingLineSample3D = {
  roadCurvature: 0,
  idealCurvature: 0,
  idealOffset: 0,
};

/**
 * Neutralized rollout ends at 5% of course distance, capped at 2.5 km (2500 m).
 */
export function getNeutralZoneDistanceMeters(totalDistanceKm: number): number {
  if (!Number.isFinite(totalDistanceKm) || totalDistanceKm <= 0) return 0;
  return Math.min(PACE_CAR_MAX_ZONE_METERS, totalDistanceKm * 1000 * PACE_CAR_COURSE_FRACTION);
}

/**
 * Smooth ease-in warmup power ramp across the neutralized zone (KM 0):
 * - Opens gently (~72% of 200W ≈ 144W) over the first ~600m (first 1–2 min) so riders
 *   can warm up smoothly without sprinting off the start line.
 * - Then builds quadratically from 200W toward 300W approaching KM 0.
 */
export function calculatePaceCarPowerWatts(
  distanceMeters: number,
  neutralEndMeters: number
): number {
  if (!Number.isFinite(neutralEndMeters) || neutralEndMeters <= 0) {
    return PACE_CAR_END_WATTS;
  }
  const clampedDist = Math.max(0, distanceMeters);
  const progress = Math.min(1, clampedDist / neutralEndMeters);
  const eased = progress * progress;
  const baseWatts = PACE_CAR_START_WATTS + (PACE_CAR_END_WATTS - PACE_CAR_START_WATTS) * eased;
  const warmupDist = Math.min(PACE_CAR_WARMUP_DIST_M, neutralEndMeters * 0.35);
  if (warmupDist <= 0 || clampedDist >= warmupDist) {
    return baseWatts;
  }
  const warmupT = clampedDist / warmupDist;
  const warmupFactor = PACE_CAR_WARMUP_START_FACTOR + (1 - PACE_CAR_WARMUP_START_FACTOR) * warmupT;
  return baseWatts * warmupFactor;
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
 * Computes progressive corner-braking deceleration (m/s²) for the center-lane pace car
 * so it slows cleanly into bends alongside the peloton rather than pulling away at full power.
 */
function computePaceCarCornerBrakeDecelMps2(
  distanceM: number,
  speedMps: number,
  route: CourseRoute | undefined,
  options: StepNeutralPaceCarOptions | undefined
): number {
  const spline = options?.spline;
  if (!spline || speedMps <= 1.0) return 0;
  const isWetRoad = Boolean(options?.isWetRoad);
  const curRoadType = getSectorAtDistance(distanceM, route).roadType;
  const curMu = resolveCornerGripMu(curRoadType, isWetRoad, 1.0, 0.5);
  const maxBrake = resolveMaxBrakeDecelMps2(curRoadType, isWetRoad);

  const curLine = spline.sampleRacingLineData(distanceM, tmpPaceCarLineSample);
  let vCornerLimit = computeMaxCornerSpeedMps(curLine.roadCurvature, curMu);

  const lookaheadDist = Math.max(
    CORNER_LOOKAHEAD_MIN_M,
    Math.min(CORNER_LOOKAHEAD_MAX_M, (speedMps * speedMps) / 3.5)
  );
  for (let d = CORNER_STEP_FINE_M; d <= lookaheadDist + 0.01; d += CORNER_STEP_FINE_M) {
    const effD = d > lookaheadDist ? lookaheadDist : d;
    const sampleDist = distanceM + effD;
    const stLine = spline.sampleRacingLineData(sampleDist, tmpPaceCarLineSample);
    if (Math.abs(stLine.roadCurvature) <= 1e-4) continue;
    const stRoadType = getSectorAtDistance(sampleDist, route).roadType;
    const stMu = resolveCornerGripMu(stRoadType, isWetRoad, 1.0, 0.5);
    const vMaxStation = computeMaxCornerSpeedMps(stLine.roadCurvature, stMu);
    const vAllowable = Math.sqrt(
      vMaxStation * vMaxStation + 2.0 * CORNER_COMFORT_DECEL_MPS2 * effD
    );
    if (vAllowable < vCornerLimit) {
      vCornerLimit = vAllowable;
    }
  }

  return computeProgressiveBrakeDecelMps2(speedMps - vCornerLimit, maxBrake);
}

/**
 * Steps the 65kg pace car forward using live course grade, surface, and corner-braking physics
 * during neutralized start, then accelerates and pulls onto the shoulder upon crossing KM 0.
 */
export function stepNeutralPaceCar(
  paceCar: NeutralPaceCarState,
  dtSeconds: number,
  route?: CourseRoute,
  options?: StepNeutralPaceCarOptions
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
    const cornerBrakeDecelMps2 = computePaceCarCornerBrakeDecelMps2(
      paceCar.distance,
      paceCar.speed,
      route,
      options
    );

    const phys = stepPhysics({
      speedMps: paceCar.speed,
      powerWatts: cornerBrakeDecelMps2 > 0.05 ? 0 : paceCar.powerWatts,
      totalMassKg: paceCar.massKg,
      gradient,
      cdaBase: paceCar.cdaBase,
      draftReduction: 0,
      posture: 'hoods',
      dtSeconds,
      crr: roadCrr,
      brakeDecelMps2: cornerBrakeDecelMps2,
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
