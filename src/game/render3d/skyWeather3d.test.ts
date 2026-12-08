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
import { SkySystem3D } from './skySystem3d.ts';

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
