/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyStructuredWorkout,
  distributeSpecificXpBySplit,
  parseIntervalsWorkoutDoc,
  parseLocalWorkoutFile,
  sampleStructuredWorkoutAtTime,
  type ParsedWorkoutStep,
} from './intervalsWorkoutParser.ts';

function sumSplit(split: Partial<Record<string, number>>): number {
  return Object.values(split).reduce((acc: number, v) => acc + (v ?? 0), 0);
}

test('parseIntervalsWorkoutDoc expands nested reps, normalizes %ftp and watts, interpolates ramps, and tags warmup/cooldown', () => {
  const workout = parseIntervalsWorkoutDoc({
    source: 'intervals_calendar',
    externalId: 'evt-42',
    name: 'VO2 4x3 + Warmup',
    scheduledDate: '2026-12-20',
    athleteFtpWatts: 300,
    referenceCpWatts: 280,
    workoutDoc: {
      ftp: 300,
      steps: [
        {
          duration: 300,
          ramp: true,
          warmup: true,
          power: { units: '%ftp', start: 50, end: 75 },
          text: 'Easy spin up',
        },
        {
          reps: 4,
          steps: [
            {
              duration: 180,
              power: { units: 'w', value: 330 }, // 110% of 300 W FTP
              cadence: { value: 95 },
              text: 'Hard VO2',
            },
            {
              duration: 120,
              power: { units: '%ftp', value: 55 },
              text: 'Float recovery',
            },
          ],
        },
        {
          duration: 300,
          ramp: true,
          cooldown: true,
          power: { units: '%ftp', start: 70, end: 45 },
          text: 'Spin down',
        },
      ],
    },
  });

  // 1 warmup + (4 * 2) interval steps + 1 cooldown = 10 steps
  assert.equal(workout.steps.length, 10);
  assert.equal(workout.totalDurationSec, 300 + 4 * 300 + 300);
  assert.equal(workout.classifiedType, 'intervals_vo2');

  const warmup = workout.steps[0];
  assert.equal(warmup.isWarmupOrCooldown, true);
  assert.equal(warmup.isRamp, true);
  assert.ok(Math.abs(warmup.startPctCp - 0.5) < 0.001);
  assert.ok(Math.abs(warmup.endPctCp - 0.75) < 0.001);

  const firstWork = workout.steps[1];
  assert.equal(firstWork.isWarmupOrCooldown, false);
  assert.ok(Math.abs(firstWork.startPctCp - 1.1) < 0.001);
  assert.equal(firstWork.cadenceTarget, 95);
  assert.equal(firstWork.text, 'Hard VO2');

  const cooldown = workout.steps[workout.steps.length - 1];
  assert.equal(cooldown.isWarmupOrCooldown, true);
  assert.equal(cooldown.isRamp, true);
  assert.ok(Math.abs(cooldown.startPctCp - 0.7) < 0.001);
  assert.ok(Math.abs(cooldown.endPctCp - 0.45) < 0.001);

  assert.ok(Math.abs(sumSplit(workout.specificStatSplit) - 1.0) < 0.001);
});

test('parseIntervalsWorkoutDoc falls back to parsing workout description text when workout_doc is missing', () => {
  const workout = parseIntervalsWorkoutDoc({
    source: 'intervals_library',
    externalId: 'lib-1',
    name: 'Coach Text Plan',
    description: 'Warmup\n- 10m 50-70% ramp\nMain set\n- 4x 4m 105%\n- 2m 200w\nCooldown\n- 5m 50%',
    referenceCpWatts: 280,
    athleteFtpWatts: 280,
    workoutDoc: null,
  });

  assert.equal(workout.steps.length, 7);
  assert.equal(workout.totalDurationSec, 10 * 60 + 4 * 4 * 60 + 2 * 60 + 5 * 60);
  assert.equal(workout.steps[0].isWarmupOrCooldown, true);
  assert.equal(workout.steps[0].isRamp, true);
  assert.equal(workout.steps[workout.steps.length - 1].isWarmupOrCooldown, true);
});

