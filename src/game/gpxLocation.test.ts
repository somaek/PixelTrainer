/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseGpx, smoothElevationProfile, segmentProfileIntoSectors } from './gpxParser.ts';
import {
  OSM_PLACE_CACHE_KEY,
  OSM_URBAN_ZONES_CACHE_KEY,
  applyLocationMetadataToRoute,
  classifyRaceFromHints,
  detectSummitFinish,
  extractGpxFallbackLocations,
  extractMountainFeatureFromOverpassJson,
  extractTownFromNominatimJson,
  extractUrbanZonesFromOverpassJson,
  formatStandardRaceRouteName,
  formatSummitFinishHighlight,
  getEffectiveUrbanZones,
  mergeUrbanZoneSpans,
  resolveOsmRouteLocations,
} from './gpxLocation.ts';
import {
  SAMPLE_GPX_FLANDERS,
  SAMPLE_GPX_ROUTES,
  SAMPLE_GPX_SA_CALOBRA,
  SAMPLE_GPX_STELVIO,
  SAMPLE_GPX_VENTOUX,
} from './sampleGpx.ts';
import { DEFAULT_GPX_ROUTES } from './defaultGpxRoutes.ts';
import {
  TOUR_DE_FRANCE_FEMMES_2026_PRESET,
} from './stageRace.ts';
import { StorageLike } from './savedRoutes.ts';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(k: string) {
      return store.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
    removeItem(k: string) {
      store.delete(k);
    },
  };
}

test('parseGpx extracts startCoord, finishCoord, startElevationM, and finishElevationM', () => {
  const ventoux = parseGpx(SAMPLE_GPX_VENTOUX);
  assert.ok(ventoux.startCoord, 'Expected startCoord on parsed GPX');
  assert.ok(ventoux.finishCoord, 'Expected finishCoord on parsed GPX');
  assert.ok(Math.abs(ventoux.startCoord.lat - 44.1245) < 0.01);
  assert.ok(Math.abs(ventoux.startCoord.lon - 5.1795) < 0.01);
  assert.equal(ventoux.finishElevationM, 1906);

  const flanders = parseGpx(SAMPLE_GPX_FLANDERS);
  assert.ok(flanders.startCoord && flanders.finishCoord);
  assert.equal(flanders.finishElevationM, 16);
});

test('detectSummitFinish identifies HC/mountain summits while excluding flat sprint finishes', () => {
  const ventouxParsed = parseGpx(SAMPLE_GPX_VENTOUX);
  const ventouxSmooth = smoothElevationProfile(ventouxParsed.points, 250, 30);
  const ventouxSectors = segmentProfileIntoSectors(
    ventouxSmooth,
    { smoothingWindowMeters: 250, granularity: 'balanced' },
    ventouxParsed.waypoints
  );
  const ventouxSummit = detectSummitFinish({
    sectors: ventouxSectors,
    points: ventouxSmooth,
    waypoints: ventouxParsed.waypoints,
    finishCoord: ventouxParsed.finishCoord,
    finishElevationM: ventouxParsed.finishElevationM,
    rawName: ventouxParsed.name,
  });
  assert.equal(ventouxSummit.isSummitFinish, true);
  assert.ok((ventouxSummit.finishElevationM || 0) >= 1800);

  const stelvioParsed = parseGpx(SAMPLE_GPX_STELVIO);
  const stelvioSmooth = smoothElevationProfile(stelvioParsed.points, 250, 30);
  const stelvioSectors = segmentProfileIntoSectors(
    stelvioSmooth,
    { smoothingWindowMeters: 250, granularity: 'balanced' },
    stelvioParsed.waypoints
  );
  const stelvioSummit = detectSummitFinish({
    sectors: stelvioSectors,
    points: stelvioSmooth,
    waypoints: stelvioParsed.waypoints,
    finishCoord: stelvioParsed.finishCoord,
    finishElevationM: stelvioParsed.finishElevationM,
    rawName: stelvioParsed.name,
  });
  assert.equal(stelvioSummit.isSummitFinish, true);

  const flandersParsed = parseGpx(SAMPLE_GPX_FLANDERS);
  const flandersSmooth = smoothElevationProfile(flandersParsed.points, 250, 30);
  const flandersSectors = segmentProfileIntoSectors(
    flandersSmooth,
    { smoothingWindowMeters: 250, granularity: 'balanced' },
    flandersParsed.waypoints
  );
  const flandersSummit = detectSummitFinish({
    sectors: flandersSectors,
    points: flandersSmooth,
    waypoints: flandersParsed.waypoints,
    finishCoord: flandersParsed.finishCoord,
    finishElevationM: flandersParsed.finishElevationM,
    rawName: flandersParsed.name,
  });
  assert.equal(flandersSummit.isSummitFinish, false);

  const saCalobraParsed = parseGpx(SAMPLE_GPX_SA_CALOBRA);
  const saCalobraSmooth = smoothElevationProfile(saCalobraParsed.points, 250, 30);
  const saCalobraSectors = segmentProfileIntoSectors(
    saCalobraSmooth,
    { smoothingWindowMeters: 250, granularity: 'balanced' },
    saCalobraParsed.waypoints
  );
  const saCalobraSummit = detectSummitFinish({
    sectors: saCalobraSectors,
    points: saCalobraSmooth,
    waypoints: saCalobraParsed.waypoints,
    finishCoord: saCalobraParsed.finishCoord,
    finishElevationM: saCalobraParsed.finishElevationM,
    rawName: saCalobraParsed.name,
  });
  assert.equal(saCalobraSummit.isSummitFinish, true);
});

