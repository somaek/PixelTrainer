/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultStageRaceTeamSelection,
  calculateRiderRating,
  clearRiderManualOrderHold,
  createCustomTeamPeloton,
  demoteLeaderSlotInSelection,
  getWorldTourTeamSummaries,
  MANUAL_ORDER_HOLD_SECONDS,
  promoteRiderSlotInSelection,
  switchActiveUserRider,
} from './roster.ts';
import { PRO_ROSTER } from './rosterData.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { buildRouteFromSectors, setActiveRoute } from './track.ts';
import { partitionPelotonGroups } from './drafting.ts';
import {
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
  buildMidStageSnapshot,
  createTourLockedRosterFromTeamSelection,
  instantiateStagePelotonFromRoster,
  loadStageRace,
  restoreMidStageRiders,
  saveStageRace,
} from './stageRace.ts';
import { CourseBanner, StageRaceSaveData, StageRaceTeamSelection } from './types.ts';
import { StorageLike } from './savedRoutes.ts';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
}

test('getWorldTourTeamSummaries & buildDefaultStageRaceTeamSelection build valid 4-rider default Men squads', () => {
  const summaries = getWorldTourTeamSummaries();
  assert.ok(summaries.length >= 18);
  for (const s of summaries) {
    assert.ok(s.riderCount >= 4);
    assert.equal(s.squadSize, 4);
    assert.ok(s.teamRating > 25);
    assert.equal(s.top5AvgRating, s.teamRating);
  }

  const def = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  assert.equal(def.riderIds.length, 4);
  assert.equal(new Set(def.riderIds).size, 4);
  assert.equal(def.opponentMode, 'rival-match');
  assert.ok(def.leaderTarget);
  assert.ok(def.secondaryLeaderTarget);
});

test('createCustomTeamPeloton configures hierarchy, targets, unique IDs, and opponent modes cleanly', () => {
  const teamSummaries = getWorldTourTeamSummaries();
  const chosenTeam = teamSummaries[0].teamName;
  const teamRiders = PRO_ROSTER.filter((r) => r.team === chosenTeam)
    .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
    .sort((a, b) => b.rating - a.rating);

  const selection: StageRaceTeamSelection = {
    teamName: chosenTeam,
    riderIds: teamRiders.slice(0, 4).map((item) => item.pro.id),
    leaderTarget: 'gc',
    secondaryLeaderTarget: 'kom',
    opponentMode: 'rival-match',
  };

  const pelotonMatch = createCustomTeamPeloton(selection);
  assert.equal(pelotonMatch.length, 24);

  const userSquad = pelotonMatch.filter((r) => r.isUserTeam);
  assert.equal(userSquad.length, 4);
  assert.equal(userSquad.filter((r) => r.isPlayer).length, 1);

  const slot0 = pelotonMatch.find((r) => r.id === selection.riderIds[0])!;
  const slot1 = pelotonMatch.find((r) => r.id === selection.riderIds[1])!;
  const slot2 = pelotonMatch.find((r) => r.id === selection.riderIds[2])!;

  assert.equal(slot0.isPlayer, true);
  assert.equal(slot0.teamRole, 'leader');
  assert.equal(slot0.teamTarget, 'gc');
  assert.equal(slot1.isPlayer, false);
  assert.equal(slot1.teamRole, 'secondary-leader');
  assert.equal(slot1.teamTarget, 'kom');
  assert.equal(slot2.teamRole, 'domestique');

  // Verify Grand Tour mode selects highest-rated opponent squads' top 4 riders (6 teams * 4 = 24)
  const pelotonGt = createCustomTeamPeloton({
    ...selection,
    opponentMode: 'grand-tour-top5',
  });
  assert.equal(pelotonGt.length, 24);
  const oppTeamsGt = new Set(pelotonGt.filter((r) => !r.isUserTeam).map((r) => r.team));
  assert.equal(oppTeamsGt.size, 5);

  // Confirm each Grand Tour Top 5 opponent team's top rider matches the highest rated rider on that team
  for (const tName of oppTeamsGt) {
    const teamAll = PRO_ROSTER.filter((p) => p.team === tName)
      .map((p) => ({ id: p.id, rating: calculateRiderRating(p).rating }))
      .sort((a, b) => b.rating - a.rating);
    const pickedLeader = pelotonGt.find((r) => r.team === tName && r.teamRole === 'leader')!;
    assert.equal(pickedLeader.id, teamAll[0].id);
  }
});

