/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CourseSpline3D,
  createRoadFrame3D,
  DEFAULT_LEAD_IN_METERS,
  DEFAULT_LEAD_OUT_METERS,
} from './courseSpline3d.ts';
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
