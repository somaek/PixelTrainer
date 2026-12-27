/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TrainingSessionType } from './careerProgression.ts';
import type {
  ParsedStructuredWorkout,
  ParsedWorkoutStep,
  StructuredWorkoutSample,
} from './intervalsWorkoutParser.ts';

export const WORKOUT_TARGET_STEP_WATTS = 5;
export const WORKOUT_MIN_TARGET_WATTS = 50;
export const WORKOUT_MAX_TARGET_WATTS = 1200;
export const WORKOUT_MAX_OFFSET_WATTS = 300;
export const WORKOUT_RESTART_STEP_THRESHOLD_SEC = 3;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function isIntervalSessionType(type: TrainingSessionType): boolean {
  return (
    type === 'intervals_threshold' ||
    type === 'intervals_vo2' ||
    type === 'intervals_sprint'
  );
}

export function clampWorkoutTargetOffsetWatts(offsetWatts: number): number {
  const safe = Number.isFinite(offsetWatts) ? offsetWatts : 0;
  return clamp(Math.round(safe), -WORKOUT_MAX_OFFSET_WATTS, WORKOUT_MAX_OFFSET_WATTS);
}

export function getPowerZoneFill(pctCp: number): string {
  if (pctCp <= 0.56) return '#64748b';
  if (pctCp <= 0.76) return '#34d399';
  if (pctCp <= 0.90) return '#38bdf8';
  if (pctCp <= 1.05) return '#facc15';
  if (pctCp <= 1.20) return '#fb923c';
  return '#fb7185';
}

export function getPowerZoneLabel(pctCp: number): string {
  if (pctCp <= 0.56) return 'Z1 Recovery';
  if (pctCp <= 0.76) return 'Z2 Endurance';
  if (pctCp <= 0.90) return 'Z3 Tempo';
  if (pctCp <= 1.05) return 'Z4 Threshold';
  if (pctCp <= 1.20) return 'Z5 VO2 Max';
  return 'Z6 Anaerobic';
}

/**
 * Applies a fixed live watt offset (in ±5W increments) directly to a sampled workout step,
 * keeping targetWatts and the zone evaluation band tightly aligned within trainer-safe bounds.
 */
export function applyWorkoutWattOffsetToSample(
  sample: StructuredWorkoutSample,
  referenceCpWatts: number,
  offsetWatts: number
): StructuredWorkoutSample {
  if (sample.isComplete || !offsetWatts) return sample;
  const safeCp = Math.max(80, Number.isFinite(referenceCpWatts) ? referenceCpWatts : 250);
  const clampedOffset = clampWorkoutTargetOffsetWatts(offsetWatts);
  const rawNextWatts = sample.targetWatts + clampedOffset;
  const nextTargetWatts = clamp(
    Math.round(rawNextWatts),
    WORKOUT_MIN_TARGET_WATTS,
    WORKOUT_MAX_TARGET_WATTS
  );
  const appliedDeltaW = nextTargetWatts - sample.targetWatts;
  if (appliedDeltaW === 0) return sample;

  const deltaPctCp = appliedDeltaW / safeCp;
  const nextTargetPctCp = round4(clamp(sample.targetPctCp + deltaPctCp, 0.2, 3.5));
  const nextBandMinPctCp = round4(Math.max(0.15, sample.bandMinPctCp + deltaPctCp));
  const nextBandMaxPctCp = round4(Math.max(nextBandMinPctCp, sample.bandMaxPctCp + deltaPctCp));

  return {
    ...sample,
    targetWatts: nextTargetWatts,
    targetPctCp: nextTargetPctCp,
    bandMinPctCp: nextBandMinPctCp,
    bandMaxPctCp: nextBandMaxPctCp,
  };
}

export type ControllerShiftErgAction =
  | { kind: 'workout_bias_pct'; deltaPct: 1 | -1 }
  | { kind: 'manual_erg_watts'; deltaWatts: number }
  | { kind: 'cooldown_erg_watts'; deltaWatts: number };

