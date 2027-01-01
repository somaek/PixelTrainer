/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  clampCustomTeamSize,
  CourseRoute,
  DifficultyLevel,
  getDefaultTeamSizeForDivision,
  MENS_DEFAULT_TEAM_SIZE,
  RaceFinisher,
  RiderState,
  SeasonAiLeaderTag,
  SeasonAiRiderRoleProfile,
  SeasonCalendarEvent,
  SeasonCompetitionMultiplier,
  SeasonEventResultLog,
  SeasonEventSlotType,
  SeasonEventTier,
  SeasonPointAwardCategory,
  SeasonPointAwardEntry,
  SeasonRiderFatigueState,
  SeasonRiderStanding,
  SeasonSaveData,
  SeasonSaveSlots,
  SeasonSelectionContext,
  SeasonSlotIndex,
  SeasonTeamStanding,
  StageRaceDefinition,
  StageRaceOpponentMode,
  StageRaceSaveData,
  StageRaceTeamRole,
  StageRaceTeamSelection,
  TourDivision,
  TourLockedRiderDef,
  TourStageResult,
} from './types.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';
import { ProRiderDefinition } from './rosterData.ts';
import {
  BASE_W_PRIME_JOULES,
  calculateRiderRating,
  classifyDivisionTeamTiers,
  getProRiderSprintPower,
  getRosterForDivision,
  getTeamPalette,
  getWorldTourTeamSummaries,
  inferCompetitionTargetFromPhenotype,
  resolveCanonicalRiderId,
  resolveRiderWPrimeJoules,
  selectCourseFitSquad,
  selectGrandTourTop5WithSprinter,
} from './roster.ts';
import { resolveTeamStagePlan } from './teamStagePlanner.ts';
import {
  computeOvernightStartingGlycogenPct,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  STAGE_RACE_PRESETS,
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
} from './stageRace.ts';
import { SHIPPED_COURSE_ROUTES } from './shippedCourses.ts';
import { CLASSIC_ROUTE } from './track.ts';
import type { SavedSingleRideData } from './savedEvents.ts';
import {
  getAdjacentUciCategories,
  isStandardCalendarExcludedCategory,
  isMonumentCourse,
  normalizeRaceEventName,
  resolveUciRaceCategory,
  type SeasonCampaignLevel,
  type UciRaceCategory,
} from './uciCategories.ts';
import { classifyCourseArchetype } from './courseArchetype.ts';
import { getUciRiderRatingCeiling } from './teamTiers.ts';

export const SEASON_SLOT_COUNT = 3;
export const SEASON_SLOTS_STORAGE_KEY = 'velopixel_season_slots_v1';
export const SEASON_TEAM_COUNT = 18;
export const SEASON_PELOTON_SIZE = SEASON_TEAM_COUNT * MENS_DEFAULT_TEAM_SIZE; // 72 riders (18 x 4 default)

export function getSeasonRidersPerTeam(
  seasonSaveOrSelection?: Pick<SeasonSaveData, 'division' | 'ridersPerTeam' | 'lastSquadSelection'> | null,
  divisionArg?: TourDivision
): number {
  const division = divisionArg ?? seasonSaveOrSelection?.division ?? 'mens';
  const configured =
    seasonSaveOrSelection?.ridersPerTeam ??
    seasonSaveOrSelection?.lastSquadSelection?.ridersPerTeam;
  if (configured !== undefined && Number.isFinite(configured)) {
    return clampCustomTeamSize(configured, division);
  }
  return getDefaultTeamSizeForDivision(division);
}

export function getSeasonPelotonSize(
  divisionOrSave:
    | TourDivision
    | Pick<SeasonSaveData, 'division' | 'ridersPerTeam' | 'lastSquadSelection'> = 'mens',
  ridersPerTeamArg?: number
): number {
  if (typeof divisionOrSave === 'string') {
    const squadSize =
      ridersPerTeamArg !== undefined
        ? clampCustomTeamSize(ridersPerTeamArg, divisionOrSave)
        : getDefaultTeamSizeForDivision(divisionOrSave);
    return SEASON_TEAM_COUNT * squadSize;
  }
  const division = divisionOrSave?.division ?? 'mens';
  const squadSize =
    ridersPerTeamArg !== undefined
      ? clampCustomTeamSize(ridersPerTeamArg, division)
      : getSeasonRidersPerTeam(divisionOrSave, division);
  return SEASON_TEAM_COUNT * squadSize;
}

export const SEASON_MIN_FATIGUE = 0;
export const SEASON_MAX_FATIGUE = 100;
export const SEASON_MIN_STARTING_GLYCOGEN_PCT = 0.80;
export const SEASON_MAX_STARTING_GLYCOGEN_PCT = 1.00;
export const SEASON_OVERNIGHT_GLYCOGEN_THRESHOLD_PCT = 0.25; // Below 25% triggers 0.80..1.00 starting glycogen carry-over

// Pre-race physiological penalty coefficients at 100 fatigue (f = 1.0)
export const SEASON_FATIGUE_MAX_CP_PENALTY = 0.08;     // Max -8% CP at 100 fatigue
export const SEASON_FATIGUE_MAX_WPRIME_PENALTY = 0.30; // Max -30% W' at 100 fatigue
export const SEASON_FATIGUE_MAX_SPRINT_PENALTY = 0.20; // Max -20% Sprint Power at 100 fatigue

// Calendar recovery rules across the 26-day campaign
export const SEASON_RECOVERY_STAGE_OVERNIGHT = 5;      // -5 fatigue overnight between stages for active racers
export const SEASON_RECOVERY_OVERNIGHT_STAGE = SEASON_RECOVERY_STAGE_OVERNIGHT;
export const SEASON_STAGE_OVERNIGHT_RECOVERY = SEASON_RECOVERY_STAGE_OVERNIGHT;
export const SEASON_RECOVERY_REST_DAY = 15;            // -15 fatigue on Rest Day (after Stage 5 of 10-stage race)
export const SEASON_REST_DAY_RECOVERY = SEASON_RECOVERY_REST_DAY;
export const SEASON_RECOVERY_SKIP_CLASSIC = 50;        // -50 fatigue when skipping a Classic/Monument
export const SEASON_SKIP_CLASSIC_RECOVERY = SEASON_RECOVERY_SKIP_CLASSIC;
export const SEASON_RECOVERY_SKIP_5_STAGE_RACE = 80;   // -80 fatigue when skipping a 5-stage race
export const SEASON_RECOVERY_SKIP_5_STAGE = SEASON_RECOVERY_SKIP_5_STAGE_RACE;
export const SEASON_SKIP_5_STAGE_RECOVERY = SEASON_RECOVERY_SKIP_5_STAGE_RACE;
export const SEASON_RECOVERY_SKIP_GRAND_TOUR = 100;    // -100 fatigue (full reset) when skipping a 10-stage Grand Tour
export const SEASON_SKIP_GRAND_TOUR_RECOVERY = SEASON_RECOVERY_SKIP_GRAND_TOUR;

export const SEASON_LOOKAHEAD_EXPECTED_LOAD_CLASSIC = 15;
export const SEASON_LOOKAHEAD_EXPECTED_LOAD_5_STAGE = 40;
export const SEASON_LOOKAHEAD_FATIGUE_GATE_THRESHOLD = 20;
export const SEASON_MIN_GC_CALIBER_RATING_MENS = 80.0;
export const SEASON_MIN_GC_CALIBER_RATING_WOMENS = 78.0;

/**
 * Categorizes any Season Mode calendar event into:
 * - 'tier-1' (Priority): Monuments ('monument') and the 10-stage Tour de France ('grand-tour')
 * - 'tier-2' (Points Farming): Non-Monument Classics ('classic') and the two 5-stage races ('stage-race')
 */
export function getSeasonEventTier(
  eventOrSlotType:
    | Pick<SeasonCalendarEvent, 'slotType' | 'tier'>
    | SeasonEventSlotType
    | undefined
): SeasonEventTier {
  if (!eventOrSlotType) return 'tier-2';
  if (typeof eventOrSlotType === 'string') {
    return eventOrSlotType === 'monument' || eventOrSlotType === 'grand-tour'
      ? 'tier-1'
      : 'tier-2';
  }
  if (eventOrSlotType.tier === 'tier-1' || eventOrSlotType.tier === 'tier-2') {
    return eventOrSlotType.tier;
  }
  return eventOrSlotType.slotType === 'monument' ||
    eventOrSlotType.slotType === 'grand-tour'
    ? 'tier-1'
    : 'tier-2';
}

/**
 * Fixed 9-event Season schedule order:
 * Stage Race -> Classic -> Classic -> Monument -> Stage Race -> Classic -> Classic -> Monument -> Tour de France / Tour de France Femmes
 */
export const SEASON_CALENDAR_SEQUENCE: ReadonlyArray<{
  eventIndex: number;
  slotType: SeasonEventSlotType;
  tier: SeasonEventTier;
  slotLabel: string;
  shortBadge: string;
  opponentMode: StageRaceOpponentMode;
}> = [
  {
    eventIndex: 0,
    slotType: 'stage-race',
    tier: 'tier-2',
    slotLabel: 'EVENT 1 · STAGE RACE 1',
    shortBadge: 'STAGE RACE 1',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 1,
    slotType: 'classic',
    tier: 'tier-2',
    slotLabel: 'EVENT 2 · CLASSIC 1',
    shortBadge: 'CLASSIC 1',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 2,
    slotType: 'classic',
    tier: 'tier-2',
    slotLabel: 'EVENT 3 · CLASSIC 2',
    shortBadge: 'CLASSIC 2',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 3,
    slotType: 'monument',
    tier: 'tier-1',
    slotLabel: 'EVENT 4 · MONUMENT 1',
    shortBadge: 'MONUMENT 1',
    opponentMode: 'grand-tour-top5',
  },
  {
    eventIndex: 4,
    slotType: 'stage-race',
    tier: 'tier-2',
    slotLabel: 'EVENT 5 · STAGE RACE 2',
    shortBadge: 'STAGE RACE 2',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 5,
    slotType: 'classic',
    tier: 'tier-2',
    slotLabel: 'EVENT 6 · CLASSIC 3',
    shortBadge: 'CLASSIC 3',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 6,
    slotType: 'classic',
    tier: 'tier-2',
    slotLabel: 'EVENT 7 · CLASSIC 4',
    shortBadge: 'CLASSIC 4',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 7,
    slotType: 'monument',
    tier: 'tier-1',
    slotLabel: 'EVENT 8 · MONUMENT 2',
    shortBadge: 'MONUMENT 2',
    opponentMode: 'grand-tour-top5',
  },
  {
    eventIndex: 8,
    slotType: 'grand-tour',
    tier: 'tier-1',
    slotLabel: 'EVENT 9 · GRAND TOUR FINALE',
    shortBadge: 'GRAND TOUR',
    opponentMode: 'grand-tour-top5',
  },
];

/**
 * Non-linear exponential drop-off point distributions with minor-placing plateaus near the bottom.
 */
// Top 40 for Grand Tour Overall GC and Monuments (Base 100 for 1st; places 35-40 all get 5 base points)
export const SEASON_POINTS_TOP_40: readonly number[] = [
  100, 70, 55, 45, 38, 32, 28, 24, 21, 18, // 1st - 10th
  16, 15, 14, 13, 13,                      // 11th - 15th
  12, 12, 12, 12, 12,                      // 16th - 20th
  10, 10, 10, 10, 10,                      // 21st - 25th
  8, 8, 8, 8, 8,                           // 26th - 30th
  6, 6, 6, 6,                              // 31st - 34th
  5, 5, 5, 5, 5, 5,                        // 35th - 40th
];

// Top 30 for Shorter Stage Race Overall GC and Standard Classics (Base 100 for 1st)
export const SEASON_POINTS_TOP_30: readonly number[] = [
  100, 65, 50, 40, 32, 26, 22, 18, 15, 13, // 1st - 10th
  12, 11, 10, 9, 9,                        // 11th - 15th
  8, 8, 8, 8, 8,                           // 16th - 20th
  6, 6, 6, 6, 6,                           // 21st - 25th
  4, 4, 4, 4, 4,                           // 26th - 30th
];

// Top 10 for Stage Race Stage Wins, Final Sprint Jersey, and Final KOM Jersey (Base 25 for 1st)
export const SEASON_POINTS_TOP_10: readonly number[] = [
  25, 16, 11, 8, 6, 4, 3, 2, 1, 1,         // 1st - 10th
];

/**
 * Computes the competition points multiplier based on the average rating of the top 10
 * riders who enter the competition:
 * - > 85: 4x
 * - > 80: 2x
 * - > 75: 1.5x
 * - <= 75: 1x
 */
export function computeSeasonCompetitionMultiplier(
  entrants: ReadonlyArray<{
    id?: string;
    rating?: number;
    criticalPower: number;
    weightKg: number;
    heightCm?: number;
    phenotype?: string;
    wPrimeJoules?: number;
    cda?: number;
  }>,
  division?: TourDivision
): {
  top10AvgRating: number;
  multiplier: SeasonCompetitionMultiplier;
} {
  if (!entrants || entrants.length === 0) {
    return { top10AvgRating: 70, multiplier: 1 };
  }

  const ratings = entrants
    .map((r) => {
      if (typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0) {
        return r.rating;
      }
      return calculateRiderRating({
        id: r.id,
        criticalPower: r.criticalPower,
        weightKg: r.weightKg,
        heightCm: r.heightCm,
        phenotype: r.phenotype || 'All-Rounder',
        wPrimeJoules: r.wPrimeJoules,
        cda: r.cda,
      }, division).rating;
    })
    .sort((a, b) => b - a);

  const top10 = ratings.slice(0, Math.min(10, ratings.length));
  const sum = top10.reduce((acc, val) => acc + val, 0);
  const top10AvgRating = Math.round((sum / top10.length) * 10) / 10;

  let multiplier: SeasonCompetitionMultiplier = 1;
  if (top10AvgRating > 85) {
    multiplier = 4;
  } else if (top10AvgRating > 80) {
    multiplier = 2;
  } else if (top10AvgRating > 75) {
    multiplier = 1.5;
  }

  return { top10AvgRating, multiplier };
}

export function computeScaledSeasonPoints(
  basePoints: number,
  multiplier: SeasonCompetitionMultiplier
): number {
  return Math.round(basePoints * multiplier);
}

/**
 * Builds a fallback Men's Tour de France definition from shipped courses if the user
 * hasn't imported or added `Tour de France` JSON yet. Automatically replaced whenever
 * a shipped or saved stage race named "Tour de France" is present.
 */
export function buildFallbackMensTourDeFrance(
  availableRoutes: CourseRoute[] = SHIPPED_COURSE_ROUTES
): StageRaceDefinition {
  const officialRoutes = availableRoutes.filter((r) => !isStandardCalendarExcludedCategory(r.uciCategory));
  const routes = officialRoutes.length > 0 ? officialRoutes : [CLASSIC_ROUTE];
  const pickByKeyword = (keywords: string[], fallbackIdx: number): CourseRoute => {
    for (const kw of keywords) {
      const found = routes.find(
        (r) =>
          r.id.toLowerCase().includes(kw) ||
          r.name.toLowerCase().includes(kw) ||
          (r.description || '').toLowerCase().includes(kw)
      );
      if (found) return found;
    }
    return routes[fallbackIdx % routes.length] || CLASSIC_ROUTE;
  };

  const stageRoutes: CourseRoute[] = [
    pickByKeyword(['barcelona', 'bilbao', 'pike', 'basque', 'itzulia-2023-stage-1'], 0),
    pickByKeyword(['nevers', 'sanremo', 'poggio', 'classic-milano-sanremo'], 1),
    pickByKeyword(['pau', 'lamayou', 'roubaix', 'tro-bro', 'cobble'], 2),
    pickByKeyword(['bordeaux', 'liege', 'li-ge', 'redoute'], 3),
    pickByKeyword(['lavigerie', 'tirreno', 'sassotetto', 'mountain'], 4),
    pickByKeyword(['chalon', 'strade', 'siena'], 5),
    pickByKeyword(['belfort', 'fresse', 'moselle'], 6),
    pickByKeyword(['voiron', 'oyeu', 'philly'], 7),
    pickByKeyword(['huez', 'alpe', 'front-range'], 8),
    pickByKeyword(['paris', 'champs', 'classic'], 9),
  ];

  return {
    id: 'tour-de-france',
    name: 'Tour de France',
    description:
      'Grand Tour Finale — 18 WorldTour teams battle for the Yellow, Green, and Polka-Dot jerseys.',
    badgeEmoji: '💛',
    stages: stageRoutes.map((route, idx) => ({
      id: `tdf-stage-${idx + 1}-${route.id}`,
      stageNumber: idx + 1,
      name: `Stage ${idx + 1} · ${route.name}`,
      subtitle: route.description,
      startLocation: route.startLocation,
      finishLocation: route.finishLocation,
      finishFeature: route.finishFeature,
      finishElevationM: route.finishElevationM,
      isSummitFinish: route.isSummitFinish,
      route,
    })),
  };
}

/**
 * Resolves the Grand Tour Finale (Slot 9) for the active division:
 * - Men's division: finds any shipped or saved stage race named "Tour de France" (excluding "Femmes"),
 *   or falls back to `buildFallbackMensTourDeFrance()`.
 * - Women's division: finds "Tour de France Femmes" (`TOUR_DE_FRANCE_FEMMES_2026_PRESET`).
 */
