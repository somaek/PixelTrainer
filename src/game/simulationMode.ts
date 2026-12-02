/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type SimSpeedMultiplier = 1 | 2 | 4 | 8;

export const SIM_SPEED_OPTIONS: readonly SimSpeedMultiplier[] = [1, 2, 4, 8];

export const TRAINER_SCENERY_SCROLL_MULTIPLIER = 2.0;
export const SIMULATION_SCENERY_SCROLL_MULTIPLIER = 1.0;

export const POST_FINISH_AUTO_FAST_FORWARD_DELAY_SEC = 10;
export const POST_FINISH_AUTO_FAST_FORWARD_SPEED: SimSpeedMultiplier = 8;

export interface PostFinishAutoSpeedState {
  playerFinishedRealElapsedSec: number;
  autoFastForwardEngaged: boolean;
  manuallyOverridden: boolean;
}

export interface PostFinishAutoSpeedStepResult {
  nextState: PostFinishAutoSpeedState;
  autoFastForwardActive: boolean;
  justEngaged: boolean;
}

export function createInitialPostFinishAutoSpeedState(): PostFinishAutoSpeedState {
  return {
    playerFinishedRealElapsedSec: 0,
    autoFastForwardEngaged: false,
    manuallyOverridden: false,
  };
}

/**
 * Advances the post-finish automatic 8x fast-forward timer using real-world frame time.
 * - Inactive until the player crosses the finish line, and stops immediately once all riders finish.
 * - After 10 real-world seconds with riders still on course, activates 8x speed in both
 *   Trainer-Connected and Simulation modes (unless manually overridden in Simulation Mode).
 */
export function stepPostFinishAutoSpeed(
  state: PostFinishAutoSpeedState,
  realDtSeconds: number,
  isPlayerFinished: boolean,
  allRidersFinished: boolean,
  isTrainerConnected: boolean
): PostFinishAutoSpeedStepResult {
  if (!isPlayerFinished) {
    return {
      nextState: createInitialPostFinishAutoSpeedState(),
      autoFastForwardActive: false,
      justEngaged: false,
    };
  }

  if (allRidersFinished) {
    return {
      nextState: {
        ...state,
        autoFastForwardEngaged: false,
      },
      autoFastForwardActive: false,
      justEngaged: false,
    };
  }

  const safeDt = Number.isFinite(realDtSeconds) && realDtSeconds > 0 ? realDtSeconds : 0;
  const elapsed = state.playerFinishedRealElapsedSec + safeDt;
  const thresholdReached = elapsed >= POST_FINISH_AUTO_FAST_FORWARD_DELAY_SEC;

  // Manual override only applies in Simulation Mode (Trainer Mode exposes no speed controls)
  const isOverridden = !isTrainerConnected && state.manuallyOverridden;
  const autoFastForwardActive = thresholdReached && !isOverridden;
  const justEngaged = autoFastForwardActive && !state.autoFastForwardEngaged;

  return {
    nextState: {
      playerFinishedRealElapsedSec: elapsed,
      autoFastForwardEngaged: state.autoFastForwardEngaged || autoFastForwardActive,
      manuallyOverridden: state.manuallyOverridden,
    },
    autoFastForwardActive,
    justEngaged,
  };
}

/**
 * Marks post-finish auto-8x as manually overridden when a Simulation Mode player
 * clicks a speed button after automatic fast-forward has engaged.
 */
export function markPostFinishAutoSpeedOverridden(
  state: PostFinishAutoSpeedState
): PostFinishAutoSpeedState {
  if (!state.autoFastForwardEngaged) return state;
  return {
    ...state,
    manuallyOverridden: true,
  };
}

/**
 * Resolves the active simulation time multiplier.
 * In Simulation Mode (no BLE trainer attached), 1x/2x/4x/8x speeds are permitted.
 * When a hardware Smart Trainer is connected, race speed is strictly locked to 1x real-time
 * except when post-finish automatic fast-forward engages after the player has crossed the line.
 */
export function getEffectiveSimSpeed(
  requestedSpeed: SimSpeedMultiplier,
  isTrainerConnected: boolean,
  postFinishAutoFastForward: boolean = false
): SimSpeedMultiplier {
  if (postFinishAutoFastForward) {
    return POST_FINISH_AUTO_FAST_FORWARD_SPEED;
  }
  if (isTrainerConnected) {
    return 1;
  }
  return SIM_SPEED_OPTIONS.includes(requestedSpeed) ? requestedSpeed : 1;
}

export const MAX_FRAME_DT_SECONDS = 0.05;
export const TARGET_SIM_SUBSTEP_SECONDS = 1 / 30;
export const MAX_SUBSTEPS_PER_FRAME = 8;
export const MAX_SIM_WALL_BUDGET_MS = 22.0;

export interface SimulationStepPlan {
  effectiveSimSpeed: SimSpeedMultiplier;
  clampedFrameDt: number;
  totalSimDt: number;
  subSteps: number;
  stepDt: number;
}

/**
 * Computes a bounded simulation substep plan for an animation frame.
 * Clamps raw frame delta to <= 50ms and caps substeps per render frame so 4x and 8x
 * modes maintain smooth 60 FPS rendering without falling into a frame-time death spiral.
 */
export function computeSimulationStepPlan(
  rawDtSeconds: number,
  requestedSpeed: SimSpeedMultiplier,
  isTrainerConnected: boolean,
  postFinishAutoFastForward: boolean = false
): SimulationStepPlan {
  const effectiveSimSpeed = getEffectiveSimSpeed(
    requestedSpeed,
    isTrainerConnected,
    postFinishAutoFastForward
  );
  const safeRawDt = Number.isFinite(rawDtSeconds) && rawDtSeconds > 0 ? rawDtSeconds : 0;
  const clampedFrameDt = Math.min(safeRawDt, MAX_FRAME_DT_SECONDS);
  if (clampedFrameDt <= 0) {
    return {
      effectiveSimSpeed,
      clampedFrameDt: 0,
      totalSimDt: 0,
      subSteps: 0,
      stepDt: 0,
    };
  }

  const totalSimDt = clampedFrameDt * effectiveSimSpeed;
  const subSteps = Math.min(
    MAX_SUBSTEPS_PER_FRAME,
    Math.max(1, Math.ceil(totalSimDt / TARGET_SIM_SUBSTEP_SECONDS))
  );
  // Cap individual physics step to <= 0.05s for numerical stability even at max substep cap
  const stepDt = Math.min(0.05, totalSimDt / subSteps);

  return {
    effectiveSimSpeed,
    clampedFrameDt,
    totalSimDt: stepDt * subSteps,
    subSteps,
    stepDt,
  };
}

/**
 * Resolves visual road & scenery scroll multiplier.
 * Simulation Mode uses true 1.0x road speed, while Trainer Mode keeps 2.0x kinetic scenery scroll.
 */
export function resolveSceneryScrollMultiplier(isTrainerConnected: boolean): number {
  return isTrainerConnected
    ? TRAINER_SCENERY_SCROLL_MULTIPLIER
    : SIMULATION_SCENERY_SCROLL_MULTIPLIER;
}
