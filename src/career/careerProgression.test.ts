/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBulkUp,
  applyCareerXpPayout,
  applyStatUpgrade,
  BULK_UP_WEIGHT_STEP_KG,
  BULK_UP_XP_COST,
  calculateFocusBonusXp,
  calculateRaceReward,
  calculateTrainingReward,
  computeCareerRiderRating,
  EFFECTIVE_CDA_FLOOR,
  getEffectiveCda,
  getMaxWeightKg,
  getMinHealthyWeightKg,
  getStatUpgradeCost,
  getTrainingTargetStat,
  PERSONAL_CDA_FLOOR,
  toProRiderStatsPatch,
  TRAINING_FOCUS_SYNERGY_RATE,
  WORKOUT_COMPLETION_XP_BONUS_RATE,
  type CompetitionMultiplier,
  type DsGrade,
  type RiderProgressionStats,
  type StatKey,
  type TrainingSessionType,
} from './careerProgression.ts';
import { calculateCompoundScore } from '../game/roster.ts';

function makeMenNeoPro(overrides: Partial<RiderProgressionStats> = {}): RiderProgressionStats {
  return {
    division: 'men',
    criticalPower: 380,
    wPrimeJoules: 19000,
    maxSprintPower: 1090,
    weightKg: 68.0,
    startingWeightKg: 68.0,
    heightCm: 178,
    personalCda: 0.292,
    teamAeroBonus: 0.0,
    ...overrides,
  };
}

