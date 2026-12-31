/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { RiderState } from './types.ts';
import { BIKE_LENGTH, computeLaneArcScale } from './physics.ts';
export { computeLaneArcScale };
import {
  getPacelineRotationState,
  isRiderRotatingOff,
  ROTATE_OFF_ADJACENT_IGNORE_DX_M,
} from './drafting.ts';
import { PELOTON_POSITIONING_CONFIG } from './pelotonPositioningConfig.ts';
import { PACK_TUNING } from './packTuningConfig.ts';
import {
  CourseSpline3D,
  createRacingLineSample3D,
  type RacingLineSample3D,
} from './render3d/courseSpline3d.ts';
import {
  createGuidanceScratch,
  type RacingLineGuidance,
} from '../engine/racingLineSolver.ts';

export const CORNER_GRAVITY_MPS2 = 9.81;

/** Base lateral tire grip coefficients by road surface & wetness. */
export const CORNER_GRIP_DRY_TARMAC = 0.78;
export const CORNER_GRIP_WET_TARMAC = 0.55;
export const CORNER_GRIP_COBBLES_GRAVEL = 0.46;
export const CORNER_GRIP_WET_COBBLES_GRAVEL = 0.42;

/** Lookahead braking & accordion traffic constants. */
export const CORNER_COMFORT_DECEL_MPS2 = 2.5;
export const CORNER_FOLLOW_DECEL_MPS2 = 3.2;
export const CORNER_MAX_BRAKE_DRY_MPS2 = 5.5;
export const CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2 = 4.0;
export const CORNER_MAX_BRAKE_WET_ROUGH_MPS2 = 3.8;

export const CORNER_CORRIDOR_LATERAL_M = 0.65;
export const CORNER_CORRIDOR_MAX_DS_M = 14.0;
export const CORNER_CORRIDOR_MIN_GAP_M = BIKE_LENGTH + 0.35; // 2.10m center-to-center

export const CORNER_LOOKAHEAD_MIN_M = 35.0;
export const CORNER_LOOKAHEAD_MAX_M = 120.0;
export const CORNER_STEP_FINE_M = 5.0;
export const CORNER_STEP_COARSE_M = 9.0;
export const CORNER_ANTICIPATION_DIST_M = 12.5;
export const CORNER_PRE_APEX_MARGIN_M = 4.5;
export const CORNER_LOOKAHEAD_STATIONS_M = [4, 8, 14, 22, 32, 45, 60] as const;
export const CORNER_EMERGENCY_OVERSPEED_MULT = 1.12;
export const CORNER_EMERGENCY_DECEL_FLOOR_MPS2 = 0.45;
export const CORNER_COAST_BRAKE_THRESHOLD = 0.05;
export const PEDAL_STRIKE_ENTER_LEAN_DEG = 25.0;
export const PEDAL_STRIKE_EXIT_LEAN_DEG = 23.5;
export const PEDAL_STRIKE_ENTER_LEAN_RAD = (PEDAL_STRIKE_ENTER_LEAN_DEG * Math.PI) / 180;
export const PEDAL_STRIKE_EXIT_LEAN_RAD = (PEDAL_STRIKE_EXIT_LEAN_DEG * Math.PI) / 180;

const RIDER_STEER_RATE_MPS = 1.15;

export type CornerRoadSurface = 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hashStringFNV1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic per-rider descending / bike-handling grip multiplier in [0.94, 1.06].
 * Combines rider archetype/phenotype aptitude with a small deterministic hash variation
 * so riders in a group do not all brake at the exact same meter.
 */
export function computeRiderHandlingMultiplier(
  rider: Pick<RiderState, 'id' | 'name' | 'phenotype' | 'weightKg' | 'criticalPower'>
): number {
  let base = 1.0;
  switch (rider.phenotype) {
    case 'classics':
    case 'puncheur':
      base = 1.028;
      break;
    case 'all-rounder':
    case 'gc':
      base = 1.012;
      break;
    case 'sprinter':
      base = 1.005;
      break;
    case 'climber':
      base = 0.992;
      break;
    case 'tt':
      base = 0.996;
      break;
    case 'domestique':
    default:
      base = 0.998;
      break;
  }

  // Slight natural bike-handling bonus for elite high-CP riders
  const cpBonus = clamp(((rider.criticalPower || 360) - 380) / 2500, -0.015, 0.018);

  // Small deterministic per-rider jitter (±0.024)
  const key = rider.id || rider.name || 'rider';
  const h = hashStringFNV1a(key);
  const jitter = ((h & 1023) / 1023 - 0.5) * 0.048;

  return clamp(base + cpBonus + jitter, 0.94, 1.06);
}

/**
 * Resolves effective lateral cornering friction μ_eff from road surface, weather wetness,
 * rider bike-handling skill multiplier, and pack traffic density (5–8% caution in heavy pack).
 */
export function resolveCornerGripMu(
  roadType: CornerRoadSurface | undefined,
  isWet: boolean,
  handlingMult: number,
  trafficDensity: number
): number {
  let muBase: number;
  if (roadType === 'cobbles' || roadType === 'sterrato' || roadType === 'ribinou') {
    muBase = isWet ? CORNER_GRIP_WET_COBBLES_GRAVEL : CORNER_GRIP_COBBLES_GRAVEL;
  } else {
    muBase = isWet ? CORNER_GRIP_WET_TARMAC : PACK_TUNING.cornerGripDryTarmac;
  }
  const clampedTraffic = clamp(trafficDensity, 0, 1);
  // Grip reduction when tightly packed in heavy traffic for cautious pack cornering
  const trafficCautionMult = 1 - PACK_TUNING.cornerTrafficCautionPenalty * clampedTraffic;
  return muBase * clamp(handlingMult, 0.94, 1.06) * trafficCautionMult;
}

/**
 * Resolves maximum braking deceleration cap (m/s²) for surface and wetness.
 */
