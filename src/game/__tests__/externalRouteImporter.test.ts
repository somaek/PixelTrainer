/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  convertExternalJsonToCourseRoute,
  ExternalRouteJson,
  isExternalEditorJson,
  mapExternalRoadType,
} from '../externalRouteImporter.ts';
import {
  parseCourseRouteFromJson,
  parseStageRaceFromJson,
} from '../courseJsonPortable.ts';
import { parseShippedJsonPayloads } from '../shippedCourses.ts';

test('isExternalEditorJson detects external route-editor payloads and rejects other formats', () => {
  assert.equal(
    isExternalEditorJson({
      latMid: 50.5,
      lonMid: 3.1,
      roads: [],
      route: [],
    }),
    true
  );

  assert.equal(isExternalEditorJson(null), false);
  assert.equal(isExternalEditorJson({}), false);
  assert.equal(
    isExternalEditorJson({
      schemaVersion: 1,
      kind: 'velopixel-course-route',
      route: { name: 'Standard', totalDistanceKm: 10, sectors: [] },
    }),
    false
  );
  assert.equal(
    isExternalEditorJson({
      latMid: NaN,
      lonMid: 3.1,
      roads: [],
      route: [],
    }),
    false
  );
});

test('pointsx10 converts accurately to WGS84 lat/lon/ele with proper rounding', () => {
  const latMid = 45.0;
  const lonMid = 6.0;
  const cosLat = Math.cos((latMid * Math.PI) / 180);

  // Move 1000m East (x = 10000 tenths) and 500m North (z = 5000 tenths), climbing from 200.4m to 250.6m
  const ext: ExternalRouteJson = {
    latMid,
    lonMid,
    roads: [
      {
        roadType: 0,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        pointsx10: [
          0, 2004, 0,
          5000, 2255, 2500,
          10000, 2506, 5000,
        ],
      },
    ],
    route: [1],
  };

  const course = convertExternalJsonToCourseRoute(ext);
  assert.ok(course.gpxTrackPoints);
  assert.equal(course.gpxTrackPoints.length, 3);

  const p0 = course.gpxTrackPoints[0];
  const p2 = course.gpxTrackPoints[2];

  assert.equal(p0.lat, 45);
  assert.equal(p0.lon, 6);
  assert.equal(p0.ele, 200.4);
  assert.equal(p0.cumulativeDistanceMeters, 0);

  const expectedLat2 = Math.round((latMid + 500 / 111320) * 1e6) / 1e6;
  const expectedLon2 = Math.round((lonMid + 1000 / (111320 * cosLat)) * 1e6) / 1e6;
  assert.equal(p2.lat, expectedLat2);
  assert.equal(p2.lon, expectedLon2);
  assert.equal(p2.ele, 250.6);

  // Hypotenuse of 1000m E and 500m N is ~1118.0m
  assert.ok(
    Math.abs(p2.cumulativeDistanceMeters - 1118.0) < 5.0,
    `Expected ~1118m distance, got ${p2.cumulativeDistanceMeters}m`
  );
  // Check 1-decimal rounding on cumulativeDistanceMeters and ele
  assert.equal(p2.cumulativeDistanceMeters, Math.round(p2.cumulativeDistanceMeters * 10) / 10);
  assert.equal(p2.ele, Math.round(p2.ele * 10) / 10);

  // Verify GPX smoothing pipeline output
  assert.ok(course.gpxProfile);
  assert.equal(course.gpxProfile.smoothingWindowMeters, 250);
  assert.equal(course.gpxProfile.sampleStepMeters, 30);
  assert.ok(course.gpxProfile.points.length >= 10);
  assert.ok(course.totalAscentMeters >= 45 && course.totalAscentMeters <= 55);
  assert.ok(course.maxGradient > 0.03);
  assert.ok(Array.isArray(course.geoPoints) && course.geoPoints.length >= 2);
  assert.equal(course.isLoop, false);
  assert.ok(typeof course.loopGapMeters === 'number' && course.loopGapMeters > 1000);
});

test('boundary point deduplication removes shared endpoints and sub-0.5m duplicates across stitched roads', () => {
  const ext: ExternalRouteJson = {
    latMid: 50.35,
    lonMid: 3.45,
    roads: [
      {
        roadType: 0,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        // 3 points: 0m, 200m, 400m North
        pointsx10: [
          0, 1000, 0,
          0, 1010, 2000,
          0, 1020, 4000,
        ],
      },
      {
        roadType: 0,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        // Repeats shared endpoint (400.0m), includes a 0.3m jitter point (400.3m), then 600m & 800m
        pointsx10: [
          0, 1020, 4000,
          0, 1020, 4003,
          0, 1030, 6000,
          0, 1040, 8000,
        ],
      },
    ],
    route: [1, 2],
  };

  const course = convertExternalJsonToCourseRoute(ext);
  assert.ok(course.gpxTrackPoints);
  // 3 points from road 1 + 2 non-duplicate points from road 2 = 5 points
  assert.equal(course.gpxTrackPoints.length, 5);

  for (let i = 1; i < course.gpxTrackPoints.length; i++) {
    assert.ok(
      course.gpxTrackPoints[i].cumulativeDistanceMeters >
        course.gpxTrackPoints[i - 1].cumulativeDistanceMeters,
      'Cumulative distances must be strictly increasing after deduplication'
    );
  }
});

