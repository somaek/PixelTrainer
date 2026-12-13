/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import type { CourseRoute } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from '../render3d/courseSpline3d.ts';
import { Terrain3D } from '../render3d/terrainMeshBuilder.ts';
import {
  FARMLAND_ROADSIDE_CORRIDOR_MAX_M,
  MASK_FARMLAND,
  MASK_FOREST,
  MASK_PARK,
  MASK_TOWN,
  MASK_WATER,
  WATER_SHORELINE_BUFFER_M,
  classifyOpenMapTilesLandcoverFlag,
  collectBridgeAndWaterCausewaySpans,
  createFallbackOsmSceneryDataset,
  createMaskBackedDataset,
  isAgriculturalFallbackCourse,
  packMaskCell,
} from '../render3d/osmLandcover3d.ts';
import {
  SceneryInstancer3D,
  createFarmSiloGeometry,
  createFarmTractorGeometry,
} from '../render3d/sceneryInstancer3d.ts';
import { RoadsideClutter3D } from '../render3d/roadsideClutter3d.ts';
import {
  SkySystem3D,
  createAtmosphericHazeUniforms,
} from '../render3d/skySystem3d.ts';
import {
  createManualWeatherState,
  mapWmoToWeatherPreset,
  parseOpenMeteoDaytimeWeather,
} from '../render3d/weatherService3d.ts';

function loadCourseJson(relPath: string): CourseRoute {
  const raw = readFileSync(relPath, 'utf8');
  const parsed = JSON.parse(raw) as { route?: CourseRoute } & CourseRoute;
  return (parsed.route ?? parsed) as CourseRoute;
}

function makeSyntheticAridSedonaCourse(): CourseRoute {
  return {
    id: 'test-sedona-arid-10km',
    name: 'Classic - Sedona',
    description: 'Red rock desert test route',
    theme: 'desert',
    totalDistanceKm: 10,
    totalAscentMeters: 180,
    maxGradient: 0.06,
    sectors: [
      {
        id: 'sedona-1',
        name: 'Red Rock Loop',
        startKm: 0,
        endKm: 10,
        description: '',
        avgGradient: 0.015,
        maxGradient: 0.06,
        terrainStyle: 'steady',
        theme: 'desert',
      },
    ],
  };
}

test('mapWmoToWeatherPreset and Open-Meteo parser keep sunny WMO 0/1 days crisp clear up to 30% cloud cover', () => {
  assert.equal(mapWmoToWeatherPreset(0, 0), 'clear');
  assert.equal(mapWmoToWeatherPreset(0, 22), 'clear');
  assert.equal(mapWmoToWeatherPreset(1, 30), 'clear');
  assert.equal(mapWmoToWeatherPreset(0, 31), 'partly-cloudy');
  assert.equal(mapWmoToWeatherPreset(1, 45), 'partly-cloudy');
  assert.equal(mapWmoToWeatherPreset(null, 15), 'clear');
  assert.equal(mapWmoToWeatherPreset(null, 25), 'partly-cloudy');
  assert.equal(mapWmoToWeatherPreset(2, 82), 'overcast');

  const times = Array.from({ length: 24 }, (_, h) => `2026-12-12T${String(h).padStart(2, '0')}:00`);
  const isDay = times.map((_, h) => (h >= 7 && h <= 17 ? 1 : 0));
  const parsedSunny = parseOpenMeteoDaytimeWeather({
    hourly: {
      time: times,
      is_day: isDay,
      weather_code: times.map(() => 0),
      cloud_cover: times.map(() => Number.NaN),
      wind_speed_10m: times.map(() => 8),
      temperature_2m: times.map(() => 18),
    },
  });
  assert.ok(parsedSunny !== null);
  assert.equal(parsedSunny.preset, 'clear');
  assert.equal(parsedSunny.cloudCoverPct, 5);
});

