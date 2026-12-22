/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import {
  COBBLE_CROWN_HEIGHT_METERS,
  COBBLE_ROAD_HALF_WIDTH_METERS,
  COBBLE_USABLE_HALF_WIDTH_M,
  computeBiomeVergeGrassRGB,
  createRoadProfileSample3D,
  ROAD_HALF_WIDTH_METERS,
  sampleRoadCrownElevationOffset,
  sampleRoadProfileAtDistance,
  STERRATO_CROWN_HEIGHT_METERS,
  STERRATO_ROAD_HALF_WIDTH_METERS,
  STERRATO_USABLE_HALF_WIDTH_M,
  RIBINOU_CROWN_HEIGHT_METERS,
  RIBINOU_ROAD_HALF_WIDTH_METERS,
  RIBINOU_USABLE_HALF_WIDTH_M,
  TARMAC_USABLE_HALF_WIDTH_M,
} from './roadMeshBuilder.ts';
import { resolveRoadsideFoliageClearances } from './roadsideClutter3d.ts';
import { PackPositioning3D } from './packPositioning3d.ts';
import {
  computeSurfaceRattle3D,
  PelotonRenderer3D,
  type DustEmitterSample3D,
  type RiderSurfaceRattle3D,
} from './pelotonRenderer3d.ts';
import { DustPlumeSystem3D, resolveDustBiomePalette } from './dustPlumeSystem3d.ts';

function makeSurfaceTestCourse(includeCobbles = true, includeSterrato = true): CourseRoute {
  const sectors: CourseRoute['sectors'] = [];
  if (includeCobbles) {
    sectors.push({
      id: 'cobble-1',
      name: 'Arenberg Pavé',
      startKm: 0.6,
      endKm: 1.2,
      description: 'Classic narrow crowned cobblestones.',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'cobbles',
    });
  }
  if (includeSterrato) {
    sectors.push({
      id: 'dirt-1',
      name: 'Monte Sante Marie',
      startKm: 1.6,
      endKm: 2.2,
      description: 'White Tuscan gravel sector.',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'sterrato',
    });
  }

  return {
    id: 'test-mixed-surfaces',
    name: 'Mixed Surfaces Test',
    description: 'Unit test route with tarmac, cobbles, and dirt sectors.',
    totalDistanceKm: 3.0,
    totalAscentMeters: 0,
    maxGradient: 0,
    theme: 'tuscany',
    sectors,
    banners: [],
  };
}

function makeTestRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Test Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    distance: 500,
    speed: 11.5,
    power: 310,
    targetPower: 310,
    criticalPower: 360,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.3,
    draftBenefit: 0,
    currentGradient: 0,
    heartRate: 155,
    cadence: 92,
    posture: 'hoods',
    targetRole: 'draft',
    controlMode: 'tactical',
    lane3dM: 0,
    jerseyColor: '#e11d48',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#fed7aa',
    pedalAngle: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    harmony: 100,
    gelsRemaining: 1,
    gelCooldown: 0,
    hasFinished: false,
    maxSprintPower: 1100,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('sampleRoadProfileAtDistance tapers smoothly into narrow crowned cobbles and dirt', () => {
  const course = makeSurfaceTestCourse(true, true);
  const sample = createRoadProfileSample3D();

  // Pure tarmac far from sectors
  sampleRoadProfileAtDistance(200, course, sample);
  assert.equal(sample.surface, 'tarmac');
  assert.ok(Math.abs(sample.halfWidthM - ROAD_HALF_WIDTH_METERS) < 1e-4);
  assert.ok(Math.abs(sample.usableHalfWidthM - TARMAC_USABLE_HALF_WIDTH_M) < 1e-4);
  assert.equal(sample.crownHeightM, 0);
  assert.equal(sample.cobbleWeight, 0);
  assert.equal(sample.dirtWeight, 0);

  // Mid-transition approaching cobbles (10m before sector start at 600m)
  sampleRoadProfileAtDistance(590, course, sample);
  assert.ok(sample.halfWidthM < ROAD_HALF_WIDTH_METERS);
  assert.ok(sample.halfWidthM > COBBLE_ROAD_HALF_WIDTH_METERS);
  assert.ok(sample.cobbleWeight > 0 && sample.cobbleWeight < 1);

  // Fully inside cobble sector
  sampleRoadProfileAtDistance(900, course, sample);
  assert.equal(sample.surface, 'cobbles');
  assert.ok(Math.abs(sample.halfWidthM - COBBLE_ROAD_HALF_WIDTH_METERS) < 1e-4);
  assert.ok(Math.abs(sample.usableHalfWidthM - COBBLE_USABLE_HALF_WIDTH_M) < 1e-4);
  assert.ok(Math.abs(sample.crownHeightM - COBBLE_CROWN_HEIGHT_METERS) < 1e-4);
  assert.ok(Math.abs(sample.cobbleWeight - 1) < 1e-4);
  assert.equal(sample.dirtWeight, 0);

  // Crown elevation: peak at centerline, 0 at road edges
  assert.ok(
    Math.abs(sampleRoadCrownElevationOffset(0, sample.halfWidthM, sample.crownHeightM) - COBBLE_CROWN_HEIGHT_METERS) <
      1e-5
  );
  assert.ok(
    Math.abs(sampleRoadCrownElevationOffset(sample.halfWidthM, sample.halfWidthM, sample.crownHeightM)) < 1e-5
  );
  assert.ok(
    Math.abs(sampleRoadCrownElevationOffset(-sample.halfWidthM, sample.halfWidthM, sample.crownHeightM)) < 1e-5
  );

  // Fully inside sterrato dirt sector
  sampleRoadProfileAtDistance(1900, course, sample);
  assert.equal(sample.surface, 'sterrato');
  assert.ok(Math.abs(sample.halfWidthM - STERRATO_ROAD_HALF_WIDTH_METERS) < 1e-4);
  assert.ok(Math.abs(sample.usableHalfWidthM - STERRATO_USABLE_HALF_WIDTH_M) < 1e-4);
  assert.ok(Math.abs(sample.crownHeightM - STERRATO_CROWN_HEIGHT_METERS) < 1e-4);
  assert.ok(Math.abs(sample.dirtWeight - 1) < 1e-4);
  assert.equal(sample.cobbleWeight, 0);
});

test('PackPositioning3D funnels a wide bunch smoothly inside narrowed cobble lanes', () => {
  const course = makeSurfaceTestCourse(true, false);
  const spline = new CourseSpline3D(course);
  const pack = new PackPositioning3D();
  const profile = createRoadProfileSample3D();
  const sampleUsableHalfW = (distM: number) => {
    sampleRoadProfileAtDistance(distM, course, profile);
    return profile.usableHalfWidthM;
  };

  // Start 28 riders in a wide peloton on tarmac at 480m approaching cobbles at 600m
  const riders: RiderState[] = [];
  for (let i = 0; i < 28; i++) {
    riders.push(
      makeTestRider({
        id: `r-${i}`,
        name: `Rider ${i}`,
        bib: i + 1,
        distance: 480 - Math.floor(i / 4) * 1.9,
        speed: 10.2,
        lane3dM: ((i % 7) - 3) * 0.72,
        targetRole: i === 0 ? 'pull' : 'draft',
      })
    );
  }

  let maxAbsLaneOnTarmac = 0;
  let maxAbsLaneOnCobbles = 0;

  // Simulate 36 seconds at 10.2 m/s (480m -> ~847m, entering cobbles at 600m)
  const dt = 0.05;
  for (let step = 0; step < 720; step++) {
    for (let i = 0; i < riders.length; i++) {
      riders[i].distance += riders[i].speed * dt;
    }
    pack.update(
      riders,
      spline,
      dt,
      spline.totalDistanceM,
      false,
      undefined,
      undefined,
      undefined,
      sampleUsableHalfW
    );
    const leadDist = riders[0].distance;
    if (leadDist > 510 && leadDist < 545) {
      for (let i = 0; i < riders.length; i++) {
        const p = pack.getPlacement(riders[i].id);
        if (p) maxAbsLaneOnTarmac = Math.max(maxAbsLaneOnTarmac, Math.abs(p.laneM));
      }
    }
    if (leadDist > 710 && leadDist < 835) {
      for (let i = 0; i < riders.length; i++) {
        const p = pack.getPlacement(riders[i].id);
        if (p) maxAbsLaneOnCobbles = Math.max(maxAbsLaneOnCobbles, Math.abs(p.laneM));
      }
    }
  }

  assert.ok(
    maxAbsLaneOnTarmac > COBBLE_USABLE_HALF_WIDTH_M + 0.2,
    `Expected peloton to use wide tarmac lanes (> ${(COBBLE_USABLE_HALF_WIDTH_M + 0.2).toFixed(2)}m), got ${maxAbsLaneOnTarmac.toFixed(2)}m`
  );
  assert.ok(
    maxAbsLaneOnCobbles <= COBBLE_USABLE_HALF_WIDTH_M + 0.08,
    `Expected peloton to funnel inside cobble usable half-width (${COBBLE_USABLE_HALF_WIDTH_M}m), got ${maxAbsLaneOnCobbles.toFixed(2)}m`
  );
});

