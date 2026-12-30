/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  calculateTrainingReward,
  getTrainingTargetStat,
  MIN_BANKABLE_TRAINING_MINUTES,
  type StatKey,
  type TrainingRewardResult,
  type TrainingRideMetrics,
  type TrainingSessionType,
} from './careerProgression.ts';
import type { UserPowerProfile } from '../game/types.ts';

export { MIN_BANKABLE_TRAINING_MINUTES };
export const TRAINING_WARMUP_SECONDS = 60;
export const TRAINING_GRACE_BUFFER_SECONDS = 5.0;
export const TRAINING_GRACE_RECOVERY_RATE = 2.5; // Restores full 5s buffer after 2s back in-zone
export const TRAINING_WORKOUT_SMOOTHING_SEC = 3.0;
export const TRAINING_WORKOUT_SPRINT_SMOOTHING_SEC = 1.0;
export const TRAINING_WORKOUT_GRACE_DEBOUNCE_SEC = 1.2;
export const TRAINING_WORKOUT_STEP_TRANSITION_GRACE_SEC = 4.0;
export const SMOOTH_RELAY_TOLERANCE_RATIO = 0.06;
export const SMOOTH_RELAY_GRACE_SECONDS = 3.0;
export const WHEEL_DISCIPLINE_TARGET_SECONDS = 180;
export const WHEEL_DISCIPLINE_MIN_DRAFT = 0.80;
export const WHEEL_DISCIPLINE_MAX_GAP_METERS = 4.0;
export const PACK_FLOW_TARGET_SECONDS = 300;
export const PACK_FLOW_MAX_GAP_METERS = 4.0;
export const ZONE_LOCK_MIN_TRACKED_SECONDS = 600;
export const ZONE_LOCK_MIN_RATIO = 0.85;
export const CLEAN_ROTATIONS_TARGET_COUNT = 3;
export const CLEAN_ROTATION_TURN_SECONDS = 20;
export const INTERVAL_LOCK_MIN_TRACKED_SECONDS = 300;
export const INTERVAL_LOCK_MIN_RATIO = 0.85;
export const SMOOTH_EXECUTION_STEP_MIN_RATIO = 0.80;
export const SMOOTH_EXECUTION_MIN_STEP_SECONDS = 3;
export const SMOOTH_EXECUTION_FALLBACK_SECONDS = 600;
export const FULL_SESSION_COMPLETION_RATIO = 0.95;
export const RECON_BUFF_MIN_MINUTES = 15;
export const RECON_BUFF_MIN_IN_ZONE_RATIO = 0.75;

export type TrainingGoalMode = 'paceline' | 'bot_erg' | 'workout';

export interface ZoneWorkByStat {
  criticalPower: number;
  wPrimeJoules: number;
  maxSprintPower: number;
}

export interface CreateTrainingTrackerOptions {
  type: TrainingSessionType;
  referenceCpWatts: number;
  targetDurationSec?: number;
  goalMode?: TrainingGoalMode;
}

export type TrainingHudStatus =
  | 'warmup'
  | 'in-zone'
  | 'grace'
  | 'too-hard'
  | 'too-easy';

export type PacelineGoalId =
  | 'smooth_relay'
  | 'wheel_discipline'
  | 'pack_flow'
  | 'zone_lock'
  | 'clean_rotations'
  | 'interval_lock'
  | 'smooth_execution'
  | 'full_session';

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
  stepId?: string;
}

