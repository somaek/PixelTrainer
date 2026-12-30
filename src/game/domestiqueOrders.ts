/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseBanner,
  PelotonGroup,
  RiderState,
  SprintTrainMode,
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
  isMarkedRivalForJob,
  shouldProtectorDropBack,
} from './ai.ts';
import {
  DOMESTIQUE_STAGE_JOB_OPTIONS,
} from './stageTactics.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';
import {
  TeamTacticsContextState,
  evaluateControlThreat,
  classifyStageThreatProfile,
} from './teamTactics.ts';
import { getActiveRoute } from './track.ts';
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
  /** Optional teammate leader ID targeted by a dynamic pivot order (e.g. rescuing L2/L3). */
  targetLeaderId?: string;
  /** True when the DS pivoted away from the rider's original stage job. */
  isPivot?: boolean;
}

export interface EvaluateDomestiqueDsOrderParams {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  playerTeamOrder?: TeamOrder;
  teamTacticsContext?: TeamTacticsContextState | null;
  totalDistanceKm?: number;
  stageProfile?: StageTacticalProfile;
  routeBanners?: CourseBanner[];
  isNeutralized?: boolean;
  neutralPaceCarWatts?: number;
  neutralRemainingKm?: number;
  /** Optional prior order ID used for bridge-range hysteresis to avoid flicker near pivot thresholds. */
  previousOrderId?: string | null;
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
  /** Signals App.tsx to form a Sprint Train or Mountain Train in Domestique Mode */
  wantTrainFormation?: boolean;
  trainMode?: SprintTrainMode;
  radioMessage?: string;
  radioImportance?: 'normal' | 'attack' | 'climb';
}

const DS_ORDER_MIN_DWELL_SECONDS = 15;

