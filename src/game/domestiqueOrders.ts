/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseBanner,
  PelotonGroup,
  RiderState,
  StageTacticalProfile,
  TacticalRole,
  TeamOrder,
} from './types.ts';
import {
  BreakawayThreatAssessment,
  calculateTacticalWattage,
  evaluateBreakawayThreatForGroup,
  getDesignatedControllingPacerIdsForGroup,
  getPelotonGroupLookup,
  shouldTeamHoldFireForTeammateInBreakaway,
} from './drafting.ts';
import {
  getLeadOutTargetLeader,
  getLeadOutTrainRiders,
  isMarkedRivalForJob,
  shouldProtectorDropBack,
} from './ai.ts';
import {
  DOMESTIQUE_STAGE_JOB_OPTIONS,
} from './stageTactics.ts';
import { isLeaderTeamRole } from './roster.ts';

export type DomestiqueOrderUrgency = 'normal' | 'action' | 'urgent' | 'recover';

export interface DomestiqueDsOrder {
  id: string;
  directiveTitle: string;
  roleBadge: string;
  targetRole: TacticalRole;
  /** True only for structured watt-based tasks (timed pulls & lead-outs); false for visual/feel tasks. */
  showWattMeter: boolean;
  targetWatts: number;
  pctCp: number;
  zoneLabel: string;
  message: string;
  urgency: DomestiqueOrderUrgency;
  jobBadge: string;
  jobTitle: string;
  leaderLabel: string;
  leaderStatusText: string;
}

export interface EvaluateDomestiqueDsOrderParams {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  playerTeamOrder?: TeamOrder;
  totalDistanceKm?: number;
  stageProfile?: StageTacticalProfile;
  routeBanners?: CourseBanner[];
  isNeutralized?: boolean;
  neutralPaceCarWatts?: number;
  neutralRemainingKm?: number;
}

function getLastName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

function getRoleShortPrefix(role?: RiderState['teamRole']): string {
  if (role === 'leader') return 'L1';
  if (role === 'secondary-leader') return 'L2';
  if (role === 'third-leader') return 'L3';
  return 'LDR';
}

function formatZoneForPctCp(pctCp: number, role: TacticalRole): string {
  if (role === 'recover' || pctCp < 62) return 'Z1';
  if (pctCp < 78) return 'Z2';
  if (pctCp < 92) return 'Z3';
  if (pctCp <= 106) return 'Z4';
  if (pctCp <= 122) return 'Z5';
  return 'Z6';
}

