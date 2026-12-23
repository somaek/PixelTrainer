/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAINGANG_ADVANCING_LANE_M,
  CHAINGANG_BIKE_LENGTH_M,
  CHAINGANG_BOTTOM_GRACE_MIN_DRAFT,
  CHAINGANG_BOTTOM_GRACE_SEC,
  CHAINGANG_BOTTOM_TRIGGER_M,
  CHAINGANG_INTENSITY_PRESETS,
  CHAINGANG_RECOVERING_LANE_M,
  CHAINGANG_REGROUP_CHASE_CP_RATIO,
  CHAINGANG_REGROUP_DELAY_SEC,
  CHAINGANG_REGROUP_LEADER_CP_RATIO,
  CHAINGANG_REGROUP_LINE_LANE_M,
  CHAINGANG_REGROUP_WAIT_CP_RATIO,
  CHAINGANG_SPEED_DELTA_MPS,
  CHAINGANG_TOP_CENTER_CLEARANCE_M,
  computeChaingangBottomGraceDraftFloor,
  computeChaingangCruiseSpeedMps,
  computeChaingangRegroupOrderIds,
  enterChaingangRegroup,
  exitChaingangToPaceline,
  getChaingangIntensityForShortcut,
  getChaingangIntensityMeta,
  initChaingangState,
  initTrainingPacelineState,
  isChaingangField,
  isChaingangRegroupMode,
  isTrainingPacelineState,
  launchChaingangRoll,
  stepChaingangGroup,
  switchConveyorToPaceline,
  triggerConveyorRotateOff,
} from './chaingang.ts';
import { createConfiguredPeloton, getRosterForDivision } from './roster.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  applyBlockedPowerGovernor,
  partitionPelotonGroups,
  updateAllRidersDraft,
} from './drafting.ts';
import { stepAiPowerRamp, updateAiRiderDecisions } from './ai.ts';
import { createInactiveNeutralPaceCar } from './paceCar.ts';
import { stepPhysics } from './physics.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import type { CourseRoute, GroupChaingangState, PelotonGroup, RiderState } from './types.ts';

function buildChaingangTestSquad(count = 6, playerCp = 380): RiderState[] {
  const mensRoster = getRosterForDivision('mens');
  const playerPro = mensRoster[0];
  const squadIds = mensRoster
    .filter((r) => r.team === playerPro.team)
    .slice(0, count)
    .map((r) => r.id);
  const riders = createConfiguredPeloton({
    division: 'mens',
    makeup: 'group-ride',
    playerRiderId: playerPro.id,
    groupRideRiderIds: squadIds,
  });
  const player = riders.find((r) => r.isPlayer);
  if (player) {
    player.criticalPower = playerCp;
  }
  return riders;
}

function makeSimpleGroup(
  riders: RiderState[],
  chaingangState?: ReturnType<typeof initChaingangState>,
  id = 'grp-1'
): PelotonGroup {
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  return {
    id,
    name: id,
    riderIds: riders.map((r) => r.id),
    leaderId: sorted[0]?.id ?? riders[0]?.id ?? 'player',
    leadDistance: sorted[0]?.distance ?? 0,
    avgSpeed: riders.reduce((s, r) => s + r.speed, 0) / Math.max(1, riders.length),
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    harmony: 100,
    chaingangState,
  };
}

test('intensity presets scale FTP/CP target speed cleanly on flat and climbing gradients', () => {
  assert.equal(CHAINGANG_INTENSITY_PRESETS.length, 3);
  assert.equal(getChaingangIntensityForShortcut('1'), 'endurance');
  assert.equal(getChaingangIntensityForShortcut('2'), 'tempo');
  assert.equal(getChaingangIntensityForShortcut('3'), 'smashfest');
  assert.equal(getChaingangIntensityForShortcut('4'), null);
  assert.equal(getChaingangIntensityMeta('tempo').zoneSummary, 'Zone 3 / SS');

  const riders = buildChaingangTestSquad(6, 360);
  const flatEndurance = computeChaingangCruiseSpeedMps(riders, 'endurance', 0);
  const flatTempo = computeChaingangCruiseSpeedMps(riders, 'tempo', 0);
  const flatSmash = computeChaingangCruiseSpeedMps(riders, 'smashfest', 0);

  assert.ok(flatEndurance < flatTempo && flatTempo < flatSmash, 'Higher intensity presets must increase cruise speed');

  const climbEndurance = computeChaingangCruiseSpeedMps(riders, 'endurance', 0.06);
  assert.ok(climbEndurance < flatEndurance - 3.0, 'Steep climb gradient should calibrate cruise speed downward');
});

test('initChaingangState partitions squad into right-lane ADVANCING (+0.55m) and left-lane RECOVERING (-0.55m)', () => {
  const riders = buildChaingangTestSquad(6);
  const cgState = initChaingangState(riders, 'endurance', 0);

  assert.equal(isChaingangField(riders), true);
  assert.equal(cgState.intensity, 'endurance');
  assert.equal(cgState.smoothnessScore, 100);

  const adv = riders.filter((r) => r.chaingangPhase === 'ADVANCING');
  const rec = riders.filter((r) => r.chaingangPhase === 'RECOVERING');
  assert.ok(adv.length >= 3 && rec.length >= 2, 'Should initialize both advancing and recovering lanes');

  for (const r of adv) {
    assert.equal(r.chaingangLaneTargetM, CHAINGANG_ADVANCING_LANE_M);
    assert.ok(Math.abs(r.speed - (cgState.cruiseSpeedMps + CHAINGANG_SPEED_DELTA_MPS)) < 0.05);
  }
  for (const r of rec) {
    assert.equal(r.chaingangLaneTargetM, CHAINGANG_RECOVERING_LANE_M);
    assert.ok(Math.abs(r.speed - (cgState.cruiseSpeedMps - CHAINGANG_SPEED_DELTA_MPS)) < 0.05);
  }

  const player = riders.find((r) => r.isPlayer)!;
  assert.equal(player.chaingangPhase, 'ADVANCING');
  assert.equal(player.chaingangSlot, 1);
});

