/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CourseRoute,
  DifficultyLevel,
  RaceFinisher,
  RiderState,
  SeasonCalendarEvent,
  SeasonCompetitionMultiplier,
  SeasonEventResultLog,
  SeasonEventSlotType,
  SeasonPointAwardCategory,
  SeasonPointAwardEntry,
  SeasonRiderFatigueState,
  SeasonRiderStanding,
  SeasonSaveData,
  SeasonSaveSlots,
  SeasonSlotIndex,
  SeasonTeamStanding,
  StageRaceDefinition,
  StageRaceOpponentMode,
  StageRaceSaveData,
  StageRaceTeamSelection,
  TourDivision,
  TourLockedRiderDef,
  TourStageResult,
} from './types.ts';
import { appHeavyStorage, type StorageLike } from './appStorage.ts';
import {
  BASE_W_PRIME_JOULES,
  calculatePhenotypeBonuses,
  calculateRiderRating,
  calculateSprintPower,
  getRosterForDivision,
  getTeamPalette,
  getWorldTourTeamSummaries,
  inferCompetitionTargetFromPhenotype,
  resolveCanonicalRiderId,
  selectGrandTourTop5WithSprinter,
} from './roster.ts';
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

export const SEASON_SLOT_COUNT = 3;
export const SEASON_SLOTS_STORAGE_KEY = 'velopixel_season_slots_v1';
export const SEASON_TEAM_COUNT = 18;
export const SEASON_PELOTON_SIZE = SEASON_TEAM_COUNT * 5; // 90 riders (18 teams x 5 riders)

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
export const SEASON_RECOVERY_SKIP_CLASSIC = 20;        // -20 fatigue when skipping a Classic/Monument
export const SEASON_SKIP_CLASSIC_RECOVERY = SEASON_RECOVERY_SKIP_CLASSIC;
export const SEASON_RECOVERY_SKIP_5_STAGE_RACE = 45;   // -45 fatigue when skipping a 5-stage race
export const SEASON_RECOVERY_SKIP_5_STAGE = SEASON_RECOVERY_SKIP_5_STAGE_RACE;
export const SEASON_SKIP_5_STAGE_RECOVERY = SEASON_RECOVERY_SKIP_5_STAGE_RACE;

/**
 * Fixed 9-event Season schedule order:
 * Stage Race -> Classic -> Classic -> Monument -> Stage Race -> Classic -> Classic -> Monument -> Tour de France / Tour de France Femmes
 */
export const SEASON_CALENDAR_SEQUENCE: ReadonlyArray<{
  eventIndex: number;
  slotType: SeasonEventSlotType;
  slotLabel: string;
  shortBadge: string;
  opponentMode: StageRaceOpponentMode;
}> = [
  {
    eventIndex: 0,
    slotType: 'stage-race',
    slotLabel: 'EVENT 1 · STAGE RACE 1',
    shortBadge: 'STAGE RACE 1',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 1,
    slotType: 'classic',
    slotLabel: 'EVENT 2 · CLASSIC 1',
    shortBadge: 'CLASSIC 1',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 2,
    slotType: 'classic',
    slotLabel: 'EVENT 3 · CLASSIC 2',
    shortBadge: 'CLASSIC 2',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 3,
    slotType: 'monument',
    slotLabel: 'EVENT 4 · MONUMENT 1',
    shortBadge: 'MONUMENT 1',
    opponentMode: 'grand-tour-top5',
  },
  {
    eventIndex: 4,
    slotType: 'stage-race',
    slotLabel: 'EVENT 5 · STAGE RACE 2',
    shortBadge: 'STAGE RACE 2',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 5,
    slotType: 'classic',
    slotLabel: 'EVENT 6 · CLASSIC 3',
    shortBadge: 'CLASSIC 3',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 6,
    slotType: 'classic',
    slotLabel: 'EVENT 7 · CLASSIC 4',
    shortBadge: 'CLASSIC 4',
    opponentMode: 'rival-match',
  },
  {
    eventIndex: 7,
    slotType: 'monument',
    slotLabel: 'EVENT 8 · MONUMENT 2',
    shortBadge: 'MONUMENT 2',
    opponentMode: 'grand-tour-top5',
  },
  {
    eventIndex: 8,
    slotType: 'grand-tour',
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
    rating?: number;
    criticalPower: number;
    weightKg: number;
    phenotype?: string;
  }>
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
        criticalPower: r.criticalPower,
        weightKg: r.weightKg,
        phenotype: r.phenotype || 'All-Rounder',
      }).rating;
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
  const routes = availableRoutes.length > 0 ? availableRoutes : [CLASSIC_ROUTE];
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
    ...savedCustomTours,
    ...STAGE_RACE_PRESETS.map((p) => p.preset),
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

  // Prioritize dedicated one-day classic routes first, then all other routes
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

  for (const r of [...shippedClassics, ...savedRoutes, ...shippedOthers]) {
    if (r && r.id && !byId.has(r.id)) {
      byId.set(r.id, r);
    }
  }

  if (byId.size === 0) {
    byId.set(CLASSIC_ROUTE.id, CLASSIC_ROUTE);
  }
  return Array.from(byId.values());
}

