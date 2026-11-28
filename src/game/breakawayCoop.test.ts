/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BREAKAWAY_BANNER_AUTO_HIDE_SEC,
  BREAKAWAY_ENTRY_DEBOUNCE_SEC,
  BREAKAWAY_EXIT_RESET_SEC,
  applyPlayerBreakawayCoopChoice,
  createInitialBreakawayCoopSession,
  evaluateSmallBreakawayContext,
  stepBreakawayCoopSession,
} from './breakawayCoop.ts';
import { partitionPelotonGroups, updateGroupPacelines } from './drafting.ts';
import { evaluatePlayerPullAndMeterState } from './playerPullRotation.ts';
import { RiderState } from './types.ts';

function makeRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: 'r-default',
    name: 'Test Rider',
    bib: 10,
    isPlayer: false,
    archetype: 'all-rounder',
    team: 'Rival Team',
    jerseyColor: '#2563EB',
    accentColor: '#FFFFFF',
    helmetColor: '#2563EB',
    skinTone: '#F1C27D',
    weightKg: 68,
    bikeWeightKg: 7.0,
    criticalPower: 380,
    wPrimeMax: 22000,
    cdaBase: 0.3,
    maxSprintPower: 1100,
    distance: 15000,
    speed: 12.2,
    power: 350,
    cadence: 92,
    wPrimeBal: 20000,
    glycogenPercent: 85,
    heartRate: 155,
    posture: 'hoods',
    controlMode: 'tactical',
    targetRole: 'pull',
    targetPower: 350,
    draftBenefit: 0.2,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1.0,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 100,
    raceMode: 'team',
    teamRole: 'leader',
    pedalAngle: 0,
    laneOffset: 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

test('evaluateSmallBreakawayContext picks smart default: Sit In with pulling domestique, Pull otherwise', () => {
  const playerL2 = makeRider({
    id: 'player-l2',
    name: 'User L2',
    isPlayer: true,
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'secondary-leader',
    targetRole: 'draft',
    distance: 15000,
  });
  const dom = makeRider({
    id: 'user-dom',
    name: 'Team Dom',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'pull',
    distance: 15002,
  });
  const opp1 = makeRider({ id: 'opp-1', team: 'Rival A', distance: 15004 });
  const opp2 = makeRider({ id: 'opp-2', team: 'Rival B', distance: 14998 });
  const riders = [opp1, dom, playerL2, opp2];
  const groups = partitionPelotonGroups(riders, []);

  // L2 + pulling domestique + 2 opponents -> smart default is 'sit-in'
  const ctxWithDom = evaluateSmallBreakawayContext({
    player: playerL2,
    allRiders: riders,
    groups,
    isNeutralized: false,
  });
  assert.equal(ctxWithDom.qualified, true);
  assert.equal(ctxWithDom.hasPullingDomestique, true);
  assert.equal(ctxWithDom.defaultChoice, 'sit-in');

  // Solo L2 + 2 opponents (no pulling domestique) -> smart default is 'pull'
  const soloBreakRiders = [opp1, playerL2, opp2];
  const soloBreakGroups = partitionPelotonGroups(soloBreakRiders, []);
  const ctxSolo = evaluateSmallBreakawayContext({
    player: playerL2,
    allRiders: soloBreakRiders,
    groups: soloBreakGroups,
    isNeutralized: false,
  });
  assert.equal(ctxSolo.qualified, true);
  assert.equal(ctxSolo.hasPullingDomestique, false);
  assert.equal(ctxSolo.defaultChoice, 'pull');
});

