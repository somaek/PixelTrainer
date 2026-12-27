/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  PelotonGroup,
  RiderState,
  TeamOrder,
} from './types.ts';
import {
  ChaseSubMode,
  StageThreatProfileKind,
  TEAM_TACTICS_CONFIG,
  TrainContextMode,
} from './teamTacticsConfig.ts';
import { classifyCourseArchetype } from './courseArchetype.ts';
import { getGradientAtDistance } from './track.ts';

export type ControlSubStatus = 'tempo' | 'climb-tempo' | 'leash' | 'gatekeeping';

/**
 * Zero-GC persistent context state stepped once per fixed simulation tick.
 * All fields are scalars or pre-allocated fixed structures mutated in-place.
 */
export interface TeamTacticsContextState {
  trainContextMode: TrainContextMode;
  climbEnterAccumSec: number;
  climbExitAccumSec: number;
  smoothedClimbGradient: number;

  chaseSubMode: ChaseSubMode;
  chaseModeAccumSec: number;
  activeThreatGapSec: number;
  hasActiveChaseTarget: boolean;

  controlSubStatus: ControlSubStatus;
  controlLeashSec: number;
  controlBreakGapSec: number;
  gatekeeperActive: boolean;
  gatekeeperHoldTimerSec: number;
  gatekeeperPeakThreatScore: number;
  gatekeeperTargetRiderId: string | null;

  /** Count of user `protect-leader` riders currently seated cleanly on the leader's nose */
  protectorsOnNoseCount: number;
  /** Number of active user domestiques currently in a breakaway/attack ahead */
  activeAttackersCount: number;
}

export interface TeamTacticsHudSnapshot {
  trainContextMode: TrainContextMode;
  chaseSubMode: ChaseSubMode;
  hasActiveChaseTarget: boolean;
  activeThreatGapSec: number;
  controlSubStatus: ControlSubStatus;
  controlLeashSec: number;
  controlBreakGapSec: number;
  gatekeeperActive: boolean;
  protectorsOnNoseCount: number;
  activeAttackersCount: number;
}

export function createTeamTacticsContextState(): TeamTacticsContextState {
  return {
    trainContextMode: 'sprint',
    climbEnterAccumSec: 0,
    climbExitAccumSec: 0,
    smoothedClimbGradient: 0,

    chaseSubMode: 'breakaway',
    chaseModeAccumSec: 0,
    activeThreatGapSec: 0,
    hasActiveChaseTarget: false,

    controlSubStatus: 'tempo',
    controlLeashSec: TEAM_TACTICS_CONFIG.control.defaultLeashSec,
    controlBreakGapSec: 0,
    gatekeeperActive: false,
    gatekeeperHoldTimerSec: 0,
    gatekeeperPeakThreatScore: 0,
    gatekeeperTargetRiderId: null,

    protectorsOnNoseCount: 0,
    activeAttackersCount: 0,
  };
}

export function resetTeamTacticsContextState(state: TeamTacticsContextState): void {
  state.trainContextMode = 'sprint';
  state.climbEnterAccumSec = 0;
  state.climbExitAccumSec = 0;
  state.smoothedClimbGradient = 0;

  state.chaseSubMode = 'breakaway';
  state.chaseModeAccumSec = 0;
  state.activeThreatGapSec = 0;
  state.hasActiveChaseTarget = false;

  state.controlSubStatus = 'tempo';
  state.controlLeashSec = TEAM_TACTICS_CONFIG.control.defaultLeashSec;
  state.controlBreakGapSec = 0;
  state.gatekeeperActive = false;
  state.gatekeeperHoldTimerSec = 0;
  state.gatekeeperPeakThreatScore = 0;
  state.gatekeeperTargetRiderId = null;

  state.protectorsOnNoseCount = 0;
  state.activeAttackersCount = 0;
}

/**
 * Immediately seeds `smoothedClimbGradient` and `trainContextMode` on mid-race resume so
 * players paused on a steep climb see Mountain Train right away instead of waiting for debounce.
 */
export function syncTeamTacticsClimbContextImmediate(
  state: TeamTacticsContextState,
  player: Pick<RiderState, 'distance' | 'currentGradient'> | undefined,
  route: CourseRoute | null | undefined
): void {
  if (!player || !route) return;
  const climbCfg = TEAM_TACTICS_CONFIG.climbContext;
  const totalDistM = Math.max(1000, (route.totalDistanceKm ?? 48.5) * 1000);
  const distToFinishM = Math.max(0, totalDistM - player.distance);
  const blendedGrad = sampleClimbLookaheadGradient(
    player.distance,
    route,
    player.currentGradient || 0
  );
  state.smoothedClimbGradient = blendedGrad;
  let finishAvgGrad = blendedGrad;
  if (distToFinishM <= climbCfg.flatFinaleGuardMeters) {
    const finG0 = getGradientAtDistance(Math.max(0, totalDistM - 600), route);
    const finG1 = getGradientAtDistance(Math.max(0, totalDistM - 200), route);
    finishAvgGrad = 0.5 * (finG0 + finG1);
  }
  const isFlatSprintFinaleGuard =
    distToFinishM <= climbCfg.flatFinaleGuardMeters &&
    finishAvgGrad < climbCfg.enterGradient;
  state.climbEnterAccumSec = 0;
  state.climbExitAccumSec = 0;
  state.trainContextMode =
    !isFlatSprintFinaleGuard && blendedGrad >= climbCfg.enterGradient
      ? 'mountain'
      : 'sprint';
}

