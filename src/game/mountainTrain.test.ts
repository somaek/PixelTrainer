import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, PelotonGroup, RiderState } from './types.ts';
import {
  commandPlayerDisbandSprintTrain,
  commandPlayerFormSprintTrain,
  commandPlayerFullGasSprintTrain,
  computeDrillItWatts,
  computeRiderClimbScore,
  createSprintTrainCoordinatorState,
  evaluateMountainTrainHipSurge,
  evaluateMountainTrainRivalThreat,
  evaluateSprintTrainAiDirective,
  evaluateTrainLookBackCheck,
  getPlayerSprintTrainHudStatus,
  resolveMountainTrainLineup,
  updateSprintTrains,
} from './sprintTrain.ts';
import { updateAiRiderDecisions } from './ai.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

const MOUNTAIN_ROUTE: CourseRoute = {
  id: 'phase2-mountain-test',
  name: 'Col du Phase 2',
  description: '40km mountain stage with long 7.5% climb',
  totalDistanceKm: 40,
  totalAscentMeters: 1600,
  maxGradient: 0.095,
  sectors: [
    {
      id: 'valley',
      name: 'Valley Approach',
      startKm: 0,
      endKm: 10,
      description: 'Flat valley',
      avgGradient: 0.005,
      maxGradient: 0.015,
      roadType: 'tarmac',
    },
    {
      id: 'col-main',
      name: 'Col Principal',
      startKm: 10,
      endKm: 40,
      category: 'hc',
      description: 'Sustained alpine climb',
      avgGradient: 0.075,
      maxGradient: 0.095,
      roadType: 'tarmac',
    },
  ],
};

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  const cp = overrides.criticalPower ?? 370;
  const wMax = overrides.wPrimeMax ?? 20000;
  return {
    name: overrides.name ?? overrides.id,
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: overrides.archetype ?? 'climber',
    phenotype: overrides.phenotype ?? 'Climber',
    team: overrides.team ?? 'Team Alpine',
    isUserTeam: overrides.isUserTeam ?? true,
    teamRole: overrides.teamRole ?? 'domestique',
    raceMode: overrides.raceMode ?? 'team',
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    helmetColor: '#111827',
    skinTone: '#f1c27d',
    weightKg: overrides.weightKg ?? 65,
    bikeWeightKg: 7.2,
    criticalPower: cp,
    wPrimeMax: wMax,
    wPrimeBal: overrides.wPrimeBal ?? wMax,
    cdaBase: overrides.cdaBase ?? 0.285,
    maxSprintPower: overrides.maxSprintPower ?? 1050,
    rating: overrides.rating ?? 82,
    distance: overrides.distance ?? 12000, // 28km to go (well outside 10km sprint gate)
    speed: overrides.speed ?? 5.8,
    power: overrides.power ?? cp * 0.92,
    cadence: 86,
    glycogenPercent: 90,
    heartRate: 162,
    posture: overrides.posture ?? 'hoods',
    controlMode: overrides.isPlayer ? 'manual' : 'tactical',
    targetRole: overrides.targetRole ?? 'draft',
    targetPower: overrides.targetPower ?? cp * 0.92,
    draftBenefit: overrides.draftBenefit ?? 0.2,
    currentGradient: overrides.currentGradient ?? 0.075,
    isBonked: overrides.isBonked ?? false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 1.0,
    gelsRemaining: 2,
    gelCooldown: 0,
    harmony: 80,
    pedalAngle: 0,
    lane3dM: overrides.lane3dM ?? 0,
    statusEmoji: null,
    statusEmojiTimer: 0,
    recentSpeech: null,
    recentSpeechTimer: 0,
    ...overrides,
  };
}

function makeGroup(id: string, riders: RiderState[]): PelotonGroup {
  const lead = Math.max(...riders.map((r) => r.distance));
  const avgSpeed = riders.reduce((s, r) => s + r.speed, 0) / Math.max(1, riders.length);
  return {
    id,
    name: id,
    riderIds: riders.map((r) => r.id),
    leadDistance: lead,
    avgSpeed,
    leaderId: riders[0].id,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
  };
}

