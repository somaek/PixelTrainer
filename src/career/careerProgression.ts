/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { calculateCompoundScore } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { TourDivision } from '../game/types.ts';

export type Division = 'men' | 'women';
export type StatKey =
  | 'criticalPower'
  | 'wPrimeJoules'
  | 'maxSprintPower'
  | 'personalCda'
  | 'weightKg';
export type TrainingSessionType =
  | 'z2_group'
  | 'chaingang'
  | 'intervals_threshold'
  | 'intervals_vo2'
  | 'intervals_sprint'
  | 'recon'
  | 'team_shootout';
export type DsGrade = 'S' | 'A' | 'B' | 'C' | 'D';
export type CompetitionMultiplier = 1 | 1.5 | 2 | 4;

export const EFFECTIVE_CDA_FLOOR = 0.245;
export const PERSONAL_CDA_FLOOR = 0.258;
export const MAX_WEIGHT_DELTA_KG = 4.0;
export const BULK_UP_XP_COST = 100;
export const BULK_UP_WEIGHT_STEP_KG = 0.2;
export const MIN_BANKABLE_TRAINING_MINUTES = 5;
export const WORKOUT_COMPLETION_XP_BONUS_RATE = 0.12;
export const TRAINING_FOCUS_SYNERGY_RATE = 0.15;

export interface RiderProgressionStats {
  division: Division;
  criticalPower: number;
  wPrimeJoules: number;
  maxSprintPower: number;
  weightKg: number;
  startingWeightKg: number;
  heightCm: number;
  personalCda: number;       // 0.258 - 0.300
  teamAeroBonus: number;     // 0.000 (T3), 0.004 (T2), 0.008 (T1)
}

export interface TrainingRideMetrics {
  type: TrainingSessionType;
  activeMinutes: number;
  inZoneRatio: number;       // 0..1 (penalizes surging above Z2 ceiling in z2_group)
  pacelineGoalsHit: number;  // 0..3 micro-objectives completed
  sessionsAlreadyInBlock: number;
  rodeWithTeamLeader: boolean;
  completedPrescribedWorkout?: boolean;
  trainingFocus?: StatKey;
}

export interface StatUpgradeCost {
  cost: number;
  step: number;
  maxed: boolean;
}

export interface TrainingRewardResult {
  eligibleForRewards: boolean;
  totalXp: number;
  specificXp: number;
  flexXp: number;
  completionBonusXp: number;
  completedPrescribedWorkout: boolean;
  focusBonusXp: number;
  focusStat: StatKey | null;
  grandTotalXp: number;
  fatigueDelta: number;
  dsTrustDelta: number;
}

export interface RaceRewardInput {
  dsGrade: DsGrade;
  competitionMultiplier: CompetitionMultiplier;
  resultBonus: number;
  primaryEffortStat: StatKey;
  trainingFocus?: StatKey;
}

export interface RaceRewardResult {
  totalXp: number;
  specificXp: number;
  flexXp: number;
  focusBonusXp: number;
  focusStat: StatKey | null;
  grandTotalXp: number;
  targetStat: StatKey;
}

export interface CareerXpPayoutInput {
  stats: RiderProgressionStats;
  xpBank: number;
  specificXpPools: Record<StatKey, number>;
  flexXp: number;
  specificXp: number;
  targetStat: StatKey;
  specificStatSplit?: Partial<Record<StatKey, number>>;
  focusStat?: StatKey | null;
  focusBonusXp?: number;
}

export interface CareerXpPayoutResult {
  xpBank: number;
  specificXpPools: Record<StatKey, number>;
  creditedSpecificByStat: Partial<Record<StatKey, number>>;
  creditedFocusXp: number;
  focusSpilledToFlex: boolean;
}

export type UpgradeRejectionReason = 'maxed' | 'insufficient_xp';

export interface StatUpgradeResult {
  applied: boolean;
  reason?: UpgradeRejectionReason;
  stats: RiderProgressionStats;
  xpBank: number;
  specificXpPool: number;
  cost: number;
  spentSpecificXp: number;
  spentFlexXp: number;
}

export interface BulkUpResult {
  applied: boolean;
  reason?: UpgradeRejectionReason;
  stats: RiderProgressionStats;
  xpBank: number;
  cost: number;
  spentXp: number;
}