function makeWomenNeoPro(overrides: Partial<RiderProgressionStats> = {}): RiderProgressionStats {
  return {
    division: 'women',
    criticalPower: 310,
    wPrimeJoules: 14000,
    maxSprintPower: 840,
    weightKg: 58.0,
    startingWeightKg: 58.0,
    heightCm: 168,
    personalCda: 0.290,
    teamAeroBonus: 0.0,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Physics, Derived Rating & Guardrails
// ---------------------------------------------------------------------------

test('getEffectiveCda applies Tier 1/2/3 team bonuses and respects the 0.245 floor', () => {
  const base = makeMenNeoPro({ personalCda: 0.270, teamAeroBonus: 0.0 });
  assert.equal(getEffectiveCda(base), 0.27);
  assert.equal(getEffectiveCda({ ...base, teamAeroBonus: 0.004 }), 0.266);
  assert.equal(getEffectiveCda({ ...base, teamAeroBonus: 0.008 }), 0.262);

  // Near personal floor with Tier 1 bonus stays above 0.245
  assert.equal(
    getEffectiveCda({ ...base, personalCda: 0.258, teamAeroBonus: 0.008 }),
    0.25
  );

  // Extreme aero bonus or low personalCda still clamps cleanly at 0.245
  assert.equal(
    getEffectiveCda({ ...base, personalCda: 0.250, teamAeroBonus: 0.008 }),
    EFFECTIVE_CDA_FLOOR
  );
  assert.equal(
    getEffectiveCda({ ...base, personalCda: 0.240, teamAeroBonus: 0.0 }),
    EFFECTIVE_CDA_FLOOR
  );
});

test('getMinHealthyWeightKg enforces both the -4.0 kg cap and division BMI floor', () => {
  // Men: 178 cm -> BMI 19.5 floor = 19.5 * 1.78^2 = 61.7838 -> 61.8 kg
  // Starting at 68.0 kg: max drop = 64.0 kg > 61.8 kg -> -4.0 kg cap wins
  const heavyMan = makeMenNeoPro({ weightKg: 68.0, startingWeightKg: 68.0, heightCm: 178 });
  assert.equal(getMinHealthyWeightKg(heavyMan), 64.0);

  // Starting at 64.0 kg: max drop = 60.0 kg < 61.8 kg -> BMI 19.5 floor wins
  const leanMan = makeMenNeoPro({ weightKg: 64.0, startingWeightKg: 64.0, heightCm: 178 });
  assert.equal(getMinHealthyWeightKg(leanMan), 61.8);

  // Women: 168 cm -> BMI 18.5 floor = 18.5 * 1.68^2 = 52.2144 -> 52.2 kg
  // Starting at 58.0 kg: max drop = 54.0 kg > 52.2 kg -> -4.0 kg cap wins
  const regularWoman = makeWomenNeoPro({ weightKg: 58.0, startingWeightKg: 58.0, heightCm: 168 });
  assert.equal(getMinHealthyWeightKg(regularWoman), 54.0);

  // Starting at 54.0 kg: max drop = 50.0 kg < 52.2 kg -> BMI 18.5 floor wins
  const leanWoman = makeWomenNeoPro({ weightKg: 54.0, startingWeightKg: 54.0, heightCm: 168 });
  assert.equal(getMinHealthyWeightKg(leanWoman), 52.2);
});

test('applyBulkUp adds +0.2 kg for 100 XP, caps at startingWeightKg + 4.0, and stays immutable', () => {
  const initial = makeMenNeoPro({ weightKg: 68.0, startingWeightKg: 68.0 });
  assert.equal(getMaxWeightKg(initial), 72.0);

  // Insufficient XP rejected
  const rejectedLowXp = applyBulkUp(initial, BULK_UP_XP_COST - 1);
  assert.equal(rejectedLowXp.applied, false);
  assert.equal(rejectedLowXp.reason, 'insufficient_xp');
  assert.equal(rejectedLowXp.stats.weightKg, 68.0);
  assert.equal(rejectedLowXp.xpBank, 99);

  // Valid bulk up
  const ok = applyBulkUp(initial, 250);
  assert.equal(ok.applied, true);
  assert.equal(ok.stats.weightKg, Number((68.0 + BULK_UP_WEIGHT_STEP_KG).toFixed(1)));
  assert.equal(ok.xpBank, 150);
  assert.equal(ok.spentXp, BULK_UP_XP_COST);
  // Original object untouched
  assert.equal(initial.weightKg, 68.0);

  // Partial step right below ceiling clamps to +4.0 kg
  const nearCap = makeMenNeoPro({ weightKg: 71.9, startingWeightKg: 68.0 });
  const capped = applyBulkUp(nearCap, 200);
  assert.equal(capped.applied, true);
  assert.equal(capped.stats.weightKg, 72.0);
  assert.equal(capped.xpBank, 100);

  // At cap rejected
  const atCap = applyBulkUp(capped.stats, 500);
  assert.equal(atCap.applied, false);
  assert.equal(atCap.reason, 'maxed');
  assert.equal(atCap.cost, Infinity);
  assert.equal(atCap.stats.weightKg, 72.0);
  assert.equal(atCap.xpBank, 500);
});

test('criticalPower upgrade cost scales strictly with W/kg across different rider weights', () => {
  const targetWkg = 5.5;
  const rider60kg = makeMenNeoPro({
    weightKg: 60.0,
    startingWeightKg: 60.0,
    criticalPower: 60.0 * targetWkg, // 330 W
  });
  const rider80kg = makeMenNeoPro({
    weightKg: 80.0,
    startingWeightKg: 80.0,
    criticalPower: 80.0 * targetWkg, // 440 W
  });

  const cost60 = getStatUpgradeCost(rider60kg, 'criticalPower');
  const cost80 = getStatUpgradeCost(rider80kg, 'criticalPower');

  assert.equal(cost60.maxed, false);
  assert.equal(cost60.cost, cost80.cost);
  assert.equal(cost60.step, 1);

  // Same W/kg invariance check for women
  const woman52kg = makeWomenNeoPro({
    weightKg: 52.0,
    startingWeightKg: 52.0,
    criticalPower: 52.0 * 5.0, // 260 W
  });
  const woman66kg = makeWomenNeoPro({
    weightKg: 66.0,
    startingWeightKg: 66.0,
    criticalPower: 66.0 * 5.0, // 330 W
  });
  assert.equal(
    getStatUpgradeCost(woman52kg, 'criticalPower').cost,
    getStatUpgradeCost(woman66kg, 'criticalPower').cost
  );
});

test('applyStatUpgrade spends specificXpPool first, preserves immutability, and respects floors/ceilings', () => {
  const rider = makeMenNeoPro();
  const { cost } = getStatUpgradeCost(rider, 'criticalPower');

  // Specific XP covers part, flex xpBank covers remainder
  const specificStart = Math.floor(cost / 2);
  const flexStart = cost;
  const res = applyStatUpgrade(rider, flexStart, 'criticalPower', specificStart);
  assert.equal(res.applied, true);
  assert.equal(res.stats.criticalPower, rider.criticalPower + 1);
  assert.equal(res.spentSpecificXp, specificStart);
  assert.equal(res.spentFlexXp, cost - specificStart);
  assert.equal(res.specificXpPool, 0);
  assert.equal(res.xpBank, flexStart - (cost - specificStart));
  assert.equal(rider.criticalPower, 380); // immutable

  // Specific XP alone covers entire cost -> flex xpBank untouched
  const resSpecificOnly = applyStatUpgrade(rider, 500, 'criticalPower', cost + 40);
  assert.equal(resSpecificOnly.applied, true);
  assert.equal(resSpecificOnly.spentSpecificXp, cost);
  assert.equal(resSpecificOnly.spentFlexXp, 0);
  assert.equal(resSpecificOnly.specificXpPool, 40);
  assert.equal(resSpecificOnly.xpBank, 500);

  // Insufficient combined XP rejected
  const resInsufficient = applyStatUpgrade(rider, 50, 'criticalPower', 20);
  assert.equal(resInsufficient.applied, false);
  assert.equal(resInsufficient.reason, 'insufficient_xp');
  assert.equal(resInsufficient.xpBank, 50);
  assert.equal(resInsufficient.specificXpPool, 20);

  // Weight floor never breached even when within < 0.2 kg of BMI floor (61.8 kg for 178 cm man)
  const nearWeightFloor = makeMenNeoPro({ weightKg: 61.9, startingWeightKg: 64.0, heightCm: 178 });
  const weightDrop = applyStatUpgrade(nearWeightFloor, 5000, 'weightKg', 0);
  assert.equal(weightDrop.applied, true);
  assert.equal(weightDrop.stats.weightKg, 61.8);
  const weightAtFloor = applyStatUpgrade(weightDrop.stats, 5000, 'weightKg', 0);
  assert.equal(weightAtFloor.applied, false);
  assert.equal(weightAtFloor.reason, 'maxed');

  // Personal CdA floor (0.258) cleanly rounded and never breached
  const nearCdaFloor = makeMenNeoPro({ personalCda: 0.2585 });
  const cdaDrop = applyStatUpgrade(nearCdaFloor, 5000, 'personalCda', 0);
  assert.equal(cdaDrop.applied, true);
  assert.equal(cdaDrop.stats.personalCda, PERSONAL_CDA_FLOOR);
  const cdaAtFloor = applyStatUpgrade(cdaDrop.stats, 5000, 'personalCda', 0);
  assert.equal(cdaAtFloor.applied, false);
  assert.equal(cdaAtFloor.reason, 'maxed');
});

test('computeCareerRiderRating matches existing calculateCompoundScore formula and builds ProRiderDefinition patch', () => {
  const man = makeMenNeoPro({ personalCda: 0.280, teamAeroBonus: 0.004 });
  const manDerived = computeCareerRiderRating(man);
  const manExpected = calculateCompoundScore(
    man.criticalPower,
    man.wPrimeJoules,
    man.weightKg,
    'mens',
    0.276
  );
  assert.equal(manDerived.effectiveCda, 0.276);
  assert.equal(manDerived.fiveMinutePower, manExpected.fiveMinutePower);
  assert.equal(manDerived.compoundScore, manExpected.compoundScore);
  assert.equal(manDerived.rating, manExpected.rating);

  const woman = makeWomenNeoPro({ personalCda: 0.282, teamAeroBonus: 0.008 });
  const womanDerived = computeCareerRiderRating(woman);
  const womanExpected = calculateCompoundScore(
    woman.criticalPower,
    woman.wPrimeJoules,
    woman.weightKg,
    'womens',
    0.274
  );
  assert.equal(womanDerived.effectiveCda, 0.274);
  assert.equal(womanDerived.fiveMinutePower, womanExpected.fiveMinutePower);
  assert.equal(womanDerived.compoundScore, womanExpected.compoundScore);
  assert.equal(womanDerived.rating, womanExpected.rating);

  const patch = toProRiderStatsPatch(woman);
  assert.equal(patch.cda, womanDerived.effectiveCda);
  assert.equal(patch.rating, womanDerived.rating);
  assert.equal(patch.compoundScore, womanDerived.compoundScore);
  assert.equal(patch.fiveMinutePower, womanDerived.fiveMinutePower);
});

// ---------------------------------------------------------------------------
// 2. Gamified Z2, Training Rewards, Race Rewards & Diminishing Returns
// ---------------------------------------------------------------------------

test('getTrainingTargetStat maps all training session types to their primary stat', () => {
  assert.equal(getTrainingTargetStat('z2_group'), 'criticalPower');
  assert.equal(getTrainingTargetStat('intervals_threshold'), 'criticalPower');
  assert.equal(getTrainingTargetStat('recon'), 'criticalPower');
  assert.equal(getTrainingTargetStat('chaingang'), 'wPrimeJoules');
  assert.equal(getTrainingTargetStat('intervals_vo2'), 'wPrimeJoules');
  assert.equal(getTrainingTargetStat('intervals_sprint'), 'maxSprintPower');
});

test('disciplined 45-min z2_group yields ~185-235 XP, negative fatigueDelta, and positive dsTrustDelta', () => {
  const reward = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.92,
    pacelineGoalsHit: 2,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  // 140 * 1.0 * 1.4 + 2 * 18 = 232 XP; 40/60 split = 93 / 139
  assert.equal(reward.totalXp, 232);
  assert.equal(reward.specificXp, 93);
  assert.equal(reward.flexXp, 139);
  assert.equal(reward.specificXp + reward.flexXp, reward.totalXp);
  assert.ok(reward.fatigueDelta < -10, `expected strong recovery, got ${reward.fatigueDelta}`);
  assert.equal(reward.fatigueDelta, -15);
  assert.equal(reward.dsTrustDelta, 4); // leader (+2) + 2 paceline goals (+2)
});

test('surging/low-discipline z2_group slashes XP, drops dsTrustDelta to 0, and removes fatigue recovery', () => {
  const disciplined = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.92,
    pacelineGoalsHit: 2,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  const borderlineRecovery = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.65,
    pacelineGoalsHit: 0,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  const flatFatigue = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.60,
    pacelineGoalsHit: 0,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  const surging = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.45,
    pacelineGoalsHit: 0,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });

  assert.equal(surging.totalXp, 98);
  assert.ok(surging.totalXp < disciplined.totalXp * 0.5);
  assert.equal(surging.dsTrustDelta, 0);
  assert.equal(borderlineRecovery.fatigueDelta, -10);
  assert.equal(flatFatigue.fatigueDelta, 0);
  assert.equal(surging.fatigueDelta, 3);
  assert.ok(
    surging.fatigueDelta > disciplined.fatigueDelta,
    'low-discipline Z2 must not recover fatigue'
  );
});

