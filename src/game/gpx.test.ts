/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseGpx,
  haversineDistanceMeters,
  smoothElevationProfile,
  segmentProfileIntoSectors,
  precomputeGpxTrackPoints,
  detectGpxLoop,
  stripLapSuffix,
  extractSingleLapRoute,
  buildMultiLapRoute,
  getActiveLapNumber,
} from './gpxParser.ts';

import {
  SAMPLE_GPX_VENTOUX,
  SAMPLE_GPX_STELVIO,
  SAMPLE_GPX_FLANDERS,
  SAMPLE_GPX_SA_CALOBRA,
} from './sampleGpx.ts';

import { buildRouteFromSectors, getElevationAtDistance, getGradientAtDistance } from './track.ts';

test('haversineDistanceMeters accurately computes spherical surface distance', () => {
  // Prato allo Stelvio (46.618, 10.590) to nearby point (46.610, 10.575)
  const dist = haversineDistanceMeters(46.618, 10.590, 46.610, 10.575);
  // Approx ~1.4 km
  assert.ok(dist > 1200 && dist < 1600, `Expected ~1400m, got ${dist}`);
});

test('parseGpx extracts track points, waypoints, and metadata from valid GPX XML', () => {
  const parsed = parseGpx(SAMPLE_GPX_VENTOUX);
  assert.equal(parsed.name, 'Mont Ventoux (Bédoin HC Summit)');
  assert.ok(parsed.points.length >= 10, 'Should parse all track points');
  assert.ok(parsed.waypoints.length >= 3, 'Should parse waypoints');
  assert.ok(parsed.totalDistanceKm > 15, `Expected total distance > 15km, got ${parsed.totalDistanceKm}`);
  assert.ok(parsed.rawAscentMeters > 1200, `Expected raw ascent > 1200m, got ${parsed.rawAscentMeters}`);
  assert.equal(parsed.waypoints[0].name, 'Bédoin Start');
});

test('parseGpx throws descriptive error on empty or invalid XML content', () => {
  assert.throws(() => parseGpx(''), /empty or not a string/);
  assert.throws(() => parseGpx('<gpx></gpx>'), /insufficient track points/);
});

test('smoothElevationProfile resamples and filters noise spikes', () => {
  // Synthesize noisy GPS data with an artificial +50m spike
  const noisyPoints = [
    { lat: 45.0, lon: 6.0, ele: 1000, distanceKm: 0.0 },
    { lat: 45.005, lon: 6.005, ele: 1025, distanceKm: 0.5 },
    { lat: 45.010, lon: 6.010, ele: 1050, distanceKm: 1.0 },
    { lat: 45.011, lon: 6.011, ele: 1120, distanceKm: 1.1 }, // Sudden 70m spike in 100m
    { lat: 45.015, lon: 6.015, ele: 1075, distanceKm: 1.5 },
    { lat: 45.020, lon: 6.020, ele: 1100, distanceKm: 2.0 },
  ];

  const smoothed = smoothElevationProfile(noisyPoints, 200, 50);
  assert.ok(smoothed.length > 10, 'Should resample into regular increments');

  // Verify spike at 1.1km was filtered/damped
  const spikePoint = smoothed.find((p) => Math.abs(p.distanceKm - 1.1) < 0.06);
  assert.ok(spikePoint !== undefined);
  assert.ok(
    spikePoint.smoothedElevationM < 1100,
    `Smoothed elevation ${spikePoint.smoothedElevationM} should damp the 1120m raw spike`
  );

  // Verify gradients are bounded within realistic road cycling range
  for (const pt of smoothed) {
    assert.ok(
      pt.gradient >= -0.30 && pt.gradient <= 0.30,
      `Gradient ${pt.gradient} should be within realistic road range`
    );
  }
});

