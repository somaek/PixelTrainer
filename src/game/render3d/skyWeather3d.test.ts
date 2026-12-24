/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  createManualWeatherState,
  DEFAULT_DAYTIME_WEATHER,
  mapWmoToWeatherPreset,
  parseOpenMeteoDaytimeWeather,
  selectDaytimeHourlyIndex,
  type WeatherPresetId,
} from './weatherService3d.ts';
import {
  attachAtmosphericHazeToMaterial,
  createAtmosphericHazeUniforms,
  FOG_ONSET_DIST_M,
  SkySystem3D,
} from './skySystem3d.ts';

test('mapWmoToWeatherPreset maps WMO codes and cloud cover cleanly', () => {
  assert.equal(mapWmoToWeatherPreset(73, 95), 'snow');
  assert.equal(mapWmoToWeatherPreset(85, 80), 'snow');
  assert.equal(mapWmoToWeatherPreset(61, 90), 'rain');
  assert.equal(mapWmoToWeatherPreset(95, 100), 'rain');
  assert.equal(mapWmoToWeatherPreset(45, 70), 'misty');
  assert.equal(mapWmoToWeatherPreset(48, 50), 'misty');
  assert.equal(mapWmoToWeatherPreset(3, 60), 'overcast');
  assert.equal(mapWmoToWeatherPreset(2, 85), 'overcast');
  assert.equal(mapWmoToWeatherPreset(0, 12), 'clear');
  assert.equal(mapWmoToWeatherPreset(0, 25), 'clear');
  assert.equal(mapWmoToWeatherPreset(1, 28), 'clear');
  assert.equal(mapWmoToWeatherPreset(0, 35), 'partly-cloudy');
  assert.equal(mapWmoToWeatherPreset(2, 42), 'partly-cloudy');
});

test('selectDaytimeHourlyIndex strictly skips nighttime hours and targets 13:00–14:00 afternoon window', () => {
  const times: string[] = [];
  const isDay: number[] = [];
  for (let h = 0; h < 24; h++) {
    times.push(`2026-12-07T${String(h).padStart(2, '0')}:00`);
    isDay.push(h >= 8 && h <= 16 ? 1 : 0);
  }

  const daytimeIdx = selectDaytimeHourlyIndex({ time: times, is_day: isDay });
  assert.equal(daytimeIdx, 13);

  // Polar winter fallback: zero is_day===1 still picks 13:00 local
  const polarIdx = selectDaytimeHourlyIndex({
    time: times,
    is_day: new Array(24).fill(0),
  });
  assert.equal(polarIdx, 13);

  const parsed = parseOpenMeteoDaytimeWeather({
    hourly: {
      time: times,
      is_day: isDay,
      weather_code: times.map((_, i) => (i === 13 ? 2 : 95)),
      cloud_cover: times.map((_, i) => (i === 13 ? 44 : 100)),
      wind_speed_10m: times.map((_, i) => (i === 13 ? 14.5 : 40)),
      temperature_2m: times.map((_, i) => (i === 13 ? 13.4 : -4)),
    },
  });
  assert.ok(parsed !== null);
  assert.equal(parsed.preset, 'partly-cloudy');
  assert.equal(parsed.cloudCoverPct, 44);
  assert.equal(parsed.windSpeedKmh, 14.5);
  assert.equal(parsed.tempC, 13);
  assert.equal(parsed.isLive, true);
  assert.equal(parsed.label, 'Partly Cloudy');
});

