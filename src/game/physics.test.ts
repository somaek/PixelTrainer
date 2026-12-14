/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateGravityForce,
  calculateEffectiveCda,
  stepPhysics,
  calculateDraftFollowWattage,
  calculateSprintPower,
  computeDynamicSprintLaunchDistance,
  computeFinishLineWPrimeBudgetPower,
  FINISH_W_PRIME_TARGET_RESERVE_RATIO,
  BIKE_LENGTH,
  getCrrForRoadType,
  CRR_COBBLES,
  CRR_STERRATO,
  CRR_TARMAC,
} from './physics.ts';

import {
  updateWPrimeBalance,
  calculateWPrimeTau,
  updateMetabolism,
  getDifficultyAiDrainMultiplier,
} from './physiology.ts';

import {
  getElevationAtDistance,
  getGradientAtDistance,
  getSectorAtDistance,
  TRACK_TOTAL_DISTANCE_METERS,
  buildRouteFromSectors,
  ARDENNES_ROUTE,
  CLASSIC_ROUTE,
  ROUBAIX_ROUTE,
  STRADE_ROUTE,
  ALPINE_ROUTE,
  COASTAL_ROUTE,
  PRESET_ROUTES,
  getActiveRoute,
  setActiveRoute,
  generateElevationProfile,
} from './track.ts';

import {
  calculateRiderDraft,
  calculateMaxDraftDistance,
  calculateGroupSplitThreshold,
  partitionPelotonGroups,
  updateGroupPacelines,
  calculateTacticalWattage,
  updateTacticalLanes,
  applyPacelineCollisionAutoBrake,
  triggerChaseMotivation,
  isLaneOccupied,
  pickClearLaneOffset,
  canSafelyMergeToCenter,
} from './drafting.ts';

import { RiderState, PelotonGroup } from './types.ts';
import { updateAiRiderDecisions, isDangerousAttacker, triggerTacticalAttackResponse } from './ai.ts';

test('W Prime Bal depletes accurately when Watts exceed CP', () => {
  const currentWPrime = 20000;
  const criticalPower = 300;
  const powerWatts = 400; // 100W above CP
  const dtSeconds = 5; // 5 seconds

  const result = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax: 20000,
    criticalPower,
    powerWatts,
    dtSeconds,
  });

  // Burned 100W * 5s = 500 Joules
  assert.equal(result.deltaJoules, -500);
  assert.equal(result.newWPrime, 19500);
  assert.equal(result.isDepleted, false);
});

test('W Prime Bal reconstitutes when Watts are below CP', () => {
  const currentWPrime = 15000; // 5000J deficit
  const wPrimeMax = 20000;
  const criticalPower = 300;
  const powerWatts = 150; // 150W below CP (recovery tempo)
  const dtSeconds = 10;

  const tau = calculateWPrimeTau(criticalPower, powerWatts);
  assert.ok(tau > 100 && tau < 600, 'Tau should be reasonable recovery window');

  const result = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
  });

  assert.ok(result.deltaJoules > 0, 'WPrime should recover');
  assert.ok(result.newWPrime > 15000, 'WPrime balance should increase');
});

test('CdA is reduced in super-tuck and reduced further by draft', () => {
  const baseCda = 0.30;
  const hoodsCda = calculateEffectiveCda(baseCda, 0, 'hoods');
  assert.equal(hoodsCda, 0.30);

  const tuckCda = calculateEffectiveCda(baseCda, 0, 'super-tuck');
  assert.ok(tuckCda < hoodsCda, 'Aero tuck should reduce CdA');
  assert.equal(Math.round(tuckCda * 100) / 100, 0.21);

  // With 30% draft benefit
  const draftedCda = calculateEffectiveCda(baseCda, 0.30, 'hoods');
  assert.equal(Math.round(draftedCda * 100) / 100, 0.21);
});

test('Gravity resists uphill climbing and accelerates on mountain descent', () => {
  const totalMass = 76; // 68kg rider + 8kg bike

  // 8% steep climb
  const climbForce = calculateGravityForce(totalMass, 0.08);
  assert.ok(climbForce > 50, 'Uphill gravity force must be positive and substantial');

  // -7% downhill
  const descentForce = calculateGravityForce(totalMass, -0.07);
  assert.ok(descentForce < -50, 'Downhill gravity force must be negative (accelerating)');
});

test('Track elevation and course profile invariants for 48.5km stage', () => {
  // Sector 1: 15km Pancake Flat (0 to 15km)
  const startEle = getElevationAtDistance(0);
  assert.equal(startEle, 150, 'Start altitude should be 150m');
  const flatGrade = getGradientAtDistance(5000);
  assert.ok(Math.abs(flatGrade) < 0.005, '15km start section must be pancake flat (0% grade)');

  // Sector 2: 10km Rollers (15 to 25km)
  const rollerSector = getSectorAtDistance(20000);
  assert.equal(rollerSector.name, 'Rolling Meadows');
  const rollerGrade = getGradientAtDistance(18000);
  assert.ok(Math.abs(rollerGrade) > 0.01 && Math.abs(rollerGrade) < 0.05, 'Rollers should undulate between 2-4%');

  // Sector 3: 4km Climb at 8% (25 to 29km)
  const climbSector = getSectorAtDistance(27000);
  assert.equal(climbSector.category, 'cat2');
  const climbGrade = getGradientAtDistance(27000);
  assert.ok(Math.abs(climbGrade - 0.08) < 0.005, `Climb gradient should be 8%: got ${(climbGrade * 100).toFixed(1)}%`);

  // Summit at 29km (150m + 4000 * 0.08 = 470m)
  const summitEle = getElevationAtDistance(29000);
  assert.equal(summitEle, 470, 'Summit altitude must be exactly 470m');

  // Sector 4: 4km Descent at -8% (29 to 33km)
  const descentGrade = getGradientAtDistance(31000);
  assert.ok(Math.abs(descentGrade - (-0.08)) < 0.005, `Descent gradient should be -8%: got ${(descentGrade * 100).toFixed(1)}%`);

  // Sector 7: 500m Uphill Sprint at 10% (48 to 48.5km)
  const sprintSector = getSectorAtDistance(48200);
  assert.equal(sprintSector.category, 'sprint');
  const sprintGrade = getGradientAtDistance(48250);
  assert.ok(Math.abs(sprintGrade - 0.10) < 0.005, `Finishing ramp gradient should be 10%: got ${(sprintGrade * 100).toFixed(1)}%`);

  // Total distance
  assert.equal(TRACK_TOTAL_DISTANCE_METERS, 48500, 'Total course distance must be exactly 48.5km');
});

test('Drafting detection behind a lead rider', () => {
  const mockRiders: Partial<RiderState>[] = [
    { id: 'leader', distance: 100, speed: 10, targetRole: 'pull' },
    { id: 'chaser-close', distance: 97.6, speed: 10, targetRole: 'draft' }, // 2.4m center gap = 0.65m tire clearance = prime draft
    { id: 'dropped', distance: 75, speed: 9, targetRole: 'draft' }, // >20m gap = no draft
  ];

  const draftResultClose = calculateRiderDraft(
    mockRiders[1] as RiderState,
    mockRiders as RiderState[]
  );
  assert.ok(draftResultClose.draftBenefit > 0.25, 'Close rider gets strong draft');
  assert.equal(draftResultClose.draftingBehindId, 'leader');

  const draftResultDropped = calculateRiderDraft(
    mockRiders[2] as RiderState,
    mockRiders as RiderState[]
  );
  assert.equal(draftResultDropped.draftBenefit, 0, 'Dropped rider receives zero draft');
});

test('Peloton group partitioning splits groups on large gaps', () => {
  const mockRiders: Partial<RiderState>[] = [
    { id: 'r1', distance: 1000, speed: 11 },
    { id: 'r2', distance: 998, speed: 11 },
    { id: 'r3', distance: 996, speed: 11 },
    // 30m gap
    { id: 'r4', distance: 960, speed: 10 },
    { id: 'r5', distance: 958, speed: 10 },
  ];

  const groups = partitionPelotonGroups(mockRiders as RiderState[], 8.5);
  assert.equal(groups.length, 2, 'Should detect 2 distinct groups (Breakaway and Peloton)');
  assert.equal(groups[0].riderIds.length, 3);
  assert.equal(groups[1].riderIds.length, 2);
});

test('calculateTacticalWattage regulates power for drafting', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    name: 'Lead Rider',
    bib: 2,
    distance: 100,
    speed: 10,
    power: 300,
    weightKg: 70,
  };

  const chaser: Partial<RiderState> = {
    id: 'chaser',
    name: 'Chaser',
    bib: 1,
    distance: 97.6, // 2.4m center gap = 0.65m tire gap
    speed: 10,
    power: 240,
    weightKg: 70,
    criticalPower: 300,
    draftBenefit: 0.30,
    isBonked: false,
  };

  const all = [leader, chaser] as RiderState[];
  const groups = partitionPelotonGroups(all);

  const result = calculateTacticalWattage(chaser as RiderState, 'draft', all, groups);
  assert.ok(result.calculatedWatts > 150 && result.calculatedWatts <= 300, `Should calculate sensible drafting power: got ${result.calculatedWatts}W`);
  assert.ok(result.statusText.includes('Drafting'), 'Status should confirm drafting');
});

test('calculateTacticalWattage produces all-out time-trial effort on chase', () => {
  const leadGroupRider: Partial<RiderState> = {
    id: 'break',
    name: 'Breakaway Guy',
    bib: 5,
    distance: 500,
    speed: 11,
    power: 330,
    weightKg: 70,
  };

  const pelotonRider: Partial<RiderState> = {
    id: 'chaser',
    name: 'Player',
    bib: 1,
    distance: 400, // 100m gap to lead group
    speed: 10,
    power: 250,
    weightKg: 70,
    criticalPower: 300,
    draftBenefit: 0,
    isBonked: false,
  };

  const all = [leadGroupRider, pelotonRider] as RiderState[];
  const groups = partitionPelotonGroups(all);

  const result = calculateTacticalWattage(pelotonRider as RiderState, 'bridge', all, groups);
  // Bridge must produce all-out TT wattage (> 1.25 * CP = > 375W)
  assert.ok(result.calculatedWatts >= 375, 'Bridge wattage must be an all-out effort over CP');
  assert.ok(result.statusText.includes('Bridge'), 'Status must indicate Bridge');
});

test('updateGroupPacelines manages explicit turn queue and dynamic pull durations', () => {
  // 3 riders in a breakaway (<= 4 riders -> 4.0s pulls)
  const rider1: Partial<RiderState> = {
    id: 'r1',
    name: 'Rider 1',
    bib: 1,
    distance: 100,
    speed: 10,
    criticalPower: 300,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    isBonked: false,
    laneOffset: 0,
  };
  const rider2: Partial<RiderState> = {
    id: 'r2',
    name: 'Rider 2',
    bib: 2,
    distance: 98.8,
    speed: 10,
    criticalPower: 300,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    isBonked: false,
    laneOffset: 0,
  };
  const rider3: Partial<RiderState> = {
    id: 'r3',
    name: 'Rider 3',
    bib: 3,
    distance: 97.6,
    speed: 10,
    criticalPower: 300,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    isBonked: false,
    laneOffset: 0,
  };

  const riders = [rider1, rider2, rider3] as RiderState[];
  const groups = partitionPelotonGroups(riders);

  // Initialize paceline
  updateGroupPacelines(groups, riders, 0);

  const pState = groups[0].pacelineState;
  assert.ok(pState, 'Paceline state should be created');
  assert.equal(pState.pullDuration, 18.0, 'Small breakaway (3 riders) must have 18.0s crisp pull duration');
  assert.equal(pState.activePullerId, 'r1', 'Rider 1 on the front should be first puller');
  assert.equal(rider1.pacelinePhase, 'pulling');
  assert.equal(rider2.pacelinePhase, 'following');
  assert.equal(rider3.pacelinePhase, 'following');

  // Step 10 seconds into the pull (midway through 18s pull)
  updateGroupPacelines(groups, riders, 10.0);
  assert.equal(pState.activePullerId, 'r1');
  assert.equal(rider1.pacelinePhase, 'pulling');

  // Step past 18.0s pull duration (total 19s) -> Hand-off triggered!
  updateGroupPacelines(groups, riders, 9.0);
  assert.equal(pState.activePullerId, 'r2', 'Next rider in line takes the front');
  assert.equal(rider1.pacelinePhase, 'rotating-off', 'Rider 1 is rotating off');
  assert.equal(Math.abs(rider1.pacelineLaneTarget ?? 0), 0.84, 'Rider 1 swings wide to peel-off channel');
  assert.equal(rider1.recentSpeech, 'Rotating off!');

  // Check calculated watts for both riders during hand-off
  const r2Watts = calculateTacticalWattage(rider2 as RiderState, 'pull', riders, groups);
  assert.ok(r2Watts.calculatedWatts >= 300, 'New puller is driving in Zone 4 (>= 1.02 * CP)');
  assert.ok(r2Watts.statusText.includes('Pulling Front'));

  const r1Watts = calculateTacticalWattage(rider1 as RiderState, 'pull', riders, groups);
  assert.ok(r1Watts.calculatedWatts < 220, 'Rotating rider eases/coasts while swinging wide to drop behind working line');
  assert.ok(
    r1Watts.statusText.includes('Feathering brakes') || r1Watts.statusText.includes('Matching wheel pace'),
    `Expected brake-feathering or pace-matching status text, got "${r1Watts.statusText}"`
  );

  // Rider 1 drops back until clearing the group tail rear wheel (rider 3 is at 97.6m; rider 1 drops to 95.3m <= 97.6 - 2.2m)
  rider1.distance = 95.3;
  updateGroupPacelines(groups, riders, 1.0);
  assert.equal(rider1.pacelinePhase, 'following', 'Rider 1 has slotted back into the draft line');
  assert.equal(rider1.pacelineLaneTarget, 0.0, 'Rider 1 returns to paceline drafting lane');
  assert.equal(rider1.recentSpeech, null, 'Tail slotting speech banner must be quiet/suppressed');
});

test('Rider rotating off slots back in after 25s emergency timeout even if distance threshold not reached', () => {
  const r1: Partial<RiderState> = {
    id: 'r1',
    distance: 105,
    speed: 10,
    criticalPower: 300,
    targetRole: 'pull',
    pacelinePhase: 'rotating-off',
    rotatingTimer: 0,
    laneOffset: 0.84,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    isBonked: false,
  };
  const r2: Partial<RiderState> = {
    id: 'r2',
    distance: 100,
    speed: 10,
    criticalPower: 300,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    isBonked: false,
  };
  const r3: Partial<RiderState> = {
    id: 'r3',
    distance: 98,
    speed: 10,
    criticalPower: 300,
    targetRole: 'pull',
    pacelinePhase: 'following',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    isBonked: false,
  };

  const riders = [r1, r2, r3] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].pacelineState = {
    queue: ['r2', 'r3', 'r1'],
    activePullerId: 'r2',
    phase: 'pulling',
    phaseTimer: 0,
    pullDuration: 30,
    dropDuration: 0,
  };

  // r1 distance is still 105m (ahead of tail by 7m > 2m). Advance time past 25s emergency timeout:
  updateGroupPacelines(groups, riders, 13.0);
  assert.equal(r1.pacelinePhase, 'rotating-off', 'Still rotating off at 13s while ahead of target');
  updateGroupPacelines(groups, riders, 12.5);
  assert.equal(r1.pacelinePhase, 'following', 'Rider 1 slots back in after 25 second emergency timeout');
  assert.equal(r1.pacelineLaneTarget, 0.0);
});

test('calculateDraftFollowWattage matches leader speed smoothly at 2.4m center drafting gap (0.65m tire clearance)', () => {
  const result = calculateDraftFollowWattage({
    followerSpeedMps: 11.0, // 39.6 km/h
    leaderSpeedMps: 11.0,   // Identical speed
    gapMeters: BIKE_LENGTH + 0.65, // Target 2.40m sweet spot (0.65m tire clearance)
    totalMassKg: 76,
    gradient: 0.0,
    cdaBase: 0.31,
    draftReduction: 0.32,   // Full single wheel draft
    posture: 'hoods',
    criticalPower: 320,
    wPrimeBal: 20000,
    isBonked: false,
  });

  // At steady state matched speed and target gap, desired acceleration is ~0
  assert.ok(Math.abs(result.desiredAccel) < 0.05, 'Desired acceleration at steady-state must be near 0');
  // Power required to hold 11 m/s (39.6 km/h) on flat road in 32% draft is ~180W-230W
  assert.ok(result.targetWatts > 150 && result.targetWatts < 260, `Power should be realistic draft watts: ${result.targetWatts}W`);
  assert.equal(result.status, 'matching');
});

test('calculateDraftFollowWattage freewheels and feathers brakes when closing too fast or dangerously close', () => {
  // Follower is going faster (11.5 m/s vs 10.0 m/s) and is within the 0.30m tire clearance buffer (gap 2.0m <= 1.75 + 0.30)
  const result = calculateDraftFollowWattage({
    followerSpeedMps: 11.5,
    leaderSpeedMps: 10.0,
    gapMeters: 2.0, // 0.25m tire clearance <= 0.30m
    totalMassKg: 76,
    gradient: 0.0,
    cdaBase: 0.31,
    draftReduction: 0.32,
    posture: 'hoods',
    criticalPower: 320,
  });

  assert.ok(result.desiredAccel < -0.5, 'Must command negative deceleration to avoid rear-ending leader');
  assert.equal(result.targetWatts, 0, 'Must command 0W freewheeling/braking when too close');
  assert.equal(result.status, 'braking');
});

test('calculateDraftFollowWattage commands controlled surge watts when gap opens to 5.0m', () => {
  const result = calculateDraftFollowWattage({
    followerSpeedMps: 10.5,
    leaderSpeedMps: 11.0, // Leader pulling away slightly
    gapMeters: 5.0,       // Center gap has opened to 5.0m (3.25m tire clearance)
    totalMassKg: 76,
    gradient: 0.0,
    cdaBase: 0.31,
    draftReduction: 0.15,
    posture: 'hoods',
    criticalPower: 320,
    wPrimeBal: 20000,
  });

  assert.ok(result.desiredAccel > 0.5, 'Desired accel must be positive to close the gap');
  assert.ok(result.targetWatts > 320, 'Surge watts should exceed critical power to bridge');
  assert.equal(result.status, 'surging');
});

test('calculateTacticalWattage in draft mode uses closed-loop speed-matching', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    name: 'Laurent Fignon',
    bib: 5,
    distance: 101.0,
    speed: 11.0,
    power: 280,
    weightKg: 68,
    bikeWeightKg: 8,
    pacelinePhase: 'following',
    laneOffset: 0.0,
  };
  const follower: Partial<RiderState> = {
    id: 'follow',
    name: 'You (Player)',
    bib: 1,
    distance: 98.6, // 2.4m center gap = 0.65m tire gap
    speed: 11.0,     // Matched speed
    power: 210,
    criticalPower: 320,
    weightKg: 68,
    bikeWeightKg: 8,
    cdaBase: 0.31,
    draftBenefit: 0.32,
    currentGradient: 0.0,
    posture: 'hoods',
    wPrimeBal: 20000,
    isBonked: false,
    pacelinePhase: 'following',
    laneOffset: 0.0,
  };

  const riders = [leader, follower] as RiderState[];
  const groups = partitionPelotonGroups(riders);

  const tacticalWatts = calculateTacticalWattage(follower as RiderState, 'draft', riders, groups);
  assert.ok(tacticalWatts.calculatedWatts > 160 && tacticalWatts.calculatedWatts < 250, 'Drafting wattage matches speed smoothly');
  assert.ok(tacticalWatts.statusText.includes('Drafting #5 Laurent'));
  assert.equal(tacticalWatts.tetheredRiderName, 'Laurent Fignon');
});

test('applyPacelineCollisionAutoBrake smoothly decelerates closing follower without teleporting distance', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    distance: 100.0,
    speed: 10.0,
    power: 250,
    laneOffset: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  };
  const follower: Partial<RiderState> = {
    id: 'follow',
    distance: 98.2, // 1.8m center gap (< 2.05m MIN_CENTER_DISTANCE for 1.75m bike)
    speed: 11.2,    // Faster than leader
    power: 310,
    laneOffset: 0.0,// Same lane
    pacelinePhase: 'following',
    targetRole: 'draft',
    controlMode: 'tactical',
  };

  const riders = [leader as RiderState, follower as RiderState];
  const initialSpeed = follower.speed!;

  // Step 15 simulation ticks (0.25s): follower smoothly matches leader speed & gently slides out laterally
  for (let i = 0; i < 15; i++) {
    applyPacelineCollisionAutoBrake(riders, 1 / 60);
  }

  // Distance is NEVER snapped/teleported backward!
  assert.equal(follower.distance, 98.2);
  // Speed is smoothly trimmed toward leader speed (down from 11.2 to ~10.0)
  assert.ok(follower.speed! < initialSpeed - 0.8 && follower.speed! <= 10.1, `Expected smooth decel near 10.0, got ${follower.speed}`);
  // Power is smoothly modulated down toward leader power
  assert.ok(follower.power! < 275, `Expected smooth power match near 250W, got ${follower.power}`);
  // Gentle lateral echelon slide begins unstacking deep overlap (< 1.85m)
  assert.ok(Math.abs(follower.laneOffset!) > 0.05, `Expected gentle lateral unstacking slide, got ${follower.laneOffset}`);
});

