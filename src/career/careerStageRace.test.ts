/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  abandonCareerStageRace,
  applyCareerStageOvernightRecovery,
  applyCareerStagePhysiologyToRider,
  createCareerActiveStageRace,
  isGrandTourRestDayAfterStage,
  settleCareerStageResult,
  syncCareerStageRaceSaveWithCareer,
} from './careerStageRace.ts';
import {
  EFFECTIVE_CDA_FLOOR,
  getEffectiveCda,
} from './careerProgression.ts';
import {
  createNewCareer,
  materializeWorldRoster,
  type CareerSaveState,
} from './careerState.ts';
import {
  CAREER_SLOTS_STORAGE_KEY,
  loadCareerSlots,
  saveCareerSlot,
} from './careerStorage.ts';
import { buildCareerSeasonSchedule } from './careerCalendarAndFastSim.ts';
import {
  createDsExecutionTracker,
  stepDsExecutionTracker,
} from './dsExecutionGrader.ts';
import {
  clearEphemeralRosterOverrides,
  getDefaultRosterForDivision,
  getRosterForDivision,
  setEphemeralRosterOverride,
} from '../game/roster.ts';
import {
  buildDefaultSeasonCalendar,
  computeEffectivePhysiologyForFatigue,
  computeSeasonCompetitionMultiplier,
  createNewSeasonSaveData,
} from '../game/season.ts';
import {
  buildMidStageSnapshot,
  createTourLockedRosterFromTeamSelection,
  getSortedGcStandings,
  instantiateStagePelotonFromRoster,
} from '../game/stageRace.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  computeCloudBundleRevisionHash,
  extractCareerSlotsFromBundle,
  type CloudSaveBundle,
} from '../game/cloudSync.ts';
import type { StorageLike } from '../game/appStorage.ts';
import type {
  RaceFinisher,
  StageRaceSaveData,
  StageRaceTeamSelection,
  TourStageResult,
} from '../game/types.ts';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

function buildTestCareerAndTour(stageCount: number) {
  const baseRoster = getDefaultRosterForDivision('mens');
  let career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Alex Mercer',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 179,
    weightKg: 68,
    baseRoster,
    startYear: 2026,
  });
  const liveRoster = materializeWorldRoster(baseRoster, career.worldRosterOverlay, career);
  const calendar = buildDefaultSeasonCalendar('mens');
  const schedule = buildCareerSeasonSchedule(career, liveRoster, calendar).map((item, idx) =>
    idx === 0
      ? { ...item, stageCount, reconBuffActive: true, nominated: true, inviteEligible: true }
      : item
  );
  const seasonState = createNewSeasonSaveData({
    slotIndex: 0,
    seasonName: '2026 Career Test',
    division: 'mens',
    userTeamName: career.currentTeam,
    difficulty: 'normal',
    calendar,
  });
  career = {
    ...career,
    dsTrust: 75,
    playerFatigue: 20,
    schedule,
    activeSeasonState: seasonState,
  };

  setEphemeralRosterOverride('mens', liveRoster);
  try {
    const teammates = liveRoster
      .filter((r) => r.team === career.currentTeam && r.id !== career.playerRiderId)
      .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    const orderedIds = [
      career.playerRiderId,
      ...teammates.slice(0, 3).map((r) => r.id),
    ];
    const tSel: StageRaceTeamSelection = {
      division: 'mens',
      teamName: career.currentTeam,
      playerRiderId: career.playerRiderId,
      riderIds: orderedIds,
      ridersPerTeam: orderedIds.length,
      leaderCount: 2,
      teamCount: 6,
      leaderTarget: 'gc',
      secondaryLeaderTarget: 'sprint',
      opponentMode: 'rival-match',
    };
    const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(
      tSel,
      'mens'
    );
    const comp = computeSeasonCompetitionMultiplier(lockedRoster);
    const stageRaceSave: StageRaceSaveData = {
      version: 1,
      division: 'mens',
      tourRunId: `test-tour-${stageCount}`,
      tour: {
        id: `test-tour-${stageCount}`,
        name: stageCount >= 8 ? 'Test Grand Tour' : 'Test 5-Stage Tour',
        description: 'Synthetic test tour',
        stages: Array.from({ length: stageCount }, (_, i) => ({
          id: `st-${i + 1}`,
          stageNumber: i + 1,
          name: `Stage ${i + 1}`,
          route: null,
        })),
      },
      currentStageIndex: 0,
      phase: 'between-stages',
      playerRiderId: career.playerRiderId,
      focusedRiderId: career.playerRiderId,
      teamSelection: tSel,
      difficulty: 'normal',
      lockedRoster,
      riderStats: initialStats,
      completedStages: [],
      updatedAt: Date.now(),
    };
    const activeStageRace = createCareerActiveStageRace({
      eventId: schedule[0].eventId,
      eventName: stageRaceSave.tour.name,
      totalStages: stageCount,
      assignedRole: 'leader',
      reconBuffActive: true,
      competitionMultiplier: comp.multiplier,
      preRaceRatingRank: 6,
      fieldSize: lockedRoster.length,
      expectedRank: 6,
      stageRaceSave,
    });
    const careerWithTour: CareerSaveState = {
      ...career,
      activeCareerStageRace: activeStageRace,
    };
    return {
      career: careerWithTour,
      activeStageRace,
      baseRoster,
      liveRoster,
      calendar,
    };
  } finally {
    clearEphemeralRosterOverrides();
  }
}

