/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeExpectedRank,
  createDsExecutionTracker,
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
  assert.ok(result.dsTrustDelta >= 0, `expected zero Trust penalty, got ${result.dsTrustDelta}`);
  assert.equal(result.dsGrade, 'A', `expected Earned Free Role #6 to land at A, got ${result.dsGrade}`);
});

test('Low-Compliance Domestique: ignoring orders with poor finish -> D grade and proportional negative Trust (no 30s cliff)', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Brief loyalty (2 min), then neglects leader duties for 10 min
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

  const lowComp = gradeRaceExecution(state, {
    finishRank: 28,
    fieldSize: 100,
    competitionMultiplier: 1.5,
    preRaceRatingRank: 30,
    protectedLeaderFinishRank: 19,
    protectedLeaderTargetRank: 10,
  });

  console.log(
    `[Low-Compliance Domestique] Grade=${lowComp.dsGrade} | Comp=${lowComp.compliancePct}% | Trust=${lowComp.dsTrustDelta} | Rep=+${lowComp.reputationDelta} | Bonus=${lowComp.resultBonus} | XP=${lowComp.raceReward.totalXp} | Notes="${lowComp.debriefNotes.join(' | ')}"`
  );

  assert.equal(lowComp.dsGrade, 'D');
  assert.ok(
    lowComp.dsTrustDelta <= -4 && lowComp.dsTrustDelta >= -10,
    `expected proportional negative dsTrustDelta in [-10, -4], got ${lowComp.dsTrustDelta}`
  );
  assert.equal(lowComp.leaderDelivered, false);
});

test('Opportunistic Domestique: low compliance (~20%) but wins race -> softened grade, strong natural Rep, no positive Trust', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // 2 min near leader, then 8 min off front soloing to the win (~20% compliance)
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
    120,
    5.0
  );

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
    480,
    2.0
  );

  const opportunisticWin = gradeRaceExecution(state, {
    finishRank: 1,
    fieldSize: 100,
    competitionMultiplier: 2,
    preRaceRatingRank: 40,
    protectedLeaderFinishRank: 9,
    protectedLeaderTargetRank: 10,
  });

  console.log(
    `[Opportunistic Domestique Win] Grade=${opportunisticWin.dsGrade} | Comp=${opportunisticWin.compliancePct}% | Trust=${opportunisticWin.dsTrustDelta} | Rep=+${opportunisticWin.reputationDelta} | Bonus=${opportunisticWin.resultBonus} | XP=${opportunisticWin.raceReward.totalXp} | Notes="${opportunisticWin.debriefNotes.join(' | ')}"`
  );

  assert.ok(opportunisticWin.compliancePct < 30, `expected low compliance, got ${opportunisticWin.compliancePct}%`);
  assert.ok(
    opportunisticWin.dsGrade === 'B' || opportunisticWin.dsGrade === 'C',
    `expected softened B/C grade for low-compliance win, got ${opportunisticWin.dsGrade}`
  );
  assert.ok(
    opportunisticWin.dsTrustDelta <= 0,
    `expected no positive Trust for neglecting duties, got ${opportunisticWin.dsTrustDelta}`
  );
  assert.ok(
    opportunisticWin.reputationDelta >= 20,
    `expected strong natural result Rep for win, got ${opportunisticWin.reputationDelta}`
  );
  assert.ok(
    opportunisticWin.debriefNotes.some((n) => /opportunistic/i.test(n) && /low order compliance/i.test(n)),
    `expected opportunistic win debrief note, got: ${opportunisticWin.debriefNotes.join(' | ')}`
  );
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
  assert.equal(aeroRes.raceReward.focusBonusXp, 0);
  assert.equal(aeroRes.raceReward.focusStat, null);
  assert.equal(aeroRes.raceReward.grandTotalXp, aeroRes.raceReward.totalXp);

  // Forwarding trainingFocus adds +15% Focus Synergy bonus XP
  const focusedRes = gradeRaceExecution(surfer, {
    finishRank: 45,
    fieldSize: 120,
    competitionMultiplier: 1,
    protectedLeaderFinishRank: 4,
    trainingFocus: 'weightKg',
  });
  assert.equal(focusedRes.raceReward.focusStat, 'weightKg');
  assert.equal(focusedRes.raceReward.focusBonusXp, Math.round(focusedRes.raceReward.totalXp * 0.15));
  assert.equal(
    focusedRes.raceReward.grandTotalXp,
    focusedRes.raceReward.totalXp + focusedRes.raceReward.focusBonusXp
  );
});

test('Domestique protect-leader meter bands: <=5m increases, leader in draft increases faster, 5-10m stays steady, >10m or split group decreases', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  const startScore = state.protectScore;

  // 1. Within 5m (not directly drafting player): steady positive gain
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 260,
      distanceRemainingKm: 25,
      gapToProtectedLeaderMeters: 3.5,
      aheadOfProtectedLeader: false,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      protectedLeaderActive: true,
    },
    60,
    1.0
  );
  const afterEscortScore = state.protectScore;
  const escortRate = state.lastMeterRatePerMin;
  assert.ok(afterEscortScore > startScore, 'within 5m increases domestique score');
  assert.equal(state.lastMeterTrend, 'up');
  assert.ok(escortRate > 0);

  // 2. Leader behind player and in player draft (<=5m): faster increase
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 310,
      distanceRemainingKm: 24,
      gapToProtectedLeaderMeters: 2.2,
      aheadOfProtectedLeader: true,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      protectedLeaderActive: true,
    },
    60,
    1.0
  );
  const afterDraftShieldScore = state.protectScore;
  const draftGain = afterDraftShieldScore - afterEscortScore;
  const escortGain = afterEscortScore - startScore;
  assert.equal(state.lastMeterTrend, 'fast-up');
  assert.ok(
    state.lastMeterRatePerMin > escortRate && draftGain > escortGain,
    `leader in draft increases meter faster (draftGain=${draftGain.toFixed(2)}, escortGain=${escortGain.toFixed(2)})`
  );

  // 3. Between 5m and 10m in same group: holds completely steady (0 change)
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 250,
      distanceRemainingKm: 23,
      gapToProtectedLeaderMeters: 7.5,
      aheadOfProtectedLeader: false,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      protectedLeaderActive: true,
    },
    60,
    1.0
  );
  assert.equal(state.protectScore, afterDraftShieldScore, '5-10m stays completely steady');
  assert.equal(state.lastMeterRatePerMin, 0);
  assert.equal(state.lastMeterTrend, 'steady');

  // 4. More than 10m away (even in same group): decreases
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 250,
      distanceRemainingKm: 22,
      gapToProtectedLeaderMeters: 14.0,
      aheadOfProtectedLeader: false,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      protectedLeaderActive: true,
    },
    60,
    1.0
  );
  const afterFarGapScore = state.protectScore;
  assert.ok(afterFarGapScore < afterDraftShieldScore, '>10m away decreases score');
  assert.equal(state.lastMeterTrend, 'down');
  assert.ok(state.lastMeterRatePerMin < 0);

  // 5. Different group (even if gap were small): decreases
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 250,
      distanceRemainingKm: 21,
      gapToProtectedLeaderMeters: 4.0,
      aheadOfProtectedLeader: false,
      inSameGroupAsProtectedLeader: false,
      protectedLeaderInPlayerDraft: false,
      protectedLeaderActive: true,
    },
    60,
    1.0
  );
  assert.ok(state.protectScore < afterFarGapScore, 'different group decreases score');
  assert.equal(state.lastMeterTrend, 'down');
  assert.equal(state.lastMeterReason, 'SPLIT GROUP');
});

