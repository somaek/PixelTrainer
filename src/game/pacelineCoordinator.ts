/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  GroupPacelineState,
  PacelineRotationMode,
  PelotonGroup,
  RiderPacelineState,
  RiderState,
  TeamOrder,
} from './types.ts';
import { BIKE_LENGTH } from './physics.ts';

// ============================================================================
// Still-Air Paceline Coordinator Constants
// ============================================================================

/** Canonical cyclist shoulder-to-shoulder width in meters. */
export const RIDER_WIDTH_M = 0.78;

/** Straight still-air working lane offset from road centerline (meters). */
export const WORKING_LANE_M = 0.0;

/** Drop-back recovery lane separation in SINGLE_PACELINE (~1.5 rider widths). */
export const SINGLE_PACELINE_LANE_GAP_M = RIDER_WIDTH_M * 1.5; // 1.17 m

/** Drop-back recovery lane separation in THROUGH_AND_OFF (~1.2 rider widths). */
export const THROUGH_AND_OFF_LANE_GAP_M = RIDER_WIDTH_M * 1.2; // 0.936 m

/** Climb gradient threshold where drop-back speed stays higher to protect momentum. */
export const COORDINATOR_CLIMB_GRADIENT = 0.035;

/** Front-wheel clearance past old leader to trigger next rotation in THROUGH_AND_OFF (~0.5 bike length). */
export const THROUGH_AND_OFF_CLEAR_DIST_M = BIKE_LENGTH * 0.5; // 0.875 m

/** Minimum and maximum pull durations in THROUGH_AND_OFF (seconds). */
export const THROUGH_AND_OFF_MIN_PULL_SEC = 1.6;
export const THROUGH_AND_OFF_MAX_PULL_SEC = 4.0;

/** Single-paceline pull duration bounds (seconds). */
export const SINGLE_PACELINE_MIN_PULL_SEC = 10.0;
export const SINGLE_PACELINE_MAX_PULL_SEC = 25.0;

/** Drop-back speed multipliers relative to groupTargetSpeedMps. */
export const SINGLE_PACELINE_DROP_SPEED_RATIO = 0.90; // 88–92%
export const THROUGH_AND_OFF_DROP_SPEED_RATIO = 0.96; // 95–97%
export const CLIMB_DROP_SPEED_RATIO = 0.925;

/** Extra merge gap opened by sitInQueue[0] when a worker is REJOINING (~1.5 bike lengths). */
export const SIT_IN_MERGE_GAP_M = BIKE_LENGTH * 1.5; // 2.625 m

/** Consecutive seconds direct wheel ahead must be cracking before DRAFTING relief bypasses them. */
export const CRACKED_AHEAD_RELIEF_SEC = 2.5;

/** Harmony thresholds with hysteresis for THROUGH_AND_OFF mode. */
export const HARMONY_THROUGH_AND_OFF_ENTER = 72;
export const HARMONY_THROUGH_AND_OFF_EXIT = 60;

/** Urgency thresholds with hysteresis for THROUGH_AND_OFF mode. */
export const URGENCY_THROUGH_AND_OFF_ENTER = 0.55;
export const URGENCY_THROUGH_AND_OFF_EXIT = 0.40;

/** Harmony threshold below which pull-through hesitation and frustration appear. */
export const HARMONY_HESITATION_THRESHOLD = 65;

/** Forgiving human player longitudinal and lateral tolerances. */
export const PLAYER_DRAFT_TAIL_TOLERANCE_M = 3.4;
export const PLAYER_FRONT_PROMOTE_TOLERANCE_M = 0.85;
export const PLAYER_FRONT_LATERAL_EXIT_M = 1.05;
export const PLAYER_FRONT_EASE_HANDOFF_SEC = 1.4;

/** Maximum working positions a rotating rider drops back in very large packs (prevents losing 20 spots). */
export const MAX_LARGE_PACK_ROTATE_DEPTH = 5;
export const MAX_CLIMB_ROTATE_DEPTH = 1;

/** Emergency stuck-drop failsafe duration (seconds). */
export const EMERGENCY_DROP_TIMEOUT_SEC = 18.0;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function getRiderLateralM(rider: RiderState): number {
  return typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0;
}

export function isCoordinatorDroppingState(state: RiderPacelineState | undefined): boolean {
  return (
    state === 'SWINGING_OFF' ||
    state === 'DRIFTING_BACK' ||
    state === 'REJOINING'
  );
}

export function isCoordinatorChasing(rider: RiderState): boolean {
  return Boolean(
    rider.targetRole === 'bridge' ||
      rider.targetRole === 'follow-attack' ||
      (rider.chaseCommitTimer ?? 0) > 0 ||
      (rider.chaseStatus &&
        rider.chaseStatus !== 'IDLE' &&
        rider.chaseStatus !== 'PEELING_OFF')
  );
}

export function getDetachedPacelineState(rider: RiderState): RiderPacelineState {
  if (isCoordinatorChasing(rider)) return 'CHASING';
  if (rider.isMovingUp && rider.targetRole !== 'attack') return 'MOVING_UP';
  return 'ATTACKING';
}

export function isCoordinatorAttackingOrDetached(rider: RiderState): boolean {
  return Boolean(
    rider.targetRole === 'attack' ||
      isCoordinatorChasing(rider) ||
      rider.isMovingUp ||
      (rider.attackCommitTimer ?? 0) > 0 ||
      (rider.sprintElapsedSeconds ?? 0) > 0 ||
      rider.contestingBannerId
  );
}

/**
 * Syncs `pacelinePhase`, `pacelineLaneTargetM`, `rotateOffStage`, and `rotateOffTargetRiderId`
 * from the authoritative Still-Air Paceline Coordinator state so HUD components and target meters
 * stay 100% consistent.
 */
export function syncLegacyPacelineFields(
  rider: RiderState,
  state: RiderPacelineState,
  laneTargetM: number,
  dropSide: -1 | 1,
  targetWheelId: string | null
): void {
  rider.pacelineState = state;
  rider.pacelineLaneTargetM = laneTargetM;

  switch (state) {
    case 'PULLING':
    case 'MOVING_UP':
      rider.pacelinePhase = 'pulling';
      rider.rotateOffStage = null;
      rider.rotateOffTargetRiderId = null;
      rider.rotatingTimer = 0;
      rider.playerRotateOffTimer = 0;
      break;
    case 'CHASING':
      rider.pacelinePhase =
        rider.chaseStatus === 'PACELINE_DRAFTING' || rider.targetRole === 'follow-attack'
          ? 'following'
          : 'pulling';
      rider.rotateOffStage = null;
      rider.rotateOffTargetRiderId = null;
      rider.rotatingTimer = 0;
      rider.playerRotateOffTimer = 0;
      break;
    case 'SWINGING_OFF':
      rider.pacelinePhase = 'rotating-off';
      rider.rotateOffStage = 'swing-out';
      rider.rotateOffSide = dropSide;
      rider.rotateOffTargetRiderId = targetWheelId;
      break;
    case 'DRIFTING_BACK':
      rider.pacelinePhase = 'rotating-off';
      rider.rotateOffStage = 'braking';
      rider.rotateOffSide = dropSide;
      rider.rotateOffTargetRiderId = targetWheelId;
      break;
    case 'REJOINING':
      rider.pacelinePhase = 'rotating-off';
      rider.rotateOffStage = 'tucking';
      rider.rotateOffSide = dropSide;
      rider.rotateOffTargetRiderId = targetWheelId;
      break;
    case 'DRAFTING':
    case 'SITTING_IN':
      rider.pacelinePhase = 'following';
      rider.rotateOffStage = null;
      rider.rotateOffTargetRiderId = null;
      rider.rotatingTimer = 0;
      rider.playerRotateOffTimer = 0;
      break;
    case 'ATTACKING':
    case 'SOLO':
    default:
      rider.pacelinePhase = 'solo';
      rider.rotateOffStage = null;
      rider.rotateOffTargetRiderId = null;
      rider.rotatingTimer = 0;
      rider.playerRotateOffTimer = 0;
      break;
  }
}

export interface StillAirPacelineContext {
  group: PelotonGroup;
  groupIndex: number;
  allGroups: PelotonGroup[];
  groupRiders: RiderState[];
  allRiders: RiderState[];
  dtSeconds: number;
  isGroupRide: boolean;
  isLargeTeamPeloton: boolean;
  isNeutralized: boolean;
  playerTeamOrder?: TeamOrder;
  groupRidePullDurationSec: number;
  raceUrgency: number; // 0..1 (chase urgency, defending breakaway, late race)
  controllingPacerIds?: Set<string>;
}

/**
 * Computes a deterministic 0..1 race urgency metric for the group based on chase state,
 * breakaway defense, and distance remaining.
 */
export function computeGroupRaceUrgency(params: {
  group: PelotonGroup;
  groupIndex: number;
  allGroups: PelotonGroup[];
  groupRiders: RiderState[];
  distToGoMeters: number;
  isGroupRide: boolean;
  isLargeTeamPeloton: boolean;
}): number {
  const {
    group,
    groupIndex,
    allGroups,
    groupRiders,
    distToGoMeters,
    isGroupRide,
    isLargeTeamPeloton,
  } = params;

  if (isGroupRide) return 0.25;

  let urgency = 0.2;

  // Late-race urgency ramp (< 25km -> +0.25, < 12km -> +0.45)
  if (distToGoMeters <= 12000) {
    urgency += 0.45;
  } else if (distToGoMeters <= 25000) {
    urgency += 0.25;
  }

  // Leading breakaway defending a gap against chasing group(s) behind
  if (groupIndex === 0 && allGroups.length > 1) {
    const chaser = allGroups[1];
    const gapM = Math.max(0, group.leadDistance - chaser.leadDistance);
    if (gapM > 15 && gapM < 2500 && groupRiders.length <= 10) {
      urgency += gapM < 900 ? 0.55 : 0.42;
    } else if (groupRiders.length <= 8) {
      urgency += 0.35;
    }
  }

  // Chasing group trying to catch group(s) ahead
  if (groupIndex > 0) {
    if (group.chaseState === 'FULL_GAS') {
      urgency += 0.65;
    } else if (group.chaseState === 'URGENT') {
      urgency += 0.52;
    } else if (!isLargeTeamPeloton && group.gapToNextAheadMeters > 15 && group.gapToNextAheadMeters < 1800) {
      urgency += 0.48;
    } else if (group.gapToNextAheadMeters > 15 && group.gapToNextAheadMeters < 1200) {
      urgency += 0.32;
    }
  }

  return clamp(urgency, 0, 1);
}

/**
 * Determines whether a rider belongs in `workingQueue` (active puller) vs `sitInQueue` (freeloader / sitting in).
 */
export function isRiderWillingToWork(
  rider: RiderState,
  ctx: Pick<
    StillAirPacelineContext,
    'isGroupRide' | 'isLargeTeamPeloton' | 'groupRiders' | 'playerTeamOrder' | 'controllingPacerIds'
  >
): boolean {
  if (rider.hasFinished || rider.isBonked) return false;
  if (rider.targetRole === 'recover' || rider.isPullOrderRecovering) return false;
  if (isCoordinatorAttackingOrDetached(rider)) return false;

  if (ctx.isGroupRide) return true;

  const isSmallBreak = !ctx.isLargeTeamPeloton && ctx.groupRiders.length <= 6;

  // Determine front distance of the group so mid-pack accelerators aren't falsely marked as pulling
  let groupFrontDist = -Infinity;
  let anyExplicitPuller = false;
  let hasPullingTeammateDom = false;
  for (let i = 0; i < ctx.groupRiders.length; i++) {
    const r = ctx.groupRiders[i];
    if (r.distance > groupFrontDist) groupFrontDist = r.distance;
    if (
      !r.hasFinished &&
      !r.isBonked &&
      !isCoordinatorAttackingOrDetached(r) &&
      (r.targetRole === 'pull' ||
        (isSmallBreak && r.isPlayer && r.breakawayCoopChoice === 'pull'))
    ) {
      anyExplicitPuller = true;
      if (
        r.id !== rider.id &&
        r.team === rider.team &&
        r.teamRole === 'domestique' &&
        r.targetRole === 'pull'
      ) {
        hasPullingTeammateDom = true;
      }
    }
  }

  if (rider.isPlayer) {
    if (isSmallBreak && rider.breakawayCoopChoice === 'sit-in') return false;
    if (isSmallBreak && rider.breakawayCoopChoice === 'pull') return true;
    if (rider.pacelineState === 'SITTING_IN') return false;
    if (rider.pacelineState === 'PULLING' || isCoordinatorDroppingState(rider.pacelineState)) {
      return true;
    }

    const isFrontRow = groupFrontDist - rider.distance <= 3.0;
    const isPackGroup = ctx.isLargeTeamPeloton || ctx.groupRiders.length >= 7;

    // Team leader drafting behind their own pulling domestique sits in cleanly
    if (
      hasPullingTeammateDom &&
      rider.targetRole === 'draft' &&
      rider.teamRole !== 'domestique'
    ) {
      return false;
    }

    if (isPackGroup) {
      if (ctx.playerTeamOrder === 'work' && rider.teamRole === 'domestique') return true;
      if (ctx.controllingPacerIds?.has(rider.id)) return true;
      // Mid-pack accelerating player (>3m behind front) stays in sitInQueue until reaching front row
      return rider.targetRole === 'pull' && isFrontRow;
    }

    // In small non-peloton groups, explicit 'draft' sits in when others are pulling; 'pull' works
    if (rider.targetRole === 'draft' && anyExplicitPuller) {
      return false;
    }
    return true;
  }

  // Large peloton: only designated pacing/pulling domestiques work in the front workingQueue;
  // everyone else sits cleanly behind in sitInQueue.
  if (ctx.isLargeTeamPeloton) {
    if (ctx.controllingPacerIds && ctx.controllingPacerIds.size > 0) {
      return rider.targetRole === 'pull' || ctx.controllingPacerIds.has(rider.id);
    }
    return rider.targetRole === 'pull';
  }

  // Small / medium groups (breakaways & chase groups):
  if (rider.targetRole === 'pull') return true;

  // Non-pulling protector domestiques never spontaneously launch tempo pulls ahead of their leader
  if (
    rider.raceMode === 'team' &&
    rider.teamRole === 'domestique' &&
    (rider.stageJob === 'protect-leader' ||
      rider.stageJob === 'protect-secondary' ||
      rider.stageJob === 'protect-third')
  ) {
    return false;
  }

  if (!anyExplicitPuller) {
    return true;
  }

  return false;
}

