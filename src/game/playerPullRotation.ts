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
import {
  BIKE_LENGTH,
  PLAYER_FRONT_ROW_TOLERANCE_METERS,
  PLAYER_SECOND_WHEEL_MAX_GAP_METERS,
  ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD,
  ROTATE_OFF_CLIMB_LANE_2D,
  ROTATE_OFF_EMERGENCY_TIMEOUT_SEC,
  ROTATE_OFF_WIDE_LANE_2D,
  SLACKER_TOKEN_PULL_DURATION_SEC,
  calculateTacticalWattage,
  clearRotateOffState,
  computeRotateOffSpeedPlan,
  findRotateOffSlotTargetRider,
  getGroupFrontRiderDistance,
  getSmallGroupStandardPullDurationSec,
  isPlayerAtGroupFront,
  isPlayerPhysicallySecondWheel,
  isRiderSitInSlacker,
  resolveRotateOffSide,
} from './drafting.ts';
import {
  PowerSample,
  computeSmoothedPower,
  scaleRealWattsToPro,
} from './powerScaling.ts';

export {
  PLAYER_FRONT_ROW_TOLERANCE_METERS,
  PLAYER_SECOND_WHEEL_MAX_GAP_METERS,
  getGroupFrontRiderDistance,
  isPlayerAtGroupFront,
  isPlayerPhysicallySecondWheel,
};

export const PLAYER_ROTATE_OFF_DURATION_SEC = 5.0; // Legacy export kept for compatibility; rotation is now position-based
export const PLAYER_ROTATE_OFF_BOTTOM_CHANNEL_LANE = ROTATE_OFF_WIDE_LANE_2D;
export const PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT = 0.06; // ±6% CP sweet spot window
export const SMALL_BREAKAWAY_MAX_RIDERS = 6;
export const SMALL_GROUP_PACELINE_STRIP_MAX_RIDERS = 8;
export const TARGET_METER_LIVE_SMOOTH_WINDOW_SEC = 5.0;
export const TARGET_METER_TARGET_TAU_SEC = 1.8;
export const TARGET_METER_VISUAL_NEEDLE_TAU_SEC = 0.22;
export const TARGET_METER_VISUAL_BAND_TAU_SEC = 0.28;

export type PlayerRotationTurnState =
  | 'pulling'
  | 'up-next'
  | 'rotating-off'
  | 'ds-order'
  | 'following';

export type TargetWattageZoneStatus = 'low' | 'in-zone' | 'high' | 'ease-off';

export type PacelineQueueMemberRoleTag =
  | 'pulling'
  | 'token-pull'
  | 'up-next'
  | 'working'
  | 'slacking'
  | 'rotating-off';

export interface PacelineQueueMemberSummary {
  riderId: string;
  shortName: string;
  bib: number;
  isPlayer: boolean;
  isUserTeam: boolean;
  queueOrder: number;
  roleTag: PacelineQueueMemberRoleTag;
  pullDurationSec?: number;
}

export type PlayerPullMeterState = PlayerTargetWattageMeterState;

