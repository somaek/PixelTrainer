/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRAINER_RACE_HISTORY_STORAGE_KEY,
  appendTrainerRaceRecord,
  buildSingleRaceHistoryRecord,
  buildTourOverallHistoryRecord,
  buildTourStageHistoryRecord,
  computeCareerPalmares,
  computeCoursePRs,
  computeTrophyCabinet,
  deleteTrainerRaceRecord,
  detectCoursePr,
  exportTrainerHistoryJson,
  importTrainerHistoryJson,
  loadTrainerRaceHistory,
  shouldLogTrainerRace,
  updateTrainerRaceNote,
  type StorageLike,
} from './trainerRaceHistory.ts';
import type {
  CourseRoute,
  RaceFinisher,
  RiderState,
  StageRaceSaveData,
  TourStageResult,
  TrainerRaceRecord,
} from './types.ts';
import type { FitSummaryStats } from './fitRecorder.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function makeMockRoute(id = 'route-alpe', name = "Alpe d'Huez", km = 42.5, ascent = 1650): CourseRoute {
  return {
    id,
    name,
    description: 'Alpine test stage',
    totalDistanceKm: km,
    totalAscentMeters: ascent,
    maxGradient: 0.11,
    sectors: [
      {
        id: 's1',
        name: 'Climb',
        startKm: 0,
        endKm: km,
        description: 'Climb',
        avgGradient: 0.04,
        maxGradient: 0.11,
      },
    ],
  };
}

function makeMockRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'p1',
    name: 'Tadej Pogačar',
    bib: 1,
    isPlayer: true,
    archetype: 'all-rounder',
    team: 'UAE Team Emirates',
    nationality: 'SLO',
    jerseyColor: '#ffffff',
    accentColor: '#ff0000',
    helmetColor: '#ffffff',
    skinTone: '#f1c27d',
    weightKg: 66,
    bikeWeightKg: 7.2,
    criticalPower: 415,
    wPrimeMax: 24000,
    cdaBase: 0.29,
    maxSprintPower: 1350,
    distance: 42500,
    speed: 10.5,
    power: 380,
    cadence: 92,
    wPrimeBal: 18000,
    glycogenPercent: 72,
    heartRate: 172,
    posture: 'drops',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 380,
    draftBenefit: 0,
    currentGradient: 0.05,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    gelsRemaining: 1,
    gelCooldown: 0,
    harmony: 100,
    pedalAngle: 0,
    laneOffset: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    hasFinished: true,
    finishTime: 3600,
    finishRank: 1,
    finishDeltaText: 'Winner',
    aboveCpKjBurned: 48.5,
    ...overrides,
  };
}

function makeMockFit(overrides: Partial<FitSummaryStats> = {}): FitSummaryStats {
  return {
    sampleCount: 3600,
    lapCount: 1,
    durationSeconds: 3600,
    distanceMeters: 42500,
    avgSpeedMps: 11.8,
    maxSpeedMps: 19.2,
    avgPowerWatts: 265,
    maxPowerWatts: 820,
    normalizedPowerWatts: 288,
    avgCadenceRpm: 89,
    maxCadenceRpm: 114,
    avgHeartRateBpm: 164,
    maxHeartRateBpm: 186,
    totalAscentMeters: 1650,
    totalDescentMeters: 400,
    totalWorkJoules: 954000,
    totalCalories: 954,
    intensityFactor: 0.96,
    trainingStressScore: 92.2,
    ...overrides,
  };
}

test('shouldLogTrainerRace gates logging strictly to completed trainer competitive races', () => {
  assert.equal(shouldLogTrainerRace({ usedTrainer: true, isGroupRide: false, playerHasFinished: true }), true);
  assert.equal(shouldLogTrainerRace({ usedTrainer: false, isGroupRide: false, playerHasFinished: true }), false);
  assert.equal(shouldLogTrainerRace({ usedTrainer: true, isGroupRide: true, playerHasFinished: true }), false);
  assert.equal(shouldLogTrainerRace({ usedTrainer: true, isGroupRide: false, playerHasFinished: false }), false);
});

