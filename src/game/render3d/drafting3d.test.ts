/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import type { RiderState } from '../types.ts';
import {
  BIKE_LENGTH,
  calculateEffectiveCda,
} from '../physics.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  calculateRiderDraft,
  computeRealistic3DDraft,
  evalSingleRiderWake3D,
  REALISTIC_3D_MAX_GAP_M,
  updateAllRidersDraft,
  WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2,
} from '../drafting.ts';

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    distance: 1000,
    speed: 12.5,
    power: 280,
    targetPower: 280,
    criticalPower: 350,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.3,
    draftBenefit: 0,
    currentGradient: 0,
    heartRate: 150,
    cadence: 90,
    posture: 'hoods',
    targetRole: 'draft',
    controlMode: 'tactical',
    laneOffset: 0,
    jerseyColor: '#e11d48',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#fed7aa',
    pedalAngle: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    harmony: 100,
    gelsRemaining: 1,
    gelCooldown: 0,
    hasFinished: false,
    maxSprintPower: 1100,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('computeRealistic3DDraft: solo = 0%, tight 2nd wheel = 35-42%, half-wheel = <20%, full step-out = 0%', () => {
  // Solo
  const solo = makeRider({ id: 'solo', distance: 1000, lane3dM: 0 });
  computeRealistic3DDraft([solo], { instant: true });
  assert.equal(solo.draftBenefit, 0, 'solo rider receives 0% draft');

  // Tight 2nd wheel: gap = 0.25m (2.0m center-to-center with 1.75m bike length), aligned
  const lead = makeRider({ id: 'lead', distance: 1002.0, lane3dM: 0 });
  const follow = makeRider({ id: 'follow', distance: 1000.0, lane3dM: 0 });
  computeRealistic3DDraft([lead, follow], { instant: true });
  assert.ok(
    follow.draftBenefit >= 0.35 && follow.draftBenefit <= 0.42,
    `tight 2nd wheel draft expected 35-42%, got ${(follow.draftBenefit * 100).toFixed(1)}%`
  );
  assert.ok(
    Math.abs(lead.draftBenefit - 0.025) < 1e-6,
    `front rider receives +2.5% trailing pusher fill bonus, got ${(lead.draftBenefit * 100).toFixed(2)}%`
  );

  // Half-wheel lateral offset (0.5m) drops sharply below 20%
  const halfWheel = makeRider({ id: 'half', distance: 999.95, lane3dM: 0.5 }); // gap = 0.3m at lead's distance 1002.0
  computeRealistic3DDraft([lead, halfWheel], { instant: true });
  assert.ok(
    halfWheel.draftBenefit > 0.05 && halfWheel.draftBenefit < 0.20,
    `0.5m lateral offset expected <20%, got ${(halfWheel.draftBenefit * 100).toFixed(1)}%`
  );
  assert.equal(lead.draftBenefit, 0, '0.5m offset behind loses tight pusher bonus');

  // Clean step-out (>= 1.05m laterally) drops completely to 0%
  const wide = makeRider({ id: 'wide', distance: 999.95, lane3dM: 1.05 });
  computeRealistic3DDraft([lead, wide], { instant: true });
  assert.equal(wide.draftBenefit, 0, '1.05m lateral step-out yields 0% draft');
});

