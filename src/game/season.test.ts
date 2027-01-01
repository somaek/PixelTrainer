/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applySeasonFatigueToLockedRoster,
  applySeasonFatigueToRiders,
  buildDefaultSeasonCalendar,
  buildDefaultSeasonEventSquadSelection,
  computeEffectivePhysiologyForFatigue,
  computeScaledSeasonPoints,
  computeSeasonAiTeamRoleProfiles,
  computeSeasonCompetitionMultiplier,
  computeSeasonCourseFitRating,
  computeSeasonRiderSelectionScore,
  computeStageLoad,
  createNewSeasonSaveData,
  evaluateNextDayFatigueMap,
  evaluateSeasonLookaheadFatigueGate,
  getAvailableSeasonClassicRoutes,
  getAvailableSeasonStageRaces,
  getSeasonEventTier,
  getSortedSeasonRiderStandings,
  getSortedSeasonTeamStandings,
  resolveGrandTourFinaleForDivision,
  resolveSeasonMidRaceResume,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_POINTS_TOP_10,
  SEASON_POINTS_TOP_30,
  SEASON_POINTS_TOP_40,
  SEASON_RECOVERY_OVERNIGHT_STAGE,
  SEASON_RECOVERY_REST_DAY,
  SEASON_RECOVERY_SKIP_5_STAGE,
  SEASON_RECOVERY_SKIP_CLASSIC,
  SEASON_RECOVERY_SKIP_GRAND_TOUR,
  SEASON_TEAM_COUNT,
  selectSeasonAiTeamSquad,
  settleSeasonClassicResult,
  settleSeasonStageRaceStageResult,
} from './season.ts';
import {
  buildMidStageSnapshot,
  createTourLockedRosterFromTeamSelection,
  restoreMidStageRiders,
} from './stageRace.ts';
import {
  buildLockedRosterFromRiders,
  MAX_SAVED_RIDES,
  restoreSavedRideRiders,
  saveSingleRideEvent,
  type SavedSingleRideData,
} from './savedEvents.ts';
import { resolvePendingLaunchSummary } from './preRideFlow.ts';
import {
  calculateRiderRating,
  createCustomTeamPeloton,
  getRosterForDivision,
} from './roster.ts';
import { SHIPPED_COURSE_ROUTES, SHIPPED_STAGE_RACE_PRESETS } from './shippedCourses.ts';
import { normalizeRaceEventName } from './uciCategories.ts';
import type { ProRiderDefinition } from './rosterData.ts';
import type {
  CourseRoute,
  RaceFinisher,
  RiderState,
  SeasonRiderFatigueState,
  StageRaceDefinition,
  StageRaceSaveData,
} from './types.ts';

test('defines a 9-event calendar in the exact order with correct opponent modes and Tour de France finale', () => {
  assert.deepEqual(
    SEASON_CALENDAR_SEQUENCE.map((s) => s.slotType),
    [
      'stage-race',
      'classic',
      'classic',
      'monument',
      'stage-race',
      'classic',
      'classic',
      'monument',
      'grand-tour',
    ]
  );

  assert.deepEqual(
    SEASON_CALENDAR_SEQUENCE.map((s) => s.opponentMode),
    [
      'rival-match',
      'rival-match',
      'rival-match',
      'grand-tour-top5',
      'rival-match',
      'rival-match',
      'rival-match',
      'grand-tour-top5',
      'grand-tour-top5',
    ]
  );

  const mensCalendar = buildDefaultSeasonCalendar('mens', [], []);
  assert.equal(mensCalendar.length, 9);
  assert.equal(mensCalendar[8].tour?.name, 'Tour de France');

  const womensCalendar = buildDefaultSeasonCalendar('womens', [], []);
  assert.equal(womensCalendar.length, 9);
  assert.ok(womensCalendar[8].tour?.name.includes('Tour de France Femmes'));
});

test('computes competition multipliers from Top-10 riders average rating (>85 -> 4x, >80 -> 2x, >75 -> 1.5x, <=75 -> 1x)', () => {
  const makeEntrants = (rating: number) =>
    Array.from({ length: 15 }, () => ({
      rating,
      criticalPower: 380,
      weightKg: 68,
    }));

  assert.deepEqual(computeSeasonCompetitionMultiplier(makeEntrants(88)), {
    top10AvgRating: 88,
    multiplier: 4,
  });
  assert.deepEqual(computeSeasonCompetitionMultiplier(makeEntrants(85.1)), {
    top10AvgRating: 85.1,
    multiplier: 4,
  });
  assert.equal(computeSeasonCompetitionMultiplier(makeEntrants(85.0)).multiplier, 2);
  assert.equal(computeSeasonCompetitionMultiplier(makeEntrants(82)).multiplier, 2);
  assert.equal(computeSeasonCompetitionMultiplier(makeEntrants(78)).multiplier, 1.5);
  assert.equal(computeSeasonCompetitionMultiplier(makeEntrants(75)).multiplier, 1);
  assert.equal(computeSeasonCompetitionMultiplier(makeEntrants(70)).multiplier, 1);
});

test('uses non-linear point drop-off curves with plateaus near the bottom (Top 40 places 35-40 = 5 pts, Top 30, Top 10)', () => {
  assert.equal(SEASON_POINTS_TOP_40.length, 40);
  assert.equal(SEASON_POINTS_TOP_40[0], 100);
  assert.ok(SEASON_POINTS_TOP_40[1] < 75);
  assert.deepEqual(SEASON_POINTS_TOP_40.slice(34, 40), [5, 5, 5, 5, 5, 5]);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_40[0], 4), 400);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_40[39], 4), 20);

  assert.equal(SEASON_POINTS_TOP_30.length, 30);
  assert.equal(SEASON_POINTS_TOP_30[0], 100);
  assert.deepEqual(SEASON_POINTS_TOP_30.slice(25, 30), [4, 4, 4, 4, 4]);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_30[0], 2), 200);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_30[29], 1.5), 6);

  assert.equal(SEASON_POINTS_TOP_10.length, 10);
  assert.equal(SEASON_POINTS_TOP_10[0], 25);
  assert.equal(SEASON_POINTS_TOP_10[9], 1);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_10[0], 4), 100);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_10[0], 2), 50);
  assert.equal(computeScaledSeasonPoints(SEASON_POINTS_TOP_10[0], 1.5), 38);
});

