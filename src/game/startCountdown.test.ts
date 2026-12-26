/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  START_COUNTDOWN_DURATION_SEC,
  START_COUNTDOWN_GO_FLASH_SEC,
  beginStartCountdownFromReady,
  createActiveStartCountdownState,
  createIdleStartCountdownState,
  createReadyStartCountdownState,
  isStartCountdownBlocking,
  stageRidersForStandingStart,
  stepStartCountdown,
} from './startCountdown.ts';
import { createConfiguredPeloton } from './roster.ts';

test('start countdown ticks for 5 real-time seconds, emits 4..1 beeps once each, then launches GO once', () => {
  let state = createActiveStartCountdownState({ mode: 'race' });
  assert.equal(state.phase, 'counting');
  assert.equal(state.displaySecond, 5);
  assert.equal(state.remainingSec, START_COUNTDOWN_DURATION_SEC);
  assert.equal(isStartCountdownBlocking(state), true);

  const beeps: number[] = [];
  let goCount = 0;
  let elapsed = 0;

  // Step in 60Hz real-time increments for 5.05 seconds
  const dt = 1 / 60;
  while (elapsed < 5.05) {
    const res = stepStartCountdown(state, dt);
    state = res.nextState;
    elapsed += dt;
    if (res.beepSecond !== null) beeps.push(res.beepSecond);
    if (res.justLaunchedGo) goCount++;
  }

  assert.deepEqual(beeps, [4, 3, 2, 1]);
  assert.equal(goCount, 1);
  assert.equal(state.phase, 'go-flash');
  assert.equal(state.displaySecond, 0);
  assert.equal(isStartCountdownBlocking(state), false);

  // Advance past GO flash duration -> transitions cleanly back to idle
  let flashElapsed = 0;
  while (flashElapsed < START_COUNTDOWN_GO_FLASH_SEC + 0.1) {
    const res = stepStartCountdown(state, dt);
    state = res.nextState;
    flashElapsed += dt;
    assert.equal(res.justLaunchedGo, false);
    assert.equal(res.beepSecond, null);
  }
  assert.equal(state.phase, 'idle');
});

test('start countdown freezes cleanly when dt <= 0 (paused) and never duplicates beeps on resume', () => {
  let state = createActiveStartCountdownState({ mode: 'ride', hasStructuredErgHold: true });

  // Advance 1.0s -> beep 4 fires right at the 4.0s boundary
  const step1 = stepStartCountdown(state, 0.25);
  state = step1.nextState;
  const step2 = stepStartCountdown(state, 0.25);
  state = step2.nextState;
  const step3 = stepStartCountdown(state, 0.25);
  state = step3.nextState;
  const step4 = stepStartCountdown(state, 0.25);
  state = step4.nextState;
  assert.equal(state.displaySecond, 4);
  assert.equal(step4.beepSecond, 4);

  const step5 = stepStartCountdown(state, 0.2);
  state = step5.nextState;
  assert.equal(state.displaySecond, 4);
  assert.equal(step5.beepSecond, null);

  // Simulate pause (0 dt)
  const paused = stepStartCountdown(state, 0);
  assert.equal(paused.nextState, state);
  assert.equal(paused.beepSecond, null);
  assert.equal(paused.justLaunchedGo, false);

  // Resume with small dt -> still in 4, no duplicate beep
  const resumed = stepStartCountdown(paused.nextState, 0.05);
  assert.equal(resumed.nextState.displaySecond, 4);
  assert.equal(resumed.beepSecond, null);
});

test('idle countdown state is non-blocking and unchanged on step', () => {
  const idle = createIdleStartCountdownState('race');
  assert.equal(isStartCountdownBlocking(idle), false);
  const res = stepStartCountdown(idle, 0.016);
  assert.equal(res.nextState, idle);
  assert.equal(res.justLaunchedGo, false);
  assert.equal(res.beepSecond, null);
});

