import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, RiderState } from '../types.ts';
import {
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
  computeRealistic3DDraft,
} from '../drafting.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  findDistanceToNextSprintBannerM,
} from '../pelotonPositioningConfig.ts';
import { computeProtectedLeaderWheelGlueDecision } from '../ai.ts';
import { stepPhysics, BIKE_LENGTH } from '../physics.ts';
import { CourseSpline3D } from '../render3d/courseSpline3d.ts';
import {
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
} from '../render3d/packPositioning3d.ts';

const FLAT_ROUTE_WITH_INTERMEDIATE_SPRINT: CourseRoute = {
  id: 'channel-sprint-test-route',
  name: 'Flat 35km with Intermediate Sprint',
  description: 'Flat 35km tarmac stage with an intermediate sprint at 12km',
  totalDistanceKm: 35,
  totalAscentMeters: 30,
  maxGradient: 0.005,
  sectors: [
    {
      id: 's-flat',
      name: 'Flat Tarmac',
      startKm: 0,
      endKm: 35,
      description: 'Wide flat tarmac',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    },
  ],
  banners: [
    {
      id: 'is-12k',
      type: 'sprint',
      distanceKm: 12,
      name: 'Intermediate Sprint 12km',
    },
  ],
};

function makeRider(overrides: Partial<RiderState>): RiderState {
  const cp = overrides.criticalPower ?? 360;
  const power = overrides.power ?? 240;
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: overrides.archetype ?? 'all-rounder',
    team: overrides.team ?? 'Team Alpha',
    teamRole: overrides.teamRole ?? 'domestique',
    isUserTeam: overrides.isUserTeam ?? false,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    distance: overrides.distance ?? 5000,
    speed: overrides.speed ?? 11.5,
    power,
    targetPower: overrides.targetPower ?? power,
    desiredPowerWatts: overrides.desiredPowerWatts ?? overrides.targetPower ?? power,
    cadence: 90,
    heartRate: 145,
    criticalPower: cp,
    wPrimeMax: overrides.wPrimeMax ?? 20000,
    wPrimeBal: overrides.wPrimeBal ?? 18000,
    maxSprintPower: overrides.maxSprintPower ?? 1150,
    weightKg: overrides.weightKg ?? 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.30,
    posture: overrides.posture ?? 'drops',
    draftBenefit: overrides.draftBenefit ?? 0.30,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM,
    currentGradient: overrides.currentGradient ?? 0,
    glycogenPercent: 100,
    hydrationPercent: 100,
    isBonked: false,
    fatigue: 0,
    isBraking: false,
    brakeIntensity: 0,
    isCornerCoasting: false,
    hasFinished: false,
    targetRole: overrides.targetRole ?? 'draft',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    raceMode: overrides.raceMode ?? 'team',
    sprintTrainStatus: overrides.sprintTrainStatus ?? 'IDLE',
    controlMode: overrides.controlMode ?? 'manual',
    isTrainerControlled: overrides.isTrainerControlled ?? false,
    followTargetId: overrides.followTargetId ?? null,
    stageJob: overrides.stageJob,
    careerProtectedLeaderId: overrides.careerProtectedLeaderId ?? null,
    protectTargetKey: overrides.protectTargetKey ?? null,
    ...overrides,
  } as RiderState;
}

function makeStraightSpline(lengthM = 35000): CourseSpline3D {
  return {
    totalLength: lengthM,
    sampleRoadCurvature: () => 0,
    sampleIdealLateralOffset: () => 0,
    sampleGrade: () => 0,
    sampleUsableHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleRoadHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleTwoWayBlend: () => 0,
  } as unknown as CourseSpline3D;
}

function makeLeftTurnSpline(lengthM = 35000): CourseSpline3D {
  return {
    totalLength: lengthM,
    // Negative curvature = left turn (inside gutter is left edge, -laneM)
    sampleRoadCurvature: () => -0.014,
    sampleIdealLateralOffset: () => -2.2,
    sampleGrade: () => 0,
    sampleUsableHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleRoadHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleTwoWayBlend: () => 0,
  } as unknown as CourseSpline3D;
}

function stepPack(
  packPos: PackPositioning3D,
  riders: RiderState[],
  spline: CourseSpline3D,
  dt: number
): void {
  packPos.update(
    riders,
    spline,
    dt,
    FLAT_ROUTE_WITH_INTERMEDIATE_SPRINT.totalDistanceKm * 1000,
    false,
    undefined,
    null,
    null,
    null,
    0,
    FLAT_ROUTE_WITH_INTERMEDIATE_SPRINT
  );
}

