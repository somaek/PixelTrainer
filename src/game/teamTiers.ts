/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  getDefaultTeamSizeForDivision,
  type TourDivision,
} from './types.ts';
import { isStandardCalendarExcludedCategory, type UciRaceCategory } from './uciCategories.ts';

export type TeamTier = 1 | 2 | 3;

export const TEAM_TIER_AERO_BONUS: Record<TeamTier, number> = {
  1: 0.008,
  2: 0.004,
  3: 0.0,
};

export interface TeamTierInfo {
  tier: TeamTier;
  /** Top-N race-squad average rating (primary team strength metric). */
  avgRating: number;
  /** Average rating across every rider on the team roster (secondary depth metric). */
  fullRosterAvgRating?: number;
  /** Number of riders included in the Top-N slice (min(topN, teamRosterSize)). */
  topNRidersCount?: number;
  aeroBonus: number;
}

export interface TeamTierRiderLike {
  team?: string;
  rating?: number;
}

export interface ClassifyTeamTiersOptions {
  division?: TourDivision;
  topN?: number;
}

/**
 * Classifies every team in a roster into UCI-style divisions based on its Top-N race-squad
 * average rider rating (matching the division's default race lineup size, e.g. Top 4 Men / Women),
 * using full-roster average depth as a tiebreaker:
 * - Tier 1 (top 25%): WorldTeam (WT)
 * - Tier 2 (next 45%): ProTeam (PRO)
 * - Tier 3 (bottom 30%): Continental (CT)
 *
 * Matches Career Mode's division thresholds so Single Race, Stage Race, Season Mode,
 * and Career Mode share a single canonical team tier hierarchy.
 */
export function classifyTeamTiersFromRatings(
  roster: ReadonlyArray<TeamTierRiderLike>,
  fallbackRatingFn?: (rider: TeamTierRiderLike) => number,
  options?: ClassifyTeamTiersOptions
): Record<string, TeamTierInfo> {
  const squadTopN = Math.max(
    1,
    Math.round(options?.topN ?? getDefaultTeamSizeForDivision(options?.division ?? 'mens'))
  );
  const byTeam = new Map<string, number[]>();

  for (const rider of roster) {
    if (!rider.team) continue;
    const rating =
      typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0
        ? rider.rating
        : fallbackRatingFn
          ? fallbackRatingFn(rider)
          : 70;
    const list = byTeam.get(rider.team);
    if (list) list.push(rating);
    else byTeam.set(rider.team, [rating]);
  }

  const ranked = Array.from(byTeam.entries())
    .map(([team, ratings]) => {
      const sortedDesc = [...ratings].sort((a, b) => b - a);
      const topSlice = sortedDesc.slice(0, squadTopN);
      const topSum = topSlice.reduce((sum, r) => sum + r, 0);
      const fullSum = ratings.reduce((sum, r) => sum + r, 0);
      return {
        team,
        avgRating:
          Math.round((topSum / Math.max(1, topSlice.length)) * 10) / 10,
        fullRosterAvgRating:
          Math.round((fullSum / Math.max(1, ratings.length)) * 10) / 10,
        topNRidersCount: topSlice.length,
      };
    })
    .sort((a, b) => {
      if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
      if (b.fullRosterAvgRating !== a.fullRosterAvgRating) {
        return b.fullRosterAvgRating - a.fullRosterAvgRating;
      }
      return a.team.localeCompare(b.team);
    });

  const totalTeams = ranked.length;
  const tier1Cutoff = Math.max(1, Math.round(totalTeams * 0.25));
  const tier2Cutoff = Math.max(tier1Cutoff + 1, Math.round(totalTeams * 0.70));

  const result: Record<string, TeamTierInfo> = {};
  ranked.forEach((entry, idx) => {
    const tier: TeamTier =
      idx < tier1Cutoff ? 1 : idx < tier2Cutoff ? 2 : 3;
    result[entry.team] = {
      tier,
      avgRating: entry.avgRating,
      fullRosterAvgRating: entry.fullRosterAvgRating,
      topNRidersCount: entry.topNRidersCount,
      aeroBonus: TEAM_TIER_AERO_BONUS[tier],
    };
  });

  return result;
}

export function getTeamTierLabel(tier: TeamTier): string {
  if (tier === 1) return 'WorldTeam';
  if (tier === 2) return 'ProTeam';
  return 'Continental';
}

