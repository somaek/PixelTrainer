/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { getEffectiveProtectGapThresholds } from '../career/dsExecutionGrader.ts';
import { getPelotonGroupLookup } from './drafting.ts';
import { isLeaderTeamRole } from './roster.ts';
import type { PelotonGroup, RiderState, StageJob } from './types.ts';

export interface RideTelemetryReadout {
  avgSpeedKph: number;
  avgSpeedLabel: string;
  distanceRiddenKm: number;
  distanceRiddenLabel: string;
}

export interface ComputeRideTelemetryParams {
  distanceMeters: number;
  elapsedSeconds: number;
  isStandingZero?: boolean;
}

/**
 * Computes consistent bike-computer average speed (km/h) and distance ridden (km)
 * from cumulative distance and active elapsed race time.
 */
export function computeRideTelemetryReadout(
  params: ComputeRideTelemetryParams
): RideTelemetryReadout {
  const safeDistM =
    Number.isFinite(params.distanceMeters) && params.distanceMeters > 0
      ? params.distanceMeters
      : 0;
  const safeElapsedSec =
    Number.isFinite(params.elapsedSeconds) && params.elapsedSeconds > 0
      ? params.elapsedSeconds
      : 0;

  const distanceRiddenKm = safeDistM / 1000;
  const avgSpeedKph =
    params.isStandingZero || safeElapsedSec < 1 || safeDistM <= 0
      ? 0
      : (safeDistM / safeElapsedSec) * 3.6;

  return {
    avgSpeedKph,
    avgSpeedLabel: avgSpeedKph.toFixed(1),
    distanceRiddenKm,
    distanceRiddenLabel: `${distanceRiddenKm.toFixed(1)} km`,
  };
}

export type ProtectedLeaderProximityTone = 'good' | 'warn' | 'alert';

export interface ProtectedLeaderProximity {
  leaderId: string;
  leaderPrefix: string;
  leaderName: string;
  leaderLabel: string;
  /** Signed meters: positive = leader ahead of player, negative = leader behind player */
  signedGapMeters: number;
  absGapMeters: number;
  direction: 'on-wheel' | 'ahead' | 'behind';
  sameGroup: boolean;
  leaderGroupNumber: number | null;
  shortGapText: string;
  tone: ProtectedLeaderProximityTone;
}

function getLastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

function getLeaderPrefix(role?: RiderState['teamRole']): string {
  if (role === 'leader') return 'L1';
  if (role === 'secondary-leader') return 'L2';
  if (role === 'third-leader') return 'L3';
  return 'L1';
}

/**
 * True whenever the domestique's current stage objective is centered on a protected leader
 * (protect L1/L2/L3, lead-out, active pilot lock, or active team sprint/mountain train).
 */
export function isLeaderFocusedDomestiqueObjective(
  stageJob: StageJob | undefined,
  hasActiveLeaderLink: boolean = false
): boolean {
  if (hasActiveLeaderLink) return true;
  if (!stageJob) return true;
  return (
    stageJob === 'protect-leader' ||
    stageJob === 'protect-secondary' ||
    stageJob === 'protect-third' ||
    stageJob === 'lead-out'
  );
}

export interface BuildProtectedLeaderProximityParams {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  stageJob?: StageJob;
  protectedLeaderId?: string | null;
  gradePct?: number;
}

function resolveProtectedLeaderForHud(
  player: RiderState,
  allRiders: RiderState[],
  stageJob?: StageJob,
  explicitLeaderId?: string | null
): RiderState | undefined {
  const candidates = allRiders.filter(
    (r) =>
      r.id !== player.id &&
      r.team &&
      r.team === player.team &&
      isLeaderTeamRole(r.teamRole) &&
      !r.hasFinished
  );
  if (candidates.length === 0) return undefined;

  if (player.pilotedLeaderId) {
    const piloted = candidates.find((r) => r.id === player.pilotedLeaderId);
    if (piloted) return piloted;
  }

  const targetId = explicitLeaderId || player.careerProtectedLeaderId;
  if (targetId) {
    const explicit = candidates.find((r) => r.id === targetId);
    if (explicit) return explicit;
  }

  const job = stageJob ?? player.stageJob;
  if (job === 'protect-secondary') {
    return (
      candidates.find((r) => r.teamRole === 'secondary-leader') ||
      candidates.find((r) => r.teamRole === 'leader') ||
      candidates[0]
    );
  }
  if (job === 'protect-third') {
    return (
      candidates.find((r) => r.teamRole === 'third-leader') ||
      candidates.find((r) => r.teamRole === 'secondary-leader') ||
      candidates.find((r) => r.teamRole === 'leader') ||
      candidates[0]
    );
  }
  return (
    candidates.find((r) => r.teamRole === 'leader') ||
    candidates.find((r) => r.teamRole === 'secondary-leader') ||
    candidates.find((r) => r.teamRole === 'third-leader') ||
    candidates[0]
  );
}

