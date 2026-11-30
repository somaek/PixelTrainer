/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStageRaceSlot,
  countActiveStageRaceSlots,
  countOccupiedStageRaceSlots,
  createTourLockedRosterFromTeamSelection,
  findAutoTargetStageRaceSlot,
  findSlotIndexForStageRaceSave,
  getDefaultTourPresetForDivision,
  loadStageRaceSlots,
  saveStageRace,
  saveStageRaceSlots,
  saveStageRaceToSlot,
  STAGE_RACE_SLOTS_STORAGE_KEY,
} from './stageRace.ts';
import {
  applyCloudSaveBundleToLocalStorage,
  collectLocalCloudSaveBundle,
  computeCloudBundleRevisionHash,
  extractStageRaceSlotsFromBundle,
  mergeCloudSaveBundles,
  summarizeCloudSaveBundle,
} from './cloudSync.ts';
import { buildDefaultStageRaceTeamSelection } from './roster.ts';
import { StageRaceSaveData, TourDivision } from './types.ts';
import { StorageLike } from './savedRoutes.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function makeTourSave(options: {
  runId: string;
  tourId?: string;
  tourName?: string;
  division?: TourDivision;
  phase?: 'between-stages' | 'mid-stage' | 'completed';
  currentStageIndex?: number;
  updatedAt?: number;
  slotIndex?: 0 | 1 | 2;
}): StageRaceSaveData {
  const division = options.division ?? 'mens';
  const preset = getDefaultTourPresetForDivision(division);
  const teamSelection = buildDefaultStageRaceTeamSelection(undefined, division);
  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(
    teamSelection,
    division
  );
  const lead = lockedRoster.find((r) => r.isPlayer) || lockedRoster[0];

  return {
    version: 1,
    ...(options.slotIndex !== undefined ? { slotIndex: options.slotIndex } : {}),
    division,
    tourRunId: options.runId,
    tour: {
      ...preset,
      id: options.tourId ?? `${preset.id}-${options.runId}`,
      name: options.tourName ?? `Tour ${options.runId}`,
    },
    currentStageIndex: options.currentStageIndex ?? 0,
    phase: options.phase ?? 'between-stages',
    difficulty: 'normal',
    playerRiderId: lead.id,
    focusedRiderId: lead.id,
    teamSelection,
    lockedRoster,
    riderStats: initialStats,
    completedStages: [],
    updatedAt: options.updatedAt ?? 1_700_000_000_000,
  };
}

test('fills shared slots 0 -> 1 -> 2 across mixed Men and Women tours, then returns null when all 3 are active', () => {
  const storage = createMemoryStorage();
  let slots = loadStageRaceSlots(storage);
  assert.deepEqual(slots, [null, null, null]);
  assert.equal(findAutoTargetStageRaceSlot(slots), 0);

  const tourA = makeTourSave({ runId: 'run-a', division: 'mens', tourName: 'Mens Grand Tour' });
  const targetA = findAutoTargetStageRaceSlot(slots);
  assert.equal(targetA, 0);
  slots = saveStageRaceToSlot(tourA, targetA!, storage).slots;

  const tourB = makeTourSave({ runId: 'run-b', division: 'womens', tourName: 'Womens Alpine Tour' });
  const targetB = findAutoTargetStageRaceSlot(slots);
  assert.equal(targetB, 1);
  slots = saveStageRaceToSlot(tourB, targetB!, storage).slots;

  const tourC = makeTourSave({ runId: 'run-c', division: 'mens', tourName: 'Mens Classics Tour' });
  const targetC = findAutoTargetStageRaceSlot(slots);
  assert.equal(targetC, 2);
  slots = saveStageRaceToSlot(tourC, targetC!, storage).slots;

  assert.equal(countOccupiedStageRaceSlots(slots), 3);
  assert.equal(countActiveStageRaceSlots(slots), 3);
  assert.equal(findAutoTargetStageRaceSlot(slots), null);

  // Reloading from storage preserves all 3 shared slots with normalized slotIndex & division
  const reloaded = loadStageRaceSlots(storage);
  assert.equal(reloaded[0]?.tourRunId, 'run-a');
  assert.equal(reloaded[0]?.division, 'mens');
  assert.equal(reloaded[0]?.slotIndex, 0);
  assert.equal(reloaded[1]?.tourRunId, 'run-b');
  assert.equal(reloaded[1]?.division, 'womens');
  assert.equal(reloaded[1]?.slotIndex, 1);
  assert.equal(reloaded[2]?.tourRunId, 'run-c');
  assert.equal(reloaded[2]?.division, 'mens');
  assert.equal(reloaded[2]?.slotIndex, 2);
});

