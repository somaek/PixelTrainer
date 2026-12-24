/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import {
  computePresetPixelRatio,
  getGraphicsPresetConfig,
  GRAPHICS_PRESET_STORAGE_KEY,
  GRAPHICS_PRESET_TIERS_ORDERED,
  GRAPHICS_PRESETS,
  loadGraphicsPresetPreference,
  loadWorldEngineV2Preference,
  normalizeGraphicsPresetTier,
  parseWorldEngineV2QueryOverride,
  saveGraphicsPresetPreference,
  saveWorldEngineV2Preference,
  WORLD_ENGINE_V2_STORAGE_KEY,
} from './graphicsPresets.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import { buildCourseRoadMeshes } from './roadMeshBuilder.ts';
import { createFallbackOsmSceneryDataset } from './osmLandcover3d.ts';
import { Terrain3D } from './terrainMeshBuilder.ts';
import { SceneryInstancer3D } from './sceneryInstancer3d.ts';
import { RoadsideClutter3D } from './roadsideClutter3d.ts';
import { SkySystem3D } from './skySystem3d.ts';
import { PelotonRenderer3D } from './pelotonRenderer3d.ts';
import { PaceCarRenderer3D } from './paceCar3d.ts';
import { JerseyBackAtlas3D } from './jerseyBackAtlas3d.ts';
import { getManualWeatherStateReadonly } from './weatherService3d.ts';

function buildStraightTestCourse(id = 'quality-test-course', km = 4.0): CourseRoute {
  const stepM = 200;
  const pts: Array<{ lat: number; lon: number; ele: number; distKm: number }> = [];
  const totalM = km * 1000;
  const degPerM = 1 / 111320;
  for (let d = 0; d <= totalM; d += stepM) {
    pts.push({
      lat: 45.0 + d * degPerM,
      lon: 6.0,
      ele: 250 + Math.sin(d * 0.002) * 15,
      distKm: d / 1000,
    });
  }
  return {
    id,
    name: 'Quality Test Stage',
    totalDistanceKm: km,
    totalAscentMeters: 60,
    sectors: [{ startKm: 0, endKm: km, type: 'tarmac' }],
    banners: [
      { distanceKm: 1.0, type: 'sprint', name: 'Sprint 1' },
      { distanceKm: 2.0, type: 'kom', name: 'KOM 1' },
      { distanceKm: 3.0, type: 'sprint', name: 'Sprint 2' },
    ],
    theme: 'french-countryside',
    elevationPoints: pts,
  } as unknown as CourseRoute;
}

function buildForkTestCourse(): CourseRoute {
  const degPerM = 1 / 111320;
  const pts: Array<{ lat: number; lon: number; ele: number; distKm: number }> = [];
  const coords: Array<[number, number]> = [
    [0, 0],
    [0, 400],
    [0, 800],
    [0, 1200],
    [400, 1600],
    [400, 1200],
    [0, 800],
    [-400, 1200],
    [-400, 1600],
  ];
  let accumM = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      accumM += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
    }
    pts.push({
      lat: 45.0 + coords[i][1] * degPerM,
      lon: 6.0 + coords[i][0] * degPerM,
      ele: 200,
      distKm: accumM / 1000,
    });
  }
  return {
    id: 'fork-instancing-test',
    name: 'Fork Instancing Test',
    totalDistanceKm: accumM / 1000,
    totalAscentMeters: 0,
    sectors: [{ startKm: 0, endKm: accumM / 1000, type: 'tarmac' }],
    banners: [],
    theme: 'french-countryside',
    elevationPoints: pts,
  } as unknown as CourseRoute;
}

