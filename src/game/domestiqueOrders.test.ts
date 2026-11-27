import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDefaultStageRaceTeamSelection,
  createCustomTeamPeloton,
  demoteLeaderSlotInSelection,
  getResolvedPlayerRiderIdInSelection,
  getSelectedPlayerRoleInSquad,
  setPlayerDomestiqueMode,
  setPlayerRiderInSelection,
} from './roster.ts';
import {
  createTourLockedRosterFromTeamSelection,
  instantiateStagePelotonFromRoster,
  syncStageRaceSaveWithTeamSelection,
} from './stageRace.ts';
import {
  analyzeStageProfile,
  assignDefaultJobsToSquad,
} from './stageTactics.ts';
import { partitionPelotonGroups } from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { evaluatePlayerDomestiqueDsOrder } from './domestiqueOrders.ts';
import { CourseRoute, StageRaceSaveData } from './types.ts';

function makeFlatRoute(totalDistanceKm = 40): CourseRoute {
  return {
    id: 'test-flat',
    name: 'Test Flat Stage',
    description: 'Test flat route',
    totalDistanceKm,
    totalAscentMeters: 50,
    maxGradient: 1.0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Sector',
        startKm: 0,
        endKm: totalDistanceKm,
        avgGradient: 0.5,
        maxGradient: 1.0,
        description: 'Flat tarmac test sector',
        roadType: 'tarmac',
      },
    ],
  };
}

test('setPlayerDomestiqueMode and demoteLeaderSlotInSelection(0) allow player to ride as a Domestique while keeping AI L1 leader', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const initialPlayerId = getResolvedPlayerRiderIdInSelection(baseSelection);
  assert.equal(initialPlayerId, 'pro-tadej-poga-ar');
  assert.equal(getSelectedPlayerRoleInSquad(baseSelection), 'leader');

  // Switch player into Domestique Mode
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  assert.equal(getResolvedPlayerRiderIdInSelection(domSelection), 'pro-tadej-poga-ar');
  assert.equal(
    getSelectedPlayerRoleInSquad(domSelection),
    'domestique',
    'Player slot should now have role domestique'
  );
  assert.notEqual(
    domSelection.riderIds[0],
    'pro-tadej-poga-ar',
    'Slot 0 (L1) should now be held by a promoted AI teammate'
  );

  // Create peloton and verify player is marked isPlayer=true with teamRole='domestique'
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const playerRider = peloton.find((r) => r.isPlayer);
  assert.ok(playerRider, 'Peloton must contain a player rider');
  assert.equal(playerRider.teamRole, 'domestique', 'Player rider must be a domestique');
  assert.equal(playerRider.isUserTeam, true);

  const aiL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader');
  assert.ok(aiL1, 'User squad must still have an AI Primary Leader (L1)');
  assert.equal(aiL1.isPlayer, false);

  // Switching back to Leader Mode restores player to L1
  const leaderSelection = setPlayerDomestiqueMode(domSelection, false);
  assert.equal(getSelectedPlayerRoleInSquad(leaderSelection), 'leader');
  assert.equal(leaderSelection.riderIds[0], 'pro-tadej-poga-ar');
});

test('setPlayerRiderInSelection and syncStageRaceSaveWithTeamSelection allow picking any squad domestique as YOU in Stage Races', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domRiderId = baseSelection.riderIds[3]; // DOM slot
  const pickDomSelection = setPlayerRiderInSelection(baseSelection, domRiderId);

  assert.equal(getResolvedPlayerRiderIdInSelection(pickDomSelection), domRiderId);
  assert.equal(getSelectedPlayerRoleInSquad(pickDomSelection), 'domestique');

  const { lockedRoster, initialStats } = createTourLockedRosterFromTeamSelection(baseSelection, 'mens');
  const mockSave: StageRaceSaveData = {
    version: 1,
    division: 'mens',
    phase: 'between-stages',
    difficulty: 'normal',
    updatedAt: Date.now(),
    playerRiderId: baseSelection.riderIds[0],
    teamSelection: baseSelection,
    tour: {
      id: 'test-tour',
      name: 'Test Tour',
      description: 'Test',
      stages: [],
    },
    currentStageIndex: 0,
    completedStages: [],
    lockedRoster,
    riderStats: initialStats,
  };

  const syncedSave = syncStageRaceSaveWithTeamSelection(mockSave, pickDomSelection);
  const stagePeloton = instantiateStagePelotonFromRoster(
    syncedSave.lockedRoster,
    syncedSave.riderStats,
    syncedSave.focusedRiderId
  );
  const activePlayer = stagePeloton.find((r) => r.isPlayer);
  assert.ok(activePlayer);
  assert.equal(activePlayer.teamRole, 'domestique');
});

