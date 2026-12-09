/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, GpxTrackPoint } from './types.ts';
import type { StorageLike } from './appStorage.ts';
import {
  TERRARIUM_TILE_SIZE,
  createTerrariumDemCache,
  encodeTerrariumMetersToRgb,
  latLonToTilePixel,
} from './terrariumDem.ts';
import {
  MAX_GRADE_DELTA_PER_10M,
  ROUTE_DEM_CACHE_VERSION,
  ROUTE_ELEV_SMOOTHING_WINDOW_M,
  alignRouteElevationWithDem,
  computeElevationGainDeadband,
  detectHeuristicStructureSpans,
  flattenStructureSpans,
  guardBridgeAndTunnelSpikes,
  matchOsmBrunnelSegmentsToRoute,
  mergeStructureSpans,
  smoothElevationLoess300m,
  smoothGradeTransitions,
  type OsmBrunnelSegment,
} from './routeDemElevation.ts';
import { PelotonRenderer3D } from './render3d/pelotonRenderer3d.ts';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeConstantTerrariumTile(elevMeters: number): Uint8ClampedArray {
  const [r, g, b] = encodeTerrariumMetersToRgb(elevMeters);
  const pixels = new Uint8ClampedArray(TERRARIUM_TILE_SIZE * TERRARIUM_TILE_SIZE * 4);
  for (let i = 0; i < TERRARIUM_TILE_SIZE * TERRARIUM_TILE_SIZE; i++) {
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

function makeElevFnTerrariumTile(
  z: number,
  tx: number,
  ty: number,
  baseLat: number,
  baseLon: number,
  elevByEastDistM: (eastM: number) => number
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(TERRARIUM_TILE_SIZE * TERRARIUM_TILE_SIZE * 4);
  const n = 1 << z;
  const metersPerLonDeg = 111_320 * Math.cos((baseLat * Math.PI) / 180);
  for (let py = 0; py < TERRARIUM_TILE_SIZE; py++) {
    for (let px = 0; px < TERRARIUM_TILE_SIZE; px++) {
      const xTile = tx + px / TERRARIUM_TILE_SIZE;
      const lon = (xTile / n) * 360 - 180;
      const eastM = (lon - baseLon) * metersPerLonDeg;
      const elev = elevByEastDistM(eastM);
      const [r, g, b] = encodeTerrariumMetersToRgb(elev);
      const idx = (py * TERRARIUM_TILE_SIZE + px) * 4;
      pixels[idx] = r;
      pixels[idx + 1] = g;
      pixels[idx + 2] = b;
      pixels[idx + 3] = 255;
    }
  }
  void ty;
  return pixels;
}

function buildTestGeoCourse(options: {
  id?: string;
  lengthMeters?: number;
  baseLat?: number;
  baseLon?: number;
  origElevFn?: (distM: number) => number;
}): CourseRoute {
  const id = options.id ?? 'test-real-geo-stage';
  const lengthMeters = options.lengthMeters ?? 3000;
  const baseLat = options.baseLat ?? 45.0;
  const baseLon = options.baseLon ?? 6.0;
  const metersPerLonDeg = 111_320 * Math.cos((baseLat * Math.PI) / 180);
  const pts: GpxTrackPoint[] = [];
  const stepM = 50;
  const count = Math.round(lengthMeters / stepM) + 1;
  for (let i = 0; i < count; i++) {
    const distM = i * stepM;
    const lon = baseLon + distM / metersPerLonDeg;
    const ele = options.origElevFn ? options.origElevFn(distM) : 500;
    pts.push({ lat: baseLat, lon, ele, cumulativeDistanceMeters: distM });
  }

  return {
    id,
    name: 'Col du Test',
    description: 'Test real-geo course',
    totalDistanceKm: lengthMeters / 1000,
    totalAscentMeters: 100,
    maxGradient: 0.08,
    sectors: [
      {
        id: 'sec-cobbles',
        name: 'Arenberg Approach',
        description: 'Cobbles sector',
        startKm: 0,
        endKm: lengthMeters / 2000,
        lengthKm: lengthMeters / 2000,
        avgGradient: 0.01,
        maxGradient: 0.02,
        roadType: 'cobbles',
        theme: 'classic',
      },
      {
        id: 'sec-climb',
        name: 'Summit Finish',
        description: 'Climb sector',
        startKm: lengthMeters / 2000,
        endKm: lengthMeters / 1000,
        lengthKm: lengthMeters / 2000,
        avgGradient: 0.08,
        maxGradient: 0.1,
        roadType: 'tarmac',
        category: 'cat1',
      },
    ],
    banners: [{ id: 'kom-1', name: 'Summit KOM', type: 'kom', distanceKm: lengthMeters / 1000 - 0.2, category: 'cat1' }],
    urbanZones: [{ startM: 0, endM: 400, density: 'village', name: 'Start Village' }],
    gpxTrackPoints: pts,
  };
}

function buildEastboundGrid(lengthM: number, stepM = 10, baseLat = 45.0, baseLon = 6.0) {
  const n = Math.round(lengthM / stepM) + 1;
  const distancesM = new Float64Array(n);
  const lats = new Float64Array(n);
  const lons = new Float64Array(n);
  const metersPerDegLat = 111_194.92664455873;
  const metersPerDegLon = metersPerDegLat * Math.cos((baseLat * Math.PI) / 180);
  for (let i = 0; i < n; i++) {
    const d = i * stepM;
    distancesM[i] = d;
    lats[i] = baseLat;
    lons[i] = baseLon + d / metersPerDegLon;
  }
  return { n, distancesM, lats, lons, metersPerDegLat, metersPerDegLon, baseLat, baseLon };
}

test('constants reflect 300m LOESS window and v3 GPX-preferred smoothgrade cache version', () => {
  assert.equal(ROUTE_ELEV_SMOOTHING_WINDOW_M, 300);
  assert.equal(ROUTE_DEM_CACHE_VERSION, 'v3_gpx_pref_osm_brunnel_smoothgrade');
});

test('smoothElevationLoess300m preserves constant elevation across interior and 150m boundaries', () => {
  const n = 121; // 1200m
  const raw = new Float64Array(n).fill(842.5);
  const smoothed = smoothElevationLoess300m(raw, 10, 300);
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(smoothed[i] - 842.5) < 1e-9, `sample ${i} drifted: ${smoothed[i]}`);
  }
});

