/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute, GpxTrackPoint, PacelineRotationState, RiderState } from '../types.ts';
import { ALPINE_ROUTE } from '../track.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  calculateTacticalWattage,
  computeRealistic3DDraft,
  getPacelineRotationState,
  partitionPelotonGroups,
  ROTATE_OFF_TAIL_CLEAR_BUFFER_M,
  updateGroupPacelines,
  updateTacticalLanes,
} from '../drafting.ts';
import { CorneringPhysicsSolver } from '../corneringPhysics.ts';
import { stepPhysics } from '../physics.ts';
import {
  applySteerVelocityDeadband,
  getCornerCalmFactor,
} from '../pelotonPositioningConfig.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  AUTO_MOVING_UP_ACCEL_DELTA_MPS2,
  AUTO_MOVING_UP_HOLD_SEC,
  AUTO_MOVING_UP_SPEED_DELTA_MPS,
  DRAFT_SEEK_MIN_THRESHOLD,
  HARD_CORE_LAT_M,
  MAX_LANE_VEL_MPS,
  MAX_LANE_VEL_SPRINT_OR_EVADE_MPS,
  MIN_LAT_M,
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
  SOFT_BUFFER_LAT_M,
} from './packPositioning3d.ts';

function makeTestRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Test Rider',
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
    harmony: 100,
    gelsRemaining: 1,
    gelCooldown: 0,
    hasFinished: false,
    maxSprintPower: 1100,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

/**
 * Builds a synthetic flat route with straight start -> sharp right turn (lat down / lon east->south)
 * -> straight -> sharp left turn -> straight so spline curvature has crisp positive & negative lobes.
 */
function buildCornerTestCourse(): CourseRoute {
  const gpxPoints: GpxTrackPoint[] = [];
  const baseLat = 45.0;
  const baseLon = 6.0;
  const mPerDegLat = 111194.9;
  const mPerDegLon = mPerDegLat * Math.cos((baseLat * Math.PI) / 180);

  let x = 0; // east
  let z = 0; // north
  let dist = 0;

  const pushPt = (nx: number, nz: number) => {
    dist += Math.hypot(nx - x, nz - z);
    x = nx;
    z = nz;
    gpxPoints.push({
      lat: baseLat + z / mPerDegLat,
      lon: baseLon + x / mPerDegLon,
      ele: 1000,
      cumulativeDistanceMeters: dist,
    });
  };

  // Start point
  gpxPoints.push({ lat: baseLat, lon: baseLon, ele: 1000, cumulativeDistanceMeters: 0 });
  // Straight north 0 -> 450m
  for (let d = 25; d <= 450; d += 25) pushPt(0, d);
  // 90-degree right turn (eastward) radius 70m
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    pushPt(70 * (1 - Math.cos(a)), 450 + 70 * Math.sin(a));
  }
  // Straight east 450m
  const rx = x;
  const rz = z;
  for (let d = 25; d <= 450; d += 25) pushPt(rx + d, rz);
  // 90-degree left turn (back northward) radius 70m
  const lx = x;
  const lz = z;
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    pushPt(lx + 70 * Math.sin(a), lz + 70 * (1 - Math.cos(a)));
  }
  // Final straight north 450m
  const fx = x;
  const fz = z;
  for (let d = 25; d <= 450; d += 25) pushPt(fx, fz + d);

  return {
    id: 'corner-apex-test',
    name: 'Corner Apex Test',
    description: 'Synthetic GPX corner geometry test',
    theme: 'alpine',
    totalDistanceKm: dist / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Circuit',
        startKm: 0,
        endKm: dist / 1000,
        description: 'Flat circuit bends',
        avgGradient: 0,
        maxGradient: 0,
      },
    ],
    gpxTrackPoints: gpxPoints,
  };
}

test('Force A: Curvature apex line shifts strictly toward inside curb with outer-entry anticipation', () => {
  const course = buildCornerTestCourse();
  const spline = new CourseSpline3D(course);
  const frame = createRoadFrame3D();

  // Locate peak positive curvature (right turn) and peak negative curvature (left turn)
  let rightApexDist = 0;
  let rightPeakCurv = 0;
  let leftApexDist = 0;
  let leftPeakCurv = 0;
  for (let d = 50; d < spline.totalDistanceM - 50; d += 5) {
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.curvature > rightPeakCurv) {
      rightPeakCurv = frame.curvature;
      rightApexDist = d;
    }
    if (frame.curvature < leftPeakCurv) {
      leftPeakCurv = frame.curvature;
      leftApexDist = d;
    }
  }
  assert.ok(rightPeakCurv > 0.008, `found strong right turn (${rightPeakCurv.toFixed(4)})`);
  assert.ok(leftPeakCurv < -0.008, `found strong left turn (${leftPeakCurv.toFixed(4)})`);

  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // Test outer-entry anticipation just before sharp right corner (~22m before apex, while still fairly straight)
  const entryDist = Math.max(20, rightApexDist - 36);
  const solo = makeTestRider({
    id: 'leader-apex',
    distance: entryDist,
    speed: 15.0,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  solver.update([solo], spline, dt, spline.totalDistanceM);
  const stEntry = solver.getRiderSpatialState('leader-apex')!;
  spline.sampleRoadFrame(entryDist + 8, 0, frame);
  const nearCurvAtEntry = frame.curvature;
  spline.sampleRoadFrame(entryDist + 30, 0, frame);
  if (Math.abs(frame.curvature) > Math.abs(nearCurvAtEntry) * 2.3) {
    assert.ok(
      stEntry.apexLineM < 0,
      `outer-entry anticipation leans outside (-laneM) before right bend (apex=${stEntry.apexLineM.toFixed(3)})`
    );
  }

  // Advance rider smoothly through right apex
  solver.reset();
  const rightRider = makeTestRider({
    id: 'right-corner-rider',
    distance: rightApexDist - 8,
    speed: 14.0,
    pacelinePhase: 'pulling',
  });
  for (let f = 0; f < 45; f++) {
    rightRider.distance = rightApexDist - 8;
    solver.update([rightRider], spline, dt, spline.totalDistanceM);
  }
  const rightPlacement = solver.getPlacement('right-corner-rider')!;
  const rightState = solver.getRiderSpatialState('right-corner-rider')!;
  assert.ok(
    rightState.apexLineM > 0.5 && rightPlacement.laneM > 0.35,
    `right turn pulls toward inside right curb (+laneM): apex=${rightState.apexLineM.toFixed(2)}, lane=${rightPlacement.laneM.toFixed(2)}`
  );
  assert.ok(Math.abs(rightPlacement.laneM) <= ROAD_USABLE_HALF_WIDTH_M);

  // Test left apex
  solver.reset();
  const leftRider = makeTestRider({
    id: 'left-corner-rider',
    distance: leftApexDist - 8,
    speed: 14.0,
    pacelinePhase: 'pulling',
  });
  for (let f = 0; f < 45; f++) {
    leftRider.distance = leftApexDist - 8;
    solver.update([leftRider], spline, dt, spline.totalDistanceM);
  }
  const leftPlacement = solver.getPlacement('left-corner-rider')!;
  const leftState = solver.getRiderSpatialState('left-corner-rider')!;
  assert.ok(
    leftState.apexLineM < -0.5 && leftPlacement.laneM < -0.35,
    `left turn pulls toward inside left curb (-laneM): apex=${leftState.apexLineM.toFixed(2)}, lane=${leftPlacement.laneM.toFixed(2)}`
  );
  assert.ok(Math.abs(leftPlacement.laneM) <= ROAD_USABLE_HALF_WIDTH_M);
});

test('Force B: Wheel-seeking draft follower tracks displaced leader & neutralized bunch rides wider than fast pace line', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);

  // 1. Displaced pulling leader with a drafting follower 2.4m behind
  const solver = new PackPositioning3D();
  const leader = makeTestRider({
    id: 'pull-leader',
    distance: 5002.4,
    speed: 13.5,
    power: 360,
    pacelinePhase: 'pulling',
    lane3dM: (0.9) * 2.2,
  });
  const follower = makeTestRider({
    id: 'draft-follower',
    distance: 5000.0,
    speed: 13.5,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (-0.9) * 2.2,
  });
  const riders = [leader, follower];
  const dt = 1 / 30;
  for (let f = 0; f < 160; f++) {
    leader.distance += leader.speed * dt;
    follower.distance = leader.distance - 2.4;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
  const pLead = solver.getPlacement('pull-leader')!;
  const pFollow = solver.getPlacement('draft-follower')!;
  const stFollow = solver.getRiderSpatialState('draft-follower')!;
  assert.equal(stFollow.draftLeaderId, 'pull-leader');
  assert.ok(
    Math.abs(pFollow.laneM - pLead.laneM) < 0.35,
    `follower should sit closely behind leader wheel (|${pFollow.laneM.toFixed(2)} - ${pLead.laneM.toFixed(2)}| < 0.35)`
  );

  // 2. Pack width comparison: 24 riders neutralized vs fast (16 m/s) / steep climb (8% grade)
  const measureWidth = (speed: number, grade: number, isNeutralized: boolean): number => {
    const s = new PackPositioning3D();
    const pack: RiderState[] = [];
    for (let i = 0; i < 24; i++) {
      pack.push(
        makeTestRider({
          id: `pack-${i}`,
          distance: 1200 + i * 2.5,
          speed,
          power: speed > 14 ? 380 : 180,
          currentGradient: grade,
          lane3dM: (((i % 7) - 3) / 3) * 2.2,
          pacelinePhase: i === 23 ? 'pulling' : 'following',
        })
      );
    }
    for (let f = 0; f < 90; f++) {
      for (let i = 0; i < pack.length; i++) pack[i].distance += speed * (1 / 30);
      s.update(pack, spline, 1 / 30, spline.totalDistanceM, isNeutralized);
    }
    let minL = Infinity;
    let maxL = -Infinity;
    for (let i = 0; i < pack.length; i++) {
      const l = s.getPlacementByIndex(i)!.laneM;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    return maxL - minL;
  };

  const neutralizedSpread = measureWidth(9.0, 0, true);
  const fastPaceLineSpread = measureWidth(16.0, 0, false);
  const steepClimbSpread = measureWidth(7.0, 0.085, false);

  assert.ok(
    neutralizedSpread > fastPaceLineSpread + 0.5,
    `neutralized bunch (${neutralizedSpread.toFixed(2)}m) spreads wider than fast line (${fastPaceLineSpread.toFixed(2)}m)`
  );
  assert.ok(
    neutralizedSpread > steepClimbSpread + 0.5,
    `neutralized bunch (${neutralizedSpread.toFixed(2)}m) spreads wider than 8.5% climb (${steepClimbSpread.toFixed(2)}m)`
  );
});

test('Force C: Clean overtaking locks one passSide until +1.8m past slow rider and holds lateral room', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const slow = makeTestRider({
    id: 'slow-rider',
    distance: 1503.2,
    speed: 9.0,
    power: 180,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const fast = makeTestRider({
    id: 'fast-attacker',
    distance: 1500.0,
    speed: 14.0,
    power: 460,
    targetRole: 'attack',
    attackCommitTimer: 5,
    lane3dM: 0,
  });
  const riders = [slow, fast];
  const dt = 1 / 30;

  let lockedSide: -1 | 0 | 1 = 0;
  let minAlongsideGap = Infinity;

  for (let f = 0; f < 100; f++) {
    slow.distance += slow.speed * dt;
    fast.distance += fast.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM);

    const stFast = solver.getRiderSpatialState('fast-attacker')!;
    const stSlow = solver.getRiderSpatialState('slow-rider')!;
    const relDist = stFast.visualDistM - stSlow.visualDistM;

    if (stFast.passTargetId === 'slow-rider') {
      assert.ok(stFast.passSide === -1 || stFast.passSide === 1);
      if (lockedSide === 0) lockedSide = stFast.passSide;
      assert.equal(stFast.passSide, lockedSide, 'passSide must remain locked without oscillating');
    }
    if (Math.abs(relDist) < 1.2) {
      const gap = Math.abs(stFast.laneM - stSlow.laneM);
      if (gap < minAlongsideGap) minAlongsideGap = gap;
    }
    if (relDist > 2.2) {
      assert.equal(stFast.passTargetId, null, 'passTargetId clears cleanly after +1.8m ahead');
    }
  }

  assert.notEqual(lockedSide, 0, 'fast attacker acquired a locked overtaking side');
  assert.ok(
    minAlongsideGap >= MIN_LAT_M - 0.05,
    `clean lateral room alongside passed rider (${minAlongsideGap.toFixed(2)}m)`
  );
});

test('Force D: 60-rider dense peloton maintains road bounds & solid bike clearance and fades offset to 0 at finish', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const totalDistM = spline.totalDistanceM;

  // Build 60 crowded riders distributed over ~21m depth (high pack density across road width)
  const pack: RiderState[] = [];
  for (let i = 0; i < 60; i++) {
    pack.push(
      makeTestRider({
        id: `crowd-${i}`,
        distance: 2000 + Math.floor(i / 6) * 2.2 + (i % 3) * 0.1,
        speed: 12.5,
        power: i >= 54 ? 360 : 250,
        pacelinePhase: i >= 54 ? 'pulling' : 'following',
        lane3dM: 0, // intentionally force initial pile-up at road center!
      })
    );
  }

  const dt = 1 / 30;
  for (let f = 0; f < 45; f++) {
    for (let i = 0; i < pack.length; i++) pack[i].distance += 12.5 * dt;
    solver.update(pack, spline, dt, totalDistM);
  }

  // Verify road clamping and non-overlapping bike footprints in pack core
  for (let i = 0; i < pack.length; i++) {
    const pA = solver.getPlacementByIndex(i)!;
    assert.ok(
      Math.abs(pA.laneM) <= ROAD_USABLE_HALF_WIDTH_M + 1e-6,
      `rider ${i} stays on road (${pA.laneM.toFixed(3)})`
    );
    for (let j = i + 1; j < pack.length; j++) {
      const pB = solver.getPlacementByIndex(j)!;
      const dLong = Math.abs(pB.visualDistM - pA.visualDistM);
      const dLat = Math.abs(pB.laneM - pA.laneM);
      if (dLong < 1.3) {
        assert.ok(
          dLat >= HARD_CORE_LAT_M + 0.15 || dLong >= 0.4,
          `pair (${i},${j}) cleared or offset (dLong=${dLong.toFixed(2)}, dLat=${dLat.toFixed(2)})`
        );
      }
    }
  }

  // Now move dense cluster right up to the finish line (< 1m remaining) and verify cushion fades strictly to 0
  const finishSolver = new PackPositioning3D();
  const sprintWall: RiderState[] = [];
  for (let i = 0; i < 20; i++) {
    sprintWall.push(
      makeTestRider({
        id: `fin-${i}`,
        distance: totalDistM - 0.5,
        speed: 17.5,
        power: 900,
        sprintElapsedSeconds: 2.0,
        lane3dM: 0,
      })
    );
  }
  for (let f = 0; f < 25; f++) {
    for (let i = 0; i < sprintWall.length; i++) {
      sprintWall[i].distance = totalDistM - 0.1;
    }
    finishSolver.update(sprintWall, spline, dt, totalDistM);
  }
  for (let i = 0; i < sprintWall.length; i++) {
    const st = finishSolver.getRiderSpatialState(`fin-${i}`)!;
    assert.ok(
      Math.abs(st.visualDistOffsetM) < 0.01,
      `visualDistOffsetM fades to 0 near finish (${st.visualDistOffsetM.toFixed(4)})`
    );
  }
});

