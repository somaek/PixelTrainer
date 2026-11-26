/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLockedRosterFromRiders,
  deleteSavedSingleRide,
  loadSavedSingleRides,
  restoreSavedRideRiders,
  SAVED_RIDES_STORAGE_KEY,
  SavedSingleRideData,
  saveSingleRideEvent,
} from './savedEvents.ts';
import {
  buildDefaultGroupRideSelection,
  createConfiguredPeloton,
  getRosterForDivision,
} from './roster.ts';
import { buildMidStageSnapshot } from './stageRace.ts';
import { CLASSIC_ROUTE } from './track.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('saveSingleRideEvent, loadSavedSingleRides, and deleteSavedSingleRide round-trip Single Race & Training Ride cleanly', () => {
  const storage = createMemoryStorage();
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];

  // 1. Save a Training Ride (group-ride with 9 riders: player + 8 companions)
  const groupSel = buildDefaultGroupRideSelection(playerPro.id, 'mens');
  assert.equal(groupSel.riderIds.length, 9);
  const trainingRiders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: groupSel.playerRiderId,
    groupRideRiderIds: groupSel.riderIds,
  });
  trainingRiders[0].distance = 12345;
  trainingRiders[1].distance = 12340;
  trainingRiders[2].distance = 12336;
  trainingRiders.forEach((r) => {
    r.harmony = 100;
  });

  const trainingSnap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 987,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: CLASSIC_ROUTE.sectors[0].id,
    tacticalStatusText: 'Group Ride Paceline (1x)',
    final600Slowed: false,
    feedStationsMeters: [],
    announcedFeedStations: new Set(),
    playerTeamOrder: 'chase',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: trainingRiders,
    yellCooldownSec: 0,
  });

  const trainingEntry: SavedSingleRideData = {
    version: 1,
    id: 'ride-training-1',
    kind: 'training-ride',
    division: 'mens',
    makeup: 'group-ride',
    difficulty: 'normal',
    playerRiderId: playerPro.id,
    playerName: playerPro.name,
    teamName: playerPro.team,
    route: CLASSIC_ROUTE,
    lockedRoster: buildLockedRosterFromRiders(trainingRiders),
    snapshot: trainingSnap,
    groupRideSelection: groupSel,
    groupRidePullDurationSec: 45,
    updatedAt: 1000,
  };

  const res1 = saveSingleRideEvent(trainingEntry, storage);
  assert.equal(res1.ok, true);
  assert.equal(res1.rides.length, 1);

  // 2. Save a Single Race (grand-tour)
  const raceRiders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'grand-tour',
    pelotonSize: 15,
    playerRiderId: playerPro.id,
  });
  raceRiders[0].distance = 8420;
  const raceSnap = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 615,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: CLASSIC_ROUTE.sectors[0].id,
    tacticalStatusText: 'Drafting in the peloton',
    final600Slowed: false,
    feedStationsMeters: [],
    announcedFeedStations: new Set(),
    playerTeamOrder: 'sit-in',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: raceRiders,
    yellCooldownSec: 0,
  });

  const raceEntry: SavedSingleRideData = {
    version: 1,
    id: 'ride-single-2',
    kind: 'single-race',
    division: 'mens',
    makeup: 'grand-tour',
    difficulty: 'hard',
    playerRiderId: playerPro.id,
    playerName: playerPro.name,
    teamName: playerPro.team,
    route: CLASSIC_ROUTE,
    lockedRoster: buildLockedRosterFromRiders(raceRiders),
    snapshot: raceSnap,
    updatedAt: 2000,
  };

  const res2 = saveSingleRideEvent(raceEntry, storage);
  assert.equal(res2.ok, true);
  assert.equal(res2.rides.length, 2);

  const loaded = loadSavedSingleRides(storage);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0].id, 'ride-single-2');
  assert.equal(loaded[1].id, 'ride-training-1');

  // Verify restoreSavedRideRiders preserves raceMode, harmony, and rider distances
  const restoredTraining = restoreSavedRideRiders(loaded[1]);
  assert.equal(restoredTraining.length, 9);
  assert.ok(restoredTraining.every((r) => r.raceMode === 'group-ride'));
  assert.ok(restoredTraining.every((r) => r.harmony === 100));
  assert.equal(Math.round(restoredTraining[0].distance), 12345);
  assert.equal(loaded[1].groupRidePullDurationSec, 45);
  assert.equal(loaded[1].snapshot.playerTeamOrder, 'chase');

  const restoredRace = restoreSavedRideRiders(loaded[0]);
  assert.equal(restoredRace.length, 15);
  assert.ok(restoredRace.every((r) => r.raceMode === 'grand-tour'));
  assert.equal(Math.round(restoredRace[0].distance), 8420);

  // Delete rides cleanly
  const afterDel1 = deleteSavedSingleRide('ride-training-1', storage);
  assert.equal(afterDel1.length, 1);
  const afterDel2 = deleteSavedSingleRide('ride-single-2', storage);
  assert.equal(afterDel2.length, 0);
  assert.equal(storage.getItem(SAVED_RIDES_STORAGE_KEY), null);
});
