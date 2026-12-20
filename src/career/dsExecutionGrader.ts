/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  calculateRaceReward,
  type CompetitionMultiplier,
  type DsGrade,
  type RaceRewardResult,
  type StatKey,
} from './careerProgression.ts';
import type {
  DomestiqueDsOrder,
  DomestiqueOrderUrgency,
} from '../game/domestiqueOrders.ts';
import type {
  DomestiqueStageJob,
  LeaderStageJob,
  SprintTrainMode,
  StageJob,
  StageRaceTeamRole,
  TacticalRole,
  TeamOrder,
} from '../game/types.ts';

export const PROTECT_MAX_GAP_METERS = 5.0;
export const PROTECT_GAIN_MAX_GAP_METERS = 5.0;
export const PROTECT_STEADY_MAX_GAP_METERS = 10.0;
export const PROTECT_SHIELD_AHEAD_MAX_GAP_METERS = 10.0;
export const PROTECT_INITIAL_SCORE = 75;
export const PROTECT_DRAFT_SHIELD_RATE_PER_MIN = 5.0;
export const PROTECT_ESCORT_RATE_PER_MIN = 2.5;
export const PROTECT_STEADY_RATE_PER_MIN = 0.0;
export const PROTECT_DECAY_RATE_PER_MIN = -6.0;
export const LEAD_OUT_WINDOW_KM = 3.0;
export const LEAD_OUT_DELIVERY_KM = 0.5;
export const LEAD_OUT_DELIVERY_MAX_RANK = 10;
export const DS_TRUST_MIN_DELTA = -18;
export const DS_TRUST_MAX_DELTA = 12;

export type DsMeterTrend = 'fast-up' | 'up' | 'steady' | 'down';

export type ProtectedLeaderRole = Exclude<StageRaceTeamRole, 'domestique'>;

export type ActiveDsOrderSnapshot = Pick<
  DomestiqueDsOrder,
  'id' | 'targetRole' | 'showWattMeter' | 'targetWatts' | 'pctCp' | 'urgency'
> & {
  urgency?: DomestiqueOrderUrgency;
};

export interface DsExecutionTrackerConfig {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  referenceCpWatts: number;
  referenceMaxSprintWatts?: number;
  protectedLeaderRole?: ProtectedLeaderRole;
  protectedLeaderLabel?: string;
}

export interface DsExecutionTickSample {
  powerWatts: number;
  distanceRemainingKm: number;
  wPrimeFraction?: number;            // 0..1 remaining W'
  draftEfficiency?: number;           // 0..1
  gradePct?: number;
  isNeutralized?: boolean;
  activeTeamOrder?: TeamOrder;
  activeDsOrder?: ActiveDsOrderSnapshot | null;
  activeTrainMode?: SprintTrainMode | null;
  inTrain?: boolean;
  inBreakaway?: boolean;
  isAttackingOrOffFront?: boolean;
  gapToProtectedLeaderMeters?: number;
  aheadOfProtectedLeader?: boolean;
  inSameGroupAsProtectedLeader?: boolean;
  protectedLeaderInPlayerDraft?: boolean;
  protectedLeaderActive?: boolean;
  protectedLeaderCracked?: boolean;
  protectedLeaderRank?: number;
}

export interface DsExecutionTrackerState {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  referenceCpWatts: number;
  referenceMaxSprintWatts: number;
  protectedLeaderRole: ProtectedLeaderRole;
  protectedLeaderLabel: string;
  totalRaceSeconds: number;
  // Domestique job windows
  protectWindowSeconds: number;
  protectCompliantSeconds: number;
  protectScore: number;
  lastMeterRatePerMin: number;
  lastMeterTrend: DsMeterTrend;
  lastMeterReason: string;
  leadOutWindowSeconds: number;
  leadOutCompliantSeconds: number;
  leadOutDeliveredFinal500m: boolean;
  breakawayWindowSeconds: number;
  breakawaySeconds: number;
  // Live radio directives & trains
  directiveWindowSeconds: number;
  directiveCompliantSeconds: number;
  // Dynamic Earned Free Role (when protected leader cracks late)
  freeRoleUnlocked: boolean;
  // Effort telemetry for primaryEffortStat inference
  peakPowerWatts: number;
  sprintEffortSeconds: number;
  anaerobicSeconds: number;
  wPrimeDepletedTotal: number;
  lastWPrimeFraction: number | null;
  thresholdClimbingSeconds: number;
  highDraftSeconds: number;
}

export interface RaceExecutionOutcome {
  finishRank: number;
  fieldSize: number;
  competitionMultiplier: CompetitionMultiplier;
  preRaceRatingRank?: number;
  courseFitAdjustment?: number;
  expectedRank?: number;
  protectedLeaderFinishRank?: number;
  protectedLeaderTargetRank?: number;
  bannerPointsCollected?: number;
  isBunchSprintFinish?: boolean;
  trainingFocus?: StatKey;
}

