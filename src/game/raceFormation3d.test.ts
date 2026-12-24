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

function buildRightBendCourse(bendRadiusM = 45): CourseRoute {
  const gpxPoints: GpxTrackPoint[] = [];
  const baseLat = 45.0;
  const baseLon = 6.0;
  const mPerDegLat = 111194.9;
  const mPerDegLon = mPerDegLat * Math.cos((baseLat * Math.PI) / 180);
  const stepM = 5;
  let x = 0; // East (+right when heading North)
  let y = 0; // North
  let heading = 0; // 0 = North, + = turning East (Right)
  let dist = 0;

  const straight1 = 300;
  const arcLen = bendRadiusM * (Math.PI / 2);
  const straight2 = 300;
  const totalLen = straight1 + arcLen + straight2;

  gpxPoints.push({
    lat: baseLat,
    lon: baseLon,
    ele: 200,
    cumulativeDistanceMeters: 0,
  });

  while (dist < totalLen) {
    const s = Math.min(stepM, totalLen - dist);
    const mid = dist + 0.5 * s;
    const kappa = mid >= straight1 && mid <= straight1 + arcLen ? 1 / bendRadiusM : 0;
    heading += kappa * s * 0.5;
    x += Math.sin(heading) * s;
    y += Math.cos(heading) * s;
    heading += kappa * s * 0.5;
    dist += s;
    gpxPoints.push({
      lat: baseLat + y / mPerDegLat,
      lon: baseLon + x / mPerDegLon,
      ele: 200,
      cumulativeDistanceMeters: dist,
    });
  }

  return {
    id: 'right-bend-rf3d',
    name: 'Right Bend RF3D',
    description: 'Flat course with a 90-degree right bend for race formation cornering tests',
    theme: 'meadow',
    totalDistanceKm: totalLen / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'sec-1',
        name: 'Flat Bend',
        startKm: 0,
        endKm: totalLen / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
        terrainStyle: 'steady',
        widthMeters: 7.5,
      },
    ],
    gpxTrackPoints: gpxPoints,
  } as unknown as CourseRoute;
}

