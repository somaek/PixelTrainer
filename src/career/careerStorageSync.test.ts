/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAREER_SLOTS_STORAGE_KEY,
  countActiveCareerSlots,
  deleteCareerSlot,
  getCareerSlotSummary,
  loadCareerSlots,
  saveCareerSlot,
} from './careerStorage.ts';
import { createNewCareer, type CareerActiveMidRaceState, type CareerSaveState } from './careerState.ts';
import { createDsExecutionTracker, stepDsExecutionTracker } from './dsExecutionGrader.ts';
import { acceptContractOffer } from './contractEngine.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  computeCloudBundleRevisionHash,
  extractCareerSlotsFromBundle,
  mergeCloudSaveBundles,
  summarizeCloudSaveBundle,
  type CloudSaveBundle,
} from '../game/cloudSync.ts';
import { buildDefaultSeasonCalendar } from '../game/season.ts';
import { buildMidStageSnapshot } from '../game/stageRace.ts';
import { buildLockedRosterFromRiders, type SavedSingleRideData } from '../game/savedEvents.ts';
import { createPeloton } from '../game/roster.ts';
import type { StorageLike } from '../game/appStorage.ts';
import { PRO_ROSTER } from '../game/rosterData.ts';
import { WOMENS_PRO_ROSTER } from '../game/womensRosterData.ts';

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

test('3-slot Career storage isolates slots, preserves full state round-trip, and computes summaries', () => {
  const storage = createMemoryStorage();

  const initial = loadCareerSlots(storage);
  assert.deepEqual(initial, [null, null, null]);
  assert.equal(countActiveCareerSlots(initial), 0);

  const menCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Alex Mercer',
    nationality: 'USA',
    phenotype: 'Climber',
    originTier: 'continental_neopro',
    heightCm: 178,
    weightKg: 66,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const enrichedMen = {
    ...menCareer,
    xpBank: 420,
    specificXpPools: {
      ...menCareer.specificXpPools,
      criticalPower: 185,
      wPrimeJoules: 90,
    },
    activeJerseys: [
      {
        type: 'national' as const,
        nationality: 'USA',
        earnedSeasonYear: 2026,
        expiresAfterSeasonYear: 2027,
      },
    ],
    worldRosterOverlay: {
      seasonYear: 2026,
      deltas: { [PRO_ROSTER[0].id]: { age: PRO_ROSTER[0].age + 1 } },
      regens: [],
    },
  };

  const womenCareer = createNewCareer({
    slotId: 'career-slot-2',
    division: 'women',
    playerName: 'Lotte Van Dijk',
    nationality: 'NED',
    phenotype: 'Puncheur',
    originTier: 'worldtour_prospect',
    heightCm: 168,
    weightKg: 57,
    baseRoster: WOMENS_PRO_ROSTER,
    startYear: 2026,
  });

  saveCareerSlot(0, enrichedMen, storage);
  saveCareerSlot(2, womenCareer, storage);

  const loaded = loadCareerSlots(storage);
  assert.equal(countActiveCareerSlots(loaded), 2);
  assert.equal(loaded[1], null);
  assert.equal(loaded[0]?.playerName, 'Alex Mercer');
  assert.equal(loaded[0]?.xpBank, 420);
  assert.equal(loaded[0]?.specificXpPools.criticalPower, 185);
  assert.equal(loaded[0]?.activeJerseys.length, 1);
  assert.equal(loaded[0]?.activeJerseys[0].type, 'national');
  assert.deepEqual(loaded[0]?.worldRosterOverlay, {
    seasonYear: enrichedMen.seasonYear,
    deltas: {},
    regens: [],
  });

  assert.equal(loaded[2]?.playerName, 'Lotte Van Dijk');
  assert.equal(loaded[2]?.division, 'women');
  assert.deepEqual(loaded[2]?.worldRosterOverlay, {
    seasonYear: womenCareer.seasonYear,
    deltas: {},
    regens: [],
  });

  const summary = getCareerSlotSummary(loaded[0]!, 0);
  assert.equal(summary.slotIndex, 0);
  assert.equal(summary.playerName, 'Alex Mercer');
  assert.equal(summary.division, 'men');
  assert.equal(summary.seasonYear, 2026);
  assert.equal(summary.dsTrust, 15);
  assert.equal(summary.retired, false);

  // Deleting slot 0 leaves slot 2 untouched
  const afterDelete = deleteCareerSlot(0, storage);
  assert.equal(afterDelete[0], null);
  assert.equal(afterDelete[2]?.playerName, 'Lotte Van Dijk');
  assert.equal(countActiveCareerSlots(afterDelete), 1);
});