test('150-rider ALPINE_ROUTE simulation stays finite, bounded, and fast', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const riders: RiderState[] = [];
  for (let i = 0; i < 150; i++) {
    const dist = 3000 + Math.floor(i / 5) * 2.4 + (i % 5) * 0.2;
    riders.push(
      makeTestRider({
        id: `peloton-${i}`,
        distance: dist,
        speed: 11.0 + (i % 7) * 0.5,
        power: i > 140 ? 400 : 250,
        pacelinePhase: i > 144 ? 'pulling' : 'following',
        lane3dM: ((((i * 37) % 200) - 100) / 100) * 2.2,
      })
    );
  }

  const t0 = performance.now();
  const dt = 1 / 60;
  for (let f = 0; f < 120; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM);
  }
  const elapsedMs = performance.now() - t0;

  for (let i = 0; i < riders.length; i++) {
    const p = solver.getPlacementByIndex(i)!;
    assert.ok(Number.isFinite(p.laneM));
    assert.ok(Number.isFinite(p.visualDistM));
    assert.ok(Number.isFinite(p.laneVelMps));
    assert.ok(Number.isFinite(p.steerYawRad));
    assert.ok(Math.abs(p.laneM) <= ROAD_USABLE_HALF_WIDTH_M + 1e-6);
    assert.ok(Math.abs(p.laneVelMps) <= MAX_LANE_VEL_SPRINT_OR_EVADE_MPS + 1e-6);
    assert.ok(Math.abs(p.steerYawRad) <= 0.15 + 1e-6);
  }
  assert.ok(MAX_LANE_VEL_MPS < MAX_LANE_VEL_SPRINT_OR_EVADE_MPS);
  // Expect 120 frames of 150 riders well under 500ms even in un-warmed tsx JIT
  assert.ok(elapsedMs < 1000, `120 frames of 150 riders took ${elapsedMs.toFixed(1)}ms`);
});

test('Syncs physical lane3dM onto RiderState, tight-locks wheel for followers, and steps >=1.05m clear on attack/pull', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const leader = makeTestRider({
    id: 'front-wheel',
    distance: 4002.4,
    speed: 13.0,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: (0.25) * 2.2,
  });
  const conserver = makeTestRider({
    id: 'tight-follower',
    distance: 4000.0,
    speed: 13.0,
    power: 210,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (-0.5) * 2.2,
  });

  const riders = [leader, conserver];
  for (let f = 0; f < 160; f++) {
    leader.distance += leader.speed * dt;
    conserver.distance = leader.distance - 2.4;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  assert.equal(typeof leader.lane3dM, 'number');
  assert.equal(typeof conserver.lane3dM, 'number');
  assert.ok(
    Math.abs(conserver.lane3dM! - leader.lane3dM!) <= 0.14,
    `conserving follower tightly aligns on centerline (${conserver.lane3dM!.toFixed(3)} vs ${leader.lane3dM!.toFixed(3)})`
  );

  // Transition conserver into attacking behind the upstream leader -> steers cleanly outside wake cone
  conserver.targetRole = 'attack';
  conserver.pacelinePhase = 'pulling';
  conserver.attackCommitTimer = 6;
  conserver.power = 540;
  for (let f = 0; f < 65; f++) {
    leader.distance += 12.5 * dt;
    conserver.distance = leader.distance - 2.2;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  assert.ok(
    Math.abs(conserver.lane3dM! - leader.lane3dM!) >= 1.02,
    `attacker steps cleanly outside wake cone (|diff|=${Math.abs(conserver.lane3dM! - leader.lane3dM!).toFixed(3)}m)`
  );
});

test('9-rider Training Paceline (group-ride) organizes into tight 1-2 col train with >32% draft per follower', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // 9 group-ride teammates tightly bunched at 1.75m spacing and initially scattered laterally;
  // note followers mirror ai.ts by having targetRole: 'pull' alongside pacelinePhase: 'following'.
  const riders: RiderState[] = [];
  for (let i = 0; i < 9; i++) {
    riders.push(
      makeTestRider({
        id: `gr-${i}`,
        distance: 2000 + (8 - i) * 1.75,
        speed: 11.5,
        power: i === 0 ? 310 : 210,
        raceMode: 'group-ride',
        groupPosition: i + 1,
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        targetRole: 'pull',
        lane3dM: ((((i * 2) % 5) - 2) * 0.45) * 2.2,
      })
    );
  }

  for (let f = 0; f < 150; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  let minLane = Infinity;
  let maxLane = -Infinity;
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    const st = solver.getRiderSpatialState(r.id)!;
    assert.equal(st.archetype, 'paceline');
    assert.equal(typeof r.lane3dM, 'number');
    assert.equal(typeof r.dist3dM, 'number');
    if (r.lane3dM! < minLane) minLane = r.lane3dM!;
    if (r.lane3dM! > maxLane) maxLane = r.lane3dM!;
  }

  const lateralSpread = maxLane - minLane;
  assert.ok(
    lateralSpread < 1.35,
    `9-rider paceline should stay in tight 1-2 column line (< 1.35m), got ${lateralSpread.toFixed(3)}m`
  );

  // #2 wheel locks cleanly behind #1 puller
  assert.ok(
    Math.abs(riders[1].lane3dM! - riders[0].lane3dM!) <= 0.16,
    `#2 locks tightly behind puller (${riders[1].lane3dM!.toFixed(3)} vs ${riders[0].lane3dM!.toFixed(3)})`
  );

  computeRealistic3DDraft(riders, { instant: true });
  for (let i = 1; i < riders.length; i++) {
    assert.ok(
      riders[i].draftBenefit > 0.32,
      `follower #${i + 1} expected >32% draft in 3D paceline, got ${(riders[i].draftBenefit * 100).toFixed(1)}%`
    );
  }
});

test('Rotating-off rider uses single consistent drop-back lane and tucks cleanly behind paceline tail', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const riders: RiderState[] = [];
  for (let i = 0; i < 6; i++) {
    riders.push(
      makeTestRider({
        id: `rot-${i}`,
        distance: 2000 + (5 - i) * 2.15,
        speed: 11.8,
        raceMode: 'group-ride',
        groupPosition: i + 1,
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        targetRole: 'pull',
        lane3dM: 0,
      })
    );
  }

  // Stabilize working column first
  for (let f = 0; f < 60; f++) {
    for (let i = 0; i < riders.length; i++) riders[i].distance += 11.8 * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  // Rider 0 pulls off and rotates continuously backward down the paceline past tail (#6)
  const rotating = riders[0];
  rotating.pacelinePhase = 'rotating-off';
  rotating.playerRotateOffTimer = 8.0;
  rotating.speed = 9.5;
  riders[1].pacelinePhase = 'pulling';

  let maxAlongsideOffset = 0;
  for (let f = 0; f < 180; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    const rotDist = rotating.dist3dM!;
    const workFrontDist = riders[1].dist3dM!;
    const workBackDist = riders[5].dist3dM!;
    if (rotDist <= workFrontDist && rotDist >= workBackDist - 0.5 && f > 25) {
      const latClearance = Math.abs(rotating.lane3dM! - riders[1].lane3dM!);
      if (latClearance > maxAlongsideOffset) maxAlongsideOffset = latClearance;
    }
  }

  assert.ok(
    maxAlongsideOffset >= 0.85,
    `rotating rider steps cleanly sideways into drop-back lane (max=${maxAlongsideOffset.toFixed(2)}m)`
  );

  // Now rotating rider is naturally > 2m behind tail; match speed and finish tucking onto tail wheel
  rotating.speed = 11.8;
  for (let f = 0; f < 60; f++) {
    for (let i = 0; i < riders.length; i++) riders[i].distance += 11.8 * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }
  assert.ok(
    Math.abs(rotating.lane3dM! - riders[5].lane3dM!) < 0.35,
    `rotating rider tucks behind tail once clear (${rotating.lane3dM!.toFixed(2)} vs ${riders[5].lane3dM!.toFixed(2)})`
  );
});

test('Peloton archetype forms narrow nose, wide sheltered belly, and tapering tail', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // 40-rider peloton cruising flat at 11.5 m/s across 10 dense rows
  const riders: RiderState[] = [];
  for (let i = 0; i < 40; i++) {
    const row = Math.floor(i / 4);
    const col = i % 4;
    riders.push(
      makeTestRider({
        id: `pel-${i}`,
        distance: 2500 + (9 - row) * 2.25 + col * 0.08,
        speed: 11.5,
        power: i < 2 ? 330 : 220,
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: (((col - 1.5) / 1.5) * 0.85) * 2.2,
      })
    );
  }

  for (let f = 0; f < 90; f++) {
    for (let i = 0; i < riders.length; i++) riders[i].distance += 11.5 * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const measureBand = (minRank: number, maxRank: number) => {
    let minL = Infinity;
    let maxL = -Infinity;
    let avgEnv = 0;
    let count = 0;
    for (let i = 0; i < riders.length; i++) {
      const st = solver.getRiderSpatialState(riders[i].id)!;
      assert.equal(st.archetype, 'peloton');
      if (st.rankFromFront >= minRank && st.rankFromFront <= maxRank) {
        if (st.laneM < minL) minL = st.laneM;
        if (st.laneM > maxL) maxL = st.laneM;
        avgEnv += st.envelopeHalfWidthM;
        count++;
      }
    }
    return { spread: maxL - minL, avgEnv: avgEnv / Math.max(1, count) };
  };

  const nose = measureBand(0, 1);
  const belly = measureBand(10, 24);
  const tail = measureBand(35, 39);

  assert.ok(nose.avgEnv < belly.avgEnv, `nose env (${nose.avgEnv}) < belly env (${belly.avgEnv})`);
  assert.ok(tail.avgEnv < belly.avgEnv, `tail env (${tail.avgEnv}) < belly env (${belly.avgEnv})`);
  assert.ok(
    belly.spread > nose.spread + 0.7,
    `belly spread (${belly.spread.toFixed(2)}m) > nose spread (${nose.spread.toFixed(2)}m)`
  );
});

test('Longitudinal slot breathing breathes in open road and tapers strictly to 0 at Sprint/KOM banners and finish', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const totalDistM = spline.totalDistanceM;
  const dt = 1 / 30;

  const makeTight9 = (baseDist: number): RiderState[] => {
    const arr: RiderState[] = [];
    for (let i = 0; i < 9; i++) {
      arr.push(
        makeTestRider({
          id: `t-${i}`,
          distance: baseDist + (8 - i) * 1.65,
          speed: 11.5,
          raceMode: 'group-ride',
          pacelinePhase: i === 0 ? 'pulling' : 'following',
          targetRole: 'pull',
        })
      );
    }
    return arr;
  };

  // 1. Open road -> slot breathing actively stretches clustered riders
  const openPack = makeTight9(1500);
  for (let f = 0; f < 60; f++) {
    solver.update(openPack, spline, dt, totalDistM, false, [8000]);
  }
  let maxOpenOffset = 0;
  for (let i = 0; i < openPack.length; i++) {
    const off = Math.abs(solver.getRiderSpatialState(openPack[i].id)!.visualDistOffsetM);
    if (off > maxOpenOffset) maxOpenOffset = off;
  }
  assert.ok(
    maxOpenOffset > 0.30,
    `tight paceline should actively breathe longitudinally in open road (max=${maxOpenOffset.toFixed(3)}m)`
  );

  // 2. Right across a Sprint/KOM banner via bannerDistsM -> offset tapers strictly to 0
  solver.reset();
  const bannerPack = makeTight9(2994);
  for (let f = 0; f < 30; f++) {
    solver.update(bannerPack, spline, dt, totalDistM, false, [3000]);
  }
  for (let i = 0; i < bannerPack.length; i++) {
    const st = solver.getRiderSpatialState(bannerPack[i].id)!;
    assert.ok(
      Math.abs(st.visualDistOffsetM) < 0.005,
      `banner zone tapers visualDistOffsetM to 0 (${st.visualDistOffsetM.toFixed(4)})`
    );
  }

  // 3. Per-rider contestingBannerDistanceMeters also enforces strict banner taper
  solver.reset();
  const contestPack = makeTight9(4494);
  for (let i = 0; i < contestPack.length; i++) {
    contestPack[i].contestingBannerDistanceMeters = 4500;
  }
  for (let f = 0; f < 30; f++) {
    solver.update(contestPack, spline, dt, totalDistM, false);
  }
  for (let i = 0; i < contestPack.length; i++) {
    const st = solver.getRiderSpatialState(contestPack[i].id)!;
    assert.ok(
      Math.abs(st.visualDistOffsetM) < 0.005,
      `contestingBannerDistanceMeters tapers offset to 0 (${st.visualDistOffsetM.toFixed(4)})`
    );
  }

  // 4. Inside finish fade (< 15m from totalDistM) -> offset strictly 0
  solver.reset();
  const finPack = makeTight9(totalDistM - 12);
  for (let i = 0; i < finPack.length; i++) finPack[i].distance = totalDistM - 4;
  for (let f = 0; f < 30; f++) {
    solver.update(finPack, spline, dt, totalDistM, false);
  }
  for (let i = 0; i < finPack.length; i++) {
    const st = solver.getRiderSpatialState(finPack[i].id)!;
    assert.ok(
      Math.abs(st.visualDistOffsetM) < 0.005,
      `finish zone tapers offset to 0 (${st.visualDistOffsetM.toFixed(4)})`
    );
  }
});