test('computes physiology-based stageLoad, effective CP/W\'/Sprint penalties, overnight glycogen carry-over, and 26-day calendar recovery rules', () => {
  // 1) stageLoad = ((1 - endGlycogenPct) * 12) + ((totalWPrimeBurned / baseWPrimeMax) * 4)
  // Example: endGlycogenPct = 0.25 (75% burned -> 9.0) + totalWPrimeBurned = 50000 / 25000 (2x W' burned -> 8.0) = 17.0
  assert.equal(computeStageLoad(0.25, 50000, 25000), 17);
  // Zero glycogen remaining (12) + 0 W' burned (0) = 12
  assert.equal(computeStageLoad(0, 0, 25000), 12);

  // 2) Pre-race physiological penalties at fatigue = 50 (f = 0.5) and fatigue = 100 (f = 1.0)
  const eff50 = computeEffectivePhysiologyForFatigue({
    baseCP: 400,
    baseWPrimeMax: 25000,
    baseSprintPower: 1200,
    fatigue: 50,
    startingGlycogenPct: 0.9,
  });
  assert.equal(eff50.effectiveCP, 400 * (1 - 0.08 * 0.5)); // 384W (-4%)
  assert.equal(eff50.effectiveWPrimeMax, 25000 * (1 - 0.3 * 0.5)); // 21250J (-15%)
  assert.equal(eff50.effectiveSprintPower, 1200 * (1 - 0.2 * 0.5)); // 1080W (-10%)
  assert.equal(eff50.startingGlycogenPercent, 90);

  const eff100 = computeEffectivePhysiologyForFatigue({
    baseCP: 400,
    baseWPrimeMax: 25000,
    baseSprintPower: 1200,
    fatigue: 100,
    startingGlycogenPct: 0.8,
  });
  assert.equal(eff100.effectiveCP, 368); // -8%
  assert.equal(eff100.effectiveWPrimeMax, 17500); // -30%
  assert.equal(eff100.effectiveSprintPower, 960); // -20%
  assert.equal(eff100.startingGlycogenPercent, 80);

  // 3) Stage-to-Stage Overnight transition: add stageLoad first, then subtract -5 overnight recovery, and carry over <25% glycogen
  const prevFatigueMap: Record<string, SeasonRiderFatigueState> = {
    'rider-raced': {
      riderId: 'rider-raced',
      fatigue: 20,
      startingGlycogenPct: 1.0,
      fatigued: true,
      lastGlycogenPercent: 80,
      updatedAtEventIndex: 0,
    },
    'rider-skipped': {
      riderId: 'rider-skipped',
      fatigue: 30,
      startingGlycogenPct: 0.85,
      fatigued: true,
      lastGlycogenPercent: 10,
      updatedAtEventIndex: 0,
    },
  };

  // Non-final stage of a stage race (overnight -5 for active racers; non-participants only recover once when the event finishes)
  const stageOvernight = evaluateNextDayFatigueMap({
    prevFatigueMap,
    participantTelemetryByRiderId: {
      'rider-raced': {
        endGlycogenPct: 0.125, // < 0.25 -> 0.90 next morning; glycogen load = 0.875 * 12 = 10.5
        totalWPrimeBurned: 25000, // 1.0 * 4 = 4.0 -> stageLoad = 14.5
        baseWPrimeMax: 25000,
      },
    },
    eventIndex: 0,
    eventType: 'stage-race',
    stageNumber: 1,
    totalStages: 5,
    isFinalStage: false,
    clearNonParticipants: false,
  });

  assert.equal(SEASON_RECOVERY_OVERNIGHT_STAGE, 5);
  // 20 + 14.5 = 34.5, minus 5 overnight = 29.5
  assert.equal(stageOvernight.nextFatigueMap['rider-raced']?.fatigue, 29.5);
  assert.equal(stageOvernight.nextFatigueMap['rider-raced']?.startingGlycogenPct, 0.9);
  assert.equal(stageOvernight.nextFatigueMap['rider-skipped']?.fatigue, 30);

  // 4) Rest Day after Stage 5 of the 10-stage race: add stageLoad first, then -15 for all riders & reset startingGlycogenPct = 1.0
  const restDay = evaluateNextDayFatigueMap({
    prevFatigueMap: stageOvernight.nextFatigueMap,
    participantTelemetryByRiderId: {
      'rider-raced': {
        endGlycogenPct: 0.1, // stageLoad = (0.9 * 12) + (25000/25000 * 4) = 14.8
        totalWPrimeBurned: 25000,
        baseWPrimeMax: 25000,
      },
    },
    eventIndex: 8,
    eventType: 'grand-tour',
    stageNumber: 5,
    totalStages: 10,
    isFinalStage: false,
    clearNonParticipants: false,
  });
  assert.equal(SEASON_RECOVERY_REST_DAY, 15);
  // 29.5 + 14.8 = 44.3, minus 15 rest day = 29.3; startingGlycogenPct reset to 1.0!
  assert.equal(restDay.nextFatigueMap['rider-raced']?.fatigue, 29.3);
  assert.equal(restDay.nextFatigueMap['rider-raced']?.startingGlycogenPct, 1.0);
  // Non-participating rider also gets -15 on Rest Day (30 - 15 = 15) and startingGlycogenPct = 1.0
  assert.equal(restDay.nextFatigueMap['rider-skipped']?.fatigue, 15);
  assert.equal(restDay.nextFatigueMap['rider-skipped']?.startingGlycogenPct, 1.0);

  // 5) Skipping a Classic (-50 fatigue, reset startingGlycogenPct = 1.0) & finishing a Classic resets startingGlycogenPct = 1.0
  const classicEnd = evaluateNextDayFatigueMap({
    prevFatigueMap: {
      'rider-raced': {
        riderId: 'rider-raced',
        fatigue: 10,
        startingGlycogenPct: 1.0,
        fatigued: true,
        lastGlycogenPercent: 50,
        updatedAtEventIndex: 1,
      },
      'rider-skipped': {
        riderId: 'rider-skipped',
        fatigue: 65,
        startingGlycogenPct: 0.85,
        fatigued: true,
        lastGlycogenPercent: 10,
        updatedAtEventIndex: 1,
      },
      'rider-skipped-low': {
        riderId: 'rider-skipped-low',
        fatigue: 35,
        startingGlycogenPct: 0.85,
        fatigued: true,
        lastGlycogenPercent: 10,
        updatedAtEventIndex: 1,
      },
    },
    participantTelemetryByRiderId: {
      'rider-raced': {
        endGlycogenPct: 0.05, // Even finishing < 25% in a Classic resets startingGlycogenPct = 1.0 before next event
        totalWPrimeBurned: 25000,
        baseWPrimeMax: 25000,
      },
    },
    eventIndex: 1,
    eventType: 'classic',
    clearNonParticipants: true,
  });
  assert.equal(SEASON_RECOVERY_SKIP_CLASSIC, 50);
  assert.equal(classicEnd.nextFatigueMap['rider-raced']?.startingGlycogenPct, 1.0);
  assert.equal(classicEnd.nextFatigueMap['rider-skipped']?.fatigue, 15); // 65 - 50
  assert.equal(classicEnd.nextFatigueMap['rider-skipped']?.startingGlycogenPct, 1.0);
  assert.equal(classicEnd.nextFatigueMap['rider-skipped-low']?.fatigue, 0); // max(0, 35 - 50)

  // 6) Skipping a 5-stage race (-80 fatigue) and skipping the 10-stage race (-100 fatigue / reset to 0)
  assert.equal(SEASON_RECOVERY_SKIP_5_STAGE, 80);
  assert.equal(SEASON_RECOVERY_SKIP_GRAND_TOUR, 100);
  const skip5Stage = evaluateNextDayFatigueMap({
    prevFatigueMap: {
      'rider-skipped': {
        riderId: 'rider-skipped',
        fatigue: 95,
        startingGlycogenPct: 0.85,
        fatigued: true,
        lastGlycogenPercent: 10,
        updatedAtEventIndex: 0,
      },
      'rider-skipped-low': {
        riderId: 'rider-skipped-low',
        fatigue: 70,
        startingGlycogenPct: 0.85,
        fatigued: true,
        lastGlycogenPercent: 10,
        updatedAtEventIndex: 0,
      },
    },
    participantTelemetryByRiderId: {},
    eventIndex: 0,
    eventType: 'stage-race',
    stageNumber: 5,
    totalStages: 5,
    isFinalStage: true,
    clearNonParticipants: true,
  });
  assert.equal(skip5Stage.nextFatigueMap['rider-skipped']?.fatigue, 15); // 95 - 80
  assert.equal(skip5Stage.nextFatigueMap['rider-skipped-low']?.fatigue, 0); // max(0, 70 - 80)

  const skip10Stage = evaluateNextDayFatigueMap({
    prevFatigueMap: {
      'rider-skipped': {
        riderId: 'rider-skipped',
        fatigue: 88,
        startingGlycogenPct: 0.82,
        fatigued: true,
        lastGlycogenPercent: 5,
        updatedAtEventIndex: 8,
      },
    },
    participantTelemetryByRiderId: {},
    eventIndex: 8,
    eventType: 'grand-tour',
    stageNumber: 10,
    totalStages: 10,
    isFinalStage: true,
    clearNonParticipants: true,
  });
  assert.equal(skip10Stage.nextFatigueMap['rider-skipped']?.fatigue, 0);
  assert.equal(skip10Stage.nextFatigueMap['rider-skipped']?.startingGlycogenPct, 1.0);

  // 7) Verify applySeasonFatigueToRiders does not double-compound across multiple calls
  const mockRider = {
    id: 'rider-b',
    criticalPower: 400,
    baseCriticalPower: 400,
    wPrimeMax: 25000,
    wPrimeBal: 25000,
    baseWPrimeMax: 25000,
    maxSprintPower: 1200,
    baseMaxSprintPower: 1200,
    glycogenPercent: 100,
  } as RiderState;

  const map50: Record<string, SeasonRiderFatigueState> = {
    'rider-b': {
      riderId: 'rider-b',
      fatigue: 50,
      startingGlycogenPct: 0.9,
      fatigued: true,
      lastGlycogenPercent: 12.5,
      updatedAtEventIndex: 0,
    },
  };

  applySeasonFatigueToRiders([mockRider], map50);
  assert.equal(mockRider.criticalPower, 384);
  assert.equal(mockRider.wPrimeMax, 21250);
  assert.equal(mockRider.maxSprintPower, 1080);
  assert.equal(mockRider.glycogenPercent, 90);
  assert.equal(mockRider.isSeasonFatigued, true);

  // Calling again with same fatigue map should keep exact same effective stats without double-compounding
  applySeasonFatigueToRiders([mockRider], map50);
  assert.equal(mockRider.criticalPower, 384);
  assert.equal(mockRider.wPrimeMax, 21250);
  assert.equal(mockRider.maxSprintPower, 1080);

  // Clearing fatigue restores full base stats and 100% starting glycogen
  applySeasonFatigueToRiders([mockRider], {});
  assert.equal(mockRider.criticalPower, 400);
  assert.equal(mockRider.wPrimeMax, 25000);
  assert.equal(mockRider.maxSprintPower, 1200);
  assert.equal(mockRider.glycogenPercent, 100);
  assert.equal(mockRider.isSeasonFatigued, false);
});

