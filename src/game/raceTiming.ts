/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { CourseRoute, PelotonGroup, RaceFinisher, RiderState } from './types.ts';

/** Spatial distance between consecutive virtual timing mats on the course. */
export const TIMING_MAT_INTERVAL_METERS = 10;

/** Consecutive rider gap threshold (seconds) to begin tracking a group split. */
export const GROUP_SPLIT_GAP_THRESHOLD_SEC = 1.5;

/** Continuous duration (seconds of race time) a >1.5s gap must hold before splitting. */
export const GROUP_SPLIT_PERSIST_SEC = 2.0;

/** Consecutive rider gap threshold (seconds) below which adjacent groups merge back together. */
export const GROUP_MERGE_GAP_THRESHOLD_SEC = 0.8;

/** Broadcast HUD gap refresh cadence (seconds of race time). */
export const HUD_GAP_CADENCE_SEC = 1.0;

/** Rolling window (seconds of race time) used to compute group closing/opening trend. */
export const GAP_TREND_WINDOW_SEC = 5.0;

/** Threshold (seconds over 5s window) to display a closing or opening trend indicator. */
export const GAP_TREND_THRESHOLD_SEC = 0.6;

/** UCI same-time threshold on standard, hilly, and mountain stages (seconds). */
export const UCI_STANDARD_SAME_TIME_SEC = 1.0;

/** UCI same-time threshold inside the main peloton on designated flat sprint stages (seconds). */
export const UCI_FLAT_PELOTON_SAME_TIME_SEC = 3.0;

export type GapTrendDirection = 'closing' | 'opening' | 'steady';

interface PendingSplitTracker {
  prevGroupId: string;
  trailingRiderId: string;
  rankIndex: number;
  elapsedSec: number;
}

interface GroupGapSample {
  timeSec: number;
  gapSec: number;
}

interface TrackedGroupHudState {
  id: string;
  memberIds: string[];
  samples: GroupGapSample[];
  displayedGapToLeaderSec: number;
  displayedGapToNextAheadSec: number;
  gapDelta5s: number;
  gapTrend: GapTrendDirection;
}

export interface RaceTimingState {
  matIntervalMeters: number;
  /** Indexed by checkpoint k (position = k * matIntervalMeters). Stores leader crossing time (sec). */
  leaderTimestamps: number[];
  highestCheckpointIndex: number;
  currentLeadDistance: number;
  currentRaceTime: number;
  hasInitializedGroups: boolean;
  /** Map of riderId -> previous tick group index (0 = lead group). */
  prevGroupIndexByRiderId: Map<string, number>;
  /** Map of riderId -> previous tick group id. */
  prevGroupIdByRiderId: Map<string, string>;
  /** Pending split timers for boundaries currently exceeding 1.5s inside the same group. */
  pendingSplits: PendingSplitTracker[];
  /** HUD cadence timer tracking last visible gap refresh timestamp (race clock seconds). */
  lastHudGapUpdateSec: number;
  lastGroupSignature: string;
  hudGroups: TrackedGroupHudState[];
  hudCadenceSec: number;
}

export function createRaceTimingState(
  initialLeadDistance = 0,
  initialElapsedSec = 0,
  hudCadenceSec = HUD_GAP_CADENCE_SEC
): RaceTimingState {
  const safeDist = Math.max(0, Number.isFinite(initialLeadDistance) ? initialLeadDistance : 0);
  const safeTime = Math.max(0, Number.isFinite(initialElapsedSec) ? initialElapsedSec : 0);
  const highestIdx = Math.floor(safeDist / TIMING_MAT_INTERVAL_METERS);
  const leaderTimestamps: number[] = [0];

  if (highestIdx > 0) {
    for (let k = 1; k <= highestIdx; k++) {
      const d = k * TIMING_MAT_INTERVAL_METERS;
      leaderTimestamps[k] = safeDist > 0 ? (d / safeDist) * safeTime : safeTime;
    }
  }

  return {
    matIntervalMeters: TIMING_MAT_INTERVAL_METERS,
    leaderTimestamps,
    highestCheckpointIndex: highestIdx,
    currentLeadDistance: safeDist,
    currentRaceTime: safeTime,
    hasInitializedGroups: false,
    prevGroupIndexByRiderId: new Map(),
    prevGroupIdByRiderId: new Map(),
    pendingSplits: [],
    lastHudGapUpdateSec: -999,
    lastGroupSignature: '',
    hudGroups: [],
    hudCadenceSec: Math.max(0.25, hudCadenceSec),
  };
}

