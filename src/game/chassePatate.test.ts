/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHASSE_PATATE_OUTCOME_BANNER_SECONDS,
  CHASSE_PATATE_TRIGGER_SECONDS,
  createInitialChassePatateSession,
  stepChassePatateSession,
} from './chassePatate.ts';
import { PelotonGroup, RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    name: overrides.id,
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    jerseyColor: '#FFD700',
    accentColor: '#000000',
    helmetColor: '#FFD700',
    skinTone: '#F1C27D',
    weightKg: 68,
    bikeWeightKg: 7.5,
    criticalPower: 380,
    wPrimeMax: 20000,
    cdaBase: 0.3,
    maxSprintPower: 1100,
    distance: 1000,
    speed: 12.0,
    power: 320,
    cadence: 90,
    wPrimeBal: 18000,
    glycogenPercent: 95,
    heartRate: 162,
    posture: 'drops',
    controlMode: 'tactical',
    targetRole: 'pull',
    targetPower: 320,
    draftBenefit: 0,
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

function makeScenario(opts: {
  playerSpeed: number;
  frontSpeed: number;
  rearSpeed: number;
  playerDistance?: number;
  frontTailDistance?: number;
  rearLeadDistance?: number;
  raceMode?: RiderState['raceMode'];
  isTrainerControlled?: boolean;
}) {
  const playerDistance = opts.playerDistance ?? 5000;
  const frontTail = opts.frontTailDistance ?? 5240;
  const rearLead = opts.rearLeadDistance ?? 4760;

  const front1 = makeRider({
    id: 'front-1',
    distance: frontTail + 10,
    speed: opts.frontSpeed,
    raceMode: opts.raceMode ?? 'rivals',
  });
  const front2 = makeRider({
    id: 'front-2',
    distance: frontTail,
    speed: opts.frontSpeed,
    raceMode: opts.raceMode ?? 'rivals',
  });
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    distance: playerDistance,
    speed: opts.playerSpeed,
    raceMode: opts.raceMode ?? 'rivals',
    isTrainerControlled: opts.isTrainerControlled ?? false,
  });
  const rear1 = makeRider({
    id: 'rear-1',
    distance: rearLead,
    speed: opts.rearSpeed,
    raceMode: opts.raceMode ?? 'rivals',
  });
  const rear2 = makeRider({
    id: 'rear-2',
    distance: rearLead - 15,
    speed: opts.rearSpeed,
    raceMode: opts.raceMode ?? 'rivals',
  });

  const groups: PelotonGroup[] = [
    {
      id: 'g-front',
      name: 'Breakaway',
      riderIds: ['front-1', 'front-2'],
      leaderId: 'front-1',
      avgSpeed: opts.frontSpeed,
      leadDistance: frontTail + 10,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
    {
      id: 'g-player',
      name: 'Chaser',
      riderIds: ['player'],
      leaderId: 'player',
      avgSpeed: opts.playerSpeed,
      leadDistance: playerDistance,
      gapToNextAheadMeters: frontTail - playerDistance,
      gapToNextAheadSeconds: (frontTail - playerDistance) / Math.max(1, opts.frontSpeed),
    },
    {
      id: 'g-rear',
      name: 'Peloton',
      riderIds: ['rear-1', 'rear-2'],
      leaderId: 'rear-1',
      avgSpeed: opts.rearSpeed,
      leadDistance: rearLead,
      gapToNextAheadMeters: playerDistance - rearLead,
      gapToNextAheadSeconds: (playerDistance - rearLead) / Math.max(1, opts.rearSpeed),
    },
  ];

  return {
    player,
    allRiders: [front1, front2, player, rear1, rear2],
    groups,
  };
}

