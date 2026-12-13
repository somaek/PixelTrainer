/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARID_SCRUB_CUTOFF_INDEX,
  SEMI_ARID_SCRUB_CUTOFF_INDEX,
  buildClimateCacheKey,
  classifyClimateAridityBand,
  classifySatelliteRgbGroundCover,
  computeBuildingYardTreeOffsets,
  computeDeMartonneAridityIndex,
  computeWildAridTreeAllowance,
  estimateFallbackClimateSample,
  getImmediateRouteClimateProfile,
  isAridOrSemiAridClimate,
  quantizeClimateCoord,
  resolveRouteClimateProfile,
  sampleRouteClimateAt,
  solveClimateClutterWeights,
  type ClimateClutterWeights,
  type RouteClimateInterpolated,
} from '../routeClimate.ts';
import { appHeavyStorage } from '../appStorage.ts';
import type { CourseRoute, GpxTrackPoint } from '../types.ts';

function makeGeoCourse(
  id: string,
  totalKm: number,
  startLat: number,
  startLon: number,
  endLat: number,
  endLon: number,
  startEle: number,
  endEle: number,
  theme?: CourseRoute['theme']
): CourseRoute {
  const pts: GpxTrackPoint[] = [];
  const steps = 40;
  const totalM = totalKm * 1000;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({
      lat: startLat + (endLat - startLat) * t,
      lon: startLon + (endLon - startLon) * t,
      ele: startEle + (endEle - startEle) * t,
      cumulativeDistanceMeters: totalM * t,
    });
  }
  return {
    id,
    name: id,
    description: '',
    totalDistanceKm: totalKm,
    totalAscentMeters: Math.max(0, endEle - startEle),
    maxGradient: 6,
    theme,
    sectors: [
      {
        id: 's1',
        name: 'Main',
        startKm: 0,
        endKm: totalKm,
        description: '',
        avgGradient: (endEle - startEle) / Math.max(1, totalM),
        maxGradient: 0.06,
        terrainStyle: 'steady',
      },
    ],
    gpxTrackPoints: pts,
  };
}

test('De Martonne Aridity Index math, 0.25-deg coordinate quantization, and aridity band classification', () => {
  // I = annualPrecipMm / Math.max(1, meanTempC + 10)
  const mojaveI = computeDeMartonneAridityIndex(140, 21); // 140 / 31 = 4.516
  assert.ok(Math.abs(mojaveI - 140 / 31) < 1e-6);
  assert.equal(classifyClimateAridityBand(mojaveI), 'arid');

  const semiAridI = computeDeMartonneAridityIndex(360, 14); // 360 / 24 = 15.0
  assert.equal(semiAridI, 15);
  assert.equal(classifyClimateAridityBand(semiAridI), 'semi-arid');

  const medI = computeDeMartonneAridityIndex(600, 15); // 600 / 25 = 24.0
  assert.equal(medI, 24);
  assert.equal(classifyClimateAridityBand(medI), 'mediterranean');

  const humidI = computeDeMartonneAridityIndex(960, 10); // 960 / 20 = 48.0
  assert.equal(humidI, 48);
  assert.equal(classifyClimateAridityBand(humidI), 'humid');

  // Coordinate quantization to 0.25 degrees & IndexedDB key formatting
  assert.equal(quantizeClimateCoord(39.96), 40.0);
  assert.equal(quantizeClimateCoord(-105.51), -105.5);
  assert.equal(
    buildClimateCacheKey(39.96, -105.51),
    'cp_climate_v1_40.00_-105.50'
  );
});

