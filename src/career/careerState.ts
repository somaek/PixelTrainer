/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  computeCareerRiderRating,
  getEffectiveCda,
  PERSONAL_CDA_FLOOR,
  toProRiderStatsPatch,
  toTourDivision,
  type Division,
  type DsGrade,
  type RiderProgressionStats,
  type StatKey,
} from './careerProgression.ts';
import { calculateCompoundScore, calculateRiderRating } from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { SeasonSaveData, StageRaceSaveData, StageRaceTeamRole } from '../game/types.ts';

export type SeasonState = SeasonSaveData;

export type CareerOriginTier =
  | 'continental_neopro'
  | 'worldtour_prospect'
  | 'established_pro';

export type TeamTier = 1 | 2 | 3;

export const TEAM_TIER_AERO_BONUS: Record<TeamTier, number> = {
  1: 0.008,
  2: 0.004,
  3: 0.0,
};

export interface TeamTierInfo {
  tier: TeamTier;
  avgRating: number;
  aeroBonus: number;
}

export interface RiderRosterDelta {
  age?: number;
  criticalPower?: number;
  wPrimeJoules?: number;
  maxSprintPower?: number;
  weightKg?: number;
  cda?: number;
  team?: string;
  retired?: boolean;
}

export interface WorldRosterOverlay {
  seasonYear: number;
  deltas: Record<string, RiderRosterDelta>;
  regens: ProRiderDefinition[];
}

export interface CareerChampionshipJersey {
  type: 'national' | 'world';
  nationality: string;
  earnedSeasonYear: number;
  expiresAfterSeasonYear: number;
}

export interface CareerScheduleItem {
  eventId: string;
  eventName: string;
  kind: 'season' | 'nationals' | 'worlds';
  tier: 1 | 2;
  stageCount: number;
  mandatoryByDs: boolean;
  nominated: boolean;
  inviteEligible: boolean;
  playerDecision: 'pending' | 'enter' | 'skip' | 'not-selected';
  status: 'upcoming' | 'completed' | 'fast-simmed';
  assignedRole: StageRaceTeamRole;
  trainingSessionsUsedInBlock: number;
  reconBuffActive: boolean;
}

export interface CareerSeasonSummary {
  seasonYear: number;
  team: string;
  teamTier: TeamTier;
  endRating: number;
  uciPoints: number;
  wins: number;
  podiums: number;
  jerseyWins: string[];
  endDsTrust: number;
  endReputation: number;
}

export type ContractOfferType =
  | 'resign'
  | 'step-up'
  | 'roster-gap-leader'
  | 'lateral';

export interface ContractOffer {
  id: string;
  team: string;
  teamTier: TeamTier;
  aeroBonus: number;
  offerType: ContractOfferType;
  promisedRole: StageRaceTeamRole;
  startingDsTrust: number;
  years: 1 | 2;
  pitch: string;
}

export interface CareerOffSeasonNewsSummary {
  seasonYear: number;
  retiredCount: number;
  regensCount: number;
  transfersCount: number;
  headlines: string[];
}

export interface CareerStageDebriefEntry {
  stageNumber: number;
  stageName: string;
  finishRank: number;
  dsGrade: DsGrade;
  compliancePct: number;
  xpEarned: number;
  specificXp: number;
  flexXp: number;
  targetStat: StatKey;
  dsTrustDelta: number;
  reputationDelta: number;
  fatigueAfterStage: number;
  overnightFatigueRecovery: number;
  isRestDay: boolean;
  overnightGlycogenPct: number; // 80..100
  debriefNotes: string[];
}

export interface CareerActiveStageRaceState {
  eventId: string;
  eventName: string;
  stageIndex: number; // 0-based index of next stage to ride (0..totalStages)
  totalStages: number;
  assignedRole: StageRaceTeamRole;
  reconBuffActive: boolean;
  competitionMultiplier: 1 | 1.5 | 2 | 4;
  preRaceRatingRank: number;
  fieldSize: number;
  expectedRank: number;
  stageRaceSave: StageRaceSaveData;
  accumulatedXp: number;
  accumulatedTrustDelta: number;
  accumulatedRepDelta: number;
  stageDebriefs: CareerStageDebriefEntry[];
  overnightGlycogenPct: number; // 80..100
}

