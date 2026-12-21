import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MANUAL_BRAKE_CONFIG,
  createManualBrakeState,
  mergeManualAndCornerBrake,
  resetManualBrakeState,
  stepManualFeatheredBrake,
} from '../manualBraking.ts';
import { stepPhysics, BIKE_LENGTH } from '../physics.ts';
import {
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
} from '../drafting.ts';
import type { RiderState } from '../types.ts';

function makeTestRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: 'all-rounder',
    team: overrides.team ?? 'Team A',
    teamRole: 'domestique',
    isUserTeam: overrides.isUserTeam ?? false,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    distance: overrides.distance ?? 1000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 280,
    targetPower: overrides.targetPower ?? 280,
    desiredPowerWatts: overrides.desiredPowerWatts ?? 280,
    cadence: 90,
    heartRate: 145,
    criticalPower: 360,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    maxSprintPower: 1150,
    weightKg: 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.3,
    posture: 'drops',
    draftBenefit: 0.3,
    lane3dM: overrides.lane3dM ?? 0,
    currentGradient: 0,
    glycogenPercent: 100,
    hydrationPercent: 100,
    isBonked: false,
    fatigue: 0,
    isBraking: false,
    brakeIntensity: 0,
    isCornerCoasting: false,
    hasFinished: false,
    targetRole: 'draft',
    pacelinePhase: 'following',
    raceMode: 'team',
    sprintTrainStatus: 'IDLE',
    controlMode: 'manual',
    isTrainerControlled: overrides.isTrainerControlled ?? false,
    followTargetId: null,
    ...overrides,
  } as RiderState;
}

test('1. Progressive feathered brake curve starts gentle on tap, ramps smoothly when held, and releases instantly', () => {
  const state = createManualBrakeState();

  // Idle when not held
  const idle = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  assert.equal(idle.isActive, false);
  assert.equal(idle.decelMps2, 0);
  assert.equal(idle.intensity, 0);

  // Quick tap (0.05s -> 0.15s): soft feathered scrub, intensity > 0.15 for lever pose & W' scrub
  state.isHeld = true;
  const tap = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  assert.equal(tap.isActive, true);
  assert.ok(
    tap.decelMps2 >= MANUAL_BRAKE_CONFIG.minContactDecelMps2 &&
      tap.decelMps2 < MANUAL_BRAKE_CONFIG.lightFeatherDecelMps2,
    `Initial tap should be light feathering (got ${tap.decelMps2.toFixed(2)} m/s²)`
  );
  assert.ok(tap.intensity > 0.15, `Intensity (${tap.intensity.toFixed(2)}) must exceed 0.15 pose/scrub threshold`);

  // End of soft ramp-in (total 0.15s)
  const rampEnd = stepManualFeatheredBrake(state, 0.10, 12.0, false);
  assert.ok(
    Math.abs(rampEnd.decelMps2 - MANUAL_BRAKE_CONFIG.lightFeatherDecelMps2) < 0.02,
    `At 0.15s should reach lightFeatherDecelMps2 (got ${rampEnd.decelMps2.toFixed(2)})`
  );

  // Mid hold (~0.95s): noticeably firmer than initial light feather
  let mid = rampEnd;
  for (let i = 0; i < 16; i++) {
    mid = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  }
  assert.ok(
    mid.decelMps2 > rampEnd.decelMps2 + 0.5 && mid.decelMps2 < MANUAL_BRAKE_CONFIG.maxFeatherDecelMps2,
    `Mid-hold should ramp progressively (got ${mid.decelMps2.toFixed(2)} m/s²)`
  );

  // Sustained hold (>= 1.8s): reaches max feathered decel cap cleanly
  let full = mid;
  for (let i = 0; i < 25; i++) {
    full = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  }
  assert.ok(
    Math.abs(full.decelMps2 - MANUAL_BRAKE_CONFIG.maxFeatherDecelMps2) < 0.02,
    `Full hold should cap at maxFeatherDecelMps2 (got ${full.decelMps2.toFixed(2)})`
  );
  assert.equal(full.normalizedLevel, 1);

  // Instant release on keyup / reset
  resetManualBrakeState(state);
  const released = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  assert.equal(released.isActive, false);
  assert.equal(released.decelMps2, 0);
  assert.equal(released.holdSeconds, 0);

  // Disengages safely if finished or near stopped
  state.isHeld = true;
  assert.equal(stepManualFeatheredBrake(state, 0.05, 12.0, true).isActive, false);
  assert.equal(stepManualFeatheredBrake(state, 0.05, 0.2, false).isActive, false);
});

