/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExpectedRank,
  createDsExecutionTracker,
  GO_ROGUE_PAYOFF_REPUTATION_BONUS,
  gradeRaceExecution,
  stepDsExecutionTracker,
  type DsExecutionTickSample,
  type DsExecutionTrackerState,
} from './dsExecutionGrader.ts';
import { calculateRaceReward } from './careerProgression.ts';

function advanceRaceTicks(
  initial: DsExecutionTrackerState,
  sample: DsExecutionTickSample,
  totalSeconds: number,
  dt = 1.0
): DsExecutionTrackerState {
  let state = initial;
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    state = stepDsExecutionTracker(state, sample, dt);
  }
  return state;
}

test('Loyal Domestique: high protect-leader compliance + leader podium -> A/S grade, positive Trust & raceReward', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Neutralized rollout ignored
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 180,
      distanceRemainingKm: 45,
      isNeutralized: true,
      activeTeamOrder: 'warmup',
      gapToProtectedLeaderMeters: 20,
    },
    120,
    2.0
  );
  assert.equal(state.totalRaceSeconds, 0);

  // 25 min shielding L1 tightly (within 3m, matching protect-escort directive)
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 315, // ~0.88 CP
      distanceRemainingKm: 20,
      draftEfficiency: 0.65,
      activeTeamOrder: 'control',
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 310,
        pctCp: 86,
        urgency: 'normal',
      },
      gapToProtectedLeaderMeters: 3.0,
      aheadOfProtectedLeader: true,
      protectedLeaderActive: true,
    },
    1500,
    5.0
  );

  // 3 min final positioning pull into the climb
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 375,
      distanceRemainingKm: 5,
      gradePct: 5.5,
      draftEfficiency: 0.1,
      activeTeamOrder: 'control',
      activeDsOrder: {
        id: 'protect-controlling-pull',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: 370,
        pctCp: 103,
        urgency: 'action',
      },
      gapToProtectedLeaderMeters: 4.5,
      aheadOfProtectedLeader: true,
      protectedLeaderActive: true,
    },
    180,
    2.0
  );

  const result = gradeRaceExecution(state, {
    finishRank: 24,
    fieldSize: 120,
    competitionMultiplier: 2,
    preRaceRatingRank: 55,
    protectedLeaderFinishRank: 2,
    protectedLeaderTargetRank: 10,
  });

  console.log(
    `\n[Loyal Domestique] Grade=${result.dsGrade} | Trust=${result.dsTrustDelta >= 0 ? '+' : ''}${result.dsTrustDelta} | Rep=+${result.reputationDelta} | Bonus=${result.resultBonus} | XP=${result.raceReward.totalXp} | Stat=${result.primaryEffortStat} | Notes="${result.debriefNotes.join(' | ')}"`
  );

  assert.ok(
    result.dsGrade === 'A' || result.dsGrade === 'S',
    `expected A or S grade, got ${result.dsGrade}`
  );
  assert.ok(result.dsTrustDelta > 0, `expected positive dsTrustDelta, got ${result.dsTrustDelta}`);
  assert.equal(result.wentRogue, false);
  assert.equal(result.leaderDelivered, true);
  assert.ok(result.compliancePct >= 95);
  assert.deepEqual(
    result.raceReward,
    calculateRaceReward({
      dsGrade: result.dsGrade,
      competitionMultiplier: 2,
      resultBonus: result.resultBonus,
      primaryEffortStat: result.primaryEffortStat,
    })
  );
  assert.ok(result.raceReward.totalXp > 200);
  assert.ok(result.debriefNotes.length >= 2 && result.debriefNotes.length <= 3);
});