test('Mountain Train unlocks anywhere on course, anchors on player (ignoring Protected Sprinter), caps at 4 helpers + leader, includes protect-leader, and orders ascending by ClimbScore', () => {
  const player = makeRider({
    id: 'player-gc',
    name: 'GC Leader',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 410,
    weightKg: 62,
    rating: 94,
    distance: 12000, // 28 km to go
  });
  const sprinter = makeRider({
    id: 'team-sprinter',
    name: 'Flat Sprinter',
    bib: 2,
    teamRole: 'secondary-leader',
    isProtectedSprinter: true, // MUST be ignored by Mountain Train
    criticalPower: 360,
    weightKg: 76, // 4.74 W/kg -> weakest climber
    rating: 84,
    maxSprintPower: 1550,
    distance: 12002,
  });
  const domRouleur = makeRider({
    id: 'dom-rouleur',
    bib: 3,
    criticalPower: 380,
    weightKg: 67, // 5.67 W/kg (85.8% of leader)
    rating: 78,
    distance: 12004,
  });
  const domMid = makeRider({
    id: 'dom-mid',
    bib: 4,
    criticalPower: 385,
    weightKg: 66, // 5.83 W/kg (88.2% of leader)
    rating: 82,
    distance: 12006,
  });
  const domProtector = makeRider({
    id: 'dom-protector',
    bib: 5,
    stageJob: 'protect-leader', // MUST be recruited into active Mountain Train
    criticalPower: 385,
    weightKg: 64, // 6.02 W/kg
    rating: 85,
    distance: 12002.4,
  });
  const domSuperClimber = makeRider({
    id: 'dom-super-climber',
    bib: 6,
    criticalPower: 405,
    weightKg: 62, // 6.53 W/kg -> strongest climber (slot N-1 right ahead of leader)
    rating: 90,
    distance: 12001.5,
  });
  const rival = makeRider({
    id: 'rival-1',
    team: 'Team Rival',
    isUserTeam: false,
    bib: 21,
    distance: 12003,
  });

  const allRiders = [
    player,
    sprinter,
    domRouleur,
    domMid,
    domProtector,
    domSuperClimber,
    rival,
  ];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  // At 28 km to go: Sprint HUD stays locked, Mountain HUD unlocks immediately
  const sprintHud = getPlayerSprintTrainHudStatus(coordinator, allRiders, totalDistM, 'sprint');
  const mtnHud = getPlayerSprintTrainHudStatus(coordinator, allRiders, totalDistM, 'mountain');
  assert.equal(sprintHud.unlocked, false);
  assert.equal(mtnHud.unlocked, true);
  assert.equal(mtnHud.trainMode, 'mountain');

  // Sprint command fails outside 10km, Mountain command succeeds at 28km to go
  const sprintAttempt = commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'sprint');
  assert.equal(sprintAttempt.ok, false);

  const mtnAttempt = commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain');
  assert.equal(mtnAttempt.ok, true);
  assert.equal(mtnAttempt.trainMode, 'mountain');
  assert.equal(mtnAttempt.trainDepth, 5); // 4 helpers + 1 leader cap (drops weakest 5th candidate, the flat sprinter)

  const train = coordinator.activeTrains['Team Alpine'];
  assert.ok(train);
  assert.equal(train.trainMode, 'mountain');
  assert.equal(train.protectedSprinterId, player.id); // Anchors on player, NOT sprinter
  assert.equal(train.riderIds[train.riderIds.length - 1], player.id);
  assert.equal(train.riderIds.includes(domProtector.id), true);
  assert.equal(train.riderIds.includes(sprinter.id), false); // 5th weakest climber excluded by 4-helper cap

  // Verify strict ascending ClimbScore ordering for slots 0..3 (weakest -> strongest pure climber)
  const helperIds = train.riderIds.slice(0, -1);
  assert.deepEqual(helperIds, [domRouleur.id, domMid.id, domProtector.id, domSuperClimber.id]);
  for (let i = 1; i < helperIds.length; i++) {
    const prev = allRiders.find((r) => r.id === helperIds[i - 1])!;
    const curr = allRiders.find((r) => r.id === helperIds[i])!;
    assert.ok(computeRiderClimbScore(prev) < computeRiderClimbScore(curr));
  }

  // Direct resolveMountainTrainLineup check
  const direct = resolveMountainTrainLineup('Team Alpine', allRiders.filter((r) => r.isUserTeam), player, 12006);
  assert.ok(direct);
  assert.equal(direct.orderedRiders.length, 5);
  assert.equal(direct.orderedRiders[4].id, player.id);
});

test('[5] MTN TRAIN immediately drives 95-102% CP selection tempo and cleanly rotates helpers around 20-25% W\'', () => {
  const helper0 = makeRider({
    id: 'h0',
    bib: 2,
    criticalPower: 380,
    weightKg: 66, // 5.76 W/kg (87.1% of leader)
    rating: 78,
    distance: 15004.3,
    speed: 5.6,
    currentGradient: 0.08,
    wPrimeBal: 12000,
    wPrimeMax: 20000,
  });
  const helper1 = makeRider({
    id: 'h1',
    bib: 3,
    criticalPower: 390,
    weightKg: 63,
    rating: 88,
    distance: 15002.15,
    speed: 5.6,
    currentGradient: 0.08,
    wPrimeBal: 18000,
    wPrimeMax: 20000,
  });
  const player = makeRider({
    id: 'player',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 410,
    weightKg: 62,
    rating: 94,
    distance: 15000.0,
    speed: 5.6,
    currentGradient: 0.08,
  });
  const rival = makeRider({
    id: 'rival',
    team: 'Rival',
    isUserTeam: false,
    bib: 20,
    distance: 15001,
    speed: 5.5,
  });

  const allRiders = [helper0, helper1, player, rival];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  const res = commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain');
  assert.equal(res.ok, true);
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 100);

  // Immediately rides hard selection tempo (95-102% CP) while still in ALIGNING (before [6] Drill It)
  const dir0 = evaluateSprintTrainAiDirective(helper0, allRiders, coordinator, totalDistM);
  assert.ok(dir0);
  assert.equal(dir0.role, 'pull');
  const ratio0 = dir0.targetPower / helper0.criticalPower;
  assert.ok(
    ratio0 >= TEAM_TACTICS_CONFIG.mountainTrain.tempoPowerRange[0] - 0.005 &&
      ratio0 <= TEAM_TACTICS_CONFIG.mountainTrain.tempoPowerRange[1] + 0.005,
    `Expected Mountain Train ALIGNING tempo in [0.95..1.02] CP, got ${ratio0.toFixed(3)}`
  );

  // Deplete slot 0 to 21% W' (inside steadyRotateWPrimeRatio = 0.22) -> clean rotation peel-off to h1
  helper0.wPrimeBal = helper0.wPrimeMax * 0.21;
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 100.25);

  assert.equal(helper0.sprintTrainStatus, 'PEELING_OFF');
  assert.equal(helper0.pacelinePhase, 'rotating-off');
  const train = coordinator.activeTrains['Team Alpine'];
  assert.ok(train);
  assert.deepEqual(train.riderIds, [helper1.id, player.id]);
  assert.equal(helper1.sprintTrainSlotIndex, 0);
});

