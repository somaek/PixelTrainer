/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorkoutEscortState,
  DEFAULT_ESCORT_MAX_ACCEL_MPS2,
  DEFAULT_ESCORT_MAX_DECEL_MPS2,
  resolveEscortFormationMode,
  stepWorkoutEscort,
} from './workoutEscortController.ts';
import {
  createTrainingTrackerState,
  finalizeTrainingSession,
  getTrainingHudSnapshot,
  stepTrainingTracker,
} from './trainingDisciplineTracker.ts';
import { calculateTrainingReward } from './careerProgression.ts';
import { calculateRequiredPowerForSpeed, stepPhysics } from '../game/physics.ts';

test('Companion Escort transitions smoothly camp-escort -> pacer-wheels -> abrupt 115%->50% ERG drop within accel/decel clamps', () => {
  const teammateIds = ['m1', 'm2', 'm3', 'm4', 'm5'];
  let state = createWorkoutEscortState();

  let playerPos = 100;
  let playerSpeed = 9.0; // Easy Z2 / warmup
  const mates = teammateIds.map((id, i) => ({
    id,
    posMeters: playerPos - i * 1.2,
    speedMps: playerSpeed,
    laneOffset: 0,
  }));

  const dt = 0.2;

  // 1. Warmup / Endurance (60% CP) -> camp-escort
  for (let i = 0; i < 20; i++) {
    const step = stepWorkoutEscort(
      state,
      {
        playerPosMeters: playerPos,
        playerSpeedMps: playerSpeed,
        targetPctCp: 0.60,
        isWarmupOrCooldown: false,
        teammateIds,
        currentTeammates: mates,
      },
      dt
    );
    state = step.state;
    assert.equal(step.formationMode, 'camp-escort');
    playerPos += playerSpeed * dt;
    for (const t of step.targets) {
      const m = mates.find((x) => x.id === t.id)!;
      assert.ok(t.appliedAccelMps2 <= DEFAULT_ESCORT_MAX_ACCEL_MPS2 + 1e-6);
      assert.ok(t.appliedAccelMps2 >= -DEFAULT_ESCORT_MAX_DECEL_MPS2 - 1e-6);
      m.speedMps = t.targetSpeedMps;
      m.posMeters += m.speedMps * dt;
      m.laneOffset = t.laneOffsetM;
    }
  }

  // Hysteresis band (0.82 CP) keeps camp-escort
  assert.equal(resolveEscortFormationMode('camp-escort', 0.82, false), 'camp-escort');
  assert.equal(resolveEscortFormationMode('pacer-wheels', 0.82, false), 'pacer-wheels');

  // 2. Threshold/VO2 interval (105% CP) -> pacer-wheels (slots 0 & 1 ahead at +1.8m and +3.4m)
  playerSpeed = 12.2;
  let lastStep = null;
  for (let i = 0; i < 60; i++) {
    const step = stepWorkoutEscort(
      state,
      {
        playerPosMeters: playerPos,
        playerSpeedMps: playerSpeed,
        targetPctCp: 1.05,
        isWarmupOrCooldown: false,
        teammateIds,
        currentTeammates: mates,
      },
      dt
    );
    state = step.state;
    lastStep = step;
    assert.equal(step.formationMode, 'pacer-wheels');
    playerPos += playerSpeed * dt;
    for (const t of step.targets) {
      const m = mates.find((x) => x.id === t.id)!;
      assert.ok(t.appliedAccelMps2 <= DEFAULT_ESCORT_MAX_ACCEL_MPS2 + 1e-6);
      assert.ok(t.appliedAccelMps2 >= -DEFAULT_ESCORT_MAX_DECEL_MPS2 - 1e-6);
      m.speedMps = t.targetSpeedMps;
      m.posMeters += m.speedMps * dt;
      m.laneOffset = t.laneOffsetM;
    }
  }

  assert.ok(lastStep);
  const pacer0 = mates[0];
  const pacer1 = mates[1];
  assert.ok(
    Math.abs((pacer0.posMeters - playerPos) - 1.8) < 0.4,
    `expected pacer0 near +1.8m, got ${(pacer0.posMeters - playerPos).toFixed(2)}m`
  );
  assert.ok(
    Math.abs((pacer1.posMeters - playerPos) - 3.4) < 0.4,
    `expected pacer1 near +3.4m, got ${(pacer1.posMeters - playerPos).toFixed(2)}m`
  );

  // 3. Abrupt ERG drop: 115% -> 50% CP recovery
  playerSpeed = 8.4;
  let maxGapFromPlayer = 0;
  for (let i = 0; i < 50; i++) {
    const step = stepWorkoutEscort(
      state,
      {
        playerPosMeters: playerPos,
        playerSpeedMps: playerSpeed,
        targetPctCp: 0.50,
        isWarmupOrCooldown: false,
        teammateIds,
        currentTeammates: mates,
      },
      dt
    );
    state = step.state;
    assert.equal(step.formationMode, 'camp-escort');
    playerPos += playerSpeed * dt;
    for (const t of step.targets) {
      const m = mates.find((x) => x.id === t.id)!;
      assert.ok(t.appliedAccelMps2 <= DEFAULT_ESCORT_MAX_ACCEL_MPS2 + 1e-6);
      assert.ok(t.appliedAccelMps2 >= -DEFAULT_ESCORT_MAX_DECEL_MPS2 - 1e-6);
      m.speedMps = t.targetSpeedMps;
      m.posMeters += m.speedMps * dt;
      m.laneOffset = t.laneOffsetM;
      maxGapFromPlayer = Math.max(maxGapFromPlayer, Math.abs(m.posMeters - playerPos));
    }
  }

  assert.ok(maxGapFromPlayer < 12, `expected smooth drop without losing group, maxGap=${maxGapFromPlayer.toFixed(2)}m`);
  assert.ok(Math.abs(mates[0].posMeters - playerPos) < 0.6, 'expected slot 0 settled back near player');
});

