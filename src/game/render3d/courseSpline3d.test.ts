/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  computeHairpinCrossSectionLimits,
  CourseSpline3D,
  createHairpinCrossSectionLimits,
  createRoadFrame3D,
  DEFAULT_LEAD_IN_METERS,
  DEFAULT_LEAD_OUT_METERS,
} from './courseSpline3d.ts';
import {
  buildCourseRoadMeshes,
  CENTER_DASH_CYCLE_M,
  ROAD_MARKING_Y_OFFSET_M,
  ROAD_SURFACE_ELEV_M,
} from './roadMeshBuilder.ts';
import { ALPINE_ROUTE, CLASSIC_ROUTE } from '../track.ts';
import { CourseRoute, GpxTrackPoint } from '../types.ts';

function dot(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function mag(v: { x: number; y: number; z: number }): number {
  return Math.hypot(v.x, v.y, v.z);
}

test('CourseSpline3D builds deterministic sweeping synthetic curves with lead-in/lead-out and orthonormal frames', () => {
  const splineA = new CourseSpline3D(CLASSIC_ROUTE);
  const splineB = new CourseSpline3D(CLASSIC_ROUTE);
  const splineAlpine = new CourseSpline3D(ALPINE_ROUTE);

  assert.equal(splineA.isGpxSourced, false);
  assert.equal(splineA.minDistM, -DEFAULT_LEAD_IN_METERS);
  assert.ok(splineA.maxDistM >= CLASSIC_ROUTE.totalDistanceKm * 1000 + DEFAULT_LEAD_OUT_METERS);

  const frameA = createRoadFrame3D();
  const frameB = createRoadFrame3D();
  const frameC = createRoadFrame3D();

  // Deterministic across runs for same course ID
  for (const d of [-100, 0, 1250, 15430, 27000, 48500, 48650]) {
    splineA.sampleRoadFrame(d, 0, frameA);
    splineB.sampleRoadFrame(d, 0, frameB);
    assert.equal(frameA.position.x, frameB.position.x);
    assert.equal(frameA.position.y, frameB.position.y);
    assert.equal(frameA.position.z, frameB.position.z);

    // Orthonormality checks
    assert.ok(Math.abs(mag(frameA.tangent) - 1) < 1e-4, `tangent unit length at ${d}m`);
    assert.ok(Math.abs(mag(frameA.right) - 1) < 1e-4, `right unit length at ${d}m`);
    assert.ok(Math.abs(mag(frameA.up) - 1) < 1e-4, `up unit length at ${d}m`);
    assert.ok(Math.abs(frameA.right.y) < 1e-6, `right stays horizontal at ${d}m`);
    assert.ok(Math.abs(dot(frameA.tangent, frameA.right)) < 1e-4, `tangent perp right at ${d}m`);
    assert.ok(Math.abs(dot(frameA.tangent, frameA.up)) < 1e-4, `tangent perp up at ${d}m`);
    assert.ok(Math.abs(dot(frameA.right, frameA.up)) < 1e-4, `right perp up at ${d}m`);
    assert.ok(frameA.up.y > 0.9, `surface normal points upward at ${d}m`);
  }

  // Different course IDs yield distinct lateral geometry
  splineA.sampleRoadFrame(5000, 0, frameA);
  splineAlpine.sampleRoadFrame(5000, 0, frameC);
  assert.ok(Math.hypot(frameA.position.x - frameC.position.x, frameA.position.z - frameC.position.z) > 10);

  // Col Climb sector (25-29km @ 8%) reflects positive grade and substantial elevation gain
  splineA.sampleRoadFrame(27000, 0, frameA);
  assert.ok(frameA.grade > 0.06 && frameA.grade < 0.10, `expected ~8% grade on Col, got ${frameA.grade}`);
  assert.ok(frameA.position.y > 100, `expected climb elevation gain, got ${frameA.position.y}`);
});

test('CourseSpline3D projects GPX coordinates with cos(meanLat) scaling and signed curvature', () => {
  // Build a clean 90-degree right-turning arc from North -> East at lat 45°N
  const lat0 = 45.0;
  const lon0 = 6.0;
  const radiusM = 300;
  const metersPerDegLat = 111194.92664455873;
  const cos45 = Math.cos((lat0 * Math.PI) / 180);

  const trackPoints: GpxTrackPoint[] = [];
  const totalSteps = 60;
  for (let i = 0; i <= totalSteps; i++) {
    const theta = (i / totalSteps) * (Math.PI / 2); // 0 -> 90 deg turning right (North to East)
    // Center of circle is at (east=+R, north=0)
    const eastM = radiusM * (1 - Math.cos(theta));
    const northM = radiusM * Math.sin(theta);
    const lat = lat0 + northM / metersPerDegLat;
    const lon = lon0 + eastM / (metersPerDegLat * cos45);
    const distM = radiusM * theta;
    trackPoints.push({
      lat,
      lon,
      ele: 500 + distM * 0.05,
      cumulativeDistanceMeters: distM,
    });
  }

  const totalDistKm = (radiusM * (Math.PI / 2)) / 1000;
  const gpxCourse: CourseRoute = {
    id: 'test-gpx-right-turn',
    name: 'Test GPX Arc',
    description: 'Quarter circle right turn',
    totalDistanceKm: totalDistKm,
    totalAscentMeters: 24,
    maxGradient: 0.05,
    sectors: [
      {
        id: 's1',
        name: 'Climb Arc',
        startKm: 0,
        endKm: totalDistKm,
        description: '',
        avgGradient: 0.05,
        maxGradient: 0.05,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(gpxCourse);
  assert.equal(spline.isGpxSourced, true);

  const midFrame = createRoadFrame3D();
  spline.sampleRoadFrame((totalDistKm * 1000) * 0.5, 0, midFrame);

  // Midpoint of quarter-circle arc turning North -> East should have positive (right) curvature ~ 1/300 rad/m
  assert.ok(
    midFrame.curvature > 0.002 && midFrame.curvature < 0.005,
    `expected right-turn curvature ~0.00333 rad/m, got ${midFrame.curvature}`
  );

  // Check lateral laneOffsetM shifts exact distance along right vector
  const offsetFrame = createRoadFrame3D();
  spline.sampleRoadFrame(200, 2.5, offsetFrame);
  spline.sampleRoadFrame(200, 0, midFrame);
  const dx = offsetFrame.position.x - midFrame.position.x;
  const dz = offsetFrame.position.z - midFrame.position.z;
  assert.ok(Math.abs(Math.hypot(dx, dz) - 2.5) < 1e-4);
  assert.ok(Math.abs(dx - midFrame.right.x * 2.5) < 1e-4);
  assert.ok(Math.abs(dz - midFrame.right.z * 2.5) < 1e-4);
});

test('CourseSpline3D smoothly interpolates coarse geoPoints spines via Catmull-Rom', () => {
  const course: CourseRoute = {
    id: 'test-geopoints-only',
    name: 'Coarse Geo Spine',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
    geoPoints: [
      [46.0, 7.0],
      [46.004, 7.002],
      [46.009, 7.001],
      [46.014, 7.005],
      [46.018, 7.003],
    ],
  };

  const spline = new CourseSpline3D(course);
  assert.equal(spline.isGpxSourced, true);
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(1000, 0, f);
  assert.ok(Number.isFinite(f.position.x) && Number.isFinite(f.position.z));
  assert.ok(Math.abs(mag(f.tangent) - 1) < 1e-4);
});

function buildLocalMetersGpxCourse(
  id: string,
  ptsMeters: Array<{ eastM: number; northM: number; eleM?: number }>
): CourseRoute {
  const lat0 = 45.0;
  const lon0 = 6.0;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  let cumM = 0;
  const gpxTrackPoints: GpxTrackPoint[] = ptsMeters.map((p, idx) => {
    if (idx > 0) {
      const prev = ptsMeters[idx - 1];
      cumM += Math.hypot(p.eastM - prev.eastM, p.northM - prev.northM);
    }
    return {
      lat: lat0 + p.northM / metersPerDegLat,
      lon: lon0 + p.eastM / (metersPerDegLat * cosLat),
      ele: p.eleM ?? 500,
      cumulativeDistanceMeters: cumM,
    };
  });

  const totalDistanceKm = cumM / 1000;
  return {
    id,
    name: id,
    description: 'Synthetic GPX test course',
    totalDistanceKm,
    totalAscentMeters: 20,
    maxGradient: 0.06,
    sectors: [
      {
        id: 'tarmac-all',
        name: 'Road',
        startKm: 0,
        endKm: totalDistanceKm,
        description: '',
        avgGradient: 0,
        maxGradient: 0.06,
        terrainStyle: 'steady',
        roadType: 'tarmac',
      },
    ],
    gpxTrackPoints,
  };
}

function collectGroupMeshes(group: THREE.Object3D | undefined): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  if (!group) return out;
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) out.push(obj);
  });
  return out;
}