test('computeRealistic3DDraft: 4-deep paceline = 48-56% and longitudinal curve tapers cleanly to 0% at 11.5m', () => {
  const paceline: RiderState[] = [];
  for (let i = 0; i < 4; i++) {
    paceline.push(
      makeRider({
        id: `p-${i}`,
        distance: 2000 + (3 - i) * 2.0, // 2.0m center-to-center = 0.25m wheel-to-wheel
        lane3dM: 0.15,
      })
    );
  }
  computeRealistic3DDraft(paceline, { instant: true });
  const tailDraft = paceline[3].draftBenefit;
  assert.ok(
    tailDraft >= 0.48 && tailDraft <= 0.56,
    `4-deep paceline tail expected 48-56%, got ${(tailDraft * 100).toFixed(1)}%`
  );

  // Beyond 20.0m wheel gap tapers strictly to 0%
  const leader = makeRider({
    id: 'lon-lead',
    distance: 3000 + BIKE_LENGTH + REALISTIC_3D_MAX_GAP_M + 0.5,
    lane3dM: 0,
  });
  const farFollower = makeRider({ id: 'lon-far', distance: 3000, lane3dM: 0 });
  computeRealistic3DDraft([leader, farFollower], { instant: true });
  assert.equal(farFollower.draftBenefit, 0, 'gap > 20.0m tapers to 0%');

  // At 8.0m wheel gap, extended gentler tail retains ~11.7% (10–14%)
  const midLeader = makeRider({ id: 'lon-mid', distance: 3000 + BIKE_LENGTH + 8.0, lane3dM: 0 });
  computeRealistic3DDraft([midLeader, farFollower], { instant: true });
  assert.ok(
    farFollower.draftBenefit >= 0.10 && farFollower.draftBenefit <= 0.14,
    `expected 10-14% at 8.0m wheel gap, got ${(farFollower.draftBenefit * 100).toFixed(1)}%`
  );

  // At 16.5m wheel gap (inside the extended 15.5–20.0m taper zone), wake still provides subtle shelter
  const tailLeader = makeRider({ id: 'lon-tail', distance: 3000 + BIKE_LENGTH + 16.5, lane3dM: 0 });
  computeRealistic3DDraft([tailLeader, farFollower], { instant: true });
  assert.ok(
    farFollower.draftBenefit > 0.01 && farFollower.draftBenefit < 0.07,
    `expected subtle 1-7% wake at 16.5m extended tail, got ${(farFollower.draftBenefit * 100).toFixed(1)}%`
  );
});

test('computeRealistic3DDraft: deep flanked peloton reaches 65-78% (capped 0.78) while outer flank stays more exposed', () => {
  const pack: RiderState[] = [];
  const laneCols = [-2.0, -1.0, 0, 1.0, 2.0];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < laneCols.length; col++) {
      pack.push(
        makeRider({
          id: `r-${row}-${col}`,
          distance: 5000 + (4 - row) * 2.1, // row 0 is front, row 4 is back
          lane3dM: laneCols[col],
        })
      );
    }
  }

  computeRealistic3DDraft(pack, { instant: true });

  const centerProtected = pack.find((r) => r.id === 'r-4-2')!;
  const outerEdge = pack.find((r) => r.id === 'r-4-4')!;

  assert.ok(
    centerProtected.draftBenefit >= 0.65 && centerProtected.draftBenefit <= 0.78,
    `deep mid-pack shelter expected 65-78%, got ${(centerProtected.draftBenefit * 100).toFixed(1)}%`
  );
  assert.ok(
    centerProtected.draftBenefit > outerEdge.draftBenefit + 0.06,
    `center pocket (${(centerProtected.draftBenefit * 100).toFixed(1)}%) beats outer edge (${(outerEdge.draftBenefit * 100).toFixed(1)}%)`
  );

  // Verify calculateEffectiveCda honors 0.78 max draft without clamping at 0.50
  const baseCda = 0.30;
  const deepCda = calculateEffectiveCda(baseCda, 0.75, 'hoods');
  assert.ok(Math.abs(deepCda - 0.30 * 0.25) < 1e-6);
});

test('computeRealistic3DDraft: smoothing responds decisively on step-out and supports crosswindSkew', () => {
  const lead = makeRider({ id: 'sw-lead', distance: 1002.0, lane3dM: 0 });
  const follow = makeRider({ id: 'sw-follow', distance: 1000.0, lane3dM: 0, draftBenefit: 0.387 });

  // Step cleanly out into wind: after 0.3s (18 frames at 60Hz) draft drops > 80% of initial shelter
  follow.lane3dM = 1.25;
  for (let f = 0; f < 18; f++) {
    computeRealistic3DDraft([lead, follow], { dtSeconds: 1 / 60 });
  }
  assert.ok(
    follow.draftBenefit < 0.075,
    `stepping out drops draft decisively within 0.3s, got ${(follow.draftBenefit * 100).toFixed(1)}%`
  );

  // Crosswind skew test: gap = 2.25m (dLong = 4.0m), crosswindSkew = 0.25 shifts wake +0.5625m
  const cwLead = makeRider({ id: 'cw-lead', distance: 1004.0, lane3dM: 0 });
  const cwEchelon = makeRider({ id: 'cw-ech', distance: 1000.0, lane3dM: 2.25 * 0.25 });
  const cwDirect = makeRider({ id: 'cw-dir', distance: 1000.0, lane3dM: 0 });
  computeRealistic3DDraft([cwLead, cwEchelon], { instant: true, crosswindSkew: 0.25 });
  computeRealistic3DDraft([cwLead, cwDirect], { instant: true, crosswindSkew: 0.25 });
  assert.ok(
    cwEchelon.draftBenefit > cwDirect.draftBenefit + 0.08,
    `crosswind echelon wheel (${(cwEchelon.draftBenefit * 100).toFixed(1)}%) beats straight-behind (${(cwDirect.draftBenefit * 100).toFixed(1)}%)`
  );
});

