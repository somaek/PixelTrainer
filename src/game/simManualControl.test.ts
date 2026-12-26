/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildManualEffortPresets,
  canIssueTeamOrders,
  clampManualSimWatts,
  consumePlayerGel,
  hasPlayerOpenedAttackGapOffFront,
  isPlayerDomestiqueMode,
  resolveManualSimPower,
} from './simManualControl.ts';
import { resolveRiderStatusLabel } from './render3d/overlayHud3d.ts';
import {
  GEL_GLYCOGEN_FRACTION,
  GEL_GLYCOGEN_RESTORE_PERCENT,
  stepGelAbsorption,
} from './nutrition.ts';
import { RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'player',
    name: 'Tadej Test',
    bib: 1,
    team: 'UAE Team Emirates',
    jerseyColor: '#FFFFFF',
    accentColor: '#E52521',
    helmetColor: '#FFFFFF',
    skinTone: '#F1C27D',
    archetype: 'all-rounder',
    isPlayer: true,
    isRival: false,
    raceMode: 'team',
    teamRole: 'leader',
    weightKg: 66,
    bikeWeightKg: 6.8,
    cdaBase: 0.29,
    criticalPower: 420,
    wPrimeMax: 24000,
    wPrimeBal: 24000,
    maxSprintPower: 1180,
    glycogenMultiplier: 1.0,
    distance: 10000,
    speed: 12.0,
    power: 300,
    targetPower: 300,
    cadence: 90,
    heartRate: 145,
    glycogenPercent: 80,
    posture: 'hoods',
    draftBenefit: 0.2,
    lane3dM: 0,
    targetRole: 'draft',
    controlMode: 'manual',
    hasFinished: false,
    finishTime: undefined,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1.0,
    harmony: 100,
    attackCooldown: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    currentGradient: 0,
    pedalAngle: 0,
    gelsRemaining: 3,
    gelCooldown: 0,
    ...overrides,
  };
}

test('canIssueTeamOrders disables Team Orders for Domestiques in team races but keeps Leaders, Solo, and Group Rides enabled', () => {
  assert.equal(canIssueTeamOrders({ teamRole: 'domestique', raceMode: 'team' }), false);
  assert.equal(isPlayerDomestiqueMode({ teamRole: 'domestique', raceMode: 'team' }), true);

  assert.equal(canIssueTeamOrders({ teamRole: 'leader', raceMode: 'team' }), true);
  assert.equal(isPlayerDomestiqueMode({ teamRole: 'leader', raceMode: 'team' }), false);

  assert.equal(canIssueTeamOrders({ teamRole: undefined, raceMode: 'rivals' }), true);
  assert.equal(isPlayerDomestiqueMode({ teamRole: undefined, raceMode: 'rivals' }), false);

  // Group Ride uses keys 1-5 for training pace even if teamRole were set
  assert.equal(canIssueTeamOrders({ teamRole: 'domestique', raceMode: 'group-ride' }), true);
  assert.equal(isPlayerDomestiqueMode({ teamRole: 'domestique', raceMode: 'group-ride' }), false);

  assert.equal(canIssueTeamOrders(null), false);
});

test('buildManualEffortPresets scales Coast, Easy, CP, Attack, and Sprint to rider CP and maxSprintPower', () => {
  const presets = buildManualEffortPresets(400, 1200);
  assert.equal(presets.length, 5);
  assert.deepEqual(
    presets.map((p) => [p.id, p.watts]),
    [
      ['coast', 0],
      ['easy', 260],
      ['cp', 400],
      ['attack', 520],
      ['sprint', 1200],
    ]
  );

  // Clamps gracefully if maxSprintPower is close to CP
  const lowSprintPresets = buildManualEffortPresets(350, 400);
  assert.equal(lowSprintPresets[3].watts, 400);
  assert.equal(lowSprintPresets[4].watts, 400);
});