export function resolveMaxBrakeDecelMps2(
  roadType: CornerRoadSurface | undefined,
  isWet: boolean
): number {
  if (roadType === 'cobbles' || roadType === 'sterrato' || roadType === 'ribinou') {
    return isWet ? CORNER_MAX_BRAKE_WET_ROUGH_MPS2 : CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2;
  }
  return isWet ? CORNER_MAX_BRAKE_WET_OR_ROUGH_MPS2 : PACK_TUNING.cornerMaxBrakeDryMps2;
}

export interface EffectiveCurvatureResult {
  effectiveKappa: number;
  laneKappa: number;
  lineQuality: number;
  achievableX: number;
}

/**
 * Computes a rider's effective curvature κ_eff at an upcoming corner station by blending
 * their lane-constrained curvature with the precomputed minimum-curvature racing line:
 *   laneKappa = roadCurvature / Math.max(0.25, 1 - roadCurvature * achievableX)
 *   effectiveKappa = lerp(laneKappa, idealCurvature, lineQuality)
 */
export function computeEffectiveCurvature(
  roadCurvature: number,
  idealCurvature: number,
  idealOffset: number,
  riderX: number,
  speedMps: number,
  distAheadM: number,
  blockedTowardIdeal: number,
  out?: EffectiveCurvatureResult
): EffectiveCurvatureResult {
  const safeSpeed = Math.max(4.0, speedMps);
  const blocked = clamp(blockedTowardIdeal, 0, 1);
  const timeAvail = Math.max(0, distAheadM) / safeSpeed;
  // Unblocked rider can steer laterally toward idealOffset before reaching station;
  // laterally boxed-in rider cannot cross occupied lanes and stays near current X.
  const maxShift = RIDER_STEER_RATE_MPS * timeAvail * (1 - 0.88 * blocked);
  const neededShift = idealOffset - riderX;
  const clampedShift = clamp(neededShift, -maxShift, maxShift);
  const achievableX = riderX + clampedShift;

  const latGap = Math.abs(idealOffset - achievableX);
  const rawQuality = clamp(1 - latGap / 2.2, 0, 1);
  // Penalize line quality when boxed in on the side toward idealOffset
  const lineQuality = rawQuality * (1 - 0.55 * blocked);

  const denom = Math.max(0.25, 1 - roadCurvature * achievableX);
  const laneKappa = roadCurvature / denom;
  const effectiveKappa = laneKappa + (idealCurvature - laneKappa) * lineQuality;

  if (out) {
    out.effectiveKappa = effectiveKappa;
    out.laneKappa = laneKappa;
    out.lineQuality = lineQuality;
    out.achievableX = achievableX;
    return out;
  }
  return { effectiveKappa, laneKappa, lineQuality, achievableX };
}

/**
 * Physics-based maximum safe cornering speed:
 *   vMax = sqrt((muEff * g) / max(1e-4, |effectiveKappa|))
 */
export function computeMaxCornerSpeedMps(effectiveKappa: number, muEff: number): number {
  const absK = Math.abs(effectiveKappa);
  if (absK <= 1e-4) return 99.0;
  return Math.sqrt((Math.max(0.15, muEff) * CORNER_GRAVITY_MPS2) / absK);
}

/**
 * Kinematic equilibrium lean angle magnitude (rad) from speed and path curvature.
 */
export function computeBikeLeanAngleRad(speedMps: number, effKappaRadPerM: number): number {
  return Math.atan((speedMps * speedMps * Math.abs(effKappaRadPerM)) / CORNER_GRAVITY_MPS2);
}

/**
 * Pedal-strike lean clearance hysteresis gate for 0W corner coasting:
 * enter > 25.0°, exit < 23.5°.
 */
export function stepPedalStrikeLeanGate(wasOverLean: boolean, absLeanRad: number): boolean {
  if (wasOverLean) {
    return absLeanRad >= PEDAL_STRIKE_EXIT_LEAN_RAD;
  }
  return absLeanRad > PEDAL_STRIKE_ENTER_LEAN_RAD;
}

/**
 * Progressive feathered braking deceleration curve (m/s²):
 * - Overshoot <= 0: 0 m/s²
 * - Small overshoot (0 < dv <= 1.5 m/s): gentle feathered braking (0.8..2.0 m/s², with smooth ramp-in over first 0.15 m/s)
 * - Larger overshoot (dv > 1.5 m/s): ramps smoothly from 2.0 m/s² up to aMaxBrake (5.5 dry / 3.8–4.0 wet or rough)
 */
export function computeProgressiveBrakeDecelMps2(
  overshootMps: number,
  aMaxBrake: number
): number {
  if (overshootMps <= 0 || aMaxBrake <= 0) return 0;
  if (overshootMps <= 1.5) {
    const featherBase = 0.8 + (overshootMps / 1.5) * 1.2; // 0.8 -> 2.0 m/s²
    const rampIn = clamp(overshootMps / 0.15, 0, 1);
    return Math.min(aMaxBrake, featherBase * rampIn);
  }
  const hardT = clamp((overshootMps - 1.5) / 4.0, 0, 1);
  return 2.0 + (Math.max(2.0, aMaxBrake) - 2.0) * hardT;
}

export interface CorneringEvaluationParams {
  riders: RiderState[];
  spline: CourseSpline3D;
  getRoadTypeAtDistance: (distM: number) => CornerRoadSurface | undefined;
  isWetRoad: boolean;
  /** Optional longitudinal distance of focus/camera rider for deterministic far-rider coarse stepping. */
  focusDistM?: number;
  /** When true (Low graphics preset), uses coarser ~9m lookahead steps while staying deterministic. */
  lowQuality?: boolean;
  /** Riders beyond this distance from focusDistM use coarser ~9m lookahead steps (default 200m). */
  coarseHorizonDistM?: number;
  /** Simulation step duration in seconds (default 1/60) for corner-exit tracking. */
  dtSeconds?: number;
}

/**
 * Zero-GC per-tick cornering speed-limit, traffic blocking, and progressive feathered braking solver.
 */