export interface RaceExecutionGradeResult {
  dsGrade: DsGrade;
  dsTrustDelta: number;
  reputationDelta: number;
  resultBonus: number;
  primaryEffortStat: StatKey;
  raceReward: RaceRewardResult;
  debriefNotes: string[];
  // Diagnostic breakdown for UI & tests
  compliancePct: number;
  expectedRank: number;
  freeRoleUnlocked: boolean;
  leaderDelivered: boolean | null;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const GRADE_ORDER: readonly DsGrade[] = ['D', 'C', 'B', 'A', 'S'] as const;

const REP_COMPETITION_MULTIPLIER: Record<CompetitionMultiplier, number> = {
  1: 1.0,
  1.5: 1.2,
  2: 1.4,
  4: 3.2,
};

function inferProtectedLeaderRole(stageJob: StageJob): ProtectedLeaderRole {
  if (stageJob === 'protect-secondary') return 'secondary-leader';
  if (stageJob === 'protect-third') return 'third-leader';
  return 'leader';
}

function defaultLeaderLabel(role: ProtectedLeaderRole): string {
  if (role === 'secondary-leader') return 'L2';
  if (role === 'third-leader') return 'L3';
  return 'L1';
}

export function isProtectStageJob(
  stageJob: StageJob
): stageJob is Extract<DomestiqueStageJob, 'protect-leader' | 'protect-secondary' | 'protect-third'> {
  return (
    stageJob === 'protect-leader' ||
    stageJob === 'protect-secondary' ||
    stageJob === 'protect-third'
  );
}

export function isLeaderRole(role: StageRaceTeamRole): role is Exclude<StageRaceTeamRole, 'domestique'> {
  return role === 'leader' || role === 'secondary-leader' || role === 'third-leader';
}

export function computeExpectedRank(params: {
  preRaceRatingRank: number;
  fieldSize: number;
  courseFitAdjustment?: number;
}): number {
  const safeField = Math.max(1, Math.round(params.fieldSize));
  const raw = Math.round(params.preRaceRatingRank + (params.courseFitAdjustment ?? 0));
  return clamp(raw, 1, safeField);
}

export function createDsExecutionTracker(
  config: DsExecutionTrackerConfig
): DsExecutionTrackerState {
  const refCp = Math.max(100, config.referenceCpWatts);
  const protectedLeaderRole =
    config.protectedLeaderRole ?? inferProtectedLeaderRole(config.stageJob);
  const protectedLeaderLabel =
    config.protectedLeaderLabel ?? defaultLeaderLabel(protectedLeaderRole);

  return {
    role: config.role,
    stageJob: config.stageJob,
    referenceCpWatts: refCp,
    referenceMaxSprintWatts: Math.max(
      refCp * 1.8,
      config.referenceMaxSprintWatts ?? refCp * 2.8
    ),
    protectedLeaderRole,
    protectedLeaderLabel,
    totalRaceSeconds: 0,
    protectWindowSeconds: 0,
    protectCompliantSeconds: 0,
    protectScore: PROTECT_INITIAL_SCORE,
    lastMeterRatePerMin: 0,
    lastMeterTrend: 'steady',
    lastMeterReason: '',
    leadOutWindowSeconds: 0,
    leadOutCompliantSeconds: 0,
    leadOutDeliveredFinal500m: false,
    breakawayWindowSeconds: 0,
    breakawaySeconds: 0,
    directiveWindowSeconds: 0,
    directiveCompliantSeconds: 0,
    freeRoleUnlocked: false,
    peakPowerWatts: 0,
    sprintEffortSeconds: 0,
    anaerobicSeconds: 0,
    wPrimeDepletedTotal: 0,
    lastWPrimeFraction: null,
    thresholdClimbingSeconds: 0,
    highDraftSeconds: 0,
  };
}

/**
 * Safely hydrates a saved DsExecutionTrackerState from IndexedDB or cloudSync,
 * stripping legacy Go Rogue properties (`wentRogue`, `rogueSeconds`, `rogueContextOrder`).
 */
export function sanitizeDsExecutionTrackerState(
  raw: unknown
): DsExecutionTrackerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.role !== 'string' ||
    typeof r.stageJob !== 'string' ||
    typeof r.referenceCpWatts !== 'number' ||
    !Number.isFinite(r.referenceCpWatts)
  ) {
    return null;
  }

  const num = (v: unknown, fallback = 0) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const bool = (v: unknown) => Boolean(v);
  const protectedLeaderRole: ProtectedLeaderRole =
    r.protectedLeaderRole === 'secondary-leader' ||
    r.protectedLeaderRole === 'third-leader' ||
    r.protectedLeaderRole === 'leader'
      ? r.protectedLeaderRole
      : inferProtectedLeaderRole(r.stageJob as StageJob);

  const protectWindowSeconds = Math.max(0, num(r.protectWindowSeconds));
  const protectCompliantSeconds = Math.max(0, num(r.protectCompliantSeconds));
  const fallbackProtectScore =
    protectWindowSeconds > 0
      ? clamp((protectCompliantSeconds / protectWindowSeconds) * 100, 0, 100)
      : PROTECT_INITIAL_SCORE;
  const rawTrend = r.lastMeterTrend;
  const lastMeterTrend: DsMeterTrend =
    rawTrend === 'fast-up' || rawTrend === 'up' || rawTrend === 'steady' || rawTrend === 'down'
      ? rawTrend
      : 'steady';

  return {
    role: r.role as StageRaceTeamRole,
    stageJob: r.stageJob as StageJob,
    referenceCpWatts: Math.max(100, r.referenceCpWatts),
    referenceMaxSprintWatts: Math.max(
      180,
      num(r.referenceMaxSprintWatts, Math.max(100, r.referenceCpWatts) * 2.8)
    ),
    protectedLeaderRole,
    protectedLeaderLabel:
      typeof r.protectedLeaderLabel === 'string' && r.protectedLeaderLabel.trim().length > 0
        ? r.protectedLeaderLabel
        : defaultLeaderLabel(protectedLeaderRole),
    totalRaceSeconds: Math.max(0, num(r.totalRaceSeconds)),
    protectWindowSeconds,
    protectCompliantSeconds,
    protectScore: clamp(num(r.protectScore, fallbackProtectScore), 0, 100),
    lastMeterRatePerMin: num(r.lastMeterRatePerMin, 0),
    lastMeterTrend,
    lastMeterReason: typeof r.lastMeterReason === 'string' ? r.lastMeterReason : '',
    leadOutWindowSeconds: Math.max(0, num(r.leadOutWindowSeconds)),
    leadOutCompliantSeconds: Math.max(0, num(r.leadOutCompliantSeconds)),
    leadOutDeliveredFinal500m: bool(r.leadOutDeliveredFinal500m),
    breakawayWindowSeconds: Math.max(0, num(r.breakawayWindowSeconds)),
    breakawaySeconds: Math.max(0, num(r.breakawaySeconds)),
    directiveWindowSeconds: Math.max(0, num(r.directiveWindowSeconds)),
    directiveCompliantSeconds: Math.max(0, num(r.directiveCompliantSeconds)),
    freeRoleUnlocked: bool(r.freeRoleUnlocked),
    peakPowerWatts: Math.max(0, num(r.peakPowerWatts)),
    sprintEffortSeconds: Math.max(0, num(r.sprintEffortSeconds)),
    anaerobicSeconds: Math.max(0, num(r.anaerobicSeconds)),
    wPrimeDepletedTotal: Math.max(0, num(r.wPrimeDepletedTotal)),
    lastWPrimeFraction:
      typeof r.lastWPrimeFraction === 'number' && Number.isFinite(r.lastWPrimeFraction)
        ? clamp(r.lastWPrimeFraction, 0, 1)
        : null,
    thresholdClimbingSeconds: Math.max(0, num(r.thresholdClimbingSeconds)),
    highDraftSeconds: Math.max(0, num(r.highDraftSeconds)),
  };
}

