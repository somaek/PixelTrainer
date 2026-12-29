/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MINI_MAP_ZOOM_CONFIGS,
  buildFallbackMiniMapCourseData,
  buildMiniMapCourseDataFromSpline,
  buildMiniMapGroupMarkers,
  buildMiniMapTeammateMarkers,
  clampMarkerToCanvasBorder,
  computeMiniMapViewportTransform,
  computeVisibleSatelliteTiles,
  dampAngleRad,
  latLonToLocalXZ,
  localXZToLatLon,
  normalizeAngleRad,
  projectWorldToMiniMapPx,
  sampleMiniMapCoursePose,
  tangentXZToBearingRad,
  webMercatorTileCornerToLatLon,
  type MiniMapSplineLike,
} from './miniMapGeometry.ts';
import { computeRollingProfileZoomRange } from './track.ts';
import type { PelotonGroup, RiderState } from './types.ts';

function makeMockRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'r1',
    name: 'Test Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    team: 'Team A',
    jerseyColor: '#2563EB',
    accentColor: '#FFFFFF',
    helmetColor: '#111827',
    skinTone: '#F1C27D',
    weightKg: 68,
    bikeWeightKg: 7.2,
    criticalPower: 400,
    wPrimeMax: 20000,
    cdaBase: 0.27,
    maxSprintPower: 1200,
    distance: 1000,
    speed: 12,
    power: 300,
    cadence: 90,
    wPrimeBal: 18000,
    hasFinished: false,
    ...overrides,
  } as RiderState;
}

test('tangentXZToBearingRad maps cardinal XZ directions accurately (+X East, -Z North)', () => {
  assert.ok(Math.abs(tangentXZToBearingRad(0, -1) - 0) < 1e-6, 'North should be 0 rad');
  assert.ok(Math.abs(tangentXZToBearingRad(1, 0) - Math.PI / 2) < 1e-6, 'East should be +PI/2');
  assert.ok(Math.abs(Math.abs(tangentXZToBearingRad(0, 1)) - Math.PI) < 1e-6, 'South should be +-PI');
  assert.ok(Math.abs(tangentXZToBearingRad(-1, 0) + Math.PI / 2) < 1e-6, 'West should be -PI/2');
});

test('Heading-Up projection puts road ahead straight UP and right side to the RIGHT for all headings', () => {
  const headings: Array<{ name: string; tx: number; tz: number; rx: number; rz: number }> = [
    { name: 'North', tx: 0, tz: -1, rx: 1, rz: 0 },
    { name: 'East', tx: 1, tz: 0, rx: 0, rz: 1 },
    { name: 'South', tx: 0, tz: 1, rx: -1, rz: 0 },
    { name: 'West', tx: -1, tz: 0, rx: 0, rz: -1 },
    { name: 'NE', tx: Math.SQRT1_2, tz: -Math.SQRT1_2, rx: Math.SQRT1_2, rz: Math.SQRT1_2 },
  ];

  for (const h of headings) {
    const bearingRad = tangentXZToBearingRad(h.tx, h.tz);
    const tf = computeMiniMapViewportTransform({
      playerX: 500,
      playerZ: -300,
      bearingRad,
      orientation: 'heading-up',
      zoomMode: 'local',
      viewportSizePx: 180,
    });

    // Point 100m ahead along heading must project straight UP (same X, smaller Y)
    const ahead = projectWorldToMiniMapPx(500 + h.tx * 100, -300 + h.tz * 100, tf);
    assert.ok(
      Math.abs(ahead.px - tf.anchorPxX) < 1e-4,
      `${h.name}: ahead point X should stay centered (${ahead.px} vs ${tf.anchorPxX})`
    );
    assert.ok(ahead.py < tf.anchorPxY - 10, `${h.name}: ahead point should be above player anchor`);

    // Point 100m to rider's right must project straight RIGHT (larger X, same Y)
    const right = projectWorldToMiniMapPx(500 + h.rx * 100, -300 + h.rz * 100, tf);
    assert.ok(right.px > tf.anchorPxX + 10, `${h.name}: right point should be to the right`);
    assert.ok(
      Math.abs(right.py - tf.anchorPxY) < 1e-4,
      `${h.name}: right point Y should stay level with anchor`
    );

    // Player chevron stays pointing straight up (0 rad) in Heading-Up
    assert.equal(tf.playerArrowRotationRad, 0);
  }
});

