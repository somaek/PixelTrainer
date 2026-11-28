/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  PelotonGroup,
  RiderState,
  TeamOrder,
  UserPowerProfile,
} from './types.ts';
import { DomestiqueDsOrder } from './domestiqueOrders.ts';
import {
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  computeGroupRidePullWatts,
  getGroupRideOrderMeta,
  isGroupRideRider,
} from './groupRide.ts';
import { calculateTacticalWattage } from './drafting.ts';

export const PLAYER_ROTATE_OFF_DURATION_SEC = 5.0;
export const PLAYER_ROTATE_OFF_BOTTOM_CHANNEL_LANE = 0.68;
export const PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT = 0.06; // ±6% CP sweet spot window
export const SMALL_BREAKAWAY_MAX_RIDERS = 6;

export type PlayerRotationTurnState =
  | 'pulling'
  | 'up-next'
  | 'rotating-off'
  | 'ds-order'
  | 'following';

export type TargetWattageZoneStatus = 'low' | 'in-zone' | 'high' | 'ease-off';

export type PlayerPullMeterState = PlayerTargetWattageMeterState;

export interface PlayerTargetWattageMeterState {
  visible: boolean;
  mode: 'pull' | 'up-next' | 'rotating-off' | 'ds-order' | 'following';
  turnState: PlayerRotationTurnState;
  queuePosition: number | null;
  queueTotal: number;
  activePullerId: string | null;
  activePullerName: string | null;
  nextPullerId: string | null;
  nextPullerName: string | null;
  remainingTurnSec: number;
  totalTurnSec: number;
  rotateOffRemainingSec: number;
  canRotateOffNow: boolean;
  isRotatingOff: boolean;
  /** Target watts in Pro scale (rider.criticalPower) */
  targetProWatts: number;
  minProWatts: number;
  maxProWatts: number;
  /** Target watts in Real Trainer scale (userCpWatts) — Primary readout */
  targetRealWatts: number;
  minRealWatts: number;
  maxRealWatts: number;
  /** Live rider watts in Pro scale */
  liveProWatts: number;
  /** Live rider watts in Real Trainer scale — Primary live needle */
  liveRealWatts: number;
  pctCp: number;
  zoneLabel: string;
  zoneStatus: TargetWattageZoneStatus;
  /** Negative when below target band, 0 when inside target band, positive when above target band (in Real Watts) */
  deltaRealWatts: number;
  /** 0..100 horizontal needle position on the meter track */
  needlePct: number;
  /** 0..100 horizontal start of the target sweet-spot band */
  bandLeftPct: number;
  /** 0..100 horizontal width of the target sweet-spot band */
  bandWidthPct: number;
  /** 0..100 compliance score for time held in-zone during current pull */
  inZoneCompliancePct: number | null;
  headlineText: string;
  subheadlineText: string;
  actionPromptText: string;
}

function getShortRiderName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return parts[parts.length - 1] || name;
}

function formatZoneLabelFromPctCp(pctCp: number): string {
  if (pctCp < 62) return 'Z1 Recovery';
  if (pctCp < 78) return 'Z2 Endurance';
  if (pctCp < 92) return 'Z3 Tempo';
  if (pctCp <= 106) return 'Z4 Threshold';
  if (pctCp <= 122) return 'Z5 VO2Max';
  return 'Z6 Anaerobic';
}

/**
 * Converts a Pro-scaled wattage value into the user's personal Real Trainer Watts
 * using the ratio `userCpWatts / proCriticalPower`.
 */
export function proWattsToRealWatts(
  proWatts: number,
  proCriticalPower: number,
  userProfile?: UserPowerProfile | null
): number {
  const proCp = Math.max(100, proCriticalPower || 300);
  const userCp = Math.max(80, userProfile?.userCpWatts || proCp);
  return Math.max(0, Math.round(proWatts * (userCp / proCp)));
}

