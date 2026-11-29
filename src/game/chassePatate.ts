/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PelotonGroup, RiderState } from './types.ts';
import { isGroupRideRider } from './groupRide.ts';
import { mpsToKph } from './physics.ts';

export const CHASSE_PATATE_TRIGGER_SECONDS = 30;
export const CHASSE_PATATE_ARMING_GRACE_SECONDS = 0.6;
export const CHASSE_PATATE_OUTCOME_BANNER_SECONDS = 4.5;
export const CHASSE_PATATE_SPEED_SMOOTH_TAU_SEC = 1.4;
export const CHASSE_PATATE_FULL_SCALE_DELTA_MPS = 2.25; // ~8.1 km/h delta hits track edge
export const CHASSE_PATATE_CENTER_DEADZONE_MPS = 0.14; // ~0.5 km/h center hold deadzone
export const CHASSE_PATATE_MIN_CLOSING_RATE_MPS = 0.14; // ~0.5 km/h minimum closing rate for finite ETA
export const CHASSE_PATATE_MAX_DISPLAY_ETA_SEC = 900; // 15:00 cap

export type ChassePatatePhase = 'idle' | 'arming' | 'active' | 'outcome';
export type ChassePatateDirection = 'bridging' | 'holding' | 'fading';
export type ChassePatateOutcome = 'caught-front' | 'caught-behind' | 'joined-solo';
export type ChassePatateMascotMood =
  | 'pushing'
  | 'steady'
  | 'sweating'
  | 'celebrating'
  | 'caught';

export interface ChassePatateSessionState {
  phase: ChassePatatePhase;
  visible: boolean;
  soloElapsedSec: number;
  graceLostSec: number;
  activeDurationSec: number;
  smoothedPlayerSpeedMps: number | null;
  smoothedFrontSpeedMps: number | null;
  smoothedRearSpeedMps: number | null;
  lastFrontRiderIds: string[];
  lastRearRiderIds: string[];
  frontGroupName: string;
  rearGroupName: string;
  frontGroupSize: number;
  rearGroupSize: number;
  frontGapMeters: number;
  rearGapMeters: number;
  frontGapSeconds: number;
  rearGapSeconds: number;
  equilibriumSpeedMps: number;
  speedDeltaFromEqMps: number;
  /** -1.0 (far left, fading to rear group) .. 0.0 (center equilibrium) .. +1.0 (far right, bridging front) */
  potatoPosition: number;
  direction: ChassePatateDirection;
  catchFrontEtaSec: number | null;
  caughtByRearEtaSec: number | null;
  neededSpeedToCloseFrontKph: number | null;
  statusHeadline: string;
  mascotMood: ChassePatateMascotMood;
  outcome: ChassePatateOutcome | null;
  outcomeRemainingSec: number;
  outcomeHeadline: string;
  outcomeSubtext: string;
  justActivated: boolean;
  justResolved: boolean;
  radioMessage: string | null;
  radioImportance: 'normal' | 'breakaway' | 'attack' | 'warning';
}

export interface StepChassePatateParams {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  isNeutralized: boolean;
  isGroupRide?: boolean;
  simDtSeconds: number;
  realDtSeconds?: number;
}

export function createInitialChassePatateSession(): ChassePatateSessionState {
  return {
    phase: 'idle',
    visible: false,
    soloElapsedSec: 0,
    graceLostSec: 0,
    activeDurationSec: 0,
    smoothedPlayerSpeedMps: null,
    smoothedFrontSpeedMps: null,
    smoothedRearSpeedMps: null,
    lastFrontRiderIds: [],
    lastRearRiderIds: [],
    frontGroupName: 'FRONT',
    rearGroupName: 'REAR',
    frontGroupSize: 0,
    rearGroupSize: 0,
    frontGapMeters: 0,
    rearGapMeters: 0,
    frontGapSeconds: 0,
    rearGapSeconds: 0,
    equilibriumSpeedMps: 0,
    speedDeltaFromEqMps: 0,
    potatoPosition: 0,
    direction: 'holding',
    catchFrontEtaSec: null,
    caughtByRearEtaSec: null,
    neededSpeedToCloseFrontKph: null,
    statusHeadline: "STUCK IN NO-MAN'S-LAND",
    mascotMood: 'steady',
    outcome: null,
    outcomeRemainingSec: 0,
    outcomeHeadline: '',
    outcomeSubtext: '',
    justActivated: false,
    justResolved: false,
    radioMessage: null,
    radioImportance: 'normal',
  };
}

export function formatChassePatateClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatChassePatateEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:01';
  if (seconds > CHASSE_PATATE_MAX_DISPLAY_ETA_SEC) return '>15m';
  return formatChassePatateClock(Math.ceil(seconds));
}