export function extractTeamTacticsHudSnapshot(
  state: TeamTacticsContextState
): TeamTacticsHudSnapshot {
  return {
    trainContextMode: state.trainContextMode,
    chaseSubMode: state.chaseSubMode,
    hasActiveChaseTarget: state.hasActiveChaseTarget,
    activeThreatGapSec: Math.round(state.activeThreatGapSec),
    controlSubStatus: state.controlSubStatus,
    controlLeashSec: Math.round(state.controlLeashSec),
    controlBreakGapSec: Math.round(state.controlBreakGapSec),
    gatekeeperActive: state.gatekeeperActive,
    protectorsOnNoseCount: state.protectorsOnNoseCount,
    activeAttackersCount: state.activeAttackersCount,
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Normalizes a saved or legacy `TeamOrder` when resuming a mid-stage snapshot.
 * - Group Ride preserves its own pacing-zone enum unchanged.
 * - Race snapshots map legacy `'work' -> 'control'` and legacy (schema < 2) `'chase' -> 'sit-in'`.
 */
export function migrateSnapshotTeamOrder(
  order: TeamOrder | string | undefined,
  schemaVersion?: number,
  isGroupRide: boolean = false
): TeamOrder {
  if (isGroupRide) {
    if (
      order === 'warmup' ||
      order === 'work' ||
      order === 'sit-in' ||
      order === 'chase' ||
      order === 'break'
    ) {
      return order;
    }
    return 'work';
  }
  if (!order) return 'sit-in';
  if (order === 'work') return 'control';
  if (order === 'chase') {
    return (schemaVersion ?? 1) < TEAM_TACTICS_CONFIG.snapshotTeamOrderSchemaVersion
      ? 'sit-in'
      : 'chase';
  }
  if (order === 'control' || order === 'sit-in' || order === 'break') {
    return order;
  }
  return 'sit-in';
}

/**
 * Classifies the active stage into `'mountain' | 'classics' | 'flat'` for
 * stage-relevant threat rating calculation.
 */
export function classifyStageThreatProfile(
  route?: CourseRoute | null
): StageThreatProfileKind {
  if (!route) return 'flat';
  return classifyCourseArchetype(route).threatKind;
}

/**
 * Computes a stage-relevant rider rating (0..100 scale) from real physiological specs,
 * preventing e.g. a pure flat sprinter from registering as a top threat in an early mountain break
 * or a lightweight climber from registering as a sprint threat on a flat stage.
 */
export function getStageRelevantRating(
  rider: RiderState,
  stageKind: StageThreatProfileKind
): number {
  const cp = Math.max(120, rider.criticalPower || 300);
  const weightKg = Math.max(42, rider.weightKg || 68);
  const wPrime = Math.max(6000, rider.wPrimeMax || 18000);
  const cda = Math.max(0.20, rider.cdaBase || 0.29);
  const maxSprint = Math.max(600, rider.maxSprintPower || 1100);
  const pheno = (rider.phenotype || '').toLowerCase();
  const arch = rider.archetype;

  const wPerKg = cp / weightKg;
  const fiveMinW = cp + wPrime / 300;
  const fiveMinWKg = fiveMinW / weightKg;
  const cpPerCda = cp / cda; // W/m^2 flat aero engine (~1000..1750)
  const punchWKg = (wPrime / 60) / weightKg; // 1-min anaerobic W/kg (~3.5..7.5)

  const isPureSprinter =
    arch === 'sprinter' || pheno.includes('sprinter');
  const isClimberOrGc =
    arch === 'climber' ||
    pheno.includes('climber') ||
    pheno.includes('gc');
  const isClassicsOrPuncheur =
    arch === 'puncheur' ||
    arch === 'rouleur' ||
    pheno.includes('puncheur') ||
    pheno.includes('classics') ||
    pheno.includes('rouleur') ||
    pheno.includes('all-rounder');

  if (stageKind === 'mountain') {
    // Climbing threat is governed by sustained W/kg and 5-min W/kg.
    // Calibrated so a 4.6 W/kg sprinter scores ~52, 5.5 W/kg ~74, 6.2 W/kg elite climber ~92.
    let score = 48 + (wPerKg - 4.4) * 19.5 + (fiveMinWKg - 5.2) * 7.5;
    if (isClimberOrGc) score += 4.5;
    if (isPureSprinter && wPerKg < 5.5) score -= 12.0;
    return clamp(score, 30, 100);
  }

  if (stageKind === 'classics') {
    // Classics/cobbles/hilly threat blends flat aero engine, 1-min punch, and overall strength.
    const aeroPart = clamp((cpPerCda - 1050) / 550, 0, 1) * 42;
    const punchPart = clamp((punchWKg - 3.6) / 3.0, 0, 1) * 28;
    const climbPart = clamp((wPerKg - 4.5) / 1.7, 0, 1) * 20;
    let score = 14 + aeroPart + punchPart + climbPart;
    if (isClassicsOrPuncheur) score += 5.0;
    if (arch === 'climber' && cpPerCda < 1200) score -= 6.0;
    return clamp(score, 30, 100);
  }

  // Flat / sprint stage: governed by sprint peak power + flat aero speed.
  const sprintPart = clamp((maxSprint - 900) / 800, 0, 1) * 52;
  const flatEnginePart = clamp((cpPerCda - 1050) / 550, 0, 1) * 34;
  let score = 16 + sprintPart + flatEnginePart;
  if (isPureSprinter) score += 6.0;
  if (arch === 'rouleur' || pheno.includes('rouleur') || pheno.includes('lead-out')) {
    score += 3.0;
  }
  if (isClimberOrGc && maxSprint < 1100 && cpPerCda < 1260) {
    score -= 10.0;
  }
  return clamp(score, 30, 100);
}

/**
 * Computes the adaptive low-threat breakaway leash (seconds) under `[2] Control`.
 * Scales smoothly down inside the final 35 km so low-threat breaks stay catchable.
 */
export function computeControlLeashSec(distToFinishKm: number): number {
  const cfg = TEAM_TACTICS_CONFIG.control;
  if (distToFinishKm >= cfg.leashTaperStartKm) {
    return cfg.defaultLeashSec;
  }
  const frac = clamp((distToFinishKm - 10) / Math.max(1, cfg.leashTaperStartKm - 10), 0, 1);
  return cfg.minLeashSec + (cfg.defaultLeashSec - cfg.minLeashSec) * frac;
}

export interface ControlThreatResult {
  peakThreatScore: number;
  peakThreatRiderId: string | null;
  peakThreatGapSec: number;
  nearestBreakGapSec: number;
  hasRivalAhead: boolean;
}

const _controlThreatScratch: ControlThreatResult = {
  peakThreatScore: 0,
  peakThreatRiderId: null,
  peakThreatGapSec: 0,
  nearestBreakGapSec: 0,
  hasRivalAhead: false,
};

/**
 * Zero-GC threat evaluator for `[2] Control` (Smart Gatekeeper).
 * - Explicitly excludes user-team riders so dispatching a domestique via `[4] Attack`
 *   never triggers `GATEKEEPING` against your own teammate.
 * - Uses `getStageRelevantRating(rider, stageKind)` instead of raw overall rating.
 * - Returns a shared mutable result object (do not retain across ticks without copying scalars).
 */
export function evaluateControlThreat(params: {
  player: RiderState;
  playerGroup: PelotonGroup | undefined;
  playerGroupIdx: number;
  groups: PelotonGroup[];
  allRiders: RiderState[];
  stageKind: StageThreatProfileKind;
  distToFinishKm: number;
  userTeamName?: string;
  excludeUserTeam?: boolean;
}): ControlThreatResult {
  const {
    player,
    playerGroup,
    playerGroupIdx,
    groups,
    allRiders,
    stageKind,
    distToFinishKm,
    userTeamName,
    excludeUserTeam = true,
  } = params;

  const out = _controlThreatScratch;
  out.peakThreatScore = 0;
  out.peakThreatRiderId = null;
  out.peakThreatGapSec = 0;
  out.nearestBreakGapSec = 0;
  out.hasRivalAhead = false;

  const cfg = TEAM_TACTICS_CONFIG.control;
  const weights = cfg.threatWeights;
  const teamKey = userTeamName ?? player.team;
  const playerSpeed = Math.max(4.0, playerGroup?.avgSpeed || player.speed || 10.0);
  const playerFrontDist = playerGroup ? playerGroup.leadDistance : player.distance;
  const lateRaceScore = clamp(1 - distToFinishKm / 35, 0, 1);

  // Build fast group-size lookup without allocating objects (read directly from groups[])
  // Evaluate all rival riders ahead in earlier groups OR actively attacking/bridging off front of player's group
  let minAheadGapSec = Infinity;

  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.hasFinished || r.isBonked) continue;
    // CRITICAL: Never treat our own squad riders as Gatekeeper threats
    if (r.id === player.id || (teamKey && r.team === teamKey)) continue;
    if (excludeUserTeam && (r.isPlayer || r.isUserTeam)) continue;

    // Determine whether rider is in an earlier group or actively surging off the front of player's group
    let riderGroupIdx = -1;
    let riderGroupSize = 1;
    for (let g = 0; g < groups.length; g++) {
      if (groups[g].riderIds.includes(r.id)) {
        riderGroupIdx = g;
        riderGroupSize = groups[g].riderIds.length;
        break;
      }
    }

    const isInEarlierGroup = riderGroupIdx !== -1 && playerGroupIdx > 0 && riderGroupIdx < playerGroupIdx;
    const isSurgingFromOurGroup =
      riderGroupIdx === playerGroupIdx &&
      (r.targetRole === 'attack' || r.targetRole === 'bridge' || r.targetRole === 'follow-attack') &&
      r.distance >= playerFrontDist - 6.0;

    if (!isInEarlierGroup && !isSurgingFromOurGroup) continue;

    const gapMeters = Math.max(0, r.distance - playerFrontDist);
    const gapSec = gapMeters / playerSpeed;

    out.hasRivalAhead = true;
    if (gapSec < minAheadGapSec) {
      minAheadGapSec = gapSec;
    }

    // Only score riders inside the gatekeeper actionable window (<= 45s) or actively launching
    if (gapSec > cfg.gatekeeperMaxGapSec && !isSurgingFromOurGroup) continue;

    // 1. GC threat component
    let gcScore = 0;
    const gcRank = r.gcRank ?? 99;
    const gcGap = r.gcTimeGapSeconds ?? 9999;
    const playerGcRank = player.gcRank ?? 99;
    if (
      r.activeJersey === 'gc' ||
      gcRank <= 5 ||
      gcGap <= 90 ||
      (playerGcRank <= 10 && Math.abs(gcRank - playerGcRank) <= 3)
    ) {
      gcScore = 1.0;
    } else if (gcRank <= 10 || gcGap <= 180) {
      gcScore = 0.55;
    } else if (r.teamRole === 'leader' && r.teamTarget === 'gc') {
      gcScore = 0.50;
    }

    // 2. Stage-relevant rating component
    const stageRating = getStageRelevantRating(r, stageKind);
    const ratingScore = clamp((stageRating - 68) / 24, 0, 1);

    // 3. Breakaway group size component (large dangerous moves)
    const groupSizeScore = isInEarlierGroup ? clamp((riderGroupSize - 3) / 7, 0, 1) : 0.15;

    let threat =
      weights.gc * gcScore +
      weights.stageRating * ratingScore +
      weights.groupSize * groupSizeScore +
      weights.lateRace * lateRaceScore;

    // Bonus for an immediate explosive attack right off the front of our group by a stage-capable rider
    if (isSurgingFromOurGroup && (gcScore >= 0.5 || ratingScore >= 0.65)) {
      threat = Math.min(1.0, threat + 0.14);
    }

    if (threat > out.peakThreatScore) {
      out.peakThreatScore = threat;
      out.peakThreatRiderId = r.id;
      out.peakThreatGapSec = gapSec;
    }
  }

  out.nearestBreakGapSec = Number.isFinite(minAheadGapSec) ? minAheadGapSec : 0;
  return out;
}

