import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, GpxTrackPoint, RiderState } from './types.ts';
import {
  RACE_CHAINGANG_ADVANCING_LANE_M,
  RACE_CHAINGANG_RECOVERING_LANE_M,
  RACE_PACELINE_DROP_LANE_M,
} from './pacelineCoordinator.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

function buildFlatStraightCourse(lengthM = 3000): CourseRoute {
  const gpxPoints: GpxTrackPoint[] = [];
  const baseLat = 45.0;
  const baseLon = 6.0;
  const mPerDegLat = 111194.9;
  const stepM = 25;
  for (let d = 0; d <= lengthM; d += stepM) {
    gpxPoints.push({
      lat: baseLat + d / mPerDegLat,
      lon: baseLon,
      ele: 200,
      cumulativeDistanceMeters: d,
    });
  }
  return {
    id: 'flat-straight-rf3d',
    name: 'Flat Straight RF3D',
    description: 'Straight flat course for race formation 3D tests',
    difficulty: 'Flat',
    totalDistanceKm: lengthM / 1000,
    totalElevationGainM: 0,
    gpxPoints,
    elevationProfile: gpxPoints.map((p) => ({
      distanceKm: (p.cumulativeDistanceMeters ?? 0) / 1000,
      elevationM: p.ele,
      gradient: 0,
    })),
    sectors: [{ startKm: 0, endKm: lengthM / 1000, roadType: 'tarmac', widthMeters: 7.5 }],
    theme: 'meadow',
  } as unknown as CourseRoute;
}

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    id: overrides.id,
    name: overrides.name ?? `Rider ${overrides.id}`,
    team: overrides.team ?? `Team ${overrides.id}`,
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    isUserTeam: overrides.isUserTeam ?? false,
    isTrainerControlled: overrides.isTrainerControlled ?? false,
    raceMode: overrides.raceMode ?? 'grand-tour',
    teamRole: overrides.teamRole ?? 'domestique',
    archetype: 'all-rounder',
    distance: overrides.distance ?? 1000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 300,
    targetPower: overrides.targetPower ?? 300,
    criticalPower: overrides.criticalPower ?? 360,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
    draftBenefit: overrides.draftBenefit ?? 0.25,
    currentGradient: 0,
    heartRate: 155,
    cadence: 90,
    posture: 'hoods',
    targetRole: overrides.targetRole ?? 'pull',
    controlMode: overrides.controlMode ?? 'tactical',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    pacelineRotationState: overrides.pacelineRotationState ?? 'WORKING_LINE',
    lane3dM: overrides.lane3dM ?? 0,
    jerseyColor: '#e11d48',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#fed7aa',
    pedalAngle: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    harmony: 100,
    gelsRemaining: 1,
    gelCooldown: 0,
    hasFinished: false,
    maxSprintPower: 1100,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    sprintTrainStatus: overrides.sprintTrainStatus ?? 'IDLE',
    sprintTrainTeam: overrides.sprintTrainTeam ?? null,
    sprintTrainPhase: overrides.sprintTrainPhase ?? null,
    sprintTrainLaneNormX: overrides.sprintTrainLaneNormX ?? null,
    sprintTrainSlotIndex: overrides.sprintTrainSlotIndex ?? null,
    sprintTrainAnchorId: overrides.sprintTrainAnchorId ?? null,
    chaseStatus: overrides.chaseStatus ?? 'IDLE',
    playerLaneSide: overrides.playerLaneSide ?? null,
    playerLaneSideTimer: overrides.playerLaneSideTimer ?? 0,
    raceFormationMode: overrides.raceFormationMode,
    raceFormationBucket: overrides.raceFormationBucket,
    raceFormationPhase: overrides.raceFormationPhase,
    raceFormationLaneOffsetM: overrides.raceFormationLaneOffsetM,
    raceFormationFollowRiderId: overrides.raceFormationFollowRiderId,
    raceFormationSpeedDeltaMps: overrides.raceFormationSpeedDeltaMps,
  } as unknown as RiderState;
}

