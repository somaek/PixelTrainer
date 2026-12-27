/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCareerFromCustomRiderProfile,
  createExistingProCareer,
  createNewCareer,
  type CareerSaveState,
} from './careerState.ts';
import {
  CAREER_SLOTS_STORAGE_KEY,
  deleteCareerSlot,
  saveCareerSlot,
} from './careerStorage.ts';
import {
  backfillCustomRiderVaultFromCareerSlots,
  CUSTOM_RIDER_VAULT_STORAGE_KEY,
  deleteCustomRiderProfile,
  importCustomRiderProfiles,
  loadCustomRiderProfiles,
  loadDeletedCustomRiderIds,
  mergeCustomRiderProfilesAndTombstones,
  parseCustomRiderProfilesImport,
  renameCustomRiderProfile,
  serializeCustomRiderProfilesExport,
} from './customRiderVault.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  computeCloudBundleRevisionHash,
  mergeCloudSaveBundles,
  summarizeCloudSaveBundle,
} from '../game/cloudSync.ts';
import type { StorageLike } from '../game/appStorage.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';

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

const SAMPLE_ROSTER: ProRiderDefinition[] = [
  {
    id: 'pro-alpha-1',
    name: 'Alpha Captain',
    team: 'Team Alpha',
    nationality: 'FRA',
    dob: '1997-04-10',
    age: 29,
    phenotype: 'All-Rounder',
    criticalPower: 380,
    weightKg: 68,
    heightCm: 180,
    wPrimeJoules: 21000,
    maxSprintPower: 1180,
    cda: 0.278,
  },
  {
    id: 'pro-alpha-2',
    name: 'Alpha Domestique',
    team: 'Team Alpha',
    nationality: 'ESP',
    dob: '2001-01-20',
    age: 25,
    phenotype: 'Domestique',
    criticalPower: 325,
    weightKg: 70,
    heightCm: 181,
    wPrimeJoules: 18000,
    maxSprintPower: 1020,
    cda: 0.285,
  },
  {
    id: 'pro-beta-1',
    name: 'Beta Sprinter',
    team: 'Team Beta',
    nationality: 'BEL',
    dob: '1998-09-02',
    age: 28,
    phenotype: 'Sprinter',
    criticalPower: 310,
    weightKg: 74,
    heightCm: 183,
    wPrimeJoules: 23000,
    maxSprintPower: 1320,
    cda: 0.288,
  },
];

test('saveCareerSlot automatically backs up custom riders, updates in place on upgrade, skips existing-pro, and survives deleteCareerSlot', () => {
  const storage = createMemoryStorage();

  const customCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Marco Bellini',
    nationality: 'ITA',
    phenotype: 'Climber',
    originTier: 'continental_neopro',
    heightCm: 174,
    weightKg: 62,
    skinTone: '#c68f65',
    baseRoster: SAMPLE_ROSTER,
    startingTeam: 'Team Beta',
    startYear: 2026,
  });

  saveCareerSlot(0, customCareer, storage);

  let profiles = loadCustomRiderProfiles(storage);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].id, customCareer.customRiderProfileId);
  assert.equal(profiles[0].name, 'Marco Bellini');
  assert.equal(profiles[0].skinTone, '#c68f65');

  // Existing Pro takeover must NOT enter the custom rider vault
  const proCareer = createExistingProCareer({
    slotId: 'career-slot-1',
    division: 'men',
    riderId: 'pro-alpha-1',
    baseRoster: SAMPLE_ROSTER,
    startYear: 2026,
  });
  saveCareerSlot(1, proCareer, storage);
  profiles = loadCustomRiderProfiles(storage);
  assert.equal(profiles.length, 1);

  // Upgrading the custom rider updates the exact same profile ID in place
  const upgraded: CareerSaveState = {
    ...customCareer,
    playerStats: {
      ...customCareer.playerStats,
      criticalPower: customCareer.playerStats.criticalPower + 25,
      personalCda: customCareer.playerStats.personalCda - 0.005,
    },
    seasonYear: 2027,
    age: 21,
  };
  saveCareerSlot(0, upgraded, storage);

  profiles = loadCustomRiderProfiles(storage);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].id, customCareer.customRiderProfileId);
  assert.equal(profiles[0].playerStats.criticalPower, upgraded.playerStats.criticalPower);
  assert.equal(profiles[0].lastSeasonYear, 2027);
  assert.equal(profiles[0].age, 21);

  // Deleting the career slot preserves the custom rider backup intact
  deleteCareerSlot(0, storage);
  profiles = loadCustomRiderProfiles(storage);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].name, 'Marco Bellini');
  assert.equal(profiles[0].playerStats.criticalPower, upgraded.playerStats.criticalPower);
});