test('SkySystem3D manages sky dome, atmospheric shader clouds, weather particles, presets, and disposal', () => {
  const scene = new THREE.Scene();
  const sky = new SkySystem3D();
  sky.attach(scene);
  assert.equal(scene.children.includes(sky.root), true);

  sky.setBiome('tuscany', true);
  sky.setWeather(DEFAULT_DAYTIME_WEATHER, true);

  const cam = new THREE.Vector3(0, 420, 0);
  sky.update(cam, 1 / 60);

  const atmo = sky.getAtmosphere();
  assert.ok(atmo.fogFar > atmo.fogNear);
  assert.ok(atmo.sunIntensity > 1.0);
  assert.ok(atmo.hemiIntensity > 0.8);
  assert.ok(Math.abs(atmo.sunDirection.length() - 1) < 1e-4);

  // Cycle through all 6 weather presets and both style presets across a large camera jump
  const presets: WeatherPresetId[] = [
    'clear',
    'partly-cloudy',
    'overcast',
    'misty',
    'rain',
    'snow',
  ];
  for (const preset of presets) {
    sky.setWeather(createManualWeatherState(preset), true);
    cam.set(25000, 1250, -18000);
    sky.update(cam, 1 / 60);
    cam.add(new THREE.Vector3(12, 0.5, -18));
    sky.update(cam, 1 / 60);

    const a = sky.getAtmosphere();
    assert.ok(Number.isFinite(a.fogNear) && Number.isFinite(a.fogFar));
    assert.ok(a.fogFar > a.fogNear);
  }

  sky.dispose();
  assert.equal(scene.children.includes(sky.root), false);
});

test('Atmospheric haze uniforms sync across weather, biomes, helicopter scale, and inject cleanly into MeshLambertMaterial', () => {
  const sky = new SkySystem3D();
  const hazeUniforms = createAtmosphericHazeUniforms();

  sky.setBiome('alpine', true);
  sky.setWeather(createManualWeatherState('clear'), true);
  sky.syncHazeUniforms(hazeUniforms, 320, 1.0);

  const clearDensity = hazeUniforms.uHazeParams.value.x;
  const clearValleyDensity = hazeUniforms.uHazeParams.value.y;
  const clearStartDist = hazeUniforms.uHazeStyle.value.w;
  assert.ok(clearDensity > 0 && Number.isFinite(clearDensity));
  assert.ok(clearValleyDensity > 0 && Number.isFinite(clearValleyDensity));
  assert.equal(hazeUniforms.uHazeParams.value.z, 320);
  assert.ok(clearStartDist >= 400);

  // Alpine mid-range haze tint should read cooler (higher blue channel than red)
  assert.ok(hazeUniforms.uHazeMidColor.value.b > hazeUniforms.uHazeMidColor.value.r);

  // Helicopter scale relaxes depth density and pushes haze start slightly outward
  sky.syncHazeUniforms(hazeUniforms, 320, 1.15);
  assert.ok(hazeUniforms.uHazeParams.value.x < clearDensity);
  assert.ok(hazeUniforms.uHazeStyle.value.w > clearStartDist);

  // Misty weather significantly deepens both distance and valley haze
  sky.setWeather(createManualWeatherState('misty'), true);
  sky.syncHazeUniforms(hazeUniforms, 180, 1.0);
  assert.ok(hazeUniforms.uHazeParams.value.x > clearDensity * 4);
  assert.ok(hazeUniforms.uHazeParams.value.y > clearValleyDensity * 3);

  // Verify shader hook injects uniforms and linear-space haze math into standard Lambert chunks
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
  attachAtmosphericHazeToMaterial(mat, hazeUniforms);
  assert.equal(mat.customProgramCacheKey(), 'terrain-atmo-haze-v1');

  const fakeShader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  mat.onBeforeCompile(fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);

  assert.equal(fakeShader.uniforms.uHazeMidColor, hazeUniforms.uHazeMidColor);
  assert.equal(fakeShader.uniforms.uHazeParams, hazeUniforms.uHazeParams);
  assert.ok(fakeShader.vertexShader.includes('vAtmoWorldPos'));
  assert.ok(fakeShader.fragmentShader.includes('uValleyMistColor'));
  assert.ok(fakeShader.fragmentShader.includes('uHazeHorizonColor'));
  assert.equal(fakeShader.fragmentShader.includes('#include <fog_fragment>'), false);

  mat.dispose();
  sky.dispose();
});