test('1. Smart trainer +22W surge in default draft mode bypasses old 90W/180W traps and slips past cleanly', () => {
  assert.equal(PELOTON_POSITIONING_CONFIG.blocked.surgeSlipMinSurplusTrainerW, 20);

  const blocker = makeRider({
    id: 'blocker',
    bib: 2,
    team: 'Team Rival',
    distance: 5000 + BIKE_LENGTH + 0.45,
    speed: 11.4,
    power: 230,
    desiredPowerWatts: 230,
    lane3dM: 1.4,
  });

  // Player on smart trainer in default 'draft' mode whose followTargetId happens to be the blocker
  const player = makeRider({
    id: 'player',
    bib: 1,
    isPlayer: true,
    isTrainerControlled: true,
    controlMode: 'manual',
    targetRole: 'draft',
    followTargetId: 'blocker',
    distance: 5000,
    speed: 11.4,
    power: 265,
    targetPower: 265,
    desiredPowerWatts: 265, // ~+25-35W above match wattage (well below old 90W cruising & 180W followTarget locks!)
    lane3dM: 1.4,
    draftBenefit: 0.35,
  });

  const riders = [blocker, player];
  const dt = 0.05;
  let slipped = false;
  for (let i = 0; i < 16; i++) {
    player.power = 265;
    player.desiredPowerWatts = 265;
    blocker.power = 230;
    blocker.desiredPowerWatts = 230;
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    if ((player.surgeSlipTimerSec ?? 0) > 0 && (player.surgeSlipSide ?? 0) !== 0) {
      slipped = true;
      break;
    }
  }

  assert.equal(slipped, true, 'Smart trainer player pushing ~25W in draft mode must trigger Surge-to-Slip');
  assert.equal(player.surgeSlipSide, -1, 'Tied/clear slip should favor the open left move-up channel');
  assert.equal(player.isBlockedPowerGoverned, false, 'Active slip must keep player drive power unclamped');

  // Soft wheel-lock should also release immediately while surging/slipping
  apply3DSoftWheelLockAndBlocking(riders, dt);
  assert.equal(player.isWheelLocked3D, false, 'Soft wheel-lock must not pin a slipping trainer rider');
});

test('2. Boxed-in smart trainer player breaks out of a 3-rider pocket cleanly toward the open left channel', () => {
  const packPos = new PackPositioning3D();
  const spline = makeStraightSpline();

  // Player boxed in behind a blocker with riders tightly alongside on left (+0.6m) and right (+2.2m)
  const blocker = makeRider({
    id: 'front',
    bib: 2,
    team: 'Rival A',
    distance: 5000 + BIKE_LENGTH + 0.35,
    speed: 11.2,
    power: 220,
    desiredPowerWatts: 220,
    lane3dM: 1.4,
  });
  const wallLeft = makeRider({
    id: 'wall-l',
    bib: 3,
    team: 'Rival B',
    distance: 5000 + 0.5,
    speed: 11.2,
    power: 220,
    desiredPowerWatts: 220,
    lane3dM: 0.62,
  });
  const wallRight = makeRider({
    id: 'wall-r',
    bib: 4,
    team: 'Rival C',
    distance: 5000 + 0.5,
    speed: 11.2,
    power: 220,
    desiredPowerWatts: 220,
    lane3dM: 2.18,
  });
  const player = makeRider({
    id: 'player',
    bib: 1,
    isPlayer: true,
    isTrainerControlled: true,
    controlMode: 'manual',
    targetRole: 'draft',
    distance: 5000,
    speed: 11.2,
    power: 295,
    targetPower: 295,
    desiredPowerWatts: 295,
    lane3dM: 1.4,
  });

  const riders = [blocker, wallLeft, wallRight, player];
  const dt = 0.05;
  let passedFront = false;

  for (let step = 0; step < 210; step++) {
    player.power = 295;
    player.desiredPowerWatts = 295;
    for (const r of [blocker, wallLeft, wallRight]) {
      r.power = 220;
      r.desiredPowerWatts = 220;
    }

    computeRealistic3DDraft(riders);
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    for (const r of riders) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: 77.2,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt);
    stepPack(packPos, riders, spline, dt);

    if (player.distance > blocker.distance + 0.6) {
      passedFront = true;
      break;
    }
  }

  assert.equal(passedFront, true, 'Surging trainer player must part passive box neighbors and pass blocker');
  assert.ok(
    (player.lane3dM ?? 0) < blocker.lane3dM! - 0.35 || (player.lane3dM ?? 0) > blocker.lane3dM! + 0.35,
    `Player must step laterally clear around blocker (player=${player.lane3dM?.toFixed(2)}, blocker=${blocker.lane3dM?.toFixed(2)})`
  );
});