test('createCareerFromCustomRiderProfile transfers bio, appearance, stats, and upgrades into a fresh career on a new team', () => {
  const storage = createMemoryStorage();

  const original = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Nolan Vance',
    nationality: 'USA',
    phenotype: 'All-Rounder',
    originTier: 'continental_neopro',
    heightCm: 179,
    weightKg: 67,
    skinTone: '#b07b55',
    baseRoster: SAMPLE_ROSTER,
    startingTeam: 'Team Beta',
    startYear: 2026,
  });

  const progressed: CareerSaveState = {
    ...original,
    age: 23,
    xpBank: 420,
    playerFatigue: 55,
    currentTeam: 'Team Beta',
    playerStats: {
      ...original.playerStats,
      criticalPower: 390,
      wPrimeJoules: 22500,
      maxSprintPower: 1210,
      personalCda: 0.274,
    },
    careerHistory: [
      {
        seasonYear: 2026,
        team: 'Team Beta',
        teamTier: 3,
        endRating: 78,
        uciPoints: 500,
        wins: 2,
        podiums: 5,
        jerseyWins: [],
        endDsTrust: 65,
        endReputation: 40,
      },
    ],
  };

  saveCareerSlot(0, progressed, storage);
  deleteCareerSlot(0, storage);

  const [savedProfile] = loadCustomRiderProfiles(storage);
  assert.ok(savedProfile);

  const restarted = createCareerFromCustomRiderProfile({
    slotId: 'career-slot-2',
    profile: savedProfile,
    baseRoster: SAMPLE_ROSTER,
    startingTeam: 'Team Alpha',
    startYear: 2026,
  });

  // Identity, appearance, permanent ID, and upgraded stats carry over
  assert.equal(restarted.customRiderProfileId, savedProfile.id);
  assert.equal(restarted.playerName, 'Nolan Vance');
  assert.equal(restarted.nationality, 'USA');
  assert.equal(restarted.age, 23);
  assert.equal(restarted.skinTone, '#b07b55');
  assert.equal(restarted.playerStats.criticalPower, 390);
  assert.equal(restarted.playerStats.wPrimeJoules, 22500);
  assert.equal(restarted.playerStats.maxSprintPower, 1210);
  assert.equal(restarted.playerStats.personalCda, 0.274);

  // Team, contract, XP, fatigue, history, and schedule reset fresh
  assert.equal(restarted.currentTeam, 'Team Alpha');
  assert.equal(restarted.xpBank, 0);
  assert.equal(restarted.playerFatigue, 0);
  assert.equal(restarted.careerHistory.length, 0);
  assert.equal(restarted.activeJerseys.length, 0);
  assert.equal(restarted.schedule.length, 0);

  // Further upgrades in the new career update the exact same backup profile in place
  saveCareerSlot(
    2,
    {
      ...restarted,
      playerStats: { ...restarted.playerStats, criticalPower: 405 },
    },
    storage
  );
  const afterReuseUpgrade = loadCustomRiderProfiles(storage);
  assert.equal(afterReuseUpgrade.length, 1);
  assert.equal(afterReuseUpgrade[0].id, savedProfile.id);
  assert.equal(afterReuseUpgrade[0].playerStats.criticalPower, 405);
  assert.equal(afterReuseUpgrade[0].lastTeam, 'Team Alpha');
});

test('backfillCustomRiderVaultFromCareerSlots rescues legacy custom saves lacking customRiderProfileId', () => {
  const storage = createMemoryStorage();
  const legacyCareer = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Legacy Rider',
    nationality: 'GBR',
    phenotype: 'Rouleur',
    originTier: 'worldtour_prospect',
    heightCm: 182,
    weightKg: 71,
    baseRoster: SAMPLE_ROSTER,
  });
  delete legacyCareer.customRiderProfileId;

  storage.setItem(
    CAREER_SLOTS_STORAGE_KEY,
    JSON.stringify([legacyCareer, null, null])
  );
  const backfilled = backfillCustomRiderVaultFromCareerSlots([legacyCareer, null, null], storage);
  assert.equal(backfilled.length, 1);
  assert.equal(backfilled[0].name, 'Legacy Rider');

  // Re-running backfill must not duplicate
  const again = backfillCustomRiderVaultFromCareerSlots([legacyCareer, null, null], storage);
  assert.equal(again.length, 1);
  assert.equal(again[0].id, backfilled[0].id);
});