test('cloudSync round-trips careerSlots and gracefully hydrates legacy bundles without careerSlots', () => {
  const sourceStorage = createMemoryStorage();
  const targetStorage = createMemoryStorage();

  const careerA = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Cloud Rider',
    nationality: 'BEL',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 180,
    weightKg: 70,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  saveCareerSlot(0, { ...careerA, xpBank: 300, updatedAt: 1000 }, sourceStorage);

  // Collect & summarize
  const bundle = collectLocalCloudSaveBundle(sourceStorage);
  assert.ok(Array.isArray(bundle.careerSlots));
  assert.equal(bundle.careerSlots[0]?.playerName, 'Cloud Rider');

  const summary = summarizeCloudSaveBundle(bundle);
  assert.equal(summary.activeCareersCount, 1);
  assert.equal(summary.isEmpty, false);

  // Apply to clean storage
  applyCloudSaveBundleToLocalStorage(bundle, targetStorage);
  const restored = loadCareerSlots(targetStorage);
  assert.equal(restored[0]?.playerName, 'Cloud Rider');
  assert.equal(restored[0]?.xpBank, 300);

  // Legacy cloud bundle predating Career Mode (no careerSlots key)
  const legacyBundle: CloudSaveBundle = { ...bundle };
  delete legacyBundle.careerSlots;

  const extractedLegacy = extractCareerSlotsFromBundle(legacyBundle);
  assert.deepEqual(extractedLegacy, [null, null, null]);

  const legacySummary = summarizeCloudSaveBundle(legacyBundle);
  assert.equal(legacySummary.activeCareersCount, 0);

  // Applying legacy bundle onto empty storage initializes gracefully without throwing
  const emptyStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(legacyBundle, emptyStorage);
  assert.deepEqual(loadCareerSlots(emptyStorage), [null, null, null]);
  assert.ok(emptyStorage.getItem(CAREER_SLOTS_STORAGE_KEY));

  // Applying legacy bundle onto storage with an existing local career does not wipe it
  applyCloudSaveBundleToLocalStorage(legacyBundle, targetStorage);
  assert.equal(loadCareerSlots(targetStorage)[0]?.playerName, 'Cloud Rider');

  // Merge picks newer updatedAt per slot index
  const olderRemote: CloudSaveBundle = {
    ...bundle,
    careerSlots: [{ ...careerA, xpBank: 100, updatedAt: 500 }, null, null],
  };
  const newerLocal: CloudSaveBundle = {
    ...bundle,
    careerSlots: [{ ...careerA, xpBank: 650, updatedAt: 2000 }, null, null],
  };
  const merged = mergeCloudSaveBundles(newerLocal, olderRemote);
  assert.equal(merged.careerSlots?.[0]?.xpBank, 650);
});