test('conveyor belt triggers CROSSING_TOP when rear wheel clears leading recovering wheel by 0.0m and CROSSING_BOTTOM near tail', () => {
  const riders = buildChaingangTestSquad(4);
  let cgState = initChaingangState(riders, 'tempo', 0);

  const adv = riders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const rec = riders
    .filter((r) => r.chaingangPhase === 'RECOVERING')
    .sort((a, b) => b.distance - a.distance);

  const advLead = adv[0];
  const advTail = adv[adv.length - 1];
  const recLead = rec[0];

  // Put advLead exactly past the 0.0m rear-wheel clearance threshold ahead of recLead
  advLead.distance = recLead.distance + CHAINGANG_TOP_CENTER_CLEARANCE_M + 0.05;
  // Ensure recLead is still comfortably ahead of advTail so bottom jump doesn't fire on same rider
  advTail.distance = recLead.distance - 4.0;

  let res = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'tempo',
    dtSeconds: 0.05,
  });
  cgState = res.state;

  assert.equal(advLead.chaingangPhase, 'CROSSING_TOP');
  assert.equal(advLead.chaingangLaneTargetM, CHAINGANG_RECOVERING_LANE_M);

  // Settle advLead across into RECOVERING lane
  advLead.lane3dM = CHAINGANG_RECOVERING_LANE_M;
  res = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'tempo',
    dtSeconds: 0.05,
  });
  cgState = res.state;
  assert.equal(advLead.chaingangPhase, 'RECOVERING');

  // Now move player into RECOVERING tail and advance the fast tail within 1.5m to trigger CROSSING_BOTTOM
  const player = riders.find((r) => r.isPlayer)!;
  player.chaingangPhase = 'RECOVERING';
  player.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
  player.lane3dM = CHAINGANG_RECOVERING_LANE_M;
  const activeAdv = riders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const tailAdv = activeAdv[activeAdv.length - 1];
  player.distance = tailAdv.distance + (CHAINGANG_BOTTOM_TRIGGER_M - 0.15);
  // Keep any other recovering rider ahead of player
  for (const r of riders) {
    if (r.id !== player.id && r.chaingangPhase === 'RECOVERING') {
      r.distance = player.distance + 3.0;
    }
  }

  res = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'tempo',
    dtSeconds: 0.05,
  });
  cgState = res.state;
  assert.equal(player.chaingangPhase, 'CROSSING_BOTTOM');
  assert.equal(player.chaingangLaneTargetM, CHAINGANG_ADVANCING_LANE_M);
  assert.ok(
    (player.chaingangBottomGraceTimerSec ?? 0) >= CHAINGANG_BOTTOM_GRACE_SEC - 0.1,
    'Player should receive 2.0s bottom-jump grace timer upon entering CROSSING_BOTTOM'
  );
  assert.equal(cgState.playerCue.id, 'jump-on');

  // Complete crossing right -> ADVANCING increments rotationCount
  player.lane3dM = CHAINGANG_ADVANCING_LANE_M;
  const prevRot = cgState.rotationCount;
  res = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'tempo',
    dtSeconds: 0.05,
  });
  assert.equal(player.chaingangPhase, 'ADVANCING');
  assert.equal(res.state.rotationCount, prevRot + 1);
});

test('early Jump On HUD cue activates ~1.5s before CROSSING_BOTTOM trigger distance', () => {
  const riders = buildChaingangTestSquad(4);
  const cgState = initChaingangState(riders, 'endurance', 0);
  const player = riders.find((r) => r.isPlayer)!;

  // Place player as last RECOVERING rider ~2.1m ahead of advancing tail (within ~2.75m pre-cue window, > 1.5m trigger)
  player.chaingangPhase = 'RECOVERING';
  player.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
  const adv = riders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const advTail = adv[adv.length - 1];
  for (const r of riders) {
    if (r.id !== player.id && r.chaingangPhase === 'RECOVERING') {
      r.distance = adv[0].distance + 0.5;
    }
  }
  player.distance = advTail.distance + 2.1;

  const res = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'endurance',
    dtSeconds: 0.05,
  });

  assert.equal(player.chaingangPhase, 'RECOVERING');
  assert.equal(res.state.playerCue.id, 'jump-on');
  assert.equal(res.state.playerCue.tone, 'action');
});

test('2.0s bottom-jump grace window supplies >=40% draft benefit up to 3.0m behind advancing tail', () => {
  const riders = buildChaingangTestSquad(4);
  initChaingangState(riders, 'endurance', 0);
  const player = riders.find((r) => r.isPlayer)!;
  const adv = riders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const advTail = adv[adv.length - 1];

  player.chaingangPhase = 'CROSSING_BOTTOM';
  player.chaingangBottomGraceTimerSec = 1.6;
  // 2.6m tire-to-tire behind advancing tail (within 3.0m limit)
  player.distance = advTail.distance - (CHAINGANG_BIKE_LENGTH_M + 2.6);
  player.dist3dM = player.distance;

  const graceDraft = computeChaingangBottomGraceDraftFloor(player, riders);
  assert.ok(graceDraft >= CHAINGANG_BOTTOM_GRACE_MIN_DRAFT);

  // Also confirm updateAllRidersDraft honors the grace floor even laterally offset
  player.lane3dM = CHAINGANG_RECOVERING_LANE_M;
  advTail.lane3dM = CHAINGANG_ADVANCING_LANE_M;
  updateAllRidersDraft(riders);
  assert.ok(
    player.draftBenefit >= CHAINGANG_BOTTOM_GRACE_MIN_DRAFT,
    `Expected draftBenefit >= ${CHAINGANG_BOTTOM_GRACE_MIN_DRAFT}, got ${player.draftBenefit}`
  );

  // Beyond 3.0m gap -> grace floor drops to 0
  player.distance = advTail.distance - (CHAINGANG_BIKE_LENGTH_M + 3.4);
  player.dist3dM = player.distance;
  assert.equal(computeChaingangBottomGraceDraftFloor(player, riders), 0);
});