test('classifyRaceFromHints & formatStandardRaceRouteName format stage race and classic titles cleanly', () => {
  const tdffS7 = classifyRaceFromHints({
    folder: 'TDFF26',
    fileName: 'Stage 7.gpx',
  });
  assert.equal(tdffS7.raceClassification, 'stage-race');
  assert.equal(tdffS7.stageNumber, 7);
  assert.equal(tdffS7.raceSeriesName, 'Tour de France Femmes');
  assert.equal(
    formatStandardRaceRouteName({
      ...tdffS7,
      startLocation: 'La Voulte-sur-Rhône',
      finishLocation: 'Mont Ventoux',
    }),
    'Stage 7 - Tour de France Femmes - La Voulte-sur-Rhône-Mont Ventoux'
  );

  const kyushuS1 = classifyRaceFromHints({
    folder: 'Tour de Kyushu',
    fileName: 'Stage 1 SASEBO-YOSHINOGARI.gpx',
  });
  assert.equal(kyushuS1.raceClassification, 'stage-race');
  assert.equal(kyushuS1.stageNumber, 1);
  assert.equal(kyushuS1.raceSeriesName, 'Tour de Kyushu');
  assert.equal(
    formatStandardRaceRouteName({
      ...kyushuS1,
      startLocation: 'Sasebo',
      finishLocation: 'Yoshinogari',
    }),
    'Stage 1 - Tour de Kyushu - Sasebo-Yoshinogari'
  );

  const classic = classifyRaceFromHints({
    fileName: 'Surf Coast Classic',
  });
  assert.equal(classic.raceClassification, 'classic');
  assert.equal(
    formatStandardRaceRouteName({
      ...classic,
      startLocation: 'Whoorel',
      finishLocation: 'Torquay',
    }),
    'Classic - Whoorel-Torquay'
  );
});

test('extractGpxFallbackLocations extracts start/finish/summit info synchronously without network', () => {
  const ventoux = parseGpx(SAMPLE_GPX_VENTOUX);
  const ventouxFallback = extractGpxFallbackLocations(ventoux, [], {
    fileName: 'Mont Ventoux (Bédoin HC Summit)',
    classificationHint: 'classic',
  });
  assert.equal(ventouxFallback.source, 'gpx-fallback');
  assert.equal(ventouxFallback.raceClassification, 'classic');
  assert.equal(ventouxFallback.startLocation, 'Bédoin');
  assert.equal(ventouxFallback.isSummitFinish, true);
  assert.ok((ventouxFallback.finishElevationM || 0) >= 1900 && (ventouxFallback.finishElevationM || 0) <= 1915);
});

