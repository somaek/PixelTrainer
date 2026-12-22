/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCoveringTiles,
  latLonToLocalXZ,
  latLonToTileXY,
  localXZToLatLon,
  METERS_PER_DEGREE_LAT,
  tileBoundsLatLon,
  tilePixelToLatLon,
} from './geoProjection.ts';

test('ENU projection: origin maps to (0, 0), +X is East, +Z is South, and inverse round-trips exactly', () => {
  const originLat = 45.0912; // Alpe d'Huez area
  const originLon = 6.0684;

  const atOrigin = latLonToLocalXZ(originLat, originLon, originLat, originLon);
  assert.equal(atOrigin.x, 0);
  assert.equal(atOrigin.z, 0);

  // Moving East increases +X; moving North decreases Z (so South is +Z)
  const east = latLonToLocalXZ(originLat, originLon + 0.01, originLat, originLon);
  assert.ok(east.x > 700 && east.x < 900, `expected ~785m East, got ${east.x}`);
  assert.equal(east.z, 0);

  const north = latLonToLocalXZ(originLat + 0.01, originLon, originLat, originLon);
  assert.equal(north.x, 0);
  assert.ok(
    Math.abs(north.z - -0.01 * METERS_PER_DEGREE_LAT) < 1e-6,
    `expected North to be -Z, got ${north.z}`
  );

  const south = latLonToLocalXZ(originLat - 0.01, originLon, originLat, originLon);
  assert.ok(south.z > 1100 && south.z < 1120, `expected South to be +Z, got ${south.z}`);

  // Round-trip accuracy
  const pt = { lat: 45.10873, lon: 6.09124 };
  const local = latLonToLocalXZ(pt.lat, pt.lon, originLat, originLon);
  const back = localXZToLatLon(local.x, local.z, originLat, originLon);
  assert.ok(Math.abs(back.lat - pt.lat) < 1e-10);
  assert.ok(Math.abs(back.lon - pt.lon) < 1e-10);
});

test('Web Mercator slippy tile math: latLonToTileXY and tilePixelToLatLon round-trip across zooms', () => {
  const lat = 51.2194; // Antwerp / Scheldeprijs
  const lon = 4.4025;

  for (const zoom of [10, 12, 13, 14]) {
    const t = latLonToTileXY(lat, lon, zoom, 256);
    assert.equal(t.z, zoom);
    assert.ok(t.x >= 0 && t.x < 2 ** zoom);
    assert.ok(t.y >= 0 && t.y < 2 ** zoom);
    assert.ok(t.uvX >= 0 && t.uvX < 1);
    assert.ok(t.uvY >= 0 && t.uvY < 1);
    assert.ok(Math.abs(t.pixelX - t.uvX * 256) < 1e-9);
    assert.ok(Math.abs(t.pixelY - t.uvY * 256) < 1e-9);

    // Round-trip via MVT extent 4096
    const geo = tilePixelToLatLon(t.x, t.y, zoom, t.uvX * 4096, t.uvY * 4096, 4096);
    assert.ok(Math.abs(geo.lat - lat) < 1e-6, `lat mismatch at z=${zoom}: ${geo.lat} vs ${lat}`);
    assert.ok(Math.abs(geo.lon - lon) < 1e-6, `lon mismatch at z=${zoom}: ${geo.lon} vs ${lon}`);

    // Bounds contain original point
    const bounds = tileBoundsLatLon(t.x, t.y, zoom);
    assert.ok(lat >= bounds.minLat && lat <= bounds.maxLat);
    assert.ok(lon >= bounds.minLon && lon <= bounds.maxLon);
  }

  // Covering tiles for a ~500m box at z=14 returns 1..4 tiles
  const covering = getCoveringTiles(lat - 0.002, lat + 0.002, lon - 0.003, lon + 0.003, 14);
  assert.ok(covering.length >= 1 && covering.length <= 4, `unexpected tile count ${covering.length}`);
});