test('[6] DRILL IT computes 115-130% CP burn-to-empty watts across steep vs steady climbs and bypasses 18% bonk-avoid governor down to 10% W\'', () => {
  // Steep climb (>= 7%) uses 60s horizon; steady climb (5%) uses 88s horizon
  const steepRider = makeRider({
    id: 'steep-h',
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 9000, // usable = 9000 - 1600 = 7400 J -> 60s = +123W (capped 1.30x), 88s = +84W (~1.22x)
    currentGradient: 0.08,
  });
  const steadyRider = makeRider({
    ...steepRider,
    id: 'steady-h',
    currentGradient: 0.05,
  });

  const steepDrill = computeDrillItWatts(steepRider, 15000);
  const steadyDrill = computeDrillItWatts(steadyRider, 15000);
  assert.equal(steepDrill.horizonSec, 60);
  assert.equal(steadyDrill.horizonSec, 88);
  assert.ok(steepDrill.targetPower > steadyDrill.targetPower);
  assert.ok(steepDrill.powerRatio >= 1.15 && steepDrill.powerRatio <= 1.301);
  assert.ok(steadyDrill.powerRatio >= 1.15 && steadyDrill.powerRatio <= 1.301);

  // Final 3km also forces steep 60s horizon even on a 5% slope
  const lateSteady = computeDrillItWatts(steadyRider, 2500);
  assert.equal(lateSteady.horizonSec, 60);

  // Verify AI bonk-avoidance governor (18% W') is bypassed down to 10% W' during [6] DRILL IT
  const helper0 = makeRider({
    id: 'drill-h0',
    bib: 2,
    criticalPower: 380,
    weightKg: 66,
    rating: 82,
    distance: 15002.15,
    speed: 5.8,
    currentGradient: 0.08,
    wPrimeMax: 20000,
    wPrimeBal: 2800, // 14% W' (below 18% governor, above 10% peel-off)
  });
  const player = makeRider({
    id: 'drill-player',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 410,
    weightKg: 62,
    rating: 94,
    distance: 15000,
    speed: 5.8,
    currentGradient: 0.08,
  });
  const rival = makeRider({
    id: 'drill-rival',
    team: 'Rival',
    isUserTeam: false,
    bib: 25,
    distance: 15000.5,
    speed: 5.8,
  });
  const allRiders = [helper0, player, rival];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  assert.equal(commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain').ok, true);
  assert.equal(commandPlayerFullGasSprintTrain(coordinator, allRiders, totalDistM).ok, true);
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.2, 200);

  const aiDecision = updateAiRiderDecisions(
    helper0,
    allRiders,
    groups,
    0.2,
    undefined,
    undefined,
    undefined,
    1.0,
    false,
    coordinator
  );
  // Must NOT be throttled down to 0.90 * CP (342W); must stay >= 1.15 * CP (437W)
  assert.equal(aiDecision.role, 'pull');
  assert.ok(
    aiDecision.targetPower >= helper0.criticalPower * 1.14,
    `Expected Drill It puller at 14% W' to bypass 18% governor (>= 433W), got ${aiDecision.targetPower}W`
  );

  // Drop W' to 9.5% -> triggers instant PEELING_OFF and clean auto-disband (only leader remains)
  helper0.wPrimeBal = helper0.wPrimeMax * 0.095;
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.2, 200.2);
  assert.equal(helper0.sprintTrainStatus, 'PEELING_OFF');
  assert.equal(helper0.pacelinePhase, 'rotating-off');
  assert.equal(coordinator.activeTrains['Team Alpine'], undefined);
  assert.equal(player.sprintTrainStatus, 'IDLE');
});