function evaluateDirectiveComplianceTick(
  sample: DsExecutionTickSample,
  pctCp: number
): boolean {
  const order = sample.activeDsOrder;
  if (order) {
    if (
      order.id === 'bonk-recover' ||
      order.id === 'wprime-recover' ||
      order.targetRole === 'recover'
    ) {
      return pctCp <= 0.85;
    }

    if (order.showWattMeter && order.targetWatts > 0) {
      const lowRatio = order.urgency === 'urgent' ? 0.84 : 0.80;
      const highRatio = order.urgency === 'urgent' ? 1.35 : 1.22;
      const minW = order.targetWatts * lowRatio;
      const maxW = order.targetWatts * highRatio;
      return sample.powerWatts >= minW && sample.powerWatts <= maxW;
    }

    switch (order.targetRole) {
      case 'draft':
        return (
          !sample.isAttackingOrOffFront &&
          !sample.inBreakaway &&
          ((sample.draftEfficiency ?? 0) >= 0.45 || pctCp <= 0.95)
        );
      case 'pull':
      case 'bridge':
        return sample.inTrain === true || pctCp >= 0.78;
      case 'attack':
      case 'follow-attack':
        return (
          sample.inBreakaway === true ||
          sample.isAttackingOrOffFront === true ||
          pctCp >= 1.05
        );
      default:
        return true;
    }
  }

  if (sample.activeTrainMode) {
    return sample.inTrain === true || pctCp >= 0.82;
  }

  switch (sample.activeTeamOrder) {
    case 'sit-in':
      return (
        !sample.isAttackingOrOffFront &&
        !sample.inBreakaway &&
        ((sample.draftEfficiency ?? 0) >= 0.45 || pctCp <= 0.92)
      );
    case 'control':
      return pctCp >= 0.72 && pctCp <= 1.22;
    case 'chase':
      return pctCp >= 0.85;
    case 'break':
      return sample.inBreakaway === true || sample.isAttackingOrOffFront === true || pctCp >= 1.0;
    default:
      return true;
  }
}