test('Open-Meteo archive lookup caches 0.25-deg quantized samples, picks 1 sample (<25km) vs 3 samples (>=25km), and falls back offline', async () => {
  const shortCourse = makeGeoCourse(
    'short-desert-sprint',
    14.0,
    36.12,
    -115.17,
    36.18,
    -115.08,
    620,
    710,
    'desert'
  );
  const longCourse = makeGeoCourse(
    'long-desert-to-alpine-stage',
    42.0,
    34.0,
    -116.0,
    34.5,
    -117.0,
    450,
    2150,
    'arid'
  );

  // Clear any prior cached keys
  appHeavyStorage.removeItem?.(buildClimateCacheKey(36.15, -115.125));
  appHeavyStorage.removeItem?.(buildClimateCacheKey(34.0, -116.0));
  appHeavyStorage.removeItem?.(buildClimateCacheKey(34.25, -116.5));
  appHeavyStorage.removeItem?.(buildClimateCacheKey(34.5, -117.0));

  let fetchCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    fetchCalls++;
    const url = String(input);
    assert.ok(url.includes('archive-api.open-meteo.com/v1/archive'));
    assert.ok(url.includes('daily=precipitation_sum,temperature_2m_mean'));
    // Return dry desert metrics at start (34.00), semi-arid at mid (34.25), mediterranean at end (34.50)
    const isHighEnd = url.includes('34.50');
    const isMid = url.includes('34.25');
    const dailyP = isHighEnd ? 1.4 : isMid ? 0.85 : 0.35;
    const dailyT = isHighEnd ? 9.5 : isMid ? 14.0 : 22.0;
    const precipArr = Array.from({ length: 100 }, () => dailyP);
    const tempArr = Array.from({ length: 100 }, () => dailyT);
    return {
      ok: true,
      json: async () => ({
        daily: {
          precipitation_sum: precipArr,
          temperature_2m_mean: tempArr,
        },
      }),
    } as Response;
  };

  // 1. Short route (<25 km) -> 1 midpoint sample
  const shortProfile = await resolveRouteClimateProfile(shortCourse, {
    biomeOrTheme: 'desert',
    fetchImpl: mockFetch,
    silentLog: true,
  });
  assert.equal(shortProfile.samples.length, 1, 'routes < 25 km must use 1 midpoint sample');
  assert.equal(shortProfile.source, 'open-meteo');
  assert.equal(shortProfile.samples[0].band, 'arid');
  assert.equal(fetchCalls, 1);

  // Repeat call with a different courseId at the same 0.25-deg quantized coordinate hits IndexedDB cache with zero network calls
  const shortClone = { ...shortCourse, id: 'short-desert-sprint-cached' };
  const shortCached = await resolveRouteClimateProfile(shortClone, {
    biomeOrTheme: 'desert',
    fetchImpl: mockFetch,
    silentLog: true,
  });
  assert.equal(shortCached.source, 'cache');
  assert.equal(fetchCalls, 1, 'cached quantized 0.25° coordinate must avoid repeat network calls');

  // 2. Long route (>=25 km) -> 3 samples (start, mid, end) with linear interpolation along stage
  const longProfile = await resolveRouteClimateProfile(longCourse, {
    biomeOrTheme: 'arid',
    fetchImpl: mockFetch,
    silentLog: true,
  });
  assert.equal(longProfile.samples.length, 3, 'routes >= 25 km must use 3 samples (start, mid, end)');
  assert.equal(longProfile.samples[0].band, 'arid');
  assert.equal(longProfile.samples[1].band, 'semi-arid');
  assert.equal(longProfile.samples[2].band, 'mediterranean');

  const interpStart: RouteClimateInterpolated = {
    aridityIndex: 0,
    meanTempC: 0,
    precipMm: 0,
    band: 'humid',
  };
  const interpMid: RouteClimateInterpolated = { ...interpStart };
  const interpEnd: RouteClimateInterpolated = { ...interpStart };
  sampleRouteClimateAt(longProfile, 0, interpStart);
  sampleRouteClimateAt(longProfile, 0.5, interpMid);
  sampleRouteClimateAt(longProfile, 1, interpEnd);
  assert.ok(interpStart.aridityIndex < interpMid.aridityIndex);
  assert.ok(interpMid.aridityIndex < interpEnd.aridityIndex);

  // 3. Offline / timeout graceful fallback
  const failFetch: typeof fetch = async () => {
    throw new Error('offline');
  };
  const uncachedCourse = makeGeoCourse(
    'offline-course',
    12.0,
    28.2,
    -16.6,
    28.25,
    -16.65,
    2100,
    2250,
    'arid'
  );
  appHeavyStorage.removeItem?.(buildClimateCacheKey(28.225, -16.625));
  const fallbackProfile = await resolveRouteClimateProfile(uncachedCourse, {
    biomeOrTheme: 'arid',
    fetchImpl: failFetch,
    silentLog: true,
  });
  assert.equal(fallbackProfile.source, 'fallback');
  assert.ok(fallbackProfile.meanAridityIndex > 0);

  const immediate = getImmediateRouteClimateProfile(uncachedCourse, 'arid');
  assert.equal(immediate.source, 'fallback');
  const est = estimateFallbackClimateSample(33.5, -112.0, 400, 0.5, 'desert');
  assert.equal(est.band, 'arid');
});