test('1-day activeCareerMidRace and DsExecutionTrackerState round-trip verbatim through storage & cloudSync and clear on contract accept', () => {
  const storage = createMemoryStorage();
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Mid Race Tester',
    nationality: 'BEL',
    phenotype: 'Puncheur',
    originTier: 'worldtour_prospect',
    heightCm: 179,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  // Build realistic mid-race peloton snapshot from a real Season calendar route
  const calendar = buildDefaultSeasonCalendar('mens');
  const classicEvent = calendar.find((e) => e.route) ?? calendar[0];
  const route = classicEvent.route!;
  const riders = createPeloton(PRO_ROSTER[0].id, 'mens');
  riders[0].distance = 18400; // 18.4 km done
  riders[0].wPrimeBal = riders[0].wPrimeMax * 0.62;
  riders[0].glycogenPercent = 74;

  const snapshot = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 1520,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: route.sectors[0]?.id ?? 's1',
    tacticalStatusText: 'Protecting leader in crosswind',
    feedStationsMeters: [],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders,
  });

  const raceSnapshot: SavedSingleRideData = {
    version: 1,
    id: 'career-mid-0-season-0',
    kind: 'single-race',
    division: 'mens',
    makeup: 'team',
    difficulty: 'normal',
    playerRiderId: riders[0].id,
    playerName: career.playerName,
    teamName: career.currentTeam,
    route,
    lockedRoster: buildLockedRosterFromRiders(riders),
    snapshot,
    updatedAt: 123456,
  };

  // Populate DsExecutionTrackerState with non-zero compliance and freeRoleUnlocked
  let dsTracker = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: career.playerStats.criticalPower,
    referenceMaxSprintWatts: career.playerStats.maxSprintPower,
  });
  // 20s compliant shielding
  for (let i = 0; i < 20; i++) {
    dsTracker = stepDsExecutionTracker(
      dsTracker,
      {
        powerWatts: Math.round(career.playerStats.criticalPower * 0.85),
        distanceRemainingKm: 25,
        wPrimeFraction: 0.78,
        draftEfficiency: 0.72,
        activeTeamOrder: 'sit-in',
        gapToProtectedLeaderMeters: 3.5,
        protectedLeaderActive: true,
      },
      1
    );
  }
  // 35s off front ignoring sit-in order -> lowers compliance smoothly without rogue flag
  for (let i = 0; i < 35; i++) {
    dsTracker = stepDsExecutionTracker(
      dsTracker,
      {
        powerWatts: Math.round(career.playerStats.criticalPower * 1.18),
        distanceRemainingKm: 18,
        wPrimeFraction: 0.48,
        isAttackingOrOffFront: true,
        activeTeamOrder: 'sit-in',
        gapToProtectedLeaderMeters: 80,
        protectedLeaderActive: true,
      },
      1
    );
  }
  // Leader cracks late -> freeRoleUnlocked = true
  dsTracker = stepDsExecutionTracker(
    dsTracker,
    {
      powerWatts: Math.round(career.playerStats.criticalPower * 1.05),
      distanceRemainingKm: 10,
      wPrimeFraction: 0.42,
      protectedLeaderActive: true,
      protectedLeaderCracked: true,
    },
    1
  );

  assert.equal(dsTracker.freeRoleUnlocked, true);
  assert.ok(dsTracker.protectCompliantSeconds > 0);
  assert.ok(dsTracker.protectWindowSeconds > dsTracker.protectCompliantSeconds);

  const midRace: CareerActiveMidRaceState = {
    eventId: 'season-0-classic',
    eventName: classicEvent.title,
    assignedRole: 'domestique',
    reconBuffActive: true,
    competitionMultiplier: 2,
    preRaceRatingRank: 12,
    fieldSize: 12,
    expectedRank: 10,
    savedAt: 500000,
    raceSnapshot,
    dsTrackerState: dsTracker,
  };

  // Baseline bundle without mid-race save
  saveCareerSlot(0, career, storage);
  const baseBundle = collectLocalCloudSaveBundle(storage);
  const baseHash = computeCloudBundleRevisionHash(baseBundle);

  // Save with mid-race state
  saveCareerSlot(0, { ...career, activeCareerMidRace: midRace }, storage);
  const loaded = loadCareerSlots(storage)[0]!;
  assert.ok(loaded.activeCareerMidRace);
  assert.equal(loaded.activeCareerMidRace.eventId, 'season-0-classic');
  assert.equal(loaded.activeCareerMidRace.raceSnapshot.snapshot.riders[0].distance, 18400);
  assert.equal(loaded.activeCareerMidRace.raceSnapshot.snapshot.elapsedSeconds, 1520);
  assert.deepEqual(loaded.activeCareerMidRace.dsTrackerState, dsTracker);

  // Round-trip through cloudSync and confirm revision hash changes
  const midBundle = collectLocalCloudSaveBundle(storage);
  const midHash = computeCloudBundleRevisionHash(midBundle);
  assert.notEqual(midHash, baseHash, 'cloudSync revision hash must reflect activeCareerMidRace');

  const restoredStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(midBundle, restoredStorage);
  const restored = loadCareerSlots(restoredStorage)[0]!;
  assert.deepEqual(restored.activeCareerMidRace?.dsTrackerState, dsTracker);
  assert.equal(restored.activeCareerMidRace?.raceSnapshot.snapshot.riders[0].distance, 18400);

  // Legacy mid-race dsTrackerState with deprecated rogue fields strips them cleanly on hydrate
  const legacyMidRaceRaw = {
    ...career,
    activeCareerMidRace: {
      ...midRace,
      dsTrackerState: {
        ...dsTracker,
        wentRogue: true,
        rogueSeconds: 45,
        rogueContextOrder: 'sit-in',
      },
    },
  };
  const legacyMidStorage = createMemoryStorage();
  legacyMidStorage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyMidRaceRaw, null, null]));
  const legacyMidLoaded = loadCareerSlots(legacyMidStorage)[0]?.activeCareerMidRace?.dsTrackerState as
    | Record<string, unknown>
    | undefined;
  assert.ok(legacyMidLoaded);
  assert.equal('wentRogue' in legacyMidLoaded, false);
  assert.equal('rogueSeconds' in legacyMidLoaded, false);
  assert.equal('rogueContextOrder' in legacyMidLoaded, false);
  assert.equal(legacyMidLoaded.freeRoleUnlocked, true);
  assert.equal(legacyMidLoaded.protectCompliantSeconds, dsTracker.protectCompliantSeconds);

  const legacyMidExtracted = extractCareerSlotsFromBundle({
    careerSlots: [legacyMidRaceRaw as unknown as CareerSaveState, null, null],
  })[0]?.activeCareerMidRace?.dsTrackerState as Record<string, unknown> | undefined;
  assert.ok(legacyMidExtracted);
  assert.equal('wentRogue' in legacyMidExtracted, false);
  assert.equal('rogueSeconds' in legacyMidExtracted, false);
  assert.equal('rogueContextOrder' in legacyMidExtracted, false);
  assert.equal(legacyMidExtracted.freeRoleUnlocked, true);
  assert.equal(legacyMidExtracted.protectCompliantSeconds, dsTracker.protectCompliantSeconds);

  // Backward compatibility: legacy save without activeCareerMidRace hydrates as null
  const legacyRaw = { ...career } as Record<string, unknown>;
  delete legacyRaw.activeCareerMidRace;
  const legacyStorage = createMemoryStorage();
  legacyStorage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyRaw, null, null]));
  assert.equal(loadCareerSlots(legacyStorage)[0]?.activeCareerMidRace, null);
  const legacyExtracted = extractCareerSlotsFromBundle({
    careerSlots: [legacyRaw as unknown as CareerSaveState, null, null],
  });
  assert.equal(legacyExtracted[0]?.activeCareerMidRace, null);

  // Accepting an off-season contract clears activeCareerMidRace
  const nextSeason = acceptContractOffer(
    restored,
    {
      id: 'offer-test',
      team: PRO_ROSTER[0].team,
      teamTier: 1,
      aeroBonus: 0.008,
      offerType: 'step-up',
      promisedRole: 'domestique',
      startingDsTrust: 25,
      years: 1,
      pitch: 'Test offer',
    },
    2027,
    restored.worldRosterOverlay
  );
  assert.equal(nextSeason.activeCareerMidRace, null);
  assert.equal(nextSeason.activeCareerStageRace, null);
});