test('applyPacelineCollisionAutoBrake is bypassed for attacking and pulling riders', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    distance: 100.0,
    speed: 10.0,
    power: 250,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'pull',
  };
  const attacker: Partial<RiderState> = {
    id: 'attacker',
    distance: 98.5, // 1.5m gap (< 2.05m)
    speed: 13.5,    // High attack speed
    power: 550,
    laneOffset: -0.65, // Upper lane
    pacelinePhase: 'solo',
    targetRole: 'attack',
  };
  const puller: Partial<RiderState> = {
    id: 'puller',
    distance: 98.4,
    speed: 11.5,
    power: 380,
    laneOffset: 0.0,
    pacelinePhase: 'pulling', // In pulling state advancing to front
    targetRole: 'pull',
  };

  const riders = [leader as RiderState, attacker as RiderState, puller as RiderState];
  applyPacelineCollisionAutoBrake(riders);

  // Attacker not clamped
  assert.equal(attacker.distance, 98.5);
  assert.equal(attacker.speed, 13.5);

  // Puller not clamped
  assert.equal(puller.distance, 98.4);
  assert.equal(puller.speed, 11.5);
});

test('updateTacticalLanes swings attackers to upper lane (-0.65) and re-centers at 10m off front', () => {
  const leadRider: Partial<RiderState> = {
    id: 'peloton-lead',
    distance: 100.0,
    laneOffset: 0.0,
  };
  const attackerMakingMove: Partial<RiderState> = {
    id: 'att-1',
    distance: 104.0, // Only 4m off front (< 10m)
    laneOffset: 0.0,
    targetRole: 'attack',
  };
  const attackerClear: Partial<RiderState> = {
    id: 'att-2',
    distance: 112.0, // 12m off front (>= 10m)
    laneOffset: -0.65,
    targetRole: 'attack',
  };

  const riders = [leadRider as RiderState, attackerMakingMove as RiderState, attackerClear as RiderState];
  const groups = partitionPelotonGroups(riders);
  updateTacticalLanes(riders, groups);

  assert.equal(attackerMakingMove.pacelineLaneTarget, -0.65, 'Attacker making move swings into upper lane');
  assert.equal(attackerClear.pacelineLaneTarget, 0.0, 'Attacker 10m clear re-centers into main lane');
});

test('small group paceline rotation requires dropping behind at least 1 in-line rider before slotting back in', () => {
  const riderA: Partial<RiderState> = {
    id: 'rider-a',
    distance: 100.5,
    speed: 10.0,
    power: 240,
    laneOffset: 0.70,
    pacelinePhase: 'rotating-off',
    rotatingTimer: 1.0,
    targetRole: 'pull',
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    criticalPower: 300,
    isBonked: false,
  };
  const riderB: Partial<RiderState> = {
    id: 'rider-b',
    distance: 100.0, // Rider B is still behind Rider A (A has not dropped behind B yet)
    speed: 10.5,
    power: 310,
    laneOffset: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    criticalPower: 300,
    isBonked: false,
  };

  const riders = [riderA as RiderState, riderB as RiderState];
  const groups = partitionPelotonGroups(riders);
  // Ensure pacelineState queue is initialized
  groups[0].pacelineState = {
    queue: ['rider-b', 'rider-a'],
    activePullerId: 'rider-b',
    phase: 'pulling',
    phaseTimer: 5.0,
    pullDuration: 30.0,
    dropDuration: 0,
  };

  updateGroupPacelines(groups, riders, 0.1);

  // Rider A is still ahead of Rider B, so cannot slot in! Must remain rotating-off
  assert.equal(riderA.pacelinePhase, 'rotating-off');
  assert.equal(Math.abs(riderA.pacelineLaneTarget ?? 0), 0.84);

  // Rider B pulls ahead to 105.0m. At 103.5m (1.5m behind B < 1.75m BIKE_LENGTH),
  // Rider A's front wheel has not yet cleared Rider B's rear wheel:
  riderB.distance = 105.0;
  riderA.distance = 103.5;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(riderA.pacelinePhase, 'rotating-off', 'Must remain rotating off until front wheel clears rear wheel');

  // Now Rider A drops to 102.7m (2.3m behind B >= 2.2m) and slides back from drop lane into working lane:
  riderA.distance = 102.7;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(riderA.pacelineRotationState, 'REJOINING');
  assert.equal(riderA.pacelineLaneTarget, 0.0);
  riderA.laneOffset = 0.05;
  updateGroupPacelines(groups, riders, 0.1);

  // Now Rider A has cleared Rider B's rear wheel and reached workingLaneX (< 0.2m)!
  assert.equal(riderA.pacelinePhase, 'following');
  assert.equal(riderA.pacelineRotationState, 'WORKING_LINE');
  assert.equal(riderA.pacelineLaneTarget, 0.0);
  assert.ok(!riderA.recentSpeech, 'Tail slotting speech banner must be quiet/suppressed');
});

test('group harmony drains when puller ratio < 80% and recharges when >= 80% (halved rate)', () => {
  // Group of 5 riders: only 2 taking pulls (40% puller ratio, < 80%)
  const r1: Partial<RiderState> = { id: 'r1', distance: 100, targetRole: 'pull', harmony: 100 };
  const r2: Partial<RiderState> = { id: 'r2', distance: 98, targetRole: 'pull', harmony: 100 };
  const r3: Partial<RiderState> = { id: 'r3', distance: 96, targetRole: 'draft', harmony: 100 };
  const r4: Partial<RiderState> = { id: 'r4', distance: 94, targetRole: 'draft', harmony: 100 };
  const r5: Partial<RiderState> = { id: 'r5', distance: 92, targetRole: 'draft', harmony: 100 };

  const riders = [r1, r2, r3, r4, r5] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 100;

  // Step 2 seconds: pullerRatio = 2/5 = 0.40. Halved drain rate = (0.80 - 0.40) * 2.5 = 1.0 pts/sec.
  // In 2.0 seconds: 100 - (1.0 * 2.0) = 98.0 pts.
  updateGroupPacelines(groups, riders, 2.0);

  assert.equal(groups[0].pullerRatio, 0.4);
  assert.equal(Math.round(groups[0].harmony! * 10) / 10, 98.0);
  assert.equal(Math.round(r1.harmony! * 10) / 10, 98.0);
  assert.equal(Math.round(r2.harmony! * 10) / 10, 98.0);

  // Now 4 of 5 pull (80% puller ratio): harmony should recharge (+0.5 pts/sec)
  r3.targetRole = 'pull';
  r4.targetRole = 'pull';
  updateGroupPacelines(groups, riders, 2.0);

  // Recharged 2.0s * 0.5 = +1.0 pt -> 98.0 + 1.0 = 99.0 pts
  assert.equal(groups[0].pullerRatio, 0.8);
  assert.equal(Math.round(groups[0].harmony! * 10) / 10, 99.0);
});

test('sit-in riders stay at 100% harmony while rotate & pull riders experience harmony drain', () => {
  const puller: Partial<RiderState> = { id: 'puller', distance: 100, targetRole: 'pull', harmony: 100 };
  const sitIn1: Partial<RiderState> = { id: 'sitin1', distance: 98, targetRole: 'draft', harmony: 100 };
  const sitIn2: Partial<RiderState> = { id: 'sitin2', distance: 96, targetRole: 'draft', harmony: 100 };

  const riders = [puller, sitIn1, sitIn2] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 60; // Group harmony has dropped

  updateGroupPacelines(groups, riders, 1.0);

  // Sit in riders remain 100% content
  assert.equal(sitIn1.harmony, 100);
  assert.equal(sitIn2.harmony, 100);

  // Puller bears the brunt of the low harmony
  assert.ok(puller.harmony! < 60, 'Puller harmony should reflect strained group');
});

test('AI pullers show angry emoji badge below 50 harmony and launch attack or strike below 25', () => {
  const angryPuller: Partial<RiderState> = {
    id: 'ai-sven',
    bib: 7, // odd bib -> attack on <25
    archetype: 'puncheur',
    distance: 28000,
    speed: 10.0,
    power: 280,
    criticalPower: 320,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    harmony: 45, // < 50 harmony
    statusEmoji: null,
    recentSpeech: null,
  };

  const lazySitIn: Partial<RiderState> = {
    id: 'ai-lazy',
    bib: 33,
    distance: 27997,
    targetRole: 'draft',
    harmony: 100,
  };

  const riders = [angryPuller, lazySitIn] as RiderState[];
  const groups = partitionPelotonGroups(riders);

  // At 45 harmony, AI puller gets angry badge
  const decision45 = updateAiRiderDecisions(angryPuller as RiderState, riders, groups, 1.0);
  assert.equal(decision45.triggerEmoji, '😠', 'Should show angry emoji badge below 50 harmony');

  // Below 25 harmony: Sven has odd bib and good W' -> must launch attack out of frustration
  angryPuller.harmony = 20;
  const decision20 = updateAiRiderDecisions(angryPuller as RiderState, riders, groups, 1.0);
  assert.equal(decision20.role, 'attack', 'Should launch attack when harmony is critical (<25)');
  assert.equal(decision20.triggerEmoji, '😠');
  assert.ok(decision20.speech?.includes("dragging everyone"), 'Speech should reflect frustration');

  // Even-bibbed rider below 25 harmony goes on strike and refuses to pull (sits in)
  const strikePuller: Partial<RiderState> = {
    id: 'ai-lars',
    bib: 12, // even bib -> strike on <25
    archetype: 'rouleur',
    distance: 28000,
    speed: 10.0,
    power: 280,
    criticalPower: 320,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    harmony: 20,
    statusEmoji: null,
    recentSpeech: null,
  };

  const strikeRiders = [strikePuller, lazySitIn] as RiderState[];
  const strikeGroups = partitionPelotonGroups(strikeRiders);
  const strikeDecision = updateAiRiderDecisions(strikePuller as RiderState, strikeRiders, strikeGroups, 1.0);
  assert.equal(strikeDecision.role, 'draft', 'Rider goes on strike and refuses to pull');
  assert.ok(strikeDecision.speech?.includes("sitting in"), 'Speech should reflect refusal to pull');
});

test('dropping rider feathers brakes dynamically below group speed while ahead of target wheel', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    distance: 100,
    speed: 11.0, // 39.6 km/h
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const droppingRider: Partial<RiderState> = {
    id: 'dropper',
    distance: 102.5, // ahead of leader so rider needs to drop back behind leader's rear wheel
    speed: 11.0,
    targetRole: 'pull',
    pacelinePhase: 'rotating-off',
    rotatingTimer: 1.0,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };

  const riders = [leader, droppingRider] as RiderState[];
  const groups = partitionPelotonGroups(riders);

  updateGroupPacelines(groups, riders, 1.0);

  // Feathers brakes decisively (~3.6-5.6 km/h slower) while remaining well above anti-drop floor
  assert.ok(
    droppingRider.speed! < leader.speed! - 0.7 && droppingRider.speed! >= leader.speed! - 2.0,
    `Dropping rider should feather brakes cleanly below leader speed (got ${droppingRider.speed?.toFixed(2)} vs ${leader.speed})`
  );
});

test('Rotate & Pull rider drops past last rotate-and-pull rider and slots behind rotation ahead of sit-in riders', () => {
  const r1: Partial<RiderState> = {
    id: 'r1',
    distance: 125.0,
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const r2: Partial<RiderState> = {
    id: 'r2',
    distance: 122.0, // Last Rotate & Pull rider in line
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'pull',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const sitIn1: Partial<RiderState> = {
    id: 'sit-in-1',
    distance: 115.0, // Sit-in rider sitting behind rotation
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const sitIn2: Partial<RiderState> = {
    id: 'sit-in-2',
    distance: 110.0, // Caboose sit-in rider
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const dropper: Partial<RiderState> = {
    id: 'dropper',
    distance: 123.5, // Still ahead of r2 (123.5 > 122.0 + 1.5)
    speed: 9.5,
    laneOffset: 0.70,
    pacelinePhase: 'rotating-off',
    targetRole: 'pull',
    rotatingTimer: 1.0,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };

  const riders = [r1, r2, sitIn1, sitIn2, dropper] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].pacelineState = {
    queue: ['r1', 'r2', 'sit-in-1', 'sit-in-2', 'dropper'],
    activePullerId: 'r1',
    phase: 'pulling',
    phaseTimer: 5.0,
    pullDuration: 30.0,
    dropDuration: 0,
  };

  updateGroupPacelines(groups, riders, 0.1);

  // At 121.0m (1.0m behind r2 at 122m < 1.75m BIKE_LENGTH), front wheel has not cleared rear wheel
  dropper.distance = 121.0;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(dropper.pacelinePhase, 'rotating-off');
  assert.equal(Math.abs(dropper.pacelineLaneTarget ?? 0), 0.84);

  // Now dropper drops to 119.7m (2.3m behind r2 >= 2.2m, ahead of sitIn1 at 115m) and rejoins working lane:
  dropper.distance = 119.7;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(dropper.pacelineRotationState, 'REJOINING');
  assert.equal(dropper.pacelineLaneTarget, 0.0);
  dropper.laneOffset = 0.05;
  updateGroupPacelines(groups, riders, 0.1);

  // Dropper slots directly behind r2 (in front of sit-in riders)!
  assert.equal(dropper.pacelinePhase, 'following');
  assert.equal(dropper.pacelineRotationState, 'WORKING_LINE');
  assert.equal(dropper.pacelineLaneTarget, 0.0);
  assert.equal(dropper.recentSpeech, 'Slotted behind rotation!');
});

test('Sit-In rider drops all the way to the back (tail) of the group after courtesy pull', () => {
  const r1: Partial<RiderState> = {
    id: 'r1',
    distance: 125.0,
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const r2: Partial<RiderState> = {
    id: 'r2',
    distance: 122.0, // Last Rotate & Pull rider
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'pull',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const tailSitIn: Partial<RiderState> = {
    id: 'tail-sit-in',
    distance: 110.0, // Tail of the group
    speed: 10.0,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };
  const sitInDropper: Partial<RiderState> = {
    id: 'sit-in-dropper',
    distance: 118.0, // Past r2 (118 < 122) BUT ahead of tailSitIn (118 > 110)
    speed: 9.5,
    laneOffset: 0.70,
    pacelinePhase: 'rotating-off',
    targetRole: 'draft', // Sit-In rider rotating off after courtesy pull
    rotatingTimer: 2.0,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 300,
  };

  const riders = [r1, r2, tailSitIn, sitInDropper] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].pacelineState = {
    queue: ['r1', 'r2', 'tail-sit-in', 'sit-in-dropper'],
    activePullerId: 'r1',
    phase: 'pulling',
    phaseTimer: 5.0,
    pullDuration: 30.0,
    dropDuration: 0,
  };

  updateGroupPacelines(groups, riders, 0.1);

  // Sit-In dropper must NOT stop at r2; must continue dropping to the tail
  assert.equal(sitInDropper.pacelinePhase, 'rotating-off', 'Sit-in rider must keep dropping past working riders');
  assert.equal(Math.abs(sitInDropper.pacelineLaneTarget ?? 0), 0.84);

  // At 109.0m (1.0m behind tail at 110m < 1.75m BIKE_LENGTH), front wheel not cleared yet
  sitInDropper.distance = 109.0;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(sitInDropper.pacelinePhase, 'rotating-off');

  // Now sitInDropper drops to 107.7m (2.3m behind tail >= 2.2m) and rejoins working lane:
  sitInDropper.distance = 107.7;
  updateGroupPacelines(groups, riders, 0.1);
  assert.equal(sitInDropper.pacelineRotationState, 'REJOINING');
  assert.equal(sitInDropper.pacelineLaneTarget, 0.0);
  sitInDropper.laneOffset = 0.05;
  updateGroupPacelines(groups, riders, 0.1);

  // Slots into pack tail!
  assert.equal(sitInDropper.pacelinePhase, 'following');
  assert.equal(sitInDropper.pacelineRotationState, 'WORKING_LINE');
  assert.equal(sitInDropper.pacelineLaneTarget, 0.0);
  assert.ok(!sitInDropper.recentSpeech, 'Slotted into pack tail banner must be quiet/suppressed');
});

test('second in line takes pull when front rider swings off; Sit-In takes 5s pull', () => {
  const r1: Partial<RiderState> = {
    id: 'r1',
    name: 'Puller 1',
    distance: 100.0,
    speed: 10.0,
    criticalPower: 300,
    targetRole: 'pull', // Rotate & Pull
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    laneOffset: 0.0,
  };
  const r2: Partial<RiderState> = {
    id: 'r2',
    name: 'Sitter 2',
    distance: 98.0, // 2nd in line
    speed: 10.0,
    criticalPower: 300,
    targetRole: 'draft', // Sit In!
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    laneOffset: 0.0,
  };
  const r3: Partial<RiderState> = {
    id: 'r3',
    name: 'Puller 3',
    distance: 96.0, // 3rd in line
    speed: 10.0,
    criticalPower: 300,
    targetRole: 'pull', // Rotate & Pull
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    laneOffset: 0.0,
  };

  const riders = [r1, r2, r3] as RiderState[];
  const groups = partitionPelotonGroups(riders);

  // Initialize paceline
  updateGroupPacelines(groups, riders, 0);

  const pState = groups[0].pacelineState;
  assert.ok(pState, 'Paceline must exist');
  assert.equal(pState.activePullerId, 'r1', 'R1 is on the front');
  assert.equal(pState.pullDuration, 18.0, 'R1 in Rotate & Pull takes 18s standard pull in 3-rider group');

  // Fast forward past 18s: R1 completes pull and swings off!
  updateGroupPacelines(groups, riders, 19.0);

  assert.equal(r1.pacelinePhase, 'rotating-off', 'R1 swings off to road shoulder');
  assert.equal(pState.activePullerId, 'r2', 'R2 (who was second in line) takes the pull!');
  assert.equal(r2.pacelinePhase, 'pulling', 'R2 is now pulling');
  assert.equal(pState.pullDuration, 3.0, 'R2 is in Sit In mode so takes a 3s token pull!');
  assert.equal(r2.recentSpeech, 'Taking 3s token pull!');

  // Check calculated watts for R2 doing token pull
  const r2Watts = calculateTacticalWattage(r2 as RiderState, 'draft', riders, groups);
  assert.equal(r2Watts.calculatedWatts, 300, 'R2 puts out 1.00 * CP during 3s token pull');
  assert.ok(r2Watts.statusText.includes('Token Pull'));

  // Advance 3.5s: R2 completes 3s token pull and swings off!
  updateGroupPacelines(groups, riders, 3.5);

  assert.equal(r2.pacelinePhase, 'rotating-off', 'R2 swings off after 3s token pull');
  assert.equal(pState.activePullerId, 'r3', 'R3 (was behind R2) now takes the pull!');
  assert.equal(pState.pullDuration, 18.0, 'R3 in Rotate & Pull takes standard 18s pull');
  assert.equal(r3.recentSpeech, 'Pulling front!');
});

test('magnetic wheel lock smoothly matches follower speed to leader speed without distance teleports when W Prime > 500 J', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    distance: 100.0,
    speed: 11.0,
    power: 280,
    laneOffset: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
  };
  const lockedFollower: Partial<RiderState> = {
    id: 'follower',
    distance: 98.2, // Within 2.05m clearance
    speed: 11.2,
    power: 300,
    wPrimeBal: 15000, // Plenty of W' reserve (> 500J)
    isBonked: false,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
    controlMode: 'tactical',
  };

  const riders = [leader as RiderState, lockedFollower as RiderState];
  for (let i = 0; i < 15; i++) {
    applyPacelineCollisionAutoBrake(riders, 1 / 60);
  }

  // Never teleports follower distance backward
  assert.equal(lockedFollower.distance, 98.2);
  // Speed converges smoothly onto leader speed without dropping far below
  assert.ok(lockedFollower.speed! >= 10.95 && lockedFollower.speed! <= 11.05, `Expected magnetic wheel speed lock near 11.0, got ${lockedFollower.speed}`);
});

test('pickClearLaneOffset and canSafelyMergeToCenter steer around occupied lanes and gate unsafe lateral merges', () => {
  const blockerLeft: Partial<RiderState> = {
    id: 'blocker-left',
    bib: 10,
    distance: 1001.0,
    laneOffset: -0.38,
    pacelineLaneTarget: -0.38,
  };
  const centerRider: Partial<RiderState> = {
    id: 'center-rider',
    bib: 11,
    distance: 1000.2,
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
  };
  const mover: Partial<RiderState> = {
    id: 'mover',
    bib: 12,
    distance: 1000.0,
    laneOffset: -0.62,
    pacelineLaneTarget: -0.62,
  };

  const nearby = [blockerLeft as RiderState, centerRider as RiderState, mover as RiderState];
  assert.equal(isLaneOccupied(mover as RiderState, -0.38, nearby), true);
  assert.equal(isLaneOccupied(mover as RiderState, -0.62, nearby), false);

  // Skips blocked -0.38 and selects unobstructed -0.62
  const chosenPass = pickClearLaneOffset(mover as RiderState, [-0.38, -0.62, -0.82], nearby);
  assert.equal(chosenPass, -0.62);

  // Overlapping center traffic at 1000.2m blocks premature lateral merge to 0.0
  assert.equal(canSafelyMergeToCenter(mover as RiderState, nearby), false);

  // Once mover clears > 1.85m ahead of center rider, merge to 0.0 becomes safe
  mover.distance = 1002.2;
  assert.equal(canSafelyMergeToCenter(mover as RiderState, nearby), true);
});

test('depleted rider with W Prime <= 500 J breaks magnetic lock and drops off', () => {
  const leader: Partial<RiderState> = {
    id: 'lead',
    distance: 100.0,
    speed: 11.0,
    power: 280,
    laneOffset: 0.0,
  };
  const depletedFollower: Partial<RiderState> = {
    id: 'blown-up',
    distance: 98.2,
    speed: 11.0,
    wPrimeBal: 200, // Depleted W' (<= 500J)
    isBonked: true,
    laneOffset: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
  };

  const followEval = calculateDraftFollowWattage({
    followerSpeedMps: depletedFollower.speed!,
    leaderSpeedMps: leader.speed!,
    gapMeters: 2.0,
    totalMassKg: 76,
    gradient: 0.0,
    cdaBase: 0.31,
    draftReduction: 0.32,
    posture: 'hoods',
    wPrimeBal: 200,
    isBonked: true,
    criticalPower: 300,
  });

  // Depleted rider cannot hold wheel: commands freewheeling deceleration to drop off
  assert.equal(followEval.status, 'freewheeling');
  assert.ok(followEval.desiredAccel < -0.5, 'Depleted rider must decelerate off the wheel');
});

test('newly split breakaway group resets harmony to 100 on significant composition change, while stable group preserves harmony', () => {
  // Previous state: 10-rider peloton with drained harmony = 20
  const prevRiderIds = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10'];
  const prevGroups = [
    {
      id: 'group-0',
      name: 'Peloton (10 riders)',
      riderIds: prevRiderIds,
      leaderId: 'r1',
      avgSpeed: 11.0,
      leadDistance: 5000,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 20,
      pullerRatio: 0.3,
    },
  ];

  // Now, 2 riders ('r1', 'r2') break away 20m ahead
  const breakawayRiders: Partial<RiderState>[] = [
    { id: 'r1', distance: 5025, speed: 12.0, targetRole: 'pull' },
    { id: 'r2', distance: 5023, speed: 12.0, targetRole: 'pull' },
  ];
  // 8 riders remain in the main peloton behind
  const mainPackRiders: Partial<RiderState>[] = [
    { id: 'r3', distance: 5000, speed: 11.0, targetRole: 'draft' },
    { id: 'r4', distance: 4998, speed: 11.0, targetRole: 'draft' },
    { id: 'r5', distance: 4996, speed: 11.0, targetRole: 'draft' },
    { id: 'r6', distance: 4994, speed: 11.0, targetRole: 'draft' },
    { id: 'r7', distance: 4992, speed: 11.0, targetRole: 'draft' },
    { id: 'r8', distance: 4990, speed: 11.0, targetRole: 'draft' },
    { id: 'r9', distance: 4988, speed: 11.0, targetRole: 'draft' },
    { id: 'r10', distance: 4986, speed: 11.0, targetRole: 'draft' },
  ];

  const allCurrent = [...breakawayRiders, ...mainPackRiders] as RiderState[];
  const newGroups = partitionPelotonGroups(allCurrent, prevGroups);

  assert.equal(newGroups.length, 2, 'Should partition into 2 groups: Breakaway and Peloton');

  // Group 0: Breakaway (r1, r2) -> Significant composition change from 10 riders down to 2!
  const breakawayGroup = newGroups[0];
  assert.equal(breakawayGroup.riderIds.length, 2);
  assert.equal(breakawayGroup.harmony, 100, 'Fresh breakaway must reset to 100 harmony!');

  // Group 1: Main peloton (8 of 10 riders remain -> 80% overlap, stable)
  const pelotonGroup = newGroups[1];
  assert.equal(pelotonGroup.riderIds.length, 8);
  assert.equal(pelotonGroup.harmony, 20, 'Stable peloton retains continuity and preserved harmony');
});

test('triggerChaseMotivation grants +25 harmony boost capped at 100 and sets 10s drain protection timer', () => {
  const r1: Partial<RiderState> = { id: 'r1', distance: 1005, targetRole: 'attack', wPrimeBal: 18000, wPrimeMax: 20000 };
  const r2: Partial<RiderState> = { id: 'r2', distance: 1000, targetRole: 'pull', harmony: 40, wPrimeBal: 18000, wPrimeMax: 20000 };
  const r3: Partial<RiderState> = { id: 'r3', distance: 998, targetRole: 'draft', harmony: 40, wPrimeBal: 18000, wPrimeMax: 20000 };
  const r4: Partial<RiderState> = { id: 'r4', distance: 996, targetRole: 'draft', harmony: 40, wPrimeBal: 18000, wPrimeMax: 20000 };

  const riders = [r1, r2, r3, r4] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Peloton (4 riders)',
      riderIds: ['r1', 'r2', 'r3', 'r4'],
      leaderId: 'r1',
      avgSpeed: 11.0,
      leadDistance: 1005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 40,
      pullerRatio: 0.25,
    },
  ];

  // Rider 1 attacks!
  const result = triggerChaseMotivation('r1', groups, riders, 1.0); // 100% conversion for test assertion
  assert.equal(result.boostedGroupId, 'group-0');

  // Group harmony should increase by 25 points from 40 to 65
  assert.equal(groups[0].harmony, 65, 'Group harmony should receive +25 point boost');
  assert.equal(groups[0].drainProtectionTimer, 10.0, 'Group should receive 10.0 seconds of drain protection');
  assert.equal(r2.harmony, 65, 'Remaining chase riders should have synchronized harmony');
});