function makeStageResult(
  stageRaceSave: StageRaceSaveData,
  stageNumber: number,
  playerRank: number
): { stageResult: TourStageResult; nextSave: StageRaceSaveData } {
  const nonPlayer = stageRaceSave.lockedRoster.filter((r) => !r.isPlayer);
  const shift = (stageNumber * 3) % Math.max(1, nonPlayer.length);
  const ordered = [...nonPlayer.slice(shift), ...nonPlayer.slice(0, shift)];
  const playerDef = stageRaceSave.lockedRoster.find((r) => r.isPlayer);
  if (playerDef) {
    ordered.splice(Math.min(playerRank - 1, ordered.length), 0, playerDef);
  }
  const finishers: RaceFinisher[] = ordered.map((def, idx) => ({
    riderId: def.id,
    name: def.name,
    lastName: def.name.split(' ').slice(-1)[0] || def.name,
    team: def.team || 'WorldTour',
    nationality: def.nationality || 'USA',
    jerseyColor: def.jerseyColor,
    rank: idx + 1,
    finishTimeSec: 10000 + idx * 5,
    deltaSeconds: idx * 5,
    deltaText: idx === 0 ? '0:00' : `+0:${String(idx * 5).padStart(2, '0')}`,
    isPlayer: def.isPlayer,
  }));

  const nextRiderStats = { ...stageRaceSave.riderStats };
  finishers.forEach((fin) => {
    const prev = nextRiderStats[fin.riderId];
    if (!prev) return;
    nextRiderStats[fin.riderId] = {
      ...prev,
      stageTimeSumSec: prev.stageTimeSumSec + fin.finishTimeSec,
      netGcTimeSec: prev.netGcTimeSec + fin.finishTimeSec,
      sprintPoints: prev.sprintPoints + (fin.rank === 1 ? 25 : fin.rank === 2 ? 18 : 0),
      komPoints: prev.komPoints + (fin.rank === 1 ? 10 : fin.rank === 3 ? 6 : 0),
      stageRanks: [...prev.stageRanks, fin.rank],
    };
  });

  const stageResult: TourStageResult = {
    stageNumber,
    stageName: `Stage ${stageNumber}`,
    stageDistanceKm: 140,
    winnerId: finishers[0].riderId,
    winnerName: finishers[0].name,
    winnerTeam: finishers[0].team,
    finishers,
    bannerCrossings: [],
    playerRank,
    playerTimeSec: finishers.find((f) => f.isPlayer)?.finishTimeSec ?? 10000,
    playerDeltaText: '+0:00',
  };

  const nextSave: StageRaceSaveData = {
    ...stageRaceSave,
    riderStats: nextRiderStats,
    completedStages: [...stageRaceSave.completedStages, stageResult],
  };
  return { stageResult, nextSave };
}

function buildCompliantTracker() {
  let tracker = createDsExecutionTracker({
    role: 'leader',
    stageJob: 'win-stage',
    referenceCpWatts: 330,
    referenceMaxSprintWatts: 1050,
  });
  for (let i = 0; i < 60; i++) {
    tracker = stepDsExecutionTracker(
      tracker,
      {
        powerWatts: 320,
        distanceRemainingKm: 20 - i * 0.3,
        gapToProtectedLeaderMeters: 0,
        aheadOfProtectedLeader: false,
        protectedLeaderCracked: false,
        inBreakaway: false,
        draftEfficiency: 0.72,
      },
      10
    );
  }
  return tracker;
}

