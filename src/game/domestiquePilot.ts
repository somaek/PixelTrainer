/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { BIKE_LENGTH } from './physics.ts';
import { PELOTON_POSITIONING_CONFIG } from './pelotonPositioningConfig.ts';
import { isLeaderTeamRole } from './roster.ts';
import type { PelotonGroup, RiderState } from './types.ts';

export type DomestiquePilotReleaseReason =
  | 'manual-toggle'
  | 'leader-launched'
  | 'gap-broken'
  | 'leader-bonked'
  | 'pilot-bonked'
  | 'pilot-behind'
  | 'train-entered'
  | 'finished'
  | 'ineligible';

export type DomestiquePilotLeaderStatus = 'locked' | 'closing' | 'stretched' | 'easing-back';

export interface DomestiquePilotRuntimeState {
  active: boolean;
  leaderId: string | null;
  behindLeaderTimerSec: number;
  gapStretchTimerSec: number;
  lastReleaseReason: DomestiquePilotReleaseReason | null;
}

export interface DomestiquePilotHudStatus {
  visible: boolean;
  active: boolean;
  canEngage: boolean;
  readyLeaderId: string | null;
  readyLeaderName: string | null;
  activeLeaderId: string | null;
  activeLeaderName: string | null;
  wheelGapM: number | null;
  overshootAheadM: number | null;
  leaderStatus: DomestiquePilotLeaderStatus | null;
  disabledReason: string | null;
}

export interface DomestiquePilotRadioNotice {
  message: string;
  importance: 'normal' | 'attack';
}

export interface DomestiquePilotUpdateResult {
  nextState: DomestiquePilotRuntimeState;
  hud: DomestiquePilotHudStatus;
  releasedReason: DomestiquePilotReleaseReason | null;
  radioNotice: DomestiquePilotRadioNotice | null;
}

export interface DomestiquePilotToggleResult {
  nextState: DomestiquePilotRuntimeState;
  hud: DomestiquePilotHudStatus;
  toggled: boolean;
  engaged: boolean;
  releasedReason: DomestiquePilotReleaseReason | null;
  radioNotice: DomestiquePilotRadioNotice | null;
}

export interface DomestiquePilotContextParams {
  state: DomestiquePilotRuntimeState;
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  isGroupRide?: boolean;
  isChaingang?: boolean;
  isSoloRace?: boolean;
}

export function createInitialDomestiquePilotState(): DomestiquePilotRuntimeState {
  return {
    active: false,
    leaderId: null,
    behindLeaderTimerSec: 0,
    gapStretchTimerSec: 0,
    lastReleaseReason: null,
  };
}

function getRiderLastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

function getLeaderRolePriority(role?: RiderState['teamRole']): number {
  if (role === 'leader') return 0;
  if (role === 'secondary-leader') return 1;
  if (role === 'third-leader') return 2;
  return 3;
}

function getExpectedLeaderRoleForStageJob(
  stageJob?: RiderState['stageJob']
): RiderState['teamRole'] | null {
  if (stageJob === 'protect-leader') return 'leader';
  if (stageJob === 'protect-secondary') return 'secondary-leader';
  if (stageJob === 'protect-third') return 'third-leader';
  return null;
}

export function isDomestiquePilotEligiblePlayer(
  player: RiderState | undefined,
  isGroupRide = false,
  isChaingang = false,
  isSoloRace = false
): player is RiderState {
  if (!player) return false;
  if (isGroupRide || isChaingang || isSoloRace) return false;
  if (player.raceMode !== 'team') return false;
  if (player.teamRole !== 'domestique') return false;
  if (!player.team) return false;
  return true;
}

function isRiderInActiveTrain(rider: RiderState): boolean {
  return Boolean(rider.sprintTrainStatus && rider.sprintTrainStatus !== 'IDLE');
}

export function hasLeaderLaunchedAway(leader: RiderState): boolean {
  if (isRiderInActiveTrain(leader)) return true;
  if (
    leader.targetRole === 'attack' ||
    leader.targetRole === 'bridge' ||
    leader.targetRole === 'follow-attack'
  ) {
    return true;
  }
  if ((leader.sprintElapsedSeconds ?? 0) > 0) return true;
  if ((leader.attackCommitTimer ?? 0) > 0) return true;
  if (leader.contestingBannerId) return true;
  return false;
}