function countGroupTriangles(group: THREE.Object3D | undefined): number {
  let tris = 0;
  for (const m of collectGroupMeshes(group)) {
    const idx = m.geometry.getIndex();
    tris += idx ? idx.count / 3 : m.geometry.getAttribute('position').count / 3;
  }
  return tris;
}

test('CourseSpline3D centripetal Catmull-Rom resists uneven GPX overshoot and matches arc-length queries', () => {
  const course = buildLocalMetersGpxCourse('test-uneven-catmull-rom', [
    { eastM: 0, northM: 0, eleM: 400 },
    { eastM: 0, northM: 110, eleM: 402 },
    { eastM: 0, northM: 115, eleM: 402.2 },
    { eastM: 4, northM: 121, eleM: 402.5 },
    { eastM: 14, northM: 127, eleM: 403 },
    { eastM: 32, northM: 132, eleM: 404 },
    { eastM: 140, northM: 135, eleM: 406 },
  ]);

  const spline = new CourseSpline3D(course);
  const frame = createRoadFrame3D();
  const pt = new THREE.Vector3();
  const tan = new THREE.Vector3();

  for (let d = 0; d <= spline.totalDistanceM; d += 2.5) {
    spline.sampleRoadFrame(d, 0, frame);
    assert.ok(Math.abs(frame.curvature) < 0.25, `expected bounded curvature at ${d}m, got ${frame.curvature}`);
    assert.ok(Math.abs(frame.right.y) < 1e-6, `expected horizontal right vector at ${d}m`);

    spline.getPointAtDistance(d, pt);
    spline.getTangentAtDistance(d, tan);
    assert.ok(Math.hypot(pt.x - frame.position.x, pt.y - frame.position.y, pt.z - frame.position.z) < 1e-4);
    assert.ok(Math.hypot(tan.x - frame.tangent.x, tan.y - frame.tangent.y, tan.z - frame.tangent.z) < 1e-4);
  }
});

