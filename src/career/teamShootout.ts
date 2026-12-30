/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { classifyCourseArchetype } from '../game/courseArchetype.ts';
import { createRiderStateFromPro } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import { computeStageLeadershipScore } from '../game/teamStagePlanner.ts';
import type { CourseArchetype, CourseRoute, RiderState, TourDivision } from '../game/types.ts';
import { calculateFocusBonusXp, type StatKey } from './careerProgression.ts';
import type { CareerSlotIndex } from './careerStorage.ts';

export interface ShootoutPredictionEntry {
  riderId: string;
  riderName: string;
  isPlayer: boolean;
  phenotype: string;
  overallRating: number;
  courseFitScore: number;
  predictedRank: number; // 1..teamSize
  bib: number;           // matches predictedRank
  bibLabel: string;      // zero-padded: '01', '02', ...
}

export interface ShootoutEvaluationResult {
  archetype: CourseArchetype;
  archetypeLabel: string;
  distanceKm: number;
  ascentMeters: number;
  teamSize: number;
  baseXp: number;
  targetStat: StatKey;
  predictions: ShootoutPredictionEntry[];
}

export interface ShootoutRewardInput {
  distanceKm: number;
  finishRank: number;
  expectedRank: number;
  teamSize: number;
  archetype: CourseArchetype;
  sessionsAlreadyInBlock: number;
  trainingFocus?: StatKey;
}

export interface ShootoutRewardResult {
  baseXp: number;
  performanceMultiplier: number; // 0.75..1.25
  blockMultiplier: number;       // 1.0 | 0.5 | 0.2
  totalXp: number;
  specificXp: number;
  flexXp: number;
  focusBonusXp: number;
  focusStat: StatKey | null;
  grandTotalXp: number;
  targetStat: StatKey;
  fatigueDelta: number;          // always 0 for Team Shootout
  dsTrustDelta: number;          // 0..3 bonus for beating expectations, never negative
  outcome: 'beat' | 'met' | 'missed';
  rankDelta: number;             // expectedRank - finishRank (+ means beat expectation)
}

export interface ShootoutDebriefRow {
  riderId: string;
  riderName: string;
  isPlayer: boolean;
  predictedRank: number;
  bib: number;
  bibLabel: string;
  actualRank: number;
  delta: number;                 // predictedRank - actualRank (+ beat prediction)
  finishTimeSec?: number;
}

