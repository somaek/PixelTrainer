/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, RiderState } from './types.ts';
import {
  applyBlockedPowerGovernor,
  partitionPelotonGroups,
} from './drafting.ts';
import {
  commandPlayerDisbandSprintTrain,
  commandPlayerFormSprintTrain,
  createSprintTrainCoordinatorState,
  resolveSmartPeelSide,
  updateSprintTrains,
} from './sprintTrain.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';

function makeStraightFlatRoute(totalDistanceKm = 20): CourseRoute {
  return {
    id: 'test-snake-straight',
    name: 'Straight Snake Train Test',
    description: 'Flat straight test route',
    totalDistanceKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-1',
        name: 'Flat Boulevard',
        startKm: 0,
        endKm: totalDistanceKm,
        avgGradient: 0,
        maxGradient: 0,
        description: 'Flat boulevard',
        roadType: 'tarmac',
      },
    ],
  };
}

function makeMountainClimbRoute(
  totalDistanceKm = 30,
  climbGradientPct = 7.0,
  plateauStartKm = 26
): CourseRoute {
  return {
    id: 'test-rival-mtn',
    name: 'Alpine Summit Test',
    description: 'Steep climb followed by flat crest',
    totalDistanceKm,
    totalAscentMeters: 1600,
    maxGradient: climbGradientPct,
    sectors: [
      {
        id: 'climb-1',
        name: 'Col Alpha',
        startKm: 0,
        endKm: plateauStartKm,
        avgGradient: climbGradientPct,
        maxGradient: climbGradientPct + 1,
        description: 'Sustained steep climb',
        roadType: 'tarmac',
      },
      {
        id: 'crest-1',
        name: 'Summit Plateau',
        startKm: plateauStartKm,
        endKm: totalDistanceKm,
        avgGradient: 1.0,
        maxGradient: 1.5,
        description: 'Flat crest',
        roadType: 'tarmac',
      },
    ],
  };
}

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    distance: 15000,
    speed: 13.0,
    power: 350,
    targetPower: 350,
    criticalPower: 380,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    glycogenPercent: 100,
    weightKg: 68,
    bikeWeightKg: 7.2,
    cdaBase: 0.29,
    draftBenefit: 0,
    currentGradient: 0,
    heartRate: 155,
    cadence: 92,
    posture: 'hoods',
    targetRole: 'draft',
    controlMode: 'tactical',
    laneOffset: 0,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#fed7aa',
    pedalAngle: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    harmony: 100,
    gelsRemaining: 2,
    gelCooldown: 0,
    hasFinished: false,
    maxSprintPower: 1200,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    rating: 82,
    team: 'Team Blue',
    isUserTeam: false,
    teamRole: 'domestique',
    raceMode: 'team',
    ...overrides,
  };
}

