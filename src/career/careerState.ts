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
import {
  calculateCompoundScore,
  calculateRiderRating,
  getDefaultRosterForDivision,
  getProRiderSprintPower,
  resolveRiderWPrimeJoules,
} from '../game/roster.ts';
import {
  classifyTeamTiersFromRatings,
  TEAM_TIER_AERO_BONUS,
  type TeamTier,
  type TeamTierInfo,
} from '../game/teamTiers.ts';
import { getRiderHeightCm } from '../game/riderPhysique.ts';
import {
  isLegacyCartoonSkinTone,
  REALISTIC_SKIN_PALETTE,
  resolveRiderSkinToneForRender,
} from '../game/riderSkinTones.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type { SavedSingleRideData } from '../game/savedEvents.ts';
import type {
  SeasonCompetitionMultiplier,
  SeasonEventSlotType,
  SeasonSaveData,
  StageRaceSaveData,
  StageRaceTeamRole,
  TourDivision,
  UciRaceCategory,
} from '../game/types.ts';
import type { DsExecutionTrackerState } from './dsExecutionGrader.ts';

export type SeasonState = SeasonSaveData;

export interface RiderSkinTonePreset {
  id: string;
  label: string;
  hex: string;
}

/**
 * 8 calibrated skin tone presets tuned for Three.js Lambert lighting,
 * reusing the existing realistic rider palette so custom riders blend seamlessly
 * with the peloton.
 */
export const RIDER_SKIN_TONE_PRESETS: readonly RiderSkinTonePreset[] = [
  { id: 'fair-cool', label: 'Very Fair', hex: REALISTIC_SKIN_PALETTE.FAIR_COOL },
  { id: 'fair-warm', label: 'Light', hex: REALISTIC_SKIN_PALETTE.FAIR_WARM },
  { id: 'light-tan', label: 'Light-Medium', hex: REALISTIC_SKIN_PALETTE.LIGHT_TAN },
  { id: 'olive', label: 'Medium / Olive', hex: REALISTIC_SKIN_PALETTE.MEDITERRANEAN_OLIVE },
  { id: 'warm-tan', label: 'Warm Tan', hex: REALISTIC_SKIN_PALETTE.LATIN_WARM_TAN },
  { id: 'medium-brown', label: 'Medium Brown', hex: REALISTIC_SKIN_PALETTE.MEDIUM_BROWN },
  { id: 'deep-brown', label: 'Deep Brown', hex: REALISTIC_SKIN_PALETTE.DEEP_BROWN },
  { id: 'rich-dark', label: 'Rich Dark', hex: REALISTIC_SKIN_PALETTE.DEEP_UMBER },
] as const;

export function sanitizeCareerSkinTone(hex?: string | null): string | undefined {
  if (!hex || typeof hex !== 'string') return undefined;
  const trimmed = hex.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(trimmed)) return undefined;
  if (isLegacyCartoonSkinTone(trimmed)) return undefined;
  return trimmed;
}

export type CareerOriginMode = 'custom' | 'existing-pro';

export type CareerOriginTier =
  | 'continental_neopro'
  | 'worldtour_prospect'
  | 'established_pro';

export { TEAM_TIER_AERO_BONUS, type TeamTier, type TeamTierInfo };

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

export interface CareerParallelEventRef {
  eventId: string;
  eventName: string;
  slotType: SeasonEventSlotType;
  uciCategory: UciRaceCategory;
  tier: 1 | 2 | 3;
  stageCount: number;
  routeId?: string;
  tourId?: string;
  isPrimaryTrack: boolean;
  status: 'upcoming' | 'fast-simmed';
  winnerName?: string;
  winnerTeam?: string;
  competitionMultiplier?: SeasonCompetitionMultiplier;
}

export interface CareerCompletedRaceFinisher {
  rank: number;
  riderId: string;
  name: string;
  team: string;
  nationality?: string;
  jerseyColor?: string;
  deltaText?: string;
  finishTimeSec?: number;
  isPlayer?: boolean;
}

