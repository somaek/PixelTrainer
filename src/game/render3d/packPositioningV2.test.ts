/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { CourseRoute, PelotonGroup, RiderState } from '../types.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import { PackPositioningV2 } from './packPositioningV2.ts';
import { ROAD_USABLE_HALF_WIDTH_M } from './packPositioning3d.ts';
import { PACK_TUNING } from '../packTuningConfig.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  applyBlockedPowerGovernor,
  partitionPelotonGroups,
  updateAllRidersDraft,
  updateGroupPacelines,
} from '../drafting.ts';
import { stepAiPowerRamp, updateAiRiderDecisions } from '../ai.ts';
import { stepPhysics } from '../physics.ts';
import { getActiveRoute, setActiveRoute } from '../track.ts';

const M_PER_DEG_LAT = 111194.9;

function makeRider(id: string, distance: number, lane3dM: number, speed: number): RiderState {
  return {
    id,
    name: id,
    team: 'TEAM',
    teamColor: '#38bdf8',
    isPlayer: id === 'player',
    distance,
    lane3dM,
    dist3dM: distance,
    speed,
    power: 280,
    targetPower: 280,
    desiredPowerWatts: 280,
    unclampedPowerWatts: 280,
    criticalPower: 300,
    maxSprintPower: 1000,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
    draftBenefit: 0,
    posture: 'hoods',
    targetRole: 'draft',
    currentGradient: 0,
    currentCrr: 0.004,
    isBonked: false,
    hasFinished: false,
    raceMode: 'team',
    teamRole: 'domestique',
  } as unknown as RiderState;
}

function makeCourseFromXY(
  id: string,
  points: ReadonlyArray<{ x: number; z: number; ele?: number }>
): CourseRoute {
  const baseLat = 45.0;
  const baseLon = 6.0;
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((baseLat * Math.PI) / 180);
  let dist = 0;
  const gpxTrackPoints = points.map((p, i) => {
    if (i > 0) {
      dist += Math.hypot(p.x - points[i - 1].x, p.z - points[i - 1].z);
    }
    return {
      lat: baseLat + p.z / M_PER_DEG_LAT,
      lon: baseLon + p.x / mPerDegLon,
      ele: p.ele ?? 500,
      cumulativeDistanceMeters: dist,
    };
  });
  const totalKm = Math.max(0.5, dist / 1000);
  return {
    id,
    name: id,
    description: id,
    totalDistanceKm: totalKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    theme: 'alpine',
    sectors: [
      {
        id: 's1',
        name: 'Tarmac',
        startKm: 0,
        endKm: totalKm,
        description: 'Tarmac',
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'tarmac',
        terrainStyle: 'steady',
      },
    ],
    banners: [],
    gpxTrackPoints,
  };
}

function makeWigglyAndBendCourse(): CourseRoute {
  const pts: Array<{ x: number; z: number }> = [];
  // Gentle wiggly straight (|kappa| < 0.004) for 360m
  for (let d = 0; d <= 360; d += 12) {
    pts.push({ x: Math.sin(d * 0.02) * 1.2, z: d });
  }
  // 90-degree right bend (R = 55m, kappa ~ 0.018)
  const x0 = pts[pts.length - 1].x;
  const z0 = pts[pts.length - 1].z;
  const r = 55;
  for (let i = 1; i <= 20; i++) {
    const theta = (i / 20) * (Math.PI / 2);
    pts.push({ x: x0 + r * (1 - Math.cos(theta)), z: z0 + r * Math.sin(theta) });
  }
  // Straight exit 260m
  const x1 = pts[pts.length - 1].x;
  const z1 = pts[pts.length - 1].z;
  for (let d = 12; d <= 260; d += 12) {
    pts.push({ x: x1 + d, z: z1 });
  }
  return makeCourseFromXY('v2-wiggly-bend', pts);
}

function makeStraightCourse(): CourseRoute {
  const pts: Array<{ x: number; z: number }> = [];
  for (let d = 0; d <= 800; d += 20) {
    pts.push({ x: 0, z: d });
  }
  return makeCourseFromXY('v2-straight', pts);
}

test('V2 tracks blended racing ribbon (<0.20m) with 0 teleports/snaps on wiggly straight and 90° bend', () => {
  const course = makeWigglyAndBendCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 12.0;

  const leader = makeRider('leader', 20, 0, speed);
  const followers = [
    makeRider('f1', 17.5, -1.0, speed),
    makeRider('f2', 17.5, 1.0, speed),
    makeRider('f3', 15.0, -0.5, speed),
    makeRider('f4', 15.0, 0.8, speed),
  ];
  const riders = [leader, ...followers];

  // Prime first frame
  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  const histLen = 25;
  const laneRing = new Float64Array(histLen);
  const curvRing = new Float64Array(histLen);
  let histCount = 0;
  let maxLeaderErrM = 0;
  let teleports = 0;
  let snaps = 0;

  const totalTicks = Math.round(45 / dt);
  for (let t = 1; t <= totalTicks; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    const st = solver.getRiderSpatialState('leader')!;
    assert.equal(st.idealLineOffsetM, st.idealLineOffsetNowM, 'idealLineOffsetM must equal idealLineOffsetNowM');
    assert.equal(st.visualDistM, st.smoothBaseDistM, 'no fake longitudinal corner stretching');
    assert.ok(Number.isFinite(st.renderLaneM) && Number.isFinite(st.latAccelMps2), 'finite outputs');

    const err = Math.abs(st.renderLaneM - st.idealLineOffsetM);
    // Measure steady tracking after initial 1.5s spawn settling from lane=0
    if (t > 90 && err > maxLeaderErrM) {
      maxLeaderErrM = err;
    }

    const slot = t % histLen;
    laneRing[slot] = st.renderLaneM;
    curvRing[slot] = Math.abs(st.localRoadCurvRadPerM);
    histCount++;

    if (Math.abs(st.localRoadCurvRadPerM) < 0.004) {
      if (Math.abs(st.renderLaneM - st.prevRenderLaneM) > 0.08) teleports++;
      const lb = Math.min(histCount - 1, 24);
      for (let k = 1; k <= lb; k++) {
        const pastIdx = (t - k + histLen) % histLen;
        if (curvRing[pastIdx] >= 0.004) break;
        if (Math.abs(st.renderLaneM - laneRing[pastIdx]) >= 0.80) {
          snaps++;
          break;
        }
      }
    }
  }

  assert.ok(maxLeaderErrM < 0.20, `expected leader tracking error < 0.20m, got ${maxLeaderErrM.toFixed(3)}m`);
  assert.equal(teleports, 0, `expected 0 straight teleports, got ${teleports}`);
  assert.equal(snaps, 0, `expected 0 straight snaps, got ${snaps}`);
});