test('triggers Chasse Patate after exactly 30s solo between two groups in AI Sim mode', () => {
  let session = createInitialChassePatateSession();
  const { player, allRiders, groups } = makeScenario({
    playerSpeed: 12.0,
    frontSpeed: 12.0,
    rearSpeed: 12.0,
    isTrainerControlled: false,
  });

  // 29 seconds solo -> still arming, not visible yet
  for (let i = 0; i < 29; i++) {
    session = stepChassePatateSession(session, {
      player,
      allRiders,
      groups,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.phase, 'arming');
  assert.equal(session.visible, false);
  assert.equal(session.justActivated, false);

  // 30th second -> activates!
  session = stepChassePatateSession(session, {
    player,
    allRiders,
    groups,
    isNeutralized: false,
    simDtSeconds: 1,
  });
  assert.equal(session.phase, 'active');
  assert.equal(session.visible, true);
  assert.equal(session.justActivated, true);
  assert.equal(session.direction, 'holding');
  assert.ok(Math.abs(session.potatoPosition) < 0.01);
  assert.ok(session.radioMessage && session.radioMessage.includes('CHASSE PATATE'));
});

test('excludes Group Rides and neutralized starts from triggering Chasse Patate', () => {
  const groupRideScenario = makeScenario({
    playerSpeed: 12.0,
    frontSpeed: 12.0,
    rearSpeed: 12.0,
    raceMode: 'group-ride',
  });
  let session = createInitialChassePatateSession();
  for (let i = 0; i < 35; i++) {
    session = stepChassePatateSession(session, {
      ...groupRideScenario,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.phase, 'idle');
  assert.equal(session.visible, false);

  const neutralScenario = makeScenario({
    playerSpeed: 12.0,
    frontSpeed: 12.0,
    rearSpeed: 12.0,
    raceMode: 'rivals',
  });
  for (let i = 0; i < 35; i++) {
    session = stepChassePatateSession(session, {
      ...neutralScenario,
      isNeutralized: true,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.phase, 'idle');
  assert.equal(session.visible, false);
});

test('uses midpoint equilibrium speed and computes accurate front & rear catch ETAs', () => {
  // Front moving 13.0 m/s, rear moving 11.0 m/s -> equilibrium = 12.0 m/s
  let session = createInitialChassePatateSession();
  const base = makeScenario({
    playerSpeed: 12.0,
    frontSpeed: 13.0,
    rearSpeed: 11.0,
    playerDistance: 5000,
    frontTailDistance: 5120,
    rearLeadDistance: 4880,
    isTrainerControlled: true,
  });

  // Activate at 30s right on equilibrium line
  for (let i = 0; i < CHASSE_PATATE_TRIGGER_SECONDS; i++) {
    session = stepChassePatateSession(session, {
      ...base,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.visible, true);
  assert.ok(Math.abs(session.equilibriumSpeedMps - 12.0) < 0.05);
  assert.ok(Math.abs(session.potatoPosition) < 0.05);

  // Speed up to 14.0 m/s (+2.0 m/s over eq, +1.0 m/s over front -> ~120s catch ETA)
  base.player.speed = 14.0;
  for (let i = 0; i < 12; i++) {
    session = stepChassePatateSession(session, {
      ...base,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.direction, 'bridging');
  assert.ok(session.potatoPosition > 0.7, `expected potato right, got ${session.potatoPosition}`);
  assert.ok(session.catchFrontEtaSec !== null);
  assert.ok(
    Math.abs(session.catchFrontEtaSec! - 120) < 5,
    `expected ~120s front ETA, got ${session.catchFrontEtaSec}`
  );
  assert.ok(session.statusHeadline.includes('CATCH FRONT IN'));

  // Slow down to 10.0 m/s (-2.0 m/s below eq, 1.0 m/s slower than rear -> ~120s caught ETA)
  base.player.speed = 10.0;
  for (let i = 0; i < 15; i++) {
    session = stepChassePatateSession(session, {
      ...base,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.direction, 'fading');
  assert.ok(session.potatoPosition < -0.7, `expected potato left, got ${session.potatoPosition}`);
  assert.ok(session.caughtByRearEtaSec !== null);
  assert.ok(
    Math.abs(session.caughtByRearEtaSec! - 120) < 5,
    `expected ~120s caught ETA, got ${session.caughtByRearEtaSec}`
  );
  assert.ok(session.statusHeadline.includes('CAUGHT IN'));
});

test('shows honest closing guidance when faster than midpoint equilibrium but slower than front group', () => {
  // Front 14.0 m/s, rear 10.0 m/s -> midpoint eq = 12.0 m/s. Player at 13.0 m/s is right of eq but still losing to front!
  let session = createInitialChassePatateSession();
  const scenario = makeScenario({
    playerSpeed: 13.0,
    frontSpeed: 14.0,
    rearSpeed: 10.0,
  });
  for (let i = 0; i < CHASSE_PATATE_TRIGGER_SECONDS; i++) {
    session = stepChassePatateSession(session, {
      ...scenario,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.direction, 'bridging');
  assert.ok(session.potatoPosition > 0.3);
  assert.equal(session.catchFrontEtaSec, null);
  assert.ok(session.neededSpeedToCloseFrontKph !== null && session.neededSpeedToCloseFrontKph > 3);
  assert.ok(session.statusHeadline.includes('KM/H TO CLOSE'));
});

test('detects bridging to front group vs caught from behind and auto-dismisses outcome banner', () => {
  // Case 1: Bridged to front group
  let session = createInitialChassePatateSession();
  const s1 = makeScenario({
    playerSpeed: 13.0,
    frontSpeed: 12.0,
    rearSpeed: 12.0,
  });
  for (let i = 0; i < CHASSE_PATATE_TRIGGER_SECONDS; i++) {
    session = stepChassePatateSession(session, {
      ...s1,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  assert.equal(session.phase, 'active');

  // Player joins front group
  s1.player.distance = 5238;
  const mergedFrontGroups: PelotonGroup[] = [
    {
      ...s1.groups[0],
      riderIds: ['front-1', 'front-2', 'player'],
    },
    s1.groups[2],
  ];
  session = stepChassePatateSession(session, {
    player: s1.player,
    allRiders: s1.allRiders,
    groups: mergedFrontGroups,
    isNeutralized: false,
    simDtSeconds: 0.5,
    realDtSeconds: 0.5,
  });
  assert.equal(session.phase, 'outcome');
  assert.equal(session.visible, true);
  assert.equal(session.justResolved, true);
  assert.equal(session.outcome, 'caught-front');
  assert.equal(session.mascotMood, 'celebrating');

  // Tick real time past banner duration -> auto-dismisses to idle
  session = stepChassePatateSession(session, {
    player: s1.player,
    allRiders: s1.allRiders,
    groups: mergedFrontGroups,
    isNeutralized: false,
    simDtSeconds: 1,
    realDtSeconds: CHASSE_PATATE_OUTCOME_BANNER_SECONDS + 0.2,
  });
  assert.equal(session.phase, 'idle');
  assert.equal(session.visible, false);

  // Case 2: Caught by rear group
  let session2 = createInitialChassePatateSession();
  const s2 = makeScenario({
    playerSpeed: 11.0,
    frontSpeed: 12.0,
    rearSpeed: 12.0,
  });
  for (let i = 0; i < CHASSE_PATATE_TRIGGER_SECONDS; i++) {
    session2 = stepChassePatateSession(session2, {
      ...s2,
      isNeutralized: false,
      simDtSeconds: 1,
    });
  }
  s2.player.distance = 4762;
  const mergedRearGroups: PelotonGroup[] = [
    s2.groups[0],
    {
      ...s2.groups[2],
      riderIds: ['player', 'rear-1', 'rear-2'],
    },
  ];
  session2 = stepChassePatateSession(session2, {
    player: s2.player,
    allRiders: s2.allRiders,
    groups: mergedRearGroups,
    isNeutralized: false,
    simDtSeconds: 0.5,
    realDtSeconds: 0.5,
  });
  assert.equal(session2.phase, 'outcome');
  assert.equal(session2.outcome, 'caught-behind');
  assert.equal(session2.mascotMood, 'caught');
});