test('smoothElevationLoess300m preserves exact 8% linear climb slope with zero boundary droop across first/last 150m', () => {
  const n = 201; // 2 km at 10m step
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = 300 + i * 10 * 0.08;
  }
  const smoothed = smoothElevationLoess300m(raw, 10, 300);
  for (let i = 0; i < n; i++) {
    assert.ok(
      Math.abs(smoothed[i] - raw[i]) < 1e-8,
      `linear slope sample ${i} expected ${raw[i]}, got ${smoothed[i]}`
    );
  }
});

test('smoothElevationLoess300m preserves smooth parabolic summit without chopping peak height', () => {
  const n = 201; // 0..2000m
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dx = i * 10 - 1000;
    raw[i] = 1500 - 0.00015 * dx * dx;
  }
  const smoothed = smoothElevationLoess300m(raw, 10, 300);
  assert.ok(
    Math.abs(smoothed[100] - 1500) < 1e-6,
    `parabolic summit peak was chopped: got ${smoothed[100]}`
  );
  for (let i = 0; i < n; i++) {
    assert.ok(
      Math.abs(smoothed[i] - raw[i]) < 1e-6,
      `parabolic sample ${i} expected ${raw[i]}, got ${smoothed[i]}`
    );
  }
});

test('smoothElevationLoess300m strongly damps ±12m alternating 20m DEM spikes', () => {
  const n = 201;
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const spike = i % 2 === 0 ? 12 : -12;
    raw[i] = 500 + spike;
  }
  const smoothed = smoothElevationLoess300m(raw, 10, 300);
  let maxResidual = 0;
  for (let i = 20; i < n - 20; i++) {
    maxResidual = Math.max(maxResidual, Math.abs(smoothed[i] - 500));
  }
  assert.ok(
    maxResidual < 0.8,
    `expected alternating ±12m spikes damped below 0.8m residual, got ${maxResidual.toFixed(3)}m`
  );
});

