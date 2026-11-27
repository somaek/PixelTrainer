/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COUNTRY_DEFAULT_SCENERY,
  EUROPEAN_ALPINE_COUNTRIES,
  computeGpxTerrainStats,
  selectDefaultScenery,
} from './scenerySelector.ts';
import {
  extractGeoDetailsFromNominatimJson,
  resolveOsmRouteLocations,
} from './gpxLocation.ts';
import { resolveDefaultThemeForRouteContext } from './stageRace.ts';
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

test('Tier 1 selects Alpine for high-altitude or high-gain routes in European Alpine countries', () => {
  for (const cc of EUROPEAN_ALPINE_COUNTRIES) {
    const byMaxElev = selectDefaultScenery(
      { countryCode: cc.toLowerCase(), lat: 45.1 },
      { maxElevation: 1850, elevationGainPerKm: 15 }
    );
    assert.equal(byMaxElev.theme, 'alpine', `Expected alpine for ${cc} at 1850m`);
    assert.equal(byMaxElev.tier, 1);
    assert.ok(byMaxElev.logMessage.includes(`Tier 1: ${cc} + 1850m max elev`));

    const byGain = selectDefaultScenery(
      { countryCode: cc, lat: 44.5 },
      { maxElevation: 1100, elevationGainPerKm: 24.5 }
    );
    assert.equal(byGain.theme, 'alpine', `Expected alpine for ${cc} at 24.5 m/km`);
    assert.equal(byGain.tier, 1);
    assert.ok(byGain.logMessage.includes(`Tier 1: ${cc} + 24.5m/km gain`));
  }
});

test('Tier 1 selects Strade Bianche for Tuscany / Toscana / Siena in Italy', () => {
  const tuscany = selectDefaultScenery(
    { countryCode: 'IT', region: 'Tuscany', lat: 43.3188 },
    { maxElevation: 480, elevationGainPerKm: 16.2 }
  );
  assert.equal(tuscany.theme, 'strade');
  assert.equal(tuscany.tier, 1);
  assert.ok(tuscany.logMessage.includes('Tier 1: IT + Tuscany'));

  const toscanaCounty = selectDefaultScenery(
    { countryCode: 'it', region: 'Toscana', county: 'Siena', lat: 43.32 },
    { maxElevation: 390, elevationGainPerKm: 14.0 }
  );
  assert.equal(toscanaCounty.theme, 'strade');
  assert.equal(toscanaCounty.tier, 1);
});

test('Tier 1 selects Flanders / Cobbles (roubaix) for Belgium and Northern France (lat > 49.5)', () => {
  const belgium = selectDefaultScenery(
    { countryCode: 'BE', region: 'Flanders', lat: 50.84 },
    { maxElevation: 145, elevationGainPerKm: 8.5 }
  );
  assert.equal(belgium.theme, 'roubaix');
  assert.equal(belgium.tier, 1);

  const northernFrance = selectDefaultScenery(
    { countryCode: 'FR', region: 'Hauts-de-France', lat: 50.69 },
    { maxElevation: 82, elevationGainPerKm: 4.1 }
  );
  assert.equal(northernFrance.theme, 'roubaix');
  assert.equal(northernFrance.tier, 1);
  assert.ok(northernFrance.logMessage.includes('lat 50.69°N > 49.5°'));

  // Southern / Central France below 49.5°N without Alpine stats falls through to Tier 2 France
  const southernFrance = selectDefaultScenery(
    { countryCode: 'FR', region: 'Provence-Alpes-Côte d’Azur', lat: 44.1 },
    { maxElevation: 420, elevationGainPerKm: 11.0 }
  );
  assert.equal(southernFrance.theme, 'france');
  assert.equal(southernFrance.tier, 2);
});

test('Tier 2 maps major cycling country codes via the lookup object', () => {
  const expected: Array<[string, string]> = [
    ['FR', 'france'],
    ['IT', 'strade'],
    ['ES', 'coastal'],
    ['US', 'classic'],
    ['JP', 'kyushu'],
    ['GB', 'ardennes'],
    ['NL', 'roubaix'],
    ['PL', 'poland'],
    ['HR', 'croatia'],
    ['KR', 'gyeongnam'],
    ['CN', 'poyang'],
  ];

  for (const [cc, expectedTheme] of expected) {
    assert.equal(COUNTRY_DEFAULT_SCENERY[cc], expectedTheme);
    const res = selectDefaultScenery(
      { countryCode: cc, lat: 40.0 },
      { maxElevation: 350, elevationGainPerKm: 7.5 }
    );
    assert.equal(res.theme, expectedTheme, `Expected ${expectedTheme} for ${cc}`);
    assert.equal(res.tier, 2);
    assert.ok(res.logMessage.includes(`Tier 2: ${cc} country default`));
  }
});

test('Tier 2 selects Middle East Desert for Middle East countries including high-altitude desert climbs', () => {
  const middleEastCodes = ['AE', 'SA', 'OM', 'QA', 'BH', 'KW', 'JO', 'IL', 'PS', 'LB', 'SY', 'IQ', 'IR', 'YE', 'EG'];
  for (const cc of middleEastCodes) {
    assert.equal(COUNTRY_DEFAULT_SCENERY[cc], 'middleeast', `Expected COUNTRY_DEFAULT_SCENERY[${cc}] === middleeast`);
    const res = selectDefaultScenery(
      { countryCode: cc.toLowerCase(), lat: 24.5 },
      { maxElevation: 450, elevationGainPerKm: 8.0 }
    );
    assert.equal(res.theme, 'middleeast', `Expected middleeast for ${cc}`);
    assert.equal(res.tier, 2);
    assert.ok(res.logMessage.includes(`Middle East Desert (Tier 2: ${cc} country default)`));
  }

  // High-elevation Middle East climbs (e.g. Jebel Al Akhdar / Green Mountain in Oman, Jebel Hafeet in UAE)
  // must remain Middle East Desert rather than switching to European Alpine
  const greenMountain = selectDefaultScenery(
    { countryCode: 'OM', region: 'Ad Dakhiliyah', lat: 23.07 },
    { maxElevation: 2010, elevationGainPerKm: 26.4 }
  );
  assert.equal(greenMountain.theme, 'middleeast');
  assert.equal(greenMountain.tier, 2);

  const jebelHafeet = selectDefaultScenery(
    { countryCode: 'AE', region: 'Abu Dhabi', lat: 24.06 },
    { maxElevation: 1025, elevationGainPerKm: 23.1 }
  );
  assert.equal(jebelHafeet.theme, 'middleeast');
  assert.equal(jebelHafeet.tier, 2);
});

