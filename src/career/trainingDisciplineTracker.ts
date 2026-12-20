/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  calculateTrainingReward,
  MIN_BANKABLE_TRAINING_MINUTES,
  type TrainingRewardResult,
  type TrainingRideMetrics,
  type TrainingSessionType,
} from './careerProgression.ts';
import type { UserPowerProfile } from '../game/types.ts';

export { MIN_BANKABLE_TRAINING_MINUTES };
export const TRAINING_WARMUP_SECONDS = 60;
export const TRAINING_GRACE_BUFFER_SECONDS = 5.0;
export const TRAINING_GRACE_RECOVERY_RATE = 2.5; // Restores full 5s buffer after 2s back in-zone
export const SMOOTH_RELAY_TOLERANCE_RATIO = 0.06;
export const SMOOTH_RELAY_GRACE_SECONDS = 3.0;
export const WHEEL_DISCIPLINE_TARGET_SECONDS = 180;
export const WHEEL_DISCIPLINE_MIN_DRAFT = 0.80;
export const WHEEL_DISCIPLINE_MAX_GAP_METERS = 4.0;
export const ZONE_LOCK_MIN_TRACKED_SECONDS = 600;
export const ZONE_LOCK_MIN_RATIO = 0.85;
export const CLEAN_ROTATIONS_TARGET_COUNT = 3;
export const CLEAN_ROTATION_TURN_SECONDS = 20;
export const RECON_BUFF_MIN_MINUTES = 15;
export const RECON_BUFF_MIN_IN_ZONE_RATIO = 0.75;

export type TrainingHudStatus =
  | 'warmup'
  | 'in-zone'
  | 'grace'
  | 'too-hard'
  | 'too-easy';

export type PacelineGoalId =
  | 'smooth_relay'
  | 'wheel_discipline'
  | 'zone_lock'
  | 'clean_rotations';

export interface TrainingZoneBand {
  minPctCp: number;
  maxPctCp: number;
  surgeCeilingPctCp: number;
}

export interface ActiveIntervalTarget {
  minPctCp: number;
  maxPctCp: number;
}

export interface TrainingTickSample {
  powerWatts: number;
  isOnFront: boolean;
  isDrafting: boolean;
  draftEfficiency: number;       // 0..1
  gapToGroupMeters: number;
  gradePct?: number;
  isWarmup?: boolean;
  targetPullWatts?: number;
  activeIntervalTarget?: ActiveIntervalTarget;
}

export interface PacelineGoalProgress {
  id: PacelineGoalId;
  label: string;
  completed: boolean;
  progress: number;              // 0..1
  currentValue: number;
  targetValue: number;
  unit: 's' | 'rotations';
}

export interface TrainingHudSnapshot {
  status: TrainingHudStatus;
  inZoneRatio: number;
  activeMinutes: number;
  activeSeconds: number;
  surgeWarningActive: boolean;
  goals: PacelineGoalProgress[];
}

export interface TrainingTrackerState {
  type: TrainingSessionType;
  referenceCpWatts: number;
  elapsedSeconds: number;
  activeSeconds: number;
  totalTrackedSeconds: number;
  inZoneSeconds: number;
  outOfZoneSeconds: number;
  surgeSeconds: number;
  graceRemainingSec: number;
  lastStatus: TrainingHudStatus;
  surgeWarningActive: boolean;
  // Micro-objective 1: Smooth Relay
  smoothRelaySeconds: number;
  smoothRelayGraceRemainingSec: number;
  smoothRelayCompleted: boolean;
  // Micro-objective 2: Wheel Discipline
  wheelDisciplineSeconds: number;
  wheelDisciplineCompleted: boolean;
  // Micro-objective 3b (chaingang): Through-and-Off
  currentFrontTurnSeconds: number;
  awaitingDraftRecovery: boolean;
  currentDraftRecoverySeconds: number;
  cleanRotationsCount: number;
  cleanRotationsCompleted: boolean;
}

export interface TrainingFinalizeContext {
  sessionsAlreadyInBlock: number;
  rodeWithTeamLeader: boolean;
}

