/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import {
  CourseSpline3D,
  createRoadFrame3D,
  DEFAULT_LEAD_IN_METERS,
  DEFAULT_LEAD_OUT_METERS,
} from './courseSpline3d.ts';
import { buildCourseRoadMeshes, ROAD_SURFACE_ELEV_M } from './roadMeshBuilder.ts';
import { PelotonRenderer3D } from './pelotonRenderer3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { buildMultiLapRoute } from '../gpxParser.ts';
import { CLASSIC_ROUTE, getElevationAtDistance, getGradientAtDistance } from '../track.ts';
import { CourseRoute, GpxTrackPoint } from '../types.ts';

const METERS_PER_DEG_LAT = 111194.92664455873;

function localMetersToLatLon(
  eastM: number,
  northM: number,
  originLat = 50.84,
  originLon = 3.6
): { lat: number; lon: number } {
  const cosLat = Math.cos((originLat * Math.PI) / 180);
  return {
    lat: originLat + northM / METERS_PER_DEG_LAT,
    lon: originLon + eastM / (METERS_PER_DEG_LAT * cosLat),
  };
}

function buildClosedLoopCourse(options?: {
  radiusM?: number;
  gpsGapM?: number;
  id?: string;
  markIsLoop?: boolean;
}): CourseRoute {
  const radiusM = options?.radiusM ?? 640; // ~4021m (intentionally not a multiple of 2.5m)
  const gpsGapM = options?.gpsGapM ?? 10;
  const steps = 240;
  const trackPoints: GpxTrackPoint[] = [];
  const profilePoints: Array<{
    distanceKm: number;
    rawElevationM: number;
    smoothedElevationM: number;
    gradient: number;
  }> = [];
  let cumDistM = 0;
  let prevX = 0;
  let prevZ = 0;

  // Slightly shorten final sweep to simulate real GPS start/finish offset
  const maxTheta = Math.PI * 2 - gpsGapM / radiusM;
  for (let i = 0; i <= steps; i++) {
    const theta = (i / steps) * maxTheta;
    // Smooth oval/circle starting at (0, 0) heading North (+northM), turning clockwise
    const eastM = radiusM * (1 - Math.cos(theta));
    const northM = radiusM * Math.sin(theta);
    const ele = 65 + 24 * Math.sin(theta); // gentle hill on first half, descent on second half
    if (i > 0) {
      cumDistM += Math.hypot(eastM - prevX, northM - prevZ);
    }
    prevX = eastM;
    prevZ = northM;
    const { lat, lon } = localMetersToLatLon(eastM, northM);
    trackPoints.push({ lat, lon, ele, cumulativeDistanceMeters: cumDistM });
    profilePoints.push({
      distanceKm: cumDistM / 1000,
      rawElevationM: ele,
      smoothedElevationM: ele,
      gradient: 0,
    });
  }

  const totalDistanceKm = cumDistM / 1000;
  return {
    id: options?.id ?? 'test-closed-loop-gpx',
    name: 'Test Closed Circuit',
    description: 'Smooth closed GPX loop with slight GPS gap',
    totalDistanceKm,
    totalAscentMeters: 48,
    maxGradient: 0.04,
    isLoop: options?.markIsLoop ?? true,
    lapCount: 1,
    singleLapDistanceKm: totalDistanceKm,
    sectors: [
      {
        id: 's-1',
        name: 'Loop Main Road',
        startKm: 0,
        endKm: totalDistanceKm,
        description: '',
        avgGradient: 0.01,
        maxGradient: 0.04,
        terrainStyle: 'steady',
      },
    ],
    banners: [
      {
        id: 'kom-1',
        type: 'kom',
        distanceKm: totalDistanceKm * 0.25,
        name: 'Hill KOM',
        category: 'cat3',
      },
    ],
    gpxTrackPoints: trackPoints,
    gpxProfile: {
      smoothingWindowMeters: 200,
      sampleStepMeters: 20,
      points: profilePoints,
    },
  };
}

