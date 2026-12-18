/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;

/** Grace window past target angle (~10°) within which the crank gently eases backward onto target. */
export const CRANK_GRACE_BACK_RAD = 10.0 * DEG_TO_RAD;

/** Soft ease-out angular zone (~18°) approaching the target during forward pedal capture. */
export const CRANK_EASE_OUT_ARC_RAD = 18.0 * DEG_TO_RAD;

/** Residual lock tolerance (~0.23°) where capture snaps cleanly to exact target without visible pop. */
export const CRANK_LOCK_EPS_RAD = 0.004;

/** Debounce duration (~0.20 s) on straight braking so brief micro-brakes do not flicker the crank pose. */
export const CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC = 0.20;

/** Bounds on forward finish-stroke angular speed (~50–110 RPM). */
export const CRANK_CAPTURE_MIN_OMEGA_RAD_S = 5.2;
export const CRANK_CAPTURE_MAX_OMEGA_RAD_S = 11.5;
export const CRANK_CAPTURE_DEFAULT_OMEGA_RAD_S = (85 / 60) * TWO_PI;

/** Minimum forward angular speed at the end of ease-out so capture finishes crisply instead of stalling. */
const CRANK_CAPTURE_EASE_FLOOR_RAD_S = 0.9;

/** Target settle duration (~0.15 s) for the <= 10° backward grace ease. */
const CRANK_GRACE_SETTLE_MIN_OMEGA_RAD_S = 0.55;
const CRANK_GRACE_SETTLE_MAX_OMEGA_RAD_S = 2.2;
const CRANK_GRACE_SETTLE_TAU_SEC = 0.11;

/** Exponential rate for smoothing level-crank ankle pitch (`levelFootBlend`). */
const LEVEL_FOOT_BLEND_RATE = 8.0;

/** Substep ceiling for overshoot-free capture across low FPS and 4x/8x sim speeds. */
const MAX_CAPTURE_SUBSTEP_SEC = 0.025;

/** Two-fold symmetric horizontal/level crank target angles (3 o'clock / 9 o'clock). */
export const LEVEL_CRANK_TARGET_A_RAD = Math.PI * 0.5;
export const LEVEL_CRANK_TARGET_B_RAD = Math.PI * 1.5;

export enum CrankCaptureMode {
  Pedaling = 0,
  GraceSettleBack = 1,
  CapturingForward = 2,
  Locked = 3,
}

export enum CrankTargetKind {
  None = 0,
  /** Right turn (`turnDir > 0`): left/outside foot at 6 o'clock (`0 rad`), inside at 12 o'clock. */
  CornerRightTurn0 = 1,
  /** Left turn (`turnDir < 0`): right/outside foot at 6 o'clock (`π rad`), inside at 12 o'clock. */
  CornerLeftTurnPi = 2,
  /** Straight braking (debounced), coasting, or super-tuck: 2-fold symmetric horizontal cranks (`π/2` or `3π/2`). */
  Level2Fold = 3,
}

export interface CrankCaptureState {
  angleRad: number;
  mode: CrankCaptureMode;
  targetKind: CrankTargetKind;
  targetAngleRad: number;
  lastPedalOmegaRadS: number;
  straightBrakeTimerSec: number;
  levelFootBlend: number;
  prevSimPedalAngle: number;
  initialized: boolean;
}