test('half-wheeling (> +3.5 km/h surge) triggers Ease Up cue, holds AI at disciplined pace for 2.5s, and lowers smoothness', () => {
  const riders = buildChaingangTestSquad(4);
  let cgState = initChaingangState(riders, 'endurance', 0);
  const player = riders.find((r) => r.isPlayer)!;

  // Move player to slot 0 at front and surge +5.0 km/h above cruiseSpeedMps
  player.chaingangPhase = 'ADVANCING';
  player.chaingangSlot = 0;
  player.distance = Math.max(...riders.map((r) => r.distance)) + 2.5;
  player.speed = cgState.cruiseSpeedMps + 5.0 / 3.6;

  // Step 1.0s under half-wheeling surge
  for (let i = 0; i < 10; i++) {
    const res = stepChaingangGroup({
      riders,
      groups: [makeSimpleGroup(riders, cgState)],
      prevState: cgState,
      intensity: 'endurance',
      dtSeconds: 0.1,
    });
    cgState = res.state;
    assert.equal(res.halfWheelHoldActive, true);
    assert.equal(cgState.playerCue.id, 'half-wheeling');
  }
  assert.ok(cgState.smoothnessScore < 99.5, 'Half-wheeling should reduce live smoothness score');

  // Verify advancing AI behind player stays disciplined during the 2.5s hold (doesn't surge to match player's +5 km/h)
  const teammate = riders.find((r) => !r.isPlayer && r.chaingangPhase === 'ADVANCING')!;
  const groups = [makeSimpleGroup(riders, cgState)];
  const paceCar = createInactiveNeutralPaceCar();
  const decision = updateAiRiderDecisions(teammate, riders, groups, 0.1, undefined, undefined, paceCar);
  assert.ok(decision.targetPower > 0 && decision.targetPower < teammate.criticalPower * 1.15);

  // Advance another 2.0s (> 2.5s hold elapsed) -> halfWheelHoldActive lifts
  let lastHold = true;
  for (let i = 0; i < 20; i++) {
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'endurance',
      dtSeconds: 0.1,
    });
    cgState = res.state;
    lastHold = res.halfWheelHoldActive;
  }
  assert.equal(lastHold, false, 'AI hold should lift after 2.5 seconds of sustained surge');
});

test('splitting > 3.0m for > 20s triggers gentle Z1/Z4 regroup and clears when rejoined', () => {
  const riders = buildChaingangTestSquad(4);
  let cgState = initChaingangState(riders, 'tempo', 0);
  const player = riders.find((r) => r.isPlayer)!;

  // Drop player 25m off the back into a second group
  player.distance -= 25;
  const frontRiders = riders.filter((r) => !r.isPlayer);
  const groups: PelotonGroup[] = [
    makeSimpleGroup(frontRiders, cgState, 'grp-1'),
    makeSimpleGroup([player], cgState, 'grp-2'),
  ];

  // Accumulate 20.5 seconds of separation
  let startedRegroup = false;
  for (let i = 0; i < 84; i++) {
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'tempo',
      dtSeconds: 0.25,
    });
    cgState = res.state;
    if (res.justStartedRegroup) startedRegroup = true;
  }

  assert.equal(startedRegroup, true);
  assert.equal(cgState.regroupActive, true);
  assert.equal(cgState.playerCue.id, 'regrouping');

  // Front AI drops to Z1 wait pace
  const frontAi = riders.find((r) => !r.isPlayer)!;
  const paceCar = createInactiveNeutralPaceCar();
  const frontDecision = updateAiRiderDecisions(frontAi, riders, groups, 0.25, undefined, undefined, paceCar);
  assert.equal(
    frontDecision.targetPower,
    Math.round(frontAi.criticalPower * CHAINGANG_REGROUP_WAIT_CP_RATIO)
  );

  // Also verify if an AI rider was dropped behind, it targets Z4 rejoin pace
  const droppedAi = riders.filter((r) => !r.isPlayer)[1];
  droppedAi.distance = player.distance;
  const splitGroups = [
    { ...groups[0], riderIds: [riders.find((r) => !r.isPlayer)!.id] },
    { ...groups[1], riderIds: [player.id, droppedAi.id] },
  ];
  const chaseDecision = updateAiRiderDecisions(droppedAi, riders, splitGroups, 0.25, undefined, undefined, paceCar);
  assert.equal(
    chaseDecision.targetPower,
    Math.round(droppedAi.criticalPower * CHAINGANG_REGROUP_CHASE_CP_RATIO)
  );

  // Rejoin everyone within <= 2.2m -> regroupActive resolves cleanly
  const leadDist = frontAi.distance;
  riders.forEach((r, idx) => {
    r.distance = leadDist - idx * 2.0;
  });
  const rejoinedRes = stepChaingangGroup({
    riders,
    groups: [makeSimpleGroup(riders, cgState)],
    prevState: cgState,
    intensity: 'tempo',
    dtSeconds: 0.25,
  });
  assert.equal(rejoinedRes.justResolvedRegroup, true);
  assert.equal(rejoinedRes.state.regroupActive, false);
});