test('Soft wheel lock keeps follower tucked on mild speed ripples and swings outside only after breakout surge', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const leader = makeTestRider({
    id: 'lock-lead',
    distance: 4002.15,
    speed: 13.0,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: 0,
    lastAccelMps2: 0.0,
  });
  const follower = makeTestRider({
    id: 'lock-follow',
    distance: 4000.0,
    speed: 13.45, // mild +0.45 m/s ripple (previously triggered Force C at +0.35!)
    power: 280,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
    lastAccelMps2: 0.05,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'lock-lead',
    wheelLockGapM: 0.4,
  });

  const riders = [leader, follower];
  for (let f = 0; f < 45; f++) {
    leader.distance += 13.0 * dt;
    follower.distance = leader.distance - 2.15;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const stFollowLocked = solver.getRiderSpatialState('lock-follow')!;
  assert.equal(stFollowLocked.passTargetId, null, 'wheel-locked rider does not pop into wind on mild ripple');
  assert.ok(
    Math.abs(follower.lane3dM! - leader.lane3dM!) <= 0.25,
    `wheel-locked rider stays tucked behind leader (|diff|=${Math.abs(follower.lane3dM! - leader.lane3dM!).toFixed(2)}m)`
  );

  // Now simulate breakout surge above threshold -> swings cleanly outside to pass
  follower.isWheelLocked3D = false;
  follower.wheelLockLeaderId = null;
  follower.wheelLockBreakoutTimer = 1.4;
  follower.lastAccelMps2 = 0.26;
  follower.speed = 13.9;
  for (let f = 0; f < 55; f++) {
    leader.distance += 13.0 * dt;
    follower.distance = leader.distance - 1.9;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  assert.ok(
    Math.abs(follower.lane3dM! - leader.lane3dM!) >= 0.95,
    `broken-out rider swings cleanly outside to overtake (|diff|=${Math.abs(follower.lane3dM! - leader.lane3dM!).toFixed(2)}m)`
  );
});

test('Rider moving up from behind passes on the outside without pushing a tight wheel-holder off their wheel', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const lead = makeTestRider({
    id: 'line-lead',
    distance: 4504.2,
    speed: 12.5,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const holder = makeTestRider({
    id: 'wheel-holder',
    isPlayer: true,
    distance: 4502.05, // 0.40m tight wheel gap (< 0.90m!)
    speed: 12.5,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'line-lead',
    wheelLockGapM: 0.4,
  });
  const passer = makeTestRider({
    id: 'behind-passer',
    distance: 4497.5,
    speed: 14.3, // moving up decisively from behind (+1.8 m/s)
    power: 460,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0, // starts directly behind the wheel-holder
    lastAccelMps2: 0.25,
    wheelLockBreakoutTimer: 1.4,
  });

  const riders = [lead, holder, passer];
  // Stabilize leader + tight wheel-holder first, then let passer overtake from behind
  for (let f = 0; f < 25; f++) {
    lead.distance += 12.5 * dt;
    holder.distance = lead.distance - 2.15;
    passer.distance = holder.distance - 4.5;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  let maxHolderOffsetFromLead = 0;
  let maxPasserOffsetFromLead = 0;
  for (let f = 0; f < 130; f++) {
    lead.distance += 12.5 * dt;
    holder.distance = lead.distance - 2.15; // maintains tight 0.40m wheel gap
    passer.distance += 14.3 * dt;
    passer.wheelLockBreakoutTimer = 1.0;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    const holderOff = Math.abs(holder.lane3dM! - lead.lane3dM!);
    if (holderOff > maxHolderOffsetFromLead) maxHolderOffsetFromLead = holderOff;
    if (Math.abs(passer.dist3dM! - holder.dist3dM!) < 1.5) {
      const passerOff = Math.abs(passer.lane3dM! - lead.lane3dM!);
      if (passerOff > maxPasserOffsetFromLead) maxPasserOffsetFromLead = passerOff;
    }
  }

  assert.ok(
    maxHolderOffsetFromLead < 0.32,
    `tight wheel-holder must stay on leader wheel while passed (max off=${maxHolderOffsetFromLead.toFixed(2)}m)`
  );
  assert.ok(
    maxPasserOffsetFromLead >= 0.85,
    `approaching rider routes cleanly around the outside (max off=${maxPasserOffsetFromLead.toFixed(2)}m)`
  );
});

test('Overlapping rider with front wheel ahead can steal wheel when follower leaves >=0.9m open gap, but not when tight', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const dt = 1 / 30;

  // Scenario A: Follower leaves 1.15m open gap (> 0.90m) & overlapping stealer gets front wheel ahead
  const solverSteal = new PackPositioning3D();
  const leadA = makeTestRider({
    id: 'steal-lead',
    distance: 4603.0,
    speed: 12.5,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const gappedFollower = makeTestRider({
    id: 'gapped-follower',
    isPlayer: true,
    distance: 4600.1, // center gap 2.90m => wheel-to-wheel open gap = 1.15m (>= 0.90m)
    speed: 12.5,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'steal-lead',
    wheelLockGapM: 1.15,
  });
  const stealer = makeTestRider({
    id: 'wheel-stealer',
    distance: 4600.85, // front wheel +0.75m AHEAD of gappedFollower, 0.40m behind leadA rear tire!
    speed: 12.5,
    power: 260,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.42) * 2.2, // initially alongside on the right
  });

  const ridersA = [leadA, gappedFollower, stealer];
  for (let f = 0; f < 110; f++) {
    leadA.distance += 12.5 * dt;
    gappedFollower.distance = leadA.distance - 2.90; // keeps leaving 1.15m open gap
    stealer.distance = leadA.distance - 2.15; // front wheel +0.75m ahead of gappedFollower
    solverSteal.update(ridersA, spline, dt, spline.totalDistanceM, false);
  }

  const stStealer = solverSteal.getRiderSpatialState('wheel-stealer')!;
  const stGapped = solverSteal.getRiderSpatialState('gapped-follower')!;
  const stealerDistFromLead = Math.abs(stealer.lane3dM! - leadA.lane3dM!);
  const gappedDistFromLead = Math.abs(gappedFollower.lane3dM! - leadA.lane3dM!);
  assert.ok(
    stealerDistFromLead < 0.25 &&
      stStealer.draftLeaderId === 'steal-lead' &&
      (stGapped.draftLeaderId !== 'steal-lead' || gappedDistFromLead > 0.45),
    `overlapping front-wheel-ahead rider claims open >=0.9m wheel (stealer=${stealerDistFromLead.toFixed(2)}m leader=${stStealer.draftLeaderId}, gapped=${gappedDistFromLead.toFixed(2)}m leader=${stGapped.draftLeaderId})`
  );

  // Scenario B: Same setup, except follower holds tight 0.40m gap (< 0.90m) -> rival CANNOT push them off
  const solverTight = new PackPositioning3D();
  const leadB = makeTestRider({
    id: 'tight-lead',
    distance: 4602.15,
    speed: 12.5,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const tightFollower = makeTestRider({
    id: 'tight-follower-b',
    isPlayer: true,
    distance: 4600.0, // 0.40m tight gap (< 0.90m!)
    speed: 12.5,
    power: 240,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'tight-lead',
    wheelLockGapM: 0.40,
  });
  const outsideRival = makeTestRider({
    id: 'outside-rival',
    distance: 4600.25, // slightly ahead on the outside, but NO 0.9m gap available
    speed: 12.5,
    power: 260,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.48) * 2.2,
  });

  const ridersB = [leadB, tightFollower, outsideRival];
  for (let f = 0; f < 110; f++) {
    leadB.distance += 12.5 * dt;
    tightFollower.distance = leadB.distance - 2.15;
    outsideRival.distance = leadB.distance - 1.90;
    solverTight.update(ridersB, spline, dt, spline.totalDistanceM, false);
  }

  const stTight = solverTight.getRiderSpatialState('tight-follower-b')!;
  const tightOff = Math.abs(tightFollower.lane3dM! - leadB.lane3dM!);
  const rivalOff = Math.abs(outsideRival.lane3dM! - leadB.lane3dM!);
  assert.ok(
    tightOff < 0.30 &&
      rivalOff > HARD_CORE_LAT_M &&
      Math.abs(outsideRival.lane3dM! - tightFollower.lane3dM!) >= SOFT_BUFFER_LAT_M - 0.08 &&
      stTight.draftLeaderId === 'tight-lead',
    `tight <0.9m wheel-holder resists being pushed off (holder=${tightOff.toFixed(2)}m leader=${stTight.draftLeaderId}, rival=${rivalOff.toFixed(2)}m)`
  );
});

test('Followers immediately release wheel lock and do not steer into the drop-back lane when the rider directly ahead rotates off', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // Build a 16-rider peloton at 11.5 m/s so we exercise the full 9-candidate wake-seeking solver
  // (where r === rank + 1 is directly behind the rotating-off rider)
  const riders: RiderState[] = [];
  for (let i = 0; i < 16; i++) {
    riders.push(
      makeTestRider({
        id: `pel-rot-${i}`,
        distance: 2500 + (15 - i) * 2.1,
        speed: 11.5,
        power: i === 0 ? 340 : 230,
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        targetRole: i === 0 ? 'pull' : 'draft',
        lane3dM: 0,
      })
    );
  }

  // Stabilize pack so rider 2 locks onto rider 1's wheel
  const leadWork = riders[0];
  const rotatingRider = riders[1];
  const followerBehind = riders[2];
  for (let f = 0; f < 40; f++) {
    for (let i = 0; i < riders.length; i++) riders[i].distance += 11.5 * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const startWorkLane = leadWork.lane3dM!;

  // Rider 1 (immediately ahead of followerBehind) starts rotating off and peeling sideways while slowing down
  rotatingRider.pacelinePhase = 'rotating-off';
  rotatingRider.rotatingTimer = 0.5;
  rotatingRider.speed = 10.6;

  // Run across all 4 stagger phases and while rotatingRider peels out laterally
  for (let f = 0; f < 55; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    const stFollower = solver.getRiderSpatialState(followerBehind.id)!;
    assert.notEqual(
      stFollower.draftLeaderId,
      rotatingRider.id,
      `frame ${f}: follower must NEVER hold draftLeaderId on rotating-off rider`
    );
    assert.notEqual(
      stFollower.heldLeaderKey,
      rotatingRider.id,
      `frame ${f}: follower must NEVER claim heldLeaderKey on rotating-off rider`
    );
  }

  // Rotating rider peeled sideways into the drop-back lane while follower stayed near the working line
  const rotDelta = Math.abs(rotatingRider.lane3dM! - startWorkLane);
  const followerDeltaFromWork = Math.abs(followerBehind.lane3dM! - leadWork.lane3dM!);
  const followerDistFromRot = Math.abs(followerBehind.lane3dM! - rotatingRider.lane3dM!);
  assert.ok(
    rotDelta >= 0.75,
    `rotating-off rider should move into drop-back channel (delta=${rotDelta.toFixed(2)}m)`
  );
  assert.ok(
    followerDeltaFromWork < 0.55,
    `follower should stay on working column rather than chasing drop-back lane (offWork=${followerDeltaFromWork.toFixed(2)}m)`
  );
  assert.ok(
    followerDistFromRot >= 0.70,
    `follower should separate cleanly from rotating-off rider (sep=${followerDistFromRot.toFixed(2)}m)`
  );
});

test('Soft teammate wheel preference selects an equal-draft teammate wheel while real draft always wins over distant teammates', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-teammate-test',
    name: 'Straight Teammate Test',
    description: 'Flat straight course for symmetric wheel preference test',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Straight',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const dt = 1 / 30;

  // Scenario A: Real 16-rider peloton on straight road — rival on left (-0.9m) and teammate on right (+0.9m)
  // are symmetrically placed directly ahead of our team leader in the peloton belly.
  const solverEqual = new PackPositioning3D();
  const ridersEqual: RiderState[] = [];
  // Front 4 riders ahead of our target row so the pack is a full peloton
  for (let i = 0; i < 4; i++) {
    ridersEqual.push(
      makeTestRider({
        id: `front-pel-${i}`,
        team: `Team Front ${i}`,
        distance: 3206.8 - Math.floor(i / 2) * 2.2,
        speed: 13.0,
        power: 350,
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        targetRole: i < 2 ? 'pull' : 'draft',
        lane3dM: (i % 2 === 0 ? -0.35 : 0.35) * 2.2,
      })
    );
  }
  const rivalLeft = makeTestRider({
    id: 'rival-left',
    team: 'Team Rival',
    distance: 3202.3,
    speed: 13.0,
    power: 330,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: (-0.35) * 2.2,
  });
  const teammateRight = makeTestRider({
    id: 'teammate-right',
    team: 'Team Blue',
    distance: 3202.3,
    speed: 13.0,
    power: 330,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: (0.35) * 2.2,
  });
  const follower = makeTestRider({
    id: 'team-follower',
    team: 'Team Blue',
    teamRole: 'leader',
    distance: 3200.0,
    speed: 13.0,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
  });
  ridersEqual.push(rivalLeft, teammateRight, follower);
  // Trailing 9 riders behind so packSize === 16 (peloton archetype)
  for (let i = 0; i < 9; i++) {
    ridersEqual.push(
      makeTestRider({
        id: `tail-pel-${i}`,
        team: `Team Tail ${i}`,
        distance: 3197.4 - Math.floor(i / 3) * 2.2,
        speed: 13.0,
        power: 220,
        pacelinePhase: 'following',
        targetRole: 'draft',
        lane3dM: (((i % 3) - 1) * 0.45) * 2.2,
      })
    );
  }

  for (let f = 0; f < 110; f++) {
    for (let i = 0; i < ridersEqual.length; i++) {
      ridersEqual[i].distance += 13.0 * dt;
    }
    solverEqual.update(ridersEqual, spline, dt, spline.totalDistanceM, false);
  }

  const stEqual = solverEqual.getRiderSpatialState('team-follower')!;
  assert.equal(
    stEqual.draftLeaderId,
    'teammate-right',
    `Follower should softly prefer equal-draft teammate wheel (got ${stEqual.draftLeaderId})`
  );

  // Scenario B: Draft is draft — rival directly ahead (+2.2m) in strong wake, teammate far ahead (+10m) out of wake
  const solverDraftWins = new PackPositioning3D();
  const farTeammate = makeTestRider({
    id: 'far-teammate',
    team: 'Team Blue',
    distance: 3210.0,
    speed: 13.0,
    power: 360,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: (0.75) * 2.2,
  });
  const closeRival = makeTestRider({
    id: 'close-rival',
    team: 'Team Rival',
    distance: 3202.2,
    speed: 13.0,
    power: 350,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    lane3dM: (-0.45) * 2.2,
  });
  const pragmaticFollower = makeTestRider({
    id: 'pragmatic-follower',
    team: 'Team Blue',
    distance: 3200.0,
    speed: 13.0,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
  });

  const ridersDraft = [farTeammate, closeRival, pragmaticFollower];
  for (let f = 0; f < 100; f++) {
    farTeammate.distance += 13.0 * dt;
    closeRival.distance = farTeammate.distance - 7.8;
    pragmaticFollower.distance = closeRival.distance - 2.2;
    solverDraftWins.update(ridersDraft, spline, dt, spline.totalDistanceM, false);
  }

  const stPragmatic = solverDraftWins.getRiderSpatialState('pragmatic-follower')!;
  assert.equal(
    stPragmatic.draftLeaderId,
    'close-rival',
    `Real draft must always beat a distant teammate (got ${stPragmatic.draftLeaderId})`
  );
});

test('Non-pulling teammate starting nearly abreast in open wind drops behind puller into 3D slipstream', () => {
  const spline = new CourseSpline3D({
    id: 'straight-draft-test',
    name: 'Straight Draft Test',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  });
  const solver = new PackPositioning3D();
  const puller = makeTestRider({
    id: 'nose-puller',
    team: 'Team Blue',
    distance: 4000.0,
    speed: 12.2,
    power: 370,
    groupPosition: 1,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: (-0.2) * 2.2,
  });
  const freeloader = makeTestRider({
    id: 'abreast-drafter',
    team: 'Team Blue',
    distance: 3999.7,
    speed: 12.2,
    power: 210,
    groupPosition: 2,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (1.0) * 2.2,
  });
  const thirdRider = makeTestRider({
    id: 'tail-drafter',
    team: 'Team Blue',
    distance: 3997.4,
    speed: 12.2,
    power: 205,
    groupPosition: 3,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.4) * 2.2,
  });

  const riders = [puller, freeloader, thirdRider];
  const dt = 1 / 30;
  for (let f = 0; f < 240; f++) {
    puller.distance += 12.2 * dt;
    freeloader.distance = puller.distance - 0.3;
    thirdRider.distance = puller.distance - 4.3;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const pDist = puller.dist3dM ?? puller.distance;
  const fDist = freeloader.dist3dM ?? freeloader.distance;
  const pLane = puller.lane3dM ?? 0;
  const fLane = freeloader.lane3dM ?? 0;

  assert.ok(
    pDist - fDist >= 1.5,
    `Expected drafting teammate to drop >= 1.5m behind puller, got gap ${(pDist - fDist).toFixed(2)}m`
  );
  assert.ok(
    Math.abs(fLane - pLane) < 0.5,
    `Expected drafting teammate to tuck laterally into puller wake (< 0.5m), got |dLane|=${Math.abs(fLane - pLane).toFixed(2)}m`
  );
});

test('2-rider breakaway screenshot scenario: queued follower in pull role locks single-file onto active puller wheel with high 3D draft', () => {
  const spline = new CourseSpline3D({
    id: 'flat-two-up',
    name: 'Flat Two-Up',
    theme: 'alpine',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-0',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  });
  const solver = new PackPositioning3D();
  const blue21 = makeTestRider({
    id: 'blue-21',
    bib: 21,
    team: 'Team Blue',
    distance: 4000.0,
    speed: 12.2,
    power: 365,
    groupPosition: 1,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: (-0.35) * 2.2,
  });
  const red61 = makeTestRider({
    id: 'red-61',
    bib: 61,
    team: 'Team Red',
    distance: 3999.2,
    speed: 12.2,
    power: 240,
    groupPosition: 2,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lane3dM: (0.45) * 2.2,
  });

  const riders = [blue21, red61];
  const dt = 1 / 30;
  for (let f = 0; f < 180; f++) {
    blue21.distance += 12.2 * dt;
    const targetDist = blue21.distance - Math.min(1.85, 0.8 + f * 0.025);
    red61.distance = targetDist;
    solver.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0);
  }

  const pBlue = solver.getPlacementByIndex(0)!;
  const pRed = solver.getPlacementByIndex(1)!;
  const latDelta = Math.abs(pRed.laneM - pBlue.laneM);
  const longGap = pBlue.visualDistM - pRed.visualDistM;
  computeRealistic3DDraft(riders, { crosswindSkew: 0, instant: true });
  const draft = red61.draftBenefit;

  assert.ok(
    latDelta < 0.20,
    `Red #61 must tuck strictly single-file onto Blue #21's wheel in calm air (got |dLane|=${latDelta.toFixed(3)}m)`
  );
  assert.ok(
    longGap >= 1.55,
    `Red #61 must stay cleanly behind Blue #21's rear wheel (got gap=${longGap.toFixed(2)}m)`
  );
  assert.ok(
    draft >= 0.25,
    `Red #61 must receive real 3D draft on Blue #21's wheel (got draft=${draft.toFixed(3)})`
  );
});

test('5-rider paceline holds strict single-file in calm air and forms gentle diagonal echelon only in crosswind', () => {
  const spline = new CourseSpline3D({
    id: 'flat-echelon',
    name: 'Flat Echelon',
    theme: 'alpine',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-0',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  });

  const makeFive = () =>
    Array.from({ length: 5 }, (_, idx) =>
      makeTestRider({
        id: `p-${idx}`,
        team: `Team ${idx}`,
        distance: 4000 - idx * 2.0,
        speed: 12.5,
        power: idx === 0 ? 375 : 235,
        groupPosition: idx + 1,
        targetRole: 'pull',
        pacelinePhase: idx === 0 ? 'pulling' : 'following',
        lane3dM: 0,
      })
    );

  // 1. Calm air (crosswindSkew = 0): strict single-file (no 2nd column)
  const calmSolver = new PackPositioning3D();
  const calmRiders = makeFive();
  const dt = 1 / 30;
  for (let f = 0; f < 180; f++) {
    for (const r of calmRiders) r.distance += 12.5 * dt;
    calmSolver.update(calmRiders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0);
  }
  const calmLeadLane = calmSolver.getPlacementByIndex(0)!.laneM;
  for (let i = 1; i < calmRiders.length; i++) {
    const lane = calmSolver.getPlacementByIndex(i)!.laneM;
    assert.ok(
      Math.abs(lane - calmLeadLane) < 0.22,
      `Calm air rider #${i + 1} must hold strict single-file (|dLane|=${Math.abs(lane - calmLeadLane).toFixed(3)}m)`
    );
  }

  // 2. Crosswind (crosswindSkew = +0.18): followers step gently toward +lane (sheltered side)
  const windSolver = new PackPositioning3D();
  const windRiders = makeFive();
  for (let f = 0; f < 180; f++) {
    for (const r of windRiders) r.distance += 12.5 * dt;
    windSolver.update(windRiders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, 0.18);
  }
  const windLeadLane = windSolver.getPlacementByIndex(0)!.laneM;
  const windTailLane = windSolver.getPlacementByIndex(4)!.laneM;
  assert.ok(
    windTailLane - windLeadLane > 0.30,
    `Crosswind (+0.18) should produce gentle diagonal echelon toward +lane (delta=${(windTailLane - windLeadLane).toFixed(3)}m)`
  );
});

test('Rotating-off rider swings wide (>= 1.8m) away from crosswind and tucks onto last working wheel once cleared', () => {
  const spline = new CourseSpline3D({
    id: 'flat-peel',
    name: 'Flat Peel',
    theme: 'alpine',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-0',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  });

  const solver = new PackPositioning3D();
  const rotRider = makeTestRider({
    id: 'rot-front',
    distance: 4004.0,
    speed: 11.4,
    power: 90,
    groupPosition: 1,
    targetRole: 'draft',
    pacelinePhase: 'rotating-off',
    rotateOffSide: -1,
    rotateOffTargetRiderId: 'work-3',
    lane3dM: 0,
  });
  const w1 = makeTestRider({
    id: 'work-1',
    distance: 4003.0,
    speed: 12.5,
    power: 370,
    groupPosition: 1,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0,
  });
  const w2 = makeTestRider({
    id: 'work-2',
    distance: 4001.0,
    speed: 12.5,
    power: 240,
    groupPosition: 2,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lane3dM: 0,
  });
  const w3 = makeTestRider({
    id: 'work-3',
    distance: 3999.0,
    speed: 12.5,
    power: 235,
    groupPosition: 3,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lane3dM: 0,
  });
  const riders = [rotRider, w1, w2, w3];
  const dt = 1 / 30;
  const crosswindSkew = 0.16;

  let peakWideOffsetM = 0;
  for (let f = 0; f < 260; f++) {
    w1.distance += 12.5 * dt;
    w2.distance += 12.5 * dt;
    w3.distance += 12.5 * dt;
    if (rotRider.distance > w3.distance - 1.95) {
      rotRider.distance += 11.1 * dt;
    } else {
      rotRider.distance = w3.distance - 1.95;
      rotRider.speed = 12.5;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false, undefined, null, null, null, crosswindSkew);

    const pRot = solver.getPlacementByIndex(0)!;
    const pW1 = solver.getPlacementByIndex(1)!;
    if (rotRider.distance > w3.distance - 0.5) {
      const signedOffset = pW1.laneM - pRot.laneM;
      if (signedOffset > peakWideOffsetM) peakWideOffsetM = signedOffset;
    }
  }

  assert.ok(
    peakWideOffsetM >= 1.80,
    `Rotating-off rider must swing genuinely wide away from crosswind/working line (got ${peakWideOffsetM.toFixed(2)}m)`
  );

  const pRotEnd = solver.getPlacementByIndex(0)!;
  const pW3End = solver.getPlacementByIndex(3)!;
  assert.ok(
    Math.abs(pRotEnd.laneM - pW3End.laneM) < 0.75,
    `Once behind target rider w3, rotating-off rider tucks back toward w3's wheel (|dLane|=${Math.abs(pRotEnd.laneM - pW3End.laneM).toFixed(2)}m)`
  );
});

test('Moving up in a group and transitioning to attack/pull smoothly glides longitudinal offset with zero frame-to-frame teleporting', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 60;

  // 8-rider tight paceline where rear riders accumulate significant negative slot-breathing offsets
  const riders: RiderState[] = [];
  for (let i = 0; i < 8; i++) {
    riders.push(
      makeTestRider({
        id: `moveup-${i}`,
        distance: 4200 - i * 1.15, // Tightly bunched so followers accumulate large negative visualDistOffsetM
        speed: 12.5,
        power: i === 0 ? 350 : 240,
        groupPosition: i + 1,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: 0,
      })
    );
  }

  // Stabilize for 90 frames so follower #4 sits with a substantial negative visualDistOffsetM
  for (let f = 0; f < 90; f++) {
    for (let i = 0; i < riders.length; i++) riders[i].distance += riders[i].speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const mover = riders[4];
  const beforeState = solver.getRiderSpatialState(mover.id)!;
  assert.ok(
    beforeState.renderDistOffsetM < -0.6,
    `Precondition: bunched follower should carry noticeable negative offset (got ${beforeState.renderDistOffsetM.toFixed(2)}m)`
  );

  // Now mover surges up through the group (switching to attack -> maxNegOffsetM shrinks abruptly from ~2.6m to 0.20m!)
  mover.targetRole = 'attack';
  mover.attackCommitTimer = 6.0;
  mover.power = 540;
  mover.speed = 14.2;

  let prevRenderOffset = beforeState.renderDistOffsetM;
  let maxSingleFrameOffsetJumpM = 0;

  for (let f = 0; f < 240; f++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    const curState = solver.getRiderSpatialState(mover.id)!;
    const jump = Math.abs(curState.renderDistOffsetM - prevRenderOffset);
    if (jump > maxSingleFrameOffsetJumpM) maxSingleFrameOffsetJumpM = jump;
    prevRenderOffset = curState.renderDistOffsetM;
  }

  // Must NEVER teleport several feet in a single frame; strictly bounded by RENDER_DIST_MAX_RATE_MPS * dt (~0.014m at 60fps)
  assert.ok(
    maxSingleFrameOffsetJumpM <= 0.02,
    `Moving up in the group must never teleport longitudinally (max frame jump=${maxSingleFrameOffsetJumpM.toFixed(4)}m)`
  );
  // And after moving cleanly past the front, the offset smoothly converged into the tighter attack budget
  assert.ok(
    Math.abs(prevRenderOffset) <= 0.25,
    `Longitudinal offset should smoothly settle into tighter budget (final=${prevRenderOffset.toFixed(2)}m)`
  );
});

function runMultiRotationPacelineVerification(riderCount: number, playerStartIndex: number, simSeconds: number) {
  const flatRoute: CourseRoute = {
    id: `flat-paceline-${riderCount}`,
    name: `Flat Paceline ${riderCount}`,
    theme: 'alpine',
    description: '',
    totalDistanceKm: 20,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-0',
        name: 'Flat',
        startKm: 0,
        endKm: 20,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(flatRoute);
  const solver = new PackPositioning3D();
  const cornering = new CorneringPhysicsSolver();

  const riders: RiderState[] = [];
  for (let i = 0; i < riderCount; i++) {
    const isPlayer = i === playerStartIndex;
    riders.push(
      makeTestRider({
        id: isPlayer ? 'you' : `mate-${i}`,
        name: isPlayer ? 'YOU' : `Mate ${i}`,
        bib: i + 1,
        isPlayer,
        team: 'User Squad',
        raceMode: 'group-ride',
        distance: 2000 - i * 2.05,
        speed: 11.2,
        power: i === 0 ? 310 : 215,
        targetPower: i === 0 ? 310 : 215,
        criticalPower: 320,
        wPrimeMax: 22000,
        wPrimeBal: 22000,
        targetRole: 'pull',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        pacelineRotationState: 'WORKING_LINE',
        lane3dM: 0,
        dist3dM: 2000 - i * 2.05,
        pacelineWorkingLane3dM: 0,
      })
    );
  }

  let groups = partitionPelotonGroups(riders);
  const dt = 1 / 30;
  const totalSteps = Math.round(simSeconds / dt);
  const pullDurationSec = 15; // Crisp 15s turns so multiple rotations complete cleanly

  const observedStates = new Set<PacelineRotationState>();
  const completedRotators = new Set<string>();
  const playerPullStarted = { seen: false };
  const playerFollowObserved = { seen: false };
  const playerRotatedBackObserved = { seen: false };
  const prevStateById = new Map<string, PacelineRotationState>();
  const postRejoinSettleSec = new Map<string, number>();
  let maxWorkingLineDeviationM = 0;
  let maxInColumnDeviationM = 0;
  let maxTrailingDeviationDuringPassM = 0;
  let handoffCount = 0;
  let lastPullerId: string | null = riders[0].id;

  // Prime 3D positions for 15 frames before starting rotations
  for (let f = 0; f < 15; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  for (let step = 0; step < totalSteps; step++) {
    groups = partitionPelotonGroups(riders, groups);
    cornering.evaluateRiders({
      riders,
      spline,
      getRoadTypeAtDistance: () => 'tarmac',
      isWetRoad: false,
    });
    updateGroupPacelines(groups, riders, dt, 'work', pullDurationSec, false, false, 0);
    updateTacticalLanes(riders, groups);

    const pState = groups[0].pacelineState;
    if (pState && pState.activePullerId && pState.activePullerId !== lastPullerId) {
      handoffCount++;
      lastPullerId = pState.activePullerId;
      // Newly promoted #2 puller must immediately hold WORKING_LINE / pulling
      const promoted = riders.find((r) => r.id === pState.activePullerId)!;
      assert.equal(promoted.pacelinePhase, 'pulling');
      assert.equal(getPacelineRotationState(promoted), 'WORKING_LINE');
    }

    const workX = riders[0].pacelineWorkingLane3dM ?? 0;
    const anyDroppingAlongside = riders.some(
      (r) => getPacelineRotationState(r) === 'DROPPING_BACK'
    );
    const workingRiders = riders
      .filter((r) => getPacelineRotationState(r) === 'WORKING_LINE')
      .sort((a, b) => a.distance - b.distance);
    const trailingWorkingRider = workingRiders[0] ?? null;

    // 1. Evaluate tactical targets simultaneously before advancing rider positions
    const tacticalById = new Map<string, ReturnType<typeof calculateTacticalWattage>>();
    for (const r of riders) {
      tacticalById.set(r.id, calculateTacticalWattage(r, 'pull', riders, groups));
    }

    // 2. Verify all tactical targets & brake statuses across the line and advance physics
    for (const r of riders) {
      const rotState = getPacelineRotationState(r);
      observedStates.add(rotState);
      const prev = prevStateById.get(r.id);

      if (r.isPlayer) {
        if (r.pacelinePhase === 'pulling') playerPullStarted.seen = true;
        if (r.pacelinePhase === 'following') playerFollowObserved.seen = true;
        if (prev === 'REJOINING' && rotState === 'WORKING_LINE') {
          playerRotatedBackObserved.seen = true;
        }
      }
      if (prev === 'REJOINING' && rotState === 'WORKING_LINE') {
        completedRotators.add(r.id);
        postRejoinSettleSec.set(r.id, 0.5);
      } else {
        const rem = postRejoinSettleSec.get(r.id) ?? 0;
        if (rem > 0) postRejoinSettleSec.set(r.id, Math.max(0, rem - dt));
      }

      // Check two-step swing-off invariant:
      // Must NOT transition directly SWINGING_OFF -> DROPPING_BACK unless |x - workingLaneX| >= 1.0m
      if (prev === 'SWINGING_OFF' && rotState === 'DROPPING_BACK') {
        const latOff = Math.abs((r.lane3dM ?? 0) - workX);
        assert.ok(
          latOff >= 0.99,
          `${r.id} entered DROPPING_BACK prematurely before >=1.0m lateral clearance (lat=${latOff.toFixed(2)}m)`
        );
      }

      // Check clean tail rejoin invariant:
      // Before entering REJOINING from DROPPING_BACK, rider must be behind last WORKING_LINE rider by >= 2.2m
      if (prev === 'DROPPING_BACK' && rotState === 'REJOINING' && trailingWorkingRider) {
        assert.ok(
          r.distance <= trailingWorkingRider.distance - (ROTATE_OFF_TAIL_CLEAR_BUFFER_M - 0.15),
          `${r.id} entered REJOINING before clearing tail by 2.2m (gap=${(trailingWorkingRider.distance - r.distance).toFixed(2)}m)`
        );
      }

      prevStateById.set(r.id, rotState);

      const evalTactical = tacticalById.get(r.id)!;
      r.targetPower = evalTactical.calculatedWatts;

      // Invariant: WORKING_LINE riders never trigger cornering/corridor brakes or soft-braking from rotating riders!
      if (rotState === 'WORKING_LINE') {
        assert.equal(
          r.isBraking,
          false,
          `step ${step}: WORKING_LINE rider ${r.id} falsely triggered isBraking`
        );
        assert.ok(
          !evalTactical.statusText.includes('Soft-braking'),
          `step ${step}: WORKING_LINE rider ${r.id} falsely triggered Soft-braking (${evalTactical.statusText})`
        );
      }

      // Advance physics step + lateral lane
      r.power += (r.targetPower - r.power) * Math.min(1, 5.0 * dt);
      const stepRes = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
        brakeDecelMps2: r.isBraking ? (r.brakeIntensity ?? 0) * 5.5 : 0,
      });
      r.distance += stepRes.distanceTraveledMeters;
      if (rotState === 'WORKING_LINE') {
        r.speed = stepRes.nextSpeedMps;
      }
      r.lastAccelMps2 = stepRes.acceleration;
      r.lane3dM += ((r.pacelineLaneTargetM ?? 0) - r.lane3dM) * Math.min(1, 3.5 * dt);
    }

    computeRealistic3DDraft(riders, { dtSeconds: dt, crosswindSkew: 0 });
    apply3DSoftWheelLockAndBlocking(riders, dt);
    solver.update(riders, spline, dt, spline.totalDistanceM, false);

    // After 3D placement update, verify WORKING_LINE lateral stability
    for (const r of riders) {
      if (getPacelineRotationState(r) === 'WORKING_LINE') {
        const dev = Math.abs((r.lane3dM ?? 0) - (r.pacelineWorkingLane3dM ?? 0));
        if (dev > maxWorkingLineDeviationM) maxWorkingLineDeviationM = dev;
        if (step >= 30 && (postRejoinSettleSec.get(r.id) ?? 0) <= 0 && dev > maxInColumnDeviationM) {
          maxInColumnDeviationM = dev;
        }
        if (
          step >= 30 &&
          (postRejoinSettleSec.get(r.id) ?? 0) <= 0 &&
          anyDroppingAlongside &&
          trailingWorkingRider &&
          r.id === trailingWorkingRider.id
        ) {
          if (dev > maxTrailingDeviationDuringPassM) maxTrailingDeviationDuringPassM = dev;
        }
      }
    }
  }

  assert.ok(
    handoffCount >= riderCount,
    `${riderCount}-rider paceline completed >=1 full rotation (handoffs=${handoffCount})`
  );
  assert.ok(observedStates.has('WORKING_LINE'), 'Observed WORKING_LINE');
  assert.ok(observedStates.has('SWINGING_OFF'), 'Observed SWINGING_OFF');
  assert.ok(observedStates.has('DROPPING_BACK'), 'Observed DROPPING_BACK');
  assert.ok(observedStates.has('REJOINING'), 'Observed REJOINING');
  assert.ok(playerFollowObserved.seen, 'Player rode in following working line');
  assert.ok(playerPullStarted.seen, 'Player rotated to front to take pulls');
  assert.ok(playerRotatedBackObserved.seen, 'Player rotated off front and rejoined tail cleanly');
  assert.ok(
    completedRotators.size >= riderCount,
    `Every rider completed a full rotation back to tail (${completedRotators.size}/${riderCount})`
  );
  assert.ok(
    maxWorkingLineDeviationM < 0.21,
    `WORKING_LINE riders stayed inside <0.21m of workingLaneX even at rejoin completion (maxDev=${maxWorkingLineDeviationM.toFixed(3)}m)`
  );
  assert.ok(
    maxInColumnDeviationM < 0.08,
    `Established WORKING_LINE column stayed dead straight (<0.08m) during all peel-offs (maxDev=${maxInColumnDeviationM.toFixed(3)}m)`
  );
  assert.ok(
    maxTrailingDeviationDuringPassM < 0.08,
    `Trailing rider never twitched sideways as rotating rider passed (maxDev=${maxTrailingDeviationDuringPassM.toFixed(3)}m)`
  );
}

test('4-rider and 8-rider pacelines hold straight workingLaneX, zero false braking, and clean tail rejoin over multiple rotations with YOU', () => {
  runMultiRotationPacelineVerification(4, 2, 85);
  runMultiRotationPacelineVerification(8, 5, 145);
});

test('PackPositioning3D aligns eligible leader onto furthest-ahead same-group protecting domestique wheel and yields on priority overrides', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const dt = 1 / 30;
  const solver = new PackPositioning3D();

  const leader = makeTestRider({
    id: 'alpha-leader',
    bib: 1,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    distance: 4994,
    speed: 12.0,
    power: 260,
    lane3dM: 1.0,
  });
  const nonProtectTeammate = makeTestRider({
    id: 'alpha-dom-free',
    bib: 12,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'go-for-win',
    targetRole: 'draft',
    distance: 4997,
    speed: 12.0,
    power: 260,
    lane3dM: 1.0,
  });
  const protCloser = makeTestRider({
    id: 'alpha-prot-closer',
    bib: 13,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 4998,
    speed: 12.0,
    power: 260,
    lane3dM: 0.4,
  });
  const protFurthest = makeTestRider({
    id: 'alpha-prot-furthest',
    bib: 14,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 5002,
    speed: 12.0,
    power: 260,
    lane3dM: -1.1,
  });
  const frontRivalPuller = makeTestRider({
    id: 'beta-puller',
    bib: 21,
    team: 'Team Beta',
    raceMode: 'team',
    teamRole: 'domestique',
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    distance: 5005,
    speed: 12.0,
    power: 350,
    lane3dM: 0.0,
  });
  const separateGroupProtector = makeTestRider({
    id: 'alpha-prot-break',
    bib: 15,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    distance: 5055,
    speed: 12.4,
    power: 350,
    lane3dM: 0.0,
  });

  const riders = [
    leader,
    nonProtectTeammate,
    protCloser,
    protFurthest,
    frontRivalPuller,
    separateGroupProtector,
  ];

  // Position leader right behind protFurthest's wheel so direct wake aligns clearly
  leader.distance = protFurthest.distance - 2.3;
  for (let f = 0; f < 120; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const stLeader = solver.getRiderSpatialState('alpha-leader')!;
  const pLeader = solver.getPlacement('alpha-leader')!;
  const pProtFurthest = solver.getPlacement('alpha-prot-furthest')!;
  assert.equal(
    stLeader.protectTargetKey,
    'alpha-prot-furthest',
    '3D solver should bind eligible leader to furthest-ahead same-group protect-leader domestique'
  );
  assert.ok(
    Math.abs(pLeader.laneM - pProtFurthest.laneM) < 0.45,
    `Leader should align behind furthest protector wheel (|${pLeader.laneM.toFixed(2)} - ${pProtFurthest.laneM.toFixed(2)}| < 0.45)`
  );

  // When leader switches to attacking, chasing, sprinting, or W' recovery, 3D protect target clears immediately
  leader.targetRole = 'attack';
  solver.update(riders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('alpha-leader')!.protectTargetKey, null);

  leader.targetRole = 'draft';
  leader.contestingBannerId = 'sprint-banner-1';
  solver.update(riders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('alpha-leader')!.protectTargetKey, null);

  leader.contestingBannerId = undefined;
  leader.isRecoveringWPrime = true;
  solver.update(riders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('alpha-leader')!.protectTargetKey, null);
});

test('Narrower ~60% pack envelope leaves ~20% open gutters on straights for MOVING_UP and ATTACKING riders', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-60pct-pack',
    name: 'Straight 60% Pack',
    description: 'Flat straight road',
    theme: 'alpine',
    totalDistanceKm: 5,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 5, description: 'Straight tarmac', avgGradient: 0, maxGradient: 0 },
    ],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // 28-rider bunch at standard cruising pace (11.5 m/s) so PELOTON archetype is used
  const riders: RiderState[] = [];
  for (let i = 0; i < 28; i++) {
    const row = Math.floor(i / 4);
    const col = i % 4;
    riders.push(
      makeTestRider({
        id: `b-${i}`,
        bib: i + 1,
        distance: 1000 - row * 2.2 - (col % 2) * 0.35,
        speed: 11.5,
        power: i < 2 ? 320 : 210,
        targetPower: i < 2 ? 320 : 210,
        targetRole: i < 2 ? 'pull' : 'draft',
        pacelinePhase: i < 2 ? 'pulling' : 'following',
        lane3dM: (((col - 1.5) / 1.5) * 0.85) * 2.2,
      })
    );
  }

  // Add an actively attacking rider moving up the open ~20% right gutter beside the pack belly
  const attacker = makeTestRider({
    id: 'attacker-gutter',
    bib: 99,
    isPlayer: false,
    distance: 982,
    speed: 12.6,
    power: 520,
    targetPower: 520,
    targetRole: 'attack',
    pacelinePhase: 'following',
    lane3dM: (1.0) * 2.2,
  });
  riders.push(attacker);

  for (let f = 0; f < 120; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  // Measure drafting/cruising lateral span (excluding front pullers and attacker)
  let minDraftLane = Infinity;
  let maxDraftLane = -Infinity;
  for (let i = 2; i < 28; i++) {
    const p = solver.getPlacement(`b-${i}`)!;
    if (p.laneM < minDraftLane) minDraftLane = p.laneM;
    if (p.laneM > maxDraftLane) maxDraftLane = p.laneM;
  }
  const usableRoadWidthM = ROAD_USABLE_HALF_WIDTH_M * 2;
  const draftSpanM = maxDraftLane - minDraftLane;
  assert.ok(
    draftSpanM <= usableRoadWidthM * 0.66,
    `drafting/cruising pack stays within ~60% road width (${draftSpanM.toFixed(2)}m <= ${(usableRoadWidthM * 0.66).toFixed(2)}m)`
  );
  assert.ok(
    Math.abs(minDraftLane) <= ROAD_USABLE_HALF_WIDTH_M * 0.68 && Math.abs(maxDraftLane) <= ROAD_USABLE_HALF_WIDTH_M * 0.68,
    `both road gutters remain open outside 60% band (min=${minDraftLane.toFixed(2)}m, max=${maxDraftLane.toFixed(2)}m)`
  );

  // Attacker riding outside in the open ~20% right gutter is not pulled inward into the 60% envelope
  const attackerLane = solver.getPlacement('attacker-gutter')!.laneM;
  assert.ok(
    attackerLane > maxDraftLane + 0.35,
    `attacking rider freely uses open right gutter (${attackerLane.toFixed(2)}m vs pack edge ${maxDraftLane.toFixed(2)}m)`
  );
});

test('Apex clamping sweeps the 60% pack band to inside gutter through corners, opening ~40% outside arc', () => {
  const course = buildCornerTestCourse();
  const spline = new CourseSpline3D(course);
  const frame = createRoadFrame3D();

  // Locate peak positive curvature (right turn -> inside curb is +ROAD_USABLE_HALF_WIDTH_M)
  let rightApexDist = 0;
  let rightPeakCurv = 0;
  for (let d = 50; d < spline.totalDistanceM - 50; d += 5) {
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.curvature > rightPeakCurv) {
      rightPeakCurv = frame.curvature;
      rightApexDist = d;
    }
  }
  assert.ok(rightPeakCurv > 0.008);

  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const startDist = rightApexDist - 18;
  const riders: RiderState[] = [];
  for (let i = 0; i < 24; i++) {
    const row = Math.floor(i / 4);
    const col = i % 4;
    riders.push(
      makeTestRider({
        id: `c-${i}`,
        bib: i + 1,
        distance: startDist - row * 2.0,
        speed: 12.2,
        power: i === 0 ? 330 : 210,
        targetPower: i === 0 ? 330 : 210,
        targetRole: i === 0 ? 'pull' : 'draft',
        pacelinePhase: i === 0 ? 'pulling' : 'following',
        lane3dM: ((col - 1.5) * 0.35) * 2.2,
      })
    );
  }

  for (let f = 0; f < 45; f++) {
    // Keep belly centered right at the apex bend to verify steady-state apex clamping
    for (let i = 0; i < riders.length; i++) {
      const row = Math.floor(i / 4);
      riders[i].distance = rightApexDist - 6 - row * 2.0;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  let minPackLane = Infinity;
  let maxPackLane = -Infinity;
  for (let i = 1; i < riders.length; i++) {
    const lane = solver.getPlacement(`c-${i}`)!.laneM;
    if (lane < minPackLane) minPackLane = lane;
    if (lane > maxPackLane) maxPackLane = lane;
  }

  // Right bend apex: pack shifts right into the inside gutter (+maxLane), opening ~40% clear outside road (left side, negative laneM)
  const insideGap = ROAD_USABLE_HALF_WIDTH_M - maxPackLane;
  const clearOutsideWidth = minPackLane - -ROAD_USABLE_HALF_WIDTH_M;
  const usableWidth = ROAD_USABLE_HALF_WIDTH_M * 2;
  assert.ok(
    maxPackLane > 1.8 && insideGap < 1.35,
    `pack clamps against inside right gutter at apex (maxPackLane=${maxPackLane.toFixed(2)}m, insideGap=${insideGap.toFixed(2)}m)`
  );
  assert.ok(
    clearOutsideWidth >= usableWidth * 0.35,
    `~40% outside arc stays clear for passing (clearOutside=${clearOutsideWidth.toFixed(2)}m vs usable=${usableWidth.toFixed(2)}m)`
  );
});

test('30-50m corner lookahead biases MOVING_UP and FORMING_TRAIN passing side away from closing inside gutter', () => {
  const course = buildCornerTestCourse();
  const spline = new CourseSpline3D(course);
  const frame = createRoadFrame3D();

  // Locate peak positive curvature (right turn -> inside curb will be +laneM, outside arc will be -laneM)
  let rightApexDist = 0;
  let rightPeakCurv = 0;
  for (let d = 50; d < spline.totalDistanceM - 50; d += 5) {
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.curvature > rightPeakCurv) {
      rightPeakCurv = frame.curvature;
      rightApexDist = d;
    }
  }
  assert.ok(rightPeakCurv > 0.008);

  // Position group ~42m before right apex (within 30-50m lookahead window)
  const distBeforeCorner = Math.max(20, rightApexDist - 42);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const slowWheel = makeTestRider({
    id: 'mu-blocker',
    bib: 1,
    distance: distBeforeCorner + 1.5,
    speed: 10.5,
    power: 220,
    targetPower: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.08) * 2.2,
  });
  // Rider moving up from slightly right of center (+0.35m) where straight-road symmetry would normally tempt right gutter,
  // but 40m lookahead sees strong right bend ahead -> biases pass side to left outside arc (-1).
  const movingUpRider = makeTestRider({
    id: 'mu-passer',
    bib: 2,
    distance: distBeforeCorner - 0.1,
    speed: 12.6,
    power: 430,
    targetPower: 430,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lastAccelMps2: 0.30,
    lane3dM: (0.16) * 2.2,
  });
  // FORMING_TRAIN rider whose stale 2D filterSide was +1 (right/inside), overridden toward outside (-1) by 30-50m lookahead
  const trainRider = makeTestRider({
    id: 'mu-train',
    bib: 3,
    distance: distBeforeCorner - 3.5,
    speed: 12.4,
    power: 390,
    targetPower: 390,
    sprintTrainStatus: 'FORMING_TRAIN',
    sprintTrainLaneNormX: 0.25,
    sprintTrainFilterSide: 1,
    lane3dM: (0.25) * 2.2,
  });

  for (let f = 0; f < 45; f++) {
    slowWheel.distance = distBeforeCorner + 1.5;
    movingUpRider.distance = distBeforeCorner - 0.1;
    trainRider.distance = distBeforeCorner - 3.5;
    solver.update([slowWheel, movingUpRider, trainRider], spline, dt, spline.totalDistanceM, false);
  }

  const stPasser = solver.getRiderSpatialState('mu-passer')!;
  assert.ok(stPasser.lookaheadCornerCurv > 0.0025, `30-50m lookahead detected approaching right turn (${stPasser.lookaheadCornerCurv.toFixed(4)})`);
  assert.equal(stPasser.passSide, -1, 'MOVING_UP rider selects outside (-1 left) passing side away from closing right curb');

  const pTrain = solver.getPlacement('mu-train')!;
  assert.ok(
    pTrain.laneM < -0.5,
    `FORMING_TRAIN rider avoids closing inside right edge and filters toward left outside gutter (laneM=${pTrain.laneM.toFixed(2)}m)`
  );
});

test('Two-tier shoulder-rubbing enforces Hard Core non-overlap, avoids Soft Buffer braking, and gives priority riders lateral yield', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-two-tier',
    name: 'Straight Two Tier',
    description: 'Flat straight road',
    theme: 'alpine',
    totalDistanceKm: 5,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 5, description: 'Straight tarmac', avgGradient: 0, maxGradient: 0 },
    ],
  };
  const spline = new CourseSpline3D(straightCourse);
  const dt = 1 / 30;

  // 1) Hard Core (~0.48m): tightly overlapping side-by-side peers cannot remain inside Hard Core frame/bar zone
  const hardSolver = new PackPositioning3D();
  const hA = makeTestRider({
    id: 'hard-a',
    distance: 1000.0,
    speed: 12.0,
    power: 350,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.0,
  });
  const hB = makeTestRider({
    id: 'hard-b',
    distance: 1000.0,
    speed: 12.0,
    power: 350,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: (0.03) * 2.2,
  });
  for (let f = 0; f < 30; f++) {
    hA.distance += 12.0 * dt;
    hB.distance += 12.0 * dt;
    hardSolver.update([hA, hB], spline, dt, spline.totalDistanceM, false);
  }
  const hardGap = Math.abs((hB.lane3dM ?? 0) - (hA.lane3dM ?? 0));
  assert.ok(
    hardGap >= HARD_CORE_LAT_M - 0.02,
    `Hard Core strictly prevents frame/bar overlap (gap=${hardGap.toFixed(2)}m >= ${HARD_CORE_LAT_M}m)`
  );

  // 2) Soft Buffer (0.55..0.82m): triggers gentle lateral separation AND zero braking/speed clamp in drafting.ts
  const softLead = makeTestRider({
    id: 'soft-lead',
    distance: 1001.2,
    speed: 11.4,
    power: 220,
    targetPower: 220,
    lane3dM: 0,
  });
  const softRubbingMover = makeTestRider({
    id: 'soft-mover',
    distance: 1000.0,
    speed: 12.8,
    power: 420,
    targetPower: 420,
    lane3dM: 0.62, // strictly outside Hard Core (0.50m) but inside Soft Buffer (0.82m)
  });
  apply3DSoftWheelLockAndBlocking([softLead, softRubbingMover], dt);
  assert.equal(
    Boolean(softRubbingMover.isWheelLocked3D),
    false,
    'Soft Buffer lateral proximity (0.62m > 0.50m Hard Core) must NOT trigger wheel-lock blocking/braking'
  );
  assert.equal(
    softRubbingMover.wheelLockLeaderId,
    null,
    'Soft Buffer shoulder-rubbing leaves wheelLockLeaderId clear'
  );
  assert.equal(
    softRubbingMover.speed,
    12.8,
    'Soft Buffer shoulder-rubbing preserves rider speed without wheel-lock throttling'
  );

  // 3) Lateral Priority in Soft Buffer (~0.60m apart) inside a peloton:
  //    MOVING_UP / FORMING_TRAIN / ATTACKING riders cause CRUISING/DRAFTING peers to subtly yield sideways
  for (const label of ['MOVING_UP', 'FORMING_TRAIN', 'ATTACKING'] as const) {
    const prioSolver = new PackPositioning3D();
    const pelotonContext: RiderState[] = [];
    for (let k = 0; k < 14; k++) {
      pelotonContext.push(
        makeTestRider({
          id: `ctx-${label}-${k}`,
          distance: k < 7 ? 1507.0 + k * 2.2 : 1493.0 - (k - 7) * 2.2,
          speed: 11.8,
          power: k === 6 ? 320 : 220,
          targetPower: k === 6 ? 320 : 220,
          targetRole: k === 6 ? 'pull' : 'draft',
          pacelinePhase: k === 6 ? 'pulling' : 'following',
          lane3dM: 0.0,
        })
      );
    }
    const cruiser = makeTestRider({
      id: `cruiser-${label}`,
      distance: 1500.0,
      speed: 11.8,
      power: 230,
      targetPower: 230,
      targetRole: 'draft',
      pacelinePhase: 'following',
      lane3dM: (0.25) * 2.2, // ~ +0.55m (inside Soft Buffer & inside 60% envelope)
    });
    const priorityRider = makeTestRider({
      id: `prio-${label}`,
      distance: 1500.0,
      speed: label === 'ATTACKING' ? 13.4 : 12.8,
      power: label === 'ATTACKING' ? 520 : 410,
      targetPower: label === 'ATTACKING' ? 520 : 410,
      targetRole: label === 'ATTACKING' ? 'attack' : label === 'MOVING_UP' ? 'auto' : 'draft',
      pacelinePhase: 'following',
      lastAccelMps2: 0.35,
      sprintTrainStatus: label === 'FORMING_TRAIN' ? 'FORMING_TRAIN' : undefined,
      sprintTrainLaneNormX: label === 'FORMING_TRAIN' ? 0.0 : undefined,
      lane3dM: 0.0, // center -> ~0.55m initial gap (inside [0.48, 0.82] Soft Buffer, outside Hard Core)
    });
    const group = [...pelotonContext, cruiser, priorityRider];

    // Initial pre-collision lanes (lane3dM): cruiser at +0.55m, priorityRider at 0.0m
    const startCruiserLane = 0.25 * 2.2;
    const startPrioLane = 0.0;

    for (let f = 0; f < 24; f++) {
      for (const r of group) r.distance += 11.8 * dt;
      prioSolver.update(group, spline, dt, spline.totalDistanceM, false);
    }

    const finalGap = Math.abs((priorityRider.lane3dM ?? 0) - (cruiser.lane3dM ?? 0));
    const cruiserYield = Math.abs((cruiser.lane3dM ?? 0) - startCruiserLane);
    const prioShift = Math.abs((priorityRider.lane3dM ?? 0) - startPrioLane);
    assert.ok(
      finalGap >= SOFT_BUFFER_LAT_M - 0.14,
      `${label} pair separates smoothly inside/past Soft Buffer (gap=${finalGap.toFixed(2)}m)`
    );
    assert.ok(
      cruiserYield > prioShift * 1.3,
      `${label} priority causes cruising/drafting rider to yield more laterally (cruiserYield=${cruiserYield.toFixed(3)}m vs prioShift=${prioShift.toFixed(3)}m)`
    );
  }
});

test('Proactive go-around steering scans 3-4m ahead for MOVING_UP riders and picks nearest open edge early', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-go-around',
    name: 'Straight Go Around',
    description: 'Flat straight road',
    theme: 'alpine',
    totalDistanceKm: 5,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 5, description: 'Straight tarmac', avgGradient: 0, maxGradient: 0 },
    ],
  };
  const spline = new CourseSpline3D(straightCourse);
  const dt = 1 / 30;

  // Scenario A: Blocker sits ~3.8m ahead of a faster MOVING_UP rider starting slightly right (+1.05m).
  // Both sides clear -> closer open right edge (+3.15m) should be selected EARLY before closing within 2m.
  const solverA = new PackPositioning3D();
  const blockerA = makeTestRider({
    id: 'blocker-a',
    distance: 1003.8,
    speed: 11.4,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.34) * 2.2, // ~1.07m
  });
  const moverA = makeTestRider({
    id: 'mover-a',
    distance: 1000.0,
    speed: 12.7,
    power: 430,
    targetPower: 430,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lastAccelMps2: 0.30,
    lane3dM: (0.34) * 2.2, // ~1.07m (closer to right edge +3.15m than left edge -3.15m)
  });

  // Step 30 frames (1.0s): mover closes from 3.8m -> 2.5m behind blocker (still clear of rear wheel)
  for (let f = 0; f < 30; f++) {
    blockerA.distance += 11.4 * dt;
    moverA.distance += 12.7 * dt;
    solverA.update([blockerA, moverA], spline, dt, spline.totalDistanceM, false);
  }
  const stMoverA = solverA.getRiderSpatialState('mover-a')!;
  assert.equal(stMoverA.passTargetId, 'blocker-a', 'MOVING_UP rider detects slower blocker ~3.8m ahead early');
  assert.equal(stMoverA.passSide, 1, 'With both sides open, closer right road edge (+1) is chosen');
  assert.ok(
    (moverA.lane3dM ?? 0) > (blockerA.lane3dM ?? 0) + 0.50,
    `MOVING_UP rider steers laterally early before hitting blocker rear wheel (moverLane=${(moverA.lane3dM ?? 0).toFixed(2)}m, blockerLane=${(blockerA.lane3dM ?? 0).toFixed(2)}m)`
  );

  // Scenario B: Now place an obstructing rider in that right passing corridor -> should scan and switch to open left (-1)
  const solverB = new PackPositioning3D();
  const blockerB = makeTestRider({
    id: 'blocker-b',
    distance: 1003.8,
    speed: 11.4,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.43) * 2.2, // ~0.95m
  });
  const rightObs = makeTestRider({
    id: 'right-obs',
    distance: 1004.5,
    speed: 11.4,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: (0.92) * 2.2, // ~2.02m -> blocks right pass around blockerB (~2.03m)
  });
  const moverB = makeTestRider({
    id: 'mover-b',
    distance: 1000.0,
    speed: 12.7,
    power: 430,
    targetPower: 430,
    targetRole: 'pull',
    pacelinePhase: 'following',
    lastAccelMps2: 0.30,
    lane3dM: (0.43) * 2.2,
  });

  for (let f = 0; f < 30; f++) {
    blockerB.distance += 11.4 * dt;
    rightObs.distance += 11.4 * dt;
    moverB.distance += 12.7 * dt;
    solverB.update([blockerB, rightObs, moverB], spline, dt, spline.totalDistanceM, false);
  }
  const stMoverB = solverB.getRiderSpatialState('mover-b')!;
  assert.equal(stMoverB.passTargetId, 'blocker-b', 'MOVING_UP rider detects blocker ~3.8m ahead');
  assert.equal(stMoverB.passSide, -1, 'When closer right corridor is occupied, scans and steers into open left gap (-1)');
});