test('OSM-tagged 400m bridge with -35m river drop flattens cleanly to a steady abutment-to-abutment grade', () => {
  const grid = buildEastboundGrid(2000, 10);
  const rawDem = new Float64Array(grid.n);
  // Road climbs gently at +1% from 200m to 220m, except a 400m river bridge [800m..1200m] drops -35m into water
  for (let i = 0; i < grid.n; i++) {
    const d = i * 10;
    const roadY = 200 + d * 0.01;
    rawDem[i] = d >= 800 && d <= 1200 ? roadY - 35 : roadY;
  }

  const bridgeSeg: OsmBrunnelSegment = {
    type: 'bridge',
    lat0: grid.baseLat,
    lon0: grid.baseLon + 800 / grid.metersPerDegLon,
    lat1: grid.baseLat,
    lon1: grid.baseLon + 1200 / grid.metersPerDegLon,
  };

  const osmSpans = matchOsmBrunnelSegmentsToRoute(
    grid.distancesM,
    grid.lats,
    grid.lons,
    rawDem,
    [bridgeSeg],
    10
  );
  assert.equal(osmSpans.length, 1);
  assert.equal(osmSpans[0].type, 'bridge');
  assert.equal(osmSpans[0].source, 'osm');
  assert.ok(Math.abs(osmSpans[0].startM - 800) <= 20);
  assert.ok(Math.abs(osmSpans[0].endM - 1200) <= 20);

  const flattened = flattenStructureSpans(rawDem, osmSpans, 10);
  const smoothed = smoothElevationLoess300m(flattened, 10, 300);

  // Every sample across the bridge must track the steady +1% road grade (200 + 0.01*d) within 0.25m
  for (let i = 75; i <= 125; i++) {
    const expected = 200 + i * 10 * 0.01;
    assert.ok(
      Math.abs(smoothed[i] - expected) < 0.25,
      `bridge sample ${i * 10}m expected ${expected.toFixed(2)}m, got ${smoothed[i].toFixed(2)}m`
    );
  }
});

test('OSM-tagged 1200m tunnel under +180m mountain ridge flattens cleanly to a steady portal-to-portal grade', () => {
  const grid = buildEastboundGrid(3000, 10);
  const rawDem = new Float64Array(grid.n);
  // Steady 3% climb from 600m to 690m, with a +180m mountain ridge overhead across [900m..2100m]
  for (let i = 0; i < grid.n; i++) {
    const d = i * 10;
    const roadY = 600 + d * 0.03;
    if (d >= 900 && d <= 2100) {
      const u = (d - 900) / 1200; // 0..1
      const ridge = 180 * Math.sin(u * Math.PI);
      rawDem[i] = roadY + ridge;
    } else {
      rawDem[i] = roadY;
    }
  }

  const tunnelSeg: OsmBrunnelSegment = {
    type: 'tunnel',
    lat0: grid.baseLat,
    lon0: grid.baseLon + 900 / grid.metersPerDegLon,
    lat1: grid.baseLat,
    lon1: grid.baseLon + 2100 / grid.metersPerDegLon,
  };

  const osmSpans = matchOsmBrunnelSegmentsToRoute(
    grid.distancesM,
    grid.lats,
    grid.lons,
    rawDem,
    [tunnelSeg],
    10
  );
  assert.equal(osmSpans.length, 1);
  assert.equal(osmSpans[0].type, 'tunnel');
  assert.equal(osmSpans[0].source, 'osm');

  const flattened = flattenStructureSpans(rawDem, osmSpans, 10);
  const smoothed = smoothElevationLoess300m(flattened, 10, 300);

  for (let i = 85; i <= 215; i++) {
    const expected = 600 + i * 10 * 0.03;
    assert.ok(
      Math.abs(smoothed[i] - expected) < 0.3,
      `tunnel sample ${i * 10}m expected ${expected.toFixed(2)}m, got ${smoothed[i].toFixed(2)}m`
    );
  }
});