/**
 * Triggers or cancels a 5-second player rotation off into the bottom channel (`[O]` shortcut or HUD button).
 * - If the player is not currently rotating off:
 *   Steers the player into the bottom channel (`pacelineLaneTarget = +0.68`) for 5.0 seconds
 *   without clamping their speed (requiring the player to ease the pedals to let the line roll past),
 *   and immediately hands `activePullerId` to the next in-line rider in the group.
 * - If the player is already rotating off in the 5s window:
 *   Cancels the remaining rotate-off timer early and merges back to the main line (`0.0`).
 */
export function triggerPlayerRotateOff(params: {
  player: RiderState;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  groupRidePullDurationSec?: number;
}): { rotatedOff: boolean; message: string } {
  const { player, allRiders, groups, groupRidePullDurationSec } = params;
  const myGroup = groups.find((g) => g.riderIds.includes(player.id));
  const groupRiders = myGroup
    ? allRiders.filter((r) => !r.hasFinished && myGroup.riderIds.includes(r.id))
    : [player];

  // If already rotating off with active timer, pressing [O] again slots back in early
  if (
    player.pacelinePhase === 'rotating-off' &&
    (player.playerRotateOffTimer ?? 0) > 0
  ) {
    player.playerRotateOffTimer = 0;
    player.rotatingTimer = 0;
    player.pacelinePhase = 'following';
    player.pacelineLaneTarget = 0.0;
    player.recentSpeech = 'Slotting into line!';
    player.recentSpeechTimer = 1.8;
    return {
      rotatedOff: false,
      message: '🚴 Merged back into paceline from bottom channel.',
    };
  }

  // Enter 5-second bottom-channel rotation
  player.pacelinePhase = 'rotating-off';
  player.playerRotateOffTimer = PLAYER_ROTATE_OFF_DURATION_SEC;
  player.rotatingTimer = 0;
  player.playerPullInZoneSeconds = 0;
  player.playerPullTotalSeconds = 0;
  player.pacelineLaneTarget = PLAYER_ROTATE_OFF_BOTTOM_CHANNEL_LANE;
  player.recentSpeech = 'Rotating off!';
  player.recentSpeechTimer = 2.2;
  player.statusEmoji = '↩️';
  player.statusEmojiTimer = 2.2;

  let nextPullerLabel = '';
  if (myGroup && myGroup.pacelineState) {
    const pState = myGroup.pacelineState;
    const candidates = groupRiders
      .filter((r) => r.id !== player.id && r.pacelinePhase !== 'rotating-off' && !r.isBonked)
      .sort((a, b) => b.distance - a.distance);

    if (pState.activePullerId === player.id && candidates.length > 0) {
      const nextPuller = candidates[0];
      pState.activePullerId = nextPuller.id;
      pState.phaseTimer = 0;
      if (isGroupRideRider(player)) {
        pState.pullDuration = clampGroupRidePullDuration(
          groupRidePullDurationSec ?? GROUP_RIDE_PULL_DURATION_SEC
        );
      }
      nextPuller.pacelinePhase = 'pulling';
      nextPuller.pacelineLaneTarget = 0.0;
      nextPullerLabel = ` — ${getShortRiderName(nextPuller.name)} takes the front`;
    }

    // Move player to the dropping tail of the queue
    const inLineIds = candidates.map((r) => r.id);
    const otherDroppingIds = pState.queue.filter(
      (id) => id !== player.id && !inLineIds.includes(id)
    );
    pState.queue = [...inLineIds, ...otherDroppingIds, player.id];
  }

  return {
    rotatedOff: true,
    message: `↩️ Rotating off into bottom channel for 5s${nextPullerLabel}. Ease pedals to let the line through!`,
  };
}

/**
 * Resolves the target pull wattage (in Pro scale) for the player when pulling or up-next in a paceline.
 */
