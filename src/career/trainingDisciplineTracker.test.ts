/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAdjustedTargetBand,
  createTrainingTrackerState,
  finalizeTrainingSession,
  getTrainingHudSnapshot,
  resolveDynamicTrainingTarget,
  resolveReferenceCpWatts,
  resolveTrainingSampleWatts,
  stepTrainingTracker,
  type TrainingTickSample,
  type TrainingTrackerState,
} from './trainingDisciplineTracker.ts';
import { calculateTrainingReward } from './careerProgression.ts';

function advanceTicks(
  initial: TrainingTrackerState,
  sample: TrainingTickSample,
  totalSeconds: number,
  dt = 1.0
): TrainingTrackerState {
  let state = initial;
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    state = stepTrainingTracker(state, sample, dt);
  }
  return state;
}

test('resolveReferenceCpWatts selects userCpWatts in Smart Trainer Mode and rider CP in Sim Mode', () => {
  assert.equal(
    resolveReferenceCpWatts({
      smartTrainerMode: true,
      userPowerProfile: { userCpWatts: 285 },
      riderCriticalPower: 380,
    }),
    285
  );
  assert.equal(
    resolveReferenceCpWatts({
      smartTrainerMode: false,
      userPowerProfile: { userCpWatts: 285 },
      riderCriticalPower: 380,
    }),
    380
  );
});

test('resolveTrainingSampleWatts aligns Z2 tracking power and target pull watts with human CP in Smart Trainer Mode', () => {
  const userCp = 250;
  const proCp = 380;
  const realWatts = 162; // 64.8% human CP (dead center of Z2)
  const scaledProWatts = Math.round((realWatts / userCp) * proCp); // 246W (98.4% of human CP!)
  const smartSample = resolveTrainingSampleWatts({
    smartTrainerMode: true,
    realTrainerWatts: realWatts,
    rawBleWatts: 165,
    simProWatts: scaledProWatts,
    targetRealWatts: 188,
    targetProWatts: 285,
  });
  assert.deepEqual(smartSample, { powerWatts: 162, targetPullWatts: 188 });

  // Fallback to live BLE watts before rider.realTrainerWatts is populated on tick 0
  const fallbackSample = resolveTrainingSampleWatts({
    smartTrainerMode: true,
    realTrainerWatts: undefined,
    rawBleWatts: 160,
    simProWatts: 243,
    targetRealWatts: 188,
    targetProWatts: 285,
  });
  assert.deepEqual(fallbackSample, { powerWatts: 160, targetPullWatts: 188 });

  // Workout target overrides meter target in both modes
  const workoutSample = resolveTrainingSampleWatts({
    smartTrainerMode: true,
    realTrainerWatts: 162,
    rawBleWatts: 162,
    simProWatts: 246,
    targetRealWatts: 188,
    targetProWatts: 285,
    workoutTargetWatts: 175,
  });
  assert.deepEqual(workoutSample, { powerWatts: 162, targetPullWatts: 175 });

  // Non-trainer Sim Mode keeps pro watts and pro target pull watts
  const simSample = resolveTrainingSampleWatts({
    smartTrainerMode: false,
    realTrainerWatts: undefined,
    rawBleWatts: 0,
    simProWatts: scaledProWatts,
    targetRealWatts: 188,
    targetProWatts: 285,
  });
  assert.deepEqual(simSample, { powerWatts: scaledProWatts, targetPullWatts: 285 });

  // Regression check: feeding resolved smartSample keeps Z2 ride locked in-zone with zero surge warning
  const refCp = resolveReferenceCpWatts({
    smartTrainerMode: true,
    userPowerProfile: { userCpWatts: userCp },
    riderCriticalPower: proCp,
  });
  let state = createTrainingTrackerState('z2_group', refCp);
  state = advanceTicks(
    state,
    {
      powerWatts: smartSample.powerWatts,
      targetPullWatts: smartSample.targetPullWatts,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.85,
      gapToGroupMeters: 1.5,
    },
    90,
    1.0
  );
  const hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'in-zone');
  assert.equal(hud.surgeWarningActive, false);
  assert.equal(hud.inZoneRatio, 1);
});

