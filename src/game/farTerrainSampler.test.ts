/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FAR_TERRAIN_BAND_CONFIGS,
  FAR_TERRAIN_CACHE_KEY,
  MID_TERRAIN_BAND_CONFIGS,
  boxSmoothSatelliteRgbs,
  buildEsriImageryTileUrl,
  buildTerrariumTileUrl,
  classifyMidLandCover,
  computeSmoothedMacroBearings,
  decodeTerrariumElevationM,
  detectWaterSample,
  ensureFarTerrainForCourse,
  estimateRegionalTreelineAndSnowline,
  extractGeoPointsSpine,
  fallbackTerrainColorForElevation,
  getCachedFarTerrain,
  interpolateMissingElevations,
  latLonToTilePixel,
  quantizeHexColor,
  sampleFarTerrainForGeoPoints,
  sampleRgb3x3Kernel,
  type TilePixelLoader,
} from './farTerrainSampler.ts';
import {
  createAppStorageController,
  type AppStorageIdbBackend,
  type KvBatchOp,
  type KvRecord,
  type StorageLike,
} from './appStorage.ts';
import {
  parseCourseRouteFromJson,
  serializeCourseRouteToJson,
} from './courseJsonPortable.ts';
import { CourseRoute } from './types.ts';

function encodeTerrariumRgb(elevationM: number): [number, number, number] {
  const shifted = elevationM + 32768;
  const r = Math.floor(shifted / 256);
  const rem = shifted - r * 256;
  const g = Math.floor(rem);
  const b = Math.round((rem - g) * 256);
  return [
    Math.max(0, Math.min(255, r)),
    Math.max(0, Math.min(255, g)),
    Math.max(0, Math.min(255, b)),
  ];
}

function createSolidTile(r: number, g: number, b: number, a: number = 255): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function createMemoryIdbAndController() {
  const rows = new Map<string, KvRecord>();
  const idb: AppStorageIdbBackend = {
    async getAll() {
      return Array.from(rows.values());
    },
    async applyBatch(ops: KvBatchOp[]) {
      for (const op of ops) {
        if (op.type === 'put') {
          rows.set(op.key, { key: op.key, value: op.value, updatedAt: op.updatedAt });
        } else {
          rows.delete(op.key);
        }
      }
    },
  };
  const lsStore = new Map<string, string>();
  const local: StorageLike = {
    getItem: (k) => (lsStore.has(k) ? lsStore.get(k)! : null),
    setItem: (k, v) => {
      lsStore.set(k, v);
    },
    removeItem: (k) => {
      lsStore.delete(k);
    },
  };
  return {
    rows,
    controller: createAppStorageController({ idbBackend: idb, localStorageRef: local }),
  };
}

test('Terrarium elevation decoder and Esri/Terrarium tile URL builders follow exact specifications', () => {
  assert.equal(
    buildTerrariumTileUrl(10, 520, 360),
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/10/520/360.png'
  );
  // Esri World Imagery uses {z}/{y}/{x} ordering
  assert.equal(
    buildEsriImageryTileUrl(11, 1040, 720),
    'https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/tile/11/720/1040'
  );

  // Verify band zooms: Z=10 for 28 & 14 km, Z=11 for 6 & 2.5 km, ordered farthest -> nearest
  assert.deepEqual(
    FAR_TERRAIN_BAND_CONFIGS.map((b) => [b.offsetKm, b.zoom]),
    [
      [28, 10],
      [14, 10],
      [6, 11],
      [2.5, 11],
    ]
  );

  // Verify midground band zooms: Z=12 for 1.1 km, 0.45 km, 0.15 km, ordered farthest -> nearest
  assert.deepEqual(
    MID_TERRAIN_BAND_CONFIGS.map((b) => [b.offsetKm, b.zoom]),
    [
      [1.1, 12],
      [0.45, 12],
      [0.15, 12],
    ]
  );

  for (const ele of [0, 12.5, 845.25, 2642.75, -18.5]) {
    const [r, g, b] = encodeTerrariumRgb(ele);
    const decoded = decodeTerrariumElevationM(r, g, b);
    assert.ok(Math.abs(decoded - ele) < 0.02, `expected ~${ele}, got ${decoded}`);
  }
});

