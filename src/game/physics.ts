/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AeroPosture } from './types.ts';

export const GRAVITY = 9.80665; // m/s^2
export const AIR_DENSITY_SEA_LEVEL = 1.225; // kg/m^3
export const CRR_DEFAULT = 0.0045; // Outdoor road asphalt rolling resistance (Martin et al. / FTMS standard)
export const CRR_TARMAC = 0.0045; // Outdoor paved asphalt tarmac
export const CRR_STERRATO = 0.0070; // Compacted white gravel / Tuscan sterrato
export const CRR_RIBINOU = 0.0085; // Narrow Tro Bro Léon ribinou / grassy double-track
export const CRR_COBBLES = 0.0095; // Rough pavé cobblestones (Paris-Roubaix / Flanders)
export const DRIVETRAIN_EFFICIENCY = 0.975; // 97.5% power transfer
export const WHEEL_ROTATIONAL_INERTIA_MASS = 1.4; // kg equivalent rotational mass
export const BIKE_LENGTH = 1.75; // Standard road bicycle length in meters (wheelbase + wheel radii)

/**
 * Ratio of 2D path arc-length at lateral offset `laneM` to road centerline station step `ds_station`:
 *   ds_path / ds_station = clamp(1 - roadCurvatureRadPerM * laneM, 0.55, 1.65)
 *
 * Sign convention (`CourseSpline3D` & `RacingLineSolver`):
 *   +laneM = right of centerline, -laneM = left of centerline
 *   +roadCurvatureRadPerM = right-hand turn, -roadCurvatureRadPerM = left-hand turn
 * Inside lane (`kappa * laneM > 0`) yields `< 1.0` (shorter inner radius -> more station progress per meter of ground travel);
 * outside lane (`kappa * laneM < 0`) yields `> 1.0` (longer outer arc -> less station progress per meter of ground travel).
 */
export function computeLaneArcScale(roadCurvatureRadPerM: number, laneM: number): number {
  if (!Number.isFinite(roadCurvatureRadPerM) || !Number.isFinite(laneM)) return 1.0;
  const raw = 1.0 - roadCurvatureRadPerM * laneM;
  return raw < 0.55 ? 0.55 : raw > 1.65 ? 1.65 : raw;
}

export function getCrrForRoadType(roadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou'): number {
  if (roadType === 'cobbles') return CRR_COBBLES;
  if (roadType === 'ribinou') return CRR_RIBINOU;
  if (roadType === 'sterrato') return CRR_STERRATO;
  return CRR_TARMAC;
}

export function getRoadSurfaceLabel(roadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou'): string {
  if (roadType === 'cobbles') return 'Cobbles';
  if (roadType === 'ribinou') return 'Ribinou';
  if (roadType === 'sterrato') return 'Sterrato';
  return 'Tarmac';
}

/**
 * Returns air density at a given altitude in meters
 */
export function getAirDensity(altitudeMeters: number): number {
  // Barometric formula approximation
  const clampedAlt = Math.max(0, altitudeMeters);
  return AIR_DENSITY_SEA_LEVEL * Math.exp(-clampedAlt / 8500);
}

/**
 * Multiplier on CdA based on rider posture
 */
export function getPostureCdaMultiplier(posture: AeroPosture): number {
  switch (posture) {
    case 'super-tuck':
    case 'aero-tuck':
      return 0.70; // Highly aerodynamic tuck on descents
    case 'drops':
      return 0.88; // Low profile for flat/sprinting
    case 'standing':
      return 1.18; // Standing out of the saddle on steep climb (high drag, high power lever)
    case 'hoods':
    default:
      return 1.00; // Baseline neutral road riding
  }
}

/**
 * Calculates effective CdA (aerodynamic drag area) including draft reduction and posture
 */
export function calculateEffectiveCda(
  cdaBase: number,
  draftReduction: number, // e.g. 0.30 for 30% reduction behind wheel
  posture: AeroPosture
): number {
  const postureMult = getPostureCdaMultiplier(posture);
  const clampedDraft = Math.max(0, Math.min(0.78, draftReduction));
  return cdaBase * postureMult * (1 - clampedDraft);
}

/**
 * Calculates FTMS Wind Resistance Coefficient Cw (kg/m) = airDensity(alt) * effectiveCdA.
 * Starts from normal still-air resistance and dynamically drops based on drafting physics & posture.
 */
export function calculateWindResistanceCoeff(params: {
  cdaBase: number;
  draftReduction?: number;
  posture?: AeroPosture;
  altitudeMeters?: number;
}): number {
  const rho = getAirDensity(params.altitudeMeters ?? 150);
  const effCda = calculateEffectiveCda(
    params.cdaBase,
    params.draftReduction ?? 0,
    params.posture ?? 'hoods'
  );
  return Math.round(rho * effCda * 1000) / 1000;
}

/**
 * Aerodynamic drag resistance force in Newtons
 */
