import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPRINT_TRAIN_ALIGN_MAX_CATCHUP_MPS,
  SPRINT_TRAIN_BANNER_LAUNCH_WPRIME_FLOOR,
  SPRINT_TRAIN_BANNER_PEEL_OFF_WPRIME_RATIO,
  SPRINT_TRAIN_CONNECT_CHAIN_GAP_M,
  SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO,
  SPRINT_TRAIN_FORM_SURGE_MIN_WPRIME_RATIO,
  SPRINT_TRAIN_MICRO_SURGE_MAX_CP_RATIO,
  SPRINT_TRAIN_MICRO_SURGE_MIN_CP_RATIO,
  SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO,
  applyPreRaceSprintTrainSelectionToSquad,
  commandPlayerDisbandSprintTrain,
  commandPlayerFormSprintTrain,
  commandPlayerFullGasSprintTrain,
  computeDistanceBudgetedPullWatts,
  createSprintTrainCoordinatorState,
  evaluateOutsideFilterSteering,
  evaluateSprintTrainAiDirective,
  evaluateTrainLookBackCheck,
  executeSprintTrainPeelOff,
  getConnectedSprintTrainRiderIds,
  getPlayerSprintTrainHudStatus,
  getSprintBannerRemainingPointsPlaces,
  getSprintTrainAutoTriggerDistanceMeters,
  getSprintTrainPullTriggerDistanceMeters,
  resolveActiveSprintTarget,
  resolveTeamSprintTrainLineup,
  updateSprintTrains,
} from './sprintTrain.ts';
import { BIKE_LENGTH } from './physics.ts';
import { CourseBanner, CourseRoute, PelotonGroup, RiderState, TrainAnchor } from './types.ts';

function makeRider(overrides: Partial<RiderState> = {}): RiderState {
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    isUserTeam: overrides.isUserTeam ?? false,
    archetype: overrides.archetype ?? 'rouleur',
    phenotype: overrides.phenotype ?? 'Rouleur',
    team: overrides.team ?? 'Team Alpha',
    jerseyColor: '#FFD700',
    accentColor: '#121824',
    helmetColor: '#FFFFFF',
    skinTone: '#F1C27D',
    weightKg: overrides.weightKg ?? 72,
    bikeWeightKg: 8.0,
    criticalPower: overrides.criticalPower ?? 390,
    wPrimeMax: overrides.wPrimeMax ?? 22000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    cdaBase: overrides.cdaBase ?? 0.275,
    maxSprintPower: overrides.maxSprintPower ?? 1300,
    rating: overrides.rating ?? 78,
    distance: overrides.distance ?? 46000,
    speed: overrides.speed ?? 14.5,
    power: 350,
    cadence: 95,
    glycogenPercent: 85,
    heartRate: 168,
    posture: 'drops',
    controlMode: 'tactical',
    targetRole: 'draft',
    targetPower: 350,
    draftBenefit: 0.4,
    currentGradient: 0,
    isBonked: false,
    bonkTimer: 0,
    pullTimer: 0,
    fatigueIndex: 0,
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

const FLAT_50KM_ROUTE: CourseRoute = {
  id: 'flat-sprint-50k',
  name: 'Flat Sprint 50k',
  description: 'Flat sprint stage',
  totalDistanceKm: 50,
  totalAscentMeters: 120,
  maxGradient: 0.01,
  theme: 'classic',
  sectors: [
    { id: 's1', name: 'Flat Run-In', description: 'Flat sprint run-in', startKm: 0, endKm: 50, avgGradient: 0.002, maxGradient: 0.01, roadType: 'tarmac' },
  ],
};

test('Train-length auto-trigger thresholds distinguish deep (4-5) vs short (2-3) trains and block 1-man trains', () => {
  assert.equal(getSprintTrainAutoTriggerDistanceMeters(5), 5000);
  assert.equal(getSprintTrainAutoTriggerDistanceMeters(4), 4500);
  assert.equal(getSprintTrainAutoTriggerDistanceMeters(3), 2500);
  assert.equal(getSprintTrainAutoTriggerDistanceMeters(2), 2000);
  assert.equal(getSprintTrainAutoTriggerDistanceMeters(1), 0);
  assert.ok(getSprintTrainPullTriggerDistanceMeters(4) < getSprintTrainAutoTriggerDistanceMeters(4));
  assert.ok(getSprintTrainPullTriggerDistanceMeters(3) < getSprintTrainAutoTriggerDistanceMeters(3));
});

test('Pre-race Protected Sprinter selection caps lineup at 3 riders and auto-orders front-to-back (rouleurs first, fastest pilot fish ahead of Protected Sprinter)', () => {
  const sprinter = makeRider({ id: 'spr', isUserTeam: true, isPlayer: true, maxSprintPower: 1650, criticalPower: 380 });
  const lo1 = makeRider({ id: 'lo1', isUserTeam: true, maxSprintPower: 1480, criticalPower: 400 });
  const lo2 = makeRider({ id: 'lo2', isUserTeam: true, maxSprintPower: 1320, criticalPower: 410 });
  const dom = makeRider({ id: 'dom', isUserTeam: true, maxSprintPower: 1050, criticalPower: 430 });

  applyPreRaceSprintTrainSelectionToSquad([sprinter, lo1, lo2, dom], 'spr');
  assert.equal(sprinter.isProtectedSprinter, true);

  const lineup = resolveTeamSprintTrainLineup('Team Alpha', [sprinter, lo1, lo2, dom], 46000, true);
  assert.ok(lineup);
  assert.equal(lineup.orderedRiders.length, 3, 'Sprint train capped at 3 riders total (2 helpers + sprinter)');
  assert.deepEqual(
    lineup.orderedRiders.map((r) => r.id),
    ['lo2', 'lo1', 'spr']
  );
});

test('Virtual lane allocation assigns distinct corridors to competing 3-rider trains without overlap', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const teamARiders = [
    makeRider({ id: 'a2', team: 'Team A', distance: 47700, maxSprintPower: 1250, criticalPower: 410, stageJob: 'lead-out', leadOutOrder: 2 }),
    makeRider({ id: 'a3', team: 'Team A', distance: 47698, maxSprintPower: 1450, criticalPower: 400, stageJob: 'lead-out', leadOutOrder: 1 }),
    makeRider({ id: 'a4', team: 'Team A', distance: 47696, maxSprintPower: 1700, criticalPower: 380, isProtectedSprinter: true }),
  ];
  const teamBRiders = [
    makeRider({ id: 'b2', team: 'Team B', distance: 47699, maxSprintPower: 1240, criticalPower: 405, stageJob: 'lead-out', leadOutOrder: 2 }),
    makeRider({ id: 'b3', team: 'Team B', distance: 47697, maxSprintPower: 1420, criticalPower: 395, stageJob: 'lead-out', leadOutOrder: 1 }),
    makeRider({ id: 'b4', team: 'Team B', distance: 47695, maxSprintPower: 1650, criticalPower: 375, isProtectedSprinter: true }),
  ];
  const all = [...teamARiders, ...teamBRiders];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'a2', avgSpeed: 14.8, leadDistance: 47700, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  // At 2.3km to go, both 3-rider trains trigger ALIGNING (<= 2.5km) and claim distinct corridors before 2.2km pull
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.25, 100);
  const trainA = coord.activeTrains['Team A'];
  const trainB = coord.activeTrains['Team B'];
  assert.ok(trainA, 'Team A 3-rider train triggered at 2.3km to go');
  assert.ok(trainB, 'Team B 3-rider train triggered at 2.3km to go');
  assert.equal(trainA.phase, 'ALIGNING', '3-rider AI train starts in ALIGNING at 2.3km before its 2.2km pull trigger');
  assert.notEqual(trainA.laneIndex, trainB.laneIndex, 'Competing trains occupy distinct virtual lanes');
  assert.notEqual(trainA.laneNormX, trainB.laneNormX);
});

test('Outside Filtering steers to open gutter when blocked behind slotZ and slots into laneX once level', () => {
  const rider = makeRider({ id: 'lo1', distance: 47000, lane3dM: -0.26 * 2.75 });
  const blocker = makeRider({ id: 'rival', distance: 47001.5, lane3dM: -0.24 * 2.75 });

  // Blocked 1.5m ahead while 6m behind target slotZ -> Step 1: Move Up Outside
  const blockedStep = evaluateOutsideFilterSteering(rider, 47006, -0.26, [rider, blocker]);
  assert.equal(blockedStep.mode, 'filter-outside');
  assert.equal(blockedStep.isBlockedAhead, true);
  assert.ok(Math.abs(blockedStep.desiredNormX) >= 0.85, 'Steers toward outer gutter');

  // Once longitudinally level with slotZ -> Step 2: Slot In Laterally into team laneX
  const levelStep = evaluateOutsideFilterSteering(rider, 47000.4, -0.26, [rider, blocker]);
  assert.equal(levelStep.mode, 'slot-in');
  assert.equal(levelStep.desiredNormX, -0.26);
  assert.equal(levelStep.filterSide, 0);
});

test('Clean Peel-Off drops wattage, swings away from laneX, preserves PULLING, and immediately decrements remaining slotIndices', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const r0 = makeRider({ id: 'r0', team: 'Team A', distance: 48200, wPrimeBal: 2200, wPrimeMax: 22000, lane3dM: -0.78 * 2.75 }); // 10% W'
  const r1 = makeRider({ id: 'r1', team: 'Team A', distance: 48198, wPrimeBal: 18000, wPrimeMax: 22000, stageJob: 'lead-out', leadOutOrder: 1, lane3dM: -0.78 * 2.75 });
  const r2 = makeRider({ id: 'r2', team: 'Team A', distance: 48196, wPrimeBal: 21000, wPrimeMax: 22000, isProtectedSprinter: true, maxSprintPower: 1700, lane3dM: -0.78 * 2.75 });

  const ridersById = new Map([r0, r1, r2].map((r) => [r.id, r]));
  const train: TrainAnchor = {
    teamName: 'Team A',
    laneIndex: 0,
    laneNormX: -0.78,
    laneLabel: 'Far Left',
    anchorZ: 48202,
    targetSpeedMps: 15.5,
    pelotonFrontSpeedMps: 14.8,
    riderSpacingM: 2.15,
    riderIds: ['r0', 'r1', 'r2'],
    protectedSprinterId: 'r2',
    teamSprintRating: 1600,
    triggeredAtMetersToGo: 2500,
    isPlayerTeam: false,
    phase: 'PULLING',
    fullGasActive: true,
    fullGasRiderId: 'r0',
    lookBackWaiting: false,
    pullGateCleared: true,
    slot1GapM: 0.25,
    sprinterGapM: 0.25,
    currentPullerId: 'r0',
    currentPullerSliceM: 800,
    currentPullerHandoffDistM: 1000,
  };
  coord.activeTrains['Team A'] = train;
  coord.laneOwners[0] = 'Team A';

  const peeled = executeSprintTrainPeelOff(train, ridersById, coord);
  assert.equal(peeled?.id, 'r0');
  assert.equal(r0.sprintTrainStatus, 'PEELING_OFF');
  assert.equal(r0.sprintTrainPeelSide, -1, 'Far Left lane peels off toward left road edge');
  assert.equal(r1.sprintTrainSlotIndex, 0, 'Next rider immediately shifts to slotIndex 0');
  assert.equal(r2.sprintTrainSlotIndex, 1, 'Protected Sprinter immediately shifts to slotIndex 1');
  assert.equal(train.phase, 'PULLING', 'PULLING phase persists across handoffs to the next puller');
  assert.equal(train.currentPullerId, null, 'Clears previous puller assignment so next puller gets a fresh distance budget');

  const peelDirective = evaluateSprintTrainAiDirective(r0, [r0, r1, r2], coord, 50000);
  assert.ok(peelDirective);
  assert.equal(peelDirective.role, 'recover');
  assert.ok(peelDirective.targetPower < r0.criticalPower * 0.65, 'Peel-off applies sharp wattage drop');
});

test('Solo high-sprint AI rider never forms a 1-man train and enters WHEEL_SURFING on highest-rated rival train inside 3km', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const topTrain = [
    makeRider({ id: 't1', team: 'Top Sprint', distance: 47800, criticalPower: 420, maxSprintPower: 1200 }),
    makeRider({ id: 't2', team: 'Top Sprint', distance: 47798, criticalPower: 410, maxSprintPower: 1450, stageJob: 'lead-out', leadOutOrder: 1 }),
    makeRider({ id: 't3', team: 'Top Sprint', distance: 47796, criticalPower: 390, maxSprintPower: 1750, isProtectedSprinter: true }),
  ];
  const lowTrain = [
    makeRider({ id: 'l1', team: 'Modest Sprint', distance: 47799, criticalPower: 390, maxSprintPower: 1150 }),
    makeRider({ id: 'l2', team: 'Modest Sprint', distance: 47797, criticalPower: 380, maxSprintPower: 1300, isProtectedSprinter: true }),
  ];
  const soloSprinter = makeRider({
    id: 'solo',
    team: 'Solo Squad',
    distance: 47794,
    criticalPower: 395,
    maxSprintPower: 1620,
    isProtectedSprinter: true,
  });

  const all = [...topTrain, ...lowTrain, soloSprinter];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 't1', avgSpeed: 15.0, leadDistance: 47800, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  // At 2.2km to go, 3-rider Top Sprint train activates; Solo Squad does NOT form a 1-man train and wheel-surfs Top Sprint
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.25, 200);
  assert.equal(coord.activeTrains['Solo Squad'], undefined, 'Solo sprinter never creates a 1-man train');
  assert.ok(coord.activeTrains['Top Sprint'], 'Top Sprint train is active');
  assert.equal(soloSprinter.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(soloSprinter.sprintTrainSurfTargetTeam, 'Top Sprint', 'Targets highest-rated active rival train');
  assert.equal(soloSprinter.sprintTrainSlotIndex, coord.activeTrains['Top Sprint'].riderIds.length, 'Targets rear wheel slot N+1');
});

test('1. Decoupled ALIGNING vs PULLING: Form Train aligns at peloton speed with zero W\' burn until Full Gas is clicked', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const player = makeRider({ id: 'p', name: 'Player Sprinter', isPlayer: true, isUserTeam: true, team: 'User Squad', distance: 46500, speed: 14.0, maxSprintPower: 1620, isProtectedSprinter: true });
  const lo1 = makeRider({ id: 'lo1', name: 'Pilot Fish', isUserTeam: true, team: 'User Squad', distance: 46502.1, speed: 14.0, maxSprintPower: 1450, criticalPower: 400, stageJob: 'lead-out', leadOutOrder: 1 });
  const dom = makeRider({ id: 'dom', name: 'Engine Dom', isUserTeam: true, team: 'User Squad', distance: 46504.2, speed: 14.0, maxSprintPower: 1120, criticalPower: 420 });
  const rival = makeRider({ id: 'rv', name: 'Rival', team: 'Other', distance: 46504.2, speed: 14.0 });

  const all = [player, lo1, dom, rival];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'dom', avgSpeed: 14.0, leadDistance: 46504.2, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  // Form Train -> strictly ALIGNING (no W' burn, anchor holds peloton front speed)
  const formRes = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(formRes.ok, true);
  const train = coord.activeTrains['User Squad'];
  assert.equal(train.phase, 'ALIGNING');
  assert.equal(train.fullGasActive, false);
  assert.equal(train.targetSpeedMps, 14.0, 'ALIGNING anchor holds peloton front speed without surging away');

  // Even after updateSprintTrains ticks inside 3.5km, a player train stays in ALIGNING until Full Gas is clicked
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.25, 100);
  assert.equal(train.phase, 'ALIGNING', 'Player train never auto-transitions to PULLING');
  assert.ok(SPRINT_TRAIN_ALIGN_MAX_CATCHUP_MPS <= 3.0 / 3.6 + 1e-6, 'Catch-up speed cap stays within 2-3 km/h');

  const domAlignDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  const lo1AlignDir = evaluateSprintTrainAiDirective(lo1, all, coord, 50000)!;
  assert.ok(domAlignDir.targetPower <= dom.criticalPower, `Slot 0 must not burn W' in ALIGNING (${domAlignDir.targetPower}W <= ${dom.criticalPower}W)`);
  assert.ok(lo1AlignDir.targetPower <= lo1.criticalPower, `Trailing slot must not burn W' in ALIGNING (${lo1AlignDir.targetPower}W <= ${lo1.criticalPower}W)`);

  // HUD reports Aligning state
  const hudAlign = getPlayerSprintTrainHudStatus(coord, all, 50000);
  assert.equal(hudAlign.phase, 'ALIGNING');
  assert.equal(hudAlign.fullGasActive, false);
  assert.equal(hudAlign.canFullGas, true);

  // Clicking Full Gas transitions ALIGNING -> PULLING
  const fullGasRes = commandPlayerFullGasSprintTrain(coord, all, 50000);
  assert.equal(fullGasRes.ok, true);
  assert.equal(train.phase, 'PULLING');
  assert.equal(train.fullGasActive, true);
  assert.equal(dom.sprintTrainFullGas, true);

  const domPullDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.ok(domPullDir.targetPower > dom.criticalPower * 1.04, 'Slot 0 ramps power once PULLING is active and train is attached');
  assert.ok(domPullDir.targetPower <= dom.criticalPower * 1.10 + 1, 'At 3.5km to go (>1.5km), slot 0 stays capped in 105-110% CP');
});

