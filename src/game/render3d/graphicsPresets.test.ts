/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePresetPixelRatio,
  getGraphicsPresetConfig,
  GRAPHICS_PRESET_STORAGE_KEY,
  GRAPHICS_PRESETS,
  loadGraphicsPresetPreference,
  normalizeGraphicsPresetTier,
  saveGraphicsPresetPreference,
} from './graphicsPresets.ts';

test('graphicsPresets defines high, medium, and low tiers with DPR caps, shadows, scenery draw distances, and name-tag limits', () => {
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

  // Persists explicit user choice
  saveGraphicsPresetPreference('medium', mockStorage);
  assert.equal(backing.get(GRAPHICS_PRESET_STORAGE_KEY), 'medium');
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'medium');

  saveGraphicsPresetPreference('low', mockStorage);
  assert.equal(loadGraphicsPresetPreference(mockStorage), 'low');

  // Normalizes legacy 'full' tier to 'high'
  assert.equal(normalizeGraphicsPresetTier('full'), 'high');
  assert.equal(normalizeGraphicsPresetTier('medium'), 'medium');
  assert.equal(normalizeGraphicsPresetTier('low'), 'low');

  // DPR caps: min(devicePixelRatio, preset.maxPixelRatio)
  assert.equal(computePresetPixelRatio('high', 2.0), 1.5);
  assert.equal(computePresetPixelRatio('high', 1.0), 1.0);
  assert.equal(computePresetPixelRatio('medium', 2.0), 1.25);
  assert.equal(computePresetPixelRatio('low', 2.0), 1.0);

  // Scenery draw distances (~100% / 70% / 45%), shadows, and name tag caps
  assert.equal(GRAPHICS_PRESETS.high.shadowsEnabled, true);
  assert.equal(GRAPHICS_PRESETS.high.shadowMapSize, 1024);
  assert.equal(GRAPHICS_PRESETS.high.maxVisibleNameTags, 24);
  assert.equal(GRAPHICS_PRESETS.high.sceneryDrawDistanceM, 5200);

  assert.equal(GRAPHICS_PRESETS.medium.shadowsEnabled, true);
  assert.equal(GRAPHICS_PRESETS.medium.shadowMapSize, 512);
  assert.equal(GRAPHICS_PRESETS.medium.maxVisibleNameTags, 14);
  assert.equal(
    Math.round((GRAPHICS_PRESETS.medium.sceneryDrawDistanceM / GRAPHICS_PRESETS.high.sceneryDrawDistanceM) * 100),
    70
  );

  assert.equal(GRAPHICS_PRESETS.low.shadowsEnabled, false);
  assert.equal(GRAPHICS_PRESETS.low.shadowMapSize, 0);
  assert.equal(GRAPHICS_PRESETS.low.maxVisibleNameTags, 8);
  assert.equal(
    Math.round((GRAPHICS_PRESETS.low.sceneryDrawDistanceM / GRAPHICS_PRESETS.high.sceneryDrawDistanceM) * 100),
    45
  );

  assert.equal(getGraphicsPresetConfig('high').legacyQualityTier, 'full');
  assert.equal(getGraphicsPresetConfig('medium').legacyQualityTier, 'medium');
  assert.equal(getGraphicsPresetConfig('low').legacyQualityTier, 'low');
});