function findGroupIndexForRider(riderId: string, groups: PelotonGroup[]): number {
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].riderIds.includes(riderId)) {
      return i;
    }
  }
  return -1;
}

function areRidersInSameGroup(
  playerId: string,
  leaderId: string,
  groups: PelotonGroup[]
): boolean {
  if (groups.length === 0) return true;
  const pIdx = findGroupIndexForRider(playerId, groups);
  const lIdx = findGroupIndexForRider(leaderId, groups);
  if (pIdx === -1 || lIdx === -1) return true;
  return pIdx === lIdx;
}

export function isLeaderInDomestiqueDraftPocket(
  player: RiderState,
  leader: RiderState,
  sameGroup: boolean
): boolean {
  if (!sameGroup) return false;
  const cfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
  const dAhead = player.distance - leader.distance;
  if (dAhead < cfg.engageLongMinM || dAhead > cfg.engageLongMaxM) return false;
  const pLane = typeof player.lane3dM === 'number' && Number.isFinite(player.lane3dM) ? player.lane3dM : 0;
  const lLane = typeof leader.lane3dM === 'number' && Number.isFinite(leader.lane3dM) ? leader.lane3dM : 0;
  const latDiff = Math.abs(pLane - lLane);
  if (latDiff > cfg.engageLatMaxM) return false;

  // Treat leader as inside our draft pocket when wheel-locked/draft-seeking onto us,
  // receiving measurable slipstream behind us, or seated cleanly inside our geometric wake cone.
  if (
    leader.wheelLockLeaderId === player.id ||
    leader.draftLeaderId === player.id ||
    leader.protectTargetKey === player.id
  ) {
    return true;
  }
  if ((leader.draftBenefit ?? 0) >= cfg.engageMinDraftBenefit) {
    return true;
  }
  return dAhead <= 5.5 && latDiff <= 0.95;
}

export function findReadyPilotLeader(
  player: RiderState,
  allRiders: RiderState[],
  groups: PelotonGroup[]
): RiderState | null {
  if (!player.team || player.hasFinished || player.isBonked || isRiderInActiveTrain(player)) {
    return null;
  }

  const expectedJobRole = getExpectedLeaderRoleForStageJob(player.stageJob);
  let bestLeader: RiderState | null = null;
  let bestTier = Infinity;
  let bestRolePri = Infinity;
  let bestDist = Infinity;

  for (let i = 0; i < allRiders.length; i++) {
    const cand = allRiders[i];
    if (
      cand.id === player.id ||
      cand.team !== player.team ||
      !isLeaderTeamRole(cand.teamRole) ||
      cand.hasFinished ||
      cand.isBonked ||
      hasLeaderLaunchedAway(cand)
    ) {
      continue;
    }

    const sameGroup = areRidersInSameGroup(player.id, cand.id, groups);
    if (!isLeaderInDomestiqueDraftPocket(player, cand, sameGroup)) {
      continue;
    }

    const tier =
      player.careerProtectedLeaderId && cand.id === player.careerProtectedLeaderId
        ? 0
        : expectedJobRole && cand.teamRole === expectedJobRole
        ? 1
        : 2;
    const rolePri = getLeaderRolePriority(cand.teamRole);
    const dAhead = player.distance - cand.distance;

    if (
      tier < bestTier ||
      (tier === bestTier && rolePri < bestRolePri) ||
      (tier === bestTier && rolePri === bestRolePri && dAhead < bestDist)
    ) {
      bestLeader = cand;
      bestTier = tier;
      bestRolePri = rolePri;
      bestDist = dAhead;
    }
  }

  return bestLeader;
}