test('V2 zero-bounce inelastic contact settles cleanly at softBufferLat without rippling to neighbor', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.0;

  // Two overlapping riders side-by-side plus a safe bystander outside
  const a = makeRider('a', 100, -0.18, speed);
  const b = makeRider('b', 100, 0.18, speed);
  const c = makeRider('c', 100, 1.65, speed);
  const riders = [a, b, c];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  const cInit = solver.getRiderSpatialState('c')!.renderLaneM;

  let maxSepM = 0;
  let maxCDriftM = 0;
  const softLat = PACK_TUNING.softBufferLatM;

  for (let t = 1; t <= 120; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    const sa = solver.getRiderSpatialState('a')!;
    const sb = solver.getRiderSpatialState('b')!;
    const sc = solver.getRiderSpatialState('c')!;
    const sep = Math.abs(sb.renderLaneM - sa.renderLaneM);
    if (sep > maxSepM) maxSepM = sep;
    const cDrift = Math.abs(sc.renderLaneM - cInit);
    if (cDrift > maxCDriftM) maxCDriftM = cDrift;
  }

  const saFinal = solver.getRiderSpatialState('a')!;
  const sbFinal = solver.getRiderSpatialState('b')!;
  const finalSep = Math.abs(sbFinal.renderLaneM - saFinal.renderLaneM);

  assert.ok(finalSep >= softLat - 0.05, `expected settled sep >= ${softLat - 0.05}m, got ${finalSep.toFixed(3)}m`);
  assert.ok(
    maxSepM <= finalSep + 0.08,
    `expected zero rebound overshoot (maxSep=${maxSepM.toFixed(3)}m vs final=${finalSep.toFixed(3)}m)`
  );
  assert.ok(maxCDriftM < 0.05, `expected bystander C unaffected (<0.05m drift), got ${maxCDriftM.toFixed(3)}m`);
});

test('V2 keeps pack strictly inside [minLaneM, maxLaneM] through a road narrowing', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.5;

  const sampleHalfWidth = (dM: number): number => {
    if (dM < 180) return ROAD_USABLE_HALF_WIDTH_M;
    if (dM > 260) return 1.45;
    const u = (dM - 180) / 80;
    return ROAD_USABLE_HALF_WIDTH_M + (1.45 - ROAD_USABLE_HALF_WIDTH_M) * u;
  };

  const riders: RiderState[] = [];
  const lanes = [-2.6, -1.6, -0.6, 0.6, 1.6, 2.6];
  for (let i = 0; i < lanes.length; i++) {
    riders.push(makeRider(`r${i}`, 120 - (i % 2) * 2.2, lanes[i], speed));
  }

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, sampleHalfWidth, 0, course);
  let sawNarrowTag = false;
  let sawZipperEase = false;

  for (let t = 1; t <= 1200; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, sampleHalfWidth, 0, course);

    for (const r of riders) {
      const st = solver.getRiderSpatialState(r.id)!;
      assert.ok(
        st.renderLaneM >= st.minLaneM - 1e-6 && st.renderLaneM <= st.maxLaneM + 1e-6,
        `rider ${r.id} out of bounds at d=${r.distance.toFixed(1)}m: lane=${st.renderLaneM.toFixed(3)} not in [${st.minLaneM.toFixed(3)}, ${st.maxLaneM.toFixed(3)}]`
      );
      if (st.reasonTag === 'NARROW') sawNarrowTag = true;
      if (st.zipperMergeEaseMps > 0) sawZipperEase = true;
    }
  }

  assert.equal(sawNarrowTag, true, 'expected NARROW reasonTag during pinch approach');
  assert.equal(sawZipperEase, true, 'expected positive zipperMergeEaseMps when outside upcoming safe width');
});

function makeChicaneCourse(): CourseRoute {
  const pts: Array<{ x: number; z: number }> = [];
  // Straight lead-in 240m
  for (let d = 0; d <= 240; d += 4) {
    pts.push({ x: 0, z: d });
  }
  const r = 25;
  const maxTheta = (65 * Math.PI) / 180;
  // Right bend (R = 25m)
  const z0 = 240;
  for (let i = 1; i <= 10; i++) {
    const th = (i / 10) * maxTheta;
    pts.push({ x: r * (1 - Math.cos(th)), z: z0 + r * Math.sin(th) });
  }
  // Short 4m inflection straight so S-bend inflection is clean
  const endR = pts[pts.length - 1];
  const tx = Math.sin(maxTheta);
  const tz = Math.cos(maxTheta);
  pts.push({ x: endR.x + tx * 4, z: endR.z + tz * 4 });
  // Left bend (R = 25m) back to +Z heading
  const infPt = pts[pts.length - 1];
  const cx = infPt.x - r * Math.cos(maxTheta);
  const cz = infPt.z + r * Math.sin(maxTheta);
  for (let i = 1; i <= 10; i++) {
    const phi = maxTheta * (1 - i / 10);
    pts.push({ x: cx + r * Math.cos(phi), z: cz - r * Math.sin(phi) });
  }
  // Straight exit 240m
  const exitPt = pts[pts.length - 1];
  for (let d = 4; d <= 240; d += 4) {
    pts.push({ x: exitPt.x, z: exitPt.z + d });
  }
  const course = makeCourseFromXY('v2-tight-chicane', pts);
  course.sectors[0].roadType = 'sterrato'; // ~2.95m LUT half-width inside 6m usable road (±3.0m)
  return course;
}

test('V2 tracks dFast with <0.10m peak error at 48 km/h through tight R=25m chicane (0 edge violations, 0 ribbon snaps)', () => {
  const course = makeChicaneCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 13.3; // 48 km/h
  const halfWidthM = 3.0; // 6 m road

  const solo = makeRider('solo', 40, 0, speed);
  const riders = [solo];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => halfWidthM, 0, course);

  let maxTrackErrM = 0;
  let edgeViolations = 0;
  let ribbonSnaps = 0;
  let prevU = solver.getRiderSpatialState('solo')!.renderLaneM - solver.getRiderSpatialState('solo')!.idealLineOffsetM;

  const totalTicks = Math.round(35 / dt);
  for (let t = 1; t <= totalTicks; t++) {
    solo.distance += speed * dt;
    if (solo.distance > courseLenM - 20) break;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => halfWidthM, 0, course);

    const st = solver.getRiderSpatialState('solo')!;
    const u = st.renderLaneM - st.idealLineOffsetM;
    const err = Math.abs(u);
    if (t > 30 && err > maxTrackErrM) {
      maxTrackErrM = err;
    }
    if (st.renderLaneM < st.minLaneM - 1e-6 || st.renderLaneM > st.maxLaneM + 1e-6) {
      edgeViolations++;
    }
    if (Math.abs(u - prevU) > 0.065 + 1e-6) {
      ribbonSnaps++;
    }
    prevU = u;
  }

  assert.ok(maxTrackErrM < 0.10, `expected chicane peak tracking error < 0.10m, got ${maxTrackErrM.toFixed(4)}m`);
  assert.equal(edgeViolations, 0, `expected 0 road-edge violations, got ${edgeViolations}`);
  assert.equal(ribbonSnaps, 0, `expected 0 ribbon-relative snaps, got ${ribbonSnaps}`);
});