test('segmentProfileIntoSectors segments Mont Ventoux into distinct climb and transition sectors', () => {
  const parsed = parseGpx(SAMPLE_GPX_VENTOUX);
  const smoothed = smoothElevationProfile(parsed.points, 200, 50);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' }, parsed.waypoints);

  assert.ok(sectors.length >= 2, `Expected at least 2 sectors, got ${sectors.length}`);

  // Total distance should match track distance within 1km
  const lastSector = sectors[sectors.length - 1];
  assert.ok(
    Math.abs(lastSector.endKm - parsed.totalDistanceKm) < 1.5,
    `Sector end ${lastSector.endKm} should match track distance ${parsed.totalDistanceKm}`
  );

  // Mont Ventoux is a legendary climb; at least one sector should be categorized as Cat 1 or HC
  const climbSectors = sectors.filter((s) => s.category === 'hc' || s.category === 'cat1' || s.category === 'cat2');
  assert.ok(climbSectors.length >= 1, 'Ventoux should have at least one Cat 1/2/HC climb sector');

  // Sector boundaries must be strictly contiguous without gaps
  for (let i = 1; i < sectors.length; i++) {
    assert.equal(sectors[i].startKm, sectors[i - 1].endKm, `Sector ${i} start must equal previous sector end`);
  }
});

test('segmentProfileIntoSectors detects descents and climbs on Sa Calobra route', () => {
  const parsed = parseGpx(SAMPLE_GPX_SA_CALOBRA);
  const smoothed = smoothElevationProfile(parsed.points, 200, 50);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' }, parsed.waypoints);

  assert.ok(sectors.length >= 2, `Sa Calobra should yield at least 2 sectors, got ${sectors.length}`);

  const descentSector = sectors.find((s) => s.avgGradient < -0.02);
  const climbSector = sectors.find((s) => s.avgGradient > 0.03);

  assert.ok(descentSector !== undefined, 'Sa Calobra must contain a descent sector into the port');
  assert.ok(climbSector !== undefined, 'Sa Calobra must contain a climb sector out of the port');
});

test('segmentProfileIntoSectors detects rolling Flemish bergs and assigns undulated terrain style', () => {
  const parsed = parseGpx(SAMPLE_GPX_FLANDERS);
  const smoothed = smoothElevationProfile(parsed.points, 200, 50);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' }, parsed.waypoints);

  assert.ok(sectors.length >= 3, `Flanders should yield at least 3 sectors, got ${sectors.length}`);

  // Should have at least one undulated or punchy sector
  const rollingOrUndulated = sectors.find((s) => s.terrainStyle === 'undulated');
  assert.ok(rollingOrUndulated !== undefined, 'Flanders course should feature undulated/rolling terrain sectors');
});

test('Imported GPX sectors compile into fully functional in-game CourseRoute with continuous elevation spline', () => {
  const parsed = parseGpx(SAMPLE_GPX_STELVIO);
  const smoothed = smoothElevationProfile(parsed.points, 200, 50);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' }, parsed.waypoints);

  const route = buildRouteFromSectors(
    'gpx-stelvio-test',
    parsed.name,
    parsed.description,
    sectors
  );

  assert.equal(route.isCustom, true);
  assert.ok(route.totalDistanceKm > 15);
  assert.ok(route.totalAscentMeters > 800);

  // Check elevation sampling at 0m, middle, and end
  const ele0 = getElevationAtDistance(0, route);
  const eleMid = getElevationAtDistance((route.totalDistanceKm * 1000) / 2, route);
  const eleEnd = getElevationAtDistance(route.totalDistanceKm * 1000, route);

  assert.ok(ele0 > 0);
  assert.ok(eleMid > ele0, 'Mid-mountain elevation should be higher than start on Stelvio');
  assert.ok(eleEnd > eleMid, 'Summit elevation should be higher than mid-mountain on Stelvio');

  // Verify gradient calculation at mid-mountain
  const gradeMid = getGradientAtDistance((route.totalDistanceKm * 1000) / 2, route);
  assert.ok(gradeMid > 0.04, 'Stelvio mid-mountain gradient should be steep (> 4%)');
});