test('auto-reuses the oldest completed slot first before prompting when all 3 slots are occupied', () => {
  const storage = createMemoryStorage();
  const slot0Active = makeTourSave({
    runId: 'active-0',
    phase: 'mid-stage',
    updatedAt: 1000,
    slotIndex: 0,
  });
  const slot1CompletedNewer = makeTourSave({
    runId: 'done-newer',
    phase: 'completed',
    updatedAt: 5000,
    slotIndex: 1,
  });
  const slot2CompletedOlder = makeTourSave({
    runId: 'done-older',
    phase: 'completed',
    updatedAt: 2000,
    slotIndex: 2,
  });

  saveStageRaceSlots([slot0Active, slot1CompletedNewer, slot2CompletedOlder], storage, {
    preserveUpdatedAt: true,
  });
  const loaded = loadStageRaceSlots(storage);

  assert.equal(countOccupiedStageRaceSlots(loaded), 3);
  assert.equal(countActiveStageRaceSlots(loaded), 1);
  // Oldest completed slot (slot 2, updatedAt 2000) is automatically chosen first
  assert.equal(findAutoTargetStageRaceSlot(loaded), 2);

  // Replacing slot 2 with a new active tour leaves slot 1 (completed) as the next auto-reuse target
  const nextActive = makeTourSave({ runId: 'active-2', phase: 'between-stages' });
  const afterReuse1 = saveStageRaceToSlot(nextActive, 2, storage).slots;
  assert.equal(findAutoTargetStageRaceSlot(afterReuse1), 1);

  // Once slot 1 is also replaced with an active tour, all 3 are active -> returns null (picker required)
  const thirdActive = makeTourSave({ runId: 'active-1', phase: 'between-stages' });
  const afterReuse2 = saveStageRaceToSlot(thirdActive, 1, storage).slots;
  assert.equal(findAutoTargetStageRaceSlot(afterReuse2), null);
});

test('explicit slot replacement and single-slot clearing leave sibling slots untouched', () => {
  const storage = createMemoryStorage();
  saveStageRaceSlots(
    [
      makeTourSave({ runId: 's0', tourName: 'Tour Zero', updatedAt: 1111 }),
      makeTourSave({ runId: 's1', tourName: 'Tour One', updatedAt: 2222 }),
      makeTourSave({ runId: 's2', tourName: 'Tour Two', updatedAt: 3333 }),
    ],
    storage,
    { preserveUpdatedAt: true }
  );

  // Replace slot 1 explicitly
  const replacement = makeTourSave({ runId: 's1-new', tourName: 'Replacement Tour' });
  const afterReplace = saveStageRaceToSlot(replacement, 1, storage).slots;
  assert.equal(afterReplace[0]?.tourRunId, 's0');
  assert.equal(afterReplace[0]?.updatedAt, 1111);
  assert.equal(afterReplace[1]?.tourRunId, 's1-new');
  assert.equal(afterReplace[1]?.slotIndex, 1);
  assert.equal(afterReplace[2]?.tourRunId, 's2');
  assert.equal(afterReplace[2]?.updatedAt, 3333);

  // Lookup by tourRunId finds the right slot
  assert.equal(findSlotIndexForStageRaceSave(afterReplace, { tourRunId: 's1-new' }), 1);

  // Clear slot 0 only
  const afterClear = clearStageRaceSlot(0, storage);
  assert.equal(afterClear[0], null);
  assert.equal(afterClear[1]?.tourRunId, 's1-new');
  assert.equal(afterClear[2]?.tourRunId, 's2');
  assert.equal(findAutoTargetStageRaceSlot(afterClear), 0);
});

test('automatically migrates legacy single-division mens and womens saves into Slot 0 and Slot 1', () => {
  const storage = createMemoryStorage();
  const legacyMens = makeTourSave({ runId: 'legacy-m', division: 'mens', tourName: 'Legacy Mens' });
  const legacyWomens = makeTourSave({
    runId: 'legacy-w',
    division: 'womens',
    tourName: 'Legacy Womens',
  });

  saveStageRace(legacyMens, 'mens', storage);
  saveStageRace(legacyWomens, 'womens', storage);
  assert.equal(storage.getItem(STAGE_RACE_SLOTS_STORAGE_KEY), null);

  const migrated = loadStageRaceSlots(storage);
  assert.equal(migrated[0]?.tourRunId, 'legacy-m');
  assert.equal(migrated[0]?.division, 'mens');
  assert.equal(migrated[0]?.slotIndex, 0);
  assert.equal(migrated[1]?.tourRunId, 'legacy-w');
  assert.equal(migrated[1]?.division, 'womens');
  assert.equal(migrated[1]?.slotIndex, 1);
  assert.equal(migrated[2], null);

  // Migration persisted to new 3-slot key
  assert.ok(storage.getItem(STAGE_RACE_SLOTS_STORAGE_KEY));
});