test('V2 enforces 1-to-1 exclusive draft wheel tree and curved-ribbon follower projection', () => {
  // Part A: Exclusive 1-to-1 wheel ownership on straight road
  const straight = makeStraightCourse();
  const straightSpline = new CourseSpline3D(straight, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const straightLenM = straight.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.5;

  const r0 = makeRider('r0', 100, 0, speed);
  const r1 = makeRider('r1', 97.7, 0.25, speed);
  const r2 = makeRider('r2', 97.4, -0.25, speed);
  const r3 = makeRider('r3', 95.3, 0.1, speed);
  const pack = [r0, r1, r2, r3];

  solver.update(pack, straightSpline, 0, straightLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, straight);
  for (let t = 1; t <= 120; t++) {
    for (const r of pack) r.distance += r.speed * dt;
    solver.update(pack, straightSpline, dt, straightLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, straight);

    const claimed = new Set<string>();
    for (const r of pack) {
      const dl = solver.getRiderSpatialState(r.id)!.draftLeaderId;
      if (dl !== null) {
        assert.equal(claimed.has(dl), false, `duplicate draftLeaderId ${dl} claimed by multiple followers at t=${t}`);
        claimed.add(dl);
      }
    }
  }

  assert.equal(solver.getRiderSpatialState('r1')!.draftLeaderId, 'r0', 'r1 should lock onto front puller r0');
  assert.notEqual(solver.getRiderSpatialState('r2')!.draftLeaderId, 'r0', 'r2 must not share r0 wheel with r1');
  assert.equal(solver.getRiderSpatialState('r3')!.draftLeaderId, 'r1', 'r3 should claim r1 downstream wheel');

  // Part B: Curved-ribbon projection (follower tracks leader u around R=55m bend)
  const bendCourse = makeWigglyAndBendCourse();
  const bendSpline = new CourseSpline3D(bendCourse, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const bendSolver = new PackPositioningV2();
  const bendLenM = bendCourse.totalDistanceKm * 1000;

  const leader = makeRider('lead', 280, 0, 12.0);
  const follower = makeRider('fol', 277.6, 0.35, 12.0);
  const pair = [leader, follower];
  bendSolver.update(pair, bendSpline, 0, bendLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, bendCourse);

  let maxRibbonDeltaM = 0;
  let maxIdealOffsetSeenM = 0;
  let checkedInBend = false;
  for (let t = 1; t <= 720; t++) {
    for (const r of pair) r.distance += r.speed * dt;
    bendSolver.update(pair, bendSpline, dt, bendLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, bendCourse);
    const sl = bendSolver.getRiderSpatialState('lead')!;
    const sf = bendSolver.getRiderSpatialState('fol')!;
    maxIdealOffsetSeenM = Math.max(maxIdealOffsetSeenM, Math.abs(sl.idealLineOffsetM));
    if (leader.distance > 375 && Math.abs(sl.idealLineOffsetM) > 1.0) {
      checkedInBend = true;
      assert.equal(sf.draftLeaderId, 'lead', 'follower should hold leader wheel through bend');
      const uLead = sl.renderLaneM - sl.idealLineOffsetM;
      const uFol = sf.renderLaneM - sf.idealLineOffsetM;
      maxRibbonDeltaM = Math.max(maxRibbonDeltaM, Math.abs(uFol - uLead));
    }
  }

  assert.equal(checkedInBend, true, `expected bend section with |idealOff|>1.0m, peak=${maxIdealOffsetSeenM.toFixed(2)}m`);
  assert.ok(maxRibbonDeltaM < 0.15, `follower should track leader u in curve (<0.15m), got ${maxRibbonDeltaM.toFixed(3)}m`);
});

test('V2 parts converging pack peers smoothly with max single-tick |Δu| <= 0.035 m and zero rebound', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.0;

  // Front puller sets ribbon, two peers overlap closely on entry and must glide apart smoothly
  const puller = makeRider('puller', 120, 0, speed);
  const a = makeRider('a', 117.6, -0.14, speed);
  const b = makeRider('b', 117.5, 0.14, speed);
  const c = makeRider('c', 115.2, -0.05, speed);
  const riders = [puller, a, b, c];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  const prevU = new Map<string, number>();
  for (const r of riders) {
    const st = solver.getRiderSpatialState(r.id)!;
    prevU.set(r.id, st.renderLaneM - st.idealLineOffsetM);
  }

  let maxDeltaU = 0;
  let maxSepAB = 0;
  let finalSepAB = 0;
  for (let t = 1; t <= 180; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    for (const r of riders) {
      const st = solver.getRiderSpatialState(r.id)!;
      const u = st.renderLaneM - st.idealLineOffsetM;
      const dU = Math.abs(u - prevU.get(r.id)!);
      if (dU > maxDeltaU) maxDeltaU = dU;
      prevU.set(r.id, u);
      assert.ok(st.renderLaneM >= st.minLaneM - 1e-6 && st.renderLaneM <= st.maxLaneM + 1e-6, 'inside road bounds');
    }

    const sa = solver.getRiderSpatialState('a')!;
    const sb = solver.getRiderSpatialState('b')!;
    finalSepAB = Math.abs(sb.renderLaneM - sa.renderLaneM);
    if (finalSepAB > maxSepAB) maxSepAB = finalSepAB;
  }

  assert.ok(maxDeltaU <= 0.035 + 1e-6, `expected max single-tick |Δu| <= 0.035m, got ${maxDeltaU.toFixed(4)}m`);
  assert.ok(finalSepAB >= PACK_TUNING.softBufferLatM - 0.06, `expected clean parting sep, got ${finalSepAB.toFixed(3)}m`);
  assert.ok(maxSepAB <= finalSepAB + 0.06, `expected zero outward rebound (max=${maxSepAB.toFixed(3)}m vs final=${finalSepAB.toFixed(3)}m)`);
});

test('V2 executes one-sided +1.5 m/s overtake cleanly with zero passSide flipping', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;

  const slower = makeRider('slower', 60, 0, 10.0);
  const fast = makeRider('fast', 56.5, 0.05, 11.5);
  const riders = [slower, fast];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let committedSide = 0;
  let sideFlips = 0;
  let sawPass = false;
  let minBeamGapM = Infinity;

  for (let t = 1; t <= 420; t++) {
    slower.distance += slower.speed * dt;
    fast.distance += fast.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    const stFast = solver.getRiderSpatialState('fast')!;
    const stSlow = solver.getRiderSpatialState('slower')!;

    if (stFast.passTargetId === 'slower') {
      sawPass = true;
      assert.ok(stFast.passSide === -1 || stFast.passSide === 1, `expected non-zero passSide, got ${stFast.passSide}`);
      if (committedSide === 0) {
        committedSide = stFast.passSide;
      } else if (stFast.passSide !== committedSide) {
        sideFlips++;
      }
    }

    if (Math.abs(fast.distance - slower.distance) < 0.8) {
      const latGap = Math.abs(stFast.renderLaneM - stSlow.renderLaneM);
      if (latGap < minBeamGapM) minBeamGapM = latGap;
    }
  }

  const finalFast = solver.getRiderSpatialState('fast')!;
  assert.equal(sawPass, true, 'expected fast rider to initiate PASS target on slower blocker');
  assert.equal(sideFlips, 0, `expected zero passSide flips during overtake, got ${sideFlips}`);
  assert.ok(fast.distance > slower.distance + 2.0, 'expected fast rider to clear well ahead of slower rider');
  assert.ok(minBeamGapM >= 0.65, `expected safe lateral passing gap >= 0.65m, got ${minBeamGapM.toFixed(3)}m`);
  assert.equal(finalFast.passTargetId, null, 'expected passTargetId to clear after passing +1.5m ahead');
});

