/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  calculateRiderDraft,
  calculateTacticalWattage,
  getLeaderProtectDomestiqueTarget,
  getProtectStageJobForLeaderRole,
  isLeaderEligibleForProtectWheel,
  partitionPelotonGroups,
  updateGroupPacelines,
  updateTacticalLanes,
  applyPacelineCollisionAutoBrake,
  triggerYellToPull,
  FULL_DRAFT_LATERAL_CONE,
  MAX_DRAFT_LATERAL_CONE,
  YELL_TO_PULL_COOLDOWN_SECONDS,
} from './drafting.ts';
import {
  resolveSceneBlend,
  lerpHexColor,
  SCENERY_SCROLL_MULTIPLIER,
  computeSceneryScrollDistance,
  computeBannerScreenX,
  resolveVisibleSceneSpans,
  collapseSceneSpans,
  computeSpanFeatherHalfWidths,
  resolveRoadSurfaceBoundaries,
  buildSpanFeatherGradientStops,
  evaluateSpanFeatherAlphaAtX,
} from './pixelRenderer.ts';
import { resolveCourseSceneryConfig } from './scenerySelector.ts';
import { buildMidStageSnapshot, saveStageRace, loadStageRace, createTourLockedRoster, TOUR_DE_FRANCE_FEMMES_2026_PRESET } from './stageRace.ts';
import { buildRouteFromSectors } from './track.ts';
import { StorageLike } from './savedRoutes.ts';
import { PelotonGroup, RiderState, StageRaceSaveData } from './types.ts';
import {
  evaluatePlayerPullAndMeterState,
  triggerPlayerRotateOff,
} from './playerPullRotation.ts';

function makeTestRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: 'r1',
    name: 'Test Rider',
    bib: 1,
    isPlayer: false,
    archetype: 'all-rounder',
    distance: 1000,
    speed: 10.0,
    power: 250,
    targetPower: 250,
    criticalPower: 350,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    glycogenPercent: 100,
    weightKg: 70,
    bikeWeightKg: 7.5,
    cdaBase: 0.30,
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

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

test('manual wattage rider stays in 0.0 draft lane > 2.5m behind, swings to -0.65 within 2.5m, bypasses auto-brake, and returns after clearing', () => {
  const slowerAhead = makeTestRider({
    id: 'ai-front',
    distance: 1004.0,
    speed: 10.0,
    power: 220,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    laneOffset: 0,
  });

  const playerManual = makeTestRider({
    id: 'player',
    isPlayer: true,
    controlMode: 'manual',
    targetRole: 'auto',
    distance: 1000.0, // 4.0m behind -> stays in draft lane (0.0)
    speed: 11.5,
    power: 360,
    targetPower: 360,
    laneOffset: 0,
  });

  const group: PelotonGroup = {
    id: 'g1',
    name: 'Lead Group',
    riderIds: ['ai-front', 'player'],
    leadDistance: 1004,
    avgSpeed: 10.5,
    gapToNextAheadSeconds: 0,
    gapToNextAheadMeters: 0,
    leaderId: 'ai-front',
    harmony: 100,
  };

  // 1. Beyond 2.5m -> holds center draft lane
  updateTacticalLanes([slowerAhead, playerManual], [group]);
  assert.equal(playerManual.pacelineLaneTarget, 0.0);

  // 2. Closing within 2.5m (e.g. 2.1m behind) -> swings to upper attack lane (-0.65)
  playerManual.distance = 1001.9;
  updateTacticalLanes([slowerAhead, playerManual], [group]);
  assert.equal(playerManual.pacelineLaneTarget, -0.65);

  // 3. Even inside 1.9m overlap in center-to-attack lane, auto-brake does not chop speed to ai-front's speed
  playerManual.distance = 1002.6; // 1.4m gap (< MIN_CENTER_DISTANCE 2.05m)
  playerManual.laneOffset = -0.3;
  applyPacelineCollisionAutoBrake([slowerAhead, playerManual]);
  assert.equal(playerManual.speed, 11.5);

  // 4. After overtaking > 2.2m clear ahead, slides smoothly back into center lane (0.0)
  playerManual.distance = 1006.5; // +2.5m ahead of ai-front (gap = -2.5m < -2.2m)
  playerManual.laneOffset = -0.65;
  updateTacticalLanes([slowerAhead, playerManual], [group]);
  assert.equal(playerManual.pacelineLaneTarget, 0.0);
});