export interface FinalizedTrainingSession {
  eligibleForRewards: boolean;
  metrics: TrainingRideMetrics;
  reward: TrainingRewardResult;
  completedGoals: PacelineGoalId[];
  reconBuffEarned: boolean;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const DEFAULT_ZONE_BANDS: Record<TrainingSessionType, TrainingZoneBand> = {
  z2_group: { minPctCp: 0.55, maxPctCp: 0.75, surgeCeilingPctCp: 0.78 },
  recon: { minPctCp: 0.60, maxPctCp: 0.80, surgeCeilingPctCp: 0.85 },
  chaingang: { minPctCp: 0.75, maxPctCp: 1.15, surgeCeilingPctCp: 1.35 },
  intervals_threshold: { minPctCp: 0.88, maxPctCp: 1.02, surgeCeilingPctCp: 1.15 },
  intervals_vo2: { minPctCp: 1.08, maxPctCp: 1.25, surgeCeilingPctCp: 1.40 },
  intervals_sprint: { minPctCp: 1.40, maxPctCp: 2.50, surgeCeilingPctCp: 3.00 },
};

export function resolveReferenceCpWatts(params: {
  smartTrainerMode: boolean;
  userPowerProfile?: Pick<UserPowerProfile, 'userCpWatts'> | null;
  riderCriticalPower: number;
}): number {
  if (
    params.smartTrainerMode &&
    params.userPowerProfile &&
    Number.isFinite(params.userPowerProfile.userCpWatts) &&
    params.userPowerProfile.userCpWatts > 0
  ) {
    return params.userPowerProfile.userCpWatts;
  }
  return Math.max(100, params.riderCriticalPower);
}

export function getTrainingZoneBand(
  type: TrainingSessionType,
  activeIntervalTarget?: ActiveIntervalTarget
): TrainingZoneBand {
  if (
    activeIntervalTarget &&
    (type === 'intervals_threshold' ||
      type === 'intervals_vo2' ||
      type === 'intervals_sprint')
  ) {
    const minPctCp = Math.max(0, activeIntervalTarget.minPctCp);
    const maxPctCp = Math.max(minPctCp, activeIntervalTarget.maxPctCp);
    const surgeMargin = maxPctCp >= 2.0 ? 0.50 : 0.15;
    return {
      minPctCp,
      maxPctCp,
      surgeCeilingPctCp: Number((maxPctCp + surgeMargin).toFixed(3)),
    };
  }
  return DEFAULT_ZONE_BANDS[type];
}

export function createTrainingTrackerState(
  type: TrainingSessionType,
  referenceCpWatts: number
): TrainingTrackerState {
  return {
    type,
    referenceCpWatts: Math.max(100, referenceCpWatts),
    elapsedSeconds: 0,
    activeSeconds: 0,
    totalTrackedSeconds: 0,
    inZoneSeconds: 0,
    outOfZoneSeconds: 0,
    surgeSeconds: 0,
    graceRemainingSec: TRAINING_GRACE_BUFFER_SECONDS,
    lastStatus: 'warmup',
    surgeWarningActive: false,
    smoothRelaySeconds: 0,
    smoothRelayGraceRemainingSec: SMOOTH_RELAY_GRACE_SECONDS,
    smoothRelayCompleted: false,
    wheelDisciplineSeconds: 0,
    wheelDisciplineCompleted: false,
    currentFrontTurnSeconds: 0,
    awaitingDraftRecovery: false,
    currentDraftRecoverySeconds: 0,
    cleanRotationsCount: 0,
    cleanRotationsCompleted: false,
  };
}

export function computeEffectiveInZoneRatio(state: TrainingTrackerState): number {
  if (state.totalTrackedSeconds <= 0) return 1;
  const surgeExtraWeight =
    state.type === 'z2_group' || state.type === 'recon'
      ? state.surgeSeconds * 0.5
      : 0;
  return clamp(
    state.inZoneSeconds / (state.totalTrackedSeconds + surgeExtraWeight),
    0,
    1
  );
}

type InstantBandState = 'in-zone' | 'too-easy' | 'too-hard' | 'surge';

function classifyPowerBand(
  type: TrainingSessionType,
  pctCp: number,
  band: TrainingZoneBand,
  sample: TrainingTickSample
): InstantBandState {
  if (pctCp > band.surgeCeilingPctCp) {
    return 'surge';
  }
  if (pctCp > band.maxPctCp) {
    return 'too-hard';
  }
  if (pctCp < band.minPctCp) {
    // Chaingang allows coasting (< 0.50 CP) and drafting/descending recovery without penalty
    if (
      type === 'chaingang' &&
      (sample.isDrafting || (sample.gradePct ?? 0) < -2)
    ) {
      return 'in-zone';
    }
    return 'too-easy';
  }
  return 'in-zone';
}

export function stepTrainingTracker(
  state: TrainingTrackerState,
  sample: TrainingTickSample,
  dtSeconds: number
): TrainingTrackerState {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return state;
  }