/**
 * Computes the single-paceline pull duration (10–25s, or configured Group Ride duration),
 * shortened smoothly as Group Harmony falls.
 */
export function computeSinglePacelinePullDurationSec(params: {
  workerCount: number;
  harmony: number;
  isGroupRide: boolean;
  groupRidePullDurationSec: number;
}): number {
  const { workerCount, harmony, isGroupRide, groupRidePullDurationSec } = params;
  if (isGroupRide) {
    return clamp(groupRidePullDurationSec, 10, 120);
  }
  // Base pull length: longer with fewer workers (up to ~24s), brisker with 5+ workers (~14-18s)
  const sizeBase =
    workerCount <= 2
      ? 24.0
      : workerCount === 3
      ? 21.0
      : workerCount === 4
      ? 18.0
      : workerCount <= 6
      ? 15.0
      : 13.0;

  // Harmony modifier: high harmony (>= 75) holds full pull; falling harmony shortens pulls toward 10s
  const harmonyFactor = clamp((harmony - 20) / 65, 0.55, 1.04);
  return clamp(sizeBase * harmonyFactor, SINGLE_PACELINE_MIN_PULL_SEC, SINGLE_PACELINE_MAX_PULL_SEC);
}

/**
 * Selects rotation mode (`SINGLE_PACELINE` vs `THROUGH_AND_OFF`) with hysteresis so groups
 * do not flicker between modes on noisy ticks.
 */
export function selectRotationMode(params: {
  prevMode: PacelineRotationMode | undefined;
  totalActiveWorkers: number;
  inLineWorkers: number;
  harmony: number;
  urgency: number;
  avgGradient: number;
  isGroupRide: boolean;
  isNeutralized: boolean;
}): PacelineRotationMode {
  const {
    prevMode,
    totalActiveWorkers,
    inLineWorkers,
    harmony,
    urgency,
    avgGradient,
    isGroupRide,
    isNeutralized,
  } = params;

  if (isNeutralized || isGroupRide || totalActiveWorkers < 4 || inLineWorkers < 2) {
    return 'SINGLE_PACELINE';
  }
  // On sustained climbs (>= 4.5%), through-and-off aero rotation yields minimal benefit; stay single-file.
  if (avgGradient >= 0.045) {
    return 'SINGLE_PACELINE';
  }

  if (prevMode === 'THROUGH_AND_OFF') {
    return harmony >= HARMONY_THROUGH_AND_OFF_EXIT && urgency >= URGENCY_THROUGH_AND_OFF_EXIT
      ? 'THROUGH_AND_OFF'
      : 'SINGLE_PACELINE';
  }

  return harmony >= HARMONY_THROUGH_AND_OFF_ENTER && urgency >= URGENCY_THROUGH_AND_OFF_ENTER
    ? 'THROUGH_AND_OFF'
    : 'SINGLE_PACELINE';
}

/**
 * Computes the single authoritative `groupTargetSpeedMps` driven by the active leader's effort
 * and Group Harmony level.
 */
export function computeGroupTargetSpeedMps(params: {
  activeLeader: RiderState | undefined;
  groupAvgSpeedMps: number;
  harmony: number;
  mode: PacelineRotationMode;
  urgency: number;
  hesitationSec: number;
  prevTargetSpeedMps?: number;
  dtSeconds: number;
}): number {
  const {
    activeLeader,
    groupAvgSpeedMps,
    harmony,
    mode,
    urgency,
    hesitationSec,
    prevTargetSpeedMps,
    dtSeconds,
  } = params;

  const leaderSpeed =
    activeLeader && Number.isFinite(activeLeader.speed) && activeLeader.speed > 1.5
      ? activeLeader.speed
      : groupAvgSpeedMps > 1.5
      ? groupAvgSpeedMps
      : 10.0;

  const baseSpeed = Math.max(3.5, leaderSpeed * 0.65 + Math.max(leaderSpeed, groupAvgSpeedMps) * 0.35);

  // Harmony & mode pacing factor:
  // - High harmony + THROUGH_AND_OFF sustains crisp tempo (+1.5–2.5%)
  // - Falling harmony introduces tempo sag (-2% to -6%)
  // - Active pull-through hesitation dips tempo briefly (-4.5%)
  let harmonyFactor = 1.0;
  if (harmony >= 75) {
    harmonyFactor = mode === 'THROUGH_AND_OFF' ? 1.02 + urgency * 0.015 : 1.005;
  } else if (harmony < 65) {
    const deficit = clamp((65 - harmony) / 65, 0, 1);
    harmonyFactor = 1.0 - deficit * 0.055;
  }
  if (hesitationSec > 0.05) {
    harmonyFactor *= 0.955;
  }

  const rawTarget = Math.max(3.0, baseSpeed * harmonyFactor);

  if (
    typeof prevTargetSpeedMps === 'number' &&
    Number.isFinite(prevTargetSpeedMps) &&
    prevTargetSpeedMps > 1.0 &&
    dtSeconds > 0
  ) {
    const alpha = 1 - Math.exp(-dtSeconds / 1.1);
    return prevTargetSpeedMps + (rawTarget - prevTargetSpeedMps) * alpha;
  }
  return rawTarget;
}

/**
 * Atomic same-frame transition from `PULLING` to `SWINGING_OFF`:
 *  1. Immediately removes `rider.id` from index 0 of `workingQueue`.
 *  2. Adds `rider.id` to `droppingIds`.
 *  3. Immediately promotes the next rider in `workingQueue` to index 0 (`PULLING`), resetting `phaseTimer`.
 *  4. Sets `prevLeaderId = rider.id` for `THROUGH_AND_OFF` half-bike-length clearance tracking.
 *  5. Applies low-harmony pull-through hesitation (0.6–1.6s) when Group Harmony is sagging.
 */
export function atomicRotateFrontPullerOff(params: {
  pState: GroupPacelineState;
  outgoingRider: RiderState;
  riderById: Map<string, RiderState>;
  harmony: number;
  mode: PacelineRotationMode;
  isGroupRide: boolean;
  groupRidePullDurationSec: number;
  groupTargetSpeedMps: number;
}): RiderState | null {
  const {
    pState,
    outgoingRider,
    riderById,
    harmony,
    mode,
    isGroupRide,
    groupRidePullDurationSec,
    groupTargetSpeedMps,
  } = params;

  const workingQueue = pState.workingQueue ?? [];
  const droppingIds = pState.droppingIds ?? [];
  const dropSide = pState.dropSide ?? 1;
  const workingLaneM = pState.workingLaneM ?? WORKING_LANE_M;
  const dropBackLaneM =
    pState.dropBackLaneM ??
    dropSide *
      (mode === 'THROUGH_AND_OFF' ? THROUGH_AND_OFF_LANE_GAP_M : SINGLE_PACELINE_LANE_GAP_M);

  // CRITICAL: Remove outgoing rider from workingQueue on this exact frame!
  const outIdx = workingQueue.indexOf(outgoingRider.id);
  if (outIdx >= 0) {
    workingQueue.splice(outIdx, 1);
  }
  if (!droppingIds.includes(outgoingRider.id)) {
    droppingIds.push(outgoingRider.id);
  }
  pState.workingQueue = workingQueue;
  pState.droppingIds = droppingIds;
  pState.prevLeaderId = outgoingRider.id;

  // Target wheel to clear is the last working rider in workingQueue (ignoring sitInQueue!)
  // Fallback: if no other working riders remain behind outgoingRider (e.g., domestique rotating off
  // a single-puller peloton under sit-in), cap against nearby riders in sitInQueue so they swing wide cleanly.
  const slotTargetId = computeDropSlotTargetId(
    workingQueue,
    outgoingRider,
    pState.sitInQueue ?? [],
    riderById
  );
  const slotTarget = slotTargetId ? riderById.get(slotTargetId) ?? null : null;

  const isClimb = (outgoingRider.currentGradient || 0) >= COORDINATOR_CLIMB_GRADIENT;
  const dropSpeedRatio = isClimb
    ? CLIMB_DROP_SPEED_RATIO
    : mode === 'THROUGH_AND_OFF'
    ? THROUGH_AND_OFF_DROP_SPEED_RATIO
    : SINGLE_PACELINE_DROP_SPEED_RATIO;

  outgoingRider.pacelineQueueType = 'dropping';
  outgoingRider.pacelineQueueIndex = -1;
  outgoingRider.pacelineFollowRiderId = slotTargetId;
  outgoingRider.pacelineTargetSpeedMps = Math.max(3.0, groupTargetSpeedMps * dropSpeedRatio);
  outgoingRider.rotatingTimer = 0;
  outgoingRider.playerRotateOffTimer = 0;
  outgoingRider.pacelinePlayerEaseSec = 0;
  outgoingRider.rotateOffInitialGapMeters = slotTarget
    ? Math.max(1.5, outgoingRider.distance - (slotTarget.distance - BIKE_LENGTH))
    : 0;
  if (outgoingRider.isPlayer) {
    outgoingRider.playerPullInZoneSeconds = 0;
    outgoingRider.playerPullTotalSeconds = 0;
  }

  syncLegacyPacelineFields(
    outgoingRider,
    'SWINGING_OFF',
    dropBackLaneM,
    dropSide,
    slotTargetId
  );

  // Immediately promote workingQueue[0] to PULLING on the exact same frame
  const nextPullerId = workingQueue[0] ?? null;
  const nextPuller = nextPullerId ? riderById.get(nextPullerId) ?? null : null;
  if (nextPuller) {
    pState.activePullerId = nextPuller.id;
    pState.phase = 'pulling';
    pState.phaseTimer = 0;
    pState.pullDuration =
      mode === 'THROUGH_AND_OFF'
        ? THROUGH_AND_OFF_MAX_PULL_SEC
        : computeSinglePacelinePullDurationSec({
            workerCount: workingQueue.length + droppingIds.length,
            harmony,
            isGroupRide,
            groupRidePullDurationSec,
          });

    // Low-harmony hesitation: frustrated next worker hesitates briefly (0.6–1.6s) before taking pace
    if (!isGroupRide && harmony < HARMONY_HESITATION_THRESHOLD && !nextPuller.isPlayer) {
      const lowRatio = clamp((HARMONY_HESITATION_THRESHOLD - harmony) / HARMONY_HESITATION_THRESHOLD, 0, 1);
      pState.pullThroughHesitationSec = 0.6 + lowRatio * 1.0;
    } else {
      pState.pullThroughHesitationSec = 0;
    }

    nextPuller.pacelineQueueType = 'working';
    nextPuller.pacelineQueueIndex = 0;
    nextPuller.pacelineFollowRiderId = null;
    nextPuller.pacelineTargetSpeedMps = groupTargetSpeedMps;
    nextPuller.pacelineAheadCrackedSec = 0;
    syncLegacyPacelineFields(nextPuller, 'PULLING', workingLaneM, dropSide, null);
  }

  return nextPuller;
}

/**
 * Picks the working rider that a dropping rider must clear before rejoining `workingQueue`.
 * Strictly ignores `sitInQueue` whenever working riders exist behind the dropping rider so rotating
 * workers always slot ahead of freeloaders. Caps drop depth to 5 in big groups and 1 on climbs.
 */
function computeDropSlotTargetId(
  workingQueue: readonly string[],
  droppingRider: RiderState,
  sitInQueue: readonly string[] = [],
  riderById?: Map<string, RiderState>
): string | null {
  const isClimb = (droppingRider.currentGradient || 0) >= COORDINATOR_CLIMB_GRADIENT;
  const maxDepth = isClimb ? MAX_CLIMB_ROTATE_DEPTH : MAX_LARGE_PACK_ROTATE_DEPTH;

  // Fallback ONLY when no working riders remain in the queue OR a sit-in rider (targetRole === 'draft')
  // peels off a single-puller peloton where the lone puller is already ahead of them.
  const lonePullerAheadForSitIn =
    workingQueue.length === 1 &&
    droppingRider.targetRole === 'draft' &&
    sitInQueue.length > 0 &&
    Boolean(
      riderById &&
        (riderById.get(workingQueue[0])?.distance ?? -Infinity) > droppingRider.distance + 0.5
    );

  if (workingQueue.length > 0 && !lonePullerAheadForSitIn) {
    const targetIdx = Math.min(workingQueue.length - 1, Math.max(0, maxDepth - 1));
    return workingQueue[targetIdx] ?? workingQueue[workingQueue.length - 1] ?? null;
  }

  if (sitInQueue.length > 0) {
    const targetIdx = Math.min(sitInQueue.length - 1, Math.max(0, maxDepth - 1));
    return sitInQueue[targetIdx] ?? sitInQueue[sitInQueue.length - 1] ?? null;
  }

  return workingQueue[workingQueue.length - 1] ?? null;
}