test('resolveOsmRouteLocations resolves Nominatim start town and prioritizes Overpass mountain_pass at summit finish, with persistent cache', async () => {
  const storage = createMemoryStorage();
  let fetchCalls = 0;

  const mockFetch = async (url: string) => {
    fetchCalls += 1;
    if (url.includes('nominatim.openstreetmap.org')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          address: { town: 'La Voulte-sur-Rhône', country: 'France' },
        }),
      };
    }
    if (url.includes('overpass-api.de')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          elements: [
            {
              type: 'node',
              lat: 44.1738,
              lon: 5.2788,
              tags: {
                name: 'Mont Ventoux',
                mountain_pass: 'yes',
                ele: '1910',
              },
            },
          ],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const fallback = {
    startLocation: 'Voulte',
    finishLocation: 'Summit',
    isSummitFinish: true,
    finishElevationM: 1910,
    raceClassification: 'stage-race' as const,
    stageNumber: 7,
    raceSeriesName: 'Tour de France Femmes',
    source: 'gpx-fallback' as const,
  };

  const res = await resolveOsmRouteLocations({
    startCoord: { lat: 44.801, lon: 4.779 },
    finishCoord: { lat: 44.1736, lon: 5.2789 },
    fallback,
    fetchFn: mockFetch,
    storage,
    minIntervalMs: 0,
    timeoutMs: 1000,
  });

  assert.equal(res.source, 'osm');
  assert.equal(res.startLocation, 'La Voulte-sur-Rhône');
  assert.equal(res.finishLocation, 'Mont Ventoux');
  assert.equal(res.finishFeature, 'Mont Ventoux');
  assert.equal(res.isSummitFinish, true);
  assert.equal(fetchCalls, 2);
  assert.ok(storage.store.has(OSM_PLACE_CACHE_KEY), 'Expected OSM cache to persist');

  // Second call on identical coordinates hits cache cleanly with zero fetch calls
  const cachedRes = await resolveOsmRouteLocations({
    startCoord: { lat: 44.801, lon: 4.779 },
    finishCoord: { lat: 44.1736, lon: 5.2789 },
    fallback,
    fetchFn: mockFetch,
    storage,
    minIntervalMs: 0,
  });
  assert.equal(cachedRes.startLocation, 'La Voulte-sur-Rhône');
  assert.equal(cachedRes.finishLocation, 'Mont Ventoux');
  assert.equal(fetchCalls, 2, 'Expected second lookup to serve from persistent cache');
});

test('resolveOsmRouteLocations degrades cleanly to GPX fallback when OSM fails or times out', async () => {
  const storage = createMemoryStorage();
  const failingFetch = async () => {
    throw new Error('Network offline');
  };

  const fallback = {
    startLocation: 'Sasebo',
    finishLocation: 'Yoshinogari',
    isSummitFinish: false,
    raceClassification: 'stage-race' as const,
    stageNumber: 1,
    raceSeriesName: 'Tour de Kyushu',
    source: 'gpx-fallback' as const,
  };

  const res = await resolveOsmRouteLocations({
    startCoord: { lat: 33.16, lon: 129.71 },
    finishCoord: { lat: 33.32, lon: 130.38 },
    fallback,
    fetchFn: failingFetch,
    storage,
    minIntervalMs: 0,
    timeoutMs: 200,
  });

  assert.equal(res.source, 'gpx-fallback');
  assert.equal(res.startLocation, 'Sasebo');
  assert.equal(res.finishLocation, 'Yoshinogari');
});

test('extractTownFromNominatimJson & extractMountainFeatureFromOverpassJson handle real response shapes', () => {
  assert.equal(
    extractTownFromNominatimJson({
      address: { municipality: 'Sasebo City', state: 'Nagasaki Prefecture' },
    }),
    'Sasebo'
  );

  const pass = extractMountainFeatureFromOverpassJson(
    {
      elements: [
        {
          lat: 46.529,
          lon: 10.453,
          tags: { name: 'Cima Piatta', natural: 'peak' },
        },
        {
          lat: 46.5288,
          lon: 10.4533,
          tags: { name: 'Passo dello Stelvio', mountain_pass: 'yes' },
        },
      ],
    },
    { lat: 46.529, lon: 10.453 }
  );
  assert.equal(pass?.name, 'Passo dello Stelvio');
  assert.equal(pass?.kind, 'mountain_pass');
});