export interface ResolveControllerShiftErgInput {
  direction: 'up' | 'down';
  cooldownPhase: 'none' | 'prompt' | 'active';
  cooldownMode: 'team-bus-erg' | 'reverse-course' | 'continue-forward' | null;
  trainingControlMode: 'terrain' | 'erg' | 'bot_erg';
  careerWorkoutErgEnabled: boolean;
  hasStructuredWorkout: boolean;
  workoutSampleIsComplete: boolean;
  manualErgWatts: number;
  cooldownErgWatts: number;
}

/**
 * Resolves what a bike shifter gear up/down button should do in non-Bot ERG mode:
 * - Structured workout in ERG mode: adjust intensity bias by ±1%
 * - Free-ride / Cooldown ERG mode: adjust target watts by ±1% (minimum ±1 W)
 * - Bot ERG, Terrain, or Race modes: returns null (no ERG change)
 */
export function resolveControllerShiftErgAction(
  input: ResolveControllerShiftErgInput
): ControllerShiftErgAction | null {
  const sign = input.direction === 'up' ? 1 : -1;

  if (input.trainingControlMode === 'bot_erg') {
    return null;
  }

  if (input.cooldownPhase === 'active') {
    if (input.cooldownMode !== 'team-bus-erg' && input.trainingControlMode !== 'erg') {
      return null;
    }
    const baseW = Number.isFinite(input.cooldownErgWatts) ? input.cooldownErgWatts : 100;
    const stepW = Math.max(1, Math.round(Math.abs(baseW) * 0.01));
    return { kind: 'cooldown_erg_watts', deltaWatts: sign * stepW };
  }

  if (input.trainingControlMode !== 'erg' && !input.careerWorkoutErgEnabled) {
    return null;
  }

  if (input.hasStructuredWorkout && !input.workoutSampleIsComplete) {
    return { kind: 'workout_bias_pct', deltaPct: sign > 0 ? 1 : -1 };
  }

  const baseManualW = Number.isFinite(input.manualErgWatts) ? input.manualErgWatts : 150;
  const stepW = Math.max(1, Math.round(Math.abs(baseManualW) * 0.01));
  return { kind: 'manual_erg_watts', deltaWatts: sign * stepW };
}

export interface IntervalSeekInput {
  workout: ParsedStructuredWorkout;
  trackerElapsedSec: number;
  currentTimelineOffsetSec: number;
  direction: 'prev' | 'next';
  restartThresholdSec?: number;
}

export interface IntervalSeekResult {
  nextTimelineOffsetSec: number;
  targetWorkoutSec: number;
  targetStepIndex: number | null;
  restartedCurrent: boolean;
  isComplete: boolean;
}

/**
 * Computes a non-destructive timeline seek offset so riders can jump Prev/Next
 * between intervals without altering real active ride time, XP, or FIT clocks.
 */