test('V2 manual player steering left then right is smooth and monotonic with zero sign reversals', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.5;

  const front = makeRider('front', 100, 0, speed);
  const player = makeRider('player', 97.6, 0, speed);
  const riders = [front, player];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  // Command Left
  player.playerLaneSide = 'left';
  player.playerLaneSideTimer = 15;
  let leftReversals = 0;
  let prevLane = solver.getRiderSpatialState('player')!.renderLaneM;
  let sawLeftMovement = false;
  for (let t = 1; t <= 120; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = solver.getRiderSpatialState('player')!;
    assert.equal(st.reasonTag, 'MANUAL');
    const dl = st.renderLaneM - prevLane;
    if (dl < -0.002) sawLeftMovement = true;
    if (dl > 0.003) leftReversals++;
    prevLane = st.renderLaneM;
  }
  const leftEndLane = prevLane;

  // Command Right
  player.playerLaneSide = 'right';
  player.playerLaneSideTimer = 15;
  let rightReversals = 0;
  let sawRightMovement = false;
  let settlesCleanly = true;
  for (let t = 1; t <= 220; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = solver.getRiderSpatialState('player')!;
    assert.equal(st.reasonTag, 'MANUAL');
    const dl = st.renderLaneM - prevLane;
    if (dl > 0.002) sawRightMovement = true;
    if (dl < -0.003) rightReversals++;
    if (t > 195 && Math.abs(st.renderLaneVelMps) > 0.15) settlesCleanly = false;
    prevLane = st.renderLaneM;
  }

  assert.equal(sawLeftMovement, true, 'expected left manual command to move left');
  assert.ok(leftEndLane < -1.0, `expected left lane < -1.0m, got ${leftEndLane.toFixed(3)}m`);
  assert.equal(leftReversals, 0, `expected zero sign reversals steering left, got ${leftReversals}`);
  assert.equal(sawRightMovement, true, 'expected right manual command to move right');
  assert.ok(prevLane > 1.0, `expected right lane > 1.0m, got ${prevLane.toFixed(3)}m`);
  assert.equal(rightReversals, 0, `expected zero sign reversals steering right, got ${rightReversals}`);
  assert.equal(settlesCleanly, true, 'expected velocity to settle smoothly after steering completes');
});

