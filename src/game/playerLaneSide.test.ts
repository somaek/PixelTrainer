/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { RiderState } from './types.ts';
import { ALPINE_ROUTE } from './track.ts';
import {
  PLAYER_LANE_SIDE_DURATION_SEC,
  applyPlayerLaneSideDirectionStep,
  getEffectivePlayerLaneSide,
  setPlayerLaneSideExplicit,
  stepPlayerLaneSideTimer,
} from './playerLaneSide.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  partitionPelotonGroups,
  updateGroupPacelines,
  updateTacticalLanes,
} from './drafting.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Rider 1',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    distance: 1000,
    speed: 12.0,
    power: 280,
    targetPower: 280,
    criticalPower: 350,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
    draftBenefit: 0,
    currentGradient: 0,
    heartRate: 150,
    cadence: 90,
    posture: 'hoods',
    targetRole: 'draft',
    controlMode: 'tactical',
    lane3dM: 0,
    jerseyColor: '#e11d48',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#fed7aa',
    pedalAngle: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    maxSprintPower: 1100,
    maxSpeed: 22,
    aeroProfile: 'balanced',
    fatigueResistance: 0.9,
    team: 'Team A',
    teamRole: 'leader',
    isUserTeam: true,
    pacelinePhase: 'following',
    pacelineRotationState: 'WORKING_LINE',
    pacelineLaneTargetM: 0,
    sprintElapsedSeconds: 0,
    gelsRemaining: 2,
    maxGels: 2,
    gelCooldown: 0,
    ...overrides,
  } as RiderState;
}

test('Arrow key rocker transitions Left <-> Center <-> Right, refreshes 45s timer, and expires cleanly', () => {
  const player = makeRider({ id: 'p1', isPlayer: true });

  // Center -> Left (45s)
  const leftRes = applyPlayerLaneSideDirectionStep(player, 'left');
  assert.equal(leftRes.side, 'left');
  assert.equal(leftRes.timerSec, PLAYER_LANE_SIDE_DURATION_SEC);
  assert.equal(player.playerLaneSide, 'left');
  assert.equal(player.playerLaneSideTimer, 45);

  // Tick down 20s -> still active with 25s left
  assert.equal(stepPlayerLaneSideTimer(player, 20), false);
  assert.equal(player.playerLaneSide, 'left');
  assert.equal(player.playerLaneSideTimer, 25);

  // Tapping Left again refreshes timer back to 45s
  applyPlayerLaneSideDirectionStep(player, 'left');
  assert.equal(player.playerLaneSide, 'left');
  assert.equal(player.playerLaneSideTimer, 45);

  // Tapping opposite key (Right) cancels back to Center (normal AI steering)
  const cancelRes = applyPlayerLaneSideDirectionStep(player, 'right');
  assert.equal(cancelRes.side, null);
  assert.equal(player.playerLaneSide, null);
  assert.equal(player.playerLaneSideTimer, 0);

  // From Center, pressing Right engages Right (45s), then Left cancels to Center
  applyPlayerLaneSideDirectionStep(player, 'right');
  assert.equal(player.playerLaneSide, 'right');
  assert.equal(player.playerLaneSideTimer, 45);
  applyPlayerLaneSideDirectionStep(player, 'left');
  assert.equal(player.playerLaneSide, null);

  // Explicit HUD button click sets Right directly, and 45s countdown auto-resets to Center
  setPlayerLaneSideExplicit(player, 'right');
  assert.equal(player.playerLaneSide, 'right');
  assert.equal(stepPlayerLaneSideTimer(player, 44.5), false);
  assert.equal(player.playerLaneSide, 'right');
  assert.equal(stepPlayerLaneSideTimer(player, 0.5), true);
  assert.equal(player.playerLaneSide, null);
  assert.equal(player.playerLaneSideTimer, 0);
});

test('Road-side preference yields during rotate-off, attack, bridge, and sprint, while overriding normal drafting/manual lanes', () => {
  const player = makeRider({
    id: 'p1',
    isPlayer: true,
    playerLaneSide: 'left',
    playerLaneSideTimer: 35,
    targetRole: 'draft',
    pacelinePhase: 'following',
    pacelineRotationState: 'WORKING_LINE',
  });

  assert.equal(getEffectivePlayerLaneSide(player), 'left');

  // Active in manual mode or pulling too
  player.controlMode = 'manual';
  player.targetRole = 'pull';
  player.pacelinePhase = 'pulling';
  assert.equal(getEffectivePlayerLaneSide(player), 'left');

  // Yields during rotate-off
  player.pacelinePhase = 'rotating-off';
  player.pacelineRotationState = 'SWINGING_OFF';
  assert.equal(getEffectivePlayerLaneSide(player), null);

  // Restores once back in working line
  player.pacelinePhase = 'following';
  player.pacelineRotationState = 'WORKING_LINE';
  assert.equal(getEffectivePlayerLaneSide(player), 'left');

  // Yields during attack / bridge / sprint
  player.targetRole = 'attack';
  assert.equal(getEffectivePlayerLaneSide(player), null);
  player.targetRole = 'bridge';
  assert.equal(getEffectivePlayerLaneSide(player), null);
  player.targetRole = 'draft';
  player.sprintElapsedSeconds = 2.0;
  assert.equal(getEffectivePlayerLaneSide(player), null);
});

