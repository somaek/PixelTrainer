/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUP_RIDE_PULL_DURATION_SEC,
  GROUP_RIDE_TEAM_SIZE,
  computeGroupRidePullWatts,
  getGroupRideOrderMeta,
  getGroupRidePullMultiplier,
  selectClosestRatingTeammates,
} from './groupRide.ts';
import {
  calculateRiderRating,
  createConfiguredPeloton,
  getRosterForDivision,
} from './roster.ts';
import { partitionPelotonGroups, updateAllRidersDraft, updateGroupPacelines } from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { stepPhysics } from './physics.ts';
import { createInactiveNeutralPaceCar } from './paceCar.ts';
import { TeamOrder } from './types.ts';

test('selectClosestRatingTeammates returns 10 closest-rated same-team riders and clamps cleanly on small squads', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const sameTeamCount = mensRoster.filter((r) => r.team === playerPro.team && r.id !== playerPro.id).length;
  assert.ok(sameTeamCount >= 10, `Expected >=10 teammates on ${playerPro.team}`);

  const picked = selectClosestRatingTeammates(
    playerPro,
    mensRoster,
    (pro) => calculateRiderRating(pro).rating
  );
  assert.equal(picked.length, 10);
  assert.ok(picked.every((r) => r.team === playerPro.team));
  assert.ok(picked.every((r) => r.id !== playerPro.id));

  // Verify diffs are non-decreasing (closest rating first)
  const playerRating = calculateRiderRating(playerPro).rating;
  const diffs = picked.map((r) => Math.abs(calculateRiderRating(r).rating - playerRating));
  for (let i = 1; i < diffs.length; i++) {
    assert.ok(diffs[i] >= diffs[i - 1] - 0.0001, 'Teammates should be ordered by closest rating');
  }

  // Verify small squad clamping never mixes riders from another team
  const womensRoster = getRosterForDivision('womens');
  const teamCounts = new Map<string, number>();
  for (const r of womensRoster) {
    teamCounts.set(r.team, (teamCounts.get(r.team) || 0) + 1);
  }
  const smallTeamRider = womensRoster.find((r) => (teamCounts.get(r.team) || 0) < 11);
  assert.ok(smallTeamRider, 'Expected at least one smaller women dev/continental squad');
  const smallPicked = selectClosestRatingTeammates(
    smallTeamRider,
    womensRoster,
    (pro) => calculateRiderRating(pro).rating
  );
  const expectedSmallCount = (teamCounts.get(smallTeamRider.team) || 1) - 1;
  assert.equal(smallPicked.length, expectedSmallCount);
  assert.ok(smallPicked.every((r) => r.team === smallTeamRider.team));
});

test('createConfiguredPeloton with makeup=group-ride spawns 11 same-team riders with non-competitive group-ride state', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster[0];

  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
  });

  assert.equal(riders.length, GROUP_RIDE_TEAM_SIZE);
  assert.ok(riders.every((r) => r.team === playerPro.team));
  assert.ok(riders.every((r) => r.isUserTeam === true));
  assert.ok(riders.every((r) => r.raceMode === 'group-ride'));
  assert.ok(riders.every((r) => r.teamRole === 'domestique'));
  assert.ok(riders.every((r) => r.targetRole === 'pull'));

  const playerRiders = riders.filter((r) => r.isPlayer);
  assert.equal(playerRiders.length, 1);
  assert.equal(playerRiders[0].id, 'player');
  assert.equal(playerRiders[0].name, playerPro.name);
});

test('Group Ride order multipliers and wattage computations map keys 1-4 accurately', () => {
  const sampleRider = { criticalPower: 400, maxSprintPower: 1100 };

  assert.equal(getGroupRidePullMultiplier('work'), 0.75);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'work'), 300);
  assert.equal(getGroupRideOrderMeta('work').label, 'Easy Z2');

  assert.equal(getGroupRidePullMultiplier('sit-in'), 0.90);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'sit-in'), 360);
  assert.equal(getGroupRideOrderMeta('sit-in').label, 'Tempo');

  assert.equal(getGroupRidePullMultiplier('chase'), 1.00);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'chase'), 400);
  assert.equal(getGroupRideOrderMeta('chase').label, 'Threshold');

  assert.equal(getGroupRidePullMultiplier('break'), 1.15);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'break'), 460);
  assert.equal(getGroupRideOrderMeta('break').label, 'TTT');
});

test('createInactiveNeutralPaceCar stays disabled for group rides', () => {
  const car = createInactiveNeutralPaceCar();
  assert.equal(car.active, false);
});

test('Team Group Ride runs a steady 30s rotating paceline obeying orders 1-4 with zero attacks or harmony collapse', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];

  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
  });
  riders.forEach((r) => {
    if (r.isPlayer) r.isTrainerControlled = false;
  });

  // Pack all 11 riders tightly together at steady Z2 rolling speed
  riders.forEach((r, idx) => {
    r.distance = 2000 - idx * 1.8;
    r.speed = 11.2;
    r.currentGradient = 0;
  });

  const neutralCar = createInactiveNeutralPaceCar();
  const pullersSeen = new Set<string>();
  const orders: TeamOrder[] = ['work', 'sit-in', 'chase', 'break'];

  // Verify immediate pull wattage response for each of the 4 Team Orders
  let groups = partitionPelotonGroups(riders, []);
  updateAllRidersDraft(riders);
  updateGroupPacelines(groups, riders, 0.25, 'work');
  const initialPullerId = groups[0]?.pacelineState?.activePullerId;
  assert.ok(initialPullerId, 'Paceline state must initialize with an active puller');
  assert.equal(groups[0]?.pacelineState?.pullDuration, GROUP_RIDE_PULL_DURATION_SEC);

  for (const order of orders) {
    const puller = riders.find((r) => r.id === initialPullerId)!;
    const aiOut = updateAiRiderDecisions(puller, riders, groups, 0.25, order, [], neutralCar);
    const expectedWatts = computeGroupRidePullWatts(puller, order);
    assert.equal(
      aiOut.targetPower,
      expectedWatts,
      `Puller wattage under order '${order}' should equal ${expectedWatts}W`
    );
    assert.notEqual(aiOut.role, 'attack');
  }

  // Simulate 100 seconds at 0.25s steps (~3.3 rotations of 30s pulls) under Tempo ('sit-in')
  const dt = 0.25;
  const totalSteps = Math.round(100 / dt);
  for (let step = 0; step < totalSteps; step++) {
    groups = partitionPelotonGroups(riders, groups);
    updateAllRidersDraft(riders);
    updateGroupPacelines(groups, riders, dt, 'sit-in');

    if (groups[0]?.pacelineState?.activePullerId) {
      pullersSeen.add(groups[0].pacelineState.activePullerId);
    }

    for (const r of riders) {
      assert.equal(r.harmony, 100, 'Group ride harmony must remain 100');
      const ai = updateAiRiderDecisions(r, riders, groups, dt, 'sit-in', [], neutralCar);
      assert.notEqual(ai.role, 'attack', 'AI must never launch competitive attacks in group ride');
      r.targetRole = ai.role;
      r.posture = ai.posture;
      r.power = ai.targetPower;
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }
  }

  assert.ok(
    pullersSeen.size >= 3,
    `Expected >=3 distinct pullers rotating 30s turns over 100s, got ${pullersSeen.size}`
  );
  assert.equal(groups.length, 1, 'All 11 teammates should stay together in a single training paceline');
});
