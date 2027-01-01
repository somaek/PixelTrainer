/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { toTourDivision } from './careerProgression.ts';
import {
  classifyTeamTiers,
  getStandingRoleTier,
  type CareerParallelEventRef,
  type CareerSaveState,
  type CareerScheduleItem,
  type TeamTier,
} from './careerState.ts';
import { createSeededRng } from './worldEvolution.ts';
import {
  calculateRiderRating,
  getProRiderSprintPower,
  getTeamPalette,
  resolveCanonicalRiderId,
  resolveRiderWPrimeJoules,
} from '../game/roster.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import {
  computeEffectivePhysiologyForFatigue,
  computeScaledSeasonPoints,
  computeSeasonAiTeamRoleProfiles,
  computeSeasonCompetitionMultiplier,
  computeSeasonCourseFitRating,
  getSeasonEventTier,
  getSeasonRidersPerTeam,
  inferSeasonEventProfileWeights,
  SEASON_POINTS_TOP_10,
  SEASON_POINTS_TOP_30,
  SEASON_POINTS_TOP_40,
  SEASON_RECOVERY_REST_DAY,
  SEASON_RECOVERY_SKIP_5_STAGE_RACE,
  SEASON_RECOVERY_SKIP_CLASSIC,
  SEASON_RECOVERY_SKIP_GRAND_TOUR,
  SEASON_RECOVERY_STAGE_OVERNIGHT,
  SEASON_TEAM_COUNT,
  selectSeasonAiTeamSquad,
  type SeasonCourseProfileKind,
} from '../game/season.ts';
import { SHIPPED_COURSE_ROUTES, SHIPPED_STAGE_RACE_PRESETS } from '../game/shippedCourses.ts';
import { classifyCourseArchetype } from '../game/courseArchetype.ts';
import {
  getAdjacentUciCategories,
  isMonumentCourse,
  isStandardCalendarExcludedCategory,
  normalizeRaceEventName,
  resolveUciRaceCategory,
  uciCategoryToTier,
} from '../game/uciCategories.ts';
import {
  applyUciRatingCeilingToPool,
  classifyTeamTiersFromRatings,
  selectStartlistTeamsByUciCategory,
} from '../game/teamTiers.ts';
import type {
  CourseRoute,
  SeasonCalendarEvent,
  SeasonCompetitionMultiplier,
  SeasonEventSlotType,
  SeasonPointAwardCategory,
  SeasonRiderFatigueState,
  SeasonRiderStanding,
  SeasonSaveData,
  SeasonTeamStanding,
  StageRaceDefinition,
  StageRaceTeamRole,
  TourDivision,
  UciRaceCategory,
} from '../game/types.ts';

export const CAREER_NATIONALS_EVENT_ID = 'career-nationals';
export const CAREER_WORLDS_EVENT_ID = 'career-worlds';
export { SEASON_RECOVERY_SKIP_GRAND_TOUR };

export interface CareerParallelBlockBlueprintEntry {
  blockIndex: number; // 1..9
  eventIndex: number; // 0..8
  slotType: SeasonEventSlotType;
  primaryCategory: UciRaceCategory;
  concurrentCategories: readonly UciRaceCategory[] | null;
  preferGrandTourPrimary?: boolean;
}