test('switchActiveUserRider hands control to any teammate, holds explicit orders for 300s, and clears back to AI on request', () => {
  const def = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton(def);

  const leader = peloton.find((r) => r.isPlayer)!;
  leader.controlMode = 'manual';
  leader.targetPower = 420;
  leader.manualOrderArmed = true;

  const dom = peloton.find((r) => r.isUserTeam && r.teamRole === 'domestique')!;
  const dom2 = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique')[1];
  const opponent = peloton.find((r) => !r.isUserTeam)!;

  // Reject opponent switching
  assert.equal(switchActiveUserRider(peloton, opponent.id), null);

  // Switch from leader (with explicit manual effort armed) -> domestique: leader holds order for 300s
  const switched = switchActiveUserRider(peloton, dom.id);
  assert.ok(switched);
  assert.equal(switched.id, dom.id);
  assert.equal(dom.isPlayer, true);
  assert.equal(leader.isPlayer, false);
  assert.equal(leader.controlMode, 'manual');
  assert.equal(leader.manualOrderTimer, MANUAL_ORDER_HOLD_SECONDS);
  assert.equal(leader.manualOrderArmed, true);
  assert.equal(peloton.filter((r) => r.isPlayer).length, 1);

  // Switching away from an unconfigured teammate (inspect only) reverts immediately with no hold timer
  dom.controlMode = 'tactical';
  dom.manualOrderArmed = false;
  dom.followTargetId = null;
  switchActiveUserRider(peloton, dom2.id);
  assert.equal(dom.manualOrderTimer, 0);
  assert.equal(dom.manualOrderArmed, false);
  assert.equal(dom.controlMode, 'tactical');

  // Clear hold button reverts leader cleanly to tactical AI
  const cleared = clearRiderManualOrderHold(peloton, leader.id);
  assert.ok(cleared);
  assert.equal(leader.manualOrderTimer, 0);
  assert.equal(leader.manualOrderArmed, false);
  assert.equal(leader.controlMode, 'tactical');
  assert.equal(leader.followTargetId, null);
});

test('Target-driven AI contests KOM and Sprint banners and Team Orders respect switched user focus', () => {
  const route = buildRouteFromSectors('test-targets', 'Test Stage', [
    { id: 's1', name: 'Flat', lengthKm: 20, avgGradient: 0.0, terrainStyle: 'steady' },
    { id: 's2', name: 'Climb', lengthKm: 10, avgGradient: 0.07, terrainStyle: 'steady', category: 'cat2' },
    { id: 's3', name: 'Run-in', lengthKm: 10, avgGradient: 0.0, terrainStyle: 'steady' },
  ]);
  const banners: CourseBanner[] = [
    { id: 'sp-1', type: 'sprint', distanceKm: 10, name: 'Inter Sprint' },
    { id: 'kom-1', type: 'kom', distanceKm: 29, name: 'Summit KOM', category: 'cat2' },
  ];
  route.banners = banners;
  setActiveRoute(route);

  const def = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  const peloton = createCustomTeamPeloton({
    ...def,
    leaderTarget: 'gc',
    secondaryLeaderTarget: 'kom',
  });

  // Pack all riders around 9,800m (200m before Inter Sprint)
  peloton.forEach((r, idx) => {
    r.distance = 9800 - idx * 0.5;
    r.speed = 12.5;
    r.wPrimeBal = r.wPrimeMax;
  });

  // 1) Rider with teamTarget: 'sprint' inside 300m of Sprint banner should launch full sprint attack
  const sprinterLeader = peloton.find((r) => r.isUserTeam && r.teamRole === 'secondary-leader')!;
  sprinterLeader.teamTarget = 'sprint';
  const groupsAtSprint = partitionPelotonGroups(peloton, []);
  const decSprint = updateAiRiderDecisions(sprinterLeader, peloton, groupsAtSprint, 0.2, 'work', banners);
  assert.equal(decSprint.role, 'attack');
  assert.equal(decSprint.triggerEmoji, '🟢');

  // 2) Same sprint-targeted rider away from sprint banners on flats should draft to conserve energy
  sprinterLeader.targetRole = 'draft';
  sprinterLeader.distance = 4000;
  peloton.forEach((r, idx) => {
    if (r.id !== sprinterLeader.id) r.distance = 4000 - (idx + 1) * 0.5;
  });
  const groupsMidFlat = partitionPelotonGroups(peloton, []);
  const decConserve = updateAiRiderDecisions(sprinterLeader, peloton, groupsMidFlat, 0.2, 'work', banners);
  assert.equal(decConserve.role, 'draft');

  // 3) Rider with teamTarget: 'kom' within 350m of KOM banner surges to attack KOM
  sprinterLeader.teamTarget = 'kom';
  sprinterLeader.attackCooldown = 0;
  peloton.forEach((r, idx) => {
    r.distance = 28750 - idx * 0.5;
  });
  const groupsAtKom = partitionPelotonGroups(peloton, []);
  const decKom = updateAiRiderDecisions(sprinterLeader, peloton, groupsAtKom, 0.2, 'work', banners);
  assert.equal(decKom.role, 'attack');
  assert.equal(decKom.triggerEmoji, '🔴');

  // 4) Switching active control to one domestique still lets sibling domestiques obey Team Orders ('sit-in')
  const dom1 = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique')[0];
  const dom2 = peloton.filter((r) => r.isUserTeam && r.teamRole === 'domestique')[1];
  switchActiveUserRider(peloton, dom1.id);
  const groupsOrder = partitionPelotonGroups(peloton, []);
  const decDom2Sit = updateAiRiderDecisions(dom2, peloton, groupsOrder, 0.2, 'sit-in', banners);
  assert.equal(decDom2Sit.role, 'draft');
});