test('computeSurfaceRattle3D vibrates riders independently on cobbles and stops at rest/tarmac', () => {
  const outA: RiderSurfaceRattle3D = { bikeLiftM: 0, riderLiftM: 0, bikePitchRad: 0, bikeRollRad: 0 };
  const outB: RiderSurfaceRattle3D = { bikeLiftM: 0, riderLiftM: 0, bikePitchRad: 0, bikeRollRad: 0 };

  // Zero on tarmac
  computeSurfaceRattle3D(800, 12.0, 0, 0, 12345, outA);
  assert.equal(outA.bikeLiftM, 0);
  assert.equal(outA.riderLiftM, 0);
  assert.equal(outA.bikePitchRad, 0);
  assert.equal(outA.bikeRollRad, 0);

  // Zero at rest even on full cobbles
  computeSurfaceRattle3D(800, 0.0, 1.0, 0, 12345, outA);
  assert.equal(outA.bikeLiftM, 0);
  assert.equal(outA.bikePitchRad, 0);

  // Active & independent per rider seed while moving on cobbles
  let maxBikeLift = 0;
  let maxRiderLift = 0;
  let differedAcrossSeeds = false;
  for (let d = 800; d < 810; d += 0.15) {
    computeSurfaceRattle3D(d, 11.5, 1.0, 0, 1001, outA);
    computeSurfaceRattle3D(d, 11.5, 1.0, 0, 99991, outB);
    maxBikeLift = Math.max(maxBikeLift, outA.bikeLiftM);
    maxRiderLift = Math.max(maxRiderLift, outA.riderLiftM);
    if (Math.abs(outA.bikeLiftM - outB.bikeLiftM) > 0.005) {
      differedAcrossSeeds = true;
    }
  }
  assert.ok(maxBikeLift > 0.025, `Expected visible cobble bike hop, got ${maxBikeLift}`);
  assert.ok(maxRiderLift > 0.015 && maxRiderLift < maxBikeLift, 'Expected rider suspension damping');
  assert.ok(differedAcrossSeeds, 'Expected different riders to rattle out of phase');
});