export function resolveGrandTourFinaleForDivision(
  division: TourDivision,
  savedCustomTours: StageRaceDefinition[] = [],
  availableRoutes: CourseRoute[] = SHIPPED_COURSE_ROUTES
): StageRaceDefinition {
  const allTours: StageRaceDefinition[] = [
    ...savedCustomTours.filter((t) => !isStandardCalendarExcludedCategory(t.uciCategory)),
    ...STAGE_RACE_PRESETS.map((p) => p.preset).filter(
      (t) => !isStandardCalendarExcludedCategory(t.uciCategory)
    ),
  ];

  if (division === 'womens') {
    const matchFemmes = allTours.find((t) =>
      t.name.toLowerCase().includes('tour de france femmes') ||
      t.id.toLowerCase().includes('tour-de-france-femmes')
    );
    return matchFemmes || TOUR_DE_FRANCE_FEMMES_2026_PRESET;
  }

  // Men's Tour de France: look for exact or matching "Tour de France" (excluding "Femmes")
  const exactMensTdf =
    allTours.find(
      (t) =>
        t.name.trim().toLowerCase() === 'tour de france' ||
        t.id.trim().toLowerCase() === 'tour-de-france' ||
        t.id.trim().toLowerCase() === 'tour_de_france'
    ) ||
    allTours.find(
      (t) =>
        t.name.toLowerCase().includes('tour de france') &&
        !t.name.toLowerCase().includes('femmes')
    );

  return exactMensTdf || buildFallbackMensTourDeFrance(availableRoutes);
}

/**
 * Returns all selectable one-day classic courses (shipped + saved custom routes).
 */
export function getAvailableSeasonClassicRoutes(
  savedRoutes: CourseRoute[] = []
): CourseRoute[] {
  const byId = new Map<string, CourseRoute>();
  const byName = new Map<string, string>();

  // Custom saved routes take precedence on identical race names, followed by dedicated classics, then shipped others
  const shippedClassics = SHIPPED_COURSE_ROUTES.filter(
    (r) =>
      r.raceClassification === 'classic' ||
      r.id.toLowerCase().startsWith('classic-')
  );
  const shippedOthers = SHIPPED_COURSE_ROUTES.filter(
    (r) =>
      r.raceClassification !== 'classic' &&
      !r.id.toLowerCase().startsWith('classic-')
  );

  for (const r of [...savedRoutes, ...shippedClassics, ...shippedOthers]) {
    if (!r || !r.id || isStandardCalendarExcludedCategory(r.uciCategory)) continue;
    if (byId.has(r.id)) continue;
    const normName = normalizeRaceEventName(r.name);
    if (normName && byName.has(normName)) continue;
    byId.set(r.id, r);
    if (normName) byName.set(normName, r.id);
  }

  if (byId.size === 0) {
    byId.set(CLASSIC_ROUTE.id, CLASSIC_ROUTE);
  }
  return Array.from(byId.values());
}

/**
 * Returns all selectable stage races (shipped presets + saved custom tours + Men's Tour de France fallback).
 * Deduplicates by both ID and normalized name so saved custom tours replace same-named shipped presets cleanly.
 */
export function getAvailableSeasonStageRaces(
  division: TourDivision,
  savedCustomTours: StageRaceDefinition[] = [],
  savedRoutes: CourseRoute[] = []
): StageRaceDefinition[] {
  const byId = new Map<string, StageRaceDefinition>();
  const byName = new Map<string, string>();

  const registerTour = (tour: StageRaceDefinition) => {
    const normName = normalizeRaceEventName(tour.name);
    if (normName) {
      const prevId = byName.get(normName);
      if (prevId && prevId !== tour.id) {
        byId.delete(prevId);
      }
      byName.set(normName, tour.id);
    }
    byId.set(tour.id, tour);
  };

  for (const preset of STAGE_RACE_PRESETS) {
    if (!isStandardCalendarExcludedCategory(preset.preset.uciCategory)) {
      registerTour(preset.preset);
    }
  }
  for (const custom of savedCustomTours) {
    if (
      custom &&
      custom.id &&
      custom.stages?.length > 0 &&
      !isStandardCalendarExcludedCategory(custom.uciCategory)
    ) {
      registerTour(custom);
    }
  }
  const gtFinale = resolveGrandTourFinaleForDivision(
    division,
    savedCustomTours,
    getAvailableSeasonClassicRoutes(savedRoutes)
  );
  if (!byId.has(gtFinale.id) && !byName.has(normalizeRaceEventName(gtFinale.name))) {
    registerTour(gtFinale);
  }
  return Array.from(byId.values());
}

function isCandidateUnused(
  id: string,
  name: string,
  usedIds: Set<string>,
  usedNames: Set<string>
): boolean {
  if (usedIds.has(id)) return false;
  const norm = normalizeRaceEventName(name);
  if (norm && usedNames.has(norm)) return false;
  return true;
}

function markCandidateUsed(
  id: string,
  name: string,
  usedIds: Set<string>,
  usedNames: Set<string>
): void {
  usedIds.add(id);
  const norm = normalizeRaceEventName(name);
  if (norm) usedNames.add(norm);
}

function pickSeasonCourseByCategory(params: {
  customPool: ReadonlyArray<CourseRoute>;
  shippedPool: ReadonlyArray<CourseRoute>;
  targetCategory: UciRaceCategory;
  usedIds: Set<string>;
  usedNames: Set<string>;
  fallback: CourseRoute;
}): CourseRoute {
  const { customPool, shippedPool, targetCategory, usedIds, usedNames, fallback } = params;
  const order = getAdjacentUciCategories(targetCategory);

  for (const cat of order) {
    const customMatch = customPool.find(
      (r) =>
        isCandidateUnused(r.id, r.name, usedIds, usedNames) &&
        resolveUciRaceCategory({ uciCategory: r.uciCategory, id: r.id, name: r.name }) === cat
    );
    if (customMatch) {
      markCandidateUsed(customMatch.id, customMatch.name, usedIds, usedNames);
      return customMatch;
    }
    const shippedMatch = shippedPool.find(
      (r) =>
        isCandidateUnused(r.id, r.name, usedIds, usedNames) &&
        resolveUciRaceCategory({ uciCategory: r.uciCategory, id: r.id, name: r.name }) === cat
    );
    if (shippedMatch) {
      markCandidateUsed(shippedMatch.id, shippedMatch.name, usedIds, usedNames);
      return shippedMatch;
    }
  }

  const anyUnused = [...customPool, ...shippedPool].find((r) =>
    isCandidateUnused(r.id, r.name, usedIds, usedNames)
  );
  if (anyUnused) {
    markCandidateUsed(anyUnused.id, anyUnused.name, usedIds, usedNames);
    return anyUnused;
  }
  return fallback;
}

function pickSeasonTourByCategory(params: {
  customPool: ReadonlyArray<StageRaceDefinition>;
  shippedPool: ReadonlyArray<StageRaceDefinition>;
  targetCategory: UciRaceCategory;
  usedIds: Set<string>;
  usedNames: Set<string>;
  preferGrandTour?: boolean;
  excludeGrandTours?: boolean;
  fallback: StageRaceDefinition;
}): StageRaceDefinition {
  const {
    customPool,
    shippedPool,
    targetCategory,
    usedIds,
    usedNames,
    preferGrandTour,
    excludeGrandTours,
    fallback,
  } = params;
  const order = getAdjacentUciCategories(targetCategory);
  const lengthMatch = (t: StageRaceDefinition) => {
    if (preferGrandTour) return t.stages.length >= 8;
    if (excludeGrandTours) return t.stages.length >= 1 && t.stages.length < 8;
    return t.stages.length >= 1;
  };

  for (const cat of order) {
    const customMatch = customPool.find(
      (t) =>
        isCandidateUnused(t.id, t.name, usedIds, usedNames) &&
        lengthMatch(t) &&
        resolveUciRaceCategory({
          uciCategory: t.uciCategory,
          id: t.id,
          name: t.name,
          stageCount: t.stages.length,
        }) === cat
    );
    if (customMatch) {
      markCandidateUsed(customMatch.id, customMatch.name, usedIds, usedNames);
      return customMatch;
    }
    const shippedMatch = shippedPool.find(
      (t) =>
        isCandidateUnused(t.id, t.name, usedIds, usedNames) &&
        lengthMatch(t) &&
        resolveUciRaceCategory({
          uciCategory: t.uciCategory,
          id: t.id,
          name: t.name,
          stageCount: t.stages.length,
        }) === cat
    );
    if (shippedMatch) {
      markCandidateUsed(shippedMatch.id, shippedMatch.name, usedIds, usedNames);
      return shippedMatch;
    }
  }

  if (preferGrandTour || excludeGrandTours) {
    return pickSeasonTourByCategory({
      ...params,
      preferGrandTour: false,
      excludeGrandTours: false,
    });
  }

  const anyUnused = [...customPool, ...shippedPool].find((t) =>
    isCandidateUnused(t.id, t.name, usedIds, usedNames)
  );
  if (anyUnused) {
    markCandidateUsed(anyUnused.id, anyUnused.name, usedIds, usedNames);
    return anyUnused;
  }
  return fallback;
}

/**
 * Builds the default 9-event Season calendar:
 * Stage Race 1 -> Classic 1 -> Classic 2 -> Monument 1 -> Stage Race 2 -> Classic 3 -> Classic 4 -> Monument 2 -> Tour de France / Tour de France Femmes
 */
