/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PelotonGroup, RiderState } from './types.ts';
import { isGroupRideRider } from './groupRide.ts';

export const BAROUDEUR_TRIGGER_SECONDS = 15;
export const BAROUDEUR_MAX_GROUP_SIZE = 3;
export const BAROUDEUR_ARMING_GRACE_SECONDS = 0.6;
export const BAROUDEUR_OUTCOME_BANNER_SECONDS = 4.5;
export const BAROUDEUR_GAP_TREND_WINDOW_SEC = 10;
export const BAROUDEUR_GAP_SAMPLE_INTERVAL_SEC = 0.25;
export const BAROUDEUR_MIN_TREND_SPAN_SEC = 1.0;
export const BAROUDEUR_RATE_SMOOTH_TAU_SEC = 1.8;
export const BAROUDEUR_FULL_SCALE_RATE_SEC_PER_MIN = 20; // ±20s/min pegs the indicator to track edges
export const BAROUDEUR_HOLD_DEADZONE_SEC_PER_MIN = 1.5; // ±1.5s/min reads cleanly as HOLDING GAP
export const BAROUDEUR_MAX_RAW_RATE_SEC_PER_MIN = 60; // clamp sudden group-merge discontinuities
export const BAROUDEUR_MAX_DISPLAY_ETA_SEC = 900; // 15:00 cap

export type BaroudeurPhase = 'idle' | 'arming' | 'active' | 'outcome';
export type BaroudeurDirection = 'growing' | 'holding' | 'shrinking';
export type BaroudeurOutcome = 'won' | 'caught' | 'joined';

export interface BaroudeurGapSample {
  timeSec: number;
  gapSec: number;
}

export interface BaroudeurSessionState {
  phase: BaroudeurPhase;
  visible: boolean;
  breakawayElapsedSec: number;
  graceLostSec: number;
  activeDurationSec: number;
  gapSamples: BaroudeurGapSample[];
  smoothedGapRateSecPerMin: number;
  lastChaserRiderIds: string[];
  breakGroupSize: number;
  chaserGroupName: string;
  chaserGroupSize: number;
  gapMeters: number;
  gapSeconds: number;
  /** Positive when the time gap is growing (s/min), negative when shrinking (s/min). */
  gapRateSecPerMin: number;
  /** -1.0 (far left, shrinking fast) .. 0.0 (center equilibrium) .. +1.0 (far right, growing fast) */
  indicatorPosition: number;
  direction: BaroudeurDirection;
  caughtEtaSec: number | null;
  statusHeadline: string;
  outcome: BaroudeurOutcome | null;
  outcomeRemainingSec: number;
  outcomeHeadline: string;
  outcomeSubtext: string;
  justActivated: boolean;
  justResolved: boolean;
  radioMessage: string | null;
  radioImportance: 'normal' | 'breakaway' | 'attack' | 'warning';
}

export interface StepBaroudeurParams {
  player: RiderState | undefined;
  allRiders: RiderState[];
  groups: PelotonGroup[];
  isNeutralized: boolean;
  isGroupRide?: boolean;
  simDtSeconds: number;
  realDtSeconds?: number;
}