export interface PlayerTargetWattageMeterState {
  visible: boolean;
  /** True when the ordered paceline turn/slacker strip should display (2-8 rider groups or when meter is visible) */
  pacelineStripVisible: boolean;
  pacelineQueueStrip: PacelineQueueMemberSummary[];
  workingRidersCount: number;
  slackingRidersCount: number;
  rotateOffTargetName: string | null;
  rotateOffSlottingAheadOfSlackers: boolean;
  rotateOffProgressPct: number;
  rotateOffRemainingMeters: number;
  rotateOffStage: 'swing-out' | 'braking' | 'matching' | 'tucking' | null;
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
 * Triggers or cancels a position-based player rotation off (`[O]` shortcut or HUD button).
 * - If the player is not currently rotating off:
 *   Swings the player wide away from the wind / opposite the working line, identifies the
 *   last working wheel ahead of any sit-in slackers, immediately hands `activePullerId` to
 *   the next in-line rider, and lets physics feather brakes and auto-slot behind that wheel.
 * - If the player is already rotating off:
 *   Cancels the rotation early and merges smoothly back into the main line (`0.0`).
 */
export function triggerPlayerRotateOff(params: {
  player: RiderState;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  groupRidePullDurationSec?: number;
  crosswindSkew?: number;
}): { rotatedOff: boolean; message: string } {
  const { player, allRiders, groups, groupRidePullDurationSec, crosswindSkew = 0 } = params;
  const myGroup = groups.find((g) => g.riderIds.includes(player.id));
  const groupRiders = myGroup
    ? allRiders.filter((r) => !r.hasFinished && myGroup.riderIds.includes(r.id))
    : [player];

  // If already rotating off, pressing [O] again slots back in early
  if (
    player.pacelinePhase === 'rotating-off' ||
    (player.playerRotateOffTimer ?? 0) > 0
  ) {
    clearRotateOffState(player, groupRiders.length < 2 ? 'solo' : 'following');
    player.recentSpeech = 'Slotting into line!';
    player.recentSpeechTimer = 1.8;
    return {
      rotatedOff: false,
      message: '🚴 Merged back into paceline.',
    };
  }

  // Never arm a rotate-off when riding solo
  if (groupRiders.length < 2) {
    clearRotateOffState(player, 'solo');
    return {
      rotatedOff: false,
      message: '🚴 Riding solo — staying centered on the road.',
    };
  }

  const isGroupRide = isGroupRideRider(player);
  const isClimbing = (player.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;
  const slotInfo = findRotateOffSlotTargetRider(player, groupRiders, isGroupRide);
  const peelSide = resolveRotateOffSide(crosswindSkew, player.laneOffset ?? 0);

  // Enter position-based peel-off rotation (tighter step-aside on climbs, wide peel-off on flats/descents)
  player.pacelinePhase = 'rotating-off';
  player.pacelineRotationState = 'SWINGING_OFF';
  player.playerRotateOffTimer = 0;
  player.rotatingTimer = 0;
  player.rotateOffStage = 'swing-out';
  player.rotateOffSide = peelSide;
  player.rotateOffTargetRiderId = slotInfo.targetRider?.id ?? null;
  player.rotateOffInitialGapMeters = slotInfo.targetRider
    ? Math.max(1.5, player.distance - (slotInfo.targetRider.distance - BIKE_LENGTH))
    : 0;
  player.playerPullInZoneSeconds = 0;
  player.playerPullTotalSeconds = 0;
  player.pacelineLaneTarget =
    peelSide * (isClimbing ? ROTATE_OFF_CLIMB_LANE_2D : ROTATE_OFF_WIDE_LANE_2D);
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
      if (isGroupRide) {
        pState.pullDuration = clampGroupRidePullDuration(
          groupRidePullDurationSec ?? GROUP_RIDE_PULL_DURATION_SEC
        );
      } else if (groupRiders.length <= SMALL_GROUP_PACELINE_STRIP_MAX_RIDERS) {
        const nextIsSlacker = isRiderSitInSlacker(nextPuller, false);
        const allSitIn = groupRiders.every((gr) => isRiderSitInSlacker(gr, false));
        pState.pullDuration = allSitIn
          ? 30.0
          : nextIsSlacker
          ? SLACKER_TOKEN_PULL_DURATION_SEC
          : getSmallGroupStandardPullDurationSec(groupRiders.length);
      }
      nextPuller.pacelinePhase = 'pulling';
      nextPuller.pacelineRotationState = 'WORKING_LINE';
      nextPuller.pacelineLaneTarget = 0.0;
      nextPullerLabel = ` — ${getShortRiderName(nextPuller.name)} takes the front`;
    }

    // Slot player behind working riders (ahead of sit-in slackers) when working, or at the tail
    const inLineIds = candidates.map((r) => r.id);
    const otherDroppingIds = pState.queue.filter(
      (id) => id !== player.id && !inLineIds.includes(id)
    );
    if (slotInfo.isBehindWorkingRotation && !slotInfo.isSitIn && slotInfo.targetRider) {
      const targetIdx = inLineIds.indexOf(slotInfo.targetRider.id);
      if (targetIdx >= 0) {
        const reordered = [...inLineIds];
        reordered.splice(targetIdx + 1, 0, player.id);
        pState.queue = [...reordered, ...otherDroppingIds];
      } else {
        pState.queue = [...inLineIds, ...otherDroppingIds, player.id];
      }
    } else {
      pState.queue = [...inLineIds, ...otherDroppingIds, player.id];
    }
  }