test('YELL_TO_PULL_COOLDOWN_SECONDS is 45 simulated minutes and triggerYellToPull converts eligible sit-in rivals while respecting Team Race teammates', () => {
  assert.equal(YELL_TO_PULL_COOLDOWN_SECONDS, 2700);

  const player = makeTestRider({
    id: 'player',
    isPlayer: true,
    team: 'UAE',
    raceMode: 'team',
    targetRole: 'pull',
  });
  const teammateSitIn = makeTestRider({
    id: 'teammate',
    team: 'UAE',
    raceMode: 'team',
    targetRole: 'draft',
  });
  const rivalSitIn = makeTestRider({
    id: 'rival-sit',
    name: 'Jonas Vingegaard',
    team: 'Visma',
    raceMode: 'team',
    targetRole: 'draft',
  });
  const rivalPuller = makeTestRider({
    id: 'rival-pull',
    name: 'Remco Evenepoel',
    team: 'Soudal',
    raceMode: 'team',
    targetRole: 'pull',
  });

  const group: PelotonGroup = {
    id: 'g1',
    name: 'Main Group',
    riderIds: ['player', 'teammate', 'rival-sit', 'rival-pull'],
    leadDistance: 1000,
    avgSpeed: 11,
    gapToNextAheadSeconds: 0,
    gapToNextAheadMeters: 0,
    leaderId: 'player',
    harmony: 65,
  };

  // Roll 0.1 ensures conversion (min probability floor is 0.15)
  const successRes = triggerYellToPull(
    'player',
    [group],
    [player, teammateSitIn, rivalSitIn, rivalPuller],
    () => 0.1
  );

  assert.equal(successRes.eligibleCount, 1); // Only rivalSitIn (teammate follows Team Orders, rivalPuller already pulling)
  assert.deepEqual(successRes.convertedRiderIds, ['rival-sit']);
  assert.equal(rivalSitIn.targetRole, 'pull');
  assert.equal(rivalSitIn.roleCooldown, 45.0);
  assert.equal(teammateSitIn.targetRole, 'draft');
  assert.equal(player.recentSpeech, 'Work with me!');
  assert.equal(group.harmony, 75);

  // Roll 0.99 ensures refusal (max probability cap is 0.65)
  const reluctantRival = makeTestRider({
    id: 'rival-2',
    name: 'Primoz Roglic',
    team: 'BORA',
    raceMode: 'team',
    targetRole: 'recover',
  });
  group.riderIds.push('rival-2');
  const failRes = triggerYellToPull(
    'player',
    [group],
    [player, teammateSitIn, rivalSitIn, rivalPuller, reluctantRival],
    () => 0.99
  );
  assert.equal(failRes.eligibleCount, 1);
  assert.deepEqual(failRes.convertedRiderIds, []);
  assert.equal(reluctantRival.targetRole, 'recover');
});

test('resolveSceneBlend crossfades road surface and scenery gradually across 400m around sector seams', () => {
  const multiSectorRoute = buildRouteFromSectors('blend-test', 'Blend Test', [
    {
      id: 's1',
      name: 'Coastal Tarmac',
      lengthKm: 5,
      avgGradient: 0.0,
      terrainStyle: 'steady',
      theme: 'coastal',
      roadType: 'tarmac',
    },
    {
      id: 's2',
      name: 'Crete Sterrato',
      lengthKm: 5,
      avgGradient: 0.02,
      terrainStyle: 'rolling',
      theme: 'strade',
      roadType: 'sterrato',
    },
  ]);

  // Well before transition (at 3.0 km) -> pure coastal tarmac
  const before = resolveSceneBlend(3000, multiSectorRoute);
  assert.equal(before.fromTheme, 'coastal');
  assert.equal(before.fromRoadType, 'tarmac');
  assert.equal(before.blendT, 0);

  // Start of 400m blend window (5000 - 200 = 4800m) -> blendT = 0
  const edgeStart = resolveSceneBlend(4800, multiSectorRoute);
  assert.equal(edgeStart.fromTheme, 'coastal');
  assert.equal(edgeStart.toTheme, 'strade');
  assert.equal(edgeStart.blendT, 0);

  // Quarter into transition (4900m) -> strictly between 0 and 0.5
  const quarter = resolveSceneBlend(4900, multiSectorRoute);
  assert.ok(quarter.blendT > 0 && quarter.blendT < 0.5);

  // Exact sector seam (5000m) -> exact 0.5 midpoint blend
  const mid = resolveSceneBlend(5000, multiSectorRoute);
  assert.equal(mid.fromTheme, 'coastal');
  assert.equal(mid.toTheme, 'strade');
  assert.equal(mid.fromRoadType, 'tarmac');
  assert.equal(mid.toRoadType, 'sterrato');
  assert.ok(Math.abs(mid.blendT - 0.5) < 1e-6);

  // End of 400m blend window (5000 + 200 = 5200m) -> blendT = 1
  const edgeEnd = resolveSceneBlend(5200, multiSectorRoute);
  assert.equal(edgeEnd.blendT, 1);

  // Well after transition (7.0 km) -> pure strade sterrato
  const after = resolveSceneBlend(7000, multiSectorRoute);
  assert.equal(after.fromTheme, 'strade');
  assert.equal(after.fromRoadType, 'sterrato');
  assert.equal(after.blendT, 0);

  // Hex interpolation sanity check
  assert.equal(lerpHexColor('#000000', '#ffffff', 0.5), '#808080');
});