function syncPilotLinksOnRiders(
  allRiders: RiderState[],
  player: RiderState | undefined,
  activeLeaderId: string | null
): void {
  const playerId = player?.id ?? null;
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (playerId && r.id === playerId) {
      r.pilotedLeaderId = activeLeaderId;
      r.pilotedByRiderId = null;
    } else if (activeLeaderId && playerId && r.id === activeLeaderId) {
      r.pilotedByRiderId = playerId;
      r.pilotedLeaderId = null;
    } else {
      if (r.pilotedLeaderId) r.pilotedLeaderId = null;
      if (r.pilotedByRiderId) r.pilotedByRiderId = null;
    }
  }
}

function classifyPilotLeaderStatus(
  centerGapM: number,
  wheelGapM: number
): DomestiquePilotLeaderStatus {
  if (centerGapM < 0.25) return 'easing-back';
  if (wheelGapM <= 1.25) return 'locked';
  if (wheelGapM <= 4.25) return 'closing';
  return 'stretched';
}

export function buildDomestiquePilotHudStatus(
  params: DomestiquePilotContextParams
): DomestiquePilotHudStatus {
  const {
    state,
    player,
    allRiders,
    groups,
    isGroupRide = false,
    isChaingang = false,
    isSoloRace = false,
  } = params;

  if (!isDomestiquePilotEligiblePlayer(player, isGroupRide, isChaingang, isSoloRace)) {
    return {
      visible: false,
      active: false,
      canEngage: false,
      readyLeaderId: null,
      readyLeaderName: null,
      activeLeaderId: null,
      activeLeaderName: null,
      wheelGapM: null,
      overshootAheadM: null,
      leaderStatus: null,
      disabledReason: null,
    };
  }

  if (state.active && state.leaderId) {
    const activeLeader = allRiders.find((r) => r.id === state.leaderId) ?? null;
    if (activeLeader) {
      const centerGapM = player.distance - activeLeader.distance;
      const wheelGapM = Math.max(0, centerGapM - BIKE_LENGTH);
      const overshootAheadM = centerGapM < 0 ? Math.abs(centerGapM) : null;
      return {
        visible: true,
        active: true,
        canEngage: true,
        readyLeaderId: activeLeader.id,
        readyLeaderName: getRiderLastName(activeLeader.name),
        activeLeaderId: activeLeader.id,
        activeLeaderName: getRiderLastName(activeLeader.name),
        wheelGapM,
        overshootAheadM,
        leaderStatus: classifyPilotLeaderStatus(centerGapM, wheelGapM),
        disabledReason: null,
      };
    }
  }

  if (player.hasFinished) {
    return {
      visible: true,
      active: false,
      canEngage: false,
      readyLeaderId: null,
      readyLeaderName: null,
      activeLeaderId: null,
      activeLeaderName: null,
      wheelGapM: null,
      overshootAheadM: null,
      leaderStatus: null,
      disabledReason: 'Stage finished',
    };
  }

  if (player.isBonked) {
    return {
      visible: true,
      active: false,
      canEngage: false,
      readyLeaderId: null,
      readyLeaderName: null,
      activeLeaderId: null,
      activeLeaderName: null,
      wheelGapM: null,
      overshootAheadM: null,
      leaderStatus: null,
      disabledReason: 'Recover from bonk before piloting',
    };
  }

  if (isRiderInActiveTrain(player)) {
    return {
      visible: true,
      active: false,
      canEngage: false,
      readyLeaderId: null,
      readyLeaderName: null,
      activeLeaderId: null,
      activeLeaderName: null,
      wheelGapM: null,
      overshootAheadM: null,
      leaderStatus: null,
      disabledReason: 'Unavailable while inside an active Train',
    };
  }

  const readyLeader = findReadyPilotLeader(player, allRiders, groups);
  if (readyLeader) {
    return {
      visible: true,
      active: false,
      canEngage: true,
      readyLeaderId: readyLeader.id,
      readyLeaderName: getRiderLastName(readyLeader.name),
      activeLeaderId: null,
      activeLeaderName: null,
      wheelGapM: Math.max(0, player.distance - readyLeader.distance - BIKE_LENGTH),
      overshootAheadM: null,
      leaderStatus: null,
      disabledReason: null,
    };
  }

  return {
    visible: true,
    active: false,
    canEngage: false,
    readyLeaderId: null,
    readyLeaderName: null,
    activeLeaderId: null,
    activeLeaderName: null,
    wheelGapM: null,
    overshootAheadM: null,
    leaderStatus: null,
    disabledReason: 'Put your leader in your draft pocket to enable Pilot',
  };
}