export interface PacelineGoalProgress {
  id: PacelineGoalId;
  label: string;
  completed: boolean;
  progress: number;              // 0..1
  currentValue: number;
  targetValue: number;
  unit: 's' | 'rotations' | 'steps' | '%';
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
  goalMode: TrainingGoalMode;
  referenceCpWatts: number;
  targetDurationSec?: number;
  zoneWorkByStat: ZoneWorkByStat;
  stepStats: Record<string, { trackedSeconds: number; inZoneSeconds: number }>;
  elapsedSeconds: number;
  activeSeconds: number;
  totalTrackedSeconds: number;
  inZoneSeconds: number;
  outOfZoneSeconds: number;
  surgeSeconds: number;
  graceRemainingSec: number;
  lastStatus: TrainingHudStatus;
  surgeWarningActive: boolean;
  // Workout-mode anti-flicker smoothing for unsmoothed trainers (e.g., Stages SB200)
  powerWindow?: Array<{ t: number; w: number }>;
  outOfZoneDebounceSec?: number;
  stepTransitionGraceRemainingSec?: number;
  lastSeenStepId?: string;
  // Micro-objective 1: Smooth Relay
  smoothRelaySeconds: number;
  smoothRelayGraceRemainingSec: number;
  smoothRelayCompleted: boolean;
  // Micro-objective 2: Wheel Discipline
  wheelDisciplineSeconds: number;
  wheelDisciplineCompleted: boolean;
  // Micro-objective 2b (bot_erg): Pack Flow
  packFlowSeconds: number;
  packFlowCompleted: boolean;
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
  trainingFocus?: StatKey;
  workoutCompletedFlag?: boolean;
}