test('settles a Classic (finish-line points only) and a Stage Race (Stage Top 10 + Final GC, KOM, Sprint) across 18 teams', () => {
  const calendar = buildDefaultSeasonCalendar('mens', [], []);
  const season = createNewSeasonSaveData({
    slotIndex: 0,
    division: 'mens',
    userTeamName: 'UAE Team Emirates - XRG',
    difficulty: 'normal',
    calendar,
  });

  const defaultSquad = buildDefaultSeasonEventSquadSelection(season, 1);
  assert.equal(defaultSquad.teamCount, SEASON_TEAM_COUNT);
  assert.equal(defaultSquad.riderIds.length, 4);

  // Event 1 is Classic 1
  const classicSeason = {
    ...season,
    currentEventIndex: 1,
    fatiguedRiderIds: {
      ...season.fatiguedRiderIds,
      'some-resting-rider': {
        riderId: 'some-resting-rider',
        fatigue: 18,
        startingGlycogenPct: 0.9,
        fatigued: true,
        lastGlycogenPercent: 12.5,
        updatedAtEventIndex: 0,
      },
    },
  };

  const peloton = createCustomTeamPeloton(defaultSquad, 'mens');
  assert.equal(peloton.length, 72); // 18 teams * 4 riders default

  peloton[0].glycogenPercent = 28;
  peloton[0].totalWPrimeBurned = 30000;
  peloton[1].glycogenPercent = 65;
  peloton[1].totalWPrimeBurned = 15000;

  const finishers: RaceFinisher[] = peloton.map((r, idx) => ({
    rank: idx + 1,
    riderId: r.id,
    name: r.name,
    lastName: r.name,
    team: r.team || 'WorldTour',
    nationality: r.nationality || 'SLO',
    jerseyColor: r.jerseyColor,
    isPlayer: r.isPlayer,
    isUserTeam: r.isUserTeam,
    finishTimeSec: 10000 + idx * 2,
    deltaSeconds: idx * 2,
    deltaText: idx === 0 ? 'Winner' : `+${idx * 2}s`,
  }));

  const classicSettled = settleSeasonClassicResult({
    seasonSave: classicSeason,
    finishers,
    finalRiders: peloton,
  });

  // Classics award Top-30 finish points only (no KOM or Sprint jersey awards)
  assert.equal(classicSettled.resultLog.awards.length, 30);
  assert.ok(classicSettled.resultLog.awards.every((a) => a.category === 'classic'));
  assert.ok((classicSettled.updatedSeason.fatiguedRiderIds[peloton[0].id]?.fatigue ?? 0) > 0);
  assert.equal(classicSettled.updatedSeason.fatiguedRiderIds[peloton[0].id]?.startingGlycogenPct, 1.0);
  // Skipping a Classic subtracts 20 fatigue -> 18 - 20 clamped to 0
  assert.equal(classicSettled.updatedSeason.fatiguedRiderIds['some-resting-rider']?.fatigue, 0);
  assert.equal(classicSettled.updatedSeason.fatiguedRiderIds['some-resting-rider']?.fatigued, false);

  const sortedTeams = getSortedSeasonTeamStandings(classicSettled.updatedSeason);
  const sortedRiders = getSortedSeasonRiderStandings(classicSettled.updatedSeason);
  assert.equal(sortedRiders[0].riderId, peloton[0].id);
  assert.equal(sortedRiders[0].classicWins, 1);
  assert.ok(sortedTeams[0].points >= sortedRiders[0].points);

  // Stage Race final stage settlement (Stage Top 10 + Final GC Top 30 + Final Sprint Top 10 + Final KOM Top 10)
  const tourSquad = buildDefaultSeasonEventSquadSelection(season, 0);
  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(tourSquad, 'mens');
  applySeasonFatigueToLockedRoster(lockedRoster, {
    [lockedRoster[0].id]: {
      riderId: lockedRoster[0].id,
      fatigue: 40,
      startingGlycogenPct: 0.9,
      fatigued: true,
      lastGlycogenPercent: 12.5,
      updatedAtEventIndex: 0,
    },
  });
  assert.equal(lockedRoster[0].isSeasonFatigued, true);
  assert.equal(lockedRoster[0].seasonFatigue, 40);
  assert.equal(lockedRoster[0].startingGlycogenPct, 0.9);

  lockedRoster.slice(0, 12).forEach((r, idx) => {
    initialStats[r.id].komPoints = (12 - idx) * 5;
    initialStats[r.id].sprintPoints = (12 - idx) * 10;
    initialStats[r.id].stageTimeSumSec = 10000 + idx * 15;
    initialStats[r.id].netGcTimeSec = 10000 + idx * 15;
  });

  const stageSettled = settleSeasonStageRaceStageResult({
    seasonSave: season,
    tourSave: {
      version: 1,
      slotIndex: 0,
      division: 'mens',
      difficulty: 'normal',
      tour: season.calendar[0].tour!,
      currentStageIndex: season.calendar[0].tour!.stages.length,
      phase: 'completed',
      playerRiderId: lockedRoster[0].id,
      lockedRoster,
      riderStats: initialStats,
      completedStages: [],
      updatedAt: Date.now(),
    },
    stageResult: {
      stageNumber: 1,
      stageName: 'Stage 1',
      stageDistanceKm: 40,
      winnerId: lockedRoster[0].id,
      winnerName: lockedRoster[0].name,
      winnerTeam: lockedRoster[0].team || 'WorldTour',
      playerRank: 1,
      playerTimeSec: 3600,
      playerDeltaText: 'Winner',
      finishers: lockedRoster.map((r, idx) => ({
        rank: idx + 1,
        riderId: r.id,
        name: r.name,
        lastName: r.name,
        team: r.team || 'WorldTour',
        nationality: r.nationality || 'FRA',
        jerseyColor: r.jerseyColor,
        isPlayer: r.isPlayer,
        isUserTeam: r.isUserTeam,
        finishTimeSec: 3600 + idx,
        deltaSeconds: idx,
        deltaText: `+${idx}s`,
      })),
      bannerCrossings: [],
      finishPointsType: 'sprint',
    },
    finalRiders: peloton,
    isFinalStage: true,
  });

  const categories = new Set(stageSettled.resultLog.awards.map((a) => a.category));
  assert.ok(categories.has('stage'));
  assert.ok(categories.has('gc'));
  assert.ok(categories.has('sprint'));
  assert.ok(categories.has('kom'));
  assert.equal(stageSettled.updatedSeason.currentEventIndex, 1);
});