/**
 * Seeds or re-seeds the Virtual Timing Mat buffer cleanly from an initial or restored rider array.
 * For mid-stage restores where leaderTimestamps were not previously stored, reconstructs monotonic
 * checkpoint timestamps up to the restored leader distance using realistic elapsed progression.
 */
export function seedRaceTimingFromRiders(
  state: RaceTimingState,
  riders: RiderState[],
  elapsedSeconds: number
): void {
  let maxDist = 0;
  for (let i = 0; i < riders.length; i++) {
    if (riders[i].distance > maxDist) maxDist = riders[i].distance;
  }
  const safeTime = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  const highestIdx = Math.floor(maxDist / state.matIntervalMeters);
  state.leaderTimestamps = [0];
  if (highestIdx > 0) {
    // Use average speed from elapsed time when available; clamp to plausible cycling range [4..16 m/s]
    const impliedSpeed =
      safeTime > 1 && maxDist > 0
        ? Math.max(4.0, Math.min(18.0, maxDist / safeTime))
        : 11.5;
    for (let k = 1; k <= highestIdx; k++) {
      const dist = k * state.matIntervalMeters;
      const t =
        safeTime > 0 && maxDist > 0
          ? Math.max(0, safeTime - (maxDist - dist) / impliedSpeed)
          : 0;
      state.leaderTimestamps[k] = t;
    }
  }
  state.highestCheckpointIndex = highestIdx;
  state.currentLeadDistance = maxDist;
  state.currentRaceTime = safeTime;
  state.hasInitializedGroups = false;
  state.prevGroupIndexByRiderId.clear();
  state.prevGroupIdByRiderId.clear();
  state.pendingSplits = [];
  state.lastHudGapUpdateSec = -999;
  state.lastGroupSignature = '';
  state.hudGroups = [];
}

/**
 * Records exact linearly-interpolated timestamps for every 10m checkpoint crossed by the
 * race leader (highest distance on course) during a simulation tick.
 */
export function recordLeaderTimingMats(
  state: RaceTimingState,
  prevLeadDistance: number,
  currLeadDistance: number,
  prevRaceTime: number,
  currRaceTime: number
): void {
  const safePrevDist = Math.max(0, Number.isFinite(prevLeadDistance) ? prevLeadDistance : 0);
  const safeCurrDist = Math.max(safePrevDist, Number.isFinite(currLeadDistance) ? currLeadDistance : safePrevDist);
  const safePrevTime = Math.max(0, Number.isFinite(prevRaceTime) ? prevRaceTime : 0);
  const safeCurrTime = Math.max(safePrevTime, Number.isFinite(currRaceTime) ? currRaceTime : safePrevTime);

  // Advance monotonically: only record mats beyond the highest previously recorded distance
  const effectivePrevDist = Math.max(safePrevDist, state.currentLeadDistance);
  const interval = state.matIntervalMeters;

  if (state.leaderTimestamps.length === 0) {
    state.leaderTimestamps[0] = 0;
    state.highestCheckpointIndex = 0;
  }

  if (safeCurrDist > effectivePrevDist) {
    const firstCheckpoint = Math.max(
      state.highestCheckpointIndex + 1,
      Math.floor(effectivePrevDist / interval) + 1
    );
    const lastCheckpoint = Math.floor(safeCurrDist / interval);
    const distDelta = safeCurrDist - safePrevDist;
    const timeDelta = safeCurrTime - safePrevTime;

    for (let k = firstCheckpoint; k <= lastCheckpoint; k++) {
      const matDist = k * interval;
      let tCross: number;
      if (distDelta > 1e-6 && matDist >= safePrevDist && matDist <= safeCurrDist) {
        const frac = Math.max(0, Math.min(1, (matDist - safePrevDist) / distDelta));
        tCross = safePrevTime + frac * timeDelta;
      } else {
        tCross = safeCurrTime;
      }
      // Guarantee monotonic non-decreasing checkpoint timestamps
      const prevTs = state.leaderTimestamps[k - 1] ?? 0;
      state.leaderTimestamps[k] = Math.max(prevTs, tCross);
      state.highestCheckpointIndex = k;
    }

    state.currentLeadDistance = safeCurrDist;
  }

  state.currentRaceTime = Math.max(state.currentRaceTime, safeCurrTime);
}

/**
 * Returns the linearly interpolated race clock timestamp when the race leader passed `distanceMeters`.
 * Interpolates between the two surrounding 10m timing mats (or between the last crossed mat and
 * the leader's live distance if the query is ahead of the last 10m mat).
 */