test('Mid-stage Save & Resume preserves switched focusedRiderId and custom teamSelection', () => {
  const storage = createMemoryStorage();
  const selection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar');
  selection.leaderTarget = 'kom';
  selection.secondaryLeaderTarget = 'sprint';

  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(selection);
  const peloton = instantiateStagePelotonFromRoster(lockedRoster, initialStats);
  peloton.forEach((r, idx) => {
    r.distance = 15000 - idx;
    r.speed = 11;
    r.power = 300;
    r.glycogenPercent = 85;
  });

  // Switch focus to Slot 1 Secondary Leader before saving
  const secondary = peloton.find((r) => r.isUserTeam && r.teamRole === 'secondary-leader')!;
  switchActiveUserRider(peloton, secondary.id);

  const saveData: StageRaceSaveData = {
    version: 1,
    tour: TOUR_DE_FRANCE_FEMMES_2026_PRESET,
    currentStageIndex: 0,
    phase: 'mid-stage',
    playerRiderId: selection.riderIds[0],
    focusedRiderId: secondary.id,
    teamSelection: selection,
    difficulty: 'normal',
    lockedRoster,
    riderStats: initialStats,
    completedStages: [],
    midStageSnapshot: buildMidStageSnapshot({
      stageNumber: 1,
      elapsedSeconds: 500,
      winnerFinishTime: null,
      lastKomAnnounced: false,
      lastFinishAnnounced: false,
      allFinishedAnnounced: false,
      activeSectorId: 's1',
      tacticalStatusText: 'Controlling Secondary',
      feedStationsMeters: [],
      announcedFeedStations: new Set(),
      playerTeamOrder: 'work',
      finishers: [],
      bannerCrossings: [],
      commentary: [],
      riders: peloton,
    }),
    updatedAt: Date.now(),
  };

  const res = saveStageRace(saveData, storage);
  assert.equal(res.ok, true);

  const loaded = loadStageRace(storage)!;
  assert.equal(loaded.focusedRiderId, secondary.id);
  assert.equal(loaded.teamSelection?.leaderTarget, 'kom');

  const restored = restoreMidStageRiders(
    loaded.lockedRoster,
    loaded.midStageSnapshot!.riders,
    loaded.focusedRiderId
  );
  const restoredFocused = restored.filter((r) => r.isPlayer);
  assert.equal(restoredFocused.length, 1);
  assert.equal(restoredFocused[0].id, secondary.id);
});