test('2. Look-Back Gap Check gates acceleration and throttles slot 0 when slot 1 or Protected Sprinter opens > 2.0m gap until < 1.2m', () => {
  const coord = createSprintTrainCoordinatorState(false);
  // Start with slot 1 gapped 2.6m (wheel-to-wheel) behind slot 0
  const dom = makeRider({ id: 'dom', team: 'User Squad', isUserTeam: true, distance: 49100.0, speed: 15.0, criticalPower: 420 });
  const lo1 = makeRider({ id: 'lo1', team: 'User Squad', isUserTeam: true, distance: 49100.0 - BIKE_LENGTH - 2.6, speed: 14.8, criticalPower: 400, stageJob: 'lead-out', leadOutOrder: 1 });
  const spr = makeRider({ id: 'spr', team: 'User Squad', isUserTeam: true, isPlayer: true, distance: 49100.0 - 2 * BIKE_LENGTH - 3.0, speed: 14.8, criticalPower: 380, isProtectedSprinter: true, maxSprintPower: 1650 });

  const all = [dom, lo1, spr];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'dom', avgSpeed: 14.5, leadDistance: 49100, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  commandPlayerFormSprintTrain(coord, all, groups, 50000);
  const fgRes = commandPlayerFullGasSprintTrain(coord, all, 50000);
  assert.equal(fgRes.ok, true);
  assert.equal(fgRes.lookBackWaiting, true, 'Look-Back gates acceleration when slot 1 gap (2.6m) > 1.5m');

  const train = coord.activeTrains['User Squad'];
  const gatedDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.ok(gatedDir.targetPower <= dom.criticalPower * 0.92 + 1, `Gated slot 0 throttles down to wait (got ${gatedDir.targetPower}W)`);

  // Close slot 1 to 1.35m (still >= 1.2m resume threshold) -> must keep waiting!
  lo1.distance = dom.distance - BIKE_LENGTH - 1.35;
  spr.distance = lo1.distance - BIKE_LENGTH - 0.4;
  evaluateTrainLookBackCheck(train, new Map(all.map((r) => [r.id, r])));
  assert.equal(train.lookBackWaiting, true, 'Remains waiting until gap closes strictly below 1.2m');

  // Close both gaps below 1.2m (0.6m) -> Look-Back clears and slot 0 resumes PULLING
  lo1.distance = dom.distance - BIKE_LENGTH - 0.6;
  spr.distance = lo1.distance - BIKE_LENGTH - 0.5;
  evaluateTrainLookBackCheck(train, new Map(all.map((r) => [r.id, r])));
  assert.equal(train.lookBackWaiting, false, 'Clears wait once both gaps drop below 1.2m');
  assert.equal(train.pullGateCleared, true);

  const activeDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.ok(activeDir.targetPower >= dom.criticalPower * 1.15, `Slot 0 accelerates at 900m to go once attached (got ${activeDir.targetPower}W)`);

  // Mid-pull disconnect: Protected Sprinter drops 2.4m behind lo1 -> slot 0 IMMEDIATELY throttles back
  spr.distance = lo1.distance - BIKE_LENGTH - 2.4;
  const disconnectDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.equal(train.lookBackWaiting, true, 'Mid-pull sprinter disconnect (> 2.0m) immediately latches lookBackWaiting');
  assert.ok(disconnectDir.targetPower <= dom.criticalPower * 0.92 + 1, 'Slot 0 immediately throttles back to avoid dropping sprinter');
});

test('3. Aggressive Wheel-Lock: trailing train riders match slotIndex - 1 speed and trigger 120-130% CP micro-surge when gap > 0.8m', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const dom = makeRider({ id: 'dom', team: 'Team A', distance: 48800, speed: 15.2, criticalPower: 420, lane3dM: 0.26 * 2.75 });
  const lo1 = makeRider({ id: 'lo1', team: 'Team A', distance: 48800 - BIKE_LENGTH - 0.35, speed: 15.2, criticalPower: 400, stageJob: 'lead-out', leadOutOrder: 1, lane3dM: 0.26 * 2.75 });
  const spr = makeRider({ id: 'spr', team: 'Team A', distance: 48800 - 2 * BIKE_LENGTH - 0.70, speed: 15.2, criticalPower: 380, isProtectedSprinter: true, maxSprintPower: 1680, lane3dM: 0.26 * 2.75 });

  const all = [dom, lo1, spr];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'dom', avgSpeed: 15.2, leadDistance: 48800, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  // At 1.2km to go, 3-rider AI train auto-forms and enters PULLING
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.25, 300);
  const train = coord.activeTrains['Team A'];
  assert.equal(train.phase, 'PULLING');

  // Tight wheel (0.35m gap): lo1 matches dom's velocity cleanly without micro-surging
  const tightDir = evaluateSprintTrainAiDirective(lo1, all, coord, 50000)!;
  assert.equal(tightDir.followTargetId, 'dom');
  assert.equal(lo1.sprintTrainMicroSurgeTimer, 0);
  assert.ok(tightDir.targetPower <= lo1.criticalPower * 1.12, `Tight wheel-lock stays smooth in draft (got ${tightDir.targetPower}W)`);

  // Gap opens to 1.15m (> 0.8m): triggers automatic 120-130% CP micro-surge for 1-2s
  lo1.distance = dom.distance - BIKE_LENGTH - 1.15;
  lo1.speed = 14.7;
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.1, 300.1);
  assert.ok(
    (lo1.sprintTrainMicroSurgeTimer ?? 0) >= 1.0 && (lo1.sprintTrainMicroSurgeTimer ?? 0) <= 2.0,
    `Micro-surge timer triggers in 1-2s window (got ${lo1.sprintTrainMicroSurgeTimer})`
  );

  const surgeDir = evaluateSprintTrainAiDirective(lo1, all, coord, 50000)!;
  assert.equal(surgeDir.followTargetId, 'dom');
  assert.ok(
    surgeDir.targetPower >= lo1.criticalPower * SPRINT_TRAIN_MICRO_SURGE_MIN_CP_RATIO - 1 &&
      surgeDir.targetPower <= lo1.criticalPower * SPRINT_TRAIN_MICRO_SURGE_MAX_CP_RATIO + 1,
    `Micro-surge outputs 120-130% CP to slam gap shut (got ${surgeDir.targetPower}W vs CP ${lo1.criticalPower}W)`
  );
});

test('4. Distance-Budgeted Pacing enforces 105-110% CP (>1.5km), 115-125% CP (1.5km-600m), uncapped sprint (<600m), and peels at 10-15% W\' for 200-250m launch', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const lo2 = makeRider({ id: 'lo2', team: 'Team A', distance: 48000, speed: 14.8, criticalPower: 400, maxSprintPower: 1380, stageJob: 'lead-out', leadOutOrder: 2 });
  const lo1 = makeRider({ id: 'lo1', team: 'Team A', distance: 48000 - BIKE_LENGTH - 0.4, speed: 14.8, criticalPower: 400, maxSprintPower: 1480, stageJob: 'lead-out', leadOutOrder: 1 });
  const spr = makeRider({ id: 'spr', team: 'Team A', distance: 48000 - 2 * BIKE_LENGTH - 0.8, speed: 14.8, criticalPower: 380, maxSprintPower: 1700, isProtectedSprinter: true });

  const all = [lo2, lo1, spr];
  const groups: PelotonGroup[] = [{ id: 'g0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'lo2', avgSpeed: 14.8, leadDistance: 48000, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }];

  // At 2.0km to go with 2 pullers ahead of sprinter: target slice = (2000 - 250) / 2 = 875m
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.2, 400);
  const train = coord.activeTrains['Team A'];
  assert.equal(train.phase, 'PULLING');
  assert.ok(
    Math.abs(train.currentPullerSliceM - (2000 - 250) / 2) < 5,
    `Target pull length equals (distanceToFinish - 250m) / remainingPullers (got ${train.currentPullerSliceM.toFixed(1)}m)`
  );

  // Tier 1 (> 1.5km, e.g. 2.5km): strictly 105-110% CP
  const tier1 = computeDistanceBudgetedPullWatts(lo2, train, 2500);
  assert.ok(
    tier1.targetPower >= lo2.criticalPower * 1.05 - 1 && tier1.targetPower <= lo2.criticalPower * 1.10 + 1,
    `>1.5km cap holds 105-110% CP (got ${tier1.targetPower}W)`
  );

  // Tier 2 (1.5km - 600m, e.g. 1000m): ramps into 115-125% CP
  const tier2 = computeDistanceBudgetedPullWatts(lo2, train, 1000);
  assert.ok(
    tier2.targetPower >= lo2.criticalPower * 1.15 - 1 && tier2.targetPower <= lo2.criticalPower * 1.25 + 1,
    `1.5km-600m cap holds 115-125% CP (got ${tier2.targetPower}W)`
  );

  // Tier 3 (< 600m, e.g. 450m): uncapped full anaerobic sprint
  const tier3 = computeDistanceBudgetedPullWatts(lo1, train, 450);
  assert.ok(
    tier3.targetPower >= lo1.criticalPower * 1.48,
    `<600m uncapped full anaerobic sprint exceeds 148% CP (got ${tier3.targetPower}W)`
  );

  // Final lead-out peels cleanly when W' hits 10-15% threshold (or at ~235m) so sprinter launches at 200-250m
  train.riderIds = ['lo1', 'spr'];
  lo1.distance = 49768; // 232m to go -> inside 200-250m launch window
  spr.distance = 49765.8;
  lo1.wPrimeBal = lo1.wPrimeMax * (SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO - 0.01);
  updateSprintTrains(coord, [lo1, spr], [{ id: 'g0', name: 'Peloton', riderIds: ['lo1', 'spr'], leaderId: 'lo1', avgSpeed: 17.0, leadDistance: 49768, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 }], FLAT_50KM_ROUTE, 0.1, 450);

  assert.equal(lo1.sprintTrainStatus, 'PEELING_OFF', 'Final lead-out peels off at 10-15% W\' / 235m');
  assert.equal(spr.sprintTrainStatus, 'LAUNCHING', 'Protected Sprinter launches cleanly at 200-250m to go');
});

test('30-50m corner curvature lookahead biases FORMING_TRAIN outside filtering away from closing inside curb', () => {
  const rider = makeRider({ id: 'lo-turn', team: 'Team A', distance: 47000, lane3dM: 0.25 * 2.75 });
  const blocker = makeRider({ id: 'rival-turn', team: 'Team B', distance: 47001.5, lane3dM: 0.25 * 2.75 });

  // Approaching right turn (+0.012 rad/m): inside gutter is +1 (right), so filter must bias to -1 (left/outside)
  const rightTurnFilter = evaluateOutsideFilterSteering(rider, 47006, 0.26, [rider, blocker], 0.012);
  assert.equal(rightTurnFilter.mode, 'filter-outside');
  assert.equal(rightTurnFilter.filterSide, -1, 'Right corner ahead forces FORMING_TRAIN to steer outside left (-1)');
  assert.ok(rightTurnFilter.desiredNormX < -0.85);

  // Approaching left turn (-0.012 rad/m) even when rider starts on left half (-0.28): biases away from closing -1 curb to +1 (right/outside)
  rider.lane3dM = -0.28 * 2.75;
  blocker.lane3dM = -0.28 * 2.75;
  const leftTurnFilter = evaluateOutsideFilterSteering(rider, 47006, -0.26, [rider, blocker], -0.012);
  assert.equal(leftTurnFilter.mode, 'filter-outside');
  assert.equal(leftTurnFilter.filterSide, 1, 'Left corner ahead forces FORMING_TRAIN to steer outside right (+1)');
  assert.ok(leftTurnFilter.desiredNormX > 0.85);
});