test('2D fallback regression: updateAllRidersDraft(riders, { use3D: false }) preserves wide 2D cone untouched', () => {
  const a = makeRider({ id: '2d-a', distance: 1002.5, laneOffset: 0.0 });
  const b = makeRider({ id: '2d-b', distance: 1000.0, laneOffset: 0.8 }); // laneDiff = 0.8 <= FULL_DRAFT_LATERAL_CONE (0.90)

  const expected = calculateRiderDraft(b, [a, b]).draftBenefit;
  updateAllRidersDraft([a, b], { use3D: false });
  assert.equal(b.draftBenefit, expected, 'use3D: false preserves exact 2D wide-cone result');
  assert.ok(b.draftBenefit > 0.25, `2D wide cone still shields laneOffset=0.8 (${b.draftBenefit.toFixed(3)})`);

  // Auto-dispatch without lane3dM also stays 2D
  b.draftBenefit = 0;
  updateAllRidersDraft([a, b]);
  assert.equal(b.draftBenefit, expected);
});

test('evalSingleRiderWake3D matches extended ~20m wake tail with unchanged width and crosswind skew', () => {
  assert.equal(evalSingleRiderWake3D(0, 0), 0);
  assert.equal(evalSingleRiderWake3D(-0.5, 0), 0);
  assert.equal(evalSingleRiderWake3D(20.5, 0), 0);

  const tightWake = evalSingleRiderWake3D(0.2, 0);
  assert.ok(tightWake >= 0.39 && tightWake <= 0.43, `expected ~41% at 0.2m, got ${tightWake}`);

  const w05 = evalSingleRiderWake3D(0.5, 0);
  assert.ok(w05 >= 0.36 && w05 <= 0.41, `expected 36-41% at 0.5m, got ${w05}`);

  const w20 = evalSingleRiderWake3D(2.0, 0);
  assert.ok(w20 >= 0.27 && w20 <= 0.33, `expected 27-33% at 2.0m, got ${w20}`);

  const w40 = evalSingleRiderWake3D(4.0, 0);
  assert.ok(w40 >= 0.19 && w40 <= 0.24, `expected 19-24% at 4.0m, got ${w40}`);

  const w80 = evalSingleRiderWake3D(8.0, 0);
  assert.ok(w80 >= 0.10 && w80 <= 0.14, `expected 10-14% at 8.0m, got ${w80}`);

  const w15 = evalSingleRiderWake3D(15.0, 0);
  assert.ok(w15 >= 0.04 && w15 <= 0.08, `expected 4-8% at 15.0m extended tail, got ${w15}`);

  // Width unchanged: 0.55m off-wheel still drops sharply, 1.05m still strictly 0
  const offWheel055 = evalSingleRiderWake3D(0.25, 0.55);
  assert.ok(offWheel055 > 0.04 && offWheel055 < 0.18, `expected sharp penalty at 0.55m off-wheel, got ${offWheel055}`);

  const clearStepOut = evalSingleRiderWake3D(0.25, 1.05);
  assert.equal(clearStepOut, 0, 'outside 2.6 * wakeHalfWidthM yields strictly 0');

  const centeredCross = evalSingleRiderWake3D(2.25, 0, 0);
  const skewedEchelon = evalSingleRiderWake3D(2.25, -2.25 * 0.25, 0.25);
  assert.ok(Math.abs(skewedEchelon - centeredCross) < 1e-9);
});

test('computeRealistic3DDraft reads dist3dM over 1D distance when populated and reverts when cleared', () => {
  const lead = makeRider({
    id: 'd3d-lead',
    distance: 2000.0,
    dist3dM: 2000.6,
    lane3dM: 0,
  });
  const follow = makeRider({
    id: 'd3d-follow',
    distance: 2000.0,
    dist3dM: 1998.5, // dLong3d = 2.10m => gap = 0.35m
    lane3dM: 0,
  });

  computeRealistic3DDraft([lead, follow], { instant: true });
  assert.ok(
    follow.draftBenefit >= 0.35 && follow.draftBenefit <= 0.42,
    `slot-breathed dist3dM spacing gives full draft (${(follow.draftBenefit * 100).toFixed(1)}%)`
  );

  // Clearing dist3dM reverts to raw 1D distance (where both riders sit at 2000.0)
  lead.dist3dM = undefined;
  follow.dist3dM = undefined;
  computeRealistic3DDraft([lead, follow], { instant: true });
  assert.equal(follow.draftBenefit, 0);
});