/**
 * Computes an always-on leader distance & group readout for the Domestique DS HUD card
 * whenever the player has a leader-focused domestique objective.
 */
export function buildProtectedLeaderProximity(
  params: BuildProtectedLeaderProximityParams
): ProtectedLeaderProximity | null {
  const { player, allRiders, groups, stageJob, protectedLeaderId, gradePct } = params;
  if (
    !player ||
    player.raceMode !== 'team' ||
    player.teamRole !== 'domestique' ||
    player.hasFinished
  ) {
    return null;
  }

  const inActiveTrain = Boolean(
    player.sprintTrainStatus && player.sprintTrainStatus !== 'IDLE'
  );
  const hasActiveLink = Boolean(player.pilotedLeaderId || inActiveTrain);
  const effectiveJob = stageJob ?? player.stageJob;
  if (!isLeaderFocusedDomestiqueObjective(effectiveJob, hasActiveLink)) {
    return null;
  }

  const leader = resolveProtectedLeaderForHud(player, allRiders, effectiveJob, protectedLeaderId);
  if (!leader) return null;

  const lookup = getPelotonGroupLookup(allRiders, groups);
  const myGroupIdx = lookup.groupIdxByRiderId.get(player.id) ?? -1;
  const leaderGroupIdx = lookup.groupIdxByRiderId.get(leader.id) ?? -1;
  const sameGroup =
    myGroupIdx !== -1 && leaderGroupIdx !== -1
      ? myGroupIdx === leaderGroupIdx
      : groups.length <= 1;
  const leaderGroupNumber = leaderGroupIdx >= 0 ? leaderGroupIdx + 1 : null;

  const signedGapMeters = leader.distance - player.distance;
  const absGapMeters = Math.round(Math.abs(signedGapMeters));
  const direction: ProtectedLeaderProximity['direction'] =
    absGapMeters <= 1 ? 'on-wheel' : signedGapMeters > 0 ? 'ahead' : 'behind';

  const gapPhrase =
    direction === 'on-wheel'
      ? 'ON WHEEL'
      : direction === 'ahead'
      ? `${absGapMeters}m AHEAD`
      : `${absGapMeters}m BEHIND`;

  const shortGapText =
    !sameGroup && leaderGroupNumber !== null
      ? `GRP ${leaderGroupNumber} · ${gapPhrase}`
      : gapPhrase;

  const effectiveGradePct =
    gradePct !== undefined && Number.isFinite(gradePct)
      ? gradePct
      : (player.currentGradient ?? 0) * 100;
  const { gainMaxGapM, steadyMaxGapM } = getEffectiveProtectGapThresholds(effectiveGradePct);

  let tone: ProtectedLeaderProximityTone = 'alert';
  if (sameGroup) {
    if (absGapMeters <= Math.round(gainMaxGapM)) {
      tone = 'good';
    } else if (absGapMeters <= Math.round(steadyMaxGapM)) {
      tone = 'warn';
    }
  }

  const leaderPrefix = getLeaderPrefix(leader.teamRole);
  const leaderName = getLastName(leader.name);

  return {
    leaderId: leader.id,
    leaderPrefix,
    leaderName,
    leaderLabel: `${leaderPrefix} ${leaderName}`,
    signedGapMeters,
    absGapMeters,
    direction,
    sameGroup,
    leaderGroupNumber,
    shortGapText,
    tone,
  };
}