test('graphicsPresets defines high, medium, and low tiers with DPR caps, shadows, scenery draw distances, and legacy migration', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  // Defaults to high when unset or invalid
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'high');
  backing.set(GRAPHICS_PRESET_STORAGE_KEY, 'invalid-tier');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'high');

  // Migrates legacy storage key & legacy 'full' tier transparently
  backing.clear();
  backing.set('velopixel_graphics_quality_v1', 'medium');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'medium');
  backing.set('velopixel_graphics_quality_v1', 'full');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'high');

  // Persists explicit user choice
  saveGraphicsPresetPreference('medium', mockStorage);
  assert.equal(backing.get(GRAPHICS_PRESET_STORAGE_KEY), 'medium');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'medium');

  saveGraphicsPresetPreference('low', mockStorage);
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'low');

  saveGraphicsPresetPreference('ultra', mockStorage);
  assert.equal(backing.get(GRAPHICS_PRESET_STORAGE_KEY), 'ultra');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'ultra');

  // Normalizes legacy 'full' tier to 'high' and preserves 'ultra'
  assert.equal(normalizeGraphicsPresetTier('full'), 'high');
  assert.equal(normalizeGraphicsPresetTier('medium'), 'medium');
  assert.equal(normalizeGraphicsPresetTier('low'), 'low');
  assert.equal(normalizeGraphicsPresetTier('ultra'), 'ultra');

  // DPR caps: min(devicePixelRatio, preset.maxPixelRatio)
  assert.equal(computePresetPixelRatio('ultra', 2.0), 1.5);
  assert.equal(computePresetPixelRatio('high', 2.0), 1.5);
  assert.equal(computePresetPixelRatio('high', 1.0), 1.0);
  assert.equal(computePresetPixelRatio('medium', 2.0), 1.25);
  assert.equal(computePresetPixelRatio('low', 2.0), 1.0);

  // Unified Low / Med / High / Ultra contracts
  assert.equal(GRAPHICS_PRESETS.ultra.shadowsEnabled, true);
  assert.equal(GRAPHICS_PRESETS.ultra.shadowMapSize, 2048);
  assert.ok(GRAPHICS_PRESETS.ultra.shadowFrustumHalfExtentM > GRAPHICS_PRESETS.high.shadowFrustumHalfExtentM);
  assert.ok(GRAPHICS_PRESETS.ultra.maxVisibleNameTags >= 28 && GRAPHICS_PRESETS.ultra.maxVisibleNameTags <= 32);
  assert.ok(
    GRAPHICS_PRESETS.ultra.sceneryDrawDistanceM >= GRAPHICS_PRESETS.high.sceneryDrawDistanceM * 1.6 &&
      GRAPHICS_PRESETS.ultra.sceneryDrawDistanceM <= GRAPHICS_PRESETS.high.sceneryDrawDistanceM * 2.0
  );
  assert.equal(GRAPHICS_PRESETS.ultra.grassFadeStartM, 100);
  assert.equal(GRAPHICS_PRESETS.ultra.grassFadeEndM, 145);
  assert.equal(GRAPHICS_PRESETS.ultra.grassFadeJitterM, 12);
  assert.equal(GRAPHICS_PRESETS.ultra.treeFadeStartM, 310);
  assert.equal(GRAPHICS_PRESETS.ultra.treeFadeEndM, 430);
  assert.equal(GRAPHICS_PRESETS.ultra.treeFadeJitterM, 35);
  assert.equal(GRAPHICS_PRESETS.ultra.treeHeroLodDistM, 500);
  assert.ok(GRAPHICS_PRESETS.ultra.extraSatLookaheadChunks >= 2 && GRAPHICS_PRESETS.ultra.extraSatLookaheadChunks <= 3);
  assert.equal(GRAPHICS_PRESETS.ultra.antialias, true);
  assert.equal(GRAPHICS_PRESETS.ultra.cloudQuality, 'full');
  assert.equal(GRAPHICS_PRESETS.ultra.riderIkUpdateStride, 1);
  assert.equal(GRAPHICS_PRESETS.ultra.riderDistantIkStride, 1);
  assert.ok(GRAPHICS_PRESETS.ultra.riderFullAnimDistM >= GRAPHICS_PRESETS.high.riderFullAnimDistM);
  assert.ok(GRAPHICS_PRESETS.ultra.riderMidAnimDistM >= GRAPHICS_PRESETS.high.riderMidAnimDistM);

  assert.equal(GRAPHICS_PRESETS.high.shadowsEnabled, true);
  assert.equal(GRAPHICS_PRESETS.high.shadowMapSize, 1024);
  assert.equal(GRAPHICS_PRESETS.high.maxVisibleNameTags, 24);
  assert.equal(GRAPHICS_PRESETS.high.sceneryDrawDistanceM, 5200);
  assert.equal(GRAPHICS_PRESETS.high.antialias, true);
  assert.equal(GRAPHICS_PRESETS.high.cloudQuality, 'full');

  assert.equal(GRAPHICS_PRESETS.medium.shadowsEnabled, true);
  assert.equal(GRAPHICS_PRESETS.medium.shadowMapSize, 512);
  assert.equal(GRAPHICS_PRESETS.medium.maxVisibleNameTags, 14);
  assert.equal(GRAPHICS_PRESETS.medium.cloudQuality, 'simplified');
  assert.equal(
    Math.round((GRAPHICS_PRESETS.medium.sceneryDrawDistanceM / GRAPHICS_PRESETS.high.sceneryDrawDistanceM) * 100),
    70
  );

  assert.equal(GRAPHICS_PRESETS.low.shadowsEnabled, false);
  assert.equal(GRAPHICS_PRESETS.low.shadowMapSize, 0);
  assert.equal(GRAPHICS_PRESETS.low.maxVisibleNameTags, 8);
  assert.equal(GRAPHICS_PRESETS.low.antialias, false);
  assert.equal(GRAPHICS_PRESETS.low.cloudQuality, 'flat');
  assert.equal(
    Math.round((GRAPHICS_PRESETS.low.sceneryDrawDistanceM / GRAPHICS_PRESETS.high.sceneryDrawDistanceM) * 100),
    45
  );

  assert.ok(GRAPHICS_PRESETS.ultra.fogDensityScale < GRAPHICS_PRESETS.high.fogDensityScale);
  assert.equal(GRAPHICS_PRESETS.ultra.fogDensityScale, 0.58);
  assert.equal(GRAPHICS_PRESETS.high.fogDensityScale, 1.0);
  assert.ok(GRAPHICS_PRESETS.medium.fogDensityScale > GRAPHICS_PRESETS.high.fogDensityScale);
  assert.ok(GRAPHICS_PRESETS.low.fogDensityScale > GRAPHICS_PRESETS.medium.fogDensityScale);

  assert.equal(getGraphicsPresetConfig('ultra').tier, 'ultra');
  assert.equal(getGraphicsPresetConfig('high').tier, 'high');
  assert.equal(getGraphicsPresetConfig('medium').tier, 'medium');
  assert.equal(getGraphicsPresetConfig('low').tier, 'low');
});