export class CorneringPhysicsSolver {
  private capacity = 64;
  private sortedIdx = new Int32Array(64);
  private riderDist = new Float64Array(64);
  private riderLane = new Float64Array(64);
  private riderSpeed = new Float64Array(64);
  private groupFrontSpeed = new Float64Array(64);
  private brakeDecelOut = new Float64Array(64);
  private safeLimitOut = new Float64Array(64);
  private cornerLimitOut = new Float64Array(64);
  private followLimitOut = new Float64Array(64);
  private handlingCache = new Map<string, number>();
  private readonly smoothEntryAlignById = new Map<string, number>();
  private readonly pedalStrikeCoastById = new Map<string, boolean>();

  private readonly tmpLine: RacingLineSample3D = createRacingLineSample3D();
  private readonly tmpGuidance: RacingLineGuidance = createGuidanceScratch();
  private readonly tmpEff: EffectiveCurvatureResult = {
    effectiveKappa: 0,
    laneKappa: 0,
    lineQuality: 1,
    achievableX: 0,
  };

  private ensureCapacity(n: number): void {
    if (n <= this.capacity) return;
    let next = this.capacity;
    while (next < n) next *= 2;
    this.sortedIdx = new Int32Array(next);
    this.riderDist = new Float64Array(next);
    this.riderLane = new Float64Array(next);
    this.riderSpeed = new Float64Array(next);
    this.groupFrontSpeed = new Float64Array(next);
    this.brakeDecelOut = new Float64Array(next);
    this.safeLimitOut = new Float64Array(next);
    this.cornerLimitOut = new Float64Array(next);
    this.followLimitOut = new Float64Array(next);
    this.capacity = next;
  }

  private getHandlingMult(rider: RiderState): number {
    const key = rider.id || rider.name;
    let cached = this.handlingCache.get(key);
    if (cached === undefined) {
      cached = computeRiderHandlingMultiplier(rider);
      this.handlingCache.set(key, cached);
    }
    return cached;
  }

  public getBrakeDecelAt(index: number): number {
    return index >= 0 && index < this.capacity ? this.brakeDecelOut[index] : 0;
  }

  public getSafeSpeedLimitAt(index: number): number {
    return index >= 0 && index < this.capacity ? this.safeLimitOut[index] : 99;
  }

  public getCornerLimitAt(index: number): number {
    return index >= 0 && index < this.capacity ? this.cornerLimitOut[index] : 99;
  }

  public getFollowLimitAt(index: number): number {
    return index >= 0 && index < this.capacity ? this.followLimitOut[index] : 99;
  }

  /**
   * Clears cornering & braking telemetry on all riders (used when no course spline is active).
   */
  public clearRiders(riders: RiderState[]): void {
    const count = riders.length;
    this.ensureCapacity(count);
    for (let i = 0; i < count; i++) {
      const r = riders[i];
      r.isBraking = false;
      r.brakeIntensity = 0;
      r.isCornerCoasting = false;
      r.effectiveCurvatureRadPerM = undefined;
      r.effectiveCurvatureAheadRadPerM = undefined;
      r.cornerLineQuality = 1;
      r.cornerInTurnArmed = false;
      r.cornerMinSpeedMps = undefined;
      r.cornerPeakLatAccelMps2 = undefined;
      r.cornerExitSurgeTimerSec = 0;
      r.cornerExitTargetSpeedMps = undefined;
      this.brakeDecelOut[i] = 0;
      this.safeLimitOut[i] = 99;
      this.cornerLimitOut[i] = 99;
      this.followLimitOut[i] = 99;
    }
    this.smoothEntryAlignById.clear();
    this.pedalStrikeCoastById.clear();
  }