export function getInterpolatedLeaderTime(state: RaceTimingState, distanceMeters: number): number {
  const d = Math.max(0, Number.isFinite(distanceMeters) ? distanceMeters : 0);
  const leadDist = state.currentLeadDistance;
  const now = state.currentRaceTime;

  if (leadDist <= 1e-6 || now <= 0) {
    return 0;
  }
  if (d >= leadDist) {
    return now;
  }

  const interval = state.matIntervalMeters;
  const k0 = Math.floor(d / interval);
  const k1 = k0 + 1;
  const t0 = state.leaderTimestamps[k0];
  const t1 = state.leaderTimestamps[k1];

  if (t0 !== undefined && t1 !== undefined) {
    const alpha = (d - k0 * interval) / interval;
    return t0 + alpha * (t1 - t0);
  }

  // Between the highest recorded mat and the leader's current live distance
  const lastK = state.highestCheckpointIndex;
  const lastMatDist = lastK * interval;
  const lastMatTime = state.leaderTimestamps[lastK] ?? 0;
  if (d >= lastMatDist && leadDist > lastMatDist + 1e-6) {
    const alpha = Math.max(0, Math.min(1, (d - lastMatDist) / (leadDist - lastMatDist)));
    return lastMatTime + alpha * (now - lastMatTime);
  }

  // Defensive fallback if query precedes any missing early index
  const ratio = Math.max(0, Math.min(1, d / leadDist));
  return ratio * now;
}

/**
 * Computes any rider's exact live time gap behind the race leader using Virtual Timing Mats:
 *   liveGap = currentRaceTime - getInterpolatedLeaderTime(rider.distance)
 * For already-finished riders once a winner exists, returns their exact finish-line gap.
 */
export function computeRiderLiveTimeGap(
  state: RaceTimingState,
  rider: Pick<RiderState, 'distance' | 'hasFinished' | 'finishTime'>,
  winnerFinishTime: number | null = null
): number {
  if (rider.hasFinished && typeof rider.finishTime === 'number') {
    if (winnerFinishTime !== null) {
      return Math.max(0, rider.finishTime - winnerFinishTime);
    }
    return 0;
  }
  const leaderPassTime = getInterpolatedLeaderTime(state, rider.distance);
  return Math.max(0, state.currentRaceTime - leaderPassTime);
}

/**
 * Updates `rider.liveTimeGapSec` for every rider in the field using Virtual Timing Mats.
 */
export function updateRidersLiveTimeGaps(
  state: RaceTimingState,
  riders: RiderState[],
  winnerFinishTime: number | null = null
): void {
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    r.liveTimeGapSec = computeRiderLiveTimeGap(state, r, winnerFinishTime);
  }
}

/**
 * Formats a time gap cleanly for broadcast HUD and official results:
 *   14s  -> "+0:14"
 *   85s  -> "+1:25"
 *   3725 -> "+1:02:05"
 */
