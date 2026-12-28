/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type EscortFormationMode = 'camp-escort' | 'pacer-wheels';

export const DEFAULT_ESCORT_MAX_ACCEL_MPS2 = 1.4;
export const DEFAULT_ESCORT_MAX_DECEL_MPS2 = 1.8;
export const ESCORT_CAMP_EXIT_PCT_CP = 0.85;
export const ESCORT_PACER_EXIT_PCT_CP = 0.80;

export interface WorkoutEscortTeammateInput {
  id: string;
  posMeters: number;
  speedMps: number;
  laneOffset: number;
}

export interface WorkoutEscortStepInput {
  playerPosMeters: number;
  playerSpeedMps: number;
  targetPctCp: number;
  isWarmupOrCooldown: boolean;
  teammateIds: string[];
  currentTeammates: WorkoutEscortTeammateInput[];
}

export interface WorkoutEscortTeammateTarget {
  id: string;
  slotIndex: number;
  targetSpeedMps: number;
  targetPosMeters: number;
  longOffsetM: number;
  laneOffsetM: number;
  appliedAccelMps2: number;
}

export interface WorkoutEscortState {
  mode: EscortFormationMode;
  maxAccelMps2: number;
  maxDecelMps2: number;
  slotTargets: Record<string, { longOffsetM: number; laneOffsetM: number }>;
}

export interface WorkoutEscortStepResult {
  state: WorkoutEscortState;
  formationMode: EscortFormationMode;
  targets: WorkoutEscortTeammateTarget[];
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function createWorkoutEscortState(options?: {
  maxAccelMps2?: number;
  maxDecelMps2?: number;
}): WorkoutEscortState {
  return {
    mode: 'camp-escort',
    maxAccelMps2:
      typeof options?.maxAccelMps2 === 'number' &&
      Number.isFinite(options.maxAccelMps2) &&
      options.maxAccelMps2 > 0
        ? options.maxAccelMps2
        : DEFAULT_ESCORT_MAX_ACCEL_MPS2,
    maxDecelMps2:
      typeof options?.maxDecelMps2 === 'number' &&
      Number.isFinite(options.maxDecelMps2) &&
      options.maxDecelMps2 > 0
        ? options.maxDecelMps2
        : DEFAULT_ESCORT_MAX_DECEL_MPS2,
    slotTargets: {},
  };
}

export function resolveEscortFormationMode(
  prevMode: EscortFormationMode,
  targetPctCp: number,
  isWarmupOrCooldown: boolean
): EscortFormationMode {
  if (isWarmupOrCooldown || targetPctCp < ESCORT_PACER_EXIT_PCT_CP) {
    return 'camp-escort';
  }
  if (!isWarmupOrCooldown && targetPctCp >= ESCORT_CAMP_EXIT_PCT_CP) {
    return 'pacer-wheels';
  }
  return prevMode;
}

export function getTargetSlotGeometry(
  mode: EscortFormationMode,
  slotIndex: number
): { longOffsetM: number; laneOffsetM: number } {
  if (mode === 'pacer-wheels') {
    switch (slotIndex) {
      case 0:
        return { longOffsetM: 1.8, laneOffsetM: 0.25 };
      case 1:
        return { longOffsetM: 3.4, laneOffsetM: -0.25 };
      case 2:
        return { longOffsetM: -1.5, laneOffsetM: 1.05 };
      case 3:
        return { longOffsetM: -2.3, laneOffsetM: -1.05 };
      case 4:
        return { longOffsetM: -3.0, laneOffsetM: 0.95 };
      default:
        return {
          longOffsetM: -3.0 - (slotIndex - 4) * 1.8,
          laneOffsetM: slotIndex % 2 === 0 ? 1.0 : -1.0,
        };
    }
  }

  switch (slotIndex) {
    case 0:
      return { longOffsetM: 0.0, laneOffsetM: 1.05 };
    case 1:
      return { longOffsetM: -1.8, laneOffsetM: -0.95 };
    case 2:
      return { longOffsetM: 0.6, laneOffsetM: -1.1 };
    case 3:
      return { longOffsetM: -3.2, laneOffsetM: 0.9 };
    default:
      return {
        longOffsetM: -3.2 - Math.floor((slotIndex - 2) / 2) * 2.0,
        laneOffsetM: slotIndex % 2 === 0 ? -1.0 : 1.0,
      };
  }
}

export function stepWorkoutEscort(
  state: WorkoutEscortState,
  input: WorkoutEscortStepInput,
  dtSeconds: number
): WorkoutEscortStepResult {
  const dt = Math.max(0, Math.min(0.5, Number.isFinite(dtSeconds) ? dtSeconds : 0));
  const nextMode = resolveEscortFormationMode(
    state.mode,
    input.targetPctCp,
    input.isWarmupOrCooldown
  );

  const mateById = new Map<string, WorkoutEscortTeammateInput>();
  for (const mate of input.currentTeammates) {
    mateById.set(mate.id, mate);
  }

  const slotAlpha = dt > 0 ? 1 - Math.exp(-dt * 1.4) : 1;
  const omega = 0.75; // Critically damped spring-follow (zeta = 1.0)
  const nextSlotTargets: Record<string, { longOffsetM: number; laneOffsetM: number }> = {};
  const targets: WorkoutEscortTeammateTarget[] = [];

  for (let slotIndex = 0; slotIndex < input.teammateIds.length; slotIndex++) {
    const id = input.teammateIds[slotIndex];
    const mate = mateById.get(id);
    if (!mate) continue;

    const desiredSlot = getTargetSlotGeometry(nextMode, slotIndex);
    const prevSlot = state.slotTargets[id];
    const smoothLongOffsetM = prevSlot
      ? prevSlot.longOffsetM + (desiredSlot.longOffsetM - prevSlot.longOffsetM) * slotAlpha
      : desiredSlot.longOffsetM;
    const smoothLaneOffsetM = prevSlot
      ? prevSlot.laneOffsetM + (desiredSlot.laneOffsetM - prevSlot.laneOffsetM) * slotAlpha
      : desiredSlot.laneOffsetM;

    nextSlotTargets[id] = {
      longOffsetM: smoothLongOffsetM,
      laneOffsetM: smoothLaneOffsetM,
    };

    const targetPosMeters = input.playerPosMeters + smoothLongOffsetM;
    const posErrorM = targetPosMeters - mate.posMeters;
    const velErrorMps = input.playerSpeedMps - mate.speedMps;

    let rawAccel: number;
    if (input.playerSpeedMps < 0.25 && Math.abs(posErrorM) < 3.0 && mate.speedMps < 0.5) {
      rawAccel = dt > 0 ? (0 - mate.speedMps) / Math.max(dt, 0.25) : 0;
    } else {
      rawAccel = omega * omega * posErrorM + 2 * omega * velErrorMps;
    }

    const appliedAccelMps2 = clamp(rawAccel, -state.maxDecelMps2, state.maxAccelMps2);
    const maxSpeedCap = Math.max(input.playerSpeedMps + 3.5, 22.0);
    const targetSpeedMps = clamp(mate.speedMps + appliedAccelMps2 * dt, 0, maxSpeedCap);

    targets.push({
      id,
      slotIndex,
      targetSpeedMps,
      targetPosMeters,
      longOffsetM: smoothLongOffsetM,
      laneOffsetM: smoothLaneOffsetM,
      appliedAccelMps2,
    });
  }

  return {
    state: {
      ...state,
      mode: nextMode,
      slotTargets: nextSlotTargets,
    },
    formationMode: nextMode,
    targets,
  };
}