test('5-stage Career race lifecycle: overnight recovery, glycogen carry-over, XP accumulation, and finale settlement', () => {
  let { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(5);
  assert.ok(activeStageRace);
  assert.equal(career.schedule[0].reconBuffActive, true);

  const endingGlycogens = [45, 12.5, 40, 35, 30]; // Stage 2 <25% -> 90% carry-over; Stage 3 >=25% -> 100%
  const finishRanks = [1, 2, 1, 3, 1];
  let expectedAccumulatedXp = 0;
  let lastStageRaceSave = activeStageRace.stageRaceSave;

  console.log('\n[Career 5-Stage Lifecycle Trace]');
  for (let i = 0; i < 5; i++) {
    assert.ok(activeStageRace, `activeStageRace must exist before Stage ${i + 1}`);
    const { stageResult, nextSave } = makeStageResult(lastStageRaceSave, i + 1, finishRanks[i]);
    const settled = settleCareerStageResult({
      career,
      activeStageRace,
      trackerState: buildCompliantTracker(),
      outcome: {
        finishRank: finishRanks[i],
        fieldSize: activeStageRace.fieldSize,
        competitionMultiplier: activeStageRace.competitionMultiplier,
        preRaceRatingRank: activeStageRace.preRaceRatingRank,
        expectedRank: activeStageRace.expectedRank,
      },
      updatedStageRaceSave: nextSave,
      stageResult,
      playerEndingGlycogenPct: endingGlycogens[i],
      playerTotalWPrimeBurned: 12000,
      playerBaseWPrimeMax: career.playerStats.wPrimeJoules,
      liveRoster,
      baseRoster,
    });

    expectedAccumulatedXp += settled.stageDebrief.xpEarned;
    const gcOrder = getSortedGcStandings(Object.values(settled.updatedStageRaceSave.riderStats));
    const gcRank = gcOrder.findIndex((s) => s.isPlayer) + 1;

    console.log(
      `Stage ${i + 1} | EndGlyc ${endingGlycogens[i]}% | Fatigue ${settled.recovery.nextFatigue.toFixed(1)} | Recov ${settled.recovery.fatigueDelta} | NextGlyc ${settled.recovery.overnightGlycogenPct}% | StageXP +${settled.stageDebrief.xpEarned} | Trust ${settled.updatedCareer.dsTrust} | GC #${gcRank}`
    );

    if (i < 4) {
      assert.equal(settled.isFinalStage, false);
      assert.equal(settled.recovery.isRestDay, false);
      assert.equal(settled.recovery.fatigueDelta, -5);
      assert.ok(settled.activeStageRace);
      assert.equal(settled.activeStageRace.accumulatedXp, expectedAccumulatedXp);
      assert.equal(settled.activeStageRace.stageIndex, i + 1);
      if (i === 1) {
        // Stage 2 ended at 12.5% glycogen -> 0.80 + (0.125/0.25)*0.20 = 0.90 (90%)
        assert.equal(settled.recovery.overnightGlycogenPct, 90);
        const playerDef = settled.updatedStageRaceSave.lockedRoster.find((r) => r.isPlayer);
        assert.equal(playerDef?.startingGlycogenPct, 0.9);
      }
      if (i === 2) {
        assert.equal(settled.recovery.overnightGlycogenPct, 100);
      }
    } else {
      assert.equal(settled.isFinalStage, true);
      assert.equal(settled.activeStageRace, null);
      assert.ok(settled.finaleResult);
      assert.equal(settled.finaleResult.playerGcRank, 1);
      assert.equal(settled.finaleResult.wonGc, true);
      assert.equal(settled.finaleResult.wonSprintJersey, true);
      assert.equal(settled.finaleResult.wonKomJersey, true);
      assert.ok(settled.finaleResult.playerGcPoints > 0);
      console.log(`Tour Finale: ${settled.finaleResult.classificationSummary}`);
    }

    career = settled.updatedCareer;
    activeStageRace = settled.activeStageRace!;
    lastStageRaceSave = settled.updatedStageRaceSave;
  }

  assert.equal(career.activeCareerStageRace, null);
  assert.equal(career.schedule[0].status, 'completed');
  assert.equal(career.schedule[0].reconBuffActive, false);
  const pStanding = career.activeSeasonState?.riderStandings[career.playerRiderId];
  assert.ok(pStanding && pStanding.points > 0, 'player should hold GC/Sprint/KOM/Stage UCI points');
  assert.equal(pStanding?.gcWins, 1);
  assert.equal(pStanding?.sprintJerseys, 1);
  assert.equal(pStanding?.komJerseys, 1);
});

test('10-stage Grand Tour applies -15 fatigue recovery Rest Day strictly after Stage 5', () => {
  assert.equal(isGrandTourRestDayAfterStage(4, 10), false);
  assert.equal(isGrandTourRestDayAfterStage(5, 10), true);
  assert.equal(isGrandTourRestDayAfterStage(6, 10), false);
  assert.equal(isGrandTourRestDayAfterStage(5, 5), false);

  const rest = applyCareerStageOvernightRecovery(60, 10, true);
  assert.equal(rest.nextFatigue, 45);
  assert.equal(rest.fatigueDelta, -15);
  assert.equal(rest.overnightGlycogenPct, 100);
  assert.equal(rest.isRestDay, true);

  let { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(10);
  let lastSave = activeStageRace.stageRaceSave;

  for (let i = 0; i < 6; i++) {
    const { stageResult, nextSave } = makeStageResult(lastSave, i + 1, 5);
    const settled = settleCareerStageResult({
      career,
      activeStageRace,
      trackerState: buildCompliantTracker(),
      outcome: {
        finishRank: 5,
        fieldSize: activeStageRace.fieldSize,
        competitionMultiplier: activeStageRace.competitionMultiplier,
        preRaceRatingRank: activeStageRace.preRaceRatingRank,
        expectedRank: activeStageRace.expectedRank,
      },
      updatedStageRaceSave: nextSave,
      stageResult,
      playerEndingGlycogenPct: i === 4 ? 10 : 50,
      playerTotalWPrimeBurned: 15000,
      playerBaseWPrimeMax: career.playerStats.wPrimeJoules,
      liveRoster,
      baseRoster,
    });

    if (i === 3) {
      assert.equal(settled.recovery.isRestDay, false);
      assert.equal(settled.recovery.fatigueDelta, -5);
    } else if (i === 4) {
      assert.equal(settled.recovery.isRestDay, true);
      assert.equal(settled.recovery.fatigueDelta, -15);
      assert.equal(settled.recovery.overnightGlycogenPct, 100);
    } else if (i === 5) {
      assert.equal(settled.recovery.isRestDay, false);
      assert.equal(settled.recovery.fatigueDelta, -5);
    }

    career = settled.updatedCareer;
    activeStageRace = settled.activeStageRace!;
    lastSave = settled.updatedStageRaceSave;
  }
});

test('backward-compatible save/load with activeCareerStageRace omitted vs mid-tour Stage 3 of 5', () => {
  const storage = createMemoryStorage();
  const { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(5);

  // 1. Legacy Step 4 save (without activeCareerStageRace key)
  const legacyCareer: Record<string, unknown> = { ...career };
  delete legacyCareer.activeCareerStageRace;
  storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyCareer, null, null]));
  const loadedLegacy = loadCareerSlots(storage);
  assert.ok(loadedLegacy[0]);
  assert.equal(loadedLegacy[0].activeCareerStageRace, null);

  const legacyBundle: Pick<CloudSaveBundle, 'careerSlots'> = {
    careerSlots: [legacyCareer as unknown as CareerSaveState, null, null],
  };
  const extractedLegacy = extractCareerSlotsFromBundle(legacyBundle);
  assert.equal(extractedLegacy[0]?.activeCareerStageRace, null);

  // 2. Mid-tour Stage 3 of 5 persistence via careerStorage & cloudSync
  let curCareer = career;
  let curTour = activeStageRace;
  let curSave = activeStageRace.stageRaceSave;
  for (let i = 0; i < 2; i++) {
    const { stageResult, nextSave } = makeStageResult(curSave, i + 1, 3);
    const settled = settleCareerStageResult({
      career: curCareer,
      activeStageRace: curTour,
      trackerState: buildCompliantTracker(),
      outcome: {
        finishRank: 3,
        fieldSize: curTour.fieldSize,
        competitionMultiplier: curTour.competitionMultiplier,
        preRaceRatingRank: curTour.preRaceRatingRank,
        expectedRank: curTour.expectedRank,
      },
      updatedStageRaceSave: nextSave,
      stageResult,
      playerEndingGlycogenPct: i === 1 ? 10 : 60, // 0.8 + (0.1/0.25)*0.2 = 0.88 (88%)
      liveRoster,
      baseRoster,
    });
    curCareer = settled.updatedCareer;
    curTour = settled.activeStageRace!;
    curSave = settled.updatedStageRaceSave;
  }

  assert.equal(curTour.stageIndex, 2);
  assert.equal(curTour.stageDebriefs.length, 2);
  assert.equal(curTour.overnightGlycogenPct, 88);

  saveCareerSlot(0, curCareer, storage);
  const loadedMid = loadCareerSlots(storage);
  assert.equal(loadedMid[0]?.activeCareerStageRace?.stageIndex, 2);
  assert.equal(loadedMid[0]?.activeCareerStageRace?.stageDebriefs.length, 2);
  assert.equal(loadedMid[0]?.activeCareerStageRace?.overnightGlycogenPct, 88);

  const cloudBundle = collectLocalCloudSaveBundle(storage);
  const targetStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(cloudBundle, targetStorage);
  const restored = loadCareerSlots(targetStorage);
  assert.equal(restored[0]?.activeCareerStageRace?.stageIndex, 2);
  assert.equal(restored[0]?.activeCareerStageRace?.stageDebriefs.length, 2);
  assert.equal(restored[0]?.activeCareerStageRace?.overnightGlycogenPct, 88);
});