export function calculateAeroForce(
  effectiveCda: number,
  speedMps: number,
  headwindMps = 0,
  altitudeMeters = 200
): number {
  const rho = getAirDensity(altitudeMeters);
  const relativeAirSpeed = speedMps + headwindMps;
  // Drag force is directed against motion: 0.5 * rho * CdA * v_rel^2 * sign(v_rel)
  return 0.5 * rho * effectiveCda * relativeAirSpeed * Math.abs(relativeAirSpeed);
}

/**
 * Rolling resistance force in Newtons
 */
export function calculateRollingResistanceForce(
  totalMassKg: number,
  gradient: number,
  crr: number = CRR_DEFAULT
): number {
  const theta = Math.atan(gradient);
  // F_rr = Crr * m * g * cos(theta)
  return crr * totalMassKg * GRAVITY * Math.cos(theta);
}

/**
 * Gravitational force component along road incline in Newtons
 * Positive when climbing (resisting motion), negative when descending (assisting motion).
 */
export function calculateGravityForce(
  totalMassKg: number,
  gradient: number
): number {
  const theta = Math.atan(gradient);
  // F_grav = m * g * sin(theta)
  return totalMassKg * GRAVITY * Math.sin(theta);
}

/**
 * Calculate instantaneous acceleration given rider power, speed, gradient, etc.
 */
export function calculateInstantaneousAcceleration(params: {
  powerWatts: number;
  speedMps: number;
  totalMassKg: number;
  gradient: number;
  cdaBase: number;
  draftReduction: number;
  posture: AeroPosture;
  headwindMps?: number;
  altitudeMeters?: number;
  crr?: number;
  accordionDragMultiplier?: number;
  airBrakeCdaMultiplier?: number;
}): number {
  const {
    powerWatts,
    speedMps,
    totalMassKg,
    gradient,
    cdaBase,
    draftReduction,
    posture,
    headwindMps = 0,
    altitudeMeters = 200,
    crr = CRR_DEFAULT,
    accordionDragMultiplier = 1.0,
    airBrakeCdaMultiplier = 1.0,
  } = params;

  // Drivetrain wheel drive force
  // At near-zero speed, clamp effective speed to avoid divide-by-zero singularity
  const effectiveSpeedForDrive = Math.max(0.65, speedMps);
  const driveForce = (powerWatts * DRIVETRAIN_EFFICIENCY) / effectiveSpeedForDrive;

  const safeAccordionMult =
    Number.isFinite(accordionDragMultiplier) && accordionDragMultiplier > 1.0
      ? accordionDragMultiplier
      : 1.0;
  const safeAirBrakeMult =
    Number.isFinite(airBrakeCdaMultiplier) && airBrakeCdaMultiplier > 1.0
      ? Math.min(1.55, airBrakeCdaMultiplier)
      : 1.0;
  const effCda =
    calculateEffectiveCda(cdaBase, draftReduction, posture) * safeAccordionMult * safeAirBrakeMult;
  const aeroForce = calculateAeroForce(effCda, speedMps, headwindMps, altitudeMeters);
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient, crr);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);

  const netForce = driveForce - aeroForce - rollingForce - gravityForce;
  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;

  return netForce / effectiveInertialMass;
}

/**
 * Pure analytical inverse of calculateInstantaneousAcceleration:
 * computes the mechanical wattage required to accelerate smoothly toward (or hold)
 * `targetSpeedMps` given current speed, total mass, gradient, CdA, draft, and posture.
 */
export function calculateRequiredPowerForSpeed(params: {
  currentSpeedMps: number;
  targetSpeedMps: number;
  totalMassKg: number;
  gradient: number;
  cdaBase: number;
  draftReduction: number;
  posture: AeroPosture;
  headwindMps?: number;
  altitudeMeters?: number;
  crr?: number;
  accelTimeConstantSec?: number;
  maxAccelMps2?: number;
  minAccelMps2?: number;
  desiredAccelMps2Override?: number;
}): number {
  const {
    currentSpeedMps,
    targetSpeedMps,
    totalMassKg,
    gradient,
    cdaBase,
    draftReduction,
    posture,
    headwindMps = 0,
    altitudeMeters = 200,
    crr = CRR_DEFAULT,
    accelTimeConstantSec = 3.5,
    maxAccelMps2 = 0.85,
    minAccelMps2 = -0.50,
    desiredAccelMps2Override,
  } = params;

  const effCurrentSpeed = Math.max(1.4, currentSpeedMps);
  const effTargetSpeed = Math.max(1.4, Math.min(26.4, targetSpeedMps));
  const rawAccel =
    typeof desiredAccelMps2Override === 'number' && Number.isFinite(desiredAccelMps2Override)
      ? desiredAccelMps2Override
      : (effTargetSpeed - effCurrentSpeed) / Math.max(0.5, accelTimeConstantSec);
  const isLowSpeedCatchUp = effCurrentSpeed < 4.0 && effTargetSpeed > effCurrentSpeed + 0.8;
  const effectiveMaxAccel = isLowSpeedCatchUp ? Math.max(maxAccelMps2, 1.25) : maxAccelMps2;
  const desiredAccel = Math.max(minAccelMps2, Math.min(effectiveMaxAccel, rawAccel));

  const effCda = calculateEffectiveCda(cdaBase, draftReduction, posture);
  const aeroForce = calculateAeroForce(effCda, effCurrentSpeed, headwindMps, altitudeMeters);
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient, crr);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);
  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;

  const requiredDriveForce =
    effectiveInertialMass * desiredAccel + aeroForce + rollingForce + gravityForce;
  const driveSpeed = isLowSpeedCatchUp
    ? Math.max(effCurrentSpeed, Math.min(effTargetSpeed, 4.2))
    : Math.max(0.65, effCurrentSpeed);
  const rawWatts = (requiredDriveForce * driveSpeed) / DRIVETRAIN_EFFICIENCY;

  return Math.max(0, Math.round(rawWatts));
}

