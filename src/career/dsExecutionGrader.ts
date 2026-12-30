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

export const DOMESTIQUE_INITIAL_SCORE = 75;
export const PROTECT_MAX_GAP_METERS = 5.0;
export const PROTECT_GAIN_MAX_GAP_METERS = 5.0;
export const PROTECT_STEADY_MAX_GAP_METERS = 10.0;
export const PROTECT_DESCENT_GRADE_START_PCT = -2.0;
export const PROTECT_DESCENT_GRADE_FULL_PCT = -6.0;
export const PROTECT_DESCENT_GAIN_BASE_GAP_METERS = 10.0;
export const PROTECT_DESCENT_GAIN_MAX_GAP_METERS = 15.0;
export const PROTECT_DESCENT_STEADY_BASE_GAP_METERS = 22.0;
export const PROTECT_DESCENT_STEADY_MAX_GAP_METERS = 35.0;
export const PROTECT_SHIELD_AHEAD_MAX_GAP_METERS = 10.0;
export const PROTECT_INITIAL_SCORE = DOMESTIQUE_INITIAL_SCORE;
export const PROTECT_DRAFT_SHIELD_RATE_PER_MIN = 4.0;
export const PROTECT_ESCORT_RATE_PER_MIN = 2.0;
export const PROTECT_STEADY_RATE_PER_MIN = 0.0;
export const PROTECT_DECAY_RATE_PER_MIN = -4.0;
export const DOMESTIQUE_ORDER_GRACE_SECONDS = 15;
export const LEAD_OUT_WINDOW_KM = 3.0;
export const LEAD_OUT_DELIVERY_KM = 0.5;
export const LEAD_OUT_DELIVERY_MAX_RANK = 10;
export const DS_TRUST_MIN_DELTA = -18;
export const DS_TRUST_MAX_DELTA = 12;
export const OVERTIME_FLEX_XP_MAX_BASE = 60;
export const OVERTIME_TRUST_TIER1_SEC = 45;
export const OVERTIME_TRUST_TIER2_SEC = 120;
export const OVERTIME_TRUST_TIER3_SEC = 240;

export type DsMeterTrend = 'fast-up' | 'up' | 'steady' | 'down';

export type DomestiqueCommandFamily =
  | 'neutral'
  | 'recover'
  | 'hold-g1'
  | 'wait-leader'
  | 'bridge-leader'
  | 'control'
  | 'chase'
  | 'train'
  | 'breakaway'
  | 'mark-rival'
  | 'win'
  | 'own-result'
  | 'protect';

export type ProtectedLeaderRole = Exclude<StageRaceTeamRole, 'domestique'>;

export type ActiveDsOrderSnapshot = Pick<
  DomestiqueDsOrder,
  'id' | 'targetRole' | 'showWattMeter' | 'targetWatts' | 'pctCp' | 'urgency'
> & {
  urgency?: DomestiqueOrderUrgency;
  targetLeaderId?: string;
  isPivot?: boolean;
};

export interface DsExecutionTrackerConfig {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  referenceCpWatts: number;
  referenceMaxSprintWatts?: number;
  protectedLeaderId?: string;
  protectedLeaderRole?: ProtectedLeaderRole;
  protectedLeaderLabel?: string;
  protectedLeaderTargetRank?: number;
  protectedLeaderGoalLabel?: string;
  releaseDistanceKm?: number | null;
  releaseLandmarkLabel?: string;
  releaseShortLabel?: string;
}

export interface DsExecutionTickSample {
  powerWatts: number;
  distanceRemainingKm: number;
  distanceCompletedKm?: number;
  wPrimeFraction?: number;            // 0..1 remaining W'
  draftEfficiency?: number;           // 0..1
  gradePct?: number;
  isNeutralized?: boolean;
  activeTeamOrder?: TeamOrder;
  activeDsOrder?: ActiveDsOrderSnapshot | null;
  activeTrainMode?: SprintTrainMode | null;
  inTrain?: boolean;
  trainSlotIndex?: number | null;     // 0-based slot in active train (0 = piloting)
  isPeelingOffTrain?: boolean;
  inBreakaway?: boolean;
  isAttackingOrOffFront?: boolean;
  isFrontOfGroupPuller?: boolean;     // #1 front pulling position in current group
  inFrontPullingQueue?: boolean;      // Inside front working line (~12-15m) or rotating off
  gapToProtectedLeaderMeters?: number;
  aheadOfProtectedLeader?: boolean;
  inSameGroupAsProtectedLeader?: boolean;
  protectedLeaderInPlayerDraft?: boolean;
  isPilotingLeader?: boolean;
  protectedLeaderActive?: boolean;
  protectedLeaderCracked?: boolean;
  protectedLeaderRank?: number;
  gapToMarkedRivalMeters?: number;
  gapToBreakawayMeters?: number;
  gapToNextGroupMeters?: number;
}