test('abandonCareerStageRace keeps banked stage XP, clears active tour, and fast-sims standings', () => {
  let { career, activeStageRace, baseRoster, liveRoster, calendar } = buildTestCareerAndTour(5);
  const { stageResult, nextSave } = makeStageResult(activeStageRace.stageRaceSave, 1, 2);
  const settled = settleCareerStageResult({
    career,
    activeStageRace,
    trackerState: buildCompliantTracker(),
    outcome: {
      finishRank: 2,
      fieldSize: activeStageRace.fieldSize,
      competitionMultiplier: activeStageRace.competitionMultiplier,
      preRaceRatingRank: activeStageRace.preRaceRatingRank,
      expectedRank: activeStageRace.expectedRank,
    },
    updatedStageRaceSave: nextSave,
    stageResult,
    playerEndingGlycogenPct: 50,
    liveRoster,
    baseRoster,
  });
  const xpAfterStage1 = settled.updatedCareer.xpBank;
  assert.ok(xpAfterStage1 > 0);

  const abandoned = abandonCareerStageRace({
    career: settled.updatedCareer,
    liveRoster,
    seasonCalendar: calendar,
  });
  assert.equal(abandoned.activeCareerStageRace, null);
  assert.equal(abandoned.schedule[0].status, 'fast-simmed');
  assert.equal(abandoned.schedule[0].reconBuffActive, false);
  assert.equal(abandoned.xpBank, xpAfterStage1);
  assert.ok(Object.keys(abandoned.activeSeasonState?.riderStandings ?? {}).length > 0);
});