test('perpendicular (90°) highway overpass does NOT trigger false OSM brunnel flattening', () => {
  const grid = buildEastboundGrid(1000, 10);
  const rawDem = new Float64Array(grid.n).fill(300);

  // North-South highway bridge crossing our East-West route perpendicularly at d = 500m
  const overpassSeg: OsmBrunnelSegment = {
    type: 'bridge',
    lat0: grid.baseLat - 80 / grid.metersPerDegLat,
    lon0: grid.baseLon + 500 / grid.metersPerDegLon,
    lat1: grid.baseLat + 80 / grid.metersPerDegLat,
    lon1: grid.baseLon + 500 / grid.metersPerDegLon,
  };

  const spans = matchOsmBrunnelSegmentsToRoute(
    grid.distancesM,
    grid.lats,
    grid.lons,
    rawDem,
    [overpassSeg],
    10
  );
  assert.equal(spans.length, 0, '90° crossing overpass must not match route brunnel');

  // A 60° crossing overpass must also be rejected (> 35° threshold)
  const angledOverpass: OsmBrunnelSegment = {
    type: 'bridge',
    lat0: grid.baseLat - (60 * Math.sin(Math.PI / 3)) / grid.metersPerDegLat,
    lon0: grid.baseLon + (500 - 60 * Math.cos(Math.PI / 3)) / grid.metersPerDegLon,
    lat1: grid.baseLat + (60 * Math.sin(Math.PI / 3)) / grid.metersPerDegLat,
    lon1: grid.baseLon + (500 + 60 * Math.cos(Math.PI / 3)) / grid.metersPerDegLon,
  };
  const angledSpans = matchOsmBrunnelSegmentsToRoute(
    grid.distancesM,
    grid.lats,
    grid.lons,
    rawDem,
    [angledOverpass],
    10
  );
  assert.equal(angledSpans.length, 0, '60° crossing overpass must not match route brunnel');
});

test('heuristic fallback catches untagged -25m viaduct drop and +40m mountain ridge tunnel offline without flattening real climbs', () => {
  const n = 401; // 4000m at 10m step
  const rawDem = new Float64Array(n);
  const origGpx = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const d = i * 10;
    // Flat 0..3000m at 300m, then genuine steady 10% climb 3000..4000m (300m -> 400m)
    const trueRoad = d <= 3000 ? 300 : 300 + (d - 3000) * 0.1;
    origGpx[i] = trueRoad;
    rawDem[i] = trueRoad;
  }

  // 1. Untagged -25m viaduct drop between 500m and 700m (200m span)
  for (let i = 51; i <= 69; i++) {
    rawDem[i] = 275;
  }

  // 2. Untagged +40m smooth mountain ridge tunnel between 1400m and 2200m (800m span)
  for (let i = 140; i <= 220; i++) {
    const u = (i - 140) / 80;
    rawDem[i] = 300 + 40 * Math.sin(u * Math.PI);
  }

  const spans = detectHeuristicStructureSpans(rawDem, origGpx, 10);
  const bridges = spans.filter((s) => s.type === 'bridge');
  const tunnels = spans.filter((s) => s.type === 'tunnel');

  assert.ok(bridges.length >= 1, `expected heuristic bridge detection, got ${JSON.stringify(spans)}`);
  assert.ok(tunnels.length >= 1, `expected heuristic tunnel detection, got ${JSON.stringify(spans)}`);
  assert.equal(bridges[0].source, 'heuristic');
  assert.equal(tunnels[0].source, 'heuristic');

  const flattened = flattenStructureSpans(rawDem, spans, 10);
  const smoothed = smoothElevationLoess300m(flattened, 10, 300);

  // Viaduct drop flattened back near 300m
  for (let i = 52; i <= 68; i++) {
    assert.ok(
      Math.abs(smoothed[i] - 300) < 1.5,
      `untagged viaduct sample ${i * 10}m expected ~300m, got ${smoothed[i].toFixed(2)}m`
    );
  }

  // Tunnel ridge flattened back near 300m
  for (let i = 150; i <= 210; i++) {
    assert.ok(
      Math.abs(smoothed[i] - 300) < 2.0,
      `untagged tunnel sample ${i * 10}m expected ~300m, got ${smoothed[i].toFixed(2)}m`
    );
  }

  // Genuine 10% mountain climb (3200m..4000m) stays intact
  for (let i = 320; i < n; i++) {
    assert.ok(
      Math.abs(smoothed[i] - origGpx[i]) < 0.5,
      `genuine 10% climb sample ${i * 10}m altered: expected ${origGpx[i]}, got ${smoothed[i]}`
    );
  }
});