test('Multi-rider hip-surge triggers when player surges past immediate wheel ahead (slot N-1) for >= 0.40s, not on brief micro-surge', () => {
  // 4-rider Mountain Train: [h0, h1, h2 (slot N-1), player (slot 3)]
  const h0 = makeRider({ id: 'h0', bib: 2, criticalPower: 375, weightKg: 67, rating: 78, distance: 16006.45, speed: 5.9 });
  const h1 = makeRider({ id: 'h1', bib: 3, criticalPower: 385, weightKg: 66, rating: 82, distance: 16004.30, speed: 5.9 });
  const h2 = makeRider({ id: 'h2', bib: 4, criticalPower: 395, weightKg: 63, rating: 88, distance: 16002.15, speed: 5.9 });
  const player = makeRider({
    id: 'player',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 400,
    weightKg: 62,
    rating: 94,
    distance: 16000.0,
    speed: 5.9,
    power: 380,
  });
  const rival = makeRider({ id: 'rival', team: 'Rival', isUserTeam: false, bib: 30, distance: 16001, speed: 5.8 });

  const allRiders = [h0, h1, h2, player, rival];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  assert.equal(commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain').ok, true);
  assert.equal(commandPlayerFullGasSprintTrain(coordinator, allRiders, totalDistM).ok, true);
  const train = coordinator.activeTrains['Team Alpine'];
  assert.deepEqual(train.riderIds, [h0.id, h1.id, h2.id, player.id]);

  // Player jumps from 4th wheel, surging 0.85m past slot N-1 (h2) while still well behind slot 0 (h0)!
  player.distance = h2.distance + 0.85; // gapToImmediateAheadM = -0.85 <= -0.60, still 3.45m behind h0
  player.power = player.criticalPower * 1.35; // >= 1.25x CP
  player.speed = h2.speed + 0.80;

  // Brief 0.20s micro-surge does NOT trigger premature release
  const brief = evaluateMountainTrainHipSurge(train, new Map(allRiders.map((r) => [r.id, r])), 0.20);
  assert.equal(brief.triggered, false);
  assert.ok(coordinator.activeTrains['Team Alpine']);

  // Another 0.25s (total 0.45s >= 0.40s) inside updateSprintTrains immediately releases the whole train
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 250);
  assert.equal(coordinator.activeTrains['Team Alpine'], undefined);
  assert.equal(h0.sprintTrainStatus, 'PEELING_OFF');
  assert.equal(h2.sprintTrainStatus, 'PEELING_OFF');
  assert.equal(h1.sprintTrainStatus, 'IDLE');
  assert.equal(player.sprintTrainStatus, 'IDLE');
  assert.equal(coordinator.playerFormCommandActive, false);
});

