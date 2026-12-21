/**
 * Progressive feathered manual braking controller (hold `B` to feather, release to let off).
 *
 * Curve design:
 * - Instant release when key is let go, rider finishes, or speed drops to near-zero.
 * - Soft ramp-in (0 .. 0.15 s): eases cleanly from 0.35 -> 0.85 m/s² so quick feather taps
 *   smoothly trim 1–3 km/h to slot onto a wheel without a harsh jerk.
 * - Progressive hold ramp (0.15 .. 1.80 s): smoothly escalates from 0.85 -> 3.20 m/s²
 *   using a gentle convex curve so holding longer scrubs meaningful speed on descents or
 *   when dropping back through the bunch, while staying below emergency panic-stop lockup.
 */

export interface ManualBrakeState {
  isHeld: boolean;
  holdSeconds: number;
}

export interface ManualBrakeStepResult {
  holdSeconds: number;
  isActive: boolean;
  /** Braking deceleration in m/s² to feed into stepPhysics.brakeDecelMps2 */
  decelMps2: number;
  /** 0..1 brakeIntensity compatible with 3D lever-pull animation and zero-W' braking threshold (> 0.15) */
  intensity: number;
  /** 0..1 normalized feather-to-firm gauge level for the HUD BRAKE indicator */
  normalizedLevel: number;
}

export interface MergedBrakeOutput {
  isBraking: boolean;
  brakeDecelMps2: number;
  brakeIntensity: number;
}

export const MANUAL_BRAKE_CONFIG = {
  /** Minimum speed (m/s) below which feathered brakes disengage cleanly (~1.4 km/h) */
  minActiveSpeedMps: 0.4,
  /** Initial soft ramp-in window (s) for smooth tap feathering */
  rampInSec: 0.15,
  /** Total hold time (s) to reach full feathered brake pressure */
  maxHoldSec: 1.8,
  /** Initial contact decel at t=0+ (m/s²) */
  minContactDecelMps2: 0.35,
  /** Light feather decel reached at end of ramp-in (m/s²) */
  lightFeatherDecelMps2: 0.85,
  /** Firm controlled feathered decel at full hold (m/s²), below emergency 5.5 m/s² lockup */
  maxFeatherDecelMps2: 3.2,
  /** Minimum brakeIntensity while actively feathering (> 0.15 so lever pose & drive scrub engage) */
  minActiveIntensity: 0.18,
  /** Maximum brakeIntensity at full feathered hold */
  maxActiveIntensity: 0.62,
} as const;

export function createManualBrakeState(): ManualBrakeState {
  return { isHeld: false, holdSeconds: 0 };
}

export function resetManualBrakeState(state: ManualBrakeState): void {
  state.isHeld = false;
  state.holdSeconds = 0;
}

export function stepManualFeatheredBrake(
  state: ManualBrakeState,
  dtSeconds: number,
  riderSpeedMps: number,
  hasFinished: boolean = false
): ManualBrakeStepResult {
  const cfg = MANUAL_BRAKE_CONFIG;
  const dt = Number.isFinite(dtSeconds) ? Math.max(0, Math.min(0.25, dtSeconds)) : 0;
  const speed = Number.isFinite(riderSpeedMps) ? riderSpeedMps : 0;

  if (!state.isHeld || hasFinished || speed <= cfg.minActiveSpeedMps) {
    state.holdSeconds = 0;
    return {
      holdSeconds: 0,
      isActive: false,
      decelMps2: 0,
      intensity: 0,
      normalizedLevel: 0,
    };
  }

  const nextHold = Math.min(cfg.maxHoldSec, Math.max(0, state.holdSeconds) + dt);
  state.holdSeconds = nextHold;

  let decelMps2: number;
  if (nextHold <= cfg.rampInSec) {
    const t = cfg.rampInSec > 0 ? nextHold / cfg.rampInSec : 1;
    decelMps2 =
      cfg.minContactDecelMps2 +
      (cfg.lightFeatherDecelMps2 - cfg.minContactDecelMps2) * t;
  } else {
    const holdSpan = Math.max(0.01, cfg.maxHoldSec - cfg.rampInSec);
    const u = Math.max(0, Math.min(1, (nextHold - cfg.rampInSec) / holdSpan));
    // Smooth progressive ease: starts gentle, builds confidently if held
    const eased = 0.45 * u + 0.55 * u * u;
    decelMps2 =
      cfg.lightFeatherDecelMps2 +
      (cfg.maxFeatherDecelMps2 - cfg.lightFeatherDecelMps2) * eased;
  }

  const decelFrac = Math.max(
    0,
    Math.min(
      1,
      (decelMps2 - cfg.minContactDecelMps2) /
        Math.max(0.01, cfg.maxFeatherDecelMps2 - cfg.minContactDecelMps2)
    )
  );
  const intensity =
    cfg.minActiveIntensity +
    (cfg.maxActiveIntensity - cfg.minActiveIntensity) * decelFrac;
  const normalizedLevel = Math.max(
    0.14,
    Math.min(1, 0.14 + 0.86 * decelFrac)
  );

  return {
    holdSeconds: nextHold,
    isActive: true,
    decelMps2,
    intensity,
    normalizedLevel,
  };
}

export function mergeManualAndCornerBrake(params: {
  cornerDecelMps2: number;
  cornerIntensity: number;
  cornerIsBraking: boolean;
  manualBrake: ManualBrakeStepResult;
}): MergedBrakeOutput {
  const cornerDecel = Number.isFinite(params.cornerDecelMps2)
    ? Math.max(0, params.cornerDecelMps2)
    : 0;
  const cornerInt = Number.isFinite(params.cornerIntensity)
    ? Math.max(0, Math.min(1, params.cornerIntensity))
    : 0;

  const brakeDecelMps2 = Math.max(cornerDecel, params.manualBrake.decelMps2);
  const brakeIntensity = Math.max(cornerInt, params.manualBrake.intensity);
  const isBraking = Boolean(params.cornerIsBraking || params.manualBrake.isActive);

  return {
    isBraking,
    brakeDecelMps2,
    brakeIntensity,
  };
}