test('Earned Free Role: protected leader cracks late -> player rides on for 6th with zero Trust penalty', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Loyal protection for first 20 min
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 300,
      distanceRemainingKm: 25,
      draftEfficiency: 0.72,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 2.5,
      protectedLeaderActive: true,
      protectedLeaderCracked: false,
    },
    1200,
    5.0
  );

  // Leader cracks inside final 12 km -> Free Role unlocked!
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 385,
      distanceRemainingKm: 11,
      gradePct: 6,
      draftEfficiency: 0.25,
      activeTeamOrder: 'sit-in',
      isAttackingOrOffFront: true,
      gapToProtectedLeaderMeters: 650,
      protectedLeaderActive: true,
      protectedLeaderCracked: true,
    },
    300,
    5.0
  );

  assert.equal(state.freeRoleUnlocked, true);
  assert.equal(state.wentRogue, false, 'attacking after leader cracked must not flag wentRogue');

  const result = gradeRaceExecution(state, {
    finishRank: 6,
    fieldSize: 100,
    competitionMultiplier: 1.5,
    preRaceRatingRank: 35,
    protectedLeaderFinishRank: 42,
    protectedLeaderTargetRank: 10,
  });

  console.log(
    `[Earned Free Role] Grade=${result.dsGrade} | Trust=+${result.dsTrustDelta} | Rep=+${result.reputationDelta} | Bonus=${result.resultBonus} | XP=${result.raceReward.totalXp} | Notes="${result.debriefNotes.join(' | ')}"`
  );

  assert.equal(result.freeRoleUnlocked, true);
  assert.equal(result.wentRogue, false);
  assert.ok(result.dsTrustDelta >= 0, `expected zero Trust penalty, got ${result.dsTrustDelta}`);
  assert.equal(result.dsGrade, 'A', `expected Earned Free Role #6 to land at A, got ${result.dsGrade}`);
});

test('Go Rogue — Payoff: ignoring sit-in order to win guarantees min A grade, 0 Trust, and balanced Rep vs 4x Monument top-5', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Loyal riding for 15 min
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 290,
      distanceRemainingKm: 20,
      draftEfficiency: 0.78,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 3.0,
      protectedLeaderActive: true,
    },
    900,
    5.0
  );

  // Attacks off front during sit-in for 60s (>= 30s threshold) and solos to victory!
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 460,
      wPrimeFraction: 0.55,
      distanceRemainingKm: 2.5,
      draftEfficiency: 0,
      activeTeamOrder: 'sit-in',
      isAttackingOrOffFront: true,
      gapToProtectedLeaderMeters: 180,
      protectedLeaderActive: true,
    },
    60,
    2.0
  );

  assert.equal(state.wentRogue, true);

  const rogueWin = gradeRaceExecution(state, {
    finishRank: 1,
    fieldSize: 100,
    competitionMultiplier: 2,
    preRaceRatingRank: 40,
    protectedLeaderFinishRank: 9,
    protectedLeaderTargetRank: 10,
  });

  // Compare against an identical non-rogue win to confirm the +12 Rep bonus
  const nonRogueWin = gradeRaceExecution(
    { ...state, wentRogue: false, rogueSeconds: 0 },
    {
      finishRank: 1,
      fieldSize: 100,
      competitionMultiplier: 2,
      preRaceRatingRank: 40,
      protectedLeaderFinishRank: 9,
      protectedLeaderTargetRank: 10,
    }
  );

  // Compare against a 4x Monument top-5 to ensure 2x rogue win Rep stays <= 4x Monument top-5
  const monumentLeader = createDsExecutionTracker({
    role: 'secondary-leader',
    stageJob: 'win-stage',
    referenceCpWatts: 390,
  });
  const monumentTop5 = gradeRaceExecution(monumentLeader, {
    finishRank: 4,
    fieldSize: 160,
    competitionMultiplier: 4,
    expectedRank: 18,
  });

  console.log(
    `[Go Rogue Payoff] Grade=${rogueWin.dsGrade} | Trust=${rogueWin.dsTrustDelta} | Rep=+${rogueWin.reputationDelta} (non-rogue +${nonRogueWin.reputationDelta}, 4x Mon #4 +${monumentTop5.reputationDelta}) | Bonus=${rogueWin.resultBonus} | XP=${rogueWin.raceReward.totalXp} | Notes="${rogueWin.debriefNotes.join(' | ')}"`
  );

  assert.ok(
    rogueWin.dsGrade === 'A' || rogueWin.dsGrade === 'S',
    `expected min A grade on audacious win, got ${rogueWin.dsGrade}`
  );
  assert.equal(rogueWin.dsTrustDelta, 0, 'Go Rogue Payoff should waive negative Trust (0, not positive)');
  assert.equal(
    rogueWin.reputationDelta,
    nonRogueWin.reputationDelta + GO_ROGUE_PAYOFF_REPUTATION_BONUS
  );
  assert.ok(
    rogueWin.reputationDelta <= monumentTop5.reputationDelta,
    `expected 2x rogue win Rep (${rogueWin.reputationDelta}) <= 4x Monument top-5 Rep (${monumentTop5.reputationDelta})`
  );
  assert.ok(
    rogueWin.debriefNotes.some((n) => /audacious/i.test(n) && /sit-in/i.test(n)),
    `expected audacious sit-in debrief note, got: ${rogueWin.debriefNotes.join(' | ')}`
  );
});

