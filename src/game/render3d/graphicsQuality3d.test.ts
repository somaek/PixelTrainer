/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { CourseRoute, RiderState } from '../types.ts';
import { CourseSpline3D, createRoadFrame3D } from './courseSpline3d.ts';
import {
  computeEffectivePixelRatio3D,
  getGraphicsQualityPresetConfig,
  GRAPHICS_QUALITY_STORAGE_KEY,
  resolveDefaultGraphicsQualityTier,
  saveGraphicsQualityPreference,
} from './graphicsQuality3d.ts';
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
  // Out-and-back / overlapping junction so roadJunctions detects at least 1 closed-leg fork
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

test('graphicsQuality3d resolves hardwareConcurrency defaults, persists preference, and caps DPR per tier', () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };

  // No saved value: <= 4 cores auto-selects medium, > 4 defaults to full
  assert.equal(resolveDefaultGraphicsQualityTier({ storage: mockStorage, hardwareConcurrency: 4 }), 'medium');
  assert.equal(resolveDefaultGraphicsQualityTier({ storage: mockStorage, hardwareConcurrency: 2 }), 'medium');
  assert.equal(resolveDefaultGraphicsQualityTier({ storage: mockStorage, hardwareConcurrency: 8 }), 'full');

  // Invalid saved value falls back cleanly
  backing.set(GRAPHICS_QUALITY_STORAGE_KEY, 'ultra-bogus');
  assert.equal(resolveDefaultGraphicsQualityTier({ storage: mockStorage, hardwareConcurrency: 12 }), 'full');

  // Saved value overrides hardwareConcurrency heuristic
  saveGraphicsQualityPreference('low', mockStorage);
  assert.equal(backing.get(GRAPHICS_QUALITY_STORAGE_KEY), 'low');
  assert.equal(resolveDefaultGraphicsQualityTier({ storage: mockStorage, hardwareConcurrency: 16 }), 'low');

  // Pixel-ratio capping
  assert.equal(computeEffectivePixelRatio3D('full', 3.0), 2.0);
  assert.equal(computeEffectivePixelRatio3D('medium', 1.5), 1.25);
  assert.equal(computeEffectivePixelRatio3D('medium', 2.0), 1.0);
  assert.equal(computeEffectivePixelRatio3D('low', 2.0), 1.0);
  assert.equal(computeEffectivePixelRatio3D('full', 2.0, true), 1.0);

  // Preset specs match Full / Medium / Low contracts
  assert.equal(getGraphicsQualityPresetConfig('full').antialias, true);
  assert.equal(getGraphicsQualityPresetConfig('full').shadowMapSize, 2048);
  assert.equal(getGraphicsQualityPresetConfig('medium').shadowMapSize, 1024);
  assert.equal(getGraphicsQualityPresetConfig('low').antialias, false);
  assert.equal(getGraphicsQualityPresetConfig('low').shadowsEnabled, false);
});

