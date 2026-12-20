/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_ERG_MAX_MULTIPLIER,
  BOT_ERG_MIN_MULTIPLIER,
  BOT_ERG_WAIT_UP_SCALE,
  createBotErgState,
  getBotErgHudSnapshot,
  setBotErgEnabled,
  stepBotErgController,
  type BotErgState,
  type BotErgTickInput,
} from './botErgController.ts';

const CP = 300;

function advanceBotErg(
  initial: BotErgState,
  input: BotErgTickInput,
  totalSeconds: number,
  dt = 0.25
): BotErgState {
  let state = initial;
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    state = stepBotErgController(state, input, dt);
  }
  return state;
}

function fmtTrace(label: string, s: BotErgState): string {
  return `[Bot ERG | ${label}] rolling5s=${(s.rolling5sPctCp * 100).toFixed(1)}% (${Math.round(s.rolling5sWatts)}W) | status=${s.status} | mult=${s.botPaceMultiplier.toFixed(3)}x | waitUpScale=${s.waitUpScale.toFixed(2)} | botBasePctCp=${(s.recommendedBotBasePctCp * 100).toFixed(1)}%`;
}

test('deadband stability: 60s at 65% CP in draft holds botPaceMultiplier === 1.0 and status locked', () => {
  let state = createBotErgState({ referenceCpWatts: CP, enabled: true });
  state = advanceBotErg(
    state,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    60,
    0.25
  );

  console.log(`\n${fmtTrace('Deadband 60s @ 65%', state)}`);
  assert.equal(state.botPaceMultiplier, 1.0);
  assert.equal(state.status, 'locked');
  assert.equal(state.cueText, null);
  assert.equal(state.waitUpScale, 1.0);
});