test('Form Train ALIGNING closed-loop: far-ahead Vacek sits up to regroup while Simmons/Pedersen pass Milan on the outside gutter under 125% CP cap', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const coord = createSprintTrainCoordinatorState(false);
  const spline = new CourseSpline3D(FLAT_50KM_ROUTE);
  const solver3d = new PackPositioning3D();

  // Exact scenario at 2.5km to go (47.5km / 50km) capped to 3 riders (Milan sprinter + Vacek 35m up road + Pedersen behind):
  const vacek = makeRider({ id: 'vacek', name: 'Mathias Vacek', team: 'Lidl-Trek', isUserTeam: true, distance: 47535.0, speed: 14.2, criticalPower: 425, maxSprintPower: 1260, lane3dM: 0.0 });
  const milan = makeRider({ id: 'milan', name: 'Jonathan Milan', team: 'Lidl-Trek', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 47500.0, speed: 14.0, criticalPower: 400, maxSprintPower: 1720, lane3dM: 0.0 });
  const pedersen = makeRider({ id: 'pedersen', name: 'Mads Pedersen', team: 'Lidl-Trek', isUserTeam: true, distance: 47497.8, speed: 14.0, criticalPower: 420, maxSprintPower: 1460, stageJob: 'lead-out', leadOutOrder: 1, lane3dM: 0.0 });
  const packRival = makeRider({ id: 'rival', name: 'Pack Rival', team: 'Other Team', distance: 47501.0, speed: 14.0, criticalPower: 390, lane3dM: -1.6 });

  const all = [vacek, milan, pedersen, packRival];
  const makeGroups = (): PelotonGroup[] => [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: [vacek.id, milan.id, pedersen.id, packRival.id],
      leaderId: packRival.id,
      avgSpeed: 14.0,
      leadDistance: Math.max(milan.distance, packRival.distance),
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // Click Form Train -> starts ALIGNING and pulls Vacek (35m ahead) + Pedersen + Milan into the 3-rider lineup
  const formRes = commandPlayerFormSprintTrain(coord, all, makeGroups(), 50000);
  assert.equal(formRes.ok, true);
  assert.equal(formRes.trainDepth, 3, 'Capped cleanly at 3 riders (Vacek + Pedersen + Milan)');
  const train = coord.activeTrains['Lidl-Trek'];
  assert.equal(train.phase, 'ALIGNING');
  assert.equal(train.riderIds[0], 'vacek');
  assert.equal(train.riderIds[train.riderIds.length - 1], 'milan');

  // Immediate check: Vacek (35m ahead) sits up in hoods at recovery watts to regroup
  const vacekInitDir = evaluateSprintTrainAiDirective(vacek, all, coord, 50000)!;
  assert.equal(vacekInitDir.posture, 'hoods', 'Far-ahead Vacek sits up in hoods to regroup');
  assert.ok(vacekInitDir.targetPower <= vacek.criticalPower * 0.45 + 1, `Far-ahead Vacek eases off sharply (got ${vacekInitDir.targetPower}W)`);

  // Immediate check: Pedersen behind Milan stays in FORMING_TRAIN and filters outside
  assert.equal(pedersen.sprintTrainStatus, 'FORMING_TRAIN');
  assert.notEqual(pedersen.sprintTrainFilterSide, 0, 'Pedersen behind Milan immediately activates outside-gutter filtering');

  // Run 25 seconds of closed-loop physics + 3D spatial solver + Blocked Power Governor + Soft Wheel-Lock
  const dt = 0.1;
  let pedersenMaxLatOffsetFromMilan = 0;
  let maxTeammatePowerRatio = 0;

  for (let step = 0; step < 250; step++) {
    const groups = makeGroups();
    updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, dt, 500 + step * dt);

    for (const r of all) {
      if (r.id === 'milan' || r.id === 'rival') {
        r.targetPower = 310;
        r.power = 310;
        r.desiredPowerWatts = 310;
        continue;
      }
      const dir = evaluateSprintTrainAiDirective(r, all, coord, 50000)!;
      assert.ok(dir, `Train rider ${r.id} has active directive`);
      maxTeammatePowerRatio = Math.max(maxTeammatePowerRatio, dir.targetPower / r.criticalPower);
      r.targetPower = dir.targetPower;
      r.power = dir.targetPower;
      r.desiredPowerWatts = dir.targetPower;
      r.posture = dir.posture;
      r.targetRole = dir.role;
      r.followTargetId = dir.followTargetId ?? null;
    }

    applyBlockedPowerGovernor(all);

    for (const r of all) {
      if (r.id === 'milan' || r.id === 'rival') {
        r.speed = 14.0;
        r.distance += 14.0 * dt;
      } else {
        const res = stepPhysics({
          speedMps: r.speed,
          powerWatts: r.power,
          totalMassKg: r.weightKg + r.bikeWeightKg,
          gradient: 0,
          cdaBase: r.cdaBase,
          draftReduction: r.draftBenefit,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = res.nextSpeedMps;
        r.distance += res.distanceTraveledMeters;
      }
    }

    apply3DSoftWheelLockAndBlocking(all, dt);
    solver3d.update(all, spline, dt, 50000, false);

    pedersenMaxLatOffsetFromMilan = Math.max(
      pedersenMaxLatOffsetFromMilan,
      Math.abs((pedersen.lane3dM ?? 0) - (milan.lane3dM ?? 0))
    );
  }

  assert.ok(
    maxTeammatePowerRatio <= SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO + 0.01 &&
      maxTeammatePowerRatio > 1.0,
    `Forming teammates stay capped around ~125% CP without burning out (peak ratio=${maxTeammatePowerRatio.toFixed(3)})`
  );
  assert.ok(
    pedersenMaxLatOffsetFromMilan >= 0.85,
    `Pedersen stepped clearly out into the outside gutter to pass Milan (maxLatSep=${pedersenMaxLatOffsetFromMilan.toFixed(2)}m)`
  );
  assert.ok(
    pedersen.distance > milan.distance + 1.0,
    `Pedersen overtook Milan and slotted ahead (pedersen=${pedersen.distance.toFixed(1)}m, milan=${milan.distance.toFixed(1)}m)`
  );
  assert.ok(
    vacek.distance - milan.distance < 14.0,
    `Vacek sat up and regrouped with the train instead of riding away (gap=${(vacek.distance - milan.distance).toFixed(1)}m)`
  );
});

test('Full Gas PULLING closed-loop: 3-rider train burns W\' at 65+ km/h with zero <600m Look-Back stall and Milan launches clear-air full sprint emptying W\'', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { updateWPrimeBalance } = await import('./physiology.ts');
  const { stepAiPowerRamp } = await import('./ai.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const coord = createSprintTrainCoordinatorState(false);
  const spline = new CourseSpline3D(FLAT_50KM_ROUTE);
  const solver3d = new PackPositioning3D();

  const simmons = makeRider({ id: 'simmons', name: 'Quinn Simmons', team: 'Lidl-Trek', isUserTeam: true, distance: 48000 + 2 * 2.15, speed: 14.2, criticalPower: 415, maxSprintPower: 1300, wPrimeMax: 22000, wPrimeBal: 22000, stageJob: 'lead-out', leadOutOrder: 2, lane3dM: 0.7, draftBenefit: 0 });
  const pedersen = makeRider({ id: 'pedersen', name: 'Mads Pedersen', team: 'Lidl-Trek', isUserTeam: true, distance: 48000 + 1 * 2.15, speed: 14.2, criticalPower: 420, maxSprintPower: 1460, wPrimeMax: 22000, wPrimeBal: 22000, stageJob: 'lead-out', leadOutOrder: 1, lane3dM: 0.7, draftBenefit: 0.42 });
  const milan = makeRider({ id: 'milan', name: 'Jonathan Milan', team: 'Lidl-Trek', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 48000, speed: 14.2, criticalPower: 400, maxSprintPower: 1720, wPrimeMax: 22000, wPrimeBal: 22000, lane3dM: 0.7, draftBenefit: 0.42 });
  const rival = makeRider({ id: 'rival', name: 'Rival', team: 'Other', distance: 48002, speed: 14.2, criticalPower: 400, maxSprintPower: 1620, wPrimeMax: 22000, wPrimeBal: 22000, lane3dM: -0.9, draftBenefit: 0 });

  const all = [simmons, pedersen, milan, rival];
  const makeGroups = (): PelotonGroup[] => [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.filter((r) => !r.hasFinished).map((r) => r.id),
      leaderId: 'simmons',
      avgSpeed: 14.5,
      leadDistance: Math.max(...all.map((r) => r.distance)),
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  commandPlayerFormSprintTrain(coord, all, makeGroups(), 50000);
  commandPlayerFullGasSprintTrain(coord, all, 50000);

  const dt = 0.1;
  let final600WaitTicks = 0;
  let pedersenPeakKph = 0;
  let milanPeakKph = 0;
  let milanPeakWatts = 0;

  for (let step = 0; step < 1500; step++) {
    updateSprintTrains(coord, all, makeGroups(), FLAT_50KM_ROUTE, dt, 1000 + step * dt);
    const tr = coord.activeTrains['Lidl-Trek'];
    if (tr?.lookBackWaiting && 50000 - milan.distance <= 600) {
      final600WaitTicks++;
    }

    for (const r of all) {
      if (r.hasFinished) continue;
      if (r.id === 'rival') {
        r.targetPower = 410;
        r.power = 410;
        r.desiredPowerWatts = 410;
        continue;
      }
      const d = evaluateSprintTrainAiDirective(r, all, coord, 50000);
      if (d) {
        r.targetPower = d.targetPower;
        r.posture = d.posture;
        r.targetRole = d.role;
        r.followTargetId = d.followTargetId ?? null;
      } else {
        r.targetPower = 260;
        r.posture = 'hoods';
      }
      r.power = stepAiPowerRamp({
        currentPowerWatts: r.power,
        targetPowerWatts: r.targetPower,
        dtSeconds: dt,
        criticalPowerWatts: r.criticalPower,
        maxSprintPowerWatts: r.maxSprintPower,
        targetRole: r.targetRole,
        posture: r.posture,
        isSprinting: r.sprintTrainStatus === 'LAUNCHING',
        isBonked: false,
      });
      r.desiredPowerWatts = r.targetPower;
      r.draftBenefit = r.sprintTrainSlotIndex === 0 || r.sprintTrainStatus === 'LAUNCHING' ? 0 : 0.42;
    }

    applyBlockedPowerGovernor(all);

    for (const r of all) {
      if (r.hasFinished) continue;
      const w = updateWPrimeBalance({
        currentWPrime: r.wPrimeBal,
        wPrimeMax: r.wPrimeMax,
        criticalPower: r.criticalPower,
        powerWatts: r.power,
        dtSeconds: dt,
        glycogenPercent: 95,
        drainMultiplier: 1.0,
      });
      r.wPrimeBal = w.newWPrime;
      const res = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: 80,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = res.nextSpeedMps;
      r.distance += res.distanceTraveledMeters;
      if (r.distance >= 50000) r.hasFinished = true;
    }

    pedersenPeakKph = Math.max(pedersenPeakKph, pedersen.speed * 3.6);
    milanPeakKph = Math.max(milanPeakKph, milan.speed * 3.6);
    milanPeakWatts = Math.max(milanPeakWatts, milan.power);

    apply3DSoftWheelLockAndBlocking(all, dt);
    solver3d.update(all, spline, dt, 50000, false);

    if (milan.hasFinished && pedersen.hasFinished) break;
  }

  const simmonsWPrimePct = (simmons.wPrimeBal / simmons.wPrimeMax) * 100;
  const pedersenWPrimePct = (pedersen.wPrimeBal / pedersen.wPrimeMax) * 100;
  const milanWPrimePct = (milan.wPrimeBal / milan.wPrimeMax) * 100;

  assert.ok(
    final600WaitTicks <= 5,
    `No <600m Look-Back choke stall during final lead-out (waitTicks=${final600WaitTicks})`
  );
  assert.ok(
    simmonsWPrimePct <= 72,
    `Simmons meaningfully burned W' pulling Full Gas (finished at ${simmonsWPrimePct.toFixed(0)}% W')`
  );
  assert.ok(
    pedersenWPrimePct <= 50 && pedersenPeakKph >= 65,
    `Pedersen delivered full anaerobic lead-out (peak=${pedersenPeakKph.toFixed(1)}km/h, finishW=${pedersenWPrimePct.toFixed(0)}%)`
  );
  assert.ok(
    milanPeakWatts >= 1600 && milanPeakKph >= 70 && milanWPrimePct <= 25,
    `Milan launched full sprint and emptied W' at the line (peak=${milanPeakWatts.toFixed(0)}W, peakKph=${milanPeakKph.toFixed(1)}, finishW=${milanWPrimePct.toFixed(0)}%)`
  );
});

test('Gutter-first virtual lane claiming: mid-pack trains always claim Far Left / Far Right gutters before inner corridors', () => {
  const coordinator = createSprintTrainCoordinatorState(false); // 4 corridors: Far Left (-0.78), Center-Left (-0.26), Center-Right (+0.26), Far Right (+0.78)
  const route = FLAT_50KM_ROUTE;

  // Team A & Team B & Team C capped to 3 riders inside 2.5km AI auto-trigger window (47.7km)
  const teamA = [
    makeRider({ id: 'a-spr', team: 'Team A', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, maxSprintPower: 1700, distance: 47700, lane3dM: -0.05 * 2.75 }),
    makeRider({ id: 'a-lo1', team: 'Team A', isUserTeam: true, stageJob: 'lead-out', leadOutOrder: 1, distance: 47702, lane3dM: -0.04 * 2.75 }),
    makeRider({ id: 'a-lo2', team: 'Team A', isUserTeam: true, stageJob: 'lead-out', leadOutOrder: 2, distance: 47704, lane3dM: -0.03 * 2.75 }),
  ];
  const teamB = [
    makeRider({ id: 'b-spr', team: 'Team B', isProtectedSprinter: true, maxSprintPower: 1650, distance: 47700, lane3dM: 0.05 * 2.75 }),
    makeRider({ id: 'b-lo1', team: 'Team B', stageJob: 'lead-out', leadOutOrder: 1, distance: 47702, lane3dM: 0.04 * 2.75 }),
    makeRider({ id: 'b-lo2', team: 'Team B', stageJob: 'lead-out', leadOutOrder: 2, distance: 47704, lane3dM: 0.03 * 2.75 }),
  ];
  const teamC = [
    makeRider({ id: 'c-spr', team: 'Team C', isProtectedSprinter: true, maxSprintPower: 1600, distance: 47700, lane3dM: 0.01 * 2.75 }),
    makeRider({ id: 'c-lo1', team: 'Team C', stageJob: 'lead-out', leadOutOrder: 1, distance: 47702, lane3dM: 0.01 * 2.75 }),
    makeRider({ id: 'c-lo2', team: 'Team C', stageJob: 'lead-out', leadOutOrder: 2, distance: 47704, lane3dM: 0.01 * 2.75 }),
  ];

  const all = [...teamA, ...teamB, ...teamC];
  const groups: PelotonGroup[] = [
    { id: 'g-0', name: 'Peloton', riderIds: all.map((r) => r.id), leaderId: 'a-lo2', avgSpeed: 13.5, leadDistance: 47704, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 },
  ];

  commandPlayerFormSprintTrain(coordinator, all, groups, 50000);
  updateSprintTrains(coordinator, all, groups, route, 0.2, 10);

  const trainA = coordinator.activeTrains['Team A'];
  const trainB = coordinator.activeTrains['Team B'];
  const trainC = coordinator.activeTrains['Team C'];

  assert.ok(trainA && trainB && trainC, 'All 3 sprint trains should be active');
  assert.ok(
    Math.abs(trainA.laneNormX) >= 0.70,
    `First mid-pack train must claim an outer gutter (got ${trainA.laneLabel} / ${trainA.laneNormX})`
  );
  assert.ok(
    Math.abs(trainB.laneNormX) >= 0.70 && Math.sign(trainB.laneNormX) !== Math.sign(trainA.laneNormX),
    `Second mid-pack train must claim the opposite open outer gutter (got ${trainB.laneLabel} / ${trainB.laneNormX})`
  );
  assert.ok(
    Math.abs(trainC.laneNormX) < 0.50,
    `Third train should fall back to an inner corridor only after both outer gutters are taken (got ${trainC.laneLabel})`
  );
});

test('Closed-loop 3D unblocked gutter flow: cruising riders yield gently inward and slot 0 passes traffic without Hard Core overlap', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { applyBlockedPowerGovernor } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const route = FLAT_50KM_ROUTE;
  const spline = new CourseSpline3D(route);
  const solver3d = new PackPositioning3D();

  // Train in Far Right gutter (laneNormX = +0.78 -> ~+2.15m) approaching 2 slower cruising riders
  const lo2 = makeRider({
    id: 'lo2',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 2,
    criticalPower: 430,
    speed: 14.8,
    distance: 48204,
    lane3dM: 2.1,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainSlotIndex: 0,
    sprintTrainSlotCount: 3,
    sprintTrainLaneNormX: 0.78,
    sprintTrainTeam: 'Lidl-Trek',
    targetPower: 520,
    desiredPowerWatts: 520,
    power: 520,
    targetRole: 'pull',
  });
  const lo1 = makeRider({
    id: 'lo1',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 1,
    criticalPower: 425,
    speed: 14.8,
    distance: 48202,
    lane3dM: 2.1,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainSlotIndex: 1,
    sprintTrainSlotCount: 3,
    sprintTrainLaneNormX: 0.78,
    sprintTrainTeam: 'Lidl-Trek',
    followTargetId: 'lo2',
    targetPower: 460,
    desiredPowerWatts: 460,
    power: 460,
    targetRole: 'draft',
  });
  const spr = makeRider({
    id: 'spr',
    team: 'Lidl-Trek',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    criticalPower: 410,
    speed: 14.8,
    distance: 48200,
    lane3dM: 2.1,
    sprintTrainStatus: 'IN_TRAIN',
    sprintTrainSlotIndex: 2,
    sprintTrainSlotCount: 3,
    sprintTrainLaneNormX: 0.78,
    sprintTrainTeam: 'Lidl-Trek',
    followTargetId: 'lo1',
    targetPower: 420,
    desiredPowerWatts: 420,
    power: 420,
    targetRole: 'draft',
  });

  // Two slower cruising peloton riders initially sitting right in/near the right gutter ahead of the train
  const cruiser1 = makeRider({
    id: 'cruiser-1',
    team: 'Rival Peloton',
    criticalPower: 360,
    speed: 12.6,
    distance: 48208.0,
    lane3dM: 2.0,
    targetRole: 'draft',
    targetPower: 260,
    desiredPowerWatts: 260,
    power: 260,
  });
  const cruiser2 = makeRider({
    id: 'cruiser-2',
    team: 'Rival Peloton',
    criticalPower: 360,
    speed: 12.6,
    distance: 48210.5,
    lane3dM: 1.9,
    targetRole: 'draft',
    targetPower: 260,
    desiredPowerWatts: 260,
    power: 260,
  });

  const all = [lo2, lo1, spr, cruiser1, cruiser2];
  const dt = 0.05;
  let minOverlapLatSep = Infinity;
  let cruiser1MinLaneM = cruiser1.lane3dM!;

  for (let step = 0; step < 160; step++) {
    // Keep train pulling steadily while cruisers hold steady peloton cruising wattage
    lo2.desiredPowerWatts = 530;
    lo2.power = 530;
    lo1.desiredPowerWatts = 470;
    lo1.power = 470;
    spr.desiredPowerWatts = 430;
    spr.power = 430;
    cruiser1.desiredPowerWatts = 250;
    cruiser1.power = 250;
    cruiser2.desiredPowerWatts = 250;
    cruiser2.power = 250;

    applyBlockedPowerGovernor(all);

    for (const r of all) {
      const res = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: 80,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.id === 'lo2' ? 0 : 0.35,
        posture: r.id === 'lo2' ? 'aero-tuck' : 'drops',
        dtSeconds: dt,
      });
      r.speed = res.nextSpeedMps;
      r.distance += res.distanceTraveledMeters;
    }

    solver3d.update(all, spline, dt, 50000, false);

    cruiser1MinLaneM = Math.min(cruiser1MinLaneM, cruiser1.lane3dM ?? 2.0);

    // Verify Hard Core bike boundary never collapses during overtaking
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const dz = Math.abs(all[i].distance - all[j].distance);
        if (dz < 1.35) {
          const dLat = Math.abs((all[i].lane3dM ?? 0) - (all[j].lane3dM ?? 0));
          if (dLat < minOverlapLatSep) minOverlapLatSep = dLat;
        }
      }
    }
  }

  assert.ok(
    cruiser1MinLaneM < 1.55,
    `Cruising peloton rider should yield gently inward from approaching train gutter (minLaneM=${cruiser1MinLaneM.toFixed(2)}m)`
  );
  assert.ok(
    lo2.distance > cruiser2.distance + 2.5,
    `Sprint train front puller must overtake slower traffic cleanly instead of stalling behind it (lo2=${lo2.distance.toFixed(1)}m vs cruiser2=${cruiser2.distance.toFixed(1)}m)`
  );
  assert.ok(
    minOverlapLatSep >= 0.43,
    `Hard Core frame separation must stay solid with zero clipping (minOverlapLatSep=${minOverlapLatSep.toFixed(3)}m)`
  );
});