test('guardBridgeAndTunnelSpikes and mergeStructureSpans prioritize OSM over overlapping heuristic spans', () => {
  const n = 201;
  const rawDem = new Float64Array(n).fill(200);
  const origGpx = new Float64Array(n).fill(200);
  for (let i = 41; i <= 57; i++) rawDem[i] = 160;

  const guarded = guardBridgeAndTunnelSpikes(rawDem, origGpx, 10);
  for (let i = 40; i <= 58; i++) {
    assert.ok(Math.abs(guarded[i] - 200) < 0.5, `viaduct sample ${i} got ${guarded[i]}`);
  }

  const merged = mergeStructureSpans(
    [{ type: 'bridge', startM: 400, endM: 600, source: 'osm' }],
    [
      { type: 'bridge', startM: 410, endM: 590, source: 'heuristic' },
      { type: 'tunnel', startM: 1100, endM: 1500, source: 'heuristic' },
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].source, 'osm');
  assert.equal(merged[1].source, 'heuristic');
});

test('alignRouteElevationWithDem skips synthetic non-geo courses cleanly', async () => {
  const synthetic: CourseRoute = {
    id: 'synthetic-flat',
    name: 'Synthetic Criterium',
    description: 'No GPS coordinates',
    totalDistanceKm: 10,
    totalAscentMeters: 50,
    maxGradient: 0.03,
    sectors: [
      {
        id: 's1',
        name: 'Flat Circuit',
        description: 'Flat',
        startKm: 0,
        endKm: 10,
        lengthKm: 10,
        avgGradient: 0.005,
        maxGradient: 0.03,
      },
    ],
  };

  const result = await alignRouteElevationWithDem(synthetic, { silent: true });
  assert.strictEqual(result, synthetic);
});