test('Sky cloud coverage and daytime scene lighting stay aligned across weather presets and cloudCoverPct', () => {
  const sky = new SkySystem3D();
  sky.setBiome('northern-classics', true);

  // Clear sky: minimal cloud cover, strong direct sunlight, healthy ambient/fill light
  sky.setWeather(createManualWeatherState('clear'), true);
  const clearAtmo = {
    sun: sky.getAtmosphere().sunIntensity,
    hemi: sky.getAtmosphere().hemiIntensity,
    fill: sky.getAtmosphere().fillIntensity,
    cover: sky.getAtmosphere().cloudCoverage,
  };
  assert.ok(clearAtmo.cover < 0.2, `Expected low clear cloudCoverage, got ${clearAtmo.cover}`);
  assert.ok(clearAtmo.sun >= 2.4, `Expected bright clear sunIntensity, got ${clearAtmo.sun}`);
  assert.ok(clearAtmo.hemi >= 1.4 && clearAtmo.fill >= 0.45);

  // Partly cloudy continuously tracks cloudCoverPct (20% sunnier & clearer than 70%)
  sky.setWeather({ ...createManualWeatherState('partly-cloudy'), cloudCoverPct: 20 }, true);
  const pcLightSun = sky.getAtmosphere().sunIntensity;
  const pcLightCover = sky.getAtmosphere().cloudCoverage;
  sky.setWeather({ ...createManualWeatherState('partly-cloudy'), cloudCoverPct: 70 }, true);
  const pcHeavySun = sky.getAtmosphere().sunIntensity;
  const pcHeavyCover = sky.getAtmosphere().cloudCoverage;
  assert.ok(pcHeavyCover > pcLightCover + 0.15);
  assert.ok(pcLightSun > pcHeavySun);

  // Overcast: dense cloud deck with strong diffused omnidirectional fill (never crushed dark)
  sky.setWeather(createManualWeatherState('overcast'), true);
  const ocAtmo = {
    sun: sky.getAtmosphere().sunIntensity,
    hemi: sky.getAtmosphere().hemiIntensity,
    fill: sky.getAtmosphere().fillIntensity,
    cover: sky.getAtmosphere().cloudCoverage,
  };
  assert.ok(ocAtmo.cover >= 0.8, `Expected dense overcast cloudCoverage, got ${ocAtmo.cover}`);
  assert.ok(ocAtmo.sun < clearAtmo.sun * 0.55);
  assert.ok(ocAtmo.hemi > clearAtmo.hemi, 'Expected higher diffused hemisphere fill on overcast day');
  assert.ok(ocAtmo.fill > clearAtmo.fill, 'Expected stronger sky-scatter fill on overcast day');

  // Rain: full storm cloud cover and moodier than overcast while remaining legible daytime
  sky.setWeather(createManualWeatherState('rain'), true);
  const rainAtmo = {
    sun: sky.getAtmosphere().sunIntensity,
    hemi: sky.getAtmosphere().hemiIntensity,
    fill: sky.getAtmosphere().fillIntensity,
    cover: sky.getAtmosphere().cloudCoverage,
  };
  assert.ok(rainAtmo.cover >= 0.92, `Expected full storm cloudCoverage in rain, got ${rainAtmo.cover}`);
  assert.ok(rainAtmo.sun < ocAtmo.sun && rainAtmo.hemi < ocAtmo.hemi);
  assert.ok(rainAtmo.hemi >= 1.5 && rainAtmo.fill >= 0.55, 'Expected legible daytime fill floor in rain');

  sky.dispose();
});