export function getTeamTierShortTag(tier: TeamTier): string {
  if (tier === 1) return 'WT';
  if (tier === 2) return 'PRO';
  return 'CT';
}

/**
 * Returns true when a team is a clear underdog relative to the race's UCI tier
 * (e.g., a Continental squad in a WorldTour/ProSeries race, or a ProTeam in a WorldTour race
 * without an elite GC/Classics contender on the startlist).
 */
export function isUnderdogTeamForRace(
  teamTier: TeamTier | undefined,
  uciCategory: UciRaceCategory | undefined,
  bestSquadRiderRating?: number
): boolean {
  if (!teamTier || !uciCategory || isStandardCalendarExcludedCategory(uciCategory)) return false;
  // If the team actually brought a superstar (>=83 rating), let them race as contenders
  if (typeof bestSquadRiderRating === 'number' && bestSquadRiderRating >= 83) {
    return false;
  }
  if (uciCategory === 'worldtour') {
    return teamTier === 3 || (teamTier === 2 && (bestSquadRiderRating ?? 0) < 81);
  }
  if (uciCategory === 'proseries') {
    return teamTier === 3 && (bestSquadRiderRating ?? 0) < 79;
  }
  return false;
}

/**
 * Canonical rider rating ceilings by UCI race tier and division.
 * Riders rated at or above the ceiling stay protected for higher-tier races
 * (e.g., WorldTour superstars like Pogačar/MVDP/Vollering do not drop into .Pro or .1).
 *
 * - Men's:   .Pro < 84, .1 < 78
 * - Women's: .Pro < 86, .1 < 81
 */
export const UCI_RIDER_RATING_CEILINGS: Record<
  'mens' | 'womens',
  { proseries: number; class1: number }
> = {
  mens: { proseries: 84, class1: 78 },
  womens: { proseries: 86, class1: 81 },
};

export function getUciRiderRatingCeiling(
  uciCategory: UciRaceCategory | undefined,
  division: 'mens' | 'womens' = 'mens'
): number | null {
  if (!uciCategory) return null;
  if (uciCategory === 'proseries') return UCI_RIDER_RATING_CEILINGS[division].proseries;
  if (uciCategory === 'class1') return UCI_RIDER_RATING_CEILINGS[division].class1;
  return null;
}

export interface UciRatingCeilingResult<T> {
  eligible: T[];
  excludedByCeiling: T[];
  pulledBack: T[];
  ceiling: number | null;
}

/**
 * Splits a team's rider pool using the canonical UCI rating ceiling for the race tier.
 * Applies across all team tiers (so Tier 2 superstars like MVDP/Reusser also respect the cap).
 * If excluding riders above the ceiling leaves fewer than `squadSize` eligible riders,
 * backfills using the LOWEST-rated excluded riders first so marquee stars stay protected.
 */
export function applyUciRatingCeilingToPool<T>(
  pool: ReadonlyArray<T>,
  params: {
    uciCategory: UciRaceCategory | undefined;
    division?: 'mens' | 'womens';
    getRating: (item: T) => number;
    getId?: (item: T) => string;
    squadSize?: number;
    preferredRiderId?: string;
    allowBackfill?: boolean;
  }
): UciRatingCeilingResult<T> {
  const {
    uciCategory,
    division = 'mens',
    getRating,
    getId,
    squadSize = 0,
    preferredRiderId,
    allowBackfill = true,
  } = params;

  const ceiling = getUciRiderRatingCeiling(uciCategory, division);
  if (ceiling === null) {
    return {
      eligible: [...pool],
      excludedByCeiling: [],
      pulledBack: [],
      ceiling: null,
    };
  }

  const eligible: T[] = [];
  const excludedByCeiling: T[] = [];

  for (const item of pool) {
    const isPreferred = Boolean(preferredRiderId && getId && getId(item) === preferredRiderId);
    if (!isPreferred && getRating(item) >= ceiling) {
      excludedByCeiling.push(item);
    } else {
      eligible.push(item);
    }
  }

  const pulledBack: T[] = [];
  if (allowBackfill && squadSize > 0 && eligible.length < squadSize && excludedByCeiling.length > 0) {
    // Lowest-rated excluded riders fill the gap first so top superstars stay protected
    excludedByCeiling.sort((a, b) => getRating(a) - getRating(b));
    const needed = Math.min(squadSize - eligible.length, excludedByCeiling.length);
    const backfilled = excludedByCeiling.splice(0, needed);
    pulledBack.push(...backfilled);
    eligible.push(...backfilled);
  }

  return { eligible, excludedByCeiling, pulledBack, ceiling };
}