test('setEphemeralRosterOverride and clearEphemeralRosterOverrides restore unmodified Men and Women base rosters', () => {
  clearEphemeralRosterOverrides();
  const baseMens = getRosterForDivision('mens').map((r) => ({ ...r }));
  const baseWomens = getRosterForDivision('womens').map((r) => ({ ...r }));
  assert.equal(baseMens.length, 595);
  assert.equal(baseWomens.length, 332);

  const agedMens = baseMens.slice(0, 50).map((r) => ({ ...r, age: (r.age ?? 25) + 5, criticalPower: r.criticalPower + 25 }));
  const agedWomens = baseWomens.slice(0, 40).map((r) => ({ ...r, age: (r.age ?? 25) + 4, criticalPower: r.criticalPower + 20 }));

  setEphemeralRosterOverride('mens', agedMens);
  setEphemeralRosterOverride('womens', agedWomens);
  assert.equal(getRosterForDivision('mens').length, 50);
  assert.equal(getRosterForDivision('womens').length, 40);
  assert.equal(getRosterForDivision('mens')[0].criticalPower, baseMens[0].criticalPower + 25);

  clearEphemeralRosterOverrides();
  const restoredMens = getRosterForDivision('mens');
  const restoredWomens = getRosterForDivision('womens');
  assert.equal(restoredMens.length, baseMens.length);
  assert.equal(restoredWomens.length, baseWomens.length);
  for (let i = 0; i < baseMens.length; i++) {
    assert.equal(restoredMens[i].id, baseMens[i].id);
    assert.equal(restoredMens[i].age, baseMens[i].age);
    assert.equal(restoredMens[i].criticalPower, baseMens[i].criticalPower);
  }
  for (let i = 0; i < baseWomens.length; i++) {
    assert.equal(restoredWomens[i].id, baseWomens[i].id);
    assert.equal(restoredWomens[i].age, baseWomens[i].age);
    assert.equal(restoredWomens[i].criticalPower, baseWomens[i].criticalPower);
  }
});