test('PelotonRenderer3D keeps camera telemetry and HUD anchors steady on cobbles and emits dirt dust', () => {
  const cobbleCourse = makeSurfaceTestCourse(true, true);
  const tarmacOnlyCourse = makeSurfaceTestCourse(false, false);
  const spline = new CourseSpline3D(cobbleCourse);

  const rendererCobbles = new PelotonRenderer3D();
  const rendererTarmac = new PelotonRenderer3D();

  const riderCobble = makeTestRider({
    id: 'player-1',
    name: 'Player',
    isPlayer: true,
    distance: 850, // Middle of cobble sector
    speed: 11.5,
    lane3dM: 0,
  });
  const riderTarmac = makeTestRider({
    id: 'player-1',
    name: 'Player',
    isPlayer: true,
    distance: 850,
    speed: 11.5,
    lane3dM: 0,
  });

  // Advance several frames on cobbles vs tarmac
  for (let step = 0; step < 12; step++) {
    riderCobble.distance += 0.35;
    riderTarmac.distance += 0.35;
    rendererCobbles.update(
      [riderCobble],
      spline,
      'player-1',
      1 / 30,
      false,
      null,
      spline.totalDistanceM,
      undefined,
      undefined,
      cobbleCourse
    );
    rendererTarmac.update(
      [riderTarmac],
      spline,
      'player-1',
      1 / 30,
      false,
      null,
      spline.totalDistanceM,
      undefined,
      undefined,
      tarmacOnlyCourse
    );

    const telCobble = rendererCobbles.getCameraRiderTelemetry();
    const telTarmac = rendererTarmac.getCameraRiderTelemetry();
    // Camera eyeHeightM and leanRad MUST NOT contain cobble rattle jitter
    assert.ok(
      Math.abs(telCobble.eyeHeightM - telTarmac.eyeHeightM) < 1e-6,
      `Camera eyeHeightM must stay steady on cobbles (${telCobble.eyeHeightM} vs ${telTarmac.eyeHeightM})`
    );
    assert.ok(
      Math.abs(telCobble.leanRad - telTarmac.leanRad) < 1e-6,
      `Camera leanRad must stay steady on cobbles`
    );

    const headCobble = rendererCobbles.getHeadAnchors();
    const headTarmac = rendererTarmac.getHeadAnchors();
    assert.equal(headCobble.count, 1);
    assert.equal(headTarmac.count, 1);
    // Head anchor vertical difference should equal exact static road crown (+0.08m), with zero frame-to-frame rattle
    const dy = headCobble.anchors[0].y - headTarmac.anchors[0].y;
    assert.ok(
      Math.abs(dy - COBBLE_CROWN_HEIGHT_METERS) < 1e-3,
      `Expected head anchor offset to match steady cobble crown (${COBBLE_CROWN_HEIGHT_METERS}m), got ${dy}`
    );
  }

  // Verify zero dust emitters on cobbles, active dust emitter on dirt
  assert.equal(rendererCobbles.getDustEmitters().count, 0);

  riderCobble.distance = 1850; // Inside sterrato dirt sector
  rendererCobbles.update(
    [riderCobble],
    spline,
    'player-1',
    1 / 30,
    false,
    null,
    spline.totalDistanceM,
    undefined,
    undefined,
    cobbleCourse
  );
  const dustView = rendererCobbles.getDustEmitters();
  assert.equal(dustView.count, 1);
  assert.ok(dustView.emitters[0].dirtWeight > 0.95);
  assert.ok(dustView.emitters[0].speedMps > 10);

  rendererCobbles.dispose();
  rendererTarmac.dispose();
});

test('DustPlumeSystem3D spawns lively dirt puffs, adapts by biome, suppresses in rain, and decays cleanly', () => {
  const dust = new DustPlumeSystem3D();
  const camPos = new THREE.Vector3(0, 3, -6);
  const camQuat = new THREE.Quaternion();
  const sunColor = new THREE.Color('#fff4da');

  // Biome palette adaptation
  dust.setBiome('tuscany');
  const tuscanyPal = dust.getBiomePalette();
  dust.setBiome('arid');
  const aridPal = dust.getBiomePalette();
  assert.notEqual(tuscanyPal.baseHex, aridPal.baseHex);
  assert.equal(resolveDustBiomePalette('tuscany').baseHex, tuscanyPal.baseHex);

  const emitters: DustEmitterSample3D[] = [
    { x: 0, y: 0.2, z: 0, fwdX: 0, fwdY: 0, fwdZ: 1, speedMps: 11.5, dirtWeight: 1.0, riderSeed: 101 },
    { x: 1.1, y: 0.2, z: -1.6, fwdX: 0, fwdY: 0, fwdZ: 1, speedMps: 11.2, dirtWeight: 1.0, riderSeed: 202 },
    { x: -0.9, y: 0.2, z: -2.9, fwdX: 0, fwdY: 0, fwdZ: 1, speedMps: 11.0, dirtWeight: 1.0, riderSeed: 303 },
  ];

  // Dry clear weather produces active puffs
  for (let i = 0; i < 30; i++) {
    dust.update(emitters, emitters.length, camPos, camQuat, 1 / 30, 'clear', sunColor);
  }
  const activeDry = dust.getActiveParticleCount();
  assert.ok(activeDry > 10, `Expected lively dust puffs in clear weather, got ${activeDry}`);

  // Rain suppresses new emission and lets existing puffs decay to zero
  for (let i = 0; i < 120; i++) {
    dust.update(emitters, emitters.length, camPos, camQuat, 1 / 20, 'rain', sunColor);
  }
  assert.equal(dust.getActiveParticleCount(), 0, 'Expected rain to suppress dust puffs completely');

  // Snow also suppresses new emission
  for (let i = 0; i < 20; i++) {
    dust.update(emitters, emitters.length, camPos, camQuat, 1 / 30, 'snow', sunColor);
  }
  assert.equal(dust.getActiveParticleCount(), 0, 'Expected snow to suppress dust puffs completely');

  dust.dispose();
});