export function formatClockTimeGap(seconds: number): string {
  const sec = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  if (hrs > 0) {
    return `+${hrs}:${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
  }
  return `+${mins}:${rem.toString().padStart(2, '0')}`;
}

function buildGroupFromCluster(
  clusterRiders: RiderState[],
  groupIndex: number,
  previousGroups: PelotonGroup[],
  frontToFrontGapToLeaderSec: number,
  prevGroupLeadDist: number,
  prevGroupGapToLeaderSec: number
): PelotonGroup {
  const leader = clusterRiders[0];
  const avgSpeed =
    clusterRiders.reduce((acc, r) => acc + r.speed, 0) / Math.max(1, clusterRiders.length);
  const currentRiderIds = clusterRiders.map((r) => r.id);

  let name = 'Main Peloton';
  if (groupIndex === 0 && clusterRiders.length <= 4) {
    name =
      clusterRiders.length === 1
        ? 'Solo Breakaway'
        : `Breakaway (${clusterRiders.length} riders)`;
  } else if (groupIndex === 1 && clusterRiders.length <= 5) {
    name = `Chase Group (${clusterRiders.length})`;
  } else if (groupIndex >= 2) {
    name = `Gruppetto #${groupIndex} (${clusterRiders.length})`;
  } else if (clusterRiders.length >= 6) {
    name = `Peloton (${clusterRiders.length} riders)`;
  }

  let matchedPacelineState = undefined;
  let carriedHarmony = 100;
  let carriedPullerRatio = 1.0;
  let carriedDrainProtection = 0;
  let carriedChatterCooldown = 0;

  let carriedChaseState = undefined;
  let carriedLastChaseEvalTimeSec = undefined;
  let carriedChaseCoalition: PelotonGroup['chaseCoalition'] = undefined;

  if (previousGroups && previousGroups.length > 0) {
    let bestOverlap = 0;
    let bestPrevGroup: PelotonGroup | undefined;
    const currentSet = new Set(currentRiderIds);
    for (const prev of previousGroups) {
      let overlap = 0;
      for (let i = 0; i < prev.riderIds.length; i++) {
        if (currentSet.has(prev.riderIds[i])) overlap++;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestPrevGroup = prev;
      }
    }
    if (bestPrevGroup && bestOverlap >= 2) {
      const currRatio = bestOverlap / currentRiderIds.length;
      const prevRatio = bestOverlap / bestPrevGroup.riderIds.length;
      const isSignificantChange = currRatio < 0.65 || prevRatio < 0.65;

      if (!isSignificantChange) {
        if (bestPrevGroup.pacelineState) {
          matchedPacelineState = { ...bestPrevGroup.pacelineState };
        }
        if (bestPrevGroup.harmony !== undefined) {
          carriedHarmony = bestPrevGroup.harmony;
        }
        if (bestPrevGroup.pullerRatio !== undefined) {
          carriedPullerRatio = bestPrevGroup.pullerRatio;
        }
        if (
          bestPrevGroup.drainProtectionTimer !== undefined &&
          bestPrevGroup.drainProtectionTimer > 0
        ) {
          carriedDrainProtection = bestPrevGroup.drainProtectionTimer;
        }
        if (
          bestPrevGroup.chatterCooldown !== undefined &&
          bestPrevGroup.chatterCooldown > 0
        ) {
          carriedChatterCooldown = bestPrevGroup.chatterCooldown;
        }
        if (bestPrevGroup.chaseState !== undefined) {
          carriedChaseState = bestPrevGroup.chaseState;
        }
        if (bestPrevGroup.lastChaseEvalTimeSec !== undefined) {
          carriedLastChaseEvalTimeSec = bestPrevGroup.lastChaseEvalTimeSec;
        }
        if (bestPrevGroup.chaseCoalition !== undefined) {
          carriedChaseCoalition = {
            ...bestPrevGroup.chaseCoalition,
            eligibleTeams: [...bestPrevGroup.chaseCoalition.eligibleTeams],
            pacelineRiderIds: [...bestPrevGroup.chaseCoalition.pacelineRiderIds],
            filteringRiderIds: [...bestPrevGroup.chaseCoalition.filteringRiderIds],
            peelingRiderIds: [...bestPrevGroup.chaseCoalition.peelingRiderIds],
            panicSpentRiderIds: [...bestPrevGroup.chaseCoalition.panicSpentRiderIds],
            pacing: { ...bestPrevGroup.chaseCoalition.pacing },
          };
        }
      }
    }
  }

  const gapToLeaderSeconds = groupIndex === 0 ? 0 : Math.max(0, frontToFrontGapToLeaderSec);
  const gapToNextAheadMeters =
    groupIndex === 0 ? 0 : Math.max(0, prevGroupLeadDist - leader.distance);
  const gapToNextAheadSeconds =
    groupIndex === 0 ? 0 : Math.max(0, gapToLeaderSeconds - prevGroupGapToLeaderSec);

  return {
    id: `group-${groupIndex + 1}`,
    name,
    riderIds: currentRiderIds,
    leaderId: leader.id,
    avgSpeed,
    leadDistance: leader.distance,
    gapToNextAheadMeters,
    gapToNextAheadSeconds,
    gapToLeaderSeconds,
    displayedGapToLeaderSeconds: gapToLeaderSeconds,
    displayedGapToNextAheadSeconds: gapToNextAheadSeconds,
    gapDelta5s: 0,
    gapTrend: 'steady',
    pacelineState: matchedPacelineState,
    harmony: carriedHarmony,
    pullerRatio: carriedPullerRatio,
    drainProtectionTimer: carriedDrainProtection,
    chatterCooldown: carriedChatterCooldown,
    chaseState: carriedChaseState,
    lastChaseEvalTimeSec: carriedLastChaseEvalTimeSec,
    chaseCoalition: carriedChaseCoalition,
  };
}

function interpolateSampleGap(samples: GroupGapSample[], targetTimeSec: number): number | null {
  if (samples.length === 0) return null;
  if (targetTimeSec <= samples[0].timeSec) {
    // Only trust a trend once we have at least 3.0s of rolling history
    const span = samples[samples.length - 1].timeSec - samples[0].timeSec;
    if (span < 3.0) return null;
    return samples[0].gapSec;
  }
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].timeSec >= targetTimeSec) {
      const s0 = samples[i - 1];
      const s1 = samples[i];
      const dt = s1.timeSec - s0.timeSec;
      if (dt <= 1e-6) return s1.gapSec;
      const alpha = (targetTimeSec - s0.timeSec) / dt;
      return s0.gapSec + alpha * (s1.gapSec - s0.gapSec);
    }
  }
  return samples[samples.length - 1].gapSec;
}