test('block diminishing returns apply on sessions 3-4 (0.5x XP, -5 recovery cap, 0 trust) and 5+ (0.2x XP)', () => {
  const baseMetrics = {
    type: 'z2_group' as const,
    activeMinutes: 45,
    inZoneRatio: 0.92,
    pacelineGoalsHit: 2,
    rodeWithTeamLeader: true,
  };

  const session1 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 0 });
  const session2 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 1 });
  const session3 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 2 });
  const session4 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 3 });
  const session5 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 4 });
  const session6 = calculateTrainingReward({ ...baseMetrics, sessionsAlreadyInBlock: 5 });

  assert.equal(session1.totalXp, 232);
  assert.equal(session2.totalXp, 232);

  // Sessions 3-4 -> 0.5x XP, fatigue recovery capped at -5, 0 DS Trust
  assert.equal(session3.totalXp, Math.round(232 * 0.5));
  assert.equal(session4.totalXp, Math.round(232 * 0.5));
  assert.equal(session3.fatigueDelta, -5);
  assert.equal(session4.fatigueDelta, -5);
  assert.equal(session3.dsTrustDelta, 0);
  assert.equal(session4.dsTrustDelta, 0);

  // Sessions 5+ -> 0.2x XP, fatigue recovery capped at -5, 0 DS Trust
  assert.equal(session5.totalXp, Math.round(232 * 0.2));
  assert.equal(session6.totalXp, Math.round(232 * 0.2));
  assert.equal(session5.fatigueDelta, -5);
  assert.equal(session6.fatigueDelta, -5);
  assert.equal(session5.dsTrustDelta, 0);
  assert.equal(session6.dsTrustDelta, 0);

  // Non-Z2 session fatigue checks
  const chaingang = calculateTrainingReward({
    ...baseMetrics,
    type: 'chaingang',
    sessionsAlreadyInBlock: 0,
  });
  const intervals = calculateTrainingReward({
    ...baseMetrics,
    type: 'intervals_threshold',
    sessionsAlreadyInBlock: 0,
  });
  const easyRecon = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    inZoneRatio: 0.85,
    sessionsAlreadyInBlock: 0,
  });
  const hardRecon = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    inZoneRatio: 0.65,
    sessionsAlreadyInBlock: 0,
  });

  assert.equal(chaingang.fatigueDelta, 6);
  assert.equal(intervals.fatigueDelta, 8);
  assert.equal(easyRecon.fatigueDelta, 0);
  assert.equal(hardRecon.fatigueDelta, 0);

  // Recon XP scales past the standard 81m (1.8x) cap up to 180m (4.0x) with zero fatigue
  const recon81 = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    activeMinutes: 81,
    sessionsAlreadyInBlock: 0,
  });
  const recon90 = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    activeMinutes: 90,
    sessionsAlreadyInBlock: 0,
  });
  const recon180 = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    activeMinutes: 180,
    sessionsAlreadyInBlock: 0,
  });
  const recon240 = calculateTrainingReward({
    ...baseMetrics,
    type: 'recon',
    activeMinutes: 240,
    sessionsAlreadyInBlock: 0,
  });
  assert.ok(recon90.totalXp > recon81.totalXp, 'Expected 90m Recon XP > 81m Recon XP');
  assert.ok(recon180.totalXp > recon90.totalXp, 'Expected 180m Recon XP > 90m Recon XP');
  assert.equal(recon240.totalXp, recon180.totalXp, 'Expected Recon XP duration factor capped at 180m (4.0x)');
  assert.equal(recon180.fatigueDelta, 0);
});