test('Tactical lane solver steers boxed-in player to clear outer lane or side teammate wheel and releases center wheel-lock', () => {
  const blocker = makeRider({
    id: 'blocker',
    isPlayer: false,
    team: 'Rival',
    distance: 1002.1,
    speed: 11.4,
    lane3dM: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  });
  const teammateRight = makeRider({
    id: 'tm-right',
    isPlayer: false,
    team: 'Team A',
    teamRole: 'domestique',
    distance: 1005.0,
    speed: 12.2,
    pacelineLaneTargetM: 1.23,
    lane3dM: 1.23,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'Team A',
    distance: 1000.0,
    speed: 12.0,
    lane3dM: 0.0,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'blocker',
    playerLaneSide: 'left',
    playerLaneSideTimer: 45,
  });

  const riders = [teammateRight, blocker, player];
  const groups = partitionPelotonGroups(riders);
  updateGroupPacelines(groups, riders, 0);
  updateTacticalLanes(riders, groups);
  apply3DSoftWheelLockAndBlocking(riders, 1 / 60);

  // Player moves out to clear left outer lane and breaks center wheel-lock
  assert.ok(
    (player.pacelineLaneTargetM ?? 0) <= -1.0,
    `Expected clear left outer lane target (<= -1.0m), got ${player.pacelineLaneTargetM}`
  );
  assert.equal(player.isWheelLocked3D, false, 'Center wheel lock releases so boxed-in player can pull out');

  // Switch to Right side -> targets teammate's wheel (~1.23m) on the right side
  setPlayerLaneSideExplicit(player, 'right');
  updateGroupPacelines(groups, riders, 0);
  updateTacticalLanes(riders, groups);
  assert.ok(
    (player.pacelineLaneTargetM ?? 0) >= 1.0,
    `Expected right-side lane toward teammate (>= 1.0m), got ${player.pacelineLaneTargetM}`
  );
});

test('3D PackPositioning3D steers player out to requested Left or Right side, catches side wheels, and yields on attack/rotate-off', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const pack = new PackPositioning3D();

  const puller = makeRider({
    id: 'puller',
    team: 'Rival',
    distance: 1006,
    speed: 12.2,
    lane3dM: 0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  });
  const blocker = makeRider({
    id: 'blocker',
    team: 'Rival',
    distance: 1002.2,
    speed: 12.0,
    lane3dM: 0,
  });
  const rightTeammate = makeRider({
    id: 'tm-right',
    team: 'Team A',
    teamRole: 'domestique',
    distance: 1004.5,
    speed: 12.2,
    lane3dM: 1.43,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'Team A',
    distance: 1000,
    speed: 12.0,
    lane3dM: 0,
  });

  const riders = [puller, rightTeammate, blocker, player];
  const stepAll = (steps: number) => {
    const dt = 1 / 30;
    for (let s = 0; s < steps; s++) {
      for (const r of riders) r.distance += r.speed * dt;
      pack.update(riders, spline, dt, spline.totalDistanceM, false);
    }
  };

  // Warm up 1s on center AI steering
  stepAll(30);
  const centerLaneM = player.lane3dM ?? 0;
  assert.ok(Math.abs(centerLaneM) < 0.75, `Baseline center AI keeps player near center (${centerLaneM.toFixed(2)}m)`);

  // Press Left -> AI steers player out to left outer lane (negative lane3dM)
  applyPlayerLaneSideDirectionStep(player, 'left');
  stepAll(90);
  const leftLaneM = player.lane3dM ?? 0;
  assert.ok(leftLaneM <= -1.2, `Left command should steer player cleanly left (got ${leftLaneM.toFixed(2)}m)`);

  // Tap Right -> cancels back to Center, then tap Right -> moves right toward teammate/right side
  applyPlayerLaneSideDirectionStep(player, 'right');
  assert.equal(player.playerLaneSide, null);
  applyPlayerLaneSideDirectionStep(player, 'right');
  assert.equal(player.playerLaneSide, 'right');
  stepAll(120);
  const rightLaneM = player.lane3dM ?? 0;
  assert.ok(rightLaneM >= 0.9, `Right command should steer player cleanly right (got ${rightLaneM.toFixed(2)}m)`);

  // Yielding: if player begins rotating off on the opposite side (-1), rotate-off overrides right bias
  player.pacelinePhase = 'rotating-off';
  player.pacelineRotationState = 'SWINGING_OFF';
  player.rotateOffSide = -1;
  stepAll(90);
  assert.ok(
    (player.lane3dM ?? 0) < 0.2,
    `Rotate-off should take priority over playerLaneSide (got ${(player.lane3dM ?? 0).toFixed(2)}m)`
  );
});