/**
 * Player-initiated manual rotate-off (`[O]` key or HUD button) integrated cleanly with the coordinator.
 */
export function triggerCoordinatorRotateOff(params: {
  player: RiderState;
  group: PelotonGroup | undefined;
  groupRiders: RiderState[];
  isGroupRide: boolean;
  groupRidePullDurationSec?: number;
}): { rotatedOff: boolean; nextPuller: RiderState | null; slotTarget: RiderState | null } {
  const { player, group, groupRiders, isGroupRide, groupRidePullDurationSec = 30 } = params;

  if (!group || groupRiders.length < 2) {
    player.pacelineQueueType = null;
    player.pacelineQueueIndex = -1;
    player.pacelineFollowRiderId = null;
    syncLegacyPacelineFields(player, 'SOLO', WORKING_LANE_M, 1, null);
    return { rotatedOff: false, nextPuller: null, slotTarget: null };
  }

  const riderById = new Map<string, RiderState>();
  for (const r of groupRiders) riderById.set(r.id, r);

  // If already dropping/rejoining, pressing [O] cancels and merges cleanly back into workingQueue
  if (isCoordinatorDroppingState(player.pacelineState) || player.pacelinePhase === 'rotating-off') {
    const pState = group.pacelineState;
    if (pState) {
      pState.droppingIds = (pState.droppingIds ?? []).filter((id) => id !== player.id);
      const wq = pState.workingQueue ?? [];
      if (!wq.includes(player.id)) {
        wq.push(player.id);
        pState.workingQueue = wq;
      }
      const idx = wq.indexOf(player.id);
      player.pacelineQueueType = 'working';
      player.pacelineQueueIndex = idx;
      player.pacelineFollowRiderId = idx > 0 ? wq[idx - 1] : null;
      syncLegacyPacelineFields(
        player,
        idx === 0 ? 'PULLING' : 'DRAFTING',
        pState.workingLaneM ?? WORKING_LANE_M,
        pState.dropSide ?? 1,
        null
      );
    } else {
      syncLegacyPacelineFields(player, 'DRAFTING', WORKING_LANE_M, 1, null);
    }
    return { rotatedOff: false, nextPuller: null, slotTarget: null };
  }

  // Ensure group has initialized coordinator state respecting working vs sit-in riders
  if (!group.pacelineState) {
    const sorted = [...groupRiders].sort((a, b) => b.distance - a.distance);
    const wq: string[] = [];
    const sitQ: string[] = [];
    for (const r of sorted) {
      if (isGroupRide || r.targetRole === 'pull' || r.id === player.id) {
        wq.push(r.id);
      } else {
        sitQ.push(r.id);
      }
    }
    group.pacelineState = {
      queue: [...wq],
      activePullerId: wq[0],
      phase: 'pulling',
      phaseTimer: 0,
      pullDuration: computeSinglePacelinePullDurationSec({
        workerCount: wq.length,
        harmony: group.harmony ?? 100,
        isGroupRide,
        groupRidePullDurationSec,
      }),
      dropDuration: 0,
      mode: 'SINGLE_PACELINE',
      workingQueue: wq,
      sitInQueue: sitQ,
      droppingIds: [],
      workingLaneM: WORKING_LANE_M,
      dropBackLaneM: SINGLE_PACELINE_LANE_GAP_M,
      dropSide: 1,
      groupTargetSpeedMps: Math.max(4, group.avgSpeed || player.speed || 10),
      prevLeaderId: null,
      pullThroughHesitationSec: 0,
      rejoiningActive: false,
      urgency: 0.3,
    };
  }

  const pState = group.pacelineState;
  const wq = pState.workingQueue ?? [...pState.queue];
  const sitQ = pState.sitInQueue ?? [];
  const dropping = pState.droppingIds ?? [];
  pState.workingQueue = wq;
  pState.sitInQueue = sitQ;
  pState.droppingIds = dropping;

  // Remove player from sitInQueue if they were sitting in
  const sitIdx = sitQ.indexOf(player.id);
  if (sitIdx >= 0) sitQ.splice(sitIdx, 1);

  const mode = pState.mode ?? 'SINGLE_PACELINE';
  const groupTargetSpeed = pState.groupTargetSpeedMps ?? Math.max(4, group.avgSpeed || player.speed || 10);

  const nextPuller = atomicRotateFrontPullerOff({
    pState,
    outgoingRider: player,
    riderById,
    harmony: group.harmony ?? 100,
    mode,
    isGroupRide,
    groupRidePullDurationSec,
    groupTargetSpeedMps: groupTargetSpeed,
  });

  // Legacy queue holds active working + dropping riders, plus small-group AI sit-in slackers at the tail
  // so existing queue-strip UI shows working riders ahead of slackers while keeping sit-in players & peloton pack excluded.
  const legacySmallGroupAiSit =
    !isGroupRide && groupRiders.length <= 6
      ? sitQ.filter((id) => {
          const sr = riderById.get(id);
          return sr !== undefined && !sr.isPlayer;
        })
      : [];
  pState.queue = [...wq, ...dropping, ...legacySmallGroupAiSit];

  const slotTarget = player.pacelineFollowRiderId
    ? riderById.get(player.pacelineFollowRiderId) ?? null
    : null;

  return { rotatedOff: true, nextPuller, slotTarget };
}

/**
 * Main per-tick Still-Air Paceline Coordinator step for a single multi-rider group (2+ riders).
 * Authoritatively manages:
 *  - `workingQueue`, `sitInQueue`, `droppingIds`
 *  - Straight still-air `workingLaneM` and `dropBackLaneM` (no crosswind/echelon skew)
 *  - Mode selection (`SINGLE_PACELINE` vs `THROUGH_AND_OFF`)
 *  - Single `groupTargetSpeedMps`
 *  - Explicit 7-state rider transitions with atomic same-frame `workingQueue[0]` pop on `SWINGING_OFF`
 *  - Human player forgiving tail-draft, front-pull promotion, ease/drift handoff, and sit-in detection
 *  - Dynamic coupling to Group Harmony (pull lengths, hesitation dips, mode fallback, worker frustration)
 */