function formatBreakawayGapClock(seconds: number): string {
  const rounded = Math.max(0, Math.round(seconds));
  if (rounded < 60) return `${rounded}s`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export interface AutonomousDsControllerState {
  currentOrder: TeamOrder;
  lastChangeElapsedSec: number;
  lastReasonKey: string;
}

export function createInitialAutonomousDsState(
  initialOrder: TeamOrder = 'sit-in'
): AutonomousDsControllerState {
  return {
    currentOrder: initialOrder,
    lastChangeElapsedSec: -999,
    lastReasonKey: 'init',
  };
}

export interface EvaluateAutonomousDsOrderParams {
  state: AutonomousDsControllerState;
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  elapsedSeconds: number;
  totalDistanceKm?: number;
  stageProfile?: StageTacticalProfile;
  routeBanners?: CourseBanner[];
  isNeutralized?: boolean;
}

export interface AutonomousDsOrderResult {
  nextState: AutonomousDsControllerState;
  order: TeamOrder;
  changed: boolean;
  radioMessage?: string;
  radioImportance?: 'normal' | 'attack' | 'climb';
}

const DS_ORDER_MIN_DWELL_SECONDS = 15;

/**
 * Autonomous Directeur Sportif (DS) Squad Order Controller for Domestique Mode.
 * Dynamically switches the player's squad between 'sit-in', 'work' (Pace chase/control),
 * and 'chase' (Lead Out) using the same dynamic breakaway leash and smart teammate-in-breakaway
 * logic used by rival AI teams, with anti-flapping hysteresis and DS radio callouts.
 */
export function stepAutonomousDomestiqueDsOrder(
  params: EvaluateAutonomousDsOrderParams
): AutonomousDsOrderResult {
  const {
    state,
    player,
    allRiders,
    groups,
    elapsedSeconds,
    totalDistanceKm = 48.5,
    routeBanners = [],
    isNeutralized = false,
  } = params;

  if (
    !player ||
    player.raceMode !== 'team' ||
    player.teamRole !== 'domestique' ||
    player.hasFinished
  ) {
    return {
      nextState: state,
      order: state.currentOrder,
      changed: false,
    };
  }

  if (isNeutralized) {
    if (state.currentOrder !== 'sit-in') {
      return {
        nextState: {
          currentOrder: 'sit-in',
          lastChangeElapsedSec: elapsedSeconds,
          lastReasonKey: 'neutralized',
        },
        order: 'sit-in',
        changed: true,
      };
    }
    return { nextState: state, order: 'sit-in', changed: false };
  }

  const lookup = getPelotonGroupLookup(allRiders, groups);
  const teamLeaders = allRiders.filter(
    (r) =>
      r.team === player.team &&
      isLeaderTeamRole(r.teamRole) &&
      !r.hasFinished
  );
  const squadLeader =
    teamLeaders.find((r) => r.teamRole === 'leader') ||
    teamLeaders.find((r) => r.teamRole === 'secondary-leader') ||
    teamLeaders.find((r) => r.teamRole === 'third-leader') ||
    teamLeaders[0];

  if (!squadLeader) {
    if (state.currentOrder !== 'sit-in') {
      return {
        nextState: {
          currentOrder: 'sit-in',
          lastChangeElapsedSec: elapsedSeconds,
          lastReasonKey: 'no-leader',
        },
        order: 'sit-in',
        changed: true,
      };
    }
    return { nextState: state, order: 'sit-in', changed: false };
  }

  const leaderGroupIdx = lookup.groupIdxByRiderId.get(squadLeader.id) ?? -1;
  const leaderGroup = leaderGroupIdx >= 0 ? groups[leaderGroupIdx] : undefined;
  const leaderGroupRiders = leaderGroupIdx >= 0 ? lookup.groupRidersByIdx[leaderGroupIdx] ?? [] : [];

  if (!leaderGroup) {
    return { nextState: state, order: state.currentOrder, changed: false };
  }

  const totalDistMeters = Math.max(1000, totalDistanceKm * 1000);
  const leaderTeamMembersInGroup = leaderGroupRiders.filter(
    (r) => r.team === player.team && !r.hasFinished
  );
  const squadDomestiquesInGroup = leaderTeamMembersInGroup.filter(
    (r) => r.teamRole === 'domestique'
  );
  const nonMarkerDoms = squadDomestiquesInGroup.filter(
    (r) => r.stageJob !== 'mark-gc' && r.stageJob !== 'mark-kom'
  );
  const pacerPool = nonMarkerDoms.length > 0 ? nonMarkerDoms : squadDomestiquesInGroup;

  const wRatioOf = (r: RiderState): number =>
    r.wPrimeMax && r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;

  const readyWorkforce = pacerPool.filter((r) => !r.isBonked && wRatioOf(r) >= 0.28);
  const sustainWorkforce = pacerPool.filter((r) => !r.isBonked && wRatioOf(r) >= 0.20);

  const leadOutTarget =
    getLeadOutTargetLeader({
      teamName: player.team,
      groupRiders: leaderGroupRiders,
      focusedUserTeammate: squadLeader,
      upcomingBanners: routeBanners,
      totalDistanceKm,
    }) || squadLeader;

  const targetDistToGoM = Math.max(0, totalDistMeters - leadOutTarget.distance);
  const targetKmLeftText = `${Math.max(0.1, targetDistToGoM / 1000).toFixed(1)} km`;
  const targetLastName = getLastName(leadOutTarget.name);
  const squadLeaderLastName = getLastName(squadLeader.name);

  const hasSprintAmbition =
    leadOutTarget.teamTarget === 'sprint' ||
    leadOutTarget.stageJob === 'earn-sprint-points' ||
    leadOutTarget.stageJob === 'protect-sprint' ||
    (leadOutTarget.sprintRank ?? 99) <= 3;

  // 1. Check Lead-Out ('chase') triggers: finish finale (<= 3.8km) or upcoming intermediate sprint banner
  const frontGapForFinish =
    leaderGroupIdx > 0 && groups[0]
      ? Math.max(0, groups[0].leadDistance - leaderGroup.leadDistance)
      : 0;
  const grad = leadOutTarget.currentGradient ?? 0;
  const finishTerrainFitsLeadOut =
    grad < 0.055 || (targetDistToGoM <= 2200 && grad < 0.075);
  const inFinishLeadOutWindow =
    targetDistToGoM <= 3800 &&
    targetDistToGoM > 250 &&
    (leaderGroupIdx === 0 || frontGapForFinish <= 250) &&
    finishTerrainFitsLeadOut;

  const targetDistKm = leadOutTarget.distance / 1000;
  const upcomingSprintBanner = hasSprintAmbition
    ? routeBanners.find(
        (b) =>
          b.type === 'sprint' &&
          b.distanceKm - targetDistKm >= 0.15 &&
          b.distanceKm - targetDistKm <= 2.2
      )
    : undefined;
  const inSprintBannerLeadOutWindow =
    Boolean(upcomingSprintBanner) && leaderGroupIdx === 0 && grad < 0.06;

  const leadOutWorkforceOk =
    state.currentOrder === 'chase'
      ? sustainWorkforce.length >= 1
      : readyWorkforce.length >= 1;

  let desiredOrder: TeamOrder = 'sit-in';
  let reasonKey = 'conserve';
  let immediateSwitch = false;
  let radioMessage: string | undefined;
  let radioImportance: 'normal' | 'attack' | 'climb' = 'normal';

  let breakThreat: BreakawayThreatAssessment | null = null;
  let holdFireForTeammate = false;
  let hasTeammateUpRoad = false;

  if ((inFinishLeadOutWindow || inSprintBannerLeadOutWindow) && leadOutWorkforceOk) {
    desiredOrder = 'chase';
    reasonKey = inSprintBannerLeadOutWindow ? 'leadout-sprint-banner' : 'leadout-finish';
    immediateSwitch = true;
    radioImportance = 'attack';
    radioMessage = inSprintBannerLeadOutWindow
      ? `📻 DS Radio: Intermediate sprint approaching (${upcomingSprintBanner?.name || 'Sprint'}) — forming the LEAD-OUT train for ${targetLastName}!`
      : `📻 DS Radio: ${targetKmLeftText} to go — switching squad to LEAD OUT for ${targetLastName}!`;
  } else if (leaderGroupIdx > 0 && groups[0]) {
    // 2. Evaluate breakaway ahead of our leader's group using dynamic leash + smart teammate check
    breakThreat = evaluateBreakawayThreatForGroup(
      groups[0],
      leaderGroup,
      allRiders,
      totalDistanceKm
    );

    for (let g = 0; g < leaderGroupIdx && !hasTeammateUpRoad; g++) {
      const fRiders = lookup.groupRidersByIdx[g] ?? [];
      for (let k = 0; k < fRiders.length; k++) {
        const other = fRiders[k];
        if (
          other.team === player.team &&
          !other.hasFinished &&
          other.distance - leaderGroup.leadDistance > 15
        ) {
          hasTeammateUpRoad = true;
          break;
        }
      }
    }

    holdFireForTeammate = shouldTeamHoldFireForTeammateInBreakaway({
      teamName: player.team || '',
      pelotonMembers: leaderTeamMembersInGroup,
      groups,
      myGroupIdx: leaderGroupIdx,
      allRiders,
      threat: breakThreat,
      lookup,
      isAlreadyChasing: state.currentOrder === 'work',
    });

    const engagePace =
      !holdFireForTeammate &&
      readyWorkforce.length >= 1 &&
      (breakThreat.exceedsLeash || breakThreat.isDangerousGap);
    const holdPace =
      state.currentOrder === 'work' &&
      !holdFireForTeammate &&
      sustainWorkforce.length >= 1 &&
      breakThreat.gapMeters > 20 &&
      breakThreat.gapSeconds >= breakThreat.dynamicLeashSeconds * 0.55;

    if (engagePace || holdPace) {
      desiredOrder = 'work';
      reasonKey = breakThreat.severity === 'urgent' ? 'pace-urgent-chase' : 'pace-chase-break';
      immediateSwitch = breakThreat.severity === 'urgent';
      radioImportance = breakThreat.severity === 'urgent' ? 'attack' : 'normal';
      const gapText = formatBreakawayGapClock(breakThreat.gapSeconds);
      const kmLeftText = `${Math.max(0.5, breakThreat.distToGoMeters / 1000).toFixed(1)} km`;
      radioMessage = hasTeammateUpRoad
        ? `📻 DS Radio: Breakaway hit ${gapText} (${kmLeftText} to go) — even with a teammate up front, switching squad to PACE to protect ${squadLeaderLastName}!`
        : `📻 DS Radio: Breakaway is at ${gapText} (${kmLeftText} to go) — switching squad to PACE to reel them in for ${squadLeaderLastName}!`;
    } else if (state.currentOrder !== 'sit-in') {
      desiredOrder = 'sit-in';
      if (sustainWorkforce.length === 0) {
        reasonKey = 'sit-in-recover';
        immediateSwitch = true;
        radioMessage = `📻 DS Radio: Squad W' running low — easing to SIT IN so our domestiques can recover.`;
      } else if (holdFireForTeammate) {
        reasonKey = 'sit-in-teammate-front';
        radioMessage = `📻 DS Radio: Teammate covered up the road and gap is safe — switching squad to SIT IN.`;
      } else {
        reasonKey = 'sit-in-break-controlled';
        radioMessage = `📻 DS Radio: Breakaway brought back inside the leash — easing squad to SIT IN to conserve energy.`;
      }
    }
  } else {
    // 3. Unified front group: optional pre-lead-out tempo setup for a sprinter inside 8km -> 3.8km
    const inSprintSetupWindow =
      hasSprintAmbition &&
      targetDistToGoM <= 8000 &&
      targetDistToGoM > 3800 &&
      grad < 0.05 &&
      (state.currentOrder === 'work' ? sustainWorkforce.length >= 1 : readyWorkforce.length >= 2);

    if (inSprintSetupWindow) {
      desiredOrder = 'work';
      reasonKey = 'pace-sprint-setup';
      radioMessage = `📻 DS Radio: ${targetKmLeftText} to go — switching squad to PACE to position ${targetLastName} for the finale!`;
    } else {
      desiredOrder = 'sit-in';
      reasonKey = 'sit-in-peloton-together';
      if (state.currentOrder === 'work' || state.currentOrder === 'chase') {
        // Immediate calm transition once the breakaway is caught or sprint banner passed
        immediateSwitch = true;
        radioMessage =
          state.currentOrder === 'chase'
            ? `📻 DS Radio: Lead-out phase complete — switching squad to SIT IN.`
            : `📻 DS Radio: Peloton back together — easing squad to SIT IN to save legs for ${squadLeaderLastName}.`;
      }
    }
  }

  if (desiredOrder === state.currentOrder) {
    return {
      nextState: state,
      order: state.currentOrder,
      changed: false,
    };
  }

  const elapsedSinceLastChange = elapsedSeconds - state.lastChangeElapsedSec;
  if (!immediateSwitch && elapsedSinceLastChange < DS_ORDER_MIN_DWELL_SECONDS) {
    return {
      nextState: state,
      order: state.currentOrder,
      changed: false,
    };
  }

  return {
    nextState: {
      currentOrder: desiredOrder,
      lastChangeElapsedSec: elapsedSeconds,
      lastReasonKey: reasonKey,
    },
    order: desiredOrder,
    changed: true,
    radioMessage,
    radioImportance,
  };
}

function getAssignedProtectedLeader(
  player: RiderState,
  allRiders: RiderState[]
): RiderState | undefined {
  const teamLeaders = allRiders.filter(
    (r) =>
      r.id !== player.id &&
      r.team === player.team &&
      isLeaderTeamRole(r.teamRole) &&
      !r.hasFinished
  );
  if (player.stageJob === 'protect-leader') {
    return teamLeaders.find((r) => r.teamRole === 'leader') || teamLeaders[0];
  }
  if (player.stageJob === 'protect-secondary') {
    return (
      teamLeaders.find((r) => r.teamRole === 'secondary-leader') ||
      teamLeaders.find((r) => r.teamRole === 'leader') ||
      teamLeaders[0]
    );
  }
  if (player.stageJob === 'protect-third') {
    return (
      teamLeaders.find((r) => r.teamRole === 'third-leader') ||
      teamLeaders.find((r) => r.teamRole === 'secondary-leader') ||
      teamLeaders.find((r) => r.teamRole === 'leader') ||
      teamLeaders[0]
    );
  }
  return undefined;
}

function resolveAnchorLeaderForDomestique(
  player: RiderState,
  allRiders: RiderState[]
): RiderState | undefined {
  const assigned = getAssignedProtectedLeader(player, allRiders);
  if (assigned) return assigned;

  const teamLeaders = allRiders.filter(
    (r) =>
      r.id !== player.id &&
      r.team === player.team &&
      isLeaderTeamRole(r.teamRole) &&
      !r.hasFinished
  );
  return (
    teamLeaders.find((r) => r.teamRole === 'leader') ||
    teamLeaders.find((r) => r.teamRole === 'secondary-leader') ||
    teamLeaders.find((r) => r.teamRole === 'third-leader') ||
    teamLeaders[0]
  );
}

function buildLeaderStatusSummary(
  player: RiderState,
  leader: RiderState | undefined,
  myGroupIdx: number,
  leaderGroupIdx: number
): { leaderLabel: string; leaderStatusText: string } {
  if (!leader) {
    return {
      leaderLabel: 'Team Leader',
      leaderStatusText: 'In Peloton',
    };
  }
  const prefix = getRoleShortPrefix(leader.teamRole);
  const lastName = getLastName(leader.name);
  const leaderLabel = `${prefix} ${lastName}`;
  const signedGapM = Math.round(leader.distance - player.distance);

  if (myGroupIdx !== -1 && myGroupIdx === leaderGroupIdx) {
    const gapText =
      Math.abs(signedGapM) <= 1
        ? 'Right on wheel'
        : signedGapM > 0
        ? `${signedGapM}m ahead in group`
        : `${Math.abs(signedGapM)}m behind in group`;
    return {
      leaderLabel,
      leaderStatusText: `Same Grp (${gapText})`,
    };
  }

  if (leaderGroupIdx !== -1 && myGroupIdx !== -1) {
    if (leaderGroupIdx > myGroupIdx) {
      return {
        leaderLabel,
        leaderStatusText: `Grp ${leaderGroupIdx + 1} behind (-${Math.abs(signedGapM)}m)`,
      };
    }
    return {
      leaderLabel,
      leaderStatusText: `Grp ${leaderGroupIdx + 1} ahead (+${Math.abs(signedGapM)}m)`,
    };
  }

  return {
    leaderLabel,
    leaderStatusText: signedGapM >= 0 ? `+${signedGapM}m ahead` : `${signedGapM}m behind`,
  };
}

/**
 * Evaluates the live Directeur Sportif (DS) tactical order for a player riding as a Domestique.
 * Uses the exact same priority rules, thresholds, and wattage calculations as AI domestiques in ai.ts.
 */
export function evaluatePlayerDomestiqueDsOrder(
  params: EvaluateDomestiqueDsOrderParams
): DomestiqueDsOrder | null {
  const {
    player,
    allRiders,
    groups,
    playerTeamOrder,
    totalDistanceKm = 48.5,
    stageProfile,
    routeBanners = [],
    isNeutralized = false,
    neutralPaceCarWatts,
    neutralRemainingKm,
  } = params;

  if (
    !player ||
    player.raceMode !== 'team' ||
    player.teamRole !== 'domestique' ||
    player.hasFinished
  ) {
    return null;
  }

  const lookup = getPelotonGroupLookup(allRiders, groups);
  const myGroupIdx = lookup.groupIdxByRiderId.get(player.id) ?? -1;
  const myGroup = myGroupIdx >= 0 ? groups[myGroupIdx] : undefined;
  const myGroupRiders = myGroupIdx >= 0 ? lookup.groupRidersByIdx[myGroupIdx] ?? [] : [];

  const assignedJob = player.stageJob || 'protect-leader';
  const jobMeta =
    DOMESTIQUE_STAGE_JOB_OPTIONS.find((opt) => opt.id === assignedJob) ||
    DOMESTIQUE_STAGE_JOB_OPTIONS[0];

  const anchorLeader = resolveAnchorLeaderForDomestique(player, allRiders);
  const leaderGroupIdx = anchorLeader
    ? (lookup.groupIdxByRiderId.get(anchorLeader.id) ?? -1)
    : -1;
  const { leaderLabel, leaderStatusText } = buildLeaderStatusSummary(
    player,
    anchorLeader,
    myGroupIdx,
    leaderGroupIdx
  );

  const cp = Math.max(100, player.criticalPower || 300);
  const wPrimeRatio =
    player.wPrimeMax && player.wPrimeMax > 0 ? player.wPrimeBal / player.wPrimeMax : 1.0;
  const totalDistMeters = Math.max(1000, totalDistanceKm * 1000);
  const distToGoMeters = Math.max(0, totalDistMeters - player.distance);
  const raceProgress = Math.min(1, Math.max(0, player.distance / totalDistMeters));

  const makeOrder = (spec: {
    id: string;
    directiveTitle: string;
    roleBadge: string;
    targetRole: TacticalRole;
    showWattMeter: boolean;
    targetWatts: number;
    message: string | ((zone: string) => string);
    urgency: DomestiqueOrderUrgency;
    zoneOverride?: string;
  }): DomestiqueDsOrder => {
    const clampedWatts = Math.max(40, Math.round(spec.targetWatts));
    const pctCp = Math.round((clampedWatts / cp) * 100);
    const zoneLabel = spec.zoneOverride || formatZoneForPctCp(pctCp, spec.targetRole);
    const resolvedMessage =
      typeof spec.message === 'function' ? spec.message(zoneLabel) : spec.message;
    return {
      id: spec.id,
      directiveTitle: spec.directiveTitle,
      roleBadge: spec.roleBadge,
      targetRole: spec.targetRole,
      showWattMeter: spec.showWattMeter,
      targetWatts: clampedWatts,
      pctCp,
      zoneLabel,
      message: resolvedMessage,
      urgency: spec.urgency,
      jobBadge: jobMeta.shortTag,
      jobTitle: jobMeta.label,
      leaderLabel,
      leaderStatusText,
    };
  };

  // 1. Neutralized start behind Pace Car
  if (isNeutralized) {
    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    const rolloutWatts = neutralPaceCarWatts
      ? Math.min(draftEval.calculatedWatts, Math.round(cp * 0.78))
      : draftEval.calculatedWatts;
    const remText =
      typeof neutralRemainingKm === 'number' ? `${neutralRemainingKm.toFixed(1)} km` : 'KM 0';
    return makeOrder({
      id: 'neutral-rollout',
      directiveTitle: 'NEUTRALIZED ROLLOUT · HOLD WHEEL',
      roleBadge: 'SIT IN · CONVOY',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: rolloutWatts,
      urgency: 'normal',
      message: `Hold position near ${leaderLabel} behind the Official Pace Car until ${remText}. Save energy for the flag drop.`,
    });
  }

  // 2. Bonked or Critical W' Depletion (< 20% W' outside final 1.5km)
  if (player.isBonked) {
    return makeOrder({
      id: 'bonk-recover',
      directiveTitle: 'BONKED · SPIN EASY & RECOVER',
      roleBadge: 'RECOVER',
      targetRole: 'recover',
      showWattMeter: false,
      targetWatts: Math.round(cp * 0.60),
      urgency: 'recover',
      zoneOverride: 'Z1',
      message: `Your tank is empty! Spin easy and take an energy gel if available until your legs come back.`,
    });
  }

  if ((wPrimeRatio < 0.20 || player.isRecoveringWPrime) && distToGoMeters > 1500) {
    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'wprime-recover',
      directiveTitle: "LOW W' · TUCK INTO DRAFT TO RECHARGE",
      roleBadge: 'SIT IN · RECOVER',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: Math.min(draftEval.calculatedWatts, Math.round(cp * 0.82)),
      urgency: 'recover',
      message: `Anaerobic W' is at ${Math.round(wPrimeRatio * 100)}%. Stop pulling and sit deep in the slipstream until W' recovers above 30%.`,
    });
  }

  // 3. Protector Safety Rule: Never strand a protected leader behind!
  // If assigned to protect L1/L2/L3 and positioned in a group AHEAD of that leader (outside final 800m), drop back gently.
  const protectedLeader = getAssignedProtectedLeader(player, allRiders);
  const protectedGroupIdx = protectedLeader
    ? (lookup.groupIdxByRiderId.get(protectedLeader.id) ?? -1)
    : -1;
  const isSolo = !myGroup || myGroup.riderIds.length === 1;

  if (
    protectedLeader &&
    shouldProtectorDropBack(
      player,
      protectedLeader,
      lookup,
      groups,
      myGroupIdx,
      isSolo,
      distToGoMeters
    )
  ) {
    const targetGrpSpeed =
      protectedGroupIdx !== -1
        ? groups[protectedGroupIdx]?.avgSpeed ?? protectedLeader.speed
        : protectedLeader.speed;
    const dropFactor = player.speed > targetGrpSpeed + 2.5 ? 0.45 : 0.60;
    const protName = getLastName(protectedLeader.name);
    const protPrefix = getRoleShortPrefix(protectedLeader.teamRole);
    return makeOrder({
      id: 'drop-back-protector',
      directiveTitle: `DROP BACK FOR ${protPrefix} ${protName.toUpperCase()}`,
      roleBadge: 'DROP BACK',
      targetRole: 'recover',
      showWattMeter: false,
      targetWatts: Math.round(cp * dropFactor),
      urgency: 'urgent',
      zoneOverride: 'Z1',
      message: `${protPrefix} ${protName} is behind you! Ease off along the shoulder and wait for ${protName}'s group immediately.`,
    });
  }

  // 4. Second-Half Domestique Rules (raceProgress >= 0.50) when behind leader's group
  if (
    raceProgress >= 0.50 &&
    anchorLeader &&
    !anchorLeader.hasFinished &&
    leaderGroupIdx !== -1 &&
    myGroupIdx > leaderGroupIdx &&
    (!playerTeamOrder || playerTeamOrder === 'sit-in')
  ) {
    if (leaderGroupIdx === 0) {
      const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      return makeOrder({
        id: 'second-half-hold-g1',
        directiveTitle: `HOLD WHEEL · ${leaderLabel.toUpperCase()} SAFE IN G1`,
        roleBadge: 'SIT IN · CONSERVE',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: draftEval.calculatedWatts,
        urgency: 'normal',
        message: `${leaderLabel} is safely up in Group 1. Sit in the wheels and do not tow rival chasers up to the front.`,
      });
    }

    const leaderReadyForRescue =
      !anchorLeader.wasInGroup1 || (anchorLeader.outsideGroup1Seconds ?? 0) >= 60.0;
    if (leaderReadyForRescue && wPrimeRatio >= 0.35) {
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'second-half-rescue-bridge',
        directiveTitle: `BRIDGE UP TO RESCUE ${leaderLabel.toUpperCase()}!`,
        roleBadge: 'BRIDGE · RESCUE',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'urgent',
        message: `${leaderLabel} is stranded in Group ${leaderGroupIdx + 1} ahead of you! Close the gap across now and pace them back.`,
      });
    }
  }

  // 5. Stepped just ahead of leader's group (<= 35m) under Sit-In / Pace / Lead-Out
  if (
    anchorLeader &&
    leaderGroupIdx !== -1 &&
    leaderGroupIdx > myGroupIdx &&
    (playerTeamOrder === 'work' || playerTeamOrder === 'chase' || playerTeamOrder === 'sit-in') &&
    player.distance - anchorLeader.distance <= 35.0
  ) {
    const waitWatts = Math.round(cp * 0.62);
    return makeOrder({
      id: 'wait-35m-leader',
      directiveTitle: `EASE UP FOR ${leaderLabel.toUpperCase()} (-${Math.round(player.distance - anchorLeader.distance)}M)`,
      roleBadge: 'EASE · WAIT',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: waitWatts,
      urgency: 'action',
      message: `You slipped slightly ahead of ${leaderLabel}'s wheel. Soft-pedal so ${leaderLabel} reconnects to your draft.`,
    });
  }

  // 6. Active Squad Team Orders ([1] Pace, [3] Lead Out, [4] Break) when sharing group with squad leader
  const sharesGroupWithLeader = Boolean(
    anchorLeader && leaderGroupIdx !== -1 && myGroupIdx === leaderGroupIdx
  );

  // Markers ('mark-gc' | 'mark-kom') still react immediately if their marked rival launches a live attack
  const hasLiveMarkedRivalAttack =
    (assignedJob === 'mark-gc' || assignedJob === 'mark-kom') &&
    wPrimeRatio >= 0.30 &&
    myGroupRiders.some(
      (r) =>
        isMarkedRivalForJob(player, r) &&
        (r.targetRole === 'attack' ||
          r.targetRole === 'bridge' ||
          r.power > r.criticalPower * 1.18) &&
        r.distance >= player.distance - 8
    );

  if (myGroup && (sharesGroupWithLeader || leaderGroupIdx === -1) && !hasLiveMarkedRivalAttack) {
    if (playerTeamOrder === 'chase') {
      const leadOutTarget =
        getLeadOutTargetLeader({
          teamName: player.team,
          groupRiders: myGroupRiders,
          focusedUserTeammate: anchorLeader,
          upcomingBanners: routeBanners,
          totalDistanceKm,
        }) || anchorLeader;
      const targetName = leadOutTarget ? getLastName(leadOutTarget.name) : 'Leader';
      const trainRiders = getLeadOutTrainRiders(player.team, myGroupRiders, 2, true);
      const trainIdx = trainRiders.findIndex((m) => m.id === player.id);
      const leadOutHardRatio = distToGoMeters <= 3000 ? 1.16 : 1.14;

      if (trainIdx === 0) {
        const gapAhead = leadOutTarget ? player.distance - leadOutTarget.distance : 0;
        return makeOrder({
          id: 'leadout-pilot',
          directiveTitle: `LEAD-OUT PILOT FOR ${targetName.toUpperCase()}`,
          roleBadge: 'LEAD OUT · PILOT',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * (gapAhead > 3.4 ? 0.96 : leadOutHardRatio)),
          urgency: 'urgent',
          message: (z) =>
            gapAhead > 3.2
              ? `You are #1 in the Lead-Out train. Hold ${z} steady so ${targetName} stays locked on your rear wheel!`
              : `You are #1 in the Lead-Out train. Drive ${z} at the front with ${targetName} tucked directly in your slipstream!`,
        });
      }

      if (trainIdx === 1) {
        const pilotName = trainRiders[0] ? getLastName(trainRiders[0].name) : 'Pilot';
        return makeOrder({
          id: 'leadout-windbreaker',
          directiveTitle: `LEAD-OUT WINDBREAKER FOR ${targetName.toUpperCase()}`,
          roleBadge: 'LEAD OUT · #2',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * leadOutHardRatio),
          urgency: 'urgent',
          message: (z) =>
            `You are #2 in the Lead-Out train! Pull hard in ${z} in front of ${pilotName} to shelter ${targetName} for the sprint.`,
        });
      }

      const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      return makeOrder({
        id: 'leadout-reserve',
        directiveTitle: `HOLD DRAFT BEHIND LEAD-OUT TRAIN`,
        roleBadge: 'SIT IN · RESERVE',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: Math.min(draftEval.calculatedWatts, Math.round(cp * 0.96)),
        urgency: 'normal',
        message: `2 teammates are forming the Lead-Out train for ${targetName}. Stay tucked in the draft and be ready to take over if needed.`,
      });
    }

    if (playerTeamOrder === 'break') {
      const canBridgeBreakAhead =
        myGroupIdx > 0 &&
        groups[0] &&
        groups[0].riderIds.length <= 6 &&
        groups[0].leadDistance - player.distance > 18 &&
        groups[0].leadDistance - player.distance <= 400;

      if (canBridgeBreakAhead && wPrimeRatio >= 0.45) {
        const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
        return makeOrder({
          id: 'break-bridge',
          directiveTitle: 'TEAM BREAK ORDER · BRIDGE TO ESCAPE!',
          roleBadge: 'BRIDGE · BREAK',
          targetRole: 'bridge',
          showWattMeter: false,
          targetWatts: bridgeEval.calculatedWatts,
          urgency: 'urgent',
          message: `Team DS ordered a breakaway move! Drive hard to bridge across the ${Math.round(groups[0].leadDistance - player.distance)}m gap to Group 1.`,
        });
      }

      return makeOrder({
        id: 'break-launch',
        directiveTitle: 'TEAM BREAK ORDER · LAUNCH ATTACK!',
        roleBadge: 'ATTACK · BREAK',
        targetRole: 'attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.45)),
        urgency: 'urgent',
        message: `Team DS called for an attack off the front! Surge hard to establish a breakaway for the squad.`,
      });
    }

    if (playerTeamOrder === 'work') {
      if (player.pacelinePhase === 'rotating-off') {
        const dropEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
        return makeOrder({
          id: 'pace-rotating-off',
          directiveTitle: 'ROTATE OFF · SLOT BEHIND PACE TRAIN',
          roleBadge: 'ROTATE OFF',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: dropEval.calculatedWatts,
          urgency: 'normal',
          message: `Pull turn complete. Drift back in Z1–Z2 along the shoulder and slot cleanly behind the last working teammate.`,
        });
      }

      const pState = myGroup.pacelineState;
      const isActivePacePuller =
        !pState ||
        pState.activePullerId === player.id ||
        player.pacelinePhase === 'pulling';

      const leadBreakAhead = myGroupIdx > 0 ? groups[0] : undefined;
      const workBreakThreat =
        leadBreakAhead
          ? evaluateBreakawayThreatForGroup(leadBreakAhead, myGroup, allRiders, totalDistanceKm)
          : null;
      const isChasingBreak = Boolean(
        myGroupIdx > 0 && leadBreakAhead && workBreakThreat && workBreakThreat.gapMeters > 18
      );
      const isUrgentBreakChase = Boolean(
        isChasingBreak &&
          workBreakThreat &&
          (workBreakThreat.severity === 'urgent' || workBreakThreat.distToGoMeters <= 10000)
      );

      if (isActivePacePuller) {
        const isClimbSector = player.currentGradient > 0.04;
        const baseTrainRatio = isUrgentBreakChase
          ? (wPrimeRatio >= 0.35
              ? (workBreakThreat?.distToGoMeters ?? distToGoMeters) <= 5000
                ? 1.08
                : 1.05
              : 0.99)
          : isChasingBreak
          ? 0.99
          : isClimbSector
          ? 0.98
          : 0.93;
        const gapClock = workBreakThreat ? formatBreakawayGapClock(workBreakThreat.gapSeconds) : '';
        return makeOrder({
          id: 'pace-pull-front',
          directiveTitle: isChasingBreak
            ? `PULL FRONT · CHASE BREAKAWAY (${gapClock})`
            : `PULL FRONT · SET TEMPO FOR ${leaderLabel.toUpperCase()}`,
          roleBadge: isUrgentBreakChase ? 'PACE · HARD CHASE' : 'PACE · FRONT PULL',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * baseTrainRatio),
          urgency: isUrgentBreakChase ? 'urgent' : 'action',
          message: (z) =>
            isChasingBreak
              ? isUrgentBreakChase
                ? `Breakaway at ${gapClock}! Drive hard in ${z} on the front to close the gap for ${leaderLabel}!`
                : `Breakaway at ${gapClock}. Hold a steady ${z} pace on the front to reel them in without dropping ${leaderLabel}.`
              : `Your turn on the front of the paceline! Set a smooth ${z} pace with ${leaderLabel} sheltered behind.`,
        });
      }

      const queuePullEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
      const gapClock = workBreakThreat ? formatBreakawayGapClock(workBreakThreat.gapSeconds) : '';
      return makeOrder({
        id: 'pace-queue',
        directiveTitle: isChasingBreak
          ? `PACE CHASE QUEUE (${gapClock}) · PREPARE TO PULL`
          : 'HOLD PACE TRAIN QUEUE · PREPARE TO PULL',
        roleBadge: 'PACE · IN LINE',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: queuePullEval.calculatedWatts,
        urgency: isUrgentBreakChase ? 'action' : 'normal',
        message: (z) =>
          isChasingBreak
            ? `Hold your wheel in the chase rotation (${z}, break at ${gapClock}) and be ready to roll through on the front.`
            : `Hold your wheel in the team Pace rotation (${z}) behind the active front puller and be ready to roll through when they swing off.`,
      });
    }
  }

  // 7. Stage-Job Specific Domestique Directives (identical to ai.ts JOB 1 - JOB 4)
  // JOB 1: 'protect-leader' | 'protect-secondary' | 'protect-third'
  if (
    assignedJob === 'protect-leader' ||
    assignedJob === 'protect-secondary' ||
    assignedJob === 'protect-third'
  ) {
    const targetLeader = protectedLeader ?? anchorLeader;
    const targetLeaderGrpIdx = targetLeader
      ? (lookup.groupIdxByRiderId.get(targetLeader.id) ?? -1)
      : -1;
    const tName = targetLeader ? getLastName(targetLeader.name) : 'Leader';
    const tPrefix = getRoleShortPrefix(targetLeader?.teamRole);

    // Separated behind protected leader -> bridge back up!
    if (
      targetLeader &&
      targetLeaderGrpIdx !== -1 &&
      myGroupIdx > targetLeaderGrpIdx &&
      wPrimeRatio >= 0.35
    ) {
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'bridge-to-leader',
        directiveTitle: `BRIDGE UP TO ${tPrefix} ${tName.toUpperCase()}!`,
        roleBadge: 'BRIDGE · REJOIN',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'urgent',
        message: `You were split behind ${tPrefix} ${tName}'s group! Drive across the gap to rejoin and resume protection duties.`,
      });
    }

    // Check if our team is an elected controlling squad in a large pack and player is designated pacer
    const isLargePack = myGroupIdx >= 0 ? (lookup.isTeamPelotonByIdx[myGroupIdx] ?? false) : false;
    const controllingPacerIds =
      myGroup && isLargePack
        ? getDesignatedControllingPacerIdsForGroup(myGroup, allRiders, groups)
        : new Set<string>();
    if (myGroup && controllingPacerIds.has(player.id) && wPrimeRatio >= 0.30) {
      const pullEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
      return makeOrder({
        id: 'protect-controlling-pull',
        directiveTitle: `PACE PELOTON FRONT FOR ${tPrefix} ${tName.toUpperCase()}`,
        roleBadge: 'PULL · CONTROL',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: pullEval.calculatedWatts,
        urgency: 'action',
        message: (z) =>
          `Our squad is controlling the peloton for ${tPrefix} ${tName}. Take steady ${z} turns at the front to keep the pack together.`,
      });
    }

    // Default Protector Job: Escort right alongside protected leader in-pack
    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    const signedGap = targetLeader ? player.distance - targetLeader.distance : 0;
    let escortWatts = draftEval.calculatedWatts;
    let escortMessage = `Stay glued right alongside ${tPrefix} ${tName} in the draft and shield them from the wind.`;
    if (signedGap > 2.0) {
      escortWatts = Math.max(Math.round(cp * 0.78), Math.round(draftEval.calculatedWatts * 0.90));
      escortMessage = `You are ${Math.round(signedGap)}m ahead of ${tPrefix} ${tName}. Ease off slightly to stay right by their shoulder.`;
    } else if (signedGap < -3.5) {
      escortWatts = Math.min(Math.round(cp * 0.96), draftEval.calculatedWatts + 22);
      escortMessage = `Move up ${Math.round(Math.abs(signedGap))}m through the pack to position yourself next to ${tPrefix} ${tName}.`;
    }

    return makeOrder({
      id: 'protect-escort',
      directiveTitle: `SHIELD & ESCORT ${tPrefix} ${tName.toUpperCase()}`,
      roleBadge: 'SIT IN · ESCORT',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: escortWatts,
      urgency: 'normal',
      message: escortMessage,
    });
  }

  // JOB 2: 'breakaway'
  if (assignedJob === 'breakaway') {
    const inSmallFrontBreak = Boolean(myGroup && myGroupIdx === 0 && myGroupRiders.length <= 6);
    if (inSmallFrontBreak) {
      const pullEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
      return makeOrder({
        id: 'breakaway-pull-escape',
        directiveTitle: 'DRIVE THE BREAKAWAY PACELINE!',
        roleBadge: 'ROTATE & PULL',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: pullEval.calculatedWatts,
        urgency: 'action',
        message: (z) =>
          `You made the front breakaway (${myGroupRiders.length} riders)! Roll through smoothly in ${z} and share turns so the peloton cannot catch you.`,
      });
    }

    const canBridgeSmallBreak =
      myGroupIdx > 0 &&
      groups[0] &&
      groups[0].riderIds.length <= 6 &&
      groups[0].leadDistance - player.distance > 18 &&
      groups[0].leadDistance - player.distance <= 380 &&
      wPrimeRatio >= 0.48;

    if (canBridgeSmallBreak) {
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'breakaway-bridge',
        directiveTitle: 'BRIDGE ACROSS TO THE BREAKAWAY!',
        roleBadge: 'BRIDGE · ESCAPE',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'urgent',
        message: `A ${groups[0].riderIds.length}-rider breakaway is ${Math.round(groups[0].leadDistance - player.distance)}m up the road! Close the gap across now.`,
      });
    }

    if (myGroupIdx === 0 && myGroupRiders.length > 6 && wPrimeRatio >= 0.55 && distToGoMeters > 3000) {
      return makeOrder({
        id: 'breakaway-launch',
        directiveTitle: 'ATTACK TO FORM THE BREAKAWAY!',
        roleBadge: 'ATTACK · ESCAPE',
        targetRole: 'attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.44)),
        urgency: 'urgent',
        message: `The peloton is still together and your stage job is Breakaway! Attack hard off the front to establish the escape.`,
      });
    }

    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'breakaway-prep',
      directiveTitle: "RECOVER W' & WATCH FOR BREAKAWAY MOVES",
      roleBadge: 'SIT IN · READY',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: draftEval.calculatedWatts,
      urgency: 'normal',
      message: `Sit in the wheels to recharge W' above 55%, then jump on the next breakaway move off the front.`,
    });
  }

  // JOB 3: 'mark-gc' | 'mark-kom'
  if (assignedJob === 'mark-gc' || assignedJob === 'mark-kom') {
    const markedRivals = allRiders
      .filter((other) => isMarkedRivalForJob(player, other))
      .sort((a, b) => {
        if (assignedJob === 'mark-gc') {
          return (a.gcRank ?? 999) - (b.gcRank ?? 999) || (b.rating ?? 0) - (a.rating ?? 0);
        }
        return (a.komRank ?? 999) - (b.komRank ?? 999) || (b.rating ?? 0) - (a.rating ?? 0);
      });
    const rivalLabel = assignedJob === 'mark-gc' ? 'GC Rival' : 'KOM Rival';

    const attackingMarkedInGroup = myGroupRiders.find(
      (r) =>
        markedRivals.some((m) => m.id === r.id) &&
        (r.targetRole === 'attack' ||
          r.targetRole === 'bridge' ||
          r.power > r.criticalPower * 1.18) &&
        r.distance >= player.distance - 8
    );

    if (attackingMarkedInGroup && wPrimeRatio >= 0.30) {
      const rName = getLastName(attackingMarkedInGroup.name);
      return makeOrder({
        id: 'mark-rival-attack',
        directiveTitle: `MARK ${rName.toUpperCase()}'S ATTACK!`,
        roleBadge: 'FOLLOW ATTACK',
        targetRole: 'follow-attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.38)),
        urgency: 'urgent',
        message: `Marked ${rivalLabel} ${rName} is surging! Match their acceleration and lock onto their rear wheel immediately.`,
      });
    }

    const escapedMarkedAhead = markedRivals.find((r) => {
      const rGrp = lookup.groupIdxByRiderId.get(r.id) ?? -1;
      return rGrp !== -1 && rGrp < myGroupIdx && r.distance - player.distance <= 360;
    });

    if (escapedMarkedAhead && wPrimeRatio >= 0.42) {
      const rName = getLastName(escapedMarkedAhead.name);
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'mark-rival-bridge',
        directiveTitle: `BRIDGE TO MARKED RIVAL ${rName.toUpperCase()}!`,
        roleBadge: 'BRIDGE · MARK',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'urgent',
        message: `Marked ${rivalLabel} ${rName} slipped into a group ahead (+${Math.round(escapedMarkedAhead.distance - player.distance)}m). Close the gap across and shadow them!`,
      });
    }

    const markedInGroup = myGroupRiders.filter((r) =>
      markedRivals.some((m) => m.id === r.id)
    );
    const topMarkedName = markedInGroup[0]
      ? getLastName(markedInGroup[0].name)
      : markedRivals[0]
      ? getLastName(markedRivals[0].name)
      : rivalLabel;
    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'mark-rival-shadow',
      directiveTitle: `SHADOW ${topMarkedName.toUpperCase()} · DO NOT PULL`,
      roleBadge: 'SIT ON WHEEL',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: draftEval.calculatedWatts,
      urgency: 'normal',
      message: `Sit directly on ${topMarkedName}'s wheel and refuse to take turns at the front. Save your matches to cover any attack.`,
    });
  }

  // JOB 4: 'go-for-win'
  if (assignedJob === 'go-for-win') {
    const inFinale =
      raceProgress >= 0.72 ||
      distToGoMeters <= 10000 ||
      Boolean(
        stageProfile?.biggestClimbStartKm != null &&
          player.distance / 1000 >= stageProfile.biggestClimbStartKm - 0.5
      );

    if (distToGoMeters <= 1000) {
      return makeOrder({
        id: 'win-finale-sprint',
        directiveTitle: 'FINAL KILOMETER · FULL SPRINT FOR THE WIN!',
        roleBadge: 'SPRINT · MAX',
        targetRole: 'attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.55)),
        urgency: 'urgent',
        zoneOverride: 'Z6',
        message: `Inside the final kilometer with free-role privilege! Go all-out and sprint for the stage victory!`,
      });
    }

    if (inFinale) {
      if (myGroupIdx > 0 && groups[0] && groups[0].leadDistance - player.distance <= 350 && wPrimeRatio >= 0.42) {
        const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
        return makeOrder({
          id: 'win-finale-bridge',
          directiveTitle: 'BRIDGE TO LEAD GROUP FOR STAGE WIN!',
          roleBadge: 'BRIDGE · WIN',
          targetRole: 'bridge',
          showWattMeter: false,
          targetWatts: bridgeEval.calculatedWatts,
          urgency: 'urgent',
          message: `We are in the finale and Group 1 is ${Math.round(groups[0].leadDistance - player.distance)}m ahead! Bridge across to contest the stage win.`,
        });
      }

      if (myGroup && myGroupIdx === 0 && myGroupRiders.length <= 5) {
        const pullEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
        return makeOrder({
          id: 'win-finale-escape-pull',
          directiveTitle: 'DRIVE WINNING MOVE TO THE LINE!',
          roleBadge: 'PULL · WIN MOVE',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: pullEval.calculatedWatts,
          urgency: 'action',
          message: (z) =>
            `You are in the front winning selection (${myGroupRiders.length} riders)! Drive ${z} to hold off the chasers until the final sprint.`,
        });
      }

      if (wPrimeRatio >= 0.55) {
        return makeOrder({
          id: 'win-finale-attack',
          directiveTitle: 'FINALE · LAUNCH WINNING ATTACK!',
          roleBadge: 'ATTACK · WIN',
          targetRole: 'attack',
          showWattMeter: false,
          targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.45)),
          urgency: 'urgent',
          message: `You have the green light to go for the stage win today! Look for an opening and launch a decisive attack.`,
        });
      }
    }

    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'win-conserve',
      directiveTitle: 'HIDE IN WHEELS · SAVE LEGS FOR FINALE',
      roleBadge: "SIT IN · SAVE W'",
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: draftEval.calculatedWatts,
      urgency: 'normal',
      message: `You have a free role to go for the stage win today. Sit in the wheels and conserve W' and glycogen until the final 10 km or decisive climb.`,
    });
  }

  // Fallback
  const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
  return makeOrder({
    id: 'default-escort',
    directiveTitle: `HOLD POSITION NEAR ${leaderLabel.toUpperCase()}`,
    roleBadge: 'SIT IN · DRAFT',
    targetRole: 'draft',
    showWattMeter: false,
    targetWatts: draftEval.calculatedWatts,
    urgency: 'normal',
    message: `Stay sheltered in the peloton near ${leaderLabel} and wait for the next Team DS tactical call.`,
  });
}
