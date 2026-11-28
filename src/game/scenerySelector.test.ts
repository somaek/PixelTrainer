/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COUNTRY_DEFAULT_SCENERY,
  EUROPEAN_ALPINE_COUNTRIES,
  FAR_LAYER_OPTIONS,
  MID_LAYER_OPTIONS,
  ROADSIDE_TEXTURE_OPTIONS,
  SCENERY_PRESETS,
  SCENERY_PRESET_LIST,
  computeGpxTerrainStats,
  resolveCourseSceneryConfig,
  selectDefaultScenery,
} from './scenerySelector.ts';
import {
  extractGeoDetailsFromNominatimJson,
  resolveOsmRouteLocations,
} from './gpxLocation.ts';
import { resolveDefaultThemeForRouteContext } from './stageRace.ts';
import { StorageLike } from './savedRoutes.ts';
import type { CourseRoute } from './types.ts';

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

test('Scenery preset registry contains 10 core biomes + 3 mix-and-match regional presets and supports manual overrides', () => {
  assert.equal(FAR_LAYER_OPTIONS.length, 10);
  assert.equal(MID_LAYER_OPTIONS.length, 10);
  assert.equal(ROADSIDE_TEXTURE_OPTIONS.length, 14);
  assert.equal(SCENERY_PRESET_LIST.length, 13);

  // Verify the new Desert core biome
  assert.equal(SCENERY_PRESETS.desert.farLayer, '/assets/far-desert.png');
  assert.equal(SCENERY_PRESETS.desert.midLayer, '/assets/mid-desert.png');
  assert.equal(SCENERY_PRESETS.desert.roadsideTexture, 'middleeast');

  // Verify Arid keeps its dry grassland & sagebrush roadside texture
  assert.equal(SCENERY_PRESETS.arid.roadsideTexture, 'arid');

  // Verify the 3 regional mix-and-match presets
  assert.equal(SCENERY_PRESETS['alpine-foothills'].farLayer, '/assets/far-alpine.png');
  assert.equal(SCENERY_PRESETS['alpine-foothills'].midLayer, '/assets/mid-french-countryside.png');

  assert.equal(SCENERY_PRESETS['front-range'].farLayer, '/assets/far-alpine.png');
  assert.equal(SCENERY_PRESETS['front-range'].midLayer, '/assets/mid-arid.png');
  assert.equal(SCENERY_PRESETS['front-range'].roadsideTexture, 'arid');

  assert.equal(SCENERY_PRESETS.ardennes.farLayer, '/assets/far-northern-classics.png');
  assert.equal(SCENERY_PRESETS.ardennes.midLayer, '/assets/mid-french-countryside.png');

  // Verify manual overrides via resolveCourseSceneryConfig
  const customRoute = {
    id: 'test-route',
    name: 'Test Route',
    description: '',
    totalDistanceKm: 50,
    totalAscentMeters: 600,
    maxGradient: 0.08,
    sectors: [],
    theme: 'french-countryside',
    farLayerOverride: '/assets/far-nordic.png',
    midLayerOverride: '/assets/mid-tuscany.png',
    roadsideTextureOverride: 'strade',
  } as CourseRoute;

  const resolved = resolveCourseSceneryConfig(customRoute);
  assert.equal(resolved.presetId, 'french-countryside');
  assert.equal(resolved.farLayer, '/assets/far-nordic.png');
  assert.equal(resolved.midLayer, '/assets/mid-tuscany.png');
  assert.equal(resolved.roadsideTexture, 'strade');
});

test('Tier 1 selects Alpine for high-altitude (>= 1500m) or high-gain (>= 22 m/km) routes in FR, IT, CH, AT, AD, SI', () => {
  for (const cc of EUROPEAN_ALPINE_COUNTRIES) {
    const byMaxElev = selectDefaultScenery(
      { countryCode: cc.toLowerCase(), lat: 45.1 },
      { maxElevation: 1850, elevationGainPerKm: 15, totalDistanceKm: 140 }
    );
    assert.equal(byMaxElev.theme, 'alpine', `Expected alpine for ${cc} at 1850m`);
    assert.equal(byMaxElev.tier, 1);

    const byGain = selectDefaultScenery(
      { countryCode: cc, lat: 44.5 },
      { maxElevation: 1100, elevationGainPerKm: 24.5, totalDistanceKm: 135 }
    );
    assert.equal(byGain.theme, 'alpine', `Expected alpine for ${cc} at 24.5 m/km`);
    assert.equal(byGain.tier, 1);
  }
});

