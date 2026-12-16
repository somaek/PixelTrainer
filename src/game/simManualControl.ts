/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AeroPosture, RiderState } from './types.ts';
import { isGroupRideRider } from './groupRide.ts';
import {
  GEL_ABSORPTION_DURATION_SEC,
  GEL_GLYCOGEN_FRACTION,
  GEL_GLYCOGEN_RESTORE_PERCENT,
  getRiderActiveGelRemaining,
  getRiderGels,
  setRiderGels,
} from './nutrition.ts';
import { tryApplyDirectStatusEmoji } from './badgeCooldown.ts';

export type SimPowerControlMode = 'ai-auto' | 'manual';
export type ManualPowerCapReason = 'none' | 'w-prime' | 'bonked';

export interface ManualEffortPreset {
  id: 'coast' | 'easy' | 'cp' | 'attack' | 'sprint';
  label: string;
  title: string;
  watts: number;
}

export interface ResolveManualSimPowerParams {
  requestedWatts: number;
  criticalPower: number;
  maxSprintPower: number;
  wPrimeBal: number;
  glycogenPercent: number;
  isBonked: boolean;
  gradient: number;
  speedMps: number;
  isGroupRide?: boolean;
  hasGapOffFront?: boolean;
}

export interface ResolveManualSimPowerResult {
  requestedWatts: number;
  effectiveWatts: number;
  maxAllowedWatts: number;
  capReason: ManualPowerCapReason;
  posture: AeroPosture;
  targetRole: 'attack' | 'pull' | 'draft';
  isMovingUp: boolean;
}

export interface ConsumePlayerGelResult {
  consumed: boolean;
  reason: 'ok' | 'finished' | 'empty' | 'absorbing';
  queuedPercent: number;
  restoredPercent: number;
  newGlycogenPercent: number;
  activeGelRemaining: number;
  gelsRemaining: number;
  gels: number;
  clearedBonk: boolean;
}

export const MANUAL_WATTS_STEP = 5;
export const MANUAL_WATTS_KEYBOARD_NUDGE = 25;
export const MANUAL_BONK_POWER_CP_RATIO = 0.65;
export const PLAYER_ATTACK_OFF_FRONT_GAP_M = 3.5;
export const PLAYER_MOVING_UP_CP_RATIO = 1.22;

/**
 * Returns true only when the player has physically opened clear road off the front
 * of their active group (or is sprinting / riding solo), preventing normal move-up
 * accelerations inside the middle or back of the bunch from firing Attack flags.
 */
export function hasPlayerOpenedAttackGapOffFront(
  player: Pick<RiderState, 'id' | 'distance' | 'team' | 'sprintElapsedSeconds'>,
  groupRiders: ReadonlyArray<Pick<RiderState, 'id' | 'distance' | 'team' | 'hasFinished'>>
): boolean {
  if ((player.sprintElapsedSeconds ?? 0) > 0) return true;
  const otherActive = groupRiders.filter(
    (r) => !r.hasFinished && r.id !== player.id
  );
  if (otherActive.length === 0) return true;
  const rivals = player.team
    ? otherActive.filter((r) => r.team !== player.team)
    : otherActive;
  const peers = rivals.length > 0 ? rivals : otherActive;
  let maxPeerDist = -Infinity;
  for (let i = 0; i < peers.length; i++) {
    if (peers[i].distance > maxPeerDist) {
      maxPeerDist = peers[i].distance;
    }
  }
  if (!Number.isFinite(maxPeerDist)) return true;
  return player.distance - maxPeerDist >= PLAYER_ATTACK_OFF_FRONT_GAP_M;
}

function roundToStep(value: number, step = MANUAL_WATTS_STEP): number {
  return Math.max(0, Math.round(value / step) * step);
}

/**
 * Determines whether the player rider is permitted to issue Team Orders ([1]-[4]).
 * - Group Rides use keys [1]-[5] for paceline pace controls -> allowed.
 * - Domestiques in team races follow DS orders rather than commanding teammates -> NOT allowed.
 * - Team Leaders and Solo riders -> allowed.
 */