test('Go Rogue — Blow-Up: ignoring protect-leader, finishing 28th while leader misses target -> D grade & -12 to -18 Trust', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Brief loyalty (2 min), then abandons leader for 10 min solo attack and explodes
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 280,
      distanceRemainingKm: 30,
      draftEfficiency: 0.75,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 3.0,
      protectedLeaderActive: true,
    },
    120,
    2.0
  );

  state = advanceRaceTicks(
    state,
    {
      powerWatts: 440,
      wPrimeFraction: 0.35,
      distanceRemainingKm: 18,
      draftEfficiency: 0,
      activeTeamOrder: 'control',
      isAttackingOrOffFront: true,
      inBreakaway: true,
      gapToProtectedLeaderMeters: 400,
      protectedLeaderActive: true,
    },
    600,
    5.0
  );

  assert.equal(state.wentRogue, true);

  const blowUp = gradeRaceExecution(state, {
    finishRank: 28,
    fieldSize: 100,
    competitionMultiplier: 1.5,
    preRaceRatingRank: 30,
    protectedLeaderFinishRank: 19,
    protectedLeaderTargetRank: 10,
  });

  console.log(
    `[Go Rogue Blow-Up] Grade=${blowUp.dsGrade} | Trust=${blowUp.dsTrustDelta} | Rep=+${blowUp.reputationDelta} | Bonus=${blowUp.resultBonus} | XP=${blowUp.raceReward.totalXp} | Notes="${blowUp.debriefNotes.join(' | ')}"`
  );

  assert.equal(blowUp.dsGrade, 'D');
  assert.ok(
    blowUp.dsTrustDelta <= -12 && blowUp.dsTrustDelta >= -18,
    `expected dsTrustDelta in [-18, -12], got ${blowUp.dsTrustDelta}`
  );
  assert.equal(blowUp.leaderDelivered, false);
});

test('Go Rogue — Mixed Result (4th-10th): mild -4 Trust hit offset by normal result Reputation', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  state = advanceRaceTicks(
    state,
    {
      powerWatts: 300,
      distanceRemainingKm: 15,
      draftEfficiency: 0.7,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 3,
      protectedLeaderActive: true,
    },
    600,
    5.0
  );

  state = advanceRaceTicks(
    state,
    {
      powerWatts: 450,
      distanceRemainingKm: 3,
      draftEfficiency: 0,
      activeTeamOrder: 'sit-in',
      isAttackingOrOffFront: true,
      gapToProtectedLeaderMeters: 120,
      protectedLeaderActive: true,
    },
    45,
    1.0
  );

  const mixed = gradeRaceExecution(state, {
    finishRank: 7,
    fieldSize: 100,
    competitionMultiplier: 2,
    preRaceRatingRank: 35,
    protectedLeaderFinishRank: 12,
    protectedLeaderTargetRank: 10,
  });

  assert.equal(mixed.wentRogue, true);
  assert.equal(mixed.dsTrustDelta, -4);
  assert.ok(mixed.reputationDelta > 0);
});