test('during 10s drain protection timer, harmony does not drain even if puller ratio < 80%', () => {
  const r1: Partial<RiderState> = { id: 'r1', distance: 100, targetRole: 'pull', harmony: 65, wPrimeBal: 18000, wPrimeMax: 20000 };
  const r2: Partial<RiderState> = { id: 'r2', distance: 98, targetRole: 'draft', harmony: 65, wPrimeBal: 18000, wPrimeMax: 20000 };
  const r3: Partial<RiderState> = { id: 'r3', distance: 96, targetRole: 'draft', harmony: 65, wPrimeBal: 18000, wPrimeMax: 20000 };
  const r4: Partial<RiderState> = { id: 'r4', distance: 94, targetRole: 'draft', harmony: 65, wPrimeBal: 18000, wPrimeMax: 20000 };

  const riders = [r1, r2, r3, r4] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 65;
  groups[0].drainProtectionTimer = 10.0; // 10s shield active!

  // Puller ratio = 1/4 = 0.25 < 0.80. Normally drains at (0.80 - 0.25) * 2.5 = 1.375 pts/s.
  // Step 2 seconds with drain protection active:
  updateGroupPacelines(groups, riders, 2.0);

  // Drain protection timer decremented from 10.0 to 8.0:
  assert.equal(groups[0].drainProtectionTimer, 8.0);
  // Harmony must NOT have drained: remains exactly 65!
  assert.equal(groups[0].harmony, 65, 'Harmony must remain at 65 due to drain protection');
});

test('triggerChaseMotivation converts fit sitting-in riders to Rotate & Pull with 65% probability and clears angry emoji badges', () => {
  const r1: Partial<RiderState> = { id: 'r1', distance: 1005, targetRole: 'attack' };
  const r2: Partial<RiderState> = {
    id: 'r2',
    distance: 1000,
    targetRole: 'draft',
    wPrimeBal: 18000, // Fit: 90% W'
    wPrimeMax: 20000,
    isBonked: false,
    statusEmoji: '😠', // Was angry from low harmony
    statusEmojiTimer: 3.0,
  };
  const r3: Partial<RiderState> = {
    id: 'r3',
    distance: 998,
    targetRole: 'draft',
    wPrimeBal: 2000, // Fatigued: only 10% W' (below 30% fitness threshold)
    wPrimeMax: 20000,
    isBonked: false,
    statusEmoji: '😠',
    statusEmojiTimer: 3.0,
  };

  const riders = [r1, r2, r3] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Peloton (3 riders)',
      riderIds: ['r1', 'r2', 'r3'],
      leaderId: 'r1',
      avgSpeed: 11.0,
      leadDistance: 1005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 35,
      pullerRatio: 0.33,
    },
  ];

  // Trigger chase motivation with forced conversion (probability = 1.0)
  const result = triggerChaseMotivation('r1', groups, riders, 1.0);

  // Fit rider r2 converts to pull!
  assert.equal(r2.targetRole, 'pull', 'Fit sitting-in rider converts to Rotate & Pull');
  assert.ok(result.convertedRiderIds.includes('r2'));
  // Exhausted rider r3 does not convert (stays sitting in)
  assert.equal(r3.targetRole, 'draft', 'Fatigued rider remains sitting in');
  // Both have their angry emoji badge cleared
  assert.equal(r2.statusEmoji, '🚴', 'Converted rider gets paceline status emoji');
  assert.equal(r3.statusEmoji, null, 'Angry badge cleared for chase group member');
});

test('attacking rider persists in attack mode across multiple ticks while W Prime >= 15%, even if harmony rises to 100', () => {
  const attacker: Partial<RiderState> = {
    id: 'atk',
    name: 'Attacker',
    bib: 1,
    distance: 1005, // 5m ahead of pack (still fighting to break clear)
    speed: 12.5,
    criticalPower: 320,
    maxSprintPower: 900,
    wPrimeBal: 16000,
    wPrimeMax: 20000, // 80% W' (>= 15%)
    targetRole: 'attack', // Already attacking!
    harmony: 100, // Group harmony is now 100!
  };
  const packRider: Partial<RiderState> = {
    id: 'pack1',
    distance: 1000,
    speed: 11.0,
    criticalPower: 300,
    targetRole: 'pull',
    harmony: 100,
  };

  const riders = [attacker, packRider] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Peloton (2 riders)',
      riderIds: ['atk', 'pack1'],
      leaderId: 'atk',
      avgSpeed: 11.5,
      leadDistance: 1005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 100,
      pullerRatio: 0.5,
    },
  ];

  // Tick 1
  const decision1 = updateAiRiderDecisions(attacker as RiderState, riders, groups, 1.0);
  assert.equal(decision1.role, 'attack', 'Must persist in attack role on tick 1');
  assert.equal(decision1.posture, 'drops');
  assert.ok(decision1.targetPower >= 450, 'Must output high attack power');

  // Tick 2 (simulate 5 seconds later with W' at 50% = 10000 J)
  attacker.wPrimeBal = 10000;
  attacker.distance = 1012; // 12m ahead (still < 20m)
  const decision2 = updateAiRiderDecisions(attacker as RiderState, riders, groups, 1.0);
  assert.equal(decision2.role, 'attack', 'Must continue drilling attack effort on tick 2');
  assert.equal(decision2.triggerEmoji, '⚡');
});

test('attacking rider concludes attack and sets 45s cooldown when W Prime drops below 15%', () => {
  const exhaustedAttacker: Partial<RiderState> = {
    id: 'atk',
    name: 'Exhausted Attacker',
    bib: 3,
    distance: 1008,
    speed: 11.0,
    criticalPower: 300,
    maxSprintPower: 850,
    wPrimeBal: 2000,
    wPrimeMax: 20000, // 10% W' (< 15% threshold!)
    targetRole: 'attack',
  };
  const packRider: Partial<RiderState> = {
    id: 'pack1',
    distance: 1002,
    speed: 11.0,
    criticalPower: 300,
    targetRole: 'pull',
  };

  const riders = [exhaustedAttacker, packRider] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Peloton (2 riders)',
      riderIds: ['atk', 'pack1'],
      leaderId: 'atk',
      avgSpeed: 11.0,
      leadDistance: 1008,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 60,
      pullerRatio: 0.5,
    },
  ];

  const decision = updateAiRiderDecisions(exhaustedAttacker as RiderState, riders, groups, 1.0);
  assert.equal(decision.role, 'draft', 'Must conclude attack and drop to draft when W Prime < 15%');
  assert.equal(exhaustedAttacker.attackCooldown, 45.0, 'Must set 45.0s attack cooldown');
  assert.equal(decision.triggerEmoji, '💧');
  assert.ok(decision.speech?.includes('Caught'), 'Speech should report being caught');
});

test('attacking rider with established breakaway gap (>= 20m) settles into steady breakaway tempo (Zone 4 pull)', () => {
  const breakawayLeader: Partial<RiderState> = {
    id: 'leader',
    name: 'Breakaway Specialist',
    distance: 1030, // 30m ahead of pack (>= 20m gap!)
    speed: 12.0,
    criticalPower: 320,
    maxSprintPower: 900,
    wPrimeBal: 15000,
    wPrimeMax: 20000, // 75% W'
    targetRole: 'attack',
  };
  const packLeader: Partial<RiderState> = {
    id: 'packLeader',
    distance: 1000,
    speed: 11.0,
    criticalPower: 300,
    targetRole: 'pull',
  };

  const riders = [breakawayLeader, packLeader] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Breakaway (1)',
      riderIds: ['leader'],
      leaderId: 'leader',
      avgSpeed: 12.0,
      leadDistance: 1030,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 100,
      pullerRatio: 1.0,
    },
    {
      id: 'group-1',
      name: 'Peloton (1)',
      riderIds: ['packLeader'],
      leaderId: 'packLeader',
      avgSpeed: 11.0,
      leadDistance: 1000,
      gapToNextAheadMeters: 30,
      gapToNextAheadSeconds: 2.5,
      harmony: 100,
      pullerRatio: 1.0,
    },
  ];

  const decision = updateAiRiderDecisions(breakawayLeader as RiderState, riders, groups, 1.0);
  assert.equal(decision.role, 'pull', 'Established breakaway settles into Zone 4 pull');
  assert.equal(decision.targetPower, Math.round(320 * 1.03), 'Targets 1.03 * CP steady breakaway threshold');
  assert.ok(decision.speech?.includes('Breakaway established'), 'Speech reflects breakaway established');
});

test('rider with active attackCooldown does not launch a new attack even if harmony is low', () => {
  const cooledRider: Partial<RiderState> = {
    id: 'cooldownRider',
    bib: 1, // Odd bib would normally attack if harmony < 25
    distance: 1000,
    speed: 11.0,
    criticalPower: 300,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    harmony: 15, // Critical disgruntlement (<25)
    attackCooldown: 30.0, // Still has 30 seconds of cooldown!
    targetRole: 'draft',
  };

  const riders = [cooledRider] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'group-0',
      name: 'Peloton (1)',
      riderIds: ['cooldownRider'],
      leaderId: 'cooldownRider',
      avgSpeed: 11.0,
      leadDistance: 1000,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 15,
      pullerRatio: 0.0,
    },
  ];

  const decision = updateAiRiderDecisions(cooledRider as RiderState, riders, groups, 1.0);
  assert.notEqual(decision.role, 'attack', 'Rider on cooldown must not attack');
  assert.equal(cooledRider.attackCooldown, 29.0, 'Cooldown timer must decrement by dtSeconds');
});

test('all-sit-in group recharges harmony at +3.0 pts/sec when all riders are in sit-in mode', () => {
  const r1: Partial<RiderState> = { id: 's1', distance: 100, targetRole: 'draft', harmony: 40, criticalPower: 300, wPrimeBal: 20000, wPrimeMax: 20000 };
  const r2: Partial<RiderState> = { id: 's2', distance: 98, targetRole: 'draft', harmony: 40, criticalPower: 300, wPrimeBal: 20000, wPrimeMax: 20000 };
  const r3: Partial<RiderState> = { id: 's3', distance: 96, targetRole: 'draft', harmony: 40, criticalPower: 300, wPrimeBal: 20000, wPrimeMax: 20000 };

  const riders = [r1, r2, r3] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 40;

  // Step 2.0 seconds: all riders sitting in, fast recharge at +3.0 pts/sec
  // Expected: 40 + (3.0 * 2.0) = 46.0 pts
  updateGroupPacelines(groups, riders, 2.0);

  assert.equal(groups[0].pullerRatio, 0.0);
  assert.equal(Math.round(groups[0].harmony! * 10) / 10, 46.0);
  assert.equal(Math.round(r1.harmony! * 10) / 10, 46.0);
  assert.equal(Math.round(r2.harmony! * 10) / 10, 46.0);
  assert.equal(Math.round(r3.harmony! * 10) / 10, 46.0);
});

test('all-sit-in group active puller takes 30s Zone 3 tempo pull (~88% of CP)', () => {
  const r1: Partial<RiderState> = {
    id: 's1',
    name: 'Tempo Puller',
    distance: 100,
    speed: 10.0,
    criticalPower: 300,
    targetRole: 'draft',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    pacelinePhase: 'pulling',
  };
  const r2: Partial<RiderState> = {
    id: 's2',
    name: 'Follower 2',
    distance: 98,
    speed: 10.0,
    criticalPower: 300,
    targetRole: 'draft',
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    pacelinePhase: 'following',
  };

  const riders = [r1, r2] as RiderState[];
  const groups = partitionPelotonGroups(riders);
  updateGroupPacelines(groups, riders, 0);

  // In an all-sit-in group, pullDuration must be 30.0s
  assert.equal(groups[0].pacelineState?.pullDuration, 30.0, 'All-sit-in group pullDuration should be 30 seconds');

  // calculateTacticalWattage in draft mode for active puller must output Zone 3 tempo watts (0.88 * CP)
  const result = calculateTacticalWattage(r1 as RiderState, 'draft', riders, groups);
  assert.equal(result.calculatedWatts, Math.round(300 * 0.88), 'Should calculate Zone 3 wattage (88% of CP)');
  assert.ok(result.statusText.includes('Group Tempo Pull (Z3 Steady'), 'Status must confirm Z3 Tempo Pull');
});

test('buildRouteFromSectors calculates correct cumulative distances, total distance, and ascent', () => {
  const customSectors = [
    {
      id: 'c1',
      name: 'Flat Valley',
      distanceMeters: 10000,
      averageGradient: 0.0,
      terrainStyle: 'steady' as const,
      color: '#4ade80',
    },
    {
      id: 'c2',
      name: 'Steep Wall',
      distanceMeters: 4000,
      averageGradient: 0.10, // 10% grade = 400m climb
      terrainStyle: 'steady' as const,
      color: '#ef4444',
    },
    {
      id: 'c3',
      name: 'Rolling Plateau',
      distanceMeters: 6000,
      averageGradient: 0.02, // 2% grade = 120m climb
      terrainStyle: 'undulated' as const,
      undulationFrequency: 4,
      undulationAmplitude: 25,
      color: '#38bdf8',
    },
  ];

  const route = buildRouteFromSectors('custom-1', 'Custom Classic', customSectors);
  assert.equal(route.totalDistanceKm, 20.0, 'Total distance should equal 20km');
  assert.equal(route.sectors.length, 3);
  assert.equal(route.sectors[0].startKm, 0);
  assert.equal(route.sectors[0].endKm, 10.0);
  assert.equal(route.sectors[1].startKm, 10.0);
  assert.equal(route.sectors[1].endKm, 14.0);
  assert.equal(route.sectors[2].startKm, 14.0);
  assert.equal(route.sectors[2].endKm, 20.0);
  assert.ok(route.totalAscentMeters >= 520, `Ascent should include both climbs and undulations: got ${route.totalAscentMeters}m`);
});

test('Ardennes Rolling Hills preset has valid continuous profile and sectors', () => {
  assert.equal(ARDENNES_ROUTE.id, 'ardennes-stage');
  assert.equal(ARDENNES_ROUTE.totalDistanceKm, 42.0);
  assert.ok(ARDENNES_ROUTE.sectors.length >= 6);
  assert.ok(ARDENNES_ROUTE.totalAscentMeters > 500, 'Ardennes must feature punchy rolling elevation');

  // Verify elevation profile sampling generates valid array
  const profile = generateElevationProfile(ARDENNES_ROUTE, 100);
  assert.equal(profile.length, 101);
  assert.ok(profile[0].elevationM >= 0);
  assert.ok(profile[99].distanceKm >= 41.5);
});

test('procedural noise hills are windowed to zero at sector boundaries to prevent elevation jumps', () => {
  // Test a route with undulated sector
  const testSector = {
    id: 'u1',
    name: 'Rolling Sector',
    distanceMeters: 5000,
    averageGradient: 0.0,
    terrainStyle: 'undulated' as const,
    undulationFrequency: 3,
    undulationAmplitude: 30,
    color: '#f59e0b',
  };

  const route = buildRouteFromSectors('test-undulation', 'Test Undulation', [testSector]);
  setActiveRoute(route);

  // At exactly progress = 0 (distance = 0) and progress = 1 (distance = 5000m),
  // sine window Math.sin(0 * PI) = 0 and Math.sin(1 * PI) = 0.
  // Therefore the undulation contribution is 0, matching the baseline elevation.
  const elevAtStart = getElevationAtDistance(0);
  const elevAtEnd = getElevationAtDistance(5000);
  assert.equal(Math.round(elevAtStart), 150, 'Baseline elevation at start is 150m');
  assert.equal(Math.round(elevAtEnd), 150, 'Baseline elevation at end of flat undulated sector returns to 150m');

  // Midway through the sector, elevation fluctuates due to noise hills
  const elevMid = getElevationAtDistance(2500);
  assert.notEqual(elevMid, 150, 'Midway elevation should be altered by procedural undulations');

  // Reset to Classic Route
  setActiveRoute(CLASSIC_ROUTE);
  assert.equal(getActiveRoute().id, 'classic-stage');
});

