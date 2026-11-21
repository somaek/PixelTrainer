/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { parseGpx, smoothElevationProfile, segmentProfileIntoSectors } from './gpxParser.ts';
import {
  OSM_PLACE_CACHE_KEY,
  applyLocationMetadataToRoute,
  classifyRaceFromHints,
  detectSummitFinish,
  extractGpxFallbackLocations,
  extractMountainFeatureFromOverpassJson,
  extractTownFromNominatimJson,
  formatStandardRaceRouteName,
  formatStartFinishSummary,
  formatSummitFinishHighlight,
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
  TOUR_DE_KYUSHU_PRESET,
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

test('All built-in routes and stage race presets satisfy canonical naming, Start/Finish locations, and Summit highlights', () => {
  assert.ok(DEFAULT_GPX_ROUTES.length >= 6);
  for (const r of DEFAULT_GPX_ROUTES) {
    assert.ok(r.startLocation && r.finishLocation, `Missing start/finish on ${r.id}`);
    assert.ok(
      /^(Stage \d+ - .+ - .+-.+|Classic - .+-.+)$/.test(r.name),
      `Expected canonical route name on ${r.id}, got "${r.name}"`
    );
    assert.ok(formatStartFinishSummary(r), `Expected Start -> Finish summary on ${r.id}`);
  }

  for (const sample of SAMPLE_GPX_ROUTES) {
    assert.ok(sample.name.startsWith('Classic - '), `Expected Classic format on ${sample.id}`);
    assert.ok(sample.startLocation && sample.finishLocation);
  }

  for (const stage of TOUR_DE_KYUSHU_PRESET.stages) {
    assert.ok(
      stage.name.startsWith(`Stage ${stage.stageNumber} - Tour de Kyushu - `),
      `Unexpected Kyushu name: "${stage.name}"`
    );
    assert.ok(stage.startLocation && stage.finishLocation);
  }

  for (const stage of TOUR_DE_FRANCE_FEMMES_2026_PRESET.stages) {
    assert.ok(
      stage.name.startsWith(`Stage ${stage.stageNumber} - Tour de France Femmes - `),
      `Unexpected TDFF26 name: "${stage.name}"`
    );
    assert.ok(stage.startLocation && stage.finishLocation);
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
