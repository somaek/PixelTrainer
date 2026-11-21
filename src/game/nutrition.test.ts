/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeRouteNutrition,
  resolveCourseFeedStations,
  checkRiderFeedStationPickup,
  normalizeFeedStationsKm,
  formatDurationMinutes,
  STARTING_GELS,
  GEL_COOLDOWN_SECONDS,
} from './nutrition.ts';
import { buildRouteFromSectors, ALPINE_ROUTE, CLASSIC_ROUTE } from './track.ts';
import { createConfiguredPeloton } from './roster.ts';
import { shouldAiConsumeGel, tryConsumeAiGel } from './ai.ts';
import { buildCustomizedRoute, compactRouteForStorage } from './savedRoutes.ts';

test('Course nutrition analyzer predicts longer duration and more gels on climbing routes than flat routes of identical distance', () => {
  const flat50Km = buildRouteFromSectors('flat-50', 'Flat 50km', [
    {
      id: 'f1',
      name: 'Valley Boulevard',
      lengthKm: 50,
      avgGradient: 0.0,
      terrainStyle: 'steady',
      roadType: 'tarmac',
    },
  ]);

  const climb50Km = buildRouteFromSectors('climb-50', 'Mountain 50km', [
    {
      id: 'c1',
      name: 'Valley Approach',
      lengthKm: 10,
      avgGradient: 0.0,
      terrainStyle: 'steady',
      roadType: 'tarmac',
    },
    {
      id: 'c2',
      name: 'HC Ascent',
      lengthKm: 40,
      avgGradient: 0.08,
      terrainStyle: 'steady',
      roadType: 'tarmac',
    },
  ]);

  const flatAnalysis = analyzeRouteNutrition(flat50Km);
  const climbAnalysis = analyzeRouteNutrition(climb50Km);

  assert.ok(
    climbAnalysis.expectedMinutes > flatAnalysis.expectedMinutes + 30,
    `Climbing route (${climbAnalysis.expectedMinutes}m) must take significantly longer than flat route (${flatAnalysis.expectedMinutes}m)`
  );
  assert.ok(
    climbAnalysis.estimatedAvgKph < flatAnalysis.estimatedAvgKph - 10,
    'Climbing route average speed should be noticeably slower'
  );
  assert.ok(
    climbAnalysis.recommendedFeedStationsKm.length > flatAnalysis.recommendedFeedStationsKm.length,
    `Climbing route (${climbAnalysis.recommendedFeedStationsKm.length} feed stations) should recommend more Feed Stations than flat route (${flatAnalysis.recommendedFeedStationsKm.length})`
  );
  assert.equal(
    climbAnalysis.totalGelsRecommended,
    STARTING_GELS + climbAnalysis.recommendedFeedStationsKm.length
  );
});

test('Cobbles / Sterrato increases rolling resistance and slows expected speed slightly', () => {
  const tarmacFlat = buildRouteFromSectors('tarmac-60', 'Tarmac 60km', [
    { id: 't1', name: 'Smooth', lengthKm: 60, avgGradient: 0, roadType: 'tarmac' },
  ]);
  const cobbleFlat = buildRouteFromSectors('cobble-60', 'Cobble 60km', [
    { id: 'k1', name: 'Pavé', lengthKm: 60, avgGradient: 0, roadType: 'cobbles' },
  ]);

  const tarmacRes = analyzeRouteNutrition(tarmacFlat);
  const cobbleRes = analyzeRouteNutrition(cobbleFlat);

  assert.ok(cobbleRes.expectedMinutes > tarmacRes.expectedMinutes);
  assert.ok(cobbleRes.estimatedAvgKph < tarmacRes.estimatedAvgKph);
});

test('Built-in routes resolve dynamic 45-min Feed Stations while custom routes honor explicit stations', () => {
  const alpineStations = resolveCourseFeedStations(ALPINE_ROUTE);
  assert.ok(alpineStations.length >= 2, 'Alpe d Huez HC route should include multiple 45m feed zones');
  assert.ok(alpineStations.every((km) => km > 0.5 && km < ALPINE_ROUTE.totalDistanceKm - 0.5));

  const customWithStations = buildCustomizedRoute(CLASSIC_ROUTE, {
    id: 'custom-fz-1',
    name: 'Custom Feed Test',
    sectors: CLASSIC_ROUTE.sectors,
    feedStationsKm: [18.23, 35.67, 18.24],
  });
  assert.deepEqual(resolveCourseFeedStations(customWithStations), [18.2, 35.7]);

  const customCleared = buildCustomizedRoute(CLASSIC_ROUTE, {
    id: 'custom-fz-cleared',
    name: 'No Feeds Test',
    sectors: CLASSIC_ROUTE.sectors,
    feedStationsKm: [],
  });
  assert.deepEqual(resolveCourseFeedStations(customCleared), []);

  const compacted = compactRouteForStorage(customWithStations);
  assert.deepEqual(compacted.feedStationsKm, [18.2, 35.7]);
});