export function canIssueTeamOrders(
  rider: Pick<RiderState, 'teamRole' | 'raceMode'> | null | undefined
): boolean {
  if (!rider) return false;
  if (isGroupRideRider(rider)) return true;
  return rider.teamRole !== 'domestique';
}

/**
 * Returns true if the active player is riding as a Domestique in a non-Group Ride race.
 */
export function isPlayerDomestiqueMode(
  rider: Pick<RiderState, 'teamRole' | 'raceMode'> | null | undefined
): boolean {
  if (!rider) return false;
  return rider.teamRole === 'domestique' && !isGroupRideRider(rider);
}

/**
 * Builds the 5 quick effort presets anchored to the rider's Critical Power and Max Sprint Power.
 */
export function buildManualEffortPresets(
  criticalPower: number,
  maxSprintPower: number
): ManualEffortPreset[] {
  const cp = Math.max(100, Math.round(criticalPower || 300));
  const maxSprint = Math.max(cp, roundToStep(maxSprintPower || cp * 2.5));
  const easyWatts = Math.min(maxSprint, roundToStep(cp * 0.65));
  const cpWatts = Math.min(maxSprint, roundToStep(cp));
  const attackWatts = Math.min(maxSprint, Math.max(cpWatts + MANUAL_WATTS_STEP, roundToStep(cp * 1.3)));

  return [
    {
      id: 'coast',
      label: '0W',
      title: 'Coast / Soft-pedal (0W)',
      watts: 0,
    },
    {
      id: 'easy',
      label: 'Easy',
      title: `Endurance / Draft (${easyWatts}W · ~65% CP)`,
      watts: easyWatts,
    },
    {
      id: 'cp',
      label: 'CP',
      title: `Threshold / Critical Power (${cpWatts}W · 100% CP)`,
      watts: cpWatts,
    },
    {
      id: 'attack',
      label: 'Attack',
      title: `Attack Surge (${attackWatts}W · ~130% CP)`,
      watts: attackWatts,
    },
    {
      id: 'sprint',
      label: 'Sprint',
      title: `Full Sprint (${maxSprint}W · 100% Max)`,
      watts: maxSprint,
    },
  ];
}

/**
 * Clamps a manual computer wattage target to the rider's valid [0, maxSprintPower] range.
 */
export function clampManualSimWatts(watts: number, maxSprintPower: number): number {
  const maxSprint = Math.max(100, Math.round(maxSprintPower || 1000));
  if (!Number.isFinite(watts)) return 0;
  return Math.max(0, Math.min(maxSprint, Math.round(watts)));
}

/**
 * Resolves effective wattage, physiological caps, aerodynamic posture, and tactical role
 * for a player riding manually via the computer AI Sim watts slider.
 *
 * Full pro physics rules:
 * - Bonked or Glycogen <= 0%: hard capped at 65% CP (`capReason = 'bonked'`).
 * - W' Balance <= 0 J: capped at 100% CP (`capReason = 'w-prime'` when requesting above CP).
 * - Otherwise: full slider range up to `maxSprintPower`.
 */