test('Unified Beer-Lambert aerial perspective keeps 0-220m crisp, gently softens 2-6km midground, and preserves 15-30km mountain silhouettes', () => {
  const sky = new SkySystem3D();
  sky.setBiome('alpine', true);

  assert.ok(
    THREE.ShaderChunk.fog_fragment.includes('Beer-Lambert aerial perspective'),
    'SkySystem3D must install the Beer-Lambert fog_fragment curve'
  );

  const fogFactor = (distM: number, density: number) =>
    1 - Math.exp(-density * Math.max(0, distM - FOG_ONSET_DIST_M));
  const ordered: WeatherPresetId[] = ['clear', 'partly-cloudy', 'overcast', 'rain', 'snow', 'misty'];
  const densities: number[] = [];

  for (const preset of ordered) {
    sky.setWeather(createManualWeatherState(preset), true);
    const a = sky.getAtmosphere();
    densities.push(a.fogDensity);
    assert.ok(a.fogDensity > 0 && Number.isFinite(a.fogDensity));
    // Foreground 0-220m stays completely crisp across every preset
    assert.equal(fogFactor(220, a.fogDensity), 0);
    // Far horizon 40km merges smoothly into horizon mist (>= 98%) well inside the 85km Tier 3 rim
    assert.ok(
      fogFactor(40000, a.fogDensity) >= 0.98,
      `expected >=98% horizon blend at 40km for ${preset}, got ${fogFactor(40000, a.fogDensity).toFixed(3)}`
    );
  }

  // Strictly increasing fog density from clear -> partly-cloudy -> overcast -> rain -> snow -> misty
  for (let i = 1; i < densities.length; i++) {
    assert.ok(
      densities[i] > densities[i - 1],
      `expected ${ordered[i]} density (${densities[i]}) > ${ordered[i - 1]} (${densities[i - 1]})`
    );
  }

  // Clear preset: gentle midground atmospheric softness at 3-4km (~25-35%) while preserving 15-22km mountain layers (~78-90%)
  assert.ok(fogFactor(3500, densities[0]) >= 0.24 && fogFactor(3500, densities[0]) <= 0.36);
  assert.ok(fogFactor(15000, densities[0]) >= 0.72 && fogFactor(15000, densities[0]) <= 0.84);
  assert.ok(fogFactor(25000, densities[0]) >= 0.90 && fogFactor(25000, densities[0]) <= 0.96);

  sky.dispose();
});