/**
 * Updates 5-second rolling gap trend and 0.5s/1.0s cadence-smoothed HUD gap values on each group.
 */
function updateHudGapDisplayAndTrends(
  state: RaceTimingState,
  groups: PelotonGroup[]
): void {
  const now = state.currentRaceTime;
  const signature = groups.map((g) => `${g.id}:${g.riderIds.length}`).join('|');
  const topologyChanged = signature !== state.lastGroupSignature;
  const cadenceElapsed =
    state.lastHudGapUpdateSec < 0 || now - state.lastHudGapUpdateSec >= state.hudCadenceSec;
  const shouldRefreshDisplayedText = topologyChanged || cadenceElapsed;

  if (shouldRefreshDisplayedText) {
    state.lastHudGapUpdateSec = now;
    state.lastGroupSignature = signature;
  }

  const prevTracked = state.hudGroups;
  const usedPrev = new Set<number>();
  const nextTracked: TrackedGroupHudState[] = [];

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    const currentGapToLeader = group.gapToLeaderSeconds ?? 0;
    const currentInterval = group.gapToNextAheadSeconds ?? 0;

    // Match this group to its closest previous HUD tracker by rider overlap
    let matchedIdx = -1;
    let bestOverlap = 0;
    const memberSet = new Set(group.riderIds);
    for (let p = 0; p < prevTracked.length; p++) {
      if (usedPrev.has(p)) continue;
      let overlap = 0;
      const pMembers = prevTracked[p].memberIds;
      for (let m = 0; m < pMembers.length; m++) {
        if (memberSet.has(pMembers[m])) overlap++;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        matchedIdx = p;
      }
    }

    const prevEntry = matchedIdx >= 0 && bestOverlap >= 1 ? prevTracked[matchedIdx] : undefined;
    if (matchedIdx >= 0 && prevEntry) {
      usedPrev.add(matchedIdx);
    }

    const samples: GroupGapSample[] = prevEntry ? [...prevEntry.samples] : [];
    const lastSample = samples[samples.length - 1];
    if (!lastSample || now - lastSample.timeSec >= 0.2) {
      samples.push({ timeSec: now, gapSec: currentGapToLeader });
    } else {
      samples[samples.length - 1] = { timeSec: now, gapSec: currentGapToLeader };
    }
    const cutoff = now - (GAP_TREND_WINDOW_SEC + 1.5);
    while (samples.length > 2 && samples[0].timeSec < cutoff) {
      samples.shift();
    }

    let gapDelta5s = prevEntry?.gapDelta5s ?? 0;
    let gapTrend: GapTrendDirection = prevEntry?.gapTrend ?? 'steady';
    if (gIdx === 0) {
      gapDelta5s = 0;
      gapTrend = 'steady';
    } else if (shouldRefreshDisplayedText) {
      const gap5sAgo = interpolateSampleGap(samples, now - GAP_TREND_WINDOW_SEC);
      if (gap5sAgo !== null) {
        gapDelta5s = currentGapToLeader - gap5sAgo;
        if (gapDelta5s <= -GAP_TREND_THRESHOLD_SEC) {
          gapTrend = 'closing';
        } else if (gapDelta5s >= GAP_TREND_THRESHOLD_SEC) {
          gapTrend = 'opening';
        } else {
          gapTrend = 'steady';
        }
      } else {
        gapDelta5s = 0;
        gapTrend = 'steady';
      }
    }

    const displayedGapToLeaderSec =
      gIdx === 0
        ? 0
        : shouldRefreshDisplayedText || !prevEntry
        ? currentGapToLeader
        : prevEntry.displayedGapToLeaderSec;

    const displayedGapToNextAheadSec =
      gIdx === 0
        ? 0
        : shouldRefreshDisplayedText || !prevEntry
        ? currentInterval
        : prevEntry.displayedGapToNextAheadSec;

    group.displayedGapToLeaderSeconds = displayedGapToLeaderSec;
    group.displayedGapToNextAheadSeconds = displayedGapToNextAheadSec;
    group.gapDelta5s = gapDelta5s;
    group.gapTrend = gapTrend;

    nextTracked.push({
      id: group.id,
      memberIds: [...group.riderIds],
      samples,
      displayedGapToLeaderSec,
      displayedGapToNextAheadSec,
      gapDelta5s,
      gapTrend,
    });
  }

  state.hudGroups = nextTracked;
}