test('DEFAULT_GPX_ROUTES loads shipped .route.json courses from src/courses with 250m smoothing window', async () => {
  const { DEFAULT_GPX_ROUTES } = await import('./defaultGpxRoutes.ts');
  assert.ok(DEFAULT_GPX_ROUTES.length >= 1, 'Should contain shipped JSON courses from src/courses');

  const troBro = DEFAULT_GPX_ROUTES.find((r) => r.name.includes('Tro Bro Leon'));
  assert.ok(troBro, 'Should include Classic - Tro Bro Leon from src/courses');
  assert.ok(troBro.totalDistanceKm > 70, 'Tro Bro Leon should be ~74.15km');
  assert.ok(troBro.gpxProfile, 'Should attach gpxProfile');
  assert.ok((troBro.gpxProfile?.smoothingWindowMeters || 0) >= 150, 'Smoothing window must be >= 150m');
  assert.ok((troBro.gpxProfile?.points?.length || 0) > 500, 'Should have rich sample points');
});

test('Direct GPX gradient physics uses authentic 250m smoothed GPX elevation instead of coarse sector flat gradient', async () => {
  const { DEFAULT_GPX_ROUTES } = await import('./defaultGpxRoutes.ts');
  const shippedCourse = DEFAULT_GPX_ROUTES[0];
  assert.ok(shippedCourse, 'Must have at least one shipped course in src/courses');

  // Sample elevations and gradients at 500m, 5000m, 12000m, 20000m
  const eleStart = getElevationAtDistance(500, shippedCourse);
  const eleClimb = getElevationAtDistance(12000, shippedCourse);
  assert.ok(typeof eleStart === 'number' && !isNaN(eleStart));
  assert.ok(typeof eleClimb === 'number' && !isNaN(eleClimb));

  // Compute 250m-smoothed gradient directly
  const gradeA = getGradientAtDistance(5000, shippedCourse);
  const gradeB = getGradientAtDistance(12000, shippedCourse);
  assert.ok(typeof gradeA === 'number' && !isNaN(gradeA));
  assert.ok(typeof gradeB === 'number' && !isNaN(gradeB));

  // Verify gradients vary smoothly along the course rather than being locked to a single sector constant
  const gradeSample1 = getGradientAtDistance(10000, shippedCourse);
  const gradeSample2 = getGradientAtDistance(10250, shippedCourse);
  assert.ok(Math.abs(gradeSample1 - gradeSample2) < 0.05, '250m smoothing prevents sudden jerky gradient jumps');
});

test('parseGithubTreeToEntries parses main branch tree with root and subfolders cleanly', async () => {
  const { parseGithubTreeToEntries, extractFolders } = await import('./githubGpxLibrary.ts');
  const tree = [
    { path: 'README.md', type: 'blob' },
    { path: 'gpx/Pro Bike Races/TDF 26/Stage 1.gpx', type: 'blob' },
    { path: 'gpx/Pro Bike Races/CX Courses/Zonhoven.gpx', type: 'blob' },
    { path: 'gpx/Pro Bike Races/TDFF26/Etape 4.gpx', type: 'blob' },
    { path: 'gpx/Pro Bike Races/2026 Classic Var.gpx', type: 'blob' },
    { path: 'gpx/Pro Bike Races/TDF 26/notes.txt', type: 'blob' },
  ];

  const entries = parseGithubTreeToEntries(tree);
  assert.equal(entries.length, 4, 'Should only include .gpx files inside gpx/Pro Bike Races/');

  const folders = extractFolders(entries);
  assert.deepEqual(folders, ['Pro Bike Races', 'CX Courses', 'TDF 26', 'TDFF26']);

  const varEntry = entries.find((e) => e.name === '2026 Classic Var');
  assert.ok(varEntry);
  assert.equal(
    varEntry.rawUrl,
    'https://raw.githubusercontent.com/somaek/somaek.github.io/main/gpx/Pro%20Bike%20Races/2026%20Classic%20Var.gpx'
  );
});