test('All 3D world materials explicitly enable fog, preserve fog shader chunks, and terrain omits conflicting haze override', async () => {
  const { CourseSpline3D } = await import('./courseSpline3d.ts');
  const { buildCourseRoadMeshes, ROAD_CHUNK_LENGTH_M } = await import('./roadMeshBuilder.ts');
  const { Terrain3D } = await import('./terrainMeshBuilder.ts');
  const { SceneryInstancer3D, BUILDING_CULL_RADIUS_M, FOREST_CULL_RADIUS_M } = await import('./sceneryInstancer3d.ts');
  const { RoadsideClutter3D } = await import('./roadsideClutter3d.ts');
  const { PelotonRenderer3D } = await import('./pelotonRenderer3d.ts');
  const { PaceCarRenderer3D } = await import('./paceCar3d.ts');
  const { DustPlumeSystem3D } = await import('./dustPlumeSystem3d.ts');
  const { createFallbackOsmSceneryDataset } = await import('./osmLandcover3d.ts');

  const course = {
    id: 'test-fog-audit-12km',
    name: 'Fog Audit 12km',
    description: '',
    totalDistanceKm: 12.0,
    totalAscentMeters: 120,
    maxGradient: 0.05,
    urbanZones: [{ startM: 0, endM: 12000, density: 'town' as const }],
    sectors: [
      {
        id: 's1',
        name: 'Valley',
        startKm: 0,
        endKm: 12.0,
        description: '',
        avgGradient: 0.01,
        maxGradient: 0.05,
        terrainStyle: 'steady' as const,
      },
    ],
  };

  const spline = new CourseSpline3D(course);
  const road = buildCourseRoadMeshes(spline, course, 'alpine');
  const terrain = new Terrain3D();
  await terrain.buildForCourse(spline, course, 'alpine', undefined, {
    satelliteOverlayEnabled: false,
    hazeUniforms: createAtmosphericHazeUniforms(),
  });
  const osm = createFallbackOsmSceneryDataset(spline, terrain, course);
  const scenery = new SceneryInstancer3D();
  scenery.buildForCourse(spline, terrain, osm, course, 'alpine', 2);
  const clutter = new RoadsideClutter3D();
  clutter.configureForCourse(spline, terrain, osm, course, 'alpine');
  const peloton = new PelotonRenderer3D(8);
  const paceCar = new PaceCarRenderer3D();
  const dust = new DustPlumeSystem3D();
  const sky = new SkySystem3D();

  const checkedMats = new Set<THREE.Material>();
  const assertFogEnabled = (rootObj: THREE.Object3D, label: string, forbidTerrainHaze = false) => {
    rootObj.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (checkedMats.has(mat)) continue;
        checkedMats.add(mat);
        const fogFlag = (mat as THREE.MeshLambertMaterial).fog;
        assert.equal(fogFlag, true, `${label} (${obj.name || mat.type}) must have fog: true`);
        if (forbidTerrainHaze && typeof mat.customProgramCacheKey === 'function') {
          assert.notEqual(
            mat.customProgramCacheKey(),
            'terrain-atmo-haze-v1',
            `${label} (${obj.name}) must not attach conflicting terrain-only haze shader`
          );
        }
        // Verify custom onBeforeCompile shaders preserve #include <fog_fragment>
        if (mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) {
          const lib =
            mat instanceof THREE.MeshBasicMaterial
              ? THREE.ShaderLib.basic
              : THREE.ShaderLib.lambert;
          const fakeShader = {
            uniforms: {} as Record<string, THREE.IUniform>,
            vertexShader: lib.vertexShader,
            fragmentShader: lib.fragmentShader,
          };
          mat.onBeforeCompile(
            fakeShader as unknown as THREE.WebGLProgramParametersWithUniforms,
            {} as THREE.WebGLRenderer
          );
          assert.ok(
            fakeShader.fragmentShader.includes('#include <fog_fragment>'),
            `${label} (${obj.name}) custom shader must preserve #include <fog_fragment>`
          );
        }
      }
    });
  };

  assertFogEnabled(road.root, 'road');
  assertFogEnabled(road.groundMesh, 'road-ground');
  assertFogEnabled(terrain.root, 'terrain', true);
  assertFogEnabled(scenery.root, 'scenery');
  assertFogEnabled(clutter.root, 'clutter');
  assertFogEnabled(peloton.root, 'peloton');
  assertFogEnabled(paceCar.root, 'paceCar');
  assertFogEnabled(dust.root, 'dust');
  assert.ok(checkedMats.size >= 30, `expected >=30 unique world materials audited, got ${checkedMats.size}`);

  // Sky dome explicitly exempt (fog: false); cartoon InstancedMesh clouds removed in favor of atmospheric shader clouds
  const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  const skyDomeMat = skyDome.material as THREE.ShaderMaterial;
  assert.equal(sky.root.getObjectByName('sky-clouds-3d'), undefined);
  assert.equal(skyDomeMat.fog, false);
  assert.ok('uCloudCover' in skyDomeMat.uniforms);
  assert.ok('uCloudDrift' in skyDomeMat.uniforms);
  assert.ok('uCloudDeckColor' in skyDomeMat.uniforms);
  assert.ok('uCloudShadowColor' in skyDomeMat.uniforms);

  // Verify road chunking (~1.6km chunks) and zero-GC distance culling
  assert.equal(ROAD_CHUNK_LENGTH_M, 1600);
  assert.ok(road.roadChunkCount >= 6, `expected >=6 road chunks for 12km course, got ${road.roadChunkCount}`);
  const ribbonGroup = road.root.getObjectByName('road-ribbon')!;
  const firstChunk = ribbonGroup.children[0] as THREE.Mesh;
  const lastChunk = ribbonGroup.children[ribbonGroup.children.length - 1] as THREE.Mesh;
  assert.equal(firstChunk.frustumCulled, true);
  assert.equal(firstChunk.matrixAutoUpdate, false);
  assert.ok(firstChunk.geometry.boundingSphere !== null);

  const startPos = firstChunk.geometry.boundingSphere!.center.clone();
  road.updateVisibility(startPos, 3500);
  assert.equal(firstChunk.visible, true, 'near road chunk should remain visible');
  assert.equal(lastChunk.visible, false, 'far road chunk (>8km away) should be hidden');

  // Verify doubled SceneryInstancer3D per-category culling (buildings ~5.2km, forests ~6.4km)
  assert.equal(BUILDING_CULL_RADIUS_M, 5200);
  assert.equal(FOREST_CULL_RADIUS_M, 6400);
  scenery.update(new THREE.Vector3(0, 0, 0), 0, 0, 0, 8000);
  const seg0 = scenery.root.getObjectByName('scenery-seg-0')!;
  const seg0Town = seg0.getObjectByName('scenery-seg-0-town')!;
  const seg0Forest = seg0.getObjectByName('scenery-seg-0-forest')!;
  assert.equal(seg0.visible, true);

  // Move camera ~14km away so both town (>5.2km) and forest (>6.4km) hide cleanly
  scenery.update(new THREE.Vector3(10000, 0, 10000), 1, 0.016, 0, 8000);
  assert.equal(seg0Town.visible, false, 'distant buildings >5.2km away must hide');
  assert.equal(seg0Forest.visible, false, 'distant trees >6.4km away must hide');
  assert.equal(seg0.visible, false);

  road.dispose();
  terrain.dispose();
  scenery.dispose();
  clutter.dispose();
  peloton.dispose();
  paceCar.dispose();
  dust.dispose();
  sky.dispose();
});

