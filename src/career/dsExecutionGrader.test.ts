/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOMESTIQUE_ORDER_GRACE_SECONDS,
  computeExpectedRank,
  computeOverperformanceBonusPoints,
  createDsExecutionTracker,
  getEffectiveProtectGapThresholds,
  gradeRaceExecution,
  sanitizeDsExecutionTrackerState,
  stepDsExecutionTracker,
  type DsExecutionTickSample,
  type DsExecutionTrackerState,
} from './dsExecutionGrader.ts';
import { calculateRaceReward } from './careerProgression.ts';
import { normalizeCareerSaveState } from './careerStorage.ts';
import { createNewCareer } from './careerState.ts';
import { extractCareerSlotsFromBundle } from '../game/cloudSync.ts';
import { getDefaultRosterForDivision } from '../game/roster.ts';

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
    840,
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

test('Unified domestique meter evaluates all 13 consolidated command families without hidden protect decay', () => {
  const mkOrder = (id: string, targetRole: 'draft' | 'pull' | 'recover' | 'bridge' | 'attack' | 'follow-attack' = 'draft') => ({
    id,
    targetRole,
    showWattMeter: targetRole === 'pull',
    targetWatts: 340,
    pctCp: 95,
    urgency: 'normal' as const,
  });
  const baseState = () =>
    createDsExecutionTracker({
      role: 'domestique',
      stageJob: 'protect-leader',
      referenceCpWatts: 360,
    });

  // 1. Neutral
  let s = stepDsExecutionTracker(
    baseState(),
    {
      powerWatts: 100,
      distanceRemainingKm: 40,
      activeDsOrder: mkOrder('neutral-rollout', 'draft'),
      inSameGroupAsProtectedLeader: false,
    },
    10
  );
  assert.equal(s.lastMeterRatePerMin, 0);
  assert.equal(s.domestiqueScore, 75);

  // 2. W' recovery: recharging +1, holding 0, burning -2
  s = baseState();
  s = stepDsExecutionTracker(s, { powerWatts: 220, distanceRemainingKm: 30, wPrimeFraction: 0.5, activeDsOrder: mkOrder('wprime-recover', 'recover'), inSameGroupAsProtectedLeader: false }, 1);
  s = stepDsExecutionTracker(s, { powerWatts: 220, distanceRemainingKm: 30, wPrimeFraction: 0.54, activeDsOrder: mkOrder('wprime-recover', 'recover'), inSameGroupAsProtectedLeader: false }, 1);
  assert.equal(s.lastMeterRatePerMin, 1);
  s = stepDsExecutionTracker(s, { powerWatts: 250, distanceRemainingKm: 30, wPrimeFraction: 0.54, activeDsOrder: mkOrder('bonk-recover', 'recover') }, 30);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(s, { powerWatts: 430, distanceRemainingKm: 30, wPrimeFraction: 0.35, activeDsOrder: mkOrder('breakaway-prep', 'draft') }, 2);
  assert.equal(s.lastMeterRatePerMin, -2);

  // 3. Hold Wheel (zero !sameGroup penalty)
  s = stepDsExecutionTracker(baseState(), { powerWatts: 280, distanceRemainingKm: 20, draftEfficiency: 0.5, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('second-half-hold-g1', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 1);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 280, distanceRemainingKm: 20, draftEfficiency: 0.18, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('second-half-hold-g1', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 340, distanceRemainingKm: 20, draftEfficiency: 0.05, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('second-half-hold-g1', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, -1);

  // 4. Drop back / wait
  s = baseState();
  s = stepDsExecutionTracker(s, { powerWatts: 180, distanceRemainingKm: 25, gapToProtectedLeaderMeters: 30, activeDsOrder: mkOrder('drop-back-protector', 'recover') }, 1);
  s = stepDsExecutionTracker(s, { powerWatts: 180, distanceRemainingKm: 25, gapToProtectedLeaderMeters: 28, activeDsOrder: mkOrder('drop-back-protector', 'recover') }, 1);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(s, { powerWatts: 360, distanceRemainingKm: 25, gapToProtectedLeaderMeters: 38, activeDsOrder: mkOrder('wait-35m-leader', 'recover') }, 1);
  assert.equal(s.lastMeterRatePerMin, -2);

  // 5. Bridge up to L1
  s = baseState();
  s = stepDsExecutionTracker(s, { powerWatts: 410, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 40, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('bridge-to-leader', 'bridge') }, 1);
  s = stepDsExecutionTracker(s, { powerWatts: 410, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 37, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('bridge-to-leader', 'bridge') }, 1);
  assert.equal(s.lastMeterRatePerMin, 2);
  s = stepDsExecutionTracker(s, { powerWatts: 320, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 37, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('second-half-rescue-bridge', 'bridge') }, 20);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(s, { powerWatts: 250, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 45, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('second-half-rescue-bridge', 'bridge') }, 2);
  assert.equal(s.lastMeterRatePerMin, -2);

  // 6 & 7. Protect & Escort + Default Escort
  s = stepDsExecutionTracker(baseState(), { powerWatts: 310, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 2, aheadOfProtectedLeader: true, protectedLeaderInPlayerDraft: true, activeDsOrder: mkOrder('protect-escort', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 8, activeDsOrder: mkOrder('default-escort', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 2);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, gapToProtectedLeaderMeters: 15, activeDsOrder: mkOrder('default-escort', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, -4);

  // 8. Control Paceline (no hidden protect decay even when L1 is in another group!)
  s = stepDsExecutionTracker(baseState(), { powerWatts: 350, distanceRemainingKm: 20, isFrontOfGroupPuller: true, inSameGroupAsProtectedLeader: false, gapToProtectedLeaderMeters: 30, activeDsOrder: mkOrder('control-pull-front', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, 8);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 280, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: true, inSameGroupAsProtectedLeader: false, activeDsOrder: mkOrder('control-queue', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 220, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: false, activeDsOrder: mkOrder('control-rotating-off', 'recover') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 220, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: false, activeDsOrder: mkOrder('control-pull-front', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, -4);

  // 9. Chase Paceline (no hidden protect decay!)
  s = stepDsExecutionTracker(baseState(), { powerWatts: 390, distanceRemainingKm: 20, isFrontOfGroupPuller: true, inSameGroupAsProtectedLeader: false, gapToProtectedLeaderMeters: 50, activeDsOrder: mkOrder('chase-coalition-pull', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, 10);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: true, activeDsOrder: mkOrder('chase-panic-queue', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 6);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 210, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: false, activeDsOrder: mkOrder('chase-rotating-off', 'recover') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 210, distanceRemainingKm: 20, isFrontOfGroupPuller: false, inFrontPullingQueue: false, activeDsOrder: mkOrder('chase-panic-pull', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, -6);

  // 10. Sprint / Mountain Train
  s = stepDsExecutionTracker(baseState(), { powerWatts: 460, distanceRemainingKm: 1.5, activeTrainMode: 'sprint', inTrain: true, trainSlotIndex: 0, activeDsOrder: mkOrder('train-pilot', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, 12);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 390, distanceRemainingKm: 2.0, activeTrainMode: 'sprint', inTrain: true, trainSlotIndex: 2, activeDsOrder: mkOrder('train-slot', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 6);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 250, distanceRemainingKm: 0.4, activeTrainMode: 'sprint', inTrain: false, isPeelingOffTrain: true, activeDsOrder: mkOrder('train-peel-off', 'recover') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 260, distanceRemainingKm: 2.0, activeTrainMode: 'sprint', inTrain: false, isPeelingOffTrain: false, activeDsOrder: mkOrder('train-slot', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, -6);

  // 11. Breakaway
  s = stepDsExecutionTracker(baseState(), { powerWatts: 480, distanceRemainingKm: 35, isAttackingOrOffFront: true, activeDsOrder: mkOrder('break-launch', 'attack') }, 10);
  assert.equal(s.lastMeterRatePerMin, 8);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 330, distanceRemainingKm: 35, isAttackingOrOffFront: false, inBreakaway: false, activeDsOrder: mkOrder('breakaway-bridge', 'bridge') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 200, distanceRemainingKm: 35, isAttackingOrOffFront: false, inBreakaway: false, activeDsOrder: mkOrder('break-launch', 'attack') }, 10);
  assert.equal(s.lastMeterRatePerMin, -4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 370, distanceRemainingKm: 30, inBreakaway: true, isFrontOfGroupPuller: true, activeDsOrder: mkOrder('breakaway-pull-escape', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, 8);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 300, distanceRemainingKm: 30, inBreakaway: true, isFrontOfGroupPuller: false, activeDsOrder: mkOrder('breakaway-pull-escape', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, 4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 260, distanceRemainingKm: 30, inBreakaway: false, activeDsOrder: mkOrder('breakaway-pull-escape', 'pull') }, 10);
  assert.equal(s.lastMeterRatePerMin, -4);

  // 12. Mark Rival
  s = baseState();
  s = stepDsExecutionTracker(s, { powerWatts: 410, distanceRemainingKm: 20, gapToMarkedRivalMeters: 15, activeDsOrder: mkOrder('mark-rival-bridge', 'bridge') }, 1);
  s = stepDsExecutionTracker(s, { powerWatts: 410, distanceRemainingKm: 20, gapToMarkedRivalMeters: 12, activeDsOrder: mkOrder('mark-rival-bridge', 'bridge') }, 1);
  assert.equal(s.lastMeterRatePerMin, 4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, draftEfficiency: 0.5, gapToMarkedRivalMeters: 4, activeDsOrder: mkOrder('mark-rival-shadow', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 2);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, draftEfficiency: 0.5, gapToMarkedRivalMeters: 15, activeDsOrder: mkOrder('mark-rival-shadow', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 290, distanceRemainingKm: 20, draftEfficiency: 0.5, gapToMarkedRivalMeters: 30, activeDsOrder: mkOrder('mark-rival-shadow', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, -4);

  // 13. Go For Win
  s = stepDsExecutionTracker(baseState(), { powerWatts: 270, distanceRemainingKm: 15, draftEfficiency: 0.5, activeDsOrder: mkOrder('win-conserve', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 1);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 270, distanceRemainingKm: 15, draftEfficiency: 0.18, activeDsOrder: mkOrder('win-conserve', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 270, distanceRemainingKm: 15, draftEfficiency: 0.05, activeDsOrder: mkOrder('win-conserve', 'draft') }, 10);
  assert.equal(s.lastMeterRatePerMin, -1);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 460, distanceRemainingKm: 0.8, isAttackingOrOffFront: true, activeDsOrder: mkOrder('win-finale-sprint', 'attack') }, 10);
  assert.equal(s.lastMeterRatePerMin, 4);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 310, distanceRemainingKm: 4.0, draftEfficiency: 0.4, activeDsOrder: mkOrder('win-finale-attack', 'attack') }, 10);
  assert.equal(s.lastMeterRatePerMin, 0);
  s = stepDsExecutionTracker(baseState(), { powerWatts: 220, distanceRemainingKm: 4.0, draftEfficiency: 0.05, activeDsOrder: mkOrder('win-finale-attack', 'attack') }, 10);
  assert.equal(s.lastMeterRatePerMin, -2);
});

test('Legacy protectScore-only dsTrackerState hydrates cleanly through sanitizer, careerStorage, and cloudSync', () => {
  const legacyRaw = {
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
    referenceMaxSprintWatts: 1000,
    protectedLeaderRole: 'leader',
    protectedLeaderLabel: 'L1',
    totalRaceSeconds: 420,
    protectWindowSeconds: 420,
    protectCompliantSeconds: 260,
    protectScore: 62,
    wentRogue: true,
    rogueSeconds: 35,
  };

  const sanitized = sanitizeDsExecutionTrackerState(legacyRaw);
  assert.ok(sanitized);
  assert.equal(sanitized.domestiqueScore, 62);
  assert.equal(sanitized.protectScore, 62);
  assert.equal(sanitized.protectedLeaderId, null);
  assert.equal(sanitized.lastOrderFamily, null);
  assert.equal(sanitized.orderGraceRemainingSeconds, 0);
  assert.equal(sanitized.orderGracePenaltyBlocked, false);
  assert.equal(sanitized.emaWPrimeDeltaPerSec, 0);
  assert.equal('wentRogue' in sanitized, false);

  const roster = getDefaultRosterForDivision('mens');
  const career = createNewCareer({
    slotId: 'slot-0',
    division: 'men',
    playerName: 'Legacy Tester',
    nationality: 'USA',
    phenotype: 'domestique',
    heightCm: 180,
    weightKg: 70,
    originTier: 'worldtour_prospect',
    baseRoster: roster,
    startingTeam: roster[0].team,
  });
  const legacyCareer = {
    ...career,
    activeCareerMidRace: {
      eventId: 'ev-1',
      eventName: 'Legacy Classic',
      assignedRole: 'domestique' as const,
      reconBuffActive: false,
      competitionMultiplier: 1.5 as const,
      preRaceRatingRank: 20,
      fieldSize: 72,
      expectedRank: 18,
      savedAt: Date.now(),
      raceSnapshot: {} as never,
      dsTrackerState: legacyRaw as unknown as DsExecutionTrackerState,
    },
  };

  const normalized = normalizeCareerSaveState(legacyCareer);
  assert.equal(normalized.activeCareerMidRace?.dsTrackerState?.domestiqueScore, 62);
  assert.equal(normalized.activeCareerMidRace?.dsTrackerState?.protectScore, 62);

  const cloudSlots = extractCareerSlotsFromBundle({
    careerSlots: [legacyCareer, null, null],
  });
  assert.equal(cloudSlots[0]?.activeCareerMidRace?.dsTrackerState?.domestiqueScore, 62);
  assert.equal(cloudSlots[0]?.activeCareerMidRace?.dsTrackerState?.protectScore, 62);
});

test('Sample race sequence trace: escort -> control pull -> chase queue -> W\' recovery -> sprint train pilot -> peel-off', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
    protectedLeaderId: 'rider-l1',
  });
  const rows: string[] = [];
  const stepPhase = (label: string, sample: DsExecutionTickSample, secs: number) => {
    state = advanceRaceTicks(state, sample, secs, 1.0);
    rows.push(
      `${label.padEnd(20)} | ${state.lastMeterRatePerMin >= 0 ? '+' : ''}${state.lastMeterRatePerMin.toFixed(1).padStart(4)}/m | ${state.lastMeterReason.padEnd(14)} | score=${state.domestiqueScore.toFixed(1).padStart(5)}%`
    );
  };

  stepPhase('1. Escort (2m)', {
    powerWatts: 310,
    distanceRemainingKm: 35,
    gapToProtectedLeaderMeters: 2.2,
    aheadOfProtectedLeader: true,
    protectedLeaderInPlayerDraft: true,
    activeDsOrder: { id: 'protect-escort', targetRole: 'draft', showWattMeter: false, targetWatts: 280, pctCp: 78, urgency: 'normal' },
  }, 120);
  stepPhase('2. Control #1 (1m)', {
    powerWatts: 345,
    distanceRemainingKm: 28,
    isFrontOfGroupPuller: true,
    inSameGroupAsProtectedLeader: false,
    gapToProtectedLeaderMeters: 35,
    activeDsOrder: { id: 'control-pull-front', targetRole: 'pull', showWattMeter: true, targetWatts: 340, pctCp: 94, urgency: 'action' },
  }, 60);
  stepPhase('3. Chase line (1m)', {
    powerWatts: 295,
    distanceRemainingKm: 18,
    isFrontOfGroupPuller: false,
    inFrontPullingQueue: true,
    inSameGroupAsProtectedLeader: false,
    activeDsOrder: { id: 'chase-coalition-queue', targetRole: 'draft', showWattMeter: false, targetWatts: 290, pctCp: 81, urgency: 'normal' },
  }, 60);
  stepPhase('4. W\' recover (1m)', {
    powerWatts: 210,
    distanceRemainingKm: 10,
    wPrimeFraction: 0.99,
    activeDsOrder: { id: 'wprime-recover', targetRole: 'recover', showWattMeter: false, targetWatts: 215, pctCp: 60, urgency: 'recover' },
  }, 60);
  stepPhase('5. Train pilot (30s)', {
    powerWatts: 460,
    distanceRemainingKm: 1.2,
    activeTrainMode: 'sprint',
    inTrain: true,
    trainSlotIndex: 0,
    activeDsOrder: { id: 'train-pilot', targetRole: 'pull', showWattMeter: true, targetWatts: 450, pctCp: 125, urgency: 'urgent' },
  }, 30);
  stepPhase('6. Peel off (30s)', {
    powerWatts: 240,
    distanceRemainingKm: 0.4,
    activeTrainMode: 'sprint',
    inTrain: false,
    isPeelingOffTrain: true,
    activeDsOrder: { id: 'train-peel-off', targetRole: 'recover', showWattMeter: false, targetWatts: 220, pctCp: 62, urgency: 'normal' },
  }, 30);

  console.log('\n[Unified Domestique Trace]\n' + rows.join('\n'));
  assert.ok(state.domestiqueScore > 75 && state.domestiqueScore <= 100);
  assert.equal(state.domestiqueScore, state.protectScore);
});

test('Domestique 15s grace period blocks penalties across Protect <-> Chase switches while allowing early positive gains', () => {
  const mkOrder = (
    id: string,
    targetRole: 'draft' | 'pull' | 'recover' = 'draft'
  ) => ({
    id,
    targetRole,
    showWattMeter: targetRole === 'pull',
    targetWatts: 330,
    pctCp: 92,
    urgency: 'normal' as const,
  });

  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
    protectedLeaderId: 'leader-1',
  });

  // 1. Escorting leader at back of pack -> steady positive points, no grace on initial tick
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 280,
      distanceRemainingKm: 35,
      gapToProtectedLeaderMeters: 2.5,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('protect-escort', 'draft'),
    },
    30,
    1.0
  );
  const scoreBeforeChase = state.domestiqueScore;
  assert.ok(scoreBeforeChase > 75);
  assert.equal(state.lastOrderFamily, 'protect');
  assert.equal(state.orderGraceRemainingSeconds, 0);

  // 2. DS issues Chase while player is 40m behind front chase line -> 15s grace blocks -6/m penalty
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 390,
      distanceRemainingKm: 34,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('chase-coalition-queue', 'draft'),
    },
    1.0
  );
  assert.equal(state.lastOrderFamily, 'chase');
  assert.equal(state.orderGraceRemainingSeconds, DOMESTIQUE_ORDER_GRACE_SECONDS - 1);
  assert.equal(state.orderGracePenaltyBlocked, true);
  assert.equal(state.lastMeterRatePerMin, 0);
  assert.equal(state.lastMeterTrend, 'steady');
  assert.equal(state.lastMeterReason, 'JOIN CHASE');
  assert.equal(state.domestiqueScore, scoreBeforeChase);

  // 4 more seconds riding through pack -> still protected
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 395,
      distanceRemainingKm: 33.9,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('chase-coalition-queue', 'draft'),
    },
    4,
    1.0
  );
  assert.equal(state.orderGraceRemainingSeconds, DOMESTIQUE_ORDER_GRACE_SECONDS - 5);
  assert.equal(state.domestiqueScore, scoreBeforeChase);

  // 3. Reaches chase line on second 6 -> earns +6/m immediately even though grace still ticking down
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 340,
      distanceRemainingKm: 33.5,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: true,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('chase-coalition-queue', 'draft'),
    },
    5,
    1.0
  );
  const scoreAfterChaseWork = state.domestiqueScore;
  assert.equal(state.lastMeterRatePerMin, 6);
  assert.equal(state.orderGracePenaltyBlocked, false);
  assert.equal(state.orderGraceRemainingSeconds, DOMESTIQUE_ORDER_GRACE_SECONDS - 10);
  assert.ok(scoreAfterChaseWork > scoreBeforeChase);

  // 4. Break caught -> DS switches back to Protect while leader is 40m behind
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 220,
      distanceRemainingKm: 32,
      gapToProtectedLeaderMeters: 40,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('protect-escort', 'draft'),
    },
    15,
    1.0
  );
  assert.equal(state.lastOrderFamily, 'protect');
  assert.equal(state.domestiqueScore, scoreAfterChaseWork, '15s after switching back to Protect has zero penalty');
  assert.equal(state.orderGraceRemainingSeconds, 0);

  // 5. Second 16 still >10m behind leader -> standard -4/m decay resumes
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 220,
      distanceRemainingKm: 31.9,
      gapToProtectedLeaderMeters: 35,
      inSameGroupAsProtectedLeader: true,
      activeDsOrder: mkOrder('protect-escort', 'draft'),
    },
    1.0
  );
  assert.equal(state.orderGracePenaltyBlocked, false);
  assert.equal(state.lastMeterRatePerMin, -4);
  assert.ok(state.domestiqueScore < scoreAfterChaseWork);
});