test('SkySystem3D renders vivid crisp blue sunny skies and light blue mountain haze across arid, alpine, and classics biomes while keeping overcast/rain moody', () => {
  const sky = new SkySystem3D();
  const hazeUniforms = createAtmosphericHazeUniforms();
  const cam = new THREE.Vector3(0, 1250, 0);

  const sunnyBiomes = ['arid', 'alpine', 'northern-classics'] as const;
  let aridValleyMist = 0;
  let alpineValleyMist = 0;

  for (const biome of sunnyBiomes) {
    sky.setBiome(biome, true);
    sky.setWeather(createManualWeatherState('clear'), true);
    sky.update(cam, 1 / 60);
    sky.syncHazeUniforms(hazeUniforms, 1200, 1.0);

    const atmo = sky.getAtmosphere();
    assert.ok(
      atmo.horizonColor.b > atmo.horizonColor.r * 1.15,
      `${biome} clear horizonColor must be sky-blue, not chalky white (r=${atmo.horizonColor.r.toFixed(3)}, b=${atmo.horizonColor.b.toFixed(3)})`
    );
    assert.ok(
      atmo.hazeMidColor.b > atmo.hazeMidColor.r * 1.15,
      `${biome} clear hazeMidColor must have light blue mountain tint (r=${atmo.hazeMidColor.r.toFixed(3)}, b=${atmo.hazeMidColor.b.toFixed(3)})`
    );
    assert.ok(
      atmo.cloudCoverage <= 0.08,
      `${biome} clear cloudCoverage must be <= 0.08, got ${atmo.cloudCoverage.toFixed(3)}`
    );

    const cloudsMesh = sky.root.getObjectByName('sky-clouds-3d');
    assert.equal(cloudsMesh, undefined, 'cartoon sky-clouds-3d InstancedMesh must not exist');
    const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
    const skyMat = skyDome.material as THREE.ShaderMaterial;
    assert.ok(
      skyMat.uniforms.uCloudCover.value <= 0.08,
      `${biome} clear sky shader uCloudCover must stay <= 0.08, got ${skyMat.uniforms.uCloudCover.value}`
    );

    if (biome === 'arid') aridValleyMist = atmo.valleyMistDensity;
    if (biome === 'alpine') alpineValleyMist = atmo.valleyMistDensity;
  }

  assert.ok(
    aridValleyMist < alpineValleyMist * 0.5,
    `Arid clear valley mist (${aridValleyMist.toFixed(6)}) must be less than half of alpine (${alpineValleyMist.toFixed(6)})`
  );

  // Overcast & rain still keep dense atmospheric shader cloudy ceilings
  const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  const skyMat = skyDome.material as THREE.ShaderMaterial;
  sky.setBiome('northern-classics', true);
  sky.setWeather(createManualWeatherState('overcast'), true);
  sky.update(cam, 1 / 60);
  assert.ok(sky.getAtmosphere().cloudCoverage >= 0.8);
  assert.ok(skyMat.uniforms.uCloudCover.value >= 0.8);

  sky.setWeather(createManualWeatherState('rain'), true);
  sky.update(cam, 1 / 60);
  assert.ok(sky.getAtmosphere().cloudCoverage >= 0.9);
  assert.ok(skyMat.uniforms.uCloudCover.value >= 0.9);

  sky.dispose();
});