export function stepDsExecutionTracker(
  state: DsExecutionTrackerState,
  sample: DsExecutionTickSample,
  dtSeconds: number
): DsExecutionTrackerState {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return state;
  }

  if (
    sample.isNeutralized ||
    sample.activeTeamOrder === 'warmup' ||
    sample.activeDsOrder?.id === 'neutral-rollout'
  ) {
    if (
      state.lastMeterRatePerMin === 0 &&
      state.lastMeterTrend === 'steady' &&
      state.lastMeterReason === 'NEUTRAL'
    ) {
      return state;
    }
    return {
      ...state,
      lastMeterRatePerMin: 0,
      lastMeterTrend: 'steady',
      lastMeterReason: 'NEUTRAL',
    };
  }

  const powerWatts = Math.max(0, sample.powerWatts);
  const pctCp = powerWatts / state.referenceCpWatts;
  const draftEfficiency = clamp(sample.draftEfficiency ?? 0, 0, 1);
  const gradePct = sample.gradePct ?? 0;
  const gapToLeader =
    sample.gapToProtectedLeaderMeters !== undefined
      ? Math.abs(sample.gapToProtectedLeaderMeters)
      : undefined;

  // --- Telemetry accumulation for primaryEffortStat ---
  const peakPowerWatts = Math.max(state.peakPowerWatts, powerWatts);
  const sprintEffortSeconds =
    state.sprintEffortSeconds + (pctCp >= 1.45 ? dtSeconds : 0);

  let wPrimeDepletedTotal = state.wPrimeDepletedTotal;
  let lastWPrimeFraction = state.lastWPrimeFraction;
  if (sample.wPrimeFraction !== undefined && Number.isFinite(sample.wPrimeFraction)) {
    const clampedW = clamp(sample.wPrimeFraction, 0, 1);
    if (lastWPrimeFraction !== null && clampedW < lastWPrimeFraction) {
      wPrimeDepletedTotal += lastWPrimeFraction - clampedW;
    }
    lastWPrimeFraction = clampedW;
  }

  const anaerobicThisTick =
    pctCp >= 1.15 || (lastWPrimeFraction !== null && lastWPrimeFraction <= 0.65);
  const anaerobicSeconds = state.anaerobicSeconds + (anaerobicThisTick ? dtSeconds : 0);

  const thresholdClimbingThisTick =
    (pctCp >= 0.85 && pctCp < 1.15) || (gradePct >= 4.0 && pctCp >= 0.80);
  const thresholdClimbingSeconds =
    state.thresholdClimbingSeconds + (thresholdClimbingThisTick ? dtSeconds : 0);

  const highDraftThisTick = draftEfficiency >= 0.78 && pctCp < 0.85;
  const highDraftSeconds = state.highDraftSeconds + (highDraftThisTick ? dtSeconds : 0);

  // --- Dynamic Earned Free Role ---
  let freeRoleUnlocked = state.freeRoleUnlocked;
  if (
    state.role === 'domestique' &&
    !freeRoleUnlocked &&
    sample.protectedLeaderCracked === true
  ) {
    freeRoleUnlocked = true;
  }

  // --- Domestique Job Compliance Windows ---
  let protectWindowSeconds = state.protectWindowSeconds;
  let protectCompliantSeconds = state.protectCompliantSeconds;
  let protectScore = state.protectScore;
  let lastMeterRatePerMin = 0;
  let lastMeterTrend: DsMeterTrend = 'steady';
  let lastMeterReason = '';
  let leadOutWindowSeconds = state.leadOutWindowSeconds;
  let leadOutCompliantSeconds = state.leadOutCompliantSeconds;
  let leadOutDeliveredFinal500m = state.leadOutDeliveredFinal500m;
  let breakawayWindowSeconds = state.breakawayWindowSeconds;
  let breakawaySeconds = state.breakawaySeconds;

  const leaderActive = sample.protectedLeaderActive ?? true;

  if (state.role === 'domestique') {
    if (freeRoleUnlocked) {
      lastMeterRatePerMin = 0;
      lastMeterTrend = 'steady';
      lastMeterReason = 'FREE ROLE';
    } else if (isProtectStageJob(state.stageJob) && leaderActive) {
      protectWindowSeconds += dtSeconds;
      const sameGroup = sample.inSameGroupAsProtectedLeader ?? true;
      const offFront = Boolean(sample.isAttackingOrOffFront || sample.inBreakaway);

      if (!sameGroup) {
        lastMeterRatePerMin = PROTECT_DECAY_RATE_PER_MIN;
        lastMeterTrend = 'down';
        lastMeterReason = 'SPLIT GROUP';
      } else if (offFront) {
        lastMeterRatePerMin = PROTECT_DECAY_RATE_PER_MIN;
        lastMeterTrend = 'down';
        lastMeterReason = 'OFF FRONT';
      } else if (gapToLeader === undefined || gapToLeader > PROTECT_STEADY_MAX_GAP_METERS) {
        lastMeterRatePerMin = PROTECT_DECAY_RATE_PER_MIN;
        lastMeterTrend = 'down';
        lastMeterReason = 'GAP >10m';
      } else if (gapToLeader > PROTECT_GAIN_MAX_GAP_METERS) {
        lastMeterRatePerMin = PROTECT_STEADY_RATE_PER_MIN;
        lastMeterTrend = 'steady';
        lastMeterReason = 'HOLD 5–10m';
      } else {
        const leaderInDraft = Boolean(
          sample.aheadOfProtectedLeader && sample.protectedLeaderInPlayerDraft
        );
        if (leaderInDraft) {
          lastMeterRatePerMin = PROTECT_DRAFT_SHIELD_RATE_PER_MIN;
          lastMeterTrend = 'fast-up';
          lastMeterReason = 'IN YOUR DRAFT';
        } else {
          lastMeterRatePerMin = PROTECT_ESCORT_RATE_PER_MIN;
          lastMeterTrend = 'up';
          lastMeterReason = 'ESCORT ≤5m';
        }
        protectCompliantSeconds += dtSeconds;
      }

      protectScore = clamp(
        protectScore + (lastMeterRatePerMin / 60) * dtSeconds,
        0,
        100
      );
    }

    const inLeadOutMode =
      state.stageJob === 'lead-out' || sample.activeTrainMode === 'sprint';
    if (inLeadOutMode && !freeRoleUnlocked && leaderActive) {
      if (sample.distanceRemainingKm <= LEAD_OUT_WINDOW_KM) {
        leadOutWindowSeconds += dtSeconds;
        const positionedAhead =
          sample.aheadOfProtectedLeader === true || sample.inTrain === true;
        const reasonableGap = gapToLeader === undefined || gapToLeader <= 25;
        if (positionedAhead && reasonableGap) {
          leadOutCompliantSeconds += dtSeconds;
          if (!isProtectStageJob(state.stageJob)) {
            lastMeterRatePerMin = 3.0;
            lastMeterTrend = 'up';
            lastMeterReason = 'LEAD-OUT';
          }
        } else if (!isProtectStageJob(state.stageJob)) {
          lastMeterRatePerMin = -6.0;
          lastMeterTrend = 'down';
          lastMeterReason = 'GET AHEAD';
        }
      }
      if (
        sample.distanceRemainingKm <= LEAD_OUT_DELIVERY_KM &&
        (sample.aheadOfProtectedLeader === true || sample.inTrain === true) &&
        (sample.protectedLeaderRank ?? 99) <= LEAD_OUT_DELIVERY_MAX_RANK
      ) {
        leadOutDeliveredFinal500m = true;
      }
    }

    if (state.stageJob === 'breakaway' && !freeRoleUnlocked) {
      breakawayWindowSeconds += dtSeconds;
      if (sample.inBreakaway === true) {
        breakawaySeconds += dtSeconds;
        lastMeterRatePerMin = 3.0;
        lastMeterTrend = 'up';
        lastMeterReason = 'IN BREAK';
      } else {
        lastMeterRatePerMin = -4.0;
        lastMeterTrend = 'down';
        lastMeterReason = 'JOIN BREAK';
      }
    }
  }

  // --- Live Radio Directive & Train Compliance ---
  let directiveWindowSeconds = state.directiveWindowSeconds;
  let directiveCompliantSeconds = state.directiveCompliantSeconds;

  const hasActiveDirective =
    sample.activeDsOrder != null ||
    sample.activeTrainMode != null ||
    sample.activeTeamOrder === 'sit-in' ||
    sample.activeTeamOrder === 'control' ||
    sample.activeTeamOrder === 'chase' ||
    sample.activeTeamOrder === 'break';

  if (hasActiveDirective && !freeRoleUnlocked) {
    directiveWindowSeconds += dtSeconds;
    const directiveCompliant = evaluateDirectiveComplianceTick(sample, pctCp);
    if (directiveCompliant) {
      directiveCompliantSeconds += dtSeconds;
    }
    if (
      state.role === 'domestique' &&
      !isProtectStageJob(state.stageJob) &&
      lastMeterReason === ''
    ) {
      if (directiveCompliant) {
        lastMeterRatePerMin = 2.0;
        lastMeterTrend = 'up';
        lastMeterReason = 'ON ORDERS';
      } else {
        lastMeterRatePerMin = -6.0;
        lastMeterTrend = 'down';
        lastMeterReason = 'OFF ORDERS';
      }
    }
  }

  return {
    ...state,
    totalRaceSeconds: state.totalRaceSeconds + dtSeconds,
    protectWindowSeconds,
    protectCompliantSeconds,
    protectScore,
    lastMeterRatePerMin,
    lastMeterTrend,
    lastMeterReason,
    leadOutWindowSeconds,
    leadOutCompliantSeconds,
    leadOutDeliveredFinal500m,
    breakawayWindowSeconds,
    breakawaySeconds,
    directiveWindowSeconds,
    directiveCompliantSeconds,
    freeRoleUnlocked,
    peakPowerWatts,
    sprintEffortSeconds,
    anaerobicSeconds,
    wPrimeDepletedTotal,
    lastWPrimeFraction,
    thresholdClimbingSeconds,
    highDraftSeconds,
  };
}