  const prevElapsed = state.elapsedSeconds;
  const nextElapsed = prevElapsed + dtSeconds;
  const nextActiveSeconds = state.activeSeconds + dtSeconds;

  // Compute exact tracked portion of dt outside the 60s warmup window (dt-independent)
  let trackedDt = 0;
  if (!sample.isWarmup) {
    if (prevElapsed >= TRAINING_WARMUP_SECONDS) {
      trackedDt = dtSeconds;
    } else if (nextElapsed > TRAINING_WARMUP_SECONDS) {
      trackedDt = nextElapsed - TRAINING_WARMUP_SECONDS;
    }
  }

  if (trackedDt <= 0) {
    return {
      ...state,
      elapsedSeconds: nextElapsed,
      activeSeconds: nextActiveSeconds,
      lastStatus: 'warmup',
      surgeWarningActive: false,
    };
  }

  const band = getTrainingZoneBand(state.type, sample.activeIntervalTarget);
  const pctCp = Math.max(0, sample.powerWatts) / state.referenceCpWatts;
  const instantBand = classifyPowerBand(state.type, pctCp, band, sample);

  let totalTrackedSeconds = state.totalTrackedSeconds;
  let inZoneSeconds = state.inZoneSeconds;
  let outOfZoneSeconds = state.outOfZoneSeconds;
  let surgeSeconds = state.surgeSeconds;
  let graceRemainingSec = state.graceRemainingSec;
  let lastStatus: TrainingHudStatus = 'in-zone';
  let surgeWarningActive = false;

  if (instantBand === 'in-zone') {
    totalTrackedSeconds += trackedDt;
    inZoneSeconds += trackedDt;
    graceRemainingSec = Math.min(
      TRAINING_GRACE_BUFFER_SECONDS,
      graceRemainingSec + trackedDt * TRAINING_GRACE_RECOVERY_RATE
    );
    lastStatus = 'in-zone';
    surgeWarningActive = false;
  } else {
    const graceUsed = Math.min(graceRemainingSec, trackedDt);
    const penaltyDt = trackedDt - graceUsed;
    graceRemainingSec = Math.max(0, graceRemainingSec - graceUsed);

    // Buffered grace time does not penalize inZoneRatio
    if (graceUsed > 0) {
      totalTrackedSeconds += graceUsed;
      inZoneSeconds += graceUsed;
    }

    if (penaltyDt > 0) {
      totalTrackedSeconds += penaltyDt;
      outOfZoneSeconds += penaltyDt;
      if (instantBand === 'surge') {
        surgeSeconds += penaltyDt;
        lastStatus = 'too-hard';
        surgeWarningActive = true;
      } else if (instantBand === 'too-hard') {
        lastStatus = 'too-hard';
        surgeWarningActive = false;
      } else {
        lastStatus = 'too-easy';
        surgeWarningActive = false;
      }
    } else {
      lastStatus = 'grace';
      surgeWarningActive = false;
    }
  }

  // --- Micro-Objective 1: Smooth Relay ---
  const relayTargetSec = state.type === 'chaingang' ? 45 : 60;
  let smoothRelaySeconds = state.smoothRelaySeconds;
  let smoothRelayGraceRemainingSec = state.smoothRelayGraceRemainingSec;
  let smoothRelayCompleted = state.smoothRelayCompleted;

  if (!smoothRelayCompleted) {
    if (sample.isOnFront) {
      const targetPullWatts =
        sample.targetPullWatts && sample.targetPullWatts > 0
          ? sample.targetPullWatts
          : state.referenceCpWatts * ((band.minPctCp + band.maxPctCp) / 2);
      const relError =
        Math.abs(sample.powerWatts - targetPullWatts) / Math.max(1, targetPullWatts);

      if (relError <= SMOOTH_RELAY_TOLERANCE_RATIO) {
        smoothRelaySeconds += trackedDt;
        smoothRelayGraceRemainingSec = SMOOTH_RELAY_GRACE_SECONDS;
      } else {
        const relayGraceUsed = Math.min(smoothRelayGraceRemainingSec, trackedDt);
        const relayOverflow = trackedDt - relayGraceUsed;
        smoothRelayGraceRemainingSec = Math.max(
          0,
          smoothRelayGraceRemainingSec - relayGraceUsed
        );
        if (relayOverflow > 0) {
          smoothRelaySeconds = 0;
        } else {
          smoothRelaySeconds += relayGraceUsed;
        }
      }

      if (smoothRelaySeconds >= relayTargetSec) {
        smoothRelaySeconds = relayTargetSec;
        smoothRelayCompleted = true;
      }
    } else {
      smoothRelaySeconds = 0;
      smoothRelayGraceRemainingSec = SMOOTH_RELAY_GRACE_SECONDS;
    }
  }