test('AI riders get mad and attack on Ardennes stage when group harmony drops to 0', () => {
  setActiveRoute(ARDENNES_ROUTE);

  // Sector 1 or 2 on Ardennes (IDs: 'ard-1', 'ard-2')
  const angryPuller: Partial<RiderState> = {
    id: 'ai-sven',
    bib: 7,
    archetype: 'puncheur',
    distance: 25000, // Past 50% midpoint of 42.0km Ardennes route
    speed: 10.0,
    power: 280,
    criticalPower: 320,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    targetRole: 'pull',
    harmony: 0, // 0 harmony!
    statusEmoji: null,
    recentSpeech: null,
  };

  const sitIn: Partial<RiderState> = {
    id: 'ai-lazy',
    bib: 44,
    distance: 24998,
    targetRole: 'draft',
    harmony: 100,
  };

  const riders = [angryPuller as RiderState, sitIn as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 0; // Group harmony is 0!

  const decision = updateAiRiderDecisions(angryPuller as RiderState, riders, groups, 1.0);

  // Must show angry emoji and attack!
  assert.equal(decision.triggerEmoji, '😠', 'Must show angry emoji when group harmony is 0 on Ardennes route');
  assert.equal(decision.role, 'attack', 'Must attack when group harmony is 0 on Ardennes route');
  assert.ok(decision.speech?.includes('dragging everyone'), 'Speech must reflect frustration');

  // Reset route back to Classic
  setActiveRoute(CLASSIC_ROUTE);
});

test('Even-bibbed group launches attack when harmony drops to 0 instead of staying quiet', () => {
  // Group with only even-bibbed riders (Lars 12, Marco 18)
  const rider1: Partial<RiderState> = {
    id: 'ai-lars',
    name: 'Lars Van Dijk',
    bib: 12,
    archetype: 'rouleur',
    distance: 28000,
    speed: 10.0,
    power: 280,
    criticalPower: 360,
    wPrimeBal: 16000,
    wPrimeMax: 18500,
    targetRole: 'pull',
    harmony: 0,
    statusEmoji: null,
    recentSpeech: null,
  };

  const rider2: Partial<RiderState> = {
    id: 'ai-marco',
    name: 'Marco Rossi',
    bib: 18,
    archetype: 'puncheur',
    distance: 27998,
    speed: 10.0,
    power: 260,
    criticalPower: 330,
    wPrimeBal: 19000,
    wPrimeMax: 22000,
    targetRole: 'pull',
    harmony: 0,
    statusEmoji: null,
    recentSpeech: null,
  };

  const riders = [rider1 as RiderState, rider2 as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 0; // Total collapse

  // When nobody in the group is attacking yet, an AI rider must step up and attack!
  const decision1 = updateAiRiderDecisions(rider1 as RiderState, riders, groups, 1.0);
  assert.equal(decision1.triggerEmoji, '😠', 'Must show angry emoji');
  assert.equal(decision1.role, 'attack', 'Rider 1 must attack because group harmony is 0 and nobody is attacking yet');
  assert.ok(decision1.speech?.includes('dragging everyone') || decision1.speech?.includes('Work together'));

  // Once rider 1 is attacking, rider 2 can refuse to pull / strike
  rider1.targetRole = 'attack';
  const decision2 = updateAiRiderDecisions(rider2 as RiderState, riders, groups, 1.0);
  assert.equal(decision2.role, 'draft', 'Rider 2 goes on strike since rider 1 already attacked');
  assert.equal(decision2.triggerEmoji, '😤', 'Rider 2 shows disgruntled strike emoji');
});

test('PRESET_ROUTES is empty (demo/arcade courses removed) while deterministic physics test route fixtures remain valid', () => {
  assert.equal(PRESET_ROUTES.length, 0, 'Demo/arcade PRESET_ROUTES must be empty in clean slate base game');
  const testFixtures = [
    CLASSIC_ROUTE,
    ARDENNES_ROUTE,
    ROUBAIX_ROUTE,
    STRADE_ROUTE,
    ALPINE_ROUTE,
    COASTAL_ROUTE,
  ];
  for (const route of testFixtures) {
    assert.ok(route.totalDistanceKm > 30, `Route ${route.id} distance must be > 30km`);
    assert.ok(route.totalAscentMeters >= 200, `Route ${route.id} ascent must be >= 200m`);
    assert.ok(route.sectors.length >= 5, `Route ${route.id} must have at least 5 sectors`);
    assert.ok(route.theme !== undefined, `Route ${route.id} must have an assigned theme`);
  }
});

test('getCrrForRoadType returns accurate rolling resistance for tarmac, sterrato, and cobbles', () => {
  assert.equal(getCrrForRoadType('tarmac'), CRR_TARMAC);
  assert.equal(getCrrForRoadType('sterrato'), CRR_STERRATO);
  assert.equal(getCrrForRoadType('cobbles'), CRR_COBBLES);
  assert.equal(getCrrForRoadType(undefined), CRR_TARMAC);

  // Pavé rolling resistance is significantly higher than smooth tarmac
  assert.ok(CRR_COBBLES > CRR_STERRATO);
  assert.ok(CRR_STERRATO > CRR_TARMAC);
});

test('Procedural noise seed creates varied hill curves while preserving zero-step boundary continuity', () => {
  const customSecSeedA = {
    id: 'test-sec-seedA',
    name: 'Seed A Sector',
    startKm: 0.0,
    endKm: 10.0,
    avgGradient: 0.02,
    maxGradient: 0.05,
    terrainStyle: 'undulated' as const,
    undulationFrequency: 3.0,
    undulationAmplitude: 20.0,
    seed: 1234,
  };

  const customSecSeedB = {
    ...customSecSeedA,
    id: 'test-sec-seedB',
    seed: 8765,
  };

  const routeA = buildRouteFromSectors('route-a', 'Route A', [customSecSeedA]);
  const routeB = buildRouteFromSectors('route-b', 'Route B', [customSecSeedB]);

  // Both routes start at exact baseline 150m (0m along sector)
  assert.equal(getElevationAtDistance(0, routeA), 150.0);
  assert.equal(getElevationAtDistance(0, routeB), 150.0);

  // Both routes end at exact baseline 150 + 10000 * 0.02 = 350m (10km along sector)
  assert.equal(getElevationAtDistance(10000, routeA), 350.0);
  assert.equal(getElevationAtDistance(10000, routeB), 350.0);

  // Mid-sector (at km 2.5), different seeds produce different elevation profiles!
  const eleA = getElevationAtDistance(2500, routeA);
  const eleB = getElevationAtDistance(2500, routeB);
  assert.notEqual(eleA, eleB, 'Different noise seeds must produce different undulating profiles');
});

test('Climber archetype conserves energy on flats and attacks on mountain climbs', () => {
  setActiveRoute(ALPINE_ROUTE);

  // In Bourg d'Oisans flat valley (km 5.0)
  const climber: Partial<RiderState> = {
    id: 'ai-jean-luc',
    name: 'Jean-Luc Morel',
    bib: 22,
    archetype: 'climber',
    distance: 5000,
    speed: 10.0,
    power: 240,
    criticalPower: 310,
    wPrimeBal: 16500,
    wPrimeMax: 16500,
    currentGradient: 0.005,
    targetRole: 'draft',
    harmony: 100,
  };

  const rouleur: Partial<RiderState> = {
    id: 'ai-lars',
    name: 'Lars Van Dijk',
    bib: 12,
    archetype: 'rouleur',
    distance: 5003,
    speed: 10.0,
    power: 320,
    criticalPower: 365,
    wPrimeBal: 18500,
    wPrimeMax: 18500,
    currentGradient: 0.005,
    targetRole: 'pull',
    harmony: 100,
  };

  const riders = [climber as RiderState, rouleur as RiderState];
  const groups = partitionPelotonGroups(riders);

  // On flat valley, climber drafts to save W'
  const flatDecision = updateAiRiderDecisions(climber as RiderState, riders, groups, 1.0);
  assert.equal(flatDecision.role, 'draft', 'Climber must draft on flat valley to conserve energy');

  // Now move climber onto steep 8.8% HC Alpe d'Huez climb (km 15.0)
  climber.distance = 15000;
  climber.currentGradient = 0.088;
  rouleur.distance = 15002;
  rouleur.currentGradient = 0.088;

  const climbDecision = updateAiRiderDecisions(climber as RiderState, riders, groups, 1.0);
  assert.ok(
    climbDecision.role === 'attack' || climbDecision.role === 'pull',
    'Climber must ramp up effort to threshold or attack on HC mountain climb'
  );
  assert.ok(climbDecision.targetPower >= 310, 'Climber wattage must be at least threshold CP on HC climb');

  // Reset back to classic
  setActiveRoute(CLASSIC_ROUTE);
});

test('Aggressive riders counter-attack when group harmony collapses to 0 even if an attack is already launched', () => {
  const attacker: Partial<RiderState> = {
    id: 'ai-sven',
    name: 'Sven Lindqvist',
    bib: 7,
    archetype: 'puncheur',
    distance: 28000,
    speed: 10.5,
    power: 450,
    criticalPower: 325,
    wPrimeBal: 18000,
    wPrimeMax: 22000,
    targetRole: 'attack',
    harmony: 0,
  };

  const counterAttacker: Partial<RiderState> = {
    id: 'ai-carlos',
    name: 'Carlos Gomez',
    bib: 39,
    archetype: 'puncheur',
    distance: 27995,
    speed: 10.0,
    power: 280,
    criticalPower: 335,
    wPrimeBal: 20000,
    wPrimeMax: 22500,
    targetRole: 'pull',
    harmony: 0,
  };

  const riders = [attacker as RiderState, counterAttacker as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 0;

  const decision = updateAiRiderDecisions(counterAttacker as RiderState, riders, groups, 1.0);
  assert.equal(decision.role, 'attack', 'Carlos must counter-attack when harmony collapses to 0');
  assert.equal(decision.triggerEmoji, '😠');
  assert.ok(decision.speech?.includes('fallen apart') || decision.speech?.includes('Counter-attack'));
});

test('W prime balance does not recharge at or above 97% of Critical Power, but recharges below 97%', () => {
  const CP = 320;
  const wMax = 20000;
  const currentW = 10000; // 50% depleted

  // 1. Above CP (e.g. 350W): Depleting
  const resAbove = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: 350,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });
  assert.ok(resAbove.deltaJoules < 0, 'Must deplete W prime above CP');
  assert.equal(resAbove.deltaJoules, -30, 'Depletion equals (P - CP) * dt');

  // 2. Plateau zone: 98% of CP (313.6W): Zero recharge
  const resPlateau = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: CP * 0.98,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });
  assert.equal(resPlateau.deltaJoules, 0, 'Must yield zero recharge between 97% and 100% of CP');
  assert.equal(resPlateau.newWPrime, currentW);

  // 3. Exactly at 97% of CP: Zero recharge
  const resBoundary = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: CP * 0.97,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });
  assert.equal(resBoundary.deltaJoules, 0, 'Must yield zero recharge at 97% boundary');

  // 4. Below 97% of CP (e.g. 90% CP): Reconstitution occurs
  const resBelow = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: CP * 0.90,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });
  assert.ok(resBelow.deltaJoules > 0, 'Must reconstitute below 97% of CP');
  assert.ok(resBelow.newWPrime > currentW);
});

test('W prime recovery scales linearly with glycogen tank percentage', () => {
  const CP = 320;
  const wMax = 20000;
  const currentW = 10000;
  const power = 150; // Zone 1 recovery

  // 100% Glycogen
  const res100 = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: power,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });

  // 50% Glycogen
  const res50 = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: power,
    dtSeconds: 1.0,
    glycogenPercent: 50,
  });

  // 25% Glycogen
  const res25 = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: power,
    dtSeconds: 1.0,
    glycogenPercent: 25,
  });

  assert.ok(res100.deltaJoules > 0);
  assert.ok(Math.abs(res50.deltaJoules - res100.deltaJoules * 0.5) < 0.05, '50% glycogen should yield half the W prime recovery rate of 100%');
  assert.ok(Math.abs(res25.deltaJoules - res100.deltaJoules * 0.25) < 0.05, '25% glycogen should yield one-quarter the W prime recovery rate of 100%');
});

test('W prime recovery rate accelerates significantly at lower watt usage (Zone 1 / coasting)', () => {
  const CP = 320;
  const wMax = 20000;
  const currentW = 10000;

  // Coasting / easy spin (50W)
  const resCoasting = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: 50,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });

  // Zone 3 tempo (260W ~ 81% CP)
  const resTempo = updateWPrimeBalance({
    currentWPrime: currentW,
    wPrimeMax: wMax,
    criticalPower: CP,
    powerWatts: 260,
    dtSeconds: 1.0,
    glycogenPercent: 100,
  });

  assert.ok(
    resCoasting.deltaJoules > resTempo.deltaJoules * 2.0,
    `Coasting recharge (${resCoasting.deltaJoules.toFixed(1)} J/s) should be more than 2x faster than tempo (${resTempo.deltaJoules.toFixed(1)} J/s)`
  );
});

test('Trailing chase riders merge into cooperative paceline when another rider approaches within 15m instead of solo chasing', () => {
  const breakawayLeader: Partial<RiderState> = {
    id: 'ai-sven',
    name: 'Sven Lindqvist',
    bib: 7,
    distance: 10100,
    speed: 11.0,
    power: 360,
    criticalPower: 325,
    wPrimeBal: 18000,
    wPrimeMax: 22000,
    targetRole: 'pull',
    harmony: 100,
  };

  const chasingRouleur: Partial<RiderState> = {
    id: 'ai-lars',
    name: 'Lars Van Dijk',
    bib: 12,
    archetype: 'rouleur',
    distance: 10050, // 50m behind breakaway
    speed: 10.5,
    power: 310,
    criticalPower: 365,
    wPrimeBal: 18000,
    wPrimeMax: 18500,
    targetRole: 'pull',
    harmony: 100,
  };

  const approachingPlayer: Partial<RiderState> = {
    id: 'player',
    name: 'You (Player)',
    bib: 1,
    distance: 10042, // Only 8m behind Lars (approaching/bridging)
    speed: 11.2,
    power: 350,
    criticalPower: 320,
    wPrimeBal: 19000,
    wPrimeMax: 20000,
    targetRole: 'draft',
    harmony: 100,
  };

  const riders = [breakawayLeader as RiderState, chasingRouleur as RiderState, approachingPlayer as RiderState];
  const groups = partitionPelotonGroups(riders);

  const decision = updateAiRiderDecisions(chasingRouleur as RiderState, riders, groups, 1.0);
  // Must NOT be solo 'chase'; must be 'pull' in shared paceline without lingering handshake emoji
  assert.equal(decision.role, 'pull', 'Lars must merge into cooperative paceline when rider approaches within 15m');
  assert.notEqual(decision.triggerEmoji, '🤝', 'Handshake emoji should no longer be emitted');
});

test('In a healthy cooperative group (harmony 90+), riders work in the paceline and avoid premature attacks', () => {
  const rider1: Partial<RiderState> = {
    id: 'ai-jean-luc',
    name: 'Jean-Luc Morel',
    bib: 3,
    archetype: 'climber',
    distance: 26000, // On 8% Col Climb
    currentGradient: 0.08,
    speed: 6.5,
    power: 310,
    criticalPower: 310,
    wPrimeBal: 16000,
    wPrimeMax: 16500, // Fresh (97% W')
    targetRole: 'pull',
    harmony: 95,
  };

  const rider2: Partial<RiderState> = {
    id: 'ai-yuki',
    name: 'Yuki Tanaka',
    bib: 28,
    archetype: 'climber',
    distance: 25998,
    currentGradient: 0.08,
    speed: 6.5,
    power: 295,
    criticalPower: 295,
    wPrimeBal: 15500,
    wPrimeMax: 16000,
    targetRole: 'pull',
    harmony: 95,
  };

  const riders = [rider1 as RiderState, rider2 as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 95;

  // On gentle rolling or climbing with high harmony, rider cooperates in paceline
  const decision = updateAiRiderDecisions(rider1 as RiderState, riders, groups, 1.0);
  assert.equal(decision.role, 'pull', 'Climber in high harmony group must prioritize pulling in paceline over attacking');
});

test('calculateMaxDraftDistance dynamically scales with speed and road gradient', () => {
  // Low speed on climb: base distance 8.0 meters
  const climbDist = calculateMaxDraftDistance(6.0, 0.06);
  assert.equal(climbDist, 8.0, 'Climbing speed should give base 8.0m draft pocket');

  // Moderate flat tempo: 12 m/s (~43 km/h) on 0% gradient
  const flatDist = calculateMaxDraftDistance(12.0, 0.0);
  assert.ok(flatDist > 10.0 && flatDist < 11.0, `Flat tempo should scale to ~10.2m, got ${flatDist}`);

  // High speed descent: 20 m/s (~72 km/h) on -8% descent
  const descentDist = calculateMaxDraftDistance(20.0, -0.08);
  assert.equal(descentDist, 18.0, 'High speed descent must reach max clamp of 18.0m');
});

test('calculateGroupSplitThreshold dynamically widens on descents', () => {
  // Flat/climb threshold
  const flatThreshold = calculateGroupSplitThreshold(10.0, 0.0);
  assert.equal(flatThreshold, 8.5, 'Flat tempo should use base 8.5m threshold');

  // Steep descent threshold (-8% grade)
  const descentThreshold = calculateGroupSplitThreshold(20.0, -0.08);
  assert.ok(descentThreshold >= 15.0 && descentThreshold <= 16.0, `Descent threshold should widen to ~15.3m, got ${descentThreshold}`);
});

test('calculateRiderDraft extends draft pocket on high-speed descent with smooth taper', () => {
  const leadRider: Partial<RiderState> = {
    id: 'lead-descent',
    distance: 1000,
    speed: 20,
    currentGradient: -0.08,
    targetRole: 'pull',
  };

  // Follower 1: 12m behind center-to-center (10.25m tire clearance)
  // At climb speed (6 m/s, +0.05), this would be outside 8m draft range.
  // On descent (20 m/s, -0.08), max draft distance is 18m, so 10.25m receives draft!
  const follower12m: Partial<RiderState> = {
    id: 'follower-12m',
    distance: 988,
    speed: 20,
    currentGradient: -0.08,
    targetRole: 'draft',
  };

  // Follower 2: 5m behind (3.25m tire clearance)
  const follower5m: Partial<RiderState> = {
    id: 'follower-5m',
    distance: 995,
    speed: 20,
    currentGradient: -0.08,
    targetRole: 'draft',
  };

  // Follower 3: 25m behind (beyond 18m limit)
  const follower25m: Partial<RiderState> = {
    id: 'follower-25m',
    distance: 975,
    speed: 20,
    currentGradient: -0.08,
    targetRole: 'draft',
  };

  const draft12m = calculateRiderDraft(follower12m as RiderState, [leadRider as RiderState, follower12m as RiderState]);
  const draft5m = calculateRiderDraft(follower5m as RiderState, [leadRider as RiderState, follower5m as RiderState]);
  const draft25m = calculateRiderDraft(follower25m as RiderState, [leadRider as RiderState, follower25m as RiderState]);

  assert.ok(draft12m.draftBenefit > 0.05, `12m follower on descent should receive draft, got ${draft12m.draftBenefit}`);
  assert.equal(draft12m.draftingBehindId, 'lead-descent');
  assert.ok(draft5m.draftBenefit > draft12m.draftBenefit, 'Closer follower (5m) must have higher draft benefit than 12m');
  assert.equal(draft25m.draftBenefit, 0, 'Follower 25m back (outside 18m limit) receives 0 draft');
});

test('partitionPelotonGroups preserves group cohesion on fast descents with gaps up to 14m', () => {
  // Two riders separated by 12.0m on flat (0 gradient, speed 10 m/s) -> splits into 2 groups
  const flatRiders: Partial<RiderState>[] = [
    { id: 'lead-flat', distance: 500, speed: 10, currentGradient: 0 },
    { id: 'chaser-flat', distance: 488, speed: 10, currentGradient: 0 },
  ];
  const flatGroups = partitionPelotonGroups(flatRiders as RiderState[]);
  assert.equal(flatGroups.length, 2, 'Flat riders with 12m gap should split (threshold 8.5m)');

  // Two riders separated by 12.0m on descent (-0.08 gradient, speed 20 m/s) -> stays in 1 group (threshold ~15.3m)
  const descentRiders: Partial<RiderState>[] = [
    { id: 'lead-desc', distance: 500, speed: 20, currentGradient: -0.08 },
    { id: 'chaser-desc', distance: 488, speed: 20, currentGradient: -0.08 },
  ];
  const descentGroups = partitionPelotonGroups(descentRiders as RiderState[]);
  assert.equal(descentGroups.length, 1, 'Descent riders with 12m gap must stay in 1 unified peloton group');
  assert.equal(descentGroups[0].riderIds.length, 2);
});

test('Difficulty multipliers: getDifficultyAiDrainMultiplier returns 1.10 (easy), 1.0 (normal), 0.90 (hard), 0.80 (expert)', () => {
  assert.equal(getDifficultyAiDrainMultiplier('easy'), 1.10);
  assert.equal(getDifficultyAiDrainMultiplier('normal'), 1.0);
  assert.equal(getDifficultyAiDrainMultiplier('hard'), 0.90);
  assert.equal(getDifficultyAiDrainMultiplier('expert'), 0.80);
  assert.equal(getDifficultyAiDrainMultiplier(undefined), 1.0);
});

test('Difficulty W balance drain: Easy drains 10% faster, Normal is parity (1.0x), Hard -10%, Expert -20% for AI riders', () => {
  const currentWPrime = 20000;
  const wPrimeMax = 20000;
  const criticalPower = 300;
  const powerWatts = 400; // 100W above CP
  const dtSeconds = 5;

  // Normal / parity baseline: 100W * 5s = 500 Joules burned
  const normalResult = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
    drainMultiplier: 1.0,
  });
  assert.equal(normalResult.deltaJoules, -500);
  assert.equal(normalResult.newWPrime, 19500);

  // Easy: 10% faster AI drain (multiplier 1.10) -> 100W * 5s * 1.10 = 550 Joules burned
  const easyResult = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
    drainMultiplier: 1.10,
  });
  assert.ok(Math.abs(easyResult.deltaJoules + 550) < 0.001);
  assert.ok(Math.abs(easyResult.newWPrime - 19450) < 0.001);

  // Hard: 10% slower drain (multiplier 0.90) -> 100W * 5s * 0.90 = 450 Joules burned
  const hardResult = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
    drainMultiplier: 0.90,
  });
  assert.equal(hardResult.deltaJoules, -450);
  assert.equal(hardResult.newWPrime, 19550);

  // Expert: 20% slower drain (multiplier 0.80) -> 100W * 5s * 0.80 = 400 Joules burned
  const expertResult = updateWPrimeBalance({
    currentWPrime,
    wPrimeMax,
    criticalPower,
    powerWatts,
    dtSeconds,
    drainMultiplier: 0.80,
  });
  assert.equal(expertResult.deltaJoules, -400);
  assert.equal(expertResult.newWPrime, 19600);
});