export function stepStillAirPacelineCoordinator(ctx: StillAirPacelineContext): {
  harmonyDeltaFromPlayer: number;
  newlyRotatedId: string | null;
} {
  const {
    group,
    groupRiders,
    dtSeconds,
    isGroupRide,
    isLargeTeamPeloton,
    isNeutralized,
    groupRidePullDurationSec,
    raceUrgency,
  } = ctx;

  const dt = Math.max(0, Number.isFinite(dtSeconds) ? dtSeconds : 0);
  let harmonyDeltaFromPlayer = 0;
  let newlyRotatedId: string | null = null;

  if (groupRiders.length < 2) {
    for (const r of groupRiders) {
      if (isCoordinatorAttackingOrDetached(r)) {
        r.pacelineQueueType = null;
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = null;
        syncLegacyPacelineFields(
          r,
          getDetachedPacelineState(r),
          getRiderLateralM(r),
          1,
          null
        );
      } else {
        r.pacelineQueueType = null;
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = null;
        syncLegacyPacelineFields(r, 'SOLO', WORKING_LANE_M, 1, null);
      }
    }
    group.pacelineState = undefined;
    return { harmonyDeltaFromPlayer, newlyRotatedId };
  }

  const riderById = new Map<string, RiderState>();
  let sumGradient = 0;
  for (const r of groupRiders) {
    riderById.set(r.id, r);
    sumGradient += r.currentGradient || 0;
  }
  const avgGradient = sumGradient / groupRiders.length;
  const harmony = clamp(group.harmony ?? 100, 0, 100);

  // 1. Detach ATTACKING / CHASING / MOVING_UP / sprinting riders immediately from coordinator queues
  const detachedIds = new Set<string>();
  for (const r of groupRiders) {
    if (isCoordinatorAttackingOrDetached(r)) {
      detachedIds.add(r.id);
      r.pacelineQueueType = null;
      r.pacelineQueueIndex = -1;
      r.pacelineFollowRiderId = null;
      r.pacelineTargetSpeedMps = undefined;
      r.pacelineAheadCrackedSec = 0;
      r.pacelinePlayerEaseSec = 0;
      syncLegacyPacelineFields(
        r,
        getDetachedPacelineState(r),
        getRiderLateralM(r),
        1,
        null
      );
    }
  }

  const managedRiders = groupRiders.filter((r) => !detachedIds.has(r.id));
  if (managedRiders.length < 2) {
    for (const r of managedRiders) {
      r.pacelineQueueType = null;
      r.pacelineQueueIndex = -1;
      r.pacelineFollowRiderId = null;
      syncLegacyPacelineFields(r, 'SOLO', WORKING_LANE_M, 1, null);
    }
    group.pacelineState = undefined;
    return { harmonyDeltaFromPlayer, newlyRotatedId };
  }

  // 2. Initialize or reconcile persistent coordinator state (preserving explicit queue order!)
  let pState = group.pacelineState;
  const managedIdSet = new Set(managedRiders.map((r) => r.id));

  if (!pState || !Array.isArray(pState.workingQueue) || !Array.isArray(pState.sitInQueue)) {
    const sortedManaged = [...managedRiders].sort((a, b) => b.distance - a.distance);
    const workingQueue: string[] = [];
    const sitInQueue: string[] = [];
    const droppingIds: string[] = [];

    // Preserve any pre-seeded legacy pState.queue order first (e.g., rival pacers already rotating)
    const legacySeededIds = new Set<string>();
    if (pState && Array.isArray(pState.queue) && pState.queue.length > 0) {
      for (const id of pState.queue) {
        const r = riderById.get(id);
        if (!r || !managedIdSet.has(id)) continue;
        legacySeededIds.add(id);
        if (isCoordinatorDroppingState(r.pacelineState) || r.pacelinePhase === 'rotating-off') {
          droppingIds.push(id);
        } else if (isRiderWillingToWork(r, ctx)) {
          workingQueue.push(id);
        } else {
          sitInQueue.push(id);
        }
      }
    }

    for (const r of sortedManaged) {
      if (legacySeededIds.has(r.id)) continue;
      if (isCoordinatorDroppingState(r.pacelineState) || r.pacelinePhase === 'rotating-off') {
        droppingIds.push(r.id);
      } else if (isRiderWillingToWork(r, ctx)) {
        // Smart-Trainer domestique joining Pace slots onto 2nd wheel behind active puller
        if (
          r.isPlayer &&
          r.isTrainerControlled &&
          r.teamRole === 'domestique' &&
          ctx.playerTeamOrder === 'work' &&
          workingQueue.length >= 1
        ) {
          workingQueue.splice(1, 0, r.id);
        } else {
          workingQueue.push(r.id);
        }
      } else {
        sitInQueue.push(r.id);
      }
    }

    // Ensure at least 1 rider leads the group if everyone was sitting in (only outside large team peloton sit-in,
    // and never promoting a non-pulling protector domestique ahead of their protected leader)
    if (workingQueue.length === 0 && sitInQueue.length > 0 && !isLargeTeamPeloton) {
      const leadIdx = sitInQueue.findIndex((id) => {
        const sr = riderById.get(id);
        if (!sr) return false;
        const isNonPullingProtector =
          sr.raceMode === 'team' &&
          sr.teamRole === 'domestique' &&
          sr.targetRole !== 'pull' &&
          (sr.stageJob === 'protect-leader' ||
            sr.stageJob === 'protect-secondary' ||
            sr.stageJob === 'protect-third');
        return !isNonPullingProtector;
      });
      if (leadIdx >= 0) {
        workingQueue.push(sitInQueue.splice(leadIdx, 1)[0]);
      }
    }

    const dropSide: -1 | 1 = 1; // Straight open right recovery lane in still air
    const initialMode = selectRotationMode({
      prevMode: undefined,
      totalActiveWorkers: workingQueue.length + droppingIds.length,
      inLineWorkers: workingQueue.length,
      harmony,
      urgency: raceUrgency,
      avgGradient,
      isGroupRide,
      isNeutralized,
    });
    const laneGapM =
      initialMode === 'THROUGH_AND_OFF'
        ? THROUGH_AND_OFF_LANE_GAP_M
        : SINGLE_PACELINE_LANE_GAP_M;

    const initialLeader = workingQueue[0] ? riderById.get(workingQueue[0]) : sortedManaged[0];
    const initialTargetSpeed = computeGroupTargetSpeedMps({
      activeLeader: initialLeader,
      groupAvgSpeedMps: group.avgSpeed || initialLeader?.speed || 10.0,
      harmony,
      mode: initialMode,
      urgency: raceUrgency,
      hesitationSec: 0,
      dtSeconds: 0,
    });

    pState = {
      queue: [...workingQueue, ...droppingIds],
      activePullerId: workingQueue[0] ?? sortedManaged[0].id,
      phase: 'pulling',
      phaseTimer: pState?.phaseTimer ?? 0,
      pullDuration:
        initialMode === 'THROUGH_AND_OFF'
          ? THROUGH_AND_OFF_MAX_PULL_SEC
          : computeSinglePacelinePullDurationSec({
              workerCount: workingQueue.length + droppingIds.length,
              harmony,
              isGroupRide,
              groupRidePullDurationSec,
            }),
      dropDuration: 0,
      mode: initialMode,
      workingQueue,
      sitInQueue,
      droppingIds,
      workingLaneM: WORKING_LANE_M,
      dropBackLaneM: dropSide * laneGapM,
      dropSide,
      groupTargetSpeedMps: initialTargetSpeed,
      prevLeaderId: null,
      pullThroughHesitationSec: 0,
      rejoiningActive: false,
      urgency: raceUrgency,
    };
    group.pacelineState = pState;
  } else {
    // Reconcile membership cleanly while strictly preserving existing queue order!
    const workingQueue = (pState.workingQueue ?? []).filter((id) => managedIdSet.has(id));
    const sitInQueue = (pState.sitInQueue ?? []).filter(
      (id) => managedIdSet.has(id) && !workingQueue.includes(id)
    );
    const droppingIds = (pState.droppingIds ?? []).filter(
      (id) => managedIdSet.has(id) && !workingQueue.includes(id) && !sitInQueue.includes(id)
    );

    const accounted = new Set<string>([...workingQueue, ...sitInQueue, ...droppingIds]);
    const newlyArrived = managedRiders
      .filter((r) => !accounted.has(r.id))
      .sort((a, b) => b.distance - a.distance);

    for (const r of newlyArrived) {
      if (isCoordinatorDroppingState(r.pacelineState) || r.pacelinePhase === 'rotating-off') {
        droppingIds.push(r.id);
      } else if (isRiderWillingToWork(r, ctx)) {
        const leadWorker = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
        if (
          r.isPlayer &&
          r.isTrainerControlled &&
          r.teamRole === 'domestique' &&
          ctx.playerTeamOrder === 'work' &&
          workingQueue.length >= 1
        ) {
          workingQueue.splice(1, 0, r.id);
        } else if (leadWorker && r.distance > leadWorker.distance + 1.5 && r.isPlayer) {
          workingQueue.unshift(r.id);
        } else {
          workingQueue.push(r.id);
        }
      } else {
        sitInQueue.push(r.id);
      }
    }

    // Reconcile willingness changes (e.g., rider bonked, switched to recover/sit-in, or opted back into working)
    for (let i = workingQueue.length - 1; i >= 0; i--) {
      const id = workingQueue[i];
      const r = riderById.get(id);
      if (!r) continue;
      if (
        (r.isBonked && i === workingQueue.length - 1) ||
        r.targetRole === 'recover' ||
        r.isPullOrderRecovering
      ) {
        workingQueue.splice(i, 1);
        sitInQueue.push(id);
        continue;
      }
      if (
        r.isPlayer &&
        !isGroupRide &&
        !isLargeTeamPeloton &&
        groupRiders.length <= 6 &&
        r.breakawayCoopChoice === 'sit-in'
      ) {
        workingQueue.splice(i, 1);
        sitInQueue.push(id);
        continue;
      }
      // Team leader sitting in behind their own pulling domestique cleanly yields workingQueue without rotating off
      if (
        r.teamRole !== 'domestique' &&
        r.targetRole === 'draft' &&
        managedRiders.some(
          (m) =>
            m.id !== r.id &&
            m.team === r.team &&
            m.teamRole === 'domestique' &&
            (m.targetRole === 'pull' || m.pacelinePhase === 'pulling')
        )
      ) {
        workingQueue.splice(i, 1);
        sitInQueue.push(id);
        continue;
      }
      // Frustrated AI worker shifts to SITTING_IN when harmony collapses (< 38) and sit-in riders exist
      if (
        !r.isPlayer &&
        !isGroupRide &&
        !isLargeTeamPeloton &&
        i > 0 &&
        harmony < 38 &&
        sitInQueue.length > 0 &&
        workingQueue.length > 2 &&
        r.targetRole === 'draft'
      ) {
        workingQueue.splice(i, 1);
        sitInQueue.push(id);
      }
    }

    for (let i = sitInQueue.length - 1; i >= 0; i--) {
      const id = sitInQueue[i];
      const r = riderById.get(id);
      if (!r) continue;
      // Player who actively switches breakaway coop to 'pull' or Smart-Trainer dom switching to Pace rejoins workingQueue
      if (r.isPlayer) {
        if (
          !isGroupRide &&
          !isLargeTeamPeloton &&
          groupRiders.length <= 6 &&
          r.breakawayCoopChoice === 'pull'
        ) {
          sitInQueue.splice(i, 1);
          // Insert at physical distance order behind index 0 (e.g. 2nd wheel -> index 1 "Up Next")
          let insertAt = workingQueue.length;
          for (let wIdx = 1; wIdx < workingQueue.length; wIdx++) {
            const wr = riderById.get(workingQueue[wIdx]);
            if (wr && r.distance > wr.distance) {
              insertAt = wIdx;
              break;
            }
          }
          workingQueue.splice(insertAt, 0, id);
        } else if (
          isLargeTeamPeloton &&
          r.isTrainerControlled &&
          r.teamRole === 'domestique' &&
          ctx.playerTeamOrder === 'work'
        ) {
          sitInQueue.splice(i, 1);
          if (workingQueue.length >= 1) {
            workingQueue.splice(1, 0, id);
          } else {
            workingQueue.push(id);
          }
        }
      } else if (isRiderWillingToWork(r, ctx) && r.targetRole === 'pull') {
        sitInQueue.splice(i, 1);
        workingQueue.push(id);
      }
    }

    // Ensure workingQueue is never empty while riders are in line (outside calm sit-in pelotons,
    // and never promoting a non-pulling protector domestique ahead of their leader)
    if (workingQueue.length === 0 && !isLargeTeamPeloton && groupRiders.length < 7) {
      const leadIdx = sitInQueue.findIndex((id) => {
        const sr = riderById.get(id);
        if (!sr) return false;
        const isNonPullingProtector =
          sr.raceMode === 'team' &&
          sr.teamRole === 'domestique' &&
          sr.targetRole !== 'pull' &&
          (sr.stageJob === 'protect-leader' ||
            sr.stageJob === 'protect-secondary' ||
            sr.stageJob === 'protect-third');
        return !isNonPullingProtector;
      });
      if (leadIdx >= 0) {
        workingQueue.push(sitInQueue.splice(leadIdx, 1)[0]);
      } else if (droppingIds.length > 0) {
        workingQueue.push(droppingIds.shift()!);
      }
    }

    pState.workingQueue = workingQueue;
    pState.sitInQueue = sitInQueue;
    pState.droppingIds = droppingIds;
  }

  const workingQueue = pState.workingQueue!;
  const sitInQueue = pState.sitInQueue!;
  const droppingIds = pState.droppingIds!;
  const dropSide: -1 | 1 = pState.dropSide ?? 1;
  pState.dropSide = dropSide;
  pState.urgency = raceUrgency;

  // 3. Select Rotation Mode & Parallel Still-Air Lanes (zero wind/echelon offset!)
  const totalActiveWorkers = workingQueue.length + droppingIds.length;
  const mode = selectRotationMode({
    prevMode: pState.mode,
    totalActiveWorkers,
    inLineWorkers: workingQueue.length,
    harmony,
    urgency: raceUrgency,
    avgGradient,
    isGroupRide,
    isNeutralized,
  });
  pState.mode = mode;

  const laneGapM =
    mode === 'THROUGH_AND_OFF' ? THROUGH_AND_OFF_LANE_GAP_M : SINGLE_PACELINE_LANE_GAP_M;
  const workingLaneM = WORKING_LANE_M;
  const dropBackLaneM = dropSide * laneGapM;
  pState.workingLaneM = workingLaneM;
  pState.dropBackLaneM = dropBackLaneM;

  // Tick down low-harmony pull-through hesitation timer
  if ((pState.pullThroughHesitationSec ?? 0) > 0) {
    pState.pullThroughHesitationSec = Math.max(0, (pState.pullThroughHesitationSec ?? 0) - dt);
  }

  // 4. Compute authoritative groupTargetSpeedMps
  let activeLeader = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
  const groupTargetSpeedMps = computeGroupTargetSpeedMps({
    activeLeader,
    groupAvgSpeedMps: group.avgSpeed || activeLeader?.speed || 10.0,
    harmony,
    mode,
    urgency: raceUrgency,
    hesitationSec: pState.pullThroughHesitationSec ?? 0,
    prevTargetSpeedMps: pState.groupTargetSpeedMps,
    dtSeconds: dt,
  });
  pState.groupTargetSpeedMps = groupTargetSpeedMps;

  // 5. Human Player Integration (Forgiving Draft Tail, Front Promotion, Front Ease/Drift Handoff, Sit-In Detection)
  const player = managedRiders.find((r) => r.isPlayer);
  if (player && !isNeutralized && !player.isBonked) {
    const playerLaneM = getRiderLateralM(player);
    const playerLatFromWorkM = Math.abs(playerLaneM - workingLaneM);
    const inWorkingIdx = workingQueue.indexOf(player.id);
    const inSitIdx = sitInQueue.indexOf(player.id);
    const isPlayerDropping = droppingIds.includes(player.id);
    const leadWorker = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
    const tailWorker =
      workingQueue.length > 0 ? riderById.get(workingQueue[workingQueue.length - 1]) : undefined;

    if (!isPlayerDropping) {
      // 5a. Player moves to the front & holds/exceeds groupTargetSpeed -> promote to PULLING (+Harmony)
      // Do NOT auto-promote a player who is drafting in the wake, explicitly opted into breakaway 'sit-in',
      // or a team leader sitting in behind their own pulling domestique.
      const playerOptedSitIn =
        !isGroupRide &&
        !isLargeTeamPeloton &&
        groupRiders.length <= 6 &&
        player.breakawayCoopChoice === 'sit-in';
      const playerHasPullingTeammateDom =
        player.teamRole !== 'domestique' &&
        player.targetRole === 'draft' &&
        managedRiders.some(
          (m) =>
            m.id !== player.id &&
            m.team === player.team &&
            m.teamRole === 'domestique' &&
            (m.targetRole === 'pull' || m.pacelinePhase === 'pulling')
        );
      const playerDraftingBehindWheel =
        player.targetRole === 'draft' &&
        ((player.draftBenefit ?? 0) >= 0.15 || playerHasPullingTeammateDom) &&
        leadWorker !== undefined &&
        player.distance < leadWorker.distance - 0.5;
      const isPackGroup = isLargeTeamPeloton || groupRiders.length >= 7;
      let groupFrontDistM = -Infinity;
      for (let gi = 0; gi < managedRiders.length; gi++) {
        if (managedRiders[gi].distance > groupFrontDistM) {
          groupFrontDistM = managedRiders[gi].distance;
        }
      }
      const effectiveFrontDistM =
        leadWorker !== undefined ? Math.max(groupFrontDistM, leadWorker.distance) : groupFrontDistM;
      const frontPromoteWindowM =
        isPackGroup && player.targetRole === 'pull' && (player.draftBenefit ?? 0) < 0.10
          ? 3.0
          : PLAYER_FRONT_PROMOTE_TOLERANCE_M;
      const playerSitInInPeloton =
        isPackGroup && player.targetRole === 'draft' && !(ctx.playerTeamOrder === 'work' && player.teamRole === 'domestique');
      const isAtFrontPhysically =
        !playerOptedSitIn &&
        !playerHasPullingTeammateDom &&
        !playerDraftingBehindWheel &&
        !playerSitInInPeloton &&
        leadWorker !== undefined &&
        player.id !== leadWorker.id &&
        player.distance >= effectiveFrontDistM - frontPromoteWindowM &&
        playerLatFromWorkM <= PLAYER_FRONT_LATERAL_EXIT_M &&
        (player.speed >= groupTargetSpeedMps * 0.96 ||
          player.power >= (player.criticalPower || 300) * 0.72);

      if (isAtFrontPhysically) {
        if (inSitIdx >= 0) sitInQueue.splice(inSitIdx, 1);
        const curWIdx = workingQueue.indexOf(player.id);
        if (curWIdx >= 0) workingQueue.splice(curWIdx, 1);
        workingQueue.unshift(player.id);
        pState.activePullerId = player.id;
        pState.phaseTimer = 0;
        pState.pullDuration =
          mode === 'THROUGH_AND_OFF'
            ? THROUGH_AND_OFF_MAX_PULL_SEC
            : computeSinglePacelinePullDurationSec({
                workerCount: totalActiveWorkers,
                harmony,
                isGroupRide,
                groupRidePullDurationSec,
              });
        player.pacelinePlayerEaseSec = 0;
        player.pacelinePlayerDeclinedPulls = 0;
        activeLeader = player;
      }

      // 5b. Player currently PULLING at workingQueue[0]
      if (workingQueue[0] === player.id) {
        const playerHoldingPace =
          player.speed >= groupTargetSpeedMps * 0.94 ||
          player.power >= (player.criticalPower || 300) * 0.68;
        const playerDriftedOut = playerLatFromWorkM > PLAYER_FRONT_LATERAL_EXIT_M;
        const playerEasingAtFront =
          player.speed < groupTargetSpeedMps * 0.90 ||
          ((player.currentGradient || 0) >= -0.015 &&
            player.power < (player.criticalPower || 300) * 0.48);

        if (playerHoldingPace && !playerDriftedOut) {
          // Player is actively contributing on the front -> positive Group Harmony boost!
          harmonyDeltaFromPlayer += 0.8 * dt;
          player.pacelinePlayerEaseSec = Math.max(0, (player.pacelinePlayerEaseSec ?? 0) - dt * 2.0);
        } else if (playerDriftedOut && workingQueue.length >= 2) {
          // Player drifted laterally off workingLane -> cleanly promote next AI immediately
          newlyRotatedId = player.id;
          atomicRotateFrontPullerOff({
            pState,
            outgoingRider: player,
            riderById,
            harmony,
            mode,
            isGroupRide,
            groupRidePullDurationSec,
            groupTargetSpeedMps,
          });
          activeLeader = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
        } else if (playerEasingAtFront && workingQueue.length >= 2) {
          player.pacelinePlayerEaseSec = (player.pacelinePlayerEaseSec ?? 0) + dt;
          if (player.pacelinePlayerEaseSec >= PLAYER_FRONT_EASE_HANDOFF_SEC) {
            // Player eased off at the front -> cleanly promote next AI without AI stacking behind player
            newlyRotatedId = player.id;
            atomicRotateFrontPullerOff({
              pState,
              outgoingRider: player,
              riderById,
              harmony,
              mode,
              isGroupRide,
              groupRidePullDurationSec,
              groupTargetSpeedMps,
            });
            activeLeader = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
          }
        }
      } else if (inWorkingIdx > 0) {
        // 5c. Forgiving longitudinal tolerance while player drafts in workingQueue:
        // Only classify as SITTING_IN if player stays behind the tail AND declines turns as riders rotate past
        const isBehindTail =
          tailWorker !== undefined &&
          tailWorker.id !== player.id &&
          player.distance < tailWorker.distance - PLAYER_DRAFT_TAIL_TOLERANCE_M;
        if (isBehindTail && (player.power < (player.criticalPower || 300) * 0.65 || player.breakawayCoopChoice === 'sit-in')) {
          player.pacelinePlayerEaseSec = (player.pacelinePlayerEaseSec ?? 0) + dt;
          if (player.pacelinePlayerEaseSec >= 3.5) {
            const idx = workingQueue.indexOf(player.id);
            if (idx >= 0) workingQueue.splice(idx, 1);
            if (!sitInQueue.includes(player.id)) sitInQueue.push(player.id);
            player.pacelinePlayerDeclinedPulls = (player.pacelinePlayerDeclinedPulls ?? 0) + 1;
            player.pacelinePlayerEaseSec = 0;
          }
        } else {
          player.pacelinePlayerEaseSec = Math.max(0, (player.pacelinePlayerEaseSec ?? 0) - dt);
        }
      } else if (inSitIdx >= 0) {
        // Player sitting at back while working line rotates -> negative Harmony influence in small non-team breaks
        if (!isGroupRide && !isLargeTeamPeloton && workingQueue.length >= 1) {
          harmonyDeltaFromPlayer -= 0.45 * dt;
        }
      }
    }
  }

  // 6. Step active PULLING rider (`workingQueue[0]`) and check rotation completion
  activeLeader = workingQueue[0] ? riderById.get(workingQueue[0]) : undefined;
  if (activeLeader) {
    if (pState.activePullerId !== activeLeader.id) {
      pState.activePullerId = activeLeader.id;
      pState.phaseTimer = 0;
    }
    pState.phase = 'pulling';
    pState.phaseTimer += dt;

    const targetPullDur =
      mode === 'THROUGH_AND_OFF'
        ? THROUGH_AND_OFF_MAX_PULL_SEC
        : computeSinglePacelinePullDurationSec({
            workerCount: totalActiveWorkers,
            harmony,
            isGroupRide,
            groupRidePullDurationSec,
          });
    pState.pullDuration = targetPullDur;

    // Evaluate whether active PULLING rider should swing off right now
    const canRotate = !isNeutralized && workingQueue.length >= 2;
    let shouldRotateNow = false;

    if (canRotate) {
      const wRatio =
        activeLeader.wPrimeMax > 0 ? activeLeader.wPrimeBal / activeLeader.wPrimeMax : 1.0;

      if (mode === 'THROUGH_AND_OFF') {
        const prevLeader = pState.prevLeaderId ? riderById.get(pState.prevLeaderId) : undefined;
        const clearedPrevLeader =
          prevLeader !== undefined &&
          prevLeader.id !== activeLeader.id &&
          activeLeader.distance >= prevLeader.distance + THROUGH_AND_OFF_CLEAR_DIST_M;

        if (
          (pState.phaseTimer >= THROUGH_AND_OFF_MIN_PULL_SEC && clearedPrevLeader) ||
          pState.phaseTimer >= THROUGH_AND_OFF_MAX_PULL_SEC ||
          (wRatio < 0.12 && pState.phaseTimer >= 1.2)
        ) {
          // For human player in THROUGH_AND_OFF, let player pull until they hit max pull or manually press [O] / ease
          if (!activeLeader.isPlayer || pState.phaseTimer >= THROUGH_AND_OFF_MAX_PULL_SEC + 1.5) {
            shouldRotateNow = true;
          }
        }
      } else {
        // SINGLE_PACELINE: rotate at pullDuration (10-25s) or short-term W' exertion threshold
        const hitDuration = pState.phaseTimer >= targetPullDur;
        const hitExertion =
          !activeLeader.isPlayer &&
          ((wRatio < 0.14 && pState.phaseTimer >= 4.0) ||
            (isGroupRide && wRatio < 0.08 && pState.phaseTimer >= 2.0));
        if (hitDuration || hitExertion) {
          shouldRotateNow = true;
        }
      }
    }

    if (shouldRotateNow) {
      newlyRotatedId = activeLeader.id;
      activeLeader =
        atomicRotateFrontPullerOff({
          pState,
          outgoingRider: activeLeader,
          riderById,
          harmony,
          mode,
          isGroupRide,
          groupRidePullDurationSec,
          groupTargetSpeedMps,
        }) ?? undefined;
    }
  }

  // 7. Step all dropping riders (`SWINGING_OFF` -> `DRIFTING_BACK` -> `REJOINING` -> `DRAFTING`)
  let anyRejoining = false;
  for (let i = droppingIds.length - 1; i >= 0; i--) {
    const id = droppingIds[i];
    const r = riderById.get(id);
    if (!r) {
      droppingIds.splice(i, 1);
      continue;
    }

    r.rotatingTimer = (r.rotatingTimer ?? 0) + dt;
    const laneM = getRiderLateralM(r);
    const slotTargetId = computeDropSlotTargetId(workingQueue, r, sitInQueue, riderById);
    const slotTarget = slotTargetId ? riderById.get(slotTargetId) ?? null : null;

    const isClimb = (r.currentGradient || 0) >= COORDINATOR_CLIMB_GRADIENT;
    const dropSpeedRatio = isClimb
      ? CLIMB_DROP_SPEED_RATIO
      : mode === 'THROUGH_AND_OFF'
      ? THROUGH_AND_OFF_DROP_SPEED_RATIO
      : SINGLE_PACELINE_DROP_SPEED_RATIO;

    const currentState: RiderPacelineState = isCoordinatorDroppingState(r.pacelineState)
      ? r.pacelineState!
      : 'SWINGING_OFF';

    // Longitudinal clearance behind the last working rider (ignoring sitInQueue unless fallback!)
    const clearThresholdDist = slotTarget
      ? slotTarget.distance - BIKE_LENGTH
      : r.distance + 1.0;
    const hasClearedWorkingTail = !slotTarget || r.distance <= clearThresholdDist;
    const emergencyTimedOut = (r.rotatingTimer ?? 0) >= EMERGENCY_DROP_TIMEOUT_SEC;

    const completeDropSlotIn = () => {
      droppingIds.splice(i, 1);
      const returnToSitIn =
        (isLargeTeamPeloton || groupRiders.length >= 7) &&
        r.isPlayer &&
        r.targetRole === 'draft' &&
        ctx.playerTeamOrder !== 'work' &&
        !isGroupRide;
      r.pacelineAheadCrackedSec = 0;
      r.rotatingTimer = 0;
      r.playerRotateOffTimer = 0;
      if (r.isPlayer) {
        r.pacelinePlayerDeclinedPulls = 0;
        if (!r.isTrainerControlled && slotTarget) {
          r.speed = Math.max(r.speed, slotTarget.speed);
        }
        r.recentSpeech = 'Slotted behind rotation!';
        r.recentSpeechTimer = 2.0;
      }
      if (returnToSitIn) {
        if (!sitInQueue.includes(r.id)) sitInQueue.push(r.id);
        const sIdx = sitInQueue.indexOf(r.id);
        r.pacelineQueueType = 'sit-in';
        r.pacelineQueueIndex = sIdx;
        r.pacelineFollowRiderId =
          sIdx > 0
            ? sitInQueue[sIdx - 1]
            : workingQueue.length > 0
            ? workingQueue[workingQueue.length - 1]
            : null;
        r.pacelineTargetSpeedMps = groupTargetSpeedMps;
        syncLegacyPacelineFields(r, 'SITTING_IN', workingLaneM, dropSide, null);
      } else {
        const insertIdx =
          slotTargetId && workingQueue.includes(slotTargetId)
            ? workingQueue.indexOf(slotTargetId) + 1
            : workingQueue.length;
        workingQueue.splice(insertIdx, 0, r.id);
        const followId = insertIdx > 0 ? workingQueue[insertIdx - 1] : null;
        r.pacelineQueueType = 'working';
        r.pacelineQueueIndex = insertIdx;
        r.pacelineFollowRiderId = followId;
        r.pacelineTargetSpeedMps = groupTargetSpeedMps;
        syncLegacyPacelineFields(
          r,
          insertIdx === 0 ? 'PULLING' : 'DRAFTING',
          workingLaneM,
          dropSide,
          null
        );
      }
    };

    // Auto-swing wide, ease speed (with anti-drop floor), and slot in smoothly for non-trainer human players
    if (r.isPlayer && !r.isTrainerControlled && dt > 0 && slotTarget) {
      const dropRefSpeed = isClimb
        ? Math.min(slotTarget.speed, groupTargetSpeedMps)
        : groupTargetSpeedMps;
      const targetSpd = hasClearedWorkingTail
        ? Math.max(groupTargetSpeedMps, slotTarget.speed)
        : Math.max(
            isClimb ? slotTarget.speed - 0.55 : slotTarget.speed - 1.8,
            dropRefSpeed * dropSpeedRatio
          );
      const speedAlpha = Math.min(1, dt * (hasClearedWorkingTail ? 4.0 : 2.6));
      r.speed = r.speed + (targetSpd - r.speed) * speedAlpha;
    }

    const alignedInWorkingLaneNow =
      Math.abs(laneM - workingLaneM) <= 0.34 || (r.rotatingTimer ?? 0) >= EMERGENCY_DROP_TIMEOUT_SEC;
    const clearBehindTailByMargin =
      slotTarget !== null && r.distance <= slotTarget.distance - BIKE_LENGTH;
    const speedMatchedNow =
      r.speed >= groupTargetSpeedMps * 0.92 ||
      (r.isPlayer && clearBehindTailByMargin) ||
      (r.rotatingTimer ?? 0) >= 3.5;

    if (currentState === 'SWINGING_OFF') {
      const reachedDropLane =
        Math.abs(laneM - dropBackLaneM) <= 0.35 || (r.rotatingTimer ?? 0) >= 1.1;

      if (
        (hasClearedWorkingTail && (alignedInWorkingLaneNow || (r.isPlayer && clearBehindTailByMargin)) && speedMatchedNow) ||
        emergencyTimedOut
      ) {
        completeDropSlotIn();
      } else if (hasClearedWorkingTail) {
        // Already cleared the working tail -> go straight to REJOINING
        anyRejoining = true;
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = slotTargetId;
        r.pacelineTargetSpeedMps = groupTargetSpeedMps;
        syncLegacyPacelineFields(r, 'REJOINING', workingLaneM, dropSide, slotTargetId);
      } else if (reachedDropLane) {
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = slotTargetId;
        r.pacelineTargetSpeedMps = Math.max(3.0, groupTargetSpeedMps * dropSpeedRatio);
        syncLegacyPacelineFields(r, 'DRIFTING_BACK', dropBackLaneM, dropSide, slotTargetId);
      } else {
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = slotTargetId;
        r.pacelineTargetSpeedMps = Math.max(3.0, groupTargetSpeedMps * dropSpeedRatio);
        syncLegacyPacelineFields(r, 'SWINGING_OFF', dropBackLaneM, dropSide, slotTargetId);
      }
    } else if (currentState === 'DRIFTING_BACK') {
      if (
        (hasClearedWorkingTail && (alignedInWorkingLaneNow || (r.isPlayer && clearBehindTailByMargin)) && speedMatchedNow) ||
        emergencyTimedOut
      ) {
        completeDropSlotIn();
      } else if (hasClearedWorkingTail) {
        anyRejoining = true;
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = slotTargetId;
        r.pacelineTargetSpeedMps = groupTargetSpeedMps;
        syncLegacyPacelineFields(r, 'REJOINING', workingLaneM, dropSide, slotTargetId);
      } else {
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        r.pacelineFollowRiderId = slotTargetId;
        r.pacelineTargetSpeedMps = Math.max(3.0, groupTargetSpeedMps * dropSpeedRatio);
        syncLegacyPacelineFields(r, 'DRIFTING_BACK', dropBackLaneM, dropSide, slotTargetId);
      }
    } else {
      // REJOINING: accelerate smoothly back to groupTargetSpeedMps and steer into workingLaneM at tail of workingQueue
      anyRejoining = true;
      const gapBehindTail = slotTarget ? slotTarget.distance - r.distance : BIKE_LENGTH + 0.5;
      const catchBoost =
        gapBehindTail > BIKE_LENGTH + 1.4
          ? Math.min(0.9, (gapBehindTail - (BIKE_LENGTH + 1.4)) * 0.25)
          : 0;
      r.pacelineTargetSpeedMps = groupTargetSpeedMps + catchBoost;
      r.pacelineFollowRiderId = slotTargetId;

      if ((alignedInWorkingLaneNow || (r.isPlayer && clearBehindTailByMargin)) && (speedMatchedNow || emergencyTimedOut)) {
        completeDropSlotIn();
      } else {
        r.pacelineQueueType = 'dropping';
        r.pacelineQueueIndex = -1;
        syncLegacyPacelineFields(r, 'REJOINING', workingLaneM, dropSide, slotTargetId);
      }
    }
  }
  pState.rejoiningActive = anyRejoining;

  // 8. Check cracked-ahead relief for DRAFTING riders (only after 2.5+ consecutive seconds!)
  for (let i = 1; i < workingQueue.length; i++) {
    const rider = riderById.get(workingQueue[i]);
    const ahead = riderById.get(workingQueue[i - 1]);
    if (!rider || !ahead) continue;

    const gap = ahead.distance - rider.distance;
    const aheadIsCracking =
      ahead.isBonked ||
      (ahead.speed < groupTargetSpeedMps - 1.15 &&
        gap < 3.4 &&
        rider.speed > ahead.speed + 0.30 &&
        !ahead.isPlayer);

    if (aheadIsCracking) {
      rider.pacelineAheadCrackedSec = (rider.pacelineAheadCrackedSec ?? 0) + dt;
      if (rider.pacelineAheadCrackedSec >= CRACKED_AHEAD_RELIEF_SEC) {
        // Demote cracked rider out of workingQueue into sitInQueue so the healthy drafter promotes cleanly
        const crackedId = workingQueue[i - 1];
        workingQueue.splice(i - 1, 1);
        if (!sitInQueue.includes(crackedId)) {
          sitInQueue.push(crackedId);
        }
        rider.pacelineAheadCrackedSec = 0;
        i = Math.max(0, i - 1);
      }
    } else {
      rider.pacelineAheadCrackedSec = Math.max(0, (rider.pacelineAheadCrackedSec ?? 0) - dt * 2.0);
    }
  }

  // 9. Assign final authoritative state, queue index, explicit wheel-ahead target, and straight still-air lane
  for (let i = 0; i < workingQueue.length; i++) {
    const r = riderById.get(workingQueue[i]);
    if (!r) continue;
    r.pacelineQueueType = 'working';
    r.pacelineQueueIndex = i;
    if (i === 0 && !isNeutralized) {
      r.pacelineFollowRiderId = null;
      r.pacelineTargetSpeedMps = groupTargetSpeedMps;
      syncLegacyPacelineFields(r, 'PULLING', workingLaneM, dropSide, null);
    } else {
      // Strictly follow workingQueue[i - 1] — NEVER a swinging-off or drifting-back rider!
      r.pacelineFollowRiderId = i > 0 ? workingQueue[i - 1] : null;
      r.pacelineTargetSpeedMps = groupTargetSpeedMps;
      syncLegacyPacelineFields(r, 'DRAFTING', workingLaneM, dropSide, null);
    }
  }

  const lastWorkingId = workingQueue.length > 0 ? workingQueue[workingQueue.length - 1] : null;
  for (let i = 0; i < sitInQueue.length; i++) {
    const r = riderById.get(sitInQueue[i]);
    if (!r) continue;
    r.pacelineQueueType = 'sit-in';
    r.pacelineQueueIndex = i;
    r.pacelineFollowRiderId = i === 0 ? lastWorkingId : sitInQueue[i - 1];
    r.pacelineTargetSpeedMps = groupTargetSpeedMps;
    syncLegacyPacelineFields(r, 'SITTING_IN', workingLaneM, dropSide, null);
  }

  // Keep legacy activePullerId and flat queue synced:
  // Active working + dropping riders first; in small non-peloton groups append AI sit-in slackers at the tail
  // so legacy queue-strip consumers see working riders ahead of slackers while keeping sit-in players & peloton pack excluded.
  if (workingQueue.length > 0) {
    pState.activePullerId = workingQueue[0];
  }
  const legacySmallGroupAiSit =
    !isGroupRide && !isLargeTeamPeloton && groupRiders.length <= 6
      ? sitInQueue.filter((id) => {
          const sr = riderById.get(id);
          return sr !== undefined && !sr.isPlayer;
        })
      : [];
  pState.queue = [...workingQueue, ...droppingIds, ...legacySmallGroupAiSit];

  return { harmonyDeltaFromPlayer, newlyRotatedId };
}