test('Late-attack pursuit: rival AI trains and fresh non-train sprint domestiques reel in late flyers while player ALIGNING train stays manual', async () => {
  const { updateAiRiderDecisions } = await import('./ai.ts');
  const { setActiveRoute } = await import('./track.ts');
  const route = FLAT_50KM_ROUTE;
  setActiveRoute(route);

  // Lone attacker jumps 28m off the front at 3.2km to go (46800m on 50km flat stage)
  const attacker = makeRider({
    id: 'flyer-1',
    team: 'Breakaway Squad',
    targetRole: 'attack',
    criticalPower: 400,
    power: 620,
    speed: 15.2,
    distance: 46828,
  });

  // Player train in ALIGNING (manual Form Train)
  const playerSpr = makeRider({
    id: 'p-spr',
    team: 'Player Team',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    maxSprintPower: 1700,
    criticalPower: 400,
    speed: 13.4,
    distance: 46796,
  });
  const playerLo1 = makeRider({
    id: 'p-lo1',
    team: 'Player Team',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 1,
    criticalPower: 410,
    speed: 13.4,
    distance: 46798,
  });
  const playerLo2 = makeRider({
    id: 'p-lo2',
    team: 'Player Team',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 2,
    criticalPower: 410,
    speed: 13.4,
    distance: 46800,
  });

  // Rival 3-man AI train (normal AI pull trigger for 3 riders is 2200m, so at 3200m it would stay ALIGNING unless chasing late attack!)
  const rivalSpr = makeRider({
    id: 'r-spr',
    team: 'Rival Sprint Train',
    isProtectedSprinter: true,
    maxSprintPower: 1650,
    criticalPower: 400,
    speed: 13.4,
    distance: 46796,
  });
  const rivalLo1 = makeRider({
    id: 'r-lo1',
    team: 'Rival Sprint Train',
    stageJob: 'lead-out',
    leadOutOrder: 1,
    criticalPower: 410,
    speed: 13.4,
    distance: 46798,
  });
  const rivalLo2 = makeRider({
    id: 'r-lo2',
    team: 'Rival Sprint Train',
    stageJob: 'lead-out',
    leadOutOrder: 2,
    criticalPower: 410,
    speed: 13.4,
    distance: 46800,
  });

  // Non-train AI sprint team with a fresh domestique + protected sprinter in the peloton
  const chaseDom = makeRider({
    id: 'dom-chase',
    team: 'Quick-Chase',
    teamRole: 'domestique',
    raceMode: 'team',
    criticalPower: 390,
    wPrimeMax: 22000,
    wPrimeBal: 19800, // 90% fresh
    speed: 13.4,
    distance: 46797,
  });
  const chaseSpr = makeRider({
    id: 'spr-chase',
    team: 'Quick-Chase',
    teamRole: 'leader',
    isProtectedSprinter: true,
    raceMode: 'team',
    maxSprintPower: 1620,
    criticalPower: 380,
    speed: 13.4,
    distance: 46795,
  });

  const pelotonRiders = [playerSpr, playerLo1, playerLo2, rivalSpr, rivalLo1, rivalLo2, chaseDom, chaseSpr];
  const all = [attacker, ...pelotonRiders];
  const groups: PelotonGroup[] = [
    { id: 'g-0', name: 'Breakaway', riderIds: [attacker.id], leaderId: attacker.id, avgSpeed: 15.2, leadDistance: attacker.distance, gapToNextAheadMeters: 0, gapToNextAheadSeconds: 0 },
    { id: 'g-1', name: 'Peloton', riderIds: pelotonRiders.map((r) => r.id), leaderId: playerLo2.id, avgSpeed: 13.4, leadDistance: 46800, gapToNextAheadMeters: 28, gapToNextAheadSeconds: 2.1 },
  ];

  // Start coordinator with rival train already formed in ALIGNING and player train formed in ALIGNING
  const coordinator = createSprintTrainCoordinatorState(false);
  commandPlayerFormSprintTrain(coordinator, all, groups, 50000);
  // Seed Rival Sprint Train in ALIGNING at 3.2km to go (normally wouldn't auto-trigger PULLING until 2.2km)
  coordinator.laneOwners[3] = 'Rival Sprint Train';
  coordinator.activeTrains['Rival Sprint Train'] = {
    teamName: 'Rival Sprint Train',
    laneIndex: 3,
    laneNormX: 0.78,
    laneLabel: 'Far Right',
    anchorZ: 46800,
    targetSpeedMps: 13.4,
    pelotonFrontSpeedMps: 13.4,
    riderSpacingM: 2.0,
    riderIds: ['r-lo2', 'r-lo1', 'r-spr'],
    protectedSprinterId: 'r-spr',
    teamSprintRating: 1500,
    triggeredAtMetersToGo: 3200,
    isPlayerTeam: false,
    phase: 'ALIGNING',
    fullGasActive: false,
    fullGasRiderId: null,
    lookBackWaiting: false,
    pullGateCleared: false,
    slot1GapM: 0.2,
    sprinterGapM: 0.2,
    currentPullerId: null,
    currentPullerSliceM: 0,
    currentPullerHandoffDistM: 235,
  };

  updateSprintTrains(coordinator, all, groups, route, 0.2, 10);

  assert.ok(
    (coordinator.lateAttackGapM ?? 0) >= 25 && coordinator.lateAttackTeam === 'Breakaway Squad',
    `Coordinator must detect late flyer off the front (gap=${coordinator.lateAttackGapM}, team=${coordinator.lateAttackTeam})`
  );
  assert.equal(
    coordinator.activeTrains['Rival Sprint Train']?.phase,
    'PULLING',
    'Rival AI sprint train inside 3.5km must escalate early to PULLING to reel in late attacker'
  );
  assert.equal(
    coordinator.activeTrains['Player Team']?.phase,
    'ALIGNING',
    'Player sprint train must remain in ALIGNING under manual player control'
  );

  const playerSlot0Dir = evaluateSprintTrainAiDirective(playerLo2, all, coordinator, 50000);
  assert.ok(
    playerSlot0Dir && playerSlot0Dir.targetPower <= playerLo2.criticalPower * 1.005,
    `Player ALIGNING slot 0 must stay capped <= 100% CP (got ${playerSlot0Dir?.targetPower}W vs CP ${playerLo2.criticalPower}W)`
  );

  // Also test a rival AI train still in ALIGNING at 4.1km to go: slot 0 ramps into controlled chase tempo (108-122% CP)
  const rivalTrain = coordinator.activeTrains['Rival Sprint Train']!;
  rivalTrain.phase = 'ALIGNING';
  const rivalAlignChaseDir = evaluateSprintTrainAiDirective(rivalLo2, all, coordinator, 50000);
  assert.ok(
    rivalAlignChaseDir && rivalAlignChaseDir.targetPower >= rivalLo2.criticalPower * 1.08,
    `Rival AI train slot 0 in ALIGNING must ramp >= 108% CP when chasing a late attacker (got ${rivalAlignChaseDir?.targetPower}W)`
  );

  // Fresh non-train AI sprint domestique in peloton ramps to >= 110% CP to chase the late flyer
  const domDecision = updateAiRiderDecisions(
    chaseDom,
    all,
    groups,
    0.2,
    undefined,
    undefined,
    undefined,
    1.0,
    undefined,
    coordinator
  );
  assert.equal(domDecision.role, 'pull', 'Non-train sprint domestique should pull to reel in late attack');
  assert.ok(
    domDecision.targetPower >= chaseDom.criticalPower * 1.10,
    `Non-train sprint domestique must ramp >= 110% CP to chase late flyer (got ${domDecision.targetPower}W vs CP ${chaseDom.criticalPower}W)`
  );
});

test('Universal wattage-sacrifice traffic push-through: pushing extra watts slices through tight seams while casual drafters stay governed', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { updateWPrimeBalance } = await import('./physiology.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');

  const slowerBlocker = makeRider({
    id: 'blk',
    team: 'Pack',
    criticalPower: 340,
    speed: 12.2,
    distance: 1002.4, // 0.65m wheel gap ahead
    lane3dM: 0.0,
    power: 240,
    targetPower: 240,
    desiredPowerWatts: 240,
  });

  // Rider A: actively sacrifices +150W to push through a tight 0.46m shoulder-rubbing seam
  const pusher = makeRider({
    id: 'pusher',
    team: 'Team Push',
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    speed: 12.2,
    distance: 1000.0,
    lane3dM: 0.46, // outside 0.36m direct rear tire, inside 0.66m tight seam
    power: 440,
    targetPower: 440,
    desiredPowerWatts: 440,
    targetRole: 'auto',
    draftBenefit: 0.25,
  });

  // Rider B: casual drafter with barely +15W above blocker in the same 0.46m seam
  const drafter = makeRider({
    id: 'drafter',
    team: 'Team Draft',
    criticalPower: 380,
    wPrimeMax: 20000,
    wPrimeBal: 20000,
    speed: 12.2,
    distance: 1000.0,
    lane3dM: -0.46,
    power: 225,
    targetPower: 225,
    desiredPowerWatts: 225,
    targetRole: 'draft',
    draftBenefit: 0.35,
  });

  applyBlockedPowerGovernor([slowerBlocker, pusher, drafter]);

  assert.equal(pusher.isBlockedPowerGoverned, false, 'Pusher sacrificing extra watts is NOT brick-walled in tight seam');
  assert.ok(
    (pusher.trafficPushTaxWatts ?? 0) >= 15 && (pusher.trafficPushTaxWatts ?? 0) <= 85,
    `Pusher pays realistic traffic push-through wattage tax (got ${pusher.trafficPushTaxWatts}W)`
  );
  assert.equal(drafter.isBlockedPowerGoverned, true, 'Casual drafter without push-through effort stays cleanly governed');
  assert.equal(drafter.trafficPushTaxWatts, 0, 'Casual drafter pays zero traffic push tax');

  // Step 8 seconds of closed-loop physics: pusher burns real W' from full power and overtakes slowerBlocker cleanly
  const dt = 0.05;
  for (let s = 0; s < 160; s++) {
    slowerBlocker.power = 240;
    slowerBlocker.desiredPowerWatts = 240;
    pusher.power = 440;
    pusher.desiredPowerWatts = 440;

    applyBlockedPowerGovernor([slowerBlocker, pusher]);

    const wRes = updateWPrimeBalance({
      currentWPrime: pusher.wPrimeBal,
      wPrimeMax: pusher.wPrimeMax,
      criticalPower: pusher.criticalPower,
      powerWatts: pusher.power,
      dtSeconds: dt,
      glycogenPercent: 95,
      drainMultiplier: 1.0,
    });
    pusher.wPrimeBal = wRes.newWPrime;

    const bPhys = stepPhysics({
      speedMps: slowerBlocker.speed,
      powerWatts: slowerBlocker.power,
      totalMassKg: 80,
      gradient: 0,
      cdaBase: slowerBlocker.cdaBase,
      draftReduction: 0,
      posture: 'drops',
      dtSeconds: dt,
    });
    slowerBlocker.speed = bPhys.nextSpeedMps;
    slowerBlocker.distance += bPhys.distanceTraveledMeters;

    const pPhys = stepPhysics({
      speedMps: pusher.speed,
      powerWatts: Math.max(0, pusher.power - (pusher.trafficPushTaxWatts ?? 0)),
      totalMassKg: 80,
      gradient: 0,
      cdaBase: pusher.cdaBase,
      draftReduction: pusher.distance < slowerBlocker.distance ? 0.25 : 0,
      posture: 'drops',
      dtSeconds: dt,
    });
    pusher.speed = pPhys.nextSpeedMps;
    pusher.distance += pPhys.distanceTraveledMeters;

    apply3DSoftWheelLockAndBlocking([slowerBlocker, pusher], dt);
  }

  assert.ok(
    pusher.wPrimeBal < 19800,
    `Pusher genuinely sacrificed W' to force through traffic (wPrime=${pusher.wPrimeBal.toFixed(0)} / 20000)`
  );
  assert.ok(
    pusher.distance > slowerBlocker.distance + 1.5,
    `Pusher cleanly overtook slower blocker through tight seam (pusher=${pusher.distance.toFixed(1)}m vs blocker=${slowerBlocker.distance.toFixed(1)}m)`
  );
});

test('Closed-loop 3D sprint train move-up: train formed 22m back in a dense peloton sacrifices modest watts to push through to the front with zero clipping', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { updateWPrimeBalance } = await import('./physiology.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const route = FLAT_50KM_ROUTE;
  const spline = new CourseSpline3D(route);
  const solver3d = new PackPositioning3D();
  const coord = createSprintTrainCoordinatorState(false);

  // Dense 12-rider cruising peloton spanning from 46500m (pack front) down to 46478m across the road
  const packRiders: RiderState[] = [];
  const packLanes = [-2.0, -1.0, 0.0, 1.0, 2.0, -1.5, -0.5, 0.5, 1.5, -1.8, 0.0, 1.8];
  for (let i = 0; i < 12; i++) {
    const row = Math.floor(i / 3);
    const d = 46500 - row * 5.0 - (i % 3) * 0.6;
    const laneM = packLanes[i];
    packRiders.push(
      makeRider({
        id: `pack-${i}`,
        team: `Rival-${i % 3}`,
        criticalPower: 380,
        speed: 13.4,
        distance: d,
        lane3dM: laneM,
        targetRole: 'draft',
        power: 280,
        targetPower: 280,
        desiredPowerWatts: 280,
      })
    );
  }

  // Player 3-man sprint train starts ~22m behind pack front (46476-46480)
  const milan = makeRider({
    id: 'milan',
    name: 'Milan',
    team: 'Lidl-Trek',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    maxSprintPower: 1750,
    criticalPower: 410,
    wPrimeMax: 24000,
    wPrimeBal: 24000,
    speed: 13.4,
    distance: 46476,
    lane3dM: 0.4,
  });
  const pedersen = makeRider({
    id: 'pedersen',
    name: 'Pedersen',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 1,
    maxSprintPower: 1520,
    criticalPower: 430,
    wPrimeMax: 23000,
    wPrimeBal: 23000,
    speed: 13.4,
    distance: 46478,
    lane3dM: 0.7,
  });
  const ayuso = makeRider({
    id: 'ayuso',
    name: 'Ayuso',
    team: 'Lidl-Trek',
    isUserTeam: true,
    teamRole: 'domestique',
    maxSprintPower: 1180,
    criticalPower: 435,
    wPrimeMax: 23000,
    wPrimeBal: 23000,
    speed: 13.4,
    distance: 46480,
    lane3dM: 1.0,
  });

  const trainRiders = [ayuso, pedersen, milan];
  const all = [...packRiders, ...trainRiders];

  const makeGroups = (): PelotonGroup[] => [
    {
      id: 'g-0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: packRiders[0].id,
      avgSpeed: 13.4,
      leadDistance: Math.max(...all.map((r) => r.distance)),
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const formRes = commandPlayerFormSprintTrain(coord, all, makeGroups(), 50000);
  assert.equal(formRes.ok, true);

  const dt = 0.05;
  let minOverlapLatSep = Infinity;
  let sawLeaderPushAboveCp = false;

  // Run 35 seconds (700 ticks) of full closed-loop peloton move-up
  for (let step = 0; step < 700; step++) {
    updateSprintTrains(coord, all, makeGroups(), route, dt, 100 + step * dt);

    for (const r of trainRiders) {
      if (r.id === 'milan') {
        // Player holds Pedersen's wheel smoothly (simulating player following their lead-out train up!)
        const gapToPedersen = pedersen.distance - milan.distance - BIKE_LENGTH;
        const speedDiff = pedersen.speed - milan.speed;
        const playerWatts =
          gapToPedersen > 0.45
            ? 460
            : gapToPedersen > 0.18
            ? 360
            : gapToPedersen > 0.02
            ? 250 + Math.max(0, speedDiff * 90)
            : 175;
        r.targetPower = playerWatts;
        r.power = playerWatts;
        r.desiredPowerWatts = playerWatts;
        r.posture = 'drops';
        continue;
      }
      const dir = evaluateSprintTrainAiDirective(r, all, coord, 50000)!;
      assert.ok(dir, `Train rider ${r.id} has active directive`);
      if (r.id === 'ayuso' && dir.targetPower > r.criticalPower * 1.03) {
        sawLeaderPushAboveCp = true;
      }
      r.targetPower = dir.targetPower;
      r.power = dir.targetPower;
      r.desiredPowerWatts = dir.targetPower;
      r.posture = dir.posture;
      r.targetRole = dir.role;
      r.followTargetId = dir.followTargetId ?? null;
    }

    for (const pr of packRiders) {
      pr.targetPower = 280;
      pr.power = 280;
      pr.desiredPowerWatts = 280;
    }

    applyBlockedPowerGovernor(all);

    for (const r of all) {
      if (packRiders.includes(r)) {
        // Steady 13.4 m/s peloton pack pace
        r.speed = 13.4;
        r.distance += 13.4 * dt;
      } else {
        const wRes = updateWPrimeBalance({
          currentWPrime: r.wPrimeBal,
          wPrimeMax: r.wPrimeMax,
          criticalPower: r.criticalPower,
          powerWatts: r.power,
          dtSeconds: dt,
          glycogenPercent: 95,
          drainMultiplier: 1.0,
        });
        r.wPrimeBal = wRes.newWPrime;
        const draft = r.id === 'ayuso' ? 0.08 : 0.44;
        const res = stepPhysics({
          speedMps: r.speed,
          powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts ?? 0)),
          totalMassKg: 80,
          gradient: 0,
          cdaBase: r.cdaBase,
          draftReduction: draft,
          posture: r.posture,
          dtSeconds: dt,
        });
        r.speed = res.nextSpeedMps;
        r.distance += res.distanceTraveledMeters;
      }
    }

    apply3DSoftWheelLockAndBlocking(all, dt);
    solver3d.update(all, spline, dt, 50000, false);

    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        if (packRiders.includes(all[i]) && packRiders.includes(all[j])) continue;
        const dz3d = Math.abs((all[i].dist3dM ?? all[i].distance) - (all[j].dist3dM ?? all[j].distance));
        if (dz3d < 1.35) {
          const dLat = Math.abs((all[i].lane3dM ?? 0) - (all[j].lane3dM ?? 0));
          if (dLat < minOverlapLatSep) minOverlapLatSep = dLat;
        }
      }
    }
  }

  const finalPackFront = Math.max(...packRiders.map((r) => r.distance));
  const ayusoGapToFront = finalPackFront - ayuso.distance;
  const milanGapToFront = finalPackFront - milan.distance;

  assert.equal(sawLeaderPushAboveCp, true, 'Train leader (Ayuso) sacrificed modest watts above CP to drive the train up');
  assert.ok(
    ayusoGapToFront <= 5.0,
    `Train leader drove the train from 18m back all the way up to the peloton front (final gap=${ayusoGapToFront.toFixed(1)}m)`
  );
  assert.ok(
    milanGapToFront <= 11.5 && ayuso.distance > milan.distance + 3.0,
    `Milan moved up cleanly behind his assembled train (milanGap=${milanGapToFront.toFixed(1)}m, ayuso-milan=${(ayuso.distance - milan.distance).toFixed(1)}m)`
  );
  assert.ok(
    minOverlapLatSep >= 0.43,
    `Hard Core frame separation stays solid during dense peloton move-up (minOverlapLatSep=${minOverlapLatSep.toFixed(3)}m)`
  );
});