test('Tier 1 selects Desert for Arizona and Front Range or Alpine for US Mountain West states (CO, UT, NM, WY, MT)', () => {
  const arizonaTucson = selectDefaultScenery(
    { countryCode: 'US', region: 'Arizona', county: 'Pima', lat: 32.22, lon: -110.97 },
    { maxElevation: 920, elevationGainPerKm: 8.5, totalDistanceKm: 110 }
  );
  assert.equal(arizonaTucson.theme, 'desert');
  assert.equal(arizonaTucson.tier, 1);

  const arizonaCode = selectDefaultScenery(
    { countryCode: 'US', region: 'AZ', lat: 33.45, lon: -112.07 },
    { maxElevation: 520, elevationGainPerKm: 6.2, totalDistanceKm: 90 }
  );
  assert.equal(arizonaCode.theme, 'desert');
  assert.equal(arizonaCode.tier, 1);

  const coloradoFoothills = selectDefaultScenery(
    { countryCode: 'US', region: 'Colorado', lat: 40.015 },
    { maxElevation: 2150, elevationGainPerKm: 14.5, totalDistanceKm: 95 }
  );
  assert.equal(coloradoFoothills.theme, 'front-range');
  assert.equal(coloradoFoothills.tier, 1);

  const utahStateCode = selectDefaultScenery(
    { countryCode: 'US', region: 'UT', lat: 40.76 },
    { maxElevation: 1420, elevationGainPerKm: 11.0, totalDistanceKm: 80 }
  );
  assert.equal(utahStateCode.theme, 'front-range');
  assert.equal(utahStateCode.tier, 1);

  const highRockiesPass = selectDefaultScenery(
    { countryCode: 'US', region: 'Colorado', lat: 39.6 },
    { maxElevation: 2850, elevationGainPerKm: 22.0, totalDistanceKm: 110 }
  );
  assert.equal(highRockiesPass.theme, 'alpine');
  assert.equal(highRockiesPass.tier, 1);
});

test('Tier 1 selects Tuscany for IT + Tuscany/Toscana/Siena region', () => {
  const tuscany = selectDefaultScenery(
    { countryCode: 'IT', region: 'Tuscany', lat: 43.3188 },
    { maxElevation: 480, elevationGainPerKm: 16.2, totalDistanceKm: 184 }
  );
  assert.equal(tuscany.theme, 'tuscany');
  assert.equal(tuscany.tier, 1);

  const sienaCounty = selectDefaultScenery(
    { countryCode: 'it', region: 'Toscana', county: 'Siena', lat: 43.32 },
    { maxElevation: 390, elevationGainPerKm: 14.0, totalDistanceKm: 140 }
  );
  assert.equal(sienaCounty.theme, 'tuscany');
  assert.equal(sienaCounty.tier, 1);
});

test('Tier 1 selects Ardennes for BE with elevationGainPerKm >= 12 or Wallonia/Liège, and Northern Classics for Flanders / Northern France', () => {
  const liegeBastogne = selectDefaultScenery(
    { countryCode: 'BE', region: 'Wallonia', county: 'Liège', lat: 50.63 },
    { maxElevation: 580, elevationGainPerKm: 16.4, totalDistanceKm: 254 }
  );
  assert.equal(liegeBastogne.theme, 'ardennes');
  assert.equal(liegeBastogne.tier, 1);

  const hillyBelgium = selectDefaultScenery(
    { countryCode: 'BE', region: 'Flanders', lat: 50.78 },
    { maxElevation: 220, elevationGainPerKm: 13.2, totalDistanceKm: 195 }
  );
  assert.equal(hillyBelgium.theme, 'ardennes');
  assert.equal(hillyBelgium.tier, 1);

  const flandersCobbles = selectDefaultScenery(
    { countryCode: 'BE', region: 'Flanders', lat: 50.84 },
    { maxElevation: 145, elevationGainPerKm: 8.5, totalDistanceKm: 210 }
  );
  assert.equal(flandersCobbles.theme, 'northern-classics');
  assert.equal(flandersCobbles.tier, 1);

  const northernFrance = selectDefaultScenery(
    { countryCode: 'FR', region: 'Hauts-de-France', lat: 50.69 },
    { maxElevation: 82, elevationGainPerKm: 4.1, totalDistanceKm: 257 }
  );
  assert.equal(northernFrance.theme, 'northern-classics');
  assert.equal(northernFrance.tier, 1);
});