test('classifyOpenMapTilesLandcoverFlag and isAgriculturalFallbackCourse accurately separate farmland from forests, parks, towns, and wild biomes', () => {
  // OpenMapTiles landcover layer
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'farmland'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'crop'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'meadow'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'pasture'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'orchard'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'vineyard'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'grass'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'farmyard'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'wood'), MASK_FOREST);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'grass', 'park'), MASK_PARK);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landcover', 'sand'), 0);

  // OpenMapTiles landuse layer
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'farmland'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'farmyard'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'meadow'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'pasture'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'grass'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'allotments'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'vineyard'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'agriculture'), MASK_FARMLAND);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'reservoir'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'basin'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'forest'), MASK_FOREST);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'residential'), MASK_TOWN);
  assert.equal(classifyOpenMapTilesLandcoverFlag('landuse', 'park'), MASK_PARK);

  // OpenMapTiles water / waterway / natural layers
  assert.equal(classifyOpenMapTilesLandcoverFlag('water', 'river'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('waterway', 'river'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('waterway', 'canal'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('waterway', 'riverbank'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('natural', 'water'), MASK_WATER);
  assert.equal(classifyOpenMapTilesLandcoverFlag('natural', 'coastline'), MASK_WATER);

  // Course eligibility for agricultural fallback
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const fleche = loadCourseJson('src/courses/classic-fleche-wallone.route.json');
  const alpe = loadCourseJson('src/courses/stage-9-tour-de-france-alpe-d-huez.route.json');
  const paris = loadCourseJson('src/courses/stage-10-tour-de-france-paris.route.json');
  const sedona = makeSyntheticAridSedonaCourse();

  assert.equal(isAgriculturalFallbackCourse(roubaix), true);
  assert.equal(isAgriculturalFallbackCourse(fleche), true);
  assert.equal(isAgriculturalFallbackCourse(alpe), false);
  assert.equal(isAgriculturalFallbackCourse(paris), false);
  assert.equal(isAgriculturalFallbackCourse(sedona), false);
});

test('OSM mask precedence keeps water, towns, parks, and forests above farmland; fallback applies to rural Northern Classics but NEVER arid wilderness', async () => {
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const roubaixSpline = new CourseSpline3D(roubaix);
  const roubaixTerrain = new Terrain3D();
  await roubaixTerrain.buildForCourse(roubaixSpline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  // 1) Precedence on explicit mask cells
  const cellSizeM = 20;
  const cellMasks = new Map<number, number>();
  cellMasks.set(packMaskCell(0, 0), MASK_FARMLAND);
  cellMasks.set(packMaskCell(1, 0), MASK_FARMLAND | MASK_FOREST);
  cellMasks.set(packMaskCell(2, 0), MASK_FARMLAND | MASK_TOWN);
  cellMasks.set(packMaskCell(3, 0), MASK_FARMLAND | MASK_PARK);
  cellMasks.set(packMaskCell(4, 0), MASK_FARMLAND | MASK_WATER);

  const maskedOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    roubaix,
    roubaixSpline,
    roubaixTerrain
  );
  assert.equal(maskedOsm.isFarmlandAt(10, 10), true, 'Pure farmland cell must read as farmland');
  assert.equal(maskedOsm.isFarmlandAt(30, 10), false, 'Forest overrides farmland');
  assert.equal(maskedOsm.isFarmlandAt(50, 10), false, 'Town overrides farmland');
  assert.equal(maskedOsm.isFarmlandAt(70, 10), false, 'Park overrides farmland');
  assert.equal(maskedOsm.isFarmlandAt(90, 10), false, 'Water overrides farmland');

  // 2) Fallback in rural Northern Classics detects lowland farmland
  const roubaixFallback = createFallbackOsmSceneryDataset(roubaixSpline, roubaixTerrain, roubaix);
  let farmlandHits = 0;
  let maxFarmIntensity = 0;
  const frame = createRoadFrame3D();
  for (let d = 500; d < Math.min(roubaixSpline.totalDistanceM - 500, 14000); d += 400) {
    const fi = roubaixFallback.sampleFarmlandIntensityAtDistance(d);
    if (fi > maxFarmIntensity) maxFarmIntensity = fi;
    roubaixSpline.sampleRoadFrame(d, 45, frame);
    if (roubaixFallback.isFarmlandAt(frame.position.x, frame.position.z)) farmlandHits++;
  }
  assert.ok(
    farmlandHits >= 4 && maxFarmIntensity >= 0.25,
    `Northern Classics fallback should surface rural farmland (hits=${farmlandHits}, maxIntensity=${maxFarmIntensity.toFixed(2)})`
  );

  roubaixTerrain.dispose();

  // 3) Arid desert route (Sedona) produces ZERO farmland in fallback
  const sedona = makeSyntheticAridSedonaCourse();
  const sedonaSpline = new CourseSpline3D(sedona);
  const sedonaTerrain = new Terrain3D();
  await sedonaTerrain.buildForCourse(sedonaSpline, sedona, 'arid', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });
  const sedonaFallback = createFallbackOsmSceneryDataset(sedonaSpline, sedonaTerrain, sedona);
  let sedonaChecked = 0;
  for (let d = 200; d < sedonaSpline.totalDistanceM - 200; d += 400) {
    sedonaChecked++;
    assert.equal(
      sedonaFallback.sampleFarmlandIntensityAtDistance(d),
      0,
      'Arid Sedona fallback must never fabricate farmlandIntensity'
    );
    sedonaSpline.sampleRoadFrame(d, 45, frame);
    assert.equal(
      sedonaFallback.isFarmlandAt(frame.position.x, frame.position.z),
      false,
      'Arid Sedona fallback must never mark wilderness as farmland'
    );
  }
  assert.ok(sedonaChecked >= 20, 'Should have sampled at least 20 corridor slices on Sedona route');
  sedonaTerrain.dispose();
});

test('Terrain3D.applyUrbanGroundCover populates aFarmland and crop colors idempotently, and terrain shader injects plowed furrow rows while preserving fog', async () => {
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const spline = new CourseSpline3D(roubaix);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  const frame = createRoadFrame3D();
  spline.sampleRoadFrame(800, 0, frame);
  const farmX = frame.position.x + frame.right.x * 42;
  const farmZ = frame.position.z + frame.right.z * 42;
  const parkX = frame.position.x - frame.right.x * 42;
  const parkZ = frame.position.z - frame.right.z * 42;

  const cellSizeM = 20;
  const cellMasks = new Map<number, number>();
  const gx0 = Math.floor(frame.position.x / cellSizeM);
  const gz0 = Math.floor(frame.position.z / cellSizeM);
  for (let dz = -20; dz <= 20; dz++) {
    for (let dx = -20; dx <= 20; dx++) {
      const gx = gx0 + dx;
      const gz = gz0 + dz;
      const wx = (gx + 0.5) * cellSizeM;
      const wz = (gz + 0.5) * cellSizeM;
      if (Math.hypot(wx - parkX, wz - parkZ) <= 44) {
        cellMasks.set(packMaskCell(gx, gz), MASK_PARK);
      } else if (Math.hypot(wx - farmX, wz - farmZ) <= 75) {
        cellMasks.set(packMaskCell(gx, gz), MASK_FARMLAND);
      }
    }
  }

  const osm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    roubaix,
    spline,
    terrain
  );

  terrain.applyUrbanGroundCover(osm);

  const sampleNearestVertex = (tx: number, tz: number) => {
    let bestD = Infinity;
    let farmVal = -1;
    let rgb: [number, number, number] = [0, 0, 0];
    terrain.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.name.startsWith('terrain-near-')) return;
      const pos = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
      const col = obj.geometry.getAttribute('color') as THREE.BufferAttribute;
      const farmAttr = obj.geometry.getAttribute('aFarmland') as THREE.BufferAttribute;
      assert.ok(farmAttr, 'Tier 1 near terrain geometry must expose aFarmland attribute');
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(pos.getX(i) - tx, pos.getZ(i) - tz);
        if (d < bestD) {
          bestD = d;
          farmVal = farmAttr.getX(i);
          rgb = [col.getX(i), col.getY(i), col.getZ(i)];
        }
      }
    });
    return { bestD, farmVal, rgb };
  };

  const farmFirst = sampleNearestVertex(farmX, farmZ);
  const parkFirst = sampleNearestVertex(parkX, parkZ);
  assert.ok(farmFirst.bestD < 20 && parkFirst.bestD < 20);
  assert.equal(farmFirst.farmVal, 1.0, 'Gentle farmland vertex must have aFarmland === 1.0');
  assert.equal(parkFirst.farmVal, 0.0, 'Park vertex must keep aFarmland === 0.0');

  // Verify idempotency when applied a second time
  terrain.applyUrbanGroundCover(osm);
  const farmSecond = sampleNearestVertex(farmX, farmZ);
  assert.equal(farmSecond.farmVal, farmFirst.farmVal);
  assert.deepEqual(farmSecond.rgb, farmFirst.rgb);

  // Verify Tier 1 terrain material injects plowed furrow GLSL while keeping #include <fog_fragment>
  let nearMatChecked = false;
  terrain.root.traverse((obj) => {
    if (nearMatChecked) return;
    if (obj instanceof THREE.Mesh && obj.name.startsWith('terrain-near-')) {
      const mat = obj.material as THREE.MeshLambertMaterial;
      const fakeShader = {
        uniforms: {} as Record<string, THREE.IUniform>,
        vertexShader: THREE.ShaderLib.lambert.vertexShader,
        fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
      };
      mat.onBeforeCompile(
        fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
        {} as THREE.WebGLRenderer
      );
      assert.ok(fakeShader.vertexShader.includes('attribute float aFarmland'));
      assert.ok(fakeShader.fragmentShader.includes('vFarmland'));
      assert.ok(fakeShader.fragmentShader.includes('#include <fog_fragment>'));
      nearMatChecked = true;
    }
  });
  assert.equal(nearMatChecked, true);

  terrain.dispose();
});

