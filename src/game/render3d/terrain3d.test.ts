/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { ALPINE_ROUTE } from '../track.ts';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';

test('CourseSpline3D exposes accurate localXZToLatLon round-trip and O(1) queryNearestRoad', () => {
  const lat0 = 45.09;
  const lon0 = 6.07;
  const metersPerDegLat = 111194.92664455873;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);

  const trackPoints: GpxTrackPoint[] = [];
  for (let i = 0; i <= 40; i++) {
    const d = i * 50; // 2km straight north-east
    const eastM = d * 0.6;
    const northM = d * 0.8;
    trackPoints.push({
      lat: lat0 + northM / metersPerDegLat,
      lon: lon0 + eastM / (metersPerDegLat * cosLat),
      ele: 800 + d * 0.06,
      cumulativeDistanceMeters: d,
    });
  }

  const course: CourseRoute = {
    id: 'test-geo-roundtrip',
    name: 'Geo Roundtrip Climb',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 120,
    maxGradient: 0.06,
    sectors: [
      {
        id: 's1',
        name: 'Climb',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0.06,
        maxGradient: 0.06,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: trackPoints,
  };

  const spline = new CourseSpline3D(course);
  assert.equal(spline.hasRealGeo, true);
  assert.ok(Math.abs(spline.meanLat - 45.097) < 0.02);

  // Round-trip origin
  const originBack = spline.localXZToLatLon(0, 0);
  assert.ok(Math.abs(originBack.lat - lat0) < 1e-6);
  assert.ok(Math.abs(originBack.lon - lon0) < 1e-6);

  // Query nearest road right on centerline and 12m off to the right
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(1000, 0, f);
  const centerHit = spline.queryNearestRoad(f.position.x, f.position.z);
  assert.ok(centerHit !== null);
  assert.ok(centerHit.distToCenterM < 0.15, `expected near-zero center dist, got ${centerHit.distToCenterM}`);
  assert.ok(Math.abs(centerHit.roadY - f.position.y) < 0.2);
  assert.ok(Math.abs(centerHit.distAlongCourseM - 1000) < 5);

  const offsetHit = spline.queryNearestRoad(
    f.position.x + f.right.x * 12,
    f.position.z + f.right.z * 12
  );
  assert.ok(offsetHit !== null);
  assert.ok(Math.abs(offsetHit.distToCenterM - 12) < 0.5, `expected ~12m dist, got ${offsetHit.distToCenterM}`);

  // Far away point (> 100m from road) returns null cleanly in O(1)
  const farHit = spline.queryNearestRoad(f.position.x + 500, f.position.z + 500);
  assert.equal(farHit, null);
});

test('Terrain3D builds two-tier synthetic terrain with road-bed carving and O(1) height/cover queries', async () => {
  // Compact synthetic alpine route for fast unit verification
  const shortAlpine: CourseRoute = {
    ...ALPINE_ROUTE,
    id: 'test-short-alpine',
    totalDistanceKm: 4.0,
    sectors: [
      {
        id: 'a1',
        name: 'Alpine Valley',
        startKm: 0,
        endKm: 4.0,
        description: '',
        avgGradient: 0.08,
        maxGradient: 0.08,
        terrainStyle: 'steady',
      },
    ],
  };

  const spline = new CourseSpline3D(shortAlpine);
  assert.equal(spline.hasRealGeo, false);

  const terrain = new Terrain3D();
  const ok = await terrain.buildForCourse(spline, shortAlpine, 'alpine', 'n64');
  assert.equal(ok, true);

  // Near-corridor chunks + far vista should be mounted under terrain.root
  assert.ok(terrain.root.children.length >= 2);

  // Sample height right along the road centerline vs far ridge
  const f = createRoadFrame3D();
  spline.sampleRoadFrame(2000, 0, f);
  const roadGroundY = terrain.sampleTerrainHeight(f.position.x, f.position.z);
  assert.ok(Number.isFinite(roadGroundY));
  // Road carving keeps terrain near or slightly below road surface along centerline (no floating spikes above tarmac)
  assert.ok(
    roadGroundY <= f.position.y + 4.0 && roadGroundY >= f.position.y - 6.0,
    `expected carved terrain near roadY=${f.position.y}, got ${roadGroundY}`
  );

  const cover = terrain.sampleTerrainCover(f.position.x + 300, f.position.z);
  assert.ok(['forest', 'meadow', 'farmland', 'rock', 'snow', 'water', 'arid'].includes(cover));

  // Verify preset toggle & visibility culling & clean disposal
  terrain.setStylePreset('gamecube');
  terrain.updateVisibility(new THREE.Vector3(f.position.x, f.position.y + 4, f.position.z));
  terrain.dispose();
  assert.equal(terrain.root.children.length, 0);
});