test('categorizes calendar Race Tiers (Tier 1 vs Tier 2) and assigns AI Rider Role Tags (TDF Leader, Classics Leader, dual tags, and Support)', () => {
  // 1) Verify Tier 1 (Monuments & 10-stage TDF) vs Tier 2 (Classics & 5-stage races)
  assert.deepEqual(
    SEASON_CALENDAR_SEQUENCE.map((s) => getSeasonEventTier(s)),
    [
      'tier-2', // Event 0: Stage Race 1 (5-stage)
      'tier-2', // Event 1: Classic 1
      'tier-2', // Event 2: Classic 2
      'tier-1', // Event 3: Monument 1
      'tier-2', // Event 4: Stage Race 2 (5-stage)
      'tier-2', // Event 5: Classic 3
      'tier-2', // Event 6: Classic 4
      'tier-1', // Event 7: Monument 2
      'tier-1', // Event 8: Grand Tour Finale (10-stage TDF)
    ]
  );

  // 2) Verify AI role tagging on the Men's roster
  const roleProfiles = computeSeasonAiTeamRoleProfiles('mens');

  // Tadej Pogačar (GC/Climber/Puncheur/Classics, 434W, 65kg) is a dual-tag superstar (TDF Leader + Classics Leader)
  const pogacar = roleProfiles['pro-tadej-poga-ar'];
  assert.ok(pogacar, 'Expected role profile for Pogačar');
  assert.equal(pogacar.isTdfLeader, true);
  assert.equal(pogacar.isClassicsLeader, true);
  assert.ok(pogacar.tags.includes('tdf-leader'));
  assert.ok(pogacar.tags.includes('classics-leader'));

  // Jonas Vingegaard (GC/Climber/Time Trialist) is a TDF Leader on Visma
  const vingegaard = roleProfiles['pro-jonas-vingegaard'];
  assert.ok(vingegaard);
  assert.equal(vingegaard.isTdfLeader, true);

  // Mathieu van der Poel (Classics/Cross/MTB/Puncheur) is a Classics Leader, NOT a TDF GC Leader
  const mvdp = roleProfiles['pro-mathieu-van-der-poel'];
  assert.ok(mvdp);
  assert.equal(mvdp.isClassicsLeader, true);
  assert.equal(mvdp.isTdfLeader, false);

  // Jasper Philipsen (Sprinter/Classics) is a Classics Leader, NOT a TDF GC Leader
  const philipsen = roleProfiles['pro-jasper-philipsen'];
  assert.ok(philipsen);
  assert.equal(philipsen.isClassicsLeader, true);
  assert.equal(philipsen.isTdfLeader, false);

  // 3) Verify smaller ProTeams without competitive GC-caliber riders do NOT assign TDF Leader tags
  const smallProTeamRoster: ProRiderDefinition[] = [
    {
      id: 'small-climber-1',
      name: 'Small Team Climber',
      team: 'Small ProTeam',
      nationality: 'ESP',
      dob: '2000-01-01',
      age: 26,
      phenotype: 'Climber',
      criticalPower: 345,
      weightKg: 64,
    },
    {
      id: 'small-puncheur-1',
      name: 'Small Team Puncheur',
      team: 'Small ProTeam',
      nationality: 'ESP',
      dob: '2000-01-01',
      age: 26,
      phenotype: 'Puncheur/Classics',
      criticalPower: 350,
      weightKg: 68,
    },
    {
      id: 'small-dom-1',
      name: 'Small Team Domestique',
      team: 'Small ProTeam',
      nationality: 'ESP',
      dob: '2000-01-01',
      age: 26,
      phenotype: 'Domestique',
      criticalPower: 330,
      weightKg: 70,
    },
  ];
  const smallProfiles = computeSeasonAiTeamRoleProfiles(smallProTeamRoster, {
    division: 'mens',
  });
  assert.equal(
    smallProfiles['small-climber-1'].isTdfLeader,
    false,
    'Smaller ProTeam climber below GC-caliber rating threshold should not be benched as a TDF Leader'
  );
  assert.equal(smallProfiles['small-puncheur-1'].isClassicsLeader, true);
  assert.equal(smallProfiles['small-dom-1'].primaryRole, 'support');
});

