/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PelotonGroup, RaceCommentary, RiderState } from './types.ts';
import {
  evaluateBreakawayThreatForGroup,
  getControllingTeamsForGroup,
  getDesignatedControllingPacerIdsForGroup,
  isLowThreatEarlyBreakawayGroup,
  isTeamPelotonGroup,
} from './drafting.ts';

export type PelotonChaseRadioTier = 'calm' | 'organized' | 'urgent' | 'full-gas';

export interface PelotonChaseRadioState {
  activeTier: PelotonChaseRadioTier;
  lastTeamsKey: string;
  lastAnnouncementTimeSec: number;
  wasChasingWithSignificantGap: boolean;
  lastClosingCalloutTimeSec: number;
}

export function createPelotonChaseRadioState(): PelotonChaseRadioState {
  return {
    activeTier: 'calm',
    lastTeamsKey: '',
    lastAnnouncementTimeSec: -999,
    wasChasingWithSignificantGap: false,
    lastClosingCalloutTimeSec: -999,
  };
}

function formatShortTeamName(teamName: string): string {
  const trimmed = teamName.trim();
  if (trimmed.length <= 20) return trimmed;
  // Keep readable short form (e.g. "UAE Team Emirates XRG" -> "UAE Team Emirates")
  const words = trimmed.split(/\s+/);
  let out = words[0] || trimmed;
  for (let i = 1; i < words.length; i++) {
    if (`${out} ${words[i]}`.length <= 20) {
      out = `${out} ${words[i]}`;
    } else {
      break;
    }
  }
  return out;
}

function formatTeamList(teams: string[]): string {
  const short = teams.slice(0, 3).map(formatShortTeamName);
  if (short.length === 0) return 'The peloton';
  if (short.length === 1) return short[0];
  if (short.length === 2) return `${short[0]} & ${short[1]}`;
  return `${short[0]}, ${short[1]} & ${short[2]}`;
}

