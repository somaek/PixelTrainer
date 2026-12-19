/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { BreakawayCoopChoice, PelotonGroup, RiderState } from './types.ts';
import { isGroupRideRider } from './groupRide.ts';
import { getActiveTeamPullingDomsInGroup } from './drafting.ts';

export const BREAKAWAY_COOP_MIN_RIDERS = 2;
export const BREAKAWAY_COOP_MAX_RIDERS = 6;
export const BREAKAWAY_ENTRY_DEBOUNCE_SEC = 2.0;
export const BREAKAWAY_EXIT_RESET_SEC = 3.0;
export const BREAKAWAY_BANNER_AUTO_HIDE_SEC = 15.0;

export interface BreakawayCoopSessionState {
  inSmallGroup: boolean;
  groupId: string | null;
  groupSize: number;
  groupHarmony: number;
  hasPullingDomestique: boolean;
  defaultChoice: BreakawayCoopChoice;
  activeChoice: BreakawayCoopChoice;
  userPickedChoice: boolean;
  bannerVisible: boolean;
  bannerRemainingSec: number;
  entryStableSec: number;
  exitUnstableSec: number;
}

export interface SmallBreakawayContext {
  qualified: boolean;
  group: PelotonGroup | null;
  groupRiders: RiderState[];
  hasPullingDomestique: boolean;
  defaultChoice: BreakawayCoopChoice;
}

export function createInitialBreakawayCoopSession(): BreakawayCoopSessionState {
  return {
    inSmallGroup: false,
    groupId: null,
    groupSize: 0,
    groupHarmony: 100,
    hasPullingDomestique: false,
    defaultChoice: 'pull',
    activeChoice: 'pull',
    userPickedChoice: false,
    bannerVisible: false,
    bannerRemainingSec: 0,
    entryStableSec: 0,
    exitUnstableSec: 0,
  };
}

/**
 * Evaluates whether the player is currently inside a qualifying small group / breakaway (2–6 riders)
 * and resolves the smart default stance:
 * - 'sit-in' when the player is a protected team leader with an active pulling domestique in the group
 * - 'pull' otherwise
 */
export function evaluateSmallBreakawayContext(params: {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  isNeutralized?: boolean;
}): SmallBreakawayContext {
  const { player, allRiders, groups, isNeutralized = false } = params;
  if (!player || player.hasFinished || isNeutralized || isGroupRideRider(player)) {
    return {
      qualified: false,
      group: null,
      groupRiders: [],
      hasPullingDomestique: false,
      defaultChoice: 'pull',
    };
  }

  const group = groups.find((g) => g.riderIds.includes(player.id)) ?? null;
  if (!group) {
    return {
      qualified: false,
      group: null,
      groupRiders: [],
      hasPullingDomestique: false,
      defaultChoice: 'pull',
    };
  }

  const groupRiders = allRiders.filter(
    (r) => !r.hasFinished && group.riderIds.includes(r.id)
  );
  const qualified =
    groupRiders.length >= BREAKAWAY_COOP_MIN_RIDERS &&
    groupRiders.length <= BREAKAWAY_COOP_MAX_RIDERS;

  if (!qualified) {
    return {
      qualified: false,
      group,
      groupRiders,
      hasPullingDomestique: false,
      defaultChoice: 'pull',
    };
  }

  const hasPullingDomestique =
    getActiveTeamPullingDomsInGroup(player, groupRiders).length > 0;
  const defaultChoice: BreakawayCoopChoice = hasPullingDomestique ? 'sit-in' : 'pull';

  return {
    qualified: true,
    group,
    groupRiders,
    hasPullingDomestique,
    defaultChoice,
  };
}

/**
 * Advances the breakaway cooperation session state cleanly across simulation ticks.
 * - Uses `simDtSeconds` for breakaway entry/exit stability debouncing (2s entry / 3s exit)
 * - Uses `realDtSeconds` for the 15s banner auto-hide timer so 4x/8x sim speed never rushes the prompt
 */
