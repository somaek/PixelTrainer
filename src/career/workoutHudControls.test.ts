/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleStructuredWorkoutAtTime } from './intervalsWorkoutParser.ts';
import {
  WORKOUT_MAX_TARGET_WATTS,
  WORKOUT_MIN_TARGET_WATTS,
  WORKOUT_TARGET_STEP_WATTS,
  applyWorkoutWattOffsetToSample,
  buildFallbackIntervalWorkout,
  clampWorkoutTargetOffsetWatts,
  computeIntervalSeekOffsetSec,
  isIntervalSessionType,
  resolveControllerShiftErgAction,
} from './workoutHudControls.ts';

test('isIntervalSessionType identifies only interval workout types', () => {
  assert.equal(isIntervalSessionType('intervals_threshold'), true);
  assert.equal(isIntervalSessionType('intervals_vo2'), true);
  assert.equal(isIntervalSessionType('intervals_sprint'), true);
  assert.equal(isIntervalSessionType('z2_group'), false);
  assert.equal(isIntervalSessionType('chaingang'), false);
  assert.equal(isIntervalSessionType('recon'), false);
});

test('applyWorkoutWattOffsetToSample shifts targetWatts and zone band by exact ±5W steps with clamping', () => {
  const workout = buildFallbackIntervalWorkout('intervals_threshold', 35);
  assert.ok(workout);
  const cp = 300;
  const baseSample = sampleStructuredWorkoutAtTime(workout, workout.steps[1].startSec + 10, cp, 100);
  assert.equal(baseSample.isComplete, false);

  // Zero offset is a noop
  assert.equal(applyWorkoutWattOffsetToSample(baseSample, cp, 0), baseSample);

  // Exact +5W and -5W steps shift target and band tightly together
  const plus5 = applyWorkoutWattOffsetToSample(baseSample, cp, WORKOUT_TARGET_STEP_WATTS);
  assert.equal(plus5.targetWatts, baseSample.targetWatts + 5);
  assert.ok(Math.abs(plus5.targetPctCp - baseSample.targetPctCp - 5 / cp) < 0.0005);
  assert.ok(Math.abs(plus5.bandMinPctCp - baseSample.bandMinPctCp - 5 / cp) < 0.0005);
  assert.ok(Math.abs(plus5.bandMaxPctCp - baseSample.bandMaxPctCp - 5 / cp) < 0.0005);

  const minus5 = applyWorkoutWattOffsetToSample(baseSample, cp, -WORKOUT_TARGET_STEP_WATTS);
  assert.equal(minus5.targetWatts, baseSample.targetWatts - 5);
  assert.ok(Math.abs(minus5.targetPctCp - baseSample.targetPctCp + 5 / cp) < 0.0005);

  // Clamps to trainer-safe floor and ceiling
  const lowBase = { ...baseSample, targetWatts: 60, targetPctCp: 0.2, bandMinPctCp: 0.16, bandMaxPctCp: 0.24 };
  const clampedLow = applyWorkoutWattOffsetToSample(lowBase, cp, -300);
  assert.equal(clampedLow.targetWatts, WORKOUT_MIN_TARGET_WATTS);
  assert.equal(clampWorkoutTargetOffsetWatts(-999), -300);

  const highBase = { ...baseSample, targetWatts: 1180, targetPctCp: 3.0, bandMinPctCp: 2.9, bandMaxPctCp: 3.1 };
  const clampedHigh = applyWorkoutWattOffsetToSample(highBase, cp, 300);
  assert.equal(clampedHigh.targetWatts, WORKOUT_MAX_TARGET_WATTS);
  assert.equal(clampWorkoutTargetOffsetWatts(999), 300);

  // Completed sample is untouched
  const completeSample = sampleStructuredWorkoutAtTime(workout, workout.totalDurationSec, cp, 100);
  assert.equal(completeSample.isComplete, true);
  assert.equal(applyWorkoutWattOffsetToSample(completeSample, cp, 15), completeSample);
});

