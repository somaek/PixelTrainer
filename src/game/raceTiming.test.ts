/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CourseRoute, RaceFinisher, RiderState } from './types.ts';
import {
  createRaceTimingState,
  recordLeaderTimingMats,
  getInterpolatedLeaderTime,
  computeRiderLiveTimeGap,
  clusterGroupsWithHysteresis,
  formatClockTimeGap,
  interpolateFinishTime,
  isDesignatedFlatSprintStage,
  computeOfficialUciGCTimes,
} from './raceTiming.ts';
import { buildGroupGapLadder } from './hudGaps.ts';

function makeRider(id: string, distance: number, speed = 12): RiderState {
  return {
    id,
    bib: Number(id.replace(/\D/g, '')) || 1,
    name: `Rider ${id}`,
    isPlayer: id === 'player',
    archetype: 'rouleur',
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#1e293b',
    skinTone: '#f1c27d',
    weightKg: 70,
    bikeWeightKg: 7.5,
    criticalPower: 380,
    wPrimeMax: 22000,
    cdaBase: 0.30,
    maxSprintPower: 1100,
    distance,
    speed,
    power: 300,
    cadence: 90,
    wPrimeBal: 22000,
    glycogenPercent: 100,
    heartRate: 150,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 300,
    draftBenefit: 0.3,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 100,
    pedalAngle: 0,
    laneOffset: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
  };
}

function makeFinisher(idx: number, finishTimeSec: number): RaceFinisher {
  return {
    riderId: `r-${idx + 1}`,
    rank: idx + 1,
    name: `Rider ${idx + 1}`,
    lastName: `R${idx + 1}`,
    team: 'Team',
    nationality: 'FRA',
    jerseyColor: '#2563eb',
    finishTimeSec,
    deltaSeconds: 0,
    deltaText: '',
    isPlayer: idx === 0,
  };
}

test('Virtual Timing Mats record 10m checkpoints accurately across flat, climb, and descent without speed distortion', () => {
  const timing = createRaceTimingState();
  // Simulate leader riding:
  //   0..200m flat at 10 m/s (t = 0..20s)
  //   200..300m steep climb at 5 m/s (t = 20..40s)
  //   300..500m fast descent at 20 m/s (t = 40..50s)
  let t = 0;
  let d = 0;
  const dt = 0.5;
  while (t < 50) {
    const speed = d < 200 ? 10 : d < 300 ? 5 : 20;
    const nextD = d + speed * dt;
    const nextT = t + dt;
    recordLeaderTimingMats(timing, d, nextD, t, nextT);
    d = nextD;
    t = nextT;
  }

  // Exact mat timestamps:
  // 100m -> 10.0s, 200m -> 20.0s, 250m -> 30.0s, 300m -> 40.0s, 400m -> 45.0s, 500m -> 50.0s
  assert.ok(Math.abs(getInterpolatedLeaderTime(timing, 100) - 10.0) < 0.05);
  assert.ok(Math.abs(getInterpolatedLeaderTime(timing, 250) - 30.0) < 0.05);
  assert.ok(Math.abs(getInterpolatedLeaderTime(timing, 255) - 31.0) < 0.05, 'Interpolates mid-checkpoint linearly');
  assert.ok(Math.abs(getInterpolatedLeaderTime(timing, 400) - 45.0) < 0.05);

  // At t=50s, leader is at 500m (descending at 20 m/s).
  // A chaser stuck on the climb at 250m moving at 5 m/s is EXACTLY 20.0s behind (50 - 30),
  // NOT (250m / 5 m/s = 50s) and NOT (250m / 20 m/s = 12.5s)!
  const chaser = makeRider('chaser', 250, 5);
  const gapSec = computeRiderLiveTimeGap(timing, chaser);
  assert.ok(
    Math.abs(gapSec - 20.0) < 0.1,
    `Expected exact timing-mat gap ~20.0s on climb while leader descends, got ${gapSec.toFixed(2)}s`
  );
});