test('buildMidStageSnapshot and saveStageRace preserve yellCooldownSec across mid-stage save/resume', () => {
  const storage = createMemoryStorage();
  const { lockedRoster, initialStats } = createTourLockedRoster('pro-tadej-pogacar');
  const player = makeTestRider({ id: 'player', isPlayer: true, distance: 12345 });

  const snapshot = buildMidStageSnapshot({
    stageNumber: 1,
    elapsedSeconds: 1800,
    winnerFinishTime: null,
    lastKomAnnounced: false,
    lastFinishAnnounced: false,
    allFinishedAnnounced: false,
    activeSectorId: 's1',
    tacticalStatusText: 'Pulling in rotation',
    final600Slowed: false,
    feedStationsMeters: [25000],
    announcedFeedStations: new Set<number>(),
    playerTeamOrder: 'work',
    finishers: [],
    bannerCrossings: [],
    commentary: [],
    riders: [player],
    yellCooldownSec: 2145.67,
  });

  const saveData: StageRaceSaveData = {
    version: 1,
    tour: TOUR_DE_FRANCE_FEMMES_2026_PRESET,
    currentStageIndex: 0,
    phase: 'mid-stage',
    playerRiderId: 'pro-tadej-pogacar',
    difficulty: 'normal',
    lockedRoster,
    riderStats: initialStats,
    completedStages: [],
    midStageSnapshot: snapshot,
    updatedAt: Date.now(),
  };

  saveStageRace(saveData, storage);
  const loaded = loadStageRace(storage);
  assert.ok(loaded?.midStageSnapshot);
  assert.equal(loaded.midStageSnapshot.yellCooldownSec, 2145.7);
});