export function computeIntervalSeekOffsetSec(input: IntervalSeekInput): IntervalSeekResult {
  const { workout, direction } = input;
  const trackerElapsedSec = Math.max(0, Number.isFinite(input.trackerElapsedSec) ? input.trackerElapsedSec : 0);
  const currentOffset = Number.isFinite(input.currentTimelineOffsetSec) ? input.currentTimelineOffsetSec : 0;
  const restartThreshold = input.restartThresholdSec ?? WORKOUT_RESTART_STEP_THRESHOLD_SEC;

  if (workout.steps.length === 0 || workout.totalDurationSec <= 0) {
    return {
      nextTimelineOffsetSec: -trackerElapsedSec,
      targetWorkoutSec: 0,
      targetStepIndex: null,
      restartedCurrent: false,
      isComplete: true,
    };
  }

  const currentWorkoutSec = clamp(trackerElapsedSec + currentOffset, 0, workout.totalDurationSec);
  const isCurrentlyComplete = currentWorkoutSec >= workout.totalDurationSec;

  let activeIdx = workout.steps.length - 1;
  if (!isCurrentlyComplete) {
    for (let i = 0; i < workout.steps.length; i++) {
      const step = workout.steps[i];
      if (currentWorkoutSec >= step.startSec && currentWorkoutSec < step.endSec) {
        activeIdx = i;
        break;
      }
    }
  }

  const activeStep = workout.steps[activeIdx];
  let targetWorkoutSec = activeStep.startSec;
  let targetStepIndex: number | null = activeIdx;
  let restartedCurrent = false;
  let isComplete = false;

  if (direction === 'prev') {
    if (isCurrentlyComplete) {
      targetStepIndex = workout.steps.length - 1;
      targetWorkoutSec = workout.steps[targetStepIndex].startSec;
    } else {
      const elapsedInStep = currentWorkoutSec - activeStep.startSec;
      if (elapsedInStep > restartThreshold) {
        targetWorkoutSec = activeStep.startSec;
        targetStepIndex = activeIdx;
        restartedCurrent = true;
      } else if (activeIdx > 0) {
        targetStepIndex = activeIdx - 1;
        targetWorkoutSec = workout.steps[targetStepIndex].startSec;
      } else {
        targetStepIndex = 0;
        targetWorkoutSec = 0;
        restartedCurrent = true;
      }
    }
  } else {
    if (isCurrentlyComplete || activeIdx >= workout.steps.length - 1) {
      targetWorkoutSec = workout.totalDurationSec;
      targetStepIndex = null;
      isComplete = true;
    } else {
      targetStepIndex = activeIdx + 1;
      targetWorkoutSec = workout.steps[targetStepIndex].startSec;
    }
  }

  return {
    nextTimelineOffsetSec: targetWorkoutSec - trackerElapsedSec,
    targetWorkoutSec,
    targetStepIndex,
    restartedCurrent,
    isComplete,
  };
}

function finalizeBuiltInSteps(
  drafts: Array<{
    durationSec: number;
    startPctCp: number;
    endPctCp: number;
    isRamp?: boolean;
    isWarmupOrCooldown?: boolean;
    text?: string;
  }>
): ParsedWorkoutStep[] {
  let cursor = 0;
  return drafts
    .filter((d) => d.durationSec >= 5)
    .map((d, index) => {
      const durationSec = Math.round(d.durationSec);
      const step: ParsedWorkoutStep = {
        id: `builtin-step-${index + 1}`,
        index,
        startSec: cursor,
        endSec: cursor + durationSec,
        durationSec,
        startPctCp: round4(d.startPctCp),
        endPctCp: round4(d.endPctCp),
        isRamp: Boolean(d.isRamp || Math.abs(d.startPctCp - d.endPctCp) > 0.005),
        isWarmupOrCooldown: Boolean(d.isWarmupOrCooldown),
        ...(d.text ? { text: d.text } : {}),
      };
      cursor += durationSec;
      return step;
    });
}

/**
 * Generates a realistic structured interval profile for built-in threshold, VO2, or sprint
 * sessions when no external workout file was imported, so the bottom intervals HUD works identically.
 */