test('computeIntervalSeekOffsetSec navigates prev/next non-destructively without altering tracker elapsed time', () => {
  const workout = buildFallbackIntervalWorkout('intervals_vo2', 30);
  assert.ok(workout);
  assert.ok(workout.steps.length >= 4);

  const step0 = workout.steps[0];
  const step1 = workout.steps[1];
  const step2 = workout.steps[2];
  const lastStep = workout.steps[workout.steps.length - 1];

  // Next from inside step 0 jumps directly to step 1 start
  const trackerElapsedA = 45;
  const nextFrom0 = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: trackerElapsedA,
    currentTimelineOffsetSec: 0,
    direction: 'next',
  });
  assert.equal(nextFrom0.targetStepIndex, 1);
  assert.equal(nextFrom0.targetWorkoutSec, step1.startSec);
  assert.equal(trackerElapsedA + nextFrom0.nextTimelineOffsetSec, step1.startSec);
  assert.equal(nextFrom0.isComplete, false);

  // Prev within <= 3s of step 1 start jumps back to step 0 start
  const prevNearStart = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: trackerElapsedA,
    currentTimelineOffsetSec: step1.startSec + 2 - trackerElapsedA,
    direction: 'prev',
  });
  assert.equal(prevNearStart.targetStepIndex, 0);
  assert.equal(prevNearStart.targetWorkoutSec, step0.startSec);
  assert.equal(prevNearStart.restartedCurrent, false);

  // Prev after > 3s into step 2 restarts step 2
  const prevMidStep = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: 200,
    currentTimelineOffsetSec: step2.startSec + 12 - 200,
    direction: 'prev',
  });
  assert.equal(prevMidStep.targetStepIndex, 2);
  assert.equal(prevMidStep.targetWorkoutSec, step2.startSec);
  assert.equal(prevMidStep.restartedCurrent, true);

  // Prev at step 0 clamps cleanly at 0
  const prevAtStart = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: 1,
    currentTimelineOffsetSec: 0,
    direction: 'prev',
  });
  assert.equal(prevAtStart.targetStepIndex, 0);
  assert.equal(prevAtStart.targetWorkoutSec, 0);

  // Next on final step marks workout complete
  const nextFromLast = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: 300,
    currentTimelineOffsetSec: lastStep.startSec + 10 - 300,
    direction: 'next',
  });
  assert.equal(nextFromLast.isComplete, true);
  assert.equal(nextFromLast.targetStepIndex, null);
  assert.equal(nextFromLast.targetWorkoutSec, workout.totalDurationSec);

  // Prev from completed state returns to the final step start
  const prevFromDone = computeIntervalSeekOffsetSec({
    workout,
    trackerElapsedSec: 300,
    currentTimelineOffsetSec: nextFromLast.nextTimelineOffsetSec,
    direction: 'prev',
  });
  assert.equal(prevFromDone.isComplete, false);
  assert.equal(prevFromDone.targetStepIndex, workout.steps.length - 1);
  assert.equal(prevFromDone.targetWorkoutSec, lastStep.startSec);
});

test('buildFallbackIntervalWorkout synthesizes monotonic structured workouts only for interval sessions', () => {
  for (const type of ['intervals_threshold', 'intervals_vo2', 'intervals_sprint'] as const) {
    const workout = buildFallbackIntervalWorkout(type, 45);
    if (!workout) {
      assert.fail(`expected workout for ${type}`);
    }
    assert.equal(workout.classifiedType, type);
    assert.ok(workout.steps.length >= 4);

    let cursor = 0;
    workout.steps.forEach((step, i) => {
      assert.equal(step.index, i);
      assert.equal(step.startSec, cursor);
      assert.ok(step.endSec > step.startSec);
      assert.equal(step.durationSec, step.endSec - step.startSec);
      cursor = step.endSec;
    });
    assert.equal(cursor, workout.totalDurationSec);
    assert.equal(workout.steps[0].isWarmupOrCooldown, true);
    assert.equal(workout.steps[workout.steps.length - 1].isWarmupOrCooldown, true);
  }

  assert.equal(buildFallbackIntervalWorkout('z2_group', 45), null);
  assert.equal(buildFallbackIntervalWorkout('chaingang', 45), null);
  assert.equal(buildFallbackIntervalWorkout('recon', 45), null);
});