test('Mountain Train smooth climb look-back throttles slot-0 Drill It power down toward 1.00-1.05x CP across 2.2m..5.0m and resumes <= 1.3m', () => {
  const h0 = makeRider({
    id: 'lb-h0',
    bib: 2,
    criticalPower: 380,
    weightKg: 66,
    rating: 83,
    distance: 15002.15,
    speed: 6.0,
    currentGradient: 0.08,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
  });
  const player = makeRider({
    id: 'lb-player',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 400,
    weightKg: 62,
    rating: 94,
    distance: 15000.0,
    speed: 6.0,
    currentGradient: 0.08,
  });
  const allRiders = [h0, player];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  assert.equal(commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain').ok, true);
  assert.equal(commandPlayerFullGasSprintTrain(coordinator, allRiders, totalDistM).ok, true);
  const train = coordinator.activeTrains['Team Alpine'];
  const map = new Map(allRiders.map((r) => [r.id, r]));

  // Tight wheel (wheel gap ~0.40m) -> full Drill It watts (1.30x CP)
  const fullDir = evaluateSprintTrainAiDirective(h0, allRiders, coordinator, totalDistM)!;
  assert.ok(fullDir.targetPower >= h0.criticalPower * 1.25);

  // Open 3.6m wheel gap (midpoint of 2.2..5.0m) -> partial smooth throttle
  player.distance = h0.distance - (1.75 + 3.6);
  const midCheck = evaluateTrainLookBackCheck(train, map);
  assert.equal(midCheck.lookBackWaiting, true);
  assert.ok(midCheck.lookBackThrottleFactor > 0.3 && midCheck.lookBackThrottleFactor < 0.9);
  const midDir = evaluateSprintTrainAiDirective(h0, allRiders, coordinator, totalDistM)!;
  assert.ok(midDir.targetPower < fullDir.targetPower);
  assert.ok(midDir.targetPower > h0.criticalPower * 1.03);

  // Open 5.2m wheel gap (>= 5.0m) -> full smooth throttle to 1.00-1.05x CP (never drops leader)
  player.distance = h0.distance - (1.75 + 5.2);
  const maxCheck = evaluateTrainLookBackCheck(train, map);
  assert.equal(maxCheck.lookBackThrottleFactor, 1.0);
  const maxThrottleDir = evaluateSprintTrainAiDirective(h0, allRiders, coordinator, totalDistM)!;
  const maxThrottleRatio = maxThrottleDir.targetPower / h0.criticalPower;
  assert.ok(
    maxThrottleRatio >= 1.00 && maxThrottleRatio <= 1.05,
    `Expected full look-back throttle in [1.00..1.05] CP, got ${maxThrottleRatio.toFixed(3)}`
  );

  // Close back to 1.1m (<= 1.3m resume threshold) -> resumes full Drill It power cleanly
  player.distance = h0.distance - (1.75 + 1.1);
  const resumeCheck = evaluateTrainLookBackCheck(train, map);
  assert.equal(resumeCheck.lookBackWaiting, false);
  assert.equal(resumeCheck.lookBackThrottleFactor, 0);
  const resumedDir = evaluateSprintTrainAiDirective(h0, allRiders, coordinator, totalDistM)!;
  assert.equal(resumedDir.targetPower, fullDir.targetPower);
});

test('3D Mountain Train gives human anchor hasTrailingTrainTeammate no-cut-in protection & smooth lateral mirroring, and disband cleanly restores nose-holding with Coupled Lateral Drift Guard', () => {
  const h0 = makeRider({
    id: 'p3d-h0',
    bib: 2,
    criticalPower: 380,
    weightKg: 66, // 5.76 W/kg (87.1% of leader)
    rating: 80,
    distance: 14004.3,
    speed: 6.0,
    lane3dM: -1.8,
  });
  const h1 = makeRider({
    id: 'p3d-h1',
    bib: 3,
    stageJob: 'protect-leader',
    criticalPower: 395,
    weightKg: 63,
    rating: 88,
    distance: 14002.15,
    speed: 6.0,
    lane3dM: -1.8,
  });
  const player = makeRider({
    id: 'p3d-player',
    bib: 1,
    isPlayer: true,
    teamRole: 'leader',
    criticalPower: 410,
    weightKg: 62,
    rating: 94,
    distance: 14000.0,
    speed: 6.0,
    lane3dM: -0.3,
  });
  const rival = makeRider({
    id: 'p3d-rival',
    team: 'Rival',
    isUserTeam: false,
    bib: 40,
    distance: 14000.4,
    speed: 6.0,
    lane3dM: -1.4,
  });

  const allRiders = [h0, h1, player, rival];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  assert.equal(commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain').ok, true);
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.1, 300);

  // Verify player follows slot N-1 (h1) with filterSide === 0
  assert.equal(player.followTargetId, h1.id);
  assert.equal(player.sprintTrainFilterSide, 0);

  // Step 3D PackPositioning3D and verify hasTrailingTrainTeammate + smooth mirroring toward h1
  const spline = new CourseSpline3D(MOUNTAIN_ROUTE);
  const pack3d = new PackPositioning3D();
  for (let i = 0; i < 20; i++) {
    pack3d.update(allRiders, spline, 0.05, totalDistM, false, undefined, player.id, null, null, 0, MOUNTAIN_ROUTE);
  }
  const h1Spatial = pack3d.getRiderSpatialState(h1.id);
  const playerSpatial = pack3d.getRiderSpatialState(player.id);
  assert.ok(h1Spatial && playerSpatial);
  assert.equal(h1Spatial.hasTrailingTrainTeammate, true);
  assert.ok(
    Math.abs(playerSpatial.laneM - h1Spatial.laneM) < 0.65,
    `Expected player (${playerSpatial.laneM.toFixed(2)}m) to mirror slot N-1 (${h1Spatial.laneM.toFixed(2)}m) smoothly`
  );

  // Disband Mountain Train -> h1 (protect-leader) cleanly clears train fields and resumes nose-holding
  const disband = commandPlayerDisbandSprintTrain(coordinator, allRiders);
  assert.equal(disband.ok, true);
  assert.equal(h1.sprintTrainStatus, 'IDLE');
  assert.equal(h1.sprintTrainMode, null);

  // Coupled Lateral Drift Guard check: when player is tethered to seated protector h1 and slightly bumped right,
  // protector anchors gently toward the pack's optimal center line rather than echoing player's bumped lane 1:1
  player.tetheredTeammateId = h1.id;
  player.lane3dM = 1.32;
  player.pacelineLaneTargetM = 1.32;
  h1.lane3dM = 1.21;
  h1.distance = player.distance + 2.35;
  // Place surrounding pack riders near center (0.0m)
  const packMates = [
    makeRider({ id: 'pm-1', team: 'OtherA', isUserTeam: false, bib: 51, distance: h1.distance + 2.0, lane3dM: 0.0, speed: 6.0 }),
    makeRider({ id: 'pm-2', team: 'OtherB', isUserTeam: false, bib: 52, distance: h1.distance + 4.0, lane3dM: -0.11, speed: 6.0 }),
  ];
  const driftRiders = [h1, player, ...packMates];
  const driftGroups = [makeGroup('g1', driftRiders)];

  updateAiRiderDecisions(
    h1,
    driftRiders,
    driftGroups,
    0.2,
    'sit-in',
    undefined,
    undefined,
    1.0,
    true
  );
  assert.equal(h1.isHoldingLeaderNose, true);
  assert.ok(
    (h1.pacelineLaneTargetM ?? 2.2) < 0.78,
    `Expected Coupled Lateral Drift Guard to pull seated tethered protector back toward pack line (< 0.78m), got ${h1.pacelineLaneTargetM}`
  );
});

test('Rival AI Mountain Train filters out sprinters & weak climbers, while leaving manual player trains unfiltered', () => {
  const starLeader = makeRider({
    id: 'ai-star',
    team: 'Team Summit',
    isUserTeam: false,
    teamRole: 'leader',
    gcRank: 1,
    criticalPower: 420,
    weightKg: 62, // 6.77 W/kg
    rating: 93,
    distance: 15000,
    speed: 6.2,
  });
  const teamSprinter = makeRider({
    id: 'ai-sprinter',
    team: 'Team Summit',
    isUserTeam: false,
    archetype: 'sprinter',
    phenotype: 'Sprinter',
    maxSprintPower: 1520,
    criticalPower: 380,
    weightKg: 76, // 5.00 W/kg (~74% of leader -> MUST be filtered out for AI sprinter cap 85%)
    rating: 86,
    distance: 15004,
    speed: 5.7,
  });
  const weakHelper = makeRider({
    id: 'ai-weak',
    team: 'Team Summit',
    isUserTeam: false,
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    criticalPower: 340,
    weightKg: 78, // 4.36 W/kg (~64% of leader -> MUST be filtered out below 70%)
    rating: 75,
    distance: 15003,
    speed: 5.4,
  });
  const dom1 = makeRider({
    id: 'ai-dom1',
    team: 'Team Summit',
    isUserTeam: false,
    archetype: 'climber',
    phenotype: 'Climber',
    criticalPower: 385,
    weightKg: 66, // 5.83 W/kg (~86.1%)
    rating: 82,
    distance: 15002.2,
    speed: 6.2,
  });
  const dom2 = makeRider({
    id: 'ai-dom2',
    team: 'Team Summit',
    isUserTeam: false,
    archetype: 'climber',
    phenotype: 'Climber',
    criticalPower: 400,
    weightKg: 63, // 6.35 W/kg (~94%)
    rating: 87,
    distance: 15001.1,
    speed: 6.2,
  });
  const player = makeRider({
    id: 'p-obs',
    team: 'Team User',
    isPlayer: true,
    isUserTeam: true,
    distance: 14998,
    speed: 6.0,
  });

  const squad = [starLeader, teamSprinter, weakHelper, dom1, dom2];
  // AI lineup with enforceClimbPaceFloor excludes BOTH the sprinter and weak helper
  const aiLineup = resolveMountainTrainLineup('Team Summit', squad, starLeader, 15004, {
    enforceClimbPaceFloor: true,
  });
  assert.ok(aiLineup);
  assert.deepEqual(
    aiLineup.orderedRiders.map((r) => r.id),
    [dom1.id, dom2.id, starLeader.id]
  );

  // Default Mountain Train lineup uniformly enforces the 85% leader W/kg floor
  const defaultLineup = resolveMountainTrainLineup('Team Summit', squad, starLeader, 15004);
  assert.ok(defaultLineup);
  assert.deepEqual(
    defaultLineup.orderedRiders.map((r) => r.id),
    [dom1.id, dom2.id, starLeader.id]
  );
  assert.equal(defaultLineup.orderedRiders.includes(teamSprinter), false);
  assert.equal(defaultLineup.orderedRiders.includes(weakHelper), false);

  // End-to-end auto-trigger check inside updateSprintTrains
  const allRiders = [...squad, player];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 300);

  const aiTrain = coordinator.activeTrains['Team Summit'];
  assert.ok(aiTrain);
  assert.deepEqual(aiTrain.riderIds, [dom1.id, dom2.id, starLeader.id]);
});

