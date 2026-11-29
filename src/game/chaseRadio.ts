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

export type PelotonChaseRadioTier = 'calm' | 'organized' | 'urgent';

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
}

/**
 * Evaluates whether AI teams in the main peloton have organized a chase train, escalated to full
 * pursuit, or brought a breakaway back within sight, emitting concise cooldown-gated Race Radio
 * callouts without cluttering the HUD.
 */
export function evaluatePelotonChaseRadioUpdate(
  params: PelotonChaseRadioEvalParams
): RaceCommentary | null {
  const { groups, allRiders, elapsedSeconds, totalDistanceKm, state } = params;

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

  if (ignorableEarly || threat.gapMeters <= 20 || threat.severity === 'calm') {
    state.activeTier = 'calm';
    if (threat.gapMeters <= 20) {
      state.wasChasingWithSignificantGap = false;
    }
    return null;
  }

  const controllingTeams = getControllingTeamsForGroup(pelotonGroup, allRiders, groups);
  const designatedPacers = getDesignatedControllingPacerIdsForGroup(
    pelotonGroup,
    allRiders,
    groups
  );

  if (controllingTeams.length === 0 || designatedPacers.size < 2) {
    return null;
  }

  const isUrgent =
    threat.severity === 'urgent' ||
    (threat.distToGoMeters <= 10000 && threat.gapSeconds >= 15);
  const isOrganized =
    isUrgent ||
    threat.severity === 'chase' ||
    (threat.severity === 'watch' &&
      (threat.terrainKind === 'flat' || threat.terrainKind === 'rolling') &&
      threat.gapSeconds >= 40);

  if (!isOrganized) {
    return null;
  }

  if (threat.gapSeconds >= 32) {
    state.wasChasingWithSignificantGap = true;
  }

  const desiredTier: PelotonChaseRadioTier = isUrgent ? 'urgent' : 'organized';
  const teamsKey = controllingTeams.join('|');
  const sinceLastSec = elapsedSeconds - state.lastAnnouncementTimeSec;

  // Escalation (calm/organized -> urgent) uses a 30s cooldown; initial launch uses 45s cooldown
  if (desiredTier === 'urgent' && state.activeTier !== 'urgent' && sinceLastSec >= 30) {
    state.activeTier = 'urgent';
    state.lastTeamsKey = teamsKey;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    const teamLabel = formatTeamList(controllingTeams);
    const kmLeft = Math.max(0.5, threat.distToGoMeters / 1000).toFixed(1);
    const verb = controllingTeams.length > 1 ? 'ramp up full pursuit' : 'ramps up full pursuit';
    return {
      id: `peloton-chase-urgent-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: ${teamLabel} ${verb} — breakaway at ${formatGapClock(threat.gapSeconds)} with ${kmLeft} km to go!`,
      importance: 'attack',
    };
  }

  if (desiredTier === 'organized' && state.activeTier === 'calm' && sinceLastSec >= 45) {
    state.activeTier = 'organized';
    state.lastTeamsKey = teamsKey;
    state.lastAnnouncementTimeSec = elapsedSeconds;
    const teamLabel = formatTeamList(controllingTeams);
    const verb = controllingTeams.length > 1 ? 'organize a chase train' : 'organizes a chase train';
    return {
      id: `peloton-chase-org-${Math.round(elapsedSeconds)}`,
      timestampSec: elapsedSeconds,
      distanceKm: pelotonGroup.leadDistance / 1000,
      message: `📻 Race Radio: ${teamLabel} ${verb} at the front of the peloton — breakaway at ${formatGapClock(threat.gapSeconds)}.`,
      importance: 'normal',
    };
  }

  // Keep state synced if tier settles back down from urgent -> organized without spamming
  if (desiredTier === 'organized' && state.activeTier === 'urgent' && threat.gapSeconds < threat.dynamicLeashSeconds * 0.9) {
    state.activeTier = 'organized';
    state.lastTeamsKey = teamsKey;
  }

  return null;
}