test('Leader Overperformance: Underdog L2 (expectedRank 18) finishes 4th in 4x Monument -> S grade, high bonus & Rep', () => {
  let state = createDsExecutionTracker({
    role: 'secondary-leader',
    stageJob: 'win-stage',
    referenceCpWatts: 390,
  });

  // Steady hard Monument tempo + selective climbs
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 355,
      distanceRemainingKm: 30,
      gradePct: 4.5,
      draftEfficiency: 0.55,
      activeTeamOrder: 'control',
    },
    1800,
    5.0
  );

  const expectedRank = computeExpectedRank({
    preRaceRatingRank: 20,
    fieldSize: 160,
    courseFitAdjustment: -2,
  });
  assert.equal(expectedRank, 18);

  const result = gradeRaceExecution(state, {
    finishRank: 4,
    fieldSize: 160,
    competitionMultiplier: 4,
    expectedRank,
    bannerPointsCollected: 6,
  });

  console.log(
    `[Leader Overperformance] Grade=${result.dsGrade} | Trust=+${result.dsTrustDelta} | Rep=+${result.reputationDelta} | Bonus=${result.resultBonus} | XP=${result.raceReward.totalXp} | Stat=${result.primaryEffortStat} | Notes="${result.debriefNotes.join(' | ')}"`
  );

  assert.equal(result.dsGrade, 'S');
  assert.ok(result.resultBonus >= 85, `expected high resultBonus, got ${result.resultBonus}`);
  assert.ok(result.reputationDelta >= 35, `expected high 4x Monument Rep, got ${result.reputationDelta}`);
  assert.ok(result.dsTrustDelta >= 8);
  assert.equal(result.raceReward.totalXp, calculateRaceReward({
    dsGrade: 'S',
    competitionMultiplier: 4,
    resultBonus: result.resultBonus,
    primaryEffortStat: result.primaryEffortStat,
  }).totalXp);
});

test('lead-out and breakaway domestique jobs score final-3km/500m delivery and breakaway persistence', () => {
  // Lead-out delivery
  let leadOut = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'lead-out',
    referenceCpWatts: 370,
  });
  leadOut = advanceRaceTicks(
    leadOut,
    {
      powerWatts: 430,
      distanceRemainingKm: 2.2,
      activeTrainMode: 'sprint',
      inTrain: true,
      aheadOfProtectedLeader: true,
      gapToProtectedLeaderMeters: 3.0,
      protectedLeaderRank: 4,
    },
    150,
    2.0
  );
  leadOut = advanceRaceTicks(
    leadOut,
    {
      powerWatts: 480,
      distanceRemainingKm: 0.4,
      activeTrainMode: 'sprint',
      inTrain: true,
      aheadOfProtectedLeader: true,
      gapToProtectedLeaderMeters: 2.5,
      protectedLeaderRank: 2,
    },
    20,
    1.0
  );
  assert.equal(leadOut.leadOutDeliveredFinal500m, true);
  const leadOutGrade = gradeRaceExecution(leadOut, {
    finishRank: 18,
    fieldSize: 120,
    competitionMultiplier: 1.5,
    protectedLeaderFinishRank: 1,
    protectedLeaderTargetRank: 5,
  });
  assert.equal(leadOutGrade.dsGrade, 'S');

  // Breakaway job
  let breakRider = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'breakaway',
    referenceCpWatts: 360,
  });
  breakRider = advanceRaceTicks(
    breakRider,
    {
      powerWatts: 370,
      distanceRemainingKm: 35,
      activeTeamOrder: 'break',
      inBreakaway: true,
    },
    1200,
    5.0
  );
  const breakGrade = gradeRaceExecution(breakRider, {
    finishRank: 14,
    fieldSize: 120,
    competitionMultiplier: 1.5,
    bannerPointsCollected: 12,
  });
  assert.ok(breakGrade.dsGrade === 'A' || breakGrade.dsGrade === 'S');
  assert.ok(breakGrade.dsTrustDelta > 0);
});