test('alignRouteElevationWithDem runs Z=12 Terrarium + OSM bridge flattening + 300m LOESS, caches spans, and falls back offline', async () => {
  const baseLat = 45.0;
  const baseLon = 6.0;
  const metersPerLonDeg = 111_320 * Math.cos((baseLat * Math.PI) / 180);

  const course = buildTestGeoCourse({
    id: 'alpe-mock-z12-v2',
    lengthMeters: 2000,
    baseLat,
    baseLon,
    origElevFn: (d) => 1000 + d * 0.08,
  });

  // Mock Z=12 Terrarium tiles: exact 8% climb starting at 1000m ASL, with a -35m river gorge across [800m..1100m]
  let fetchCount = 0;
  const demCache = createTerrariumDemCache({
    storage: null,
    fetcher: async (url) => {
      fetchCount++;
      const m = url.match(/\/(\d+)\/(\d+)\/(\d+)\.png$/);
      if (!m) return null;
      const z = Number(m[1]);
      const tx = Number(m[2]);
      const ty = Number(m[3]);
      return makeElevFnTerrariumTile(z, tx, ty, baseLat, baseLon, (eastM) => {
        const roadY = 1000 + eastM * 0.08;
        return eastM >= 800 && eastM <= 1100 ? roadY - 35 : roadY;
      });
    },
  });

  const osmBridge: OsmBrunnelSegment = {
    type: 'bridge',
    lat0: baseLat,
    lon0: baseLon + 800 / metersPerLonDeg,
    lat1: baseLat,
    lon1: baseLon + 1100 / metersPerLonDeg,
  };

  const storage = createMemoryStorage();
  const aligned = await alignRouteElevationWithDem(course, {
    demCache,
    osmBrunnelSegments: [osmBridge],
    preferDemOverGpx: true,
    storage,
    silent: true,
  });

  assert.ok(fetchCount >= 1, 'should fetch Z=12 Terrarium tiles when preferDemOverGpx is enabled');
  assert.equal(aligned.gpxProfile?.smoothingWindowMeters, 300);
  assert.equal(aligned.structureSpans?.length, 1);
  assert.equal(aligned.structureSpans?.[0]?.type, 'bridge');
  assert.equal(aligned.structureSpans?.[0]?.source, 'osm');

  // With the -35m river gorge flattened, 2000m @ 8% = +160m gain, finish near 1160m
  assert.ok(
    Math.abs(aligned.totalAscentMeters - 160) <= 6,
    `expected ~160m D+ after bridge flattening, got ${aligned.totalAscentMeters}m`
  );
  assert.ok(
    Math.abs((aligned.finishElevationM ?? 0) - 1160) <= 4,
    `expected finish elevation ~1160m, got ${aligned.finishElevationM}m`
  );
  assert.ok(
    Math.abs(aligned.maxGradient - 0.08) < 0.012,
    `expected maxGradient ~0.08, got ${aligned.maxGradient}`
  );

  // Metadata preserved verbatim & input unmutated
  assert.equal(aligned.sectors[0].roadType, 'cobbles');
  assert.equal(aligned.sectors[0].theme, 'classic');
  assert.equal(aligned.sectors[1].category, 'cat1');
  assert.equal(aligned.banners?.[0]?.id, 'kom-1');
  assert.equal(aligned.urbanZones?.[0]?.name, 'Start Village');
  assert.equal(course.totalAscentMeters, 100);

  // Second call hits IndexedDB cache with ZERO additional Terrarium fetches and restores structureSpans!
  const fetchCountBeforeSecond = fetchCount;
  const freshEmptyDemCache = createTerrariumDemCache({
    storage: null,
    fetcher: async () => {
      fetchCount++;
      return makeConstantTerrariumTile(999);
    },
  });
  const cachedAligned = await alignRouteElevationWithDem(course, {
    demCache: freshEmptyDemCache,
    skipOsmFetch: true,
    preferDemOverGpx: true,
    storage,
    silent: true,
  });
  assert.equal(fetchCount, fetchCountBeforeSecond, 'cached route should trigger zero tile fetches');
  assert.equal(cachedAligned.totalAscentMeters, aligned.totalAscentMeters);
  assert.equal(cachedAligned.structureSpans?.length, 1);
  assert.equal(cachedAligned.structureSpans?.[0]?.type, 'bridge');

  // Offline / tile failure (>15% failed) falls back cleanly to original course without throwing
  const offlineDemCache = createTerrariumDemCache({
    storage: null,
    maxRetries: 0,
    fetcher: async () => null,
  });
  const fallback = await alignRouteElevationWithDem(course, {
    demCache: offlineDemCache,
    skipOsmFetch: true,
    preferDemOverGpx: true,
    storage: null,
    skipCache: true,
    silent: true,
  });
  assert.strictEqual(fallback, course);

  // Default mode (preferDemOverGpx omitted/false) prefers valid authored GPX elevation with zero DEM tile fetches
  let defaultDemFetchCount = 0;
  const untouchedDemCache = createTerrariumDemCache({
    storage: null,
    fetcher: async () => {
      defaultDemFetchCount++;
      return makeConstantTerrariumTile(999);
    },
  });
  const gpxPreferred = await alignRouteElevationWithDem(course, {
    demCache: untouchedDemCache,
    osmBrunnelSegments: [osmBridge],
    storage: null,
    skipCache: true,
    silent: true,
  });
  assert.equal(defaultDemFetchCount, 0, 'valid authored GPX elevation should not fetch DEM tiles by default');
  const startElev = gpxPreferred.gpxProfile?.points[0]?.smoothedElevationM ?? 0;
  assert.ok(
    Math.abs(startElev - 1000) <= 3,
    `expected authored GPX start ~1000m, got ${startElev}m`
  );
  assert.ok(
    Math.abs((gpxPreferred.finishElevationM ?? 0) - 1160) <= 3,
    `expected authored GPX finish ~1160m, got ${gpxPreferred.finishElevationM}m`
  );
});