function scoreToDsGrade(score: number): DsGrade {
  if (score >= 92) return 'S';
  if (score >= 74) return 'A';
  if (score >= 58) return 'B';
  if (score >= 42) return 'C';
  return 'D';
}

function shiftGrade(grade: DsGrade, deltaTiers: number): DsGrade {
  const idx = GRADE_ORDER.indexOf(grade);
  const nextIdx = clamp(idx + deltaTiers, 0, GRADE_ORDER.length - 1);
  return GRADE_ORDER[nextIdx];
}

function maxGrade(a: DsGrade, b: DsGrade): DsGrade {
  return GRADE_ORDER.indexOf(a) >= GRADE_ORDER.indexOf(b) ? a : b;
}

export function inferPrimaryEffortStat(
  state: DsExecutionTrackerState,
  outcome: Pick<RaceExecutionOutcome, 'finishRank' | 'isBunchSprintFinish'>
): StatKey {
  const totalSec = Math.max(1, state.totalRaceSeconds);
  const peakPctCp = state.peakPowerWatts / Math.max(1, state.referenceCpWatts);
  const peakPctSprint = state.peakPowerWatts / Math.max(1, state.referenceMaxSprintWatts);
  const anaerobicShare = state.anaerobicSeconds / totalSec;
  const thresholdShare = state.thresholdClimbingSeconds / totalSec;
  const draftShare = state.highDraftSeconds / totalSec;
  const breakawayShare = state.breakawaySeconds / totalSec;

  // 1. Top-10 bunch sprint or explosive sprint finale
  if (
    (outcome.isBunchSprintFinish &&
      outcome.finishRank <= 10 &&
      (peakPctCp >= 1.65 || peakPctSprint >= 0.72)) ||
    (state.sprintEffortSeconds >= 8 && peakPctCp >= 1.95 && outcome.finishRank <= 15)
  ) {
    return 'maxSprintPower';
  }

  // 2. Heavy W' depletion / punchy attacks / aggressive breakaway
  if (
    state.wPrimeDepletedTotal >= 1.2 ||
    anaerobicShare >= 0.22 ||
    (breakawayShare >= 0.25 && anaerobicShare >= 0.12)
  ) {
    return 'wPrimeJoules';
  }

  // 3. High sustained threshold / mountain tempo
  if (thresholdShare >= 0.28 || thresholdShare >= draftShare * 0.55) {
    return 'criticalPower';
  }

  // 4. High peloton drafting efficiency
  if (draftShare >= 0.55) {
    return 'personalCda';
  }

  return 'criticalPower';
}