test('calculateRaceReward scales with DS grade, competition multiplier, clamped resultBonus, and 40/60 split', () => {
  const tier3GradeB = calculateRaceReward({
    dsGrade: 'B',
    competitionMultiplier: 1,
    resultBonus: 20,
    primaryEffortStat: 'criticalPower',
  });
  assert.equal(tier3GradeB.totalXp, 150);
  assert.equal(tier3GradeB.specificXp, 60);
  assert.equal(tier3GradeB.flexXp, 90);
  assert.equal(tier3GradeB.targetStat, 'criticalPower');

  // Grand Tour / Monument (4x -> 1.55 fieldMult) S-grade with over-cap bonus clamps resultBonus to 120
  const worldTourGradeS = calculateRaceReward({
    dsGrade: 'S',
    competitionMultiplier: 4,
    resultBonus: 250,
    primaryEffortStat: 'wPrimeJoules',
  });
  // Math.round((130 * 1.45 + 120) * 1.55) = Math.round(308.5 * 1.55) = Math.round(478.175) = 478
  assert.equal(worldTourGradeS.totalXp, 478);
  assert.equal(worldTourGradeS.specificXp, 191);
  assert.equal(worldTourGradeS.flexXp, 287);
  assert.equal(worldTourGradeS.targetStat, 'wPrimeJoules');

  // Negative resultBonus clamps to 0
  const poorDay = calculateRaceReward({
    dsGrade: 'D',
    competitionMultiplier: 1.5,
    resultBonus: -50,
    primaryEffortStat: 'maxSprintPower',
  });
  // Math.round((130 * 0.6 + 0) * 1.15) = Math.round(78 * 1.15) = 90
  assert.equal(poorDay.totalXp, 90);
  assert.equal(poorDay.specificXp + poorDay.flexXp, poorDay.totalXp);
});

// ---------------------------------------------------------------------------
// 3. 3-Season Progression Simulation (Tuning Check)
// ---------------------------------------------------------------------------

interface SeasonSnapshot {
  season: number;
  teamTier: 3 | 2 | 1;
  xpEarnedInSeason: number;
  upgradesBought: Record<StatKey, number>;
  stats: RiderProgressionStats;
  rating: number;
  fiveMinutePower: number;
  compoundScore: number;
  effectiveCda: number;
  wkg: number;
}

interface SeasonProfile {
  season: number;
  teamTier: 3 | 2 | 1;
  teamAeroBonus: number;
  raceGrades: DsGrade[];
  raceMultipliers: CompetitionMultiplier[];
  raceResultBonuses: number[];
  raceEffortStats: StatKey[];
}