export function stepBreakawayCoopSession(
  prev: BreakawayCoopSessionState,
  params: {
    player: RiderState | undefined;
    allRiders: RiderState[];
    groups: PelotonGroup[];
    isNeutralized?: boolean;
    simDtSeconds: number;
    realDtSeconds: number;
  }
): BreakawayCoopSessionState {
  const {
    player,
    allRiders,
    groups,
    isNeutralized = false,
    simDtSeconds,
    realDtSeconds,
  } = params;

  const ctx = evaluateSmallBreakawayContext({
    player,
    allRiders,
    groups,
    isNeutralized,
  });

  if (ctx.qualified && ctx.group) {
    const liveHarmony = Math.max(0, Math.min(100, Math.round(ctx.group.harmony ?? 100)));
    const groupSize = ctx.groupRiders.length;

    if (!prev.inSmallGroup) {
      const nextEntryStable = prev.entryStableSec + Math.max(0, simDtSeconds);
      if (player) {
        player.breakawayCoopChoice = ctx.defaultChoice;
      }

      if (nextEntryStable >= BREAKAWAY_ENTRY_DEBOUNCE_SEC) {
        return {
          inSmallGroup: true,
          groupId: ctx.group.id,
          groupSize,
          groupHarmony: liveHarmony,
          hasPullingDomestique: ctx.hasPullingDomestique,
          defaultChoice: ctx.defaultChoice,
          activeChoice: ctx.defaultChoice,
          userPickedChoice: false,
          bannerVisible: true,
          bannerRemainingSec: BREAKAWAY_BANNER_AUTO_HIDE_SEC,
          entryStableSec: nextEntryStable,
          exitUnstableSec: 0,
        };
      }

      return {
        ...prev,
        groupId: ctx.group.id,
        groupSize,
        groupHarmony: liveHarmony,
        hasPullingDomestique: ctx.hasPullingDomestique,
        defaultChoice: ctx.defaultChoice,
        activeChoice: ctx.defaultChoice,
        entryStableSec: nextEntryStable,
        exitUnstableSec: 0,
      };
    }

    // Already inside an established small breakaway session
    let nextBannerVisible = prev.bannerVisible;
    let nextBannerRemaining = prev.bannerRemainingSec;
    if (nextBannerVisible) {
      nextBannerRemaining = Math.max(0, prev.bannerRemainingSec - Math.max(0, realDtSeconds));
      if (nextBannerRemaining <= 0) {
        nextBannerVisible = false;
      }
    }

    const nextActiveChoice = prev.userPickedChoice
      ? prev.activeChoice
      : prev.bannerVisible
      ? ctx.defaultChoice
      : prev.activeChoice;

    if (player) {
      player.breakawayCoopChoice = nextActiveChoice;
    }

    return {
      ...prev,
      inSmallGroup: true,
      groupId: ctx.group.id,
      groupSize,
      groupHarmony: liveHarmony,
      hasPullingDomestique: ctx.hasPullingDomestique,
      defaultChoice: ctx.defaultChoice,
      activeChoice: nextActiveChoice,
      bannerVisible: nextBannerVisible,
      bannerRemainingSec: nextBannerRemaining,
      exitUnstableSec: 0,
    };
  }

  // Not currently in a qualifying 2–6 rider breakaway
  if (prev.inSmallGroup) {
    const nextExitUnstable = prev.exitUnstableSec + Math.max(0, simDtSeconds);
    if (nextExitUnstable >= BREAKAWAY_EXIT_RESET_SEC) {
      if (player) {
        player.breakawayCoopChoice = undefined;
      }
      return createInitialBreakawayCoopSession();
    }
    return {
      ...prev,
      entryStableSec: 0,
      exitUnstableSec: nextExitUnstable,
    };
  }

  if (player && player.breakawayCoopChoice !== undefined) {
    player.breakawayCoopChoice = undefined;
  }

  if (prev.entryStableSec > 0 || prev.bannerVisible) {
    return createInitialBreakawayCoopSession();
  }
  return prev;
}

/**
 * Applies an explicit player choice ('pull' | 'sit-in') for the current small breakaway,
 * dismissing the pop-up banner and reconciling paceline turn ownership immediately.
 */
export function applyPlayerBreakawayCoopChoice(params: {
  session: BreakawayCoopSessionState;
  choice: BreakawayCoopChoice;
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
}): BreakawayCoopSessionState {
  const { session, choice, player, allRiders, groups } = params;
  if (player) {
    player.breakawayCoopChoice = choice;
    const myGroup = groups.find((g) => g.riderIds.includes(player.id));
    if (myGroup && myGroup.pacelineState) {
      const pState = myGroup.pacelineState;
      const groupRiders = allRiders.filter(
        (r) => !r.hasFinished && myGroup.riderIds.includes(r.id)
      );

      if (choice === 'sit-in') {
        pState.queue = pState.queue.filter((id) => id !== player.id);
        player.pacelinePhase = 'following';
        player.playerRotateOffTimer = 0;
        player.rotatingTimer = 0;
        player.pacelineLaneTargetM = 0.0;
        if (pState.activePullerId === player.id) {
          const nextCandidate = groupRiders
            .filter((r) => r.id !== player.id && r.pacelinePhase !== 'rotating-off' && !r.isBonked)
            .sort((a, b) => b.distance - a.distance)[0];
          if (nextCandidate) {
            pState.activePullerId = nextCandidate.id;
            pState.phaseTimer = 0;
            nextCandidate.pacelinePhase = 'pulling';
            nextCandidate.pacelineLaneTargetM = 0.0;
          }
        }
      } else if (choice === 'pull') {
        if (!pState.queue.includes(player.id)) {
          pState.queue = [...pState.queue, player.id];
        }
      }
    }
  }

  return {
    ...session,
    activeChoice: choice,
    userPickedChoice: true,
    bannerVisible: false,
    bannerRemainingSec: 0,
  };
}

/**
 * Dismisses the Breakaway Choice Banner while retaining the active default choice.
 */
export function dismissBreakawayCoopBanner(
  session: BreakawayCoopSessionState
): BreakawayCoopSessionState {
  return {
    ...session,
    bannerVisible: false,
    bannerRemainingSec: 0,
  };
}
