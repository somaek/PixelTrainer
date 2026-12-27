/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const RECON_WARMUP_DURATION_SEC = 300; // 5:00 linear ramp
export const RECON_WARMUP_START_PCT_CP = 0.50;
export const RECON_WARMUP_END_PCT_CP = 0.70;
export const RECON_INTERVAL_DURATION_SEC = 180; // 3:00 per block
export const RECON_SWEET_SPOT_PCT_CP = 0.88;
export const RECON_TEMPO_PCT_CP = 0.70;
export const RECON_CYCLE_DURATION_SEC = RECON_INTERVAL_DURATION_SEC * 2; // 6:00 repeating pair
export const RECON_BAND_HALF_PCT_CP = 0.06;
export const RECON_MAX_DURATION_FACTOR = 4.0; // Scales smoothly up to 180 min

export type ReconPhaseId = 'warmup_ramp' | 'sweet_spot' | 'tempo';

export interface ReconStepSample {
  stepId: string;
  phaseId: ReconPhaseId;
  label: string;
  targetPctCp: number;
  targetWatts: number;
  minPctCp: number;
  maxPctCp: number;
  minWatts: number;
  maxWatts: number;
  phaseElapsedSec: number;
  phaseDurationSec: number;
  phaseRemainingSec: number;
  nextLabel: string;
  nextPctCp: number;
  cycleNumber: number;
  isWarmup: boolean;
}

/**
 * Pure clock-driven schedule for open-ended Career Course Recon rides:
 * - 0:00..5:00: linear warmup ramp from 50% CP to 70% CP
 * - 5:00+: repeating 3:00 Sweet Spot (88% CP) / 3:00 Tempo (70% CP)
 */
export function sampleReconSweetSpotAtTime(
  elapsedSeconds: number,
  referenceCpWatts: number
): ReconStepSample {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  const safeCp = Math.max(100, Number.isFinite(referenceCpWatts) ? referenceCpWatts : 250);

  if (safeElapsed < RECON_WARMUP_DURATION_SEC) {
    const progress = safeElapsed / RECON_WARMUP_DURATION_SEC;
    const targetPctCp =
      RECON_WARMUP_START_PCT_CP +
      (RECON_WARMUP_END_PCT_CP - RECON_WARMUP_START_PCT_CP) * progress;
    const targetWatts = Math.max(60, Math.round(safeCp * targetPctCp));
    const minPctCp = Math.max(0.15, targetPctCp - RECON_BAND_HALF_PCT_CP);
    const maxPctCp = targetPctCp + RECON_BAND_HALF_PCT_CP;
    return {
      stepId: 'recon-warmup-ramp',
      phaseId: 'warmup_ramp',
      label: 'WARMUP RAMP',
      targetPctCp: Number(targetPctCp.toFixed(4)),
      targetWatts,
      minPctCp: Number(minPctCp.toFixed(4)),
      maxPctCp: Number(maxPctCp.toFixed(4)),
      minWatts: Math.max(50, Math.round(safeCp * minPctCp)),
      maxWatts: Math.round(safeCp * maxPctCp),
      phaseElapsedSec: safeElapsed,
      phaseDurationSec: RECON_WARMUP_DURATION_SEC,
      phaseRemainingSec: Math.max(0, RECON_WARMUP_DURATION_SEC - safeElapsed),
      nextLabel: 'SWEET SPOT',
      nextPctCp: RECON_SWEET_SPOT_PCT_CP,
      cycleNumber: 0,
      isWarmup: true,
    };
  }

  const postWarmupSec = safeElapsed - RECON_WARMUP_DURATION_SEC;
  const cycleIndex = Math.floor(postWarmupSec / RECON_CYCLE_DURATION_SEC);
  const cycleNumber = cycleIndex + 1;
  const inCycleSec = postWarmupSec - cycleIndex * RECON_CYCLE_DURATION_SEC;
  const isSweetSpot = inCycleSec < RECON_INTERVAL_DURATION_SEC;

  const phaseId: ReconPhaseId = isSweetSpot ? 'sweet_spot' : 'tempo';
  const label = isSweetSpot ? 'SWEET SPOT' : 'TEMPO';
  const targetPctCp = isSweetSpot ? RECON_SWEET_SPOT_PCT_CP : RECON_TEMPO_PCT_CP;
  const nextLabel = isSweetSpot ? 'TEMPO' : 'SWEET SPOT';
  const nextPctCp = isSweetSpot ? RECON_TEMPO_PCT_CP : RECON_SWEET_SPOT_PCT_CP;
  const phaseElapsedSec = isSweetSpot ? inCycleSec : inCycleSec - RECON_INTERVAL_DURATION_SEC;
  const phaseRemainingSec = Math.max(0, RECON_INTERVAL_DURATION_SEC - phaseElapsedSec);
  const targetWatts = Math.max(60, Math.round(safeCp * targetPctCp));
  const minPctCp = Math.max(0.15, targetPctCp - RECON_BAND_HALF_PCT_CP);
  const maxPctCp = targetPctCp + RECON_BAND_HALF_PCT_CP;

  return {
    stepId: `recon-${phaseId}-${cycleNumber}`,
    phaseId,
    label,
    targetPctCp,
    targetWatts,
    minPctCp: Number(minPctCp.toFixed(4)),
    maxPctCp: Number(maxPctCp.toFixed(4)),
    minWatts: Math.max(50, Math.round(safeCp * minPctCp)),
    maxWatts: Math.round(safeCp * maxPctCp),
    phaseElapsedSec,
    phaseDurationSec: RECON_INTERVAL_DURATION_SEC,
    phaseRemainingSec,
    nextLabel,
    nextPctCp,
    cycleNumber,
    isWarmup: false,
  };
}