test('vault rename, JSON export/import round-trip, and safe delete work cleanly', () => {
  const storage = createMemoryStorage();
  const career = createNewCareer({
    slotId: 'career-slot-0',
    division: 'women',
    playerName: 'Clara Moreau',
    nationality: 'FRA',
    phenotype: 'Puncheur',
    originTier: 'continental_neopro',
    heightCm: 168,
    weightKg: 57,
    baseRoster: SAMPLE_ROSTER,
  });
  saveCareerSlot(0, career, storage);

  const [initial] = loadCustomRiderProfiles(storage);
  const renamed = renameCustomRiderProfile(initial.id, 'Clara M. (Climber)', storage);
  assert.equal(renamed[0].name, 'Clara M. (Climber)');

  const json = serializeCustomRiderProfilesExport(renamed);
  const parsed = parseCustomRiderProfilesImport(json);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const targetStorage = createMemoryStorage();
  const imported = importCustomRiderProfiles(parsed.riders, targetStorage);
  assert.equal(imported.importedCount, 1);
  assert.equal(imported.profiles[0].name, 'Clara M. (Climber)');

  const afterBad = parseCustomRiderProfilesImport('{ not valid json');
  assert.equal(afterBad.ok, false);

  // Deleting backup removes it from vault and writes a tombstone, leaving career slots untouched
  const afterDelete = deleteCustomRiderProfile(initial.id, storage);
  assert.equal(afterDelete.length, 0);
  assert.ok(loadDeletedCustomRiderIds(storage)[initial.id] > 0);
  assert.ok(storage.getItem(CAREER_SLOTS_STORAGE_KEY)?.includes('Clara Moreau'));
});

test('cloud sync bundles collect, hash, apply, and conflict-merge custom rider profiles & tombstones', () => {
  const localStorage = createMemoryStorage();
  const remoteStorage = createMemoryStorage();

  const riderA = createNewCareer({
    slotId: 'career-slot-0',
    division: 'men',
    playerName: 'Rider A',
    nationality: 'USA',
    phenotype: 'Climber',
    originTier: 'continental_neopro',
    heightCm: 175,
    weightKg: 64,
    baseRoster: SAMPLE_ROSTER,
  });
  const riderB = createNewCareer({
    slotId: 'career-slot-1',
    division: 'women',
    playerName: 'Rider B',
    nationality: 'NED',
    phenotype: 'Sprinter',
    originTier: 'worldtour_prospect',
    heightCm: 171,
    weightKg: 61,
    baseRoster: SAMPLE_ROSTER,
  });

  saveCareerSlot(0, riderA, localStorage);
  saveCareerSlot(1, riderB, remoteStorage);

  // Delete riderA from localStorage after creation so tombstone should win over stale remote
  const riderAProfile = loadCustomRiderProfiles(localStorage)[0];
  const localBundleBeforeDelete = collectLocalCloudSaveBundle(localStorage);
  assert.equal(summarizeCloudSaveBundle(localBundleBeforeDelete).customRiderProfilesCount, 1);

  const remoteBundle = collectLocalCloudSaveBundle(remoteStorage);
  // Seed older riderA into remoteBundle to verify tombstone wins during merge
  const staleRemoteWithA = {
    ...remoteBundle,
    customRiderProfiles: [
      ...(remoteBundle.customRiderProfiles ?? []),
      { ...riderAProfile, updatedAt: riderAProfile.updatedAt - 1000 },
    ],
  };

  deleteCustomRiderProfile(riderAProfile.id, localStorage);
  const localBundleAfterDelete = collectLocalCloudSaveBundle(localStorage);

  assert.notEqual(
    computeCloudBundleRevisionHash(localBundleBeforeDelete),
    computeCloudBundleRevisionHash(localBundleAfterDelete)
  );

  const merged = mergeCloudSaveBundles(localBundleAfterDelete, staleRemoteWithA);
  const mergedIds = (merged.customRiderProfiles ?? []).map((p) => p.name);
  assert.deepEqual(mergedIds, ['Rider B']);

  const freshDevice = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(merged, freshDevice);
  const restored = loadCustomRiderProfiles(freshDevice);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].name, 'Rider B');
  assert.ok(freshDevice.getItem(CUSTOM_RIDER_VAULT_STORAGE_KEY));

  // Verify direct merge keeps newer edit on same profile ID
  const direct = mergeCustomRiderProfilesAndTombstones(
    [{ ...riderAProfile, name: 'Old Name', updatedAt: 1000 }],
    [{ ...riderAProfile, name: 'New Name', updatedAt: 2000 }],
    {},
    {}
  );
  assert.equal(direct.profiles.length, 1);
  assert.equal(direct.profiles[0].name, 'New Name');
});