const THREE_SEASON_PROFILES: SeasonProfile[] = [
  {
    // Season 1: Tier 3 Continental neo-pro progressing into ProSeries wildcards
    season: 1,
    teamTier: 3,
    teamAeroBonus: 0.0,
    raceGrades: ['B', 'B', 'B', 'C', 'B', 'A', 'B', 'B', 'A', 'B', 'B', 'A', 'A', 'B', 'B', 'A', 'B', 'A'],
    raceMultipliers: [1, 1, 1.5, 1, 1.5, 1.5, 1, 1.5, 1.5, 1, 1.5, 1.5, 1.5, 1, 1.5, 1.5, 1.5, 2],
    raceResultBonuses: [15, 20, 25, 10, 25, 45, 20, 30, 50, 15, 25, 45, 55, 25, 35, 55, 30, 60],
    raceEffortStats: [
      'criticalPower', 'wPrimeJoules', 'criticalPower', 'maxSprintPower', 'criticalPower', 'wPrimeJoules',
      'criticalPower', 'criticalPower', 'wPrimeJoules', 'maxSprintPower', 'criticalPower', 'wPrimeJoules',
      'criticalPower', 'criticalPower', 'wPrimeJoules', 'criticalPower', 'maxSprintPower', 'criticalPower',
    ],
  },
  {
    // Season 2: Tier 2 ProTeam step-up (better aero equipment + stronger race calendar)
    season: 2,
    teamTier: 2,
    teamAeroBonus: 0.004,
    raceGrades: ['B', 'B', 'A', 'B', 'A', 'B', 'A', 'B', 'A', 'S', 'B', 'A', 'B', 'A', 'A', 'B', 'A', 'S'],
    raceMultipliers: [1.5, 1.5, 2, 1.5, 2, 1.5, 2, 1.5, 2, 2, 1.5, 2, 1.5, 2, 2, 1.5, 2, 2],
    raceResultBonuses: [25, 30, 50, 30, 60, 35, 65, 35, 55, 85, 35, 65, 40, 60, 70, 40, 65, 90],
    raceEffortStats: [
      'criticalPower', 'wPrimeJoules', 'criticalPower', 'criticalPower', 'wPrimeJoules', 'maxSprintPower',
      'criticalPower', 'wPrimeJoules', 'criticalPower', 'criticalPower', 'wPrimeJoules', 'criticalPower',
      'maxSprintPower', 'criticalPower', 'wPrimeJoules', 'criticalPower', 'criticalPower', 'wPrimeJoules',
    ],
  },
  {
    // Season 3: Tier 1 WorldTour step-up (flagship calendar + top aero package)
    season: 3,
    teamTier: 1,
    teamAeroBonus: 0.008,
    raceGrades: ['B', 'A', 'A', 'B', 'A', 'S', 'A', 'B', 'A', 'S', 'A', 'A', 'B', 'A', 'S', 'A', 'A', 'S'],
    raceMultipliers: [2, 2, 2, 2, 4, 4, 2, 2, 4, 4, 2, 2, 2, 4, 4, 2, 4, 4],
    raceResultBonuses: [35, 55, 65, 40, 75, 100, 60, 40, 80, 105, 55, 70, 45, 80, 110, 65, 85, 115],
    raceEffortStats: [
      'criticalPower', 'wPrimeJoules', 'criticalPower', 'maxSprintPower', 'criticalPower', 'wPrimeJoules',
      'criticalPower', 'criticalPower', 'wPrimeJoules', 'criticalPower', 'maxSprintPower', 'criticalPower',
      'wPrimeJoules', 'criticalPower', 'criticalPower', 'wPrimeJoules', 'criticalPower', 'criticalPower',
    ],
  },
];

function computeUnroundedRating(stats: RiderProgressionStats): number {
  const effectiveCda = getEffectiveCda(stats);
  const fiveMinutePower = stats.criticalPower + stats.wPrimeJoules / 300;
  const compoundScore = (fiveMinutePower * fiveMinutePower) / stats.weightKg;
  const divisor = stats.division === 'women' ? 32 : 42;
  return compoundScore / divisor + (0.285 - effectiveCda) * 100;
}

function spendAvailableXpSmartly(
  stats: RiderProgressionStats,
  flexXp: number,
  specificPools: Record<StatKey, number>,
  seasonUpgrades: Record<StatKey, number>
): { stats: RiderProgressionStats; flexXp: number } {
  // Simulate a realistic career player investing in the best unrounded rating gain per XP,
  // while spending sprint-specific XP on sprint power when sprint XP covers most of the cost.
  const candidateStats: StatKey[] = [
    'criticalPower',
    'wPrimeJoules',
    'personalCda',
    'weightKg',
    'maxSprintPower',
  ];

  let current = stats;
  let bank = flexXp;

  while (true) {
    const baseRating = computeUnroundedRating(current);
    let bestStat: StatKey | null = null;
    let bestScore = -1;

    for (const stat of candidateStats) {
      const { cost, maxed } = getStatUpgradeCost(current, stat);
      if (maxed) continue;
      const spec = specificPools[stat];
      if (spec + bank < cost) continue;

      const trial = applyStatUpgrade(current, bank, stat, spec);
      if (!trial.applied) continue;

      const ratingDelta = computeUnroundedRating(trial.stats) - baseRating;
      const effectiveGain =
        stat === 'maxSprintPower'
          ? spec >= cost * 0.5
            ? 0.25
            : 0.02
          : ratingDelta;

      const score = effectiveGain / Math.max(1, cost);
      if (score > bestScore) {
        bestScore = score;
        bestStat = stat;
      }
    }

    if (!bestStat) break;

    const purchased = applyStatUpgrade(current, bank, bestStat, specificPools[bestStat]);
    if (!purchased.applied) break;

    current = purchased.stats;
    bank = purchased.xpBank;
    specificPools[bestStat] = purchased.specificXpPool;
    seasonUpgrades[bestStat] += 1;

    // Guardrail invariants verified after every single purchase
    assert.ok(
      current.weightKg >= getMinHealthyWeightKg(current),
      `weightKg (${current.weightKg}) breached floor (${getMinHealthyWeightKg(current)})`
    );
    assert.ok(
      current.personalCda >= PERSONAL_CDA_FLOOR,
      `personalCda (${current.personalCda}) breached floor (${PERSONAL_CDA_FLOOR})`
    );
    assert.ok(
      getEffectiveCda(current) >= EFFECTIVE_CDA_FLOOR,
      `effectiveCda (${getEffectiveCda(current)}) breached floor (${EFFECTIVE_CDA_FLOOR})`
    );
  }

  return { stats: current, flexXp: bank };
}