test('North-Up projection keeps North at top and rotates player arrow by bearing', () => {
  const eastBearing = tangentXZToBearingRad(1, 0);
  const tf = computeMiniMapViewportTransform({
    playerX: 100,
    playerZ: 200,
    bearingRad: eastBearing,
    orientation: 'north-up',
    zoomMode: 'wide',
    viewportSizePx: 200,
  });

  assert.equal(tf.mapRotationRad, 0);
  assert.equal(tf.northNeedleRotationRad, 0);
  assert.ok(Math.abs(tf.playerArrowRotationRad - Math.PI / 2) < 1e-6);

  // North (-Z) must be directly UP, East (+X) directly RIGHT
  const northPt = projectWorldToMiniMapPx(100, 100, tf);
  assert.ok(Math.abs(northPt.px - 100) < 1e-4);
  assert.ok(northPt.py < 100);

  const eastPt = projectWorldToMiniMapPx(200, 200, tf);
  assert.ok(eastPt.px > 100);
  assert.ok(Math.abs(eastPt.py - 100) < 1e-4);
});

test('dampAngleRad wraps cleanly across the +-PI seam without spinning the long way', () => {
  const current = Math.PI - 0.1; // +174 deg
  const target = -Math.PI + 0.1; // -174 deg (only +0.2 rad away across PI)
  const stepped = dampAngleRad(current, target, 0.05, 10);
  const distFromPi = Math.min(Math.abs(stepped - Math.PI), Math.abs(stepped + Math.PI));
  assert.ok(distFromPi < 0.12, `Expected angle near +-PI seam, got ${stepped}`);

  const norm = normalizeAngleRad(3 * Math.PI);
  assert.ok(Math.abs(Math.abs(norm) - Math.PI) < 1e-6);
});

test('Web Mercator tile bounds round-trip cleanly into CourseSpline3D local XZ meters', () => {
  const originLat = 45.091;
  const originLon = 6.068;
  const cosMeanLat = Math.cos((originLat * Math.PI) / 180);

  const tiles = computeVisibleSatelliteTiles({
    centerX: 0,
    centerZ: 0,
    spanMeters: MINI_MAP_ZOOM_CONFIGS.local.spanMeters,
    zoom: 14,
    originLat,
    originLon,
    cosMeanLat,
  });

  assert.ok(tiles.length >= 4 && tiles.length <= 25, `Expected reasonable tile count, got ${tiles.length}`);

  // Player origin (0, 0) must fall inside at least one returned tile's world bounds
  const coveringOrigin = tiles.find(
    (t) => t.worldMinX <= 0 && t.worldMaxX >= 0 && t.worldMinZ <= 0 && t.worldMaxZ >= 0
  );
  assert.ok(coveringOrigin, 'Visible tiles must cover the player world origin (0, 0)');
  assert.ok(coveringOrigin.key.startsWith('sat:14/'));

  // Verify corner inverse matches localXZToLatLon -> latLonToLocalXZ
  const nwLatLon = webMercatorTileCornerToLatLon(coveringOrigin.tx, coveringOrigin.ty, 14);
  const backXZ = latLonToLocalXZ(nwLatLon.lat, nwLatLon.lon, originLat, originLon, cosMeanLat);
  const roundTripLL = localXZToLatLon(backXZ.x, backXZ.z, originLat, originLon, cosMeanLat);
  assert.ok(Math.abs(roundTripLL.lat - nwLatLon.lat) < 1e-7);
  assert.ok(Math.abs(roundTripLL.lon - nwLatLon.lon) < 1e-7);
});