function computeFinishResultPoints(finishRank: number, fieldSize: number): number {
  if (finishRank === 1) return 85;
  if (finishRank === 2) return 72;
  if (finishRank === 3) return 64;
  if (finishRank <= 5) return 54;
  if (finishRank <= 10) return 40;
  if (finishRank <= 20) return 22;
  const pct = finishRank / Math.max(1, fieldSize);
  return pct <= 0.5 ? 10 : 0;
}

function computeBaseReputationFromResult(
  finishRank: number,
  expectedRank: number,
  competitionMultiplier: CompetitionMultiplier
): number {
  const mult = REP_COMPETITION_MULTIPLIER[competitionMultiplier];
  const overperf = expectedRank - finishRank;

  let base = 0;
  if (finishRank === 1) base = 12;
  else if (finishRank <= 3) base = 10;
  else if (finishRank <= 5) base = 9;
  else if (finishRank <= 10) base = 6;
  else if (finishRank <= 20) base = 2;

  const overperfBonus =
    overperf > 0 ? Math.min(5, overperf * 0.35) : Math.max(-3, overperf * 0.15);
  return Math.round(Math.max(0, base + overperfBonus) * mult);
}

export function gradeRaceExecution(
  state: DsExecutionTrackerState,
  outcome: RaceExecutionOutcome
): RaceExecutionGradeResult {
  const safeField = Math.max(1, Math.round(outcome.fieldSize));
  const finishRank = clamp(Math.round(outcome.finishRank), 1, safeField);
  const bannerPoints = Math.max(0, outcome.bannerPointsCollected ?? 0);
  const expectedRank =
    outcome.expectedRank !== undefined
      ? clamp(Math.round(outcome.expectedRank), 1, safeField)
      : computeExpectedRank({
          preRaceRatingRank:
            outcome.preRaceRatingRank ?? Math.round(safeField * 0.35),
          fieldSize: safeField,
          courseFitAdjustment: outcome.courseFitAdjustment,
        });

  const primaryEffortStat = inferPrimaryEffortStat(state, {
    finishRank,
    isBunchSprintFinish: outcome.isBunchSprintFinish,
  });

  const directiveCompliance =
    state.directiveWindowSeconds > 0
      ? clamp(state.directiveCompliantSeconds / state.directiveWindowSeconds, 0, 1)
      : null;

  const debriefNotes: string[] = [];

  // -------------------------------------------------------------------------
  // PATH A: Leader / Co-Leader Evaluation
  // -------------------------------------------------------------------------
  if (isLeaderRole(state.role)) {
    const overperformance = expectedRank - finishRank;
    const compliance = directiveCompliance ?? 0.85;

    let milestoneScore = 0;
    if (finishRank === 1) milestoneScore = 24;
    else if (finishRank <= 3) milestoneScore = 16;
    else if (finishRank <= 5) milestoneScore = 11;
    else if (finishRank <= 10) milestoneScore = 6;

    const orderAdjust = directiveCompliance !== null ? (compliance - 0.7) * 14 : 0;
    const bannerScore = Math.min(10, bannerPoints * 1.0);
    const totalScore =
      64 + overperformance * 2.4 + milestoneScore + bannerScore + orderAdjust;

    const dsGrade = scoreToDsGrade(totalScore);
    const rawTrust =
      dsGrade === 'S'
        ? 11
        : dsGrade === 'A'
          ? 7
          : dsGrade === 'B'
            ? 3
            : dsGrade === 'C'
              ? -3
              : -9;
    const dsTrustDelta = clamp(Math.round(rawTrust), DS_TRUST_MIN_DELTA, DS_TRUST_MAX_DELTA);

    const baseResultBonus = computeFinishResultPoints(finishRank, safeField);
    const overperfBonus = overperformance > 0 ? Math.min(40, overperformance * 2.5) : 0;
    const resultBonus = clamp(
      Math.round(baseResultBonus + overperfBonus + Math.min(20, bannerPoints * 1.5)),
      0,
      120
    );

    const reputationDelta = computeBaseReputationFromResult(
      finishRank,
      expectedRank,
      outcome.competitionMultiplier
    );

    const roleTag: LeaderStageJob | string =
      state.role === 'leader' ? 'L1' : state.role === 'secondary-leader' ? 'L2' : 'L3';
    if (overperformance >= 5) {
      debriefNotes.push(
        `Massive overperformance as ${roleTag}: finished #${finishRank} vs #${expectedRank} expected`
      );
    } else if (finishRank <= 3) {
      debriefNotes.push(`Delivered a clinical podium (#${finishRank}) leading the squad as ${roleTag}`);
    } else if (overperformance <= -8) {
      debriefNotes.push(
        `Missed expectations as ${roleTag}: finished #${finishRank} against #${expectedRank} target`
      );
    } else {
      debriefNotes.push(`Solid ${roleTag} ride, finishing #${finishRank} (expected #${expectedRank})`);
    }

    if (bannerPoints > 0) {
      debriefNotes.push(`Banked ${bannerPoints} intermediate Sprint/KOM banner points`);
    } else if (directiveCompliance !== null) {
      debriefNotes.push(
        `Followed team tactical calls at ${Math.round(compliance * 100)}% compliance`
      );
    } else {
      debriefNotes.push(`Primary training carryover: ${primaryEffortStat}`);
    }

    const raceReward = calculateRaceReward({
      dsGrade,
      competitionMultiplier: outcome.competitionMultiplier,
      resultBonus,
      primaryEffortStat,
      ...(outcome.trainingFocus ? { trainingFocus: outcome.trainingFocus } : {}),
    });

    return {
      dsGrade,
      dsTrustDelta,
      reputationDelta,
      resultBonus,
      primaryEffortStat,
      raceReward,
      debriefNotes: debriefNotes.slice(0, 3),
      compliancePct: Math.round(compliance * 100),
      expectedRank,
      freeRoleUnlocked: false,
      leaderDelivered: null,
    };
  }

  // -------------------------------------------------------------------------
  // PATH B: Domestique — Earned Free Role (Protected Leader Cracked)
  // -------------------------------------------------------------------------
  const targetRank = outcome.protectedLeaderTargetRank ?? 10;
  const leaderDelivered =
    outcome.protectedLeaderFinishRank !== undefined
      ? outcome.protectedLeaderFinishRank <= targetRank
      : null;

  const protectCompliance =
    state.protectWindowSeconds > 0
      ? clamp(state.protectScore / 100, 0, 1)
      : null;

  if (state.freeRoleUnlocked) {
    const preCrackLoyalty = protectCompliance ?? directiveCompliance ?? 0.85;
    const overperformance = expectedRank - finishRank;

    const cappedOverperf =
      overperformance > 0 ? Math.min(20, overperformance * 0.9) : Math.max(-15, overperformance * 0.8);
    let finishScore = 50 + cappedOverperf;
    if (finishRank === 1) finishScore += 32;
    else if (finishRank <= 3) finishScore += 24;
    else if (finishRank <= 10) finishScore += 16;
    else if (finishRank <= 20) finishScore += 6;

    const combinedScore = preCrackLoyalty * 28 + finishScore * 0.72 + Math.min(8, bannerPoints * 0.8);
    const dsGrade = scoreToDsGrade(combinedScore);

    // Zero penalty for leaving a cracked leader; reward salvaging a team result
    const dsTrustDelta = clamp(
      Math.max(
        0,
        Math.round(
          preCrackLoyalty * 4 + (finishRank <= 10 ? 4 : finishRank <= 20 ? 2 : 0)
        )
      ),
      0,
      DS_TRUST_MAX_DELTA
    );

    const resultBonus = clamp(
      Math.round(
        computeFinishResultPoints(finishRank, safeField) +
          Math.max(0, overperformance * 1.5) +
          Math.min(15, bannerPoints)
      ),
      0,
      120
    );

    const reputationDelta = computeBaseReputationFromResult(
      finishRank,
      expectedRank,
      outcome.competitionMultiplier
    );

    debriefNotes.push(
      `${state.protectedLeaderLabel} cracked late — Free Role unlocked with zero loyalty penalty`
    );
    debriefNotes.push(
      `Stepped up to salvage #${finishRank} for the team (pre-crack shield ${Math.round(preCrackLoyalty * 100)}%)`
    );

    const raceReward = calculateRaceReward({
      dsGrade,
      competitionMultiplier: outcome.competitionMultiplier,
      resultBonus,
      primaryEffortStat,
      ...(outcome.trainingFocus ? { trainingFocus: outcome.trainingFocus } : {}),
    });

    return {
      dsGrade,
      dsTrustDelta,
      reputationDelta,
      resultBonus,
      primaryEffortStat,
      raceReward,
      debriefNotes: debriefNotes.slice(0, 3),
      compliancePct: Math.round(preCrackLoyalty * 100),
      expectedRank,
      freeRoleUnlocked: true,
      leaderDelivered,
    };
  }

  // -------------------------------------------------------------------------
  // PATH C: Domestique — Continuous Compliance Meter + Leader Delivery + Result
  // -------------------------------------------------------------------------
  let jobCompliance = directiveCompliance ?? 0.75;
  let jobSummaryNote = '';

  if (isProtectStageJob(state.stageJob)) {
    jobCompliance = protectCompliance ?? directiveCompliance ?? 0.7;
    jobSummaryNote = `Shielded ${state.protectedLeaderLabel} for ${Math.round(jobCompliance * 100)}% of the race`;
  } else if (state.stageJob === 'lead-out') {
    const windowRatio =
      state.leadOutWindowSeconds > 0
        ? clamp(state.leadOutCompliantSeconds / state.leadOutWindowSeconds, 0, 1)
        : 0;
    const deliveryComponent = state.leadOutDeliveredFinal500m ? 1.0 : 0.0;
    jobCompliance = windowRatio * 0.6 + deliveryComponent * 0.4;
    jobSummaryNote = state.leadOutDeliveredFinal500m
      ? `Delivered ${state.protectedLeaderLabel} into the final 500 m top 10 (${Math.round(windowRatio * 100)}% final 3 km control)`
      : `Held final-3 km lead-out position ${Math.round(windowRatio * 100)}% of the window`;
  } else if (state.stageJob === 'breakaway') {
    const timeTarget = Math.max(60, state.totalRaceSeconds * 0.35);
    const timeRatio = clamp(state.breakawaySeconds / timeTarget, 0, 1);
    const bannerRatio = clamp(bannerPoints / 10, 0, 1);
    jobCompliance = timeRatio * 0.75 + bannerRatio * 0.25;
    jobSummaryNote = `Spent ${Math.round(state.breakawaySeconds / 60)} min in the breakaway (${bannerPoints} banner pts)`;
  } else {
    jobSummaryNote = `Executed ${state.stageJob} orders at ${Math.round(jobCompliance * 100)}% compliance`;
  }

  const effectiveDirectiveCompliance = directiveCompliance ?? jobCompliance;
  const combinedCompliance = jobCompliance * 0.65 + effectiveDirectiveCompliance * 0.35;

  // Leader delivery bonus
  let deliveryScore = 0;
  let deliveryResultBonus = 0;
  if (outcome.protectedLeaderFinishRank !== undefined) {
    const lr = outcome.protectedLeaderFinishRank;
    if (lr <= 3) {
      deliveryScore = 18;
      deliveryResultBonus = 55;
      debriefNotes.push(
        `Leader Delivery Bonus: ${state.protectedLeaderLabel} finished on the podium (#${lr})`
      );
    } else if (lr <= 5) {
      deliveryScore = 14;
      deliveryResultBonus = 40;
      debriefNotes.push(
        `Leader Delivery Bonus: ${state.protectedLeaderLabel} secured top-5 (#${lr})`
      );
    } else if (lr <= targetRank) {
      deliveryScore = 10;
      deliveryResultBonus = 28;
      debriefNotes.push(
        `Delivered ${state.protectedLeaderLabel} inside target rank (#${lr}/${targetRank})`
      );
    } else {
      deliveryScore = -6;
      deliveryResultBonus = 0;
      debriefNotes.push(
        `${state.protectedLeaderLabel} missed target rank (#${lr} vs top-${targetRank})`
      );
    }
  }

  const personalFinishBonus =
    finishRank === 1
      ? 36
      : finishRank <= 3
        ? 26
        : finishRank <= 5
          ? 14
          : finishRank <= 10
            ? 8
            : finishRank <= 20
              ? 3
              : 0;
  const bannerScore = Math.min(8, bannerPoints * 0.8);

  const executionScore =
    combinedCompliance * 78 + deliveryScore + bannerScore + personalFinishBonus;

  const dsGrade = scoreToDsGrade(executionScore);
  const rawTrust = Math.round(
    (combinedCompliance - 0.55) * 20 +
      (deliveryScore > 0 ? 3 : deliveryScore < 0 ? -2 : 0)
  );
  const finishTrustSoftener = finishRank === 1 ? 4 : finishRank <= 3 ? 2 : 0;
  const dsTrustDelta = clamp(
    combinedCompliance < 0.45
      ? Math.min(0, rawTrust + finishTrustSoftener)
      : rawTrust,
    DS_TRUST_MIN_DELTA,
    DS_TRUST_MAX_DELTA
  );
  const reputationDelta = computeBaseReputationFromResult(
    finishRank,
    expectedRank,
    outcome.competitionMultiplier
  );
  const finishPoints = computeFinishResultPoints(finishRank, safeField);
  const resultBonus = clamp(
    Math.round(
      Math.max(
        deliveryResultBonus * combinedCompliance + finishPoints * 0.65,
        finishPoints * 0.85
      ) + Math.min(20, bannerPoints * 1.5)
    ),
    0,
    120
  );

  // Put job summary at top of debrief
  debriefNotes.unshift(jobSummaryNote);
  if (finishRank <= 3 && combinedCompliance < 0.55) {
    debriefNotes.unshift(
      `Opportunistic #${finishRank} finish offset low order compliance (${Math.round(combinedCompliance * 100)}%)`
    );
  }

  const raceReward = calculateRaceReward({
    dsGrade,
    competitionMultiplier: outcome.competitionMultiplier,
    resultBonus,
    primaryEffortStat,
    ...(outcome.trainingFocus ? { trainingFocus: outcome.trainingFocus } : {}),
  });

  return {
    dsGrade,
    dsTrustDelta,
    reputationDelta,
    resultBonus,
    primaryEffortStat,
    raceReward,
    debriefNotes: debriefNotes.slice(0, 3),
    compliancePct: Math.round(combinedCompliance * 100),
    expectedRank,
    freeRoleUnlocked: false,
    leaderDelivered,
  };
}
