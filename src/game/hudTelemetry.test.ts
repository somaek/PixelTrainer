/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildProtectedLeaderProximity,
  computeRideTelemetryReadout,
} from './hudTelemetry.ts';
import type { PelotonGroup, RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    name: overrides.name ?? overrides.id,
    team: overrides.team ?? 'Team A',
    teamColor: '#ff0000',
    raceMode: overrides.raceMode ?? 'team',
    teamRole: overrides.teamRole ?? 'domestique',
    isPlayer: overrides.isPlayer ?? false,
    archetype: 'all-rounder',
    rating: 40,
    criticalPower: 350,
    maxSprintPower: 1000,
    weightKg: 68,
    bikeWeightKg: 7.2,
    heightCm: 178,
    cdaBase: 0.3,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 90,
    distance: overrides.distance ?? 1000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 250,
    currentGradient: overrides.currentGradient ?? 0,
    currentCrr: 0.004,
    draftBenefit: 0,
    posture: 'hoods',
    targetRole: 'draft',
    hasFinished: overrides.hasFinished ?? false,
    isBonked: false,
    lane3dM: 0,
    sprintTrainStatus: overrides.sprintTrainStatus ?? 'IDLE',
    ...overrides,
  } as RiderState;
}

function makeGroup(id: string, riders: RiderState[]): PelotonGroup {
  return {
    id,
    name: id,
    riderIds: riders.map((r) => r.id),
    leadDistance: riders.reduce((m, r) => Math.max(m, r.distance), 0),
    avgSpeed: riders.reduce((s, r) => s + r.speed, 0) / Math.max(1, riders.length),
  } as PelotonGroup;
}

test('computeRideTelemetryReadout handles standing start, sub-second start, and live ride averages', () => {
  const standing = computeRideTelemetryReadout({
    distanceMeters: 150,
    elapsedSeconds: 30,
    isStandingZero: true,
  });
  assert.equal(standing.avgSpeedKph, 0);
  assert.equal(standing.avgSpeedLabel, '0.0');
  assert.equal(standing.distanceRiddenLabel, '0.1 km');

  const subSecond = computeRideTelemetryReadout({
    distanceMeters: 5,
    elapsedSeconds: 0.5,
  });
  assert.equal(subSecond.avgSpeedLabel, '0.0');
  assert.equal(subSecond.distanceRiddenLabel, '0.0 km');

  const live = computeRideTelemetryReadout({
    distanceMeters: 14250,
    elapsedSeconds: 1200, // 20 min -> 42.75 km/h
  });
  assert.equal(live.avgSpeedLabel, '42.8');
  assert.equal(live.distanceRiddenLabel, '14.3 km');
});

test('buildProtectedLeaderProximity shows exact gap & direction for leader objectives and adapts tone on descents', () => {
  const player = makeRider({
    id: 'dom',
    name: 'Alex Helper',
    isPlayer: true,
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 5000,
  });
  const l1 = makeRider({
    id: 'l1',
    name: 'Tadej Leader',
    teamRole: 'leader',
    distance: 4999.2,
  });
  const riders = [player, l1];
  const groups = [makeGroup('g1', riders)];

  // On wheel (<= 1m)
  const onWheel = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups,
    gradePct: 0,
  });
  assert.ok(onWheel);
  assert.equal(onWheel.leaderLabel, 'L1 Leader');
  assert.equal(onWheel.direction, 'on-wheel');
  assert.equal(onWheel.shortGapText, 'ON WHEEL');
  assert.equal(onWheel.tone, 'good');

  // 18m behind on flat -> alert
  l1.distance = 4982;
  const flatBehind = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups,
    gradePct: 0,
  });
  assert.ok(flatBehind);
  assert.equal(flatBehind.direction, 'behind');
  assert.equal(flatBehind.shortGapText, '18m BEHIND');
  assert.equal(flatBehind.tone, 'alert');

  // Same 18m behind on a -5% descent -> warn (inside widened steady band!)
  const descentBehind = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups,
    gradePct: -5.0,
  });
  assert.ok(descentBehind);
  assert.equal(descentBehind.shortGapText, '18m BEHIND');
  assert.equal(descentBehind.tone, 'warn');

  // Leader 14m ahead in Group 1 while player dropped to Group 2 -> GRP 1 · 14m AHEAD, alert
  l1.distance = 5045;
  const split = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups: [makeGroup('g1', [l1]), makeGroup('g2', [player])],
    gradePct: 0,
  });
  assert.ok(split);
  assert.equal(split.sameGroup, false);
  assert.equal(split.shortGapText, 'GRP 1 · 45m AHEAD');
  assert.equal(split.tone, 'alert');

  // Non-leader free-role job ('breakaway' / 'go-for-win') hides L1 readout unless actively piloting
  player.stageJob = 'breakaway';
  const hiddenBreakaway = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups,
  });
  assert.equal(hiddenBreakaway, null);

  // Actively piloting still displays readout even if job changed
  player.pilotedLeaderId = 'l1';
  const activePilot = buildProtectedLeaderProximity({
    player,
    allRiders: riders,
    groups,
  });
  assert.ok(activePilot);
  assert.equal(activePilot.leaderId, 'l1');
});
