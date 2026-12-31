/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  RiderState,
  PelotonGroup,
  TacticalRole,
  TeamOrder,
  PelotonChaseState,
  PacelineRotationState,
  SprintTrainCoordinatorState,
} from './types.ts';
export type { PelotonChaseState, PacelineRotationState };
import {
  updateChaseCoalitions,
  isRiderInActiveChasePaceline,
  isRiderActivelyChasing,
  computeDynamicChaseTargetSpeed,
  evaluateChaseCoalitionPhase,
  getLeashLimitSecondsForTerrain,
  getPanicPeelWPrimeRatio,
  CHASE_PHASE1_EXCEEDED_MIN_CP,
  CHASE_PHASE1_EXCEEDED_MAX_CP,
  CHASE_PHASE2_MIN_CP,
  CHASE_PHASE2_MAX_CP,
  CHASE_PHASE2_W_PRIME_ROTATE_RATIO,
  CHASE_PHASE3_MIN_CP,
  CHASE_PHASE3_MAX_CP,
} from './chaseCoalition.ts';
import { getActiveRoute } from './track.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';
import { TeamTacticsContextState } from './teamTactics.ts';
import {
  calculateDraftFollowWattage,
  calculateRequiredPowerForSpeed,
  calculateInstantaneousAcceleration,
  calculateAeroForce,
  calculateRollingResistanceForce,
  calculateGravityForce,
  calculateEffectiveCda,
  DRIVETRAIN_EFFICIENCY,
  BIKE_LENGTH,
} from './physics.ts';
export { BIKE_LENGTH };
import {
  advanceRaceCommentTime,
  tryClaimRaceComment,
  pickAndClaimRaceComment,
} from './commentCooldown.ts';
import { tryApplyDirectStatusEmoji } from './badgeCooldown.ts';
import {
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  formatGroupRidePullDuration,
  getGroupRideOrderMeta,
  updateGroupRideRegroupState,
} from './groupRide.ts';
import {
  CHAINGANG_BOTTOM_GRACE_MIN_DRAFT,
  computeChaingangBottomGraceDraftFloor,
  isChaingangField,
} from './chaingang.ts';
import { getEffectivePlayerLaneSide } from './playerLaneSide.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  getPhaseTrainerAssistScale,
  getSpeedElongationFactor,
  getHighSpeedWakeParams,
  getHighSpeedMoveUpCpRatio,
  isTenseInternalMoveUpAllowed,
} from './pelotonPositioningConfig.ts';
import { PACK_TUNING } from './packTuningConfig.ts';
import {
  HARMONY_HESITATION_THRESHOLD,
  createInitialRaceFormationState,
  stepRaceFormation,
  type RaceFormationRiderInput,
  type RaceFormationState,
  type RaceFormationUrgency,
} from './pacelineCoordinator.ts';

/**
 * Base distance (in meters) behind lead bike's rear tire to benefit from slipstream aerodynamic draft
 */
export const BASE_DRAFT_DISTANCE_METERS = 8.0;

/**
 * Maximum extended distance (in meters) behind lead bike's rear tire on fast downhills
 */
export const MAX_DRAFT_DISTANCE_METERS = 18.0;

/**
 * Maximum single-wheel draft benefit (32% drag reduction)
 */
export const MAX_SINGLE_WHEEL_DRAFT = 0.32;

/**
 * Realistic 3D metric aerodynamic wake & multi-rider peloton shelter constants
 */
export const REALISTIC_3D_WAKE_LENGTH_SCALE = 2.0;
export const REALISTIC_3D_MAX_GAP_M = 40.0;
export const REALISTIC_3D_TAPER_START_M = 31.0;
export const REALISTIC_3D_MAX_DRAFT = 0.78;
export const REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M = 0.38;
export const REALISTIC_3D_WAKE_SPREAD_PER_M = 0.036;
export const REALISTIC_3D_STACK_WEIGHT = 0.58;
export const REALISTIC_3D_PUSHER_BONUS = 0.025;
export const REALISTIC_3D_SMOOTH_RATE = 6.0;
export const REALISTIC_3D_WAKE_PEAK = 0.422;

/**
 * 3D soft wheel lock, acceleration-delta breakout blocking & gap-steal thresholds.
 */
export const WHEEL_LOCK_3D_LATERAL_M = 0.50;
export const WHEEL_LOCK_3D_LATERAL_RETAIN_M = 0.54;
export const WHEEL_LOCK_3D_HOLD_GAP_M = 0.34;
export const WHEEL_LOCK_3D_BLOCK_GAP_M = 0.72;
export const WHEEL_LOCK_3D_SOFT_TETHER_MAX_GAP_M = 1.65;
export const WHEEL_LOCK_3D_RETAIN_GAP_M = 2.15;
export const WHEEL_LOCK_3D_GAP_STEAL_M = 0.90; // Half a bike length open gap lets an overlapping front wheel chop in
export const WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2 = 0.18; // Natural pro surge threshold (~+150-200W at 45 km/h)
export const WHEEL_LOCK_3D_INSTANT_BREAKOUT_ACCEL_MPS2 = 0.32; // Immediate release on hard jump/sprint
export const WHEEL_LOCK_3D_SURGE_HOLD_SEC = 0.16; // Brief debounce so micro-ripples stay locked
export const WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS = 0.95; // Clear momentum overtaking differential (~3.4 km/h)
export const WHEEL_LOCK_3D_BREAKOUT_COOLDOWN_SEC = 1.4;
export const WHEEL_LOCK_3D_SWITCH_HYSTERESIS_M = 0.35; // Longitudinal margin required to switch off a still-valid locked wheel
export const WHEEL_LOCK_3D_MIN_DWELL_SEC = 0.50; // Minimum dwell before switching wheelLockLeaderId
export const WHEEL_LOCK_3D_PROTECT_TIEBREAK_M = 0.35; // Tie-break preference toward an eligible leader's protecting domestique

/** DS order IDs under which a human Career domestique is eligible for leader-seeking escort steering. */
export const ESCORT_DOMESTIQUE_DS_ORDER_IDS: ReadonlySet<string> = new Set([
  'protect-escort',
  'default-escort',
  'wait-35m-leader',
  'bridge-to-leader',
  'drop-back-protector',
]);

export function isEscortDomestiqueDsOrder(orderId: string | null | undefined): boolean {
  return typeof orderId === 'string' && ESCORT_DOMESTIQUE_DS_ORDER_IDS.has(orderId);
}

/**
 * Blocked Power Governor forward cone & lateral hitbox constants:
 * While a blocker sits within ~1.8m ahead of the front wheel and within +/-0.6m laterally,
 * applied wattage is capped to min(desiredWatts, wattsToMatchBlockerSpeed) to preserve W'.
 */
export const BLOCKED_POWER_CONE_AHEAD_M = 1.80;
export const BLOCKED_POWER_LATERAL_HITBOX_M = 0.60;

/**
 * Minimum crosswind wake skew (meters of lateral drift per meter of longitudinal gap)
 * before working pacelines shift from strict single-file into a gentle echelon stagger.
 */
export const CROSSWIND_ECHELON_MIN_SKEW = 0.035;
export const ROTATE_OFF_EMERGENCY_TIMEOUT_SEC = 25.0;
export const ROTATE_OFF_WIDE_LANE_M = 2.15;
export const ROTATE_OFF_CLIMB_LANE_M = 1.15;
/** Maximum riders allowed to roll past before a rotating-off rider looks to slot back in (caps big-group drops). */
export const ROTATE_OFF_MAX_DROP_POSITIONS = 5;
/** Uphill grade threshold (decimal) where riders switch to low-delta climbing rotation (slot behind next wheel). */
export const ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD = 0.035;
/** On climbs, slot cleanly behind the rider directly behind instead of dropping deep through the group. */
export const ROTATE_OFF_CLIMB_MAX_DROP_POSITIONS = 1;
/** Minimum lateral clearance (m) from workingLaneX before SWINGING_OFF transitions to DROPPING_BACK. */
export const ROTATE_OFF_LATERAL_CLEARANCE_M = 1.0;
/** Lateral tolerance (m) from workingLaneX for completing REJOINING -> WORKING_LINE. */
export const ROTATE_OFF_REJOIN_LATERAL_TOLERANCE_M = 0.2;
/** Required longitudinal gap (m) behind last working rider (bike length + buffer) before REJOINING. */
export const ROTATE_OFF_TAIL_CLEAR_BUFFER_M = 2.2;
/** Minimum lateral separation (m) above bike width where SWINGING_OFF/DROPPING_BACK riders are ignored in blocking/braking. */
export const ROTATE_OFF_ADJACENT_IGNORE_DX_M = 0.75;

/**
 * Converts wind speed (km/h) and signed crosswind projection (-1..+1) into
 * lateral wake skew (m per m of gap) shared between 3D aero wake and 3D paceline alignment.
 * Below 18 km/h effective crosswind, returns 0 so pacelines stay strictly single-file.
 */
export function computeCrosswindSkew(
  windSpeedKmh: number,
  crosswindProjection: number = 0
): number {
  if (!Number.isFinite(windSpeedKmh) || !Number.isFinite(crosswindProjection)) return 0;
  const effCrossKmh = Math.abs(windSpeedKmh * crosswindProjection);
  if (effCrossKmh < 18.0) return 0;
  const strength = Math.min(1.0, (effCrossKmh - 18.0) / 22.0);
  const sign = crosswindProjection >= 0 ? 1 : -1;
  return sign * (0.04 + 0.20 * strength);
}

/**
 * Projects a prevailing wind bearing (radians) onto the local course heading (radians)
 * so crosswind echelons appear only on exposed crosswind stretches and return to strict
 * single-file on calm, headwind, or tailwind roads.
 */
export function computeCourseCrosswindSkew(
  windSpeedKmh: number,
  roadHeadingRad: number,
  prevailingWindRad: number = 0.65
): number {
  if (!Number.isFinite(windSpeedKmh) || windSpeedKmh < 18.0) return 0;
  if (!Number.isFinite(roadHeadingRad)) return 0;
  const crossProj = Math.sin(prevailingWindRad - roadHeadingRad);
  return computeCrosswindSkew(windSpeedKmh, crossProj);
}

/**
 * Resolves the decisive peel-off side (-1 left, +1 right) away from the wind/working echelon
 * or opposite the working line relative to road center.
 */
export function resolveRotateOffSide(
  crosswindSkew: number = 0,
  workingLaneM: number = 0
): -1 | 1 {
  if (Number.isFinite(crosswindSkew) && Math.abs(crosswindSkew) >= CROSSWIND_ECHELON_MIN_SKEW) {
    // When crosswindSkew > 0, the sheltered echelon steps toward +lane (right),
    // so the open peel-off corridor opposite the working line is -1 (left), and vice versa.
    return crosswindSkew > 0 ? -1 : 1;
  }
  if (Number.isFinite(workingLaneM)) {
    if (workingLaneM > 0.26) return -1;
    if (workingLaneM < -0.26) return 1;
  }
  return 1;
}

export interface Realistic3DDraftOptions {
  dtSeconds?: number;
  crosswindSkew?: number;
  instant?: boolean;
}

export type UpdateAllRidersDraftOptions = Realistic3DDraftOptions;

/**
 * Calculates dynamic maximum aerodynamic drafting distance (meters) based on rider speed and road gradient.
 * Base distance is 8.0 meters on climbs and flats, dynamically scaling up to 18.0 meters on high-speed descents.
 */
export function calculateMaxDraftDistance(speedMps: number, gradient: number = 0): number {
  let dist = BASE_DRAFT_DISTANCE_METERS;

  // Speed scaling: wake length stretches as speed increases (> 8.0 m/s or ~29 km/h)
  if (speedMps > 8.0) {
    dist += (speedMps - 8.0) * 0.55;
  }

  // Downhill scaling: negative road gradient lengthens the aerodynamic low-pressure cone
  if (gradient < -0.01) {
    dist += Math.abs(gradient) * 60; // e.g., -0.08 gradient adds +4.8m
  }

  return Math.min(18.0, Math.max(8.0, dist));
}

/**
 * Calculates dynamic group split threshold (meters) based on speed and road gradient.
 * Widens from 8.5 meters on climbs/flats up to 16.0 meters on fast descents.
 */
export function calculateGroupSplitThreshold(speedMps: number, gradient: number = 0): number {
  const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
  let threshold = 8.5;
  if (gradient < -0.015) {
    // Negative gradient: descents naturally require larger safety gaps at 60-80 km/h
    threshold += Math.min(7.5, Math.abs(gradient) * 85);
  } else if (speedMps > 11.2) {
    // High flat/rolling speeds: elongated 50+ km/h ribbons span longer wheel-to-wheel spacing
    // without fracturing into false chase groups
    const speedElong = getSpeedElongationFactor(speedMps, gradient);
    const linearBoost = speedMps > 12.0 ? Math.min(4.0, (speedMps - 12.0) * 0.4) : 0;
    const ribbonBoost = speedElong * (elongCfg.maxFlatSplitThresholdM - 8.5);
    threshold += Math.max(linearBoost, ribbonBoost);
  }
  return Math.min(elongCfg.maxFlatSplitThresholdM, Math.max(8.5, threshold));
}

export interface PelotonGroupLookup {
  ridersRef: RiderState[];
  ridersLen: number;
  groupCount: number;
  riderById: Map<string, RiderState>;
  groupIdxByRiderId: Map<string, number>;
  groupIdxById: Map<string, number>;
  groupMemberSetByIdx: Set<string>[];
  groupRidersByIdx: RiderState[][];
  isTeamPelotonByIdx: boolean[];
  controllingTeamsCache: Map<number, { sig: number; teams: string[] }>;
  controllingPacersCache: Map<number, { sig: number; ids: Set<string> }>;
}

const RIDER_MAP_CACHE = new WeakMap<
  RiderState[],
  { len: number; first: RiderState | undefined; last: RiderState | undefined; map: Map<string, RiderState> }
>();

export function getRiderByIdMap(allRiders: RiderState[]): Map<string, RiderState> {
  const len = allRiders.length;
  const first = allRiders[0];
  const last = allRiders[len - 1];
  const cached = RIDER_MAP_CACHE.get(allRiders);
  if (cached && cached.len === len && cached.first === first && cached.last === last) {
    return cached.map;
  }
  const map = new Map<string, RiderState>();
  for (let i = 0; i < len; i++) {
    const r = allRiders[i];
    map.set(r.id, r);
  }
  RIDER_MAP_CACHE.set(allRiders, { len, first, last, map });
  return map;
}

const PELOTON_GROUP_LOOKUP_CACHE = new WeakMap<PelotonGroup[], PelotonGroupLookup>();

export function getPelotonGroupLookup(
  allRiders: RiderState[],
  groups: PelotonGroup[]
): PelotonGroupLookup {
  const cached = PELOTON_GROUP_LOOKUP_CACHE.get(groups);
  if (
    cached &&
    cached.ridersRef === allRiders &&
    cached.ridersLen === allRiders.length &&
    cached.groupCount === groups.length
  ) {
    return cached;
  }

  const riderById = getRiderByIdMap(allRiders);
  const groupIdxByRiderId = new Map<string, number>();
  const groupIdxById = new Map<string, number>();
  const groupMemberSetByIdx: Set<string>[] = new Array(groups.length);
  const groupRidersByIdx: RiderState[][] = new Array(groups.length);
  const isTeamPelotonByIdx: boolean[] = new Array(groups.length);

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    groupIdxById.set(g.id, gIdx);
    const memberSet = new Set<string>();
    const gRiders: RiderState[] = [];
    for (let k = 0; k < g.riderIds.length; k++) {
      const id = g.riderIds[k];
      memberSet.add(id);
      groupIdxByRiderId.set(id, gIdx);
      const r = riderById.get(id);
      if (r) gRiders.push(r);
    }
    groupMemberSetByIdx[gIdx] = memberSet;
    groupRidersByIdx[gIdx] = gRiders;
    isTeamPelotonByIdx[gIdx] = isTeamPelotonGroup(gRiders);
  }

  const lookup: PelotonGroupLookup = {
    ridersRef: allRiders,
    ridersLen: allRiders.length,
    groupCount: groups.length,
    riderById,
    groupIdxByRiderId,
    groupIdxById,
    groupMemberSetByIdx,
    groupRidersByIdx,
    isTeamPelotonByIdx,
    controllingTeamsCache: new Map(),
    controllingPacersCache: new Map(),
  };
  PELOTON_GROUP_LOOKUP_CACHE.set(groups, lookup);
  return lookup;
}

function isManuallyPacedPlayer(
  rider: Pick<RiderState, 'isPlayer' | 'isTrainerControlled' | 'controlMode'>
): boolean {
  return Boolean(rider.isPlayer && (rider.isTrainerControlled || rider.controlMode === 'manual'));
}

let draft3DCapacity = 256;
let draft3DSortedIndices = new Int32Array(256);
let draft3DDistScratch = new Float64Array(256);
let draft3DLaneScratch = new Float64Array(256);
let draft3DGroupFrontSpeedScratch = new Float64Array(256);
let draft3DWheelOwnerIdx = new Int32Array(256);
let draft3DStickyOwnerIdx = new Int32Array(256);
let draft3DStickyOwnerScore = new Float64Array(256);

function ensureDraft3DCapacity(needed: number): void {
  if (needed <= draft3DCapacity) return;
  let nextCap = draft3DCapacity;
  while (nextCap < needed) nextCap *= 2;
  draft3DSortedIndices = new Int32Array(nextCap);
  draft3DDistScratch = new Float64Array(nextCap);
  draft3DLaneScratch = new Float64Array(nextCap);
  draft3DGroupFrontSpeedScratch = new Float64Array(nextCap);
  draft3DWheelOwnerIdx = new Int32Array(nextCap);
  draft3DStickyOwnerIdx = new Int32Array(nextCap);
  draft3DStickyOwnerScore = new Float64Array(nextCap);
  draft3DCapacity = nextCap;
}

function sortDraft3DIndicesByDist(n: number): void {
  const indices = draft3DSortedIndices;
  const dists = draft3DDistScratch;
  for (let i = 1; i < n; i++) {
    const keyIdx = indices[i];
    const keyDist = dists[keyIdx];
    let j = i - 1;
    while (j >= 0 && dists[indices[j]] > keyDist) {
      indices[j + 1] = indices[j];
      j--;
    }
    indices[j + 1] = keyIdx;
  }
}

function populateGroupFrontSpeedScratch(riders: RiderState[], n: number): void {
  let gStart = 0;
  for (let r = 1; r <= n; r++) {
    const isSplit =
      r === n ||
      draft3DDistScratch[draft3DSortedIndices[r]] -
        draft3DDistScratch[draft3DSortedIndices[r - 1]] >
        10.0;
    if (!isSplit) continue;

    let activeFrontDist = draft3DDistScratch[draft3DSortedIndices[r - 1]];
    for (let k = r - 1; k >= gStart; k--) {
      const cand = riders[draft3DSortedIndices[k]];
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
      activeFrontDist = draft3DDistScratch[draft3DSortedIndices[k]];
      break;
    }

    let frontSpeed = -1;
    for (let k = r - 1; k >= gStart; k--) {
      const idx = draft3DSortedIndices[k];
      if (activeFrontDist - draft3DDistScratch[idx] > 5.0) break;
      const cand = riders[idx];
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
      const spd = Number.isFinite(cand.speed) ? cand.speed : 0;
      if (spd > frontSpeed) frontSpeed = spd;
    }
    if (frontSpeed < 0) {
      const fallback = riders[draft3DSortedIndices[r - 1]];
      frontSpeed = Number.isFinite(fallback.speed) ? fallback.speed : 0;
    }
    for (let k = gStart; k < r; k++) {
      draft3DGroupFrontSpeedScratch[k] = frontSpeed;
    }
    gStart = r;
  }
}

/**
 * Pure single-rider aerodynamic wake curve for 3D mode.
 * Shared between `computeRealistic3DDraft` and `PackPositioning3D` so 3D rider
 * positioning optimizes directly against the exact curve awarding draft savings.
 */
export function evalSingleRiderWake3D(
  gapM: number,
  dLatM: number,
  crosswindSkew = 0,
  lateralWidthScale = 1
): number {
  if (!Number.isFinite(gapM) || !Number.isFinite(dLatM)) return 0;
  if (gapM <= 0 || gapM > REALISTIC_3D_MAX_GAP_M) return 0;

  const clampedGap = gapM < 0.05 ? 0.05 : gapM;
  const shiftedLat = dLatM + clampedGap * crosswindSkew;
  const absLat = shiftedLat < 0 ? -shiftedLat : shiftedLat;
  const safeLatScale =
    Number.isFinite(lateralWidthScale) && lateralWidthScale > 0.25 ? lateralWidthScale : 1;
  const wakeHalfWidthM =
    (PACK_TUNING.wakeBaseHalfWidthM + PACK_TUNING.wakeSpreadPerM * clampedGap) *
    safeLatScale;
  if (absLat > wakeHalfWidthM * 2.6) return 0;

  const longGap = clampedGap / REALISTIC_3D_WAKE_LENGTH_SCALE;
  const rawLong =
    PACK_TUNING.wakePeak / (1 + 0.18 * longGap + 0.018 * longGap * longGap);
  const t =
    clampedGap <= REALISTIC_3D_TAPER_START_M
      ? 0
      : (clampedGap - REALISTIC_3D_TAPER_START_M) /
        (REALISTIC_3D_MAX_GAP_M - REALISTIC_3D_TAPER_START_M);
  const longWake = rawLong * (1 - t * t * (3 - 2 * t));
  const latNorm = absLat / wakeHalfWidthM;
  return longWake * Math.exp(-0.5 * latNorm * latNorm);
}

/**
 * Zero-GC metric aerodynamic wake & multi-rider peloton shelter solver for 3D mode.
 * Synchronizes directly with physical `lane3dM` and `dist3dM` coordinates from PackPositioning3D:
 *  - Narrow spreading wake cone (`0.36 + 0.065 * gapM` Gaussian half-width)
 *  - Wind-tunnel longitudinal wake curve with smooth zero-taper from 9.0m to 11.5m
 *  - Multi-rider multiplicative wake stacking (1.0x primary + 0.58x downstream wheels)
 *  - Lateral flanking peloton pocket shelter up to 0.78 hard cap when boxed inside a bunch
 *  - Subtle upstream wake-pressure pusher bonus (+2.5%) when tightly followed
 */
export function computeRealistic3DDraft(
  allRiders: RiderState[],
  options?: Realistic3DDraftOptions
): void {
  const n = allRiders.length;
  if (n === 0) return;

  ensureDraft3DCapacity(n);

  const crosswindSkew =
    typeof options?.crosswindSkew === 'number' && Number.isFinite(options.crosswindSkew)
      ? options.crosswindSkew
      : 0;
  const dt = options?.dtSeconds;
  const useSmoothing =
    !options?.instant && typeof dt === 'number' && Number.isFinite(dt) && dt > 0;
  const smoothAlpha = useSmoothing
    ? 1 - Math.exp(-REALISTIC_3D_SMOOTH_RATE * Math.max(0.001, Math.min(0.1, dt!)))
    : 1;

  for (let i = 0; i < n; i++) {
    const r = allRiders[i];
    draft3DSortedIndices[i] = i;
    draft3DDistScratch[i] =
      typeof r.dist3dM === 'number' && Number.isFinite(r.dist3dM)
        ? r.dist3dM
        : Number.isFinite(r.distance)
        ? r.distance
        : 0;
    draft3DLaneScratch[i] =
      typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
  }

  sortDraft3DIndicesByDist(n);

  const maxCenterScanM = Math.max(42.0, BIKE_LENGTH + REALISTIC_3D_MAX_GAP_M);
  const maxBehindPusherCenterM = BIKE_LENGTH + 0.85;

  for (let rank = 0; rank < n; rank++) {
    const selfIdx = draft3DSortedIndices[rank];
    const self = allRiders[selfIdx];
    const prevDraft = Number.isFinite(self.draftBenefit) ? self.draftBenefit : 0;

    if (self.hasFinished) {
      self.draftBenefit = useSmoothing ? prevDraft * (1 - smoothAlpha) : 0;
      continue;
    }

    if (self.botErgRacePackMode) {
      self.draftBenefit = 0;
      self.isInOutsideWind = false;
      continue;
    }

    const selfDist = draft3DDistScratch[selfIdx];
    const selfLane = draft3DLaneScratch[selfIdx];
    const selfSpeed = Number.isFinite(self.speed) ? self.speed : 0;
    const selfGrad = Number.isFinite(self.currentGradient) ? self.currentGradient : 0;
    // Speed-collimated wake: tightens lateral wake cone & extends longitudinal reach at high pace
    // so 50+ km/h pelotons strongly reward sitting inline on the wheel ahead (including inside sprint trains).
    const wakeParams = getHighSpeedWakeParams(selfSpeed, selfGrad);
    const wakeStretch = wakeParams.wakeStretch;
    const invWakeStretch = wakeParams.invWakeStretch;
    const wakeLatScale = wakeParams.lateralWidthScale;
    const maxFlankGapM = 5.5 * wakeStretch;

    let maxDirectWake = 0;
    let restExposure = 1.0;
    let leftFlank = 0;
    let rightFlank = 0;

    // 1. Upstream scan (sorted ascending by distance)
    for (let j = rank + 1; j < n; j++) {
      const otherIdx = draft3DSortedIndices[j];
      const dLong = draft3DDistScratch[otherIdx] - selfDist;
      if (dLong > maxCenterScanM) break;
      if (dLong < 1.0) continue;

      const other = allRiders[otherIdx];
      if (other.hasFinished || other.id === self.id) continue;

      const rawGap = dLong - BIKE_LENGTH;
      const gapM = rawGap < 0.05 ? 0.05 : rawGap;
      if (gapM > REALISTIC_3D_MAX_GAP_M) continue;

      const signedLatNoWind = draft3DLaneScratch[otherIdx] - selfLane;
      const signedLat = signedLatNoWind + gapM * crosswindSkew;
      const dLat = signedLat < 0 ? -signedLat : signedLat;
      const directWake = evalSingleRiderWake3D(
        gapM * invWakeStretch,
        signedLatNoWind,
        crosswindSkew,
        wakeLatScale
      );

      if (directWake > 1e-5) {
        if (directWake > maxDirectWake) {
          if (maxDirectWake > 0) {
            restExposure *= 1 - maxDirectWake * PACK_TUNING.wakeStackWeight;
          }
          maxDirectWake = directWake;
        } else {
          restExposure *= 1 - directWake * PACK_TUNING.wakeStackWeight;
        }
      }

      // Flanking pocket shields ahead-and-to-the-side
      if (rawGap >= 0.2 && gapM <= maxFlankGapM && dLat >= 0.65 && dLat <= 2.2) {
        const flankLongRaw = 1 - (gapM - 0.2) / Math.max(1.0, maxFlankGapM - 0.2);
        const flankLong = flankLongRaw < 0.15 ? 0.15 : flankLongRaw > 1.0 ? 1.0 : flankLongRaw;
        const flankLatRaw = 1 - (dLat - 0.65) / 1.55;
        const flankLat = flankLatRaw < 0.2 ? 0.2 : flankLatRaw > 1.0 ? 1.0 : flankLatRaw;
        const fStrength = flankLong * flankLat;
        if (signedLat < 0) {
          leftFlank = 1 - (1 - leftFlank) * (1 - 0.72 * fStrength);
        } else {
          rightFlank = 1 - (1 - rightFlank) * (1 - 0.72 * fStrength);
        }
      }
    }

    const airExposure = (1 - maxDirectWake) * restExposure;
    const frontalDraft = 1 - airExposure;
    let rawTarget = frontalDraft;

    // 2. Peloton pocket trapping when already shielded in front (>= 0.22),
    //    tapered gently at high speed so inline wheel-following dominates over wide side-shelter
    if (frontalDraft >= 0.22) {
      const gateRaw = (frontalDraft - 0.22) / 0.16;
      const frontalGate = gateRaw < 0 ? 0 : gateRaw > 1 ? 1 : gateRaw;
      const minFlank = leftFlank < rightFlank ? leftFlank : rightFlank;
      rawTarget +=
        frontalGate *
        wakeParams.flankShelterScale *
        (0.095 * leftFlank + 0.095 * rightFlank + 0.05 * minFlank);
    }

    // 2b. Smaller-framed riders tucked inside a pack's slipstream on fast descents experience
    //     deeper fractional wake envelopment (0 bonus solo or on flats/climbs; capped at 0.78).
    if (selfGrad < -0.025 && selfSpeed > 13.5 && rawTarget >= 0.20) {
      const riderWeightKg = Number.isFinite(self.weightKg) ? self.weightKg : 70;
      const lightFactor = Math.max(0, Math.min(1, (72 - riderWeightKg) / 16));
      if (lightFactor > 0) {
        const gradTerm = Math.min(1, (-selfGrad - 0.025) / 0.045);
        const spdTerm = Math.min(1, (selfSpeed - 13.5) / 8.0);
        const descentFactor = 0.65 * gradTerm + 0.35 * spdTerm;
        rawTarget += lightFactor * descentFactor * 0.095;
      }
    }

    // 3. Subtle upstream wake-pressure fill bonus from tightly tucked trailing rider
    for (let j = rank - 1; j >= 0; j--) {
      const otherIdx = draft3DSortedIndices[j];
      const behindLong = selfDist - draft3DDistScratch[otherIdx];
      if (behindLong > maxBehindPusherCenterM) break;
      if (behindLong < 1.1) continue;

      const other = allRiders[otherIdx];
      if (other.hasFinished || other.id === self.id) continue;

      const rawTrailing = behindLong - BIKE_LENGTH;
      const trailingGapM = rawTrailing < 0.05 ? 0.05 : rawTrailing;
      if (trailingGapM > 0.85) continue;

      const dLatBehind = Math.abs(
        selfLane + trailingGapM * crosswindSkew - draft3DLaneScratch[otherIdx]
      );
      if (dLatBehind <= 0.42) {
        rawTarget += REALISTIC_3D_PUSHER_BONUS;
        break;
      }
    }

    // 4. Draft vs. Freedom: riding outside the sheltered pack envelope in the open passing lane
    //    exposes the rider to full wind unless tucked directly behind a wheel (e.g. teammate/lead-out).
    let inOutsideWind = false;
    const hasPackEnv =
      typeof self.packEnvMinM === 'number' &&
      Number.isFinite(self.packEnvMinM) &&
      typeof self.packEnvMaxM === 'number' &&
      Number.isFinite(self.packEnvMaxM);
    if (
      hasPackEnv &&
      (selfLane < self.packEnvMinM! - 0.18 || selfLane > self.packEnvMaxM! + 0.18)
    ) {
      if (maxDirectWake < 0.24) {
        const outsideCap = PELOTON_POSITIONING_CONFIG.accordion.outsideWindDraftFloorCap;
        if (rawTarget > outsideCap) rawTarget = outsideCap;
        // Confirm rider is riding alongside a real pack (>= 2 nearby peers within +/-12m)
        let nearbyPeers = 0;
        for (let j = rank - 1; j >= 0 && nearbyPeers < 2; j--) {
          const pIdx = draft3DSortedIndices[j];
          if (selfDist - draft3DDistScratch[pIdx] > 12.0) break;
          if (!allRiders[pIdx].hasFinished) nearbyPeers++;
        }
        for (let j = rank + 1; j < n && nearbyPeers < 2; j++) {
          const pIdx = draft3DSortedIndices[j];
          if (draft3DDistScratch[pIdx] - selfDist > 12.0) break;
          if (!allRiders[pIdx].hasFinished) nearbyPeers++;
        }
        inOutsideWind = nearbyPeers >= 2 && rawTarget <= 0.22;
      }
    }
    self.isInOutsideWind = inOutsideWind;

    if (self.raceMode === 'group-ride' && self.chaingangPhase) {
      if (self.chaingangPhase === 'ADVANCING' && (self.chaingangSlot ?? 0) > 0) {
        // Rotating two-lane chaingang fast lane: align 40% cap with CROSSING_BOTTOM grace floor for zero drag jump on merge
        rawTarget = Math.min(rawTarget, CHAINGANG_BOTTOM_GRACE_MIN_DRAFT);
      }
      const bottomGraceFloor = computeChaingangBottomGraceDraftFloor(self, allRiders);
      if (bottomGraceFloor > rawTarget) {
        rawTarget = bottomGraceFloor;
      }
    }

    if (rawTarget > PACK_TUNING.maxDraft) rawTarget = PACK_TUNING.maxDraft;
    if (rawTarget < 0) rawTarget = 0;

    self.draftBenefit = useSmoothing
      ? prevDraft + (rawTarget - prevDraft) * smoothAlpha
      : rawTarget;
  }
}

/**
 * Zero-GC Pillar 5 "Accordion" Tax solver applied symmetrically to BOTH AI and human riders.
 * - Top `frontSafeRank` (~15-20) riders in a sizable pack (>= 12 riders) enjoy smooth pacing (`1.0`).
 * - Rear-third riders experience up to `+6%` surge aero drag (`accordion.maxSurgeDragMultiplier`)
 *   during sharp pack accelerations so moving up early visibly saves W'.
 * - Double-penalty guard: attenuates the multiplier inversely with recent `CorneringPhysicsSolver`
 *   corridor braking (`recentCornerBrakeSec` / `recentCornerBrakePeak`) so rear riders aren't
 *   double-penalized on flat corner exits.
 */
export function updatePelotonAccordionTax(
  riders: RiderState[],
  dtSeconds: number = 1 / 60
): void {
  const n = riders.length;
  if (n === 0) return;

  const dt = Math.max(1 / 240, Math.min(0.25, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const accCfg = PELOTON_POSITIONING_CONFIG.accordion;

  ensureDraft3DCapacity(n);

  let activeCount = 0;
  for (let i = 0; i < n; i++) {
    const r = riders[i];
    // Update corner-braking memory for double-penalty guard
    if (r.isBraking && (r.brakeIntensity ?? 0) > 0.08) {
      r.recentCornerBrakeSec = accCfg.cornerExitWindowSec;
      const bPeak = Math.min(1, r.brakeIntensity ?? 0);
      r.recentCornerBrakePeak = Math.max(r.recentCornerBrakePeak ?? 0, bPeak);
    } else if ((r.recentCornerBrakeSec ?? 0) > 0) {
      const nextRem = Math.max(0, (r.recentCornerBrakeSec ?? 0) - dt);
      r.recentCornerBrakeSec = nextRem;
      if (nextRem <= 0) r.recentCornerBrakePeak = 0;
    }
    r.accordionSurgeDragMultiplier = 1.0;

    if (!r.hasFinished) {
      draft3DSortedIndices[activeCount] = i;
      draft3DDistScratch[i] = Number.isFinite(r.distance) ? r.distance : 0;
      activeCount++;
    }
  }

  if (activeCount < accCfg.minPackSize) return;
  sortDraft3DIndicesByDist(activeCount);

  // Partition sorted active riders into contiguous groups (gap <= 10.0m)
  let start = 0;
  while (start < activeCount) {
    let end = start + 1;
    while (end < activeCount) {
      const prevIdx = draft3DSortedIndices[end - 1];
      const curIdx = draft3DSortedIndices[end];
      if (draft3DDistScratch[curIdx] - draft3DDistScratch[prevIdx] > 10.0) break;
      end++;
    }

    const size = end - start;
    if (size >= accCfg.minPackSize) {
      // Measure front-of-pack acceleration surge (top 5 riders)
      let frontAccelSum = 0;
      let frontSampleCount = 0;
      const topLimit = Math.min(5, size);
      for (let k = 0; k < topLimit; k++) {
        const idx = draft3DSortedIndices[end - 1 - k];
        const accel = riders[idx].lastAccelMps2 ?? 0;
        if (Number.isFinite(accel) && accel > 0) {
          frontAccelSum += accel;
        }
        frontSampleCount++;
      }
      const frontAccelMps2 = frontSampleCount > 0 ? frontAccelSum / frontSampleCount : 0;

      const safeFrontCount = Math.min(
        accCfg.frontSafeRank,
        Math.max(4, Math.floor(size * accCfg.rearStartFrac))
      );
      const rearSpan = Math.max(1, size - safeFrontCount);
      const lowAccel = accCfg.triggerAccelMps2 * 0.5;
      const accelSpan = Math.max(0.05, accCfg.triggerAccelMps2 * 1.5);

      for (let r = end - 1; r >= start; r--) {
        const rankFromFront = end - 1 - r;
        if (rankFromFront < safeFrontCount) continue;

        const rider = riders[draft3DSortedIndices[r]];
        const selfAccel = Number.isFinite(rider.lastAccelMps2) ? rider.lastAccelMps2! : 0;
        const effectiveSurgeAccel = Math.max(frontAccelMps2, selfAccel);
        if (effectiveSurgeAccel <= lowAccel) continue;

        const surgeIntensity = Math.max(
          0,
          Math.min(1, (effectiveSurgeAccel - lowAccel) / accelSpan)
        );
        const rearDepthFrac = Math.max(
          0,
          Math.min(1, (rankFromFront - safeFrontCount + 1) / rearSpan)
        );

        // Inverse scaling with recent corner braking prevents double-penalizing flat corner exits
        let brakeAttenuation = 1.0;
        if ((rider.recentCornerBrakeSec ?? 0) > 0) {
          const brakeFreshness = Math.max(
            0,
            Math.min(1, (rider.recentCornerBrakeSec ?? 0) / Math.max(0.5, accCfg.cornerExitWindowSec))
          );
          const brakeSeverity = Math.min(1, (rider.recentCornerBrakePeak ?? 0) * 1.35);
          brakeAttenuation = Math.max(0.22, 1 - 0.72 * brakeFreshness * brakeSeverity);
        }

        rider.accordionSurgeDragMultiplier =
          1 + accCfg.maxSurgeDragMultiplier * rearDepthFrac * surgeIntensity * brakeAttenuation;
      }
    }

    start = end;
  }
}

export function getRiderLateralMeters(
  rider: Pick<RiderState, 'lane3dM'>
): number {
  return typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM)
    ? rider.lane3dM
    : 0;
}

export function getPacelineWorkingLaneX(
  rider: Pick<RiderState, 'lane3dM' | 'pacelineWorkingLane3dM'>,
  targetRider?: Pick<RiderState, 'lane3dM' | 'pacelineLaneTargetM'> | null
): number {
  if (
    typeof rider.pacelineWorkingLane3dM === 'number' &&
    Number.isFinite(rider.pacelineWorkingLane3dM)
  ) {
    return rider.pacelineWorkingLane3dM;
  }
  if (targetRider) {
    if (typeof targetRider.lane3dM === 'number' && Number.isFinite(targetRider.lane3dM)) {
      return targetRider.lane3dM;
    }
    if (
      typeof targetRider.pacelineLaneTargetM === 'number' &&
      Number.isFinite(targetRider.pacelineLaneTargetM)
    ) {
      return targetRider.pacelineLaneTargetM;
    }
  }
  return 0;
}

export function getPacelineRotationState(
  rider: Pick<
    RiderState,
    | 'pacelineRotationState'
    | 'pacelinePhase'
    | 'playerRotateOffTimer'
    | 'rotatingTimer'
    | 'rotateOffStage'
    | 'lane3dM'
    | 'pacelineWorkingLane3dM'
    | 'raceFormationPhase'
  >
): PacelineRotationState {
  if (rider.raceFormationPhase === 'swinging_off') {
    const riderX = getRiderLateralMeters(rider);
    const workX =
      typeof rider.pacelineWorkingLane3dM === 'number' &&
      Number.isFinite(rider.pacelineWorkingLane3dM)
        ? rider.pacelineWorkingLane3dM
        : 0;
    if (
      Math.abs(riderX - workX) >= ROTATE_OFF_LATERAL_CLEARANCE_M ||
      (rider.rotatingTimer ?? 0) >= 0.55
    ) {
      return 'DROPPING_BACK';
    }
    return 'SWINGING_OFF';
  }
  if (
    rider.pacelinePhase === 'pulling' ||
    rider.pacelinePhase === 'following' ||
    rider.pacelinePhase === 'solo'
  ) {
    return 'WORKING_LINE';
  }
  if (
    rider.pacelineRotationState === 'SWINGING_OFF' ||
    rider.pacelineRotationState === 'DROPPING_BACK' ||
    rider.pacelineRotationState === 'REJOINING'
  ) {
    return rider.pacelineRotationState;
  }
  const isRotatingFlag =
    rider.pacelinePhase === 'rotating-off' ||
    (rider.playerRotateOffTimer ?? 0) > 0 ||
    (rider.rotatingTimer ?? 0) > 0;
  if (!isRotatingFlag) {
    return 'WORKING_LINE';
  }
  if (rider.rotateOffStage === 'tucking') {
    return 'REJOINING';
  }
  if (rider.rotateOffStage === 'braking' || rider.rotateOffStage === 'matching') {
    return 'DROPPING_BACK';
  }
  if (rider.rotateOffStage === 'swing-out') {
    return 'SWINGING_OFF';
  }
  const riderX = getRiderLateralMeters(rider);
  const workX =
    typeof rider.pacelineWorkingLane3dM === 'number' &&
    Number.isFinite(rider.pacelineWorkingLane3dM)
      ? rider.pacelineWorkingLane3dM
      : 0;
  if (
    Math.abs(riderX - workX) >= ROTATE_OFF_LATERAL_CLEARANCE_M ||
    (rider.rotatingTimer ?? 0) >= 0.45
  ) {
    return 'DROPPING_BACK';
  }
  return 'SWINGING_OFF';
}

export function isRiderInWorkingLine(
  rider: Pick<
    RiderState,
    | 'pacelineRotationState'
    | 'pacelinePhase'
    | 'playerRotateOffTimer'
    | 'rotatingTimer'
    | 'rotateOffStage'
    | 'lane3dM'
    | 'pacelineWorkingLane3dM'
    | 'raceFormationPhase'
  >
): boolean {
  return getPacelineRotationState(rider) === 'WORKING_LINE';
}

export function isRiderRotatingOff(
  rider: Pick<
    RiderState,
    | 'pacelineRotationState'
    | 'pacelinePhase'
    | 'playerRotateOffTimer'
    | 'rotatingTimer'
    | 'rotateOffStage'
    | 'lane3dM'
    | 'pacelineWorkingLane3dM'
    | 'raceFormationPhase'
  >
): boolean {
  return getPacelineRotationState(rider) !== 'WORKING_LINE';
}

export interface BlockedPowerGovernorOptions {
  /** Optional rolling-resistance coefficient lookup at a given course distance (m). */
  getCrrAtDistance?: (distanceMeters: number) => number;
  /** Optional override for forward cone distance ahead of front wheel (defaults to 1.80m). */
  forwardConeAheadM?: number;
  /** Optional override for lateral blocker hitbox half-width (defaults to 0.60m). */
  lateralHitboxM?: number;
  /** Simulation substep duration in seconds (for simDt-consistent urgency & hysteresis timers). */
  dtSeconds?: number;
  /** Current player team order so working/chasing user domestiques are classified as active-duty. */
  teamOrder?: TeamOrder;
  /** Optional road usable half-width callback at a given course distance (m). */
  getRoadHalfWidthAtDistance?: (distanceMeters: number) => number;
  /** When true, trainer-connected human riders use wheel-hold Auto Brake Feathering breakout thresholds. */
  playerAutoBrakeFeathering?: boolean;
}

/**
 * Classifies whether an AI rider is currently performing an active-duty team/domestique job
 * (working/pulling, chasing/bridging, sprint train, chase coalition, protecting a leader ahead,
 * or leading out) rather than passively sheltering in the draft.
 */
export function isRiderActiveDutyDomestique(
  rider: RiderState,
  teamOrder?: TeamOrder,
  allRiders?: RiderState[]
): boolean {
  if (
    rider.isPlayer ||
    rider.hasFinished ||
    rider.isBonked ||
    rider.isRecoveringWPrime ||
    rider.isPullOrderRecovering ||
    rider.targetRole === 'recover' ||
    isRiderRotatingOff(rider) ||
    rider.sprintTrainStatus === 'FORMING_TRAIN' ||
    rider.sprintTrainStatus === 'IN_TRAIN' ||
    rider.sprintTrainStatus === 'LAUNCHING' ||
    rider.sprintTrainStatus === 'WHEEL_SURFING' ||
    rider.sprintTrainStatus === 'PEELING_OFF' ||
    isRiderActivelyChasing(rider) ||
    rider.chaseStatus === 'PEELING_OFF'
  ) {
    return false;
  }

  // If a `protect-*` rider is cleanly seated on the leader's nose ([1.20m..4.00m] ahead),
  // suppress active-duty gutter filtering so they modulate smoothly for `tetheredTeammateId`
  // instead of swinging aggressively past the player into the outside gutter.
  if (rider.isHoldingLeaderNose) {
    return false;
  }

  // Protect-leader / lead-out domestiques: check nose-hold band vs filtering back up to leader
  if (
    rider.stageJob === 'protect-leader' ||
    rider.stageJob === 'protect-secondary' ||
    rider.stageJob === 'protect-third' ||
    rider.stageJob === 'lead-out'
  ) {
    if (allRiders && rider.team) {
      const targetLeaderRole =
        rider.stageJob === 'protect-leader'
          ? 'leader'
          : rider.stageJob === 'protect-secondary'
          ? 'secondary-leader'
          : rider.stageJob === 'protect-third'
          ? 'third-leader'
          : null;
      for (let i = 0; i < allRiders.length; i++) {
        const mate = allRiders[i];
        if (mate.id === rider.id || mate.hasFinished || mate.team !== rider.team) continue;
        const isTargetLeader =
          targetLeaderRole !== null
            ? mate.teamRole === targetLeaderRole
            : Boolean(mate.isProtectedSprinter || mate.teamRole === 'leader');
        if (isTargetLeader) {
          const aheadM = rider.distance - mate.distance;
          if (
            rider.stageJob !== 'lead-out' &&
            rider.targetRole !== 'pull' &&
            rider.targetRole !== 'bridge' &&
            aheadM >= TEAM_TACTICS_CONFIG.protect.noseHoldBandMinM &&
            aheadM <= TEAM_TACTICS_CONFIG.protect.noseHoldBandMaxM
          ) {
            return false;
          }
          // Only trigger outside gutter-rail filtering when genuinely dropped behind the leader (> 6.0 m),
          // not on routine pack shuffle around the leader's wheel.
          if (mate.distance - rider.distance > ACTIVE_DUTY_PROTECTOR_DROP_THRESHOLD_M) {
            return true;
          }
          break;
        }
      }
    } else if (rider.isMovingUp) {
      return true;
    }
  }

  if (rider.targetRole === 'pull' || rider.targetRole === 'bridge') {
    return true;
  }

  // User-team domestiques executing [2] Control (or legacy 'work') or [3] Chase (Panic Close)
  // stay active-duty while moving up through the pack, except reserved nose-holding protectors above.
  if (
    rider.isUserTeam &&
    rider.teamRole === 'domestique' &&
    rider.stageJob !== 'protect-leader' &&
    (teamOrder === 'control' || teamOrder === 'work' || teamOrder === 'chase')
  ) {
    return true;
  }

  return false;
}

/**
 * Zero-GC generalized teammate wheel-tether manager for the human player outside Sprint Trains.
 * - Acquires when tucked behind an eligible same-team rider within [1.65m..4.25m] center-to-center
 *   and <= 0.62m laterally.
 * - Holds with wide lateral tolerance (1.15m) so the player mirrors a teammate swinging out past traffic.
 * - Immediately drops if the teammate transitions to rotating-off or bonked, or if the player taps Left/Right.
 * - Applies a 0.75s re-acquire cooldown on the manually released teammate once back on Center (null).
 */
const TETHER_MAX_MATE_LAT_VEL_MPS = 0.85;
const TETHER_RELEASE_REACQUIRE_COOLDOWN_SEC = 1.5;
const forceCPassActiveRiders = new WeakSet<RiderState>();

/**
 * Updated by PackPositioning3D so updatePlayerTeammateTether never acquires
 * or retains a tether onto a teammate actively executing a Force C pass.
 */
export function setRiderForceCPassActive(rider: RiderState, active: boolean): void {
  if (active) {
    forceCPassActiveRiders.add(rider);
  } else {
    forceCPassActiveRiders.delete(rider);
  }
}

function isTeammateUnstableForTether(mate: RiderState): boolean {
  return Boolean(
    mate.activeDutyFilterActive ||
      (mate.surgeSlipTimerSec ?? 0) > 0 ||
      forceCPassActiveRiders.has(mate) ||
      Math.abs(mate.laneVel3dMps ?? 0) > TETHER_MAX_MATE_LAT_VEL_MPS
  );
}

/**
 * Arms the 1.5 s re-acquire cooldown on the player after a tether releases.
 */
export function triggerPlayerTetherReleaseCooldown(
  player: RiderState,
  releasedMateId: string | null
): void {
  if (releasedMateId) {
    player.tetherCooldownTeammateId = releasedMateId;
  }
  player.tetherReacquireCooldownSec = Math.max(
    player.tetherReacquireCooldownSec ?? 0,
    TETHER_RELEASE_REACQUIRE_COOLDOWN_SEC
  );
}

export function updatePlayerTeammateTether(
  riders: RiderState[],
  dtSeconds: number = 1 / 60
): void {
  const n = riders.length;
  if (n === 0) return;

  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const cfg = PELOTON_POSITIONING_CONFIG.teammateTether;

  let playerIdx = -1;
  for (let i = 0; i < n; i++) {
    if (riders[i].isPlayer) {
      playerIdx = i;
      break;
    }
  }
  if (playerIdx < 0) return;

  const player = riders[playerIdx];
  const activeManualSide = getEffectivePlayerLaneSide(player);
  const inActiveSprintTrain =
    player.sprintTrainStatus === 'FORMING_TRAIN' ||
    player.sprintTrainStatus === 'IN_TRAIN' ||
    player.sprintTrainStatus === 'LAUNCHING';
  const playerDisqualified =
    Boolean(player.hasFinished) ||
    isRiderRotatingOff(player) ||
    player.targetRole === 'attack' ||
    player.targetRole === 'bridge' ||
    player.targetRole === 'follow-attack' ||
    (player.targetRole === 'pull' && player.pacelinePhase !== 'following') ||
    Boolean(player.isMovingUp) ||
    (player.sprintElapsedSeconds ?? 0) > 0 ||
    inActiveSprintTrain ||
    activeManualSide !== null;

  if (playerDisqualified) {
    if (player.tetheredTeammateId) {
      triggerPlayerTetherReleaseCooldown(player, player.tetheredTeammateId);
      player.tetheredTeammateId = null;
      player.tetheredTeammateName = null;
    } else if (activeManualSide !== null && player.tetherCooldownTeammateId) {
      // Hold full cooldown until the player returns to Center (null)
      player.tetherReacquireCooldownSec = Math.max(
        cfg.reacquireCooldownSec,
        TETHER_RELEASE_REACQUIRE_COOLDOWN_SEC
      );
    }
    return;
  }

  // Back on Center (null): tick down re-acquire cooldown on manually released teammate
  if ((player.tetherReacquireCooldownSec ?? 0) > 0) {
    const nextCd = Math.max(0, (player.tetherReacquireCooldownSec ?? 0) - dt);
    player.tetherReacquireCooldownSec = nextCd;
    if (nextCd <= 0) {
      player.tetherCooldownTeammateId = null;
    }
  } else if (player.tetherCooldownTeammateId) {
    player.tetherCooldownTeammateId = null;
  }

  if (!player.team) {
    player.tetheredTeammateId = null;
    player.tetheredTeammateName = null;
    return;
  }

  const playerDist = Number.isFinite(player.distance) ? player.distance : 0;
  const playerLane =
    typeof player.lane3dM === 'number' && Number.isFinite(player.lane3dM) ? player.lane3dM : 0;

  // When an eligible human domestique is actively seeking their protected leader from behind/beside,
  // suppress tethering onto non-leader teammates so they don't hijack the rider away from their leader.
  let seekingProtectedLeaderId: string | null = null;
  const playerEligibleForEscortSeek =
    !player.isBonked &&
    !player.activeDutyFilterActive &&
    (player.surgeSlipTimerSec ?? 0) <= 0 &&
    !player.careerFreeRoleUnlocked &&
    (player.activeDomestiqueDsOrderId
      ? isEscortDomestiqueDsOrder(player.activeDomestiqueDsOrderId)
      : player.stageJob === 'protect-leader' ||
        player.stageJob === 'protect-secondary' ||
        player.stageJob === 'protect-third');
  if (playerEligibleForEscortSeek) {
    let protectedLeader: RiderState | null = null;
    if (player.careerProtectedLeaderId) {
      for (let i = 0; i < n; i++) {
        const cand = riders[i];
        if (cand.id === player.careerProtectedLeaderId && cand.team === player.team) {
          protectedLeader = cand;
          break;
        }
      }
    } else {
      const targetLeaderRole =
        player.stageJob === 'protect-leader'
          ? 'leader'
          : player.stageJob === 'protect-secondary'
          ? 'secondary-leader'
          : player.stageJob === 'protect-third'
          ? 'third-leader'
          : null;
      if (targetLeaderRole !== null) {
        for (let i = 0; i < n; i++) {
          const cand = riders[i];
          if (cand.id !== player.id && cand.team === player.team && cand.teamRole === targetLeaderRole) {
            protectedLeader = cand;
            break;
          }
        }
      }
    }
    if (
      protectedLeader &&
      !protectedLeader.hasFinished &&
      !isRiderRotatingOff(protectedLeader) &&
      protectedLeader.targetRole !== 'attack' &&
      (protectedLeader.sprintElapsedSeconds ?? 0) <= 0 &&
      (protectedLeader.attackCommitTimer ?? 0) <= 0
    ) {
      const leaderDist = Number.isFinite(protectedLeader.distance) ? protectedLeader.distance : 0;
      const signedLongToLeader = playerDist - leaderDist;
      if (signedLongToLeader >= -25.0 && signedLongToLeader < 0.4) {
        seekingProtectedLeaderId = protectedLeader.id;
      }
    }
  }

  // 1. Validate existing tether hold condition (immediately drop if teammate rotates off or bonks)
  if (player.tetheredTeammateId) {
    if (seekingProtectedLeaderId !== null && player.tetheredTeammateId !== seekingProtectedLeaderId) {
      triggerPlayerTetherReleaseCooldown(player, player.tetheredTeammateId);
      player.tetheredTeammateId = null;
      player.tetheredTeammateName = null;
    } else {
      let currentMate: RiderState | null = null;
      for (let i = 0; i < n; i++) {
        if (riders[i].id === player.tetheredTeammateId) {
          currentMate = riders[i];
          break;
        }
      }
      const mateInvalid =
        !currentMate ||
        currentMate.hasFinished ||
        currentMate.isBonked ||
        currentMate.team !== player.team ||
        isRiderRotatingOff(currentMate) ||
        currentMate.sprintTrainStatus === 'PEELING_OFF' ||
        currentMate.chaseStatus === 'PEELING_OFF' ||
        isTeammateUnstableForTether(currentMate);

      if (mateInvalid) {
        triggerPlayerTetherReleaseCooldown(player, player.tetheredTeammateId);
        player.tetheredTeammateId = null;
        player.tetheredTeammateName = null;
      } else {
        const mateDist = Number.isFinite(currentMate!.distance) ? currentMate!.distance : 0;
        const mateLane =
          typeof currentMate!.lane3dM === 'number' && Number.isFinite(currentMate!.lane3dM)
            ? currentMate!.lane3dM
            : 0;
        const ds = mateDist - playerDist;
        const dLat = Math.abs(mateLane - playerLane);
        if (ds < cfg.holdLongMinM || ds > cfg.holdLongMaxM || dLat > cfg.holdLatMaxM) {
          triggerPlayerTetherReleaseCooldown(player, player.tetheredTeammateId);
          player.tetheredTeammateId = null;
          player.tetheredTeammateName = null;
        } else {
          player.tetheredTeammateName = currentMate!.name;
          return;
        }
      }
    }
  }

  // Enforce 1.5s re-acquire cooldown after any tether release
  if ((player.tetherReacquireCooldownSec ?? 0) > 0) {
    player.tetheredTeammateId = null;
    player.tetheredTeammateName = null;
    return;
  }

  // 2. Acquire nearest eligible teammate directly ahead
  let bestMate: RiderState | null = null;
  let bestScore = Infinity;
  for (let i = 0; i < n; i++) {
    if (i === playerIdx) continue;
    const cand = riders[i];
    if (seekingProtectedLeaderId !== null && cand.id !== seekingProtectedLeaderId) {
      continue;
    }
    if (
      cand.hasFinished ||
      cand.isBonked ||
      cand.team !== player.team ||
      isRiderRotatingOff(cand) ||
      cand.sprintTrainStatus === 'PEELING_OFF' ||
      cand.chaseStatus === 'PEELING_OFF' ||
      isTeammateUnstableForTether(cand)
    ) {
      continue;
    }
    if (
      player.tetherCooldownTeammateId &&
      cand.id === player.tetherCooldownTeammateId &&
      (player.tetherReacquireCooldownSec ?? 0) > 0
    ) {
      continue;
    }
    const candDist = Number.isFinite(cand.distance) ? cand.distance : 0;
    const ds = candDist - playerDist;
    if (ds < cfg.acquireLongMinM || ds > cfg.acquireLongMaxM) continue;

    const candLane =
      typeof cand.lane3dM === 'number' && Number.isFinite(cand.lane3dM) ? cand.lane3dM : 0;
    const dLat = Math.abs(candLane - playerLane);
    if (dLat > cfg.acquireLatMaxM) continue;

    const score = ds + dLat * 2.5;
    if (score < bestScore) {
      bestScore = score;
      bestMate = cand;
    }
  }

  if (bestMate) {
    player.tetheredTeammateId = bestMate.id;
    player.tetheredTeammateName = bestMate.name;
  } else {
    player.tetheredTeammateId = null;
    player.tetheredTeammateName = null;
  }
}

/**
 * Zero-GC Blocked Power Governor (Zero W' in the Wheels) + Phase 1 Tactical Positioning:
 *  - Decouples pre-governed desired effort (`desiredPowerWatts` / `targetPower`) from applied wattage (`power`)
 *    and effective physiological wattage (`physioPowerWatts`).
 *  - Braking & speed-cap fatigue parity: braking riders (`brakeIntensity > 0.15`) get `physioPowerWatts = 0`;
 *    riders speed-capped by post-physics wheel-lock get `physioPowerWatts` capped to match speed without
 *    mutating `rider.power` (preserving breakout acceleration in `stepPhysics`).
 *  - Human Surge-to-Slip: sustained surplus (0.40s gate, 48W trainer / 35W manual) biases steering out into an
 *    open passing lane (never triggering against `tetheredTeammateId`). If truly boxed on both sides, clamps
 *    `power` & `physioPowerWatts` to blocked speed and flags `isBoxedIn = true`.
 *  - Active-Duty Domestique Unblocking: tracks simDt `blockedDurationSec`; after 0.70s latches a committed
 *    outside-filtering override (2.2s anti-ping-pong hysteresis + multi-domestique stagger).
 */
const SURGE_SLIP_CRUISING_MIN_SURPLUS_W = 90;
const SURGE_SLIP_CRUISING_SUSTAIN_SEC = 0.75;
const SURGE_SLIP_REARM_COOLDOWN_SEC = 2.5;
const SURGE_SLIP_SIDE_LOCK_SEC = 3.0;
const SURGE_SLIP_SIDE_LOCK_EDGE_UNLOCK_M = 0.55;

const ACTIVE_DUTY_PROTECTOR_DROP_THRESHOLD_M = 6.0;
const ACTIVE_DUTY_FILTER_MIN_DWELL_SEC = 4.0;
const ACTIVE_DUTY_FILTER_REARM_COOLDOWN_SEC = 2.5;
const ACTIVE_DUTY_EDGE_PASS_GAP_M = 0.85;

interface SurgeSlipMeta {
  cooldownSec: number;
  timeSinceLastSlipSec: number;
  lastSide: -1 | 0 | 1;
}

const surgeSlipMetaMap = new WeakMap<RiderState, SurgeSlipMeta>();

function getSurgeSlipMeta(rider: RiderState): SurgeSlipMeta {
  let meta = surgeSlipMetaMap.get(rider);
  if (!meta) {
    meta = {
      cooldownSec: 0,
      timeSinceLastSlipSec: Infinity,
      lastSide: 0,
    };
    surgeSlipMetaMap.set(rider, meta);
  }
  return meta;
}

interface ActiveDutyFilterMeta {
  lockedSide: -1 | 0 | 1;
  dwellSec: number;
  cooldownSec: number;
}

const activeDutyFilterMetaMap = new WeakMap<RiderState, ActiveDutyFilterMeta>();
const activeDutySideObsBuf = new Float64Array(24);

function getActiveDutyFilterMeta(rider: RiderState): ActiveDutyFilterMeta {
  let meta = activeDutyFilterMetaMap.get(rider);
  if (!meta) {
    meta = {
      lockedSide: 0,
      dwellSec: 0,
      cooldownSec: 0,
    };
    activeDutyFilterMetaMap.set(rider, meta);
  }
  return meta;
}

/**
 * Releases an active-duty filtering override with a cooldown so a blocked wall
 * bailout does not immediately re-arm the same stuck gutter push.
 */
export function triggerActiveDutyFilterCooldown(
  rider: RiderState,
  cooldownSec = ACTIVE_DUTY_FILTER_REARM_COOLDOWN_SEC
): void {
  const meta = getActiveDutyFilterMeta(rider);
  meta.lockedSide = 0;
  meta.dwellSec = 0;
  meta.cooldownSec = Math.max(meta.cooldownSec, cooldownSec);
}

/**
 * Zero-GC check: returns true if riders overlapping or immediately ahead leave
 * no >= minGapM clear corridor between selfLane and the road edge on `side`.
 */
function isActiveDutySideBlockedToEdge(
  riders: RiderState[],
  rank: number,
  n: number,
  selfDist: number,
  selfLane: number,
  side: -1 | 1,
  roadHalfW: number,
  minGapM: number
): boolean {
  let count = 0;
  const maxObs = activeDutySideObsBuf.length;
  for (let j = rank - 1; j >= 0 && count < maxObs; j--) {
    const pIdx = draft3DSortedIndices[j];
    if (selfDist - draft3DDistScratch[pIdx] > 1.55) break;
    const o = riders[pIdx];
    if (o.hasFinished || isRiderRotatingOff(o)) continue;
    const oLane = draft3DLaneScratch[pIdx];
    if (side < 0 ? oLane < selfLane - 0.10 : oLane > selfLane + 0.10) {
      activeDutySideObsBuf[count++] = oLane;
    }
  }
  for (let j = rank + 1; j < n && count < maxObs; j++) {
    const pIdx = draft3DSortedIndices[j];
    if (draft3DDistScratch[pIdx] - selfDist > 2.5) break;
    const o = riders[pIdx];
    if (o.hasFinished || isRiderRotatingOff(o)) continue;
    const oLane = draft3DLaneScratch[pIdx];
    if (side < 0 ? oLane < selfLane - 0.10 : oLane > selfLane + 0.10) {
      activeDutySideObsBuf[count++] = oLane;
    }
  }
  if (count === 0) return false;

  for (let i = 1; i < count; i++) {
    const val = activeDutySideObsBuf[i];
    const key = side * (val - selfLane);
    let k = i - 1;
    while (k >= 0 && side * (activeDutySideObsBuf[k] - selfLane) > key) {
      activeDutySideObsBuf[k + 1] = activeDutySideObsBuf[k];
      k--;
    }
    activeDutySideObsBuf[k + 1] = val;
  }

  let cursor = selfLane;
  const edgeLane = side < 0 ? -roadHalfW : roadHalfW;
  for (let i = 0; i < count; i++) {
    const obsLane = activeDutySideObsBuf[i];
    if (side * (obsLane - cursor) >= minGapM) {
      return false;
    }
    if (side * (obsLane - cursor) > 0) {
      cursor = obsLane;
    }
  }
  return side * (edgeLane - cursor) < minGapM;
}

/**
 * Rate-limits blocked-power governor roll-offs so riders ease off pedals smoothly over
 * ~0.8–1.2s instead of cliffing straight from 460W to 90W in a single tick.
 */
function easeBlockedPowerDown(
  currentPowerW: number,
  targetCapW: number,
  dt: number,
  criticalPowerW: number,
  isEmergencyBrake: boolean
): number {
  if (currentPowerW <= targetCapW) return currentPowerW;
  if (isEmergencyBrake || dt <= 0 || currentPowerW - targetCapW <= 18) {
    return targetCapW;
  }
  const tauSec = 0.60;
  const maxDropWps = Math.max(210, criticalPowerW * 0.72);
  const expDrop = (currentPowerW - targetCapW) * (1 - Math.exp(-dt / tauSec));
  const drop = Math.min(currentPowerW - targetCapW, expDrop, maxDropWps * dt);
  return Math.max(targetCapW, currentPowerW - drop);
}

export function applyBlockedPowerGovernor(
  riders: RiderState[],
  options?: BlockedPowerGovernorOptions
): void {
  const n = riders.length;
  if (n === 0) return;

  const dt = Math.max(
    1 / 240,
    Math.min(0.25, Number.isFinite(options?.dtSeconds) ? options!.dtSeconds! : 1 / 60)
  );
  const forwardConeAheadM = options?.forwardConeAheadM ?? PACK_TUNING.blockedConeAheadM;
  const lateralHitboxM = options?.lateralHitboxM ?? BLOCKED_POWER_LATERAL_HITBOX_M;
  const blockedCfg = PELOTON_POSITIONING_CONFIG.blocked;
  const dutyCfg = PELOTON_POSITIONING_CONFIG.activeDuty;

  // Update generalized human teammate tether first so Surge-to-Slip respects tetheredTeammateId
  updatePlayerTeammateTether(riders, dt);

  ensureDraft3DCapacity(n);

  for (let i = 0; i < n; i++) {
    const r = riders[i];
    draft3DSortedIndices[i] = i;
    draft3DDistScratch[i] = Number.isFinite(r.distance) ? r.distance : 0;
    draft3DLaneScratch[i] =
      typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
  }

  sortDraft3DIndicesByDist(n);
  populateGroupFrontSpeedScratch(riders, n);

  const maxScanCenterM = BIKE_LENGTH + forwardConeAheadM;

  for (let rank = 0; rank < n; rank++) {
    const selfIdx = draft3DSortedIndices[rank];
    const self = riders[selfIdx];
    const desiredWatts = Math.max(
      0,
      Number.isFinite(self.desiredPowerWatts)
        ? self.desiredPowerWatts!
        : Number.isFinite(self.targetPower)
        ? self.targetPower
        : self.power
    );
    if (!Number.isFinite(self.desiredPowerWatts)) {
      self.desiredPowerWatts = desiredWatts;
    }

    const isActiveDuty = isRiderActiveDutyDomestique(self, options?.teamOrder, riders);
    self.isActiveDutyDomestique = isActiveDuty;

    const isHardBraking = Boolean(
      self.isBraking && (self.brakeIntensity ?? 0) > blockedCfg.brakingZeroPhysioThreshold
    );

    if (
      self.hasFinished ||
      self.isCornerCoasting ||
      isHardBraking ||
      isRiderRotatingOff(self) ||
      (self.raceMode === 'group-ride' &&
        self.chaingangPhase !== undefined &&
        (!isManuallyPacedPlayer(self) ||
          self.chaingangPhase === 'CROSSING_TOP' ||
          self.chaingangPhase === 'CROSSING_BOTTOM')) ||
      self.sprintTrainStatus === 'PEELING_OFF' ||
      self.chaseStatus === 'PEELING_OFF' ||
      desiredWatts <= 0
    ) {
      self.isBlockedPowerGoverned = false;
      self.isBoxedIn = false;
      self.blockedByRiderId = null;
      self.trafficPushTaxWatts = 0;
      self.physioPowerWatts = isHardBraking || self.isCornerCoasting ? 0 : self.power;
      self.wasSpeedCappedByLock = false;
      self.speedCapMatchWatts = undefined;
      const slipMeta = surgeSlipMetaMap.get(self);
      if (slipMeta) {
        if (slipMeta.cooldownSec > 0) {
          slipMeta.cooldownSec = Math.max(0, slipMeta.cooldownSec - dt);
        }
        if (Number.isFinite(slipMeta.timeSinceLastSlipSec)) {
          slipMeta.timeSinceLastSlipSec += dt;
        }
      }
      self.surgeSlipSurplusSec = 0;
      self.surgeSlipSide = 0;
      self.surgeSlipTimerSec = 0;
      self.surgeSlipBlockerId = null;
      self.blockedDurationSec = Math.max(0, (self.blockedDurationSec ?? 0) - dt * dutyCfg.blockedDecayRate);
      if (!isActiveDuty) {
        self.activeDutyFilterActive = false;
        self.activeDutyFilterSide = 0;
        self.activeDutyFilterCommitSec = 0;
        self.activeDutyFilterBlockerId = null;
        self.activeDutyFilterStaggerIdx = 0;
      }
      continue;
    }

    const selfDist = draft3DDistScratch[selfIdx];
    const selfLane = draft3DLaneScratch[selfIdx];
    const roadHalfW = options?.getRoadHalfWidthAtDistance
      ? options.getRoadHalfWidthAtDistance(selfDist)
      : blockedCfg.roadUsableHalfWidthM;
    const crr = options?.getCrrAtDistance
      ? options.getCrrAtDistance(selfDist)
      : self.currentCrr;
    const totalMassKg = Math.max(45, (self.weightKg || 70) + (self.bikeWeightKg || 7.2));

    // Tick active-duty filtering commitment timer, 4.0s dwell lock, cooldown & check release gate
    const activeDutyMeta = getActiveDutyFilterMeta(self);
    if (!self.activeDutyFilterActive && activeDutyMeta.cooldownSec > 0) {
      activeDutyMeta.cooldownSec = Math.max(0, activeDutyMeta.cooldownSec - dt);
    }
    if (!isActiveDuty) {
      self.activeDutyFilterActive = false;
      self.activeDutyFilterSide = 0;
      self.activeDutyFilterCommitSec = 0;
      self.activeDutyFilterBlockerId = null;
      self.activeDutyFilterStaggerIdx = 0;
      activeDutyMeta.lockedSide = 0;
      activeDutyMeta.dwellSec = 0;
    } else if (self.activeDutyFilterActive) {
      if (activeDutyMeta.lockedSide === 0 && (self.activeDutyFilterSide ?? 0) !== 0) {
        activeDutyMeta.lockedSide = self.activeDutyFilterSide as -1 | 1;
        activeDutyMeta.dwellSec = 0;
      }
      activeDutyMeta.dwellSec += dt;
      // Strictly forbid mid-filter sign flips while locked
      if (
        activeDutyMeta.lockedSide !== 0 &&
        (self.activeDutyFilterSide ?? 0) === -activeDutyMeta.lockedSide
      ) {
        self.activeDutyFilterSide = activeDutyMeta.lockedSide;
      }
      const nextCommit = Math.max(0, (self.activeDutyFilterCommitSec ?? 0) - dt);
      self.activeDutyFilterCommitSec = nextCommit;
      if (nextCommit <= 0 && activeDutyMeta.dwellSec >= ACTIVE_DUTY_FILTER_MIN_DWELL_SEC) {
        let blockerCleared = true;
        let pathClearAhead = true;
        for (let j = rank - 1; j >= 0; j--) {
          const prevIdx = draft3DSortedIndices[j];
          if (selfDist - draft3DDistScratch[prevIdx] > dutyCfg.filterClearanceAheadM + 6.0) break;
          if (self.activeDutyFilterBlockerId && riders[prevIdx].id === self.activeDutyFilterBlockerId) {
            if (selfDist - draft3DDistScratch[prevIdx] < dutyCfg.filterClearanceAheadM) {
              blockerCleared = false;
            }
            break;
          }
        }
        for (let j = rank + 1; j < n; j++) {
          const fwdIdx = draft3DSortedIndices[j];
          const dz = draft3DDistScratch[fwdIdx] - selfDist;
          if (dz > dutyCfg.filterUnobstructedDistM) break;
          const fwd = riders[fwdIdx];
          if (self.activeDutyFilterBlockerId && fwd.id === self.activeDutyFilterBlockerId) {
            blockerCleared = false;
          }
          if (
            !fwd.hasFinished &&
            !isRiderRotatingOff(fwd) &&
            Math.abs(draft3DLaneScratch[fwdIdx] - selfLane) <= 0.66
          ) {
            pathClearAhead = false;
          }
        }
        if (blockerCleared || pathClearAhead) {
          self.activeDutyFilterActive = false;
          self.activeDutyFilterSide = 0;
          self.activeDutyFilterBlockerId = null;
          self.activeDutyFilterStaggerIdx = 0;
          self.blockedDurationSec = 0;
          activeDutyMeta.lockedSide = 0;
          activeDutyMeta.dwellSec = 0;
        }
      }
    } else {
      activeDutyMeta.lockedSide = 0;
      activeDutyMeta.dwellSec = 0;
    }

    const isActiveSprintTrainMember =
      self.sprintTrainStatus === 'FORMING_TRAIN' ||
      self.sprintTrainStatus === 'IN_TRAIN' ||
      self.sprintTrainStatus === 'WHEEL_SURFING';
    const isActiveChaseMember = isRiderActivelyChasing(self);
    const isActiveTrainFrontOrFiltering =
      (isActiveSprintTrainMember &&
        ((self.sprintTrainSlotIndex ?? -1) >= 0 ||
          (self.sprintTrainFilterSide ?? 0) !== 0 ||
          self.sprintTrainStatus === 'WHEEL_SURFING')) ||
      (isActiveChaseMember &&
        (self.chaseStatus === 'PACELINE_PULLING' ||
          self.chaseStatus === 'FILTERING' ||
          (self.chaseFilterSide ?? 0) !== 0));
    const isActivePushIntent =
      self.sprintTrainStatus === 'FORMING_TRAIN' ||
      self.sprintTrainStatus === 'IN_TRAIN' ||
      self.sprintTrainStatus === 'WHEEL_SURFING' ||
      self.sprintTrainStatus === 'LAUNCHING' ||
      isActiveChaseMember ||
      isActiveDuty ||
      self.targetRole === 'attack' ||
      self.targetRole === 'bridge' ||
      self.targetRole === 'follow-attack' ||
      self.targetRole === 'pull' ||
      Boolean(self.isMovingUp) ||
      self.pacelinePhase === 'pulling' ||
      (self.sprintTrainMicroSurgeTimer ?? 0) > 0 ||
      (self.isPlayer && getEffectivePlayerLaneSide(self) !== null);

    // Direct rear-wheel center cone (<= 0.36m): prevents teleporting straight through a tire.
    // Tight shoulder-rubbing seam (0.36m .. 0.66m): riders willing to sacrifice extra watts
    // can push through by paying a realistic Traffic Push-Through Wattage Tax.
    const directWheelLatM = Math.min(lateralHitboxM, 0.36);
    const seamScanLatM = Math.max(lateralHitboxM, 0.66);

    const selfGroupFrontSpeed = draft3DGroupFrontSpeedScratch[rank];

    let directMinMatchWatts = Infinity;
    let directBlockerId: string | null = null;
    let directBlockerLane = selfLane;
    let directBlockerIsOwnTrainAhead = false;
    let seamMinMatchWatts = Infinity;
    let seamBlockerId: string | null = null;
    let seamBlockerLane = selfLane;
    let seamTightestLatM = Infinity;
    let avoidMinMatchWatts = Infinity;
    let avoidBlockerId: string | null = null;
    let avoidBlockerLane = selfLane;

    let seamBlockerIsOwnTrainAhead = false;

    for (let j = rank + 1; j < n; j++) {
      const otherIdx = draft3DSortedIndices[j];
      const centerGap = draft3DDistScratch[otherIdx] - selfDist;
      if (centerGap > maxScanCenterM) break;
      if (centerGap < 0.35) continue;

      const other = riders[otherIdx];
      if (other.hasFinished || other.id === self.id) continue;
      if (self.pilotedLeaderId && other.id === self.pilotedLeaderId) continue;
      const isPeelingOrRotatingOther =
        isRiderRotatingOff(other) ||
        other.pacelinePhase === 'rotating-off' ||
        other.sprintTrainStatus === 'PEELING_OFF' ||
        other.chaseStatus === 'PEELING_OFF';
      const isFadingOther =
        Boolean(other.isBonked) ||
        (other.speed || 0) < selfGroupFrontSpeed - blockedCfg.fadingBlockerSpeedDeltaMps;
      const isExemptFromPowerClamp = isPeelingOrRotatingOther || isFadingOther;

      const latDiff = Math.abs(draft3DLaneScratch[otherIdx] - selfLane);
      if (latDiff > seamScanLatM) continue;

      const wheelGap = centerGap - BIKE_LENGTH;
      const signedClosingMps = (self.speed || 0) - (other.speed || 0);
      if (
        signedClosingMps <= -0.45 ||
        (signedClosingMps <= -0.10 && latDiff > directWheelLatM)
      ) {
        continue;
      }
      // Allow trailing sprint train riders in an active micro-surge to close gaps > 0.45m onto their lead-out wheel
      if (
        (self.sprintTrainMicroSurgeTimer ?? 0) > 0 &&
        self.followTargetId === other.id &&
        wheelGap > 0.45
      ) {
        continue;
      }

      const closingMps = Math.max(0, signedClosingMps);
      const closeTaperMps =
        wheelGap < 2.6 && closingMps > 0.08
          ? Math.min(0.45, ((2.6 - Math.max(0, wheelGap)) / 2.6) * closingMps * 0.65)
          : 0;
      const bumperCushionMps = wheelGap < 0.35 ? Math.min(0.45, (0.35 - wheelGap) * 0.8) : 0;
      const gapCushionMps = Math.max(bumperCushionMps, closeTaperMps);
      const otherSpeedMps = Math.max(1.4, other.speed || 0);
      const targetSpeedMps = Math.max(1.4, otherSpeedMps - gapCushionMps);

      let matchWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: self.speed,
        targetSpeedMps,
        totalMassKg,
        gradient: self.currentGradient ?? 0,
        cdaBase: self.cdaBase,
        draftReduction: self.draftBenefit,
        posture: self.posture,
        crr,
        accelTimeConstantSec: 2.0,
      });
      // Never cliff straight-road pack riding down to 0W behind a moving non-hard-braking wheel:
      // maintain a realistic pedaling-in-the-wheels floor anchored to steady-state holding wattage.
      const otherHardBraking = Boolean(
        other.isBraking && (other.brakeIntensity ?? 0) > blockedCfg.brakingZeroPhysioThreshold
      );
      if (otherSpeedMps >= 4.0 && !otherHardBraking && !isHardBraking) {
        const steadyHoldWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: otherSpeedMps,
          targetSpeedMps: otherSpeedMps,
          totalMassKg,
          gradient: self.currentGradient ?? 0,
          cdaBase: self.cdaBase,
          draftReduction: self.draftBenefit,
          posture: self.posture,
          crr,
          accelTimeConstantSec: 2.0,
        });
        const straightFloorWatts = Math.min(
          desiredWatts,
          Math.min(self.criticalPower * 0.72, steadyHoldWatts * 0.65)
        );
        if (matchWatts < straightFloorWatts) {
          matchWatts = straightFloorWatts;
        }
      }

      const isSameActiveTrainHigherSlot =
        isActiveSprintTrainMember &&
        Boolean(self.sprintTrainTeam && other.sprintTrainTeam === self.sprintTrainTeam) &&
        (other.sprintTrainStatus === 'FORMING_TRAIN' || other.sprintTrainStatus === 'IN_TRAIN') &&
        typeof self.sprintTrainSlotIndex === 'number' &&
        typeof other.sprintTrainSlotIndex === 'number' &&
        self.sprintTrainSlotIndex > 0 &&
        other.sprintTrainSlotIndex >= 0 &&
        other.sprintTrainSlotIndex < self.sprintTrainSlotIndex;
      const isSameActiveChaseHigherSlot =
        isRiderInActiveChasePaceline(self) &&
        isRiderInActiveChasePaceline(other) &&
        typeof self.chaseSlotIndex === 'number' &&
        typeof other.chaseSlotIndex === 'number' &&
        self.chaseSlotIndex > 0 &&
        other.chaseSlotIndex >= 0 &&
        other.chaseSlotIndex < self.chaseSlotIndex;
      const isOwnTrainAhead =
        (isActiveSprintTrainMember && self.followTargetId === other.id) ||
        isSameActiveTrainHigherSlot ||
        (isActiveChaseMember && self.followTargetId === other.id) ||
        isSameActiveChaseHigherSlot;
      const isFormingPassingOwnTeammate =
        ((self.sprintTrainStatus === 'FORMING_TRAIN' &&
          Boolean(self.team && other.team === self.team)) ||
          self.chaseStatus === 'FILTERING') &&
        !isOwnTrainAhead &&
        latDiff > directWheelLatM;
      if (isFormingPassingOwnTeammate) {
        continue;
      }

      const isTrailingTrainVsIntruder =
        (isActiveSprintTrainMember &&
          ((self.sprintTrainSlotIndex ?? -1) > 0 || self.sprintTrainStatus === 'WHEEL_SURFING') &&
          !isOwnTrainAhead &&
          !(self.team && other.team === self.team)) ||
        (isRiderInActiveChasePaceline(self) &&
          (self.chaseSlotIndex ?? -1) > 0 &&
          !isOwnTrainAhead &&
          !isRiderInActiveChasePaceline(other));
      let hasNearbyAheadTrainTeammate = false;
      if (isTrailingTrainVsIntruder) {
        const aheadMateScanM = BIKE_LENGTH + 7.5;
        for (let k = j + 1; k < n; k++) {
          const candIdx = draft3DSortedIndices[k];
          const candGap = draft3DDistScratch[candIdx] - selfDist;
          if (candGap > aheadMateScanM) break;
          const cand = riders[candIdx];
          if (
            cand.id === self.followTargetId ||
            (Boolean(self.sprintTrainTeam && cand.sprintTrainTeam === self.sprintTrainTeam) &&
              typeof cand.sprintTrainSlotIndex === 'number' &&
              cand.sprintTrainSlotIndex >= 0 &&
              cand.sprintTrainSlotIndex < (self.sprintTrainSlotIndex ?? 0)) ||
            (isRiderInActiveChasePaceline(self) &&
              isRiderInActiveChasePaceline(cand) &&
              typeof cand.chaseSlotIndex === 'number' &&
              cand.chaseSlotIndex >= 0 &&
              cand.chaseSlotIndex < (self.chaseSlotIndex ?? 0))
          ) {
            hasNearbyAheadTrainTeammate = true;
            break;
          }
        }
      }
      // If a non-teammate intruder gets bumped directly into the gap between a trailing train/chase rider and their
      // nearby ahead paceline mate (< 7.5m gap), OR a FORMING_TRAIN rider is slipping through slower traffic into
      // formation, route through the lightweight push-through seam rather than slamming brakes.
      const isFormingPassingRivalTraffic =
        self.sprintTrainStatus === 'FORMING_TRAIN' &&
        !isOwnTrainAhead &&
        !(self.team && other.team === self.team);
      const isTrainSlot0PilotAvoid =
        isActiveSprintTrainMember &&
        (self.sprintTrainSlotIndex ?? -1) === 0 &&
        !isOwnTrainAhead &&
        !(self.team && other.team === self.team) &&
        (Boolean(self.sprintTrainPilotAvoiding) || latDiff > 0.14 || wheelGap > 0.45);
      const isActiveDutySlicingPastTraffic =
        Boolean(self.activeDutyFilterActive) &&
        !isOwnTrainAhead &&
        self.followTargetId !== other.id;
      const pilotAvoidDirectLatM = Math.min(
        directWheelLatM,
        self.sprintTrainPilotAvoiding
          ? Math.min(0.10, TEAM_TACTICS_CONFIG.dynamicSnakeTrain.pilotActiveAvoidDirectLatM)
          : TEAM_TACTICS_CONFIG.dynamicSnakeTrain.pilotActiveAvoidDirectLatM
      );
      const effectiveDirectLatM = isTrailingTrainVsIntruder
        ? hasNearbyAheadTrainTeammate && wheelGap > 0.08
          ? 0.0
          : Math.min(directWheelLatM, 0.18)
        : isTrainSlot0PilotAvoid
        ? pilotAvoidDirectLatM
        : isFormingPassingRivalTraffic
        ? Math.min(directWheelLatM, 0.12)
        : isActiveDutySlicingPastTraffic
        ? Math.min(directWheelLatM, 0.18)
        : directWheelLatM;

      if (latDiff <= effectiveDirectLatM || (isOwnTrainAhead && latDiff <= lateralHitboxM)) {
        if (!isExemptFromPowerClamp && matchWatts < directMinMatchWatts) {
          directMinMatchWatts = matchWatts;
          directBlockerId = other.id;
          directBlockerLane = draft3DLaneScratch[otherIdx];
          directBlockerIsOwnTrainAhead = isOwnTrainAhead;
        }
        if (matchWatts < avoidMinMatchWatts) {
          avoidMinMatchWatts = matchWatts;
          avoidBlockerId = other.id;
          avoidBlockerLane = draft3DLaneScratch[otherIdx];
        }
      } else if (latDiff <= seamScanLatM && centerGap >= 1.15) {
        if (!isExemptFromPowerClamp) {
          if (matchWatts < seamMinMatchWatts) {
            seamMinMatchWatts = matchWatts;
            seamBlockerId = other.id;
            seamBlockerLane = draft3DLaneScratch[otherIdx];
            seamTightestLatM = Math.max(latDiff, effectiveDirectLatM + 0.04);
            seamBlockerIsOwnTrainAhead = isOwnTrainAhead;
          } else if (latDiff < seamTightestLatM && matchWatts < desiredWatts) {
            seamTightestLatM = Math.max(latDiff, effectiveDirectLatM + 0.04);
          }
        }
        if (
          (isFadingOther ||
            other.sprintTrainStatus === 'PEELING_OFF' ||
            other.chaseStatus === 'PEELING_OFF') &&
          matchWatts < avoidMinMatchWatts
        ) {
          avoidMinMatchWatts = matchWatts;
          avoidBlockerId = other.id;
          avoidBlockerLane = draft3DLaneScratch[otherIdx];
        }
      }
    }

    // --- Pillar 1 (Universal Pass-First): Zero-GC Lateral Escape Probe & Pass-Around Steering ---
    // Applies to ALL riders (AI, AI-sim player, manual/trainer player): whenever desiredWatts > matchWatts
    // behind a slower wheel and a passable lateral seam (>= surgeSlipBoxedLatGapM = 0.62m) exists on either
    // side, keep drive power unclamped and immediately steer laterally around the blocker instead of
    // preemptively clamping power to matchWatts. Govern/ease off ONLY when truly walled in on both sides.
    let leftOpen = true;
    let rightOpen = true;
    let hasOpenEscape = true;
    let leftNearCongestion = 0;
    let rightNearCongestion = 0;
    let playerBlockedByTetheredMate = false;
    let blockedByOwnFollowTarget = false;
    const hasForwardBlock =
      (directBlockerId !== null && directMinMatchWatts < desiredWatts) ||
      (seamBlockerId !== null && seamMinMatchWatts < desiredWatts);
    const hasAvoidBlock =
      hasForwardBlock || (avoidBlockerId !== null && avoidMinMatchWatts < desiredWatts);

    const primaryBlockerId = directBlockerId ?? seamBlockerId ?? avoidBlockerId;
    const primaryBlockerLane =
      directBlockerId !== null
        ? directBlockerLane
        : seamBlockerId !== null
        ? seamBlockerLane
        : avoidBlockerLane;
    const primaryMatchWatts =
      directBlockerId !== null
        ? directMinMatchWatts
        : seamBlockerId !== null
        ? seamMinMatchWatts
        : avoidMinMatchWatts;
    const primaryIsOwnTrainAhead =
      directBlockerId !== null
        ? directBlockerIsOwnTrainAhead
        : seamBlockerId !== null
        ? seamBlockerIsOwnTrainAhead
        : false;

    const isAttacking =
      self.targetRole === 'attack' ||
      (self.attackCommitTimer ?? 0) > 0;
    const isSprinting =
      (self.sprintElapsedSeconds ?? 0) > 0 ||
      self.sprintTrainStatus === 'LAUNCHING';
    const isActivelyChasing =
      self.targetRole === 'bridge' ||
      self.targetRole === 'follow-attack' ||
      (self.chaseCommitTimer ?? 0) > 0 ||
      isActiveChaseMember;
    const isSprintingOrLaunching =
      isSprinting ||
      self.targetRole === 'attack';
    const isDirectWattPlayer = Boolean(
      self.isPlayer && (self.isTrainerControlled || self.controlMode === 'manual')
    );
    const isCruisingDraftRider =
      !isDirectWattPlayer &&
      (self.targetRole === 'draft' ||
        self.targetRole === 'recover' ||
        (self.isPlayer && self.targetRole === 'auto')) &&
      !isAttacking &&
      !isSprinting &&
      !self.isMovingUp &&
      !isActivePushIntent &&
      !isActivelyChasing;
    const isHumanAutoPassiveDraft = Boolean(
      self.isPlayer &&
        !self.isTrainerControlled &&
        self.controlMode === 'tactical' &&
        !isAttacking &&
        !isSprinting &&
        !self.isMovingUp &&
        !isActivePushIntent &&
        !isActivelyChasing &&
        self.targetRole !== 'pull' &&
        self.pacelinePhase !== 'pulling'
    );

    // Tick universal Pass-First lateral slip timer, re-arm cooldown, and same-side lock metadata
    const slipMeta = getSurgeSlipMeta(self);
    if (slipMeta.cooldownSec > 0) {
      slipMeta.cooldownSec = Math.max(0, slipMeta.cooldownSec - dt);
    }
    if (Number.isFinite(slipMeta.timeSinceLastSlipSec)) {
      slipMeta.timeSinceLastSlipSec += dt;
    }
    const prevSlipTimer = self.surgeSlipTimerSec ?? 0;
    let nextSlipTimer = Math.max(0, prevSlipTimer - dt);
    const manualSideActive = self.isPlayer && getEffectivePlayerLaneSide(self) !== null;
    // Prevent mid-overtake snap-back into the blocker's wheel: while a surging human player is
    // still clearing surgeSlipBlockerId and holding surging wattage, keep the passing lane active
    // until they actually clear past the blocker or ease off the pedals.
    if (
      self.isPlayer &&
      !isHumanAutoPassiveDraft &&
      !manualSideActive &&
      prevSlipTimer > 0 &&
      (self.surgeSlipSide ?? 0) !== 0 &&
      self.surgeSlipBlockerId
    ) {
      const holdSurplusW = self.isTrainerControlled
        ? blockedCfg.surgeSlipMinSurplusTrainerW
        : blockedCfg.surgeSlipMinSurplusManualW;
      let slipBlocker: RiderState | null = null;
      let slipBlockerDist = 0;
      for (let j = rank + 1; j < n; j++) {
        const bIdx = draft3DSortedIndices[j];
        const dz = draft3DDistScratch[bIdx] - selfDist;
        if (dz > 4.5) break;
        if (riders[bIdx].id === self.surgeSlipBlockerId) {
          slipBlocker = riders[bIdx];
          slipBlockerDist = draft3DDistScratch[bIdx];
          break;
        }
      }
      if (!slipBlocker) {
        for (let j = rank - 1; j >= 0; j--) {
          const bIdx = draft3DSortedIndices[j];
          const dz = selfDist - draft3DDistScratch[bIdx];
          if (dz > 0.5) break;
          if (riders[bIdx].id === self.surgeSlipBlockerId) {
            slipBlocker = riders[bIdx];
            slipBlockerDist = draft3DDistScratch[bIdx];
            break;
          }
        }
      }
      if (slipBlocker && !slipBlocker.hasFinished) {
        const dzToBlocker = slipBlockerDist - selfDist;
        const blockerRefW = Number.isFinite(slipBlocker.power) ? slipBlocker.power : 0;
        const stillSurgingPast =
          desiredWatts >= blockerRefW + holdSurplusW ||
          (self.speed > slipBlocker.speed + 0.12 &&
            desiredWatts >= blockerRefW + holdSurplusW * 0.5);
        if (dzToBlocker >= -0.35 && dzToBlocker <= 4.5 && stillSurgingPast) {
          nextSlipTimer = Math.max(nextSlipTimer, 0.35);
        }
      }
    }
    self.surgeSlipTimerSec = nextSlipTimer;
    if (nextSlipTimer > 0 && (self.surgeSlipSide ?? 0) !== 0) {
      slipMeta.lastSide = self.surgeSlipSide as -1 | 1;
      slipMeta.timeSinceLastSlipSec = 0;
    }
    if (nextSlipTimer <= 0) {
      if (prevSlipTimer > 0 && !isSprinting && !isAttacking) {
        slipMeta.cooldownSec = self.isPlayer
          ? blockedCfg.surgeSlipPlayerRearmCooldownSec
          : SURGE_SLIP_REARM_COOLDOWN_SEC;
      }
      self.surgeSlipSide = 0;
      self.surgeSlipBlockerId = null;
    }
    const isTrainAnchorAligning =
      self.sprintTrainStatus === 'FORMING_TRAIN' &&
      Boolean(self.sprintTrainAnchorId && self.sprintTrainAnchorId === self.id);
    const isLockedTrainOrChaseFollower =
      !isTrainAnchorAligning &&
      ((isActiveSprintTrainMember && (self.sprintTrainSlotIndex ?? -1) > 0) ||
        (isActiveChaseMember && (self.chaseSlotIndex ?? -1) > 0));
    const isTrainSlot0Pilot =
      isActiveSprintTrainMember && (self.sprintTrainSlotIndex ?? -1) === 0;

    if (hasAvoidBlock && primaryBlockerId !== null) {
      const trainerFeatherHoldActive = Boolean(
        self.isPlayer && self.isTrainerControlled && options?.playerAutoBrakeFeathering
      );
      const playerSurplusAbovePrimaryW = desiredWatts - primaryMatchWatts;
      const playerBreakoutSurplusW = trainerFeatherHoldActive
        ? blockedCfg.surgeSlipMinSurplusTrainerFeatherW
        : self.isTrainerControlled
        ? blockedCfg.surgeSlipMinSurplusTrainerW
        : blockedCfg.surgeSlipMinSurplusManualW;
      const isPlayerBreakingOut =
        self.isPlayer &&
        !isHumanAutoPassiveDraft &&
        playerSurplusAbovePrimaryW >= playerBreakoutSurplusW;
      playerBlockedByTetheredMate = Boolean(
        self.isPlayer &&
          self.tetheredTeammateId &&
          primaryBlockerId === self.tetheredTeammateId
      );
      const isHighSurplusEscape = playerSurplusAbovePrimaryW >= 180;
      const isPassiveFollowRole =
        !isActivePushIntent &&
        !isSprintingOrLaunching &&
        !isHighSurplusEscape &&
        !isPlayerBreakingOut;
      blockedByOwnFollowTarget = Boolean(
        (primaryIsOwnTrainAhead && !isTrainAnchorAligning && !isSprintingOrLaunching && !isHighSurplusEscape) ||
          playerBlockedByTetheredMate ||
          (isPassiveFollowRole && self.followTargetId && primaryBlockerId === self.followTargetId)
      );

      const maxEscapeLane = Math.max(0.5, roadHalfW - blockedCfg.escapeEdgeMarginM);
      const minLatClearM = blockedCfg.surgeSlipBoxedLatGapM;

      // Exact zero-GC nearest-wall scan of genuinely alongside peers ([-1.55m .. +2.50m]):
      // only bikes longitudinally overlapping our frame (excluding primaryBlockerId itself)
      // and positioned outside primaryBlockerLane form a side-by-side boxing wall.
      let nearestLeftWall = -Infinity;
      let nearestRightWall = Infinity;
      for (let j = rank - 1; j >= 0; j--) {
        const pIdx = draft3DSortedIndices[j];
        if (selfDist - draft3DDistScratch[pIdx] > 1.55) break;
        const peer = riders[pIdx];
        if (
          peer.id === primaryBlockerId ||
          peer.hasFinished ||
          isRiderRotatingOff(peer) ||
          peer.sprintTrainStatus === 'PEELING_OFF' ||
          peer.chaseStatus === 'PEELING_OFF'
        ) {
          continue;
        }
        const pLane = draft3DLaneScratch[pIdx];
        if (pLane < primaryBlockerLane - 0.10) {
          if (pLane > nearestLeftWall) nearestLeftWall = pLane;
          if (pLane > selfLane - 2.4) leftNearCongestion++;
        } else if (pLane > primaryBlockerLane + 0.10) {
          if (pLane < nearestRightWall) nearestRightWall = pLane;
          if (pLane < selfLane + 2.4) rightNearCongestion++;
        }
      }
      for (let j = rank + 1; j < n; j++) {
        const pIdx = draft3DSortedIndices[j];
        const dzAhead = draft3DDistScratch[pIdx] - selfDist;
        if (dzAhead > 2.5) break;
        const peer = riders[pIdx];
        if (
          peer.id === primaryBlockerId ||
          peer.hasFinished ||
          isRiderRotatingOff(peer) ||
          peer.sprintTrainStatus === 'PEELING_OFF' ||
          peer.chaseStatus === 'PEELING_OFF'
        ) {
          continue;
        }
        const pLane = draft3DLaneScratch[pIdx];
        if (pLane < selfLane - 0.25 && pLane > selfLane - 2.4) leftNearCongestion++;
        else if (pLane > selfLane + 0.25 && pLane < selfLane + 2.4) rightNearCongestion++;
        if (dzAhead <= 2.5) {
          if (pLane < primaryBlockerLane - 0.10 && pLane > nearestLeftWall) {
            nearestLeftWall = pLane;
          } else if (pLane > primaryBlockerLane + 0.10 && pLane < nearestRightWall) {
            nearestRightWall = pLane;
          }
        }
      }

      // Compute exact passable lane to clear primaryBlocker on left vs right while maintaining
      // >= 0.54m clearance from primaryBlocker and >= 0.48m (HARD_CORE_LAT_M) from any alongside wall
      // (total >= 1.02m opening so genuine <=0.95m boxes stay boxed-in without clamping normal sprint seams).
      const blockerPassOffsetM = Math.min(minLatClearM, 0.54);
      const passLeftTarget = primaryBlockerLane - blockerPassOffsetM;
      const passRightTarget = primaryBlockerLane + blockerPassOffsetM;
      const wallClearM = 0.48;
      const leftClearOfRoad = passLeftTarget >= -maxEscapeLane;
      const rightClearOfRoad = passRightTarget <= maxEscapeLane;
      const leftClearOfWall =
        nearestLeftWall === -Infinity ||
        (nearestLeftWall <= passLeftTarget - wallClearM);
      const rightClearOfWall =
        nearestRightWall === Infinity ||
        (nearestRightWall >= passRightTarget + wallClearM);

      leftOpen = leftClearOfRoad && leftClearOfWall;
      rightOpen = rightClearOfRoad && rightClearOfWall;
      hasOpenEscape = leftOpen || rightOpen;

      const surplusW = desiredWatts - primaryMatchWatts;
      const baseMinSurplusW = self.isPlayer
        ? trainerFeatherHoldActive
          ? blockedCfg.surgeSlipMinSurplusTrainerFeatherW
          : self.isTrainerControlled
          ? blockedCfg.surgeSlipMinSurplusTrainerW
          : blockedCfg.surgeSlipMinSurplusManualW
        : isActivePushIntent
        ? 12
        : 28;
      const minSurplusW = isCruisingDraftRider
        ? Math.max(baseMinSurplusW, SURGE_SLIP_CRUISING_MIN_SURPLUS_W)
        : baseMinSurplusW;
      const requiredSustainSec = isCruisingDraftRider
        ? SURGE_SLIP_CRUISING_SUSTAIN_SEC
        : trainerFeatherHoldActive
        ? blockedCfg.surgeSlipSustainTrainerFeatherSec
        : blockedCfg.surgeSlipSustainSec;
      const isSlipCooldownActive =
        !isSprinting && !isAttacking && slipMeta.cooldownSec > 0;
      // Keep AI movers committed to the open outside corridor through tense pre-climb / late-race
      // approaches; only allow internal AI surge-and-slip seam barging inside the final sprint
      // launch (<= 1.6 km remaining) or during attacks/sprints/chases.
      const aiInternalMovePermitted =
        self.distanceRemainingM !== undefined && Number.isFinite(self.distanceRemainingM)
          ? self.distanceRemainingM <= 1600 && isTenseInternalMoveUpAllowed(self.positioningUrgency ?? 0)
          : isTenseInternalMoveUpAllowed(self.positioningUrgency ?? 0);
      const aiInternalSlipBlocked =
        !self.isPlayer &&
        !isAttacking &&
        !isSprinting &&
        !isActivelyChasing &&
        !aiInternalMovePermitted;
      const canBuildSurgeIntent =
        !isHumanAutoPassiveDraft &&
        !aiInternalSlipBlocked &&
        !blockedByOwnFollowTarget &&
        !manualSideActive &&
        !isLockedTrainOrChaseFollower &&
        !isTrainSlot0Pilot &&
        !isSlipCooldownActive &&
        surplusW >= minSurplusW;
      const canTriggerPassSteer = canBuildSurgeIntent && hasOpenEscape;

      if (canBuildSurgeIntent) {
        const useSustainGate = Boolean(
          (self.isPlayer && self.isTrainerControlled) || isCruisingDraftRider
        );
        if (useSustainGate) {
          self.surgeSlipSurplusSec = Math.min(
            requiredSustainSec + 0.5,
            (self.surgeSlipSurplusSec ?? 0) + dt
          );
        }
        if (
          canTriggerPassSteer &&
          (!useSustainGate || (self.surgeSlipSurplusSec ?? 0) >= requiredSustainSec)
        ) {
          const existingSide = self.surgeSlipSide ?? 0;
          const existingStillOpen =
            (existingSide === -1 && leftOpen) || (existingSide === 1 && rightOpen);
          if ((self.surgeSlipTimerSec ?? 0) <= 0 || existingSide === 0 || !existingStillOpen) {
            let chosenSide: -1 | 1;
            if (leftOpen && !rightOpen) {
              chosenSide = -1;
            } else if (rightOpen && !leftOpen) {
              chosenSide = 1;
            } else if (leftNearCongestion !== rightNearCongestion) {
              chosenSide = leftNearCongestion < rightNearCongestion ? -1 : 1;
            } else {
              const spaceLeft = selfLane + maxEscapeLane;
              const spaceRight = maxEscapeLane - selfLane;
              // Prefer the open left move-up channel on ties when adequate left clearance exists
              chosenSide = spaceLeft >= 0.95 ? -1 : spaceRight >= spaceLeft ? 1 : -1;
            }

            const lockedSide: -1 | 0 | 1 =
              (self.surgeSlipTimerSec ?? 0) > 0 && existingSide !== 0
                ? (existingSide as -1 | 1)
                : slipMeta.timeSinceLastSlipSec < SURGE_SLIP_SIDE_LOCK_SEC &&
                  slipMeta.lastSide !== 0
                ? slipMeta.lastSide
                : 0;
            const distToLockedEdge =
              lockedSide === -1
                ? selfLane + roadHalfW
                : lockedSide === 1
                ? roadHalfW - selfLane
                : Infinity;
            const edgeUnlocksFlip = distToLockedEdge <= SURGE_SLIP_SIDE_LOCK_EDGE_UNLOCK_M;

            let canCommitSlip = true;
            if (lockedSide !== 0 && chosenSide === -lockedSide && !edgeUnlocksFlip) {
              const lockedStillOpen =
                (lockedSide === -1 && leftOpen) || (lockedSide === 1 && rightOpen);
              if (lockedStillOpen) {
                chosenSide = lockedSide;
              } else if (!self.isPlayer) {
                // For AI, avoid oscillating; for an actively surging human player, flip immediately to the open side!
                canCommitSlip = false;
              }
            }

            if (canCommitSlip) {
              self.surgeSlipSide = chosenSide;
              self.surgeSlipTimerSec = self.isPlayer
                ? blockedCfg.surgeSlipCommitSec
                : Math.min(0.95, blockedCfg.surgeSlipCommitSec);
              self.surgeSlipBlockerId = primaryBlockerId;
              slipMeta.lastSide = chosenSide;
              slipMeta.timeSinceLastSlipSec = 0;
            }
          }
        }
      } else {
        if (isHumanAutoPassiveDraft) {
          self.surgeSlipSurplusSec = 0;
        } else {
          self.surgeSlipSurplusSec = Math.max(
            0,
            (self.surgeSlipSurplusSec ?? 0) - dt * blockedCfg.surgeSlipDecayRate
          );
        }
        if (
          isHumanAutoPassiveDraft ||
          blockedByOwnFollowTarget ||
          manualSideActive ||
          isLockedTrainOrChaseFollower
        ) {
          self.surgeSlipSide = 0;
          self.surgeSlipTimerSec = 0;
          self.surgeSlipBlockerId = null;
        }
      }
    } else if (isHumanAutoPassiveDraft) {
      self.surgeSlipSurplusSec = 0;
      self.surgeSlipSide = 0;
      self.surgeSlipTimerSec = 0;
      self.surgeSlipBlockerId = null;
    } else {
      self.surgeSlipSurplusSec = Math.max(
        0,
        (self.surgeSlipSurplusSec ?? 0) - dt * blockedCfg.surgeSlipDecayRate
      );
    }

    // --- Pillar 2: Active-Duty Domestique Blocked Urgency & Anti-Jam Side Selection ---
    if (isActiveDuty) {
      const activeAvoidBlockerId = directBlockerId ?? seamBlockerId ?? avoidBlockerId;
      const activeDutyBlockedByOwnFollow = Boolean(
        self.followTargetId &&
          (directBlockerId === self.followTargetId ||
            seamBlockerId === self.followTargetId ||
            activeAvoidBlockerId === self.followTargetId)
      );
      const activeDutyBlocked =
        !activeDutyBlockedByOwnFollow &&
        ((directBlockerId !== null && directMinMatchWatts < desiredWatts) ||
          (seamBlockerId !== null && seamMinMatchWatts + 20 < desiredWatts) ||
          (avoidBlockerId !== null && avoidMinMatchWatts < desiredWatts));
      if (activeDutyBlocked) {
        self.blockedDurationSec = (self.blockedDurationSec ?? 0) + dt;
        if (
          self.blockedDurationSec >= dutyCfg.blockedUrgencySec &&
          !self.activeDutyFilterActive &&
          activeDutyMeta.cooldownSec <= 0
        ) {
          const leftRailM = -Math.max(0.5, roadHalfW - dutyCfg.outsideLaneMarginM);
          const rightRailM = Math.max(0.5, roadHalfW - dutyCfg.outsideLaneMarginM);
          let leftActiveFilterOccupied = false;
          let rightActiveFilterOccupied = false;

          for (let j = rank - 1; j >= 0; j--) {
            const pIdx = draft3DSortedIndices[j];
            if (selfDist - draft3DDistScratch[pIdx] > 2.0) break;
            const o = riders[pIdx];
            if (o.hasFinished || isRiderRotatingOff(o)) continue;
            const oLane = draft3DLaneScratch[pIdx];
            if (o.activeDutyFilterActive && o.activeDutyFilterSide === -1 && Math.abs(oLane - leftRailM) < 1.1) {
              leftActiveFilterOccupied = true;
            }
            if (o.activeDutyFilterActive && o.activeDutyFilterSide === 1 && Math.abs(oLane - rightRailM) < 1.1) {
              rightActiveFilterOccupied = true;
            }
          }
          for (let j = rank + 1; j < n; j++) {
            const pIdx = draft3DSortedIndices[j];
            if (draft3DDistScratch[pIdx] - selfDist > 8.0) break;
            const o = riders[pIdx];
            if (o.hasFinished || isRiderRotatingOff(o)) continue;
            const oLane = draft3DLaneScratch[pIdx];
            if (o.activeDutyFilterActive && o.activeDutyFilterSide === -1 && Math.abs(oLane - leftRailM) < 1.1) {
              leftActiveFilterOccupied = true;
            }
            if (o.activeDutyFilterActive && o.activeDutyFilterSide === 1 && Math.abs(oLane - rightRailM) < 1.1) {
              rightActiveFilterOccupied = true;
            }
          }

          // Because the peloton anchors toward the right edge, prefer the dedicated open left
          // passing rail (-1) unless left is blocked all the way to the road edge while right is clear.
          const preferOpenLeftRail =
            self.distanceRemainingM === undefined ||
            !Number.isFinite(self.distanceRemainingM) ||
            self.distanceRemainingM > 1600;
          const primarySide: -1 | 1 = preferOpenLeftRail ? -1 : selfLane >= 0 ? 1 : -1;
          const fallbackSide: -1 | 1 = primarySide < 0 ? 1 : -1;
          const primaryBlockedToEdge = isActiveDutySideBlockedToEdge(
            riders,
            rank,
            n,
            selfDist,
            selfLane,
            primarySide,
            roadHalfW,
            ACTIVE_DUTY_EDGE_PASS_GAP_M
          );
          const fallbackBlockedToEdge = primaryBlockedToEdge
            ? isActiveDutySideBlockedToEdge(
                riders,
                rank,
                n,
                selfDist,
                selfLane,
                fallbackSide,
                roadHalfW,
                ACTIVE_DUTY_EDGE_PASS_GAP_M
              )
            : false;

          const chosenSide: -1 | 1 =
            primaryBlockedToEdge && !fallbackBlockedToEdge ? fallbackSide : primarySide;
          const chosenOccupied =
            chosenSide < 0 ? leftActiveFilterOccupied : rightActiveFilterOccupied;
          const staggerIdx = chosenOccupied ? 1 : 0;

          self.activeDutyFilterActive = true;
          self.activeDutyFilterSide = chosenSide;
          self.activeDutyFilterCommitSec = Math.max(
            dutyCfg.filterCommitMinSec,
            ACTIVE_DUTY_FILTER_MIN_DWELL_SEC
          );
          self.activeDutyFilterBlockerId = directBlockerId ?? seamBlockerId ?? avoidBlockerId;
          self.activeDutyFilterStaggerIdx = staggerIdx;
          activeDutyMeta.lockedSide = chosenSide;
          activeDutyMeta.dwellSec = 0;
        }
      } else {
        self.blockedDurationSec = Math.max(
          0,
          (self.blockedDurationSec ?? 0) - dt * dutyCfg.blockedDecayRate
        );
      }
    } else {
      self.blockedDurationSec = Math.max(
        0,
        (self.blockedDurationSec ?? 0) - dt * dutyCfg.blockedDecayRate
      );
    }

    // --- Apply Pass-First Power Governor & Blocked Fatigue Parity ---
    const forwardBlockerId = directBlockerId ?? seamBlockerId;
    const forwardMatchWatts =
      directBlockerId !== null ? directMinMatchWatts : seamMinMatchWatts;
    const forwardExcessWatts = forwardBlockerId !== null ? desiredWatts - forwardMatchWatts : 0;

    if (hasForwardBlock && !hasOpenEscape) {
      // Truly walled in on BOTH sides: govern power & physiological burn to blocked speed,
      // while keeping desiredPowerWatts intact so the rider surges the instant a gap opens.
      const clampedWatts = Math.min(desiredWatts, forwardMatchWatts);
      self.power = easeBlockedPowerDown(
        self.power,
        clampedWatts,
        dt,
        self.criticalPower || 320,
        isHardBraking
      );
      self.physioPowerWatts = Math.min(self.power, clampedWatts);
      self.isBlockedPowerGoverned = true;
      self.isBoxedIn = !blockedByOwnFollowTarget;
      self.blockedByRiderId = forwardBlockerId;
      self.trafficPushTaxWatts = 0;
    } else if (hasForwardBlock && blockedByOwnFollowTarget) {
      // Behind own tethered teammate, follow target, or ahead train/chase wheel: match smoothly, zero W' waste
      const clampedWatts = Math.min(desiredWatts, forwardMatchWatts);
      self.power = easeBlockedPowerDown(
        self.power,
        clampedWatts,
        dt,
        self.criticalPower || 320,
        isHardBraking
      );
      self.physioPowerWatts = Math.min(self.power, clampedWatts);
      self.isBlockedPowerGoverned = true;
      self.isBoxedIn = false;
      self.blockedByRiderId = forwardBlockerId;
      self.trafficPushTaxWatts = 0;
    } else if (directBlockerId !== null && directMinMatchWatts < desiredWatts) {
      // Pass-First: an open lateral seam (>= 0.62m) exists!
      // Riders with genuine pass intent keep drive power UNCLAMPED while PackPositioning3D steers around;
      // only casual low-surplus drafters gently match the wheel ahead.
      const baseCasualDraftThresholdW = self.isPlayer
        ? self.isTrainerControlled
          ? blockedCfg.surgeSlipMinSurplusTrainerW
          : blockedCfg.surgeSlipMinSurplusManualW
        : isActivePushIntent
        ? 12
        : 28;
      const casualDraftThresholdW = isCruisingDraftRider
        ? Math.max(baseCasualDraftThresholdW, SURGE_SLIP_CRUISING_MIN_SURPLUS_W)
        : baseCasualDraftThresholdW;
      const shouldPassFirst =
        !isHumanAutoPassiveDraft &&
        (forwardExcessWatts >= casualDraftThresholdW ||
          (self.surgeSlipTimerSec ?? 0) > 0 ||
          isTrainSlot0Pilot ||
          manualSideActive);
      if (shouldPassFirst) {
        self.physioPowerWatts = self.power;
        self.isBlockedPowerGoverned = false;
        self.isBoxedIn = false;
        self.blockedByRiderId = null;
        // Light aerodynamic jostling tax while sliding laterally around a close rear wheel (never clamps power)
        const liveExcessW = Math.max(0, self.power - directMinMatchWatts);
        const passTax = Math.min(18, liveExcessW * 0.08);
        self.trafficPushTaxWatts = Math.round(passTax);
      } else {
        const clampedWatts = Math.min(desiredWatts, directMinMatchWatts);
        self.power = easeBlockedPowerDown(
          self.power,
          clampedWatts,
          dt,
          self.criticalPower || 320,
          isHardBraking
        );
        self.physioPowerWatts = Math.min(self.power, clampedWatts);
        self.isBlockedPowerGoverned = true;
        self.isBoxedIn = false;
        self.blockedByRiderId = directBlockerId;
        self.trafficPushTaxWatts = 0;
      }
    } else if (seamBlockerId !== null && seamMinMatchWatts < desiredWatts) {
      const excessDesiredWatts = desiredWatts - seamMinMatchWatts;
      const canPushThroughSeam =
        ((isActiveSprintTrainMember || isActiveChaseMember) &&
          !seamBlockerIsOwnTrainAhead &&
          excessDesiredWatts >= 8) ||
        (isActivePushIntent && !seamBlockerIsOwnTrainAhead && excessDesiredWatts >= 12) ||
        (self.isPlayer && manualSideActive) ||
        (self.surgeSlipTimerSec ?? 0) > 0 ||
        excessDesiredWatts >= 28;
      if (canPushThroughSeam) {
        // Universal Wattage-Sacrifice Push-Through: rider pays full metabolic power and sacrifices
        // an aerodynamic/jostling wattage tax to slice smoothly through the tight peloton seam.
        const tightness = Math.max(
          0,
          Math.min(1, (seamScanLatM - seamTightestLatM) / Math.max(0.05, seamScanLatM - directWheelLatM))
        );
        const liveExcessWatts = Math.max(0, self.power - seamMinMatchWatts);
        const isFormingTrain = self.sprintTrainStatus === 'FORMING_TRAIN';
        const baseTax = isFormingTrain ? 8 : isActiveTrainFrontOrFiltering ? 15 : 22;
        const rawTax = baseTax * tightness + liveExcessWatts * (isFormingTrain ? 0.12 : 0.18) * tightness;
        const maxTaxCap = self.isPlayer && manualSideActive ? 12 : isFormingTrain ? 30 : 60;
        const maxTax = Math.min(maxTaxCap, liveExcessWatts * (isFormingTrain ? 0.24 : 0.36));
        const surgeSlipDiscount = (self.surgeSlipTimerSec ?? 0) > 0 ? 0.5 : 1.0;
        self.trafficPushTaxWatts = Math.round(
          Math.max(0, Math.min(rawTax, maxTax)) * surgeSlipDiscount
        );
        self.physioPowerWatts = self.power;
        self.isBlockedPowerGoverned = false;
        self.isBoxedIn = false;
        self.blockedByRiderId = null;
      } else if (seamTightestLatM <= lateralHitboxM) {
        // Casual drafting/cruising rider without push-through intent: gently match speed, zero W' waste
        const clampedWatts = Math.min(desiredWatts, seamMinMatchWatts);
        self.power = easeBlockedPowerDown(
          self.power,
          clampedWatts,
          dt,
          self.criticalPower || 320,
          isHardBraking
        );
        self.physioPowerWatts = Math.min(self.power, clampedWatts);
        self.isBlockedPowerGoverned = true;
        self.isBoxedIn = false;
        self.blockedByRiderId = seamBlockerId;
        self.trafficPushTaxWatts = 0;
      } else {
        self.physioPowerWatts = self.power;
        self.isBlockedPowerGoverned = false;
        self.isBoxedIn = false;
        self.blockedByRiderId = null;
        self.trafficPushTaxWatts = 0;
      }
    } else {
      self.physioPowerWatts = self.power;
      self.isBlockedPowerGoverned = false;
      self.isBoxedIn = false;
      self.blockedByRiderId = null;
      self.trafficPushTaxWatts = 0;
    }

    // Clear-the-wheel pedal ease: when an AI rider behind is easing off slightly to clear an
    // established rider's rear wheel before swinging into the outside channel, gently ease watts
    // for that brief half-second so they don't surge into the blocker's hip before clearing.
    if (
      !self.isPlayer &&
      self.wheelClearEaseActive &&
      !isActiveSprintTrainMember &&
      !isSprinting
    ) {
      const easeCapW =
        forwardBlockerId !== null && Number.isFinite(forwardMatchWatts)
          ? Math.max(0, forwardMatchWatts * 0.25)
          : Math.max(0, Math.min(self.power * 0.18, 35));
      if (easeCapW < self.power) {
        const useImmediateWheelClearCap =
          (self.currentGradient ?? 0) <= 0.015 && (self.speed ?? 0) > 7.5;
        self.power = useImmediateWheelClearCap
          ? easeCapW
          : easeBlockedPowerDown(
              self.power,
              easeCapW,
              dt,
              self.criticalPower || 320,
              false
            );
        self.physioPowerWatts = Math.min(self.physioPowerWatts ?? self.power, easeCapW);
        self.trafficPushTaxWatts = 0;
      }
    }

    // Post-physics wheel-lock speed-cap parity: caps ONLY `physioPowerWatts` (for W'/metabolism),
    // NEVER `self.power` in `stepPhysics`, so the rider can still exceed breakout acceleration.
    if (self.wasSpeedCappedByLock && Number.isFinite(self.speedCapMatchWatts)) {
      const capW = Math.max(0, self.speedCapMatchWatts!);
      self.physioPowerWatts = Math.min(self.physioPowerWatts ?? self.power, capW);
      if (
        self.isPlayer &&
        !playerBlockedByTetheredMate &&
        (self.surgeSlipTimerSec ?? 0) <= 0 &&
        desiredWatts - self.physioPowerWatts >= 25
      ) {
        self.isBoxedIn = true;
      }
      self.wasSpeedCappedByLock = false;
      self.speedCapMatchWatts = undefined;
    }
  }
}

/**
 * Zero-GC 3D soft wheel lock & acceleration-delta breakout blocking solver.
 * Applies to ALL riders (player and AI) in 3D mode:
 *  - Riders aligned directly behind a leader's wheel stay softly locked and blocked behind
 *    the rear tire unless they generate an acceleration surge above the natural-pro breakout
 *    threshold (or have clear overtaking speed / explicit pull, attack, or sprint intent).
 *  - Provides a gentle draft-pocket cushion against minor wattage ripples while never towing
 *    coasting, bonked, or genuinely dropped riders (allowing open gaps >= 0.90m to form).
 *  - Publishes `isWheelLocked3D`, `wheelLockLeaderId`, `wheelLockGapM`, `wheelLockBreakoutTimer`,
 *    and `wasSpeedCappedByLock` / `speedCapMatchWatts` (for physiological W' parity only).
 */
export interface SoftWheelLock3DOptions {
  /** Optional race-phase tension override in [0..1] (0 = forgiving early race, 1 = tight choke/final-5km) */
  raceTension?: number;
  /** Optional surface rolling-resistance lookup at course distance (m) */
  getCrrAtDistance?: (distanceMeters: number) => number;
  /** When true, trainer-connected human riders receive gentle in-lane brake feathering & smoother wheel-hold breakout thresholds */
  playerAutoBrakeFeathering?: boolean;
}

export function apply3DSoftWheelLockAndBlocking(
  riders: RiderState[],
  dtSeconds: number = 1 / 60,
  options?: SoftWheelLock3DOptions
): void {
  const n = riders.length;
  if (n === 0) return;

  const dt = Math.max(1 / 120, Math.min(0.25, Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60));
  const magneticCfg = PELOTON_POSITIONING_CONFIG.magneticSlot;
  ensureDraft3DCapacity(n);

  for (let i = 0; i < n; i++) {
    const r = riders[i];
    draft3DSortedIndices[i] = i;
    draft3DDistScratch[i] = Number.isFinite(r.distance) ? r.distance : 0;
    draft3DLaneScratch[i] =
      typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
  }

  sortDraft3DIndicesByDist(n);
  populateGroupFrontSpeedScratch(riders, n);

  const maxScanCenterM = BIKE_LENGTH + WHEEL_LOCK_3D_RETAIN_GAP_M;

  draft3DWheelOwnerIdx.fill(-1, 0, n);
  draft3DStickyOwnerIdx.fill(-1, 0, n);
  draft3DStickyOwnerScore.fill(-Infinity, 0, n);

  // Sticky reservation pre-pass: among riders currently wheel-locked to the same leader,
  // reserve hysteresis ownership strictly for the single best-aligned/closest claimant
  // so duplicate riders release cleanly without ping-ponging across ticks.
  for (let rank = n - 1; rank >= 0; rank--) {
    const selfIdx = draft3DSortedIndices[rank];
    const self = riders[selfIdx];
    const prevLeadId = self.wheelLockLeaderId;
    if (!prevLeadId || self.hasFinished || self.isManualBraking) continue;
    if ((self.wheelLockBreakoutTimer ?? 0) - dt > 0) continue;
    if (isRiderRotatingOff(self) || Boolean(self.isMovingUp) || (self.surgeSlipTimerSec ?? 0) > 0) {
      continue;
    }
    const selfDist = draft3DDistScratch[selfIdx];
    const selfLane = draft3DLaneScratch[selfIdx];
    for (let j = rank + 1; j < n; j++) {
      const otherIdx = draft3DSortedIndices[j];
      const centerGap = draft3DDistScratch[otherIdx] - selfDist;
      if (centerGap > maxScanCenterM) break;
      if (centerGap < 0.35) continue;
      const other = riders[otherIdx];
      if (other.id !== prevLeadId || other.hasFinished) continue;
      const wheelGap = centerGap - BIKE_LENGTH;
      const latDiff = Math.abs(draft3DLaneScratch[otherIdx] - selfLane);
      const isStickySpecial =
        (self.pilotedByRiderId != null && other.id === self.pilotedByRiderId) ||
        (self.protectTargetKey != null && other.id === self.protectTargetKey) ||
        (self.isPlayer && self.tetheredTeammateId != null && other.id === self.tetheredTeammateId);
      if (
        !isStickySpecial &&
        (wheelGap > WHEEL_LOCK_3D_RETAIN_GAP_M || latDiff > WHEEL_LOCK_3D_LATERAL_RETAIN_M)
      ) {
        break;
      }
      const score = (isStickySpecial ? 100 : 0) - wheelGap * 1.5 - latDiff * 2.5;
      if (score > draft3DStickyOwnerScore[otherIdx]) {
        draft3DStickyOwnerScore[otherIdx] = score;
        draft3DStickyOwnerIdx[otherIdx] = selfIdx;
      }
      break;
    }
  }

  // Sweep front-to-back so each follower matches the already-resolved speed of the wheel ahead
  for (let rank = n - 1; rank >= 0; rank--) {
    const selfIdx = draft3DSortedIndices[rank];
    const self = riders[selfIdx];
    self.wasSpeedCappedByLock = false;
    self.speedCapMatchWatts = undefined;
    const prevFeatherBrake = self.packFeatherBrakeDecelMps2 ?? 0;
    self.packFeatherBrakeDecelMps2 = 0;

    if (self.hasFinished || self.isManualBraking) {
      self.isWheelLocked3D = false;
      self.wheelLockLeaderId = null;
      self.wheelLockGapM = undefined;
      self.wheelLockDwellSec = 0;
      self.wheelLockSurgeTimer = 0;
      self.wheelLockBreakoutTimer = 0;
      continue;
    }

    const nextBreakoutTimer = Math.max(0, (self.wheelLockBreakoutTimer ?? 0) - dt);
    self.wheelLockBreakoutTimer = nextBreakoutTimer;

    const isRotatingOff = isRiderRotatingOff(self);
    const isFollowingInPaceline = self.pacelinePhase === 'following';
    const activePlayerSide = self.isPlayer ? getEffectivePlayerLaneSide(self) : null;
    const isPushingThroughSeam = (self.trafficPushTaxWatts ?? 0) > 0;
    const isActiveTrainSlot =
      self.sprintTrainStatus === 'FORMING_TRAIN' ||
      self.sprintTrainStatus === 'IN_TRAIN' ||
      self.sprintTrainStatus === 'WHEEL_SURFING';
    const isTrainLeaderOrFormingMoveUp =
      (isActiveTrainSlot && (self.sprintTrainSlotIndex ?? -1) === 0) ||
      (self.sprintTrainStatus === 'FORMING_TRAIN' &&
        typeof self.sprintTrainTargetZ === 'number' &&
        self.sprintTrainTargetZ > self.distance + 0.6);
    const isFilteringOutToSide =
      activePlayerSide !== null ||
      isPushingThroughSeam ||
      Boolean(self.activeDutyFilterActive) ||
      (self.surgeSlipTimerSec ?? 0) > 0 ||
      isTrainLeaderOrFormingMoveUp ||
      self.chaseStatus === 'FILTERING' ||
      self.chaseStatus === 'PACELINE_PULLING' ||
      self.chaseFilterSide === -1 ||
      self.chaseFilterSide === 1 ||
      (self.raceMode === 'group-ride' &&
        (self.chaingangPhase === 'CROSSING_TOP' || self.chaingangPhase === 'CROSSING_BOTTOM')) ||
      (self.sprintTrainStatus === 'FORMING_TRAIN' &&
        (self.sprintTrainFilterSide === -1 || self.sprintTrainFilterSide === 1));
    const isExplicitBreakout =
      self.pacelinePhase === 'pulling' ||
      (!isFollowingInPaceline && self.targetRole === 'pull') ||
      Boolean(self.isMovingUp) ||
      self.targetRole === 'attack' ||
      self.targetRole === 'bridge' ||
      self.targetRole === 'follow-attack' ||
      self.sprintTrainStatus === 'LAUNCHING' ||
      self.chaseStatus === 'FILTERING' ||
      self.chaseStatus === 'PACELINE_PULLING' ||
      (self.sprintElapsedSeconds ?? 0) > 0 ||
      (self.sprintTrainMicroSurgeTimer ?? 0) > 0 ||
      (self.attackCommitTimer ?? 0) > 0 ||
      (self.chaseCommitTimer ?? 0) > 0;

    if (isRotatingOff || isExplicitBreakout || nextBreakoutTimer > 0 || isFilteringOutToSide) {
      self.isWheelLocked3D = false;
      self.wheelLockLeaderId = null;
      self.wheelLockGapM = undefined;
      self.wheelLockDwellSec = 0;
      self.wheelLockSurgeTimer = 0;
      continue;
    }

    const selfDist = draft3DDistScratch[selfIdx];
    const selfLane = draft3DLaneScratch[selfIdx];
    const selfGroupFrontSpeed = draft3DGroupFrontSpeedScratch[rank];
    const prevLeaderId = self.wheelLockLeaderId ?? null;
    const desiredProtectJob = isLeaderEligibleForProtectWheel(self)
      ? getProtectStageJobForLeaderRole(self.teamRole)
      : null;

    let prevLeaderCand: RiderState | null = null;
    let prevLeaderIdx = -1;
    let prevLeaderCenterGap = Infinity;
    let prevLeaderEffectiveGap = Infinity;
    let bestChallenger: RiderState | null = null;
    let bestChallengerIdx = -1;
    let bestChallengerCenterGap = Infinity;
    let bestChallengerEffectiveGap = Infinity;

    for (let j = rank + 1; j < n; j++) {
      const otherIdx = draft3DSortedIndices[j];
      const centerGap = draft3DDistScratch[otherIdx] - selfDist;
      if (centerGap > maxScanCenterM) break;
      if (centerGap < 0.35) continue;

      const other = riders[otherIdx];
      if (other.hasFinished || other.id === self.id) continue;
      if (
        isRiderRotatingOff(other) ||
        other.pacelinePhase === 'rotating-off' ||
        other.sprintTrainStatus === 'PEELING_OFF' ||
        other.chaseStatus === 'PEELING_OFF' ||
        (other.speed || 0) <
          selfGroupFrontSpeed - PELOTON_POSITIONING_CONFIG.blocked.fadingBlockerSpeedDeltaMps
      ) {
        continue;
      }
      // Active trailing sprint train / chase paceline riders only ever wheel-lock onto their own ahead paceline mate;
      // a bumped passive peloton rider drifting into the corridor must never hijack their wheel-lock and brake-clamp them!
      if (isActiveTrainSlot && (self.sprintTrainSlotIndex ?? -1) > 0) {
        const isAssignedAhead = self.followTargetId ? other.id === self.followTargetId : false;
        const isSameTrainAheadSlot =
          !self.followTargetId &&
          Boolean(self.sprintTrainTeam && other.sprintTrainTeam === self.sprintTrainTeam) &&
          (other.sprintTrainStatus === 'FORMING_TRAIN' || other.sprintTrainStatus === 'IN_TRAIN') &&
          typeof other.sprintTrainSlotIndex === 'number' &&
          other.sprintTrainSlotIndex >= 0 &&
          other.sprintTrainSlotIndex < (self.sprintTrainSlotIndex ?? 0);
        if (!isAssignedAhead && !isSameTrainAheadSlot) {
          continue;
        }
      }
      if (self.chaseStatus === 'PACELINE_DRAFTING' && (self.chaseSlotIndex ?? -1) > 0) {
        const isAssignedChaseAhead = self.followTargetId ? other.id === self.followTargetId : false;
        const isSameChaseAheadSlot =
          !self.followTargetId &&
          isRiderInActiveChasePaceline(other) &&
          typeof other.chaseSlotIndex === 'number' &&
          other.chaseSlotIndex >= 0 &&
          other.chaseSlotIndex < (self.chaseSlotIndex ?? 0);
        if (!isAssignedChaseAhead && !isSameChaseAheadSlot) {
          continue;
        }
      }

      const isPilotTarget =
        self.pilotedByRiderId != null && other.id === self.pilotedByRiderId;
      const isProtectPreferred =
        isPilotTarget ||
        (self.protectTargetKey != null && other.id === self.protectTargetKey) ||
        (self.protectTargetKey === undefined &&
          desiredProtectJob !== null &&
          other.team === self.team &&
          other.teamRole === 'domestique' &&
          !other.isBonked &&
          other.targetRole !== 'recover' &&
          !other.isPullOrderRecovering &&
          other.stageJob === desiredProtectJob);

      const wheelGap = centerGap - BIKE_LENGTH;
      const stickyOwnerIdx = draft3DStickyOwnerIdx[otherIdx];
      const liveOwnerIdx = draft3DWheelOwnerIdx[otherIdx];
      const isExistingLeader =
        prevLeaderId !== null &&
        other.id === prevLeaderId &&
        (stickyOwnerIdx === selfIdx || stickyOwnerIdx === -1);
      const latDiff = Math.abs(draft3DLaneScratch[otherIdx] - selfLane);

      const isAssignedTrainOrChase =
        (isActiveTrainSlot && (self.sprintTrainSlotIndex ?? -1) > 0) ||
        (self.chaseStatus === 'PACELINE_DRAFTING' && (self.chaseSlotIndex ?? -1) > 0);
      if (!isPilotTarget && !isProtectPreferred && !isAssignedTrainOrChase) {
        if (liveOwnerIdx >= 0 && liveOwnerIdx !== selfIdx) {
          continue;
        }
        if (stickyOwnerIdx >= 0 && stickyOwnerIdx !== selfIdx) {
          const stickyOwnerAhead = draft3DDistScratch[selfIdx] > draft3DDistScratch[stickyOwnerIdx] + 0.35;
          if (!stickyOwnerAhead || latDiff >= 0.34) {
            continue;
          }
        }
      }

      // While actively piloted by a human domestique, ignore passing rival wakes unless directly on our nose
      if (self.pilotedByRiderId != null && !isPilotTarget && (wheelGap >= 0.35 || latDiff >= 0.45)) {
        continue;
      }

      const isSelfFastDescent = (self.currentGradient ?? 0) < -0.025 && self.speed > 13.0;
      const maxGap = isPilotTarget
        ? PELOTON_POSITIONING_CONFIG.domestiquePilot.releaseMaxLongM
        : isProtectPreferred
        ? WHEEL_LOCK_3D_RETAIN_GAP_M + 1.5
        : isExistingLeader
        ? isSelfFastDescent
          ? Math.max(WHEEL_LOCK_3D_RETAIN_GAP_M, 3.2)
          : WHEEL_LOCK_3D_RETAIN_GAP_M
        : isSelfFastDescent
        ? Math.max(WHEEL_LOCK_3D_SOFT_TETHER_MAX_GAP_M, 2.8)
        : WHEEL_LOCK_3D_SOFT_TETHER_MAX_GAP_M;
      if (wheelGap > maxGap) continue;

      const maxLat = isPilotTarget
        ? 1.65
        : isProtectPreferred
        ? Math.max(WHEEL_LOCK_3D_LATERAL_RETAIN_M * 2.2, 1.25)
        : isExistingLeader
        ? WHEEL_LOCK_3D_LATERAL_RETAIN_M
        : isSelfFastDescent
        ? Math.max(PACK_TUNING.wheelLockLateralM, 0.72)
        : PACK_TUNING.wheelLockLateralM;
      if (latDiff > maxLat) continue;

      const effectiveGap =
        centerGap -
        (isPilotTarget
          ? WHEEL_LOCK_3D_PROTECT_TIEBREAK_M * 4.0
          : isProtectPreferred
          ? WHEEL_LOCK_3D_PROTECT_TIEBREAK_M * 2.2
          : 0);

      if (isExistingLeader) {
        prevLeaderCand = other;
        prevLeaderIdx = otherIdx;
        prevLeaderCenterGap = centerGap;
        prevLeaderEffectiveGap = effectiveGap;
      } else if (effectiveGap < bestChallengerEffectiveGap) {
        bestChallenger = other;
        bestChallengerIdx = otherIdx;
        bestChallengerCenterGap = centerGap;
        bestChallengerEffectiveGap = effectiveGap;
      }
    }

    let bestLeader: RiderState | null = null;
    let bestLeaderIdx = -1;
    let bestCenterGap = Infinity;
    if (prevLeaderCand !== null) {
      const canSwitchFromPrev =
        bestChallenger !== null &&
        (self.wheelLockDwellSec ?? 0) >= WHEEL_LOCK_3D_MIN_DWELL_SEC &&
        bestChallengerEffectiveGap < prevLeaderEffectiveGap - WHEEL_LOCK_3D_SWITCH_HYSTERESIS_M;
      if (canSwitchFromPrev) {
        bestLeader = bestChallenger;
        bestLeaderIdx = bestChallengerIdx;
        bestCenterGap = bestChallengerCenterGap;
      } else {
        bestLeader = prevLeaderCand;
        bestLeaderIdx = prevLeaderIdx;
        bestCenterGap = prevLeaderCenterGap;
      }
    } else if (bestChallenger !== null) {
      bestLeader = bestChallenger;
      bestLeaderIdx = bestChallengerIdx;
      bestCenterGap = bestChallengerCenterGap;
    }

    if (!bestLeader) {
      self.isWheelLocked3D = false;
      self.wheelLockLeaderId = null;
      self.wheelLockGapM = undefined;
      self.wheelLockDwellSec = 0;
      self.wheelLockSurgeTimer = 0;
      continue;
    }

    const wheelGap = bestCenterGap - BIKE_LENGTH;
    const selfAccel = Number.isFinite(self.lastAccelMps2) ? self.lastAccelMps2! : 0;
    let effectiveSelfAccel = selfAccel;
    if (self.isBlockedPowerGoverned && Number.isFinite(self.desiredPowerWatts)) {
      const desiredAccel = calculateInstantaneousAcceleration({
        speedMps: self.speed,
        powerWatts: Math.max(0, self.desiredPowerWatts!),
        totalMassKg: Math.max(45, (self.weightKg || 70) + (self.bikeWeightKg || 7.2)),
        gradient: self.currentGradient ?? 0,
        cdaBase: self.cdaBase,
        draftReduction: self.draftBenefit,
        posture: self.posture,
        crr: options?.getCrrAtDistance
          ? options.getCrrAtDistance(self.distance)
          : self.currentCrr,
      });
      if (desiredAccel > effectiveSelfAccel) {
        effectiveSelfAccel = desiredAccel;
      }
    }
    const leaderAccel = Number.isFinite(bestLeader.lastAccelMps2) ? bestLeader.lastAccelMps2! : 0;
    const rawAccelDelta = selfAccel - leaderAccel;
    const accelDelta = effectiveSelfAccel - leaderAccel;
    const closingSpeed = self.speed - bestLeader.speed;
    const isPlayerTetheredToBest = Boolean(
      self.isPlayer && self.tetheredTeammateId && bestLeader.id === self.tetheredTeammateId
    );
    const isProtectedLeaderOnDomestique = Boolean(
      !self.isPlayer &&
        ((self.protectTargetKey && bestLeader.id === self.protectTargetKey) ||
          (self.pilotedByRiderId && bestLeader.id === self.pilotedByRiderId))
    );
    const trainerFeatherHoldActive = Boolean(
      self.isPlayer && self.isTrainerControlled && options?.playerAutoBrakeFeathering
    );
    const playerDirectWattSustainReq = trainerFeatherHoldActive
      ? PELOTON_POSITIONING_CONFIG.blocked.surgeSlipSustainTrainerFeatherSec
      : PELOTON_POSITIONING_CONFIG.blocked.surgeSlipSustainSec;
    const playerDirectWattBreakout = Boolean(
      self.isPlayer &&
        (self.isTrainerControlled || self.controlMode === 'manual') &&
        !self.isBoxedIn &&
        !isPlayerTetheredToBest &&
        (self.surgeSlipSurplusSec ?? 0) >= playerDirectWattSustainReq
    );
    const wdCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
    const isCalmBotErgFollower = Boolean(self.botErgRacePackMode && !self.isPlayer);
    const isCalmPelotonDraftFollower = Boolean(
      !self.isPlayer &&
        !isCalmBotErgFollower &&
        (self.targetRole === 'draft' ||
          self.targetRole === 'super-tuck' ||
          self.targetRole === 'recover') &&
        !self.isMovingUp &&
        !isActiveTrainSlot &&
        self.chaseStatus !== 'PACELINE_DRAFTING' &&
        (self.attackCommitTimer ?? 0) <= 0
    );
    const breakoutAccelThreshold =
      self.isPlayer &&
      (self.isTrainerControlled || self.controlMode === 'manual') &&
      !self.isBoxedIn &&
      !isPlayerTetheredToBest
        ? trainerFeatherHoldActive
          ? PELOTON_POSITIONING_CONFIG.blocked.wheelLockBreakoutAccelTrainerFeatherMps2
          : 0.055
        : isCalmBotErgFollower
        ? Math.max(WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2, 0.36)
        : WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2;
    const isFastDescentLock = (self.currentGradient ?? 0) < -0.025 && self.speed > 13.0;
    const breakoutSpeedThreshold = isCalmBotErgFollower
      ? wdCfg.botErgPassSpeedDeltaMps
      : isCalmPelotonDraftFollower
      ? Math.max(WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS, isFastDescentLock ? 2.60 : 1.20)
      : WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS;
    const surgeHoldRequiredSec = isCalmBotErgFollower
      ? wdCfg.botErgPassSustainSec
      : WHEEL_LOCK_3D_SURGE_HOLD_SEC;

    if (accelDelta >= breakoutAccelThreshold) {
      self.wheelLockSurgeTimer = (self.wheelLockSurgeTimer ?? 0) + dt;
    } else {
      self.wheelLockSurgeTimer = Math.max(0, (self.wheelLockSurgeTimer ?? 0) - dt * 2.5);
    }

    const calmDescentHold = isCalmPelotonDraftFollower && isFastDescentLock && !bestLeader.isBonked;
    const calmCornerExitHold =
      isCalmPelotonDraftFollower &&
      (self.cornerExitSurgeTimerSec ?? 0) > 0 &&
      (bestLeader.cornerExitSurgeTimerSec ?? 0) > 0 &&
      wheelGap < 1.85 &&
      !bestLeader.isBonked &&
      accelDelta < 0.65 &&
      closingSpeed < 1.8;
    const brokeOut =
      !isProtectedLeaderOnDomestique &&
      !calmDescentHold &&
      !calmCornerExitHold &&
      (playerDirectWattBreakout ||
        (!isCalmBotErgFollower && accelDelta >= WHEEL_LOCK_3D_INSTANT_BREAKOUT_ACCEL_MPS2) ||
        (isCalmBotErgFollower && accelDelta >= 0.72) ||
        (self.wheelLockSurgeTimer ?? 0) >= surgeHoldRequiredSec ||
        (closingSpeed >= breakoutSpeedThreshold && accelDelta >= -0.05) ||
        (bestLeader.isBonked && closingSpeed > 0.25));

    if (brokeOut) {
      self.wheelLockBreakoutTimer = WHEEL_LOCK_3D_BREAKOUT_COOLDOWN_SEC;
      self.isWheelLocked3D = false;
      self.wheelLockLeaderId = null;
      self.wheelLockGapM = undefined;
      self.wheelLockDwellSec = 0;
      self.wheelLockSurgeTimer = 0;
      continue;
    }

    // Soft wheel lock engaged!
    self.isWheelLocked3D = true;
    self.wheelLockDwellSec =
      bestLeader.id === prevLeaderId ? (self.wheelLockDwellSec ?? 0) + dt : dt;
    self.wheelLockLeaderId = bestLeader.id;
    self.wheelLockGapM = wheelGap > 0 ? wheelGap : 0;
    if (bestLeaderIdx >= 0 && draft3DWheelOwnerIdx[bestLeaderIdx] < 0) {
      draft3DWheelOwnerIdx[bestLeaderIdx] = selfIdx;
    }

    // 1. Blocked behind the rear wheel ahead when closing without breaking out.
    //    For AI training chaingang riders locked on ±0.55m rails (target tire gap 0.60m),
    //    shrink the block zone from 0.72m down to 0.22m so normal cruising is never trimmed,
    //    while physical nose-to-wheel overlap remains impossible.
    const isAiChaingangRailRider = Boolean(
      self.raceMode === 'group-ride' &&
        self.chaingangPhase !== undefined &&
        !isManuallyPacedPlayer(self)
    );
    const effectiveBlockGapM = isAiChaingangRailRider ? 0.44 : WHEEL_LOCK_3D_BLOCK_GAP_M;
    const effectiveHoldGapM = isAiChaingangRailRider ? 0.44 : PACK_TUNING.wheelLockHoldGapM;
    if (wheelGap <= effectiveBlockGapM) {
      const gapErr = wheelGap - effectiveHoldGapM;
      const speedMargin = Math.max(-0.55, Math.min(0.45, gapErr * 1.15));
      const maxAllowedSpeed = Math.max(0, bestLeader.speed + speedMargin);

      if (self.speed > maxAllowedSpeed) {
        const speedBeforeCap = self.speed;
        // Zero dead-stop contact: smooth exponential speed-matching bounded by realistic deceleration
        const baseSmoothRate = 1 / Math.max(0.12, magneticCfg.speedMatchSmoothSec);
        const tightnessT = Math.max(0, Math.min(1, 1 - wheelGap / Math.max(0.05, effectiveBlockGapM)));
        const blockRate = baseSmoothRate + tightnessT * 6.5;
        const blend = 1 - Math.exp(-blockRate * dt);
        const desiredDrop = (self.speed - maxAllowedSpeed) * blend;
        const maxSmoothDrop =
          magneticCfg.maxSmoothBlockDecelMps2 *
          (isFastDescentLock ? 1.55 : wheelGap < 0.12 ? 1.35 : 1.0) *
          dt;
        const appliedDrop = Math.min(desiredDrop, maxSmoothDrop);
        const softFloor = Math.max(0, bestLeader.speed - 0.12);
        self.speed = Math.max(softFloor, self.speed - appliedDrop);
        self.wasSpeedCappedByLock = true;
        self.speedCapMatchWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: speedBeforeCap,
          targetSpeedMps: Math.max(1.4, maxAllowedSpeed),
          totalMassKg: Math.max(45, (self.weightKg || 70) + (self.bikeWeightKg || 7.2)),
          gradient: self.currentGradient ?? 0,
          cdaBase: self.cdaBase,
          draftReduction: self.draftBenefit,
          posture: self.posture,
          crr: options?.getCrrAtDistance
            ? options.getCrrAtDistance(self.distance)
            : self.currentCrr,
          accelTimeConstantSec: 2.0,
        });
      }
    }

    // 1b. Gentle lane-holding brake feathering: when a non-surging rider closes smoothly
    //     inside 1.65m of a locked wheel ahead, apply subtle progressive brake drag (<= 0.80 m/s^2)
    //     so they stay orderly in their lane instead of darting sideways to avoid contact.
    const isCalmInLane =
      (!(self.isPlayer && self.isTrainerControlled) || Boolean(options?.playerAutoBrakeFeathering)) &&
      !isRotatingOff &&
      !isFilteringOutToSide &&
      !self.isMovingUp &&
      self.targetRole !== 'attack' &&
      self.targetRole !== 'bridge' &&
      self.targetRole !== 'follow-attack' &&
      (self.sprintElapsedSeconds ?? 0) <= 0;
    const featherMaxGapM = isFastDescentLock ? 2.45 : 1.65;
    const featherMaxDecelMps2 = isFastDescentLock ? 1.85 : 0.80;
    if (
      isCalmInLane &&
      wheelGap <= featherMaxGapM &&
      closingSpeed > 0.08 &&
      self.speed > Math.max(2.0, bestLeader.speed + 0.05)
    ) {
      const prox = Math.max(0, Math.min(1, (featherMaxGapM - Math.max(0, wheelGap)) / (featherMaxGapM - 0.2)));
      const targetFeather = Math.min(
        featherMaxDecelMps2,
        closingSpeed * (isFastDescentLock ? 0.55 + 0.95 * prox : 0.28 + 0.55 * prox)
      );
      const blend = 1 - Math.exp(-dt / 0.16);
      self.packFeatherBrakeDecelMps2 = prevFeatherBrake + (targetFeather - prevFeatherBrake) * blend;
    } else if (prevFeatherBrake > 0.01) {
      const decayed = prevFeatherBrake * Math.exp(-dt / 0.14);
      self.packFeatherBrakeDecelMps2 = decayed < 0.01 ? 0 : decayed;
    }

    // 2. Gentle aft draft-pocket hold to cushion minor wattage ripples without towing dropped riders.
    //    Phase-scaled for smart trainers: forgiving in calm early/mid-race (1.25x), tighter at choke points / final 5km (0.85x).
    const riderTension = Number.isFinite(options?.raceTension)
      ? options!.raceTension!
      : Number.isFinite(self.racePhaseTension)
      ? self.racePhaseTension!
      : 0.4;
    const trainerAssistScale = self.isTrainerControlled
      ? getPhaseTrainerAssistScale(riderTension)
      : 1.0;
    const maxHoldGapM =
      (isFastDescentLock ? 1.95 : 1.45) *
      (self.isTrainerControlled ? 0.92 + 0.12 * trainerAssistScale : 1.0);
    if (wheelGap >= 0.25 && wheelGap <= maxHoldGapM && self.speed < bestLeader.speed) {
      const speedDeficit = bestLeader.speed - self.speed;
      const minPedalWatts = isFastDescentLock
        ? 0
        : Math.max(80, (self.criticalPower || 300) * 0.32);
      const maxDeficitMps = (isFastDescentLock ? 0.68 : 0.48) * trainerAssistScale;
      const minAccelDelta = (isFastDescentLock ? -0.35 : -0.22) * trainerAssistScale;
      if (
        !self.isBonked &&
        self.power >= minPedalWatts &&
        speedDeficit <= maxDeficitMps &&
        rawAccelDelta > minAccelDelta
      ) {
        const gapFactor = Math.max(0, Math.min(1, 1 - (wheelGap - 0.35) / (maxHoldGapM - 0.35)));
        const assistRate = (isFastDescentLock ? 0.55 : 0.38) * trainerAssistScale;
        const holdAssist = Math.min(speedDeficit, assistRate * dt) * (0.45 + 0.55 * gapFactor);
        self.speed += holdAssist;
      }
    }
  }
}

/**
 * Batch-updates `draftBenefit` for every rider in `allRiders` using the 3D metric aerodynamic wake model.
 */
export function updateAllRidersDraft(
  allRiders: RiderState[],
  options?: UpdateAllRidersDraftOptions
): void {
  if (allRiders.length === 0) return;
  computeRealistic3DDraft(allRiders, options);
}

/**
 * Partitions riders into discrete peloton groups based on distance gaps.
 * In road cycling, a gap > 8.5m on flat/climb (or > 16m on fast descents) constitutes a break in the group.
 * Reconciles pacelineState from previousGroups to preserve turn rotation continuity.
 */
export function partitionPelotonGroups(
  riders: RiderState[],
  previousGroupsOrThreshold?: PelotonGroup[] | number,
  splitThresholdMeters = 8.5
): PelotonGroup[] {
  let previousGroups: PelotonGroup[] = [];
  let explicitThreshold: number | undefined = undefined;

  if (Array.isArray(previousGroupsOrThreshold)) {
    previousGroups = previousGroupsOrThreshold;
  } else if (typeof previousGroupsOrThreshold === 'number') {
    explicitThreshold = previousGroupsOrThreshold;
  }

  if (splitThresholdMeters !== 8.5 && explicitThreshold === undefined) {
    explicitThreshold = splitThresholdMeters;
  }

  // Sort riders by distance descending (lead rider first)
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  if (sorted.length === 0) return [];

  const groups: PelotonGroup[] = [];
  let currentGroupRiders: RiderState[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gap = prev.distance - curr.distance;

    // Use explicit threshold if caller specified one; otherwise dynamically widen on descents up to 16.0m
    const effectiveThreshold =
      explicitThreshold !== undefined
        ? explicitThreshold
        : calculateGroupSplitThreshold(
            Math.max(prev.speed, curr.speed),
            Math.min(prev.currentGradient || 0, curr.currentGradient || 0)
          );

    if (gap > effectiveThreshold) {
      // Split into new group!
      groups.push(createGroupFromRiders(currentGroupRiders, groups.length, previousGroups));
      currentGroupRiders = [curr];
    } else {
      currentGroupRiders.push(curr);
    }
  }

  if (currentGroupRiders.length > 0) {
    groups.push(createGroupFromRiders(currentGroupRiders, groups.length, previousGroups));
  }

  // Calculate gaps between consecutive groups
  for (let g = 1; g < groups.length; g++) {
    const groupAhead = groups[g - 1];
    const thisGroup = groups[g];
    const gapMeters = groupAhead.leadDistance - thisGroup.leadDistance;
    const avgSpd = Math.max(1, thisGroup.avgSpeed);
    thisGroup.gapToNextAheadMeters = gapMeters;
    thisGroup.gapToNextAheadSeconds = gapMeters / avgSpd;
  }

  return groups;
}

function createGroupFromRiders(
  riders: RiderState[],
  groupIndex: number,
  previousGroups: PelotonGroup[]
): PelotonGroup {
  const leader = riders[0];
  const avgSpeed = riders.reduce((acc, r) => acc + r.speed, 0) / riders.length;
  const currentRiderIds = riders.map((r) => r.id);

  let name = 'Main Peloton';
  if (groupIndex === 0 && riders.length <= 4) {
    name = riders.length === 1 ? 'Solo Breakaway' : `Breakaway (${riders.length} riders)`;
  } else if (groupIndex === 1 && riders.length <= 5) {
    name = `Chase Group (${riders.length})`;
  } else if (groupIndex >= 2) {
    name = `Gruppetto #${groupIndex} (${riders.length})`;
  } else if (riders.length >= 6) {
    name = `Peloton (${riders.length} riders)`;
  }

  // Find best matching previous group to carry over paceline rotation, harmony, and chase state
  let matchedPacelineState = undefined;
  let carriedHarmony = 100;
  let carriedPullerRatio = 1.0;
  let carriedDrainProtection = 0;
  let carriedChaseState: PelotonChaseState | undefined = undefined;
  let carriedLastChaseEvalTimeSec: number | undefined = undefined;
  let carriedChaseCoalition: PelotonGroup['chaseCoalition'] = undefined;
  let carriedRaceFormation: RaceFormationState | undefined = undefined;
  if (previousGroups && previousGroups.length > 0) {
    let bestOverlap = 0;
    let bestPrevGroup: PelotonGroup | undefined;
    for (const prev of previousGroups) {
      const overlap = prev.riderIds.filter((id) => currentRiderIds.includes(id)).length;
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestPrevGroup = prev;
      }
    }
    if (bestPrevGroup && bestOverlap >= 2) {
      // Check if group composition changed significantly (e.g. breakaway split from peloton):
      // Calculate fraction of current group that was in previous, and fraction of previous that is in current
      const currRatio = bestOverlap / currentRiderIds.length;
      const prevRatio = bestOverlap / bestPrevGroup.riderIds.length;
      const isSignificantChange = currRatio < 0.65 || prevRatio < 0.65;

      if (!isSignificantChange) {
        // Stable group: preserve paceline rotation and established harmony/chase state
        if (bestPrevGroup.pacelineState) {
          matchedPacelineState = { ...bestPrevGroup.pacelineState };
        }
        if (bestPrevGroup.harmony !== undefined) {
          carriedHarmony = bestPrevGroup.harmony;
        }
        if (bestPrevGroup.pullerRatio !== undefined) {
          carriedPullerRatio = bestPrevGroup.pullerRatio;
        }
        if (bestPrevGroup.drainProtectionTimer !== undefined && bestPrevGroup.drainProtectionTimer > 0) {
          carriedDrainProtection = bestPrevGroup.drainProtectionTimer;
        }
        if (bestPrevGroup.chaseState !== undefined) {
          carriedChaseState = bestPrevGroup.chaseState;
        }
        if (bestPrevGroup.lastChaseEvalTimeSec !== undefined) {
          carriedLastChaseEvalTimeSec = bestPrevGroup.lastChaseEvalTimeSec;
        }
        if (bestPrevGroup.chaseCoalition !== undefined) {
          carriedChaseCoalition = {
            ...bestPrevGroup.chaseCoalition,
            eligibleTeams: [...bestPrevGroup.chaseCoalition.eligibleTeams],
            pacelineRiderIds: [...bestPrevGroup.chaseCoalition.pacelineRiderIds],
            filteringRiderIds: [...bestPrevGroup.chaseCoalition.filteringRiderIds],
            peelingRiderIds: [...bestPrevGroup.chaseCoalition.peelingRiderIds],
            panicSpentRiderIds: [...bestPrevGroup.chaseCoalition.panicSpentRiderIds],
            pacing: { ...bestPrevGroup.chaseCoalition.pacing },
          };
        }
      } else {
        // Significant split or fresh breakaway: reset to 100 harmony!
        carriedHarmony = 100;
        carriedPullerRatio = 1.0;
      }
    }

    // Small/medium race group carryover: preserve raceFormation across bridges/drops
    // whenever >= 2 previous working riders (or >= 2 total if workingIds < 2) remain.
    let carriedRaceFormationCruiseSpeedMps: number | undefined = undefined;
    if (riders.length <= 18) {
      const currentRiderIdSet = new Set(currentRiderIds);
      let bestRfOverlap = 0;
      let bestRfPrev: RaceFormationState | undefined;
      let bestRfPrevCruise: number | undefined;
      for (const prev of previousGroups) {
        const prevRf = prev.raceFormation;
        if (!prevRf) continue;
        const sourceIds =
          prevRf.workingIds.length >= 2 ? prevRf.workingIds : prev.riderIds;
        let overlap = 0;
        for (let i = 0; i < sourceIds.length; i++) {
          if (currentRiderIdSet.has(sourceIds[i])) overlap++;
        }
        if (overlap > bestRfOverlap) {
          bestRfOverlap = overlap;
          bestRfPrev = prevRf;
          bestRfPrevCruise = prev.raceFormationCruiseSpeedMps;
        }
      }
      if (bestRfPrev && bestRfOverlap >= 2) {
        carriedRaceFormation = bestRfPrev;
        carriedRaceFormationCruiseSpeedMps = bestRfPrevCruise;
      }
    }

    return {
      id: `group-${groupIndex}`,
      name,
      riderIds: currentRiderIds,
      leaderId: leader.id,
      avgSpeed,
      leadDistance: leader.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      pacelineState: matchedPacelineState,
      harmony: carriedHarmony,
      pullerRatio: carriedPullerRatio,
      drainProtectionTimer: carriedDrainProtection > 0 ? carriedDrainProtection : undefined,
      chaseState: carriedChaseState,
      lastChaseEvalTimeSec: carriedLastChaseEvalTimeSec,
      chaseCoalition: carriedChaseCoalition,
      raceFormation: carriedRaceFormation,
      raceFormationCruiseSpeedMps: carriedRaceFormationCruiseSpeedMps,
    };
  }

  return {
    id: `group-${groupIndex}`,
    name,
    riderIds: currentRiderIds,
    leaderId: leader.id,
    avgSpeed,
    leadDistance: leader.distance,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    pacelineState: matchedPacelineState,
    harmony: carriedHarmony,
    pullerRatio: carriedPullerRatio,
    drainProtectionTimer: carriedDrainProtection > 0 ? carriedDrainProtection : undefined,
    chaseState: carriedChaseState,
    lastChaseEvalTimeSec: carriedLastChaseEvalTimeSec,
    chaseCoalition: carriedChaseCoalition,
    raceFormation: carriedRaceFormation,
  };
}

/**
 * Returns true when a group represents a multi-team peloton (>= 8 riders with >= 2 teams in 'team' mode).
 * Used to apply authentic pro peloton order (controlling teams, no courtesy pulls, no harmony panic)
 * while preserving full rotation and harmony dynamics inside small breakaways and non-team modes.
 */
export function isTeamPelotonGroup(groupRiders: RiderState[]): boolean {
  if (groupRiders.length < 8) return false;
  let teamRiderCount = 0;
  let firstTeam: string | undefined;
  let hasSecondTeam = false;
  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (r.raceMode === 'team' && r.team) {
      teamRiderCount++;
      if (!firstTeam) {
        firstTeam = r.team;
      } else if (r.team !== firstTeam) {
        hasSecondTeam = true;
      }
    }
  }
  return teamRiderCount >= 6 && hasSecondTeam;
}

const TOP_TEN_CACHE = new WeakMap<
  RiderState[],
  {
    len: number;
    first: RiderState | undefined;
    last: RiderState | undefined;
    firstRating: number | undefined;
    lastRating: number | undefined;
    hasRated: boolean;
    topIds: Set<string>;
    tenthRating: number;
  }
>();

/**
 * Returns true if the rider is rated within the top 10 of the active field.
 * For small synthetic unit-test arrays (<= 10 riders), falls back to rating >= 38, rival, or leader role.
 */
export function isTopTenRatedInField(
  rider: RiderState,
  allRiders?: RiderState[]
): boolean {
  const isLeader =
    rider.teamRole === 'leader' ||
    rider.teamRole === 'secondary-leader' ||
    rider.teamRole === 'third-leader';

  if (!allRiders || allRiders.length <= 10) {
    return (rider.rating ?? 0) >= 38.0 || Boolean(rider.isRival) || isLeader;
  }

  const len = allRiders.length;
  const first = allRiders[0];
  const last = allRiders[len - 1];
  let cached = TOP_TEN_CACHE.get(allRiders);
  if (
    !cached ||
    cached.len !== len ||
    cached.first !== first ||
    cached.last !== last ||
    cached.firstRating !== first?.rating ||
    cached.lastRating !== last?.rating
  ) {
    const rated = allRiders
      .filter((r) => (r.rating ?? 0) > 0)
      .sort(
        (a, b) =>
          (b.rating ?? 0) - (a.rating ?? 0) ||
          (b.criticalPower ?? 0) - (a.criticalPower ?? 0) ||
          a.bib - b.bib
      );
    const topTen = rated.slice(0, 10);
    const topIds = new Set<string>();
    for (let i = 0; i < topTen.length; i++) {
      topIds.add(topTen[i].id);
    }
    cached = {
      len,
      first,
      last,
      firstRating: first?.rating,
      lastRating: last?.rating,
      hasRated: rated.length > 0,
      topIds,
      tenthRating: topTen.length > 0 ? topTen[topTen.length - 1].rating ?? 0 : 0,
    };
    TOP_TEN_CACHE.set(allRiders, cached);
  }

  if (!cached.hasRated) {
    return Boolean(rider.isRival) || isLeader;
  }
  if (cached.topIds.has(rider.id)) return true;
  return (rider.rating ?? 0) > 0 && (rider.rating ?? 0) >= cached.tenthRating;
}

export const CHASE_STATE_EVAL_INTERVAL_SEC = 15;
export const CHASE_URGENT_KM_THRESHOLD = 30;
export const CHASE_FULL_GAS_KM_THRESHOLD = 15;
export const CHASE_URGENT_SEC_PER_KM = 5.0;
export const CHASE_FULL_GAS_SEC_PER_KM = 6.5;

export interface PelotonChaseStateEvalParams {
  kmRemaining: number;
  gapSeconds: number;
  hasActiveBreakaway: boolean;
  gapDelta5s?: number;
  breakawaySize?: number;
  terrainKind?: StageTerrainKind;
  prevState?: PelotonChaseState;
  elapsedSeconds?: number;
  lastEvalTimeSec?: number;
  evalIntervalSec?: number;
}

export interface PelotonChaseStateEvalResult {
  state: PelotonChaseState;
  rawState: PelotonChaseState;
  didEvaluate: boolean;
  nextEvalTimeSec: number;
}

function getChaseStateRank(state: PelotonChaseState): number {
  if (state === 'FULL_GAS') return 2;
  if (state === 'URGENT') return 1;
  return 0;
}

/**
 * Evaluates the peloton's three-tier chase urgency state (`CONTROLLED`, `URGENT`, `FULL_GAS`)
 * from catch-schedule demand (gap seconds relative to remaining distance to the 3-5 km catch zone),
 * live 5-second gap growth/shrink trend (`gapDelta5s`), terrain type, and solo/micro-breakaway pressure.
 * Flat/rolling stages escalate much earlier against solo flyers, while hilly/mountain climbs retain
 * their existing breakaway-friendly thresholds.
 */
export function evaluatePelotonChaseState(
  params: PelotonChaseStateEvalParams
): PelotonChaseStateEvalResult {
  const {
    kmRemaining,
    gapSeconds,
    hasActiveBreakaway,
    gapDelta5s,
    breakawaySize,
    terrainKind,
    prevState,
    elapsedSeconds,
    lastEvalTimeSec,
    evalIntervalSec = CHASE_STATE_EVAL_INTERVAL_SEC,
  } = params;

  const safeKm = Math.max(0, kmRemaining);
  const safeGap = Math.max(0, gapSeconds);
  const safeGapDelta5s =
    typeof gapDelta5s === 'number' && Number.isFinite(gapDelta5s) ? gapDelta5s : 0;
  const isFlatStage = terrainKind === 'flat';
  const isRollingStage = terrainKind === 'rolling';
  const isFlatOrRollingStage = isFlatStage || isRollingStage;
  const isSoloBreak = breakawaySize === 1;
  const isMicroBreak = breakawaySize !== undefined && breakawaySize > 0 && breakawaySize <= 2;

  // Remaining distance to the 3-5 km (~4 km center) catch zone
  const catchDistKm =
    safeKm > 5.5
      ? safeKm - 4.0
      : safeKm > 2.0
      ? safeKm - (0.8 + ((safeKm - 2.0) / 3.5) * 3.2)
      : Math.max(0.25, safeKm);

  const rawCatchDemand = safeGap / Math.max(0.5, catchDistKm);
  const rawKmDemand = safeGap / Math.max(0.5, safeKm);
  // Trend pressure in s/km: opening gaps accelerate urgency; briskly closing gaps offer modest relief
  const trendScale = isFlatStage ? 13.0 : isRollingStage ? 11.5 : 10.0;
  const trendAdjSecPerKm =
    safeGapDelta5s > 0.1
      ? Math.min(5.5, (safeGapDelta5s / 5.0) * trendScale)
      : safeGapDelta5s < -0.1
      ? Math.max(-0.9, (safeGapDelta5s / 5.0) * 3.0)
      : 0;
  const soloDemandBonus =
    isMicroBreak && safeGap >= (isFlatOrRollingStage ? 16 : 20)
      ? isFlatStage
        ? isSoloBreak
          ? 0.95
          : 0.65
        : isRollingStage
        ? isSoloBreak
          ? 0.65
          : 0.45
        : 0.35
      : 0;
  const effectiveCatchDemand = Math.max(
    rawCatchDemand * 0.72,
    rawCatchDemand + trendAdjSecPerKm + soloDemandBonus
  );
  const effectiveLongKmDemand =
    rawKmDemand +
    (safeGapDelta5s > 0.1 ? trendAdjSecPerKm : 0) +
    (isFlatOrRollingStage && isSoloBreak && safeGap >= 22 ? (isFlatStage ? 1.2 : 0.7) : 0);

  const longUrgentSecPerKm = isFlatStage ? 3.8 : isRollingStage ? 4.4 : CHASE_URGENT_SEC_PER_KM;
  const longFullGasSecPerKm = isFlatStage ? 5.6 : isRollingStage ? 6.0 : CHASE_FULL_GAS_SEC_PER_KM;
  const shortUrgentDemand = isFlatStage ? 1.85 : isRollingStage ? 2.05 : 2.2;
  const shortFullGasDemand = isFlatStage ? 4.1 : isRollingStage ? 4.3 : 4.5;

  let rawState: PelotonChaseState = 'CONTROLLED';
  if (hasActiveBreakaway) {
    if (safeKm > CHASE_URGENT_KM_THRESHOLD) {
      if (
        (effectiveLongKmDemand > longFullGasSecPerKm && (safeGap >= 25 || safeGapDelta5s >= 1.8)) ||
        (isFlatOrRollingStage && isSoloBreak && (safeGap >= (isFlatStage ? 58 : 74) || (safeGap >= 38 && safeGapDelta5s >= 0.70)))
      ) {
        rawState = 'FULL_GAS';
      } else if (
        (effectiveLongKmDemand > longUrgentSecPerKm && (safeGap >= 20 || safeGapDelta5s >= 1.2)) ||
        (isFlatOrRollingStage && isMicroBreak && (safeGap >= (isFlatStage ? (isSoloBreak ? 28 : 36) : (isSoloBreak ? 36 : 45)) || (safeGap >= 18 && safeGapDelta5s >= 0.35)))
      ) {
        rawState = 'URGENT';
      }
    } else {
      if (
        (effectiveCatchDemand >= shortFullGasDemand && (safeGap >= 25 || safeGapDelta5s >= 1.2)) ||
        (isFlatOrRollingStage && isSoloBreak && safeGap >= (isFlatStage ? 42 : 52)) ||
        (isFlatOrRollingStage && isMicroBreak && safeKm <= 20.0 && safeGap >= (isFlatStage ? 28 : 34)) ||
        (safeKm <= 10.0 && safeGap >= 22) ||
        (safeKm <= 5.5 && safeGap >= 10)
      ) {
        rawState = 'FULL_GAS';
      } else if (
        (effectiveCatchDemand >= shortUrgentDemand && (safeGap >= 15 || safeGapDelta5s >= 0.8)) ||
        (isFlatOrRollingStage && isMicroBreak && (safeGap >= (isFlatStage ? (isSoloBreak ? 22 : 28) : (isSoloBreak ? 28 : 35)) || (safeGap >= 14 && safeGapDelta5s >= 0.30))) ||
        (safeKm <= 12.0 && safeGap >= 16) ||
        (safeKm <= 6.0 && safeGap >= 7)
      ) {
        rawState = 'URGENT';
      }
    }
  }

  const nowSec = elapsedSeconds ?? 0;

  if (!hasActiveBreakaway) {
    return {
      state: 'CONTROLLED',
      rawState: 'CONTROLLED',
      didEvaluate: true,
      nextEvalTimeSec: nowSec,
    };
  }

  if (
    prevState === undefined ||
    elapsedSeconds === undefined ||
    lastEvalTimeSec === undefined
  ) {
    return {
      state: rawState,
      rawState,
      didEvaluate: true,
      nextEvalTimeSec: nowSec,
    };
  }

  const rawRank = getChaseStateRank(rawState);
  const prevRank = getChaseStateRank(prevState);

  // Immediate upward escalation whenever a higher trigger is breached
  if (rawRank > prevRank) {
    return {
      state: rawState,
      rawState,
      didEvaluate: true,
      nextEvalTimeSec: nowSec,
    };
  }

  // Between periodic evaluations (15-30s cadence), hold previous state to prevent flicker
  if (nowSec >= lastEvalTimeSec && nowSec - lastEvalTimeSec < evalIntervalSec) {
    return {
      state: prevState,
      rawState,
      didEvaluate: false,
      nextEvalTimeSec: lastEvalTimeSec,
    };
  }

  // Periodic evaluation elapsed: allow clean step-down only when gap is NOT opening and demand eased
  const isActivelyOpening = safeGapDelta5s > 0.15;
  let nextState: PelotonChaseState = rawState;
  if (prevState === 'FULL_GAS' && rawRank < 2) {
    const canStepDownFromFullGas =
      !isActivelyOpening &&
      (safeKm > CHASE_URGENT_KM_THRESHOLD
        ? effectiveLongKmDemand <= 6.0
        : effectiveCatchDemand <= 3.8 &&
          !(safeKm <= 10.0 && safeGap >= 18) &&
          !(safeKm <= 5.5 && safeGap >= 8));
    nextState = canStepDownFromFullGas ? rawState : 'FULL_GAS';
  } else if (prevState === 'URGENT' && rawRank < 1) {
    const canStepDownFromUrgent =
      !isActivelyOpening &&
      (safeKm > CHASE_URGENT_KM_THRESHOLD
        ? effectiveLongKmDemand <= 4.5
        : effectiveCatchDemand <= 1.7 &&
          !(safeKm <= 12.0 && safeGap >= 12) &&
          !(safeKm <= 6.0 && safeGap >= 5));
    nextState = canStepDownFromUrgent ? 'CONTROLLED' : 'URGENT';
  }

  return {
    state: nextState,
    rawState,
    didEvaluate: true,
    nextEvalTimeSec: nowSec,
  };
}

/**
 * Periodically evaluates and caches `chaseState` on every multi-team peloton group behind
 * a leading breakaway (15s cadence with immediate upward escalation).
 */
export function updatePelotonGroupChaseStates(
  groups: PelotonGroup[],
  allRiders: RiderState[],
  elapsedSeconds: number,
  totalDistanceKm?: number
): void {
  if (groups.length === 0) return;
  const totalDistMeters = Math.max(
    1000,
    (totalDistanceKm ?? getActiveRoute()?.totalDistanceKm ?? 48.5) * 1000
  );
  const lookup = getPelotonGroupLookup(allRiders, groups);
  const leadBreakGroup = groups[0];

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const isTeamPeloton = lookup.isTeamPelotonByIdx[gIdx];
    if (gIdx === 0 || !isTeamPeloton || !leadBreakGroup || leadBreakGroup.riderIds.length === 0) {
      g.chaseState = 'CONTROLLED';
      g.lastChaseEvalTimeSec = elapsedSeconds;
      continue;
    }

    const gapMeters = Math.max(0, leadBreakGroup.leadDistance - g.leadDistance);
    const hasTimingMatGap =
      typeof g.gapToLeaderSeconds === 'number' && Number.isFinite(g.gapToLeaderSeconds);
    const refSpeedMps = Math.max(
      8.5,
      g.avgSpeed > 1 ? g.avgSpeed : leadBreakGroup.avgSpeed > 1 ? leadBreakGroup.avgSpeed : 11.2
    );
    const leadGapSec =
      typeof leadBreakGroup.gapToLeaderSeconds === 'number' &&
      Number.isFinite(leadBreakGroup.gapToLeaderSeconds)
        ? leadBreakGroup.gapToLeaderSeconds
        : 0;
    const gapSeconds = hasTimingMatGap
      ? Math.max(0, g.gapToLeaderSeconds! - leadGapSec)
      : gapMeters / refSpeedMps;
    const kmRemaining = Math.max(0, totalDistMeters - g.leadDistance) / 1000;
    const res = evaluatePelotonChaseState({
      kmRemaining,
      gapSeconds,
      hasActiveBreakaway: gapMeters > 20,
      gapDelta5s: g.gapDelta5s,
      breakawaySize: leadBreakGroup.riderIds.length,
      terrainKind: getActiveStageTerrainKind(),
      prevState: g.chaseState,
      elapsedSeconds,
      lastEvalTimeSec: g.lastChaseEvalTimeSec,
    });
    g.chaseState = res.state;
    g.lastChaseEvalTimeSec = res.nextEvalTimeSec;
  }
}

export type BreakawayThreatSeverity = 'calm' | 'watch' | 'chase' | 'urgent';

export type StageTerrainKind = 'flat' | 'rolling' | 'hilly' | 'mountain';

export interface BreakawayThreatAssessment {
  gapMeters: number;
  gapSeconds: number;
  distToGoMeters: number;
  kmRemaining: number;
  raceProgress: number;
  dynamicLeashSeconds: number;
  terrainKind: StageTerrainKind;
  hasTopTenThreat: boolean;
  hasMajorGcThreat: boolean;
  isLargeBreakaway: boolean;
  breakawaySize: number;
  isSoloOrMicroBreak: boolean;
  gapDelta5s: number;
  exceedsLeash: boolean;
  isDangerousGap: boolean;
  chaseState: PelotonChaseState;
  severity: BreakawayThreatSeverity;
}

/**
 * Classifies the active stage's terrain profile so the peloton keeps a tight breakaway leash
 * on flat/rolling sprint & classics stages while giving mountain/hilly escapes slightly more room.
 */
export function getActiveStageTerrainKind(): StageTerrainKind {
  const route = getActiveRoute();
  if (!route) return 'rolling';

  const distKm = Math.max(1, route.totalDistanceKm || 48.5);
  const ascentPerKm = (route.totalAscentMeters || 0) / distKm;
  const sectors = route.sectors || [];
  let hasHcOrCat1 = false;
  let hasCat2 = false;
  for (let i = 0; i < sectors.length; i++) {
    const cat = sectors[i].category;
    if (cat === 'hc' || cat === 'cat1') hasHcOrCat1 = true;
    else if (cat === 'cat2') hasCat2 = true;
  }

  if (ascentPerKm >= 24 || (route.isSummitFinish && hasHcOrCat1)) {
    return 'mountain';
  }
  if (ascentPerKm >= 16 || hasHcOrCat1 || (hasCat2 && ascentPerKm >= 12)) {
    return 'hilly';
  }
  if (ascentPerKm >= 8.5 || hasCat2) {
    return 'rolling';
  }
  return 'flat';
}

function isTeamLeaderRoleLocal(role?: RiderState['teamRole']): boolean {
  return role === 'leader' || role === 'secondary-leader' || role === 'third-leader';
}

/**
 * Evaluates a breakaway group ahead of a chasing peloton group using both the three-tier
 * catch-rate state machine (`CONTROLLED` / `URGENT` / `FULL_GAS`) and a terrain-aware dynamic
 * time-gap leash scaled by distance remaining and breakaway contender threat.
 */
export function evaluateBreakawayThreatForGroup(
  frontGroup: PelotonGroup | undefined,
  behindGroup: PelotonGroup,
  allRiders: RiderState[],
  totalDistanceKm?: number
): BreakawayThreatAssessment {
  const totalDistMeters = Math.max(
    1000,
    (totalDistanceKm ?? getActiveRoute()?.totalDistanceKm ?? 48.5) * 1000
  );
  const distToGoMeters = Math.max(0, totalDistMeters - behindGroup.leadDistance);
  const kmRemaining = distToGoMeters / 1000;
  const raceProgress = Math.min(1, Math.max(0, behindGroup.leadDistance / totalDistMeters));
  const terrainKind = getActiveStageTerrainKind();

  if (!frontGroup || frontGroup.riderIds.length === 0) {
    return {
      gapMeters: 0,
      gapSeconds: 0,
      distToGoMeters,
      kmRemaining,
      raceProgress,
      dynamicLeashSeconds: terrainKind === 'flat' ? 62 : terrainKind === 'rolling' ? 72 : 90,
      terrainKind,
      hasTopTenThreat: false,
      hasMajorGcThreat: false,
      isLargeBreakaway: false,
      breakawaySize: 0,
      isSoloOrMicroBreak: false,
      gapDelta5s: 0,
      exceedsLeash: false,
      isDangerousGap: false,
      chaseState: 'CONTROLLED',
      severity: 'calm',
    };
  }

  const gapMeters = Math.max(0, frontGroup.leadDistance - behindGroup.leadDistance);
  const hasTimingMatGap =
    typeof behindGroup.gapToLeaderSeconds === 'number' &&
    Number.isFinite(behindGroup.gapToLeaderSeconds) &&
    typeof frontGroup.gapToLeaderSeconds === 'number' &&
    Number.isFinite(frontGroup.gapToLeaderSeconds);
  const refSpeedMps = Math.max(
    8.5,
    behindGroup.avgSpeed > 1 ? behindGroup.avgSpeed : frontGroup.avgSpeed > 1 ? frontGroup.avgSpeed : 11.2
  );
  const gapSeconds = hasTimingMatGap
    ? Math.max(0, behindGroup.gapToLeaderSeconds! - frontGroup.gapToLeaderSeconds!)
    : gapMeters / refSpeedMps;
  const gapDelta5s =
    typeof behindGroup.gapDelta5s === 'number' && Number.isFinite(behindGroup.gapDelta5s)
      ? behindGroup.gapDelta5s
      : 0;
  const breakawaySize = frontGroup.riderIds.length;
  const isSoloOrMicroBreak = breakawaySize <= 2;

  const riderById = getRiderByIdMap(allRiders);
  let hasTopTenThreat = false;
  let hasMajorGcThreat = false;
  for (let i = 0; i < frontGroup.riderIds.length; i++) {
    const r = riderById.get(frontGroup.riderIds[i]);
    if (!r) continue;
    const isTop10 = isTopTenRatedInField(r, allRiders);
    if (isTop10 || isTeamLeaderRoleLocal(r.teamRole) || (r.gcRank ?? 99) <= 5) {
      hasTopTenThreat = true;
    }
    if ((r.gcRank ?? 99) <= 3 || (isTop10 && (r.gcTimeGapSeconds ?? 0) < 90)) {
      hasMajorGcThreat = true;
    }
  }
  const isLargeBreakaway = frontGroup.riderIds.length > 5;

  // Terrain-aware dynamic base leash by remaining fraction of stage:
  // - Flat stages: 48s -> 58s early, tightening to 26s mid-late and <= 14s inside 10 km
  // - Rolling stages: 70s -> 82s early, tightening to 36s mid-late and <= 16s inside 10 km
  // - Hilly / Mountain stages: 82s -> 95s early, tightening to 46s mid-late and <= 20s inside 10 km
  const remFrac = Math.max(0, Math.min(1, distToGoMeters / totalDistMeters));
  const earlyMin = terrainKind === 'flat' ? 48 : terrainKind === 'rolling' ? 70 : 82;
  const earlyMax = terrainKind === 'flat' ? 58 : terrainKind === 'rolling' ? 82 : 95;
  const midMin = terrainKind === 'flat' ? 26 : terrainKind === 'rolling' ? 36 : 46;
  const lateMin = terrainKind === 'flat' ? 8 : terrainKind === 'rolling' ? 10 : 12;

  let baseLeashSec: number;
  if (remFrac >= 0.60) {
    baseLeashSec = earlyMin + (earlyMax - earlyMin) * ((remFrac - 0.60) / 0.40);
  } else if (remFrac >= 0.25) {
    baseLeashSec = midMin + (earlyMin - midMin) * ((remFrac - 0.25) / 0.35);
  } else {
    baseLeashSec = lateMin + (midMin - lateMin) * (remFrac / 0.25);
  }

  const cap5Km = terrainKind === 'flat' ? 8 : terrainKind === 'rolling' ? 9 : 11;
  const cap10Km = terrainKind === 'flat' ? 14 : terrainKind === 'rolling' ? 16 : 20;
  const cap15Km = terrainKind === 'flat' ? 24 : terrainKind === 'rolling' ? 28 : 34;

  if (distToGoMeters <= 5000) {
    baseLeashSec = Math.min(baseLeashSec, cap5Km);
  } else if (distToGoMeters <= 10000) {
    baseLeashSec = Math.min(baseLeashSec, cap10Km);
  } else if (distToGoMeters <= 15000) {
    baseLeashSec = Math.min(baseLeashSec, cap15Km);
  }

  if (hasMajorGcThreat || isLargeBreakaway) {
    baseLeashSec *= 0.72;
  } else if (hasTopTenThreat) {
    baseLeashSec *= 0.80;
  }
  if (terrainKind === 'flat' && isSoloOrMicroBreak) {
    baseLeashSec *= 0.65;
  } else if (terrainKind === 'rolling' && isSoloOrMicroBreak) {
    baseLeashSec *= 0.78;
  }

  const dynamicLeashSeconds = Math.max(8, Math.min(95, Math.round(baseLeashSec)));
  const isFlatOrRolling = terrainKind === 'flat' || terrainKind === 'rolling';
  const hasActiveBreakaway = gapMeters > 20;

  // Evaluate three-tier peloton chase state (respecting periodic group-cached hysteresis if present)
  const rawChaseEval = evaluatePelotonChaseState({
    kmRemaining,
    gapSeconds,
    hasActiveBreakaway,
    gapDelta5s,
    breakawaySize,
    terrainKind,
  });
  let chaseState: PelotonChaseState = rawChaseEval.state;
  if (hasActiveBreakaway && behindGroup.chaseState) {
    chaseState =
      getChaseStateRank(rawChaseEval.state) >= getChaseStateRank(behindGroup.chaseState)
        ? rawChaseEval.state
        : behindGroup.chaseState;
  }

  const exceedsLeash =
    hasActiveBreakaway &&
    (gapSeconds >= dynamicLeashSeconds ||
      (isFlatOrRolling && raceProgress >= 0.45 && gapSeconds >= dynamicLeashSeconds * 0.85) ||
      (isSoloOrMicroBreak && gapDelta5s >= 0.35 && gapSeconds >= dynamicLeashSeconds * 0.78));
  const dangerousFloorSec = terrainKind === 'flat' ? 52 : terrainKind === 'rolling' ? 66 : 80;
  const isDangerousGap =
    hasActiveBreakaway &&
    (chaseState === 'FULL_GAS' ||
      gapSeconds >= Math.max(dynamicLeashSeconds * 1.12, dangerousFloorSec) ||
      (distToGoMeters <= 12000 && gapSeconds >= 22) ||
      (distToGoMeters <= 6000 && gapSeconds >= 10));

  let severity: BreakawayThreatSeverity = 'calm';
  if (chaseState === 'FULL_GAS' || isDangerousGap || (distToGoMeters <= 10000 && gapSeconds >= 15)) {
    severity = 'urgent';
  } else if (chaseState === 'URGENT' || exceedsLeash) {
    severity = 'chase';
  } else if (hasActiveBreakaway && gapSeconds >= dynamicLeashSeconds * 0.55) {
    severity = 'watch';
  }

  return {
    gapMeters,
    gapSeconds,
    distToGoMeters,
    kmRemaining,
    raceProgress,
    dynamicLeashSeconds,
    terrainKind,
    hasTopTenThreat,
    hasMajorGcThreat,
    isLargeBreakaway,
    breakawaySize,
    isSoloOrMicroBreak,
    gapDelta5s,
    exceedsLeash,
    isDangerousGap,
    chaseState,
    severity,
  };
}

/**
 * Determines whether a team should hold fire (sit in) because they have a teammate up the road
 * in an earlier breakaway group, or override that veto and chase to protect their peloton leader.
 *
 * Returns true (HOLD FIRE) when:
 * - Our L1 primary leader is up the road in the breakaway; OR
 * - We have no leader in the chasing peloton; OR
 * - Our teammate in the breakaway is at least as strong/threatening as our peloton leader AND
 *   the breakaway gap is not yet dangerously threatening rival-led stage/GC losses; OR
 * - Our breakaway teammate is a domestique, but the gap is still comfortably inside the dynamic leash.
 *
 * Returns false (AUTHORIZE CHASE) when:
 * - No teammate is up the road; OR
 * - Our primary/stronger leader is in the peloton while only a weaker domestique is up front and
 *   the breakaway has exceeded the dynamic leash (or grown dangerous); OR
 * - A dangerous rival-containing breakaway threatens our L1 leader in the peloton while our rider
 *   up front is not L1.
 */
export function shouldTeamHoldFireForTeammateInBreakaway(params: {
  teamName: string;
  pelotonMembers: RiderState[];
  groups: PelotonGroup[];
  myGroupIdx: number;
  allRiders: RiderState[];
  threat: BreakawayThreatAssessment;
  lookup?: PelotonGroupLookup;
  isAlreadyChasing?: boolean;
}): boolean {
  const {
    teamName,
    pelotonMembers,
    groups,
    myGroupIdx,
    allRiders,
    threat,
    lookup,
    isAlreadyChasing = false,
  } = params;
  if (myGroupIdx <= 0 || !groups[myGroupIdx]) return false;

  const behindLeadDist = groups[myGroupIdx].leadDistance;
  const riderById = !lookup ? getRiderByIdMap(allRiders) : undefined;
  const teammatesUpRoad: RiderState[] = [];
  let hasRivalUpRoad = false;

  for (let g = 0; g < myGroupIdx; g++) {
    const frontRiders = lookup
      ? lookup.groupRidersByIdx[g] ?? []
      : groups[g].riderIds
          .map((id) => riderById!.get(id))
          .filter((r): r is RiderState => Boolean(r));
    for (let k = 0; k < frontRiders.length; k++) {
      const other = frontRiders[k];
      if (other.hasFinished || other.distance - behindLeadDist <= 15) continue;
      if (other.team === teamName) {
        teammatesUpRoad.push(other);
      } else {
        hasRivalUpRoad = true;
      }
    }
  }

  if (teammatesUpRoad.length === 0) {
    return false;
  }

  // If our primary L1 leader is already up the road, never chase them down!
  if (teammatesUpRoad.some((r) => r.teamRole === 'leader')) {
    return true;
  }

  const pelotonLeaders = pelotonMembers.filter((m) => isTeamLeaderRoleLocal(m.teamRole) && !m.hasFinished);
  if (pelotonLeaders.length === 0) {
    // No leader left in the peloton to chase for — back our breakaway teammate.
    return true;
  }

  const roleRank = (role?: RiderState['teamRole']): number => {
    if (role === 'leader') return 0;
    if (role === 'secondary-leader') return 1;
    if (role === 'third-leader') return 2;
    return 3;
  };

  const bestPelotonLeader = [...pelotonLeaders].sort(
    (a, b) =>
      roleRank(a.teamRole) - roleRank(b.teamRole) ||
      (b.rating ?? 0) - (a.rating ?? 0) ||
      (a.gcRank ?? 999) - (b.gcRank ?? 999)
  )[0];

  const bestBreakTeammate = [...teammatesUpRoad].sort(
    (a, b) =>
      roleRank(a.teamRole) - roleRank(b.teamRole) ||
      (b.rating ?? 0) - (a.rating ?? 0) ||
      (a.gcRank ?? 999) - (b.gcRank ?? 999)
  )[0];

  const chaseLeashTriggered =
    threat.exceedsLeash ||
    threat.isDangerousGap ||
    (isAlreadyChasing &&
      threat.gapMeters > 20 &&
      threat.gapSeconds >= threat.dynamicLeashSeconds * 0.55);

  // If the breakaway is still calmly inside the dynamic leash, let our teammate ride without chasing them.
  if (!chaseLeashTriggered) {
    return true;
  }

  const pelotonHasPrimaryL1 = bestPelotonLeader.teamRole === 'leader';
  const breakTeammateIsLeader = isTeamLeaderRoleLocal(bestBreakTeammate.teamRole);
  const pelotonLeaderRating = bestPelotonLeader.rating ?? 0;
  const breakTeammateRating = bestBreakTeammate.rating ?? 0;
  const pelotonLeaderClearlyStronger =
    pelotonLeaderRating > breakTeammateRating + 2 ||
    (pelotonHasPrimaryL1 && !breakTeammateIsLeader) ||
    ((bestPelotonLeader.gcRank ?? 99) <= 5 && (bestBreakTeammate.gcRank ?? 99) > (bestPelotonLeader.gcRank ?? 99) + 3);

  // If a weaker domestique teammate is in the break while our stronger leader is in the peloton,
  // authorize the chase once the dynamic leash is exceeded (or held via hysteresis).
  if (!breakTeammateIsLeader && pelotonLeaderClearlyStronger && chaseLeashTriggered) {
    return false;
  }

  // If the breakaway has grown dangerously large with rival riders who threaten our peloton leader,
  // authorize the chase even if our breakaway teammate is strong (as long as they aren't L1).
  if (threat.isDangerousGap && hasRivalUpRoad && (pelotonHasPrimaryL1 || pelotonLeaderClearlyStronger)) {
    return false;
  }

  return true;
}

/**
 * Returns true when an early-race (< 50%) breakaway group ahead poses low threat AND stays within
 * its dynamic time-gap leash so controlling peloton teams maintain calm tempo rather than ramping
 * to full chase speed. Once the dynamic leash is exceeded, returns false so the peloton chases.
 */
export function isLowThreatEarlyBreakawayGroup(
  frontGroup: PelotonGroup | undefined,
  behindGroup: PelotonGroup,
  allRiders: RiderState[],
  totalDistanceKm?: number
): boolean {
  if (!frontGroup || frontGroup.riderIds.length === 0 || frontGroup.riderIds.length > 6) return false;
  const totalDistMeters = Math.max(
    1000,
    (totalDistanceKm ?? getActiveRoute()?.totalDistanceKm ?? 48.5) * 1000
  );
  const frontProgress = frontGroup.leadDistance / totalDistMeters;
  const threat = evaluateBreakawayThreatForGroup(frontGroup, behindGroup, allRiders, totalDistanceKm);
  const isFlat = threat.terrainKind === 'flat';
  const isRolling = threat.terrainKind === 'rolling';
  const isFlatOrRolling = isFlat || isRolling;
  const earlyWindowCutoff = isFlat ? 0.22 : isRolling ? 0.28 : 0.50;
  if (frontProgress >= earlyWindowCutoff) return false;

  const gap = frontGroup.leadDistance - behindGroup.leadDistance;
  if (gap <= 20) return false;

  const earlyMicroGapCapSec = isFlat ? 16 : isRolling ? 20 : threat.dynamicLeashSeconds * 0.70;
  const earlyTrendCutoff = isFlat ? 0.22 : isRolling ? 0.28 : 0.40;
  if (
    threat.chaseState === 'URGENT' ||
    threat.chaseState === 'FULL_GAS' ||
    threat.exceedsLeash ||
    threat.isDangerousGap ||
    threat.severity === 'chase' ||
    threat.severity === 'urgent' ||
    threat.gapDelta5s >= earlyTrendCutoff ||
    (frontGroup.riderIds.length <= 2 && threat.gapSeconds >= earlyMicroGapCapSec) ||
    (isFlat && threat.gapSeconds >= 24)
  ) {
    return false;
  }

  const riderById = getRiderByIdMap(allRiders);
  const frontRiders: RiderState[] = [];
  for (let i = 0; i < frontGroup.riderIds.length; i++) {
    const r = riderById.get(frontGroup.riderIds[i]);
    if (r) frontRiders.push(r);
  }
  if (frontRiders.length === 0) return false;

  const isTeamMode =
    frontRiders.some((r) => r.raceMode === 'team') ||
    allRiders.some((r) => r.raceMode === 'team');

  if (frontProgress < (isFlatOrRolling ? 0.18 : 0.25) && isTeamMode && totalDistMeters > 10000) {
    return frontRiders.every(
      (r) =>
        !isTeamLeaderRoleLocal(r.teamRole) &&
        !r.isPlayer &&
        (!isTopTenRatedInField(r, allRiders) || r.teamRole === 'domestique')
    );
  }

  if (frontGroup.riderIds.length > 5) return false;
  return frontRiders.every(
    (r) => r.teamRole === 'domestique' && !r.isPlayer && (r.gcTimeGapSeconds ?? 0) >= 120
  );
}

export interface ChaseCoalitionOptions {
  allowUserTeamAutoCoalition?: boolean;
}

/**
 * Returns true when `teamName` has any unfinished rider ahead in the leading breakaway (`groups[0]`).
 * Under Chase Coalition rules, teams with a rider up the road sit on and do not pull the peloton.
 */
export function hasTeamRiderInLeadingBreakaway(
  teamName: string,
  groups: PelotonGroup[],
  myGroupIdx: number,
  allRiders: RiderState[],
  lookup?: PelotonGroupLookup
): boolean {
  if (myGroupIdx <= 0 || !groups[0] || !groups[myGroupIdx]) return false;
  const behindLeadDist = groups[myGroupIdx].leadDistance;
  const riderById = !lookup ? getRiderByIdMap(allRiders) : undefined;
  const leadRiders = lookup
    ? lookup.groupRidersByIdx[0] ?? []
    : groups[0].riderIds
        .map((id) => riderById!.get(id))
        .filter((r): r is RiderState => Boolean(r));
  for (let i = 0; i < leadRiders.length; i++) {
    const r = leadRiders[i];
    if (!r.hasFinished && r.team === teamName && r.distance - behindLeadDist > 15) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the team still has a protected leader (Sprinter, Classics/Puncheur, or GC contender
 * relevant to the active stage terrain) sheltered inside the chasing peloton.
 */
function hasProtectedStageRelevantLeader(
  members: RiderState[],
  terrainKind: StageTerrainKind
): boolean {
  const leaders = members.filter((m) => isTeamLeaderRoleLocal(m.teamRole) && !m.hasFinished);
  if (leaders.length === 0) return false;

  for (let i = 0; i < leaders.length; i++) {
    const l = leaders[i];
    const pheno = (l.phenotype || '').toLowerCase();
    const isPureSprinter =
      (l.archetype === 'sprinter' || (pheno.includes('sprinter') && !pheno.includes('gc') && !pheno.includes('climber'))) &&
      l.teamTarget !== 'gc' &&
      l.stageJob !== 'protect-gc' &&
      l.stageJob !== 'gain-gc' &&
      (l.gcRank ?? 99) > 15;

    // On pure high-mountain summit stages, a non-GC pure sprinter won't force their team to chase the climb
    if (terrainKind === 'mountain' && isPureSprinter) {
      continue;
    }

    // Any GC contender, stage-win/classics/puncheur leader, or terrain-relevant sprinter qualifies
    return true;
  }

  return false;
}

/**
 * Elects interested controlling teams / Multi-Team Chase Coalition squads to pull the front of a
 * Team/Stage/Season peloton.
 *
 * When a breakaway is ahead, a team joins the Chase Coalition if:
 * 1. They do NOT have a rider in the leading breakaway (teams with a rider up the road sit on).
 * 2. They DO have a protected leader (Sprinter, Classics/Puncheur, or GC contender relevant to stage) in the peloton.
 * 3. Either the race is in `URGENT` / `FULL_GAS` mode, OR the breakaway includes a high-threat rider.
 */
function computeControllingCacheSignature(
  group: PelotonGroup,
  groupRiders: RiderState[],
  groups: PelotonGroup[],
  myGroupIdx: number,
  allowUserTeamAutoCoalition: boolean
): number {
  let sig =
    group.leadDistance +
    (allowUserTeamAutoCoalition ? 7331 : 0) +
    Math.round((group.gapDelta5s ?? 0) * 10) * 31 +
    (group.chaseState === 'FULL_GAS' ? 19937 : group.chaseState === 'URGENT' ? 9949 : 0);
  for (let i = 0; i < groupRiders.length; i++) {
    const gr = groupRiders[i];
    sig =
      sig * 1.000001 +
      gr.wPrimeBal +
      (gr.targetRole === 'pull' ? 9973 : 0) +
      (gr.pacelinePhase === 'rotating-off' ? 1543 : 0) +
      (gr.isBonked ? 313 : 0);
  }
  for (let g = 0; g < myGroupIdx; g++) {
    sig += groups[g].leadDistance * (g + 1) + groups[g].riderIds.length * 17;
  }
  return sig;
}

export function getControllingTeamsForGroup(
  group: PelotonGroup,
  allRiders: RiderState[],
  groups: PelotonGroup[] = [],
  options?: ChaseCoalitionOptions
): string[] {
  const allowUserTeamAutoCoalition = Boolean(options?.allowUserTeamAutoCoalition);
  const lookup = groups.length > 0 ? getPelotonGroupLookup(allRiders, groups) : undefined;
  const myGroupIdx = lookup ? (lookup.groupIdxById.get(group.id) ?? -1) : groups.findIndex((g) => g.id === group.id);
  const groupRiders =
    lookup && myGroupIdx >= 0
      ? lookup.groupRidersByIdx[myGroupIdx]
      : allRiders.filter((r) => group.riderIds.includes(r.id));
  if (!(lookup && myGroupIdx >= 0 ? lookup.isTeamPelotonByIdx[myGroupIdx] : isTeamPelotonGroup(groupRiders))) {
    return [];
  }
  if (group.chaseCoalition?.active && group.chaseCoalition.eligibleTeams.length > 0) {
    return [...group.chaseCoalition.eligibleTeams];
  }

  let cacheSig = 0;
  if (lookup && myGroupIdx >= 0) {
    cacheSig = computeControllingCacheSignature(
      group,
      groupRiders,
      groups,
      myGroupIdx,
      allowUserTeamAutoCoalition
    );
    const cached = lookup.controllingTeamsCache.get(myGroupIdx);
    if (cached && cached.sig === cacheSig) {
      return cached.teams;
    }
  }

  const leadBreakGroup = myGroupIdx > 0 ? groups[0] : undefined;
  const breakThreat = evaluateBreakawayThreatForGroup(leadBreakGroup, group, allRiders);
  const isIgnorableEarlyBreak =
    myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(leadBreakGroup, group, allRiders);
  const hasBreakawayAhead = myGroupIdx > 0 && breakThreat.gapMeters > 20 && !isIgnorableEarlyBreak;
  const isFlatOrRollingBreak =
    hasBreakawayAhead && (breakThreat.terrainKind === 'flat' || breakThreat.terrainKind === 'rolling');
  const chaseState = hasBreakawayAhead ? breakThreat.chaseState : 'CONTROLLED';
  const isFullGasChase = hasBreakawayAhead && chaseState === 'FULL_GAS';
  const isUrgentChase = hasBreakawayAhead && chaseState === 'URGENT';
  const isHighUrgencyChase = isUrgentChase || isFullGasChase;
  const hasHighThreatBreak =
    hasBreakawayAhead &&
    (breakThreat.hasTopTenThreat ||
      breakThreat.hasMajorGcThreat ||
      breakThreat.isLargeBreakaway ||
      breakThreat.exceedsLeash);
  const isCoalitionTriggered = hasBreakawayAhead && (isHighUrgencyChase || hasHighThreatBreak);
  const minPacerWRatio = isHighUrgencyChase ? 0.10 : hasHighThreatBreak ? 0.12 : 0.20;
  const allowUserTeamOnFlatSolo =
    allowUserTeamAutoCoalition && isFlatOrRollingBreak && breakThreat.isSoloOrMicroBreak;

  // Group candidate squads by team name.
  // Include player's squad ONLY when auto-coalition is allowed (no explicit player Team Order)
  // AND the race is in URGENT / FULL_GAS chase mode (or chasing a flat/rolling solo flyer).
  const teamBuckets = new Map<string, RiderState[]>();
  for (const r of groupRiders) {
    if (!r.team) continue;
    if (r.isUserTeam && !(allowUserTeamAutoCoalition && (isHighUrgencyChase || allowUserTeamOnFlatSolo))) continue;
    let list = teamBuckets.get(r.team);
    if (!list) {
      list = [];
      teamBuckets.set(r.team, list);
    }
    list.push(r);
  }

  interface TeamScoreEntry {
    team: string;
    score: number;
  }

  const scored: TeamScoreEntry[] = [];
  for (const [teamName, members] of teamBuckets.entries()) {
    const eligiblePacers = members.filter(
      (r) =>
        !r.isPlayer &&
        r.teamRole === 'domestique' &&
        r.stageJob !== 'mark-gc' &&
        r.stageJob !== 'mark-kom' &&
        !r.isBonked &&
        ((r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0) >= minPacerWRatio)
    );
    if (eligiblePacers.length === 0) continue;

    if (hasBreakawayAhead) {
      // Coalition Rule 1: Teams with ANY rider in the leading breakaway sit on and do NOT pull.
      if (hasTeamRiderInLeadingBreakaway(teamName, groups, myGroupIdx, allRiders, lookup)) {
        continue;
      }
      // Coalition Rule 2: Must have a protected leader relevant to the stage/race in the peloton.
      if (!hasProtectedStageRelevantLeader(members, breakThreat.terrainKind)) {
        continue;
      }
      // Also respect hold-fire if teammate is in an intermediate breakaway group ahead of us
      if (
        myGroupIdx > 1 &&
        shouldTeamHoldFireForTeammateInBreakaway({
          teamName,
          pelotonMembers: members,
          groups,
          myGroupIdx,
          allRiders,
          threat: breakThreat,
          lookup,
          isAlreadyChasing: eligiblePacers.some((r) => r.targetRole === 'pull'),
        })
      ) {
        continue;
      }
    }

    let score = 0;
    let bestLeaderRating = 0;
    let hasGc1 = false;
    let hasGcTop3 = false;
    let hasSprint1 = false;
    let hasProtectGc = false;
    let hasSprintFocus = false;
    let hasGcStageFocus = false;

    for (let mIdx = 0; mIdx < members.length; mIdx++) {
      const m = members[mIdx];
      if (isTeamLeaderRoleLocal(m.teamRole) && (m.rating ?? 0) > bestLeaderRating) {
        bestLeaderRating = m.rating ?? 0;
      }
      if (m.gcRank === 1) hasGc1 = true;
      else if ((m.gcRank ?? 99) <= 3) hasGcTop3 = true;
      if (m.sprintRank === 1) hasSprint1 = true;
      if (m.stageJob === 'protect-gc') hasProtectGc = true;
      if (
        m.stageJob === 'earn-sprint-points' ||
        m.stageJob === 'protect-sprint' ||
        m.teamTarget === 'sprint' ||
        m.archetype === 'sprinter'
      ) {
        hasSprintFocus = true;
      }
      if (
        m.stageJob === 'win-stage' ||
        m.stageJob === 'gain-gc' ||
        m.teamTarget === 'gc' ||
        m.archetype === 'puncheur'
      ) {
        hasGcStageFocus = true;
      }
    }

    if (hasGc1) score += 50;
    else if (hasGcTop3) score += 25;
    if (hasSprint1) score += 35;
    if (hasProtectGc) score += 18;
    if (hasSprintFocus) score += breakThreat.terrainKind === 'flat' || breakThreat.terrainKind === 'rolling' ? 30 : 20;
    if (hasBreakawayAhead && hasGcStageFocus) score += 24;
    if (isCoalitionTriggered && (hasSprintFocus || hasGcStageFocus || hasSprint1 || hasGc1)) {
      score += 18;
    }
    if (hasBreakawayAhead && eligiblePacers.length >= 2) {
      score += 8;
    }

    // Hysteresis: team already doing steady pulls keeps control unless overtaken by higher race priority
    if (eligiblePacers.some((r) => r.targetRole === 'pull')) {
      score += 12;
    }

    if (bestLeaderRating > 0) {
      score += (bestLeaderRating - 30) * 0.5;
    }

    scored.push({ team: teamName, score });
  }

  scored.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team));

  // In URGENT / FULL_GAS coalition mode, let qualifying contender teams share the front
  // (up to 6 squads on flat FULL_GAS chases, 5 on URGENT flat/climbs).
  // When no breakaway is established (myGroupIdx === 0), top 2-3 contender squads share front tempo.
  // When an ignorable early breakaway is establishing ahead (myGroupIdx > 0 && !hasBreakawayAhead), keep 1 squad calm.
  const isEarlyBreakEstablishing = myGroupIdx > 0 && !hasBreakawayAhead;
  const isSoloOrOpeningBreak =
    hasBreakawayAhead &&
    (breakThreat.isSoloOrMicroBreak || breakThreat.gapDelta5s >= 0.25);
  let wantCount: number;
  if (isFullGasChase) {
    wantCount = Math.min(breakThreat.terrainKind === 'flat' ? 5 : 4, scored.length);
  } else if (isUrgentChase) {
    wantCount = Math.min(breakThreat.terrainKind === 'flat' ? 4 : 4, scored.length);
  } else if (hasHighThreatBreak || isSoloOrOpeningBreak) {
    const flatDeepThreshold = breakThreat.terrainKind === 'flat' ? 4 : 3;
    wantCount = Math.min(
      flatDeepThreshold,
      Math.max(
        2,
        scored.length >= flatDeepThreshold && (breakThreat.gapSeconds >= 25 || breakThreat.isSoloOrMicroBreak)
          ? flatDeepThreshold
          : 3
      )
    );
  } else if (hasBreakawayAhead) {
    const targetControlTeams = breakThreat.terrainKind === 'flat' ? 4 : 3;
    wantCount = Math.min(targetControlTeams, Math.max(2, scored.length >= targetControlTeams ? targetControlTeams : 2));
  } else if (isEarlyBreakEstablishing) {
    wantCount = 1;
  } else {
    wantCount = Math.min(3, scored.length);
  }

  const teams = scored.slice(0, wantCount).map((e) => e.team);
  if (lookup && myGroupIdx >= 0) {
    lookup.controllingTeamsCache.set(myGroupIdx, { sig: cacheSig, teams });
  }
  return teams;
}

/**
 * Selects the non-leader domestiques forming the peloton's front chase train:
 * - In `CONTROLLED` / calm tempo: 1 domestique tractor per controlling team.
 * - In `URGENT` / `FULL_GAS` Chase Coalition: 1–2 non-leader domestiques per coalition team,
 *   interleaved across squads so 3+ teams rotate smoothly and keep fresh pullers on the nose.
 * - Dig floor drops to 10% W' in `URGENT` / `FULL_GAS` so sacrificial pullers peel off cleanly
 *   the moment W' drops below 10% and a fresh replacement steps through immediately.
 */
export function getDesignatedControllingPacerIdsForGroup(
  group: PelotonGroup,
  allRiders: RiderState[],
  groups: PelotonGroup[] = [],
  options?: ChaseCoalitionOptions
): Set<string> {
  const allowUserTeamAutoCoalition = Boolean(options?.allowUserTeamAutoCoalition);
  const lookup = groups.length > 0 ? getPelotonGroupLookup(allRiders, groups) : undefined;
  const myGroupIdx = lookup ? (lookup.groupIdxById.get(group.id) ?? -1) : groups.findIndex((g) => g.id === group.id);
  const groupRiders =
    lookup && myGroupIdx >= 0
      ? lookup.groupRidersByIdx[myGroupIdx]
      : allRiders.filter((r) => group.riderIds.includes(r.id));

  if (
    group.chaseCoalition?.active &&
    (group.chaseCoalition.pacelineRiderIds.length > 0 ||
      group.chaseCoalition.filteringRiderIds.length > 0)
  ) {
    return new Set<string>([
      ...group.chaseCoalition.pacelineRiderIds,
      ...group.chaseCoalition.filteringRiderIds,
    ]);
  }

  let cacheSig = 0;
  if (lookup && myGroupIdx >= 0) {
    if (!lookup.isTeamPelotonByIdx[myGroupIdx]) {
      return new Set<string>();
    }
    cacheSig = computeControllingCacheSignature(
      group,
      groupRiders,
      groups,
      myGroupIdx,
      allowUserTeamAutoCoalition
    );
    const cached = lookup.controllingPacersCache.get(myGroupIdx);
    if (cached && cached.sig === cacheSig) {
      return cached.ids;
    }
  }

  const controllingTeams = getControllingTeamsForGroup(group, allRiders, groups, options);
  const pacerIds = new Set<string>();
  if (controllingTeams.length === 0) {
    if (lookup && myGroupIdx >= 0) {
      lookup.controllingPacersCache.set(myGroupIdx, { sig: cacheSig, ids: pacerIds });
    }
    return pacerIds;
  }

  const leadBreakGroup = myGroupIdx > 0 ? groups[0] : undefined;
  const breakThreat = evaluateBreakawayThreatForGroup(leadBreakGroup, group, allRiders);
  const isIgnorableEarlyBreak =
    myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(leadBreakGroup, group, allRiders);
  const hasBreakawayAhead =
    myGroupIdx > 0 && breakThreat.gapMeters > 20 && !isIgnorableEarlyBreak;
  const isFlatBreak = hasBreakawayAhead && breakThreat.terrainKind === 'flat';
  const isFlatOrRollingBreak =
    hasBreakawayAhead && (breakThreat.terrainKind === 'flat' || breakThreat.terrainKind === 'rolling');
  const chaseState = hasBreakawayAhead ? breakThreat.chaseState : 'CONTROLLED';
  const isFullGasChase = hasBreakawayAhead && chaseState === 'FULL_GAS';
  const isUrgentChase = hasBreakawayAhead && chaseState === 'URGENT';
  const isHighUrgencyChase = isUrgentChase || isFullGasChase;
  const isActiveBreakChase =
    hasBreakawayAhead && (isHighUrgencyChase || breakThreat.severity === 'chase' || breakThreat.severity === 'urgent');

  // Sacrificial / urgent domestiques dig down to 10% W' before immediately rotating off;
  // fresh replacements prefer >= 25% W' reserves.
  const minPacerWRatio = isHighUrgencyChase ? 0.10 : isActiveBreakChase ? 0.12 : 0.20;
  const preferredFreshWRatio = isHighUrgencyChase ? 0.25 : 0.30;

  // Each coalition team assigns 2 non-leader domestiques when no breakaway is up the road, in URGENT,
  // or when actively chasing a solo/micro or established breakaway; up to 3 on flat FULL_GAS / solo URGENT chases!
  const isEarlyBreakEstablishing = myGroupIdx > 0 && !hasBreakawayAhead;
  const isNoBreakawayPeloton = !hasBreakawayAhead && !isEarlyBreakEstablishing;
  const isCommittedActiveBreakChase =
    hasBreakawayAhead &&
    (isHighUrgencyChase ||
      isActiveBreakChase ||
      breakThreat.isSoloOrMicroBreak ||
      breakThreat.gapDelta5s >= 0.25 ||
      breakThreat.gapSeconds >= 20);
  const perTeamLimit =
    isFlatBreak && isFullGasChase && controllingTeams.length <= 3
      ? 3
      : isNoBreakawayPeloton || isCommittedActiveBreakChase
      ? 2
      : 1;

  const jobPriority = (r: RiderState): number => {
    const job = r.stageJob;
    if (!job || job === 'go-for-win') return 0;
    if (job === 'protect-third') return 1;
    if (job === 'protect-secondary') return 2;
    if (job === 'protect-leader') return 3;
    if (job === 'breakaway') return isNoBreakawayPeloton ? 4 : 0;
    return 99; // mark-gc / mark-kom do not pull on the front
  };

  const getWRatio = (r: RiderState): number =>
    r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;

  const isCurrentlyActiveTractor = (r: RiderState): boolean =>
    r.targetRole === 'pull' && r.pacelinePhase !== 'rotating-off';

  const allowUserTeamOnFlatSolo =
    allowUserTeamAutoCoalition && isFlatOrRollingBreak && breakThreat.isSoloOrMicroBreak;

  const chosenByTeam: RiderState[][] = [];
  for (const teamName of controllingTeams) {
    const teamDoms = groupRiders
      .filter((r) => {
        if (r.team !== teamName || r.isPlayer || r.teamRole !== 'domestique' || r.isBonked) {
          return false;
        }
        if (r.isUserTeam && !(allowUserTeamAutoCoalition && (isHighUrgencyChase || allowUserTeamOnFlatSolo))) {
          return false;
        }
        if (jobPriority(r) >= 90) return false;
        const wRatio = getWRatio(r);
        if (wRatio < minPacerWRatio) return false;
        // If a domestique just rotated off while depleted (< 25% W'), let a fresher teammate step in
        if (r.pacelinePhase === 'rotating-off' && wRatio < 0.25) return false;
        return true;
      })
      .sort((a, b) => {
        const aActive = isCurrentlyActiveTractor(a) ? 1 : 0;
        const bActive = isCurrentlyActiveTractor(b) ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;

        const aFresh = getWRatio(a) >= preferredFreshWRatio ? 1 : 0;
        const bFresh = getWRatio(b) >= preferredFreshWRatio ? 1 : 0;
        if (aFresh !== bFresh) return bFresh - aFresh;

        const pDiff = jobPriority(a) - jobPriority(b);
        if (pDiff !== 0) return pDiff;
        return b.wPrimeBal - a.wPrimeBal || a.bib - b.bib;
      });

    const nonPrimaryProtectors = teamDoms.filter((r) => r.stageJob !== 'protect-leader');
    const primaryProtectors = teamDoms.filter((r) => r.stageJob === 'protect-leader');
    let pool: RiderState[];
    if (isFullGasChase || (isFlatOrRollingBreak && isUrgentChase)) {
      // Full gas / Urgent flat chase: commit all non-leader domestiques (non-protectors first, then protectors)
      pool = [...nonPrimaryProtectors, ...primaryProtectors];
    } else if (isNoBreakawayPeloton) {
      // Top-team peloton tempo: rotate non-breakaway pacers + spare primary protectors first so breakaway hunters stay free to attack
      const nonPrimaryNonBreak = nonPrimaryProtectors.filter((r) => r.stageJob !== 'breakaway');
      const nonPrimaryBreak = nonPrimaryProtectors.filter((r) => r.stageJob === 'breakaway');
      const spareProtectors =
        primaryProtectors.length >= 2
          ? primaryProtectors.slice(0, primaryProtectors.length - 1)
          : nonPrimaryNonBreak.length === 0
          ? primaryProtectors
          : [];
      pool = [...nonPrimaryNonBreak, ...spareProtectors, ...nonPrimaryBreak];
    } else if (isUrgentChase || isActiveBreakChase) {
      const spareProtectors =
        primaryProtectors.length >= 2
          ? primaryProtectors.slice(0, primaryProtectors.length - 1)
          : nonPrimaryProtectors.length === 0 || (isFlatBreak && nonPrimaryProtectors.length < perTeamLimit)
          ? primaryProtectors
          : [];
      pool = [...nonPrimaryProtectors, ...spareProtectors];
    } else {
      pool = nonPrimaryProtectors.length > 0 ? nonPrimaryProtectors : teamDoms.slice(1);
    }

    // Preserve currently active tractors via hysteresis, then fill remaining slots up to perTeamLimit
    const activeInPool = pool.filter((r) => isCurrentlyActiveTractor(r));
    const chosen: RiderState[] = [];
    for (const r of activeInPool) {
      if (chosen.length >= perTeamLimit) break;
      chosen.push(r);
    }
    for (const r of pool) {
      if (chosen.length >= perTeamLimit) break;
      if (!chosen.some((c) => c.id === r.id)) {
        chosen.push(r);
      }
    }
    chosenByTeam.push(chosen);
  }

  // Interleave across coalition teams (round-robin: slot 0 of every team, then slot 1 of every team)
  // so multi-team trains rotate smoothly across squads!
  for (let slot = 0; slot < perTeamLimit; slot++) {
    for (let t = 0; t < chosenByTeam.length; t++) {
      const candidate = chosenByTeam[t][slot];
      if (candidate) {
        pacerIds.add(candidate.id);
      }
    }
  }

  if (lookup && myGroupIdx >= 0) {
    lookup.controllingPacersCache.set(myGroupIdx, { sig: cacheSig, ids: pacerIds });
  }

  return pacerIds;
}

export const SLACKER_TOKEN_PULL_DURATION_SEC = 3.0;

/**
 * Returns true when a rider in a small/medium race group is sitting in (slacking)
 * rather than contributing full Rotate & Pull turns.
 */
export function isRiderSitInSlacker(rider: RiderState, isGroupRide: boolean): boolean {
  if (isGroupRide) return false;
  if (rider.isPlayer && rider.breakawayCoopChoice === 'sit-in') return true;
  if (rider.isPlayer && rider.breakawayCoopChoice === 'pull') return false;
  return rider.targetRole === 'draft' || rider.targetRole === 'recover';
}

/**
 * Resolves the target rider whose rear wheel a rotating-off rider should drop behind
 * before merging back into the paceline:
 * - On climbs (>= 3.5% grade): slots directly behind the immediate rider behind to avoid big speed deltas.
 * - Working pullers slot behind the last working puller (ahead of sit-in slackers), capped at a handful
 *   of positions (`ROTATE_OFF_MAX_DROP_POSITIONS`) so riders in large groups don't give up 15-40 places.
 * - Sit-in slackers and Group Ride riders also cap drop depth at `ROTATE_OFF_MAX_DROP_POSITIONS` in big groups.
 * - Honors a valid latched `rotateOffTargetRiderId` mid-rotation so shuffling behind doesn't push the target deeper.
 */
export function findRotateOffSlotTargetRider(
  rider: RiderState,
  groupRiders: RiderState[],
  isGroupRide = false
): {
  targetRider: RiderState | null;
  tailRider: RiderState | null;
  otherInLine: RiderState[];
  isBehindWorkingRotation: boolean;
  isSitIn: boolean;
} {
  const otherInLine = groupRiders
    .filter(
      (o) =>
        o.id !== rider.id &&
        !o.hasFinished &&
        o.pacelinePhase !== 'rotating-off' &&
        o.targetRole !== 'attack' &&
        o.targetRole !== 'bridge' &&
        o.targetRole !== 'follow-attack'
    )
    .sort((a, b) => b.distance - a.distance);

  const tailRider = otherInLine.length > 0 ? otherInLine[otherInLine.length - 1] : null;
  const isSitIn = isRiderSitInSlacker(rider, isGroupRide);
  const isClimbing = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
  const workingPullers = isGroupRide
    ? otherInLine
    : otherInLine.filter((o) => !isRiderSitInSlacker(o, isGroupRide));

  const isBehindWorkingLine = (candidate: RiderState | null): boolean =>
    !isGroupRide &&
    !isSitIn &&
    !isClimbing &&
    candidate !== null &&
    workingPullers.length > 0 &&
    workingPullers.length < otherInLine.length &&
    candidate.id === workingPullers[workingPullers.length - 1].id;

  const candidatePool = isClimbing
    ? otherInLine
    : isGroupRide || isSitIn
    ? otherInLine
    : workingPullers.length > 0
    ? workingPullers
    : otherInLine;

  // Honor latched target mid-rotation in large packs (>8) or climbs so shuffling doesn't push drop depth deeper;
  // in <=8-rider pacelines, always slot behind the live tail of the working line even if a prior rotator just rejoined.
  if (
    (isClimbing || candidatePool.length > 8) &&
    rider.pacelinePhase === 'rotating-off' &&
    rider.rotateOffTargetRiderId
  ) {
    const latchedIdx = otherInLine.findIndex((o) => o.id === rider.rotateOffTargetRiderId);
    if (latchedIdx >= 0) {
      const latched = otherInLine[latchedIdx];
      const deltaDist = rider.distance - latched.distance;
      const climbStillImmediate =
        !isClimbing ||
        otherInLine.filter((o) => o.distance <= rider.distance + 0.8 && o.distance > latched.distance)
          .length <= 1;
      if (deltaDist >= -24 && deltaDist <= 24 && climbStillImmediate) {
        return {
          targetRider: latched,
          tailRider,
          otherInLine,
          isBehindWorkingRotation: isBehindWorkingLine(latched),
          isSitIn,
        };
      }
    }
  }

  const maxDropPositions = isClimbing
    ? ROTATE_OFF_CLIMB_MAX_DROP_POSITIONS
    : candidatePool.length <= 8
    ? candidatePool.length
    : ROTATE_OFF_MAX_DROP_POSITIONS;

  const behindOrNear = candidatePool.filter((o) => o.distance <= rider.distance + 0.8);
  let targetRider: RiderState | null = null;
  if (behindOrNear.length > 0) {
    targetRider = behindOrNear[Math.min(behindOrNear.length - 1, maxDropPositions - 1)];
  } else if (candidatePool.length > 0) {
    targetRider = candidatePool[Math.min(candidatePool.length - 1, maxDropPositions - 1)];
  }

  return {
    targetRider,
    tailRider,
    otherInLine,
    isBehindWorkingRotation: isBehindWorkingLine(targetRider),
    isSitIn,
  };
}

/**
 * Clears a rider's rotate-off state atomically so `pacelinePhase`, stage, side,
 * and target references never drift out of sync.
 */
export function clearRotateOffState(
  rider: RiderState,
  nextPhase: 'solo' | 'following'
): void {
  rider.playerRotateOffTimer = 0;
  rider.rotatingTimer = 0;
  rider.rotateOffTargetRiderId = null;
  rider.rotateOffInitialGapMeters = 0;
  rider.rotateOffStage = null;
  rider.rotateOffSide = 0;
  rider.pacelinePhase = nextPhase;
  rider.pacelineRotationState = 'WORKING_LINE';
  rider.pacelineLaneTargetM = 0.0;
}

function clearPlayerRotateOffState(
  rider: RiderState,
  nextPhase: 'solo' | 'following'
): void {
  clearRotateOffState(rider, nextPhase);
}

/**
 * Computes live distance-tapered target speed & watts for a rider currently rotating off:
 * - SWINGING_OFF: stay matched to working line while clearing laterally (>= 1.0m) first
 * - DROPPING_BACK: ease power / feather brakes along drop lane until <= target.distance - 2.2m
 * - REJOINING: match paceline speed (accelerating slightly out of draft if needed) while sliding into working lane
 */
export function computeRotateOffSpeedPlan(
  rider: RiderState,
  targetRider: RiderState | null,
  groupAvgSpeed: number
): {
  slotDistM: number;
  gapToSlotM: number;
  targetSpeedMps: number;
  shouldFeatherBrakes: boolean;
  stage: 'swing-out' | 'braking' | 'matching' | 'tucking';
  targetWatts: number;
} {
  const isClimbing = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
  const minSpeedFloor = isClimbing ? 2.0 : 4.0;
  const refSpeed = Math.max(
    isClimbing ? 2.0 : 4.5,
    targetRider ? targetRider.speed : Number.isFinite(groupAvgSpeed) ? groupAvgSpeed : rider.speed || 10.0
  );
  const slotDistM = targetRider
    ? targetRider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M
    : rider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M;
  const gapToSlotM = rider.distance - slotDistM;
  const rotState = getPacelineRotationState(rider);

  let targetSpeedMps: number;
  let shouldFeatherBrakes = false;
  let stage: 'swing-out' | 'braking' | 'matching' | 'tucking';

  if (rotState === 'SWINGING_OFF') {
    // Step A: Clear laterally FIRST before dropping pace or braking.
    // Hold speed matched to the working line / current pull pace so #2 never checks up behind us.
    targetSpeedMps = Math.max(minSpeedFloor, refSpeed, rider.speed || refSpeed);
    shouldFeatherBrakes = false;
    stage = 'swing-out';
  } else if (rotState === 'REJOINING') {
    // Step C: Behind tail wheel — match paceline speed (accelerate smoothly out of draft only if gapped behind)
    const overshootM = -gapToSlotM;
    const catchUpBoostMps =
      overshootM > 0.45 ? Math.min(1.35, (overshootM - 0.45) * 0.55) : 0.0;
    const trimForwardMps = gapToSlotM > 0.15 ? -Math.min(0.45, gapToSlotM * 0.45) : 0.0;
    targetSpeedMps = Math.max(minSpeedFloor, refSpeed + catchUpBoostMps + trimForwardMps);
    shouldFeatherBrakes = false;
    stage = 'tucking';
  } else if (isClimbing) {
    // On climbs, avoid harsh speed deltas or braking: keep strong climbing speed and ease just
    // enough (~1.6-2.2 km/h, tapering smoothly to ~0.7 km/h) for the rider directly behind to roll past cleanly.
    if (gapToSlotM > 1.2) {
      const dropDeltaMps = Math.min(0.62, 0.45 + (gapToSlotM - 1.2) * 0.06);
      targetSpeedMps = Math.max(minSpeedFloor, refSpeed - dropDeltaMps);
      shouldFeatherBrakes = false;
      stage = 'matching';
    } else if (gapToSlotM > 0.0) {
      const frac = gapToSlotM / 1.2;
      const dropDeltaMps = 0.18 + 0.27 * frac;
      targetSpeedMps = Math.max(minSpeedFloor, refSpeed - dropDeltaMps);
      shouldFeatherBrakes = false;
      stage = 'matching';
    } else {
      const overshootM = -gapToSlotM;
      const catchUpBoostMps =
        overshootM > 0.35 ? Math.min(1.1, 0.20 + (overshootM - 0.35) * 0.5) : 0.0;
      targetSpeedMps = Math.max(minSpeedFloor, refSpeed + catchUpBoostMps);
      shouldFeatherBrakes = false;
      stage = 'tucking';
    }
  } else if (gapToSlotM > 2.2) {
    // Step B (DROPPING_BACK): Well ahead of the target wheel after lateral clearance -> drop crisply
    const dropDeltaMps = Math.min(1.55, 1.0 + (gapToSlotM - 2.2) * 0.08);
    targetSpeedMps = Math.max(minSpeedFloor, refSpeed - dropDeltaMps);
    shouldFeatherBrakes = rider.speed > targetSpeedMps + 0.12;
    stage = 'braking';
  } else if (gapToSlotM > 0.0) {
    // Approaching target rear wheel: smoothly taper drop speed down to a gentle 0.25 m/s roll-past
    // so the rider clears tail - 2.2m cleanly instead of lingering side-by-side
    const frac = gapToSlotM / 2.2;
    const dropDeltaMps = 0.25 + 0.75 * frac;
    targetSpeedMps = Math.max(minSpeedFloor, refSpeed - dropDeltaMps);
    shouldFeatherBrakes = rider.speed > targetSpeedMps + 0.18 && gapToSlotM > 0.65;
    stage = gapToSlotM <= 0.65 ? 'matching' : 'braking';
  } else {
    // Cleared behind the target rear wheel: anti-drop match / gentle catch-up so we NEVER get dropped
    const overshootM = -gapToSlotM;
    const catchUpBoostMps =
      overshootM > 0.45 ? Math.min(1.45, 0.25 + (overshootM - 0.45) * 0.55) : 0.0;
    targetSpeedMps = Math.max(minSpeedFloor, refSpeed + catchUpBoostMps);
    shouldFeatherBrakes = false;
    stage = 'tucking';
  }

  let targetWatts = 0;
  if (
    rotState === 'DROPPING_BACK' &&
    !isClimbing &&
    (shouldFeatherBrakes || gapToSlotM > 1.6)
  ) {
    // Soft-pedal / coast while feathering brakes on flat/rolling/descents AFTER clearing laterally
    targetWatts = (rider.currentGradient || 0) > 0.025 ? Math.round((rider.criticalPower || 300) * 0.3) : 0;
  } else {
    const effCda = calculateEffectiveCda(rider.cdaBase || 0.31, rider.draftBenefit || 0.04, 'hoods');
    const aeroForce = calculateAeroForce(effCda, targetSpeedMps, 0, 200);
    const totalMass = (rider.weightKg || 70) + (rider.bikeWeightKg || 8);
    const rollingForce = calculateRollingResistanceForce(totalMass, rider.currentGradient || 0);
    const gravityForce = calculateGravityForce(totalMass, rider.currentGradient || 0);
    const steadyWatts = Math.max(
      0,
      Math.round(((aeroForce + rollingForce + gravityForce) * targetSpeedMps) / DRIVETRAIN_EFFICIENCY)
    );
    const speedDelta = targetSpeedMps - rider.speed;
    let adjustedWatts = steadyWatts;
    if (speedDelta > 0.1) {
      adjustedWatts += Math.round(speedDelta * totalMass * 3.0);
    } else if (isClimbing && speedDelta < -0.08) {
      // Gentle gravity-assisted ease on climbs — never slash power to a crawl
      adjustedWatts = Math.max(
        Math.round(steadyWatts * 0.68),
        steadyWatts + Math.round(speedDelta * totalMass * 1.4)
      );
    }
    targetWatts = Math.min(
      Math.round((rider.criticalPower || 300) * 1.15),
      Math.max(0, adjustedWatts)
    );
  }

  return {
    slotDistM,
    gapToSlotM,
    targetSpeedMps,
    shouldFeatherBrakes,
    stage,
    targetWatts,
  };
}

/**
 * Returns true when a rotating-off rider has dropped cleanly behind their target
 * slotting wheel (last working rider when pulling, or group tail when sitting in)
 * by >= 2.2m (bike length + buffer) so they can begin REJOINING the working lane.
 */
function isRiderClearBehindTargetForMerge(
  rider: RiderState,
  groupRiders: RiderState[]
): boolean {
  const isGroupRide = rider.raceMode === 'group-ride';
  const { targetRider, tailRider, otherInLine } = findRotateOffSlotTargetRider(
    rider,
    groupRiders,
    isGroupRide
  );
  if (otherInLine.length === 0 || !targetRider) {
    return true;
  }
  const hasDroppedBehindFront = rider.distance <= otherInLine[0].distance - 1.0;
  const hasClearedTargetRear =
    rider.distance <= targetRider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M;
  if (!hasDroppedBehindFront || !hasClearedTargetRear) {
    return false;
  }
  // When slotting mid-pack (behind a capped big-group wheel, climbing 2nd wheel, or ahead of slackers),
  // riders directly behind targetRider occupy the tight ~1.9m draft line so requiring a 3.5m empty corridor
  // would block merging and force dropping all the way to the tail. Let the pack engine open the slot smoothly.
  const isMidPackSlot = tailRider !== null && targetRider.id !== tailRider.id;
  if (isMidPackSlot) {
    return true;
  }
  return canSafelyMergeToCenter(rider, groupRiders);
}

/**
 * Advances or completes position-driven wide rotate-off for ANY rider (player or AI):
 * - No fixed 5-second cutoff: stays wide until physically clearing the last working wheel.
 * - Dynamically feathers brakes on flats/descents to drop crisply without hanging beside the puller.
 * - Enforces an anti-drop speed floor & smooth pace match so rotating riders NEVER get dropped off the back.
 */
function stepPositionBasedRotateOff(
  rider: RiderState,
  groupRiders: RiderState[],
  allRiders: RiderState[],
  dtSeconds: number,
  newlyRotatedId: string | null,
  groupAvgSpeed?: number,
  crosswindSkew: number = 0
): boolean {
  const hasLegacyTimer = (rider.playerRotateOffTimer ?? 0) > 0;
  const isRotatingPhase = rider.pacelinePhase === 'rotating-off';
  if (!hasLegacyTimer && !isRotatingPhase) return false;

  if (groupRiders.length < 2) {
    clearRotateOffState(rider, 'solo');
    return false;
  }

  // Player attacking immediately cancels rotate-off
  if (rider.isPlayer && rider.targetRole === 'attack') {
    clearRotateOffState(rider, 'following');
    return false;
  }

  const isGroupRide = rider.raceMode === 'group-ride';
  const slotInfo = findRotateOffSlotTargetRider(rider, groupRiders, isGroupRide);
  const targetRider = slotInfo.targetRider;
  rider.rotateOffTargetRiderId = targetRider?.id ?? null;

  // Latch a decisive peel-off side away from wind / opposite the working line
  if (!rider.rotateOffSide) {
    const workLane = targetRider?.lane3dM ?? rider.lane3dM ?? 0;
    rider.rotateOffSide = resolveRotateOffSide(crosswindSkew, workLane);
  }
  const isClimbing = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
  const side = rider.rotateOffSide;
  const wideCandidates = isClimbing
    ? side >= 0
      ? [ROTATE_OFF_CLIMB_LANE_M, 1.05, 1.50]
      : [-ROTATE_OFF_CLIMB_LANE_M, -1.05, -1.50]
    : side >= 0
    ? [ROTATE_OFF_WIDE_LANE_M, 1.60, 1.30]
    : [-ROTATE_OFF_WIDE_LANE_M, -1.60, -1.30];

  if (rider.id === newlyRotatedId) {
    if (targetRider) {
      rider.rotateOffInitialGapMeters = Math.max(
        1.5,
        rider.distance - (targetRider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M)
      );
    }
    rider.pacelinePhase = 'rotating-off';
    rider.pacelineRotationState = 'SWINGING_OFF';
    rider.playerRotateOffTimer = 0;
    rider.rotatingTimer = 0;
    rider.rotateOffStage = 'swing-out';
    rider.pacelineLaneTargetM = pickClearLaneOffset(rider, wideCandidates, groupRiders);
    return true;
  }

  // Ensure initial gap is populated if entered directly (e.g. from triggerPlayerRotateOff or tests)
  if ((rider.rotateOffInitialGapMeters ?? 0) <= 0 && targetRider) {
    rider.rotateOffInitialGapMeters = Math.max(
      1.5,
      rider.distance - (targetRider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M)
    );
  }

  const refGroupSpeed =
    groupAvgSpeed ??
    groupRiders.reduce((s, r) => s + r.speed, 0) / Math.max(1, groupRiders.length);
  const nextRotatingTimer = (rider.rotatingTimer || 0) + dtSeconds;
  const emergencyTimedOut = nextRotatingTimer >= ROTATE_OFF_EMERGENCY_TIMEOUT_SEC;

  const finalizeMergeToWorkingLine = () => {
    if (targetRider && !rider.isTrainerControlled) {
      const gapToTarget = targetRider.distance - rider.distance;
      rider.speed =
        gapToTarget <= 2.5
          ? targetRider.speed
          : Math.max(rider.speed, targetRider.speed);
      if (gapToTarget <= 2.75 && !isManuallyPacedPlayer(rider)) {
        const steadyFollowWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed,
          targetSpeedMps: targetRider.speed,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: Math.max(rider.draftBenefit || 0, 0.35),
          posture: rider.posture || 'hoods',
        });
        rider.power = Math.min(rider.power, Math.max(steadyFollowWatts, targetRider.power));
        rider.targetPower = rider.power;
      }
    }
    if (slotInfo.isBehindWorkingRotation && !slotInfo.isSitIn) {
      if (rider.isPlayer) {
        rider.recentSpeech = 'Slotted behind rotation!';
        rider.recentSpeechTimer = 1.8;
      } else if (tryClaimRaceComment(allRiders, 'Slotted behind rotation!')) {
        rider.recentSpeech = 'Slotted behind rotation!';
        rider.recentSpeechTimer = 1.8;
      }
      tryApplyDirectStatusEmoji(rider, '🚴', 1.6, 25.0);
    } else if (!rider.isPlayer) {
      rider.recentSpeech = null;
      rider.recentSpeechTimer = 0;
      tryApplyDirectStatusEmoji(rider, '🚴', 1.2, 25.0);
    }
    clearRotateOffState(rider, 'following');
  };

  if (emergencyTimedOut) {
    finalizeMergeToWorkingLine();
    return false;
  }

  const riderX = getRiderLateralMeters(rider);
  const workX = getPacelineWorkingLaneX(rider, targetRider);
  const latFromWorkM = Math.abs(riderX - workX);
  const isClearLong = isRiderClearBehindTargetForMerge(rider, groupRiders);

  let rotState = getPacelineRotationState(rider);
  if (rotState === 'SWINGING_OFF') {
    if (isClearLong) {
      rotState = 'REJOINING';
    } else if (latFromWorkM >= ROTATE_OFF_LATERAL_CLEARANCE_M) {
      rotState = 'DROPPING_BACK';
    }
  } else if (rotState === 'DROPPING_BACK') {
    if (isClearLong) {
      rotState = 'REJOINING';
    }
  } else if (rotState === 'REJOINING') {
    if (
      targetRider &&
      rider.distance > targetRider.distance - BIKE_LENGTH &&
      latFromWorkM >= 0.45
    ) {
      // Never linger side-by-side with the tail rider: drop back cleanly behind the tail first.
      rotState = 'DROPPING_BACK';
    }
  }

  rider.pacelineRotationState = rotState;

  // Complete REJOINING -> WORKING_LINE only once cleanly behind tail wheel AND back inside workingLaneX (< 0.2m)
  if (
    rotState === 'REJOINING' &&
    isClearLong &&
    latFromWorkM < ROTATE_OFF_REJOIN_LATERAL_TOLERANCE_M
  ) {
    finalizeMergeToWorkingLine();
    return false;
  }

  const plan = computeRotateOffSpeedPlan(rider, targetRider, refGroupSpeed);

  // Anti-drop emergency guard: if rider drifted too far behind target wheel, accelerate onto the wheel
  // (rejoining into workingLaneX immediately rather than dropping off the back).
  const emergencyOvershootM = isClimbing ? -1.8 : -2.6;
  if (targetRider && plan.gapToSlotM < emergencyOvershootM) {
    rider.speed = Math.max(rider.speed, targetRider.speed + (isClimbing ? 0.3 : 0.45));
    if (latFromWorkM < 0.55 || plan.gapToSlotM < emergencyOvershootM - 1.2) {
      clearRotateOffState(rider, 'following');
      return false;
    }
    rotState = 'REJOINING';
    rider.pacelineRotationState = 'REJOINING';
  }

  // Active speed regulation: gentle brake feathering on flats/descents, subtle gravity ease on climbs,
  // and an anti-drop speed floor near/past the target rear wheel (applies to BOTH AI and Player).
  if (dtSeconds > 0) {
    const speedErr = plan.targetSpeedMps - rider.speed;
    if (speedErr < -0.04) {
      const decelRate = isClimbing
        ? Math.min(0.85, Math.max(0.35, -speedErr * 1.1))
        : rotState === 'SWINGING_OFF' || rotState === 'REJOINING'
        ? Math.min(0.9, Math.max(0.35, -speedErr * 1.1))
        : Math.min(2.4, Math.max(1.25, -speedErr * 2.2));
      rider.speed = Math.max(plan.targetSpeedMps, rider.speed - decelRate * dtSeconds);
    } else if (speedErr > 0.06) {
      // Anti-drop pace match / gentle acceleration back up to group speed
      const matchRate = Math.min(2.6, Math.max(1.2, speedErr * 2.5));
      rider.speed = Math.min(plan.targetSpeedMps, rider.speed + matchRate * dtSeconds);
    }

    // Hard anti-drop floor near the target wheel: tighter on climbs to protect climbing momentum
    const floorRangeM = isClimbing ? 1.5 : 1.2;
    if (targetRider && (rotState === 'REJOINING' || plan.gapToSlotM <= floorRangeM)) {
      const antiDropFloor = isClimbing
        ? Math.max(2.0, targetRider.speed - 0.2)
        : Math.max(4.0, targetRider.speed - 0.35);
      if (rider.speed < antiDropFloor) {
        rider.speed = Math.min(antiDropFloor, rider.speed + 2.5 * dtSeconds);
      }
    }
  }

  rider.pacelinePhase = 'rotating-off';
  rider.pacelineRotationState = rotState;
  rider.playerRotateOffTimer = 0;
  rider.rotatingTimer = nextRotatingTimer;
  rider.rotateOffStage =
    rotState === 'SWINGING_OFF'
      ? 'swing-out'
      : rotState === 'REJOINING'
      ? 'tucking'
      : plan.stage;
  rider.pacelineLaneTargetM =
    rotState === 'REJOINING'
      ? (targetRider?.pacelineLaneTargetM ?? 0.0)
      : pickClearLaneOffset(rider, wideCandidates, groupRiders);
  return true;
}

function stepPlayerRotateOffState(
  rider: RiderState,
  groupRiders: RiderState[],
  dtSeconds: number,
  newlyRotatedId: string | null,
  groupAvgSpeed?: number,
  allRiders: RiderState[] = groupRiders,
  crosswindSkew: number = 0
): boolean {
  if (!rider.isPlayer) return false;
  return stepPositionBasedRotateOff(
    rider,
    groupRiders,
    allRiders,
    dtSeconds,
    newlyRotatedId,
    groupAvgSpeed,
    crosswindSkew
  );
}

/**
 * Returns crisp, group-size-scaled standard pull duration (15s to 25s) for small/medium race groups (2-8 riders).
 */
export function getSmallGroupStandardPullDurationSec(groupSize: number): number {
  if (groupSize <= 2) return 15.0;
  if (groupSize === 3) return 18.0;
  if (groupSize <= 5) return 22.0;
  return 25.0;
}

export const PELOTON_TWO_ABREAST_LANES = [-0.62, 0.62] as const;
export const PELOTON_THREE_ABREAST_LANES = [-0.98, 0.0, 0.98] as const;
export const TRACTOR_OUTSIDE_WIND_LANES = [-1.72, -1.85, -1.55] as const;
export const CLOSED_LOOP_TARGET_CATCH_METERS = 4000;

function stableRiderLaneHash(rider: Pick<RiderState, 'id' | 'bib' | 'team'>): number {
  if (typeof rider.bib === 'number' && Number.isFinite(rider.bib) && rider.bib > 0) {
    return Math.abs(Math.floor(rider.bib));
  }
  const str = `${rider.team ?? ''}:${rider.id}`;
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash * 31) + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * Computes a deterministic, persistent 2- or 3-abreast peloton formation rail (in meters) for
 * non-train peloton body riders so large groups always spread cleanly across the asphalt instead of
 * bunching into a single-file centerline knot.
 *
 * - Small groups (< 6 riders), Group Ride mode, player riders, and active front chase-train riders
 *   return 0.0 (preserving single-file pacelines, breakaways, and player center-line controls).
 * - 6–11 rider pelotons spread 2 abreast ([-0.62m, +0.62m]).
 * - 12+ rider pelotons spread 3 abreast ([-0.98m, 0.00m, +0.98m]), with protected leaders biased
 *   lightly toward the sheltered center rail while maintaining balanced width across all 3 rails.
 */
export function getPelotonFormationLaneOffset(
  rider: RiderState,
  groupRiders: RiderState[],
  activeFrontTrainIds?: ReadonlySet<string>
): number {
  if (
    rider.isPlayer ||
    rider.raceMode === 'group-ride' ||
    groupRiders.length < 6 ||
    rider.pacelinePhase === 'pulling' ||
    rider.pacelinePhase === 'rotating-off' ||
    (activeFrontTrainIds && activeFrontTrainIds.has(rider.id))
  ) {
    return 0.0;
  }

  const hash = stableRiderLaneHash(rider);
  if (groupRiders.length < 12) {
    return PELOTON_TWO_ABREAST_LANES[hash % 2];
  }

  // 12+ rider peloton: 3 abreast [-0.98m, 0.0m, +0.98m]
  // Team primary leaders favor the sheltered center rail (~50%) with overflow evenly to upper/lower rails
  if (rider.teamRole === 'leader') {
    const slot = hash % 4;
    if (slot === 0 || slot === 1) return 0.0;
    return slot === 2 ? -0.98 : 0.98;
  }

  return PELOTON_THREE_ABREAST_LANES[hash % 3];
}

/**
 * Finds an available teammate riding directly within drafting distance ahead in the
 * same group so pack riders softly prefer tucking onto a teammate's wheel (improving
 * lead-out trains and team cohesion) while never leaving real draft for a distant or
 * blocked teammate.
 */
export function findPreferredTeammateWheelAhead(
  rider: RiderState,
  groupRiders: RiderState[],
  localPeers: RiderState[],
  groupPaceMps: number
): RiderState | null {
  if (!rider.team || rider.raceMode === 'group-ride' || groupRiders.length < 2) {
    return null;
  }

  let closestAnyAheadGap = Infinity;
  for (let i = 0; i < groupRiders.length; i++) {
    const o = groupRiders[i];
    if (o.id === rider.id || o.hasFinished || isRiderRotatingOff(o)) continue;
    const gap = o.distance - rider.distance;
    if (gap >= 1.4 && gap < closestAnyAheadGap) {
      closestAnyAheadGap = gap;
    }
  }

  let bestTeammate: RiderState | null = null;
  let bestScore = -Infinity;

  for (let i = 0; i < groupRiders.length; i++) {
    const tm = groupRiders[i];
    if (tm.id === rider.id || tm.hasFinished || tm.team !== rider.team) continue;
    if (
      isRiderRotatingOff(tm) ||
      tm.isBonked ||
      tm.targetRole === 'recover' ||
      tm.isPullOrderRecovering
    ) {
      continue;
    }

    const gap = tm.distance - rider.distance;
    // Must be inside genuine drafting contact (1.6m–6.2m ahead) and holding pack speed
    if (gap < 1.6 || gap > 6.2) continue;
    if (tm.speed < groupPaceMps - 0.35) continue;

    // Soft preference only: do not abandon a much closer drafting wheel to chase a far teammate
    if (closestAnyAheadGap < Infinity && gap - closestAnyAheadGap > 2.4) continue;

    const tmLane = Math.max(-1.25, Math.min(1.25, tm.pacelineLaneTargetM ?? tm.lane3dM ?? 0));
    if (isLaneOccupied(rider, tmLane, localPeers, 1.35, 1.75, 0.42)) continue;

    const isLeadOutOrPull =
      tm.targetRole === 'pull' ||
      tm.pacelinePhase === 'pulling' ||
      tm.targetRole === 'attack' ||
      tm.targetRole === 'bridge';
    const laneShift = Math.abs(tmLane - (rider.lane3dM ?? 0));
    const score =
      (isLeadOutOrPull ? 2.2 : 0.8) -
      gap * 0.45 -
      laneShift * 0.4;

    if (score > bestScore) {
      bestScore = score;
      bestTeammate = tm;
    }
  }

  return bestTeammate;
}

/**
 * Front-row proximity threshold (meters behind group's foremost active rider)
 * required for the human player to be considered taking a pull on the front.
 */
export const PLAYER_FRONT_ROW_TOLERANCE_METERS = 3.0;

/**
 * Maximum longitudinal gap (meters behind group's foremost active rider) for
 * the human player to count as physically sitting in 2nd wheel (Up Next).
 */
export const PLAYER_SECOND_WHEEL_MAX_GAP_METERS = 4.5;

/**
 * Returns the road distance (meters) of the foremost active, non-rotating-off
 * rider in the given group.
 */
export function getGroupFrontRiderDistance(groupRiders: RiderState[]): number | null {
  let maxDist = -Infinity;
  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (r.hasFinished || r.pacelinePhase === 'rotating-off') continue;
    if (r.distance > maxDist) maxDist = r.distance;
  }
  if (maxDist === -Infinity) {
    for (let i = 0; i < groupRiders.length; i++) {
      const r = groupRiders[i];
      if (!r.hasFinished && r.distance > maxDist) maxDist = r.distance;
    }
  }
  return maxDist === -Infinity ? null : maxDist;
}

/**
 * Returns true when the player is physically in the front row of a 2+ rider group
 * (within `frontToleranceMeters` — default 3.0m — of the group's foremost active rider)
 * and not currently rotating off.
 */
export function isPlayerAtGroupFront(
  player: RiderState,
  groupRiders: RiderState[],
  frontToleranceMeters: number = PLAYER_FRONT_ROW_TOLERANCE_METERS
): boolean {
  if (player.hasFinished || groupRiders.length < 2) return false;
  if (player.pacelinePhase === 'rotating-off' || (player.playerRotateOffTimer ?? 0) > 0) {
    return false;
  }
  const frontDist = getGroupFrontRiderDistance(groupRiders);
  if (frontDist === null) return false;
  return frontDist - player.distance <= frontToleranceMeters;
}

/**
 * Returns true when the player is physically sitting in 2nd wheel directly behind
 * the group's foremost active rider (2nd by distance and within drafting contact).
 */
export function isPlayerPhysicallySecondWheel(
  player: RiderState,
  groupRiders: RiderState[],
  maxGapMeters: number = PLAYER_SECOND_WHEEL_MAX_GAP_METERS
): boolean {
  if (player.hasFinished || groupRiders.length < 2) return false;
  if (player.pacelinePhase === 'rotating-off' || (player.playerRotateOffTimer ?? 0) > 0) {
    return false;
  }
  const inLine = groupRiders
    .filter((r) => !r.hasFinished && r.pacelinePhase !== 'rotating-off')
    .sort((a, b) => b.distance - a.distance);
  if (inLine.length < 2 || inLine[1].id !== player.id) return false;
  const gapBehindLeader = inLine[0].distance - player.distance;
  return gapBehindLeader >= 0 && gapBehindLeader <= maxGapMeters;
}

/**
 * Determines whether the human player is actively pulling at the front row of a group.
 * Requires being physically within 3.0m of the group leader, and distinguishes
 * front-row pulling from drafting calmly in 2nd wheel (which stays 'following' / Up Next).
 */
function isPlayerFrontRowPulling(
  player: RiderState,
  group: PelotonGroup,
  groupRiders: RiderState[],
  activePullerId: string | null,
  isInStructuredQueue: boolean,
  isGroupRide: boolean
): boolean {
  if (!isPlayerAtGroupFront(player, groupRiders)) return false;
  if (isGroupRide) {
    return (
      player.id === activePullerId ||
      (activePullerId === null && player.id === group.leaderId)
    );
  }
  // Inside an active structured rotation queue that explicitly includes the player
  // (e.g., small breakaway or Domestique Team Pace train), honor activePullerId so
  // only the active turn holder shows PULLING and a just-rotated-off player stays following.
  if (isInStructuredQueue && activePullerId !== null) {
    return player.id === activePullerId;
  }
  if (player.id === activePullerId || player.id === group.leaderId) {
    return true;
  }
  if (player.targetRole === 'pull') {
    const frontDist = getGroupFrontRiderDistance(groupRiders);
    if (frontDist === null) return false;
    const gapBehindFront = Math.max(0, frontDist - player.distance);
    // Nose-to-nose at the front (<=0.85m) or side-by-side in the wind (<12% draft) within 3m front row
    return gapBehindFront <= 0.85 || (player.draftBenefit ?? 0) < 0.12;
  }
  return false;
}

/**
 * Updates the explicit turn order, pull timer, lane positions, and group cooperation harmony for all peloton pacelines.
 * Enforces crisp multi-team chase-train rotation (16-20s in active chases), 2-3 abreast peloton body formation,
 * lateral shoulder drop-backs, and group harmony tracking.
 */
export function updateGroupPacelines(
  groups: PelotonGroup[],
  allRiders: RiderState[],
  dtSeconds: number,
  playerTeamOrder?: TeamOrder,
  groupRidePullDurationSec: number = GROUP_RIDE_PULL_DURATION_SEC,
  isNeutralized: boolean = false,
  hasExplicitPlayerTeamOrder?: boolean,
  crosswindSkew: number = 0,
  sprintTrainState?: SprintTrainCoordinatorState | null,
  sampleLookaheadCurvatureRadPerM?: ((distM: number) => number) | null,
  teamTacticsContext?: TeamTacticsContextState
): void {
  const allowUserTeamAutoCoalition =
    hasExplicitPlayerTeamOrder !== undefined
      ? !hasExplicitPlayerTeamOrder
      : playerTeamOrder === undefined;
  const isUserBreakawayChaseCommand = Boolean(
    playerTeamOrder === 'chase' &&
      (!teamTacticsContext ||
        (teamTacticsContext.hasActiveChaseTarget &&
          teamTacticsContext.chaseSubMode === 'breakaway'))
  );
  const resolvedGroupRidePullSec = clampGroupRidePullDuration(groupRidePullDurationSec);
  advanceRaceCommentTime(allRiders, dtSeconds);
  if (!isChaingangField(allRiders)) {
    updateGroupRideRegroupState(groups, allRiders, dtSeconds);
  }
  if (!isNeutralized) {
    updateChaseCoalitions(groups, allRiders, dtSeconds, {
      allowUserTeamAutoCoalition,
      forceIncludeUserTeam: isUserBreakawayChaseCommand,
      catchTargetDistanceM: isUserBreakawayChaseCommand
        ? TEAM_TACTICS_CONFIG.chase.coalitionCatchTargetM
        : undefined,
      crosswindSkew,
      sprintTrainState,
      sampleLookaheadCurvatureRadPerM,
    });
  }
  const lookup = getPelotonGroupLookup(allRiders, groups);
  const focusedPlayer = allRiders.find((r) => r.isPlayer && !r.hasFinished);
  const aheadTeamsByGroupIdx: Set<string>[] = [];
  const runningAheadTeams = new Set<string>();
  for (let i = 0; i < groups.length; i++) {
    aheadTeamsByGroupIdx.push(new Set(runningAheadTeams));
    const gRiders = lookup.groupRidersByIdx[i];
    for (let j = 0; j < gRiders.length; j++) {
      const gr = gRiders[j];
      if (!gr.hasFinished && gr.raceMode === 'team' && gr.team) {
        runningAheadTeams.add(gr.team);
      }
    }
  }
  const clearRiderFormationMirror = (r: RiderState): void => {
    r.raceFormationMode = undefined;
    r.raceFormationBucket = undefined;
    r.raceFormationPhase = undefined;
    r.raceFormationLaneOffsetM = undefined;
    r.raceFormationFollowRiderId = undefined;
    r.raceFormationSpeedDeltaMps = undefined;
  };
  const totalDistMetersForFormation = Math.max(
    1000,
    (getActiveRoute()?.totalDistanceKm || 48.5) * 1000
  );

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    if (group.chatterCooldown && group.chatterCooldown > 0) {
      group.chatterCooldown = Math.max(0, group.chatterCooldown - dtSeconds);
    }
    const groupRiders = lookup.groupRidersByIdx[gIdx];
    if (groupRiders.length < 2) {
      // Solo rider or empty group: reset paceline state and clear any active rotate-off timer
      for (const r of groupRiders) {
        clearRiderFormationMirror(r);
        if (r.isPlayer && ((r.playerRotateOffTimer ?? 0) > 0 || r.pacelinePhase === 'rotating-off')) {
          clearPlayerRotateOffState(r, 'solo');
        }
        if (r.targetRole === 'attack' || r.targetRole === 'bridge' || r.targetRole === 'follow-attack') continue;
        r.pacelinePhase = 'solo';
        r.pacelineLaneTargetM = 0.0;
        r.harmony = 100;
      }
      group.pacelineState = undefined;
      group.raceFormation = undefined;
      group.raceFormationDirectives = undefined;
      group.raceFormationHud = undefined;
      group.harmony = 100;
      group.pullerRatio = 1.0;
      continue;
    }

    const isGroupRide = groupRiders.some((r) => r.raceMode === 'group-ride');
    const hasChaingangRider = groupRiders.some((r) => r.chaingangPhase !== undefined);
    if (isGroupRide && hasChaingangRider) {
      // Chaingang conveyor belt manages its own position-driven rotation & lane targets
      for (const r of groupRiders) {
        clearRiderFormationMirror(r);
      }
      group.raceFormation = undefined;
      group.raceFormationDirectives = undefined;
      group.raceFormationHud = undefined;
      continue;
    }
    const isLargeTeamPeloton = !isGroupRide && isTeamPelotonGroup(groupRiders);
    const isSmallBreakawayGroup =
      !isGroupRide &&
      !isLargeTeamPeloton &&
      groupRiders.length >= 2 &&
      groupRiders.length <= 6;

    // Step dynamic RaceFormation engine for multi-rider race groups (zero lane3dM side effects).
    let activeRaceFormationState: RaceFormationState | undefined = undefined;
    if (isGroupRide || hasChaingangRider) {
      for (const r of groupRiders) {
        clearRiderFormationMirror(r);
      }
      group.raceFormation = undefined;
      group.raceFormationDirectives = undefined;
      group.raceFormationHud = undefined;
    } else {
      const distToGoMeters = Math.max(0, totalDistMetersForFormation - group.leadDistance);
      const hasGroupAhead = gIdx > 0 && group.gapToNextAheadMeters > 18;
      const urgency: RaceFormationUrgency =
        group.chaseState === 'FULL_GAS' ||
        (distToGoMeters <= 10000 && hasGroupAhead && group.chaseState === 'URGENT')
          ? 'full_gas'
          : group.chaseState === 'URGENT' ||
            Boolean(group.chaseCoalition?.active) ||
            (hasGroupAhead && (playerTeamOrder === 'chase' || group.gapToNextAheadMeters < 1800))
          ? 'hard_chase'
          : 'cruise';

      let sumGrad = 0;
      let sumPower = 0;
      let anyActiveSprintTrain = false;
      const pullTeamCounts = new Map<string, number>();
      let singleTeamPullCount = 0;
      for (let i = 0; i < groupRiders.length; i++) {
        const gr = groupRiders[i];
        sumGrad += gr.currentGradient || 0;
        sumPower += gr.power || 0;
        if (gr.sprintTrainStatus && gr.sprintTrainStatus !== 'IDLE') {
          anyActiveSprintTrain = true;
        }
        const isWorkingTeamPacer =
          gr.targetRole === 'pull' ||
          (gr.raceFormationBucket === 'working' &&
            !gr.isBonked &&
            !gr.isRecoveringWPrime &&
            gr.targetRole !== 'recover');
        if (isWorkingTeamPacer && gr.team) {
          const nextCnt = (pullTeamCounts.get(gr.team) ?? 0) + 1;
          pullTeamCounts.set(gr.team, nextCnt);
          if (nextCnt > singleTeamPullCount) singleTeamPullCount = nextCnt;
        }
      }
      const avgGradient = sumGrad / groupRiders.length;
      const groupAvgPower = sumPower / groupRiders.length;
      const focusedTeamInGroup = Boolean(
        focusedPlayer?.team && group.riderIds.includes(focusedPlayer.id)
      );
      const hasSingleTeamDominantTrain =
        anyActiveSprintTrain ||
        Boolean(group.chaseCoalition?.active) ||
        (focusedTeamInGroup &&
          (playerTeamOrder === 'control' || playerTeamOrder === 'break') &&
          singleTeamPullCount >= 2) ||
        (pullTeamCounts.size === 1 &&
          singleTeamPullCount >= Math.max(2, Math.ceil(groupRiders.length * 0.5)) &&
          groupRiders.length >= 6);

      const aheadTeamSet = aheadTeamsByGroupIdx[gIdx];
      const formationInputs: RaceFormationRiderInput[] = groupRiders.map((r) => {
        const hasPullingTeammateDom = getActiveTeamPullingDomsInGroup(r, groupRiders).length > 0;
        const isPlayerPullCoop = Boolean(
          r.isPlayer && isSmallBreakawayGroup && r.breakawayCoopChoice === 'pull'
        );
        const isPlayerSitInCoop = Boolean(
          r.isPlayer && isSmallBreakawayGroup && r.breakawayCoopChoice === 'sit-in'
        );
        const isProtectedLeaderBehindDom = Boolean(
          r.targetRole === 'draft' &&
            !(r.isPlayer && (playerTeamOrder === 'work' || isPlayerPullCoop)) &&
            hasPullingTeammateDom
        );
        const isPlayerSitInTeamDom = Boolean(
          playerTeamOrder === 'sit-in' &&
            focusedTeamInGroup &&
            r.raceMode === 'team' &&
            r.team === focusedPlayer?.team &&
            r.teamRole === 'domestique' &&
            !r.isPlayer &&
            !(r.stageJob === 'breakaway' && groupRiders.length <= 6)
        );
        const isNonPullingProtector = Boolean(
          r.raceMode === 'team' &&
            r.teamRole === 'domestique' &&
            !r.isPlayer &&
            r.stageJob?.startsWith('protect-') &&
            r.targetRole !== 'pull'
        );
        const isExistingFormationWorker = Boolean(
          !r.isPlayer &&
            r.raceFormationBucket === 'working' &&
            (r.raceFormationPhase === 'drafting' ||
              r.raceFormationPhase === 'swinging_off' ||
              r.raceFormationPhase === 'chaingang_recovering' ||
              r.raceFormationPhase === 'pulling' ||
              r.raceFormationPhase === 'chaingang_advancing') &&
            !r.isBonked &&
            !r.isRecoveringWPrime &&
            r.targetRole !== 'recover' &&
            !isProtectedLeaderBehindDom
        );
        const willingness: 'pull' | 'slacker' | 'sit-in' =
          isPlayerSitInCoop ||
          isPlayerSitInTeamDom ||
          isNonPullingProtector ||
          (!isPlayerPullCoop &&
            !isExistingFormationWorker &&
            (r.targetRole === 'draft' || r.targetRole === 'recover'))
            ? 'sit-in'
            : 'pull';
        const manualLaneSide = r.isPlayer ? getEffectivePlayerLaneSide(r) : null;
        const playerLaneSideDir =
          manualLaneSide === 'left' ? -1 : manualLaneSide === 'right' ? 1 : 0;
        const playerPowerSurging =
          r.isPlayer &&
          ((r.power || 0) >= Math.max(Math.max(120, r.criticalPower || 300) * 1.22, groupAvgPower + 120) ||
            (r.speed || 0) >= (group.avgSpeed || 0) + 1.2);
        const playerHasSurgeIntent = r.isPlayer
          ? Boolean(
              playerPowerSurging ||
                (r.surgeSlipTimerSec ?? 0) > 0 ||
                r.isMovingUp ||
                (r.attackCommitTimer ?? 0) > 0 ||
                (r.sprintElapsedSeconds ?? 0) > 0
            )
          : false;

        return {
          id: r.id,
          distanceMeters: r.distance,
          speedMps: r.speed,
          wPrimeRatio: r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0,
          isBonked: Boolean(r.isBonked),
          isRecoveringWPrime: Boolean(r.isRecoveringWPrime || r.isPullOrderRecovering),
          role: r.targetRole,
          willingness,
          isProtectedLeaderBehindDom,
          hasTeammateAhead: Boolean(
            r.raceMode === 'team' && r.team && gIdx > 0 && aheadTeamSet.has(r.team)
          ),
          sprintTrainStatus: r.sprintTrainStatus,
          chaseStatus: r.chaseStatus,
          manualHold: Boolean(
            r.controlMode === 'manual' ||
              (!r.isPlayer && (r.manualOrderTimer ?? 0) > 0) ||
              r.isHoldingLeaderNose
          ),
          isPlayer: r.isPlayer,
          playerLaneSideDir,
          playerHasSurgeIntent,
        };
      });

      const rfStep = stepRaceFormation(
        group.raceFormation ?? createInitialRaceFormationState(),
        formationInputs,
        {
          urgency,
          avgGradient,
          distToGoMeters,
          isNeutralized,
          hasSingleTeamDominantTrain,
        },
        dtSeconds
      );
      group.raceFormation = rfStep.state;
      group.raceFormationDirectives = rfStep.directivesByRiderId;
      group.raceFormationHud = rfStep.hudSummary;

      if (rfStep.state.mode === 'RACE_PACELINE' || rfStep.state.mode === 'RACE_CHAINGANG') {
        activeRaceFormationState = rfStep.state;
        const workingSet = new Set(rfStep.state.workingIds);
        const tailSet = new Set(rfStep.state.tailPocketIds);
        for (const r of groupRiders) {
          const dir = rfStep.directivesByRiderId[r.id];
          r.raceFormationMode = rfStep.state.mode;
          r.raceFormationBucket = workingSet.has(r.id)
            ? 'working'
            : tailSet.has(r.id)
            ? 'tail_pocket'
            : 'detached';
          r.raceFormationPhase = dir?.phase;
          r.raceFormationLaneOffsetM = dir?.targetLaneOffsetM ?? null;
          r.raceFormationFollowRiderId = dir?.followRiderId ?? null;
          r.raceFormationSpeedDeltaMps = dir?.speedDeltaMps ?? 0;
        }
      } else {
        for (const r of groupRiders) {
          clearRiderFormationMirror(r);
        }
      }
    }

    // Group Cooperation & Harmony Metric:
    // Pullers are those with targetRole === 'pull', honoring explicit player Breakaway Cooperation stance
    const pullers = groupRiders.filter((r) => {
      if (isSmallBreakawayGroup && r.isPlayer && r.breakawayCoopChoice === 'sit-in') {
        return false;
      }
      if (
        isSmallBreakawayGroup &&
        r.isPlayer &&
        r.breakawayCoopChoice === 'pull' &&
        !r.isBonked
      ) {
        return true;
      }
      return r.targetRole === 'pull';
    });
    const pullerRatio = activeRaceFormationState
      ? activeRaceFormationState.workingIds.length /
        Math.max(
          1,
          activeRaceFormationState.workingIds.length +
            activeRaceFormationState.tailPocketIds.length
        )
      : groupRiders.length > 0
      ? pullers.length / groupRiders.length
      : 1.0;
    group.pullerRatio = pullerRatio;

    if (group.harmony === undefined) {
      group.harmony = 100;
    }

    // Advance drain protection timer if active (e.g. 10s immunity after attack)
    if (group.drainProtectionTimer && group.drainProtectionTimer > 0) {
      group.drainProtectionTimer = Math.max(0, group.drainProtectionTimer - dtSeconds);
    }

    const isAllSitIn = !isGroupRide && pullers.length === 0;

    if (isGroupRide) {
      group.harmony = 100;
    } else if (isAllSitIn) {
      // All riders in group are sitting in: unified alignment, harmony recharges fast (+3.0 pts/sec)
      group.harmony = Math.min(100, group.harmony + 3.0 * dtSeconds);
    } else if (isLargeTeamPeloton) {
      // Multi-team pro pelotons operate calmly with 1-2 controlling squads pacing;
      // having most riders sit in around their leaders does not cause harmony panic.
      group.harmony = Math.min(100, group.harmony + 1.5 * dtSeconds);
    } else if (pullerRatio >= 0.80) {
      // If >= 80% taking pulls, harmony fills up slowly (+0.5 pts/sec)
      group.harmony = Math.min(100, group.harmony + 0.5 * dtSeconds);
    } else if (group.drainProtectionTimer && group.drainProtectionTimer > 0) {
      // Drain protection immunity active: harmony does not drain
    } else {
      // If < 80% and unprotected, drains at half rate: drainRate = (0.80 - pullerRatio) * 2.5
      const drainRate = (0.80 - pullerRatio) * 2.5;
      group.harmony = Math.max(0, group.harmony - drainRate * dtSeconds);
    }

    // Assign harmony to riders in this group:
    // - If isGroupRide or isAllSitIn: all riders stay calm/synchronized
    // - In mixed groups: Sit-in riders are content (100), while pullers experience group harmony strain
    for (const r of groupRiders) {
      if (isGroupRide) {
        r.harmony = 100;
      } else if (isAllSitIn || isLargeTeamPeloton) {
        r.harmony = group.harmony;
      } else if (isSmallBreakawayGroup && r.isPlayer && r.breakawayCoopChoice === 'sit-in') {
        r.harmony = 100;
      } else if (isSmallBreakawayGroup && r.isPlayer && r.breakawayCoopChoice === 'pull') {
        r.harmony = group.harmony;
      } else if (r.targetRole === 'draft' || r.targetRole === 'recover') {
        r.harmony = 100;
      } else {
        r.harmony = group.harmony;
      }
    }

    // Active Multi-Team ChaseCoalition takeover:
    // When a breakaway is ahead of this team peloton, ChaseCoalition manages the front rotating
    // chase paceline, outside-filtering move-ups, and peel-offs directly while passive peloton
    // riders stay tucked in their 2-3 abreast peloton draft rails.
    const activeChaseCoalition = group.chaseCoalition;
    if (
      !isGroupRide &&
      !isNeutralized &&
      isLargeTeamPeloton &&
      activeChaseCoalition &&
      activeChaseCoalition.active &&
      (activeChaseCoalition.pacelineRiderIds.length > 0 ||
        activeChaseCoalition.filteringRiderIds.length > 0)
    ) {
      const ccQueue = [
        ...activeChaseCoalition.pacelineRiderIds,
        ...activeChaseCoalition.filteringRiderIds,
      ];
      const ccFrontId = ccQueue[0] ?? group.leaderId;
      const ccFrontRider = groupRiders.find((r) => r.id === ccFrontId);
      group.pacelineState = {
        queue: ccQueue,
        activePullerId: ccFrontId,
        phase: 'pulling',
        phaseTimer: ccFrontRider?.chasePullElapsedSec ?? 0,
        pullDuration: ccFrontRider?.chasePullTargetSec ?? 45,
        dropDuration: 0,
      };

      const ccFrontSet = new Set<string>(ccQueue);
      const isFormationPelotonForCc = groupRiders.length >= 6;
      for (const r of groupRiders) {
        // Never overwrite active ChaseCoalition or SprintTrain riders
        if (
          (r.chaseStatus && r.chaseStatus !== 'IDLE' && r.chaseStatus !== 'SPENT') ||
          (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE')
        ) {
          continue;
        }
        // Step any player or non-coalition rider finishing a manual/legacy rotate-off
        if (r.pacelinePhase === 'rotating-off' || (r.playerRotateOffTimer ?? 0) > 0) {
          stepPositionBasedRotateOff(
            r,
            groupRiders,
            allRiders,
            dtSeconds,
            null,
            group.avgSpeed,
            crosswindSkew
          );
          continue;
        }
        if (
          r.targetRole === 'attack' ||
          r.targetRole === 'bridge' ||
          r.targetRole === 'follow-attack' ||
          r.targetRole === 'recover' ||
          r.isPullOrderRecovering ||
          r.isHoldingLeaderNose ||
          (!r.isPlayer && ((r.manualOrderTimer ?? 0) > 0 || r.controlMode === 'manual')) ||
          (r.isUserTeam &&
            !r.isPlayer &&
            r.teamRole === 'domestique' &&
            r.targetRole === 'pull' &&
            (playerTeamOrder === 'control' ||
              playerTeamOrder === 'work' ||
              (playerTeamOrder === 'chase' && teamTacticsContext?.chaseSubMode === 'panic')))
        ) {
          continue;
        }
        if (r.isPlayer) {
          const playerPullingFront = isPlayerFrontRowPulling(
            r,
            group,
            groupRiders,
            ccFrontId,
            false,
            false
          );
          r.pacelinePhase = playerPullingFront ? 'pulling' : 'following';
          r.pacelineRotationState = 'WORKING_LINE';
          if (getEffectivePlayerLaneSide(r) !== null) {
            r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
          } else if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTargetM = 0.0;
          }
          continue;
        }
        // Passive peloton body (including Protected Sprinters, GC Leaders, and SPENT domestiques)
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
        if (isFormationPelotonForCc) {
          const preferredFormationLane = getPelotonFormationLaneOffset(
            r,
            groupRiders,
            ccFrontSet
          );
          const curTarget = r.pacelineLaneTargetM ?? 0;
          const isHoldingValidRail =
            Math.abs(curTarget - preferredFormationLane) < 0.18 ||
            (groupRiders.length >= 12
              ? PELOTON_THREE_ABREAST_LANES.some((lane) => Math.abs(curTarget - lane) < 0.18)
              : PELOTON_TWO_ABREAST_LANES.some((lane) => Math.abs(curTarget - lane) < 0.18));
          if (!isHoldingValidRail) {
            const candidateRails =
              groupRiders.length >= 12
                ? [
                    preferredFormationLane,
                    ...PELOTON_THREE_ABREAST_LANES.filter((l) => l !== preferredFormationLane),
                  ]
                : [
                    preferredFormationLane,
                    ...PELOTON_TWO_ABREAST_LANES.filter((l) => l !== preferredFormationLane),
                  ];
            r.pacelineLaneTargetM = pickClearLaneOffset(
              r,
              candidateRails,
              groupRiders,
              1.5,
              1.9,
              0.44
            );
          }
        }
      }
      continue;
    }

    // Active RaceFormation takeover (RACE_PACELINE / RACE_CHAINGANG):
    // Sync pacelinePhase, pacelineRotationState, and group.pacelineState directly from activeRaceFormationState
    // so legacy phaseTimer/queue never conflicts with the unified race formation state machine.
    if (activeRaceFormationState) {
      const rfTailQueue = isLargeTeamPeloton ? [] : activeRaceFormationState.tailPocketIds;
      const rfQueue =
        activeRaceFormationState.mode === 'RACE_CHAINGANG'
          ? [
              ...activeRaceFormationState.chaingangAdvancingIds,
              ...activeRaceFormationState.chaingangRecoveringIds,
              ...rfTailQueue,
            ]
          : [
              ...activeRaceFormationState.workingIds,
              ...rfTailQueue,
            ];
      // Preserve Smart-Trainer domestique priority slotting into 2nd wheel when joining Pace ('work')
      const trainerDomInRf = groupRiders.find(
        (r) =>
          r.isPlayer &&
          r.isTrainerControlled &&
          r.raceMode === 'team' &&
          r.teamRole === 'domestique' &&
          playerTeamOrder === 'work' &&
          r.pacelinePhase !== 'rotating-off'
      );
      if (trainerDomInRf && rfQueue.length >= 2) {
        const curIdx = rfQueue.indexOf(trainerDomInRf.id);
        if (curIdx === -1 || curIdx >= 2) {
          if (curIdx >= 0) rfQueue.splice(curIdx, 1);
          const secondRider = groupRiders.find((gr) => gr.id === rfQueue[1]);
          const insertIdx =
            secondRider && secondRider.team === trainerDomInRf.team && rfQueue.length >= 3 ? 2 : 1;
          rfQueue.splice(insertIdx, 0, trainerDomInRf.id);
        }
      }
      const rfPullerId = activeRaceFormationState.activePullerId ?? rfQueue[0] ?? group.leaderId;
      const isRfSwinging = activeRaceFormationState.swingOffRiderId !== null;
      group.pacelineState = {
        queue: rfQueue,
        activePullerId: rfPullerId,
        phase: isRfSwinging ? 'rotating-off' : 'pulling',
        phaseTimer: activeRaceFormationState.phaseTimerSec,
        pullDuration: activeRaceFormationState.activePullDurationSec,
        dropDuration: isRfSwinging ? activeRaceFormationState.phaseTimerSec : 0,
      };

      // Update rolling group cruise speed floor from non-swinging working riders (fast rise, gentle decay)
      const nonSwingSpeeds: number[] = [];
      for (const r of groupRiders) {
        if (
          r.raceFormationBucket === 'working' &&
          r.raceFormationPhase !== 'swinging_off' &&
          r.id !== activeRaceFormationState.swingOffRiderId &&
          Number.isFinite(r.speed) &&
          r.speed > 1.5
        ) {
          nonSwingSpeeds.push(r.speed);
        }
      }
      if (nonSwingSpeeds.length > 0) {
        nonSwingSpeeds.sort((a, b) => a - b);
        const startIdx = Math.floor(nonSwingSpeeds.length / 2);
        let topSum = 0;
        for (let k = startIdx; k < nonSwingSpeeds.length; k++) topSum += nonSwingSpeeds[k];
        const liveCruise = topSum / (nonSwingSpeeds.length - startIdx);
        const prevCruise = group.raceFormationCruiseSpeedMps;
        if (typeof prevCruise !== 'number' || !Number.isFinite(prevCruise) || prevCruise <= 1.5) {
          group.raceFormationCruiseSpeedMps = liveCruise;
        } else {
          const tau = liveCruise >= prevCruise ? 1.0 : 4.5;
          const alpha = 1 - Math.exp(-Math.max(0, dtSeconds) / tau);
          group.raceFormationCruiseSpeedMps = prevCruise + (liveCruise - prevCruise) * alpha;
        }
      }

      for (const r of groupRiders) {
        // Never overwrite active SprintTrain, ChaseCoalition, Attack, Recovery, or manual hold riders
        if (
          (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') ||
          (r.chaseStatus && r.chaseStatus !== 'IDLE' && r.chaseStatus !== 'SPENT') ||
          r.targetRole === 'attack' ||
          r.targetRole === 'bridge' ||
          r.targetRole === 'follow-attack' ||
          r.targetRole === 'recover' ||
          r.isPullOrderRecovering ||
          r.isHoldingLeaderNose ||
          (!r.isPlayer && ((r.manualOrderTimer ?? 0) > 0 || r.controlMode === 'manual'))
        ) {
          continue;
        }
        const isManualOrPositionPlayerRotateOff = Boolean(
          r.isPlayer &&
            ((r.playerRotateOffTimer ?? 0) > 0 ||
              (r.pacelinePhase === 'rotating-off' &&
                (r.rotateOffTargetRiderId != null || r.rotateOffStage != null)))
        );
        if (isManualOrPositionPlayerRotateOff) {
          stepPositionBasedRotateOff(
            r,
            groupRiders,
            allRiders,
            dtSeconds,
            rfPullerId,
            group.avgSpeed,
            crosswindSkew
          );
          continue;
        }

        const rfPhase = r.raceFormationPhase;
        if (rfPhase === 'swinging_off') {
          if (r.pacelinePhase !== 'rotating-off') {
            r.pacelineWorkingLane3dM = getRiderLateralMeters(r);
            r.rotatingTimer = 0;
            const preferredSide =
              typeof r.raceFormationLaneOffsetM === 'number' &&
              Number.isFinite(r.raceFormationLaneOffsetM) &&
              Math.abs(r.raceFormationLaneOffsetM) > 0.1
                ? (r.raceFormationLaneOffsetM < 0 ? -1 : 1)
                : resolveRotateOffSide(crosswindSkew, getRiderLateralMeters(r));
            r.rotateOffSide = preferredSide;
          } else {
            r.rotatingTimer = (r.rotatingTimer ?? 0) + dtSeconds;
          }
          r.pacelinePhase = 'rotating-off';
          r.pacelineRotationState = getPacelineRotationState(r);
          r.pacelineLaneTargetM = r.raceFormationLaneOffsetM ?? (r.rotateOffSide ?? -1) * 1.4;
        } else if (rfPhase === 'pulling' || rfPhase === 'chaingang_advancing') {
          const suppressMidPackPlayerPull = Boolean(
            r.isPlayer &&
              isLargeTeamPeloton &&
              !isPlayerFrontRowPulling(r, group, groupRiders, rfPullerId, false, false)
          );
          r.pacelinePhase = suppressMidPackPlayerPull ? 'following' : 'pulling';
          r.pacelineRotationState = 'WORKING_LINE';
          r.rotatingTimer = 0;
          r.rotateOffStage = undefined;
          r.pacelineLaneTargetM = r.raceFormationLaneOffsetM ?? 0;
        } else if (
          rfPhase === 'drafting' ||
          rfPhase === 'tail_draft' ||
          rfPhase === 'chaingang_recovering'
        ) {
          r.pacelinePhase = 'following';
          r.pacelineRotationState = 'WORKING_LINE';
          r.rotatingTimer = 0;
          r.rotateOffStage = undefined;
          r.pacelineLaneTargetM = r.raceFormationLaneOffsetM ?? 0;
        } else {
          const suppressMidPackPlayerPull = Boolean(
            r.isPlayer &&
              isLargeTeamPeloton &&
              !isPlayerFrontRowPulling(r, group, groupRiders, rfPullerId, false, false)
          );
          r.pacelinePhase =
            r.id === rfPullerId && !suppressMidPackPlayerPull ? 'pulling' : 'following';
          r.pacelineRotationState = 'WORKING_LINE';
          r.rotatingTimer = 0;
          r.rotateOffStage = undefined;
        }
      }
      continue;
    }

    const totalDistMetersForPaceline = Math.max(1000, (getActiveRoute()?.totalDistanceKm || 48.5) * 1000);
    const distToGoForPaceline = Math.max(0, totalDistMetersForPaceline - group.leadDistance);
    const leadBreakForPaceline = gIdx > 0 ? groups[0] : undefined;
    const pacelineBreakThreat = evaluateBreakawayThreatForGroup(
      leadBreakForPaceline,
      group,
      allRiders
    );
    const isIgnorableEarlyBreakForPaceline =
      gIdx > 0 && isLowThreatEarlyBreakawayGroup(leadBreakForPaceline, group, allRiders);
    const hasBreakawayForPaceline =
      gIdx > 0 &&
      Boolean(leadBreakForPaceline) &&
      pacelineBreakThreat.gapMeters > 18 &&
      !isIgnorableEarlyBreakForPaceline;
    const isFlatPaceline = pacelineBreakThreat.terrainKind === 'flat';
    const isRollingPaceline = pacelineBreakThreat.terrainKind === 'rolling';
    const isFlatOrRollingPaceline = isFlatPaceline || isRollingPaceline;
    const pelotonChaseState: PelotonChaseState = hasBreakawayForPaceline
      ? pacelineBreakThreat.chaseState
      : 'CONTROLLED';
    const isFullGasPelotonChase =
      isLargeTeamPeloton && hasBreakawayForPaceline && pelotonChaseState === 'FULL_GAS';
    const isUrgentPelotonChase =
      isLargeTeamPeloton &&
      hasBreakawayForPaceline &&
      (pelotonChaseState === 'URGENT' || pelotonChaseState === 'FULL_GAS');
    const isLast10KmTrailChase =
      hasBreakawayForPaceline && distToGoForPaceline <= 10000;
    const isActivePelotonChase =
      isLargeTeamPeloton &&
      hasBreakawayForPaceline &&
      (isUrgentPelotonChase ||
        pacelineBreakThreat.severity === 'chase' ||
        pacelineBreakThreat.severity === 'urgent' ||
        isLast10KmTrailChase);
    const allowUserTeamOnFlatSoloPaceline =
      allowUserTeamAutoCoalition &&
      isFlatOrRollingPaceline &&
      hasBreakawayForPaceline &&
      pacelineBreakThreat.isSoloOrMicroBreak;

    const controllingPacerIdsForPeloton = isLargeTeamPeloton
      ? getDesignatedControllingPacerIdsForGroup(group, allRiders, groups, {
          allowUserTeamAutoCoalition,
        })
      : new Set<string>();

    // Exclude riders whose tactical lane/phase is governed by breakaways, chases,
    // squad team orders ('Lead Out', 'Sit In' escorts), recovery drops, or 5-min manual holds
    // so 60Hz paceline rotation never clobbers their lane targets or phases.
    // Note: Team Order 'Pace' ('work') and auto-joined coalition domestiques participate in paceline rotation!
    const isSquadOrderManagedDom = (r: RiderState): boolean => {
      if (isGroupRide) {
        return Boolean(
          r.isBonked ||
            (r.groupRideRegroupActive && gIdx === 0)
        );
      }
      if (
        r.targetRole === 'attack' ||
        r.targetRole === 'bridge' ||
        r.targetRole === 'follow-attack' ||
        r.targetRole === 'recover' ||
        r.isPullOrderRecovering ||
        (r.isRecoveringWPrime && !((isUrgentPelotonChase || allowUserTeamOnFlatSoloPaceline) && controllingPacerIdsForPeloton.has(r.id))) ||
        (!r.isPlayer && ((r.manualOrderTimer ?? 0) > 0 || r.controlMode === 'manual'))
      ) {
        return true;
      }
      // Auto-joined player AI domestiques in URGENT / FULL_GAS / flat solo chase coalitions rotate freely in the front train
      if (
        allowUserTeamAutoCoalition &&
        (isUrgentPelotonChase || allowUserTeamOnFlatSoloPaceline) &&
        r.isUserTeam &&
        !r.isPlayer &&
        controllingPacerIdsForPeloton.has(r.id)
      ) {
        return false;
      }
      if (
        playerTeamOrder &&
        ((playerTeamOrder === 'chase' && teamTacticsContext?.chaseSubMode === 'panic') ||
          playerTeamOrder === 'sit-in' ||
          r.isHoldingLeaderNose) &&
        focusedPlayer &&
        focusedPlayer.team &&
        group.riderIds.includes(focusedPlayer.id) &&
        r.raceMode === 'team' &&
        r.team === focusedPlayer.team &&
        r.teamRole === 'domestique' &&
        !r.isPlayer &&
        !(playerTeamOrder === 'sit-in' && r.stageJob === 'breakaway' && groupRiders.length <= 6)
      ) {
        return true;
      }
      // Fallback protection when callers invoke updateGroupPacelines without playerTeamOrder:
      // never strip active escort or passing-train domestiques of their offset lane target.
      if (
        r.isUserTeam &&
        r.teamRole === 'domestique' &&
        !r.isPlayer &&
        ((r.stageJob?.startsWith('protect-') && Math.abs(r.pacelineLaneTargetM ?? 0) >= 0.45) ||
          (r.pacelinePhase === 'pulling' && (r.pacelineLaneTargetM ?? 0) <= -0.48))
      ) {
        return true;
      }
      return false;
    };

    const isPlayerOptedOutBreakawaySitIn = (r: RiderState): boolean =>
      Boolean(
        isSmallBreakawayGroup &&
          r.isPlayer &&
          r.breakawayCoopChoice === 'sit-in' &&
          r.pacelinePhase !== 'rotating-off' &&
          (r.playerRotateOffTimer ?? 0) <= 0
      );

    const isLeaderAnchoredBehindPullingDom = (r: RiderState): boolean =>
      !isGroupRide &&
      !(isSmallBreakawayGroup && r.isPlayer && r.breakawayCoopChoice === 'pull') &&
      r.targetRole === 'draft' &&
      !(
        r.isPlayer &&
        (playerTeamOrder === 'work' ||
          r.pacelinePhase === 'rotating-off' ||
          (r.playerRotateOffTimer ?? 0) > 0 ||
          group.pacelineState?.activePullerId === r.id)
      ) &&
      getActiveTeamPullingDomsInGroup(r, groupRiders).length > 0;

    const isExcludedFromPacelineRotation = (r: RiderState): boolean =>
      isSquadOrderManagedDom(r) ||
      isLeaderAnchoredBehindPullingDom(r) ||
      isPlayerOptedOutBreakawaySitIn(r);

    const basePacelineRiders = groupRiders.filter((r) => !isExcludedFromPacelineRotation(r));
    const activeWorkPullers = basePacelineRiders.filter((r) => {
      if (r.isPlayer) {
        if (r.pacelinePhase === 'rotating-off' || (r.playerRotateOffTimer ?? 0) > 0) {
          return true;
        }
        if (isNeutralized) {
          return false;
        }
        const isStructuredPelotonPacer =
          playerTeamOrder === 'work' ||
          (r.teamRole === 'domestique' && controllingPacerIdsForPeloton.has(r.id));
        if (isStructuredPelotonPacer) {
          return isManuallyPacedPlayer(r) || r.targetRole === 'pull';
        }
        // Non-Pace players (Team Leader, Solo Racer, Sit-In domestique):
        // do not inject into the AI chase-tractor queue (front-row pulling and 2nd-wheel Up Next
        // are handled directly via physical position so mid-pack accelerations never hijack the queue).
        return (
          isPlayerAtGroupFront(r, groupRiders) &&
          group.pacelineState?.activePullerId === r.id
        );
      }
      return r.targetRole === 'pull';
    });
    const pacelineRiders =
      (isLargeTeamPeloton && activeWorkPullers.length > 0) ||
      (isLast10KmTrailChase && activeWorkPullers.length >= 2)
        ? activeWorkPullers
        : basePacelineRiders;
    const activeFrontTrainIds = new Set<string>(
      isLargeTeamPeloton ? activeWorkPullers.map((r) => r.id) : []
    );
    const isFormationPeloton = !isGroupRide && groupRiders.length >= 6;

    // If fewer than 2 riders in rotation, keep active puller steady on front without shoulder swings
    if (pacelineRiders.length < 2) {
      for (const r of groupRiders) {
        if (
          r.pacelinePhase === 'rotating-off' ||
          (r.playerRotateOffTimer ?? 0) > 0
        ) {
          stepPositionBasedRotateOff(r, groupRiders, allRiders, dtSeconds, null, group.avgSpeed, crosswindSkew);
          continue;
        }
        if (isSquadOrderManagedDom(r)) {
          if (
            r.isPlayer &&
            r.pacelinePhase === 'pulling' &&
            (isNeutralized || !isPlayerAtGroupFront(r, groupRiders))
          ) {
            r.pacelinePhase = 'following';
          }
          continue;
        }
        if (
          isLeaderAnchoredBehindPullingDom(r) ||
          isPlayerOptedOutBreakawaySitIn(r) ||
          (isNeutralized && r.isPlayer)
        ) {
          r.pacelinePhase = 'following';
          r.rotatingTimer = 0;
          continue;
        }
        if (isLargeTeamPeloton && activeWorkPullers.length > 0) {
          r.pacelinePhase = r.isPlayer
            ? isPlayerFrontRowPulling(r, group, groupRiders, null, false, isGroupRide)
              ? 'pulling'
              : 'following'
            : r.targetRole === 'pull'
            ? 'pulling'
            : 'following';
          if (r.isPlayer && getEffectivePlayerLaneSide(r) !== null) {
            r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
          } else if (r.targetRole === 'pull') {
            const hasNonTractorAhead =
              !r.isPlayer &&
              groupRiders.some(
                (o) =>
                  o.id !== r.id &&
                  !o.hasFinished &&
                  !activeFrontTrainIds.has(o.id) &&
                  o.pacelinePhase !== 'rotating-off' &&
                  o.distance > r.distance + 0.35
              );
            r.pacelineLaneTargetM =
              !r.isPlayer && (r.distance < group.leadDistance - 1.0 || hasNonTractorAhead)
                ? pickClearLaneOffset(r, [...TRACTOR_OUTSIDE_WIND_LANES], groupRiders, 1.5, 2.2, 0.46)
                : canSafelyMergeToCenter(r, groupRiders)
                ? 0.0
                : (r.pacelineLaneTargetM ?? 0.0);
          } else if (isFormationPeloton && !r.isPlayer) {
            const prefLane = getPelotonFormationLaneOffset(r, groupRiders, activeFrontTrainIds);
            if (!isLaneOccupied(r, prefLane, groupRiders, 1.5, 1.85, 0.44)) {
              r.pacelineLaneTargetM = prefLane;
            }
          } else if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTargetM = 0.0;
          }
        } else {
          r.pacelinePhase = r.isPlayer
            ? isPlayerFrontRowPulling(r, group, groupRiders, null, false, isGroupRide)
              ? 'pulling'
              : 'following'
            : r.id === group.leaderId
            ? 'pulling'
            : 'following';
          if (r.isPlayer && getEffectivePlayerLaneSide(r) !== null) {
            r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
          } else if (r.pacelinePhase === 'following' && isFormationPeloton && !r.isPlayer) {
            const prefLane = getPelotonFormationLaneOffset(r, groupRiders, activeFrontTrainIds);
            if (!isLaneOccupied(r, prefLane, groupRiders, 1.5, 1.85, 0.44)) {
              r.pacelineLaneTargetM = prefLane;
            }
          } else if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTargetM = 0.0;
          }
        }
      }
      group.pacelineState = undefined;
      continue;
    }

    // Dynamic standard pull cadence for Rotate & Pull / Pace riders:
    // - Flat/rolling chase coalitions use brisk 30-40s relay turns so fresh riders keep speed high without draining W'.
    // - Hilly/mountain chases retain steady 75-90s turns.
    // - Small/medium race groups (2-8 riders): crisp 15s-25s turns scaled by group size.
    const groupSize = group.riderIds.length;
    const dynamicStandardPullDuration = isGroupRide
      ? resolvedGroupRidePullSec
      : isFullGasPelotonChase && activeWorkPullers.length >= 2
      ? isFlatOrRollingPaceline
        ? 60.0
        : 90.0
      : isUrgentPelotonChase && activeWorkPullers.length >= 2
      ? 75.0
      : (isActivePelotonChase || isLast10KmTrailChase) && activeWorkPullers.length >= 2
      ? isFlatPaceline
        ? 60.0
        : isRollingPaceline
        ? 65.0
        : 90.0
      : groupSize <= 8
      ? getSmallGroupStandardPullDurationSec(groupSize)
      : isLargeTeamPeloton && activeWorkPullers.length >= 2
      ? 30.0
      : 60.0;

    const getPullDurationForRider = (rider: RiderState): number => {
      if (rider.isBonked) return 1.5;
      if (isGroupRide) {
        return resolvedGroupRidePullSec; // Configurable 15s-2m training paceline turns
      }
      if (isAllSitIn) {
        return 30.0; // 30-second Zone 3 tempo turns when all riders are sitting in
      }
      if (
        !isLargeTeamPeloton &&
        !(isSmallBreakawayGroup && rider.isPlayer && rider.breakawayCoopChoice === 'pull') &&
        (rider.targetRole === 'draft' || rider.targetRole === 'recover')
      ) {
        return SLACKER_TOKEN_PULL_DURATION_SEC; // 3-second token pull for sit-in slackers in small mixed groups
      }
      return dynamicStandardPullDuration;
    };

    // In-line riders: paceline members not currently rotating off along shoulder
    const inLineRiders = pacelineRiders.filter((r) => r.pacelinePhase !== 'rotating-off');
    const sortedInLine = [...inLineRiders].sort((a, b) => b.distance - a.distance);

    if (sortedInLine.length === 0) {
      // Fallback if all happened to be rotating off: foremost rider takes front
      const foremost = [...pacelineRiders].sort((a, b) => b.distance - a.distance)[0];
      foremost.pacelinePhase = 'pulling';
      sortedInLine.push(foremost);
    }

    let pState = group.pacelineState;

    const isTrainerDomestiqueJoiningPace = (r: RiderState): boolean =>
      Boolean(
        r.isPlayer &&
          r.isTrainerControlled &&
          r.raceMode === 'team' &&
          r.teamRole === 'domestique' &&
          playerTeamOrder === 'work' &&
          r.pacelinePhase !== 'rotating-off'
      );

    if (!pState) {
      // Initialize paceline queue sorted by distance descending (front rider first)
      const initialOrder = sortedInLine.map((r) => r.id);
      const trainerDom = sortedInLine.find((r) => isTrainerDomestiqueJoiningPace(r));
      if (trainerDom) {
        const curIdx = initialOrder.indexOf(trainerDom.id);
        if (curIdx >= 2) {
          initialOrder.splice(curIdx, 1);
          initialOrder.splice(1, 0, trainerDom.id);
        }
      }
      const leadRider = sortedInLine[0];
      pState = {
        queue: initialOrder,
        activePullerId: leadRider.id,
        phase: 'pulling',
        phaseTimer: 0,
        pullDuration: getPullDurationForRider(leadRider),
        dropDuration: 0,
      };
      group.pacelineState = pState;
    } else {
      // Keep queue synchronized when riders opt in/out of rotation
      const eligibleIds = new Set(pacelineRiders.map((r) => r.id));
      const syncedQueue = pState.queue.filter((id) => eligibleIds.has(id));
      for (const r of sortedInLine) {
        if (!syncedQueue.includes(r.id)) {
          if (isTrainerDomestiqueJoiningPace(r) && syncedQueue.length >= 2) {
            // Slot newly joining Smart-Trainer domestique near front (2nd wheel, or 3rd if teammate is 2nd)
            const secondRider = groupRiders.find((gr) => gr.id === syncedQueue[1]);
            const insertIdx =
              secondRider && secondRider.team === r.team && syncedQueue.length >= 3 ? 2 : 1;
            syncedQueue.splice(insertIdx, 0, r.id);
          } else {
            syncedQueue.push(r.id);
          }
        }
      }
      pState.queue = syncedQueue;

      // Reconcile active puller:
      // If current active puller is no longer in sortedInLine (e.g. dropped out or left),
      // the foremost in-line rider immediately takes front
      const activeId = pState.activePullerId;
      if (!sortedInLine.some((r) => r.id === activeId)) {
        const leadRider = sortedInLine[0];
        pState.activePullerId = leadRider.id;
        pState.phaseTimer = 0;
        pState.pullDuration = getPullDurationForRider(leadRider);
      }
    }

    let activePullerNow = groupRiders.find((r) => r.id === pState.activePullerId);
    // If the designated active chase puller is stuck > 10m behind the peloton nose while a fresh
    // coalition pacer is already right on the nose, hand the baton immediately so the chase never stalls.
    if (
      isLargeTeamPeloton &&
      hasBreakawayForPaceline &&
      activePullerNow &&
      !activePullerNow.isPlayer &&
      activePullerNow.distance < group.leadDistance - 10.0
    ) {
      const readyNoseTractor = sortedInLine.find(
        (r) =>
          r.id !== activePullerNow!.id &&
          !r.isPlayer &&
          r.targetRole === 'pull' &&
          !r.isBonked &&
          r.distance >= group.leadDistance - 3.5 &&
          (r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0) >= 0.22
      );
      if (readyNoseTractor) {
        pState.activePullerId = readyNoseTractor.id;
        pState.phaseTimer = 0;
        pState.pullDuration = getPullDurationForRider(readyNoseTractor);
        readyNoseTractor.pacelinePhase = 'pulling';
        readyNoseTractor.pacelineRotationState = 'WORKING_LINE';
        activePullerNow = readyNoseTractor;
      }
    }
    const activeTractorStillMovingUp = Boolean(
      (isLargeTeamPeloton &&
        activePullerNow &&
        !activePullerNow.isPlayer &&
        activePullerNow.distance < group.leadDistance - 1.5) ||
        (activePullerNow?.isPlayer && !isPlayerAtGroupFront(activePullerNow, groupRiders))
    );
    // Decay active pull-through hesitation timer
    if ((pState.pullThroughHesitationSec ?? 0) > 0) {
      pState.pullThroughHesitationSec = Math.max(0, (pState.pullThroughHesitationSec ?? 0) - dtSeconds);
    } else if (pState.pullThroughHesitationSec === undefined) {
      pState.pullThroughHesitationSec = 0;
    }
    // Advance paceline phase timer once the front tractor / player has actually reached the nose
    if (!activeTractorStillMovingUp) {
      pState.phaseTimer += dtSeconds;
    }

    if (isGroupRide && activePullerNow && !activePullerNow.isBonked) {
      pState.pullDuration = resolvedGroupRidePullSec;
    } else if (isActivePelotonChase && activePullerNow && !activePullerNow.isBonked && !activePullerNow.isPlayer) {
      pState.pullDuration = dynamicStandardPullDuration;
    }
    const groupRideLowWPrimeRotate = Boolean(
      isGroupRide &&
        activePullerNow &&
        !activePullerNow.isTrainerControlled &&
        activePullerNow.wPrimeMax > 0 &&
        activePullerNow.wPrimeBal / activePullerNow.wPrimeMax < 0.08 &&
        sortedInLine.length >= 2
    );
    // Anti-bottlenecking & sacrificial pull rotation:
    // In URGENT / FULL_GAS, as soon as the active front puller's W' drops below 10%, or they bonk,
    // or their live speed sags materially below target chase speed due to fatigue/glycogen depletion,
    // immediately swing them off the front so the next fresh coalition domestique maintains target speed.
    const activePullerWRatio =
      activePullerNow && activePullerNow.wPrimeMax > 0
        ? activePullerNow.wPrimeBal / activePullerNow.wPrimeMax
        : 1.0;
    const leadBreakSpeedMps =
      leadBreakForPaceline && leadBreakForPaceline.avgSpeed > 1
        ? leadBreakForPaceline.avgSpeed
        : group.avgSpeed;
    const targetChaseSpeedMps = Math.max(
      leadBreakSpeedMps + (isFullGasPelotonChase ? 0.65 : 0.45),
      group.avgSpeed
    );
    const activePullerSpeedSagging = Boolean(
      isActivePelotonChase &&
        activePullerNow &&
        !activePullerNow.isPlayer &&
        (activePullerNow.isBonked ||
          (activePullerNow.glycogenPercent <= 25 &&
            activePullerNow.speed < targetChaseSpeedMps - 0.45) ||
          (pState.phaseTimer >= 10.0 &&
            activePullerNow.speed < targetChaseSpeedMps - 0.70 &&
            (activePullerNow.speed < group.avgSpeed - 0.45 || activePullerWRatio < 0.14)))
    );
    const hasFreshChaseReplacement = sortedInLine.some(
      (r) =>
        r.id !== activePullerNow?.id &&
        r.targetRole === 'pull' &&
        !r.isBonked &&
        (r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0) >= 0.14
    );
    const chaseTrainLowWPrimeRotate = Boolean(
      isActivePelotonChase &&
        activePullerNow &&
        !activePullerNow.isPlayer &&
        sortedInLine.length >= 2 &&
        hasFreshChaseReplacement &&
        (activePullerWRatio < 0.10 || activePullerSpeedSagging)
    );

    let newlyRotatedId: string | null = null;
    if (pState.phaseTimer >= pState.pullDuration || groupRideLowWPrimeRotate || chaseTrainLowWPrimeRotate) {
      const currentPullerId = pState.activePullerId;
      const finishedPuller = groupRiders.find((r) => r.id === currentPullerId);
      const remainingInLine = sortedInLine.filter((r) => r.id !== currentPullerId);

      // In large team pelotons — or when a team domestique is anchoring a group with their sit-in leader behind
      // and no other working puller is ready to relieve cleanly — keep the puller on the front instead of rotating off.
      // CRITICAL: Never anchor an exhausted (<10% W') or speed-sagging front puller when a fresh replacement is ready!
      const allowUserTeamRotationInCoalition =
        allowUserTeamAutoCoalition &&
        (isUrgentPelotonChase || allowUserTeamOnFlatSoloPaceline) &&
        Boolean(finishedPuller?.isUserTeam && controllingPacerIdsForPeloton.has(finishedPuller.id));
      const keepAnchoredInLargePack =
        !isGroupRide &&
        !chaseTrainLowWPrimeRotate &&
        isLargeTeamPeloton &&
        !(finishedPuller?.isPlayer && remainingInLine.length > 0) &&
        ((playerTeamOrder !== 'work' &&
          !allowUserTeamRotationInCoalition &&
          finishedPuller?.isUserTeam &&
          finishedPuller.targetRole === 'pull') ||
          !remainingInLine.some((r) => r.targetRole === 'pull' || r.isPlayer));

      const keepTeamDomAnchored = Boolean(
        !isGroupRide &&
          !chaseTrainLowWPrimeRotate &&
          finishedPuller &&
          !finishedPuller.isPlayer &&
          finishedPuller.raceMode === 'team' &&
          finishedPuller.team &&
          finishedPuller.teamRole === 'domestique' &&
          finishedPuller.targetRole === 'pull' &&
          groupRiders.some(
            (m) =>
              m.id !== finishedPuller.id &&
              m.team === finishedPuller.team &&
              m.targetRole === 'draft' &&
              !(isSmallBreakawayGroup && m.isPlayer && m.breakawayCoopChoice === 'pull') &&
              isProtectedTeamLeaderRole(m) &&
              !m.hasFinished
          ) &&
          !remainingInLine.some(
            (r) =>
              r.targetRole === 'pull' ||
              (isSmallBreakawayGroup && r.isPlayer && r.breakawayCoopChoice === 'pull')
          )
      );

      if (keepAnchoredInLargePack || keepTeamDomAnchored) {
        pState.phaseTimer = 0;
      } else {
        // Active puller's turn is complete: swing wide away from wind / opposite the working line!
        newlyRotatedId = currentPullerId;
        if (finishedPuller) {
          const rotSlot = findRotateOffSlotTargetRider(finishedPuller, groupRiders, isGroupRide);
          const peelSide = resolveRotateOffSide(
            crosswindSkew,
            rotSlot.targetRider?.lane3dM ?? finishedPuller.lane3dM ?? 0
          );
          const finishedClimbing =
            (finishedPuller.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
          const wideCandidates = finishedClimbing
            ? peelSide >= 0
              ? [ROTATE_OFF_CLIMB_LANE_M, 1.05, 1.50]
              : [-ROTATE_OFF_CLIMB_LANE_M, -1.05, -1.50]
            : peelSide >= 0
            ? [ROTATE_OFF_WIDE_LANE_M, 1.60, 1.30]
            : [-ROTATE_OFF_WIDE_LANE_M, -1.60, -1.30];
          finishedPuller.pacelinePhase = 'rotating-off';
          finishedPuller.pacelineRotationState = 'SWINGING_OFF';
          finishedPuller.rotatingTimer = 0;
          finishedPuller.playerRotateOffTimer = 0;
          finishedPuller.rotateOffStage = 'swing-out';
          finishedPuller.rotateOffSide = peelSide;
          finishedPuller.rotateOffTargetRiderId = rotSlot.targetRider?.id ?? null;
          finishedPuller.rotateOffInitialGapMeters = rotSlot.targetRider
            ? Math.max(
                1.5,
                finishedPuller.distance - (rotSlot.targetRider.distance - ROTATE_OFF_TAIL_CLEAR_BUFFER_M)
              )
            : 0;
          if (finishedPuller.isPlayer) {
            finishedPuller.playerPullInZoneSeconds = 0;
            finishedPuller.playerPullTotalSeconds = 0;
          }
          finishedPuller.pacelineLaneTargetM = pickClearLaneOffset(
            finishedPuller,
            wideCandidates,
            groupRiders
          );
          if (tryClaimRaceComment(allRiders, 'Rotating off!')) {
            finishedPuller.recentSpeech = 'Rotating off!';
            finishedPuller.recentSpeechTimer = 2.5;
          }
          tryApplyDirectStatusEmoji(finishedPuller, '↩️', 1.8, 25.0);
        }

        // IRL paceline turn rule:
        // During multi-team coalition chases, prioritize a fresh puller from a different team
        // so 3+ teams rotate smoothly and keep fresh domestiques driving the front;
        // otherwise honor pState.queue order, falling back to foremost in-line rider.
        if (remainingInLine.length > 0) {
          let nextPuller: RiderState | undefined;
          if (
            (isActivePelotonChase ||
              (isLargeTeamPeloton && !hasBreakawayForPaceline && activeWorkPullers.length >= 2)) &&
            !isGroupRide
          ) {
            const getWR = (r: RiderState) =>
              r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
            const isNearNose = (r: RiderState) => (group.leadDistance - r.distance) <= 14.0;
            const freshDiffTeam = remainingInLine
              .filter(
                (r) =>
                  !r.isBonked &&
                  r.targetRole === 'pull' &&
                  getWR(r) >= 0.25 &&
                  finishedPuller?.team &&
                  r.team !== finishedPuller.team
              )
              .sort((a, b) => {
                const nearDiff = (isNearNose(b) ? 1 : 0) - (isNearNose(a) ? 1 : 0);
                if (nearDiff !== 0) return nearDiff;
                return getWR(b) - getWR(a) || b.distance - a.distance;
              });
            const freshAnyTeam = remainingInLine
              .filter((r) => !r.isBonked && r.targetRole === 'pull' && getWR(r) >= 0.14)
              .sort((a, b) => {
                const nearDiff = (isNearNose(b) ? 1 : 0) - (isNearNose(a) ? 1 : 0);
                if (nearDiff !== 0) return nearDiff;
                return getWR(b) - getWR(a) || b.distance - a.distance;
              });
            nextPuller = freshDiffTeam[0] || freshAnyTeam[0];
          }
          if (!nextPuller) {
            const queuedNextId = pState.queue.find(
              (id) => id !== currentPullerId && remainingInLine.some((r) => r.id === id)
            );
            nextPuller =
              (queuedNextId ? remainingInLine.find((r) => r.id === queuedNextId) : undefined) ||
              remainingInLine[0];
          }
          pState.activePullerId = nextPuller.id;
          pState.phaseTimer = 0;
          pState.pullDuration = getPullDurationForRider(nextPuller);
          const groupHarmony = group.harmony ?? 100;
          if (!isGroupRide && groupHarmony < HARMONY_HESITATION_THRESHOLD && !nextPuller.isPlayer) {
            const lowRatio = Math.max(
              0,
              Math.min(1, (HARMONY_HESITATION_THRESHOLD - groupHarmony) / HARMONY_HESITATION_THRESHOLD)
            );
            pState.pullThroughHesitationSec = 0.6 + lowRatio * 1.0;
          } else {
            pState.pullThroughHesitationSec = 0;
          }
          nextPuller.pacelinePhase = 'pulling';
          nextPuller.pacelineRotationState = 'WORKING_LINE';

          const isSitIn = !isGroupRide && (nextPuller.targetRole === 'draft' || nextPuller.targetRole === 'recover');
          if (isGroupRide) {
            const orderMeta = getGroupRideOrderMeta(playerTeamOrder);
            const pullLabel = formatGroupRidePullDuration(resolvedGroupRidePullSec);
            const pullSpeech = orderMeta.matchPlayerSpeed
              ? 'Warmup pace!'
              : `${pullLabel} pull (${orderMeta.label})!`;
            if (tryClaimRaceComment(allRiders, pullSpeech)) {
              nextPuller.recentSpeech = pullSpeech;
              nextPuller.recentSpeechTimer = 2.0;
            }
            tryApplyDirectStatusEmoji(nextPuller, '🚴', 1.6, 25.0);
          } else if (isAllSitIn) {
            if (tryClaimRaceComment(allRiders, 'Rolling through in Z3!')) {
              nextPuller.recentSpeech = 'Rolling through in Z3!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            tryApplyDirectStatusEmoji(nextPuller, '🚴', 1.6, 25.0);
          } else if (isSitIn) {
            if (tryClaimRaceComment(allRiders, 'Taking 3s token pull!')) {
              nextPuller.recentSpeech = 'Taking 3s token pull!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            tryApplyDirectStatusEmoji(nextPuller, '⚡', 1.8, 20.0);
          } else {
            if (tryClaimRaceComment(allRiders, 'Pulling front!')) {
              nextPuller.recentSpeech = 'Pulling front!';
              nextPuller.recentSpeechTimer = 2.0;
            }
            tryApplyDirectStatusEmoji(nextPuller, '🚴', 1.6, 25.0);
          }
        }
      }
    }

    // Update queue to reflect actual physical order on the road:
    // Active puller first (if still in line), then remaining in-line riders by distance descending,
    // followed by rotating-off riders. When a Smart-Trainer domestique is working under Pace ('work'),
    // keep them prioritized ahead of rival non-teammate pacers so their pull turn arrives promptly.
    const activeInLine = pacelineRiders.filter((r) => r.pacelinePhase !== 'rotating-off');
    const sortedActiveInLine = [...activeInLine].sort((a, b) => b.distance - a.distance);
    const activeDropping = pacelineRiders.filter((r) => r.pacelinePhase === 'rotating-off');
    const sortedActiveDropping = [...activeDropping].sort((a, b) => b.distance - a.distance);

    const rebuiltInLineIds = sortedActiveInLine.map((r) => r.id);
    if (pState.activePullerId && rebuiltInLineIds.includes(pState.activePullerId)) {
      const activeIdx = rebuiltInLineIds.indexOf(pState.activePullerId);
      if (activeIdx > 0) {
        rebuiltInLineIds.splice(activeIdx, 1);
        rebuiltInLineIds.unshift(pState.activePullerId);
      }
    }
    const trainerDomInLine = sortedActiveInLine.find(
      (r) => isTrainerDomestiqueJoiningPace(r) && r.id !== pState.activePullerId
    );
    if (trainerDomInLine && rebuiltInLineIds.length >= 2) {
      const curIdx = rebuiltInLineIds.indexOf(trainerDomInLine.id);
      if (curIdx >= 2) {
        const secondRider = groupRiders.find((gr) => gr.id === rebuiltInLineIds[1]);
        // Only jump ahead of rival-team pacers (never cut in front of an own teammate who is already 2nd wheel)
        if (!secondRider || secondRider.team !== trainerDomInLine.team) {
          rebuiltInLineIds.splice(curIdx, 1);
          rebuiltInLineIds.splice(1, 0, trainerDomInLine.id);
        }
      }
    }

    pState.queue = [
      ...rebuiltInLineIds,
      ...sortedActiveDropping.map((r) => r.id),
    ];

    // Position-driven wide peel-off & brake-feathering drop-back for ALL rotating-off riders (player & AI):
    // Swings really wide away from wind / opposite the working line, feathers brakes smoothly when ahead
    // of the last working rider, and matches pace on arrival so no rider ever gets dropped off the back.
    for (const r of groupRiders) {
      if (r.pacelinePhase === 'rotating-off' || (r.playerRotateOffTimer ?? 0) > 0) {
        stepPositionBasedRotateOff(
          r,
          groupRiders,
          allRiders,
          dtSeconds,
          newlyRotatedId,
          group.avgSpeed,
          crosswindSkew
        );
      }
    }

    // Ensure active puller, front chase tractors, and 2-3 abreast peloton body have clean phases & lanes
    const activePullerId = pState.activePullerId;
    const activePullerForLanes = groupRiders.find((gr) => gr.id === activePullerId);
    for (const r of groupRiders) {
      if (isSquadOrderManagedDom(r)) {
        if (
          r.isPlayer &&
          r.pacelinePhase === 'pulling' &&
          (isNeutralized || !isPlayerAtGroupFront(r, groupRiders))
        ) {
          r.pacelinePhase = 'following';
          r.pacelineRotationState = 'WORKING_LINE';
        }
        continue;
      }
      if (
        isLeaderAnchoredBehindPullingDom(r) ||
        isPlayerOptedOutBreakawaySitIn(r) ||
        (isNeutralized && r.isPlayer && r.pacelinePhase !== 'rotating-off')
      ) {
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
        r.rotatingTimer = 0;
        continue;
      }
      if (r.isPlayer) {
        if (r.pacelinePhase !== 'rotating-off') {
          const isInStructuredQueue = pState.queue.includes(r.id);
          const playerPullingFront = isPlayerFrontRowPulling(
            r,
            group,
            groupRiders,
            activePullerId,
            isInStructuredQueue,
            isGroupRide
          );
          r.pacelinePhase = playerPullingFront ? 'pulling' : 'following';
          r.pacelineRotationState = 'WORKING_LINE';
          if (getEffectivePlayerLaneSide(r) !== null) {
            r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
          } else if (canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTargetM = 0.0;
          }
        }
        continue;
      }
      if (
        r.id === activePullerId &&
        r.pacelinePhase !== 'rotating-off' &&
        (isGroupRide || !isLargeTeamPeloton || r.targetRole === 'pull' || isAllSitIn)
      ) {
        r.pacelinePhase = 'pulling';
        r.pacelineRotationState = 'WORKING_LINE';
        const hasNonTractorAhead =
          isLargeTeamPeloton &&
          groupRiders.some(
            (o) =>
              o.id !== r.id &&
              !o.hasFinished &&
              !activeFrontTrainIds.has(o.id) &&
              o.pacelinePhase !== 'rotating-off' &&
              o.distance > r.distance + 0.35
          );
        if (r.isPlayer && getEffectivePlayerLaneSide(r) !== null) {
          r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
        } else if (isLargeTeamPeloton && (r.distance < group.leadDistance - 1.0 || hasNonTractorAhead)) {
          // Dedicated clear outside-wind passing corridor (-1.72m / -1.85m) well outside the -0.98m peloton rail
          r.pacelineLaneTargetM = pickClearLaneOffset(r, [...TRACTOR_OUTSIDE_WIND_LANES], groupRiders, 1.5, 2.2, 0.46);
        } else if (canSafelyMergeToCenter(r, groupRiders)) {
          r.pacelineLaneTargetM = 0.0;
        }
      } else if (r.pacelinePhase !== 'rotating-off') {
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
        let isTrainMemberMovingUp = false;
        if (isLargeTeamPeloton && !r.isPlayer && activeFrontTrainIds.has(r.id)) {
          const trainRank = Math.max(1, pState.queue.indexOf(r.id));
          const frontRefDist = activePullerForLanes
            ? Math.max(activePullerForLanes.distance, group.leadDistance)
            : group.leadDistance;
          const desiredSlotDist = frontRefDist - trainRank * 2.15;
          let nonTractorsAhead = 0;
          const moveUpTrafficThreshold = isActivePelotonChase ? 1 : 2;
          for (let k = 0; k < groupRiders.length; k++) {
            const o = groupRiders[k];
            if (
              o.id !== r.id &&
              !o.hasFinished &&
              !activeFrontTrainIds.has(o.id) &&
              o.pacelinePhase !== 'rotating-off' &&
              o.distance > r.distance + 0.3
            ) {
              nonTractorsAhead++;
              if (nonTractorsAhead >= moveUpTrafficThreshold) break;
            }
          }
          isTrainMemberMovingUp =
            r.distance < desiredSlotDist - 1.8 || nonTractorsAhead >= moveUpTrafficThreshold;
        }
        if (isTrainMemberMovingUp) {
          r.pacelineLaneTargetM = pickClearLaneOffset(r, [...TRACTOR_OUTSIDE_WIND_LANES], groupRiders, 1.5, 2.2, 0.46);
          continue;
        }

        if (isFormationPeloton && !r.isPlayer && !activeFrontTrainIds.has(r.id)) {
          const preferredFormationLane = getPelotonFormationLaneOffset(
            r,
            groupRiders,
            activeFrontTrainIds
          );
          const curTarget = r.pacelineLaneTargetM ?? 0;
          const isHoldingValidFormationRail =
            Math.abs(curTarget - preferredFormationLane) < 0.18 ||
            (groupRiders.length >= 12
              ? PELOTON_THREE_ABREAST_LANES.some((lane) => Math.abs(curTarget - lane) < 0.18)
              : PELOTON_TWO_ABREAST_LANES.some((lane) => Math.abs(curTarget - lane) < 0.18));
          if (!isHoldingValidFormationRail) {
            const candidateRails =
              groupRiders.length >= 12
                ? [
                    preferredFormationLane,
                    ...PELOTON_THREE_ABREAST_LANES.filter((l) => l !== preferredFormationLane),
                  ]
                : [
                    preferredFormationLane,
                    ...PELOTON_TWO_ABREAST_LANES.filter((l) => l !== preferredFormationLane),
                  ];
            r.pacelineLaneTargetM = pickClearLaneOffset(r, candidateRails, groupRiders, 1.5, 1.9, 0.44);
          }
          continue;
        }

        // Active front-train followers, small groups, Group Ride, and player riders keep classic center alignment
        if (r.isPlayer && getEffectivePlayerLaneSide(r) !== null) {
          r.pacelineLaneTargetM = pickPlayerSideLaneOffset(r, groupRiders, groupRiders);
        } else {
          const holdingHalfWheelCushion =
            Math.abs(r.pacelineLaneTargetM ?? 0) >= 0.40 &&
            Math.abs(r.pacelineLaneTargetM ?? 0) <= 0.95 &&
            groupRiders.some(
              (o) =>
                o.id !== r.id &&
                !o.hasFinished &&
                !isRiderRotatingOff(o) &&
                o.distance > r.distance &&
                o.distance - r.distance <= 3.1 &&
                Math.abs((o.lane3dM ?? 0) - (r.lane3dM ?? 0)) < 0.75
            );
          if (!holdingHalfWheelCushion && canSafelyMergeToCenter(r, groupRiders)) {
            r.pacelineLaneTargetM = 0.0;
          }
        }
      }
    }
  }
}

export function isProtectedTeamLeaderRole(
  rider: Pick<RiderState, 'isPlayer' | 'teamRole'>
): boolean {
  return Boolean(
    (rider.isPlayer && rider.teamRole !== 'domestique') ||
      rider.teamRole === 'leader' ||
      rider.teamRole === 'secondary-leader' ||
      rider.teamRole === 'third-leader'
  );
}

export function getActiveTeamPullingDomsInGroup(
  leader: RiderState,
  groupRiders: RiderState[]
): RiderState[] {
  if (leader.raceMode !== 'team' || !leader.team || !isProtectedTeamLeaderRole(leader)) {
    return [];
  }
  return groupRiders.filter(
    (m) =>
      m.id !== leader.id &&
      m.team === leader.team &&
      m.teamRole === 'domestique' &&
      !m.hasFinished &&
      !m.isBonked &&
      !isRiderRotatingOff(m) &&
      (m.targetRole === 'pull' || m.pacelinePhase === 'pulling')
  );
}

export function getProtectStageJobForLeaderRole(
  teamRole?: RiderState['teamRole']
): 'protect-leader' | 'protect-secondary' | 'protect-third' | null {
  if (teamRole === 'leader') return 'protect-leader';
  if (teamRole === 'secondary-leader') return 'protect-secondary';
  if (teamRole === 'third-leader') return 'protect-third';
  return null;
}

export function isLeaderEligibleForProtectWheel(
  leader: Pick<
    RiderState,
    | 'isPlayer'
    | 'isTrainerControlled'
    | 'raceMode'
    | 'team'
    | 'teamRole'
    | 'hasFinished'
    | 'isBonked'
    | 'isRecoveringWPrime'
    | 'contestingBannerId'
    | 'sprintElapsedSeconds'
    | 'attackCommitTimer'
    | 'chaseCommitTimer'
    | 'attackReactionTargetId'
    | 'targetRole'
  >,
  effectiveRole?: TacticalRole
): boolean {
  if (leader.isPlayer && leader.isTrainerControlled !== false) return false;
  if (leader.raceMode === 'group-ride' || !leader.team) return false;
  if (!getProtectStageJobForLeaderRole(leader.teamRole)) return false;
  if (leader.hasFinished || leader.isBonked || leader.isRecoveringWPrime) return false;
  if (leader.contestingBannerId || (leader.sprintElapsedSeconds ?? 0) > 0) return false;
  if (
    (leader.attackCommitTimer ?? 0) > 0 ||
    (leader.chaseCommitTimer ?? 0) > 0 ||
    Boolean(leader.attackReactionTargetId)
  ) {
    return false;
  }
  const activeRole = effectiveRole ?? leader.targetRole;
  return activeRole === 'draft';
}

export function getLeaderProtectDomestiqueTarget(
  leader: RiderState,
  sameGroupRiders: RiderState[],
  options?: {
    effectiveRole?: TacticalRole;
    minAheadMeters?: number;
  }
): RiderState | undefined {
  if (!isLeaderEligibleForProtectWheel(leader, options?.effectiveRole)) {
    return undefined;
  }
  const protectJob = getProtectStageJobForLeaderRole(leader.teamRole);
  if (!protectJob) return undefined;

  const minAhead = options?.minAheadMeters ?? 0.35;
  let bestTarget: RiderState | undefined;
  let bestDist = -Infinity;

  for (let i = 0; i < sameGroupRiders.length; i++) {
    const m = sameGroupRiders[i];
    if (m.id === leader.id || m.team !== leader.team) continue;
    if (
      m.teamRole !== 'domestique' ||
      (m.stageJob !== protectJob && !(leader.teamRole === 'leader' && m.isHoldingLeaderNose))
    ) {
      continue;
    }
    if (
      m.hasFinished ||
      m.isBonked ||
      isRiderRotatingOff(m) ||
      m.targetRole === 'recover' ||
      m.isPullOrderRecovering
    ) {
      continue;
    }
    const gap = m.distance - leader.distance;
    if (gap <= minAhead) continue;

    if (
      m.distance > bestDist ||
      (m.distance === bestDist && bestTarget && m.bib < bestTarget.bib)
    ) {
      bestDist = m.distance;
      bestTarget = m;
    }
  }

  return bestTarget;
}

export interface LeaderCruisingPositionEval {
  wantsMoveUp: boolean;
  rank: number;
  packSize: number;
  unhappyRank: number;
  satisfiedRank: number;
}

/**
 * Evaluates whether a cruising team leader is satisfied with their current pack depth
 * using hysteresis (unhappy threshold vs satisfied threshold) to avoid restless yo-yo surging.
 * Zero-allocation in hot AI/drafting loops.
 */
export function evaluateLeaderCruisingPosition(
  leader: RiderState,
  groupRiders: RiderState[],
  positioningUrgency: number = leader.positioningUrgency ?? 0
): LeaderCruisingPositionEval {
  const cfg = PELOTON_POSITIONING_CONFIG.roleCruising;
  let packSize = 0;
  let aheadCount = 0;
  for (let i = 0; i < groupRiders.length; i++) {
    const m = groupRiders[i];
    if (m.hasFinished || m.isBonked || isRiderRotatingOff(m)) continue;
    packSize++;
    if (m.id !== leader.id && m.distance > leader.distance) {
      aheadCount++;
    }
  }

  const rank = aheadCount + 1;
  const clampedUrgency = Math.max(
    0,
    Math.min(1, Number.isFinite(positioningUrgency) ? positioningUrgency : 0)
  );
  const threshold = cfg.positioningActiveThreshold;
  const isCalmSection = clampedUrgency < threshold;
  const urgencyLerp = isCalmSection ? 0 : (clampedUrgency - threshold) / Math.max(1e-4, 1 - threshold);
  const roleRelax =
    leader.teamRole === 'secondary-leader' || leader.teamRole === 'third-leader'
      ? cfg.secondaryLeaderRankRelaxFrac
      : 0;
  const unhappyFrac =
    cfg.calmAwakeUnhappyRankFrac +
    (cfg.tenseUnhappyRankFrac - cfg.calmAwakeUnhappyRankFrac) * urgencyLerp +
    roleRelax;
  const satisfiedFrac =
    cfg.calmAwakeSatisfiedRankFrac +
    (cfg.tenseSatisfiedRankFrac - cfg.calmAwakeSatisfiedRankFrac) * urgencyLerp +
    roleRelax;

  const unhappyRank = Math.max(
    cfg.minComfortRankFloor + 2,
    Math.round(packSize * unhappyFrac)
  );
  const satisfiedRank = Math.max(
    cfg.minComfortRankFloor,
    Math.min(unhappyRank - 1, Math.round(packSize * satisfiedFrac))
  );

  const wPrimeMax = Math.max(1, leader.wPrimeMax || 20000);
  const wPrimeRatio = (leader.wPrimeBal ?? wPrimeMax) / wPrimeMax;
  const isLeaderRole =
    leader.teamRole === 'leader' ||
    leader.teamRole === 'secondary-leader' ||
    leader.teamRole === 'third-leader';
  const eligibleToCruise =
    isLeaderRole &&
    packSize >= cfg.minPackSizeForPositioning &&
    !leader.hasFinished &&
    !leader.isBonked &&
    leader.raceMode !== 'group-ride' &&
    (leader.targetRole === 'draft' || leader.targetRole === undefined);

  let wantsMoveUp = Boolean(leader.cruisingMoveUpActive);
  if (isCalmSection || !eligibleToCruise || wPrimeRatio < 0.35) {
    wantsMoveUp = false;
  } else if (wantsMoveUp) {
    if (rank <= satisfiedRank) {
      wantsMoveUp = false;
    }
  } else if (rank > unhappyRank && wPrimeRatio >= cfg.leaderMoveUpMinWPrimeRatio) {
    wantsMoveUp = true;
  }

  leader.cruisingMoveUpActive = wantsMoveUp;

  return {
    wantsMoveUp,
    rank,
    packSize,
    unhappyRank,
    satisfiedRank,
  };
}

/**
 * Regulates front-puller wattage so domestiques and group pacesetters remain aware of the
 * speed of the riders behind them (and their protected/focused team leader), preventing a strong
 * puller from accelerating clear off the front and splitting/dropping their own group or leader.
 */
export function calculateRegulatedPullWattage(params: {
  rider: RiderState;
  basePullWatts: number;
  myGroup: PelotonGroup | undefined;
  myGroupRiders: RiderState[];
  allRiders: RiderState[];
  minPullFloorRatio?: number;
  isUrgentLast10KmChase?: boolean;
  isActiveChaseTrain?: boolean;
  isPelotonTempoTrain?: boolean;
}): { targetWatts: number; cappedByGroupSpeed: boolean; desiredPullSpeedMps: number } {
  const {
    rider,
    basePullWatts,
    myGroupRiders,
    minPullFloorRatio = 0.52,
    isUrgentLast10KmChase = false,
    isActiveChaseTrain = false,
    isPelotonTempoTrain = false,
  } = params;
  if (myGroupRiders.length < 2) {
    return {
      targetWatts: basePullWatts,
      cappedByGroupSpeed: false,
      desiredPullSpeedMps: rider.speed || 10.0,
    };
  }

  const healthyFollowers = myGroupRiders
    .filter(
      (o) =>
        o.id !== rider.id &&
        !o.hasFinished &&
        !o.isBonked &&
        o.pacelinePhase !== 'rotating-off' &&
        o.targetRole !== 'recover' &&
        !o.isPullOrderRecovering &&
        o.distance <= rider.distance + 0.5
    )
    .sort((a, b) => b.distance - a.distance);

  if (healthyFollowers.length === 0) {
    return {
      targetWatts: basePullWatts,
      cappedByGroupSpeed: false,
      desiredPullSpeedMps: rider.speed || 10.0,
    };
  }

  const nearestFollower = healthyFollowers[0];
  const gapToNearestFollower = Math.max(0, rider.distance - nearestFollower.distance);

  // During an organized peloton chase train or top-team tempo train, regulate against the
  // active train wheels / fastest front followers rather than throttling down for a leader
  // sitting mid-pack, while checking pack-body cohesion in non-breakaway tempo mode.
  let frontFollowers: RiderState[];
  if (isActiveChaseTrain || isPelotonTempoTrain) {
    const trainFollowers = healthyFollowers.filter(
      (f) => f.targetRole === 'pull' && rider.distance - f.distance <= 14.0
    );
    const frontWindow = healthyFollowers.slice(0, Math.min(6, healthyFollowers.length));
    const speedSorted = [...(trainFollowers.length >= 2 ? trainFollowers : frontWindow)].sort(
      (a, b) => b.speed - a.speed
    );
    frontFollowers = speedSorted.slice(0, Math.min(3, speedSorted.length));
  } else {
    frontFollowers = healthyFollowers.slice(0, Math.min(5, healthyFollowers.length));
  }
  const frontFollowersAvgSpeed =
    frontFollowers.reduce((acc, f) => acc + f.speed, 0) / frontFollowers.length;

  let packCohesionGap = gapToNearestFollower;
  let packCohesionSpeed = frontFollowersAvgSpeed;
  if (isPelotonTempoTrain) {
    const trainTail = healthyFollowers
      .filter((f) => f.targetRole === 'pull' && rider.distance - f.distance <= 16.0)
      .slice(-1)[0];
    const nearestPackBody = healthyFollowers.find((f) => f.targetRole !== 'pull');
    if (nearestPackBody) {
      const refAheadDist = trainTail ? trainTail.distance : rider.distance;
      const bodyGap = Math.max(0, refAheadDist - nearestPackBody.distance);
      if (bodyGap > packCohesionGap) {
        packCohesionGap = bodyGap;
        packCohesionSpeed = nearestPackBody.speed;
      }
    }
  }

  // Check if this puller is a team domestique pacing for an anchor leader in the group
  // (skipped for AI multi-team chase/tempo trains so a leader sheltered mid-pack doesn't choke the front!)
  const teamLeadersInGroup =
    !isActiveChaseTrain && !isPelotonTempoTrain && rider.raceMode === 'team' && rider.team && rider.teamRole === 'domestique'
      ? myGroupRiders.filter(
          (m) =>
            m.id !== rider.id &&
            m.team === rider.team &&
            isProtectedTeamLeaderRole(m) &&
            m.pacelinePhase !== 'rotating-off' &&
            !m.hasFinished &&
            !m.isBonked &&
            m.distance <= rider.distance + 0.5
        )
      : [];
  const anchorLeader = [...teamLeadersInGroup].sort((a, b) => {
    if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
    if ((a.teamRole === 'leader') !== (b.teamRole === 'leader')) {
      return a.teamRole === 'leader' ? -1 : 1;
    }
    return b.distance - a.distance;
  })[0];

  const gapAheadOfLeader = anchorLeader ? Math.max(0, rider.distance - anchorLeader.distance) : 0;

  let referenceSpeedMps = frontFollowersAvgSpeed;
  if (isPelotonTempoTrain && packCohesionGap > 5.2) {
    referenceSpeedMps = frontFollowersAvgSpeed * 0.45 + packCohesionSpeed * 0.55;
  } else if (anchorLeader) {
    referenceSpeedMps =
      gapAheadOfLeader > 5.5
        ? frontFollowersAvgSpeed * 0.40 + anchorLeader.speed * 0.60
        : frontFollowersAvgSpeed * 0.65 + anchorLeader.speed * 0.35;
  }

  let allowedSpeedMargin = isActiveChaseTrain
    ? isUrgentLast10KmChase
      ? 1.15
      : 0.85
    : isPelotonTempoTrain
    ? 0.55
    : isUrgentLast10KmChase
    ? 0.72
    : 0.42;

  if (isActiveChaseTrain) {
    if (gapToNearestFollower > 7.2) {
      allowedSpeedMargin = 0.0;
    } else if (gapToNearestFollower > 5.2) {
      allowedSpeedMargin = isUrgentLast10KmChase ? 0.45 : 0.25;
    }
  } else if (isPelotonTempoTrain) {
    if (packCohesionGap > 7.0) {
      allowedSpeedMargin = 0.0;
    } else if (packCohesionGap > 5.2) {
      allowedSpeedMargin = 0.20;
    }
  } else if (gapToNearestFollower > (isUrgentLast10KmChase ? 6.2 : 5.4) || (anchorLeader && gapAheadOfLeader > 8.2)) {
    allowedSpeedMargin = -0.25;
  } else if (gapToNearestFollower > (isUrgentLast10KmChase ? 4.4 : 3.6) || (anchorLeader && gapAheadOfLeader > 6.2)) {
    allowedSpeedMargin = isUrgentLast10KmChase ? 0.15 : 0.0;
  }

  const desiredPullSpeedMps = Math.max(4.0, referenceSpeedMps + allowedSpeedMargin);

  const physicsCap = calculateDraftFollowWattage({
    followerSpeedMps: rider.speed || desiredPullSpeedMps,
    leaderSpeedMps: desiredPullSpeedMps,
    gapMeters: BIKE_LENGTH + 0.65,
    targetGapMeters: BIKE_LENGTH + 0.65,
    isPackDraftMode: false,
    totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
    gradient: rider.currentGradient || 0,
    cdaBase: rider.cdaBase || 0.31,
    draftReduction: rider.draftBenefit || 0,
    posture: rider.posture || 'drops',
    criticalPower: rider.criticalPower || 300,
    wPrimeBal: rider.wPrimeBal ?? 15000,
    isBonked: !!rider.isBonked,
    crr: rider.currentCrr,
  });

  const isDescent = (rider.currentGradient || 0) < -0.015;
  const easingRatio =
    isActiveChaseTrain
      ? gapToNearestFollower > 7.2
        ? Math.min(minPullFloorRatio, 0.72)
        : minPullFloorRatio
      : isPelotonTempoTrain
      ? packCohesionGap > 7.0
        ? Math.min(minPullFloorRatio, 0.76)
        : minPullFloorRatio
      : minPullFloorRatio >= 0.85
      ? minPullFloorRatio
      : rider.speed > desiredPullSpeedMps + 0.35 || gapToNearestFollower > 5.0 || gapAheadOfLeader > 7.8
      ? Math.min(minPullFloorRatio, 0.48)
      : minPullFloorRatio;
  const floorWatts = isDescent ? 0 : Math.round((rider.criticalPower || 300) * easingRatio);
  const regulatedCapWatts = Math.max(floorWatts, physicsCap.targetWatts);

  if (regulatedCapWatts < basePullWatts) {
    return {
      targetWatts: regulatedCapWatts,
      cappedByGroupSpeed: true,
      desiredPullSpeedMps,
    };
  }
  return {
    targetWatts: basePullWatts,
    cappedByGroupSpeed: false,
    desiredPullSpeedMps,
  };
}

function getActiveGroupPaceMps(
  myGroup: PelotonGroup | undefined,
  myGroupRiders: RiderState[],
  fallbackSpeed: number
): number {
  const n = myGroupRiders.length;
  if (!myGroup || n === 0) return fallbackSpeed;

  let activeCount = 0;
  let activeSpeedSum = 0;
  let allSpeedSum = 0;
  let isSortedDesc = true;
  let prevDist = Infinity;
  let frontActiveSum = 0;
  let frontActiveCount = 0;
  let frontAllSum = 0;
  let frontAllCount = 0;

  for (let i = 0; i < n; i++) {
    const r = myGroupRiders[i];
    if (r.distance > prevDist) {
      isSortedDesc = false;
    }
    prevDist = r.distance;

    allSpeedSum += r.speed;
    if (frontAllCount < 4) {
      frontAllSum += r.speed;
      frontAllCount++;
    }

    const isActive =
      !r.hasFinished &&
      r.pacelinePhase !== 'rotating-off' &&
      r.targetRole !== 'recover' &&
      !r.isPullOrderRecovering &&
      !r.isBonked;
    if (isActive) {
      activeCount++;
      activeSpeedSum += r.speed;
      if (frontActiveCount < 4) {
        frontActiveSum += r.speed;
        frontActiveCount++;
      }
    }
  }

  if (isSortedDesc) {
    const avg = activeCount > 0 ? activeSpeedSum / activeCount : allSpeedSum / n;
    const frontAvg = activeCount > 0 ? frontActiveSum / frontActiveCount : frontAllSum / frontAllCount;
    return avg * 0.60 + frontAvg * 0.40;
  }

  const activePeers = myGroupRiders.filter(
    (r) =>
      !r.hasFinished &&
      r.pacelinePhase !== 'rotating-off' &&
      r.targetRole !== 'recover' &&
      !r.isPullOrderRecovering &&
      !r.isBonked
  );
  const pool = activePeers.length > 0 ? activePeers : myGroupRiders;
  const avg = pool.reduce((acc, r) => acc + r.speed, 0) / pool.length;
  const sortedFront = [...pool].sort((a, b) => b.distance - a.distance).slice(0, Math.min(4, pool.length));
  const frontAvg = sortedFront.reduce((acc, r) => acc + r.speed, 0) / sortedFront.length;
  return avg * 0.60 + frontAvg * 0.40;
}

function hasHealthyFastGroupTrafficAhead(
  groupPaceMps: number,
  myGroup: PelotonGroup | undefined,
  myGroupMemberSet: Set<string> | undefined,
  ridersAhead: RiderState[]
): boolean {
  if (!myGroup || myGroup.riderIds.length < 3) return false;
  const minFastSpeed = groupPaceMps - 0.20;
  for (let i = 0; i < ridersAhead.length; i++) {
    const a = ridersAhead[i];
    if (
      !a.isBonked &&
      a.targetRole !== 'recover' &&
      !a.isPullOrderRecovering &&
      a.pacelinePhase !== 'rotating-off' &&
      a.speed >= minFastSpeed &&
      (myGroupMemberSet ? myGroupMemberSet.has(a.id) : myGroup.riderIds.includes(a.id))
    ) {
      return true;
    }
  }
  return false;
}

function isSlowOrDroppingPackObstacle(
  candidate: RiderState,
  groupPaceMps: number,
  myGroup: PelotonGroup | undefined,
  hasHealthyFastAhead: boolean
): boolean {
  if (
    isRiderRotatingOff(candidate) ||
    candidate.targetRole === 'recover' ||
    candidate.isPullOrderRecovering ||
    candidate.isBonked
  ) {
    return true;
  }
  if (myGroup && myGroup.riderIds.length >= 3 && candidate.speed < groupPaceMps - 0.35) {
    // Only treat as a passable obstacle if active group traffic ahead is maintaining group speed
    return hasHealthyFastAhead;
  }
  return false;
}

export interface ClosedLoopChaseWattsResult {
  targetWatts: number;
  targetSpeedMps: number;
  requiredCloseRate: number;
  effectiveCloseRate: number;
}

/**
 * Closed-loop chase pace & wattage controller for an active front peloton tractor.
 * Reads the live Virtual Timing Mat gap, breakaway live speed, remaining distance to the
 * 3-5 km target catch zone (~4 km center), and 5-second rolling gap trend (`myGroup.gapDelta5s`),
 * then inverts bike physics to output exact target watts within W'-aware physiological ceilings.
 */
export function calculateClosedLoopChasePullWatts(params: {
  rider: RiderState;
  myGroup: PelotonGroup;
  leadBreakGroup: PelotonGroup | undefined;
  pullThreat: BreakawayThreatAssessment;
  groupPaceMps: number;
}): ClosedLoopChaseWattsResult {
  const { rider, myGroup, leadBreakGroup, pullThreat, groupPaceMps } = params;
  const gapSec = Math.max(0, pullThreat.gapSeconds);
  const distToGoMeters = Math.max(0, pullThreat.distToGoMeters);
  const cp = Math.max(180, rider.criticalPower || 320);
  const wRatio =
    rider.wPrimeMax && rider.wPrimeMax > 0
      ? Math.max(0, Math.min(1, rider.wPrimeBal / rider.wPrimeMax))
      : 1.0;
  const isSteepDescent = (rider.currentGradient || 0) < -0.025;

  const pelotonSpeedMps = Math.max(1, myGroup.avgSpeed || groupPaceMps || rider.speed || 10);
  const breakawaySpeedMps =
    leadBreakGroup && leadBreakGroup.avgSpeed > 1
      ? leadBreakGroup.avgSpeed
      : Math.max(5.0, pelotonSpeedMps);
  const gapMeters = Math.max(
    0,
    pullThreat.gapMeters > 0
      ? pullThreat.gapMeters
      : leadBreakGroup
      ? leadBreakGroup.leadDistance - myGroup.leadDistance
      : gapSec * pelotonSpeedMps
  );

  // Dynamic Closing-Speed Pacing (3km Catch Target):
  //   catchDistance = Math.max(500, distanceToFinish - 3000)
  //   timeToCatch = catchDistance / Math.max(pelotonSpeed, 1)
  //   requiredClosingSpeed = gapMeters / timeToCatch
  //   targetChaseSpeed = breakawaySpeed + requiredClosingSpeed
  const pacing = computeDynamicChaseTargetSpeed({
    distanceToFinishM: distToGoMeters,
    gapMeters,
    breakawaySpeedMps,
    pelotonSpeedMps,
    gapSeconds: gapSec,
  });

  const phase =
    myGroup.chaseCoalition?.active && myGroup.chaseCoalition.phase !== 'INACTIVE'
      ? myGroup.chaseCoalition.phase
      : evaluateChaseCoalitionPhase({
          hasBreakaway: gapMeters > 0 || gapSec > 0,
          distanceToFinishM: distToGoMeters,
          gapSeconds: gapSec,
        });

  const leashLimitSec = getLeashLimitSecondsForTerrain(pullThreat.terrainKind);
  let targetSpeedMps = pacing.targetChaseSpeedMps;
  let ceilingRatio = CHASE_PHASE2_MAX_CP;
  let floorRatio = 0;

  if (phase === 'LEASH') {
    if (gapSec <= leashLimitSec) {
      targetSpeedMps = Math.max(breakawaySpeedMps, pelotonSpeedMps * 0.96);
      ceilingRatio = 0.96;
      floorRatio = 0;
    } else {
      targetSpeedMps = Math.max(pacing.targetChaseSpeedMps, breakawaySpeedMps + 0.35);
      ceilingRatio = CHASE_PHASE1_EXCEEDED_MAX_CP;
      floorRatio = isSteepDescent ? 0 : CHASE_PHASE1_EXCEEDED_MIN_CP;
    }
  } else if (phase === 'STRUCTURED_REEL_IN') {
    const freshness = Math.max(
      0,
      Math.min(1, (wRatio - CHASE_PHASE2_W_PRIME_ROTATE_RATIO) / 0.45)
    );
    ceilingRatio =
      CHASE_PHASE2_MIN_CP + (CHASE_PHASE2_MAX_CP - CHASE_PHASE2_MIN_CP) * freshness;
    floorRatio = 0;
  } else if (phase === 'PANIC') {
    const panicPeel = getPanicPeelWPrimeRatio(rider);
    const freshness = Math.max(0, Math.min(1, (wRatio - panicPeel) / 0.55));
    ceilingRatio =
      CHASE_PHASE3_MIN_CP + (CHASE_PHASE3_MAX_CP - CHASE_PHASE3_MIN_CP) * freshness;
    floorRatio = 0;
  }

  const requiredWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: rider.speed || pelotonSpeedMps,
    targetSpeedMps,
    totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
    gradient: rider.currentGradient || 0,
    cdaBase: rider.cdaBase || 0.30,
    draftReduction: rider.draftBenefit || 0,
    posture: 'drops',
    crr: rider.currentCrr,
    accelTimeConstantSec: 2.2,
    maxAccelMps2: 1.05,
  });

  const ceilingWatts = Math.round(cp * ceilingRatio);
  const floorWatts = isSteepDescent ? 0 : Math.round(cp * floorRatio);
  const targetWatts = Math.max(floorWatts, Math.min(ceilingWatts, requiredWatts));
  const requiredCloseRate = gapSec / Math.max(1, pacing.timeToCatchSec);

  return {
    targetWatts,
    targetSpeedMps,
    requiredCloseRate,
    effectiveCloseRate: requiredCloseRate,
  };
}

export const FOLLOW_ATTACK_PUNCH_MAX_SPRINT_RATIO = 0.85;
export const FOLLOW_ATTACK_PUNCH_MAX_GAP_M = 30.0;
export const FOLLOW_ATTACK_PUNCH_MIN_WPRIME_RATIO = 0.35;
export const FOLLOW_ATTACK_PUNCH_TRIGGER_CP_RATIO = 1.35;
export const FOLLOW_ATTACK_STANDARD_CP_CAP = 1.50;

/**
 * Determines the wattage ceiling for a rider directly following an attack move:
 * - While the attacker is actively punching (> 135% CP), within jumpable range (<= 30m),
 *   and the follower still has >= 35% W', allow up to 85% of maxSprintPower (floored at 150% CP).
 * - Otherwise (clearance/breakaway phase, large gap, or low W'), keep the standard 150% CP cap.
 */
export function computeFollowAttackMaxWatts(params: {
  follower: Pick<RiderState, 'criticalPower' | 'maxSprintPower' | 'wPrimeBal' | 'wPrimeMax'>;
  attacker: Pick<RiderState, 'criticalPower' | 'power' | 'targetPower'>;
  gapMeters: number;
}): { maxFollowWatts: number; isPunchMatch: boolean; attackerOutputWatts: number } {
  const { follower, attacker, gapMeters } = params;
  const cp = Math.max(0, follower.criticalPower || 300);
  const maxSprint = Math.max(0, follower.maxSprintPower || cp * FOLLOW_ATTACK_STANDARD_CP_CAP);
  const standardCap = Math.round(Math.min(maxSprint, cp * FOLLOW_ATTACK_STANDARD_CP_CAP));
  const wPrimeRatio =
    follower.wPrimeMax && follower.wPrimeMax > 0
      ? Math.max(0, follower.wPrimeBal / follower.wPrimeMax)
      : 1.0;
  const attackerCp = Math.max(1, attacker.criticalPower || 300);
  const attackerOutputWatts = Math.max(attacker.power || 0, attacker.targetPower || 0);
  const isPunchMatch =
    gapMeters <= FOLLOW_ATTACK_PUNCH_MAX_GAP_M &&
    wPrimeRatio >= FOLLOW_ATTACK_PUNCH_MIN_WPRIME_RATIO &&
    attackerOutputWatts > attackerCp * FOLLOW_ATTACK_PUNCH_TRIGGER_CP_RATIO;

  if (!isPunchMatch) {
    return { maxFollowWatts: standardCap, isPunchMatch: false, attackerOutputWatts };
  }

  const punchTarget = Math.max(
    cp * FOLLOW_ATTACK_STANDARD_CP_CAP,
    maxSprint * FOLLOW_ATTACK_PUNCH_MAX_SPRINT_RATIO
  );
  return {
    maxFollowWatts: Math.round(Math.min(maxSprint, punchTarget)),
    isPunchMatch: true,
    attackerOutputWatts,
  };
}

/**
 * Calculates the exact dynamic wattage needed to execute a Tactical Role (Sit in, Rotate & Pull, Chase, Attack)
 * using group-speed awareness in packs, explicit Follow Wheel lock when targeted, and kinetic-damped chases.
 */
export function calculateTacticalWattage(
  rider: RiderState,
  role: TacticalRole,
  allRiders: RiderState[],
  groups: PelotonGroup[]
): { calculatedWatts: number; statusText: string; tetheredRiderName?: string } {
  // If bonked, legs are completely spent
  if (rider.isBonked) {
    return {
      calculatedWatts: Math.round(rider.criticalPower * 0.60),
      statusText: '💧 Bonked (Exhausted)',
    };
  }

  const lookup = getPelotonGroupLookup(allRiders, groups);

  // Follow Wheel Lock (lead-out, attack-marking, or wheel-surfing across race)
  if (rider.followTargetId && role !== 'attack' && role !== 'follow-attack') {
    const tCandidate = lookup.riderById.get(rider.followTargetId);
    const followTarget =
      tCandidate && !tCandidate.hasFinished && !isRiderRotatingOff(tCandidate)
        ? tCandidate
        : undefined;
    if (followTarget) {
      const gap = followTarget.distance - rider.distance;
      // If target dropped more than 3m behind or pulled > 100m ahead, release lock
      if (gap < -3.0 || gap > 100.0) {
        rider.followTargetId = null;
      } else {
        rider.pacelineLaneTargetM = followTarget.lane3dM;
        const isTargetAttacking = followTarget.targetRole === 'attack' || ((followTarget.power || 0) > followTarget.criticalPower * 1.35);
        const isTargetChasing = followTarget.targetRole === 'bridge' || followTarget.targetRole === 'follow-attack';

        // Use physics-based wheel tracking so steady following saves energy in the draft
        const physicsFollow = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed || 10.0,
          leaderSpeedMps: followTarget.speed || 10.0,
          gapMeters: gap,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: rider.posture || 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          crr: rider.currentCrr,
          targetGapMeters: BIKE_LENGTH + 0.35, // ~2.1m center-to-center tight wheel follow
        });

        // Cap Follow Wheel effort at attack wattage maximum (~150% CP) instead of all-out sprint watts
        const attackMaxWatts = Math.round(
          Math.min(rider.maxSprintPower || rider.criticalPower * 1.50, rider.criticalPower * 1.50)
        );

        let desiredWatts = physicsFollow.targetWatts;
        if (isTargetAttacking && gap > 2.2) {
          // Surge up to attack cap to bridge onto an accelerating attacker
          const gapUrgency = Math.min(1.0, (gap - 2.2) / 12.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (1.20 + 0.30 * gapUrgency)));
        } else if (isTargetChasing && gap > 2.2) {
          const gapUrgency = Math.min(1.0, (gap - 2.2) / 15.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (1.10 + 0.25 * gapUrgency)));
        } else if (gap > 3.5) {
          // Moderate tempo close if gap opened passively
          const gapUrgency = Math.min(1.0, (gap - 3.5) / 20.0);
          desiredWatts = Math.max(desiredWatts, Math.round(rider.criticalPower * (0.98 + 0.32 * gapUrgency)));
        }

        const clampedWatts = Math.round(
          Math.max(rider.criticalPower * 0.35, Math.min(attackMaxWatts, desiredWatts))
        );
        const statusPrefix = isTargetAttacking
          ? '⚡ Following Attack:'
          : isTargetChasing
          ? '🎯 Following Chase:'
          : '🎯 Following';
        return {
          calculatedWatts: clampedWatts,
          statusText: `${statusPrefix} ${followTarget.name}`,
          tetheredRiderName: followTarget.name,
        };
      }
    } else {
      rider.followTargetId = null;
    }
  }

  const myGroupIdx = lookup.groupIdxByRiderId.get(rider.id) ?? -1;
  const myGroup = myGroupIdx >= 0 ? groups[myGroupIdx] : undefined;
  const myGroupMemberSet = myGroupIdx >= 0 ? lookup.groupMemberSetByIdx[myGroupIdx] : undefined;
  const isGroupLeader = myGroup ? myGroup.leaderId === rider.id : false;

  const myGroupRiders = myGroupIdx >= 0 ? lookup.groupRidersByIdx[myGroupIdx] : [];
  const isLargeTeamPeloton =
    myGroupIdx >= 0 ? lookup.isTeamPelotonByIdx[myGroupIdx] : false;
  const groupPaceMps = getActiveGroupPaceMps(myGroup, myGroupRiders, rider.speed || 10.0);

  // Within a multi-rider group, only consider wheels inside the SAME group (never riders in a breakaway group ahead)
  const sameGroupPool = myGroup && myGroup.riderIds.length >= 2 ? myGroupRiders : allRiders;
  const ridersAhead: RiderState[] = [];
  let needsAheadSort = false;
  let lastAddedDist = -Infinity;
  for (let i = sameGroupPool.length - 1; i >= 0; i--) {
    const r = sameGroupPool[i];
    if (r.id !== rider.id && !isRiderRotatingOff(r) && r.distance > rider.distance) {
      if (r.distance < lastAddedDist) needsAheadSort = true;
      lastAddedDist = r.distance;
      ridersAhead.push(r);
    }
  }
  if (needsAheadSort) {
    ridersAhead.sort((a, b) => a.distance - b.distance);
  }
  const immediateLeader = ridersAhead[0] || null;

  switch (role) {
    case 'draft': {
      const preferredProtectDom = getLeaderProtectDomestiqueTarget(rider, myGroupRiders, {
        effectiveRole: 'draft',
        minAheadMeters: 0.35,
      });
      const teamPullingDomsInGroup = getActiveTeamPullingDomsInGroup(rider, myGroupRiders);
      const hasPullingDomTeammate = teamPullingDomsInGroup.length > 0 || Boolean(preferredProtectDom);
      let preferredPullingDom: RiderState | undefined;
      let bestDomDist = Infinity;
      for (let i = 0; i < teamPullingDomsInGroup.length; i++) {
        const m = teamPullingDomsInGroup[i];
        if (m.distance - rider.distance >= 0.35 && m.distance < bestDomDist) {
          bestDomDist = m.distance;
          preferredPullingDom = m;
        }
      }

      // If designated front puller in paceline (skipped for large multi-team pelotons with active pacers,
      // and skipped whenever a protected leader already has a same-team domestique pulling in the group)
      if (
        !hasPullingDomTeammate &&
        myGroup &&
        myGroup.pacelineState &&
        myGroup.pacelineState.activePullerId === rider.id &&
        rider.pacelinePhase === 'pulling'
      ) {
        const isAllSitIn = !myGroupRiders.some((r) => r.targetRole === 'pull');
        const timeLeft = Math.max(0, myGroup.pacelineState.pullDuration - myGroup.pacelineState.phaseTimer);

        if (isAllSitIn) {
          // All-sit-in group: steady tempo pull (~90% CP in large team pelotons, 88% in smaller groups)
          const sitInTempo = isLargeTeamPeloton ? 0.90 : 0.88;
          const pullWatts = Math.round(rider.criticalPower * sitInTempo);
          return {
            calculatedWatts: pullWatts,
            statusText: `🚴 Group Tempo Pull (Steady, ${timeLeft.toFixed(1)}s left in turn)`,
          };
        } else if (!isLargeTeamPeloton) {
          // Small/medium mixed group: 3s token pull at CP before swinging off
          const pullWatts = Math.round(rider.criticalPower * 1.00);
          return {
            calculatedWatts: pullWatts,
            statusText: `⚡ Token Pull (3s roll-through, ${timeLeft.toFixed(1)}s left)`,
          };
        }
      }

      // If rotating off wide after a courtesy pull: coast/feather brakes down to the tail, then match pace
      if (!hasPullingDomTeammate && rider.pacelinePhase === 'rotating-off') {
        const groupSpeed = myGroup ? myGroup.avgSpeed : rider.speed;
        const slotInfo = findRotateOffSlotTargetRider(
          rider,
          myGroupRiders,
          rider.raceMode === 'group-ride'
        );
        const plan = computeRotateOffSpeedPlan(rider, slotInfo.targetRider, groupSpeed);
        const dropKph = Math.round(plan.targetSpeedMps * 3.6 * 10) / 10;
        const isClimbRot = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
        return {
          calculatedWatts: plan.targetWatts,
          statusText: plan.shouldFeatherBrakes
            ? `↩️ Feathering brakes (${dropKph} km/h)`
            : isClimbRot
            ? `↩️ Easing to slot wheel (${dropKph} km/h)`
            : `↩️ Matching wheel pace (${dropKph} km/h)`,
        };
      }

      // SIT IN / DRAFT: Maintain group speed inside the aerodynamic slipstream pocket rather than locking onto
      // a single stalling rider ahead (ignoring rotating-off, recovering, bonked, dropping obstacles, or active attackers).
      // When a protected leader has a pulling domestique ahead in the group, prioritize sticking to their wheel/train!
      const isMultiGroup = Boolean(myGroup && myGroup.riderIds.length >= 2);
      const isSameTeamCheck = Boolean(rider.raceMode === 'team' && rider.team);
      const nonAttackingAhead: RiderState[] = [];
      for (let i = 0; i < ridersAhead.length; i++) {
        const r = ridersAhead[i];
        const unfollowedAttacker =
          isMultiGroup &&
          r.id !== rider.followTargetId &&
          !(isSameTeamCheck && r.team === rider.team) &&
          (r.targetRole === 'attack' || (r.power || 0) > r.criticalPower * 1.38);
        if (!unfollowedAttacker) nonAttackingAhead.push(r);
      }

      const hasFastTrafficDraft = hasHealthyFastGroupTrafficAhead(
        groupPaceMps,
        myGroup,
        myGroupMemberSet,
        nonAttackingAhead
      );

      const healthyAhead: RiderState[] = [];
      let firstSameCorridor: RiderState | undefined;
      let firstAdjacentClear: RiderState | undefined;
      let firstHealthy215: RiderState | undefined;
      let hasNonAttacking215 = false;

      const isWidePelotonDraft =
        myGroupRiders.length >= 6 &&
        !myGroupRiders.some((m) => m.raceMode === 'group-ride');
      const corridorLateralThreshold = isWidePelotonDraft ? 0.55 : 0.75;
      for (let i = 0; i < nonAttackingAhead.length; i++) {
        const r = nonAttackingAhead[i];
        const rGap = r.distance - rider.distance;
        if (rGap >= 2.15) hasNonAttacking215 = true;
        if (!isSlowOrDroppingPackObstacle(r, groupPaceMps, myGroup, hasFastTrafficDraft)) {
          healthyAhead.push(r);
          if (!firstSameCorridor && Math.abs((r.lane3dM ?? 0) - (rider.lane3dM ?? 0)) < corridorLateralThreshold) {
            firstSameCorridor = r;
          }
          if (!firstAdjacentClear && Math.abs(r.lane3dM ?? 0) < 1.05 && rGap >= 2.15) {
            firstAdjacentClear = r;
          }
          if (!firstHealthy215 && rGap >= 2.15) {
            firstHealthy215 = r;
          }
        }
      }

      const elongCfgDraft = PELOTON_POSITIONING_CONFIG.speedElongation;
      const isLargeStretchedPack =
        myGroupRiders.length >= elongCfgDraft.longitudinalStretchMinPackSize &&
        !myGroupRiders.some((m) => m.raceMode === 'group-ride') &&
        !isTenseInternalMoveUpAllowed(rider.positioningUrgency ?? 0);
      const stickingToProtectDom = Boolean(preferredProtectDom);
      const stickingToPullingDom = !stickingToProtectDom && Boolean(preferredPullingDom);
      const stickingToTeamWheel = stickingToProtectDom || stickingToPullingDom;
      const wheelToDraft =
        preferredProtectDom ||
        preferredPullingDom ||
        firstSameCorridor ||
        (isLargeStretchedPack && !rider.isMovingUp ? undefined : firstAdjacentClear) ||
        firstHealthy215 ||
        healthyAhead[0] ||
        (hasNonAttacking215 ? nonAttackingAhead[0] : undefined);

      if (!wheelToDraft) {
        const hasWorkingRiderInGroup =
          Boolean(myGroup && myGroupRiders.length >= 2) &&
          groupPaceMps >= 8.0 &&
          myGroupRiders.some(
            (o) =>
              o.id !== rider.id &&
              !o.hasFinished &&
              !o.isBonked &&
              !isRiderRotatingOff(o) &&
              (o.pacelinePhase === 'pulling' ||
                o.targetRole === 'pull' ||
                o.targetRole === 'bridge' ||
                o.targetRole === 'attack' ||
                typeof rider.lane3dM === 'number')
          );
        if (hasWorkingRiderInGroup) {
          const calmTargetSpeed = Math.max(5.0, groupPaceMps - 0.35);
          const easeWatts = calculateRequiredPowerForSpeed({
            currentSpeedMps: rider.speed || calmTargetSpeed,
            targetSpeedMps: calmTargetSpeed,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: 'hoods',
            accelTimeConstantSec: 2.5,
            maxAccelMps2: 0.45,
          });
          const floorRatio = (rider.currentGradient || 0) < -0.015 ? 0 : 0.48;
          const capRatio = hasPullingDomTeammate ? 0.60 : 0.65;
          const slotWatts = Math.min(
            Math.round(rider.criticalPower * capRatio),
            Math.max(Math.round(rider.criticalPower * floorRatio), easeWatts)
          );
          return {
            calculatedWatts: slotWatts,
            statusText: hasPullingDomTeammate
              ? 'Easing behind teammate into draft'
              : 'Easing into pack draft',
          };
        }
        // Nobody clearly ahead in group (or only an attacker jumping off the front): cruise calmly so pacers set tempo
        const calmRatio = hasPullingDomTeammate ? 0.68 : 0.72;
        return {
          calculatedWatts: Math.round(rider.criticalPower * calmRatio),
          statusText: hasPullingDomTeammate
            ? 'Waiting for teammate pull'
            : 'No wheel ahead (Cruising)',
        };
      }

      const gap = wheelToDraft.distance - rider.distance;
      const clusterSource = healthyAhead.length > 0 ? healthyAhead : ridersAhead;
      let clusterSumSpeed = 0;
      let clusterCount = 0;
      for (let i = 0; i < clusterSource.length; i++) {
        const r = clusterSource[i];
        const dDiff = r.distance - wheelToDraft.distance;
        if (dDiff >= 0 && dDiff <= 8.0) {
          clusterSumSpeed += r.speed;
          clusterCount++;
        } else if (dDiff > 8.0) {
          break;
        }
      }
      const leaderAvgSpeedMps =
        clusterCount > 0 ? clusterSumSpeed / clusterCount : wheelToDraft.speed;

      const isPackMode = !stickingToTeamWheel && Boolean(myGroup && myGroup.riderIds.length >= 2);
      const followResult = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed,
        leaderSpeedMps: stickingToTeamWheel
          ? wheelToDraft.speed * 0.85 + groupPaceMps * 0.15
          : wheelToDraft.speed,
        leaderAvgSpeedMps,
        groupAvgSpeedMps: isPackMode ? groupPaceMps : leaderAvgSpeedMps,
        isPackDraftMode: isPackMode,
        gapMeters: gap,
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.31,
        draftReduction: rider.draftBenefit || 0,
        posture: rider.posture || 'hoods',
        criticalPower: rider.criticalPower || 300,
        wPrimeBal: rider.wPrimeBal ?? 15000,
        isBonked: !!rider.isBonked,
        crr: rider.currentCrr,
        targetGapMeters: (() => {
          const baseGap = stickingToTeamWheel
            ? BIKE_LENGTH + 0.45
            : isWidePelotonDraft
            ? BIKE_LENGTH + 0.85
            : BIKE_LENGTH + 0.65;
          const isInSprintTrain =
            rider.sprintTrainStatus === 'FORMING_TRAIN' ||
            rider.sprintTrainStatus === 'IN_TRAIN' ||
            rider.sprintTrainStatus === 'LAUNCHING' ||
            rider.sprintTrainStatus === 'WHEEL_SURFING';
          if (stickingToTeamWheel || isInSprintTrain || rider.raceMode === 'group-ride') {
            return baseGap;
          }
          const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
          const elong = getSpeedElongationFactor(groupPaceMps, rider.currentGradient || 0);
          if (elong <= 0) return baseGap;
          let tailFrac = 0;
          if (myGroupRiders.length >= 8) {
            const packPos = rider.groupPosition ?? 0;
            const rawTail = packPos / myGroupRiders.length;
            if (rawTail > 0.45) {
              tailFrac = Math.min(1, (rawTail - 0.45) / 0.55);
            }
          }
          return baseGap + elong * (elongCfg.extraDraftGapMaxM + elongCfg.tailElasticGapMaxM * tailFrac);
        })(),
      });

      const wheelIsAttacking =
        wheelToDraft.targetRole === 'attack' ||
        (wheelToDraft.power || 0) > wheelToDraft.criticalPower * 1.35;
      const isTrailingGroupPace = rider.speed < groupPaceMps - 0.30;
      const isChasingMeaningfulBreak =
        isLargeTeamPeloton &&
        myGroupIdx > 0 &&
        Boolean(
          myGroup &&
            groups[0] &&
            (groups[0].riderIds.length >= 2 ||
              groups[0].leadDistance - myGroup.leadDistance >= 60)
        );
      const inPackDraftCap = wheelIsAttacking
        ? Math.round(rider.criticalPower * 1.32)
        : stickingToProtectDom
        ? Math.round(
            rider.criticalPower *
              (isTrailingGroupPace
                ? isChasingMeaningfulBreak
                  ? 1.14
                  : 1.08
                : preferredProtectDom?.isMovingUp && gap > 2.6
                ? 1.04
                : 0.98)
          )
        : stickingToPullingDom
        ? Math.round(
            rider.criticalPower *
              (gap > 5.0 ? 1.26 : gap > 3.0 ? 1.16 : 1.08)
          )
        : Math.round(
            rider.criticalPower *
              (gap > (isLargeStretchedPack ? 8.0 : 4.5)
                ? 1.26
                : gap > (isLargeStretchedPack ? 5.5 : 3.0) || isTrailingGroupPace
                ? isLargeStretchedPack
                  ? 1.08
                  : 1.18
                : isChasingMeaningfulBreak
                ? 1.16
                : isLargeStretchedPack
                ? 0.96
                : 0.98)
          );
      let regulatedDraftWatts =
        myGroup && myGroup.riderIds.length >= 2
          ? Math.min(followResult.targetWatts, inPackDraftCap)
          : followResult.targetWatts;

      const activeRouteNow = getActiveRoute();
      const totalRouteDistM = activeRouteNow
        ? Math.max(1000, activeRouteNow.totalDistanceKm * 1000)
        : Infinity;
      const distRemainingM = totalRouteDistM - rider.distance;
      let easingIntoDraft = false;
      let cruisingMoveUpApplied = false;

      const roleCfg = PELOTON_POSITIONING_CONFIG.roleCruising;
      const isLeaderRole =
        rider.teamRole === 'leader' ||
        rider.teamRole === 'secondary-leader' ||
        rider.teamRole === 'third-leader';
      const isDomestiqueRole = rider.teamRole === 'domestique';
      const isShieldingDomestique = isDomestiqueRole && Boolean(rider.isHoldingLeaderNose);

      // Pillar 8: Leader cruising position satisfaction (hysteresis move-up when too far back)
      if (
        !rider.isPlayer &&
        isLeaderRole &&
        myGroup &&
        myGroupRiders.length >= roleCfg.minPackSizeForPositioning &&
        rider.raceMode !== 'group-ride' &&
        !wheelIsAttacking &&
        distRemainingM > 1200
      ) {
        const leaderPosEval = evaluateLeaderCruisingPosition(
          rider,
          myGroupRiders,
          rider.positioningUrgency ?? 0
        );
        const hasNoseShieldDom = Boolean(
          stickingToProtectDom && preferredProtectDom?.isHoldingLeaderNose
        );
        if (hasNoseShieldDom) {
          // Follow our shielding domestique's wheel smoothly (they handle the escort lift if needed)
          rider.isMovingUp = Boolean(preferredProtectDom?.isMovingUp);
        } else if (leaderPosEval.wantsMoveUp && !rider.windSlotEaseBackActive) {
          const targetMoveUpSpeed = groupPaceMps + roleCfg.leaderSoloMoveUpSpeedBonusMps;
          const moveUpWatts = calculateRequiredPowerForSpeed({
            currentSpeedMps: rider.speed || targetMoveUpSpeed,
            targetSpeedMps: targetMoveUpSpeed,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: 'hoods',
            crr: rider.currentCrr,
            accelTimeConstantSec: 2.8,
            maxAccelMps2: 0.40,
          });
          const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
          const moveUpCpRatio = getHighSpeedMoveUpCpRatio(
            roleCfg.leaderSoloMoveUpMaxCpRatio,
            groupPaceMps,
            rider.positioningUrgency ?? 0,
            elongCfg.leaderMoveUpHighSpeedMaxCpRatio
          );
          const moveUpCapWatts = Math.round(rider.criticalPower * moveUpCpRatio);
          const boundedMoveUp = Math.min(moveUpCapWatts, Math.max(regulatedDraftWatts, moveUpWatts));
          if (boundedMoveUp > regulatedDraftWatts) {
            regulatedDraftWatts = boundedMoveUp;
            cruisingMoveUpApplied = true;
          }
          rider.isMovingUp = true;
        } else {
          rider.isMovingUp = false;
        }
      } else if (!rider.isPlayer && isLeaderRole) {
        rider.cruisingMoveUpActive = false;
        rider.isMovingUp = Boolean(
          stickingToProtectDom && preferredProtectDom?.isMovingUp
        );
      }

      if (
        myGroup &&
        myGroupRiders.length >= 2 &&
        groupPaceMps >= 8.0 &&
        !wheelIsAttacking &&
        !cruisingMoveUpApplied &&
        rider.speed >= groupPaceMps - 0.25 &&
        distRemainingM > 1200
      ) {
        let activeGroupTailDist = Infinity;
        for (let i = 0; i < myGroupRiders.length; i++) {
          const m = myGroupRiders[i];
          if (!m.hasFinished && !m.isBonked && !isRiderRotatingOff(m) && m.distance < activeGroupTailDist) {
            activeGroupTailDist = m.distance;
          }
        }
        const curDraft = rider.draftBenefit || 0;
        const wheelIsWorking =
          wheelToDraft.pacelinePhase === 'pulling' ||
          wheelToDraft.targetRole === 'pull' ||
          wheelToDraft.targetRole === 'bridge';
        const abreastOfPuller =
          !isShieldingDomestique &&
          wheelIsWorking &&
          gap < BIKE_LENGTH + 0.25 &&
          curDraft < 0.16;
        const flankDraftThreshold = isLeaderRole
          ? 0.18
          : isDomestiqueRole
          ? roleCfg.domestiqueWindToleranceMinWake * 0.5
          : 0.12;
        const cond2OpenWindFlank =
          !isShieldingDomestique &&
          typeof rider.lane3dM === 'number' &&
          curDraft < flankDraftThreshold &&
          myGroupRiders.length >= 2 &&
          gap <= 3.6 &&
          (!stickingToProtectDom || gap <= BIKE_LENGTH + 0.65) &&
          myGroup.leadDistance - rider.distance <= 6.0 &&
          (myGroupRiders.length === 2 || rider.distance > activeGroupTailDist + 1.5);
        const cond3WindSlotEaseBack =
          Boolean(rider.windSlotEaseBackActive) &&
          !isShieldingDomestique &&
          !rider.isMovingUp &&
          rider.distance > activeGroupTailDist + 1.2;

        if (abreastOfPuller || cond2OpenWindFlank || cond3WindSlotEaseBack) {
          const dropOffsetMps = abreastOfPuller
            ? 0.65
            : cond3WindSlotEaseBack
            ? roleCfg.windEaseBackSpeedOffsetMps
            : 0.45;
          const easeSpeedTarget = Math.max(
            4.0,
            Math.min(wheelToDraft.speed, groupPaceMps) - dropOffsetMps
          );
          const slotBackWatts = calculateRequiredPowerForSpeed({
            currentSpeedMps: rider.speed || easeSpeedTarget,
            targetSpeedMps: easeSpeedTarget,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: curDraft,
            posture: 'hoods',
            accelTimeConstantSec: 2.0,
            maxAccelMps2: 0.55,
          });
          const floorWatts =
            (rider.currentGradient || 0) < -0.015 ? 0 : Math.round(rider.criticalPower * 0.32);
          const capWatts = Math.round(rider.criticalPower * 0.58);
          const clampedSlotBackWatts = Math.min(capWatts, Math.max(floorWatts, slotBackWatts));
          if (clampedSlotBackWatts < regulatedDraftWatts) {
            regulatedDraftWatts = clampedSlotBackWatts;
            easingIntoDraft = true;
          }
        }
      }

      const leaderShortName = wheelToDraft.name ? wheelToDraft.name.split(' ')[0] : (wheelToDraft.id || 'Leader');
      let statusDesc = easingIntoDraft
        ? `Easing into draft behind #${wheelToDraft.bib ?? ''} ${leaderShortName}`
        : cruisingMoveUpApplied
        ? `Moving up into pack position`
        : `Drafting #${wheelToDraft.bib ?? ''} ${leaderShortName} (${gap.toFixed(1)}m gap)`;
      if (!easingIntoDraft && !cruisingMoveUpApplied) {
        if (followResult.status === 'freewheeling') {
          statusDesc = `Coasting behind #${wheelToDraft.bib ?? ''} (${gap.toFixed(1)}m)`;
        } else if (followResult.status === 'braking') {
          statusDesc = `Soft-braking behind #${wheelToDraft.bib ?? ''}`;
        } else if (followResult.status === 'surging') {
          statusDesc = `Closing wheel on #${wheelToDraft.bib ?? ''} (${gap.toFixed(1)}m)`;
        }
      }

      return {
        calculatedWatts: regulatedDraftWatts,
        statusText: statusDesc,
        tetheredRiderName: wheelToDraft.name || wheelToDraft.id,
      };
    }

    case 'pull': {
      if (rider.pacelinePhase === 'rotating-off') {
        // Position-driven wide peel-off: coast/feather brakes while ahead of the last working wheel,
        // then smoothly match target pace on arrival so the rider never gets dropped.
        const groupSpeed = myGroup ? myGroup.avgSpeed : rider.speed;
        const slotInfo = findRotateOffSlotTargetRider(
          rider,
          myGroupRiders,
          rider.raceMode === 'group-ride'
        );
        const plan = computeRotateOffSpeedPlan(rider, slotInfo.targetRider, groupSpeed);
        const dropKph = Math.round(plan.targetSpeedMps * 3.6 * 10) / 10;
        const isClimbRot = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
        return {
          calculatedWatts: plan.targetWatts,
          statusText: plan.shouldFeatherBrakes
            ? `↩️ Feathering brakes (${dropKph} km/h)`
            : isClimbRot
            ? `↩️ Easing to slot wheel (${dropKph} km/h)`
            : `↩️ Matching wheel pace (${dropKph} km/h)`,
        };
      }

      const leadBreakForPull = myGroupIdx > 0 ? groups[0] : undefined;
      const pullThreat =
        isLargeTeamPeloton && myGroup
          ? evaluateBreakawayThreatForGroup(leadBreakForPull, myGroup, allRiders)
          : null;
      const isIgnorableEarlyBreak =
        myGroupIdx > 0 && isLowThreatEarlyBreakawayGroup(leadBreakForPull, myGroup!, allRiders);
      const hasBreakawayAhead =
        myGroupIdx > 0 && Boolean(pullThreat && pullThreat.gapMeters > 18) && !isIgnorableEarlyBreak;
      const chaseState = hasBreakawayAhead && pullThreat ? pullThreat.chaseState : 'CONTROLLED';
      const isFullGasChase = hasBreakawayAhead && chaseState === 'FULL_GAS';
      const isUrgentChase = hasBreakawayAhead && (chaseState === 'URGENT' || isFullGasChase);
      const isLast10KmChase = hasBreakawayAhead && Boolean(pullThreat && pullThreat.distToGoMeters <= 10000);
      const isLast5KmChase = hasBreakawayAhead && Boolean(pullThreat && pullThreat.distToGoMeters <= 5000);
      const isUrgentMidRaceChase = hasBreakawayAhead && Boolean(isUrgentChase || pullThreat?.severity === 'urgent');
      const isOrganizedChase =
        hasBreakawayAhead && Boolean(isUrgentChase || pullThreat?.severity === 'chase' || pullThreat?.severity === 'urgent');
      const isActiveAiChaseTractor =
        isLargeTeamPeloton &&
        !rider.isPlayer &&
        hasBreakawayAhead &&
        (isOrganizedChase || isLast10KmChase || chaseState === 'CONTROLLED');

      const isActiveAttackerOrChaser = (o: RiderState): boolean =>
        o.targetRole === 'attack' ||
        o.targetRole === 'bridge' ||
        o.targetRole === 'follow-attack' ||
        (o.power || 0) > o.criticalPower * 1.35;

      // Helper: physics-inverted wind-overtake watts for a tractor moving up outside the pack (-0.78 lane).
      // Active chase tractors surge hard (~1.5x CP) to reach the front; no-breakaway peloton tempo tractors
      // glide up smoothly just slightly faster than pack speed (~96-108% CP) so they never splinter the pack.
      const computeTractorWindOvertakeWatts = (
        extraSpeedMps: number,
        wRatio: number,
        maxFreshMult: number,
        floorMultOverride?: number
      ): number => {
        const noseRiderSpeed = myGroupRiders[0]?.speed ?? groupPaceMps;
        const refPackSpeed = Math.max(groupPaceMps, noseRiderSpeed);
        const targetOvertakeSpeed = Math.max(
          refPackSpeed + extraSpeedMps,
          (rider.speed || refPackSpeed) + (isActiveAiChaseTractor ? 0.40 : 0.30)
        );
        const rawOvertakeWatts = calculateRequiredPowerForSpeed({
          currentSpeedMps: rider.speed || refPackSpeed,
          targetSpeedMps: targetOvertakeSpeed,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.30,
          draftReduction: rider.draftBenefit || 0,
          posture: 'drops',
          accelTimeConstantSec: 3.5,
          maxAccelMps2: 0.90,
        });
        const capMult = wRatio >= 0.25 ? maxFreshMult : wRatio >= 0.16 ? Math.min(maxFreshMult, 1.32) : Math.min(maxFreshMult, 1.18);
        const baseFloorMult = floorMultOverride ?? 1.12;
        const floorMult = (rider.currentGradient || 0) < -0.02 ? 0 : baseFloorMult;
        return Math.round(
          Math.max(
            rider.criticalPower * floorMult,
            Math.min(rider.criticalPower * capMult, rawOvertakeWatts)
          )
        );
      };

      // Shared active-pull evaluation for both multi-tractor queues and single-tractor peloton chases
      const computeFrontPullResponse = (
        timeLeftSec: number | null
      ): { calculatedWatts: number; statusText: string } => {
        const threatNow = pullThreat ?? evaluateBreakawayThreatForGroup(leadBreakForPull, myGroup!, allRiders);
        const last10KmMixed = hasBreakawayAhead && threatNow.distToGoMeters <= 10000;
        const last5KmMixed = hasBreakawayAhead && threatNow.distToGoMeters <= 5000;
        const wRatio = rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;

        // If this peloton tractor is still behind the peloton nose (or non-tractor pack riders),
        // move up the outside wind lane (-0.78) to reach the front instead of getting trapped,
        // ignoring lone attackers surging clear ahead of the pack body.
        let nonAttackNoseDist = myGroup!.leadDistance;
        if (!isActiveAiChaseTractor && isLargeTeamPeloton) {
          let bestPackDist = -Infinity;
          for (let k = 0; k < myGroupRiders.length; k++) {
            const o = myGroupRiders[k];
            if (
              !o.hasFinished &&
              o.pacelinePhase !== 'rotating-off' &&
              !isActiveAttackerOrChaser(o) &&
              o.distance > bestPackDist
            ) {
              bestPackDist = o.distance;
            }
          }
          if (Number.isFinite(bestPackDist)) {
            nonAttackNoseDist = bestPackDist;
          }
        }
        const gapBehindPelotonNose =
          (isActiveAiChaseTractor ? myGroup!.leadDistance : nonAttackNoseDist) - rider.distance;
        const noseThresholdM = isActiveAiChaseTractor ? 1.2 : 2.2;
        const hasNonTractorAhead =
          isLargeTeamPeloton &&
          !rider.isPlayer &&
          myGroupRiders.some(
            (o) =>
              o.id !== rider.id &&
              !o.hasFinished &&
              o.targetRole !== 'pull' &&
              o.pacelinePhase !== 'rotating-off' &&
              !isActiveAttackerOrChaser(o) &&
              o.distance > rider.distance + 0.35
          );
        if (
          isLargeTeamPeloton &&
          !rider.isPlayer &&
          (!rider.isUserTeam || isUrgentChase) &&
          (gapBehindPelotonNose > noseThresholdM || hasNonTractorAhead)
        ) {
          const isDeepBuriedChaseTractor = isActiveAiChaseTractor && gapBehindPelotonNose > 6.5;
          const overtakeWatts = computeTractorWindOvertakeWatts(
            isDeepBuriedChaseTractor ? 2.15 : isActiveAiChaseTractor ? 1.85 : 0.65,
            wRatio,
            isDeepBuriedChaseTractor ? 1.65 : isActiveAiChaseTractor ? 1.58 : 1.08,
            isActiveAiChaseTractor ? 1.12 : 0.96
          );
          return {
            calculatedWatts: overtakeWatts,
            statusText: '💨 Moving up into wind to take front',
          };
        }

        // Active peloton chase tractor on the nose: closed-loop gap-closure controller
        // driving the explicit CP bands (92-102% CONTROLLED, 100-112% URGENT, 108-120% FULL_GAS)
        // with smooth pack-cohesion guardrail so the train stays intact without choking speed!
        if (isActiveAiChaseTractor) {
          const closedLoop = calculateClosedLoopChasePullWatts({
            rider,
            myGroup: myGroup!,
            leadBreakGroup: leadBreakForPull,
            pullThreat: threatNow,
            groupPaceMps,
          });
          let nearestPackFollower: RiderState | undefined;
          let minFollowerGap = Infinity;
          for (let k = 0; k < myGroupRiders.length; k++) {
            const o = myGroupRiders[k];
            if (
              o.id !== rider.id &&
              !o.hasFinished &&
              !o.isBonked &&
              o.pacelinePhase !== 'rotating-off' &&
              o.distance <= rider.distance + 0.25
            ) {
              const g = Math.max(0, rider.distance - o.distance);
              if (g < minFollowerGap) {
                minFollowerGap = g;
                nearestPackFollower = o;
              }
            }
          }
          let finalChaseWatts = closedLoop.targetWatts;
          const isFlatOrRollingChaseNow =
            threatNow.terrainKind === 'flat' || threatNow.terrainKind === 'rolling';
          const cohesionGapTrigger = isFlatOrRollingChaseNow
            ? isFullGasChase
              ? 13.0
              : isUrgentChase
              ? 10.5
              : 8.5
            : isFullGasChase
            ? 8.5
            : isUrgentChase
            ? 6.5
            : 5.5;
          if (nearestPackFollower && minFollowerGap > cohesionGapTrigger) {
            const marginMps = minFollowerGap > cohesionGapTrigger + 3.5 ? 0.0 : 0.35;
            const cohesionWatts = calculateRequiredPowerForSpeed({
              currentSpeedMps: rider.speed || groupPaceMps,
              targetSpeedMps: Math.max(groupPaceMps, nearestPackFollower.speed + marginMps),
              totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
              gradient: rider.currentGradient || 0,
              cdaBase: rider.cdaBase || 0.30,
              draftReduction: rider.draftBenefit || 0,
              posture: 'drops',
              accelTimeConstantSec: 6.0,
              maxAccelMps2: 0.35,
            });
            const cohesionFloorRatio =
              (isFullGasChase ? 1.10 : isUrgentChase ? 1.02 : 0.92) +
              (threatNow.isSoloOrMicroBreak ? (isFlatOrRollingChaseNow ? 0.05 : 0.03) : 0);
            const minCohesionFloor =
              (rider.currentGradient || 0) < -0.02
                ? 0
                : Math.round(rider.criticalPower * cohesionFloorRatio);
            finalChaseWatts = Math.min(
              closedLoop.targetWatts,
              Math.max(minCohesionFloor, cohesionWatts)
            );
          }
          const zoneLabel = isFullGasChase
            ? 'Full Gas Panic Chase'
            : isUrgentChase
            ? 'Urgent Coalition Chase'
            : 'Controlled Tempo Chase';
          const turnSuffix = timeLeftSec !== null ? ` (${timeLeftSec.toFixed(0)}s left)` : '';
          return {
            calculatedWatts: finalChaseWatts,
            statusText: `🚴 Pulling Front ${zoneLabel}${turnSuffix}`,
          };
        }

        const isMotivatedSmallLeadBreakaway =
          !isLargeTeamPeloton &&
          myGroupIdx === 0 &&
          myGroup!.riderIds.length <= 6 &&
          rider.stageJob === 'breakaway';
        const totalDistM = Math.max(1000, (getActiveRoute()?.totalDistanceKm || 48.5) * 1000);
        const distToGoForPull = Math.max(0, totalDistM - rider.distance);
        const raceProgressForPull = Math.max(0, Math.min(1, rider.distance / totalDistM));
        const isBreakawayFinale = distToGoForPull <= 15000;
        const breakawayMultiplier =
          wRatio >= 0.55
            ? isBreakawayFinale
              ? 1.045
              : 1.025
            : wRatio >= 0.30
            ? 0.99
            : 0.94;
        const last10KmMixedMult =
          wRatio >= 0.45 ? (last5KmMixed ? 1.20 : 1.15) : wRatio >= 0.25 ? 1.09 : 1.02;
        const isNoBreakawayPelotonTempo =
          isLargeTeamPeloton && myGroupIdx === 0 && !hasBreakawayAhead;
        const isEarlyBreakControl =
          isLargeTeamPeloton && myGroupIdx > 0 && !hasBreakawayAhead;
        const activeTerrainForControl = getActiveStageTerrainKind();
        const earlyBreakControlMult =
          activeTerrainForControl === 'flat'
            ? 0.94
            : activeTerrainForControl === 'rolling'
            ? 0.91
            : 0.84;
        const pelotonTempoBaseMult =
          raceProgressForPull >= 0.70 || distToGoForPull <= 15000
            ? 0.97
            : raceProgressForPull >= 0.35
            ? 0.95
            : 0.93;
        const pelotonTempoMult =
          wRatio < 0.22 ? Math.min(pelotonTempoBaseMult, 0.90) : pelotonTempoBaseMult;
        const pullMultiplier = isLargeTeamPeloton
          ? hasBreakawayAhead
            ? 0.98
            : isEarlyBreakControl
            ? earlyBreakControlMult
            : pelotonTempoMult
          : isMotivatedSmallLeadBreakaway
          ? breakawayMultiplier
          : last10KmMixed
          ? last10KmMixedMult
          : 1.03;
        const hasMultiRiderPullTrain =
          isNoBreakawayPelotonTempo &&
          myGroupRiders.filter((r) => !r.hasFinished && !r.isBonked && r.targetRole === 'pull').length >= 2;
        const basePullWatts = Math.round(rider.criticalPower * pullMultiplier);
        const regulated = calculateRegulatedPullWattage({
          rider,
          basePullWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: last10KmMixed
            ? 0.88
            : isLargeTeamPeloton
            ? hasBreakawayAhead
              ? 0.52
              : isEarlyBreakControl
              ? activeTerrainForControl === 'flat' || activeTerrainForControl === 'rolling'
                ? 0.86
                : 0.52
              : Math.max(0.85, pelotonTempoMult - 0.04)
            : isMotivatedSmallLeadBreakaway
            ? 0.86
            : 0.56,
          isUrgentLast10KmChase: last10KmMixed || isUrgentMidRaceChase,
          isActiveChaseTrain: false,
          isPelotonTempoTrain: hasMultiRiderPullTrain,
        });
        const zoneLabel = last10KmMixed
          ? 'Full 10K Chase'
          : isLargeTeamPeloton
          ? hasBreakawayAhead
            ? 'Controlled Chase'
            : 'Peloton Tempo'
          : isMotivatedSmallLeadBreakaway
          ? 'Breakaway Drive'
          : 'in Z4';
        const turnSuffix = timeLeftSec !== null ? ` (${timeLeftSec.toFixed(1)}s left in turn)` : '';
        return {
          calculatedWatts: regulated.targetWatts,
          statusText: `🚴 Pulling Front ${zoneLabel}${turnSuffix}`,
        };
      };

      // ROTATE & PULL: Take turns at front in paceline queue, or hold wheel
      if (myGroup && myGroup.pacelineState && myGroup.pacelineState.queue.includes(rider.id)) {
        const pState = myGroup.pacelineState;

        if (rider.pacelinePhase === 'pulling') {
          const timeLeft = Math.max(0, pState.pullDuration - pState.phaseTimer);
          return computeFrontPullResponse(timeLeft);
        } else {
          // Queued peloton tractor moving up from mid-pack in the outside wind lane (-0.78)
          // so it slots directly onto 2nd/3rd wheel behind the lead tractor instead of tethering mid-pack.
          const queueIdx = pState.queue.indexOf(rider.id);
          const activePullerRider = myGroupRiders.find((gr) => gr.id === pState.activePullerId);
          if (
            isLargeTeamPeloton &&
            !rider.isPlayer &&
            !rider.isUserTeam &&
            !rider.isBonked
          ) {
            const frontRefDist = activePullerRider
              ? isActiveAiChaseTractor
                ? Math.max(activePullerRider.distance, myGroup.leadDistance)
                : activePullerRider.distance
              : myGroup.leadDistance;
            const desiredSlotDist = frontRefDist - Math.max(1, queueIdx) * 2.15;
            const gapToSlot = desiredSlotDist - rider.distance;
            let nonTractorsAhead = 0;
            for (let k = 0; k < myGroupRiders.length; k++) {
              const o = myGroupRiders[k];
              if (
                o.id !== rider.id &&
                !o.hasFinished &&
                o.targetRole !== 'pull' &&
                o.pacelinePhase !== 'rotating-off' &&
                !isActiveAttackerOrChaser(o) &&
                o.distance > rider.distance + 0.3
              ) {
                nonTractorsAhead++;
                if (nonTractorsAhead >= 2) break;
              }
            }
            const slotThreshold = isActiveAiChaseTractor ? 1.5 : 3.2;
            const trafficThreshold = isActiveAiChaseTractor ? 1 : 3;
            if (gapToSlot > slotThreshold || nonTractorsAhead >= trafficThreshold) {
              const wRatio = rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
              const extraSpeed = isActiveAiChaseTractor ? (gapToSlot > 6.0 ? 1.92 : 1.25) : 0.65;
              return {
                calculatedWatts: computeTractorWindOvertakeWatts(
                  extraSpeed,
                  wRatio,
                  isActiveAiChaseTractor ? 1.62 : 1.08,
                  isActiveAiChaseTractor ? 1.12 : 0.96
                ),
                statusText: '💨 Moving up outside wind to front train',
              };
            }
          }

          // Following in paceline queue, maintaining group pace inside draft envelope while bypassing stalling obstacles
          const hasFastTrafficPull = hasHealthyFastGroupTrafficAhead(
            groupPaceMps,
            myGroup,
            myGroupMemberSet,
            ridersAhead
          );
          const healthyAhead = ridersAhead.filter(
            (r) => !isSlowOrDroppingPackObstacle(r, groupPaceMps, myGroup, hasFastTrafficPull)
          );
          // For queued paceline riders, prefer tracking the rider directly ahead in the rotation queue
          const prevTrainId = queueIdx > 0 ? pState.queue[queueIdx - 1] : undefined;
          const prevTrainWheel = prevTrainId
            ? healthyAhead.find((r) => r.id === prevTrainId)
            : undefined;
          const sameCorridorAhead = healthyAhead.filter(
            (r) => Math.abs((r.lane3dM ?? 0) - (rider.lane3dM ?? 0)) < (isLargeTeamPeloton ? 0.55 : 0.75)
          );
          const adjacentClearAhead = healthyAhead.filter(
            (r) =>
              Math.abs(r.lane3dM ?? 0) < 1.00 &&
              r.distance - rider.distance >= 2.15
          );
          const wheelToDraft =
            prevTrainWheel ||
            sameCorridorAhead[0] ||
            adjacentClearAhead[0] ||
            healthyAhead[0] ||
            immediateLeader;
          const turnMsg = queueIdx === 1 ? 'Next to pull!' : `${queueIdx} turns away`;

          if (!wheelToDraft) {
            // If an active puller is riding level with or just behind this queued follower,
            // ease smoothly behind the active puller's wheel instead of pulling side-by-side!
            if (
              activePullerRider &&
              activePullerRider.id !== rider.id &&
              !activePullerRider.hasFinished &&
              !isRiderRotatingOff(activePullerRider) &&
              rider.distance - activePullerRider.distance <= 3.0
            ) {
              const easeSpeedTarget = Math.max(4.0, activePullerRider.speed - 0.65);
              const tuckBehindWatts = calculateRequiredPowerForSpeed({
                currentSpeedMps: rider.speed || easeSpeedTarget,
                targetSpeedMps: easeSpeedTarget,
                totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
                gradient: rider.currentGradient || 0,
                cdaBase: rider.cdaBase || 0.31,
                draftReduction: rider.draftBenefit || 0,
                posture: 'hoods',
                accelTimeConstantSec: 2.0,
                maxAccelMps2: 0.55,
              });
              const floorWatts =
                (rider.currentGradient || 0) < -0.015 ? 0 : Math.round(rider.criticalPower * 0.30);
              const capWatts = Math.round(rider.criticalPower * 0.58);
              return {
                calculatedWatts: Math.min(capWatts, Math.max(floorWatts, tuckBehindWatts)),
                statusText: `Easing onto #${activePullerRider.bib} wheel (${turnMsg})`,
                tetheredRiderName: activePullerRider.name,
              };
            }
            if (isActiveAiChaseTractor) {
              return computeFrontPullResponse(null);
            }
            const rawNoseQueueWatts = Math.round(rider.criticalPower * (isLargeTeamPeloton ? 0.93 : 0.85));
            const regulatedNoseQueue = calculateRegulatedPullWattage({
              rider,
              basePullWatts: rawNoseQueueWatts,
              myGroup,
              myGroupRiders,
              allRiders,
              minPullFloorRatio: isLargeTeamPeloton ? (myGroupIdx > 0 ? 0.72 : 0.85) : 0.48,
              isActiveChaseTrain: isLargeTeamPeloton,
            });
            return {
              calculatedWatts: regulatedNoseQueue.targetWatts,
              statusText: `Paceline (#${queueIdx + 1} in queue)`,
            };
          }

          const gap = wheelToDraft.distance - rider.distance;
          const clusterSource = healthyAhead.length > 0 ? healthyAhead : ridersAhead;
          const aheadCluster = clusterSource.filter(
            (r) => r.distance >= wheelToDraft.distance && r.distance - wheelToDraft.distance <= 8.0
          );
          const leaderAvgSpeedMps =
            aheadCluster.length > 0
              ? aheadCluster.reduce((acc, r) => acc + r.speed, 0) / aheadCluster.length
              : wheelToDraft.speed;

          const isPackMode = !prevTrainWheel && Boolean(myGroup && myGroup.riderIds.length >= 2);
          const followResult = calculateDraftFollowWattage({
            followerSpeedMps: rider.speed,
            leaderSpeedMps: wheelToDraft.speed,
            leaderAvgSpeedMps,
            groupAvgSpeedMps: isPackMode ? groupPaceMps : leaderAvgSpeedMps,
            isPackDraftMode: isPackMode,
            gapMeters: gap,
            totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
            gradient: rider.currentGradient || 0,
            cdaBase: rider.cdaBase || 0.31,
            draftReduction: rider.draftBenefit || 0,
            posture: rider.posture || 'drops',
            criticalPower: rider.criticalPower || 300,
            wPrimeBal: rider.wPrimeBal ?? 15000,
            isBonked: !!rider.isBonked,
            crr: rider.currentCrr,
            targetGapMeters: isLargeTeamPeloton ? BIKE_LENGTH + 0.50 : BIKE_LENGTH + 0.55,
          });

          const wheelIsAttacking =
            wheelToDraft.targetRole === 'attack' ||
            (wheelToDraft.power || 0) > wheelToDraft.criticalPower * 1.35;
          const isTrailingGroupPace = rider.speed < groupPaceMps - 0.30;
          const inPackPullFollowCap = wheelIsAttacking
            ? Math.round(rider.criticalPower * 1.32)
            : rider.raceMode === 'group-ride'
            ? Math.round(rider.criticalPower * (gap > 4.0 ? 1.24 : 1.15))
            : Math.round(
                rider.criticalPower *
                  (gap > 4.5 ? 1.26 : gap > 3.0 || isTrailingGroupPace ? 1.20 : isLargeTeamPeloton && myGroupIdx > 0 ? 1.16 : 0.96)
              );
          let regulatedFollowWatts =
            myGroup && myGroup.riderIds.length >= 2
              ? Math.min(followResult.targetWatts, inPackPullFollowCap)
              : followResult.targetWatts;

          // Prevent queued paceline followers from hanging abreast of the active puller in open wind:
          // if overlapping (< 2.0m center gap) or exposed sideways with low draft, ease smoothly onto their wheel.
          const curDraftPullFollow = rider.draftBenefit || 0;
          const isAbreastOfPullWheel =
            !wheelIsAttacking &&
            groupPaceMps >= 7.5 &&
            rider.speed >= groupPaceMps - 0.25 &&
            ((gap < BIKE_LENGTH + 0.25 && curDraftPullFollow < 0.16) ||
              (typeof rider.lane3dM === 'number' && curDraftPullFollow < 0.12 && gap <= 3.4));
          if (isAbreastOfPullWheel) {
            const dropOffsetMps = gap < BIKE_LENGTH + 0.25 ? 0.65 : 0.45;
            const easeSpeedTarget = Math.max(
              4.0,
              Math.min(wheelToDraft.speed, groupPaceMps) - dropOffsetMps
            );
            const tuckWatts = calculateRequiredPowerForSpeed({
              currentSpeedMps: rider.speed || easeSpeedTarget,
              targetSpeedMps: easeSpeedTarget,
              totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
              gradient: rider.currentGradient || 0,
              cdaBase: rider.cdaBase || 0.31,
              draftReduction: curDraftPullFollow,
              posture: 'hoods',
              accelTimeConstantSec: 2.0,
              maxAccelMps2: 0.55,
            });
            const floorWatts =
              (rider.currentGradient || 0) < -0.015 ? 0 : Math.round(rider.criticalPower * 0.30);
            const capWatts = Math.round(rider.criticalPower * 0.58);
            const clampedTuckWatts = Math.min(capWatts, Math.max(floorWatts, tuckWatts));
            if (clampedTuckWatts < regulatedFollowWatts) {
              regulatedFollowWatts = clampedTuckWatts;
            }
          }

          return {
            calculatedWatts: regulatedFollowWatts,
            statusText: `Paceline Wheel #${wheelToDraft.bib} (${turnMsg})`,
            tetheredRiderName: wheelToDraft.name,
          };
        }
      }

      // Single-tractor peloton chase fallback (when only 1 motivated team is chasing so pacelineState is undefined)
      if (
        myGroup &&
        isLargeTeamPeloton &&
        !rider.isPlayer &&
        !rider.isUserTeam &&
        rider.pacelinePhase === 'pulling'
      ) {
        return computeFrontPullResponse(null);
      }

      // Fallback if solo or group rotation not active
      if (isGroupLeader || !immediateLeader || (myGroup && myGroup.riderIds.length === 1)) {
        const wRatio = rider.wPrimeMax && rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
        const isMotivatedBreakLead =
          myGroupIdx === 0 && (!myGroup || myGroup.riderIds.length <= 6) && rider.stageJob === 'breakaway';
        const isIgnorableFallbackBreak =
          myGroupIdx > 0 && myGroup && isLowThreatEarlyBreakawayGroup(groups[myGroupIdx - 1], myGroup, allRiders);
        const hasFallbackBreakAhead =
          myGroupIdx > 0 &&
          groups[myGroupIdx - 1] &&
          groups[myGroupIdx - 1].leadDistance - rider.distance > 18 &&
          !isIgnorableFallbackBreak;
        const totalDistMetersFallback = Math.max(1000, (getActiveRoute()?.totalDistanceKm || 48.5) * 1000);
        const distToGoFallback = Math.max(0, totalDistMetersFallback - rider.distance);
        const isLast10KmFallbackChase = Boolean(hasFallbackBreakAhead && distToGoFallback <= 10000);
        const isLast5KmFallbackChase = Boolean(hasFallbackBreakAhead && distToGoFallback <= 5000);
        const fallbackMultiplier = isMotivatedBreakLead
          ? (wRatio >= 0.45 ? 1.08 : wRatio >= 0.25 ? 1.04 : 0.98)
          : isLast10KmFallbackChase
          ? (wRatio >= 0.45 ? (isLast5KmFallbackChase ? 1.18 : 1.14) : 1.06)
          : 1.02;
        const basePullWatts = Math.round(rider.criticalPower * fallbackMultiplier);
        const regulated = calculateRegulatedPullWattage({
          rider,
          basePullWatts,
          myGroup,
          myGroupRiders,
          allRiders,
          minPullFloorRatio: isMotivatedBreakLead ? 0.88 : isLast10KmFallbackChase ? 0.72 : 0.56,
          isUrgentLast10KmChase: isLast10KmFallbackChase,
        });
        return {
          calculatedWatts: regulated.targetWatts,
          statusText: isMotivatedBreakLead
            ? '🚴 Breakaway Drive (Solo/Lead)'
            : isLast10KmFallbackChase
            ? '🚴 Pulling Front Full 10K Chase'
            : '🚴 Front Pull (Solo/Break)',
        };
      } else {
        const gap = immediateLeader.distance - rider.distance;
        const isPackMode = Boolean(myGroup && myGroup.riderIds.length >= 2);
        const followResult = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: immediateLeader.speed,
          leaderAvgSpeedMps: isPackMode ? groupPaceMps : immediateLeader.speed,
          groupAvgSpeedMps: isPackMode ? groupPaceMps : immediateLeader.speed,
          isPackDraftMode: isPackMode,
          gapMeters: gap,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: rider.posture || 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.65,
        });

        const cappedFallbackWatts = isPackMode
          ? Math.min(followResult.targetWatts, Math.round(rider.criticalPower * (gap > 4.5 ? 1.18 : 0.98)))
          : followResult.targetWatts;

        return {
          calculatedWatts: cappedFallbackWatts,
          statusText: `Following #${immediateLeader.bib ?? '?'} ${(immediateLeader.name || 'Rider').split(' ')[0]} (${gap.toFixed(1)}m)`,
          tetheredRiderName: immediateLeader.name,
        };
      }
    }

    case 'bridge': {
      // BRIDGE NEXT GROUP: High TT bridge across open road, tapering closing speed cleanly
      // onto the target group's tail so riders tuck into the draft without blasting past the front.
      const myGroupIdxNow = myGroupIdx;
      const targetGroupIdx = myGroupIdxNow > 0 ? myGroupIdxNow - 1 : 0;
      const targetGroup = groups[targetGroupIdx];

      if (myGroupIdxNow === 0 || !targetGroup || targetGroup.id === myGroup?.id) {
        const activeAttackerAhead = ridersAhead.find(
          (r) => (!r.team || r.team !== rider.team) && (r.targetRole === 'attack' || (r.power || 0) > r.criticalPower * 1.35)
        );
        if (activeAttackerAhead) {
          const attGap = activeAttackerAhead.distance - rider.distance;
          const closingExcess = rider.speed - activeAttackerAhead.speed;
          if (attGap <= 8.0 && closingExcess > 0.45) {
            const matchEval = calculateDraftFollowWattage({
              followerSpeedMps: rider.speed,
              leaderSpeedMps: activeAttackerAhead.speed,
              gapMeters: Math.max(2.05, attGap),
              totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
              gradient: rider.currentGradient || 0,
              cdaBase: rider.cdaBase || 0.31,
              draftReduction: rider.draftBenefit || 0,
              posture: 'drops',
              criticalPower: rider.criticalPower || 300,
              wPrimeBal: rider.wPrimeBal ?? 15000,
              isBonked: !!rider.isBonked,
              targetGapMeters: BIKE_LENGTH + 0.5,
            });
            return {
              calculatedWatts: Math.min(matchEval.targetWatts, Math.round(rider.criticalPower * 1.15)),
              statusText: `🎯 Latching onto ${(activeAttackerAhead.name || 'Rider').split(' ')[0]} (${Math.round(attGap)}m)`,
            };
          }
          return {
            calculatedWatts: Math.round(rider.criticalPower * 1.28),
            statusText: `🎯 Bridging to ${(activeAttackerAhead.name || 'Rider').split(' ')[0]} (${Math.round(attGap)}m gap)`,
          };
        }
        return {
          calculatedWatts: Math.round(rider.criticalPower * 1.05),
          statusText: 'Leading road (Holding pace)',
        };
      }

      const rawTargetRiders = lookup.groupRidersByIdx[targetGroupIdx] ?? [];
      const targetGroupRiders = rawTargetRiders.filter((r) => !r.hasFinished);
      const healthyTargetRiders = targetGroupRiders.filter(
        (r) => !r.isBonked && r.targetRole !== 'recover' && !isRiderRotatingOff(r)
      );
      const refTargetRiders = healthyTargetRiders.length > 0 ? healthyTargetRiders : targetGroupRiders;
      let tailRider: RiderState | null = null;
      for (let k = 0; k < refTargetRiders.length; k++) {
        const cand = refTargetRiders[k];
        if (!tailRider || cand.distance < tailRider.distance) {
          tailRider = cand;
        }
      }
      if (!tailRider) tailRider = immediateLeader;
      const gapToTail = tailRider ? tailRider.distance - rider.distance : targetGroup.leadDistance - rider.distance;
      const targetSpeedMps =
        refTargetRiders.length > 0
          ? getActiveGroupPaceMps(targetGroup, refTargetRiders, targetGroup.avgSpeed || rider.speed)
          : (targetGroup.avgSpeed || rider.speed);
      const closingExcess = rider.speed - targetSpeedMps;

      if (gapToTail <= 4.0 && tailRider && closingExcess <= 0.45) {
        const dockDraft = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: tailRider.speed,
          leaderAvgSpeedMps: targetSpeedMps,
          groupAvgSpeedMps: targetSpeedMps,
          isPackDraftMode: true,
          gapMeters: Math.max(2.1, gapToTail),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.75,
        });
        return {
          calculatedWatts: dockDraft.targetWatts,
          statusText: `🎯 Bridged! Drafting on ${targetGroup.name}`,
        };
      }

      const fullBridgeWatts = Math.round(rider.criticalPower * 1.32);
      // Dynamic deceleration envelope based on closing excess kinetic speed so bridgers
      // match target group speed smoothly before arriving at the back wheel.
      const approachZoneMeters = Math.max(12.0, closingExcess > 0 ? closingExcess * 8.0 + 4.0 : 8.0);
      if (gapToTail <= approachZoneMeters) {
        const gapFrac = Math.max(0, Math.min(1, (gapToTail - 2.5) / Math.max(1, approachZoneMeters - 2.5)));
        const desiredApproachSpeed = targetSpeedMps + gapFrac * 1.4;
        const matchFollow = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed,
          leaderSpeedMps: desiredApproachSpeed,
          leaderAvgSpeedMps: targetSpeedMps,
          groupAvgSpeedMps: targetSpeedMps,
          isPackDraftMode: false,
          gapMeters: Math.max(2.05, gapToTail),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.85,
        });

        let taperedWatts: number;
        if (closingExcess > 0.85 && gapToTail <= 12.0) {
          // Carrying significant excess momentum right behind the tail: freewheel/coast to avoid overshoot
          taperedWatts = 0;
        } else if (rider.speed > desiredApproachSpeed + 0.15) {
          taperedWatts = Math.min(matchFollow.targetWatts, Math.round(rider.criticalPower * 0.90));
        } else {
          taperedWatts = Math.round(
            matchFollow.targetWatts + (fullBridgeWatts - matchFollow.targetWatts) * (gapFrac * 0.75)
          );
        }

        return {
          calculatedWatts: Math.max(0, Math.min(fullBridgeWatts, taperedWatts)),
          statusText: `🎯 Easing onto ${targetGroup.name} (${Math.max(0, Math.round(gapToTail))}m)`,
        };
      }

      // All-out maximum time-trial effort across open road gap
      return {
        calculatedWatts: fullBridgeWatts,
        statusText: `🎯 Full TT Bridge! (${Math.round(gapToTail)}m gap to ${targetGroup.name})`,
      };
    }

    case 'follow-attack': {
      // FOLLOW ATTACK: React to an opponent attack using variable high wattage to close onto
      // the attacker's wheel/group, then slow down cleanly to tuck into their draft once caught.
      const targetId = rider.attackReactionTargetId || rider.followTargetId;
      let targetAttacker = targetId ? lookup.riderById.get(targetId) : undefined;
      if (!targetAttacker || targetAttacker.hasFinished || isRiderRotatingOff(targetAttacker)) {
        targetAttacker =
          ridersAhead.find(
            (r) =>
              (!r.team || r.team !== rider.team) &&
              (r.targetRole === 'attack' || (r.power || 0) > r.criticalPower * 1.32)
          ) || immediateLeader || undefined;
      }

      if (!targetAttacker) {
        const draftFollow = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed || 10,
          leaderSpeedMps: groupPaceMps,
          gapMeters: 3.0,
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.55,
        });
        return {
          calculatedWatts: Math.min(draftFollow.targetWatts, Math.round(rider.criticalPower * 0.95)),
          statusText: '⚡ Settling back into pack',
        };
      }

      const gap = targetAttacker.distance - rider.distance;
      const closingExcess = (rider.speed || 0) - (targetAttacker.speed || 0);
      const isTargetSprintingHard =
        targetAttacker.targetRole === 'attack' ||
        (targetAttacker.power || 0) > targetAttacker.criticalPower * 1.32;

      // Caught attacker / sitting inside wheel range: slow down and draft smoothly on wheel
      if (gap <= 3.6) {
        const wheelDock = calculateDraftFollowWattage({
          followerSpeedMps: rider.speed || targetAttacker.speed,
          leaderSpeedMps: targetAttacker.speed,
          leaderAvgSpeedMps: targetAttacker.speed,
          gapMeters: Math.max(2.05, gap),
          totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
          gradient: rider.currentGradient || 0,
          cdaBase: rider.cdaBase || 0.31,
          draftReduction: rider.draftBenefit || 0,
          posture: 'hoods',
          criticalPower: rider.criticalPower || 300,
          wPrimeBal: rider.wPrimeBal ?? 15000,
          isBonked: !!rider.isBonked,
          targetGapMeters: BIKE_LENGTH + 0.45,
        });
        const wheelCap = closingExcess > 0.35 ? 0.85 : 1.05;
        return {
          calculatedWatts: Math.max(0, Math.min(wheelDock.targetWatts, Math.round(rider.criticalPower * wheelCap))),
          statusText: `⚡ In wheel of ${(targetAttacker.name || 'Rider').split(' ')[0]} (${Math.max(0, gap).toFixed(1)}m)`,
          tetheredRiderName: targetAttacker.name || 'Rider',
        };
      }

      // Dynamic variable high wattage scaled by gap & attacker pace, tapering smoothly just before arrival.
      // Direct wheel-followers may match an active explosive punch up to 85% max sprint while close and fresh.
      const { maxFollowWatts, isPunchMatch, attackerOutputWatts } = computeFollowAttackMaxWatts({
        follower: rider,
        attacker: targetAttacker,
        gapMeters: gap,
      });
      const approachZone = Math.max(8.0, closingExcess > 0 ? closingExcess * 6.5 + 3.5 : 6.0);
      const gapUrgency = Math.max(0, Math.min(1, (gap - 3.6) / 26.0));
      const desiredClosingSpeed =
        gap <= approachZone
          ? targetAttacker.speed + Math.max(0, (gap - 2.6) / Math.max(1, approachZone - 2.6)) * 1.5
          : targetAttacker.speed + Math.min(2.6, 0.7 + gap * 0.08);

      const physicsMatch = calculateDraftFollowWattage({
        followerSpeedMps: rider.speed || targetAttacker.speed,
        leaderSpeedMps: desiredClosingSpeed,
        leaderAvgSpeedMps: targetAttacker.speed,
        gapMeters: Math.max(2.05, gap),
        totalMassKg: (rider.weightKg || 70) + (rider.bikeWeightKg || 8),
        gradient: rider.currentGradient || 0,
        cdaBase: rider.cdaBase || 0.31,
        draftReduction: rider.draftBenefit || 0,
        posture: isPunchMatch ? 'standing' : 'drops',
        criticalPower: rider.criticalPower || 300,
        wPrimeBal: rider.wPrimeBal ?? 15000,
        isBonked: !!rider.isBonked,
        targetGapMeters: BIKE_LENGTH + 0.50,
      });

      const surgeMult = (isTargetSprintingHard ? 1.22 : 1.14) + gapUrgency * 0.28;
      let variableWatts = Math.max(physicsMatch.targetWatts, Math.round(rider.criticalPower * surgeMult));
      if (isPunchMatch) {
        const matchFloor = Math.round(
          Math.min(
            maxFollowWatts,
            Math.max(rider.criticalPower * FOLLOW_ATTACK_STANDARD_CP_CAP, attackerOutputWatts * 0.92)
          )
        );
        variableWatts = Math.max(variableWatts, matchFloor);
      }

      if (gap <= approachZone && closingExcess > 0.35) {
        if (closingExcess > 0.85 && gap <= 8.5) {
          variableWatts = Math.round(rider.criticalPower * 0.45);
        } else {
          const easeFrac = Math.max(0, Math.min(1, (gap - 3.6) / Math.max(1, approachZone - 3.6)));
          variableWatts = Math.round(
            physicsMatch.targetWatts + (variableWatts - physicsMatch.targetWatts) * easeFrac * 0.7
          );
        }
      }

      return {
        calculatedWatts: Math.max(Math.round(rider.criticalPower * 0.40), Math.min(maxFollowWatts, variableWatts)),
        statusText: `⚡ Following ${(targetAttacker.name || 'Rider').split(' ')[0]}'s attack (${Math.round(gap)}m)`,
        tetheredRiderName: targetAttacker.name || 'Rider',
      };
    }

    case 'attack': {
      // ATTACK: Break away out of slipstream at ~150% CP
      const attackWatts = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 1.50));
      return {
        calculatedWatts: attackWatts,
        statusText: '⚡ All-Out Attack! Breaking away!',
      };
    }

    case 'super-tuck': {
      return {
        calculatedWatts: 140,
        statusText: '🚀 Super-Tuck Aero Descent',
      };
    }

    default:
      return {
        calculatedWatts: Math.round(rider.criticalPower * 0.82),
        statusText: 'Cruising',
      };
  }
}

export const YELL_TO_PULL_COOLDOWN_SECONDS = 45 * 60; // 45 simulated minutes (2700s)

/**
 * Checks whether a candidate lateral lane has any longitudinally overlapping rider nearby.
 * Includes tie-breaking reservation against riders further ahead (or lower bib) already
 * targeting that lane so two teammates do not simultaneously steer into the exact same rail.
 */
export function isLaneOccupied(
  rider: RiderState,
  candidateLaneM: number,
  nearbyRiders: RiderState[],
  behindClearance: number = 2.15,
  aheadClearance: number = 2.45,
  laneHalfWidthM: number = 0.50
): boolean {
  for (const other of nearbyRiders) {
    if (other.id === rider.id || other.hasFinished) continue;
    const dDist = other.distance - rider.distance;
    if (dDist < -behindClearance || dDist > aheadClearance) continue;

    const otherLane = other.lane3dM ?? 0;
    if (Math.abs(otherLane - candidateLaneM) < laneHalfWidthM) {
      return true;
    }

    const otherTarget = other.pacelineLaneTargetM ?? otherLane;
    const otherHasPrecedence =
      other.distance > rider.distance + 0.05 ||
      (Math.abs(other.distance - rider.distance) <= 0.05 && other.bib < rider.bib);
    if (
      otherHasPrecedence &&
      Math.abs(otherTarget - candidateLaneM) < laneHalfWidthM * 0.85 &&
      Math.abs(otherLane - candidateLaneM) < 1.0
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Selects the clearest open lane (in physical meters) from an ordered list of preferred candidate lanes.
 * Applies hysteresis to retain the rider's current target lane if still clear, and if all
 * candidates are crowded, returns the lane with maximum clearance from overlapping traffic.
 */
export function pickClearLaneOffset(
  rider: RiderState,
  candidateLanesM: number[],
  nearbyRiders: RiderState[],
  behindClearance: number = 2.15,
  aheadClearance: number = 2.45,
  laneHalfWidthM: number = 0.50
): number {
  if (candidateLanesM.length === 0) return 0.0;

  const currentTarget = rider.pacelineLaneTargetM;
  if (currentTarget !== undefined) {
    let matchedCurrent: number | undefined;
    for (let i = 0; i < candidateLanesM.length; i++) {
      if (Math.abs(candidateLanesM[i] - currentTarget) <= 0.12) {
        matchedCurrent = candidateLanesM[i];
        break;
      }
    }
    if (
      matchedCurrent !== undefined &&
      !isLaneOccupied(rider, matchedCurrent, nearbyRiders, behindClearance, aheadClearance, laneHalfWidthM)
    ) {
      return matchedCurrent;
    }
  }

  for (const candidate of candidateLanesM) {
    if (!isLaneOccupied(rider, candidate, nearbyRiders, behindClearance, aheadClearance, laneHalfWidthM)) {
      return candidate;
    }
  }

  // Fallback if every candidate lane has nearby traffic: pick the candidate with greatest clearance
  let bestCandidate = candidateLanesM[0];
  let bestScore = -Infinity;
  for (const candidate of candidateLanesM) {
    let minClearanceScore = Infinity;
    for (const other of nearbyRiders) {
      if (other.id === rider.id || other.hasFinished) continue;
      const dDist = Math.abs(other.distance - rider.distance);
      if (dDist > Math.max(behindClearance, aheadClearance) + 0.5) continue;
      const dLane = Math.abs((other.lane3dM ?? 0) - candidate);
      if (dLane < laneHalfWidthM) {
        const combined = dDist + dLane * 1.8;
        if (combined < minClearanceScore) minClearanceScore = combined;
      }
    }
    if (minClearanceScore > bestScore) {
      bestScore = minClearanceScore;
      bestCandidate = candidate;
    }
  }
  return bestCandidate;
}

/**
 * Checks whether a rider currently riding in a lateral passing/drop lane can slide cleanly
 * back into the central drafting corridor (0.0m) without overlapping side-by-side traffic.
 */
export function canSafelyMergeToCenter(
  rider: RiderState,
  nearbyRiders: RiderState[],
  centerHalfWidthM: number = 0.50
): boolean {
  // Already in center corridor
  if (Math.abs(rider.lane3dM ?? 0) < centerHalfWidthM) {
    return true;
  }
  for (const other of nearbyRiders) {
    if (other.id === rider.id || other.hasFinished) continue;
    if (Math.abs(other.lane3dM ?? 0) >= centerHalfWidthM) continue;
    const dDist = other.distance - rider.distance;
    // Allow slotting behind a drafting wheel cleanly once >= 1.65m behind them, or ahead >= 1.85m
    if (dDist > -1.85 && dDist < 1.65) {
      return false;
    }
  }
  return true;
}

/**
 * Picks a clear lateral lane (in meters) on the player's chosen side of the road.
 */
export function pickPlayerSideLaneOffset(
  rider: RiderState,
  groupRiders: RiderState[],
  collisionPeers: RiderState[]
): number {
  const side = getEffectivePlayerLaneSide(rider);
  if (!side) return rider.pacelineLaneTargetM ?? 0.0;
  const sideSign = side === 'left' ? -1 : 1;

  let bestTeammateLane: number | null = null;
  let bestTeammateScore = -Infinity;
  let bestDraftLane: number | null = null;
  let bestDraftDist = Infinity;

  for (let k = 0; k < groupRiders.length; k++) {
    const o = groupRiders[k];
    if (o.id === rider.id || o.hasFinished || isRiderRotatingOff(o)) continue;
    const gap = o.distance - rider.distance;
    if (gap < 1.2 || gap > 8.5) continue;
    const oLane = o.pacelineLaneTargetM ?? o.lane3dM ?? 0;
    if (oLane * sideSign < 0.50) continue;
    if (o.targetRole === 'recover' || o.isBonked || o.speed < rider.speed - 0.35) continue;

    const clampedLane = Math.max(-1.85, Math.min(1.85, oLane));
    if (o.team === rider.team) {
      const score = (gap <= 5.5 ? 100 - gap : 60 - gap) + Math.abs(clampedLane) * 3.6;
      if (score > bestTeammateScore) {
        bestTeammateScore = score;
        bestTeammateLane = clampedLane;
      }
    }
    if (gap < bestDraftDist) {
      bestDraftDist = gap;
      bestDraftLane = clampedLane;
    }
  }

  const candidates: number[] = [];
  if (bestTeammateLane !== null) candidates.push(bestTeammateLane);
  if (bestDraftLane !== null && bestDraftLane !== bestTeammateLane) candidates.push(bestDraftLane);
  candidates.push(sideSign * 1.72, sideSign * 1.38, sideSign * 1.00, sideSign * 0.62);

  return pickClearLaneOffset(rider, candidates, collisionPeers, 1.45, 1.95, 0.44);
}

const _tacticalActiveSorted: RiderState[] = [];
const _tacticalLocalPeers: RiderState[] = [];
const _tacticalCandidates: number[] = [];

export function updateTacticalLanes(
  allRiders: RiderState[],
  groups: PelotonGroup[]
): void {
  const n = allRiders.length;
  if (n === 0) return;

  const lookup = getPelotonGroupLookup(allRiders, groups);
  const groupPaceByIdx: number[] = new Array(groups.length);
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const gRiders = lookup.groupRidersByIdx[gIdx];
    groupPaceByIdx[gIdx] = getActiveGroupPaceMps(g, gRiders, g.avgSpeed || 10.0);
  }

  // Pre-filter active riders sorted by distance ascending with deterministic tie-breaking
  _tacticalActiveSorted.length = 0;
  for (let i = 0; i < n; i++) {
    const r = allRiders[i];
    if (!r.hasFinished) _tacticalActiveSorted.push(r);
  }
  _tacticalActiveSorted.sort((a, b) => {
    const dDiff = a.distance - b.distance;
    if (Math.abs(dDiff) > 0.05) return dDiff;
    if (a.bib !== b.bib) return a.bib - b.bib;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const getLocalPeersWithin6m = (rider: RiderState): RiderState[] => {
    const minD = rider.distance - 6.0;
    const maxD = rider.distance + 6.0;
    let lo = 0;
    let hi = _tacticalActiveSorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (_tacticalActiveSorted[mid].distance < minD) lo = mid + 1;
      else hi = mid;
    }
    _tacticalLocalPeers.length = 0;
    for (let k = lo; k < _tacticalActiveSorted.length; k++) {
      const cand = _tacticalActiveSorted[k];
      if (cand.distance > maxD) break;
      if (cand.id !== rider.id) _tacticalLocalPeers.push(cand);
    }
    return _tacticalLocalPeers;
  };

  for (const rider of allRiders) {
    const localPeers = getLocalPeersWithin6m(rider);
    const myGroupIdx = lookup.groupIdxByRiderId.get(rider.id) ?? -1;
    const myGroup = myGroupIdx >= 0 ? groups[myGroupIdx] : undefined;
    const myGroupRiders = myGroupIdx >= 0 ? lookup.groupRidersByIdx[myGroupIdx] : [];

    // Chaingang Mode ("through-and-off" double paceline) authoritative lateral conveyor lanes (meters)
    if (
      rider.raceMode === 'group-ride' &&
      rider.chaingangPhase &&
      typeof rider.chaingangLaneTargetM === 'number'
    ) {
      rider.pacelineLaneTargetM = rider.chaingangLaneTargetM;
      continue;
    }

    // WorldTour Sprint Train lateral synchronization (virtual lane corridors & peel-offs in meters)
    if (rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE') {
      if (rider.sprintTrainStatus === 'PEELING_OFF') {
        const peelSide =
          rider.sprintTrainPeelSide === -1 || rider.sprintTrainPeelSide === 1
            ? rider.sprintTrainPeelSide
            : (rider.sprintTrainLaneNormX ?? 0) <= 0
            ? -1
            : 1;
        rider.pacelineLaneTargetM = peelSide < 0 ? -2.50 : 2.50;
        continue;
      }
      if (
        rider.sprintTrainStatus === 'FORMING_TRAIN' &&
        (rider.sprintTrainFilterSide === -1 || rider.sprintTrainFilterSide === 1)
      ) {
        rider.pacelineLaneTargetM = rider.sprintTrainFilterSide < 0 ? -2.45 : 2.45;
        continue;
      }
      if (rider.sprintTrainStatus === 'LAUNCHING') {
        // Clear-air sprint launch: step cleanly out of the slipstream of any rider directly ahead
        const curX = rider.lane3dM ?? 0;
        const aheadBlocker = localPeers.find(
          (o) =>
            o.distance > rider.distance + 0.4 &&
            o.distance - rider.distance <= 5.0 &&
            o.sprintTrainStatus !== 'PEELING_OFF' &&
            Math.abs((o.lane3dM ?? 0) - curX) <= 0.68
        );
        if (aheadBlocker) {
          const blkX = aheadBlocker.lane3dM ?? curX;
          const stepSide = blkX <= 0 ? 1 : -1;
          rider.pacelineLaneTargetM = Math.max(-2.45, Math.min(2.45, blkX + stepSide * 1.05));
        } else {
          rider.pacelineLaneTargetM = Math.max(-2.45, Math.min(2.45, curX));
        }
        continue;
      }
      if (
        rider.sprintTrainStatus === 'FORMING_TRAIN' ||
        rider.sprintTrainStatus === 'IN_TRAIN' ||
        rider.sprintTrainStatus === 'WHEEL_SURFING'
      ) {
        const curM = rider.lane3dM ?? 0;
        const anchorRider = rider.sprintTrainAnchorId
          ? lookup.riderById.get(rider.sprintTrainAnchorId)
          : undefined;
        let targetM =
          rider.sprintTrainAnchorId === rider.id
            ? curM
            : anchorRider
            ? anchorRider.lane3dM ?? curM
            : curM;
        const slotIdx = rider.sprintTrainSlotIndex ?? 0;
        if (slotIdx > 0 && rider.followTargetId) {
          const ahead = lookup.riderById.get(rider.followTargetId);
          if (ahead && !ahead.hasFinished && ahead.sprintTrainStatus !== 'PEELING_OFF') {
            // Pure slot k-1 snake mirroring (no pull toward fixed corridor rail)
            targetM = ahead.lane3dM ?? targetM;
          }
        } else if (
          slotIdx === 0 &&
          (rider.sprintTrainStatus === 'FORMING_TRAIN' || rider.sprintTrainStatus === 'IN_TRAIN')
        ) {
          // Full-road slot-0 pilot avoidance
          targetM =
            rider.sprintTrainPhase === 'ALIGNING' && anchorRider
              ? (anchorRider.lane3dM ?? curM) * 0.55 + curM * 0.45
              : curM;
          const aheadBlocker = localPeers.find(
            (o) =>
              o.distance > rider.distance + 0.4 &&
              o.distance - rider.distance <= 5.5 &&
              o.sprintTrainStatus !== 'PEELING_OFF' &&
              (!rider.team || o.team !== rider.team || o.sprintTrainStatus === 'IDLE') &&
              (Math.abs((o.lane3dM ?? 0) - targetM) <= 0.60 ||
                Math.abs((o.lane3dM ?? 0) - curM) <= 0.60)
          );
          if (aheadBlocker) {
            const blkX = aheadBlocker.lane3dM ?? targetM;
            const spaceLeft = blkX - -2.45;
            const spaceRight = 2.45 - blkX;
            const stepSide = spaceRight >= spaceLeft ? 1 : -1;
            targetM = Math.max(-2.45, Math.min(2.45, blkX + stepSide * 1.00));
          }
        }
        rider.pacelineLaneTargetM = Math.max(-2.45, Math.min(2.45, targetM));
        continue;
      }
    }

    // Multi-Team ChaseCoalition lateral synchronization (outside filtering, paceline wheel lock & peel-offs in meters)
    if (rider.chaseStatus && rider.chaseStatus !== 'IDLE' && rider.chaseStatus !== 'SPENT') {
      if (rider.chaseStatus === 'PEELING_OFF') {
        const peelSide =
          rider.chasePeelSide === -1 || rider.chasePeelSide === 1
            ? rider.chasePeelSide
            : (rider.lane3dM ?? 0) < 0
            ? -1
            : 1;
        rider.pacelineLaneTargetM = peelSide < 0 ? -2.35 : 2.35;
        continue;
      }
      const baseChaseM = (rider.chaseLaneNormX ?? 0.0) * 2.75;
      if (rider.chaseStatus === 'FILTERING') {
        if (rider.chaseFilterSide === -1 || rider.chaseFilterSide === 1) {
          rider.pacelineLaneTargetM = rider.chaseFilterSide < 0 ? -2.45 : 2.45;
        } else {
          rider.pacelineLaneTargetM = baseChaseM;
        }
        continue;
      }
      if (
        rider.chaseStatus === 'PACELINE_PULLING' ||
        rider.chaseStatus === 'PACELINE_DRAFTING'
      ) {
        if (rider.chaseFilterSide === -1 || rider.chaseFilterSide === 1) {
          rider.pacelineLaneTargetM = rider.chaseFilterSide < 0 ? -2.40 : 2.40;
          continue;
        }
        let targetM = baseChaseM;
        const slotIdx = rider.chaseSlotIndex ?? 0;
        if (slotIdx > 0 && rider.followTargetId) {
          const ahead = lookup.riderById.get(rider.followTargetId);
          if (ahead && !ahead.hasFinished && ahead.chaseStatus !== 'PEELING_OFF') {
            targetM = (ahead.lane3dM ?? targetM) * 0.75 + targetM * 0.25;
          }
        } else if (slotIdx === 0) {
          const aheadBlocker = localPeers.find(
            (o) =>
              o.distance > rider.distance + 0.35 &&
              o.distance - rider.distance <= 4.5 &&
              !isRiderActivelyChasing(o) &&
              o.chaseStatus !== 'PEELING_OFF' &&
              o.sprintTrainStatus !== 'PEELING_OFF' &&
              !isRiderRotatingOff(o) &&
              (Math.abs((o.lane3dM ?? 0) - targetM) <= 0.55 ||
                Math.abs((o.lane3dM ?? 0) - (rider.lane3dM ?? 0)) <= 0.55)
          );
          if (aheadBlocker) {
            const blkX = aheadBlocker.lane3dM ?? targetM;
            const preferredDir = (rider.lane3dM ?? 0) <= blkX ? -1 : 1;
            const canGoPreferred =
              preferredDir < 0 ? blkX - 0.98 >= -2.45 : blkX + 0.98 <= 2.45;
            const stepSide = canGoPreferred ? preferredDir : -preferredDir;
            targetM = Math.max(-2.45, Math.min(2.45, blkX + stepSide * 0.98));
          }
        }
        rider.pacelineLaneTargetM = Math.max(-2.45, Math.min(2.45, targetM));
        continue;
      }
    }

    if (rider.targetRole === 'attack' || rider.targetRole === 'bridge' || rider.targetRole === 'follow-attack') {
      let otherLeadDist = -Infinity;

      if (myGroup) {
        let maxPacelineDist = -Infinity;
        let maxAnyOtherDist = -Infinity;
        for (let k = 0; k < myGroupRiders.length; k++) {
          const o = myGroupRiders[k];
          if (o.id === rider.id) continue;
          if (o.distance > maxAnyOtherDist) maxAnyOtherDist = o.distance;
          if (
            o.targetRole !== 'attack' &&
            o.targetRole !== 'bridge' &&
            o.targetRole !== 'follow-attack' &&
            o.distance > maxPacelineDist
          ) {
            maxPacelineDist = o.distance;
          }
        }
        otherLeadDist = maxPacelineDist !== -Infinity ? maxPacelineDist : maxAnyOtherDist;
      }

      if (otherLeadDist === -Infinity) {
        for (let k = 0; k < allRiders.length; k++) {
          const o = allRiders[k];
          if (
            o.id !== rider.id &&
            o.targetRole !== 'attack' &&
            o.targetRole !== 'bridge' &&
            o.targetRole !== 'follow-attack' &&
            o.distance <= rider.distance &&
            rider.distance - o.distance <= 35.0 &&
            o.distance > otherLeadDist
          ) {
            otherLeadDist = o.distance;
          }
        }
      }

      const gapOffFront = otherLeadDist !== -Infinity ? rider.distance - otherLeadDist : 10.0;

      if (rider.targetRole === 'bridge' || rider.targetRole === 'follow-attack') {
        const safeGroupIdx = myGroupIdx >= 0 ? myGroupIdx : 0;
        const targetGroupAhead = safeGroupIdx > 0 ? groups[safeGroupIdx - 1] : undefined;
        const targetGroupAheadRiders = safeGroupIdx > 0 ? lookup.groupRidersByIdx[safeGroupIdx - 1] : [];
        let tailAheadDist = Infinity;
        if (targetGroupAhead) {
          for (let k = 0; k < targetGroupAheadRiders.length; k++) {
            const r = targetGroupAheadRiders[k];
            if (
              !r.hasFinished &&
              r.targetRole !== 'recover' &&
              r.pacelinePhase !== 'rotating-off' &&
              r.distance < tailAheadDist
            ) {
              tailAheadDist = r.distance;
            }
          }
        }
        const gapToTargetTail = Number.isFinite(tailAheadDist) ? tailAheadDist - rider.distance : Infinity;
        const dockingOntoMultiGroup = Boolean(
          targetGroupAhead && targetGroupAhead.riderIds.length >= 2 && gapToTargetTail <= 14.0
        );
        const trailingInsideMyMultiGroup = Boolean(
          myGroup && myGroup.riderIds.length >= 2 && gapOffFront < -2.0
        );
        const closeSlowTrafficInLine = localPeers.some(
          (o) =>
            o.targetRole !== 'bridge' &&
            o.targetRole !== 'follow-attack' &&
            o.pacelinePhase !== 'rotating-off' &&
            Math.abs(o.lane3dM ?? 0) < 0.78 &&
            o.distance >= rider.distance - 0.5 &&
            o.distance - rider.distance <= 3.8 &&
            (o.speed < rider.speed - 0.25 || o.targetRole === 'recover' || o.isBonked)
        );
        if (gapOffFront >= 10.0 || dockingOntoMultiGroup || (trailingInsideMyMultiGroup && !closeSlowTrafficInLine)) {
          if (canSafelyMergeToCenter(rider, localPeers)) {
            rider.pacelineLaneTargetM = 0.0;
          }
        } else if (safeGroupIdx > 0 && !closeSlowTrafficInLine) {
          // Stay tucked in the slipstream wake while bridging across open road to the group ahead
          if (canSafelyMergeToCenter(rider, localPeers)) {
            rider.pacelineLaneTargetM = 0.0;
          }
        } else {
          rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [-1.45, -1.00, -1.75], localPeers);
        }
      } else if (gapOffFront >= 10.0) {
        // 10m clear off the front: re-center into primary draft line when clear
        if (canSafelyMergeToCenter(rider, localPeers)) {
          rider.pacelineLaneTargetM = 0.0;
        }
      } else {
        // Making their move: swing into clearest upper passing lane
        rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [-1.45, -1.00, -1.75], localPeers);
      }
    } else if (
      rider.isPlayer &&
      (rider.pacelinePhase === 'rotating-off' || (rider.playerRotateOffTimer ?? 0) > 0)
    ) {
      if (myGroupRiders.length < 2) {
        clearPlayerRotateOffState(rider, 'solo');
      } else if (getPacelineRotationState(rider) === 'REJOINING') {
        rider.pacelineLaneTargetM = 0.0;
      } else {
        // Hold wind-aware peel-off lane while player is swinging off or dropping back
        const side = rider.rotateOffSide ? rider.rotateOffSide : 1;
        const isClimbRot = (rider.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
        const wideCandidates = isClimbRot
          ? side >= 0
            ? [ROTATE_OFF_CLIMB_LANE_M, 1.05, 1.50]
            : [-ROTATE_OFF_CLIMB_LANE_M, -1.05, -1.50]
          : side >= 0
          ? [ROTATE_OFF_WIDE_LANE_M, 1.60, 1.30]
          : [-ROTATE_OFF_WIDE_LANE_M, -1.60, -1.30];
        rider.pacelineLaneTargetM = pickClearLaneOffset(rider, wideCandidates, localPeers);
      }
    } else if (rider.isPlayer && getEffectivePlayerLaneSide(rider) !== null) {
      rider.pacelineLaneTargetM = pickPlayerSideLaneOffset(rider, myGroupRiders, localPeers);
    } else if (
      rider.controlMode === 'manual' ||
      (rider.isTrainerControlled && !rider.followTargetId)
    ) {
      const isAlreadyPassing =
        (rider.lane3dM ?? 0) <= -0.78 || (rider.pacelineLaneTargetM ?? 0) <= -0.78;

      const shouldHoldPassOrStartPass = localPeers.some((other) => {
        if (isRiderRotatingOff(other)) return false;
        // Consider riders occupying the main / drafting corridor (outside the passing lanes)
        if ((other.lane3dM ?? 0) <= -0.78 || (other.lane3dM ?? 0) >= 1.00) return false;

        const gap = other.distance - rider.distance;
        const isCarryingMoreEffort =
          rider.speed > other.speed + 0.05 ||
          rider.power > other.power + 15 ||
          rider.targetPower > other.power + 20;

        if (!isCarryingMoreEffort) return false;

        // Trigger pass when closing within 2.5m ahead; keep passing until past them cleanly (-2.2m to +2.8m)
        if (!isAlreadyPassing) {
          return gap > 0 && gap <= 2.5;
        }
        return gap >= -2.2 && gap <= 2.8;
      });

      if (shouldHoldPassOrStartPass) {
        rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [-1.45, -1.00, -1.75], localPeers);
      } else if (canSafelyMergeToCenter(rider, localPeers)) {
        rider.pacelineLaneTargetM = 0.0;
      }
    } else if (!rider.followTargetId && rider.pacelinePhase !== 'rotating-off') {
      // Between 5Hz tactical decisions, keep active passing/recovery lanes unobstructed,
      // route pack followers cleanly around stalling/recovering wheels so groups don't split behind one slow rider,
      // and give closing followers a gentle half-wheel shock-absorber step.
      const groupPaceMps =
        myGroupIdx >= 0 ? groupPaceByIdx[myGroupIdx] : (rider.speed || 10.0);

      const desiredLane = rider.pacelineLaneTargetM ?? 0;
      const isSquadEscort = Boolean(!rider.isPlayer && rider.isUserTeam && rider.stageJob?.startsWith('protect-'));
      const isExposedEscortBesidePuller = Boolean(
        isSquadEscort &&
          (rider.draftBenefit ?? 0) < 0.12 &&
          myGroupRiders.some(
            (m) =>
              m.id !== rider.id &&
              m.team === rider.team &&
              !m.hasFinished &&
              !isRiderRotatingOff(m) &&
              (m.pacelinePhase === 'pulling' || m.targetRole === 'pull') &&
              m.distance >= rider.distance - 1.5 &&
              m.distance <= rider.distance + 8.0
          )
      );
      const targetProtectDom =
        rider.targetRole === 'draft'
          ? getLeaderProtectDomestiqueTarget(rider, myGroupRiders, {
              effectiveRole: 'draft',
              minAheadMeters: 0.25,
            })
          : undefined;
      let targetPullingDom = targetProtectDom;
      if (!targetPullingDom && rider.targetRole === 'draft') {
        const pullingDoms = getActiveTeamPullingDomsInGroup(rider, myGroupRiders);
        let bestDist = Infinity;
        for (let k = 0; k < pullingDoms.length; k++) {
          const m = pullingDoms[k];
          if (m.distance > rider.distance + 0.25 && m.distance < bestDist) {
            bestDist = m.distance;
            targetPullingDom = m;
          }
        }
      }

      if (rider.targetRole === 'recover' || rider.isPullOrderRecovering) {
        if (desiredLane >= 0.78 && isLaneOccupied(rider, desiredLane, localPeers, 1.8, 2.0, 0.46)) {
          rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [1.22, 1.60, 0.85], localPeers);
        }
      } else if (rider.targetRole === 'pull' && desiredLane <= -0.62) {
        if (desiredLane <= -1.42) {
          // Preserve tractor outside-wind passing corridor (-1.72m / -1.85m / -1.55m) clear of -0.98m peloton rail
          if (isLaneOccupied(rider, desiredLane, localPeers, 1.8, 2.2, 0.46)) {
            rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [...TRACTOR_OUTSIDE_WIND_LANES], localPeers, 1.5, 2.2, 0.46);
          }
        } else if (isLaneOccupied(rider, desiredLane, localPeers, 1.8, 2.2, 0.46)) {
          rider.pacelineLaneTargetM = pickClearLaneOffset(rider, [-0.85, -1.38, -1.82], localPeers);
        }
      } else if (targetPullingDom) {
        // Leader in Sit-In/Draft with an active pulling domestique ahead: steer smoothly onto their wheel
        // or slide through an open pack lane if rival traffic blocks the corridor between them.
        const domGap = targetPullingDom.distance - rider.distance;
        const domLane = targetPullingDom.pacelineLaneTargetM ?? targetPullingDom.lane3dM ?? 0.0;
        if (domGap > 3.4) {
          const blockedInLane = localPeers.some(
            (o) =>
              o.id !== targetPullingDom.id &&
              !isRiderRotatingOff(o) &&
              o.distance > rider.distance + 0.2 &&
              o.distance < targetPullingDom.distance - 0.35 &&
              Math.abs((o.lane3dM ?? 0) - (rider.lane3dM ?? 0)) < 0.62
          );
          if (blockedInLane) {
            rider.pacelineLaneTargetM = pickClearLaneOffset(
              rider,
              [-0.80, 0.80, -1.28, 1.28],
              localPeers,
              1.45,
              1.9,
              0.44
            );
          } else {
            rider.pacelineLaneTargetM = pickClearLaneOffset(
              rider,
              [domLane, 0.0, -0.62, 0.62],
              localPeers,
              1.45,
              1.85,
              0.42
            );
          }
        } else if (domGap <= 2.15 && Math.abs((rider.lane3dM ?? 0) - domLane) < 0.46 && rider.speed > targetPullingDom.speed + 0.12) {
          const sideBias = (rider.lane3dM ?? 0) <= domLane ? -1 : 1;
          rider.pacelineLaneTargetM = pickClearLaneOffset(
            rider,
            [Math.max(-0.90, Math.min(0.90, domLane + sideBias * 0.56)), domLane],
            localPeers,
            1.4,
            1.75,
            0.42
          );
        } else {
          rider.pacelineLaneTargetM = pickClearLaneOffset(
            rider,
            [domLane, 0.0, domLane >= 0 ? -0.54 : 0.54],
            localPeers,
            1.4,
            1.75,
            0.42
          );
        }
      } else if ((!isSquadEscort || isExposedEscortBesidePuller) && rider.pacelinePhase !== 'pulling' && desiredLane > -1.38 && desiredLane < 1.38) {
        const isGroupRidePeloton = myGroupRiders.some((m) => m.raceMode === 'group-ride');
        const isFrontTrainPacer = Boolean(
          myGroupIdx >= 0 &&
            lookup.isTeamPelotonByIdx[myGroupIdx] &&
            rider.targetRole === 'pull'
        );
        const usePelotonFormation =
          !rider.isPlayer &&
          !isGroupRidePeloton &&
          !isFrontTrainPacer &&
          myGroupRiders.length >= 6;
        const preferredFormationLane = usePelotonFormation
          ? getPelotonFormationLaneOffset(rider, myGroupRiders)
          : 0.0;
        const formationRails =
          myGroupRiders.length >= 12 ? PELOTON_THREE_ABREAST_LANES : PELOTON_TWO_ABREAST_LANES;

        let closingAhead: RiderState | undefined;
        let closingAheadDist = Infinity;
        const myLane3d = rider.lane3dM ?? 0;
        for (let k = 0; k < localPeers.length; k++) {
          const o = localPeers[k];
          if (isRiderRotatingOff(o)) continue;
          const d = o.distance - rider.distance;
          if (d <= 0.25 || d > 4.60) continue;
          if (Math.abs((o.lane3dM ?? 0) - myLane3d) >= 0.50) continue;
          if (o.distance < closingAheadDist) {
            closingAheadDist = o.distance;
            closingAhead = o;
          }
        }

        if (closingAhead) {
          const closingGap = closingAhead.distance - rider.distance;
          const isSlowObstacleAhead =
            closingAhead.targetRole === 'recover' ||
            !!closingAhead.isPullOrderRecovering ||
            !!closingAhead.isBonked ||
            (closingAhead.speed < groupPaceMps - 0.30 && rider.speed - closingAhead.speed > 0.25);

          if (isSlowObstacleAhead) {
            // Smoothly steer around a noticeably slower/recovering rider into open pack draft rather than braking behind them
            const aheadLane = closingAhead.lane3dM ?? 0;
            const sideBias = myLane3d <= aheadLane ? -1 : 1;
            _tacticalCandidates.length = 0;
            if (usePelotonFormation) {
              for (let k = 0; k < formationRails.length; k++) {
                const l = formationRails[k];
                if (Math.abs(l - aheadLane) >= 0.54) {
                  const c = Math.max(-1.38, Math.min(1.38, Math.round(l * 100) / 100));
                  if (Math.abs(c - aheadLane) >= 0.54) _tacticalCandidates.push(c);
                }
              }
              const c1 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane + sideBias * 0.98) * 100) / 100));
              if (Math.abs(c1 - aheadLane) >= 0.54) _tacticalCandidates.push(c1);
              const c2 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane - sideBias * 0.98) * 100) / 100));
              if (Math.abs(c2 - aheadLane) >= 0.54) _tacticalCandidates.push(c2);
            } else {
              const r0 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane + sideBias * 0.88) * 100) / 100));
              if (Math.abs(r0 - aheadLane) >= 0.58) _tacticalCandidates.push(r0);
              const r1 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane - sideBias * 0.88) * 100) / 100));
              if (Math.abs(r1 - aheadLane) >= 0.58) _tacticalCandidates.push(r1);
              const r2 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane + sideBias * 1.24) * 100) / 100));
              if (Math.abs(r2 - aheadLane) >= 0.58) _tacticalCandidates.push(r2);
              const r3 = Math.max(-1.38, Math.min(1.38, Math.round((aheadLane - sideBias * 1.24) * 100) / 100));
              if (Math.abs(r3 - aheadLane) >= 0.58) _tacticalCandidates.push(r3);
            }
            if (_tacticalCandidates.length > 0) {
              rider.pacelineLaneTargetM = pickClearLaneOffset(
                rider,
                _tacticalCandidates,
                localPeers,
                1.5,
                2.1,
                0.46
              );
            }
          } else {
            const isCompressing =
              closingGap <= 2.30 || (rider.speed - closingAhead.speed > 0.12 && closingGap <= 3.15);
            if (isCompressing) {
              const aheadLane = closingAhead.lane3dM ?? 0;
              _tacticalCandidates.length = 0;
              if (usePelotonFormation) {
                for (let k = 0; k < formationRails.length; k++) {
                  const l = formationRails[k];
                  if (Math.abs(l - aheadLane) >= 0.54) _tacticalCandidates.push(l);
                }
                for (let k = 1; k < _tacticalCandidates.length; k++) {
                  const key = _tacticalCandidates[k];
                  const keyDist = Math.abs(key - myLane3d);
                  let j = k - 1;
                  while (j >= 0 && Math.abs(_tacticalCandidates[j] - myLane3d) > keyDist) {
                    _tacticalCandidates[j + 1] = _tacticalCandidates[j];
                    j--;
                  }
                  _tacticalCandidates[j + 1] = key;
                }
                if (_tacticalCandidates.length > 0) {
                  rider.pacelineLaneTargetM = pickClearLaneOffset(
                    rider,
                    _tacticalCandidates,
                    localPeers,
                    1.5,
                    2.0,
                    0.44
                  );
                }
              } else {
                const sideBias = myLane3d <= aheadLane ? -1 : 1;
                const c0 = Math.max(-0.90, Math.min(0.90, Math.round((aheadLane + sideBias * 0.58) * 100) / 100));
                if (Math.abs(c0 - aheadLane) >= 0.45) _tacticalCandidates.push(c0);
                const c1 = Math.max(-0.90, Math.min(0.90, Math.round((aheadLane - sideBias * 0.58) * 100) / 100));
                if (Math.abs(c1 - aheadLane) >= 0.45) _tacticalCandidates.push(c1);
                const c2 = Math.max(-0.90, Math.min(0.90, Math.round((aheadLane + sideBias * 0.76) * 100) / 100));
                if (Math.abs(c2 - aheadLane) >= 0.45) _tacticalCandidates.push(c2);
                const c3 = Math.max(-0.90, Math.min(0.90, Math.round((aheadLane - sideBias * 0.76) * 100) / 100));
                if (Math.abs(c3 - aheadLane) >= 0.45) _tacticalCandidates.push(c3);
                if (_tacticalCandidates.length > 0) {
                  rider.pacelineLaneTargetM = pickClearLaneOffset(
                    rider,
                    _tacticalCandidates,
                    localPeers,
                    1.45,
                    1.85,
                    0.42
                  );
                }
              }
            }
          }
        } else {
          const preferredTeammateWheel =
            !rider.isPlayer && !isGroupRidePeloton && rider.targetRole === 'draft'
              ? findPreferredTeammateWheelAhead(rider, myGroupRiders, localPeers, groupPaceMps)
              : null;

          if (preferredTeammateWheel) {
            const tmLane = Math.max(
              -1.25,
              Math.min(
                1.25,
                preferredTeammateWheel.pacelineLaneTargetM ?? preferredTeammateWheel.lane3dM ?? 0
              )
            );
            rider.pacelineLaneTargetM = tmLane;
          } else if (usePelotonFormation) {
            // Peloton body rider: glide smoothly into preferred 2- or 3-abreast formation rail when open
            const prefBlocked = isLaneOccupied(rider, preferredFormationLane, localPeers, 1.5, 2.1, 0.46);
            if (!prefBlocked) {
              rider.pacelineLaneTargetM = preferredFormationLane;
            } else if (isLaneOccupied(rider, desiredLane, localPeers, 1.4, 1.9, 0.44)) {
              _tacticalCandidates.length = 0;
              _tacticalCandidates.push(preferredFormationLane);
              for (let k = 0; k < formationRails.length; k++) {
                const l = formationRails[k];
                if (l !== preferredFormationLane) _tacticalCandidates.push(l);
              }
              rider.pacelineLaneTargetM = pickClearLaneOffset(rider, _tacticalCandidates, localPeers, 1.5, 2.0, 0.44);
            }
          } else {
            // Small groups / front-train / player: hold half-wheel cushion gently until clear, then return to 0.0m
            const centerBlocked = !canSafelyMergeToCenter(rider, localPeers, 0.48);
            const holdingHalfWheel =
              Math.abs(desiredLane) >= 0.40 &&
              localPeers.some(
                (o) =>
                  !isRiderRotatingOff(o) &&
                  o.distance > rider.distance &&
                  o.distance - rider.distance <= 2.65 &&
                  Math.abs(o.lane3dM ?? 0) < 0.48
              );
            if (desiredLane === 0 && Math.abs(rider.lane3dM ?? 0) >= 0.50 && centerBlocked) {
              rider.pacelineLaneTargetM = (rider.lane3dM ?? 0) < 0 ? -0.62 : 0.62;
            } else if (desiredLane !== 0 && !centerBlocked && !holdingHalfWheel) {
              rider.pacelineLaneTargetM = 0.0;
            }
          }
        }
      }
    }
  }
}

/**
 * Smooth peloton compression & overlap resolution (zero position teleports).
 * Enforces firm same-rail spacing across all 2-3 abreast peloton lanes while steering
 * compressed riders into adjacent open formation rails without triggering domino brake waves.
 *
 * Bypassed for:
 * - Active front pullers (pacelinePhase === 'pulling')
 * - Attackers and chasers (targetRole === 'attack' | 'bridge' | 'follow-attack')
 * - Riders actively steering through outer passing (<= -1.20m) or outer drop-back (>= 1.20m) channels
 */
export function applyPacelineCollisionAutoBrake(
  riders: RiderState[],
  dtSeconds: number = 1 / 60
): void {
  const dt = Math.max(1 / 120, Math.min(0.25, dtSeconds));
  // Sort riders by distance descending (lead rider first)
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  // Minimum center distance: 1.75m bike length + 0.42m firm tire clearance = 2.17m
  const MIN_CENTER_DISTANCE = BIKE_LENGTH + 0.42;

  for (let i = 0; i < sorted.length; i++) {
    const rider = sorted[i];
    if (rider.hasFinished) continue;

    const targetLane = rider.pacelineLaneTargetM ?? 0;
    const isSteeringInOuterPassOrDropLane = targetLane <= -1.20 || targetLane >= 1.20;
    const activePlayerSide = rider.isPlayer ? getEffectivePlayerLaneSide(rider) : null;
    const isPlayerClearingToSide =
      activePlayerSide !== null &&
      Math.abs(targetLane - (rider.lane3dM ?? 0)) >= 0.26;

    // Active ChaseCoalition front pullers, outside-filtering movers, and peeling chasers
    // hold higher priority than passive peloton traffic and are never auto-braked by passive pack riders.
    if (
      rider.pacelinePhase === 'pulling' ||
      rider.chaingangPhase === 'CROSSING_TOP' ||
      rider.chaingangPhase === 'CROSSING_BOTTOM' ||
      rider.chaseStatus === 'PACELINE_PULLING' ||
      rider.chaseStatus === 'FILTERING' ||
      rider.chaseStatus === 'PEELING_OFF' ||
      isRiderRotatingOff(rider) ||
      rider.targetRole === 'attack' ||
      rider.targetRole === 'bridge' ||
      rider.targetRole === 'follow-attack' ||
      rider.targetRole === 'recover' ||
      isSteeringInOuterPassOrDropLane ||
      isPlayerClearingToSide
    ) {
      continue;
    }

    const isPassivePelotonRider =
      !isRiderActivelyChasing(rider) &&
      (!rider.sprintTrainStatus || rider.sprintTrainStatus === 'IDLE');

    // Lateral collision priority for active ChaseCoalition paceline:
    // If a passive peloton rider overlaps near an active chase paceline or filtering chaser,
    // gently deflect the passive rider laterally out of the chase paceline corridor so pack jostling never breaks rotation.
    if (isPassivePelotonRider) {
      const startScan = Math.max(0, i - 8);
      const endScan = Math.min(sorted.length, i + 8);
      for (let k = startScan; k < endScan; k++) {
        if (k === i) continue;
        const peer = sorted[k];
        if (peer.hasFinished || !isRiderActivelyChasing(peer)) continue;
        const dLong = Math.abs(peer.distance - rider.distance);
        if (dLong >= MIN_CENTER_DISTANCE * 1.05) continue;
        const peerLane = peer.lane3dM ?? (peer.chaseLaneNormX ?? 0) * 2.75;
        const curLane = rider.lane3dM ?? 0;
        const dLat = curLane - peerLane;
        if (Math.abs(dLat) < 0.68) {
          const pushDir =
            Math.abs(dLat) > 0.04
              ? dLat >= 0
                ? 1
                : -1
              : peerLane >= 0
              ? -1
              : 1;
          const deflectGoal = Math.max(-1.50, Math.min(1.50, peerLane + pushDir * 0.80));
          const maxDeflectStep = 1.25 * dt;
          const step = Math.max(
            -maxDeflectStep,
            Math.min(maxDeflectStep, deflectGoal - curLane)
          );
          rider.lane3dM = curLane + step;
          break;
        }
      }
    }

    if (i === 0) continue;

    // Find closest rider ahead in the same longitudinal rail (|lane3dM diff| < 0.48m)
    let closestLeader: RiderState | null = null;
    let minGap = Infinity;
    const isChasePacelineFollower = rider.chaseStatus === 'PACELINE_DRAFTING';

    for (let j = 0; j < i; j++) {
      const ahead = sorted[j];
      if (
        ahead.hasFinished ||
        isRiderRotatingOff(ahead) ||
        ahead.chaseStatus === 'PEELING_OFF' ||
        ahead.chaingangPhase === 'CROSSING_TOP' ||
        ahead.chaingangPhase === 'CROSSING_BOTTOM'
      ) {
        continue;
      }
      // Active chase paceline drafters only respect spacing against ahead chase paceline members,
      // never braking or cutting watts for a passive peloton rider.
      if (isChasePacelineFollower && !isRiderInActiveChasePaceline(ahead)) {
        continue;
      }
      const gap = ahead.distance - rider.distance;
      if (gap > 0 && gap < minGap) {
        const laneDiff = Math.abs((rider.lane3dM ?? 0) - (ahead.lane3dM ?? 0));
        if (laneDiff < 0.48) {
          minGap = gap;
          closestLeader = ahead;
        }
      }
    }

    if (closestLeader && minGap < MIN_CENTER_DISTANCE) {
      const overlap = MIN_CENTER_DISTANCE - minGap;
      const hasReserve = !rider.isBonked && (rider.wPrimeBal ?? 15000) > 500;
      const isDeepOverlap = minGap < MIN_CENTER_DISTANCE * 0.88;
      const trainerOvertaking =
        isManuallyPacedPlayer(rider) &&
        !rider.followTargetId &&
        rider.power > closestLeader.power * 1.06;
      const leaderIsDroppingObstacle =
        trainerOvertaking ||
        (!rider.followTargetId &&
          (closestLeader.targetRole === 'recover' ||
            !!closestLeader.isPullOrderRecovering ||
            !!closestLeader.isBonked));

      // Pro wheel discipline: cruising followers ease speed longitudinally to hold the wheel ahead.
      // Only step laterally inside the physics spacing pass when actively passing a dropping/bonked obstacle
      // or surging past in manual trainer mode — and cap lateral velocity to smooth pro rates.
      if (!rider.followTargetId && (leaderIsDroppingObstacle || trainerOvertaking)) {
        const nearby = sorted.slice(Math.max(0, i - 6), Math.min(sorted.length, i + 6));
        const leaderLane = closestLeader.lane3dM ?? 0;
        const stepSize = leaderIsDroppingObstacle ? 0.92 : 0.80;
        const leftOption = Math.max(-1.15, leaderLane - stepSize);
        const rightOption = Math.min(1.15, leaderLane + stepSize);
        const leftClear = Math.abs(leftOption - leaderLane) >= 0.48 && !isLaneOccupied(rider, leftOption, nearby, 1.5, 1.95, 0.44);
        const rightClear = Math.abs(rightOption - leaderLane) >= 0.48 && !isLaneOccupied(rider, rightOption, nearby, 1.5, 1.95, 0.44);

        let slideGoal = rider.lane3dM ?? 0;
        if (leftClear && rightClear) {
          slideGoal = (rider.lane3dM ?? 0) <= leaderLane ? leftOption : rightOption;
        } else if (leftClear) {
          slideGoal = leftOption;
        } else if (rightClear) {
          slideGoal = rightOption;
        } else {
          const wideLeft = Math.max(-1.42, leaderLane - 0.68);
          const wideRight = Math.min(1.42, leaderLane + 0.68);
          slideGoal = (rider.lane3dM ?? 0) <= leaderLane ? wideLeft : wideRight;
        }

        const maxLateralStep = (trainerOvertaking ? 1.35 : 1.15) * dt;
        const deltaLane = Math.max(-maxLateralStep, Math.min(maxLateralStep, slideGoal - (rider.lane3dM ?? 0)));
        rider.lane3dM = (rider.lane3dM ?? 0) + deltaLane;
      }

      // Smooth speed gap adjustment (never snap/teleport rider.distance backward).
      // Keep longitudinal spacing firm without harsh power cuts that stall the trailing pack.
      if ((!leaderIsDroppingObstacle || isDeepOverlap) && !trainerOvertaking) {
        const easeOutMps = hasReserve
          ? overlap > 0.30
            ? Math.min(0.28, (overlap - 0.30) * 0.45)
            : 0
          : Math.min(0.75, overlap * 0.65);
        const targetMatchSpeed = Math.max(0, closestLeader.speed - easeOutMps);

        if (rider.speed > targetMatchSpeed) {
          const decelBlend = isDeepOverlap
            ? Math.min(1.0, Math.max(0.18, dt * 14.0))
            : leaderIsDroppingObstacle
            ? Math.min(1.0, Math.max(0.05, dt * 3.0))
            : Math.min(1.0, Math.max(0.10, dt * 6.5));
          rider.speed += (targetMatchSpeed - rider.speed) * decelBlend;
          if (Math.abs(rider.speed - targetMatchSpeed) < 0.02) {
            rider.speed = targetMatchSpeed;
          }
        }

        if (
          !leaderIsDroppingObstacle &&
          !rider.isTrainerControlled &&
          rider.controlMode === 'tactical' &&
          rider.power > closestLeader.power
        ) {
          const powerBlend = isDeepOverlap
            ? Math.min(1.0, Math.max(0.12, dt * 7.5))
            : Math.min(1.0, Math.max(0.06, dt * 3.5));
          rider.power += (closestLeader.power - rider.power) * powerBlend;
        }
      }
    }
  }
}

/**
 * Triggers chase motivation and harmony boost in the remaining group when a rider attacks.
 * - Remaining group gets an instant +25 harmony boost (capped at 100).
 * - Group gains 10 seconds of drain protection immunity.
 * - Fit sitting-in riders have a 65% chance to switch to 'pull' (Rotate & Pull) to help chase.
 * - Clears angry badges on cooperating chase riders.
 */
export function triggerChaseMotivation(
  attackerId: string,
  groups: PelotonGroup[],
  allRiders: RiderState[],
  conversionProbability: number = 0.65
): { boostedGroupId?: string; convertedRiderIds: string[] } {
  // Find group containing the attacker (or closest group right behind the attacker)
  let group = groups.find((g) => g.riderIds.includes(attackerId));
  const convertedRiderIds: string[] = [];

  // If the attacker already separated into their own group, find the group immediately behind
  if (!group || group.riderIds.length === 1) {
    const attacker = allRiders.find((r) => r.id === attackerId);
    if (attacker) {
      const behindGroups = groups.filter((g) => g.leadDistance < attacker.distance && g.riderIds.length >= 2);
      if (behindGroups.length > 0) {
        group = behindGroups.sort((a, b) => b.leadDistance - a.leadDistance)[0];
      }
    }
  }

  if (!group || group.riderIds.length < 2) {
    return { convertedRiderIds };
  }

  // Instant +25 point harmony boost capped at 100
  group.harmony = Math.min(100, (group.harmony ?? 100) + 25);
  // Temporary 10-second drain protection
  group.drainProtectionTimer = 10.0;

  // Find remaining riders in this group (excluding the attacker)
  const chaseRiders = allRiders.filter((r) => group!.riderIds.includes(r.id) && r.id !== attackerId);
  const speeches = ['Close that gap!', 'Working together!', "Let's chase!", 'Shut it down!'];

  for (const r of chaseRiders) {
    // Synchronize rider harmony to the boosted group harmony
    r.harmony = group.harmony;

    // Clear angry emojis on chase group members
    if (r.statusEmoji === '😠' || r.statusEmoji === '😤') {
      r.statusEmoji = null;
      r.statusEmojiTimer = 0;
    }

    // Fit sitting-in riders (targetRole === 'draft' or 'recover') have high chance (65%) to switch to pull
    const isSittingIn = r.targetRole === 'draft' || r.targetRole === 'recover';
    const isFit = !r.isBonked && (r.wPrimeBal / (r.wPrimeMax || 20000)) > 0.30;

    if (isSittingIn && isFit) {
      if (Math.random() < conversionProbability) {
        r.targetRole = 'pull';
        const claimedSpeech = pickAndClaimRaceComment(allRiders, speeches);
        if (claimedSpeech) {
          r.recentSpeech = claimedSpeech;
          r.recentSpeechTimer = 2.5;
        }
        r.statusEmoji = '🚴';
        r.statusEmojiTimer = 2.5;
        convertedRiderIds.push(r.id);
      }
    }
  }

  return { boostedGroupId: group.id, convertedRiderIds };
}

export interface YellToPullResult {
  eligibleCount: number;
  convertedRiderIds: string[];
  convertedRiderNames: string[];
  message: string;
}

/**
 * Player yells at sit-in AI riders in the same group to rotate and take pulls.
 * Persuasion odds scale with group harmony and each rider's remaining W' reserves.
 * Converted riders switch to 'pull' with a 45s role lock so they hold the rotation.
 */
export function triggerYellToPull(
  callerId: string,
  groups: PelotonGroup[],
  allRiders: RiderState[],
  randomFn: () => number = Math.random
): YellToPullResult {
  const caller = allRiders.find((r) => r.id === callerId);
  const group = groups.find((g) => g.riderIds.includes(callerId));

  if (!caller || !group || group.riderIds.length < 2) {
    return {
      eligibleCount: 0,
      convertedRiderIds: [],
      convertedRiderNames: [],
      message: 'No riders nearby to yell at!',
    };
  }

  if (tryClaimRaceComment(allRiders, 'Work with me!')) {
    caller.recentSpeech = 'Work with me!';
    caller.recentSpeechTimer = 2.8;
  }
  caller.statusEmoji = '📣';
  caller.statusEmojiTimer = 2.8;

  const isTeamMode = caller.raceMode === 'team';
  const eligible = allRiders.filter((r) => {
    if (!group.riderIds.includes(r.id) || r.id === callerId || r.isPlayer) return false;
    if (r.isBonked || r.hasFinished) return false;
    if (r.targetRole !== 'draft' && r.targetRole !== 'recover') return false;
    // In Team Race, teammates already follow Team Orders directly
    if (isTeamMode && caller.team && r.team === caller.team) return false;
    return true;
  });

  if (eligible.length === 0) {
    return {
      eligibleCount: 0,
      convertedRiderIds: [],
      convertedRiderNames: [],
      message: 'Everyone eligible in your group is already riding!',
    };
  }

  const convertedRiderIds: string[] = [];
  const convertedRiderNames: string[] = [];
  const acceptSpeeches = ["Alright, I'll pull!", 'Rolling through!', 'Fair point, on front!', 'Let us work!'];
  const refuseSpeeches = ['Save your breath!', 'Not pulling today!', 'My legs are cooked!'];

  const groupHarmony = group.harmony ?? 100;
  let refusedSpoke = false;

  for (const r of eligible) {
    const wRatio = r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
    const harmonyAdj = (groupHarmony - 50) * 0.003; // -0.15 to +0.15
    const wPrimeAdj = wRatio < 0.30 ? -0.25 : wRatio > 0.70 ? 0.10 : 0;
    const prob = Math.max(0.15, Math.min(0.65, 0.38 + harmonyAdj + wPrimeAdj));

    if (randomFn() < prob) {
      r.targetRole = 'pull';
      r.roleCooldown = 45.0; // Stay in rotation for at least 45s
      if (wRatio > 0.22) {
        r.isRecoveringWPrime = false;
      }
      const acceptText = pickAndClaimRaceComment(allRiders, acceptSpeeches, randomFn);
      if (acceptText) {
        r.recentSpeech = acceptText;
        r.recentSpeechTimer = 2.8;
      }
      r.statusEmoji = '🚴';
      r.statusEmojiTimer = 2.8;
      convertedRiderIds.push(r.id);
      convertedRiderNames.push(r.name);
    } else if (!refusedSpoke && randomFn() < 0.5) {
      refusedSpoke = true;
      const refuseText = pickAndClaimRaceComment(allRiders, refuseSpeeches, randomFn);
      if (refuseText) {
        r.recentSpeech = refuseText;
        r.recentSpeechTimer = 2.4;
      }
      r.statusEmoji = '🙅';
      r.statusEmojiTimer = 2.4;
    }
  }

  if (convertedRiderIds.length > 0) {
    group.harmony = Math.min(100, groupHarmony + 10);
  }

  const message =
    convertedRiderIds.length > 0
      ? `📣 You yelled at the pack — ${convertedRiderIds.length} rider${convertedRiderIds.length > 1 ? 's' : ''} (${convertedRiderNames.slice(0, 3).map((n) => n.split(' ').slice(-1)[0]).join(', ')}${convertedRiderNames.length > 3 ? '…' : ''}) agree to rotate and pull!`
      : '📣 You yelled at the pack to pull, but the sit-in riders shook their heads!';

  return {
    eligibleCount: eligible.length,
    convertedRiderIds,
    convertedRiderNames,
    message,
  };
}