test('enforces Lookahead Fatigue Gate on Tier 2 races (+15 Classic / +40 5-stage expectedLoad, -50 / -80 guaranteedRecovery, >20 gate) and <5 riders fallback', () => {
  const calendar = buildDefaultSeasonCalendar('mens', [], []);
  const classicsLeaderRole = { isTdfLeader: false, isClassicsLeader: true };
  const tdfLeaderRole = { isTdfLeader: true, isClassicsLeader: false };

  // Case A: At Event 1 (Classic 1, Tier 2), looking 2 events ahead to Event 3 (Monument 1, Tier 1)
  // Event 2 (Classic 2) is in between -> guaranteedRecovery = 50, expectedLoad = 15
  // projectedArrivalFatigue = max(0, currentFatigue + 15 - 50) = max(0, currentFatigue - 35)
  const gateEvent1Fresh = evaluateSeasonLookaheadFatigueGate({
    roleProfile: classicsLeaderRole,
    currentFatigue: 54,
    currentEventIndex: 1,
    calendar,
  });
  assert.equal(gateEvent1Fresh.expectedLoad, 15);
  assert.equal(gateEvent1Fresh.guaranteedRecovery, 50);
  assert.equal(gateEvent1Fresh.projectedArrivalFatigue, 19); // 54 + 15 - 50 = 19 <= 20
  assert.equal(gateEvent1Fresh.isRested, false);

  const gateEvent1Tired = evaluateSeasonLookaheadFatigueGate({
    roleProfile: classicsLeaderRole,
    currentFatigue: 56,
    currentEventIndex: 1,
    calendar,
  });
  assert.equal(gateEvent1Tired.projectedArrivalFatigue, 21); // 56 + 15 - 50 = 21 > 20
  assert.equal(gateEvent1Tired.isRested, true);

  // Case B: At Event 2 (Classic 2, Tier 2), looking 1 event ahead to Event 3 (Monument 1, Tier 1)
  // No intermediate event -> guaranteedRecovery = 0, expectedLoad = 15
  const gateEvent2 = evaluateSeasonLookaheadFatigueGate({
    roleProfile: classicsLeaderRole,
    currentFatigue: 10,
    currentEventIndex: 2,
    calendar,
  });
  assert.equal(gateEvent2.guaranteedRecovery, 0);
  assert.equal(gateEvent2.projectedArrivalFatigue, 25); // 10 + 15 = 25 > 20
  assert.equal(gateEvent2.isRested, true);

  // Case C: At Event 3 (Monument 1, Tier 1) -> No rest gate on Tier 1 races!
  const gateTier1 = evaluateSeasonLookaheadFatigueGate({
    roleProfile: classicsLeaderRole,
    currentFatigue: 65,
    currentEventIndex: 3,
    calendar,
  });
  assert.equal(gateTier1.isRested, false);

  // Case D: 5-Stage Race expectedLoad (+40) and intermediate 5-stage race guaranteedRecovery (-80)
  // Custom calendar where Event 0 is a 5-stage race (Tier 2), Event 1 is a 5-stage race (Tier 2), Event 2 is Grand Tour (Tier 1)
  const customCal = [
    { ...calendar[0], eventIndex: 0, slotType: 'stage-race' as const, tier: 'tier-2' as const },
    { ...calendar[4], eventIndex: 1, slotType: 'stage-race' as const, tier: 'tier-2' as const },
    { ...calendar[8], eventIndex: 2, slotType: 'grand-tour' as const, tier: 'tier-1' as const },
  ];
  const gate5StageWithSkip = evaluateSeasonLookaheadFatigueGate({
    roleProfile: tdfLeaderRole,
    currentFatigue: 55,
    currentEventIndex: 0,
    calendar: customCal,
  });
  assert.equal(gate5StageWithSkip.expectedLoad, 40);
  assert.equal(gate5StageWithSkip.guaranteedRecovery, 80);
  assert.equal(gate5StageWithSkip.projectedArrivalFatigue, 15); // 55 + 40 - 80 = 15 <= 20
  assert.equal(gate5StageWithSkip.isRested, false);

  const gate5StageWithSkipTired = evaluateSeasonLookaheadFatigueGate({
    roleProfile: tdfLeaderRole,
    currentFatigue: 62,
    currentEventIndex: 0,
    calendar: customCal,
  });
  assert.equal(gate5StageWithSkipTired.projectedArrivalFatigue, 22); // 62 + 40 - 80 = 22 > 20
  assert.equal(gate5StageWithSkipTired.isRested, true);

  const gate5StageAdjacent = evaluateSeasonLookaheadFatigueGate({
    roleProfile: tdfLeaderRole,
    currentFatigue: 0,
    currentEventIndex: 1,
    calendar: customCal,
  });
  assert.equal(gate5StageAdjacent.expectedLoad, 40);
  assert.equal(gate5StageAdjacent.guaranteedRecovery, 0);
  assert.equal(gate5StageAdjacent.projectedArrivalFatigue, 40); // 0 + 40 = 40 > 20 -> rested!
  assert.equal(gate5StageAdjacent.isRested, true);

  // Case E: Fallback when resting stars leaves fewer than 5 eligible riders on a 6-rider team
  // Suppose 2 Classics Leaders are rested before Event 3 (Monument 1), leaving only 4 support riders.
  // The fallback must pull back the rested leader with the lowest projectedArrivalFatigue so the team fields 5 riders.
  const sixRiderTeam: ProRiderDefinition[] = [
    {
      id: 'leader-low-fatigue',
      name: 'Leader Low Fatigue',
      team: 'Test Squad',
      nationality: 'BEL',
      dob: '1998-01-01',
      age: 27,
      phenotype: 'Classics/Puncheur',
      criticalPower: 420,
      weightKg: 70,
    },
    {
      id: 'leader-high-fatigue',
      name: 'Leader High Fatigue',
      team: 'Test Squad',
      nationality: 'BEL',
      dob: '1998-01-01',
      age: 27,
      phenotype: 'Sprinter/Classics',
      criticalPower: 415,
      weightKg: 72,
    },
    ...[1, 2, 3, 4, 5, 6, 7].map((idx) => ({
      id: `support-${idx}`,
      name: `Support ${idx}`,
      team: 'Test Squad',
      nationality: 'BEL',
      dob: '1999-01-01',
      age: 26,
      phenotype: 'Domestique',
      criticalPower: 350 - idx * 3,
      weightKg: 68,
    })),
  ];

  const fatigueMapForFallback: Record<string, SeasonRiderFatigueState> = {
    'leader-low-fatigue': {
      riderId: 'leader-low-fatigue',
      fatigue: 12, // projectedArrivalFatigue at Event 2 = 12 + 15 = 27 > 20 (rested, lower arrival fatigue)
      startingGlycogenPct: 1.0,
      fatigued: true,
      lastGlycogenPercent: 80,
      updatedAtEventIndex: 1,
    },
    'leader-high-fatigue': {
      riderId: 'leader-high-fatigue',
      fatigue: 45, // projectedArrivalFatigue at Event 2 = 45 + 15 = 60 > 20 (rested, higher arrival fatigue)
      startingGlycogenPct: 1.0,
      fatigued: true,
      lastGlycogenPercent: 50,
      updatedAtEventIndex: 1,
    },
  };

  const selectionAtEvent2 = selectSeasonAiTeamSquad({
    teamRiders: sixRiderTeam,
    currentEventIndex: 2, // Classic 2 (1 event before Monument 1)
    calendar,
    fatiguedRiderIds: fatigueMapForFallback,
    ridersPerTeam: 8,
  });

  assert.equal(selectionAtEvent2.selectedRiders.length, 8);
  const selectedIds = selectionAtEvent2.selectedRiders.map((s) => s.canonicalId);
  assert.ok(
    selectedIds.includes('leader-low-fatigue'),
    'Fallback should pull back the rested leader with the lowest projectedArrivalFatigue (27 vs 60)'
  );
  assert.ok(
    !selectedIds.includes('leader-high-fatigue'),
    'Leader with higher projectedArrivalFatigue (60) should remain rested'
  );
});

test('scores riders by Expected Value selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk across terrain profiles', () => {
  const sprinter: ProRiderDefinition = {
    id: 'test-sprinter',
    name: 'Fast Sprinter',
    team: 'EV Team',
    nationality: 'BEL',
    dob: '1998-01-01',
    age: 27,
    phenotype: 'Sprinter',
    criticalPower: 395,
    weightKg: 74,
    wPrimeJoules: 28000,
    maxSprintPower: 1580,
    cda: 0.292,
  };
  const climber: ProRiderDefinition = {
    id: 'test-climber',
    name: 'Pure Climber',
    team: 'EV Team',
    nationality: 'COL',
    dob: '1998-01-01',
    age: 27,
    phenotype: 'Climber',
    criticalPower: 380,
    weightKg: 58,
    wPrimeJoules: 20000,
    maxSprintPower: 860,
    cda: 0.270,
  };
  const puncheur: ProRiderDefinition = {
    id: 'test-puncheur',
    name: 'Explosive Puncheur',
    team: 'EV Team',
    nationality: 'FRA',
    dob: '1998-01-01',
    age: 27,
    phenotype: 'Puncheur',
    criticalPower: 390,
    weightKg: 65,
    wPrimeJoules: 25000,
    maxSprintPower: 1250,
    cda: 0.280,
  };

  // 1) Verify courseFitRating terrain differentiation
  const flatSprinterFit = computeSeasonCourseFitRating(sprinter, 'flat');
  const flatClimberFit = computeSeasonCourseFitRating(climber, 'flat');
  assert.ok(
    flatSprinterFit > flatClimberFit,
    `Expected sprinter (${flatSprinterFit}) > climber (${flatClimberFit}) on flat course`
  );

  const mtnClimberFit = computeSeasonCourseFitRating(climber, 'mountain');
  const mtnSprinterFit = computeSeasonCourseFitRating(sprinter, 'mountain');
  assert.ok(
    mtnClimberFit > mtnSprinterFit,
    `Expected climber (${mtnClimberFit}) > sprinter (${mtnSprinterFit}) on mountain course`
  );

  const hillyPuncheurFit = computeSeasonCourseFitRating(puncheur, 'hilly');
  const hillySprinterFit = computeSeasonCourseFitRating(sprinter, 'hilly');
  assert.ok(
    hillyPuncheurFit > hillySprinterFit,
    `Expected puncheur (${hillyPuncheurFit}) > sprinter (${hillySprinterFit}) on hilly course`
  );

  // 2) Verify Expected Value formula:
  // effectiveFreshness = 1 - (fatigue / 100) * 0.25
  // fatigueRisk = fatigue > 40 ? (fatigue - 40) * 0.5 : 0
  // selectionScore = (courseFitRating * effectiveFreshness) - fatigueRisk
  const freshScore = computeSeasonRiderSelectionScore({
    courseFitRating: 80,
    fatigue: 0,
  });
  assert.equal(freshScore.effectiveFreshness, 1.0);
  assert.equal(freshScore.fatigueRisk, 0);
  assert.equal(freshScore.selectionScore, 80);

  const lightFatigueScore = computeSeasonRiderSelectionScore({
    courseFitRating: 80,
    fatigue: 40,
  });
  assert.equal(lightFatigueScore.effectiveFreshness, 0.9); // 1 - 0.4 * 0.25
  assert.equal(lightFatigueScore.fatigueRisk, 0);
  assert.equal(lightFatigueScore.selectionScore, 72); // 80 * 0.9

  const heavyFatigueScore = computeSeasonRiderSelectionScore({
    courseFitRating: 80,
    fatigue: 60,
  });
  assert.equal(heavyFatigueScore.effectiveFreshness, 0.85); // 1 - 0.6 * 0.25
  assert.equal(heavyFatigueScore.fatigueRisk, 10); // (60 - 40) * 0.5
  assert.equal(heavyFatigueScore.selectionScore, 58); // 80 * 0.85 - 10
});

