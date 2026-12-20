/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const BOT_ERG_WINDOW_SECONDS = 5.0;
export const BOT_ERG_MIN_MULTIPLIER = 0.65;
export const BOT_ERG_MAX_MULTIPLIER = 1.25;
export const BOT_ERG_PLAYER_Z2_MIDPOINT = 0.65;
export const BOT_ERG_EXPECTED_DRAFT_SAVINGS = 0.22;
export const BOT_ERG_DEADBAND_LOW_PCT_CP = 0.58;
export const BOT_ERG_DEADBAND_HIGH_PCT_CP = 0.72;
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
export const BOT_ERG_OUTSIDE_DEADBAND_CONFIRM_SEC = 2.0;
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
  rolling5sWatts: number;
  rolling5sPctCp: number;
  cueText: string | null;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function computeRecommendedBotBasePctCp(
  botPaceMultiplier: number,
  waitUpScale: number
): number {
  const baseFactor = BOT_ERG_PLAYER_Z2_MIDPOINT / (1 - BOT_ERG_EXPECTED_DRAFT_SAVINGS);
  return Number((baseFactor * botPaceMultiplier * waitUpScale).toFixed(4));
}

export function createBotErgState(options: {
  referenceCpWatts: number;
  enabled?: boolean;
}): BotErgState {
  const enabled = options.enabled ?? true;
  const referenceCpWatts = Math.max(
    100,
    Number.isFinite(options.referenceCpWatts) ? options.referenceCpWatts : 250
  );
  return {
    enabled,
    referenceCpWatts,
    samples: [],
    rolling5sWatts: 0,
    rolling5sPctCp: 0,
    botPaceMultiplier: 1.0,
    outsideDeadbandSeconds: 0,
    waitUpActive: false,
    waitUpScale: 1.0,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(1.0, 1.0),
    status: enabled ? 'locked' : 'disabled',
    cueText: null,
  };
}

export function setBotErgEnabled(state: BotErgState, enabled: boolean): BotErgState {
  if (state.enabled === enabled) return state;
  return {
    ...state,
    enabled,
    waitUpActive: enabled ? state.waitUpActive : false,
    waitUpScale: enabled ? state.waitUpScale : 1.0,
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(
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
      recommendedBotBasePctCp: computeRecommendedBotBasePctCp(state.botPaceMultiplier, 1.0),
      status: 'disabled',
      cueText: null,
    };
  }

  const instantPctCp = rawWatts / state.referenceCpWatts;
  const isCoasting =
    rawWatts < BOT_ERG_COAST_WATTS_THRESHOLD ||
    instantPctCp < BOT_ERG_COAST_PCT_CP_THRESHOLD;

  let waitUpActive = state.waitUpActive;
  if (
    isCoasting ||
    input.gapBehindPackMeters < BOT_ERG_WAIT_UP_RELEASE_GAP_METERS ||
    rolling5sPctCp < BOT_ERG_WAIT_UP_RELEASE_PCT_CP
  ) {
    waitUpActive = false;
  } else if (
    input.gapBehindPackMeters > BOT_ERG_WAIT_UP_ACTIVATE_GAP_METERS &&
    rolling5sPctCp >= BOT_ERG_WAIT_UP_MIN_PCT_CP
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
    rolling5sPctCp > BOT_ERG_DEADBAND_HIGH_PCT_CP
  ) {
    outsideDeadbandSeconds = 0;
    status = 'off_front_surge';
    cueText = 'Easy — drop back into the pack!';
  } else if (input.isOnFront && rolling5sPctCp <= BOT_ERG_FRONT_PULL_MAX_PCT_CP) {
    outsideDeadbandSeconds = 0;
    status = 'front_pull';
    cueText = 'Front pull — teammates drafting';
  } else if (waitUpActive) {
    outsideDeadbandSeconds = 0;
    status = 'wait_up';
    cueText = 'Group easing up — latch back on';
  } else if (
    rolling5sPctCp >= BOT_ERG_DEADBAND_LOW_PCT_CP &&
    rolling5sPctCp <= BOT_ERG_DEADBAND_HIGH_PCT_CP
  ) {
    outsideDeadbandSeconds = 0;
    status = 'locked';
    cueText = null;
  } else if (rolling5sPctCp < BOT_ERG_DEADBAND_LOW_PCT_CP) {
    outsideDeadbandSeconds += dt;
    if (outsideDeadbandSeconds >= BOT_ERG_OUTSIDE_DEADBAND_CONFIRM_SEC) {
      const err = BOT_ERG_DEADBAND_LOW_PCT_CP - rolling5sPctCp;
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
      const err = rolling5sPctCp - BOT_ERG_DEADBAND_HIGH_PCT_CP;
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
    recommendedBotBasePctCp: computeRecommendedBotBasePctCp(botPaceMultiplier, waitUpScale),
    status,
    cueText,
  };
}

export function getBotErgHudSnapshot(state: BotErgState): BotErgHudSnapshot {
  return {
    enabled: state.enabled,
    status: state.status,
    paceMultiplier: Number(state.botPaceMultiplier.toFixed(3)),
    rolling5sWatts: Math.round(state.rolling5sWatts),
    rolling5sPctCp: Number(state.rolling5sPctCp.toFixed(3)),
    cueText: state.cueText,
  };
}