export interface ActiveTeamShootoutSession {
  kind: 'team_shootout';
  slotIndex: CareerSlotIndex;
  eventId: string;
  routeName: string;
  distanceKm: number;
  ascentMeters: number;
  archetype: CourseArchetype;
  archetypeLabel: string;
  teamSize: number;
  baseXp: number;
  targetStat: StatKey;
  playerExpectedRank: number;
  playerBibLabel: string;
  predictions: ShootoutPredictionEntry[];
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const ARCHETYPE_DISPLAY_LABELS: Record<CourseArchetype, string> = {
  'pure-sprint': 'Flat Sprint',
  'reduced-sprint': 'Rolling Sprint',
  'cobbles': 'Cobbles',
  'punchy-classic': 'Punchy Classic',
  'medium-mountain': 'Medium Mountain',
  'high-mountain-gc': 'High Mountain',
};

/**
 * Formats a race bib number with two-digit zero-padding (01, 02, ..., 10, 11, ...).
 */
export function formatShootoutBib(rank: number): string {
  const safe = Math.max(1, Math.round(Number.isFinite(rank) ? rank : 1));
  return String(safe).padStart(2, '0');
}

export function getShootoutArchetypeLabel(archetype: CourseArchetype): string {
  return ARCHETYPE_DISPLAY_LABELS[archetype] ?? 'All-Round';
}

export function getShootoutTargetStatForArchetype(archetype: CourseArchetype): StatKey {
  switch (archetype) {
    case 'pure-sprint':
    case 'reduced-sprint':
      return 'maxSprintPower';
    case 'cobbles':
    case 'punchy-classic':
      return 'wPrimeJoules';
    case 'medium-mountain':
    case 'high-mountain-gc':
    default:
      return 'criticalPower';
  }
}

export function getShootoutBlockMultiplier(sessionsAlreadyInBlock: number): number {
  if (sessionsAlreadyInBlock < 2) return 1.0;
  if (sessionsAlreadyInBlock < 4) return 0.5;
  return 0.2;
}

/**
 * Base XP scales smoothly with the full chosen course distance:
 * ~63 XP for 10 km, ~101 XP for 20 km, ~139 XP for 30 km, ~196 XP for 45 km,
 * gently capped at 480 XP for ultra-long stages.
 */
export function calculateShootoutBaseXp(distanceKm: number): number {
  const safeKm = Math.max(0, Number.isFinite(distanceKm) ? distanceKm : 0);
  return clamp(Math.round(25 + safeKm * 3.8), 45, 480);
}

/**
 * Linearly scales XP between 75% (last place) and 125% (1st place) relative to DS prediction.
 * Meeting expectation always yields 100%.
 * If predicted 1st and finishing 1st (or predicted last and finishing last), returns 100%.
 */
export function calculateShootoutPerformanceMultiplier(params: {
  finishRank: number;
  expectedRank: number;
  teamSize: number;
}): number {
  const safeTeam = Math.max(1, Math.round(params.teamSize));
  const expected = clamp(Math.round(params.expectedRank), 1, safeTeam);
  const finish = clamp(Math.round(params.finishRank), 1, safeTeam);

  if (finish === expected || safeTeam <= 1) return 1.0;

  if (finish < expected) {
    const beatsAvailable = expected - 1;
    if (beatsAvailable <= 0) return 1.0;
    const ratio = (expected - finish) / beatsAvailable;
    return Number(clamp(1 + 0.25 * ratio, 1.0, 1.25).toFixed(4));
  }

  const missesAvailable = safeTeam - expected;
  if (missesAvailable <= 0) return 1.0;
  const ratio = (finish - expected) / missesAvailable;
  return Number(clamp(1 - 0.25 * ratio, 0.75, 1.0).toFixed(4));
}

export function calculateShootoutReward(input: ShootoutRewardInput): ShootoutRewardResult {
  const safeTeam = Math.max(1, Math.round(input.teamSize));
  const expectedRank = clamp(Math.round(input.expectedRank), 1, safeTeam);
  const finishRank = clamp(Math.round(input.finishRank), 1, safeTeam);
  const rankDelta = expectedRank - finishRank;

  const baseXp = calculateShootoutBaseXp(input.distanceKm);
  const performanceMultiplier = calculateShootoutPerformanceMultiplier({
    finishRank,
    expectedRank,
    teamSize: safeTeam,
  });
  const blockMultiplier = getShootoutBlockMultiplier(input.sessionsAlreadyInBlock);

  const totalXp = Math.round(baseXp * performanceMultiplier * blockMultiplier);
  const specificXp = Math.round(totalXp * 0.4);
  const flexXp = totalXp - specificXp;
  const focusStat = input.trainingFocus ?? null;
  const focusBonusXp = focusStat ? calculateFocusBonusXp(totalXp, true) : 0;
  const grandTotalXp = totalXp + focusBonusXp;
  const targetStat = getShootoutTargetStatForArchetype(input.archetype);

  const outcome: 'beat' | 'met' | 'missed' =
    rankDelta > 0 ? 'beat' : rankDelta < 0 ? 'missed' : 'met';

  // DS Trust bonus ONLY for beating expectations during full-reward block sessions (1-2).
  // Never negative on meeting or missing expectation.
  let dsTrustDelta = 0;
  if (rankDelta > 0 && input.sessionsAlreadyInBlock < 2) {
    const beatsAvailable = Math.max(1, expectedRank - 1);
    const beatRatio = rankDelta / beatsAvailable;
    if (finishRank === 1 || beatRatio >= 0.5) {
      dsTrustDelta = 3;
    } else if (beatRatio >= 0.25) {
      dsTrustDelta = 2;
    } else {
      dsTrustDelta = 1;
    }
  }

  return {
    baseXp,
    performanceMultiplier,
    blockMultiplier,
    totalXp,
    specificXp,
    flexXp,
    focusBonusXp,
    focusStat,
    grandTotalXp,
    targetStat,
    fatigueDelta: 0,
    dsTrustDelta,
    outcome,
    rankDelta,
  };
}

function getRouteDistanceKm(route: CourseRoute): number {
  if (Number.isFinite(route.totalDistanceKm) && route.totalDistanceKm > 0) {
    return route.totalDistanceKm;
  }
  const sectors = route.sectors;
  if (Array.isArray(sectors) && sectors.length > 0) {
    const last = sectors[sectors.length - 1];
    if (Number.isFinite(last.endKm) && last.endKm > 0) {
      return last.endKm;
    }
  }
  return 20;
}

function getRouteAscentMeters(route: CourseRoute): number {
  if (Number.isFinite(route.totalAscentMeters) && route.totalAscentMeters >= 0) {
    return Math.round(route.totalAscentMeters);
  }
  return 0;
}

/**
 * Evaluates the chosen course and ranks the entire current squad deterministically.
 * Bib numbers strictly match each rider's DS-predicted finishing spot (01, 02, ...).
 */
export function evaluateShootoutPredictions(params: {
  squad: ProRiderDefinition[];
  playerRiderId: string;
  playerFatigue?: number;
  route: CourseRoute;
  division: TourDivision;
}): ShootoutEvaluationResult {
  const { squad, playerRiderId, playerFatigue = 0, route, division } = params;
  const classification = classifyCourseArchetype(route);
  const archetype = classification.archetype;
  const distanceKm = Number(getRouteDistanceKm(route).toFixed(1));
  const ascentMeters = getRouteAscentMeters(route);

  const scored = squad.map((rider) => {
    const isPlayer = rider.id === playerRiderId;
    const courseFitScore = computeStageLeadershipScore(
      {
        id: rider.id,
        criticalPower: rider.criticalPower,
        wPrimeJoules: rider.wPrimeJoules ?? 20000,
        maxSprintPower: rider.maxSprintPower ?? Math.round(rider.criticalPower * 2.8),
        weightKg: rider.weightKg,
        cda: rider.cda,
        phenotype: rider.phenotype,
        rating: rider.rating,
        fatigue: isPlayer ? playerFatigue : 0,
      },
      archetype,
      division
    );
    return {
      rider,
      isPlayer,
      courseFitScore,
      overallRating: rider.rating ?? 0,
    };
  });

  scored.sort((a, b) => {
    if (b.courseFitScore !== a.courseFitScore) return b.courseFitScore - a.courseFitScore;
    if (b.overallRating !== a.overallRating) return b.overallRating - a.overallRating;
    const nameCmp = a.rider.name.localeCompare(b.rider.name);
    if (nameCmp !== 0) return nameCmp;
    return a.rider.id.localeCompare(b.rider.id);
  });

  const predictions: ShootoutPredictionEntry[] = scored.map((entry, idx) => {
    const predictedRank = idx + 1;
    return {
      riderId: entry.rider.id,
      riderName: entry.rider.name,
      isPlayer: entry.isPlayer,
      phenotype: entry.rider.phenotype,
      overallRating: entry.overallRating,
      courseFitScore: entry.courseFitScore,
      predictedRank,
      bib: predictedRank,
      bibLabel: formatShootoutBib(predictedRank),
    };
  });

  return {
    archetype,
    archetypeLabel: getShootoutArchetypeLabel(archetype),
    distanceKm,
    ascentMeters,
    teamSize: predictions.length,
    baseXp: calculateShootoutBaseXp(distanceKm),
    targetStat: getShootoutTargetStatForArchetype(archetype),
    predictions,
  };
}

/**
 * Constructs RiderState objects for a Team Shootout scratch race:
 * - Includes player + ALL current teammates
 * - Bib matches DS predicted finish (01 = predicted winner, 02 = 2nd, ...)
 * - Keeps authentic team jersey/helmet/accent kit colors
 * - Isolates each rider under a unique internal team key and 'rivals' raceMode
 *   so zero AI teammate cooperation, sheltering, or team tactics ever fire.
 */
export function buildShootoutRiderStates(params: {
  squad: ProRiderDefinition[];
  playerRiderId: string;
  predictions: ShootoutPredictionEntry[];
  division: TourDivision;
}): RiderState[] {
  const { squad, playerRiderId, predictions, division } = params;
  const riderById = new Map(squad.map((r) => [r.id, r]));

  return predictions.map((pred, idx) => {
    const pro = riderById.get(pred.riderId);
    if (!pro) {
      throw new Error(`Missing shootout rider definition for ${pred.riderId}`);
    }
    const isPlayer = pred.riderId === playerRiderId;
    const rider = createRiderStateFromPro(
      pro,
      isPlayer,
      pred.bib,
      0, // true scratch race start line (side-by-side grid stagger applied by engine)
      false,
      false,
      division
    );

    // Every man for himself: unique internal team key eliminates all AI teammate
    // sheltering, chase-holdback, and lead-out checks while preserving authentic kit colors.
    rider.team = `${pro.team} · ${pred.bibLabel}`;
    rider.raceMode = 'rivals';
    rider.teamRole = 'leader';
    rider.stageJob = undefined;
    rider.lane3dM = Math.round(((idx % 6) - 2.5) * 0.45 * 100) / 100;
    return rider;
  });
}

/**
 * Builds the sorted post-race Predicted vs Actual table for the Shootout debrief.
 */
export function buildShootoutDebriefRows(params: {
  predictions: ShootoutPredictionEntry[];
  finishers: Array<{
    riderId?: string;
    isPlayer?: boolean;
    rank: number;
    timeSec?: number;
  }>;
}): ShootoutDebriefRow[] {
  const { predictions, finishers } = params;
  const finById = new Map<string, { rank: number; timeSec?: number }>();
  let playerFin: { rank: number; timeSec?: number } | undefined;

  for (const f of finishers) {
    if (f.isPlayer) playerFin = { rank: f.rank, timeSec: f.timeSec };
    if (f.riderId) finById.set(f.riderId, { rank: f.rank, timeSec: f.timeSec });
  }

  const rows: ShootoutDebriefRow[] = predictions.map((p, idx) => {
    const fin = p.isPlayer
      ? playerFin ?? finById.get('player') ?? finById.get(p.riderId)
      : finById.get(p.riderId);
    const actualRank = fin?.rank ?? predictions.length + idx;
    return {
      riderId: p.riderId,
      riderName: p.riderName,
      isPlayer: p.isPlayer,
      predictedRank: p.predictedRank,
      bib: p.bib,
      bibLabel: p.bibLabel,
      actualRank,
      delta: p.predictedRank - actualRank,
      finishTimeSec: fin?.timeSec,
    };
  });

  rows.sort((a, b) => a.actualRank - b.actualRank || a.predictedRank - b.predictedRank);
  return rows;
}