test('Phase 3 (a): Anchor-Form ALIGNING lets anchor hold natural line while helpers stack directly ahead without dragging anchor sideways', () => {
  const route = makeStraightFlatRoute(20);
  const spline = new CourseSpline3D(route);
  const solver = new PackPositioning3D();

  // Anchor starts at lane3dM = -1.6 (left side of road) while train.laneNormX metadata might be right (+0.65)
  const anchor = makeRider({
    id: 'anchor',
    name: 'Human Sprinter',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    isProtectedSprinter: true,
    distance: 15000,
    dist3dM: 15000,
    lane3dM: -1.6,
    laneOffset: -1.6 / 2.2,
    speed: 13.5,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'ALIGNING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 2,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    sprintTrainLaneNormX: 0.65,
    followTargetId: 'helper-1',
  });
  const helper1 = makeRider({
    id: 'helper-1',
    name: 'Pilot Fish',
    isUserTeam: true,
    distance: 15002.2,
    dist3dM: 15002.2,
    lane3dM: 0.9,
    laneOffset: 0.3,
    speed: 13.5,
    sprintTrainStatus: 'FORMING_TRAIN',
    sprintTrainPhase: 'ALIGNING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 1,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    sprintTrainLaneNormX: 0.65,
    followTargetId: 'helper-0',
  });
  const helper0 = makeRider({
    id: 'helper-0',
    name: 'Slot 0 Pilot',
    isUserTeam: true,
    distance: 15004.4,
    dist3dM: 15004.4,
    lane3dM: 1.1,
    laneOffset: 0.35,
    speed: 13.5,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'ALIGNING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 0,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    sprintTrainLaneNormX: 0.65,
    followTargetId: null,
  });

  const riders = [helper0, helper1, anchor];
  const dt = 0.05;
  for (let i = 0; i < 60; i++) {
    for (const r of riders) {
      r.distance += r.speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const anchorFinalLane = anchor.lane3dM ?? 0;
  const helper0FinalLane = helper0.lane3dM ?? 0;
  const helper1FinalLane = helper1.lane3dM ?? 0;

  // Anchor must NOT be dragged toward the old right-side corridor (+2.0m)
  assert.ok(
    Math.abs(anchorFinalLane - -1.6) < 0.45,
    `Anchor should hold its natural line near -1.6m during ALIGNING, got ${anchorFinalLane.toFixed(2)}m`
  );
  // Slot 0 and Slot 1 should stack toward the anchor's line (negative side), not pin to +2.0m
  assert.ok(
    helper0FinalLane < -0.6,
    `Slot 0 should align ahead of anchor's natural line (< -0.6m), got ${helper0FinalLane.toFixed(2)}m`
  );
  assert.ok(
    Math.abs(helper1FinalLane - helper0FinalLane) < 0.65,
    `Slot 1 (${helper1FinalLane.toFixed(2)}m) should stack behind Slot 0 (${helper0FinalLane.toFixed(2)}m)`
  );
});

test('Phase 3 (b): Full-road slot 0 pilot steers smoothly around single slower blocker ahead without governor braking or zigzagging', () => {
  const route = makeStraightFlatRoute(20);
  const spline = new CourseSpline3D(route);
  const solver = new PackPositioning3D();

  const slot0 = makeRider({
    id: 'slot0',
    name: 'Train Pilot',
    isUserTeam: true,
    distance: 15004.5,
    dist3dM: 15004.5,
    lane3dM: 0.0,
    laneOffset: 0.0,
    speed: 14.5,
    power: 480,
    criticalPower: 380,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 0,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    sprintTrainFullGas: true,
    followTargetId: null,
  });
  const slot1 = makeRider({
    id: 'slot1',
    name: 'Wheel 1',
    isUserTeam: true,
    distance: 15002.3,
    dist3dM: 15002.3,
    lane3dM: 0.0,
    laneOffset: 0.0,
    speed: 14.5,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 1,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    followTargetId: 'slot0',
  });
  const anchor = makeRider({
    id: 'anchor',
    name: 'Sprinter Anchor',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    isProtectedSprinter: true,
    distance: 15000.1,
    dist3dM: 15000.1,
    lane3dM: 0.0,
    laneOffset: 0.0,
    speed: 14.5,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'sprint',
    sprintTrainSlotIndex: 2,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    followTargetId: 'slot1',
  });
  const slowBlocker = makeRider({
    id: 'blocker',
    name: 'Slow Rider Ahead',
    team: 'Rival Red',
    isUserTeam: false,
    distance: 15010.0,
    dist3dM: 15010.0,
    lane3dM: 0.05,
    laneOffset: 0.02,
    speed: 11.2,
    power: 240,
    targetRole: 'draft',
  });

  const riders = [slowBlocker, slot0, slot1, anchor];
  const dt = 0.05;
  let sawPilotAvoidFlag = false;
  let commitSideSign = 0;
  let sideFlips = 0;
  let minAllowedPowerDuringPass = Infinity;

  for (let i = 0; i < 48; i++) {
    slowBlocker.distance += slowBlocker.speed * dt;
    slot0.distance += slot0.speed * dt;
    slot1.distance += slot1.speed * dt;
    anchor.distance += anchor.speed * dt;

    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    if (slot0.sprintTrainPilotAvoiding) {
      sawPilotAvoidFlag = true;
    }
    const st0 = solver.getRiderSpatialState('slot0')!;
    if (st0.trainPilotCommitSide !== 0) {
      if (commitSideSign !== 0 && commitSideSign !== st0.trainPilotCommitSide) {
        sideFlips++;
      }
      commitSideSign = st0.trainPilotCommitSide;
    }

    // Verify applyBlockedPowerGovernor does NOT brake-clamp slot 0 once it opens >= 0.18m lateral offset
    const dLongAhead = slowBlocker.distance - slot0.distance;
    const dLatNow = Math.abs((slot0.lane3dM ?? 0) - (slowBlocker.lane3dM ?? 0));
    if (dLongAhead > 0.2 && dLongAhead < 4.0 && dLatNow >= 0.18) {
      slot0.power = 480;
      slot0.desiredPowerWatts = 480;
      applyBlockedPowerGovernor(riders, { dtSeconds: dt });
      if (slot0.power < minAllowedPowerDuringPass) {
        minAllowedPowerDuringPass = slot0.power;
      }
    }
  }

  assert.equal(sawPilotAvoidFlag, true, 'Slot 0 should engage active full-road pilot avoidance when approaching a slower blocker');
  assert.equal(sideFlips, 0, 'Pass-side commit timer (1.2s) must prevent slot 0 from zigzagging across sides');
  assert.ok(
    Math.abs((slot0.lane3dM ?? 0) - (slowBlocker.lane3dM ?? 0)) >= 0.72,
    `Slot 0 should clear blocker laterally (>=0.72m), got offset ${Math.abs((slot0.lane3dM ?? 0) - (slowBlocker.lane3dM ?? 0)).toFixed(2)}m`
  );
  assert.ok(
    minAllowedPowerDuringPass >= 475,
    `Blocked power governor must not stall slot 0 mid-maneuver (expected >=475W, got ${minAllowedPowerDuringPass}W)`
  );
});

test('Phase 3 (c): Pure slot k-1 snake mirroring & human left/right steering bias steer the whole train without detaching', () => {
  const route = makeStraightFlatRoute(20);
  const spline = new CourseSpline3D(route);
  const solver = new PackPositioning3D();

  const slot0 = makeRider({
    id: 'slot0',
    isUserTeam: true,
    distance: 15004.4,
    dist3dM: 15004.4,
    lane3dM: 0.0,
    speed: 14.0,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'mountain',
    sprintTrainSlotIndex: 0,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    followTargetId: null,
  });
  const slot1 = makeRider({
    id: 'slot1',
    isUserTeam: true,
    distance: 15002.2,
    dist3dM: 15002.2,
    lane3dM: 0.0,
    speed: 14.0,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'mountain',
    sprintTrainSlotIndex: 1,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    followTargetId: 'slot0',
  });
  const anchor = makeRider({
    id: 'anchor',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    distance: 15000.0,
    dist3dM: 15000.0,
    lane3dM: 0.0,
    speed: 14.0,
    playerLaneSide: 'right',
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainPhase: 'PULLING',
    sprintTrainMode: 'mountain',
    sprintTrainSlotIndex: 2,
    sprintTrainAnchorId: 'anchor',
    sprintTrainTeam: 'Team Blue',
    followTargetId: 'slot1',
  });

  const riders = [slot0, slot1, anchor];
  const dt = 0.05;
  // Human presses right arrow ('right') for 2.5 seconds -> slot 0 drifts right, slot 1 & anchor snake behind
  for (let i = 0; i < 50; i++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const slot0RightLane = slot0.lane3dM ?? 0;
  const slot1RightLane = slot1.lane3dM ?? 0;
  const anchorRightLane = anchor.lane3dM ?? 0;

  assert.ok(slot0RightLane > 0.7, `Human right steer should guide slot 0 rightward (>0.7m), got ${slot0RightLane.toFixed(2)}m`);
  assert.ok(
    slot1RightLane > 0.5 && Math.abs(slot1RightLane - slot0RightLane) < 0.45,
    `Slot 1 (${slot1RightLane.toFixed(2)}m) should mirror slot 0 (${slot0RightLane.toFixed(2)}m) smoothly`
  );
  assert.ok(
    anchorRightLane > 0.35 && Math.abs(anchorRightLane - slot1RightLane) < 0.5,
    `Anchor (${anchorRightLane.toFixed(2)}m) should stay tucked in the snake behind slot 1 (${slot1RightLane.toFixed(2)}m)`
  );
  assert.equal(anchor.sprintTrainStatus, 'IN_TRAIN', 'Human steering bias must not detach anchor from train');
});

test('Phase 3 (d): Smart peel-off swings opposite slot 1 velocity and disbanded low-W helpers enter recovery instead of re-pulling', () => {
  const front = makeRider({
    id: 'front',
    isUserTeam: true,
    lane3dM: 0.1,
    laneOffset: 0.05,
    wPrimeMax: 20000,
    wPrimeBal: 3600, // 18% W' -> low W'
  });
  const nextMovingRight = makeRider({
    id: 'next',
    isUserTeam: true,
    lane3dM: 0.25,
    laneVel3dMps: 0.42, // shifting right (+1)
  });
  const peelSideWhenNextRight = resolveSmartPeelSide(front, nextMovingRight, 0);
  assert.equal(
    peelSideWhenNextRight,
    -1,
    'When slot 1 is moving right (+laneVel), slot 0 must peel left (-1) to leave clean air'
  );

  const nextMovingLeft = makeRider({
    id: 'next-l',
    isUserTeam: true,
    lane3dM: -0.25,
    laneVel3dMps: -0.38,
  });
  const peelSideWhenNextLeft = resolveSmartPeelSide(front, nextMovingLeft, 0);
  assert.equal(
    peelSideWhenNextLeft,
    1,
    'When slot 1 is moving left (-laneVel), slot 0 must peel right (+1)'
  );

  // Now test disband recovery: form a mountain train, deplete helper W', then disband and verify roleCooldown + no immediate re-pull
  const coordinator = createSprintTrainCoordinatorState();
  const player = makeRider({
    id: 'p1',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    distance: 10000,
    currentGradient: 0.065,
  });
  const helper = makeRider({
    id: 'h1',
    isUserTeam: true,
    teamRole: 'domestique',
    distance: 10002,
    currentGradient: 0.065,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
  });
  const rival = makeRider({
    id: 'rv1',
    team: 'Rival Red',
    isUserTeam: false,
    teamRole: 'leader',
    distance: 10000,
    currentGradient: 0.065,
  });
  const peloton = [helper, player, rival];
  const groups = partitionPelotonGroups(peloton);

  const formed = commandPlayerFormSprintTrain(coordinator, peloton, groups, 20000, 'mountain');
  assert.equal(formed.ok, true);
  // Simulate helper burning down to 22% W' before disband
  helper.wPrimeBal = helper.wPrimeMax * 0.22;

  const disbanded = commandPlayerDisbandSprintTrain(coordinator, peloton);
  assert.equal(disbanded.ok, true);
  assert.equal(helper.sprintTrainStatus, 'IDLE');
  assert.equal(helper.targetRole, 'draft');
  assert.ok(
    (helper.roleCooldown ?? 0) >= TEAM_TACTICS_CONFIG.dynamicSnakeTrain.disbandRecoveryRoleCooldownSec - 0.1,
    `Disbanded low-W helper must receive post-disband roleCooldown, got ${helper.roleCooldown}`
  );
  assert.equal(helper.isPullOrderRecovering, true);

  // Even under active 'control' team order, low-W disbanded helper must NOT immediately re-pull
  const decision = updateAiRiderDecisions(helper, peloton, groups, 0.5, 'control', []);
  assert.notEqual(
    decision.role,
    'pull',
    `Disbanded low-W helper must draft/recover rather than immediately re-pull (got ${decision.role})`
  );
});

test('Phase 3 (e): Rival AI Mountain Train forms on >= 5% climb outside 10 km, escalates inside 3.5 km, and disbands on flat crest', () => {
  const route = makeMountainClimbRoute(30, 7.0, 26);
  const coordinator = createSprintTrainCoordinatorState();

  const rivalLeader = makeRider({
    id: 'rv-ldr',
    name: 'Rival GC Star',
    team: 'Team Jumbo',
    isUserTeam: false,
    teamRole: 'leader',
    gcRank: 1,
    rating: 92,
    criticalPower: 430,
    weightKg: 62,
    distance: 14000, // 16 km from finish -> outside 10 km sprint gate!
    speed: 6.5,
    currentGradient: 0.07,
  });
  const rivalHelperStrong = makeRider({
    id: 'rv-h-strong',
    name: 'Mountain Superdom',
    team: 'Team Jumbo',
    isUserTeam: false,
    teamRole: 'domestique',
    rating: 85,
    criticalPower: 400,
    weightKg: 63,
    distance: 14002,
    speed: 6.5,
    currentGradient: 0.07,
  });
  const rivalHelperWeak = makeRider({
    id: 'rv-h-weak',
    name: 'Early Climb Worker',
    team: 'Team Jumbo',
    isUserTeam: false,
    teamRole: 'domestique',
    rating: 76,
    criticalPower: 360,
    weightKg: 72,
    distance: 14004,
    speed: 6.5,
    currentGradient: 0.07,
  });
  const userPlayer = makeRider({
    id: 'user-p',
    name: 'Player',
    team: 'Team User',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    rating: 88,
    distance: 14000,
    speed: 6.5,
    currentGradient: 0.07,
  });

  const peloton = [rivalHelperWeak, rivalHelperStrong, rivalLeader, userPlayer];
  let groups = partitionPelotonGroups(peloton);

  updateSprintTrains(coordinator, peloton, groups, route, 0.2, 600, false, null);

  const aiTrain = coordinator.activeTrains['Team Jumbo'];
  assert.ok(aiTrain, 'Rival GC-leading team should automatically form an AI Mountain Train on >=5% climb outside 10 km');
  assert.equal(aiTrain.trainMode, 'mountain');
  assert.equal(aiTrain.protectedSprinterId, 'rv-ldr', 'AI Mountain Train must anchor on the team GC leader');
  assert.equal(aiTrain.riderIds[0], 'rv-h-weak', 'Weakest climber should take slot 0 at the front');
  assert.equal(aiTrain.riderIds[1], 'rv-h-strong', 'Strongest pure climber should sit in slot N-1 ahead of leader');
  assert.equal(aiTrain.riderIds[2], 'rv-ldr');

  // Advance to 27.5 km (2.5 km from finish, still climbing steeply at 7% -> let's test inside 3.5km on a summit finish)
  const summitRoute = makeMountainClimbRoute(30, 7.0, 30);
  for (const r of peloton) {
    r.distance = 27500; // 2.5 km to go
    r.currentGradient = 0.07;
  }
  rivalHelperWeak.distance = 27504;
  rivalHelperStrong.distance = 27502;
  groups = partitionPelotonGroups(peloton);
  updateSprintTrains(coordinator, peloton, groups, summitRoute, 0.2, 1200, false, null);
  assert.equal(
    coordinator.activeTrains['Team Jumbo']?.phase,
    'PULLING',
    'AI Mountain Train should escalate into PULLING / DRILL IT inside 3.5 km on decisive climbs'
  );

  // Now cross onto flat crest (< 3.0% gradient) -> AI Mountain Train should cleanly disband
  for (const r of peloton) {
    r.distance = 27500;
    r.currentGradient = 0.01;
  }
  groups = partitionPelotonGroups(peloton);
  updateSprintTrains(coordinator, peloton, groups, route, 0.2, 1250, false, null);
  assert.equal(
    coordinator.activeTrains['Team Jumbo'],
    undefined,
    'AI Mountain Train should cleanly disband once gradient drops below exit threshold (<3%)'
  );
});

test('Phase 3 (f): Rival AI Smart Gatekeeper surges against dangerous GC attack within 45s while ignoring weak domestique move', () => {
  const defendingLeader = makeRider({
    id: 'def-ldr',
    name: 'Yellow Jersey',
    team: 'Team Defense',
    isUserTeam: false,
    teamRole: 'leader',
    gcRank: 1,
    rating: 91,
    distance: 15000,
    speed: 12.0,
    currentGradient: 0.01,
  });
  const defendingDom = makeRider({
    id: 'def-dom',
    name: 'Defense Gatekeeper',
    team: 'Team Defense',
    isUserTeam: false,
    teamRole: 'domestique',
    rating: 80,
    criticalPower: 380,
    distance: 15001,
    speed: 12.0,
    currentGradient: 0.01,
  });
  const dangerousRival = makeRider({
    id: 'threat-gc',
    name: 'GC Challenger',
    team: 'Team Rival',
    isUserTeam: false,
    teamRole: 'leader',
    gcRank: 2,
    rating: 93,
    criticalPower: 420,
    distance: 15180, // ~15s ahead -> inside 45s gatekeeper window
    speed: 12.5,
    targetRole: 'attack',
    currentGradient: 0.01,
  });
  const weakDom = makeRider({
    id: 'weak-dom',
    name: 'Low-Threat Dom',
    team: 'Team Wildcard',
    isUserTeam: false,
    teamRole: 'domestique',
    gcRank: 90,
    rating: 62,
    criticalPower: 310,
    distance: 15000,
    speed: 12.0,
    currentGradient: 0.01,
  });

  // Case 1: High-threat GC rival attacking 15s ahead -> defending domestique activates Gatekeeper pull ('🛡️')
  let peloton = [dangerousRival, defendingDom, defendingLeader, weakDom];
  let groups = partitionPelotonGroups(peloton);
  const gatekeepDecision = updateAiRiderDecisions(defendingDom, peloton, groups, 0.5, 'sit-in', []);
  assert.equal(gatekeepDecision.role, 'pull', 'Defending rival domestique should activate Gatekeeper pull against GC challenger');
  assert.equal(gatekeepDecision.triggerEmoji, '🛡️', 'Rival Gatekeeper pull should emit shield badge');

  // Case 2: Only low-rated domestique 15s ahead (GC rival back in pack) -> defending domestique does NOT trigger Gatekeeper
  defendingDom.statusEmoji = null;
  defendingDom.roleCooldown = 0;
  dangerousRival.distance = 15000;
  dangerousRival.targetRole = 'draft';
  weakDom.distance = 15180;
  weakDom.targetRole = 'attack';
  peloton = [weakDom, defendingDom, defendingLeader, dangerousRival];
  groups = partitionPelotonGroups(peloton);
  const calmDecision = updateAiRiderDecisions(defendingDom, peloton, groups, 0.5, 'sit-in', []);
  assert.notEqual(
    calmDecision.triggerEmoji,
    '🛡️',
    `Defending rival domestique must NOT waste Gatekeeper surge on a low-threat domestique (got role=${calmDecision.role}, emoji=${calmDecision.triggerEmoji})`
  );
});
