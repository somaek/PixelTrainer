/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAVED_STAGE_RACES_STORAGE_KEY,
  createEmptyCustomStageRace,
  deleteSavedStageRace,
  isOfficialStageRacePresetId,
  loadSavedStageRaces,
  upsertSavedStageRace,
} from './savedStageRaces.ts';
import { CLASSIC_ROUTE } from './track.ts';
import { STAGE_RACE_PRESETS } from './stageRace.ts';
import { StorageLike } from './savedRoutes.ts';
import { StageRaceDefinition } from './types.ts';

function createMemoryStorage(options?: { failOnSet?: boolean }): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (options?.failOnSet) {
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('createEmptyCustomStageRace generates unique blank tours with incremental default names', () => {
  const first = createEmptyCustomStageRace([]);
  assert.equal(first.name, 'Custom Stage Race');
  assert.equal(first.uciCategory, 'exhibition');
  assert.equal(first.stages.length, 0);
  assert.equal(first.isCustom, true);
  assert.ok(first.id.startsWith('custom-tour-'));
  assert.equal(isOfficialStageRacePresetId(first.id), false);

  const second = createEmptyCustomStageRace([first]);
  assert.equal(second.name, 'Custom Stage Race 2');
  assert.notEqual(second.id, first.id);

  const third = createEmptyCustomStageRace([first, second]);
  assert.equal(third.name, 'Custom Stage Race 3');
});

test('upsertSavedStageRace persists empty and populated custom tours and updates in place without duplicating', () => {
  const storage = createMemoryStorage();
  const blank = createEmptyCustomStageRace([]);

  const savedBlank = upsertSavedStageRace(blank, storage);
  assert.equal(savedBlank.error, undefined);
  assert.equal(savedBlank.tours.length, 1);
  assert.equal(savedBlank.tours[0].id, blank.id);
  assert.equal(savedBlank.tours[0].stages.length, 0);

  const second = createEmptyCustomStageRace(savedBlank.tours);
  const afterSecond = upsertSavedStageRace(second, storage);
  assert.equal(afterSecond.tours.length, 2);
  assert.equal(afterSecond.tours[0].id, second.id);
  assert.equal(afterSecond.tours[1].id, blank.id);

  // Update the first tour with a stage and custom name; it stays at index 1 without duplicating
  const updatedFirst: StageRaceDefinition = {
    ...blank,
    name: 'Tour of the Alps Custom',
    stages: [
      {
        id: 'st-1',
        stageNumber: 9, // intentionally wrong to verify renumbering
        name: 'Stage 1 · Classic Opening',
        route: CLASSIC_ROUTE,
      },
    ],
  };
  const afterUpdate = upsertSavedStageRace(updatedFirst, storage);
  assert.equal(afterUpdate.error, undefined);
  assert.equal(afterUpdate.tours.length, 2);
  assert.equal(afterUpdate.tours[0].id, second.id);
  assert.equal(afterUpdate.tours[1].id, blank.id);
  assert.equal(afterUpdate.tours[1].name, 'Tour of the Alps Custom');
  assert.equal(afterUpdate.tours[1].stages.length, 1);
  assert.equal(afterUpdate.tours[1].stages[0].stageNumber, 1);

  const reloaded = loadSavedStageRaces(storage);
  assert.equal(reloaded.length, 2);
  assert.equal(reloaded[1].name, 'Tour of the Alps Custom');
  assert.equal(reloaded[1].stages[0].route?.id, CLASSIC_ROUTE.id);
});

test('deleteSavedStageRace removes the targeted tour from storage', () => {
  const storage = createMemoryStorage();
  const t1 = createEmptyCustomStageRace([]);
  const t2 = createEmptyCustomStageRace([t1]);
  upsertSavedStageRace(t1, storage);
  upsertSavedStageRace(t2, storage);

  const remaining = deleteSavedStageRace(t1.id, storage);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, t2.id);

  const reloaded = loadSavedStageRaces(storage);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0].id, t2.id);
});

test('upsertSavedStageRace handles storage quota errors gracefully and reassigns official preset IDs', () => {
  const failingStorage = createMemoryStorage({ failOnSet: true });
  const tour = createEmptyCustomStageRace([]);
  const result = upsertSavedStageRace(tour, failingStorage);
  assert.ok(result.error && result.error.includes('quota'));
  assert.equal(result.tours.length, 0);

  if (STAGE_RACE_PRESETS.length > 0) {
    const presetId = STAGE_RACE_PRESETS[0].id;
    assert.equal(isOfficialStageRacePresetId(presetId), true);
    const okStorage = createMemoryStorage();
    const cloned = upsertSavedStageRace(
      { ...tour, id: presetId, name: 'Imported Copy' },
      okStorage
    );
    assert.notEqual(cloned.savedTour.id, presetId);
    assert.equal(isOfficialStageRacePresetId(cloned.savedTour.id), false);
  }
});

test('loadSavedStageRaces ignores corrupted JSON and malformed entries', () => {
  const storage = createMemoryStorage();
  storage.setItem(SAVED_STAGE_RACES_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(loadSavedStageRaces(storage), []);

  storage.setItem(
    SAVED_STAGE_RACES_STORAGE_KEY,
    JSON.stringify([null, { id: '', name: 'Bad', stages: [] }, { id: 'ok-1', name: 'Good', stages: [] }])
  );
  const loaded = loadSavedStageRaces(storage);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'ok-1');
});
