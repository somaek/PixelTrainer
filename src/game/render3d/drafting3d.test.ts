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
  stepPhysics,
} from '../physics.ts';
import { updateWPrimeBalance } from '../physiology.ts';
import { stepAiPowerRamp } from '../ai.ts';
import {
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
  computeRealistic3DDraft,
  evalSingleRiderWake3D,
  REALISTIC_3D_MAX_GAP_M,
  updateAllRidersDraft,
  WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2,
} from '../drafting.ts';
import { PackPositioning3D } from './packPositioning3d.ts';
import { CourseSpline3D } from './courseSpline3d.ts';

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
    lane3dM: 0,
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

test('computeRealistic3DDraft: 4-deep paceline gains stronger stacked draft and longitudinal curve tapers cleanly to 0% at 40m', () => {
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
    tailDraft >= 0.56 && tailDraft <= 0.66,
    `4-deep paceline tail expected 56-66% with 2x stretched wake, got ${(tailDraft * 100).toFixed(1)}%`
  );

  // Beyond 40.0m wheel gap tapers strictly to 0%
  const leader = makeRider({
    id: 'lon-lead',
    distance: 3000 + BIKE_LENGTH + REALISTIC_3D_MAX_GAP_M + 0.5,
    lane3dM: 0,
  });
  const farFollower = makeRider({ id: 'lon-far', distance: 3000, lane3dM: 0 });
  computeRealistic3DDraft([leader, farFollower], { instant: true });
  assert.equal(farFollower.draftBenefit, 0, 'gap > 40.0m tapers to 0%');

  // At 16.0m wheel gap (2x old 8.0m), stretched wake retains ~11.7% (10-14%)
  const midLeader = makeRider({ id: 'lon-mid', distance: 3000 + BIKE_LENGTH + 16.0, lane3dM: 0 });
  computeRealistic3DDraft([midLeader, farFollower], { instant: true });
  assert.ok(
    farFollower.draftBenefit >= 0.10 && farFollower.draftBenefit <= 0.14,
    `expected 10-14% at 16.0m wheel gap, got ${(farFollower.draftBenefit * 100).toFixed(1)}%`
  );

  // At 33.0m wheel gap (inside the 31.0-40.0m taper zone), wake still provides subtle shelter
  const tailLeader = makeRider({ id: 'lon-tail', distance: 3000 + BIKE_LENGTH + 33.0, lane3dM: 0 });
  computeRealistic3DDraft([tailLeader, farFollower], { instant: true });
  assert.ok(
    farFollower.draftBenefit > 0.01 && farFollower.draftBenefit < 0.07,
    `expected subtle 1-7% wake at 33.0m extended tail, got ${(farFollower.draftBenefit * 100).toFixed(1)}%`
  );

  // High speed stretches effective wake further on top of the doubled 2x baseline
  const fastSlowFollower = makeRider({ id: 'spd-slow', distance: 3000, lane3dM: 0, speed: 8.0, currentGradient: 0 });
  const fastHighFollower = makeRider({ id: 'spd-fast', distance: 3000, lane3dM: 0, speed: 15.0, currentGradient: 0 });
  const fastLeader = makeRider({ id: 'spd-lead', distance: 3000 + BIKE_LENGTH + 20.0, lane3dM: 0, speed: 15.0 });
  computeRealistic3DDraft([fastLeader, fastSlowFollower], { instant: true });
  computeRealistic3DDraft([fastLeader, fastHighFollower], { instant: true });
  assert.ok(
    fastHighFollower.draftBenefit > fastSlowFollower.draftBenefit,
    `higher speed must still stretch draft further on top of 2x baseline (fast=${(fastHighFollower.draftBenefit * 100).toFixed(1)}% vs slow=${(fastSlowFollower.draftBenefit * 100).toFixed(1)}%)`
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

test('evalSingleRiderWake3D matches doubled 40m wake tail with exact max width preserved and crosswind skew', () => {
  assert.equal(evalSingleRiderWake3D(0, 0), 0);
  assert.equal(evalSingleRiderWake3D(-0.5, 0), 0);
  assert.equal(evalSingleRiderWake3D(40.5, 0), 0);

  const tightWake = evalSingleRiderWake3D(0.4, 0);
  assert.ok(tightWake >= 0.39 && tightWake <= 0.43, `expected ~41% at 0.4m, got ${tightWake}`);

  const w10 = evalSingleRiderWake3D(1.0, 0);
  assert.ok(w10 >= 0.36 && w10 <= 0.41, `expected 36-41% at 1.0m, got ${w10}`);

  const w40 = evalSingleRiderWake3D(4.0, 0);
  assert.ok(w40 >= 0.27 && w40 <= 0.33, `expected 27-33% at 4.0m (2x old 2m), got ${w40}`);

  const w80 = evalSingleRiderWake3D(8.0, 0);
  assert.ok(w80 >= 0.19 && w80 <= 0.24, `expected 19-24% at 8.0m (2x old 4m), got ${w80}`);

  const w160 = evalSingleRiderWake3D(16.0, 0);
  assert.ok(w160 >= 0.10 && w160 <= 0.14, `expected 10-14% at 16.0m (2x old 8m), got ${w160}`);

  const w300 = evalSingleRiderWake3D(30.0, 0);
  assert.ok(w300 >= 0.04 && w300 <= 0.08, `expected 4-8% at 30.0m (2x old 15m), got ${w300}`);

  // Max tail width preserved exactly (at 40m: 0.38 + 0.036 * 40 = 1.82m; 2.6 * 1.82 = 4.732m cutoff)
  assert.ok(evalSingleRiderWake3D(39.0, 1.8) > 0, 'within unchanged max half-width at 39m');
  assert.equal(evalSingleRiderWake3D(39.0, 4.8), 0, 'outside 2.6 * 1.82m tail cutoff yields strictly 0');

  // Close-wheel width unchanged: 0.55m off-wheel still drops sharply, 1.05m still strictly 0
  const offWheel055 = evalSingleRiderWake3D(0.25, 0.55);
  assert.ok(offWheel055 > 0.04 && offWheel055 < 0.18, `expected sharp penalty at 0.55m off-wheel, got ${offWheel055}`);

  const clearStepOut = evalSingleRiderWake3D(0.25, 1.05);
  assert.equal(clearStepOut, 0, 'outside 2.6 * wakeHalfWidthM yields strictly 0');

  const centeredCross = evalSingleRiderWake3D(4.5, 0, 0);
  const skewedEchelon = evalSingleRiderWake3D(4.5, -4.5 * 0.25, 0.25);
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

test('applyBlockedPowerGovernor: Pass-First keeps open-seam power unclamped, while truly boxed-in riders preserve W\' and release when clear', () => {
  const dt = 1 / 30;
  const blocker = makeRider({
    id: 'gov-blocker',
    distance: 1002.45, // wheel gap = 2.45 - 1.75 = 0.70m <= 1.80m
    speed: 12.0,
    power: 280,
    targetPower: 280,
    lane3dM: 0.0,
    draftBenefit: 0,
  });
  const leftWall = makeRider({
    id: 'gov-wall-l',
    distance: 1000.2,
    speed: 12.0,
    power: 260,
    targetPower: 260,
    lane3dM: -0.75,
  });
  const rightWall = makeRider({
    id: 'gov-wall-r',
    distance: 1000.2,
    speed: 12.0,
    power: 260,
    targetPower: 260,
    lane3dM: 0.95,
  });

  const boxedRider = makeRider({
    id: 'gov-boxed',
    distance: 1000.0,
    speed: 12.0,
    power: 920,
    targetPower: 920,
    criticalPower: 350,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    lane3dM: 0.25, // inside +/-0.60m lateral hitbox and walled in on both sides
    draftBenefit: 0.42,
    targetRole: 'attack',
  });

  // 1. Truly boxed-in (front blocker + left & right walls): power throttled down to match blocker, desiredPowerWatts preserved, zero W' burned
  for (let s = 0; s < 90; s++) {
    boxedRider.desiredPowerWatts = boxedRider.targetPower;
    boxedRider.power = stepAiPowerRamp({
      currentPowerWatts: boxedRider.power,
      targetPowerWatts: boxedRider.targetPower,
      dtSeconds: dt,
      criticalPowerWatts: boxedRider.criticalPower,
      maxSprintPowerWatts: boxedRider.maxSprintPower,
      targetRole: boxedRider.targetRole,
      posture: boxedRider.posture,
    });
    applyBlockedPowerGovernor([blocker, leftWall, rightWall, boxedRider]);

    const wRes = updateWPrimeBalance({
      currentWPrime: boxedRider.wPrimeBal,
      wPrimeMax: boxedRider.wPrimeMax,
      criticalPower: boxedRider.criticalPower,
      powerWatts: boxedRider.power,
      dtSeconds: dt,
      glycogenPercent: boxedRider.glycogenPercent,
    });
    boxedRider.wPrimeBal = wRes.newWPrime;
  }

  assert.equal(boxedRider.isBlockedPowerGoverned, true, 'governor active while truly boxed in on both sides');
  assert.equal(boxedRider.isBoxedIn, true, 'boxed-in flag set when walled on both sides');
  assert.equal(boxedRider.blockedByRiderId, 'gov-blocker');
  assert.equal(boxedRider.desiredPowerWatts, 920, 'desired effort remains decoupled at 920W');
  assert.ok(
    boxedRider.power < boxedRider.criticalPower,
    `applied power (${Math.round(boxedRider.power)}W) clamped below CP (${boxedRider.criticalPower}W) to match blocker speed`
  );
  assert.equal(
    boxedRider.wPrimeBal,
    20000,
    `zero W' burned in the wheels while boxed in (${boxedRider.wPrimeBal} / 20000)`
  );

  // 2. Blocker far ahead (> 1.8m ahead of front wheel) -> governor does NOT trigger
  blocker.distance = 1000.0 + BIKE_LENGTH + 2.2;
  applyBlockedPowerGovernor([blocker, leftWall, rightWall, boxedRider]);
  assert.equal(boxedRider.isBlockedPowerGoverned, false, 'blocker beyond 1.8m front-wheel cone releases governor');

  // 3. Open lateral seam (remove rightWall): Pass-First keeps drive power unclamped & triggers immediate lateral pass-around!
  blocker.distance = 1002.45;
  boxedRider.lane3dM = 0.25;
  boxedRider.power = 720;
  boxedRider.desiredPowerWatts = 920;
  applyBlockedPowerGovernor([blocker, leftWall, boxedRider]);
  assert.equal(boxedRider.isBlockedPowerGoverned, false, 'Pass-First does NOT clamp drive power when right seam is open');
  assert.equal(boxedRider.isBoxedIn, false, 'isBoxedIn is false when an open passing seam exists');
  assert.equal(boxedRider.surgeSlipSide, 1, 'Pass-First immediately commits lateral pass to the open right side');
  assert.ok((boxedRider.surgeSlipTimerSec ?? 0) > 0, 'Pass-First lateral commit timer armed');

  // 4. Re-add rightWall to box in, then clear laterally beyond 0.60m -> governor releases and power ramps up smoothly
  boxedRider.surgeSlipSide = 0;
  boxedRider.surgeSlipTimerSec = 0;
  applyBlockedPowerGovernor([blocker, leftWall, rightWall, boxedRider]);
  assert.equal(boxedRider.isBlockedPowerGoverned, true);
  const throttledWatts = boxedRider.power;

  // Front wheel clears 0.60m lateral hitbox with open road
  boxedRider.lane3dM = 0.68;
  applyBlockedPowerGovernor([blocker, boxedRider]);
  assert.equal(boxedRider.isBlockedPowerGoverned, false, 'lateral clearance > 0.60m releases governor immediately');
  assert.equal(boxedRider.blockedByRiderId, null);

  for (let s = 0; s < 30; s++) {
    boxedRider.power = stepAiPowerRamp({
      currentPowerWatts: boxedRider.power,
      targetPowerWatts: boxedRider.targetPower,
      dtSeconds: dt,
      criticalPowerWatts: boxedRider.criticalPower,
      maxSprintPowerWatts: boxedRider.maxSprintPower,
      targetRole: boxedRider.targetRole,
      posture: boxedRider.posture,
    });
    applyBlockedPowerGovernor([blocker, boxedRider]);
  }
  assert.ok(
    boxedRider.power > throttledWatts + 300,
    `power ramps cleanly back up after lateral clearance (${Math.round(throttledWatts)}W -> ${Math.round(boxedRider.power)}W)`
  );
});

test('Integration: Pass-First sprinter steers around wallCenter into open right lane without governor stall and surges cleanly past', () => {
  const route = {
    id: 'gov-integ',
    name: 'Governor Integration',
    description: 'Flat sprint straight',
    theme: 'alpine' as const,
    totalDistanceKm: 5,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      { id: 's1', name: 'Straight', startKm: 0, endKm: 5, description: 'Straight tarmac', avgGradient: 0, maxGradient: 0, terrainStyle: 'steady' as const },
    ],
  };
  const spline = new CourseSpline3D(route);
  const packSolver = new PackPositioning3D();
  const dt = 1 / 30;

  const wallLeft = makeRider({
    id: 'wall-l',
    distance: 1002.3,
    speed: 12.0,
    power: 290,
    targetPower: 290,
    pacelinePhase: 'pulling',
    lane3dM: -0.75,
  });
  const wallCenter = makeRider({
    id: 'wall-c',
    distance: 1002.4,
    speed: 12.0,
    power: 290,
    targetPower: 290,
    pacelinePhase: 'pulling',
    lane3dM: 0.0,
  });
  const sprinter = makeRider({
    id: 'sprinter',
    distance: 1000.0,
    speed: 12.0,
    power: 240,
    targetPower: 950,
    desiredPowerWatts: 950,
    criticalPower: 360,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    targetRole: 'attack',
    pacelinePhase: 'following',
    lane3dM: 0.0,
    sprintElapsedSeconds: 0.2,
  });

  const riders = [wallLeft, wallCenter, sprinter];
  let triggeredPassSteer = false;
  let everGovernedWithOpenRight = false;

  for (let f = 0; f < 150; f++) {
    updateAllRidersDraft(riders, { dtSeconds: dt });

    sprinter.targetPower = 950;
    sprinter.desiredPowerWatts = 950;
    sprinter.sprintElapsedSeconds = (sprinter.sprintElapsedSeconds ?? 0) + dt;
    for (const r of riders) {
      r.desiredPowerWatts = r.targetPower;
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power,
        targetPowerWatts: r.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: r.targetRole,
        posture: r.posture,
      });
    }

    applyBlockedPowerGovernor(riders, { dtSeconds: dt });
    if ((sprinter.surgeSlipSide ?? 0) > 0) triggeredPassSteer = true;
    if (sprinter.isBlockedPowerGoverned) everGovernedWithOpenRight = true;

    for (const r of riders) {
      const wRes = updateWPrimeBalance({
        currentWPrime: r.wPrimeBal,
        wPrimeMax: r.wPrimeMax,
        criticalPower: r.criticalPower,
        powerWatts: r.physioPowerWatts ?? r.power,
        dtSeconds: dt,
        glycogenPercent: r.glycogenPercent,
      });
      r.wPrimeBal = wRes.newWPrime;
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts ?? 0)),
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }

    apply3DSoftWheelLockAndBlocking(riders, dt);
    packSolver.update(riders, spline, dt, spline.totalDistanceM, false);
  }

  assert.equal(triggeredPassSteer, true, 'Pass-First steered sprinter to open right lane immediately');
  assert.equal(everGovernedWithOpenRight, false, 'sprinter was NEVER governor-stalled with an open passing seam');
  assert.ok(sprinter.power > 750, `power ramped strongly without clamping (${Math.round(sprinter.power)}W)`);
  assert.ok(sprinter.distance > wallCenter.distance + 2.0, 'sprinter surged cleanly past blocker');
});