test('Shipped JSON courses and stage races in src/courses satisfy canonical naming, Start/Finish locations, and Summit highlights', () => {
  assert.ok(DEFAULT_GPX_ROUTES.length >= 1, 'Expected at least 1 shipped .route.json in src/courses');
  assert.equal(SAMPLE_GPX_ROUTES.length, 0, 'Demo SAMPLE_GPX_ROUTES should be empty');

  for (const r of DEFAULT_GPX_ROUTES) {
    assert.ok(r.name.length > 3, `Expected valid route name on ${r.id}`);
    assert.ok(r.totalDistanceKm > 1, `Expected valid totalDistanceKm on ${r.id}`);
  }

  for (const stage of TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages) {
    assert.ok(
      stage.name.startsWith(`Stage ${stage.stageNumber} - Tour de France Femmes - `),
      `Unexpected TDFF26 name: "${stage.name}"`
    );
    assert.ok(stage.startLocation && stage.finishLocation);
    assert.ok(stage.route, `Expected pre-baked route on shipped stage ${stage.id}`);
  }

  const ventouxStage = TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages.find((s) => s.stageNumber === 7);
  assert.ok(ventouxStage);
  assert.equal(ventouxStage.isSummitFinish, true);
  assert.equal(ventouxStage.finishFeature, 'Mont Ventoux');
  assert.ok(
    formatSummitFinishHighlight(ventouxStage)?.includes('Mont Ventoux'),
    'Stage 7 must highlight Mont Ventoux summit finish'
  );

  // Verify applyLocationMetadataToRoute preserves optional name update toggle
  const sampleRoute = DEFAULT_GPX_ROUTES[0];
  const untouched = applyLocationMetadataToRoute(
    sampleRoute,
    {
      startLocation: 'TestA',
      finishLocation: 'TestB',
      isSummitFinish: true,
      finishFeature: 'Col du Test',
      finishElevationM: 1850,
      raceClassification: 'classic',
      source: 'osm',
    },
    { updateName: false }
  );
  assert.equal(untouched.name, sampleRoute.name);
  assert.equal(untouched.startLocation, 'TestA');
  assert.equal(untouched.isSummitFinish, true);
});

test('mergeUrbanZoneSpans merges nearby detections within 350m and enforces ~250m minimum length', () => {
  const merged = mergeUrbanZoneSpans(
    [
      { startM: 1000, endM: 1200, density: 'village', name: 'Saint-Paul' },
      { startM: 1500, endM: 1900, density: 'town', name: 'Carpentras' },
      // Isolated short detection should expand to >= 250m
      { startM: 6000, endM: 6080, density: 'village' },
      // Farther away (>350m gap) remains separate
      { startM: 6500, endM: 7100, density: 'city', name: 'Avignon' },
    ],
    10000
  );

  assert.equal(merged.length, 3);
  assert.deepEqual(merged[0], {
    startM: 1000,
    endM: 1900,
    density: 'town',
    name: 'Carpentras',
  });
  assert.equal(merged[1].endM - merged[1].startM, 250);
  assert.equal(merged[1].density, 'village');
  assert.deepEqual(merged[2], {
    startM: 6500,
    endM: 7100,
    density: 'city',
    name: 'Avignon',
  });
});