test('3. Cruising peloton stays compact & right-biased with open left channel on straights, but sweeps left on left turns', () => {
  const buildPeloton = (startDistM: number): RiderState[] => {
    const list: RiderState[] = [];
    for (let i = 0; i < 28; i++) {
      // Seed riders spread across the full width initially to verify they tuck into the right-biased band!
      const initLane = -2.4 + (i % 7) * 0.8;
      const row = Math.floor(i / 4);
      list.push(
        makeRider({
          id: `pel-${i}`,
          bib: i + 10,
          team: `Team ${i % 6}`,
          distance: startDistM - row * 2.5 - (i % 4) * 0.25,
          speed: 11.4,
          power: 225,
          desiredPowerWatts: 225,
          lane3dM: initLane,
        })
      );
    }
    return list;
  };

  // A) Straight mid-race section (6 km out of 35 km, far from 12 km intermediate sprint and 35 km finish)
  const straightPack = new PackPositioning3D();
  const straightSpline = makeStraightSpline();
  const straightRiders = buildPeloton(6000);
  const dt = 0.05;
  for (let step = 0; step < 140; step++) {
    for (const r of straightRiders) r.distance += r.speed * dt;
    stepPack(straightPack, straightRiders, straightSpline, dt);
  }

  const straightLanes = straightRiders.map((r) => r.lane3dM ?? 0);
  const straightMeanLane = straightLanes.reduce((a, b) => a + b, 0) / straightLanes.length;
  const straightLeftmost = Math.min(...straightLanes);
  const openLeftChannelWidthM = straightLeftmost - -ROAD_USABLE_HALF_WIDTH_M;

  assert.ok(
    straightMeanLane > 0.65,
    `Mid-race cruising peloton should be right-biased (got mean lane ${straightMeanLane.toFixed(2)}m)`
  );
  assert.ok(
    openLeftChannelWidthM >= 1.5,
    `Mid-race cruising peloton must leave >= 1.5m open left channel (got ${openLeftChannelWidthM.toFixed(2)}m, leftmost=${straightLeftmost.toFixed(2)}m)`
  );

  // B) Sustained left turn: right-bias releases and peloton sweeps smoothly toward the left apex/gutter
  const leftTurnPack = new PackPositioning3D();
  const leftTurnSpline = makeLeftTurnSpline();
  const leftTurnRiders = buildPeloton(6000);
  for (let step = 0; step < 120; step++) {
    for (const r of leftTurnRiders) r.distance += r.speed * dt;
    stepPack(leftTurnPack, leftTurnRiders, leftTurnSpline, dt);
  }
  const leftTurnMeanLane =
    leftTurnRiders.reduce((sum, r) => sum + (r.lane3dM ?? 0), 0) / leftTurnRiders.length;

  assert.ok(
    leftTurnMeanLane < straightMeanLane - 1.2,
    `Peloton must shift clearly leftward on left turns (straight=${straightMeanLane.toFixed(2)}m vs leftTurn=${leftTurnMeanLane.toFixed(2)}m)`
  );
});

test('4. Peloton fans out across full road width inside final 10 km AND approaching intermediate sprints', () => {
  assert.equal(findDistanceToNextSprintBannerM(FLAT_ROUTE_WITH_INTERMEDIATE_SPRINT, 11200), 800);
  assert.equal(findDistanceToNextSprintBannerM(FLAT_ROUTE_WITH_INTERMEDIATE_SPRINT, 8000), Infinity);

  const measureEnvelope = (startDistM: number) => {
    const packPos = new PackPositioning3D();
    const spline = makeStraightSpline();
    const riders: RiderState[] = [];
    for (let i = 0; i < 24; i++) {
      const row = Math.floor(i / 4);
      riders.push(
        makeRider({
          id: `fan-${i}`,
          bib: i + 1,
          team: `Team ${i % 6}`,
          distance: startDistM - row * 2.5,
          speed: 12.2,
          power: 260,
          desiredPowerWatts: 260,
          lane3dM: -2.0 + (i % 5) * 1.0,
        })
      );
    }
    for (let step = 0; step < 80; step++) {
      for (const r of riders) r.distance += r.speed * 0.05;
      stepPack(packPos, riders, spline, 0.05);
    }
    const envMin = riders[10].packEnvMinM ?? 0;
    const envMax = riders[10].packEnvMaxM ?? 0;
    return { envMin, envMax, width: envMax - envMin, center: 0.5 * (envMin + envMax) };
  };

  // Mid-race (6 km, 6 km before intermediate sprint, 29 km before finish): compact & right-biased
  const midRace = measureEnvelope(6000);
  // Approaching intermediate sprint (11.3 km -> 700m before 12 km sprint banner): wide fan-out!
  const intSprint = measureEnvelope(11300);
  // Inside final 10 km (28 km -> 7 km to go): wide fan-out!
  const final10Km = measureEnvelope(28000);

  assert.ok(midRace.center > 0.8, `Mid-race envelope should be right-biased (center=${midRace.center.toFixed(2)}m)`);
  assert.ok(
    intSprint.width > midRace.width + 1.2,
    `Approaching intermediate sprint must fan out wider than mid-race (intSprint=${intSprint.width.toFixed(2)}m vs midRace=${midRace.width.toFixed(2)}m)`
  );
  assert.ok(
    final10Km.width > midRace.width + 1.2,
    `Final 10 km must fan out wider than mid-race (final10Km=${final10Km.width.toFixed(2)}m vs midRace=${midRace.width.toFixed(2)}m)`
  );
  assert.ok(
    Math.abs(final10Km.center) < 0.45,
    `Final 10 km sprint fan-out should center across the full road (center=${final10Km.center.toFixed(2)}m)`
  );
});