test('apply3DSoftWheelLockAndBlocking: 0.35m hysteresis + 0.50s dwell prevent wheel-lock ping-ponging', () => {
  const dt = 0.1;
  const leadA = makeRider({
    id: 'lead-a',
    distance: 1002.4,
    speed: 12.0,
    power: 280,
    lane3dM: 0.0,
  });
  const leadB = makeRider({
    id: 'lead-b',
    distance: 1002.2, // 0.20m closer than leadA (< 0.35m hysteresis)
    speed: 12.0,
    power: 280,
    lane3dM: 0.05,
  });
  const follower = makeRider({
    id: 'follower',
    distance: 1000.0,
    speed: 12.0,
    power: 220,
    targetRole: 'draft',
    lane3dM: 0.0,
    wheelLockLeaderId: 'lead-a',
    wheelLockDwellSec: 0.6, // dwell satisfied, still must obey 0.35m margin
  });

  apply3DSoftWheelLockAndBlocking([leadA, leadB, follower], dt);
  assert.equal(
    follower.wheelLockLeaderId,
    'lead-a',
    'keeps existing wheel-lock when challenger is only 0.20m closer (< 0.35m hysteresis)'
  );

  // Even with a 0.60m closer challenger, minimum 0.50s dwell holds the existing wheel
  leadB.distance = 1001.8; // 0.60m closer
  follower.wheelLockDwellSec = 0.20;
  apply3DSoftWheelLockAndBlocking([leadA, leadB, follower], dt);
  assert.equal(
    follower.wheelLockLeaderId,
    'lead-a',
    'keeps existing wheel-lock while dwell < 0.50s'
  );

  // Once dwell >= 0.50s AND gap advantage > 0.35m, switches cleanly and resets dwell
  follower.wheelLockDwellSec = 0.55;
  apply3DSoftWheelLockAndBlocking([leadA, leadB, follower], dt);
  assert.equal(
    follower.wheelLockLeaderId,
    'lead-b',
    'switches to challenger once dwell >= 0.50s and advantage > 0.35m'
  );
  assert.equal(follower.wheelLockDwellSec, dt, 'dwell resets on switch');
  // Verify physical wheelGap is computed from actual centerGap (1.8m - 1.75m = 0.05m)
  assert.ok(Math.abs((follower.wheelLockGapM ?? -1) - 0.05) < 0.01);
});