test('60s warmup exclusion and 5s grace buffer prevent false penalties, while 20s surge triggers penalty and warning', () => {
  const refCp = 300;
  let state = createTrainingTrackerState('z2_group', refCp);

  // First 60s at high acceleration watts (120% CP) are ignored during warmup
  state = advanceTicks(
    state,
    {
      powerWatts: 360,
      isOnFront: true,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
    },
    60,
    1.0
  );
  let hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'warmup');
  assert.equal(hud.inZoneRatio, 1);
  assert.equal(hud.surgeWarningActive, false);
  assert.equal(state.totalTrackedSeconds, 0);

  // Settle into Z2 (0.65 CP = 195W) for 120s
  const steadyZ2: TrainingTickSample = {
    powerWatts: 195,
    isOnFront: false,
    isDrafting: true,
    draftEfficiency: 0.85,
    gapToGroupMeters: 1.8,
  };
  state = advanceTicks(state, steadyZ2, 120, 1.0);
  hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'in-zone');
  assert.equal(hud.inZoneRatio, 1);

  // 4-second hill surge above 78% CP (95% CP = 285W) -> absorbed cleanly by 5s grace buffer
  const hillSurge: TrainingTickSample = {
    powerWatts: 285,
    isOnFront: false,
    isDrafting: false,
    draftEfficiency: 0.2,
    gapToGroupMeters: 5.0,
    gradePct: 6,
  };
  state = advanceTicks(state, hillSurge, 4, 0.5);
  hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'grace');
  assert.equal(hud.inZoneRatio, 1, '4s surge inside 5s grace buffer should cause zero penalty');
  assert.equal(hud.surgeWarningActive, false);
  assert.equal(state.surgeSeconds, 0);

  // Return to Z2 for 5s -> grace buffer smoothly resets back to 5.0s
  state = advanceTicks(state, steadyZ2, 5, 1.0);
  assert.equal(state.graceRemainingSec, 5.0);

  // Now smash a 20-second surge past 78% CP -> 5s grace + 15s surge penalized at 1.5x weight
  state = advanceTicks(state, hillSurge, 20, 1.0);
  hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'too-hard');
  assert.equal(hud.surgeWarningActive, true);
  assert.equal(state.surgeSeconds, 15);
  // 120 + 4 + 5 + 5 = 134 in-zone; total tracked = 149; denominator = 149 + 15 * 0.5 = 156.5
  const expectedRatio = Number((134 / 156.5).toFixed(4));
  assert.equal(hud.inZoneRatio, expectedRatio);
  assert.ok(hud.inZoneRatio < 0.90, `expected surge to cut inZoneRatio, got ${hud.inZoneRatio}`);
});

