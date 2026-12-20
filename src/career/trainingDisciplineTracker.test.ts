/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTrainingTrackerState,
  finalizeTrainingSession,
  getTrainingHudSnapshot,
  resolveReferenceCpWatts,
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