  /**
   * Evaluates line-constrained effective curvature, lookahead corner speed limits,
   * longitudinal accordion pack braking, and progressive feathered brake deceleration
   * for every rider in one allocation-free pass.
   */
  public evaluateRiders(params: CorneringEvaluationParams): void {
    const {
      riders,
      spline,
      getRoadTypeAtDistance,
      isWetRoad,
      focusDistM,
      lowQuality = false,
      coarseHorizonDistM = 200.0,
      dtSeconds = 1 / 60,
    } = params;
    const evalDt = Math.max(1 / 240, Math.min(0.25, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
    const count = riders.length;
    if (count === 0) return;

    this.ensureCapacity(count);

    // 1. Snapshot coordinates & sort rider indices ascending by longitudinal distance (O(N) insertion sort)
    for (let i = 0; i < count; i++) {
      const r = riders[i];
      this.sortedIdx[i] = i;
      this.riderDist[i] =
        typeof r.dist3dM === 'number' && Number.isFinite(r.dist3dM)
          ? r.dist3dM
          : Number.isFinite(r.distance)
          ? r.distance
          : 0;
      this.riderLane[i] =
        typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
      this.riderSpeed[i] = Math.max(0, Number.isFinite(r.speed) ? r.speed : 0);
      this.brakeDecelOut[i] = 0;
      this.safeLimitOut[i] = 99;
      this.cornerLimitOut[i] = 99;
      this.followLimitOut[i] = 99;
    }

    for (let i = 1; i < count; i++) {
      const keyIdx = this.sortedIdx[i];
      const keyDist = this.riderDist[keyIdx];
      let j = i - 1;
      while (j >= 0 && this.riderDist[this.sortedIdx[j]] > keyDist) {
        this.sortedIdx[j + 1] = this.sortedIdx[j];
        j--;
      }
      this.sortedIdx[j + 1] = keyIdx;
    }

    // 1B. Compute active front speed per contiguous group (<= 10m split) for straight-road fading exemption
    let gStart = 0;
    for (let r = 1; r <= count; r++) {
      const isSplit =
        r === count ||
        this.riderDist[this.sortedIdx[r]] - this.riderDist[this.sortedIdx[r - 1]] > 10.0;
      if (!isSplit) continue;

      let activeFrontDist = this.riderDist[this.sortedIdx[r - 1]];
      for (let k = r - 1; k >= gStart; k--) {
        const cand = riders[this.sortedIdx[k]];
        if (
          cand.hasFinished ||
          cand.isBonked ||
          isRiderRotatingOff(cand) ||
          cand.pacelinePhase === 'rotating-off' ||
          cand.sprintTrainStatus === 'PEELING_OFF' ||
          cand.chaseStatus === 'PEELING_OFF'
        ) {
          continue;
        }
        activeFrontDist = this.riderDist[this.sortedIdx[k]];
        break;
      }

      let frontSpeed = -1;
      for (let k = r - 1; k >= gStart; k--) {
        const cIdx = this.sortedIdx[k];
        if (activeFrontDist - this.riderDist[cIdx] > 5.0) break;
        const cand = riders[cIdx];
        if (
          cand.hasFinished ||
          cand.isBonked ||
          isRiderRotatingOff(cand) ||
          cand.pacelinePhase === 'rotating-off' ||
          cand.sprintTrainStatus === 'PEELING_OFF' ||
          cand.chaseStatus === 'PEELING_OFF'
        ) {
          continue;
        }
        const spd = this.riderSpeed[cIdx];
        if (spd > frontSpeed) frontSpeed = spd;
      }
      if (frontSpeed < 0) {
        frontSpeed = this.riderSpeed[this.sortedIdx[r - 1]];
      }
      for (let k = gStart; k < r; k++) {
        this.groupFrontSpeed[k] = frontSpeed;
      }
      gStart = r;
    }

    const hasFocus = typeof focusDistM === 'number' && Number.isFinite(focusDistM);
    const fadingDeltaMps = PELOTON_POSITIONING_CONFIG.blocked.fadingBlockerSpeedDeltaMps;

    // 2. Evaluate each rider in sorted rank order (O(k) local neighbor scans)
    for (let rank = 0; rank < count; rank++) {
      const idx = this.sortedIdx[rank];
      const rider = riders[idx];
      if (rider.hasFinished) {
        rider.isBraking = false;
        rider.brakeIntensity = 0;
        rider.effectiveCurvatureRadPerM = undefined;
        rider.effectiveCurvatureAheadRadPerM = undefined;
        rider.cornerLineQuality = 1;
        continue;
      }

      const dist = this.riderDist[idx];
      const lane = this.riderLane[idx];
      const speed = this.riderSpeed[idx];
      const selfGroupFrontSpeed = this.groupFrontSpeed[rank];
      const selfInWorkingLine = getPacelineRotationState(rider) === 'WORKING_LINE';

      // 2A. Local traffic scan: lateral blocking left/right, pack traffic density, & ahead corridor speed
      let blockedLeft = 0;
      let blockedRight = 0;
      let nearbyTrafficCount = 0;
      let vCornerCorridorFollowLimit = 99.0;
      let anyCornerAheadBrakingInCorridor = false;
      let vStraightFollowLimit = 99.0;
      let anyStraightAheadBrakingInCorridor = false;

      const trafficScanDistM = PACK_TUNING.cornerTrafficScanDistM;
      // Scan behind within trafficScanDistM for lateral peers & traffic density
      for (let pr = rank - 1; pr >= 0; pr--) {
        const oIdx = this.sortedIdx[pr];
        const ds = this.riderDist[oIdx] - dist; // <= 0
        if (ds < -trafficScanDistM) break;
        const behindRider = riders[oIdx];
        if (behindRider.hasFinished) continue;
        const dx = this.riderLane[oIdx] - lane;
        const absDx = dx < 0 ? -dx : dx;
        if (selfInWorkingLine) {
          const behindRot = getPacelineRotationState(behindRider);
          if (
            behindRot === 'DROPPING_BACK' ||
            ((behindRot === 'SWINGING_OFF' || behindRot === 'REJOINING') &&
              absDx >= ROTATE_OFF_ADJACENT_IGNORE_DX_M)
          ) {
            continue;
          }
        }
        if (absDx < 2.2) {
          nearbyTrafficCount++;
          if (ds > -2.25 && absDx >= 0.30 && absDx <= 1.40) {
            const blockW = clamp(1 - (absDx - 0.85) / 0.55, 0.35, 1.0);
            if (dx < 0) {
              if (blockW > blockedLeft) blockedLeft = blockW;
            } else if (blockW > blockedRight) {
              blockedRight = blockW;
            }
          }
        }
      }

      // Scan ahead within 14.0m for lateral peers, traffic density, & longitudinal corridor braking
      for (let nr = rank + 1; nr < count; nr++) {
        const oIdx = this.sortedIdx[nr];
        const ds = this.riderDist[oIdx] - dist; // >= 0
        if (ds > CORNER_CORRIDOR_MAX_DS_M) break;
        const aheadRider = riders[oIdx];
        if (aheadRider.hasFinished) continue;

        const dx = this.riderLane[oIdx] - lane;
        const absDx = dx < 0 ? -dx : dx;

        if (selfInWorkingLine) {
          const aheadRot = getPacelineRotationState(aheadRider);
          if (aheadRot === 'DROPPING_BACK') continue;
          if (
            aheadRot === 'SWINGING_OFF' &&
            (absDx >= ROTATE_OFF_ADJACENT_IGNORE_DX_M || (aheadRider.brakeIntensity ?? 0) <= 0.05)
          ) {
            continue;
          }
          if (aheadRot === 'REJOINING' && absDx >= ROTATE_OFF_ADJACENT_IGNORE_DX_M) {
            continue;
          }
        }

        if (ds <= trafficScanDistM && absDx < 2.2) {
          nearbyTrafficCount++;
          if (ds < 2.25 && absDx >= 0.30 && absDx <= 1.40) {
            const blockW = clamp(1 - (absDx - 0.85) / 0.55, 0.35, 1.0);
            if (dx < 0) {
              if (blockW > blockedLeft) blockedLeft = blockW;
            } else if (blockW > blockedRight) {
              blockedRight = blockW;
            }
          }
        }

        // Longitudinal Pack Braking (Accordion Effect): same lateral corridor (|dx| < 0.65m, 0 < ds < 14m)
        if (ds > 0.05 && absDx < PACK_TUNING.cornerCorridorLateralM) {
          const vAhead = this.riderSpeed[oIdx];
          const closingSpeed = speed - vAhead;
          if (ds < BIKE_LENGTH && absDx > 0.38) continue;
          if (closingSpeed <= -0.05) continue;
          const selfGradeFollow = Number.isFinite(rider.currentGradient) ? rider.currentGradient : 0;
          const targetGapM =
            selfGradeFollow < -0.025
              ? CORNER_CORRIDOR_MIN_GAP_M + 0.35
              : CORNER_CORRIDOR_MIN_GAP_M;
          const availGap = ds - targetGapM;
          const downhillFollowPenalty =
            selfGradeFollow < 0 ? -selfGradeFollow * CORNER_GRAVITY_MPS2 * 0.72 : 0;
          const effFollowDecel = Math.max(
            1.4,
            PACK_TUNING.cornerFollowDecelMps2 - downhillFollowPenalty
          );
          const candidateFollowLimit =
            availGap < 0
              ? Math.max(0, vAhead - Math.min(0.35, -availGap * 0.45))
              : Math.sqrt(Math.max(0, vAhead * vAhead + 2.0 * effFollowDecel * availGap));
          if ((aheadRider.brakeIntensity ?? 0) > 0.05) {
            anyCornerAheadBrakingInCorridor = true;
          }
          if (candidateFollowLimit < vCornerCorridorFollowLimit) {
            vCornerCorridorFollowLimit = candidateFollowLimit;
          }

          // On straight flat roads (no upcoming corner), do not trigger braking cascades behind
          // peeling-off riders or riders fading sharply below group front pace.
          const isAheadPeelingOrBonked =
            isRiderRotatingOff(aheadRider) ||
            aheadRider.pacelinePhase === 'rotating-off' ||
            aheadRider.sprintTrainStatus === 'PEELING_OFF' ||
            aheadRider.chaseStatus === 'PEELING_OFF' ||
            Boolean(aheadRider.isBonked);
          const isAheadFading =
            vAhead < selfGroupFrontSpeed - fadingDeltaMps &&
            (aheadRider.brakeIntensity ?? 0) <= 0.15;
          if (!isAheadPeelingOrBonked && !isAheadFading) {
            if ((aheadRider.brakeIntensity ?? 0) > 0.25 && closingSpeed > 0.10) {
              anyStraightAheadBrakingInCorridor = true;
              if (candidateFollowLimit < vStraightFollowLimit) {
                vStraightFollowLimit = candidateFollowLimit;
              }
            }
          }
        }
      }

      const trafficDensity = clamp(nearbyTrafficCount / 4.0, 0, 1);
      const handlingMult = this.getHandlingMult(rider);

      // 2B. Current station effective curvature (d = 0) & anticipation station (d = 12.5m) for 3D rig lean/tuck
      const lineNow = spline.sampleRacingLineData(dist, this.tmpLine);
      const roadCurvNow = lineNow.roadCurvature;
      const idealOffNow = lineNow.idealOffset;
      const blockedNow =
        idealOffNow < lane - 0.12
          ? blockedLeft
          : idealOffNow > lane + 0.12
          ? blockedRight
          : 0;
      computeEffectiveCurvature(
        lineNow.roadCurvature,
        lineNow.idealCurvature,
        lineNow.idealOffset,
        lane,
        speed,
        0,
        blockedNow,
        this.tmpEff
      );
      const currentEffKappa = this.tmpEff.effectiveKappa;
      const currentLineQuality = this.tmpEff.lineQuality;

      const curRoadType = getRoadTypeAtDistance(dist);
      const muNow = resolveCornerGripMu(curRoadType, isWetRoad, handlingMult, trafficDensity);

      // Track whether the rider is properly aligned with the entry/approach of the racing line
      // (a rider trapped on the inside rail entering a bend cannot claim full outside-in-outside
      // idealCurvature when passing the apex — they ride the tighter inner arc R_center - |l|).
      const entryLatGap = Math.abs(lineNow.idealOffset - lane);
      const entryBlockPenalty = Math.max(blockedNow, (blockedLeft + blockedRight) * 0.35);
      const instantAlignQuality =
        clamp(1 - entryLatGap / 2.6, 0.12, 1.0) * (1 - 0.45 * clamp(entryBlockPenalty, 0, 1));
      const inCornerApproachOrArc =
        Math.abs(lineNow.roadCurvature) >= 0.004 || Math.abs(lineNow.idealOffset) >= 0.35;
      let smoothEntryAlign = this.smoothEntryAlignById.get(rider.id);
      if (smoothEntryAlign === undefined) {
        smoothEntryAlign = instantAlignQuality;
      } else if (inCornerApproachOrArc) {
        const alignTau = instantAlignQuality < smoothEntryAlign ? 0.85 : 1.85;
        const alignAlpha = 1 - Math.exp(-evalDt / alignTau);
        smoothEntryAlign += (instantAlignQuality - smoothEntryAlign) * alignAlpha;
      } else {
        const relaxAlpha = 1 - Math.exp(-evalDt / 0.45);
        smoothEntryAlign += (1.0 - smoothEntryAlign) * relaxAlpha;
      }
      this.smoothEntryAlignById.set(rider.id, smoothEntryAlign);
      const entryAlignQuality = Math.min(instantAlignQuality, smoothEntryAlign);
      const nowEffKappa =
        this.tmpEff.laneKappa +
        (lineNow.idealCurvature - this.tmpEff.laneKappa) *
          Math.min(currentLineQuality, entryAlignQuality);
      let vCornerLimit = computeMaxCornerSpeedMps(nowEffKappa, muNow);

      // Anticipation station ~12.5m ahead for visual lean/tuck coupling
      const lineAnticip = spline.sampleRacingLineData(
        dist + CORNER_ANTICIPATION_DIST_M,
        this.tmpLine
      );
      const blockedAnticip =
        lineAnticip.idealOffset < lane - 0.12
          ? blockedLeft
          : lineAnticip.idealOffset > lane + 0.12
          ? blockedRight
          : 0;
      computeEffectiveCurvature(
        lineAnticip.roadCurvature,
        lineAnticip.idealCurvature,
        lineAnticip.idealOffset,
        lane,
        speed,
        CORNER_ANTICIPATION_DIST_M,
        blockedAnticip,
        this.tmpEff
      );
      const anticipEntryW = clamp(CORNER_ANTICIPATION_DIST_M / 45.0, 0, 1);
      const anticipQuality = Math.min(
        this.tmpEff.lineQuality,
        entryAlignQuality + (1 - entryAlignQuality) * anticipEntryW
      );
      const aheadEffKappa =
        this.tmpEff.laneKappa + (lineAnticip.idealCurvature - this.tmpEff.laneKappa) * anticipQuality;

      rider.effectiveCurvatureRadPerM = nowEffKappa;
      rider.effectiveCurvatureAheadRadPerM = aheadEffKappa;
      rider.cornerLineQuality = Math.min(currentLineQuality, entryAlignQuality);

      // Asymmetric entry vs. exit (d|κ|/ds): distinguish corner entry/approach from past-apex exit.
      const absRoadNow = Math.abs(roadCurvNow);
      const roadCurvBack6 = spline.sampleRoadCurvature(dist - 6.0);
      const roadCurvAhead6 = spline.sampleRoadCurvature(dist + 6.0);
      const absRoadBack6 = Math.abs(roadCurvBack6);
      const absRoadAhead6 = Math.abs(roadCurvAhead6);
      const absRoadAhead12 = Math.abs(lineAnticip.roadCurvature);
      const turnSignNow =
        absRoadNow >= 0.004
          ? roadCurvNow > 0
            ? 1
            : -1
          : absRoadBack6 >= 0.006
          ? roadCurvBack6 > 0
            ? 1
            : -1
          : 0;
      const idealOffAhead6 =
        turnSignNow !== 0 ? spline.sampleIdealLateralOffset(dist + 6.0) : 0;
      const idealUnwindingAtApex =
        turnSignNow !== 0 &&
        idealOffNow * turnSignNow > 0.25 &&
        (idealOffAhead6 - idealOffNow) * turnSignNow <= 0.02;
      const isPastApex =
        turnSignNow !== 0 &&
        absRoadAhead6 <= absRoadNow + 0.0008 &&
        (absRoadAhead6 < absRoadNow - 0.0008 ||
          absRoadAhead12 < absRoadNow * 0.94 ||
          absRoadNow < absRoadBack6 - 0.0008 ||
          idealUnwindingAtApex);

      // 2C. Upright Pre-Apex Kinematic Lookahead Braking Envelope
      const riderGrade = Number.isFinite(rider.currentGradient) ? rider.currentGradient : 0;
      const downhillDecelPenalty =
        riderGrade < 0 ? -riderGrade * CORNER_GRAVITY_MPS2 * 0.45 : 0;
      const effComfortDecel = Math.max(
        1.35,
        PACK_TUNING.cornerComfortDecelMps2 - downhillDecelPenalty
      );
      const lookaheadMaxM = riderGrade < -0.02 ? 150.0 : CORNER_LOOKAHEAD_MAX_M;
      const lookaheadDiv = riderGrade < -0.02 ? 2.9 : 3.5;
      const lookaheadDist = clamp((speed * speed) / lookaheadDiv, CORNER_LOOKAHEAD_MIN_M, lookaheadMaxM);
      const isFarFromCamera = hasFocus && Math.abs(dist - focusDistM!) > coarseHorizonDistM;
      const absNowEffKappa = Math.abs(nowEffKappa);
      const vSafeNow = vCornerLimit;
      let hasTighterUpcomingBend = false;
      let aReqCorner = 0;

      const evalLookaheadStation = (effD: number): void => {
        const sampleDist = dist + effD;
        const stLine = spline.sampleRacingLineData(sampleDist, this.tmpLine);
        if (Math.abs(stLine.roadCurvature) <= 1e-4 && Math.abs(stLine.idealCurvature) <= 1e-4) {
          return;
        }
        const blockedForStation =
          stLine.idealOffset < lane - 0.12
            ? blockedLeft
            : stLine.idealOffset > lane + 0.12
            ? blockedRight
            : 0;
        computeEffectiveCurvature(
          stLine.roadCurvature,
          stLine.idealCurvature,
          stLine.idealOffset,
          lane,
          speed,
          effD,
          blockedForStation,
          this.tmpEff
        );
        // Unblocked riders already tracking the current outside-in-outside ideal racing line
        // remain on the precomputed minimum-curvature arc into the apex without false penalization.
        const onIdealTrack =
          blockedForStation < 0.05 ? clamp(1 - entryLatGap / 1.2, 0, 1) : 0;
        const rawLineQuality = Math.max(
          this.tmpEff.lineQuality,
          onIdealTrack * (1 - 0.55 * blockedForStation)
        );
        // Within 45m of the bend, compromised entry alignment degrades achievable apex lineQuality
        const entryRelax = clamp(effD / 45.0, 0, 1);
        const effLineQuality = Math.min(
          rawLineQuality,
          entryAlignQuality + (1 - entryAlignQuality) * entryRelax
        );
        const stationEffKappa =
          this.tmpEff.laneKappa +
          (stLine.idealCurvature - this.tmpEff.laneKappa) * effLineQuality;

        // Instant apex brake release: once past peak |κ| (d|κ|/ds <= 0), skip the unwinding tail
        // of the current bend so braking releases immediately at the apex, while still detecting
        // any distinct upcoming bend (opposite-sign S-bend or strictly tighter curvature ahead).
        if (isPastApex) {
          const isSameBendExitingTail =
            stLine.roadCurvature * turnSignNow >= -0.001 &&
            Math.abs(stLine.roadCurvature) <= absRoadNow + 0.0015;
          if (isSameBendExitingTail) {
            return;
          }
          if (Math.abs(stLine.roadCurvature) > 0.005) {
            hasTighterUpcomingBend = true;
          }
        }

        const stRoadType = getRoadTypeAtDistance(sampleDist);
        const stMu = resolveCornerGripMu(stRoadType, isWetRoad, handlingMult, trafficDensity);
        const vSafeStation = computeMaxCornerSpeedMps(stationEffKappa, stMu);
        const effStopDist = Math.max(1.5, effD - CORNER_PRE_APEX_MARGIN_M);

        if (speed > vSafeStation) {
          const overspeedMps = speed - vSafeStation;
          const downhillAssist =
            riderGrade < 0
              ? -riderGrade * CORNER_GRAVITY_MPS2 * clamp(overspeedMps / 0.8, 0, 1)
              : 0;
          const aReqD =
            (speed * speed - vSafeStation * vSafeStation) / (2.0 * effStopDist) +
            downhillAssist;
          if (aReqD > aReqCorner) {
            aReqCorner = aReqD;
          }
        }
        const vAllowable = Math.sqrt(
          vSafeStation * vSafeStation + 2.0 * effComfortDecel * effStopDist
        );
        if (vAllowable < vCornerLimit) {
          vCornerLimit = vAllowable;
        }
      };

      for (let sIdx = 0; sIdx < CORNER_LOOKAHEAD_STATIONS_M.length; sIdx++) {
        const d = CORNER_LOOKAHEAD_STATIONS_M[sIdx];
        if (d > lookaheadDist + 0.01 && sIdx >= 4) break;
        evalLookaheadStation(d);
      }
      const tailStepM = lowQuality || isFarFromCamera ? 24.0 : 15.0;
      for (let d = 60.0 + tailStepM; d <= lookaheadDist + 0.01; d += tailStepM) {
        evalLookaheadStation(Math.min(d, lookaheadDist));
      }

      // Combine corner limit + longitudinal corridor follow limit.
      // Straight-road traffic overtaking and speed-matching are owned by Pass-First lateral steering
      // and the blocked power governor rather than hard brake cascades. Enforce longitudinal corridor
      // braking strictly when approaching a real corner or behind an actively braking rider.
      const aInit = clamp(
        effComfortDecel * 0.45 * (muNow / CORNER_GRIP_DRY_TARMAC),
        0.55,
        1.05
      );
      const latAccelNowCheck = absNowEffKappa * speed * speed;
      const approachingCorner =
        (!isPastApex || hasTighterUpcomingBend) &&
        (aReqCorner > aInit * 0.65 || vCornerLimit < speed + 3.0 || latAccelNowCheck >= 1.8);
      const corridorFollowLimit = approachingCorner
        ? vCornerCorridorFollowLimit
        : vStraightFollowLimit;
      const corridorAheadBraking = approachingCorner
        ? anyCornerAheadBrakingInCorridor
        : anyStraightAheadBrakingInCorridor;
      const enforceFollowLimit = corridorAheadBraking || approachingCorner;
      const activeFollowLimit = enforceFollowLimit ? corridorFollowLimit : 99.0;
      const vSafeLimit = vCornerLimit < activeFollowLimit ? vCornerLimit : activeFollowLimit;

      this.cornerLimitOut[idx] = vCornerLimit;
      this.followLimitOut[idx] = activeFollowLimit;
      this.safeLimitOut[idx] = vSafeLimit;

      // 2D. Friction-Circle Apex Coasting: bound braking by remaining tire grip on the traction circle
      //     so heavy deceleration happens upright before turn-in and tapers smoothly near peak curvature.
      const aMaxBrake = resolveMaxBrakeDecelMps2(curRoadType, isWetRoad);
      const aGripTotal = Math.max(0.15, muNow) * CORNER_GRAVITY_MPS2;
      const aBrakeGrip = Math.sqrt(
        Math.max(0, aGripTotal * aGripTotal - latAccelNowCheck * latAccelNowCheck)
      );
      const emergencyOverspeedFloor =
        speed > vSafeNow * CORNER_EMERGENCY_OVERSPEED_MULT
          ? CORNER_EMERGENCY_DECEL_FLOOR_MPS2
          : 0;
      const effBrakeGrip = Math.max(aBrakeGrip, emergencyOverspeedFloor);

      // Smooth upright braking engagement: pedal right up to the braking marker (aReq >= aInit),
      // then apply decisive pre-apex braking rather than dragging brakes lightly 60m out.
      const aReqRaw = Math.max(0, aReqCorner);
      const aReqRampT = clamp((aReqRaw - aInit) / 0.35, 0, 1);
      const aReqSmooth = aReqRampT * aReqRampT * (3 - 2 * aReqRampT);
      const aReqCornerGated = Math.min(aMaxBrake, aReqRaw * aReqSmooth);
      const cornerBrakeDecel =
        !isPastApex || hasTighterUpcomingBend
          ? Math.min(aReqCornerGated, aMaxBrake, effBrakeGrip)
          : emergencyOverspeedFloor > 0
          ? Math.min(aMaxBrake, emergencyOverspeedFloor)
          : 0;

      const followOvershoot = speed - activeFollowLimit;
      const followBrakeDecel = Math.min(
        computeProgressiveBrakeDecelMps2(followOvershoot, aMaxBrake),
        effBrakeGrip
      );

      const brakeDecel = Math.min(aMaxBrake, Math.max(cornerBrakeDecel, followBrakeDecel));
      const brakeIntensity = aMaxBrake > 0 ? clamp(brakeDecel / aMaxBrake, 0, 1) : 0;

      this.brakeDecelOut[idx] = brakeDecel;
      rider.brakeIntensity = brakeIntensity;
      rider.isBraking = brakeIntensity > CORNER_COAST_BRAKE_THRESHOLD;

      // Pedal-strike lean clearance hysteresis gate (>25.0° enter, <23.5° exit) for 0W coasting
      const absPhysicsLeanRad = computeBikeLeanAngleRad(speed, nowEffKappa);
      const prevPedalStrike = this.pedalStrikeCoastById.get(rider.id) ?? false;
      let isPedalStrikeLean = false;
      if (riderGrade < 0.028 && speed > 5.6) {
        if (prevPedalStrike) {
          isPedalStrikeLean = stepPedalStrikeLeanGate(true, absPhysicsLeanRad);
        } else if (riderGrade < 0.02 && speed > 6.5) {
          isPedalStrikeLean = stepPedalStrikeLeanGate(false, absPhysicsLeanRad);
        }
      }
      this.pedalStrikeCoastById.set(rider.id, isPedalStrikeLean);
      rider.isCornerCoasting = isPedalStrikeLean;

      // 2E. Corner-Exit Surge State Machine (works identically in headless eval and 3D render):
      //     Arm while braking, coasting, or entering a real corner;
      //     fire an immediate post-apex power-on surge (1.8-3.5s) the moment the rider crosses the
      //     apex (d|κ|/ds <= 0) with brakes released and clear exit runway.
      if (rider.hasFinished) {
        rider.cornerInTurnArmed = false;
        rider.cornerExitSurgeTimerSec = 0;
        continue;
      }

      const absNowK = absNowEffKappa;
      const absAheadK = Math.abs(aheadEffKappa);
      const latAccelNow = absNowK * speed * speed;
      const isActivelyCornerBraking = rider.isBraking && brakeIntensity > 0.10;
      const isInCornerEntryLoad =
        Boolean(rider.isCornerCoasting) ||
        isActivelyCornerBraking ||
        (!isPastApex &&
          (latAccelNow >= 2.2 || (absRoadNow >= 0.018 && speed >= 6.5)));

      if (!rider.cornerInTurnArmed) {
        if (!Number.isFinite(rider.cornerPreEntrySpeedMps)) {
          rider.cornerPreEntrySpeedMps = speed;
        } else if (!isInCornerEntryLoad && !isPastApex && vCornerLimit > speed + 2.0) {
          const pre = rider.cornerPreEntrySpeedMps!;
          const tau = speed > pre ? 0.85 : 2.6;
          rider.cornerPreEntrySpeedMps = pre + (speed - pre) * (1 - Math.exp(-evalDt / tau));
        }
      }

      if (isInCornerEntryLoad) {
        if (!rider.cornerInTurnArmed) {
          rider.cornerInTurnArmed = true;
          rider.cornerPreEntrySpeedMps = Math.max(rider.cornerPreEntrySpeedMps ?? speed, speed);
          rider.cornerMinSpeedMps = speed;
          rider.cornerPeakLatAccelMps2 = latAccelNow;
        } else {
          rider.cornerMinSpeedMps = Math.min(rider.cornerMinSpeedMps ?? speed, speed);
          rider.cornerPeakLatAccelMps2 = Math.max(rider.cornerPeakLatAccelMps2 ?? 0, latAccelNow);
        }
        if (isActivelyCornerBraking || rider.isCornerCoasting || vSafeLimit <= speed + 0.05) {
          rider.cornerExitSurgeTimerSec = 0;
        }
      } else if (rider.cornerInTurnArmed) {
        const apexClearedNow =
          isPastApex && !hasTighterUpcomingBend && vSafeLimit >= speed + 0.05;
        const legacyUnwinding =
          absAheadK <= absNowK * 0.88 + 0.004 && latAccelNow < 3.6 && vSafeLimit > speed + 1.15;

        if (apexClearedNow || legacyUnwinding) {
          const entrySpeed = rider.cornerPreEntrySpeedMps ?? speed;
          const minSpeed = Math.min(rider.cornerMinSpeedMps ?? speed, speed);
          const speedLost = Math.max(0, entrySpeed - minSpeed);
          const speedDeficit = Math.max(0, entrySpeed - speed);
          const peakLatAccel = Math.max(rider.cornerPeakLatAccelMps2 ?? 0, latAccelNow);

          if (
            speedLost >= 0.55 ||
            (speedDeficit >= 0.55 && minSpeed < 14.0) ||
            peakLatAccel >= 2.8 ||
            (apexClearedNow && absRoadNow >= 0.018)
          ) {
            const targetExitSpeed =
              riderGrade < -0.025
                ? Math.max(speed + 1.8, Math.min(Math.max(entrySpeed, 14.5), 16.2))
                : Math.max(speed + 1.6, Math.min(Math.max(entrySpeed + 0.5, 12.2), 14.5));
            const effectiveIntensityScale = Math.max(speedLost, peakLatAccel * 0.25);
            const surgeDur = clamp(1.8 + effectiveIntensityScale * 0.35, 1.8, 3.5);
            rider.cornerExitTargetSpeedMps = targetExitSpeed;
            rider.cornerExitSurgeTimerSec = surgeDur;
            rider.cornerExitBoostTimerSec = Math.max(rider.cornerExitBoostTimerSec ?? 0, surgeDur);
          }

          rider.cornerInTurnArmed = false;
          rider.cornerMinSpeedMps = undefined;
          rider.cornerPeakLatAccelMps2 = undefined;
        } else {
          rider.cornerMinSpeedMps = Math.min(rider.cornerMinSpeedMps ?? speed, speed);
          rider.cornerPeakLatAccelMps2 = Math.max(rider.cornerPeakLatAccelMps2 ?? 0, latAccelNow);
        }
      }

      if ((rider.cornerExitSurgeTimerSec ?? 0) > 0) {
        const nextRem = Math.max(0, (rider.cornerExitSurgeTimerSec ?? 0) - evalDt);
        const targetExit = rider.cornerExitTargetSpeedMps ?? 99;
        if (
          rider.isCornerCoasting ||
          isActivelyCornerBraking ||
          vSafeLimit < speed - 0.15 ||
          speed >= targetExit - 0.20
        ) {
          rider.cornerExitSurgeTimerSec = 0;
          if (speed >= targetExit - 0.20) {
            rider.cornerPreEntrySpeedMps = speed;
          }
        } else {
          rider.cornerExitSurgeTimerSec = nextRem;
        }
      }
    }
  }
}