/**
 * Unified 3-stage longitudinal modulation replacing binary 0W caliper braking for normal pack
 * headway and zipper merging:
 *   - Stage 1: Progressive freewheel / pedal-ease
 *   - Stage 2: Transient chest-in-wind aero air-brake (never mutates `cdaBase`)
 *   - Stage 3: Deficit-based soft brake trim strictly above 7.5 m/s on flats/descents, bounded by
 *              `max(7.5, leaderSpeedMps - 0.45)`, without setting `isBraking` or zeroing `unclampedPowerWatts`.
 */
export function computePackAirBrakeModulation(params: {
  featherDecelMps2: number;
  zipperEaseMps: number;
  speedMps: number;
  gradient: number;
  powerWatts: number;
  isAttackingOrMovingUp: boolean;
  totalMassKg?: number;
  cdaBase?: number;
  draftReduction?: number;
  posture?: AeroPosture;
  crr?: number;
  leaderSpeedMps?: number;
}): { propulsiveWatts: number; airBrakeCdaMult: number; softBrakeDecelMps2: number } {
  // Active attackers, movers, and sprinters never pick up unintended air-brake CdA or zipper/feather drag.
  if (params.isAttackingOrMovingUp) {
    return {
      propulsiveWatts: Math.max(0, params.powerWatts),
      airBrakeCdaMult: 1.0,
      softBrakeDecelMps2: 0,
    };
  }
  const feather = Math.max(0, Number.isFinite(params.featherDecelMps2) ? params.featherDecelMps2 : 0);
  const zipper =
    params.speedMps > 7.5 && Number.isFinite(params.zipperEaseMps)
      ? Math.max(0, params.zipperEaseMps)
      : 0;
  const easeFrac = Math.min(1, feather / 0.85 + zipper / 0.85);
  if (easeFrac <= 1e-4) {
    return {
      propulsiveWatts: Math.max(0, params.powerWatts),
      airBrakeCdaMult: 1.0,
      softBrakeDecelMps2: 0,
    };
  }

  // Climbs and low speeds stay strictly Stage 1 + Stage 2 (no caliper / soft-brake trimming).
  if (params.gradient > 0.015 || params.speedMps <= 7.5) {
    const wattScale =
      params.gradient > 0.015
        ? Math.max(0.35, 1 - 0.65 * easeFrac)
        : Math.max(0.15, 1 - 0.85 * easeFrac);
    return {
      propulsiveWatts: Math.max(0, params.powerWatts * wattScale),
      airBrakeCdaMult: 1 + easeFrac * 0.35,
      softBrakeDecelMps2: 0,
    };
  }

  // Fast flats & descents (speed > 7.5 m/s, gradient <= 0.015): Stage 1 + Stage 2 + Stage 3 deficit overflow
  const isDescent = params.gradient < -0.015;
  const wattScale = isDescent && easeFrac > 0.20 ? 0 : Math.max(0.0, 1 - 0.95 * easeFrac);
  const propulsiveWatts = Math.max(0, params.powerWatts * wattScale);
  const airBrakeCdaMult = 1 + easeFrac * (params.speedMps > 13.0 ? 0.48 : 0.35);

  const naturalAccel = calculateInstantaneousAcceleration({
    powerWatts: propulsiveWatts,
    speedMps: params.speedMps,
    totalMassKg: params.totalMassKg ?? 78,
    gradient: params.gradient,
    cdaBase: params.cdaBase ?? 0.30,
    draftReduction: params.draftReduction ?? 0,
    posture: params.posture ?? 'hoods',
    crr: params.crr ?? CRR_DEFAULT,
    airBrakeCdaMultiplier: airBrakeCdaMult,
  });
  const hasValidLeaderRef =
    typeof params.leaderSpeedMps === 'number' &&
    Number.isFinite(params.leaderSpeedMps) &&
    params.leaderSpeedMps > 0;
  const allowFastFlatZipperStage3 =
    !isDescent &&
    params.speedMps > 8.5 &&
    params.gradient <= 0.015 &&
    hasValidLeaderRef;
  const zipperDecelReq = isDescent
    ? Math.min(0.45, zipper * 0.65)
    : allowFastFlatZipperStage3
    ? Math.min(0.24, zipper * 0.42)
    : 0;
  const requestedDecel = Math.max(
    zipperDecelReq,
    Math.min(isDescent ? 1.15 : 0.80, feather)
  );
  // True deficit to achieve net acceleration of -requestedDecel (0 when Stage 1+2 already suffice).
  const rawOverflow = requestedDecel > 1e-4 ? Math.max(0, naturalAccel + requestedDecel) : 0;
  const leaderMargin = !isDescent && feather <= 1e-4 ? 0.35 : 0.45;
  const minAbsFloor = !isDescent && feather <= 1e-4 ? 8.5 : 7.5;
  const speedFloor = Math.max(
    minAbsFloor,
    hasValidLeaderRef ? params.leaderSpeedMps! - leaderMargin : minAbsFloor
  );
  const maxDecelToFloor = Math.max(0, (params.speedMps - speedFloor) / 0.15 + naturalAccel);
  const softBrakeDecelMps2 =
    params.speedMps <= speedFloor ? 0 : Math.min(rawOverflow, maxDecelToFloor);

  return { propulsiveWatts, airBrakeCdaMult, softBrakeDecelMps2 };
}