// ============================================================================
// Phase 1A: Race Formation Types, Classifier & Rider Partitioning
// ============================================================================

export type RaceFormationMode = 'SOLO' | 'RACE_PACELINE' | 'RACE_CHAINGANG' | 'PELOTON';

export type RaceFormationUrgency = 'cruise' | 'hard_chase' | 'full_gas';

export type RaceFormationPhase = 'pulling' | 'swinging_off';

export interface RaceFormationRiderInput {
  id: string;
  distanceMeters: number;
  speedMps: number;
  wPrimeRatio: number;
  isBonked: boolean;
  isRecoveringWPrime: boolean;
  role: string;
  willingness: 'pull' | 'slacker' | 'sit-in';
  isProtectedLeaderBehindDom?: boolean;
  hasTeammateAhead?: boolean;
  sprintTrainStatus?: string;
  chaseStatus?: string;
  manualHold?: boolean;
  isPlayer?: boolean;
  playerLaneSideDir?: number;
  playerHasSurgeIntent?: boolean;
}

export interface RaceFormationBuckets {
  readonly workingIds: readonly string[];
  readonly tailPocketIds: readonly string[];
  readonly detachedIds: readonly string[];
}

export interface RaceFormationClassificationContext {
  groupSize: number;
  workingCount: number;
  avgGradient: number;
  distToGoMeters: number;
  isNeutralized: boolean;
  hasSingleTeamDominantTrain: boolean;
}