test('Tier 1 selects City for short flat loops (totalDistanceKm <= 15 and elevationGainPerKm < 8)', () => {
  const shortCrit = selectDefaultScenery(
    { countryCode: 'FR', region: 'Île-de-France', lat: 48.86 },
    { maxElevation: 65, elevationGainPerKm: 4.2, totalDistanceKm: 6.8 }
  );
  assert.equal(shortCrit.theme, 'city');
  assert.equal(shortCrit.tier, 1);
});

test('Tier 2 maps country defaults and regional modifiers (alpine-foothills >= 900m, Eastern/Midwest US -> french-countryside)', () => {
  // FR, DE, CZ, AT, CH -> french-countryside (or alpine-foothills if maxElevation >= 900)
  for (const cc of ['FR', 'DE', 'CZ', 'AT', 'CH']) {
    const valley = selectDefaultScenery(
      { countryCode: cc, lat: 47.0 },
      { maxElevation: 550, elevationGainPerKm: 10.0, totalDistanceKm: 120 }
    );
    assert.equal(valley.theme, 'french-countryside', `Expected french-countryside for ${cc} < 900m`);
    assert.equal(valley.tier, 2);

    const foothills = selectDefaultScenery(
      { countryCode: cc, lat: 47.0 },
      { maxElevation: 1120, elevationGainPerKm: 14.0, totalDistanceKm: 120 }
    );
    assert.equal(foothills.theme, 'alpine-foothills', `Expected alpine-foothills for ${cc} >= 900m`);
    assert.equal(foothills.tier, 2);
  }

  // IT, HR, GR, PT -> mediterranean
  for (const cc of ['IT', 'HR', 'GR', 'PT']) {
    const med = selectDefaultScenery(
      { countryCode: cc, lat: 41.0 },
      { maxElevation: 450, elevationGainPerKm: 9.0, totalDistanceKm: 130 }
    );
    assert.equal(med.theme, 'mediterranean', `Expected mediterranean for ${cc}`);
    assert.equal(med.tier, 2);
  }

  // US, AU, MX, AR, ZA, ES -> arid (or french-countryside for Eastern/Midwest US)
  for (const cc of ['ES', 'AU', 'MX', 'AR', 'ZA']) {
    const aridRes = selectDefaultScenery(
      { countryCode: cc, lat: 35.0 },
      { maxElevation: 600, elevationGainPerKm: 10.0, totalDistanceKm: 140 }
    );
    assert.equal(aridRes.theme, 'arid', `Expected arid for ${cc}`);
    assert.equal(aridRes.tier, 2);
  }

  const californiaArid = selectDefaultScenery(
    { countryCode: 'US', region: 'California', lat: 34.1, lon: -118.2 },
    { maxElevation: 620, elevationGainPerKm: 9.5, totalDistanceKm: 110 }
  );
  assert.equal(californiaArid.theme, 'arid');
  assert.equal(californiaArid.tier, 1);

  const australiaAdelaide = selectDefaultScenery(
    { countryCode: 'AU', region: 'South Australia', county: 'Adelaide', lat: -34.92 },
    { maxElevation: 480, elevationGainPerKm: 11.2, totalDistanceKm: 135 }
  );
  assert.equal(australiaAdelaide.theme, 'arid');
  assert.equal(australiaAdelaide.tier, 1);

  const easternUsCountryside = selectDefaultScenery(
    { countryCode: 'US', region: 'Virginia', lat: 37.5, lon: -77.4 },
    { maxElevation: 380, elevationGainPerKm: 8.5, totalDistanceKm: 115 }
  );
  assert.equal(easternUsCountryside.theme, 'french-countryside');
  assert.equal(easternUsCountryside.tier, 2);

  // BE, NL, DK, PL, GB -> northern-classics
  for (const cc of ['NL', 'DK', 'PL', 'GB']) {
    const nc = selectDefaultScenery(
      { countryCode: cc, lat: 52.0 },
      { maxElevation: 240, elevationGainPerKm: 7.0, totalDistanceKm: 150 }
    );
    assert.equal(nc.theme, 'northern-classics', `Expected northern-classics for ${cc}`);
    assert.equal(nc.tier, 2);
  }

  // JP, KR, TW -> east-asia
  for (const cc of ['JP', 'KR', 'TW']) {
    const ea = selectDefaultScenery(
      { countryCode: cc, lat: 35.0 },
      { maxElevation: 520, elevationGainPerKm: 11.0, totalDistanceKm: 130 }
    );
    assert.equal(ea.theme, 'east-asia', `Expected east-asia for ${cc}`);
    assert.equal(ea.tier, 2);
  }

  // NO, SE, FI, IE, CA -> nordic
  for (const cc of ['NO', 'SE', 'FI', 'IE', 'CA']) {
    const nord = selectDefaultScenery(
      { countryCode: cc, lat: 60.0 },
      { maxElevation: 480, elevationGainPerKm: 9.0, totalDistanceKm: 140 }
    );
    assert.equal(nord.theme, 'nordic', `Expected nordic for ${cc}`);
    assert.equal(nord.tier, 2);
  }

  // AE, SA, OM, QA, JO, EG, MA -> desert
  for (const cc of ['AE', 'SA', 'OM', 'QA', 'JO', 'EG', 'MA']) {
    const des = selectDefaultScenery(
      { countryCode: cc, lat: 24.5 },
      { maxElevation: 420, elevationGainPerKm: 6.5, totalDistanceKm: 145 }
    );
    assert.equal(des.theme, 'desert', `Expected desert for ${cc}`);
    assert.equal(des.tier, 2);
  }

  assert.equal(COUNTRY_DEFAULT_SCENERY.FR, 'french-countryside');
  assert.equal(COUNTRY_DEFAULT_SCENERY.IT, 'mediterranean');
  assert.equal(COUNTRY_DEFAULT_SCENERY.AU, 'arid');
  assert.equal(COUNTRY_DEFAULT_SCENERY.US, 'arid');
  assert.equal(COUNTRY_DEFAULT_SCENERY.AE, 'desert');
  assert.equal(COUNTRY_DEFAULT_SCENERY.SA, 'desert');
  assert.equal(COUNTRY_DEFAULT_SCENERY.OM, 'desert');
  assert.equal(COUNTRY_DEFAULT_SCENERY.NL, 'northern-classics');
  assert.equal(COUNTRY_DEFAULT_SCENERY.JP, 'east-asia');
  assert.equal(COUNTRY_DEFAULT_SCENERY.NO, 'nordic');
});