export const CAREER_PARALLEL_BLOCK_BLUEPRINT: readonly CareerParallelBlockBlueprintEntry[] = [
  { blockIndex: 1, eventIndex: 0, slotType: 'stage-race', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 2, eventIndex: 1, slotType: 'classic', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 3, eventIndex: 2, slotType: 'classic', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 4, eventIndex: 3, slotType: 'monument', primaryCategory: 'worldtour', concurrentCategories: ['proseries'] },
  { blockIndex: 5, eventIndex: 4, slotType: 'stage-race', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 6, eventIndex: 5, slotType: 'classic', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 7, eventIndex: 6, slotType: 'classic', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'] },
  { blockIndex: 8, eventIndex: 7, slotType: 'monument', primaryCategory: 'worldtour', concurrentCategories: ['proseries'] },
  { blockIndex: 9, eventIndex: 8, slotType: 'grand-tour', primaryCategory: 'worldtour', concurrentCategories: ['proseries', 'class1'], preferGrandTourPrimary: true },
] as const;

export interface CareerParallelTrackCandidate {
  eventId: string;
  eventName: string;
  slotType: SeasonEventSlotType;
  uciCategory: UciRaceCategory;
  tier: 1 | 2 | 3;
  stageCount: number;
  routeId?: string;
  tourId?: string;
  route?: CourseRoute;
  tour?: StageRaceDefinition;
  isPrimaryTrack: boolean;
  source: 'custom' | 'shipped' | 'calendar';
}

export interface CareerParallelCalendarBlock {
  blockIndex: number;
  eventIndex: number;
  slotType: SeasonEventSlotType;
  primary: CareerParallelTrackCandidate;
  /** First concurrent track (kept for backwards compatibility). */
  concurrent: CareerParallelTrackCandidate | null;
  /** All concurrent alternate tracks (0..2 entries, sorted by tier). */
  concurrentTracks: CareerParallelTrackCandidate[];
}

export interface ScheduleActionResult {
  allowed: boolean;
  approved: boolean;
  reason: string;
  dsTrustDelta?: number;
  fatigueDelta?: number;
  assignedRole?: StageRaceTeamRole;
}

export interface FastSimCustomEventSpec {
  eventId: string;
  eventName?: string;
  slotType: SeasonEventSlotType;
  stageCount?: number;
  profile?: SeasonCourseProfileKind;
  division?: TourDivision;
  ridersPerTeam?: number;
  maxTeams?: number;
  uciCategory?: UciRaceCategory;
  excludeRiderIds?: ReadonlySet<string>;
}

export type FastSimEventSpec = SeasonCalendarEvent | FastSimCustomEventSpec;

export interface FastSimTop10Entry {
  riderId: string;
  name: string;
  team: string;
  rank: number;
}

export interface FastSimJerseyWinners {
  gc: string;
  sprint: string;
  kom: string;
}

export interface FastSimEventResult {
  eventId: string;
  competitionMultiplier: SeasonCompetitionMultiplier;
  top10: FastSimTop10Entry[];
  riderPointsDelta: Record<string, number>;
  teamPointsDelta: Record<string, number>;
  fatigueDeltaByRider: Record<string, number>;
  categoriesAwarded: SeasonPointAwardCategory[];
  jerseyWinners?: FastSimJerseyWinners;
  starterRiderIds?: string[];
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function getSeasonEventId(event: SeasonCalendarEvent): string {
  const slug = (event.title || event.slotLabel)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `season-${event.eventIndex}-${slug || event.slotType}`;
}

function getEventStageCount(event: SeasonCalendarEvent): number {
  if (event.slotType === 'classic' || event.slotType === 'monument') return 1;
  if (event.tour?.stages?.length) return event.tour.stages.length;
  if (event.totalDays && event.totalDays > 0) return event.totalDays;
  return event.slotType === 'grand-tour' ? 10 : 5;
}

function getNumericTier(event: SeasonCalendarEvent): 1 | 2 | 3 {
  if (event.uciCategory) {
    return uciCategoryToTier(event.uciCategory);
  }
  return getSeasonEventTier(event) === 'tier-1' ? 1 : 2;
}

function getSkipRecoveryFatigueDelta(stageCount: number): number {
  if (stageCount >= 8) return -SEASON_RECOVERY_SKIP_GRAND_TOUR;
  if (stageCount >= 3) return -SEASON_RECOVERY_SKIP_5_STAGE_RACE;
  return -SEASON_RECOVERY_SKIP_CLASSIC;
}

function computeAssignedRoleForSquad(params: {
  dsTrust: number;
  playerRating: number;
  playerFitRank: number; // 0-indexed among nominated teammates
  squadSize: number;
}): StageRaceTeamRole {
  const standing = getStandingRoleTier(params.dsTrust);
  if (standing === 'leader') {
    return params.playerFitRank <= 1 ? 'leader' : 'secondary-leader';
  }
  if (standing === 'secondary-leader') {
    if (params.playerFitRank === 0 && params.dsTrust >= 55) return 'leader';
    return params.playerFitRank <= 1 ? 'secondary-leader' : 'third-leader';
  }
  // Low trust (0-39) normally rides as domestique unless clearly the team's best fit
  if (params.playerFitRank === 0 && params.dsTrust >= 30 && params.squadSize >= 3) {
    return 'third-leader';
  }
  return 'domestique';
}

function evaluateWorldsInviteEligibility(
  careerState: Pick<CareerSaveState, 'playerRiderId' | 'nationality' | 'division'>,
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  currentSeasonRiderPoints?: Record<string, number>
): boolean {
  const tourDiv = toTourDivision(careerState.division);
  const nation = careerState.nationality.toUpperCase().trim();
  const compatriots = liveRoster.filter(
    (r) => (r.nationality || '').toUpperCase().trim() === nation
  );

  if (compatriots.length === 0) return true;

  // Criterion 1: Nation's top 4 by rating
  const rankedByRating = [...compatriots]
    .map((r) => ({
      id: r.id,
      rating:
        typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
          ? r.rating
          : calculateRiderRating(r, tourDiv).rating,
    }))
    .sort((a, b) => b.rating - a.rating);

  const ratingIdx = rankedByRating.findIndex((r) => r.id === careerState.playerRiderId);
  if (ratingIdx >= 0 && ratingIdx < 4) return true;

  // Criterion 2: Top 3 compatriots in current-season UCI points (with points > 0)
  if (currentSeasonRiderPoints) {
    const playerPoints = currentSeasonRiderPoints[careerState.playerRiderId] ?? 0;
    if (playerPoints > 0) {
      const rankedByPoints = compatriots
        .map((r) => ({ id: r.id, pts: currentSeasonRiderPoints[r.id] ?? 0 }))
        .sort((a, b) => b.pts - a.pts);
      const ptsIdx = rankedByPoints.findIndex((r) => r.id === careerState.playerRiderId);
      if (ptsIdx >= 0 && ptsIdx < 3) return true;
    }
  }

  return false;
}

function slugifyEventId(prefix: string, name: string): string {
  const slug = (name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${prefix}-${slug || 'event'}`;
}

function getRouteUciCategory(route: CourseRoute, isMonument = false): UciRaceCategory {
  return resolveUciRaceCategory({
    uciCategory: route.uciCategory,
    id: route.id,
    name: route.name,
    isMonument,
  });
}

function getTourUciCategory(tour: StageRaceDefinition, isGrandTour = false): UciRaceCategory {
  return resolveUciRaceCategory({
    uciCategory: tour.uciCategory,
    id: tour.id,
    name: tour.name,
    stageCount: tour.stages?.length,
    isGrandTour,
  });
}

export const CAREER_COURSE_FIT_VARIETY_HALF_RANGE = 3.5;

function hashSelectionSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

interface FitSelectionContext {
  playerDef?: ProRiderDefinition;
  division: TourDivision;
  seasonYear?: number;
  seedKey?: string;
}

function selectBestFitCandidate<T extends { id: string }>(
  matches: ReadonlyArray<T>,
  scoreItem: (item: T) => number,
  ctx?: FitSelectionContext
): T | null {
  if (matches.length === 0) return null;
  if (matches.length === 1 || !ctx?.playerDef) return matches[0];

  const rng =
    ctx.seasonYear !== undefined || ctx.seedKey
      ? createSeededRng(
          hashSelectionSeed(
            `${ctx.seasonYear ?? 2026}|${ctx.playerDef.id}|${ctx.seedKey ?? ''}`
          )
        )
      : null;

  let bestItem = matches[0];
  let bestScore = -Infinity;
  for (const item of matches) {
    const baseFit = scoreItem(item);
    const jitter = rng
      ? (rng() - 0.5) * (CAREER_COURSE_FIT_VARIETY_HALF_RANGE * 2)
      : 0;
    const total = baseFit + jitter;
    if (total > bestScore) {
      bestScore = total;
      bestItem = item;
    }
  }
  return bestItem;
}

function buildShippedClassicPool(): CourseRoute[] {
  const shippedClassicCandidates = SHIPPED_COURSE_ROUTES.filter((r) => {
    if (isStandardCalendarExcludedCategory(r.uciCategory)) return false;
    if (r.raceClassification === 'stage-race') return false;
    if (r.raceClassification === 'classic') return true;
    const idLower = r.id.toLowerCase();
    const isClassicId =
      idLower.startsWith('classic-') || idLower.startsWith('shipped-classic-');
    if (isClassicId) return true;
    // Also admit shipped one-day routes whose raceClassification wasn't set,
    // while excluding multi-stage tour stages (e.g. "Stage 1 - ...", "Tour of the Alps Stage 1")
    const isStageName = /^stage\s+\d+\b|\bstage\s+\d+$/i.test(r.name.trim());
    return !isStageName;
  });
  // Deduplicate same-name shipped classics (e.g. legacy attachment copy ending in "-route")
  const shippedClassicByName = new Map<string, CourseRoute>();
  for (const r of shippedClassicCandidates) {
    const normName = r.name.trim().toLowerCase().replace(/\s+/g, ' ');
    const existing = shippedClassicByName.get(normName);
    if (!existing) {
      shippedClassicByName.set(normName, r);
    } else if (existing.id.endsWith('-route') && !r.id.endsWith('-route')) {
      shippedClassicByName.set(normName, r);
    } else if (!existing.raceClassification && r.raceClassification === 'classic') {
      shippedClassicByName.set(normName, r);
    }
  }
  return Array.from(shippedClassicByName.values());
}

function isIdOrNameUnused(
  id: string | undefined,
  name: string | undefined,
  usedIds: ReadonlySet<string>,
  usedNames?: ReadonlySet<string>
): boolean {
  if (id && usedIds.has(id)) return false;
  if (usedNames) {
    const norm = normalizeRaceEventName(name);
    if (norm && usedNames.has(norm)) return false;
  }
  return true;
}

function markIdAndNameUsed(
  id: string | undefined,
  name: string | undefined,
  usedIds: Set<string>,
  usedNames?: Set<string>
): void {
  if (id) usedIds.add(id);
  if (usedNames) {
    const norm = normalizeRaceEventName(name);
    if (norm) usedNames.add(norm);
  }
}

function pickExactRoute(
  customRoutes: ReadonlyArray<CourseRoute>,
  shippedRoutes: ReadonlyArray<CourseRoute>,
  category: UciRaceCategory,
  usedRouteIds: Set<string>,
  opts?: {
    monumentMode?: 'require' | 'exclude' | 'any';
    fitCtx?: FitSelectionContext;
    usedRouteNames?: Set<string>;
  }
): { route: CourseRoute; source: 'custom' | 'shipped' } | null {
  const monumentMode = opts?.monumentMode ?? 'any';
  const usedRouteNames = opts?.usedRouteNames;
  const matchesMonumentMode = (r: CourseRoute): boolean => {
    if (monumentMode === 'require') return isMonumentCourse(r.id, r.name);
    if (monumentMode === 'exclude') return !isMonumentCourse(r.id, r.name);
    return true;
  };
  const scoreRoute = (r: CourseRoute) =>
    opts?.fitCtx?.playerDef
      ? computeSeasonCourseFitRating(opts.fitCtx.playerDef, r, opts.fitCtx.division)
      : 0;

  const customMatches = customRoutes.filter(
    (r) =>
      isIdOrNameUnused(r.id, r.name, usedRouteIds, usedRouteNames) &&
      getRouteUciCategory(r) === category &&
      matchesMonumentMode(r)
  );
  const customMatch = selectBestFitCandidate(customMatches, scoreRoute, opts?.fitCtx);
  if (customMatch) {
    markIdAndNameUsed(customMatch.id, customMatch.name, usedRouteIds, usedRouteNames);
    return { route: customMatch, source: 'custom' };
  }

  const shippedMatches = shippedRoutes.filter(
    (r) =>
      isIdOrNameUnused(r.id, r.name, usedRouteIds, usedRouteNames) &&
      getRouteUciCategory(r) === category &&
      matchesMonumentMode(r)
  );
  const shippedMatch = selectBestFitCandidate(shippedMatches, scoreRoute, opts?.fitCtx);
  if (shippedMatch) {
    markIdAndNameUsed(shippedMatch.id, shippedMatch.name, usedRouteIds, usedRouteNames);
    return { route: shippedMatch, source: 'shipped' };
  }
  return null;
}

function pickExactTour(
  customTours: ReadonlyArray<StageRaceDefinition>,
  shippedTours: ReadonlyArray<StageRaceDefinition>,
  category: UciRaceCategory,
  usedTourIds: Set<string>,
  opts?: {
    preferGrandTour?: boolean;
    excludeGrandTours?: boolean;
    fitCtx?: FitSelectionContext;
    usedTourNames?: Set<string>;
  }
): { tour: StageRaceDefinition; source: 'custom' | 'shipped' } | null {
  const usedTourNames = opts?.usedTourNames;
  const matchesLength = (t: StageRaceDefinition) => {
    if (opts?.preferGrandTour) return t.stages.length >= 8;
    if (opts?.excludeGrandTours) return t.stages.length >= 1 && t.stages.length < 8;
    return t.stages.length >= 1;
  };
  const scoreTour = (t: StageRaceDefinition) =>
    opts?.fitCtx?.playerDef
      ? computeSeasonCourseFitRating(opts.fitCtx.playerDef, t, opts.fitCtx.division)
      : 0;

  const customMatches = customTours.filter(
    (t) =>
      isIdOrNameUnused(t.id, t.name, usedTourIds, usedTourNames) &&
      t.stages?.length > 0 &&
      matchesLength(t) &&
      getTourUciCategory(t) === category
  );
  const customMatch = selectBestFitCandidate(customMatches, scoreTour, opts?.fitCtx);
  if (customMatch) {
    markIdAndNameUsed(customMatch.id, customMatch.name, usedTourIds, usedTourNames);
    return { tour: customMatch, source: 'custom' };
  }

  const shippedMatches = shippedTours.filter(
    (t) =>
      isIdOrNameUnused(t.id, t.name, usedTourIds, usedTourNames) &&
      t.stages?.length > 0 &&
      matchesLength(t) &&
      getTourUciCategory(t) === category
  );
  const shippedMatch = selectBestFitCandidate(shippedMatches, scoreTour, opts?.fitCtx);
  if (shippedMatch) {
    markIdAndNameUsed(shippedMatch.id, shippedMatch.name, usedTourIds, usedTourNames);
    return { tour: shippedMatch, source: 'shipped' };
  }
  return null;
}

const NATIONALITY_ROUTE_TOKENS: Record<string, readonly string[]> = {
  USA: ['usa', 'united states', 'american'],
  US: ['usa', 'united states', 'american'],
  SWE: ['sweden', 'swedish', 'swe'],
  SE: ['sweden', 'swedish', 'swe'],
  BEL: ['belgium', 'belgian', 'bel'],
  BE: ['belgium', 'belgian', 'bel'],
  FRA: ['france', 'french', 'fra'],
  FR: ['france', 'french', 'fra'],
  ITA: ['italy', 'italian', 'ita'],
  IT: ['italy', 'italian', 'ita'],
  ESP: ['spain', 'spanish', 'esp'],
  ES: ['spain', 'spanish', 'esp'],
  GBR: ['britain', 'british', 'uk', 'gbr'],
  GB: ['britain', 'british', 'uk', 'gbr'],
  NED: ['netherlands', 'dutch', 'holland', 'ned'],
  NL: ['netherlands', 'dutch', 'holland', 'ned'],
  GER: ['germany', 'german', 'ger'],
  DEU: ['germany', 'german', 'ger'],
  DE: ['germany', 'german', 'ger'],
  AUS: ['australia', 'australian', 'aus'],
  AU: ['australia', 'australian', 'aus'],
  CAN: ['canada', 'canadian', 'can'],
  CA: ['canada', 'canadian', 'can'],
  DEN: ['denmark', 'danish', 'den'],
  DNK: ['denmark', 'danish', 'den'],
  NOR: ['norway', 'norwegian', 'nor'],
  SUI: ['switzerland', 'swiss', 'sui'],
  CHE: ['switzerland', 'swiss', 'sui'],
  SLO: ['slovenia', 'slovenian', 'slo'],
  SVN: ['slovenia', 'slovenian', 'slo'],
  COL: ['colombia', 'colombian', 'col'],
  POL: ['poland', 'polish', 'pol'],
  POR: ['portugal', 'portuguese', 'por'],
  PRT: ['portugal', 'portuguese', 'por'],
  IRL: ['ireland', 'irish', 'irl'],
  AUT: ['austria', 'austrian', 'aut'],
  JPN: ['japan', 'japanese', 'jpn'],
  KOR: ['korea', 'korean', 'kor'],
  NZL: ['new zealand', 'nzl'],
  RSA: ['south africa', 'rsa'],
};

function routeMatchesNationality(route: CourseRoute, nationality?: string): boolean {
  const code = (nationality ?? '').toUpperCase().trim();
  if (!code) return false;
  const tokens = NATIONALITY_ROUTE_TOKENS[code] ?? [code.toLowerCase()];
  const hay = `${route.id} ${route.name}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  return tokens.some((token) => {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(hay);
  });
}

function pickChampionshipRoute(
  targetCategory: 'national_championship' | 'world_championship',
  savedRoutes: ReadonlyArray<CourseRoute> = [],
  nationality?: string
): CourseRoute | null {
  const matchesTarget = (r: CourseRoute | null | undefined): boolean =>
    Boolean(
      r &&
        r.id &&
        resolveUciRaceCategory({
          uciCategory: r.uciCategory,
          id: r.id,
          name: r.name,
        }) === targetCategory
    );

  if (targetCategory === 'national_championship' && nationality?.trim()) {
    const customNatMatch = savedRoutes.find(
      (r) => matchesTarget(r) && routeMatchesNationality(r, nationality)
    );
    if (customNatMatch) return customNatMatch;
    const shippedNatMatch = SHIPPED_COURSE_ROUTES.find(
      (r) => matchesTarget(r) && routeMatchesNationality(r, nationality)
    );
    if (shippedNatMatch) return shippedNatMatch;
  }

  const customMatch = savedRoutes.find(matchesTarget);
  if (customMatch) return customMatch;
  const shippedMatch = SHIPPED_COURSE_ROUTES.find(matchesTarget);
  return shippedMatch ?? null;
}

/**
 * Builds the 9-block Career calendar with strict custom-first exact-category pool priority:
 * - Pass 1 populates primary tracks (keeping TdF/TdF Femmes on Block 9 & Monuments on 4/8).
 * - Pass 2 attaches concurrent lower-tier tracks ONLY when an unused exact-category route/tour exists,
 *   otherwise collapsing the block cleanly to its single primary track with zero duplicate courses.
 */
export function buildCareerParallelCalendarBlocks(
  division: TourDivision,
  baseCalendar: ReadonlyArray<SeasonCalendarEvent>,
  savedRoutes: ReadonlyArray<CourseRoute> = [],
  savedCustomTours: ReadonlyArray<StageRaceDefinition> = [],
  options?: {
    reservedRouteIds?: ReadonlySet<string>;
    reservedRouteNames?: ReadonlySet<string>;
    reservedTourIds?: ReadonlySet<string>;
    reservedTourNames?: ReadonlySet<string>;
    lockedBlockIndices?: ReadonlySet<number>;
    playerDef?: ProRiderDefinition;
    seasonYear?: number;
  }
): CareerParallelCalendarBlock[] {
  const customRoutes = savedRoutes.filter(
    (r) => r && r.id && !isStandardCalendarExcludedCategory(r.uciCategory)
  );
  const shippedClassics = buildShippedClassicPool();
  const customTours = savedCustomTours.filter(
    (t) =>
      t &&
      t.id &&
      t.stages?.length > 0 &&
      !isStandardCalendarExcludedCategory(t.uciCategory)
  );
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
  const shippedToursRaw = SHIPPED_STAGE_RACE_PRESETS.map((p) => p.preset).filter(
    (t) => !isStandardCalendarExcludedCategory(t.uciCategory) && matchesDivisionTour(t)
  );
  const shippedTourByName = new Map<string, StageRaceDefinition>();
  for (const t of shippedToursRaw) {
    const norm = normalizeRaceEventName(t.name);
    if (norm && !shippedTourByName.has(norm)) {
      shippedTourByName.set(norm, t);
    }
  }
  const shippedTours = Array.from(shippedTourByName.values());

  const usedRouteIds = new Set<string>(options?.reservedRouteIds ?? []);
  const usedRouteNames = new Set<string>(
    Array.from(options?.reservedRouteNames ?? [], (n) => normalizeRaceEventName(n)).filter(Boolean)
  );
  const usedTourIds = new Set<string>(options?.reservedTourIds ?? []);
  const usedTourNames = new Set<string>(
    Array.from(options?.reservedTourNames ?? [], (n) => normalizeRaceEventName(n)).filter(Boolean)
  );
  const lockedBlockIndices = options?.lockedBlockIndices;
  const primaries: CareerParallelTrackCandidate[] = [];

  // Reserve the division Grand Tour for Block 9 so regular stage-race blocks never steal it
  const grandTourBp = CAREER_PARALLEL_BLOCK_BLUEPRINT.find((b) => b.slotType === 'grand-tour');
  const grandTourCalEvt = grandTourBp ? baseCalendar[grandTourBp.eventIndex] : undefined;
  const reservedGrandTour =
    grandTourBp &&
    !lockedBlockIndices?.has(grandTourBp.blockIndex) &&
    grandTourCalEvt?.tour &&
    !isStandardCalendarExcludedCategory(grandTourCalEvt.tour.uciCategory) &&
    isIdOrNameUnused(
      grandTourCalEvt.tour.id,
      grandTourCalEvt.tour.name,
      usedTourIds,
      usedTourNames
    )
      ? grandTourCalEvt.tour
      : undefined;
  const reservedGrandTourId = reservedGrandTour?.id;
  if (reservedGrandTour) {
    markIdAndNameUsed(reservedGrandTour.id, reservedGrandTour.name, usedTourIds, usedTourNames);
  }

  const makeFitCtx = (seedKey: string): FitSelectionContext | undefined =>
    options?.playerDef
      ? {
          playerDef: options.playerDef,
          division,
          seasonYear: options.seasonYear,
          seedKey,
        }
      : undefined;

  // Pass 1: Primary tracks (course-fit + slight year-to-year variety, Monuments reserved for Blocks 4 & 8)
  for (const bp of CAREER_PARALLEL_BLOCK_BLUEPRINT) {
    const calEvt = baseCalendar[bp.eventIndex];
    if (lockedBlockIndices?.has(bp.blockIndex)) {
      const placeholderName = calEvt?.title ?? `Block ${bp.blockIndex}`;
      primaries.push({
        eventId: calEvt ? getSeasonEventId(calEvt) : slugifyEventId(`season-${bp.eventIndex}`, placeholderName),
        eventName: placeholderName,
        slotType: bp.slotType,
        uciCategory: bp.primaryCategory,
        tier: uciCategoryToTier(bp.primaryCategory),
        stageCount: calEvt?.tour?.stages?.length ?? 1,
        isPrimaryTrack: true,
        source: 'calendar',
      });
      continue;
    }
    const isTourSlot = bp.slotType === 'stage-race' || bp.slotType === 'grand-tour';
    const isMonument = bp.slotType === 'monument';
    const isGrandTour = bp.slotType === 'grand-tour';

    if (isTourSlot) {
      let chosenTour: StageRaceDefinition | undefined;
      let chosenSource: 'custom' | 'shipped' | 'calendar' = 'calendar';
      const fitCtx = makeFitCtx(`b${bp.blockIndex}-primary-${bp.primaryCategory}`);

      if (isGrandTour) {
        if (reservedGrandTour && calEvt?.tour?.id === reservedGrandTour.id) {
          chosenTour = calEvt.tour;
          chosenSource = calEvt.tour.isCustom ? 'custom' : 'calendar';
        } else if (
          calEvt?.tour &&
          !isStandardCalendarExcludedCategory(calEvt.tour.uciCategory) &&
          isIdOrNameUnused(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames)
        ) {
          chosenTour = calEvt.tour;
          markIdAndNameUsed(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames);
          chosenSource = calEvt.tour.isCustom ? 'custom' : 'calendar';
        } else {
          const picked = pickExactTour(
            customTours,
            shippedTours,
            'worldtour',
            usedTourIds,
            { preferGrandTour: true, fitCtx, usedTourNames }
          );
          if (picked) {
            chosenTour = picked.tour;
            chosenSource = picked.source;
          }
        }
      } else {
        const picked = pickExactTour(
          customTours,
          shippedTours,
          bp.primaryCategory,
          usedTourIds,
          { excludeGrandTours: true, fitCtx, usedTourNames }
        );
        if (picked) {
          chosenTour = picked.tour;
          chosenSource = picked.source;
        } else if (
          calEvt?.tour &&
          !isStandardCalendarExcludedCategory(calEvt.tour.uciCategory) &&
          isIdOrNameUnused(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames) &&
          calEvt.tour.stages.length < 8 &&
          getTourUciCategory(calEvt.tour) !== 'class1'
        ) {
          chosenTour = calEvt.tour;
          markIdAndNameUsed(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames);
          chosenSource = calEvt.tour.isCustom ? 'custom' : 'calendar';
        } else {
          // Step cleanly to unused adjacent-tier shorter stage races (ProSeries -> Class 1)
          for (const adjCat of getAdjacentUciCategories(bp.primaryCategory)) {
            if (adjCat === bp.primaryCategory) continue;
            const adjTour = pickExactTour(
              customTours,
              shippedTours,
              adjCat,
              usedTourIds,
              {
                excludeGrandTours: true,
                fitCtx: makeFitCtx(`b${bp.blockIndex}-primary-${adjCat}`),
                usedTourNames,
              }
            );
            if (adjTour) {
              chosenTour = adjTour.tour;
              chosenSource = adjTour.source;
              break;
            }
          }
          if (!chosenTour) {
            const fallbackPool = [...customTours, ...shippedTours].filter(
              (t) =>
                isIdOrNameUnused(t.id, t.name, usedTourIds, usedTourNames) &&
                t.stages.length > 0 &&
                t.stages.length < 8 &&
                !t.name.toLowerCase().includes('tour de france')
            );
            const fallback = selectBestFitCandidate(
              fallbackPool,
              (t) =>
                options?.playerDef
                  ? computeSeasonCourseFitRating(options.playerDef, t, division)
                  : 0,
              fitCtx
            );
            if (fallback) {
              chosenTour = fallback;
              markIdAndNameUsed(fallback.id, fallback.name, usedTourIds, usedTourNames);
              chosenSource = fallback.isCustom ? 'custom' : 'shipped';
            }
          }
        }
      }

      if (
        !chosenTour &&
        calEvt?.tour &&
        !isStandardCalendarExcludedCategory(calEvt.tour.uciCategory) &&
        isIdOrNameUnused(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames)
      ) {
        chosenTour = calEvt.tour;
        markIdAndNameUsed(calEvt.tour.id, calEvt.tour.name, usedTourIds, usedTourNames);
      }

      const name = chosenTour?.name ?? calEvt?.title ?? `Stage Race ${bp.blockIndex}`;
      const stageCount = chosenTour?.stages?.length ?? (isGrandTour ? 10 : 5);
      const uciCategory = chosenTour
        ? getTourUciCategory(chosenTour, isGrandTour)
        : bp.primaryCategory;
      primaries.push({
        eventId: calEvt ? getSeasonEventId(calEvt) : slugifyEventId(`season-${bp.eventIndex}`, name),
        eventName: name,
        slotType: bp.slotType,
        uciCategory,
        tier: uciCategoryToTier(uciCategory),
        stageCount,
        ...(chosenTour ? { tourId: chosenTour.id, tour: chosenTour } : {}),
        isPrimaryTrack: true,
        source: chosenSource,
      });
    } else {
      let chosenRoute: CourseRoute | undefined;
      let chosenSource: 'custom' | 'shipped' | 'calendar' = 'calendar';
      const preferredMonumentMode = isMonument ? 'require' : 'exclude';
      const fitCtx = makeFitCtx(`b${bp.blockIndex}-primary-${bp.primaryCategory}`);

      const exactPreferred = pickExactRoute(
        customRoutes,
        shippedClassics,
        bp.primaryCategory,
        usedRouteIds,
        { monumentMode: preferredMonumentMode, fitCtx, usedRouteNames }
      );
      if (exactPreferred) {
        chosenRoute = exactPreferred.route;
        chosenSource = exactPreferred.source;
      } else if (
        calEvt?.route &&
        !isStandardCalendarExcludedCategory(calEvt.route.uciCategory) &&
        isIdOrNameUnused(calEvt.route.id, calEvt.route.name, usedRouteIds, usedRouteNames) &&
        getRouteUciCategory(calEvt.route, isMonument) === bp.primaryCategory &&
        (isMonument
          ? isMonumentCourse(calEvt.route.id, calEvt.route.name)
          : !isMonumentCourse(calEvt.route.id, calEvt.route.name))
      ) {
        chosenRoute = calEvt.route;
        markIdAndNameUsed(calEvt.route.id, calEvt.route.name, usedRouteIds, usedRouteNames);
        chosenSource = calEvt.route.isCustom ? 'custom' : 'calendar';
      } else {
        // Step cleanly to an unused adjacent-tier non-Monument route before touching Monuments/Class 1
        for (const adjCat of getAdjacentUciCategories(bp.primaryCategory)) {
          if (adjCat === bp.primaryCategory) continue;
          if (isMonument && adjCat === 'class1') continue;
          const adjFallback = pickExactRoute(
            customRoutes,
            shippedClassics,
            adjCat,
            usedRouteIds,
            {
              monumentMode: isMonument ? 'any' : 'exclude',
              fitCtx: makeFitCtx(`b${bp.blockIndex}-primary-${adjCat}`),
              usedRouteNames,
            }
          );
          if (adjFallback) {
            chosenRoute = adjFallback.route;
            chosenSource = adjFallback.source;
            break;
          }
        }
        if (!chosenRoute) {
          const exactAny = pickExactRoute(
            customRoutes,
            shippedClassics,
            bp.primaryCategory,
            usedRouteIds,
            { fitCtx, usedRouteNames }
          );
          if (exactAny) {
            chosenRoute = exactAny.route;
            chosenSource = exactAny.source;
          } else {
            for (const adjCat of getAdjacentUciCategories(bp.primaryCategory)) {
              const anyAdj = pickExactRoute(
                customRoutes,
                shippedClassics,
                adjCat,
                usedRouteIds,
                { fitCtx, usedRouteNames }
              );
              if (anyAdj) {
                chosenRoute = anyAdj.route;
                chosenSource = anyAdj.source;
                break;
              }
            }
          }
        }
      }

      if (
        !chosenRoute &&
        calEvt?.route &&
        !isStandardCalendarExcludedCategory(calEvt.route.uciCategory) &&
        isIdOrNameUnused(calEvt.route.id, calEvt.route.name, usedRouteIds, usedRouteNames)
      ) {
        chosenRoute = calEvt.route;
        markIdAndNameUsed(calEvt.route.id, calEvt.route.name, usedRouteIds, usedRouteNames);
      }

      const name = chosenRoute?.name ?? calEvt?.title ?? `Classic ${bp.blockIndex}`;
      const uciCategory = chosenRoute
        ? getRouteUciCategory(chosenRoute, isMonument)
        : bp.primaryCategory;
      primaries.push({
        eventId: calEvt ? getSeasonEventId(calEvt) : slugifyEventId(`season-${bp.eventIndex}`, name),
        eventName: name,
        slotType: bp.slotType,
        uciCategory,
        tier: uciCategoryToTier(uciCategory),
        stageCount: 1,
        ...(chosenRoute ? { routeId: chosenRoute.id, route: chosenRoute } : {}),
        isPrimaryTrack: true,
        source: chosenSource,
      });
    }
  }

  // Pass 2: Attach ALL available exact-category concurrent tracks (up to 2 -> 3-track blocks).
  // Missing tiers collapse cleanly with zero duplicate courses or tours (by ID or name).
  return CAREER_PARALLEL_BLOCK_BLUEPRINT.map((bp, idx) => {
    const primary = primaries[idx];
    const concurrentTracks: CareerParallelTrackCandidate[] = [];

    if (
      !lockedBlockIndices?.has(bp.blockIndex) &&
      bp.concurrentCategories &&
      bp.concurrentCategories.length > 0
    ) {
      const isTourSlot = bp.slotType === 'stage-race' || bp.slotType === 'grand-tour';
      const usedCategoriesInBlock = new Set<UciRaceCategory>([primary.uciCategory]);

      for (const targetCat of bp.concurrentCategories) {
        if (usedCategoriesInBlock.has(targetCat)) continue;
        const fitCtx = makeFitCtx(`b${bp.blockIndex}-par-${targetCat}`);

        if (isTourSlot) {
          const picked = pickExactTour(
            customTours,
            shippedTours,
            targetCat,
            usedTourIds,
            { excludeGrandTours: true, fitCtx, usedTourNames }
          );
          if (picked) {
            const cat = getTourUciCategory(picked.tour);
            usedCategoriesInBlock.add(cat);
            concurrentTracks.push({
              eventId: slugifyEventId(`season-${bp.eventIndex}-par`, picked.tour.name),
              eventName: picked.tour.name,
              slotType: 'stage-race',
              uciCategory: cat,
              tier: uciCategoryToTier(cat),
              stageCount: picked.tour.stages.length,
              tourId: picked.tour.id,
              tour: picked.tour,
              isPrimaryTrack: false,
              source: picked.source,
            });
          }
        } else {
          const picked = pickExactRoute(
            customRoutes,
            shippedClassics,
            targetCat,
            usedRouteIds,
            { monumentMode: 'exclude', fitCtx, usedRouteNames }
          );
          if (picked) {
            const cat = getRouteUciCategory(picked.route);
            usedCategoriesInBlock.add(cat);
            concurrentTracks.push({
              eventId: slugifyEventId(`season-${bp.eventIndex}-par`, picked.route.name),
              eventName: picked.route.name,
              slotType: 'classic',
              uciCategory: cat,
              tier: uciCategoryToTier(cat),
              stageCount: 1,
              routeId: picked.route.id,
              route: picked.route,
              isPrimaryTrack: false,
              source: picked.source,
            });
          }
        }
      }
    }

    concurrentTracks.sort((a, b) => a.tier - b.tier);

    return {
      blockIndex: bp.blockIndex,
      eventIndex: bp.eventIndex,
      slotType: bp.slotType,
      primary,
      concurrent: concurrentTracks[0] ?? null,
      concurrentTracks,
    };
  });
}

function toParallelEventRef(
  candidate: CareerParallelTrackCandidate
): CareerParallelEventRef {
  return {
    eventId: candidate.eventId,
    eventName: candidate.eventName,
    slotType: candidate.slotType,
    uciCategory: candidate.uciCategory,
    tier: candidate.tier,
    stageCount: candidate.stageCount,
    ...(candidate.routeId ? { routeId: candidate.routeId } : {}),
    ...(candidate.tourId ? { tourId: candidate.tourId } : {}),
    isPrimaryTrack: candidate.isPrimaryTrack,
    status: 'upcoming',
  };
}

export function buildCareerSeasonSchedule(
  careerState: Pick<
    CareerSaveState,
    'playerRiderId' | 'currentTeam' | 'nationality' | 'division' | 'dsTrust'
  > & {
    currentTeamTier?: TeamTier;
    reputation?: number;
    seasonYear?: number;
  },
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  seasonCalendar: ReadonlyArray<SeasonCalendarEvent>,
  currentSeasonRiderPoints?: Record<string, number>,
  options?: {
    savedRoutes?: ReadonlyArray<CourseRoute>;
    savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
    reservedRouteIds?: ReadonlySet<string>;
    reservedRouteNames?: ReadonlySet<string>;
    reservedTourIds?: ReadonlySet<string>;
    reservedTourNames?: ReadonlySet<string>;
    lockedBlockIndices?: ReadonlySet<number>;
    seasonYear?: number;
  }
): CareerScheduleItem[] {
  const tourDiv = toTourDivision(careerState.division);
  const teamRiders = liveRoster.filter((r) => r.team === careerState.currentTeam);
  const playerDef =
    teamRiders.find((r) => r.id === careerState.playerRiderId) ??
    liveRoster.find((r) => r.id === careerState.playerRiderId);

  const effectiveTeam =
    playerDef && !teamRiders.some((r) => r.id === playerDef.id)
      ? [...teamRiders, playerDef]
      : teamRiders;

  const teamTier: TeamTier =
    careerState.currentTeamTier ??
    classifyTeamTiers(Array.from(liveRoster), careerState.division)[careerState.currentTeam]?.tier ??
    2;

  const ridersPerTeam = getSeasonRidersPerTeam(undefined, tourDiv);
  const aiRoleProfilesByRiderId =
    effectiveTeam.length > 0
      ? computeSeasonAiTeamRoleProfiles(effectiveTeam, { division: tourDiv })
      : {};

  // Build 9 3-track/collapsed blocks tailored to the player rider's course fit
  const blocks = buildCareerParallelCalendarBlocks(
    tourDiv,
    seasonCalendar,
    options?.savedRoutes ?? [],
    options?.savedCustomTours ?? [],
    {
      reservedRouteIds: options?.reservedRouteIds,
      reservedRouteNames: options?.reservedRouteNames,
      reservedTourIds: options?.reservedTourIds,
      reservedTourNames: options?.reservedTourNames,
      lockedBlockIndices: options?.lockedBlockIndices,
      playerDef,
      seasonYear: options?.seasonYear ?? careerState.seasonYear,
    }
  );

  // Target 5-7 of the 9 core season blocks based on DS Trust
  const coreCount = blocks.length;
  const targetNominations = Math.min(
    coreCount,
    careerState.dsTrust < 30 ? 5 : careerState.dsTrust < 65 ? 6 : 7
  );

  interface BlockEval {
    block: CareerParallelCalendarBlock;
    assigned: CareerParallelTrackCandidate;
    siblings: CareerParallelTrackCandidate[];
    eventId: string;
    tier: 1 | 2 | 3;
    uciCategory: UciRaceCategory;
    stageCount: number;
    courseFit: number;
    selectionScore: number;
    squadRank: number;
    priorityScore: number;
    playerFitRank: number;
    squadSize: number;
    playerRating: number;
  }

  const evals: BlockEval[] = blocks.map((block) => {
    const calEvt = seasonCalendar[block.eventIndex] ?? seasonCalendar[0];

    // Pick default player track across 1..3 tracks based on teamTier & DS Trust
    const allTracks = [block.primary, ...block.concurrentTracks];
    let assigned: CareerParallelTrackCandidate = block.primary;
    if (allTracks.length > 1) {
      const proTrack = allTracks.find((t) => t.uciCategory === 'proseries');
      const class1Track = allTracks.find((t) => t.uciCategory === 'class1');
      if (teamTier === 3) {
        assigned = class1Track ?? proTrack ?? block.primary;
      } else if (teamTier === 2) {
        if (proTrack) {
          assigned = proTrack;
        } else if (
          block.primary.uciCategory === 'worldtour' &&
          careerState.dsTrust < 45 &&
          class1Track
        ) {
          assigned = class1Track;
        }
      }
    }
    const siblings = allTracks
      .filter((t) => t.eventId !== assigned.eventId)
      .sort((a, b) => a.tier - b.tier);

    const squadResult = selectSeasonAiTeamSquad({
      teamRiders: effectiveTeam,
      currentEventIndex: Math.min(block.eventIndex, Math.max(0, seasonCalendar.length - 1)),
      calendar: seasonCalendar,
      fatiguedRiderIds: undefined,
      aiRoleProfilesByRiderId,
      division: tourDiv,
      ridersPerTeam,
      eventUciCategory: assigned.uciCategory,
      teamTier,
    });

    const playerEval = squadResult.allEvaluated.find(
      (e) => e.canonicalId === careerState.playerRiderId || e.pro.id === careerState.playerRiderId
    );
    const rankedAll = [...squadResult.allEvaluated].sort(
      (a, b) => b.selectionScore - a.selectionScore
    );
    const squadRank = Math.max(
      0,
      rankedAll.findIndex(
        (e) => e.canonicalId === careerState.playerRiderId || e.pro.id === careerState.playerRiderId
      )
    );

    const tier = assigned.tier;
    const courseFit =
      playerEval?.courseFitRating ??
      (playerDef ? computeSeasonCourseFitRating(playerDef, calEvt, tourDiv) : 70);
    const playerRating =
      playerEval?.rating ??
      (playerDef ? calculateRiderRating(playerDef, tourDiv).rating : 68);
    const selectionScore = playerEval?.selectionScore ?? courseFit;

    // Higher DS Trust shifts nominations toward WorldTour; lower Trust & T3 favor Class 1/ProSeries
    const tierTrustBonus =
      assigned.uciCategory === 'worldtour'
        ? careerState.dsTrust >= 55
          ? 10
          : careerState.dsTrust >= 30 || (careerState.reputation ?? 0) >= 45
            ? 2
            : -6
        : assigned.uciCategory === 'proseries'
          ? teamTier === 2
            ? 8
            : 2
          : teamTier === 3 || careerState.dsTrust < 30
            ? 10
            : 0;

    const priorityScore =
      courseFit * 0.65 +
      selectionScore * 0.25 +
      tierTrustBonus -
      squadRank * 1.25;

    const selected = squadResult.selectedRiders;
    const fitOrderedSelected = [...selected].sort(
      (a, b) => b.courseFitRating - a.courseFitRating
    );
    const foundFitRank = fitOrderedSelected.findIndex(
      (e) => e.canonicalId === careerState.playerRiderId || e.pro.id === careerState.playerRiderId
    );

    return {
      block,
      assigned,
      siblings,
      eventId: assigned.eventId,
      tier,
      uciCategory: assigned.uciCategory,
      stageCount: assigned.stageCount,
      courseFit,
      selectionScore,
      squadRank,
      priorityScore,
      playerFitRank: foundFitRank >= 0 ? foundFitRank : squadRank,
      squadSize: selected.length || ridersPerTeam,
      playerRating,
    };
  });

  const orderedByPriority = [...evals].sort((a, b) => {
    if (Math.abs(b.priorityScore - a.priorityScore) > 0.001) {
      return b.priorityScore - a.priorityScore;
    }
    return a.block.eventIndex - b.block.eventIndex;
  });

  const nominatedIds = new Set(
    orderedByPriority.slice(0, targetNominations).map((e) => e.eventId)
  );
  // Top 4 nominated events plus any nominated WorldTour event are mandatory
  const topMandatoryIds = new Set(
    orderedByPriority.slice(0, Math.min(4, targetNominations)).map((e) => e.eventId)
  );

  const schedule: CareerScheduleItem[] = [];
  const grandTourIdx = evals.findIndex((e) => e.block.slotType === 'grand-tour');

  const worldsEligible = evaluateWorldsInviteEligibility(
    careerState,
    liveRoster,
    currentSeasonRiderPoints
  );

  const nationalsRoute = pickChampionshipRoute(
    'national_championship',
    options?.savedRoutes ?? [],
    careerState.nationality
  );
  const worldsRoute = pickChampionshipRoute('world_championship', options?.savedRoutes ?? []);

  const nationalsItem: CareerScheduleItem = {
    eventId: CAREER_NATIONALS_EVENT_ID,
    eventName: `${careerState.nationality.toUpperCase()} National Championships`,
    kind: 'nationals',
    tier: 2,
    uciCategory: 'national_championship',
    ...(nationalsRoute ? { routeId: nationalsRoute.id } : {}),
    stageCount: 1,
    mandatoryByDs: false,
    nominated: true,
    inviteEligible: true,
    playerDecision: 'pending',
    status: 'upcoming',
    assignedRole: 'leader',
    trainingSessionsUsedInBlock: 0,
    reconBuffActive: false,
  };

  const worldsItem: CareerScheduleItem = {
    eventId: CAREER_WORLDS_EVENT_ID,
    eventName: 'World Championships',
    kind: 'worlds',
    tier: 1,
    uciCategory: 'world_championship',
    ...(worldsRoute ? { routeId: worldsRoute.id } : {}),
    stageCount: 1,
    mandatoryByDs: false,
    nominated: worldsEligible,
    inviteEligible: worldsEligible,
    playerDecision: worldsEligible ? 'pending' : 'not-selected',
    status: 'upcoming',
    assignedRole: worldsEligible ? getStandingRoleTier(careerState.dsTrust) : 'domestique',
    trainingSessionsUsedInBlock: 0,
    reconBuffActive: false,
  };

  evals.forEach((ev, idx) => {
    if (idx === grandTourIdx) {
      schedule.push(nationalsItem);
    }

    const nominated = nominatedIds.has(ev.eventId);
    const mandatoryByDs =
      nominated && (ev.tier === 1 || topMandatoryIds.has(ev.eventId));
    const assignedRole = nominated
      ? computeAssignedRoleForSquad({
          dsTrust: careerState.dsTrust,
          playerRating: ev.playerRating,
          playerFitRank: ev.playerFitRank,
          squadSize: ev.squadSize,
        })
      : 'domestique';

    schedule.push({
      eventId: ev.eventId,
      eventName: ev.assigned.eventName,
      kind: 'season',
      tier: ev.tier,
      uciCategory: ev.uciCategory,
      blockIndex: ev.block.blockIndex,
      ...(ev.assigned.routeId ? { routeId: ev.assigned.routeId } : {}),
      ...(ev.assigned.tourId ? { tourId: ev.assigned.tourId } : {}),
      ...(ev.siblings.length > 0
        ? { parallelEvents: ev.siblings.map(toParallelEventRef) }
        : {}),
      stageCount: ev.stageCount,
      mandatoryByDs,
      nominated,
      inviteEligible: nominated,
      playerDecision: nominated ? 'pending' : 'not-selected',
      status: 'upcoming',
      assignedRole,
      trainingSessionsUsedInBlock: 0,
      reconBuffActive: false,
    });
  });

  if (grandTourIdx < 0) {
    schedule.push(nationalsItem);
  }
  schedule.push(worldsItem);

  return schedule;
}

export function refreshWorldsEligibility(
  schedule: ReadonlyArray<CareerScheduleItem>,
  careerState: Pick<CareerSaveState, 'playerRiderId' | 'nationality' | 'division'>,
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  currentSeasonRiderPoints?: Record<string, number>
): CareerScheduleItem[] {
  const inviteEligible = evaluateWorldsInviteEligibility(
    careerState,
    liveRoster,
    currentSeasonRiderPoints
  );

  return schedule.map((item) => {
    if (item.kind !== 'worlds') return item;
    if (item.status !== 'upcoming') {
      return { ...item, inviteEligible };
    }
    return {
      ...item,
      inviteEligible,
      nominated: inviteEligible,
      playerDecision:
        inviteEligible && item.playerDecision === 'not-selected'
          ? 'pending'
          : !inviteEligible && item.playerDecision === 'pending'
            ? 'not-selected'
            : item.playerDecision,
    };
  });
}

function getScheduleItemUciCategory(item: CareerScheduleItem): UciRaceCategory {
  return resolveUciRaceCategory({
    uciCategory: item.uciCategory,
    tier: item.tier,
    name: item.eventName,
    stageCount: item.stageCount,
  });
}

function evaluateLobbyEntryForCategory(params: {
  state: Pick<
    CareerSaveState,
    'playerFatigue' | 'dsTrust' | 'currentTeam' | 'playerRiderId' | 'division'
  >;
  targetCategory: UciRaceCategory;
  targetEventId: string;
  targetEventName: string;
  liveRoster?: ReadonlyArray<ProRiderDefinition>;
  seasonCalendar?: ReadonlyArray<SeasonCalendarEvent>;
}): ScheduleActionResult {
  const { state, targetCategory, targetEventId, targetEventName, liveRoster, seasonCalendar } =
    params;
  const tourDiv = toTourDivision(state.division);
  const teamRiders = liveRoster
    ? liveRoster.filter((r) => r.team === state.currentTeam)
    : [];

  if (targetCategory === 'class1') {
    if (state.dsTrust >= 15) {
      const assignedRole =
        state.dsTrust >= 70
          ? 'leader'
          : state.dsTrust >= 45
            ? 'secondary-leader'
            : state.dsTrust >= 30
              ? 'third-leader'
              : 'domestique';
      return {
        allowed: true,
        approved: true,
        reason: 'DS approved your request to enter this Class 1 race.',
        assignedRole,
      };
    }
    return {
      allowed: true,
      approved: false,
      reason: 'Requires DS Trust >= 15 to request a Class 1 start.',
    };
  }

  if (targetCategory === 'proseries') {
    let isTop4OnTeam = false;
    if (teamRiders.length > 0) {
      const ranked = [...teamRiders]
        .map((r) => ({
          id: r.id,
          rating:
            typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
              ? r.rating
              : calculateRiderRating(r, tourDiv).rating,
        }))
        .sort((a, b) => b.rating - a.rating);
      const idx = ranked.findIndex((r) => r.id === state.playerRiderId);
      isTop4OnTeam = idx >= 0 && idx < 4;
    }

    if (state.dsTrust >= 45 || isTop4OnTeam) {
      const assignedRole =
        state.dsTrust >= 70 ? 'secondary-leader' : state.dsTrust >= 50 ? 'third-leader' : 'domestique';
      return {
        allowed: true,
        approved: true,
        reason:
          state.dsTrust >= 45
            ? 'DS granted your request to join this ProSeries startlist.'
            : 'Added to the ProSeries startlist as a top-4 rated rider on the team.',
        assignedRole,
      };
    }

    return {
      allowed: true,
      approved: false,
      reason: 'Requires DS Trust >= 45 or a top-4 team rating to lobby into a ProSeries race.',
    };
  }

  // WorldTour (Monument / Grand Tour / 1.UWT / 2.UWT)
  let isTop3CourseFit = false;
  if (teamRiders.length > 0) {
    const matchingEvent = seasonCalendar?.find(
      (ev) => getSeasonEventId(ev) === targetEventId || ev.title === targetEventName
    );
    const fitRanked = [...teamRiders]
      .map((r) => ({
        id: r.id,
        fit: computeSeasonCourseFitRating(r, matchingEvent, tourDiv),
      }))
      .sort((a, b) => b.fit - a.fit);
    const idx = fitRanked.findIndex((r) => r.id === state.playerRiderId);
    isTop3CourseFit = idx >= 0 && idx < 3;
  }

  if (state.dsTrust >= 60 || (state.dsTrust >= 40 && isTop3CourseFit)) {
    const assignedRole =
      state.dsTrust >= 70 ? 'secondary-leader' : 'domestique';
    return {
      allowed: true,
      approved: true,
      reason:
        state.dsTrust >= 60
          ? 'DS approved your late selection to this WorldTour startlist.'
          : 'Approved on course-fit strength (top-3 on team with DS Trust >= 40).',
      assignedRole,
    };
  }

  return {
    allowed: true,
    approved: false,
    reason:
      'WorldTour lobby requires DS Trust >= 60 (or DS Trust >= 40 with top-3 team course-fit).',
  };
}

export function evaluateScheduleAction(
  state: Pick<
    CareerSaveState,
    'schedule' | 'playerFatigue' | 'dsTrust' | 'currentTeam' | 'playerRiderId' | 'division'
  >,
  eventId: string,
  action: 'skip' | 'lobby-enter' | 'switch-track',
  liveRoster?: ReadonlyArray<ProRiderDefinition>,
  seasonCalendar?: ReadonlyArray<SeasonCalendarEvent>,
  targetParallelEventId?: string
): ScheduleActionResult {
  const item = state.schedule.find((s) => s.eventId === eventId);
  if (!item) {
    return {
      allowed: false,
      approved: false,
      reason: `Event "${eventId}" was not found on the schedule.`,
    };
  }

  if (action === 'skip') {
    const fatigueDelta = getSkipRecoveryFatigueDelta(item.stageCount);

    if (!item.mandatoryByDs) {
      return {
        allowed: true,
        approved: true,
        dsTrustDelta: 0,
        fatigueDelta,
        reason: 'Optional event skipped with full DS approval.',
      };
    }

    if (state.playerFatigue >= 75) {
      return {
        allowed: true,
        approved: true,
        dsTrustDelta: 0,
        fatigueDelta,
        reason: `DS approved recovery skip (fatigue ${Math.round(state.playerFatigue)} >= 75).`,
      };
    }

    if (state.dsTrust >= 70) {
      return {
        allowed: true,
        approved: true,
        dsTrustDelta: 0,
        fatigueDelta,
        reason: 'Team Captain calendar veto exercised — no DS Trust penalty.',
      };
    }

    return {
      allowed: true,
      approved: true,
      dsTrustDelta: -8,
      fatigueDelta,
      reason: 'Skipped a mandatory DS race while fresh (-8 DS Trust).',
    };
  }

  if (action === 'switch-track') {
    if (item.status !== 'upcoming') {
      return {
        allowed: false,
        approved: false,
        reason: 'Cannot switch tracks on a completed or fast-simmed block.',
      };
    }
    const target = item.parallelEvents?.find((p) => p.eventId === targetParallelEventId);
    if (!target || target.status !== 'upcoming') {
      return {
        allowed: false,
        approved: false,
        reason: 'No upcoming concurrent race was found for this block.',
      };
    }

    const currentCat = getScheduleItemUciCategory(item);
    const currentTier = uciCategoryToTier(currentCat);
    const targetTier = uciCategoryToTier(target.uciCategory);

    // Moving UP to a higher UCI category uses lobby-entry thresholds
    if (targetTier < currentTier) {
      return evaluateLobbyEntryForCategory({
        state,
        targetCategory: target.uciCategory,
        targetEventId: target.eventId,
        targetEventName: target.eventName,
        liveRoster,
        seasonCalendar,
      });
    }

    // Moving DOWN to a lower-tier tune-up / recovery track
    if (state.playerFatigue >= 50 || state.dsTrust >= 70 || !item.mandatoryByDs) {
      const assignedRole: StageRaceTeamRole =
        state.dsTrust >= 70
          ? 'leader'
          : state.dsTrust >= 45
            ? 'secondary-leader'
            : item.assignedRole;
      const reason =
        state.playerFatigue >= 50
          ? `DS approved dropping down to the tune-up track (fatigue ${Math.round(state.playerFatigue)} >= 50).`
          : state.dsTrust >= 70
            ? 'Team Captain exercised track-switch privilege — no DS Trust penalty.'
            : 'Switched to the concurrent lower-tier track with DS approval.';
      return {
        allowed: true,
        approved: true,
        dsTrustDelta: 0,
        reason,
        assignedRole,
      };
    }

    return {
      allowed: true,
      approved: false,
      reason:
        'Requires fatigue >= 50 or DS Trust >= 70 to drop down from a mandatory race.',
    };
  }

  // action === 'lobby-enter'
  if (item.kind === 'worlds' && !item.inviteEligible) {
    return {
      allowed: true,
      approved: false,
      reason: 'Not eligible for national federation World Championships selection yet.',
    };
  }

  if (item.nominated) {
    return {
      allowed: true,
      approved: true,
      reason: 'Already nominated on the DS startlist.',
      assignedRole: item.assignedRole,
    };
  }

  return evaluateLobbyEntryForCategory({
    state,
    targetCategory: getScheduleItemUciCategory(item),
    targetEventId: item.eventId,
    targetEventName: item.eventName,
    liveRoster,
    seasonCalendar,
  });
}

export function applyCareerTrackSwitch(
  schedule: ReadonlyArray<CareerScheduleItem>,
  blockEventId: string,
  targetParallelEventId: string,
  assignedRole?: StageRaceTeamRole
): CareerScheduleItem[] {
  return schedule.map((item) => {
    if (item.eventId !== blockEventId || !item.parallelEvents?.length) return item;
    const targetIdx = item.parallelEvents.findIndex(
      (p) => p.eventId === targetParallelEventId && p.status === 'upcoming'
    );
    if (targetIdx < 0) return item;

    const target = item.parallelEvents[targetIdx];
    const currentCat = getScheduleItemUciCategory(item);
    const currentSlotType: SeasonEventSlotType =
      item.stageCount >= 8
        ? 'grand-tour'
        : item.stageCount >= 2
          ? 'stage-race'
          : currentCat === 'worldtour' && item.mandatoryByDs
            ? 'monument'
            : 'classic';

    const swappedOutRef: CareerParallelEventRef = {
      eventId: item.eventId,
      eventName: item.eventName,
      slotType: currentSlotType,
      uciCategory: currentCat,
      tier: uciCategoryToTier(currentCat),
      stageCount: item.stageCount,
      ...(item.routeId ? { routeId: item.routeId } : {}),
      ...(item.tourId ? { tourId: item.tourId } : {}),
      isPrimaryTrack: !target.isPrimaryTrack,
      status: 'upcoming',
    };

    const nextParallelEvents = item.parallelEvents.map((p, i) =>
      i === targetIdx ? swappedOutRef : p
    );

    const nextItem: CareerScheduleItem = {
      ...item,
      eventId: target.eventId,
      eventName: target.eventName,
      uciCategory: target.uciCategory,
      tier: target.tier,
      stageCount: target.stageCount,
      nominated: true,
      inviteEligible: true,
      playerDecision: 'pending',
      assignedRole: assignedRole ?? item.assignedRole,
      reconBuffActive: false,
      parallelEvents: nextParallelEvents,
    };

    if (target.routeId) nextItem.routeId = target.routeId;
    else delete nextItem.routeId;

    if (target.tourId) nextItem.tourId = target.tourId;
    else delete nextItem.tourId;

    return nextItem;
  });
}

function isSeasonCalendarEvent(spec: FastSimEventSpec): spec is SeasonCalendarEvent {
  return 'slotLabel' in spec && 'eventIndex' in spec;
}

function getEffectiveRiderRating(r: ProRiderDefinition, division: TourDivision): number {
  return typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
    ? r.rating
    : calculateRiderRating(r, division).rating;
}

function selectFastSimStarters(
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  division: TourDivision,
  maxTeams: number,
  ridersPerTeam: number,
  options?: {
    uciCategory?: UciRaceCategory;
    excludeRiderIds?: ReadonlySet<string>;
  }
): ProRiderDefinition[] {
  const exclude = options?.excludeRiderIds;
  const uciCategory = options?.uciCategory;
  const isClass1 = uciCategory === 'class1';
  const squadCap = Math.max(1, ridersPerTeam);

  // Classify team tiers on the FULL roster so excluding concurrent .UWT starters
  // never demotes a Tier 1 WorldTeam to Tier 2.
  const fullTierMap = classifyTeamTiersFromRatings(
    liveRoster,
    (r) => getEffectiveRiderRating(r as ProRiderDefinition, division),
    { division }
  );

  const byTeam = new Map<string, ProRiderDefinition[]>();
  for (const r of liveRoster) {
    if (exclude && (exclude.has(r.id) || exclude.has(resolveCanonicalRiderId(r.id)))) {
      continue;
    }
    const list = byTeam.get(r.team);
    if (list) list.push(r);
    else byTeam.set(r.team, [r]);
  }

  const teamCandidates = Array.from(byTeam.entries()).map(([teamName, riders]) => {
    const sorted = [...riders].sort(
      (a, b) => getEffectiveRiderRating(b, division) - getEffectiveRiderRating(a, division)
    );
    const tier = fullTierMap[teamName]?.tier ?? 2;
    const avgRating =
      fullTierMap[teamName]?.avgRating ??
      sorted.slice(0, squadCap).reduce((s, x) => s + getEffectiveRiderRating(x, division), 0) /
        Math.max(1, Math.min(squadCap, sorted.length));
    return {
      teamName,
      tier,
      avgRating,
      payload: sorted,
    };
  });

  const invitedTeams = selectStartlistTeamsByUciCategory(
    teamCandidates,
    uciCategory,
    Math.max(1, maxTeams)
  );

  const starters: ProRiderDefinition[] = [];
  for (const t of invitedTeams) {
    const ceilingResult = applyUciRatingCeilingToPool(t.payload, {
      uciCategory,
      division,
      getRating: (r) => getEffectiveRiderRating(r, division),
      squadSize: squadCap,
      allowBackfill: true,
    });
    let eligible = ceilingResult.eligible;

    // Secondary guard for synthetic low-rated Tier 1 teams on Class 1 events
    if (
      isClass1 &&
      t.tier === 1 &&
      ceilingResult.excludedByCeiling.length === 0 &&
      eligible.length > squadCap
    ) {
      const profiles = computeSeasonAiTeamRoleProfiles(eligible, { division });
      const nonCaptains = eligible.filter((r) => {
        const cid = resolveCanonicalRiderId(r.id);
        const prof = profiles[cid] ?? profiles[r.id];
        return !(prof?.isTdfLeader || prof?.isClassicsLeader);
      });
      if (nonCaptains.length >= squadCap) {
        eligible = nonCaptains;
      } else if (nonCaptains.length > 0) {
        eligible = [
          ...nonCaptains,
          ...eligible.filter((r) => !nonCaptains.includes(r)),
        ];
      }
    }

    // Keep naturally eligible riders (under ceiling) ranked highest, followed by any lowest-rated backfill
    const pulledSet = new Set(ceilingResult.pulledBack.map((r) => r.id));
    const ordered = [
      ...eligible
        .filter((r) => !pulledSet.has(r.id))
        .sort((a, b) => getEffectiveRiderRating(b, division) - getEffectiveRiderRating(a, division)),
      ...ceilingResult.pulledBack,
    ];
    starters.push(...ordered.slice(0, squadCap));
  }
  return starters;
}

/**
 * Pure helper proving that concurrent blocks receive strictly disjoint AI startlists.
 */
export function partitionDisjointBlockStarters(params: {
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  primaryCategory: UciRaceCategory;
  siblingCategory: UciRaceCategory;
  division: TourDivision;
  maxTeams?: number;
  ridersPerTeam?: number;
}): {
  primaryStarters: ProRiderDefinition[];
  siblingStarters: ProRiderDefinition[];
  overlapIds: string[];
} {
  const maxTeams = params.maxTeams ?? SEASON_TEAM_COUNT;
  const ridersPerTeam =
    params.ridersPerTeam ?? getSeasonRidersPerTeam(undefined, params.division);

  const primaryStarters = selectFastSimStarters(
    params.liveRoster,
    params.division,
    maxTeams,
    ridersPerTeam,
    { uciCategory: params.primaryCategory }
  );
  const primaryIdSet = new Set(primaryStarters.map((r) => r.id));

  const siblingStarters = selectFastSimStarters(
    params.liveRoster,
    params.division,
    maxTeams,
    ridersPerTeam,
    {
      uciCategory: params.siblingCategory,
      excludeRiderIds: primaryIdSet,
    }
  );
  const overlapIds = siblingStarters
    .filter((r) => primaryIdSet.has(r.id))
    .map((r) => r.id);

  return { primaryStarters, siblingStarters, overlapIds };
}

function addPoints(
  map: Record<string, number>,
  key: string,
  pts: number
): void {
  if (pts <= 0) return;
  map[key] = (map[key] ?? 0) + pts;
}

function awardPointsTable(params: {
  orderedRiderIds: string[];
  riderById: Map<string, ProRiderDefinition>;
  table: readonly number[];
  multiplier: SeasonCompetitionMultiplier;
  riderPointsDelta: Record<string, number>;
  teamPointsDelta: Record<string, number>;
}): void {
  const { orderedRiderIds, riderById, table, multiplier, riderPointsDelta, teamPointsDelta } =
    params;
  const limit = Math.min(orderedRiderIds.length, table.length);
  for (let i = 0; i < limit; i++) {
    const id = orderedRiderIds[i];
    const r = riderById.get(id);
    if (!r) continue;
    const pts = computeScaledSeasonPoints(table[i], multiplier);
    addPoints(riderPointsDelta, id, pts);
    addPoints(teamPointsDelta, r.team, pts);
  }
}

export function fastSimEvent(
  eventSpec: FastSimEventSpec,
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  fatigueByRiderId: Readonly<Record<string, number | SeasonRiderFatigueState>> = {},
  seed = 1
): FastSimEventResult {
  const rng = createSeededRng(seed);
  const isCal = isSeasonCalendarEvent(eventSpec);

  const eventId = isCal ? getSeasonEventId(eventSpec) : eventSpec.eventId;
  const slotType: SeasonEventSlotType = eventSpec.slotType;
  const stageCount = isCal
    ? getEventStageCount(eventSpec)
    : Math.max(
        1,
        eventSpec.stageCount ??
          (slotType === 'grand-tour' ? 10 : slotType === 'stage-race' ? 5 : 1)
      );

  const firstRider = liveRoster[0];
  const division: TourDivision =
    (!isCal && eventSpec.division) ||
    (firstRider && (firstRider.id.startsWith('wpro-') || firstRider.id.startsWith('wregen_'))
      ? 'womens'
      : 'mens');

  const maxTeams = (!isCal && eventSpec.maxTeams) || SEASON_TEAM_COUNT;
  const ridersPerTeam =
    (!isCal && eventSpec.ridersPerTeam) || getSeasonRidersPerTeam(undefined, division);

  const resolvedUciCategory: UciRaceCategory = isCal
    ? resolveUciRaceCategory({
        uciCategory: eventSpec.uciCategory,
        name: eventSpec.title,
        stageCount,
        isMonument: slotType === 'monument',
        isGrandTour: slotType === 'grand-tour',
      })
    : resolveUciRaceCategory({
        uciCategory: eventSpec.uciCategory,
        name: eventSpec.eventName,
        stageCount,
        isMonument: slotType === 'monument',
        isGrandTour: slotType === 'grand-tour',
      });
  const excludeRiderIds = !isCal ? eventSpec.excludeRiderIds : undefined;

  const starters = selectFastSimStarters(liveRoster, division, maxTeams, ridersPerTeam, {
    uciCategory: resolvedUciCategory,
    excludeRiderIds,
  });
  const starterRiderIds = starters.map((r) => r.id);
  const { multiplier: competitionMultiplier } = computeSeasonCompetitionMultiplier(
    starters,
    division
  );

  // Precompute profile weights and fatigued rider base metrics ONCE per event for <50ms speed
  const baseProfileWeights = isCal
    ? inferSeasonEventProfileWeights(eventSpec)
    : inferSeasonEventProfileWeights(
        eventSpec.profile ??
          (slotType === 'stage-race' || slotType === 'grand-tour' ? 'stage-race' : 'hilly')
      );

  interface FastRiderPrecomp {
    rider: ProRiderDefinition;
    baseRating: number;
    courseFit: number;
    baseFatigue: number;
    sprintScore: number;
    komScore: number;
    effCp: number;
    effWp: number;
    effSprint: number;
    // Cumulative stage-race metrics
    gcTimeScore: number;
    sprintPts: number;
    komPts: number;
    addedFatigue: number;
  }

  const riderById = new Map<string, ProRiderDefinition>();
  const precomp: FastRiderPrecomp[] = starters.map((rider) => {
    riderById.set(rider.id, rider);
    const rawFatigueEntry = fatigueByRiderId[rider.id];
    const baseFatigue = clamp(
      typeof rawFatigueEntry === 'number'
        ? rawFatigueEntry
        : rawFatigueEntry?.fatigue ?? 0,
      0,
      100
    );
    const baseCP = rider.criticalPower;
    const baseWp = resolveRiderWPrimeJoules(rider);
    const baseSprint = getProRiderSprintPower(rider);
    const phys = computeEffectivePhysiologyForFatigue({
      baseCP,
      baseWPrimeMax: baseWp,
      baseSprintPower: baseSprint,
      fatigue: baseFatigue,
    });

    const baseRating =
      typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0
        ? rider.rating
        : calculateRiderRating(rider, division).rating;

    // Lightweight course-fit using fatigued physiology
    const courseFit = computeSeasonCourseFitRating(
      {
        ...rider,
        criticalPower: phys.effectiveCP,
        wPrimeJoules: phys.effectiveWPrimeMax,
        maxSprintPower: phys.effectiveSprintPower,
      },
      isCal ? eventSpec : eventSpec.profile ?? 'hilly',
      division
    );

    const wkg = phys.effectiveCP / Math.max(40, rider.weightKg || 68);
    const lowerPheno = (rider.phenotype || '').toLowerCase();
    const isSprinter = lowerPheno.includes('sprinter');
    const isClimber = lowerPheno.includes('climber') || lowerPheno.includes('all-rounder');

    const sprintScore =
      phys.effectiveSprintPower * 0.055 +
      phys.effectiveWPrimeMax / 1000 +
      (isSprinter ? 12 : 0);
    const komScore =
      wkg * 14 + phys.effectiveCP * 0.03 + (isClimber ? 10 : isSprinter ? -6 : 0);

    return {
      rider,
      baseRating,
      courseFit,
      baseFatigue,
      sprintScore,
      komScore,
      effCp: phys.effectiveCP,
      effWp: phys.effectiveWPrimeMax,
      effSprint: phys.effectiveSprintPower,
      gcTimeScore: 0,
      sprintPts: 0,
      komPts: 0,
      addedFatigue: 0,
    };
  });

  const riderPointsDelta: Record<string, number> = {};
  const teamPointsDelta: Record<string, number> = {};
  const fatigueDeltaByRider: Record<string, number> = {};
  const categoriesAwarded: SeasonPointAwardCategory[] = [];

  // -------------------------------------------------------------------------
  // One-day Classic or Monument
  // -------------------------------------------------------------------------
  if (stageCount <= 1 || slotType === 'classic' || slotType === 'monument') {
    const scored = precomp
      .map((p) => {
        const variance = (rng() - 0.5) * 14;
        const fatiguePenalty = p.baseFatigue * 0.06;
        const perf =
          p.courseFit * 0.72 + p.baseRating * 0.28 - fatiguePenalty + variance;
        return { p, perf };
      })
      .sort((a, b) => b.perf - a.perf);

    const orderedIds = scored.map((x) => x.p.rider.id);
    const isMonument = slotType === 'monument';
    const category: SeasonPointAwardCategory = isMonument ? 'monument' : 'classic';
    const table = isMonument ? SEASON_POINTS_TOP_40 : SEASON_POINTS_TOP_30;

    awardPointsTable({
      orderedRiderIds: orderedIds,
      riderById,
      table,
      multiplier: competitionMultiplier,
      riderPointsDelta,
      teamPointsDelta,
    });
    categoriesAwarded.push(category);

    // Classic/Monument fatigue load (~10..20)
    const baseLoad = isMonument ? 15 : 11;
    for (const p of precomp) {
      const load = Math.round((baseLoad + rng() * 5) * 10) / 10;
      fatigueDeltaByRider[p.rider.id] = load;
    }

    return {
      eventId,
      competitionMultiplier,
      top10: scored.slice(0, 10).map((x, idx) => ({
        riderId: x.p.rider.id,
        name: x.p.rider.name,
        team: x.p.rider.team,
        rank: idx + 1,
      })),
      riderPointsDelta,
      teamPointsDelta,
      fatigueDeltaByRider,
      categoriesAwarded,
      starterRiderIds,
    };
  }

  // -------------------------------------------------------------------------
  // Multi-Stage Race (5-stage tour or 10-stage Grand Tour)
  // -------------------------------------------------------------------------
  const isGrandTour = slotType === 'grand-tour' || stageCount >= 8;
  const stageTablePoints = [15, 11, 8, 6, 4, 3, 2, 1];
  const stageTypes: Array<'flat' | 'hilly' | 'mountain'> = [];
  for (let s = 0; s < stageCount; s++) {
    if (s % 3 === 0) stageTypes.push('flat');
    else if (s % 3 === 1) stageTypes.push('hilly');
    else stageTypes.push('mountain');
  }

  for (let s = 0; s < stageCount; s++) {
    const stType = stageTypes[s];
    const flatMult = stType === 'flat' ? 1 : 0.2;
    const hillMult = stType === 'hilly' ? 1 : 0.3;
    const mtnMult = stType === 'mountain' ? 1 : 0.25;

    const stageScores = precomp.map((p) => {
      const curFatigue = clamp(p.baseFatigue + p.addedFatigue, 0, 100);
      const dynFatiguePenalty = curFatigue * 0.075;
      const raw =
        (p.sprintScore * 0.48 * flatMult +
          p.courseFit * 0.72 * hillMult +
          p.komScore * 0.56 * mtnMult +
          p.baseRating * 0.45 *
            (0.4 + baseProfileWeights.mountainWeight * 0.3)) -
        dynFatiguePenalty +
        (rng() - 0.5) * 12;

      return { p, raw };
    });

    stageScores.sort((a, b) => b.raw - a.raw);
    const stageOrderedIds = stageScores.map((x) => x.p.rider.id);

    awardPointsTable({
      orderedRiderIds: stageOrderedIds,
      riderById,
      table: SEASON_POINTS_TOP_10,
      multiplier: competitionMultiplier,
      riderPointsDelta,
      teamPointsDelta,
    });

    // Accumulate GC gap-weighted performance, Sprint jersey pts, and KOM jersey pts
    const winnerRaw = stageScores[0]?.raw ?? 0;
    const gcGapWeight = stType === 'mountain' ? 1.4 : stType === 'hilly' ? 0.9 : 0.25;

    for (let i = 0; i < stageScores.length; i++) {
      const { p, raw } = stageScores[i];
      const deltaFromWinner = Math.max(0, winnerRaw - raw);
      // Lower cumulative gap is better for GC
      p.gcTimeScore += deltaFromWinner * gcGapWeight;

      if (i < stageTablePoints.length) {
        if (stType === 'flat') {
          p.sprintPts += stageTablePoints[i] * 2;
        } else if (stType === 'hilly') {
          p.sprintPts += stageTablePoints[i];
          p.komPts += stageTablePoints[i];
        } else {
          p.komPts += stageTablePoints[i] * 2;
        }
      }

      // Per-stage physiological load (~10..14) minus overnight recovery (-5)
      const stageLoad = 9.5 + rng() * 4.0 + (stType === 'mountain' ? 1.5 : 0);
      p.addedFatigue += stageLoad;
      if (s < stageCount - 1) {
        p.addedFatigue = Math.max(0, p.addedFatigue - SEASON_RECOVERY_STAGE_OVERNIGHT);
      }
      // Grand Tour Rest Day after Stage 5
      if (isGrandTour && s === 4) {
        p.addedFatigue = Math.max(0, p.addedFatigue - SEASON_RECOVERY_REST_DAY);
      }
    }
  }

  categoriesAwarded.push('stage');

  // Overall GC classification
  const gcOrdered = [...precomp].sort((a, b) => a.gcTimeScore - b.gcTimeScore);
  const gcIds = gcOrdered.map((p) => p.rider.id);
  const gcTable = isGrandTour ? SEASON_POINTS_TOP_40 : SEASON_POINTS_TOP_30;
  awardPointsTable({
    orderedRiderIds: gcIds,
    riderById,
    table: gcTable,
    multiplier: competitionMultiplier,
    riderPointsDelta,
    teamPointsDelta,
  });
  categoriesAwarded.push('gc');

  // Final Sprint jersey classification
  const sprintOrdered = [...precomp].sort((a, b) => {
    if (b.sprintPts !== a.sprintPts) return b.sprintPts - a.sprintPts;
    return b.sprintScore - a.sprintScore;
  });
  awardPointsTable({
    orderedRiderIds: sprintOrdered.map((p) => p.rider.id),
    riderById,
    table: SEASON_POINTS_TOP_10,
    multiplier: competitionMultiplier,
    riderPointsDelta,
    teamPointsDelta,
  });
  categoriesAwarded.push('sprint');

  // Final KOM jersey classification
  const komOrdered = [...precomp].sort((a, b) => {
    if (b.komPts !== a.komPts) return b.komPts - a.komPts;
    return b.komScore - a.komScore;
  });
  awardPointsTable({
    orderedRiderIds: komOrdered.map((p) => p.rider.id),
    riderById,
    table: SEASON_POINTS_TOP_10,
    multiplier: competitionMultiplier,
    riderPointsDelta,
    teamPointsDelta,
  });
  categoriesAwarded.push('kom');

  for (const p of precomp) {
    fatigueDeltaByRider[p.rider.id] = Math.round(p.addedFatigue * 10) / 10;
  }

  return {
    eventId,
    competitionMultiplier,
    top10: gcOrdered.slice(0, 10).map((p, idx) => ({
      riderId: p.rider.id,
      name: p.rider.name,
      team: p.rider.team,
      rank: idx + 1,
    })),
    riderPointsDelta,
    teamPointsDelta,
    fatigueDeltaByRider,
    categoriesAwarded,
    jerseyWinners: {
      gc: gcOrdered[0]?.rider.id ?? '',
      sprint: sprintOrdered[0]?.rider.id ?? '',
      kom: komOrdered[0]?.rider.id ?? '',
    },
    starterRiderIds,
  };
}

export interface SettleCareerBlockSiblingsResult {
  schedule: CareerScheduleItem[];
  activeSeasonState: SeasonSaveData | null;
  settledSiblingResults: FastSimEventResult[];
}

/**
 * Fast-sims any upcoming concurrent parallelEvents on a completed/skipped Career block,
 * strictly excluding the player and any riders who raced the block's primary track.
 * Merges UCI points and rider fatigue into activeSeasonState and stamps winner metadata.
 */
export function settleCareerBlockSiblings(params: {
  career: Pick<
    CareerSaveState,
    'schedule' | 'activeSeasonState' | 'playerRiderId' | 'currentTeam' | 'division' | 'seasonYear'
  >;
  blockEventId: string;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  excludedRiderIds?: Iterable<string>;
  seed?: number;
}): SettleCareerBlockSiblingsResult {
  const { career, blockEventId, liveRoster, excludedRiderIds, seed } = params;
  const targetIdx = career.schedule.findIndex((s) => s.eventId === blockEventId);
  if (targetIdx < 0) {
    return {
      schedule: career.schedule,
      activeSeasonState: career.activeSeasonState,
      settledSiblingResults: [],
    };
  }

  const blockItem = career.schedule[targetIdx];
  const siblings = blockItem.parallelEvents;
  if (!siblings || siblings.length === 0) {
    return {
      schedule: career.schedule,
      activeSeasonState: career.activeSeasonState,
      settledSiblingResults: [],
    };
  }

  const upcomingSiblings = siblings.filter((s) => s.status === 'upcoming');
  if (upcomingSiblings.length === 0) {
    return {
      schedule: career.schedule,
      activeSeasonState: career.activeSeasonState,
      settledSiblingResults: [],
    };
  }

  const tourDiv = toTourDivision(career.division);
  const excludeSet = new Set<string>([career.playerRiderId]);
  if (excludedRiderIds) {
    for (const id of excludedRiderIds) {
      if (!id) continue;
      excludeSet.add(id);
      excludeSet.add(resolveCanonicalRiderId(id));
    }
  }

  let nextSeasonState = career.activeSeasonState;
  const settledSiblingResults: FastSimEventResult[] = [];
  const nextSiblingsByEventId = new Map<string, CareerParallelEventRef>();

  const riderById = new Map<string, ProRiderDefinition>();
  for (const r of liveRoster) {
    riderById.set(r.id, r);
  }

  for (let i = 0; i < upcomingSiblings.length; i++) {
    const sib = upcomingSiblings[i];
    const simResult = fastSimEvent(
      {
        eventId: sib.eventId,
        eventName: sib.eventName,
        slotType: sib.slotType,
        stageCount: sib.stageCount,
        division: tourDiv,
        uciCategory: sib.uciCategory,
        excludeRiderIds: excludeSet,
      },
      liveRoster,
      nextSeasonState?.fatiguedRiderIds ?? {},
      (seed ?? career.seasonYear * 2027) + i * 131 + sib.eventId.length * 17
    );

    settledSiblingResults.push(simResult);
    if (simResult.starterRiderIds) {
      for (const sid of simResult.starterRiderIds) {
        excludeSet.add(sid);
        excludeSet.add(resolveCanonicalRiderId(sid));
      }
    }

    if (nextSeasonState) {
      const nextRiderStandings: Record<string, SeasonRiderStanding> = {
        ...nextSeasonState.riderStandings,
      };
      const nextTeamStandings: Record<string, SeasonTeamStanding> = {
        ...nextSeasonState.teamStandings,
      };
      const nextFatigue: Record<string, SeasonRiderFatigueState> = {
        ...nextSeasonState.fatiguedRiderIds,
      };

      const winnerId = simResult.top10[0]?.riderId;
      const isStageRace = sib.slotType === 'stage-race' || sib.slotType === 'grand-tour';
      const isMonument = sib.slotType === 'monument';

      for (const [rid, pts] of Object.entries(simResult.riderPointsDelta)) {
        const def = riderById.get(rid);
        if (!def) continue;
        const pal = getTeamPalette(def.team, tourDiv);
        const prev = nextRiderStandings[rid];
        const isWin = rid === winnerId;
        const isPod = simResult.top10.slice(0, 3).some((t) => t.riderId === rid);
        nextRiderStandings[rid] = {
          riderId: rid,
          riderName: prev?.riderName ?? def.name,
          teamName: prev?.teamName ?? def.team,
          nationality: prev?.nationality ?? def.nationality ?? 'USA',
          jerseyColor: prev?.jerseyColor ?? pal.jersey,
          rating: prev?.rating ?? getEffectiveRiderRating(def, tourDiv),
          phenotype: prev?.phenotype ?? def.phenotype,
          points: (prev?.points ?? 0) + pts,
          stageWins: prev?.stageWins ?? 0,
          classicWins:
            (prev?.classicWins ?? 0) + (!isStageRace && !isMonument && isWin ? 1 : 0),
          monumentWins: (prev?.monumentWins ?? 0) + (isMonument && isWin ? 1 : 0),
          gcWins: (prev?.gcWins ?? 0) + (isStageRace && isWin ? 1 : 0),
          sprintJerseys:
            (prev?.sprintJerseys ?? 0) + (simResult.jerseyWinners?.sprint === rid ? 1 : 0),
          komJerseys:
            (prev?.komJerseys ?? 0) + (simResult.jerseyWinners?.kom === rid ? 1 : 0),
          podiums: (prev?.podiums ?? 0) + (isPod ? 1 : 0),
          eventsEntered: (prev?.eventsEntered ?? 0) + 1,
          isUserTeam: prev?.isUserTeam ?? def.team === career.currentTeam,
        };
      }

      for (const [team, pts] of Object.entries(simResult.teamPointsDelta)) {
        const pal = getTeamPalette(team, tourDiv);
        const prev = nextTeamStandings[team];
        const winTeam = simResult.top10[0]?.team;
        const isWin = team === winTeam;
        nextTeamStandings[team] = {
          teamName: team,
          jerseyColor: prev?.jerseyColor ?? pal.jersey,
          accentColor: prev?.accentColor ?? pal.accent,
          points: (prev?.points ?? 0) + pts,
          stageWins: prev?.stageWins ?? 0,
          classicWins:
            (prev?.classicWins ?? 0) + (!isStageRace && !isMonument && isWin ? 1 : 0),
          monumentWins: (prev?.monumentWins ?? 0) + (isMonument && isWin ? 1 : 0),
          gcWins: (prev?.gcWins ?? 0) + (isStageRace && isWin ? 1 : 0),
          sprintJerseys: prev?.sprintJerseys ?? 0,
          komJerseys: prev?.komJerseys ?? 0,
          podiums: prev?.podiums ?? 0,
          isUserTeam: prev?.isUserTeam ?? team === career.currentTeam,
        };
      }

      for (const [rid, delta] of Object.entries(simResult.fatigueDeltaByRider)) {
        if (!delta) continue;
        const prev = nextFatigue[rid];
        const nextVal = clamp((prev?.fatigue ?? 0) + delta, 0, 100);
        nextFatigue[rid] = {
          riderId: rid,
          fatigue: Math.round(nextVal * 10) / 10,
          startingGlycogenPct: prev?.startingGlycogenPct ?? 1.0,
          fatigued: nextVal > 0,
          lastGlycogenPercent: prev?.lastGlycogenPercent ?? 100,
          lastStageLoad: delta,
          updatedAtEventIndex: blockItem.blockIndex
            ? blockItem.blockIndex - 1
            : prev?.updatedAtEventIndex ?? 0,
        };
      }

      nextSeasonState = {
        ...nextSeasonState,
        riderStandings: nextRiderStandings,
        teamStandings: nextTeamStandings,
        fatiguedRiderIds: nextFatigue,
        updatedAt: Date.now(),
      };
    }

    const winner = simResult.top10[0];
    nextSiblingsByEventId.set(sib.eventId, {
      ...sib,
      status: 'fast-simmed',
      ...(winner ? { winnerName: winner.name, winnerTeam: winner.team } : {}),
      competitionMultiplier: simResult.competitionMultiplier,
    });
  }

  const schedule = career.schedule.map((item, idx) => {
    if (idx !== targetIdx || !item.parallelEvents) return item;
    return {
      ...item,
      parallelEvents: item.parallelEvents.map(
        (s) => nextSiblingsByEventId.get(s.eventId) ?? s
      ),
    };
  });

  return {
    schedule,
    activeSeasonState: nextSeasonState,
    settledSiblingResults,
  };
}

export interface FutureCalendarChange {
  slotLabel: string;
  eventId: string;
  oldEventName: string;
  newEventName: string;
  oldUciCategory: UciRaceCategory;
  newUciCategory: UciRaceCategory;
  oldStageCount: number;
  newStageCount: number;
  siblingChange: {
    oldName: string | null;
    newName: string | null;
  } | null;
  preservedDecision: boolean;
  preservedTraining: boolean;
}

export interface FutureCalendarUpdateResult {
  nextSchedule: CareerScheduleItem[];
  nextSeasonCalendar: SeasonCalendarEvent[];
  lockedCount: number;
  futureCount: number;
  changes: FutureCalendarChange[];
}

export function previewFutureCalendarUpdate(params: {
  career: CareerSaveState;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  seasonCalendar: ReadonlyArray<SeasonCalendarEvent>;
  currentSeasonRiderPoints?: Record<string, number>;
  options?: {
    savedRoutes?: ReadonlyArray<CourseRoute>;
    savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
    activeEventIds?: ReadonlyArray<string>;
  };
}): FutureCalendarUpdateResult {
  const { career, liveRoster, seasonCalendar, currentSeasonRiderPoints, options } = params;
  const activeSet = new Set(options?.activeEventIds ?? []);
  const schedule = career.schedule ?? [];

  // Lock all past events, the very next upcoming event, and any active mid-race/tour events
  const nextUpcomingIdx = schedule.findIndex((item) => item.status === 'upcoming');
  const lockedIdxSet = new Set<number>();
  const reservedRouteIds = new Set<string>();
  const reservedRouteNames = new Set<string>();
  const reservedTourIds = new Set<string>();
  const reservedTourNames = new Set<string>();
  const lockedBlockIndices = new Set<number>();

  // Infer blockIndex for legacy season items missing explicit blockIndex
  const seasonOrderBlockByScheduleIdx = new Map<number, number>();
  let seasonCounter = 0;
  for (let i = 0; i < schedule.length; i++) {
    const item = schedule[i];
    if (item.kind === 'season') {
      seasonCounter += 1;
      seasonOrderBlockByScheduleIdx.set(i, item.blockIndex ?? seasonCounter);
    }
  }

  for (let i = 0; i < schedule.length; i++) {
    const item = schedule[i];
    const isLocked =
      item.status !== 'upcoming' ||
      i === nextUpcomingIdx ||
      activeSet.has(item.eventId);

    if (!isLocked) continue;
    lockedIdxSet.add(i);

    const itemIsTour = Boolean(item.tourId) || item.stageCount >= 2;
    if (item.routeId) reservedRouteIds.add(item.routeId);
    if (item.tourId) reservedTourIds.add(item.tourId);
    const normItemName = normalizeRaceEventName(item.eventName);
    if (normItemName) {
      if (itemIsTour) reservedTourNames.add(normItemName);
      else reservedRouteNames.add(normItemName);
    }
    for (const sib of item.parallelEvents ?? []) {
      const sibIsTour =
        sib.slotType === 'stage-race' ||
        sib.slotType === 'grand-tour' ||
        Boolean(sib.tourId) ||
        sib.stageCount >= 2;
      if (sib.routeId) reservedRouteIds.add(sib.routeId);
      if (sib.tourId) reservedTourIds.add(sib.tourId);
      const normSibName = normalizeRaceEventName(sib.eventName);
      if (normSibName) {
        if (sibIsTour) reservedTourNames.add(normSibName);
        else reservedRouteNames.add(normSibName);
      }
    }
    if (item.kind === 'season') {
      const bIdx = seasonOrderBlockByScheduleIdx.get(i);
      if (bIdx !== undefined) lockedBlockIndices.add(bIdx);
    }
  }

  const lockedCount = lockedIdxSet.size;
  const futureCount = Math.max(0, schedule.length - lockedCount);
  const existingCalendar = career.activeSeasonState?.calendar ?? [];

  if (futureCount === 0) {
    return {
      nextSchedule: schedule.map((s) => s),
      nextSeasonCalendar: existingCalendar.map((c) => c),
      lockedCount,
      futureCount: 0,
      changes: [],
    };
  }

  const freshSchedule = buildCareerSeasonSchedule(
    career,
    liveRoster,
    seasonCalendar,
    currentSeasonRiderPoints,
    {
      savedRoutes: options?.savedRoutes,
      savedCustomTours: options?.savedCustomTours,
      reservedRouteIds,
      reservedRouteNames,
      reservedTourIds,
      reservedTourNames,
      lockedBlockIndices,
    }
  );

  // Build fresh lookup maps
  const freshByBlockIndex = new Map<number, CareerScheduleItem>();
  const freshByEventId = new Map<string, CareerScheduleItem>();
  let freshNationals: CareerScheduleItem | undefined;
  let freshWorlds: CareerScheduleItem | undefined;

  for (const f of freshSchedule) {
    freshByEventId.set(f.eventId, f);
    if (f.kind === 'nationals') freshNationals = f;
    else if (f.kind === 'worlds') freshWorlds = f;
    else if (f.blockIndex !== undefined) freshByBlockIndex.set(f.blockIndex, f);
  }

  const changes: FutureCalendarChange[] = [];
  const rebuiltBlockIndices = new Set<number>();

  const nextSchedule: CareerScheduleItem[] = schedule.map((item, idx) => {
    if (lockedIdxSet.has(idx)) return item;

    let fresh: CareerScheduleItem | undefined;
    let resolvedBlockIndex = item.blockIndex;
    if (item.kind === 'nationals') {
      fresh = freshNationals;
    } else if (item.kind === 'worlds') {
      fresh = freshWorlds;
    } else {
      resolvedBlockIndex = seasonOrderBlockByScheduleIdx.get(idx);
      fresh =
        (resolvedBlockIndex !== undefined ? freshByBlockIndex.get(resolvedBlockIndex) : undefined) ??
        freshByEventId.get(item.eventId);
    }

    if (!fresh) return item;
    if (item.kind === 'season' && resolvedBlockIndex !== undefined) {
      rebuiltBlockIndices.add(resolvedBlockIndex);
    }

    // Preserve player track choice if they had previously switched primary <-> concurrent sibling
    let freshPrimaryEventId = fresh.eventId;
    let freshPrimaryName = fresh.eventName;
    let freshPrimaryTier = fresh.tier;
    let freshPrimaryCategory = fresh.uciCategory;
    let freshPrimaryStageCount = fresh.stageCount;
    let freshPrimaryRouteId = fresh.routeId;
    let freshPrimaryTourId = fresh.tourId;
    let freshParallelEvents = fresh.parallelEvents;

    if (
      item.parallelEvents &&
      item.parallelEvents.length > 0 &&
      fresh.parallelEvents &&
      fresh.parallelEvents.length > 0
    ) {
      const matchedSibIdx = fresh.parallelEvents.findIndex(
        (sib) =>
          item.eventId === sib.eventId ||
          (item.routeId && item.routeId === sib.routeId) ||
          (item.tourId && item.tourId === sib.tourId)
      );
      if (matchedSibIdx >= 0) {
        const sib = fresh.parallelEvents[matchedSibIdx];
        const demoted: CareerParallelEventRef = {
          eventId: fresh.eventId,
          eventName: fresh.eventName,
          slotType: sib.slotType,
          uciCategory: fresh.uciCategory ?? 'worldtour',
          tier: fresh.tier,
          stageCount: fresh.stageCount,
          ...(fresh.routeId ? { routeId: fresh.routeId } : {}),
          ...(fresh.tourId ? { tourId: fresh.tourId } : {}),
          isPrimaryTrack: !sib.isPrimaryTrack,
          status: 'upcoming',
        };
        freshPrimaryEventId = sib.eventId;
        freshPrimaryName = sib.eventName;
        freshPrimaryTier = sib.tier;
        freshPrimaryCategory = sib.uciCategory;
        freshPrimaryStageCount = sib.stageCount;
        freshPrimaryRouteId = sib.routeId;
        freshPrimaryTourId = sib.tourId;
        freshParallelEvents = [
          demoted,
          ...fresh.parallelEvents.filter((_, i) => i !== matchedSibIdx),
        ].sort((a, b) => a.tier - b.tier);
      }
    }

    const hasExplicitDecision =
      item.playerDecision === 'enter' || item.playerDecision === 'skip';
    const hasTraining =
      (item.trainingSessionsUsedInBlock ?? 0) > 0 || Boolean(item.reconBuffActive);

    const merged: CareerScheduleItem = {
      ...item,
      eventId: freshPrimaryEventId,
      eventName: freshPrimaryName,
      tier: freshPrimaryTier,
      uciCategory: freshPrimaryCategory,
      stageCount: freshPrimaryStageCount,
      blockIndex: fresh.blockIndex ?? resolvedBlockIndex ?? item.blockIndex,
      status: 'upcoming',
      // Preserve player decisions, role, eligibility, and current-block training
      mandatoryByDs: item.mandatoryByDs,
      nominated: item.nominated,
      inviteEligible: item.inviteEligible,
      playerDecision: item.playerDecision,
      assignedRole: item.assignedRole,
      trainingSessionsUsedInBlock: item.trainingSessionsUsedInBlock ?? 0,
      reconBuffActive: Boolean(item.reconBuffActive),
    };

    if (freshPrimaryRouteId) merged.routeId = freshPrimaryRouteId;
    else delete merged.routeId;

    if (freshPrimaryTourId) merged.tourId = freshPrimaryTourId;
    else delete merged.tourId;

    if (freshParallelEvents && freshParallelEvents.length > 0) {
      merged.parallelEvents = freshParallelEvents;
    } else {
      delete merged.parallelEvents;
    }

    const oldSibs = item.parallelEvents ?? [];
    const newSibs = merged.parallelEvents ?? [];
    const siblingChanged =
      oldSibs.length !== newSibs.length ||
      oldSibs.some((oldS, sIdx) => {
        const newS = newSibs[sIdx];
        return (
          (oldS?.eventName ?? null) !== (newS?.eventName ?? null) ||
          (oldS?.routeId ?? null) !== (newS?.routeId ?? null) ||
          (oldS?.tourId ?? null) !== (newS?.tourId ?? null)
        );
      });
    const oldSib = oldSibs[0] ?? null;
    const newSib = newSibs[0] ?? null;

    const primaryChanged =
      item.eventId !== merged.eventId ||
      item.eventName !== merged.eventName ||
      (item.routeId ?? null) !== (merged.routeId ?? null) ||
      (item.tourId ?? null) !== (merged.tourId ?? null) ||
      getScheduleItemUciCategory(item) !== getScheduleItemUciCategory(merged) ||
      item.stageCount !== merged.stageCount;

    if (primaryChanged || siblingChanged) {
      const slotLabel =
        item.kind === 'nationals'
          ? 'Nationals'
          : item.kind === 'worlds'
            ? 'Worlds'
            : resolvedBlockIndex !== undefined
              ? `Block ${resolvedBlockIndex}`
              : item.eventName;

      changes.push({
        slotLabel,
        eventId: merged.eventId,
        oldEventName: item.eventName,
        newEventName: merged.eventName,
        oldUciCategory: getScheduleItemUciCategory(item),
        newUciCategory: getScheduleItemUciCategory(merged),
        oldStageCount: item.stageCount,
        newStageCount: merged.stageCount,
        siblingChange: siblingChanged
          ? { oldName: oldSib?.eventName ?? null, newName: newSib?.eventName ?? null }
          : null,
        preservedDecision: hasExplicitDecision,
        preservedTraining: hasTraining,
      });
    }

    return merged;
  });

  // Sync rebuilt future entries in activeSeasonState.calendar without touching past/current events
  const currentEventIndex = career.activeSeasonState?.currentEventIndex ?? 0;
  const tourDiv = toTourDivision(career.division);
  const playerDef = liveRoster.find((r) => r.id === career.playerRiderId);
  const freshBlocks = buildCareerParallelCalendarBlocks(
    tourDiv,
    seasonCalendar,
    options?.savedRoutes ?? [],
    options?.savedCustomTours ?? [],
    {
      reservedRouteIds,
      reservedRouteNames,
      reservedTourIds,
      reservedTourNames,
      lockedBlockIndices,
      playerDef,
      seasonYear: career.seasonYear,
    }
  );
  const freshBlockByEventIdx = new Map<number, CareerParallelCalendarBlock>();
  for (const b of freshBlocks) {
    if (rebuiltBlockIndices.has(b.blockIndex)) {
      freshBlockByEventIdx.set(b.eventIndex, b);
    }
  }

  const nextSeasonCalendar: SeasonCalendarEvent[] = existingCalendar.map((entry, idx) => {
    if (idx <= currentEventIndex) return entry;
    const rebuiltBlock = freshBlockByEventIdx.get(idx);
    if (!rebuiltBlock) return entry;
    const p = rebuiltBlock.primary;
    const seasonTier =
      p.slotType === 'monument' || p.slotType === 'grand-tour' ? 'tier-1' : 'tier-2';
    return {
      ...entry,
      title: p.eventName,
      tier: seasonTier,
      uciCategory: p.uciCategory,
      totalDays: p.stageCount,
      route: p.route,
      tour: p.tour,
    };
  });

  return {
    nextSchedule,
    nextSeasonCalendar,
    lockedCount,
    futureCount,
    changes,
  };
}

export interface CareerSlotSwapOption {
  id: string;
  name: string;
  kind: 'route' | 'tour';
  uciCategory: UciRaceCategory;
  stageCount: number;
  distanceKm?: number;
  terrainLabel: 'Flat' | 'Cobbles' | 'Hilly' | 'Mountain' | 'Stage Race';
  courseFit: number;
  isCustom: boolean;
  isBestFit: boolean;
  route?: CourseRoute;
  tour?: StageRaceDefinition;
}

function getRouteTerrainLabel(
  route: CourseRoute
): 'Flat' | 'Cobbles' | 'Hilly' | 'Mountain' {
  const arch = classifyCourseArchetype(route);
  if (arch.archetype === 'cobbles') return 'Cobbles';
  if (arch.archetype === 'high-mountain-gc' || arch.archetype === 'medium-mountain') {
    return 'Mountain';
  }
  if (arch.archetype === 'punchy-classic' || arch.archetype === 'reduced-sprint') {
    return 'Hilly';
  }
  return 'Flat';
}

function resolveSlotKindForSwap(
  item: CareerScheduleItem,
  targetParallelEventId?: string
): {
  slotType: SeasonEventSlotType | 'nationals' | 'worlds';
  uciCategory: UciRaceCategory;
  currentRouteId?: string;
  currentTourId?: string;
  isTour: boolean;
  isGrandTour: boolean;
  isMonument: boolean;
} | null {
  if (targetParallelEventId) {
    const sib = item.parallelEvents?.find((p) => p.eventId === targetParallelEventId);
    if (!sib) return null;
    const isTour = sib.slotType === 'stage-race' || sib.slotType === 'grand-tour' || Boolean(sib.tourId) || sib.stageCount >= 2;
    const isGrandTour = sib.slotType === 'grand-tour' || sib.stageCount >= 8;
    const isMonument =
      sib.slotType === 'monument' || isMonumentCourse(sib.routeId, sib.eventName);
    return {
      slotType: sib.slotType,
      uciCategory: sib.uciCategory,
      currentRouteId: sib.routeId,
      currentTourId: sib.tourId,
      isTour,
      isGrandTour,
      isMonument,
    };
  }

  const uciCategory = getScheduleItemUciCategory(item);
  if (item.kind === 'nationals') {
    return {
      slotType: 'nationals',
      uciCategory: 'national_championship',
      currentRouteId: item.routeId,
      isTour: false,
      isGrandTour: false,
      isMonument: false,
    };
  }
  if (item.kind === 'worlds') {
    return {
      slotType: 'worlds',
      uciCategory: 'world_championship',
      currentRouteId: item.routeId,
      isTour: false,
      isGrandTour: false,
      isMonument: false,
    };
  }

  const bp =
    item.blockIndex !== undefined
      ? CAREER_PARALLEL_BLOCK_BLUEPRINT.find((b) => b.blockIndex === item.blockIndex)
      : undefined;
  const isTour = Boolean(item.tourId) || item.stageCount >= 2;
  const isGrandTour =
    item.stageCount >= 8 || (bp?.slotType === 'grand-tour' && uciCategory === 'worldtour');
  const isMonument =
    !isTour &&
    (isMonumentCourse(item.routeId, item.eventName) ||
      (bp?.slotType === 'monument' && uciCategory === 'worldtour'));

  return {
    slotType: isTour ? (isGrandTour ? 'grand-tour' : 'stage-race') : isMonument ? 'monument' : 'classic',
    uciCategory,
    currentRouteId: item.routeId,
    currentTourId: item.tourId,
    isTour,
    isGrandTour,
    isMonument,
  };
}

/**
 * Lists all unused compatible courses or stage races for a Career schedule slot
 * (active track or concurrent sibling), sorted descending by rider course-fit rating.
 */
export function getCareerSlotSwapOptions(params: {
  schedule: ReadonlyArray<CareerScheduleItem>;
  itemEventId: string;
  targetParallelEventId?: string;
  division: TourDivision;
  playerDef?: ProRiderDefinition;
  savedRoutes?: ReadonlyArray<CourseRoute>;
  savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
}): CareerSlotSwapOption[] {
  const {
    schedule,
    itemEventId,
    targetParallelEventId,
    division,
    playerDef,
    savedRoutes = [],
    savedCustomTours = [],
  } = params;
  const item = schedule.find((s) => s.eventId === itemEventId);
  if (!item || item.status !== 'upcoming') return [];

  const target = resolveSlotKindForSwap(item, targetParallelEventId);
  if (!target) return [];

  // Collect all route/tour IDs and normalized names currently assigned anywhere on the season schedule
  const usedRouteIds = new Set<string>();
  const usedRouteNames = new Set<string>();
  const usedTourIds = new Set<string>();
  const usedTourNames = new Set<string>();
  for (const s of schedule) {
    const sIsTour = Boolean(s.tourId) || s.stageCount >= 2;
    if (s.routeId) usedRouteIds.add(s.routeId);
    if (s.tourId) usedTourIds.add(s.tourId);
    const normS = normalizeRaceEventName(s.eventName);
    if (normS) {
      if (sIsTour) usedTourNames.add(normS);
      else usedRouteNames.add(normS);
    }
    for (const p of s.parallelEvents ?? []) {
      const pIsTour =
        p.slotType === 'stage-race' ||
        p.slotType === 'grand-tour' ||
        Boolean(p.tourId) ||
        p.stageCount >= 2;
      if (p.routeId) usedRouteIds.add(p.routeId);
      if (p.tourId) usedTourIds.add(p.tourId);
      const normP = normalizeRaceEventName(p.eventName);
      if (normP) {
        if (pIsTour) usedTourNames.add(normP);
        else usedRouteNames.add(normP);
      }
    }
  }

  const options: CareerSlotSwapOption[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();

  if (target.isTour) {
    const isWomens = division === 'womens';
    const customTours = savedCustomTours.filter(
      (t) => t && t.id && t.stages?.length > 0 && !isStandardCalendarExcludedCategory(t.uciCategory)
    );
    const shippedTours = SHIPPED_STAGE_RACE_PRESETS.map((p) => p.preset).filter(
      (t) => !isStandardCalendarExcludedCategory(t.uciCategory)
    );
    const pool = [...customTours, ...shippedTours];

    for (const tour of pool) {
      const normTourName = normalizeRaceEventName(tour.name);
      if (seenIds.has(tour.id) || (normTourName && seenNames.has(normTourName))) continue;
      if (!isIdOrNameUnused(tour.id, tour.name, usedTourIds, usedTourNames)) continue;
      if (tour.id === target.currentTourId) continue;
      if (isWomens && !tour.isCustom && tour.name.toLowerCase().includes('tour de france') && !tour.name.toLowerCase().includes('femmes')) {
        continue;
      }
      if (!isWomens && !tour.isCustom && tour.name.toLowerCase().includes('femmes')) {
        continue;
      }
      const cat = getTourUciCategory(tour, tour.stages.length >= 8);
      if (cat !== target.uciCategory) continue;
      if (target.isGrandTour && tour.stages.length < 8) continue;
      if (!target.isGrandTour && tour.stages.length >= 8) continue;

      seenIds.add(tour.id);
      if (normTourName) seenNames.add(normTourName);
      options.push({
        id: tour.id,
        name: tour.name,
        kind: 'tour',
        uciCategory: cat,
        stageCount: tour.stages.length,
        terrainLabel: 'Stage Race',
        courseFit: playerDef
          ? computeSeasonCourseFitRating(playerDef, tour, division)
          : 70,
        isCustom: Boolean(tour.isCustom),
        isBestFit: false,
        tour,
      });
    }
  } else {
    const isChamp =
      target.slotType === 'nationals' || target.slotType === 'worlds';
    const customRoutes = savedRoutes.filter((r) => r && r.id);
    const shippedPool = isChamp
      ? SHIPPED_COURSE_ROUTES.filter((r) =>
          resolveUciRaceCategory({ uciCategory: r.uciCategory, id: r.id, name: r.name }) ===
          target.uciCategory
        )
      : buildShippedClassicPool();
    const pool = [...customRoutes, ...shippedPool];

    for (const route of pool) {
      const normRouteName = normalizeRaceEventName(route.name);
      if (seenIds.has(route.id) || (normRouteName && seenNames.has(normRouteName))) continue;
      if (!isIdOrNameUnused(route.id, route.name, usedRouteIds, usedRouteNames)) continue;
      if (route.id === target.currentRouteId) continue;
      const cat = getRouteUciCategory(route, target.isMonument);
      if (cat !== target.uciCategory) continue;
      if (!isChamp) {
        if (isStandardCalendarExcludedCategory(route.uciCategory)) continue;
        const mon = isMonumentCourse(route.id, route.name);
        if (target.isMonument && !mon) continue;
        if (!target.isMonument && mon) continue;
      }

      seenIds.add(route.id);
      if (normRouteName) seenNames.add(normRouteName);
      options.push({
        id: route.id,
        name: route.name,
        kind: 'route',
        uciCategory: cat,
        stageCount: 1,
        distanceKm:
          typeof route.totalDistanceKm === 'number' && Number.isFinite(route.totalDistanceKm)
            ? Math.round(route.totalDistanceKm * 10) / 10
            : undefined,
        terrainLabel: getRouteTerrainLabel(route),
        courseFit: playerDef
          ? computeSeasonCourseFitRating(playerDef, route, division)
          : 70,
        isCustom: Boolean(route.isCustom),
        isBestFit: false,
        route,
      });
    }
  }

  options.sort((a, b) => {
    if (Math.abs(b.courseFit - a.courseFit) > 0.01) return b.courseFit - a.courseFit;
    if (a.isCustom !== b.isCustom) return a.isCustom ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  if (options.length > 0) {
    const topFit = options[0].courseFit;
    options[0].isBestFit = topFit > 0;
  }

  return options;
}

/**
 * Applies an on-demand course/tour swap to an upcoming Career schedule item
 * (active track or concurrent alternate track), clearing reconBuffActive when
 * the active track's course changes and syncing activeSeasonState.calendar for
 * primary tracks.
 */
export function applyCareerSlotSwap(params: {
  schedule: ReadonlyArray<CareerScheduleItem>;
  activeSeasonState: SeasonSaveData | null;
  itemEventId: string;
  targetParallelEventId?: string;
  option: CareerSlotSwapOption;
}): {
  nextSchedule: CareerScheduleItem[];
  nextSeasonState: SeasonSaveData | null;
  swappedName: string;
} {
  const { schedule, activeSeasonState, itemEventId, targetParallelEventId, option } = params;
  let swappedBlockIndex: number | undefined;
  let updatedPrimaryTrack = false;

  const nextSchedule = schedule.map((item) => {
    if (item.eventId !== itemEventId || item.status !== 'upcoming') return item;
    swappedBlockIndex = item.blockIndex;

    if (targetParallelEventId && item.parallelEvents?.length) {
      const nextParallel = item.parallelEvents.map((p) => {
        if (p.eventId !== targetParallelEventId || p.status !== 'upcoming') return p;
        if (p.isPrimaryTrack) updatedPrimaryTrack = true;
        const updated: CareerParallelEventRef = {
          ...p,
          eventName: option.name,
          stageCount: option.stageCount,
          uciCategory: option.uciCategory,
          tier: uciCategoryToTier(option.uciCategory),
        };
        if (option.kind === 'route') {
          updated.routeId = option.id;
          delete updated.tourId;
        } else {
          updated.tourId = option.id;
          delete updated.routeId;
        }
        return updated;
      });
      return { ...item, parallelEvents: nextParallel };
    }

    // Active track swap (keep Nationals display title country-branded while updating routeId)
    const isChampDisplay = item.kind === 'nationals' || item.kind === 'worlds';
    const nextItem: CareerScheduleItem = {
      ...item,
      eventName: isChampDisplay ? item.eventName : option.name,
      stageCount: option.stageCount,
      uciCategory: option.uciCategory,
      tier: uciCategoryToTier(option.uciCategory),
      reconBuffActive: false,
    };
    if (option.kind === 'route') {
      nextItem.routeId = option.id;
      delete nextItem.tourId;
    } else {
      nextItem.tourId = option.id;
      delete nextItem.routeId;
    }

    const hasPrimarySibling = item.parallelEvents?.some((p) => p.isPrimaryTrack);
    if (!hasPrimarySibling && item.kind === 'season') {
      updatedPrimaryTrack = true;
    }
    return nextItem;
  });

  let nextSeasonState = activeSeasonState;
  if (
    updatedPrimaryTrack &&
    activeSeasonState &&
    swappedBlockIndex !== undefined &&
    activeSeasonState.calendar[swappedBlockIndex - 1]
  ) {
    const calIdx = swappedBlockIndex - 1;
    const nextCalendar = activeSeasonState.calendar.map((evt, idx) => {
      if (idx !== calIdx) return evt;
      return {
        ...evt,
        title: option.name,
        uciCategory: option.uciCategory,
        totalDays: option.stageCount,
        ...(option.kind === 'route'
          ? { route: option.route, tour: undefined }
          : { tour: option.tour, route: undefined }),
      };
    });
    nextSeasonState = {
      ...activeSeasonState,
      calendar: nextCalendar,
      updatedAt: Date.now(),
    };
  }

  return {
    nextSchedule,
    nextSeasonState,
    swappedName: option.name,
  };
}

/**
 * Repairs any duplicated races (matched by ID or normalized event name) on upcoming unplayed
 * Career schedule slots while keeping completed, skipped, and active mid-race events untouched.
 */
export function deduplicateCareerSchedule(params: {
  career: CareerSaveState;
  liveRoster?: ReadonlyArray<ProRiderDefinition>;
  savedRoutes?: ReadonlyArray<CourseRoute>;
  savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
}): {
  career: CareerSaveState;
  changed: boolean;
} {
  const { career, liveRoster = [], savedRoutes = [], savedCustomTours = [] } = params;
  const schedule = career.schedule;
  if (!Array.isArray(schedule) || schedule.length === 0) {
    return { career, changed: false };
  }

  const division = toTourDivision(career.division);
  const isWomens = division === 'womens';
  const activeMidRaceEventId = career.activeCareerMidRace?.eventId ?? null;
  const activeStageRaceEventId = career.activeCareerStageRace?.eventId ?? null;

  const isLockedItem = (item: CareerScheduleItem): boolean =>
    item.status !== 'upcoming' ||
    item.kind === 'nationals' ||
    item.kind === 'worlds' ||
    item.eventId === activeMidRaceEventId ||
    item.eventId === activeStageRaceEventId;

  const usedRouteIds = new Set<string>();
  const usedRouteNames = new Set<string>();
  const usedTourIds = new Set<string>();
  const usedTourNames = new Set<string>();

  const claimRef = (
    isTour: boolean,
    id: string | undefined,
    name: string | undefined
  ) => {
    if (isTour) {
      markIdAndNameUsed(id, name, usedTourIds, usedTourNames);
    } else {
      markIdAndNameUsed(id, name, usedRouteIds, usedRouteNames);
    }
  };

  const isRefUnused = (
    isTour: boolean,
    id: string | undefined,
    name: string | undefined
  ): boolean =>
    isTour
      ? isIdOrNameUnused(id, name, usedTourIds, usedTourNames)
      : isIdOrNameUnused(id, name, usedRouteIds, usedRouteNames);

  // 1. Lock all completed, skipped, championship, and currently active events first
  for (const item of schedule) {
    if (isLockedItem(item)) {
      const itemIsTour = Boolean(item.tourId) || item.stageCount >= 2;
      claimRef(itemIsTour, itemIsTour ? item.tourId : item.routeId, item.eventName);
    }
    for (const sib of item.parallelEvents ?? []) {
      if (isLockedItem(item) || sib.status !== 'upcoming') {
        const sibIsTour =
          sib.slotType === 'stage-race' ||
          sib.slotType === 'grand-tour' ||
          Boolean(sib.tourId) ||
          sib.stageCount >= 2;
        claimRef(sibIsTour, sibIsTour ? sib.tourId : sib.routeId, sib.eventName);
      }
    }
  }

  // Build candidate pools (custom-first, division-filtered)
  const customRoutes = savedRoutes.filter(
    (r) => r && r.id && !isStandardCalendarExcludedCategory(r.uciCategory)
  );
  const shippedClassics = buildShippedClassicPool();
  const customTours = savedCustomTours.filter(
    (t) =>
      t &&
      t.id &&
      t.stages?.length > 0 &&
      !isStandardCalendarExcludedCategory(t.uciCategory)
  );
  const matchesDivisionTour = (t: StageRaceDefinition): boolean => {
    if (t.isCustom) return true;
    const nameLower = t.name.toLowerCase();
    const isFemmes = nameLower.includes('femmes');
    const isTdf = nameLower.includes('tour de france');
    if (isWomens && isTdf && !isFemmes) return false;
    if (!isWomens && isFemmes) return false;
    return true;
  };
  const shippedToursRaw = SHIPPED_STAGE_RACE_PRESETS.map((p) => p.preset).filter(
    (t) => !isStandardCalendarExcludedCategory(t.uciCategory) && matchesDivisionTour(t)
  );
  const shippedTourByName = new Map<string, StageRaceDefinition>();
  for (const t of shippedToursRaw) {
    const norm = normalizeRaceEventName(t.name);
    if (norm && !shippedTourByName.has(norm)) {
      shippedTourByName.set(norm, t);
    }
  }
  const shippedTours = Array.from(shippedTourByName.values());

  const playerDef = liveRoster.find((r) => r.id === career.playerRiderId);
  const fitCtxBase: FitSelectionContext | undefined = playerDef
    ? {
        playerDef,
        division,
        seasonYear: career.seasonYear,
      }
    : undefined;

  let changed = false;
  const calendarSyncByBlock = new Map<
    number,
    {
      name: string;
      uciCategory: UciRaceCategory;
      stageCount: number;
      route?: CourseRoute;
      tour?: StageRaceDefinition;
    }
  >();

  // 2. Walk upcoming primary tracks in chronological order; keep first occurrence, auto-swap later repeats
  const pass1Schedule = schedule.map((item, idx) => {
    if (isLockedItem(item)) return item;

    const itemIsTour = Boolean(item.tourId) || item.stageCount >= 2;
    const itemId = itemIsTour ? item.tourId : item.routeId;
    if (isRefUnused(itemIsTour, itemId, item.eventName)) {
      claimRef(itemIsTour, itemId, item.eventName);
      return item;
    }

    const bp =
      item.blockIndex !== undefined
        ? CAREER_PARALLEL_BLOCK_BLUEPRINT.find((b) => b.blockIndex === item.blockIndex)
        : undefined;
    const currentCat = getScheduleItemUciCategory(item);
    const categoriesToTry = getAdjacentUciCategories(currentCat);
    const isGrandTour = item.stageCount >= 8 || bp?.slotType === 'grand-tour';
    const isMonument =
      !itemIsTour &&
      (isMonumentCourse(item.routeId, item.eventName) || bp?.slotType === 'monument');

    if (itemIsTour) {
      let replacement: StageRaceDefinition | null = null;
      for (const cat of categoriesToTry) {
        const picked = pickExactTour(customTours, shippedTours, cat, usedTourIds, {
          preferGrandTour: isGrandTour,
          excludeGrandTours: !isGrandTour,
          fitCtx: fitCtxBase ? { ...fitCtxBase, seedKey: `dedupe-p1-${idx}-${cat}` } : undefined,
          usedTourNames,
        });
        if (picked) {
          replacement = picked.tour;
          break;
        }
      }
      if (!replacement && isGrandTour) {
        for (const cat of categoriesToTry) {
          const picked = pickExactTour(customTours, shippedTours, cat, usedTourIds, {
            excludeGrandTours: false,
            fitCtx: fitCtxBase ? { ...fitCtxBase, seedKey: `dedupe-p1-any-${idx}-${cat}` } : undefined,
            usedTourNames,
          });
          if (picked) {
            replacement = picked.tour;
            break;
          }
        }
      }
      if (!replacement) {
        claimRef(true, item.tourId, item.eventName);
        return item;
      }

      changed = true;
      const nextCat = getTourUciCategory(replacement, replacement.stages.length >= 8);
      const nextItem: CareerScheduleItem = {
        ...item,
        eventName: replacement.name,
        tourId: replacement.id,
        stageCount: replacement.stages.length,
        uciCategory: nextCat,
        tier: uciCategoryToTier(nextCat),
        reconBuffActive: false,
      };
      delete nextItem.routeId;
      if (item.blockIndex !== undefined && !item.parallelEvents?.some((p) => p.isPrimaryTrack)) {
        calendarSyncByBlock.set(item.blockIndex, {
          name: replacement.name,
          uciCategory: nextCat,
          stageCount: replacement.stages.length,
          tour: replacement,
        });
      }
      return nextItem;
    } else {
      let replacement: CourseRoute | null = null;
      const modes: Array<'require' | 'exclude' | 'any'> = isMonument
        ? ['require', 'any']
        : ['exclude', 'any'];
      for (const monumentMode of modes) {
        for (const cat of categoriesToTry) {
          const picked = pickExactRoute(customRoutes, shippedClassics, cat, usedRouteIds, {
            monumentMode,
            fitCtx: fitCtxBase
              ? { ...fitCtxBase, seedKey: `dedupe-r1-${idx}-${cat}-${monumentMode}` }
              : undefined,
            usedRouteNames,
          });
          if (picked) {
            replacement = picked.route;
            break;
          }
        }
        if (replacement) break;
      }
      if (!replacement) {
        claimRef(false, item.routeId, item.eventName);
        return item;
      }

      changed = true;
      const nextCat = getRouteUciCategory(replacement, isMonument);
      const nextItem: CareerScheduleItem = {
        ...item,
        eventName: replacement.name,
        routeId: replacement.id,
        stageCount: 1,
        uciCategory: nextCat,
        tier: uciCategoryToTier(nextCat),
        reconBuffActive: false,
      };
      delete nextItem.tourId;
      if (item.blockIndex !== undefined && !item.parallelEvents?.some((p) => p.isPrimaryTrack)) {
        calendarSyncByBlock.set(item.blockIndex, {
          name: replacement.name,
          uciCategory: nextCat,
          stageCount: 1,
          route: replacement,
        });
      }
      return nextItem;
    }
  });

  // 3. Walk upcoming optional parallelEvents siblings; keep unique, swap exact-tier unused, or omit duplicate optional track
  const nextSchedule = pass1Schedule.map((item, idx) => {
    if (isLockedItem(item) || !item.parallelEvents || item.parallelEvents.length === 0) {
      return item;
    }
    let sibChanged = false;
    const nextParallel: CareerParallelEventRef[] = [];

    for (const sib of item.parallelEvents) {
      if (sib.status !== 'upcoming') {
        nextParallel.push(sib);
        continue;
      }
      const sibIsTour =
        sib.slotType === 'stage-race' ||
        sib.slotType === 'grand-tour' ||
        Boolean(sib.tourId) ||
        sib.stageCount >= 2;
      const sibId = sibIsTour ? sib.tourId : sib.routeId;
      if (isRefUnused(sibIsTour, sibId, sib.eventName)) {
        claimRef(sibIsTour, sibId, sib.eventName);
        nextParallel.push(sib);
        continue;
      }

      sibChanged = true;
      changed = true;
      const sibCat = resolveUciRaceCategory({
        uciCategory: sib.uciCategory,
        tier: sib.tier,
        stageCount: sib.stageCount,
        name: sib.eventName,
      });

      if (sibIsTour) {
        const picked = pickExactTour(customTours, shippedTours, sibCat, usedTourIds, {
          excludeGrandTours: true,
          fitCtx: fitCtxBase ? { ...fitCtxBase, seedKey: `dedupe-par-t-${idx}-${sibCat}` } : undefined,
          usedTourNames,
        });
        if (picked) {
          const cat = getTourUciCategory(picked.tour);
          const updated: CareerParallelEventRef = {
            ...sib,
            eventName: picked.tour.name,
            tourId: picked.tour.id,
            stageCount: picked.tour.stages.length,
            uciCategory: cat,
            tier: uciCategoryToTier(cat),
          };
          delete updated.routeId;
          nextParallel.push(updated);
          if (sib.isPrimaryTrack && item.blockIndex !== undefined) {
            calendarSyncByBlock.set(item.blockIndex, {
              name: picked.tour.name,
              uciCategory: cat,
              stageCount: picked.tour.stages.length,
              tour: picked.tour,
            });
          }
        }
        // If no unused tour in that optional category, omit duplicate sibling cleanly
      } else {
        const picked = pickExactRoute(customRoutes, shippedClassics, sibCat, usedRouteIds, {
          monumentMode: 'exclude',
          fitCtx: fitCtxBase ? { ...fitCtxBase, seedKey: `dedupe-par-r-${idx}-${sibCat}` } : undefined,
          usedRouteNames,
        });
        if (picked) {
          const cat = getRouteUciCategory(picked.route);
          const updated: CareerParallelEventRef = {
            ...sib,
            eventName: picked.route.name,
            routeId: picked.route.id,
            stageCount: 1,
            uciCategory: cat,
            tier: uciCategoryToTier(cat),
          };
          delete updated.tourId;
          nextParallel.push(updated);
          if (sib.isPrimaryTrack && item.blockIndex !== undefined) {
            calendarSyncByBlock.set(item.blockIndex, {
              name: picked.route.name,
              uciCategory: cat,
              stageCount: 1,
              route: picked.route,
            });
          }
        }
        // If no unused route in that optional category, omit duplicate sibling cleanly
      }
    }

    if (!sibChanged) return item;
    const nextItem: CareerScheduleItem = { ...item };
    if (nextParallel.length > 0) {
      nextItem.parallelEvents = nextParallel;
    } else {
      delete nextItem.parallelEvents;
    }
    return nextItem;
  });

  if (!changed) {
    return { career, changed: false };
  }

  let nextSeasonState = career.activeSeasonState;
  if (nextSeasonState && calendarSyncByBlock.size > 0) {
    const currentEventIdx = nextSeasonState.currentEventIndex ?? 0;
    const nextCalendar = nextSeasonState.calendar.map((evt, idx) => {
      if (idx < currentEventIdx) return evt;
      const sync = calendarSyncByBlock.get(evt.blockIndex ?? idx + 1);
      if (!sync) return evt;
      return {
        ...evt,
        title: sync.name,
        uciCategory: sync.uciCategory,
        totalDays: sync.stageCount,
        ...(sync.tour ? { tour: sync.tour, route: undefined } : { route: sync.route, tour: undefined }),
      };
    });
    nextSeasonState = {
      ...nextSeasonState,
      calendar: nextCalendar,
      updatedAt: Date.now(),
    };
  }

  return {
    career: {
      ...career,
      schedule: nextSchedule,
      activeSeasonState: nextSeasonState,
    },
    changed: true,
  };
}




