/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRouteJsonFilename,
  buildStageRaceJsonFilename,
  parseCourseRouteFromJson,
  parseStageRaceFromJson,
  serializeCourseRouteToJson,
  serializeStageRaceToJson,
} from './courseJsonPortable.ts';
import { CourseRoute, StageRaceDefinition } from './types.ts';

function makeRichSampleRoute(): CourseRoute {
  // 1500 raw GPS points to verify that export does NOT downsample below 1200 points
  const trackPoints = Array.from({ length: 1500 }, (_, i) => ({
    lat: 49.8401 + i * 0.0001,
    lon: 3.2876 + i * 0.0001,
    ele: 45 + (i % 30),
    cumulativeDistanceMeters: i * 100,
  }));

  return {
    id: 'paris-roubaix-custom',
    name: 'Paris-Roubaix · Hell of the North',
    description: 'Monument classic with Arenberg and Carrefour de l’Arbre cobbles',
    totalDistanceKm: 150,
    totalAscentMeters: 1120,
    maxGradient: 0.052,
    theme: 'northern-classics',
    farLayerOverride: '/assets/far-northern-classics.png',
    midLayerOverride: '/assets/mid-french-countryside.png',
    roadsideTextureOverride: 'roubaix',
    startLocation: 'Compiègne',
    finishLocation: 'Roubaix Velodrome',
    isSummitFinish: false,
    raceClassification: 'classic',
    isLoop: false,
    lapCount: 2,
    singleLapDistanceKm: 75,
    feedStationsKm: [45, 95, 130],
    finishPointsType: 'sprint',
    banners: [
      {
        id: 'spr-1',
        type: 'sprint',
        distanceKm: 58.5,
        name: 'Trouée d’Arenberg Entry',
      },
      {
        id: 'kom-1',
        type: 'kom',
        distanceKm: 112.0,
        name: 'Mons-en-Pévèle',
        category: 'cat4',
      },
    ],
    sectors: [
      {
        id: 's1',
        name: 'Approach Tarmac',
        description: 'Fast opening tarmac approach',
        startKm: 0,
        endKm: 55,
        lengthKm: 55,
        avgGradient: 0.002,
        maxGradient: 0.025,
        roadType: 'tarmac',
        theme: 'french-countryside',
      },
      {
        id: 's2',
        name: 'Trouée d’Arenberg Pavé',
        description: 'Five-star forest cobblestone sector',
        startKm: 55,
        endKm: 95,
        lengthKm: 40,
        avgGradient: 0.004,
        maxGradient: 0.041,
        roadType: 'cobbles',
        theme: 'northern-classics',
      },
      {
        id: 's3',
        name: 'Sterrato & Final Cobbles',
        description: 'Run-in to Roubaix Velodrome',
        startKm: 95,
        endKm: 150,
        lengthKm: 55,
        avgGradient: 0.001,
        maxGradient: 0.052,
        roadType: 'sterrato',
        theme: 'northern-classics',
      },
    ],
    gpxProfile: {
      smoothingWindowMeters: 250,
      sampleStepMeters: 50,
      points: [
        { distanceKm: 0, rawElevationM: 45, smoothedElevationM: 45, gradient: 0 },
        { distanceKm: 75, rawElevationM: 88, smoothedElevationM: 87.5, gradient: 0.015 },
        { distanceKm: 150, rawElevationM: 32, smoothedElevationM: 32, gradient: 0.001 },
      ],
    },
    gpxTrackPoints: trackPoints,
  };
}