test('Ribinou double-track profile is narrower than sterrato & cobbles with intermediate crown and stronger rattle than sterrato', () => {
  const course: CourseRoute = {
    id: 'test-ribinou-course',
    name: 'Ribinou Test',
    description: 'Unit test route with Tro Bro Léon ribinou double-track.',
    totalDistanceKm: 2.0,
    totalAscentMeters: 0,
    maxGradient: 0,
    theme: 'french-countryside',
    sectors: [
      {
        id: 'rib-1',
        name: 'Ribinou de Kerouel',
        startKm: 0.4,
        endKm: 1.4,
        description: 'Narrow grassy double-track lane.',
        avgGradient: 0,
        maxGradient: 0,
        roadType: 'ribinou',
      },
    ],
    banners: [],
  };

  const sample = createRoadProfileSample3D();
  sampleRoadProfileAtDistance(900, course, sample);
  assert.equal(sample.surface, 'ribinou');
  assert.ok(Math.abs(sample.ribinouWeight - 1) < 1e-4);
  assert.equal(sample.cobbleWeight, 0);
  assert.equal(sample.dirtWeight, 0);
  assert.equal(sample.halfWidthM, RIBINOU_ROAD_HALF_WIDTH_METERS);
  assert.equal(sample.crownHeightM, RIBINOU_CROWN_HEIGHT_METERS);
  assert.equal(sample.usableHalfWidthM, RIBINOU_USABLE_HALF_WIDTH_M);
  assert.ok(RIBINOU_ROAD_HALF_WIDTH_METERS < COBBLE_ROAD_HALF_WIDTH_METERS);
  assert.ok(RIBINOU_ROAD_HALF_WIDTH_METERS < STERRATO_ROAD_HALF_WIDTH_METERS);
  assert.ok(RIBINOU_USABLE_HALF_WIDTH_M < COBBLE_USABLE_HALF_WIDTH_M);

  // Taper transition at start of ribinou sector
  sampleRoadProfileAtDistance(395, course, sample);
  assert.ok(sample.ribinouWeight > 0 && sample.ribinouWeight < 1);
  assert.ok(sample.halfWidthM > RIBINOU_ROAD_HALF_WIDTH_METERS && sample.halfWidthM < ROAD_HALF_WIDTH_METERS);

  // Peak rattle on ribinou should exceed sterrato while remaining gentler than cobbles
  const rattle: RiderSurfaceRattle3D = { bikeLiftM: 0, riderLiftM: 0, bikePitchRad: 0, bikeRollRad: 0 };
  let maxSterrato = 0;
  let maxRibinou = 0;
  let maxCobble = 0;
  for (let d = 0; d < 20; d += 0.25) {
    maxSterrato = Math.max(maxSterrato, computeSurfaceRattle3D(d, 10, 0, 1, 77, rattle, 0).bikeLiftM);
    maxRibinou = Math.max(maxRibinou, computeSurfaceRattle3D(d, 10, 0, 0, 77, rattle, 1).bikeLiftM);
    maxCobble = Math.max(maxCobble, computeSurfaceRattle3D(d, 10, 1, 0, 77, rattle, 0).bikeLiftM);
  }
  assert.ok(maxRibinou > maxSterrato, `Expected ribinou lift ${maxRibinou} > sterrato ${maxSterrato}`);
  assert.ok(maxRibinou < maxCobble, `Expected ribinou lift ${maxRibinou} < cobble ${maxCobble}`);
});