test('smoothGradeTransitions clamps abrupt grade jumps into smooth vertical curves', () => {
  const n = 101; // 1000m at 10m step
  const sharpV = new Float64Array(n);
  // 0..500m: -6% descent; 500..1000m: +8% climb (instant 14% grade jump at i=50)
  for (let i = 0; i < n; i++) {
    const d = i * 10;
    sharpV[i] = d <= 500 ? 500 - d * 0.06 : 470 + (d - 500) * 0.08;
  }
  const smoothed = smoothGradeTransitions(sharpV, 10, MAX_GRADE_DELTA_PER_10M);
  let maxStepGradeDelta = 0;
  for (let i = 1; i < n - 1; i++) {
    const gPrev = (smoothed[i] - smoothed[i - 1]) / 10;
    const gNext = (smoothed[i + 1] - smoothed[i]) / 10;
    maxStepGradeDelta = Math.max(maxStepGradeDelta, Math.abs(gNext - gPrev));
  }
  assert.ok(
    maxStepGradeDelta <= MAX_GRADE_DELTA_PER_10M * 1.15,
    `expected smooth vertical curve grade delta <= ${MAX_GRADE_DELTA_PER_10M * 1.15}, got ${maxStepGradeDelta}`
  );
});

test('computeElevationGainDeadband filters micro-oscillations below 2.5m deadband', () => {
  const noisyFlat = new Float64Array(100);
  for (let i = 0; i < 100; i++) {
    noisyFlat[i] = 400 + (i % 2 === 0 ? 1.0 : -1.0);
  }
  assert.equal(computeElevationGainDeadband(noisyFlat, 2.5), 0);

  const realClimb = new Float64Array([100, 110, 120, 118, 125, 140]);
  assert.equal(computeElevationGainDeadband(realClimb, 2.5), 40);
});

test('PelotonRenderer3D consolidated part-mask shaders never emit invalid vec3 assignments to vec4 vColor', () => {
  const peloton = new PelotonRenderer3D(8);
  try {
    for (const prop of ['bikeFrameMesh', 'torsoMesh', 'headMesh', 'calfMesh'] as const) {
      const mesh = (peloton as unknown as Record<string, THREE.InstancedMesh>)[prop];
      const mat = mesh.material as THREE.MeshLambertMaterial;
      assert.ok(typeof mat.onBeforeCompile === 'function', `${prop} should patch shader`);
      const fakeShader = {
        vertexShader: THREE.ShaderLib.lambert.vertexShader,
        fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
        uniforms: {},
      };
      mat.onBeforeCompile(
        fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
        {} as THREE.WebGLRenderer
      );
      assert.equal(
        fakeShader.vertexShader.includes('vColor = vec3'),
        false,
        `${prop} shader must not assign vec3 to Three.js r187 varying vec4 vColor`
      );
      assert.ok(
        fakeShader.vertexShader.includes('vColor = vec4( 1.0 )'),
        `${prop} shader should initialize vColor as vec4( 1.0 )`
      );
      assert.ok(mesh.geometry.getAttribute('aPartMask'), `${prop} must carry aPartMask attribute`);
      assert.ok(mesh.geometry.getAttribute('aAltColor'), `${prop} must carry aAltColor attribute`);
    }
  } finally {
    peloton.dispose();
  }
});

test('latLonToTilePixel stays consistent between shared terrariumDem and Z=12 coordinates', () => {
  const p = latLonToTilePixel(45.091, 6.068, 12);
  assert.ok(p.tx >= 0 && p.tx < 4096);
  assert.ok(p.ty >= 0 && p.ty < 4096);
  assert.ok(p.px >= 0 && p.px < TERRARIUM_TILE_SIZE);
  assert.ok(p.py >= 0 && p.py < TERRARIUM_TILE_SIZE);
});