test('Routine paceline sub-command rotations within Chase or Control do not reset the grace timer', () => {
  const mkOrder = (
    id: string,
    targetRole: 'draft' | 'pull' | 'recover' = 'draft'
  ) => ({
    id,
    targetRole,
    showWattMeter: targetRole === 'pull',
    targetWatts: 340,
    pctCp: 95,
    urgency: 'normal' as const,
  });

  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
  });

  // Start in protect, then switch to chase and exhaust the 15s grace period
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 290,
      distanceRemainingKm: 25,
      gapToProtectedLeaderMeters: 2,
      activeDsOrder: mkOrder('protect-escort', 'draft'),
    },
    1.0
  );
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 350,
      distanceRemainingKm: 24,
      isFrontOfGroupPuller: true,
      activeDsOrder: mkOrder('chase-coalition-pull', 'pull'),
    },
    DOMESTIQUE_ORDER_GRACE_SECONDS,
    1.0
  );
  assert.equal(state.orderGraceRemainingSeconds, 0);

  // Rotate from chase-coalition-pull -> chase-rotating-off -> chase-panic-pull (same 'chase' family)
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 210,
      distanceRemainingKm: 23.9,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      activeDsOrder: mkOrder('chase-rotating-off', 'recover'),
    },
    1.0
  );
  assert.equal(state.lastOrderFamily, 'chase');
  assert.equal(state.orderGraceRemainingSeconds, 0);

  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 210,
      distanceRemainingKm: 23.8,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      activeDsOrder: mkOrder('chase-panic-pull', 'pull'),
    },
    1.0
  );
  assert.equal(state.lastOrderFamily, 'chase');
  assert.equal(state.orderGraceRemainingSeconds, 0);
  assert.equal(state.orderGracePenaltyBlocked, false);
  assert.equal(state.lastMeterRatePerMin, -6);

  // Switch to Control family -> triggers fresh 15s grace; rotating inside Control does not reset it
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 220,
      distanceRemainingKm: 23,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      activeDsOrder: mkOrder('control-queue', 'draft'),
    },
    1.0
  );
  assert.equal(state.lastOrderFamily, 'control');
  assert.equal(state.orderGraceRemainingSeconds, DOMESTIQUE_ORDER_GRACE_SECONDS - 1);
  assert.equal(state.orderGracePenaltyBlocked, true);

  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 220,
      distanceRemainingKm: 22.9,
      isFrontOfGroupPuller: false,
      inFrontPullingQueue: false,
      activeDsOrder: mkOrder('control-pull-front', 'pull'),
    },
    1.0
  );
  assert.equal(state.lastOrderFamily, 'control');
  assert.equal(state.orderGraceRemainingSeconds, DOMESTIQUE_ORDER_GRACE_SECONDS - 2);
});