/**
 * Steps the bike physics forward by dt seconds with realistic braking on technical corners
 */
export function stepPhysics(params: {
  speedMps: number;
  powerWatts: number;
  totalMassKg: number;
  gradient: number;
  cdaBase: number;
  draftReduction: number;
  posture: AeroPosture;
  dtSeconds: number;
  crr?: number;
  brakeDecelMps2?: number;
  softBrakeDecelMps2?: number;
  accordionDragMultiplier?: number;
  airBrakeCdaMultiplier?: number;
}): { nextSpeedMps: number; acceleration: number; distanceTraveledMeters: number } {
  const { speedMps, dtSeconds, brakeDecelMps2 = 0, softBrakeDecelMps2 = 0 } = params;

  let accel: number;
  if (brakeDecelMps2 > 1e-4) {
    // Progressive feathered braking: scrub positive propulsive drive and apply net brake deceleration
    const coastAccel = calculateInstantaneousAcceleration({
      ...params,
      powerWatts: 0,
    });
    accel = Math.min(coastAccel, -brakeDecelMps2);
  } else {
    const extraSoftBrake =
      Number.isFinite(softBrakeDecelMps2) && softBrakeDecelMps2 > 0 ? softBrakeDecelMps2 : 0;
    accel = calculateInstantaneousAcceleration(params) - extraSoftBrake;
  }

  // Update speed
  let nextSpeed = speedMps + accel * dtSeconds;

  // Standing starts (< 1.4 m/s) smoothly accelerate from 0 m/s and stay stopped at 0W;
  // once rolling (>= 1.4 m/s), preserve the 5.0 km/h crawl floor so riders don't stall on steep walls.
  const minSpeedFloor = speedMps < 1.4 ? 0 : 1.4;
  nextSpeed = Math.max(minSpeedFloor, nextSpeed);

  // Maximum terminal aerodynamic speed clamp (~95 km/h = 26.4 m/s)
  nextSpeed = Math.min(26.4, nextSpeed);

  // Average speed across the time step for distance integration
  const avgSpeed = (speedMps + nextSpeed) / 2;
  const distanceTraveled = avgSpeed * dtSeconds;

  return {
    nextSpeedMps: nextSpeed,
    acceleration: accel,
    distanceTraveledMeters: distanceTraveled,
  };
}

/**
 * Closed-loop speed matching & headway damping physics model.
 * Eliminates accordion oscillations by directly calculating the mechanical wattage
 * needed to match the leader's speed while softly settling into the drafting pocket.
 */