test('stepBreakawayCoopSession debounces 2s entry, auto-hides banner in 15s real time, and resets after 3s exit', () => {
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    team: 'User Squad',
    teamRole: 'secondary-leader',
    distance: 15000,
  });
  const opp = makeRider({ id: 'opp', team: 'Rival', distance: 15002 });
  const breakRiders = [opp, player];
  const breakGroups = partitionPelotonGroups(breakRiders, []);

  let session = createInitialBreakawayCoopSession();

  // After 1.0s: still stabilizing, banner not yet visible
  session = stepBreakawayCoopSession(session, {
    player,
    allRiders: breakRiders,
    groups: breakGroups,
    simDtSeconds: 1.0,
    realDtSeconds: 1.0,
  });
  assert.equal(session.inSmallGroup, false);
  assert.equal(session.bannerVisible, false);

  // After crossing 2.0s debounce: enters small group and pops up banner
  session = stepBreakawayCoopSession(session, {
    player,
    allRiders: breakRiders,
    groups: breakGroups,
    simDtSeconds: BREAKAWAY_ENTRY_DEBOUNCE_SEC,
    realDtSeconds: 1.0,
  });
  assert.equal(session.inSmallGroup, true);
  assert.equal(session.bannerVisible, true);
  assert.equal(session.activeChoice, 'pull');
  assert.equal(player.breakawayCoopChoice, 'pull');

  // Auto-hide uses realDtSeconds (not simDtSeconds)
  session = stepBreakawayCoopSession(session, {
    player,
    allRiders: breakRiders,
    groups: breakGroups,
    simDtSeconds: 40.0, // 8x sim speed for 5 real seconds
    realDtSeconds: 5.0,
  });
  assert.equal(session.bannerVisible, true);
  assert.equal(session.bannerRemainingSec, BREAKAWAY_BANNER_AUTO_HIDE_SEC - 5.0);

  // Remaining 10 real seconds auto-hides banner while keeping activeChoice
  session = stepBreakawayCoopSession(session, {
    player,
    allRiders: breakRiders,
    groups: breakGroups,
    simDtSeconds: 10.0,
    realDtSeconds: 10.5,
  });
  assert.equal(session.bannerVisible, false);
  assert.equal(session.activeChoice, 'pull');

  // Leaving small group (alone) resets cleanly after 3s
  const soloOnly = [player];
  const soloGroups = partitionPelotonGroups(soloOnly, []);
  session = stepBreakawayCoopSession(session, {
    player,
    allRiders: soloOnly,
    groups: soloGroups,
    simDtSeconds: BREAKAWAY_EXIT_RESET_SEC + 0.1,
    realDtSeconds: 1.0,
  });
  assert.equal(session.inSmallGroup, false);
  assert.equal(player.breakawayCoopChoice, undefined);
});

test('L2 with pulling domestique + 2 opponents: choosing Take Pulls enters rotation & preserves harmony; Sit In skips turns, hides meter, and drains harmony', () => {
  const playerL2 = makeRider({
    id: 'player-l2',
    name: 'User L2',
    isPlayer: true,
    isTrainerControlled: false,
    controlMode: 'manual',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'secondary-leader',
    targetRole: 'draft', // drafting 2nd wheel at <88% CP
    power: 260,
    distance: 15002,
  });
  const dom = makeRider({
    id: 'user-dom',
    name: 'Team Dom',
    team: 'User Squad',
    isUserTeam: true,
    teamRole: 'domestique',
    targetRole: 'pull',
    stageJob: 'breakaway',
    distance: 15004,
  });
  const opp1 = makeRider({ id: 'opp-1', team: 'Rival A', targetRole: 'pull', distance: 15000 });
  const opp2 = makeRider({ id: 'opp-2', team: 'Rival B', targetRole: 'pull', distance: 14998 });
  const riders = [dom, playerL2, opp1, opp2];
  const groups = partitionPelotonGroups(riders, []);

  let session = createInitialBreakawayCoopSession();
  session = stepBreakawayCoopSession(session, {
    player: playerL2,
    allRiders: riders,
    groups,
    simDtSeconds: 2.5,
    realDtSeconds: 2.5,
  });
  assert.equal(session.activeChoice, 'sit-in');

  // 1) In 'sit-in': excluded from paceline queue, meter hidden, harmony drains (3/4 = 0.75 < 0.80)
  updateGroupPacelines(groups, riders, 10.0, 'sit-in');
  assert.equal(groups[0].pacelineState?.queue.includes(playerL2.id), false);
  assert.ok((groups[0].harmony ?? 100) < 100, 'Sit In should drain group harmony in a 4-man breakaway');

  const meterSitIn = evaluatePlayerPullAndMeterState({
    player: playerL2,
    allRiders: riders,
    groups,
    teamOrder: 'sit-in',
  });
  assert.equal(meterSitIn.visible, false);

  // 2) Switch to 'pull' (Take Pulls): enters rotation even with pulling domestique, harmony recovers, meter shows Up Next!
  const harmonyBeforePull = groups[0].harmony ?? 100;
  session = applyPlayerBreakawayCoopChoice({
    session,
    choice: 'pull',
    player: playerL2,
    allRiders: riders,
    groups,
  });
  assert.equal(session.activeChoice, 'pull');
  assert.equal(session.bannerVisible, false);

  updateGroupPacelines(groups, riders, 5.0, 'sit-in');
  assert.equal(groups[0].pacelineState?.queue.includes(playerL2.id), true);
  assert.ok(
    (groups[0].harmony ?? 0) > harmonyBeforePull,
    'Take Pulls should count player toward harmony even while drafting 2nd wheel'
  );

  const meterPull = evaluatePlayerPullAndMeterState({
    player: playerL2,
    allRiders: riders,
    groups,
    teamOrder: 'sit-in',
  });
  assert.equal(meterPull.visible, true);
  assert.equal(meterPull.mode, 'up-next');
});