test('boxSmoothSatelliteRgbs, estimateRegionalTreelineAndSnowline, and classifyMidLandCover classify all 7 cover types accurately', () => {
  // 5-sample sliding box window smooths isolated road/roof spikes
  const rawRgbs: Array<[number, number, number] | null> = [
    [60, 100, 60],
    [62, 102, 62],
    [250, 250, 250], // isolated bright roof/road spike
    [58, 98, 58],
    [60, 100, 60],
  ];
  const smoothed = boxSmoothSatelliteRgbs(rawRgbs, 5);
  assert.equal(smoothed.length, 5);
  assert.ok(smoothed[2]);
  // Center spike (250) averaged with four ~60 neighbors drops to ~98
  assert.ok(smoothed[2]![0] < 105 && smoothed[2]![1] < 135);

  const { treelineM, snowlineM } = estimateRegionalTreelineAndSnowline(45.0);
  // At 45°N: treeline = max(850, 3900 - 45*45) = 1875m, snowline = 2625m
  assert.equal(treelineM, 1875);
  assert.equal(snowlineM, 2625);

  // 1. water: coastal <= 2m blue-dominant or flat inland lake
  assert.equal(
    classifyMidLandCover({
      elevationM: 0,
      roadElevM: 8,
      offsetKm: 0.45,
      smoothedRgb: [36, 76, 126],
      isLocallyFlat: true,
      treelineM,
      snowlineM,
    }),
    'water'
  );

  // 2. snow: above snowlineM or bright cool white above treelineM
  assert.equal(
    classifyMidLandCover({
      elevationM: 2700,
      roadElevM: 2200,
      offsetKm: 1.1,
      smoothedRgb: [160, 165, 170],
      treelineM,
      snowlineM,
    }),
    'snow'
  );
  assert.equal(
    classifyMidLandCover({
      elevationM: 2050,
      roadElevM: 1850,
      offsetKm: 1.1,
      smoothedRgb: [210, 218, 228],
      treelineM,
      snowlineM,
    }),
    'snow'
  );

  // 3. rock: steep lateral slope (> 26°) even below treeline, or grey rock above treeline
  assert.equal(
    classifyMidLandCover({
      elevationM: 950,
      roadElevM: 600, // +350m over 450m offset = 37.9° (> 26°)
      offsetKm: 0.45,
      smoothedRgb: [64, 108, 62],
      treelineM,
      snowlineM,
    }),
    'rock'
  );
  assert.equal(
    classifyMidLandCover({
      elevationM: 2100,
      roadElevM: 1980,
      offsetKm: 1.1,
      smoothedRgb: [132, 134, 130],
      treelineM,
      snowlineM,
    }),
    'rock'
  );

  // 4. forest: dark green-dominant RGB below treelineM
  assert.equal(
    classifyMidLandCover({
      elevationM: 750,
      roadElevM: 680,
      offsetKm: 0.45,
      smoothedRgb: [58, 94, 54],
      treelineM,
      snowlineM,
    }),
    'forest'
  );

  // 5. farmland: warm golden/ochre or patchwork light green on gentle slopes (< 10°) below treelineM
  assert.equal(
    classifyMidLandCover({
      elevationM: 220,
      roadElevM: 200, // 20m over 450m = 2.5° (< 10°)
      offsetKm: 0.45,
      smoothedRgb: [162, 146, 94],
      treelineM,
      snowlineM,
    }),
    'farmland'
  );

  // 6. arid: dry tan/sand/reddish low-green RGB
  assert.equal(
    classifyMidLandCover({
      elevationM: 420,
      roadElevM: 380,
      offsetKm: 0.45,
      smoothedRgb: [176, 138, 102],
      treelineM,
      snowlineM,
    }),
    'arid'
  );

  // 7. meadow: default mid/light green below treelineM
  assert.equal(
    classifyMidLandCover({
      elevationM: 880,
      roadElevM: 760, // 120m over 450m = 14.9° (too steep for farmland, moderate green)
      offsetKm: 0.45,
      smoothedRgb: [110, 142, 96],
      treelineM,
      snowlineM,
    }),
    'meadow'
  );
});