test('Open farmland corridors drastically thin wilderness trees, eliminate wild rocks/outcrops, and place sparse regional farmhouses', async () => {
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const spline = new CourseSpline3D(roubaix);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  const buildCorridorOsm = (maskFlag: number) => {
    const cellSizeM = 20;
    const cellMasks = new Map<number, number>();
    const frame = createRoadFrame3D();
    for (let d = -80; d <= 6200; d += 40) {
      spline.sampleRoadFrame(d, 0, frame);
      const gx0 = Math.floor(frame.position.x / cellSizeM);
      const gz0 = Math.floor(frame.position.z / cellSizeM);
      for (let dz = -20; dz <= 20; dz++) {
        for (let dx = -20; dx <= 20; dx++) {
          cellMasks.set(packMaskCell(gx0 + dx, gz0 + dz), maskFlag);
        }
      }
    }
    return createMaskBackedDataset(
      'openfreemap',
      1,
      14,
      cellSizeM,
      cellMasks,
      [],
      roubaix,
      spline,
      terrain
    );
  };

  const farmlandOsm = buildCorridorOsm(MASK_FARMLAND);
  const forestOsm = buildCorridorOsm(MASK_FOREST);

  const farmScenery = new SceneryInstancer3D();
  const farmStats = farmScenery.buildForCourse(
    spline,
    terrain,
    farmlandOsm,
    roubaix,
    'northern-classics',
    'gamecube',
    1
  );

  const forestScenery = new SceneryInstancer3D();
  const forestStats = forestScenery.buildForCourse(
    spline,
    terrain,
    forestOsm,
    roubaix,
    'northern-classics',
    'gamecube',
    1
  );

  assert.ok(
    forestStats.trees >= 80,
    `Expected dense trees in forested corridor baseline, got ${forestStats.trees}`
  );
  assert.ok(
    farmStats.trees < forestStats.trees * 0.3,
    `Open farmland corridor must dramatically reduce tree density vs forest (farm=${farmStats.trees}, forest=${forestStats.trees})`
  );

  let gableFarmhouses = 0;
  farmScenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh && obj.name.includes('building:gable:wall')) {
      gableFarmhouses += obj.count;
    }
  });
  assert.ok(
    gableFarmhouses >= 2,
    `Open farmland corridor should place sparse regional farmhouses (>= 2), got ${gableFarmhouses}`
  );

  // RoadsideClutter3D must suppress wild rocks and rock outcrops inside open farmland
  const farmClutter = new RoadsideClutter3D();
  farmClutter.configureForCourse(spline, terrain, farmlandOsm, roubaix, 'northern-classics', 'gamecube');
  farmClutter.update(1200, 0);
  const clutterStats = farmClutter.getActiveStats();
  assert.equal(clutterStats.rocks, 0, 'Open farmland must suppress scattered wilderness boulders');
  assert.equal(clutterStats.outcrops, 0, 'Open farmland must suppress near rock outcrops');
  assert.equal(clutterStats.midgroundOutcrops, 0, 'Open farmland must suppress midground rock outcrops');

  farmClutter.dispose();
  farmScenery.dispose();
  forestScenery.dispose();
  terrain.dispose();
});