export interface CrankCaptureInput {
  dtSec: number;
  simPedalAngleRad: number;
  /** Cadence in RPM when available; pass `null` to fall back to forward-unwrapped `simPedalAngleRad`. */
  cadenceRpm: number | null;
  isCornerCrankParked: boolean;
  /** `+1` = right turn (parks at `0`), `-1` = left turn (parks at `π`), `0` = none. */
  cornerTurnDir: number;
  isSuperTuck: boolean;
  isStraightBraking: boolean;
  isZeroCadenceCoast: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Normalizes any angle in radians into `[0, 2π)`.
 */
export function normalizeCrankAngleRad(angleRad: number): number {
  if (!Number.isFinite(angleRad)) return 0;
  let a = angleRad % TWO_PI;
  if (a < 0) a += TWO_PI;
  return a;
}

/**
 * Forward (positive-direction) angular distance from `fromRad` to `toRad` in `[0, 2π)`.
 */
export function forwardAngularArcRad(fromRad: number, toRad: number): number {
  let d = (toRad - fromRad) % TWO_PI;
  if (d < 0) d += TWO_PI;
  return d;
}

/**
 * Creates a fresh zero-GC `CrankCaptureState`.
 */
export function createCrankCaptureState(initialAngleRad = 0): CrankCaptureState {
  const norm = normalizeCrankAngleRad(initialAngleRad);
  return {
    angleRad: norm,
    mode: CrankCaptureMode.Pedaling,
    targetKind: CrankTargetKind.None,
    targetAngleRad: norm,
    lastPedalOmegaRadS: CRANK_CAPTURE_DEFAULT_OMEGA_RAD_S,
    straightBrakeTimerSec: 0,
    levelFootBlend: 0,
    prevSimPedalAngle: Number.isFinite(initialAngleRad) ? initialAngleRad : 0,
    initialized: false,
  };
}

/**
 * Resets an existing `CrankCaptureState` in place (zero allocation) on teleport/stage reset.
 */
export function resetCrankCaptureState(state: CrankCaptureState, initialAngleRad = 0): void {
  const norm = normalizeCrankAngleRad(initialAngleRad);
  state.angleRad = norm;
  state.mode = CrankCaptureMode.Pedaling;
  state.targetKind = CrankTargetKind.None;
  state.targetAngleRad = norm;
  state.lastPedalOmegaRadS = CRANK_CAPTURE_DEFAULT_OMEGA_RAD_S;
  state.straightBrakeTimerSec = 0;
  state.levelFootBlend = 0;
  state.prevSimPedalAngle = Number.isFinite(initialAngleRad) ? initialAngleRad : 0;
  state.initialized = false;
}

/**
 * Selects the optimal target angle and capture entry mode for either a single cornering target
 * (`0` or `π`) or 2-fold symmetric horizontal cranks (`π/2` or `3π/2`).
 *
 * Rules:
 * 1. If already within `CRANK_LOCK_EPS_RAD` of a valid target -> `Locked`.
 * 2. If just past a valid target within `CRANK_GRACE_BACK_RAD` (10°) -> `GraceSettleBack`.
 * 3. Otherwise -> `CapturingForward` to the candidate minimizing forward arc (`<= π` for 2-fold level cranks).
 */
export function selectCrankTargetAndMode(
  currentAngleRad: number,
  targetKind: CrankTargetKind
): { targetAngleRad: number; mode: CrankCaptureMode } {
  const angle = normalizeCrankAngleRad(currentAngleRad);

  if (targetKind === CrankTargetKind.Level2Fold) {
    const tA = LEVEL_CRANK_TARGET_A_RAD;
    const tB = LEVEL_CRANK_TARGET_B_RAD;

    const fwdA = forwardAngularArcRad(angle, tA);
    const backA = forwardAngularArcRad(tA, angle);
    const fwdB = forwardAngularArcRad(angle, tB);
    const backB = forwardAngularArcRad(tB, angle);

    if (fwdA <= CRANK_LOCK_EPS_RAD || backA <= CRANK_LOCK_EPS_RAD) {
      return { targetAngleRad: tA, mode: CrankCaptureMode.Locked };
    }
    if (fwdB <= CRANK_LOCK_EPS_RAD || backB <= CRANK_LOCK_EPS_RAD) {
      return { targetAngleRad: tB, mode: CrankCaptureMode.Locked };
    }

    const inGraceA = backA <= CRANK_GRACE_BACK_RAD;
    const inGraceB = backB <= CRANK_GRACE_BACK_RAD;
    if (inGraceA || inGraceB) {
      if (inGraceA && (!inGraceB || backA <= backB)) {
        return { targetAngleRad: tA, mode: CrankCaptureMode.GraceSettleBack };
      }
      return { targetAngleRad: tB, mode: CrankCaptureMode.GraceSettleBack };
    }

    return fwdA <= fwdB
      ? { targetAngleRad: tA, mode: CrankCaptureMode.CapturingForward }
      : { targetAngleRad: tB, mode: CrankCaptureMode.CapturingForward };
  }

  const target = targetKind === CrankTargetKind.CornerRightTurn0 ? 0 : Math.PI;
  const fwd = forwardAngularArcRad(angle, target);
  const back = forwardAngularArcRad(target, angle);

  if (fwd <= CRANK_LOCK_EPS_RAD || back <= CRANK_LOCK_EPS_RAD) {
    return { targetAngleRad: target, mode: CrankCaptureMode.Locked };
  }
  if (back <= CRANK_GRACE_BACK_RAD) {
    return { targetAngleRad: target, mode: CrankCaptureMode.GraceSettleBack };
  }
  return { targetAngleRad: target, mode: CrankCaptureMode.CapturingForward };
}

/**
 * Advances a single substep of backward grace settle (`<= 10°` past target) or forward pedal capture
 * with soft ease-out over the final ~18° and strict overshoot clamping.
 */
function advanceCaptureSubstep(state: CrankCaptureState, subDt: number): void {
  if (state.mode === CrankCaptureMode.Locked) {
    state.angleRad = state.targetAngleRad;
    return;
  }

  if (state.mode === CrankCaptureMode.GraceSettleBack) {
    const backDist = forwardAngularArcRad(state.targetAngleRad, state.angleRad);
    if (backDist <= CRANK_LOCK_EPS_RAD || backDist > CRANK_GRACE_BACK_RAD + 0.025) {
      state.angleRad = state.targetAngleRad;
      state.mode = CrankCaptureMode.Locked;
      return;
    }
    const omegaBack = clamp(
      backDist / CRANK_GRACE_SETTLE_TAU_SEC,
      CRANK_GRACE_SETTLE_MIN_OMEGA_RAD_S,
      CRANK_GRACE_SETTLE_MAX_OMEGA_RAD_S
    );
    const step = Math.min(omegaBack * subDt, backDist);
    state.angleRad = normalizeCrankAngleRad(state.angleRad - step);
    if (backDist - step <= CRANK_LOCK_EPS_RAD) {
      state.angleRad = state.targetAngleRad;
      state.mode = CrankCaptureMode.Locked;
    }
    return;
  }

  if (state.mode === CrankCaptureMode.CapturingForward) {
    const rem = forwardAngularArcRad(state.angleRad, state.targetAngleRad);
    if (rem <= CRANK_LOCK_EPS_RAD) {
      state.angleRad = state.targetAngleRad;
      state.mode = CrankCaptureMode.Locked;
      return;
    }

    const baseOmega = clamp(
      state.lastPedalOmegaRadS,
      CRANK_CAPTURE_MIN_OMEGA_RAD_S,
      CRANK_CAPTURE_MAX_OMEGA_RAD_S
    );
    let omega = baseOmega;
    if (rem < CRANK_EASE_OUT_ARC_RAD) {
      const t = rem / CRANK_EASE_OUT_ARC_RAD;
      const smoothT = t * t * (3 - 2 * t);
      omega = Math.max(CRANK_CAPTURE_EASE_FLOOR_RAD_S, baseOmega * (0.16 + 0.84 * smoothT));
    }

    const step = Math.min(omega * subDt, rem);
    state.angleRad = normalizeCrankAngleRad(state.angleRad + step);
    if (rem - step <= CRANK_LOCK_EPS_RAD) {
      state.angleRad = state.targetAngleRad;
      state.mode = CrankCaptureMode.Locked;
    }
  }
}

/**
 * Advances `state` in place (zero per-frame allocations) through continuous pedaling,
 * 0.20 s straight-braking debounce, 2-fold horizontal level-crank capture, and cornering
 * outside-foot-down capture with zero exit snaps and 4x/8x sim-speed overshoot protection.
 */
export function stepCrankCapture(state: CrankCaptureState, input: Readonly<CrankCaptureInput>): number {
  const safeSimAngle = Number.isFinite(input.simPedalAngleRad) ? input.simPedalAngleRad : 0;

  if (!state.initialized) {
    state.angleRad = normalizeCrankAngleRad(safeSimAngle);
    state.prevSimPedalAngle = safeSimAngle;
    state.mode = CrankCaptureMode.Pedaling;
    state.targetKind = CrankTargetKind.None;
    state.targetAngleRad = state.angleRad;
    state.straightBrakeTimerSec = 0;
    state.levelFootBlend = input.isSuperTuck ? 1 : 0;
    if (input.cadenceRpm !== null && Number.isFinite(input.cadenceRpm) && input.cadenceRpm > 5) {
      state.lastPedalOmegaRadS = clamp(
        (input.cadenceRpm / 60) * TWO_PI,
        CRANK_CAPTURE_MIN_OMEGA_RAD_S,
        CRANK_CAPTURE_MAX_OMEGA_RAD_S
      );
    }
    state.initialized = true;
    return state.angleRad;
  }

  const dtSec = Number.isFinite(input.dtSec) && input.dtSec > 0 ? input.dtSec : 0;
  if (dtSec <= 0) {
    state.prevSimPedalAngle = safeSimAngle;
    return state.angleRad;
  }

  // Track straight-braking debounce (resets immediately if braking stops or tight cornering takes over)
  const straightBrakingNow = input.isStraightBraking && !input.isCornerCrankParked;
  if (straightBrakingNow) {
    state.straightBrakeTimerSec += dtSec;
  } else {
    state.straightBrakeTimerSec = 0;
  }

  // Priority 1: Tight cornering outside-foot-down (single target: 0 or π)
  // Priority 2: Super-tuck, sustained straight braking (>= 0.20 s), or freewheel coasting (2-fold level: π/2 or 3π/2)
  let desiredTargetKind = CrankTargetKind.None;
  if (input.isCornerCrankParked && input.cornerTurnDir !== 0) {
    desiredTargetKind =
      input.cornerTurnDir > 0
        ? CrankTargetKind.CornerRightTurn0
        : CrankTargetKind.CornerLeftTurnPi;
  } else if (
    input.isSuperTuck ||
    (straightBrakingNow && state.straightBrakeTimerSec >= CRANK_STRAIGHT_BRAKE_DEBOUNCE_SEC) ||
    (!straightBrakingNow && input.isZeroCadenceCoast)
  ) {
    desiredTargetKind = CrankTargetKind.Level2Fold;
  }

  // Smooth continuous ankle pitch blend for level-crank poses (no 1-frame footPitch pop on superTuck)
  const targetLevelFoot = desiredTargetKind === CrankTargetKind.Level2Fold ? 1 : 0;
  const footAlpha = 1 - Math.exp(-LEVEL_FOOT_BLEND_RATE * dtSec);
  state.levelFootBlend += (targetLevelFoot - state.levelFootBlend) * footAlpha;
  if (state.levelFootBlend < 0.001 && targetLevelFoot === 0) state.levelFootBlend = 0;
  if (state.levelFootBlend > 0.999 && targetLevelFoot === 1) state.levelFootBlend = 1;

  if (desiredTargetKind === CrankTargetKind.None) {
    // Exit directly from parked angle into continuous pedaling -> ZERO exit snap
    state.mode = CrankCaptureMode.Pedaling;
    state.targetKind = CrankTargetKind.None;

    let forwardDeltaRad = 0;
    if (straightBrakingNow) {
      // Inside the < 0.20 s straight-brake debounce window: hold smoothly without pose flicker
      forwardDeltaRad = 0;
    } else {
      let rawFwd = (safeSimAngle - state.prevSimPedalAngle) % TWO_PI;
      if (rawFwd < 0) rawFwd += TWO_PI;
      if (rawFwd > TWO_PI - 1e-5) rawFwd = 0;

      const hasCadence = input.cadenceRpm !== null && Number.isFinite(input.cadenceRpm);
      const omega = hasCadence ? (Math.max(0, input.cadenceRpm!) / 60) * TWO_PI : 0;
      if (omega > 0.5) {
        const omegaAlpha = 1 - Math.exp(-6.0 * dtSec);
        state.lastPedalOmegaRadS += (omega - state.lastPedalOmegaRadS) * omegaAlpha;
      }

      const cadenceDelta = omega * dtSec;
      if (hasCadence && cadenceDelta > Math.PI * 0.85) {
        // High sim-speed (4x/8x) or low-FPS tick where simPedalAngle % 2π wraps past π:
        // integrate strictly forward from cadence with zero wrap aliasing
        forwardDeltaRad = cadenceDelta;
      } else {
        // Normal speed: forward-unwrapped delta from simPedalAngle keeps exact phase lock
        // with simulation (App.tsx) and deterministic tests while guaranteeing zero exit snap
        forwardDeltaRad = rawFwd;
        if (!hasCadence && forwardDeltaRad > 0.001) {
          const estOmega = clamp(
            forwardDeltaRad / dtSec,
            CRANK_CAPTURE_MIN_OMEGA_RAD_S,
            CRANK_CAPTURE_MAX_OMEGA_RAD_S
          );
          state.lastPedalOmegaRadS +=
            (estOmega - state.lastPedalOmegaRadS) * Math.min(1, 6.0 * dtSec);
        }
      }
    }

    state.prevSimPedalAngle = safeSimAngle;
    state.angleRad = normalizeCrankAngleRad(state.angleRad + forwardDeltaRad);
    return state.angleRad;
  }

  // Entering a fixed-crank state or switching target kind (e.g., S-bend L<->R corner flip)
  state.prevSimPedalAngle = safeSimAngle;
  if (state.targetKind !== desiredTargetKind || state.mode === CrankCaptureMode.Pedaling) {
    const resolved = selectCrankTargetAndMode(state.angleRad, desiredTargetKind);
    state.targetKind = desiredTargetKind;
    state.targetAngleRad = resolved.targetAngleRad;
    state.mode = resolved.mode;
  }

  // Substep capture for smooth ease-out and strict overshoot protection across low FPS & 4x/8x speeds
  let remainingDt = dtSec;
  while (remainingDt > 1e-6 && state.mode !== CrankCaptureMode.Locked) {
    const subDt = remainingDt > MAX_CAPTURE_SUBSTEP_SEC ? MAX_CAPTURE_SUBSTEP_SEC : remainingDt;
    advanceCaptureSubstep(state, subDt);
    remainingDt -= subDt;
  }
  if (state.mode === CrankCaptureMode.Locked) {
    state.angleRad = state.targetAngleRad;
  }

  return state.angleRad;
}

/**
 * Pure single-step helper matching the new forward-capture + 10° backward-grace corner crank rule.
 * Used by legacy callers/tests that step an angle scalar without holding a full `CrankCaptureState`.
 */
export function stepCornerCrankCaptureScalar(
  currentAngleRad: number,
  simDeltaRad: number,
  cornerTuckWeight: number,
  turnDir: number,
  dtSec: number,
  pedalOmegaRadS = CRANK_CAPTURE_DEFAULT_OMEGA_RAD_S
): number {
  const angle = normalizeCrankAngleRad(currentAngleRad);
  if (cornerTuckWeight <= 0.1 || turnDir === 0) {
    const safeFwd = Number.isFinite(simDeltaRad) ? Math.max(0, simDeltaRad) : 0;
    return normalizeCrankAngleRad(angle + safeFwd);
  }
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return angle;
  }

  const targetKind =
    turnDir > 0 ? CrankTargetKind.CornerRightTurn0 : CrankTargetKind.CornerLeftTurnPi;
  const resolved = selectCrankTargetAndMode(angle, targetKind);
  const scratch: CrankCaptureState = {
    angleRad: angle,
    mode: resolved.mode,
    targetKind,
    targetAngleRad: resolved.targetAngleRad,
    lastPedalOmegaRadS: clamp(
      pedalOmegaRadS,
      CRANK_CAPTURE_MIN_OMEGA_RAD_S,
      CRANK_CAPTURE_MAX_OMEGA_RAD_S
    ),
    straightBrakeTimerSec: 0,
    levelFootBlend: 0,
    prevSimPedalAngle: angle,
    initialized: true,
  };

  let remainingDt = dtSec;
  while (remainingDt > 1e-6 && scratch.mode !== CrankCaptureMode.Locked) {
    const subDt = remainingDt > MAX_CAPTURE_SUBSTEP_SEC ? MAX_CAPTURE_SUBSTEP_SEC : remainingDt;
    advanceCaptureSubstep(scratch, subDt);
    remainingDt -= subDt;
  }
  return scratch.angleRad;
}