test('extractUrbanZonesFromOverpassJson & resolveOsmRouteLocations detect urbanZones from GPX track with cache and graceful offline fallback', async () => {
  // Synthetic 10km straight-north track (each 0.009 deg lat ≈ 1000m)
  const trackPoints = Array.from({ length: 101 }, (_, i) => ({
    lat: 44.0 + i * 0.0009,
    lon: 5.0,
    cumulativeDistanceMeters: i * 100,
  }));

  const overpassPayload = {
    elements: [
      {
        type: 'node',
        lat: 44.0018,
        lon: 5.0002,
        tags: { place: 'town', name: 'Bédoin' },
      },
      {
        type: 'way',
        center: { lat: 44.045, lon: 5.0004 },
        tags: { landuse: 'residential' },
      },
      {
        type: 'node',
        lat: 44.0882,
        lon: 5.0001,
        tags: { place: 'city', name: 'Avignon' },
      },
      // Far off-route place (>3km away) must be ignored
      {
        type: 'node',
        lat: 44.05,
        lon: 5.08,
        tags: { place: 'city', name: 'FarAwayCity' },
      },
    ],
  };

  const extracted = extractUrbanZonesFromOverpassJson(overpassPayload, trackPoints, 10000);
  assert.equal(extracted.length, 3);
  assert.equal(extracted[0].density, 'town');
  assert.equal(extracted[0].name, 'Bédoin');
  assert.equal(extracted[1].density, 'village');
  assert.ok(extracted[1].endM - extracted[1].startM >= 250);
  assert.equal(extracted[2].density, 'city');
  assert.equal(extracted[2].name, 'Avignon');

  const storage = createMemoryStorage();
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.includes('nominatim.openstreetmap.org')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ address: { town: 'Bédoin', country_code: 'fr' } }),
      };
    }
    if (url.includes('overpass') && typeof init?.body === 'string' && init.body.includes('landuse')) {
      return {
        ok: true,
        status: 200,
        json: async () => overpassPayload,
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const resolved = await resolveOsmRouteLocations({
    startCoord: { lat: trackPoints[0].lat, lon: trackPoints[0].lon },
    finishCoord: { lat: trackPoints[100].lat, lon: trackPoints[100].lon },
    trackPoints,
    totalDistanceMeters: 10000,
    fallback: {
      startLocation: 'Start',
      finishLocation: 'Finish',
      isSummitFinish: false,
      raceClassification: 'classic',
      source: 'gpx-fallback',
    },
    fetchFn: mockFetch,
    storage,
    minIntervalMs: 0,
    timeoutMs: 1000,
  });

  assert.equal(resolved.urbanZones?.length, 3);
  assert.ok(storage.store.has(OSM_URBAN_ZONES_CACHE_KEY), 'Expected urbanZones cache to persist');

  // Offline / failing Overpass must never throw and returns cleanly without urbanZones
  const offlineStorage = createMemoryStorage();
  const offlineRes = await resolveOsmRouteLocations({
    startCoord: { lat: trackPoints[0].lat, lon: trackPoints[0].lon },
    finishCoord: { lat: trackPoints[100].lat, lon: trackPoints[100].lon },
    trackPoints,
    totalDistanceMeters: 10000,
    fallback: {
      startLocation: 'Start',
      finishLocation: 'Finish',
      isSummitFinish: false,
      raceClassification: 'classic',
      source: 'gpx-fallback',
    },
    fetchFn: async () => {
      throw new Error('Offline');
    },
    storage: offlineStorage,
    minIntervalMs: 0,
    timeoutMs: 150,
  });
  assert.equal(offlineRes.source, 'gpx-fallback');
  assert.equal(offlineRes.urbanZones, undefined);
});

test('getEffectiveUrbanZones handles explicit zones, city biome, and Start/Sprint/Finish fallback', () => {
  const baseCourse = {
    ...DEFAULT_GPX_ROUTES[0],
    totalDistanceKm: 20,
    startLocation: 'Lille',
    finishLocation: 'Roubaix',
    theme: 'classic' as const,
    urbanZones: undefined,
    banners: [
      { id: 'spr-1', type: 'sprint' as const, distanceKm: 10, name: 'Orchies Sprint' },
      { id: 'kom-1', type: 'kom' as const, distanceKm: 15, name: 'Mons Climb', category: 'cat4' as const },
    ],
  };

  // 1. Explicit urbanZones take priority even if biome is city
  const explicit = getEffectiveUrbanZones(
    {
      ...baseCourse,
      urbanZones: [{ startM: 2000, endM: 3200, density: 'village', name: 'Cysoing' }],
    },
    'city'
  );
  assert.deepEqual(explicit, [{ startM: 2000, endM: 3200, density: 'village', name: 'Cysoing' }]);

  // 2. City biome returns continuous full-course city zone
  const cityZones = getEffectiveUrbanZones(baseCourse, 'city');
  assert.deepEqual(cityZones, [{ startM: 0, endM: 20000, density: 'city', name: 'Lille' }]);

  // 3. Default fallback synthesizes Start (0..600m), Intermediate Sprint (±250m), Finish (final 900m)
  const fallbackZones = getEffectiveUrbanZones(baseCourse, 'northern-classics');
  assert.deepEqual(fallbackZones, [
    { startM: 0, endM: 600, density: 'town', name: 'Lille' },
    { startM: 9750, endM: 10250, density: 'town', name: 'Orchies Sprint' },
    { startM: 19100, endM: 20000, density: 'town', name: 'Roubaix' },
  ]);
});