test('resolveControllerShiftErgAction adjusts target by ±1% in ERG mode and ignores Bot ERG / Terrain mode', () => {
  // Structured workout in FTMS ERG mode -> ±1% intensity bias
  assert.deepEqual(
    resolveControllerShiftErgAction({
      direction: 'up',
      cooldownPhase: 'none',
      cooldownMode: null,
      trainingControlMode: 'erg',
      careerWorkoutErgEnabled: true,
      hasStructuredWorkout: true,
      workoutSampleIsComplete: false,
      manualErgWatts: 200,
      cooldownErgWatts: 120,
    }),
    { kind: 'workout_bias_pct', deltaPct: 1 }
  );
  assert.deepEqual(
    resolveControllerShiftErgAction({
      direction: 'down',
      cooldownPhase: 'none',
      cooldownMode: null,
      trainingControlMode: 'erg',
      careerWorkoutErgEnabled: true,
      hasStructuredWorkout: true,
      workoutSampleIsComplete: false,
      manualErgWatts: 200,
      cooldownErgWatts: 120,
    }),
    { kind: 'workout_bias_pct', deltaPct: -1 }
  );

  // Bot ERG must NEVER adjust target via bike gear shifters
  assert.equal(
    resolveControllerShiftErgAction({
      direction: 'up',
      cooldownPhase: 'none',
      cooldownMode: null,
      trainingControlMode: 'bot_erg',
      careerWorkoutErgEnabled: false,
      hasStructuredWorkout: true,
      workoutSampleIsComplete: false,
      manualErgWatts: 200,
      cooldownErgWatts: 120,
    }),
    null
  );

  // Terrain mode must ignore shifters for ERG
  assert.equal(
    resolveControllerShiftErgAction({
      direction: 'down',
      cooldownPhase: 'none',
      cooldownMode: null,
      trainingControlMode: 'terrain',
      careerWorkoutErgEnabled: false,
      hasStructuredWorkout: true,
      workoutSampleIsComplete: false,
      manualErgWatts: 200,
      cooldownErgWatts: 120,
    }),
    null
  );

  // Free-ride ERG without structured workout -> ±1% of current manual ERG watts
  assert.deepEqual(
    resolveControllerShiftErgAction({
      direction: 'up',
      cooldownPhase: 'none',
      cooldownMode: null,
      trainingControlMode: 'erg',
      careerWorkoutErgEnabled: true,
      hasStructuredWorkout: false,
      workoutSampleIsComplete: false,
      manualErgWatts: 250,
      cooldownErgWatts: 120,
    }),
    { kind: 'manual_erg_watts', deltaWatts: 3 }
  );

  // Cooldown Team Bus ERG -> ±1% of cooldown ERG watts; reverse-course Terrain/Bot ERG -> null
  assert.deepEqual(
    resolveControllerShiftErgAction({
      direction: 'down',
      cooldownPhase: 'active',
      cooldownMode: 'team-bus-erg',
      trainingControlMode: 'terrain',
      careerWorkoutErgEnabled: false,
      hasStructuredWorkout: false,
      workoutSampleIsComplete: true,
      manualErgWatts: 200,
      cooldownErgWatts: 140,
    }),
    { kind: 'cooldown_erg_watts', deltaWatts: -1 }
  );
  assert.equal(
    resolveControllerShiftErgAction({
      direction: 'up',
      cooldownPhase: 'active',
      cooldownMode: 'reverse-course',
      trainingControlMode: 'bot_erg',
      careerWorkoutErgEnabled: false,
      hasStructuredWorkout: false,
      workoutSampleIsComplete: true,
      manualErgWatts: 200,
      cooldownErgWatts: 140,
    }),
    null
  );
});