export function calculateDraftFollowWattage(params: {
  followerSpeedMps: number;
  leaderSpeedMps: number;
  leaderAvgSpeedMps?: number;
  groupAvgSpeedMps?: number;
  isPackDraftMode?: boolean;
  gapMeters: number;
  totalMassKg: number;
  gradient: number;
  cdaBase: number;
  draftReduction: number;
  posture: AeroPosture;
  criticalPower: number;
  wPrimeBal?: number;
  isBonked?: boolean;
  targetGapMeters?: number;
  headwindMps?: number;
  altitudeMeters?: number;
  crr?: number;
}): { targetWatts: number; desiredAccel: number; status: 'freewheeling' | 'matching' | 'surging' | 'braking' } {
  const {
    followerSpeedMps,
    leaderSpeedMps,
    leaderAvgSpeedMps,
    groupAvgSpeedMps,
    isPackDraftMode = false,
    gapMeters,
    totalMassKg = 78,
    gradient = 0,
    cdaBase = 0.31,
    draftReduction = 0,
    posture = 'hoods',
    criticalPower = 300,
    wPrimeBal = 15000,
    isBonked = false,
    targetGapMeters = BIKE_LENGTH + 0.65, // 2.40m center distance = 0.65m tire-to-tire clearance
    headwindMps = 0,
    altitudeMeters = 200,
    crr = CRR_DEFAULT,
  } = params;

  if (isBonked) {
    return {
      targetWatts: Math.round(criticalPower * 0.55),
      desiredAccel: -0.7,
      status: 'freewheeling',
    };
  }

  // Tire-to-tire clearance: gapMeters minus standard road bike length 1.75m
  const tireClearance = gapMeters - BIKE_LENGTH;

  let effectiveLeaderSpeed: number;
  if (isPackDraftMode) {
    // Pack-draft mode (without Follow Wheel lock): riders pace primarily off group speed
    // and working pack cluster while staying within the slipstream envelope.
    const packPace =
      groupAvgSpeedMps !== undefined && Number.isFinite(groupAvgSpeedMps)
        ? groupAvgSpeedMps
        : leaderAvgSpeedMps !== undefined && Number.isFinite(leaderAvgSpeedMps)
        ? leaderAvgSpeedMps
        : leaderSpeedMps;
    const clusterPace =
      leaderAvgSpeedMps !== undefined && Number.isFinite(leaderAvgSpeedMps)
        ? leaderAvgSpeedMps
        : packPace;

    if (tireClearance >= 0.45 && tireClearance <= 4.5) {
      effectiveLeaderSpeed = packPace * 0.65 + clusterPace * 0.20 + leaderSpeedMps * 0.15;
    } else if (tireClearance < 0.45) {
      effectiveLeaderSpeed = Math.min(packPace, leaderSpeedMps * 0.65 + packPace * 0.35);
    } else {
      effectiveLeaderSpeed = packPace * 0.55 + clusterPace * 0.25 + leaderSpeedMps * 0.20;
    }
  } else {
    // Explicit Follow Wheel / single-line mode: prioritize exact leader wheel speed
    effectiveLeaderSpeed =
      leaderAvgSpeedMps !== undefined && Number.isFinite(leaderAvgSpeedMps)
        ? leaderSpeedMps * 0.80 + leaderAvgSpeedMps * 0.20
        : leaderSpeedMps;
  }

  const speedDelta = effectiveLeaderSpeed - followerSpeedMps; // positive if reference pace is faster
  const rawGapError = gapMeters - targetGapMeters; // positive if too far, negative if too close

  // In pack-draft mode, treat 0.45m..1.5m tire clearance as a comfortable draft pocket
  // rather than rubber-banding to an exact 2.40m wheel position on every micro-ripple.
  let gapError = rawGapError;
  if (isPackDraftMode) {
    if (tireClearance >= 0.45 && tireClearance <= 1.5) {
      gapError = Math.abs(speedDelta) <= 0.35 ? 0 : rawGapError * 0.22;
    } else if (tireClearance > 1.5) {
      gapError = tireClearance - 1.5;
    } else {
      gapError = tireClearance - 0.55;
    }
  }

  // Magnetic Wheel Lock:
  // Riders hold wheels smoothly without elastic braking drops as long as W' anaerobic balance > 500 J
  const hasAnaerobicReserve = !isBonked && (wPrimeBal ?? 15000) > 500;

  if (!hasAnaerobicReserve) {
    // W' depleted or bonked: cannot hold wheel, drops off
    return {
      targetWatts: Math.round(criticalPower * 0.55),
      desiredAccel: -0.7,
      status: 'freewheeling',
    };
  }

  // Calibrated shock-absorbing Proportional-Derivative headway controller:
  // Asymmetric damping absorbs braking/closing shockwaves laterally & gently without dropping off pulls
  const kv = speedDelta < 0 ? (isPackDraftMode ? 0.78 : 0.85) : 1.15;
  const kp = speedDelta < 0 ? (isPackDraftMode ? 0.14 : 0.20) : isPackDraftMode ? 0.32 : 0.42;
  const isFastTailMerge = tireClearance > 4.2 && speedDelta < -0.35;
  const dampedGapError = isFastTailMerge && gapError > 0 ? gapError * 0.25 : gapError;

  let desiredAccel = kv * speedDelta + kp * dampedGapError;

  // Comfort deadband inside stable pocket:
  // Pro riders feather cadence naturally rather than spiking watts/braking on micro-ripples
  if (
    ((isPackDraftMode && tireClearance >= 0.45 && tireClearance <= 1.5) ||
      (!isPackDraftMode && tireClearance >= 0.35 && tireClearance <= 1.25)) &&
    Math.abs(speedDelta) <= 0.18 &&
    Math.abs(gapError) <= 0.45
  ) {
    desiredAccel *= 0.45;
  }

  if (tireClearance <= 0.35) {
    // Tight wheel clearance cushion: feather closing speed smoothly instead of hard slamming
    if (speedDelta < 0) {
      desiredAccel = Math.max(-0.95, speedDelta * 0.95);
    } else {
      desiredAccel = Math.max(0, Math.min(0.65, speedDelta * 0.95));
    }
  } else if (tireClearance <= 2.2 && speedDelta < -0.15) {
    // Progressive closing-gap taper: begin easing off inside 2.2m when approaching faster
    // instead of pushing full watts into the bumper and slamming down at 0.35m.
    const closeProximity = Math.max(0, Math.min(1, (2.2 - tireClearance) / (2.2 - 0.35)));
    const taperDecel = speedDelta * (0.28 + 0.45 * closeProximity);
    desiredAccel = Math.max(-0.55, Math.min(desiredAccel, taperDecel));
  } else if (tireClearance > 2.5) {
    // Gap opening significantly: decisive bridging without braking spikes
    const minCoastDecel = isFastTailMerge ? -0.35 : -0.22;
    desiredAccel = Math.max(minCoastDecel, Math.min(1.45, desiredAccel));
  } else {
    // Normal drafting pocket: asymmetrical shock absorption (tight decel cap, responsive follow accel)
    desiredAccel = Math.max(-0.28, Math.min(1.00, desiredAccel));
  }

  // Calculate environmental resistive forces at follower's current speed
  const effSpeed = Math.max(1.4, followerSpeedMps);
  const effCda = calculateEffectiveCda(cdaBase, draftReduction, posture);
  const aeroForce = calculateAeroForce(effCda, effSpeed, headwindMps, altitudeMeters);
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient, crr);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);
  const totalResistanceForce = aeroForce + rollingForce + gravityForce;

  // Required drive force to produce desired acceleration while overcoming resistances
  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;
  const targetDriveForce = effectiveInertialMass * desiredAccel + totalResistanceForce;

  const isLowSpeedCatchUp =
    effSpeed < 4.0 && effectiveLeaderSpeed > effSpeed + 0.8 && desiredAccel > 0.1;
  const driveSpeed = isLowSpeedCatchUp
    ? Math.max(effSpeed, Math.min(effectiveLeaderSpeed, 4.2))
    : Math.max(0.65, effSpeed);
  const rawWatts = (targetDriveForce * driveSpeed) / DRIVETRAIN_EFFICIENCY;

  let targetWatts = Math.round(rawWatts);
  let status: 'freewheeling' | 'matching' | 'surging' | 'braking' = 'matching';

  const isSharpPackClose =
    !isPackDraftMode ||
    gradient < -0.015 ||
    (tireClearance <= 0.12 && speedDelta < -1.25);

  if (tireClearance <= 0.30 && speedDelta < -0.50 && isSharpPackClose) {
    // Closing sharply in tight clearance: feather brakes smoothly without triggering tail whiplash
    targetWatts = 0;
    status = 'braking';
  } else if (rawWatts <= 10 && gradient < -0.02 && speedDelta <= 0.2 && gapError <= 1.5) {
    // Freewheeling on actual downhill descents when comfortably settled in the draft pocket
    targetWatts = 0;
    status = 'freewheeling';
  } else if (targetWatts > criticalPower * 1.25) {
    status = 'surging';
  } else {
    // Holding wheel: maintain smooth baseline draft wattage
    if (totalResistanceForce > 15 && targetWatts < 40) {
      targetWatts = 40;
    }
    status = 'matching';
  }

  // Physiological clamps based on anaerobic state
  const maxAllowableWatts = wPrimeBal < 1500 ? criticalPower * 1.05 : criticalPower * 2.2;
  targetWatts = Math.min(maxAllowableWatts, Math.max(0, targetWatts));

  return {
    targetWatts,
    desiredAccel,
    status,
  };
}