test('Phase 1: road arches, chunks, intersections, and peloton/pace-car use batching, shared mats, receive/castShadow, and behind-camera culling', () => {
  const course = buildStraightTestCourse('p1-road-opt', 4.0);
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, 'french-countryside');

  const roadChunk = built.root.getObjectByName('road-ribbon-chunk-0') as THREE.Mesh;
  assert.ok(roadChunk, 'road-ribbon-chunk-0 exists');
  assert.equal(roadChunk.receiveShadow, true);

  const sprintArches = built.root.children
    .find((c) => c.name === 'course-arches')
    ?.children.filter((c) => c.name === 'arch-sprint');
  assert.ok(sprintArches && sprintArches.length >= 2, 'at least 2 sprint arches built');
  const firstGantry = sprintArches![0].children[0];
  const secondGantry = sprintArches![1].children[0];
  assert.equal(firstGantry.children.length, 3);
  const mat1 = (firstGantry.children[0] as THREE.Mesh).material;
  const mat2 = (secondGantry.children[0] as THREE.Mesh).material;
  assert.equal(mat1, mat2, 'identical sprint arches share pillar material');

  const startFrame = createRoadFrame3D();
  spline.sampleRoadFrame(0, 0, startFrame);
  const fwdX = startFrame.tangent.x;
  const fwdZ = startFrame.tangent.z;
  const farFrame = createRoadFrame3D();
  spline.sampleRoadFrame(3500, 0, farFrame);
  built.updateVisibility(
    new THREE.Vector3(farFrame.position.x, farFrame.position.y + 4, farFrame.position.z),
    3500,
    3500,
    fwdX,
    fwdZ
  );
  assert.equal(roadChunk.visible, false, 'chunk strictly behind camera direction should be culled');

  built.updateVisibility(
    new THREE.Vector3(farFrame.position.x, farFrame.position.y + 4, farFrame.position.z),
    3500,
    3500,
    -fwdX,
    -fwdZ
  );
  assert.equal(roadChunk.visible, true, 'chunk in front of reversed camera becomes visible');
  built.dispose();

  const forkCourse = buildForkTestCourse();
  const forkSpline = new CourseSpline3D(forkCourse);
  const forkBuilt = buildCourseRoadMeshes(forkSpline, forkCourse, 'french-countryside');
  if (forkBuilt.junctionCount > 0) {
    let instancedBarrierMeshes = 0;
    forkBuilt.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.name.includes('barrier-frames')) {
        instancedBarrierMeshes++;
      }
    });
    assert.ok(instancedBarrierMeshes >= 1, 'junction barriers are batched into InstancedMeshes');
  }
  forkBuilt.dispose();

  const peloton = new PelotonRenderer3D();
  const bikeMesh = peloton.root.getObjectByName('peloton-bike-frames') as THREE.InstancedMesh;
  const shadowDisc = peloton.root.getObjectByName('peloton-shadows') as THREE.InstancedMesh;
  assert.equal(bikeMesh.castShadow, false);
  assert.equal(shadowDisc.castShadow, false);
  peloton.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      assert.equal(obj.castShadow, false, `${obj.name} should not cast expensive shadow-map shadows`);
    }
  });
  peloton.dispose();

  const paceCar = new PaceCarRenderer3D();
  const paceBody = paceCar.root.getObjectByName('pace-car-body') as THREE.Mesh;
  const paceShadow = paceCar.root.getObjectByName('pace-car-shadow') as THREE.Mesh;
  assert.equal(paceBody.castShadow, true);
  assert.equal(paceShadow.castShadow, false);
  paceCar.dispose();
});