test('Adaptive road subdivision scales by quality preset while keeping straightaways coarse', () => {
  const pts: Array<{ eastM: number; northM: number; eleM: number }> = [];
  for (let n = 0; n <= 480; n += 30) {
    pts.push({ eastM: 0, northM: n, eleM: 500 });
  }
  const curveRadius = 18;
  const curveSteps = 32;
  for (let i = 1; i <= curveSteps; i++) {
    const theta = (i / curveSteps) * Math.PI;
    pts.push({
      eastM: curveRadius * (1 - Math.cos(theta)),
      northM: 480 + curveRadius * Math.sin(theta),
      eleM: 500 + (i / curveSteps) * 4,
    });
  }
  for (let n = 450; n >= 0; n -= 30) {
    pts.push({ eastM: curveRadius * 2, northM: n, eleM: 504 });
  }

  const course = buildLocalMetersGpxCourse('test-adaptive-quality', pts);
  const spline = new CourseSpline3D(course);

  const stFull = spline.buildAdaptiveStations({ qualityTier: 'high' });
  const stMed = spline.buildAdaptiveStations({ qualityTier: 'medium' });
  const stLow = spline.buildAdaptiveStations({ qualityTier: 'low' });

  assert.ok(stFull.count > stMed.count && stMed.count > stLow.count, `expected full (${stFull.count}) > medium (${stMed.count}) > low (${stLow.count})`);

  // Verify straightaway spacing stays coarse (~10-15m) even on 'full'
  const straightSteps: number[] = [];
  const curveStepsFull: number[] = [];
  for (let i = 1; i < stFull.count; i++) {
    const d0 = stFull.distM[i - 1];
    const d1 = stFull.distM[i];
    const step = d1 - d0;
    if (d0 >= 80 && d1 <= 420) straightSteps.push(step);
    if (d0 >= 485 && d1 <= 535) curveStepsFull.push(step);
  }
  const avgStraight = straightSteps.reduce((a, b) => a + b, 0) / Math.max(1, straightSteps.length);
  const minCurve = Math.min(...curveStepsFull);
  assert.ok(avgStraight >= 9.0, `expected coarse straightaway spacing >= 9m, got ${avgStraight.toFixed(2)}m`);
  assert.ok(minCurve <= 3.5, `expected subdivided bend spacing <= 3.5m on full, got ${minCurve.toFixed(2)}m`);

  const built = buildCourseRoadMeshes(spline, course, undefined, undefined, undefined, {
    qualityTier: 'high',
  });
  try {
    const ribbonGroup = built.root.getObjectByName('road-ribbon');
    const fullTris = countGroupTriangles(ribbonGroup);
    const fullStations = built.getRoadStationCount();
    assert.equal(built.getGraphicsPreset(), 'high');

    built.setGraphicsPreset('medium');
    const medTris = countGroupTriangles(ribbonGroup);
    const medStations = built.getRoadStationCount();
    assert.equal(built.getGraphicsPreset(), 'medium');

    built.setGraphicsPreset('low');
    const lowTris = countGroupTriangles(ribbonGroup);
    const lowStations = built.getRoadStationCount();
    assert.equal(built.getGraphicsPreset(), 'low');

    assert.ok(fullStations > medStations && medStations > lowStations);
    assert.ok(fullTris > medTris && medTris > lowTris, `expected ribbon tris high (${fullTris}) > medium (${medTris}) > low (${lowTris})`);
  } finally {
    built.dispose();
  }
});

test('Hairpin inner-radius clamp prevents self-intersection across ribbon, markings, walls, guardrails, and verge', () => {
  const limits = createHairpinCrossSectionLimits();
  computeHairpinCrossSectionLimits(0.2, 3.75, 0.24, 0.65, 12.25, limits);
  assert.ok(limits.rightRoadHalfW < 3.75, 'expected inner road edge clamped on R=5m turn');
  assert.ok(limits.rightBarrierLatM <= 5.0 - 0.5, 'expected inner guardrail lat clamped inside R=5m');
  assert.ok(limits.rightWallScale < 1.0, 'expected inner retaining wall parapet scaled down on R=5m turn');
  assert.ok(limits.rightMaxVergeReachM < 12.25, 'expected inner verge reach clamped on R=5m turn');

  // 2.8km course so the R=5.0m hairpin (~850m) sits well outside Start [0..140] and Finish [1600..2800] chutes
  const pts: Array<{ eastM: number; northM: number; eleM: number }> = [];
  for (let n = 0; n <= 850; n += 50) {
    pts.push({ eastM: 0, northM: n, eleM: 600 + n * 0.04 });
  }
  const rHairpin = 5.0;
  for (let i = 1; i <= 24; i++) {
    const theta = (i / 24) * Math.PI;
    pts.push({
      eastM: rHairpin * (1 - Math.cos(theta)),
      northM: 850 + rHairpin * Math.sin(theta),
      eleM: 634 + (i / 24) * 1.2,
    });
  }
  for (let n = 800; n >= -1100; n -= 50) {
    pts.push({
      eastM: rHairpin * 2,
      northM: n,
      eleM: 635.2 + ((850 - n) / 1950) * 60,
    });
  }

  const course = buildLocalMetersGpxCourse('test-hairpin-clamp', pts);
  const spline = new CourseSpline3D(course);
  const stations = spline.buildAdaptiveStations({ qualityTier: 'high' });

  const assertStripForwardProgression = (
    geom: THREE.BufferGeometry | null | undefined,
    rowStride: number,
    innerColOffset: number,
    label: string
  ) => {
    assert.ok(geom, `expected geometry for ${label}`);
    const pos = geom.getAttribute('position') as THREE.BufferAttribute;
    let backwardCount = 0;
    const rows = Math.floor(pos.count / rowStride);
    assert.ok(rows >= 8);
    for (let r = 1; r < rows && r < stations.count; r++) {
      const i0 = (r - 1) * rowStride + innerColOffset;
      const i1 = r * rowStride + innerColOffset;
      const dx = pos.getX(i1) - pos.getX(i0);
      const dz = pos.getZ(i1) - pos.getZ(i0);
      if (Math.hypot(dx, dz) < 1e-4) continue;
      const d = dx * stations.tanX[r - 1] + dz * stations.tanZ[r - 1];
      if (d <= 0) backwardCount++;
    }
    assert.equal(backwardCount, 0, `${label} had ${backwardCount} backward-folded inner edges`);
  };

  // Case A: Retaining wall + verge on tight hairpin (Chunk 0 spans -180..~1420m covering the 850m hairpin)
  const wallBuilt = buildCourseRoadMeshes(
    spline,
    course,
    undefined,
    (x, z) => {
      const hit = spline.queryNearestRoad(x, z);
      if (!hit) return 0;
      return hit.distAlongCourseM >= 820 && hit.distAlongCourseM <= 900 && hit.distToCenterM > 4.2
        ? hit.roadY - 8.0
        : hit.roadY - 0.1;
    },
    (x, z) => {
      const hit = spline.queryNearestRoad(x, z);
      if (!hit) return 0;
      return hit.distAlongCourseM >= 820 && hit.distAlongCourseM <= 900 && hit.distToCenterM > 4.2
        ? hit.roadY - 8.0
        : hit.roadY;
    },
    { qualityTier: 'high' }
  );
  try {
    const ribbonMesh = collectGroupMeshes(wallBuilt.root.getObjectByName('road-ribbon'))[0];
    const markingsMesh = collectGroupMeshes(wallBuilt.root.getObjectByName('road-markings'))[0];
    const vergeMesh = collectGroupMeshes(wallBuilt.root.getObjectByName('road-verge-apron'))[0];
    const wallMeshes = collectGroupMeshes(wallBuilt.root.getObjectByName('road-retaining-walls'));
    assertStripForwardProgression(ribbonMesh?.geometry, 5, 4, 'ribbon-inner-right');
    assertStripForwardProgression(markingsMesh?.geometry, 6, 5, 'markings-inner-right');
    assertStripForwardProgression(vergeMesh?.geometry, 10, 5, 'verge-inner-right');
    assertStripForwardProgression(vergeMesh?.geometry, 10, 9, 'verge-outer-right');
    assert.ok(wallMeshes.length >= 1, 'expected retaining wall mesh on steep hairpin');
    for (const wm of wallMeshes) {
      const idx = wm.geometry.getIndex()!;
      const pos = wm.geometry.getAttribute('position') as THREE.BufferAttribute;
      assert.ok(idx.count > 0 && pos.count > 0);
      for (let i = 0; i < pos.count; i++) {
        assert.ok(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)));
      }
    }
  } finally {
    wallBuilt.dispose();
  }

  // Case B: Bridge guardrail on tight hairpin
  const railBuilt = buildCourseRoadMeshes(spline, course, undefined, undefined, undefined, {
    qualityTier: 'high',
    bridgeSpanChecker: (d) => d >= 820 && d <= 900,
  });
  try {
    assert.ok(railBuilt.guardrailChunkCount >= 1, 'expected continuous guardrail chunk on hairpin bridge');
    const railMeshes = collectGroupMeshes(railBuilt.root.getObjectByName('road-guardrails'));
    assert.ok(railMeshes.length >= 1);
    for (const rm of railMeshes) {
      const pos = rm.geometry.getAttribute('position') as THREE.BufferAttribute;
      const norm = rm.geometry.getAttribute('normal') as THREE.BufferAttribute;
      assert.ok(pos.count > 0 && norm.count === pos.count);
      for (let i = 0; i < pos.count; i++) {
        assert.ok(Number.isFinite(norm.getX(i)) && Number.isFinite(norm.getY(i)) && Number.isFinite(norm.getZ(i)));
      }
    }
  } finally {
    railBuilt.dispose();
  }
});