/**
 * Target W' reserve ratio at the finish line (3.5%, centered in the 2%–5% band)
 * so AI riders empty their anaerobic battery without bonking 50m short of the line.
 */
export const FINISH_W_PRIME_TARGET_RESERVE_RATIO = 0.035;

export interface FinishWPrimeBudgetParams {
  distToGoMeters: number;
  speedMps: number;
  gradient?: number;
  criticalPower: number;
  maxSprintPower: number;
  wPrimeBal: number;
  wPrimeMax: number;
  totalMassKg?: number;
  cdaBase?: number;
  drainMultiplier?: number;
  targetReserveRatio?: number;
  mode?: 'sprint' | 'solo';
}

export interface DynamicSprintLaunchParams {
  speedMps: number;
  gradient?: number;
  criticalPower: number;
  maxSprintPower: number;
  wPrimeBal: number;
  wPrimeMax: number;
  totalMassKg?: number;
  cdaBase?: number;
  drainMultiplier?: number;
  targetReserveRatio?: number;
}

/**
 * Solves steady-state cycling velocity (m/s) for a given power, mass, gradient, CdA, and posture
 * using 6 fast Newton-Raphson iterations on:
 *   0.5 * rho * effCda * v^3 + (F_rr + F_grav) * v = powerWatts * DRIVETRAIN_EFFICIENCY
 */