/**
 * Sorts riders by race position (distance descending; finished riders ordered by finishTime ascending)
 * and clusters them into PelotonGroups using Virtual Timing Mat consecutive gaps with hysteresis:
 * - Split occurs ONLY when consecutive gap > 1.5s continuously for 2.0s of race time.
 * - Adjacent groups merge back together once consecutive gap drops < 0.8s.
 * - Group gaps are measured front-to-front from the race leader to each group's front rider.
 */
export function clusterGroupsWithHysteresis(
  state: RaceTimingState,
  riders: RiderState[],
  previousGroups: PelotonGroup[] = [],
  dtSeconds = 0,
  winnerFinishTime: number | null = null
): PelotonGroup[] {
  if (riders.length === 0) return [];

  // Sort by race progress: finished riders first (exact finishTime asc), then distance desc
  const sorted = [...riders].sort((a, b) => {
    if (a.hasFinished && b.hasFinished) {
      const ta = a.finishTime ?? Number.MAX_SAFE_INTEGER;
      const tb = b.finishTime ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return b.distance - a.distance;
    }
    if (a.hasFinished) return -1;
    if (b.hasFinished) return 1;
    return b.distance - a.distance;
  });

  // Compute exact Virtual Timing Mat live gap for every sorted rider
  const liveGaps = new Array<number>(sorted.length);
  for (let i = 0; i < sorted.length; i++) {
    const gap = computeRiderLiveTimeGap(state, sorted[i], winnerFinishTime);
    liveGaps[i] = gap;
    sorted[i].liveTimeGapSec = gap;
  }

  const isFirstInitPass = !state.hasInitializedGroups && dtSeconds <= 0;
  const nextPendingSplits: PendingSplitTracker[] = [];
  const usedPrevPending = new Set<number>();

  const clusters: Array<{ riders: RiderState[]; leadGapSec: number }> = [];
  let currentCluster: RiderState[] = [sorted[0]];
  let currentClusterLeadGap = liveGaps[0];

  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const consecutiveGapSec = Math.max(0, liveGaps[i] - liveGaps[i - 1]);

    const prevGroupIdx = state.prevGroupIndexByRiderId.get(prev.id);
    const currGroupIdx = state.prevGroupIndexByRiderId.get(curr.id);
    const werePreviouslySplit =
      prevGroupIdx !== undefined &&
      currGroupIdx !== undefined &&
      prevGroupIdx !== currGroupIdx;

    let shouldSplit = false;

    if (isFirstInitPass) {
      // Initial setup or mid-stage restore: establish existing clean breaks immediately
      shouldSplit = consecutiveGapSec > GROUP_SPLIT_GAP_THRESHOLD_SEC;
    } else if (werePreviouslySplit) {
      // Hysteresis: remain split until gap drops strictly below 0.8s
      shouldSplit = consecutiveGapSec >= GROUP_MERGE_GAP_THRESHOLD_SEC;
    } else {
      // Same group on previous tick: only split if gap > 1.5s continuously for >= 2.0s
      if (consecutiveGapSec > GROUP_SPLIT_GAP_THRESHOLD_SEC) {
        const sharedGroupId =
          state.prevGroupIdByRiderId.get(curr.id) ??
          state.prevGroupIdByRiderId.get(prev.id) ??
          'group-1';

        // Match existing pending split tracker (tolerant to small front-of-bunch order swaps)
        let matchedIdx = -1;
        for (let p = 0; p < state.pendingSplits.length; p++) {
          if (usedPrevPending.has(p)) continue;
          const cand = state.pendingSplits[p];
          if (
            cand.prevGroupId === sharedGroupId &&
            (cand.trailingRiderId === curr.id || Math.abs(cand.rankIndex - i) <= 2)
          ) {
            matchedIdx = p;
            break;
          }
        }

        const prevElapsed = matchedIdx >= 0 ? state.pendingSplits[matchedIdx].elapsedSec : 0;
        if (matchedIdx >= 0) usedPrevPending.add(matchedIdx);

        const nextElapsed = prevElapsed + Math.max(0, dtSeconds);
        if (nextElapsed >= GROUP_SPLIT_PERSIST_SEC) {
          shouldSplit = true;
        } else {
          nextPendingSplits.push({
            prevGroupId: sharedGroupId,
            trailingRiderId: curr.id,
            rankIndex: i,
            elapsedSec: nextElapsed,
          });
        }
      }
      // If gap <= 1.5s, do not carry forward any pending split timer (continuous reset)
    }

    if (shouldSplit) {
      clusters.push({ riders: currentCluster, leadGapSec: currentClusterLeadGap });
      currentCluster = [curr];
      currentClusterLeadGap = liveGaps[i];
    } else {
      currentCluster.push(curr);
    }
  }

  if (currentCluster.length > 0) {
    clusters.push({ riders: currentCluster, leadGapSec: currentClusterLeadGap });
  }

  const groups: PelotonGroup[] = [];
  for (let gIdx = 0; gIdx < clusters.length; gIdx++) {
    const cluster = clusters[gIdx];
    const prevGrp = gIdx > 0 ? groups[gIdx - 1] : undefined;
    const grp = buildGroupFromCluster(
      cluster.riders,
      gIdx,
      previousGroups,
      cluster.leadGapSec,
      prevGrp?.leadDistance ?? cluster.riders[0].distance,
      prevGrp?.gapToLeaderSeconds ?? 0
    );
    groups.push(grp);
  }

  // Persist hysteresis group membership & pending timers for the next tick
  state.prevGroupIndexByRiderId.clear();
  state.prevGroupIdByRiderId.clear();
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const g = groups[gIdx];
    for (let m = 0; m < g.riderIds.length; m++) {
      state.prevGroupIndexByRiderId.set(g.riderIds[m], gIdx);
      state.prevGroupIdByRiderId.set(g.riderIds[m], g.id);
    }
  }
  state.pendingSplits = nextPendingSplits;
  state.hasInitializedGroups = true;

  // Apply 1.0s HUD smoothing cadence & 5-second rolling trend indicator
  updateHudGapDisplayAndTrends(state, groups);

  return groups;
}