test('V2 boxed-in player escapes and climb move-up carves into open flank instead of stalling in wake', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 7.0;

  // Boxed-in human player surrounded ahead and on right flank, left channel open
  const blocker = makeRider('blk', 102.0, 0.0, speed);
  const rightPeer = makeRider('rpeer', 100.3, 0.80, speed);
  const leftPeer = makeRider('lpeer', 100.5, -0.78, speed);
  const player = makeRider('player', 100.0, 0.0, speed);
  player.isBoxedIn = true;
  player.desiredPowerWatts = 380;
  player.power = 310;
  player.isTrainerControlled = true;

  const pack = [blocker, rightPeer, leftPeer, player];
  solver.update(pack, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let sawBoxEsc = false;
  for (let t = 1; t <= 90; t++) {
    for (const r of pack) r.distance += r.speed * dt;
    solver.update(pack, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = solver.getRiderSpatialState('player')!;
    if (st.reasonTag === 'BOX_ESC') sawBoxEsc = true;
  }
  const escapedLane = solver.getRiderSpatialState('player')!.renderLaneM;
  assert.equal(sawBoxEsc, true, 'expected boxed-in surging player to trigger BOX_ESC');
  assert.ok(Math.abs(escapedLane) >= 0.85, `expected player to carve out to open flank (>=0.85m), got ${escapedLane.toFixed(3)}m`);

  // Climb move-up rider carves cleanly into open channel around packed column
  const climbSolver = new PackPositioningV2();
  const c0 = makeRider('c0', 105.0, 0.2, 5.5);
  const c1 = makeRider('c1', 102.8, 0.25, 5.5);
  const c2 = makeRider('c2', 100.6, 0.3, 5.5);
  const mover = makeRider('mover', 98.2, 0.2, 6.2);
  mover.isMovingUp = true;
  const climbPack = [c0, c1, c2, mover];
  climbSolver.update(climbPack, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let sawMoveUpOrPass = false;
  for (let t = 1; t <= 120; t++) {
    for (const r of climbPack) r.distance += r.speed * dt;
    climbSolver.update(climbPack, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = climbSolver.getRiderSpatialState('mover')!;
    if (st.reasonTag === 'MOVE_UP' || st.reasonTag === 'PASS') sawMoveUpOrPass = true;
  }
  const moverSt = climbSolver.getRiderSpatialState('mover')!;
  assert.equal(sawMoveUpOrPass, true, 'expected climb mover to use MOVE_UP or PASS');
  assert.ok(Math.abs(moverSt.renderLaneM - 0.25) >= 0.70, `expected mover to carve clear of blocked column, lane=${moverSt.renderLaneM.toFixed(3)}m`);
});

test('V2 tight nose-to-tail drafter at 1.80m center gap gets zero sideways Stage 3 kicks and zero oscillation', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 12.0;

  const leader = makeRider('lead', 100.0, 0, speed);
  const drafter = makeRider('draft', 98.2, 0.0, speed); // 1.80m center-to-center = 0.10m tire gap
  const riders = [leader, drafter];

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let maxAbsLaneM = 0;
  let maxAbsVelMps = 0;
  let contactCount = 0;
  for (let t = 1; t <= 240; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = solver.getRiderSpatialState('draft')!;
    if (t >= 20) {
      assert.equal(st.draftLeaderId, 'lead', 'tight drafter at 1.80m must hold leader wheel after smooth bumper relief');
    }
    maxAbsLaneM = Math.max(maxAbsLaneM, Math.abs(st.renderLaneM));
    maxAbsVelMps = Math.max(maxAbsVelMps, Math.abs(st.renderLaneVelMps));
    if (st.hadHardCoreContact || st.hadTightSoftContact) contactCount++;
  }

  const finalLead = solver.getRiderSpatialState('lead')!;
  const finalDraft = solver.getRiderSpatialState('draft')!;
  assert.ok(finalLead.visualDistM - finalDraft.visualDistM >= 1.95, `expected smooth bumper relief to open visual gap >= 1.95m, got ${(finalLead.visualDistM - finalDraft.visualDistM).toFixed(3)}m`);
  assert.equal(contactCount, 0, `expected zero Stage 3 lateral contact kicks on 1.80m drafter, got ${contactCount}`);
  assert.ok(maxAbsLaneM < 0.01, `expected zero sideways drift (<0.01m), got ${maxAbsLaneM.toFixed(4)}m`);
  assert.ok(maxAbsVelMps < 0.01, `expected zero lateral oscillation (<0.01m/s), got ${maxAbsVelMps.toFixed(4)}m`);
});

test('V2 climb power-punch breakout releases isWheelLocked player into open lane within < 1.0s', () => {
  const course = makeStraightCourse();
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;

  const front = makeRider('blk0', 102.5, 0.0, 6.0);
  const ahead2 = makeRider('blk1', 105.0, 0.05, 6.0);
  const abreastR = makeRider('abrR', 100.2, 0.95, 6.0);
  const player = makeRider('player', 100.0, 0.0, 6.0);
  player.isTrainerControlled = true;
  player.currentGradient = 0.07;
  player.isWheelLocked3D = true;
  player.wheelLockLeaderId = 'blk0';
  player.isBlockedPowerGoverned = true;
  player.power = 260;
  player.desiredPowerWatts = 320; // >= power + 40 punch
  player.targetPower = 320;
  player.isMovingUp = false;

  const riders = [ahead2, front, abreastR, player];
  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let breakoutTimeSec = Infinity;
  let sawActiveTag = false;
  for (let t = 1; t <= 90; t++) {
    for (const r of riders) r.distance += r.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
    const st = solver.getRiderSpatialState('player')!;
    assert.equal(st.hasPlayerSurgeIntent, true, 'power punch must activate hasPlayerSurgeIntent');
    if (st.reasonTag === 'MOVE_UP' || st.reasonTag === 'PASS') sawActiveTag = true;
    if (Math.abs(st.renderLaneM - front.lane3dM!) >= 0.70 && breakoutTimeSec === Infinity) {
      breakoutTimeSec = t * dt;
    }
  }

  const finalPlayer = solver.getRiderSpatialState('player')!;
  assert.equal(sawActiveTag, true, 'surging player must exit passive DRAFT into MOVE_UP or PASS');
  assert.ok(breakoutTimeSec < 1.0, `expected breakout into open lane within < 1.0s, got ${breakoutTimeSec.toFixed(3)}s (final lane=${finalPlayer.renderLaneM.toFixed(3)}m)`);
  assert.ok(finalPlayer.renderLaneM < -0.85, `expected player to pick open left lane away from abreast right rider, got ${finalPlayer.renderLaneM.toFixed(3)}m`);
});

test('V2 corner manual Left steering on +2.2m right apex moves player onto left half of road (renderLaneM < -0.5m)', () => {
  const course = makeStraightCourse();
  const baseSpline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  // Wrap spline to hold a steady right-hand apex with idealOff = +2.2 m
  const rightApexSpline = Object.create(baseSpline) as CourseSpline3D;
  rightApexSpline.sampleRacingLineGuidance = (_d, _s, _h, out) => {
    const g = out ?? { blendLambda: 1, cornerCompression: 0.6, isSCurveLinked: false };
    g.blendLambda = 1; g.cornerCompression = 0.6; g.isSCurveLinked = false;
    return g;
  };
  rightApexSpline.sampleBlendedRacingOffset = () => 2.2;
  rightApexSpline.sampleBlendedRacingCurvature = () => 0.025;
  rightApexSpline.sampleRoadCurvature = () => 0.025;

  const solver = new PackPositioningV2();
  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 11.5;

  const player = makeRider('player', 100.0, 2.2, speed);
  player.playerLaneSide = 'left';
  player.playerLaneSideTimer = 15;
  const riders = [player];

  solver.update(riders, rightApexSpline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  for (let t = 1; t <= 180; t++) {
    player.distance += player.speed * dt;
    solver.update(riders, rightApexSpline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  }

  const st = solver.getRiderSpatialState('player')!;
  assert.equal(st.reasonTag, 'MANUAL');
  assert.ok(Math.abs(st.idealLineOffsetM - 2.2) < 1e-6, 'expected +2.2m right apex ideal offset');
  assert.ok(st.renderLaneM < -0.5, `expected Left steering on +2.2m right apex to reach left half of road (<-0.5m), got ${st.renderLaneM.toFixed(3)}m`);
});

test('V2 working RACE_PACELINE and RACE_CHAINGANG carve idealLineOffsetM (-2.5m) and leave tail_pocket to draft tree', () => {
  const course = makeStraightCourse();
  const baseSpline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  const leftApexSpline = Object.create(baseSpline) as CourseSpline3D;
  leftApexSpline.sampleRacingLineGuidance = (_d, _s, _h, out) => {
    const g = out ?? { blendLambda: 1, cornerCompression: 0.7, isSCurveLinked: false };
    g.blendLambda = 1; g.cornerCompression = 0.7; g.isSCurveLinked = false;
    return g;
  };
  leftApexSpline.sampleBlendedRacingOffset = () => -2.5;
  leftApexSpline.sampleBlendedRacingCurvature = () => -0.025;
  leftApexSpline.sampleRoadCurvature = () => -0.025;

  const courseLenM = course.totalDistanceKm * 1000;
  const dt = 1 / 60;
  const speed = 12.0;

  // Part A: Working RACE_PACELINE + tail_pocket rider
  const paceSolver = new PackPositioningV2();
  const paceLead = makeRider('pace-lead', 100.0, -2.5, speed);
  paceLead.raceFormationMode = 'RACE_PACELINE';
  paceLead.raceFormationBucket = 'working';
  paceLead.raceFormationPhase = 'pulling';
  paceLead.raceFormationLaneOffsetM = 0;

  const paceFol = makeRider('pace-fol', 97.6, -2.5, speed);
  paceFol.raceFormationMode = 'RACE_PACELINE';
  paceFol.raceFormationBucket = 'working';
  paceFol.raceFormationPhase = 'drafting';
  paceFol.raceFormationFollowRiderId = 'pace-lead';
  paceFol.raceFormationLaneOffsetM = 0;

  const tailPocket = makeRider('tail-pocket', 95.2, -2.5, speed);
  tailPocket.raceFormationMode = 'RACE_PACELINE';
  tailPocket.raceFormationBucket = 'tail_pocket';
  tailPocket.raceFormationPhase = 'drafting';
  tailPocket.raceFormationLaneOffsetM = 2.0; // would pull away from apex if Priority 4A hijacked it

  const paceRiders = [paceLead, paceFol, tailPocket];
  paceSolver.update(paceRiders, leftApexSpline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  for (let t = 1; t <= 120; t++) {
    for (const r of paceRiders) r.distance += r.speed * dt;
    paceSolver.update(paceRiders, leftApexSpline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  }

  const pLeadSt = paceSolver.getRiderSpatialState('pace-lead')!;
  const pFolSt = paceSolver.getRiderSpatialState('pace-fol')!;
  const tailSt = paceSolver.getRiderSpatialState('tail-pocket')!;
  assert.equal(pLeadSt.reasonTag, 'PACELINE');
  assert.ok(Math.abs(pLeadSt.targetLaneM - -2.5) < 0.05, `RACE_PACELINE puller must target idealLineOffsetM (-2.5m), got ${pLeadSt.targetLaneM.toFixed(3)}m`);
  assert.ok(Math.abs(pLeadSt.renderLaneM - -2.5) < 0.15, `RACE_PACELINE puller must track -2.5m apex, got ${pLeadSt.renderLaneM.toFixed(3)}m`);
  assert.equal(pFolSt.reasonTag, 'PACELINE');
  assert.equal(pFolSt.draftLeaderId, 'pace-lead');
  assert.ok(Math.abs(pFolSt.renderLaneM - -2.5) < 0.15, `RACE_PACELINE follower must track -2.5m apex, got ${pFolSt.renderLaneM.toFixed(3)}m`);
  assert.notEqual(tailSt.reasonTag, 'PACELINE', 'tail_pocket must not be controlled by Priority 4A RACE_PACELINE');
  assert.notEqual(tailSt.reasonTag, 'CHAINGANG', 'tail_pocket must not be controlled by Priority 4A RACE_CHAINGANG');
  assert.equal(tailSt.draftLeaderId, 'pace-fol', 'tail_pocket should fall through cleanly to the 1-to-1 draft tree');
  assert.ok(Math.abs(tailSt.renderLaneM - -2.5) < 0.25, `tail_pocket should stay on the racing line near -2.5m, got ${tailSt.renderLaneM.toFixed(3)}m`);

  // Part B: Working RACE_CHAINGANG 2-column spread centered on idealLineOffsetM (-2.5m)
  const cgSolver = new PackPositioningV2();
  const cgLeft = makeRider('cg-left', 100.0, -3.0, speed);
  cgLeft.raceFormationMode = 'RACE_CHAINGANG';
  cgLeft.raceFormationBucket = 'working';
  cgLeft.raceFormationPhase = 'chaingang_recovering';
  cgLeft.raceFormationLaneOffsetM = -0.55;

  const cgRight = makeRider('cg-right', 99.6, -1.9, speed);
  cgRight.raceFormationMode = 'RACE_CHAINGANG';
  cgRight.raceFormationBucket = 'working';
  cgRight.raceFormationPhase = 'chaingang_advancing';
  cgRight.raceFormationLaneOffsetM = 0.55;

  const cgRiders = [cgLeft, cgRight];
  cgSolver.update(cgRiders, leftApexSpline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  for (let t = 1; t <= 120; t++) {
    for (const r of cgRiders) r.distance += r.speed * dt;
    cgSolver.update(cgRiders, leftApexSpline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);
  }

  const cgLSt = cgSolver.getRiderSpatialState('cg-left')!;
  const cgRSt = cgSolver.getRiderSpatialState('cg-right')!;
  assert.equal(cgLSt.reasonTag, 'CHAINGANG');
  assert.equal(cgRSt.reasonTag, 'CHAINGANG');
  // With constant 0.25m corner edgeInset on ±3.15m road, edgeSafeMin = -2.90m, so ±0.55m 2-column chaingang anchors at -2.35m (-2.90m & -1.80m)
  assert.ok(cgLSt.targetLaneM <= -2.85 && cgLSt.targetLaneM >= -2.92, `RACE_CHAINGANG left column should hug constant edgeSafeMin near -2.90m, got ${cgLSt.targetLaneM.toFixed(3)}m`);
  assert.ok(cgRSt.targetLaneM <= -1.75 && cgRSt.targetLaneM >= -1.85, `RACE_CHAINGANG right column should shift with apex near -1.80m (not +0.55m), got ${cgRSt.targetLaneM.toFixed(3)}m`);
  const cgCenter = 0.5 * (cgLSt.targetLaneM + cgRSt.targetLaneM);
  assert.ok(Math.abs(cgCenter - -2.35) < 0.08, `RACE_CHAINGANG 2-column center must anchor cleanly near -2.35m (edgeSafeMin + 0.55m), got ${cgCenter.toFixed(3)}m`);
});

test('V2 6-rider single-file pack through 90° R=25m bend at 45 km/h tracks dFast cleanly with zero ribbon-crossing Stage 3 shoves', () => {
  const pts: Array<{ x: number; z: number }> = [];
  const straightLen = 260;
  const radiusM = 25;
  for (let s = 0; s <= straightLen; s += 2.0) pts.push({ x: 0, z: s });
  const arcSteps = 40;
  for (let i = 1; i <= arcSteps; i++) {
    const th = (i / arcSteps) * (Math.PI * 0.5);
    pts.push({ x: radiusM * (1 - Math.cos(th)), z: straightLen + radiusM * Math.sin(th) });
  }
  for (let s = 2.0; s <= straightLen; s += 2.0) pts.push({ x: radiusM + s, z: straightLen + radiusM });

  const course = makeCourseFromXY('v2-6rider-bend-r25', pts);
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new PackPositioningV2();
  const speed = 45 / 3.6;
  const dt = 1 / 60;
  const courseLenM = course.totalDistanceKm * 1000;

  const riders = Array.from({ length: 6 }, (_, i) => {
    const r = makeRider(`sf-${i}`, 120 - i * 2.1, 0, speed);
    r.targetRole = i === 0 ? 'pull' : 'draft';
    r.pacelinePhase = i === 0 ? 'pulling' : 'following';
    return r;
  });

  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  const cornerStartM = straightLen - 50;
  const cornerEndM = straightLen + 0.5 * Math.PI * radiusM + 55;
  let maxRiderErrM = 0;
  let hardCoreContacts = 0;

  for (let t = 1; t <= 1500; t++) {
    for (const r of riders) r.distance += speed * dt;
    if (riders[5].distance > cornerEndM + 10) break;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    for (const r of riders) {
      const st = solver.getRiderSpatialState(r.id)!;
      const pl = solver.getPlacement(r.id)!;
      assert.ok(typeof pl.idealLineOffsetM === 'number' && Number.isFinite(pl.idealLineOffsetM));
      if (st.smoothBaseDistM >= cornerStartM && st.smoothBaseDistM <= cornerEndM) {
        const dFast = spline.sampleBlendedRacingOffset(st.smoothBaseDistM, 1.0);
        const err = Math.abs(st.renderLaneM - dFast);
        if (err > maxRiderErrM) maxRiderErrM = err;
        if (st.hadHardCoreContact) hardCoreContacts++;
      }
    }
  }

  assert.equal(hardCoreContacts, 0, `single-file 6-rider pack on dFast should have 0 hard-core contacts (got ${hardCoreContacts})`);
  assert.ok(
    maxRiderErrM < 0.15,
    `all 6 single-file riders through 90° R=25m bend must stay tightly on dFast without Stage 3 lateral shoves (maxErr=${maxRiderErrM.toFixed(4)}m)`
  );
});

test('V2 Pre-Governor Surge Breakout: wheel-locked player accelerating +0.40 m/s² with desiredPower===power carves into open passing lane in <0.50s', () => {
  const pts: Array<{ x: number; z: number }> = [];
  for (let s = 0; s <= 1200; s += 5) pts.push({ x: 0, z: s });
  const course = makeCourseFromXY('v2-pregov-surge', pts);
  const spline = new CourseSpline3D(course, { stepMeters: 5.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new PackPositioningV2();
  const dt = 1 / 60;
  const courseLenM = course.totalDistanceKm * 1000;

  // Slower 4-rider pack ahead on center/right lanes, leaving open passing lane on the left
  const packSpeed = 9.0;
  const blockers = [
    makeRider('b0', 106.0, 0.0, packSpeed),
    makeRider('b1', 104.0, 0.0, packSpeed),
    makeRider('b2', 102.0, 0.0, packSpeed),
    makeRider('b3', 102.0, 1.0, packSpeed),
  ];
  for (const b of blockers) {
    b.lastAccelMps2 = 0;
    b.power = 240;
    b.targetPower = 240;
    b.desiredPowerWatts = 240;
  }

  // Player trailing directly behind b2, wheel-locked, no blocked power governor active yet (desiredPower === power)
  const player = makeRider('player', 99.8, 0.0, packSpeed);
  player.isTrainerControlled = true;
  player.isWheelLocked3D = true;
  player.wheelLockLeaderId = 'b2';
  player.isBlockedPowerGoverned = false;
  player.isMovingUp = false;
  player.targetRole = 'draft';
  player.lastAccelMps2 = 0.40;
  player.power = 360;
  player.targetPower = 360;
  player.desiredPowerWatts = 360;

  const riders = [...blockers, player];
  solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

  let triggerTimeSec: number | null = null;
  for (let t = 1; t <= 90; t++) {
    for (const b of blockers) b.distance += b.speed * dt;
    player.speed = Math.min(packSpeed + 0.6, player.speed + 0.40 * dt);
    player.distance += player.speed * dt;
    solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    const pSt = solver.getRiderSpatialState('player')!;
    if (triggerTimeSec === null && pSt.autoMovingUpSurgeTimerSec >= 0.35) {
      triggerTimeSec = t * dt;
    }
  }

  const finalPlayer = solver.getRiderSpatialState('player')!;
  assert.ok(
    triggerTimeSec !== null && triggerTimeSec < 0.50,
    `expected autoMovingUpSurgeTimerSec >= 0.35 within < 0.50s, triggered at ${triggerTimeSec}`
  );
  assert.equal(finalPlayer.hasPlayerSurgeIntent, true, 'player surge intent should activate pre-governor');
  assert.equal(finalPlayer.reasonTag, 'MOVE_UP', `surging player should carve open lane (MOVE_UP), got ${finalPlayer.reasonTag}`);
  assert.ok(
    Math.abs(finalPlayer.renderLaneM) >= 0.90,
    `surging player must carve cleanly out of the 0.0m blocker line without stalling (got renderLaneM=${finalPlayer.renderLaneM.toFixed(3)}m)`
  );
});

test('V2 6-rider RACE_PACELINE closed-loop rotation: >=2 full handoffs keep Rider #2 <0.15m straight, zero block/wheel-lock, and <1.0 km/h speed dip', () => {
  const pts: Array<{ x: number; z: number }> = [];
  for (let s = 0; s <= 15000; s += 50) pts.push({ x: 0, z: s });
  const course = makeCourseFromXY('v2-6rider-paceline-rot', pts);
  const spline = new CourseSpline3D(course, { stepMeters: 5.0, leadInMeters: 0, leadOutMeters: 0 });
  const solver = new PackPositioningV2();
  const dt = 1 / 60;
  const courseLenM = course.totalDistanceKm * 1000;
  const prevRoute = getActiveRoute();
  setActiveRoute(course);

  try {
    const startSpeed = 12.2; // ~43.9 km/h
    const riders: RiderState[] = Array.from({ length: 6 }, (_, i) => {
      const r = makeRider(`pl-${i}`, 550 - i * 2.15, 0, startSpeed);
      r.team = 'Team-Paceline';
      r.bib = i + 1;
      r.raceMode = 'rivals';
      r.teamRole = 'domestique';
      r.archetype = 'rouleur';
      r.criticalPower = 375;
      r.maxSprintPower = 1100;
      r.wPrimeMax = 22000;
      r.wPrimeBal = 22000;
      r.power = i === 0 ? 335 : 245;
      r.targetPower = r.power;
      r.unclampedPowerWatts = r.power;
      r.desiredPowerWatts = r.power;
      r.targetRole = 'pull';
      r.pacelinePhase = i === 0 ? 'pulling' : 'following';
      r.pacelineRotationState = 'WORKING_LINE';
      r.draftBenefit = i === 0 ? 0 : 0.30;
      return r;
    });

    let groups: PelotonGroup[] = partitionPelotonGroups(riders, []);
    updateAllRidersDraft(riders, { dtSeconds: 0, crosswindSkew: 0 });
    updateGroupPacelines(groups, riders, 0, undefined, undefined, false, true, 0);
    solver.update(riders, spline, 0, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

    let prevActivePullerId: string | null = groups[0]?.raceFormation?.activePullerId ?? null;
    interface HandoffRecord {
      fromId: string;
      toId: string;
      startSec: number;
      preGroupAvgSpeedMps: number;
      minGroupAvgSpeedMps: number;
      maxR2LatDevM: number;
      r2BlockedTicks: number;
      r2WheelLockTicks: number;
      minR1SpeedBeforeClearMps: number;
      minR1SpeedAfterClearMps: number;
      sawR1Clear: boolean;
      rejoined: boolean;
    }
    const handoffs: HandoffRecord[] = [];
    let activeHandoff: HandoffRecord | null = null;
    let rollingAvgSpeedMps = startSpeed;
    let pacelineModeTicks = 0;

    const totalTicks = Math.round(78 / dt);
    for (let t = 1; t <= totalTicks; t++) {
      const simSec = t * dt;
      updateAllRidersDraft(riders, { dtSeconds: dt, crosswindSkew: 0 });
      groups = partitionPelotonGroups(riders, groups);
      updateGroupPacelines(groups, riders, dt, undefined, undefined, false, true, 0);

      const g0 = groups[0];
      const rf = g0?.raceFormation;
      if (rf?.mode === 'RACE_PACELINE') pacelineModeTicks++;

      const curAvgSpeed = riders.reduce((s, r) => s + r.speed, 0) / riders.length;
      if (!activeHandoff) {
        rollingAvgSpeedMps += (curAvgSpeed - rollingAvgSpeedMps) * Math.min(1, dt * 1.5);
      }

      const curPullerId = rf?.activePullerId ?? null;
      if (
        rf?.mode === 'RACE_PACELINE' &&
        prevActivePullerId !== null &&
        curPullerId !== null &&
        curPullerId !== prevActivePullerId &&
        rf.swingOffRiderId === prevActivePullerId
      ) {
        activeHandoff = {
          fromId: prevActivePullerId,
          toId: curPullerId,
          startSec: simSec,
          preGroupAvgSpeedMps: rollingAvgSpeedMps,
          minGroupAvgSpeedMps: curAvgSpeed,
          maxR2LatDevM: 0,
          r2BlockedTicks: 0,
          r2WheelLockTicks: 0,
          minR1SpeedBeforeClearMps: Infinity,
          minR1SpeedAfterClearMps: Infinity,
          sawR1Clear: false,
          rejoined: false,
        };
        handoffs.push(activeHandoff);
      }
      prevActivePullerId = curPullerId;

      for (const r of riders) {
        const decision = updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, undefined, 1.0);
        r.targetPower = decision.targetPower;
        r.posture = decision.posture;
        r.targetRole = decision.role;
        const baseW = Number.isFinite(r.unclampedPowerWatts) ? r.unclampedPowerWatts! : r.power;
        const isFrontPull = r.raceFormationPhase === 'pulling' || r.pacelinePhase === 'pulling';
        const ramped = stepAiPowerRamp({
          currentPowerWatts: baseW,
          targetPowerWatts: r.targetPower,
          dtSeconds: dt,
          criticalPowerWatts: r.criticalPower,
          maxSprintPowerWatts: r.maxSprintPower,
          targetRole: r.targetRole,
          posture: r.posture,
          isPacelinePullTransition: isFrontPull,
        });
        r.unclampedPowerWatts = ramped;
        r.power = ramped;
        r.desiredPowerWatts = r.targetPower;
      }

      applyBlockedPowerGovernor(riders, { dtSeconds: dt });

      for (const r of riders) {
        const prevSpd = r.speed;
        const phys = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          gradient: 0,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          crr: 0.004,
          dtSeconds: dt,
        });
        r.speed = phys.nextSpeedMps;
        r.distance += phys.distanceTraveledMeters;
        r.lastAccelMps2 = (r.speed - prevSpd) / dt;
      }

      apply3DSoftWheelLockAndBlocking(riders, dt);
      solver.update(riders, spline, dt, courseLenM, false, [], null, null, () => ROAD_USABLE_HALF_WIDTH_M, 0, course);

      if (activeHandoff) {
        const r1 = riders.find((r) => r.id === activeHandoff!.fromId)!;
        const r2 = riders.find((r) => r.id === activeHandoff!.toId)!;
        const groupSpdNow = riders.reduce((s, r) => s + r.speed, 0) / riders.length;
        if (groupSpdNow < activeHandoff.minGroupAvgSpeedMps) {
          activeHandoff.minGroupAvgSpeedMps = groupSpdNow;
        }
        const r2LatDev = Math.abs(r2.lane3dM ?? 0);
        if (r2LatDev > activeHandoff.maxR2LatDevM) {
          activeHandoff.maxR2LatDevM = r2LatDev;
        }
        if (r2.isBlockedPowerGoverned) activeHandoff.r2BlockedTicks++;
        if (r2.isWheelLocked3D) activeHandoff.r2WheelLockTicks++;

        if (r1.raceFormationPhase === 'swinging_off') {
          const r1LatFromWork = Math.abs((r1.lane3dM ?? 0) - (r1.pacelineWorkingLane3dM ?? 0));
          if (r1LatFromWork < 0.85) {
            if (r1.speed < activeHandoff.minR1SpeedBeforeClearMps) {
              activeHandoff.minR1SpeedBeforeClearMps = r1.speed;
            }
          } else {
            activeHandoff.sawR1Clear = true;
            if (r1.speed < activeHandoff.minR1SpeedAfterClearMps) {
              activeHandoff.minR1SpeedAfterClearMps = r1.speed;
            }
          }
        } else if (simSec - activeHandoff.startSec > 1.0) {
          activeHandoff.rejoined = true;
        }

        if (activeHandoff.rejoined && simSec - activeHandoff.startSec >= 8.0) {
          activeHandoff = null;
        }
      }
    }

    assert.ok(pacelineModeTicks > totalTicks * 0.9, `expected group to stay in RACE_PACELINE (${pacelineModeTicks}/${totalTicks} ticks)`);
    assert.ok(handoffs.length >= 2, `expected >= 2 full front-puller rotations, got ${handoffs.length}`);

    for (let i = 0; i < handoffs.length; i++) {
      const h = handoffs[i];
      const groupDropKmh = Math.max(0, (h.preGroupAvgSpeedMps - h.minGroupAvgSpeedMps) * 3.6);
      const r1PreClearDropMps = h.preGroupAvgSpeedMps - h.minR1SpeedBeforeClearMps;
      const r1PostClearDropMps = h.preGroupAvgSpeedMps - h.minR1SpeedAfterClearMps;

      assert.ok(
        h.maxR2LatDevM < 0.15,
        `rot #${i + 1}: Rider #2 (${h.toId}) drifted ${h.maxR2LatDevM.toFixed(3)}m laterally (limit <0.15m)`
      );
      assert.equal(h.r2BlockedTicks, 0, `rot #${i + 1}: Rider #2 hit blockedPowerGoverned for ${h.r2BlockedTicks} ticks`);
      assert.equal(h.r2WheelLockTicks, 0, `rot #${i + 1}: Rider #2 hit wheelLocked3D for ${h.r2WheelLockTicks} ticks`);
      assert.equal(h.sawR1Clear, true, `rot #${i + 1}: Rider #1 (${h.fromId}) must swing laterally clear (>=0.85m)`);
      assert.equal(h.rejoined, true, `rot #${i + 1}: Rider #1 (${h.fromId}) must rejoin tail cleanly`);
      assert.ok(
        r1PreClearDropMps < 0.25,
        `rot #${i + 1}: Rider #1 dropped ${r1PreClearDropMps.toFixed(3)} m/s before clearing 0.85m laterally (expected <0.25 m/s)`
      );
      assert.ok(
        r1PostClearDropMps >= 0.20,
        `rot #${i + 1}: Rider #1 should ease >=0.20 m/s once laterally clear to drop back (got ${r1PostClearDropMps.toFixed(3)} m/s)`
      );
      assert.ok(
        groupDropKmh < 1.0,
        `rot #${i + 1}: group average speed dropped ${groupDropKmh.toFixed(3)} km/h across handoff (limit <1.0 km/h)`
      );
    }
  } finally {
    if (prevRoute) setActiveRoute(prevRoute);
  }
});
