/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveReconRaceSquadRiderIds,
  sampleReconSweetSpotAtTime,
} from './reconWorkout.ts';
import {
  RECON_BUFF_MIN_IN_ZONE_RATIO,
  RECON_BUFF_MIN_MINUTES,
  createTrainingTrackerState,
  finalizeTrainingSession,
  stepTrainingTracker,
} from './trainingDisciplineTracker.ts';
import {
  CAREER_SLOTS_STORAGE_KEY,
  loadCareerSlots,
  saveCareerSlot,
} from './careerStorage.ts';
import { createNewCareer, type CareerSaveState } from './careerState.ts';
import type { StorageLike } from '../game/appStorage.ts';
import { PRO_ROSTER } from '../game/rosterData.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test('sampleReconSweetSpotAtTime follows 5m ramp 50%->70% CP then repeating 3m 88% / 3m 70%', () => {
  const cp = 300;

  const t0 = sampleReconSweetSpotAtTime(0, cp);
  assert.equal(t0.phaseId, 'warmup_ramp');
  assert.equal(t0.label, 'WARMUP RAMP');
  assert.equal(t0.targetPctCp, 0.5);
  assert.equal(t0.targetWatts, 150);
  assert.equal(t0.phaseRemainingSec, 300);
  assert.equal(t0.cycleNumber, 0);
  assert.equal(t0.isWarmup, true);

  const t150 = sampleReconSweetSpotAtTime(150, cp);
  assert.equal(t150.phaseId, 'warmup_ramp');
  assert.equal(t150.targetPctCp, 0.6);
  assert.equal(t150.targetWatts, 180);
  assert.equal(t150.phaseRemainingSec, 150);
  assert.equal(t150.nextLabel, 'SWEET SPOT');
  assert.equal(t150.nextPctCp, 0.88);

  const t300 = sampleReconSweetSpotAtTime(300, cp);
  assert.equal(t300.phaseId, 'sweet_spot');
  assert.equal(t300.label, 'SWEET SPOT');
  assert.equal(t300.targetPctCp, 0.88);
  assert.equal(t300.targetWatts, 264);
  assert.equal(t300.phaseRemainingSec, 180);
  assert.equal(t300.cycleNumber, 1);
  assert.equal(t300.nextLabel, 'TEMPO');
  assert.equal(t300.nextPctCp, 0.7);
  assert.equal(t300.isWarmup, false);

  const t480 = sampleReconSweetSpotAtTime(480, cp);
  assert.equal(t480.phaseId, 'tempo');
  assert.equal(t480.label, 'TEMPO');
  assert.equal(t480.targetPctCp, 0.7);
  assert.equal(t480.targetWatts, 210);
  assert.equal(t480.phaseRemainingSec, 180);
  assert.equal(t480.cycleNumber, 1);
  assert.equal(t480.nextLabel, 'SWEET SPOT');
  assert.equal(t480.nextPctCp, 0.88);

  const t660 = sampleReconSweetSpotAtTime(660, cp);
  assert.equal(t660.phaseId, 'sweet_spot');
  assert.equal(t660.targetWatts, 264);
  assert.equal(t660.cycleNumber, 2);

  // Open-ended at 90 minutes (5400s): 5100s post-warmup = 14 full 360s cycles + 60s into cycle 15
  const t5400 = sampleReconSweetSpotAtTime(5400, cp);
  assert.equal(t5400.phaseId, 'sweet_spot');
  assert.equal(t5400.cycleNumber, 15);
  assert.equal(t5400.targetWatts, 264);
  assert.equal(t5400.phaseElapsedSec, 60);
  assert.equal(t5400.phaseRemainingSec, 120);
});

test('resolveReconRaceSquadRiderIds matches the exact race lineup across event types', () => {
  // 1. Saved mid-race lockedRoster takes precedence and filters strictly to player's team
  const midRaceSquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'season',
    isStageRace: false,
    savedLockedRoster: [
      { id: 'player', team: 'Team Alpha', isPlayer: true },
      { id: 'alpha-1', proId: 'pro-a1', team: 'Team Alpha' },
      { id: 'alpha-2', proId: 'pro-a2', team: 'Team Alpha' },
      { id: 'beta-1', proId: 'pro-b1', team: 'Team Beta' },
    ],
    rankedDayTeammateIds: ['other-1', 'other-2', 'other-3'],
  });
  assert.deepEqual(midRaceSquad, ['player', 'pro-a1', 'pro-a2']);

  // 2. Active stage race lockedRoster matches the stage race squad
  const stageSquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'season',
    isStageRace: true,
    savedLockedRoster: [
      { id: 'player', team: 'Team Alpha', isPlayer: true },
      { id: 'st-1', proId: 'pro-s1', team: 'Team Alpha' },
      { id: 'st-2', proId: 'pro-s2', team: 'Team Alpha' },
      { id: 'st-3', proId: 'pro-s3', team: 'Team Alpha' },
      { id: 'st-4', proId: 'pro-s4', team: 'Team Alpha' },
      { id: 'opp-1', proId: 'pro-opp', team: 'Team Omega' },
    ],
  });
  assert.deepEqual(stageSquad, ['player', 'pro-s1', 'pro-s2', 'pro-s3', 'pro-s4']);

  // 3. Nationals are always ridden solo (even with locked roster or teammate lists)
  const nationalsSquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'nationals',
    isStageRace: false,
    savedLockedRoster: [
      { id: 'player', team: 'Team Alpha', isPlayer: true },
      { id: 'alpha-1', team: 'Team Alpha' },
    ],
    rankedDayTeammateIds: ['other-1', 'other-2'],
  });
  assert.deepEqual(nationalsSquad, ['player']);

  // 4. Worlds use the national team squad with player first and deduplicated
  const worldsSquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'worlds',
    isStageRace: false,
    worldSquadRiderIds: ['nat-1', 'player', 'nat-2', 'nat-1', 'nat-3'],
  });
  assert.deepEqual(worldsSquad, ['player', 'nat-1', 'nat-2', 'nat-3']);

  // 5. Multi-stage tour sizes to tourSquadSize (including player)
  const tourSquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'season',
    isStageRace: true,
    tourSquadSize: 5,
    rankedTourTeammateIds: ['t1', 't2', 't3', 't4', 't5', 't6'],
  });
  assert.deepEqual(tourSquad, ['player', 't1', 't2', 't3', 't4']);

  // 6. Single-day race defaults to top 3 teammates (4-rider squad)
  const daySquad = resolveReconRaceSquadRiderIds({
    playerRiderId: 'player',
    playerTeam: 'Team Alpha',
    eventKind: 'season',
    isStageRace: false,
    rankedDayTeammateIds: ['d1', 'd2', 'd3', 'd4', 'd5'],
  });
  assert.deepEqual(daySquad, ['player', 'd1', 'd2', 'd3']);
});