test('buildMiniMapCourseDataFromSpline & sampleMiniMapCoursePose track curved routes accurately', () => {
  // Simple L-shaped spline: goes North for 500m, then turns East for 500m
  const mockSpline: MiniMapSplineLike = {
    hasRealGeo: true,
    originLat: 45.0,
    originLon: 6.0,
    meanLat: 45.0,
    minDistM: 0,
    maxDistM: 1000,
    sampleRoadFrame(distM, _lat, out) {
      if (distM <= 500) {
        out.position.x = 0;
        out.position.z = -distM;
        out.tangent.x = 0;
        out.tangent.z = -1;
      } else {
        out.position.x = distM - 500;
        out.position.z = -500;
        out.tangent.x = 1;
        out.tangent.z = 0;
      }
      return out;
    },
  };

  const course = buildMiniMapCourseDataFromSpline(mockSpline, 1000);
  assert.equal(course.hasRealGeo, true);
  assert.ok(Math.abs(course.finishX - 500) < 1e-4);
  assert.ok(Math.abs(course.finishZ - -500) < 1e-4);

  const leg1 = sampleMiniMapCoursePose(course, 250);
  assert.ok(Math.abs(leg1.x) < 1e-3);
  assert.ok(Math.abs(leg1.z + 250) < 1e-3);
  assert.ok(Math.abs(leg1.bearingRad) < 0.05, 'First leg should face North (0 rad)');

  const leg2 = sampleMiniMapCoursePose(course, 750);
  assert.ok(Math.abs(leg2.x - 250) < 1e-3);
  assert.ok(Math.abs(leg2.z + 500) < 1e-3);
  assert.ok(Math.abs(leg2.bearingRad - Math.PI / 2) < 0.05, 'Second leg should face East (+PI/2)');
});