/**
 * Sub-frame linear interpolation for exact finish-line crossing timestamp within a simulation tick.
 */
export function interpolateFinishTime(
  prevDistanceMeters: number,
  currDistanceMeters: number,
  stageLengthMeters: number,
  tickStartTimeSec: number,
  tickEndTimeSec: number
): number {
  const distDelta = currDistanceMeters - prevDistanceMeters;
  if (distDelta > 1e-6 && prevDistanceMeters < stageLengthMeters && currDistanceMeters >= stageLengthMeters) {
    const frac = Math.max(0, Math.min(1, (stageLengthMeters - prevDistanceMeters) / distDelta));
    return tickStartTimeSec + frac * (tickEndTimeSec - tickStartTimeSec);
  }
  return tickEndTimeSec;
}

/**
 * Determines whether a course route qualifies as a designated flat sprint stage
 * eligible for the UCI 3.0-second main-peloton same-time rule.
 */
export function isDesignatedFlatSprintStage(
  route?: CourseRoute | null,
  finishPointsType?: 'sprint' | 'kom' | 'neither'
): boolean {
  if (!route) return false;
  if (route.isSummitFinish) return false;
  if (finishPointsType === 'kom') return false;

  const distKm = Math.max(1, route.totalDistanceKm || 40);
  const ascentPerKm = (route.totalAscentMeters || 0) / distKm;
  const hasMajorClimb = (route.sectors || []).some(
    (s) => s.category === 'hc' || s.category === 'cat1' || s.category === 'cat2'
  );
  if (hasMajorClimb) return false;

  const lastSector = route.sectors?.[route.sectors.length - 1];
  const uphillFinish = Boolean(lastSector && (lastSector.avgGradient >= 0.03 || lastSector.category));
  if (uphillFinish) return false;

  return ascentPerKm < 8.5;
}

export interface OfficialUciGCOptions {
  /** True on designated flat sprint stages (3.0s within main peloton, 1.0s outside). Default: false (1.0s). */
  isFlatSprintStage?: boolean;
  /** Minimum tight-bunch size required to recognize the main peloton on flat sprint stages. */
  mainPelotonMinSize?: number;
}

/**
 * Computes official UCI stage placings and officialGCTime for all finishers:
 * - Always sorts finishers by exact sub-frame finishTimeSec ascending.
 * - On standard/hilly/mountain stages: consecutive riders within <= 1.0s share the first rider's
 *   officialGCTime (display "s.t." in results).
 * - On designated flat sprint stages: identifies the main peloton and applies a <= 3.0s threshold
 *   within the main peloton while keeping a strict <= 1.0s threshold for breakaways and the
 *   boundary between a breakaway and the chasing peloton.
 */