test('evaluatePlayerDomestiqueDsOrder issues identical orders to AI domestique tactics across key race situations', () => {
  const baseSelection = buildDefaultStageRaceTeamSelection('pro-tadej-pogacar', 'mens');
  const domSelection = setPlayerDomestiqueMode(baseSelection, true);
  const peloton = createCustomTeamPeloton(domSelection, 'mens');
  const route = makeFlatRoute(40);
  const profile = analyzeStageProfile(route);

  const userSquad = peloton.filter((r) => r.isUserTeam);
  const defaultJobs = assignDefaultJobsToSquad(userSquad, route);
  for (const r of peloton) {
    if (defaultJobs[r.id]) {
      r.stageJob = defaultJobs[r.id];
    }
  }

  const player = peloton.find((r) => r.isPlayer)!;
  const aiL1 = peloton.find((r) => r.isUserTeam && r.teamRole === 'leader')!;
  assert.equal(player.teamRole, 'domestique');

  // 1. Protect L1 in same group -> Shield & Escort L1
  player.stageJob = 'protect-leader';
  for (const r of peloton) {
    r.distance = 5000;
    r.speed = 11.5;
  }
  let groups = partitionPelotonGroups(peloton);
  let order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'protect-escort');
  assert.equal(order.targetRole, 'draft');
  assert.match(order.directiveTitle, /SHIELD & ESCORT L1/);
  assert.match(order.zoneLabel, /^Z[1-6]$/, 'zoneLabel should use concise Z1-Z6 format');
  assert.match(order.message, /\bZ[1-6]\b/, 'DS message should include concise Z1-Z6 zone target');

  // 2. Protector stranded in group AHEAD of L1 outside final 800m -> Z1 Drop-Back order
  player.distance = 8500;
  aiL1.distance = 8100;
  for (const r of peloton) {
    if (r.id !== player.id && r.id !== aiL1.id) {
      r.distance = r.bib % 2 === 0 ? 8500 : 8100;
    }
  }
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'drop-back-protector');
  assert.equal(order.targetRole, 'recover');
  assert.equal(order.urgency, 'urgent');
  assert.equal(order.zoneLabel, 'Z1');
  assert.match(order.message, /\bZ1\b/);

  // Verify AI decision engine gives the exact same 'recover' role when player is not trainer-controlled
  player.isTrainerControlled = false;
  const aiDecision = updateAiRiderDecisions(player, peloton, groups, 0.5, 'sit-in', []);
  assert.equal(aiDecision.role, 'recover', 'AI decision engine also drops player domestique back in Z1');

  // 3. Protector split BEHIND L1's group -> Bridge up to L1
  for (const r of peloton) {
    r.distance = 12000;
  }
  player.distance = 11700;
  // Add a companion with player so player is in Group 2
  const companion = peloton.find((r) => !r.isUserTeam)!;
  companion.distance = 11700;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'bridge-to-leader');
  assert.equal(order.targetRole, 'bridge');

  // 4. Breakaway stage job in unified peloton -> Attack to form breakaway
  for (const r of peloton) {
    r.distance = 10000;
  }
  player.stageJob = 'breakaway';
  player.wPrimeBal = player.wPrimeMax;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'breakaway-launch');
  assert.equal(order.targetRole, 'attack');

  // 5. Mark GC stage job when top rival attacks -> Follow Attack
  player.stageJob = 'mark-gc';
  const topRival = peloton
    .filter((r) => !r.isUserTeam && r.teamRole === 'leader')
    .sort((a, b) => (b.rating || 0) - (a.rating || 0))[0]!;
  topRival.gcRank = 1;
  topRival.targetRole = 'attack';
  topRival.power = topRival.criticalPower * 1.45;
  topRival.distance = player.distance + 4;
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'sit-in',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.equal(order.id, 'mark-rival-attack');
  assert.equal(order.targetRole, 'follow-attack');

  // 6. Lead-Out Team Order ('chase') -> Lead-Out Pilot or Windbreaker
  topRival.targetRole = 'draft';
  topRival.power = topRival.criticalPower * 0.75;
  player.stageJob = 'protect-leader';
  groups = partitionPelotonGroups(peloton);
  order = evaluatePlayerDomestiqueDsOrder({
    player,
    allRiders: peloton,
    groups,
    playerTeamOrder: 'chase',
    totalDistanceKm: 40,
    stageProfile: profile,
  });
  assert.ok(order);
  assert.ok(
    order.id === 'leadout-pilot' || order.id === 'leadout-windbreaker' || order.id === 'leadout-reserve',
    `Expected leadout order, got ${order.id}`
  );
});