export interface RaceFormationState {
  readonly mode: RaceFormationMode;
  readonly pendingMode: RaceFormationMode | null;
  readonly pendingModeSec: number;
  readonly gradeHoldSec: number;
  readonly workingIds: readonly string[];
  readonly tailPocketIds: readonly string[];
  readonly detachedIds: readonly string[];
  readonly activePullerId: string | null;
  readonly phase: RaceFormationPhase;
  readonly phaseTimerSec: number;
  readonly activePullDurationSec: number;
  readonly swingOffRiderId: string | null;
  readonly chaingangAdvancingIds: readonly string[];
  readonly chaingangRecoveringIds: readonly string[];
  readonly chaingangNoseTimerSec: number;
}

/** Stability hold (s) before promoting a 6-rider RACE_PACELINE into RACE_CHAINGANG. */
export const RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC = 5.0;

/** Sustained gradient threshold and hold (s) before exiting RACE_CHAINGANG onto climbs. */
export const RACE_FORMATION_CHAINGANG_GRADE_LIMIT = 0.045;
export const RACE_FORMATION_CHAINGANG_GRADE_HOLD_SEC = 2.0;

/** Minimum distance remaining (m) required for RACE_CHAINGANG cooperation. */
export const RACE_FORMATION_CHAINGANG_MIN_DIST_TO_GO_M = 3000;

/** Size hysteresis bounds for RACE_PACELINE / RACE_CHAINGANG / PELOTON transitions. */
export const RACE_FORMATION_CHAINGANG_MIN_SIZE = 6;
export const RACE_FORMATION_CHAINGANG_MAX_SIZE = 16;
export const RACE_FORMATION_CHAINGANG_EXIT_LOW_SIZE = 4;
export const RACE_FORMATION_CHAINGANG_EXIT_HIGH_SIZE = 19;
export const RACE_FORMATION_CHAINGANG_MIN_WORKERS = 4;
export const RACE_FORMATION_PELOTON_MIN_SIZE = 17;

/** Default pull duration (s) seeded into initial immutable formation state. */
export const RACE_FORMATION_DEFAULT_PULL_SEC = computeSinglePacelinePullDurationSec({
  workerCount: 4,
  harmony: 100,
  isGroupRide: false,
  groupRidePullDurationSec: 30,
});

const DETACHED_FORMATION_ROLES = new Set(['attack', 'bridge', 'follow-attack', 'sprint']);

/**
 * Creates a clean initial immutable RaceFormationState (defaults to SOLO).
 */
export function createInitialRaceFormationState(): RaceFormationState {
  return {
    mode: 'SOLO',
    pendingMode: null,
    pendingModeSec: 0,
    gradeHoldSec: 0,
    workingIds: [],
    tailPocketIds: [],
    detachedIds: [],
    activePullerId: null,
    phase: 'pulling',
    phaseTimerSec: 0,
    activePullDurationSec: RACE_FORMATION_DEFAULT_PULL_SEC,
    swingOffRiderId: null,
    chaingangAdvancingIds: [],
    chaingangRecoveringIds: [],
    chaingangNoseTimerSec: 0,
  };
}

/**
 * Partitions group riders into 3 mutually exclusive buckets:
 *  - `detachedIds`: attackers, bridgers, sprinters, train/chase riders, manual holds, or maneuvering players
 *  - `tailPocketIds`: sit-in riders, protected leaders behind their dom, riders with teammates ahead, bonked/recovering
 *  - `workingIds`: remaining willing riders ordered front-to-back by distance
 */
