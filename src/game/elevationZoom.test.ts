/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIC_ROUTE,
  ARDENNES_ROUTE,
  computeSectorZoomRange,
  generateElevationProfileRange,
  getElevationAtDistance,
} from './track.ts';

test('computeSectorZoomRange spans current + next sector when in the first sector', () => {
  const sectors = CLASSIC_ROUTE.sectors;
  const range = computeSectorZoomRange(sectors, sectors[0].id, CLASSIC_ROUTE.totalDistanceKm);

  assert.equal(range.prevSector, null);
  assert.equal(range.currentSector?.id, sectors[0].id);
  assert.equal(range.nextSector?.id, sectors[1].id);
  assert.equal(range.startKm, sectors[0].startKm);
  assert.equal(range.endKm, sectors[1].endKm);
});

test('computeSectorZoomRange spans previous, current, and next sectors for middle sectors', () => {
  const sectors = CLASSIC_ROUTE.sectors;
  // s3: Col Climb (25-29km), prev s2: Rolling Meadows (15-25km), next s4: Alpine Descent (29-33km)
  const range = computeSectorZoomRange(sectors, 's3', CLASSIC_ROUTE.totalDistanceKm);

  assert.equal(range.prevSector?.id, 's2');
  assert.equal(range.currentSector?.id, 's3');
  assert.equal(range.nextSector?.id, 's4');
  assert.equal(range.startKm, 15.0);
  assert.equal(range.endKm, 33.0);
});

test('computeSectorZoomRange spans previous + current sector when in the final sector', () => {
  const sectors = CLASSIC_ROUTE.sectors;
  const last = sectors[sectors.length - 1];
  const prev = sectors[sectors.length - 2];
  const range = computeSectorZoomRange(sectors, last.id, CLASSIC_ROUTE.totalDistanceKm);

  assert.equal(range.prevSector?.id, prev.id);
  assert.equal(range.currentSector?.id, last.id);
  assert.equal(range.nextSector, null);
  assert.equal(range.startKm, prev.startKm);
  assert.equal(range.endKm, last.endKm);
});

test('generateElevationProfileRange samples crisp points strictly inside zoomed sector window', () => {
  const sectors = ARDENNES_ROUTE.sectors;
  const zoom = computeSectorZoomRange(sectors, 'ard-4', ARDENNES_ROUTE.totalDistanceKm);
  const points = generateElevationProfileRange(ARDENNES_ROUTE, zoom.startKm, zoom.endKm, 100);

  assert.equal(points.length, 101);
  assert.equal(points[0].distanceKm, zoom.startKm);
  assert.equal(points[points.length - 1].distanceKm, zoom.endKm);

  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i].distanceKm >= points[i - 1].distanceKm);
  }

  const mid = points[50];
  const expectedEle = getElevationAtDistance(mid.distanceKm * 1000, ARDENNES_ROUTE);
  assert.ok(Math.abs(mid.elevationM - expectedEle) < 0.5);
});
