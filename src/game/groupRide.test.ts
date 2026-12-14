/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GROUP_RIDE_COMPANION_PRESETS,
  GROUP_RIDE_DEFAULT_COMPANIONS,
  GROUP_RIDE_DEFAULT_ORDER,
  GROUP_RIDE_MAX_PULL_DURATION_SEC,
  GROUP_RIDE_MIN_PULL_DURATION_SEC,
  GROUP_RIDE_ORDER_OPTIONS,
  GROUP_RIDE_PULL_DURATION_SEC,
  GROUP_RIDE_REGROUP_DELAY_SEC,
  GROUP_RIDE_REGROUP_FRONT_Z1_RATIO,
  GROUP_RIDE_REGROUP_CHASE_Z4_RATIO,
  GROUP_RIDE_TEAM_SIZE,
  clampGroupRidePullDuration,
  computeGroupRidePullWatts,
  computeGroupRideWarmupMatchWatts,
  formatGroupRidePullDuration,
  getGroupRideOrderForShortcut,
  getGroupRideOrderMeta,
  getGroupRidePullMultiplier,
  selectClosestRatingTeammates,
  stepGroupRidePullDuration,
  updateGroupRideRegroupState,
} from './groupRide.ts';
import {
  buildDefaultGroupRideSelection,
  calculateRiderRating,
  createConfiguredPeloton,
  getRosterForDivision,
} from './roster.ts';
import { partitionPelotonGroups, updateAllRidersDraft, updateGroupPacelines } from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { stepPhysics } from './physics.ts';
import { createInactiveNeutralPaceCar } from './paceCar.ts';
import { TeamOrder } from './types.ts';

test('selectClosestRatingTeammates returns 8 closest-rated same-team riders by default and clamps cleanly on small squads', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const sameTeamCount = mensRoster.filter((r) => r.team === playerPro.team && r.id !== playerPro.id).length;
  assert.ok(sameTeamCount >= 8, `Expected >=8 teammates on ${playerPro.team}`);

  const picked = selectClosestRatingTeammates(
    playerPro,
    mensRoster,
    (pro) => calculateRiderRating(pro).rating
  );
  assert.equal(picked.length, GROUP_RIDE_DEFAULT_COMPANIONS);
  assert.equal(picked.length, 8);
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

test('createConfiguredPeloton with makeup=group-ride spawns 9 same-team riders (1 player + 8 companions) by default', () => {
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

test('Group Ride order multipliers, defaults, and shortcuts map keys 1-5 accurately', () => {
  const sampleRider = { criticalPower: 400, maxSprintPower: 1100 };

  assert.equal(GROUP_RIDE_DEFAULT_ORDER, 'warmup');
  assert.equal(GROUP_RIDE_ORDER_OPTIONS.length, 5);
  assert.equal(getGroupRideOrderMeta(undefined).order, 'warmup');

  assert.equal(getGroupRideOrderForShortcut('1'), 'warmup');
  assert.equal(getGroupRideOrderMeta('warmup').label, 'Warmup / Cooldown');
  assert.equal(getGroupRideOrderMeta('warmup').hudZoneBadge, 'WARMUP');
  assert.equal(getGroupRideOrderMeta('warmup').matchPlayerSpeed, true);
  assert.equal(getGroupRidePullMultiplier('warmup'), 0.60);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'warmup'), 240);

  assert.equal(getGroupRideOrderForShortcut('2'), 'work');
  assert.equal(getGroupRidePullMultiplier('work'), 0.75);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'work'), 300);
  assert.equal(getGroupRideOrderMeta('work').label, 'Easy Z2');

  assert.equal(getGroupRideOrderForShortcut('3'), 'sit-in');
  assert.equal(getGroupRidePullMultiplier('sit-in'), 0.90);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'sit-in'), 360);
  assert.equal(getGroupRideOrderMeta('sit-in').label, 'Tempo');

  assert.equal(getGroupRideOrderForShortcut('4'), 'chase');
  assert.equal(getGroupRidePullMultiplier('chase'), 1.00);
  assert.equal(computeGroupRidePullWatts(sampleRider, 'chase'), 400);
  assert.equal(getGroupRideOrderMeta('chase').label, 'Threshold');

  assert.equal(getGroupRideOrderForShortcut('5'), 'break');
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
      r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, 3.5 * dt);
    }
  }

  assert.ok(
    pullersSeen.size >= 3,
    `Expected >=3 distinct pullers rotating 30s turns over 100s, got ${pullersSeen.size}`
  );
  assert.equal(groups.length, 1, 'All 9 training riders should stay together in a single training paceline');
});

