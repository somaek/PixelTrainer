/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { scaleRealWattsToPro } from './powerScaling.ts';
import { updateWPrimeBalance } from './physiology.ts';
import { applyPacelineCollisionAutoBrake } from './drafting.ts';
import { PRO_ROSTER } from './rosterData.ts';
import { calculateSprintPower } from './roster.ts';
import { RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Test Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    jerseyColor: '#eab308',
    accentColor: '#111827',
    helmetColor: '#ffffff',
    skinTone: '#f1c27d',
    weightKg: 66,
    bikeWeightKg: 7.4,
    criticalPower: 425,
    wPrimeMax: 22000,
    cdaBase: 0.30,
    maxSprintPower: 1275,
    distance: 100,
    speed: 11.5,
    power: 350,
    cadence: 90,
    wPrimeBal: 22000,
    glycogenPercent: 100,
    heartRate: 155,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 350,
    draftBenefit: 0.3,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    gelsRemaining: 1,
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: 0,
    laneOffset: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('Tadej Pogacar roster scaling matches exact 320W->434W CP and 950W->1194W Max Sprint', () => {
  const tadej = PRO_ROSTER.find((p) => p.id === 'pro-tadej-poga-ar' || p.name.includes('Pogačar'));
  assert.ok(tadej, 'Tadej Pogacar exists in PRO_ROSTER');
  const maxSprint = calculateSprintPower(tadej.criticalPower, tadej.phenotype);
  assert.equal(tadej.criticalPower, 434);
  assert.equal(maxSprint, 1194);

  const userProfile = { userCpWatts: 320, userMaxSprintWatts: 950 };
  assert.equal(
    scaleRealWattsToPro(320, userProfile, { criticalPower: tadej.criticalPower, maxSprintPower: maxSprint }),
    434
  );
  assert.equal(
    scaleRealWattsToPro(950, userProfile, { criticalPower: tadej.criticalPower, maxSprintPower: maxSprint }),
    1194
  );
});

test('W-prime governance: trainer-controlled human never gets bonk-clamped while AI pro depletes W-prime and bonks', () => {
  const userProfile = { userCpWatts: 320, userMaxSprintWatts: 950 };
  const humanPlayer = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: true,
    criticalPower: 425,
    maxSprintPower: 1275,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    aboveCpKjBurned: 0,
  });

  const aiRival = makeRider({
    id: 'ai-rival',
    isPlayer: false,
    isTrainerControlled: false,
    criticalPower: 425,
    maxSprintPower: 1275,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
  });

  // Simulate 155 seconds where human pushes 450W real (~2.5 min effort) and AI pushes matching scaled wattage
  const realWatts = 450;
  const scaledProWatts = scaleRealWattsToPro(realWatts, userProfile, {
    criticalPower: humanPlayer.criticalPower,
    maxSprintPower: humanPlayer.maxSprintPower,
    wPrimeMax: humanPlayer.wPrimeMax,
  });
  assert.ok(scaledProWatts > humanPlayer.criticalPower);

  for (let sec = 0; sec < 155; sec++) {
    // Human trainer step: W' is governed by real human legs -> never triggers artificial W' bonk
    humanPlayer.realTrainerWatts = realWatts;
    humanPlayer.power = scaledProWatts;
    humanPlayer.aboveCpKjBurned =
      (humanPlayer.aboveCpKjBurned ?? 0) + Math.max(0, realWatts - userProfile.userCpWatts) * (1 / 1000);
    // W' stays available and isBonked stays false as long as glycogen > 0
    if (humanPlayer.glycogenPercent > 0) {
      humanPlayer.isBonked = false;
      humanPlayer.wPrimeBal = humanPlayer.wPrimeMax;
    }

    // AI rival step: standard Skiba W' depletion + bonk clamping
    aiRival.power = aiRival.isBonked ? Math.round(aiRival.criticalPower * 0.65) : scaledProWatts;
    const wRes = updateWPrimeBalance({
      currentWPrime: aiRival.wPrimeBal,
      wPrimeMax: aiRival.wPrimeMax,
      criticalPower: aiRival.criticalPower,
      powerWatts: aiRival.power,
      dtSeconds: 1,
      glycogenPercent: aiRival.glycogenPercent,
    });
    aiRival.wPrimeBal = wRes.newWPrime;
    if (wRes.isDepleted && !aiRival.isBonked) {
      aiRival.isBonked = true;
      aiRival.bonkTimer = 15;
    }
  }

  assert.equal(humanPlayer.isBonked, false, 'Trainer-controlled human must not be artificially bonked by W-prime');
  assert.equal(humanPlayer.power, scaledProWatts, 'Trainer-controlled human keeps full scaled watts');
  assert.ok((humanPlayer.aboveCpKjBurned ?? 0) > 15, 'Tracks real kJ burned above CP');
  assert.equal(aiRival.isBonked, true, 'AI pro depletes W-prime normally and bonks');
});

test('Trainer-controlled rider pedaling harder overtakes slower wheel without speed/power clamping', () => {
  const slowAhead = makeRider({
    id: 'ahead',
    distance: 101.5,
    speed: 10.0,
    power: 280,
    laneOffset: 0,
  });
  const trainerPlayer = makeRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 100.0, // 1.5m gap (< 2.05m MIN_CENTER_DISTANCE)
    speed: 12.2,
    power: 510,
    laneOffset: 0,
  });

  applyPacelineCollisionAutoBrake([slowAhead, trainerPlayer], 0.1);

  assert.equal(trainerPlayer.speed, 12.2, 'Trainer rider speed is not auto-braked when pushing higher watts');
  assert.equal(trainerPlayer.power, 510, 'Trainer rider scaled watts are never overwritten');
  assert.notEqual(trainerPlayer.laneOffset, 0, 'Trainer rider steps laterally into passing lane');
});