test('Difficulty Glycogen drain: Easy burns 10% faster, Hard burns 10% slower, Expert burns 20% slower vs Normal', () => {
  const params = {
    powerWatts: 350,
    dtSeconds: 60,
    currentGlycogenPercent: 100,
    weightKg: 70,
    glycogenMultiplier: 1.0,
  };

  const normalMetab = updateMetabolism({ ...params, drainMultiplier: 1.0 });
  const normalDrop = 100 - normalMetab.nextGlycogenPercent;

  const easyMetab = updateMetabolism({ ...params, drainMultiplier: 1.10 });
  const easyDrop = 100 - easyMetab.nextGlycogenPercent;

  const hardMetab = updateMetabolism({ ...params, drainMultiplier: 0.90 });
  const hardDrop = 100 - hardMetab.nextGlycogenPercent;

  const expertMetab = updateMetabolism({ ...params, drainMultiplier: 0.80 });
  const expertDrop = 100 - expertMetab.nextGlycogenPercent;

  assert.ok(
    Math.abs(easyDrop - normalDrop * 1.10) < 0.001,
    `Easy drop (${easyDrop}) should be 110% of normal drop (${normalDrop})`
  );
  assert.ok(
    Math.abs(hardDrop - normalDrop * 0.90) < 0.001,
    `Hard drop (${hardDrop}) should be 90% of normal drop (${normalDrop})`
  );
  assert.ok(
    Math.abs(expertDrop - normalDrop * 0.80) < 0.001,
    `Expert drop (${expertDrop}) should be 80% of normal drop (${normalDrop})`
  );
});

test('Classics AI attacks on gravel/cobbles: does not attack at race start or immediately on entry, and avoids pack mob attacks', () => {
  setActiveRoute(STRADE_ROUTE);

  const classicsRider1: Partial<RiderState> = {
    id: 'classics-1',
    name: 'Classics Pro 1',
    bib: 2,
    criticalPower: 400,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    phenotype: 'Classics',
    archetype: 'rouleur',
    distance: 200, // 200m into race (sector 1 is sterrato gravel 0km - 9km)
    harmony: 70,
    isBonked: false,
    attackCooldown: 0,
    speed: 10,
  };

  const dummyMate: Partial<RiderState> = {
    id: 'mate-2',
    name: 'Team Mate',
    bib: 3,
    criticalPower: 380,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    phenotype: 'Classics',
    archetype: 'rouleur',
    distance: 198,
    harmony: 70,
    isBonked: false,
    attackCooldown: 0,
    speed: 10,
  };

  const riders = [classicsRider1 as RiderState, dummyMate as RiderState];
  const groups = partitionPelotonGroups(riders);

  // 1. At race start (<2.0km into race), even though surface is gravel, MUST NOT attack
  for (let i = 0; i < 50; i++) {
    const decision = updateAiRiderDecisions(classicsRider1 as RiderState, riders, groups, 1.0);
    assert.notEqual(decision.role, 'attack', 'Must not attack in neutral opening rollout (< 2.0km)');
  }

  // 2. Now test a rough sector that starts at km 8.0:
  // In STRADE_ROUTE, Sector 2 is San Martino in Grania (km 8.0 to km 17.0, sterrato)
  // Move riders to km 8.2 (only 200m into gravel sector, less than 1,000m buffer)
  classicsRider1.distance = 8200;
  dummyMate.distance = 8198;
  const groups2 = partitionPelotonGroups(riders);

  for (let i = 0; i < 50; i++) {
    const decision = updateAiRiderDecisions(classicsRider1 as RiderState, riders, groups2, 1.0);
    assert.notEqual(decision.role, 'attack', 'Must not attack immediately upon entering rough sector (< 1,000m into sector)');
  }

  // 3. Move deep into rough sector: 3,000m into Monte Sante Marie (km 23.0 to km 31.0, distance 26,000m)
  // If a teammate is ALREADY attacking, rider 1 must NOT launch a concurrent attack
  dummyMate.targetRole = 'attack';
  classicsRider1.distance = 26000;
  dummyMate.distance = 26005;
  const groups3 = partitionPelotonGroups(riders);

  for (let i = 0; i < 50; i++) {
    const decision = updateAiRiderDecisions(classicsRider1 as RiderState, riders, groups3, 1.0);
    assert.notEqual(decision.role, 'attack', 'Must not attack when a group member is already attacking');
  }

  setActiveRoute(CLASSIC_ROUTE);
});

test('AI Pull <-> Draft roleCooldown (18s hysteresis) prevents rapid flipping while allowing urgent attacks', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const rider1: Partial<RiderState> = {
    id: 'r1',
    name: 'Test Sprinter',
    bib: 2,
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    criticalPower: 380,
    wPrimeMax: 24000,
    wPrimeBal: 24000,
    maxSprintPower: 1400,
    weightKg: 74,
    distance: 28000,
    speed: 12.0,
    power: 300,
    targetRole: 'pull', // Currently pulling
    roleCooldown: 15.0, // 15s remaining on cooldown
    harmony: 80,
    isBonked: false,
    pacelinePhase: 'following',
  };
  const rider2: Partial<RiderState> = {
    ...rider1,
    id: 'r2',
    bib: 4,
    distance: 28002,
    targetRole: 'pull',
    roleCooldown: 0,
  };
  const riders = [rider1 as RiderState, rider2 as RiderState];
  const groups = partitionPelotonGroups(riders);

  // Sprinter normally wants to 'draft', but roleCooldown > 0 must hold 'pull'
  const decisionHold = updateAiRiderDecisions(rider1 as RiderState, riders, groups, 1.0);
  assert.equal(decisionHold.role, 'pull', 'Must hold pull while roleCooldown > 0');
  assert.equal(rider1.roleCooldown, 14.0, 'roleCooldown must decrement by dtSeconds');

  // Once roleCooldown expires, rider can switch to 'draft' and sets a new 18s cooldown
  rider1.roleCooldown = 0.5;
  const decisionSwitch = updateAiRiderDecisions(rider1 as RiderState, riders, groups, 1.0);
  assert.equal(decisionSwitch.role, 'draft', 'Must switch to draft once roleCooldown expires');
  assert.equal(rider1.roleCooldown, 18.0, 'Switching between pull and draft must set 18s roleCooldown');

  // Urgent 'attack' bypasses roleCooldown immediately
  rider1.targetRole = 'draft';
  rider1.roleCooldown = 18.0;
  rider1.bib = 1;
  rider1.archetype = 'puncheur';
  rider1.phenotype = 'Puncheur';
  rider1.harmony = 0;
  groups[0].harmony = 0;
  const decisionAttack = updateAiRiderDecisions(rider1 as RiderState, riders, groups, 1.0);
  assert.equal(decisionAttack.role, 'attack', 'Urgent attack must bypass roleCooldown');
});

test('Group-wide chatterCooldown (15s) suppresses duplicate speech while preserving triggerEmoji', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const r1: Partial<RiderState> = {
    id: 'chat1',
    name: 'Rider One',
    bib: 2,
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    criticalPower: 380,
    wPrimeMax: 24000,
    wPrimeBal: 24000,
    maxSprintPower: 1100,
    weightKg: 70,
    distance: 5000,
    speed: 11.0,
    power: 280,
    targetRole: 'pull',
    harmony: 10,
    isBonked: false,
    pacelinePhase: 'following',
  };
  const r2: Partial<RiderState> = {
    ...r1,
    id: 'chat2',
    name: 'Rider Two',
    bib: 4,
    distance: 5002,
  };
  const riders = [r1 as RiderState, r2 as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 10;
  groups[0].chatterCooldown = 0;

  // First rider speaks and activates 15s group chatterCooldown
  const d1 = updateAiRiderDecisions(r1 as RiderState, riders, groups, 1.0);
  assert.ok(d1.speech, 'First rider in group should speak');
  assert.equal(groups[0].chatterCooldown, 15.0, 'Group chatterCooldown must be set to 15s');

  // Second rider in the same group has speech suppressed, but keeps angry emoji
  const d2 = updateAiRiderDecisions(r2 as RiderState, riders, groups, 1.0);
  assert.equal(d2.speech, undefined, 'Second rider speech must be suppressed during 15s group chatterCooldown');
  assert.ok(d2.triggerEmoji === '😤' || d2.triggerEmoji === '😠', 'Second rider must still preserve emotional triggerEmoji');
});

test('Breakaway failed attacks escalate cooldown and require 80% W Prime to retry', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const attacker: Partial<RiderState> = {
    id: 'brk1',
    name: 'Breakaway Rider',
    bib: 1,
    archetype: 'puncheur',
    phenotype: 'Breakaway',
    criticalPower: 380,
    wPrimeMax: 24000,
    wPrimeBal: 2400, // 10% W' (< 15% -> caught!)
    maxSprintPower: 1100,
    weightKg: 70,
    distance: 5000,
    speed: 11.0,
    power: 500,
    targetRole: 'attack',
    failedAttackCount: 1, // Already failed once before
    attackCooldown: 0,
    harmony: 0,
    isBonked: false,
  };
  const chaser: Partial<RiderState> = {
    ...attacker,
    id: 'brk2',
    bib: 2,
    distance: 4990, // 10m behind (< 20m gap)
    targetRole: 'draft',
    wPrimeBal: 24000,
  };
  const riders = [attacker as RiderState, chaser as RiderState];
  const groups = partitionPelotonGroups(riders);
  groups[0].harmony = 0;

  // 2nd failed attack escalates cooldown to 45 * (1 + 1 * 0.75) = 78.75s
  const dCatch = updateAiRiderDecisions(attacker as RiderState, riders, groups, 1.0);
  assert.ok(dCatch.role === 'draft' || dCatch.role === 'recover', 'Failed attack backs off to draft or Z2 recover');
  assert.equal(attacker.failedAttackCount, 2);
  assert.equal(attacker.attackCooldown, 78.75, '2nd failed attack must escalate cooldown to 78.75s');

  // Even after cooldown expires, rider with 70% W' (< 80%) must not retry attack
  attacker.targetRole = 'draft';
  attacker.attackCooldown = 0;
  attacker.wPrimeBal = 24000 * 0.70;
  const dRetry = updateAiRiderDecisions(attacker as RiderState, riders, groups, 1.0);
  assert.notEqual(dRetry.role, 'attack', 'Rider with failedAttackCount > 0 and W Prime < 80% must not retry attack');
});

test('Team Race AI: domestiques pull with leader, chase opponent attacks (unless teammate chasing), and sit in when ahead/behind leader', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const leader: Partial<RiderState> = {
    id: 'team-leader',
    name: 'Team Leader',
    team: 'Team Alpha',
    teamRole: 'leader',
    raceMode: 'team',
    bib: 1,
    archetype: 'all-rounder',
    phenotype: 'GC',
    criticalPower: 400,
    wPrimeMax: 25000,
    wPrimeBal: 25000,
    maxSprintPower: 1100,
    weightKg: 66,
    distance: 5000,
    speed: 12.0,
    power: 350,
    targetRole: 'draft',
    harmony: 100,
    isBonked: false,
  };
  const dom1: Partial<RiderState> = {
    ...leader,
    id: 'dom1',
    name: 'Domestique 1',
    teamRole: 'domestique',
    bib: 2,
    distance: 5002,
    targetRole: 'pull',
  };
  const dom2: Partial<RiderState> = {
    ...dom1,
    id: 'dom2',
    name: 'Domestique 2',
    bib: 3,
    distance: 5001,
  };
  const opponent: Partial<RiderState> = {
    ...leader,
    id: 'opp1',
    name: 'Opponent',
    team: 'Team Beta',
    bib: 4,
    distance: 5003,
    targetRole: 'draft',
  };

  const riders = [leader as RiderState, dom1 as RiderState, dom2 as RiderState, opponent as RiderState];
  const groups = partitionPelotonGroups(riders);

  // 1. In lead group with leader, no attack -> domestique pulls
  const dPull = updateAiRiderDecisions(dom1 as RiderState, riders, groups, 1.0);
  assert.equal(dPull.role, 'pull', 'Domestique in lead group with leader must pull');

  // 2. Opponent attacks -> dom1 reacts via follow-attack or bridge
  opponent.targetRole = 'attack';
  const dChase = updateAiRiderDecisions(dom1 as RiderState, riders, groups, 1.0);
  assert.ok(
    dChase.role === 'follow-attack' || dChase.role === 'bridge',
    'Domestique must respond to opponent attack in group'
  );

  // 3. If dom1 is already following/bridging, dom2 stays in pull mode
  dom1.targetRole = 'follow-attack';
  const dStayPull = updateAiRiderDecisions(dom2 as RiderState, riders, groups, 1.0);
  assert.equal(dStayPull.role, 'pull', 'Second domestique must stay in pull when teammate is already following/bridging');

  // 4. If own leader attacks, domestique does NOT follow/bridge
  opponent.targetRole = 'draft';
  dom1.targetRole = 'pull';
  leader.targetRole = 'attack';
  const dNoChaseLeader = updateAiRiderDecisions(dom1 as RiderState, riders, groups, 1.0);
  assert.notEqual(dNoChaseLeader.role, 'bridge', 'Domestique must not bridge own leader attack');
  assert.notEqual(dNoChaseLeader.role, 'follow-attack', 'Domestique must not follow-attack own leader attack');

  // 5. Domestique in a group BEHIND leader's group -> sits in / drafts
  leader.targetRole = 'draft';
  leader.distance = 6000;
  dom1.distance = 5000;
  dom1.targetRole = 'draft';
  dom1.roleCooldown = 0;
  const splitGroups = partitionPelotonGroups(riders);
  const dBehind = updateAiRiderDecisions(dom1 as RiderState, riders, splitGroups, 1.0);
  assert.equal(dBehind.role, 'draft', 'Domestique behind leader group must sit in / draft');

  // 6. Domestique in a group AHEAD of leader's group -> sits in / drafts (unless opponent attacks)
  leader.distance = 4000;
  dom1.distance = 6000;
  opponent.distance = 6002;
  const aheadGroups = partitionPelotonGroups(riders);
  const dAhead = updateAiRiderDecisions(dom1 as RiderState, riders, aheadGroups, 1.0);
  assert.equal(dAhead.role, 'draft', 'Domestique ahead of leader group must sit in / draft when no attack');

  opponent.targetRole = 'attack';
  const dAheadChase = updateAiRiderDecisions(dom1 as RiderState, riders, aheadGroups, 1.0);
  assert.ok(
    dAheadChase.role === 'follow-attack' || dAheadChase.role === 'bridge',
    'Domestique ahead of leader group must follow/bridge opponent attack in their group'
  );
});

test('isDangerousAttacker correctly identifies high-threat riders vs low-threat domestiques', () => {
  const player: Partial<RiderState> = { id: 'player', isPlayer: true, rating: 35 };
  const rival: Partial<RiderState> = { id: 'rival', isRival: true, rating: 36 };
  const teamLeader: Partial<RiderState> = { id: 'leader', teamRole: 'leader', rating: 37 };
  const highRatedPro: Partial<RiderState> = { id: 'pro', rating: 42.5 };
  const nobodyDomestique: Partial<RiderState> = { id: 'dom', teamRole: 'domestique', isRival: false, isPlayer: false, rating: 31.0 };

  assert.equal(isDangerousAttacker(player as RiderState), true, 'Player is always considered dangerous');
  assert.equal(isDangerousAttacker(rival as RiderState), true, 'Rival is considered dangerous');
  assert.equal(isDangerousAttacker(teamLeader as RiderState), true, 'Team leader is considered dangerous');
  assert.equal(isDangerousAttacker(highRatedPro as RiderState), true, 'Rider with rating >= 38 is considered dangerous');
  assert.equal(isDangerousAttacker(nobodyDomestique as RiderState), false, 'Low-rated domestique is not considered dangerous');
});

test('triggerTacticalAttackResponse: dangerous attack triggers rival wheel-jump and chase organization, while domestique attack is let go', () => {
  // Case A: Nobody domestique attacks
  const domAttacker: Partial<RiderState> = { id: 'dom-1', distance: 1005, team: 'teamA', teamRole: 'domestique', isRival: false, isPlayer: false, rating: 30 };
  const rival1: Partial<RiderState> = { id: 'r1', distance: 1000, team: 'teamB', isRival: true, rating: 42, wPrimeBal: 19000, wPrimeMax: 20000, criticalPower: 380, maxSprintPower: 1200 };
  const rouleurChaser: Partial<RiderState> = { id: 'rouleur', distance: 998, team: 'teamC', archetype: 'rouleur', rating: 36, wPrimeBal: 18000, wPrimeMax: 20000, criticalPower: 360 };

  const ridersCaseA = [domAttacker, rival1, rouleurChaser] as RiderState[];
  const groupsCaseA: PelotonGroup[] = [
    {
      id: 'grp-1',
      name: 'Pack',
      riderIds: ['dom-1', 'r1', 'rouleur'],
      leaderId: 'dom-1',
      avgSpeed: 12,
      leadDistance: 1005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 60,
      pullerRatio: 0.33,
    },
  ];

  const resultDom = triggerTacticalAttackResponse('dom-1', groupsCaseA, ridersCaseA);
  assert.equal(resultDom.isDangerous, false, 'Domestique attack must not be flagged as dangerous');
  assert.equal(resultDom.reactingRiderIds.length, 0, 'No rivals jump on the wheel of an unthreatening domestique');

  // Case B: Dangerous rival attacks!
  const proAttacker: Partial<RiderState> = { id: 'pogacar', distance: 1005, team: 'teamUAE', isRival: true, rating: 46, criticalPower: 420 };
  const rivalJonas: Partial<RiderState> = {
    id: 'vingegaard',
    name: 'Jonas Vingegaard',
    distance: 1002,
    team: 'teamVisma',
    isRival: true,
    rating: 45,
    wPrimeBal: 19500,
    wPrimeMax: 20000,
    criticalPower: 410,
    maxSprintPower: 1150,
  };
  const chaseDomestique: Partial<RiderState> = {
    id: 'knaven',
    name: 'Servais Knaven',
    distance: 998,
    team: 'teamQuickStep',
    teamRole: 'domestique',
    archetype: 'rouleur',
    rating: 34,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    criticalPower: 350,
  };

  const ridersCaseB = [proAttacker, rivalJonas, chaseDomestique] as RiderState[];
  const groupsCaseB: PelotonGroup[] = [
    {
      id: 'grp-lead',
      name: 'Lead Pack',
      riderIds: ['pogacar', 'vingegaard', 'knaven'],
      leaderId: 'pogacar',
      avgSpeed: 13,
      leadDistance: 1005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 50,
      pullerRatio: 0.33,
    },
  ];

  const resultDangerous = triggerTacticalAttackResponse('pogacar', groupsCaseB, ridersCaseB, true);
  assert.equal(resultDangerous.isDangerous, true, 'High-rated rival attack must be flagged dangerous');
  assert.ok((groupsCaseB[0]?.harmony ?? 0) >= 75, 'Group harmony receives rally boost (+25)');
  assert.ok(resultDangerous.reactingRiderIds.includes('vingegaard'), 'Rival Jonas marks and jumps on the wheel');
  assert.equal(rivalJonas.targetRole, 'follow-attack', 'Jumping rival enters follow-attack role to latch onto attacker wheel');
  assert.equal(chaseDomestique.targetRole, 'follow-attack', 'Chase domestique enters follow-attack role to close gap to attacker');
});

test('triggerTacticalAttackResponse applies 1-3s reaction delay when forceJump is false', () => {
  const proAttacker: Partial<RiderState> = {
    id: 'remco',
    name: 'Remco Evenepoel',
    distance: 5000,
    speed: 13.5,
    rating: 88,
    isRival: true,
  };
  const rivalWout: Partial<RiderState> = {
    id: 'wout',
    name: 'Wout van Aert',
    distance: 4995,
    speed: 13.0,
    rating: 86,
    isRival: true,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    criticalPower: 380,
  };

  const riders = [proAttacker, rivalWout] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'grp-lead',
      name: 'Lead Pack',
      riderIds: ['remco', 'wout'],
      leaderId: 'remco',
      avgSpeed: 13,
      leadDistance: 5000,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 50,
      pullerRatio: 0.5,
    },
  ];

  let result = triggerTacticalAttackResponse('remco', groups, riders, false, 50.0);
  for (let attempt = 0; attempt < 20 && !result.reactingRiderIds.includes('wout'); attempt++) {
    result = triggerTacticalAttackResponse('remco', groups, riders, false, 50.0);
  }
  assert.equal(result.isDangerous, true);
  assert.ok(result.reactingRiderIds.includes('wout'), 'Wout should be selected to jump on wheel');
  assert.ok(
    typeof rivalWout.attackReactionDelay === 'number' &&
    rivalWout.attackReactionDelay >= 1.0 &&
    rivalWout.attackReactionDelay <= 3.0,
    'Rival must have attackReactionDelay between 1.0 and 3.0s'
  );
  // Before delay expires, rider has not immediately attacked yet
  assert.notEqual(rivalWout.targetRole, 'attack', 'Rider should not instantly switch role before countdown');

  // When computeAiDecision ticks down the delay
  updateAiRiderDecisions(rivalWout as RiderState, riders, groups, 0.5);
  assert.ok(rivalWout.attackReactionDelay < 3.0, 'Delay ticks down');

  // Tick remaining seconds so delay reaches 0
  const remaining = rivalWout.attackReactionDelay;
  const decision2 = updateAiRiderDecisions(rivalWout as RiderState, riders, groups, remaining + 0.1);
  assert.equal(decision2.role, 'follow-attack', 'Rider enters follow-attack once reaction delay expires');
  assert.equal(rivalWout.attackReactionDelay, undefined, 'Reaction delay is cleared on launch');
});