test('Sky dome renders strictly inside camera frustum without depth clipping or fog interference', async () => {
  const { CameraRig3D } = await import('./cameraRig3d.ts');
  const { CourseSpline3D } = await import('./courseSpline3d.ts');
  const sky = new SkySystem3D();
  const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  assert.ok(skyDome, 'sky-dome-3d mesh must exist');

  skyDome.geometry.computeBoundingSphere();
  const domeRadius = skyDome.geometry.boundingSphere?.radius ?? Infinity;
  assert.ok(
    domeRadius >= 100 && domeRadius <= 5000,
    `sky dome radius (${domeRadius}m) must sit safely between camera.near and camera.far`
  );

  const skyMat = skyDome.material as THREE.ShaderMaterial;
  assert.equal(skyMat.depthTest, false, 'sky dome must disable depthTest so it renders cleanly behind all terrain');
  assert.equal(skyMat.depthWrite, false, 'sky dome must disable depthWrite so distant mountains draw over it');
  assert.equal(skyMat.fog, false, 'sky dome must be exempt from scene fog');
  assert.ok(skyDome.renderOrder <= -100, `sky dome renderOrder (${skyDome.renderOrder}) must draw before world meshes`);

  // Verify camera far plane stays well beyond both sky dome and distant Tier 3 terrain peaks
  const spline = new CourseSpline3D({
    id: 'sky-frustum-test',
    name: 'Sky Frustum Test',
    description: '',
    totalDistanceKm: 2.0,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat',
        startKm: 0,
        endKm: 2.0,
        description: '',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
  });
  const camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.9, 220000);
  const rig = new CameraRig3D();
  rig.update(camera, {
    spline,
    terrain: null,
    terrainReady: false,
    targetDistM: 100,
    riderLaneM: 0,
    riderEyeHeightM: 1.45,
    riderLeanRad: 0,
    zoom: 1,
    dt: 1 / 60,
    roadSurfaceElevM: 100,
  });
  assert.ok(
    camera.far > domeRadius * 10,
    `camera.far (${camera.far}m) must stay far beyond sky dome radius (${domeRadius}m)`
  );
  assert.ok(camera.far >= 200000, `camera.far (${camera.far}m) must preserve distant Tier 3 peaks`);

  sky.dispose();
});