export interface CareerCompletedRaceSummary {
  completedAt: number;
  isFastSimmed?: boolean;
  isStageRace?: boolean;
  stagesCompleted?: number;
  fieldSize?: number;
  playerRank?: number;
  playerFinishTimeSec?: number;
  playerDeltaText?: string;
  winnerName?: string;
  winnerTeam?: string;
  dsGrade?: DsGrade;
  compliancePct?: number;
  xpEarned?: number;
  topFinishers?: CareerCompletedRaceFinisher[];
}

export interface CareerScheduleItem {
  eventId: string;
  eventName: string;
  kind: 'season' | 'nationals' | 'worlds';
  tier: 1 | 2 | 3;
  uciCategory?: UciRaceCategory;
  blockIndex?: number;
  routeId?: string;
  tourId?: string;
  parallelEvents?: CareerParallelEventRef[];
  stageCount: number;
  mandatoryByDs: boolean;
  nominated: boolean;
  inviteEligible: boolean;
  playerDecision: 'pending' | 'enter' | 'skip' | 'not-selected';
  status: 'upcoming' | 'completed' | 'fast-simmed';
  assignedRole: StageRaceTeamRole;
  trainingSessionsUsedInBlock: number;
  reconBuffActive: boolean;
  historyRecordId?: string;
  completedSummary?: CareerCompletedRaceSummary;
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
  offerCount?: number;
  mode?: 'contracts-only';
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
  focusBonusXp?: number;
  focusStat?: StatKey | null;
  focusSpilledToFlex?: boolean;
}

export interface CareerActiveMidRaceState {
  eventId: string;
  eventName: string;
  assignedRole: StageRaceTeamRole;
  reconBuffActive: boolean;
  competitionMultiplier: 1 | 1.5 | 2 | 4;
  preRaceRatingRank: number;
  fieldSize: number;
  expectedRank: number;
  savedAt: number;
  raceSnapshot: SavedSingleRideData;
  dsTrackerState: DsExecutionTrackerState | null;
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
  midStageDsTrackerState?: DsExecutionTrackerState | null;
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
  skinTone?: string;
  careerOriginMode?: CareerOriginMode;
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
  activeCareerMidRace?: CareerActiveMidRaceState | null;
  activeCareerStageRace?: CareerActiveStageRaceState | null;
  schedule: CareerScheduleItem[];
  careerHistory: CareerSeasonSummary[];
  pendingContractOffers: ContractOffer[] | null;
  hallOfFameEligible: boolean;
  retired: boolean;
  updatedAt?: number;
  lastOffSeasonNews?: CareerOffSeasonNewsSummary | null;
  customRiderProfileId?: string;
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
  skinTone?: string;
  customRiderProfileId?: string;
}

export interface CustomRiderCareerSource {
  id: string;
  name: string;
  nationality: string;
  division: Division;
  phenotype: ProRiderDefinition['phenotype'];
  age: number;
  skinTone?: string;
  originTier: CareerOriginTier;
  playerStats: RiderProgressionStats;
}

export interface CreateCareerFromCustomRiderInput {
  slotId: string;
  profile: CustomRiderCareerSource;
  baseRoster: ProRiderDefinition[];
  startingTeam?: string;
  startYear?: number;
}

export interface ExistingProTeamStanding {
  teamRank: number;
  teamSize: number;
  startingDsTrust: number;
  startingRole: StageRaceTeamRole;
}

export interface CreateExistingProCareerInput {
  slotId: string;
  division: Division;
  riderId: string;
  baseRoster: ProRiderDefinition[];
  startYear?: number;
}

export interface ExistingProPreviewItem {
  id: string;
  name: string;
  team: string;
  nationality: string;
  phenotype: ProRiderDefinition['phenotype'];
  age: number;
  teamTier: TeamTier;
  aeroBonus: number;
  teamRank: number;
  teamSize: number;
  rating: number;
  criticalPower: number;
  wPrimeJoules: number;
  maxSprintPower: number;
  weightKg: number;
  heightCm: number;
  effectiveCda: number;
  startingDsTrust: number;
  startingRole: StageRaceTeamRole;
  hallOfFameEligible: boolean;
}