export function buildDefaultSeasonCalendar(
  division: TourDivision,
  savedRoutes: CourseRoute[] = [],
  savedCustomTours: StageRaceDefinition[] = [],
  campaignLevel: SeasonCampaignLevel = 'mixed'
): SeasonCalendarEvent[] {
  const allRoutes = getAvailableSeasonClassicRoutes(savedRoutes);
  const allTours = getAvailableSeasonStageRaces(division, savedCustomTours, savedRoutes);
  const grandTourFinale = resolveGrandTourFinaleForDivision(
    division,
    savedCustomTours,
    allRoutes
  );

  // Shorter stage races (prefer non-Grand Tour stage races like Tour Down Under, Tirreno-Adriatico, Itzulia Basque Country)
  const shorterTours = allTours.filter(
    (t) =>
      t.id !== grandTourFinale.id &&
      normalizeRaceEventName(t.name) !== normalizeRaceEventName(grandTourFinale.name) &&
      !t.name.toLowerCase().includes('tour de france')
  );

  let stageRace1: StageRaceDefinition;
  let stageRace2: StageRaceDefinition;
  let finaleTour: StageRaceDefinition;
  let classic1: CourseRoute;
  let classic2: CourseRoute;
  let monument1: CourseRoute;
  let classic3: CourseRoute;
  let classic4: CourseRoute;
  let monument2: CourseRoute;

  const isWomens = division === 'womens';
  const matchesDivisionTour = (t: StageRaceDefinition): boolean => {
    if (t.isCustom) return true;
    const nameLower = t.name.toLowerCase();
    const isFemmes = nameLower.includes('femmes');
    const isTdf = nameLower.includes('tour de france');
    if (isWomens && isTdf && !isFemmes) return false;
    if (!isWomens && isFemmes) return false;
    return true;
  };

  if (campaignLevel !== 'mixed') {
    const customRoutes = savedRoutes.filter(
      (r) => r && r.id && !isStandardCalendarExcludedCategory(r.uciCategory)
    );
    const shippedClassicRoutes = SHIPPED_COURSE_ROUTES.filter(
      (r) =>
        !isStandardCalendarExcludedCategory(r.uciCategory) &&
        (r.raceClassification === 'classic' || r.id.toLowerCase().startsWith('classic-'))
    );
    const shippedOtherRoutes = SHIPPED_COURSE_ROUTES.filter(
      (r) =>
        !isStandardCalendarExcludedCategory(r.uciCategory) &&
        r.raceClassification !== 'classic' &&
        !r.id.toLowerCase().startsWith('classic-')
    );
    const shippedRoutePool = [...shippedClassicRoutes, ...shippedOtherRoutes];
    const customTourPool = savedCustomTours.filter(
      (t) =>
        t &&
        t.id &&
        t.stages?.length > 0 &&
        !isStandardCalendarExcludedCategory(t.uciCategory)
    );
    const shippedTourPool = STAGE_RACE_PRESETS.map((p) => p.preset).filter(
      (t) => !isStandardCalendarExcludedCategory(t.uciCategory) && matchesDivisionTour(t)
    );

    const usedRouteIds = new Set<string>();
    const usedRouteNames = new Set<string>();
    const usedTourIds = new Set<string>();
    const usedTourNames = new Set<string>();
    const fallbackRoute = allRoutes[0] || CLASSIC_ROUTE;
    const fallbackTour = shorterTours[0] || allTours[0] || grandTourFinale;

    finaleTour =
      campaignLevel === 'worldtour'
        ? grandTourFinale
        : pickSeasonTourByCategory({
            customPool: customTourPool,
            shippedPool: shippedTourPool,
            targetCategory: campaignLevel,
            usedIds: usedTourIds,
            usedNames: usedTourNames,
            preferGrandTour: false,
            fallback: grandTourFinale,
          });
    markCandidateUsed(finaleTour.id, finaleTour.name, usedTourIds, usedTourNames);

    stageRace1 = pickSeasonTourByCategory({
      customPool: customTourPool,
      shippedPool: shippedTourPool,
      targetCategory: campaignLevel,
      usedIds: usedTourIds,
      usedNames: usedTourNames,
      excludeGrandTours: true,
      fallback: fallbackTour,
    });
    const unusedFallbackTour =
      shorterTours.find((t) =>
        isCandidateUnused(t.id, t.name, usedTourIds, usedTourNames)
      ) ||
      allTours.find((t) =>
        isCandidateUnused(t.id, t.name, usedTourIds, usedTourNames)
      ) ||
      stageRace1;
    stageRace2 = pickSeasonTourByCategory({
      customPool: customTourPool,
      shippedPool: shippedTourPool,
      targetCategory: campaignLevel,
      usedIds: usedTourIds,
      usedNames: usedTourNames,
      excludeGrandTours: true,
      fallback: unusedFallbackTour,
    });

    classic1 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
    classic2 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
    monument1 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
    classic3 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
    classic4 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
    monument2 = pickSeasonCourseByCategory({
      customPool: customRoutes,
      shippedPool: shippedRoutePool,
      targetCategory: campaignLevel,
      usedIds: usedRouteIds,
      usedNames: usedRouteNames,
      fallback: fallbackRoute,
    });
  } else {
    const usedTourIds = new Set<string>();
    const usedTourNames = new Set<string>();
    finaleTour = grandTourFinale;
    markCandidateUsed(finaleTour.id, finaleTour.name, usedTourIds, usedTourNames);

    const pickNextMixedTour = (fallback: StageRaceDefinition): StageRaceDefinition => {
      const next =
        shorterTours.find((t) =>
          isCandidateUnused(t.id, t.name, usedTourIds, usedTourNames)
        ) ||
        allTours.find((t) =>
          isCandidateUnused(t.id, t.name, usedTourIds, usedTourNames)
        );
      if (next) {
        markCandidateUsed(next.id, next.name, usedTourIds, usedTourNames);
        return next;
      }
      return fallback;
    };

    stageRace1 = pickNextMixedTour(allTours[0] || grandTourFinale);
    stageRace2 = pickNextMixedTour(stageRace1);

    const usedRouteIds = new Set<string>();
    const usedRouteNames = new Set<string>();
    const findRoute = (idSubstring: string, fallbackIdx: number): CourseRoute => {
      const matched = allRoutes.find(
        (r) =>
          isCandidateUnused(r.id, r.name, usedRouteIds, usedRouteNames) &&
          (r.id.toLowerCase().includes(idSubstring) ||
            r.name.toLowerCase().includes(idSubstring))
      );
      if (matched) {
        markCandidateUsed(matched.id, matched.name, usedRouteIds, usedRouteNames);
        return matched;
      }
      const anyUnused = allRoutes.find((r) =>
        isCandidateUnused(r.id, r.name, usedRouteIds, usedRouteNames)
      );
      if (anyUnused) {
        markCandidateUsed(anyUnused.id, anyUnused.name, usedRouteIds, usedRouteNames);
        return anyUnused;
      }
      return allRoutes[fallbackIdx % allRoutes.length] || CLASSIC_ROUTE;
    };

    // Default 4 Classics & 2 Monuments from built-in classics
    // Keep true Monuments (Paris-Roubaix, Liège-Bastogne-Liège) in Monument slots and WT Classics in Classic slots
    classic1 = findRoute('strade-bianche', 0);
    classic2 = findRoute('fleche-wallon', 1);
    monument1 = findRoute('paris-roubaix', 2);
    classic3 = findRoute('tro-bro-leon', 3);
    classic4 = findRoute('philly', 4);
    monument2 = findRoute('li-ge-bastogne', 5);
  }

  const resolveRouteCat = (r: CourseRoute, isMonument = false): UciRaceCategory =>
    resolveUciRaceCategory({
      uciCategory: r.uciCategory,
      id: r.id,
      name: r.name,
      isMonument,
    });

  const resolveTourCat = (t: StageRaceDefinition, isGrandTour = false): UciRaceCategory =>
    resolveUciRaceCategory({
      uciCategory: t.uciCategory,
      id: t.id,
      name: t.name,
      stageCount: t.stages.length,
      isGrandTour,
    });

  return SEASON_CALENDAR_SEQUENCE.map((slot) => {
    const blockIndex = slot.eventIndex + 1;
    if (slot.eventIndex === 0) {
      return {
        eventIndex: 0,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveTourCat(stageRace1),
        slotLabel: slot.slotLabel,
        title: stageRace1.name,
        opponentMode: slot.opponentMode,
        tour: stageRace1,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 1) {
      return {
        eventIndex: 1,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(classic1),
        slotLabel: slot.slotLabel,
        title: classic1.name,
        opponentMode: slot.opponentMode,
        route: classic1,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 2) {
      return {
        eventIndex: 2,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(classic2),
        slotLabel: slot.slotLabel,
        title: classic2.name,
        opponentMode: slot.opponentMode,
        route: classic2,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 3) {
      return {
        eventIndex: 3,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(monument1, campaignLevel === 'mixed'),
        slotLabel: slot.slotLabel,
        title: monument1.name,
        opponentMode: slot.opponentMode,
        route: monument1,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 4) {
      return {
        eventIndex: 4,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveTourCat(stageRace2),
        slotLabel: slot.slotLabel,
        title: stageRace2.name,
        opponentMode: slot.opponentMode,
        tour: stageRace2,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 5) {
      return {
        eventIndex: 5,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(classic3),
        slotLabel: slot.slotLabel,
        title: classic3.name,
        opponentMode: slot.opponentMode,
        route: classic3,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 6) {
      return {
        eventIndex: 6,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(classic4),
        slotLabel: slot.slotLabel,
        title: classic4.name,
        opponentMode: slot.opponentMode,
        route: classic4,
        status: 'upcoming',
      };
    }
    if (slot.eventIndex === 7) {
      return {
        eventIndex: 7,
        blockIndex,
        slotType: slot.slotType,
        tier: slot.tier,
        uciCategory: resolveRouteCat(monument2, campaignLevel === 'mixed'),
        slotLabel: slot.slotLabel,
        title: monument2.name,
        opponentMode: slot.opponentMode,
        route: monument2,
        status: 'upcoming',
      };
    }
    return {
      eventIndex: 8,
      blockIndex,
      slotType: 'grand-tour',
      tier: slot.tier,
      uciCategory: resolveTourCat(finaleTour, campaignLevel === 'mixed'),
      slotLabel: slot.slotLabel,
      title: finaleTour.name,
      opponentMode: 'grand-tour-top5',
      tour: finaleTour,
      status: 'upcoming',
    };
  });
}

/**
 * Initializes a brand-new SeasonSaveData with all teams and riders in the division
 * seeded in the persistent leaderboards.
 */
export function createNewSeasonSaveData(params: {
  slotIndex: SeasonSlotIndex;
  seasonName?: string;
  division: TourDivision;
  userTeamName: string;
  difficulty: DifficultyLevel;
  campaignLevel?: SeasonCampaignLevel;
  calendar: SeasonCalendarEvent[];
  ridersPerTeam?: number;
}): SeasonSaveData {
  const { slotIndex, division, userTeamName, difficulty, calendar } = params;
  const campaignLevel: SeasonCampaignLevel = params.campaignLevel ?? 'mixed';
  const squadSize =
    params.ridersPerTeam !== undefined
      ? clampCustomTeamSize(params.ridersPerTeam, division)
      : getDefaultTeamSizeForDivision(division);
  const roster = getRosterForDivision(division);
  const teamSummaries = getWorldTourTeamSummaries(squadSize, division);

  const teamStandings: Record<string, SeasonTeamStanding> = {};
  for (const summary of teamSummaries) {
    teamStandings[summary.teamName] = {
      teamName: summary.teamName,
      jerseyColor: summary.palette.jersey,
      accentColor: summary.palette.accent,
      points: 0,
      stageWins: 0,
      classicWins: 0,
      monumentWins: 0,
      gcWins: 0,
      sprintJerseys: 0,
      komJerseys: 0,
      podiums: 0,
      isUserTeam: summary.teamName === userTeamName,
    };
  }

  // Ensure userTeamName is present even if custom roster has fewer riders
  if (!teamStandings[userTeamName]) {
    const pal = getTeamPalette(userTeamName, division);
    teamStandings[userTeamName] = {
      teamName: userTeamName,
      jerseyColor: pal.jersey,
      accentColor: pal.accent,
      points: 0,
      stageWins: 0,
      classicWins: 0,
      monumentWins: 0,
      gcWins: 0,
      sprintJerseys: 0,
      komJerseys: 0,
      podiums: 0,
      isUserTeam: true,
    };
  }

  const riderStandings: Record<string, SeasonRiderStanding> = {};
  const fatiguedRiderIds: Record<string, SeasonRiderFatigueState> = {};
  for (const pro of roster) {
    const rating = calculateRiderRating(pro, division).rating;
    const pal = getTeamPalette(pro.team, division);
    riderStandings[pro.id] = {
      riderId: pro.id,
      riderName: pro.name,
      teamName: pro.team,
      nationality: pro.nationality,
      jerseyColor: pal.jersey,
      rating,
      phenotype: pro.phenotype,
      points: 0,
      stageWins: 0,
      classicWins: 0,
      monumentWins: 0,
      gcWins: 0,
      sprintJerseys: 0,
      komJerseys: 0,
      podiums: 0,
      eventsEntered: 0,
      isUserTeam: pro.team === userTeamName,
    };
    fatiguedRiderIds[pro.id] = {
      riderId: pro.id,
      fatigue: 0,
      startingGlycogenPct: 1.0,
      fatigued: false,
      lastGlycogenPercent: 100,
      lastTotalWPrimeBurned: 0,
      lastStageLoad: 0,
      updatedAtEventIndex: 0,
    };
  }

  const normalizedCalendar: SeasonCalendarEvent[] = calendar.map((evt, idx) => {
    const seq = SEASON_CALENDAR_SEQUENCE[idx] || SEASON_CALENDAR_SEQUENCE[0];
    return {
      ...evt,
      eventIndex: idx,
      blockIndex: evt.blockIndex ?? idx + 1,
      slotType: seq.slotType,
      tier: seq.tier,
      uciCategory:
        evt.uciCategory ??
        resolveUciRaceCategory({
          uciCategory: evt.route?.uciCategory ?? evt.tour?.uciCategory,
          tier: seq.tier,
          isMonument: seq.slotType === 'monument',
          isGrandTour: seq.slotType === 'grand-tour',
          id: evt.route?.id ?? evt.tour?.id,
          name: evt.title,
          stageCount: evt.tour?.stages.length,
        }),
      slotLabel: seq.slotLabel,
      opponentMode: seq.opponentMode,
      status: idx === 0 ? 'in-progress' : 'upcoming',
    };
  });

  const aiRoleProfilesByRiderId = computeSeasonAiTeamRoleProfiles(roster, {
    division,
  });

  const levelLabel =
    campaignLevel === 'worldtour'
      ? 'WorldTour'
      : campaignLevel === 'proseries'
        ? 'ProSeries'
        : campaignLevel === 'class1'
          ? 'Class 1'
          : 'WorldTour';
  const defaultSeasonName =
    params.seasonName?.trim() ||
    `${division === 'womens' ? "Women's" : "Men's"} ${levelLabel} Season`;

  return {
    version: 1,
    slotIndex,
    seasonName: defaultSeasonName,
    division,
    userTeamName,
    difficulty,
    campaignLevel,
    currentEventIndex: 0,
    status: 'in-progress',
    ridersPerTeam: squadSize,
    calendar: normalizedCalendar,
    activeStageRaceSave: null,
    activeClassicMidRideId: null,
    teamStandings,
    riderStandings,
    fatiguedRiderIds,
    aiRoleProfilesByRiderId,
    eventResultsLog: [],
    updatedAt: Date.now(),
  };
}

/**
 * Computes post-stage physiological strain (stageLoad):
 * stageLoad = ((1 - endGlycogenPct) * 12) + ((totalWPrimeBurned / baseWPrimeMax) * 4)
 */
export function computeStageLoad(
  paramsOrEndGlycogenPct:
    | {
        endGlycogenPct: number;
        totalWPrimeBurned: number;
        baseWPrimeMax: number;
      }
    | number,
  totalWPrimeBurnedArg?: number,
  baseWPrimeMaxArg?: number
): number {
  const params =
    typeof paramsOrEndGlycogenPct === 'number'
      ? {
          endGlycogenPct: paramsOrEndGlycogenPct,
          totalWPrimeBurned: totalWPrimeBurnedArg ?? 0,
          baseWPrimeMax: baseWPrimeMaxArg ?? BASE_W_PRIME_JOULES,
        }
      : paramsOrEndGlycogenPct;
  const clampedEndGlyc = Math.max(
    0,
    Math.min(1, Number.isFinite(params.endGlycogenPct) ? params.endGlycogenPct : 1)
  );
  const safeBurned = Math.max(
    0,
    Number.isFinite(params.totalWPrimeBurned) ? params.totalWPrimeBurned : 0
  );
  const safeBaseWPrime = Math.max(
    1,
    Number.isFinite(params.baseWPrimeMax) && params.baseWPrimeMax > 0
      ? params.baseWPrimeMax
      : BASE_W_PRIME_JOULES
  );
  const load = (1 - clampedEndGlyc) * 12 + (safeBurned / safeBaseWPrime) * 4;
  return Math.round(Math.max(0, load) * 100) / 100;
}

export interface EffectiveFatiguePhysiology {
  fatigue: number; // 0..100
  fatigueFraction: number; // 0..1 (f = fatigue / 100)
  startingGlycogenPct: number; // 0.80..1.00
  baseCP: number;
  effectiveCP: number;
  cpMultiplier: number; // 1 - 0.08 * f
  cpPenaltyPct: number; // 0..8 (%)
  cpPenaltyPercent: number; // 0..8 (%)
  baseWPrimeMax: number;
  effectiveWPrimeMax: number;
  wPrimeMultiplier: number; // 1 - 0.30 * f
  wPrimePenaltyPct: number; // 0..30 (%)
  wPrimePenaltyPercent: number; // 0..30 (%)
  baseSprintPower: number;
  effectiveSprintPower: number;
  sprintMultiplier: number; // 1 - 0.20 * f
  sprintPenaltyPct: number; // 0..20 (%)
  sprintPenaltyPercent: number; // 0..20 (%)
  startingGlycogenPercent: number; // 80..100
  glycogenPenaltyPct: number; // 0..20 (%)
  glycogenPenaltyPercent: number; // 0..20 (%)
}

/**
 * Computes pre-race effective rider stats from persistent fatigue (0..100) and startingGlycogenPct (0.80..1.00):
 * - Effective Critical Power (CP): baseCP * (1 - 0.08 * f) (max -8% at 100 fatigue)
 * - Effective W' Maximum: baseWPrimeMax * (1 - 0.30 * f) (max -30% at 100 fatigue)
 * - Effective Sprint Power: baseSprintPower * (1 - 0.20 * f) (max -20% at 100 fatigue)
 * - Starting Glycogen: baseMaxGlycogen * startingGlycogenPct
 */
export function computeEffectivePhysiologyForFatigue(params: {
  baseCP: number;
  baseWPrimeMax: number;
  baseSprintPower: number;
  fatigue?: number;
  startingGlycogenPct?: number;
  baseMaxGlycogen?: number;
}): EffectiveFatiguePhysiology {
  const fatigue = Math.max(
    SEASON_MIN_FATIGUE,
    Math.min(
      SEASON_MAX_FATIGUE,
      Number.isFinite(params.fatigue) ? Number(params.fatigue) : 0
    )
  );
  const f = fatigue / 100;
  const startingGlycogenPct = Math.max(
    SEASON_MIN_STARTING_GLYCOGEN_PCT,
    Math.min(
      SEASON_MAX_STARTING_GLYCOGEN_PCT,
      Number.isFinite(params.startingGlycogenPct)
        ? Number(params.startingGlycogenPct)
        : 1.0
    )
  );
  const baseMaxGlycogen = params.baseMaxGlycogen ?? 100;

  const cpMultiplier = 1 - SEASON_FATIGUE_MAX_CP_PENALTY * f;
  const wPrimeMultiplier = 1 - SEASON_FATIGUE_MAX_WPRIME_PENALTY * f;
  const sprintMultiplier = 1 - SEASON_FATIGUE_MAX_SPRINT_PENALTY * f;

  const effectiveCP = Math.round(params.baseCP * cpMultiplier);
  const effectiveWPrimeMax = Math.round(params.baseWPrimeMax * wPrimeMultiplier);
  const effectiveSprintPower = Math.round(params.baseSprintPower * sprintMultiplier);
  const startingGlycogenPercent =
    Math.round(baseMaxGlycogen * startingGlycogenPct * 10) / 10;

  const cpPenaltyPct = Math.round(SEASON_FATIGUE_MAX_CP_PENALTY * f * 1000) / 10;
  const wPrimePenaltyPct = Math.round(SEASON_FATIGUE_MAX_WPRIME_PENALTY * f * 1000) / 10;
  const sprintPenaltyPct = Math.round(SEASON_FATIGUE_MAX_SPRINT_PENALTY * f * 1000) / 10;
  const glycogenPenaltyPct = Math.round((1 - startingGlycogenPct) * 1000) / 10;

  return {
    fatigue: Math.round(fatigue * 100) / 100,
    fatigueFraction: f,
    startingGlycogenPct: Math.round(startingGlycogenPct * 10000) / 10000,
    baseCP: params.baseCP,
    effectiveCP,
    cpMultiplier,
    cpPenaltyPct,
    cpPenaltyPercent: cpPenaltyPct,
    baseWPrimeMax: params.baseWPrimeMax,
    effectiveWPrimeMax,
    wPrimeMultiplier,
    wPrimePenaltyPct,
    wPrimePenaltyPercent: wPrimePenaltyPct,
    baseSprintPower: params.baseSprintPower,
    effectiveSprintPower,
    sprintMultiplier,
    sprintPenaltyPct,
    sprintPenaltyPercent: sprintPenaltyPct,
    startingGlycogenPercent,
    glycogenPenaltyPct,
    glycogenPenaltyPercent: glycogenPenaltyPct,
  };
}

/**
 * Returns the normalized SeasonRiderFatigueState for a rider ID (defaulting to fatigue: 0, startingGlycogenPct: 1.0).
 * Accepts either (riderId, fatiguedRiderIds) or (fatiguedRiderIds, riderId).
 */
export function getRiderSeasonFatigueState(
  arg1: string | Record<string, SeasonRiderFatigueState> | undefined,
  arg2?: Record<string, SeasonRiderFatigueState> | string | undefined
): SeasonRiderFatigueState {
  const riderId = typeof arg1 === 'string' ? arg1 : typeof arg2 === 'string' ? arg2 : '';
  const fatiguedRiderIds =
    typeof arg1 === 'object' && arg1 !== null
      ? arg1
      : typeof arg2 === 'object' && arg2 !== null
      ? arg2
      : undefined;
  const canonical = resolveCanonicalRiderId(riderId);
  const raw = fatiguedRiderIds?.[canonical] || fatiguedRiderIds?.[riderId];
  const fatigue =
    typeof raw?.fatigue === 'number' && Number.isFinite(raw.fatigue)
      ? Math.max(0, Math.min(100, Math.round(raw.fatigue * 100) / 100))
      : raw?.fatigued
      ? 25
      : 0;
  const startingGlycogenPct =
    typeof raw?.startingGlycogenPct === 'number' &&
    Number.isFinite(raw.startingGlycogenPct)
      ? Math.max(
          0.8,
          Math.min(1.0, Math.round(raw.startingGlycogenPct * 10000) / 10000)
        )
      : 1.0;

  return {
    riderId: canonical,
    fatigue,
    startingGlycogenPct,
    fatigued: fatigue > 0,
    lastGlycogenPercent:
      typeof raw?.lastGlycogenPercent === 'number' &&
      Number.isFinite(raw.lastGlycogenPercent)
        ? raw.lastGlycogenPercent
        : 100,
    lastTotalWPrimeBurned: raw?.lastTotalWPrimeBurned,
    lastStageLoad: raw?.lastStageLoad,
    updatedAtEventIndex: raw?.updatedAtEventIndex ?? 0,
    updatedAtStageNumber: raw?.updatedAtStageNumber,
  };
}

/**
 * Computes effective physiology for a pro rider definition given the current Season fatigue map.
 */
export function getEffectiveProRiderPhysiology(
  pro: {
    id: string;
    criticalPower: number;
    phenotype: string;
    wPrimeJoules?: number;
    maxSprintPower?: number;
  },
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined
): EffectiveFatiguePhysiology {
  const baseWPrimeMax = resolveRiderWPrimeJoules(pro);
  const baseSprintPower = getProRiderSprintPower(pro);
  const state = getRiderSeasonFatigueState(pro.id, fatiguedRiderIds);
  return computeEffectivePhysiologyForFatigue({
    baseCP: pro.criticalPower,
    baseWPrimeMax,
    baseSprintPower,
    fatigue: state.fatigue,
    startingGlycogenPct: state.startingGlycogenPct,
  });
}

export interface FatigueVisualBand {
  level: 'fresh' | 'light' | 'moderate' | 'heavy';
  band: 'fresh' | 'light' | 'moderate' | 'heavy';
  label: string;
  shortLabel: string;
  colorHex: string;
  textClass: string;
  badgeClass: string;
  barClass: string;
  badgeBgClass: string;
  badgeTextClass: string;
  badgeBorderClass: string;
  barColorClass: string;
}

/**
 * Maps a 0..100 fatigue value onto a color-coded visual band (green/yellow/orange/red).
 */
export function getFatigueVisualBand(fatigue: number): FatigueVisualBand {
  const f = Math.max(0, Math.min(100, Number.isFinite(fatigue) ? fatigue : 0));
  if (f < 15) {
    return {
      level: 'fresh',
      band: 'fresh',
      label: 'Fresh',
      shortLabel: 'FRESH',
      colorHex: '#34d399',
      textClass: 'text-emerald-300',
      badgeClass: 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40',
      barClass: 'bg-emerald-400',
      badgeBgClass: 'bg-emerald-950/80',
      badgeTextClass: 'text-emerald-300',
      badgeBorderClass: 'border-emerald-500/40',
      barColorClass: 'bg-emerald-400',
    };
  }
  if (f < 40) {
    return {
      level: 'light',
      band: 'light',
      label: 'Light Strain',
      shortLabel: 'LIGHT',
      colorHex: '#fbbf24',
      textClass: 'text-amber-300',
      badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-500/50',
      barClass: 'bg-amber-400',
      badgeBgClass: 'bg-amber-950/80',
      badgeTextClass: 'text-amber-300',
      badgeBorderClass: 'border-amber-500/50',
      barColorClass: 'bg-amber-400',
    };
  }
  if (f < 70) {
    return {
      level: 'moderate',
      band: 'moderate',
      label: 'Tired',
      shortLabel: 'TIRED',
      colorHex: '#fb923c',
      textClass: 'text-orange-300',
      badgeClass: 'bg-orange-950/80 text-orange-300 border-orange-500/50',
      barClass: 'bg-orange-400',
      badgeBgClass: 'bg-orange-950/80',
      badgeTextClass: 'text-orange-300',
      badgeBorderClass: 'border-orange-500/50',
      barColorClass: 'bg-orange-400',
    };
  }
  return {
    level: 'heavy',
    band: 'heavy',
    label: 'Exhausted',
    shortLabel: 'HEAVY',
    colorHex: '#f87171',
    textClass: 'text-rose-300',
    badgeClass: 'bg-rose-950/80 text-rose-300 border-rose-500/60',
    barClass: 'bg-rose-500',
    badgeBgClass: 'bg-rose-950/80',
    badgeTextClass: 'text-rose-300',
    badgeBorderClass: 'border-rose-500/60',
    barColorClass: 'bg-rose-500',
  };
}

// ============================================================================
// Season Mode AI Team Role Tagging, Lookahead Fatigue Gate, and EV Selection
// ============================================================================

/**
 * Checks whether a rider's phenotype qualifies them as a potential GC / TDF leader
 * (must include Climber, All-Rounder, or GC phenotype tokens).
 */
export function hasGcCaliberLeaderPhenotype(phenotype?: string): boolean {
  if (!phenotype) return false;
  const tokens = phenotype
    .toLowerCase()
    .split(/[\/,+&]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const hasGcOrClimbOrAllRounder = tokens.some(
    (t) =>
      t === 'climber' ||
      t === 'all-rounder' ||
      t === 'allrounder' ||
      t === 'gc' ||
      t.includes('climber') ||
      t.includes('all-rounder')
  );
  if (!hasGcOrClimbOrAllRounder) return false;
  // Pure sprinters without GC/Climber/All-Rounder tokens are excluded above;
  // if a rider is primary Sprinter with no GC/Climber token, exclude them.
  if (
    tokens[0] === 'sprinter' &&
    !tokens.some((t) => t === 'gc' || t === 'climber' || t === 'all-rounder')
  ) {
    return false;
  }
  return true;
}

/**
 * Computes season-start AI Rider Role Profiles per team:
 * - TDF Leader(s): The team's top 1-2 riders by baseCP / climbing rating, ONLY assigned if
 *   the rider has a Climber / All-Rounder / GC phenotype AND is a competitive GC-caliber rider
 *   (so smaller ProTeams don't bench their best riders for a TDF GC they aren't contending for).
 * - Classics Leader(s): The team's top 1-2 riders by combined baseSprintPower + baseWPrimeMax / puncheur rating.
 * - Dual tags allowed: Top versatile superstars (e.g. Pogačar, Kopecky) can hold both tags.
 * - Support / Depth: All remaining riders on the roster.
 */
export function computeSeasonAiTeamRoleProfiles(
  divisionOrRoster: TourDivision | ReadonlyArray<ProRiderDefinition> = 'mens',
  options?: {
    division?: TourDivision;
    minGcCaliberRating?: number;
  }
): Record<string, SeasonAiRiderRoleProfile> {
  const division: TourDivision =
    typeof divisionOrRoster === 'string'
      ? divisionOrRoster
      : options?.division ?? 'mens';
  const roster: ReadonlyArray<ProRiderDefinition> =
    typeof divisionOrRoster === 'string'
      ? getRosterForDivision(divisionOrRoster)
      : divisionOrRoster;
  const minGcCaliberRating =
    options?.minGcCaliberRating ??
    (division === 'womens'
      ? SEASON_MIN_GC_CALIBER_RATING_WOMENS
      : SEASON_MIN_GC_CALIBER_RATING_MENS);

  const byTeam = new Map<
    string,
    Array<{
      pro: ProRiderDefinition;
      canonicalId: string;
      rating: number;
      baseCP: number;
      baseWPrimeMax: number;
      baseSprintPower: number;
      wkg: number;
      tdfScore: number;
      classicsScore: number;
      isGcPhenotype: boolean;
    }>
  >();

  for (const pro of roster) {
    const canonicalId = resolveCanonicalRiderId(pro.id);
    const rating = calculateRiderRating(pro, division).rating;
    const baseCP = pro.criticalPower;
    const baseWPrimeMax = resolveRiderWPrimeJoules(pro);
    const baseSprintPower = getProRiderSprintPower(pro);
    const weight = Math.max(40, pro.weightKg || 68);
    const wkg = baseCP / weight;
    const lowerPheno = (pro.phenotype || '').toLowerCase();

    const isGcPhenotype = hasGcCaliberLeaderPhenotype(pro.phenotype);
    const hasClimber = lowerPheno.includes('climber') || lowerPheno.includes('gc');
    const hasAllRounder = lowerPheno.includes('all-rounder');
    const hasClassicsOrPunchOrSprint =
      lowerPheno.includes('puncheur') ||
      lowerPheno.includes('sprinter') ||
      lowerPheno.includes('classics') ||
      lowerPheno.includes('rouleur') ||
      lowerPheno.includes('cross') ||
      lowerPheno.includes('mtb');

    const tdfScore =
      Math.round(
        (baseCP * 0.45 +
          wkg * 42 +
          rating * 0.65 +
          (hasAllRounder ? 10 : hasClimber ? 12 : 0)) *
          100
      ) / 100;

    const specialtyClassicsBonus =
      (lowerPheno.includes('puncheur') ? 8 : 0) +
      (lowerPheno.includes('sprinter') ? 6 : 0) +
      (lowerPheno.includes('classics') ? 8 : 0) +
      (lowerPheno.includes('all-rounder') ? 6 : 0) +
      (lowerPheno.includes('rouleur') ? 4 : 0) +
      (lowerPheno.includes('cross') || lowerPheno.includes('mtb') ? 4 : 0);

    const classicsScore =
      Math.round(
        ((baseSprintPower / 100) * 2.2 +
          (baseWPrimeMax / 1000) * 1.8 +
          rating * 1.15 +
          specialtyClassicsBonus +
          (hasClassicsOrPunchOrSprint ? 4 : 0)) *
          100
      ) / 100;

    const list = byTeam.get(pro.team) || [];
    list.push({
      pro,
      canonicalId,
      rating,
      baseCP,
      baseWPrimeMax,
      baseSprintPower,
      wkg,
      tdfScore,
      classicsScore,
      isGcPhenotype,
    });
    byTeam.set(pro.team, list);
  }

  const profilesByRiderId: Record<string, SeasonAiRiderRoleProfile> = {};

  for (const [teamName, teamRiders] of byTeam.entries()) {
    // 1. Identify top 1-2 TDF Leaders by baseCP / climbing rating who meet GC-caliber phenotype & rating
    const sortedByTdf = [...teamRiders].sort((a, b) => {
      if (Math.abs(b.tdfScore - a.tdfScore) > 0.01) return b.tdfScore - a.tdfScore;
      return b.baseCP - a.baseCP;
    });
    const tdfLeaderIds = new Set<string>();
    for (const candidate of sortedByTdf.slice(0, 2)) {
      if (candidate.isGcPhenotype && candidate.rating >= minGcCaliberRating) {
        tdfLeaderIds.add(candidate.canonicalId);
      }
    }

    // 2. Identify top 1-2 Classics Leaders by combined baseSprintPower + baseWPrimeMax / puncheur rating
    const sortedByClassics = [...teamRiders].sort((a, b) => {
      if (Math.abs(b.classicsScore - a.classicsScore) > 0.01) {
        return b.classicsScore - a.classicsScore;
      }
      return b.baseSprintPower - a.baseSprintPower;
    });
    const classicsLeaderIds = new Set<string>(
      sortedByClassics.slice(0, Math.min(2, sortedByClassics.length)).map((c) => c.canonicalId)
    );

    for (const item of teamRiders) {
      const isTdfLeader = tdfLeaderIds.has(item.canonicalId);
      const isClassicsLeader = classicsLeaderIds.has(item.canonicalId);
      const tags: SeasonAiLeaderTag[] = [];
      if (isTdfLeader) tags.push('tdf-leader');
      if (isClassicsLeader) tags.push('classics-leader');
      if (tags.length === 0) tags.push('support');

      const primaryRole: SeasonAiLeaderTag =
        isTdfLeader && isClassicsLeader
          ? item.tdfScore >= item.classicsScore
            ? 'tdf-leader'
            : 'classics-leader'
          : isTdfLeader
          ? 'tdf-leader'
          : isClassicsLeader
          ? 'classics-leader'
          : 'support';

      const profile: SeasonAiRiderRoleProfile = {
        riderId: item.canonicalId,
        teamName,
        isTdfLeader,
        isClassicsLeader,
        tags,
        primaryRole,
        tdfScore: item.tdfScore,
        classicsScore: item.classicsScore,
      };
      profilesByRiderId[item.canonicalId] = profile;
      profilesByRiderId[item.pro.id] = profile;
    }
  }

  return profilesByRiderId;
}

export interface SeasonLookaheadGateEvaluation {
  isRested: boolean;
  projectedArrivalFatigue: number;
  expectedLoad: number;
  guaranteedRecovery: number;
  matchingTier1EventIndex: number | null;
  matchingTier1SlotType: SeasonEventSlotType | null;
}

/**
 * Evaluates the Lookahead Fatigue Gate for a rider prior to a Season Mode event:
 * - Only applies on Tier 2 races ('classic' and 5-stage 'stage-race').
 *   On Tier 1 races ('monument' and 10-stage 'grand-tour'), never rests riders.
 * - Inspects the next 1-2 upcoming events on the calendar (currentEventIndex + 1 and currentEventIndex + 2).
 * - Checks if an upcoming event is a Tier 1 race that matches the rider's leader tag:
 *   - 'monument' matches a Classics Leader
 *   - 'grand-tour' matches a TDF Leader
 * - Estimates arrival fatigue at that Tier 1 race if the rider races today:
 *   - expectedLoad: +15 for a Classic, +40 net for a 5-stage race
 *   - guaranteedRecovery: sum of skip-recovery values of any events strictly between
 *     the current race and the upcoming Tier 1 target (-20 per skipped Classic, -45 per skipped 5-stage race)
 *   - projectedArrivalFatigue = Math.max(0, currentFatigue + expectedLoad - guaranteedRecovery)
 * - Gate: If projectedArrivalFatigue > 20, marks the rider as Rested (isRested = true).
 */
export function evaluateSeasonLookaheadFatigueGate(params: {
  roleProfile: Pick<SeasonAiRiderRoleProfile, 'isTdfLeader' | 'isClassicsLeader'> | undefined;
  currentFatigue: number;
  currentEventIndex: number;
  calendar: ReadonlyArray<Pick<SeasonCalendarEvent, 'eventIndex' | 'slotType' | 'tier' | 'route'>>;
}): SeasonLookaheadGateEvaluation {
  const { roleProfile, currentFatigue, currentEventIndex, calendar } = params;
  const clampedFatigue = Math.max(
    0,
    Math.min(100, Number.isFinite(currentFatigue) ? currentFatigue : 0)
  );
  const currentEvent = calendar[currentEventIndex];
  const currentTier = getSeasonEventTier(currentEvent);

  // No rest gate on Tier 1 races, true Monument routes (e.g. Milano-Sanremo even if custom-slotted),
  // or for riders with no Tier 1 leader tags
  const isTrueMonumentRoute = Boolean(
    currentEvent?.route && isMonumentCourse(currentEvent.route.id, currentEvent.route.name)
  );
  if (
    !currentEvent ||
    currentTier === 'tier-1' ||
    isTrueMonumentRoute ||
    !roleProfile ||
    (!roleProfile.isTdfLeader && !roleProfile.isClassicsLeader)
  ) {
    return {
      isRested: false,
      projectedArrivalFatigue: clampedFatigue,
      expectedLoad: 0,
      guaranteedRecovery: 0,
      matchingTier1EventIndex: null,
      matchingTier1SlotType: null,
    };
  }

  const expectedLoad =
    currentEvent.slotType === 'stage-race' || currentEvent.slotType === 'grand-tour'
      ? SEASON_LOOKAHEAD_EXPECTED_LOAD_5_STAGE
      : SEASON_LOOKAHEAD_EXPECTED_LOAD_CLASSIC;

  let worstProjectedArrivalFatigue = -1;
  let matchedIdx: number | null = null;
  let matchedSlotType: SeasonEventSlotType | null = null;
  let matchedGuaranteedRecovery = 0;

  for (let offset = 1; offset <= 2; offset++) {
    const targetIdx = currentEventIndex + offset;
    if (targetIdx >= calendar.length) break;
    const targetEvent = calendar[targetIdx];
    if (!targetEvent || getSeasonEventTier(targetEvent) !== 'tier-1') continue;

    const matchesMonument =
      targetEvent.slotType === 'monument' && roleProfile.isClassicsLeader;
    const matchesGrandTour =
      targetEvent.slotType === 'grand-tour' && roleProfile.isTdfLeader;

    if (!matchesMonument && !matchesGrandTour) continue;

    // Sum skip-recovery values of any events strictly between currentEventIndex and targetIdx
    let guaranteedRecovery = 0;
    for (let betweenIdx = currentEventIndex + 1; betweenIdx < targetIdx; betweenIdx++) {
      const betweenEvent = calendar[betweenIdx];
      if (!betweenEvent) continue;
      if (betweenEvent.slotType === 'stage-race') {
        guaranteedRecovery += SEASON_RECOVERY_SKIP_5_STAGE_RACE;
      } else if (
        betweenEvent.slotType === 'classic' ||
        betweenEvent.slotType === 'monument'
      ) {
        guaranteedRecovery += SEASON_RECOVERY_SKIP_CLASSIC;
      }
    }

    const projectedArrivalFatigue = Math.max(
      0,
      Math.round((clampedFatigue + expectedLoad - guaranteedRecovery) * 100) / 100
    );

    if (projectedArrivalFatigue > worstProjectedArrivalFatigue) {
      worstProjectedArrivalFatigue = projectedArrivalFatigue;
      matchedIdx = targetIdx;
      matchedSlotType = targetEvent.slotType;
      matchedGuaranteedRecovery = guaranteedRecovery;
    }
  }

  if (matchedIdx === null) {
    return {
      isRested: false,
      projectedArrivalFatigue: clampedFatigue,
      expectedLoad,
      guaranteedRecovery: 0,
      matchingTier1EventIndex: null,
      matchingTier1SlotType: null,
    };
  }

  return {
    isRested: worstProjectedArrivalFatigue > SEASON_LOOKAHEAD_FATIGUE_GATE_THRESHOLD,
    projectedArrivalFatigue: worstProjectedArrivalFatigue,
    expectedLoad,
    guaranteedRecovery: matchedGuaranteedRecovery,
    matchingTier1EventIndex: matchedIdx,
    matchingTier1SlotType: matchedSlotType,
  };
}

export type SeasonCourseProfileKind = 'flat' | 'hilly' | 'mountain' | 'stage-race';

/**
 * Infers the terrain profile weights (flat/sprint, hilly/puncheur, mountain/GC)
 * for a CourseRoute, StageRaceDefinition, SeasonCalendarEvent, or explicit profile kind.
 */
export function inferSeasonEventProfileWeights(
  target:
    | SeasonCalendarEvent
    | CourseRoute
    | StageRaceDefinition
    | SeasonCourseProfileKind
    | undefined
): {
  flatWeight: number;
  hillyWeight: number;
  mountainWeight: number;
  profileKind: SeasonCourseProfileKind;
} {
  if (!target) {
    return { flatWeight: 0.34, hillyWeight: 0.33, mountainWeight: 0.33, profileKind: 'hilly' };
  }

  if (typeof target === 'string') {
    if (target === 'flat') {
      return { flatWeight: 0.75, hillyWeight: 0.2, mountainWeight: 0.05, profileKind: 'flat' };
    }
    if (target === 'mountain') {
      return { flatWeight: 0.05, hillyWeight: 0.2, mountainWeight: 0.75, profileKind: 'mountain' };
    }
    if (target === 'stage-race') {
      return { flatWeight: 0.22, hillyWeight: 0.28, mountainWeight: 0.5, profileKind: 'stage-race' };
    }
    return { flatWeight: 0.2, hillyWeight: 0.65, mountainWeight: 0.15, profileKind: 'hilly' };
  }

  const analyzeRoute = (
    route: CourseRoute
  ): { flatWeight: number; hillyWeight: number; mountainWeight: number; profileKind: SeasonCourseProfileKind } => {
    const arch = classifyCourseArchetype(route);
    return {
      flatWeight: arch.weights.flatWeight,
      hillyWeight: arch.weights.hillyWeight,
      mountainWeight: arch.weights.mountainWeight,
      profileKind: arch.seasonProfileKind,
    };
  };

  // CourseRoute directly
  if ('sectors' in target && Array.isArray(target.sectors)) {
    return analyzeRoute(target);
  }

  // StageRaceDefinition directly
  if ('stages' in target && Array.isArray(target.stages)) {
    const stageRoutes = target.stages
      .map((s) => s.route)
      .filter((r): r is CourseRoute => Boolean(r));
    if (stageRoutes.length === 0) {
      return {
        flatWeight: 0.22,
        hillyWeight: 0.28,
        mountainWeight: 0.5,
        profileKind: 'stage-race',
      };
    }
    let flatSum = 0;
    let hillySum = 0;
    let mtnSum = 0;
    for (const r of stageRoutes) {
      const w = analyzeRoute(r);
      flatSum += w.flatWeight;
      hillySum += w.hillyWeight;
      mtnSum += w.mountainWeight;
    }
    const n = stageRoutes.length;
    // Stage races always put a slight extra premium on GC/mountain durability
    const rawFlat = (flatSum / n) * 0.8;
    const rawHilly = (hillySum / n) * 0.9;
    const rawMtn = (mtnSum / n) * 1.15 + 0.15;
    const norm = rawFlat + rawHilly + rawMtn;
    return {
      flatWeight: rawFlat / norm,
      hillyWeight: rawHilly / norm,
      mountainWeight: rawMtn / norm,
      profileKind: 'stage-race',
    };
  }

  // SeasonCalendarEvent
  const evt = target as SeasonCalendarEvent;
  if (evt.route) {
    return analyzeRoute(evt.route);
  }
  if (evt.tour) {
    return inferSeasonEventProfileWeights(evt.tour);
  }
  if (evt.slotType === 'grand-tour' || evt.slotType === 'stage-race') {
    return {
      flatWeight: 0.22,
      hillyWeight: 0.28,
      mountainWeight: 0.5,
      profileKind: 'stage-race',
    };
  }
  return {
    flatWeight: 0.25,
    hillyWeight: 0.55,
    mountainWeight: 0.2,
    profileKind: 'hilly',
  };
}

/**
 * Rates how well a rider's base stats (baseCP, baseWPrimeMax, baseSprintPower, weightKg, and phenotype)
 * match the current race's profile (flat/sprint, hilly/puncheur, mountain/GC).
 */
export function computeSeasonCourseFitRating(
  pro: Pick<
    ProRiderDefinition,
    'criticalPower' | 'weightKg' | 'phenotype'
  > & {
    id?: string;
    heightCm?: number;
    wPrimeJoules?: number;
    maxSprintPower?: number;
    cda?: number;
  },
  eventOrProfile?:
    | SeasonCalendarEvent
    | CourseRoute
    | StageRaceDefinition
    | SeasonCourseProfileKind,
  division?: TourDivision
): number {
  const baseRating = calculateRiderRating(pro, division).rating;
  const baseCP = pro.criticalPower;
  const baseWPrimeMax = resolveRiderWPrimeJoules(pro);
  const baseSprintPower = getProRiderSprintPower(pro);
  const weight = Math.max(40, pro.weightKg || 68);
  const wkg = baseCP / weight;
  const lowerPheno = (pro.phenotype || '').toLowerCase();

  const hasSprinter =
    lowerPheno.includes('sprinter') ||
    lowerPheno.includes('lead-out') ||
    lowerPheno.includes('track');
  const hasPuncheurOrClassics =
    lowerPheno.includes('puncheur') ||
    lowerPheno.includes('classics') ||
    lowerPheno.includes('cross') ||
    lowerPheno.includes('mtb') ||
    lowerPheno.includes('gravel');
  const hasClimberOrGc =
    lowerPheno.includes('climber') ||
    lowerPheno.includes('all-rounder') ||
    lowerPheno.includes('gc');
  const hasRouleurOrTt =
    lowerPheno.includes('rouleur') ||
    lowerPheno.includes('time trialist') ||
    lowerPheno.includes('all-rounder');

  // Sub-ratings normalized to approximately the same scale as calculateRiderRating
  const flatSprintScore =
    baseSprintPower * 0.052 +
    baseCP * 0.065 +
    (baseWPrimeMax / 1000) * 0.75 +
    (hasSprinter ? 12 : hasPuncheurOrClassics ? 5 : hasRouleurOrTt ? 4 : -4);

  const hillyPuncheurScore =
    (baseWPrimeMax / 1000) * 1.95 +
    wkg * 8.2 +
    baseSprintPower * 0.02 +
    (hasPuncheurOrClassics ? 10 : hasClimberOrGc ? 3 : 0);

  const mountainGcScore =
    wkg * 13.8 +
    baseCP * 0.045 +
    (hasClimberOrGc ? 10 : hasRouleurOrTt ? 3 : hasSprinter ? -8 : 0);

  const weights = inferSeasonEventProfileWeights(eventOrProfile);
  const profileSpecialtyScore =
    weights.flatWeight * flatSprintScore +
    weights.hillyWeight * hillyPuncheurScore +
    weights.mountainWeight * mountainGcScore;

  const courseFitRating = baseRating * 0.45 + profileSpecialtyScore * 0.55;
  return Math.round(courseFitRating * 100) / 100;
}

/**
 * Computes the Expected Value selectionScore for ranking eligible AI riders:
 *   effectiveFreshness = 1 - (fatigue / 100) * 0.25
 *   fatigueRisk = fatigue > 40 ? (fatigue - 40) * 0.5 : 0
 *   selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk
 */
export function computeSeasonRiderSelectionScore(params: {
  courseFitRating: number;
  fatigue: number;
}): {
  courseFitRating: number;
  effectiveFreshness: number;
  fatigueRisk: number;
  selectionScore: number;
} {
  const clampedFatigue = Math.max(
    0,
    Math.min(100, Number.isFinite(params.fatigue) ? params.fatigue : 0)
  );
  const effectiveFreshness = 1 - (clampedFatigue / 100) * 0.25;
  const fatigueRisk = clampedFatigue > 40 ? (clampedFatigue - 40) * 0.5 : 0;
  const selectionScore =
    Math.round(
      (params.courseFitRating * effectiveFreshness - fatigueRisk) * 100
    ) / 100;

  return {
    courseFitRating: Math.round(params.courseFitRating * 100) / 100,
    effectiveFreshness: Math.round(effectiveFreshness * 10000) / 10000,
    fatigueRisk: Math.round(fatigueRisk * 100) / 100,
    selectionScore,
  };
}

export interface SeasonAiEvaluatedTeamRider {
  pro: ProRiderDefinition;
  canonicalId: string;
  rating: number;
  fatigue: number;
  roleProfile: SeasonAiRiderRoleProfile;
  gate: SeasonLookaheadGateEvaluation;
  courseFitRating: number;
  effectiveFreshness: number;
  fatigueRisk: number;
  selectionScore: number;
  pulledBackByFallback: boolean;
}

/**
 * Selects an AI team's 5-rider roster for a Season Mode event using the independent
 * Lookahead Fatigue Gate (on Tier 2 races) and Expected Value selectionScore ranking:
 * 1. Evaluates every rider on the team against the next 1-2 events on the calendar.
 * 2. Excludes riders gated as Rested (projectedArrivalFatigue > 20 before a matching Tier 1 target).
 * 3. Fallback: If resting stars leaves fewer than 5 eligible riders, pulls back the rested
 *    riders with the lowest projectedArrivalFatigue until the team has 5 eligible riders.
 * 4. Ranks all eligible riders by selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk
 *    and selects the top 5.
 */
export function selectSeasonAiTeamSquad(params: {
  teamRiders: ReadonlyArray<ProRiderDefinition>;
  currentEventIndex: number;
  calendar: ReadonlyArray<SeasonCalendarEvent>;
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined;
  aiRoleProfilesByRiderId?: Record<string, SeasonAiRiderRoleProfile>;
  division?: TourDivision;
  ridersPerTeam?: number;
  excludeRiderIds?: ReadonlySet<string>;
  eventUciCategory?: UciRaceCategory;
  teamTier?: 1 | 2 | 3;
}): {
  selectedRiders: SeasonAiEvaluatedTeamRider[];
  restedRiders: SeasonAiEvaluatedTeamRider[];
  allEvaluated: SeasonAiEvaluatedTeamRider[];
} {
  const {
    teamRiders,
    currentEventIndex,
    calendar,
    fatiguedRiderIds,
    aiRoleProfilesByRiderId,
    division = 'mens',
    ridersPerTeam,
    excludeRiderIds,
    eventUciCategory,
    teamTier,
  } = params;
  const squadSize =
    ridersPerTeam !== undefined
      ? clampCustomTeamSize(ridersPerTeam, division)
      : getDefaultTeamSizeForDivision(division);

  const currentEvent = calendar[currentEventIndex] || calendar[0];
  const roleProfiles =
    aiRoleProfilesByRiderId && Object.keys(aiRoleProfilesByRiderId).length > 0
      ? aiRoleProfilesByRiderId
      : computeSeasonAiTeamRoleProfiles(teamRiders, { division });

  const effectiveUciCategory: UciRaceCategory =
    eventUciCategory ??
    resolveUciRaceCategory({
      uciCategory: currentEvent?.uciCategory,
      tier: currentEvent?.tier,
      isMonument: currentEvent?.slotType === 'monument',
      isGrandTour: currentEvent?.slotType === 'grand-tour',
      id: currentEvent?.route?.id ?? currentEvent?.tour?.id,
      name: currentEvent?.title,
      stageCount: currentEvent?.tour?.stages?.length,
    });

  const isTier1Team = (() => {
    if (teamTier !== undefined) return teamTier === 1;
    if (teamRiders.length === 0) return false;
    const topRatings = teamRiders
      .map((r) => calculateRiderRating(r, division).rating)
      .sort((a, b) => b - a)
      .slice(0, Math.min(5, teamRiders.length));
    const avgTop5 = topRatings.reduce((s, v) => s + v, 0) / topRatings.length;
    return avgTop5 >= (division === 'womens' ? 79 : 82);
  })();

  const availableTeamRiders = excludeRiderIds && excludeRiderIds.size > 0
    ? teamRiders.filter(
        (pro) =>
          !excludeRiderIds.has(pro.id) &&
          !excludeRiderIds.has(resolveCanonicalRiderId(pro.id))
      )
    : teamRiders;

  const ratingCeiling = getUciRiderRatingCeiling(effectiveUciCategory, division);

  const evaluated: SeasonAiEvaluatedTeamRider[] = availableTeamRiders.map((pro) => {
    const canonicalId = resolveCanonicalRiderId(pro.id);
    const rating = calculateRiderRating(pro, division).rating;
    const fState = getRiderSeasonFatigueState(canonicalId, fatiguedRiderIds);
    const roleProfile = roleProfiles[canonicalId] ||
      roleProfiles[pro.id] || {
        riderId: canonicalId,
        teamName: pro.team,
        isTdfLeader: false,
        isClassicsLeader: false,
        tags: ['support'],
        primaryRole: 'support',
        tdfScore: rating,
        classicsScore: rating,
      };

    const baseGate = evaluateSeasonLookaheadFatigueGate({
      roleProfile,
      currentFatigue: fState.fatigue,
      currentEventIndex,
      calendar,
    });
    const aboveRatingCeiling = ratingCeiling !== null && rating >= ratingCeiling;
    const isClass1Tier1Captain =
      effectiveUciCategory === 'class1' &&
      isTier1Team &&
      (roleProfile.isTdfLeader || roleProfile.isClassicsLeader);
    const gate = aboveRatingCeiling
      ? {
          ...baseGate,
          isRested: true,
        }
      : isClass1Tier1Captain
        ? {
            ...baseGate,
            isRested: true,
          }
        : baseGate;

    const courseFitRating = computeSeasonCourseFitRating(pro, currentEvent, division);
    const scoreInfo = computeSeasonRiderSelectionScore({
      courseFitRating,
      fatigue: fState.fatigue,
    });

    return {
      pro,
      canonicalId,
      rating,
      fatigue: fState.fatigue,
      roleProfile,
      gate,
      courseFitRating: scoreInfo.courseFitRating,
      effectiveFreshness: scoreInfo.effectiveFreshness,
      fatigueRisk: scoreInfo.fatigueRisk,
      selectionScore: scoreInfo.selectionScore,
      pulledBackByFallback: false,
    };
  });

  const eligible: SeasonAiEvaluatedTeamRider[] = [];
  const rested: SeasonAiEvaluatedTeamRider[] = [];

  for (const item of evaluated) {
    if (item.gate.isRested) {
      rested.push(item);
    } else {
      eligible.push(item);
    }
  }

  // Fallback: if resting stars leaves fewer than squadSize eligible riders on the team,
  // pull back fatigue-rested riders (under the ceiling) first by lowest projectedArrivalFatigue,
  // then ceiling-excluded riders ordered by LOWEST rating so marquee superstars stay protected.
  if (eligible.length < squadSize && rested.length > 0) {
    rested.sort((a, b) => {
      const aAboveCap = ratingCeiling !== null && a.rating >= ratingCeiling;
      const bAboveCap = ratingCeiling !== null && b.rating >= ratingCeiling;
      if (aAboveCap !== bAboveCap) return aAboveCap ? 1 : -1;
      if (aAboveCap && bAboveCap) {
        if (Math.abs(a.rating - b.rating) > 0.01) return a.rating - b.rating;
        return a.gate.projectedArrivalFatigue - b.gate.projectedArrivalFatigue;
      }
      if (
        Math.abs(a.gate.projectedArrivalFatigue - b.gate.projectedArrivalFatigue) >
        0.01
      ) {
        return a.gate.projectedArrivalFatigue - b.gate.projectedArrivalFatigue;
      }
      return b.selectionScore - a.selectionScore;
    });

    const needed = Math.min(squadSize - eligible.length, rested.length);
    const pulledBack = rested.splice(0, needed);
    for (const p of pulledBack) {
      p.pulledBackByFallback = true;
      eligible.push(p);
    }
  }

  // Sort eligible pool by Expected Value selectionScore descending
  eligible.sort((a, b) => {
    if (Math.abs(b.selectionScore - a.selectionScore) > 0.01) {
      return b.selectionScore - a.selectionScore;
    }
    if (Math.abs(b.courseFitRating - a.courseFitRating) > 0.01) {
      return b.courseFitRating - a.courseFitRating;
    }
    return b.rating - a.rating;
  });

  const selectedRiders = eligible.slice(0, squadSize);
  return {
    selectedRiders,
    restedRiders: rested,
    allEvaluated: evaluated,
  };
}

/**
 * Builds the SeasonSelectionContext attached to StageRaceTeamSelection in Season Mode
 * so createCustomTeamPeloton uses the independent AI Lookahead Scheduler instead of player-mirroring.
 */
export function buildSeasonSelectionContext(
  seasonSave: SeasonSaveData,
  eventIndex: number = seasonSave.currentEventIndex
): SeasonSelectionContext {
  const aiRoleProfilesByRiderId =
    seasonSave.aiRoleProfilesByRiderId &&
    Object.keys(seasonSave.aiRoleProfilesByRiderId).length > 0
      ? seasonSave.aiRoleProfilesByRiderId
      : computeSeasonAiTeamRoleProfiles(seasonSave.division);

  return {
    eventIndex,
    calendar: seasonSave.calendar,
    fatiguedRiderIds: seasonSave.fatiguedRiderIds,
    aiRoleProfilesByRiderId,
    ridersPerTeam: getSeasonRidersPerTeam(seasonSave),
  };
}

/**
 * Builds the default StageRaceTeamSelection (4 riders/team default, configurable 3..8) for the user's Season team
 * prior to starting a Classic, Monument, or Stage Race.
 * Locks teamCount to 18 teams and attaches `seasonContext` for independent AI lookahead squad selection.
 */
export function buildDefaultSeasonEventSquadSelection(
  seasonSave: SeasonSaveData,
  eventIndex: number = seasonSave.currentEventIndex
): StageRaceTeamSelection {
  const division = seasonSave.division;
  const squadSize = getSeasonRidersPerTeam(seasonSave, division);
  const userTeamName = seasonSave.userTeamName;
  const event = seasonSave.calendar[eventIndex] || seasonSave.calendar[0];
  const opponentMode: StageRaceOpponentMode =
    event?.slotType === 'monument' || event?.slotType === 'grand-tour'
      ? 'grand-tour-top5'
      : 'rival-match';
  const seasonContext = buildSeasonSelectionContext(seasonSave, eventIndex);
  const isStageRaceEvent = Boolean(event?.tour);
  const uciCategory = event?.uciCategory;

  const roster = getRosterForDivision(division);
  const teamTierMap = classifyDivisionTeamTiers(division);
  const userTeamTier = teamTierMap[userTeamName]?.tier;
  const teamRiders = roster
    .filter((r) => r.team === userTeamName)
    .map((pro) => ({
      pro,
      rating: calculateRiderRating(pro, division).rating,
      fitScore: computeSeasonCourseFitRating(pro, event, division),
    }))
    .sort((a, b) => b.fitScore - a.fitScore || b.rating - a.rating);

  // Prefer fresh/low-fatigue riders (<35 fatigue) when auto-suggesting the event squad
  const freshPool = teamRiders.filter(
    (item) =>
      getRiderSeasonFatigueState(item.pro.id, seasonSave.fatiguedRiderIds).fatigue < 35
  );
  const candidatePool = freshPool.length >= squadSize ? freshPool : teamRiders;
  const chosenItems = selectCourseFitSquad({
    pool: candidatePool,
    squadSize,
    division,
    route: event?.route ?? null,
    tour: event?.tour ?? null,
    isStageRace: isStageRaceEvent,
    uciCategory,
    teamTier: userTeamTier,
  });
  const chosen = chosenItems.map((item) => item.pro);

  if (event?.route) {
    const plan = resolveTeamStagePlan({
      squad: chosenItems.map((item) => ({
        ...item.pro,
        rating: item.rating,
        fatigue: getRiderSeasonFatigueState(item.pro.id, seasonSave.fatiguedRiderIds).fatigue,
      })),
      route: event.route,
      division,
      isStageRace: false,
      uciCategory,
      teamTier: userTeamTier,
      maxLeaders: 2,
    });
    return {
      division,
      ridersPerTeam: squadSize,
      teamName: userTeamName,
      riderIds: plan.orderedRiderIds,
      playerRiderId: plan.orderedRiderIds[0],
      leaderCount: plan.leaderCount,
      leaderTarget: plan.leaderTarget,
      secondaryLeaderTarget: plan.secondaryLeaderTarget,
      thirdLeaderTarget: plan.thirdLeaderTarget,
      protectedSprinterId: plan.protectedSprinterId,
      opponentMode,
      uciCategory,
      isStageRace: false,
      teamCount: SEASON_TEAM_COUNT,
      seasonContext,
    };
  }

  if (event?.tour) {
    const stage1Route = event.tour.stages[0]?.route ?? null;
    const plan = resolveTeamStagePlan({
      squad: chosenItems.map((item) => ({
        ...item.pro,
        rating: item.rating,
        fatigue: getRiderSeasonFatigueState(item.pro.id, seasonSave.fatiguedRiderIds).fatigue,
      })),
      route: stage1Route,
      division,
      isStageRace: true,
      uciCategory,
      teamTier: userTeamTier,
      maxLeaders: 2,
    });
    const gcCaptainId = plan.gcCaptainId;
    const orderedIds = [...plan.orderedRiderIds];
    if (gcCaptainId && orderedIds.includes(gcCaptainId) && orderedIds[0] !== gcCaptainId) {
      const rest = orderedIds.filter((id) => id !== gcCaptainId);
      orderedIds.splice(0, orderedIds.length, gcCaptainId, ...rest);
    }
    const isCaptainPromoted = Boolean(gcCaptainId && gcCaptainId !== plan.stageLeaderId);
    const leaderTarget = isCaptainPromoted ? 'gc' : plan.leaderTarget;
    const secondaryLeaderTarget = isCaptainPromoted ? plan.leaderTarget : plan.secondaryLeaderTarget;
    return {
      division,
      ridersPerTeam: squadSize,
      teamName: userTeamName,
      riderIds: orderedIds,
      playerRiderId: orderedIds[0],
      leaderCount: plan.leaderCount,
      leaderTarget,
      secondaryLeaderTarget,
      thirdLeaderTarget: plan.thirdLeaderTarget,
      protectedSprinterId: plan.protectedSprinterId,
      opponentMode,
      uciCategory,
      isStageRace: true,
      teamCount: SEASON_TEAM_COUNT,
      seasonContext,
    };
  }

  const slot0 = chosen[0];
  const slot1 = chosen[1];
  const leaderTarget = inferCompetitionTargetFromPhenotype(slot0?.phenotype);
  let secondaryLeaderTarget = inferCompetitionTargetFromPhenotype(slot1?.phenotype);
  if (leaderTarget === 'gc' && secondaryLeaderTarget === 'gc') {
    secondaryLeaderTarget = 'sprint';
  }
  const thirdLeaderTarget =
    (['kom', 'sprint', 'gc'] as const).find(
      (t) => t !== leaderTarget && t !== secondaryLeaderTarget
    ) || 'kom';

  return {
    division,
    ridersPerTeam: squadSize,
    teamName: userTeamName,
    riderIds: chosen.map((r) => r.id),
    playerRiderId: chosen[0]?.id,
    leaderCount: 2,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    opponentMode,
    uciCategory,
    isStageRace: isStageRaceEvent,
    teamCount: SEASON_TEAM_COUNT,
    seasonContext,
  };
}

/**
 * Checks if a rider currently has any accumulated Season fatigue (fatigue > 0).
 */
export function isRiderFatiguedInSeason(
  riderId: string,
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined
): boolean {
  if (!fatiguedRiderIds) return false;
  return getRiderSeasonFatigueState(riderId, fatiguedRiderIds).fatigue > 0;
}

/**
 * Applies pre-race physiological fatigue penalties (CP, W', Sprint Power, and Starting Glycogen)
 * to an array of live RiderStates for a race day (Classic, Monument, or Stage Race stage).
 * Uses `baseCriticalPower`, `baseWPrimeMax`, and `baseMaxSprintPower` so penalties never double-compound.
 */
export function applySeasonFatigueToRiders(
  riders: RiderState[],
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined
): RiderState[] {
  for (const rider of riders) {
    const baseCP = rider.baseCriticalPower ?? rider.criticalPower;
    const baseWPrime = rider.baseWPrimeMax ?? rider.wPrimeMax;
    const baseSprint = rider.baseMaxSprintPower ?? rider.maxSprintPower;
    const fState = getRiderSeasonFatigueState(rider.id, fatiguedRiderIds);
    const eff = computeEffectivePhysiologyForFatigue({
      baseCP,
      baseWPrimeMax: baseWPrime,
      baseSprintPower: baseSprint,
      fatigue: fState.fatigue,
      startingGlycogenPct: fState.startingGlycogenPct,
    });

    const isStartOfStage = (rider.distance ?? 0) <= 50 && !rider.hasFinished;

    rider.baseCriticalPower = baseCP;
    rider.baseWPrimeMax = baseWPrime;
    rider.baseMaxSprintPower = baseSprint;
    rider.seasonFatigue = eff.fatigue;
    rider.startingGlycogenPct = eff.startingGlycogenPct;
    rider.isSeasonFatigued = eff.fatigue > 0;
    rider.criticalPower = eff.effectiveCP;
    rider.wPrimeMax = eff.effectiveWPrimeMax;
    rider.wPrimeBal = isStartOfStage
      ? eff.effectiveWPrimeMax
      : Math.min(rider.wPrimeBal, eff.effectiveWPrimeMax);
    rider.maxSprintPower = eff.effectiveSprintPower;
    if (isStartOfStage) {
      rider.glycogenPercent = eff.startingGlycogenPercent;
      rider.totalWPrimeBurned = 0;
    } else {
      rider.totalWPrimeBurned = rider.totalWPrimeBurned ?? 0;
    }
  }
  return riders;
}

/**
 * Applies pre-race physiological fatigue penalties (CP, W', Sprint Power, and Starting Glycogen)
 * to a StageRaceSaveData's lockedRoster for the upcoming stage day.
 */
export function applySeasonFatigueToLockedRoster(
  lockedRoster: TourLockedRiderDef[],
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined
): TourLockedRiderDef[] {
  for (const def of lockedRoster) {
    const baseCP = def.baseCriticalPower ?? def.criticalPower;
    const baseWPrime = def.baseWPrimeMax ?? def.wPrimeMax;
    const baseSprint = def.baseMaxSprintPower ?? def.maxSprintPower;
    const lookupId = def.proId || def.id;
    const fState = getRiderSeasonFatigueState(lookupId, fatiguedRiderIds);
    const eff = computeEffectivePhysiologyForFatigue({
      baseCP,
      baseWPrimeMax: baseWPrime,
      baseSprintPower: baseSprint,
      fatigue: fState.fatigue,
      startingGlycogenPct: fState.startingGlycogenPct,
    });

    def.baseCriticalPower = baseCP;
    def.baseWPrimeMax = baseWPrime;
    def.baseMaxSprintPower = baseSprint;
    def.seasonFatigue = eff.fatigue;
    def.startingGlycogenPct = eff.startingGlycogenPct;
    def.isSeasonFatigued = eff.fatigue > 0;
    def.criticalPower = eff.effectiveCP;
    def.wPrimeMax = eff.effectiveWPrimeMax;
    def.maxSprintPower = eff.effectiveSprintPower;
  }
  return lockedRoster;
}

export interface RiderStagePhysiologyInput {
  endGlycogenPercent?: number; // 0..100
  endGlycogenPct?: number; // 0.0..1.0
  totalWPrimeBurned?: number; // Cumulative W' expended (Joules) across the entire stage
  baseWPrimeMax?: number; // Base W' max in Joules
}

/**
 * Evaluates and updates rider fatigue states and startingGlycogenPct after a race day across the 26-day calendar:
 * 1. Post-stage strain for active participants:
 *    stageLoad = ((1 - endGlycogenPct) * 12) + ((totalWPrimeBurned / baseWPrimeMax) * 4)
 *    added to fatigue (clamped 0..100).
 * 2. Immediate post-stage recovery & overnight glycogen carry-over:
 *    - Classic / Monument finish: startingGlycogenPct reset to 1.0 (no overnight -5).
 *    - Stage Race final stage: startingGlycogenPct reset to 1.0 (no overnight -5).
 *    - Stage Race Rest Day (after Stage 5 of the 10-stage race): -15 fatigue for all riders, startingGlycogenPct reset to 1.0.
 *    - Stage Race normal overnight: -5 fatigue for active racers, startingGlycogenPct = 0.80..1.00 when endGlycogenPct < 0.25 else 1.0.
 * 3. Skipping an event (Riders NOT on the roster, applied when clearNonParticipants is true):
 *    - Skipping a Classic / Monument: -20 fatigue, startingGlycogenPct = 1.0.
 *    - Skipping a 5-Stage Race: -45 fatigue, startingGlycogenPct = 1.0.
 *    - Skipping the 10-Stage Race: fatigue reset to 0, startingGlycogenPct = 1.0.
 */
export function evaluateNextDayFatigueMap(params: {
  prevFatigueMap: Record<string, SeasonRiderFatigueState>;
  participantTelemetryByRiderId?: Record<string, RiderStagePhysiologyInput>;
  participantGlycogenByRiderId?: Record<string, number>;
  allDivisionRiderIds?: string[];
  eventIndex: number;
  eventType?: 'classic' | 'monument' | 'stage-race' | 'grand-tour';
  stageNumber?: number;
  totalStages?: number;
  isFinalStage?: boolean;
  clearNonParticipants: boolean;
}): {
  nextFatigueMap: Record<string, SeasonRiderFatigueState>;
  newlyFatiguedRiderIds: string[];
  clearedFatigueRiderIds: string[];
} {
  const {
    prevFatigueMap,
    participantTelemetryByRiderId,
    participantGlycogenByRiderId,
    allDivisionRiderIds,
    eventIndex,
    eventType,
    stageNumber,
    totalStages,
    isFinalStage,
    clearNonParticipants,
  } = params;

  const isStageRace =
    eventType === 'stage-race' ||
    eventType === 'grand-tour' ||
    typeof stageNumber === 'number';
  const isTenStageGrandTour =
    eventType === 'grand-tour' ||
    (typeof totalStages === 'number' && totalStages >= 8) ||
    (isStageRace && eventIndex === 8);
  const resolvedTotalStages =
    totalStages ?? (isTenStageGrandTour ? 10 : isStageRace ? 5 : 1);
  const resolvedIsFinalStage =
    isFinalStage ??
    (!isStageRace ||
      (typeof stageNumber === 'number' && stageNumber >= resolvedTotalStages));
  const isRestDayAfterStage =
    isStageRace && isTenStageGrandTour && stageNumber === 5 && !resolvedIsFinalStage;

  const canonicalParticipants = new Map<
    string,
    {
      endGlycogenPercent: number;
      endGlycogenPct: number;
      totalWPrimeBurned: number;
      baseWPrimeMax: number;
    }
  >();

  if (participantGlycogenByRiderId) {
    for (const [rawId, glycogenPercent] of Object.entries(participantGlycogenByRiderId)) {
      const canonical = resolveCanonicalRiderId(rawId);
      const clampedPercent = Math.round(Math.max(0, Math.min(100, glycogenPercent)) * 10) / 10;
      canonicalParticipants.set(canonical, {
        endGlycogenPercent: clampedPercent,
        endGlycogenPct: clampedPercent / 100,
        totalWPrimeBurned: 0,
        baseWPrimeMax: BASE_W_PRIME_JOULES,
      });
    }
  }

  if (participantTelemetryByRiderId) {
    for (const [rawId, input] of Object.entries(participantTelemetryByRiderId)) {
      const canonical = resolveCanonicalRiderId(rawId);
      const rawPct =
        typeof input.endGlycogenPct === 'number' && Number.isFinite(input.endGlycogenPct)
          ? Math.max(0, Math.min(1, input.endGlycogenPct))
          : typeof input.endGlycogenPercent === 'number' &&
            Number.isFinite(input.endGlycogenPercent)
          ? Math.max(0, Math.min(100, input.endGlycogenPercent)) / 100
          : 1.0;
      const clampedPercent = Math.round(rawPct * 1000) / 10;
      canonicalParticipants.set(canonical, {
        endGlycogenPercent: clampedPercent,
        endGlycogenPct: rawPct,
        totalWPrimeBurned: Math.max(0, input.totalWPrimeBurned ?? 0),
        baseWPrimeMax:
          typeof input.baseWPrimeMax === 'number' && input.baseWPrimeMax > 0
            ? input.baseWPrimeMax
            : BASE_W_PRIME_JOULES,
      });
    }
  }

  const nextFatigueMap: Record<string, SeasonRiderFatigueState> = {};
  const newlyFatiguedRiderIds: string[] = [];
  const clearedFatigueRiderIds: string[] = [];

  const nonParticipantIdSet = new Set<string>();
  for (const rawId of Object.keys(prevFatigueMap)) {
    const canonical = resolveCanonicalRiderId(rawId);
    if (!canonicalParticipants.has(canonical)) {
      nonParticipantIdSet.add(canonical);
    }
  }
  if (Array.isArray(allDivisionRiderIds)) {
    for (const rawId of allDivisionRiderIds) {
      const canonical = resolveCanonicalRiderId(rawId);
      if (!canonicalParticipants.has(canonical)) {
        nonParticipantIdSet.add(canonical);
      }
    }
  }

  // 1. Evaluate non-participants (riders not on the roster for this event/stage)
  for (const canonical of nonParticipantIdSet) {
    const prevState = getRiderSeasonFatigueState(canonical, prevFatigueMap);
    let nextFatigue = prevState.fatigue;
    let nextStartingGlycogenPct = prevState.startingGlycogenPct;

    if (clearNonParticipants) {
      if (!isStageRace) {
        // Skipping a Classic: -50 fatigue, reset startingGlycogenPct to 1.0
        nextFatigue = Math.max(
          0,
          Math.round((prevState.fatigue - SEASON_RECOVERY_SKIP_CLASSIC) * 100) / 100
        );
        nextStartingGlycogenPct = 1.0;
      } else if (isTenStageGrandTour) {
        // Skipping the 10-Stage Race: -100 fatigue (full reset to 0) and startingGlycogenPct to 1.0
        nextFatigue = Math.max(
          0,
          Math.round((prevState.fatigue - SEASON_RECOVERY_SKIP_GRAND_TOUR) * 100) / 100
        );
        nextStartingGlycogenPct = 1.0;
      } else {
        // Skipping a 5-Stage Race: -80 fatigue, reset startingGlycogenPct to 1.0
        nextFatigue = Math.max(
          0,
          Math.round((prevState.fatigue - SEASON_RECOVERY_SKIP_5_STAGE_RACE) * 100) / 100
        );
        nextStartingGlycogenPct = 1.0;
      }
    } else if (isRestDayAfterStage) {
      // Rest Day (after Stage 5 of 10-stage race): -15 fatigue for all riders, reset startingGlycogenPct to 1.0
      nextFatigue = Math.max(
        0,
        Math.round((prevState.fatigue - SEASON_RECOVERY_REST_DAY) * 100) / 100
      );
      nextStartingGlycogenPct = 1.0;
    }

    if (prevState.fatigue > 0 && nextFatigue < prevState.fatigue) {
      clearedFatigueRiderIds.push(canonical);
    }

    nextFatigueMap[canonical] = {
      riderId: canonical,
      fatigue: nextFatigue,
      startingGlycogenPct: nextStartingGlycogenPct,
      fatigued: nextFatigue > 0,
      lastGlycogenPercent: clearNonParticipants ? 100 : prevState.lastGlycogenPercent,
      lastTotalWPrimeBurned: clearNonParticipants ? 0 : prevState.lastTotalWPrimeBurned,
      lastStageLoad: clearNonParticipants ? 0 : prevState.lastStageLoad,
      updatedAtEventIndex: eventIndex,
      updatedAtStageNumber: stageNumber,
    };
  }

  // 2. Evaluate active participants from today's race/stage
  for (const [canonicalId, telemetry] of canonicalParticipants.entries()) {
    const prevState = getRiderSeasonFatigueState(canonicalId, prevFatigueMap);
    const stageLoad = computeStageLoad({
      endGlycogenPct: telemetry.endGlycogenPct,
      totalWPrimeBurned: telemetry.totalWPrimeBurned,
      baseWPrimeMax: telemetry.baseWPrimeMax,
    });

    // Add stageLoad first, clamped between 0 and 100
    const afterLoad = Math.max(
      SEASON_MIN_FATIGUE,
      Math.min(
        SEASON_MAX_FATIGUE,
        Math.round((prevState.fatigue + stageLoad) * 100) / 100
      )
    );

    let nextFatigue = afterLoad;
    let nextStartingGlycogenPct = 1.0;

    if (!isStageRace || resolvedIsFinalStage) {
      // Whenever a rider finishes a Classic or the final stage of a stage race, reset startingGlycogenPct to 1.0
      nextFatigue = afterLoad;
      nextStartingGlycogenPct = 1.0;
    } else if (isRestDayAfterStage) {
      // Rest Day (Midway through the 10-stage race, after Stage 5): -15 fatigue for all riders, reset startingGlycogenPct to 1.0
      nextFatigue = Math.max(
        SEASON_MIN_FATIGUE,
        Math.round((afterLoad - SEASON_RECOVERY_REST_DAY) * 100) / 100
      );
      nextStartingGlycogenPct = 1.0;
    } else {
      // Stage-to-Stage Overnight (Active Racers): -5 fatigue + <25% overnight glycogen carry-over
      nextFatigue = Math.max(
        SEASON_MIN_FATIGUE,
        Math.round((afterLoad - SEASON_RECOVERY_STAGE_OVERNIGHT) * 100) / 100
      );
      nextStartingGlycogenPct = computeOvernightStartingGlycogenPct(
        telemetry.endGlycogenPct
      );
    }

    if (nextFatigue > prevState.fatigue && nextFatigue > 0) {
      newlyFatiguedRiderIds.push(canonicalId);
    } else if (prevState.fatigue > 0 && nextFatigue === 0) {
      clearedFatigueRiderIds.push(canonicalId);
    }

    nextFatigueMap[canonicalId] = {
      riderId: canonicalId,
      fatigue: nextFatigue,
      startingGlycogenPct: nextStartingGlycogenPct,
      fatigued: nextFatigue > 0,
      lastGlycogenPercent: telemetry.endGlycogenPercent,
      lastTotalWPrimeBurned: Math.round(telemetry.totalWPrimeBurned),
      lastStageLoad: stageLoad,
      updatedAtEventIndex: eventIndex,
      updatedAtStageNumber: stageNumber,
    };
  }

  return {
    nextFatigueMap,
    newlyFatiguedRiderIds,
    clearedFatigueRiderIds,
  };
}

function applyAwardsToStandings(params: {
  seasonSave: SeasonSaveData;
  awards: SeasonPointAwardEntry[];
  participantRiderIds?: string[];
}): {
  teamStandings: Record<string, SeasonTeamStanding>;
  riderStandings: Record<string, SeasonRiderStanding>;
} {
  const { seasonSave, awards, participantRiderIds } = params;
  const nextTeams: Record<string, SeasonTeamStanding> = {};
  for (const [k, v] of Object.entries(seasonSave.teamStandings)) {
    nextTeams[k] = { ...v };
  }

  const nextRiders: Record<string, SeasonRiderStanding> = {};
  for (const [k, v] of Object.entries(seasonSave.riderStandings)) {
    nextRiders[k] = { ...v };
  }

  if (participantRiderIds && participantRiderIds.length > 0) {
    for (const rawId of participantRiderIds) {
      const canonical = resolveCanonicalRiderId(rawId);
      if (nextRiders[canonical]) {
        nextRiders[canonical].eventsEntered += 1;
      }
    }
  }

  for (const award of awards) {
    const canonicalId = resolveCanonicalRiderId(award.riderId);
    const teamName = award.teamName || 'WorldTour';

    // Ensure team record exists
    if (!nextTeams[teamName]) {
      const pal = getTeamPalette(teamName, seasonSave.division);
      nextTeams[teamName] = {
        teamName,
        jerseyColor: award.jerseyColor || pal.jersey,
        accentColor: pal.accent,
        points: 0,
        stageWins: 0,
        classicWins: 0,
        monumentWins: 0,
        gcWins: 0,
        sprintJerseys: 0,
        komJerseys: 0,
        podiums: 0,
        isUserTeam: teamName === seasonSave.userTeamName,
      };
    }

    const teamRec = nextTeams[teamName];
    teamRec.points += award.awardedPoints;
    if (award.rank === 1) {
      if (award.category === 'stage') teamRec.stageWins += 1;
      else if (award.category === 'classic') teamRec.classicWins += 1;
      else if (award.category === 'monument') teamRec.monumentWins += 1;
      else if (award.category === 'gc') teamRec.gcWins += 1;
      else if (award.category === 'sprint') teamRec.sprintJerseys += 1;
      else if (award.category === 'kom') teamRec.komJerseys += 1;
    }
    if (
      award.rank <= 3 &&
      (award.category === 'classic' ||
        award.category === 'monument' ||
        award.category === 'stage' ||
        award.category === 'gc')
    ) {
      teamRec.podiums += 1;
    }

    // Ensure rider record exists
    if (!nextRiders[canonicalId]) {
      nextRiders[canonicalId] = {
        riderId: canonicalId,
        riderName: award.riderName,
        teamName,
        nationality: award.nationality || 'FRA',
        jerseyColor: award.jerseyColor,
        rating: 75,
        phenotype: 'All-Rounder',
        points: 0,
        stageWins: 0,
        classicWins: 0,
        monumentWins: 0,
        gcWins: 0,
        sprintJerseys: 0,
        komJerseys: 0,
        podiums: 0,
        eventsEntered: 1,
        isUserTeam: teamName === seasonSave.userTeamName,
      };
    }

    const riderRec = nextRiders[canonicalId];
    riderRec.points += award.awardedPoints;
    if (award.rank === 1) {
      if (award.category === 'stage') riderRec.stageWins += 1;
      else if (award.category === 'classic') riderRec.classicWins += 1;
      else if (award.category === 'monument') riderRec.monumentWins += 1;
      else if (award.category === 'gc') riderRec.gcWins += 1;
      else if (award.category === 'sprint') riderRec.sprintJerseys += 1;
      else if (award.category === 'kom') riderRec.komJerseys += 1;
    }
    if (
      award.rank <= 3 &&
      (award.category === 'classic' ||
        award.category === 'monument' ||
        award.category === 'stage' ||
        award.category === 'gc')
    ) {
      riderRec.podiums += 1;
    }
  }

  return {
    teamStandings: nextTeams,
    riderStandings: nextRiders,
  };
}

/**
 * Settles a completed one-day Classic or Monument in Season Mode:
 * - Computes the competition multiplier from the top 10 highest-rated entrants.
 * - Awards Top 30 (Standard Classic) or Top 40 (Monument) finish-line points (no KOM/Sprint jersey points).
 * - Evaluates `<40%` glycogen fatigue for participants and clears fatigue for riders who skipped or finished `>=40%`.
 * - Advances `currentEventIndex` to the next event on the 9-event calendar.
 */
export function settleSeasonClassicResult(params: {
  seasonSave: SeasonSaveData;
  finishers: RaceFinisher[];
  finalRiders: RiderState[];
}): {
  updatedSeason: SeasonSaveData;
  resultLog: SeasonEventResultLog;
} {
  const { seasonSave, finishers, finalRiders } = params;
  const eventIndex = seasonSave.currentEventIndex;
  const activeEvent = seasonSave.calendar[eventIndex];
  const isMonument = activeEvent?.slotType === 'monument';
  const pointsCurve = isMonument ? SEASON_POINTS_TOP_40 : SEASON_POINTS_TOP_30;
  const category: SeasonPointAwardCategory = isMonument ? 'monument' : 'classic';

  const { top10AvgRating, multiplier } = computeSeasonCompetitionMultiplier(finalRiders);

  const orderedFinishers = [...finishers].sort((a, b) => a.rank - b.rank);
  const awards: SeasonPointAwardEntry[] = [];

  for (let i = 0; i < Math.min(orderedFinishers.length, pointsCurve.length); i++) {
    const fin = orderedFinishers[i];
    const basePoints = pointsCurve[i];
    if (!basePoints || basePoints <= 0) continue;
    const awardedPoints = computeScaledSeasonPoints(basePoints, multiplier);
    const isUserTeam = Boolean(
      fin.isUserTeam || fin.team === seasonSave.userTeamName
    );
    awards.push({
      riderId: resolveCanonicalRiderId(fin.riderId),
      riderName: fin.name,
      teamName: fin.team || 'WorldTour',
      nationality: fin.nationality || 'FRA',
      jerseyColor: fin.jerseyColor,
      rank: i + 1,
      category,
      basePoints,
      multiplier,
      awardedPoints,
      isUserTeam,
      isPlayer: fin.isPlayer,
    });
  }

  const participantTelemetry: Record<string, RiderStagePhysiologyInput> = {};
  for (const r of finalRiders) {
    const canonical = resolveCanonicalRiderId(r.id);
    const clampedPercent = Math.round(Math.max(0, Math.min(100, r.glycogenPercent)) * 10) / 10;
    participantTelemetry[canonical] = {
      endGlycogenPercent: clampedPercent,
      endGlycogenPct: clampedPercent / 100,
      totalWPrimeBurned: Math.max(0, r.totalWPrimeBurned ?? 0),
      baseWPrimeMax: r.baseWPrimeMax ?? r.wPrimeMax ?? BASE_W_PRIME_JOULES,
    };
  }

  const allDivisionRiderIds = Array.from(
    new Set([
      ...Object.keys(seasonSave.riderStandings),
      ...Object.keys(seasonSave.fatiguedRiderIds),
      ...getRosterForDivision(seasonSave.division).map((r) => r.id),
    ])
  );
  const fatigueEval = evaluateNextDayFatigueMap({
    prevFatigueMap: seasonSave.fatiguedRiderIds,
    participantTelemetryByRiderId: participantTelemetry,
    allDivisionRiderIds,
    eventIndex,
    eventType: isMonument ? 'monument' : 'classic',
    clearNonParticipants: true,
  });

  const updatedStandings = applyAwardsToStandings({
    seasonSave,
    awards,
    participantRiderIds: finalRiders.map((r) => r.id),
  });

  const winner = orderedFinishers[0];
  const userFinishers = orderedFinishers.filter(
    (f) => f.isUserTeam || f.team === seasonSave.userTeamName
  );
  const bestUserFinisher = userFinishers[0];
  const userPointsEarned = awards
    .filter((a) => a.isUserTeam)
    .reduce((sum, a) => sum + a.awardedPoints, 0);

  const completedAt = Date.now();
  const resultLog: SeasonEventResultLog = {
    id: `season-evt-${eventIndex + 1}-${completedAt}`,
    eventIndex,
    slotType: activeEvent?.slotType || 'classic',
    eventName: activeEvent?.title || activeEvent?.route?.name || `Classic #${eventIndex + 1}`,
    competitionMultiplier: multiplier,
    top10AvgRating,
    winnerId: winner ? resolveCanonicalRiderId(winner.riderId) : '',
    winnerName: winner?.name || 'Winner',
    winnerTeam: winner?.team || 'WorldTour',
    awards,
    newlyFatiguedRiderIds: fatigueEval.newlyFatiguedRiderIds,
    clearedFatigueRiderIds: fatigueEval.clearedFatigueRiderIds,
    completedAt,
  };

  const nextEventIndex = eventIndex + 1;
  const isSeasonComplete = nextEventIndex >= seasonSave.calendar.length;

  const nextCalendar = seasonSave.calendar.map((evt, idx) => {
    if (idx === eventIndex) {
      return {
        ...evt,
        status: 'completed' as const,
        competitionMultiplier: multiplier,
        top10AvgRating,
        winnerId: resultLog.winnerId,
        winnerName: resultLog.winnerName,
        winnerTeam: resultLog.winnerTeam,
        userBestRank: bestUserFinisher?.rank,
        userBestRiderName: bestUserFinisher?.name,
        userPointsEarned,
        completedAt,
      };
    }
    if (idx === nextEventIndex && !isSeasonComplete) {
      return {
        ...evt,
        status: 'in-progress' as const,
      };
    }
    return evt;
  });

  const updatedSeason: SeasonSaveData = {
    ...seasonSave,
    currentEventIndex: isSeasonComplete ? eventIndex : nextEventIndex,
    status: isSeasonComplete ? 'completed' : 'in-progress',
    calendar: nextCalendar,
    activeStageRaceSave: null,
    activeClassicMidRideId: null,
    teamStandings: updatedStandings.teamStandings,
    riderStandings: updatedStandings.riderStandings,
    fatiguedRiderIds: fatigueEval.nextFatigueMap,
    eventResultsLog: [resultLog, ...seasonSave.eventResultsLog],
    updatedAt: completedAt,
  };

  return { updatedSeason, resultLog };
}

/**
 * Settles a completed Stage Race stage (and, on the final stage, the overall GC, Sprint, and KOM jerseys)
 * in Season Mode:
 * - Awards Top 10 Stage Finish points (base 25 for 1st) multiplied by the tour's competition multiplier.
 * - On the final stage (`isFinalStage`), also awards:
 *   - Overall GC (Top 40 for Grand Tour Slot 9, Top 30 for Shorter Stage Races Slots 1 & 5; base 100 for 1st)
 *   - Final Sprint Jersey (Top 10; base 25 for 1st)
 *   - Final KOM Jersey (Top 10; base 25 for 1st)
 * - Evaluates `<40%` glycogen fatigue for the next race day (either tomorrow's stage or the next classic),
 *   and updates `tourSave.lockedRoster` with the new `-20% W'` fatigue flags for the next stage!
 */
export function settleSeasonStageRaceStageResult(params: {
  seasonSave: SeasonSaveData;
  tourSave: StageRaceSaveData;
  stageResult: TourStageResult;
  finalRiders: RiderState[];
  isFinalStage: boolean;
}): {
  updatedSeason: SeasonSaveData;
  updatedTourSave: StageRaceSaveData;
  resultLog: SeasonEventResultLog;
} {
  const { seasonSave, tourSave, stageResult, finalRiders, isFinalStage } = params;
  const eventIndex =
    typeof tourSave.seasonEventIndex === 'number'
      ? tourSave.seasonEventIndex
      : seasonSave.currentEventIndex;
  const activeEvent = seasonSave.calendar[eventIndex];
  const isGrandTour = activeEvent?.slotType === 'grand-tour' || eventIndex === 8;

  // Compute or reuse the tour's competition multiplier from its locked 90-rider roster
  const compInfo =
    tourSave.seasonCompetitionMultiplier && tourSave.seasonTop10AvgRating
      ? {
          multiplier: tourSave.seasonCompetitionMultiplier,
          top10AvgRating: tourSave.seasonTop10AvgRating,
        }
      : computeSeasonCompetitionMultiplier(tourSave.lockedRoster);

  const { multiplier, top10AvgRating } = compInfo;

  const awards: SeasonPointAwardEntry[] = [];
  const orderedStageFinishers = [...stageResult.finishers].sort((a, b) => a.rank - b.rank);

  // 1. Stage Finish Top 10 Points (Base 25)
  for (let i = 0; i < Math.min(orderedStageFinishers.length, SEASON_POINTS_TOP_10.length); i++) {
    const fin = orderedStageFinishers[i];
    const basePoints = SEASON_POINTS_TOP_10[i];
    if (!basePoints || basePoints <= 0) continue;
    const awardedPoints = computeScaledSeasonPoints(basePoints, multiplier);
    const isUserTeam = Boolean(
      fin.isUserTeam || fin.team === seasonSave.userTeamName
    );
    awards.push({
      riderId: resolveCanonicalRiderId(fin.riderId),
      riderName: fin.name,
      teamName: fin.team || 'WorldTour',
      nationality: fin.nationality || 'FRA',
      jerseyColor: fin.jerseyColor,
      rank: i + 1,
      category: 'stage',
      basePoints,
      multiplier,
      awardedPoints,
      isUserTeam,
      isPlayer: fin.isPlayer,
    });
  }

  // 2. If Final Stage, award Overall GC (Top 40 for Grand Tour, Top 30 for Shorter Stage Race),
  //    Final Sprint Classification (Top 10, Base 25), and Final KOM Classification (Top 10, Base 25).
  const statsList = Object.values(tourSave.riderStats);
  const gcStandings = getSortedGcStandings(statsList);
  if (isFinalStage) {
    const gcCurve = isGrandTour ? SEASON_POINTS_TOP_40 : SEASON_POINTS_TOP_30;
    for (let i = 0; i < Math.min(gcStandings.length, gcCurve.length); i++) {
      const st = gcStandings[i];
      const basePoints = gcCurve[i];
      if (!basePoints || basePoints <= 0) continue;
      const awardedPoints = computeScaledSeasonPoints(basePoints, multiplier);
      const isUserTeam = Boolean(
        st.isUserTeam || st.team === seasonSave.userTeamName
      );
      awards.push({
        riderId: resolveCanonicalRiderId(st.riderId),
        riderName: st.riderName,
        teamName: st.team || 'WorldTour',
        nationality: st.nationality || 'FRA',
        jerseyColor: st.jerseyColor,
        rank: i + 1,
        category: 'gc',
        basePoints,
        multiplier,
        awardedPoints,
        isUserTeam,
        isPlayer: st.isPlayer,
      });
    }

    const sprintStandings = getSortedSprintStandings(statsList).filter(
      (s) => s.sprintPoints > 0
    );
    for (let i = 0; i < Math.min(sprintStandings.length, SEASON_POINTS_TOP_10.length); i++) {
      const st = sprintStandings[i];
      const basePoints = SEASON_POINTS_TOP_10[i];
      if (!basePoints || basePoints <= 0) continue;
      const awardedPoints = computeScaledSeasonPoints(basePoints, multiplier);
      const isUserTeam = Boolean(
        st.isUserTeam || st.team === seasonSave.userTeamName
      );
      awards.push({
        riderId: resolveCanonicalRiderId(st.riderId),
        riderName: st.riderName,
        teamName: st.team || 'WorldTour',
        nationality: st.nationality || 'FRA',
        jerseyColor: st.jerseyColor,
        rank: i + 1,
        category: 'sprint',
        basePoints,
        multiplier,
        awardedPoints,
        isUserTeam,
        isPlayer: st.isPlayer,
      });
    }

    const komStandings = getSortedKomStandings(statsList).filter(
      (s) => s.komPoints > 0
    );
    for (let i = 0; i < Math.min(komStandings.length, SEASON_POINTS_TOP_10.length); i++) {
      const st = komStandings[i];
      const basePoints = SEASON_POINTS_TOP_10[i];
      if (!basePoints || basePoints <= 0) continue;
      const awardedPoints = computeScaledSeasonPoints(basePoints, multiplier);
      const isUserTeam = Boolean(
        st.isUserTeam || st.team === seasonSave.userTeamName
      );
      awards.push({
        riderId: resolveCanonicalRiderId(st.riderId),
        riderName: st.riderName,
        teamName: st.team || 'WorldTour',
        nationality: st.nationality || 'FRA',
        jerseyColor: st.jerseyColor,
        rank: i + 1,
        category: 'kom',
        basePoints,
        multiplier,
        awardedPoints,
        isUserTeam,
        isPlayer: st.isPlayer,
      });
    }
  }

  // 3. Evaluate Fatigue & Starting Glycogen for next race day
  const participantTelemetry: Record<string, RiderStagePhysiologyInput> = {};
  for (const r of finalRiders) {
    const canonical = resolveCanonicalRiderId(r.id);
    const clampedPercent = Math.round(Math.max(0, Math.min(100, r.glycogenPercent)) * 10) / 10;
    participantTelemetry[canonical] = {
      endGlycogenPercent: clampedPercent,
      endGlycogenPct: clampedPercent / 100,
      totalWPrimeBurned: Math.max(0, r.totalWPrimeBurned ?? 0),
      baseWPrimeMax: r.baseWPrimeMax ?? r.wPrimeMax ?? BASE_W_PRIME_JOULES,
    };
  }

  const totalStages = tourSave.tour.stages.length;
  const allDivisionRiderIds = Array.from(
    new Set([
      ...Object.keys(seasonSave.riderStandings),
      ...Object.keys(seasonSave.fatiguedRiderIds),
      ...getRosterForDivision(seasonSave.division).map((r) => r.id),
    ])
  );
  const fatigueEval = evaluateNextDayFatigueMap({
    prevFatigueMap: seasonSave.fatiguedRiderIds,
    participantTelemetryByRiderId: participantTelemetry,
    allDivisionRiderIds,
    eventIndex,
    eventType: isGrandTour ? 'grand-tour' : 'stage-race',
    stageNumber: stageResult.stageNumber,
    totalStages,
    isFinalStage,
    // On Stage 1, any division rider who skipped this stage race receives the skip-event recovery (-45 for 5-stage, reset to 0 for 10-stage)
    clearNonParticipants: stageResult.stageNumber === 1,
  });

  // Update lockedRoster on tourSave so tomorrow's stage applies effective CP, W', Sprint Power, and Starting Glycogen
  const nextLockedRoster = applySeasonFatigueToLockedRoster(
    tourSave.lockedRoster,
    fatigueEval.nextFatigueMap
  );

  // Sync updated startingGlycogenPct and seasonFatigue into tourSave.riderStats
  const nextRiderStats = { ...tourSave.riderStats };
  for (const def of nextLockedRoster) {
    const lookupId = resolveCanonicalRiderId(def.proId || def.id);
    const fState = fatigueEval.nextFatigueMap[lookupId] || fatigueEval.nextFatigueMap[def.id];
    if (nextRiderStats[def.id] && fState) {
      nextRiderStats[def.id] = {
        ...nextRiderStats[def.id],
        startingGlycogenPct: fState.startingGlycogenPct,
        seasonFatigue: fState.fatigue,
        lastStageLoad: fState.lastStageLoad,
        lastTotalWPrimeBurned: fState.lastTotalWPrimeBurned,
      };
    }
  }

  const updatedTourSave: StageRaceSaveData = {
    ...tourSave,
    lockedRoster: nextLockedRoster,
    riderStats: nextRiderStats,
    seasonSlotIndex: seasonSave.slotIndex,
    seasonEventIndex: eventIndex,
    seasonCompetitionMultiplier: multiplier,
    seasonTop10AvgRating: top10AvgRating,
  };

  const updatedStandings = applyAwardsToStandings({
    seasonSave,
    awards,
    participantRiderIds:
      stageResult.stageNumber === 1
        ? tourSave.lockedRoster.map((d) => d.proId || d.id)
        : undefined,
  });

  const completedAt = Date.now();
  const gcLeader = gcStandings[0];
  const primaryWinnerId = isFinalStage
    ? resolveCanonicalRiderId(gcLeader?.riderId || stageResult.winnerId)
    : resolveCanonicalRiderId(stageResult.winnerId);
  const primaryWinnerName = isFinalStage
    ? gcLeader?.riderName || stageResult.winnerName
    : stageResult.winnerName;
  const primaryWinnerTeam = isFinalStage
    ? gcLeader?.team || stageResult.winnerTeam
    : stageResult.winnerTeam;

  const resultLog: SeasonEventResultLog = {
    id: `season-evt-${eventIndex + 1}-s${stageResult.stageNumber}-${completedAt}`,
    eventIndex,
    slotType: activeEvent?.slotType || 'stage-race',
    eventName: isFinalStage
      ? `${tourSave.tour.name} · Final GC & Stage ${stageResult.stageNumber}`
      : `${tourSave.tour.name} · Stage ${stageResult.stageNumber}`,
    stageNumber: stageResult.stageNumber,
    totalStages: tourSave.tour.stages.length,
    isFinalTourClassification: isFinalStage,
    competitionMultiplier: multiplier,
    top10AvgRating,
    winnerId: primaryWinnerId,
    winnerName: primaryWinnerName,
    winnerTeam: primaryWinnerTeam,
    awards,
    newlyFatiguedRiderIds: fatigueEval.newlyFatiguedRiderIds,
    clearedFatigueRiderIds: fatigueEval.clearedFatigueRiderIds,
    completedAt,
  };

  // Sum all points earned by userTeam in this tour across all stages so far
  const priorEventUserPts =
    seasonSave.calendar[eventIndex]?.userPointsEarned ?? 0;
  const stageUserPts = awards
    .filter((a) => a.isUserTeam)
    .reduce((sum, a) => sum + a.awardedPoints, 0);
  const totalEventUserPts = priorEventUserPts + stageUserPts;

  const bestUserGcIdx = gcStandings.findIndex(
    (s) => s.isUserTeam || s.team === seasonSave.userTeamName
  );
  const bestUserGc = bestUserGcIdx >= 0 ? gcStandings[bestUserGcIdx] : undefined;

  const nextEventIndex = isFinalStage ? eventIndex + 1 : eventIndex;
  const isSeasonComplete = isFinalStage && nextEventIndex >= seasonSave.calendar.length;

  const nextCalendar = seasonSave.calendar.map((evt, idx) => {
    if (idx === eventIndex) {
      return {
        ...evt,
        status: isFinalStage ? ('completed' as const) : ('in-progress' as const),
        competitionMultiplier: multiplier,
        top10AvgRating,
        winnerId: primaryWinnerId,
        winnerName: primaryWinnerName,
        winnerTeam: primaryWinnerTeam,
        userBestRank: bestUserGcIdx >= 0 ? bestUserGcIdx + 1 : evt.userBestRank,
        userBestRiderName: bestUserGc?.riderName || evt.userBestRiderName,
        userPointsEarned: totalEventUserPts,
        completedAt: isFinalStage ? completedAt : evt.completedAt,
      };
    }
    if (isFinalStage && idx === nextEventIndex && !isSeasonComplete) {
      return {
        ...evt,
        status: 'in-progress' as const,
      };
    }
    return evt;
  });

  const updatedSeason: SeasonSaveData = {
    ...seasonSave,
    currentEventIndex: isSeasonComplete ? eventIndex : nextEventIndex,
    status: isSeasonComplete ? 'completed' : 'in-progress',
    calendar: nextCalendar,
    activeStageRaceSave: isFinalStage ? null : updatedTourSave,
    teamStandings: updatedStandings.teamStandings,
    riderStandings: updatedStandings.riderStandings,
    fatiguedRiderIds: fatigueEval.nextFatigueMap,
    eventResultsLog: [resultLog, ...seasonSave.eventResultsLog],
    updatedAt: completedAt,
  };

  return {
    updatedSeason,
    updatedTourSave,
    resultLog,
  };
}

/**
 * Returns sorted Team Standings (descending by points, then GC wins, monument wins, classic wins, stage wins).
 */
export function getSortedSeasonTeamStandings(
  seasonSave: SeasonSaveData
): SeasonTeamStanding[] {
  return Object.values(seasonSave.teamStandings).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.gcWins !== a.gcWins) return b.gcWins - a.gcWins;
    if (b.monumentWins !== a.monumentWins) return b.monumentWins - a.monumentWins;
    if (b.classicWins !== a.classicWins) return b.classicWins - a.classicWins;
    if (b.stageWins !== a.stageWins) return b.stageWins - a.stageWins;
    if (b.podiums !== a.podiums) return b.podiums - a.podiums;
    return a.teamName.localeCompare(b.teamName);
  });
}

/**
 * Returns sorted Individual Rider Standings (descending by points, then wins, podiums, rating).
 */
export function getSortedSeasonRiderStandings(
  seasonSave: SeasonSaveData
): SeasonRiderStanding[] {
  return Object.values(seasonSave.riderStandings).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    const winsA = a.gcWins + a.monumentWins + a.classicWins + a.stageWins;
    const winsB = b.gcWins + b.monumentWins + b.classicWins + b.stageWins;
    if (winsB !== winsA) return winsB - winsA;
    if (b.podiums !== a.podiums) return b.podiums - a.podiums;
    if (Math.abs(b.rating - a.rating) > 0.01) return b.rating - a.rating;
    return a.riderName.localeCompare(b.riderName);
  });
}

// ==========================================
// 3-Slot Season Save Persistence
// ==========================================

export function createEmptySeasonSlots(): SeasonSaveSlots {
  return [null, null, null];
}

export function isValidSeasonSaveData(value: unknown): value is SeasonSaveData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as SeasonSaveData;
  return (
    candidate.version === 1 &&
    typeof candidate.userTeamName === 'string' &&
    Array.isArray(candidate.calendar) &&
    candidate.calendar.length === 9 &&
    typeof candidate.teamStandings === 'object' &&
    typeof candidate.riderStandings === 'object'
  );
}

export function loadSeasonSlots(storageArg?: StorageLike | null): SeasonSaveSlots {
  const slots = createEmptySeasonSlots();
  const storage = storageArg ?? appHeavyStorage;
  if (!storage) return slots;
  try {
    const raw = storage.getItem(SEASON_SLOTS_STORAGE_KEY);
    if (!raw) return slots;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return slots;
    for (let i = 0; i < SEASON_SLOT_COUNT; i++) {
      const item = parsed[i];
      if (isValidSeasonSaveData(item)) {
        slots[i] = {
          ...item,
          slotIndex: i as SeasonSlotIndex,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return slots;
}

export function saveSeasonSlots(
  slots: SeasonSaveSlots,
  storageArg?: StorageLike | null
): SeasonSaveSlots {
  const normalized: SeasonSaveSlots = [
    slots[0] ? { ...slots[0], slotIndex: 0 } : null,
    slots[1] ? { ...slots[1], slotIndex: 1 } : null,
    slots[2] ? { ...slots[2], slotIndex: 2 } : null,
  ];
  const storage = storageArg ?? appHeavyStorage;
  if (storage) {
    try {
      storage.setItem(SEASON_SLOTS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota errors
    }
  }
  return normalized;
}

export function saveSeasonToSlot(
  slotIndex: SeasonSlotIndex,
  data: SeasonSaveData,
  currentSlots?: SeasonSaveSlots
): SeasonSaveSlots {
  const base = currentSlots ? [...currentSlots] as SeasonSaveSlots : loadSeasonSlots();
  base[slotIndex] = {
    ...data,
    slotIndex,
    updatedAt: Date.now(),
  };
  return saveSeasonSlots(base);
}

export function clearSeasonSlot(
  slotIndex: SeasonSlotIndex,
  currentSlots?: SeasonSaveSlots
): SeasonSaveSlots {
  const base = currentSlots ? [...currentSlots] as SeasonSaveSlots : loadSeasonSlots();
  base[slotIndex] = null;
  return saveSeasonSlots(base);
}

export function countActiveSeasonSlots(slots: SeasonSaveSlots): number {
  return slots.filter((s) => s !== null && s.status !== 'completed').length;
}

export function countOccupiedSeasonSlots(slots: SeasonSaveSlots): number {
  return slots.filter((s) => s !== null).length;
}

export type SeasonMidRaceResumeInfo =
  | {
      kind: 'stage-race-mid';
      tourSave: StageRaceSaveData;
      stageNumber: number;
      totalStages: number;
      stageName: string;
      distanceKm: number;
      totalDistanceKm: number;
      elapsedSeconds: number;
    }
  | {
      kind: 'classic-mid';
      ride: SavedSingleRideData;
      eventTitle: string;
      distanceKm: number;
      totalDistanceKm: number;
      elapsedSeconds: number;
    };

/**
 * Resolves whether a Season save currently has a resumable mid-race snapshot
 * (either mid-stage inside an active Stage Race / Grand Tour, or mid-race inside
 * a one-day Classic / Monument linked via `activeClassicMidRideId` or slot+event match).
 */
export function resolveSeasonMidRaceResume(
  seasonSave: SeasonSaveData | null | undefined,
  savedSingleRides: ReadonlyArray<SavedSingleRideData> = []
): SeasonMidRaceResumeInfo | null {
  if (!seasonSave || seasonSave.status === 'completed') {
    return null;
  }

  const tourSave = seasonSave.activeStageRaceSave;
  if (
    tourSave &&
    tourSave.phase === 'mid-stage' &&
    tourSave.midStageSnapshot &&
    Array.isArray(tourSave.midStageSnapshot.riders) &&
    tourSave.midStageSnapshot.riders.length > 0 &&
    tourSave.currentStageIndex < tourSave.tour.stages.length
  ) {
    const stageIdx = Math.max(
      0,
      Math.min(tourSave.currentStageIndex, tourSave.tour.stages.length - 1)
    );
    const stage = tourSave.tour.stages[stageIdx];
    const expectedStageNumber = stage?.stageNumber || stageIdx + 1;
    if (tourSave.midStageSnapshot.stageNumber === expectedStageNumber) {
      const focusedId = tourSave.focusedRiderId || tourSave.playerRiderId;
      const playerSnap =
        tourSave.midStageSnapshot.riders.find((r) => r.id === focusedId) ||
        tourSave.midStageSnapshot.riders[0];
      return {
        kind: 'stage-race-mid',
        tourSave,
        stageNumber: expectedStageNumber,
        totalStages: tourSave.tour.stages.length,
        stageName: stage?.name || `Stage ${expectedStageNumber}`,
        distanceKm: Math.round(((playerSnap?.distance ?? 0) / 1000) * 10) / 10,
        totalDistanceKm: stage?.route?.totalDistanceKm ?? 0,
        elapsedSeconds: tourSave.midStageSnapshot.elapsedSeconds ?? 0,
      };
    }
  }

  const currentEvent =
    seasonSave.calendar[
      Math.min(seasonSave.currentEventIndex, seasonSave.calendar.length - 1)
    ];
  if (
    !tourSave &&
    currentEvent &&
    (currentEvent.slotType === 'classic' || currentEvent.slotType === 'monument')
  ) {
    const matchedById = seasonSave.activeClassicMidRideId
      ? savedSingleRides.find((r) => r.id === seasonSave.activeClassicMidRideId)
      : undefined;
    const matchedBySlot = savedSingleRides.find(
      (r) =>
        r.kind === 'single-race' &&
        r.seasonSlotIndex === seasonSave.slotIndex &&
        r.seasonEventIndex === seasonSave.currentEventIndex
    );
    const matchedRide = matchedById || matchedBySlot;
    if (
      matchedRide &&
      matchedRide.snapshot &&
      Array.isArray(matchedRide.snapshot.riders) &&
      matchedRide.snapshot.riders.length > 0 &&
      (matchedRide.seasonEventIndex === undefined ||
        matchedRide.seasonEventIndex === seasonSave.currentEventIndex)
    ) {
      const playerDef =
        matchedRide.lockedRoster.find((r) => r.isPlayer) || matchedRide.lockedRoster[0];
      const playerSnap =
        matchedRide.snapshot.riders.find(
          (r) => r.id === (playerDef?.id || matchedRide.playerRiderId)
        ) || matchedRide.snapshot.riders[0];
      return {
        kind: 'classic-mid',
        ride: matchedRide,
        eventTitle: currentEvent.title || matchedRide.route.name,
        distanceKm: Math.round(((playerSnap?.distance ?? 0) / 1000) * 10) / 10,
        totalDistanceKm: matchedRide.route.totalDistanceKm,
        elapsedSeconds: matchedRide.snapshot.elapsedSeconds ?? 0,
      };
    }
  }

  return null;
}