test('removes player-mirroring in Season Mode so AI team rosters are independent of player squad strength while tracking full AI fatigue', () => {
  const calendar = buildDefaultSeasonCalendar('mens', [], []);
  const season = createNewSeasonSaveData({
    slotIndex: 0,
    division: 'mens',
    userTeamName: 'UAE Team Emirates - XRG',
    difficulty: 'normal',
    calendar,
  });

  const roster = getRosterForDivision('mens');
  const uaeRiders = roster
    .filter((r) => r.team === 'UAE Team Emirates - XRG')
    .sort((a, b) => calculateRiderRating(b).rating - calculateRiderRating(a).rating);

  const baseSelection = buildDefaultSeasonEventSquadSelection(season, 1); // Event 1: Classic 1 (Tier 2)

  // Selection A: Player brings UAE's 4 highest-rated superstars
  const starSelection = {
    ...baseSelection,
    riderIds: uaeRiders.slice(0, 4).map((r) => r.id),
    playerRiderId: uaeRiders[0].id,
  };
  // Selection B: Player brings UAE's 4 lowest-rated domestiques
  const domestiqueSelection = {
    ...baseSelection,
    riderIds: uaeRiders.slice(-4).map((r) => r.id),
    playerRiderId: uaeRiders[uaeRiders.length - 1].id,
  };

  const pelotonWithUserStars = createCustomTeamPeloton(starSelection, 'mens');
  const pelotonWithUserDomestiques = createCustomTeamPeloton(domestiqueSelection, 'mens');

  const aiIdsWhenUserPicksStars = pelotonWithUserStars
    .filter((r) => !r.isUserTeam)
    .map((r) => r.id)
    .sort();
  const aiIdsWhenUserPicksDomestiques = pelotonWithUserDomestiques
    .filter((r) => !r.isUserTeam)
    .map((r) => r.id)
    .sort();

  assert.equal(aiIdsWhenUserPicksStars.length, 68);
  assert.deepEqual(
    aiIdsWhenUserPicksStars,
    aiIdsWhenUserPicksDomestiques,
    'AI teams in Season Mode must select their 68 riders independently without mirroring player squad ratings'
  );

  // Verify full AI fatigue tracking: AI riders who raced receive stageLoad, and rested AI riders receive -50 skip recovery
  const aiRiderWhoRaced = pelotonWithUserStars.find((r) => !r.isUserTeam)!;
  const aiRiderWhoRested = roster.find(
    (r) =>
      r.team !== 'UAE Team Emirates - XRG' &&
      !aiIdsWhenUserPicksStars.includes(r.id)
  )!;

  const seasonWithPriorAiFatigue = {
    ...season,
    currentEventIndex: 1,
    fatiguedRiderIds: {
      ...season.fatiguedRiderIds,
      [aiRiderWhoRaced.id]: {
        riderId: aiRiderWhoRaced.id,
        fatigue: 15,
        startingGlycogenPct: 0.9,
        fatigued: true,
        lastGlycogenPercent: 20,
        updatedAtEventIndex: 0,
      },
      [aiRiderWhoRested.id]: {
        riderId: aiRiderWhoRested.id,
        fatigue: 70,
        startingGlycogenPct: 0.88,
        fatigued: true,
        lastGlycogenPercent: 15,
        updatedAtEventIndex: 0,
      },
    },
  };

  // Pre-race: verify AI rider enters the race with fatigue and startingGlycogenPct applied
  const preRaceSelection = buildDefaultSeasonEventSquadSelection(seasonWithPriorAiFatigue, 1);
  const preRacePeloton = createCustomTeamPeloton(preRaceSelection, 'mens');
  const activeAiInPeloton = preRacePeloton.find((r) => r.id === aiRiderWhoRaced.id);
  if (activeAiInPeloton) {
    assert.equal(activeAiInPeloton.seasonFatigue, 15);
    assert.equal(activeAiInPeloton.startingGlycogenPct, 0.9);
    assert.equal(activeAiInPeloton.glycogenPercent, 90);
    assert.ok(activeAiInPeloton.criticalPower < (activeAiInPeloton.baseCriticalPower ?? 999));
  }

  // Post-race: settle Classic result and verify AI racer gained stageLoad and rested AI rider recovered -50 fatigue
  aiRiderWhoRaced.glycogenPercent = 20;
  aiRiderWhoRaced.totalWPrimeBurned = 25000;
  const finishers: RaceFinisher[] = pelotonWithUserStars.map((r, idx) => ({
    rank: idx + 1,
    riderId: r.id,
    name: r.name,
    lastName: r.name,
    team: r.team || 'WorldTour',
    nationality: r.nationality || 'BEL',
    jerseyColor: r.jerseyColor,
    isPlayer: r.isPlayer,
    isUserTeam: r.isUserTeam,
    finishTimeSec: 9000 + idx,
    deltaSeconds: idx,
    deltaText: idx === 0 ? 'Winner' : `+${idx}s`,
  }));

  const settled = settleSeasonClassicResult({
    seasonSave: seasonWithPriorAiFatigue,
    finishers,
    finalRiders: pelotonWithUserStars,
  });

  const postRacedAiState = settled.updatedSeason.fatiguedRiderIds[aiRiderWhoRaced.id];
  const postRestedAiState = settled.updatedSeason.fatiguedRiderIds[aiRiderWhoRested.id];
  assert.ok(
    postRacedAiState.fatigue > 15,
    `Expected AI rider who raced to accumulate stageLoad above 15 (got ${postRacedAiState.fatigue})`
  );
  assert.equal(
    postRestedAiState.fatigue,
    20,
    'Expected rested AI rider to recover -50 fatigue (70 -> 20) for skipping a Classic'
  );
  assert.equal(postRestedAiState.startingGlycogenPct, 1.0);
});

