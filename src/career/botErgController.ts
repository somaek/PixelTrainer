/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TrainingSessionType } from './careerProgression.ts';

export type TrainingControlMode = 'terrain' | 'erg' | 'bot_erg';

export const MANUAL_ERG_DEFAULT_WATTS = 150;
export const MANUAL_ERG_MIN_WATTS = 50;
export const MANUAL_ERG_MAX_WATTS = 1200;
export const MANUAL_ERG_STEP_WATTS = 5;

export const BOT_ERG_MIN_TARGET_WATTS = 60;
export const BOT_ERG_MAX_TARGET_WATTS = 1200;
export const BOT_ERG_TARGET_STEP_WATTS = 5;
export const BOT_ERG_RECON_MIDPOINT_PCT_CP = 0.70;

export const BOT_ERG_WINDOW_SECONDS = 5.0;
export const BOT_ERG_MIN_MULTIPLIER = 0.65;
export const BOT_ERG_MAX_MULTIPLIER = 1.25;
export const BOT_ERG_PLAYER_Z2_MIDPOINT = 0.65;
export const BOT_ERG_EXPECTED_DRAFT_SAVINGS = 0;
export const BOT_ERG_DEADBAND_FRACTION = 0.035;
export const BOT_ERG_DEADBAND_MIN_HALF_PCT_CP = 0.02;
export const BOT_ERG_DEADBAND_MAX_HALF_PCT_CP = 0.03;
export const BOT_ERG_DEADBAND_LOW_PCT_CP = 0.627;
export const BOT_ERG_DEADBAND_HIGH_PCT_CP = 0.673;
export const BOT_ERG_COAST_WATTS_THRESHOLD = 30;
export const BOT_ERG_COAST_PCT_CP_THRESHOLD = 0.12;
export const BOT_ERG_SURGE_GAP_METERS = 3.0;
export const BOT_ERG_FRONT_PULL_MAX_PCT_CP = 0.75;
export const BOT_ERG_WAIT_UP_ACTIVATE_GAP_METERS = 4.0;
export const BOT_ERG_WAIT_UP_RELEASE_GAP_METERS = 2.5;
export const BOT_ERG_WAIT_UP_MIN_PCT_CP = 0.48;
export const BOT_ERG_WAIT_UP_RELEASE_PCT_CP = 0.40;
export const BOT_ERG_WAIT_UP_SCALE = 0.85;
export const BOT_ERG_WAIT_UP_BLEND_RATE_PER_SEC = 1.5;
export const BOT_ERG_OUTSIDE_DEADBAND_CONFIRM_SEC = 3.25;
export const BOT_ERG_LIFT_RATE_MIN_PER_SEC = 0.008;
export const BOT_ERG_LIFT_RATE_MAX_PER_SEC = 0.012;
export const BOT_ERG_EASE_RATE_MIN_PER_SEC = 0.008;
export const BOT_ERG_EASE_RATE_MAX_PER_SEC = 0.014;

export type BotErgStatus =
  | 'disabled'
  | 'locked'
  | 'lifting'
  | 'easing'
  | 'coasting_hold'
  | 'off_front_surge'
  | 'front_pull'
  | 'wait_up';

export interface BotErgSamplePoint {
  watts: number;
  dtSeconds: number;
}

export interface BotErgState {
  enabled: boolean;
  referenceCpWatts: number;
  targetWatts: number;
  targetPctCp: number;
  samples: BotErgSamplePoint[];
  rolling5sWatts: number;
  rolling5sPctCp: number;
  botPaceMultiplier: number;
  outsideDeadbandSeconds: number;
  waitUpActive: boolean;
  waitUpScale: number;
  recommendedBotBasePctCp: number;
  status: BotErgStatus;
  cueText: string | null;
}

export interface BotErgTickInput {
  rawWatts: number;
  gapAheadOfPackMeters: number;
  gapBehindPackMeters: number;
  isOnFront: boolean;
  isDrafting: boolean;
  ftmsErgActive?: boolean;
}