function stepSolver(
  solver: PackPositioning3D,
  riders: RiderState[],
  spline: CourseSpline3D,
  durationSec: number,
  dt = 1 / 30
): void {
  const steps = Math.max(1, Math.round(durationSec / dt));
  for (let i = 0; i < steps; i++) {
    for (const r of riders) {
      r.distance += r.speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
}

test('RACE_CHAINGANG separates 7 working riders into ±0.55m lanes and tucks 3 tail_pocket riders behind without forcing recovering lane', () => {
  const course = buildFlatStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();

  // 4 advancing riders (right conveyor lane +0.55m)
  const advancing = [0, 1, 2, 3].map((i) =>
    makeRider({
      id: `adv${i + 1}`,
      distance: 1000 - i * 2.4,
      speed: 12.2,
      lane3dM: 0.05 * (i - 1.5),
      targetRole: 'pull',
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: 'chaingang_advancing',
      raceFormationLaneOffsetM: RACE_CHAINGANG_ADVANCING_LANE_M,
      raceFormationFollowRiderId: i > 0 ? `adv${i}` : null,
    })
  );

  // 3 recovering riders (left conveyor lane -0.55m)
  const recovering = [0, 1, 2].map((i) =>
    makeRider({
      id: `rec${i + 1}`,
      distance: 999.2 - i * 2.4,
      speed: 11.7,
      lane3dM: -0.05 * (i - 1),
      targetRole: 'draft',
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: 'chaingang_recovering',
      raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
      raceFormationFollowRiderId: i > 0 ? `rec${i}` : null,
    })
  );

  // 3 tail_pocket riders tucked behind the working tail
  const tailPocket = [0, 1, 2].map((i) =>
    makeRider({
      id: `tail${i + 1}`,
      distance: 990.4 - i * 2.4,
      speed: 12.0,
      lane3dM: 0.12 * (i - 1),
      targetRole: 'draft',
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'tail_pocket',
      raceFormationPhase: 'tail_draft',
      raceFormationLaneOffsetM: null,
      raceFormationFollowRiderId: i === 0 ? 'adv4' : `tail${i}`,
    })
  );

  const riders = [...advancing, ...recovering, ...tailPocket];
  stepSolver(solver, riders, spline, 4.0);

  const meanAdv = advancing.reduce((s, r) => s + r.lane3dM, 0) / advancing.length;
  const meanRec = recovering.reduce((s, r) => s + r.lane3dM, 0) / recovering.length;

  assert.ok(
    Math.abs(meanAdv - RACE_CHAINGANG_ADVANCING_LANE_M) < 0.25,
    `expected advancing mean lane ~+${RACE_CHAINGANG_ADVANCING_LANE_M}m, got ${meanAdv.toFixed(3)}m`
  );
  assert.ok(
    Math.abs(meanRec - RACE_CHAINGANG_RECOVERING_LANE_M) < 0.25,
    `expected recovering mean lane ~${RACE_CHAINGANG_RECOVERING_LANE_M}m, got ${meanRec.toFixed(3)}m`
  );
  assert.ok(
    meanAdv - meanRec > 0.75,
    `expected clear advancing/recovering separation (>0.75m), got ${(meanAdv - meanRec).toFixed(3)}m`
  );

  const workingTailDist = Math.min(...advancing.map((r) => r.distance), ...recovering.map((r) => r.distance));
  for (const t of tailPocket) {
    assert.ok(
      t.distance < workingTailDist,
      `expected tail_pocket rider ${t.id} behind working tail`
    );
    assert.ok(
      t.lane3dM > RACE_CHAINGANG_RECOVERING_LANE_M + 0.15,
      `expected tail_pocket rider ${t.id} not forced into recovering lane (${RACE_CHAINGANG_RECOVERING_LANE_M}m), got ${t.lane3dM.toFixed(3)}m`
    );
  }
});

test('RACE_PACELINE peels swinging_off puller outward while 3 followers stay locked on corridorCenterM', () => {
  const course = buildFlatStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();

  const puller = makeRider({
    id: 'p1',
    distance: 1000,
    speed: 11.4,
    lane3dM: 0,
    targetRole: 'draft',
    pacelinePhase: 'rotating-off',
    pacelineRotationState: 'SWINGING_OFF',
    raceFormationMode: 'RACE_PACELINE',
    raceFormationBucket: 'working',
    raceFormationPhase: 'swinging_off',
    raceFormationLaneOffsetM: RACE_PACELINE_DROP_LANE_M,
    raceFormationFollowRiderId: null,
  });

  const followers = [0, 1, 2].map((i) =>
    makeRider({
      id: `f${i + 1}`,
      distance: 997.5 - i * 2.4,
      speed: 12.0,
      lane3dM: 0,
      targetRole: 'draft',
      pacelinePhase: i === 0 ? 'pulling' : 'following',
      pacelineRotationState: 'WORKING_LINE',
      raceFormationMode: 'RACE_PACELINE',
      raceFormationBucket: 'working',
      raceFormationPhase: i === 0 ? 'pulling' : 'drafting',
      raceFormationLaneOffsetM: 0,
      raceFormationFollowRiderId: i === 0 ? null : `f${i}`,
    })
  );

  const riders = [puller, ...followers];
  stepSolver(solver, riders, spline, 3.0);

  assert.ok(
    puller.lane3dM <= RACE_PACELINE_DROP_LANE_M + 0.30,
    `expected swinging_off puller near ${RACE_PACELINE_DROP_LANE_M}m, got ${puller.lane3dM.toFixed(3)}m`
  );
  for (const f of followers) {
    assert.ok(
      Math.abs(f.lane3dM) < 0.25,
      `expected follower ${f.id} locked near corridorCenterM (0m), got ${f.lane3dM.toFixed(3)}m`
    );
  }
});

test('Force C detached attacker passes cleanly around RACE_CHAINGANG and active Sprint Train ignores raceFormationLaneOffsetM', () => {
  // Part A: Detached attacker overtaking a RACE_CHAINGANG conveyor from directly behind
  const course = buildFlatStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();

  const conveyor = [0, 1, 2, 3, 4, 5].map((i) => {
    const isAdv = i < 3;
    return makeRider({
      id: `cg${i + 1}`,
      distance: 1000 - (i % 3) * 2.5 - (isAdv ? 0 : 0.4),
      speed: 11.5,
      lane3dM: isAdv ? RACE_CHAINGANG_ADVANCING_LANE_M : RACE_CHAINGANG_RECOVERING_LANE_M,
      targetRole: isAdv ? 'pull' : 'draft',
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: isAdv ? 'chaingang_advancing' : 'chaingang_recovering',
      raceFormationLaneOffsetM: isAdv ? RACE_CHAINGANG_ADVANCING_LANE_M : RACE_CHAINGANG_RECOVERING_LANE_M,
      raceFormationFollowRiderId: i % 3 === 0 ? null : `cg${i}`,
    });
  });

  const attacker = makeRider({
    id: 'atk1',
    distance: 988.5,
    speed: 13.8,
    power: 520,
    targetPower: 520,
    lane3dM: RACE_CHAINGANG_ADVANCING_LANE_M,
    targetRole: 'attack',
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'detached',
    raceFormationPhase: 'detached',
    raceFormationLaneOffsetM: null,
    raceFormationFollowRiderId: null,
  });

  let maxAbsAttackerLane = 0;
  const dt = 1 / 30;
  for (let i = 0; i < 90; i++) {
    for (const r of [...conveyor, attacker]) {
      r.distance += r.speed * dt;
    }
    solver.update([...conveyor, attacker], spline, dt, spline.totalDistanceM, false);
    maxAbsAttackerLane = Math.max(maxAbsAttackerLane, Math.abs(attacker.lane3dM));
  }

  assert.ok(
    maxAbsAttackerLane > 1.0,
    `expected detached attacker to step outside ±0.55m conveyor lanes (>1.0m), max |lane|=${maxAbsAttackerLane.toFixed(3)}m`
  );

  // Part B: Active Sprint Train rider ignores conflicting raceFormationLaneOffsetM (-0.55m)
  const trainSolver = new PackPositioning3D();
  const trainLeader = makeRider({
    id: 'st0',
    team: 'TrainTeam',
    distance: 1003,
    speed: 14.0,
    lane3dM: 1.8,
    targetRole: 'pull',
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainTeam: 'TrainTeam',
    sprintTrainPhase: 'PULLING',
    sprintTrainLaneNormX: 0.65,
    sprintTrainSlotIndex: 0,
    sprintTrainAnchorId: 'st0',
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'working',
    raceFormationPhase: 'chaingang_recovering',
    raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
  });
  const trainFollower = makeRider({
    id: 'st1',
    team: 'TrainTeam',
    distance: 1000.6,
    speed: 14.0,
    lane3dM: 0.8,
    targetRole: 'draft',
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainTeam: 'TrainTeam',
    sprintTrainPhase: 'PULLING',
    sprintTrainLaneNormX: 0.65,
    sprintTrainSlotIndex: 1,
    sprintTrainAnchorId: 'st0',
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'working',
    raceFormationPhase: 'chaingang_recovering',
    raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
  });

  stepSolver(trainSolver, [trainLeader, trainFollower], spline, 2.5);

  assert.ok(
    trainLeader.lane3dM > 0.5,
    `expected Sprint Train leader to ignore -0.55m formation lane and stay right (>0.5m), got ${trainLeader.lane3dM.toFixed(3)}m`
  );
  assert.ok(
    trainFollower.lane3dM > 0.5,
    `expected Sprint Train follower to ignore -0.55m formation lane and stay right (>0.5m), got ${trainFollower.lane3dM.toFixed(3)}m`
  );
});

test('player applying lateral steering inside RACE_CHAINGANG immediately detaches from ±0.55m conveyor lane', () => {
  const course = buildFlatStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();

  const player = makeRider({
    id: 'player',
    isPlayer: true,
    distance: 997.5,
    speed: 12.0,
    lane3dM: RACE_CHAINGANG_RECOVERING_LANE_M,
    targetRole: 'draft',
    playerLaneSide: 'right',
    playerLaneSideTimer: 10,
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'working',
    raceFormationPhase: 'chaingang_recovering',
    raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
    raceFormationFollowRiderId: 'cg1',
  });

  const teammates = [0, 1, 2].map((i) =>
    makeRider({
      id: `cg${i + 1}`,
      distance: 1000 - i * 2.5,
      speed: 12.0,
      lane3dM: RACE_CHAINGANG_RECOVERING_LANE_M,
      targetRole: 'draft',
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: 'chaingang_recovering',
      raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
      raceFormationFollowRiderId: i > 0 ? `cg${i}` : null,
    })
  );

  stepSolver(solver, [...teammates, player], spline, 2.0);

  assert.ok(
    player.lane3dM > 0.4,
    `expected player steering right to detach from -0.55m recovering lane (>0.4m), got ${player.lane3dM.toFixed(3)}m`
  );
  assert.ok(
    teammates[0].lane3dM < 0,
    `expected AI conveyor riders to stay on recovering left lane (<0m), got ${teammates[0].lane3dM.toFixed(3)}m`
  );
});