test('1-3 Leader promotion/demotion, Rival Match mirroring, and Grand Tour roster-fit opponent assignment work cleanly', () => {
  const base = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens', 8);
  assert.equal(base.leaderCount, 2);

  // Promote slot 3 domestique -> L3 => 3 leaders + 2 domestiques
  const threeLeaders = promoteRiderSlotInSelection(base, 3, 2);
  assert.equal(threeLeaders.leaderCount, 3);
  assert.equal(threeLeaders.riderIds[2], base.riderIds[3]);
  assert.ok(threeLeaders.thirdLeaderTarget);

  const peloton3 = createCustomTeamPeloton({
    ...threeLeaders,
    leaderTarget: 'gc',
    secondaryLeaderTarget: 'sprint',
    thirdLeaderTarget: 'kom',
    opponentMode: 'rival-match',
  });
  const user3 = peloton3.filter((r) => r.isUserTeam);
  assert.equal(user3.filter((r) => r.teamRole === 'leader').length, 1);
  assert.equal(user3.filter((r) => r.teamRole === 'secondary-leader').length, 1);
  assert.equal(user3.filter((r) => r.teamRole === 'third-leader').length, 1);
  assert.equal(user3.filter((r) => r.teamRole === 'domestique').length, 5);

  // Compete Directly mirrors 3 leaders per rival squad with matching targets
  const rivalTeams = new Set(peloton3.filter((r) => !r.isUserTeam).map((r) => r.team));
  assert.equal(rivalTeams.size, 5);
  for (const tName of rivalTeams) {
    const sq = peloton3.filter((r) => r.team === tName);
    assert.equal(sq.filter((r) => r.teamRole === 'leader').length, 1);
    assert.equal(sq.filter((r) => r.teamRole === 'secondary-leader').length, 1);
    assert.equal(sq.filter((r) => r.teamRole === 'third-leader').length, 1);
    assert.equal(sq.filter((r) => r.teamRole === 'domestique').length, 5);
    assert.equal(sq.find((r) => r.teamRole === 'leader')?.teamTarget, 'gc');
    assert.equal(sq.find((r) => r.teamRole === 'secondary-leader')?.teamTarget, 'sprint');
    assert.equal(sq.find((r) => r.teamRole === 'third-leader')?.teamTarget, 'kom');
  }

  // Demote L2 from 3-leader squad -> shifts L3 up into L2 and sets leaderCount = 2
  const demotedFromL2 = demoteLeaderSlotInSelection(threeLeaders, 1);
  assert.equal(demotedFromL2.leaderCount, 2);
  assert.equal(demotedFromL2.riderIds[1], threeLeaders.riderIds[2]);
  assert.equal(demotedFromL2.riderIds[2], threeLeaders.riderIds[1]);

  // Demote L2 from 2-leader squad -> leaves 1 leader + 7 domestiques
  const oneLeader = demoteLeaderSlotInSelection(demotedFromL2, 1);
  assert.equal(oneLeader.leaderCount, 1);

  const peloton1 = createCustomTeamPeloton({
    ...oneLeader,
    opponentMode: 'rival-match',
  });
  const user1 = peloton1.filter((r) => r.isUserTeam);
  assert.equal(user1.filter((r) => r.teamRole === 'leader').length, 1);
  assert.equal(user1.filter((r) => r.teamRole === 'secondary-leader').length, 0);
  assert.equal(user1.filter((r) => r.teamRole === 'third-leader').length, 0);
  assert.equal(user1.filter((r) => r.teamRole === 'domestique').length, 7);

  for (const tName of new Set(peloton1.filter((r) => !r.isUserTeam).map((r) => r.team))) {
    const sq = peloton1.filter((r) => r.team === tName);
    assert.equal(sq.filter((r) => r.teamRole === 'leader').length, 1);
    assert.equal(sq.filter((r) => r.teamRole === 'domestique').length, 7);
  }

  // Grand Tour Top 5 fits each AI team's own roster (1-3 leaders) independently of user count
  const pelotonGt1 = createCustomTeamPeloton({
    ...oneLeader,
    opponentMode: 'grand-tour-top5',
  });
  for (const tName of new Set(pelotonGt1.filter((r) => !r.isUserTeam).map((r) => r.team))) {
    const sq = pelotonGt1.filter((r) => r.team === tName);
    const leaderCnt = sq.filter(
      (r) =>
        r.teamRole === 'leader' ||
        r.teamRole === 'secondary-leader' ||
        r.teamRole === 'third-leader'
    ).length;
    assert.ok(leaderCnt >= 1 && leaderCnt <= 3);
    assert.equal(sq.find((r) => r.teamRole === 'leader') !== undefined, true);
  }
});