test('Domestique release checkpoint locks compliance score permanently and awards Overtime Bonus Flex XP & DS Trust when staying with leader', () => {
  let state = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 360,
    protectedLeaderId: 'leader-1',
    protectedLeaderTargetRank: 15,
    protectedLeaderGoalLabel: 'Top 15',
    releaseDistanceKm: 80,
    releaseLandmarkLabel: 'the base of Col du Galibier (80.0 km)',
    releaseShortLabel: 'GALIBIER BASE',
  });

  // 1. Loyal escort before release point -> climbs to high score
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 310,
      distanceRemainingKm: 45,
      distanceCompletedKm: 75,
      gapToProtectedLeaderMeters: 2.0,
      aheadOfProtectedLeader: true,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      protectedLeaderActive: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 300,
        pctCp: 83,
        urgency: 'normal',
      },
    },
    180,
    1.0
  );
  assert.equal(state.dutyReleased, false);
  const preReleaseScore = state.domestiqueScore;
  assert.ok(preReleaseScore > 80);

  // 2. Cross release checkpoint at 80.2 km -> latches dutyReleased & lockedDomestiqueScore
  state = stepDsExecutionTracker(
    state,
    {
      powerWatts: 300,
      distanceRemainingKm: 39.8,
      distanceCompletedKm: 80.2,
      gapToProtectedLeaderMeters: 2.5,
      aheadOfProtectedLeader: true,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      protectedLeaderActive: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 300,
        pctCp: 83,
        urgency: 'normal',
      },
    },
    1.0
  );
  assert.equal(state.dutyReleased, true);
  assert.equal(state.lockedDomestiqueScore, preReleaseScore);

  // 3. Stay in leader's group executing DS orders for 130s -> earns Overtime Bonus Flex XP & +2 DS Trust while score stays locked
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 315,
      distanceRemainingKm: 35,
      distanceCompletedKm: 85,
      gapToProtectedLeaderMeters: 2.2,
      aheadOfProtectedLeader: true,
      inSameGroupAsProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      protectedLeaderActive: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 300,
        pctCp: 83,
        urgency: 'normal',
      },
    },
    130,
    1.0
  );
  assert.equal(state.domestiqueScore, preReleaseScore);
  assert.equal(state.overtimeCurrentlyEarning, true);
  assert.ok(state.overtimeBonusFlexXp > 20, `expected Overtime Flex XP > 20, got ${state.overtimeBonusFlexXp}`);
  assert.equal(state.overtimeTrustBonus, 2);

  // 4. Get dropped on final climb (400m behind in split group) -> ZERO score loss! Overtime pauses.
  const xpBeforeDrop = state.overtimeBonusFlexXp;
  state = advanceRaceTicks(
    state,
    {
      powerWatts: 220,
      distanceRemainingKm: 12,
      distanceCompletedKm: 108,
      gapToProtectedLeaderMeters: 400,
      aheadOfProtectedLeader: false,
      inSameGroupAsProtectedLeader: false,
      protectedLeaderInPlayerDraft: false,
      protectedLeaderActive: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 300,
        pctCp: 83,
        urgency: 'normal',
      },
    },
    300,
    5.0
  );
  assert.equal(state.domestiqueScore, preReleaseScore, 'Score must remain permanently locked after release even when dropped');
  assert.equal(state.overtimeCurrentlyEarning, false);
  assert.equal(state.overtimeBonusFlexXp, xpBeforeDrop);

  // 5. Settlement: leader finishes 14th against realistic Top 15 goal -> leaderDelivered === true, Overtime XP & Trust credited!
  const result = gradeRaceExecution(state, {
    finishRank: 38,
    fieldSize: 72,
    competitionMultiplier: 1.5,
    preRaceRatingRank: 44,
    protectedLeaderFinishRank: 14,
  });
  assert.equal(result.dutyReleased, true);
  assert.equal(result.protectedLeaderTargetRank, 15);
  assert.equal(result.leaderDelivered, true, '14th should meet realistic Top 15 leader target');
  assert.ok(result.overtimeBonusFlexXp > 0);
  assert.equal(result.overtimeTrustBonus, 2);
  assert.ok(
    result.debriefNotes.some((n) => /overtime/i.test(n) || /locked/i.test(n)),
    `expected release/overtime note in debrief, got: ${result.debriefNotes.join(' | ')}`
  );

  // 6. Serialization round-trip via sanitizer preserves release & overtime state
  const roundTripped = sanitizeDsExecutionTrackerState(JSON.parse(JSON.stringify(state)));
  assert.ok(roundTripped);
  assert.equal(roundTripped.dutyReleased, true);
  assert.equal(roundTripped.protectedLeaderTargetRank, 15);
  assert.equal(roundTripped.releaseDistanceKm, 80);
  assert.equal(roundTripped.overtimeTrustBonus, 2);
});