test('Early race conservation: attacks within first 3.5km are not treated as dangerous moves requiring chase', () => {
  const earlyAttacker: Partial<RiderState> = {
    id: 'early-bird',
    name: 'Early Attacker',
    distance: 1200, // 1.2 km into race
    speed: 13.0,
    rating: 85,
  };
  const rival: Partial<RiderState> = {
    id: 'calm-rival',
    name: 'Calm Rival',
    distance: 1195,
    speed: 12.5,
    rating: 86,
    wPrimeBal: 20000,
    wPrimeMax: 20000,
    criticalPower: 350,
  };

  const riders = [earlyAttacker, rival] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'pack',
      name: 'Peloton',
      riderIds: ['early-bird', 'calm-rival'],
      leaderId: 'early-bird',
      avgSpeed: 12.5,
      leadDistance: 1200,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 60,
      pullerRatio: 0.5,
    },
  ];

  const result = triggerTacticalAttackResponse('early-bird', groups, riders, false, 50.0);
  assert.equal(result.isDangerous, false, 'Early race attacks (< 3.5km) must not trigger full dangerous response');
  assert.equal(result.reactingRiderIds.length, 0, 'No riders should frantically jump');
});

test('Follow Wheel operates anywhere in the race and boosts power when target attacks or chases', () => {
  const targetAttacker: Partial<RiderState> = {
    id: 'attacker1',
    name: 'Tadej',
    distance: 1010, // 10m ahead
    speed: 14.0,
    power: 480, // Attacking above CP
    criticalPower: 360,
    targetRole: 'attack',
  };
  const playerFollower: Partial<RiderState> = {
    id: 'player',
    name: 'Player',
    distance: 1000,
    speed: 13.0,
    criticalPower: 300,
    maxSprintPower: 900,
    followTargetId: 'attacker1',
  };

  const riders = [playerFollower, targetAttacker] as RiderState[];
  const group: PelotonGroup = {
    id: 'grp1',
    name: 'Lead',
    riderIds: ['player', 'attacker1'],
    leaderId: 'attacker1',
    avgSpeed: 13.5,
    leadDistance: 1010,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
    harmony: 50,
    pullerRatio: 0.5,
  };

  // Even at 1.0 km (not final 3km), follow-wheel works and provides attack bridging power
  const tactical = calculateTacticalWattage(
    playerFollower as RiderState,
    'draft',
    riders,
    [group]
  );

  assert.ok(tactical.statusText.includes('Following Attack'), 'Status reports following attack');
  assert.ok(tactical.calculatedWatts > 300, 'Wattage is elevated above CP to bridge/follow the attacking target');
  assert.ok(tactical.calculatedWatts <= 450, `Follow Wheel wattage (${tactical.calculatedWatts}W) must cap at attack max (~150% CP = 450W), not all-out sprint`);
});

test('triggerTacticalAttackResponse limits attack reaction speech to at most 1 speaker per group', () => {
  const attacker: Partial<RiderState> = { id: 'att', name: 'Attacker', distance: 5005, team: 'T1', isRival: true, rating: 45, criticalPower: 400 };
  const rival1: Partial<RiderState> = { id: 'r1', name: 'Rival 1', distance: 5002, team: 'T2', isRival: true, rating: 44, wPrimeBal: 18000, wPrimeMax: 20000, criticalPower: 390, maxSprintPower: 1100 };
  const rival2: Partial<RiderState> = { id: 'r2', name: 'Rival 2', distance: 5001, team: 'T3', isRival: true, rating: 43, wPrimeBal: 18000, wPrimeMax: 20000, criticalPower: 390, maxSprintPower: 1100 };
  const chaser1: Partial<RiderState> = { id: 'c1', name: 'Chaser 1', distance: 4999, team: 'T4', teamRole: 'domestique', archetype: 'rouleur', rating: 34, wPrimeBal: 18000, wPrimeMax: 20000, criticalPower: 350 };
  const chaser2: Partial<RiderState> = { id: 'c2', name: 'Chaser 2', distance: 4998, team: 'T5', teamRole: 'domestique', archetype: 'rouleur', rating: 34, wPrimeBal: 18000, wPrimeMax: 20000, criticalPower: 350 };
  const chaserLowW: Partial<RiderState> = { id: 'cLow', name: 'Low W Chaser', distance: 4997, team: 'T6', teamRole: 'domestique', archetype: 'rouleur', rating: 34, wPrimeBal: 6000, wPrimeMax: 20000, criticalPower: 350 }; // 30% W' (< 40%)

  const riders = [attacker, rival1, rival2, chaser1, chaser2, chaserLowW] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'grp-chatter',
      name: 'Pack',
      riderIds: ['att', 'r1', 'r2', 'c1', 'c2', 'cLow'],
      leaderId: 'att',
      avgSpeed: 12,
      leadDistance: 5005,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 50,
      pullerRatio: 0.5,
      chatterCooldown: 0,
    },
  ];

  triggerTacticalAttackResponse('att', groups, riders, true, 50.0);
  const speakers = [rival1, rival2, chaser1, chaser2, chaserLowW].filter((r) => !!r.recentSpeech);
  assert.equal(speakers.length, 1, 'At most 1 rider in the group may speak during an attack response');
  assert.equal(groups[0].chatterCooldown, 15.0, 'Group chatterCooldown must lock at 15s');
  assert.notEqual(chaserLowW.targetRole, 'follow-attack', 'Chaser with < 40% W Prime (30%) must not launch a follow-attack');
  assert.notEqual(chaserLowW.targetRole, 'bridge', 'Chaser with < 40% W Prime (30%) must not launch a bridge');
  assert.equal(chaser1.chaseCommitTimer, 10.0, 'Responder launching a follow-attack must receive a 10s commitment timer');
});

test('Bridge commitment holds for 10s minimum unless W Prime < 20% or target group caught (switches to draft/pull)', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const attacker: Partial<RiderState> = {
    id: 'brk-att',
    name: 'Breakaway Attacker',
    distance: 6040, // 40m ahead in another group
    speed: 13.0,
    power: 450,
    criticalPower: 380,
    wPrimeBal: 16000,
    wPrimeMax: 20000,
    isRival: true,
    rating: 45,
    targetRole: 'attack',
  };
  const chaser: Partial<RiderState> = {
    id: 'chaser-1',
    name: 'Committed Bridger',
    distance: 6000,
    speed: 12.5,
    power: 420,
    criticalPower: 360,
    wPrimeBal: 12000,
    wPrimeMax: 20000, // 60% W'
    maxSprintPower: 1000,
    archetype: 'rouleur',
    targetRole: 'bridge',
    chaseCommitTimer: 10.0,
    harmony: 80,
    isBonked: false,
  };

  const riders = [attacker as RiderState, chaser as RiderState];
  const groups = partitionPelotonGroups(riders);

  // Ticks 2s into bridge (still 8s commit left, W' = 60%, group ahead still >4m away) -> stays committed to bridge
  const dHold = updateAiRiderDecisions(chaser as RiderState, riders, groups, 2.0);
  assert.equal(dHold.role, 'bridge', 'Must hold bridge during 10s commitment');
  assert.equal(chaser.chaseCommitTimer, 8.0, 'chaseCommitTimer decrements accurately');

  // If W' drops below 20% -> aborts bridge cleanly to avoid bonking (draft in group or Z2 recover if solo)
  chaser.wPrimeBal = 3600; // 18% W'
  const dLowW = updateAiRiderDecisions(chaser as RiderState, riders, groups, 1.0);
  assert.ok(dLowW.role === 'draft' || dLowW.role === 'recover', 'Must abort bridge when W Prime drops below 20%');
  assert.equal(chaser.chaseCommitTimer, 0, 'chaseCommitTimer cleared on abort');

  // Re-test goal reached: bridger has W' = 60% and catches next group (merged into same group and attacker stops attacking)
  chaser.targetRole = 'bridge';
  chaser.chaseCommitTimer = 7.0;
  chaser.wPrimeBal = 12000;
  attacker.distance = 6002;
  attacker.targetRole = 'pull';
  attacker.power = 380;
  const mergedGroups = partitionPelotonGroups(riders);
  const dCaught = updateAiRiderDecisions(chaser as RiderState, riders, mergedGroups, 1.0);
  assert.ok(dCaught.role === 'draft' || dCaught.role === 'pull', 'Must switch to draft (1) or pull (2) once target group is caught');
});

test('Attack W Prime commitment (60% launch -> ~22% commit) and bonk avoidance outside desperate situations', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const rider: Partial<RiderState> = {
    id: 'atk-commit',
    name: 'Attacking Contender',
    bib: 1,
    distance: 6000, // Mid-race (far from final 1.5km)
    speed: 12.0,
    power: 450,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 5600, // 28% W': committed below 60% but above 22% bailout
    maxSprintPower: 1100,
    archetype: 'puncheur',
    targetRole: 'attack',
    harmony: 0,
    isBonked: false,
  };
  const packMate: Partial<RiderState> = {
    id: 'pack-mate',
    name: 'Pack Mate',
    bib: 2,
    distance: 5995, // 5m behind (< 20m breakaway gap)
    speed: 12.0,
    power: 300,
    criticalPower: 360,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    targetRole: 'draft',
  };

  const riders = [rider as RiderState, packMate as RiderState];
  const groups = partitionPelotonGroups(riders);

  // At 28% W' mid-attack, rider stays committed to attacking!
  const dCommit = updateAiRiderDecisions(rider as RiderState, riders, groups, 0.5);
  assert.equal(dCommit.role, 'attack', 'Rider must stay committed to attack down toward ~22% W Prime');

  // At 20% W' (< 22% bailout) mid-race, rider backs off cleanly to avoid bonking
  rider.wPrimeBal = 4000; // 20% W'
  const dBail = updateAiRiderDecisions(rider as RiderState, riders, groups, 0.5);
  assert.equal(dBail.role, 'draft', 'Rider backs off around ~22% W Prime in non-desperate race situations to avoid bonking');

  // Cannot launch a new attack with 50% W' (< 60% requirement)
  rider.targetRole = 'draft';
  rider.attackCooldown = 0;
  rider.wPrimeBal = 10000; // 50% W'
  const dNoLaunch = updateAiRiderDecisions(rider as RiderState, riders, groups, 0.5);
  assert.notEqual(dNoLaunch.role, 'attack', 'Rider with 50% W Prime (< 60%) must not launch a new attack');

  // Non-desperate bonk-avoidance governor: at 15% W' mid-race, targetPower capped <= 95% CP
  rider.wPrimeBal = 3000; // 15% W'
  const dSafe = updateAiRiderDecisions(rider as RiderState, riders, groups, 0.5);
  assert.ok(dSafe.targetPower <= 380 * 0.95, `Non-desperate rider at 15% W' must cap power <= 95% CP (got ${dSafe.targetPower}W)`);

  // Desperate situation (inside final 1.5km at 15% W'): bypasses conservation and digs past threshold
  rider.distance = 47500; // 1.0km to go on CLASSIC_ROUTE (48.5km)
  packMate.distance = 47400;
  rider.targetRole = 'attack';
  const finalGroups = partitionPelotonGroups(riders);
  const dFinalDesperate = updateAiRiderDecisions(rider as RiderState, riders, finalGroups, 0.5);
  assert.ok(dFinalDesperate.targetPower > 380, 'Rider inside final 1.5km bypasses energy-saving mode and digs past threshold at low W Prime');
});

test('calculateTacticalWattage attack uses 1.50x CP attack wattage rather than sprint power', () => {
  const rider: Partial<RiderState> = {
    id: 'player',
    name: 'Player',
    distance: 46500, // 2 km to go (outside final 1 km Sprint window)
    speed: 12.0,
    power: 300,
    criticalPower: 380,
    maxSprintPower: 1150,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    targetRole: 'attack',
    controlMode: 'tactical',
    isBonked: false,
  };
  const riders = [rider as RiderState];
  const groups = partitionPelotonGroups(riders);
  const res = calculateTacticalWattage(rider as RiderState, 'attack', riders, groups);
  assert.equal(res.calculatedWatts, Math.round(380 * 1.50), 'Attack tactical wattage uses 1.50x CP (570W) instead of sprint watts');
});

test('AI 20%-30% W Prime hysteresis: solo rides Z2 (75% CP) until 30%, group drafts immediately ignoring 18s cooldown, final 1.5km bypasses, domestiques keep 15%, sprinters stay drafting', () => {
  setActiveRoute(CLASSIC_ROUTE);

  // 1. Solo rider drops below 20% W' -> Zone 2 (75% CP) 'recover', holds at 25%, resumes normal solo riding at 30%
  const soloRider: Partial<RiderState> = {
    id: 'solo-1',
    name: 'Solo Rider',
    bib: 10,
    distance: 10000,
    speed: 11.0,
    power: 340,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 3800, // 19% W' (< 20%)
    maxSprintPower: 1100,
    archetype: 'rouleur',
    targetRole: 'pull',
    isBonked: false,
  };
  const soloGroups = partitionPelotonGroups([soloRider as RiderState]);

  const dSoloEnter = updateAiRiderDecisions(soloRider as RiderState, [soloRider as RiderState], soloGroups, 0.5);
  assert.equal(soloRider.isRecoveringWPrime, true, 'Solo rider < 20% W Prime latches recovery flag');
  assert.equal(dSoloEnter.role, 'recover', 'Solo rider < 20% W Prime enters recover role');
  assert.equal(dSoloEnter.targetPower, Math.round(380 * 0.75), 'Solo rider < 20% W Prime rides in Zone 2 (75% CP)');

  soloRider.targetRole = dSoloEnter.role;
  soloRider.wPrimeBal = 5000; // 25% W' (between 20% and 30%)
  const dSoloHold = updateAiRiderDecisions(soloRider as RiderState, [soloRider as RiderState], soloGroups, 0.5);
  assert.equal(soloRider.isRecoveringWPrime, true, 'Solo rider holds recovery mode at 25% W Prime');
  assert.equal(dSoloHold.role, 'recover', 'Solo rider stays in Zone 2 recover while < 30% W Prime');
  assert.equal(dSoloHold.targetPower, Math.round(380 * 0.75));

  soloRider.wPrimeBal = 6000; // 30% W'
  const dSoloExit = updateAiRiderDecisions(soloRider as RiderState, [soloRider as RiderState], soloGroups, 0.5);
  assert.equal(soloRider.isRecoveringWPrime, false, 'Solo rider clears recovery flag at 30% W Prime');
  assert.equal(dSoloExit.role, 'pull', 'Solo rider resumes normal solo riding at 30% W Prime');
  assert.equal(dSoloExit.targetPower, Math.round(380 * 0.90), 'Solo rouleur returns to normal 90% CP pace');

  // 2. Group rider enters draft immediately (< 20%) ignoring 18s cooldown, holds at 25%, exits immediately to pull at 30% ignoring 18s cooldown
  const leadRider: Partial<RiderState> = {
    id: 'lead-1',
    name: 'Lead Rider',
    bib: 11,
    distance: 10002,
    speed: 11.5,
    power: 350,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    maxSprintPower: 1100,
    archetype: 'all-rounder',
    targetRole: 'pull',
    isBonked: false,
  };
  const groupRider: Partial<RiderState> = {
    id: 'grp-1',
    name: 'Group Rider',
    bib: 12,
    distance: 10000,
    speed: 11.5,
    power: 350,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 3800, // 19% W'
    maxSprintPower: 1100,
    archetype: 'all-rounder',
    targetRole: 'pull',
    roleCooldown: 15.0, // Active 18s roleCooldown must be bypassed!
    harmony: 100,
    isBonked: false,
  };
  const groupList = [leadRider as RiderState, groupRider as RiderState];
  const groups = partitionPelotonGroups(groupList);

  const dGrpEnter = updateAiRiderDecisions(groupRider as RiderState, groupList, groups, 0.5);
  assert.equal(groupRider.isRecoveringWPrime, true, 'Group rider < 20% W Prime enters recovery');
  assert.equal(dGrpEnter.role, 'draft', 'Group rider immediately switches to sit in & draft ignoring 18s cooldown');

  groupRider.targetRole = dGrpEnter.role;
  groupRider.wPrimeBal = 5000; // 25% W'
  groupRider.roleCooldown = 0;
  const dGrpHold = updateAiRiderDecisions(groupRider as RiderState, groupList, groups, 0.5);
  assert.equal(dGrpHold.role, 'draft', 'Group rider holds draft at 25% W Prime until reaching 30%');

  groupRider.targetRole = dGrpHold.role;
  groupRider.wPrimeBal = 6000; // 30% W'
  groupRider.roleCooldown = 14.0; // Active 18s roleCooldown must be bypassed on exit too!
  const dGrpExit = updateAiRiderDecisions(groupRider as RiderState, groupList, groups, 0.5);
  assert.equal(groupRider.isRecoveringWPrime, false, 'Group rider exits recovery at 30% W Prime');
  assert.equal(dGrpExit.role, 'pull', 'Group rider immediately returns to Rotate & Pull at 30% W Prime ignoring cooldown');

  // 3. Final 1.5km bypasses 20%->30% recovery
  groupRider.distance = 47500; // 1.0km to go on 48.5km route
  leadRider.distance = 47502;
  groupRider.wPrimeBal = 3800; // 19% W'
  groupRider.targetRole = 'pull';
  const finalGrp = partitionPelotonGroups(groupList);
  const dFinalBypass = updateAiRiderDecisions(groupRider as RiderState, groupList, finalGrp, 0.5);
  assert.equal(groupRider.isRecoveringWPrime, false, 'Inside final 1.5km bypasses W Prime recovery mode');
  assert.notEqual(dFinalBypass.role, 'recover', 'Rider inside 1.5km does not enter Z2 recovery');

  // 4. Team Race domestiques keep their 15% cutoff
  const teamLeader: Partial<RiderState> = {
    id: 'tm-leader',
    name: 'Team Leader',
    bib: 21,
    team: 'Team A',
    teamRole: 'leader',
    raceMode: 'team',
    distance: 10002,
    speed: 11.5,
    power: 350,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    targetRole: 'pull',
    isBonked: false,
  };
  const teamDomestique: Partial<RiderState> = {
    id: 'tm-dom',
    name: 'Team Domestique',
    bib: 22,
    team: 'Team A',
    teamRole: 'domestique',
    raceMode: 'team',
    distance: 10000,
    speed: 11.5,
    power: 350,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 3600, // 18% W' (< 20%, > 15%)
    targetRole: 'pull',
    isBonked: false,
  };
  const teamRiders = [teamLeader as RiderState, teamDomestique as RiderState];
  const teamGroups = partitionPelotonGroups(teamRiders);
  const dDom18 = updateAiRiderDecisions(teamDomestique as RiderState, teamRiders, teamGroups, 0.5);
  assert.equal(dDom18.role, 'pull', 'Team Race domestique at 18% W Prime keeps pulling under 15% cutoff rule');

  teamDomestique.wPrimeBal = 2800; // 14% W' (< 15%)
  const dDom14 = updateAiRiderDecisions(teamDomestique as RiderState, teamRiders, teamGroups, 0.5);
  assert.equal(dDom14.role, 'draft', 'Team Race domestique below 15% W Prime sits in to draft');

  // 5. Paramount sit-in reasons stay intact (Sprinter stays draft even after recovering to 30%+)
  const sprinterRider: Partial<RiderState> = {
    id: 'sprinter-1',
    name: 'Pure Sprinter',
    bib: 30,
    distance: 10000,
    speed: 11.5,
    power: 280,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 3800, // 19% W'
    maxSprintPower: 1450,
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    targetRole: 'draft',
    harmony: 100,
    isBonked: false,
  };
  const sprintRiders = [leadRider as RiderState, sprinterRider as RiderState];
  leadRider.distance = 10002;
  const sprintGroups = partitionPelotonGroups(sprintRiders);
  updateAiRiderDecisions(sprinterRider as RiderState, sprintRiders, sprintGroups, 0.5);
  assert.equal(sprinterRider.isRecoveringWPrime, true);
  sprinterRider.wPrimeBal = 7000; // 35% W'
  const dSprinterAfter = updateAiRiderDecisions(sprinterRider as RiderState, sprintRiders, sprintGroups, 0.5);
  assert.equal(sprinterRider.isRecoveringWPrime, false);
  assert.equal(dSprinterAfter.role, 'draft', 'Sprinter paramount sit-in reason remains intact after recovering >= 30% W Prime');
});