test('Sprint train strictly grabs only teammates in the sprinter\'s current group (never breakaway ahead or dropped group behind)', () => {
  const coord = createSprintTrainCoordinatorState(false);

  const vacekBreakaway = makeRider({
    id: 'vacek',
    name: 'Vacek',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46590, // 90m ahead in breakaway group
    speed: 14.0,
    criticalPower: 430,
  });
  const rivalBreakaway = makeRider({
    id: 'rival-brk',
    team: 'Rival',
    distance: 46592,
    speed: 14.0,
  });

  const pedersenPeloton = makeRider({
    id: 'pedersen',
    name: 'Pedersen',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 1,
    distance: 46502,
    speed: 13.5,
    criticalPower: 430,
    maxSprintPower: 1520,
  });
  const milanPeloton = makeRider({
    id: 'milan',
    name: 'Milan',
    team: 'Lidl-Trek',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 46500,
    speed: 13.5,
    criticalPower: 410,
    maxSprintPower: 1750,
  });
  const rivalPeloton = makeRider({
    id: 'rival-pel',
    team: 'Rival',
    distance: 46504,
    speed: 13.5,
  });

  const cicconeDropped = makeRider({
    id: 'ciccone',
    name: 'Ciccone',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46455, // 45m behind in chased/dropped group
    speed: 12.8,
    criticalPower: 420,
  });

  const all = [
    vacekBreakaway,
    rivalBreakaway,
    pedersenPeloton,
    milanPeloton,
    rivalPeloton,
    cicconeDropped,
  ];
  const groups: PelotonGroup[] = [
    {
      id: 'g-break',
      name: 'Breakaway',
      riderIds: ['vacek', 'rival-brk'],
      leaderId: 'rival-brk',
      avgSpeed: 14.0,
      leadDistance: 46592,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
    {
      id: 'g-peloton',
      name: 'Peloton',
      riderIds: ['rival-pel', 'pedersen', 'milan'],
      leaderId: 'rival-pel',
      avgSpeed: 13.5,
      leadDistance: 46504,
      gapToNextAheadMeters: 88,
      gapToNextAheadSeconds: 6.5,
    },
    {
      id: 'g-chase',
      name: 'Dropped',
      riderIds: ['ciccone'],
      leaderId: 'ciccone',
      avgSpeed: 12.8,
      leadDistance: 46455,
      gapToNextAheadMeters: 45,
      gapToNextAheadSeconds: 3.5,
    },
  ];

  const res = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(res.ok, true, 'Forms train with teammates in sprinter\'s current group');
  assert.equal(res.trainDepth, 2, 'Train includes ONLY the 2 teammates in the sprinter\'s current group');

  const train = coord.activeTrains['Lidl-Trek'];
  assert.ok(train);
  assert.deepEqual(train.riderIds, ['pedersen', 'milan']);
  assert.equal(vacekBreakaway.sprintTrainStatus ?? 'IDLE', 'IDLE', 'Breakaway teammate is never pulled into sprint train');
  assert.equal(cicconeDropped.sprintTrainStatus ?? 'IDLE', 'IDLE', 'Dropped-group teammate is never pulled into sprint train');
});

test('Dynamic group-based Sprint Train caps at 3 riders (top 2 helpers + sprinter) ignoring legacy checkboxes and leaving extras IDLE', () => {
  const milan = makeRider({
    id: 'user-milan',
    name: 'Milan',
    team: 'Lidl-Trek',
    isUserTeam: true,
    isPlayer: true,
    distance: 46500,
    speed: 13.6,
    criticalPower: 410,
    maxSprintPower: 1750,
  });
  const pedersen = makeRider({
    id: 'user-pedersen',
    name: 'Pedersen',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46502,
    speed: 13.6,
    criticalPower: 430,
    maxSprintPower: 1520,
  });
  const simmons = makeRider({
    id: 'user-simmons',
    name: 'Simmons',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'protect-leader',
    distance: 46504,
    speed: 13.6,
    criticalPower: 425,
    maxSprintPower: 1350,
  });
  const ciccone = makeRider({
    id: 'user-ciccone',
    name: 'Ciccone',
    team: 'Lidl-Trek',
    isUserTeam: true,
    stageJob: 'protect-leader',
    distance: 46506,
    speed: 13.6,
    criticalPower: 415,
    maxSprintPower: 1050,
  });
  const rival = makeRider({
    id: 'rival-1',
    team: 'Rival',
    distance: 46508,
    speed: 13.6,
  });

  const all = [milan, pedersen, simmons, ciccone, rival];
  const groups: PelotonGroup[] = [
    {
      id: 'g-0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'rival-1',
      avgSpeed: 13.6,
      leadDistance: 46508,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // Legacy opt-in arguments are ignored; only Designated Sprinter is kept and up to 2 top group helpers join
  applyPreRaceSprintTrainSelectionToSquad(
    all,
    'milan',
    ['pedersen'],
    ['milan', 'pedersen']
  );

  assert.equal(milan.isProtectedSprinter, true);

  const coord = createSprintTrainCoordinatorState(false);
  const res = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(res.ok, true);
  assert.equal(res.disbanded, false);
  assert.equal(res.trainDepth, 3, 'Caps player sprint train at 3 riders (top 2 helpers + sprinter)');
  assert.deepEqual(
    coord.activeTrains['Lidl-Trek']?.riderIds,
    ['user-simmons', 'user-pedersen', 'user-milan'],
    'Auto-orders top 2 helpers ascending by sprint punch (Simmons -> Pedersen -> Milan)'
  );
  assert.equal(ciccone.sprintTrainStatus ?? 'IDLE', 'IDLE', 'Extra 4th teammate stays IDLE');

  // Hitting Form Train a second time toggles Disband and releases everyone back to IDLE
  const disbandRes = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(disbandRes.ok, true);
  assert.equal(disbandRes.disbanded, true);
  assert.equal(coord.activeTrains['Lidl-Trek'], undefined, 'Disband removes active player train');
  assert.equal(coord.playerManuallyDisbanded, true, 'Disband sets suppression flag');
  for (const r of [milan, pedersen, simmons, ciccone]) {
    assert.equal(r.sprintTrainStatus ?? 'IDLE', 'IDLE', `Disbanded rider ${r.id} returns cleanly to IDLE`);
  }

  // Auto-trigger respects manual Disband and does not immediately re-form the player train
  for (const r of all) r.distance += 2200; // 48700m (1.3km to go)
  groups[0].leadDistance = 48708;
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.1, 100);
  assert.equal(
    coord.activeTrains['Lidl-Trek'],
    undefined,
    'Manually disbanded player train does not auto-reform'
  );
});

test('Auto Protected Sprinter picks top sprinter in group even when player rides GC climber, and dropped helpers are pruned cleanly', () => {
  const cicconePlayer = makeRider({
    id: 'user-ciccone',
    name: 'Ciccone',
    team: 'Lidl-Trek',
    isUserTeam: true,
    isPlayer: true,
    distance: 46500,
    speed: 13.6,
    criticalPower: 415,
    maxSprintPower: 1050,
  });
  const milan = makeRider({
    id: 'user-milan',
    name: 'Milan',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46502,
    speed: 13.6,
    criticalPower: 410,
    maxSprintPower: 1750,
  });
  const pedersen = makeRider({
    id: 'user-pedersen',
    name: 'Pedersen',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46504,
    speed: 13.6,
    criticalPower: 430,
    maxSprintPower: 1520,
  });
  const simmons = makeRider({
    id: 'user-simmons',
    name: 'Simmons',
    team: 'Lidl-Trek',
    isUserTeam: true,
    distance: 46506,
    speed: 13.6,
    criticalPower: 425,
    maxSprintPower: 1350,
  });
  const rival = makeRider({ id: 'rival-1', team: 'Rival', distance: 46508, speed: 13.6 });

  const all = [cicconePlayer, milan, pedersen, simmons, rival];
  // Leave protectedSprinterId undefined ("Auto (Top Sprint)")
  applyPreRaceSprintTrainSelectionToSquad(all, undefined);

  const groups: PelotonGroup[] = [
    {
      id: 'g-0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'rival-1',
      avgSpeed: 13.6,
      leadDistance: 46508,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const coord = createSprintTrainCoordinatorState(false);
  const res = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(res.ok, true);
  const train = coord.activeTrains['Lidl-Trek'];
  assert.ok(train);
  assert.equal(train.protectedSprinterId, 'user-milan', 'Auto-picks top sprinter Milan instead of GC climber Ciccone');
  assert.deepEqual(train.riderIds, ['user-simmons', 'user-pedersen', 'user-milan'], '3-rider max selects top 2 helpers + sprinter');

  // Case 2: Simmons drops 45m behind into Group 2 mid-run-in -> pruned from active train so Look-Back never stalls!
  simmons.distance = milan.distance - 45;
  const splitGroups: PelotonGroup[] = [
    {
      id: 'g-0',
      name: 'Peloton',
      riderIds: ['rival-1', 'user-pedersen', 'user-milan', 'user-ciccone'],
      leaderId: 'rival-1',
      avgSpeed: 13.8,
      leadDistance: 46508,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
    {
      id: 'g-1',
      name: 'Dropped',
      riderIds: ['user-simmons'],
      leaderId: 'user-simmons',
      avgSpeed: 12.2,
      leadDistance: simmons.distance,
      gapToNextAheadMeters: 45,
      gapToNextAheadSeconds: 3.5,
    },
  ];
  updateSprintTrains(coord, all, splitGroups, FLAT_50KM_ROUTE, 0.2, 120);
  assert.deepEqual(
    coord.activeTrains['Lidl-Trek']?.riderIds,
    ['user-pedersen', 'user-milan'],
    'Dropped helper in Group 2 is pruned so train stays strictly within sprinter\'s current group'
  );
  assert.equal(simmons.sprintTrainStatus, 'IDLE', 'Pruned dropped rider returns cleanly to IDLE');
});

test('Closed-loop 3D bump resilience: active sprint train resists lateral bumping & intermediate wheel-stealing without separating or clipping', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const route = FLAT_50KM_ROUTE;
  const spline = new CourseSpline3D(route);
  const solver3d = new PackPositioning3D();
  const coord = createSprintTrainCoordinatorState(false);

  // Assemble a 3-rider AI sprint train in the right lane (+2.1m) at 1.3km to go (PULLING phase)
  const dom = makeRider({
    id: 't-dom',
    name: 'Train Domestique',
    team: 'Alpecin',
    distance: 48700.0,
    speed: 14.4,
    criticalPower: 430,
    maxSprintPower: 1280,
    lane3dM: 2.1,
  });
  const lo = makeRider({
    id: 't-lo',
    name: 'Train Leadout',
    team: 'Alpecin',
    stageJob: 'lead-out',
    leadOutOrder: 1,
    distance: 48700.0 - BIKE_LENGTH - 0.38,
    speed: 14.4,
    criticalPower: 425,
    maxSprintPower: 1500,
    lane3dM: 2.1,
  });
  const spr = makeRider({
    id: 't-spr',
    name: 'Train Sprinter',
    team: 'Alpecin',
    isProtectedSprinter: true,
    distance: 48700.0 - 2 * BIKE_LENGTH - 0.76,
    speed: 14.4,
    criticalPower: 410,
    maxSprintPower: 1740,
    lane3dM: 2.1,
  });

  // Slower rival peloton riders positioned directly alongside the intermediate gaps of the train,
  // repeatedly nudging/drifting toward the train's lane (+1.62m .. +1.78m) to test bump & wheel-steal resistance!
  const bumpers: RiderState[] = [
    makeRider({
      id: 'bump-gap-1',
      team: 'Rival-A',
      distance: 48700.0 - BIKE_LENGTH * 0.52,
      speed: 13.7,
      criticalPower: 380,
      lane3dM: 1.58,
      targetRole: 'draft',
    }),
    makeRider({
      id: 'bump-gap-2',
      team: 'Rival-B',
      distance: 48700.0 - BIKE_LENGTH * 1.55,
      speed: 13.7,
      criticalPower: 380,
      lane3dM: 1.56,
      targetRole: 'draft',
    }),
    makeRider({
      id: 'bump-ahead',
      team: 'Rival-C',
      distance: 48702.6,
      speed: 13.8,
      criticalPower: 390,
      lane3dM: 1.72,
      targetRole: 'draft',
    }),
    makeRider({
      id: 'pack-anchor',
      team: 'Rival-D',
      distance: 48704.8,
      speed: 14.1,
      criticalPower: 400,
      lane3dM: 0.4,
      targetRole: 'pull',
    }),
  ];

  const trainRiders = [dom, lo, spr];
  const all = [...bumpers, ...trainRiders];
  const makeGroups = (): PelotonGroup[] => [
    {
      id: 'g-0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'pack-anchor',
      avgSpeed: 14.1,
      leadDistance: Math.max(...all.map((r) => r.distance)),
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const dt = 0.05;
  let maxObservedGap01 = 0;
  let maxObservedGap12 = 0;
  let everLookBackDisconnected = false;
  let everHijackedWheelLock = false;
  let minOverlapLatSep = Infinity;

  // Run 12 seconds (240 ticks) of closed-loop physics + 3D pack positioning while rivals jostle beside the train
  for (let step = 0; step < 240; step++) {
    updateSprintTrains(coord, all, makeGroups(), route, dt, 200 + step * dt);
    const train = coord.activeTrains['Alpecin'];
    assert.ok(train, 'Alpecin sprint train remains active');

    for (const r of trainRiders) {
      const dir = evaluateSprintTrainAiDirective(r, all, coord, 50000)!;
      assert.ok(dir, `Train rider ${r.id} has directive`);
      r.targetPower = dir.targetPower;
      r.power = dir.targetPower;
      r.desiredPowerWatts = dir.targetPower;
      r.posture = dir.posture;
      r.targetRole = dir.role;
      r.followTargetId = dir.followTargetId ?? null;
    }

    for (const b of bumpers) {
      b.targetPower = b.id === 'pack-anchor' ? 350 : 285;
      b.power = b.targetPower;
      b.desiredPowerWatts = b.targetPower;
      b.posture = 'drops';
    }

    // Periodically inject lateral peloton surges beside the train's intermediate gaps
    if (step === 20 || step === 70 || step === 130) {
      bumpers[0].distance = (dom.distance + lo.distance) * 0.5;
      bumpers[1].distance = (lo.distance + spr.distance) * 0.5;
    }

    applyBlockedPowerGovernor(all);

    for (const r of all) {
      const isTrainFollower = r.id === 't-lo' || r.id === 't-spr';
      const draft = isTrainFollower ? 0.46 : r.id === 't-dom' ? 0.06 : 0.34;
      const res = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts ?? 0)),
        totalMassKg: 80,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: draft,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = res.nextSpeedMps;
      r.distance += res.distanceTraveledMeters;
    }

    apply3DSoftWheelLockAndBlocking(all, dt);
    if (lo.isWheelLocked3D && lo.wheelLockLeaderId !== 't-dom') {
      everHijackedWheelLock = true;
    }
    if (spr.isWheelLocked3D && spr.wheelLockLeaderId !== 't-lo') {
      everHijackedWheelLock = true;
    }

    solver3d.update(all, spline, dt, 50000, false);

    const gap01 = dom.distance - lo.distance - BIKE_LENGTH;
    const gap12 = lo.distance - spr.distance - BIKE_LENGTH;
    if (gap01 > maxObservedGap01) maxObservedGap01 = gap01;
    if (gap12 > maxObservedGap12) maxObservedGap12 = gap12;
    if (train.lookBackWaiting) everLookBackDisconnected = true;

    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const dz3d = Math.abs((all[i].dist3dM ?? all[i].distance) - (all[j].dist3dM ?? all[j].distance));
        if (dz3d < 1.35) {
          const dLat = Math.abs((all[i].lane3dM ?? 0) - (all[j].lane3dM ?? 0));
          if (dLat < minOverlapLatSep) minOverlapLatSep = dLat;
        }
      }
    }
  }

  assert.equal(everHijackedWheelLock, false, 'Trailing train riders never soft-wheel-lock onto bumped non-train rivals');
  assert.equal(everLookBackDisconnected, false, 'Bumped sprint train never separates into Look-Back disconnect');
  assert.ok(
    maxObservedGap01 < 1.45 && maxObservedGap12 < 1.45,
    `Train wheel gaps stay tightly locked under lateral bumping (maxGap01=${maxObservedGap01.toFixed(2)}m, maxGap12=${maxObservedGap12.toFixed(2)}m)`
  );
  assert.ok(
    minOverlapLatSep >= 0.43,
    `Zero Hard-Core frame clipping during lateral bumping (minOverlapLatSep=${minOverlapLatSep.toFixed(3)}m)`
  );
});

test('Assembly watt-tax surge: FORMING_TRAIN riders revert to ~125% CP cap while W\' > 30%, cap at 100% CP when low, and pay <=30W seam tax', async () => {
  const { applyBlockedPowerGovernor } = await import('./drafting.ts');
  const coord = createSprintTrainCoordinatorState(false);
  const spr = makeRider({
    id: 'spr',
    team: 'User Squad',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 46500,
    speed: 14.2,
    criticalPower: 400,
    maxSprintPower: 1700,
    wPrimeMax: 22000,
    wPrimeBal: 20000,
  });
  const dom = makeRider({
    id: 'dom',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46482, // 18m behind sprinter, stuck in pack traffic
    speed: 13.8,
    criticalPower: 410,
    maxSprintPower: 1250,
    wPrimeMax: 22000,
    wPrimeBal: 18000, // 81.8% W'
    draftBenefit: 0.1,
    lane3dM: 0.48,
  });
  const packBlocker = makeRider({
    id: 'blk',
    team: 'Rival',
    distance: 46484.3, // inside seam scan
    speed: 13.4,
    lane3dM: 0.0,
    power: 250,
    targetPower: 250,
    desiredPowerWatts: 250,
  });

  const all = [spr, dom, packBlocker];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'spr',
      avgSpeed: 14.2,
      leadDistance: 46500,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const formRes = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(formRes.ok, true);
  assert.equal(dom.sprintTrainStatus, 'FORMING_TRAIN');

  // Fresh W' (> 30%): dom surges calmly up to ~125% CP
  const freshDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.ok(
    freshDir.targetPower > dom.criticalPower * 1.03 &&
      freshDir.targetPower <= Math.round(dom.criticalPower * SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO) + 1,
    `Fresh forming teammate stays capped around ~125% CP (got ${freshDir.targetPower}W vs CP ${dom.criticalPower}W)`
  );

  // Seam traffic push-through tax while FORMING_TRAIN is lowered to <= 30W
  dom.power = freshDir.targetPower;
  dom.desiredPowerWatts = freshDir.targetPower;
  applyBlockedPowerGovernor([packBlocker, dom]);
  assert.ok(
    (dom.trafficPushTaxWatts ?? 0) <= 30,
    `FORMING_TRAIN seam push-through tax capped at <= 30W (got ${dom.trafficPushTaxWatts}W)`
  );

  // Depleted W' (<= 30%): dom stops burning W' and caps cleanly at 100% CP
  dom.wPrimeBal = Math.round(dom.wPrimeMax * (SPRINT_TRAIN_FORM_SURGE_MIN_WPRIME_RATIO - 0.02));
  const lowWPrimeDir = evaluateSprintTrainAiDirective(dom, all, coord, 50000)!;
  assert.ok(
    lowWPrimeDir.targetPower <= dom.criticalPower + 1,
    `Once W' hits 30% floor, forming teammate caps at 100% CP (got ${lowWPrimeDir.targetPower}W vs CP ${dom.criticalPower}W)`
  );
});

test('Commit-on-Pull retains teammates connected within ~6m of the train chain and releases disconnected stragglers to IDLE', () => {
  const coord = createSprintTrainCoordinatorState(false);
  const spr = makeRider({
    id: 'spr',
    team: 'User Squad',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 46500,
    speed: 14.5,
    criticalPower: 390,
    maxSprintPower: 1700,
  });
  const lo1 = makeRider({
    id: 'lo1',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46503.5, // 3.5m ahead of spr -> connected
    speed: 14.5,
    criticalPower: 410,
    maxSprintPower: 1480,
  });
  const domNear = makeRider({
    id: 'dom-near',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46508.5, // 5.0m ahead of lo1 -> connected via chain (<= 6m)
    speed: 14.5,
    criticalPower: 425,
    maxSprintPower: 1220,
  });
  const domStraggler = makeRider({
    id: 'dom-far',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46482, // 18m behind spr -> excluded by 3-rider cap (or released if straggling)
    speed: 14.0,
    criticalPower: 420,
    maxSprintPower: 1100,
  });

  const all = [spr, lo1, domNear, domStraggler];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'dom-near',
      avgSpeed: 14.5,
      leadDistance: 46508.5,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // With 3 total riders (spr + lo1 + domStraggler), domStraggler joins FORMING_TRAIN at -18m, then Pull releases them
  const threeAll = [spr, lo1, domStraggler];
  const threeGroups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: threeAll.map((r) => r.id),
      leaderId: 'lo1',
      avgSpeed: 14.5,
      leadDistance: 46503.5,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];
  const formRes = commandPlayerFormSprintTrain(coord, threeAll, threeGroups, 50000);
  assert.equal(formRes.ok, true);
  assert.equal(formRes.trainDepth, 3);

  const hudBeforePull = getPlayerSprintTrainHudStatus(coord, threeAll, 50000);
  assert.equal(hudBeforePull.connectedCount, 2, 'HUD reports 2/3 connected riders ready before Pull');
  assert.equal(hudBeforePull.canFullGas, true);

  const pullRes = commandPlayerFullGasSprintTrain(coord, threeAll, 50000);
  assert.equal(pullRes.ok, true);
  assert.equal(pullRes.committedDepth, 2, 'Commits with the 2 connected riders');
  assert.equal(pullRes.releasedStragglers, 1, 'Releases the 1 disconnected straggler');
  assert.deepEqual(
    coord.activeTrains['User Squad']?.riderIds,
    ['lo1', 'spr'],
    'Committed train preserves connected order with helper ahead of sprinter'
  );
  assert.equal(domStraggler.sprintTrainStatus, 'IDLE', 'Disconnected straggler returns immediately to IDLE');
  void domNear;

  // Also verify Pull rejects if NO teammate is within 6m of the Designated Sprinter
  commandPlayerDisbandSprintTrain(coord, all);
  lo1.distance = 46470;
  domNear.distance = 46468;
  domStraggler.distance = 46465;
  commandPlayerFormSprintTrain(coord, all, groups, 50000);
  const { connectedIds } = getConnectedSprintTrainRiderIds(
    coord.activeTrains['User Squad']!,
    new Map(all.map((r) => [r.id, r])),
    SPRINT_TRAIN_CONNECT_CHAIN_GAP_M
  );
  assert.deepEqual(connectedIds, ['spr']);
  const failPull = commandPlayerFullGasSprintTrain(coord, all, 50000);
  assert.equal(failPull.ok, false, 'Refuses to commit Pull when fewer than 2 riders are connected');
});

test('Peloton and rival sprinters actively respond when a 3-man player train starts pulling at 3.5km to go', async () => {
  const { updateAiRiderDecisions } = await import('./ai.ts');
  const coord = createSprintTrainCoordinatorState(false);

  // 3-man user train pulling hard at 3.5km to go (46,500m / 50,000m)
  const dom = makeRider({
    id: 'u-dom',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46514,
    speed: 16.0,
    criticalPower: 420,
    maxSprintPower: 1240,
    lane3dM: 0.78 * 2.75,
  });
  const lo1 = makeRider({
    id: 'u-lo1',
    team: 'User Squad',
    isUserTeam: true,
    distance: 46511.8,
    speed: 16.0,
    criticalPower: 410,
    maxSprintPower: 1460,
    lane3dM: 0.78 * 2.75,
  });
  const spr = makeRider({
    id: 'u-spr',
    team: 'User Squad',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 46509.6,
    speed: 16.0,
    criticalPower: 395,
    maxSprintPower: 1700,
    lane3dM: 0.78 * 2.75,
  });

  // Rival sprinter (solo, no active team train) + general peloton rival slightly gapped behind pulling train
  const rivalSprinter = makeRider({
    id: 'r-spr',
    team: 'Rival Solo',
    teamRole: 'leader',
    isProtectedSprinter: true,
    distance: 46503.0,
    speed: 14.5,
    criticalPower: 390,
    maxSprintPower: 1620,
    wPrimeMax: 22000,
    wPrimeBal: 20000,
    draftBenefit: 0.15,
  });
  const pelotonRider = makeRider({
    id: 'p-1',
    team: 'Peloton Squad',
    teamRole: 'domestique',
    distance: 46500.0, // ~9.6m behind tail of pulling train
    speed: 14.4,
    criticalPower: 385,
    maxSprintPower: 1180,
    wPrimeMax: 22000,
    wPrimeBal: 19500,
    draftBenefit: 0.12,
  });

  const all = [dom, lo1, spr, rivalSprinter, pelotonRider];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'u-dom',
      avgSpeed: 15.1,
      leadDistance: 46514,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  commandPlayerFormSprintTrain(coord, all, groups, 50000);
  const pullRes = commandPlayerFullGasSprintTrain(coord, all, 50000);
  assert.equal(pullRes.ok, true);

  // Tick sprint train coordinator at 3.5km to go
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.2, 200);

  assert.equal(coord.pullingTrainTeam, 'User Squad', 'Coordinator broadcasts active pulling train team');
  assert.ok((coord.pullingTrainSpeedMps ?? 0) >= 15.8, 'Coordinator broadcasts live pulling train speed');
  assert.equal(
    rivalSprinter.sprintTrainStatus,
    'WHEEL_SURFING',
    'Rival sprinter immediately locks onto WHEEL_SURFING behind pulling train at 3.5km to go'
  );
  assert.equal(rivalSprinter.sprintTrainSurfTargetTeam, 'User Squad');

  const surfDir = evaluateSprintTrainAiDirective(rivalSprinter, all, coord, 50000)!;
  assert.ok(
    surfDir && surfDir.targetPower > rivalSprinter.criticalPower * 1.05,
    `Wheel-surfing rival sprinter surges above threshold to latch onto train wheel (got ${surfDir?.targetPower}W)`
  );

  // General peloton rider in the same group matches the pulling train's surge instead of capping at 90% CP
  const packDecision = updateAiRiderDecisions(
    pelotonRider,
    all,
    groups,
    0.2,
    undefined,
    undefined,
    undefined,
    1.0,
    undefined,
    coord
  );
  assert.ok(
    packDecision.targetPower >= pelotonRider.criticalPower * 1.08,
    `Peloton rider surges above threshold to match pulling train at 3.5km to go (got ${packDecision.targetPower}W vs CP ${pelotonRider.criticalPower}W)`
  );
});

