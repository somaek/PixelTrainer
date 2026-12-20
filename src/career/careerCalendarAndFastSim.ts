/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { toTourDivision } from './careerProgression.ts';
import {
  getStandingRoleTier,
  type CareerSaveState,
  type CareerScheduleItem,
} from './careerState.ts';
import { createSeededRng } from './worldEvolution.ts';
import {
  calculateRiderRating,
  getProRiderSprintPower,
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
  SEASON_RECOVERY_STAGE_OVERNIGHT,
  SEASON_TEAM_COUNT,
  selectSeasonAiTeamSquad,
  type SeasonCourseProfileKind,
} from '../game/season.ts';
import type {
  SeasonCalendarEvent,
  SeasonCompetitionMultiplier,
  SeasonEventSlotType,
  SeasonPointAwardCategory,
  SeasonRiderFatigueState,
  StageRaceTeamRole,
  TourDivision,
} from '../game/types.ts';

export const CAREER_NATIONALS_EVENT_ID = 'career-nationals';
export const CAREER_WORLDS_EVENT_ID = 'career-worlds';
export const SEASON_RECOVERY_SKIP_GRAND_TOUR = 35;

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

function getNumericTier(event: SeasonCalendarEvent): 1 | 2 {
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

export function buildCareerSeasonSchedule(
  careerState: Pick<
    CareerSaveState,
    'playerRiderId' | 'currentTeam' | 'nationality' | 'division' | 'dsTrust'
  >,
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  seasonCalendar: ReadonlyArray<SeasonCalendarEvent>,
  currentSeasonRiderPoints?: Record<string, number>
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

  const ridersPerTeam = getSeasonRidersPerTeam(undefined, tourDiv);
  const aiRoleProfilesByRiderId =
    effectiveTeam.length > 0
      ? computeSeasonAiTeamRoleProfiles(effectiveTeam, { division: tourDiv })
      : {};

  // Target 5-7 of the 9 core Season Mode events based on DS Trust
  const coreCount = seasonCalendar.length;
  const targetNominations = Math.min(
    coreCount,
    careerState.dsTrust < 30 ? 5 : careerState.dsTrust < 65 ? 6 : 7
  );

  interface EventEval {
    event: SeasonCalendarEvent;
    eventId: string;
    tier: 1 | 2;
    stageCount: number;
    courseFit: number;
    selectionScore: number;
    squadRank: number;
    priorityScore: number;
    playerFitRank: number;
    squadSize: number;
    playerRating: number;
  }

  const evals: EventEval[] = seasonCalendar.map((event, idx) => {
    const squadResult = selectSeasonAiTeamSquad({
      teamRiders: effectiveTeam,
      currentEventIndex: idx,
      calendar: seasonCalendar,
      fatiguedRiderIds: undefined,
      aiRoleProfilesByRiderId,
      division: tourDiv,
      ridersPerTeam,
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

    const tier = getNumericTier(event);
    const courseFit =
      playerEval?.courseFitRating ??
      (playerDef ? computeSeasonCourseFitRating(playerDef, event, tourDiv) : 70);
    const playerRating =
      playerEval?.rating ??
      (playerDef ? calculateRiderRating(playerDef, tourDiv).rating : 68);
    const selectionScore = playerEval?.selectionScore ?? courseFit;

    // Higher DS Trust shifts nominations toward Tier 1; lower Trust favors Tier 2 development races
    const tierTrustBonus =
      tier === 1
        ? careerState.dsTrust >= 55
          ? 10
          : careerState.dsTrust >= 30
            ? 2
            : -6
        : careerState.dsTrust < 30
          ? 6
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
      event,
      eventId: getSeasonEventId(event),
      tier,
      stageCount: getEventStageCount(event),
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
    return a.event.eventIndex - b.event.eventIndex;
  });

  const nominatedIds = new Set(
    orderedByPriority.slice(0, targetNominations).map((e) => e.eventId)
  );
  // Top 4 nominated events plus any nominated Tier 1 event are mandatory
  const topMandatoryIds = new Set(
    orderedByPriority.slice(0, Math.min(4, targetNominations)).map((e) => e.eventId)
  );

  const schedule: CareerScheduleItem[] = [];
  const grandTourIdx = evals.findIndex((e) => e.event.slotType === 'grand-tour');

  const worldsEligible = evaluateWorldsInviteEligibility(
    careerState,
    liveRoster,
    currentSeasonRiderPoints
  );

  const nationalsItem: CareerScheduleItem = {
    eventId: CAREER_NATIONALS_EVENT_ID,
    eventName: `${careerState.nationality.toUpperCase()} National Championships`,
    kind: 'nationals',
    tier: 2,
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
      eventName: ev.event.title,
      kind: 'season',
      tier: ev.tier,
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

export function evaluateScheduleAction(
  state: Pick<
    CareerSaveState,
    'schedule' | 'playerFatigue' | 'dsTrust' | 'currentTeam' | 'playerRiderId' | 'division'
  >,
  eventId: string,
  action: 'skip' | 'lobby-enter',
  liveRoster?: ReadonlyArray<ProRiderDefinition>,
  seasonCalendar?: ReadonlyArray<SeasonCalendarEvent>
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

  const tourDiv = toTourDivision(state.division);
  const teamRiders = liveRoster
    ? liveRoster.filter((r) => r.team === state.currentTeam)
    : [];

  if (item.tier === 2) {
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
            ? 'DS granted your request to join this Tier 2 startlist.'
            : 'Added to the Tier 2 startlist as a top-4 rated rider on the team.',
        assignedRole,
      };
    }

    return {
      allowed: true,
      approved: false,
      reason: 'Requires DS Trust >= 45 or a top-4 team rating to lobby into a Tier 2 race.',
    };
  }

  // Tier 1 (Monument / Grand Tour)
  let isTop3CourseFit = false;
  if (teamRiders.length > 0) {
    const matchingEvent = seasonCalendar?.find(
      (ev) => getSeasonEventId(ev) === item.eventId || ev.title === item.eventName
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
          ? 'DS approved your late selection to this Tier 1 startlist.'
          : 'Approved on course-fit strength (top-3 on team with DS Trust >= 40).',
      assignedRole,
    };
  }

  return {
    allowed: true,
    approved: false,
    reason:
      'Tier 1 lobby requires DS Trust >= 60 (or DS Trust >= 40 with top-3 team course-fit).',
  };
}

function isSeasonCalendarEvent(spec: FastSimEventSpec): spec is SeasonCalendarEvent {
  return 'slotLabel' in spec && 'eventIndex' in spec;
}

function selectFastSimStarters(
  liveRoster: ReadonlyArray<ProRiderDefinition>,
  division: TourDivision,
  maxTeams: number,
  ridersPerTeam: number
): ProRiderDefinition[] {
  const byTeam = new Map<string, ProRiderDefinition[]>();
  for (const r of liveRoster) {
    const list = byTeam.get(r.team);
    if (list) list.push(r);
    else byTeam.set(r.team, [r]);
  }

  const rankedTeams = Array.from(byTeam.entries())
    .map(([team, riders]) => {
      const sorted = [...riders].sort((a, b) => {
        const ra =
          typeof a.rating === 'number' && Number.isFinite(a.rating) && a.rating > 0
            ? a.rating
            : calculateRiderRating(a, division).rating;
        const rb =
          typeof b.rating === 'number' && Number.isFinite(b.rating) && b.rating > 0
            ? b.rating
            : calculateRiderRating(b, division).rating;
        return rb - ra;
      });
      const topSlice = sorted.slice(0, Math.max(1, ridersPerTeam));
      const avg =
        topSlice.reduce((s, x) => s + (x.rating ?? 70), 0) / topSlice.length;
      return { team, sorted, avg };
    })
    .sort((a, b) => {
      if (b.avg !== a.avg) return b.avg - a.avg;
      return a.team.localeCompare(b.team);
    })
    .slice(0, Math.max(1, maxTeams));

  const starters: ProRiderDefinition[] = [];
  for (const t of rankedTeams) {
    starters.push(...t.sorted.slice(0, Math.max(1, ridersPerTeam)));
  }
  return starters;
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

  const starters = selectFastSimStarters(liveRoster, division, maxTeams, ridersPerTeam);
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
  };
}