test('Phase 2: SkySystem, SceneryInstancer, RoadsideClutter, Terrain3D, and Peloton scale across High / Medium / Low', async () => {
  const sky = new SkySystem3D();
  const skyMesh = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  const skyMat = skyMesh.material as THREE.ShaderMaterial;
  sky.setCloudQuality('full');
  assert.equal(skyMat.uniforms.uCloudDetailLevel.value, 2.0);
  sky.setCloudQuality('simplified');
  assert.equal(skyMat.uniforms.uCloudDetailLevel.value, 1.0);
  sky.setCloudQuality('flat');
  assert.equal(skyMat.uniforms.uCloudDetailLevel.value, 0.0);
  sky.dispose();

  const course = buildStraightTestCourse('p2-scaling', 3.0);
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  terrain.setGraphicsPreset('high');
  const builtOk = await terrain.buildForCourse(spline, course, 'french-countryside');
  assert.equal(builtOk, true);

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'french-countryside', 4);

  const highCounts = scenery.getTotalLiveCounts();
  let highActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      highActiveInstances += obj.count;
    }
  });
  assert.ok(highCounts.trees > 0 && highActiveInstances > 0, 'scenery builds trees on High');

  scenery.setGraphicsPreset('medium');
  let medActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      medActiveInstances += obj.count;
    }
  });
  assert.ok(
    medActiveInstances < highActiveInstances && medActiveInstances >= highActiveInstances * 0.4,
    `medium instances (${medActiveInstances}) should be ~55% of high (${highActiveInstances})`
  );

  scenery.setGraphicsPreset('low');
  let lowActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      lowActiveInstances += obj.count;
    }
  });
  assert.ok(
    lowActiveInstances < medActiveInstances && lowActiveInstances <= highActiveInstances * 0.35,
    `low instances (${lowActiveInstances}) should be <= 35% of high (${highActiveInstances})`
  );

  const cam2800 = createRoadFrame3D();
  spline.sampleRoadFrame(2800, 0, cam2800);
  scenery.update(
    new THREE.Vector3(cam2800.position.x, cam2800.position.y + 4, cam2800.position.z),
    10,
    0.016,
    2800,
    5000,
    2800,
    cam2800.tangent.x,
    cam2800.tangent.z
  );
  const seg0 = scenery.root.getObjectByName('scenery-seg-0');
  assert.equal(seg0?.visible, false, 'scenery segment strictly behind camera should be hidden');
  scenery.dispose();

  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'french-countryside');
  clutter.setGraphicsPreset('high');
  clutter.update(400, 1.0);
  const clutterHigh = clutter.getActiveStats();

  clutter.setGraphicsPreset('medium');
  clutter.update(400, 1.0);
  const clutterMed = clutter.getActiveStats();

  clutter.setGraphicsPreset('low');
  clutter.update(400, 1.0);
  const clutterLow = clutter.getActiveStats();

  assert.ok(
    clutterMed.grass < clutterHigh.grass && clutterLow.grass < clutterMed.grass,
    `grass should thin across tiers (high=${clutterHigh.grass}, med=${clutterMed.grass}, low=${clutterLow.grass})`
  );
  assert.equal(clutterLow.flowers, 0, 'wildflowers suppressed on Low preset');
  clutter.dispose();

  terrain.setGraphicsPreset('low');
  assert.equal(terrain.getGraphicsPreset(), 'low');
  terrain.dispose();

  const peloton = new PelotonRenderer3D();
  peloton.setGraphicsPreset('low');
  const shadowMesh = peloton.root.getObjectByName('peloton-shadows') as THREE.InstancedMesh;
  assert.equal((shadowMesh.material as THREE.MeshBasicMaterial).opacity, 1.0);

  const riders: RiderState[] = [
    {
      id: 'focus',
      name: 'Focus',
      team: 'Team A',
      distance: 100,
      lane3dM: 0,
      speed: 12,
      power: 320,
      criticalPower: 320,
      cadence: 90,
      isPlayer: true,
    } as RiderState,
    {
      id: 'distant',
      name: 'Distant',
      team: 'Team B',
      distance: 170,
      lane3dM: 0,
      speed: 12,
      power: 320,
      criticalPower: 320,
      cadence: 90,
      isPlayer: false,
    } as RiderState,
  ];
  const frame0 = createRoadFrame3D();
  spline.sampleRoadFrame(94, 0, frame0);
  const camInfo = {
    posX: frame0.position.x,
    posY: frame0.position.y + 2.5,
    posZ: frame0.position.z,
    fwdX: frame0.tangent.x,
    fwdY: frame0.tangent.y,
    fwdZ: frame0.tangent.z,
    mode: 'chase' as const,
    active: true,
  };
  peloton.update(riders, spline, 'focus', 0.016, false, null, course.totalDistanceKm * 1000, [], undefined, course, camInfo);
  const focusSpinBefore = peloton.getRiderVisualState('focus')!.wheelSpinAngle;
  const distSpinBefore = peloton.getRiderVisualState('distant')!.wheelSpinAngle;

  peloton.update(riders, spline, 'focus', 0.03, false, null, course.totalDistanceKm * 1000, [], undefined, course, camInfo);
  const focusSpinAfter = peloton.getRiderVisualState('focus')!.wheelSpinAngle;
  const distSpinAfter = peloton.getRiderVisualState('distant')!.wheelSpinAngle;

  assert.notEqual(focusSpinAfter, focusSpinBefore, 'focus rider wheels still spin on Low');
  assert.equal(distSpinAfter, distSpinBefore, 'distant rider (>40m) skips wheel-spin update on Low');
  assert.equal(shadowMesh.count, 2, 'peloton-shadows renders instanced blob shadows for visible riders');
  peloton.dispose();
});