test('wide lateral draft cone keeps rider in full draft when sliding up or back out of the way in a big group', () => {
  assert.ok(FULL_DRAFT_LATERAL_CONE >= 0.85);
  assert.ok(MAX_DRAFT_LATERAL_CONE >= 1.5);

  const packAhead = [
    makeTestRider({ id: 'lead-1', distance: 1002.6, laneOffset: 0.0, targetRole: 'pull' }),
    makeTestRider({ id: 'lead-2', distance: 1003.2, laneOffset: -0.25, targetRole: 'draft' }),
    makeTestRider({ id: 'lead-3', distance: 1004.0, laneOffset: 0.55, targetRole: 'draft' }),
  ];

  // Player slid far up (-0.78) out of the main lane to avoid overlapping wheels
  const playerSlidUp = makeTestRider({
    id: 'player-up',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 1000.0, // 2.6m - 4.0m horizontally behind pack
    laneOffset: -0.78,
    targetRole: 'pull',
  });
  const resUp = calculateRiderDraft(playerSlidUp, [...packAhead, playerSlidUp]);
  assert.ok(resUp.draftBenefit >= 0.35, `Expected full pack draft when slid up to -0.78, got ${resUp.draftBenefit}`);
  assert.equal(resUp.nearbyPackCount, 3);

  // Player slid far down (+0.72) out of the main lane
  const playerSlidDown = makeTestRider({
    id: 'player-down',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 1000.0,
    laneOffset: 0.72,
    targetRole: 'draft',
  });
  const resDown = calculateRiderDraft(playerSlidDown, [...packAhead, playerSlidDown]);
  assert.ok(resDown.draftBenefit >= 0.35, `Expected full pack draft when slid down to +0.72, got ${resDown.draftBenefit}`);

  // Player surging at attack wattage inside the pack still receives draft while behind pack horizontally
  const playerSurgingInPack = makeTestRider({
    id: 'player-surge',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 999.2,
    laneOffset: -0.65,
    targetRole: 'attack',
  });
  const resSurge = calculateRiderDraft(playerSurgingInPack, [...packAhead, playerSurgingInPack]);
  assert.ok(resSurge.draftBenefit >= 0.30, `Surging trainer player inside pack must still receive draft, got ${resSurge.draftBenefit}`);

  // Extreme opposite road edge behind a single rider (-0.78 vs +0.55 => laneDiff 1.33) still gets generous cone draft
  const singleOpposite = makeTestRider({ id: 'opp-lead', distance: 1002.4, laneOffset: 0.55, targetRole: 'pull' });
  const playerOpposite = makeTestRider({
    id: 'opp-follow',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 1000.0,
    laneOffset: -0.78,
    targetRole: 'draft',
  });
  const resOpposite = calculateRiderDraft(playerOpposite, [singleOpposite, playerOpposite]);
  assert.ok(resOpposite.draftBenefit >= 0.22, `Opposite road edge within horizontal draft range should still hit draft (>0.22), got ${resOpposite.draftBenefit}`);

  // Half-wheel echelon staggered 1.4m horizontally behind in another lane gets smooth partial draft, side-by-side (0.4m) gets 0
  const echelonLead = makeTestRider({ id: 'ech-lead', distance: 1001.4, laneOffset: 0.0, targetRole: 'pull' });
  const echelonFollow = makeTestRider({ id: 'ech-follow', distance: 1000.0, laneOffset: -0.65, targetRole: 'draft' });
  const resEchelon = calculateRiderDraft(echelonFollow, [echelonLead, echelonFollow]);
  assert.ok(resEchelon.draftBenefit >= 0.20, `Half-wheel echelon 1.4m behind in -0.65 lane should receive draft, got ${resEchelon.draftBenefit}`);

  const sideBySide = makeTestRider({ id: 'side', distance: 1001.0, laneOffset: -0.65, targetRole: 'draft' });
  const resSide = calculateRiderDraft(sideBySide, [echelonLead, sideBySide]);
  assert.equal(resSide.draftBenefit, 0, 'Side-by-side rider (0.4m gap) receives 0 draft');

  // updateGroupPacelines includes trainer-controlled player in rotation and auto-rotates them off into the bottom channel for 5s without clamping their speed
  const trainerFront = makeTestRider({
    id: 'trainer-front',
    isPlayer: true,
    isTrainerControlled: true,
    distance: 1005.0,
    speed: 11.4,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const aiMates = [
    makeTestRider({ id: 'ai-1', distance: 1002.5, targetRole: 'pull', pacelinePhase: 'following' }),
    makeTestRider({ id: 'ai-2', distance: 1000.0, targetRole: 'pull', pacelinePhase: 'following' }),
  ];
  const group: PelotonGroup = {
    id: 'g-rot',
    name: 'Group',
    riderIds: ['trainer-front', 'ai-1', 'ai-2'],
    leadDistance: 1005,
    avgSpeed: 10.5,
    gapToNextAheadSeconds: 0,
    gapToNextAheadMeters: 0,
    leaderId: 'trainer-front',
    harmony: 100,
  };
  updateGroupPacelines([group], [trainerFront, ...aiMates], 65.0);
  assert.equal(trainerFront.pacelinePhase, 'rotating-off', 'Player automatically rotates off into bottom channel when pull timer ends');
  assert.equal(trainerFront.playerRotateOffTimer, 5.0, 'Auto-rotate off sets a 5.0s bottom-channel timer');
  assert.equal(group.pacelineState?.activePullerId, 'ai-1', 'Next rider in line takes over activePullerId');
  assert.equal(trainerFront.speed, 11.4, 'Player speed is never clamped while rotating off');

  // After 3 seconds, still rotating off in bottom channel without speed modification
  updateGroupPacelines([group], [trainerFront, ...aiMates], 3.0);
  updateTacticalLanes([trainerFront, ...aiMates], [group]);
  assert.equal(trainerFront.pacelinePhase, 'rotating-off');
  assert.ok((trainerFront.pacelineLaneTarget ?? 0) >= 0.40, 'updateTacticalLanes preserves bottom-channel lane target during 5s drop-back');
  assert.equal(trainerFront.speed, 11.4, 'Player speed remains governed solely by pedals');

  // After remaining 2.5 seconds, merges back to main line (0.0) in following phase
  updateGroupPacelines([group], [trainerFront, ...aiMates], 2.5);
  assert.equal(trainerFront.pacelinePhase, 'following');
  assert.equal(trainerFront.pacelineLaneTarget, 0.0);
});

test('triggerPlayerRotateOff and evaluatePlayerPullAndMeterState support [O] rotate-off, Up Next preview, Your Turn to Pull, and Domestique DS target meter with Real Watts primary', () => {
  const player = makeTestRider({
    id: 'p1',
    isPlayer: true,
    isTrainerControlled: true,
    criticalPower: 400,
    power: 360,
    realTrainerWatts: 225,
    distance: 1002.5,
    raceMode: 'group-ride',
    pacelinePhase: 'following',
  });
  const frontMate = makeTestRider({
    id: 'm1',
    isPlayer: false,
    criticalPower: 400,
    power: 360,
    distance: 1005.0,
    raceMode: 'group-ride',
    pacelinePhase: 'pulling',
  });
  const tailMate = makeTestRider({
    id: 'm2',
    isPlayer: false,
    criticalPower: 400,
    power: 300,
    distance: 1000.0,
    raceMode: 'group-ride',
    pacelinePhase: 'following',
  });
  const group: PelotonGroup = {
    id: 'g-train',
    name: 'Group 1',
    riderIds: ['m1', 'p1', 'm2'],
    leadDistance: 1005.0,
    avgSpeed: 11.0,
    gapToNextAheadSeconds: 0,
    gapToNextAheadMeters: 0,
    leaderId: 'm1',
    harmony: 100,
  };

  // Initialize paceline state with m1 pulling and p1 in 2nd wheel (UP NEXT)
  updateGroupPacelines([group], [frontMate, player, tailMate], 1.0, 'chase', 30);
  const upNextMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders: [frontMate, player, tailMate],
    groups: [group],
    teamOrder: 'chase',
    userPowerProfile: {
      enabled: true,
      userCpWatts: 250,
      userMaxSprintWatts: 900,
      trainerDifficultyPercent: 100,
      powerSmoothingSeconds: 3,
    },
  });
  assert.equal(upNextMeter.mode, 'up-next');
  assert.equal(upNextMeter.visible, true);
  assert.equal(upNextMeter.targetRealWatts, 250, 'Real trainer watts primary: 100% of 250W user CP = 250W');
  assert.equal(upNextMeter.targetProWatts, 400, 'Pro watts secondary: 100% of 400W pro CP = 400W');

  // Advance timer so m1 finishes their 30s pull and player becomes activePullerId (YOUR TURN TO PULL)
  player.realTrainerWatts = 248;
  player.power = 396;
  updateGroupPacelines([group], [frontMate, player, tailMate], 30.0, 'chase', 30);
  assert.equal(group.pacelineState?.activePullerId, 'p1');
  const pullMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders: [frontMate, player, tailMate],
    groups: [group],
    teamOrder: 'chase',
    userPowerProfile: {
      enabled: true,
      userCpWatts: 250,
      userMaxSprintWatts: 900,
      trainerDifficultyPercent: 100,
      powerSmoothingSeconds: 3,
    },
  });
  assert.equal(pullMeter.mode, 'pull');
  assert.equal(pullMeter.zoneStatus, 'in-zone');

  // Press [O] to rotate off manually into bottom channel for 5s
  const rotRes = triggerPlayerRotateOff({
    player,
    allRiders: [frontMate, player, tailMate],
    groups: [group],
    groupRidePullDurationSec: 30,
  });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(player.pacelinePhase, 'rotating-off');
  assert.equal(player.playerRotateOffTimer, 5.0);
  assert.equal(group.pacelineState?.activePullerId, 'm2', 'Manual [O] rotate-off hands pull to next rider in line');
});