test('Closed-loop 3D sprinter & wheel-surfer wheel-hold: surfing up through traffic keeps sprinter glued behind lead-out without getting bumped off-wheel', async () => {
  const { stepPhysics } = await import('./physics.ts');
  const { applyBlockedPowerGovernor, apply3DSoftWheelLockAndBlocking } = await import('./drafting.ts');
  const { PackPositioning3D } = await import('./render3d/packPositioning3d.ts');
  const { CourseSpline3D } = await import('./render3d/courseSpline3d.ts');

  const route = FLAT_50KM_ROUTE;
  const spline = new CourseSpline3D(route);
  const solver3d = new PackPositioning3D();
  const coord = createSprintTrainCoordinatorState(false);

  // 3-rider train surfing up from mid-pack (47800m = 2.2km to go) + rival WHEEL_SURFING sprinter tucked behind
  const dom = makeRider({
    id: 'surf-dom',
    team: 'Sprint U',
    criticalPower: 425,
    maxSprintPower: 1220,
    speed: 14.0,
    distance: 47805.0,
    lane3dM: 1.9,
  });
  const lo = makeRider({
    id: 'surf-lo',
    team: 'Sprint U',
    stageJob: 'lead-out',
    leadOutOrder: 1,
    criticalPower: 420,
    maxSprintPower: 1480,
    speed: 14.0,
    distance: 47805.0 - BIKE_LENGTH - 0.35,
    lane3dM: 1.9,
  });
  const spr = makeRider({
    id: 'surf-spr',
    team: 'Sprint U',
    isProtectedSprinter: true,
    criticalPower: 400,
    maxSprintPower: 1720,
    speed: 14.0,
    distance: 47805.0 - 2 * BIKE_LENGTH - 0.70,
    lane3dM: 1.9,
  });
  const rivalSurfer = makeRider({
    id: 'surf-rival',
    team: 'Solo Rival',
    teamRole: 'leader',
    isProtectedSprinter: true,
    criticalPower: 405,
    maxSprintPower: 1650,
    speed: 14.0,
    distance: 47805.0 - 3 * BIKE_LENGTH - 1.15,
    lane3dM: 1.85,
  });

  // Pack blockers placed right along the surfing path + elbows beside the sprinter's lead-out wheel
  const blockers = [
    makeRider({ id: 'blk-0', team: 'Pack-A', speed: 13.5, distance: 47809.5, lane3dM: 1.95, targetRole: 'draft' }),
    makeRider({ id: 'blk-1', team: 'Pack-B', speed: 13.5, distance: 47815.0, lane3dM: 1.75, targetRole: 'draft' }),
    makeRider({ id: 'blk-2', team: 'Pack-C', speed: 13.6, distance: spr.distance + 0.8, lane3dM: 1.55, targetRole: 'draft' }),
    makeRider({ id: 'blk-3', team: 'Pack-D', speed: 13.6, distance: rivalSurfer.distance + 0.8, lane3dM: 1.50, targetRole: 'draft' }),
  ];

  const all = [...blockers, dom, lo, spr, rivalSurfer];
  const makeGroups = (): PelotonGroup[] => [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'blk-1',
      avgSpeed: 13.7,
      leadDistance: Math.max(...all.map((r) => r.distance)),
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const dt = 0.05;
  let maxSprinterLatErr = 0;
  let maxSurferLatErr = 0;

  for (let step = 0; step < 360; step++) {
    updateSprintTrains(coord, all, makeGroups(), route, dt, 300 + step * dt);

    for (const r of [dom, lo, spr, rivalSurfer]) {
      const dir = evaluateSprintTrainAiDirective(r, all, coord, 50000);
      if (dir) {
        r.targetPower = dir.targetPower;
        r.power = dir.targetPower;
        r.desiredPowerWatts = dir.targetPower;
        r.posture = dir.posture;
        r.targetRole = dir.role;
        r.followTargetId = dir.followTargetId ?? null;
      }
    }

    for (const b of blockers) {
      b.speed = 13.5;
      b.distance += 13.5 * dt;
      b.power = 260;
      b.targetPower = 260;
      b.desiredPowerWatts = 260;
    }

    applyBlockedPowerGovernor(all);

    for (const r of [dom, lo, spr, rivalSurfer]) {
      const draft = r.id === 'surf-dom' ? 0.06 : 0.44;
      const res = stepPhysics({
        speedMps: r.speed,
        powerWatts: Math.max(0, r.power - (r.trafficPushTaxWatts ?? 0)),
        totalMassKg: 80,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: draft,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.speed = res.nextSpeedMps;
      r.distance += res.distanceTraveledMeters;
    }

    apply3DSoftWheelLockAndBlocking(all, dt);
    solver3d.update(all, spline, dt, 50000, false);

    maxSprinterLatErr = Math.max(maxSprinterLatErr, Math.abs((spr.lane3dM ?? 0) - (lo.lane3dM ?? 0)));
    maxSurferLatErr = Math.max(maxSurferLatErr, Math.abs((rivalSurfer.lane3dM ?? 0) - (spr.lane3dM ?? 0)));
  }

  assert.ok(
    lo.distance - spr.distance - BIKE_LENGTH <= 1.25 && maxSprinterLatErr <= 0.70,
    `Team sprinter stays locked on lead-out wheel while surfing blockers (gap=${(lo.distance - spr.distance - BIKE_LENGTH).toFixed(2)}m, maxLat=${maxSprinterLatErr.toFixed(2)}m)`
  );
  assert.ok(
    spr.distance - rivalSurfer.distance - BIKE_LENGTH <= 1.55 && maxSurferLatErr <= 0.78,
    `Wheel-surfing sprinter holds train tail wheel without getting bumped off in traffic (gap=${(spr.distance - rivalSurfer.distance - BIKE_LENGTH).toFixed(2)}m, maxLat=${maxSurferLatErr.toFixed(2)}m)`
  );
  assert.ok(
    spr.distance > blockers[1].distance + 1.5,
    `Whole train and surfing sprinter successfully advance past pack blockers (spr=${spr.distance.toFixed(1)}m > blk1=${blockers[1].distance.toFixed(1)}m)`
  );
});

test('Form Train positional effort: only riders behind their target slot surge up to 125% CP while riders at or ahead hold their spot (<=100% CP)', () => {
  const coord = createSprintTrainCoordinatorState(false);

  // Sprinter at 46500 (anchored slot 2), Domestique ahead at 46504.2 (at/slightly ahead of slot 0),
  // Lead-out behind at 46484 (18m behind slot 1, pushing through pack traffic).
  const spr = makeRider({
    id: 'pos-spr',
    team: 'Squad Pos',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 46500,
    speed: 14.0,
    criticalPower: 400,
    maxSprintPower: 1700,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
  });
  const domAhead = makeRider({
    id: 'pos-dom',
    team: 'Squad Pos',
    isUserTeam: true,
    distance: 46504.2, // right at/slightly ahead of slot 0 (targetZ = 46504.0)
    speed: 14.0,
    criticalPower: 420,
    maxSprintPower: 1200,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    trafficPushTaxWatts: 20, // even with pack traffic contact, must NOT surge to 125% when at/ahead of spot
  });
  const loBehind = makeRider({
    id: 'pos-lo',
    team: 'Squad Pos',
    isUserTeam: true,
    stageJob: 'lead-out',
    leadOutOrder: 1,
    distance: 46484, // 18m behind slot 1 (targetZ = 46502.0)
    speed: 13.8,
    criticalPower: 410,
    maxSprintPower: 1480,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    trafficPushTaxWatts: 18,
  });
  const packFront = makeRider({
    id: 'pack-front',
    team: 'Rival',
    distance: 46515, // pack front is 11m ahead
    speed: 14.0,
  });

  const all = [spr, domAhead, loBehind, packFront];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: 'pack-front',
      avgSpeed: 14.0,
      leadDistance: 46515,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const formRes = commandPlayerFormSprintTrain(coord, all, groups, 50000);
  assert.equal(formRes.ok, true);
  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.1, 100);

  const domDir = evaluateSprintTrainAiDirective(domAhead, all, coord, 50000)!;
  const loDir = evaluateSprintTrainAiDirective(loBehind, all, coord, 50000)!;
  const sprDir = evaluateSprintTrainAiDirective(spr, all, coord, 50000)!;

  assert.ok(
    domDir.targetPower <= domAhead.criticalPower,
    `Slot 0 already at/ahead of spot holds <= 100% CP (got ${domDir.targetPower}W vs CP ${domAhead.criticalPower}W)`
  );
  assert.ok(
    sprDir.targetPower <= spr.criticalPower,
    `Sprinter in-position holds spot at <= 100% CP (got ${sprDir.targetPower}W vs CP ${spr.criticalPower}W)`
  );
  assert.ok(
    loDir.targetPower > loBehind.criticalPower * 1.03 &&
      loDir.targetPower <= Math.round(loBehind.criticalPower * SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO) + 1,
    `Lead-out behind assigned slot surges up to ~125% CP to move into position (got ${loDir.targetPower}W vs CP ${loBehind.criticalPower}W)`
  );
});

const FLAT_50KM_WITH_BANNERS_ROUTE: CourseRoute = {
  ...FLAT_50KM_ROUTE,
  id: 'flat-50k-banners',
  banners: [
    {
      id: 'sprint-20k',
      type: 'sprint',
      distanceKm: 20,
      name: 'Town Square Sprint',
    },
    {
      id: 'sprint-32k',
      type: 'sprint',
      distanceKm: 32,
      name: 'Market Boulevard Sprint',
    },
  ],
};

test('Mid-race Sprint Banner unlocks Sprint Train within 5km only while points remain unclaimed', () => {
  const banners: CourseBanner[] = FLAT_50KM_WITH_BANNERS_ROUTE.banners!;
  const coord = createSprintTrainCoordinatorState();
  const spr = makeRider({
    id: 'p-spr',
    team: 'Player Squad',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    distance: 14800, // 5.2km before 20km banner -> still locked
  });
  const dom = makeRider({
    id: 'p-dom',
    team: 'Player Squad',
    isUserTeam: true,
    distance: 14802,
  });
  const all = [spr, dom];

  // > 5km out from mid-race banner (and > 10km from finish) -> locked
  const hudFar = getPlayerSprintTrainHudStatus(coord, all, 50000, 'sprint', banners);
  assert.equal(hudFar.unlocked, false);
  assert.equal(hudFar.canFormTrain, false);
  assert.equal(hudFar.targetKind, null);

  // Move inside 5km (4.8km before 20km banner) -> unlocked with 5 points places remaining
  spr.distance = 15200;
  dom.distance = 15202;
  const hudInWindow = getPlayerSprintTrainHudStatus(coord, all, 50000, 'sprint', banners);
  assert.equal(hudInWindow.unlocked, true);
  assert.equal(hudInWindow.canFormTrain, true);
  assert.equal(hudInWindow.targetKind, 'banner');
  assert.equal(hudInWindow.targetBannerName, 'Town Square Sprint');
  assert.equal(hudInWindow.bannerRemainingPointsPlaces, 5);
  assert.equal(Math.round(hudInWindow.distToTargetM), 4800);

  // 5 breakaway riders sweep all points at 20km -> Sprint Train locks with clear reason
  const breakaway = Array.from({ length: 5 }, (_, idx) =>
    makeRider({ id: `brk-${idx}`, team: `Break ${idx}`, distance: 20050 + idx })
  );
  const allWithBreak = [...all, ...breakaway];
  assert.equal(getSprintBannerRemainingPointsPlaces(banners[0], allWithBreak), 0);

  const hudClaimed = getPlayerSprintTrainHudStatus(coord, allWithBreak, 50000, 'sprint', banners);
  assert.equal(hudClaimed.unlocked, false);
  assert.equal(hudClaimed.canFormTrain, false);
  assert.equal(hudClaimed.bannerRemainingPointsPlaces, 0);
  assert.ok(
    hudClaimed.lockedReason?.includes('Town Square Sprint') &&
      hudClaimed.lockedReason?.toLowerCase().includes('claimed'),
    `Expected claimed lockedReason, got: ${hudClaimed.lockedReason}`
  );

  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: dom.id,
      avgSpeed: 13.5,
      leadDistance: dom.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];
  const formBlocked = commandPlayerFormSprintTrain(coord, allWithBreak, groups, 50000, 'sprint', banners);
  assert.equal(formBlocked.ok, false);
  assert.ok(formBlocked.reason?.includes('Town Square Sprint'));
});

test('Mid-race Sprint Banner train budgets to banner line, uses conservative pacing/28% peel-off, and respects 18% launch floor', () => {
  const banners: CourseBanner[] = FLAT_50KM_WITH_BANNERS_ROUTE.banners!;
  const coord = createSprintTrainCoordinatorState();
  const spr = makeRider({
    id: 'p-spr',
    name: 'Sprinter',
    team: 'Player Squad',
    isUserTeam: true,
    isPlayer: true,
    isProtectedSprinter: true,
    criticalPower: 380,
    maxSprintPower: 1600,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    distance: 16500, // 3.5km before 20km banner
    speed: 14.0,
  });
  const lo1 = makeRider({
    id: 'p-lo1',
    name: 'Pilot Fish',
    team: 'Player Squad',
    isUserTeam: true,
    criticalPower: 400,
    maxSprintPower: 1400,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    distance: 16502.15,
    speed: 14.0,
  });
  const lo0 = makeRider({
    id: 'p-lo0',
    name: 'Rouleur Lead',
    team: 'Player Squad',
    isUserTeam: true,
    criticalPower: 410,
    maxSprintPower: 1180,
    wPrimeMax: 22000,
    wPrimeBal: 22000,
    distance: 16504.3,
    speed: 14.0,
  });
  const rival = makeRider({ id: 'riv-1', team: 'Rival', distance: 16506, speed: 14.0 });
  const all = [lo0, lo1, spr, rival];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: rival.id,
      avgSpeed: 14.0,
      leadDistance: rival.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // Form mid-race Sprint Train
  const formRes = commandPlayerFormSprintTrain(coord, all, groups, 50000, 'sprint', banners);
  assert.equal(formRes.ok, true);
  assert.equal(formRes.targetKind, 'banner');
  assert.equal(formRes.bannerName, 'Town Square Sprint');

  const train = coord.activeTrains['Player Squad'];
  assert.ok(train);
  assert.equal(train.targetKind, 'banner');
  assert.equal(train.targetDistanceM, 20000);

  // Command Full Gas -> budgets pull slice against 20km banner (not 50km finish)
  const fullGasRes = commandPlayerFullGasSprintTrain(coord, all, 50000);
  assert.equal(fullGasRes.ok, true);
  assert.equal(fullGasRes.targetKind, 'banner');
  assert.ok(
    train.currentPullerSliceM > 1000 && train.currentPullerSliceM < 2500,
    `Expected banner-budgeted pull slice (~1.6km), got ${train.currentPullerSliceM}m`
  );

  // Conservative pacing comparison vs finish train at 2000m, 1000m, and 450m
  const finishTrain: TrainAnchor = { ...train, targetKind: 'finish', targetDistanceM: 50000 };
  const b2000 = computeDistanceBudgetedPullWatts(lo0, train, 2000);
  const f2000 = computeDistanceBudgetedPullWatts(lo0, finishTrain, 2000);
  assert.ok(b2000.targetPower <= f2000.targetPower, 'Banner >1.5km watts should be <= finish watts');

  const b1000 = computeDistanceBudgetedPullWatts(lo0, train, 1000);
  const f1000 = computeDistanceBudgetedPullWatts(lo0, finishTrain, 1000);
  assert.ok(b1000.targetPower < f1000.targetPower, 'Banner 1.0km watts should be more conservative than finish');

  const b450 = computeDistanceBudgetedPullWatts(lo0, train, 450);
  const f450 = computeDistanceBudgetedPullWatts(lo0, finishTrain, 450);
  assert.ok(b450.targetPower < f450.targetPower, 'Banner <600m lead-out should be capped below finish anaerobic burn');
  assert.ok(b450.targetPower <= Math.round(lo0.criticalPower * 1.48) + 1);

  // Earlier peel-off at 28% W' (above finish-line 13% W')
  lo0.wPrimeBal = lo0.wPrimeMax * (SPRINT_TRAIN_BANNER_PEEL_OFF_WPRIME_RATIO - 0.02); // 26% W'
  updateSprintTrains(coord, all, groups, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 200);
  assert.equal(lo0.sprintTrainStatus, 'PEELING_OFF', 'Mid-race puller should peel off at <=28% W');

  // Conservative sprinter launch inside 230m respects 18% W' floor & 88% Pmax cap
  const aiSprinter = makeRider({
    id: 'ai-spr',
    team: 'Player Squad',
    isUserTeam: true,
    isPlayer: false,
    isProtectedSprinter: true,
    criticalPower: 380,
    maxSprintPower: 1600,
    wPrimeMax: 22000,
    wPrimeBal: 22000 * 0.6,
    distance: 19800, // 200m to banner
    sprintTrainStatus: 'LAUNCHING',
    sprintTrainTeam: 'Player Squad',
  });
  const freshLaunch = evaluateSprintTrainAiDirective(aiSprinter, [aiSprinter], coord, 50000)!;
  assert.ok(freshLaunch.targetPower <= Math.round(aiSprinter.maxSprintPower * 0.88) + 1);

  aiSprinter.wPrimeBal = aiSprinter.wPrimeMax * (SPRINT_TRAIN_BANNER_LAUNCH_WPRIME_FLOOR - 0.03);
  const lowWLaunch = evaluateSprintTrainAiDirective(aiSprinter, [aiSprinter], coord, 50000)!;
  assert.ok(
    lowWLaunch.targetPower <= Math.round(aiSprinter.criticalPower * 1.1),
    `Expected mid-race launch safety cap at <=18% W', got ${lowWLaunch.targetPower}W`
  );
});

test('Rival AI sprint teams auto-form trains and solo rival sprinters wheel-surf for mid-race Sprint Banners when points remain', () => {
  const coord = createSprintTrainCoordinatorState();
  // Player squad (should NOT auto-form without [5])
  const pSpr = makeRider({ id: 'p-spr', team: 'Player Squad', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 17600 });
  const pDom = makeRider({ id: 'p-dom', team: 'Player Squad', isUserTeam: true, distance: 17602 });

  // Fresh rival sprint team (should auto-form inside 3km)
  const r1Spr = makeRider({ id: 'r1-spr', team: 'FastJet', isProtectedSprinter: true, maxSprintPower: 1550, distance: 17610, wPrimeBal: 20000 });
  const r1H1 = makeRider({ id: 'r1-h1', team: 'FastJet', maxSprintPower: 1320, distance: 17612, wPrimeBal: 18000 });
  const r1H2 = makeRider({ id: 'r1-h2', team: 'FastJet', maxSprintPower: 1200, distance: 17614, wPrimeBal: 18000 });

  // Fatigued rival sprint team (helpers < 45% W' -> should stay idle)
  const r2Spr = makeRider({ id: 'r2-spr', team: 'TiredSquad', isProtectedSprinter: true, maxSprintPower: 1500, distance: 17605, wPrimeBal: 18000 });
  const r2H1 = makeRider({ id: 'r2-h1', team: 'TiredSquad', maxSprintPower: 1250, distance: 17607, wPrimeMax: 22000, wPrimeBal: 6000 });
  const r2H2 = makeRider({ id: 'r2-h2', team: 'TiredSquad', maxSprintPower: 1180, distance: 17609, wPrimeMax: 22000, wPrimeBal: 6000 });

  // Solo rival sprinter (should WHEEL_SURFING onto FastJet inside 2.5km)
  const soloSpr = makeRider({ id: 'solo-spr', team: 'SoloPro', maxSprintPower: 1450, isProtectedSprinter: true, distance: 17608 });

  const all = [pSpr, pDom, r1Spr, r1H1, r1H2, r2Spr, r2H1, r2H2, soloSpr];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: r1H2.id,
      avgSpeed: 14.0,
      leadDistance: r1H2.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  updateSprintTrains(coord, all, groups, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 300);

  assert.equal(coord.activeTrains['Player Squad'], undefined, 'Player squad must not auto-form mid-race banner trains');
  assert.ok(coord.activeTrains['FastJet'], 'Fresh rival sprint team should auto-form mid-race banner train');
  assert.equal(coord.activeTrains['FastJet'].targetKind, 'banner');
  assert.equal(coord.activeTrains['FastJet'].targetDistanceM, 20000);
  assert.equal(coord.activeTrains['TiredSquad'], undefined, 'Fatigued rival helpers (<45% W) should skip mid-race banner train');
  assert.equal(soloSpr.sprintTrainStatus, 'WHEEL_SURFING', 'Solo rival sprinter should wheel-surf rival mid-race banner train');
  assert.equal(soloSpr.sprintTrainSurfTargetTeam, 'FastJet');

  // If all points are already claimed before anyone forms, AI stays idle
  const coordClaimed = createSprintTrainCoordinatorState();
  const breakaway = Array.from({ length: 5 }, (_, idx) =>
    makeRider({ id: `b-${idx}`, team: `Break ${idx}`, distance: 20100 + idx })
  );
  const freshSolo = makeRider({ id: 'solo2', team: 'SoloPro2', maxSprintPower: 1450, isProtectedSprinter: true, distance: 17608 });
  const freshR1Spr = makeRider({ id: 'fr1-spr', team: 'FastJet2', isProtectedSprinter: true, maxSprintPower: 1550, distance: 17610 });
  const freshR1H1 = makeRider({ id: 'fr1-h1', team: 'FastJet2', maxSprintPower: 1320, distance: 17612 });
  const freshR1H2 = makeRider({ id: 'fr1-h2', team: 'FastJet2', maxSprintPower: 1200, distance: 17614 });
  const claimedPool = [pSpr, pDom, freshR1Spr, freshR1H1, freshR1H2, freshSolo, ...breakaway];
  const claimedGroups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: [pSpr, pDom, freshR1Spr, freshR1H1, freshR1H2, freshSolo].map((r) => r.id),
      leaderId: freshR1H2.id,
      avgSpeed: 14.0,
      leadDistance: freshR1H2.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];
  updateSprintTrains(coordClaimed, claimedPool, claimedGroups, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 310);
  assert.equal(Object.keys(coordClaimed.activeTrains).length, 0, 'No rival banner trains should form when 0 points remain');
  assert.equal(freshSolo.sprintTrainStatus ?? 'IDLE', 'IDLE');
});