test('Active ALIGNING/PULLING Sprint Train holds lateral collision priority and deflects cutting rivals while staying wheel-locked', () => {
  const spline = new CourseSpline3D({
    id: 'flat-train-priority',
    name: 'Flat Train Priority',
    theme: 'alpine',
    description: '',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 'flat-0',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  });
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  // Train in Center-Right virtual lane (normX = +0.26 -> ~+0.72m)
  const trainLead = makeTestRider({
    id: 'trn-0',
    team: 'Train Squad',
    distance: 2002.15,
    speed: 15.0,
    power: 430,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: (0.26) * 2.2,
    sprintTrainTeam: 'Train Squad',
    sprintTrainPhase: 'PULLING',
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainSlotIndex: 0,
    sprintTrainLaneNormX: 0.26,
  });
  const trainWheel = makeTestRider({
    id: 'trn-1',
    team: 'Train Squad',
    distance: 2000.0,
    speed: 15.0,
    power: 350,
    targetRole: 'draft',
    pacelinePhase: 'following',
    followTargetId: 'trn-0',
    lane3dM: (0.26) * 2.2,
    sprintTrainTeam: 'Train Squad',
    sprintTrainPhase: 'PULLING',
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainSlotIndex: 1,
    sprintTrainLaneNormX: 0.26,
  });
  // Rival tries to cut directly across the train's lane right beside trn-1
  const cuttingRival = makeTestRider({
    id: 'rival-cut',
    team: 'Rival Squad',
    distance: 2000.05,
    speed: 15.0,
    power: 440,
    targetPower: 440,
    targetRole: 'attack',
    attackCommitTimer: 3.0,
    lane3dM: (0.34) * 2.2, // Initially just 0.2m to the right of trn-1, overlapping the hard/soft lateral core
  });

  const riders = [trainLead, trainWheel, cuttingRival];

  // Stabilize for 45 frames (1.5s)
  for (let f = 0; f < 45; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const leadLane = trainLead.lane3dM ?? 0;
  const wheelLane = trainWheel.lane3dM ?? 0;
  const rivalLane = cuttingRival.lane3dM ?? 0;

  assert.ok(
    Math.abs(wheelLane - leadLane) < 0.22,
    `Trailing train rider must remain tightly wheel-locked behind slot 0 (|dLane|=${Math.abs(wheelLane - leadLane).toFixed(3)}m)`
  );
  assert.ok(
    Math.abs(rivalLane - wheelLane) >= 0.50,
    `Cutting rival must be deflected laterally away from the active train lane (rival=${rivalLane.toFixed(2)}m, train=${wheelLane.toFixed(2)}m)`
  );
});

test('Chasers (bridge/follow-attack) and stealth isMovingUp riders bypass slow blockers in 3D without clipping', () => {
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const blockerA = makeTestRider({
    id: 'blk-a',
    team: 'Pack Squad',
    distance: 2004.0,
    speed: 11.4,
    power: 260,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.0,
  });
  const blockerB = makeTestRider({
    id: 'blk-b',
    team: 'Pack Squad',
    distance: 2002.0,
    speed: 11.4,
    power: 260,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.0,
  });
  const chaser = makeTestRider({
    id: 'chaser',
    team: 'Chase Squad',
    distance: 2000.0,
    speed: 13.4,
    power: 450,
    targetPower: 450,
    targetRole: 'bridge',
    chaseCommitTimer: 8.0,
    lane3dM: (0.02) * 2.2,
  });
  const stealthMover = makeTestRider({
    id: 'mover',
    team: 'Player Squad',
    isPlayer: true,
    distance: 2000.4,
    speed: 13.0,
    power: 490,
    targetPower: 490,
    targetRole: 'pull',
    isMovingUp: true,
    pacelinePhase: 'pulling',
    lane3dM: (-0.05) * 2.2,
  });

  const riders = [blockerA, blockerB, chaser, stealthMover];
  for (let f = 0; f < 75; f++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    for (let i = 0; i < riders.length; i++) {
      for (let j = i + 1; j < riders.length; j++) {
        const dLong = Math.abs((riders[i].dist3dM ?? riders[i].distance) - (riders[j].dist3dM ?? riders[j].distance));
        const dLat = Math.abs((riders[i].lane3dM ?? 0) - (riders[j].lane3dM ?? 0));
        assert.ok(dLong >= 1.35 || dLat >= 0.40, `Expected non-overlapping bypass (dLong=${dLong.toFixed(2)}, dLat=${dLat.toFixed(2)})`);
      }
    }
  }
  assert.ok(chaser.distance > blockerA.distance, 'Chaser cleanly bypassed slower blockers');
  assert.ok(stealthMover.distance > blockerA.distance, 'Stealth moving-up rider cleanly bypassed slower blockers');
});

test('Loose and neutralized packs stay laterally steady over 10s on straight and gentle-bend roads', () => {
  // Build a gentle S-curve road (peak curvature ~0.0028 rad/m, ~357m radius, below the 0.0045 onset)
  const gpxPoints: GpxTrackPoint[] = [];
  const totalLenM = 1200;
  let x = 0;
  let z = 0;
  let heading = 0;
  for (let d = 0; d <= totalLenM; d += 10) {
    const curv =
      d < 200
        ? 0
        : d < 700
        ? 0.0028 * Math.sin(((d - 200) / 500) * Math.PI)
        : -0.0022 * Math.sin(((d - 700) / 500) * Math.PI);
    gpxPoints.push({
      lat: 45 + z / 111320,
      lon: 6 + x / (111320 * Math.cos((45 * Math.PI) / 180)),
      ele: 100,
      cumulativeDistanceMeters: d,
    });
    heading += curv * 10;
    x += Math.sin(heading) * 10;
    z += Math.cos(heading) * 10;
  }
  const gentleCourse: CourseRoute = {
    id: 'gentle-sway-regression',
    name: 'Gentle Sway Regression',
    description: 'Straight lead-in followed by gentle bends for sway testing',
    theme: 'alpine',
    totalDistanceKm: totalLenM / 1000,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: totalLenM / 1000, description: 'Gentle bends', avgGradient: 0, maxGradient: 0 },
    ],
    gpxTrackPoints: gpxPoints,
  };

  const runScenario = (isNeutralized: boolean, speedMps: number) => {
    const spline = new CourseSpline3D(gentleCourse);
    const solver = new PackPositioning3D();
    const dt = 1 / 30;
    const totalFrames = 300; // 10 seconds
    const settleFrames = 30; // ignore initial 1s settle
    const riderCount = 18;
    const riders: RiderState[] = [];

    for (let i = 0; i < riderCount; i++) {
      const row = Math.floor(i / 4);
      const col = i % 4;
      const rowWidth = row === 4 ? 2 : 4;
      const colInRow = row === 4 ? i - 16 : col;
      const laneFrac =
        rowWidth === 2
          ? (colInRow === 0 ? -0.45 : 0.45)
          : ((colInRow - 1.5) / 1.5) * 0.78;
      riders.push(
        makeTestRider({
          id: `${isNeutralized ? 'neut' : 'loose'}-${i}`,
          bib: i + 1,
          team: `Team-${i % 6}`,
          distance: 150 + (4 - row) * 2.4 + colInRow * 0.08,
          speed: speedMps,
          power: i < 2 ? 260 : 180,
          targetPower: i < 2 ? 260 : 180,
          targetRole: i < 2 ? 'pull' : 'draft',
          pacelinePhase: i < 2 ? 'pulling' : 'following',
          lane3dM: (laneFrac) * 2.2,
        })
      );
    }

    const prevSign = new Int8Array(riderCount);
    const reversals = new Int32Array(riderCount);
    let velSqSum = 0;
    let velSamples = 0;
    let maxAbsVel = 0;
    let totalTravel = 0;
    const prevLane = new Float64Array(riderCount);

    for (let f = 0; f < totalFrames; f++) {
      for (let i = 0; i < riderCount; i++) {
        riders[i].distance += speedMps * dt;
      }
      solver.update(riders, spline, dt, spline.totalDistanceM, isNeutralized);

      for (let i = 0; i < riderCount; i++) {
        const p = solver.getPlacement(riders[i].id)!;
        assert.ok(Number.isFinite(p.laneM), 'laneM remains finite');
        if (f >= settleFrames) {
          const v = p.laneVelMps;
          const absV = Math.abs(v);
          velSqSum += v * v;
          velSamples++;
          if (absV > maxAbsVel) maxAbsVel = absV;
          if (f > settleFrames) {
            totalTravel += Math.abs(p.laneM - prevLane[i]);
          }
          if (absV > 0.04) {
            const s: -1 | 1 = v > 0 ? 1 : -1;
            if (prevSign[i] !== 0 && prevSign[i] !== s) {
              reversals[i]++;
            }
            prevSign[i] = s;
          }
        }
        prevLane[i] = p.laneM;
      }
    }

    let totalReversals = 0;
    let maxReversals = 0;
    for (let i = 0; i < riderCount; i++) {
      totalReversals += reversals[i];
      if (reversals[i] > maxReversals) maxReversals = reversals[i];
    }
    return {
      rmsVel: Math.sqrt(velSqSum / Math.max(1, velSamples)),
      maxAbsVel,
      avgReversals: totalReversals / riderCount,
      maxReversals,
      avgTravel: totalTravel / riderCount,
    };
  };

  const neut = runScenario(true, 9.0);
  const loose = runScenario(false, 10.5);

  assert.ok(
    neut.rmsVel <= 0.12,
    `Neutralized pack rms lateral vel should stay very low (got ${neut.rmsVel.toFixed(3)} m/s)`
  );
  assert.ok(
    neut.maxAbsVel <= 0.70,
    `Neutralized pack peak lateral vel should stay calm (got ${neut.maxAbsVel.toFixed(3)} m/s)`
  );
  assert.ok(
    neut.avgReversals <= 1.0 && neut.maxReversals <= 3,
    `Neutralized pack should have minimal direction reversals (avg=${neut.avgReversals.toFixed(2)}, max=${neut.maxReversals})`
  );

  assert.ok(
    loose.rmsVel <= 0.18,
    `Loose cruising pack rms lateral vel should stay low (got ${loose.rmsVel.toFixed(3)} m/s)`
  );
  assert.ok(
    loose.avgReversals <= 1.5 && loose.maxReversals <= 4,
    `Loose cruising pack should have minimal direction reversals (avg=${loose.avgReversals.toFixed(2)}, max=${loose.maxReversals})`
  );
});

