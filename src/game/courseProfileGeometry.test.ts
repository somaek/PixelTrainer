/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ROAD_SURFACE_STRIP_STYLE,
  clipNonTarmacSurfaceSegments,
  computeDistanceAxisTicks,
  computeProfileElevationBounds,
  computeStaggeredBannerPins,
  extractNonTarmacSurfaceSegments,
} from './courseProfileGeometry.ts';
import { CourseBanner, CourseSector } from './types.ts';

test('extractNonTarmacSurfaceSegments extracts cobbles & sterrato sectors and merges contiguous matching bands', () => {
  const sectors: CourseSector[] = [
    { id: '1', name: 'Start Flat', startKm: 0, endKm: 10, description: '', avgGradient: 0, maxGradient: 0, roadType: 'tarmac' },
    { id: '2', name: 'Arenberg Entry', startKm: 10, endKm: 12.2, description: '', avgGradient: 0.01, maxGradient: 0.02, roadType: 'cobbles' },
    { id: '3', name: 'Arenberg Trench', startKm: 12.2, endKm: 14.5, description: '', avgGradient: 0.01, maxGradient: 0.03, roadType: 'cobbles' },
    { id: '4', name: 'Transition', startKm: 14.5, endKm: 20, description: '', avgGradient: 0, maxGradient: 0, roadType: 'tarmac' },
    { id: '5', name: 'Monte Sante Marie', startKm: 20, endKm: 28, description: '', avgGradient: 0.04, maxGradient: 0.11, roadType: 'sterrato' },
  ];

  const segments = extractNonTarmacSurfaceSegments(sectors, 40);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].roadType, 'cobbles');
  assert.equal(segments[0].startKm, 10);
  assert.equal(segments[0].endKm, 14.5);
  assert.equal(segments[1].roadType, 'sterrato');
  assert.equal(segments[1].startKm, 20);
  assert.equal(segments[1].endKm, 28);
});

test('computeProfileElevationBounds enforces minimum span on flat courses and scales cleanly for alpine stages', () => {
  const flatBounds = computeProfileElevationBounds([
    { elevationM: 120 },
    { elevationM: 124 },
    { elevationM: 118 },
  ]);
  assert.ok(flatBounds.maxEle - flatBounds.minEle >= 60);
  assert.ok(flatBounds.gridElevations.length >= 1);

  const alpineBounds = computeProfileElevationBounds([
    { elevationM: 420 },
    { elevationM: 1150 },
    { elevationM: 2115 },
  ]);
  assert.ok(alpineBounds.minEle <= 420);
  assert.ok(alpineBounds.maxEle > 2115);
  assert.ok(alpineBounds.gridElevations.length >= 2 && alpineBounds.gridElevations.length <= 4);
});

test('computeStaggeredBannerPins separates closely clustered KOM/Sprint banners onto distinct stagger rows', () => {
  const banners: CourseBanner[] = [
    { id: 'b1', type: 'kom', distanceKm: 30, name: 'Col A', category: 'cat2' },
    { id: 'b2', type: 'sprint', distanceKm: 33, name: 'Sprint B' },
    { id: 'b3', type: 'kom', distanceKm: 36, name: 'Col C', category: 'cat3' },
    { id: 'b4', type: 'kom', distanceKm: 80, name: 'Final Climb', category: 'cat1' },
  ];

  const pins = computeStaggeredBannerPins(banners, 100, 0.085);
  assert.equal(pins.length, 4);
  assert.equal(pins[0].staggerRow, 0);
  assert.equal(pins[1].staggerRow, 1);
  assert.equal(pins[2].staggerRow, 2);
  // Distant banner at 80km returns to top row 0
  assert.equal(pins[3].staggerRow, 0);
});

test('computeDistanceAxisTicks produces clean start, interior, and finish distance markers', () => {
  const ticks = computeDistanceAxisTicks(145.6, 5);
  assert.equal(ticks[0], 0);
  assert.equal(ticks[ticks.length - 1], 145.6);
  assert.ok(ticks.length >= 4);
});

test('clipNonTarmacSurfaceSegments clips cobbles and gravel cleanly to zoomed profile windows', () => {
  const sectors: CourseSector[] = [
    { id: '1', name: 'Flat', startKm: 0, endKm: 10, description: '', avgGradient: 0, maxGradient: 0, roadType: 'tarmac' },
    { id: '2', name: 'Pavé Sector', startKm: 10, endKm: 16, description: '', avgGradient: 0.01, maxGradient: 0.02, roadType: 'cobbles' },
    { id: '3', name: 'Tarmac Link', startKm: 16, endKm: 24, description: '', avgGradient: 0, maxGradient: 0, roadType: 'tarmac' },
    { id: '4', name: 'White Road', startKm: 24, endKm: 32, description: '', avgGradient: 0.03, maxGradient: 0.08, roadType: 'sterrato' },
  ];

  const allSegments = extractNonTarmacSurfaceSegments(sectors, 40);

  // Zoomed window overlapping tail of cobbles and head of sterrato
  const zoomed = clipNonTarmacSurfaceSegments(allSegments, 12, 27);
  assert.equal(zoomed.length, 2);
  assert.equal(zoomed[0].roadType, 'cobbles');
  assert.equal(zoomed[0].startKm, 12);
  assert.equal(zoomed[0].endKm, 16);
  assert.equal(zoomed[0].originalStartKm, 10);
  assert.equal(zoomed[0].originalEndKm, 16);

  assert.equal(zoomed[1].roadType, 'sterrato');
  assert.equal(zoomed[1].startKm, 24);
  assert.equal(zoomed[1].endKm, 27);
  assert.equal(zoomed[1].originalStartKm, 24);
  assert.equal(zoomed[1].originalEndKm, 32);

  // Pure tarmac window produces no surface bars
  assert.deepEqual(clipNonTarmacSurfaceSegments(allSegments, 16.5, 23.5), []);
});

test('ROAD_SURFACE_STRIP_STYLE matches Course Editor cobbles, sterrato, and ribinou solid palette', () => {
  assert.equal(ROAD_SURFACE_STRIP_STYLE.cobbles.stripColor, '#cbd5e1');
  assert.equal(ROAD_SURFACE_STRIP_STYLE.sterrato.stripColor, '#d97706');
  assert.equal(ROAD_SURFACE_STRIP_STYLE.ribinou.stripColor, '#65a30d');
  assert.equal(ROAD_SURFACE_STRIP_STYLE.tarmac.stripColor, '#78716c');
});