  // --- Micro-Objective 2: Wheel Discipline ---
  let wheelDisciplineSeconds = state.wheelDisciplineSeconds;
  let wheelDisciplineCompleted = state.wheelDisciplineCompleted;

  if (!wheelDisciplineCompleted) {
    const inTightDraft =
      sample.draftEfficiency >= WHEEL_DISCIPLINE_MIN_DRAFT &&
      sample.gapToGroupMeters <= WHEEL_DISCIPLINE_MAX_GAP_METERS;
    if (inTightDraft) {
      wheelDisciplineSeconds = Math.min(
        WHEEL_DISCIPLINE_TARGET_SECONDS,
        wheelDisciplineSeconds + trackedDt
      );
      if (wheelDisciplineSeconds >= WHEEL_DISCIPLINE_TARGET_SECONDS) {
        wheelDisciplineCompleted = true;
      }
    }
  }

  // --- Micro-Objective 3b (chaingang): Clean Rotations (Through-and-Off) ---
  let currentFrontTurnSeconds = state.currentFrontTurnSeconds;
  let awaitingDraftRecovery = state.awaitingDraftRecovery;
  let currentDraftRecoverySeconds = state.currentDraftRecoverySeconds;
  let cleanRotationsCount = state.cleanRotationsCount;
  let cleanRotationsCompleted = state.cleanRotationsCompleted;

  if (state.type === 'chaingang' && !cleanRotationsCompleted) {
    if (sample.isOnFront) {
      currentDraftRecoverySeconds = 0;
      currentFrontTurnSeconds += trackedDt;
      if (currentFrontTurnSeconds >= CLEAN_ROTATION_TURN_SECONDS) {
        awaitingDraftRecovery = true;
      }
    } else {
      currentFrontTurnSeconds = 0;
      if (awaitingDraftRecovery && (sample.isDrafting || sample.draftEfficiency >= 0.5)) {
        currentDraftRecoverySeconds += trackedDt;
        if (currentDraftRecoverySeconds >= CLEAN_ROTATION_TURN_SECONDS) {
          cleanRotationsCount += 1;
          awaitingDraftRecovery = false;
          currentDraftRecoverySeconds = 0;
          if (cleanRotationsCount >= CLEAN_ROTATIONS_TARGET_COUNT) {
            cleanRotationsCount = CLEAN_ROTATIONS_TARGET_COUNT;
            cleanRotationsCompleted = true;
          }
        }
      }
    }
  }

  return {
    ...state,
    elapsedSeconds: nextElapsed,
    activeSeconds: nextActiveSeconds,
    totalTrackedSeconds,
    inZoneSeconds,
    outOfZoneSeconds,
    surgeSeconds,
    graceRemainingSec,
    lastStatus,
    surgeWarningActive,
    smoothRelaySeconds,
    smoothRelayGraceRemainingSec,
    smoothRelayCompleted,
    wheelDisciplineSeconds,
    wheelDisciplineCompleted,
    currentFrontTurnSeconds,
    awaitingDraftRecovery,
    currentDraftRecoverySeconds,
    cleanRotationsCount,
    cleanRotationsCompleted,
  };
}