export interface CareerSaveState {
  version: 1;
  slotId: string;
  division: Division;
  seasonYear: number;
  playerRiderId: string;
  playerName: string;
  nationality: string;
  phenotype: ProRiderDefinition['phenotype'];
  age: number;
  originTier: CareerOriginTier;
  currentTeam: string;
  currentTeamTier: TeamTier;
  contractYearsRemaining: number;
  dsTrust: number;
  reputation: number;
  xpBank: number;
  specificXpPools: Record<StatKey, number>;
  trainingFocus: StatKey;
  playerStats: RiderProgressionStats;
  playerFatigue: number;
  activeJerseys: CareerChampionshipJersey[];
  worldRosterOverlay: WorldRosterOverlay;
  activeSeasonState: SeasonState | null;
  activeCareerStageRace?: CareerActiveStageRaceState | null;
  schedule: CareerScheduleItem[];
  careerHistory: CareerSeasonSummary[];
  pendingContractOffers: ContractOffer[] | null;
  hallOfFameEligible: boolean;
  retired: boolean;
  updatedAt?: number;
  lastOffSeasonNews?: CareerOffSeasonNewsSummary | null;
}

export interface CreateNewCareerInput {
  slotId: string;
  division: Division;
  playerName: string;
  nationality: string;
  phenotype: ProRiderDefinition['phenotype'];
  originTier: CareerOriginTier;
  heightCm: number;
  weightKg: number;
  baseRoster: ProRiderDefinition[];
  startingTeam?: string;
  startYear?: number;
}

export type PlayerRosterProjection = Pick<
  CareerSaveState,
  | 'playerRiderId'
  | 'playerName'
  | 'nationality'
  | 'phenotype'
  | 'age'
  | 'currentTeam'
  | 'playerStats'
>;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * Deterministic Mulberry32 PRNG for reproducible world evolution, fast-sim, and contracts.
 */
export function createSeededRng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Detects rosters where >80% of riders share the exact same age (e.g. Women's CSV all at 26)
 * and deterministically seeds a realistic bell-curved 19-34 age distribution into overlay deltas.
 */
export function seedUniformRosterAgesIfNeeded(
  baseRoster: ReadonlyArray<ProRiderDefinition>,
  seed: number
): Record<string, RiderRosterDelta> {
  if (baseRoster.length === 0) return {};

  const freq = new Map<number, number>();
  let maxFreq = 0;
  for (const rider of baseRoster) {
    const next = (freq.get(rider.age) ?? 0) + 1;
    freq.set(rider.age, next);
    if (next > maxFreq) maxFreq = next;
  }

  if (maxFreq / baseRoster.length <= 0.8) {
    return {};
  }

  const rng = createSeededRng(seed);
  const deltas: Record<string, RiderRosterDelta> = {};

  for (const rider of baseRoster) {
    const u = (rng() + rng() + rng()) / 3; // Irwin-Hall(3) bell curve on [0, 1]
    const rating =
      typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0
        ? rider.rating
        : 70;
    const normRating = clamp((rating - 64) / 24, 0, 1);
    const center = 24.5 + normRating * 2.0;
    const seededAge = Math.round(clamp(center + (u - 0.5) * 21, 19, 34));
    if (seededAge !== rider.age) {
      deltas[rider.id] = { age: seededAge };
    }
  }

  return deltas;
}

export function getTeamAeroBonusForTier(tier: TeamTier): number {
  return TEAM_TIER_AERO_BONUS[tier];
}

export function getStandingRoleTier(dsTrust: number): StageRaceTeamRole {
  if (dsTrust >= 70) return 'leader';
  if (dsTrust >= 40) return 'secondary-leader';
  return 'domestique';
}

export function classifyTeamTiers(
  roster: ReadonlyArray<ProRiderDefinition>
): Record<string, TeamTierInfo> {
  const byTeam = new Map<string, number[]>();

  for (const rider of roster) {
    if (!rider.team) continue;
    const rating =
      typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0
        ? rider.rating
        : calculateRiderRating(rider).rating;
    const list = byTeam.get(rider.team);
    if (list) list.push(rating);
    else byTeam.set(rider.team, [rating]);
  }

  const ranked = Array.from(byTeam.entries())
    .map(([team, ratings]) => ({
      team,
      avgRating:
        Math.round(
          (ratings.reduce((sum, r) => sum + r, 0) / Math.max(1, ratings.length)) * 10
        ) / 10,
    }))
    .sort((a, b) => {
      if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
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
      aeroBonus: TEAM_TIER_AERO_BONUS[tier],
    };
  });

  return result;
}