export interface BotErgHudSnapshot {
  enabled: boolean;
  status: BotErgStatus;
  paceMultiplier: number;
  targetWatts: number;
  targetPctCp: number;
  rolling5sWatts: number;
  rolling5sPctCp: number;
  cueText: string | null;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function supportsBotErgForTrainingType(type: TrainingSessionType): boolean {
  return type !== 'chaingang';
}

export function getAllowedTrainingControlModes(
  type: TrainingSessionType
): TrainingControlMode[] {
  if (type === 'recon') return ['bot_erg'];
  return supportsBotErgForTrainingType(type) ? ['terrain', 'erg', 'bot_erg'] : ['terrain', 'erg'];
}

export function cycleTrainingControlMode(
  current: TrainingControlMode,
  type: TrainingSessionType
): TrainingControlMode {
  const allowed = getAllowedTrainingControlModes(type);
  const idx = allowed.indexOf(current);
  return allowed[(idx + 1) % allowed.length];
}

export function clampManualErgWatts(watts: number): number {
  const safe = Number.isFinite(watts) ? watts : MANUAL_ERG_DEFAULT_WATTS;
  return clamp(Math.round(safe), MANUAL_ERG_MIN_WATTS, MANUAL_ERG_MAX_WATTS);
}

export function clampBotErgTargetWatts(watts: number): number {
  const safe = Number.isFinite(watts) ? watts : MANUAL_ERG_DEFAULT_WATTS;
  return clamp(Math.round(safe), BOT_ERG_MIN_TARGET_WATTS, BOT_ERG_MAX_TARGET_WATTS);
}

export function getDefaultBotErgTargetWatts(params: {
  type: TrainingSessionType;
  referenceCpWatts: number;
  workoutTargetWatts?: number | null;
}): number {
  if (
    typeof params.workoutTargetWatts === 'number' &&
    Number.isFinite(params.workoutTargetWatts) &&
    params.workoutTargetWatts > 0
  ) {
    return clampBotErgTargetWatts(params.workoutTargetWatts);
  }
  const refCp = Math.max(
    100,
    Number.isFinite(params.referenceCpWatts) ? params.referenceCpWatts : 250
  );
  const midpointPct =
    params.type === 'recon' ? BOT_ERG_RECON_MIDPOINT_PCT_CP : BOT_ERG_PLAYER_Z2_MIDPOINT;
  const roundedToFive = Math.round((refCp * midpointPct) / 5) * 5;
  return clampBotErgTargetWatts(roundedToFive);
}

function getDeadbandBounds(targetPctCp: number): {
  lowPctCp: number;
  highPctCp: number;
  frontPullMaxPctCp: number;
  waitUpMinPctCp: number;
  waitUpReleasePctCp: number;
} {
  const half = clamp(
    targetPctCp * BOT_ERG_DEADBAND_FRACTION,
    BOT_ERG_DEADBAND_MIN_HALF_PCT_CP,
    BOT_ERG_DEADBAND_MAX_HALF_PCT_CP
  );
  return {
    lowPctCp: Math.max(0.15, targetPctCp - half),
    highPctCp: targetPctCp + half,
    frontPullMaxPctCp: targetPctCp + 0.10,
    waitUpMinPctCp: Math.max(0.24, targetPctCp - 0.17),
    waitUpReleasePctCp: Math.max(0.18, targetPctCp - 0.25),
  };
}

function computeRecommendedBotBasePctCp(
  targetPctCp: number,
  botPaceMultiplier: number,
  waitUpScale: number
): number {
  const baseFactor = targetPctCp / (1 - BOT_ERG_EXPECTED_DRAFT_SAVINGS);
  return Number((baseFactor * botPaceMultiplier * waitUpScale).toFixed(4));
}

export function createBotErgState(options: {
  referenceCpWatts: number;
  enabled?: boolean;
  targetWatts?: number;
}): BotErgState {
  const enabled = options.enabled ?? true;
  const referenceCpWatts = Math.max(
    100,
    Number.isFinite(options.referenceCpWatts) ? options.referenceCpWatts : 250
  );
  const hasExplicitTarget =
    typeof options.targetWatts === 'number' &&
    Number.isFinite(options.targetWatts) &&
    options.targetWatts > 0;
  const targetWatts = hasExplicitTarget
    ? clampBotErgTargetWatts(options.targetWatts!)
    : clampBotErgTargetWatts(Math.round(referenceCpWatts * BOT_ERG_PLAYER_Z2_MIDPOINT));
  const targetPctCp = hasExplicitTarget
    ? targetWatts / referenceCpWatts
    : BOT_ERG_PLAYER_Z2_MIDPOINT;

  return {
    enabled,
    referenceCpWatts,
    targetWatts,
    targetPctCp,
    samples: [],
    rolling5sWatts: 0,
    rolling5sPctCp: 0,
    botPaceMultiplier: 1.0,
    outsideDeadbandSeconds: 0,
    waitUpActive: false,
    waitUpScale: 1.0,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(targetPctCp, 1.0, 1.0),
    status: enabled ? 'locked' : 'disabled',
    cueText: null,
  };
}

export function setBotErgTargetWatts(state: BotErgState, watts: number): BotErgState {
  const nextTargetWatts = clampBotErgTargetWatts(watts);
  if (nextTargetWatts === state.targetWatts) return state;
  const nextTargetPctCp = nextTargetWatts / state.referenceCpWatts;
  const largeJump = Math.abs(nextTargetWatts - state.targetWatts) >= 20;
  return {
    ...state,
    targetWatts: nextTargetWatts,
    targetPctCp: nextTargetPctCp,
    outsideDeadbandSeconds: largeJump ? 0 : state.outsideDeadbandSeconds,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(
      nextTargetPctCp,
      state.botPaceMultiplier,
      state.enabled ? state.waitUpScale : 1.0
    ),
  };
}

export function adjustBotErgTargetWatts(state: BotErgState, deltaWatts: number): BotErgState {
  return setBotErgTargetWatts(state, state.targetWatts + deltaWatts);
}

export function setBotErgEnabled(state: BotErgState, enabled: boolean): BotErgState {
  if (state.enabled === enabled) return state;
  return {
    ...state,
    enabled,
    waitUpActive: enabled ? state.waitUpActive : false,
    waitUpScale: enabled ? state.waitUpScale : 1.0,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(
      state.targetPctCp,
      state.botPaceMultiplier,
      enabled ? state.waitUpScale : 1.0
    ),
    status: enabled ? 'locked' : 'disabled',
    cueText: null,
  };
}

function updateRollingBuffer(
  prevSamples: BotErgSamplePoint[],
  watts: number,
  dt: number
): { samples: BotErgSamplePoint[]; rolling5sWatts: number } {
  const clampedWatts = Math.max(0, Number.isFinite(watts) ? watts : 0);
  const nextSamples = prevSamples.map((s) => ({ ...s }));
  nextSamples.push({ watts: clampedWatts, dtSeconds: dt });

  let totalDt = 0;
  for (let i = 0; i < nextSamples.length; i++) {
    totalDt += nextSamples[i].dtSeconds;
  }

  let excess = totalDt - BOT_ERG_WINDOW_SECONDS;
  while (excess > 1e-9 && nextSamples.length > 0) {
    const oldest = nextSamples[0];
    if (oldest.dtSeconds <= excess + 1e-9) {
      excess -= oldest.dtSeconds;
      nextSamples.shift();
    } else {
      oldest.dtSeconds -= excess;
      excess = 0;
    }
  }

  let weightedWatts = 0;
  let keptDt = 0;
  for (let i = 0; i < nextSamples.length; i++) {
    weightedWatts += nextSamples[i].watts * nextSamples[i].dtSeconds;
    keptDt += nextSamples[i].dtSeconds;
  }

  const rolling5sWatts = keptDt > 0 ? weightedWatts / keptDt : clampedWatts;
  return { samples: nextSamples, rolling5sWatts };
}

export function stepBotErgController(
  state: BotErgState,
  input: BotErgTickInput,
  dtSeconds: number
): BotErgState {
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0) {
    return state;
  }
  const dt = Math.min(0.5, dtSeconds);
  const rawWatts = Math.max(0, Number.isFinite(input.rawWatts) ? input.rawWatts : 0);
  const { samples, rolling5sWatts } = updateRollingBuffer(state.samples, rawWatts, dt);
  const rolling5sPctCp = rolling5sWatts / state.referenceCpWatts;