test('Sitting-in/cruising peloton riders hold line when draft >= 25% and resume steering when draft drops below 25%', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-draft-threshold-test',
    name: 'Straight Draft Threshold Test',
    description: 'Flat straight course for 25% draft-threshold stability test',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat Straight',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 13.5; // High tension (>12.6 m/s) so calm heuristics are OFF

  // Front riders creating a moderate (>= 25%) wake on the left-center line (-0.5m)
  // and a stronger multi-rider stacked wake pocket on the right (+0.95m).
  const laneScale = ROAD_USABLE_HALF_WIDTH_M * 0.87;
  const cruiser = makeTestRider({
    id: 'cruiser',
    team: 'Team Cruiser',
    distance: 3200.0,
    speed,
    power: 230,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: -0.25 * laneScale,
  });
  const moderateAhead = makeTestRider({
    id: 'moderate-ahead',
    team: 'Team A',
    distance: 3202.3,
    speed,
    power: 350,
    pacelinePhase: 'following',
    targetRole: 'draft',
    lane3dM: -0.20 * laneScale,
  });
  const strongAhead1 = makeTestRider({
    id: 'strong-ahead-1',
    team: 'Team B',
    distance: 3202.3,
    speed,
    power: 350,
    pacelinePhase: 'following',
    targetRole: 'draft',
    lane3dM: 0.35 * laneScale,
  });
  const strongAhead2 = makeTestRider({
    id: 'strong-ahead-2',
    team: 'Team C',
    distance: 3204.5,
    speed,
    power: 350,
    pacelinePhase: 'following',
    targetRole: 'draft',
    lane3dM: 0.35 * laneScale,
  });

  const riders: RiderState[] = [cruiser, moderateAhead, strongAhead1, strongAhead2];
  // Pad to 24 riders (>20) so archetype is peloton even at 13.5 m/s
  for (let i = 0; i < 20; i++) {
    const row = Math.floor(i / 4);
    const col = (i % 4) - 1.5;
    riders.push(
      makeTestRider({
        id: `tail-${i}`,
        team: `Team T${i}`,
        distance: 3196.5 - row * 2.2,
        speed,
        power: 220,
        targetRole: 'draft',
        pacelinePhase: 'following',
        lane3dM: col * 0.25 * laneScale,
      })
    );
  }

  // Initial sync frame
  solver.update(riders, spline, dt, spline.totalDistanceM, false);
  const startLane = solver.getPlacement('cruiser')!.laneM;

  // Run 90 frames (3s) with moderateAhead holding its spot — cruiser already has >= 25% draft
  // so it must NOT steer sideways toward the stronger stacked pocket on the right.
  let holdTrueFrames = 0;
  for (let f = 0; f < 90; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    if (solver.getRiderSpatialState('cruiser')!.isHoldingDraftLine) {
      holdTrueFrames++;
    }
  }

  const laneAfterHold = solver.getPlacement('cruiser')!.laneM;
  const stAfterHold = solver.getRiderSpatialState('cruiser')!;
  assert.equal(
    DRAFT_SEEK_MIN_THRESHOLD,
    0.25,
    'DRAFT_SEEK_MIN_THRESHOLD should be 0.25 (25%)'
  );
  assert.ok(
    holdTrueFrames >= 80 && stAfterHold.isHoldingDraftLine,
    `Expected cruiser to hold draft line while frontal draft >= 25% (holdFrames=${holdTrueFrames}/90)`
  );
  assert.ok(
    Math.abs(laneAfterHold - startLane) < 0.12,
    `Expected cruiser to stay steady instead of chasing higher draft (start=${startLane.toFixed(3)}, end=${laneAfterHold.toFixed(3)})`
  );

  // Now move moderateAhead out of the pack so cruiser's live draft falls below 25%.
  moderateAhead.distance += 25.0;

  let sawDraftSeek = false;
  for (let f = 0; f < 100; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    if (!solver.getRiderSpatialState('cruiser')!.isHoldingDraftLine) {
      sawDraftSeek = true;
    }
  }

  const laneAfterDrop = solver.getPlacement('cruiser')!.laneM;
  assert.ok(sawDraftSeek, 'Expected cruiser to re-enable draft seeking once draft fell below 25%');
  assert.ok(
    laneAfterDrop > laneAfterHold + 0.15,
    `Expected cruiser to steer into the sheltered pocket on the right after losing draft (before=${laneAfterHold.toFixed(3)}, after=${laneAfterDrop.toFixed(3)})`
  );
});