function getOriginConfig(
  originTier: CareerOriginTier,
  division: Division
): {
  targetRating: number;
  startingDsTrust: number;
  startingReputation: number;
  startingAge: number;
  defaultTeamTier: TeamTier;
  cdaOffset: number;
  sprintFactor: number;
} {
  const isWomen = division === 'women';
  switch (originTier) {
    case 'continental_neopro':
      return {
        targetRating: isWomen ? 66.2 : 67.6,
        startingDsTrust: 15,
        startingReputation: 5,
        startingAge: 20,
        defaultTeamTier: 3,
        cdaOffset: 0.0,
        sprintFactor: 0.94,
      };
    case 'worldtour_prospect':
      return {
        targetRating: isWomen ? 74.5 : 74.6,
        startingDsTrust: 35,
        startingReputation: 20,
        startingAge: 22,
        defaultTeamTier: 2,
        cdaOffset: -0.003,
        sprintFactor: 1.0,
      };
    case 'established_pro':
      return {
        targetRating: isWomen ? 81.0 : 81.2,
        startingDsTrust: 60,
        startingReputation: 45,
        startingAge: 26,
        defaultTeamTier: 2,
        cdaOffset: -0.006,
        sprintFactor: 1.06,
      };
  }
}

function resolvePhenotypeProfile(
  phenotype: string,
  division: Division
): {
  basePersonalCda: number;
  wPrimePerKg: number;
  sprintPerKg: number;
  defaultTrainingFocus: StatKey;
} {
  const lower = phenotype.toLowerCase();
  const isWomen = division === 'women';

  if (lower.includes('sprinter')) {
    return {
      basePersonalCda: 0.289,
      wPrimePerKg: isWomen ? 285 : 320,
      sprintPerKg: isWomen ? 16.2 : 18.8,
      defaultTrainingFocus: 'maxSprintPower',
    };
  }
  if (lower.includes('puncheur')) {
    return {
      basePersonalCda: 0.287,
      wPrimePerKg: isWomen ? 280 : 315,
      sprintPerKg: isWomen ? 14.8 : 17.0,
      defaultTrainingFocus: 'wPrimeJoules',
    };
  }
  if (lower.includes('climber')) {
    return {
      basePersonalCda: 0.288,
      wPrimePerKg: isWomen ? 245 : 270,
      sprintPerKg: isWomen ? 12.6 : 14.4,
      defaultTrainingFocus: 'criticalPower',
    };
  }
  if (lower.includes('rouleur') || lower.includes('time trialist')) {
    return {
      basePersonalCda: 0.281,
      wPrimePerKg: isWomen ? 255 : 285,
      sprintPerKg: isWomen ? 13.8 : 15.8,
      defaultTrainingFocus: 'personalCda',
    };
  }
  return {
    basePersonalCda: 0.286,
    wPrimePerKg: isWomen ? 260 : 290,
    sprintPerKg: isWomen ? 14.0 : 16.0,
    defaultTrainingFocus: 'criticalPower',
  };
}

function pickDefaultTeamForTier(
  tierMap: Record<string, TeamTierInfo>,
  preferredTier: TeamTier
): { team: string; info: TeamTierInfo } {
  const entries = Object.entries(tierMap);
  if (entries.length === 0) {
    return {
      team: 'Chasse Patate Continental',
      info: {
        tier: preferredTier,
        avgRating: 70,
        aeroBonus: TEAM_TIER_AERO_BONUS[preferredTier],
      },
    };
  }

  const matching = entries
    .filter(([, info]) => info.tier === preferredTier)
    .sort((a, b) => b[1].avgRating - a[1].avgRating);

  if (matching.length > 0) {
    // Pick the median team in the target tier for a balanced starting squad
    const [team, info] = matching[Math.floor(matching.length / 2)];
    return { team, info };
  }

  const [fallbackTeam, fallbackInfo] = entries[entries.length - 1];
  return { team: fallbackTeam, info: fallbackInfo };
}