test('buildMiniMapGroupMarkers & buildMiniMapTeammateMarkers classify breakaway, peloton, dropped, and protected leader', () => {
  const course = buildFallbackMiniMapCourseData(10000);
  const player = makeMockRider({
    id: 'player',
    isPlayer: true,
    team: 'Visma',
    teamRole: 'domestique',
    distance: 4000,
  });
  const leader = makeMockRider({
    id: 'leader1',
    name: 'Jonas V.',
    team: 'Visma',
    teamRole: 'leader',
    distance: 4020,
    jerseyColor: '#FACC15',
  });
  const breakRider1 = makeMockRider({ id: 'b1', team: 'UAE', distance: 5200 });
  const breakRider2 = makeMockRider({ id: 'b2', team: 'INEOS', distance: 5180 });
  const droppedRider = makeMockRider({ id: 'd1', team: 'Lidl', distance: 3100 });
  const pelotonRiders = Array.from({ length: 10 }, (_, idx) =>
    makeMockRider({ id: `p${idx}`, team: 'Other', distance: 3980 + idx * 3 })
  );

  const allRiders = [player, leader, breakRider1, breakRider2, droppedRider, ...pelotonRiders];
  const groups: PelotonGroup[] = [
    {
      id: 'g1',
      name: 'Breakaway',
      riderIds: ['b1', 'b2'],
      leaderId: 'b1',
      avgSpeed: 12,
      leadDistance: 5200,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
    {
      id: 'g2',
      name: 'Peloton',
      riderIds: ['player', 'leader1', ...pelotonRiders.map((r) => r.id)],
      leaderId: 'leader1',
      avgSpeed: 11.5,
      leadDistance: 4020,
      gapToNextAheadMeters: 1180,
      gapToNextAheadSeconds: 95,
    },
    {
      id: 'g3',
      name: 'Gruppetto',
      riderIds: ['d1'],
      leaderId: 'd1',
      avgSpeed: 10,
      leadDistance: 3100,
      gapToNextAheadMeters: 900,
      gapToNextAheadSeconds: 85,
    },
  ];

  const groupMarkers = buildMiniMapGroupMarkers({ groups, allRiders, player, courseData: course });
  assert.equal(groupMarkers.length, 3);
  assert.equal(groupMarkers[0].role, 'lead');
  assert.equal(groupMarkers[0].isAheadOfPlayer, true);
  assert.equal(groupMarkers[1].role, 'player-group');
  assert.equal(groupMarkers[2].role, 'dropped');
  assert.equal(groupMarkers[2].isAheadOfPlayer, false);
  assert.ok(groupMarkers[1].radiusPx > groupMarkers[0].radiusPx, 'Larger group should have larger dot');

  const mates = buildMiniMapTeammateMarkers({
    allRiders,
    player,
    courseData: course,
    protectedLeaderId: 'leader1',
  });
  assert.equal(mates.length, 1);
  assert.equal(mates[0].riderId, 'leader1');
  assert.equal(mates[0].isProtectedLeader, true);
});

test('clampMarkerToCanvasBorder detects off-screen markers and clamps cleanly onto rectangular inset edges', () => {
  const inside = clampMarkerToCanvasBorder(200, 70, 152, 80, 304, 10, 124);
  assert.equal(inside.isOffscreen, false);

  const farAhead = clampMarkerToCanvasBorder(152, -400, 152, 80, 304, 10, 124);
  assert.equal(farAhead.isOffscreen, true);
  assert.ok(Math.abs(farAhead.y - 10) < 1e-4, 'Far ahead marker should clamp to top inset edge');
  assert.ok(Math.abs(farAhead.x - 152) < 1e-4);

  const farRight = clampMarkerToCanvasBorder(600, 80, 152, 80, 304, 10, 124);
  assert.equal(farRight.isOffscreen, true);
  assert.ok(Math.abs(farRight.x - 294) < 1e-4, 'Far right marker should clamp to right rectangular edge');
  assert.ok(Math.abs(farRight.y - 80) < 1e-4);
});

test('Rectangular mini-map transform anchors scale to height and computes full diagonal satellite tile coverage', () => {
  const tf = computeMiniMapViewportTransform({
    playerX: 0,
    playerZ: 0,
    bearingRad: 0,
    orientation: 'heading-up',
    zoomMode: 'local',
    viewportSizePx: 124,
    viewportWidthPx: 304,
    viewportHeightPx: 124,
  });

  assert.ok(Math.abs(tf.anchorPxX - 152) < 1e-4);
  assert.ok(Math.abs(tf.anchorPxY - 124 * 0.64) < 1e-4);
  assert.ok(
    Math.abs(tf.pxPerMeter - 124 / MINI_MAP_ZOOM_CONFIGS.local.spanMeters) < 1e-6,
    'Scale must anchor to height so forward lookahead stays generous'
  );

  const originLat = 45.0;
  const originLon = 6.0;
  const cosMeanLat = Math.cos((originLat * Math.PI) / 180);
  const tiles = computeVisibleSatelliteTiles({
    centerX: 0,
    centerZ: 0,
    spanMeters: MINI_MAP_ZOOM_CONFIGS.local.spanMeters,
    zoom: 15,
    originLat,
    originLon,
    cosMeanLat,
    viewportWidthPx: 304,
    viewportHeightPx: 124,
  });

  // Left and right edges of a 304px wide strip at height-anchored scale (~800m each side) must be covered
  const halfGroundW = (304 * 0.5) / tf.pxPerMeter;
  const hasLeftEdge = tiles.some((t) => t.worldMinX <= -halfGroundW && t.worldMaxX >= -halfGroundW);
  const hasRightEdge = tiles.some((t) => t.worldMinX <= halfGroundW && t.worldMaxX >= halfGroundW);
  assert.ok(hasLeftEdge && hasRightEdge, 'Tiles must span full rectangular horizontal wings');
});

test('computeRollingProfileZoomRange maintains 5km (-2km/+3km) span clamped to start and finish bounds', () => {
  // Near start: clamped to [0, 5]
  const nearStart = computeRollingProfileZoomRange(0.4, 20);
  assert.deepEqual(nearStart, { startKm: 0, endKm: 5 });

  // Middle: exact [-2, +3] around player
  const mid = computeRollingProfileZoomRange(10, 20);
  assert.deepEqual(mid, { startKm: 8, endKm: 13 });

  // Near finish: clamped to [15, 20]
  const nearFinish = computeRollingProfileZoomRange(18.5, 20);
  assert.deepEqual(nearFinish, { startKm: 15, endKm: 20 });

  // Short course <= 5km: shows entire course
  const shortCourse = computeRollingProfileZoomRange(2.1, 4.2);
  assert.deepEqual(shortCourse, { startKm: 0, endKm: 4.2 });
});
