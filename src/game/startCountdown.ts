/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { RiderState } from './types.ts';

export const START_COUNTDOWN_DURATION_SEC = 5.0;
export const START_COUNTDOWN_GO_FLASH_SEC = 1.05;

export type StartCountdownPhase = 'idle' | 'ready' | 'counting' | 'go-flash';
export type StartCountdownMode = 'race' | 'ride';

export interface StartCountdownState {
  phase: StartCountdownPhase;
  mode: StartCountdownMode;
  remainingSec: number;
  displaySecond: number;
  lastAnnouncedSecond: number | null;
  goFlashRemainingSec: number;
  hasStructuredErgHold: boolean;
  preserveStandingZero?: boolean;
}

export interface StartCountdownStepResult {
  nextState: StartCountdownState;
  beepSecond: number | null;
  justLaunchedGo: boolean;
  displayChanged: boolean;
}

export function createIdleStartCountdownState(
  mode: StartCountdownMode = 'race'
): StartCountdownState {
  return {
    phase: 'idle',
    mode,
    remainingSec: 0,
    displaySecond: 0,
    lastAnnouncedSecond: null,
    goFlashRemainingSec: 0,
    hasStructuredErgHold: false,
    preserveStandingZero: true,
  };
}

export function createReadyStartCountdownState(options: {
  mode: StartCountdownMode;
  hasStructuredErgHold?: boolean;
  durationSec?: number;
  preserveStandingZero?: boolean;
}): StartCountdownState {
  const safeDuration =
    Number.isFinite(options.durationSec) && (options.durationSec as number) > 0
      ? (options.durationSec as number)
      : START_COUNTDOWN_DURATION_SEC;
  const initialSecond = Math.max(1, Math.ceil(safeDuration));
  return {
    phase: 'ready',
    mode: options.mode,
    remainingSec: safeDuration,
    displaySecond: initialSecond,
    lastAnnouncedSecond: null,
    goFlashRemainingSec: 0,
    hasStructuredErgHold: Boolean(options.hasStructuredErgHold),
    preserveStandingZero: options.preserveStandingZero ?? true,
  };
}

export function createActiveStartCountdownState(options: {
  mode: StartCountdownMode;
  hasStructuredErgHold?: boolean;
  durationSec?: number;
  preserveStandingZero?: boolean;
}): StartCountdownState {
  const safeDuration =
    Number.isFinite(options.durationSec) && (options.durationSec as number) > 0
      ? (options.durationSec as number)
      : START_COUNTDOWN_DURATION_SEC;
  const initialSecond = Math.max(1, Math.ceil(safeDuration));
  return {
    phase: 'counting',
    mode: options.mode,
    remainingSec: safeDuration,
    displaySecond: initialSecond,
    lastAnnouncedSecond: initialSecond,
    goFlashRemainingSec: 0,
    hasStructuredErgHold: Boolean(options.hasStructuredErgHold),
    preserveStandingZero: options.preserveStandingZero ?? true,
  };
}

export function beginStartCountdownFromReady(
  state: StartCountdownState
): StartCountdownState {
  if (state.phase !== 'ready') return state;
  const safeDuration =
    Number.isFinite(state.remainingSec) && state.remainingSec > 0
      ? state.remainingSec
      : START_COUNTDOWN_DURATION_SEC;
  const initialSecond = Math.max(1, Math.ceil(safeDuration));
  return {
    ...state,
    phase: 'counting',
    remainingSec: safeDuration,
    displaySecond: initialSecond,
    lastAnnouncedSecond: initialSecond,
    goFlashRemainingSec: 0,
  };
}

export function isStartCountdownBlocking(state: StartCountdownState): boolean {
  return state.phase === 'ready' || state.phase === 'counting';
}

/**
 * Advances the start-line countdown using real wall-clock delta time (independent of 1x–8x sim speed).
 * Emits discrete countdown beeps as each integer second threshold (4, 3, 2, 1) is crossed,
 * and emits `justLaunchedGo: true` once when the timer reaches 0.0s.
 */
export function stepStartCountdown(
  state: StartCountdownState,
  realDtSeconds: number
): StartCountdownStepResult {
  const safeDt = Number.isFinite(realDtSeconds) && realDtSeconds > 0 ? Math.min(0.25, realDtSeconds) : 0;

  if (state.phase === 'idle' || state.phase === 'ready' || safeDt <= 0) {
    return {
      nextState: state,
      beepSecond: null,
      justLaunchedGo: false,
      displayChanged: false,
    };
  }

  if (state.phase === 'go-flash') {
    const nextFlash = Math.max(0, state.goFlashRemainingSec - safeDt);
    if (nextFlash <= 0) {
      return {
        nextState: createIdleStartCountdownState(state.mode),
        beepSecond: null,
        justLaunchedGo: false,
        displayChanged: true,
      };
    }
    const enteredFadeOut = state.goFlashRemainingSec >= 0.35 && nextFlash < 0.35;
    return {
      nextState: {
        ...state,
        goFlashRemainingSec: nextFlash,
      },
      beepSecond: null,
      justLaunchedGo: false,
      displayChanged: enteredFadeOut,
    };
  }

  // phase === 'counting'
  const nextRemaining = Math.max(0, state.remainingSec - safeDt);
  if (nextRemaining <= 0) {
    return {
      nextState: {
        ...state,
        phase: 'go-flash',
        remainingSec: 0,
        displaySecond: 0,
        lastAnnouncedSecond: 0,
        goFlashRemainingSec: START_COUNTDOWN_GO_FLASH_SEC,
      },
      beepSecond: null,
      justLaunchedGo: true,
      displayChanged: true,
    };
  }

  const nextDisplaySecond = Math.max(1, Math.ceil(nextRemaining));
  const shouldBeep =
    state.lastAnnouncedSecond === null || nextDisplaySecond < state.lastAnnouncedSecond;

  return {
    nextState: {
      ...state,
      remainingSec: nextRemaining,
      displaySecond: nextDisplaySecond,
      lastAnnouncedSecond: shouldBeep ? nextDisplaySecond : state.lastAnnouncedSecond,
    },
    beepSecond: shouldBeep ? nextDisplaySecond : null,
    justLaunchedGo: false,
    displayChanged: nextDisplaySecond !== state.displaySecond,
  };
}

/**
 * Stages every rider at a complete standstill with 0W applied prior to the 5-second launch countdown.
 * Smart-trainer riders also have displayed and applied watts forced to 0W until GO.
 */
export function stageRidersForStandingStart(
  riders: RiderState[],
  isTrainerConnected: boolean
): void {
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    r.speed = 0;
    r.power = 0;
    r.targetPower = 0;
    r.cadence = 0;
    r.physioPowerWatts = 0;
    r.hudProWatts3s = 0;
    r.hudRealTrainerWatts3s = 0;
    r.realTrainerWatts = r.isPlayer && isTrainerConnected ? 0 : undefined;
    r.isBraking = false;
    r.isManualBraking = false;
    r.manualBrakeLevel = 0;
    r.posture = 'hoods';
  }
}