test('AI riders require >= 60% W Prime for all attack/jump triggers while chasing at >= 40% W Prime', () => {
  setActiveRoute(CLASSIC_ROUTE);

  const attacker: Partial<RiderState> = {
    id: 'att-main',
    name: 'Attacker',
    distance: 6010,
    speed: 13.0,
    rating: 45,
    isRival: true,
    team: 'T1',
    targetRole: 'attack',
    criticalPower: 400,
  };
  const rivalMidW: Partial<RiderState> = {
    id: 'riv-50',
    name: 'Mid W Rival',
    distance: 6000,
    speed: 12.0,
    rating: 45,
    isRival: true,
    team: 'T2',
    wPrimeMax: 20000,
    wPrimeBal: 10000, // 50% W' (>= 40% chase OK, < 60% attack NOT OK)
    criticalPower: 400,
    maxSprintPower: 1150,
    targetRole: 'pull',
    isBonked: false,
  };
  const rivalFreshW: Partial<RiderState> = {
    id: 'riv-65',
    name: 'Fresh W Rival',
    distance: 5998,
    speed: 12.0,
    rating: 45,
    isRival: true,
    team: 'T3',
    wPrimeMax: 20000,
    wPrimeBal: 13000, // 65% W' (>= 60% attack OK)
    criticalPower: 400,
    maxSprintPower: 1150,
    targetRole: 'pull',
    isBonked: false,
  };

  const riders = [attacker, rivalMidW, rivalFreshW] as RiderState[];
  const groups: PelotonGroup[] = [
    {
      id: 'grp-1',
      name: 'Lead Group',
      riderIds: ['att-main', 'riv-50', 'riv-65'],
      leaderId: 'att-main',
      avgSpeed: 12.2,
      leadDistance: 6010,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
      harmony: 80,
    },
  ];

  // 1. triggerTacticalAttackResponse sends reacting rivals into follow-attack (even with 65% W', instead of immediate blind explosion)
  const resp = triggerTacticalAttackResponse('att-main', groups, riders, true, 50.0);
  assert.ok(!resp.reactingRiderIds.includes('riv-50'), 'Rival with 50% W Prime (< 60%) must not jump');
  assert.notEqual(rivalMidW.targetRole, 'attack', 'Rival with 50% W Prime must not enter attack role');
  assert.equal(rivalMidW.targetRole, 'follow-attack', 'Rival with 50% W Prime follows attack instead of launching blind attack');
  assert.ok(resp.reactingRiderIds.includes('riv-65'), 'Rival with 65% W Prime (>= 60%) jumps to follow the attack');
  assert.equal(rivalFreshW.targetRole, 'follow-attack', 'Fresh rival enters follow-attack to catch the wheel first');

  // 2. If attackReactionDelay finishes after rider dropped to 50% W', must enter follow-attack instead of attacking
  rivalMidW.targetRole = 'pull';
  rivalMidW.attackReactionDelay = 0.2;
  rivalMidW.chaseCooldown = 0;
  const dAfterDelay = updateAiRiderDecisions(rivalMidW as RiderState, riders, groups, 0.5);
  assert.notEqual(dAfterDelay.role, 'attack', 'Expired attackReactionDelay at 50% W Prime must not launch attack');
  assert.equal(dAfterDelay.role, 'follow-attack', 'Expired attackReactionDelay transitions cleanly to follow-attack');

  // 3. dangerousAttackerAhead in updateAiRiderDecisions must not arm attackReactionDelay below 60% W', entering follow-attack instead
  rivalMidW.targetRole = 'pull';
  rivalMidW.attackReactionDelay = undefined;
  rivalMidW.chaseCooldown = 0;
  rivalMidW.attackCooldown = 0;
  const dDanger = updateAiRiderDecisions(rivalMidW as RiderState, riders, groups, 0.5);
  assert.equal(rivalMidW.attackReactionDelay, undefined, 'Rival below 60% W Prime must not arm attackReactionDelay');
  assert.equal(dDanger.role, 'follow-attack', 'Rival at 50% W Prime follows the attack instead of burning out attacking');
});

test('peloton half-wheel shock-absorber step cushions closing followers inside draft slipstream and re-centers smoothly when clear', () => {
  setActiveRoute(CLASSIC_ROUTE);

  const leader: Partial<RiderState> = {
    id: 'hw-lead',
    name: 'Lead Rider',
    bib: 1,
    distance: 200.0,
    speed: 10.6,
    power: 260,
    criticalPower: 380,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
    pacelinePhase: 'pulling',
    targetRole: 'pull',
    controlMode: 'tactical',
  };

  const follower: Partial<RiderState> = {
    id: 'hw-follow',
    name: 'Closing Follower',
    bib: 2,
    distance: 197.95, // 2.05m gap, closing at +0.4 m/s inside center lane
    speed: 11.0,
    power: 240,
    criticalPower: 360,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
    pacelinePhase: 'following',
    targetRole: 'draft',
    controlMode: 'tactical',
  };

  const riders = [leader as RiderState, follower as RiderState];
  const groups = partitionPelotonGroups(riders);

  // Run lane update + smooth collision overlap absorption ticks
  for (let step = 0; step < 30; step++) {
    updateTacticalLanes(riders, groups);
    applyPacelineCollisionAutoBrake(riders, 1 / 60);
    // Smooth steering toward pacelineLaneTarget (mirrors engine lane lerp)
    follower.laneOffset =
      (follower.laneOffset || 0) + ((follower.pacelineLaneTarget ?? 0) - (follower.laneOffset || 0)) * 0.25;
  }

  assert.ok(
    Math.abs(follower.pacelineLaneTarget ?? 0) >= 0.20 &&
      Math.abs(follower.pacelineLaneTarget ?? 0) <= 0.42,
    `Expected half-wheel cushion lane target within [0.20, 0.42], got ${follower.pacelineLaneTarget}`
  );
  assert.ok(
    Math.abs(follower.laneOffset ?? 0) >= 0.16 && Math.abs(follower.laneOffset ?? 0) <= 0.42,
    `Expected physical half-wheel step within [0.16, 0.42], got ${follower.laneOffset}`
  );

  // Half-wheel position stays inside the aerodynamic slipstream draft pocket
  const draftCheck = calculateRiderDraft(follower as RiderState, riders);
  assert.ok(
    draftCheck.draftBenefit > 0.20,
    `Expected half-wheel cushion to keep strong draft benefit (>0.20), got ${draftCheck.draftBenefit}`
  );

  // Once traffic ahead opens > 3.5m gap, follower merges smoothly back toward center lane 0.0
  leader.distance = 203.8;
  for (let step = 0; step < 10; step++) {
    updateTacticalLanes(riders, groups);
  }
  assert.equal(follower.pacelineLaneTarget, 0.0, 'Expected smooth merge back to center once wheel gap opens');
});

test('16-rider peloton attenuates front braking ripple without backward distance teleports (accordion cushion soak)', () => {
  setActiveRoute(CLASSIC_ROUTE);

  const riders: RiderState[] = Array.from({ length: 16 }, (_, idx) => ({
    id: `pel-${idx + 1}`,
    name: `Rider ${idx + 1}`,
    bib: idx + 1,
    team: `Team-${(idx % 4) + 1}`,
    isPlayer: idx === 5,
    isUserTeam: idx === 5,
    isRival: idx !== 5,
    controlMode: 'tactical',
    targetRole: idx === 0 ? 'pull' : 'draft',
    distance: 1000 - idx * 2.35, // Tight 2.35m peloton spacing
    speed: 11.4,
    power: idx === 0 ? 310 : 215,
    targetPower: idx === 0 ? 310 : 215,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    weightKg: 70,
    bikeWeightKg: 8,
    cdaBase: 0.31,
    maxSprintPower: 1100,
    draftBenefit: idx === 0 ? 0 : 0.36,
    posture: 'hoods',
    laneOffset: (idx % 2 === 0 ? -0.04 : 0.04),
    pacelineLaneTarget: 0.0,
    pacelinePhase: idx === 0 ? 'pulling' : 'following',
    currentGradient: 0,
    harmony: 100,
    isBonked: false,
    hasFinished: false,
  })) as RiderState[];

  let groups = partitionPelotonGroups(riders);
  const dt = 0.05; // 20 Hz step over 5 seconds = 100 steps
  let minTailSpeed = Infinity;
  let maxTailSpeed = -Infinity;
  const frontRippleDropMps = 1.5;

  for (let step = 0; step < 100; step++) {
    const prevDistances = riders.map((r) => r.distance);

    // Front rider checks speed smoothly downward (-1.5 m/s over first second) then steadies
    if (step < 20) {
      riders[0].speed = Math.max(9.9, riders[0].speed - (frontRippleDropMps / 20));
    }

    groups = partitionPelotonGroups(riders, groups);
    updateGroupPacelines(groups, riders, dt);
    updateTacticalLanes(riders, groups);

    for (let i = 1; i < riders.length; i++) {
      const r = riders[i];
      const tac = calculateTacticalWattage(r, r.targetRole, riders, groups);
      r.targetPower = tac.calculatedWatts;
      r.power = r.power + (r.targetPower - r.power) * Math.min(1, dt * 8);
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        gradient: 0,
        cdaBase: 0.31,
        draftReduction: r.draftBenefit || 0.34,
        posture: 'hoods',
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, dt * 6);
    }
    riders[0].distance += riders[0].speed * dt;

    applyPacelineCollisionAutoBrake(riders, dt);

    // Zero backward distance teleports allowed anywhere in the peloton
    for (let i = 0; i < riders.length; i++) {
      assert.ok(
        riders[i].distance >= prevDistances[i] - 1e-6,
        `Rider ${i} teleported backward at step ${step}: ${prevDistances[i]} -> ${riders[i].distance}`
      );
    }

    const tail = riders[riders.length - 1];
    minTailSpeed = Math.min(minTailSpeed, tail.speed);
    maxTailSpeed = Math.max(maxTailSpeed, tail.speed);
  }

  const tailSwing = maxTailSpeed - minTailSpeed;
  assert.ok(
    tailSwing <= 2.4 && minTailSpeed >= 9.4,
    `Expected tail speed ripple to be attenuated without severe accordion crash-braking (min=${minTailSpeed.toFixed(2)}, swing=${tailSwing.toFixed(2)})`
  );
  // Group remains intact as a single coherent peloton without tail snapping off
  assert.equal(groups.length, 1, `Expected single cohesive peloton, got ${groups.length} groups`);
});

test('group-speed awareness lets followers bypass a slow mid-pack rider without splitting the peloton in half', () => {
  setActiveRoute(CLASSIC_ROUTE);

  // 12-rider peloton cruising smoothly at 11.4 m/s; rider index 3 (#4) suddenly fades/drops to low recovery effort
  const riders: RiderState[] = Array.from({ length: 12 }, (_, idx) => ({
    id: `grp-${idx + 1}`,
    name: `PackRider ${idx + 1}`,
    bib: idx + 1,
    team: `Team-${(idx % 3) + 1}`,
    isPlayer: idx === 7,
    isUserTeam: idx === 7,
    isRival: idx !== 7,
    controlMode: 'tactical',
    targetRole: idx === 0 ? 'pull' : idx === 3 ? 'recover' : 'draft',
    distance: 2000 - idx * 2.35,
    speed: 11.4,
    power: idx === 0 ? 310 : idx === 3 ? 160 : 210,
    targetPower: idx === 0 ? 310 : idx === 3 ? 160 : 210,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    weightKg: 70,
    bikeWeightKg: 8,
    cdaBase: 0.31,
    maxSprintPower: 1100,
    draftBenefit: idx === 0 ? 0 : 0.36,
    posture: 'hoods',
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
    pacelinePhase: idx === 0 ? 'pulling' : 'following',
    currentGradient: 0,
    harmony: 100,
    isBonked: false,
    hasFinished: false,
  })) as RiderState[];

  let groups = partitionPelotonGroups(riders);
  const dt = 0.05;

  for (let step = 0; step < 500; step++) {
    // Leader holds steady ~12.0 m/s group tempo on hoods; rider index 3 (#4) keeps pedaling slowly at ~43% CP
    riders[0].power = 370;
    riders[3].power = 165;
    riders[3].targetRole = 'recover';

    for (const r of riders) {
      r.draftBenefit = calculateRiderDraft(r, riders).draftBenefit;
    }
    groups = partitionPelotonGroups(riders, groups);
    updateTacticalLanes(riders, groups);

    for (let i = 1; i < riders.length; i++) {
      const r = riders[i];
      if (i !== 3) {
        const tac = calculateTacticalWattage(r, 'draft', riders, groups);
        r.targetPower = tac.calculatedWatts;
        r.power = r.power + (r.targetPower - r.power) * Math.min(1, dt * 8);
      }
    }

    for (const r of riders) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        gradient: 0,
        cdaBase: 0.31,
        draftReduction: r.draftBenefit ?? 0,
        posture: 'hoods',
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, dt * 6);
    }

    applyPacelineCollisionAutoBrake(riders, dt);
  }

  // Riders behind rider #4 (indices 4..11) must stay connected to the front pack (indices 0..2),
  // leaving ONLY stalling rider #4 isolated/dropped behind!
  const frontGroup = groups[0];
  for (const idx of [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11]) {
    assert.ok(
      frontGroup.riderIds.includes(riders[idx].id),
      `Expected rider idx ${idx} (${riders[idx].id}) to bypass slow rider #4 and remain in Group 1`
    );
  }
  assert.ok(
    riders[3].distance < riders[11].distance,
    `Expected stalling rider #4 (${riders[3].distance.toFixed(1)}m) to drift out the back past healthy pack tail (${riders[11].distance.toFixed(1)}m)`
  );
});

test('chasing group tapers speed before reaching lead group tail and exits cleanly without overshooting or yo-yoing', () => {
  setActiveRoute(CLASSIC_ROUTE);

  // 8-rider Lead Group cruising steadily at ~11.2 m/s (from 1020m down to 1003.5m tail)
  const leadRiders: RiderState[] = Array.from({ length: 8 }, (_, idx) => ({
    id: `lead-${idx + 1}`,
    name: `Lead ${idx + 1}`,
    bib: idx + 1,
    team: `LeadTeam-${(idx % 2) + 1}`,
    isRival: true,
    controlMode: 'tactical',
    targetRole: idx === 0 ? 'pull' : 'draft',
    distance: 1020 - idx * 2.35,
    speed: 11.2,
    power: idx === 0 ? 305 : 210,
    targetPower: idx === 0 ? 305 : 210,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    weightKg: 70,
    bikeWeightKg: 8,
    cdaBase: 0.31,
    maxSprintPower: 1100,
    draftBenefit: idx === 0 ? 0 : 0.36,
    posture: 'hoods',
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
    pacelinePhase: idx === 0 ? 'pulling' : 'following',
    currentGradient: 0,
    harmony: 100,
    isBonked: false,
    hasFinished: false,
  })) as RiderState[];

  // Chaser starting 26m behind Lead Group tail at high speed (drilling chase)
  const chaser: RiderState = {
    id: 'chaser-solo',
    name: 'Bridge Chaser',
    bib: 21,
    team: 'ChaseTeam',
    isPlayer: false,
    isRival: true,
    controlMode: 'tactical',
    targetRole: 'bridge',
    chaseCommitTimer: 10.0,
    distance: 977.0,
    speed: 12.6, // Already carrying +1.4 m/s excess speed while closing!
    power: 490,
    targetPower: 490,
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 16000,
    weightKg: 70,
    bikeWeightKg: 8,
    cdaBase: 0.31,
    maxSprintPower: 1100,
    draftBenefit: 0.0,
    posture: 'drops',
    laneOffset: 0.0,
    pacelineLaneTarget: 0.0,
    pacelinePhase: 'solo',
    currentGradient: 0,
    harmony: 100,
    isBonked: false,
    hasFinished: false,
  } as RiderState;

  const riders = [...leadRiders, chaser];
  let groups = partitionPelotonGroups(riders);
  const dt = 0.05;
  let maxChaserLeadOvershoot = -Infinity;
  let chaserTransitionedToDraft = false;

  for (let step = 0; step < 300; step++) {
    for (const r of riders) {
      r.draftBenefit = calculateRiderDraft(r, riders).draftBenefit;
    }
    groups = partitionPelotonGroups(riders, groups);
    updateTacticalLanes(riders, groups);

    // Lead group cruises at steady tempo
    leadRiders[0].targetPower = 305;
    leadRiders[0].power = 305;
    for (let i = 1; i < leadRiders.length; i++) {
      const tac = calculateTacticalWattage(leadRiders[i], 'draft', riders, groups);
      leadRiders[i].targetPower = tac.calculatedWatts;
      leadRiders[i].power += (tac.calculatedWatts - leadRiders[i].power) * Math.min(1, dt * 8);
    }

    // Chaser updates via AI chase completion & kinetic docking wattage
    const chDec = updateAiRiderDecisions(chaser, riders, groups, dt);
    chaser.targetRole = chDec.role;
    chaser.targetPower = chDec.targetPower;
    chaser.posture = chDec.posture;
    chaser.power += (chaser.targetPower - chaser.power) * Math.min(1, dt * 8);
    if (chDec.role === 'draft') {
      chaserTransitionedToDraft = true;
    }

    for (const r of riders) {
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: (r.weightKg || 70) + (r.bikeWeightKg || 8),
        gradient: 0,
        cdaBase: 0.31,
        draftReduction: r.draftBenefit || 0,
        posture: r.posture || 'hoods',
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      r.laneOffset += ((r.pacelineLaneTarget ?? 0) - r.laneOffset) * Math.min(1, dt * 6);
    }

    applyPacelineCollisionAutoBrake(riders, dt);

    const leadNose = leadRiders[0].distance;
    maxChaserLeadOvershoot = Math.max(maxChaserLeadOvershoot, chaser.distance - leadNose);
  }

  assert.equal(chaserTransitionedToDraft, true, 'Chaser must cleanly exit chase into draft upon catching lead group tail');
  assert.ok(
    maxChaserLeadOvershoot <= 0,
    `Chaser must NOT rocket past the front of the lead group (overshoot=${maxChaserLeadOvershoot.toFixed(2)}m)`
  );
  assert.equal(groups.length, 1, 'Chaser and lead group remain merged as 1 unified group without splitting or yo-yoing');
  assert.ok(
    Math.abs(chaser.speed - leadRiders[0].speed) <= 0.45,
    `Chaser speed (${chaser.speed.toFixed(2)} m/s) should match lead group speed (${leadRiders[0].speed.toFixed(2)} m/s) smoothly`
  );
});

test('follow-attack uses variable high wattage to catch attacker wheel, slows on catch, and gates counter-attack on >=50% W\' or <200m banner/finish', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const attacker: Partial<RiderState> = {
    id: 'att-fa',
    name: 'Lead Attacker',
    bib: 1,
    distance: 15020,
    speed: 13.2,
    power: 470,
    criticalPower: 380,
    wPrimeBal: 17000,
    wPrimeMax: 20000,
    targetRole: 'attack',
    isRival: true,
    rating: 45,
  };
  const follower: Partial<RiderState> = {
    id: 'fol-fa',
    name: 'Following Contender',
    bib: 2,
    distance: 15000, // 20m gap
    speed: 12.2,
    power: 320,
    criticalPower: 370,
    maxSprintPower: 1100,
    wPrimeBal: 16000, // 80% W'
    wPrimeMax: 20000,
    targetRole: 'follow-attack',
    attackReactionTargetId: 'att-fa',
    chaseCommitTimer: 8.0,
    archetype: 'rouleur',
    isRival: true,
    rating: 44,
    weightKg: 70,
    bikeWeightKg: 8,
    cdaBase: 0.31,
  };

  const riders = [attacker as RiderState, follower as RiderState];
  const groups = partitionPelotonGroups(riders);

  // 1. At 20m gap, follow-attack outputs high closing wattage above CP
  const farEval = calculateTacticalWattage(follower as RiderState, 'follow-attack', riders, groups);
  assert.ok(farEval.calculatedWatts >= follower.criticalPower! * 1.25, `Expected high variable surge watts at 20m gap, got ${farEval.calculatedWatts}W`);

  // 2. Inside 3.6m wheel with excess closing speed -> wattage drops dramatically to slow down & sit in the wheel
  follower.distance = 15017.2; // 2.8m gap
  follower.speed = 13.8; // +0.6 m/s closing fast onto wheel
  const wheelEval = calculateTacticalWattage(follower as RiderState, 'follow-attack', riders, groups);
  assert.ok(
    wheelEval.calculatedWatts <= Math.round(follower.criticalPower! * 0.85),
    `Expected slowing wheel-dock wattage <= ${(follower.criticalPower! * 0.85).toFixed(0)}W, got ${wheelEval.calculatedWatts}W`
  );

  // 3. On catch with W' < 50% (> 200m to finish/banner) -> must NEVER pick 'attack' (only 'draft' or 'pull')
  for (let trial = 0; trial < 20; trial++) {
    follower.targetRole = 'follow-attack';
    follower.attackReactionTargetId = 'att-fa';
    follower.chaseCommitTimer = 5.0;
    follower.attackCooldown = 0;
    follower.wPrimeBal = 9000; // 45% W' (< 50%)
    follower.distance = 15017.5; // 2.5m (caught!)
    const postCatchLowW = updateAiRiderDecisions(follower as RiderState, riders, groups, 0.2);
    assert.ok(
      postCatchLowW.role === 'draft' || postCatchLowW.role === 'pull',
      `With 45% W' outside 200m, post-catch choice must be draft or pull (got ${postCatchLowW.role})`
    );
  }

  // 4. Inside < 200m to Finish or Sprint/KOM banner, even with 35% W', follower can sprint ('attack')
  const finishDist = CLASSIC_ROUTE.totalDistanceKm * 1000;
  attacker.distance = finishDist - 140;
  follower.distance = finishDist - 142.5;
  follower.targetRole = 'follow-attack';
  follower.attackReactionTargetId = 'att-fa';
  follower.wPrimeBal = 7000; // 35% W'
  follower.attackCooldown = 0;
  const finishSprintDec = updateAiRiderDecisions(follower as RiderState, riders, groups, 0.2);
  assert.equal(finishSprintDec.role, 'attack', 'Within 200m of finish line, rider needing to sprint can launch attack');
});

