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
  computeScaledSeasonPoints,
  computeSeasonCompetitionMultiplier,
  createNewSeasonSaveData,
  evaluateNextDayFatigueMap,
  getSortedSeasonRiderStandings,
  getSortedSeasonTeamStandings,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_FATIGUE_GLYCOGEN_THRESHOLD,
  SEASON_FATIGUE_W_PRIME_MULTIPLIER,
  SEASON_POINTS_TOP_10,
  SEASON_POINTS_TOP_30,
  SEASON_POINTS_TOP_40,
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

test('triggers -20% W-prime fatigue below 40% glycogen and clears fatigue on skip or >=40% glycogen without double-compounding', () => {
  const prevFatigueMap: Record<string, SeasonRiderFatigueState> = {
    'rider-a': { riderId: 'rider-a', fatigued: true, lastGlycogenPercent: 30, updatedAtEventIndex: 0 },
    'rider-b': { riderId: 'rider-b', fatigued: true, lastGlycogenPercent: 25, updatedAtEventIndex: 0 },
    'rider-skipped': { riderId: 'rider-skipped', fatigued: true, lastGlycogenPercent: 20, updatedAtEventIndex: 0 },
  };

  const res = evaluateNextDayFatigueMap({
    prevFatigueMap,
    participantGlycogenByRiderId: {
      'rider-a': 45,
      'rider-b': 25,
      'rider-c': 39.5,
    },
    eventIndex: 1,
    clearNonParticipants: true,
  });

  assert.equal(SEASON_FATIGUE_GLYCOGEN_THRESHOLD, 40);
  assert.equal(SEASON_FATIGUE_W_PRIME_MULTIPLIER, 0.8);
  assert.equal(res.nextFatigueMap['rider-a']?.fatigued, false);
  assert.equal(res.nextFatigueMap['rider-b']?.fatigued, true);
  assert.equal(res.nextFatigueMap['rider-c']?.fatigued, true);
  assert.equal(res.nextFatigueMap['rider-skipped']?.fatigued, false);
  assert.deepEqual(res.clearedFatigueRiderIds.sort(), ['rider-a', 'rider-skipped']);

  // Verify -20% W' application does not double-compound across multiple calls
  const mockRider = {
    id: 'rider-b',
    wPrimeMax: 25000,
    wPrimeBal: 25000,
    baseWPrimeMax: 25000,
  } as RiderState;

  applySeasonFatigueToRiders([mockRider], res.nextFatigueMap);
  assert.equal(mockRider.wPrimeMax, 20000);
  assert.equal(mockRider.isSeasonFatigued, true);

  // Calling again on next stage should stay 20000 (80% of 25000), not 16000
  applySeasonFatigueToRiders([mockRider], res.nextFatigueMap);
  assert.equal(mockRider.wPrimeMax, 20000);

  // Clearing fatigue restores full 25000 J W'
  applySeasonFatigueToRiders([mockRider], {});
  assert.equal(mockRider.wPrimeMax, 25000);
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
      'some-resting-rider': {
        riderId: 'some-resting-rider',
        fatigued: true,
        lastGlycogenPercent: 25,
        updatedAtEventIndex: 0,
      },
    },
  };

  const peloton = createCustomTeamPeloton(defaultSquad, 'mens');
  assert.equal(peloton.length, 90); // 18 teams * 5 riders

  peloton[0].glycogenPercent = 28; // < 40% -> fatigued
  peloton[1].glycogenPercent = 65; // >= 40% -> fresh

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
  assert.equal(classicSettled.updatedSeason.fatiguedRiderIds[peloton[0].id]?.fatigued, true);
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
      fatigued: true,
      lastGlycogenPercent: 25,
      updatedAtEventIndex: 0,
    },
  });
  assert.equal(lockedRoster[0].isSeasonFatigued, true);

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