test('disciplined 45-min z2_group hits all 3 paceline goals and flows cleanly into calculateTrainingReward', () => {
  const refCp = 300; // Z2 band: 165W - 225W, midpoint 195W
  let state = createTrainingTrackerState('z2_group', refCp);

  // 60s warmup rollout
  state = advanceTicks(
    state,
    {
      powerWatts: 240,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.7,
      gapToGroupMeters: 2.5,
    },
    60,
    1.0
  );

  // 90s steady front pull within +/-6% of 195W -> completes smooth_relay (60s)
  state = advanceTicks(
    state,
    {
      powerWatts: 198,
      targetPullWatts: 195,
      isOnFront: true,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
    },
    90,
    1.0
  );

  // Remaining 42.5 min (2550s) sitting smoothly in tight draft -> completes wheel_discipline (180s) & zone_lock (600s @ >=85%)
  state = advanceTicks(
    state,
    {
      powerWatts: 192,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.88,
      gapToGroupMeters: 1.5,
    },
    2550,
    1.0
  );

  const finalized = finalizeTrainingSession(state, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  console.log(
    `\n[Z2 Disciplined 45m] inZone=${(finalized.metrics.inZoneRatio * 100).toFixed(1)}% | goals=${finalized.metrics.pacelineGoalsHit}/3 (${finalized.completedGoals.join(',')}) | XP=${finalized.reward.totalXp} | fatigue=${finalized.reward.fatigueDelta} | trust=+${finalized.reward.dsTrustDelta}`
  );

  assert.equal(finalized.metrics.activeMinutes, 45);
  assert.equal(finalized.metrics.inZoneRatio, 1);
  assert.equal(finalized.metrics.pacelineGoalsHit, 3);
  assert.deepEqual(finalized.completedGoals, [
    'smooth_relay',
    'wheel_discipline',
    'zone_lock',
  ]);
  assert.equal(finalized.reconBuffEarned, false);

  // Bridge matches calculateTrainingReward directly
  const directReward = calculateTrainingReward(finalized.metrics);
  assert.deepEqual(finalized.reward, directReward);
  assert.equal(finalized.reward.totalXp, 250); // 140*1.0*1.4 + 3*18 = 196 + 54
  assert.equal(finalized.reward.fatigueDelta, -16);
  assert.equal(finalized.reward.dsTrustDelta, 4);
});

test('chaotic/surgy 45-min z2_group yields materially lower XP, zero DS Trust, and reduced fatigue recovery', () => {
  const refCp = 300;
  let state = createTrainingTrackerState('z2_group', refCp);

  // 60s warmup
  state = advanceTicks(
    state,
    {
      powerWatts: 250,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0.3,
      gapToGroupMeters: 6,
    },
    60,
    1.0
  );

  // Alternate 30s Z2 + 30s hard surges above 78% CP (290W = 97% CP) for 44 min (44 cycles)
  for (let c = 0; c < 44; c++) {
    state = advanceTicks(
      state,
      {
        powerWatts: 195,
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0.4,
        gapToGroupMeters: 7,
      },
      30,
      1.0
    );
    state = advanceTicks(
      state,
      {
        powerWatts: 290,
        isOnFront: true,
        targetPullWatts: 195,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
      },
      30,
      1.0
    );
  }

  const chaotic = finalizeTrainingSession(state, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  console.log(
    `[Z2 Surgy 45m] inZone=${(chaotic.metrics.inZoneRatio * 100).toFixed(1)}% | goals=${chaotic.metrics.pacelineGoalsHit}/3 | XP=${chaotic.reward.totalXp} | fatigue=${chaotic.reward.fatigueDelta} | trust=${chaotic.reward.dsTrustDelta}`
  );

  assert.ok(chaotic.metrics.inZoneRatio < 0.55, `expected <0.55 inZoneRatio, got ${chaotic.metrics.inZoneRatio}`);
  assert.equal(chaotic.metrics.pacelineGoalsHit, 0);
  assert.ok(chaotic.reward.totalXp < 140, `expected materially lower XP, got ${chaotic.reward.totalXp}`);
  assert.equal(chaotic.reward.dsTrustDelta, 0);
  assert.equal(chaotic.reward.fatigueDelta, 3);
  assert.ok(
    chaotic.reward.fatigueDelta >= 0,
    `expected no fatigue recovery on surgy Z2, got ${chaotic.reward.fatigueDelta}`
  );
});

test('recon ride unlocks reconBuffEarned only when >= 15 min and inZoneRatio >= 0.75', () => {
  const refCp = 300; // Recon band: 180W - 240W

  // Case 1: Disciplined 20-min recon -> buff earned
  let goodRecon = createTrainingTrackerState('recon', refCp);
  goodRecon = advanceTicks(
    goodRecon,
    {
      powerWatts: 210,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.82,
      gapToGroupMeters: 2.0,
    },
    1200,
    2.0
  );
  const goodRes = finalizeTrainingSession(goodRecon, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.equal(goodRes.reconBuffEarned, true);

  // Case 2: Too short (12-min disciplined recon) -> no buff
  let shortRecon = createTrainingTrackerState('recon', refCp);
  shortRecon = advanceTicks(
    shortRecon,
    {
      powerWatts: 210,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.82,
      gapToGroupMeters: 2.0,
    },
    720,
    2.0
  );
  const shortRes = finalizeTrainingSession(shortRecon, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.equal(shortRes.reconBuffEarned, false);

  // Case 3: Long enough (20-min) but sloppy surging -> no buff
  let sloppyRecon = createTrainingTrackerState('recon', refCp);
  sloppyRecon = advanceTicks(
    sloppyRecon,
    {
      powerWatts: 210,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.8,
      gapToGroupMeters: 2.0,
    },
    600,
    2.0
  );
  sloppyRecon = advanceTicks(
    sloppyRecon,
    {
      powerWatts: 310, // > 85% CP surge ceiling
      isOnFront: true,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
    },
    600,
    2.0
  );
  const sloppyRes = finalizeTrainingSession(sloppyRecon, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.ok(sloppyRes.metrics.inZoneRatio < 0.75);
  assert.equal(sloppyRes.reconBuffEarned, false);
});

test('chaingang allows coasting while drafting/descending and tracks clean_rotations (Through-and-Off)', () => {
  const refCp = 300;
  let state = createTrainingTrackerState('chaingang', refCp);

  // 60s warmup
  state = advanceTicks(
    state,
    {
      powerWatts: 240,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.8,
      gapToGroupMeters: 2.0,
    },
    60,
    1.0
  );

  // 3 clean rotations: 25s front pull @ 300W + 25s coasting in draft @ 120W (<0.50 CP allowed while drafting)
  for (let rot = 0; rot < 3; rot++) {
    state = advanceTicks(
      state,
      {
        powerWatts: 300,
        targetPullWatts: 300,
        isOnFront: true,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
      },
      25,
      1.0
    );
    state = advanceTicks(
      state,
      {
        powerWatts: 120, // 0.40 CP coasting while drafting -> zero penalty
        isOnFront: false,
        isDrafting: true,
        draftEfficiency: 0.88,
        gapToGroupMeters: 1.8,
      },
      25,
      1.0
    );
  }

  // Additional downhill coasting (0W on -4% grade without drafting) -> zero penalty
  state = advanceTicks(
    state,
    {
      powerWatts: 0,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 6,
      gradePct: -4,
    },
    30,
    1.0
  );

  const hud = getTrainingHudSnapshot(state);
  assert.equal(hud.inZoneRatio, 1);
  const rotGoal = hud.goals.find((g) => g.id === 'clean_rotations');
  assert.ok(rotGoal, 'expected clean_rotations goal for chaingang');
  assert.equal(rotGoal.completed, true);
  assert.equal(rotGoal.currentValue, 3);
});

test('intervals accept optional activeIntervalTarget override on tick sample', () => {
  const refCp = 300;
  let state = createTrainingTrackerState('intervals_threshold', refCp);

  // Warmup 60s
  state = advanceTicks(
    state,
    {
      powerWatts: 200,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.7,
      gapToGroupMeters: 2,
    },
    60,
    1.0
  );

  // Recovery valley with activeIntervalTarget = 0.50..0.65 CP (150W..195W) -> stays in-zone at 170W
  state = advanceTicks(
    state,
    {
      powerWatts: 170,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.7,
      gapToGroupMeters: 2,
      activeIntervalTarget: { minPctCp: 0.5, maxPctCp: 0.65 },
    },
    120,
    1.0
  );

  const hud = getTrainingHudSnapshot(state);
  assert.equal(hud.status, 'in-zone');
  assert.equal(hud.inZoneRatio, 1);
});

test('5-minute training guard returns eligibleForRewards=false at 0:30 and 4:59, true at 5:00', () => {
  const refCp = 300;
  const steadySample: TrainingTickSample = {
    powerWatts: 195,
    isOnFront: false,
    isDrafting: true,
    draftEfficiency: 0.85,
    gapToGroupMeters: 1.5,
  };

  // 0:30 active time (after 60s warmup) -> ineligible
  let state30 = createTrainingTrackerState('z2_group', refCp);
  state30 = advanceTicks(state30, steadySample, 30, 1.0);
  const res30 = finalizeTrainingSession(state30, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.equal(res30.eligibleForRewards, false);
  assert.equal(res30.reward.eligibleForRewards, false);
  assert.equal(res30.reward.totalXp, 0);
  assert.equal(res30.reward.specificXp, 0);
  assert.equal(res30.reward.flexXp, 0);
  assert.equal(res30.reward.fatigueDelta, 0);
  assert.equal(res30.reward.dsTrustDelta, 0);
  assert.equal(res30.reconBuffEarned, false);
  assert.equal(res30.completedGoals.length, 0);

  // 4:59 active time (299s) -> still strictly ineligible
  let state299 = createTrainingTrackerState('z2_group', refCp);
  state299 = advanceTicks(state299, steadySample, 299, 1.0);
  assert.equal(getTrainingHudSnapshot(state299).activeSeconds, 299);
  const res299 = finalizeTrainingSession(state299, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.equal(res299.eligibleForRewards, false);
  assert.equal(res299.reward.totalXp, 0);
  assert.equal(res299.reward.fatigueDelta, 0);
  assert.equal(res299.reward.dsTrustDelta, 0);
  assert.equal(res299.reconBuffEarned, false);
  assert.equal(res299.completedGoals.length, 0);

  // 5:00 active time (300s) -> eligible with positive scaled rewards
  let state300 = createTrainingTrackerState('z2_group', refCp);
  state300 = advanceTicks(state300, steadySample, 300, 1.0);
  assert.equal(getTrainingHudSnapshot(state300).activeSeconds, 300);
  const res300 = finalizeTrainingSession(state300, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.equal(res300.eligibleForRewards, true);
  assert.equal(res300.reward.eligibleForRewards, true);
  assert.ok(res300.reward.totalXp > 0);
  assert.equal(res300.reward.specificXp + res300.reward.flexXp, res300.reward.totalXp);
  assert.ok(res300.reward.fatigueDelta < 0);
});

test('prescribed workout completion bonus triggers at >= 95% duration and not at 80%', () => {
  const refCp = 300;
  const z2Sample: TrainingTickSample = {
    powerWatts: 200,
    isOnFront: false,
    isDrafting: true,
    draftEfficiency: 0.85,
    gapToGroupMeters: 1.5,
  };

  // 30-min (1800s) prescribed ride stopped at 80% (1440s) -> NO completion bonus
  let partial30 = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    targetDurationSec: 1800,
  });
  partial30 = advanceTicks(partial30, z2Sample, 1440, 1.0);
  const resPartial = finalizeTrainingSession(partial30, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
    trainingFocus: 'criticalPower',
  });
  assert.equal(resPartial.completedPrescribedWorkout, false);
  assert.equal(resPartial.reward.completedPrescribedWorkout, false);
  assert.equal(resPartial.reward.completionBonusXp, 0);

  // 30-min (1800s) prescribed ride stopped at 95% (1710s) -> completion bonus (+12% XP & +1 Trust)
  let done30 = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    targetDurationSec: 1800,
  });
  done30 = advanceTicks(done30, z2Sample, 1710, 1.0);
  const resDone = finalizeTrainingSession(done30, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
    trainingFocus: 'criticalPower',
  });
  assert.equal(resDone.completedPrescribedWorkout, true);
  assert.equal(resDone.reward.completedPrescribedWorkout, true);
  assert.ok(resDone.reward.completionBonusXp > 0);
  assert.equal(resDone.reward.dsTrustDelta, resPartial.reward.dsTrustDelta + 1);

  // 60-min (3600s) prescribed ride at 95% (3420s) -> completion bonus, Trust capped to 0 in block session #3
  let done60 = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    targetDurationSec: 3600,
  });
  done60 = advanceTicks(done60, z2Sample, 3420, 1.0);
  const resDoneBlock3 = finalizeTrainingSession(done60, {
    sessionsAlreadyInBlock: 2,
    rodeWithTeamLeader: true,
  });
  assert.equal(resDoneBlock3.completedPrescribedWorkout, true);
  assert.ok(resDoneBlock3.reward.completionBonusXp > 0);
  assert.equal(resDoneBlock3.reward.dsTrustDelta, 0);
});