test('resolveManualSimPower enforces full pro physics caps for W prime exhaustion and glycogen bonk', () => {
  // Healthy rider can sprint up to maxSprintPower
  const sprint = resolveManualSimPower({
    requestedWatts: 1300,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 18000,
    glycogenPercent: 75,
    isBonked: false,
    gradient: 0.01,
    speedMps: 14.5,
  });
  assert.equal(sprint.requestedWatts, 1150);
  assert.equal(sprint.effectiveWatts, 1150);
  assert.equal(sprint.capReason, 'none');
  assert.equal(sprint.posture, 'standing');
  assert.equal(sprint.targetRole, 'attack');

  // Depleted W' (0 J) caps output at CP when requesting above CP
  const wPrimeCapped = resolveManualSimPower({
    requestedWatts: 650,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 0,
    glycogenPercent: 60,
    isBonked: false,
    gradient: 0.03,
    speedMps: 10.0,
  });
  assert.equal(wPrimeCapped.effectiveWatts, 400);
  assert.equal(wPrimeCapped.maxAllowedWatts, 400);
  assert.equal(wPrimeCapped.capReason, 'w-prime');
  assert.equal(wPrimeCapped.targetRole, 'pull');

  // Depleted W' does NOT show w-prime cap when riding below CP to recover
  const wPrimeRecovering = resolveManualSimPower({
    requestedWatts: 240,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 0,
    glycogenPercent: 60,
    isBonked: false,
    gradient: 0.0,
    speedMps: 10.5,
  });
  assert.equal(wPrimeRecovering.effectiveWatts, 240);
  assert.equal(wPrimeRecovering.capReason, 'none');
  assert.equal(wPrimeRecovering.targetRole, 'draft');

  // Glycogen depleted (0%) triggers bonk cap at 65% CP
  const glycogenBonk = resolveManualSimPower({
    requestedWatts: 400,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 20000,
    glycogenPercent: 0,
    isBonked: false,
    gradient: 0.04,
    speedMps: 8.5,
  });
  assert.equal(glycogenBonk.effectiveWatts, 260);
  assert.equal(glycogenBonk.maxAllowedWatts, 260);
  assert.equal(glycogenBonk.capReason, 'bonked');

  // Super-tuck posture on steep descent when coasting
  const coastDescent = resolveManualSimPower({
    requestedWatts: 0,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 20000,
    glycogenPercent: 90,
    isBonked: false,
    gradient: -0.06,
    speedMps: 19.0,
  });
  assert.equal(coastDescent.effectiveWatts, 0);
  assert.equal(coastDescent.posture, 'super-tuck');
});

test('clampManualSimWatts handles NaN, negative, and upper-bound values cleanly', () => {
  assert.equal(clampManualSimWatts(-50, 1100), 0);
  assert.equal(clampManualSimWatts(Number.NaN, 1100), 0);
  assert.equal(clampManualSimWatts(1400, 1100), 1100);
  assert.equal(clampManualSimWatts(387.6, 1100), 388);
});

test('consumePlayerGel queues 0.12 activeGelRemaining in gut, enforces strict 1-gel gut cap, and clears bonk gradually via stepGelAbsorption', () => {
  // Valid intake decrements gels from 2 to 1, queues activeGelRemaining = 0.12 without instant glycogen jump, shows banana emoji
  const rider = makeRider({
    glycogenPercent: 52,
    gels: 2,
    gelsRemaining: 2,
    maxGels: 2,
    activeGelRemaining: 0,
    gelCooldown: 0,
  });
  const okRes = consumePlayerGel(rider);
  assert.equal(okRes.consumed, true);
  assert.equal(okRes.reason, 'ok');
  assert.equal(okRes.queuedPercent, GEL_GLYCOGEN_RESTORE_PERCENT);
  assert.equal(rider.glycogenPercent, 52);
  assert.equal(rider.activeGelRemaining, GEL_GLYCOGEN_FRACTION);
  assert.equal(rider.gels, 1);
  assert.equal(rider.gelsRemaining, 1);
  assert.equal(rider.statusEmoji, '🍌');

  // Strict 1-gel gut cap blocks immediate second gel while activeGelRemaining > 0
  const capRes = consumePlayerGel(rider);
  assert.equal(capRes.consumed, false);
  assert.equal(capRes.reason, 'absorbing');
  assert.equal(rider.gels, 1);

  // Empty gels blocks intake
  const emptyRider = makeRider({
    glycogenPercent: 30,
    gels: 0,
    gelsRemaining: 0,
    activeGelRemaining: 0,
    gelCooldown: 0,
  });
  const emptyRes = consumePlayerGel(emptyRider);
  assert.equal(emptyRes.consumed, false);
  assert.equal(emptyRes.reason, 'empty');

  // Emergency gel during glycogen bonk queues 0.12 and clears bonk once absorbed glycogen reaches >= 5%
  const bonkedRider = makeRider({
    glycogenPercent: 0,
    isBonked: true,
    bonkTimer: 0,
    wPrimeBal: 18000,
    wPrimeMax: 24000,
    criticalPower: 380,
    power: 220,
    gels: 1,
    gelsRemaining: 1,
    activeGelRemaining: 0,
    gelCooldown: 0,
  });
  const rescueRes = consumePlayerGel(bonkedRider);
  assert.equal(rescueRes.consumed, true);
  assert.equal(bonkedRider.activeGelRemaining, GEL_GLYCOGEN_FRACTION);

  // 450 seconds of sub-CP absorption adds +6% glycogen (>= 5%) and clears the bonk
  const absorbRes = stepGelAbsorption(bonkedRider, 450);
  assert.equal(absorbRes.clearedBonk, true);
  assert.equal(bonkedRider.isBonked, false);
  assert.ok(Math.abs(bonkedRider.glycogenPercent - 6.0) < 1e-5);
});