export function createNewCareer(input: CreateNewCareerInput): CareerSaveState {
  const seasonYear = input.startYear ?? 2026;
  const originCfg = getOriginConfig(input.originTier, input.division);
  const phenoProfile = resolvePhenotypeProfile(input.phenotype, input.division);
  const tierMap = classifyTeamTiers(input.baseRoster);

  let currentTeam: string;
  let teamInfo: TeamTierInfo;

  if (input.startingTeam && tierMap[input.startingTeam]) {
    currentTeam = input.startingTeam;
    teamInfo = tierMap[input.startingTeam];
  } else if (input.startingTeam) {
    currentTeam = input.startingTeam;
    teamInfo = {
      tier: originCfg.defaultTeamTier,
      avgRating: originCfg.targetRating,
      aeroBonus: TEAM_TIER_AERO_BONUS[originCfg.defaultTeamTier],
    };
  } else {
    const picked = pickDefaultTeamForTier(tierMap, originCfg.defaultTeamTier);
    currentTeam = picked.team;
    teamInfo = picked.info;
  }

  const weightKg = Number(clamp(input.weightKg, 42, 105).toFixed(1));
  const heightCm = Math.round(clamp(input.heightCm, 148, 210));
  const personalCda = Number(
    clamp(phenoProfile.basePersonalCda + originCfg.cdaOffset, PERSONAL_CDA_FLOOR, 0.300).toFixed(4)
  );
  const teamAeroBonus = teamInfo.aeroBonus;
  const effectiveCda = Number(Math.max(0.245, personalCda - teamAeroBonus).toFixed(4));

  // Solve CP & W' cleanly so derived rating hits the origin tier's target band
  const divisor = input.division === 'women' ? 32 : 42;
  const aeroBonusRating = (0.285 - effectiveCda) * 100;
  const targetCompound = Math.max(800, (originCfg.targetRating - aeroBonusRating) * divisor);
  const targetFiveMinPower = Math.sqrt(targetCompound * weightKg);

  const wPrimeJoules = Math.max(
    11000,
    Math.round((phenoProfile.wPrimePerKg * weightKg) / 250) * 250
  );
  const criticalPower = Math.max(
    180,
    Math.round(targetFiveMinPower - wPrimeJoules / 300)
  );
  const maxSprintPower = Math.max(
    550,
    Math.round((phenoProfile.sprintPerKg * originCfg.sprintFactor * weightKg) / 5) * 5
  );

  const playerStats: RiderProgressionStats = {
    division: input.division,
    criticalPower,
    wPrimeJoules,
    maxSprintPower,
    weightKg,
    startingWeightKg: weightKg,
    heightCm,
    personalCda,
    teamAeroBonus,
  };

  const sanitizedSlot = input.slotId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const playerRiderId = `career-player-${sanitizedSlot}`;

  return {
    version: 1,
    slotId: input.slotId,
    division: input.division,
    seasonYear,
    playerRiderId,
    playerName: input.playerName.trim() || 'Career Rider',
    nationality: input.nationality.toUpperCase().trim() || 'USA',
    phenotype: input.phenotype,
    age: originCfg.startingAge,
    originTier: input.originTier,
    currentTeam,
    currentTeamTier: teamInfo.tier,
    contractYearsRemaining: 1,
    dsTrust: originCfg.startingDsTrust,
    reputation: originCfg.startingReputation,
    xpBank: 0,
    specificXpPools: {
      criticalPower: 0,
      wPrimeJoules: 0,
      maxSprintPower: 0,
      personalCda: 0,
      weightKg: 0,
    },
    trainingFocus: phenoProfile.defaultTrainingFocus,
    playerStats,
    playerFatigue: 0,
    activeJerseys: [],
    worldRosterOverlay: {
      seasonYear,
      deltas: seedUniformRosterAgesIfNeeded(
        input.baseRoster,
        seasonYear * 131 + (input.division === 'women' ? 7919 : 3571)
      ),
      regens: [],
    },
    activeSeasonState: null,
    activeCareerStageRace: null,
    schedule: [],
    careerHistory: [],
    pendingContractOffers: null,
    hallOfFameEligible: originCfg.startingAge >= 33,
    retired: false,
    updatedAt: Date.now(),
    lastOffSeasonNews: null,
  };
}