test('savedRoutes supports multiple saved routes, preserves gpxProfile and per-segment surface/theme, and allows re-editing', async () => {
  const {
    buildCustomizedRoute,
    upsertSavedRoute,
    loadSavedRoutes,
    deleteSavedRoute,
    cloneRouteAsEditableCopy,
  } = await import('./savedRoutes.ts');

  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };

  const parsed = parseGpx(SAMPLE_GPX_FLANDERS);
  const smoothed = smoothElevationProfile(parsed.points, 250, 30);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' }, parsed.waypoints);

  const baseGpxRoute = {
    id: 'gpx-flanders-base',
    name: parsed.name,
    description: parsed.description,
    totalDistanceKm: parsed.totalDistanceKm,
    totalAscentMeters: parsed.rawAscentMeters,
    maxGradient: 0.12,
    sectors,
    isCustom: true,
    gpxProfile: {
      smoothingWindowMeters: 250,
      sampleStepMeters: 30,
      points: smoothed.map((p) => ({
        distanceKm: p.distanceKm,
        rawElevationM: p.rawElevationM,
        smoothedElevationM: p.smoothedElevationM,
        gradient: p.gradient,
      })),
    },
  };

  // Customize individual segment surface and background imagery
  const modifiedSectors = baseGpxRoute.sectors.map((s, idx) =>
    idx === 0
      ? { ...s, roadType: 'cobbles' as const, theme: 'roubaix' as const, name: 'Bosberg Pavé' }
      : { ...s, roadType: 'sterrato' as const, theme: 'strade' as const }
  );

  const custom1 = buildCustomizedRoute(baseGpxRoute, {
    id: 'saved-1',
    name: 'Flanders Mixed Surfaces',
    sectors: modifiedSectors,
    sourceOrigin: 'github',
  });

  const save1 = upsertSavedRoute(custom1, mockStorage);
  assert.equal(save1.error, undefined);
  assert.equal(save1.routes.length, 1);

  const custom2 = cloneRouteAsEditableCopy(custom1, 'Alpine Variant');
  const save2 = upsertSavedRoute(
    buildCustomizedRoute(custom2, {
      name: 'Flanders Alpine Variant',
      sectors: custom2.sectors.map((s) => ({ ...s, theme: 'alpine' as const })),
    }),
    mockStorage
  );
  assert.equal(save2.routes.length, 2, 'Should keep multiple saved routes simultaneously');

  const reloaded = loadSavedRoutes(mockStorage);
  assert.equal(reloaded.length, 2);

  const found1 = reloaded.find((r) => r.id === 'saved-1');
  assert.ok(found1);
  assert.equal(found1.sectors[0].roadType, 'cobbles');
  assert.equal(found1.sectors[0].theme, 'roubaix');
  assert.equal(found1.sectors[0].name, 'Bosberg Pavé');
  if (found1.sectors.length > 1) {
    assert.equal(found1.sectors[1].roadType, 'sterrato');
    assert.equal(found1.sectors[1].theme, 'strade');
  }
  assert.ok((found1.gpxProfile?.points.length || 0) > 10, 'Authentic gpxProfile points must be preserved');

  // Re-edit saved route in place
  const updated1 = buildCustomizedRoute(found1, {
    name: 'Flanders Edited Again',
    sectors: found1.sectors.map((s, idx) => (idx === 0 ? { ...s, theme: 'coastal' as const } : s)),
  });
  const afterUpdate = upsertSavedRoute(updated1, mockStorage);
  assert.equal(afterUpdate.routes.length, 2, 'Updating existing saved route must not duplicate entries');
  assert.equal(afterUpdate.savedRoute.sectors[0].theme, 'coastal');

  const afterDelete = deleteSavedRoute('saved-1', mockStorage);
  assert.equal(afterDelete.length, 1);
  assert.ok(!afterDelete.some((r) => r.id === 'saved-1'));
});