export type PlayerRosterProjection = Pick<
  CareerSaveState,
  | 'playerRiderId'
  | 'playerName'
  | 'nationality'
  | 'phenotype'
  | 'age'
  | 'skinTone'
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
        : calculateRiderRating(rider).rating;
    const normRating = clamp((rating - 64) / 24, 0, 1);
    const center = 24.5 + normRating * 2.0;
    const minAge = rating >= 85 ? 24 : 19;
    const maxAge = rating >= 85 ? 31 : 34;
    const seededAge = Math.round(clamp(center + (u - 0.5) * 21, minAge, maxAge));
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
  roster: ReadonlyArray<ProRiderDefinition>,
  division: Division | TourDivision = 'men'
): Record<string, TeamTierInfo> {
  const tourDiv: TourDivision =
    division === 'women' || division === 'womens' ? 'womens' : 'mens';
  return classifyTeamTiersFromRatings(
    roster,
    (rider) => calculateRiderRating(rider as ProRiderDefinition, tourDiv).rating,
    { division: tourDiv }
  );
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
  const tierMap = classifyTeamTiers(input.baseRoster, input.division);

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
  const customRiderProfileId =
    input.customRiderProfileId?.trim() ||
    `custom-rider-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    version: 1,
    slotId: input.slotId,
    division: input.division,
    seasonYear,
    playerRiderId,
    customRiderProfileId,
    playerName: input.playerName.trim() || 'Career Rider',
    nationality: input.nationality.toUpperCase().trim() || 'USA',
    phenotype: input.phenotype,
    age: originCfg.startingAge,
    skinTone: sanitizeCareerSkinTone(input.skinTone) ?? RIDER_SKIN_TONE_PRESETS[2].hex,
    careerOriginMode: 'custom',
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
      deltas: {},
      regens: [],
    },
    activeSeasonState: null,
    activeCareerMidRace: null,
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

/**
 * Starts a fresh Career Mode save from a backed-up CustomRiderProfile.
 * Preserves bio, appearance, permanent profile ID, stats, and upgrades while resetting
 * team contract, XP bank, fatigue, schedule, jerseys, history, and world overlay.
 */
export function createCareerFromCustomRiderProfile(
  input: CreateCareerFromCustomRiderInput
): CareerSaveState {
  const { profile, baseRoster } = input;
  const division = profile.division;
  const seasonYear = input.startYear ?? 2026;
  const originCfg = getOriginConfig(profile.originTier, division);
  const phenoProfile = resolvePhenotypeProfile(profile.phenotype, division);
  const tierMap = classifyTeamTiers(baseRoster, division);

  const roughRating = computeCareerRiderRating(profile.playerStats).rating;
  const preferredTier: TeamTier =
    roughRating >= 80 ? 1 : roughRating >= 73 ? 2 : originCfg.defaultTeamTier;

  let currentTeam: string;
  let teamInfo: TeamTierInfo;

  if (input.startingTeam && tierMap[input.startingTeam]) {
    currentTeam = input.startingTeam;
    teamInfo = tierMap[input.startingTeam];
  } else if (input.startingTeam) {
    currentTeam = input.startingTeam;
    teamInfo = {
      tier: preferredTier,
      avgRating: roughRating,
      aeroBonus: TEAM_TIER_AERO_BONUS[preferredTier],
    };
  } else {
    const picked = pickDefaultTeamForTier(tierMap, preferredTier);
    currentTeam = picked.team;
    teamInfo = picked.info;
  }

  const playerStats: RiderProgressionStats = {
    division,
    criticalPower: profile.playerStats.criticalPower,
    wPrimeJoules: profile.playerStats.wPrimeJoules,
    maxSprintPower: profile.playerStats.maxSprintPower,
    weightKg: profile.playerStats.weightKg,
    startingWeightKg: profile.playerStats.startingWeightKg,
    heightCm: profile.playerStats.heightCm,
    personalCda: profile.playerStats.personalCda,
    teamAeroBonus: teamInfo.aeroBonus,
  };

  const derived = computeCareerRiderRating(playerStats);
  const sanitizedSlot = input.slotId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const playerRiderId = `career-player-${sanitizedSlot}`;
  const tourDiv = toTourDivision(division);

  // Compute Day-1 DS Trust from the imported rider's standing inside the newly chosen squad
  const teamRiders = baseRoster
    .filter((r) => r.team === currentTeam)
    .map((r) => ({
      id: r.id,
      rating: calculateRiderRating(r, tourDiv).rating,
      cp: r.criticalPower,
    }));
  const allMembers = [
    ...teamRiders,
    { id: playerRiderId, rating: derived.rating, cp: playerStats.criticalPower },
  ].sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (b.cp !== a.cp) return b.cp - a.cp;
    return a.id.localeCompare(b.id);
  });
  const rankIdx = allMembers.findIndex((m) => m.id === playerRiderId);
  const teamRank = rankIdx >= 0 ? rankIdx + 1 : allMembers.length;
  const leaderRating = allMembers[0]?.rating ?? derived.rating;
  const runnerUpRating = allMembers[1]?.rating ?? leaderRating;
  const startingDsTrust = Math.max(
    originCfg.startingDsTrust,
    computeStartingDsTrustFromRank(
      teamRank,
      allMembers.length,
      derived.rating,
      leaderRating,
      runnerUpRating
    )
  );
  const startingReputation = Math.max(
    originCfg.startingReputation,
    computeInitialReputationFromRating(derived.rating)
  );

  return {
    version: 1,
    slotId: input.slotId,
    division,
    seasonYear,
    playerRiderId,
    customRiderProfileId: profile.id,
    playerName: profile.name.trim() || 'Career Rider',
    nationality: profile.nationality.toUpperCase().trim() || 'USA',
    phenotype: profile.phenotype,
    age: profile.age,
    skinTone: sanitizeCareerSkinTone(profile.skinTone) ?? RIDER_SKIN_TONE_PRESETS[2].hex,
    careerOriginMode: 'custom',
    originTier: profile.originTier,
    currentTeam,
    currentTeamTier: teamInfo.tier,
    contractYearsRemaining: 1,
    dsTrust: startingDsTrust,
    reputation: startingReputation,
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
      deltas: {},
      regens: [],
    },
    activeSeasonState: null,
    activeCareerMidRace: null,
    activeCareerStageRace: null,
    schedule: [],
    careerHistory: [],
    pendingContractOffers: null,
    hallOfFameEligible: profile.age >= 33,
    retired: false,
    updatedAt: Date.now(),
    lastOffSeasonNews: null,
  };
}

function resolveTourDivForPro(
  pro: Pick<ProRiderDefinition, 'id'>,
  division?: Division
) {
  if (division !== undefined) return toTourDivision(division);
  return pro.id.startsWith('wpro-') || pro.id.startsWith('wregen_')
    ? 'womens'
    : 'mens';
}

function computeStartingDsTrustFromRank(
  teamRank: number,
  teamSize: number,
  riderRating: number,
  leaderRating: number,
  runnerUpRating: number
): number {
  if (teamRank === 1) {
    const gapOverSecond = Math.max(0, leaderRating - runnerUpRating);
    const gapScore = clamp(gapOverSecond / 8, 0, 1) * 6;
    const ratingScore = clamp((riderRating - 72) / 22, 0, 1) * 4;
    return Math.round(clamp(75 + gapScore + ratingScore, 75, 85));
  }
  if (teamRank === 2) {
    const closenessToLeader = clamp(1 - Math.max(0, leaderRating - riderRating) / 14, 0, 1);
    return Math.round(clamp(55 + closenessToLeader * 7, 55, 62));
  }
  if (teamRank === 3) {
    const closenessToLeader = clamp(1 - Math.max(0, leaderRating - riderRating) / 16, 0, 1);
    return Math.round(clamp(48 + closenessToLeader * 6, 48, 54));
  }
  if (teamRank <= 6) {
    // Rank 4 -> ~40-42, Rank 5 -> ~35-38, Rank 6 -> ~30-33
    const pos = teamRank - 4; // 0, 1, 2
    const base = 42 - pos * 5;
    const closeness = clamp(1 - Math.max(0, leaderRating - riderRating) / 24, 0, 1);
    return Math.round(clamp(base - 2 + closeness * 2, 30, 42));
  }
  // Rank 7+ -> 18..28
  const span = Math.max(6, Math.max(teamSize, 14) - 7);
  const t = clamp((teamRank - 7) / span, 0, 1);
  return Math.round(clamp(28 - t * 10, 18, 28));
}

function inferOriginTierForExistingPro(
  teamTier: TeamTier,
  rating: number
): CareerOriginTier {
  if (teamTier === 1 || rating >= 80) return 'established_pro';
  if (teamTier === 2 || rating >= 72) return 'worldtour_prospect';
  return 'continental_neopro';
}

function computeInitialReputationFromRating(rating: number): number {
  return clamp(Math.round(15 + ((rating - 65) / 27) * 78), 10, 95);
}

/**
 * Ranks all riders on `pro.team` by derived rating and maps the selected pro's
 * 1-based team rank to realistic Day-1 DS Trust and starting role.
 */
export function deriveExistingProTeamStanding(
  pro: ProRiderDefinition,
  baseRoster: ReadonlyArray<ProRiderDefinition>,
  division?: Division
): ExistingProTeamStanding {
  const tourDiv = resolveTourDivForPro(pro, division);
  const teammates = baseRoster.filter((r) => r.team === pro.team);
  if (!teammates.some((r) => r.id === pro.id)) {
    teammates.push(pro);
  }

  const ranked = teammates
    .map((r) => ({
      rider: r,
      rating: calculateRiderRating(r, tourDiv).rating,
    }))
    .sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      if (b.rider.criticalPower !== a.rider.criticalPower) {
        return b.rider.criticalPower - a.rider.criticalPower;
      }
      return a.rider.id.localeCompare(b.rider.id);
    });

  const idx = ranked.findIndex((entry) => entry.rider.id === pro.id);
  const teamRank = idx >= 0 ? idx + 1 : ranked.length;
  const teamSize = ranked.length;
  const leaderRating = ranked[0]?.rating ?? calculateRiderRating(pro, tourDiv).rating;
  const runnerUpRating = ranked[1]?.rating ?? leaderRating;
  const riderRating = idx >= 0 ? ranked[idx].rating : leaderRating;

  const startingDsTrust = computeStartingDsTrustFromRank(
    teamRank,
    teamSize,
    riderRating,
    leaderRating,
    runnerUpRating
  );

  return {
    teamRank,
    teamSize,
    startingDsTrust,
    startingRole: getStandingRoleTier(startingDsTrust),
  };
}

/**
 * Initializes a Career Mode save taking over an existing pro rider in place
 * (no duplicate/clone rider, exact Day-1 physics & CdA splitting, and synced uniform-age seeding).
 */
export function createExistingProCareer(
  input: CreateExistingProCareerInput
): CareerSaveState {
  const pro = input.baseRoster.find((r) => r.id === input.riderId);
  if (!pro) {
    throw new Error(
      `Existing pro rider "${input.riderId}" not found in ${input.division} roster.`
    );
  }

  const seasonYear = input.startYear ?? 2026;
  const tourDiv = toTourDivision(input.division);
  const tierMap = classifyTeamTiers(input.baseRoster, input.division);
  const teamInfo: TeamTierInfo = tierMap[pro.team] ?? {
    tier: 2,
    avgRating: 72,
    aeroBonus: TEAM_TIER_AERO_BONUS[2],
  };

  // Use the maintained base database age directly (no synthetic uniform-age seeding).
  const startingAge = pro.age;

  const baseProCda =
    typeof pro.cda === 'number' && Number.isFinite(pro.cda) ? pro.cda : 0.285;
  // Split real-world CdA into personal + team aero bonus with NO upward clamp to 0.258.
  const personalCda = Number((baseProCda + teamInfo.aeroBonus).toFixed(4));
  const weightKg = Number(pro.weightKg.toFixed(1));
  const heightCm = getRiderHeightCm(pro);
  const wPrimeJoules = resolveRiderWPrimeJoules(pro);
  const maxSprintPower = getProRiderSprintPower(pro);

  const playerStats: RiderProgressionStats = {
    division: input.division,
    criticalPower: pro.criticalPower,
    wPrimeJoules,
    maxSprintPower,
    weightKg,
    startingWeightKg: weightKg,
    heightCm,
    personalCda,
    teamAeroBonus: teamInfo.aeroBonus,
  };

  const derivedRating = calculateRiderRating(pro, tourDiv).rating;
  const standing = deriveExistingProTeamStanding(pro, input.baseRoster, input.division);
  const phenoProfile = resolvePhenotypeProfile(pro.phenotype, input.division);

  return {
    version: 1,
    slotId: input.slotId,
    division: input.division,
    seasonYear,
    playerRiderId: pro.id,
    playerName: pro.name,
    nationality: (pro.nationality || 'USA').toUpperCase().trim(),
    phenotype: pro.phenotype,
    age: startingAge,
    skinTone: resolveRiderSkinToneForRender(pro),
    careerOriginMode: 'existing-pro',
    originTier: inferOriginTierForExistingPro(teamInfo.tier, derivedRating),
    currentTeam: pro.team,
    currentTeamTier: teamInfo.tier,
    contractYearsRemaining: 1,
    dsTrust: standing.startingDsTrust,
    reputation: computeInitialReputationFromRating(derivedRating),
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
      deltas: {},
      regens: [],
    },
    activeSeasonState: null,
    activeCareerMidRace: null,
    activeCareerStageRace: null,
    schedule: [],
    careerHistory: [],
    pendingContractOffers: null,
    hallOfFameEligible: startingAge >= 33,
    retired: false,
    updatedAt: Date.now(),
    lastOffSeasonNews: null,
  };
}

/**
 * Lightweight pre-computed preview list for CareerSetupModal so searching and filtering
 * across all Men's/Women's pros is instantaneous.
 */
export function getExistingProPreviewList(
  division: Division,
  baseRoster: ReadonlyArray<ProRiderDefinition>,
  _startYear: number = 2026
): ExistingProPreviewItem[] {
  const tourDiv = toTourDivision(division);
  const tierMap = classifyTeamTiers(baseRoster, division);

  // Group & rank every team once
  const byTeam = new Map<
    string,
    Array<{ rider: ProRiderDefinition; rating: number }>
  >();
  for (const rider of baseRoster) {
    const rating = calculateRiderRating(rider, tourDiv).rating;
    const entry = { rider, rating };
    const list = byTeam.get(rider.team);
    if (list) list.push(entry);
    else byTeam.set(rider.team, [entry]);
  }

  const previews: ExistingProPreviewItem[] = [];
  for (const [team, members] of byTeam.entries()) {
    members.sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      if (b.rider.criticalPower !== a.rider.criticalPower) {
        return b.rider.criticalPower - a.rider.criticalPower;
      }
      return a.rider.id.localeCompare(b.rider.id);
    });

    const teamInfo: TeamTierInfo = tierMap[team] ?? {
      tier: 2,
      avgRating: 72,
      aeroBonus: TEAM_TIER_AERO_BONUS[2],
    };
    const teamSize = members.length;
    const leaderRating = members[0]?.rating ?? 70;
    const runnerUpRating = members[1]?.rating ?? leaderRating;

    members.forEach((entry, idx) => {
      const r = entry.rider;
      const teamRank = idx + 1;
      const startingDsTrust = computeStartingDsTrustFromRank(
        teamRank,
        teamSize,
        entry.rating,
        leaderRating,
        runnerUpRating
      );
      const age = r.age;
      const baseProCda =
        typeof r.cda === 'number' && Number.isFinite(r.cda) ? r.cda : 0.285;
      const personalCda = Number((baseProCda + teamInfo.aeroBonus).toFixed(4));
      const effectiveCda = Number(Math.max(0.245, personalCda - teamInfo.aeroBonus).toFixed(4));

      previews.push({
        id: r.id,
        name: r.name,
        team: r.team,
        nationality: (r.nationality || 'USA').toUpperCase().trim(),
        phenotype: r.phenotype,
        age,
        teamTier: teamInfo.tier,
        aeroBonus: teamInfo.aeroBonus,
        teamRank,
        teamSize,
        rating: entry.rating,
        criticalPower: r.criticalPower,
        wPrimeJoules: resolveRiderWPrimeJoules(r),
        maxSprintPower: getProRiderSprintPower(r),
        weightKg: Number(r.weightKg.toFixed(1)),
        heightCm: getRiderHeightCm(r),
        effectiveCda,
        startingDsTrust,
        startingRole: getStandingRoleTier(startingDsTrust),
        hallOfFameEligible: age >= 33,
      });
    });
  }

  previews.sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.name.localeCompare(b.name);
  });
  return previews;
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
      ...(playerCareer.skinTone ? { skinTone: playerCareer.skinTone } : {}),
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

/**
 * Safely aligns an existing Career save's currentTeamTier, playerStats.teamAeroBonus,
 * and pendingContractOffers with the canonical Top-N race-squad team classification:
 * - Preserves mid-race and mid-stage-race physics snapshots verbatim while active.
 * - Preserves retired careers and custom/unlisted teams untouched.
 * - Leaves personalCda, XP pools, history, standings, and schedule slots untouched.
 */
export function syncCareerTeamTierWithTopNRatings(
  career: CareerSaveState,
  rosterOverride?: ReadonlyArray<ProRiderDefinition>
): CareerSaveState {
  if (career.retired || career.activeCareerMidRace || career.activeCareerStageRace) {
    return career;
  }

  const tourDiv = toTourDivision(career.division);
  const roster = rosterOverride ?? getDefaultRosterForDivision(tourDiv);
  const tierMap = classifyTeamTiers(roster, career.division);

  let nextTier = career.currentTeamTier;
  let nextAeroBonus = career.playerStats?.teamAeroBonus ?? 0;
  let teamChanged = false;

  const matchedTeam = tierMap[career.currentTeam];
  if (matchedTeam) {
    if (
      matchedTeam.tier !== career.currentTeamTier ||
      Math.abs((career.playerStats?.teamAeroBonus ?? 0) - matchedTeam.aeroBonus) > 1e-6
    ) {
      nextTier = matchedTeam.tier;
      nextAeroBonus = matchedTeam.aeroBonus;
      teamChanged = true;
    }
  }

  let offersChanged = false;
  let nextOffers = career.pendingContractOffers;
  if (Array.isArray(career.pendingContractOffers) && career.pendingContractOffers.length > 0) {
    nextOffers = career.pendingContractOffers.map((offer) => {
      const offerInfo = tierMap[offer.team];
      if (!offerInfo) return offer;
      if (
        offerInfo.tier !== offer.teamTier ||
        Math.abs(offer.aeroBonus - offerInfo.aeroBonus) > 1e-6
      ) {
        offersChanged = true;
        return {
          ...offer,
          teamTier: offerInfo.tier,
          aeroBonus: offerInfo.aeroBonus,
        };
      }
      return offer;
    });
  }

  if (!teamChanged && !offersChanged) {
    return career;
  }

  return {
    ...career,
    ...(teamChanged
      ? {
          currentTeamTier: nextTier,
          playerStats: {
            ...career.playerStats,
            teamAeroBonus: nextAeroBonus,
          },
        }
      : {}),
    ...(offersChanged ? { pendingContractOffers: nextOffers } : {}),
  };
}