test('SkySystem3D renders atmospheric shader clouds only with spotless clear sky and drifting weather decks', () => {
  const sky = new SkySystem3D();
  const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  const skyMat = skyDome.material as THREE.ShaderMaterial;
  const cam = new THREE.Vector3(0, 200, 0);

  // Zero cartoon InstancedMesh cloud objects anywhere in sky.root
  let instancedCloudChildren = 0;
  sky.root.traverse((obj) => {
    if (obj instanceof THREE.InstancedMesh || obj.name === 'sky-clouds-3d') {
      instancedCloudChildren++;
    }
  });
  assert.equal(instancedCloudChildren, 0);

  sky.setWeather(createManualWeatherState('clear'), true);
  sky.update(cam, 1 / 60);
  assert.ok(skyMat.uniforms.uCloudCover.value <= 0.08);

  const initialDrift = (skyMat.uniforms.uCloudDrift.value as THREE.Vector2).clone();
  sky.setWeather(createManualWeatherState('partly-cloudy'), true);
  sky.update(cam, 1 / 20);
  assert.ok(
    skyMat.uniforms.uCloudCover.value >= 0.16 && skyMat.uniforms.uCloudCover.value <= 0.56
  );
  const laterDrift = skyMat.uniforms.uCloudDrift.value as THREE.Vector2;
  assert.ok(laterDrift.length() > initialDrift.length());

  sky.setWeather(createManualWeatherState('overcast'), true);
  sky.update(cam, 1 / 60);
  assert.ok(skyMat.uniforms.uCloudCover.value >= 0.78);

  sky.dispose();
});

test('Desert biome renders warm dusty sand horizon haze while keeping overhead zenith blue', () => {
  const sky = new SkySystem3D();
  sky.setBiome('desert', true);
  sky.setWeather(createManualWeatherState('clear'), true);
  sky.update(new THREE.Vector3(0, 500, 0), 1 / 60);

  const atmo = sky.getAtmosphere();
  assert.ok(
    atmo.horizonColor.r > atmo.horizonColor.b,
    `desert clear horizonColor should read warm sand-tinted (r=${atmo.horizonColor.r.toFixed(3)}, b=${atmo.horizonColor.b.toFixed(3)})`
  );
  assert.ok(
    atmo.hazeMidColor.r > atmo.hazeMidColor.b,
    `desert clear hazeMidColor should read warm dusty sandstone haze (r=${atmo.hazeMidColor.r.toFixed(3)}, b=${atmo.hazeMidColor.b.toFixed(3)})`
  );
  assert.ok(
    atmo.valleyMistColor.r > atmo.valleyMistColor.b,
    `desert clear valleyMistColor should read warm sand haze (r=${atmo.valleyMistColor.r.toFixed(3)}, b=${atmo.valleyMistColor.b.toFixed(3)})`
  );
  const skyDome = sky.root.getObjectByName('sky-dome-3d') as THREE.Mesh;
  const skyMat = skyDome.material as THREE.ShaderMaterial;
  const zenithColor = skyMat.uniforms.uZenithColor.value as THREE.Color;
  assert.ok(
    zenithColor.b > zenithColor.r * 2.0,
    `desert clear zenithColor should stay crisp blue overhead (r=${zenithColor.r.toFixed(3)}, b=${zenithColor.b.toFixed(3)})`
  );

  sky.dispose();
});