export interface ReconLockedRosterMember {
  id: string;
  proId?: string;
  team?: string;
  isPlayer?: boolean;
}

export interface ResolveReconSquadParams {
  playerRiderId: string;
  playerTeam: string;
  eventKind: 'season' | 'nationals' | 'worlds';
  isStageRace: boolean;
  /** Frozen locked roster from a saved mid-race or active stage race for this exact event */
  savedLockedRoster?: ReconLockedRosterMember[] | null;
  /** Pre-selected Worlds national team rider IDs (including player) */
  worldSquadRiderIds?: string[] | null;
  /** Teammates ranked for the multi-stage tour (course fit) */
  rankedTourTeammateIds?: string[];
  /** Target total squad size for a multi-stage tour (including player) */
  tourSquadSize?: number;
  /** Teammates ranked for the single-day race (course archetype leadership) */
  rankedDayTeammateIds?: string[];
  /** Maximum teammates for a single-day race (defaults to 3 => 4-rider squad) */
  dayMaxTeammates?: number;
}

/**
 * Resolves the exact rider IDs (player first, no duplicates) that should accompany a Career
 * Course Recon ride so the user previews the course strictly with the teammates starting that event.
 */
export function resolveReconRaceSquadRiderIds(params: ResolveReconSquadParams): string[] {
  const { playerRiderId, playerTeam, eventKind, isStageRace } = params;

  const dedupeWithPlayerFirst = (ids: string[]): string[] => {
    const seen = new Set<string>([playerRiderId]);
    const out = [playerRiderId];
    for (const rawId of ids) {
      if (!rawId || seen.has(rawId)) continue;
      seen.add(rawId);
      out.push(rawId);
    }
    return out;
  };

  // 1. If this exact event is already saved/active, ride with the actual frozen race lineup
  if (params.savedLockedRoster && params.savedLockedRoster.length > 0) {
    const playerEntry =
      params.savedLockedRoster.find(
        (r) => r.isPlayer || r.id === playerRiderId || r.proId === playerRiderId
      ) ?? null;
    const teamKey = playerEntry?.team || playerTeam;
    if (eventKind === 'nationals') {
      return [playerRiderId];
    }
    const matchingMateIds = params.savedLockedRoster
      .filter(
        (r) =>
          r.team === teamKey &&
          !r.isPlayer &&
          r.id !== playerRiderId &&
          r.proId !== playerRiderId
      )
      .map((r) => r.proId || r.id);
    if (matchingMateIds.length > 0) {
      return dedupeWithPlayerFirst(matchingMateIds);
    }
  }

  // 2. Nationals are ridden solo
  if (eventKind === 'nationals') {
    return [playerRiderId];
  }

  // 3. Worlds ride with your national team squad
  if (eventKind === 'worlds' && params.worldSquadRiderIds && params.worldSquadRiderIds.length > 0) {
    return dedupeWithPlayerFirst(params.worldSquadRiderIds);
  }

  // 4. Multi-stage race / Grand Tour: match course-fit tour squad size
  if (isStageRace && params.rankedTourTeammateIds) {
    const maxMates = Math.max(0, (params.tourSquadSize ?? 6) - 1);
    return dedupeWithPlayerFirst(params.rankedTourTeammateIds.slice(0, maxMates));
  }

  // 5. Standard single-day race: match top 3 archetype-ranked teammates (4-rider squad)
  const dayMaxMates = Math.max(0, params.dayMaxTeammates ?? 3);
  return dedupeWithPlayerFirst((params.rankedDayTeammateIds ?? []).slice(0, dayMaxMates));
}