test('resolveDefaultThemeForRouteContext matches Australia, American West, Front Range, Arizona, and Middle East desert cycling routes', () => {
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'Tour Down Under Stage 5 - Willunga Hill' }),
    'arid'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'Colorado Classic - Boulder Front Range Circuit' }),
    'front-range'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'Valley of the Sun Stage Race - Phoenix Desert Loop' }),
    'desert'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'El Tour de Tucson - Sonoran Desert Century' }),
    'desert'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'AlUla Tour Stage 3 - Skyviews of Harrat Uwayrid' }),
    'desert'
  );
  assert.equal(
    resolveDefaultThemeForRouteContext({ name: 'UAE Tour - Jebel Hafeet Summit' }),
    'desert'
  );
});

test('Tier 3 applies elevation fallbacks for unmapped countries and offline uploads', () => {
  // High altitude (>= 1400m) -> alpine
  const highAlt = selectDefaultScenery(
    { countryCode: 'CO' },
    { maxElevation: 1650, elevationGainPerKm: 9.0, totalDistanceKm: 120 }
  );
  assert.equal(highAlt.theme, 'alpine');
  assert.equal(highAlt.tier, 3);

  // Steep gain (>= 20 m/km) -> alpine
  const steepGain = selectDefaultScenery(
    { countryCode: 'NZ' },
    { maxElevation: 820, elevationGainPerKm: 21.5, totalDistanceKm: 110 }
  );
  assert.equal(steepGain.theme, 'alpine');
  assert.equal(steepGain.tier, 3);

  // Rolling hills (>= 10 m/km) -> french-countryside
  const rolling = selectDefaultScenery(
    null,
    { maxElevation: 410, elevationGainPerKm: 12.4, totalDistanceKm: 100 }
  );
  assert.equal(rolling.theme, 'french-countryside');
  assert.equal(rolling.tier, 3);

  // Flat (< 10 m/km, < 1400m) -> northern-classics
  const flat = selectDefaultScenery(
    undefined,
    { maxElevation: 120, elevationGainPerKm: 4.2, totalDistanceKm: 90 }
  );
  assert.equal(flat.theme, 'northern-classics');
  assert.equal(flat.tier, 3);
});

test('computeGpxTerrainStats calculates maxElevation, elevationGainPerKm, and totalDistanceKm accurately', () => {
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
  assert.equal(stats.totalDistanceKm, 100);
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
    { maxElevation: 420, elevationGainPerKm: 15.5, totalDistanceKm: 184 }
  );
  assert.equal(firstScenery.theme, 'tuscany');
  assert.equal(firstScenery.tier, 1);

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