export function toggleDomestiquePilot(
  params: DomestiquePilotContextParams
): DomestiquePilotToggleResult {
  const {
    state,
    player,
    allRiders,
    groups,
    isGroupRide = false,
    isChaingang = false,
    isSoloRace = false,
  } = params;

  if (!isDomestiquePilotEligiblePlayer(player, isGroupRide, isChaingang, isSoloRace)) {
    syncPilotLinksOnRiders(allRiders, player, null);
    const nextState = createInitialDomestiquePilotState();
    return {
      nextState,
      hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
      toggled: false,
      engaged: false,
      releasedReason: null,
      radioNotice: null,
    };
  }

  if (state.active && state.leaderId) {
    const prevLeader = allRiders.find((r) => r.id === state.leaderId);
    const leaderLast = prevLeader ? getRiderLastName(prevLeader.name) : 'Leader';
    syncPilotLinksOnRiders(allRiders, player, null);
    const nextState: DomestiquePilotRuntimeState = {
      active: false,
      leaderId: null,
      behindLeaderTimerSec: 0,
      gapStretchTimerSec: 0,
      lastReleaseReason: 'manual-toggle',
    };
    return {
      nextState,
      hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
      toggled: true,
      engaged: false,
      releasedReason: 'manual-toggle',
      radioNotice: {
        message: `📻 DS Radio: Pilot released — ${leaderLast} is back on independent racing.`,
        importance: 'normal',
      },
    };
  }

  const readyLeader = findReadyPilotLeader(player, allRiders, groups);
  if (!readyLeader) {
    return {
      nextState: state,
      hud: buildDomestiquePilotHudStatus(params),
      toggled: false,
      engaged: false,
      releasedReason: null,
      radioNotice: null,
    };
  }

  // Engage Pilot Lock: bind player and leader tightly and clear any conflicting solo move-up flags
  readyLeader.isMovingUp = false;
  readyLeader.followTargetId = player.id;
  syncPilotLinksOnRiders(allRiders, player, readyLeader.id);

  const nextState: DomestiquePilotRuntimeState = {
    active: true,
    leaderId: readyLeader.id,
    behindLeaderTimerSec: 0,
    gapStretchTimerSec: 0,
    lastReleaseReason: null,
  };
  const leaderLast = getRiderLastName(readyLeader.name);
  return {
    nextState,
    hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
    toggled: true,
    engaged: true,
    releasedReason: null,
    radioNotice: {
      message: `📻 DS Radio: Pilot locked — ${leaderLast} is glued to your wheel! Guide them up through the pack.`,
      importance: 'normal',
    },
  };
}