test('negative route[] indices reverse a road segment triplet-by-triplet without scrambling x/y/z', () => {
  const ext: ExternalRouteJson = {
    latMid: 43.3,
    lonMid: 11.3,
    roads: [
      {
        roadType: 0,
        pointsx10: [
          0, 1000, 0,
          0, 1100, 5000,
        ],
      },
      {
        // Defined from 1000m North back to 500m North; traversing with -2 should run 500m -> 750m -> 1000m North
        roadType: 3,
        pointsx10: [
          2000, 1400, 10000,
          1000, 1250, 7500,
          0, 1100, 5000,
        ],
      },
    ],
    route: [1, -2],
  };

  const course = convertExternalJsonToCourseRoute(ext);
  const pts = course.gpxTrackPoints!;
  // 2 points from road 1 + 2 remaining points from reversed road 2 (shared 500m boundary deduped)
  assert.equal(pts.length, 4);
  assert.equal(pts[0].ele, 100.0);
  assert.equal(pts[1].ele, 110.0);
  assert.equal(pts[2].ele, 125.0);
  assert.equal(pts[3].ele, 140.0);

  // Latitude should strictly increase northward along the reversed segment
  assert.ok(pts[1].lat > pts[0].lat);
  assert.ok(pts[2].lat > pts[1].lat);
  assert.ok(pts[3].lat > pts[2].lat);
  // Longitude should shift East on pts[2] and pts[3]
  assert.ok(pts[2].lon > pts[1].lon);
  assert.ok(pts[3].lon > pts[2].lon);
});

test('surface mapping, width-transition ramp absorption, and adjacent matching surface merging', () => {
  assert.equal(mapExternalRoadType(0), 'tarmac');
  assert.equal(mapExternalRoadType(2), 'tarmac');
  assert.equal(mapExternalRoadType(99), 'tarmac');
  assert.equal(mapExternalRoadType(3), 'sterrato');
  assert.equal(mapExternalRoadType(4), 'cobbles');
  assert.equal(mapExternalRoadType(5), 'ribinou');

  const ext: ExternalRouteJson = {
    latMid: 50.4,
    lonMid: 3.3,
    roads: [
      // Road 1: regular tarmac (0) 0..500m
      {
        roadType: 0,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        pointsx10: [0, 500, 0, 0, 500, 2500, 0, 500, 5000],
      },
      // Road 2: rural tarmac (2) 500..1000m -> should merge with Road 1 into ONE tarmac sector
      {
        roadType: 2,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        pointsx10: [0, 500, 5000, 0, 500, 7500, 0, 500, 10000],
      },
      // Road 3: short 2-point width-transition ramp (0 -> 2, length 30m) entering cobbles -> absorbed, GPS kept!
      {
        roadType: 4,
        roadWidthStart: 0,
        roadWidthEnd: 2,
        pointsx10: [0, 500, 10000, 0, 505, 10300],
      },
      // Road 4: cobbles (4) 1030..1630m
      {
        roadType: 4,
        roadWidthStart: 2,
        roadWidthEnd: 2,
        pointsx10: [0, 505, 10300, 0, 515, 13300, 0, 520, 16300],
      },
      // Road 5: short 2-point width-transition ramp (2 -> 1, length 20m) marked as gravel between cobbles & sterrato
      {
        roadType: 3,
        roadWidthStart: 2,
        roadWidthEnd: 1,
        pointsx10: [0, 520, 16300, 0, 525, 16500],
      },
      // Road 6: sterrato gravel (3) 1650..2250m
      {
        roadType: 3,
        roadWidthStart: 1,
        roadWidthEnd: 1,
        pointsx10: [0, 525, 16500, 0, 540, 19500, 0, 560, 22500],
      },
      // Road 7: short 2-point width-transition ramp (1 -> 0, length 20m) returning to tarmac
      {
        roadType: 0,
        roadWidthStart: 1,
        roadWidthEnd: 0,
        pointsx10: [0, 560, 22500, 0, 560, 22700],
      },
      // Road 8: regular tarmac (0) 2270..2770m
      {
        roadType: 0,
        roadWidthStart: 0,
        roadWidthEnd: 0,
        pointsx10: [0, 560, 22700, 0, 560, 25200, 0, 560, 27700],
      },
    ],
    route: [1, 2, 3, 4, 5, 6, 7, 8],
  };

  const course = convertExternalJsonToCourseRoute(ext);

  // Expect exactly 4 clean merged sectors: tarmac -> cobbles -> sterrato -> tarmac (NO tiny transition filler sectors!)
  assert.deepEqual(
    course.sectors.map((s) => s.roadType),
    ['tarmac', 'cobbles', 'sterrato', 'tarmac']
  );

  // Transition endpoints (z = 1030m, 1650m, 2270m) must remain preserved inside gpxTrackPoints[]
  const expectedRampLats = [1030, 1650, 2270].map(
    (zM) => Math.round((50.4 + zM / 111320) * 1e6) / 1e6
  );
  for (let i = 0; i < expectedRampLats.length; i++) {
    const targetLat = expectedRampLats[i];
    const match = course.gpxTrackPoints!.find((p) => Math.abs(p.lat - targetLat) <= 1e-6);
    assert.ok(match, `Transition ramp ${i + 1} endpoint (lat ${targetLat}) retained in gpxTrackPoints`);
  }
  const dists = course.gpxTrackPoints!.map((p) => p.cumulativeDistanceMeters);
  assert.ok(dists.some((d) => Math.abs(d - 1030) <= 5), 'Transition ramp 1 distance retained in gpxTrackPoints');
  assert.ok(dists.some((d) => Math.abs(d - 1650) <= 5), 'Transition ramp 2 distance retained in gpxTrackPoints');
  assert.ok(dists.some((d) => Math.abs(d - 2270) <= 5), 'Transition ramp 3 distance retained in gpxTrackPoints');

  // Sectors must be strictly contiguous from 0 to totalDistanceKm
  assert.equal(course.sectors[0].startKm, 0);
  assert.equal(course.sectors[course.sectors.length - 1].endKm, course.totalDistanceKm);
  for (let i = 1; i < course.sectors.length; i++) {
    assert.equal(course.sectors[i].startKm, course.sectors[i - 1].endKm);
  }
});