function buildApproachIntoCircuitCourse(finishingLaps = 1): CourseRoute {
  // 1800m straight Eastward approach into a clockwise circle of radius 600m tangent at (0, 0) heading East
  const approachLenM = 1800;
  const radiusM = 600;
  const trackPoints: GpxTrackPoint[] = [];
  const profilePoints: Array<{
    distanceKm: number;
    rawElevationM: number;
    smoothedElevationM: number;
    gradient: number;
  }> = [];
  let cumDistM = 0;
  let prevE = -approachLenM;
  let prevN = 0;

  // Approach segment: eastM from -1800 -> 0, northM = 0 (heading East)
  const appSteps = 60;
  for (let i = 0; i <= appSteps; i++) {
    const eastM = -approachLenM + (i / appSteps) * approachLenM;
    const northM = 0;
    const ele = 50 + (i / appSteps) * 10;
    if (i > 0) {
      cumDistM += Math.hypot(eastM - prevE, northM - prevN);
    }
    prevE = eastM;
    prevN = northM;
    const { lat, lon } = localMetersToLatLon(eastM, northM);
    trackPoints.push({ lat, lon, ele, cumulativeDistanceMeters: cumDistM });
    profilePoints.push({
      distanceKm: cumDistM / 1000,
      rawElevationM: ele,
      smoothedElevationM: ele,
      gradient: 0,
    });
  }

  // Finishing loop(s): circle centered at (0, -radiusM), starting at (0, 0) heading East (clockwise)
  const stepsPerLap = 180;
  const totalLoopSteps = stepsPerLap * finishingLaps;
  for (let i = 1; i <= totalLoopSteps; i++) {
    const theta = (i / stepsPerLap) * Math.PI * 2;
    const eastM = radiusM * Math.sin(theta);
    const northM = radiusM * (Math.cos(theta) - 1);
    const ele = 60 + 18 * Math.sin(theta);
    cumDistM += Math.hypot(eastM - prevE, northM - prevN);
    prevE = eastM;
    prevN = northM;
    const { lat, lon } = localMetersToLatLon(eastM, northM);
    trackPoints.push({ lat, lon, ele, cumulativeDistanceMeters: cumDistM });
    profilePoints.push({
      distanceKm: cumDistM / 1000,
      rawElevationM: ele,
      smoothedElevationM: ele,
      gradient: 0,
    });
  }

  const totalDistanceKm = cumDistM / 1000;
  return {
    id: `test-approach-circuit-${finishingLaps}lap`,
    name: `Approach into ${finishingLaps}-Lap Circuit`,
    description: 'Point-to-point approach entering finishing loop',
    totalDistanceKm,
    totalAscentMeters: 60,
    maxGradient: 0.04,
    isLoop: false,
    sectors: [
      {
        id: 'app-1',
        name: 'Approach & Circuit',
        startKm: 0,
        endKm: totalDistanceKm,
        description: '',
        avgGradient: 0.01,
        maxGradient: 0.04,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
    gpxProfile: {
      smoothingWindowMeters: 200,
      sampleStepMeters: 20,
      points: profilePoints,
    },
  };
}

function buildOutAndBackCourse(): CourseRoute {
  // Heads straight North 1500m, U-turns cleanly, returns South 1500m to start in OPPOSITE direction
  const legM = 1500;
  const trackPoints: GpxTrackPoint[] = [];
  let cumDistM = 0;
  let prevE = 0;
  let prevN = 0;

  const pushPt = (e: number, n: number, ele: number) => {
    if (trackPoints.length > 0) {
      cumDistM += Math.hypot(e - prevE, n - prevN);
    }
    prevE = e;
    prevN = n;
    const { lat, lon } = localMetersToLatLon(e, n);
    trackPoints.push({ lat, lon, ele, cumulativeDistanceMeters: cumDistM });
  };

  for (let i = 0; i <= 60; i++) pushPt(0, (i / 60) * legM, 100);
  // Small 15m radius semicircle turnaround at north end
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * Math.PI;
    pushPt(15 * (1 - Math.cos(a)), legM + 15 * Math.sin(a), 100);
  }
  for (let i = 1; i <= 60; i++) pushPt(30, legM - (i / 60) * legM, 100);

  const totalDistanceKm = cumDistM / 1000;
  return {
    id: 'test-out-and-back-gpx',
    name: 'Out and Back TT',
    description: 'Returns to start in opposite heading',
    totalDistanceKm,
    totalAscentMeters: 0,
    maxGradient: 0,
    isLoop: false,
    sectors: [
      {
        id: 'ob-1',
        name: 'Out & Back',
        startKm: 0,
        endKm: totalDistanceKm,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };
}

test('Closed 1-lap GPX loop suppresses phantom start/end aprons and wraps seamlessly across KM 0 & Finish', () => {
  const loopCourse = buildClosedLoopCourse({ radiusM: 640, gpsGapM: 12 });
  const spline = new CourseSpline3D(loopCourse);

  assert.equal(spline.circuitMode, 'closed-loop');
  assert.equal(spline.leadInM, 0);
  assert.equal(spline.leadOutM, 0);
  assert.equal(spline.hasWrappedLeadIn, true);
  assert.equal(spline.hasWrappedLeadOut, true);
  assert.equal(spline.isStartFinishShared, true);
  assert.equal(spline.circuitRejoinDistM, 0);
  assert.equal(spline.roadJunctions.length, 0, 'Closed loop seam must not spawn a false 3-leg fork junction');

  const fStart = createRoadFrame3D();
  const fEnd = createRoadFrame3D();
  spline.sampleRoadFrame(0, 0, fStart);
  spline.sampleRoadFrame(spline.totalDistanceM, 0, fEnd);

  const seamGapM = Math.hypot(
    fEnd.position.x - fStart.position.x,
    fEnd.position.y - fStart.position.y,
    fEnd.position.z - fStart.position.z
  );
  const tangentDot =
    fEnd.tangent.x * fStart.tangent.x +
    fEnd.tangent.y * fStart.tangent.y +
    fEnd.tangent.z * fStart.tangent.z;
  assert.ok(seamGapM < 0.05, `Expected closed seam gap < 5cm, got ${seamGapM.toFixed(4)}m`);
  assert.ok(tangentDot > 0.999, `Expected continuous tangent across seam, dot=${tangentDot.toFixed(5)}`);

  // Negative camera look-behind wraps onto the end of the loop
  const fNeg = createRoadFrame3D();
  const fTail = createRoadFrame3D();
  spline.sampleRoadFrame(-35, 0, fNeg);
  spline.sampleRoadFrame(spline.totalDistanceM - 35, 0, fTail);
  assert.ok(
    Math.hypot(fNeg.position.x - fTail.position.x, fNeg.position.z - fTail.position.z) < 0.05,
    'Negative distance must wrap cleanly onto real loop tail'
  );

  // Post-finish rollout wraps onto the start of the loop
  const fPost = createRoadFrame3D();
  const fEarly = createRoadFrame3D();
  spline.sampleRoadFrame(spline.totalDistanceM + 240, 0, fPost);
  spline.sampleRoadFrame(240, 0, fEarly);
  assert.ok(
    Math.hypot(fPost.position.x - fEarly.position.x, fPost.position.z - fEarly.position.z) < 0.05,
    'Post-finish rollout must continue smoothly on the real loop road'
  );

  // Elevation & gradient lookups in track.ts also wrap past finish on closed loops
  assert.ok(
    Math.abs(
      getElevationAtDistance(spline.totalDistanceM + 250, loopCourse) -
        getElevationAtDistance(250, loopCourse)
    ) < 0.05
  );
  assert.ok(
    Math.abs(
      getGradientAtDistance(spline.totalDistanceM + 250, loopCourse) -
        getGradientAtDistance(250, loopCourse)
    ) < 0.002
  );
  // Wrapped ground-plane minimum Y query across KM 0 and post-finish seams
  assert.ok(Number.isFinite(spline.getMinYInRange(-120, 350)));
  assert.ok(Number.isFinite(spline.getMinYInRange(spline.totalDistanceM - 120, spline.totalDistanceM + 260)));
});

test('Multi-lap closed GPX circuit deduplicates road ribbon, shares Start/Finish gantry, and gates finish chute to Final Lap', async () => {
  const singleLap = buildClosedLoopCourse({ radiusM: 640, gpsGapM: 6, id: 'test-3lap-base' });
  const threeLap = buildMultiLapRoute(singleLap, 3);

  const spline1 = new CourseSpline3D(singleLap);
  const spline3 = new CourseSpline3D(threeLap);

  assert.equal(spline3.circuitMode, 'closed-loop');
  assert.equal(spline3.leadInM, 0);
  assert.equal(spline3.leadOutM, 0);
  assert.equal(spline3.isStartFinishShared, true);
  assert.ok(
    Math.abs(spline3.circuitLoopLengthM - spline1.totalDistanceM) < 40,
    `Expected loop length ~${spline1.totalDistanceM.toFixed(0)}m, got ${spline3.circuitLoopLengthM.toFixed(0)}m`
  );
  assert.ok(
    spline3.finalLapStartDistM > spline3.circuitLoopLengthM * 1.8 &&
      spline3.finalLapStartDistM < spline3.totalDistanceM - 500,
    `Expected finalLapStartDistM around Lap 3 start, got ${spline3.finalLapStartDistM.toFixed(0)}m`
  );
  assert.equal(spline3.roadJunctions.length, 0, 'Multi-lap closed circuit must not spawn false fork at Start/Finish');

  // Build road meshes and verify Pass 2/3 road ribbons are NOT duplicated!
  const meshes1 = buildCourseRoadMeshes(spline1, singleLap, 'classic');
  const meshes3 = buildCourseRoadMeshes(spline3, threeLap, 'classic');

  const countRoadTris = (root: THREE.Group): number => {
    let tris = 0;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.startsWith('road-ribbon-chunk-')) {
        const idx = obj.geometry.getIndex();
        tris += idx ? idx.count / 3 : (obj.geometry.getAttribute('position')?.count ?? 0) / 3;
      }
    });
    return tris;
  };
  const tris1 = countRoadTris(meshes1.root);
  const tris3 = countRoadTris(meshes3.root);
  assert.ok(tris1 > 100 && tris3 > 100, 'Expected non-empty road ribbon meshes');
  assert.ok(
    tris3 < tris1 * 1.18,
    `Multi-lap road ribbon must not duplicate Pass 2..3 (1-lap=${tris1} tris, 3-lap=${tris3} tris)`
  );

  // Single shared Start/Finish arch (not twin overlapping arches) + deduplicated multi-lap KOM arch
  // 1-lap has: 1 shared Start/Finish + 1 Flamme Rouge + 1 KOM = 3 physical arches
  // 3-lap must STILL have only 3 physical arches (no twin Start/Finish, no 3x stacked KOM)!
  assert.equal(meshes1.physicalArchCount, 3, `Expected 3 physical arches on 1-lap loop, got ${meshes1.physicalArchCount}`);
  assert.equal(meshes3.physicalArchCount, 3, `Expected 3 deduplicated physical arches on 3-lap loop, got ${meshes3.physicalArchCount}`);

  // Shared Start/Finish arch starts as 'start' on Lap 1 & Lap 2, flips to 'finish' on Final Lap
  const startFrame = createRoadFrame3D();
  spline3.sampleRoadFrame(0, 0, startFrame);
  const camAtStart = new THREE.Vector3(startFrame.position.x, startFrame.position.y + 4, startFrame.position.z);

  meshes3.updateVisibility(camAtStart, 4000, 150);
  const sharedMarker = meshes3.archMarkers.find((m) => m.distM === 0 || m.distM === spline3.totalDistanceM);
  assert.ok(sharedMarker, 'Expected shared Start/Finish ArchMarker3D');
  assert.equal(sharedMarker.kind, 'start', 'Shared arch should show Start styling on Lap 1');
  assert.equal(sharedMarker.label, 'START / FINISH', 'Shared arch label should be START / FINISH on Lap 1');

  const flammeGroup = meshes3.root.getObjectByName('arch-flamme-rouge');
  assert.ok(flammeGroup, 'Expected Flamme Rouge arch group');
  assert.equal(flammeGroup.visible, false, 'Flamme Rouge must stay hidden on Lap 1');

  // Mid Lap 2: still Start styling, Flamme Rouge still hidden
  meshes3.updateVisibility(camAtStart, 4000, spline3.circuitLoopLengthM + 500);
  assert.equal(sharedMarker.kind, 'start', 'Shared arch should stay Start/Circuit on Lap 2');
  assert.equal(flammeGroup.visible, false, 'Flamme Rouge must stay hidden on Lap 2');

  // Final Lap: shared arch flips to Finish styling & Flamme Rouge becomes eligible
  meshes3.updateVisibility(camAtStart, 4000, spline3.finalLapStartDistM + 200);
  assert.equal(sharedMarker.kind, 'finish', 'Shared arch must flip to Finish styling on Final Lap');
  assert.equal(sharedMarker.label, 'FINISH', 'Shared arch label must flip to FINISH on Final Lap');
  assert.equal(flammeGroup.visible, true, 'Flamme Rouge must appear on Final Lap');

  // Verify SceneryInstancer3D final-lap finish chute toggle & canonical segment streaming
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline3, threeLap, 'classic', undefined, {
    satelliteOverlayEnabled: false,
  });
  const osm = createFallbackOsmSceneryDataset(spline3, terrain, threeLap);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline3, terrain, osm, threeLap, 'classic', 1);
  assert.equal(scenery.hasCircuitFinishChute(), true, 'Circuit must build a dedicated final-lap finish chute');

  // Lap 1 & Lap 2: finish chute hidden even when camera is right next to Finish line
  scenery.update(camAtStart, 10, 0.016, 150, 8000, 150);
  assert.equal(scenery.isFinishChuteVisible(), false, 'Finish chute must stay hidden on Lap 1');
  scenery.update(camAtStart, 20, 0.016, spline3.circuitLoopLengthM + 200, 8000, spline3.circuitLoopLengthM + 200);
  assert.equal(scenery.isFinishChuteVisible(), false, 'Finish chute must stay hidden on Lap 2');

  // Final lap: finish chute turns ON
  scenery.update(camAtStart, 30, 0.016, spline3.totalDistanceM - 150, 8000, spline3.totalDistanceM - 150);
  assert.equal(scenery.isFinishChuteVisible(), true, 'Finish chute must appear on Final Lap');

  // Roadside clutter streams seamlessly both behind KM 0 and past Finish during post-finish rollout
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline3, terrain, osm, threeLap, 'classic');
  clutter.update(-20, 1);
  assert.ok(clutter.getActiveStats().activeSlices > 0, 'Roadside clutter must populate slices behind KM 0 on closed loops');
  clutter.update(spline3.totalDistanceM + 220, 2);
  assert.ok(
    clutter.getActiveStats().activeSlices > 0,
    'Roadside clutter must continue populating slices past Finish during post-finish rollout'
  );

  clutter.dispose();
  scenery.dispose();
  terrain.dispose();
  meshes1.dispose();
  meshes3.dispose();
});