test('ready phase blocks simulation without ticking until Start triggers the 5-second countdown', () => {
  const ready = createReadyStartCountdownState({
    mode: 'race',
    hasStructuredErgHold: true,
    preserveStandingZero: true,
  });
  assert.equal(ready.phase, 'ready');
  assert.equal(isStartCountdownBlocking(ready), true);
  assert.equal(ready.remainingSec, START_COUNTDOWN_DURATION_SEC);
  assert.equal(ready.displaySecond, 5);

  // Stepping time while in ready phase must NOT decrement or emit beeps
  const held = stepStartCountdown(ready, 0.2);
  assert.equal(held.nextState, ready);
  assert.equal(held.beepSecond, null);
  assert.equal(held.justLaunchedGo, false);
  assert.equal(held.displayChanged, false);

  // Clicking Start transitions ready -> counting from 5.0s
  let active = beginStartCountdownFromReady(ready);
  assert.equal(active.phase, 'counting');
  assert.equal(active.displaySecond, 5);
  assert.equal(active.lastAnnouncedSecond, 5);
  assert.equal(active.hasStructuredErgHold, true);
  assert.equal(active.preserveStandingZero, true);
  assert.equal(isStartCountdownBlocking(active), true);

  // Calling beginStartCountdownFromReady again once counting is a no-op
  assert.equal(beginStartCountdownFromReady(active), active);

  // Resumed ride preserves non-zero flag through ready -> counting -> go-flash
  const resumeReady = createReadyStartCountdownState({
    mode: 'ride',
    preserveStandingZero: false,
  });
  assert.equal(resumeReady.preserveStandingZero, false);
  const resumeCounting = beginStartCountdownFromReady(resumeReady);
  assert.equal(resumeCounting.phase, 'counting');
  assert.equal(resumeCounting.preserveStandingZero, false);
});

test('stageRidersForStandingStart forces every rider to 0 km/h, 0W, and 0 RPM including trainer player', () => {
  const riders = createConfiguredPeloton({
    playerRiderId: 'pro-tadej-pogacar',
    pelotonSize: 8,
    makeup: 'rivals',
    division: 'mens',
  });
  riders[0].speed = 11.5;
  riders[0].power = 310;
  riders[0].realTrainerWatts = 285;
  riders[0].hudProWatts3s = 305;
  riders[0].hudRealTrainerWatts3s = 280;
  riders[0].cadence = 92;

  stageRidersForStandingStart(riders, true);

  for (const r of riders) {
    assert.equal(r.speed, 0);
    assert.equal(r.power, 0);
    assert.equal(r.targetPower, 0);
    assert.equal(r.cadence, 0);
    assert.equal(r.physioPowerWatts, 0);
    assert.equal(r.hudProWatts3s, 0);
    assert.equal(r.hudRealTrainerWatts3s, 0);
    if (r.isPlayer) {
      assert.equal(r.realTrainerWatts, 0);
    } else {
      assert.equal(r.realTrainerWatts, undefined);
    }
  }
});

test('stepPhysics standing start stays stopped at 0W on flat/uphill and accelerates smoothly from 0 m/s with power', async () => {
  const { stepPhysics } = await import('./physics.ts');

  // Flat start at 0W remains completely stopped (no snap to 1.4 m/s)
  const flatStopped = stepPhysics({
    speedMps: 0,
    powerWatts: 0,
    totalMassKg: 76,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'hoods',
    dtSeconds: 1 / 60,
  });
  assert.equal(flatStopped.nextSpeedMps, 0);
  assert.equal(flatStopped.distanceTraveledMeters, 0);

  // Uphill start at 0W does not roll backward or jump to 1.4 m/s
  const uphillStopped = stepPhysics({
    speedMps: 0,
    powerWatts: 0,
    totalMassKg: 76,
    gradient: 0.06,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'hoods',
    dtSeconds: 1 / 60,
  });
  assert.equal(uphillStopped.nextSpeedMps, 0);

  // Applying 250W from 0 m/s accelerates smoothly upward without jumping immediately to 1.4 m/s
  const firstTick = stepPhysics({
    speedMps: 0,
    powerWatts: 250,
    totalMassKg: 76,
    gradient: 0,
    cdaBase: 0.30,
    draftReduction: 0,
    posture: 'hoods',
    dtSeconds: 1 / 60,
  });
  assert.ok(firstTick.nextSpeedMps > 0 && firstTick.nextSpeedMps < 0.5);

  let speed = firstTick.nextSpeedMps;
  for (let i = 0; i < 120; i++) {
    speed = stepPhysics({
      speedMps: speed,
      powerWatts: 250,
      totalMassKg: 76,
      gradient: 0,
      cdaBase: 0.30,
      draftReduction: 0,
      posture: 'hoods',
      dtSeconds: 1 / 60,
    }).nextSpeedMps;
  }
  assert.ok(speed > 3.0 && speed < 4.5, `Expected realistic physical acceleration over 2s (got ${speed.toFixed(2)} m/s)`);
});
