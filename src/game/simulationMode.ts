/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type SimSpeedMultiplier = 1 | 2 | 4 | 8;

export const SIM_SPEED_OPTIONS: readonly SimSpeedMultiplier[] = [1, 2, 4, 8];

export const TRAINER_SCENERY_SCROLL_MULTIPLIER = 2.0;
export const SIMULATION_SCENERY_SCROLL_MULTIPLIER = 1.0;

/**
 * Resolves the active simulation time multiplier.
 * In Simulation Mode (no BLE trainer attached), 1x/2x/4x/8x speeds are permitted.
 * When a hardware Smart Trainer is connected, race speed is strictly locked to 1x real-time.
 */
export function getEffectiveSimSpeed(
  requestedSpeed: SimSpeedMultiplier,
  isTrainerConnected: boolean
): SimSpeedMultiplier {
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
  isTrainerConnected: boolean
): SimulationStepPlan {
  const effectiveSimSpeed = getEffectiveSimSpeed(requestedSpeed, isTrainerConnected);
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