test('clampGroupRidePullDuration, stepGroupRidePullDuration, and formatGroupRidePullDuration handle 15s-2m bounds cleanly', () => {
  assert.equal(GROUP_RIDE_MIN_PULL_DURATION_SEC, 15);
  assert.equal(GROUP_RIDE_MAX_PULL_DURATION_SEC, 120);
  assert.equal(clampGroupRidePullDuration(undefined), 30);
  assert.equal(clampGroupRidePullDuration(5), 15);
  assert.equal(clampGroupRidePullDuration(22), 15);
  assert.equal(clampGroupRidePullDuration(23), 30);
  assert.equal(clampGroupRidePullDuration(180), 120);

  assert.equal(stepGroupRidePullDuration(15, -1), 15);
  assert.equal(stepGroupRidePullDuration(15, 1), 30);
  assert.equal(stepGroupRidePullDuration(45, 1), 60);
  assert.equal(stepGroupRidePullDuration(120, 1), 120);

  assert.equal(formatGroupRidePullDuration(15), '15s');
  assert.equal(formatGroupRidePullDuration(45), '45s');
  assert.equal(formatGroupRidePullDuration(60), '1m');
  assert.equal(formatGroupRidePullDuration(75), '1m 15s');
  assert.equal(formatGroupRidePullDuration(105), '1m 45s');
  assert.equal(formatGroupRidePullDuration(120), '2m');
});

test('createConfiguredPeloton supports flexible groupRideRiderIds from solo (1) up to full squad (>11)', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const fullTeam = mensRoster.filter((r) => r.team === playerPro.team);
  assert.ok(fullTeam.length > 15, `Expected >15 riders on ${playerPro.team}`);

  // Solo 1 rider
  const solo = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: [playerPro.id],
  });
  assert.equal(solo.length, 1);
  assert.equal(solo[0].isPlayer, true);
  assert.equal(solo[0].raceMode, 'group-ride');

  // Custom 4-rider subset
  const custom4Ids = fullTeam.slice(0, 4).map((r) => r.id);
  const custom4 = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: custom4Ids[0],
    groupRideRiderIds: custom4Ids,
  });
  assert.equal(custom4.length, 4);
  assert.equal(custom4.filter((r) => r.isPlayer).length, 1);
  assert.ok(custom4.every((r) => r.raceMode === 'group-ride' && r.isUserTeam));

  // Full team (>15 riders)
  const fullSpawn = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: fullTeam.map((r) => r.id),
  });
  assert.equal(fullSpawn.length, fullTeam.length);

  // Default selection helper populates valid team + player + 8 default companions (9 total)
  const defSel = buildDefaultGroupRideSelection(playerPro.id, 'mens');
  assert.equal(defSel.teamName, playerPro.team);
  assert.equal(defSel.playerRiderId, playerPro.id);
  assert.equal(defSel.riderIds.length, 9);
  assert.ok(defSel.riderIds.includes(playerPro.id));
  assert.deepEqual([...GROUP_RIDE_COMPANION_PRESETS], [3, 5, 8, 12]);
});

test('updateGroupPacelines respects custom pull durations (15s to 120s) and updates live mid-ride', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const teamIds = mensRoster.filter((r) => r.team === playerPro.team).slice(0, 4).map((r) => r.id);

  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: teamIds,
  });
  riders.forEach((r, idx) => {
    if (r.isPlayer) r.isTrainerControlled = false;
    r.distance = 1000 - idx * 1.8;
    r.speed = 11.0;
  });

  let groups = partitionPelotonGroups(riders, []);
  updateAllRidersDraft(riders);
  updateGroupPacelines(groups, riders, 0.25, 'work', 15);
  assert.equal(groups[0]?.pacelineState?.pullDuration, 15);

  const firstPullerId = groups[0]?.pacelineState?.activePullerId;
  // Advance 16s with 15s pull duration -> should rotate before 30s
  for (let i = 0; i < 64; i++) {
    groups = partitionPelotonGroups(riders, groups);
    updateAllRidersDraft(riders);
    updateGroupPacelines(groups, riders, 0.25, 'work', 15);
  }
  assert.notEqual(groups[0]?.pacelineState?.activePullerId, firstPullerId);

  // Switch live mid-ride to 120s (2m) -> active pullDuration immediately updates to 120s
  updateGroupPacelines(groups, riders, 0.25, 'work', 120);
  assert.equal(groups[0]?.pacelineState?.pullDuration, 120);
});

