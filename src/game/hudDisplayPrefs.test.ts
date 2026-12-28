/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_BRAKE_FEATHERING_STORAGE_KEY,
  SHOW_FPS_STORAGE_KEY,
  SMALL_SCREEN_HUD_STORAGE_KEY,
  SOUND_MUTED_STORAGE_KEY,
  computePlayerHudPowerMetrics,
  formatHudWPrimeKj,
  formatHumanTrainerSessionStats,
  isPlayerActivelyBraking,
  loadAutoBrakeFeatheringPref,
  loadShowFpsPref,
  loadSmallScreenHudPref,
  loadSoundMutedPref,
  resolvePlayerDisplayWeightKg,
  saveAutoBrakeFeatheringPref,
  saveShowFpsPref,
  saveSmallScreenHudPref,
  saveSoundMutedPref,
} from './hudDisplayPrefs.ts';
import { scaleRealWattsToPro } from './powerScaling.ts';

function withMockLocalStorage(fn: (store: Map<string, string>) => void): void {
  const store = new Map<string, string>();
  const original = (globalThis as { localStorage?: Storage }).localStorage;
  const mockStorage = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;

  (globalThis as { localStorage?: Storage }).localStorage = mockStorage;
  try {
    fn(store);
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    } else {
      (globalThis as { localStorage?: Storage }).localStorage = original;
    }
  }
}

test('resolvePlayerDisplayWeightKg returns valid user weight and falls back to 70kg', () => {
  assert.equal(resolvePlayerDisplayWeightKg({ weightKg: 82 }), 82);
  assert.equal(resolvePlayerDisplayWeightKg({ weightKg: 58.5 }), 58.5);
  assert.equal(resolvePlayerDisplayWeightKg({ weightKg: 0 }), 70);
  assert.equal(resolvePlayerDisplayWeightKg({ weightKg: 25 }), 70);
  assert.equal(resolvePlayerDisplayWeightKg(null), 70);
});

test('computePlayerHudPowerMetrics displays only player watts, player W/kg, and inverse-scaled boxed cap when trainer is live', () => {
  const userProfile = {
    userCpWatts: 250,
    userMaxSprintWatts: 950,
    userWPrimeJoules: 16000,
    weightKg: 80,
  };
  const proTarget = {
    criticalPower: 400,
    maxSprintPower: 1350,
    wPrimeMax: 24000,
  };
  const realBoxedWatts = 200;
  const proBoxedWatts = scaleRealWattsToPro(realBoxedWatts, userProfile, proTarget);

  const metrics = computePlayerHudPowerMetrics({
    isBleTrainerLive: true,
    realWatts: 240,
    proWatts: 384,
    proWeightKg: 66,
    boxedGovernedProWatts: proBoxedWatts,
    userProfile,
    proTarget,
  });

  assert.equal(metrics.showPlayerOnly, true);
  assert.equal(metrics.displayWatts, 240);
  assert.equal(metrics.displayWkg, '3.0'); // 240 / 80kg (NOT 384 / 66kg)
  assert.ok(
    Math.abs(metrics.boxedCapWatts - realBoxedWatts) <= 2,
    `Expected inverse-scaled boxed cap near ${realBoxedWatts}W, got ${metrics.boxedCapWatts}W`
  );
});

test('computePlayerHudPowerMetrics preserves pro HUD metrics when trainer is not connected', () => {
  const metrics = computePlayerHudPowerMetrics({
    isBleTrainerLive: false,
    realWatts: 0,
    proWatts: 330,
    proWeightKg: 66,
    boxedGovernedProWatts: 295,
    userProfile: {
      userCpWatts: 250,
      userMaxSprintWatts: 950,
      userWPrimeJoules: 16000,
      weightKg: 80,
    },
    proTarget: {
      criticalPower: 400,
      maxSprintPower: 1350,
      wPrimeMax: 24000,
    },
  });

  assert.equal(metrics.showPlayerOnly, false);
  assert.equal(metrics.displayWatts, 330);
  assert.equal(metrics.displayWkg, '5.0');
  assert.equal(metrics.boxedCapWatts, 295);
});

