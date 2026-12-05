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
  computeSeasonCompetitionMultiplier,
  computeStageLoad,
  createNewSeasonSaveData,
  evaluateNextDayFatigueMap,
  getSortedSeasonRiderStandings,
  getSortedSeasonTeamStandings,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_POINTS_TOP_10,
  SEASON_POINTS_TOP_30,
  SEASON_POINTS_TOP_40,
  SEASON_RECOVERY_OVERNIGHT_STAGE,
  SEASON_RECOVERY_REST_DAY,
  SEASON_RECOVERY_SKIP_5_STAGE,
  SEASON_RECOVERY_SKIP_CLASSIC,
  SEASON_TEAM_COUNT,
  settleSeasonClassicResult,
  settleSeasonStageRaceStageResult,
} from './season.ts';
import { createTourLockedRosterFromTeamSelection } from './stageRace.ts';
import { createCustomTeamPeloton } from './roster.ts';
import type { RaceFinisher, RiderState, SeasonRiderFatigueState } from './types.ts';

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

  // 5) Skipping a Classic (-20 fatigue, reset startingGlycogenPct = 1.0) & finishing a Classic resets startingGlycogenPct = 1.0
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
  assert.equal(SEASON_RECOVERY_SKIP_CLASSIC, 20);
  assert.equal(classicEnd.nextFatigueMap['rider-raced']?.startingGlycogenPct, 1.0);
  assert.equal(classicEnd.nextFatigueMap['rider-skipped']?.fatigue, 15); // 35 - 20
  assert.equal(classicEnd.nextFatigueMap['rider-skipped']?.startingGlycogenPct, 1.0);

  // 6) Skipping a 5-stage race (-45 fatigue) and skipping the 10-stage race (reset to 0 fatigue)
  assert.equal(SEASON_RECOVERY_SKIP_5_STAGE, 45);
  const skip5Stage = evaluateNextDayFatigueMap({
    prevFatigueMap: {
      'rider-skipped': {
        riderId: 'rider-skipped',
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
  assert.equal(skip5Stage.nextFatigueMap['rider-skipped']?.fatigue, 25); // 70 - 45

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
  assert.equal(defaultSquad.riderIds.length, 5);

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
  assert.equal(peloton.length, 90); // 18 teams * 5 riders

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