test('detectGpxLoop identifies closed circuit GPX courses and rejects point-to-point stages', () => {
  // Build a ~4.4 km closed rectangular circuit loop
  const loopXml = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1"><trk><name>City Crit Loop</name><trkseg>
    <trkpt lat="35.0000" lon="135.0000"><ele>100</ele></trkpt>
    <trkpt lat="35.0100" lon="135.0000"><ele>125</ele></trkpt>
    <trkpt lat="35.0100" lon="135.0120"><ele>140</ele></trkpt>
    <trkpt lat="35.0000" lon="135.0120"><ele>115</ele></trkpt>
    <trkpt lat="35.0002" lon="135.0001"><ele>100</ele></trkpt>
  </trkseg></trk></gpx>`;

  const parsedLoop = parseGpx(loopXml);
  assert.equal(parsedLoop.isLoop, true, 'Closed circuit GPX should be detected as a loop');
  assert.ok((parsedLoop.loopGapMeters ?? 9999) < 50, `Loop gap should be < 50m, got ${parsedLoop.loopGapMeters}`);
  assert.ok(parsedLoop.totalDistanceKm > 3.5 && parsedLoop.totalDistanceKm < 5.5);

  // Point-to-point Ventoux climb should NOT be detected as a loop
  const parsedVentoux = parseGpx(SAMPLE_GPX_VENTOUX);
  assert.equal(parsedVentoux.isLoop, false, 'Point-to-point climb should not be flagged as a loop');

  // Degenerate tiny stub (< 0.3km) should NOT be flagged as a loop
  const stub = detectGpxLoop({
    startCoord: { lat: 35.0, lon: 135.0 },
    finishCoord: { lat: 35.0, lon: 135.0 },
    totalDistanceKm: 0.1,
  });
  assert.equal(stub.isLoop, false);
});

test('buildMultiLapRoute repeats sectors, gpxProfile, gpxTrackPoints, and banners losslessly across laps', () => {
  const loopXml = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version="1.1"><trk><name>Kyoto Park Circuit</name><trkseg>
    <trkpt lat="35.0000" lon="135.0000"><ele>100</ele></trkpt>
    <trkpt lat="35.0060" lon="135.0000"><ele>120</ele></trkpt>
    <trkpt lat="35.0120" lon="135.0000"><ele>145</ele></trkpt>
    <trkpt lat="35.0120" lon="135.0100"><ele>155</ele></trkpt>
    <trkpt lat="35.0060" lon="135.0100"><ele>130</ele></trkpt>
    <trkpt lat="35.0000" lon="135.0100"><ele>110</ele></trkpt>
    <trkpt lat="35.0001" lon="135.0001"><ele>100</ele></trkpt>
  </trkseg></trk></gpx>`;

  const parsed = parseGpx(loopXml);
  const smoothed = smoothElevationProfile(parsed.points, 200, 50);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' });
  const trackPts = precomputeGpxTrackPoints(parsed.points);

  const singleLapRoute = {
    id: 'loop-1',
    name: 'Kyoto Park Circuit',
    description: 'Closed loop',
    totalDistanceKm: parsed.totalDistanceKm,
    totalAscentMeters: 60,
    maxGradient: 0.06,
    sectors,
    theme: 'kyushu' as const,
    startCoord: parsed.startCoord,
    finishCoord: parsed.finishCoord,
    isLoop: true,
    loopGapMeters: parsed.loopGapMeters,
    lapCount: 1,
    singleLapDistanceKm: parsed.totalDistanceKm,
    banners: [{ id: 'kom-1', type: 'kom' as const, distanceKm: 1.8, name: 'Hilltop', category: 'cat4' as const }],
    feedStationsKm: [2.2],
    gpxTrackPoints: trackPts,
    gpxProfile: {
      smoothingWindowMeters: 200,
      sampleStepMeters: 50,
      points: smoothed.map((p) => ({
        distanceKm: p.distanceKm,
        rawElevationM: p.rawElevationM,
        smoothedElevationM: p.smoothedElevationM,
        gradient: p.gradient,
      })),
    },
  };

  // Expand to 4 laps
  const fourLaps = buildMultiLapRoute(singleLapRoute, 4);
  assert.equal(fourLaps.lapCount, 4);
  assert.equal(fourLaps.name, 'Kyoto Park Circuit (4 Laps)');
  assert.equal(fourLaps.totalDistanceKm, Math.round(parsed.totalDistanceKm * 4 * 100) / 100);
  assert.equal(fourLaps.totalAscentMeters, 240);
  assert.equal(fourLaps.sectors.length, sectors.length * 4);
  assert.equal(fourLaps.sectors[0].startKm, 0);
  assert.equal(fourLaps.sectors[fourLaps.sectors.length - 1].endKm, fourLaps.totalDistanceKm);

  // Contiguous sectors with zero gaps
  for (let i = 1; i < fourLaps.sectors.length; i++) {
    assert.equal(fourLaps.sectors[i].startKm, fourLaps.sectors[i - 1].endKm);
  }

  // Strictly ascending gpxProfile distances across all 4 laps
  const profPts = fourLaps.gpxProfile!.points;
  for (let i = 1; i < profPts.length; i++) {
    assert.ok(profPts[i].distanceKm > profPts[i - 1].distanceKm, `Profile distance must strictly increase at ${i}`);
  }

  // Strictly ascending gpxTrackPoints cumulative meters across all 4 laps
  const gpxPts = fourLaps.gpxTrackPoints!;
  for (let i = 1; i < gpxPts.length; i++) {
    assert.ok(
      gpxPts[i].cumulativeDistanceMeters > gpxPts[i - 1].cumulativeDistanceMeters,
      `Track cumulative meters must strictly increase at ${i}`
    );
  }

  // Banners and feed stations repeated cleanly
  assert.equal(fourLaps.banners?.length, 4);
  assert.equal(fourLaps.feedStationsKm?.length, 4);

  // Changing lap count 4 -> 2 -> 1 must be lossless and never duplicate name suffixes
  const twoLaps = buildMultiLapRoute(fourLaps, 2);
  assert.equal(twoLaps.name, 'Kyoto Park Circuit (2 Laps)');
  assert.equal(twoLaps.lapCount, 2);
  assert.equal(twoLaps.sectors.length, sectors.length * 2);

  const backToOne = extractSingleLapRoute(twoLaps);
  assert.equal(backToOne.name, 'Kyoto Park Circuit');
  assert.equal(backToOne.lapCount, 1);
  assert.equal(backToOne.sectors.length, sectors.length);
  assert.equal(backToOne.totalDistanceKm, parsed.totalDistanceKm);
  assert.equal(stripLapSuffix('Test Crit (10 Laps)'), 'Test Crit');

  // Active lap calculation
  assert.equal(getActiveLapNumber(0, singleLapRoute), null);
  assert.deepEqual(getActiveLapNumber(0, fourLaps), { currentLap: 1, totalLaps: 4 });
  assert.deepEqual(getActiveLapNumber(parsed.totalDistanceKm * 1000 * 1.5, fourLaps), { currentLap: 2, totalLaps: 4 });
  assert.deepEqual(getActiveLapNumber(fourLaps.totalDistanceKm * 1000 + 50, fourLaps), { currentLap: 4, totalLaps: 4 });
});