test('Group Training Ride activates Regroup Mode after >30s split (front group -> Z1, trailing group -> Z4) and resumes when reunited', () => {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const teamIds = mensRoster.filter((r) => r.team === playerPro.team).slice(0, 6).map((r) => r.id);

  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: teamIds,
  });
  riders.forEach((r, idx) => {
    if (r.isPlayer) r.isTrainerControlled = false;
    // Front 3 riders at 2120m, trailing 3 riders separated at 2000m (120m split)
    r.distance = idx < 3 ? 2120 - idx * 2.0 : 2000 - (idx - 3) * 2.0;
    r.speed = 10.5;
    r.currentGradient = 0;
  });

  const neutralCar = createInactiveNeutralPaceCar();
  let groups = partitionPelotonGroups(riders, []);
  assert.equal(groups.length, 2, 'Two separate groups formed cleanly');

  // At 20s split (<= 30s): Regroup Mode has NOT activated yet
  const s20 = updateGroupRideRegroupState(groups, riders, 20);
  assert.equal(s20.regroupActive, false);
  assert.equal(s20.splitTimerSec, 20);

  // Advance another 11s (31s total > 30s): Regroup Mode triggers!
  const s31 = updateGroupRideRegroupState(groups, riders, 11);
  assert.equal(GROUP_RIDE_REGROUP_DELAY_SEC, 30);
  assert.equal(s31.regroupActive, true);
  assert.equal(s31.justActivated, true);

  // Front group riders drop into Z1 (<= 55% CP, role='recover')
  const frontRiders = riders.filter((r) => groups[0].riderIds.includes(r.id));
  for (const r of frontRiders) {
    const dec = updateAiRiderDecisions(r, riders, groups, 0.25, 'break', [], neutralCar);
    assert.equal(dec.role, 'recover', 'Front group enters Z1 waiting mode');
    assert.ok(
      dec.targetPower <= Math.round(r.criticalPower * GROUP_RIDE_REGROUP_FRONT_Z1_RATIO),
      `Front group waits at Z1 (<= ${Math.round(r.criticalPower * 0.55)}W), got ${dec.targetPower}W`
    );
  }

  // Trailing group riders chase in Z4 (up to 100% CP, role='bridge')
  const trailRiders = riders.filter((r) => groups[1].riderIds.includes(r.id));
  for (const r of trailRiders) {
    const dec = updateAiRiderDecisions(r, riders, groups, 0.25, 'work', [], neutralCar);
    assert.equal(dec.role, 'bridge', 'Trailing group chases to catch up in Z4');
    assert.ok(
      dec.targetPower >= Math.round(r.criticalPower * 0.72) &&
        dec.targetPower <= Math.round(r.criticalPower * Math.max(1.04, GROUP_RIDE_REGROUP_CHASE_Z4_RATIO)),
      `Trailing rider pushes Z4 catch-up watts, got ${dec.targetPower}W`
    );
  }

  // Once trailing riders catch up into 1 unified group -> Regroup Mode resolves cleanly and resumes selected pace order
  riders.forEach((r, idx) => {
    r.distance = 2500 - idx * 1.8;
  });
  groups = partitionPelotonGroups(riders, groups);
  assert.equal(groups.length, 1);
  const sReunited = updateGroupRideRegroupState(groups, riders, 0.25);
  assert.equal(sReunited.regroupActive, false);
  assert.equal(sReunited.justResolved, true);
  assert.equal(sReunited.splitTimerSec, 0);
});