test('primaryEffortStat distinguishes bunch sprint, punchy breakaway, mountain tempo, and aero drafting', () => {
  // 1. Bunch sprint finale -> maxSprintPower
  let sprinter = createDsExecutionTracker({
    role: 'leader',
    stageJob: 'win-stage',
    referenceCpWatts: 380,
    referenceMaxSprintWatts: 1250,
  });
  sprinter = advanceRaceTicks(
    sprinter,
    { powerWatts: 250, distanceRemainingKm: 15, draftEfficiency: 0.85 },
    1500,
    5.0
  );
  sprinter = advanceRaceTicks(
    sprinter,
    { powerWatts: 1080, distanceRemainingKm: 0.2, draftEfficiency: 0 },
    14,
    1.0
  );
  const sprintRes = gradeRaceExecution(sprinter, {
    finishRank: 2,
    fieldSize: 120,
    competitionMultiplier: 2,
    isBunchSprintFinish: true,
  });
  assert.equal(sprintRes.primaryEffortStat, 'maxSprintPower');

  // 2. Punchy breakaway (repeated W' depletion + attacks) -> wPrimeJoules
  let puncheur = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'breakaway',
    referenceCpWatts: 360,
  });
  for (let rep = 0; rep < 5; rep++) {
    puncheur = advanceRaceTicks(
      puncheur,
      { powerWatts: 460, wPrimeFraction: 0.95, distanceRemainingKm: 20, inBreakaway: true },
      2,
      1.0
    );
    puncheur = advanceRaceTicks(
      puncheur,
      { powerWatts: 460, wPrimeFraction: 0.55, distanceRemainingKm: 18, inBreakaway: true },
      60,
      2.0
    );
    puncheur = advanceRaceTicks(
      puncheur,
      { powerWatts: 280, wPrimeFraction: 0.9, distanceRemainingKm: 16, inBreakaway: true },
      120,
      2.0
    );
  }
  const punchRes = gradeRaceExecution(puncheur, {
    finishRank: 9,
    fieldSize: 120,
    competitionMultiplier: 1.5,
  });
  assert.equal(punchRes.primaryEffortStat, 'wPrimeJoules');

  // 3. Steady mountain tempo -> criticalPower
  let climber = createDsExecutionTracker({
    role: 'leader',
    stageJob: 'gain-gc',
    referenceCpWatts: 380,
  });
  climber = advanceRaceTicks(
    climber,
    { powerWatts: 360, gradePct: 7.5, distanceRemainingKm: 12, draftEfficiency: 0.25 },
    1800,
    5.0
  );
  const climbRes = gradeRaceExecution(climber, {
    finishRank: 3,
    fieldSize: 120,
    competitionMultiplier: 2,
  });
  assert.equal(climbRes.primaryEffortStat, 'criticalPower');

  // 4. High peloton draft efficiency -> personalCda
  let surfer = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });
  surfer = advanceRaceTicks(
    surfer,
    {
      powerWatts: 235, // 0.65 CP surfing wheels
      gradePct: 0,
      distanceRemainingKm: 25,
      draftEfficiency: 0.88,
      gapToProtectedLeaderMeters: 2.0,
    },
    1800,
    5.0
  );
  const aeroRes = gradeRaceExecution(surfer, {
    finishRank: 45,
    fieldSize: 120,
    competitionMultiplier: 1,
    protectedLeaderFinishRank: 4,
  });
  assert.equal(aeroRes.primaryEffortStat, 'personalCda');
});