test('PackPositioning3D steers ADVANCING riders right (+laneM) and RECOVERING riders left (-laneM)', () => {
  const riders = buildChaingangTestSquad(4);
  initChaingangState(riders, 'endurance', 0);

  const route: CourseRoute = {
    id: 'flat-test',
    name: 'Flat Test',
    description: 'Flat test loop',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Start',
        description: 'Flat test road',
        startKm: 0,
        endKm: 10,
        lengthKm: 10,
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
      },
    ],
  };
  const spline = new CourseSpline3D(route);
  const pack = new PackPositioning3D();

  // Step 1.5s cleanly along straight flat road
  for (let i = 0; i < 45; i++) {
    for (const r of riders) {
      r.distance += r.speed * (1 / 30);
    }
    stepChaingangGroup({
      riders,
      groups: partitionPelotonGroups(riders, []),
      intensity: 'endurance',
      dtSeconds: 1 / 30,
    });
    pack.update(riders, spline, 1 / 30, route.totalDistanceKm * 1000);
  }

  const adv = riders.filter((r) => r.chaingangPhase === 'ADVANCING');
  const rec = riders.filter((r) => r.chaingangPhase === 'RECOVERING');
  for (const r of adv) {
    const placement = pack.getPlacement(r.id);
    assert.ok(placement && placement.laneM > 0.25, `Expected ADVANCING laneM > 0.25, got ${placement?.laneM}`);
  }
  for (const r of rec) {
    const placement = pack.getPlacement(r.id);
    assert.ok(placement && placement.laneM < -0.25, `Expected RECOVERING laneM < -0.25, got ${placement?.laneM}`);
  }
});

test('mid-ride switch Paceline -> Chaingang enters Regroup without teleporting and exit returns cleanly to Paceline', () => {
  const riders = buildChaingangTestSquad(5);
  // Assign explicit distinct OVR ratings in scrambled order
  const ratings = [84.5, 92.0, 78.2, 88.4, 81.0];
  riders.forEach((r, idx) => {
    r.rating = ratings[idx];
    r.distance = 1200 - idx * 2.5;
    r.dist3dM = r.distance;
    r.speed = 10.8;
    r.pacelinePhase = idx === 0 ? 'pulling' : 'following';
  });
  const distSnapshot = riders.map((r) => r.distance);
  const speedSnapshot = riders.map((r) => r.speed);
  const groups = [makeSimpleGroup(riders)];

  // Switch Paceline -> Chaingang enters Regroup mode preserving live positions
  const cgState = enterChaingangRegroup({
    riders,
    groups,
    intensity: 'tempo',
  });

  assert.equal(isChaingangField(riders), true);
  assert.equal(isChaingangRegroupMode(cgState), true);
  assert.equal(cgState.intensity, 'tempo');
  riders.forEach((r, idx) => {
    assert.equal(r.distance, distSnapshot[idx], 'Entering Regroup must not teleport distance');
    assert.equal(r.speed, speedSnapshot[idx], 'Entering Regroup must not snap speed');
    assert.equal(r.chaingangPhase, 'REGROUP');
    assert.equal(r.pacelinePhase, undefined);
  });

  // Current road order descending (front-to-back as they already sit)
  const expectedOrder = computeChaingangRegroupOrderIds(riders);
  assert.deepEqual(cgState.regroupOrderIds, expectedOrder);
  assert.deepEqual(
    expectedOrder,
    riders.map((r) => r.id),
    'Regroup should preserve current road order front-to-back'
  );

  // Switch Chaingang -> Paceline clears all chaingang state cleanly
  exitChaingangToPaceline(riders, groups);
  assert.equal(isChaingangField(riders), false);
  assert.equal(groups[0].chaingangState, undefined);
  riders.forEach((r) => {
    assert.equal(r.chaingangPhase, undefined);
    assert.equal(r.chaingangLaneTargetM, undefined);
  });
});

function advanceTestRider(r: RiderState, watts: number, dt: number): void {
  const phys = stepPhysics({
    speedMps: r.speed,
    powerWatts: watts,
    totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
    gradient: r.currentGradient || 0,
    cdaBase: r.cdaBase || 0.31,
    draftReduction: r.draftBenefit || 0,
    posture: r.posture || 'hoods',
    dtSeconds: dt,
  });
  r.speed = phys.nextSpeedMps;
  r.distance += phys.distanceTraveledMeters;
  r.dist3dM = r.distance;
}