test('Automatic isMovingUp ignores shared pack acceleration, mild gap-closing speed, and brief spikes, firing only on sustained relative surges', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-auto-move-up',
    name: 'Straight Auto Move Up',
    description: 'Flat straight road',
    theme: 'alpine',
    totalDistanceKm: 5,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 5, description: 'Straight tarmac', avgGradient: 0, maxGradient: 0 },
    ],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const baseSpeed = 12.0;

  assert.equal(AUTO_MOVING_UP_SPEED_DELTA_MPS, 0.90);
  assert.equal(AUTO_MOVING_UP_ACCEL_DELTA_MPS2, 0.25);
  assert.equal(AUTO_MOVING_UP_HOLD_SEC, 0.40);

  const riders: RiderState[] = [];
  for (let i = 0; i < 24; i++) {
    const row = Math.floor(i / 4);
    const col = (i % 4) - 1.5;
    riders.push(
      makeTestRider({
        id: `pack-${i}`,
        team: `Team ${i}`,
        distance: 2020 - row * 2.3,
        speed: baseSpeed,
        power: 240,
        targetRole: 'draft',
        pacelinePhase: 'following',
        lane3dM: col * 0.25 * ROAD_USABLE_HALF_WIDTH_M,
        lastAccelMps2: 0.30, // Whole pack accelerating together (e.g., downhill or pace lift)
      })
    );
  }
  const target = riders[10]; // Middle of the pack

  // 1. Shared pack acceleration of +0.30 m/s^2 must NOT trigger isMovingUp on anyone
  for (let f = 0; f < 30; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    assert.equal(
      solver.getRiderSpatialState(target.id)!.isMovingUp,
      false,
      `Shared pack acceleration must not trigger isMovingUp (frame ${f})`
    );
  }

  // 2. Mild gap-closing speed (+0.55 m/s above avgSpeed, not wheel-locked) must NOT trigger isMovingUp
  for (const r of riders) r.lastAccelMps2 = 0;
  target.speed = baseSpeed + 0.55;
  for (let f = 0; f < 30; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    assert.equal(
      solver.getRiderSpatialState(target.id)!.isMovingUp,
      false,
      `Mild +0.55 m/s gap-closing speed must not trigger isMovingUp (frame ${f})`
    );
  }

  // 3. Brief 0.20s relative accel spike (+0.35 m/s^2) must NOT trigger isMovingUp (below 0.40s sustain)
  target.speed = baseSpeed;
  target.lastAccelMps2 = 0.35;
  for (let f = 0; f < 6; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    assert.equal(
      solver.getRiderSpatialState(target.id)!.isMovingUp,
      false,
      `Brief 0.20s surge must not trigger isMovingUp (frame ${f})`
    );
  }

  // Recover back to 0 so debounce drains
  target.lastAccelMps2 = 0;
  for (let f = 0; f < 10; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  // 4. Sustained relative accel surge (+0.35 m/s^2 for >0.40s) DOES trigger isMovingUp
  target.lastAccelMps2 = 0.35;
  let triggered = false;
  for (let f = 0; f < 20; f++) {
    for (const r of riders) r.distance += baseSpeed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    if (solver.getRiderSpatialState(target.id)!.isMovingUp) {
      triggered = true;
      break;
    }
  }
  assert.ok(triggered, 'Sustained relative acceleration surge (>0.40s) should trigger isMovingUp');
});