test('SCENERY_SCROLL_MULTIPLIER scrolls visual scenery at 2x without altering 1x road profile distance', () => {
  assert.equal(SCENERY_SCROLL_MULTIPLIER, 2.0);
  assert.equal(computeSceneryScrollDistance(1250), 2500);
  assert.equal(computeSceneryScrollDistance(0), 0);
});

test('computeBannerScreenX locks Sprint/KOM/Finish banner velocity to road scroll speed and aligns crossing at cameraX', () => {
  const cameraX = 486.4;
  const pixelsPerMeter = 24;
  const finishMeters = 10000;
  const startCam = 9985;
  const stepMeters = 4.25;
  const nextCam = startCam + stepMeters;

  for (const mult of [1.0, 2.0]) {
    const roadPointDist = 10000;
    const roadScreenStart = cameraX + (roadPointDist - computeSceneryScrollDistance(startCam, mult)) * pixelsPerMeter;
    const roadScreenEnd = cameraX + (roadPointDist - computeSceneryScrollDistance(nextCam, mult)) * pixelsPerMeter;
    const roadDeltaPx = roadScreenEnd - roadScreenStart;

    const bannerScreenStart = computeBannerScreenX(finishMeters, startCam, cameraX, pixelsPerMeter, mult);
    const bannerScreenEnd = computeBannerScreenX(finishMeters, nextCam, cameraX, pixelsPerMeter, mult);
    const bannerDeltaPx = bannerScreenEnd - bannerScreenStart;

    assert.ok(
      Math.abs(bannerDeltaPx - roadDeltaPx) < 1e-9,
      `Banner pixel shift (${bannerDeltaPx}) must equal road pixel shift (${roadDeltaPx}) at ${mult}x`
    );

    const crossingX = computeBannerScreenX(finishMeters, finishMeters, cameraX, pixelsPerMeter, mult);
    assert.equal(crossingX, cameraX, `Banner must cross cameraX at exact distance for ${mult}x`);
  }
});