test('Warmup / Cooldown mode matches a live player across slow warmup, ramp-up, and 0W cooldown', () => {
  const sampleAi = {
    speed: 7.0,
    distance: 1004,
    weightKg: 70,
    bikeWeightKg: 8,
    currentGradient: 0,
    cdaBase: 0.31,
    draftBenefit: 0,
    criticalPower: 380,
    maxSprintPower: 1100,
    isBonked: false,
  };

  // Direct physics helper checks:
  // 1) Slow player at 7.0 m/s (~25 km/h) -> gentle wattage well below Z2 (75% of 380W = 285W)
  const steadySlowWatts = computeGroupRideWarmupMatchWatts({
    rider: sampleAi,
    player: { speed: 7.0, distance: 1000, power: 110 },
    groupSize: 6,
  });
  assert.ok(
    steadySlowWatts >= 60 && steadySlowWatts <= 150,
    `Expected gentle steady warmup watts around 100W at 25 km/h, got ${steadySlowWatts}W`
  );

  // 2) Player coasting to a stop -> AI drops cleanly to 0W
  const coastWatts = computeGroupRideWarmupMatchWatts({
    rider: { ...sampleAi, speed: 5.5, distance: 1005 },
    player: { speed: 1.8, distance: 1000, power: 0 },
    groupSize: 6,
  });
  assert.equal(coastWatts, 0, 'AI should coast at 0W when player stops pedaling');

  // 3) Player accelerates ahead -> AI raises power to catch back up
  const catchUpWatts = computeGroupRideWarmupMatchWatts({
    rider: { ...sampleAi, speed: 8.0, distance: 990 },
    player: { speed: 10.5, distance: 1000, power: 290 },
    groupSize: 6,
  });
  assert.ok(
    catchUpWatts > steadySlowWatts + 120,
    `Expected catch-up power (${catchUpWatts}W) to exceed slow steady power (${steadySlowWatts}W)`
  );

  // Full multi-phase physics simulation with a live trainer-controlled player + 5 AI teammates
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster.find((r) => r.name.includes('Pogačar')) || mensRoster[0];
  const teamIds = mensRoster.filter((r) => r.team === playerPro.team).slice(0, 6).map((r) => r.id);

  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: teamIds,
  });
  riders.forEach((r, idx) => {
    r.distance = 1000 - idx * 2.0;
    r.speed = 6.5;
    r.currentGradient = 0;
    if (r.isPlayer) {
      r.isTrainerControlled = true;
    }
  });

  const player = riders.find((r) => r.isPlayer)!;
  const aiTeammates = riders.filter((r) => !r.isPlayer);
  const neutralCar = createInactiveNeutralPaceCar();
  let groups = partitionPelotonGroups(riders, []);
  const dt = 0.25;

  const stepPhase = (seconds: number, playerWatts: number) => {
    const steps = Math.round(seconds / dt);
    for (let s = 0; s < steps; s++) {
      groups = partitionPelotonGroups(riders, groups);
      updateAllRidersDraft(riders);
      updateGroupPacelines(groups, riders, dt, 'warmup', 30);

      for (const r of riders) {
        if (r.isPlayer) {
          r.power = playerWatts;
          r.targetPower = playerWatts;
          r.posture = 'hoods';
        } else {
          const ai = updateAiRiderDecisions(r, riders, groups, dt, 'warmup', [], neutralCar);
          r.targetRole = ai.role;
          r.posture = ai.posture;
          r.power = ai.targetPower;
        }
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
  };

  // Phase 1: Easy 110W warmup spin (25s) — group matches player's slow speed & stays unified
  stepPhase(25, 110);
  const avgAiSpeedPhase1 =
    aiTeammates.reduce((acc, r) => acc + r.speed, 0) / aiTeammates.length;
  assert.ok(
    Math.abs(avgAiSpeedPhase1 - player.speed) <= 0.8,
    `Phase 1 (easy warmup): AI avg speed (${(avgAiSpeedPhase1 * 3.6).toFixed(1)} km/h) should match player (${(player.speed * 3.6).toFixed(1)} km/h)`
  );
  assert.equal(groups.length, 1, 'Group should remain together during slow warmup');

  // Phase 2: Player ramps up to 310W (25s) — group speeds up smoothly to match player
  stepPhase(25, 310);
  const avgAiSpeedPhase2 =
    aiTeammates.reduce((acc, r) => acc + r.speed, 0) / aiTeammates.length;
  assert.ok(
    avgAiSpeedPhase2 > avgAiSpeedPhase1 + 2.0,
    `Phase 2 (ramp-up): AI avg speed should increase noticeably (${(avgAiSpeedPhase1 * 3.6).toFixed(1)} -> ${(avgAiSpeedPhase2 * 3.6).toFixed(1)} km/h)`
  );
  assert.ok(
    Math.abs(avgAiSpeedPhase2 - player.speed) <= 0.9,
    `Phase 2 (ramp-up): AI avg speed (${(avgAiSpeedPhase2 * 3.6).toFixed(1)} km/h) should track player (${(player.speed * 3.6).toFixed(1)} km/h)`
  );
  assert.equal(groups.length, 1, 'Group should stay together during ramp-up');

  // Phase 3: Player coasts at 0W cooldown (20s) — group eases off and slows down with player
  stepPhase(20, 0);
  const avgAiSpeedPhase3 =
    aiTeammates.reduce((acc, r) => acc + r.speed, 0) / aiTeammates.length;
  assert.ok(
    avgAiSpeedPhase3 < avgAiSpeedPhase2 - 2.0,
    `Phase 3 (cooldown): AI avg speed should drop cleanly (${(avgAiSpeedPhase2 * 3.6).toFixed(1)} -> ${(avgAiSpeedPhase3 * 3.6).toFixed(1)} km/h)`
  );
  assert.ok(
    Math.abs(avgAiSpeedPhase3 - player.speed) <= 1.0,
    `Phase 3 (cooldown): AI avg speed (${(avgAiSpeedPhase3 * 3.6).toFixed(1)} km/h) should slow with player (${(player.speed * 3.6).toFixed(1)} km/h)`
  );
  const maxDistFromPlayer = Math.max(
    ...aiTeammates.map((r) => Math.abs(r.distance - player.distance))
  );
  assert.ok(
    maxDistFromPlayer <= 25,
    `All teammates should stay close to player during cooldown (max gap ${maxDistFromPlayer.toFixed(1)}m)`
  );
});