test('apply3DSoftWheelLockAndBlocking: blocks sub-threshold acceleration behind wheel and releases on pro surge (player & AI)', () => {
  const dt = 1 / 60;
  const leader = makeRider({
    id: 'wl-lead',
    distance: 1002.15, // 0.40m wheel gap ahead of follower
    speed: 12.5,
    power: 350,
    pacelinePhase: 'pulling',
    lane3dM: 0,
    lastAccelMps2: 0.0,
  });
  const playerFollower = makeRider({
    id: 'wl-player',
    isPlayer: true,
    controlMode: 'manual',
    distance: 1000.0,
    speed: 12.85, // mild +0.35 m/s cruise ripple
    power: 300,
    pacelinePhase: 'following',
    lane3dM: 0.05,
    lastAccelMps2: 0.08, // below 0.18 m/s^2 breakout threshold
  });

  for (let f = 0; f < 30; f++) {
    leader.distance += leader.speed * dt;
    playerFollower.speed += playerFollower.lastAccelMps2! * dt;
    playerFollower.distance += playerFollower.speed * dt;
    apply3DSoftWheelLockAndBlocking([leader, playerFollower], dt);
  }

  assert.equal(playerFollower.isWheelLocked3D, true, 'sub-threshold follower remains softly wheel-locked');
  assert.equal(playerFollower.wheelLockLeaderId, 'wl-lead');
  const blockedWheelGap = leader.distance - playerFollower.distance - BIKE_LENGTH;
  assert.ok(
    blockedWheelGap >= 0.12 && blockedWheelGap <= 0.65,
    `blocked follower holds snug rear-wheel gap without clipping (${blockedWheelGap.toFixed(2)}m)`
  );
  assert.ok(
    playerFollower.speed <= leader.speed + 0.15,
    `blocked follower speed (${playerFollower.speed.toFixed(2)}) matches leader (${leader.speed.toFixed(2)})`
  );

  // Now put in a noticeable surge above breakout threshold -> releases lock cleanly
  playerFollower.lastAccelMps2 = WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2 + 0.06; // 0.24 m/s^2
  for (let f = 0; f < 60; f++) {
    leader.distance += leader.speed * dt;
    playerFollower.speed += playerFollower.lastAccelMps2! * dt;
    playerFollower.distance += playerFollower.speed * dt;
    apply3DSoftWheelLockAndBlocking([leader, playerFollower], dt);
  }

  assert.equal(playerFollower.isWheelLocked3D, false, 'noticeable surge breaks soft wheel lock');
  assert.ok((playerFollower.wheelLockBreakoutTimer ?? 0) > 0, 'breakout cooldown active after surge');
  assert.ok(
    playerFollower.speed > leader.speed + 0.18,
    `broken-out rider accelerates freely past leader (${playerFollower.speed.toFixed(2)} vs ${leader.speed.toFixed(2)})`
  );

  // Coasting / dropping rider is NOT artificially towed -> opens gap >= 0.90m naturally
  const aiLead = makeRider({
    id: 'drop-lead',
    distance: 2002.15,
    speed: 13.0,
    power: 360,
    pacelinePhase: 'pulling',
    lane3dM: 0,
    lastAccelMps2: 0.0,
  });
  const aiCoaster = makeRider({
    id: 'drop-ai',
    distance: 2000.0,
    speed: 12.6,
    power: 40, // coasting below 32% CP
    pacelinePhase: 'following',
    lane3dM: 0,
    lastAccelMps2: -0.35,
  });
  for (let f = 0; f < 120; f++) {
    aiLead.distance += aiLead.speed * dt;
    aiCoaster.speed = Math.max(8.0, aiCoaster.speed + aiCoaster.lastAccelMps2! * dt);
    aiCoaster.distance += aiCoaster.speed * dt;
    apply3DSoftWheelLockAndBlocking([aiLead, aiCoaster], dt);
  }
  const openGap = aiLead.distance - aiCoaster.distance - BIKE_LENGTH;
  assert.ok(openGap > 1.5, `coasting rider opens a genuine gap (${openGap.toFixed(2)}m)`);
});