test('live-telemetry Specific XP split reflects actual work performed (mixed full vs early 20:00 Z2 exit vs pure Z2)', () => {
  const refCp = 300;
  const z2Sample: TrainingTickSample = {
    powerWatts: 200, // 0.67 CP
    isOnFront: false,
    isDrafting: true,
    draftEfficiency: 0.85,
    gapToGroupMeters: 1.5,
    activeIntervalTarget: { minPctCp: 0.58, maxPctCp: 0.76 },
  };
  const vo2Sample: TrainingTickSample = {
    powerWatts: 345, // 1.15 CP
    isOnFront: true,
    isDrafting: false,
    draftEfficiency: 0,
    gapToGroupMeters: 0,
    activeIntervalTarget: { minPctCp: 1.08, maxPctCp: 1.25 },
  };
  const sprintSample: TrainingTickSample = {
    powerWatts: 480, // 1.60 CP
    isOnFront: true,
    isDrafting: false,
    draftEfficiency: 0,
    gapToGroupMeters: 0,
    activeIntervalTarget: { minPctCp: 1.40, maxPctCp: 2.00 },
  };

  // 1. Pure Z2 -> 100% criticalPower
  let pureZ2 = createTrainingTrackerState('z2_group', refCp, { targetDurationSec: 1800 });
  pureZ2 = advanceTicks(pureZ2, z2Sample, 1800, 1.0);
  const pureRes = finalizeTrainingSession(pureZ2, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.deepEqual(pureRes.specificStatSplit, { criticalPower: 1 });

  // 2. Mixed Intervals.icu workout (60m): 35m Z2 + 12m VO2 + 6x15s sprints (at min 50+)
  let mixed = createTrainingTrackerState('intervals_sprint', refCp, { targetDurationSec: 3600 });
  // Early exit at 20:00 (only Z2 ridden so far!)
  mixed = advanceTicks(mixed, z2Sample, 1200, 1.0);
  const earlyExitRes = finalizeTrainingSession(mixed, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.equal(earlyExitRes.specificStatSplit.maxSprintPower, undefined);
  assert.deepEqual(earlyExitRes.specificStatSplit, { criticalPower: 1 });

  // Finish the remaining workout with Z2, VO2, and sprints
  mixed = advanceTicks(mixed, z2Sample, 900, 1.0); // 15m more Z2
  mixed = advanceTicks(mixed, vo2Sample, 720, 1.0); // 12m VO2
  for (let i = 0; i < 6; i++) {
    mixed = advanceTicks(mixed, sprintSample, 15, 1.0);
    mixed = advanceTicks(mixed, z2Sample, 115, 1.0);
  }
  const fullMixedRes = finalizeTrainingSession(mixed, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });

  console.log('\n[Live-Telemetry Split — Mixed Intervals.icu Workout]');
  console.log(`Early 20:00 exit (Z2 only): split=${JSON.stringify(earlyExitRes.specificStatSplit)} | completed=${earlyExitRes.completedPrescribedWorkout} | totalXp=${earlyExitRes.reward.totalXp}`);
  console.log(`Full 60:00 workout (Z2+VO2+6x15s): split=${JSON.stringify(fullMixedRes.specificStatSplit)} | completed=${fullMixedRes.completedPrescribedWorkout} | totalXp=${fullMixedRes.reward.totalXp}`);

  assert.ok((fullMixedRes.specificStatSplit.criticalPower ?? 0) > 0);
  assert.ok((fullMixedRes.specificStatSplit.wPrimeJoules ?? 0) > 0);
  assert.ok((fullMixedRes.specificStatSplit.maxSprintPower ?? 0) > 0);
  const sum = Object.values(fullMixedRes.specificStatSplit).reduce((a, b) => a + (b ?? 0), 0);
  assert.ok(Math.abs(sum - 1.0) < 0.001, `expected split sum 1.0, got ${sum}`);
  assert.equal(fullMixedRes.completedPrescribedWorkout, true);
});

test('wheel_discipline progresses in bot_erg mode with draftEfficiency=0 when gap<=4.0m behind front, while paceline still requires draft>=0.80', () => {
  const refCp = 300;
  const zeroDraftInPack: TrainingTickSample = {
    powerWatts: Math.round(refCp * 0.65),
    isOnFront: false,
    isDrafting: false,
    draftEfficiency: 0,
    gapToGroupMeters: 2.8,
  };

  // 1. bot_erg mode: 60s warmup + 180s inside pack at draftEfficiency=0 completes wheel_discipline
  let botErgTracker = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    goalMode: 'bot_erg',
  });
  botErgTracker = advanceTicks(botErgTracker, zeroDraftInPack, 240, 1.0);
  const botErgGoal = getTrainingHudSnapshot(botErgTracker).goals.find(
    (g) => g.id === 'wheel_discipline'
  );
  assert.ok(botErgGoal, 'expected wheel_discipline goal in bot_erg mode');
  assert.equal(botErgGoal.completed, true);
  assert.equal(botErgGoal.currentValue, 180);

  // 2. bot_erg mode does NOT advance wheel_discipline when on the front or gapped > 4.0m
  let botErgPaused = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    goalMode: 'bot_erg',
  });
  botErgPaused = advanceTicks(botErgPaused, { ...zeroDraftInPack, isOnFront: true }, 120, 1.0);
  botErgPaused = advanceTicks(botErgPaused, { ...zeroDraftInPack, gapToGroupMeters: 5.0 }, 60, 1.0);
  const pausedGoal = getTrainingHudSnapshot(botErgPaused).goals.find(
    (g) => g.id === 'wheel_discipline'
  );
  assert.equal(pausedGoal?.currentValue, 0);
  assert.equal(pausedGoal?.completed, false);

  // 3. paceline mode stays unchanged: draftEfficiency=0 yields 0s progress even with gap<=4.0m
  let pacelineTracker = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    goalMode: 'paceline',
  });
  pacelineTracker = advanceTicks(pacelineTracker, zeroDraftInPack, 240, 1.0);
  const pacelineGoal = getTrainingHudSnapshot(pacelineTracker).goals.find(
    (g) => g.id === 'wheel_discipline'
  );
  assert.ok(pacelineGoal, 'expected wheel_discipline goal in paceline mode');
  assert.equal(pacelineGoal.currentValue, 0);
  assert.equal(pacelineGoal.completed, false);
});