test('resolveRoadsideFoliageClearances hugs cobbles, ribinou, and sterrato edges safely while leaving tarmac unchanged', () => {
  const course = makeSurfaceTestCourse(true, true);
  course.sectors.push({
    id: 'rib-edge-1',
    name: 'Ribinou Edge Test',
    startKm: 2.5,
    endKm: 2.9,
    description: 'Narrow grassy double-track.',
    avgGradient: 0,
    maxGradient: 0,
    roadType: 'ribinou',
  });
  const sample = createRoadProfileSample3D();

  // Tarmac keeps default full-width clearances
  sampleRoadProfileAtDistance(200, course, sample);
  const tarmac = resolveRoadsideFoliageClearances(sample);
  assert.equal(tarmac.grassMinLatM, 4.4);
  assert.equal(tarmac.flowerMinLatM, 4.95);
  assert.equal(tarmac.bushMinLatM, 5.6);
  assert.equal(tarmac.grassClearM, 4.35);
  assert.equal(tarmac.bushClearM, 5.2);

  // Rural cobbles hug the narrow 2.20m pavé edge closely without entering the stones
  sampleRoadProfileAtDistance(900, course, sample);
  const cobbles = resolveRoadsideFoliageClearances(sample);
  assert.ok(cobbles.grassClearM > COBBLE_ROAD_HALF_WIDTH_METERS);
  assert.ok(cobbles.grassMinLatM > COBBLE_ROAD_HALF_WIDTH_METERS);
  assert.ok(cobbles.bushMinLatM > COBBLE_ROAD_HALF_WIDTH_METERS + 0.5);
  assert.ok(cobbles.grassMinLatM < tarmac.grassMinLatM);
  assert.ok(cobbles.flowerMinLatM < tarmac.flowerMinLatM);
  assert.ok(cobbles.bushMinLatM < tarmac.bushMinLatM);
  assert.ok(cobbles.bushClearM < tarmac.bushClearM);

  // Urban concrete sidewalks push cobbles foliage back to default clearances
  const cobblesSidewalk = resolveRoadsideFoliageClearances(sample, true);
  assert.deepEqual(cobblesSidewalk, tarmac);

  // Sterrato tightens low foliage closer to 3.55m edge without entering the road
  sampleRoadProfileAtDistance(1900, course, sample);
  const sterrato = resolveRoadsideFoliageClearances(sample);
  assert.ok(sterrato.grassClearM > STERRATO_ROAD_HALF_WIDTH_METERS);
  assert.ok(sterrato.grassMinLatM < tarmac.grassMinLatM);
  assert.ok(sterrato.flowerMinLatM < tarmac.flowerMinLatM);
  assert.ok(sterrato.bushMinLatM < tarmac.bushMinLatM);
  assert.ok(sterrato.bushClearM < tarmac.bushClearM);
  assert.ok(cobbles.grassMinLatM < sterrato.grassMinLatM);

  // Ribinou hugs the narrow 1.90m track tightly while keeping road surface clear
  sampleRoadProfileAtDistance(2700, course, sample);
  const ribinou = resolveRoadsideFoliageClearances(sample);
  assert.ok(ribinou.grassClearM > RIBINOU_ROAD_HALF_WIDTH_METERS);
  assert.ok(ribinou.grassMinLatM > RIBINOU_ROAD_HALF_WIDTH_METERS);
  assert.ok(ribinou.bushMinLatM > RIBINOU_ROAD_HALF_WIDTH_METERS + 0.5);
  assert.ok(ribinou.grassMinLatM < cobbles.grassMinLatM);
  assert.ok(ribinou.flowerMinLatM < cobbles.flowerMinLatM);
  assert.ok(ribinou.bushMinLatM < cobbles.bushMinLatM);
  assert.ok(ribinou.bushClearM < cobbles.bushClearM);

  // Mid-transition smoothly interpolates between tarmac and ribinou
  sampleRoadProfileAtDistance(2490, course, sample);
  const transition = resolveRoadsideFoliageClearances(sample);
  assert.ok(transition.grassMinLatM > ribinou.grassMinLatM && transition.grassMinLatM < tarmac.grassMinLatM);

  // Shared biome grass RGB produces distinct valid 0..255 tones for lush vs arid vs Australia
  const lush = computeBiomeVergeGrassRGB('#4d7c4a', false, false);
  const arid = computeBiomeVergeGrassRGB('#a88b5d', true, false);
  const aus = computeBiomeVergeGrassRGB('#b59f6a', true, true);
  assert.ok(lush.lg > lush.lr, 'Expected lush biome verge green channel to dominate red');
  assert.ok(arid.lr > lush.lr, 'Expected arid biome verge to be warmer/drier than lush');
  assert.ok(aus.lr >= aus.lg && aus.lg > aus.lb, 'Expected Australian summer verge to be golden straw');
  for (const tone of [lush, arid, aus]) {
    for (const v of [tone.lr, tone.lg, tone.lb, tone.patchR, tone.patchG, tone.patchB]) {
      assert.ok(v >= 0 && v <= 255, `Expected RGB component in [0,255], got ${v}`);
    }
  }
});