test('skinTone defaults cleanly, propagates to player RiderState and 3D kit colors without affecting AI, and round-trips through storage & cloudSync', async () => {
  const THREE = await import('three');
  const {
    RIDER_SKIN_TONE_PRESETS,
    materializeWorldRoster,
  } = await import('./careerState.ts');
  const { createRiderStateFromPro } = await import('../game/roster.ts');
  const { resolveRealisticRiderSkinTone } = await import('../game/riderSkinTones.ts');
  const { resolveRiderKitColors3D } = await import('../game/render3d/teamKitPalette3d.ts');

  const presetHexes = new Set(RIDER_SKIN_TONE_PRESETS.map((p) => p.hex));
  assert.ok(RIDER_SKIN_TONE_PRESETS.length >= 6 && RIDER_SKIN_TONE_PRESETS.length <= 8);

  // Default preset when omitted
  const defaultCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Default Tone Rider',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'continental_neopro',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  assert.ok(defaultCareer.skinTone && presetHexes.has(defaultCareer.skinTone));

  // Explicit skinTone selection
  const chosenHex = RIDER_SKIN_TONE_PRESETS.find((p) => p.id === 'deep-brown')!.hex;
  const customCareer = createNewCareer({
    slotId: 'career-slot-1',
    division: 'men',
    playerName: 'Custom Tone Rider',
    nationality: 'NED',
    phenotype: 'Sprinter',
    originTier: 'worldtour_prospect',
    heightCm: 182,
    weightKg: 75,
    skinTone: chosenHex,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });
  assert.equal(customCareer.skinTone, chosenHex);

  // materializeWorldRoster -> createRiderStateFromPro -> resolveRiderKitColors3D
  const liveRoster = materializeWorldRoster(PRO_ROSTER, customCareer.worldRosterOverlay, customCareer);
  const playerDef = liveRoster.find((r) => r.id === customCareer.playerRiderId)!;
  const aiDef = liveRoster.find((r) => r.id !== customCareer.playerRiderId)!;
  assert.equal(playerDef.skinTone, chosenHex);
  assert.equal(aiDef.skinTone, undefined);

  const playerState = createRiderStateFromPro(playerDef, true, 1, 0, false, true, 'mens');
  const aiState = createRiderStateFromPro(aiDef, false, 2, 0, false, true, 'mens');
  assert.equal(playerState.skinTone, chosenHex);
  assert.equal(aiState.skinTone, resolveRealisticRiderSkinTone(aiDef));

  const makeOut = () => ({
    jersey: new THREE.Color(),
    accent: new THREE.Color(),
    sleeve: new THREE.Color(),
    bib: new THREE.Color(),
    helmet: new THREE.Color(),
    skin: new THREE.Color(),
    sock: new THREE.Color(),
  });
  const playerOut = makeOut();
  const aiOut = makeOut();
  resolveRiderKitColors3D(playerState, playerOut);
  resolveRiderKitColors3D(aiState, aiOut);
  assert.equal(`#${playerOut.skin.getHexString()}`, chosenHex.toLowerCase());
  assert.equal(
    `#${aiOut.skin.getHexString()}`,
    resolveRealisticRiderSkinTone(aiDef).toLowerCase()
  );

  // Storage & cloudSync round-trip + revision hash sensitivity
  const storage = createMemoryStorage();
  saveCareerSlot(1, customCareer, storage);
  const reloaded = loadCareerSlots(storage)[1]!;
  assert.equal(reloaded.skinTone, chosenHex);

  const bundleA = collectLocalCloudSaveBundle(storage);
  const hashA = computeCloudBundleRevisionHash(bundleA);
  const altHex = RIDER_SKIN_TONE_PRESETS.find((p) => p.id === 'fair-cool')!.hex;
  saveCareerSlot(1, { ...reloaded, skinTone: altHex }, storage);
  const bundleB = collectLocalCloudSaveBundle(storage);
  const hashB = computeCloudBundleRevisionHash(bundleB);
  assert.notEqual(hashA, hashB, 'revision hash must reflect skinTone changes');

  const targetStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(bundleB, targetStorage);
  assert.equal(loadCareerSlots(targetStorage)[1]?.skinTone, altHex);

  // Legacy save without skinTone hydrates cleanly
  const legacyRaw = { ...customCareer } as Record<string, unknown>;
  delete legacyRaw.skinTone;
  const legacyStorage = createMemoryStorage();
  legacyStorage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyRaw, null, null]));
  const legacyLoaded = loadCareerSlots(legacyStorage)[0]!;
  assert.equal(legacyLoaded.skinTone, undefined);
  assert.equal(legacyLoaded.playerName, 'Custom Tone Rider');

  const legacyBundle = extractCareerSlotsFromBundle({
    careerSlots: [legacyRaw as unknown as CareerSaveState, null, null],
  });
  assert.equal(legacyBundle[0]?.skinTone, undefined);
});