export function estimateSteadyStateSpeedMps(params: {
  powerWatts: number;
  totalMassKg?: number;
  gradient?: number;
  cdaBase?: number;
  posture?: AeroPosture;
  draftReduction?: number;
  altitudeMeters?: number;
}): number {
  const power = Math.max(50, params.powerWatts);
  const mass = Math.max(45, params.totalMassKg ?? 78);
  const grad = Number.isFinite(params.gradient) ? (params.gradient as number) : 0;
  const cdaBase = Math.max(0.18, params.cdaBase ?? 0.31);
  const posture = params.posture ?? 'standing';
  const effCda = calculateEffectiveCda(cdaBase, params.draftReduction ?? 0, posture);
  const rho = getAirDensity(params.altitudeMeters ?? 200);
  const aeroCoeff = 0.5 * rho * effCda;
  const linearForce =
    calculateRollingResistanceForce(mass, grad, CRR_DEFAULT) +
    calculateGravityForce(mass, grad);
  const drivePower = power * DRIVETRAIN_EFFICIENCY;

  let v = grad > 0.04 ? 8.0 : 16.0;
  for (let i = 0; i < 6; i++) {
    const f = aeroCoeff * v * v * v + linearForce * v - drivePower;
    const df = 3 * aeroCoeff * v * v + linearForce;
    if (Math.abs(df) < 1e-4) break;
    v = Math.max(2.0, Math.min(25.0, v - f / df));
  }
  return v;
}

/**
 * Physics-backed finish speed estimate used to convert distance-to-finish into remaining seconds.
 * - 'sprint': computes true steady-state velocity at maxSprintPower on the current gradient and
 *   blends acceleration from live speed so flat, rolling, and steep uphill sprints are all timed accurately.
 * - 'solo': uses live velocity directly (with a steady-state TT fallback if stationary) so continuous
 *   tick-by-tick closed-loop metering converges smoothly onto the target W' reserve at the line.
 */
export function estimateFinishSpeedMps(
  currentSpeedMps: number,
  gradient = 0,
  mode: 'sprint' | 'solo' = 'sprint',
  physicsCtx?: {
    sprintPowerWatts?: number;
    criticalPower?: number;
    totalMassKg?: number;
    cdaBase?: number;
    distToGoMeters?: number;
  }
): number {
  const safeGrad = Number.isFinite(gradient) ? gradient : 0;
  const liveSpeed = Number.isFinite(currentSpeedMps) ? Math.max(0, currentSpeedMps) : 0;

  if (mode === 'solo') {
    if (liveSpeed > 0.5) {
      return Math.max(3.5, liveSpeed);
    }
    return Math.max(
      3.5,
      estimateSteadyStateSpeedMps({
        powerWatts: physicsCtx?.criticalPower ?? 380,
        totalMassKg: physicsCtx?.totalMassKg,
        gradient: safeGrad,
        cdaBase: physicsCtx?.cdaBase,
        posture: 'drops',
      })
    );
  }

  const terminalSprintSpeed = estimateSteadyStateSpeedMps({
    powerWatts: physicsCtx?.sprintPowerWatts ?? 1100,
    totalMassKg: physicsCtx?.totalMassKg,
    gradient: safeGrad,
    cdaBase: physicsCtx?.cdaBase,
    posture: 'standing',
  });

  if (liveSpeed <= 0.5) {
    return Math.max(3.5, terminalSprintSpeed);
  }
  if (liveSpeed >= terminalSprintSpeed) {
    return Math.max(3.5, liveSpeed);
  }

  // Account for finite acceleration phase (~50m) from pack speed up to terminal sprint velocity
  const distRef = Math.max(40, physicsCtx?.distToGoMeters ?? 280);
  const liveWeight = Math.min(0.55, Math.max(0.18, 50 / distRef));
  return Math.max(3.5, liveSpeed * liveWeight + terminalSprintSpeed * (1 - liveWeight));
}

/**
 * Continuous W'-to-Finish Energy Budget Controller:
 * Computes the exact wattage above Critical Power that drains remaining usable W' down to
 * targetReserveRatio (default 3.5%, targeting 2%–5% remaining) right at the finish line,
 * clamped between CP and maxSprintPower.
 * If already at or below the target reserve, holds right at CP (zero extra W' burn) so the rider
 * does not bonk meters short of the line.
 */