  if (!state.enabled || input.ftmsErgActive) {
    return {
      ...state,
      samples,
      rolling5sWatts,
      rolling5sPctCp,
      outsideDeadbandSeconds: 0,
      waitUpActive: false,
      waitUpScale: 1.0,
      recommendedBotBasePctCp: computeRecommendedBotBasePctCp(
        state.targetPctCp,
        state.botPaceMultiplier,
        1.0
      ),
      status: 'disabled',
      cueText: null,
    };
  }

  const bounds = getDeadbandBounds(state.targetPctCp);
  const instantPctCp = rawWatts / state.referenceCpWatts;
  const isCoasting =
    rawWatts < BOT_ERG_COAST_WATTS_THRESHOLD ||
    instantPctCp < BOT_ERG_COAST_PCT_CP_THRESHOLD;

  let waitUpActive = state.waitUpActive;
  if (
    isCoasting ||
    input.gapBehindPackMeters < BOT_ERG_WAIT_UP_RELEASE_GAP_METERS ||
    rolling5sPctCp < bounds.waitUpReleasePctCp
  ) {
    waitUpActive = false;
  } else if (
    input.gapBehindPackMeters > BOT_ERG_WAIT_UP_ACTIVATE_GAP_METERS &&
    rolling5sPctCp >= bounds.waitUpMinPctCp
  ) {
    waitUpActive = true;
  }