test('resolveDefaultThemeForRouteContext matches Middle East cycling routes', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'AlUla Tour Stage 3 - Skyviews of Harrat Uwayrid' }),
    'middleeast'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'UAE Tour - Jebel Hafeet Summit' }),
    'middleeast'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ raceSeriesName: 'Tour of Oman', name: 'Stage 5' }),
    'middleeast'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ gpxUrl: 'https://example.com/Alula_Tour_Skyviews_Course.gpx' }),
    'middleeast'
  );
});

test('Tier 3 applies elevation fallbacks for unmapped countries and offline uploads', () => {
  // High altitude (>= 1400m) -> Alpine
  const highAlt = selectDefaultScenery(
    { countryCode: 'ZA' },
    { maxElevation: 1650, elevationGainPerKm: 9.0 }
  );
  assert.equal(highAlt.theme, 'alpine');
  assert.equal(highAlt.tier, 3);

  // Steep gain (>= 20 m/km) -> Alpine
  const steepGain = selectDefaultScenery(
    { countryCode: 'NZ' },
    { maxElevation: 820, elevationGainPerKm: 21.5 }
  );
  assert.equal(steepGain.theme, 'alpine');
  assert.equal(steepGain.tier, 3);

  // Rolling hills (>= 10 m/km) -> Ardennes
  const rolling = selectDefaultScenery(
    null,
    { maxElevation: 410, elevationGainPerKm: 12.4 }
  );
  assert.equal(rolling.theme, 'ardennes');
  assert.equal(rolling.tier, 3);

  // Flat (< 10 m/km, < 1400m) -> Classic Countryside
  const flat = selectDefaultScenery(
    undefined,
    { maxElevation: 120, elevationGainPerKm: 4.2 }
  );
  assert.equal(flat.theme, 'classic');
  assert.equal(flat.tier, 3);
});

test('computeGpxTerrainStats calculates maxElevation and elevationGainPerKm accurately', () => {
  const stats = computeGpxTerrainStats(
    {
      maxElevationM: 1850.4,
      rawAscentMeters: 2400,
      totalDistanceKm: 100,
    },
    2250
  );
  assert.equal(stats.maxElevation, 1850);
  assert.equal(stats.elevationGainPerKm, 22.5);
  assert.equal(stats.totalAscentMeters, 2250);

  // Zero distance guard
  const zeroStats = computeGpxTerrainStats({
    maxElevationM: 120,
    rawAscentMeters: 50,
    totalDistanceKm: 0,
  });
  assert.equal(zeroStats.elevationGainPerKm, 0);
});

test('extractGeoDetailsFromNominatimJson & resolveOsmRouteLocations extract and cache countryCode and region', async () => {
  const extracted = extractGeoDetailsFromNominatimJson({
    address: {
      city: 'Siena',
      county: 'Siena',
      state: 'Tuscany',
      country_code: 'it',
      country: 'Italy',
    },
  });
  assert.equal(extracted.town, 'Siena');
  assert.equal(extracted.countryCode, 'IT');
  assert.equal(extracted.region, 'Tuscany');
  assert.equal(extracted.county, 'Siena');

  const storage = createMemoryStorage();
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        address: {
          town: 'Siena',
          state: 'Toscana',
          county: 'Siena',
          country_code: 'it',
        },
      }),
    };
  };

  const fallback = {
    startLocation: 'Start',
    finishLocation: 'Finish',
    isSummitFinish: false,
    raceClassification: 'classic' as const,
    source: 'gpx-fallback' as const,
  };

  const first = await resolveOsmRouteLocations({
    startCoord: { lat: 43.3188, lon: 11.3308 },
    finishCoord: { lat: 43.32, lon: 11.34 },
    fallback,
    fetchFn: mockFetch,
    storage,
    minIntervalMs: 0,
  });

  assert.equal(first.startCountryCode, 'IT');
  assert.equal(first.startRegion, 'Toscana');
  assert.equal(first.startCounty, 'Siena');
  const firstScenery = selectDefaultScenery(
    { countryCode: first.startCountryCode, region: first.startRegion, county: first.startCounty },
    { maxElevation: 420, elevationGainPerKm: 15.5 }
  );
  assert.equal(firstScenery.theme, 'strade');
  assert.equal(firstScenery.tier, 1);

  // Cached lookup preserves countryCode and region with zero extra fetches
  const callsAfterFirst = calls;
  const cached = await resolveOsmRouteLocations({
    startCoord: { lat: 43.3188, lon: 11.3308 },
    finishCoord: { lat: 43.32, lon: 11.34 },
    fallback,
    fetchFn: mockFetch,
    storage,
    minIntervalMs: 0,
  });
  assert.equal(calls, callsAfterFirst);
  assert.equal(cached.startCountryCode, 'IT');
  assert.equal(cached.startRegion, 'Toscana');
});