/**
 * Samples the 350m lookahead gradient blend:
 * `0.35 * grad(d) + 0.35 * grad(d + 150m) + 0.30 * grad(d + 350m)`
 * so brief rolling kickers/bridges never trip the Mountain Train Schmitt trigger.
 */
export function sampleClimbLookaheadGradient(
  distanceM: number,
  route?: CourseRoute | null,
  fallbackCurrentGrad: number = 0
): number {
  const weights = TEAM_TACTICS_CONFIG.climbContext.lookaheadWeights;
  const offsets = TEAM_TACTICS_CONFIG.climbContext.lookaheadDistancesM;
  if (!route) {
    return fallbackCurrentGrad;
  }
  const maxDistM = Math.max(100, route.totalDistanceKm * 1000);
  const g0 = getGradientAtDistance(clamp(distanceM + offsets[0], 0, maxDistM), route);
  const g1 = getGradientAtDistance(clamp(distanceM + offsets[1], 0, maxDistM), route);
  const g2 = getGradientAtDistance(clamp(distanceM + offsets[2], 0, maxDistM), route);
  return weights[0] * g0 + weights[1] * g1 + weights[2] * g2;
}

/**
 * Computes the active rival gap (seconds) for `[3] Chase` mode switching.
 * Prioritizes an active rival attack/group within <= 60s over a distant benign breakaway.
 * Returns `{ gapSec, hasTarget, isImmediateAttack }` into a reusable scratch object.
 */