function formatGapClock(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export interface PelotonChaseRadioEvalParams {
  groups: PelotonGroup[];
  allRiders: RiderState[];
  elapsedSeconds: number;
  totalDistanceKm: number;
  state: PelotonChaseRadioState;
  allowUserTeamAutoCoalition?: boolean;
}

/**
 * Evaluates whether AI teams in the main peloton have organized a chase coalition, escalated to
 * URGENT pursuit, gone FULL_GAS on the front, or brought a breakaway back within sight, emitting
 * concise cooldown-gated Race Radio callouts without cluttering the HUD.
 */
export function evaluatePelotonChaseRadioUpdate(
  params: PelotonChaseRadioEvalParams
): RaceCommentary | null {
  const {
    groups,
    allRiders,
    elapsedSeconds,
    totalDistanceKm,
    state,
    allowUserTeamAutoCoalition = false,
  } = params;

  if (groups.length < 2) {
    state.activeTier = 'calm';
    state.lastTeamsKey = '';
    state.wasChasingWithSignificantGap = false;
    return null;
  }

  // Locate the main multi-team peloton behind the breakaway (groups[0])
  const riderById = new Map<string, RiderState>();
  for (let i = 0; i < allRiders.length; i++) {
    riderById.set(allRiders[i].id, allRiders[i]);
  }

  let pelotonIdx = -1;
  let pelotonSize = 0;
  for (let gIdx = 1; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    const gRiders: RiderState[] = [];
    for (let k = 0; k < g.riderIds.length; k++) {
      const r = riderById.get(g.riderIds[k]);
      if (r && !r.hasFinished) gRiders.push(r);
    }
    if (isTeamPelotonGroup(gRiders) && gRiders.length > pelotonSize) {
      pelotonSize = gRiders.length;
      pelotonIdx = gIdx;
    }
  }

  if (pelotonIdx === -1) {
    state.activeTier = 'calm';
    state.wasChasingWithSignificantGap = false;
    return null;
  }

  const breakGroup = groups[0];
  const pelotonGroup = groups[pelotonIdx];
  const threat = evaluateBreakawayThreatForGroup(
    breakGroup,
    pelotonGroup,
    allRiders,
    totalDistanceKm
  );
  const ignorableEarly = isLowThreatEarlyBreakawayGroup(
    breakGroup,
    pelotonGroup,
    allRiders,
    totalDistanceKm
  );

  // Check if the breakaway was previously being chased from >= 32s and is now nearly caught (<= 16s)
  if (
    state.wasChasingWithSignificantGap &&
    threat.gapMeters > 15 &&
    threat.gapSeconds <= 16 &&
    elapsedSeconds - state.lastClosingCalloutTimeSec >= 60
  ) {
    state.wasChasingWithSignificantGap = false;
    state.lastClosingCalloutTimeSec = elapsedSeconds;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    return {
      id: `peloton-chase-closing-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: The chase train has the breakaway in sight — gap down to ${formatGapClock(threat.gapSeconds)}!`,
      importance: 'normal',
    };
  }

  if (ignorableEarly || threat.gapMeters <= 20 || (threat.severity === 'calm' && threat.chaseState === 'CONTROLLED')) {
    state.activeTier = 'calm';
    if (threat.gapMeters <= 20) {
      state.wasChasingWithSignificantGap = false;
    }
    return null;
  }

  const coalitionOpts = { allowUserTeamAutoCoalition };
  const controllingTeams = getControllingTeamsForGroup(
    pelotonGroup,
    allRiders,
    groups,
    coalitionOpts
  );
  const designatedPacers = getDesignatedControllingPacerIdsForGroup(
    pelotonGroup,
    allRiders,
    groups,
    coalitionOpts
  );

  if (controllingTeams.length === 0 || designatedPacers.size < 2) {
    return null;
  }

  const isFullGas = threat.chaseState === 'FULL_GAS';
  const isUrgent = !isFullGas && threat.chaseState === 'URGENT';
  const isOrganized =
    isFullGas ||
    isUrgent ||
    threat.severity === 'chase' ||
    threat.severity === 'urgent' ||
    (threat.severity === 'watch' &&
      (threat.terrainKind === 'flat' || threat.terrainKind === 'rolling') &&
      threat.gapSeconds >= 40);

  if (!isOrganized) {
    return null;
  }

  if (threat.gapSeconds >= 32) {
    state.wasChasingWithSignificantGap = true;
  }

  const desiredTier: PelotonChaseRadioTier = isFullGas
    ? 'full-gas'
    : isUrgent
    ? 'urgent'
    : 'organized';
  const teamsKey = controllingTeams.join('|');
  const sinceLastSec = elapsedSeconds - state.lastAnnouncementTimeSec;
  const teamCount = controllingTeams.length;
  const teamWord = teamCount === 1 ? 'team' : 'teams';
  const teamLabel = formatTeamList(controllingTeams);
  const kmLeft = Math.max(0.5, threat.distToGoMeters / 1000).toFixed(1);

  // Resolve the active front puller for vivid sacrificial pull callouts
  const activePullerId =
    pelotonGroup.pacelineState?.activePullerId ||
    Array.from(designatedPacers)[0];
  const activePuller = activePullerId ? riderById.get(activePullerId) : undefined;
  const activePullerName = activePuller?.name || teamLabel;

  // Escalation to FULL_GAS (Panic Mode): 25s cooldown
  if (desiredTier === 'full-gas' && state.activeTier !== 'full-gas' && sinceLastSec >= 25) {
    state.activeTier = 'full-gas';
    state.lastTeamsKey = teamsKey;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    return {
      id: `peloton-chase-fullgas-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: ${activePullerName} goes full gas on the front to close the gap — ${teamCount} ${teamWord} in full pursuit (${formatGapClock(threat.gapSeconds)}, ${kmLeft} km to go)!`,
      importance: 'attack',
    };
  }

  // Escalation to URGENT (Multi-team ramp-up): 30s cooldown from calm/organized
  if (
    desiredTier === 'urgent' &&
    (state.activeTier === 'calm' || state.activeTier === 'organized') &&
    sinceLastSec >= 30
  ) {
    state.activeTier = 'urgent';
    state.lastTeamsKey = teamsKey;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    return {
      id: `peloton-chase-urgent-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: Peloton ramps up the chase — ${teamCount} ${teamWord} on the front (${teamLabel}, breakaway at ${formatGapClock(threat.gapSeconds)}, ${kmLeft} km to go)!`,
      importance: 'normal',
    };
  }

  // Initial CONTROLLED organized launch: 45s cooldown
  if (desiredTier === 'organized' && state.activeTier === 'calm' && sinceLastSec >= 45) {
    state.activeTier = 'organized';
    state.lastTeamsKey = teamsKey;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    const verb = teamCount > 1 ? 'organize a chase train' : 'organizes a chase train';
    return {
      id: `peloton-chase-org-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: ${teamLabel} ${verb} at the front of the peloton — breakaway at ${formatGapClock(threat.gapSeconds)}.`,
      importance: 'normal',
    };
  }

  // Keep state synced if urgency settles back down without spamming
  if (
    desiredTier === 'urgent' &&
    state.activeTier === 'full-gas' &&
    threat.kmRemaining > 15 &&
    threat.gapSeconds < threat.kmRemaining * 6.0
  ) {
    state.activeTier = 'urgent';
    state.lastTeamsKey = teamsKey;
  } else if (
    desiredTier === 'organized' &&
    (state.activeTier === 'urgent' || state.activeTier === 'full-gas') &&
    threat.kmRemaining > 30 &&
    threat.gapSeconds < threat.kmRemaining * 4.5
  ) {
    state.activeTier = 'organized';
    state.lastTeamsKey = teamsKey;
  }

  return null;
}