export function resolveManualSimPower(
  params: ResolveManualSimPowerParams
): ResolveManualSimPowerResult {
  const {
    requestedWatts,
    criticalPower,
    maxSprintPower,
    wPrimeBal,
    glycogenPercent,
    isBonked,
    gradient,
    speedMps,
    isGroupRide = false,
    hasGapOffFront = true,
  } = params;

  const cp = Math.max(100, Math.round(criticalPower || 300));
  const maxSprint = Math.max(cp, Math.round(maxSprintPower || cp * 2.5));
  const clampedRequest = clampManualSimWatts(requestedWatts, maxSprint);

  let maxAllowedWatts = maxSprint;
  let effectiveWatts = clampedRequest;
  let capReason: ManualPowerCapReason = 'none';

  if (isBonked || glycogenPercent <= 0) {
    maxAllowedWatts = Math.round(cp * MANUAL_BONK_POWER_CP_RATIO);
    effectiveWatts = Math.min(clampedRequest, maxAllowedWatts);
    capReason = 'bonked';
  } else if (wPrimeBal <= 0) {
    maxAllowedWatts = cp;
    effectiveWatts = Math.min(clampedRequest, maxAllowedWatts);
    capReason = clampedRequest > maxAllowedWatts ? 'w-prime' : 'none';
  }

  let posture: AeroPosture = 'hoods';
  if (effectiveWatts <= 5 && gradient < -0.03) {
    posture = 'super-tuck';
  } else if (gradient < -0.03 && speedMps > 13.5 && effectiveWatts <= cp * 0.85) {
    posture = 'aero-tuck';
  } else if (gradient > 0.08 || effectiveWatts >= maxSprint * 0.85) {
    posture = 'standing';
  } else if (effectiveWatts >= cp * 1.15 || speedMps > 13.0) {
    posture = 'drops';
  }

  let targetRole: 'attack' | 'pull' | 'draft' = 'draft';
  let isMovingUp = false;
  if (!isGroupRide && effectiveWatts >= cp * 1.28 && hasGapOffFront) {
    targetRole = 'attack';
  } else if (!isGroupRide && effectiveWatts >= cp * PLAYER_MOVING_UP_CP_RATIO) {
    targetRole = 'pull';
    isMovingUp = true;
  } else if (effectiveWatts >= cp * 0.88 || isGroupRide) {
    targetRole = 'pull';
  }

  return {
    requestedWatts: clampedRequest,
    effectiveWatts,
    maxAllowedWatts,
    capReason,
    posture,
    targetRole,
    isMovingUp,
  };
}

/**
 * Triggers manual energy gel intake for the player rider.
 * Requires `gels > 0` and `activeGelRemaining === 0` (strict 1-gel-at-a-time gut cap — no stacking).
 * Decrements `gels` by 1 and queues `activeGelRemaining = 0.12` (12% glycogen absorbed over 900s).
 */
export function consumePlayerGel(rider: RiderState): ConsumePlayerGelResult {
  const currentGels = getRiderGels(rider);
  const currentGlycogen = Math.max(0, Math.min(100, rider.glycogenPercent ?? 100));
  const currentActiveGel = getRiderActiveGelRemaining(rider);

  if (rider.hasFinished) {
    return {
      consumed: false,
      reason: 'finished',
      queuedPercent: 0,
      restoredPercent: 0,
      newGlycogenPercent: currentGlycogen,
      activeGelRemaining: currentActiveGel,
      gelsRemaining: currentGels,
      gels: currentGels,
      clearedBonk: false,
    };
  }

  if (currentGels <= 0) {
    return {
      consumed: false,
      reason: 'empty',
      queuedPercent: 0,
      restoredPercent: 0,
      newGlycogenPercent: currentGlycogen,
      activeGelRemaining: currentActiveGel,
      gelsRemaining: 0,
      gels: 0,
      clearedBonk: false,
    };
  }

  if (currentActiveGel > 0) {
    return {
      consumed: false,
      reason: 'absorbing',
      queuedPercent: 0,
      restoredPercent: 0,
      newGlycogenPercent: currentGlycogen,
      activeGelRemaining: currentActiveGel,
      gelsRemaining: currentGels,
      gels: currentGels,
      clearedBonk: false,
    };
  }

  const nextGels = setRiderGels(rider, currentGels - 1);
  rider.activeGelRemaining = GEL_GLYCOGEN_FRACTION;
  rider.gelAbsorptionDurationSec =
    rider.gelAbsorptionDurationSec || GEL_ABSORPTION_DURATION_SEC;
  rider.gelCooldown = 0;

  tryApplyDirectStatusEmoji(rider, '🍌', 2.2, 15.0);
  rider.recentSpeech = 'Taking a gel!';
  rider.recentSpeechTimer = 2.0;

  return {
    consumed: true,
    reason: 'ok',
    queuedPercent: GEL_GLYCOGEN_RESTORE_PERCENT,
    restoredPercent: GEL_GLYCOGEN_RESTORE_PERCENT,
    newGlycogenPercent: currentGlycogen,
    activeGelRemaining: rider.activeGelRemaining,
    gelsRemaining: nextGels,
    gels: nextGels,
    clearedBonk: false,
  };
}
