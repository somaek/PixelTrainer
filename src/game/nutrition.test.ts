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
  stepGelAbsorption,
  projectUnfinishedRiderEndOfStageGlycogen,
  STARTING_GELS,
  MAX_GELS,
  GEL_GLYCOGEN_FRACTION,
  GEL_ABSORPTION_DURATION_SEC,
} from './nutrition.ts';
import { buildRouteFromSectors, ALPINE_ROUTE, CLASSIC_ROUTE } from './track.ts';
import { createConfiguredPeloton } from './roster.ts';
import { shouldAiConsumeGel, tryConsumeAiGel } from './ai.ts';
import { buildCustomizedRoute, compactRouteForStorage } from './savedRoutes.ts';
import { computeStageLoad } from './season.ts';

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

test('Built-in routes resolve dynamic ~60-min Feed Stations while custom routes honor explicit stations', () => {
  const alpineStations = resolveCourseFeedStations(ALPINE_ROUTE);
  assert.ok(alpineStations.length >= 1, 'Alpe d Huez HC route should include dynamic feed zones');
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

test('Riders start with 2/2 gels, enforce 1-gel gut cap, absorb at 1.0x sub-CP vs 0.5x above-CP, and require <=125% CP at Feed Zones', () => {
  const peloton = createConfiguredPeloton({ pelotonSize: 10, makeup: 'rivals' });
  const player = peloton.find((r) => r.isPlayer)!;
  const ai = peloton.find((r) => !r.isPlayer)!;

  assert.equal(player.gels, 2);
  assert.equal(player.gelsRemaining, 2);
  assert.equal(player.maxGels, MAX_GELS);
  assert.equal(player.activeGelRemaining, 0);
  assert.equal(player.gelAbsorptionDurationSec, GEL_ABSORPTION_DURATION_SEC);
  assert.equal(ai.gels, 2);

  const feedStationsMeters = [20000, 38000];

  // AI consumes a gel when glycogen < 75%, queuing activeGelRemaining = 0.12 without instant glycogen jump
  ai.glycogenPercent = 70;
  assert.equal(shouldAiConsumeGel(ai, 25000), true);
  assert.equal(tryConsumeAiGel(ai, 25000), true);
  assert.equal(ai.gels, 1);
  assert.equal(ai.gelsRemaining, 1);
  assert.equal(ai.activeGelRemaining, GEL_GLYCOGEN_FRACTION);
  assert.equal(ai.glycogenPercent, 70);

  // Strict 1-gel gut cap blocks taking a second gel while activeGelRemaining > 0
  ai.glycogenPercent = 50;
  assert.equal(shouldAiConsumeGel(ai, 25000), false);
  assert.equal(tryConsumeAiGel(ai, 25000), false);
  assert.equal(ai.gels, 1);

  // Sub-CP riding (1.0x rate): 450 seconds (half of 900s) absorbs 0.06 (6 percentage points)
  ai.criticalPower = 350;
  ai.power = 280; // <= CP
  const step1 = stepGelAbsorption(ai, 450);
  assert.equal(step1.isAboveCp, false);
  assert.ok(Math.abs(step1.absorbedFraction - 0.06) < 1e-6);
  assert.ok(Math.abs(ai.activeGelRemaining! - 0.06) < 1e-6);
  assert.ok(Math.abs(ai.glycogenPercent - 56) < 1e-5);

  // Above-CP riding (0.5x penalty): 450 seconds above CP absorbs only 0.03 (3 percentage points), leaving 0.03 in gut
  ai.power = 420; // > CP (burning W')
  const step2 = stepGelAbsorption(ai, 450);
  assert.equal(step2.isAboveCp, true);
  assert.ok(Math.abs(step2.absorbedFraction - 0.03) < 1e-6);
  assert.ok(Math.abs(ai.activeGelRemaining! - 0.03) < 1e-6);
  assert.ok(Math.abs(ai.glycogenPercent - 59) < 1e-5);

  // Dropping back below CP for 225s finishes absorbing the remaining 0.03
  ai.power = 260;
  stepGelAbsorption(ai, 225);
  assert.equal(ai.activeGelRemaining, 0);
  assert.ok(Math.abs(ai.glycogenPercent - 62) < 1e-5);

  // Feed zone pickup: crossing at <= 125% CP adds +1 gel, clamped to maxGels (2)
  player.criticalPower = 300;
  player.power = 360; // 120% CP <= 125% CP
  player.gels = 1;
  player.gelsRemaining = 1;
  player.distance = 20010;
  let pickup = checkRiderFeedStationPickup(player, feedStationsMeters);
  assert.equal(pickup.collectedCount, 1);
  assert.equal(pickup.missedCount, 0);
  assert.equal(player.gels, 2);

  // Crossing second station while sprinting/attacking above 125% CP (> 375W) misses the pickup
  player.gels = 1;
  player.gelsRemaining = 1;
  player.power = 420; // 140% CP > 125% CP
  player.distance = 38020;
  pickup = checkRiderFeedStationPickup(player, feedStationsMeters);
  assert.equal(pickup.collectedCount, 0);
  assert.equal(pickup.missedCount, 1);
  assert.deepEqual(pickup.missedKm, [38]);
  assert.equal(player.gels, 1);
});

test('Pre-feed-zone AI fueling consumes a gel early when holding 2/2 gels within 3.5km of a feed station', () => {
  const peloton = createConfiguredPeloton({ pelotonSize: 5, makeup: 'rivals' });
  const ai = peloton.find((r) => !r.isPlayer)!;
  ai.glycogenPercent = 82; // Above standard 75% threshold, but < 92%
  ai.gels = 2;
  ai.gelsRemaining = 2;
  ai.activeGelRemaining = 0;
  ai.distance = 18000;
  ai.nextFeedStationIndex = 0;

  // Without upcoming feed station, AI does not consume at 82% on flat road
  ai.currentGradient = 0.0;
  assert.equal(shouldAiConsumeGel(ai, 30000), false);

  // With feed station at 20km (2.0km ahead), AI holding 2/2 gels consumes 1 gel proactively
  assert.equal(
    shouldAiConsumeGel(ai, 30000, { feedStationsMeters: [20000] }),
    true
  );
});

test('Anti-cheese finish rule discards unabsorbed activeGelRemaining and does not reduce stageLoad', () => {
  const peloton = createConfiguredPeloton({ pelotonSize: 5, makeup: 'rivals' });
  const rider = peloton[0];
  rider.glycogenPercent = 20; // 20% actual tank (< 25% carry-over threshold)
  rider.activeGelRemaining = 0.12; // Just took a gel right before the line

  // Finish-line projection with 0s remaining discards unabsorbed gut gel
  projectUnfinishedRiderEndOfStageGlycogen(rider, 0, 1.0);
  assert.equal(rider.activeGelRemaining, 0);
  assert.equal(rider.glycogenPercent, 20);

  const loadFromTankOnly = computeStageLoad({
    endGlycogenPct: rider.glycogenPercent / 100,
    totalWPrimeBurned: 20000,
    baseWPrimeMax: 20000,
  });
  // ((1 - 0.20) * 12) + (1 * 4) = 9.6 + 4 = 13.6
  assert.ok(Math.abs(loadFromTankOnly - 13.6) < 1e-6);
});

test('normalizeFeedStationsKm deduplicates nearby markers and formatDurationMinutes formats cleanly', () => {
  assert.deepEqual(normalizeFeedStationsKm([0.2, 12.14, 12.3, 28.88, 49.9], 50), [12.1, 28.9]);
  assert.equal(formatDurationMinutes(38), '38m');
  assert.equal(formatDurationMinutes(65), '1h 05m');
});

test('Even 60-min feed zone spacing puts 1 zone in the middle (50%) and 2 zones at 1/3 and 2/3 of course', () => {
  // ~48 km flat takes ~68 min -> floor(mins/60) = 1 -> 24.0 km
  const singleFeedRoute = buildRouteFromSectors('flat-48', 'Flat 48km', [
    { id: 'f48', name: 'Loop', lengthKm: 48, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const singleAnalysis = analyzeRouteNutrition(singleFeedRoute);
  assert.ok(singleAnalysis.expectedMinutes >= 60 && singleAnalysis.expectedMinutes < 120);
  assert.deepEqual(singleAnalysis.recommendedFeedStationsKm, [24.0]);

  // ~90 km flat takes ~128 min -> floor(mins/60) = 2 -> 1/3 (30.0km) and 2/3 (60.0km)
  const doubleFeedRoute = buildRouteFromSectors('flat-90', 'Flat 90km', [
    { id: 'f90', name: 'Endurance', lengthKm: 90, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const doubleAnalysis = analyzeRouteNutrition(doubleFeedRoute);
  assert.ok(doubleAnalysis.expectedMinutes >= 120 && doubleAnalysis.expectedMinutes < 180);
  assert.deepEqual(doubleAnalysis.recommendedFeedStationsKm, [30.0, 60.0]);

  // Short 20km flat takes < 60 min -> 0 feed zones
  const shortRoute = buildRouteFromSectors('flat-20', 'Short 20km', [
    { id: 'f20', name: 'Kermesse', lengthKm: 20, avgGradient: 0, terrainStyle: 'steady', roadType: 'tarmac' },
  ]);
  const shortAnalysis = analyzeRouteNutrition(shortRoute);
  assert.ok(shortAnalysis.expectedMinutes < 60);
  assert.deepEqual(shortAnalysis.recommendedFeedStationsKm, []);
});