test('legacy Career saves without uciCategory, blockIndex, or parallelEvents hydrate cleanly', () => {
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Legacy Calendar Rider',
    nationality: 'FRA',
    phenotype: 'All-Rounder',
    originTier: 'worldtour_prospect',
    heightCm: 178,
    weightKg: 68,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const legacyWithSchedule = {
    ...career,
    schedule: [
      {
        eventId: 'legacy-evt-1',
        eventName: 'Milano-Sanremo',
        kind: 'season',
        tier: 1,
        stageCount: 1,
        mandatoryByDs: true,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'pending',
        status: 'upcoming',
        assignedRole: 'domestique',
        trainingSessionsUsedInBlock: 0,
        reconBuffActive: false,
      },
      {
        eventId: 'legacy-evt-2',
        eventName: 'Regional Classic',
        kind: 'season',
        tier: 2,
        stageCount: 1,
        mandatoryByDs: false,
        nominated: true,
        inviteEligible: true,
        playerDecision: 'pending',
        status: 'upcoming',
        assignedRole: 'secondary-leader',
        trainingSessionsUsedInBlock: 0,
        reconBuffActive: false,
      },
    ],
  };

  const storage = createMemoryStorage();
  storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyWithSchedule, null, null]));
  const loaded = loadCareerSlots(storage)[0]!;
  assert.equal(loaded.schedule[0].uciCategory, 'worldtour');
  assert.equal(loaded.schedule[1].uciCategory, 'proseries');

  const extracted = extractCareerSlotsFromBundle({
    careerSlots: [legacyWithSchedule as unknown as CareerSaveState, null, null],
  });
  assert.equal(extracted[0]?.schedule[0].uciCategory, 'worldtour');
  assert.equal(extracted[0]?.schedule[1].uciCategory, 'proseries');
});