test('[5] Regroup lines up AI squad single-file in current road order with front rider riding 60% CP and holds until [6] Roll', () => {
  const riders = buildChaingangTestSquad(5);
  const ratings = [82.0, 94.0, 79.0, 89.5, 85.0];
  // Put riders in AI-auto control with the lowest-rated rider out front
  riders.forEach((r, idx) => {
    r.rating = ratings[idx];
    r.isTrainerControlled = false;
    r.distance = 2000 + (idx === 2 ? 12 : idx * 2.5);
    r.dist3dM = r.distance;
    r.speed = 11.0;
    r.lane3dM = idx % 2 === 0 ? CHAINGANG_ADVANCING_LANE_M : CHAINGANG_RECOVERING_LANE_M;
  });

  const initialRoadOrderIds = [...riders]
    .sort((a, b) => b.distance - a.distance)
    .map((r) => r.id);

  let groups = [makeSimpleGroup(riders)];
  let cgState = enterChaingangRegroup({
    riders,
    groups,
    intensity: 'smashfest', // Primed tempo for later [6] Roll
  });
  const paceCar = createInactiveNeutralPaceCar();

  // Simulate 30s of closed-loop physics in Regroup mode
  const dt = 0.2;
  for (let step = 0; step < 150; step++) {
    groups = partitionPelotonGroups(riders, groups);
    for (const g of groups) g.chaingangState = cgState;
    updateAllRidersDraft(riders, { dtSeconds: dt });
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'smashfest',
      dtSeconds: dt,
    });
    cgState = res.state;
    for (const g of groups) g.chaingangState = cgState;

    const decisions = riders.map((r) =>
      updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, paceCar)
    );
    riders.forEach((r, idx) => {
      const dec = decisions[idx];
      r.power = dec.targetPower;
      r.posture = dec.posture;
      advanceTestRider(r, dec.targetPower, dt);
    });
  }

  // Must remain strictly in Regroup mode (never auto-rolls)
  assert.equal(cgState.mode, 'regroup');
  assert.equal(cgState.intensity, 'smashfest');

  // Verify final road order preserves whoever started out front down to the back
  const actualRoadOrderIds = [...riders]
    .sort((a, b) => b.distance - a.distance)
    .map((r) => r.id);
  assert.deepEqual(
    actualRoadOrderIds,
    initialRoadOrderIds,
    'Riders must assemble single-file in their current road order'
  );

  // Verify whoever is out front (even lowest-rated rider) rides steady 60% CP and single-file centerline alignment
  assert.equal(CHAINGANG_REGROUP_LEADER_CP_RATIO, 0.60);
  const leader = riders.find((r) => r.id === initialRoadOrderIds[0])!;
  assert.equal(leader.rating, 79.0, 'Lowest-rated rider who started out front should stay out front');
  const expectedLeaderWatts = Math.round(leader.criticalPower * CHAINGANG_REGROUP_LEADER_CP_RATIO);
  assert.ok(
    Math.abs(leader.power - expectedLeaderWatts) <= 5,
    `Expected front rider #1 to ride 60% CP (~${expectedLeaderWatts}W), got ${leader.power}W`
  );
  for (const r of riders) {
    assert.ok(
      Math.abs((r.lane3dM ?? 0) - CHAINGANG_REGROUP_LINE_LANE_M) < 0.15,
      `Expected single-file centerline ~0.0m, got ${r.lane3dM}`
    );
  }

  // Now trigger [6] Roll -> transitions cleanly to rolling mode at primed 'smashfest' tempo without teleporting
  const preRollDist = riders.map((r) => r.distance);
  const rolledState = launchChaingangRoll({
    riders,
    groups,
    intensity: 'smashfest',
    prevState: cgState,
  });
  assert.equal(rolledState.mode, 'rolling');
  assert.equal(rolledState.intensity, 'smashfest');
  riders.forEach((r, idx) => {
    assert.equal(r.distance, preRollDist[idx], '[6] Roll must not teleport rider positions');
  });
  const frontMost = [...riders].sort((a, b) => b.distance - a.distance)[0];
  assert.equal(frontMost.chaingangPhase, 'CROSSING_TOP', 'Front rider peels left to initiate rotation');
  const trailing = riders.filter((r) => r.id !== frontMost.id);
  assert.ok(
    trailing.every((r) => r.chaingangPhase === 'ADVANCING'),
    'Trailing riders shift right into ADVANCING lane to roll through'
  );
});

test('Smart trainer [5] Regroup shows current road-order slot cue and keeps trailing AI behind player', () => {
  const riders = buildChaingangTestSquad(5);
  const player = riders.find((r) => r.isPlayer)!;
  const aiRiders = riders.filter((r) => !r.isPlayer);
  player.isTrainerControlled = true;

  // Put player 3rd on the road regardless of ratings: ai[0], ai[1], player, ai[2], ai[3]
  aiRiders[0].rating = 78.0; // Lowest rated rider happens to be at front
  aiRiders[1].rating = 82.0;
  player.rating = 94.0;
  aiRiders[2].rating = 90.0;
  aiRiders[3].rating = 86.0;

  aiRiders[0].distance = 1520;
  aiRiders[1].distance = 1517.5;
  player.distance = 1510; // Currently 7.5m behind aiRiders[1]
  aiRiders[2].distance = 1506;
  aiRiders[3].distance = 1503;
  for (const r of riders) {
    r.dist3dM = r.distance;
    r.speed = 11.2;
  }

  let groups = [makeSimpleGroup(riders)];
  let cgState = enterChaingangRegroup({
    riders,
    groups,
    intensity: 'endurance',
  });

  // Immediately indicates player's exact live road slot (#3) and wheel ahead (aiRiders[1])
  assert.ok(cgState.playerRegroupStatus);
  assert.equal(cgState.playerRegroupStatus!.slotNumber, 3);
  assert.equal(cgState.playerRegroupStatus!.aheadRiderId, aiRiders[1].id);
  assert.equal(cgState.playerRegroupStatus!.alignment, 'move-up');
  assert.equal(cgState.playerCue.id, 'regroup-move-up');
  assert.ok(cgState.playerCue.text.includes('#3'));

  // Simulate 12s while human trainer rides steady ~260W: AI riders behind player stay behind player,
  // and front rider (even lowest-rated) stays out front at 60% CP
  const paceCar = createInactiveNeutralPaceCar();
  const dt = 0.2;
  for (let step = 0; step < 60; step++) {
    groups = partitionPelotonGroups(riders, groups);
    for (const g of groups) g.chaingangState = cgState;
    updateAllRidersDraft(riders, { dtSeconds: dt });
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'endurance',
      dtSeconds: dt,
    });
    cgState = res.state;
    for (const g of groups) g.chaingangState = cgState;

    const decisions = riders.map((r) =>
      r.isPlayer
        ? { targetPower: 260, posture: 'hoods' as const }
        : updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, paceCar)
    );
    riders.forEach((r, idx) => {
      const dec = decisions[idx];
      r.power = dec.targetPower;
      r.posture = dec.posture;
      advanceTestRider(r, dec.targetPower, dt);
    });
  }

  const frontExpectedWatts = Math.round(aiRiders[0].criticalPower * CHAINGANG_REGROUP_LEADER_CP_RATIO);
  assert.ok(
    Math.abs(aiRiders[0].power - frontExpectedWatts) <= 5,
    `Front rider (even lowest rated) must hold 60% CP (~${frontExpectedWatts}W), got ${aiRiders[0].power}W`
  );
  assert.ok(
    aiRiders[2].distance < player.distance,
    `Trailing AI #4 (${aiRiders[2].distance.toFixed(1)}m) must stay behind trainer player (${player.distance.toFixed(1)}m)`
  );
  assert.ok(
    aiRiders[3].distance < player.distance,
    `Trailing AI #5 (${aiRiders[3].distance.toFixed(1)}m) must stay behind trainer player (${player.distance.toFixed(1)}m)`
  );
});

