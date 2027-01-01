/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  classifyTeamTiers,
  getStandingRoleTier,
  type CareerOffSeasonNewsSummary,
  type CareerSaveState,
  type CareerSeasonSummary,
  type ContractOffer,
  type ContractOfferType,
  type TeamTier,
  type WorldRosterOverlay,
} from './careerState.ts';
import { createSeededRng } from './worldEvolution.ts';
import { calculateRiderRating } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { StageRaceTeamRole } from '../game/types.ts';

export type { ContractOffer, ContractOfferType };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const ROLE_TRUST_FLOOR: Record<StageRaceTeamRole, number> = {
  leader: 70,
  'secondary-leader': 45,
  'third-leader': 24,
  domestique: 15,
};

export function enforceRoleTrustFloor(role: StageRaceTeamRole, trust: number): number {
  return clamp(Math.max(Math.round(trust), ROLE_TRUST_FLOOR[role]), 0, 100);
}

function matchesPhenotype(a: string, b: string): boolean {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return la === lb || la.includes(lb) || lb.includes(la);
}

function makeOfferId(team: string, type: ContractOfferType, year: number): string {
  const slug = team
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `offer-${year}-${type}-${slug}`;
}

function getBestPhenotypeRatingOnTeam(
  riders: ReadonlyArray<ProRiderDefinition>,
  phenotype: string,
  excludeRiderId: string
): number | null {
  let best: number | null = null;
  for (const r of riders) {
    if (r.id === excludeRiderId) continue;
    if (!matchesPhenotype(r.phenotype, phenotype)) continue;
    const rating =
      typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
        ? r.rating
        : calculateRiderRating(r).rating;
    if (best === null || rating > best) {
      best = rating;
    }
  }
  return best;
}

function resolveResignRole(
  careerState: CareerSaveState,
  seasonSummary: CareerSeasonSummary,
  nextDsTrust: number
): StageRaceTeamRole {
  const standing = getStandingRoleTier(nextDsTrust);
  if (
    standing === 'leader' ||
    seasonSummary.wins >= 2 ||
    seasonSummary.uciPoints >= 450
  ) {
    return 'leader';
  }
  if (
    standing === 'secondary-leader' ||
    seasonSummary.wins >= 1 ||
    seasonSummary.podiums >= 2 ||
    seasonSummary.uciPoints >= 200
  ) {
    return 'secondary-leader';
  }
  if (careerState.dsTrust >= 30 || seasonSummary.endRating >= 73) {
    return 'third-leader';
  }
  return 'domestique';
}