test('Rival AI Mountain Train drills on 12-15m rival gap, peels slow puller, abandons on sustained >= 20m gap with cooldown, and detaches lagging surfers', () => {
  const starLeader = makeRider({
    id: 'star-ai',
    team: 'Team Peak',
    isUserTeam: false,
    teamRole: 'leader',
    gcRank: 2,
    criticalPower: 420,
    weightKg: 62, // 6.77 W/kg
    rating: 92,
    distance: 14000, // 26 km to finish (well outside 3.5 km distance trigger)
    speed: 6.0,
    currentGradient: 0.08,
  });
  const domMid = makeRider({
    id: 'dom-mid',
    team: 'Team Peak',
    isUserTeam: false,
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    criticalPower: 388,
    weightKg: 67, // 5.79 W/kg (85.5% of leader -> passes 85% filter, slower than rival!)
    rating: 82,
    distance: 14004.3,
    speed: 5.5, // 0.9 m/s slower than rival!
    currentGradient: 0.08,
  });
  const domStrong = makeRider({
    id: 'dom-strong',
    team: 'Team Peak',
    isUserTeam: false,
    archetype: 'climber',
    phenotype: 'Climber',
    criticalPower: 405,
    weightKg: 62, // 6.53 W/kg (96.5% of leader)
    rating: 89,
    distance: 14002.15,
    speed: 6.2,
    currentGradient: 0.08,
  });
  const climbingRival = makeRider({
    id: 'gc-rival',
    team: 'Team Condor',
    isUserTeam: false,
    teamRole: 'leader',
    archetype: 'climber',
    phenotype: 'Climber',
    gcRank: 1,
    criticalPower: 425,
    weightKg: 61,
    rating: 94,
    distance: 14014, // 14m ahead -> triggers DRILL IT & slow-puller check!
    speed: 6.4,
    targetRole: 'attack',
    currentGradient: 0.08,
  });
  const surferClimber = makeRider({
    id: 'surf-climber',
    team: 'Team Solo',
    isUserTeam: false,
    teamRole: 'leader',
    archetype: 'climber',
    phenotype: 'Climber',
    gcRank: 3,
    criticalPower: 410,
    weightKg: 62,
    rating: 90,
    distance: 13998.0,
    speed: 6.0,
    currentGradient: 0.08,
  });

  const allRiders = [starLeader, domMid, domStrong, climbingRival, surferClimber];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();

  // Verify threat scanner picks up the 14m dangerous climbing rival
  const threat = evaluateMountainTrainRivalThreat(starLeader, allRiders);
  assert.equal(threat.isDangerous, true);
  assert.equal(threat.rivalId, climbingRival.id);
  assert.equal(Math.round(threat.gapM), 14);

  // Tick 1: AI mountain train forms and immediately escalates to PULLING (DRILL IT) due to 14m gap
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 400);
  const train = coordinator.activeTrains['Team Peak'];
  assert.ok(train);
  assert.equal(train.phase, 'PULLING', 'AI Mountain Train should immediately escalate to DRILL IT on a 14m rival gap');

  // Unattached climbing rival must NOT latch onto a mountain train that is already 14m behind a climbing rival
  assert.equal(
    surferClimber.sprintTrainStatus === 'WHEEL_SURFING',
    false,
    'Climbing rival should not wheel-surf a lagging mountain train'
  );

  // Hold 1.0s with domMid bottlenecking pace -> domMid peels off wide, promoting domStrong to slot 0
  for (let i = 0; i < 4; i++) {
    updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.3, 400.3 + i * 0.3);
  }
  assert.equal(domMid.sprintTrainStatus, 'PEELING_OFF', 'Slow slot-0 puller should peel off under rival pressure');
  assert.deepEqual(coordinator.activeTrains['Team Peak']?.riderIds, [domStrong.id, starLeader.id]);

  // Now rival pushes 24m ahead while pulling away -> sustained >= 1.2s abandons train with cooldown
  climbingRival.distance = starLeader.distance + 24;
  climbingRival.speed = 6.8;
  starLeader.speed = 6.0;
  for (let i = 0; i < 5; i++) {
    updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.3, 402 + i * 0.3);
  }
  assert.equal(
    coordinator.activeTrains['Team Peak'],
    undefined,
    'AI Mountain Train should abandon after sustained >= 20m losing-ground rival gap'
  );
  assert.equal(starLeader.sprintTrainStatus, 'IDLE');
  assert.equal(
    starLeader.roleCooldown ?? 0,
    0,
    'Abandoned AI star climber must have zero recovery cooldown so they can chase immediately'
  );
  assert.ok(
    (coordinator.aiMountainTrainCooldownUntilSec?.['Team Peak'] ?? 0) > 403,
    'Abandoned AI team must receive a re-form cooldown'
  );

  // Next tick inside cooldown window: does NOT immediately re-form the train even if rival closes back to 10m
  climbingRival.distance = starLeader.distance + 10;
  updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.25, 405);
  assert.equal(coordinator.activeTrains['Team Peak'], undefined);
});