test('Rolling Chaingang right-side ADVANCING line holds tight wheel spacing without gaps or overlap over rolling hills', () => {
  const riders = buildChaingangTestSquad(6);
  riders.forEach((r, idx) => {
    r.isTrainerControlled = false;
    r.distance = 1000 - idx * 2.35;
    r.dist3dM = r.distance;
    r.speed = 10.5;
    r.lane3dM = 0;
  });

  let groups = [makeSimpleGroup(riders)];
  let cgState = enterChaingangRegroup({ riders, groups, intensity: 'endurance' });
  cgState = launchChaingangRoll({ riders, groups, intensity: 'endurance', prevState: cgState });

  const paceCar = createInactiveNeutralPaceCar();
  const dt = 0.05;
  const tireGaps: number[] = [];
  let minTireGap = Infinity;
  let maxTireGap = -Infinity;

  for (let step = 0; step < 800; step++) {
    const grad = 0.025 * Math.sin(step * dt * 0.25);
    for (const r of riders) r.currentGradient = grad;
    groups = partitionPelotonGroups(riders, groups);
    for (const g of groups) g.chaingangState = cgState;
    updateAllRidersDraft(riders, { dtSeconds: dt });
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'endurance',
      dtSeconds: dt,
    });
    cgState = res.state;
    for (const g of groups) g.chaingangState = cgState;

    const decisions = riders.map((r) =>
      updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, paceCar)
    );
    riders.forEach((r, idx) => {
      const dec = decisions[idx];
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      r.targetRole = dec.role;
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power || 200,
        targetPowerWatts: dec.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: dec.role,
        posture: dec.posture,
      });
      r.desiredPowerWatts = r.targetPower;
    });
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    for (const r of riders) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts || 0)),
        gradient: r.currentGradient,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        cdaBase: r.cdaBase || 0.3,
        posture: r.posture || 'hoods',
        draftReduction: r.draftBenefit || 0,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.dist3dM = r.distance;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt, { raceTension: 0 });

    const adv = riders
      .filter((r) => r.chaingangPhase === 'ADVANCING')
      .sort((a, b) => b.distance - a.distance);
    for (let i = 1; i < adv.length; i++) {
      const gap = adv[i - 1].distance - adv[i].distance - CHAINGANG_BIKE_LENGTH_M;
      tireGaps.push(gap);
      if (gap < minTireGap) minTireGap = gap;
      if (gap > maxTireGap) maxTireGap = gap;
    }
  }

  tireGaps.sort((a, b) => a - b);
  const p50 = tireGaps[Math.floor(tireGaps.length * 0.5)] ?? 0;
  const p95 = tireGaps[Math.floor(tireGaps.length * 0.95)] ?? 0;

  assert.ok(cgState.rotationCount >= 3, `Expected >= 3 smooth rotations, got ${cgState.rotationCount}`);
  assert.ok(minTireGap >= 0.0, `Expected zero right-lane wheel overlap, got minTireGap=${minTireGap.toFixed(2)}m`);
  assert.ok(p50 <= 0.85, `Expected median right-lane tire gap <= 0.85m, got ${p50.toFixed(2)}m`);
  assert.ok(p95 <= 1.35, `Expected 95th-percentile right-lane tire gap <= 1.35m, got ${p95.toFixed(2)}m`);
  assert.ok(maxTireGap <= 1.6, `Expected max right-lane tire gap <= 1.6m, got ${maxTireGap.toFixed(2)}m`);
});

test('Training Paceline uses conveyor engine with adjustable pull timer, varied effort levels, and manual Rotate Off', () => {
  const riders = buildChaingangTestSquad(5);
  let state = initTrainingPacelineState(riders, 15, 'chase', 0); // Threshold 100% CP, 15s pull
  let groups = [makeSimpleGroup(riders, state)];
  const paceCar = createInactiveNeutralPaceCar();

  assert.equal(isTrainingPacelineState(state), true);
  assert.equal(state.pullDurationSec, 15);
  assert.equal(state.pacelineOrder, 'chase');
  assert.ok(riders.every((r) => r.chaingangPhase === 'ADVANCING'));

  const initialLeader = riders.find((r) => r.chaingangSlot === 0)!;
  assert.equal(state.pullLeaderId, initialLeader.id);

  // Pull for 10s (< 15s): initialLeader MUST stay on front pulling at ~100% CP
  const decThreshold = updateAiRiderDecisions(initialLeader, riders, groups, 0.1, undefined, undefined, paceCar);
  assert.equal(decThreshold.targetPower, Math.round(initialLeader.criticalPower * 1.0));

  for (let i = 0; i < 100; i++) {
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: state,
      intensity: 'endurance',
      dtSeconds: 0.1,
      style: 'paceline',
      pacelineOrder: 'chase',
      pullDurationSec: 15,
    });
    state = res.state;
  }
  assert.equal(initialLeader.chaingangPhase, 'ADVANCING', 'Puller must stay on front until pull timer expires');
  assert.ok((state.pullTimerSec ?? 0) >= 9.9 && (state.pullTimerSec ?? 0) <= 10.1);

  // Dynamically increase pullDurationSec to 30s -> at 16s still on front
  for (let i = 0; i < 60; i++) {
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: state,
      intensity: 'endurance',
      dtSeconds: 0.1,
      style: 'paceline',
      pacelineOrder: 'chase',
      pullDurationSec: 30,
    });
    state = res.state;
  }
  assert.equal(initialLeader.chaingangPhase, 'ADVANCING', 'Extending pull timer to 30s keeps leader on front at 16s');

  // Switch effort to TTT (115% CP) and verify front pull wattage scales immediately
  state = { ...state, pacelineOrder: 'break' };
  for (const g of groups) g.chaingangState = state;
  const decTtt = updateAiRiderDecisions(initialLeader, riders, groups, 0.1, undefined, undefined, paceCar);
  assert.equal(
    decTtt.targetPower,
    Math.min(initialLeader.maxSprintPower, Math.round(initialLeader.criticalPower * 1.15))
  );

  // Switch effort to Easy Z2 (75% CP) and verify front pull wattage scales down immediately
  state = { ...state, pacelineOrder: 'work' };
  for (const g of groups) g.chaingangState = state;
  const decZ2 = updateAiRiderDecisions(initialLeader, riders, groups, 0.1, undefined, undefined, paceCar);
  assert.equal(decZ2.targetPower, Math.round(initialLeader.criticalPower * 0.75));

  // Reduce pullDurationSec back to 15s -> leader immediately peels left (CROSSING_TOP) and resets timer
  const peelRes = stepChaingangGroup({
    riders,
    groups,
    prevState: state,
    intensity: 'endurance',
    dtSeconds: 0.1,
    style: 'paceline',
    pacelineOrder: 'work',
    pullDurationSec: 15,
  });
  state = peelRes.state;
  assert.equal(initialLeader.chaingangPhase, 'CROSSING_TOP');
  assert.equal(initialLeader.chaingangLaneTargetM, CHAINGANG_RECOVERING_LANE_M);
  assert.equal(state.pullTimerSec, 0);

  // Switch to Chaingang Regroup and back to Paceline -> stays on conveyor without teleporting
  const beforeDistances = riders.map((r) => r.distance);
  const regState = enterChaingangRegroup({ riders, groups, intensity: 'tempo', prevState: state });
  assert.equal(isTrainingPacelineState(regState), false);
  const backState = switchConveyorToPaceline({
    riders,
    groups,
    order: 'warmup',
    pullDurationSec: 30,
    prevState: regState,
  });
  assert.equal(isTrainingPacelineState(backState), true);
  assert.equal(backState.pacelineOrder, 'warmup');
  assert.equal(backState.pullDurationSec, 30);
  riders.forEach((r, idx) => {
    assert.ok(Math.abs(r.distance - beforeDistances[idx]) < 0.01, 'Switching modes must not snap rider distances');
  });

  // Manual Rotate Off peels player when at front of Paceline
  const frontNow = riders.sort((a, b) => b.distance - a.distance)[0];
  const prevPlayer = riders.find((r) => r.isPlayer)!;
  prevPlayer.isPlayer = false;
  frontNow.isPlayer = true;
  const rotRes = triggerConveyorRotateOff({ riders, groups, state: backState });
  assert.equal(rotRes.rotated, true);
  assert.equal(frontNow.chaingangPhase, 'CROSSING_TOP');
  assert.equal(rotRes.state?.pullTimerSec, 0);
});

