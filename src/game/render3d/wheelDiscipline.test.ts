import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute, RiderState } from '../types.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  applyPacelineCollisionAutoBrake,
  calculateTacticalWattage,
  partitionPelotonGroups,
  evaluateLeaderCruisingPosition,
} from '../drafting.ts';
import { updateAiRiderDecisions } from '../ai.ts';
import { setPlayerLaneSideExplicit } from '../playerLaneSide.ts';
import { PELOTON_POSITIONING_CONFIG } from '../pelotonPositioningConfig.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import {
  HARD_CORE_LAT_M,
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
} from './packPositioning3d.ts';

function makeStraightCourse(): CourseRoute {
  return {
    id: 'wheel-discipline-straight',
    name: 'Straight Flat Road',
    description: 'Flat straight tarmac for wheel-discipline benchmarks',
    totalDistanceKm: 20,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Straight',
        startKm: 0,
        endKm: 20,
        description: 'Flat tarmac',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
}

function makeCurvyCourse(): CourseRoute {
  const gpxPoints: NonNullable<CourseRoute['gpxTrackPoints']> = [];
  const baseLat = 45.0;
  const baseLon = 6.0;
  const mPerDegLat = 111194.9;
  const mPerDegLon = mPerDegLat * Math.cos((baseLat * Math.PI) / 180);

  let x = 0;
  let z = 0;
  let dist = 0;
  const pushPt = (nx: number, nz: number) => {
    dist += Math.hypot(nx - x, nz - z);
    x = nx;
    z = nz;
    gpxPoints.push({
      lat: baseLat + z / mPerDegLat,
      lon: baseLon + x / mPerDegLon,
      ele: 500,
      cumulativeDistanceMeters: dist,
    });
  };

  gpxPoints.push({ lat: baseLat, lon: baseLon, ele: 500, cumulativeDistanceMeters: 0 });
  // Straight north 0 -> 450m
  for (let d = 20; d <= 450; d += 20) pushPt(0, d);
  // Tight 90-degree right bend (radius 45m -> curvature ~0.022 rad/m)
  const r = 45;
  for (let i = 1; i <= 18; i++) {
    const theta = (i / 18) * (Math.PI / 2);
    pushPt(r * (1 - Math.cos(theta)), 450 + r * Math.sin(theta));
  }
  // Straight east for 500m
  for (let d = 20; d <= 500; d += 20) pushPt(r + d, 450 + r);

  return {
    id: 'wheel-discipline-curvy',
    name: 'Winding Corner Circuit',
    description: 'High-curvature 90-degree corner for racing-line preservation checks',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    gpxTrackPoints: gpxPoints,
    sectors: [
      {
        id: 'c1',
        name: 'Technical Bend',
        startKm: 0,
        endKm: dist / 1000,
        description: '90-degree corner',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
}

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  const cp = overrides.criticalPower ?? 360;
  return {
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Team A',
    country: 'BEL',
    isPlayer: false,
    raceMode: 'team',
    teamRole: 'domestique',
    riderType: 'all-rounder',
    distance: 2000,
    speed: 11.5,
    power: 240,
    targetPower: 240,
    criticalPower: cp,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    bib: overrides.bib ?? 10,
    glycogen: 100,
    weightKg: 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.275,
    draftBenefit: 0,
    posture: 'hoods',
    targetRole: 'draft',
    pacelinePhase: 'following',
    hasFinished: false,
    isBonked: false,
    lane3dM: 0,
    ...overrides,
  } as RiderState;
}

test('Wheel Discipline 1: Main Peloton cruising holds straight lines with minimal swerving and zero frame clipping', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const baseSpeed = 11.6;

  const riders: RiderState[] = [];
  for (let i = 0; i < 24; i++) {
    const row = Math.floor(i / 3);
    const col = (i % 3) - 1;
    // Right-biased columns inside cruising peloton corridor
    const initLane = 0.55 + col * 0.78;
    riders.push(
      makeRider({
        id: `peloton-${i}`,
        team: `Team ${i % 6}`,
        distance: 3200 - row * 2.25,
        speed: baseSpeed + ((i % 3) - 1) * 0.04,
        power: i < 2 ? 330 : 230,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: initLane,
      })
    );
  }

  // Warm up 15 frames (0.5s) to settle initial columns
  for (let f = 0; f < 15; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  let totalAbsLatVel = 0;
  let latVelSamples = 0;
  let maxCruiserLatVel = 0;
  let directionReversals = 0;
  let hardCoreClips = 0;
  const prevSign = new Map<string, number>();

  // Measure over 12 seconds (360 frames) with gentle realistic speed ripples
  for (let f = 0; f < 360; f++) {
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      // Subtle ±0.18 m/s cadence/slope ripple
      const ripple = Math.sin(f * 0.08 + i * 1.1) * 0.18;
      r.speed = baseSpeed + ripple;
      r.distance += r.speed * dt;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt, { raceTension: 0.25 });
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    for (let i = 2; i < riders.length; i++) {
      const r = riders[i];
      const placement = solver.getPlacement(r.id)!;
      const absV = Math.abs(placement.laneVelMps);
      totalAbsLatVel += absV;
      latVelSamples++;
      if (absV > maxCruiserLatVel) maxCruiserLatVel = absV;
      const sign = absV > 0.18 ? Math.sign(placement.laneVelMps) : 0;
      const prev = prevSign.get(r.id) ?? 0;
      if (sign !== 0 && prev !== 0 && sign !== prev) {
        directionReversals++;
      }
      if (sign !== 0) prevSign.set(r.id, sign);
    }

    // Check strict Hard Core frame non-overlap
    for (let a = 0; a < riders.length; a++) {
      const pA = solver.getPlacement(riders[a].id)!;
      for (let b = a + 1; b < riders.length; b++) {
        const pB = solver.getPlacement(riders[b].id)!;
        if (Math.abs(pA.visualDistM - pB.visualDistM) < 1.25) {
          if (Math.abs(pA.laneM - pB.laneM) < HARD_CORE_LAT_M - 0.04) {
            hardCoreClips++;
          }
        }
      }
    }
  }

  const meanAbsLatVel = totalAbsLatVel / Math.max(1, latVelSamples);
  const reversalsPerRiderPerMin = (directionReversals / (riders.length - 2)) * (60 / 12);

  assert.ok(
    meanAbsLatVel < 0.08,
    `Expected calm peloton mean lateral speed < 0.08 m/s, got ${meanAbsLatVel.toFixed(4)} m/s`
  );
  assert.ok(
    maxCruiserLatVel <= 0.55,
    `Expected calm peloton peak lateral speed <= 0.55 m/s, got ${maxCruiserLatVel.toFixed(3)} m/s`
  );
  assert.ok(
    reversalsPerRiderPerMin <= 2.5,
    `Expected minimal lane reversals (<= 2.5/rider/min), got ${reversalsPerRiderPerMin.toFixed(2)}`
  );
  assert.equal(hardCoreClips, 0, `Expected zero hard-core bike frame overlaps, got ${hardCoreClips}`);
});

test('Wheel Discipline 2: Z2 coffee ride (botErgRacePackMode) holds steady 2-3 wide columns through power/speed ripples', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const baseSpeed = 10.6;

  const riders: RiderState[] = [
    makeRider({
      id: 'captain-1',
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'pull',
      pacelinePhase: 'pulling',
      distance: 2504.4,
      speed: baseSpeed,
      lane3dM: -0.25,
    }),
    makeRider({
      id: 'captain-2',
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'pull',
      pacelinePhase: 'pulling',
      distance: 2504.2,
      speed: baseSpeed,
      lane3dM: 0.55,
    }),
    makeRider({
      id: 'player',
      isPlayer: true,
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'draft',
      pacelinePhase: 'following',
      distance: 2502.0,
      speed: baseSpeed,
      lane3dM: 0.55,
    }),
    makeRider({
      id: 'bot-3',
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'draft',
      pacelinePhase: 'following',
      distance: 2502.1,
      speed: baseSpeed,
      lane3dM: -0.25,
    }),
    makeRider({
      id: 'bot-4',
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'draft',
      pacelinePhase: 'following',
      distance: 2499.7,
      speed: baseSpeed,
      lane3dM: 0.55,
    }),
    makeRider({
      id: 'bot-5',
      team: 'Visma',
      raceMode: 'group-ride',
      botErgRacePackMode: true,
      targetRole: 'draft',
      pacelinePhase: 'following',
      distance: 2499.6,
      speed: baseSpeed,
      lane3dM: -0.25,
    }),
  ];

  // Warmup
  for (let f = 0; f < 15; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const startLanes = new Map<string, number>();
  for (const r of riders) startLanes.set(r.id, solver.getPlacement(r.id)!.laneM);

  let maxDriftM = 0;
  let maxLatVel = 0;
  let falsePassCount = 0;

  // Simulate 10s with ±0.55 m/s ERG speed fluctuations (previously triggered immediate Force C swerves at 0.45 m/s!)
  for (let f = 0; f < 300; f++) {
    for (let i = 0; i < riders.length; i++) {
      const r = riders[i];
      const ergRipple = i >= 3 ? Math.sin(f * 0.14 + i * 2.1) * 0.55 : 0;
      r.speed = baseSpeed + ergRipple;
      r.distance += r.speed * dt;
    }
    apply3DSoftWheelLockAndBlocking(riders, dt, { raceTension: 0.1 });
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    for (const r of riders) {
      const pl = solver.getPlacement(r.id)!;
      const st = solver.getRiderSpatialState(r.id)!;
      const drift = Math.abs(pl.laneM - startLanes.get(r.id)!);
      if (drift > maxDriftM) maxDriftM = drift;
      if (Math.abs(pl.laneVelMps) > maxLatVel) maxLatVel = Math.abs(pl.laneVelMps);
      if (st.passTargetId !== null) falsePassCount++;
    }
  }

  assert.equal(falsePassCount, 0, `Expected zero false Force C passes in Z2 coffee ride, got ${falsePassCount}`);
  assert.ok(
    maxDriftM < 0.25,
    `Expected Z2 group ride riders to hold steady straight columns (maxDrift=${maxDriftM.toFixed(3)}m)`
  );
  assert.ok(
    maxLatVel < 0.35,
    `Expected calm lateral speed in Z2 group ride (maxLatVel=${maxLatVel.toFixed(3)} m/s)`
  );
});

test('Wheel Discipline 3: Catching a slightly slower wheel eases speed to hold wheel instead of swerving, while surging passes cleanly', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // Part A: Cruising rider catching a slightly slower wheel (+0.65 m/s) holds straight line and eases speed
  const ahead = makeRider({
    id: 'ahead-steady',
    team: 'Team A',
    distance: 2002.1,
    speed: 11.0,
    power: 240,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.4,
  });
  const follower = makeRider({
    id: 'follower-cruise',
    team: 'Team B',
    distance: 2000.0,
    speed: 11.65,
    power: 260,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.4,
  });

  // 1. applyPacelineCollisionAutoBrake must ease speed without swerving sideways on a normal follower
  const laneBeforeAutoBrake = follower.lane3dM!;
  const speedBeforeAutoBrake = follower.speed;
  follower.distance = 2000.2; // 1.9m center gap (< MIN_CENTER_DISTANCE 2.17m)
  applyPacelineCollisionAutoBrake([ahead, follower], dt);
  assert.equal(
    follower.lane3dM,
    laneBeforeAutoBrake,
    'Cruising follower catching a slightly slower wheel must NOT swerve sideways in physics spacing pass'
  );
  assert.ok(
    follower.speed < speedBeforeAutoBrake,
    `Cruising follower should ease speed slightly to hold wheel (${speedBeforeAutoBrake} -> ${follower.speed.toFixed(3)})`
  );

  // 2. Over 2s of 3D soft wheel lock + PackPositioning3D, cruising follower stays on the wheel with zero Force C pass
  follower.distance = 1999.9;
  follower.speed = 11.65;
  for (let f = 0; f < 60; f++) {
    ahead.distance += ahead.speed * dt;
    follower.distance += follower.speed * dt;
    apply3DSoftWheelLockAndBlocking([ahead, follower], dt, { raceTension: 0.2 });
    solver.update([ahead, follower], spline, dt, spline.totalDistanceM, false);
  }
  const stCruise = solver.getRiderSpatialState('follower-cruise')!;
  assert.equal(stCruise.passTargetId, null, 'Cruising follower should NOT trigger Force C overtake for mild +0.65 m/s ripple');
  assert.ok(
    Math.abs((follower.lane3dM ?? 0) - (ahead.lane3dM ?? 0)) < 0.16,
    `Cruising follower should stay cleanly behind ahead wheel (follower=${(follower.lane3dM ?? 0).toFixed(3)}m, ahead=${(ahead.lane3dM ?? 0).toFixed(3)}m)`
  );
  assert.ok(
    follower.speed <= ahead.speed + 0.25,
    `Cruising follower should have eased speed to hold wheel (${follower.speed.toFixed(2)} vs ${ahead.speed.toFixed(2)})`
  );

  // Part B: Actively attacking/surging rider DOES step out and pass cleanly
  const attacker = makeRider({
    id: 'attacker-surge',
    team: 'Team C',
    distance: 1999.8,
    speed: 13.0,
    power: 520,
    targetRole: 'attack',
    pacelinePhase: 'pulling',
    lane3dM: 0.4,
  });
  const passSolver = new PackPositioning3D();
  const ahead2 = makeRider({ ...ahead, id: 'ahead-2', distance: 2002.1, lane3dM: 0.4 });
  for (let f = 0; f < 45; f++) {
    ahead2.distance += ahead2.speed * dt;
    attacker.distance += attacker.speed * dt;
    passSolver.update([ahead2, attacker], spline, dt, spline.totalDistanceM, false);
  }
  assert.ok(
    Math.abs((attacker.lane3dM ?? 0) - (ahead2.lane3dM ?? 0)) >= 0.75,
    `Attacking rider should step cleanly around slower wheel (latSep=${Math.abs((attacker.lane3dM ?? 0) - (ahead2.lane3dM ?? 0)).toFixed(2)}m)`
  );
});

test('Wheel Discipline 4: Player Auto steering locks onto current wheel with zero idle hunting and responds immediately to manual Left/Right', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 11.4;

  // Non-teammate rival directly ahead inside right-biased peloton band (+1.45m), plus a stacked wake pocket to the left (+0.15m)
  const player = makeRider({
    id: 'human-auto',
    isPlayer: true,
    team: 'User Squad',
    distance: 2500.0,
    speed,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 1.45,
  });
  const rivalWheel = makeRider({
    id: 'rival-wheel',
    team: 'Rival A',
    distance: 2502.3,
    speed,
    power: 250,
    targetRole: 'draft',
    lane3dM: 1.45,
  });
  const temptingPocket1 = makeRider({
    id: 'pocket-1',
    team: 'Rival B',
    distance: 2502.3,
    speed,
    power: 280,
    lane3dM: 0.15,
  });
  const temptingPocket2 = makeRider({
    id: 'pocket-2',
    team: 'Rival C',
    distance: 2504.6,
    speed,
    power: 280,
    lane3dM: 0.15,
  });
  const riders: RiderState[] = [player, rivalWheel, temptingPocket1, temptingPocket2];
  for (let i = 0; i < 18; i++) {
    const row = Math.floor(i / 3);
    const col = i % 3;
    riders.push(
      makeRider({
        id: `pack-bg-${i}`,
        team: `Pack ${i % 5}`,
        distance: 2517.0 - row * 2.25,
        speed,
        power: row === 0 ? 320 : 230,
        targetRole: row === 0 ? 'pull' : 'draft',
        pacelinePhase: row === 0 ? 'pulling' : 'following',
        lane3dM: 1.45 + (col - 1) * 0.78,
      })
    );
  }

  // Auto mode (playerLaneSide = null): run 150 frames (5s) inside pack
  for (let f = 0; f < 150; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
  const stAuto = solver.getRiderSpatialState('human-auto')!;
  assert.equal(stAuto.playerAutoWheelId, 'rival-wheel', 'Player Auto should lock onto rival wheel directly ahead');
  assert.ok(
    Math.abs((player.lane3dM ?? 0) - (rivalWheel.lane3dM ?? 0)) <= 0.18 && (player.lane3dM ?? 0) > 1.0,
    `Player Auto should stay locked onto rival wheel with zero idle hunting toward side pocket (player=${(player.lane3dM ?? 0).toFixed(3)}m, rival=${(rivalWheel.lane3dM ?? 0).toFixed(3)}m)`
  );

  // Switch to Manual Left: must immediately release Auto wheel lock and move decisively left
  setPlayerLaneSideExplicit(player, 'left');
  for (let f = 0; f < 45; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
  assert.equal(stAuto.playerAutoWheelId, null, 'Manual Left steering must immediately release Auto wheel lock');
  assert.ok(
    (player.lane3dM ?? 0) < 0.0,
    `Manual Left steering must move player decisively to left side (lane=${(player.lane3dM ?? 0).toFixed(2)}m)`
  );
});

test('Wheel Discipline 5: Corner racing lines remain untouched on bends', () => {
  const course = makeCurvyCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 13.5;

  // Locate the 90-degree high-curvature bend on the circuit
  let bendDistM = 480;
  let bestCurv = 0;
  for (let d = 100; d < spline.totalDistanceM - 100; d += 10) {
    const absCurv = Math.abs(spline.sampleCurvature(d));
    if (absCurv > bestCurv) {
      bestCurv = absCurv;
      bendDistM = d;
    }
  }
  assert.ok(bestCurv > 0.008, `Test course should have a real corner (maxCurv=${bestCurv.toFixed(4)})`);

  const player = makeRider({
    id: 'corner-player',
    isPlayer: true,
    team: 'User Squad',
    distance: bendDistM - 60,
    speed,
    power: 280,
    targetRole: 'draft',
    lane3dM: 0,
  });
  const lead = makeRider({
    id: 'corner-lead',
    team: 'Rival A',
    distance: bendDistM - 57.5,
    speed,
    power: 320,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });

  let maxCornerSeverity = 0;
  let sawRacingLineShift = false;
  for (let f = 0; f < 180; f++) {
    player.distance += speed * dt;
    lead.distance += speed * dt;
    solver.update([lead, player], spline, dt, spline.totalDistanceM, false);
    const stP = solver.getRiderSpatialState('corner-player')!;
    if (stP.cornerSeverity > maxCornerSeverity) maxCornerSeverity = stP.cornerSeverity;
    if (stP.cornerSeverity > 0.15 && Math.abs(stP.targetLaneM) > 0.35) {
      sawRacingLineShift = true;
    }
  }

  assert.ok(maxCornerSeverity > 0.15, `Expected cornerSeverity > 0.15 through bend (got ${maxCornerSeverity.toFixed(3)})`);
  assert.ok(sawRacingLineShift, 'Corner racing-line targeting must remain active through bends even in Player Auto mode');
  assert.ok(
    PELOTON_POSITIONING_CONFIG.wheelDiscipline.calmLaneVelMps <= 0.40,
    'Calm straight-line lateral velocity cap should remain disciplined'
  );
  assert.ok(ROAD_USABLE_HALF_WIDTH_M > 2.5);
});

test('Wheel Discipline 6: Player Auto exposed in open wind slides smoothly onto offset wheel ahead and locks straight', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 10.2;

  // Mirrors 3-rider breakaway: 2 riders single-file on right (+1.15m), player exposed in wind at center (0.0m)
  const puller = makeRider({
    id: 'break-1',
    team: 'UAE',
    distance: 4004.5,
    speed,
    power: 390,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 1.15,
  });
  const secondWheel = makeRider({
    id: 'break-2',
    team: 'UAE',
    distance: 4002.3,
    speed,
    power: 310,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 1.15,
  });
  const player = makeRider({
    id: 'break-you',
    isPlayer: true,
    team: 'Visma',
    distance: 4000.0,
    speed,
    power: 340,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.0,
  });
  const riders = [puller, secondWheel, player];

  for (let f = 0; f < 120; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const stYou = solver.getRiderSpatialState('break-you')!;
  assert.equal(stYou.playerAutoWheelId, 'break-2', 'Player Auto should acquire the nearby wheel instead of staying in the wind');
  assert.ok(
    Math.abs((player.lane3dM ?? 0) - (secondWheel.lane3dM ?? 0)) <= 0.18,
    `Player Auto should slide smoothly into slipstream behind break-2 (player=${(player.lane3dM ?? 0).toFixed(3)}m, ahead=${(secondWheel.lane3dM ?? 0).toFixed(3)}m)`
  );

  // Verify rock-solid hold over the next 3s once tucked into the draft
  let maxPostLockVel = 0;
  for (let f = 0; f < 90; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    const v = Math.abs(solver.getPlacement('break-you')!.laneVelMps);
    if (v > maxPostLockVel) maxPostLockVel = v;
  }
  assert.ok(
    maxPostLockVel <= 0.36,
    `Once tucked into draft, player should hold steady without hunting (maxPostLockVel=${maxPostLockVel.toFixed(3)} m/s)`
  );
});

test('Wheel Discipline 7: Cruising leader holds wheels anywhere when calm and moves up with hysteresis near key moments', () => {
  const speed = 11.4;
  const riders: RiderState[] = [];
  for (let i = 0; i < 20; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    riders.push(
      makeRider({
        id: `pack-${i}`,
        bib: i + 1,
        team: `Team ${i % 5}`,
        teamRole: i === 4 ? 'leader' : 'domestique',
        distance: 5000 - row * 2.3 - col * 0.2,
        speed,
        power: i < 2 ? 320 : 220,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: col === 0 ? 1.25 : 2.05,
        draftBenefit: 0.34,
        racePhaseTension: 0.0,
        positioningUrgency: 0.0,
      })
    );
  }
  const leader = riders[4];

  // 1. Calm road (positioningUrgency = 0.0): leader is content even at the back of the pack
  leader.distance = riders[15].distance - 0.5;
  const groupsCalmBack = partitionPelotonGroups(riders);
  const evalCalmBack = evaluateLeaderCruisingPosition(leader, riders, 0.0);
  assert.equal(evalCalmBack.wantsMoveUp, false, 'Leader on a calm road should hold wheels anywhere to save energy');
  calculateTacticalWattage(leader, 'draft', riders, groupsCalmBack);
  assert.equal(leader.cruisingMoveUpActive, false);
  assert.equal(leader.isMovingUp, false);

  // 2. Approaching key moment (climb/cobbles/banner/finale -> positioningUrgency = 0.65):
  //    Leader near front (rank 4 of 20 = 20%) is satisfied and holds wheels
  leader.positioningUrgency = 0.65;
  leader.distance = riders[3].distance - 0.1;
  const evalHappy = evaluateLeaderCruisingPosition(leader, riders, 0.65);
  assert.equal(evalHappy.wantsMoveUp, false, 'Leader already near front should be satisfied and follow wheels');
  const groupsHappy = partitionPelotonGroups(riders);
  const draftHappy = calculateTacticalWattage(leader, 'draft', riders, groupsHappy);
  assert.equal(leader.cruisingMoveUpActive, false);
  assert.equal(leader.isMovingUp, false);

  // 3. Drifts back to 16th of 20 near a key moment: activates controlled move-up
  leader.distance = riders[15].distance - 0.5;
  const groupsBack = partitionPelotonGroups(riders);
  const evalUnhappy = evaluateLeaderCruisingPosition(leader, riders, 0.65);
  assert.ok(evalUnhappy.rank > evalUnhappy.unhappyRank);
  assert.equal(evalUnhappy.wantsMoveUp, true, 'Leader deep in pack near a key moment should want to move up');
  const draftMoveUp = calculateTacticalWattage(leader, 'draft', riders, groupsBack);
  assert.equal(leader.cruisingMoveUpActive, true);
  assert.equal(leader.isMovingUp, true);
  assert.ok(
    draftMoveUp.calculatedWatts > draftHappy.calculatedWatts &&
      draftMoveUp.calculatedWatts <= Math.round(leader.criticalPower * 1.10),
    `Key-moment solo move-up should increase watts smoothly (happy=${draftHappy.calculatedWatts}W, moveUp=${draftMoveUp.calculatedWatts}W)`
  );

  // 4. Hysteresis mid-band (between satisfiedRank and unhappyRank): keeps moving up until satisfied
  leader.distance = riders[evalUnhappy.satisfiedRank + 1].distance - 0.1;
  const evalMid = evaluateLeaderCruisingPosition(leader, riders, 0.65);
  assert.equal(evalMid.wantsMoveUp, true, 'Hysteresis should keep move-up active until reaching satisfied rank');

  // 5. Reaches satisfied rank (rank 4): clears move-up and locks calmly back into wheels
  leader.distance = riders[3].distance + 0.1;
  const evalSettled = evaluateLeaderCruisingPosition(leader, riders, 0.65);
  assert.equal(evalSettled.wantsMoveUp, false, 'Once inside satisfied rank, leader should settle back into draft');
  const groupsSettled = partitionPelotonGroups(riders);
  calculateTacticalWattage(leader, 'draft', riders, groupsSettled);
  assert.equal(leader.isMovingUp, false);
});

test('Wheel Discipline 8: Exposed leader surveys front & back, eases back longitudinally when boxed beside a wall, and tucks into draft once clear', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 11.4;

  // Two-rider column on lane 0.35m (front at +2.6m, side-by-side blocker at +0.2m) with an OPEN sheltered pocket behind blocker!
  // Exposed leader rides on the outside flank at lane 1.15m in open wind (0% draft).
  const columnLead = makeRider({
    id: 'col-lead',
    bib: 1,
    team: 'Team A',
    distance: 3002.6,
    speed,
    power: 330,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.35,
  });
  const sideWall = makeRider({
    id: 'side-wall',
    bib: 2,
    team: 'Team B',
    distance: 3000.2,
    speed,
    power: 240,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.35,
  });
  const exposedLeader = makeRider({
    id: 'exposed-leader',
    bib: 11,
    team: 'Team C',
    teamRole: 'leader',
    distance: 3000.0,
    speed,
    power: 280,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 1.15,
    draftBenefit: 0.0,
  });
  // Tail anchor 7m behind so leader isn't at the absolute tail of the group
  const tailAnchor = makeRider({
    id: 'tail-anchor',
    bib: 3,
    team: 'Team D',
    distance: 2993.5,
    speed,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.35,
  });
  const riders = [columnLead, sideWall, exposedLeader, tailAnchor];

  // Run 8 frames while boxed beside sideWall: exposedLeader must spot the open pocket behind sideWall
  // and set windSlotEaseBackActive = true while holding straight without swerving into sideWall
  let sawEaseBackActive = false;
  for (let f = 0; f < 10; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    if (exposedLeader.windSlotEaseBackActive) sawEaseBackActive = true;
  }
  assert.equal(
    sawEaseBackActive,
    true,
    'Exposed leader boxed beside a side wall with an open pocket behind should activate windSlotEaseBackActive'
  );
  assert.ok(
    (exposedLeader.lane3dM ?? 0) > 0.85,
    `Leader should hold straight line while easing back instead of swerving into side wall (lane=${(exposedLeader.lane3dM ?? 0).toFixed(2)}m)`
  );

  // Verify calculateTacticalWattage('draft') responds to windSlotEaseBackActive by easing watts below cruise
  const groups = partitionPelotonGroups(riders);
  const easeEval = calculateTacticalWattage(exposedLeader, 'draft', riders, groups);
  assert.ok(
    easeEval.calculatedWatts <= Math.round(exposedLeader.criticalPower * 0.58),
    `windSlotEaseBackActive should gently ease wattage to drop behind wall (got ${easeEval.calculatedWatts}W)`
  );

  // Simulate easing back ~2.3m behind sideWall so the sheltered pocket opens cleanly
  exposedLeader.distance = sideWall.distance - 2.3;
  for (let f = 0; f < 90; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
  assert.equal(
    exposedLeader.windSlotEaseBackActive,
    false,
    'Once clear of the wall and tucked into draft, windSlotEaseBackActive should clear'
  );
  assert.ok(
    Math.abs((exposedLeader.lane3dM ?? 0) - (sideWall.lane3dM ?? 0)) <= 0.25,
    `Once clear behind side-wall, exposed leader should tuck cleanly into its draft (leader=${(exposedLeader.lane3dM ?? 0).toFixed(2)}m, wall=${(sideWall.lane3dM ?? 0).toFixed(2)}m)`
  );
});

test('Wheel Discipline 9: Cruising domestique shields leader calmly when quiet and lifts them up near key moments', () => {
  const speed = 11.4;
  const riders: RiderState[] = [];
  // Build a 16-rider peloton; Team Blue leader (index 13 -> rank 14 of 16) sits deep in pack,
  // and their idle cruising domestique sits on their nose.
  for (let i = 0; i < 16; i++) {
    const isBlueLeader = i === 13;
    const isBlueDom = i === 12;
    riders.push(
      makeRider({
        id: isBlueLeader ? 'blue-leader' : isBlueDom ? 'blue-dom' : `rival-${i}`,
        bib: i + 1,
        team: isBlueLeader || isBlueDom ? 'Team Blue' : `Team ${i % 4}`,
        isUserTeam: false,
        teamRole: isBlueLeader ? 'leader' : 'domestique',
        stageJob: undefined,
        distance: isBlueLeader ? 4980.0 : isBlueDom ? 4982.3 : 5002.0 - i * 1.5,
        speed,
        power: i < 2 ? 320 : 230,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: 0.45,
        draftBenefit: isBlueLeader ? 0.34 : 0.10,
        racePhaseTension: 0.0,
        positioningUrgency: 0.0,
      })
    );
  }
  const blueDom = riders[12];
  const blueLeader = riders[13];
  const groups = partitionPelotonGroups(riders);

  // 1. Calm road (positioningUrgency = 0.0): domestique shields leader calmly WITHOUT surging forward
  updateAiRiderDecisions(blueDom, riders, groups, 0.25);
  assert.equal(blueDom.isHoldingLeaderNose, true, 'Cruising domestique should still hold leader nose when calm');
  assert.equal(blueLeader.cruisingMoveUpActive, false, 'Leader deep in pack on a calm road should stay content');
  assert.equal(blueDom.isMovingUp, false, 'Domestique should NOT surge forward on a calm road');

  // 2. Approaching key moment (positioningUrgency = 0.65): domestique activates escort lift cleanly on left edge
  blueLeader.positioningUrgency = 0.65;
  blueDom.positioningUrgency = 0.65;
  const liftDecision = updateAiRiderDecisions(blueDom, riders, groups, 0.25);
  assert.equal(blueDom.isHoldingLeaderNose, true, 'Cruising domestique should hold leader nose to keep leader in draft');
  assert.equal(blueLeader.cruisingMoveUpActive, true, 'Leader in back half near a key moment should want to move up');
  assert.equal(blueDom.isMovingUp, true, 'Seated domestique should activate escort lift when leader needs position near a key moment');
  assert.ok(
    liftDecision.targetPower >= Math.round(blueDom.criticalPower * 0.78) &&
      liftDecision.targetPower <= Math.round(blueDom.criticalPower * 1.15),
    `Escort lift power should be smooth and followable (got ${liftDecision.targetPower}W)`
  );
  assert.ok(
    (blueDom.pacelineLaneTargetM ?? 0) < 0,
    `Domestique lifting leader should guide onto open left move-up edge (laneTarget=${blueDom.pacelineLaneTargetM})`
  );

  // 3. Move leader + domestique into top 20% of pack (rank 3/16): domestique stays calmly on leader's nose with zero surge!
  blueLeader.distance = 4999.2;
  blueDom.distance = 5001.5;
  blueLeader.cruisingMoveUpActive = false;
  const groupsFront = partitionPelotonGroups(riders);
  updateAiRiderDecisions(blueDom, riders, groupsFront, 0.25);
  assert.equal(blueDom.isHoldingLeaderNose, true, 'Domestique continues shielding leader on nose once satisfied');
  assert.equal(blueDom.isMovingUp, false, 'Domestique should stop lifting once leader is satisfied with pack position');
});

test('Wheel Discipline 10: Cruising domestiques tolerate light wind and hold straight lines while leaders seek shelter', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course);
  const dt = 1 / 30;
  const speed = 11.4;

  // Helper builds identical 17-rider peloton where the test subject sits on the front-right flank (1.98m)
  // diagonally behind the 1.35m front column (receiving ~12-16% light partial wake — right between
  // domestique 8% tolerance and leader 22% tolerance), while full shelter sits directly behind shelter-wheel at 1.35m.
  const runRoleWindTrial = (teamRole: 'leader' | 'domestique', isHoldingLeaderNose: boolean) => {
    const solver = new PackPositioning3D();
    const riders: RiderState[] = [];
    riders.push(
      makeRider({
        id: 'front-puller',
        bib: 1,
        team: 'Team A',
        distance: 4025.0,
        speed,
        power: 340,
        targetRole: 'pull',
        pacelinePhase: 'pulling',
        lane3dM: 1.35,
      })
    );
    riders.push(
      makeRider({
        id: 'shelter-wheel',
        bib: 2,
        team: 'Team B',
        distance: 4022.3,
        speed,
        power: 240,
        targetRole: 'draft',
        pacelinePhase: 'following',
        lane3dM: 1.35,
      })
    );
    const subject = makeRider({
      id: 'subject',
      bib: 50,
      team: 'Team Z',
      teamRole,
      isHoldingLeaderNose,
      distance: 4020.0,
      speed,
      power: 240,
      targetRole: 'draft',
      pacelinePhase: 'following',
      lane3dM: 1.88,
    });
    riders.push(subject);
    // Trailing main peloton body (14 riders) so this is a genuine ARCHETYPE_CODE_PELOTON pack
    for (let i = 0; i < 14; i++) {
      const row = Math.floor(i / 2);
      const col = i % 2;
      riders.push(
        makeRider({
          id: `pack-${i}`,
          bib: i + 10,
          team: `Team ${i % 4}`,
          distance: 4017.0 - row * 2.3,
          speed,
          power: 230,
          targetRole: 'draft',
          pacelinePhase: 'following',
          lane3dM: col === 0 ? 1.35 : 2.00,
        })
      );
    }

    let startLaneM = subject.lane3dM ?? 1.88;
    for (let f = 0; f < 90; f++) {
      for (const r of riders) r.distance += speed * dt;
      solver.update(riders, spline, dt, spline.totalDistanceM, false);
      if (f === 0) startLaneM = subject.lane3dM ?? startLaneM;
    }
    return {
      startLaneM,
      finalLaneM: subject.lane3dM ?? 0,
      lateralMoveM: Math.abs((subject.lane3dM ?? 0) - startLaneM),
    };
  };

  const leaderTrial = runRoleWindTrial('leader', false);
  const domTrial = runRoleWindTrial('domestique', false);
  const shieldDomTrial = runRoleWindTrial('domestique', true);

  assert.ok(
    leaderTrial.finalLaneM < leaderTrial.startLaneM - 0.22,
    `Exposed leader should move decisively into shelter (start=${leaderTrial.startLaneM.toFixed(2)}m -> final=${leaderTrial.finalLaneM.toFixed(2)}m)`
  );
  assert.ok(
    domTrial.lateralMoveM < leaderTrial.lateralMoveM * 0.5,
    `Cruising domestique should tolerate light wind far more calmly than leader (domMove=${domTrial.lateralMoveM.toFixed(3)}m vs leaderMove=${leaderTrial.lateralMoveM.toFixed(3)}m)`
  );
  assert.ok(
    shieldDomTrial.lateralMoveM < 0.03,
    `Nose-shielding domestique must hold a rock-steady straight line in the wind (move=${shieldDomTrial.lateralMoveM.toFixed(3)}m)`
  );
});