test('resolveVisibleSceneSpans wipes sector settings and road surfaces right-to-left at exact road speed', () => {
  const baseRoute = buildRouteFromSectors('wipe-test', 'Wipe Test', [
    {
      id: 's1',
      name: 'Rolling Countryside 1',
      lengthKm: 2,
      avgGradient: 0.0,
      terrainStyle: 'steady',
      theme: 'french-countryside',
      roadType: 'tarmac',
    },
    {
      id: 's2',
      name: 'Rolling Countryside 2 (same visuals)',
      lengthKm: 2,
      avgGradient: 0.01,
      terrainStyle: 'rolling',
      theme: 'french-countryside',
      roadType: 'tarmac',
    },
    {
      id: 's3',
      name: 'Sterrato Sector (road-only change)',
      lengthKm: 0.5,
      avgGradient: 0.01,
      terrainStyle: 'rolling',
      theme: 'french-countryside',
      roadType: 'sterrato',
    },
    {
      id: 's4',
      name: 'Alpine Climb (setting + road change)',
      lengthKm: 3,
      avgGradient: 0.06,
      terrainStyle: 'steady',
      theme: 'alpine',
      roadType: 'tarmac',
    },
  ]);
  // Override s3 to a 20m sector [4.00km..4.02km] (as imported GPX/JSON routes can have) so entry & exit both fit on screen
  const route = {
    ...baseRoute,
    sectors: baseRoute.sectors.map((sec, idx) =>
      idx === 2
        ? { ...sec, startKm: 4.0, endKm: 4.02 }
        : idx === 3
          ? { ...sec, startKm: 4.02, endKm: 7.02 }
          : sec
    ),
  };

  const width = 1280;
  const cameraX = width * 0.38;
  const pixelsPerMeter = 24;

  // 1. Far from any visual change (at 2000m, the boundary between s1 and s2 has identical visuals -> merged to 1 span!)
  const steadySpans = resolveVisibleSceneSpans({
    route,
    cameraDistance: 2000,
    cameraX,
    pixelsPerMeter,
    width,
    scrollMultiplier: 1.0,
  });
  assert.equal(steadySpans.length, 1, 'Visually identical adjacent sectors must merge into a single span');
  assert.equal(steadySpans[0].theme, 'french-countryside');
  assert.equal(steadySpans[0].roadType, 'tarmac');
  assert.equal(steadySpans[0].hasLeftBoundary, false);

  // 2. Approaching the 20m sterrato sector [4000m..4020m] at 1.0x scroll: both entry (4000m) and exit (4020m) are visible simultaneously!
  const multiSpans = resolveVisibleSceneSpans({
    route,
    cameraDistance: 4000,
    cameraX,
    pixelsPerMeter,
    width,
    scrollMultiplier: 1.0,
  });
  assert.equal(multiSpans.length, 3, 'Short sector with both entry and exit on screen produces 3 spans');
  assert.equal(multiSpans[0].roadType, 'tarmac');
  assert.equal(multiSpans[1].roadType, 'sterrato');
  assert.equal(multiSpans[2].roadType, 'tarmac');
  assert.equal(multiSpans[2].theme, 'alpine');
  assert.equal(multiSpans[1].leftBoundaryScreenX, cameraX, 'Entry boundary hits cameraX at exact boundary distance');
  assert.ok(
    Math.abs(multiSpans[2].leftBoundaryScreenX - (cameraX + 20 * pixelsPerMeter)) < 1e-6,
    `Exit boundary screen X (${multiSpans[2].leftBoundaryScreenX}) should match cameraX + 20m`
  );

  // 3. Collapsing spans by background theme skips wiping on road-only tarmac->sterrato boundary
  const bgSpans = collapseSceneSpans(multiSpans, (s) => s.theme);
  assert.equal(bgSpans.length, 2, 'Background spans merge french-countryside tarmac + sterrato into 1 span before alpine');
  assert.equal(bgSpans[0].theme, 'french-countryside');
  assert.equal(bgSpans[1].theme, 'alpine');
  assert.ok(Math.abs(bgSpans[1].leftBoundaryMeters - 4020) < 1e-6);

  // 4. Feather clamping guarantees adjacent feathers on narrow spans never overlap
  const feathers = computeSpanFeatherHalfWidths(multiSpans, 300);
  const midSpanWidth = multiSpans[1].endScreenX - multiSpans[1].startScreenX;
  assert.ok(
    feathers[1].leftHalf + feathers[1].rightHalf <= midSpanWidth,
    'Sum of left and right feather half-widths must not exceed span width'
  );

  // 5. Road surface boundaries detect both tarmac->sterrato and sterrato->tarmac seams
  const surfaceSeams = resolveRoadSurfaceBoundaries(multiSpans, width);
  assert.equal(surfaceSeams.length, 2);
  assert.equal(surfaceSeams[0].fromRoadType, 'tarmac');
  assert.equal(surfaceSeams[0].toRoadType, 'sterrato');
  assert.equal(surfaceSeams[1].fromRoadType, 'sterrato');
  assert.equal(surfaceSeams[1].toRoadType, 'tarmac');

  // 6. Boundary screen velocity matches road texture scroll velocity identically at 1.0x and 2.0x
  for (const mult of [1.0, 2.0]) {
    const camA = 3995;
    const camB = 3998.5;
    const spansA = resolveVisibleSceneSpans({
      route,
      cameraDistance: camA,
      cameraX,
      pixelsPerMeter,
      width,
      scrollMultiplier: mult,
    });
    const spansB = resolveVisibleSceneSpans({
      route,
      cameraDistance: camB,
      cameraX,
      pixelsPerMeter,
      width,
      scrollMultiplier: mult,
    });
    const boundaryDeltaPx = spansB[1].leftBoundaryScreenX - spansA[1].leftBoundaryScreenX;
    const expectedRoadDeltaPx = -(camB - camA) * mult * pixelsPerMeter;
    assert.ok(
      Math.abs(boundaryDeltaPx - expectedRoadDeltaPx) < 1e-9,
      `Boundary shift (${boundaryDeltaPx}) must match road shift (${expectedRoadDeltaPx}) at ${mult}x`
    );
  }
});

test('resolveCourseSceneryConfig follows per-sector theme for roadside texture unless manual override is set', () => {
  const routeNoOverride = buildRouteFromSectors('sector-scenery-test', 'Sector Scenery Test', [
    {
      id: 's1',
      name: 'Countryside',
      lengthKm: 3,
      avgGradient: 0,
      terrainStyle: 'steady',
      theme: 'french-countryside',
      roadType: 'tarmac',
    },
    {
      id: 's2',
      name: 'Alpine Pass',
      lengthKm: 3,
      avgGradient: 0.07,
      terrainStyle: 'steady',
      theme: 'alpine',
      roadType: 'tarmac',
    },
  ]);

  assert.equal(resolveCourseSceneryConfig(routeNoOverride, 'french-countryside').roadsideTexture, 'france');
  assert.equal(resolveCourseSceneryConfig(routeNoOverride, 'alpine').roadsideTexture, 'alpine');
  assert.equal(resolveCourseSceneryConfig(routeNoOverride, 'tuscany').roadsideTexture, 'strade');

  const routeWithOverride = { ...routeNoOverride, roadsideTextureOverride: 'roubaix' as const };
  assert.equal(resolveCourseSceneryConfig(routeWithOverride, 'alpine').roadsideTexture, 'roubaix');
});