test('end-to-end parsing via parseCourseRouteFromJson, parseStageRaceFromJson, and parseShippedJsonPayloads (including loop detection)', () => {
  // Build a closed 2km rectangular circuit (500m N -> 500m E -> 500m S -> 500m W back to start)
  const loopExternal: ExternalRouteJson = {
    latMid: 48.8566,
    lonMid: 2.3522,
    roads: [
      { roadType: 0, pointsx10: [0, 350, 0, 0, 400, 5000] },
      { roadType: 4, pointsx10: [0, 400, 5000, 5000, 420, 5000] },
      { roadType: 0, pointsx10: [5000, 420, 5000, 5000, 380, 0] },
      { roadType: 0, pointsx10: [5000, 380, 0, 0, 350, 0] },
    ],
    route: [1, 2, 3, 4],
  };

  const jsonText = JSON.stringify(loopExternal);

  // 1. Direct parseCourseRouteFromJson
  const parsedRoute = parseCourseRouteFromJson(jsonText, { fallbackName: 'Paris Cobble Circuit' });
  assert.equal(parsedRoute.name, 'Paris Cobble Circuit');
  assert.equal(parsedRoute.isLoop, true);
  assert.equal(parsedRoute.loopGapMeters, 0);
  assert.ok(Math.abs(parsedRoute.totalDistanceKm - 2.0) < 0.05);
  assert.deepEqual(
    parsedRoute.sectors.map((s) => s.roadType),
    ['tarmac', 'cobbles', 'tarmac']
  );
  assert.equal(parsedRoute.gpxProfile?.smoothingWindowMeters, 250);
  assert.equal(parsedRoute.gpxProfile?.sampleStepMeters, 30);

  // 2. Stage Race Editor import via parseStageRaceFromJson (wraps single external JSON into 1-stage tour)
  const wrappedTour = parseStageRaceFromJson(jsonText, { fallbackName: 'Paris Cobble Circuit' });
  assert.equal(wrappedTour.stages.length, 1);
  assert.equal(wrappedTour.stages[0].route?.name, 'Paris Cobble Circuit');
  assert.equal(wrappedTour.stages[0].route?.sectors[1].roadType, 'cobbles');

  // 3. Auto-bundled course discovery via parseShippedJsonPayloads (e.g. src/courses/paris-circuit.gpx.json)
  const shipped = parseShippedJsonPayloads([
    { sourcePath: 'src/courses/paris-cobble-circuit.gpx.json', data: loopExternal },
  ]);
  assert.equal(shipped.courseRoutes.length, 1);
  assert.equal(shipped.courseRoutes[0].id, 'shipped-paris-cobble-circuit');
  assert.equal(shipped.courseRoutes[0].name, 'Paris Cobble Circuit');
  assert.equal(shipped.courseRoutes[0].isGpxDefault, true);
  assert.equal(shipped.courseRoutes[0].sectors[1].roadType, 'cobbles');
});