test('Final 1.2km sprint: AI sprinters avoid mass early attacks at 500m-600m and save W\' until final sprint window', () => {
  setActiveRoute(CLASSIC_ROUTE);
  const finishMeters = CLASSIC_ROUTE.totalDistanceKm * 1000;

  const earlyJumper: Partial<RiderState> = {
    id: 'early-jmp',
    name: 'Early Mover',
    bib: 10,
    distance: finishMeters - 520,
    speed: 13.0,
    power: 460,
    criticalPower: 380,
    maxSprintPower: 1150,
    wPrimeMax: 20000,
    wPrimeBal: 17000,
    targetRole: 'attack',
    archetype: 'puncheur',
    rating: 43,
  };
  const aiSprinter1: Partial<RiderState> = {
    id: 'spr-1',
    name: 'AI Sprinter One',
    bib: 11,
    distance: finishMeters - 524,
    speed: 12.6,
    power: 350,
    criticalPower: 375,
    maxSprintPower: 1350,
    wPrimeMax: 22000,
    wPrimeBal: 20000, // 91% W'
    targetRole: 'draft',
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    isRival: true,
    rating: 44,
    weightKg: 74,
    bikeWeightKg: 8,
    cdaBase: 0.31,
  };
  const aiSprinter2: Partial<RiderState> = {
    ...aiSprinter1,
    id: 'spr-2',
    name: 'AI Sprinter Two',
    bib: 12,
    distance: finishMeters - 526,
    attackReactionDelay: 0.1,
    attackReactionTargetId: 'early-jmp',
  };

  const riders = [earlyJumper as RiderState, aiSprinter1 as RiderState, aiSprinter2 as RiderState];
  const groups = partitionPelotonGroups(riders);

  // At 524m to go, neither AI sprinter commits to a suicide full sprint 'attack' prematurely
  const dec1 = updateAiRiderDecisions(aiSprinter1 as RiderState, riders, groups, 0.2);
  assert.notEqual(dec1.role, 'attack', 'AI sprinter at 524m out must not launch a suicide sprint attack early');

  const dec2 = updateAiRiderDecisions(aiSprinter2 as RiderState, riders, groups, 0.3);
  assert.equal(dec2.role, 'follow-attack', 'AI sprinter at 526m follows wheel via follow-attack instead of burning out in attack');
  assert.ok(aiSprinter1.wPrimeBal! / aiSprinter1.wPrimeMax! > 0.70, 'Sprinter preserves W\' tank for final 200m sprint');
});

test('calculateSprintPower removes legacy forced time taper and respects W\'-to-finish budget', () => {
  const sprinter = {
    criticalPower: 375,
    maxSprintPower: 1350,
    sprintElapsedSeconds: 18, // Legacy curve tapered to ~66% (~891W) at 18s
    wPrimeBal: 12000,
    wPrimeMax: 22000,
    speed: 17.5,
    currentGradient: 0,
  };

  // Without finish-line context (e.g. intermediate banner), outputs full maxSprintPower even at 18s
  assert.equal(calculateSprintPower(sprinter), 1350);

  // With finish-line context and plenty of W' for 150m (~8.5s), holds full 1350W with zero forced taper
  const budgetedFull = calculateSprintPower(sprinter, { distToGoMeters: 150, drainMultiplier: 1.0 });
  assert.equal(budgetedFull, 1350, 'Full sprint holds 100% maxSprintPower when W\' budget covers remaining distance');

  // At the 3.5% reserve floor, holds CP cleanly instead of draining to zero and bonking
  const atReserve = calculateSprintPower(
    { ...sprinter, wPrimeBal: sprinter.wPrimeMax * FINISH_W_PRIME_TARGET_RESERVE_RATIO },
    { distToGoMeters: 120, drainMultiplier: 1.0 }
  );
  assert.equal(atReserve, 375, 'At 3.5% W\' reserve floor, sprint budget holds CP to avoid bonking before the line');
});

test('Closed-loop flat bunch sprint: sprinter and non-sprinter GC/climber drain W\' cleanly to 2%-5% at the finish line without forced taper or bonking', () => {
  const flatRoute = buildRouteFromSectors('flat-sprint-test', 'Flat Sprint Test', [
    {
      id: 'flat-1',
      name: 'Flat Finish',
      startKm: 0,
      endKm: 40,
      avgGradient: 0,
      category: 'flat',
      roadType: 'tarmac',
      scenery: 'valley',
      elevationProfile: [100, 100],
    },
  ]);
  setActiveRoute(flatRoute);
  const finishMeters = flatRoute.totalDistanceKm * 1000;

  const sprinter: Partial<RiderState> = {
    id: 'cl-sprinter',
    name: 'Pro Sprinter',
    bib: 1,
    distance: finishMeters - 600,
    speed: 14.5,
    power: 350,
    targetPower: 350,
    criticalPower: 375,
    maxSprintPower: 1350,
    wPrimeMax: 22000,
    wPrimeBal: 20000, // 91% W'
    glycogenPercent: 85,
    weightKg: 74,
    bikeWeightKg: 8,
    cdaBase: 0.30,
    draftBenefit: 0,
    currentGradient: 0,
    posture: 'hoods',
    targetRole: 'draft',
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    isBonked: false,
    bonkTimer: 0,
    hasFinished: false,
    sprintElapsedSeconds: 0,
  };

  const gcClimber: Partial<RiderState> = {
    id: 'cl-gc',
    name: 'GC Climber',
    bib: 2,
    distance: finishMeters - 600,
    speed: 14.5,
    power: 360,
    targetPower: 360,
    criticalPower: 400,
    maxSprintPower: 960,
    wPrimeMax: 20000,
    wPrimeBal: 18000, // 90% W'
    glycogenPercent: 85,
    weightKg: 65,
    bikeWeightKg: 7.5,
    cdaBase: 0.29,
    draftBenefit: 0,
    currentGradient: 0,
    posture: 'hoods',
    targetRole: 'draft',
    archetype: 'climber',
    phenotype: 'Climber/GC',
    isBonked: false,
    bonkTimer: 0,
    hasFinished: false,
    sprintElapsedSeconds: 0,
  };

  // Pace-setter keeps the pack moving before the sprinter's launch window
  const leadPack: Partial<RiderState> = {
    id: 'cl-pack',
    name: 'Lead Pack',
    bib: 3,
    distance: finishMeters - 596,
    speed: 14.5,
    power: 380,
    targetPower: 380,
    criticalPower: 380,
    maxSprintPower: 900,
    wPrimeMax: 20000,
    wPrimeBal: 15000,
    glycogenPercent: 80,
    weightKg: 72,
    bikeWeightKg: 8,
    cdaBase: 0.30,
    draftBenefit: 0,
    currentGradient: 0,
    posture: 'drops',
    targetRole: 'pull',
    archetype: 'rouleur',
    isBonked: false,
    bonkTimer: 0,
    hasFinished: false,
  };

  const riders = [sprinter as RiderState, gcClimber as RiderState, leadPack as RiderState];
  const dt = 0.1;
  let sprinterPeakPowerAfter10s = 0;
  let gcMaxPowerSeen = 0;
  let sprinterEverBonked = false;
  let gcEverBonked = false;

  for (let step = 0; step < 1200; step++) {
    if (sprinter.hasFinished && gcClimber.hasFinished) break;
    const groups = partitionPelotonGroups(riders);

    for (const r of riders) {
      if (r.hasFinished) continue;
      if (r.id === 'cl-pack') {
        r.speed = 14.5;
        r.distance += r.speed * dt;
        if (r.distance >= finishMeters) r.hasFinished = true;
        continue;
      }

      if (r.targetRole === 'attack') {
        r.sprintElapsedSeconds = (r.sprintElapsedSeconds ?? 0) + dt;
      } else {
        r.sprintElapsedSeconds = 0;
      }

      const dec = updateAiRiderDecisions(r, riders, groups, dt, undefined, undefined, undefined, 1.0);
      r.targetPower = dec.targetPower;
      r.posture = dec.posture;
      r.targetRole = dec.role;
      r.power += (r.targetPower - r.power) * Math.min(1.0, 3.0 * dt);

      if (r.id === 'cl-sprinter' && (r.sprintElapsedSeconds ?? 0) >= 10) {
        sprinterPeakPowerAfter10s = Math.max(sprinterPeakPowerAfter10s, r.power);
      }
      if (r.id === 'cl-gc') {
        gcMaxPowerSeen = Math.max(gcMaxPowerSeen, r.power);
      }

      const wRes = updateWPrimeBalance({
        currentWPrime: r.wPrimeBal,
        wPrimeMax: r.wPrimeMax,
        criticalPower: r.criticalPower,
        powerWatts: r.power,
        dtSeconds: dt,
        glycogenPercent: r.glycogenPercent,
        drainMultiplier: 1.0,
      });
      r.wPrimeBal = wRes.newWPrime;
      if (wRes.isDepleted) {
        r.isBonked = true;
        if (r.id === 'cl-sprinter') sprinterEverBonked = true;
        if (r.id === 'cl-gc') gcEverBonked = true;
      }

      const phys = stepPhysics({
        powerWatts: r.power,
        speedMps: r.speed,
        totalMassKg: r.weightKg + r.bikeWeightKg,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.targetRole === 'draft' ? 0.30 : 0,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
      if (r.distance >= finishMeters) {
        r.hasFinished = true;
      }
    }
  }

  assert.equal(sprinter.hasFinished, true, 'Sprinter must cross the finish line');
  assert.equal(gcClimber.hasFinished, true, 'GC climber must cross the finish line');
  assert.equal(sprinterEverBonked, false, 'Sprinter must not bonk before the finish line');
  assert.equal(gcEverBonked, false, 'GC climber must not bonk before the finish line');
  assert.ok(
    sprinterPeakPowerAfter10s >= 1200,
    `Sprinter must hold full un-tapered wattage past 10s of sprinting (got ${Math.round(sprinterPeakPowerAfter10s)}W)`
  );
  assert.ok(
    gcMaxPowerSeen >= 880,
    `Non-sprinter GC climber must exceed legacy 1.50x CP (600W) cap and use maxSprintPower (got ${Math.round(gcMaxPowerSeen)}W)`
  );

  const sprinterEndWPrimeRatio = sprinter.wPrimeBal! / sprinter.wPrimeMax!;
  const gcEndWPrimeRatio = gcClimber.wPrimeBal! / gcClimber.wPrimeMax!;
  assert.ok(
    sprinterEndWPrimeRatio >= 0.02 && sprinterEndWPrimeRatio <= 0.055,
    `Sprinter must finish with ~2%-5% W' remaining (got ${(sprinterEndWPrimeRatio * 100).toFixed(2)}%)`
  );
  assert.ok(
    gcEndWPrimeRatio >= 0.02 && gcEndWPrimeRatio <= 0.055,
    `GC climber must finish with ~2%-5% W' remaining (got ${(gcEndWPrimeRatio * 100).toFixed(2)}%)`
  );
  setActiveRoute(CLASSIC_ROUTE);
});

test('Closed-loop uphill 8% finish: climber adapts launch distance to climbing speed and finishes at 2%-5% W\' without bonking', () => {
  const climbRoute = buildRouteFromSectors('uphill-finish-test', 'Uphill Finish Test', [
    {
      id: 'climb-1',
      name: 'Summit Finish',
      startKm: 0,
      endKm: 20,
      avgGradient: 0.08,
      category: 'cat1',
      roadType: 'tarmac',
      scenery: 'alpine',
      elevationProfile: [500, 2100],
    },
  ]);
  setActiveRoute(climbRoute);
  const finishMeters = climbRoute.totalDistanceKm * 1000;

  const flatLaunch = computeDynamicSprintLaunchDistance({
    speedMps: 15.0,
    gradient: 0,
    criticalPower: 410,
    maxSprintPower: 980,
    wPrimeBal: 18000,
    wPrimeMax: 21000,
    drainMultiplier: 1.0,
  });
  const climbLaunch = computeDynamicSprintLaunchDistance({
    speedMps: 6.0,
    gradient: 0.08,
    criticalPower: 410,
    maxSprintPower: 980,
    wPrimeBal: 18000,
    wPrimeMax: 21000,
    drainMultiplier: 1.0,
  });
  assert.ok(
    climbLaunch < flatLaunch * 0.75,
    `Uphill 8% launch distance (${Math.round(climbLaunch)}m) must be significantly shorter than flat (${Math.round(flatLaunch)}m)`
  );

  const climber: Partial<RiderState> = {
    id: 'up-climber',
    name: 'Summit Climber',
    bib: 5,
    distance: finishMeters - 500,
    speed: 6.0,
    power: 410,
    targetPower: 410,
    criticalPower: 410,
    maxSprintPower: 980,
    wPrimeMax: 21000,
    wPrimeBal: 18000,
    glycogenPercent: 80,
    weightKg: 62,
    bikeWeightKg: 7.2,
    cdaBase: 0.28,
    draftBenefit: 0,
    currentGradient: 0.08,
    posture: 'hoods',
    targetRole: 'draft',
    archetype: 'climber',
    phenotype: 'Climber',
    isBonked: false,
    bonkTimer: 0,
    hasFinished: false,
  };
  const rival: Partial<RiderState> = {
    ...climber,
    id: 'up-rival',
    name: 'Summit Rival',
    bib: 6,
    distance: finishMeters - 498,
    targetRole: 'pull',
  };
  const riders = [climber as RiderState, rival as RiderState];
  const dt = 0.1;
  let everBonked = false;

  for (let step = 0; step < 1500; step++) {
    if (climber.hasFinished) break;
    const groups = partitionPelotonGroups(riders);
    rival.speed = 6.0;
    rival.distance! += rival.speed * dt;

    const dec = updateAiRiderDecisions(climber as RiderState, riders, groups, dt, undefined, undefined, undefined, 1.0);
    climber.targetPower = dec.targetPower;
    climber.posture = dec.posture;
    climber.targetRole = dec.role;
    climber.power! += (climber.targetPower - climber.power!) * Math.min(1.0, 3.0 * dt);

    const wRes = updateWPrimeBalance({
      currentWPrime: climber.wPrimeBal!,
      wPrimeMax: climber.wPrimeMax!,
      criticalPower: climber.criticalPower!,
      powerWatts: climber.power!,
      dtSeconds: dt,
      glycogenPercent: climber.glycogenPercent!,
      drainMultiplier: 1.0,
    });
    climber.wPrimeBal = wRes.newWPrime;
    if (wRes.isDepleted) everBonked = true;

    const phys = stepPhysics({
      powerWatts: climber.power!,
      speedMps: climber.speed!,
      totalMassKg: climber.weightKg! + climber.bikeWeightKg!,
      gradient: 0.08,
      cdaBase: climber.cdaBase!,
      draftReduction: 0,
      posture: climber.posture!,
      dtSeconds: dt,
    });
    climber.speed = phys.nextSpeedMps;
    climber.distance! += phys.distanceTraveledMeters;
    if (climber.distance! >= finishMeters) climber.hasFinished = true;
  }

  assert.equal(climber.hasFinished, true, 'Climber must finish the uphill stage');
  assert.equal(everBonked, false, 'Climber must not bonk on 8% summit sprint');
  const endRatio = climber.wPrimeBal! / climber.wPrimeMax!;
  assert.ok(
    endRatio >= 0.02 && endRatio <= 0.055,
    `Climber must finish 8% uphill sprint with ~2%-5% W' remaining (got ${(endRatio * 100).toFixed(2)}%)`
  );
  setActiveRoute(CLASSIC_ROUTE);
});

test('Closed-loop late solo attack (5 km out): solo leader continuously meters W\' to 2%-5% at the finish line without dropping to passive 1.03x CP or recovery mode', () => {
  const flatRoute = buildRouteFromSectors('solo-5km-test', 'Solo 5km Test', [
    {
      id: 'flat-solo',
      name: 'Flat Finale',
      startKm: 0,
      endKm: 48.5,
      avgGradient: 0,
      category: 'flat',
      roadType: 'tarmac',
      scenery: 'valley',
      elevationProfile: [100, 100],
    },
  ]);
  setActiveRoute(flatRoute);
  const finishMeters = flatRoute.totalDistanceKm * 1000;

  const soloLeader: Partial<RiderState> = {
    id: 'solo-leader',
    name: 'Late Solo Attacker',
    bib: 10,
    distance: finishMeters - 5000, // Exact 5 km to go
    speed: 12.5,
    power: 420,
    targetPower: 420,
    criticalPower: 400,
    maxSprintPower: 1050,
    wPrimeMax: 20000,
    wPrimeBal: 16000, // 80% W'
    glycogenPercent: 80,
    weightKg: 70,
    bikeWeightKg: 7.8,
    cdaBase: 0.29,
    draftBenefit: 0,
    currentGradient: 0,
    posture: 'drops',
    targetRole: 'attack',
    archetype: 'rouleur',
    phenotype: 'Rouleur/Time Trialist',
    isBonked: false,
    bonkTimer: 0,
    hasFinished: false,
  };

  const chaser1: Partial<RiderState> = {
    ...soloLeader,
    id: 'chaser-1',
    name: 'Chaser 1',
    bib: 11,
    distance: finishMeters - 5150, // 150m behind
    targetRole: 'pull',
  };
  const chaser2: Partial<RiderState> = {
    ...chaser1,
    id: 'chaser-2',
    name: 'Chaser 2',
    bib: 12,
    distance: finishMeters - 5152,
    targetRole: 'draft',
  };

  const riders = [soloLeader as RiderState, chaser1 as RiderState, chaser2 as RiderState];
  const dt = 0.2;
  let everDroppedToRecover = false;
  let everBonked = false;
  let powerAt4500m = 0;

  for (let step = 0; step < 3000; step++) {
    if (soloLeader.hasFinished) break;
    const groups = partitionPelotonGroups(riders);

    const dec = updateAiRiderDecisions(soloLeader as RiderState, riders, groups, dt, undefined, undefined, undefined, 1.0);
    soloLeader.targetPower = dec.targetPower;
    soloLeader.posture = dec.posture;
    soloLeader.targetRole = dec.role;
    if (dec.role === 'recover' || soloLeader.isRecoveringWPrime) {
      everDroppedToRecover = true;
    }

    soloLeader.power! += (soloLeader.targetPower - soloLeader.power!) * Math.min(1.0, 3.0 * dt);
    const distLeft = finishMeters - soloLeader.distance!;
    if (distLeft <= 4500 && powerAt4500m === 0) {
      powerAt4500m = soloLeader.power!;
    }

    const wRes = updateWPrimeBalance({
      currentWPrime: soloLeader.wPrimeBal!,
      wPrimeMax: soloLeader.wPrimeMax!,
      criticalPower: soloLeader.criticalPower!,
      powerWatts: soloLeader.power!,
      dtSeconds: dt,
      glycogenPercent: soloLeader.glycogenPercent!,
      drainMultiplier: 1.0,
    });
    soloLeader.wPrimeBal = wRes.newWPrime;
    if (wRes.isDepleted) everBonked = true;

    const phys = stepPhysics({
      powerWatts: soloLeader.power!,
      speedMps: soloLeader.speed!,
      totalMassKg: soloLeader.weightKg! + soloLeader.bikeWeightKg!,
      gradient: 0,
      cdaBase: soloLeader.cdaBase!,
      draftReduction: 0,
      posture: soloLeader.posture!,
      dtSeconds: dt,
    });
    soloLeader.speed = phys.nextSpeedMps;
    soloLeader.distance! += phys.distanceTraveledMeters;
    if (soloLeader.distance! >= finishMeters) soloLeader.hasFinished = true;
  }

  assert.equal(soloLeader.hasFinished, true, 'Solo leader must complete final 5 km');
  assert.equal(everBonked, false, 'Solo leader must not bonk before the finish line');
  assert.equal(everDroppedToRecover, false, 'Solo leader in final 5 km must never drop into Z2 recovery hysteresis');
  assert.ok(
    powerAt4500m > 400 * 1.08,
    `Solo leader at 4.5km out must push well past legacy 1.03x CP (412W) settled tempo (got ${Math.round(powerAt4500m)}W)`
  );
  const endRatio = soloLeader.wPrimeBal! / soloLeader.wPrimeMax!;
  assert.ok(
    endRatio >= 0.02 && endRatio <= 0.055,
    `Solo leader must finish 5 km push with ~2%-5% W' remaining (got ${(endRatio * 100).toFixed(2)}%)`
  );
  setActiveRoute(CLASSIC_ROUTE);
});

test('W\'-to-finish solver scales launch distance and budgeted watts accurately across difficulty aiDrainMultiplier', () => {
  const highDrainLaunch = computeDynamicSprintLaunchDistance({
    speedMps: 15.0,
    gradient: 0,
    criticalPower: 380,
    maxSprintPower: 1350,
    wPrimeBal: 18000,
    wPrimeMax: 22000,
    drainMultiplier: 1.30,
  });
  const lowDrainLaunch = computeDynamicSprintLaunchDistance({
    speedMps: 15.0,
    gradient: 0,
    criticalPower: 380,
    maxSprintPower: 1350,
    wPrimeBal: 18000,
    wPrimeMax: 22000,
    drainMultiplier: 0.80,
  });
  assert.ok(
    lowDrainLaunch > highDrainLaunch,
    `Lower W' drain multiplier (${Math.round(lowDrainLaunch)}m) must sustain a longer full-sprint launch than higher drain (${Math.round(highDrainLaunch)}m)`
  );

  const highDrainSoloWatts = computeFinishLineWPrimeBudgetPower({
    distToGoMeters: 3000,
    speedMps: 13.0,
    gradient: 0,
    criticalPower: 400,
    maxSprintPower: 1100,
    wPrimeBal: 16000,
    wPrimeMax: 20000,
    drainMultiplier: 1.30,
    mode: 'solo',
  });
  const lowDrainSoloWatts = computeFinishLineWPrimeBudgetPower({
    distToGoMeters: 3000,
    speedMps: 13.0,
    gradient: 0,
    criticalPower: 400,
    maxSprintPower: 1100,
    wPrimeBal: 16000,
    wPrimeMax: 20000,
    drainMultiplier: 0.80,
    mode: 'solo',
  });
  assert.ok(
    lowDrainSoloWatts > highDrainSoloWatts,
    `Lower drain multiplier (${lowDrainSoloWatts}W) must allow higher excess wattage above CP than higher drain (${highDrainSoloWatts}W)`
  );
});













