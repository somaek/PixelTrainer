/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { TrainerRaceRecord } from '../game/types.ts';
import type { CareerScheduleItem } from './careerState.ts';
import {
  getCareerScheduleFallbackSummary,
  resolveCareerScheduleHistoryRecord,
} from './careerScheduleResults.ts';
import { normalizeCareerSaveState } from './careerStorage.ts';

function makeScheduleItem(overrides: Partial<CareerScheduleItem> = {}): CareerScheduleItem {
  return {
    eventId: 'ev-1',
    eventName: 'Milano Classic',
    kind: 'season',
    tier: 1,
    stageCount: 1,
    mandatoryByDs: false,
    nominated: true,
    inviteEligible: true,
    playerDecision: 'enter',
    status: 'completed',
    assignedRole: 'leader',
    trainingSessionsUsedInBlock: 0,
    reconBuffActive: false,
    ...overrides,
  };
}

function makeHistoryRecord(overrides: Partial<TrainerRaceRecord> = {}): TrainerRaceRecord {
  return {
    version: 1,
    id: 'rec-1',
    completedAt: 1_700_000_000_000,
    eventKind: 'single-race',
    division: 'mens',
    raceMakeup: 'team',
    difficulty: 'hard',
    courseKey: 'milano-classic',
    courseName: 'Milano Classic',
    distanceKm: 42,
    ascentMeters: 350,
    riderId: 'career-player-1',
    riderName: 'Alex Rider',
    riderTeam: 'Team Alpha',
    riderNationality: 'USA',
    riderJerseyColor: '#FFD700',
    fieldSize: 72,
    playerRank: 3,
    playerFinishTimeSec: 3600,
    playerDeltaText: '+0:02',
    winnerName: 'Rival One',
    winnerTeam: 'Team Beta',
    topFinishers: [],
    telemetry: {
      avgPowerWatts: 270,
      normalizedPowerWatts: 285,
      maxPowerWatts: 760,
      avgCadenceRpm: 92,
      maxCadenceRpm: 118,
      avgHeartRateBpm: 162,
      maxHeartRateBpm: 184,
      totalWorkKj: 970,
      aboveCpKj: 120,
      intensityFactor: 0.92,
      trainingStressScore: 78,
      avgSpeedKph: 42.0,
      totalAscentMeters: 350,
      userCpWattsAtRace: 310,
      sampleCount: 1800,
    },
    ...overrides,
  };
}

test('resolveCareerScheduleHistoryRecord prioritizes direct historyRecordId match', () => {
  const recA = makeHistoryRecord({ id: 'rec-a', completedAt: 1_700_000_000_000 });
  const recB = makeHistoryRecord({ id: 'rec-b', completedAt: 1_700_500_000_000 });
  const item = makeScheduleItem({ historyRecordId: 'rec-a' });

  const resolved = resolveCareerScheduleHistoryRecord({
    item,
    career: { playerRiderId: 'career-player-1', playerName: 'Alex Rider', currentTeam: 'Team Alpha' },
    records: [recB, recA],
  });
  assert.equal(resolved?.id, 'rec-a');
});

test('resolveCareerScheduleHistoryRecord matches legacy single-day saves by routeId or eventName and disambiguates rider', () => {
  const otherRiderRec = makeHistoryRecord({
    id: 'rec-other',
    riderId: 'other-id',
    riderName: 'Someone Else',
    completedAt: 1_700_900_000_000,
  });
  const playerOldRec = makeHistoryRecord({
    id: 'rec-player-old',
    courseKey: 'route-flanders',
    courseName: 'Tour of Flanders',
    riderId: 'career-player-1',
    riderName: 'Alex Rider',
    completedAt: 1_700_100_000_000,
  });
  const playerNewRec = makeHistoryRecord({
    id: 'rec-player-new',
    courseKey: 'route-flanders',
    courseName: 'Tour of Flanders',
    riderId: 'career-player-1',
    riderName: 'Alex Rider',
    completedAt: 1_700_500_000_000,
  });

  // Legacy item with NO historyRecordId and NO completedSummary
  const legacyItem = makeScheduleItem({
    eventId: 'ev-flanders',
    eventName: 'Tour of Flanders',
    routeId: 'route-flanders',
    stageCount: 1,
    historyRecordId: undefined,
    completedSummary: undefined,
  });

  const resolved = resolveCareerScheduleHistoryRecord({
    item: legacyItem,
    career: { playerRiderId: 'career-player-1', playerName: 'Alex Rider', currentTeam: 'Team Alpha' },
    records: [otherRiderRec, playerOldRec, playerNewRec],
  });
  assert.equal(resolved?.id, 'rec-player-new');
});