test('Player-controlled Mountain Train ignores AI rival-gap Drill It escalation and abandon triggers', () => {
  const player = makeRider({
    id: 'p-manual',
    bib: 1,
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'leader',
    criticalPower: 410,
    weightKg: 62,
    distance: 15000,
    speed: 5.8,
    currentGradient: 0.08,
  });
  const helper = makeRider({
    id: 'p-helper',
    bib: 2,
    isUserTeam: true,
    archetype: 'all-rounder',
    phenotype: 'All-Rounder',
    criticalPower: 380,
    weightKg: 66, // 5.76 W/kg (87.1% of leader)
    distance: 15002.15,
    speed: 5.2,
    currentGradient: 0.08,
  });
  const rival = makeRider({
    id: 'gc-flyer',
    team: 'Rival',
    isUserTeam: false,
    teamRole: 'leader',
    archetype: 'climber',
    gcRank: 1,
    distance: 15028, // 28m ahead and pulling away
    speed: 6.7,
    targetRole: 'attack',
    currentGradient: 0.08,
  });

  const allRiders = [player, helper, rival];
  const groups = [makeGroup('g1', allRiders)];
  const coordinator = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  assert.equal(commandPlayerFormSprintTrain(coordinator, allRiders, groups, totalDistM, 'mountain').ok, true);
  for (let i = 0; i < 8; i++) {
    updateSprintTrains(coordinator, allRiders, groups, MOUNTAIN_ROUTE, 0.3, 500 + i * 0.3);
  }

  const playerTrain = coordinator.activeTrains['Team Alpine'];
  assert.ok(playerTrain, 'Player-commanded mountain train must never auto-abandon due to rival gaps');
  assert.equal(playerTrain.phase, 'ALIGNING', 'Player-commanded mountain train must stay in ALIGNING until player triggers [6]');
  assert.equal(helper.sprintTrainStatus, 'IN_TRAIN', 'Player-commanded helper must not auto-peel due to AI slow-puller logic');
});