const _chaseGapScratch = {
  gapSec: 0,
  hasTarget: false,
  isImmediateAttack: false,
};

export function measureActiveChaseThreatGap(params: {
  player: RiderState;
  playerGroup: PelotonGroup | undefined;
  playerGroupIdx: number;
  groups: PelotonGroup[];
  allRiders: RiderState[];
  userTeamName?: string;
}): { gapSec: number; hasTarget: boolean; isImmediateAttack: boolean } {
  const { player, playerGroup, playerGroupIdx, groups, allRiders, userTeamName } = params;
  const out = _chaseGapScratch;
  out.gapSec = 0;
  out.hasTarget = false;
  out.isImmediateAttack = false;

  const teamKey = userTeamName ?? player.team;
  const refSpeed = Math.max(4.0, playerGroup?.avgSpeed || player.speed || 10.0);
  const playerFrontDist = playerGroup ? playerGroup.leadDistance : player.distance;

  let nearestRivalGapSec = Infinity;
  let immediateAttackFound = false;

  // 1. Check rival groups ahead (preferring nearest group ahead of player's group)
  if (playerGroupIdx > 0) {
    for (let g = playerGroupIdx - 1; g >= 0; g--) {
      const grp = groups[g];
      if (!grp || grp.riderIds.length === 0) continue;
      let hasNonTeamRider = false;
      for (let i = 0; i < allRiders.length; i++) {
        const r = allRiders[i];
        if (r.hasFinished) continue;
        if (!grp.riderIds.includes(r.id)) continue;
        if (r.isPlayer || r.isUserTeam || (teamKey && r.team === teamKey)) continue;
        hasNonTeamRider = true;
        break;
      }
      if (!hasNonTeamRider) continue;
      const gapM = Math.max(0, grp.leadDistance - playerFrontDist);
      const gapS = gapM / refSpeed;
      if (gapS > 0.25 && gapS < nearestRivalGapSec) {
        nearestRivalGapSec = gapS;
      }
    }
  }

  // 2. Also check rivals actively attacking/bridging off the front of our own group
  if (playerGroup) {
    for (let i = 0; i < allRiders.length; i++) {
      const r = allRiders[i];
      if (r.hasFinished || r.isBonked) continue;
      if (r.isPlayer || r.isUserTeam || (teamKey && r.team === teamKey)) continue;
      if (!playerGroup.riderIds.includes(r.id)) continue;
      if (r.targetRole !== 'attack' && r.targetRole !== 'bridge') continue;
      const aheadM = r.distance - player.distance;
      if (aheadM >= 2.0) {
        const gapS = aheadM / refSpeed;
        if (gapS < nearestRivalGapSec) {
          nearestRivalGapSec = gapS;
        }
        if (gapS <= TEAM_TACTICS_CONFIG.chase.immediateAttackGapSec) {
          immediateAttackFound = true;
        }
      }
    }
  }

  if (Number.isFinite(nearestRivalGapSec)) {
    out.gapSec = nearestRivalGapSec;
    out.hasTarget = true;
    out.isImmediateAttack = immediateAttackFound;
  }
  return out;
}