test('Approach-into-circuit GPX keeps lead-in, removes lead-out strip, and wraps post-finish rollout onto real loop', () => {
  const approach1Lap = buildApproachIntoCircuitCourse(1);
  const spline1 = new CourseSpline3D(approach1Lap);

  assert.equal(spline1.circuitMode, 'approach-circuit');
  assert.equal(spline1.leadInM, DEFAULT_LEAD_IN_METERS);
  assert.equal(spline1.leadOutM, 0);
  assert.equal(spline1.hasWrappedLeadIn, false);
  assert.equal(spline1.hasWrappedLeadOut, true);
  assert.equal(spline1.isStartFinishShared, false);
  assert.ok(
    Math.abs(spline1.circuitRejoinDistM - 1800) < 35,
    `Expected circuitRejoinDistM near 1800m, got ${spline1.circuitRejoinDistM.toFixed(1)}m`
  );

  const fEnd = createRoadFrame3D();
  const fRejoin = createRoadFrame3D();
  spline1.sampleRoadFrame(spline1.totalDistanceM, 0, fEnd);
  spline1.sampleRoadFrame(spline1.circuitRejoinDistM, 0, fRejoin);
  const seamGap = Math.hypot(
    fEnd.position.x - fRejoin.position.x,
    fEnd.position.y - fRejoin.position.y,
    fEnd.position.z - fRejoin.position.z
  );
  assert.ok(seamGap < 0.1, `Expected approach-circuit finish seam < 10cm, got ${seamGap.toFixed(4)}m`);

  const fPost = createRoadFrame3D();
  const fLoop = createRoadFrame3D();
  spline1.sampleRoadFrame(spline1.totalDistanceM + 260, 0, fPost);
  spline1.sampleRoadFrame(spline1.circuitRejoinDistM + 260, 0, fLoop);
  assert.ok(
    Math.hypot(fPost.position.x - fLoop.position.x, fPost.position.z - fLoop.position.z) < 0.1,
    'Post-finish rollout on approach-circuit must follow real loop road past rejoin'
  );

  // Also test 2-lap approach-into-circuit
  const approach2Lap = buildApproachIntoCircuitCourse(2);
  const spline2 = new CourseSpline3D(approach2Lap);
  assert.equal(spline2.circuitMode, 'approach-circuit');
  assert.equal(spline2.leadOutM, 0);
  assert.ok(spline2.finalLapStartDistM > spline2.circuitRejoinDistM + 3000);
});