  const targetWheelNote = slotInfo.targetRider
    ? ` behind ${getShortRiderName(slotInfo.targetRider.name)}${
        slotInfo.isBehindWorkingRotation ? ' (ahead of slackers)' : ''
      }`
    : '';

  return {
    rotatedOff: true,
    message: isClimbing
      ? `↩️ Easing slightly to slot in${targetWheelNote}${nextPullerLabel}.`
      : `↩️ Swinging wide to slot in${targetWheelNote}${nextPullerLabel}.`,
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
  /** Optional 5-second smoothed live real wattage (used for Target Meter only; leaves bike physics instant) */
  smoothedLiveRealWatts?: number;
  /** Optional exponentially smoothed target pro wattage so terrain/order shifts glide instead of jumping */
  smoothedTargetProWatts?: number;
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
    smoothedLiveRealWatts,
    smoothedTargetProWatts,
  } = params;

  const emptyState: PlayerTargetWattageMeterState = {
    visible: false,
    pacelineStripVisible: false,
    pacelineQueueStrip: [],
    workingRidersCount: 0,
    slackingRidersCount: 0,
    rotateOffTargetName: null,
    rotateOffSlottingAheadOfSlackers: false,
    rotateOffProgressPct: 0,
    rotateOffRemainingMeters: 0,
    rotateOffStage: null,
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
  const rawLiveProWatts = Math.max(0, Math.round(player.power || 0));
  const rawLiveRealWatts =
    player.isTrainerControlled && typeof player.realTrainerWatts === 'number'
      ? Math.max(0, Math.round(player.realTrainerWatts))
      : fallbackRealWatts > 0
      ? Math.max(0, Math.round(fallbackRealWatts))
      : proWattsToRealWatts(rawLiveProWatts, proCp, userPowerProfile);

  const hasSmoothedLive =
    typeof smoothedLiveRealWatts === 'number' && Number.isFinite(smoothedLiveRealWatts);
  const liveRealWatts = hasSmoothedLive
    ? Math.max(0, Math.round(smoothedLiveRealWatts))
    : rawLiveRealWatts;
  const liveProWatts = hasSmoothedLive
    ? userPowerProfile
      ? scaleRealWattsToPro(liveRealWatts, userPowerProfile, {
          criticalPower: proCp,
          maxSprintPower: player.maxSprintPower || Math.round(proCp * 2.8),
          wPrimeMax: player.wPrimeMax,
        })
      : Math.max(0, Math.round(liveRealWatts * (proCp / userCp)))
    : rawLiveProWatts;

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

  const physicalSortedInLine = groupRiders
    .filter((r) => !r.hasFinished && r.pacelinePhase !== 'rotating-off')
    .sort((a, b) => b.distance - a.distance);
  const nextPullerId = orderedTurnIds.length >= 2 ? orderedTurnIds[1] : null;
  const activePullerRider =
    groupRiders.find((r) => r.id === activePullerId) ?? physicalSortedInLine[0];
  const nextPullerRider =
    groupRiders.find((r) => r.id === nextPullerId) ?? physicalSortedInLine[1];
  const activePullerName = activePullerRider ? getShortRiderName(activePullerRider.name) : null;
  const nextPullerName = nextPullerRider ? getShortRiderName(nextPullerRider.name) : null;

  const isRotatingOff =
    player.pacelinePhase === 'rotating-off' &&
    (player.rotatingTimer ?? 0) < ROTATE_OFF_EMERGENCY_TIMEOUT_SEC;
  const rotateOffRemainingSec = 0;

  const playerTurnIdx = orderedTurnIds.indexOf(player.id);
  const queuePosition = isRotatingOff
    ? orderedTurnIds.length + 1
    : playerTurnIdx >= 0
    ? playerTurnIdx + 1
    : null;
  const queueTotal = Math.max(groupRiders.length, orderedTurnIds.length);

  const isGroupRide = isGroupRideRider(player);
  const totalTurnSec = pState
    ? Math.max(3, pState.pullDuration)
    : isGroupRide
    ? clampGroupRidePullDuration(groupRidePullDurationSec)
    : groupRiders.length <= SMALL_GROUP_PACELINE_STRIP_MAX_RIDERS
    ? getSmallGroupStandardPullDurationSec(groupRiders.length)
    : 30;
  const remainingTurnSec = pState
    ? Math.max(0, totalTurnSec - pState.phaseTimer)
    : totalTurnSec;

  const isAtGroupFront = isPlayerAtGroupFront(player, groupRiders);
  const isPhysicallySecondWheel = isPlayerPhysicallySecondWheel(player, groupRiders);

  // Player is only pulling when physically in the front row (<= 3.0m of group leader)
  // and not rotating off or neutralized.
  const isPlayerPulling =
    !isRotatingOff &&
    !isNeutralized &&
    isAtGroupFront &&
    (activePullerId === player.id || player.pacelinePhase === 'pulling');
  // Player is Up Next when 2nd in the active turn queue OR physically 2nd wheel
  // behind the group leader (when not already placed elsewhere in a structured queue).
  const isPlayerUpNext =
    !isRotatingOff &&
    !isNeutralized &&
    !isPlayerPulling &&
    groupRiders.length >= 2 &&
    (nextPullerId === player.id || (playerTurnIdx < 0 && isPhysicallySecondWheel));

  const canRotateOffNow = groupRiders.length >= 2 || isRotatingOff;

  const isManualRotateOff = isRotatingOff;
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
  // Universal parity rule:
  // - Neutralized rollout behind Pace Car: always hidden
  // - Every front-row pull (<= 3.0m of group leader): ALWAYS visible (all group sizes, roles, trainer & manual sim)
  // - 2nd wheel (Up Next): visible across all group sizes & roles (unless opted out via Breakaway Sit-In)
  // - Rotating off: always visible for drop-back countdown
  // - Domestique structured DS orders (Lead-Out & 3rd+ wheel Pace Queue): preserved when on Smart Trainer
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
    // Player explicitly chose Sit In for this 2-6 rider breakaway:
    // suppress Up Next prompts while drafting, but show meter if rotating off or actively pulling on the front
    if (isManualRotateOff) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    } else if (isPlayerPulling) {
      mode = 'pull';
      turnState = 'pulling';
    }
  } else if (isDomestiqueInTeamRace) {
    if (isManualRotateOff || isRotatingOff) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    } else if (
      isLeadOutDsOrder &&
      domestiqueDsOrder?.showWattMeter &&
      (player.isTrainerControlled || isPlayerPulling)
    ) {
      mode = 'ds-order';
      turnState = 'ds-order';
    } else if (isPlayerPulling) {
      mode = 'pull';
      turnState = 'pulling';
    } else if (isPlayerUpNext) {
      mode = 'up-next';
      turnState = 'up-next';
    } else if (player.isTrainerControlled && domestiqueDsOrder?.showWattMeter) {
      // Structured 3rd+ wheel Pace Queue / watt-based DS directives on Smart Trainer
      mode = 'ds-order';
      turnState = 'ds-order';
    } else if (player.isTrainerControlled && !domestiqueDsOrder && teamOrder === 'work') {
      mode = 'ds-order';
      turnState = 'ds-order';
    }
  } else {
    // Team Leader or Solo Racer — universal across all group sizes (small breakaways and large pelotons)
    if (isManualRotateOff || isRotatingOff) {
      mode = 'rotating-off';
      turnState = 'rotating-off';
    } else if (isPlayerPulling) {
      mode = 'pull';
      turnState = 'pulling';
    } else if (isPlayerUpNext) {
      mode = 'up-next';
      turnState = 'up-next';
    }
  }

  const visible =
    mode === 'pull' ||
    mode === 'up-next' ||
    mode === 'rotating-off' ||
    mode === 'ds-order';

  // Build ordered paceline turn & slacker queue strip for 2-8 rider groups (or active front trains)
  const isSmallOrMediumGroup =
    !isNeutralized &&
    groupRiders.length >= 2 &&
    groupRiders.length <= SMALL_GROUP_PACELINE_STRIP_MAX_RIDERS;
  const allSitInGroup =
    !isGroupRide && groupRiders.every((gr) => isRiderSitInSlacker(gr, false));
  const standardGroupTurnSec = isGroupRide
    ? clampGroupRidePullDuration(groupRidePullDurationSec)
    : allSitInGroup
    ? 30
    : getSmallGroupStandardPullDurationSec(groupRiders.length);

  const orderedStripRiders: RiderState[] = [];
  const seenStripIds = new Set<string>();
  for (const id of orderedTurnIds) {
    const r = groupRiders.find((gr) => gr.id === id);
    if (r && !seenStripIds.has(r.id)) {
      orderedStripRiders.push(r);
      seenStripIds.add(r.id);
    }
  }
  for (const r of physicalSortedInLine) {
    if (!seenStripIds.has(r.id)) {
      orderedStripRiders.push(r);
      seenStripIds.add(r.id);
    }
  }
  const droppingGroupRiders = groupRiders
    .filter((r) => r.pacelinePhase === 'rotating-off' && !seenStripIds.has(r.id))
    .sort((a, b) => b.distance - a.distance);
  for (const r of droppingGroupRiders) {
    orderedStripRiders.push(r);
    seenStripIds.add(r.id);
  }

  let workingRidersCount = 0;
  let slackingRidersCount = 0;
  for (const r of groupRiders) {
    if (isRiderSitInSlacker(r, isGroupRide) && !allSitInGroup) {
      slackingRidersCount++;
    } else {
      workingRidersCount++;
    }
  }

  const pacelineQueueStrip: PacelineQueueMemberSummary[] = orderedStripRiders
    .slice(0, SMALL_GROUP_PACELINE_STRIP_MAX_RIDERS)
    .map((r, idx) => {
      const riderSlacking = isRiderSitInSlacker(r, isGroupRide) && !allSitInGroup;
      let roleTag: PacelineQueueMemberRoleTag = 'working';
      if (r.pacelinePhase === 'rotating-off') {
        roleTag = 'rotating-off';
      } else if (idx === 0 || r.id === activePullerId) {
        roleTag = riderSlacking ? 'token-pull' : 'pulling';
      } else if (idx === 1 || r.id === nextPullerId) {
        roleTag = 'up-next';
      } else if (riderSlacking) {
        roleTag = 'slacking';
      } else {
        roleTag = 'working';
      }
      return {
        riderId: r.id,
        shortName: getShortRiderName(r.name),
        bib: r.bib ?? idx + 1,
        isPlayer: Boolean(r.isPlayer),
        isUserTeam: Boolean(r.isUserTeam),
        queueOrder: idx + 1,
        roleTag,
        pullDurationSec: riderSlacking
          ? SLACKER_TOKEN_PULL_DURATION_SEC
          : Math.round(standardGroupTurnSec),
      };
    });

  const pacelineStripVisible =
    !isNeutralized &&
    pacelineQueueStrip.length >= 2 &&
    (isSmallOrMediumGroup || visible);

  // Resolve rotate-off target wheel, remaining meters, live stage, and pure distance progress
  const rotateOffSlotInfo = findRotateOffSlotTargetRider(player, groupRiders, isGroupRide);
  const liveRotateOffTarget =
    (player.rotateOffTargetRiderId
      ? groupRiders.find((r) => r.id === player.rotateOffTargetRiderId && !r.hasFinished)
      : null) ?? rotateOffSlotInfo.targetRider;
  const rotateOffTargetName = liveRotateOffTarget
    ? getShortRiderName(liveRotateOffTarget.name)
    : null;
  const rotateOffSlottingAheadOfSlackers =
    rotateOffSlotInfo.isBehindWorkingRotation && !rotateOffSlotInfo.isSitIn;
  const rotateOffRemainingMeters =
    isRotatingOff && liveRotateOffTarget
      ? Math.max(0, player.distance - (liveRotateOffTarget.distance - BIKE_LENGTH))
      : 0;
  const rotateOffStage: PlayerTargetWattageMeterState['rotateOffStage'] = isRotatingOff
    ? player.rotateOffStage ?? (rotateOffRemainingMeters > 1.2 ? 'braking' : 'matching')
    : null;
  let rotateOffProgressPct = 0;
  if (isRotatingOff) {
    if (liveRotateOffTarget) {
      const initGap = Math.max(
        BIKE_LENGTH,
        player.rotateOffInitialGapMeters || rotateOffRemainingMeters + BIKE_LENGTH
      );
      rotateOffProgressPct = Math.max(
        0,
        Math.min(100, Math.round((1 - Math.min(1, rotateOffRemainingMeters / initGap)) * 100))
      );
    } else {
      rotateOffProgressPct = 100;
    }
  }

  const isClimbRotatingOff =
    mode === 'rotating-off' &&
    (player.currentGradient || 0) >= ROTATE_OFF_CLIMB_GRADIENT_THRESHOLD;

  // Target wattage calculation
  let targetProWatts = 0;
  let pctCp = 0;
  let zoneLabel = '';

  if (mode === 'rotating-off') {
    if (isClimbRotatingOff) {
      const grpRefSpeed =
        groupRiders.length > 0
          ? groupRiders.reduce((s, r) => s + r.speed, 0) / groupRiders.length
          : player.speed;
      const climbPlan = computeRotateOffSpeedPlan(player, liveRotateOffTarget, grpRefSpeed);
      targetProWatts = Math.max(
        Math.round(proCp * 0.55),
        Math.min(Math.round(proCp * 1.05), climbPlan.targetWatts || Math.round(proCp * 0.8))
      );
      pctCp = Math.round((targetProWatts / proCp) * 100);
      zoneLabel = 'Climb Ease (Keep Pace)';
    } else {
      // Flat/descent drop-back: easy coast / soft-pedal (< 55% CP) so the line rolls past cleanly
      targetProWatts = Math.round(proCp * 0.45);
      pctCp = 45;
      zoneLabel = 'Z1 Soft-Pedal / Coast';
    }
  } else if (mode === 'ds-order' && domestiqueDsOrder) {
    targetProWatts =
      typeof smoothedTargetProWatts === 'number' &&
      Number.isFinite(smoothedTargetProWatts) &&
      smoothedTargetProWatts > 0
        ? Math.max(40, Math.round(smoothedTargetProWatts))
        : domestiqueDsOrder.targetWatts;
    pctCp = Math.round((targetProWatts / proCp) * 100);
    zoneLabel =
      domestiqueDsOrder.id === 'pace-queue'
        ? `PACE QUEUE · ${domestiqueDsOrder.zoneLabel}`
        : `${domestiqueDsOrder.zoneLabel} · ${pctCp}% CP`;
  } else {
    const resolved = resolvePlayerPacelineTargetProWatts({
      player,
      allRiders,
      groups,
      teamOrder,
      domestiqueDsOrder,
    });
    targetProWatts =
      typeof smoothedTargetProWatts === 'number' &&
      Number.isFinite(smoothedTargetProWatts) &&
      smoothedTargetProWatts > 0
        ? Math.max(40, Math.round(smoothedTargetProWatts))
        : resolved.targetProWatts;
    pctCp = Math.round((targetProWatts / proCp) * 100);
    zoneLabel = resolved.zoneLabel;
  }

  const halfBandPro = Math.max(
    15,
    Math.round(proCp * PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT)
  );
  const minProWatts =
    mode === 'rotating-off' && !isClimbRotatingOff
      ? 0
      : Math.max(40, targetProWatts - halfBandPro);
  const maxProWatts =
    mode === 'rotating-off' && !isClimbRotatingOff
      ? Math.round(proCp * 0.62)
      : targetProWatts + halfBandPro;

  const targetRealWatts = proWattsToRealWatts(targetProWatts, proCp, userPowerProfile);
  const halfBandReal = Math.max(
    12,
    Math.round(userCp * PLAYER_PULL_SWEET_SPOT_HALF_BAND_PCT)
  );
  const minRealWatts =
    mode === 'rotating-off' && !isClimbRotatingOff
      ? 0
      : Math.max(30, targetRealWatts - halfBandReal);
  const maxRealWatts =
    mode === 'rotating-off' && !isClimbRotatingOff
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
    const stageLabel =
      rotateOffStage === 'swing-out'
        ? isClimbRotatingOff
          ? 'STEPPING ASIDE'
          : 'SWINGING WIDE'
        : rotateOffStage === 'braking'
        ? isClimbRotatingOff
          ? 'EASING SLIGHTLY'
          : 'FEATHERING BRAKES'
        : rotateOffStage === 'tucking'
        ? 'TUCKING IN'
        : 'MATCHING PACE';
    headlineText =
      rotateOffRemainingMeters > 0.2
        ? `↩️ ROTATING OFF · ${rotateOffRemainingMeters.toFixed(1)}m`
        : '↩️ ROTATING OFF · SLOTTING IN';
    const slotTargetDesc = rotateOffTargetName
      ? `Auto-slotting behind ${rotateOffTargetName}${
          rotateOffSlottingAheadOfSlackers ? ' (ahead of slackers)' : ''
        }`
      : `Letting ${activePullerName || 'the paceline'} roll through`;
    subheadlineText = `${slotTargetDesc} · ${stageLabel} · [O] Merge Now`;
    actionPromptText =
      rotateOffStage === 'tucking'
        ? 'TUCKING IN ✓'
        : `${stageLabel} · ${rotateOffProgressPct}%`;
  } else if (mode === 'pull') {
    const secsLeft = Math.ceil(remainingTurnSec);
    headlineText = `🚴 YOUR TURN TO PULL · ${secsLeft}s LEFT`;
    subheadlineText = nextPullerName
      ? `Next in line: ${nextPullerName} · Auto-rotates at 0s or press [O] to pull off now`
      : `Setting front pace · Press [O] anytime to rotate off`;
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
    headlineText =
      domestiqueDsOrder.id === 'pace-queue' && queuePosition !== null && queueTotal > 1
        ? `📻 DS PACE QUEUE · #${queuePosition}/${queueTotal}`
        : `📻 DS TARGET ZONE · ${domestiqueDsOrder.roleBadge}`;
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
    pacelineStripVisible,
    pacelineQueueStrip,
    workingRidersCount,
    slackingRidersCount,
    rotateOffTargetName,
    rotateOffSlottingAheadOfSlackers,
    rotateOffProgressPct,
    rotateOffRemainingMeters,
    rotateOffStage,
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

export interface TargetMeterSmootherState {
  liveSamples: PowerSample[];
  latestLiveReal5s: number | null;
  smoothedTargetProWatts: number | null;
  lastMode: PlayerTargetWattageMeterState['mode'] | null;
  wasVisible: boolean;
}

export function createTargetMeterSmootherState(): TargetMeterSmootherState {
  return {
    liveSamples: [],
    latestLiveReal5s: null,
    smoothedTargetProWatts: null,
    lastMode: null,
    wasVisible: false,
  };
}

export function resetTargetMeterSmootherState(state: TargetMeterSmootherState): void {
  state.liveSamples = [];
  state.latestLiveReal5s = null;
  state.smoothedTargetProWatts = null;
  state.lastMode = null;
  state.wasVisible = false;
}

/**
 * Pure exponential glide helper for continuous 60fps HUD animation and target damping.
 * Approaches `target` monotonically without overshoot and snaps cleanly within `snapEpsilon`.
 */
export function stepExponentialGlide(
  current: number,
  target: number,
  dtSeconds: number,
  tauSeconds: number,
  snapEpsilon = 0.05
): number {
  if (!Number.isFinite(current)) return Number.isFinite(target) ? target : 0;
  if (!Number.isFinite(target)) return current;
  const diff = target - current;
  if (Math.abs(diff) <= snapEpsilon) return target;
  if (dtSeconds <= 0) return current;
  const safeTau = Math.max(0.01, tauSeconds);
  const clampedDt = Math.min(0.5, dtSeconds);
  const alpha = 1 - Math.exp(-clampedDt / safeTau);
  const next = current + diff * alpha;
  return Math.abs(target - next) <= snapEpsilon ? target : next;
}

/**
 * Records a raw live real-wattage sample into the dedicated Target Meter 5-second rolling
 * buffer (leaving bike physics and the main telemetry bar untouched) and returns the 5s average.
 */
export function recordTargetMeterLivePower(
  state: TargetMeterSmootherState,
  rawLiveRealWatts: number,
  timestampMs: number
): number {
  const safeWatts = Number.isFinite(rawLiveRealWatts) ? Math.max(0, rawLiveRealWatts) : 0;
  state.liveSamples.push({ timestampMs, watts: safeWatts });

  // Retain 6.5s of samples so a full 5.0s trailing average is always populated
  const cutoffMs = timestampMs - 6500;
  if (state.liveSamples.length > 420 || (state.liveSamples.length > 16 && state.liveSamples[0].timestampMs < cutoffMs)) {
    let firstKeepIdx = 0;
    while (
      firstKeepIdx < state.liveSamples.length - 1 &&
      state.liveSamples[firstKeepIdx].timestampMs < cutoffMs
    ) {
      firstKeepIdx++;
    }
    if (firstKeepIdx > 0) {
      state.liveSamples.splice(0, firstKeepIdx);
    }
  }

  const avg5s = computeSmoothedPower(
    state.liveSamples,
    timestampMs,
    TARGET_METER_LIVE_SMOOTH_WINDOW_SEC
  );
  state.latestLiveReal5s = avg5s;
  return avg5s;
}

/**
 * Updates the smoothed target wattage for the Target Meter:
 * - Snaps immediately when hidden, first revealed, or switching modes (e.g. up-next -> pull -> rotating-off).
 * - Smoothly glides via exponential damping (~1.8s tau) during terrain/pace/DS target shifts in the same mode.
 */
export function stepTargetMeterTargetProWatts(
  state: TargetMeterSmootherState,
  rawTargetProWatts: number,
  mode: PlayerTargetWattageMeterState['mode'],
  visible: boolean,
  dtSeconds: number
): number | undefined {
  if (!visible || mode === 'following' || mode === 'rotating-off' || rawTargetProWatts <= 0) {
    state.smoothedTargetProWatts = visible && rawTargetProWatts > 0 ? rawTargetProWatts : null;
    state.lastMode = mode;
    state.wasVisible = visible;
    return undefined;
  }

  const shouldSnap =
    !state.wasVisible ||
    state.smoothedTargetProWatts === null ||
    state.lastMode !== mode;

  const nextTarget = shouldSnap
    ? rawTargetProWatts
    : stepExponentialGlide(
        state.smoothedTargetProWatts!,
        rawTargetProWatts,
        dtSeconds,
        TARGET_METER_TARGET_TAU_SEC,
        0.25
      );

  state.smoothedTargetProWatts = nextTarget;
  state.lastMode = mode;
  state.wasVisible = visible;
  return nextTarget;
}

/**
 * Evaluates the Target Wattage Meter with dedicated 5-second live power averaging and
 * damped target transitions while keeping the underlying evaluation function pure.
 */
export function evaluateSmoothedPlayerPullAndMeterState(params: {
  smoother: TargetMeterSmootherState;
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  teamOrder?: TeamOrder;
  userPowerProfile?: UserPowerProfile | null;
  fallbackRealWatts?: number;
  rawLiveRealWattsForBuffer?: number;
  domestiqueDsOrder?: DomestiqueDsOrder | null;
  groupRidePullDurationSec?: number;
  isNeutralized?: boolean;
  dtSeconds: number;
  timestampMs: number;
}): PlayerTargetWattageMeterState {
  const {
    smoother,
    rawLiveRealWattsForBuffer,
    dtSeconds,
    timestampMs,
    ...evalParams
  } = params;

  const rawMeter = evaluatePlayerPullAndMeterState(evalParams);
  if (!params.player || params.player.hasFinished) {
    resetTargetMeterSmootherState(smoother);
    return rawMeter;
  }

  const instantRealForBuffer =
    typeof rawLiveRealWattsForBuffer === 'number' && Number.isFinite(rawLiveRealWattsForBuffer)
      ? rawLiveRealWattsForBuffer
      : rawMeter.liveRealWatts;

  const smoothedLiveRealWatts = recordTargetMeterLivePower(
    smoother,
    instantRealForBuffer,
    timestampMs
  );
  const smoothedTargetProWatts = stepTargetMeterTargetProWatts(
    smoother,
    rawMeter.targetProWatts,
    rawMeter.mode,
    rawMeter.visible,
    dtSeconds
  );

  if (!rawMeter.visible) {
    return rawMeter;
  }

  return evaluatePlayerPullAndMeterState({
    ...evalParams,
    smoothedLiveRealWatts,
    smoothedTargetProWatts,
  });
}