test('5. Protected AI leader sticks like glue to human domestique through sharp lane swerves, rival bumps & move-up surges', () => {
  const packPos = new PackPositioning3D();
  const spline = makeStraightSpline();

  const humanDom = makeRider({
    id: 'human-dom',
    bib: 1,
    isPlayer: true,
    team: 'My Squad',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    careerProtectedLeaderId: 'my-leader',
    distance: 6000 + BIKE_LENGTH + 0.6,
    speed: 12.0,
    power: 280,
    desiredPowerWatts: 280,
    lane3dM: 1.4,
    playerLaneSide: 'left',
    playerLaneSideTimer: 45,
  });

  const aiLeader = makeRider({
    id: 'my-leader',
    bib: 2,
    isPlayer: false,
    team: 'My Squad',
    teamRole: 'leader',
    distance: 6000,
    speed: 12.0,
    power: 235,
    desiredPowerWatts: 235,
    lane3dM: 1.4,
  });

  // Rival actively trying to swerve into the leader's shoulder / cut into the pocket
  const bumpingRival = makeRider({
    id: 'rival-bumper',
    bib: 3,
    isPlayer: false,
    team: 'Rival Squad',
    teamRole: 'domestique',
    distance: 6000 + 0.4,
    speed: 12.0,
    power: 245,
    desiredPowerWatts: 245,
    lane3dM: 0.75,
  });

  const riders = [humanDom, aiLeader, bumpingRival];
  const dt = 0.05;

  // Simulate human domestique swinging hard across the road from +1.4m to the open left lane (~-2.4m)
  for (let step = 0; step < 80; step++) {
    for (const r of riders) r.distance += r.speed * dt;
    // Keep rival nudging right toward the leader's line on early ticks
    if (step < 25) {
      bumpingRival.lane3dM = Math.min(aiLeader.lane3dM! + 0.15, (bumpingRival.lane3dM ?? 0.75) + 0.04);
    }
    stepPack(packPos, riders, spline, dt);
  }

  assert.equal(aiLeader.protectTargetKey, 'human-dom', 'AI leader must stay anchored to human domestique');
  assert.ok(
    (humanDom.lane3dM ?? 0) < -1.0,
    `Human domestique steered into left channel (got ${humanDom.lane3dM?.toFixed(2)}m)`
  );
  const finalLatDiff = Math.abs((aiLeader.lane3dM ?? 0) - (humanDom.lane3dM ?? 0));
  assert.ok(
    finalLatDiff <= 0.40,
    `Protected leader must mirror domestique's lane change like glue (latDiff=${finalLatDiff.toFixed(2)}m, dom=${humanDom.lane3dM?.toFixed(2)}m, leader=${aiLeader.lane3dM?.toFixed(2)}m)`
  );

  // Longitudinal wheel-glue check: when human domestique accelerates ahead by 2.4m, AI leader outputs catch-up power
  humanDom.distance = aiLeader.distance + BIKE_LENGTH + 2.4;
  humanDom.speed = 13.4;
  aiLeader.speed = 12.0;
  const glueDecision = computeProtectedLeaderWheelGlueDecision(aiLeader, riders);
  assert.ok(glueDecision !== null, 'AI leader must trigger longitudinal wheel-glue when domestique surges ahead');
  assert.equal(glueDecision.protectorId, 'human-dom');
  assert.ok(
    glueDecision.targetPower > aiLeader.criticalPower * 0.90,
    `AI leader must fight with elevated catch-up power to hold domestique wheel (got ${glueDecision.targetPower}W vs CP ${aiLeader.criticalPower}W)`
  );
});