test('Training Paceline closed-loop holds tight wheel spacing and completes timed rotations across rolling hills', () => {
  const riders = buildChaingangTestSquad(5);
  for (const r of riders) r.isTrainerControlled = false;
  let state = initTrainingPacelineState(riders, 15, 'sit-in', 0); // Tempo 90% CP, 15s pulls
  let groups = [makeSimpleGroup(riders, state)];
  const paceCar = createInactiveNeutralPaceCar();
  const dt = 0.05;
  const tireGaps: number[] = [];
  let minTireGap = Infinity;

  // Run 50s (1000 steps) so at least 2 full 15s timed pull rotations trigger & complete (~11s drop-back each)
  for (let step = 0; step < 1000; step++) {
    const grad = 0.02 * Math.sin(step * dt * 0.25);
    for (const r of riders) r.currentGradient = grad;
    groups = partitionPelotonGroups(riders, groups);
    for (const g of groups) g.chaingangState = state;
    updateAllRidersDraft(riders, { dtSeconds: dt });
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: state,
      intensity: 'endurance',
      dtSeconds: dt,
      style: 'paceline',
      pacelineOrder: 'sit-in',
      pullDurationSec: 15,
    });
    state = res.state;
    for (const g of groups) g.chaingangState = state;

    const decisions = riders.map((r) =>
      updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, paceCar)
    );
    riders.forEach((r, idx) => {
      const dec = decisions[idx];
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      r.targetRole = dec.role;
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power || 220,
        targetPowerWatts: dec.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: dec.role,
        posture: dec.posture,
      });
      r.desiredPowerWatts = r.targetPower;
    });
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    for (const r of riders) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts || 0)),
        gradient: r.currentGradient,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        cdaBase: r.cdaBase || 0.3,
        posture: r.posture || 'hoods',
        draftReduction: r.draftBenefit || 0,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.dist3dM = r.distance;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt, { raceTension: 0 });

    const adv = riders
      .filter((r) => r.chaingangPhase === 'ADVANCING')
      .sort((a, b) => b.distance - a.distance);
    for (let i = 1; i < adv.length; i++) {
      const gap = adv[i - 1].distance - adv[i].distance - CHAINGANG_BIKE_LENGTH_M;
      tireGaps.push(gap);
      if (gap < minTireGap) minTireGap = gap;
    }
  }

  tireGaps.sort((a, b) => a - b);
  const p50 = tireGaps[Math.floor(tireGaps.length * 0.5)] ?? 0;
  const p95 = tireGaps[Math.floor(tireGaps.length * 0.95)] ?? 0;

  assert.ok(state.rotationCount >= 2, `Expected >= 2 completed timed rotations, got ${state.rotationCount}`);
  assert.ok(minTireGap >= 0.0, `Expected zero right-lane overlap, got minTireGap=${minTireGap.toFixed(2)}m`);
  assert.ok(p50 <= 0.85, `Expected median right-lane tire gap <= 0.85m, got ${p50.toFixed(2)}m`);
  assert.ok(p95 <= 1.35, `Expected 95th-percentile right-lane tire gap <= 1.35m, got ${p95.toFixed(2)}m`);
});