export interface StartlistTeamCandidate<T = unknown> {
  teamName: string;
  tier: TeamTier;
  avgRating: number;
  payload: T;
}

/**
 * Selects rival teams for a race startlist according to real-world UCI invitation rules:
 * - WorldTour (1.UWT / 2.UWT): All WorldTeams first, then highest-rated ProTeam wildcards, then Continental fallback.
 * - ProSeries (1.Pro / 2.Pro): Realistic mix (~40% WorldTeams, ~45% ProTeams, ~15% Continental).
 * - Class 1 (1.1 / 2.1): Primarily ProTeams (~45%) and Continental squads (~35%), plus ~20% WorldTeam dev squads.
 * - Exhibition / unspecified: Purely top-rated teams.
 */
export function selectStartlistTeamsByUciCategory<T>(
  candidates: ReadonlyArray<StartlistTeamCandidate<T>>,
  uciCategory: UciRaceCategory | undefined,
  limit: number
): StartlistTeamCandidate<T>[] {
  if (limit <= 0 || candidates.length === 0) return [];
  const cap = Math.min(limit, candidates.length);

  const sortByStrength = (list: StartlistTeamCandidate<T>[]) =>
    [...list].sort((a, b) => {
      if (Math.abs(b.avgRating - a.avgRating) > 0.001) return b.avgRating - a.avgRating;
      return a.teamName.localeCompare(b.teamName);
    });

  if (!uciCategory || isStandardCalendarExcludedCategory(uciCategory)) {
    return sortByStrength([...candidates]).slice(0, cap);
  }

  const tier1 = sortByStrength(candidates.filter((c) => c.tier === 1));
  const tier2 = sortByStrength(candidates.filter((c) => c.tier === 2));
  const tier3 = sortByStrength(candidates.filter((c) => c.tier === 3));

  if (uciCategory === 'worldtour') {
    return [...tier1, ...tier2, ...tier3].slice(0, cap);
  }

  // Target quotas for ProSeries and Class 1
  const quotas: Record<TeamTier, number> =
    uciCategory === 'proseries'
      ? {
          1: Math.min(tier1.length, Math.max(1, Math.round(cap * 0.40))),
          2: Math.min(tier2.length, Math.max(1, Math.round(cap * 0.45))),
          3: Math.min(tier3.length, Math.max(0, cap - Math.round(cap * 0.40) - Math.round(cap * 0.45))),
        }
      : {
          // Class 1 (1.1 / 2.1): Mostly ProTeams + Continental + a few WT dev squads
          1: Math.min(tier1.length, Math.max(0, Math.round(cap * 0.20))),
          2: Math.min(tier2.length, Math.max(1, Math.round(cap * 0.45))),
          3: Math.min(tier3.length, Math.max(1, cap - Math.round(cap * 0.20) - Math.round(cap * 0.45))),
        };

  const chosen: StartlistTeamCandidate<T>[] = [];
  const chosenSet = new Set<string>();

  const take = (pool: StartlistTeamCandidate<T>[], count: number) => {
    let taken = 0;
    for (const item of pool) {
      if (taken >= count || chosen.length >= cap) break;
      if (chosenSet.has(item.teamName)) continue;
      chosen.push(item);
      chosenSet.add(item.teamName);
      taken += 1;
    }
  };

  if (uciCategory === 'proseries') {
    take(tier1, quotas[1]);
    take(tier2, quotas[2]);
    take(tier3, quotas[3]);
    // Backfill preference: ProTeams -> WorldTeams -> Continental
    take(tier2, cap);
    take(tier1, cap);
    take(tier3, cap);
  } else {
    // Class 1: prioritize ProTeams and Continental first, then a handful of WT dev squads
    take(tier2, quotas[2]);
    take(tier3, quotas[3]);
    take(tier1, quotas[1]);
    // Backfill preference: ProTeams -> Continental -> WorldTeams
    take(tier2, cap);
    take(tier3, cap);
    take(tier1, cap);
  }

  return chosen.slice(0, cap);
}