test('2. Manual feathered brake merges safely with automatic corner braking without weakening emergency corner decel', () => {
  const state = createManualBrakeState();
  state.isHeld = true;
  const lightManual = stepManualFeatheredBrake(state, 0.10, 12.0, false);

  // Stronger automatic corner brake takes precedence
  const cornerDominant = mergeManualAndCornerBrake({
    cornerDecelMps2: 4.1,
    cornerIntensity: 0.78,
    cornerIsBraking: true,
    manualBrake: lightManual,
  });
  assert.equal(cornerDominant.isBraking, true);
  assert.equal(cornerDominant.brakeDecelMps2, 4.1);
  assert.equal(cornerDominant.brakeIntensity, 0.78);

  // Stronger manual hold augments a light corner brake
  for (let i = 0; i < 36; i++) stepManualFeatheredBrake(state, 0.05, 12.0, false);
  const firmManual = stepManualFeatheredBrake(state, 0.05, 12.0, false);
  const manualDominant = mergeManualAndCornerBrake({
    cornerDecelMps2: 0.9,
    cornerIntensity: 0.2,
    cornerIsBraking: true,
    manualBrake: firmManual,
  });
  assert.equal(manualDominant.isBraking, true);
  assert.ok(manualDominant.brakeDecelMps2 > 3.0);
  assert.ok(manualDominant.brakeIntensity > 0.55);
});

test('3. Closed-loop physics: holding B on a smart trainer scrubs speed, saves W\', and releases soft wheel-lock', () => {
  const state = createManualBrakeState();
  state.isHeld = true;

  const leader = makeTestRider({
    id: 'leader',
    distance: 1000 + BIKE_LENGTH + 0.4,
    speed: 12.0,
    power: 260,
    desiredPowerWatts: 260,
  });
  const player = makeTestRider({
    id: 'player',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 1000,
    speed: 12.0,
    power: 320,
    desiredPowerWatts: 320,
    isWheelLocked3D: true,
    wheelLockLeaderId: 'leader',
  });

  const dt = 0.05;
  const startSpeed = player.speed;
  for (let step = 0; step < 24; step++) {
    // 1.2s feathered hold while still pedaling 320W on trainer
    player.power = 320;
    player.desiredPowerWatts = 320;
    const manual = stepManualFeatheredBrake(state, dt, player.speed, false);
    player.isBraking = manual.isActive;
    player.brakeIntensity = manual.intensity;
    player.isManualBraking = manual.isActive;
    player.manualBrakeLevel = manual.normalizedLevel;

    applyBlockedPowerGovernor([leader, player], { dtSeconds: dt });
    assert.equal(player.physioPowerWatts, 0, 'Manual braking must scrub physiological W\' burn to 0W');

    const phys = stepPhysics({
      speedMps: player.speed,
      powerWatts: player.power,
      totalMassKg: 77.2,
      gradient: 0,
      cdaBase: player.cdaBase,
      draftReduction: player.draftBenefit,
      posture: player.posture,
      dtSeconds: dt,
      brakeDecelMps2: manual.decelMps2,
    });
    player.lastAccelMps2 = phys.acceleration;
    player.speed = phys.nextSpeedMps;
    player.distance += phys.distanceTraveledMeters;
    leader.distance += leader.speed * dt;

    apply3DSoftWheelLockAndBlocking([leader, player], dt);
    assert.equal(player.isWheelLocked3D, false, 'Soft wheel-lock must release while holding B');
  }

  assert.ok(
    player.speed < startSpeed - 1.0,
    `Holding B for 1.0s must smoothly scrub speed even while pedaling (start=${startSpeed.toFixed(2)}, end=${player.speed.toFixed(2)})`
  );
  assert.ok(
    leader.distance - player.distance > BIKE_LENGTH + 0.9,
    'Holding B lets player drop cleanly back from a wheel ahead'
  );
});