export function formatChassePatateGapSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function smoothSpeed(
  prev: number | null,
  raw: number,
  dtSeconds: number
): number {
  const clampedRaw = Math.max(0.5, Number.isFinite(raw) ? raw : 0.5);
  if (prev === null || !Number.isFinite(prev) || dtSeconds <= 0) {
    return clampedRaw;
  }
  const alpha = 1 - Math.exp(-dtSeconds / CHASSE_PATATE_SPEED_SMOOTH_TAU_SEC);
  return prev + (clampedRaw - prev) * alpha;
}

interface ActiveGroupSummary {
  group: PelotonGroup;
  unfinishedRiders: RiderState[];
  unfinishedIds: string[];
  leadDistance: number;
  tailDistance: number;
  avgSpeed: number;
}

function buildActiveGroupSummaries(
  groups: PelotonGroup[],
  allRiders: RiderState[]
): ActiveGroupSummary[] {
  const riderById = new Map<string, RiderState>();
  for (const r of allRiders) {
    riderById.set(r.id, r);
  }

  const summaries: ActiveGroupSummary[] = [];
  for (const g of groups) {
    const unfinishedRiders: RiderState[] = [];
    for (const id of g.riderIds) {
      const r = riderById.get(id);
      if (r && !r.hasFinished) {
        unfinishedRiders.push(r);
      }
    }
    if (unfinishedRiders.length === 0) continue;

    let leadDistance = -Infinity;
    let tailDistance = Infinity;
    let speedSum = 0;
    for (const r of unfinishedRiders) {
      if (r.distance > leadDistance) leadDistance = r.distance;
      if (r.distance < tailDistance) tailDistance = r.distance;
      speedSum += r.speed;
    }

    summaries.push({
      group: g,
      unfinishedRiders,
      unfinishedIds: unfinishedRiders.map((r) => r.id),
      leadDistance,
      tailDistance,
      avgSpeed: speedSum / unfinishedRiders.length,
    });
  }

  // Front-to-back order (highest leadDistance first)
  summaries.sort((a, b) => b.leadDistance - a.leadDistance);
  return summaries;
}

function resolveOutcomeType(
  prev: ChassePatateSessionState,
  activeGroups: ActiveGroupSummary[],
  myGroupIdx: number,
  playerId: string
): ChassePatateOutcome {
  const myGroup = myGroupIdx >= 0 ? activeGroups[myGroupIdx] : undefined;
  const frontSet = new Set(prev.lastFrontRiderIds);
  const rearSet = new Set(prev.lastRearRiderIds);

  if (myGroup) {
    let frontOverlap = 0;
    let rearOverlap = 0;
    for (const id of myGroup.unfinishedIds) {
      if (id === playerId) continue;
      if (frontSet.has(id)) frontOverlap++;
      if (rearSet.has(id)) rearOverlap++;
    }
    if (frontOverlap > 0 && frontOverlap >= rearOverlap) {
      return 'caught-front';
    }
    if (rearOverlap > 0 && rearOverlap > frontOverlap) {
      return 'caught-behind';
    }
    // Player became part of a group with new riders not previously in front or rear
    if (myGroup.unfinishedIds.length >= 2) {
      if (myGroupIdx === 0) return 'caught-front';
      if (myGroupIdx === activeGroups.length - 1) return 'caught-behind';
      return 'joined-solo';
    }
    // Still solo, but now at front or back of race
    if (myGroupIdx === 0) return 'caught-front';
    if (myGroupIdx === activeGroups.length - 1) return 'caught-behind';
  }

  return prev.frontGapMeters <= prev.rearGapMeters ? 'caught-front' : 'caught-behind';
}