test('Riders start with 1 gel and collect +1 gel once per crossed Feed Station', () => {
  const peloton = createConfiguredPeloton({ pelotonSize: 10, makeup: 'rivals' });
  const player = peloton.find((r) => r.isPlayer)!;
  const ai = peloton.find((r) => !r.isPlayer)!;

  assert.equal(player.gelsRemaining, 1);
  assert.equal(ai.gelsRemaining, 1);
  assert.equal(player.nextFeedStationIndex, 0);

  const feedStationsMeters = [20000, 38000];

  // Before first station
  player.distance = 19990;
  let pickup = checkRiderFeedStationPickup(player, feedStationsMeters);
  assert.equal(pickup.collectedCount, 0);
  assert.equal(player.gelsRemaining, 1);

  // Cross first station
  player.distance = 20010;
  pickup = checkRiderFeedStationPickup(player, feedStationsMeters);
  assert.equal(pickup.collectedCount, 1);
  assert.deepEqual(pickup.collectedKm, [20]);
  assert.equal(player.gelsRemaining, 2);
  assert.equal(player.nextFeedStationIndex, 1);

  // Subsequent ticks at same station do not double-count
  player.distance = 20030;
  pickup = checkRiderFeedStationPickup(player, feedStationsMeters);
  assert.equal(pickup.collectedCount, 0);
  assert.equal(player.gelsRemaining, 2);

  // AI uses initial gel then refills at station
  ai.glycogenPercent = 64;
  assert.equal(shouldAiConsumeGel(ai, 25000), true);
  assert.equal(tryConsumeAiGel(ai, 25000), true);
  assert.equal(ai.gelsRemaining, 0);
  assert.equal(ai.gelCooldown, GEL_COOLDOWN_SECONDS);
  assert.equal(ai.glycogenPercent, 94);

  // Cooldown prevents double gel use even after refill until elapsed
  ai.distance = 39000; // Crossed both stations at once
  const aiPickup = checkRiderFeedStationPickup(ai, feedStationsMeters);
  assert.equal(aiPickup.collectedCount, 2);
  assert.equal(ai.gelsRemaining, 2);
  ai.glycogenPercent = 50;
  assert.equal(tryConsumeAiGel(ai, 5000), false);

  ai.gelCooldown = 0;
  assert.equal(tryConsumeAiGel(ai, 5000), true);
  assert.equal(ai.gelsRemaining, 1);
  assert.equal(ai.glycogenPercent, 80);
});

test('normalizeFeedStationsKm deduplicates nearby markers and formatDurationMinutes formats cleanly', () => {
  assert.deepEqual(normalizeFeedStationsKm([0.2, 12.14, 12.3, 28.88, 49.9], 50), [12.1, 28.9]);
  assert.equal(formatDurationMinutes(38), '38m');
  assert.equal(formatDurationMinutes(65), '1h 05m');
});

test('Even feed zone spacing puts 1 zone in the middle (50%) and 2 zones at 1/3 and 2/3 of course', () => {
  // ~35 km flat takes ~48-52 min -> floor(mins/45) = 1 -> 17.5 km
  const singleFeedRoute = buildRouteFromSectors('flat-36', 'Flat 36km', [
    { id: 'f36', name: 'Loop', lengthKm: 36, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const singleAnalysis = analyzeRouteNutrition(singleFeedRoute);
  assert.ok(singleAnalysis.expectedMinutes >= 45 && singleAnalysis.expectedMinutes < 90);
  assert.deepEqual(singleAnalysis.recommendedFeedStationsKm, [18.0]);

  // ~68 km flat takes ~95-100 min -> floor(mins/45) = 2 -> 1/3 (22.7km) and 2/3 (45.3km)
  const doubleFeedRoute = buildRouteFromSectors('flat-68', 'Flat 68km', [
    { id: 'f68', name: 'Endurance', lengthKm: 68, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const doubleAnalysis = analyzeRouteNutrition(doubleFeedRoute);
  assert.ok(doubleAnalysis.expectedMinutes >= 90 && doubleAnalysis.expectedMinutes < 135);
  assert.deepEqual(doubleAnalysis.recommendedFeedStationsKm, [22.7, 45.3]);

  // Short 20km flat takes < 45 min -> 0 feed zones
  const shortRoute = buildRouteFromSectors('flat-20', 'Short 20km', [
    { id: 'f20', name: 'Kermesse', lengthKm: 20, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const shortAnalysis = analyzeRouteNutrition(shortRoute);
  assert.ok(shortAnalysis.expectedMinutes < 45);
  assert.deepEqual(shortAnalysis.recommendedFeedStationsKm, []);
});