export function buildFallbackIntervalWorkout(
  type: TrainingSessionType,
  durationMinutes: number
): ParsedStructuredWorkout | null {
  if (!isIntervalSessionType(type)) return null;
  const totalSec = Math.max(600, Math.round(durationMinutes * 60));
  const warmupSec = Math.min(420, Math.max(180, Math.round(totalSec * 0.16)));
  const cooldownSec = Math.min(360, Math.max(120, Math.round(totalSec * 0.14)));
  const mainSec = Math.max(240, totalSec - warmupSec - cooldownSec);

  const drafts: Array<{
    durationSec: number;
    startPctCp: number;
    endPctCp: number;
    isRamp?: boolean;
    isWarmupOrCooldown?: boolean;
    text?: string;
  }> = [
    {
      durationSec: warmupSec,
      startPctCp: 0.48,
      endPctCp: 0.72,
      isRamp: true,
      isWarmupOrCooldown: true,
      text: 'Progressive warmup — ease into smooth cadence',
    },
  ];

  let name = 'Interval Workout';
  let estimatedIf = 0.85;
  let specificStatSplit: ParsedStructuredWorkout['specificStatSplit'] = { criticalPower: 1 };

  if (type === 'intervals_threshold') {
    name = 'Threshold Intervals';
    estimatedIf = 0.88;
    specificStatSplit = { criticalPower: 1 };
    const blockOn = 300;
    const blockOff = 150;
    const reps = Math.max(2, Math.floor((mainSec + blockOff) / (blockOn + blockOff)));
    const actualPairSum = reps * blockOn + (reps - 1) * blockOff;
    const scale = mainSec / Math.max(1, actualPairSum);
    const onSec = Math.max(60, Math.round(blockOn * scale));
    const offSec = Math.max(45, Math.round(blockOff * scale));
    for (let i = 0; i < reps; i++) {
      drafts.push({
        durationSec: onSec,
        startPctCp: 0.96,
        endPctCp: 0.96,
        text: `Threshold block ${i + 1}/${reps} — steady aero effort`,
      });
      if (i < reps - 1) {
        drafts.push({
          durationSec: offSec,
          startPctCp: 0.56,
          endPctCp: 0.56,
          text: 'Easy spin recovery — shake out legs',
        });
      }
    }
  } else if (type === 'intervals_vo2') {
    name = 'VO2 Max Intervals';
    estimatedIf = 0.90;
    specificStatSplit = { wPrimeJoules: 0.65, criticalPower: 0.35 };
    const blockOn = 180;
    const blockOff = 150;
    const reps = Math.max(3, Math.floor((mainSec + blockOff) / (blockOn + blockOff)));
    const actualPairSum = reps * blockOn + (reps - 1) * blockOff;
    const scale = mainSec / Math.max(1, actualPairSum);
    const onSec = Math.max(45, Math.round(blockOn * scale));
    const offSec = Math.max(45, Math.round(blockOff * scale));
    for (let i = 0; i < reps; i++) {
      drafts.push({
        durationSec: onSec,
        startPctCp: 1.12,
        endPctCp: 1.12,
        text: `VO2 repeat ${i + 1}/${reps} — strong sustained breathing`,
      });
      if (i < reps - 1) {
        drafts.push({
          durationSec: offSec,
          startPctCp: 0.52,
          endPctCp: 0.52,
          text: 'Recovery spin — bring heart rate down',
        });
      }
    }
  } else {
    name = 'Sprint Repeats';
    estimatedIf = 0.80;
    specificStatSplit = { maxSprintPower: 0.7, wPrimeJoules: 0.3 };
    const blockOn = 20;
    const blockOff = 160;
    const reps = Math.max(4, Math.min(10, Math.floor((mainSec + blockOff) / (blockOn + blockOff))));
    const offSec = Math.max(
      60,
      Math.round((mainSec - reps * blockOn) / Math.max(1, reps - 1))
    );
    for (let i = 0; i < reps; i++) {
      drafts.push({
        durationSec: blockOn,
        startPctCp: 1.55,
        endPctCp: 1.55,
        text: `Max sprint ${i + 1}/${reps} — out of the saddle`,
      });
      if (i < reps - 1) {
        drafts.push({
          durationSec: offSec,
          startPctCp: 0.50,
          endPctCp: 0.50,
          text: 'Full recovery spin before next sprint',
        });
      }
    }
  }

  drafts.push({
    durationSec: cooldownSec,
    startPctCp: 0.62,
    endPctCp: 0.44,
    isRamp: true,
    isWarmupOrCooldown: true,
    text: 'Cooldown — spin easy and recover',
  });

  const steps = finalizeBuiltInSteps(drafts);
  const totalDurationSec = steps.reduce((sum, s) => sum + s.durationSec, 0);

  return {
    source: 'file_import',
    name,
    totalDurationSec,
    estimatedIf,
    steps,
    classifiedType: type,
    specificStatSplit,
  };
}