test('resolveCareerScheduleHistoryRecord prefers tour-overall over tour-stage for legacy multi-stage saves', () => {
  const stageRec = makeHistoryRecord({
    id: 'tour-st1',
    eventKind: 'tour-stage',
    tourName: 'Giro Test',
    courseKey: 'giro-st1',
    courseName: 'Stage 1',
    stageNumber: 1,
    totalStages: 3,
    completedAt: 1_700_300_000_000,
  });
  const overallRec = makeHistoryRecord({
    id: 'tour-overall',
    eventKind: 'tour-overall',
    tourName: 'Giro Test',
    courseKey: 'giro-test',
    courseName: 'Giro Test',
    totalStages: 3,
    completedAt: 1_700_400_000_000,
  });
  const legacyTourItem = makeScheduleItem({
    eventId: 'ev-giro',
    eventName: 'Giro Test',
    tourId: 'giro-test',
    stageCount: 3,
  });

  const resolved = resolveCareerScheduleHistoryRecord({
    item: legacyTourItem,
    career: { playerRiderId: 'career-player-1', playerName: 'Alex Rider', currentTeam: 'Team Alpha' },
    records: [stageRec, overallRec],
  });
  assert.equal(resolved?.id, 'tour-overall');
});

test('resolveCareerScheduleHistoryRecord skips upcoming and fast-simmed events and fallback summary works safely', () => {
  const rec = makeHistoryRecord({ id: 'rec-1' });
  const upcomingItem = makeScheduleItem({ status: 'upcoming' });
  const skippedItem = makeScheduleItem({ status: 'fast-simmed', playerDecision: 'skip' });

  assert.equal(
    resolveCareerScheduleHistoryRecord({
      item: upcomingItem,
      career: { playerRiderId: 'career-player-1', playerName: 'Alex Rider', currentTeam: 'Team Alpha' },
      records: [rec],
    }),
    null
  );
  assert.equal(
    resolveCareerScheduleHistoryRecord({
      item: skippedItem,
      career: { playerRiderId: 'career-player-1', playerName: 'Alex Rider', currentTeam: 'Team Alpha' },
      records: [rec],
    }),
    null
  );

  const fallback = getCareerScheduleFallbackSummary(skippedItem);
  assert.equal(fallback.isFastSimmed, true);
  assert.equal(fallback.isStageRace, false);
});

test('normalizeCareerSaveState keeps legacy saves valid and preserves new optional history fields', () => {
  const baseCareer: any = {
    version: 1,
    slotId: 'slot-1',
    playerRiderId: 'career-player-1',
    playerName: 'Alex Rider',
    nationality: 'USA',
    division: 'mens',
    seasonYear: 1,
    currentTeam: 'Team Alpha',
    currentTeamTier: 2,
    dsTrust: 70,
    reputation: 25,
    playerFatigue: 10,
    xpBank: 100,
    specificXpPools: {},
    trainingFocus: null,
    playerStats: {
      criticalPower: 300,
      wPrimeJoules: 20000,
      maxSprintPower: 1000,
      personalCda: 0.28,
      weightKg: 72,
    },
    activeJerseys: [],
    schedule: [
      makeScheduleItem({ eventId: 'legacy-ev' }),
      makeScheduleItem({
        eventId: 'new-ev',
        historyRecordId: 'rec-xyz',
        completedSummary: { completedAt: 1234, playerRank: 2, winnerName: 'Champ' },
      }),
    ],
    careerHistory: [],
    retired: false,
    updatedAt: 1_700_000_000_000,
  };

  const normalized = normalizeCareerSaveState(baseCareer);
  assert.equal(normalized.schedule.length, 2);
  assert.equal(normalized.schedule[0].historyRecordId, undefined);
  assert.equal(normalized.schedule[1].historyRecordId, 'rec-xyz');
  assert.equal(normalized.schedule[1].completedSummary?.playerRank, 2);
});