test('Recon Bot ERG sweet spot session banks CdA buff at 15m with zero fatigue and preserves legacy Career saves', () => {
  const cp = 300;
  let tracker = createTrainingTrackerState({
    type: 'recon',
    referenceCpWatts: cp,
    goalMode: 'bot_erg',
  });

  // Simulate 16 minutes riding exactly at the automated sweet spot target watts
  for (let sec = 0; sec < 16 * 60; sec++) {
    const sample = sampleReconSweetSpotAtTime(sec, cp);
    tracker = stepTrainingTracker(
      tracker,
      {
        powerWatts: sample.targetWatts,
        isOnFront: false,
        isDrafting: false,
        draftEfficiency: 0,
        gapToGroupMeters: 0,
        stepId: sample.stepId,
        activeIntervalTarget: {
          minPctCp: sample.minPctCp,
          maxPctCp: sample.maxPctCp,
        },
      },
      1
    );
  }

  const finalized = finalizeTrainingSession(tracker, {
    sessionsAlreadyInBlock: 0,
    rodeWithTeamLeader: false,
  });
  assert.ok(finalized.metrics.activeMinutes >= RECON_BUFF_MIN_MINUTES);
  assert.ok(finalized.metrics.inZoneRatio >= RECON_BUFF_MIN_IN_ZONE_RATIO);
  assert.equal(finalized.reconBuffEarned, true);

  const reward = finalized.reward;
  assert.equal(reward.fatigueDelta, 0);
  assert.ok(reward.totalXp > 0);

  // Backwards compatibility: load a legacy Career save missing optional mid-race / stage-race / uciCategory fields
  const baseCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Legacy Rider',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'continental_neopro',
    heightCm: 179,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  const legacyRaw = JSON.parse(JSON.stringify(baseCareer)) as Record<string, unknown>;
  delete legacyRaw.activeCareerMidRace;
  delete legacyRaw.activeCareerStageRace;
  legacyRaw.schedule = [
    {
      eventId: 'legacy-classic-1',
      eventName: 'Legacy Spring Classic',
      eventType: 'classic',
      kind: 'season',
      stageCount: 1,
      status: 'upcoming',
      assignedRole: 'domestique',
      competitionMultiplier: 1,
      inviteEligible: true,
      nominated: true,
      reconBuffActive: false,
      completedTrainingSessions: 0,
    },
  ];

  const storage = createMemoryStorage();
  storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyRaw, null, null]));

  const loadedSlots = loadCareerSlots(storage);
  const loaded = loadedSlots[0];
  assert.ok(loaded, 'Legacy career save should load cleanly');
  assert.equal(loaded.playerName, 'Legacy Rider');
  assert.equal(loaded.activeCareerMidRace, null);
  assert.equal(loaded.activeCareerStageRace, null);

  // Apply Recon reward & CdA buff to legacy save without adding fatigue
  const targetEventId = loaded.schedule[0].eventId;
  const updated: CareerSaveState = {
    ...loaded,
    xpBank: loaded.xpBank + reward.flexXp,
    playerFatigue: Math.max(0, loaded.playerFatigue + reward.fatigueDelta),
    schedule: loaded.schedule.map((ev) =>
      ev.eventId === targetEventId
        ? { ...ev, reconBuffActive: ev.reconBuffActive || finalized.reconBuffEarned }
        : ev
    ),
  };

  saveCareerSlot(0, updated, storage);
  const reloaded = loadCareerSlots(storage)[0];
  assert.ok(reloaded);
  assert.equal(reloaded.playerFatigue, loaded.playerFatigue);
  assert.equal(reloaded.xpBank, loaded.xpBank + reward.flexXp);
  assert.equal(reloaded.schedule[0].reconBuffActive, true);
  assert.equal(reloaded.schedule.length, loaded.schedule.length);
});