test('coach evaluation updates dynamically to match adjusted ERG and Bot ERG watts on Z2 coffee rides and workout offsets', () => {
  const refCp = 250;

  // 1. Z2 coffee ride raised to 220W in Bot ERG mode (original Z2 is 138-188W)
  const raisedBand = resolveDynamicTrainingTarget({
    type: 'z2_group',
    referenceCpWatts: refCp,
    controlMode: 'bot_erg',
    botErgTargetWatts: 220,
  });
  assert.ok(raisedBand, 'expected adjusted band in bot_erg mode');
  assert.equal(raisedBand.targetWatts, 220);
  assert.equal(raisedBand.minWatts, 195);
  assert.equal(raisedBand.maxWatts, 245);

  let raisedTracker = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    goalMode: 'bot_erg',
  });
  raisedTracker = advanceTicks(
    raisedTracker,
    {
      powerWatts: 220,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 1.5,
      targetPullWatts: raisedBand.targetWatts,
      activeIntervalTarget: {
        minPctCp: raisedBand.minPctCp,
        maxPctCp: raisedBand.maxPctCp,
      },
    },
    180,
    1.0
  );
  const raisedSnap = getTrainingHudSnapshot(raisedTracker);
  assert.equal(raisedSnap.status, 'in-zone');
  assert.equal(raisedSnap.inZoneRatio, 1);
  assert.equal(raisedSnap.surgeWarningActive, false);

  // 2. Z2 coffee ride lowered to 120W in manual ERG mode
  const loweredBand = resolveDynamicTrainingTarget({
    type: 'z2_group',
    referenceCpWatts: refCp,
    controlMode: 'erg',
    manualErgWatts: 120,
  });
  assert.ok(loweredBand, 'expected adjusted band in erg mode');
  assert.equal(loweredBand.minWatts, 95);
  assert.equal(loweredBand.maxWatts, 145);

  let loweredTracker = createTrainingTrackerState({
    type: 'z2_group',
    referenceCpWatts: refCp,
    goalMode: 'paceline',
  });
  loweredTracker = advanceTicks(
    loweredTracker,
    {
      powerWatts: 120,
      isOnFront: false,
      isDrafting: true,
      draftEfficiency: 0.85,
      gapToGroupMeters: 1.5,
      targetPullWatts: loweredBand.targetWatts,
      activeIntervalTarget: {
        minPctCp: loweredBand.minPctCp,
        maxPctCp: loweredBand.maxPctCp,
      },
    },
    180,
    1.0
  );
  assert.equal(getTrainingHudSnapshot(loweredTracker).status, 'in-zone');
  assert.equal(getTrainingHudSnapshot(loweredTracker).inZoneRatio, 1);

  // 3. Terrain mode without a structured workout keeps the default Z2 band (null override)
  const terrainOverride = resolveDynamicTrainingTarget({
    type: 'z2_group',
    referenceCpWatts: refCp,
    controlMode: 'terrain',
    manualErgWatts: 220,
    botErgTargetWatts: 220,
  });
  assert.equal(terrainOverride, null);

  // 4. Bot ERG mode with a structured workout + +20W offset shifts both target and evaluation band
  const shiftedWorkoutBand = resolveDynamicTrainingTarget({
    type: 'intervals_threshold',
    referenceCpWatts: refCp,
    controlMode: 'bot_erg',
    botErgWorkoutOffsetWatts: 20,
    workoutSample: {
      isComplete: false,
      targetWatts: 225,
      bandMinPctCp: 0.84,
      bandMaxPctCp: 0.96,
    },
  });
  assert.ok(shiftedWorkoutBand);
  assert.equal(shiftedWorkoutBand.targetWatts, 245);
  assert.equal(shiftedWorkoutBand.minWatts, 230);
  assert.equal(shiftedWorkoutBand.maxWatts, 260);

  // Direct helper sanity check clamps floor safely at >= 0.15 CP
  const floorBand = computeAdjustedTargetBand({
    type: 'z2_group',
    referenceCpWatts: 250,
    targetWatts: 50,
  });
  assert.equal(floorBand.minPctCp, 0.15);
});