test('builds, persists, deduplicates, updates notes, and deletes single race records', () => {
  const storage = createMemoryStorage();
  const player = makeMockRider();
  const rival = makeMockRider({
    id: 'r2',
    name: 'Jonas Vingegaard',
    isPlayer: false,
    team: 'Team Visma',
    nationality: 'DEN',
    finishTime: 3612,
    finishRank: 2,
    finishDeltaText: '+0:12',
  });
  const finishers: RaceFinisher[] = [
    {
      riderId: player.id,
      rank: 1,
      name: player.name,
      lastName: 'Pogačar',
      team: player.team!,
      nationality: player.nationality!,
      jerseyColor: player.jerseyColor,
      finishTimeSec: 3600,
      deltaSeconds: 0,
      deltaText: 'Winner',
      isPlayer: true,
    },
    {
      riderId: rival.id,
      rank: 2,
      name: rival.name,
      lastName: 'Vingegaard',
      team: rival.team!,
      nationality: rival.nationality!,
      jerseyColor: rival.jerseyColor,
      finishTimeSec: 3612,
      deltaSeconds: 12,
      deltaText: '+0:12',
      isPlayer: false,
    },
  ];

  const record = buildSingleRaceHistoryRecord({
    sessionId: 'race-100',
    completedAt: 1700000000000,
    division: 'mens',
    raceMakeup: 'world-championships',
    difficulty: 'hard',
    route: makeMockRoute(),
    player,
    allRiders: [player, rival],
    finishers,
    elapsedSeconds: 3600,
    fitSummary: makeMockFit(),
    trainerName: 'Wahoo KICKR',
    userCpWatts: 300,
  });

  const firstAppend = appendTrainerRaceRecord(record, storage);
  assert.equal(firstAppend.ok, true);
  assert.equal(firstAppend.added, true);
  assert.equal(firstAppend.prDelta.isFirstAttempt, true);
  assert.equal(loadTrainerRaceHistory(storage).length, 1);

  const secondAppend = appendTrainerRaceRecord(record, storage);
  assert.equal(secondAppend.added, false);
  assert.equal(loadTrainerRaceHistory(storage).length, 1);

  const afterNote = updateTrainerRaceNote('race-100', 'Attacked on the final switchback.', storage);
  assert.equal(afterNote[0].notes, 'Attacked on the final switchback.');

  const afterDelete = deleteTrainerRaceRecord('race-100', storage);
  assert.equal(afterDelete.length, 0);
  assert.equal(storage.getItem(TRAINER_RACE_HISTORY_STORAGE_KEY), '[]');
});

test('detects Course PRs and aggregates Course Personal Records accurately', () => {
  const storage = createMemoryStorage();
  const player = makeMockRider();
  const route = makeMockRoute('r-flanders', 'Tour of Flanders', 50, 900);

  const run1 = buildSingleRaceHistoryRecord({
    sessionId: 'flanders-1',
    completedAt: 1700000000000,
    division: 'mens',
    raceMakeup: 'team',
    difficulty: 'normal',
    route,
    player: { ...player, finishRank: 4, finishTime: 4200 },
    allRiders: [player],
    finishers: [
      {
        riderId: player.id,
        rank: 4,
        name: player.name,
        lastName: 'Pogačar',
        team: player.team!,
        nationality: 'SLO',
        jerseyColor: '#fff',
        finishTimeSec: 4200,
        deltaSeconds: 18,
        deltaText: '+0:18',
        isPlayer: true,
      },
    ],
    elapsedSeconds: 4200,
    fitSummary: makeMockFit({ normalizedPowerWatts: 270, avgPowerWatts: 250 }),
    userCpWatts: 290,
  });
  appendTrainerRaceRecord(run1, storage);

  const run2 = buildSingleRaceHistoryRecord({
    sessionId: 'flanders-2',
    completedAt: 1700100000000,
    division: 'mens',
    raceMakeup: 'team',
    difficulty: 'normal',
    route,
    player: { ...player, finishRank: 1, finishTime: 3980 },
    allRiders: [player],
    finishers: [
      {
        riderId: player.id,
        rank: 1,
        name: player.name,
        lastName: 'Pogačar',
        team: player.team!,
        nationality: 'SLO',
        jerseyColor: '#fff',
        finishTimeSec: 3980,
        deltaSeconds: 0,
        deltaText: 'Winner',
        isPlayer: true,
      },
    ],
    elapsedSeconds: 3980,
    fitSummary: makeMockFit({ normalizedPowerWatts: 295, avgPowerWatts: 278 }),
    userCpWatts: 290,
  });

  const prDelta = detectCoursePr(run2, loadTrainerRaceHistory(storage));
  assert.equal(prDelta.isFirstAttempt, false);
  assert.equal(prDelta.isNewTimePr, true);
  assert.equal(prDelta.isNewRankPr, true);
  assert.equal(prDelta.isNewPowerPr, true);
  assert.equal(prDelta.prevBestTimeSec, 4200);
  assert.equal(prDelta.prevBestRank, 4);

  appendTrainerRaceRecord(run2, storage);
  const prs = computeCoursePRs(loadTrainerRaceHistory(storage));
  assert.equal(prs.length, 1);
  assert.equal(prs[0].attempts, 2);
  assert.equal(prs[0].wins, 1);
  assert.equal(prs[0].bestRank, 1);
  assert.equal(prs[0].fastestTimeSec, 3980);
  assert.equal(prs[0].bestNormalizedPowerWatts, 295);
});