test('Calm Overhaul: High-speed flat drafting (13.2 m/s) holds steady line with zero weave, smooth corner ramp, and deadbanded steer yaw', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-high-speed-calm',
    name: 'Straight High-Speed Calm',
    description: 'Flat straight road at 47.5 km/h',
    totalDistanceKm: 20,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 20, description: '', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 13.2; // high flat pack speed (~47.5 km/h, racePhaseTension >= 0.65)

  const lead = makeTestRider({
    id: 'hs-lead',
    team: 'Team A',
    distance: 3002.4,
    speed,
    power: 360,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.0,
  });
  const drafter = makeTestRider({
    id: 'hs-drafter',
    team: 'Team B',
    distance: 3000.0,
    speed,
    power: 240,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.0,
  });
  const riders = [lead, drafter];
  for (let i = 0; i < 20; i++) {
    const row = Math.floor(i / 4);
    const col = (i % 4) - 1.5;
    riders.push(
      makeTestRider({
        id: `hs-pack-${i}`,
        team: `Team P${i}`,
        distance: 2997.2 - row * 2.2,
        speed,
        power: 230,
        targetRole: 'draft',
        pacelinePhase: 'following',
        lane3dM: col * 0.72,
      })
    );
  }

  for (let f = 0; f < 30; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  const stInit = solver.getRiderSpatialState('hs-drafter')!;
  assert.ok(stInit.racePhaseTension >= 0.65, `expected high tension >= 0.65 at 13.2 m/s (got ${stInit.racePhaseTension.toFixed(2)})`);
  let minLane = Infinity;
  let maxLane = -Infinity;
  for (let f = 0; f < 180; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    const l = solver.getPlacement('hs-drafter')!.laneM;
    if (l < minLane) minLane = l;
    if (l > maxLane) maxLane = l;
  }
  assert.ok(
    maxLane - minLane < 0.06,
    `in-the-wheels drafter stays rock-steady at 47.5 km/h over 6s (span=${(maxLane - minLane).toFixed(4)}m)`
  );

  // Smooth cornerSeverity ramp 0.05 -> 0.25 (zero abrupt cliff at 0.06)
  assert.equal(getCornerCalmFactor(0.0), 1);
  assert.equal(getCornerCalmFactor(0.05), 1);
  assert.ok(getCornerCalmFactor(0.06) > 0.98, 'no abrupt cliff at cornerSeverity=0.06');
  assert.ok(getCornerCalmFactor(0.15) > 0.45 && getCornerCalmFactor(0.15) < 0.55, 'smooth midpoint at 0.15');
  assert.equal(getCornerCalmFactor(0.25), 0);
  assert.equal(getCornerCalmFactor(0.6), 0);

  // Visual yaw / front-fork lateral-velocity deadband
  assert.equal(applySteerVelocityDeadband(0), 0);
  assert.equal(applySteerVelocityDeadband(0.12), 0);
  assert.equal(applySteerVelocityDeadband(-0.11), 0);
  const mid = applySteerVelocityDeadband(0.235);
  assert.ok(mid > 0 && mid < 0.235, `smooth ramp in 0.12..0.35 (got ${mid})`);
  assert.equal(Math.sign(applySteerVelocityDeadband(-0.235)), -1, 'preserves negative sign');
  assert.equal(applySteerVelocityDeadband(0.35), 0.35);
  assert.equal(applySteerVelocityDeadband(-0.8), -0.8);
});