test('Phase 1: road arches, chunks, intersections, and peloton/pace-car use batching, shared mats, receive/castShadow, and behind-camera culling', () => {
  const course = buildStraightTestCourse('p1-road-opt', 4.0);
  const spline = new CourseSpline3D(course);
  const built = buildCourseRoadMeshes(spline, course, 'french-countryside');

  // 1. Road ribbons & markings receive shadows
  const roadChunk = built.root.getObjectByName('road-ribbon-chunk-0') as THREE.Mesh;
  assert.ok(roadChunk, 'road-ribbon-chunk-0 exists');
  assert.equal(roadChunk.receiveShadow, true);

  // 2. Arches consolidate dual pillars & dual caps and share color materials across identical banner kinds
  const sprintArches = built.root.children
    .find((c) => c.name === 'course-arches')
    ?.children.filter((c) => c.name === 'arch-sprint');
  assert.ok(sprintArches && sprintArches.length >= 2, 'at least 2 sprint arches built');
  const firstGantry = sprintArches![0].children[0];
  const secondGantry = sprintArches![1].children[0];
  // 3 child meshes per gantry (dualPillars, dualCaps, bannerBoard) instead of 5
  assert.equal(firstGantry.children.length, 3);
  const mat1 = (firstGantry.children[0] as THREE.Mesh).material;
  const mat2 = (secondGantry.children[0] as THREE.Mesh).material;
  assert.equal(mat1, mat2, 'identical sprint arches share pillar material');

  // 3. Behind-camera directional culling hides chunks behind the camera while keeping ahead chunks visible
  const startFrame = createRoadFrame3D();
  spline.sampleRoadFrame(0, 0, startFrame);
  const fwdX = startFrame.tangent.x;
  const fwdZ = startFrame.tangent.z;
  // Place camera far along the route facing forward (+tangent), chunk 0 (~0..1600m) is behind
  const farFrame = createRoadFrame3D();
  spline.sampleRoadFrame(3500, 0, farFrame);
  built.updateVisibility(
    new THREE.Vector3(farFrame.position.x, farFrame.position.y + 4, farFrame.position.z),
    3500,
    3500,
    fwdX,
    fwdZ
  );
  // Chunk 0 center (~800m) is ~2700m strictly behind camera -> culled despite 3500m spherical range!
  assert.equal(roadChunk.visible, false, 'chunk strictly behind camera direction should be culled');

  // Flip camera backward (looking back toward start) -> chunk 0 becomes visible
  built.updateVisibility(
    new THREE.Vector3(farFrame.position.x, farFrame.position.y + 4, farFrame.position.z),
    3500,
    3500,
    -fwdX,
    -fwdZ
  );
  assert.equal(roadChunk.visible, true, 'chunk in front of reversed camera becomes visible');
  built.dispose();

  // 4. Intersection barriers batch into InstancedMeshes instead of 12 meshes per barrier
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

  // 5. Peloton & PaceCar castShadow configuration (peloton uses instanced blob shadows instead of 11 shadow-map draws)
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

test('Phase 2: SkySystem, SceneryInstancer, RoadsideClutter, Terrain3D, and Peloton scale across Full / Medium / Low', async () => {
  // 1. SkySystem3D cloud detail mode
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

  // 2. Terrain, SceneryInstancer, RoadsideClutter
  const course = buildStraightTestCourse('p2-scaling', 3.0);
  const spline = new CourseSpline3D(course);
  const terrain = new Terrain3D();
  terrain.setGraphicsQualityTier('full');
  const builtOk = await terrain.buildForCourse(spline, course, 'french-countryside', 'gamecube');
  assert.equal(builtOk, true);

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'french-countryside', 'gamecube', 4);

  const fullCounts = scenery.getTotalLiveCounts();
  let fullActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      fullActiveInstances += obj.count;
    }
  });
  assert.ok(fullCounts.trees > 0 && fullActiveInstances > 0, 'scenery builds trees on Full');

  scenery.setGraphicsQualityTier('medium');
  let medActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      medActiveInstances += obj.count;
    }
  });
  assert.ok(
    medActiveInstances < fullActiveInstances && medActiveInstances >= fullActiveInstances * 0.4,
    `medium instances (${medActiveInstances}) should be ~55% of full (${fullActiveInstances})`
  );

  scenery.setGraphicsQualityTier('low');
  let lowActiveInstances = 0;
  scenery.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh) {
      lowActiveInstances += obj.count;
    }
  });
  assert.ok(
    lowActiveInstances < medActiveInstances && lowActiveInstances <= fullActiveInstances * 0.35,
    `low instances (${lowActiveInstances}) should be <= 35% of full (${fullActiveInstances})`
  );

  // Scenery directional culling: camera at 2800m facing forward hides segment 0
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

  // RoadsideClutter density scaling across tiers
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'french-countryside', 'gamecube');
  clutter.setGraphicsQualityTier('full');
  clutter.update(400, 1.0);
  const clutterFull = clutter.getActiveStats();

  clutter.setGraphicsQualityTier('medium');
  clutter.update(400, 1.0);
  const clutterMed = clutter.getActiveStats();

  clutter.setGraphicsQualityTier('low');
  clutter.update(400, 1.0);
  const clutterLow = clutter.getActiveStats();

  assert.ok(
    clutterMed.grass < clutterFull.grass && clutterLow.grass < clutterMed.grass,
    `grass should thin across tiers (full=${clutterFull.grass}, med=${clutterMed.grass}, low=${clutterLow.grass})`
  );
  assert.equal(clutterLow.flowers, 0, 'wildflowers suppressed on Low preset');
  clutter.dispose();

  // Terrain quality tier toggles near microdetail shader & draw distance
  terrain.setGraphicsQualityTier('low');
  assert.equal(terrain.getGraphicsQualityTier(), 'low');
  terrain.dispose();

  // Peloton Low tier skips distant wheel spin (>40m) while spinning focus rider wheels and keeps full contact shadow opacity
  const peloton = new PelotonRenderer3D();
  peloton.setGraphicsQualityTier('low');
  const shadowMesh = peloton.root.getObjectByName('peloton-shadows') as THREE.InstancedMesh;
  assert.equal((shadowMesh.material as THREE.MeshBasicMaterial).opacity, 1.0);

  const riders: RiderState[] = [
    {
      id: 'focus',
      name: 'Focus',
      team: 'Team A',
      distance: 100,
      laneOffset: 0,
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
      distance: 170, // 70m ahead of focus -> >40m from camera
      laneOffset: 0,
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
  terrain.setGraphicsQualityTier('full');
  await terrain.buildForCourse(spline, course, 'french-countryside', 'gamecube');

  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'french-countryside', 'gamecube', 4);

  // Strict sceneryDrawDistanceM clamping (must not render chunks >800m away even for forest meshes)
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
  const seg3 = scenery.root.getObjectByName('scenery-seg-3'); // 3000..4000m (> 650m away)
  if (seg3) {
    assert.equal(seg3.visible, false, 'scenery segment beyond strict sceneryDrawDistanceM must be culled');
  }

  // Camera frustum culling hides scenery when the camera looks strictly away (180 degrees reversed)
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
  const seg1 = scenery.root.getObjectByName('scenery-seg-1'); // 1000..2000m (ahead of rider, behind reversed frustum)
  if (seg1) {
    assert.equal(seg1.visible, false, 'segment outside camera frustum must be culled');
  }
  scenery.dispose();

  // RoadsideClutter hides empty layers so they emit zero draw calls
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'french-countryside', 'gamecube');
  clutter.setGraphicsQualityTier('low');
  clutter.update(400, 1.0, 1100, camPos, frustum);
  const flowersMesh = clutter.root.getObjectByName('clutter-wildflowers') as THREE.InstancedMesh;
  const desertMesh = clutter.root.getObjectByName('clutter-desert-scrub') as THREE.InstancedMesh;
  assert.equal(flowersMesh.visible, false, 'suppressed wildflowers layer has visible=false');
  assert.equal(desertMesh.visible, false, 'unused biome desert-scrub layer has visible=false');
  clutter.dispose();
  terrain.dispose();

  // Readonly weather lookup returns identical cached object reference without spread cloning
  assert.strictEqual(
    getManualWeatherStateReadonly('clear'),
    getManualWeatherStateReadonly('clear')
  );

  // JerseyBackAtlas3D syncRoster handles steady-state & differential roster updates cleanly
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