test('Player domestique NEVER anchors Mountain or Sprint Train and uniform 85% W/kg floor excludes sub-85% domestiques', () => {
  const leader = makeRider({
    id: 'team-leader',
    name: 'GC Captain',
    bib: 1,
    isPlayer: false,
    isUserTeam: true,
    teamRole: 'leader',
    criticalPower: 420,
    weightKg: 62, // 6.77 W/kg
    maxSprintPower: 1550,
    isProtectedSprinter: true,
    distance: 15000,
    speed: 6.0,
    currentGradient: 0.08,
  });
  const strongHelper = makeRider({
    id: 'dom-strong',
    name: 'Mountain Dom',
    bib: 2,
    isPlayer: false,
    isUserTeam: true,
    teamRole: 'domestique',
    criticalPower: 395,
    weightKg: 64, // 6.17 W/kg (91% of leader)
    distance: 15002,
    speed: 6.0,
    currentGradient: 0.08,
  });
  const weakPlayerDom = makeRider({
    id: 'player-dom-weak',
    name: 'Player Rouleur',
    bib: 3,
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'domestique',
    criticalPower: 370,
    weightKg: 72, // 5.14 W/kg (75.9% of leader -> MUST be excluded from Mountain Train!)
    distance: 15004,
    speed: 6.0,
    currentGradient: 0.08,
  });
  const rival = makeRider({
    id: 'rival-1',
    team: 'Team Rival',
    isUserTeam: false,
    bib: 21,
    distance: 15003,
    speed: 6.0,
    currentGradient: 0.08,
  });

  // 1. Mountain Train with sub-85% player domestique: anchors on team-leader, excludes weakPlayerDom, autonomous lifecycle
  const riders1 = [leader, strongHelper, weakPlayerDom, rival];
  const groups1 = [makeGroup('g1', riders1)];
  const coord1 = createSprintTrainCoordinatorState();
  const totalDistM = MOUNTAIN_ROUTE.totalDistanceKm * 1000;

  const mtnRes1 = commandPlayerFormSprintTrain(coord1, riders1, groups1, totalDistM, 'mountain');
  assert.equal(mtnRes1.ok, true);
  const train1 = coord1.activeTrains['Team Alpine'];
  assert.ok(train1);
  assert.equal(train1.protectedSprinterId, leader.id, 'Mountain Train must anchor on team leader, never player domestique');
  assert.equal(train1.isHumanLeaderControlled, false, 'Domestique-team train must run autonomous AI lifecycle');
  assert.deepEqual(train1.riderIds, [strongHelper.id, leader.id], 'Sub-85% W/kg player domestique must be excluded');

  // 2. Mountain Train with >=85% player domestique: included as helper ahead of leader, NEVER as anchor!
  const strongPlayerDom = makeRider({
    ...weakPlayerDom,
    id: 'player-dom-climber',
    criticalPower: 385,
    weightKg: 65, // 5.92 W/kg (87.4% of leader -> eligible!)
    sprintTrainStatus: 'IDLE',
  });
  leader.sprintTrainStatus = 'IDLE';
  strongHelper.sprintTrainStatus = 'IDLE';
  const riders2 = [leader, strongHelper, strongPlayerDom, rival];
  const groups2 = [makeGroup('g1', riders2)];
  const coord2 = createSprintTrainCoordinatorState();
  const mtnRes2 = commandPlayerFormSprintTrain(coord2, riders2, groups2, totalDistM, 'mountain');
  assert.equal(mtnRes2.ok, true);
  const train2 = coord2.activeTrains['Team Alpine'];
  assert.ok(train2);
  assert.equal(train2.protectedSprinterId, leader.id);
  assert.equal(train2.riderIds[train2.riderIds.length - 1], leader.id, 'Leader must remain last rider (anchor)');
  assert.equal(train2.riderIds.includes(strongPlayerDom.id), true, '87.4% W/kg player domestique is included as helper');
  assert.notEqual(train2.riderIds[train2.riderIds.length - 1], strongPlayerDom.id);

  // 3. Dropped helper (>8m behind anchor) on autonomous domestique train is pruned so team never stalls waiting
  strongPlayerDom.distance = leader.distance - 12;
  updateSprintTrains(coord2, riders2, groups2, MOUNTAIN_ROUTE, 0.25, 350);
  const updatedTrain2 = coord2.activeTrains['Team Alpine'];
  assert.ok(updatedTrain2);
  assert.equal(updatedTrain2.riderIds.includes(strongPlayerDom.id), false, 'Dropped player domestique (>8m behind anchor) must be pruned cleanly');
  assert.equal(strongPlayerDom.sprintTrainStatus, 'IDLE');

  // 4. Sprint Train with player domestique: anchors on team sprinter, never on player domestique
  const sLeader = makeRider({
    id: 'sprinter-leader',
    teamRole: 'leader',
    isPlayer: false,
    isUserTeam: true,
    maxSprintPower: 1620,
    distance: 36500,
    speed: 13.5,
  });
  const sPlayerDom = makeRider({
    id: 'player-sprint-dom',
    teamRole: 'domestique',
    isPlayer: true,
    isUserTeam: true,
    maxSprintPower: 1200,
    distance: 36503,
    speed: 13.5,
  });
  const sRival = makeRider({ id: 'srival', team: 'Rival', isUserTeam: false, distance: 36502, speed: 13.5 });
  const sRiders = [sLeader, sPlayerDom, sRival];
  const sGroups = [makeGroup('g1', sRiders)];
  const sCoord = createSprintTrainCoordinatorState();
  const sRes = commandPlayerFormSprintTrain(sCoord, sRiders, sGroups, 40000, 'sprint');
  assert.equal(sRes.ok, true);
  const sTrain = sCoord.activeTrains['Team Alpine'];
  assert.ok(sTrain);
  assert.equal(sTrain.protectedSprinterId, sLeader.id);
  assert.equal(sTrain.isHumanLeaderControlled, false);
  assert.deepEqual(sTrain.riderIds, [sPlayerDom.id, sLeader.id]);
});