test('prevents double-counting stage distance/work when tour-overall is logged and populates Trophy Cabinet', () => {
  const storage = createMemoryStorage();
  const player = makeMockRider();
  const stage1Route = makeMockRoute('st1', 'Stage 1 Nice', 40, 800);
  const stage2Route = makeMockRoute('st2', 'Stage 2 Galibier', 60, 1800);

  const stageResult1: TourStageResult = {
    stageNumber: 1,
    stageName: stage1Route.name,
    stageDistanceKm: 40,
    winnerId: player.id,
    winnerName: player.name,
    winnerTeam: player.team!,
    finishers: [
      {
        riderId: player.id,
        rank: 1,
        name: player.name,
        lastName: 'Pogačar',
        team: player.team!,
        nationality: 'SLO',
        jerseyColor: '#fff',
        finishTimeSec: 3200,
        deltaSeconds: 0,
        deltaText: 'Winner',
        isPlayer: true,
      },
    ],
    bannerCrossings: [],
    playerRank: 1,
    playerTimeSec: 3200,
    playerDeltaText: 'Winner',
  };

  const stageResult2: TourStageResult = {
    ...stageResult1,
    stageNumber: 2,
    stageName: stage2Route.name,
    stageDistanceKm: 60,
    playerTimeSec: 5000,
  };

  const tourSave: StageRaceSaveData = {
    version: 1,
    division: 'mens',
    tourRunId: 'tour-run-1',
    trainerStagesCompleted: 2,
    tour: {
      id: 'tdf-mini',
      name: 'Mini Tour de France',
      description: '2-stage test tour',
      stages: [
        { id: 's1', stageNumber: 1, name: stage1Route.name, route: stage1Route },
        { id: 's2', stageNumber: 2, name: stage2Route.name, route: stage2Route },
      ],
    },
    currentStageIndex: 2,
    phase: 'completed',
    difficulty: 'expert',
    playerRiderId: player.id,
    lockedRoster: [],
    riderStats: {
      [player.id]: {
        riderId: player.id,
        riderName: player.name,
        bib: 1,
        team: player.team!,
        nationality: 'SLO',
        jerseyColor: '#fff',
        isPlayer: true,
        isUserTeam: true,
        stageTimeSumSec: 8200,
        bonusSeconds: 20,
        netGcTimeSec: 8180,
        komPoints: 35,
        sprintPoints: 50,
        stageRanks: [1, 1],
        lastGlycogenPercent: 70,
      },
    },
    completedStages: [stageResult1, stageResult2],
    updatedAt: 1700200000000,
  };

  const st1Rec = buildTourStageHistoryRecord({
    sessionId: 'tour-run-1-stage-1',
    completedAt: 1700100000000,
    tourRunId: 'tour-run-1',
    saveData: tourSave,
    stageResult: stageResult1,
    stageRoute: stage1Route,
    player,
    allRiders: [player],
    fitSummary: makeMockFit({ totalWorkJoules: 800000, totalAscentMeters: 800 }),
    userCpWatts: 300,
  });
  const st2Rec = buildTourStageHistoryRecord({
    sessionId: 'tour-run-1-stage-2',
    completedAt: 1700200000000,
    tourRunId: 'tour-run-1',
    saveData: tourSave,
    stageResult: stageResult2,
    stageRoute: stage2Route,
    player,
    allRiders: [player],
    fitSummary: makeMockFit({ totalWorkJoules: 1200000, totalAscentMeters: 1800 }),
    userCpWatts: 300,
  });

  appendTrainerRaceRecord(st1Rec, storage);
  appendTrainerRaceRecord(st2Rec, storage);

  const overallRec = buildTourOverallHistoryRecord({
    tourRunId: 'tour-run-1',
    completedAt: 1700200001000,
    saveData: tourSave,
    linkedStageRecords: [st1Rec, st2Rec],
    userCpWatts: 300,
  });
  appendTrainerRaceRecord(overallRec, storage);

  const allRecords = loadTrainerRaceHistory(storage);
  const palmares = computeCareerPalmares(allRecords);
  assert.equal(palmares.totalRaces, 2);
  assert.equal(palmares.completedToursCount, 1);
  assert.equal(palmares.totalDistanceKm, 100);
  assert.equal(palmares.totalWorkKj, 2000);
  assert.equal(palmares.tourGcWins, 1);

  const cabinet = computeTrophyCabinet(allRecords);
  assert.equal(cabinet.tourGcTitles.length, 1);
  assert.equal(cabinet.tourKomTitles.length, 1);
  assert.equal(cabinet.tourSprintTitles.length, 1);
  assert.equal(cabinet.stageWins.length, 2);
  assert.equal(cabinet.milestones.find((m) => m.id === 'tour-finisher')?.unlocked, true);
  assert.equal(cabinet.milestones.find((m) => m.id === 'contender-victory')?.unlocked, true);
  assert.equal(cabinet.milestones.find((m) => m.id === 'queen-stage-survivor')?.unlocked, true);
});