test('Mid-race Sprint Train auto-disbands and eases back into pack on crossing banner OR when breakaway sweeps all points', () => {
  const banners: CourseBanner[] = FLAT_50KM_WITH_BANNERS_ROUTE.banners!;

  // Case A: Crossing the Sprint Banner
  const coordCross = createSprintTrainCoordinatorState();
  const spr = makeRider({ id: 'p-spr', team: 'Player Squad', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 19950 });
  const lo = makeRider({ id: 'p-lo', team: 'Player Squad', isUserTeam: true, distance: 19952 });
  const brkHelper = makeRider({ id: 'p-brk', team: 'Player Squad', isUserTeam: true, stageJob: 'breakaway', distance: 19954 });
  const rival = makeRider({ id: 'riv', team: 'Rival', distance: 19955 });
  const allA = [spr, lo, brkHelper, rival];
  const groupsA: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: allA.map((r) => r.id),
      leaderId: rival.id,
      avgSpeed: 15.0,
      leadDistance: rival.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  const fA = commandPlayerFormSprintTrain(coordCross, allA, groupsA, 50000, 'sprint', banners);
  assert.equal(fA.ok, true);
  updateSprintTrains(coordCross, allA, groupsA, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 400);
  assert.ok(coordCross.activeTrains['Player Squad']);

  // Advance riders past 20,000m banner
  spr.distance = 20005;
  lo.distance = 20007;
  brkHelper.distance = 20009;
  rival.distance = 20010;
  groupsA[0].leadDistance = 20010;
  updateSprintTrains(coordCross, allA, groupsA, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 405);

  assert.equal(coordCross.activeTrains['Player Squad'], undefined, 'Train should auto-disband after crossing banner');
  assert.equal(coordCross.playerFormCommandActive, false);
  assert.equal(coordCross.lastAutoDisbandEvent?.reason, 'crossed');
  assert.equal(coordCross.lastAutoDisbandEvent?.bannerName, 'Town Square Sprint');
  assert.equal(spr.sprintTrainStatus, 'IDLE');
  assert.equal(lo.sprintTrainStatus, 'IDLE');
  assert.ok((lo.postBannerDriftRemainingSec ?? 0) > 0, 'Non-breakaway train rider should ease back via postBannerDriftRemainingSec');
  assert.equal(brkHelper.postBannerDriftRemainingSec ?? 0, 0, 'Breakaway-job rider must not be forced into sit-up drift');

  // Case B: Breakaway sweeps all 5 points while player train is still approaching
  const coordPts = createSprintTrainCoordinatorState();
  const sprB = makeRider({ id: 'pb-spr', team: 'Player Squad', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 18500 });
  const loB = makeRider({ id: 'pb-lo', team: 'Player Squad', isUserTeam: true, distance: 18502 });
  const rivB = makeRider({ id: 'rb-1', team: 'Rival', distance: 18504 });
  const breakaway5 = Array.from({ length: 5 }, (_, idx) =>
    makeRider({ id: `brk5-${idx}`, team: `Brk ${idx}`, distance: 19980 })
  );
  const allB = [sprB, loB, rivB, ...breakaway5];
  const groupsB: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: [sprB.id, loB.id, rivB.id],
      leaderId: rivB.id,
      avgSpeed: 14.0,
      leadDistance: rivB.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];
  assert.equal(commandPlayerFormSprintTrain(coordPts, allB, groupsB, 50000, 'sprint', banners).ok, true);
  updateSprintTrains(coordPts, allB, groupsB, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 410);
  assert.ok(coordPts.activeTrains['Player Squad']);

  // Breakaway crosses 20km banner -> 0 points left -> immediate auto-disband
  for (const b of breakaway5) b.distance = 20015;
  updateSprintTrains(coordPts, allB, groupsB, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 412);
  assert.equal(coordPts.activeTrains['Player Squad'], undefined);
  assert.equal(coordPts.lastAutoDisbandEvent?.reason, 'points_claimed');
  assert.ok((loB.postBannerDriftRemainingSec ?? 0) > 0);
});