test('Domestique Overperformance XP scales with spots gained over expected finishing position', () => {
  assert.equal(computeOverperformanceBonusPoints(50, 50), 0);
  assert.equal(computeOverperformanceBonusPoints(50, 58), 0);
  const smallBeat = computeOverperformanceBonusPoints(50, 45);
  const bigBeat = computeOverperformanceBonusPoints(50, 20);
  assert.ok(smallBeat > 0 && smallBeat <= 8, `expected very small +5 spot bonus, got ${smallBeat}`);
  assert.ok(bigBeat >= 45, `expected strong +30 spot bonus, got ${bigBeat}`);
  assert.ok(bigBeat > smallBeat * 5, `expected superlinear scaling (${smallBeat} vs ${bigBeat})`);

  let baseState = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'lead-out',
    referenceCpWatts: 380,
  });
  baseState = advanceRaceTicks(
    baseState,
    {
      powerWatts: 310,
      distanceRemainingKm: 12,
      draftEfficiency: 0.72,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 3.0,
      protectedLeaderActive: true,
    },
    300,
    5.0
  );

  const atExpected = gradeRaceExecution(baseState, {
    finishRank: 50,
    fieldSize: 72,
    competitionMultiplier: 1,
    expectedRank: 50,
  });
  const slightlyBetter = gradeRaceExecution(baseState, {
    finishRank: 45,
    fieldSize: 72,
    competitionMultiplier: 1,
    expectedRank: 50,
  });
  const hugeBeat = gradeRaceExecution(baseState, {
    finishRank: 20,
    fieldSize: 72,
    competitionMultiplier: 1,
    expectedRank: 50,
  });

  const smallXpGain = slightlyBetter.raceReward.totalXp - atExpected.raceReward.totalXp;
  const bigXpGain = hugeBeat.raceReward.totalXp - atExpected.raceReward.totalXp;
  assert.ok(smallXpGain > 0 && smallXpGain <= 10, `expected small XP gain for +5 spots, got +${smallXpGain}`);
  assert.ok(bigXpGain >= 55, `expected nice XP gain for +30 spots, got +${bigXpGain}`);
  assert.ok(
    hugeBeat.debriefNotes.some((n) => /outperformed expected #50 by 30 spots/i.test(n)),
    `expected overperformance debrief note, got: ${hugeBeat.debriefNotes.join(' | ')}`
  );
});