export function generateOffSeasonOffers(
  careerState: CareerSaveState,
  nextSeasonRoster: ReadonlyArray<ProRiderDefinition>,
  seasonSummary: CareerSeasonSummary,
  seed: number
): ContractOffer[] {
  const rng = createSeededRng(seed);
  const nextYear = seasonSummary.seasonYear + 1;
  const tierMap = classifyTeamTiers(nextSeasonRoster, careerState.division);

  const ridersByTeam = new Map<string, ProRiderDefinition[]>();
  for (const r of nextSeasonRoster) {
    const list = ridersByTeam.get(r.team);
    if (list) list.push(r);
    else ridersByTeam.set(r.team, [r]);
  }

  const offers: ContractOffer[] = [];
  const usedTeams = new Set<string>();

  const pushOffer = (offer: ContractOffer) => {
    if (usedTeams.has(offer.team)) return;
    usedTeams.add(offer.team);
    offers.push(offer);
  };

  // 1. Re-sign offer from currentTeam (unless DS Trust collapsed below 10)
  const currentInfo = tierMap[careerState.currentTeam] ?? {
    tier: careerState.currentTeamTier,
    avgRating: seasonSummary.endRating,
    aeroBonus: careerState.playerStats.teamAeroBonus,
  };
  if (careerState.dsTrust >= 10) {
    const baseNextTrust = clamp(careerState.dsTrust + 5, 0, 100);
    const promisedRole = resolveResignRole(careerState, seasonSummary, baseNextTrust);
    const nextTrust = enforceRoleTrustFloor(promisedRole, baseNextTrust);
    pushOffer({
      id: makeOfferId(careerState.currentTeam, 'resign', nextYear),
      team: careerState.currentTeam,
      teamTier: currentInfo.tier,
      aeroBonus: currentInfo.aeroBonus,
      offerType: 'resign',
      promisedRole,
      startingDsTrust: nextTrust,
      years: nextTrust >= 50 || seasonSummary.wins >= 1 ? 2 : 1,
      pitch: `Stay loyal to ${careerState.currentTeam} as ${promisedRole} with +5 DS Trust continuity.`,
    });
  }

  // 2. Step-Up offer (stronger tier + upgraded aeroBonus, starting lower in hierarchy)
  const currentTier = currentInfo.tier;
  const canStepUpTier1 =
    (currentTier === 2 &&
      (seasonSummary.endRating >= 78 ||
        seasonSummary.endReputation >= 55 ||
        seasonSummary.wins >= 2 ||
        seasonSummary.uciPoints >= 400)) ||
    (currentTier === 3 &&
      seasonSummary.endRating >= 77 &&
      (seasonSummary.endReputation >= 45 || seasonSummary.wins >= 2));

  const canStepUpTier2 =
    currentTier === 3 &&
    (seasonSummary.endRating >= 72 ||
      seasonSummary.endReputation >= 25 ||
      seasonSummary.wins >= 1 ||
      seasonSummary.uciPoints >= 150);

  const desiredStepUpTiers: TeamTier[] = [];
  if (canStepUpTier1) desiredStepUpTiers.push(1);
  if (canStepUpTier2) desiredStepUpTiers.push(2);

  for (const targetTier of desiredStepUpTiers) {
    const candidates = Object.entries(tierMap)
      .filter(([team, info]) => !usedTeams.has(team) && info.tier === targetTier)
      .sort((a, b) => b[1].avgRating - a[1].avgRating);
    if (candidates.length === 0) continue;

    const pickIdx = Math.floor(rng() * Math.min(candidates.length, 4));
    const [team, info] = candidates[pickIdx];
    const promisedRole: StageRaceTeamRole =
      seasonSummary.endRating >= 80 && targetTier === 2
        ? 'secondary-leader'
        : seasonSummary.endRating >= 80
          ? 'third-leader'
          : 'domestique';
    const startingDsTrust = enforceRoleTrustFloor(
      promisedRole,
      20 + Math.floor(rng() * 16)
    );
    const aeroLabel = info.aeroBonus > 0 ? `-${info.aeroBonus.toFixed(3)} m² team aero` : 'standard aero';

    pushOffer({
      id: makeOfferId(team, 'step-up', nextYear),
      team,
      teamTier: info.tier,
      aeroBonus: info.aeroBonus,
      offerType: 'step-up',
      promisedRole,
      startingDsTrust,
      years: 2,
      pitch: `Step up to Tier ${info.tier} (${aeroLabel}) and earn your stripes from ${promisedRole}.`,
    });
    break; // One flagship step-up offer keeps the 3-way dilemma crisp
  }

  // 3. Roster-Gap Leadership offer (same or adjacent tier needing player's phenotype)
  const gapTierPriority: TeamTier[] =
    currentTier === 3 ? [2, 3, 1] : currentTier === 2 ? [2, 1, 3] : [1, 2];

  const gapCandidates: Array<{
    team: string;
    tier: TeamTier;
    aeroBonus: number;
    gap: number;
    avgRating: number;
    missingPhenotype: boolean;
  }> = [];

  for (const [team, info] of Object.entries(tierMap)) {
    if (usedTeams.has(team)) continue;
    if (!gapTierPriority.includes(info.tier)) continue;

    const teamRiders = ridersByTeam.get(team) ?? [];
    const bestMatch = getBestPhenotypeRatingOnTeam(
      teamRiders,
      careerState.phenotype,
      careerState.playerRiderId
    );
    const missingPhenotype = bestMatch === null;
    const gap = bestMatch === null ? 6 : seasonSummary.endRating - bestMatch;

    if (gap > -0.5) {
      gapCandidates.push({
        team,
        tier: info.tier,
        aeroBonus: info.aeroBonus,
        gap,
        avgRating: info.avgRating,
        missingPhenotype,
      });
    }
  }

  gapCandidates.sort((a, b) => {
    const tierRankA = gapTierPriority.indexOf(a.tier);
    const tierRankB = gapTierPriority.indexOf(b.tier);
    if (tierRankA !== tierRankB) return tierRankA - tierRankB;
    if (b.gap !== a.gap) return b.gap - a.gap;
    return b.avgRating - a.avgRating;
  });

  if (gapCandidates.length > 0) {
    const pick = gapCandidates[0];
    const promisedRole: StageRaceTeamRole =
      pick.gap >= 3 || pick.missingPhenotype || seasonSummary.endRating >= 78
        ? 'leader'
        : 'secondary-leader';
    const rawTrust =
      promisedRole === 'leader'
        ? 70 + Math.floor(rng() * 6)
        : 50 + Math.floor(rng() * 16);
    const startingDsTrust = enforceRoleTrustFloor(promisedRole, rawTrust);

    pushOffer({
      id: makeOfferId(pick.team, 'roster-gap-leader', nextYear),
      team: pick.team,
      teamTier: pick.tier,
      aeroBonus: pick.aeroBonus,
      offerType: 'roster-gap-leader',
      promisedRole,
      startingDsTrust,
      years: 2,
      pitch: pick.missingPhenotype
        ? `${pick.team} lacks a marquee ${careerState.phenotype} — step straight into ${promisedRole}.`
        : `Lead ${pick.team}'s ${careerState.phenotype} unit as ${promisedRole} immediately.`,
    });
  }

  // 4. Lateral offers to bring the slate to 4-5 total unique teams
  const targetTotalOffers = 4 + (rng() < 0.4 ? 1 : 0); // 4 or 5
  const lateralTiers: TeamTier[] =
    currentTier === 3 ? [3, 2] : currentTier === 2 ? [2, 3, 1] : [1, 2];

  const lateralPool = Object.entries(tierMap)
    .filter(([team, info]) => !usedTeams.has(team) && lateralTiers.includes(info.tier))
    .sort((a, b) => {
      const distA = Math.abs(a[1].tier - currentTier);
      const distB = Math.abs(b[1].tier - currentTier);
      if (distA !== distB) return distA - distB;
      return Math.abs(a[1].avgRating - currentInfo.avgRating) -
        Math.abs(b[1].avgRating - currentInfo.avgRating);
    });

  for (const [team, info] of lateralPool) {
    if (offers.length >= targetTotalOffers) break;
    const role: StageRaceTeamRole =
      seasonSummary.endRating >= info.avgRating + 3
        ? 'secondary-leader'
        : seasonSummary.endRating >= info.avgRating - 1
          ? 'third-leader'
          : 'domestique';
    const rawTrust =
      role === 'secondary-leader'
        ? 45 + Math.floor(rng() * 11)
        : role === 'third-leader'
          ? 35 + Math.floor(rng() * 11)
          : 25 + Math.floor(rng() * 11);
    const trust = enforceRoleTrustFloor(role, rawTrust);

    pushOffer({
      id: makeOfferId(team, 'lateral', nextYear),
      team,
      teamTier: info.tier,
      aeroBonus: info.aeroBonus,
      offerType: 'lateral',
      promisedRole: role,
      startingDsTrust: trust,
      years: rng() < 0.5 ? 1 : 2,
      pitch: `Fresh start at Tier ${info.tier} ${team} with a ${role} opportunity.`,
    });
  }

  return offers.slice(0, 5);
}