test('RACE_PACELINE player leader and RACE_CHAINGANG carve corners along apexLineM instead of centerline', () => {
  const course = buildRightBendCourse(35);
  const spline = new CourseSpline3D(course, {
    stepMeters: 3.0,
    leadInMeters: 0,
    leadOutMeters: 0,
  });

  // Find actual right-turn apex distance along the smoothed spline
  let apexDist = 300;
  let maxCurv = 0;
  for (let d = 250; d <= 420; d += 2) {
    const k = spline.sampleRoadCurvature(d);
    if (k > maxCurv) {
      maxCurv = k;
      apexDist = d;
    }
  }
  assert.ok(maxCurv > 0.015, `expected strong right turn curvature (>0.015), got ${maxCurv}`);

  // 1. RACE_PACELINE: player leading at the front of a 3-rider group rides through the right-hand bend
  const plSolver = new PackPositioning3D();
  const speed = 13.5;
  const startDist = apexDist - 90;
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    distance: startDist,
    speed,
    lane3dM: 0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    pacelineRotationState: 'WORKING_LINE',
    raceFormationMode: 'RACE_PACELINE',
    raceFormationBucket: 'working',
    raceFormationPhase: 'pulling',
    raceFormationLaneOffsetM: 0,
    raceFormationFollowRiderId: null,
  });
  const f1 = makeRider({
    id: 'f1',
    distance: startDist - 2.4,
    speed,
    lane3dM: 0,
    targetRole: 'draft',
    pacelinePhase: 'following',
    pacelineRotationState: 'WORKING_LINE',
    raceFormationMode: 'RACE_PACELINE',
    raceFormationBucket: 'working',
    raceFormationPhase: 'drafting',
    raceFormationLaneOffsetM: 0,
    raceFormationFollowRiderId: 'player',
  });
  const f2 = makeRider({
    id: 'f2',
    distance: startDist - 4.8,
    speed,
    lane3dM: 0,
    targetRole: 'draft',
    pacelinePhase: 'following',
    pacelineRotationState: 'WORKING_LINE',
    raceFormationMode: 'RACE_PACELINE',
    raceFormationBucket: 'working',
    raceFormationPhase: 'drafting',
    raceFormationLaneOffsetM: 0,
    raceFormationFollowRiderId: 'f1',
  });

  const plRiders = [player, f1, f2];
  let maxPlayerRightApexM = -Infinity;
  const dt = 0.05;
  for (let i = 0; i < Math.round(9.0 / dt); i++) {
    for (const r of plRiders) r.distance += speed * dt;
    plSolver.update(plRiders, spline, dt, course.totalDistanceKm * 1000, false, [], null);
    for (let j = 0; j < plRiders.length; j++) {
      const p = plSolver.getPlacementByIndex(j);
      if (p) plRiders[j].lane3dM = p.laneM;
    }
    if (player.distance >= apexDist - 15 && player.distance <= apexDist + 25) {
      maxPlayerRightApexM = Math.max(maxPlayerRightApexM, player.lane3dM);
    }
  }
  assert.ok(
    maxPlayerRightApexM > 0.6,
    `expected RACE_PACELINE player leader to carve right apex (>0.6m), got max ${maxPlayerRightApexM.toFixed(3)}m`
  );

  // 2. RACE_CHAINGANG: advancing & recovering riders shift onto the right apex while keeping column separation
  const cgSolver = new PackPositioning3D();
  const adv = makeRider({
    id: 'adv',
    distance: startDist,
    speed,
    lane3dM: RACE_CHAINGANG_ADVANCING_LANE_M,
    targetRole: 'pull',
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'working',
    raceFormationPhase: 'chaingang_advancing',
    raceFormationLaneOffsetM: RACE_CHAINGANG_ADVANCING_LANE_M,
    raceFormationFollowRiderId: null,
  });
  const rec = makeRider({
    id: 'rec',
    distance: startDist - 0.1,
    speed,
    lane3dM: RACE_CHAINGANG_RECOVERING_LANE_M,
    targetRole: 'draft',
    raceFormationMode: 'RACE_CHAINGANG',
    raceFormationBucket: 'working',
    raceFormationPhase: 'chaingang_recovering',
    raceFormationLaneOffsetM: RACE_CHAINGANG_RECOVERING_LANE_M,
    raceFormationFollowRiderId: null,
  });
  const cgRiders = [adv, rec];
  let maxAdvApexM = -Infinity;
  let minPairSepAtApexM = Infinity;
  for (let i = 0; i < Math.round(9.0 / dt); i++) {
    for (const r of cgRiders) r.distance += speed * dt;
    cgSolver.update(cgRiders, spline, dt, course.totalDistanceKm * 1000, false, [], null);
    for (let j = 0; j < cgRiders.length; j++) {
      const p = cgSolver.getPlacementByIndex(j);
      if (p) cgRiders[j].lane3dM = p.laneM;
    }
    if (adv.distance >= apexDist - 15 && adv.distance <= apexDist + 25) {
      maxAdvApexM = Math.max(maxAdvApexM, adv.lane3dM);
      minPairSepAtApexM = Math.min(minPairSepAtApexM, adv.lane3dM - rec.lane3dM);
    }
  }
  assert.ok(
    maxAdvApexM > 1.2,
    `expected RACE_CHAINGANG advancing lane to carve right apex (>1.2m), got max ${maxAdvApexM.toFixed(3)}m`
  );
  assert.ok(
    minPairSepAtApexM > 0.75,
    `expected RACE_CHAINGANG columns to stay separated near apex (>0.75m), got min ${minPairSepAtApexM.toFixed(3)}m`
  );
});