test('apply3DSoftWheelLockAndBlocking: eligible leader gives +0.35m tie-break preference to protectTargetKey', () => {
  const dt = 0.05;
  const rivalCloser = makeRider({
    id: 'rival-closer',
    team: 'Rival Squad',
    distance: 1002.40,
    speed: 12.0,
    power: 280,
    lane3dM: 0.0,
  });
  const protector = makeRider({
    id: 'alpha-prot',
    team: 'Team Alpha',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 1002.65, // 0.25m further ahead than rival, inside +0.35m tie-break
    speed: 12.0,
    power: 280,
    lane3dM: 0.0,
  });
  const leader = makeRider({
    id: 'alpha-leader',
    team: 'Team Alpha',
    teamRole: 'leader',
    raceMode: 'team',
    targetRole: 'draft',
    protectTargetKey: 'alpha-prot',
    distance: 1000.0,
    speed: 12.0,
    power: 220,
    lane3dM: 0.0,
  });

  apply3DSoftWheelLockAndBlocking([rivalCloser, protector, leader], dt);
  assert.equal(
    leader.wheelLockLeaderId,
    'alpha-prot',
    'leader prefers protecting domestique within +0.35m tie-break over slightly closer rival'
  );
  // Physical wheelGap must be actual distance (2.65 - 1.75 = 0.90m), NOT biased by tie-break!
  assert.ok(
    Math.abs((leader.wheelLockGapM ?? -1) - 0.90) < 0.01,
    `wheelGap uses physical centerGap (got ${leader.wheelLockGapM})`
  );
});