export function acceptContractOffer(
  careerState: CareerSaveState,
  offer: ContractOffer,
  nextSeasonYear: number,
  nextOverlay: WorldRosterOverlay
): CareerSaveState {
  const nextAge = careerState.age + 1;
  const activeJerseys = careerState.activeJerseys.filter(
    (j) => j.expiresAfterSeasonYear >= nextSeasonYear
  );

  return {
    ...careerState,
    seasonYear: nextSeasonYear,
    age: nextAge,
    hallOfFameEligible: careerState.hallOfFameEligible || nextAge >= 33,
    currentTeam: offer.team,
    currentTeamTier: offer.teamTier,
    contractYearsRemaining: offer.years,
    dsTrust: clamp(Math.round(offer.startingDsTrust), 0, 100),
    playerStats: {
      ...careerState.playerStats,
      teamAeroBonus: offer.aeroBonus,
    },
    playerFatigue: 0,
    activeJerseys,
    worldRosterOverlay: nextOverlay,
    activeSeasonState: null,
    activeCareerMidRace: null,
    activeCareerStageRace: null,
    schedule: [],
    pendingContractOffers: null,
  };
}

export function buildContractWindowSummary(
  nextSeasonYear: number,
  seasonSummary: CareerSeasonSummary,
  offers: ReadonlyArray<ContractOffer>
): CareerOffSeasonNewsSummary {
  const offerTeams = offers.map((o) => o.team);
  const headlines: string[] = [
    `${seasonSummary.seasonYear} season: ${seasonSummary.team} · ${seasonSummary.endRating.toFixed(1)}★ · ${seasonSummary.wins}W · ${seasonSummary.podiums} podiums · ${seasonSummary.uciPoints} UCI pts.`,
  ];

  if (offerTeams.length > 0) {
    headlines.push(
      `Offers on the table (${offerTeams.length}): ${offerTeams.join(', ')}.`
    );
  } else {
    headlines.push('No external contract offers generated for this window.');
  }

  headlines.push(
    'Pro peloton stays synced to the live base database (no AI transfers, retirements, or rating drift).'
  );

  return {
    seasonYear: nextSeasonYear,
    retiredCount: 0,
    regensCount: 0,
    transfersCount: 0,
    offerCount: offers.length,
    mode: 'contracts-only',
    headlines,
  };
}