test('Human Left/Right filtering breaks draft-lock, grants yield priority, allows power-driven move-up or ease-off drift-back, and re-engages draft on release', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const pack = new PackPositioning3D();
  const dt = 1 / 30;

  const frontPuller = makeRider({
    id: 'front-puller',
    team: 'Rival',
    distance: 1012,
    speed: 12.0,
    power: 320,
    lane3dM: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  });
  const innerWheel = makeRider({
    id: 'inner-wheel',
    team: 'Rival',
    distance: 1004,
    speed: 12.0,
    power: 240,
    lane3dM: 0.33,
  });
  const outerNeighbor = makeRider({
    id: 'outer-neighbor',
    team: 'Rival',
    distance: 1002.0,
    speed: 12.0,
    power: 240,
    lane3dM: 1.21, // sits in outer-right shoulder-rubbing corridor
  });
  const trailingRider = makeRider({
    id: 'trailer',
    team: 'Rival',
    distance: 997.5,
    speed: 12.0,
    power: 240,
    lane3dM: 1.43,
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'Team A',
    distance: 1001.9,
    speed: 12.0,
    power: 240,
    targetPower: 240,
    lane3dM: 0.45,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'inner-wheel',
  });

  const riders = [frontPuller, innerWheel, outerNeighbor, trailingRider, player];
  for (let s = 0; s < 15; s++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, spline.totalDistanceM, false);
    apply3DSoftWheelLockAndBlocking(riders, dt);
  }
  assert.equal(player.isWheelLocked3D, true, 'Player starts wheel-locked behind inner-wheel');

  // 1) Engage Right filtering command: breaks draft lock even after moving out into the gutter, and yields neighbor sideways
  applyPlayerLaneSideDirectionStep(player, 'right');
  const neighborStartLane = outerNeighbor.lane3dM ?? 0;

  // Power-driven move up: high player speed/power moves cleanly past without draft-lock snapping speed back down
  player.power = 520;
  player.targetPower = 520;
  player.speed = 13.8;
  let maxNeighborShift = 0;
  for (let s = 0; s < 60; s++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, spline.totalDistanceM, false);
    apply3DSoftWheelLockAndBlocking(riders, dt);
    const shift = Math.abs((outerNeighbor.lane3dM ?? 0) - neighborStartLane);
    if (shift > maxNeighborShift) maxNeighborShift = shift;
  }

  assert.equal(
    player.isWheelLocked3D,
    false,
    'Active Left/Right filtering command must suspend sticky-wheel lock throughout gutter ride'
  );
  assert.equal(player.wheelLockLeaderId, null);
  assert.ok(
    (player.lane3dM ?? 0) >= 1.6,
    `Player steps cleanly out into open right gutter (lane3dM=${(player.lane3dM ?? 0).toFixed(2)}m)`
  );
  assert.ok(
    player.speed >= 13.7,
    `Player accelerates freely up outside gutter when wattage exceeds pack speed (speed=${player.speed.toFixed(2)} m/s)`
  );
  assert.ok(
    maxNeighborShift >= 0.08,
    `Adjacent AI drafting rider yields sideways for filtering player (maxShift=${maxNeighborShift.toFixed(2)}m)`
  );

  // 2) Ease off power while still filtering right -> drifts smoothly backward past trailing bikes without snagging
  player.power = 90;
  player.targetPower = 90;
  player.speed = 10.2;
  const trailerPreLane = trailingRider.lane3dM ?? 0;
  for (let s = 0; s < 180; s++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, spline.totalDistanceM, false);
    apply3DSoftWheelLockAndBlocking(riders, dt);
  }
  assert.ok(
    player.distance < trailingRider.distance,
    `Eased-off player drifts cleanly behind trailing rider (${player.distance.toFixed(2)}m < ${trailingRider.distance.toFixed(2)}m)`
  );
  assert.ok(
    Math.abs(trailingRider.lane3dM ?? 0) <= Math.abs(trailerPreLane) + 1.5,
    'Drifting backward stays stable without crashing or blocking'
  );

  // 3) Cancel Left/Right back to Center behind the trailing wheel & hold pack speed -> smoothly glides back and re-engages draft lock
  applyPlayerLaneSideDirectionStep(player, 'left');
  assert.equal(player.playerLaneSide, null);
  const tailDist = Math.min(innerWheel.distance, outerNeighbor.distance, trailingRider.distance);
  player.distance = tailDist - 2.05;
  player.speed = 12.05;
  player.power = 220;
  player.targetPower = 220;
  for (let s = 0; s < 150; s++) {
    for (const r of riders) r.distance += r.speed * dt;
    pack.update(riders, spline, dt, spline.totalDistanceM, false);
    apply3DSoftWheelLockAndBlocking(riders, dt);
  }
  assert.equal(
    player.isWheelLocked3D,
    true,
    'Releasing Left/Right behind a wheel smoothly re-engages normal draft-matching lock'
  );
});