test('serializeCourseRouteToJson and parseCourseRouteFromJson preserve surfaces, scenery overrides, laps, banners, feeds, and all 1500 GPS coordinates', () => {
  const original = makeRichSampleRoute();
  const json = serializeCourseRouteToJson(original);
  const restored = parseCourseRouteFromJson(json);

  assert.equal(restored.name, 'Paris-Roubaix · Hell of the North');
  assert.equal(restored.totalDistanceKm, 150);
  assert.equal(restored.sectors.length, 3);
  assert.equal(restored.sectors[0].roadType, 'tarmac');
  assert.equal(restored.sectors[1].roadType, 'cobbles');
  assert.equal(restored.sectors[2].roadType, 'sterrato');
  assert.equal(restored.farLayerOverride, '/assets/far-northern-classics.png');
  assert.equal(restored.midLayerOverride, '/assets/mid-french-countryside.png');
  assert.equal(restored.roadsideTextureOverride, 'roubaix');
  assert.equal(restored.lapCount, 2);
  assert.equal(restored.singleLapDistanceKm, 75);
  assert.deepEqual(restored.feedStationsKm, [45, 95, 130]);
  assert.equal(restored.banners?.length, 2);
  assert.equal(restored.banners?.[0].name, 'Trouée d’Arenberg Entry');
  assert.equal(restored.banners?.[1].category, 'cat4');
  assert.equal(restored.gpxProfile?.points.length, 3);
  assert.equal(restored.gpxTrackPoints?.length, 1500);
  assert.equal(restored.gpxTrackPoints?.[1499].cumulativeDistanceMeters, 149900);
});

test('serializeStageRaceToJson and parseStageRaceFromJson round-trip multi-stage tours with embedded routes, banners, and GPS track points', () => {
  const stage1Route = makeRichSampleRoute();
  const stage2Route: CourseRoute = {
    ...makeRichSampleRoute(),
    id: 'alpe-dhuez-summit',
    name: 'Stage 2 · Bourg d’Oisans – Alpe d’Huez',
    totalDistanceKm: 168.4,
    totalAscentMeters: 3850,
    isSummitFinish: true,
    finishLocation: 'Alpe d’Huez',
    finishFeature: 'Alpe d’Huez HC',
    finishElevationM: 1850,
    finishPointsType: 'kom',
    finishKomCategory: 'hc',
  };

  const tour: StageRaceDefinition = {
    id: 'classics-and-alps-tour',
    name: 'Classics & Alps Grand Tour',
    description: '2-stage custom showcase',
    stages: [
      {
        id: 'st-1',
        stageNumber: 1,
        name: 'Stage 1 · Cobbles of Roubaix',
        route: stage1Route,
      },
      {
        id: 'st-2',
        stageNumber: 2,
        name: 'Stage 2 · Alpe d’Huez Summit',
        isSummitFinish: true,
        finishLocation: 'Alpe d’Huez',
        route: stage2Route,
      },
    ],
  };

  const json = serializeStageRaceToJson(tour);
  const restored = parseStageRaceFromJson(json);

  assert.equal(restored.name, 'Classics & Alps Grand Tour');
  assert.equal(restored.stages.length, 2);
  assert.equal(restored.stages[0].stageNumber, 1);
  assert.equal(restored.stages[0].route?.sectors[1].roadType, 'cobbles');
  assert.equal(restored.stages[0].route?.gpxTrackPoints?.length, 1500);
  assert.equal(restored.stages[1].stageNumber, 2);
  assert.equal(restored.stages[1].route?.finishPointsType, 'kom');
  assert.equal(restored.stages[1].route?.finishKomCategory, 'hc');
  assert.equal(restored.stages[1].route?.isSummitFinish, true);
});

test('filename builders and cross-format import fallbacks work cleanly', () => {
  assert.equal(
    buildRouteJsonFilename('Paris-Roubaix · Hell of the North!'),
    'paris-roubaix-hell-of-the-north.route.json'
  );
  assert.equal(
    buildStageRaceJsonFilename('Tour de France 2026'),
    'tour-de-france-2026.stage-race.json'
  );

  // Importing a single route JSON into the Stage Race Editor wraps it as a 1-stage tour
  const routeJson = serializeCourseRouteToJson(makeRichSampleRoute());
  const wrappedTour = parseStageRaceFromJson(routeJson);
  assert.equal(wrappedTour.stages.length, 1);
  assert.equal(wrappedTour.stages[0].route?.name, 'Paris-Roubaix · Hell of the North');
});