test('mid-tour resume re-hydrates ephemeral roster and syncs XP upgrades, World jersey, recon CdA buff, fatigue, and 90% glycogen into Stage 3 rider', () => {
  try {
    let { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(5);
    const originalBaseCp = career.playerStats.criticalPower;
    let curSave = activeStageRace.stageRaceSave;

    // Complete Stages 1 and 2, with Stage 2 ending at 12.5% glycogen -> 90% overnight carry-over
    const glycogens = [45, 12.5];
    for (let i = 0; i < 2; i++) {
      const { stageResult, nextSave } = makeStageResult(curSave, i + 1, 2);
      const settled = settleCareerStageResult({
        career,
        activeStageRace,
        trackerState: buildCompliantTracker(),
        outcome: {
          finishRank: 2,
          fieldSize: activeStageRace.fieldSize,
          competitionMultiplier: activeStageRace.competitionMultiplier,
          preRaceRatingRank: activeStageRace.preRaceRatingRank,
          expectedRank: activeStageRace.expectedRank,
        },
        updatedStageRaceSave: nextSave,
        stageResult,
        playerEndingGlycogenPct: glycogens[i],
        playerTotalWPrimeBurned: 12000,
        playerBaseWPrimeMax: career.playerStats.wPrimeJoules,
        liveRoster,
        baseRoster,
      });
      career = settled.updatedCareer;
      activeStageRace = settled.activeStageRace!;
      curSave = settled.updatedStageRaceSave;
    }

    assert.equal(activeStageRace.stageIndex, 2);
    assert.equal(activeStageRace.overnightGlycogenPct, 90);

    // Simulate full page reload / exitCareerContext clearing overrides
    clearEphemeralRosterOverrides();

    // Spend mid-tour XP upgrade (+10W CP) and hold World Champion jersey while reconBuffActive is still true
    const upgradedCareer: CareerSaveState = {
      ...career,
      playerStats: {
        ...career.playerStats,
        criticalPower: originalBaseCp + 10,
      },
      activeJerseys: [
        {
          type: 'world',
          nationality: career.nationality,
          earnedSeasonYear: career.seasonYear - 1,
          expiresAfterSeasonYear: career.seasonYear,
        },
      ],
      activeCareerStageRace: {
        ...activeStageRace,
        reconBuffActive: true,
      },
    };
    const activeTour = upgradedCareer.activeCareerStageRace!;
    const expectedBaseCda = Math.max(
      EFFECTIVE_CDA_FLOOR,
      Number((getEffectiveCda(upgradedCareer.playerStats) - 0.002).toFixed(4))
    );
    const expectedEff = computeEffectivePhysiologyForFatigue({
      baseCP: originalBaseCp + 10,
      baseWPrimeMax: upgradedCareer.playerStats.wPrimeJoules,
      baseSprintPower: upgradedCareer.playerStats.maxSprintPower,
      fatigue: upgradedCareer.playerFatigue,
      startingGlycogenPct: 0.9,
    });

    // Re-hydrate ephemeral roster (as handleResumeCareerStageRace / launchTourStage do)
    const effectiveCareer: CareerSaveState = {
      ...upgradedCareer,
      playerStats: {
        ...upgradedCareer.playerStats,
        personalCda: Math.max(0.245, upgradedCareer.playerStats.personalCda - 0.002),
      },
    };
    const rehydratedRoster = materializeWorldRoster(
      baseRoster,
      effectiveCareer.worldRosterOverlay,
      effectiveCareer
    );
    setEphemeralRosterOverride('mens', rehydratedRoster);

    const syncedSave = syncCareerStageRaceSaveWithCareer(upgradedCareer, activeTour);
    const syncedPlayerDef = syncedSave.lockedRoster.find((r) => r.isPlayer);
    assert.ok(syncedPlayerDef);
    assert.equal(syncedPlayerDef.baseCriticalPower, originalBaseCp + 10);
    assert.equal(syncedPlayerDef.criticalPower, expectedEff.effectiveCP);
    assert.equal(syncedPlayerDef.startingGlycogenPct, 0.9);
    assert.equal(syncedPlayerDef.seasonFatigue, upgradedCareer.playerFatigue);
    assert.equal(syncedPlayerDef.cdaBase, expectedBaseCda);
    assert.equal(syncedPlayerDef.accentColor, '#FFD700');

    // Instantiate Stage 3 peloton and enforce live RiderState physiology
    const stage3Riders = instantiateStagePelotonFromRoster(
      syncedSave.lockedRoster,
      syncedSave.riderStats,
      syncedSave.focusedRiderId,
      syncedSave.completedStages.length
    );
    const livePlayer = stage3Riders.find((r) => r.isPlayer)!;
    assert.ok(livePlayer);
    applyCareerStagePhysiologyToRider(livePlayer, upgradedCareer, activeTour);

    assert.equal(livePlayer.glycogenPercent, 90);
    assert.equal(livePlayer.startingGlycogenPct, 0.9);
    assert.equal(livePlayer.seasonFatigue, upgradedCareer.playerFatigue);
    assert.equal(livePlayer.baseCriticalPower, originalBaseCp + 10);
    assert.equal(livePlayer.criticalPower, expectedEff.effectiveCP);
    assert.equal(livePlayer.cdaBase, expectedBaseCda);
    assert.equal(livePlayer.accentColor, '#FFD700');
  } finally {
    clearEphemeralRosterOverrides();
  }
});

test('mid-stage activeCareerStageRace snapshot and midStageDsTrackerState round-trip through storage & cloudSync and clear on settle', () => {
  const storage = createMemoryStorage();
  const { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(5);

  const stageRiders = instantiateStagePelotonFromRoster(
    activeStageRace.stageRaceSave.lockedRoster,
    activeStageRace.stageRaceSave.riderStats,
    activeStageRace.stageRaceSave.focusedRiderId,
    0
  );
  const playerIdx = stageRiders.findIndex((r) => r.isPlayer);
  assert.ok(playerIdx >= 0);
  stageRiders[playerIdx].distance = 14250; // 14.25 km into Stage 1
  // Keep rider[0] updated as well for hash mid-distance check
  stageRiders[0].distance = 14250;

  const midSnapshot = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 1180,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: activeStageRace.stageRaceSave.tour.stages[0].route?.sectors[0]?.id ?? 's1',
    tacticalStatusText: 'Holding tempo in front group',
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: stageRiders,
  });

  let midTracker = buildCompliantTracker();
  midTracker = stepDsExecutionTracker(
    midTracker,
    {
      powerWatts: 340,
      distanceRemainingKm: 20,
      wPrimeFraction: 0.65,
      draftEfficiency: 0.85,
      activeTeamOrder: 'sit-in',
      gapToProtectedLeaderMeters: 2.0,
      protectedLeaderActive: true,
    },
    12
  );

  const midTourSave: StageRaceSaveData = {
    ...activeStageRace.stageRaceSave,
    phase: 'mid-stage',
    midStageSnapshot: midSnapshot,
    updatedAt: 222222,
  };
  const midActiveTour = {
    ...activeStageRace,
    stageRaceSave: midTourSave,
    midStageDsTrackerState: midTracker,
  };

  // Baseline hash before mid-stage save
  saveCareerSlot(0, { ...career, activeCareerStageRace: activeStageRace }, storage);
  const baseHash = computeCloudBundleRevisionHash(collectLocalCloudSaveBundle(storage));

  // Save mid-stage state
  saveCareerSlot(0, { ...career, activeCareerStageRace: midActiveTour }, storage);
  const loaded = loadCareerSlots(storage)[0]!;
  assert.equal(loaded.activeCareerStageRace?.stageRaceSave.phase, 'mid-stage');
  assert.equal(
    loaded.activeCareerStageRace?.stageRaceSave.midStageSnapshot?.riders[0].distance,
    14250
  );
  assert.deepEqual(loaded.activeCareerStageRace?.midStageDsTrackerState, midTracker);

  // CloudSync round-trip & hash difference
  const midBundle = collectLocalCloudSaveBundle(storage);
  assert.notEqual(computeCloudBundleRevisionHash(midBundle), baseHash);
  const targetStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(midBundle, targetStorage);
  const restored = loadCareerSlots(targetStorage)[0]!;
  assert.equal(restored.activeCareerStageRace?.stageRaceSave.phase, 'mid-stage');
  assert.deepEqual(restored.activeCareerStageRace?.midStageDsTrackerState, midTracker);

  // Settling Stage 1 clears both midStageSnapshot and midStageDsTrackerState and advances to Stage 2
  const { stageResult, nextSave } = makeStageResult(restored.activeCareerStageRace!.stageRaceSave, 1, 2);
  const settled = settleCareerStageResult({
    career: restored,
    activeStageRace: restored.activeCareerStageRace!,
    trackerState: restored.activeCareerStageRace!.midStageDsTrackerState!,
    outcome: {
      finishRank: 2,
      fieldSize: activeStageRace.fieldSize,
      competitionMultiplier: activeStageRace.competitionMultiplier,
      preRaceRatingRank: activeStageRace.preRaceRatingRank,
      expectedRank: activeStageRace.expectedRank,
    },
    updatedStageRaceSave: nextSave,
    stageResult,
    playerEndingGlycogenPct: 68,
    liveRoster,
    baseRoster,
  });

  assert.equal(settled.activeStageRace?.stageIndex, 1);
  assert.equal(settled.activeStageRace?.stageRaceSave.phase, 'between-stages');
  assert.equal(settled.activeStageRace?.stageRaceSave.midStageSnapshot, undefined);
  assert.equal(settled.activeStageRace?.midStageDsTrackerState, null);
});