test('workout mode smooths unsmoothed ±15W SB200 ripple, grants 4s step-transition grace, debounces drops by 1.2s, and uses 1s window for >130% CP sprints', () => {
  const refCp = 250;
  let state = createTrainingTrackerState({
    type: 'intervals_threshold',
    referenceCpWatts: refCp,
    targetDurationSec: 1200,
    goalMode: 'workout',
  });

  // Pass through the initial 60s warmup window
  state = advanceTicks(
    state,
    {
      powerWatts: 150,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      isWarmup: true,
      stepId: 'warmup',
    },
    60,
    1.0
  );

  // Step 1: Steady 260W ± 18W unsmoothed ripple around target band 245W..275W (0.98..1.10 CP)
  const targetBand = { minPctCp: 0.98, maxPctCp: 1.10 };
  for (let i = 0; i < 60; i++) {
    const rippleWatts = i % 2 === 0 ? 278 : 242; // Just outside ±18W on each raw 0.5s tick
    state = stepTrainingTracker(
      state,
      {
        powerWatts: rippleWatts,
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
        stepId: 'work-1',
        activeIntervalTarget: targetBand,
      },
      0.5
    );
    const hud = getTrainingHudSnapshot(state);
    assert.equal(
      hud.status,
      'in-zone',
      `Unsmoothed SB200 ripple tick ${i} should stay in-zone, got ${hud.status}`
    );
  }

  // Step 2: Transition to a brand-new step (e.g. 145W recovery) while trainer still spins down from 260W
  for (let i = 0; i < 6; i++) {
    state = stepTrainingTracker(
      state,
      {
        powerWatts: 250, // way above recovery band while ERG settles
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
        stepId: 'rec-1',
        activeIntervalTarget: { minPctCp: 0.52, maxPctCp: 0.64 },
      },
      0.5
    );
    assert.equal(
      getTrainingHudSnapshot(state).status,
      'in-zone',
      `Step transition 4s buffer (t=${(i + 1) * 0.5}s) should keep status in-zone`
    );
  }

  // Wait out the remaining transition buffer and let the 250W spin-down leave the 3s window
  state = advanceTicks(
    state,
    {
      powerWatts: 145,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      stepId: 'rec-1',
      activeIntervalTarget: { minPctCp: 0.52, maxPctCp: 0.64 },
    },
    3.5,
    0.5
  );

  // Brief 1.0s drop below recovery floor stays in-zone due to 3s smoothing + 1.2s debounce
  state = advanceTicks(
    state,
    {
      powerWatts: 80,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      stepId: 'rec-1',
      activeIntervalTarget: { minPctCp: 0.52, maxPctCp: 0.64 },
    },
    1.0,
    0.5
  );
  assert.equal(getTrainingHudSnapshot(state).status, 'in-zone');

  // Sustained drop past 3s window + 1.2s debounce enters grace, then too-easy after grace buffer expires
  state = advanceTicks(
    state,
    {
      powerWatts: 80,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      stepId: 'rec-1',
      activeIntervalTarget: { minPctCp: 0.52, maxPctCp: 0.64 },
    },
    2.5,
    0.5
  );
  assert.equal(getTrainingHudSnapshot(state).status, 'grace');

  state = advanceTicks(
    state,
    {
      powerWatts: 80,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      stepId: 'rec-1',
      activeIntervalTarget: { minPctCp: 0.52, maxPctCp: 0.64 },
    },
    6.0,
    0.5
  );
  assert.equal(getTrainingHudSnapshot(state).status, 'too-easy');

  // Step 3: Sprint step (>130% CP) uses a shorter 1s rolling window so power settles quickly
  const sprintBand = { minPctCp: 1.40, maxPctCp: 1.80 }; // midpoint 1.60 CP = 400W
  state = advanceTicks(
    state,
    {
      powerWatts: 400,
      isOnFront: false,
      isDrafting: false,
      draftEfficiency: 0,
      gapToGroupMeters: 0,
      stepId: 'sprint-1',
      activeIntervalTarget: sprintBand,
    },
    2.0,
    0.5
  );
  assert.equal(getTrainingHudSnapshot(state).status, 'in-zone');
  const win = state.powerWindow ?? [];
  assert.ok(win.length > 0, 'Expected sprint powerWindow to contain samples');
  const totalWindowSpan = win[win.length - 1].t - win[0].t;
  assert.ok(
    totalWindowSpan <= 1.01,
    `Expected >130% CP sprint window trimmed near 1.0s, got ${totalWindowSpan.toFixed(2)}s`
  );
});



