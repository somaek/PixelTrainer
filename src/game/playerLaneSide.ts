import { RiderState } from './types.ts';
import { PELOTON_POSITIONING_CONFIG } from './pelotonPositioningConfig.ts';

export type PlayerLaneSide = 'left' | 'right';

export const PLAYER_LANE_SIDE_DURATION_SEC = 45.0;

function releaseTeammateTetherOnManualSteer(rider: RiderState): void {
  if (rider.tetheredTeammateId) {
    rider.tetherCooldownTeammateId = rider.tetheredTeammateId;
    rider.tetherReacquireCooldownSec =
      PELOTON_POSITIONING_CONFIG.teammateTether.reacquireCooldownSec;
    rider.tetheredTeammateId = null;
    rider.tetheredTeammateName = null;
  }
  rider.surgeSlipSurplusSec = 0;
  rider.surgeSlipSide = 0;
  rider.surgeSlipTimerSec = 0;
  rider.surgeSlipBlockerId = null;
}

/**
 * Resolves whether the player's tactical Left/Right road-side preference is currently active,
 * yielding automatically during higher-priority maneuvers (rotate-off, attack/bridge, or sprint).
 */
export function getEffectivePlayerLaneSide(
  rider: Pick<
    RiderState,
    | 'isPlayer'
    | 'hasFinished'
    | 'playerLaneSide'
    | 'playerLaneSideTimer'
    | 'pacelinePhase'
    | 'pacelineRotationState'
    | 'targetRole'
    | 'sprintElapsedSeconds'
  >
): PlayerLaneSide | null {
  if (!rider.isPlayer || rider.hasFinished) return null;
  const side = rider.playerLaneSide;
  if (side !== 'left' && side !== 'right') return null;
  if (
    typeof rider.playerLaneSideTimer === 'number' &&
    Number.isFinite(rider.playerLaneSideTimer) &&
    rider.playerLaneSideTimer <= 0
  ) {
    return null;
  }

  // Yield to rotate-off, attacks/bridges, or sprints
  const isRotatingOff =
    rider.pacelinePhase === 'rotating-off' ||
    (rider.pacelineRotationState !== undefined &&
      rider.pacelineRotationState !== 'WORKING_LINE');
  if (isRotatingOff) return null;

  if (
    rider.targetRole === 'attack' ||
    rider.targetRole === 'bridge' ||
    rider.targetRole === 'follow-attack'
  ) {
    return null;
  }

  if ((rider.sprintElapsedSeconds ?? 0) > 0) {
    return null;
  }

  return side;
}

/**
 * Handles directional Left / Right keyboard step:
 * - If already holding the opposite side, tapping the opposite key cancels back to Center ('null').
 * - If at Center, engages the requested side for 45 seconds and cleanly releases any teammate wheel-tether.
 * - If already holding the same side, refreshes the 45-second timer.
 */
export function applyPlayerLaneSideDirectionStep(
  rider: RiderState,
  direction: PlayerLaneSide
): { side: PlayerLaneSide | null; timerSec: number; changed: boolean } {
  const prevSide = rider.playerLaneSide ?? null;
  if (prevSide !== null && prevSide !== direction) {
    rider.playerLaneSide = null;
    rider.playerLaneSideTimer = 0;
    return { side: null, timerSec: 0, changed: true };
  }
  const prevTimer = rider.playerLaneSideTimer ?? 0;
  rider.playerLaneSide = direction;
  rider.playerLaneSideTimer = PLAYER_LANE_SIDE_DURATION_SEC;
  releaseTeammateTetherOnManualSteer(rider);
  return {
    side: direction,
    timerSec: PLAYER_LANE_SIDE_DURATION_SEC,
    changed: prevSide !== direction || Math.abs(prevTimer - PLAYER_LANE_SIDE_DURATION_SEC) > 0.01,
  };
}

/**
 * Sets the player's tactical road side explicitly (used by clickable Left / Center / Right HUD buttons).
 */
export function setPlayerLaneSideExplicit(
  rider: RiderState,
  side: PlayerLaneSide | null
): { side: PlayerLaneSide | null; timerSec: number; changed: boolean } {
  const prevSide = rider.playerLaneSide ?? null;
  if (side === null) {
    const changed = prevSide !== null || (rider.playerLaneSideTimer ?? 0) > 0;
    rider.playerLaneSide = null;
    rider.playerLaneSideTimer = 0;
    return { side: null, timerSec: 0, changed };
  }
  const prevTimer = rider.playerLaneSideTimer ?? 0;
  rider.playerLaneSide = side;
  rider.playerLaneSideTimer = PLAYER_LANE_SIDE_DURATION_SEC;
  releaseTeammateTetherOnManualSteer(rider);
  return {
    side,
    timerSec: PLAYER_LANE_SIDE_DURATION_SEC,
    changed: prevSide !== side || Math.abs(prevTimer - PLAYER_LANE_SIDE_DURATION_SEC) > 0.01,
  };
}

/**
 * Advances the 45-second road-side preference timer.
 * Automatically clears back to Center (null) when expired or when the rider is no longer player/active.
 * Returns true if an active preference expired to Center on this step.
 */
export function stepPlayerLaneSideTimer(rider: RiderState, dtSeconds: number): boolean {
  const side = rider.playerLaneSide ?? null;
  if (!side) {
    if ((rider.playerLaneSideTimer ?? 0) !== 0) rider.playerLaneSideTimer = 0;
    return false;
  }
  if (!rider.isPlayer || rider.hasFinished) {
    rider.playerLaneSide = null;
    rider.playerLaneSideTimer = 0;
    return false;
  }
  const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
  const nextTimer = Math.max(
    0,
    (typeof rider.playerLaneSideTimer === 'number' && Number.isFinite(rider.playerLaneSideTimer)
      ? rider.playerLaneSideTimer
      : PLAYER_LANE_SIDE_DURATION_SEC) - dt
  );
  if (nextTimer <= 0) {
    rider.playerLaneSide = null;
    rider.playerLaneSideTimer = 0;
    return true;
  }
  rider.playerLaneSideTimer = nextTimer;
  return false;
}

export function clearPlayerLaneSide(rider: RiderState): void {
  rider.playerLaneSide = null;
  rider.playerLaneSideTimer = 0;
}