test('Calm Overhaul: Pass 3 soft-buffer contact relaxes targetLaneM and ignores <0.12m nudges for calm render', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-pass3-relax',
    name: 'Straight Pass 3 Relax',
    description: 'Flat straight road',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 10, description: '', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const riderA = makeTestRider({
    id: 'soft-a',
    team: 'Team A',
    distance: 2000.0,
    speed: 11.0,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: -0.45, // start outside SOFT_BUFFER (0.70m) so frame 0 sets hasRenderedOnce=true
  });
  const riderB = makeTestRider({
    id: 'soft-b',
    team: 'Team B',
    distance: 2000.0,
    speed: 11.0,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0.45,
  });
  const anchor = makeTestRider({
    id: 'soft-anchor',
    team: 'Team C',
    distance: 2002.2,
    speed: 11.0,
    power: 220,
    targetRole: 'draft',
    pacelinePhase: 'following',
    lane3dM: 0,
  });

  // Prime frame 0 so hasRenderedOnce === true, then step until Pass 2 pulls them into soft-buffer contact
  solver.update([riderA, riderB, anchor], spline, dt, spline.totalDistanceM, false);
  let sawSoftRelax = false;
  for (let f = 0; f < 30; f++) {
    const prevTgtA = solver.getRiderSpatialState('soft-a')!.targetLaneM;
    solver.update([riderA, riderB, anchor], spline, dt, spline.totalDistanceM, false);
    const stA = solver.getRiderSpatialState('soft-a')!;
    if (!stA.hadHardCoreContact && stA.laneM < stA.preSepLaneM - 1e-4) {
      assert.ok(
        stA.targetLaneM < prevTgtA + 1e-4 && stA.targetLaneM <= 0.5 * (prevTgtA + stA.laneM) + 0.02,
        `targetLaneM relaxed halfway toward post-separation laneM (preSep=${stA.preSepLaneM.toFixed(3)}, lane=${stA.laneM.toFixed(3)}, tgt=${stA.targetLaneM.toFixed(3)})`
      );
      assert.ok(
        Math.abs(stA.laneM - stA.preSepLaneM) < 0.12,
        'single-frame soft-buffer nudge stays below 0.12m wasPushedBySep threshold'
      );
      sawSoftRelax = true;
      break;
    }
  }
  assert.equal(sawSoftRelax, true, 'observed soft-buffer separation relaxing targetLaneM with hasRenderedOnce=true');
});

test('Leader -> Protector selection prefers nearest healthy protector in [0.4..6.0m] and human Career domestique in [0.4..5.0m]', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-prot-select',
    name: 'Straight Protector Selection',
    description: 'Flat straight road',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 10, description: '', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;

  const leader = makeTestRider({
    id: 'l1',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    distance: 2000.0,
    speed: 11.5,
    power: 230,
    lane3dM: 0.0,
  });
  const aiProtFar = makeTestRider({
    id: 'ai-prot-far',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2008.5, // 8.5m ahead (same group, outside 6m pocket, previously beat near protector!)
    speed: 11.5,
    power: 260,
    lane3dM: 0.0,
  });
  const aiProtNear = makeTestRider({
    id: 'ai-prot-near',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2004.5, // inside [0.4..6.0m]
    speed: 11.5,
    power: 260,
    lane3dM: 0.2,
  });
  const humanProt = makeTestRider({
    id: 'human-dom',
    isPlayer: true,
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    careerProtectedLeaderId: 'l1',
    activeDomestiqueDsOrderId: 'protect-escort',
    targetRole: 'draft',
    distance: 2003.2, // inside [0.4..5.0m]
    speed: 11.5,
    power: 260,
    lane3dM: -0.2,
  });

  // 1. Both human and AI in pocket -> prefers human Career domestique
  solver.update([leader, aiProtFar, aiProtNear, humanProt], spline, dt, spline.totalDistanceM, false);
  assert.equal(
    solver.getRiderSpatialState('l1')!.protectTargetKey,
    'human-dom',
    'prefers human Career domestique in [0.4..5.0m]'
  );

  // 2. Remove human -> prefers nearest AI protector in [0.4..6.0m] over distant 8.5m protector
  solver.update([leader, aiProtFar, aiProtNear], spline, dt, spline.totalDistanceM, false);
  assert.equal(
    solver.getRiderSpatialState('l1')!.protectTargetKey,
    'ai-prot-near',
    'prefers nearest AI protector in [0.4..6.0m] over distant 8.5m-ahead protector'
  );

  // 3. Only distant same-group protectors available -> falls back to furthest-ahead
  const aiProtVeryFar = makeTestRider({
    id: 'ai-prot-very-far',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2015.0, // bridged via aiProtFar at 2008.5m -> same contiguous group (<10m spacing)
    speed: 11.5,
    power: 260,
    lane3dM: 0.0,
  });
  solver.update([leader, aiProtFar, aiProtVeryFar], spline, dt, spline.totalDistanceM, false);
  assert.equal(
    solver.getRiderSpatialState('l1')!.protectTargetKey,
    'ai-prot-very-far',
    'falls back to furthest-ahead matching protector when none are in [0.4..6.0m]'
  );
});

test('Acyclic Two-Zone Leader-Seeking aligns protector in Zone 1, stops chasing in Zone 2 (zero oscillation), and honors suppression matrix', () => {
  const straightCourse: CourseRoute = {
    id: 'straight-acyclic-escort',
    name: 'Straight Acyclic Escort',
    description: 'Flat straight road',
    totalDistanceKm: 20,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Flat', startKm: 0, endKm: 20, description: '', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' },
    ],
    banners: [],
  };
  const spline = new CourseSpline3D(straightCourse);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 11.5;

  const leader = makeTestRider({
    id: 'escort-l1',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    distance: 3000.0,
    speed,
    power: 230,
    lane3dM: 0.6,
  });
  const leaderWheel = makeTestRider({
    id: 'escort-rival-ahead',
    team: 'Rival',
    distance: 3002.4, // leader starts anchored on this wheel (not on protector)
    speed,
    power: 330,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.6,
  });
  const aiProtector = makeTestRider({
    id: 'escort-ai-dom',
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 3003.4, // in [0.4..5.5m] ahead, misaligned laterally (|0.6 - (-0.8)| = 1.4m > 0.75m) -> Zone 1!
    speed,
    power: 260,
    lane3dM: -0.8,
  });
  const packPuller = makeTestRider({
    id: 'escort-puller',
    team: 'Rival',
    distance: 3006.0,
    speed,
    power: 330,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    lane3dM: 0.5,
  });

  // Pad to >12 riders so the group uses the peloton archetype (direct draft-seeking solver)
  const riders: RiderState[] = [leader, leaderWheel, aiProtector, packPuller];
  for (let i = 0; i < 14; i++) {
    const row = Math.floor(i / 4);
    const col = (i % 4) - 1.5;
    riders.push(
      makeTestRider({
        id: `escort-pack-${i}`,
        team: `Rival P${i}`,
        distance: 2997.0 - row * 2.2,
        speed,
        power: 230,
        targetRole: 'draft',
        pacelinePhase: 'following',
        lane3dM: col * 0.75,
      })
    );
  }
  // Ensure leader anchors on rival wheel first (not on protector) so Zone 1 activates cleanly on misaligned protector
  leader.wheelLockLeaderId = 'escort-rival-ahead';
  solver.update(riders, spline, dt, spline.totalDistanceM, false);
  assert.equal(
    solver.getRiderSpatialState('escort-ai-dom')!.escortSeekActive,
    true,
    'Zone 1 activates when protector is misaligned >0.75m ahead of leader and leader is not anchored on protector'
  );

  // Run 300 frames (10s) and confirm protector enters Zone 2 (escortSeekActive=false) and holds with zero oscillation
  let enteredZone2 = false;
  let lastProtLane = aiProtector.lane3dM;
  let lateOscillation = 0;
  for (let f = 0; f < 300; f++) {
    for (const r of riders) r.distance += speed * dt;
    solver.update(riders, spline, dt, spline.totalDistanceM, false);
    const pSt = solver.getRiderSpatialState('escort-ai-dom')!;
    const lSt = solver.getRiderSpatialState('escort-l1')!;
    if (!pSt.escortSeekActive && (Math.abs(pSt.laneM - lSt.laneM) <= 0.75 || lSt.draftLeaderId === 'escort-ai-dom')) {
      enteredZone2 = true;
    }
    if (f >= 180) {
      lateOscillation = Math.max(lateOscillation, Math.abs(pSt.laneM - lastProtLane));
    }
    lastProtLane = pSt.laneM;
  }
  assert.equal(enteredZone2, true, 'protector entered Zone 2 seated nose-hold cutoff');
  assert.equal(
    solver.getRiderSpatialState('escort-ai-dom')!.escortSeekActive,
    false,
    'Zone 2 disables escort seek so acyclic DAG upstream -> protector -> leader cannot oscillate'
  );
  assert.ok(
    lateOscillation < 0.02,
    `steady zero-oscillation hold over final 4s (maxStep=${lateOscillation.toFixed(4)}m)`
  );

  // Suppression matrix checks for Human Career domestique (peloton-sized group)
  const humanDom = makeTestRider({
    id: 'escort-human',
    isPlayer: true,
    team: 'User Squad',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    careerProtectedLeaderId: 'escort-l1',
    activeDomestiqueDsOrderId: 'protect-escort',
    careerFreeRoleUnlocked: false,
    targetRole: 'draft',
    distance: 2994.0 + 300 * speed * dt, // behind leader, misaligned laterally -> eligible Zone 1
    speed,
    power: 250,
    lane3dM: -1.4,
  });
  leader.lane3dM = 0.6;
  const humanTestRiders = [...riders.filter((r) => r.id !== 'escort-ai-dom'), humanDom];

  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, true, 'human Career domestique seeks leader under protect-escort');

  // Suppressed by Earned Free Role
  humanDom.careerFreeRoleUnlocked = true;
  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, false, 'suppressed when careerFreeRoleUnlocked=true');
  humanDom.careerFreeRoleUnlocked = false;

  // Suppressed by non-escort DS order
  humanDom.activeDomestiqueDsOrderId = 'chase-pull';
  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, false, 'suppressed under non-escort DS order');
  humanDom.activeDomestiqueDsOrderId = 'protect-escort';

  // Suppressed by manual Left/Right steering
  humanDom.playerLaneSide = 'left';
  humanDom.playerLaneSideTimer = 30;
  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, false, 'suppressed during manual steering');
  humanDom.playerLaneSide = null;
  humanDom.playerLaneSideTimer = 0;

  // Suppressed when leader is attacking
  leader.targetRole = 'attack';
  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, false, 'suppressed when leader attacks');
  leader.targetRole = 'draft';

  // Suppressed during active sprint train
  humanDom.sprintTrainStatus = 'IN_TRAIN';
  humanDom.sprintTrainTeam = 'User Squad';
  solver.update(humanTestRiders, spline, dt, spline.totalDistanceM, false);
  assert.equal(solver.getRiderSpatialState('escort-human')!.escortSeekActive, false, 'suppressed during sprint train');
});

test('Pulling riders stay near peloton center on straights instead of road centerline, and carve racing lines in corners', () => {
  const course = buildCornerTestCourse();
  const spline = new CourseSpline3D(course);
  const solver = new PackPositioning3D();
  const dt = 1 / 30;
  const speed = 11.2;

  // 16-rider peloton (2 pulling riders at front + 14 drafting followers shifted right)
  const riders: RiderState[] = [];
  for (let i = 0; i < 16; i++) {
    const isPuller = i < 2;
    const row = Math.floor(i / 2);
    const col = i % 2;
    const startDist = 140 - row * 2.15 - (isPuller ? 0 : 0.25);
    const startLane = isPuller ? 0.0 : 1.55 + (col === 0 ? -0.35 : 0.35);
    riders.push(
      makeTestRider({
        id: `peloton-center-${i}`,
        team: isPuller ? 'Pace Squad' : `Team ${i % 4}`,
        distance: startDist,
        speed,
        power: isPuller ? 310 : 210,
        pacelinePhase: isPuller ? 'pulling' : 'following',
        lane3dM: startLane,
      })
    );
  }

  // Step 4 seconds along the straight section (140m -> ~185m, well before the 450m corner)
  for (let f = 0; f < 120; f++) {
    for (const r of riders) {
      r.distance += speed * dt;
    }
    solver.update(riders, spline, dt, spline.totalDistanceM);
  }

  let followerLaneSum = 0;
  let followerCount = 0;
  for (let i = 2; i < riders.length; i++) {
    followerLaneSum += solver.getPlacement(riders[i].id)!.laneM;
    followerCount++;
  }
  const followerMeanLane = followerLaneSum / followerCount;
  const puller0Lane = solver.getPlacement(riders[0].id)!.laneM;
  const puller1Lane = solver.getPlacement(riders[1].id)!.laneM;
  const pullerMeanLane = 0.5 * (puller0Lane + puller1Lane);

  assert.ok(
    followerMeanLane > 0.6,
    `peloton followers remain shifted right on straight (mean=${followerMeanLane.toFixed(2)}m)`
  );
  assert.ok(
    pullerMeanLane > 0.5 && Math.abs(pullerMeanLane - followerMeanLane) < 0.75,
    `pulling riders stay aligned with peloton center instead of road centerline (puller=${pullerMeanLane.toFixed(2)}m, pack=${followerMeanLane.toFixed(2)}m)`
  );

  // Locate peak left turn curvature on the same course and confirm pullers still carve left racing line
  let leftPeakCurv = 0;
  let leftApexDist = 0;
  const frame = createRoadFrame3D();
  for (let d = 500; d < spline.totalDistanceM - 50; d += 5) {
    spline.sampleRoadFrame(d, 0, frame);
    if (frame.curvature < leftPeakCurv) {
      leftPeakCurv = frame.curvature;
      leftApexDist = d;
    }
  }
  assert.ok(leftPeakCurv < -0.008, `found strong left turn (${leftPeakCurv.toFixed(4)})`);

  for (let i = 0; i < riders.length; i++) {
    const row = Math.floor(i / 2);
    riders[i].distance = leftApexDist - 8 - row * 2.15;
    riders[i].speed = 13.5;
  }
  for (let f = 0; f < 45; f++) {
    solver.update(riders, spline, dt, spline.totalDistanceM);
  }
  const leftPullerSt = solver.getRiderSpatialState(riders[0].id)!;
  const leftPullerLane = solver.getPlacement(riders[0].id)!.laneM;
  assert.ok(
    leftPullerSt.apexLineM < -0.5 && leftPullerLane < -0.35,
    `pulling rider still carves left racing line in corner (apex=${leftPullerSt.apexLineM.toFixed(2)}m, lane=${leftPullerLane.toFixed(2)}m)`
  );
});