/**
 * Returns all selectable stage races (shipped presets + saved custom tours + Men's Tour de France fallback).
 */
export function getAvailableSeasonStageRaces(
  division: TourDivision,
  savedCustomTours: StageRaceDefinition[] = [],
  savedRoutes: CourseRoute[] = []
): StageRaceDefinition[] {
  const byId = new Map<string, StageRaceDefinition>();
  for (const preset of STAGE_RACE_PRESETS) {
    byId.set(preset.preset.id, preset.preset);
  }
  for (const custom of savedCustomTours) {
    if (custom && custom.id && custom.stages?.length > 0) {
      byId.set(custom.id, custom);
    }
  }
  const gtFinale = resolveGrandTourFinaleForDivision(
    division,
    savedCustomTours,
    getAvailableSeasonClassicRoutes(savedRoutes)
  );
  if (!byId.has(gtFinale.id)) {
    byId.set(gtFinale.id, gtFinale);
  }
  return Array.from(byId.values());
}

/**
 * Builds the default 9-event Season calendar:
 * Stage Race 1 -> Classic 1 -> Classic 2 -> Monument 1 -> Stage Race 2 -> Classic 3 -> Classic 4 -> Monument 2 -> Tour de France / Tour de France Femmes
 */
export function buildDefaultSeasonCalendar(
  division: TourDivision,
  savedRoutes: CourseRoute[] = [],
  savedCustomTours: StageRaceDefinition[] = []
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
      !t.name.toLowerCase().includes('tour de france')
  );
  const stageRace1 = shorterTours[0] || allTours[0] || grandTourFinale;
  const stageRace2 = shorterTours[1] || shorterTours[0] || allTours[0] || grandTourFinale;

  const findRoute = (idSubstring: string, fallbackIdx: number): CourseRoute => {
    const matched = allRoutes.find(
      (r) =>
        r.id.toLowerCase().includes(idSubstring) ||
        r.name.toLowerCase().includes(idSubstring)
    );
    return matched || allRoutes[fallbackIdx % allRoutes.length] || CLASSIC_ROUTE;
  };

  // Default 4 Classics & 2 Monuments from built-in classics
  const classic1 = findRoute('strade-bianche', 0);
  const classic2 = findRoute('milano-sanremo', 1);
  const monument1 = findRoute('paris-roubaix', 2);
  const classic3 = findRoute('tro-bro-leon', 3);
  const classic4 = findRoute('philly', 4);
  const monument2 = findRoute('li-ge-bastogne', 5);

  return SEASON_CALENDAR_SEQUENCE.map((slot) => {
    if (slot.eventIndex === 0) {
      return {
        eventIndex: 0,
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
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
        slotType: slot.slotType,
        slotLabel: slot.slotLabel,
        title: monument2.name,
        opponentMode: slot.opponentMode,
        route: monument2,
        status: 'upcoming',
      };
    }
    return {
      eventIndex: 8,
      slotType: 'grand-tour',
      slotLabel: slot.slotLabel,
      title: grandTourFinale.name,
      opponentMode: 'grand-tour-top5',
      tour: grandTourFinale,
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
  calendar: SeasonCalendarEvent[];
}): SeasonSaveData {
  const { slotIndex, division, userTeamName, difficulty, calendar } = params;
  const roster = getRosterForDivision(division);
  const teamSummaries = getWorldTourTeamSummaries(5, division);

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
    const rating = calculateRiderRating(pro).rating;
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
      slotType: seq.slotType,
      slotLabel: seq.slotLabel,
      opponentMode: seq.opponentMode,
      status: idx === 0 ? 'in-progress' : 'upcoming',
    };
  });

  const defaultSeasonName =
    params.seasonName?.trim() ||
    `${division === 'womens' ? "Women's" : "Men's"} WorldTour Season`;

  return {
    version: 1,
    slotIndex,
    seasonName: defaultSeasonName,
    division,
    userTeamName,
    difficulty,
    currentEventIndex: 0,
    status: 'in-progress',
    calendar: normalizedCalendar,
    activeStageRaceSave: null,
    activeClassicMidRideId: null,
    teamStandings,
    riderStandings,
    fatiguedRiderIds,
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
  },
  fatiguedRiderIds: Record<string, SeasonRiderFatigueState> | undefined
): EffectiveFatiguePhysiology {
  const bonuses = calculatePhenotypeBonuses(pro.phenotype);
  const baseSprintPower = calculateSprintPower(pro.criticalPower, pro.phenotype);
  const state = getRiderSeasonFatigueState(pro.id, fatiguedRiderIds);
  return computeEffectivePhysiologyForFatigue({
    baseCP: pro.criticalPower,
    baseWPrimeMax: bonuses.wPrimeMax,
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

/**
 * Builds the default 5-rider StageRaceTeamSelection for the user's Season team
 * prior to starting a Classic, Monument, or Stage Race.
 * Locks teamCount to 18 teams and opponentMode to the event's slot rule.
 */
export function buildDefaultSeasonEventSquadSelection(
  seasonSave: SeasonSaveData,
  eventIndex: number = seasonSave.currentEventIndex
): StageRaceTeamSelection {
  const division = seasonSave.division;
  const userTeamName = seasonSave.userTeamName;
  const event = seasonSave.calendar[eventIndex] || seasonSave.calendar[0];
  const opponentMode: StageRaceOpponentMode =
    event?.slotType === 'monument' || event?.slotType === 'grand-tour'
      ? 'grand-tour-top5'
      : 'rival-match';

  // If the user already selected a 5-rider squad for this team earlier in the season, reuse their squad order as a starting point
  if (
    seasonSave.lastSquadSelection &&
    seasonSave.lastSquadSelection.teamName === userTeamName &&
    seasonSave.lastSquadSelection.riderIds.length === 5
  ) {
    return {
      ...seasonSave.lastSquadSelection,
      division,
      teamName: userTeamName,
      teamCount: SEASON_TEAM_COUNT,
      opponentMode,
    };
  }

  const roster = getRosterForDivision(division);
  const teamRiders = roster
    .filter((r) => r.team === userTeamName)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
    .sort((a, b) => b.rating - a.rating);

  // Prefer fresh/low-fatigue riders (<35 fatigue) when auto-suggesting the initial 5-rider squad
  const freshPool = teamRiders.filter(
    (item) =>
      getRiderSeasonFatigueState(item.pro.id, seasonSave.fatiguedRiderIds).fatigue < 35
  );
  const candidatePool = freshPool.length >= 5 ? freshPool : teamRiders;
  const chosen5 = selectGrandTourTop5WithSprinter(candidatePool).map((item) => item.pro);

  const slot0 = chosen5[0];
  const slot1 = chosen5[1];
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
    teamName: userTeamName,
    riderIds: chosen5.map((r) => r.id),
    playerRiderId: chosen5[0]?.id,
    leaderCount: 2,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    opponentMode,
    teamCount: SEASON_TEAM_COUNT,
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
        // Skipping a Classic: -20 fatigue, reset startingGlycogenPct to 1.0
        nextFatigue = Math.max(
          0,
          Math.round((prevState.fatigue - SEASON_RECOVERY_SKIP_CLASSIC) * 100) / 100
        );
        nextStartingGlycogenPct = 1.0;
      } else if (isTenStageGrandTour) {
        // Skipping the 10-Stage Race: Reset fatigue to 0 and startingGlycogenPct to 1.0
        nextFatigue = 0;
        nextStartingGlycogenPct = 1.0;
      } else {
        // Skipping a 5-Stage Race: -45 fatigue, reset startingGlycogenPct to 1.0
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

  const allDivisionRiderIds = Object.keys(seasonSave.riderStandings);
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
  const allDivisionRiderIds = Object.keys(seasonSave.riderStandings);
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