test('parseLocalWorkoutFile parses .zwo XML with all core step tags and textevent cues', () => {
  const zwoXml = `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <name>Mixed ZWO Builder</name>
  <description>Warmup, steady, intervals, ramp, freeride, cooldown</description>
  <workout>
    <Warmup Duration="300" PowerLow="0.45" PowerHigh="0.75">
      <textevent timeoffset="10" message="Ease into it"/>
    </Warmup>
    <SteadyState Duration="300" Power="0.90" Cadence="90"/>
    <IntervalsT Repeat="3" OnDuration="60" OffDuration="60" OnPower="1.20" OffPower="0.55"/>
    <Ramp Duration="180" PowerLow="0.80" PowerHigh="1.00"/>
    <FreeRide Duration="120"/>
    <Cooldown Duration="300" PowerLow="0.70" PowerHigh="0.40"/>
  </workout>
</workout_file>`;

  const parsed = parseLocalWorkoutFile('mixed_builder.zwo', zwoXml);
  assert.equal(parsed.source, 'file_import');
  assert.equal(parsed.name, 'Mixed ZWO Builder');
  // 1 warmup + 1 steady + 6 interval steps + 1 ramp + 1 freeride + 1 cooldown = 11
  assert.equal(parsed.steps.length, 11);
  assert.equal(parsed.totalDurationSec, 300 + 300 + 360 + 180 + 120 + 300);
  assert.equal(parsed.steps[0].isWarmupOrCooldown, true);
  assert.equal(parsed.steps[0].text, 'Ease into it');
  assert.equal(parsed.steps[1].cadenceTarget, 90);
  assert.equal(parsed.steps[8].isRamp, true);
  assert.equal(parsed.steps[10].isWarmupOrCooldown, true);
  assert.ok(Math.abs(sumSplit(parsed.specificStatSplit) - 1.0) < 0.001);
});

test('parseLocalWorkoutFile parses .mrc and .erg text formats accurately', () => {
  const mrcText = `[COURSE HEADER]
VERSION = 2
UNITS = ENGLISH
DESCRIPTION = Endurance MRC
FILE NAME = endurance.mrc
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
0.00 50
5.00 70
25.00 70
30.00 45
[END COURSE DATA]`;

  const mrc = parseLocalWorkoutFile('endurance.mrc', mrcText);
  assert.equal(mrc.source, 'file_import');
  assert.equal(mrc.classifiedType, 'z2_group');
  assert.equal(mrc.totalDurationSec, 1800);
  assert.equal(mrc.steps.length, 3);
  assert.equal(mrc.steps[0].isRamp, true);
  assert.ok(Math.abs(mrc.steps[0].startPctCp - 0.5) < 0.001);
  assert.ok(Math.abs(mrc.steps[0].endPctCp - 0.7) < 0.001);

  const ergText = `[COURSE HEADER]
FTP = 300
MINUTES WATTS
[END COURSE HEADER]
[COURSE DATA]
0.00 180
10.00 285
20.00 285
25.00 150
[END COURSE DATA]`;

  const erg = parseLocalWorkoutFile('sweetspot.erg', ergText, { referenceCpWatts: 280 });
  assert.equal(erg.totalDurationSec, 1500);
  assert.ok(Math.abs(erg.steps[1].startPctCp - 285 / 300) < 0.001);
  assert.equal(erg.classifiedType, 'intervals_threshold');
});

test('classifyStructuredWorkout distinguishes all 4 types and splits mixed Z2 + sprints XP authentically', () => {
  const step = (
    idx: number,
    startSec: number,
    dur: number,
    pct: number,
    isWarmupOrCooldown = false
  ): ParsedWorkoutStep => ({
    id: `s-${idx}`,
    index: idx,
    startSec,
    endSec: startSec + dur,
    durationSec: dur,
    startPctCp: pct,
    endPctCp: pct,
    isRamp: false,
    isWarmupOrCooldown,
  });

  const z2 = classifyStructuredWorkout([step(0, 0, 2700, 0.68)]);
  assert.equal(z2.classifiedType, 'z2_group');
  assert.ok(Math.abs(sumSplit(z2.specificStatSplit) - 1.0) < 0.001);

  const threshold = classifyStructuredWorkout([
    step(0, 0, 1200, 0.95),
    step(1, 1200, 300, 0.55),
    step(2, 1500, 1200, 0.96),
  ]);
  assert.equal(threshold.classifiedType, 'intervals_threshold');
  assert.ok(Math.abs(sumSplit(threshold.specificStatSplit) - 1.0) < 0.001);

  const vo2 = classifyStructuredWorkout([
    step(0, 0, 600, 0.65),
    step(1, 600, 240, 1.15),
    step(2, 840, 180, 0.55),
    step(3, 1020, 240, 1.15),
  ]);
  assert.equal(vo2.classifiedType, 'intervals_vo2');
  assert.ok(Math.abs(sumSplit(vo2.specificStatSplit) - 1.0) < 0.001);

  // Mixed Z2 base + repeated 30s sprints -> classified as sprint and splits across CP & maxSprintPower
  const mixedSprint = classifyStructuredWorkout([
    step(0, 0, 1200, 0.68),
    step(1, 1200, 30, 1.65),
    step(2, 1230, 270, 0.62),
    step(3, 1500, 30, 1.70),
    step(4, 1530, 270, 0.62),
    step(5, 1800, 30, 1.75),
    step(6, 1830, 270, 0.62),
  ]);
  assert.equal(mixedSprint.classifiedType, 'intervals_sprint');
  assert.ok(Math.abs(sumSplit(mixedSprint.specificStatSplit) - 1.0) < 0.001);
  assert.ok((mixedSprint.specificStatSplit.criticalPower ?? 0) > 0);
  assert.ok((mixedSprint.specificStatSplit.maxSprintPower ?? 0) > 0);
});