function simulateThreeSeasons(initialStats: RiderProgressionStats): {
  initial: { stats: RiderProgressionStats; rating: number; wkg: number };
  snapshots: SeasonSnapshot[];
} {
  const initialRating = computeCareerRiderRating(initialStats).rating;
  const trainingRotation: TrainingSessionType[] = [
    'z2_group',
    'chaingang',
    'intervals_threshold',
  ];

  let stats: RiderProgressionStats = { ...initialStats };
  let flexXp = 0;
  const specificPools: Record<StatKey, number> = {
    criticalPower: 0,
    wPrimeJoules: 0,
    maxSprintPower: 0,
    personalCda: 0,
    weightKg: 0,
  };

  const snapshots: SeasonSnapshot[] = [];

  for (const profile of THREE_SEASON_PROFILES) {
    // Apply team aero bonus for the season's contract tier
    stats = { ...stats, teamAeroBonus: profile.teamAeroBonus };

    let xpEarnedInSeason = 0;
    const upgradesBought: Record<StatKey, number> = {
      criticalPower: 0,
      wPrimeJoules: 0,
      maxSprintPower: 0,
      personalCda: 0,
      weightKg: 0,
    };

    // 18 race days + 18 training rides per season (paired across 18 race/training cycles)
    const activeFocus: StatKey = 'criticalPower';
    for (let i = 0; i < 18; i++) {
      // Training ride: balanced 6x z2_group, 6x chaingang, 6x intervals_threshold (60-min sessions)
      const sessionType = trainingRotation[i % trainingRotation.length];
      const trainingReward = calculateTrainingReward({
        type: sessionType,
        activeMinutes: 60,
        inZoneRatio: sessionType === 'z2_group' ? 0.9 : 0.88,
        pacelineGoalsHit: sessionType === 'intervals_threshold' ? 1 : 2,
        sessionsAlreadyInBlock: i % 2, // 1st or 2nd session in block (realistic schedule)
        rodeWithTeamLeader: sessionType !== 'intervals_threshold',
        completedPrescribedWorkout: true,
        trainingFocus: activeFocus,
      });
      const trainingTarget = getTrainingTargetStat(sessionType);
      const tPayout = applyCareerXpPayout({
        stats,
        xpBank: flexXp,
        specificXpPools: specificPools,
        flexXp: trainingReward.flexXp,
        specificXp: trainingReward.specificXp,
        targetStat: trainingTarget,
        focusStat: trainingReward.focusStat,
        focusBonusXp: trainingReward.focusBonusXp,
      });
      xpEarnedInSeason += trainingReward.grandTotalXp;
      flexXp = tPayout.xpBank;
      Object.assign(specificPools, tPayout.specificXpPools);

      // Race day
      const raceReward = calculateRaceReward({
        dsGrade: profile.raceGrades[i],
        competitionMultiplier: profile.raceMultipliers[i],
        resultBonus: profile.raceResultBonuses[i],
        primaryEffortStat: profile.raceEffortStats[i],
        trainingFocus: activeFocus,
      });
      const rPayout = applyCareerXpPayout({
        stats,
        xpBank: flexXp,
        specificXpPools: specificPools,
        flexXp: raceReward.flexXp,
        specificXp: raceReward.specificXp,
        targetStat: raceReward.targetStat,
        focusStat: raceReward.focusStat,
        focusBonusXp: raceReward.focusBonusXp,
      });
      xpEarnedInSeason += raceReward.grandTotalXp;
      flexXp = rPayout.xpBank;
      Object.assign(specificPools, rPayout.specificXpPools);

      // Spend accumulated XP periodically between events
      const spent = spendAvailableXpSmartly(stats, flexXp, specificPools, upgradesBought);
      stats = spent.stats;
      flexXp = spent.flexXp;
    }

    const derived = computeCareerRiderRating(stats);
    snapshots.push({
      season: profile.season,
      teamTier: profile.teamTier,
      xpEarnedInSeason,
      upgradesBought,
      stats: { ...stats },
      rating: derived.rating,
      fiveMinutePower: derived.fiveMinutePower,
      compoundScore: derived.compoundScore,
      effectiveCda: derived.effectiveCda,
      wkg: Number((stats.criticalPower / stats.weightKg).toFixed(2)),
    });
  }

  return {
    initial: {
      stats: initialStats,
      rating: initialRating,
      wkg: Number((initialStats.criticalPower / initialStats.weightKg).toFixed(2)),
    },
    snapshots,
  };
}