test('settleCareerStageResult credits Focus Synergy via applyCareerXpPayout and spills to xpBank when focus stat is maxed', () => {
  const { career, activeStageRace, baseRoster, liveRoster } = buildTestCareerAndTour(5);
  const tracker = createDsExecutionTracker({
    role: 'leader',
    stageJob: 'win-stage',
    referenceCpWatts: career.playerStats.criticalPower,
  });

  // Case 1: Active non-maxed focus stat receives +15% Focus Synergy into specificXpPools
  const { stageResult, nextSave } = makeStageResult(activeStageRace.stageRaceSave, 1, 2);
  const nonMaxedRes = settleCareerStageResult({
    career: { ...career, trainingFocus: 'wPrimeJoules' },
    activeStageRace,
    trackerState: tracker,
    outcome: {
      finishRank: 2,
      fieldSize: activeStageRace.fieldSize,
      competitionMultiplier: activeStageRace.competitionMultiplier,
      preRaceRatingRank: activeStageRace.preRaceRatingRank,
      expectedRank: activeStageRace.expectedRank,
    },
    updatedStageRaceSave: nextSave,
    stageResult,
    playerEndingGlycogenPct: 75,
    trainingFocus: 'wPrimeJoules',
    liveRoster,
    baseRoster,
  });
  assert.ok(nonMaxedRes.payout.creditedFocusXp > 0);
  assert.equal(nonMaxedRes.payout.focusSpilledToFlex, false);
  assert.equal(
    nonMaxedRes.updatedCareer.specificXpPools.wPrimeJoules,
    nonMaxedRes.payout.creditedFocusXp +
      (nonMaxedRes.graded.raceReward.targetStat === 'wPrimeJoules'
        ? nonMaxedRes.graded.raceReward.specificXp
        : 0)
  );
  assert.equal(nonMaxedRes.stageDebrief.xpEarned, nonMaxedRes.graded.raceReward.grandTotalXp);

  // Case 2: Maxed personalCda spills Focus Synergy bonus cleanly into xpBank
  const maxedCareer: CareerSaveState = {
    ...career,
    trainingFocus: 'personalCda',
    playerStats: {
      ...career.playerStats,
      personalCda: 0.258,
    },
  };
  const spilledRes = settleCareerStageResult({
    career: maxedCareer,
    activeStageRace,
    trackerState: tracker,
    outcome: {
      finishRank: 2,
      fieldSize: activeStageRace.fieldSize,
      competitionMultiplier: activeStageRace.competitionMultiplier,
      preRaceRatingRank: activeStageRace.preRaceRatingRank,
      expectedRank: activeStageRace.expectedRank,
    },
    updatedStageRaceSave: nextSave,
    stageResult,
    playerEndingGlycogenPct: 75,
    trainingFocus: 'personalCda',
    liveRoster,
    baseRoster,
  });
  assert.ok(spilledRes.payout.creditedFocusXp > 0);
  assert.equal(spilledRes.payout.focusSpilledToFlex, true);
  assert.equal(
    spilledRes.updatedCareer.xpBank,
    maxedCareer.xpBank + spilledRes.graded.raceReward.flexXp + spilledRes.payout.creditedFocusXp
  );
  assert.equal(spilledRes.stageDebrief.focusSpilledToFlex, true);
});