export function createInitialBaroudeurSession(): BaroudeurSessionState {
  return {
    phase: 'idle',
    visible: false,
    breakawayElapsedSec: 0,
    graceLostSec: 0,
    activeDurationSec: 0,
    gapSamples: [],
    smoothedGapRateSecPerMin: 0,
    lastChaserRiderIds: [],
    breakGroupSize: 0,
    chaserGroupName: 'CHASE',
    chaserGroupSize: 0,
    gapMeters: 0,
    gapSeconds: 0,
    gapRateSecPerMin: 0,
    indicatorPosition: 0,
    direction: 'holding',
    caughtEtaSec: null,
    statusHeadline: 'HOLDING THE GAP',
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

export function formatBaroudeurClock(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatBaroudeurEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:01';
  if (seconds > BAROUDEUR_MAX_DISPLAY_ETA_SEC) return '>15m';
  return formatBaroudeurClock(Math.ceil(seconds));
}

export function formatBaroudeurGapSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatBaroudeurGapRate(rateSecPerMin: number): string {
  if (!Number.isFinite(rateSecPerMin)) return '0s/min';
  const rounded = Math.round(rateSecPerMin);
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const sign = normalized > 0 ? '+' : '';
  return `${sign}${normalized}s/min`;
}

interface ActiveGroupSummary {
  group: PelotonGroup;
  unfinishedRiders: RiderState[];
  unfinishedIds: string[];
  leadRider: RiderState;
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

    let leadRider = unfinishedRiders[0];
    let leadDistance = -Infinity;
    let tailDistance = Infinity;
    let speedSum = 0;
    for (const r of unfinishedRiders) {
      if (r.distance > leadDistance) {
        leadDistance = r.distance;
        leadRider = r;
      }
      if (r.distance < tailDistance) tailDistance = r.distance;
      speedSum += r.speed;
    }

    summaries.push({
      group: g,
      unfinishedRiders,
      unfinishedIds: unfinishedRiders.map((r) => r.id),
      leadRider,
      leadDistance,
      tailDistance,
      avgSpeed: speedSum / unfinishedRiders.length,
    });
  }

  summaries.sort((a, b) => b.leadDistance - a.leadDistance);
  return summaries;
}

/**
 * Extracts the most accurate live time gap between the breakaway (activeGroups[0])
 * and immediate chasing group (activeGroups[1]), prioritizing Virtual Timing Mat gaps
 * so terrain changes (climbs/descents) do not create false speed-delta swings.
 */
function extractAccurateChaserGapSeconds(
  breakGroup: ActiveGroupSummary,
  chaserGroup: ActiveGroupSummary,
  gapMeters: number
): number {
  const breakLeaderGap = breakGroup.group.gapToLeaderSeconds;
  const chaserLeaderGap = chaserGroup.group.gapToLeaderSeconds;
  if (
    typeof breakLeaderGap === 'number' &&
    typeof chaserLeaderGap === 'number' &&
    Number.isFinite(breakLeaderGap) &&
    Number.isFinite(chaserLeaderGap) &&
    chaserLeaderGap > breakLeaderGap
  ) {
    return chaserLeaderGap - breakLeaderGap;
  }

  const nextAheadGap = chaserGroup.group.gapToNextAheadSeconds;
  if (Number.isFinite(nextAheadGap) && nextAheadGap > 0) {
    return nextAheadGap;
  }

  const chaserLiveGap = chaserGroup.leadRider.liveTimeGapSec;
  const breakLiveGap = breakGroup.leadRider.liveTimeGapSec ?? 0;
  if (
    typeof chaserLiveGap === 'number' &&
    Number.isFinite(chaserLiveGap) &&
    Number.isFinite(breakLiveGap) &&
    chaserLiveGap > breakLiveGap
  ) {
    return chaserLiveGap - breakLiveGap;
  }

  return gapMeters / Math.max(3, chaserGroup.avgSpeed);
}

function updateGapSamples(
  prevSamples: BaroudeurGapSample[],
  nowSec: number,
  gapSec: number
): BaroudeurGapSample[] {
  const nextSamples = prevSamples.slice();
  const last = nextSamples[nextSamples.length - 1];
  if (!last || nowSec - last.timeSec >= BAROUDEUR_GAP_SAMPLE_INTERVAL_SEC) {
    nextSamples.push({ timeSec: nowSec, gapSec });
  } else if (nowSec <= last.timeSec) {
    nextSamples[nextSamples.length - 1] = { timeSec: nowSec, gapSec };
  }

  const windowStart = nowSec - BAROUDEUR_GAP_TREND_WINDOW_SEC;
  // Keep one anchor sample at or just before windowStart for smooth linear interpolation
  while (nextSamples.length >= 2 && nextSamples[1].timeSec <= windowStart) {
    nextSamples.shift();
  }
  return nextSamples;
}

function computeRollingGapRateSecPerMin(
  samples: BaroudeurGapSample[],
  nowSec: number,
  currentGapSec: number
): number {
  if (samples.length === 0) return 0;

  const windowStart = nowSec - BAROUDEUR_GAP_TREND_WINDOW_SEC;
  let refTimeSec = samples[0].timeSec;
  let refGapSec = samples[0].gapSec;

  if (samples[0].timeSec <= windowStart) {
    if (samples.length >= 2 && samples[1].timeSec > windowStart) {
      const s0 = samples[0];
      const s1 = samples[1];
      const span = Math.max(1e-6, s1.timeSec - s0.timeSec);
      const t = Math.max(0, Math.min(1, (windowStart - s0.timeSec) / span));
      refTimeSec = windowStart;
      refGapSec = s0.gapSec + (s1.gapSec - s0.gapSec) * t;
    } else {
      const s0 = samples[0];
      const span = Math.max(1e-6, nowSec - s0.timeSec);
      const t = Math.max(0, Math.min(1, (windowStart - s0.timeSec) / span));
      refTimeSec = windowStart;
      refGapSec = s0.gapSec + (currentGapSec - s0.gapSec) * t;
    }
  }

  const elapsedSpanSec = nowSec - refTimeSec;
  if (elapsedSpanSec < BAROUDEUR_MIN_TREND_SPAN_SEC) {
    return 0;
  }

  const rawRate = ((currentGapSec - refGapSec) / elapsedSpanSec) * 60;
  return Math.max(
    -BAROUDEUR_MAX_RAW_RATE_SEC_PER_MIN,
    Math.min(BAROUDEUR_MAX_RAW_RATE_SEC_PER_MIN, rawRate)
  );
}

function resolveBaroudeurEndOutcome(
  prev: BaroudeurSessionState,
  activeGroups: ActiveGroupSummary[],
  myGroupIdx: number
): BaroudeurOutcome {
  // Dropped behind Group 1 -> caught
  if (myGroupIdx !== 0 || !activeGroups[0]) {
    return 'caught';
  }

  const myGroup = activeGroups[0];
  // If everyone merged back into a single peloton (no chasing group behind anymore) -> caught
  if (activeGroups.length < 2) {
    return 'caught';
  }

  // Still leading Group 1 with a chasing group behind, but group grew to 4+ riders:
  // Check whether the bulk of the previous chasing pack swept us up vs. a small bridging reinforcement.
  const prevChaserSet = new Set(prev.lastChaserRiderIds);
  let chaserOverlap = 0;
  for (const id of myGroup.unfinishedIds) {
    if (prevChaserSet.has(id)) chaserOverlap++;
  }
  const prevChaserCount = Math.max(1, prev.lastChaserRiderIds.length);
  const sweptUpByLargePack =
    prevChaserCount >= 6 && chaserOverlap >= Math.ceil(prevChaserCount * 0.5);
  if (sweptUpByLargePack) {
    return 'caught';
  }

  return 'joined';
}

export function stepBaroudeurSession(
  prev: BaroudeurSessionState,
  params: StepBaroudeurParams
): BaroudeurSessionState {
  const { player, allRiders, groups, isNeutralized, simDtSeconds } = params;
  const simDt = Math.max(0, simDtSeconds);
  const realDt = Math.max(0, params.realDtSeconds ?? simDt);
  const isGroupRide = params.isGroupRide ?? (player ? isGroupRideRider(player) : false);

  // Immediately clear during Group Rides, Neutralized rollouts, or missing player
  if (!player || isGroupRide || isNeutralized) {
    if (prev.phase === 'idle' && !prev.justActivated && !prev.justResolved) {
      return prev;
    }
    return createInitialBaroudeurSession();
  }

  // Keep active outcome banner ticking smoothly (including post-finish victory banner!)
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
    return createInitialBaroudeurSession();
  }

  // Player crossed the finish line!
  if (player.hasFinished) {
    if (prev.phase === 'active') {
      const survivedClock = formatBaroudeurClock(prev.breakawayElapsedSec);
      const isSolo = prev.breakGroupSize <= 1;
      const outcomeHeadline = isSolo
        ? 'SOLO BAROUDEUR VICTORY!'
        : 'BREAKAWAY HELD TO THE LINE!';
      const outcomeSubtext = `Stayed away for ${survivedClock} off the front`;
      const radioMessage = isSolo
        ? `⚔️ BAROUDEUR VICTORY! You soloed off the front for ${survivedClock} and held off the chasers all the way to the line!`
        : `⚔️ BAROUDEUR VICTORY! Your ${prev.breakGroupSize}-rider breakaway stayed away for ${survivedClock} all the way to the finish!`;

      return {
        ...prev,
        phase: 'outcome',
        visible: true,
        outcome: 'won',
        outcomeRemainingSec: BAROUDEUR_OUTCOME_BANNER_SECONDS,
        outcomeHeadline,
        outcomeSubtext,
        justActivated: false,
        justResolved: true,
        radioMessage,
        radioImportance: 'attack',
      };
    }

    if (prev.phase === 'idle' && !prev.justActivated && !prev.justResolved) {
      return prev;
    }
    return createInitialBaroudeurSession();
  }

  const activeGroups = buildActiveGroupSummaries(groups, allRiders);
  const myGroupIdx = activeGroups.findIndex((g) => g.unfinishedIds.includes(player.id));
  const myGroup = myGroupIdx >= 0 ? activeGroups[myGroupIdx] : undefined;

  const isInSmallLeadBreakaway =
    Boolean(myGroup) &&
    myGroupIdx === 0 &&
    myGroup!.unfinishedIds.length >= 1 &&
    myGroup!.unfinishedIds.length <= BAROUDEUR_MAX_GROUP_SIZE &&
    activeGroups.length >= 2;

  if (!isInSmallLeadBreakaway) {
    if (prev.phase === 'active') {
      const outcome = resolveBaroudeurEndOutcome(prev, activeGroups, myGroupIdx);
      const elapsedClock = formatBaroudeurClock(prev.breakawayElapsedSec);

      let outcomeHeadline = 'CAUGHT BY THE CHASERS';
      let outcomeSubtext = `Swept up after ${elapsedClock} off the front`;
      let radioMessage = `⚔️ BAROUDEUR OVER: The chasing group caught your breakaway after ${elapsedClock} off the front. Recover in the wheels!`;
      let radioImportance: 'normal' | 'breakaway' | 'attack' | 'warning' = 'normal';

      if (outcome === 'joined') {
        const newSize = myGroup ? myGroup.unfinishedIds.length : 4;
        outcomeHeadline = 'BREAKAWAY EXPANDED!';
        outcomeSubtext = `${newSize} riders in front after ${elapsedClock}`;
        radioMessage = `⚔️ BAROUDEUR REINFORCED: Bridging riders expanded your front group to ${newSize} riders after ${elapsedClock} off the front!`;
        radioImportance = 'breakaway';
      }

      return {
        ...prev,
        phase: 'outcome',
        visible: true,
        outcome,
        outcomeRemainingSec: BAROUDEUR_OUTCOME_BANNER_SECONDS,
        outcomeHeadline,
        outcomeSubtext,
        justActivated: false,
        justResolved: true,
        radioMessage,
        radioImportance,
      };
    }

    if (prev.phase === 'arming') {
      const nextGrace = prev.graceLostSec + simDt;
      if (nextGrace <= BAROUDEUR_ARMING_GRACE_SECONDS) {
        return {
          ...prev,
          graceLostSec: nextGrace,
          justActivated: false,
          justResolved: false,
          radioMessage: null,
        };
      }
      return createInitialBaroudeurSession();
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

  // Player IS leading Group 1 in a solo or small (<= 3 rider) breakaway with chasers behind!
  const breakGroup = myGroup!;
  const chaserGroup = activeGroups[1];
  const breakGroupSize = breakGroup.unfinishedIds.length;

  const gapMeters = Math.max(0, breakGroup.tailDistance - chaserGroup.leadDistance);
  const gapSeconds = extractAccurateChaserGapSeconds(breakGroup, chaserGroup, gapMeters);

  const nextBreakawayElapsedSec = prev.breakawayElapsedSec + simDt;
  const nextGapSamples = updateGapSamples(prev.gapSamples, nextBreakawayElapsedSec, gapSeconds);
  const rawGapRateSecPerMin = computeRollingGapRateSecPerMin(
    nextGapSamples,
    nextBreakawayElapsedSec,
    gapSeconds
  );

  const alpha =
    simDt > 0 ? 1 - Math.exp(-simDt / BAROUDEUR_RATE_SMOOTH_TAU_SEC) : 1;
  const smoothedGapRateSecPerMin =
    prev.gapSamples.length === 0
      ? rawGapRateSecPerMin
      : prev.smoothedGapRateSecPerMin +
        (rawGapRateSecPerMin - prev.smoothedGapRateSecPerMin) * alpha;

  const gapRateSecPerMin = Number(smoothedGapRateSecPerMin.toFixed(1));
  const indicatorPosition = Math.max(
    -1,
    Math.min(1, smoothedGapRateSecPerMin / BAROUDEUR_FULL_SCALE_RATE_SEC_PER_MIN)
  );

  let direction: BaroudeurDirection = 'holding';
  let caughtEtaSec: number | null = null;
  let statusHeadline = 'HOLDING THE GAP';

  if (smoothedGapRateSecPerMin > BAROUDEUR_HOLD_DEADZONE_SEC_PER_MIN) {
    direction = 'growing';
    statusHeadline = 'EXTENDING THE LEAD';
  } else if (smoothedGapRateSecPerMin < -BAROUDEUR_HOLD_DEADZONE_SEC_PER_MIN) {
    direction = 'shrinking';
    const closingSecPerSec = -smoothedGapRateSecPerMin / 60;
    caughtEtaSec = Math.max(1, gapSeconds / closingSecPerSec);
    statusHeadline =
      gapSeconds <= 1.5 || gapMeters < 8
        ? 'CHASERS ON YOUR WHEEL!'
        : `CAUGHT IN ${formatBaroudeurEta(caughtEtaSec)}`;
  } else {
    direction = 'holding';
    statusHeadline = 'HOLDING THE GAP';
  }

  const wasActive = prev.phase === 'active';
  const isNowActive = wasActive || nextBreakawayElapsedSec >= BAROUDEUR_TRIGGER_SECONDS;
  const justActivated = !wasActive && isNowActive;
  const nextActiveDurationSec = isNowActive ? prev.activeDurationSec + simDt : 0;

  const breakDescriptor =
    breakGroupSize === 1 ? 'solo off the front' : `in a ${breakGroupSize}-rider breakaway`;

  return {
    phase: isNowActive ? 'active' : 'arming',
    visible: isNowActive,
    breakawayElapsedSec: nextBreakawayElapsedSec,
    graceLostSec: 0,
    activeDurationSec: nextActiveDurationSec,
    gapSamples: nextGapSamples,
    smoothedGapRateSecPerMin,
    lastChaserRiderIds: chaserGroup.unfinishedIds,
    breakGroupSize,
    chaserGroupName: chaserGroup.group.name,
    chaserGroupSize: chaserGroup.unfinishedIds.length,
    gapMeters,
    gapSeconds,
    gapRateSecPerMin,
    indicatorPosition,
    direction,
    caughtEtaSec,
    statusHeadline,
    outcome: null,
    outcomeRemainingSec: 0,
    outcomeHeadline: '',
    outcomeSubtext: '',
    justActivated,
    justResolved: false,
    radioMessage: justActivated
      ? `⚔️ BAROUDEUR! 15s ${breakDescriptor} (+${formatBaroudeurGapSeconds(gapSeconds)} on chasers). Watch the gap trend and keep them at bay!`
      : null,
    radioImportance: justActivated ? 'breakaway' : 'normal',
  };
}