test('workout-native micro-objectives (multi-step stepId) flow through finalizeTrainingSession into calculateTrainingReward', () => {
  const refCp = 300;
  // 15m structured workout (900s) with 4 work steps (after 60s warmup)
  let state = createTrainingTrackerState({
    type: 'intervals_threshold',
    referenceCpWatts: refCp,
    targetDurationSec: 900,
  });
  assert.equal(state.goalMode, 'workout');

  // 60s warmup
  for (let i = 0; i < 60; i++) {
    state = stepTrainingTracker(
      state,
      {
        powerWatts: 180,
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
        isWarmup: true,
        stepId: 'warmup',
      },
      1.0
    );
  }

  // 4 work/recovery steps (210s each = 840s -> total 900s)
  const steps = [
    { id: 'w1', watts: 290, target: { minPctCp: 0.90, maxPctCp: 1.02 } }, // in-zone
    { id: 'r1', watts: 165, target: { minPctCp: 0.48, maxPctCp: 0.62 } }, // in-zone
    { id: 'w2', watts: 295, target: { minPctCp: 0.90, maxPctCp: 1.02 } }, // in-zone
    { id: 'r2', watts: 160, target: { minPctCp: 0.48, maxPctCp: 0.62 } }, // in-zone
  ];

  for (const s of steps) {
    for (let i = 0; i < 210; i++) {
      state = stepTrainingTracker(
        state,
        {
          powerWatts: s.watts,
          isOnFront: false,
          isDrafting: false,
          draftEfficiency: 0,
          gapToGroupMeters: 0,
          stepId: s.id,
          activeIntervalTarget: s.target,
        },
        1.0
      );
    }
  }

  const hud = getTrainingHudSnapshot(state);
  assert.deepEqual(
    hud.goals.map((g) => g.id),
    ['interval_lock', 'smooth_execution', 'full_session']
  );
  assert.equal(hud.goals.every((g) => g.completed), true);

  const finalized = finalizeTrainingSession(state, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.equal(finalized.metrics.pacelineGoalsHit, 3);
  assert.deepEqual(finalized.completedGoals, [
    'interval_lock',
    'smooth_execution',
    'full_session',
  ]);
  assert.equal(finalized.completedPrescribedWorkout, true);
  assert.deepEqual(finalized.reward, calculateTrainingReward(finalized.metrics));
});

test('workout-native smooth_execution falls back to 600s >= 80% in-zone when no stepId is provided', () => {
  const refCp = 300;
  let state = createTrainingTrackerState({
    type: 'intervals_vo2',
    referenceCpWatts: refCp,
    targetDurationSec: 720,
    goalMode: 'workout',
  });

  // 60s warmup + 600s steady VO2 work (no stepId)
  for (let i = 0; i < 60; i++) {
    state = stepTrainingTracker(
      state,
      {
        powerWatts: 180,
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
        isWarmup: true,
      },
      1.0
    );
  }
  for (let i = 0; i < 600; i++) {
    state = stepTrainingTracker(
      state,
      {
        powerWatts: 345, // 1.15 CP
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
      },
      1.0
    );
  }

  const hud = getTrainingHudSnapshot(state);
  const exec = hud.goals.find((g) => g.id === 'smooth_execution')!;
  assert.equal(exec.unit, 's');
  assert.equal(exec.completed, true);
  assert.equal(exec.targetValue, 600);
});

test('60 Hz standing-start launch with desiredAccelMps2Override accelerates teammates out of the pen alongside the player', () => {
  const teammateIds = ['m1', 'm2', 'm3'];
  let state = createWorkoutEscortState();

  const dt = 1 / 60;
  let playerPos = 0;
  let playerSpeed = 0;
  const mates = teammateIds.map((id, i) => ({
    id,
    posMeters: -1.5 * i,
    speedMps: 0,
    laneOffset: 0,
  }));

  for (let tick = 0; tick < 60 * 10; tick++) {
    // Player accelerates steadily from 0 to 10 m/s
    if (playerSpeed < 10) {
      playerSpeed = Math.min(10, playerSpeed + 1.2 * dt);
    }
    playerPos += playerSpeed * dt;

    const step = stepWorkoutEscort(
      state,
      {
        playerPosMeters: playerPos,
        playerSpeedMps: playerSpeed,
        targetPctCp: 0.70,
        isWarmupOrCooldown: true,
        teammateIds,
        currentTeammates: mates,
      },
      dt
    );
    state = step.state;

    for (const t of step.targets) {
      const m = mates.find((x) => x.id === t.id)!;
      const watts = calculateRequiredPowerForSpeed({
        currentSpeedMps: m.speedMps,
        targetSpeedMps: t.targetSpeedMps,
        totalMassKg: 78,
        gradient: 0,
        cdaBase: 0.30,
        draftReduction: 0,
        posture: 'hoods',
        accelTimeConstantSec: 0.75,
        maxAccelMps2: 1.6,
        minAccelMps2: -2.0,
        desiredAccelMps2Override: t.appliedAccelMps2,
      });
      const phys = stepPhysics({
        speedMps: m.speedMps,
        powerWatts: watts,
        totalMassKg: 78,
        gradient: 0,
        cdaBase: 0.30,
        draftReduction: 0,
        posture: 'hoods',
        dtSeconds: dt,
      });
      m.speedMps = phys.nextSpeedMps;
      m.posMeters += phys.distanceTraveledMeters;
      m.laneOffset = t.laneOffsetM;
    }
  }

  for (const m of mates) {
    assert.ok(m.speedMps > 9.0, `Expected ${m.id} to accelerate near 10 m/s, got ${m.speedMps.toFixed(2)}`);
    assert.ok(
      Math.abs(m.posMeters - playerPos) < 8,
      `Expected ${m.id} to stay with player (gap ${(m.posMeters - playerPos).toFixed(2)}m)`
    );
  }
});