test('Group Clustering hysteresis splits only after >1.5s continuously for 2.0s and merges below 0.8s', () => {
  const timing = createRaceTimingState();
  const r1 = makeRider('r1', 0, 10);
  const r2 = makeRider('r2', 0, 10);
  const riders = [r1, r2];

  // Warm up to 300m together at 10 m/s (t = 0..30s)
  let t = 0;
  const dt = 0.25;
  let groups = clusterGroupsWithHysteresis(timing, riders, [], 0, null);
  for (let i = 0; i < 120; i++) {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 2; // 0.2s behind
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 1, 'Starts together as 1 group');

  // Open a 1.8s gap (18m at 10 m/s) for only 1.25s -> must NOT split yet
  for (let i = 0; i < 5; i++) {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 18; // 1.8s behind
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 1, 'Should NOT split after only 1.25s of >1.5s gap');

  // Flicker briefly back to 1.4s (14m) for 1 tick -> must reset continuous split timer
  {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 14; // 1.4s behind
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 1);

  // Hold 1.8s gap for 1.5s after reset -> STILL 1 group (proving timer reset on flicker)
  for (let i = 0; i < 6; i++) {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 18;
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 1, 'Timer must reset when gap flickers <= 1.5s');

  // Hold 1.8s gap for 0.75s more (total 2.25s continuous >= 2.0s) -> SPLITS!
  for (let i = 0; i < 3; i++) {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 18;
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 2, 'Should split into 2 groups after >= 2.0s continuous >1.5s gap');
  assert.ok(
    Math.abs((groups[1].gapToLeaderSeconds ?? 0) - 1.8) < 0.1,
    'Front-to-front group gap should match timing mats (~1.8s)'
  );

  // Close gap to 1.0s (10m) -> STILL split (merge threshold is < 0.8s!)
  for (let i = 0; i < 4; i++) {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 10; // 1.0s
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 2, 'Should remain split while gap is >= 0.8s (hysteresis)');

  // Close gap to 0.6s (6m < 0.8s) -> MERGES back into 1 group!
  {
    const prevLead = r1.distance;
    r1.distance += 10 * dt;
    r2.distance = r1.distance - 6; // 0.6s
    recordLeaderTimingMats(timing, prevLead, r1.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 1, 'Should merge back into 1 group once gap drops below 0.8s');
});

test('HUD cadence smoothing updates every 1.0s, formats +0:14 / +1:25, and computes 5s closing/opening trends', () => {
  assert.equal(formatClockTimeGap(14), '+0:14');
  assert.equal(formatClockTimeGap(85), '+1:25');
  assert.equal(formatClockTimeGap(3725), '+1:02:05');

  const timing = createRaceTimingState(0, 0, 1.0);
  const leader = makeRider('r1', 0, 10);
  const chaser = makeRider('player', 0, 10);
  const riders = [leader, chaser];

  // Build 40s of steady 10 m/s history, with chaser 20s (200m) behind
  let t = 0;
  const dt = 0.25;
  let groups = clusterGroupsWithHysteresis(timing, riders, [], 0, null);
  for (let i = 0; i < 160; i++) {
    const prevLead = leader.distance;
    leader.distance += 10 * dt;
    chaser.distance = Math.max(0, leader.distance - 200);
    recordLeaderTimingMats(timing, prevLead, leader.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups.length, 2);

  // Advance until right on a fresh 1.0s HUD cadence refresh tick
  while (Math.abs(timing.lastHudGapUpdateSec - t) > 1e-6) {
    const prevLead = leader.distance;
    leader.distance += 10 * dt;
    chaser.distance = Math.max(0, leader.distance - 200);
    recordLeaderTimingMats(timing, prevLead, leader.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  const displayedAtRefresh = groups[1].displayedGapToLeaderSeconds!;

  // Advance 0.5s (< 1.0s cadence) while chaser closes rapidly — displayed HUD value MUST hold steady
  for (let i = 0; i < 2; i++) {
    const prevLead = leader.distance;
    leader.distance += 10 * dt;
    chaser.distance += 14 * dt; // gaining 4 m/s
    recordLeaderTimingMats(timing, prevLead, leader.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(
    groups[1].displayedGapToLeaderSeconds,
    displayedAtRefresh,
    'Displayed HUD gap must remain stable between 1.0s cadence updates'
  );

  // Advance 0.5s more (reaches 1.0s cadence) — displayed HUD value MUST now refresh
  for (let i = 0; i < 2; i++) {
    const prevLead = leader.distance;
    leader.distance += 10 * dt;
    chaser.distance += 14 * dt;
    recordLeaderTimingMats(timing, prevLead, leader.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.ok(
    groups[1].displayedGapToLeaderSeconds! < displayedAtRefresh - 0.1,
    'Displayed HUD gap must update once 1.0s cadence elapses'
  );

  // Continue closing for 5.5 more seconds so 5s rolling delta is strongly negative -> 'closing'
  for (let i = 0; i < 22; i++) {
    const prevLead = leader.distance;
    leader.distance += 10 * dt;
    chaser.distance += 13 * dt; // gaining 3 m/s -> ~1.5s closed over 5s
    recordLeaderTimingMats(timing, prevLead, leader.distance, t, t + dt);
    t += dt;
    groups = clusterGroupsWithHysteresis(timing, riders, groups, dt, null);
  }
  assert.equal(groups[1].gapTrend, 'closing', `Expected closing trend, got ${groups[1].gapTrend} (delta=${groups[1].gapDelta5s})`);
  assert.ok((groups[1].gapDelta5s ?? 0) < -0.6);

  // Verify buildGroupGapLadder formats clean clock gaps and exposes trend
  const ladder = buildGroupGapLadder(groups, 'player', 5);
  const chaserRow = ladder.find((e) => e.kind === 'group' && e.isPlayerGroup);
  assert.ok(chaserRow && chaserRow.kind === 'group');
  assert.match(chaserRow.clockGapText, /^\+\d+:\d{2}$/);
  assert.equal(chaserRow.gapTrend, 'closing');
});

test('Sub-frame finish interpolation resolves same-tick photo finishes accurately', () => {
  // Stage length = 40000m, tick = [3000.00s, 3000.10s]
  // Rider A moves from 39999.2m -> 40000.8m (crosses at 50% of tick = 3000.05s)
  // Rider B moves from 39998.8m -> 40000.3m (crosses at 80% of tick = 3000.08s)
  const tA = interpolateFinishTime(39999.2, 40000.8, 40000, 3000.0, 3000.1);
  const tB = interpolateFinishTime(39998.8, 40000.3, 40000, 3000.0, 3000.1);
  assert.ok(Math.abs(tA - 3000.05) < 1e-6);
  assert.ok(Math.abs(tB - 3000.08) < 1e-6);
  assert.ok(tA < tB, 'Photo-finish winner must have strictly earlier exact finishTime');
});

test('UCI same-time rules apply 1.0s on hilly/mountain stages and 3.0s within main peloton on flat sprint stages while preserving breakaway gaps', () => {
  const flatRoute: CourseRoute = {
    id: 'flat-sprint',
    name: 'Flat Sprint Stage',
    description: 'Flat',
    totalDistanceKm: 40,
    totalAscentMeters: 140,
    maxGradient: 0.02,
    sectors: [{ id: 's1', name: 'Flat', startKm: 0, endKm: 40, description: '', avgGradient: 0.002, maxGradient: 0.015 }],
  };
  const mountainRoute: CourseRoute = {
    id: 'mountain-stage',
    name: 'Alpine Summit',
    description: 'Mountain',
    totalDistanceKm: 40,
    totalAscentMeters: 1200,
    maxGradient: 0.10,
    isSummitFinish: true,
    sectors: [
      { id: 's1', name: 'Climb', startKm: 0, endKm: 40, category: 'hc', description: '', avgGradient: 0.06, maxGradient: 0.10 },
    ],
  };

  assert.equal(isDesignatedFlatSprintStage(flatRoute, 'sprint'), true);
  assert.equal(isDesignatedFlatSprintStage(mountainRoute, 'kom'), false);

  // 1. Mountain / standard stage: 1.0s consecutive rule
  // Feed unsorted order to verify sorting by exact finishTimeSec
  const mountainFinishers: RaceFinisher[] = [
    makeFinisher(1, 3600.8),  // +0.8s -> s.t. (3600.0)
    makeFinisher(0, 3600.0),  // Winner (3600.0)
    makeFinisher(2, 3602.1),  // +1.3s behind #2 (>1.0s) -> new group 3602.1 (+0:02)
    makeFinisher(3, 3602.9),  // +0.8s behind #3 (<=1.0s) -> s.t. (3602.1)
  ];
  const mtnOfficial = computeOfficialUciGCTimes(mountainFinishers, { isFlatSprintStage: false });
  assert.equal(mtnOfficial[0].rank, 1);
  assert.equal(mtnOfficial[0].officialGCTime, 3600.0);
  assert.equal(mtnOfficial[0].deltaText, 'Winner');

  assert.equal(mtnOfficial[1].rank, 2);
  assert.equal(mtnOfficial[1].officialGCTime, 3600.0);
  assert.equal(mtnOfficial[1].deltaText, 's.t.');

  assert.equal(mtnOfficial[2].rank, 3);
  assert.equal(mtnOfficial[2].officialGCTime, 3602.1);
  assert.equal(mtnOfficial[2].deltaText, '+0:02');

  assert.equal(mtnOfficial[3].rank, 4);
  assert.equal(mtnOfficial[3].officialGCTime, 3602.1);
  assert.equal(mtnOfficial[3].deltaText, 's.t.');

  // 2. Flat sprint stage: 2-rider breakaway wins 2.2s ahead of 12-rider peloton
  //    Inside the peloton, there is a 2.1s stretch between rider 8 and rider 9, then a 4.0s drop to rider 15.
  //    Expected:
  //      - Breakaway (riders 0, 1): 1000.0, s.t.
  //      - Peloton front (rider 2 at 1002.6, 2.2s behind breakaway rider 1 at 1000.4): GAP PRESERVED! officialGCTime = 1002.6 (+0:03)
  //      - Peloton riders 3..13 (including 2.1s internal stretch <= 3.0s): ALL get 1002.6 (s.t.)!
  //      - Dropped rider 14 (+4.0s behind rider 13): new time group!
  const flatFinishers: RaceFinisher[] = [
    makeFinisher(0, 1000.0), // Breakaway winner
    makeFinisher(1, 1000.4), // Breakaway 2nd (0.4s -> s.t.)
    // 2.2s gap to chasing main peloton!
    makeFinisher(2, 1002.6),
    makeFinisher(3, 1002.8),
    makeFinisher(4, 1003.0),
    makeFinisher(5, 1003.2),
    makeFinisher(6, 1003.4),
    makeFinisher(7, 1003.6),
    makeFinisher(8, 1003.8),
    // 2.1s internal stretch inside main peloton (<= 3.0s -> SAME TIME!)
    makeFinisher(9, 1005.9),
    makeFinisher(10, 1006.1),
    makeFinisher(11, 1006.3),
    makeFinisher(12, 1006.5),
    makeFinisher(13, 1006.7),
    // 4.0s drop behind peloton (> 3.0s -> new time group!)
    makeFinisher(14, 1010.7),
  ];

  const flatOfficial = computeOfficialUciGCTimes(flatFinishers, { isFlatSprintStage: true });
  assert.equal(flatOfficial[0].officialGCTime, 1000.0);
  assert.equal(flatOfficial[1].officialGCTime, 1000.0);
  assert.equal(flatOfficial[1].deltaText, 's.t.');

  // Gap between breakaway and chasing main peloton MUST be preserved!
  assert.equal(flatOfficial[2].officialGCTime, 1002.6);
  assert.equal(flatOfficial[2].deltaText, '+0:03');

  // Entire main peloton (including the 2.1s internal stretch at index 9) gets 1002.6 ("s.t.")
  for (let i = 3; i <= 13; i++) {
    assert.equal(
      flatOfficial[i].officialGCTime,
      1002.6,
      `Peloton rider #${i + 1} should receive peloton front officialGCTime 1002.6`
    );
    assert.equal(flatOfficial[i].deltaText, 's.t.');
  }

  // Rider 14 dropped > 3.0s behind peloton starts a new time group
  assert.equal(flatOfficial[14].officialGCTime, 1010.7);
  assert.equal(flatOfficial[14].deltaText, '+0:11');
});