test('Local satellite RGB pixel ground-cover classifier and constant-budget clutter recipe solver', () => {
  // 1. Satellite RGB pixel ground-cover classification
  assert.equal(classifySatelliteRgbGroundCover(35, 65, 110), 'water');
  assert.equal(classifySatelliteRgbGroundCover(42, 74, 46), 'forest');
  assert.equal(classifySatelliteRgbGroundCover(136, 168, 108), 'meadow');
  assert.equal(classifySatelliteRgbGroundCover(178, 152, 116), 'bare');

  // 2. Constant-budget clutter recipe weights sum to 1.0 across all 4 aridity bands
  const w: ClimateClutterWeights = {
    treeWeight: 0,
    shrubWeight: 0,
    rockWeight: 0,
    grassWeight: 0,
    allowWarmDesertYucca: false,
    isAboveTreeline: false,
  };
  for (const aridityI of [4.5, 14.0, 24.5, 42.0]) {
    for (const satCover of ['bare', 'meadow', 'forest', 'unknown'] as const) {
      solveClimateClutterWeights(aridityI, 18, 900, 3200, satCover, false, w);
      const sum = w.treeWeight + w.shrubWeight + w.rockWeight + w.grassWeight;
      assert.ok(
        Math.abs(sum - 1.0) < 1e-5,
        `weights must sum to 1.0 (I=${aridityI}, cover=${satCover}), got ${sum}`
      );
    }
  }

  // 3. Arid + bare satellite pixel -> treeWeight === 0 unless explicit OSM forest, rocks & desert scrub dominate
  solveClimateClutterWeights(5.0, 22, 650, 3400, 'bare', false, w);
  assert.equal(
    w.treeWeight,
    0,
    'arid bare satellite ground without OSM forest must suppress trees to 0'
  );
  assert.equal(w.allowWarmDesertYucca, true, 'warm desert below 2100m allows yucca accent');
  assert.ok(
    w.rockWeight + w.shrubWeight >= 0.85,
    `expected rocks/outcrops + desert scrub to dominate arid bare ground (>=0.85), got ${w.rockWeight + w.shrubWeight}`
  );

  // Explicit OSM forest polygon in arid/semi-arid zone applies Dry-Forest Scrub Override (dense bushes + sparse juniper pockets)
  solveClimateClutterWeights(5.0, 22, 650, 3400, 'bare', true, w);
  assert.ok(w.treeWeight <= 0.08, `expected arid OSM wood treeWeight <= 0.08, got ${w.treeWeight}`);
  assert.ok(w.shrubWeight >= 0.50, `expected arid OSM wood shrubWeight >= 0.50, got ${w.shrubWeight}`);

  solveClimateClutterWeights(15.0, 18, 1300, 3400, 'forest', true, w);
  assert.ok(w.treeWeight <= 0.14, `expected semi-arid OSM wood treeWeight <= 0.14, got ${w.treeWeight}`);
  assert.ok(w.shrubWeight >= 0.52, `expected semi-arid OSM wood shrubWeight >= 0.52, got ${w.shrubWeight}`);

  solveClimateClutterWeights(28.0, 16, 400, 2400, 'forest', true, w);
  assert.ok(w.treeWeight >= 0.38, `expected humid/mediterranean OSM wood treeWeight >= 0.38, got ${w.treeWeight}`);

  // 4. Above geographic treeline -> rocky alpine tundra (treeWeight = 0, rocks dominate)
  solveClimateClutterWeights(40.0, 6, 3600, 3400, 'forest', true, w);
  assert.equal(w.treeWeight, 0, 'above geographic treeline must have treeWeight = 0');
  assert.equal(w.isAboveTreeline, true);
  assert.ok(
    w.rockWeight >= 0.5,
    `expected rocky alpine tundra above treeline to boost rockWeight (>=0.5), got ${w.rockWeight}`
  );
});