export function stepChassePatateSession(
  prev: ChassePatateSessionState,
  params: StepChassePatateParams
): ChassePatateSessionState {
  const {
    player,
    allRiders,
    groups,
    isNeutralized,
    simDtSeconds,
  } = params;
  const simDt = Math.max(0, simDtSeconds);
  const realDt = Math.max(0, params.realDtSeconds ?? simDt);
  const isGroupRide = params.isGroupRide ?? (player ? isGroupRideRider(player) : false);

  // Immediately clear during Group Rides, Neutralized rollouts, missing player, or post-finish
  if (!player || player.hasFinished || isGroupRide || isNeutralized) {
    if (prev.phase === 'idle' && !prev.justActivated && !prev.justResolved) {
      return prev;
    }
    return createInitialChassePatateSession();
  }

  const activeGroups = buildActiveGroupSummaries(groups, allRiders);
  const myGroupIdx = activeGroups.findIndex((g) => g.unfinishedIds.includes(player.id));
  const myGroup = myGroupIdx >= 0 ? activeGroups[myGroupIdx] : undefined;

  const isSoloBetweenTwoGroups =
    Boolean(myGroup) &&
    myGroup!.unfinishedIds.length === 1 &&
    myGroupIdx > 0 &&
    myGroupIdx < activeGroups.length - 1;

  // Handle brief post-escape outcome banner countdown
  if (prev.phase === 'outcome') {
    const nextRemaining = prev.outcomeRemainingSec - realDt;
    if (nextRemaining > 0) {
      return {
        ...prev,
        outcomeRemainingSec: nextRemaining,
        justActivated: false,
        justResolved: false,
        radioMessage: null,
      };
    }
    // Outcome banner finished — reset cleanly (if already solo between groups again, start arming next tick)
    return createInitialChassePatateSession();
  }

  if (!isSoloBetweenTwoGroups) {
    if (prev.phase === 'active') {
      // Escaped Chasse Patate! Show brief outcome banner + radio note
      const outcome = resolveOutcomeType(prev, activeGroups, myGroupIdx, player.id);
      const survivedClock = formatChassePatateClock(prev.soloElapsedSec);

      let outcomeHeadline = 'BRIDGED! MADE THE JUNCTION';
      let outcomeSubtext = `Closed the gap after ${survivedClock} solo`;
      let mascotMood: ChassePatateMascotMood = 'celebrating';
      let radioMessage = `🥔 CHASSE PATATE COMPLETE! You bridged across to the front group after ${survivedClock} in no-man's-land!`;
      let radioImportance: 'normal' | 'breakaway' | 'attack' | 'warning' = 'attack';

      if (outcome === 'caught-behind') {
        outcomeHeadline = 'CAUGHT! BACK IN THE WHEELS';
        outcomeSubtext = `Swept up after ${survivedClock} in no-man's-land`;
        mascotMood = 'caught';
        radioMessage = `🥔 CHASSE PATATE OVER: The chasing group swept you back up after ${survivedClock} solo. Tuck in and recover!`;
        radioImportance = 'normal';
      } else if (outcome === 'joined-solo') {
        outcomeHeadline = 'REINFORCEMENTS ARRIVED!';
        outcomeSubtext = `No longer alone after ${survivedClock} solo`;
        mascotMood = 'celebrating';
        radioMessage = `🥔 CHASSE PATATE OVER: Company arrived after ${survivedClock} solo — work together!`;
        radioImportance = 'breakaway';
      }

      return {
        ...prev,
        phase: 'outcome',
        visible: true,
        outcome,
        outcomeRemainingSec: CHASSE_PATATE_OUTCOME_BANNER_SECONDS,
        outcomeHeadline,
        outcomeSubtext,
        mascotMood,
        justActivated: false,
        justResolved: true,
        radioMessage,
        radioImportance,
      };
    }

    if (prev.phase === 'arming') {
      const nextGrace = prev.graceLostSec + simDt;
      if (nextGrace <= CHASSE_PATATE_ARMING_GRACE_SECONDS) {
        return {
          ...prev,
          graceLostSec: nextGrace,
          justActivated: false,
          justResolved: false,
          radioMessage: null,
        };
      }
      return createInitialChassePatateSession();
    }

    if (prev.justActivated || prev.justResolved || prev.radioMessage !== null) {
      return {
        ...prev,
        justActivated: false,
        justResolved: false,
        radioMessage: null,
      };
    }
    return prev;
  }

  // Player IS solo between two unfinished groups!
  const frontGroup = activeGroups[myGroupIdx - 1];
  const rearGroup = activeGroups[myGroupIdx + 1];

  const smoothedPlayerSpeedMps = smoothSpeed(prev.smoothedPlayerSpeedMps, player.speed, simDt);
  const smoothedFrontSpeedMps = smoothSpeed(prev.smoothedFrontSpeedMps, frontGroup.avgSpeed, simDt);
  const smoothedRearSpeedMps = smoothSpeed(prev.smoothedRearSpeedMps, rearGroup.avgSpeed, simDt);

  const frontGapMeters = Math.max(0, frontGroup.tailDistance - player.distance);
  const rearGapMeters = Math.max(0, player.distance - rearGroup.leadDistance);
  const frontGapSeconds = frontGapMeters / Math.max(3, smoothedFrontSpeedMps);
  const rearGapSeconds = rearGapMeters / Math.max(3, smoothedRearSpeedMps);

  // Midpoint average of front and rear group speeds
  const equilibriumSpeedMps = (smoothedFrontSpeedMps + smoothedRearSpeedMps) * 0.5;
  const speedDeltaFromEqMps = smoothedPlayerSpeedMps - equilibriumSpeedMps;
  const potatoPosition = Math.max(
    -1,
    Math.min(1, speedDeltaFromEqMps / CHASSE_PATATE_FULL_SCALE_DELTA_MPS)
  );

  const closingRateFront = smoothedPlayerSpeedMps - smoothedFrontSpeedMps;
  const closingRateRear = smoothedRearSpeedMps - smoothedPlayerSpeedMps;

  let direction: ChassePatateDirection = 'holding';
  let catchFrontEtaSec: number | null = null;
  let caughtByRearEtaSec: number | null = null;
  let neededSpeedToCloseFrontKph: number | null = null;
  let statusHeadline = "STUCK IN NO-MAN'S-LAND";
  let mascotMood: ChassePatateMascotMood = 'steady';

  if (speedDeltaFromEqMps > CHASSE_PATATE_CENTER_DEADZONE_MPS) {
    direction = 'bridging';
    mascotMood = 'pushing';
    if (closingRateFront >= CHASSE_PATATE_MIN_CLOSING_RATE_MPS) {
      catchFrontEtaSec = Math.max(1, frontGapMeters / closingRateFront);
      statusHeadline =
        frontGapMeters < 8
          ? 'ALMOST ON THE WHEEL!'
          : `CATCH FRONT IN ${formatChassePatateEta(catchFrontEtaSec)}`;
    } else {
      const neededMps =
        smoothedFrontSpeedMps - smoothedPlayerSpeedMps + CHASSE_PATATE_MIN_CLOSING_RATE_MPS;
      const neededKph = Math.max(0.5, mpsToKph(neededMps));
      neededSpeedToCloseFrontKph = Number(neededKph.toFixed(1));
      statusHeadline = `NEED +${neededSpeedToCloseFrontKph.toFixed(1)} KM/H TO CLOSE`;
    }
  } else if (speedDeltaFromEqMps < -CHASSE_PATATE_CENTER_DEADZONE_MPS) {
    direction = 'fading';
    mascotMood = 'sweating';
    if (closingRateRear >= CHASSE_PATATE_MIN_CLOSING_RATE_MPS) {
      caughtByRearEtaSec = Math.max(1, rearGapMeters / closingRateRear);
      statusHeadline =
        rearGapMeters < 8
          ? 'CHASERS ON YOUR WHEEL!'
          : `CAUGHT IN ${formatChassePatateEta(caughtByRearEtaSec)}`;
    } else {
      statusHeadline = 'HOLDING CHASERS · FRONT PULLING AWAY';
    }
  } else {
    direction = 'holding';
    mascotMood = 'steady';
    if (closingRateFront >= 0.45) {
      catchFrontEtaSec = Math.max(1, frontGapMeters / closingRateFront);
      statusHeadline = `CLOSING FRONT IN ${formatChassePatateEta(catchFrontEtaSec)}`;
    } else if (closingRateRear >= 0.45) {
      caughtByRearEtaSec = Math.max(1, rearGapMeters / closingRateRear);
      statusHeadline = `REAR CLOSING IN ${formatChassePatateEta(caughtByRearEtaSec)}`;
    } else {
      statusHeadline = "STUCK IN NO-MAN'S-LAND";
    }
  }

  const nextSoloElapsedSec = prev.soloElapsedSec + simDt;
  const wasActive = prev.phase === 'active';
  const isNowActive = wasActive || nextSoloElapsedSec >= CHASSE_PATATE_TRIGGER_SECONDS;
  const justActivated = !wasActive && isNowActive;
  const nextActiveDurationSec = isNowActive ? prev.activeDurationSec + simDt : 0;

  return {
    phase: isNowActive ? 'active' : 'arming',
    visible: isNowActive,
    soloElapsedSec: nextSoloElapsedSec,
    graceLostSec: 0,
    activeDurationSec: nextActiveDurationSec,
    smoothedPlayerSpeedMps,
    smoothedFrontSpeedMps,
    smoothedRearSpeedMps,
    lastFrontRiderIds: frontGroup.unfinishedIds,
    lastRearRiderIds: rearGroup.unfinishedIds,
    frontGroupName: frontGroup.group.name,
    rearGroupName: rearGroup.group.name,
    frontGroupSize: frontGroup.unfinishedIds.length,
    rearGroupSize: rearGroup.unfinishedIds.length,
    frontGapMeters,
    rearGapMeters,
    frontGapSeconds,
    rearGapSeconds,
    equilibriumSpeedMps,
    speedDeltaFromEqMps,
    potatoPosition,
    direction,
    catchFrontEtaSec,
    caughtByRearEtaSec,
    neededSpeedToCloseFrontKph,
    statusHeadline,
    mascotMood,
    outcome: null,
    outcomeRemainingSec: 0,
    outcomeHeadline: '',
    outcomeSubtext: '',
    justActivated,
    justResolved: false,
    radioMessage: justActivated
      ? `🥔 CHASSE PATATE! 30s solo in no-man's-land (-${formatChassePatateGapSeconds(frontGapSeconds)} front / +${formatChassePatateGapSeconds(rearGapSeconds)} rear). Dig in to bridge or sit up!`
      : null,
    radioImportance: justActivated ? 'warning' : 'normal',
  };
}