function extractActiveInstancePositions(mesh: THREE.InstancedMesh): Array<{ x: number; y: number; z: number }> {
  const out: Array<{ x: number; y: number; z: number }> = [];
  const mat = new THREE.Matrix4();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, mat);
    const e = mat.elements;
    const scaleX = Math.hypot(e[0], e[1], e[2]);
    const scaleY = Math.hypot(e[4], e[5], e[6]);
    if (scaleX <= 1e-4 || scaleY <= 1e-4 || e[13] < -5000) continue;
    out.push({ x: e[12], y: e[13], z: e[14] });
  }
  return out;
}

test('Farmland keeps immediate roadside corridor active while clearing field interiors of random trees, shrubs, flowers, and rocks', async () => {
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const spline = new CourseSpline3D(roubaix);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  const cellSizeM = 20;
  const cellMasks = new Map<number, number>();
  const frame = createRoadFrame3D();
  for (let d = -80; d <= 5200; d += 40) {
    spline.sampleRoadFrame(d, 0, frame);
    const gx0 = Math.floor(frame.position.x / cellSizeM);
    const gz0 = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -20; dz <= 20; dz++) {
      for (let dx = -20; dx <= 20; dx++) {
        cellMasks.set(packMaskCell(gx0 + dx, gz0 + dz), MASK_FARMLAND);
      }
    }
  }
  const farmlandOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    roubaix,
    spline,
    terrain
  );

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, farmlandOsm, roubaix, 'northern-classics', 'gamecube', 1);
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, farmlandOsm, roubaix, 'northern-classics', 'gamecube');
  clutter.update(1200, 0);
  clutter.update(2400, 0);

  let corridorGrassAndBushes = 0;
  let corridorPolesOrFences = 0;
  let interiorNonBoundaryTrees = 0;
  let interiorShrubs = 0;
  let interiorGrassOrFlowers = 0;
  let interiorRocks = 0;

  clutter.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    const name = obj.name;
    if (name.endsWith('-trunks')) return;
    const pts = extractActiveInstancePositions(obj);
    for (const p of pts) {
      const hit = spline.queryNearestRoad(p.x, p.z);
      const distRoad = hit ? hit.distToCenterM : Infinity;
      const inFarm = farmlandOsm.isFarmlandAt(p.x, p.z);
      const onBoundary = farmlandOsm.isFarmlandBoundaryAt(p.x, p.z);
      if (distRoad <= FARMLAND_ROADSIDE_CORRIDOR_MAX_M) {
        if (name === 'clutter-grass' || name === 'clutter-bushes') corridorGrassAndBushes++;
        if (name === 'clutter-poles' || name === 'clutter-fences') corridorPolesOrFences++;
      } else if (inFarm && !onBoundary && distRoad > FARMLAND_ROADSIDE_CORRIDOR_MAX_M + 1.0) {
        if (name.includes('tree')) interiorNonBoundaryTrees++;
        if (name === 'clutter-bushes' || name === 'clutter-desert-scrub') interiorShrubs++;
        if (name === 'clutter-grass' || name === 'clutter-wildflowers') interiorGrassOrFlowers++;
        if (name.includes('rock') || name.includes('outcrop')) interiorRocks++;
      }
    }
  });

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh) || !obj.name.includes('tree:') || !obj.name.endsWith(':foliage')) return;
    const pts = extractActiveInstancePositions(obj);
    for (const p of pts) {
      const hit = spline.queryNearestRoad(p.x, p.z);
      const distRoad = hit ? hit.distToCenterM : Infinity;
      if (
        farmlandOsm.isFarmlandAt(p.x, p.z) &&
        !farmlandOsm.isFarmlandBoundaryAt(p.x, p.z) &&
        distRoad > FARMLAND_ROADSIDE_CORRIDOR_MAX_M + 1.0
      ) {
        interiorNonBoundaryTrees++;
      }
    }
  });

  assert.ok(
    corridorGrassAndBushes >= 20,
    `Farmland roadside corridor (<= ${FARMLAND_ROADSIDE_CORRIDOR_MAX_M}m) should keep dense grass & hedgerows, got ${corridorGrassAndBushes}`
  );
  assert.ok(
    corridorPolesOrFences >= 1,
    `Farmland roadside corridor should keep poles/fences active, got ${corridorPolesOrFences}`
  );
  assert.equal(interiorNonBoundaryTrees, 0, 'Farmland interior must contain 0 non-boundary trees');
  assert.equal(interiorShrubs, 0, 'Farmland interior must contain 0 stray shrubs');
  assert.equal(interiorGrassOrFlowers, 0, 'Farmland interior must contain 0 stray grass/flowers');
  assert.equal(interiorRocks, 0, 'Farmland interior must contain 0 stray rocks/outcrops');

  clutter.dispose();
  scenery.dispose();
  terrain.dispose();
});