test('Smooth longitudinal normals, sharp cross-section creases, lifted markings, and uniform arc-length UVs', () => {
  // ~2.84km course with Curve 1 (~800..869m, bridge guardrail) & Curve 2 (~1169..1238m, cliff retaining wall)
  // Both curves sit cleanly outside Start [0..140] and Finish [1638..2838] chutes.
  const pts: Array<{ eastM: number; northM: number; eleM: number }> = [];
  for (let n = 0; n <= 800; n += 50) {
    pts.push({ eastM: 0, northM: n, eleM: 500 + n * 0.03 });
  }
  const rCurve = 22;
  const curveSteps = 32;
  for (let i = 1; i <= curveSteps; i++) {
    const theta = (i / curveSteps) * Math.PI;
    pts.push({
      eastM: rCurve * (1 - Math.cos(theta)),
      northM: 800 + rCurve * Math.sin(theta),
      eleM: 524 + (i / curveSteps) * 2,
    });
  }
  for (let n = 750; n >= 500; n -= 50) {
    pts.push({ eastM: rCurve * 2, northM: n, eleM: 526 + ((800 - n) / 300) * 6 });
  }
  for (let i = 1; i <= curveSteps; i++) {
    const theta = (i / curveSteps) * Math.PI;
    pts.push({
      eastM: rCurve * 2 + rCurve * (1 - Math.cos(theta)),
      northM: 500 - rCurve * Math.sin(theta),
      eleM: 532 + (i / curveSteps) * 2,
    });
  }
  for (let n = 550; n <= 2100; n += 50) {
    pts.push({ eastM: rCurve * 4, northM: n, eleM: 534 + ((n - 500) / 1600) * 30 });
  }

  const course = buildLocalMetersGpxCourse('test-normals-uv-markings', pts);
  const spline = new CourseSpline3D(course);
  const stations = spline.buildAdaptiveStations({ qualityTier: 'high' });

  const built = buildCourseRoadMeshes(
    spline,
    course,
    undefined,
    (x, z) => {
      const hit = spline.queryNearestRoad(x, z);
      if (!hit) return 0;
      if (hit.distAlongCourseM >= 1140 && hit.distAlongCourseM <= 1280 && hit.distToCenterM > 4.0) {
        return hit.roadY - 12.0;
      }
      return hit.roadY;
    },
    (x, z) => {
      const hit = spline.queryNearestRoad(x, z);
      if (!hit) return 0;
      if (hit.distAlongCourseM >= 1140 && hit.distAlongCourseM <= 1280 && hit.distToCenterM > 4.0) {
        return hit.roadY - 12.0;
      }
      return hit.roadY;
    },
    {
      qualityTier: 'high',
      bridgeSpanChecker: (d) => d >= 770 && d <= 895,
    }
  );

  try {
    // 1. Lifted markings & arc-length dash UV uniformity across straightaways & bends across all chunks
    const markingsMeshes = collectGroupMeshes(built.root.getObjectByName('road-markings'));
    assert.ok(markingsMeshes.length >= 1, 'expected road-markings meshes');
    const markingsMat = markingsMeshes[0].material as THREE.MeshLambertMaterial;
    assert.equal(markingsMat.polygonOffset, true);
    assert.equal(markingsMat.fog, true);

    let stationCursor = 0;
    for (const markingsMesh of markingsMeshes) {
      const markingsGeom = markingsMesh.geometry;
      const mPos = markingsGeom.getAttribute('position') as THREE.BufferAttribute;
      const mUv = markingsGeom.getAttribute('uv') as THREE.BufferAttribute;
      const mRows = mPos.count / 6;

      for (let r = 0; r < mRows; r++) {
        const gRow = stationCursor + r;
        const markingCenterY = mPos.getY(r * 6 + 2);
        const tarmacCenterY = stations.posY[gRow] + ROAD_SURFACE_ELEV_M;
        const lift = markingCenterY - tarmacCenterY;
        assert.ok(
          lift >= ROAD_MARKING_Y_OFFSET_M - 0.002 && lift <= ROAD_MARKING_Y_OFFSET_M + 0.005,
          `expected lifted road marking at global row ${gRow}, got lift=${lift}`
        );
      }

      for (let r = 1; r < mRows; r++) {
        const gRow = stationCursor + r;
        const ds = stations.arcLengthM[gRow] - stations.arcLengthM[gRow - 1];
        if (ds < 0.25) continue;
        const dv = mUv.getY(r * 6 + 2) - mUv.getY((r - 1) * 6 + 2);
        const uvRate = dv / ds;
        const expectedRate = 1.0 / CENTER_DASH_CYCLE_M;
        assert.ok(
          Math.abs(uvRate - expectedRate) < 1e-4,
          `expected constant arc-length dash UV rate ${expectedRate}, got ${uvRate} at row ${gRow}`
        );
      }

      stationCursor += mRows - 1;
    }

    // 2. Smooth curve normals + sharp cross-section creases on guardrails & retaining walls
    const assertCreasesAndCurveSmoothness = (meshes: THREE.Mesh[], label: string) => {
      assert.ok(meshes.length >= 1, `expected ${label} meshes`);
      let sharpCreaseCount = 0;
      let smoothCurvingEdges = 0;

      for (const mesh of meshes) {
        const mat = mesh.material as THREE.MeshLambertMaterial;
        assert.equal(mat.fog, true, `${label} material must use scene fog`);
        const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const norm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
        const idx = mesh.geometry.getIndex()!;

        const buckets = new Map<string, number[]>();
        for (let i = 0; i < pos.count; i++) {
          const key = `${Math.round(pos.getX(i) * 100)},${Math.round(pos.getY(i) * 100)},${Math.round(pos.getZ(i) * 100)}`;
          let arr = buckets.get(key);
          if (!arr) {
            arr = [];
            buckets.set(key, arr);
          }
          arr.push(i);
        }
        for (const indices of buckets.values()) {
          if (indices.length < 2) continue;
          for (let a = 0; a < indices.length; a++) {
            for (let b = a + 1; b < indices.length; b++) {
              const ia = indices[a];
              const ib = indices[b];
              const d =
                norm.getX(ia) * norm.getX(ib) +
                norm.getY(ia) * norm.getY(ib) +
                norm.getZ(ia) * norm.getZ(ib);
              if (Math.abs(d) < 0.25) {
                sharpCreaseCount++;
              }
            }
          }
        }

        for (let t = 0; t < idx.count; t += 3) {
          const va = idx.getX(t);
          const vb = idx.getX(t + 1);
          const vc = idx.getX(t + 2);
          const pairs: Array<[number, number]> = [
            [va, vb],
            [vb, vc],
            [vc, va],
          ];
          for (const [u, v] of pairs) {
            const dNorm =
              norm.getX(u) * norm.getX(v) +
              norm.getY(u) * norm.getY(v) +
              norm.getZ(u) * norm.getZ(v);
            const sep = Math.hypot(
              pos.getX(u) - pos.getX(v),
              pos.getY(u) - pos.getY(v),
              pos.getZ(u) - pos.getZ(v)
            );
            if (sep > 0.6 && dNorm > 0.9 && dNorm < 0.99999) {
              smoothCurvingEdges++;
            }
          }
        }
      }

      assert.ok(sharpCreaseCount > 10, `${label} expected sharp cross-section creases, got ${sharpCreaseCount}`);
      assert.ok(
        smoothCurvingEdges > 5,
        `${label} expected smooth longitudinal curve normal transitions, got ${smoothCurvingEdges}`
      );
    };

    const railMeshes = collectGroupMeshes(built.root.getObjectByName('road-guardrails'));
    const wallMeshes = collectGroupMeshes(built.root.getObjectByName('road-retaining-walls'));
    assertCreasesAndCurveSmoothness(railMeshes, 'road-guardrails');
    assertCreasesAndCurveSmoothness(wallMeshes, 'road-retaining-walls');
  } finally {
    built.dispose();
  }
});