test('exports and imports JSON backups cleanly with merge deduplication and error handling', () => {
  const storageA = createMemoryStorage();
  const storageB = createMemoryStorage();
  const player = makeMockRider();
  const rec1: TrainerRaceRecord = buildSingleRaceHistoryRecord({
    sessionId: 'backup-1',
    completedAt: 1700000000000,
    division: 'womens',
    raceMakeup: 'national-championships',
    difficulty: 'normal',
    route: makeMockRoute('nat', 'National Circuit', 35, 420),
    player,
    allRiders: [player],
    finishers: [
      {
        riderId: player.id,
        rank: 1,
        name: player.name,
        lastName: 'Pogačar',
        team: player.team!,
        nationality: 'SLO',
        jerseyColor: '#fff',
        finishTimeSec: 2800,
        deltaSeconds: 0,
        deltaText: 'Winner',
        isPlayer: true,
      },
    ],
    elapsedSeconds: 2800,
    fitSummary: makeMockFit(),
    userCpWatts: 280,
  });

  appendTrainerRaceRecord(rec1, storageA);
  const { json, filename } = exportTrainerHistoryJson(loadTrainerRaceHistory(storageA), 1700000000000);
  assert.match(filename, /^chasse-patate-race-history-\d{4}-\d{2}-\d{2}\.json$/);

  const import1 = importTrainerHistoryJson(json, storageB);
  assert.equal(import1.ok, true);
  assert.equal(import1.added, 1);
  assert.equal(import1.skipped, 0);
  assert.equal(loadTrainerRaceHistory(storageB).length, 1);

  const import2 = importTrainerHistoryJson(json, storageB);
  assert.equal(import2.ok, true);
  assert.equal(import2.added, 0);
  assert.equal(import2.skipped, 1);

  const badImport = importTrainerHistoryJson('{not valid json', storageB);
  assert.equal(badImport.ok, false);
  assert.ok(badImport.error);
});