test('Out-and-back GPX and linear point-to-point courses stay point-to-point with normal start/end aprons', () => {
  const outAndBack = buildOutAndBackCourse();
  const splineOB = new CourseSpline3D(outAndBack);
  assert.equal(
    splineOB.circuitMode,
    'point-to-point',
    'Out-and-back returning in opposite direction must NOT be misclassified as a closed loop'
  );
  assert.equal(splineOB.leadInM, DEFAULT_LEAD_IN_METERS);
  assert.equal(splineOB.leadOutM, DEFAULT_LEAD_OUT_METERS);
  assert.equal(splineOB.hasWrappedLeadIn, false);
  assert.equal(splineOB.hasWrappedLeadOut, false);

  const splineClassic = new CourseSpline3D(CLASSIC_ROUTE);
  assert.equal(splineClassic.circuitMode, 'point-to-point');
  assert.equal(splineClassic.leadInM, DEFAULT_LEAD_IN_METERS);
  assert.equal(splineClassic.leadOutM, DEFAULT_LEAD_OUT_METERS);
});

test('Multi-lap closed circuits with vertical seam offsets keep monotonic finish progression and upright above-road riders', () => {
  // 1. Deterministic synthetic 2-lap loop with 0.9m vertical discontinuity across the finish seam
  const base1Lap = buildClosedLoopCourse({ radiusM: 420, gpsGapM: 0, id: 'synth-2lap-seam' });
  const twoLapSynth = buildMultiLapRoute(base1Lap, 2);
  twoLapSynth.gpxProfile = {
    ...twoLapSynth.gpxProfile!,
    points: twoLapSynth.gpxProfile!.points.map((pt, idx, arr) =>
      idx >= arr.length - 6
        ? { ...pt, rawElevationM: pt.rawElevationM - 0.9, smoothedElevationM: pt.smoothedElevationM - 0.9 }
        : pt
    ),
  };

  const base4Lap = buildClosedLoopCourse({ radiusM: 210, gpsGapM: 0, id: 'synth-4lap-seam' });
  const fourLapSynth = buildMultiLapRoute(base4Lap, 4);

  const routesToVerify: Array<{ label: string; course: CourseRoute; seamDists?: number[] }> = [
    { label: 'synthetic-2lap-vertical-seam', course: twoLapSynth },
    {
      label: 'synthetic-4lap-all-seams',
      course: fourLapSynth,
      seamDists: [
        base4Lap.totalDistanceKm * 1000,
        base4Lap.totalDistanceKm * 2000,
        base4Lap.totalDistanceKm * 3000,
        fourLapSynth.totalDistanceKm * 1000,
      ],
    },
  ];
  const scheldePath = path.resolve('public/assets/aistudio/scheldeprijs-2-laps.route_3e59249c.json');
  if (fs.existsSync(scheldePath)) {
    const raw = JSON.parse(fs.readFileSync(scheldePath, 'utf8'));
    if (raw?.route) {
      routesToVerify.push({ label: 'scheldeprijs-2-laps', course: raw.route as CourseRoute });
    }
  }
  const byronPath = path.resolve('public/assets/aistudio/byron-bay-australia.route_1e86efa6.json');
  if (fs.existsSync(byronPath)) {
    const raw = JSON.parse(fs.readFileSync(byronPath, 'utf8'));
    if (raw?.route) {
      routesToVerify.push({
        label: 'byron-bay-4-laps',
        course: raw.route as CourseRoute,
        seamDists: [1220, 2440, 3660, 4880],
      });
    }
  }

  for (const { label, course, seamDists } of routesToVerify) {
    const spline = new CourseSpline3D(course);
    const totalM = spline.totalDistanceM;
    const checkSeams = seamDists ?? [totalM];
    const fFront = createRoadFrame3D();
    const fRear = createRoadFrame3D();

    let minWheelbaseHorizM = Infinity;
    for (const seamM of checkSeams) {
      for (let d = seamM - 15; d <= seamM + 15; d += 0.5) {
        spline.sampleRoadFrame(d + 0.5, 0, fFront);
        spline.sampleRoadFrame(d - 0.5, 0, fRear);
        const horiz = Math.hypot(
          fFront.position.x - fRear.position.x,
          fFront.position.z - fRear.position.z
        );
        if (horiz < minWheelbaseHorizM) minWheelbaseHorizM = horiz;
      }
    }
    assert.ok(
      minWheelbaseHorizM > 0.9,
      `${label}: expected horizontal 1m wheelbase progress > 0.90m across all lap seams, got ${minWheelbaseHorizM.toFixed(4)}m`
    );

    const meshes = buildCourseRoadMeshes(spline, course, undefined, undefined, undefined, {
      qualityTier: 'medium',
    });
    meshes.root.updateMatrixWorld(true);
    const raycaster = new THREE.Raycaster();
    const peloton = new PelotonRenderer3D();
    peloton.root.position.y = ROAD_SURFACE_ELEV_M;

    const frame = createRoadFrame3D();
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    const up = new THREE.Vector3();
    const fwd = new THREE.Vector3();

    let minUpY = Infinity;
    let minFwdY = Infinity;
    let minRoadClearanceM = Infinity;

    for (const seamM of checkSeams) {
      for (let d = seamM - 55; d <= seamM + 30; d += 1.0) {
        const rider = {
          id: 'p1',
          name: 'Player',
          isPlayer: true,
          distance: d,
          lane3dM: 0,
          speed: 12,
          powerWatts: 300,
          ftp: 300,
          cadenceRpm: 90,
          draftSavedWatts: 0,
          position: 1,
          teamId: 't1',
          jerseyColor: '#ff0000',
          accentColor: '#ffffff',
          skinTone: '#e0b090',
          helmetColor: '#111111',
          hairColor: '#222222',
          bikeColor: '#111111',
        } as unknown as Parameters<PelotonRenderer3D['update']>[0][number];

        peloton.update([rider], spline, 'p1', 0.05, false, null, totalM, undefined, null, course);
        spline.sampleRoadFrame(d, 0, frame);

        (peloton as unknown as { bikeFrameMesh: THREE.InstancedMesh }).bikeFrameMesh.getMatrixAt(0, mat);
        mat.decompose(pos, quat, scale);
        up.set(0, 1, 0).applyQuaternion(quat);
        fwd.set(0, 0, 1).applyQuaternion(quat);
        if (up.y < minUpY) minUpY = up.y;
        if (fwd.y < minFwdY) minFwdY = fwd.y;

        const worldBikeY = pos.y + ROAD_SURFACE_ELEV_M;
        raycaster.set(new THREE.Vector3(pos.x, worldBikeY + 8, pos.z), new THREE.Vector3(0, -1, 0));
        const roadHits = raycaster
          .intersectObject(meshes.root, true)
          .filter(
            (h) =>
              h.object.name.startsWith('road-ribbon') &&
              Math.abs(h.point.y - (frame.position.y + ROAD_SURFACE_ELEV_M)) < 0.8
          );
        if (roadHits.length > 0) {
          const roadY = Math.max(...roadHits.map((h) => h.point.y));
          const clearance = worldBikeY - roadY;
          if (clearance < minRoadClearanceM) minRoadClearanceM = clearance;
        }
      }
    }

    assert.ok(minUpY > 0.95, `${label}: riders must stay upright across all lap seams (minUpY=${minUpY.toFixed(3)})`);
    assert.ok(minFwdY > -0.15, `${label}: riders must not pitch nose-down across all lap seams (minFwdY=${minFwdY.toFixed(3)})`);
    assert.ok(
      minRoadClearanceM > 0.005,
      `${label}: bike base must stay strictly above road ribbon across all lap seams (minClearance=${minRoadClearanceM.toFixed(4)}m)`
    );

    meshes.dispose();
    peloton.dispose();
  }
});