/**
 * Steps all Phase 1 context-aware hysteresis timers and sub-modes in-place (zero GC).
 */
export function stepTeamTacticsContext(params: {
  state: TeamTacticsContextState;
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  route: CourseRoute | null | undefined;
  dtSeconds: number;
  isMountainTrainPulling?: boolean;
}): void {
  const {
    state,
    player,
    allRiders,
    groups,
    route,
    dtSeconds,
    isMountainTrainPulling = false,
  } = params;

  if (!player || player.hasFinished) return;
  const dt = Math.max(0, Math.min(1.0, dtSeconds));

  let playerGroupIdx = -1;
  for (let g = 0; g < groups.length; g++) {
    if (groups[g].riderIds.includes(player.id)) {
      playerGroupIdx = g;
      break;
    }
  }
  const playerGroup = playerGroupIdx >= 0 ? groups[playerGroupIdx] : undefined;
  const totalDistM = Math.max(1000, (route?.totalDistanceKm ?? 48.5) * 1000);
  const distToFinishM = Math.max(0, totalDistM - player.distance);
  const distToFinishKm = distToFinishM / 1000;

  // -------------------------------------------------------------------------
  // 1. Climb Context Schmitt Trigger (350m lookahead blend)
  // -------------------------------------------------------------------------
  const climbCfg = TEAM_TACTICS_CONFIG.climbContext;
  const blendedGrad = sampleClimbLookaheadGradient(
    player.distance,
    route,
    player.currentGradient || 0
  );
  state.smoothedClimbGradient = blendedGrad;

  // Protect flat/rolling sprint finales (< 1.2 km) from false mountain-mode flips
  let finishAvgGrad = blendedGrad;
  if (route && distToFinishM <= climbCfg.flatFinaleGuardMeters) {
    const finG0 = getGradientAtDistance(Math.max(0, totalDistM - 600), route);
    const finG1 = getGradientAtDistance(Math.max(0, totalDistM - 200), route);
    finishAvgGrad = 0.5 * (finG0 + finG1);
  }
  const isFlatSprintFinaleGuard =
    distToFinishM <= climbCfg.flatFinaleGuardMeters &&
    finishAvgGrad < climbCfg.enterGradient;

  if (state.trainContextMode === 'sprint') {
    state.climbExitAccumSec = 0;
    if (!isFlatSprintFinaleGuard && blendedGrad >= climbCfg.enterGradient) {
      state.climbEnterAccumSec += dt;
      if (state.climbEnterAccumSec >= climbCfg.enterDebounceSec) {
        state.trainContextMode = 'mountain';
        state.climbEnterAccumSec = 0;
      }
    } else {
      state.climbEnterAccumSec = Math.max(0, state.climbEnterAccumSec - dt * 1.5);
    }
  } else {
    state.climbEnterAccumSec = 0;
    const exitReqSec = isMountainTrainPulling
      ? climbCfg.activeTrainExitDebounceSec
      : climbCfg.exitDebounceSec;
    if (blendedGrad <= climbCfg.exitGradient) {
      state.climbExitAccumSec += dt;
      if (state.climbExitAccumSec >= exitReqSec) {
        state.trainContextMode = 'sprint';
        state.climbExitAccumSec = 0;
      }
    } else {
      state.climbExitAccumSec = Math.max(0, state.climbExitAccumSec - dt * 1.5);
    }
  }

  // -------------------------------------------------------------------------
  // 2. [3] Chase Schmitt Trigger (Breakaway > 70s <-> Panic Close <= 55s)
  // -------------------------------------------------------------------------
  const chaseCfg = TEAM_TACTICS_CONFIG.chase;
  const chaseGap = measureActiveChaseThreatGap({
    player,
    playerGroup,
    playerGroupIdx,
    groups,
    allRiders,
    userTeamName: player.team,
  });
  state.activeThreatGapSec = chaseGap.gapSec;
  state.hasActiveChaseTarget = chaseGap.hasTarget;

  if (!chaseGap.hasTarget) {
    // Caught all rivals ahead -> cleanly revert out of Panic Close
    state.chaseSubMode = 'breakaway';
    state.chaseModeAccumSec = 0;
  } else if (state.chaseSubMode === 'breakaway') {
    if (chaseGap.isImmediateAttack) {
      state.chaseSubMode = 'panic';
      state.chaseModeAccumSec = 0;
    } else if (chaseGap.gapSec <= chaseCfg.panicEnterGapSec) {
      state.chaseModeAccumSec += dt;
      if (state.chaseModeAccumSec >= chaseCfg.modeDebounceSec) {
        state.chaseSubMode = 'panic';
        state.chaseModeAccumSec = 0;
      }
    } else {
      state.chaseModeAccumSec = Math.max(0, state.chaseModeAccumSec - dt * 1.5);
    }
  } else {
    // Currently in 'panic' mode -> require gap >= 70s sustained for 3.0s to drop back to 'breakaway'
    if (chaseGap.gapSec >= chaseCfg.panicExitGapSec) {
      state.chaseModeAccumSec += dt;
      if (state.chaseModeAccumSec >= chaseCfg.modeDebounceSec) {
        state.chaseSubMode = 'breakaway';
        state.chaseModeAccumSec = 0;
      }
    } else {
      state.chaseModeAccumSec = Math.max(0, state.chaseModeAccumSec - dt * 1.5);
    }
  }

  // -------------------------------------------------------------------------
  // 3. [2] Control Smart Gatekeeper Evaluation + Hysteresis
  // -------------------------------------------------------------------------
  const ctrlCfg = TEAM_TACTICS_CONFIG.control;
  const stageKind = classifyStageThreatProfile(route);
  const threat = evaluateControlThreat({
    player,
    playerGroup,
    playerGroupIdx,
    groups,
    allRiders,
    stageKind,
    distToFinishKm,
    userTeamName: player.team,
  });

  state.controlLeashSec = computeControlLeashSec(distToFinishKm);
  state.controlBreakGapSec = threat.nearestBreakGapSec;
  state.gatekeeperPeakThreatScore = threat.peakThreatScore;
  state.gatekeeperTargetRiderId = threat.peakThreatRiderId;

  if (state.gatekeeperActive) {
    state.gatekeeperHoldTimerSec = Math.max(0, state.gatekeeperHoldTimerSec - dt);
    const threatCleared =
      !threat.hasRivalAhead ||
      threat.peakThreatScore < ctrlCfg.gatekeeperExitThreshold;
    if (threatCleared && state.gatekeeperHoldTimerSec <= 0) {
      state.gatekeeperActive = false;
    }
  } else if (
    threat.hasRivalAhead &&
    threat.peakThreatScore >= ctrlCfg.gatekeeperThreatThreshold &&
    threat.peakThreatGapSec <= ctrlCfg.gatekeeperMaxGapSec
  ) {
    state.gatekeeperActive = true;
    state.gatekeeperHoldTimerSec = ctrlCfg.gatekeeperMinHoldSec;
  }

  if (state.gatekeeperActive) {
    state.controlSubStatus = 'gatekeeping';
  } else if (state.trainContextMode === 'mountain') {
    state.controlSubStatus = 'climb-tempo';
  } else if (threat.hasRivalAhead && threat.nearestBreakGapSec > 1.0) {
    state.controlSubStatus = 'leash';
  } else {
    state.controlSubStatus = 'tempo';
  }

  // -------------------------------------------------------------------------
  // 4. Live Squad Counts (Protectors on Nose & Active Attackers)
  // -------------------------------------------------------------------------
  let noseCount = 0;
  let attackerCount = 0;
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.hasFinished || r.isPlayer || !r.isUserTeam) continue;
    if (r.isHoldingLeaderNose) noseCount++;
    if (
      r.playerOrderedBreakaway ||
      r.targetRole === 'attack' ||
      r.targetRole === 'bridge'
    ) {
      attackerCount++;
    }
  }
  state.protectorsOnNoseCount = noseCount;
  state.activeAttackersCount = attackerCount;
}