test('formatHudWPrimeKj maps live W prime fraction to player own kJ capacity when trainer connected', () => {
  // Pro rider has 24kJ max, currently at 80% (19.2kJ). Player has 15kJ capacity -> 12.0kJ.
  const playerKj = formatHudWPrimeKj({
    wPrimeBal: 19200,
    wPrimeMax: 24000,
    isBleTrainerConnected: true,
    trainerProfile: {
      userCpWatts: 250,
      userWPrimeJoules: 15000,
    },
  });
  assert.equal(playerKj, '12.0');

  // When trainer disconnected, displays pro W' kJ unchanged.
  const simKj = formatHudWPrimeKj({
    wPrimeBal: 19200,
    wPrimeMax: 24000,
    isBleTrainerConnected: false,
    trainerProfile: {
      userCpWatts: 250,
      userWPrimeJoules: 15000,
    },
  });
  assert.equal(simKj, '19.2');
});

test('HUD display preferences load defaults and persist cleanly in localStorage', () => {
  withMockLocalStorage((store) => {
    assert.equal(loadSmallScreenHudPref(), false);
    assert.equal(loadSoundMutedPref(), false);
    assert.equal(loadShowFpsPref(), true);
    assert.equal(loadAutoBrakeFeatheringPref(), true);

    saveSmallScreenHudPref(true);
    saveSoundMutedPref(true);
    saveShowFpsPref(false);
    saveAutoBrakeFeatheringPref(false);

    assert.equal(store.get(SMALL_SCREEN_HUD_STORAGE_KEY), '1');
    assert.equal(store.get(SOUND_MUTED_STORAGE_KEY), '1');
    assert.equal(store.get(SHOW_FPS_STORAGE_KEY), '0');
    assert.equal(store.get(AUTO_BRAKE_FEATHERING_STORAGE_KEY), '0');

    assert.equal(loadSmallScreenHudPref(), true);
    assert.equal(loadSoundMutedPref(), true);
    assert.equal(loadShowFpsPref(), false);
    assert.equal(loadAutoBrakeFeatheringPref(), false);

    saveSmallScreenHudPref(false);
    saveSoundMutedPref(false);
    saveShowFpsPref(true);
    saveAutoBrakeFeatheringPref(true);

    assert.equal(loadSmallScreenHudPref(), false);
    assert.equal(loadSoundMutedPref(), false);
    assert.equal(loadShowFpsPref(), true);
    assert.equal(loadAutoBrakeFeatheringPref(), true);
  });
});

test('isPlayerActivelyBraking detects manual, corner, and auto-feather braking while respecting guards', () => {
  assert.equal(isPlayerActivelyBraking({}), false);
  assert.equal(isPlayerActivelyBraking({ isManualBraking: true }), true);
  assert.equal(isPlayerActivelyBraking({ isBraking: true, brakeIntensity: 0.25 }), true);
  assert.equal(isPlayerActivelyBraking({ isBraking: true, brakeIntensity: 0.02 }), false);

  // Auto brake feathering triggers for sim riders and for trainer riders when enabled
  assert.equal(
    isPlayerActivelyBraking({
      packFeatherBrakeDecelMps2: 0.22,
      isTrainerControlled: false,
      autoBrakeFeathering: false,
    }),
    true
  );
  assert.equal(
    isPlayerActivelyBraking({
      packFeatherBrakeDecelMps2: 0.22,
      isTrainerControlled: true,
      autoBrakeFeathering: true,
    }),
    true
  );
  assert.equal(
    isPlayerActivelyBraking({
      packFeatherBrakeDecelMps2: 0.22,
      isTrainerControlled: true,
      autoBrakeFeathering: false,
    }),
    false
  );
  // Tiny sub-threshold decay tail does not flicker
  assert.equal(
    isPlayerActivelyBraking({
      packFeatherBrakeDecelMps2: 0.02,
      isTrainerControlled: true,
      autoBrakeFeathering: true,
    }),
    false
  );

  // Suppressed after finish or during start countdown hold
  assert.equal(isPlayerActivelyBraking({ isManualBraking: true, hasFinished: true }), false);
  assert.equal(
    isPlayerActivelyBraking({ isManualBraking: true, isStartCountdownHolding: true }),
    false
  );
});