test('hasPlayerOpenedAttackGapOffFront & resolveManualSimPower keep mid-pack surges stealth as MOVING UP until clear off the front', () => {
  const player = makeRider({ id: 'p', team: 'Team A', distance: 10002 });
  const rivalFront = makeRider({ id: 'r1', team: 'Team B', isPlayer: false, distance: 10010 });
  const mateAhead = makeRider({ id: 'm1', team: 'Team A', isPlayer: false, distance: 10004 });

  // Inside the pack: player is behind rivalFront -> no gap off the front
  assert.equal(hasPlayerOpenedAttackGapOffFront(player, [player, rivalFront, mateAhead]), false);

  const packSurge = resolveManualSimPower({
    requestedWatts: 540, // 135% of 400W CP
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 20000,
    glycogenPercent: 80,
    isBonked: false,
    gradient: 0,
    speedMps: 12.8,
    hasGapOffFront: false,
  });
  assert.equal(packSurge.targetRole, 'pull');
  assert.equal(packSurge.isMovingUp, true);

  // Just 1.5m ahead of rivalFront is still tight (< 3.5m threshold) -> not yet an attack
  player.distance = 10011.5;
  assert.equal(hasPlayerOpenedAttackGapOffFront(player, [player, rivalFront, mateAhead]), false);

  // Clear >= 3.5m ahead of rivalFront -> Attack state opens cleanly
  player.distance = 10013.6;
  assert.equal(hasPlayerOpenedAttackGapOffFront(player, [player, rivalFront, mateAhead]), true);

  const offFrontAttack = resolveManualSimPower({
    requestedWatts: 540,
    criticalPower: 400,
    maxSprintPower: 1150,
    wPrimeBal: 20000,
    glycogenPercent: 80,
    isBonked: false,
    gradient: 0,
    speedMps: 13.5,
    hasGapOffFront: true,
  });
  assert.equal(offFrontAttack.targetRole, 'attack');
  assert.equal(offFrontAttack.isMovingUp, false);
});

test('resolveRiderStatusLabel omits MOVING UP card while keeping CHASE and ATTACK distinct', () => {
  const movingUpPuller = makeRider({ targetRole: 'pull', isMovingUp: true, pacelinePhase: 'pulling' });
  assert.equal(resolveRiderStatusLabel(movingUpPuller, true), 'PULLING');

  const movingUpStealthAttack = makeRider({ targetRole: 'attack', isMovingUp: true, pacelinePhase: 'following' });
  assert.equal(resolveRiderStatusLabel(movingUpStealthAttack, true), '');

  const bridgeRider = makeRider({ targetRole: 'bridge', chaseCommitTimer: 8 });
  assert.equal(resolveRiderStatusLabel(bridgeRider, false), 'CHASE');

  const coalitionRider = makeRider({ targetRole: 'pull', chaseStatus: 'FILTERING', chaseCommitTimer: 0 });
  assert.equal(resolveRiderStatusLabel(coalitionRider, false), 'CHASE');

  const trueAttacker = makeRider({ targetRole: 'attack', isMovingUp: false });
  assert.equal(resolveRiderStatusLabel(trueAttacker, true), 'ATTACK');
});