test('3-season career simulation: Men ~68-rated Neo-Pro (68 kg, 178 cm) follows realistic tuning curve', () => {
  const { initial, snapshots } = simulateThreeSeasons(makeMenNeoPro());
  const [s1, s2, s3] = snapshots;

  console.log('\n[Men Neo-Pro 3-Season Simulation — Focus Synergy + Completion Bonus]');
  console.log(
    `Start: Rating ${initial.rating.toFixed(1)} | CP ${initial.stats.criticalPower}W (${initial.wkg} W/kg) | W' ${initial.stats.wPrimeJoules}J | Sprint ${initial.stats.maxSprintPower}W | Wt ${initial.stats.weightKg}kg | CdA ${initial.stats.personalCda} (eff ${getEffectiveCda(initial.stats)})`
  );
  for (const snap of snapshots) {
    console.log(
      `S${snap.season} (T${snap.teamTier}, +${snap.xpEarnedInSeason} XP): Rating ${snap.rating.toFixed(1)} | CP ${snap.stats.criticalPower}W (${snap.wkg} W/kg) | W' ${snap.stats.wPrimeJoules}J | Sprint ${snap.stats.maxSprintPower}W | Wt ${snap.stats.weightKg}kg | CdA ${snap.stats.personalCda} (eff ${snap.effectiveCda})`
    );
  }

  // Starting around ~68
  assert.ok(initial.rating >= 67.0 && initial.rating <= 69.0, `unexpected start rating ${initial.rating}`);

  // Season 1: healthy mid-to-high 70s band
  assert.ok(s1.rating >= 74.0 && s1.rating <= 79.5, `expected S1 rating in 74-79.5, got ${s1.rating}`);

  // Season 2: smooth progression into high 70s / mid 80s
  assert.ok(s2.rating > s1.rating, `expected S2 (${s2.rating}) > S1 (${s1.rating})`);
  assert.ok(s2.rating >= 78.0 && s2.rating <= 86.0, `expected S2 rating in 78-86, got ${s2.rating}`);

  // Season 3: continued progression, stays under 90 (no runaway scaling)
  assert.ok(s3.rating > s2.rating, `expected S3 (${s3.rating}) > S2 (${s2.rating})`);
  assert.ok(s3.rating < 90.0, `expected S3 rating < 90, got ${s3.rating}`);

  // Floors respected at end of Season 3
  assert.ok(s3.stats.weightKg >= getMinHealthyWeightKg(s3.stats));
  assert.ok(s3.stats.personalCda >= PERSONAL_CDA_FLOOR);
  assert.ok(s3.effectiveCda >= EFFECTIVE_CDA_FLOOR);
});

test('3-season career simulation: Women ~68-rated Neo-Pro (58 kg, 168 cm) follows realistic tuning curve', () => {
  const { initial, snapshots } = simulateThreeSeasons(makeWomenNeoPro());
  const [s1, s2, s3] = snapshots;

  console.log('\n[Women Neo-Pro 3-Season Simulation — Focus Synergy + Completion Bonus]');
  console.log(
    `Start: Rating ${initial.rating.toFixed(1)} | CP ${initial.stats.criticalPower}W (${initial.wkg} W/kg) | W' ${initial.stats.wPrimeJoules}J | Sprint ${initial.stats.maxSprintPower}W | Wt ${initial.stats.weightKg}kg | CdA ${initial.stats.personalCda} (eff ${getEffectiveCda(initial.stats)})`
  );
  for (const snap of snapshots) {
    console.log(
      `S${snap.season} (T${snap.teamTier}, +${snap.xpEarnedInSeason} XP): Rating ${snap.rating.toFixed(1)} | CP ${snap.stats.criticalPower}W (${snap.wkg} W/kg) | W' ${snap.stats.wPrimeJoules}J | Sprint ${snap.stats.maxSprintPower}W | Wt ${snap.stats.weightKg}kg | CdA ${snap.stats.personalCda} (eff ${snap.effectiveCda})`
    );
  }

  // Starting around ~68
  assert.ok(initial.rating >= 67.0 && initial.rating <= 69.0, `unexpected start rating ${initial.rating}`);

  // Season 1: healthy mid-to-high 70s band
  assert.ok(s1.rating >= 74.0 && s1.rating <= 79.5, `expected S1 rating in 74-79.5, got ${s1.rating}`);

  // Season 2: smooth progression into high 70s / mid 80s
  assert.ok(s2.rating > s1.rating, `expected S2 (${s2.rating}) > S1 (${s1.rating})`);
  assert.ok(s2.rating >= 78.0 && s2.rating <= 86.0, `expected S2 rating in 78-86, got ${s2.rating}`);

  // Season 3: continued progression, stays under 90 (no runaway scaling)
  assert.ok(s3.rating > s2.rating, `expected S3 (${s3.rating}) > S2 (${s2.rating})`);
  assert.ok(s3.rating < 90.0, `expected S3 rating < 90, got ${s3.rating}`);

  // Floors respected at end of Season 3
  assert.ok(s3.stats.weightKg >= getMinHealthyWeightKg(s3.stats));
  assert.ok(s3.stats.personalCda >= PERSONAL_CDA_FLOOR);
  assert.ok(s3.effectiveCda >= EFFECTIVE_CDA_FLOOR);
});

test('calculateTrainingReward enforces MIN_BANKABLE_TRAINING_MINUTES (4.9m ineligible, 5.0m eligible)', () => {
  const shortRide = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 4.9,
    inZoneRatio: 0.95,
    pacelineGoalsHit: 2,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
    trainingFocus: 'criticalPower',
    completedPrescribedWorkout: true,
  });
  assert.equal(shortRide.eligibleForRewards, false);
  assert.equal(shortRide.totalXp, 0);
  assert.equal(shortRide.specificXp, 0);
  assert.equal(shortRide.flexXp, 0);
  assert.equal(shortRide.completionBonusXp, 0);
  assert.equal(shortRide.completedPrescribedWorkout, false);
  assert.equal(shortRide.focusBonusXp, 0);
  assert.equal(shortRide.grandTotalXp, 0);
  assert.equal(shortRide.fatigueDelta, 0);
  assert.equal(shortRide.dsTrustDelta, 0);

  const validRide = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 5.0,
    inZoneRatio: 0.95,
    pacelineGoalsHit: 0,
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: true,
  });
  assert.equal(validRide.eligibleForRewards, true);
  assert.ok(validRide.totalXp > 0);
  assert.equal(validRide.specificXp + validRide.flexXp, validRide.totalXp);
});