test('Pilot mode never grants +4.0/m without active leader draft and riding beside leader avoids OFF FRONT -4.0/m', () => {
  const base = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 300,
    protectedLeaderId: 'groenewegen',
    protectedLeaderLabel: 'L1',
    releaseDistanceKm: 5.0,
  });

  // 1. Pilot active but leader is NOT in draft (e.g., ahead / beside) -> +2.0/m escort, not +4.0/m
  const pilotNotInDraft = stepDsExecutionTracker(
    base,
    {
      powerWatts: 290,
      distanceRemainingKm: 25,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 2.5,
      aheadOfProtectedLeader: false,
      protectedLeaderInPlayerDraft: false,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 270,
        pctCp: 90,
        urgency: 'action',
      },
    },
    10
  );
  assert.equal(pilotNotInDraft.lastMeterRatePerMin, 2.0);
  assert.equal(pilotNotInDraft.lastMeterReason, 'ESCORT <=5m');

  // 2. Pilot active with leader stretched 8m behind (not in draft) -> 0.0/m hold, not +4.0/m
  const pilotStretched = stepDsExecutionTracker(
    base,
    {
      powerWatts: 290,
      distanceRemainingKm: 25,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 8.0,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 270,
        pctCp: 90,
        urgency: 'action',
      },
    },
    10
  );
  assert.equal(pilotStretched.lastMeterRatePerMin, 0.0);
  assert.equal(pilotStretched.lastMeterReason, 'HOLD 5-10m');

  // 3. Pilot active with leader truly dropped 11.5m behind -> -4.0/m GAP >10m, not +4.0/m
  const pilotDropped = stepDsExecutionTracker(
    base,
    {
      powerWatts: 290,
      distanceRemainingKm: 25,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 11.5,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 270,
        pctCp: 90,
        urgency: 'action',
      },
    },
    10
  );
  assert.equal(pilotDropped.lastMeterRatePerMin, -4.0);
  assert.equal(pilotDropped.lastMeterReason, 'GAP >10m');

  // 4. Pilot active with leader right beside/behind (<=5m) while player targetRole is attack/bridge -> no OFF FRONT -4.0/m
  const besideWhileSurging = stepDsExecutionTracker(
    base,
    {
      powerWatts: 340,
      distanceRemainingKm: 25,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 1.5,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      isAttackingOrOffFront: true,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 270,
        pctCp: 90,
        urgency: 'action',
      },
    },
    10
  );
  assert.equal(besideWhileSurging.lastMeterRatePerMin, 2.0);
  assert.equal(besideWhileSurging.lastMeterReason, 'ESCORT <=5m');

  // 5. Overtime: piloting with leader NOT in draft does NOT award +4.0/m bonus
  const released = stepDsExecutionTracker(
    base,
    {
      powerWatts: 260,
      distanceRemainingKm: 4.0,
      distanceCompletedKm: 12.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 8.5,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      isPilotingLeader: true,
    },
    10
  );
  assert.equal(released.dutyReleased, true);
  assert.equal(released.overtimeActiveSeconds, 0);
  assert.equal(released.overtimeBonusFlexXp, 0);
});