test('buildSpanFeatherGradientStops preserves 1.0 alpha across full span bodies and sums to 1.0 across feather seams', () => {
  const width = 1280;
  const boundaryX = 820;
  const featherHalf = 110;

  // Outgoing span on left: [-Infinity, 820]
  const leftDrawLeft = 0;
  const leftDrawRight = Math.min(width, Math.ceil(boundaryX + featherHalf) + 2);
  const leftSpec = buildSpanFeatherGradientStops({
    drawLeft: leftDrawLeft,
    drawRight: leftDrawRight,
    startScreenX: -Infinity,
    endScreenX: boundaryX,
    hasLeft: false,
    hasRight: true,
    leftHalf: 0,
    rightHalf: featherHalf,
  });

  // Incoming span on right: [820, Infinity]
  const rightDrawLeft = Math.max(0, Math.floor(boundaryX - featherHalf) - 2);
  const rightDrawRight = width;
  const rightSpec = buildSpanFeatherGradientStops({
    drawLeft: rightDrawLeft,
    drawRight: rightDrawRight,
    startScreenX: boundaryX,
    endScreenX: Infinity,
    hasLeft: true,
    hasRight: false,
    leftHalf: featherHalf,
    rightHalf: 0,
  });

  // Verify every pixel x across the 1280px screen has combined alpha === 1.0 (never going blank outside the seam!)
  for (let x = 0; x <= width; x += 4) {
    const aLeft = x >= leftDrawLeft && x <= leftDrawRight ? evaluateSpanFeatherAlphaAtX(leftSpec, x) : 0;
    const aRight = x >= rightDrawLeft && x <= rightDrawRight ? evaluateSpanFeatherAlphaAtX(rightSpec, x) : 0;

    if (x <= boundaryX - featherHalf) {
      assert.equal(aLeft, 1, `Outgoing span must remain 100% opaque at x=${x} left of feather`);
      assert.equal(aRight, 0, `Incoming span must be 0% opaque at x=${x} left of feather`);
    } else if (x >= boundaryX + featherHalf) {
      assert.equal(aLeft, 0, `Outgoing span must be 0% opaque at x=${x} right of feather`);
      assert.equal(aRight, 1, `Incoming span must remain 100% opaque at x=${x} right of feather`);
    }
    assert.ok(
      Math.abs(aLeft + aRight - 1.0) < 1e-6,
      `Combined alpha at x=${x} must equal 1.0 (got ${aLeft} + ${aRight} = ${aLeft + aRight})`
    );
  }
});

test('Leaders follow furthest-ahead same-group matching protecting domestique and ignore invalid/other-group protectors', () => {
  assert.equal(getProtectStageJobForLeaderRole('leader'), 'protect-leader');
  assert.equal(getProtectStageJobForLeaderRole('secondary-leader'), 'protect-secondary');
  assert.equal(getProtectStageJobForLeaderRole('third-leader'), 'protect-third');
  assert.equal(getProtectStageJobForLeaderRole('domestique'), null);

  const leader = makeTestRider({
    id: 'team-leader',
    bib: 1,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    distance: 2000,
    speed: 11.5,
  });
  const secondaryLeader = makeTestRider({
    id: 'team-secondary',
    bib: 2,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'secondary-leader',
    targetRole: 'draft',
    distance: 2000,
    speed: 11.5,
  });
  const thirdLeader = makeTestRider({
    id: 'team-third',
    bib: 3,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'third-leader',
    targetRole: 'draft',
    distance: 2000,
    speed: 11.5,
  });

  const protLeaderCloser = makeTestRider({
    id: 'prot-lead-closer',
    bib: 11,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2003,
    speed: 11.5,
  });
  const protLeaderFurthest = makeTestRider({
    id: 'prot-lead-furthest',
    bib: 12,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2007,
    speed: 11.5,
  });
  const protLeaderRotatingOff = makeTestRider({
    id: 'prot-lead-rotating',
    bib: 13,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    pacelinePhase: 'rotating-off',
    distance: 2009,
    speed: 11.5,
  });
  const protLeaderBonked = makeTestRider({
    id: 'prot-lead-bonked',
    bib: 14,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    isBonked: true,
    distance: 2010,
    speed: 10.5,
  });
  const protLeaderRecovering = makeTestRider({
    id: 'prot-lead-recover',
    bib: 15,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'recover',
    distance: 2011,
    speed: 11.5,
  });
  const protSecondary = makeTestRider({
    id: 'prot-secondary',
    bib: 16,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-secondary',
    targetRole: 'draft',
    distance: 2005,
    speed: 11.5,
  });
  const protLeaderBehind = makeTestRider({
    id: 'prot-lead-behind',
    bib: 17,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 1997,
    speed: 11.5,
  });
  const protLeaderFrontGroup = makeTestRider({
    id: 'prot-lead-front-group',
    bib: 18,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'pull',
    distance: 2060,
    speed: 12.2,
  });

  const allRiders = [
    leader,
    secondaryLeader,
    thirdLeader,
    protLeaderCloser,
    protLeaderFurthest,
    protLeaderRotatingOff,
    protLeaderBonked,
    protLeaderRecovering,
    protSecondary,
    protLeaderBehind,
    protLeaderFrontGroup,
  ];
  const groups = partitionPelotonGroups(allRiders);
  assert.equal(groups.length, 2, 'Front protector should be in a separate PelotonGroup');
  const mainGroupRiders = allRiders.filter((r) => groups[1].riderIds.includes(r.id));

  assert.equal(
    getLeaderProtectDomestiqueTarget(leader, mainGroupRiders)?.id,
    'prot-lead-furthest',
    'Leader should target furthest-up-the-road healthy protector in same group'
  );
  assert.equal(
    getLeaderProtectDomestiqueTarget(secondaryLeader, mainGroupRiders)?.id,
    'prot-secondary',
    'Secondary leader should only follow protect-secondary domestiques'
  );
  assert.equal(
    getLeaderProtectDomestiqueTarget(thirdLeader, mainGroupRiders),
    undefined,
    'Third leader with no protect-third ahead has no protector wheel target'
  );

  // When all matching protectors are behind, leader holds normal pack draft (no target)
  assert.equal(
    getLeaderProtectDomestiqueTarget(leader, [leader, protLeaderBehind]),
    undefined,
    'When all matching protectors are behind, return undefined so leader holds pack draft'
  );
});