test('Sparse agricultural hero props (barns, silos, tractors) respect geometry/placement rules and hide on Low quality preset', async () => {
  const tractorGeom = createFarmTractorGeometry();
  const posAttr = tractorGeom.getAttribute('position') as THREE.BufferAttribute;
  const colAttr = tractorGeom.getAttribute('color') as THREE.BufferAttribute;
  const tintAttr = tractorGeom.getAttribute('aTintMask') as THREE.BufferAttribute;
  assert.ok(posAttr && posAttr.count > 20, 'createFarmTractorGeometry must have valid position geometry');
  assert.ok(colAttr && colAttr.count === posAttr.count, 'Tractor geometry must include vertex colors');
  assert.ok(tintAttr && tintAttr.count === posAttr.count, 'Tractor geometry must include aTintMask attribute');
  let maxRearY = 0;
  let maxFrontY = 0;
  let hasTinted = false;
  let hasUntinted = false;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    const y = posAttr.getY(i);
    const tint = tintAttr.getX(i);
    if (Math.abs(x) >= 0.58 && tint === 0) {
      if (z < -0.35 && y > maxRearY) maxRearY = y;
      if (z > 0.35 && y > maxFrontY) maxFrontY = y;
    }
    if (tint > 0.5) hasTinted = true;
    else hasUntinted = true;
  }
  assert.ok(hasTinted && hasUntinted, 'Tractor aTintMask should separate paintable chassis from dark wheels/glass');
  assert.ok(maxRearY > maxFrontY * 1.3, `Rear tractor wheels (${maxRearY.toFixed(2)}) must read oversized vs front (${maxFrontY.toFixed(2)})`);
  tractorGeom.dispose();

  const siloGeom = createFarmSiloGeometry();
  siloGeom.computeBoundingBox();
  assert.ok(siloGeom.getAttribute('position').count > 20);
  assert.ok((siloGeom.boundingBox?.min.y ?? 0) <= -1.0, 'Farm silo should include extended foundation skirt (<= -1.0m)');
  assert.ok((siloGeom.boundingBox?.max.y ?? 0) >= 7.0, 'Farm silo dome should stand tall (>= 7.0m)');
  siloGeom.dispose();

  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const spline = new CourseSpline3D(roubaix);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  const cellSizeM = 20;
  const cellMasks = new Map<number, number>();
  const frame = createRoadFrame3D();
  for (let d = -80; d <= 6200; d += 40) {
    spline.sampleRoadFrame(d, 0, frame);
    const gx0 = Math.floor(frame.position.x / cellSizeM);
    const gz0 = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -20; dz <= 20; dz++) {
      for (let dx = -20; dx <= 20; dx++) {
        cellMasks.set(packMaskCell(gx0 + dx, gz0 + dz), MASK_FARMLAND);
      }
    }
  }
  const farmlandOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    roubaix,
    spline,
    terrain
  );

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, farmlandOsm, roubaix, 'northern-classics', 'gamecube', 1);

  let barnCount = 0;
  let siloCount = 0;
  let tractorCount = 0;
  const farmHeroGroups: THREE.Group[] = [];
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.Group && obj.name.endsWith('-farmHero')) {
      farmHeroGroups.push(obj);
    }
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes('farmHero:building:gable:wall')) barnCount += obj.count;
    if (obj.name.includes('farmHero:prop:farmSilo')) siloCount += obj.count;
    if (obj.name.includes('farmHero:prop:tractor')) {
      tractorCount += obj.count;
      const pts = extractActiveInstancePositions(obj);
      for (const p of pts) {
        const hit = spline.queryNearestRoad(p.x, p.z);
        assert.ok(!hit || hit.distToCenterM >= 22.0, 'Tractors must stay clear of road corridor');
        assert.equal(farmlandOsm.isFarmlandAt(p.x, p.z), true, 'Tractors must sit in farmland polygons');
        assert.equal(farmlandOsm.isWaterNear(p.x, p.z, 4.5), false, 'Tractors must stay clear of water');
      }
    }
  });

  assert.ok(barnCount >= 2, `Expected sparse farmland barns (>= 2), got ${barnCount}`);
  assert.ok(siloCount >= 1, `Expected at least 1 companion farm silo, got ${siloCount}`);
  assert.ok(tractorCount >= 1, `Expected sparse open-field tractors (>= 1), got ${tractorCount}`);

  scenery.setGraphicsQualityTier('low');
  assert.ok(farmHeroGroups.length > 0);
  for (const grp of farmHeroGroups) {
    assert.equal(grp.visible, false, 'Low graphics preset must hide all farmHeroGroup meshes');
  }
  scenery.setGraphicsQualityTier('full');
  const anyVisibleFull = farmHeroGroups.some((grp) => grp.visible);
  assert.equal(anyVisibleFull, true, 'Full graphics preset must restore farmHeroGroup visibility');

  scenery.dispose();
  terrain.dispose();
});