test('Downhill domestique scoring widens leader gap bands with descent steepness without pausing penalties', () => {
  const flat = getEffectiveProtectGapThresholds(0);
  assert.equal(flat.isDescentWidened, false);
  assert.equal(flat.gainMaxGapM, 5);
  assert.equal(flat.steadyMaxGapM, 10);

  const mildDescent = getEffectiveProtectGapThresholds(-2.0);
  assert.equal(mildDescent.isDescentWidened, true);
  assert.equal(mildDescent.gainMaxGapM, 10);
  assert.equal(mildDescent.steadyMaxGapM, 22);

  const steepDescent = getEffectiveProtectGapThresholds(-6.5);
  assert.equal(steepDescent.isDescentWidened, true);
  assert.equal(steepDescent.gainMaxGapM, 15);
  assert.equal(steepDescent.steadyMaxGapM, 35);

  const base = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 340,
    protectedLeaderLabel: 'L1',
  });

  const protectOrder = {
    id: 'protect-escort',
    targetRole: 'draft' as const,
    showWattMeter: false,
    targetWatts: 220,
    pctCp: 65,
    urgency: 'normal' as const,
  };

  // On flat road, 18m gap deducts -4.0/m
  const flatGap18 = stepDsExecutionTracker(
    base,
    {
      powerWatts: 240,
      distanceRemainingKm: 25,
      gradePct: 0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 18,
      activeDsOrder: protectOrder,
    },
    30
  );
  assert.equal(flatGap18.lastMeterRatePerMin, -4.0);
  assert.equal(flatGap18.lastMeterReason, 'GAP >10m');

  // On -5% descent (steady threshold ~31.75m), 18m gap holds steady at 0.0/m instead of draining
  const dhHold18 = stepDsExecutionTracker(
    base,
    {
      powerWatts: 180,
      distanceRemainingKm: 25,
      gradePct: -5.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 18,
      activeDsOrder: protectOrder,
    },
    30
  );
  assert.equal(dhHold18.lastMeterRatePerMin, 0.0);
  assert.match(dhHold18.lastMeterReason, /^DH HOLD <=/);

  // On -6% descent, 13m gap still earns +2.0/m downhill escort credit
  const dhEscort13 = stepDsExecutionTracker(
    base,
    {
      powerWatts: 180,
      distanceRemainingKm: 25,
      gradePct: -6.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 13,
      activeDsOrder: protectOrder,
    },
    30
  );
  assert.equal(dhEscort13.lastMeterRatePerMin, 2.0);
  assert.equal(dhEscort13.lastMeterReason, 'DH ESCORT <=15m');

  // Penalties are NOT paused on descents: 42m gap (> 35m cap) or split group still deducts -4.0/m
  const dhTooFar = stepDsExecutionTracker(
    base,
    {
      powerWatts: 260,
      distanceRemainingKm: 25,
      gradePct: -6.5,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 42,
      activeDsOrder: protectOrder,
    },
    30
  );
  assert.equal(dhTooFar.lastMeterRatePerMin, -4.0);
  assert.equal(dhTooFar.lastMeterReason, 'GAP >35m (DH)');

  const dhSplit = stepDsExecutionTracker(
    base,
    {
      powerWatts: 260,
      distanceRemainingKm: 25,
      gradePct: -6.5,
      inSameGroupAsProtectedLeader: false,
      gapToProtectedLeaderMeters: 20,
      activeDsOrder: protectOrder,
    },
    30
  );
  assert.equal(dhSplit.lastMeterRatePerMin, -4.0);
  assert.equal(dhSplit.lastMeterReason, 'SPLIT GROUP');
});

