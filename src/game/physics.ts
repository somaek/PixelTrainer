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
export const CRR_COBBLES = 0.0095; // Rough pavé cobblestones (Paris-Roubaix / Flanders)
export const DRIVETRAIN_EFFICIENCY = 0.975; // 97.5% power transfer
export const WHEEL_ROTATIONAL_INERTIA_MASS = 1.4; // kg equivalent rotational mass
export const BIKE_LENGTH = 1.75; // Standard road bicycle length in meters (wheelbase + wheel radii)

export function getCrrForRoadType(roadType?: 'tarmac' | 'cobbles' | 'sterrato'): number {
  if (roadType === 'cobbles') return CRR_COBBLES;
  if (roadType === 'sterrato') return CRR_STERRATO;
  return CRR_TARMAC;
}

export function getRoadSurfaceLabel(roadType?: 'tarmac' | 'cobbles' | 'sterrato'): string {
  if (roadType === 'cobbles') return 'Cobbles';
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
  const clampedDraft = Math.max(0, Math.min(0.50, draftReduction));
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
  } = params;

  // Drivetrain wheel drive force
  // At near-zero speed, clamp effective speed to avoid divide-by-zero singularity
  const effectiveSpeedForDrive = Math.max(0.65, speedMps);
  const driveForce = (powerWatts * DRIVETRAIN_EFFICIENCY) / effectiveSpeedForDrive;

  const effCda = calculateEffectiveCda(cdaBase, draftReduction, posture);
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
  } = params;

  const effCurrentSpeed = Math.max(1.4, currentSpeedMps);
  const effTargetSpeed = Math.max(1.4, Math.min(26.4, targetSpeedMps));
  const rawAccel = (effTargetSpeed - effCurrentSpeed) / Math.max(0.5, accelTimeConstantSec);
  const desiredAccel = Math.max(minAccelMps2, Math.min(maxAccelMps2, rawAccel));

  const effCda = calculateEffectiveCda(cdaBase, draftReduction, posture);
  const aeroForce = calculateAeroForce(effCda, effCurrentSpeed, headwindMps, altitudeMeters);
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient, crr);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);
  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;

  const requiredDriveForce =
    effectiveInertialMass * desiredAccel + aeroForce + rollingForce + gravityForce;
  const driveSpeed = Math.max(0.65, effCurrentSpeed);
  const rawWatts = (requiredDriveForce * driveSpeed) / DRIVETRAIN_EFFICIENCY;

  return Math.max(0, Math.round(rawWatts));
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
  isHairpinZone?: boolean;
  crr?: number;
}): { nextSpeedMps: number; acceleration: number; distanceTraveledMeters: number } {
  const { speedMps, dtSeconds, isHairpinZone = false } = params;

  let accel = calculateInstantaneousAcceleration(params);

  // If in technical hairpin corner on a high-speed descent, apply brake deceleration
  const maxSafeCornerSpeed = isHairpinZone ? 11.1 : 25.0; // 40 km/h vs 90 km/h
  if (speedMps > maxSafeCornerSpeed && isHairpinZone) {
    // Braking deceleration
    accel = Math.min(accel, -2.5);
  }

  // Update speed
  let nextSpeed = speedMps + accel * dtSeconds;

  // Minimum crawl speed (5.0 km/h or 1.4 m/s) so riders don't roll backward on steep climbs
  nextSpeed = Math.max(1.4, nextSpeed);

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

  // In pack-draft mode, treat 0.45m..3.0m tire clearance as a comfortable draft pocket
  // rather than rubber-banding to an exact 2.40m wheel position on every micro-ripple.
  let gapError = rawGapError;
  if (isPackDraftMode) {
    if (tireClearance >= 0.45 && tireClearance <= 3.0) {
      gapError = Math.abs(speedDelta) <= 0.35 ? 0 : rawGapError * 0.22;
    } else if (tireClearance > 3.0) {
      gapError = tireClearance - 3.0;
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
    ((isPackDraftMode && tireClearance >= 0.45 && tireClearance <= 2.6) ||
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
  const rollingForce = calculateRollingResistanceForce(totalMassKg, gradient);
  const gravityForce = calculateGravityForce(totalMassKg, gradient);
  const totalResistanceForce = aeroForce + rollingForce + gravityForce;

  // Required drive force to produce desired acceleration while overcoming resistances
  const effectiveInertialMass = totalMassKg + WHEEL_ROTATIONAL_INERTIA_MASS;
  const targetDriveForce = effectiveInertialMass * desiredAccel + totalResistanceForce;

  const driveSpeed = Math.max(0.65, effSpeed);
  const rawWatts = (targetDriveForce * driveSpeed) / DRIVETRAIN_EFFICIENCY;

  let targetWatts = Math.round(rawWatts);
  let status: 'freewheeling' | 'matching' | 'surging' | 'braking' = 'matching';

  if (tireClearance <= 0.30 && speedDelta < -0.50) {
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
 * Neuromuscular sprint power curve:
 * - 0–5s (Peak Jump): 100% of maxSprintPower
 * - 5–12s (Top Speed Maintenance): smooth taper from 100% down to ~75% (floored at 1.30x CP)
 * - 12s+ (Fatigue Window): taper from 75% down to ~60% (floored at 1.15x CP)
 */
export function calculateSprintPower(rider: {
  maxSprintPower: number;
  criticalPower: number;
  sprintElapsedSeconds?: number;
}): number {
  const t = Math.max(0, rider.sprintElapsedSeconds ?? 0);
  const maxP = rider.maxSprintPower;
  const cp = rider.criticalPower;

  if (t <= 5) {
    return Math.round(maxP);
  }
  if (t <= 12) {
    const progress = (t - 5) / 7; // 0 to 1
    const factor = 1.0 - 0.25 * progress; // 1.00 -> 0.75
    return Math.round(Math.max(cp * 1.30, maxP * factor));
  }
  const fatigueProgress = Math.min(1, (t - 12) / 10); // 0 to 1 over 12s..22s
  const factor = 0.75 - 0.15 * fatigueProgress; // 0.75 -> 0.60
  return Math.round(Math.max(cp * 1.15, maxP * factor));
}


/**
 * Converts m/s to km/h
 */
export function mpsToKph(mps: number): number {
  return mps * 3.6;
}

/**
 * Converts km/h to m/s
 */
export function kphToMps(kph: number): number {
  return kph / 3.6;
}