test('smooth lifting & easing: 50% CP lifts toward <=1.25 and 82% CP eases toward >=0.65 with bounded slew', () => {
  // Lifting
  let liftState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  let maxLiftStep = 0;
  for (let i = 0; i < 80; i++) {
    const prev = liftState.botPaceMultiplier;
    liftState = stepBotErgController(
      liftState,
      {
        rawWatts: Math.round(CP * 0.50),
        gapAheadOfPackMeters: 0,
        gapBehindPackMeters: 0,
        isOnFront: false,
        isDrafting: true,
      },
      0.25
    );
    maxLiftStep = Math.max(maxLiftStep, Math.abs(liftState.botPaceMultiplier - prev));
  }
  console.log(fmtTrace('Lifting 20s @ 50%', liftState));
  assert.equal(liftState.status, 'lifting');
  assert.ok(liftState.botPaceMultiplier > 1.05 && liftState.botPaceMultiplier <= BOT_ERG_MAX_MULTIPLIER);
  assert.ok(maxLiftStep <= 0.025 * 0.25 + 1e-6, `lift single-tick slew exceeded cap: ${maxLiftStep}`);

  // Easing
  let easeState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  let maxEaseStep = 0;
  for (let i = 0; i < 80; i++) {
    const prev = easeState.botPaceMultiplier;
    easeState = stepBotErgController(
      easeState,
      {
        rawWatts: Math.round(CP * 0.82),
        gapAheadOfPackMeters: 0,
        gapBehindPackMeters: 0,
        isOnFront: false,
        isDrafting: true,
      },
      0.25
    );
    maxEaseStep = Math.max(maxEaseStep, Math.abs(easeState.botPaceMultiplier - prev));
  }
  console.log(fmtTrace('Easing 20s @ 82%', easeState));
  assert.equal(easeState.status, 'easing');
  assert.ok(easeState.botPaceMultiplier < 0.95 && easeState.botPaceMultiplier >= BOT_ERG_MIN_MULTIPLIER);
  assert.ok(maxEaseStep <= 0.03 * 0.25 + 1e-6, `ease single-tick slew exceeded cap: ${maxEaseStep}`);

  // Verify clamp ceilings
  const liftLong = advanceBotErg(
    liftState,
    {
      rawWatts: Math.round(CP * 0.45),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    30,
    0.5
  );
  assert.equal(liftLong.botPaceMultiplier, BOT_ERG_MAX_MULTIPLIER);

  const easeLong = advanceBotErg(
    easeState,
    {
      rawWatts: Math.round(CP * 0.95),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    30,
    0.5
  );
  assert.equal(easeLong.botPaceMultiplier, BOT_ERG_MIN_MULTIPLIER);
});

test('5-second rolling filter buffers a brief 1s spike to 120% CP without erratic braking', () => {
  let state = createBotErgState({ referenceCpWatts: CP, enabled: true });
  const baseIn: BotErgTickInput = {
    rawWatts: Math.round(CP * 0.65),
    gapAheadOfPackMeters: 0,
    gapBehindPackMeters: 0,
    isOnFront: false,
    isDrafting: true,
  };
  state = advanceBotErg(state, baseIn, 10, 0.25);
  state = advanceBotErg(state, { ...baseIn, rawWatts: Math.round(CP * 1.20) }, 1, 0.25);
  const peakMultDrop = 1.0 - state.botPaceMultiplier;
  state = advanceBotErg(state, baseIn, 5, 0.25);

  console.log(fmtTrace('Spike 1s@120% + 5s@65%', state));
  // Mean over 5s with 1s @ 120% and 4s @ 65% = 76% CP (tiny gentle ease at most)
  assert.ok(peakMultDrop <= 0.025, `expected buffered response to 1s spike, dropped ${peakMultDrop}`);
  assert.equal(state.status, 'locked');
});

test('guardrails: coasting hold, off-front surge, front pull pause, wait-up assist, and FTMS ERG suppression', () => {
  // 1. Bottle / Coasting hold
  let coastState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  coastState = advanceBotErg(
    coastState,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    5,
    0.25
  );
  coastState = advanceBotErg(
    coastState,
    {
      rawWatts: 10,
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
    },
    8,
    0.25
  );
  console.log(fmtTrace('Coast Hold 8s @ 10W', coastState));
  assert.equal(coastState.status, 'coasting_hold');
  assert.equal(coastState.botPaceMultiplier, 1.0);

  // 2. Off-the-front surge gate
  let surgeState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  surgeState = advanceBotErg(
    surgeState,
    {
      rawWatts: Math.round(CP * 0.85),
      gapAheadOfPackMeters: 5.0,
      gapBehindPackMeters: 0,
      isOnFront: true,
      isDrafting: false,
    },
    6,
    0.25
  );
  console.log(fmtTrace('Off-Front Surge +5m @ 85%', surgeState));
  assert.equal(surgeState.status, 'off_front_surge');
  assert.equal(surgeState.botPaceMultiplier, 1.0);
  assert.equal(surgeState.cueText, 'Easy — drop back to the wheels!');

  // 3. Voluntary front pull pause
  let pullState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  pullState = advanceBotErg(
    pullState,
    {
      rawWatts: Math.round(CP * 0.68),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: true,
      isDrafting: false,
    },
    10,
    0.25
  );
  assert.equal(pullState.status, 'front_pull');
  assert.equal(pullState.botPaceMultiplier, 1.0);

  // 4. Dropped wait-up assist & recovery release
  let waitState = createBotErgState({ referenceCpWatts: CP, enabled: true });
  waitState = advanceBotErg(
    waitState,
    {
      rawWatts: Math.round(CP * 0.60),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 6.0,
      isOnFront: false,
      isDrafting: false,
    },
    5,
    0.25
  );
  console.log(fmtTrace('Wait-Up -6m @ 60%', waitState));
  assert.equal(waitState.status, 'wait_up');
  assert.equal(waitState.waitUpActive, true);
  assert.equal(waitState.waitUpScale, BOT_ERG_WAIT_UP_SCALE);
  assert.equal(waitState.botPaceMultiplier, 1.0);

  waitState = advanceBotErg(
    waitState,
    {
      rawWatts: Math.round(CP * 0.65),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 1.5,
      isOnFront: false,
      isDrafting: true,
    },
    2,
    0.25
  );
  assert.equal(waitState.waitUpActive, false);
  assert.equal(waitState.waitUpScale, 1.0);
  assert.equal(waitState.status, 'locked');

  // 5. FTMS ERG suppression
  const suppressed = stepBotErgController(
    waitState,
    {
      rawWatts: Math.round(CP * 0.50),
      gapAheadOfPackMeters: 0,
      gapBehindPackMeters: 0,
      isOnFront: false,
      isDrafting: true,
      ftmsErgActive: true,
    },
    1.0
  );
  assert.equal(suppressed.status, 'disabled');
  assert.equal(suppressed.botPaceMultiplier, 1.0);

  // 6. Toggle off & back on via HUD helper
  const toggledOff = setBotErgEnabled(waitState, false);
  assert.equal(getBotErgHudSnapshot(toggledOff).enabled, false);
  assert.equal(getBotErgHudSnapshot(toggledOff).status, 'disabled');
  const toggledOn = setBotErgEnabled(toggledOff, true);
  assert.equal(getBotErgHudSnapshot(toggledOn).enabled, true);
  assert.equal(getBotErgHudSnapshot(toggledOn).status, 'locked');
});