export function getTrainingGoalsProgress(
  state: TrainingTrackerState
): PacelineGoalProgress[] {
  const relayTargetSec = state.type === 'chaingang' ? 45 : 60;
  const inZoneRatio = computeEffectiveInZoneRatio(state);

  const smoothRelay: PacelineGoalProgress = {
    id: 'smooth_relay',
    label: 'Smooth Relay',
    completed: state.smoothRelayCompleted,
    progress: clamp(state.smoothRelaySeconds / relayTargetSec, 0, 1),
    currentValue: Math.round(state.smoothRelaySeconds),
    targetValue: relayTargetSec,
    unit: 's',
  };

  const wheelDiscipline: PacelineGoalProgress = {
    id: 'wheel_discipline',
    label: 'Wheel Discipline',
    completed: state.wheelDisciplineCompleted,
    progress: clamp(
      state.wheelDisciplineSeconds / WHEEL_DISCIPLINE_TARGET_SECONDS,
      0,
      1
    ),
    currentValue: Math.round(state.wheelDisciplineSeconds),
    targetValue: WHEEL_DISCIPLINE_TARGET_SECONDS,
    unit: 's',
  };

  if (state.type === 'chaingang') {
    const cleanRotations: PacelineGoalProgress = {
      id: 'clean_rotations',
      label: 'Through-and-Off',
      completed: state.cleanRotationsCompleted,
      progress: clamp(
        state.cleanRotationsCount / CLEAN_ROTATIONS_TARGET_COUNT,
        0,
        1
      ),
      currentValue: state.cleanRotationsCount,
      targetValue: CLEAN_ROTATIONS_TARGET_COUNT,
      unit: 'rotations',
    };
    return [smoothRelay, wheelDiscipline, cleanRotations];
  }

  const zoneLockCompleted =
    state.totalTrackedSeconds >= ZONE_LOCK_MIN_TRACKED_SECONDS &&
    inZoneRatio >= ZONE_LOCK_MIN_RATIO;
  const zoneLockProgress =
    inZoneRatio >= ZONE_LOCK_MIN_RATIO
      ? clamp(state.totalTrackedSeconds / ZONE_LOCK_MIN_TRACKED_SECONDS, 0, 1)
      : clamp(
          (state.totalTrackedSeconds / ZONE_LOCK_MIN_TRACKED_SECONDS) *
            (inZoneRatio / ZONE_LOCK_MIN_RATIO),
          0,
          0.99
        );

  const zoneLock: PacelineGoalProgress = {
    id: 'zone_lock',
    label: 'Steady Engine',
    completed: zoneLockCompleted,
    progress: zoneLockCompleted ? 1 : zoneLockProgress,
    currentValue: Math.round(
      Math.min(state.totalTrackedSeconds, ZONE_LOCK_MIN_TRACKED_SECONDS)
    ),
    targetValue: ZONE_LOCK_MIN_TRACKED_SECONDS,
    unit: 's',
  };

  return [smoothRelay, wheelDiscipline, zoneLock];
}

export function getTrainingHudSnapshot(
  state: TrainingTrackerState
): TrainingHudSnapshot {
  return {
    status: state.lastStatus,
    inZoneRatio: Number(computeEffectiveInZoneRatio(state).toFixed(4)),
    activeMinutes: Number((state.activeSeconds / 60).toFixed(2)),
    activeSeconds: Number(state.activeSeconds.toFixed(1)),
    surgeWarningActive: state.surgeWarningActive,
    goals: getTrainingGoalsProgress(state),
  };
}

export function finalizeTrainingSession(
  state: TrainingTrackerState,
  context: TrainingFinalizeContext
): FinalizedTrainingSession {
  const inZoneRatio = Number(computeEffectiveInZoneRatio(state).toFixed(4));
  const activeMinutes = Number((state.activeSeconds / 60).toFixed(2));
  // Check exact elapsed active seconds so 4:59 (299s) never rounds up to 5.0m
  const eligibleForRewards = state.activeSeconds >= MIN_BANKABLE_TRAINING_MINUTES * 60;

  if (!eligibleForRewards) {
    const metrics: TrainingRideMetrics = {
      type: state.type,
      activeMinutes,
      inZoneRatio,
      pacelineGoalsHit: 0,
      sessionsAlreadyInBlock: context.sessionsAlreadyInBlock,
      rodeWithTeamLeader: context.rodeWithTeamLeader,
    };
    return {
      eligibleForRewards: false,
      metrics,
      reward: {
        eligibleForRewards: false,
        totalXp: 0,
        specificXp: 0,
        flexXp: 0,
        fatigueDelta: 0,
        dsTrustDelta: 0,
      },
      completedGoals: [],
      reconBuffEarned: false,
    };
  }

  const goals = getTrainingGoalsProgress(state);
  const completedGoals = goals.filter((g) => g.completed).map((g) => g.id);

  const metrics: TrainingRideMetrics = {
    type: state.type,
    activeMinutes,
    inZoneRatio,
    pacelineGoalsHit: completedGoals.length,
    sessionsAlreadyInBlock: context.sessionsAlreadyInBlock,
    rodeWithTeamLeader: context.rodeWithTeamLeader,
  };

  const reward = calculateTrainingReward(metrics);
  const reconBuffEarned =
    state.type === 'recon' &&
    activeMinutes >= RECON_BUFF_MIN_MINUTES &&
    inZoneRatio >= RECON_BUFF_MIN_IN_ZONE_RATIO;

  return {
    eligibleForRewards: true,
    metrics,
    reward,
    completedGoals,
    reconBuffEarned,
  };
}