export function partitionRaceFormationRiders(
  riders: readonly RaceFormationRiderInput[]
): RaceFormationBuckets {
  const sorted = [...riders].sort((a, b) => {
    const distDiff = b.distanceMeters - a.distanceMeters;
    if (distDiff !== 0) return distDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const workingIds: string[] = [];
  const tailPocketIds: string[] = [];
  const detachedIds: string[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    const hasActiveSprintTrain = Boolean(r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE');
    const hasActiveChase = Boolean(r.chaseStatus && r.chaseStatus !== 'IDLE');
    const playerManeuvering = Boolean(
      r.isPlayer && ((r.playerLaneSideDir ?? 0) !== 0 || r.playerHasSurgeIntent === true)
    );

    if (
      DETACHED_FORMATION_ROLES.has(r.role) ||
      hasActiveSprintTrain ||
      hasActiveChase ||
      r.manualHold === true ||
      playerManeuvering
    ) {
      detachedIds.push(r.id);
      continue;
    }

    if (
      r.willingness === 'sit-in' ||
      r.isProtectedLeaderBehindDom === true ||
      r.hasTeammateAhead === true ||
      r.isBonked === true ||
      r.isRecoveringWPrime === true
    ) {
      tailPocketIds.push(r.id);
      continue;
    }

    workingIds.push(r.id);
  }

  return { workingIds, tailPocketIds, detachedIds };
}

/**
 * Classifies the group's RaceFormationMode with size, grade, and promotion hysteresis.
 * Pure & immutable: returns a new RaceFormationState with updated mode/pending/grade timers.
 */
export function classifyRaceFormationMode(
  prevState: RaceFormationState,
  context: RaceFormationClassificationContext,
  dtSeconds: number
): RaceFormationState {
  const dt = Math.max(0, Number.isFinite(dtSeconds) ? dtSeconds : 0);
  const {
    groupSize,
    workingCount,
    avgGradient,
    distToGoMeters,
    isNeutralized,
    hasSingleTeamDominantTrain,
  } = context;

  const update = (
    mode: RaceFormationMode,
    pendingMode: RaceFormationMode | null,
    pendingModeSec: number,
    gradeHoldSec: number
  ): RaceFormationState => {
    if (
      prevState.mode === mode &&
      prevState.pendingMode === pendingMode &&
      prevState.pendingModeSec === pendingModeSec &&
      prevState.gradeHoldSec === gradeHoldSec
    ) {
      return prevState;
    }
    return {
      ...prevState,
      mode,
      pendingMode,
      pendingModeSec,
      gradeHoldSec,
    };
  };

  // SOLO: 0 or 1 riders
  if (groupSize <= 1) {
    return update('SOLO', null, 0, 0);
  }

  const isSteepGrade = avgGradient >= RACE_FORMATION_CHAINGANG_GRADE_LIMIT;
  const nextGradeHoldSec = isSteepGrade ? prevState.gradeHoldSec + dt : 0;
  const hasChaingangBaseConditions =
    workingCount >= RACE_FORMATION_CHAINGANG_MIN_WORKERS &&
    distToGoMeters > RACE_FORMATION_CHAINGANG_MIN_DIST_TO_GO_M &&
    !isNeutralized &&
    !hasSingleTeamDominantTrain;

  // Hard exit above the active-Chaingang hysteresis band (19+)
  if (groupSize >= RACE_FORMATION_CHAINGANG_EXIT_HIGH_SIZE) {
    return update('PELOTON', null, 0, nextGradeHoldSec);
  }

  // Active RACE_CHAINGANG hysteresis retention rules
  if (prevState.mode === 'RACE_CHAINGANG') {
    if (groupSize <= RACE_FORMATION_CHAINGANG_EXIT_LOW_SIZE || workingCount < RACE_FORMATION_CHAINGANG_MIN_WORKERS) {
      return update('RACE_PACELINE', null, 0, nextGradeHoldSec);
    }

    const gradeForcedExit = isSteepGrade && nextGradeHoldSec >= RACE_FORMATION_CHAINGANG_GRADE_HOLD_SEC;
    if (!hasChaingangBaseConditions || gradeForcedExit) {
      const fallbackMode: RaceFormationMode =
        groupSize >= RACE_FORMATION_PELOTON_MIN_SIZE ||
        (distToGoMeters <= RACE_FORMATION_CHAINGANG_MIN_DIST_TO_GO_M &&
          groupSize >= RACE_FORMATION_CHAINGANG_MIN_SIZE)
          ? 'PELOTON'
          : 'RACE_PACELINE';
      return update(fallbackMode, null, 0, nextGradeHoldSec);
    }

    // Stays in RACE_CHAINGANG across sizes 5..18 (including 17-18 hysteresis band)
    return update('RACE_CHAINGANG', null, 0, nextGradeHoldSec);
  }

  // Outside active RACE_CHAINGANG, 17+ is always PELOTON
  if (groupSize >= RACE_FORMATION_PELOTON_MIN_SIZE) {
    return update('PELOTON', null, 0, nextGradeHoldSec);
  }

  // 2..5 riders are always RACE_PACELINE
  if (groupSize < RACE_FORMATION_CHAINGANG_MIN_SIZE) {
    return update('RACE_PACELINE', null, 0, nextGradeHoldSec);
  }

  // 6..16 riders: check RACE_CHAINGANG eligibility
  const canEnterChaingang = hasChaingangBaseConditions && !isSteepGrade;
  if (!canEnterChaingang) {
    const fallbackMode: RaceFormationMode =
      distToGoMeters <= RACE_FORMATION_CHAINGANG_MIN_DIST_TO_GO_M ? 'PELOTON' : 'RACE_PACELINE';
    return update(fallbackMode, null, 0, nextGradeHoldSec);
  }

  // From RACE_PACELINE at exactly 6 riders, require 5.0s stability before promoting to RACE_CHAINGANG
  if (prevState.mode === 'RACE_PACELINE' && groupSize === RACE_FORMATION_CHAINGANG_MIN_SIZE) {
    const nextPendingSec = prevState.pendingMode === 'RACE_CHAINGANG' ? prevState.pendingModeSec + dt : dt;
    if (nextPendingSec >= RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC) {
      return update('RACE_CHAINGANG', null, 0, nextGradeHoldSec);
    }
    return update('RACE_PACELINE', 'RACE_CHAINGANG', nextPendingSec, nextGradeHoldSec);
  }

  return update('RACE_CHAINGANG', null, 0, nextGradeHoldSec);
}

/**
 * Reconciles membership changes in place without resetting queue order or pull timing.
 *  - Prunes departed, detached, or tail-pocketed riders from `workingIds` in place.
 *  - Promotes the next working rider immediately if `activePullerId` leaves `workingIds`.
 *  - Appends newly bridged working riders to the rear of `workingIds` and the advancing chaingang lane.
 */
export function reconcileRaceFormationMembers(
  prevState: RaceFormationState,
  buckets: RaceFormationBuckets
): RaceFormationState {
  const incomingWorkingSet = new Set(buckets.workingIds);

  // Preserve existing queue order; prune departed/detached riders in place
  const keptWorking: string[] = [];
  const keptWorkingSet = new Set<string>();
  for (let i = 0; i < prevState.workingIds.length; i++) {
    const id = prevState.workingIds[i];
    if (incomingWorkingSet.has(id) && !keptWorkingSet.has(id)) {
      keptWorking.push(id);
      keptWorkingSet.add(id);
    }
  }

  // Append newly bridged working riders to the rear without resetting rotation
  const nextWorkingIds = [...keptWorking];
  for (let i = 0; i < buckets.workingIds.length; i++) {
    const id = buckets.workingIds[i];
    if (!keptWorkingSet.has(id)) {
      nextWorkingIds.push(id);
      keptWorkingSet.add(id);
    }
  }

  // Preserve activePullerId and phaseTimerSec when active puller stays in workingIds;
  // promote next working rider immediately if active puller leaves.
  const pullerStillWorking =
    prevState.activePullerId !== null && incomingWorkingSet.has(prevState.activePullerId);
  const nextActivePullerId = pullerStillWorking
    ? prevState.activePullerId
    : (nextWorkingIds[0] ?? null);

  let nextPhase: RaceFormationPhase = prevState.phase;
  let nextPhaseTimerSec = prevState.phaseTimerSec;
  let nextSwingOffRiderId: string | null =
    prevState.swingOffRiderId !== null && incomingWorkingSet.has(prevState.swingOffRiderId)
      ? prevState.swingOffRiderId
      : null;

  if (!pullerStillWorking) {
    nextPhase = 'pulling';
    nextPhaseTimerSec = 0;
    if (nextActivePullerId === null) {
      nextSwingOffRiderId = null;
    }
  } else if (nextPhase === 'swinging_off' && nextSwingOffRiderId === null) {
    nextPhase = 'pulling';
  }

  // Reconcile Chaingang advancing/recovering lanes in place, preserving order
  const seenCg = new Set<string>();
  const nextAdvancingIds: string[] = [];
  for (let i = 0; i < prevState.chaingangAdvancingIds.length; i++) {
    const id = prevState.chaingangAdvancingIds[i];
    if (incomingWorkingSet.has(id) && !seenCg.has(id)) {
      nextAdvancingIds.push(id);
      seenCg.add(id);
    }
  }
  const nextRecoveringIds: string[] = [];
  for (let i = 0; i < prevState.chaingangRecoveringIds.length; i++) {
    const id = prevState.chaingangRecoveringIds[i];
    if (incomingWorkingSet.has(id) && !seenCg.has(id)) {
      nextRecoveringIds.push(id);
      seenCg.add(id);
    }
  }
  for (let i = 0; i < nextWorkingIds.length; i++) {
    const id = nextWorkingIds[i];
    if (!seenCg.has(id)) {
      nextAdvancingIds.push(id);
      seenCg.add(id);
    }
  }

  const prevAdvFront = prevState.chaingangAdvancingIds[0] ?? null;
  const nextAdvFront = nextAdvancingIds[0] ?? null;
  const nextChaingangNoseTimerSec =
    nextAdvFront !== null && nextAdvFront === prevAdvFront ? prevState.chaingangNoseTimerSec : 0;

  return {
    ...prevState,
    workingIds: nextWorkingIds,
    tailPocketIds: [...buckets.tailPocketIds],
    detachedIds: [...buckets.detachedIds],
    activePullerId: nextActivePullerId,
    phase: nextPhase,
    phaseTimerSec: nextPhaseTimerSec,
    swingOffRiderId: nextSwingOffRiderId,
    chaingangAdvancingIds: nextAdvancingIds,
    chaingangRecoveringIds: nextRecoveringIds,
    chaingangNoseTimerSec: nextChaingangNoseTimerSec,
  };
}

// ============================================================================
// Phase 1B: Dynamic Pull Duration & Race Formation Stepper
// ============================================================================

/** Short token pull duration (s) for slacker/wheelsucker riders taking a courtesy turn. */
export const SLACKER_TOKEN_PULL_DURATION_SEC = 3.0;

/** W' ratio below which a working rider immediately peels off early (<= 3s). */
export const RACE_FORMATION_EARLY_PEEL_W_PRIME_RATIO = 0.20;

/** Minimum pull duration floor (s) for willing workers under W' fatigue scaling. */
export const RACE_FORMATION_MIN_WORKER_PULL_SEC = 8.0;

/** Pull duration multiplier and hard cap (s) on climbs (>= 4.5% gradient). */
export const RACE_FORMATION_CLIMB_PULL_MULT = 1.25;
export const RACE_FORMATION_MAX_PULL_SEC = 45.0;

/** Single-file RACE_PACELINE lane geometry and speed delta. */
export const RACE_PACELINE_ADVANCING_LANE_M = 0.0;
export const RACE_PACELINE_DROP_LANE_M = -1.15;
export const RACE_PACELINE_DROP_SPEED_DELTA_MPS = -0.55;
export const RACE_PACELINE_REJOIN_CLEARANCE_M = 0.5;

/** Two-lane RACE_CHAINGANG geometry, nose turn bounds, and wheel-clearance thresholds. */
export const RACE_CHAINGANG_ADVANCING_LANE_M = 0.55;
export const RACE_CHAINGANG_RECOVERING_LANE_M = -0.55;
export const RACE_CHAINGANG_MIN_NOSE_SEC = 1.0;
export const RACE_CHAINGANG_CLEAR_WHEEL_M = BIKE_LENGTH * 0.5;
export const RACE_CHAINGANG_REJOIN_GAP_M = 1.5;

export interface RaceFormationPullDurationContext {
  urgency: RaceFormationUrgency;
  workingCount: number;
  avgGradient: number;
}

export type RaceFormationDirectivePhase =
  | 'pulling'
  | 'drafting'
  | 'swinging_off'
  | 'chaingang_advancing'
  | 'chaingang_recovering'
  | 'tail_draft'
  | 'detached'
  | 'peloton'
  | 'solo';

export interface RaceFormationRiderDirective {
  readonly riderId: string;
  readonly phase: RaceFormationDirectivePhase;
  readonly targetLaneOffsetM: number | null;
  readonly followRiderId: string | null;
  readonly speedDeltaMps: number;
}

export type RaceFormationPlayerCue = 'PULL' | 'ROTATE' | 'HOLD_WHEEL' | 'SIT_ON' | null;

export interface RaceFormationHudSummary {
  readonly mode: RaceFormationMode;
  readonly workingCount: number;
  readonly tailPocketCount: number;
  readonly activePullerId: string | null;
  readonly pullRemainingSec: number;
  readonly pullDurationSec: number;
  readonly playerCue: RaceFormationPlayerCue;
}

export interface RaceFormationStepContext {
  urgency: RaceFormationUrgency;
  avgGradient: number;
  distToGoMeters: number;
  isNeutralized: boolean;
  hasSingleTeamDominantTrain: boolean;
}

export interface RaceFormationStepResult {
  readonly state: RaceFormationState;
  readonly directivesByRiderId: Record<string, RaceFormationRiderDirective>;
  readonly hudSummary: RaceFormationHudSummary;
}

function getChaingangSpeedDeltaMps(urgency: RaceFormationUrgency): number {
  if (urgency === 'full_gas') return 0.45;
  if (urgency === 'hard_chase') return 0.40;
  return 0.35;
}

function getChaingangMaxNoseSec(urgency: RaceFormationUrgency): number {
  if (urgency === 'full_gas') return 4.0;
  if (urgency === 'hard_chase') return 6.0;
  return 8.0;
}

/**
 * Computes dynamic pull duration (s) for a working rider based on urgency, group worker count,
 * climb gradient scaling, W' fatigue, bonk state, and slacker willingness.
 */
export function computeDynamicPullDurationSec(
  rider: Pick<RaceFormationRiderInput, 'willingness' | 'wPrimeRatio' | 'isBonked'>,
  context: RaceFormationPullDurationContext
): number {
  if (rider.willingness === 'slacker') {
    return SLACKER_TOKEN_PULL_DURATION_SEC;
  }

  if (rider.isBonked || rider.wPrimeRatio < RACE_FORMATION_EARLY_PEEL_W_PRIME_RATIO) {
    return SLACKER_TOKEN_PULL_DURATION_SEC;
  }

  let baseSec: number;
  if (context.urgency === 'full_gas') {
    baseSec = clamp(12.0, 10.0, 15.0);
  } else if (context.urgency === 'hard_chase') {
    baseSec = clamp(18.0, 15.0, 22.0);
  } else {
    baseSec = context.workingCount <= 3 ? 34.0 : 28.0;
  }

  if (context.avgGradient >= RACE_FORMATION_CHAINGANG_GRADE_LIMIT) {
    baseSec = Math.min(RACE_FORMATION_MAX_PULL_SEC, baseSec * RACE_FORMATION_CLIMB_PULL_MULT);
  }

  let wPrimeScale = 1.0;
  if (rider.wPrimeRatio < 0.70) {
    const t = clamp((rider.wPrimeRatio - 0.25) / (0.70 - 0.25), 0, 1);
    wPrimeScale = 0.45 + 0.55 * t;
  }

  return Math.min(
    RACE_FORMATION_MAX_PULL_SEC,
    Math.max(RACE_FORMATION_MIN_WORKER_PULL_SEC, baseSec * wPrimeScale)
  );
}

/**
 * Pure, immutable per-tick stepper for dynamic race group formations:
 *  - `SOLO` / `PELOTON`: no conveyor lock; tail pocket drafts cleanly behind working riders
 *  - `RACE_PACELINE`: still-air single-file rotation with locked followers during `swinging_off`
 *  - `RACE_CHAINGANG`: two-lane through-and-off conveyor with urgency-scaled speed deltas
 */
export function stepRaceFormation(
  prevState: RaceFormationState,
  riders: readonly RaceFormationRiderInput[],
  context: RaceFormationStepContext,
  dtSeconds: number
): RaceFormationStepResult {
  const dt = Math.max(0, Number.isFinite(dtSeconds) ? dtSeconds : 0);
  const riderById = new Map<string, RaceFormationRiderInput>();
  for (let i = 0; i < riders.length; i++) {
    riderById.set(riders[i].id, riders[i]);
  }

  const buckets = partitionRaceFormationRiders(riders);
  const classified = classifyRaceFormationMode(
    prevState,
    {
      groupSize: riders.length,
      workingCount: buckets.workingIds.length,
      avgGradient: context.avgGradient,
      distToGoMeters: context.distToGoMeters,
      isNeutralized: context.isNeutralized,
      hasSingleTeamDominantTrain: context.hasSingleTeamDominantTrain,
    },
    dt
  );
  const reconciled = reconcileRaceFormationMembers(classified, buckets);

  const mode = reconciled.mode;
  const modeChanged = prevState.mode !== mode;
  let workingIds = [...reconciled.workingIds];
  const tailPocketIds = [...reconciled.tailPocketIds];
  const detachedIds = [...reconciled.detachedIds];

  let activePullerId = reconciled.activePullerId;
  let phase: RaceFormationPhase = reconciled.phase;
  let phaseTimerSec = reconciled.phaseTimerSec;
  let activePullDurationSec = reconciled.activePullDurationSec;
  let swingOffRiderId = reconciled.swingOffRiderId;
  let advIds = [...reconciled.chaingangAdvancingIds];
  let recIds = [...reconciled.chaingangRecoveringIds];
  let chaingangNoseTimerSec = reconciled.chaingangNoseTimerSec;

  const directivesByRiderId: Record<string, RaceFormationRiderDirective> = {};

  // Detached riders always opt out of formation steering and speed matching
  for (let i = 0; i < detachedIds.length; i++) {
    const id = detachedIds[i];
    directivesByRiderId[id] = {
      riderId: id,
      phase: 'detached',
      targetLaneOffsetM: null,
      followRiderId: null,
      speedDeltaMps: 0,
    };
  }

  let tailAnchorId: string | null = null;

  if (mode === 'RACE_PACELINE') {
    if (modeChanged) {
      phase = 'pulling';
      phaseTimerSec = 0;
      swingOffRiderId = null;
      activePullerId = workingIds[0] ?? null;
      chaingangNoseTimerSec = 0;
    }

    if (workingIds.length < 2) {
      phase = 'pulling';
      phaseTimerSec = 0;
      swingOffRiderId = null;
      activePullerId = workingIds[0] ?? null;
      const soloWorker = activePullerId ? riderById.get(activePullerId) : undefined;
      activePullDurationSec = soloWorker
        ? computeDynamicPullDurationSec(soloWorker, {
            urgency: context.urgency,
            workingCount: workingIds.length,
            avgGradient: context.avgGradient,
          })
        : RACE_FORMATION_DEFAULT_PULL_SEC;

      if (activePullerId) {
        directivesByRiderId[activePullerId] = {
          riderId: activePullerId,
          phase: 'pulling',
          targetLaneOffsetM: RACE_PACELINE_ADVANCING_LANE_M,
          followRiderId: null,
          speedDeltaMps: 0,
        };
        tailAnchorId = activePullerId;
      }
    } else {
      // Check if an active swinging-off rider has dropped behind the rear of the in-line working group
      if (phase === 'swinging_off' && swingOffRiderId !== null) {
        const inLineCheck = workingIds.filter((id) => id !== swingOffRiderId);
        const rearInLineId = inLineCheck[inLineCheck.length - 1] ?? null;
        const rearInLine = rearInLineId ? riderById.get(rearInLineId) : undefined;
        const swingRider = riderById.get(swingOffRiderId);

        if (
          !swingRider ||
          !rearInLine ||
          swingRider.distanceMeters <= rearInLine.distanceMeters - RACE_PACELINE_REJOIN_CLEARANCE_M
        ) {
          // Rejoin cleanly at the back of workingIds
          workingIds = swingOffRiderId && workingIds.includes(swingOffRiderId)
            ? [...inLineCheck, swingOffRiderId]
            : inLineCheck;
          swingOffRiderId = null;
          phase = 'pulling';
        }
      }

      // Compute active pull duration for current puller and advance timer
      const currentPuller = activePullerId ? riderById.get(activePullerId) : undefined;
      if (currentPuller) {
        activePullDurationSec = computeDynamicPullDurationSec(currentPuller, {
          urgency: context.urgency,
          workingCount: workingIds.length,
          avgGradient: context.avgGradient,
        });
      }
      phaseTimerSec += dt;

      // Initiate rotation when pull duration completes or W'/bonk triggers early peel-off
      const shouldRotate =
        phase === 'pulling' &&
        swingOffRiderId === null &&
        currentPuller !== undefined &&
        (phaseTimerSec >= activePullDurationSec ||
          currentPuller.isBonked ||
          currentPuller.wPrimeRatio < RACE_FORMATION_EARLY_PEEL_W_PRIME_RATIO);

      if (shouldRotate && currentPuller) {
        const remaining = workingIds.filter((id) => id !== currentPuller.id);
        if (remaining.length > 0) {
          workingIds = [...remaining, currentPuller.id];
          swingOffRiderId = currentPuller.id;
          activePullerId = remaining[0];
          phase = 'swinging_off';
          phaseTimerSec = 0;

          const promotedPuller = riderById.get(activePullerId);
          if (promotedPuller) {
            activePullDurationSec = computeDynamicPullDurationSec(promotedPuller, {
              urgency: context.urgency,
              workingCount: workingIds.length,
              avgGradient: context.avgGradient,
            });
          }
        }
      }

      // Strict still-air follower rule: all in-line working riders stay locked on offset 0, speedDelta 0
      const inLineWorkingIds =
        swingOffRiderId !== null ? workingIds.filter((id) => id !== swingOffRiderId) : workingIds;

      for (let i = 0; i < inLineWorkingIds.length; i++) {
        const id = inLineWorkingIds[i];
        directivesByRiderId[id] = {
          riderId: id,
          phase: i === 0 ? 'pulling' : 'drafting',
          targetLaneOffsetM: RACE_PACELINE_ADVANCING_LANE_M,
          followRiderId: i === 0 ? null : inLineWorkingIds[i - 1],
          speedDeltaMps: 0,
        };
      }

      const rearInLineId = inLineWorkingIds[inLineWorkingIds.length - 1] ?? null;
      tailAnchorId = rearInLineId;

      if (swingOffRiderId !== null) {
        directivesByRiderId[swingOffRiderId] = {
          riderId: swingOffRiderId,
          phase: 'swinging_off',
          targetLaneOffsetM: RACE_PACELINE_DROP_LANE_M,
          followRiderId: rearInLineId,
          speedDeltaMps: RACE_PACELINE_DROP_SPEED_DELTA_MPS,
        };
      }
    }
  } else if (mode === 'RACE_CHAINGANG') {
    const speedDelta = getChaingangSpeedDeltaMps(context.urgency);
    const maxNoseSec = getChaingangMaxNoseSec(context.urgency);

    // Seed an immediate two-lane conveyor split when first entering RACE_CHAINGANG
    if (modeChanged && workingIds.length >= 2) {
      const splitIdx = Math.ceil(workingIds.length / 2);
      advIds = workingIds.slice(0, splitIdx);
      recIds = workingIds.slice(splitIdx);
      chaingangNoseTimerSec = 0;
    }

    if (advIds.length === 0 && recIds.length > 0) {
      const promoted = recIds.pop()!;
      advIds.push(promoted);
      chaingangNoseTimerSec = 0;
    }

    // Advance nose timer and rotate front advancing rider into recovering line
    chaingangNoseTimerSec += dt;
    const advFront = advIds[0] ? riderById.get(advIds[0]) : undefined;
    const advSecond = advIds[1] ? riderById.get(advIds[1]) : undefined;
    if (advIds.length >= 2 && advFront) {
      const earlyPeel = advFront.isBonked || advFront.wPrimeRatio < RACE_FORMATION_EARLY_PEEL_W_PRIME_RATIO;
      const clearedNext =
        advSecond !== undefined &&
        chaingangNoseTimerSec >= RACE_CHAINGANG_MIN_NOSE_SEC &&
        advFront.distanceMeters - advSecond.distanceMeters >= BIKE_LENGTH + RACE_CHAINGANG_CLEAR_WHEEL_M;
      if (earlyPeel || clearedNext || chaingangNoseTimerSec >= maxNoseSec) {
        const peeledId = advIds.shift()!;
        recIds.unshift(peeledId);
        chaingangNoseTimerSec = 0;
      }
    }

    // Cycle tail of recovering line back onto the rear of advancing line
    if (recIds.length > 0 && advIds.length > 0) {
      const recTailId = recIds[recIds.length - 1];
      const advTailId = advIds[advIds.length - 1];
      const recTail = riderById.get(recTailId);
      const advTail = riderById.get(advTailId);
      if (
        recTail &&
        advTail &&
        recTail.distanceMeters - advTail.distanceMeters <= RACE_CHAINGANG_REJOIN_GAP_M
      ) {
        recIds.pop();
        advIds.push(recTailId);
      }
    }

    for (let i = 0; i < advIds.length; i++) {
      const id = advIds[i];
      directivesByRiderId[id] = {
        riderId: id,
        phase: 'chaingang_advancing',
        targetLaneOffsetM: RACE_CHAINGANG_ADVANCING_LANE_M,
        followRiderId: i > 0 ? advIds[i - 1] : null,
        speedDeltaMps: speedDelta,
      };
    }

    for (let i = 0; i < recIds.length; i++) {
      const id = recIds[i];
      directivesByRiderId[id] = {
        riderId: id,
        phase: 'chaingang_recovering',
        targetLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
        followRiderId: i > 0 ? recIds[i - 1] : null,
        speedDeltaMps: -speedDelta,
      };
    }

    activePullerId = advIds[0] ?? null;
    phase = 'pulling';
    phaseTimerSec = chaingangNoseTimerSec;
    activePullDurationSec = maxNoseSec;
    swingOffRiderId = null;
    tailAnchorId = advIds[advIds.length - 1] ?? workingIds[workingIds.length - 1] ?? null;
  } else {
    // SOLO or PELOTON
    phase = 'pulling';
    phaseTimerSec = 0;
    swingOffRiderId = null;
    chaingangNoseTimerSec = 0;
    activePullerId = workingIds[0] ?? null;

    for (let i = 0; i < workingIds.length; i++) {
      const id = workingIds[i];
      directivesByRiderId[id] =
        mode === 'SOLO'
          ? {
              riderId: id,
              phase: 'solo',
              targetLaneOffsetM: 0,
              followRiderId: null,
              speedDeltaMps: 0,
            }
          : {
              riderId: id,
              phase: 'peloton',
              targetLaneOffsetM: null,
              followRiderId: null,
              speedDeltaMps: 0,
            };
    }
    tailAnchorId = workingIds[workingIds.length - 1] ?? null;
  }

  // Tail pocket riders sit cleanly behind the last working rider without rotating
  const tailLaneOffsetM =
    mode === 'RACE_CHAINGANG' ? RACE_CHAINGANG_ADVANCING_LANE_M : RACE_PACELINE_ADVANCING_LANE_M;
  for (let i = 0; i < tailPocketIds.length; i++) {
    const id = tailPocketIds[i];
    directivesByRiderId[id] = {
      riderId: id,
      phase: 'tail_draft',
      targetLaneOffsetM: tailLaneOffsetM,
      followRiderId: tailAnchorId,
      speedDeltaMps: 0,
    };
  }

  const nextState: RaceFormationState = {
    ...reconciled,
    workingIds,
    tailPocketIds,
    detachedIds,
    activePullerId,
    phase,
    phaseTimerSec,
    activePullDurationSec,
    swingOffRiderId,
    chaingangAdvancingIds: advIds,
    chaingangRecoveringIds: recIds,
    chaingangNoseTimerSec,
  };

  const pullRemainingSec = Math.max(0, nextState.activePullDurationSec - nextState.phaseTimerSec);

  let playerCue: RaceFormationPlayerCue = null;
  const player = riders.find((r) => r.isPlayer);
  if (player && (mode === 'RACE_PACELINE' || mode === 'RACE_CHAINGANG')) {
    if (tailPocketIds.includes(player.id)) {
      playerCue = 'SIT_ON';
    } else if (!detachedIds.includes(player.id)) {
      if (mode === 'RACE_PACELINE') {
        if (player.id === swingOffRiderId) {
          playerCue = 'ROTATE';
        } else if (player.id === activePullerId) {
          playerCue = pullRemainingSec <= 2.0 ? 'ROTATE' : 'PULL';
        } else if (workingIds.includes(player.id)) {
          playerCue = 'HOLD_WHEEL';
        }
      } else {
        if (advIds[0] === player.id) {
          playerCue = pullRemainingSec <= 1.5 ? 'ROTATE' : 'PULL';
        } else if (recIds.includes(player.id)) {
          playerCue = 'ROTATE';
        } else if (advIds.includes(player.id)) {
          playerCue = 'HOLD_WHEEL';
        }
      }
    }
  }

  return {
    state: nextState,
    directivesByRiderId,
    hudSummary: {
      mode: nextState.mode,
      workingCount: nextState.workingIds.length,
      tailPocketCount: nextState.tailPocketIds.length,
      activePullerId: nextState.activePullerId,
      pullRemainingSec,
      pullDurationSec: nextState.activePullDurationSec,
      playerCue,
    },
  };
}


