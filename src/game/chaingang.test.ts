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
  CHAINGANG_REGROUP_WAIT_CP_RATIO,
  CHAINGANG_SPEED_DELTA_MPS,
  CHAINGANG_TOP_CENTER_CLEARANCE_M,
  computeChaingangBottomGraceDraftFloor,
  computeChaingangCruiseSpeedMps,
  getChaingangIntensityForShortcut,
  getChaingangIntensityMeta,
  initChaingangState,
  isChaingangField,
  stepChaingangGroup,
} from './chaingang.ts';
import { createConfiguredPeloton, getRosterForDivision } from './roster.ts';
import { partitionPelotonGroups, updateAllRidersDraft } from './drafting.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { createInactiveNeutralPaceCar } from './paceCar.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import type { CourseRoute, PelotonGroup, RiderState } from './types.ts';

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

test('conveyor belt triggers CROSSING_TOP when rear wheel clears leading recovering wheel by 0.5m and CROSSING_BOTTOM near tail', () => {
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

  // Put advLead exactly past the 0.5m rear-wheel clearance threshold ahead of recLead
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