/**
 * Resolves the primary/secondary nose-holding protector rank (0 = primary +2.35m,
 * 1 = secondary +4.50m, -1 = not a nose-holding protector for `leader`).
 * Zero allocations.
 */
export function getProtectorNoseSlotIndex(
  rider: RiderState,
  leader: RiderState,
  groupRiders: RiderState[]
): number {
  if (
    rider.isPlayer ||
    rider.hasFinished ||
    rider.isBonked ||
    rider.teamRole !== 'domestique' ||
    rider.team !== leader.team
  ) {
    return -1;
  }

  const requiredJob =
    leader.teamRole === 'secondary-leader'
      ? 'protect-secondary'
      : leader.teamRole === 'third-leader'
      ? 'protect-third'
      : 'protect-leader';

  if (rider.stageJob !== requiredJob) return -1;

  // Determine rank among all healthy in-group protectors for this leader without allocating arrays:
  // higher score (rating + W' reserve) gets primary slot 0.
  const myScore = (rider.rating ?? 75) * 1.2 + (rider.wPrimeMax > 0 ? (rider.wPrimeBal / rider.wPrimeMax) * 20 : 10);
  let betterCount = 0;
  for (let i = 0; i < groupRiders.length; i++) {
    const m = groupRiders[i];
    if (
      m.id === rider.id ||
      m.isPlayer ||
      m.hasFinished ||
      m.isBonked ||
      m.team !== leader.team ||
      m.teamRole !== 'domestique' ||
      m.stageJob !== requiredJob ||
      m.playerOrderedBreakaway
    ) {
      continue;
    }
    const mScore = (m.rating ?? 75) * 1.2 + (m.wPrimeMax > 0 ? (m.wPrimeBal / m.wPrimeMax) * 20 : 10);
    if (mScore > myScore || (mScore === myScore && m.bib < rider.bib)) {
      betterCount++;
    }
  }
  return betterCount <= 1 ? betterCount : -1;
}

