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
import { createNewCareer } from './careerState.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  extractCareerSlotsFromBundle,
  mergeCloudSaveBundles,
  summarizeCloudSaveBundle,
  type CloudSaveBundle,
} from '../game/cloudSync.ts';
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
  assert.deepEqual(loaded[0]?.worldRosterOverlay, enrichedMen.worldRosterOverlay);

  assert.equal(loaded[2]?.playerName, 'Lotte Van Dijk');
  assert.equal(loaded[2]?.division, 'women');
  assert.ok(Object.keys(loaded[2]!.worldRosterOverlay.deltas).length > 50);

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