function resolvePlayerPacelineTargetProWatts(params: {
  player: RiderState;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  teamOrder?: TeamOrder;
  domestiqueDsOrder?: DomestiqueDsOrder | null;
}): { targetProWatts: number; pctCp: number; zoneLabel: string } {
  const { player, allRiders, groups, teamOrder, domestiqueDsOrder } = params;
  const proCp = Math.max(100, player.criticalPower || 300);

  if (isGroupRideRider(player)) {
    const meta = getGroupRideOrderMeta(teamOrder);
    const pullWatts = computeGroupRidePullWatts(player, teamOrder);
    const pctCp = Math.round(meta.pullMultiplier * 100);
    return {
      targetProWatts: pullWatts,
      pctCp,
      zoneLabel: `${meta.label} (${pctCp}% CP)`,
    };
  }

  // If the player is a domestique with an active watt-based DS directive (pull or lead-out), honor that target wattage
  if (domestiqueDsOrder && domestiqueDsOrder.showWattMeter) {
    return {
      targetProWatts: domestiqueDsOrder.targetWatts,
      pctCp: domestiqueDsOrder.pctCp,
      zoneLabel: `${domestiqueDsOrder.zoneLabel} · ${domestiqueDsOrder.pctCp}% CP`,
    };
  }

  // Standard race paceline pull calculation
  const pullEval = calculateTacticalWattage(player, 'pull', allRiders, groups);
  // Ensure front pull target is at least a steady tempo/threshold pull (~85%–105% CP) rather than a draft coast value
  const minPullWatts = Math.round(proCp * 0.85);
  const maxPullWatts = Math.round(proCp * 1.18);
  const rawPullWatts = Math.max(
    minPullWatts,
    Math.min(maxPullWatts, pullEval.calculatedWatts || Math.round(proCp * 0.96))
  );
  const pctCp = Math.round((rawPullWatts / proCp) * 100);
  return {
    targetProWatts: rawPullWatts,
    pctCp,
    zoneLabel: `${formatZoneLabelFromPctCp(pctCp)} (${pctCp}% CP)`,
  };
}

/**
 * Evaluates the player's current paceline rotation turn status ('pulling', 'up-next', 'rotating-off', 'ds-order', or 'following')
 * and computes the horizontal Target-Wattage Mini-Game Meter state.
 */