test('distributeSpecificXpBySplit preserves exact integer XP sum without rounding loss', () => {
  const cases: Array<{ total: number; split: Partial<Record<'criticalPower' | 'wPrimeJoules' | 'maxSprintPower', number>> }> = [
    { total: 100, split: { criticalPower: 0.3333, wPrimeJoules: 0.3333, maxSprintPower: 0.3334 } },
    { total: 73, split: { criticalPower: 0.55, wPrimeJoules: 0.25, maxSprintPower: 0.2 } },
    { total: 1, split: { criticalPower: 0.5, maxSprintPower: 0.5 } },
  ];

  for (const c of cases) {
    const out = distributeSpecificXpBySplit(c.total, c.split, 'criticalPower');
    const actualSum = Object.values(out).reduce((sum, v) => sum + (v ?? 0), 0);
    assert.equal(actualSum, c.total);
  }

  assert.deepEqual(distributeSpecificXpBySplit(0, { criticalPower: 1 }, 'criticalPower'), {});
  assert.deepEqual(distributeSpecificXpBySplit(42, undefined, 'wPrimeJoules'), { wPrimeJoules: 42 });
});

test('sampleStructuredWorkoutAtTime handles boundaries, mid-ramp interpolation, warmup/cooldown, completion, and 80-120% bias clamping', () => {
  const workout = parseIntervalsWorkoutDoc({
    source: 'intervals_calendar',
    name: 'Sampler Test',
    referenceCpWatts: 300,
    workoutDoc: {
      steps: [
        { duration: 300, ramp: true, warmup: true, power: { units: '%ftp', start: 50, end: 100 } },
        { duration: 180, power: { units: '%ftp', value: 110 } },
        { duration: 120, ramp: true, cooldown: true, power: { units: '%ftp', start: 70, end: 50 } },
      ],
    },
  });

  // Mid-warmup ramp (150s of 300s -> 75% CP -> 225 W)
  const midWarmup = sampleStructuredWorkoutAtTime(workout, 150, 300, 100);
  assert.equal(midWarmup.isComplete, false);
  assert.equal(midWarmup.isWarmupOrCooldown, true);
  assert.ok(Math.abs(midWarmup.targetPctCp - 0.75) < 0.001);
  assert.equal(midWarmup.targetWatts, 225);
  assert.equal(midWarmup.nextStep?.index, 1);

  // Step boundary (exact start of step 1 at t=300s)
  const step1 = sampleStructuredWorkoutAtTime(workout, 300, 300, 100);
  assert.equal(step1.activeStep?.index, 1);
  assert.equal(step1.isWarmupOrCooldown, false);
  assert.equal(step1.targetWatts, 330);
  assert.equal(step1.stepRemainingSec, 180);

  // Intensity bias clamping: 50% clamps to 80%, 160% clamps to 120%
  const lowBias = sampleStructuredWorkoutAtTime(workout, 300, 300, 50);
  assert.equal(lowBias.targetWatts, Math.round(300 * 1.1 * 0.8));
  const highBias = sampleStructuredWorkoutAtTime(workout, 300, 300, 160);
  assert.equal(highBias.targetWatts, Math.round(300 * 1.1 * 1.2));

  // Cooldown flag
  const cooldown = sampleStructuredWorkoutAtTime(workout, 500, 300, 100);
  assert.equal(cooldown.activeStep?.index, 2);
  assert.equal(cooldown.isWarmupOrCooldown, true);

  // Completion at exact totalDurationSec
  const done = sampleStructuredWorkoutAtTime(workout, 600, 300, 100);
  assert.equal(done.isComplete, true);
  assert.equal(done.progressRatio, 1);
  assert.equal(done.stepRemainingSec, 0);
  assert.equal(done.workoutRemainingSec, 0);
  assert.equal(done.nextStep, null);
});