test('resolveSeasonMidRaceResume detects mid-stage Stage Race and mid-race Classic/Monument saves and restores rider progress', () => {
  const calendar = buildDefaultSeasonCalendar('mens', [], []);
  const season = createNewSeasonSaveData({
    slotIndex: 0,
    division: 'mens',
    userTeamName: 'UAE Team Emirates - XRG',
    difficulty: 'normal',
    calendar,
  });

  // 1. Season Stage Race (Event #1): mid-stage snapshot resumes from saved km instead of 0 km
  const stageRaceEvent = season.calendar[0];
  assert.ok(stageRaceEvent.tour);
  const stage1 = stageRaceEvent.tour!.stages[0];
  assert.ok(stage1.route);

  const squadSel = buildDefaultSeasonEventSquadSelection(season, 0);
  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(squadSel, 'mens');
  const peloton = createCustomTeamPeloton(squadSel, 'mens');
  const player = peloton.find((r) => r.isPlayer) || peloton[0];
  player.distance = 18450; // 18.45 km into the stage
  player.glycogenPercent = 73.5;

  const midStageSnap = buildMidStageSnapshot({
    stageNumber: stage1.stageNumber,
    elapsedSeconds: 1620,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: stage1.route!.sectors[0].id,
    tacticalStatusText: 'Drafting in the peloton',
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: peloton,
    yellCooldownSec: 0,
    usedTrainerInStage: false,
  });

  const midStageTourSave: StageRaceSaveData = {
    version: 1,
    slotIndex: 0,
    division: 'mens',
    tourRunId: 'season-s1-e0-test',
    tour: stageRaceEvent.tour!,
    currentStageIndex: 0,
    phase: 'mid-stage',
    playerRiderId: player.id,
    focusedRiderId: player.id,
    teamSelection: squadSel,
    difficulty: 'normal',
    lockedRoster,
    riderStats: initialStats,
    completedStages: [],
    midStageSnapshot: midStageSnap,
    updatedAt: Date.now(),
    seasonSlotIndex: 0,
    seasonEventIndex: 0,
  };

  const seasonWithMidStage = {
    ...season,
    activeStageRaceSave: midStageTourSave,
  };

  const resolvedStageMid = resolveSeasonMidRaceResume(seasonWithMidStage, []);
  assert.ok(resolvedStageMid && resolvedStageMid.kind === 'stage-race-mid');
  assert.equal(resolvedStageMid.stageNumber, stage1.stageNumber);
  assert.equal(resolvedStageMid.distanceKm, 18.5);
  assert.equal(resolvedStageMid.elapsedSeconds, 1620);

  // Restoring riders from the saved mid-stage snapshot preserves player distance & glycogen
  const restoredStageRiders = restoreMidStageRiders(
    resolvedStageMid.tourSave.lockedRoster,
    resolvedStageMid.tourSave.midStageSnapshot!.riders,
    resolvedStageMid.tourSave.focusedRiderId
  );
  const restoredStagePlayer = restoredStageRiders.find((r) => r.isPlayer)!;
  assert.equal(restoredStagePlayer.distance, 18450);
  assert.equal(restoredStagePlayer.glycogenPercent, 73.5);

  // Between-stages tour save (no midStageSnapshot) must return null so briefing opens cleanly
  const betweenStagesSeason = {
    ...season,
    activeStageRaceSave: {
      ...midStageTourSave,
      phase: 'between-stages' as const,
      midStageSnapshot: undefined,
    },
  };
  assert.equal(resolveSeasonMidRaceResume(betweenStagesSeason, []), null);

  // 2. Season Classic / Monument (Event #2): mid-race single ride save resumes from saved km
  const classicEvent = season.calendar[1];
  assert.ok(classicEvent.route);
  const classicSquad = buildDefaultSeasonEventSquadSelection(season, 1);
  const classicPeloton = createCustomTeamPeloton(classicSquad, 'mens');
  const classicPlayer = classicPeloton.find((r) => r.isPlayer) || classicPeloton[0];
  classicPlayer.distance = 27600; // 27.6 km into the classic
  classicPlayer.glycogenPercent = 64;

  const classicSnap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 2410,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: classicEvent.route!.sectors[0].id,
    tacticalStatusText: 'Chasing breakaway',
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: 'chase',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: classicPeloton,
    yellCooldownSec: 0,
    usedTrainerInStage: false,
  });

  const savedClassicRide: SavedSingleRideData = {
    version: 1,
    id: 'ride-season-classic-1',
    kind: 'single-race',
    division: 'mens',
    makeup: 'team',
    difficulty: 'normal',
    playerRiderId: classicPlayer.id,
    playerName: classicPlayer.name,
    teamName: classicPlayer.team,
    route: classicEvent.route!,
    lockedRoster: buildLockedRosterFromRiders(classicPeloton),
    snapshot: classicSnap,
    customTeamSelection: classicSquad,
    seasonSlotIndex: 0,
    seasonEventIndex: 1,
    updatedAt: Date.now(),
  };

  const seasonWithMidClassic = {
    ...season,
    currentEventIndex: 1,
    activeStageRaceSave: null,
    activeClassicMidRideId: savedClassicRide.id,
  };

  const resolvedClassicMid = resolveSeasonMidRaceResume(seasonWithMidClassic, [savedClassicRide]);
  assert.ok(resolvedClassicMid && resolvedClassicMid.kind === 'classic-mid');
  assert.equal(resolvedClassicMid.ride.id, savedClassicRide.id);
  assert.equal(resolvedClassicMid.distanceKm, 27.6);
  assert.equal(resolvedClassicMid.elapsedSeconds, 2410);

  // Verify launch summary & restored riders preserve position and rider ID
  const launchSummary = resolvePendingLaunchSummary({
    kind: 'resume-single-ride',
    ride: resolvedClassicMid.ride,
    route: resolvedClassicMid.ride.route,
    division: 'mens',
    returnTo: 'season-hub',
  });
  assert.equal(launchSummary.isResume, true);
  assert.equal(launchSummary.playerRiderId, classicPlayer.id);
  assert.ok(launchSummary.resumeProgressLabel?.includes('27.6'));

  const restoredClassicRiders = restoreSavedRideRiders(resolvedClassicMid.ride);
  const restoredClassicPlayer = restoredClassicRiders.find((r) => r.isPlayer)!;
  assert.equal(restoredClassicPlayer.id, classicPlayer.id);
  assert.equal(restoredClassicPlayer.distance, 27600);
  assert.equal(restoredClassicPlayer.glycogenPercent, 64);

  // Stale classic ride from Event #1 must NOT match when season has advanced to Event #2
  const advancedSeason = {
    ...seasonWithMidClassic,
    currentEventIndex: 2,
    activeClassicMidRideId: null,
  };
  assert.equal(resolveSeasonMidRaceResume(advancedSeason, [savedClassicRide]), null);

  // 3. saveSingleRideEvent protects Season-linked saves from eviction by non-season single rides
  const memMap = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => memMap.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memMap.set(k, v);
    },
    removeItem: (k: string) => {
      memMap.delete(k);
    },
  };
  saveSingleRideEvent(savedClassicRide, mockStorage);
  for (let i = 0; i < MAX_SAVED_RIDES + 2; i++) {
    saveSingleRideEvent(
      {
        ...savedClassicRide,
        id: `non-season-ride-${i}`,
        seasonSlotIndex: undefined,
        seasonEventIndex: undefined,
        updatedAt: Date.now() + i + 10,
      },
      mockStorage
    );
  }
  const finalSaved = saveSingleRideEvent(
    {
      ...savedClassicRide,
      id: 'non-season-ride-final',
      seasonSlotIndex: undefined,
      seasonEventIndex: undefined,
      updatedAt: Date.now() + 999,
    },
    mockStorage
  );
  assert.ok(
    finalSaved.rides.some((r) => r.id === savedClassicRide.id),
    'Season-linked mid-race save must be retained ahead of non-season single rides'
  );
});