test('Leader protect-wheel eligibility yields to attacks, chases, sprints, recovery, and human riders', () => {
  const baseLeader = makeTestRider({
    id: 'leader',
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
  });
  assert.equal(isLeaderEligibleForProtectWheel(baseLeader), true);

  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, targetRole: 'attack' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, targetRole: 'bridge' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, targetRole: 'follow-attack' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, targetRole: 'pull' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, targetRole: 'recover' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, attackCommitTimer: 2.5 }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, chaseCommitTimer: 3.0 }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, attackReactionTargetId: 'rival-1' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, contestingBannerId: 'sprint-1' }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, sprintElapsedSeconds: 0.4 }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, isRecoveringWPrime: true }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, isBonked: true }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, isPlayer: true }), false);
  assert.equal(isLeaderEligibleForProtectWheel({ ...baseLeader, raceMode: 'group-ride' }), false);
});

test('Leader drafting moves up steadily onto furthest protector without burning W-prime and steers into protector lane', () => {
  const leader = makeTestRider({
    id: 'leader',
    bib: 1,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    criticalPower: 360,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    distance: 2000,
    speed: 11.5,
    power: 220,
    laneOffset: 0.45,
    draftBenefit: 0.25,
  });
  const protCloser = makeTestRider({
    id: 'prot-closer',
    bib: 11,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2003,
    speed: 11.5,
    laneOffset: 0.15,
  });
  const protFurthest = makeTestRider({
    id: 'prot-furthest',
    bib: 12,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2006.5,
    speed: 11.5,
    laneOffset: -0.35,
  });
  const rivalPacer = makeTestRider({
    id: 'rival-pacer',
    bib: 21,
    team: 'Team Beta',
    raceMode: 'team',
    teamRole: 'domestique',
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    distance: 2010,
    speed: 11.5,
    laneOffset: 0.0,
  });

  const riders = [leader, protCloser, protFurthest, rivalPacer];
  const groups = partitionPelotonGroups(riders);

  const tactical = calculateTacticalWattage(leader, 'draft', riders, groups);
  assert.ok(
    tactical.calculatedWatts <= Math.round(leader.criticalPower * 0.98),
    `Steady move-up must stay <= 98% CP to avoid burning W' (got ${tactical.calculatedWatts}W)`
  );
  assert.ok(
    tactical.calculatedWatts >= Math.round(leader.criticalPower * 0.50),
    `Steady move-up should actively close onto protector ahead (got ${tactical.calculatedWatts}W)`
  );

  updateTacticalLanes(riders, groups);
  assert.ok(
    (leader.pacelineLaneTarget ?? 0) < 0,
    `Leader lane target should steer toward furthest protector's negative lane -0.35 (got ${leader.pacelineLaneTarget})`
  );
});

test('Leader holds pack draft when all protecting domestiques are behind', () => {
  const leader = makeTestRider({
    id: 'leader',
    bib: 1,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    criticalPower: 360,
    distance: 2007.2,
    speed: 11.5,
    power: 240,
    laneOffset: 0.0,
    draftBenefit: 0.55,
  });
  const protBehind = makeTestRider({
    id: 'prot-behind',
    bib: 11,
    team: 'Team Alpha',
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    targetRole: 'draft',
    distance: 2003,
    speed: 11.7,
    laneOffset: -0.35,
  });
  const rivalPacer = makeTestRider({
    id: 'rival-pacer',
    bib: 21,
    team: 'Team Beta',
    raceMode: 'team',
    teamRole: 'domestique',
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    distance: 2010,
    speed: 11.5,
    laneOffset: 0.0,
  });

  const riders = [leader, protBehind, rivalPacer];
  const groups = partitionPelotonGroups(riders);

  const tactical = calculateTacticalWattage(leader, 'draft', riders, groups);
  assert.ok(
    tactical.calculatedWatts >= 140 && tactical.calculatedWatts <= Math.round(leader.criticalPower * 0.98),
    `Leader with protector behind should hold normal pack draft on pacer ahead (got ${tactical.calculatedWatts}W)`
  );

  updateTacticalLanes(riders, groups);
  assert.ok(
    Math.abs(leader.pacelineLaneTarget ?? 0) < 0.2,
    `Leader should hold pack lane rather than pulling back toward protector behind (got ${leader.pacelineLaneTarget})`
  );
});