export function computeFinishLineWPrimeBudgetPower(params: FinishWPrimeBudgetParams): number {
  const cp = Math.max(50, params.criticalPower);
  const maxSprint = Math.max(cp, params.maxSprintPower);
  const safeWPrimeMax = Math.max(1000, params.wPrimeMax);
  const reserveRatio = Math.max(0.01, Math.min(0.15, params.targetReserveRatio ?? FINISH_W_PRIME_TARGET_RESERVE_RATIO));
  const usableWPrimeJ = Math.max(0, params.wPrimeBal - safeWPrimeMax * reserveRatio);

  if (usableWPrimeJ <= 0) {
    return Math.round(cp);
  }

  const drainMult = Math.max(0.25, params.drainMultiplier ?? 1.0);
  const estSpeedMps = estimateFinishSpeedMps(
    params.speedMps,
    params.gradient ?? 0,
    params.mode ?? 'sprint',
    {
      sprintPowerWatts: maxSprint,
      criticalPower: cp,
      totalMassKg: params.totalMassKg,
      cdaBase: params.cdaBase,
      distToGoMeters: params.distToGoMeters,
    }
  );
  const estTimeToFinishSec = Math.max(0.5, Math.max(0, params.distToGoMeters) / estSpeedMps);
  const requiredExcessWatts = usableWPrimeJ / (estTimeToFinishSec * drainMult);
  const budgetedPower = Math.max(cp, Math.min(maxSprint, cp + requiredExcessWatts));
  return Math.round(budgetedPower);
}

/**
 * Computes each rider's personal sprint launch distance based on how far their usable W'
 * can sustain full maxSprintPower down to the finish-line reserve target (2%–5% W' remaining).
 * Accounts for current speed, terrain gradient, rider mass/CdA, and difficulty W' drain multiplier.
 */
export function computeDynamicSprintLaunchDistance(params: DynamicSprintLaunchParams): number {
  const cp = Math.max(50, params.criticalPower);
  const maxSprint = Math.max(cp + 120, params.maxSprintPower);
  const safeWPrimeMax = Math.max(1000, params.wPrimeMax);
  const reserveRatio = Math.max(0.01, Math.min(0.15, params.targetReserveRatio ?? FINISH_W_PRIME_TARGET_RESERVE_RATIO));
  const usableWPrimeJ = Math.max(0, params.wPrimeBal - safeWPrimeMax * reserveRatio);
  const drainMult = Math.max(0.25, params.drainMultiplier ?? 1.0);
  const fullSprintExcessWatts = Math.max(120, maxSprint - cp);
  // Add ~0.35s for neuromuscular power ramp-up at launch so W' lands dead center in the 2%–5% band
  const fullPowerDurationSec = usableWPrimeJ / (fullSprintExcessWatts * drainMult) + 0.35;
  const estSprintSpeedMps = estimateFinishSpeedMps(
    params.speedMps,
    params.gradient ?? 0,
    'sprint',
    {
      sprintPowerWatts: maxSprint,
      criticalPower: cp,
      totalMassKg: params.totalMassKg,
      cdaBase: params.cdaBase,
    }
  );
  const rawLaunchMeters = fullPowerDurationSec * estSprintSpeedMps;
  return Math.max(100, Math.min(450, rawLaunchMeters));
}

/**
 * Un-tapered W'-aware sprint power calculation:
 * - Removes the legacy forced 5s/12s/22s neuromuscular power taper.
 * - When finish-line distance and W' state are provided, dynamically meters sprint power
 *   via the W'-to-Finish Energy Budget Controller so W' empties cleanly to 2%–5% at the line.
 * - For intermediate banners (without finish-line context), outputs full maxSprintPower.
 */
export function calculateSprintPower(rider: {
  maxSprintPower: number;
  criticalPower: number;
  sprintElapsedSeconds?: number;
  wPrimeBal?: number;
  wPrimeMax?: number;
  speed?: number;
  currentGradient?: number;
  weightKg?: number;
  bikeWeightKg?: number;
  cdaBase?: number;
}, options?: {
  distToGoMeters?: number;
  drainMultiplier?: number;
  targetReserveRatio?: number;
}): number {
  if (
    options?.distToGoMeters !== undefined &&
    rider.wPrimeBal !== undefined &&
    rider.wPrimeMax !== undefined &&
    rider.wPrimeMax > 0
  ) {
    const totalMassKg =
      rider.weightKg !== undefined ? rider.weightKg + (rider.bikeWeightKg ?? 8) : undefined;
    return computeFinishLineWPrimeBudgetPower({
      distToGoMeters: options.distToGoMeters,
      speedMps: rider.speed ?? 0,
      gradient: rider.currentGradient ?? 0,
      criticalPower: rider.criticalPower,
      maxSprintPower: rider.maxSprintPower,
      wPrimeBal: rider.wPrimeBal,
      wPrimeMax: rider.wPrimeMax,
      totalMassKg,
      cdaBase: rider.cdaBase,
      drainMultiplier: options.drainMultiplier,
      targetReserveRatio: options.targetReserveRatio,
      mode: 'sprint',
    });
  }
  return Math.round(Math.max(rider.criticalPower, rider.maxSprintPower));
}


/**
 * Converts m/s to km/h
 */
export function mpsToKph(mps: number): number {
  return mps * 3.6;
}