  const targetWaitUpScale = waitUpActive ? BOT_ERG_WAIT_UP_SCALE : 1.0;
  const maxWaitUpDelta = BOT_ERG_WAIT_UP_BLEND_RATE_PER_SEC * dt;
  const waitUpScale = clamp(
    state.waitUpScale +
      clamp(targetWaitUpScale - state.waitUpScale, -maxWaitUpDelta, maxWaitUpDelta),
    BOT_ERG_WAIT_UP_SCALE,
    1.0
  );

  let botPaceMultiplier = state.botPaceMultiplier;
  let outsideDeadbandSeconds = state.outsideDeadbandSeconds ?? 0;
  let status: BotErgStatus;
  let cueText: string | null = null;

  if (isCoasting) {
    outsideDeadbandSeconds = 0;
    status = 'coasting_hold';
    cueText = 'Coasting — holding group pace';
  } else if (
    input.gapAheadOfPackMeters > BOT_ERG_SURGE_GAP_METERS &&
    rolling5sPctCp > bounds.highPctCp
  ) {
    outsideDeadbandSeconds = 0;
    status = 'off_front_surge';
    cueText = 'Easy — drop back into the pack!';
  } else if (input.isOnFront && rolling5sPctCp <= bounds.frontPullMaxPctCp) {
    outsideDeadbandSeconds = 0;
    status = 'front_pull';
    cueText = 'Front pull — teammates drafting';
  } else if (waitUpActive) {
    outsideDeadbandSeconds = 0;
    status = 'wait_up';
    cueText = 'Group easing up — latch back on';
  } else if (
    rolling5sPctCp >= bounds.lowPctCp &&
    rolling5sPctCp <= bounds.highPctCp
  ) {
    outsideDeadbandSeconds = 0;
    status = 'locked';
    cueText = null;
  } else if (rolling5sPctCp < bounds.lowPctCp) {
    outsideDeadbandSeconds += dt;
    if (outsideDeadbandSeconds >= BOT_ERG_OUTSIDE_DEADBAND_CONFIRM_SEC) {
      const err = bounds.lowPctCp - rolling5sPctCp;
      const errFrac = clamp(err / 0.12, 0, 1);
      const rate = BOT_ERG_LIFT_RATE_MAX_PER_SEC * errFrac;
      botPaceMultiplier = clamp(
        botPaceMultiplier + rate * dt,
        BOT_ERG_MIN_MULTIPLIER,
        BOT_ERG_MAX_MULTIPLIER
      );
      status = 'lifting';
    } else {
      status = 'locked';
    }
    cueText = null;
  } else {
    outsideDeadbandSeconds += dt;
    if (outsideDeadbandSeconds >= BOT_ERG_OUTSIDE_DEADBAND_CONFIRM_SEC) {
      const err = rolling5sPctCp - bounds.highPctCp;
      const errFrac = clamp(err / 0.14, 0, 1);
      const rate = BOT_ERG_EASE_RATE_MAX_PER_SEC * errFrac;
      botPaceMultiplier = clamp(
        botPaceMultiplier - rate * dt,
        BOT_ERG_MIN_MULTIPLIER,
        BOT_ERG_MAX_MULTIPLIER
      );
      status = 'easing';
    } else {
      status = 'locked';
    }
    cueText = null;
  }

  return {
    ...state,
    samples,
    rolling5sWatts,
    rolling5sPctCp,
    botPaceMultiplier,
    outsideDeadbandSeconds,
    waitUpActive,
    waitUpScale,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(
      state.targetPctCp,
      botPaceMultiplier,
      waitUpScale
    ),
    status,
    cueText,
  };
}

export function getBotErgHudSnapshot(state: BotErgState): BotErgHudSnapshot {
  return {
    enabled: state.enabled,
    status: state.status,
    paceMultiplier: Number(state.botPaceMultiplier.toFixed(3)),
    targetWatts: state.targetWatts,
    targetPctCp: Number(state.targetPctCp.toFixed(3)),
    rolling5sWatts: Math.round(state.rolling5sWatts),
    rolling5sPctCp: Number(state.rolling5sPctCp.toFixed(3)),
    cueText: state.cueText,
  };
}