test('Multi-banner and stage-finish independence: disbanding at Banner 1 does not block Banner 2 or Finish Line', () => {
  const banners: CourseBanner[] = FLAT_50KM_WITH_BANNERS_ROUTE.banners!;
  const coord = createSprintTrainCoordinatorState();
  const spr = makeRider({ id: 'p-spr', team: 'Player Squad', isUserTeam: true, isPlayer: true, isProtectedSprinter: true, distance: 17000 });
  const lo = makeRider({ id: 'p-lo', team: 'Player Squad', isUserTeam: true, distance: 17002 });
  const riv = makeRider({ id: 'riv', team: 'Rival', distance: 17005 });
  const all = [spr, lo, riv];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: riv.id,
      avgSpeed: 14.0,
      leadDistance: riv.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // Form and manually disband at Banner 1 (20km)
  const form1 = commandPlayerFormSprintTrain(coord, all, groups, 50000, 'sprint', banners);
  assert.equal(form1.ok, true);
  assert.equal(form1.bannerName, 'Town Square Sprint');
  const disband1 = commandPlayerDisbandSprintTrain(coord, all);
  assert.equal(disband1.ok, true);
  assert.equal(coord.playerManuallyDisbanded, false, 'Disbanding a mid-race banner train must not set finish-line disband flag');
  assert.equal(coord.playerManuallyDisbandedTargetId, 'sprint-20k');

  // Move inside 5km of Banner 2 (32km) -> resolves Banner 2 and forms cleanly
  spr.distance = 29000;
  lo.distance = 29002;
  riv.distance = 29005;
  groups[0].leadDistance = 29005;
  const target2 = resolveActiveSprintTarget({
    refDistanceM: spr.distance,
    totalDistanceMeters: 50000,
    banners,
    allRiders: all,
  });
  assert.equal(target2.target?.bannerId, 'sprint-32k');
  const form2 = commandPlayerFormSprintTrain(coord, all, groups, 50000, 'sprint', banners);
  assert.equal(form2.ok, true);
  assert.equal(form2.bannerName, 'Market Boulevard Sprint');

  // Cross Banner 2 -> auto-disbands, then enter final 2km -> finish-line train auto-triggers cleanly
  spr.distance = 32010;
  lo.distance = 32012;
  riv.distance = 32015;
  groups[0].leadDistance = 32015;
  updateSprintTrains(coord, all, groups, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 500);
  assert.equal(coord.activeTrains['Player Squad'], undefined);

  spr.distance = 48200;
  lo.distance = 48202;
  riv.distance = 48205;
  groups[0].leadDistance = 48205;
  updateSprintTrains(coord, all, groups, FLAT_50KM_WITH_BANNERS_ROUTE, 0.1, 600);
  const finishTrain = coord.activeTrains['Player Squad'] as
    | (typeof coord.activeTrains)[string]
    | undefined;
  assert.ok(finishTrain, 'Player finish-line train should still auto-trigger in final 2km');
  assert.equal(finishTrain.targetKind, 'finish');
  assert.equal(finishTrain.targetDistanceM, 50000);
});

test('Unattached riders chain single-file behind a pulling sprint train without cutting ahead of a priority sprinter', () => {
  const coord = createSprintTrainCoordinatorState(false);

  const dom = makeRider({ id: 'ch-dom', team: 'PullTeam', distance: 47206, speed: 15.2, criticalPower: 420, maxSprintPower: 1200 });
  const lo = makeRider({ id: 'ch-lo', team: 'PullTeam', stageJob: 'lead-out', leadOutOrder: 1, distance: 47204, speed: 15.2, criticalPower: 410, maxSprintPower: 1450 });
  const spr = makeRider({ id: 'ch-spr', team: 'PullTeam', isProtectedSprinter: true, distance: 47202, speed: 15.2, criticalPower: 400, maxSprintPower: 1720 });

  const midTrainBlocker = makeRider({ id: 'ch-mid', team: 'OtherM', teamRole: 'domestique', maxSprintPower: 1100, distance: 47203.2, speed: 14.5 });
  const prioSprinter = makeRider({ id: 'ch-prio', team: 'RivalSpr', isProtectedSprinter: true, maxSprintPower: 1650, distance: 47200.2, speed: 15.0 });
  const u1 = makeRider({ id: 'ch-u1', team: 'SoloA', teamRole: 'domestique', maxSprintPower: 1050, distance: 47198.2, speed: 14.8 });
  const u2 = makeRider({ id: 'ch-u2', team: 'SoloB', teamRole: 'domestique', maxSprintPower: 1020, distance: 47196.2, speed: 14.6 });

  const all = [dom, lo, spr, midTrainBlocker, prioSprinter, u1, u2];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'Peloton',
      riderIds: all.map((r) => r.id),
      leaderId: dom.id,
      avgSpeed: 14.8,
      leadDistance: dom.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  // Activate a pulling sprint train for PullTeam
  coord.activeTrains['PullTeam'] = {
    teamName: 'PullTeam',
    trainMode: 'sprint',
    targetKind: 'finish',
    targetBannerId: null,
    targetBannerName: null,
    targetDistanceM: 50000,
    laneIndex: 0,
    laneNormX: 0.72,
    laneLabel: 'Right Gutter',
    anchorZ: dom.distance,
    targetSpeedMps: 15.6,
    pelotonFrontSpeedMps: 14.8,
    riderSpacingM: 2.0,
    riderIds: [dom.id, lo.id, spr.id],
    protectedSprinterId: spr.id,
    teamSprintRating: 1600,
    triggeredAtMetersToGo: 2800,
    isPlayerTeam: false,
    phase: 'PULLING',
    fullGasActive: true,
    fullGasRiderId: dom.id,
    lookBackWaiting: false,
    pullGateCleared: true,
    slot1GapM: 0.2,
    sprinterGapM: 0.2,
    currentPullerId: dom.id,
    currentPullerSliceM: 800,
    currentPullerHandoffDistM: 1200,
  };

  updateSprintTrains(coord, all, groups, FLAT_50KM_ROUTE, 0.2, 400);

  assert.equal(prioSprinter.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(prioSprinter.followTargetId, spr.id, 'Priority sprinter takes the immediate tail wheel behind the train');
  assert.equal(u1.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(u1.followTargetId, prioSprinter.id, 'First unattached rider chains behind the priority sprinter');
  assert.equal(u2.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(u2.followTargetId, u1.id, 'Second unattached rider chains single-file behind the first unattached rider');
  assert.notEqual(
    midTrainBlocker.sprintTrainStatus,
    'WHEEL_SURFING',
    'Unattached rider alongside the middle of the train must not cut ahead of the tail wheel'
  );

  const u2Dir = evaluateSprintTrainAiDirective(u2, all, coord, 50000);
  assert.ok(u2Dir);
  assert.equal(u2Dir.followTargetId, u1.id, 'Directive preserves chained followTargetId instead of overwriting to team tail');
});

test('Unattached riders surf an active mountain train on a summit finish without sprint LAUNCHING and match climb surge', async () => {
  const { updateAiRiderDecisions } = await import('./ai.ts');
  const climbRoute: CourseRoute = {
    id: 'summit-climb-20k',
    name: 'Summit Finish 20k',
    description: 'Steep summit finish',
    totalDistanceKm: 20,
    totalAscentMeters: 1200,
    maxGradient: 0.09,
    theme: 'alpine',
    sectors: [
      { id: 'c1', name: 'Final Climb', description: 'Steep climb', startKm: 0, endKm: 20, avgGradient: 0.07, maxGradient: 0.09, roadType: 'tarmac' },
    ],
  };

  const coord = createSprintTrainCoordinatorState(false);
  const mtnDom = makeRider({ id: 'm-dom', team: 'Climbers Inc', distance: 19820, speed: 6.0, criticalPower: 410, currentGradient: 0.075, maxSprintPower: 1100 });
  const mtnLeader = makeRider({ id: 'm-ldr', team: 'Climbers Inc', teamRole: 'leader', isProtectedSprinter: true, distance: 19818, speed: 6.0, criticalPower: 425, currentGradient: 0.075, maxSprintPower: 1200 });
  const unatt1 = makeRider({ id: 'm-u1', team: 'SoloClimber1', teamRole: 'leader', distance: 19816, speed: 5.9, criticalPower: 405, currentGradient: 0.075, maxSprintPower: 1180 });
  const unatt2 = makeRider({ id: 'm-u2', team: 'SoloClimber2', teamRole: 'domestique', distance: 19814, speed: 5.8, criticalPower: 395, currentGradient: 0.075, maxSprintPower: 1050 });
  const packRider = makeRider({ id: 'm-pack', team: 'PackTeam', teamRole: 'domestique', distance: 19808, speed: 5.6, criticalPower: 390, currentGradient: 0.075, maxSprintPower: 1020, draftBenefit: 0.1 });

  const all = [mtnDom, mtnLeader, unatt1, unatt2, packRider];
  const groups: PelotonGroup[] = [
    {
      id: 'g0',
      name: 'GC Group',
      riderIds: all.map((r) => r.id),
      leaderId: mtnDom.id,
      avgSpeed: 5.9,
      leadDistance: mtnDom.distance,
      gapToNextAheadMeters: 0,
      gapToNextAheadSeconds: 0,
    },
  ];

  coord.activeTrains['Climbers Inc'] = {
    teamName: 'Climbers Inc',
    trainMode: 'mountain',
    targetKind: 'finish',
    targetBannerId: null,
    targetBannerName: null,
    targetDistanceM: 20000,
    laneIndex: 0,
    laneNormX: 0.55,
    laneLabel: 'Right Gutter',
    anchorZ: mtnDom.distance,
    targetSpeedMps: 6.2,
    pelotonFrontSpeedMps: 5.8,
    riderSpacingM: 2.0,
    riderIds: [mtnDom.id, mtnLeader.id],
    protectedSprinterId: mtnLeader.id,
    teamSprintRating: 1150,
    triggeredAtMetersToGo: 3500,
    isPlayerTeam: false,
    phase: 'PULLING',
    fullGasActive: true,
    fullGasRiderId: mtnDom.id,
    lookBackWaiting: false,
    pullGateCleared: true,
    slot1GapM: 0.2,
    sprinterGapM: 0,
    currentPullerId: mtnDom.id,
    currentPullerSliceM: 200,
    currentPullerHandoffDistM: 0,
  };

  // Inside 180m of a summit finish: mountain-train surfers must stay WHEEL_SURFING (never sprint LAUNCHING)
  updateSprintTrains(coord, all, groups, climbRoute, 0.2, 500);

  assert.equal(unatt1.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(unatt1.sprintTrainMode, 'mountain');
  assert.equal(unatt1.followTargetId, mtnLeader.id);
  assert.equal(unatt2.sprintTrainStatus, 'WHEEL_SURFING');
  assert.equal(unatt2.sprintTrainMode, 'mountain');
  assert.equal(unatt2.followTargetId, unatt1.id);

  const dir1 = evaluateSprintTrainAiDirective(unatt1, all, coord, 20000);
  assert.ok(dir1);
  assert.equal(dir1.posture, 'hoods', 'Steep climb wheel-surfing uses climb posture');
  assert.ok(dir1.targetPower <= Math.ceil(unatt1.criticalPower * 1.24), `Mountain wheel-surf stays within climb CP cap (got ${dir1.targetPower}W vs CP ${unatt1.criticalPower}W)`);

  // Verify general peloton AI still surge-matches a pulling mountain train on a >=5.5% climb
  const packDecision = updateAiRiderDecisions(
    packRider,
    all,
    groups,
    0.2,
    undefined,
    undefined,
    undefined,
    1.0,
    undefined,
    coord
  );
  assert.ok(
    packDecision.targetPower >= packRider.criticalPower * 1.04,
    `Peloton rider matches pulling mountain train surge on steep climb (got ${packDecision.targetPower}W vs CP ${packRider.criticalPower}W)`
  );
});

test('domestique or lead-out player never anchors intermediate sprint, finish sprint, or mountain trains even when forced or sprinter is low W\'', () => {
  const player = makeRider({
    id: 'yates',
    name: 'Rowdy Yates',
    team: 'Unibet Rose Rockets',
    isPlayer: true,
    isUserTeam: true,
    teamRole: 'domestique',
    stageJob: 'lead-out',
    isProtectedSprinter: true, // stale flag should never override domestique/lead-out role
    criticalPower: 340,
    maxSprintPower: 1120,
    wPrimeMax: 20000,
    wPrimeBal: 18000,
    distance: 10000,
  });
  const groenewegen = makeRider({
    id: 'groenewegen',
    name: 'Dylan Groenewegen',
    team: 'Unibet Rose Rockets',
    isUserTeam: true,
    teamRole: 'leader',
    teamTarget: 'sprint',
    isProtectedSprinter: false, // test even without explicit flag + very low W'
    criticalPower: 375,
    maxSprintPower: 1520,
    wPrimeMax: 24000,
    wPrimeBal: 1200, // 5% W' (below 8% floor)
    distance: 9997,
  });
  const kopecky = makeRider({
    id: 'kopecky',
    name: 'Tomas Kopecky',
    team: 'Unibet Rose Rockets',
    isUserTeam: true,
    teamRole: 'domestique',
    stageJob: 'lead-out',
    criticalPower: 350,
    maxSprintPower: 1260,
    wPrimeMax: 21000,
    wPrimeBal: 17000,
    distance: 9999,
  });

  // 1. Direct lineup resolution with stale forcedAnchor on domestique player still puts Groenewegen last
  const lineup = resolveTeamSprintTrainLineup(
    'Unibet Rose Rockets',
    [player, groenewegen, kopecky],
    10000,
    true,
    player
  );
  assert.ok(lineup);
  assert.equal(lineup.protectedSprinter.id, groenewegen.id);
  assert.equal(lineup.orderedRiders[lineup.orderedRiders.length - 1].id, groenewegen.id);

  // 2. Intermediate sprint banner formation via commandPlayerFormSprintTrain keeps Groenewegen as final anchor
  const banner: CourseBanner = {
    id: 'spr-1',
    name: 'Intermediate Sprint',
    type: 'sprint',
    distanceKm: 12.0,
  };
  const group: PelotonGroup = {
    id: 'g-1',
    name: 'Peloton',
    riderIds: [player.id, groenewegen.id, kopecky.id],
    leaderId: player.id,
    leadDistance: 10000,
    avgSpeed: 14.5,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
  };
  const coord = createSprintTrainCoordinatorState();
  const bannerRes = commandPlayerFormSprintTrain(
    coord,
    [player, groenewegen, kopecky],
    [group],
    44000,
    'sprint',
    [banner]
  );
  assert.equal(bannerRes.ok, true);
  assert.equal(bannerRes.targetKind, 'banner');
  const activeBannerTrain = coord.activeTrains['Unibet Rose Rockets'];
  assert.ok(activeBannerTrain);
  assert.equal(activeBannerTrain.protectedSprinterId, groenewegen.id);
  assert.equal(
    activeBannerTrain.riderIds[activeBannerTrain.riderIds.length - 1],
    groenewegen.id
  );
  assert.equal(player.sprintTrainAnchorId, groenewegen.id);
  assert.equal(kopecky.sprintTrainAnchorId, groenewegen.id);
  assert.equal(groenewegen.sprintTrainAnchorId, groenewegen.id);

  // 3. Lead-out player with non-domestique teamRole also never anchors a finish train
  const leadOutPlayer = makeRider({
    ...player,
    id: 'leadout-p',
    teamRole: 'secondary-leader',
    stageJob: 'lead-out',
    isProtectedSprinter: false,
    distance: 41500,
  });
  const finishSprinter = makeRider({
    ...groenewegen,
    id: 'fin-sprinter',
    isProtectedSprinter: true,
    wPrimeBal: 20000,
    distance: 41498,
  });
  const finishGroup: PelotonGroup = {
    id: 'g-fin',
    name: 'Peloton',
    riderIds: [leadOutPlayer.id, finishSprinter.id],
    leaderId: leadOutPlayer.id,
    leadDistance: 41500,
    avgSpeed: 14.5,
    gapToNextAheadMeters: 0,
    gapToNextAheadSeconds: 0,
  };
  const finCoord = createSprintTrainCoordinatorState();
  const finRes = commandPlayerFormSprintTrain(
    finCoord,
    [leadOutPlayer, finishSprinter],
    [finishGroup],
    44000,
    'sprint'
  );
  assert.equal(finRes.ok, true);
  const finTrain = finCoord.activeTrains['Unibet Rose Rockets'];
  assert.ok(finTrain);
  assert.equal(finTrain.protectedSprinterId, finishSprinter.id);
  assert.equal(finTrain.riderIds[finTrain.riderIds.length - 1], finishSprinter.id);
});