test('urbanZones round-trip cleanly in portable route and stage-race JSON while preserving backwards compatibility', () => {
  const legacyRoute = makeRichSampleRoute();
  assert.equal(legacyRoute.urbanZones, undefined);
  const restoredLegacy = parseCourseRouteFromJson(serializeCourseRouteToJson(legacyRoute));
  assert.equal(restoredLegacy.urbanZones, undefined);

  const routeWithUrban: CourseRoute = {
    ...makeRichSampleRoute(),
    urbanZones: [
      { startM: 148500, endM: 155000, density: 'city', name: '  Roubaix  ' },
      { startM: -50, endM: 1200, density: 'town', name: 'Compiègne' },
      { startM: 58000, endM: 58800, density: 'village' },
      // Invalid/degenerate entry should be filtered out on sanitize
      { startM: 12000, endM: 11000, density: 'village' },
    ],
  };

  const restored = parseCourseRouteFromJson(serializeCourseRouteToJson(routeWithUrban));
  assert.deepEqual(restored.urbanZones, [
    { startM: 0, endM: 1200, density: 'town', name: 'Compiègne' },
    { startM: 58000, endM: 58800, density: 'village' },
    { startM: 148500, endM: 150000, density: 'city', name: 'Roubaix' },
  ]);

  const tour: StageRaceDefinition = {
    id: 'urban-tour',
    name: 'Urban Test Tour',
    description: 'Verifies urbanZones in stage race JSON',
    stages: [{ id: 's1', stageNumber: 1, name: 'Stage 1', route: routeWithUrban }],
  };
  const restoredTour = parseStageRaceFromJson(serializeStageRaceToJson(tour));
  assert.deepEqual(restoredTour.stages[0].route?.urbanZones, restored.urbanZones);
});

test('uciCategory round-trips for route and stage-race JSON and legacy payloads fall back cleanly', () => {
  for (const cat of ['worldtour', 'proseries', 'class1', 'exhibition'] as const) {
    const route: CourseRoute = { ...makeRichSampleRoute(), id: `cat-route-${cat}`, uciCategory: cat };
    const restoredRoute = parseCourseRouteFromJson(serializeCourseRouteToJson(route));
    assert.equal(restoredRoute.uciCategory, cat);

    const tour: StageRaceDefinition = {
      id: `cat-tour-${cat}`,
      name: `Custom ${cat} Tour`,
      description: 'Test tour',
      uciCategory: cat,
      stages: [{ id: 's1', stageNumber: 1, name: 'Stage 1', route }],
    };
    const restoredTour = parseStageRaceFromJson(serializeStageRaceToJson(tour));
    assert.equal(restoredTour.uciCategory, cat);
  }

  // Legacy route JSON without uciCategory (name triggers WorldTour inference)
  const legacyRouteJson = JSON.parse(serializeCourseRouteToJson(makeRichSampleRoute()));
  delete legacyRouteJson.uciCategory;
  delete legacyRouteJson.route?.uciCategory;
  const restoredLegacyRoute = parseCourseRouteFromJson(JSON.stringify(legacyRouteJson));
  assert.equal(restoredLegacyRoute.uciCategory, 'worldtour');

  // Legacy generic route JSON without uciCategory defaults to proseries
  const genericRoute = makeRichSampleRoute();
  genericRoute.id = 'generic-loop-1';
  genericRoute.name = 'Weekend Town Loop';
  delete genericRoute.uciCategory;
  const genericJson = JSON.parse(serializeCourseRouteToJson(genericRoute));
  delete genericJson.uciCategory;
  delete genericJson.route?.uciCategory;
  const restoredGeneric = parseCourseRouteFromJson(JSON.stringify(genericJson));
  assert.equal(restoredGeneric.uciCategory, 'proseries');

  // Legacy stage race JSON without uciCategory
  const legacyTour: StageRaceDefinition = {
    id: 'generic-tour-1',
    name: 'Spring Regional Tour',
    description: 'Legacy tour without uciCategory',
    stages: [{ id: 's1', stageNumber: 1, name: 'Stage 1', route: genericRoute }],
  };
  const legacyTourJson = JSON.parse(serializeStageRaceToJson(legacyTour));
  delete legacyTourJson.uciCategory;
  delete legacyTourJson.tour?.uciCategory;
  const restoredLegacyTour = parseStageRaceFromJson(JSON.stringify(legacyTourJson));
  assert.equal(restoredLegacyTour.uciCategory, 'proseries');
});