export function evaluatePlayerPullAndMeterState(params: {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  teamOrder?: TeamOrder;
  userPowerProfile?: UserPowerProfile | null;
  fallbackRealWatts?: number;
  domestiqueDsOrder?: DomestiqueDsOrder | null;
  groupRidePullDurationSec?: number;
  isNeutralized?: boolean;
}): PlayerTargetWattageMeterState {
  const {
    player,
    allRiders,
    groups,
    teamOrder,
    userPowerProfile,
    fallbackRealWatts = 0,
    domestiqueDsOrder = null,
    groupRidePullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
    isNeutralized = false,
  } = params;

  const emptyState: PlayerTargetWattageMeterState = {
    visible: false,
    mode: 'following',
    turnState: 'following',
    queuePosition: null,
    queueTotal: 0,
    activePullerId: null,
    activePullerName: null,
    nextPullerId: null,
    nextPullerName: null,
    remainingTurnSec: 0,
    totalTurnSec: 30,
    rotateOffRemainingSec: 0,
    canRotateOffNow: false,
    isRotatingOff: false,
    targetProWatts: 0,
    minProWatts: 0,
    maxProWatts: 0,
    targetRealWatts: 0,
    minRealWatts: 0,
    maxRealWatts: 0,
    liveProWatts: 0,
    liveRealWatts: 0,
    pctCp: 0,
    zoneLabel: '',
    zoneStatus: 'in-zone',
    deltaRealWatts: 0,
    needlePct: 50,
    bandLeftPct: 38,
    bandWidthPct: 24,
    inZoneCompliancePct: null,
    headlineText: '',
    subheadlineText: '',
    actionPromptText: '',
  };

  if (!player || player.hasFinished) {
    return emptyState;
  }

  const proCp = Math.max(100, player.criticalPower || 300);
  const userCp = Math.max(80, userPowerProfile?.userCpWatts || proCp);
  const liveProWatts = Math.max(0, Math.round(player.power || 0));
  const liveRealWatts =
    player.isTrainerControlled && typeof player.realTrainerWatts === 'number'
      ? Math.max(0, Math.round(player.realTrainerWatts))
      : fallbackRealWatts > 0
      ? Math.max(0, Math.round(fallbackRealWatts))
      : proWattsToRealWatts(liveProWatts, proCp, userPowerProfile);

  const myGroup = groups.find((g) => g.riderIds.includes(player.id));
  const groupRiders = myGroup
    ? allRiders.filter((r) => !r.hasFinished && myGroup.riderIds.includes(r.id))
    : [player];
  const pState = myGroup?.pacelineState;

  // Determine active queue order among non-rotating-off riders in the paceline
  const inLineQueueIds = pState
    ? pState.queue.filter((id) => {
        const r = groupRiders.find((gr) => gr.id === id);
        return Boolean(r && r.pacelinePhase !== 'rotating-off');
      })
    : groupRiders
        .filter((r) => r.pacelinePhase !== 'rotating-off')
        .sort((a, b) => b.distance - a.distance)
        .map((r) => r.id);

  // Ensure activePullerId is at index 0 of inLineQueueIds if present
  const activePullerId =
    pState?.activePullerId && inLineQueueIds.includes(pState.activePullerId)
      ? pState.activePullerId
      : inLineQueueIds[0] ?? null;

  const orderedTurnIds = activePullerId
    ? [activePullerId, ...inLineQueueIds.filter((id) => id !== activePullerId)]
    : inLineQueueIds;

  const nextPullerId = orderedTurnIds.length >= 2 ? orderedTurnIds[1] : null;
  const activePullerRider = groupRiders.find((r) => r.id === activePullerId);
  const nextPullerRider = groupRiders.find((r) => r.id === nextPullerId);
  const activePullerName = activePullerRider ? getShortRiderName(activePullerRider.name) : null;
  const nextPullerName = nextPullerRider ? getShortRiderName(nextPullerRider.name) : null;

  const isRotatingOff =
    player.pacelinePhase === 'rotating-off' &&
    ((player.playerRotateOffTimer ?? 0) > 0 || (player.rotatingTimer ?? 0) < 15.0);
  const rotateOffRemainingSec =
    (player.playerRotateOffTimer ?? 0) > 0
      ? Math.max(0, player.playerRotateOffTimer!)
      : isRotatingOff
      ? Math.max(0, PLAYER_ROTATE_OFF_DURATION_SEC - (player.rotatingTimer ?? 0))
      : 0;

  const playerTurnIdx = orderedTurnIds.indexOf(player.id);
  const queuePosition = isRotatingOff
    ? orderedTurnIds.length + 1
    : playerTurnIdx >= 0
    ? playerTurnIdx + 1
    : null;
  const queueTotal = Math.max(groupRiders.length, orderedTurnIds.length);

  const totalTurnSec = pState
    ? Math.max(5, pState.pullDuration)
    : isGroupRideRider(player)
    ? clampGroupRidePullDuration(groupRidePullDurationSec)
    : 30;
  const remainingTurnSec = pState
    ? Math.max(0, totalTurnSec - pState.phaseTimer)
    : totalTurnSec;

  const isPlayerPulling =
    !isRotatingOff &&
    groupRiders.length >= 2 &&
    (activePullerId === player.id || player.pacelinePhase === 'pulling');
  const isPlayerUpNext =
    !isRotatingOff &&
    !isPlayerPulling &&
    groupRiders.length >= 2 &&
    nextPullerId === player.id;

  const canRotateOffNow = groupRiders.length >= 2 || isRotatingOff;

  const isGroupRide = isGroupRideRider(player);
  const isManualRotateOff =
    player.pacelinePhase === 'rotating-off' && (player.playerRotateOffTimer ?? 0) > 0;
  const isDomestiqueInTeamRace =
    !isGroupRide && player.raceMode === 'team' && player.teamRole === 'domestique';
  const isSmallBreakawayPaceline =
    !isGroupRide &&
    !isNeutralized &&
    groupRiders.length >= 2 &&
    groupRiders.length <= SMALL_BREAKAWAY_MAX_RIDERS;
  const isLeadOutDsOrder =
    domestiqueDsOrder?.id === 'leadout-pilot' ||
    domestiqueDsOrder?.id === 'leadout-windbreaker';

  // Determine whether the horizontal meter should be visible and in which mode.
  // Watt targets are shown strictly for watt-based pacing tasks:
  // - Group Rides (2+ riders): pull, up-next, rotating-off
  // - Domestiques: watt-based DS orders (pulls & lead-outs); hidden for visual/feel & reactive tasks (unless manual [O] rotate-off)
  // - Team Leaders / Solo Racers: small breakaway pacelines (2-6 riders) or manual [O] rotate-off; hidden in large pelotons (>6)
  // - Neutralized rollout behind Pace Car: always hidden
  let mode: PlayerTargetWattageMeterState['mode'] = 'following';
  let turnState: PlayerRotationTurnState = 'following';

  const isBreakawayOptedOutSitIn =
    isSmallBreakawayPaceline && player.breakawayCoopChoice === 'sit-in';

  if (isNeutralized) {
    mode = 'following';
    turnState = 'following';
  } else if (isGroupRide) {
    if (isRotatingOff) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    } else if (isPlayerPulling) {
      mode = 'pull';
      turnState = 'pulling';
    } else if (isPlayerUpNext) {
      mode = 'up-next';
      turnState = 'up-next';
    }
  } else if (isBreakawayOptedOutSitIn) {
    // Player explicitly chose Sit In for this 2-6 rider breakaway: hide watt meter unless manually rotating off
    if (isManualRotateOff) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    }
  } else if (isDomestiqueInTeamRace) {
    if (domestiqueDsOrder) {
      if (!domestiqueDsOrder.showWattMeter) {
        if (isManualRotateOff) {
          mode = 'rotating-off';
          turnState = 'rotating-off';
        }
      } else if (isLeadOutDsOrder) {
        if (isManualRotateOff) {
          mode = 'rotating-off';
          turnState = 'rotating-off';
        } else {
          mode = 'ds-order';
          turnState = 'ds-order';
        }
      } else {
        // Structured watt-based pull directives (Pace train, Controlling pull, Breakaway/Winning-move pull)
        if (isRotatingOff) {
          mode = 'rotating-off';
          turnState = 'rotating-off';
        } else if (isPlayerPulling) {
          mode = 'pull';
          turnState = 'pulling';
        } else if (isPlayerUpNext) {
          mode = 'up-next';
          turnState = 'up-next';
        } else if (domestiqueDsOrder.id !== 'pace-queue') {
          mode = 'ds-order';
          turnState = 'ds-order';
        }
      }
    } else {
      // Fallback when called without a DS order: allow structured rotations (small breakaway or Team Pace) & manual [O] rotate-off
      if (isManualRotateOff || ((isSmallBreakawayPaceline || teamOrder === 'work') && isRotatingOff)) {
        mode = 'rotating-off';
        turnState = 'rotating-off';
      } else if (isSmallBreakawayPaceline || teamOrder === 'work') {
        if (isPlayerPulling) {
          mode = 'pull';
          turnState = 'pulling';
        } else if (isPlayerUpNext) {
          mode = 'up-next';
          turnState = 'up-next';
        }
      }
    }
  } else {
    // Team Leader or Solo Racer: only show in small breakaway pacelines (2-6 riders) or manual [O] rotate-off
    if (isManualRotateOff || (isSmallBreakawayPaceline && isRotatingOff)) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    } else if (isSmallBreakawayPaceline) {
      if (isPlayerPulling) {
        mode = 'pull';
        turnState = 'pulling';
      } else if (isPlayerUpNext) {
        mode = 'up-next';
        turnState = 'up-next';
      }
    }
  }

  const visible =
    mode === 'pull' ||
    mode === 'up-next' ||
    mode === 'rotating-off' ||
    mode === 'ds-order';

  // Target wattage calculation
  let targetProWatts = 0;
  let pctCp = 0;
  let zoneLabel = '';

  if (mode === 'rotating-off') {
    // During 5s bottom-channel drop-back, target is an easy coast / soft-pedal (< 55% CP) so the line rolls past
    targetProWatts = Math.round(proCp * 0.45);
    pctCp = 45;
    zoneLabel = 'Z1 Soft-Pedal / Coast';
  } else if (mode === 'ds-order' && domestiqueDsOrder) {
    targetProWatts = domestiqueDsOrder.targetWatts;
    pctCp = domestiqueDsOrder.pctCp;
    zoneLabel = `${domestiqueDsOrder.zoneLabel} · ${domestiqueDsOrder.pctCp}% CP`;
  } else {
    const resolved = resolvePlayerPacelineTargetProWatts({
      player,
      allRiders,
      groups,
      teamOrder,
      domestiqueDsOrder,
    });
    targetProWatts = resolved.targetProWatts;
    pctCp = resolved.pctCp;
    zoneLabel = resolved.zoneLabel;
  }

  const halfBandPro = Math.max(
    15,
    Math.round(proCp * PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT)
  );
  const minProWatts =
    mode === 'rotating-off' ? 0 : Math.max(40, targetProWatts - halfBandPro);
  const maxProWatts =
    mode === 'rotating-off'
      ? Math.round(proCp * 0.62)
      : targetProWatts + halfBandPro;

  const targetRealWatts = proWattsToRealWatts(targetProWatts, proCp, userPowerProfile);
  const halfBandReal = Math.max(
    12,
    Math.round(userCp * PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT)
  );
  const minRealWatts =
    mode === 'rotating-off' ? 0 : Math.max(30, targetRealWatts - halfBandReal);
  const maxRealWatts =
    mode === 'rotating-off'
      ? Math.round(userCp * 0.62)
      : targetRealWatts + halfBandReal;

  // Evaluate live needle vs target band (using Real Watts primary)
  let zoneStatus: TargetWattageZoneStatus = 'in-zone';
  let deltaRealWatts = 0;

  if (mode === 'rotating-off') {
    if (liveRealWatts <= maxRealWatts) {
      zoneStatus = 'in-zone';
      deltaRealWatts = 0;
    } else {
      zoneStatus = 'ease-off';
      deltaRealWatts = liveRealWatts - maxRealWatts;
    }
  } else if (liveRealWatts < minRealWatts) {
    zoneStatus = 'low';
    deltaRealWatts = liveRealWatts - minRealWatts; // negative
  } else if (liveRealWatts > maxRealWatts) {
    zoneStatus = 'high';
    deltaRealWatts = liveRealWatts - maxRealWatts; // positive
  } else {
    zoneStatus = 'in-zone';
    deltaRealWatts = 0;
  }

  // Horizontal scale bounds so the sweet-spot band sits comfortably near the center of the bar
  const scaleMinReal =
    mode === 'rotating-off'
      ? 0
      : Math.max(0, Math.round(targetRealWatts - halfBandReal * 2.6));
  const scaleMaxReal =
    mode === 'rotating-off'
      ? Math.max(120, Math.round(userCp * 1.15))
      : Math.max(scaleMinReal + 60, Math.round(targetRealWatts + halfBandReal * 2.6));
  const scaleSpan = Math.max(1, scaleMaxReal - scaleMinReal);

  const clampPct = (val: number) => Math.max(0, Math.min(100, val));
  const bandLeftPct = clampPct(((minRealWatts - scaleMinReal) / scaleSpan) * 100);
  const bandRightPct = clampPct(((maxRealWatts - scaleMinReal) / scaleSpan) * 100);
  const bandWidthPct = Math.max(8, bandRightPct - bandLeftPct);
  const needlePct = clampPct(((liveRealWatts - scaleMinReal) / scaleSpan) * 100);

  const totalPullSec = player.playerPullTotalSeconds ?? 0;
  const inZonePullSec = player.playerPullInZoneSeconds ?? 0;
  const inZoneCompliancePct =
    totalPullSec >= 0.4
      ? Math.max(0, Math.min(100, Math.round((inZonePullSec / totalPullSec) * 100)))
      : null;

  // Build human-readable headlines & action prompts
  let headlineText = '';
  let subheadlineText = '';
  let actionPromptText = '';

  if (mode === 'rotating-off') {
    const secsText = rotateOffRemainingSec.toFixed(1);
    headlineText = `↩️ ROTATING OFF (BOTTOM CHANNEL) · ${secsText}s`;
    subheadlineText = `Ease pedals (<${maxRealWatts}W You / <${maxProWatts}W Pro) so ${
      activePullerName || 'the paceline'
    } rolls through · [O] Merge Now`;
    actionPromptText =
      zoneStatus === 'in-zone'
        ? 'DROPPING BACK CLEANLY ✓'
        : `EASE PEDALS (-${deltaRealWatts}W) ◀`;
  } else if (mode === 'pull') {
    const secsLeft = Math.ceil(remainingTurnSec);
    headlineText = `🚴 YOUR TURN TO PULL · ${secsLeft}s LEFT`;
    subheadlineText = nextPullerName
      ? `Next in line: ${nextPullerName} · Auto-rotates at 0s or press [O] to pull off now`
      : `Setting front pace · Press [O] anytime to rotate off for 5s`;
    actionPromptText =
      zoneStatus === 'in-zone'
        ? `SWEET SPOT LOCKED ✓${inZoneCompliancePct !== null ? ` (${inZoneCompliancePct}%)` : ''}`
        : zoneStatus === 'low'
        ? `PUSH +${Math.abs(deltaRealWatts)}W ▶`
        : `EASE -${deltaRealWatts}W ◀`;
  } else if (mode === 'up-next') {
    const secsUntil = Math.ceil(remainingTurnSec);
    headlineText = `⏭️ UP NEXT IN ROTATION (2ND WHEEL) · IN ${secsUntil}s`;
    subheadlineText = `Behind ${
      activePullerName || 'front puller'
    } · Next pull target: ${minRealWatts}–${maxRealWatts}W You (${minProWatts}–${maxProWatts}W Pro)`;
    actionPromptText = `READY FOR PULL IN ${secsUntil}s`;
  } else if (mode === 'ds-order' && domestiqueDsOrder) {
    headlineText = `📻 DS TARGET ZONE · ${domestiqueDsOrder.roleBadge}`;
    subheadlineText = `${domestiqueDsOrder.directiveTitle} · Target ${minRealWatts}–${maxRealWatts}W You (${minProWatts}–${maxProWatts}W Pro)`;
    actionPromptText =
      zoneStatus === 'in-zone'
        ? 'ON DS TARGET ✓'
        : zoneStatus === 'low'
        ? `PUSH +${Math.abs(deltaRealWatts)}W ▶`
        : `EASE -${deltaRealWatts}W ◀`;
  }

  return {
    visible,
    mode,
    turnState,
    queuePosition,
    queueTotal,
    activePullerId,
    activePullerName,
    nextPullerId,
    nextPullerName,
    remainingTurnSec,
    totalTurnSec,
    rotateOffRemainingSec,
    canRotateOffNow,
    isRotatingOff,
    targetProWatts,
    minProWatts,
    maxProWatts,
    targetRealWatts,
    minRealWatts,
    maxRealWatts,
    liveProWatts,
    liveRealWatts,
    pctCp,
    zoneLabel,
    zoneStatus,
    deltaRealWatts,
    needlePct,
    bandLeftPct,
    bandWidthPct,
    inZoneCompliancePct,
    headlineText,
    subheadlineText,
    actionPromptText,
  };
}

/**
 * Steps the player's in-zone compliance timer during an active pull turn or DS order.
 */
export function stepPlayerPullInZoneStats(
  player: RiderState,
  meter: PlayerTargetWattageMeterState,
  dtSeconds: number
): void {
  if (dtSeconds <= 0) return;
  if (meter.mode === 'pull' || meter.mode === 'ds-order') {
    player.playerPullTotalSeconds = (player.playerPullTotalSeconds ?? 0) + dtSeconds;
    if (meter.zoneStatus === 'in-zone') {
      player.playerPullInZoneSeconds = (player.playerPullInZoneSeconds ?? 0) + dtSeconds;
    }
  } else if (meter.mode === 'rotating-off') {
    player.playerPullTotalSeconds = 0;
    player.playerPullInZoneSeconds = 0;
  }
}