test('DS execution grader awards full credit and overtime bonus XP for pivoted own-result and leader-rescue orders', () => {
  const mkOrder = (id: string, targetRole: any, isPivot = false) => ({
    id,
    targetRole,
    showWattMeter: false,
    targetWatts: 280,
    pctCp: 85,
    urgency: 'normal' as const,
    isPivot,
  });

  const baseBreak = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'breakaway',
    referenceCpWatts: 330,
    protectedLeaderLabel: 'L1',
    releaseDistanceKm: 30,
  });

  // 1. Own-result draft rewards drafting (+2.0/m) and steady pacing without "BURNING W'" penalty
  const ownDraft = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 270,
      distanceRemainingKm: 25,
      distanceCompletedKm: 15,
      draftEfficiency: 0.55,
      inSameGroupAsProtectedLeader: false,
      activeDsOrder: mkOrder('own-result-draft', 'draft', true),
    },
    10
  );
  assert.equal(ownDraft.lastOrderFamily, 'own-result');
  assert.equal(ownDraft.lastMeterRatePerMin, 2.0);
  assert.equal(ownDraft.lastMeterReason, 'OWN RESULT');

  // 2. Own-result move-up rewards hard bridging effort (+4.0/m)
  const ownMoveUp = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 350,
      distanceRemainingKm: 22,
      distanceCompletedKm: 18,
      isAttackingOrOffFront: true,
      gapToNextGroupMeters: 160,
      inSameGroupAsProtectedLeader: false,
      activeDsOrder: mkOrder('own-result-move-up', 'bridge', true),
    },
    10
  );
  assert.equal(ownMoveUp.lastMeterRatePerMin, 4.0);
  assert.equal(ownMoveUp.lastMeterReason, 'CLOSING GROUP');

  // 3. Own-result sprint rewards final-km push (+4.0/m) before release lock
  const ownSprint = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 430,
      distanceRemainingKm: 0.7,
      distanceCompletedKm: 29.3,
      isAttackingOrOffFront: true,
      inSameGroupAsProtectedLeader: false,
      activeDsOrder: mkOrder('own-result-sprint', 'attack', true),
    },
    10
  );
  assert.equal(ownSprint.lastMeterRatePerMin, 4.0);
  assert.equal(ownSprint.lastMeterReason, 'OWN RESULT SPRINT');

  // 4. Pivot escort leader grants full protect credit when riding alongside rescued L2
  const pivotEscort = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 250,
      distanceRemainingKm: 20,
      distanceCompletedKm: 20,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 3.0,
      activeDsOrder: { ...mkOrder('pivot-escort-leader', 'draft', true), targetLeaderId: 'l2-id' },
    },
    10
  );
  assert.equal(pivotEscort.lastOrderFamily, 'protect');
  assert.equal(pivotEscort.lastMeterRatePerMin, 2.0);

  // 5. win-finale-prep maps to recover family and rewards recharging W' (pre-release)
  let winPrep = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 200,
      distanceRemainingKm: 6,
      distanceCompletedKm: 28,
      wPrimeFraction: 0.38,
      activeDsOrder: mkOrder('win-finale-prep', 'draft', false),
    },
    1
  );
  winPrep = stepDsExecutionTracker(
    winPrep,
    {
      powerWatts: 200,
      distanceRemainingKm: 6,
      distanceCompletedKm: 28,
      wPrimeFraction: 0.44,
      activeDsOrder: mkOrder('win-finale-prep', 'draft', false),
    },
    2
  );
  assert.equal(winPrep.lastOrderFamily, 'recover');
  assert.equal(winPrep.lastMeterRatePerMin, 1.0);
  assert.equal(winPrep.lastMeterReason, "RECHARGING W'");

  // 6. Post-release overtime bonus XP earns while executing an active own-result pivot even when L1 is far ahead
  const released = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 270,
      distanceRemainingKm: 10,
      distanceCompletedKm: 30,
      draftEfficiency: 0.5,
      inSameGroupAsProtectedLeader: false,
      activeDsOrder: mkOrder('own-result-draft', 'draft', true),
    },
    10
  );
  assert.equal(released.dutyReleased, true);
  assert.equal(released.overtimeCurrentlyEarning, true);
  assert.ok(released.overtimeBonusFlexXp > 0, 'Expected overtime bonus XP while executing active own-result pivot');

  // 7. Family switch from breakaway -> own-result triggers grace period blocking negative ticks
  const fromBreak = stepDsExecutionTracker(
    baseBreak,
    {
      powerWatts: 380,
      distanceRemainingKm: 30,
      distanceCompletedKm: 10,
      inBreakaway: true,
      activeDsOrder: mkOrder('breakaway-launch', 'attack', false),
    },
    5
  );
  assert.equal(fromBreak.lastOrderFamily, 'breakaway');
  const pivotedPassive = stepDsExecutionTracker(
    fromBreak,
    {
      powerWatts: 120,
      distanceRemainingKm: 29,
      distanceCompletedKm: 11,
      draftEfficiency: 0.0,
      inSameGroupAsProtectedLeader: false,
      activeDsOrder: mkOrder('own-result-draft', 'draft', true),
    },
    5
  );
  assert.equal(pivotedPassive.lastOrderFamily, 'own-result');
  assert.equal(pivotedPassive.orderGracePenaltyBlocked, true);
  assert.equal(pivotedPassive.lastMeterRatePerMin, 0.0);
});