function applyDeltaToRider(
  rider: ProRiderDefinition,
  delta: RiderRosterDelta | undefined,
  divisionHint?: Division
): ProRiderDefinition | null {
  if (!delta) return { ...rider };
  if (delta.retired) return null;

  const criticalPower = delta.criticalPower ?? rider.criticalPower;
  const wPrimeJoules = delta.wPrimeJoules ?? rider.wPrimeJoules ?? 18500;
  const weightKg = delta.weightKg ?? rider.weightKg;
  const cda = delta.cda ?? rider.cda ?? 0.285;
  const statsChanged =
    delta.criticalPower !== undefined ||
    delta.wPrimeJoules !== undefined ||
    delta.weightKg !== undefined ||
    delta.cda !== undefined;

  let rating = rider.rating;
  let compoundScore = rider.compoundScore;
  let fiveMinutePower = rider.fiveMinutePower;

  if (statsChanged || rating === undefined) {
    const tourDiv =
      divisionHint !== undefined
        ? toTourDivision(divisionHint)
        : rider.id.startsWith('wpro-') || rider.id.startsWith('wregen_')
          ? 'womens'
          : 'mens';
    const derived = calculateCompoundScore(
      criticalPower,
      wPrimeJoules,
      weightKg,
      tourDiv,
      cda
    );
    rating = derived.rating;
    compoundScore = derived.compoundScore;
    fiveMinutePower = derived.fiveMinutePower;
  }

  return {
    ...rider,
    age: delta.age ?? rider.age,
    criticalPower,
    wPrimeJoules,
    maxSprintPower: delta.maxSprintPower ?? rider.maxSprintPower,
    weightKg,
    cda,
    team: delta.team ?? rider.team,
    rating,
    compoundScore,
    fiveMinutePower,
  };
}

export function materializeWorldRoster(
  baseRoster: ReadonlyArray<ProRiderDefinition>,
  overlay: WorldRosterOverlay,
  playerCareer?: PlayerRosterProjection
): ProRiderDefinition[] {
  const divisionHint = playerCareer?.playerStats.division;
  const materialized: ProRiderDefinition[] = [];
  const seenIds = new Set<string>();

  for (const baseRider of baseRoster) {
    const resolved = applyDeltaToRider(
      baseRider,
      overlay.deltas[baseRider.id],
      divisionHint
    );
    if (resolved) {
      materialized.push(resolved);
      seenIds.add(resolved.id);
    }
  }

  for (const regen of overlay.regens) {
    if (seenIds.has(regen.id)) continue;
    const resolved = applyDeltaToRider(
      regen,
      overlay.deltas[regen.id],
      divisionHint
    );
    if (resolved) {
      materialized.push(resolved);
      seenIds.add(resolved.id);
    }
  }

  if (playerCareer) {
    const patch = toProRiderStatsPatch(playerCareer.playerStats);
    const derived = computeCareerRiderRating(playerCareer.playerStats);
    const birthYear = Math.max(1975, overlay.seasonYear - playerCareer.age);
    const playerDef: ProRiderDefinition = {
      id: playerCareer.playerRiderId,
      name: playerCareer.playerName,
      team: playerCareer.currentTeam,
      nationality: playerCareer.nationality,
      dob: `${birthYear}-05-15`,
      age: playerCareer.age,
      phenotype: playerCareer.phenotype,
      criticalPower: patch.criticalPower,
      weightKg: patch.weightKg,
      heightCm: patch.heightCm,
      wPrimeJoules: patch.wPrimeJoules,
      maxSprintPower: patch.maxSprintPower,
      cda: getEffectiveCda(playerCareer.playerStats),
      rating: derived.rating,
      compoundScore: derived.compoundScore,
      fiveMinutePower: derived.fiveMinutePower,
    };

    const existingIdx = materialized.findIndex(
      (r) => r.id === playerCareer.playerRiderId
    );
    if (existingIdx >= 0) {
      materialized[existingIdx] = playerDef;
    } else {
      materialized.push(playerDef);
    }
  }

  return materialized;
}