test('Phase 3: Scenery frustum/distance culling, empty clutter hiding, and zero-alloc caches', async () => {
  const course = buildStraightTestCourse('p3-cull-course', 4.0);
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  terrain.setGraphicsPreset('high');
  await terrain.buildForCourse(spline, course, 'french-countryside');

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'french-countryside', 4);

  const camFrame = createRoadFrame3D();
  spline.sampleRoadFrame(400, 0, camFrame);
  const camPos = new THREE.Vector3(camFrame.position.x, camFrame.position.y + 4, camFrame.position.z);
  scenery.update(
    camPos,
    5,
    0.016,
    400,
    8000,
    400,
    camFrame.tangent.x,
    camFrame.tangent.z,
    650
  );
  const seg3 = scenery.root.getObjectByName('scenery-seg-3');
  if (seg3) {
    assert.equal(seg3.visible, false, 'scenery segment beyond strict sceneryDrawDistanceM must be culled');
  }

  const reversedCam = new THREE.PerspectiveCamera(55, 16 / 9, 0.5, 5000);
  reversedCam.position.copy(camPos);
  reversedCam.lookAt(
    camPos.x - camFrame.tangent.x * 50,
    camPos.y,
    camPos.z - camFrame.tangent.z * 50
  );
  reversedCam.updateMatrixWorld();
  const projScreen = new THREE.Matrix4().multiplyMatrices(
    reversedCam.projectionMatrix,
    reversedCam.matrixWorldInverse
  );
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreen);

  scenery.update(
    camPos,
    5,
    0.016,
    400,
    8000,
    400,
    camFrame.tangent.x,
    camFrame.tangent.z,
    2400,
    frustum
  );
  const seg1 = scenery.root.getObjectByName('scenery-seg-1');
  if (seg1) {
    assert.equal(seg1.visible, false, 'segment outside camera frustum must be culled');
  }
  scenery.dispose();

  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'french-countryside');
  clutter.setGraphicsPreset('low');
  clutter.update(400, 1.0, 1100, camPos, frustum);
  const flowersMesh = clutter.root.getObjectByName('clutter-wildflowers') as THREE.InstancedMesh;
  const desertMesh = clutter.root.getObjectByName('clutter-desert-scrub') as THREE.InstancedMesh;
  assert.equal(flowersMesh.visible, false, 'suppressed wildflowers layer has visible=false');
  assert.equal(desertMesh.visible, false, 'unused biome desert-scrub layer has visible=false');
  clutter.dispose();
  terrain.dispose();

  assert.strictEqual(
    getManualWeatherStateReadonly('clear'),
    getManualWeatherStateReadonly('clear')
  );

  const atlas = new JerseyBackAtlas3D();
  const r1 = { id: 'a', bib: 11, name: 'Rider A', team: 'Team A', activeJersey: undefined } as unknown as RiderState;
  const r2 = { id: 'b', bib: 22, name: 'Rider B', team: 'Team B', activeJersey: 'yellow' } as unknown as RiderState;
  atlas.syncRoster([r1, r2]);
  const uv1Before = atlas.getTileOffset('a');
  const uv2Before = atlas.getTileOffset('b');
  atlas.syncRoster([r1, r2]);
  assert.deepEqual(atlas.getTileOffset('a'), uv1Before);
  assert.deepEqual(atlas.getTileOffset('b'), uv2Before);
  atlas.syncRoster([r2, r1]);
  assert.notDeepEqual(atlas.getTileOffset('a'), uv1Before);
  atlas.dispose();
});