test('Season Mode supports configurable ridersPerTeam (3..8) for user, AI lookahead squads, and peloton creation', () => {
  const calendar = buildDefaultSeasonCalendar('mens', [], []);
  const custom6Season = createNewSeasonSaveData({
    slotIndex: 1,
    division: 'mens',
    userTeamName: 'UAE Team Emirates - XRG',
    difficulty: 'normal',
    calendar,
    ridersPerTeam: 6,
  });
  assert.equal(custom6Season.ridersPerTeam, 6);

  const squadSel6 = buildDefaultSeasonEventSquadSelection(custom6Season, 1);
  assert.equal(squadSel6.ridersPerTeam, 6);
  assert.equal(squadSel6.riderIds.length, 6);
  assert.equal(squadSel6.seasonContext?.ridersPerTeam, 6);

  const peloton6 = createCustomTeamPeloton(squadSel6, 'mens');
  assert.equal(peloton6.length, 108); // 18 teams * 6 riders

  const teamCounts6 = new Map<string, number>();
  for (const r of peloton6) {
    teamCounts6.set(r.team || '', (teamCounts6.get(r.team || '') || 0) + 1);
  }
  assert.equal(teamCounts6.size, 18);
  for (const cnt of teamCounts6.values()) {
    assert.equal(cnt, 6);
  }

  // AI lookahead squad selection also honors custom ridersPerTeam (e.g., 3 riders/team)
  const rosterWomens = getRosterForDivision('womens');
  const firstWomensTeam = rosterWomens[0].team;
  const teamRiders = rosterWomens.filter((r) => r.team === firstWomensTeam);
  const ai3 = selectSeasonAiTeamSquad({
    teamRiders,
    currentEventIndex: 1,
    calendar,
    fatiguedRiderIds: {},
    division: 'womens',
    ridersPerTeam: 3,
  });
  assert.equal(ai3.selectedRiders.length, 3);
});

test('buildDefaultSeasonCalendar honors campaignLevel and selectSeasonAiTeamSquad honors excludeRiderIds and rests Tier 1 captains on class1', () => {
  for (const level of ['mixed', 'worldtour', 'proseries', 'class1'] as const) {
    const cal = buildDefaultSeasonCalendar('mens', [], [], level);
    assert.equal(cal.length, 9);
    for (let i = 0; i < cal.length; i++) {
      assert.equal(cal[i].blockIndex, i + 1);
      assert.ok(cal[i].uciCategory === 'worldtour' || cal[i].uciCategory === 'proseries' || cal[i].uciCategory === 'class1');
    }
  }

  // Class 1 campaign prioritizes Philly Cycling Classic for classic slots when available
  const class1Cal = buildDefaultSeasonCalendar('mens', [], [], 'class1');
  assert.ok(class1Cal.some((e) => e.uciCategory === 'class1'));

  // ProSeries campaign surfaces Tro-Bro Léon
  const proCal = buildDefaultSeasonCalendar('mens', [], [], 'proseries');
  assert.ok(proCal.some((e) => e.uciCategory === 'proseries'));

  // Verify excludeRiderIds & resting Tier 1 captains on class1
  const roster = getRosterForDivision('mens');
  const byTeam = new Map<string, ProRiderDefinition[]>();
  for (const r of roster) {
    const list = byTeam.get(r.team) ?? [];
    list.push(r);
    byTeam.set(r.team, list);
  }
  const topTeamEntry = Array.from(byTeam.entries()).sort((a, b) => {
    const avgA = [...a[1]].sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0)).slice(0, 5).reduce((s, r) => s + (r.rating ?? 0), 0) / 5;
    const avgB = [...b[1]].sort((x, y) => (y.rating ?? 0) - (x.rating ?? 0)).slice(0, 5).reduce((s, r) => s + (r.rating ?? 0), 0) / 5;
    return avgB - avgA;
  })[0];
  const topTeamRiders = topTeamEntry[1];
  const roleProfiles = computeSeasonAiTeamRoleProfiles(topTeamRiders, { division: 'mens' });
  const captains = topTeamRiders.filter((r) => roleProfiles[r.id]?.isTdfLeader || roleProfiles[r.id]?.isClassicsLeader);
  assert.ok(captains.length > 0, 'top Tier 1 team should have at least one marquee captain');

  const class1Squad = selectSeasonAiTeamSquad({
    teamRiders: topTeamRiders,
    currentEventIndex: 1,
    calendar: class1Cal,
    fatiguedRiderIds: {},
    aiRoleProfilesByRiderId: roleProfiles,
    division: 'mens',
    ridersPerTeam: 4,
    eventUciCategory: 'class1',
    teamTier: 1,
  });
  for (const cap of captains) {
    assert.ok(
      !class1Squad.selectedRiders.some((s) => s.pro.id === cap.id),
      `Tier 1 captain ${cap.name} should be rested on Class 1 events`
    );
  }

  const excludedId = class1Squad.selectedRiders[0].pro.id;
  const disjointSquad = selectSeasonAiTeamSquad({
    teamRiders: topTeamRiders,
    currentEventIndex: 1,
    calendar: class1Cal,
    fatiguedRiderIds: {},
    aiRoleProfilesByRiderId: roleProfiles,
    division: 'mens',
    ridersPerTeam: 4,
    excludeRiderIds: new Set([excludedId]),
  });
  assert.ok(!disjointSquad.selectedRiders.some((s) => s.pro.id === excludedId));
});

test('Season Mode excludes Exhibition routes and custom stage races from official pools and calendars', () => {
  const baseRoute = SHIPPED_COURSE_ROUTES[0];
  const exhRoute: CourseRoute = {
    ...baseRoute,
    id: 'custom-exh-route-1',
    name: 'Weekend Exhibition Loop',
    isCustom: true,
    raceClassification: 'classic',
    uciCategory: 'exhibition',
  };
  const exhTour: StageRaceDefinition = {
    id: 'custom-exh-tour-tdf',
    name: 'Tour de France',
    description: 'Exhibition copy that must never be picked as the official Grand Tour',
    isCustom: true,
    uciCategory: 'exhibition',
    stages: [{ id: 's1', stageNumber: 1, name: 'Stage 1', route: baseRoute }],
  };

  const classicPool = getAvailableSeasonClassicRoutes([exhRoute]);
  assert.ok(!classicPool.some((r) => r.id === exhRoute.id));

  const tourPool = getAvailableSeasonStageRaces('mens', [exhTour], [exhRoute]);
  assert.ok(!tourPool.some((t) => t.id === exhTour.id));

  const finale = resolveGrandTourFinaleForDivision('mens', [exhTour], [exhRoute]);
  assert.notEqual(finale.id, exhTour.id);

  for (const level of ['mixed', 'worldtour', 'proseries', 'class1'] as const) {
    const cal = buildDefaultSeasonCalendar('mens', [exhRoute], [exhTour], level);
    for (const evt of cal) {
      assert.notEqual(evt.route?.id, exhRoute.id);
      assert.notEqual(evt.tour?.id, exhTour.id);
      assert.notEqual(evt.uciCategory, 'exhibition');
    }
  }
});

test('Season pools and buildDefaultSeasonCalendar prevent duplicate Renewi Tour or classic repeats', () => {
  const shippedRenewi = SHIPPED_STAGE_RACE_PRESETS.find((p) =>
    p.preset.name.toLowerCase().includes('renewi')
  )!.preset;
  const customRenewi: StageRaceDefinition = {
    ...shippedRenewi,
    id: 'custom-renewi-season-copy',
    name: 'Renewi  Tour',
    isCustom: true,
    uciCategory: 'proseries',
  };

  const tourPool = getAvailableSeasonStageRaces('mens', [customRenewi], []);
  assert.equal(
    tourPool.filter((t) => normalizeRaceEventName(t.name) === 'renewi tour').length,
    1,
    'getAvailableSeasonStageRaces must deduplicate by normalized name'
  );

  for (const level of ['mixed', 'worldtour', 'proseries', 'class1'] as const) {
    const cal = buildDefaultSeasonCalendar('mens', [], [customRenewi], level);
    assert.equal(cal.length, 9);
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const evt of cal) {
      const id = evt.tour?.id ?? evt.route?.id;
      const normName = normalizeRaceEventName(evt.title);
      if (id) {
        assert.ok(!seenIds.has(id), `[${level}] duplicate event id ${id}`);
        seenIds.add(id);
      }
      assert.ok(!seenNames.has(normName), `[${level}] duplicate event name ${evt.title}`);
      seenNames.add(normName);
    }
  }
});