test('3x3 RGB kernel suppresses isolated noise and water detection distinguishes sea, lakes, and lowlands', () => {
  const tile = createSolidTile(80, 112, 72);
  // Put a bright white roof pixel right in the center (100, 100)
  const centerOff = (100 * 256 + 100) * 4;
  tile[centerOff] = 250;
  tile[centerOff + 1] = 250;
  tile[centerOff + 2] = 250;

  const avg = sampleRgb3x3Kernel(tile, 100, 100);
  assert.ok(avg);
  // 8 surrounding foliage pixels dampen the single roof pixel dramatically
  assert.ok(avg[0] < 105 && avg[1] < 135 && avg[2] < 100);
  assert.match(quantizeHexColor(avg[0], avg[1], avg[2]), /^#[0-9a-f]{6}$/);

  // Coastal sea (<= 2m + blue-dominant)
  assert.equal(detectWaterSample(0, [34, 72, 118], true), true);
  // Coastal sandy beach (<= 2m but tan/non-blue) -> NOT water
  assert.equal(detectWaterSample(1.5, [196, 178, 136], true), false);
  // Inland flat mountain lake (strong blue ratio + flat)
  assert.equal(detectWaterSample(480, [38, 76, 128], true), true);
  // Inland green valley (flat but green, not blue) -> NOT water
  assert.equal(detectWaterSample(480, [74, 112, 68], true), false);
  // Missing satellite RGB -> NOT water
  assert.equal(detectWaterSample(0, null, true), false);
});

test('smoothed 4 km macro-bearing stays steady across steep mountain switchbacks', () => {
  // Build a 10 km climb heading generally North (increasing lat) with aggressive ±250m East-West hairpins
  const geoPoints: [number, number][] = [];
  for (let i = 0; i <= 40; i++) {
    const lat = 45.05 + i * 0.00225; // ~250m North per step
    const zigzag = (i % 2 === 0 ? 1 : -1) * 0.0028; // ~220m E/W switchback wobble
    geoPoints.push([lat, 6.07 + zigzag]);
  }

  const bearings = computeSmoothedMacroBearings(geoPoints, 250, 4000);
  assert.equal(bearings.length, geoPoints.length);

  // Every interior bearing should stay closely aligned to North (0 rad), never flipping 180°
  for (let i = 4; i < bearings.length - 4; i++) {
    assert.ok(
      Math.abs(bearings[i]) < 0.25,
      `Switchback bearing at idx ${i} deviated too far from North: ${bearings[i]} rad`
    );
  }
});

test('interpolateMissingElevations linearly fills NaN gaps and returns null if all samples are missing', () => {
  const filled = interpolateMissingElevations([Number.NaN, 100, Number.NaN, Number.NaN, 400, Number.NaN]);
  assert.deepEqual(filled, [100, 100, 200, 300, 400, 400]);

  // All-missing must return null rather than fabricating 0m ocean
  assert.equal(interpolateMissingElevations([Number.NaN, Number.NaN, Number.NaN]), null);
});

test('sampler deduplicates tile requests, chooses scenic lookSide, interpolates missing elevation tiles, and falls back when satellite fails', async () => {
  // 5 km straight Eastbound route along latitude 45.0°N
  const geoPoints: [number, number][] = [];
  for (let i = 0; i <= 20; i++) {
    geoPoints.push([45.0, 6.0 + i * 0.00317]); // ~250m East per step
  }

  // Right (+90° = South, higher pixel Y) has tall Alpine mountains (~2150m);
  // Left (-90° = North, lower pixel Y) has flat low plains (~140m).
  const fetchCounts = new Map<string, number>();

  const mockLoader: TilePixelLoader = async (kind, z, x, y) => {
    const key = `${kind}:${z}/${x}/${y}`;
    fetchCounts.set(key, (fetchCounts.get(key) || 0) + 1);

    if (kind === 'satellite') {
      // Simulate CORS / satellite failure on all tiles to verify biome elevation fallback
      return null;
    }

    const ref = latLonToTilePixel(45.0, 6.03, z);
    const [southR, southG, southB] = encodeTerrariumRgb(2150);
    const [northR, northG, northB] = encodeTerrariumRgb(140);
    if (y > ref.y) return createSolidTile(southR, southG, southB);
    if (y < ref.y) return createSolidTile(northR, northG, northB);

    // Route lies inside this tile row: South of route (py > ref.py) is Alpine peaks, North is plains
    const buf = new Uint8ClampedArray(256 * 256 * 4);
    for (let py = 0; py < 256; py++) {
      const isSouth = py > ref.py;
      const r = isSouth ? southR : northR;
      const g = isSouth ? southG : northG;
      const b = isSouth ? southB : northB;
      for (let px = 0; px < 256; px++) {
        const off = (py * 256 + px) * 4;
        buf[off] = r;
        buf[off + 1] = g;
        buf[off + 2] = b;
        buf[off + 3] = 255;
      }
    }
    return buf;
  };

  const profile = await sampleFarTerrainForGeoPoints(geoPoints, {
    theme: 'alpine',
    tileLoader: mockLoader,
  });

  assert.ok(profile, 'Expected valid FarTerrainProfile even when satellite tiles fail');
  assert.equal(profile.version, 3);
  assert.equal(profile.startOffsetM, -25000);
  assert.equal(profile.sampleStepM, 250);
  assert.equal(profile.lookSide, 1, 'Should pick South (+90° right) side with higher Alpine relief');
  assert.equal(profile.meanLat, 45);
  assert.equal(profile.midSampleStepM, 125);
  assert.equal(profile.midLeadInM, 2000);
  assert.equal(profile.midLeadOutM, 2000);
  assert.equal(profile.bands.length, 4);
  assert.deepEqual(
    profile.bands.map((b) => b.offsetKm),
    [28, 14, 6, 2.5]
  );
  assert.ok(profile.midBands);
  assert.equal(profile.midBands.length, 3);
  assert.deepEqual(
    profile.midBands.map((b) => b.offsetKm),
    [1.1, 0.45, 0.15]
  );

  // Every unique tile was fetched at most once during the entire run
  for (const [key, count] of fetchCounts.entries()) {
    assert.equal(count, 1, `Tile ${key} was fetched ${count} times instead of 1`);
  }

  // Concatenated [leadIn (100 samples), mainRoute (geoPoints.length), leadOut (100 samples)]
  const expectedTotalSamples = 100 + geoPoints.length + 100;
  const expectedFallback = fallbackTerrainColorForElevation(2150, 'alpine');
  for (const band of profile.bands) {
    assert.equal(band.elevationsM.length, expectedTotalSamples);
    assert.equal(band.colors.length, expectedTotalSamples);
    assert.equal(band.isWater.length, expectedTotalSamples);
    assert.ok(band.elevationsM.every((e) => e > 1500));
    assert.ok(band.colors.every((c) => c === expectedFallback));
    assert.ok(band.isWater.every((w) => w === false));
  }

  // MidBands cover -2000m to 5000m + 2000m = 9000m at 125m step -> 73 samples
  const expectedMidSamples = 16 + (geoPoints.length - 1) * 2 + 1 + 16;
  for (const mb of profile.midBands) {
    assert.equal(mb.distM.length, expectedMidSamples);
    assert.equal(mb.distM[0], -2000);
    assert.equal(mb.distM[mb.distM.length - 1], 7000);
    assert.equal(mb.elevationsM.length, expectedMidSamples);
    assert.equal(mb.roadElevM.length, expectedMidSamples);
    assert.equal(mb.tintColors.length, expectedMidSamples);
    assert.equal(mb.cover.length, expectedMidSamples);
    assert.ok(mb.elevationsM.every((e) => e > 1500));
    assert.ok(mb.cover.every((c) => c === 'rock'));
  }
});

test('missing elevation tile inside a route is linearly interpolated and never treated as 0m ocean', async () => {
  // Long enough Eastbound route (~25 km) to span multiple Z=11 tiles
  const geoPoints: [number, number][] = [];
  for (let i = 0; i <= 100; i++) {
    geoPoints.push([45.0, 6.0 + i * 0.00317]);
  }

  const seenZ11X = new Set<number>();
  for (const [lat, lon] of geoPoints) {
    seenZ11X.add(latLonToTilePixel(lat, lon, 11).x);
  }
  const sortedX = Array.from(seenZ11X).sort((a, b) => a - b);
  const droppedTileX = sortedX.length >= 2 ? sortedX[Math.floor(sortedX.length / 2)] : sortedX[0];

  const mockLoader: TilePixelLoader = async (kind, z, x) => {
    if (kind === 'elevation' && z === 11 && x === droppedTileX) {
      // Simulate failed elevation tile in the middle of the stage
      return null;
    }
    if (kind === 'elevation') {
      const [r, g, b] = encodeTerrariumRgb(920);
      return createSolidTile(r, g, b);
    }
    // Dropped elevation tile sits under blue satellite water color: since elevation is missing (not 0m),
    // it must still interpolate to ~920m and never be treated as 0m ocean!
    if (z === 11 && x === droppedTileX) {
      return createSolidTile(35, 75, 130);
    }
    return createSolidTile(74, 112, 68);
  };

  const profile = await sampleFarTerrainForGeoPoints(geoPoints, {
    theme: 'alpine',
    tileLoader: mockLoader,
  });

  assert.ok(profile);
  const nearBand = profile.bands[3]; // 2.5 km (Z=11)
  assert.ok(
    nearBand.elevationsM.every((e) => Math.abs(e - 920) < 1),
    'Missing elevation tile should interpolate cleanly to ~920m instead of 0m'
  );
  assert.ok(
    nearBand.isWater.every((w) => w === false),
    'Interpolated missing elevation tile must never be flagged as ocean water'
  );
});

test('ensureFarTerrainForCourse caches v2 profiles in IndexedDB, invalidates stale v1 profiles, and portable JSON round-trips cleanly', async () => {
  const { rows, controller } = createMemoryIdbAndController();
  await controller.init();

  const track = Array.from({ length: 41 }, (_, i) => ({
    lat: 43.8 + i * 0.0005,
    lon: 7.75 + i * 0.003,
    ele: 20 + i * 2,
    cumulativeDistanceMeters: i * 250,
  }));
  const spine = extractGeoPointsSpine(track, 250);
  assert.ok(spine.length >= 35);

  const course: CourseRoute = {
    id: 'san-remo-coast',
    name: 'San Remo Coastal Test',
    description: 'Coastal road test',
    totalDistanceKm: 10,
    totalAscentMeters: 80,
    maxGradient: 0.03,
    theme: 'mediterranean',
    sectors: [
      {
        id: 's1',
        name: 'Coast Road',
        description: 'Flat coastal road',
        startKm: 0,
        endKm: 10,
        avgGradient: 0.005,
        maxGradient: 0.03,
        theme: 'mediterranean',
      },
    ],
    geoPoints: spine,
  };

  let loaderCalls = 0;
  const mockLoader: TilePixelLoader = async (kind) => {
    loaderCalls++;
    if (kind === 'elevation') {
      const [r, g, b] = encodeTerrariumRgb(0);
      return createSolidTile(r, g, b);
    }
    return createSolidTile(32, 74, 128); // Mediterranean blue sea
  };

  const first = await ensureFarTerrainForCourse(course, {
    storage: controller.heavyStorage,
    tileLoader: mockLoader,
  });
  await controller.flushWrites();

  assert.ok(first);
  assert.equal(first.version, 3);
  assert.equal(first.startOffsetM, -25000);
  assert.equal(first.midSampleStepM, 125);
  assert.equal(first.midLeadInM, 2000);
  assert.equal(first.midLeadOutM, 2000);
  assert.equal(first.midBands?.length, 3);
  assert.ok(loaderCalls > 0);
  assert.ok(first.bands[0].isWater.every((w) => w === true));
  assert.ok(first.midBands![0].cover.every((c) => c === 'water'));
  assert.ok(rows.has(FAR_TERRAIN_CACHE_KEY), 'Profile should be persisted in IndexedDB kv_store');

  // Loading a fresh course object with the same geoPoints (even under a newly saved ID) hits IndexedDB cache with 0 tile loads
  const savedCopy: CourseRoute = {
    ...course,
    id: 'san-remo-saved-copy',
    farTerrain: undefined,
  };
  const callsBeforeCacheHit = loaderCalls;
  const cachedDirect = getCachedFarTerrain(savedCopy, controller.heavyStorage);
  assert.ok(cachedDirect);
  const second = await ensureFarTerrainForCourse(savedCopy, {
    storage: controller.heavyStorage,
    tileLoader: mockLoader,
  });
  assert.deepEqual(second, first);
  assert.equal(loaderCalls, callsBeforeCacheHit, 'Cache hit should perform zero additional tile loads');

  // Stale v2 profile (version: 2 or missing midBands) is treated as invalid and automatically re-sampled to v3
  const staleV2Course: CourseRoute = {
    ...course,
    id: 'san-remo-stale-v2',
    farTerrain: {
      version: 2,
      startOffsetM: -25000,
      sampleStepM: 250,
      lookSide: 1,
      bands: first.bands,
    },
  };
  const rawCache = JSON.parse(controller.heavyStorage.getItem(FAR_TERRAIN_CACHE_KEY) || '{}');
  for (const k of Object.keys(rawCache)) {
    rawCache[k].profile.version = 2;
    delete rawCache[k].profile.midBands;
  }
  controller.heavyStorage.setItem(FAR_TERRAIN_CACHE_KEY, JSON.stringify(rawCache));
  assert.equal(getCachedFarTerrain(staleV2Course, controller.heavyStorage), null);

  const callsBeforeStaleRefresh = loaderCalls;
  const refreshed = await ensureFarTerrainForCourse(staleV2Course, {
    storage: controller.heavyStorage,
    tileLoader: mockLoader,
  });
  assert.ok(refreshed);
  assert.equal(refreshed.version, 3);
  assert.equal(refreshed.startOffsetM, -25000);
  assert.equal(refreshed.midBands?.length, 3);
  assert.ok(loaderCalls > callsBeforeStaleRefresh, 'Stale v2 entry must trigger a fresh v3 re-sample');

  // Portable JSON round-trip preserves geoPoints, farTerrain bands, and midBands cleanly
  const json = serializeCourseRouteToJson(course);
  const restored = parseCourseRouteFromJson(json);
  assert.deepEqual(restored.geoPoints, course.geoPoints);
  assert.deepEqual(restored.farTerrain?.bands, first.bands);
  assert.deepEqual(restored.farTerrain?.midBands, first.midBands);
  assert.equal(restored.farTerrain?.version, 3);
  assert.equal(restored.farTerrain?.meanLat, first.meanLat);

  // Backwards compatibility: legacy JSON without geoPoints or farTerrain still parses cleanly
  const legacy: CourseRoute = { ...course, geoPoints: undefined, farTerrain: undefined };
  const restoredLegacy = parseCourseRouteFromJson(serializeCourseRouteToJson(legacy));
  assert.equal(restoredLegacy.geoPoints, undefined);
  assert.equal(restoredLegacy.farTerrain, undefined);
});