test('smooth 5:00+ duration scaling and +12% workout completion bonus scale proportionally across durations', () => {
  const durations = [5, 15, 30, 45, 60];
  const partials = durations.map((m) =>
    calculateTrainingReward({
      type: 'z2_group',
      activeMinutes: m,
      inZoneRatio: 0.92,
      pacelineGoalsHit: m >= 15 ? 2 : 0,
      sessionsAlreadyInBlock: 0,
      rodeWithTeamLeader: true,
      completedPrescribedWorkout: false,
      trainingFocus: 'criticalPower',
    })
  );
  const completeds = durations.map((m) =>
    calculateTrainingReward({
      type: 'z2_group',
      activeMinutes: m,
      inZoneRatio: 0.92,
      pacelineGoalsHit: m >= 15 ? 2 : 0,
      sessionsAlreadyInBlock: 0,
      rodeWithTeamLeader: true,
      completedPrescribedWorkout: true,
      trainingFocus: 'criticalPower',
    })
  );

  console.log('\n[Disciplined Z2 Duration Scaling Table (partial vs completed, +15% Focus)]');
  console.log('Duration | Partial XP (+Focus) | Completed XP (+12%, +Focus) | Fatigue | Trust (Part/Done)');
  for (let i = 0; i < durations.length; i++) {
    const p = partials[i];
    const c = completeds[i];
    console.log(
      `${String(durations[i]).padStart(2, ' ')}:00    | ${String(p.totalXp).padStart(3, ' ')} (+${String(p.focusBonusXp).padStart(2, ' ')} = ${String(p.grandTotalXp).padStart(3, ' ')})      | ${String(c.totalXp).padStart(3, ' ')} (+${String(c.completionBonusXp).padStart(2, ' ')}, +${String(c.focusBonusXp).padStart(2, ' ')} = ${String(c.grandTotalXp).padStart(3, ' ')})       | ${String(p.fatigueDelta).padStart(4, ' ')}    | +${p.dsTrustDelta} / +${c.dsTrustDelta}`
    );
  }

  for (let i = 1; i < durations.length; i++) {
    assert.ok(
      partials[i].totalXp > partials[i - 1].totalXp,
      `expected ${durations[i]}m XP (${partials[i].totalXp}) > ${durations[i - 1]}m XP (${partials[i - 1].totalXp})`
    );
    assert.ok(
      partials[i].fatigueDelta < partials[i - 1].fatigueDelta,
      `expected ${durations[i]}m recovery (${partials[i].fatigueDelta}) stronger than ${durations[i - 1]}m (${partials[i - 1].fatigueDelta})`
    );
  }

  for (let i = 0; i < durations.length; i++) {
    assert.equal(completeds[i].completionBonusXp, Math.round(partials[i].totalXp * WORKOUT_COMPLETION_XP_BONUS_RATE));
    assert.equal(completeds[i].dsTrustDelta, partials[i].dsTrustDelta + 1);
  }

  // Block diminishing returns cap Trust bonus on session #3+
  const block3Done = calculateTrainingReward({
    type: 'z2_group',
    activeMinutes: 45,
    inZoneRatio: 0.92,
    pacelineGoalsHit: 2,
    sessionsAlreadyInBlock: 2,
    rodeWithTeamLeader: true,
    completedPrescribedWorkout: true,
  });
  assert.equal(block3Done.dsTrustDelta, 0);
  assert.ok(block3Done.completionBonusXp > 0);
});

test('Focus Synergy bonus and applyCareerXpPayout handle multi-stat splits and maxed-stat spillover', () => {
  assert.equal(calculateFocusBonusXp(200, false), 0);
  assert.equal(calculateFocusBonusXp(0, true), 0);
  assert.equal(calculateFocusBonusXp(200, true), Math.round(200 * TRAINING_FOCUS_SYNERGY_RATE));

  const rider = makeMenNeoPro();
  const basePools: Record<StatKey, number> = {
    criticalPower: 10,
    wPrimeJoules: 20,
    maxSprintPower: 30,
    personalCda: 0,
    weightKg: 0,
  };

  // Multi-stat split + non-maxed focus stat
  const splitRes = applyCareerXpPayout({
    stats: rider,
    xpBank: 100,
    specificXpPools: basePools,
    flexXp: 120,
    specificXp: 83,
    targetStat: 'criticalPower',
    specificStatSplit: { criticalPower: 0.55, wPrimeJoules: 0.30, maxSprintPower: 0.15 },
    focusStat: 'weightKg',
    focusBonusXp: 30,
  });
  const sumCredited = Object.values(splitRes.creditedSpecificByStat).reduce((a, b) => a + (b ?? 0), 0);
  assert.equal(sumCredited, 83, 'integer rounding remainder must preserve exact specificXp total');
  assert.equal(splitRes.focusSpilledToFlex, false);
  assert.equal(splitRes.xpBank, 220);
  assert.equal(splitRes.specificXpPools.weightKg, 30);

  // Maxed focus stat (personalCda at 0.258 floor) spills focusBonusXp cleanly into xpBank
  const maxedCdaRider = makeMenNeoPro({ personalCda: PERSONAL_CDA_FLOOR });
  const spillRes = applyCareerXpPayout({
    stats: maxedCdaRider,
    xpBank: 100,
    specificXpPools: basePools,
    flexXp: 120,
    specificXp: 80,
    targetStat: 'criticalPower',
    focusStat: 'personalCda',
    focusBonusXp: 35,
  });
  assert.equal(spillRes.focusSpilledToFlex, true);
  assert.equal(spillRes.xpBank, 100 + 120 + 35);
  assert.equal(spillRes.specificXpPools.personalCda, 0);
});