test('distanceFadeShader preserves Early-Z, chains existing hooks, uses portable Bayer4, and enforces +35m cull margin', async () => {
  const {
    applyDistanceFade,
    createDistanceFadeUniforms,
    getChunkCullDistance,
    PORTABLE_BAYER4_GLSL,
  } = await import('./distanceFadeShader.ts');

  assert.ok(!PORTABLE_BAYER4_GLSL.includes('['), 'Bayer 4x4 shader must not use dynamic array indexing');
  assert.ok(PORTABLE_BAYER4_GLSL.includes('mod(floor(fragXY), 4.0)'));

  for (const tier of GRAPHICS_PRESET_TIERS_ORDERED) {
    const cfg = GRAPHICS_PRESETS[tier];
    assert.ok(cfg.grassFadeEndM > cfg.grassFadeStartM);
    assert.ok(cfg.treeFadeEndM > cfg.treeFadeStartM);
    assert.ok(
      cfg.treeHeroLodDistM >= getChunkCullDistance(cfg.treeFadeEndM, cfg.treeFadeJitterM, 35),
      `${tier} treeHeroLodDistM must cover treeFadeEndM + treeFadeJitterM + 35m`
    );
  }

  const growUniforms = createDistanceFadeUniforms(65, 105, 10, 0);
  const growMat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true });
  let prevHookCalled = false;
  growMat.onBeforeCompile = (shader) => {
    prevHookCalled = true;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n// prev-hook-marker'
    );
  };
  growMat.customProgramCacheKey = () => 'base-wind';
  applyDistanceFade(growMat, { mode: 'grow', uniforms: growUniforms, cacheKey: 'test-grow' });
  assert.equal(growMat.transparent, false, 'applyDistanceFade must keep transparent: false');
  assert.ok(growMat.customProgramCacheKey().includes('base-wind'));
  assert.ok(growMat.customProgramCacheKey().includes('df-grow'));

  const fakeGrowShader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: '#include <begin_vertex>\n#include <project_vertex>',
    fragmentShader: '#include <clipping_planes_fragment>\n#include <fog_fragment>',
  };
  growMat.onBeforeCompile(fakeGrowShader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  assert.equal(prevHookCalled, true, 'existing onBeforeCompile hook must be chained');
  assert.ok(fakeGrowShader.vertexShader.includes('// prev-hook-marker'));
  assert.ok(fakeGrowShader.vertexShader.includes('cameraPosition'));
  assert.ok(fakeGrowShader.vertexShader.includes('transformed.y *= _dfGrow;'));
  assert.ok(fakeGrowShader.vertexShader.includes('transformed.xz *= mix(0.35, 1.0, _dfGrow);'));
  assert.equal(fakeGrowShader.uniforms.uFadeStart, growUniforms.uFadeStart);
  assert.equal(fakeGrowShader.uniforms.uFadeEnd, growUniforms.uFadeEnd);
  assert.equal(fakeGrowShader.uniforms.uJitterM, growUniforms.uJitterM);

  const ditherUniforms = createDistanceFadeUniforms(210, 295, 28, 0.55);
  const ditherMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  applyDistanceFade(ditherMat, { mode: 'dither', uniforms: ditherUniforms, cacheKey: 'test-dither' });
  const fakeDitherShader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: '#include <begin_vertex>\n#include <project_vertex>',
    fragmentShader: '#include <clipping_planes_fragment>\n#include <alphatest_fragment>\n#include <fog_fragment>',
  };
  ditherMat.onBeforeCompile(fakeDitherShader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  assert.equal(ditherMat.transparent, false);
  assert.ok(fakeDitherShader.vertexShader.includes('vFadeFactor'));
  assert.ok(fakeDitherShader.fragmentShader.includes('dfBayer4x4(gl_FragCoord.xy)'));
  assert.ok(fakeDitherShader.fragmentShader.includes('if (vFadeFactor <= 0.001) discard;'));
  assert.ok(fakeDitherShader.fragmentShader.includes('#include <fog_fragment>'));
  assert.ok(
    fakeDitherShader.fragmentShader.indexOf('dfBayer4x4') <
      fakeDitherShader.fragmentShader.indexOf('#include <alphatest_fragment>'),
    'Bayer discard must execute at clipping_planes_fragment before lighting/map work'
  );
  ditherUniforms.uFadeEnd.value = 430;
  assert.equal(fakeDitherShader.uniforms.uFadeEnd.value, 430);

  growMat.dispose();
  ditherMat.dispose();
});

test('worldEngineV2 feature flag defaults false, persists, and honors ?v2=1 / ?v2=0 URL query overrides', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  assert.equal(parseWorldEngineV2QueryOverride(''), null);
  assert.equal(parseWorldEngineV2QueryOverride('?foo=bar'), null);
  assert.equal(parseWorldEngineV2QueryOverride('?v2=1'), true);
  assert.equal(parseWorldEngineV2QueryOverride('?v2=0'), false);

  // Default is false when unset
  assert.equal(loadWorldEngineV2Preference(mockStorage, ''), false);

  // Persists true/false
  saveWorldEngineV2Preference(true, mockStorage);
  assert.equal(backing.get(WORLD_ENGINE_V2_STORAGE_KEY), '1');
  assert.equal(loadWorldEngineV2Preference(mockStorage, ''), true);

  // ?v2=0 overrides saved true
  assert.equal(loadWorldEngineV2Preference(mockStorage, '?v2=0'), false);

  // ?v2=1 overrides saved false
  saveWorldEngineV2Preference(false, mockStorage);
  assert.equal(loadWorldEngineV2Preference(mockStorage, ''), false);
  assert.equal(loadWorldEngineV2Preference(mockStorage, '?v2=1'), true);
});