export interface DsExecutionTrackerState {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  referenceCpWatts: number;
  referenceMaxSprintWatts: number;
  protectedLeaderId: string | null;
  protectedLeaderRole: ProtectedLeaderRole;
  protectedLeaderLabel: string;
  protectedLeaderTargetRank: number;
  protectedLeaderGoalLabel: string;
  // Course-aware Domestique Release Point & Overtime Bonus
  releaseDistanceKm: number | null;
  releaseLandmarkLabel: string;
  releaseShortLabel: string;
  dutyReleased: boolean;
  lockedDomestiqueScore: number | null;
  overtimeActiveSeconds: number;
  overtimeBonusFlexXp: number;
  overtimeTrustBonus: number;
  overtimeCurrentlyEarning: boolean;
  lastDistanceCompletedKm: number;
  totalRaceSeconds: number;
  // Unified domestique points-per-minute meter (0..100, initial 75)
  domestiqueScore: number;
  // Legacy mirror kept equal to domestiqueScore for backward compatibility
  protectScore: number;
  lastActiveCommandId: string | null;
  lastOrderFamily: DomestiqueCommandFamily | null;
  orderGraceRemainingSeconds: number;
  orderGracePenaltyBlocked: boolean;
  lastMeterRatePerMin: number;
  lastMeterTrend: DsMeterTrend;
  lastMeterReason: string;
  // Diagnostic windows
  protectWindowSeconds: number;
  protectCompliantSeconds: number;
  leadOutWindowSeconds: number;
  leadOutCompliantSeconds: number;
  leadOutDeliveredFinal500m: boolean;
  breakawayWindowSeconds: number;
  breakawaySeconds: number;
  // Live radio directives & trains (used by Leader role & diagnostics)
  directiveWindowSeconds: number;
  directiveCompliantSeconds: number;
  // Dynamic Earned Free Role (when protected leader cracks late)
  freeRoleUnlocked: boolean;
  // Smoothed 2.0s EMA derivative telemetry (JSON-serializable primitives only)
  emaWPrimeDeltaPerSec: number;
  lastGapToLeaderMeters: number | null;
  emaGapToLeaderDeltaMps: number;
  lastGapToMarkedRivalMeters: number | null;
  emaGapToMarkedRivalDeltaMps: number;
  lastGapToBreakawayMeters: number | null;
  emaGapToBreakDeltaMps: number;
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
  protectedLeaderTargetRank: number;
  dutyReleased: boolean;
  lockedScorePct: number | null;
  overtimeBonusFlexXp: number;
  overtimeTrustBonus: number;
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

export interface EffectiveProtectGapThresholds {
  gainMaxGapM: number;
  steadyMaxGapM: number;
  isDescentWidened: boolean;
}

/**
 * Computes acceptable protected-leader gap tolerances as a function of road grade.
 * - Flat/climbing (> -2.0%): standard 5m gain / 10m steady bands.
 * - Descents (<= -2.0%): smoothly widens gain (10m..15m) and steady hold (22m..35m)
 *   as downhill gradient steepens toward -6.0%, without pausing penalties outside the band.
 */
export function getEffectiveProtectGapThresholds(
  gradePct?: number
): EffectiveProtectGapThresholds {
  if (
    gradePct === undefined ||
    !Number.isFinite(gradePct) ||
    gradePct > PROTECT_DESCENT_GRADE_START_PCT
  ) {
    return {
      gainMaxGapM: PROTECT_GAIN_MAX_GAP_METERS,
      steadyMaxGapM: PROTECT_STEADY_MAX_GAP_METERS,
      isDescentWidened: false,
    };
  }
  const span = Math.max(0.5, PROTECT_DESCENT_GRADE_START_PCT - PROTECT_DESCENT_GRADE_FULL_PCT);
  const t = clamp((PROTECT_DESCENT_GRADE_START_PCT - gradePct) / span, 0, 1);
  return {
    gainMaxGapM:
      PROTECT_DESCENT_GAIN_BASE_GAP_METERS +
      (PROTECT_DESCENT_GAIN_MAX_GAP_METERS - PROTECT_DESCENT_GAIN_BASE_GAP_METERS) * t,
    steadyMaxGapM:
      PROTECT_DESCENT_STEADY_BASE_GAP_METERS +
      (PROTECT_DESCENT_STEADY_MAX_GAP_METERS - PROTECT_DESCENT_STEADY_BASE_GAP_METERS) * t,
    isDescentWidened: true,
  };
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
  const protectedLeaderId =
    typeof config.protectedLeaderId === 'string' && config.protectedLeaderId.trim().length > 0
      ? config.protectedLeaderId
      : null;

  const protectedLeaderTargetRank =
    typeof config.protectedLeaderTargetRank === 'number' &&
    Number.isFinite(config.protectedLeaderTargetRank) &&
    config.protectedLeaderTargetRank >= 1
      ? Math.round(config.protectedLeaderTargetRank)
      : 10;
  const protectedLeaderGoalLabel =
    typeof config.protectedLeaderGoalLabel === 'string' &&
    config.protectedLeaderGoalLabel.trim().length > 0
      ? config.protectedLeaderGoalLabel.trim()
      : `Top ${protectedLeaderTargetRank}`;
  const releaseDistanceKm =
    typeof config.releaseDistanceKm === 'number' &&
    Number.isFinite(config.releaseDistanceKm) &&
    config.releaseDistanceKm > 0
      ? config.releaseDistanceKm
      : null;

  return {
    role: config.role,
    stageJob: config.stageJob,
    referenceCpWatts: refCp,
    referenceMaxSprintWatts: Math.max(
      refCp * 1.8,
      config.referenceMaxSprintWatts ?? refCp * 2.8
    ),
    protectedLeaderId,
    protectedLeaderRole,
    protectedLeaderLabel,
    protectedLeaderTargetRank,
    protectedLeaderGoalLabel,
    releaseDistanceKm,
    releaseLandmarkLabel:
      typeof config.releaseLandmarkLabel === 'string' ? config.releaseLandmarkLabel.trim() : '',
    releaseShortLabel:
      typeof config.releaseShortLabel === 'string' ? config.releaseShortLabel.trim() : '',
    dutyReleased: false,
    lockedDomestiqueScore: null,
    overtimeActiveSeconds: 0,
    overtimeBonusFlexXp: 0,
    overtimeTrustBonus: 0,
    overtimeCurrentlyEarning: false,
    lastDistanceCompletedKm: 0,
    totalRaceSeconds: 0,
    domestiqueScore: DOMESTIQUE_INITIAL_SCORE,
    protectScore: DOMESTIQUE_INITIAL_SCORE,
    lastActiveCommandId: null,
    lastOrderFamily: null,
    orderGraceRemainingSeconds: 0,
    orderGracePenaltyBlocked: false,
    lastMeterRatePerMin: 0,
    lastMeterTrend: 'steady',
    lastMeterReason: '',
    protectWindowSeconds: 0,
    protectCompliantSeconds: 0,
    leadOutWindowSeconds: 0,
    leadOutCompliantSeconds: 0,
    leadOutDeliveredFinal500m: false,
    breakawayWindowSeconds: 0,
    breakawaySeconds: 0,
    directiveWindowSeconds: 0,
    directiveCompliantSeconds: 0,
    freeRoleUnlocked: false,
    emaWPrimeDeltaPerSec: 0,
    lastGapToLeaderMeters: null,
    emaGapToLeaderDeltaMps: 0,
    lastGapToMarkedRivalMeters: null,
    emaGapToMarkedRivalDeltaMps: 0,
    lastGapToBreakawayMeters: null,
    emaGapToBreakDeltaMps: 0,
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
 * migrating legacy `protectScore`-only saves to `domestiqueScore` and stripping
 * legacy Go Rogue properties (`wentRogue`, `rogueSeconds`, `rogueContextOrder`).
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
  const optNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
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
      : DOMESTIQUE_INITIAL_SCORE;
  const domestiqueScore = clamp(
    num(r.domestiqueScore, num(r.protectScore, fallbackProtectScore)),
    0,
    100
  );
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
    protectedLeaderId:
      typeof r.protectedLeaderId === 'string' && r.protectedLeaderId.trim().length > 0
        ? r.protectedLeaderId
        : null,
    protectedLeaderRole,
    protectedLeaderLabel:
      typeof r.protectedLeaderLabel === 'string' && r.protectedLeaderLabel.trim().length > 0
        ? r.protectedLeaderLabel
        : defaultLeaderLabel(protectedLeaderRole),
    protectedLeaderTargetRank: Math.max(1, Math.round(num(r.protectedLeaderTargetRank, 10))),
    protectedLeaderGoalLabel:
      typeof r.protectedLeaderGoalLabel === 'string' && r.protectedLeaderGoalLabel.trim().length > 0
        ? r.protectedLeaderGoalLabel.trim()
        : `Top ${Math.max(1, Math.round(num(r.protectedLeaderTargetRank, 10)))}`,
    releaseDistanceKm:
      typeof r.releaseDistanceKm === 'number' &&
      Number.isFinite(r.releaseDistanceKm) &&
      r.releaseDistanceKm > 0
        ? r.releaseDistanceKm
        : null,
    releaseLandmarkLabel:
      typeof r.releaseLandmarkLabel === 'string' ? r.releaseLandmarkLabel : '',
    releaseShortLabel:
      typeof r.releaseShortLabel === 'string' ? r.releaseShortLabel : '',
    dutyReleased: bool(r.dutyReleased),
    lockedDomestiqueScore:
      typeof r.lockedDomestiqueScore === 'number' && Number.isFinite(r.lockedDomestiqueScore)
        ? clamp(r.lockedDomestiqueScore, 0, 100)
        : null,
    overtimeActiveSeconds: Math.max(0, num(r.overtimeActiveSeconds, 0)),
    overtimeBonusFlexXp: clamp(num(r.overtimeBonusFlexXp, 0), 0, OVERTIME_FLEX_XP_MAX_BASE),
    overtimeTrustBonus: clamp(Math.round(num(r.overtimeTrustBonus, 0)), 0, 3),
    overtimeCurrentlyEarning: bool(r.overtimeCurrentlyEarning),
    lastDistanceCompletedKm: Math.max(0, num(r.lastDistanceCompletedKm, 0)),
    totalRaceSeconds: Math.max(0, num(r.totalRaceSeconds)),
    domestiqueScore,
    protectScore: domestiqueScore,
    lastActiveCommandId:
      typeof r.lastActiveCommandId === 'string' && r.lastActiveCommandId.trim().length > 0
        ? r.lastActiveCommandId
        : null,
    lastOrderFamily: isDomestiqueCommandFamily(r.lastOrderFamily) ? r.lastOrderFamily : null,
    orderGraceRemainingSeconds: clamp(
      num(r.orderGraceRemainingSeconds, 0),
      0,
      DOMESTIQUE_ORDER_GRACE_SECONDS
    ),
    orderGracePenaltyBlocked: bool(r.orderGracePenaltyBlocked),
    lastMeterRatePerMin: num(r.lastMeterRatePerMin, 0),
    lastMeterTrend,
    lastMeterReason: typeof r.lastMeterReason === 'string' ? r.lastMeterReason : '',
    protectWindowSeconds,
    protectCompliantSeconds,
    leadOutWindowSeconds: Math.max(0, num(r.leadOutWindowSeconds)),
    leadOutCompliantSeconds: Math.max(0, num(r.leadOutCompliantSeconds)),
    leadOutDeliveredFinal500m: bool(r.leadOutDeliveredFinal500m),
    breakawayWindowSeconds: Math.max(0, num(r.breakawayWindowSeconds)),
    breakawaySeconds: Math.max(0, num(r.breakawaySeconds)),
    directiveWindowSeconds: Math.max(0, num(r.directiveWindowSeconds)),
    directiveCompliantSeconds: Math.max(0, num(r.directiveCompliantSeconds)),
    freeRoleUnlocked: bool(r.freeRoleUnlocked),
    emaWPrimeDeltaPerSec: num(r.emaWPrimeDeltaPerSec, 0),
    lastGapToLeaderMeters: optNum(r.lastGapToLeaderMeters),
    emaGapToLeaderDeltaMps: num(r.emaGapToLeaderDeltaMps, 0),
    lastGapToMarkedRivalMeters: optNum(r.lastGapToMarkedRivalMeters),
    emaGapToMarkedRivalDeltaMps: num(r.emaGapToMarkedRivalDeltaMps, 0),
    lastGapToBreakawayMeters: optNum(r.lastGapToBreakawayMeters),
    emaGapToBreakDeltaMps: num(r.emaGapToBreakDeltaMps, 0),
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

function rateToTrend(ratePerMin: number): DsMeterTrend {
  if (ratePerMin >= 4.0) return 'fast-up';
  if (ratePerMin > 0.05) return 'up';
  if (ratePerMin < -0.05) return 'down';
  return 'steady';
}

function updateEmaDerivative(
  prevEma: number,
  prevValue: number | null,
  nextValue: number | undefined,
  dtSeconds: number,
  tauSeconds = 2.0
): { nextValue: number | null; nextEma: number } {
  if (nextValue === undefined || !Number.isFinite(nextValue)) {
    return { nextValue: prevValue, nextEma: prevEma };
  }
  if (prevValue === null) {
    return { nextValue, nextEma: prevEma };
  }
  const inst = (nextValue - prevValue) / dtSeconds;
  const alpha = 1 - Math.exp(-dtSeconds / tauSeconds);
  return {
    nextValue,
    nextEma: prevEma + alpha * (inst - prevEma),
  };
}

const DOMESTIQUE_COMMAND_FAMILIES: ReadonlySet<string> = new Set<DomestiqueCommandFamily>([
  'neutral',
  'recover',
  'hold-g1',
  'wait-leader',
  'bridge-leader',
  'control',
  'chase',
  'train',
  'breakaway',
  'mark-rival',
  'win',
  'own-result',
  'protect',
]);

function isDomestiqueCommandFamily(v: unknown): v is DomestiqueCommandFamily {
  return typeof v === 'string' && DOMESTIQUE_COMMAND_FAMILIES.has(v);
}

export function resolveDomestiqueCommandFamily(
  state: Pick<DsExecutionTrackerState, 'stageJob'>,
  sample: Pick<
    DsExecutionTickSample,
    | 'activeDsOrder'
    | 'isNeutralized'
    | 'activeTeamOrder'
    | 'activeTrainMode'
    | 'inTrain'
    | 'isPeelingOffTrain'
  >
): DomestiqueCommandFamily {
  const orderId = sample.activeDsOrder?.id ?? null;

  if (
    orderId === 'neutral-rollout' ||
    sample.isNeutralized ||
    sample.activeTeamOrder === 'warmup'
  ) {
    return 'neutral';
  }
  if (
    orderId === 'bonk-recover' ||
    orderId === 'wprime-recover' ||
    orderId === 'breakaway-prep' ||
    orderId === 'win-finale-prep'
  ) {
    return 'recover';
  }
  if (orderId === 'second-half-hold-g1') {
    return 'hold-g1';
  }
  if (
    orderId === 'drop-back-protector' ||
    orderId === 'wait-35m-leader' ||
    orderId === 'pivot-wait-leader'
  ) {
    return 'wait-leader';
  }
  if (
    orderId === 'second-half-rescue-bridge' ||
    orderId === 'bridge-to-leader' ||
    orderId === 'pivot-bridge-leader'
  ) {
    return 'bridge-leader';
  }
  if (
    orderId === 'protect-controlling-pull' ||
    orderId === 'control-pull-front' ||
    orderId === 'control-mtn-tempo' ||
    orderId === 'control-gatekeep-pull' ||
    orderId === 'control-queue' ||
    orderId === 'control-rotating-off' ||
    orderId === 'chase-caught-settle'
  ) {
    return 'control';
  }
  if (
    orderId === 'chase-coalition-pull' ||
    orderId === 'chase-coalition-queue' ||
    orderId === 'chase-panic-pull' ||
    orderId === 'chase-panic-queue' ||
    orderId === 'chase-rotating-off'
  ) {
    return 'chase';
  }
  if (
    orderId === 'train-pilot' ||
    orderId === 'train-slot' ||
    orderId === 'train-peel-off' ||
    (orderId === null &&
      (sample.activeTrainMode != null || sample.inTrain || sample.isPeelingOffTrain))
  ) {
    return 'train';
  }
  if (
    orderId === 'breakaway-pull-escape' ||
    orderId === 'break-launch' ||
    orderId === 'break-bridge' ||
    orderId === 'breakaway-launch' ||
    orderId === 'breakaway-bridge' ||
    (orderId === null && state.stageJob === 'breakaway')
  ) {
    return 'breakaway';
  }
  if (
    orderId === 'mark-rival-attack' ||
    orderId === 'mark-rival-bridge' ||
    orderId === 'mark-rival-shadow' ||
    (orderId === null && (state.stageJob === 'mark-gc' || state.stageJob === 'mark-kom'))
  ) {
    return 'mark-rival';
  }
  if (
    orderId === 'win-conserve' ||
    orderId === 'win-finale-sprint' ||
    orderId === 'win-finale-bridge' ||
    orderId === 'win-finale-escape-pull' ||
    orderId === 'win-finale-attack'
  ) {
    return 'win';
  }
  if (
    orderId === 'own-result-draft' ||
    orderId === 'own-result-solo-pace' ||
    orderId === 'own-result-move-up' ||
    orderId === 'own-result-sprint'
  ) {
    return 'own-result';
  }
  if (orderId === 'pivot-escort-leader') {
    return 'protect';
  }
  return 'protect';
}

function evaluateUnifiedDomestiqueCommand(params: {
  state: DsExecutionTrackerState;
  sample: DsExecutionTickSample;
  pctCp: number;
  draftEfficiency: number;
  wPrimeFraction: number | null;
  gapToLeader: number | undefined;
  emaWPrimeDeltaPerSec: number;
  emaGapToLeaderDeltaMps: number;
  emaGapToMarkedRivalDeltaMps: number;
  emaGapToBreakDeltaMps: number;
}): { ratePerMin: number; reason: string } {
  const {
    state,
    sample,
    pctCp,
    draftEfficiency,
    wPrimeFraction,
    gapToLeader,
    emaWPrimeDeltaPerSec,
    emaGapToLeaderDeltaMps,
    emaGapToMarkedRivalDeltaMps,
    emaGapToBreakDeltaMps,
  } = params;

  const orderId = sample.activeDsOrder?.id ?? null;
  const leaderLabel = state.protectedLeaderLabel || 'L1';
  const sameGroup = sample.inSameGroupAsProtectedLeader ?? true;
  const isFront =
    sample.isFrontOfGroupPuller === true ||
    (sample.isFrontOfGroupPuller === undefined && draftEfficiency < 0.25 && pctCp >= 0.85);
  const inQueueForControl =
    sample.inFrontPullingQueue === true ||
    (sample.inFrontPullingQueue === undefined &&
      (orderId === 'control-queue' || orderId === 'control-rotating-off') &&
      draftEfficiency >= 0.2);
  const inQueueForChase =
    sample.inFrontPullingQueue === true ||
    (sample.inFrontPullingQueue === undefined &&
      (orderId === 'chase-coalition-queue' ||
        orderId === 'chase-panic-queue' ||
        orderId === 'chase-rotating-off') &&
      draftEfficiency >= 0.2);

  // 1. Neutral
  if (
    orderId === 'neutral-rollout' ||
    sample.isNeutralized ||
    sample.activeTeamOrder === 'warmup'
  ) {
    return { ratePerMin: 0.0, reason: 'NEUTRAL' };
  }

  // 2. W' Recovery
  if (
    orderId === 'bonk-recover' ||
    orderId === 'wprime-recover' ||
    orderId === 'breakaway-prep' ||
    orderId === 'win-finale-prep'
  ) {
    if (
      emaWPrimeDeltaPerSec > 0.0005 ||
      (wPrimeFraction !== null && wPrimeFraction >= 0.99 && pctCp <= 0.72)
    ) {
      return { ratePerMin: 1.0, reason: "RECHARGING W'" };
    }
    if (emaWPrimeDeltaPerSec < -0.0005) {
      return { ratePerMin: -2.0, reason: "BURNING W'" };
    }
    return { ratePerMin: 0.0, reason: "HOLDING W'" };
  }

  // 3. Hold Wheel (zero !sameGroup penalty)
  if (orderId === 'second-half-hold-g1') {
    if (draftEfficiency >= 0.25 && !sample.isAttackingOrOffFront) {
      return { ratePerMin: 1.0, reason: 'IN DRAFT' };
    }
    if (draftEfficiency >= 0.15 && !sample.isAttackingOrOffFront) {
      return { ratePerMin: 0.0, reason: 'GET DRAFT' };
    }
    return { ratePerMin: -1.0, reason: 'EXPOSED' };
  }

  // 4. Drop Back / Wait
  if (
    orderId === 'drop-back-protector' ||
    orderId === 'wait-35m-leader' ||
    orderId === 'pivot-wait-leader'
  ) {
    if (emaGapToLeaderDeltaMps <= 0.3) {
      return {
        ratePerMin: 0.0,
        reason: orderId === 'pivot-wait-leader' ? 'WAITING FOR TEAMMATE' : `WAITING FOR ${leaderLabel}`,
      };
    }
    return { ratePerMin: -2.0, reason: 'PULLING AWAY' };
  }

  // 5. Bridge Up to Leader (including pivot rescue)
  if (
    orderId === 'second-half-rescue-bridge' ||
    orderId === 'bridge-to-leader' ||
    orderId === 'pivot-bridge-leader'
  ) {
    if (emaGapToLeaderDeltaMps < -0.3) {
      return {
        ratePerMin: 2.0,
        reason: orderId === 'pivot-bridge-leader' ? 'RESCUE BRIDGE' : `CLOSING TO ${leaderLabel}`,
      };
    }
    if (emaGapToLeaderDeltaMps <= 0.3) {
      return { ratePerMin: 0.0, reason: 'HOLDING GAP' };
    }
    return {
      ratePerMin: -2.0,
      reason: orderId === 'pivot-bridge-leader' ? 'LOSING LEADER' : `LOSING ${leaderLabel}`,
    };
  }

  // 8. Control Paceline
  if (
    orderId === 'protect-controlling-pull' ||
    orderId === 'control-pull-front' ||
    orderId === 'control-mtn-tempo' ||
    orderId === 'control-gatekeep-pull' ||
    orderId === 'control-queue' ||
    orderId === 'control-rotating-off' ||
    orderId === 'chase-caught-settle'
  ) {
    if (isFront) return { ratePerMin: 8.0, reason: 'CONTROL #1' };
    if (inQueueForControl) return { ratePerMin: 4.0, reason: 'CONTROL LINE' };
    if (orderId === 'control-rotating-off') return { ratePerMin: 0.0, reason: 'ROTATING OFF' };
    return { ratePerMin: -4.0, reason: 'JOIN LINE' };
  }

  // 9. Chase Paceline
  if (
    orderId === 'chase-coalition-pull' ||
    orderId === 'chase-coalition-queue' ||
    orderId === 'chase-panic-pull' ||
    orderId === 'chase-panic-queue' ||
    orderId === 'chase-rotating-off'
  ) {
    if (isFront) return { ratePerMin: 10.0, reason: 'CHASE #1' };
    if (inQueueForChase) return { ratePerMin: 6.0, reason: 'CHASE LINE' };
    if (orderId === 'chase-rotating-off') return { ratePerMin: 0.0, reason: 'ROTATING OFF' };
    return { ratePerMin: -6.0, reason: 'JOIN CHASE' };
  }

  // 10. Sprint / Mountain Train
  if (
    orderId === 'train-pilot' ||
    orderId === 'train-slot' ||
    orderId === 'train-peel-off' ||
    (orderId === null &&
      (sample.activeTrainMode != null || sample.inTrain || sample.isPeelingOffTrain))
  ) {
    if (sample.isPeelingOffTrain || orderId === 'train-peel-off') {
      return { ratePerMin: 0.0, reason: 'PEELING OFF' };
    }
    if (
      sample.inTrain &&
      (sample.trainSlotIndex === 0 ||
        (sample.trainSlotIndex === undefined && orderId === 'train-pilot'))
    ) {
      return { ratePerMin: 12.0, reason: 'PILOTING' };
    }
    if (sample.inTrain) {
      return { ratePerMin: 6.0, reason: 'IN TRAIN' };
    }
    return { ratePerMin: -6.0, reason: 'JOIN TRAIN' };
  }

  // 11. Breakaway
  if (
    orderId === 'breakaway-pull-escape' ||
    (orderId === null && state.stageJob === 'breakaway' && sample.inBreakaway)
  ) {
    if (sample.inBreakaway && isFront) return { ratePerMin: 8.0, reason: 'BREAK PULL' };
    if (sample.inBreakaway) return { ratePerMin: 4.0, reason: 'IN BREAK' };
    return { ratePerMin: -4.0, reason: 'DROPPED' };
  }
  if (
    orderId === 'break-launch' ||
    orderId === 'break-bridge' ||
    orderId === 'breakaway-launch' ||
    orderId === 'breakaway-bridge' ||
    (orderId === null && state.stageJob === 'breakaway')
  ) {
    const isLaunch = orderId === 'break-launch' || orderId === 'breakaway-launch';
    if (
      sample.inBreakaway ||
      sample.isAttackingOrOffFront ||
      (sample.gapToBreakawayMeters !== undefined && emaGapToBreakDeltaMps < -0.3)
    ) {
      return {
        ratePerMin: 8.0,
        reason: sample.inBreakaway ? 'IN BREAK' : isLaunch ? 'OFF FRONT' : 'BRIDGING',
      };
    }
    if (
      pctCp >= 0.85 ||
      (sample.gapToBreakawayMeters !== undefined && emaGapToBreakDeltaMps <= 0.3)
    ) {
      return { ratePerMin: 0.0, reason: 'HOLDING' };
    }
    return { ratePerMin: -4.0, reason: 'ATTACK / BRIDGE' };
  }

  // 12. Mark Rival
  if (
    orderId === 'mark-rival-attack' ||
    orderId === 'mark-rival-bridge' ||
    orderId === 'mark-rival-shadow' ||
    (orderId === null && (state.stageJob === 'mark-gc' || state.stageJob === 'mark-kom'))
  ) {
    const gapRival = sample.gapToMarkedRivalMeters;
    if (gapRival === undefined) {
      if (draftEfficiency >= 0.25) return { ratePerMin: 2.0, reason: 'SHADOWING' };
      return { ratePerMin: -4.0, reason: 'RIVAL GONE' };
    }
    if (
      emaGapToMarkedRivalDeltaMps < -0.3 ||
      (orderId === 'mark-rival-attack' &&
        gapRival <= 8 &&
        (pctCp >= 1.0 || sample.isAttackingOrOffFront))
    ) {
      return { ratePerMin: 4.0, reason: 'MARKING' };
    }
    if (gapRival <= 10 && (orderId !== 'mark-rival-shadow' || draftEfficiency >= 0.2)) {
      return { ratePerMin: 2.0, reason: 'SHADOWING' };
    }
    if (gapRival <= 20) {
      return { ratePerMin: 0.0, reason: 'HOLD RIVAL' };
    }
    return { ratePerMin: -4.0, reason: 'RIVAL GONE' };
  }

  // 13. Go For Win
  if (orderId === 'win-conserve') {
    if (draftEfficiency >= 0.25 && !sample.isAttackingOrOffFront) {
      return { ratePerMin: 1.0, reason: 'CONSERVING' };
    }
    if (draftEfficiency >= 0.15 && !sample.isAttackingOrOffFront) {
      return { ratePerMin: 0.0, reason: 'GET DRAFT' };
    }
    return { ratePerMin: -1.0, reason: 'EXPOSED' };
  }
  if (
    orderId === 'win-finale-sprint' ||
    orderId === 'win-finale-bridge' ||
    orderId === 'win-finale-escape-pull' ||
    orderId === 'win-finale-attack'
  ) {
    if (
      sample.isAttackingOrOffFront ||
      sample.isFrontOfGroupPuller ||
      pctCp >= 1.05 ||
      (sample.gapToBreakawayMeters !== undefined && emaGapToBreakDeltaMps < -0.3)
    ) {
      return { ratePerMin: 4.0, reason: 'FINALE PUSH' };
    }
    if (pctCp >= 0.8 || draftEfficiency >= 0.25) {
      return { ratePerMin: 0.0, reason: 'HOLDING' };
    }
    return { ratePerMin: -2.0, reason: 'PASSIVE' };
  }

  // 14. Own Result (full credit after mid-stage pivot)
  if (orderId === 'own-result-sprint') {
    if (
      sample.isAttackingOrOffFront ||
      sample.isFrontOfGroupPuller ||
      pctCp >= 1.05
    ) {
      return { ratePerMin: 4.0, reason: 'OWN RESULT SPRINT' };
    }
    if (pctCp >= 0.80 || draftEfficiency >= 0.25) {
      return { ratePerMin: 0.0, reason: 'HOLDING' };
    }
    return { ratePerMin: -2.0, reason: 'PASSIVE' };
  }
  if (orderId === 'own-result-move-up') {
    if (
      sample.isAttackingOrOffFront ||
      pctCp >= 0.95 ||
      (sample.gapToBreakawayMeters !== undefined && emaGapToBreakDeltaMps < -0.3)
    ) {
      return { ratePerMin: 4.0, reason: 'CLOSING GROUP' };
    }
    if (pctCp >= 0.82 || (sample.gapToNextGroupMeters !== undefined && pctCp >= 0.78)) {
      return { ratePerMin: 2.0, reason: 'CHASING UP' };
    }
    if (draftEfficiency >= 0.25 || pctCp >= 0.68) {
      return { ratePerMin: 0.0, reason: 'HOLDING' };
    }
    return { ratePerMin: -2.0, reason: 'SOFT-PEDAL' };
  }
  if (orderId === 'own-result-solo-pace') {
    if (pctCp >= 0.72 && pctCp <= 1.12) {
      return { ratePerMin: 2.0, reason: 'SOLO TEMPO' };
    }
    if (pctCp >= 0.55 || draftEfficiency >= 0.25) {
      return { ratePerMin: 0.0, reason: 'PACING' };
    }
    return { ratePerMin: -1.5, reason: 'DRIFTING' };
  }
  if (orderId === 'own-result-draft') {
    if (
      (draftEfficiency >= 0.25 && !sample.isAttackingOrOffFront) ||
      (pctCp >= 0.78 && pctCp <= 1.08)
    ) {
      return { ratePerMin: 2.0, reason: 'OWN RESULT' };
    }
    if (draftEfficiency >= 0.15 || pctCp >= 0.60) {
      return { ratePerMin: 0.0, reason: 'HOLDING' };
    }
    return { ratePerMin: -1.5, reason: 'EXPOSED' };
  }

  // 6. Protect & Escort L1 (or pivoted dropped leader L2/L3; widened gap bands on descents)
  const { gainMaxGapM, steadyMaxGapM, isDescentWidened } = getEffectiveProtectGapThresholds(
    sample.gradePct
  );
  const gainLabelM = Math.round(gainMaxGapM);
  const steadyLabelM = Math.round(steadyMaxGapM);

  const leaderActivelyDrafted = Boolean(
    sample.aheadOfProtectedLeader &&
      sample.protectedLeaderInPlayerDraft &&
      gapToLeader !== undefined &&
      gapToLeader <= gainMaxGapM
  );
  const isPivotEscort = orderId === 'pivot-escort-leader';
  if (
    orderId === 'protect-escort' ||
    isPivotEscort ||
    (orderId === null && isProtectStageJob(state.stageJob) && !sample.inTrain)
  ) {
    if (!sameGroup) return { ratePerMin: -4.0, reason: 'SPLIT GROUP' };
    if (sample.isPilotingLeader && leaderActivelyDrafted) {
      return {
        ratePerMin: PROTECT_DRAFT_SHIELD_RATE_PER_MIN,
        reason: isPivotEscort ? 'PILOTING LEADER' : `PILOTING ${leaderLabel}`,
      };
    }
    if (
      (sample.isAttackingOrOffFront || sample.inBreakaway) &&
      (gapToLeader === undefined || gapToLeader > gainMaxGapM)
    ) {
      return { ratePerMin: -4.0, reason: 'OFF FRONT' };
    }
    if (gapToLeader === undefined || gapToLeader > steadyMaxGapM) {
      return {
        ratePerMin: -4.0,
        reason: isDescentWidened ? `GAP >${steadyLabelM}m (DH)` : 'GAP >10m',
      };
    }
    if (gapToLeader > gainMaxGapM) {
      return {
        ratePerMin: 0.0,
        reason: isDescentWidened ? `DH HOLD <=${steadyLabelM}m` : 'HOLD 5-10m',
      };
    }
    if (leaderActivelyDrafted) {
      return { ratePerMin: PROTECT_DRAFT_SHIELD_RATE_PER_MIN, reason: `${leaderLabel} IN DRAFT` };
    }
    return {
      ratePerMin: 2.0,
      reason: isDescentWidened ? `DH ESCORT <=${gainLabelM}m` : 'ESCORT <=5m',
    };
  }

  // 7. Default Escort
  if (!sameGroup) return { ratePerMin: -4.0, reason: 'SPLIT GROUP' };
  if (sample.isPilotingLeader && leaderActivelyDrafted) {
    return { ratePerMin: PROTECT_DRAFT_SHIELD_RATE_PER_MIN, reason: `PILOTING ${leaderLabel}` };
  }
  if (leaderActivelyDrafted) {
    return { ratePerMin: PROTECT_DRAFT_SHIELD_RATE_PER_MIN, reason: `${leaderLabel} IN DRAFT` };
  }
  if (gapToLeader !== undefined && gapToLeader <= steadyMaxGapM) {
    return {
      ratePerMin: 2.0,
      reason: isDescentWidened ? `DH NEAR ${leaderLabel}` : 'NEAR LEADER',
    };
  }
  return {
    ratePerMin: -4.0,
    reason: isDescentWidened ? `GAP >${steadyLabelM}m (DH)` : 'GAP >10m',
  };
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
      state.lastOrderFamily === 'neutral' &&
      state.orderGraceRemainingSeconds === 0 &&
      !state.orderGracePenaltyBlocked &&
      state.lastMeterRatePerMin === 0 &&
      state.lastMeterTrend === 'steady' &&
      state.lastMeterReason === 'NEUTRAL'
    ) {
      return state;
    }
    return {
      ...state,
      lastActiveCommandId: sample.activeDsOrder?.id ?? 'neutral-rollout',
      lastOrderFamily: 'neutral',
      orderGraceRemainingSeconds: 0,
      orderGracePenaltyBlocked: false,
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
    sample.gapToProtectedLeaderMeters !== undefined &&
    Number.isFinite(sample.gapToProtectedLeaderMeters)
      ? Math.abs(sample.gapToProtectedLeaderMeters)
      : undefined;

  // --- Telemetry accumulation for primaryEffortStat + 2.0s EMA derivatives ---
  const peakPowerWatts = Math.max(state.peakPowerWatts, powerWatts);
  const sprintEffortSeconds =
    state.sprintEffortSeconds + (pctCp >= 1.45 ? dtSeconds : 0);

  let wPrimeDepletedTotal = state.wPrimeDepletedTotal;
  const wPrimeEma = updateEmaDerivative(
    state.emaWPrimeDeltaPerSec,
    state.lastWPrimeFraction,
    sample.wPrimeFraction !== undefined && Number.isFinite(sample.wPrimeFraction)
      ? clamp(sample.wPrimeFraction, 0, 1)
      : undefined,
    dtSeconds
  );
  if (
    wPrimeEma.nextValue !== null &&
    state.lastWPrimeFraction !== null &&
    wPrimeEma.nextValue < state.lastWPrimeFraction
  ) {
    wPrimeDepletedTotal += state.lastWPrimeFraction - wPrimeEma.nextValue;
  }
  const lastWPrimeFraction = wPrimeEma.nextValue;
  const emaWPrimeDeltaPerSec = wPrimeEma.nextEma;

  const leaderGapEma = updateEmaDerivative(
    state.emaGapToLeaderDeltaMps,
    state.lastGapToLeaderMeters,
    gapToLeader,
    dtSeconds
  );
  const rivalGapEma = updateEmaDerivative(
    state.emaGapToMarkedRivalDeltaMps,
    state.lastGapToMarkedRivalMeters,
    sample.gapToMarkedRivalMeters !== undefined &&
      Number.isFinite(sample.gapToMarkedRivalMeters)
      ? Math.abs(sample.gapToMarkedRivalMeters)
      : undefined,
    dtSeconds
  );
  const breakGapEma = updateEmaDerivative(
    state.emaGapToBreakDeltaMps,
    state.lastGapToBreakawayMeters,
    sample.gapToBreakawayMeters !== undefined &&
      Number.isFinite(sample.gapToBreakawayMeters)
      ? Math.abs(sample.gapToBreakawayMeters)
      : undefined,
    dtSeconds
  );

  const anaerobicThisTick =
    pctCp >= 1.15 || (lastWPrimeFraction !== null && lastWPrimeFraction <= 0.65);
  const anaerobicSeconds = state.anaerobicSeconds + (anaerobicThisTick ? dtSeconds : 0);

  const thresholdClimbingThisTick =
    (pctCp >= 0.85 && pctCp < 1.15) || (gradePct >= 4.0 && pctCp >= 0.8);
  const thresholdClimbingSeconds =
    state.thresholdClimbingSeconds + (thresholdClimbingThisTick ? dtSeconds : 0);

  const highDraftThisTick = draftEfficiency >= 0.78 && pctCp < 0.85;
  const highDraftSeconds = state.highDraftSeconds + (highDraftThisTick ? dtSeconds : 0);

  const lastDistanceCompletedKm =
    sample.distanceCompletedKm !== undefined && Number.isFinite(sample.distanceCompletedKm)
      ? Math.max(0, sample.distanceCompletedKm)
      : state.lastDistanceCompletedKm;

  // --- Dynamic Earned Free Role & Domestique Release Point ---
  let dutyReleased = state.dutyReleased;
  let lockedDomestiqueScore = state.lockedDomestiqueScore;
  let overtimeActiveSeconds = state.overtimeActiveSeconds;
  let overtimeBonusFlexXp = state.overtimeBonusFlexXp;
  let overtimeTrustBonus = state.overtimeTrustBonus;
  let overtimeCurrentlyEarning = false;

  let freeRoleUnlocked = state.freeRoleUnlocked;
  if (
    state.role === 'domestique' &&
    !freeRoleUnlocked &&
    !dutyReleased &&
    sample.protectedLeaderCracked === true
  ) {
    freeRoleUnlocked = true;
  }

  // --- Unified Domestique Meter & Diagnostic Windows ---
  let domestiqueScore = state.domestiqueScore;
  let lastMeterRatePerMin = 0;
  let lastMeterTrend: DsMeterTrend = 'steady';
  let lastMeterReason = '';
  let protectWindowSeconds = state.protectWindowSeconds;
  let protectCompliantSeconds = state.protectCompliantSeconds;
  let leadOutWindowSeconds = state.leadOutWindowSeconds;
  let leadOutCompliantSeconds = state.leadOutCompliantSeconds;
  let leadOutDeliveredFinal500m = state.leadOutDeliveredFinal500m;
  let breakawayWindowSeconds = state.breakawayWindowSeconds;
  let breakawaySeconds = state.breakawaySeconds;

  const leaderActive = sample.protectedLeaderActive ?? true;
  const lastActiveCommandId = sample.activeDsOrder?.id ?? null;
  let lastOrderFamily: DomestiqueCommandFamily | null = state.lastOrderFamily;
  let orderGraceRemainingSeconds = 0;
  let orderGracePenaltyBlocked = false;

  if (state.role === 'domestique') {
    const currentFamily = resolveDomestiqueCommandFamily(state, sample);
    lastOrderFamily = currentFamily;

    if (
      !freeRoleUnlocked &&
      !dutyReleased &&
      state.releaseDistanceKm !== null &&
      lastDistanceCompletedKm >= state.releaseDistanceKm
    ) {
      dutyReleased = true;
      lockedDomestiqueScore = domestiqueScore;
    }

    if (freeRoleUnlocked) {
      lastMeterRatePerMin = 0;
      lastMeterTrend = 'steady';
      lastMeterReason = 'FREE ROLE';
      orderGraceRemainingSeconds = 0;
      orderGracePenaltyBlocked = false;
    } else if (dutyReleased) {
      // Score is permanently locked at the release point — zero late-race point bleed.
      domestiqueScore = lockedDomestiqueScore ?? domestiqueScore;
      orderGraceRemainingSeconds = 0;
      orderGracePenaltyBlocked = false;

      const activePivotOrder =
        sample.activeDsOrder?.isPivot === true ||
        currentFamily === 'own-result' ||
        (sample.activeDsOrder?.id != null && sample.activeDsOrder.id.startsWith('pivot-'));
      const sameGroupForOvertime =
        sample.inSameGroupAsProtectedLeader === true || activePivotOrder;
      if (sameGroupForOvertime) {
        const evaluated = evaluateUnifiedDomestiqueCommand({
          state,
          sample,
          pctCp,
          draftEfficiency,
          wPrimeFraction: lastWPrimeFraction,
          gapToLeader,
          emaWPrimeDeltaPerSec,
          emaGapToLeaderDeltaMps: leaderGapEma.nextEma,
          emaGapToMarkedRivalDeltaMps: rivalGapEma.nextEma,
          emaGapToBreakDeltaMps: breakGapEma.nextEma,
        });
        if (evaluated.ratePerMin > 0) {
          overtimeCurrentlyEarning = true;
          overtimeActiveSeconds += dtSeconds;
          const xpPerMin =
            evaluated.ratePerMin >= 6.0 ? 14.0 : evaluated.ratePerMin >= 3.0 ? 10.0 : 6.5;
          overtimeBonusFlexXp = clamp(
            overtimeBonusFlexXp + (xpPerMin / 60) * dtSeconds,
            0,
            OVERTIME_FLEX_XP_MAX_BASE
          );
          overtimeTrustBonus =
            overtimeActiveSeconds >= OVERTIME_TRUST_TIER3_SEC
              ? 3
              : overtimeActiveSeconds >= OVERTIME_TRUST_TIER2_SEC
                ? 2
                : overtimeActiveSeconds >= OVERTIME_TRUST_TIER1_SEC
                  ? 1
                  : 0;
          lastMeterRatePerMin = 0;
          lastMeterTrend = 'fast-up';
          lastMeterReason = evaluated.reason ? `OVERTIME · ${evaluated.reason}` : 'OVERTIME BONUS';
        } else {
          lastMeterRatePerMin = 0;
          lastMeterTrend = 'steady';
          lastMeterReason = 'SCORE LOCKED';
        }
      } else {
        lastMeterRatePerMin = 0;
        lastMeterTrend = 'steady';
        lastMeterReason = 'SCORE LOCKED';
      }
    } else {
      const switchedMajorFamily =
        state.lastOrderFamily !== null &&
        state.lastOrderFamily !== 'neutral' &&
        currentFamily !== state.lastOrderFamily;
      const graceActiveThisTick =
        switchedMajorFamily || state.orderGraceRemainingSeconds > 0;
      orderGraceRemainingSeconds = switchedMajorFamily
        ? Math.max(0, DOMESTIQUE_ORDER_GRACE_SECONDS - dtSeconds)
        : Math.max(0, state.orderGraceRemainingSeconds - dtSeconds);

      const evaluated = evaluateUnifiedDomestiqueCommand({
        state,
        sample,
        pctCp,
        draftEfficiency,
        wPrimeFraction: lastWPrimeFraction,
        gapToLeader,
        emaWPrimeDeltaPerSec,
        emaGapToLeaderDeltaMps: leaderGapEma.nextEma,
        emaGapToMarkedRivalDeltaMps: rivalGapEma.nextEma,
        emaGapToBreakDeltaMps: breakGapEma.nextEma,
      });

      if (graceActiveThisTick && evaluated.ratePerMin < 0) {
        lastMeterRatePerMin = 0;
        lastMeterTrend = 'steady';
        lastMeterReason = evaluated.reason;
        orderGracePenaltyBlocked = true;
      } else {
        lastMeterRatePerMin = evaluated.ratePerMin;
        lastMeterTrend = rateToTrend(evaluated.ratePerMin);
        lastMeterReason = evaluated.reason;
        orderGracePenaltyBlocked = false;
      }

      domestiqueScore = clamp(
        domestiqueScore + (lastMeterRatePerMin / 60) * dtSeconds,
        0,
        100
      );

      if (isProtectStageJob(state.stageJob) && leaderActive) {
        protectWindowSeconds += dtSeconds;
        if (lastMeterRatePerMin > 0) {
          protectCompliantSeconds += dtSeconds;
        }
      }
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
      }
    }
  }

  // --- Directive Diagnostics (used by Leader role grading & debriefs) ---
  let directiveWindowSeconds = state.directiveWindowSeconds;
  let directiveCompliantSeconds = state.directiveCompliantSeconds;

  const hasActiveDirective =
    sample.activeDsOrder != null ||
    sample.activeTrainMode != null ||
    sample.activeTeamOrder === 'sit-in' ||
    sample.activeTeamOrder === 'control' ||
    sample.activeTeamOrder === 'chase' ||
    sample.activeTeamOrder === 'break';

  if (hasActiveDirective && !freeRoleUnlocked && !dutyReleased) {
    directiveWindowSeconds += dtSeconds;
    const directiveCompliant =
      state.role === 'domestique'
        ? lastMeterRatePerMin >= 0
        : evaluateDirectiveComplianceTick(sample, pctCp);
    if (directiveCompliant) {
      directiveCompliantSeconds += dtSeconds;
    }
  }

  return {
    ...state,
    dutyReleased,
    lockedDomestiqueScore,
    overtimeActiveSeconds,
    overtimeBonusFlexXp,
    overtimeTrustBonus,
    overtimeCurrentlyEarning,
    lastDistanceCompletedKm,
    totalRaceSeconds: state.totalRaceSeconds + dtSeconds,
    domestiqueScore,
    protectScore: domestiqueScore,
    lastActiveCommandId,
    lastOrderFamily,
    orderGraceRemainingSeconds,
    orderGracePenaltyBlocked,
    lastMeterRatePerMin,
    lastMeterTrend,
    lastMeterReason,
    protectWindowSeconds,
    protectCompliantSeconds,
    leadOutWindowSeconds,
    leadOutCompliantSeconds,
    leadOutDeliveredFinal500m,
    breakawayWindowSeconds,
    breakawaySeconds,
    directiveWindowSeconds,
    directiveCompliantSeconds,
    freeRoleUnlocked,
    emaWPrimeDeltaPerSec,
    lastGapToLeaderMeters: leaderGapEma.nextValue,
    emaGapToLeaderDeltaMps: leaderGapEma.nextEma,
    lastGapToMarkedRivalMeters: rivalGapEma.nextValue,
    emaGapToMarkedRivalDeltaMps: rivalGapEma.nextEma,
    lastGapToBreakawayMeters: breakGapEma.nextValue,
    emaGapToBreakDeltaMps: breakGapEma.nextEma,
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

export function computeOverperformanceBonusPoints(
  expectedRank: number,
  finishRank: number
): number {
  const overperformance = Math.round(expectedRank) - Math.round(finishRank);
  if (!Number.isFinite(overperformance) || overperformance <= 0) return 0;
  return Math.min(80, Math.round(Math.pow(overperformance, 1.35) * 0.55));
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
    const overperfBonus =
      overperformance > 0
        ? Math.max(
            Math.min(40, overperformance * 2.5),
            computeOverperformanceBonusPoints(expectedRank, finishRank)
          )
        : 0;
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
      protectedLeaderTargetRank: outcome.protectedLeaderTargetRank ?? state.protectedLeaderTargetRank ?? 10,
      dutyReleased: false,
      lockedScorePct: null,
      overtimeBonusFlexXp: 0,
      overtimeTrustBonus: 0,
    };
  }

  // -------------------------------------------------------------------------
  // PATH B: Domestique — Earned Free Role (Protected Leader Cracked)
  // -------------------------------------------------------------------------
  const targetRank = clamp(
    Math.round(outcome.protectedLeaderTargetRank ?? state.protectedLeaderTargetRank ?? 10),
    1,
    safeField
  );
  const leaderDelivered =
    outcome.protectedLeaderFinishRank !== undefined
      ? outcome.protectedLeaderFinishRank <= targetRank
      : null;

  const effectiveDomestiqueScore =
    state.dutyReleased && state.lockedDomestiqueScore !== null
      ? state.lockedDomestiqueScore
      : state.domestiqueScore;
  const unifiedCompliance = clamp(effectiveDomestiqueScore / 100, 0, 1);

  if (state.freeRoleUnlocked) {
    const preCrackLoyalty = unifiedCompliance;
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

    const overperfBonus =
      overperformance > 0
        ? Math.max(
            overperformance * 1.5,
            computeOverperformanceBonusPoints(expectedRank, finishRank)
          )
        : 0;
    const resultBonus = clamp(
      Math.round(
        computeFinishResultPoints(finishRank, safeField) +
          overperfBonus +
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
      protectedLeaderTargetRank: targetRank,
      dutyReleased: state.dutyReleased,
      lockedScorePct:
        state.dutyReleased && state.lockedDomestiqueScore !== null
          ? Math.round(state.lockedDomestiqueScore)
          : null,
      overtimeBonusFlexXp: 0,
      overtimeTrustBonus: 0,
    };
  }

  // -------------------------------------------------------------------------
  // PATH C: Domestique — Unified Points-Per-Minute Meter + Release Lock + Overtime
  // -------------------------------------------------------------------------
  const leadOutDeliveryBonus =
    state.stageJob === 'lead-out' && state.leadOutDeliveredFinal500m ? 0.12 : 0;
  const combinedCompliance = clamp(unifiedCompliance + leadOutDeliveryBonus, 0, 1);

  const overtimeFieldMult =
    outcome.competitionMultiplier === 4
      ? 2.0
      : outcome.competitionMultiplier === 2
        ? 1.4
        : outcome.competitionMultiplier === 1.5
          ? 1.2
          : 1.0;
  const overtimeBonusFlexXp =
    state.dutyReleased && state.overtimeBonusFlexXp > 0
      ? clamp(Math.round(state.overtimeBonusFlexXp * overtimeFieldMult), 0, 120)
      : 0;
  const overtimeTrustBonus = state.dutyReleased
    ? clamp(Math.round(state.overtimeTrustBonus), 0, 3)
    : 0;

  let jobSummaryNote = '';
  if (state.dutyReleased) {
    const landmarkSuffix = state.releaseLandmarkLabel ? ` at ${state.releaseLandmarkLabel}` : '';
    jobSummaryNote = `Duty complete${landmarkSuffix} — score locked at ${Math.round(combinedCompliance * 100)}%`;
  } else if (isProtectStageJob(state.stageJob)) {
    jobSummaryNote = `Shielded ${state.protectedLeaderLabel} with ${Math.round(combinedCompliance * 100)}% domestique meter`;
  } else if (state.stageJob === 'lead-out') {
    const windowRatio =
      state.leadOutWindowSeconds > 0
        ? clamp(state.leadOutCompliantSeconds / state.leadOutWindowSeconds, 0, 1)
        : 0;
    jobSummaryNote = state.leadOutDeliveredFinal500m
      ? `Delivered ${state.protectedLeaderLabel} into the final 500 m top 10 (${Math.round(windowRatio * 100)}% final 3 km control)`
      : `Held final-3 km lead-out position ${Math.round(windowRatio * 100)}% of the window`;
  } else if (state.stageJob === 'breakaway') {
    jobSummaryNote = `Spent ${Math.round(state.breakawaySeconds / 60)} min in the breakaway (${bannerPoints} banner pts)`;
  } else {
    jobSummaryNote = `Executed ${state.stageJob} orders with ${Math.round(combinedCompliance * 100)}% domestique meter`;
  }

  if (overtimeBonusFlexXp > 0 || overtimeTrustBonus > 0) {
    const bonusParts: string[] = [];
    if (overtimeBonusFlexXp > 0) bonusParts.push(`+${overtimeBonusFlexXp} Flex XP`);
    if (overtimeTrustBonus > 0) bonusParts.push(`+${overtimeTrustBonus} DS Trust`);
    debriefNotes.push(
      `Overtime service past release earned ${bonusParts.join(' & ')}`
    );
  }

  // Leader delivery bonus evaluated against realistic metric-ranked targetRank
  let deliveryScore = 0;
  let deliveryResultBonus = 0;
  if (outcome.protectedLeaderFinishRank !== undefined) {
    const lr = outcome.protectedLeaderFinishRank;
    if (lr <= 3) {
      deliveryScore = 18;
      deliveryResultBonus = 55;
      debriefNotes.push(
        `Leader Delivery Bonus: ${state.protectedLeaderLabel} finished on the podium (#${lr} vs Top ${targetRank} goal)`
      );
    } else if (lr <= 5 && lr <= targetRank) {
      deliveryScore = 14;
      deliveryResultBonus = 40;
      debriefNotes.push(
        `Leader Delivery Bonus: ${state.protectedLeaderLabel} secured top-5 (#${lr} vs Top ${targetRank} goal)`
      );
    } else if (lr <= targetRank) {
      deliveryScore = 10;
      deliveryResultBonus = 28;
      debriefNotes.push(
        `Delivered ${state.protectedLeaderLabel} inside target rank (#${lr} vs Top ${targetRank})`
      );
    } else {
      deliveryScore = -6;
      deliveryResultBonus = 0;
      debriefNotes.push(
        `${state.protectedLeaderLabel} missed target rank (#${lr} vs Top ${targetRank})`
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
      (deliveryScore > 0 ? 3 : deliveryScore < 0 ? -2 : 0) +
      overtimeTrustBonus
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
  const overperformance = expectedRank - finishRank;
  const overperfBonus = computeOverperformanceBonusPoints(expectedRank, finishRank);
  if (overperfBonus > 0) {
    debriefNotes.push(
      `Outperformed expected #${expectedRank} by ${overperformance} ${overperformance === 1 ? 'spot' : 'spots'} (#${finishRank} finish, +${overperfBonus} bonus pts)`
    );
  }
  const finishPoints = computeFinishResultPoints(finishRank, safeField);
  const resultBonus = clamp(
    Math.round(
      Math.max(
        deliveryResultBonus * combinedCompliance + finishPoints * 0.65,
        finishPoints * 0.85
      ) +
        overperfBonus +
        Math.min(20, bannerPoints * 1.5)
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

  const baseRaceReward = calculateRaceReward({
    dsGrade,
    competitionMultiplier: outcome.competitionMultiplier,
    resultBonus,
    primaryEffortStat,
    ...(outcome.trainingFocus ? { trainingFocus: outcome.trainingFocus } : {}),
  });
  const raceReward: RaceRewardResult =
    overtimeBonusFlexXp > 0
      ? {
          ...baseRaceReward,
          flexXp: baseRaceReward.flexXp + overtimeBonusFlexXp,
          totalXp: baseRaceReward.totalXp + overtimeBonusFlexXp,
          grandTotalXp: baseRaceReward.grandTotalXp + overtimeBonusFlexXp,
        }
      : baseRaceReward;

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
    protectedLeaderTargetRank: targetRank,
    dutyReleased: state.dutyReleased,
    lockedScorePct:
      state.dutyReleased && state.lockedDomestiqueScore !== null
        ? Math.round(state.lockedDomestiqueScore)
        : null,
    overtimeBonusFlexXp,
    overtimeTrustBonus,
  };
}