/**
 * Autonomous Directeur Sportif (DS) Squad Order Controller for Domestique Mode.
 * Dynamically switches the player's squad across the unified tactical vocabulary
 * ('sit-in', 'control', 'chase', plus Sprint/Mountain Train formation signals)
 * using the same breakaway leash and smart teammate-in-breakaway rules as rival AI teams.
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

  const squadLeaderHasSprintAmbition =
    squadLeader.teamTarget === 'sprint' ||
    squadLeader.stageJob === 'earn-sprint-points' ||
    squadLeader.stageJob === 'protect-sprint' ||
    (squadLeader.sprintRank ?? 99) <= 3;

  const healthyProtectedSprinter = !squadLeaderHasSprintAmbition
    ? leaderTeamMembersInGroup.find(
        (r) =>
          Boolean(r.isProtectedSprinter) &&
          !r.hasFinished &&
          !r.isBonked &&
          (r.currentGradient ?? 0) < 0.055
      )
    : undefined;

  const leadOutTarget =
    healthyProtectedSprinter ||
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
    Boolean(leadOutTarget.isProtectedSprinter) ||
    leadOutTarget.teamTarget === 'sprint' ||
    leadOutTarget.stageJob === 'earn-sprint-points' ||
    leadOutTarget.stageJob === 'protect-sprint' ||
    (leadOutTarget.sprintRank ?? 99) <= 3;

  // 1. Check Finale Train Formation triggers:
  //    - Flat/rolling finale (<= 3.8km) or upcoming intermediate sprint banner -> Sprint Train
  //    - Decisive climb (>= 4.5% gradient, <= 6km) -> Mountain Train
  const frontGapForFinish =
    leaderGroupIdx > 0 && groups[0]
      ? Math.max(0, groups[0].leadDistance - leaderGroup.leadDistance)
      : 0;
  const grad = leadOutTarget.currentGradient ?? 0;
  const isClimbTrainTerrain = grad >= TEAM_TACTICS_CONFIG.climbContext.enterGradient;
  const finishTerrainFitsSprintTrain =
    grad < 0.055 || (targetDistToGoM <= 2200 && grad < 0.075);
  const inFinishSprintTrainWindow =
    !isClimbTrainTerrain &&
    targetDistToGoM <= 3800 &&
    targetDistToGoM > 250 &&
    (leaderGroupIdx === 0 || frontGapForFinish <= 250) &&
    finishTerrainFitsSprintTrain;
  const inMountainTrainWindow =
    isClimbTrainTerrain &&
    targetDistToGoM <= 6000 &&
    targetDistToGoM > 300 &&
    leaderGroupIdx === 0;

  const targetDistKm = leadOutTarget.distance / 1000;
  const upcomingSprintBanner = hasSprintAmbition
    ? routeBanners.find(
        (b) =>
          b.type === 'sprint' &&
          b.distanceKm - targetDistKm >= 0.15 &&
          b.distanceKm - targetDistKm <= 2.2
      )
    : undefined;
  const inSprintBannerTrainWindow =
    Boolean(upcomingSprintBanner) && leaderGroupIdx === 0 && grad < 0.06;

  const isCurrentlyControlOrWork =
    state.currentOrder === 'control' || state.currentOrder === 'work';
  const trainWorkforceOk = isCurrentlyControlOrWork
    ? sustainWorkforce.length >= 1
    : readyWorkforce.length >= 1;

  const minMtnWkgRatio = TEAM_TACTICS_CONFIG.rivalAiMountainTrain.minHelperWkgRatioToLeader;
  const squadLeaderWkg =
    Math.max(120, squadLeader.criticalPower || 320) / Math.max(42, squadLeader.weightKg || 68);
  const mtnTrainEligibleHelpers = (isCurrentlyControlOrWork ? sustainWorkforce : readyWorkforce).filter(
    (r) => {
      if (r.id === squadLeader.id) return false;
      const helperWkg = Math.max(120, r.criticalPower || 320) / Math.max(42, r.weightKg || 68);
      return helperWkg >= squadLeaderWkg * minMtnWkgRatio;
    }
  );
  const mtnTrainWorkforceOk = mtnTrainEligibleHelpers.length >= 1;

  let desiredOrder: TeamOrder = 'sit-in';
  let reasonKey = 'conserve';
  let immediateSwitch = false;
  let wantTrainFormation = false;
  let trainMode: SprintTrainMode | undefined;
  let radioMessage: string | undefined;
  let radioImportance: 'normal' | 'attack' | 'climb' = 'normal';

  let breakThreat: BreakawayThreatAssessment | null = null;
  let holdFireForTeammate = false;
  let hasTeammateUpRoad = false;

  if (
    (inMountainTrainWindow && mtnTrainWorkforceOk) ||
    ((inFinishSprintTrainWindow || inSprintBannerTrainWindow) && trainWorkforceOk)
  ) {
    desiredOrder = 'control';
    wantTrainFormation = true;
    trainMode = inMountainTrainWindow ? 'mountain' : 'sprint';
    reasonKey = inMountainTrainWindow
      ? 'train-mountain'
      : inSprintBannerTrainWindow
      ? 'train-sprint-banner'
      : 'train-sprint-finish';
    immediateSwitch = true;
    radioImportance = inMountainTrainWindow ? 'climb' : 'attack';
    radioMessage = inMountainTrainWindow
      ? `📻 DS Radio: Decisive climb (${targetKmLeftText} to go) — forming the MOUNTAIN TRAIN for ${squadLeaderLastName}!`
      : inSprintBannerTrainWindow
      ? `📻 DS Radio: Intermediate sprint approaching (${upcomingSprintBanner?.name || 'Sprint'}) — forming the SPRINT TRAIN for ${targetLastName}!`
      : `📻 DS Radio: ${targetKmLeftText} to go — forming the SPRINT TRAIN for ${targetLastName}!`;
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

    const isAlreadyChasing =
      state.currentOrder === 'chase' ||
      state.currentOrder === 'control' ||
      state.currentOrder === 'work';
    holdFireForTeammate = shouldTeamHoldFireForTeammateInBreakaway({
      teamName: player.team || '',
      pelotonMembers: leaderTeamMembersInGroup,
      groups,
      myGroupIdx: leaderGroupIdx,
      allRiders,
      threat: breakThreat,
      lookup,
      isAlreadyChasing,
    });

    const engageChase =
      !holdFireForTeammate &&
      readyWorkforce.length >= 1 &&
      (breakThreat.exceedsLeash || breakThreat.isDangerousGap);
    const holdChase =
      isAlreadyChasing &&
      !holdFireForTeammate &&
      sustainWorkforce.length >= 1 &&
      breakThreat.gapMeters > 20 &&
      breakThreat.gapSeconds >= breakThreat.dynamicLeashSeconds * 0.55;

    if (engageChase || holdChase) {
      desiredOrder = 'chase';
      const isPanicGap = breakThreat.gapSeconds <= TEAM_TACTICS_CONFIG.chase.panicEnterGapSec;
      reasonKey =
        breakThreat.severity === 'urgent' || isPanicGap ? 'chase-panic-gap' : 'chase-breakaway';
      immediateSwitch = breakThreat.severity === 'urgent' || isPanicGap;
      radioImportance = breakThreat.severity === 'urgent' || isPanicGap ? 'attack' : 'normal';
      const gapText = formatBreakawayGapClock(breakThreat.gapSeconds);
      const kmLeftText = `${Math.max(0.5, breakThreat.distToGoMeters / 1000).toFixed(1)} km`;
      radioMessage = hasTeammateUpRoad
        ? `📻 DS Radio: Breakaway hit ${gapText} (${kmLeftText} to go) — even with a teammate up front, switching squad to CHASE to protect ${squadLeaderLastName}!`
        : isPanicGap
        ? `📻 DS Radio: Dangerous move at ${gapText} (${kmLeftText} to go) — switching squad to CHASE (Close Gap) for ${squadLeaderLastName}!`
        : `📻 DS Radio: Breakaway is at ${gapText} (${kmLeftText} to go) — switching squad to CHASE to reel them in for ${squadLeaderLastName}!`;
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
    // 3. Unified front group: pre-finale Control tempo setup for a sprinter inside 8km -> 3.8km
    const inSprintSetupWindow =
      hasSprintAmbition &&
      targetDistToGoM <= 8000 &&
      targetDistToGoM > 3800 &&
      grad < 0.05 &&
      (isCurrentlyControlOrWork ? sustainWorkforce.length >= 1 : readyWorkforce.length >= 2);

    if (inSprintSetupWindow) {
      desiredOrder = 'control';
      reasonKey = 'control-sprint-setup';
      radioMessage = `📻 DS Radio: ${targetKmLeftText} to go — switching squad to CONTROL to position ${targetLastName} for the finale!`;
    } else {
      desiredOrder = 'sit-in';
      reasonKey = 'sit-in-peloton-together';
      if (
        state.currentOrder === 'control' ||
        state.currentOrder === 'work' ||
        state.currentOrder === 'chase'
      ) {
        // Immediate calm transition once the breakaway is caught or finale train phase completes
        immediateSwitch = true;
        radioMessage =
          state.lastReasonKey.startsWith('train-')
            ? `📻 DS Radio: Train phase complete — switching squad to SIT IN.`
            : `📻 DS Radio: Peloton back together — easing squad to SIT IN to save legs for ${squadLeaderLastName}.`;
      }
    }
  }

  const reasonChangedToTrain =
    wantTrainFormation && !state.lastReasonKey.startsWith('train-');

  if (desiredOrder === state.currentOrder && !reasonChangedToTrain) {
    return {
      nextState: state,
      order: state.currentOrder,
      changed: false,
      wantTrainFormation,
      trainMode,
    };
  }

  const elapsedSinceLastChange = elapsedSeconds - state.lastChangeElapsedSec;
  if (!immediateSwitch && elapsedSinceLastChange < DS_ORDER_MIN_DWELL_SECONDS) {
    return {
      nextState: state,
      order: state.currentOrder,
      changed: false,
      wantTrainFormation,
      trainMode,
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
    wantTrainFormation,
    trainMode,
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
    teamTacticsContext,
    totalDistanceKm = 48.5,
    stageProfile,
    routeBanners = [],
    isNeutralized = false,
    neutralPaceCarWatts,
    neutralRemainingKm,
    previousOrderId = null,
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
    targetLeaderId?: string;
    isPivot?: boolean;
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
      targetLeaderId: spec.targetLeaderId,
      isPivot: spec.isPivot,
    };
  };

  const wPrimePct = Math.round(Math.max(0, Math.min(1, wPrimeRatio)) * 100);

  const computeApproxRank = (): number => {
    let ahead = 0;
    for (const r of allRiders) {
      if (r.id === player.id) continue;
      if (r.hasFinished || r.distance > player.distance) {
        ahead += 1;
      }
    }
    return ahead + 1;
  };

  const makeOwnResultOrder = (reasonSuffix?: string): DomestiqueDsOrder => {
    const approxRank = computeApproxRank();
    const posTag = approxRank >= 1 ? `P${approxRank}` : '';
    const groupAhead = myGroupIdx > 0 ? groups[myGroupIdx - 1] : undefined;
    const gapToGroupAheadM = groupAhead
      ? Math.max(0, groupAhead.leadDistance - player.distance)
      : null;
    const reasonClause = reasonSuffix ? `${reasonSuffix} — ` : '';

    if (distToGoMeters <= 1000) {
      return makeOrder({
        id: 'own-result-sprint',
        directiveTitle: 'FINAL KILOMETER · SPRINT FOR BEST FINISH!',
        roleBadge: 'OWN RESULT · SPRINT',
        targetRole: 'attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.55)),
        urgency: 'urgent',
        zoneOverride: 'Z6',
        isPivot: true,
        message: `${reasonClause}Inside the final kilometer (${posTag}). Give everything in the sprint for your best possible result!`,
      });
    }

    if (myGroupRiders.length <= 1) {
      if (groupAhead && gapToGroupAheadM !== null && gapToGroupAheadM <= 320 && wPrimeRatio >= 0.38) {
        const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
        return makeOrder({
          id: 'own-result-move-up',
          directiveTitle: 'CLOSE UP TO GROUP AHEAD',
          roleBadge: 'OWN RESULT · BRIDGE',
          targetRole: 'bridge',
          showWattMeter: false,
          targetWatts: bridgeEval.calculatedWatts,
          urgency: 'action',
          isPivot: true,
          message: `${reasonClause}You are solo (${posTag}) with a group ${Math.round(gapToGroupAheadM)}m ahead. Bridge across for draft and a better finish.`,
        });
      }

      const tempoFactor = wPrimeRatio >= 0.50 ? 0.90 : 0.80;
      return makeOrder({
        id: 'own-result-solo-pace',
        directiveTitle: 'RIDE STEADY TEMPO FOR OWN RESULT',
        roleBadge: 'OWN RESULT · TEMPO',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: Math.round(cp * tempoFactor),
        urgency: 'normal',
        isPivot: true,
        message: (z) =>
          `${reasonClause}Riding solo (${posTag}). Hold a smooth ${z} pace to limit losses or link up with a nearby group for your own result.`,
      });
    }

    if (groupAhead && gapToGroupAheadM !== null && gapToGroupAheadM <= 260 && wPrimeRatio >= 0.50) {
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'own-result-move-up',
        directiveTitle: 'BRIDGE TO NEXT GROUP FOR RESULT',
        roleBadge: 'OWN RESULT · CHASE',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'action',
        isPivot: true,
        message: `${reasonClause}Fresh legs (${wPrimePct}% W', ${posTag}) and the next group is ${Math.round(gapToGroupAheadM)}m up the road. Jump across to move up the standings.`,
      });
    }

    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'own-result-draft',
      directiveTitle: 'RIDE FOR OWN RESULT · SAVE LEGS',
      roleBadge: 'OWN RESULT · DRAFT',
      targetRole: 'draft',
      showWattMeter: false,
      targetWatts: draftEval.calculatedWatts,
      urgency: 'normal',
      isPivot: true,
      message: `${reasonClause}Pivoting to your own result (${posTag}). Stay sheltered in the wheels, save energy for the finish, and take opportunities if they open up.`,
    });
  };

  const resolveTacticalPivotOrder = (reasonContext: string): DomestiqueDsOrder => {
    const rolePriority = (role?: RiderState['teamRole']): number => {
      if (role === 'leader') return 0;
      if (role === 'secondary-leader') return 1;
      if (role === 'third-leader') return 2;
      return 3;
    };

    const droppedLeaders = allRiders
      .filter((r) => {
        if (r.id === player.id || r.team !== player.team || r.hasFinished) return false;
        if (!isLeaderTeamRole(r.teamRole)) return false;
        const rGrpIdx = lookup.groupIdxByRiderId.get(r.id) ?? -1;
        return rGrpIdx > 0;
      })
      .map((leader) => {
        const lGrpIdx = lookup.groupIdxByRiderId.get(leader.id) ?? -1;
        const signedGap = player.distance - leader.distance;
        return { leader, lGrpIdx, signedGap, absGap: Math.abs(signedGap) };
      });

    // 1. Same group as a dropped leader (L1/L2/L3) -> Escort & pace them
    const sameGroupDropped = droppedLeaders
      .filter((entry) => entry.lGrpIdx === myGroupIdx)
      .sort(
        (a, b) =>
          rolePriority(a.leader.teamRole) - rolePriority(b.leader.teamRole) ||
          a.absGap - b.absGap
      )[0];

    if (sameGroupDropped) {
      const target = sameGroupDropped.leader;
      const tName = getLastName(target.name);
      const tPrefix = getRoleShortPrefix(target.teamRole);
      const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      let escortWatts = draftEval.calculatedWatts;
      let escortMsg = `${tPrefix} ${tName} is also dropped here — pivot to shielding ${tName} in the draft and pacing them to the finish.`;
      if (sameGroupDropped.signedGap > 2.0) {
        escortWatts = Math.max(Math.round(cp * 0.78), Math.round(draftEval.calculatedWatts * 0.90));
        escortMsg = `Pivot to helping ${tPrefix} ${tName}: ease slightly (${Math.round(sameGroupDropped.signedGap)}m ahead) so they can latch onto your wheel.`;
      } else if (sameGroupDropped.signedGap < -3.5) {
        escortWatts = Math.min(Math.round(cp * 0.96), draftEval.calculatedWatts + 22);
        escortMsg = `Pivot to helping ${tPrefix} ${tName}: move up ${Math.round(Math.abs(sameGroupDropped.signedGap))}m in the group to ride alongside them.`;
      }
      return makeOrder({
        id: 'pivot-escort-leader',
        directiveTitle: `PIVOT · ESCORT ${tPrefix} ${tName.toUpperCase()}`,
        roleBadge: `PIVOT · ${tPrefix}`,
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: escortWatts,
        urgency: 'action',
        targetLeaderId: target.id,
        isPivot: true,
        message: escortMsg,
      });
    }

    // 2. Dropped leader close ahead (within 420m) and enough W' to bridge
    const aheadDropped = droppedLeaders
      .filter(
        (entry) =>
          entry.lGrpIdx < myGroupIdx &&
          entry.signedGap < 0 &&
          entry.absGap <= 420 &&
          wPrimeRatio >= 0.35
      )
      .sort(
        (a, b) =>
          rolePriority(a.leader.teamRole) - rolePriority(b.leader.teamRole) ||
          a.absGap - b.absGap
      )[0];

    if (aheadDropped) {
      const target = aheadDropped.leader;
      const tName = getLastName(target.name);
      const tPrefix = getRoleShortPrefix(target.teamRole);
      const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
      return makeOrder({
        id: 'pivot-bridge-leader',
        directiveTitle: `PIVOT · BRIDGE TO ${tPrefix} ${tName.toUpperCase()}!`,
        roleBadge: 'PIVOT · RESCUE',
        targetRole: 'bridge',
        showWattMeter: false,
        targetWatts: bridgeEval.calculatedWatts,
        urgency: 'urgent',
        targetLeaderId: target.id,
        isPivot: true,
        message: `${reasonContext} — pivot to rescuing ${tPrefix} ${tName}, stranded ${Math.round(aheadDropped.absGap)}m up the road!`,
      });
    }

    // 3. Dropped leader just behind (within 120m) -> ease up and wait
    const behindDropped = droppedLeaders
      .filter(
        (entry) =>
          entry.lGrpIdx > myGroupIdx &&
          entry.signedGap > 0 &&
          entry.absGap <= 120 &&
          distToGoMeters > 800
      )
      .sort(
        (a, b) =>
          rolePriority(a.leader.teamRole) - rolePriority(b.leader.teamRole) ||
          a.absGap - b.absGap
      )[0];

    if (behindDropped) {
      const target = behindDropped.leader;
      const tName = getLastName(target.name);
      const tPrefix = getRoleShortPrefix(target.teamRole);
      return makeOrder({
        id: 'pivot-wait-leader',
        directiveTitle: `PIVOT · WAIT FOR ${tPrefix} ${tName.toUpperCase()} (-${Math.round(behindDropped.absGap)}M)`,
        roleBadge: 'PIVOT · WAIT',
        targetRole: 'recover',
        showWattMeter: false,
        targetWatts: Math.round(cp * 0.60),
        urgency: 'action',
        zoneOverride: 'Z1',
        targetLeaderId: target.id,
        isPivot: true,
        message: `${reasonContext} — ${tPrefix} ${tName} is ${Math.round(behindDropped.absGap)}m behind you. Soft-pedal so they reconnect to your wheel.`,
      });
    }

    // 4. No dropped leader needs rescue nearby -> ride for own result
    return makeOwnResultOrder(reasonContext);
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
  // Breakaway and Go-For-Win jobs handle dropped-leader rescue (L1/L2/L3) and own-result pivots in their own evaluators.
  if (
    assignedJob !== 'breakaway' &&
    assignedJob !== 'go-for-win' &&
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

  // 5. Stepped just ahead of leader's group (<= 35m) under Sit-In / Control / Chase
  if (
    !player.pilotedLeaderId &&
    anchorLeader &&
    leaderGroupIdx !== -1 &&
    leaderGroupIdx > myGroupIdx &&
    (playerTeamOrder === 'control' ||
      playerTeamOrder === 'work' ||
      playerTeamOrder === 'chase' ||
      playerTeamOrder === 'sit-in') &&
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

  // 5B. Active Sprint Train or Mountain Train assignment (unified [5]/[6] Train vocabulary)
  if (player.sprintTrainStatus && player.sprintTrainStatus !== 'IDLE') {
    const isMtnTrain = player.sprintTrainMode === 'mountain';
    const trainLabel = isMtnTrain ? 'MOUNTAIN TRAIN' : 'SPRINT TRAIN';
    const targetName = anchorLeader ? getLastName(anchorLeader.name) : 'Leader';

    if (player.sprintTrainStatus === 'PEELING_OFF') {
      return makeOrder({
        id: 'train-peel-off',
        directiveTitle: `${trainLabel} · PEEL OFF WIDE`,
        roleBadge: 'PEEL OFF',
        targetRole: 'recover',
        showWattMeter: false,
        targetWatts: Math.round(cp * 0.62),
        urgency: 'recover',
        zoneOverride: 'Z1',
        message: `Pull turn complete! Swing wide out of the train so the next teammate inherits pilot steering cleanly.`,
      });
    }

    const slotIdx = player.sprintTrainSlotIndex ?? 0;
    if (slotIdx === 0) {
      const isDrilling = player.sprintTrainPhase === 'PULLING' || player.sprintTrainFullGas === true;
      const ratio = isMtnTrain
        ? isDrilling
          ? 1.20
          : 0.99
        : isDrilling
        ? distToGoMeters <= 1500
          ? 1.20
          : 1.12
        : 0.96;
      return makeOrder({
        id: 'train-pilot',
        directiveTitle: isMtnTrain
          ? isDrilling
            ? `MOUNTAIN TRAIN · DRILL IT FOR ${targetName.toUpperCase()}!`
            : `MOUNTAIN TRAIN · CLIMB TEMPO FOR ${targetName.toUpperCase()}`
          : isDrilling
          ? `SPRINT TRAIN · FULL GAS FOR ${targetName.toUpperCase()}!`
          : `SPRINT TRAIN · PILOT FOR ${targetName.toUpperCase()}`,
        roleBadge: isMtnTrain
          ? isDrilling
            ? 'DRILL IT · #1'
            : 'MTN TRAIN · #1'
          : isDrilling
          ? 'FULL GAS · #1'
          : 'SPRINT TRAIN · #1',
        targetRole: 'pull',
        showWattMeter: true,
        targetWatts: Math.round(cp * ratio),
        urgency: isDrilling ? 'urgent' : 'action',
        message: (z) =>
          isMtnTrain
            ? isDrilling
              ? `Burn-to-empty launchpad! Drill ${z} on the front to shred the climb for ${targetName}!`
              : `You are leading the Mountain Train. Drive relentless ${z} selection tempo ahead of ${targetName}.`
            : isDrilling
            ? `Full gas on the front of the Sprint Train! Hold ${z} and steer around slower traffic for ${targetName}!`
            : `You are slot #1 in the Sprint Train. Hold ${z} cleanly on ${targetName}'s line and keep the chain tight.`,
      });
    }

    const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
    return makeOrder({
      id: 'train-slot',
      directiveTitle: `${trainLabel} · HOLD SLOT #${slotIdx + 1} FOR ${targetName.toUpperCase()}`,
      roleBadge: `${isMtnTrain ? 'MTN' : 'TRAIN'} · #${slotIdx + 1}`,
      targetRole: 'draft',
      showWattMeter: true,
      targetWatts: Math.max(draftEval.calculatedWatts, Math.round(cp * (isMtnTrain ? 0.92 : 0.90))),
      urgency: 'action',
      message: (z) =>
        `Stay locked onto the wheel directly ahead in ${z} (${trainLabel} slot #${slotIdx + 1}) and prepare to inherit the front.`,
    });
  }

  // 6. Active Squad Team Orders ([2] Control, [3] Chase, [4] Attack) when sharing group with squad leader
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
      const chaseCfg = TEAM_TACTICS_CONFIG.chase;
      const leadBreakAhead = myGroupIdx > 0 ? groups[0] : undefined;
      const chaseThreat = leadBreakAhead
        ? evaluateBreakawayThreatForGroup(leadBreakAhead, myGroup, allRiders, totalDistanceKm)
        : null;
      const hasChaseTarget = teamTacticsContext
        ? teamTacticsContext.hasActiveChaseTarget
        : Boolean(leadBreakAhead && chaseThreat && chaseThreat.gapMeters > 15);
      const gapSeconds = teamTacticsContext
        ? teamTacticsContext.activeThreatGapSec
        : chaseThreat?.gapSeconds ?? 0;
      const isPanicClose = Boolean(
        hasChaseTarget &&
          (teamTacticsContext
            ? teamTacticsContext.chaseSubMode === 'panic'
            : gapSeconds <= chaseCfg.panicEnterGapSec)
      );

      if (!hasChaseTarget) {
        const [sMin, sMax] = chaseCfg.caughtSettleTempoRange;
        return makeOrder({
          id: 'chase-caught-settle',
          directiveTitle: `BREAK CAUGHT · SETTLE FRONT TEMPO`,
          roleBadge: 'CHASE · CAUGHT',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * ((sMin + sMax) * 0.5)),
          urgency: 'normal',
          message: (z) =>
            `All riders ahead are caught! Settle calmly into ${z} front tempo for ${leaderLabel} without wasting W'.`,
        });
      }

      if (player.pacelinePhase === 'rotating-off' || player.chaseStatus === 'PEELING_OFF') {
        return makeOrder({
          id: 'chase-rotating-off',
          directiveTitle: 'CHASE TURN DONE · ROTATE OFF & RECOVER',
          roleBadge: 'ROTATE OFF',
          targetRole: 'recover',
          showWattMeter: false,
          targetWatts: Math.round(cp * 0.62),
          urgency: 'normal',
          message: `Chase turn complete. Swing off cleanly and slot behind the last chasing teammate.`,
        });
      }

      const pState = myGroup.pacelineState;
      const isActiveChasePuller =
        !pState ||
        pState.activePullerId === player.id ||
        player.pacelinePhase === 'pulling' ||
        player.chaseStatus === 'PACELINE_PULLING';
      const gapClock = formatBreakawayGapClock(gapSeconds);

      if (isPanicClose) {
        const [pMin, pMax] = chaseCfg.panicPowerRange;
        const panicRatio = pMin + (pMax - pMin) * Math.min(1, Math.max(0, (wPrimeRatio - 0.20) / 0.50));
        if (isActiveChasePuller) {
          return makeOrder({
            id: 'chase-panic-pull',
            directiveTitle: `CLOSE GAP (${gapClock}) · HARD TURN FOR ${leaderLabel.toUpperCase()}!`,
            roleBadge: 'CHASE · CLOSE GAP',
            targetRole: 'pull',
            showWattMeter: true,
            targetWatts: Math.round(cp * panicRatio),
            urgency: 'urgent',
            message: (z) =>
              `Dangerous move ${gapClock} ahead! Drive a short, hard ${z} turn on the front to shut the gap down!`,
          });
        }
        const queueEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
        return makeOrder({
          id: 'chase-panic-queue',
          directiveTitle: `CLOSE GAP QUEUE (${gapClock}) · READY TO ROLL THROUGH`,
          roleBadge: 'CHASE · IN LINE',
          targetRole: 'draft',
          showWattMeter: false,
          targetWatts: queueEval.calculatedWatts,
          urgency: 'action',
          message: (z) =>
            `Hold tight in the Panic Close line (${z}, gap ${gapClock}) and roll through immediately when the front rider swings off.`,
        });
      }

      if (isActiveChasePuller) {
        const coalRatio = wPrimeRatio >= 0.35 ? 1.03 : 0.98;
        return makeOrder({
          id: 'chase-coalition-pull',
          directiveTitle: `CHASE BREAKAWAY (${gapClock}) · FRONT PULL`,
          roleBadge: 'CHASE · COALITION',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * coalRatio),
          urgency: 'action',
          message: (z) =>
            `Breakaway at ${gapClock}. Drive a steady ${z} coalition turn on the front to reel them in for ${leaderLabel}.`,
        });
      }

      const queueEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      return makeOrder({
        id: 'chase-coalition-queue',
        directiveTitle: `CHASE COALITION QUEUE (${gapClock}) · PREPARE TO PULL`,
        roleBadge: 'CHASE · IN LINE',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: queueEval.calculatedWatts,
        urgency: 'normal',
        message: (z) =>
          `Hold your wheel in the chase rotation (${z}, break at ${gapClock}) and prepare to roll through on the front.`,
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
          directiveTitle: 'TEAM ATTACK ORDER · BRIDGE TO ESCAPE!',
          roleBadge: 'BRIDGE · ATTACK',
          targetRole: 'bridge',
          showWattMeter: false,
          targetWatts: bridgeEval.calculatedWatts,
          urgency: 'urgent',
          message: `Team DS ordered a breakaway move! Drive hard to bridge across the ${Math.round(groups[0].leadDistance - player.distance)}m gap to Group 1.`,
        });
      }

      return makeOrder({
        id: 'break-launch',
        directiveTitle: 'TEAM ATTACK ORDER · LAUNCH BREAKAWAY!',
        roleBadge: 'ATTACK · BREAK',
        targetRole: 'attack',
        showWattMeter: false,
        targetWatts: Math.round(Math.min(player.maxSprintPower, cp * 1.45)),
        urgency: 'urgent',
        message: `Team DS called for an attack off the front! Surge hard to establish a breakaway for the squad.`,
      });
    }

    if (playerTeamOrder === 'control' || playerTeamOrder === 'work') {
      if (player.pacelinePhase === 'rotating-off') {
        return makeOrder({
          id: 'control-rotating-off',
          directiveTitle: 'ROTATE OFF · SLOT BEHIND CONTROL LINE',
          roleBadge: 'ROTATE OFF',
          targetRole: 'recover',
          showWattMeter: false,
          targetWatts: Math.round(cp * 0.62),
          urgency: 'normal',
          message: `Control turn complete. Drift back in Z1–Z2 along the shoulder and slot cleanly behind the last working teammate.`,
        });
      }

      const ctrlCfg = TEAM_TACTICS_CONFIG.control;
      const pState = myGroup.pacelineState;
      const isActiveControlPuller =
        !pState ||
        pState.activePullerId === player.id ||
        player.pacelinePhase === 'pulling';

      const controlAnchor = anchorLeader ?? player;
      const liveThreat = evaluateControlThreat({
        player: controlAnchor,
        playerGroup: myGroup,
        playerGroupIdx: myGroupIdx,
        groups,
        allRiders,
        stageKind: classifyStageThreatProfile(getActiveRoute()),
        distToFinishKm: distToGoMeters / 1000,
        userTeamName: player.team,
      });
      const isGatekeeping = Boolean(
        teamTacticsContext
          ? teamTacticsContext.gatekeeperActive
          : liveThreat.peakThreatScore >= ctrlCfg.gatekeeperThreatThreshold &&
              liveThreat.peakThreatGapSec <= ctrlCfg.gatekeeperMaxGapSec
      );
      const isClimbSector = (player.currentGradient ?? 0) >= TEAM_TACTICS_CONFIG.climbContext.enterGradient;

      if (isActiveControlPuller) {
        const [fMin, fMax] = ctrlCfg.flatTempoRange;
        const [cMin, cMax] = ctrlCfg.climbTempoRange;
        const [gMin, gMax] = ctrlCfg.gatekeeperPowerRange;
        const ratio = isGatekeeping
          ? (gMin + gMax) * 0.5
          : isClimbSector
          ? (cMin + cMax) * 0.5
          : (fMin + fMax) * 0.5;
        return makeOrder({
          id: isGatekeeping
            ? 'control-gatekeep-pull'
            : isClimbSector
            ? 'control-mtn-tempo'
            : 'control-pull-front',
          directiveTitle: isGatekeeping
            ? `GATEKEEPING · NEUTRALIZE THREAT FOR ${leaderLabel.toUpperCase()}!`
            : isClimbSector
            ? `CONTROL · MTN TEMPO FOR ${leaderLabel.toUpperCase()}`
            : `CONTROL · SET FRONT TEMPO FOR ${leaderLabel.toUpperCase()}`,
          roleBadge: isGatekeeping
            ? 'CONTROL · GATEKEEP'
            : isClimbSector
            ? 'CONTROL · MTN TEMPO'
            : 'CONTROL · TEMPO',
          targetRole: 'pull',
          showWattMeter: true,
          targetWatts: Math.round(cp * ratio),
          urgency: isGatekeeping ? 'urgent' : 'action',
          message: (z) =>
            isGatekeeping
              ? `Dangerous rival move detected! Surge in ${z} on the front to neutralize the threat for ${leaderLabel}!`
              : isClimbSector
              ? `Set steady defensive ${z} climb tempo on the front to deter early attacks without burning team W'.`
              : `Your turn on the front of the Control line! Set a smooth ${z} tempo with ${leaderLabel} sheltered behind.`,
        });
      }

      const queuePullEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      return makeOrder({
        id: 'control-queue',
        directiveTitle: isGatekeeping
          ? 'GATEKEEPING QUEUE · READY TO SURGE'
          : 'CONTROL QUEUE · PREPARE TO PULL',
        roleBadge: isGatekeeping ? 'GATEKEEP · LINE' : 'CONTROL · IN LINE',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: queuePullEval.calculatedWatts,
        urgency: isGatekeeping ? 'action' : 'normal',
        message: (z) =>
          isGatekeeping
            ? `Stay tight in the Gatekeeper rotation (${z}) and be ready to roll through to shut down the move.`
            : `Hold your wheel in the team Control rotation (${z}) behind the active front puller and roll through smoothly.`,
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
    const pilotedLeader = player.pilotedLeaderId
      ? allRiders.find((r) => r.id === player.pilotedLeaderId)
      : undefined;
    if (pilotedLeader) {
      const pName = getLastName(pilotedLeader.name);
      const pPrefix = getRoleShortPrefix(pilotedLeader.teamRole);
      return makeOrder({
        id: 'protect-escort',
        directiveTitle: `PILOTING ${pPrefix} ${pName.toUpperCase()}`,
        roleBadge: 'PILOT · LOCKED',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: draftEval.calculatedWatts,
        urgency: 'action',
        message: `${pPrefix} ${pName} is locked onto your wheel — steer into the open lane and pace them into position. Press [5] to release.`,
      });
    }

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

    // Hysteresis: tighten bridge re-entry range slightly when recovering from a pivot/own-result order
    const wasBreakPivot =
      previousOrderId != null &&
      (previousOrderId.startsWith('pivot-') || previousOrderId.startsWith('own-result-'));
    const maxBreakBridgeM = wasBreakPivot ? 320 : 380;

    if (myGroupIdx > 0 && groups[0] && groups[0].riderIds.length <= 6) {
      const gapAheadM = groups[0].leadDistance - player.distance;
      if (gapAheadM > 18 && gapAheadM <= maxBreakBridgeM) {
        if (wPrimeRatio >= 0.48) {
          const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
          return makeOrder({
            id: 'breakaway-bridge',
            directiveTitle: 'BRIDGE ACROSS TO THE BREAKAWAY!',
            roleBadge: 'BRIDGE · ESCAPE',
            targetRole: 'bridge',
            showWattMeter: false,
            targetWatts: bridgeEval.calculatedWatts,
            urgency: 'urgent',
            message: `A ${groups[0].riderIds.length}-rider breakaway is ${Math.round(gapAheadM)}m up the road! Close the gap across now.`,
          });
        }
        const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
        return makeOrder({
          id: 'breakaway-prep',
          directiveTitle: "RECHARGE W' TO BRIDGE BREAKAWAY",
          roleBadge: 'SIT IN · READY',
          targetRole: 'draft',
          showWattMeter: false,
          targetWatts: draftEval.calculatedWatts,
          urgency: 'normal',
          message: `A ${groups[0].riderIds.length}-rider breakaway is ${Math.round(gapAheadM)}m ahead. Your W' is at ${wPrimePct}% — sit in the wheels to recharge above 48%, then bridge across.`,
        });
      }

      // Missed the breakaway (> maxBreakBridgeM behind) -> auto-pivot to dropped leader rescue or own result
      return resolveTacticalPivotOrder('Breakaway gone up the road');
    }

    if (myGroupIdx === 0 && myGroupRiders.length > 6) {
      if (distToGoMeters <= 3000) {
        return makeOwnResultOrder('Too late to form a breakaway');
      }
      if (wPrimeRatio >= 0.55) {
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
        message: `Your W' is at ${wPrimePct}%. Sit in the wheels to recharge above 55%, then jump on the next breakaway move off the front.`,
      });
    }

    // Dropped behind a large front group (> 6 riders) -> auto-pivot instead of stuck W' loop
    return resolveTacticalPivotOrder('Dropped from the front group');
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
    const wasWinPivot =
      previousOrderId != null &&
      (previousOrderId.startsWith('pivot-') || previousOrderId.startsWith('own-result-'));
    const maxWinBridgeM = wasWinPivot ? 290 : 350;

    if (distToGoMeters <= 1000) {
      const closeEnoughToContest =
        myGroupIdx === 0 || (groups[0] && groups[0].leadDistance - player.distance <= 120);
      if (closeEnoughToContest) {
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
      return resolveTacticalPivotOrder('Out of reach of the stage win');
    }

    if (inFinale) {
      if (myGroupIdx > 0 && groups[0]) {
        const gapAheadM = groups[0].leadDistance - player.distance;
        if (gapAheadM <= maxWinBridgeM) {
          if (wPrimeRatio >= 0.42) {
            const bridgeEval = calculateTacticalWattage(player, 'bridge', allRiders, groups);
            return makeOrder({
              id: 'win-finale-bridge',
              directiveTitle: 'BRIDGE TO LEAD GROUP FOR STAGE WIN!',
              roleBadge: 'BRIDGE · WIN',
              targetRole: 'bridge',
              showWattMeter: false,
              targetWatts: bridgeEval.calculatedWatts,
              urgency: 'urgent',
              message: `We are in the finale and Group 1 is ${Math.round(gapAheadM)}m ahead! Bridge across to contest the stage win.`,
            });
          }
          const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
          return makeOrder({
            id: 'win-finale-prep',
            directiveTitle: "FINALE · RECHARGE W' TO BRIDGE",
            roleBadge: "SIT IN · RECHARGE",
            targetRole: 'draft',
            showWattMeter: false,
            targetWatts: draftEval.calculatedWatts,
            urgency: 'normal',
            message: `Group 1 is ${Math.round(gapAheadM)}m ahead and your W' is at ${wPrimePct}%. Recover above 42% in the wheels, then bridge for the win.`,
          });
        }
        // Dropped beyond bridgeable range in the finale -> pivot to rescue or own result
        return resolveTacticalPivotOrder('Out of contention for the stage win');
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

      const draftEval = calculateTacticalWattage(player, 'draft', allRiders, groups);
      return makeOrder({
        id: 'win-finale-prep',
        directiveTitle: "FINALE · RECHARGE W' FOR ATTACK",
        roleBadge: "SIT IN · RECHARGE",
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: draftEval.calculatedWatts,
        urgency: 'normal',
        message: `You are in the front group in the finale, with W' at ${wPrimePct}%. Hold the wheels to recharge above 55%, then launch your move.`,
      });
    }

    // Outside finale: if clearly dropped behind the main peloton (> 350m), pivot instead of saying "save legs for finale"
    const behindMainPack =
      myGroupIdx > 0 &&
      groups.some((g, idx) => idx < myGroupIdx && g.riderIds.length > 6 && g.leadDistance - player.distance > maxWinBridgeM);
    if (behindMainPack) {
      return resolveTacticalPivotOrder('Dropped behind the peloton');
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