test('Google Drive Cloud Sync collects, applies, summarizes, and merges all 3 stage race save slots', () => {
  const localStorageA = createMemoryStorage();
  const slot0 = makeTourSave({
    runId: 'cloud-1',
    division: 'mens',
    currentStageIndex: 1,
    updatedAt: 10_000,
  });
  const slot1 = makeTourSave({
    runId: 'cloud-2',
    division: 'womens',
    currentStageIndex: 2,
    updatedAt: 20_000,
  });
  const slot2 = makeTourSave({
    runId: 'cloud-3',
    division: 'mens',
    currentStageIndex: 0,
    updatedAt: 30_000,
  });

  saveStageRaceSlots([slot0, slot1, slot2], localStorageA, { preserveUpdatedAt: true });

  const bundleA = collectLocalCloudSaveBundle(localStorageA);
  assert.equal(bundleA.stageRaceSlots?.length, 3);
  assert.equal(bundleA.stageRaceSlots?.[0]?.tourRunId, 'cloud-1');
  assert.equal(bundleA.stageRaceSlots?.[1]?.tourRunId, 'cloud-2');
  assert.equal(bundleA.stageRaceSlots?.[2]?.tourRunId, 'cloud-3');
  assert.equal(summarizeCloudSaveBundle(bundleA).activeStageRacesCount, 3);

  // Apply bundle onto a fresh device storage and verify all 3 slots restore verbatim
  const freshStorage = createMemoryStorage();
  applyCloudSaveBundleToLocalStorage(bundleA, freshStorage);
  const restored = loadStageRaceSlots(freshStorage);
  assert.equal(restored[0]?.tourRunId, 'cloud-1');
  assert.equal(restored[1]?.tourRunId, 'cloud-2');
  assert.equal(restored[2]?.tourRunId, 'cloud-3');

  // Legacy cloud bundle (without stageRaceSlots) still extracts cleanly
  const legacyOnlyBundle = {
    ...bundleA,
    stageRaceSlots: undefined,
  };
  const extractedLegacy = extractStageRaceSlotsFromBundle(legacyOnlyBundle);
  assert.equal(countActiveStageRaceSlots(extractedLegacy), 2);

  // Merge two devices with distinct active tours -> preserves up to 3 active campaigns, newer progress wins on same tourRunId
  const device1Storage = createMemoryStorage();
  saveStageRaceSlots(
    [
      makeTourSave({ runId: 'shared-run', division: 'mens', currentStageIndex: 1, updatedAt: 15_000 }),
      makeTourSave({ runId: 'dev1-only', division: 'womens', currentStageIndex: 0, updatedAt: 16_000 }),
      null,
    ],
    device1Storage,
    { preserveUpdatedAt: true }
  );
  const device2Storage = createMemoryStorage();
  saveStageRaceSlots(
    [
      makeTourSave({ runId: 'shared-run', division: 'mens', currentStageIndex: 2, updatedAt: 25_000 }),
      makeTourSave({ runId: 'dev2-only', division: 'mens', currentStageIndex: 1, updatedAt: 18_000 }),
      null,
    ],
    device2Storage,
    { preserveUpdatedAt: true }
  );

  const localBundle = collectLocalCloudSaveBundle(device1Storage);
  const remoteBundle = collectLocalCloudSaveBundle(device2Storage);
  const merged = mergeCloudSaveBundles(localBundle, remoteBundle);
  const mergedSlots = extractStageRaceSlotsFromBundle(merged);
  assert.equal(countActiveStageRaceSlots(mergedSlots), 3);

  const sharedMerged = mergedSlots.find((s) => s?.tourRunId === 'shared-run');
  assert.equal(sharedMerged?.currentStageIndex, 2);
  assert.ok(mergedSlots.some((s) => s?.tourRunId === 'dev1-only'));
  assert.ok(mergedSlots.some((s) => s?.tourRunId === 'dev2-only'));

  // Revision hash changes when slot 2 changes
  const hashBefore = computeCloudBundleRevisionHash(merged);
  const mutated = {
    ...merged,
    stageRaceSlots: [mergedSlots[0], mergedSlots[1], null] as [
      StageRaceSaveData | null,
      StageRaceSaveData | null,
      StageRaceSaveData | null,
    ],
  };
  const hashAfter = computeCloudBundleRevisionHash(mutated);
  assert.notEqual(hashBefore, hashAfter);
});