export function computeOfficialUciGCTimes(
  finishers: RaceFinisher[],
  options: OfficialUciGCOptions = {}
): RaceFinisher[] {
  if (finishers.length === 0) return [];

  const { isFlatSprintStage = false } = options;

  // Always sort strictly by exact finishTimeSec ascending for accurate photo finishes
  const ordered = [...finishers].sort((a, b) => {
    if (a.finishTimeSec !== b.finishTimeSec) return a.finishTimeSec - b.finishTimeSec;
    return a.rank - b.rank;
  });

  // On designated flat sprint stages, locate the start index of the main peloton core
  // using tight 1.0s clusters so breakaways ahead of the bunch NEVER merge into the peloton.
  let mainPelotonStartIdx = -1;
  if (isFlatSprintStage && ordered.length >= 4) {
    const defaultMinSize = Math.max(4, Math.min(8, Math.ceil(ordered.length * 0.25)));
    const minPelotonSize = options.mainPelotonMinSize ?? defaultMinSize;

    // Build tight 1.0s clusters first
    const tightClusters: Array<{ startIdx: number; endIdx: number; size: number }> = [];
    let cStart = 0;
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i].finishTimeSec - ordered[i - 1].finishTimeSec > UCI_STANDARD_SAME_TIME_SEC) {
        tightClusters.push({ startIdx: cStart, endIdx: i - 1, size: i - cStart });
        cStart = i;
      }
    }
    tightClusters.push({
      startIdx: cStart,
      endIdx: ordered.length - 1,
      size: ordered.length - cStart,
    });

    // Pick the largest tight cluster meeting minPelotonSize (tie-break: earliest cluster)
    let bestCluster: { startIdx: number; endIdx: number; size: number } | undefined;
    for (const c of tightClusters) {
      if (c.size >= minPelotonSize) {
        if (!bestCluster || c.size > bestCluster.size) {
          bestCluster = c;
        }
      }
    }
    if (bestCluster) {
      mainPelotonStartIdx = bestCluster.startIdx;
    }
  }

  const winnerTimeSec = ordered[0].finishTimeSec;
  let currentGroupTimeSec = winnerTimeSec;
  let inMainPeloton = mainPelotonStartIdx === 0;

  return ordered.map((fin, idx) => {
    const rank = idx + 1;

    if (idx === 0) {
      currentGroupTimeSec = fin.finishTimeSec;
      return {
        ...fin,
        rank,
        officialGCTime: currentGroupTimeSec,
        gcFinishTimeSec: currentGroupTimeSec,
        isSameTime: false,
        deltaSeconds: 0,
        deltaText: 'Winner',
      };
    }

    const prev = ordered[idx - 1];
    const gapToPrev = Math.max(0, fin.finishTimeSec - prev.finishTimeSec);

    let sameGroupAsPrev = false;

    if (isFlatSprintStage && idx === mainPelotonStartIdx) {
      // Crossing from a breakaway/chaser INTO the front of the main peloton:
      // preserve gap using strict 1.0s rule; then enter main peloton for subsequent riders.
      if (gapToPrev <= UCI_STANDARD_SAME_TIME_SEC) {
        sameGroupAsPrev = true;
      } else {
        currentGroupTimeSec = fin.finishTimeSec;
        sameGroupAsPrev = false;
      }
      inMainPeloton = true;
    } else if (isFlatSprintStage && inMainPeloton) {
      // Inside main peloton on a flat sprint stage: apply 3.0s rule
      if (gapToPrev <= UCI_FLAT_PELOTON_SAME_TIME_SEC) {
        sameGroupAsPrev = true;
      } else {
        // Gap > 3.0s ends the main peloton; dropped riders behind revert to 1.0s rule
        inMainPeloton = false;
        currentGroupTimeSec = fin.finishTimeSec;
        sameGroupAsPrev = false;
      }
    } else {
      // Standard / hilly / mountain stage, or outside the main peloton: strict 1.0s rule
      if (gapToPrev <= UCI_STANDARD_SAME_TIME_SEC) {
        sameGroupAsPrev = true;
      } else {
        currentGroupTimeSec = fin.finishTimeSec;
        sameGroupAsPrev = false;
      }
    }

    const deltaSeconds = Math.max(0, currentGroupTimeSec - winnerTimeSec);
    const deltaText = sameGroupAsPrev
      ? 's.t.'
      : deltaSeconds < 0.5
      ? 's.t.'
      : formatClockTimeGap(deltaSeconds);

    return {
      ...fin,
      rank,
      officialGCTime: currentGroupTimeSec,
      gcFinishTimeSec: currentGroupTimeSec,
      isSameTime: sameGroupAsPrev,
      deltaSeconds,
      deltaText,
    };
  });
}