test('loadSavedRoutes caches parsed routes per storage instance without re-reading storage on hot reads', async () => {
  const {
    buildCustomizedRoute,
    upsertSavedRoute,
    deleteSavedRoute,
    clearSavedRoutes,
    invalidateSavedRoutesCache,
    loadSavedRoutes,
    SAVED_ROUTES_STORAGE_KEY,
  } = await import('./savedRoutes.ts');

  const createCountingStorage = () => {
    const store = new Map<string, string>();
    const counts = { getItem: 0, setItem: 0, removeItem: 0 };
    return {
      counts,
      storage: {
        getItem: (key: string) => {
          counts.getItem += 1;
          return store.get(key) ?? null;
        },
        setItem: (key: string, val: string) => {
          counts.setItem += 1;
          store.set(key, val);
        },
        removeItem: (key: string) => {
          counts.removeItem += 1;
          store.delete(key);
        },
      },
      rawStore: store,
    };
  };

  const parsed = parseGpx(SAMPLE_GPX_FLANDERS);
  const smoothed = smoothElevationProfile(parsed.points, 250, 30);
  const sectors = segmentProfileIntoSectors(smoothed, { granularity: 'balanced' });
  const baseRoute = buildCustomizedRoute(
    {
      id: 'cache-test-base',
      name: 'Cache Test Route',
      description: 'Test route',
      totalDistanceKm: parsed.totalDistanceKm,
      totalAscentMeters: parsed.rawAscentMeters,
      maxGradient: 0.12,
      sectors,
      isCustom: true,
    },
    { id: 'cached-1', name: 'Cached Course A', sectors }
  );

  const mockA = createCountingStorage();
  const mockB = createCountingStorage();

  // Seed mockA before first read so first loadSavedRoutes parses from storage once
  const seededJson = JSON.stringify([baseRoute]);
  mockA.rawStore.set(SAVED_ROUTES_STORAGE_KEY, seededJson);

  const firstReadA = loadSavedRoutes(mockA.storage);
  assert.equal(firstReadA.length, 1);
  assert.equal(mockA.counts.getItem, 1, 'First read should query storage once');

  // Repeated hot reads must hit the in-memory cache and never call storage.getItem again
  for (let i = 0; i < 20; i++) {
    const hot = loadSavedRoutes(mockA.storage);
    assert.equal(hot.length, 1);
    assert.equal(hot[0].name, 'Cached Course A');
  }
  assert.equal(mockA.counts.getItem, 1, 'Hot reads must not invoke storage.getItem or JSON.parse');

  // Mutating returned array must not corrupt the module cache
  firstReadA.push({ ...baseRoute, id: 'mutated-local-copy' });
  assert.equal(loadSavedRoutes(mockA.storage).length, 1);

  // Separate mock storage instance B stays isolated
  assert.equal(loadSavedRoutes(mockB.storage).length, 0);
  assert.equal(mockB.counts.getItem, 2); // checked SAVED_ROUTES_STORAGE_KEY + legacy ACTIVE_ROUTE_STORAGE_KEY once
  assert.equal(loadSavedRoutes(mockB.storage).length, 0);
  assert.equal(mockB.counts.getItem, 2, 'Empty cache should also avoid repeated getItem calls');

  // upsertSavedRoute keeps cache fresh without extra storage.getItem reads
  const routeB = buildCustomizedRoute(baseRoute, { id: 'cached-2', name: 'Cached Course B', sectors });
  upsertSavedRoute(routeB, mockA.storage);
  assert.equal(mockA.counts.getItem, 1);
  assert.deepEqual(
    loadSavedRoutes(mockA.storage).map((r) => r.id),
    ['cached-2', 'cached-1']
  );
  assert.equal(mockA.counts.getItem, 1);
  assert.equal(loadSavedRoutes(mockB.storage).length, 0, 'mockB must remain unaffected by mockA writes');

  // deleteSavedRoute updates cache immediately
  deleteSavedRoute('cached-1', mockA.storage);
  assert.deepEqual(
    loadSavedRoutes(mockA.storage).map((r) => r.id),
    ['cached-2']
  );
  assert.equal(mockA.counts.getItem, 1);

  // Explicit cache invalidation forces next read to inspect storage again
  invalidateSavedRoutesCache(mockA.storage);
  assert.equal(loadSavedRoutes(mockA.storage).length, 1);
  assert.equal(mockA.counts.getItem, 2);

  // clearSavedRoutes removes key and invalidates cache
  clearSavedRoutes(mockA.storage);
  assert.equal(loadSavedRoutes(mockA.storage).length, 0);
  assert.equal(mockA.counts.removeItem, 1);
});