test('Bodies of water and shoreline buffer exclude scenery/clutter, bridges keep only road guardrails, and coastal <= 0.15m fallback blocks ocean props', async () => {
  const roubaix = loadCourseJson('src/courses/classic-paris-roubaix.route.json');
  const spline = new CourseSpline3D(roubaix);
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, roubaix, 'northern-classics', 'gamecube', () => false, {
    satelliteOverlayEnabled: false,
    terrainColorMode: 'vertex',
  });

  const cellSizeM = 20;
  const cellMasks = new Map<number, number>();
  const frame = createRoadFrame3D();
  // Stamp river crossing across road at 760..840m
  for (let d = 760; d <= 840; d += 15) {
    spline.sampleRoadFrame(d, 0, frame);
    const gx0 = Math.floor(frame.position.x / cellSizeM);
    const gz0 = Math.floor(frame.position.z / cellSizeM);
    for (let dz = -8; dz <= 8; dz++) {
      for (let dx = -8; dx <= 8; dx++) {
        cellMasks.set(packMaskCell(gx0 + dx, gz0 + dz), MASK_WATER);
      }
    }
  }
  // Stamp roadside lake/canal pond beside road at 1200..1500m (lateral +20m..+120m)
  for (let d = 1200; d <= 1500; d += 20) {
    for (let lat = 25; lat <= 115; lat += 15) {
      spline.sampleRoadFrame(d, lat, frame);
      const gx0 = Math.floor(frame.position.x / cellSizeM);
      const gz0 = Math.floor(frame.position.z / cellSizeM);
      cellMasks.set(packMaskCell(gx0, gz0), MASK_WATER);
    }
  }

  const waterOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    cellMasks,
    [],
    roubaix,
    spline,
    terrain
  );
  const bridges = collectBridgeAndWaterCausewaySpans(spline, waterOsm, terrain, roubaix);
  assert.ok(
    bridges.some((b) => b.startM <= 810 && b.endM >= 790),
    `Expected river crossing at 760..840m to register a bridge/causeway span (got ${JSON.stringify(bridges)})`
  );

  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, waterOsm, roubaix, 'northern-classics', 'gamecube', 1);
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, waterOsm, roubaix, 'northern-classics', 'gamecube');

  let bridgeGuardrailCount = 0;
  let bridgeRoadsideNonRailCount = 0;

  const auditActiveClutterWindow = (countRiverBridge: boolean) => {
    clutter.root.traverse((obj) => {
      if (!(obj instanceof THREE.InstancedMesh)) return;
      const pts = extractActiveInstancePositions(obj);
      for (const p of pts) {
        const hit = spline.queryNearestRoad(p.x, p.z);
        const d = hit ? hit.distAlongCourseM : -1;
        const inRiverBridge = d >= 775 && d <= 825 && hit && hit.distToCenterM < 18;
        if (obj.name === 'clutter-guardrails') {
          if (countRiverBridge && inRiverBridge) bridgeGuardrailCount++;
          continue;
        }
        assert.equal(
          waterOsm.isWaterNear(p.x, p.z, WATER_SHORELINE_BUFFER_M - 0.1),
          false,
          `Clutter layer ${obj.name} placed instance inside water or ${WATER_SHORELINE_BUFFER_M}m shoreline buffer at d=${d.toFixed(1)}`
        );
        if (inRiverBridge) bridgeRoadsideNonRailCount++;
      }
    });
  };

  clutter.update(800, 0);
  auditActiveClutterWindow(true);

  clutter.update(1300, 0);
  auditActiveClutterWindow(false);

  scenery.root.traverse((obj) => {
    if (!(obj instanceof THREE.InstancedMesh)) return;
    if (obj.name.includes('prop:barrier')) return;
    const pts = extractActiveInstancePositions(obj);
    for (const p of pts) {
      assert.equal(
        waterOsm.isWaterNear(p.x, p.z, WATER_SHORELINE_BUFFER_M - 0.1),
        false,
        `Scenery ${obj.name} placed instance inside water or ${WATER_SHORELINE_BUFFER_M}m shoreline buffer`
      );
      const hit = spline.queryNearestRoad(p.x, p.z);
      const d = hit ? hit.distAlongCourseM : -1;
      if (d >= 775 && d <= 825 && hit && hit.distToCenterM < 18) {
        bridgeRoadsideNonRailCount++;
      }
    }
  });

  assert.ok(
    bridgeGuardrailCount >= 2,
    `Road bridge over water must keep road-attached guardrails active, got ${bridgeGuardrailCount}`
  );
  assert.equal(
    bridgeRoadsideNonRailCount,
    0,
    'Bridge over water must disable roadside vegetation, poles, fences, and spectators'
  );

  // Coastal <= 0.15m elevation fallback check: when hasCoastalWater is true and base elevation puts terrain <= 0m,
  // coastal ocean protection suppresses assets without needing a water polygon mask at that coordinate
  const coastalOsm = createMaskBackedDataset(
    'openfreemap',
    1,
    14,
    cellSizeM,
    new Map<number, number>(),
    [],
    roubaix,
    spline,
    terrain
  );
  (coastalOsm as { hasCoastalWater: boolean }).hasCoastalWater = true;
  (spline as { baseElevationM: number }).baseElevationM = -50;
  const coastScenery = new SceneryInstancer3D();
  const coastStats = coastScenery.buildForCourse(
    spline,
    terrain,
    coastalOsm,
    roubaix,
    'northern-classics',
    'gamecube',
    1
  );
  assert.equal(coastStats.trees, 0, 'Coastal <= 0m elevation fallback must block ocean trees');
  assert.equal(coastStats.buildings, 0, 'Coastal <= 0m elevation fallback must block ocean buildings');
  const coastClutter = new RoadsideClutter3D();
  coastClutter.configureForCourse(spline, terrain, coastalOsm, roubaix, 'northern-classics', 'gamecube');
  coastClutter.update(1000, 0);
  const coastClutterStats = coastClutter.getActiveStats();
  assert.equal(coastClutterStats.trees, 0, 'Coastal <= 0m fallback must suppress ocean clutter trees');
  assert.equal(coastClutterStats.bushes, 0, 'Coastal <= 0m fallback must suppress ocean bushes');
  assert.equal(coastClutterStats.rocks, 0, 'Coastal <= 0m fallback must suppress ocean rocks');

  coastClutter.dispose();
  coastScenery.dispose();
  clutter.dispose();
  scenery.dispose();
  terrain.dispose();
});