export interface CareerRiderRating {
  fiveMinutePower: number;
  compoundScore: number;
  effectiveCda: number;
  rating: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const DS_GRADE_MULTIPLIER: Record<DsGrade, number> = {
  D: 0.6,
  C: 0.85,
  B: 1.0,
  A: 1.25,
  S: 1.45,
};

const COMPETITION_FIELD_MULTIPLIER: Record<CompetitionMultiplier, number> = {
  1: 1.0,
  1.5: 1.15,
  2: 1.3,
  4: 1.55,
};

export function toTourDivision(division: Division): TourDivision {
  return division === 'women' ? 'womens' : 'mens';
}

export function getEffectiveCda(stats: RiderProgressionStats): number {
  return Number(Math.max(EFFECTIVE_CDA_FLOOR, stats.personalCda - stats.teamAeroBonus).toFixed(4));
}

export function getMinHealthyWeightKg(stats: RiderProgressionStats): number {
  const heightM = stats.heightCm / 100;
  const floorBmi = stats.division === 'women' ? 18.5 : 19.5;
  return Number(Math.max(stats.startingWeightKg - MAX_WEIGHT_DELTA_KG, floorBmi * heightM * heightM).toFixed(1));
}

export function getMaxWeightKg(stats: RiderProgressionStats): number {
  return Number((stats.startingWeightKg + MAX_WEIGHT_DELTA_KG).toFixed(1));
}

export function getStatUpgradeCost(
  stats: RiderProgressionStats,
  stat: StatKey
): StatUpgradeCost {
  const isWomen = stats.division === 'women';

  switch (stat) {
    case 'criticalPower': {
      const wkg = stats.criticalPower / stats.weightKg;
      const base = isWomen ? 4.1 : 4.8;
      const ceiling = isWomen ? 5.9 : 6.6;
      if (wkg >= ceiling) return { cost: Infinity, step: 1, maxed: true };
      const u = clamp((wkg - base) / (ceiling - base), 0, 0.99);
      return { cost: Math.round(120 * Math.pow(1 + 2.2 * u, 2.3)), step: 1, maxed: false };
    }
    case 'wPrimeJoules': {
      const jkg = stats.wPrimeJoules / stats.weightKg;
      const base = isWomen ? 220 : 260;
      const ceiling = isWomen ? 380 : 450;
      if (jkg >= ceiling) return { cost: Infinity, step: 250, maxed: true };
      const u = clamp((jkg - base) / (ceiling - base), 0, 0.99);
      return { cost: Math.round(110 * Math.pow(1 + 2.1 * u, 2.2)), step: 250, maxed: false };
    }
    case 'maxSprintPower': {
      const spkg = stats.maxSprintPower / stats.weightKg;
      const base = isWomen ? 11.0 : 13.0;
      const ceiling = isWomen ? 19.0 : 22.0;
      if (spkg >= ceiling) return { cost: Infinity, step: 15, maxed: true };
      const u = clamp((spkg - base) / (ceiling - base), 0, 0.99);
      return { cost: Math.round(130 * Math.pow(1 + 2.0 * u, 2.1)), step: 15, maxed: false };
    }
    case 'personalCda': {
      if (stats.personalCda <= PERSONAL_CDA_FLOOR) return { cost: Infinity, step: -0.001, maxed: true };
      const u = clamp((0.290 - stats.personalCda) / 0.032, 0, 0.99);
      return { cost: Math.round(90 * Math.pow(1 + 2.5 * u, 2.0)), step: -0.001, maxed: false };
    }
    case 'weightKg': {
      const minWt = getMinHealthyWeightKg(stats);
      const maxDrop = Math.max(0.2, stats.startingWeightKg - minWt);
      if (stats.weightKg <= minWt) return { cost: Infinity, step: -0.2, maxed: true };
      const u = clamp((stats.startingWeightKg - stats.weightKg) / maxDrop, 0, 0.99);
      return { cost: Math.round(180 * Math.pow(1 + 2.4 * u, 2.2)), step: -0.2, maxed: false };
    }
  }
}

export function getTrainingTargetStat(type: TrainingSessionType): StatKey {
  switch (type) {
    case 'z2_group':
    case 'intervals_threshold':
    case 'recon':
    case 'team_shootout':
      return 'criticalPower';
    case 'chaingang':
    case 'intervals_vo2':
      return 'wPrimeJoules';
    case 'intervals_sprint':
      return 'maxSprintPower';
  }
}

export function calculateFocusBonusXp(
  baseTotalXp: number,
  eligibleForRewards = true
): number {
  if (!eligibleForRewards || !Number.isFinite(baseTotalXp) || baseTotalXp <= 0) {
    return 0;
  }
  return Math.round(baseTotalXp * TRAINING_FOCUS_SYNERGY_RATE);
}

export function calculateTrainingReward(m: TrainingRideMetrics): TrainingRewardResult {
  const focusStat = m.trainingFocus ?? null;
  if (m.activeMinutes < MIN_BANKABLE_TRAINING_MINUTES) {
    return {
      eligibleForRewards: false,
      totalXp: 0,
      specificXp: 0,
      flexXp: 0,
      completionBonusXp: 0,
      completedPrescribedWorkout: false,
      focusBonusXp: 0,
      focusStat,
      grandTotalXp: 0,
      fatigueDelta: 0,
      dsTrustDelta: 0,
    };
  }

  const durationFactor =
    m.type === 'recon'
      ? clamp(m.activeMinutes / 45, 0.11, 4.0)
      : clamp(m.activeMinutes / 45, 0.11, 1.8);
  const disciplineMult = clamp(0.7 + ((m.inZoneRatio - 0.5) / 0.4) * 0.7, 0.7, 1.4);
  const dimReturn = m.sessionsAlreadyInBlock < 2 ? 1.0 : m.sessionsAlreadyInBlock < 4 ? 0.5 : 0.2;

  const baseTotalXp = Math.round((140 * durationFactor * disciplineMult + m.pacelineGoalsHit * 18) * dimReturn);
  const completedPrescribedWorkout = Boolean(m.completedPrescribedWorkout);
  const completionBonusXp = completedPrescribedWorkout
    ? Math.round(baseTotalXp * WORKOUT_COMPLETION_XP_BONUS_RATE)
    : 0;
  const totalXp = baseTotalXp + completionBonusXp;
  const specificXp = Math.round(totalXp * 0.4);
  const flexXp = totalXp - specificXp;
  const focusBonusXp = focusStat ? calculateFocusBonusXp(totalXp, true) : 0;
  const grandTotalXp = totalXp + focusBonusXp;

  // Z2 recovers fatigue only when ridden with discipline (inZoneRatio >= 0.65)
  let fatigueDelta = 0;
  if (m.type === 'z2_group') {
    const z2DurationScale = clamp(m.activeMinutes / 45, 0.15, 1.2);
    if (m.inZoneRatio >= 0.65) {
      const rawRecovery = Math.round(-16 * z2DurationScale * m.inZoneRatio);
      fatigueDelta = m.sessionsAlreadyInBlock < 2 ? rawRecovery : Math.max(-5, rawRecovery);
    } else if (m.inZoneRatio >= 0.55) {
      fatigueDelta = 0;
    } else {
      fatigueDelta = Math.round(3 * z2DurationScale);
    }
  } else if (m.type === 'chaingang') {
    fatigueDelta = Math.round(6 * durationFactor);
  } else if (m.type === 'recon') {
    fatigueDelta = 0;
  } else {
    fatigueDelta = Math.round(8 * durationFactor);
  }

  const dsTrustDelta =
    m.sessionsAlreadyInBlock < 2 && m.inZoneRatio >= 0.75
      ? (m.rodeWithTeamLeader ? 2 : 1) +
        Math.min(2, m.pacelineGoalsHit) +
        (completedPrescribedWorkout ? 1 : 0)
      : 0;

  return {
    eligibleForRewards: true,
    totalXp,
    specificXp,
    flexXp,
    completionBonusXp,
    completedPrescribedWorkout,
    focusBonusXp,
    focusStat,
    grandTotalXp,
    fatigueDelta,
    dsTrustDelta,
  };
}

export function calculateRaceReward(input: RaceRewardInput): RaceRewardResult {
  const gradeMult = DS_GRADE_MULTIPLIER[input.dsGrade];
  const fieldMult = COMPETITION_FIELD_MULTIPLIER[input.competitionMultiplier];
  const clampedBonus = clamp(input.resultBonus, 0, 120);

  const totalXp = Math.round((130 * gradeMult + clampedBonus) * fieldMult);
  const specificXp = Math.round(totalXp * 0.4);
  const flexXp = totalXp - specificXp;
  const focusStat = input.trainingFocus ?? null;
  const focusBonusXp = focusStat ? calculateFocusBonusXp(totalXp, true) : 0;
  const grandTotalXp = totalXp + focusBonusXp;

  return {
    totalXp,
    specificXp,
    flexXp,
    focusBonusXp,
    focusStat,
    grandTotalXp,
    targetStat: input.primaryEffortStat,
  };
}

/**
 * Centralized XP crediting helper shared across training rides, structured workouts,
 * 1-day races, and multi-stage tours. Handles exact integer rounding for split Specific XP
 * and spills Focus Synergy XP to Flex XP when the focused stat is already maxed.
 */
export function applyCareerXpPayout(
  input: CareerXpPayoutInput
): CareerXpPayoutResult {
  const nextSpecificPools: Record<StatKey, number> = {
    criticalPower: input.specificXpPools.criticalPower ?? 0,
    wPrimeJoules: input.specificXpPools.wPrimeJoules ?? 0,
    maxSprintPower: input.specificXpPools.maxSprintPower ?? 0,
    personalCda: input.specificXpPools.personalCda ?? 0,
    weightKg: input.specificXpPools.weightKg ?? 0,
  };

  let nextXpBank = input.xpBank + Math.max(0, Math.round(input.flexXp));
  const totalSpecific = Math.max(0, Math.round(input.specificXp));
  const creditedSpecificByStat: Partial<Record<StatKey, number>> = {};

  if (totalSpecific > 0) {
    const splitEntries = Object.entries(input.specificStatSplit ?? {}).filter(
      ([, frac]) => typeof frac === 'number' && Number.isFinite(frac) && frac > 0
    ) as Array<[StatKey, number]>;

    if (splitEntries.length === 0) {
      nextSpecificPools[input.targetStat] = (nextSpecificPools[input.targetStat] ?? 0) + totalSpecific;
      creditedSpecificByStat[input.targetStat] = totalSpecific;
    } else {
      const fracSum = splitEntries.reduce((sum, [, f]) => sum + f, 0);
      if (fracSum <= 0) {
        nextSpecificPools[input.targetStat] = (nextSpecificPools[input.targetStat] ?? 0) + totalSpecific;
        creditedSpecificByStat[input.targetStat] = totalSpecific;
      } else {
        let assigned = 0;
        let largestStat: StatKey = splitEntries[0][0];
        let largestShare = -1;

        for (const [stat, rawFrac] of splitEntries) {
          const share = rawFrac / fracSum;
          const pts = Math.floor(totalSpecific * share);
          if (pts > 0) {
            creditedSpecificByStat[stat] = (creditedSpecificByStat[stat] ?? 0) + pts;
            assigned += pts;
          }
          if (share > largestShare) {
            largestShare = share;
            largestStat = stat;
          }
        }

        const remainder = totalSpecific - assigned;
        if (remainder > 0) {
          creditedSpecificByStat[largestStat] =
            (creditedSpecificByStat[largestStat] ?? 0) + remainder;
        }

        for (const [stat, pts] of Object.entries(creditedSpecificByStat) as Array<[StatKey, number]>) {
          if (pts > 0) {
            nextSpecificPools[stat] = (nextSpecificPools[stat] ?? 0) + pts;
          }
        }
      }
    }
  }

  const creditedFocusXp = Math.max(0, Math.round(input.focusBonusXp ?? 0));
  let focusSpilledToFlex = false;
  if (creditedFocusXp > 0 && input.focusStat) {
    if (getStatUpgradeCost(input.stats, input.focusStat).maxed) {
      nextXpBank += creditedFocusXp;
      focusSpilledToFlex = true;
    } else {
      nextSpecificPools[input.focusStat] =
        (nextSpecificPools[input.focusStat] ?? 0) + creditedFocusXp;
    }
  }

  return {
    xpBank: nextXpBank,
    specificXpPools: nextSpecificPools,
    creditedSpecificByStat,
    creditedFocusXp,
    focusSpilledToFlex,
  };
}

export function applyStatUpgrade(
  stats: RiderProgressionStats,
  xpBank: number,
  stat: StatKey,
  specificXpPool = 0
): StatUpgradeResult {
  const { cost, step, maxed } = getStatUpgradeCost(stats, stat);
  const availableSpecific = Math.max(0, specificXpPool);
  const availableFlex = Math.max(0, xpBank);

  if (maxed) {
    return {
      applied: false,
      reason: 'maxed',
      stats,
      xpBank,
      specificXpPool,
      cost: Infinity,
      spentSpecificXp: 0,
      spentFlexXp: 0,
    };
  }

  if (availableSpecific + availableFlex < cost) {
    return {
      applied: false,
      reason: 'insufficient_xp',
      stats,
      xpBank,
      specificXpPool,
      cost,
      spentSpecificXp: 0,
      spentFlexXp: 0,
    };
  }

  const spentSpecificXp = Math.min(availableSpecific, cost);
  const spentFlexXp = cost - spentSpecificXp;

  let nextStats: RiderProgressionStats;
  switch (stat) {
    case 'criticalPower':
      nextStats = {
        ...stats,
        criticalPower: Math.round(stats.criticalPower + step),
      };
      break;
    case 'wPrimeJoules':
      nextStats = {
        ...stats,
        wPrimeJoules: Math.round(stats.wPrimeJoules + step),
      };
      break;
    case 'maxSprintPower':
      nextStats = {
        ...stats,
        maxSprintPower: Math.round(stats.maxSprintPower + step),
      };
      break;
    case 'personalCda':
      nextStats = {
        ...stats,
        personalCda: Number(Math.max(PERSONAL_CDA_FLOOR, stats.personalCda + step).toFixed(4)),
      };
      break;
    case 'weightKg': {
      const minWt = getMinHealthyWeightKg(stats);
      nextStats = {
        ...stats,
        weightKg: Number(Math.max(minWt, stats.weightKg + step).toFixed(1)),
      };
      break;
    }
  }

  return {
    applied: true,
    stats: nextStats,
    xpBank: xpBank - spentFlexXp,
    specificXpPool: specificXpPool - spentSpecificXp,
    cost,
    spentSpecificXp,
    spentFlexXp,
  };
}

export function applyBulkUp(
  stats: RiderProgressionStats,
  xpBank: number
): BulkUpResult {
  const maxWeightKg = getMaxWeightKg(stats);

  if (stats.weightKg >= maxWeightKg) {
    return {
      applied: false,
      reason: 'maxed',
      stats,
      xpBank,
      cost: Infinity,
      spentXp: 0,
    };
  }

  if (xpBank < BULK_UP_XP_COST) {
    return {
      applied: false,
      reason: 'insufficient_xp',
      stats,
      xpBank,
      cost: BULK_UP_XP_COST,
      spentXp: 0,
    };
  }

  const nextWeightKg = Number(Math.min(maxWeightKg, stats.weightKg + BULK_UP_WEIGHT_STEP_KG).toFixed(1));

  return {
    applied: true,
    stats: {
      ...stats,
      weightKg: nextWeightKg,
    },
    xpBank: xpBank - BULK_UP_XP_COST,
    cost: BULK_UP_XP_COST,
    spentXp: BULK_UP_XP_COST,
  };
}

export function computeCareerRiderRating(stats: RiderProgressionStats): CareerRiderRating {
  const effectiveCda = getEffectiveCda(stats);
  const { fiveMinutePower, compoundScore, rating } = calculateCompoundScore(
    stats.criticalPower,
    stats.wPrimeJoules,
    stats.weightKg,
    toTourDivision(stats.division),
    effectiveCda
  );

  return {
    fiveMinutePower,
    compoundScore,
    effectiveCda,
    rating,
  };
}

export function toProRiderStatsPatch(
  stats: RiderProgressionStats
): Pick<
  ProRiderDefinition,
  | 'criticalPower'
  | 'wPrimeJoules'
  | 'maxSprintPower'
  | 'weightKg'
  | 'heightCm'
  | 'cda'
  | 'rating'
  | 'compoundScore'
  | 'fiveMinutePower'
> {
  const derived = computeCareerRiderRating(stats);
  return {
    criticalPower: stats.criticalPower,
    wPrimeJoules: stats.wPrimeJoules,
    maxSprintPower: stats.maxSprintPower,
    weightKg: stats.weightKg,
    heightCm: stats.heightCm,
    cda: derived.effectiveCda,
    rating: derived.rating,
    compoundScore: derived.compoundScore,
    fiveMinutePower: derived.fiveMinutePower,
  };
}