test('formatHumanTrainerSessionStats formats empty, sub-10 TSS, and 10+ TSS trainer telemetry cleanly', () => {
  const empty = formatHumanTrainerSessionStats({
    sampleCount: 0,
    avgPowerWatts: 0,
    normalizedPowerWatts: 0,
    trainingStressScore: 0,
  });
  assert.deepEqual(empty, {
    hasData: false,
    avgPowerLabel: '--',
    normalizedPowerLabel: '--',
    tssLabel: '--',
    elapsedLabel: '--',
    caloriesLabel: '--',
    avgLapPowerLabel: '--',
    currentLapNumber: 1,
  });

  const early = formatHumanTrainerSessionStats({
    sampleCount: 180,
    avgPowerWatts: 214.6,
    normalizedPowerWatts: 231.2,
    trainingStressScore: 4.74,
  });
  assert.deepEqual(early, {
    hasData: true,
    avgPowerLabel: '215W',
    normalizedPowerLabel: '231W',
    tssLabel: '4.7',
    elapsedLabel: '--',
    caloriesLabel: '0',
    avgLapPowerLabel: '215W',
    currentLapNumber: 1,
  });

  const steady = formatHumanTrainerSessionStats({
    sampleCount: 2400,
    avgPowerWatts: 222,
    normalizedPowerWatts: 238,
    trainingStressScore: 42.3,
  });
  assert.deepEqual(steady, {
    hasData: true,
    avgPowerLabel: '222W',
    normalizedPowerLabel: '238W',
    tssLabel: '42',
    elapsedLabel: '--',
    caloriesLabel: '0',
    avgLapPowerLabel: '222W',
    currentLapNumber: 1,
  });

  const missingTss = formatHumanTrainerSessionStats({
    sampleCount: 45,
    avgPowerWatts: 190,
    normalizedPowerWatts: 195,
    trainingStressScore: undefined,
  });
  assert.deepEqual(missingTss, {
    hasData: true,
    avgPowerLabel: '190W',
    normalizedPowerLabel: '195W',
    tssLabel: '--',
    elapsedLabel: '--',
    caloriesLabel: '0',
    avgLapPowerLabel: '190W',
    currentLapNumber: 1,
  });
});

test('formatHumanTrainerSessionStats formats workout elapsed time (including >1h), kcal, and live lap average power', () => {
  const preSample = formatHumanTrainerSessionStats(
    {
      sampleCount: 0,
      avgPowerWatts: 0,
      normalizedPowerWatts: 0,
      trainingStressScore: 0,
    },
    75
  );
  assert.equal(preSample.elapsedLabel, '01:15');
  assert.equal(preSample.caloriesLabel, '--');
  assert.equal(preSample.avgLapPowerLabel, '--');

  const activeLap = formatHumanTrainerSessionStats(
    {
      sampleCount: 3725,
      durationSeconds: 3725,
      avgPowerWatts: 210,
      normalizedPowerWatts: 232,
      trainingStressScore: 68.4,
      totalCalories: 782.6,
      currentLapNumber: 4,
      currentLapDurationSeconds: 120,
      currentLapAvgPowerWatts: 285.4,
    },
    3700
  );
  assert.equal(activeLap.elapsedLabel, '1:02:05');
  assert.equal(activeLap.caloriesLabel, '783');
  assert.equal(activeLap.avgLapPowerLabel, '285W');
  assert.equal(activeLap.currentLapNumber, 4);

  const freshEmptyLap = formatHumanTrainerSessionStats(
    {
      sampleCount: 600,
      durationSeconds: 600,
      avgPowerWatts: 200,
      normalizedPowerWatts: 210,
      trainingStressScore: 10.2,
      totalCalories: 120,
      currentLapNumber: 2,
      currentLapDurationSeconds: 0,
      currentLapAvgPowerWatts: 0,
    },
    605
  );
  assert.equal(freshEmptyLap.elapsedLabel, '10:05');
  assert.equal(freshEmptyLap.avgLapPowerLabel, '--');
  assert.equal(freshEmptyLap.currentLapNumber, 2);
});