export interface FinalizedTrainingSession {
  eligibleForRewards: boolean;
  completedPrescribedWorkout: boolean;
  specificStatSplit: Partial<Record<StatKey, number>>;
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
  team_shootout: { minPctCp: 0.70, maxPctCp: 1.25, surgeCeilingPctCp: 2.50 },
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

/**
 * Resolves the live wattage and target pull wattage on the same CP basis as
 * `resolveReferenceCpWatts`: raw human trainer watts in Smart Trainer Mode,
 * and simulated pro watts in non-trainer mode.
 */
export function resolveTrainingSampleWatts(params: {
  smartTrainerMode: boolean;
  realTrainerWatts?: number | null;
  rawBleWatts?: number | null;
  simProWatts: number;
  targetRealWatts?: number | null;
  targetProWatts?: number | null;
  workoutTargetWatts?: number | null;
}): { powerWatts: number; targetPullWatts: number | undefined } {
  const powerWatts = params.smartTrainerMode
    ? Math.max(0, params.realTrainerWatts ?? params.rawBleWatts ?? 0)
    : Math.max(0, params.simProWatts || 0);
  const targetPullWatts =
    params.workoutTargetWatts !== undefined && params.workoutTargetWatts !== null
      ? params.workoutTargetWatts
      : params.smartTrainerMode
        ? (params.targetRealWatts ?? undefined)
        : (params.targetProWatts ?? undefined);
  return { powerWatts, targetPullWatts };
}

export function getTrainingZoneBand(
  type: TrainingSessionType,
  activeIntervalTarget?: ActiveIntervalTarget
): TrainingZoneBand {
  if (activeIntervalTarget) {
    const minPctCp = Math.max(0, activeIntervalTarget.minPctCp);
    const maxPctCp = Math.max(minPctCp, activeIntervalTarget.maxPctCp);
    const surgeMargin =
      type === 'z2_group' || type === 'recon'
        ? 0.06
        : maxPctCp >= 2.0
          ? 0.50
          : 0.15;
    return {
      minPctCp,
      maxPctCp,
      surgeCeilingPctCp: Number((maxPctCp + surgeMargin).toFixed(3)),
    };
  }
  return DEFAULT_ZONE_BANDS[type];
}

export interface DynamicErgTargetBand {
  targetWatts: number;
  minWatts: number;
  maxWatts: number;
  minPctCp: number;
  maxPctCp: number;
}

/**
 * Centers the session's zone band around a user-adjusted ERG or Bot ERG wattage
 * so coach evaluation and the displayed TARGET window stay aligned with the watts you set.
 */
export function computeAdjustedTargetBand(params: {
  type: TrainingSessionType;
  referenceCpWatts: number;
  targetWatts: number;
}): DynamicErgTargetBand {
  const refCp = Math.max(
    100,
    Number.isFinite(params.referenceCpWatts) ? params.referenceCpWatts : 250
  );
  const safeTargetWatts = Math.max(
    0,
    Number.isFinite(params.targetWatts) ? params.targetWatts : 0
  );
  const baseBand = DEFAULT_ZONE_BANDS[params.type];
  const halfWidthPctCp = Math.max(0.05, (baseBand.maxPctCp - baseBand.minPctCp) / 2);
  const centerPctCp = safeTargetWatts / refCp;
  const minPctCp = Math.max(0.15, Number((centerPctCp - halfWidthPctCp).toFixed(4)));
  const maxPctCp = Number((centerPctCp + halfWidthPctCp).toFixed(4));
  return {
    targetWatts: Math.round(safeTargetWatts),
    minWatts: Math.round(minPctCp * refCp),
    maxWatts: Math.round(maxPctCp * refCp),
    minPctCp,
    maxPctCp,
  };
}

/**
 * Resolves the live coach evaluation target for any training mode (Terrain, ERG, Bot ERG),
 * including custom wattage targets on free rides (e.g. Z2 coffee ride) and Bot ERG workout offsets.
 */
export function resolveDynamicTrainingTarget(params: {
  type: TrainingSessionType;
  referenceCpWatts: number;
  controlMode: 'terrain' | 'erg' | 'bot_erg';
  manualErgWatts?: number | null;
  botErgTargetWatts?: number | null;
  botErgWorkoutOffsetWatts?: number | null;
  workoutSample?: {
    isComplete: boolean;
    targetWatts: number;
    bandMinPctCp: number;
    bandMaxPctCp: number;
  } | null;
}): DynamicErgTargetBand | null {
  const refCp = Math.max(
    100,
    Number.isFinite(params.referenceCpWatts) ? params.referenceCpWatts : 250
  );
  const wSample = params.workoutSample;
  if (wSample && !wSample.isComplete) {
    const offsetW =
      params.controlMode === 'bot_erg' &&
      typeof params.botErgWorkoutOffsetWatts === 'number' &&
      Number.isFinite(params.botErgWorkoutOffsetWatts)
        ? params.botErgWorkoutOffsetWatts
        : 0;
    const offsetPctCp = offsetW / refCp;
    const minPctCp = Math.max(0.15, Number((wSample.bandMinPctCp + offsetPctCp).toFixed(4)));
    const maxPctCp = Math.max(minPctCp, Number((wSample.bandMaxPctCp + offsetPctCp).toFixed(4)));
    const targetWatts = Math.max(0, Math.round(wSample.targetWatts + offsetW));
    return {
      targetWatts,
      minWatts: Math.round(minPctCp * refCp),
      maxWatts: Math.round(maxPctCp * refCp),
      minPctCp,
      maxPctCp,
    };
  }
  if (
    params.controlMode === 'bot_erg' &&
    typeof params.botErgTargetWatts === 'number' &&
    Number.isFinite(params.botErgTargetWatts) &&
    params.botErgTargetWatts > 0
  ) {
    return computeAdjustedTargetBand({
      type: params.type,
      referenceCpWatts: refCp,
      targetWatts: params.botErgTargetWatts,
    });
  }
  if (
    params.controlMode === 'erg' &&
    typeof params.manualErgWatts === 'number' &&
    Number.isFinite(params.manualErgWatts) &&
    params.manualErgWatts > 0
  ) {
    return computeAdjustedTargetBand({
      type: params.type,
      referenceCpWatts: refCp,
      targetWatts: params.manualErgWatts,
    });
  }
  return null;
}

export function createTrainingTrackerState(
  typeOrOptions: TrainingSessionType | CreateTrainingTrackerOptions,
  referenceCpWattsArg?: number,
  optionsArg?: { targetDurationSec?: number; goalMode?: TrainingGoalMode }
): TrainingTrackerState {
  const type = typeof typeOrOptions === 'string' ? typeOrOptions : typeOrOptions.type;
  const referenceCpWatts =
    typeof typeOrOptions === 'string'
      ? (referenceCpWattsArg ?? 250)
      : typeOrOptions.referenceCpWatts;
  const rawTargetDuration =
    typeof typeOrOptions === 'string'
      ? optionsArg?.targetDurationSec
      : typeOrOptions.targetDurationSec;
  const targetDurationSec =
    typeof rawTargetDuration === 'number' &&
    Number.isFinite(rawTargetDuration) &&
    rawTargetDuration > 0
      ? rawTargetDuration
      : undefined;
  const explicitGoalMode =
    typeof typeOrOptions === 'string' ? optionsArg?.goalMode : typeOrOptions.goalMode;
  const defaultGoalMode: TrainingGoalMode =
    type === 'intervals_threshold' ||
    type === 'intervals_vo2' ||
    type === 'intervals_sprint'
      ? 'workout'
      : 'paceline';
  const goalMode: TrainingGoalMode = explicitGoalMode ?? defaultGoalMode;

  return {
    type,
    goalMode,
    referenceCpWatts: Math.max(100, referenceCpWatts),
    ...(targetDurationSec !== undefined ? { targetDurationSec } : {}),
    zoneWorkByStat: {
      criticalPower: 0,
      wPrimeJoules: 0,
      maxSprintPower: 0,
    },
    stepStats: {},
    elapsedSeconds: 0,
    activeSeconds: 0,
    totalTrackedSeconds: 0,
    inZoneSeconds: 0,
    outOfZoneSeconds: 0,
    surgeSeconds: 0,
    graceRemainingSec: TRAINING_GRACE_BUFFER_SECONDS,
    lastStatus: 'warmup',
    surgeWarningActive: false,
    powerWindow: [],
    outOfZoneDebounceSec: 0,
    stepTransitionGraceRemainingSec: 0,
    smoothRelaySeconds: 0,
    smoothRelayGraceRemainingSec: SMOOTH_RELAY_GRACE_SECONDS,
    smoothRelayCompleted: false,
    wheelDisciplineSeconds: 0,
    wheelDisciplineCompleted: false,
    packFlowSeconds: 0,
    packFlowCompleted: false,
    currentFrontTurnSeconds: 0,
    awaitingDraftRecovery: false,
    currentDraftRecoverySeconds: 0,
    cleanRotationsCount: 0,
    cleanRotationsCompleted: false,
  };
}

/**
 * Normalizes live intensity-weighted zone work into a Specific XP split summing to 1.0,
 * pruning negligible noise buckets (< 4% share) so pure Z2 rides cleanly award 100% CP.
 */
export function computeLiveSpecificStatSplit(
  zoneWorkByStat: ZoneWorkByStat,
  fallbackStat: StatKey
): Partial<Record<StatKey, number>> {
  const entries: Array<[StatKey, number]> = [
    ['criticalPower', Math.max(0, zoneWorkByStat.criticalPower || 0)],
    ['wPrimeJoules', Math.max(0, zoneWorkByStat.wPrimeJoules || 0)],
    ['maxSprintPower', Math.max(0, zoneWorkByStat.maxSprintPower || 0)],
  ];
  const rawTotal = entries.reduce((sum, [, val]) => sum + val, 0);
  if (rawTotal <= 0) {
    return { [fallbackStat]: 1 };
  }

  const kept = entries.filter(([, val]) => val / rawTotal >= 0.04);
  if (kept.length === 0) {
    return { [fallbackStat]: 1 };
  }

  const keptTotal = kept.reduce((sum, [, val]) => sum + val, 0);
  const split: Partial<Record<StatKey, number>> = {};
  let sumRounded = 0;
  let largestStat: StatKey = kept[0][0];
  let largestVal = -1;

  for (const [stat, val] of kept) {
    const frac = Math.round((val / keptTotal) * 10000) / 10000;
    split[stat] = frac;
    sumRounded += frac;
    if (val > largestVal) {
      largestVal = val;
      largestStat = stat;
    }
  }

  const drift = Math.round((1 - sumRounded) * 10000) / 10000;
  if (drift !== 0) {
    split[largestStat] = Math.round(((split[largestStat] ?? 0) + drift) * 10000) / 10000;
  }

  return split;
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
  const rawPowerW = Math.max(0, sample.powerWatts);
  const isWorkoutMode = state.goalMode === 'workout';

  let nextPowerWindow = state.powerWindow ?? [];
  let nextOutOfZoneDebounceSec = state.outOfZoneDebounceSec ?? 0;
  let nextStepTransitionGraceSec = state.stepTransitionGraceRemainingSec ?? 0;
  let nextLastSeenStepId = state.lastSeenStepId;

  let evalPowerW = rawPowerW;
  let inStepTransitionBuffer = false;

  if (isWorkoutMode) {
    const targetMidPctCp = sample.activeIntervalTarget
      ? (sample.activeIntervalTarget.minPctCp + sample.activeIntervalTarget.maxPctCp) / 2
      : (band.minPctCp + band.maxPctCp) / 2;
    const smoothWindowSec =
      targetMidPctCp > 1.3
        ? TRAINING_WORKOUT_SPRINT_SMOOTHING_SEC
        : TRAINING_WORKOUT_SMOOTHING_SEC;

    if (sample.stepId) {
      if (nextLastSeenStepId && nextLastSeenStepId !== sample.stepId) {
        nextStepTransitionGraceSec = TRAINING_WORKOUT_STEP_TRANSITION_GRACE_SEC;
        nextOutOfZoneDebounceSec = 0;
        nextPowerWindow = [{ t: nextElapsed, w: rawPowerW }];
      } else {
        const cutoff = nextElapsed - smoothWindowSec;
        nextPowerWindow = [
          ...nextPowerWindow.filter((p) => p.t >= cutoff),
          { t: nextElapsed, w: rawPowerW },
        ];
      }
      nextLastSeenStepId = sample.stepId;
    } else {
      const cutoff = nextElapsed - smoothWindowSec;
      nextPowerWindow = [
        ...nextPowerWindow.filter((p) => p.t >= cutoff),
        { t: nextElapsed, w: rawPowerW },
      ];
    }

    if (nextPowerWindow.length > 0) {
      let sumW = 0;
      for (let i = 0; i < nextPowerWindow.length; i++) {
        sumW += nextPowerWindow[i].w;
      }
      evalPowerW = sumW / nextPowerWindow.length;
    }

    if (nextStepTransitionGraceSec > 0) {
      nextStepTransitionGraceSec = Math.max(0, nextStepTransitionGraceSec - trackedDt);
      inStepTransitionBuffer = true;
    }
  }

  const pctCp = rawPowerW / state.referenceCpWatts;
  const evalPctCp = evalPowerW / state.referenceCpWatts;
  let instantBand = classifyPowerBand(state.type, evalPctCp, band, sample);

  const prevWork = state.zoneWorkByStat ?? {
    criticalPower: 0,
    wPrimeJoules: 0,
    maxSprintPower: 0,
  };
  let nextWork = prevWork;
  if (pctCp >= 0.40) {
    if (pctCp <= 1.04) {
      nextWork = {
        ...prevWork,
        criticalPower: prevWork.criticalPower + pctCp * trackedDt,
      };
    } else if (pctCp <= 1.35) {
      nextWork = {
        ...prevWork,
        wPrimeJoules: prevWork.wPrimeJoules + pctCp * 1.8 * trackedDt,
      };
    } else {
      nextWork = {
        ...prevWork,
        maxSprintPower: prevWork.maxSprintPower + pctCp * 3.0 * trackedDt,
      };
    }
  }

  // Apply workout-mode step-transition buffer & out-of-zone debounce so unsmoothed
  // smart bikes (e.g., Stages SB200) don't flicker Grace for 1-2s pedal ripple.
  if (isWorkoutMode && instantBand !== 'in-zone') {
    if (inStepTransitionBuffer) {
      instantBand = 'in-zone';
      nextOutOfZoneDebounceSec = 0;
    } else if (nextOutOfZoneDebounceSec < TRAINING_WORKOUT_GRACE_DEBOUNCE_SEC) {
      nextOutOfZoneDebounceSec += trackedDt;
      if (nextOutOfZoneDebounceSec < TRAINING_WORKOUT_GRACE_DEBOUNCE_SEC) {
        instantBand = 'in-zone';
      }
    }
  } else if (isWorkoutMode) {
    nextOutOfZoneDebounceSec = 0;
  }

  let totalTrackedSeconds = state.totalTrackedSeconds;
  let inZoneSeconds = state.inZoneSeconds;
  let outOfZoneSeconds = state.outOfZoneSeconds;
  let surgeSeconds = state.surgeSeconds;
  let graceRemainingSec = state.graceRemainingSec;
  let lastStatus: TrainingHudStatus = 'in-zone';
  let surgeWarningActive = false;
  let tickInZoneDt = 0;

  if (instantBand === 'in-zone') {
    totalTrackedSeconds += trackedDt;
    inZoneSeconds += trackedDt;
    tickInZoneDt = trackedDt;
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
      tickInZoneDt = graceUsed;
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

  let nextStepStats = state.stepStats ?? {};
  if (state.goalMode === 'workout' && sample.stepId && trackedDt > 0) {
    const prevStep = nextStepStats[sample.stepId] ?? {
      trackedSeconds: 0,
      inZoneSeconds: 0,
    };
    nextStepStats = {
      ...nextStepStats,
      [sample.stepId]: {
        trackedSeconds: prevStep.trackedSeconds + trackedDt,
        inZoneSeconds: prevStep.inZoneSeconds + tickInZoneDt,
      },
    };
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
      state.goalMode === 'bot_erg'
        ? sample.gapToGroupMeters <= WHEEL_DISCIPLINE_MAX_GAP_METERS &&
          !sample.isOnFront &&
          !surgeWarningActive
        : sample.draftEfficiency >= WHEEL_DISCIPLINE_MIN_DRAFT &&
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

  // --- Micro-Objective 2b (bot_erg): Pack Flow ---
  let packFlowSeconds = state.packFlowSeconds ?? 0;
  let packFlowCompleted = state.packFlowCompleted ?? false;

  if (!packFlowCompleted) {
    const inSmoothPack =
      sample.gapToGroupMeters <= PACK_FLOW_MAX_GAP_METERS &&
      !surgeWarningActive;
    if (inSmoothPack) {
      packFlowSeconds = Math.min(
        PACK_FLOW_TARGET_SECONDS,
        packFlowSeconds + trackedDt
      );
      if (packFlowSeconds >= PACK_FLOW_TARGET_SECONDS) {
        packFlowCompleted = true;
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
    zoneWorkByStat: nextWork,
    stepStats: nextStepStats,
    elapsedSeconds: nextElapsed,
    activeSeconds: nextActiveSeconds,
    totalTrackedSeconds,
    inZoneSeconds,
    outOfZoneSeconds,
    surgeSeconds,
    graceRemainingSec,
    lastStatus,
    surgeWarningActive,
    powerWindow: nextPowerWindow,
    outOfZoneDebounceSec: nextOutOfZoneDebounceSec,
    stepTransitionGraceRemainingSec: nextStepTransitionGraceSec,
    lastSeenStepId: nextLastSeenStepId,
    smoothRelaySeconds,
    smoothRelayGraceRemainingSec,
    smoothRelayCompleted,
    wheelDisciplineSeconds,
    wheelDisciplineCompleted,
    packFlowSeconds,
    packFlowCompleted,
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
  const inZoneRatio = computeEffectiveInZoneRatio(state);

  if (state.goalMode === 'workout') {
    // 1. Interval Lock: >= 85% in-zone across >= 300 tracked seconds
    const intervalLockCompleted =
      state.totalTrackedSeconds >= INTERVAL_LOCK_MIN_TRACKED_SECONDS &&
      inZoneRatio >= INTERVAL_LOCK_MIN_RATIO;
    const intervalLockProgress =
      inZoneRatio >= INTERVAL_LOCK_MIN_RATIO
        ? clamp(state.totalTrackedSeconds / INTERVAL_LOCK_MIN_TRACKED_SECONDS, 0, 1)
        : clamp(
            (state.totalTrackedSeconds / INTERVAL_LOCK_MIN_TRACKED_SECONDS) *
              (inZoneRatio / INTERVAL_LOCK_MIN_RATIO),
            0,
            0.99
          );
    const intervalLock: PacelineGoalProgress = {
      id: 'interval_lock',
      label: 'Interval Lock',
      completed: intervalLockCompleted,
      progress: intervalLockCompleted ? 1 : intervalLockProgress,
      currentValue: Math.round(
        Math.min(state.totalTrackedSeconds, INTERVAL_LOCK_MIN_TRACKED_SECONDS)
      ),
      targetValue: INTERVAL_LOCK_MIN_TRACKED_SECONDS,
      unit: 's',
    };

    // 2. Clean Execution: >= 50% of prescribed work steps (min 2) at >= 80% compliance,
    // or fallback to >= 80% in-zone across 600 tracked seconds when unstepped / single-block
    const recordedSteps = Object.values(state.stepStats ?? {}).filter(
      (s) => s.trackedSeconds >= SMOOTH_EXECUTION_MIN_STEP_SECONDS
    );
    let smoothExecution: PacelineGoalProgress;
    if (recordedSteps.length >= 2) {
      const passingSteps = recordedSteps.filter(
        (s) => s.inZoneSeconds / s.trackedSeconds >= SMOOTH_EXECUTION_STEP_MIN_RATIO
      ).length;
      const targetSteps = Math.max(2, Math.ceil(recordedSteps.length * 0.5));
      const completed = passingSteps >= targetSteps;
      smoothExecution = {
        id: 'smooth_execution',
        label: 'Clean Execution',
        completed,
        progress: completed ? 1 : clamp(passingSteps / targetSteps, 0, 1),
        currentValue: Math.min(passingSteps, targetSteps),
        targetValue: targetSteps,
        unit: 'steps',
      };
    } else {
      const completed =
        state.totalTrackedSeconds >= SMOOTH_EXECUTION_FALLBACK_SECONDS &&
        inZoneRatio >= SMOOTH_EXECUTION_STEP_MIN_RATIO;
      const fallbackProgress =
        inZoneRatio >= SMOOTH_EXECUTION_STEP_MIN_RATIO
          ? clamp(state.totalTrackedSeconds / SMOOTH_EXECUTION_FALLBACK_SECONDS, 0, 1)
          : clamp(
              (state.totalTrackedSeconds / SMOOTH_EXECUTION_FALLBACK_SECONDS) *
                (inZoneRatio / SMOOTH_EXECUTION_STEP_MIN_RATIO),
              0,
              0.99
            );
      smoothExecution = {
        id: 'smooth_execution',
        label: 'Clean Execution',
        completed,
        progress: completed ? 1 : fallbackProgress,
        currentValue: Math.round(
          Math.min(state.totalTrackedSeconds, SMOOTH_EXECUTION_FALLBACK_SECONDS)
        ),
        targetValue: SMOOTH_EXECUTION_FALLBACK_SECONDS,
        unit: 's',
      };
    }

    // 3. Full Session: >= 95% of targetDurationSec
    const targetSec =
      state.targetDurationSec && state.targetDurationSec > 0
        ? state.targetDurationSec
        : 1800;
    const thresholdSec = targetSec * FULL_SESSION_COMPLETION_RATIO;
    const fullSessionCompleted = state.activeSeconds >= thresholdSec;
    const fullSessionProgress = clamp(state.activeSeconds / thresholdSec, 0, 1);
    const fullSession: PacelineGoalProgress = {
      id: 'full_session',
      label: 'Full Session',
      completed: fullSessionCompleted,
      progress: fullSessionCompleted ? 1 : fullSessionProgress,
      currentValue: Math.round(fullSessionProgress * 100),
      targetValue: 100,
      unit: '%',
    };

    return [intervalLock, smoothExecution, fullSession];
  }

  const relayTargetSec = state.type === 'chaingang' ? 45 : 60;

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

  if (state.goalMode === 'bot_erg') {
    const packFlowSeconds = state.packFlowSeconds ?? 0;
    const packFlowCompleted = state.packFlowCompleted ?? false;
    const packFlow: PacelineGoalProgress = {
      id: 'pack_flow',
      label: 'Pack Flow',
      completed: packFlowCompleted,
      progress: clamp(packFlowSeconds / PACK_FLOW_TARGET_SECONDS, 0, 1),
      currentValue: Math.round(packFlowSeconds),
      targetValue: PACK_FLOW_TARGET_SECONDS,
      unit: 's',
    };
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
    return [wheelDiscipline, packFlow, zoneLock];
  }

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
  const fallbackStat = getTrainingTargetStat(state.type);
  const specificStatSplit = computeLiveSpecificStatSplit(
    state.zoneWorkByStat ?? { criticalPower: 0, wPrimeJoules: 0, maxSprintPower: 0 },
    fallbackStat
  );

  if (!eligibleForRewards) {
    const metrics: TrainingRideMetrics = {
      type: state.type,
      activeMinutes,
      inZoneRatio,
      pacelineGoalsHit: 0,
      sessionsAlreadyInBlock: context.sessionsAlreadyInBlock,
      rodeWithTeamLeader: context.rodeWithTeamLeader,
      completedPrescribedWorkout: false,
      ...(context.trainingFocus ? { trainingFocus: context.trainingFocus } : {}),
    };
    return {
      eligibleForRewards: false,
      completedPrescribedWorkout: false,
      specificStatSplit,
      metrics,
      reward: {
        eligibleForRewards: false,
        totalXp: 0,
        specificXp: 0,
        flexXp: 0,
        completionBonusXp: 0,
        completedPrescribedWorkout: false,
        focusBonusXp: 0,
        focusStat: context.trainingFocus ?? null,
        grandTotalXp: 0,
        fatigueDelta: 0,
        dsTrustDelta: 0,
      },
      completedGoals: [],
      reconBuffEarned: false,
    };
  }

  const goals = getTrainingGoalsProgress(state);
  const completedGoals = goals.filter((g) => g.completed).map((g) => g.id);
  const completedPrescribedWorkout = Boolean(
    context.workoutCompletedFlag ||
      (state.targetDurationSec &&
        state.targetDurationSec >= 300 &&
        state.activeSeconds >= state.targetDurationSec * 0.95)
  );

  const metrics: TrainingRideMetrics = {
    type: state.type,
    activeMinutes,
    inZoneRatio,
    pacelineGoalsHit: completedGoals.length,
    sessionsAlreadyInBlock: context.sessionsAlreadyInBlock,
    rodeWithTeamLeader: context.rodeWithTeamLeader,
    completedPrescribedWorkout,
    ...(context.trainingFocus ? { trainingFocus: context.trainingFocus } : {}),
  };

  const reward = calculateTrainingReward(metrics);
  const reconBuffEarned =
    state.type === 'recon' &&
    activeMinutes >= RECON_BUFF_MIN_MINUTES &&
    inZoneRatio >= RECON_BUFF_MIN_IN_ZONE_RATIO;

  return {
    eligibleForRewards: true,
    completedPrescribedWorkout,
    specificStatSplit,
    metrics,
    reward,
    completedGoals,
    reconBuffEarned,
  };
}