test('isAridOrSemiAridClimate, computeWildAridTreeAllowance, and computeBuildingYardTreeOffsets', () => {
  assert.equal(ARID_SCRUB_CUTOFF_INDEX, 12);
  assert.equal(SEMI_ARID_SCRUB_CUTOFF_INDEX, 20);

  // Arid & semi-arid (< 20) vs Mediterranean/Humid (>= 20)
  for (const dryI of [5, 12, 18.1, 19.9]) {
    assert.equal(isAridOrSemiAridClimate(dryI), true, `expected I=${dryI} to be arid/semi-arid`);
  }
  for (const moistI of [20, 24.8, 35, 60]) {
    assert.equal(isAridOrSemiAridClimate(moistI), false, `expected I=${moistI} to be >= 20 (non-arid)`);
  }

  // Wild arid allowance suppresses bare open desert to 0, keeps forest/OSM wood tiny, and preserves moist zones at 1.0
  assert.equal(computeWildAridTreeAllowance(5.3, 'bare', false), 0);
  assert.equal(computeWildAridTreeAllowance(16.0, 'bare', false), 0);
  const semiDryForest = computeWildAridTreeAllowance(16.0, 'forest', true);
  assert.ok(semiDryForest > 0 && semiDryForest <= 0.22, `expected small dry-forest pocket allowance, got ${semiDryForest}`);
  const hyperAridWood = computeWildAridTreeAllowance(5.3, 'unknown', true);
  assert.ok(hyperAridWood > 0 && hyperAridWood <= 0.08, `expected tiny hyper-arid wood pocket allowance, got ${hyperAridWood}`);
  const medBare = computeWildAridTreeAllowance(24.8, 'bare', false);
  assert.ok(medBare > 0.70 && medBare < 0.75, `expected smooth Mediterranean transition allowance around 0.72, got ${medBare}`);
  assert.equal(computeWildAridTreeAllowance(28.0, 'bare', false), 1.0);
  assert.equal(computeWildAridTreeAllowance(40.0, 'forest', true), 1.0);

  // Building yard tree offsets: 1-3 deterministic positions snugly outside perimeter, zero heap churn
  const buf = [
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
  ];
  const count = computeBuildingYardTreeOffsets(11, 9, 0.4, 4242, 77, buf);
  assert.ok(count >= 1 && count <= 3, `expected 1..3 yard offsets, got ${count}`);
  const minExpectDist = Math.hypot(11, 9) * 0.5 + 2.0;
  for (let i = 0; i < count; i++) {
    const r = Math.hypot(buf[i].dx, buf[i].dz);
    assert.ok(r >= minExpectDist, `yard offset ${i} radius ${r.toFixed(2)}m must clear building corners (>=${minExpectDist.toFixed(2)}m)`);
  }
  const buf2 = [
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
    { dx: 0, dz: 0 },
  ];
  const count2 = computeBuildingYardTreeOffsets(11, 9, 0.4, 4242, 77, buf2);
  assert.equal(count2, count);
  for (let i = 0; i < count; i++) {
    assert.equal(buf2[i].dx, buf[i].dx);
    assert.equal(buf2[i].dz, buf[i].dz);
  }
});