export function updateDomestiquePilotState(
  params: DomestiquePilotContextParams & { dtSeconds: number }
): DomestiquePilotUpdateResult {
  const {
    state,
    player,
    allRiders,
    groups,
    dtSeconds,
    isGroupRide = false,
    isChaingang = false,
    isSoloRace = false,
  } = params;

  const dt = Math.max(0, Number.isFinite(dtSeconds) ? dtSeconds : 0);

  if (!isDomestiquePilotEligiblePlayer(player, isGroupRide, isChaingang, isSoloRace)) {
    syncPilotLinksOnRiders(allRiders, player, null);
    const nextState: DomestiquePilotRuntimeState = state.active
      ? {
          active: false,
          leaderId: null,
          behindLeaderTimerSec: 0,
          gapStretchTimerSec: 0,
          lastReleaseReason: 'ineligible',
        }
      : state;
    return {
      nextState,
      hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
      releasedReason: state.active ? 'ineligible' : null,
      radioNotice: null,
    };
  }

  if (!state.active || !state.leaderId) {
    syncPilotLinksOnRiders(allRiders, player, null);
    return {
      nextState: state,
      hud: buildDomestiquePilotHudStatus(params),
      releasedReason: null,
      radioNotice: null,
    };
  }

  const leader = allRiders.find((r) => r.id === state.leaderId);
  const leaderLast = leader ? getRiderLastName(leader.name) : 'Leader';
  const cfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;

  let releaseReason: DomestiquePilotReleaseReason | null = null;
  let radioNotice: DomestiquePilotRadioNotice | null = null;
  let nextBehindTimer = state.behindLeaderTimerSec;
  let nextStretchTimer = state.gapStretchTimerSec ?? 0;

  if (!leader || player.hasFinished || leader.hasFinished) {
    releaseReason = 'finished';
  } else if (player.isBonked) {
    releaseReason = 'pilot-bonked';
    radioNotice = {
      message: `📻 DS Radio: You bonked — ${leaderLast} released from your wheel.`,
      importance: 'normal',
    };
  } else if (leader.isBonked) {
    releaseReason = 'leader-bonked';
    radioNotice = {
      message: `📻 DS Radio: ${leaderLast} hit the wall — Pilot released.`,
      importance: 'normal',
    };
  } else if (isRiderInActiveTrain(player)) {
    releaseReason = 'train-entered';
  } else if (hasLeaderLaunchedAway(leader)) {
    releaseReason = 'leader-launched';
    radioNotice = {
      message: `🚀 ${leaderLast} launched off your wheel — Pilot released!`,
      importance: 'attack',
    };
  } else {
    const sameGroup = areRidersInSameGroup(player.id, leader.id, groups);
    const dAhead = player.distance - leader.distance;
    if (!sameGroup || dAhead > cfg.hardReleaseMaxLongM) {
      releaseReason = 'gap-broken';
      radioNotice = {
        message: `📻 DS Radio: Gap opened to ${leaderLast} — Pilot released.`,
        importance: 'normal',
      };
    } else if (dAhead > cfg.releaseMaxLongM) {
      nextBehindTimer = 0;
      nextStretchTimer += dt;
      if (nextStretchTimer >= cfg.gapStretchGraceSec) {
        releaseReason = 'gap-broken';
        radioNotice = {
          message: `📻 DS Radio: Gap opened to ${leaderLast} — Pilot released.`,
          importance: 'normal',
        };
      }
    } else if (dAhead < -cfg.overshootHardReleaseM) {
      releaseReason = 'pilot-behind';
      radioNotice = {
        message: `📻 DS Radio: ${leaderLast} moved past your wheel — Pilot released.`,
        importance: 'normal',
      };
    } else if (dAhead < -cfg.overshootSoftMarginM) {
      nextStretchTimer = 0;
      nextBehindTimer += dt;
      if (nextBehindTimer >= cfg.behindLeaderGraceSec) {
        releaseReason = 'pilot-behind';
        radioNotice = {
          message: `📻 DS Radio: ${leaderLast} moved past your wheel — Pilot released.`,
          importance: 'normal',
        };
      }
    } else {
      nextBehindTimer = 0;
      nextStretchTimer = 0;
    }
  }

  if (releaseReason) {
    syncPilotLinksOnRiders(allRiders, player, null);
    const nextState: DomestiquePilotRuntimeState = {
      active: false,
      leaderId: null,
      behindLeaderTimerSec: 0,
      gapStretchTimerSec: 0,
      lastReleaseReason: releaseReason,
    };
    return {
      nextState,
      hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
      releasedReason: releaseReason,
      radioNotice,
    };
  }

  // Pilot lock remains active — ensure links stay authoritative on both riders
  syncPilotLinksOnRiders(allRiders, player, leader!.id);
  const nextState: DomestiquePilotRuntimeState =
    nextBehindTimer === state.behindLeaderTimerSec &&
    nextStretchTimer === (state.gapStretchTimerSec ?? 0)
      ? state
      : {
          ...state,
          behindLeaderTimerSec: nextBehindTimer,
          gapStretchTimerSec: nextStretchTimer,
        };
  return {
    nextState,
    hud: buildDomestiquePilotHudStatus({ ...params, state: nextState }),
    releasedReason: null,
    radioNotice: null,
  };
}