test('Training reward updates preserve saved mid-race snapshot verbatim and legacy saves stay compatible', () => {
  const storage = createMemoryStorage();
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Sam Trainee',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'continental_neopro',
    heightCm: 180,
    weightKg: 70,
    baseRoster: PRO_ROSTER,
    startYear: 2026,
  });

  const cal = buildDefaultSeasonCalendar('mens');
  const classicEvent = cal.find((e) => e.route) ?? cal[0];
  const route = classicEvent.route!;
  const riders = createPeloton(PRO_ROSTER[0].id, 'mens');
  const player = riders.find((r) => r.isPlayer) ?? riders[0];
  const frozenLockedRoster = buildLockedRosterFromRiders(riders);
  const raceSnapshot: SavedSingleRideData = {
    version: 1,
    id: 'career-mid-0-test',
    kind: 'single-race',
    division: 'mens',
    makeup: 'team',
    difficulty: 'normal',
    playerRiderId: player.id,
    playerName: player.name,
    teamName: player.team,
    route,
    lockedRoster: frozenLockedRoster,
    snapshot: buildMidStageSnapshot({
      stageNumber: 1,
      elapsedSeconds: 180,
      winnerFinishTime: null,
      lastKomAnnounced: false,
      lastFinishAnnounced: false,
      allFinishedAnnounced: false,
      activeSectorId: route.sectors[0]?.id ?? 's1',
      tacticalStatusText: '',
      final600Slowed: false,
      feedStationsMeters: [],
      announcedFeedStations: new Set<number>(),
      playerTeamOrder: 'sit-in',
      finishers: [],
      bannerCrossings: [],
      commentary: [],
      riders,
      yellCooldownSec: 0,
      usedTrainerInStage: false,
    }),
    updatedAt: 1000,
  };

  const targetEvent = {
    eventId: 'season-0',
    eventName: classicEvent.title ?? 'Test Classic',
    kind: 'season' as const,
    tier: 2 as const,
    stageCount: 1,
    mandatoryByDs: true,
    nominated: true,
    inviteEligible: true,
    playerDecision: 'enter' as const,
    status: 'upcoming' as const,
    assignedRole: 'domestique' as const,
    trainingSessionsUsedInBlock: 0,
    reconBuffActive: false,
  };
  const savedMidRace: CareerActiveMidRaceState = {
    eventId: targetEvent.eventId,
    eventName: targetEvent.eventName,
    assignedRole: targetEvent.assignedRole,
    reconBuffActive: false,
    competitionMultiplier: 1,
    preRaceRatingRank: 4,
    fieldSize: 8,
    expectedRank: 4,
    savedAt: 1000,
    raceSnapshot,
    dsTrackerState: createDsExecutionTracker({
      role: targetEvent.assignedRole,
      stageJob: 'protect-leader',
      referenceCpWatts: 360,
      referenceMaxSprintWatts: 1100,
    }),
  };

  const withSavedRace: CareerSaveState = {
    ...career,
    xpBank: 100,
    dsTrust: 50,
    playerFatigue: 22,
    schedule: [targetEvent],
    activeCareerMidRace: savedMidRace,
  };
  saveCareerSlot(0, withSavedRace, storage);

  // Simulate training completion payout spreading current Career state (exact App.tsx pattern)
  const loadedBeforeTraining = loadCareerSlots(storage)[0]!;
  const afterTraining: CareerSaveState = {
    ...loadedBeforeTraining,
    xpBank: loadedBeforeTraining.xpBank + 85,
    dsTrust: loadedBeforeTraining.dsTrust + 5,
    playerFatigue: loadedBeforeTraining.playerFatigue - 4,
    schedule: loadedBeforeTraining.schedule.map((s) =>
      s.eventId === targetEvent.eventId
        ? {
            ...s,
            trainingSessionsUsedInBlock: s.trainingSessionsUsedInBlock + 1,
            reconBuffActive: true,
          }
        : s
    ),
    updatedAt: 2000,
  };
  saveCareerSlot(0, afterTraining, storage);

  const reloaded = loadCareerSlots(storage)[0]!;
  assert.equal(reloaded.xpBank, 185);
  assert.equal(reloaded.dsTrust, 55);
  assert.equal(reloaded.playerFatigue, 18);
  assert.equal(reloaded.schedule[0].trainingSessionsUsedInBlock, 1);
  assert.equal(reloaded.schedule[0].reconBuffActive, true);
  // Saved mid-race snapshot stays frozen and intact
  assert.ok(reloaded.activeCareerMidRace);
  assert.equal(reloaded.activeCareerMidRace!.eventId, targetEvent.eventId);
  assert.equal(reloaded.activeCareerMidRace!.reconBuffActive, false);
  assert.deepEqual(
    reloaded.activeCareerMidRace!.raceSnapshot.lockedRoster,
    JSON.parse(JSON.stringify(frozenLockedRoster))
  );
  assert.equal(reloaded.activeCareerMidRace!.raceSnapshot.snapshot.elapsedSeconds, 180);

  // Legacy save missing activeCareerMidRace/activeCareerStageRace keys loads cleanly as null
  const legacyRaw = { ...career } as Partial<CareerSaveState>;
  delete legacyRaw.activeCareerMidRace;
  delete legacyRaw.activeCareerStageRace;
  storage.setItem(CAREER_SLOTS_STORAGE_KEY, JSON.stringify([legacyRaw, null, null]));
  const legacyReloaded = loadCareerSlots(storage)[0]!;
  assert.equal(legacyReloaded.activeCareerMidRace, null);
  assert.equal(legacyReloaded.activeCareerStageRace, null);
});