/**
 * Checks whether a `protect-*` domestique is cleanly seated inside the leader's nose band
 * (`[1.20m .. 4.00m]` for primary, `[1.20m .. 6.00m]` for secondary) where smooth modulation
 * and firm Pass 3 lateral hold apply instead of aggressive outside-gutter filtering.
 */
export function isProtectorSeatedOnLeaderNose(
  rider: RiderState,
  leader: RiderState,
  noseSlotIdx: number = 0
): boolean {
  if (
    rider.isPlayer ||
    rider.hasFinished ||
    rider.isBonked ||
    rider.isRecoveringWPrime ||
    rider.isPullOrderRecovering ||
    rider.pacelinePhase === 'rotating-off' ||
    rider.targetRole === 'recover' ||
    rider.targetRole === 'attack' ||
    rider.targetRole === 'bridge' ||
    (rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE') ||
    (rider.chaseStatus && rider.chaseStatus !== 'IDLE' && rider.chaseStatus !== 'SPENT')
  ) {
    return false;
  }
  const cfg = TEAM_TACTICS_CONFIG.protect;
  const aheadM = rider.distance - leader.distance;
  const maxBand =
    noseSlotIdx === 1 ? cfg.secondaryNoseHoldBandMaxM : cfg.noseHoldBandMaxM;
  return aheadM >= cfg.noseHoldBandMinM && aheadM <= maxBand;
}

export type WorkerRecruitmentMode = 'control' | 'gatekeeper' | 'panic-chase' | 'attack';

const _tier1Scratch: RiderState[] = [];
const _tier2SecondaryProtectorsScratch: RiderState[] = [];
const _tier2ProtectorsScratch: RiderState[] = [];

function scoreWorkerFitness(r: RiderState, mode: WorkerRecruitmentMode): number {
  const wRatio = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
  const cp = r.criticalPower || 320;
  const pheno = (r.phenotype || '').toLowerCase();
  if (mode === 'attack') {
    let bonus = 0;
    if (r.stageJob === 'breakaway') bonus += 400;
    else if (r.stageJob === 'go-for-win') bonus += 240;
    if (pheno.includes('breakaway') || r.isTeamAttacker) bonus += 160;
    if (pheno.includes('puncheur') || pheno.includes('rouleur') || pheno.includes('classics')) {
      bonus += 80;
    }
    return bonus + wRatio * 140 + cp * 0.25;
  }
  let bonus = 0;
  if (r.targetRole === 'pull' && r.pacelinePhase !== 'rotating-off') bonus += 60;
  if (r.archetype === 'rouleur' || pheno.includes('rouleur') || pheno.includes('tt')) {
    bonus += 35;
  }
  if (r.stageJob === 'mark-gc' || r.stageJob === 'mark-kom') {
    bonus -= mode === 'panic-chase' ? 40 : 120;
  }
  return bonus + wRatio * 180 + cp * 0.45;
}

function insertSortedDesc(
  arr: RiderState[],
  rider: RiderState,
  mode: WorkerRecruitmentMode
): void {
  const score = scoreWorkerFitness(rider, mode);
  let pos = arr.length;
  for (let i = 0; i < arr.length; i++) {
    const s = scoreWorkerFitness(arr[i], mode);
    if (score > s || (score === s && rider.bib < arr[i].bib)) {
      pos = i;
      break;
    }
  }
  arr.splice(pos, 0, rider);
}

function scoreProtectorNosePriority(r: RiderState): number {
  const wRatio = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
  return (r.rating ?? 75) * 1.2 + wRatio * 20;
}

function insertSortedByProtectorPriority(arr: RiderState[], rider: RiderState): void {
  const score = scoreProtectorNosePriority(rider);
  let pos = arr.length;
  for (let i = 0; i < arr.length; i++) {
    const s = scoreProtectorNosePriority(arr[i]);
    if (score > s || (score === s && rider.bib < arr[i].bib)) {
      pos = i;
      break;
    }
  }
  arr.splice(pos, 0, rider);
}

/**
 * Zero-GC user-team domestique recruiter enforcing the strict Protector reservation rule:
 *  - Tier 1: Unassigned / non-protecting domestiques first.
 *  - Tier 2a: `protect-secondary` / `protect-third` domestiques if Tier 1 is insufficient.
 *  - Tier 2b: Overflow `protect-leader` riders (always preserving the primary protector on the leader's nose).
 *  - Tier 3: Last remaining `protect-leader` rider ONLY if zero other eligible teammates remain in-group.
 *
 * Writes selected workers into `out` (clears `out` in place) and returns `out`.
 */
export function selectUserTeamWorkers(params: {
  groupRiders: RiderState[];
  teamName: string;
  mode: WorkerRecruitmentMode;
  maxWorkers: number;
  minWPrimeRatio: number;
  out: RiderState[];
}): RiderState[] {
  const { groupRiders, teamName, mode, maxWorkers, minWPrimeRatio, out } = params;
  out.length = 0;
  _tier1Scratch.length = 0;
  _tier2SecondaryProtectorsScratch.length = 0;
  _tier2ProtectorsScratch.length = 0;

  if (!teamName || maxWorkers <= 0) return out;

  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (
      r.team !== teamName ||
      r.teamRole !== 'domestique' ||
      r.isPlayer ||
      r.hasFinished ||
      r.isBonked ||
      r.isRecoveringWPrime ||
      r.isPullOrderRecovering
    ) {
      continue;
    }
    if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') continue;
    if (mode === 'attack' && r.attackCooldown && r.attackCooldown > 0) continue;
    if (mode === 'attack' && r.playerOrderedBreakaway) continue;

    const wRatio = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
    if (wRatio < minWPrimeRatio) continue;

    if (r.stageJob === 'protect-leader') {
      insertSortedByProtectorPriority(_tier2ProtectorsScratch, r);
    } else if (r.stageJob === 'protect-secondary' || r.stageJob === 'protect-third') {
      insertSortedDesc(_tier2SecondaryProtectorsScratch, r, mode);
    } else {
      insertSortedDesc(_tier1Scratch, r, mode);
    }
  }

  // Tier 1: Fill from unassigned / non-protecting domestiques first
  for (let i = 0; i < _tier1Scratch.length && out.length < maxWorkers; i++) {
    out.push(_tier1Scratch[i]);
  }

  // Tier 2a: Secondary/third leader protectors before touching primary protect-leader
  for (let i = 0; i < _tier2SecondaryProtectorsScratch.length && out.length < maxWorkers; i++) {
    out.push(_tier2SecondaryProtectorsScratch[i]);
  }

  // Tier 2b: If more workers are needed and we have >= 2 protect-leader riders, reserve slot 0
  // (best protector) on the player's nose and only recruit overflow protectors (index 1..N-1) first.
  if (out.length < maxWorkers && _tier2ProtectorsScratch.length >= 2) {
    for (let i = 1; i < _tier2ProtectorsScratch.length && out.length < maxWorkers; i++) {
      out.push(_tier2ProtectorsScratch[i]);
    }
  }

  // Tier 3: Last-resort primary protector ONLY when zero eligible other domestiques exist
  if (out.length === 0 && _tier2ProtectorsScratch.length >= 1) {
    out.push(_tier2ProtectorsScratch[0]);
  }

  return out;
}