test('stepChaingangGroup preserves paceline style, pullDurationSec, pacelineOrder, pullTimerSec, pullLeaderId, and targetPctCpOverride across regroup', () => {
  const riders = buildChaingangTestSquad(6);
  const groups = partitionPelotonGroups(riders);
  const initPaceline = initTrainingPacelineState(riders, 45, 'sit-in');
  const frontAdvRider = [...riders]
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance)[0] ?? riders[0];
  const seeded: GroupChaingangState = {
    ...initPaceline,
    mode: 'regroup',
    pullTimerSec: 12.5,
    pullLeaderId: frontAdvRider.id,
    targetPctCpOverride: 0.72,
    regroupOrderIds: riders.map((r) => r.id),
  };

  // Step multiple ticks inside regroup mode without re-passing paceline options
  let regroupState = seeded;
  for (let i = 0; i < 5; i++) {
    const step = stepChaingangGroup({
      riders,
      groups,
      prevState: regroupState,
      intensity: 'endurance',
      dtSeconds: 0.2,
    });
    regroupState = step.state;
  }

  assert.equal(regroupState.mode, 'regroup');
  assert.equal(regroupState.style, 'paceline');
  assert.equal(regroupState.pacelineOrder, 'sit-in');
  assert.equal(regroupState.pullTimerSec, 12.5);
  assert.equal(regroupState.pullDurationSec, 45);
  assert.equal(regroupState.pullLeaderId, frontAdvRider.id);
  assert.equal(regroupState.targetPctCpOverride, 0.72);

  // Transition back to rolling and confirm all fields survive intact
  const rollingRes = stepChaingangGroup({
    riders,
    groups,
    prevState: { ...regroupState, mode: 'rolling' },
    intensity: 'endurance',
    dtSeconds: 0.2,
    targetPctCpOverride: regroupState.targetPctCpOverride,
  });

  assert.equal(rollingRes.state.mode, 'rolling');
  assert.equal(rollingRes.state.style, 'paceline');
  assert.equal(rollingRes.state.pacelineOrder, 'sit-in');
  assert.equal(rollingRes.state.pullDurationSec, 45);
  assert.equal(rollingRes.state.pullLeaderId, frontAdvRider.id);
  assert.equal(rollingRes.state.targetPctCpOverride, 0.72);
  assert.ok(
    (rollingRes.state.pullTimerSec ?? 0) >= 12.5,
    `Expected pullTimerSec to resume from 12.5s, got ${rollingRes.state.pullTimerSec}`
  );
});

test('AI training chaingang bypasses hard blocked-power clamps, aligns 40% draft cap, and keeps smooth wattage transitions', () => {
  const riders = buildChaingangTestSquad(6);
  riders.forEach((r, idx) => {
    r.isTrainerControlled = false;
    r.distance = 1000 - idx * 2.35;
    r.dist3dM = r.distance;
    r.speed = 10.5;
    r.lane3dM = 0;
  });

  let groups = [makeSimpleGroup(riders)];
  let cgState = enterChaingangRegroup({ riders, groups, intensity: 'endurance' });
  cgState = launchChaingangRoll({ riders, groups, intensity: 'endurance', prevState: cgState });

  // Verify ADVANCING slot > 0 draft cap matches CROSSING_BOTTOM grace floor (0.40)
  const advFollower = riders.find((r) => r.chaingangPhase === 'ADVANCING' && (r.chaingangSlot ?? 0) > 0)!;
  const advLead = riders.find((r) => r.chaingangPhase === 'ADVANCING' && (r.chaingangSlot ?? 0) === 0)!;
  advFollower.distance = advLead.distance - 2.35;
  advFollower.dist3dM = advFollower.distance;
  advFollower.lane3dM = CHAINGANG_ADVANCING_LANE_M;
  advLead.lane3dM = CHAINGANG_ADVANCING_LANE_M;
  updateAllRidersDraft(riders);
  assert.ok(
    advFollower.draftBenefit <= CHAINGANG_BOTTOM_GRACE_MIN_DRAFT + 1e-6,
    `Expected ADVANCING draftBenefit <= ${CHAINGANG_BOTTOM_GRACE_MIN_DRAFT}, got ${advFollower.draftBenefit}`
  );

  const paceCar = createInactiveNeutralPaceCar();
  const dt = 0.05;
  let hardGovernorHits = 0;
  let totalAbsWps = 0;
  let samples = 0;

  for (let step = 0; step < 600; step++) {
    const grad = 0.02 * Math.sin(step * dt * 0.25);
    for (const r of riders) r.currentGradient = grad;
    groups = partitionPelotonGroups(riders, groups);
    for (const g of groups) g.chaingangState = cgState;
    updateAllRidersDraft(riders, { dtSeconds: dt });
    const res = stepChaingangGroup({
      riders,
      groups,
      prevState: cgState,
      intensity: 'endurance',
      dtSeconds: dt,
    });
    cgState = res.state;
    for (const g of groups) g.chaingangState = cgState;

    const decisions = riders.map((r) =>
      updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, paceCar)
    );
    riders.forEach((r, idx) => {
      const prevW = r.power || 200;
      const dec = decisions[idx];
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      r.targetRole = dec.role;
      r.power = stepAiPowerRamp({
        currentPowerWatts: prevW,
        targetPowerWatts: dec.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: dec.role,
        posture: dec.posture,
      });
      r.desiredPowerWatts = r.targetPower;
      if (step >= 60) {
        totalAbsWps += Math.abs(r.power - prevW) / dt;
        samples++;
      }
    });
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    for (const r of riders) {
      if (r.isBlockedPowerGoverned) hardGovernorHits++;
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts || 0)),
        gradient: r.currentGradient,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        cdaBase: r.cdaBase || 0.3,
        posture: r.posture || 'hoods',
        draftReduction: r.draftBenefit || 0,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.dist3dM = r.distance;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt, { raceTension: 0 });
  }

  const avgWps = totalAbsWps / Math.max(1, samples);
  assert.equal(
    hardGovernorHits,
    0,
    `Expected zero hard blocked-power clamps on AI chaingang riders, got ${hardGovernorHits}`
  );
  assert.ok(avgWps < 75, `Expected smooth average wattage ramp (< 75 W/s), got ${avgWps.toFixed(1)} W/s`);
});
