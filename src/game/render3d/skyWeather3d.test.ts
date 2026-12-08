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
  assert.equal(mapWmoToWeatherPreset(0, 25), 'partly-cloudy');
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

test('SkySystem3D manages sky dome, InstancedMesh clouds, weather particles, presets, and disposal', () => {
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

  sky.setStylePreset('n64');
  sky.update(cam, 1 / 60);
  const n64FogFar = sky.getAtmosphere().fogFar;

  sky.setStylePreset('gamecube');
  sky.update(cam, 1 / 60);
  const gcFogFar = sky.getAtmosphere().fogFar;
  assert.ok(gcFogFar > n64FogFar);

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