test('CourseSpline3D maintains C1 vertical/heading continuity across knots and computes smooth lookahead turn curvature', () => {
  const radiusM = 120;
  const arcHalfLen = radiusM * (Math.PI / 2); // ~188.5m right arc followed by ~188.5m left arc
  const totalDistM = arcHalfLen * 2;
  const metersPerDegLat = 111195;
  const lat0 = 45.0;
  const lon0 = 6.0;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const trackPoints: GpxTrackPoint[] = [];
  const ptCount = 120;
  for (let i = 0; i <= ptCount; i++) {
    const s = (i / ptCount) * totalDistM;
    let eastM: number;
    let northM: number;
    if (s <= arcHalfLen) {
      const th = s / radiusM;
      eastM = radiusM * (1 - Math.cos(th));
      northM = radiusM * Math.sin(th);
    } else {
      const th = (s - arcHalfLen) / radiusM;
      eastM = radiusM + radiusM * Math.sin(th);
      northM = radiusM + radiusM * (1 - Math.cos(th));
    }
    const ele = 400 + 25 * Math.sin((s / totalDistM) * Math.PI * 4);
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele,
      cumulativeDistanceMeters: s,
    });
  }

  const course: CourseRoute = {
    id: 'test-c1-s-curve',
    name: 'Test C1 S-Curve',
    description: 'Rolling right-left S-curve',
    totalDistanceKm: totalDistM / 1000,
    totalAscentMeters: 80,
    maxGradient: 0.12,
    sectors: [
      {
        id: 's1',
        name: 'S-Bend',
        startKm: 0,
        endKm: totalDistM / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0.12,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(course, { stepMeters: 2.5, leadInMeters: 0, leadOutMeters: 0 });
  const fMinus = createRoadFrame3D();
  const fPlus = createRoadFrame3D();

  // Verify C1 continuity of both horizontal heading and vertical elevation tangent across 2.5m knots
  for (let k = 10; k * 2.5 < totalDistM - 25; k++) {
    const knotDist = k * 2.5;
    spline.sampleRoadFrame(knotDist - 0.002, 0, fMinus);
    spline.sampleRoadFrame(knotDist + 0.002, 0, fPlus);

    assert.ok(
      Math.abs(fPlus.position.y - fMinus.position.y) < 0.005,
      `Y position must stay continuous across knot ${knotDist}m`
    );
    assert.ok(
      Math.abs(fPlus.tangent.y - fMinus.tangent.y) < 0.002,
      `vertical tangent.y must stay C1-continuous across knot ${knotDist}m (delta=${Math.abs(fPlus.tangent.y - fMinus.tangent.y)})`
    );
    const hDot = fPlus.tangent.x * fMinus.tangent.x + fPlus.tangent.z * fMinus.tangent.z;
    assert.ok(hDot > 0.9999, `horizontal tangent must stay C1-continuous across knot ${knotDist}m`);
  }

  // Verify smoothed ±6.5m lookahead turn curvature reports accurate signed curvature for right (+1/R) & left (-1/R) turns
  const rightMidCurv = spline.sampleSmoothedTurnCurvature(arcHalfLen * 0.5, 6.5);
  const leftMidCurv = spline.sampleSmoothedTurnCurvature(arcHalfLen * 1.5, 6.5);
  assert.ok(
    rightMidCurv > 0.0055 && rightMidCurv < 0.011,
    `expected right-arc curvature ~${(1 / radiusM).toFixed(4)} rad/m, got ${rightMidCurv.toFixed(5)}`
  );
  assert.ok(
    leftMidCurv < -0.0055 && leftMidCurv > -0.011,
    `expected left-arc curvature ~${(-1 / radiusM).toFixed(4)} rad/m, got ${leftMidCurv.toFixed(5)}`
  );

  // Sample curvature continuously at 0.25m steps across 2.5m sample knots: no step ticks
  let maxCurvStepDelta = 0;
  let prevCurv = spline.sampleSmoothedTurnCurvature(40, 6.5);
  for (let d = 40.25; d <= totalDistM - 40; d += 0.25) {
    const c = spline.sampleSmoothedTurnCurvature(d, 6.5);
    const delta = Math.abs(c - prevCurv);
    if (delta > maxCurvStepDelta) maxCurvStepDelta = delta;
    prevCurv = c;
  }
  assert.ok(
    maxCurvStepDelta < 0.0005,
    `smoothed lookahead curvature must change continuously across knots (maxDelta=${maxCurvStepDelta.toFixed(6)})`
  );
});

test('Multi-lap closed loop with fractional finish sample wraps across totalDistanceM with zero bunny-hop or seam step', () => {
  const lapLenM = 2001.35; // Intentionally non-multiple of stepM=4.0m
  const laps = 2;
  const totalDistM = lapLenM * laps; // 4002.7m -> fractional end sample
  const radiusM = lapLenM / (2 * Math.PI);
  const centerLat = 34.8697;
  const centerLon = -111.761;
  const mPerDegLat = 111132.954;
  const mPerDegLon = 111319.488 * Math.cos((centerLat * Math.PI) / 180);

  const trackPoints: GpxTrackPoint[] = [];
  const totalPts = 360;
  for (let i = 0; i <= totalPts; i++) {
    const frac = i / totalPts;
    const distM = frac * totalDistM;
    const theta = (distM / lapLenM) * Math.PI * 2;
    const x = radiusM * Math.cos(theta);
    const z = radiusM * Math.sin(theta);
    const ele = 1200 + Math.sin(theta) * 18 + Math.cos(2 * theta) * 6;
    trackPoints.push({
      lat: centerLat + z / mPerDegLat,
      lon: centerLon + x / mPerDegLon,
      ele,
      cumulativeDistanceMeters: distM,
    });
  }

  const course: CourseRoute = {
    id: 'multi-lap-fractional-loop-test',
    name: 'Multi-Lap Fractional Loop',
    description: '2-lap closed loop testing exact C0/C1 continuity at finish wrap',
    totalDistanceKm: totalDistM / 1000,
    totalAscentMeters: 60,
    maxGradient: 0.06,
    sectors: [
      {
        id: 's1',
        name: 'Circuit',
        startKm: 0,
        endKm: totalDistM / 1000,
        description: '',
        avgGradient: 0,
        maxGradient: 0.06,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(course, { stepMeters: 4.0, leadInMeters: 0, leadOutMeters: 0 });
  assert.equal(spline.circuitMode, 'closed-loop');

  const fBefore = createRoadFrame3D();
  const fAfter = createRoadFrame3D();
  spline.sampleRoadFrame(totalDistM - 0.002, 0, fBefore);
  spline.sampleRoadFrame(totalDistM + 0.002, 0, fAfter);

  const seamDistM = Math.hypot(
    fAfter.position.x - fBefore.position.x,
    fAfter.position.y - fBefore.position.y,
    fAfter.position.z - fBefore.position.z
  );
  assert.ok(
    seamDistM < 0.02,
    `Position across totalDistanceM wrap must be continuous (got ${seamDistM.toFixed(4)}m jump)`
  );
  assert.ok(
    Math.abs(fAfter.position.y - fBefore.position.y) < 0.005,
    `Elevation across totalDistanceM wrap must be continuous (got dY=${Math.abs(fAfter.position.y - fBefore.position.y).toFixed(4)}m)`
  );

  // Sweep a 1.1m wheelbase across the finish seam and assert zero bunny-hop crestLift spike
  const fMid = createRoadFrame3D();
  const fFront = createRoadFrame3D();
  const fRear = createRoadFrame3D();
  let maxCrestLift = 0;
  let maxStepDY = 0;
  let prevY = NaN;
  for (let d = totalDistM - 6.0; d <= totalDistM + 6.0; d += 0.1) {
    spline.sampleRoadFrame(d, 0, fMid);
    spline.sampleRoadFrame(d + 0.55, 0, fFront);
    spline.sampleRoadFrame(d - 0.55, 0, fRear);
    const midY = 0.5 * (fFront.position.y + fRear.position.y);
    const crestLift = Math.max(0, fMid.position.y - midY);
    if (crestLift > maxCrestLift) maxCrestLift = crestLift;
    if (Number.isFinite(prevY)) {
      const stepDY = Math.abs(fMid.position.y - prevY);
      if (stepDY > maxStepDY) maxStepDY = stepDY;
    }
    prevY = fMid.position.y;
  }

  assert.ok(
    maxCrestLift < 0.015,
    `Wheelbase crestLift across closed-loop finish seam must stay negligible (got ${maxCrestLift.toFixed(4)}m)`
  );
  assert.ok(
    maxStepDY < 0.025,
    `Per-0.1m elevation step across closed-loop finish seam must stay smooth (got ${maxStepDY.toFixed(4)}m)`
  );
});

test('Urban corner retaining walls emit sealed toe-skirts, end-curtains, zero transition verge gaps, and grounded sidewalk outer lips', () => {
  const pts: Array<{ eastM: number; northM: number; eleM: number }> = [];
  for (let n = 0; n <= 400; n += 25) {
    pts.push({ eastM: 0, northM: n, eleM: 120 + n * 0.04 });
  }
  const rTurn = 16;
  const turnSteps = 24;
  for (let i = 1; i <= turnSteps; i++) {
    const theta = (i / turnSteps) * (Math.PI * 0.5);
    pts.push({
      eastM: -rTurn * (1 - Math.cos(theta)),
      northM: 400 + rTurn * Math.sin(theta),
      eleM: 136 + (i / turnSteps) * 3.0,
    });
  }
  for (let e = 25; e <= 400; e += 25) {
    pts.push({ eastM: -rTurn - e, northM: 400 + rTurn, eleM: 139 + e * 0.02 });
  }

  const course = buildLocalMetersGpxCourse('urban-corner-wall-seam', pts);
  course.theme = 'city';
  const spline = new CourseSpline3D(course);
  const stations = spline.buildAdaptiveStations({ qualityTier: 'high' });

  // Steep drop on the inside of the left corner (~370..450m) triggering a corner retaining wall
  // surrounded by raised urban concrete sidewalks before and after the corner.
  const carvedSampler = (x: number, z: number): number => {
    const hit = spline.queryNearestRoad(x, z);
    if (!hit) return 0;
    if (hit.distAlongCourseM >= 380 && hit.distAlongCourseM <= 445 && hit.distToCenterM > 4.2) {
      return hit.roadY - 7.5;
    }
    return hit.roadY - 1.6;
  };
  const uncarvedSampler = (x: number, z: number): number => {
    const hit = spline.queryNearestRoad(x, z);
    if (!hit) return 0;
    if (hit.distAlongCourseM >= 380 && hit.distAlongCourseM <= 445 && hit.distToCenterM > 4.2) {
      return hit.roadY - 7.5;
    }
    return hit.roadY;
  };

  const built = buildCourseRoadMeshes(spline, course, 'city', carvedSampler, uncarvedSampler, {
    qualityTier: 'high',
    urbanIntensitySampler: () => 0.92,
    metroIntensitySampler: () => 0.90,
  });

  try {
    const wallMeshes = collectGroupMeshes(built.root.getObjectByName('road-retaining-walls'));
    const skirtMeshes = collectGroupMeshes(built.root.getObjectByName('road-wall-skirts'));
    const vergeMeshes = collectGroupMeshes(built.root.getObjectByName('road-verge-apron'));

    assert.ok(wallMeshes.length >= 1, 'expected retaining wall around steep urban corner');
    assert.ok(skirtMeshes.length >= 1, 'expected dedicated road-wall-skirts mesh for toe-skirt & transition curtains');
    assert.ok(vergeMeshes.length >= 1, 'expected urban sidewalk verge mesh');

    let skirtTriCount = 0;
    for (const sm of skirtMeshes) {
      const pos = sm.geometry.getAttribute('position') as THREE.BufferAttribute;
      const norm = sm.geometry.getAttribute('normal') as THREE.BufferAttribute;
      const idx = sm.geometry.getIndex()!;
      assert.ok(idx.count > 0 && pos.count > 0 && norm.count === pos.count);
      skirtTriCount += idx.count / 3;
      for (let i = 0; i < pos.count; i++) {
        assert.ok(
          Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)) && Number.isFinite(pos.getZ(i)),
          'wall skirt vertex positions must be finite'
        );
        assert.ok(
          Number.isFinite(norm.getX(i)) && Number.isFinite(norm.getY(i)) && Number.isFinite(norm.getZ(i)),
          'wall skirt vertex normals must be finite'
        );
      }
    }
    assert.ok(skirtTriCount >= 16, `expected sealed toe-skirt & transition curtain triangles, got ${skirtTriCount}`);

    // Verify urban sidewalk outer vertices (k=0 and k=9) plunge strictly below carved terrain Y
    // on non-wall sidewalk rows (no floating sidewalk lips above the -1.6m carved shelf).
    const vergeMesh = vergeMeshes[0];
    const vPos = vergeMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const vIdx = vergeMesh.geometry.getIndex()!;
    const emittedRowsLeftOuter = new Set<number>();
    const emittedRowsLeftMid = new Set<number>();
    for (let t = 0; t < vIdx.count; t += 3) {
      const i0 = vIdx.getX(t);
      const i1 = vIdx.getX(t + 1);
      const i2 = vIdx.getX(t + 2);
      const cols = [i0 % 10, i1 % 10, i2 % 10];
      const segRow = Math.min(Math.floor(i0 / 10), Math.floor(i1 / 10), Math.floor(i2 / 10));
      if (cols.includes(0) && cols.includes(1)) emittedRowsLeftOuter.add(segRow);
      if (cols.includes(1) && cols.includes(2)) emittedRowsLeftMid.add(segRow);
    }

    // Outside the retaining wall span, every sidewalk outer vertex must plunge below carved terrain
    let checkedSidewalkOuterVerts = 0;
    const rows = Math.min(Math.floor(vPos.count / 10), stations.count);
    for (let r = 0; r < rows; r++) {
      const d = stations.distM[r];
      if (d < 50 || (d > 355 && d < 470) || d > 750) continue;
      for (const k of [0, 9]) {
        const vi = r * 10 + k;
        const vx = vPos.getX(vi);
        const vy = vPos.getY(vi);
        const vz = vPos.getZ(vi);
        const carvedY = carvedSampler(vx, vz);
        assert.ok(
          vy <= carvedY - 0.85,
          `expected urban sidewalk outer lip k=${k} at d=${d.toFixed(1)}m to plunge below carvedY (${carvedY.toFixed(2)}), got ${vy.toFixed(2)}`
        );
        checkedSidewalkOuterVerts++;
      }
    }
    assert.ok(checkedSidewalkOuterVerts >= 20, 'expected to verify >=20 urban sidewalk outer vertices');

    // Verify transition segments adjacent to wall start/end were NOT skipped:
    // the gap in emitted left mid/outer quads must match only strictly interior wall segments
    // (never leaving a non-wall row disconnected from the wall boundary row).
    assert.ok(emittedRowsLeftOuter.size > 0 && emittedRowsLeftMid.size > 0);
    assert.equal(
      emittedRowsLeftOuter.size,
      emittedRowsLeftMid.size,
      'outer and mid left sidewalk quads must stay in exact 1:1 lockstep with zero orphaned half-segments'
    );
  } finally {
    built.dispose();
  }
});

test('Sharp 100-degree left GPX intersection bounded by 13.5m and 6.3m junction chords keeps R >= 8.0m and full 3.75m road width', () => {
  // Incoming 13.5m chord headings ~8 deg east of north; outgoing 6.3m chord turns 100 deg left
  // to ~92 deg west of north (slightly south of due west), matching Diest junction chord geometry.
  const inAngle = (8 * Math.PI) / 180;
  const outAngle = (-92 * Math.PI) / 180;
  const inDx = Math.sin(inAngle);
  const inDy = Math.cos(inAngle);
  const outDx = Math.sin(outAngle);
  const outDy = Math.cos(outAngle);

  const cornerE = 13.5 * inDx;
  const cornerN = 160 + 13.5 * inDy;
  const out1E = cornerE + 6.3 * outDx;
  const out1N = cornerN + 6.3 * outDy;

  const course = buildLocalMetersGpxCourse('test-100deg-gpx-junction', [
    { eastM: 0, northM: 0, eleM: 45 },
    { eastM: 0, northM: 60, eleM: 45.2 },
    { eastM: 0, northM: 120, eleM: 45.4 },
    { eastM: 0, northM: 160, eleM: 45.5 },
    { eastM: cornerE, northM: cornerN, eleM: 45.6 },
    { eastM: out1E, northM: out1N, eleM: 45.65 },
    { eastM: out1E + 35 * outDx, northM: out1N + 35 * outDy, eleM: 45.8 },
    { eastM: out1E + 95 * outDx, northM: out1N + 95 * outDy, eleM: 46.0 },
    { eastM: out1E + 155 * outDx, northM: out1N + 155 * outDy, eleM: 46.2 },
  ]);

  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 0, leadOutMeters: 0 });
  const limits = createHairpinCrossSectionLimits();
  let peakAbsCurv = 0;
  let minLeftHalfW = Infinity;
  let minRightHalfW = Infinity;

  for (let d = 0; d <= spline.totalDistanceM; d += 0.5) {
    const curv = spline.sampleRoadCurvature(d);
    const absCurv = Math.abs(curv);
    if (absCurv > peakAbsCurv) peakAbsCurv = absCurv;

    computeHairpinCrossSectionLimits(curv, 3.75, 0.35, 0.65, 12.25, limits);
    if (limits.leftRoadHalfW < minLeftHalfW) minLeftHalfW = limits.leftRoadHalfW;
    if (limits.rightRoadHalfW < minRightHalfW) minRightHalfW = limits.rightRoadHalfW;
  }

  assert.ok(
    peakAbsCurv <= 1 / 8.0,
    `expected peak |sampleRoadCurvature| <= ${(1 / 8.0).toFixed(4)} rad/m (R >= 8.0m), got ${peakAbsCurv.toFixed(4)} (R=${(1 / peakAbsCurv).toFixed(2)}m)`
  );
  assert.ok(
    peakAbsCurv >= 0.05,
    `expected genuinely sharp corner with peak |sampleRoadCurvature| >= 0.05 rad/m, got ${peakAbsCurv.toFixed(4)}`
  );
  assert.equal(
    minLeftHalfW,
    3.75,
    `expected zero left-side cutout (3.75m half-width preserved), got ${minLeftHalfW.toFixed(3)}m`
  );
  assert.equal(
    minRightHalfW,
    3.75,
    `expected zero right-side cutout (3.75m half-width preserved), got ${minRightHalfW.toFixed(3)}m`
  );

  // Confirm exit tangent matches outgoing leg direction (in XZ, north is -Z, east is +X)
  const exitFrame = createRoadFrame3D();
  spline.sampleRoadFrame(spline.totalDistanceM - 25, 0, exitFrame);
  const exitDot = exitFrame.tangent.x * outDx + exitFrame.tangent.z * -outDy;
  assert.ok(
    exitDot > 0.99,
    `expected exit heading to match outgoing leg (dot > 0.99), got ${exitDot.toFixed(4)}`
  );
});

