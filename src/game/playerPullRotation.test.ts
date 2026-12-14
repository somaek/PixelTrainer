import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createTargetMeterSmootherState,
  evaluatePlayerPullAndMeterState,
  evaluateSmoothedPlayerPullAndMeterState,
  recordTargetMeterLivePower,
  stepExponentialGlide,
  stepTargetMeterTargetProWatts,
  triggerPlayerRotateOff,
} from './playerPullRotation.ts';
import { DomestiqueDsOrder } from './domestiqueOrders.ts';
import { getLeadOutTrainRiders } from './ai.ts';
import {
  ROTATE_OFF_MAX_DROP_POSITIONS,
  applyPacelineCollisionAutoBrake,
  calculateTacticalWattage,
  computeRotateOffSpeedPlan,
  findRotateOffSlotTargetRider,
  getActiveTeamPullingDomsInGroup,
  resolveRotateOffSide,
  updateGroupPacelines,
  updateTacticalLanes,
} from './drafting.ts';
import { PelotonGroup, RiderState, UserPowerProfile } from './types.ts';

const TEST_PROFILE: UserPowerProfile = {
  enabled: true,
  userCpWatts: 250,
  userMaxSprintWatts: 900,
  trainerDifficultyPercent: 100,
  powerSmoothingSeconds: 3,
};

function makeRider(overrides: Partial<RiderState> & { id: string }): RiderState {
  return {
    id: overrides.id,
    name: overrides.name ?? `Rider ${overrides.id}`,
    team: overrides.team ?? 'Team A',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    isUserTeam: overrides.isUserTeam ?? false,
    isTrainerControlled: overrides.isTrainerControlled ?? false,
    raceMode: overrides.raceMode ?? 'team',
    teamRole: overrides.teamRole ?? 'domestique',
    stageJob: overrides.stageJob,
    jerseyColor: '#e11d48',
    shortsColor: '#111827',
    helmetColor: '#ffffff',
    skinTone: '#f1c27d',
    distance: overrides.distance ?? 5000,
    speed: overrides.speed ?? 11.5,
    power: overrides.power ?? 300,
    realTrainerWatts: overrides.realTrainerWatts ?? 200,
    targetPower: 300,
    cadence: 90,
    heartRate: 155,
    criticalPower: overrides.criticalPower ?? 400,
    maxSprintPower: 1100,
    wPrimeMax: 22000,
    wPrimeBal: 20000,
    glycogenPercent: 95,
    hydrationPercent: 95,
    fatigue: 0,
    draftBenefit: overrides.draftBenefit ?? 0,
    currentGradient: overrides.currentGradient ?? 0,
    laneOffset: overrides.laneOffset ?? 0,
    targetLaneOffset: 0,
    targetRole: overrides.targetRole ?? 'draft',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    rotatingTimer: overrides.rotatingTimer ?? 0,
    playerRotateOffTimer: overrides.playerRotateOffTimer ?? 0,
    hasFinished: false,
    isBonked: false,
    gelsRemaining: 3,
    bottlesRemaining: 2,
    harmony: 100,
    rating: 85,
    weightKg: overrides.weightKg ?? 68,
    bikeWeightKg: overrides.bikeWeightKg ?? 8,
    heightCm: 178,
    cda: 0.28,
    crr: 0.004,
  } as unknown as RiderState;
}

function makeGroup(riders: RiderState[], id = 'g1'): PelotonGroup {
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  return {
    id,
    name: 'Group 1',
    riderIds: sorted.map((r) => r.id),
    leadDistance: sorted[0]?.distance ?? 0,
    avgSpeed: 11.5,
    gapToNextAheadSeconds: 0,
    gapToNextAheadMeters: 0,
    leaderId: sorted[0]?.id ?? '',
    harmony: 100,
  };
}

function makeDsOrder(overrides: Partial<DomestiqueDsOrder> & { id: string; showWattMeter: boolean }): DomestiqueDsOrder {
  return {
    id: overrides.id,
    directiveTitle: overrides.directiveTitle ?? 'TEST ORDER',
    roleBadge: overrides.roleBadge ?? 'ORDER',
    targetRole: overrides.targetRole ?? (overrides.showWattMeter ? 'pull' : 'draft'),
    showWattMeter: overrides.showWattMeter,
    targetWatts: overrides.targetWatts ?? 380,
    pctCp: overrides.pctCp ?? 95,
    zoneLabel: overrides.zoneLabel ?? 'Z4',
    message: overrides.message ?? 'Test message',
    urgency: overrides.urgency ?? 'normal',
    jobBadge: 'PROT L1',
    jobTitle: 'Protect L1',
    leaderLabel: 'L1 Leader',
    leaderStatusText: 'Same Grp',
  };
}

test('Domestique visual and reactive DS orders hide the watt target meter mid-pack, while pulling at the front or rotating off shows the meter', () => {
  const leader = makeRider({
    id: 'l1',
    isUserTeam: true,
    teamRole: 'leader',
    distance: 5010,
  });
  const frontRivals = Array.from({ length: 4 }, (_, i) =>
    makeRider({ id: `front-${i}`, team: `Team ${i + 2}`, distance: 5009 - i * 1.4 })
  );
  // Domestique sitting mid-pack (>3m behind front and behind 2nd wheel)
  const player = makeRider({
    id: 'dom-player',
    isPlayer: true,
    isTrainerControlled: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 5002,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const backRivals = Array.from({ length: 6 }, (_, i) =>
    makeRider({ id: `r-${i}`, team: `Team ${i + 6}`, distance: 5000 - i * 1.2 })
  );
  const allRiders = [leader, ...frontRivals, player, ...backRivals];
  const group = makeGroup(allRiders);

  const hiddenOrderCases: Array<Partial<DomestiqueDsOrder> & { id: string; showWattMeter: false }> = [
    { id: 'protect-escort', showWattMeter: false, targetRole: 'draft' },
    { id: 'drop-back-protector', showWattMeter: false, targetRole: 'recover' },
    { id: 'mark-rival-shadow', showWattMeter: false, targetRole: 'draft' },
    { id: 'bridge-to-leader', showWattMeter: false, targetRole: 'bridge' },
    { id: 'breakaway-launch', showWattMeter: false, targetRole: 'attack' },
    { id: 'mark-rival-attack', showWattMeter: false, targetRole: 'follow-attack' },
    { id: 'win-finale-sprint', showWattMeter: false, targetRole: 'attack' },
  ];

  for (const spec of hiddenOrderCases) {
    const meter = evaluatePlayerPullAndMeterState({
      player,
      allRiders,
      groups: [group],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
      domestiqueDsOrder: makeDsOrder(spec),
    });
    assert.equal(meter.visible, false, `Expected meter hidden mid-pack for visual/reactive order ${spec.id}`);
    assert.equal(meter.mode, 'following');
  }

  // If the domestique physically rides into the front row (<=3m) and pulls, the Target Wattage Meter MUST come up
  player.distance = 5011;
  player.pacelinePhase = 'pulling';
  const frontPullMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [makeGroup(allRiders)],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'protect-escort', showWattMeter: false, targetRole: 'draft' }),
  });
  assert.equal(frontPullMeter.visible, true, 'Front-row pull must always show target watt meter');
  assert.equal(frontPullMeter.mode, 'pull');

  // Manual [O] rotate-off still reveals the 5s drop-back bar cleanly
  triggerPlayerRotateOff({ player, allRiders, groups: [makeGroup(allRiders)] });
  const manualRotMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [makeGroup(allRiders)],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'protect-escort', showWattMeter: false, targetRole: 'draft' }),
  });
  assert.equal(manualRotMeter.visible, true, 'Manual [O] rotate-off should still display 5s drop-back indicator');
  assert.equal(manualRotMeter.mode, 'rotating-off');
});

test('Domestique watt-based DS orders (Lead-Out, Pace Pull, Up Next, Rotating Off) show the watt target meter', () => {
  const mateFront = makeRider({
    id: 'dom-front',
    isUserTeam: true,
    teamRole: 'domestique',
    distance: 5010,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const player = makeRider({
    id: 'dom-player',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    distance: 5007.5,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const mateBack = makeRider({
    id: 'dom-back',
    isUserTeam: true,
    teamRole: 'domestique',
    distance: 5005,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const pelotonExtras = Array.from({ length: 8 }, (_, i) =>
    makeRider({ id: `pel-${i}`, team: 'Team B', distance: 5002 - i * 1.2, targetRole: 'draft' })
  );
  const allRiders = [mateFront, player, mateBack, ...pelotonExtras];
  const group = makeGroup(allRiders);
  const pState = {
    activePullerId: mateFront.id,
    queue: [mateFront.id, player.id, mateBack.id],
    phase: 'pulling' as const,
    phaseTimer: 10,
    pullDuration: 30,
    dropDuration: 5,
  };
  group.pacelineState = pState;

  // 1. Pace queue when 2nd wheel -> UP NEXT
  const upNextMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-queue', showWattMeter: true, targetRole: 'pull', targetWatts: 372 }),
  });
  assert.equal(upNextMeter.visible, true);
  assert.equal(upNextMeter.mode, 'up-next');

  // 2. Pace queue when 3rd wheel -> shows immediately in ds-order mode with queue position
  pState.queue = [mateFront.id, mateBack.id, player.id];
  const thirdWheelMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-queue', showWattMeter: true, targetRole: 'pull', targetWatts: 372 }),
  });
  assert.equal(thirdWheelMeter.visible, true, '3rd wheel in pace queue should immediately show the target watt meter');
  assert.equal(thirdWheelMeter.mode, 'ds-order');
  assert.equal(thirdWheelMeter.queuePosition, 3);
  assert.equal(thirdWheelMeter.targetProWatts, 372);

  // 3. Pace front pull -> PULL mode
  pState.activePullerId = player.id;
  pState.queue = [player.id, mateBack.id, mateFront.id];
  player.pacelinePhase = 'pulling';
  const frontPullMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-pull-front', showWattMeter: true, targetRole: 'pull', targetWatts: 392 }),
  });
  assert.equal(frontPullMeter.visible, true);
  assert.equal(frontPullMeter.mode, 'pull');

  // 4. Lead-Out Pilot -> DS-ORDER mode with lead-out watt target
  const leadOutMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'chase',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({
      id: 'leadout-pilot',
      showWattMeter: true,
      targetRole: 'pull',
      targetWatts: 460,
      pctCp: 115,
      zoneLabel: 'Z5',
    }),
  });
  assert.equal(leadOutMeter.visible, true);
  assert.equal(leadOutMeter.mode, 'ds-order');
  assert.equal(leadOutMeter.targetProWatts, 460);
});

test('Team Leader and Solo Racer show target watt meter when pulling on the front or Up Next at 2nd wheel in both large pelotons (>6) and small breakaways', () => {
  for (const raceMode of ['team', 'rivals'] as const) {
    const player = makeRider({
      id: 'leader-player',
      isPlayer: true,
      isTrainerControlled: true,
      raceMode,
      teamRole: 'leader',
      distance: 8010,
      pacelinePhase: 'pulling',
    });

    // Large peloton (10 riders) at 1st wheel -> pull visible
    const pelotonMates = Array.from({ length: 9 }, (_, i) =>
      makeRider({ id: `p-${i}`, team: `Team ${i + 2}`, raceMode, distance: 8008 - i * 1.2 })
    );
    const peloton = [player, ...pelotonMates];
    const largeGroup = makeGroup(peloton, 'g-large');

    const pelotonFrontMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: peloton,
      groups: [largeGroup],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(pelotonFrontMeter.visible, true, `${raceMode} rider pulling at front of 10-rider peloton should see watt meter`);
    assert.equal(pelotonFrontMeter.mode, 'pull');

    // Large peloton (10 riders) at 2nd wheel -> up-next visible
    player.distance = 8007.2;
    player.pacelinePhase = 'following';
    const largeGroup2nd = makeGroup(peloton, 'g-large-2nd');
    const pelotonUpNextMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: peloton,
      groups: [largeGroup2nd],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(pelotonUpNextMeter.visible, true, `${raceMode} rider at 2nd wheel of 10-rider peloton should see Up Next`);
    assert.equal(pelotonUpNextMeter.mode, 'up-next');

    // Large peloton (10 riders) mid-pack (5th wheel, >3m back) -> hidden even if pacelinePhase was stale
    player.distance = 8001;
    player.pacelinePhase = 'pulling';
    const largeGroupMid = makeGroup(peloton, 'g-large-mid');
    const pelotonMidMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: peloton,
      groups: [largeGroupMid],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(pelotonMidMeter.visible, false, `${raceMode} rider mid-pack in 10-rider peloton should NOT see watt meter`);

    // Small breakaway (4 riders) at 1st wheel -> pull visible
    player.distance = 8010;
    player.pacelinePhase = 'pulling';
    const breakMates = Array.from({ length: 3 }, (_, i) =>
      makeRider({ id: `b-${i}`, team: `Team ${i + 2}`, raceMode, distance: 8007 - i * 1.5 })
    );
    const breakaway = [player, ...breakMates];
    const smallGroup = makeGroup(breakaway, 'g-break');
    const smallPState = {
      activePullerId: player.id,
      queue: breakaway.map((r) => r.id),
      phase: 'pulling' as const,
      phaseTimer: 5,
      pullDuration: 30,
      dropDuration: 5,
    };
    smallGroup.pacelineState = smallPState;

    const breakPullMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: breakaway,
      groups: [smallGroup],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(breakPullMeter.visible, true, `${raceMode} rider pulling in 4-rider breakaway should see watt meter`);
    assert.equal(breakPullMeter.mode, 'pull');

    // Small breakaway at 2nd wheel -> up-next visible
    player.pacelinePhase = 'following';
    smallPState.activePullerId = breakMates[0].id;
    smallPState.queue = [breakMates[0].id, player.id, breakMates[1].id, breakMates[2].id];
    const breakUpNextMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: breakaway,
      groups: [smallGroup],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(breakUpNextMeter.visible, true, `${raceMode} rider 2nd wheel in 4-rider breakaway should see Up Next`);
    assert.equal(breakUpNextMeter.mode, 'up-next');
  }
});

test('Neutralized rollout hides the watt target meter across all modes, and non-pulling domestiques are not enrolled into large-peloton pull queues', () => {
  const player = makeRider({
    id: 'dom-shield',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 2010,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const workingRivals = Array.from({ length: 3 }, (_, i) =>
    makeRider({
      id: `puller-${i}`,
      team: 'Team Rival',
      distance: 2011 - i * 1.5,
      targetRole: 'pull',
    })
  );
  const packRiders = Array.from({ length: 8 }, (_, i) =>
    makeRider({
      id: `pack-${i}`,
      team: `Team ${i + 3}`,
      distance: 2005 - i * 1.2,
      targetRole: 'draft',
    })
  );
  const allRiders = [player, ...workingRivals, ...packRiders];
  const group = makeGroup(allRiders, 'g-peloton');

  // Update pacelines under sit-in: shielding domestique should NOT be enrolled in activeWorkPullers queue
  updateGroupPacelines([group], allRiders, 0.5, 'sit-in');
  assert.ok(
    !group.pacelineState?.queue.includes(player.id),
    'Shielding domestique on sit-in should not be auto-enrolled into large-peloton activeWorkPullers'
  );

  // Neutralized rollout hides meter even if player is in a small group
  const smallBreak = allRiders.slice(0, 4);
  const smallGroup = makeGroup(smallBreak, 'g-neutral');
  player.pacelinePhase = 'pulling';
  const neutralMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders: smallBreak,
    groups: [smallGroup],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    isNeutralized: true,
  });
  assert.equal(neutralMeter.visible, false, 'Watt target meter must stay hidden behind the Official Pace Car');
});

test('Domestique Sit-In rotate-off in a single-puller peloton swings wide without 5s timer and slots in cleanly behind target wheel', () => {
  const player = makeRider({
    id: 'dom-sitin',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 4008,
    speed: 12.0,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const soloPuller = makeRider({
    id: 'rival-puller',
    team: 'Team B',
    distance: 4010,
    speed: 12.0,
    targetRole: 'pull',
  });
  const sitInPack = Array.from({ length: 10 }, (_, i) =>
    makeRider({
      id: `sit-${i}`,
      team: `Team ${i + 3}`,
      distance: 4006 - i * 1.4,
      speed: 12.0,
      targetRole: 'draft',
    })
  );
  const allRiders = [soloPuller, player, ...sitInPack];
  const group = makeGroup(allRiders, 'g-single-puller');

  // Trigger rotate-off while riding near the front of a <2 puller peloton under sit-in
  const rotRes = triggerPlayerRotateOff({ player, allRiders, groups: [group] });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(player.playerRotateOffTimer, 0, 'No fixed 5-second timer should be armed');
  assert.equal(player.pacelinePhase, 'rotating-off');

  // While still ahead of target wheel (even past 2s), holds wide channel cleanly
  updateGroupPacelines([group], allRiders, 2.0, 'sit-in');
  updateTacticalLanes(allRiders, [group]);
  assert.equal(player.pacelinePhase, 'rotating-off');
  assert.ok(Math.abs(player.pacelineLaneTarget ?? 0) >= 0.70, 'Holds wide peel-off lane while dropping back');

  // Once dropped behind the tail of the group (sit-9 at 3993.4m), slots cleanly back to middle line (0.0)
  const tailRider = sitInPack[sitInPack.length - 1];
  player.distance = tailRider.distance - 1.9;
  player.speed = tailRider.speed;
  updateGroupPacelines([group], allRiders, 0.2, 'sit-in');
  updateTacticalLanes(allRiders, [group]);
  assert.equal(player.playerRotateOffTimer, 0);
  assert.equal(player.pacelinePhase, 'following');
  assert.equal(player.pacelineLaneTarget, 0.0);

  // Rider dropped behind 2nd wheel into the body of the pack
  player.distance = 4000;
  const sitInMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [makeGroup(allRiders, 'g-single-puller')],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'protect-escort', showWattMeter: false, targetRole: 'draft' }),
  });
  assert.equal(sitInMeter.visible, false, 'Target watt meter remains hidden under DS Sit-In once dropped back into the pack');
});

test('Rotating-off player merges immediately to middle line (0.0) when dropping solo or clearing behind the pack tail', () => {
  const player = makeRider({
    id: 'dom-solo-clear',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 3008,
    laneOffset: 0.70,
    targetRole: 'draft',
    pacelinePhase: 'rotating-off',
    playerRotateOffTimer: 4.2,
  });
  const packA = makeRider({ id: 'pack-a', team: 'Team B', distance: 3014, targetRole: 'pull' });
  const packB = makeRider({ id: 'pack-b', team: 'Team C', distance: 3011, targetRole: 'pull' });

  // 1. Dropped cleanly behind the tail of the group (3008 <= 3011 - 2.2) -> enters REJOINING toward 0.0, then merges to WORKING_LINE once < 0.2m
  const packGroup = makeGroup([packA, packB, player], 'g-pack');
  updateGroupPacelines([packGroup], [packA, packB, player], 0.2, 'sit-in');
  updateTacticalLanes([packA, packB, player], [packGroup]);
  assert.equal(player.playerRotateOffTimer, 0, 'Timer clears immediately when clear behind pack tail');
  assert.equal(player.pacelineRotationState, 'REJOINING');
  assert.equal(player.pacelineLaneTarget, 0.0, 'Rider steers immediately back to middle channel behind tail');
  player.laneOffset = 0.05;
  updateGroupPacelines([packGroup], [packA, packB, player], 0.2, 'sit-in');
  assert.equal(player.pacelinePhase, 'following');
  assert.equal(player.pacelineRotationState, 'WORKING_LINE');

  // 2. Solo rider with stale rotate-off timer -> cleared immediately to solo + 0.0
  player.pacelinePhase = 'rotating-off';
  player.playerRotateOffTimer = 3.8;
  player.pacelineLaneTarget = 0.70;
  const soloGroup = makeGroup([player], 'g-solo');
  updateGroupPacelines([soloGroup], [player], 0.2, 'sit-in');
  updateTacticalLanes([player], [soloGroup]);
  assert.equal(player.playerRotateOffTimer, 0, 'Solo rider clears rotate-off timer immediately');
  assert.equal(player.pacelinePhase, 'solo');
  assert.equal(player.pacelineLaneTarget, 0.0, 'Solo rider stays centered on middle line');

  // 3. Pressing [O] while solo does not arm a bottom-channel rotate-off timer
  const soloTrigger = triggerPlayerRotateOff({
    player,
    allRiders: [player],
    groups: [soloGroup],
  });
  assert.equal(soloTrigger.rotatedOff, false);
  assert.equal(player.playerRotateOffTimer, 0);
  assert.equal(player.pacelineLaneTarget, 0.0);
});

test('Human player domestique in protect-leader tactical mode re-centers to middle channel (0.0) when clear', () => {
  const player = makeRider({
    id: 'dom-tactical',
    isPlayer: true,
    isTrainerControlled: false,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 2500,
    laneOffset: 0.40,
    targetRole: 'draft',
    pacelinePhase: 'following',
    playerRotateOffTimer: 0,
  });
  player.pacelineLaneTarget = 0.40;
  const leader = makeRider({
    id: 'team-leader',
    isUserTeam: true,
    teamRole: 'leader',
    distance: 2505,
    laneOffset: 0.0,
    targetRole: 'draft',
  });
  const group = makeGroup([leader, player], 'g-escort');

  updateTacticalLanes([leader, player], [group]);
  assert.equal(
    player.pacelineLaneTarget,
    0.0,
    'Human player domestique with protect-leader should re-center to 0.0 when clear'
  );
});

test('Target Meter 5-second smoothing absorbs instant ±40W trainer noise while leaving rider physics watts untouched', () => {
  const smoother = createTargetMeterSmootherState();
  const player = makeRider({
    id: 'p-smooth',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'group-ride',
    criticalPower: 400,
    power: 380,
    realTrainerWatts: 250,
    distance: 2010,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const mate = makeRider({
    id: 'm-smooth',
    isUserTeam: true,
    raceMode: 'group-ride',
    distance: 2007,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const group = makeGroup([player, mate], 'g-smooth');
  group.pacelineState = {
    activePullerId: player.id,
    queue: [player.id, mate.id],
    phase: 'pulling',
    phaseTimer: 5,
    pullDuration: 30,
    dropDuration: 5,
  };

  // Feed 5 seconds of oscillating 210W / 290W (±40W jitter around 250W) at 2Hz
  let latestMeter = evaluateSmoothedPlayerPullAndMeterState({
    smoother,
    player,
    allRiders: [player, mate],
    groups: [group],
    teamOrder: 'chase',
    userPowerProfile: TEST_PROFILE,
    rawLiveRealWattsForBuffer: 250,
    dtSeconds: 0.5,
    timestampMs: 1000,
  });

  for (let i = 1; i <= 10; i++) {
    const noisyInstantWatts = i % 2 === 0 ? 290 : 210;
    player.realTrainerWatts = noisyInstantWatts;
    latestMeter = evaluateSmoothedPlayerPullAndMeterState({
      smoother,
      player,
      allRiders: [player, mate],
      groups: [group],
      teamOrder: 'chase',
      userPowerProfile: TEST_PROFILE,
      rawLiveRealWattsForBuffer: noisyInstantWatts,
      dtSeconds: 0.5,
      timestampMs: 1000 + i * 500,
    });
  }

  // Raw instant rider watts remain instant (290W) for physics/HUD, while meter displays calm ~250W 5s average
  assert.equal(player.realTrainerWatts, 290, 'Physics / main HUD rider watts remain untouched and instant');
  assert.ok(
    Math.abs(latestMeter.liveRealWatts - 250) <= 5,
    `Expected 5s smoothed meter watts near 250W despite ±40W noise, got ${latestMeter.liveRealWatts}W`
  );
  assert.equal(latestMeter.zoneStatus, 'in-zone', 'Calm 5s average stays cleanly in sweet spot');

  // Verify samples older than 5 seconds drop out of the trailing window
  const avgAfterSteadyStep = recordTargetMeterLivePower(smoother, 300, 12000);
  assert.equal(avgAfterSteadyStep, 300, 'Samples older than 5s window age out cleanly');
});

test('Target Meter target damping glides smoothly across target shifts and snaps cleanly on mode changes', () => {
  const smoother = createTargetMeterSmootherState();

  // First reveal snaps directly to 340W
  const revealTarget = stepTargetMeterTargetProWatts(smoother, 340, 'ds-order', true, 0.1);
  assert.equal(revealTarget, 340, 'First reveal snaps cleanly to initial target');

  // Terrain / DS jump from 340W -> 420W glides smoothly rather than jumping immediately
  const afterHalfSec = stepTargetMeterTargetProWatts(smoother, 420, 'ds-order', true, 0.5)!;
  assert.ok(afterHalfSec > 340 && afterHalfSec < 380, `Expected gradual glide after 0.5s, got ${afterHalfSec}`);
  const afterTwoSec = stepTargetMeterTargetProWatts(smoother, 420, 'ds-order', true, 1.5)!;
  assert.ok(afterTwoSec > afterHalfSec && afterTwoSec < 420, `Expected continued glide toward 420W, got ${afterTwoSec}`);

  // Switching mode (ds-order -> pull) snaps immediately to the new mode's target
  const modeSwitchTarget = stepTargetMeterTargetProWatts(smoother, 360, 'pull', true, 0.1);
  assert.equal(modeSwitchTarget, 360, 'Mode transition snaps cleanly without stale lag');
});

test('stepExponentialGlide converges monotonically without overshoot and handles edge frame deltas', () => {
  let val = 20;
  for (let i = 0; i < 60; i++) {
    const next = stepExponentialGlide(val, 80, 1 / 60, 0.22, 0.04);
    assert.ok(next >= val && next <= 80, `Expected monotonic glide within [20, 80], got ${next}`);
    val = next;
  }
  assert.ok(val > 78 && val <= 80, `Expected near-convergence after 1s, got ${val}`);
  assert.equal(stepExponentialGlide(79.98, 80, 1 / 60, 0.22, 0.04), 80, 'Snaps cleanly inside epsilon');
  assert.equal(stepExponentialGlide(50, 80, 0, 0.22, 0.04), 50, 'Zero dt leaves value unchanged');
});

test('Manual Sim (no Smart Trainer) shows Target Watt Meter when pulling on the front or Up Next at 2nd wheel, and hides 3rd+ wheel DS queue directives', () => {
  const mateFront = makeRider({
    id: 'sim-dom-front',
    isUserTeam: true,
    teamRole: 'domestique',
    distance: 5010,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const mateMid = makeRider({
    id: 'sim-dom-mid',
    isUserTeam: true,
    teamRole: 'domestique',
    distance: 5007.5,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const player = makeRider({
    id: 'sim-dom-player',
    isPlayer: true,
    isTrainerControlled: false,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    distance: 5008.0,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const group = makeGroup([mateFront, mateMid, player]);
  group.pacelineState = {
    activePullerId: player.id,
    queue: [player.id, mateFront.id, mateMid.id],
    phase: 'pulling',
    phaseTimer: 5,
    pullDuration: 30,
    dropDuration: 5,
  };

  // Front-row pull (<=3m) in Manual Sim -> meter MUST appear
  const frontPullMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders: [mateFront, mateMid, player],
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-pull-front', showWattMeter: true, targetRole: 'pull', targetWatts: 392 }),
  });
  assert.equal(frontPullMeter.visible, true, 'Front-row pull must show target meter even in Manual Sim');
  assert.equal(frontPullMeter.mode, 'pull');

  // 3rd wheel in Pace Queue without Smart Trainer -> stays hidden until 2nd wheel (Up Next) or Front Pull
  player.distance = 5004;
  player.pacelinePhase = 'following';
  group.pacelineState.activePullerId = mateFront.id;
  group.pacelineState.queue = [mateFront.id, mateMid.id, player.id];
  const thirdWheelSimMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders: [mateFront, mateMid, player],
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-queue', showWattMeter: true, targetRole: 'pull', targetWatts: 372 }),
  });
  assert.equal(thirdWheelSimMeter.visible, false, '3rd-wheel DS Pace Queue stays hidden without Smart Trainer');
});

test('Smart-Trainer domestique joining a peloton Pace rotation slots near front (2nd wheel) and is prioritized in Lead-Out trains', () => {
  const rivalPacers = Array.from({ length: 4 }, (_, i) =>
    makeRider({
      id: `rival-pacer-${i}`,
      team: 'Rival Team',
      isUserTeam: false,
      teamRole: 'domestique',
      distance: 10020 - i * 2,
      targetRole: 'pull',
      pacelinePhase: i === 0 ? 'pulling' : 'following',
    })
  );
  const player = makeRider({
    id: 'trainer-dom-player',
    team: 'Team A',
    isPlayer: true,
    isTrainerControlled: true,
    isUserTeam: true,
    raceMode: 'team',
    teamRole: 'domestique',
    rating: 72,
    distance: 10005,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const strongAiDom1 = makeRider({
    id: 'ai-dom-1',
    team: 'Team A',
    isUserTeam: true,
    teamRole: 'domestique',
    rating: 86,
    distance: 10003,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const strongAiDom2 = makeRider({
    id: 'ai-dom-2',
    team: 'Team A',
    isUserTeam: true,
    teamRole: 'domestique',
    rating: 85,
    distance: 10001,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const teamLeader = makeRider({
    id: 'team-leader',
    team: 'Team A',
    isUserTeam: true,
    teamRole: 'leader',
    rating: 90,
    distance: 10002,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const packFill = Array.from({ length: 6 }, (_, i) =>
    makeRider({
      id: `pack-${i}`,
      team: 'Team C',
      isUserTeam: false,
      teamRole: 'domestique',
      distance: 9998 - i * 1.5,
      targetRole: 'draft',
    })
  );

  const allRiders = [...rivalPacers, player, strongAiDom1, strongAiDom2, teamLeader, ...packFill];
  const group = makeGroup(allRiders, 'g-pace-priority');
  // Rival pacers are already rotating in a 4-rider queue before our DS switches to Pace ('work')
  group.pacelineState = {
    activePullerId: rivalPacers[0].id,
    queue: rivalPacers.map((r) => r.id),
    phase: 'pulling',
    phaseTimer: 12,
    pullDuration: 30,
    dropDuration: 5,
  };

  updateGroupPacelines([group], allRiders, 0.5, 'work');
  assert.ok(group.pacelineState, 'Paceline state should exist');
  assert.equal(
    group.pacelineState.queue[1],
    player.id,
    `Smart-Trainer domestique joining Pace should slot into 2nd wheel (index 1), got queue [${group.pacelineState.queue.join(', ')}]`
  );

  // Healthy Smart-Trainer domestique is also prioritized into the 2-rider Lead-Out train ahead of reserve AI doms
  const leadOutTrain = getLeadOutTrainRiders('Team A', allRiders, 2, true);
  assert.equal(leadOutTrain.length, 2);
  assert.ok(
    leadOutTrain.some((r) => r.id === player.id),
    `Expected healthy Smart-Trainer domestique in 2-rider Lead-Out train, got [${leadOutTrain.map((r) => r.id).join(', ')}]`
  );
});

test('Accelerating mid-pack (>3m behind group leader) never triggers PULLING badge or Target Meter, while 2nd wheel shows Up Next and <=3m front row shows both PULLING and Target Meter', () => {
  const aiTractors = [
    makeRider({
      id: 'tractor-1',
      team: 'Team B',
      teamRole: 'domestique',
      distance: 12020,
      targetRole: 'pull',
      pacelinePhase: 'pulling',
    }),
    makeRider({
      id: 'tractor-2',
      team: 'Team C',
      teamRole: 'domestique',
      distance: 12018,
      targetRole: 'pull',
      pacelinePhase: 'following',
    }),
  ];
  const packRiders = Array.from({ length: 12 }, (_, i) =>
    makeRider({
      id: `pel-${i}`,
      team: `Team ${i + 4}`,
      distance: 12016 - i * 1.2,
      targetRole: 'draft',
      pacelinePhase: 'following',
    })
  );
  // Player (Team Leader in Stage Race) buried mid-pack (11m behind front) and accelerating hard (targetRole='pull')
  const player = makeRider({
    id: 'stage-leader-player',
    team: 'Team A',
    isPlayer: true,
    isUserTeam: true,
    isTrainerControlled: true,
    raceMode: 'team',
    teamRole: 'leader',
    distance: 12009,
    targetRole: 'pull',
    draftBenefit: 0,
    pacelinePhase: 'following',
  });
  const allRiders = [...aiTractors, ...packRiders, player];
  const group = makeGroup(allRiders, 'g-stage-peloton');

  // 1. Accelerating mid-pack in multi-tractor peloton: NO PULLING phase, NO Target Meter
  updateGroupPacelines([group], allRiders, 0.5, 'sit-in');
  assert.equal(player.pacelinePhase, 'following', 'Mid-pack player accelerating (>3m behind front) must NOT enter pulling phase');
  const midPackMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(midPackMeter.visible, false, 'Mid-pack accelerating player must NOT see Target Wattage Meter');

  // 2. Also verify calm/single-puller peloton fallback (<2 activeWorkPullers) does NOT mark mid-pack accelerating player pulling
  aiTractors[0].targetRole = 'draft';
  aiTractors[1].targetRole = 'draft';
  const soloPackGroup = makeGroup(allRiders, 'g-stage-peloton-calm');
  updateGroupPacelines([soloPackGroup], allRiders, 0.5, 'sit-in');
  assert.equal(
    player.pacelinePhase,
    'following',
    'Mid-pack accelerating player in calm peloton must NOT enter pulling phase'
  );
  aiTractors[0].targetRole = 'pull';
  aiTractors[1].targetRole = 'pull';

  // 3. Player moves up to 2nd wheel behind front tractor (1.6m behind, drafting): NO PULLING badge, Up Next meter visible!
  player.distance = 12018.4;
  player.targetRole = 'draft';
  player.draftBenefit = 0.28;
  const secondWheelGroup = makeGroup(allRiders, 'g-stage-2nd');
  updateGroupPacelines([secondWheelGroup], allRiders, 0.5, 'sit-in');
  assert.equal(player.pacelinePhase, 'following', '2nd wheel drafting player should NOT show PULLING badge yet');
  const upNextMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [secondWheelGroup],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(upNextMeter.visible, true, '2nd wheel player in large peloton should see Up Next meter');
  assert.equal(upNextMeter.mode, 'up-next');

  // 4. Player pulls into the front row (<=3m behind leader, exposed in the wind pushing pull watts): PULLING + Target Meter!
  player.distance = 12018.5;
  player.targetRole = 'pull';
  player.draftBenefit = 0.04;
  const frontRowGroup = makeGroup(allRiders, 'g-stage-front-row');
  updateGroupPacelines([frontRowGroup], allRiders, 0.5, 'sit-in');
  assert.equal(player.pacelinePhase, 'pulling', 'Player pushing in the wind within 3m front row must enter pulling phase');
  const frontRowMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [frontRowGroup],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(frontRowMeter.visible, true, 'Front-row pulling player in large peloton must see Target Wattage Meter');
  assert.equal(frontRowMeter.mode, 'pull');

  // 5. Neutralized rollout clears both PULLING phase and Target Wattage Meter even at 1st wheel
  player.distance = 12021;
  const neutralGroup = makeGroup(allRiders, 'g-stage-neutral');
  updateGroupPacelines([neutralGroup], allRiders, 0.5, 'sit-in', 30, true);
  assert.equal(player.pacelinePhase, 'following', 'Neutralized rollout must suppress PULLING badge');
  const neutralMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [neutralGroup],
    teamOrder: 'sit-in',
    userPowerProfile: TEST_PROFILE,
    isNeutralized: true,
  });
  assert.equal(neutralMeter.visible, false, 'Neutralized rollout must hide Target Wattage Meter');
});

test('Working player rotating off in a mixed small group auto-slots behind the last working wheel ahead of sit-in slackers and populates pacelineQueueStrip', () => {
  const player = makeRider({
    id: 'p-worker',
    name: 'Alex Yates',
    isPlayer: true,
    isTrainerControlled: false,
    raceMode: 'rivals',
    teamRole: 'leader',
    distance: 6012,
    speed: 11.5,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const worker2 = makeRider({
    id: 'w-2',
    name: 'Marco Pantani',
    team: 'Team B',
    raceMode: 'rivals',
    distance: 6009.5,
    speed: 11.2,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const worker3 = makeRider({
    id: 'w-3',
    name: 'Jonas Vingegaard',
    team: 'Team C',
    raceMode: 'rivals',
    distance: 6007.0,
    speed: 11.2,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const slacker = makeRider({
    id: 's-4',
    name: 'Jasper WheelSucker',
    team: 'Team D',
    raceMode: 'rivals',
    distance: 6002.0,
    speed: 11.2,
    targetRole: 'draft', // Sitting in at the back!
    pacelinePhase: 'following',
  });

  const allRiders = [player, worker2, worker3, slacker];
  const group = makeGroup(allRiders, 'g-mixed-break');
  updateGroupPacelines([group], allRiders, 0);

  // Verify ordered pacelineQueueStrip tags working vs slacking riders
  const initialMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(initialMeter.pacelineStripVisible, true);
  assert.equal(initialMeter.workingRidersCount, 3);
  assert.equal(initialMeter.slackingRidersCount, 1);
  assert.equal(initialMeter.pacelineQueueStrip.length, 4);
  assert.equal(initialMeter.pacelineQueueStrip[0].roleTag, 'pulling');
  assert.equal(initialMeter.pacelineQueueStrip[1].roleTag, 'up-next');
  assert.equal(initialMeter.pacelineQueueStrip[2].roleTag, 'working');
  assert.equal(initialMeter.pacelineQueueStrip[3].roleTag, 'slacking');
  assert.equal(initialMeter.pacelineQueueStrip[3].pullDurationSec, 3);

  // Player presses [O] Rotate Off: targets worker3 (last working wheel), NOT slacker!
  const rotRes = triggerPlayerRotateOff({
    player,
    allRiders,
    groups: [group],
  });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(player.rotateOffTargetRiderId, worker3.id);
  assert.ok(
    group.pacelineState!.queue.indexOf(player.id) < group.pacelineState!.queue.indexOf(slacker.id),
    'Rotating working player slots into queue ahead of sit-in slacker'
  );

  // Once player drops to 6004.7m (2.3m behind worker3 at 6007.0m >= 2.2m, still 2.7m AHEAD of slacker at 6002.0m):
  // Enters REJOINING toward 0.0 and completes to WORKING_LINE once < 0.2m!
  player.distance = 6004.7;
  player.laneOffset = 0.70;
  player.speed = 10.4;
  updateGroupPacelines([group], allRiders, 0.2);
  assert.equal(player.pacelineRotationState, 'REJOINING');
  assert.equal(player.pacelineLaneTarget, 0.0);

  player.laneOffset = 0.05;
  updateGroupPacelines([group], allRiders, 0.2);

  assert.equal(player.pacelinePhase, 'following', 'Player slots in immediately behind last working wheel');
  assert.equal(player.pacelineRotationState, 'WORKING_LINE');
  assert.equal(player.pacelineLaneTarget, 0.0);
  assert.equal(player.playerRotateOffTimer, 0);
  assert.equal(player.recentSpeech, 'Slotted behind rotation!');
  assert.ok(player.speed >= worker3.speed, 'Non-trainer player speed matches target wheel on slot-in');
});

test('Riders never stay in the wheel, follow lane, or auto-brake behind a rotating-off rider', () => {
  // 1. Protected team leader does NOT treat a rotating-off pulling domestique as an active pulling dom
  const rotDom = makeRider({
    id: 'rot-dom',
    team: 'Team A',
    raceMode: 'team',
    teamRole: 'domestique',
    targetRole: 'pull',
    pacelinePhase: 'rotating-off',
    rotatingTimer: 1.2,
    distance: 5004.0,
    speed: 10.2,
    power: 160,
    laneOffset: 0.65,
  });
  rotDom.pacelineLaneTarget = 0.70;
  const activeDom = makeRider({
    id: 'active-dom',
    team: 'Team A',
    raceMode: 'team',
    teamRole: 'domestique',
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    distance: 5006.5,
    speed: 11.8,
    power: 350,
    laneOffset: 0.0,
  });
  const leader = makeRider({
    id: 'team-leader-no-rot-follow',
    team: 'Team A',
    raceMode: 'team',
    teamRole: 'leader',
    targetRole: 'draft',
    pacelinePhase: 'following',
    distance: 5002.0,
    speed: 11.8,
    power: 260,
    laneOffset: 0.0,
  });
  const teamGroup = makeGroup([activeDom, rotDom, leader], 'g-dom-rot');
  const activeDoms = getActiveTeamPullingDomsInGroup(leader, [activeDom, rotDom, leader]);
  assert.deepEqual(
    activeDoms.map((d) => d.id),
    [activeDom.id],
    'Rotating-off domestique must be excluded from active pulling domestiques'
  );
  updateTacticalLanes([activeDom, rotDom, leader], [teamGroup]);
  assert.ok(
    Math.abs(leader.pacelineLaneTarget ?? 0) < 0.25,
    `Team leader must stay on working line instead of following rotating-off domestique lane (got ${leader.pacelineLaneTarget})`
  );

  // 2. Follower with followTargetId releases lock immediately when target begins rotating off
  const followed = makeRider({
    id: 'followed-rot',
    team: 'Team B',
    distance: 5004.1,
    speed: 10.3,
    power: 150,
    laneOffset: 0.60,
    pacelinePhase: 'rotating-off',
    playerRotateOffTimer: 3.5,
  });
  const marker = makeRider({
    id: 'marker-follower',
    team: 'Team C',
    distance: 5002.0,
    speed: 11.8,
    power: 270,
    laneOffset: 0.0,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  marker.followTargetId = followed.id;
  const followGroup = makeGroup([followed, marker], 'g-follow-rot');
  const followEval = calculateTacticalWattage(marker, 'draft', [followed, marker], [followGroup]);
  assert.equal(marker.followTargetId, null, 'followTargetId must clear when target starts rotating off');
  assert.notEqual(
    followEval.tetheredRiderName,
    followed.name,
    'Follower must not tether to a rotating-off rider'
  );

  // 3. 2nd-wheel puller does not match the slower drop-back speed of a rotating-off leader ahead
  const pullerNext = makeRider({
    id: 'puller-next',
    team: 'Team D',
    distance: 5002.0,
    speed: 11.8,
    power: 320,
    laneOffset: 0.0,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const pullGroup = makeGroup([followed, pullerNext], 'g-pull-rot');
  const pullEval = calculateTacticalWattage(pullerNext, 'pull', [followed, pullerNext], [pullGroup]);
  assert.notEqual(
    pullEval.tetheredRiderName,
    followed.name,
    'Next puller must not tether to rotating-off rider ahead'
  );
  assert.ok(
    pullEval.calculatedWatts >= pullerNext.criticalPower * 0.75,
    `Next puller should roll through at front pace instead of braking behind rotating-off rider (got ${pullEval.calculatedWatts}W)`
  );

  // 4. applyPacelineCollisionAutoBrake does not brake or cut power behind a rotating-off rider peeling off
  const peelingLeader = makeRider({
    id: 'peeling-leader',
    distance: 5003.6,
    speed: 10.1,
    power: 140,
    laneOffset: 0.08, // still inside 0.21 rail during initial peel-off frames
    pacelinePhase: 'rotating-off',
    rotatingTimer: 0.2,
  });
  const passingFollower = makeRider({
    id: 'passing-follower',
    distance: 5002.0,
    speed: 11.8,
    power: 310,
    laneOffset: 0.0,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  passingFollower.controlMode = 'tactical';
  applyPacelineCollisionAutoBrake([peelingLeader, passingFollower], 1 / 30);
  assert.equal(
    passingFollower.speed,
    11.8,
    'Collision auto-brake must not slow down a rider rolling past a rotating-off rider'
  );
  assert.equal(
    passingFollower.power,
    310,
    'Collision auto-brake must not cut power behind a rotating-off rider'
  );
});

test('Position-based rotate-off continues past 5s in a 6-rider breakaway, feathers brakes safely, never gets dropped, and slots ahead of slackers', () => {
  const player = makeRider({
    id: 'p-break-rot',
    name: 'Alex Leader',
    isPlayer: true,
    isUserTeam: true,
    distance: 8010.0,
    speed: 13.0,
    power: 380,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    laneOffset: 0.0,
  });
  const w2 = makeRider({
    id: 'w2',
    name: 'Rider Two',
    team: 'Team B',
    distance: 8008.2,
    speed: 13.0,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const w3 = makeRider({
    id: 'w3',
    name: 'Rider Three',
    team: 'Team C',
    distance: 8006.4,
    speed: 13.0,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const w4 = makeRider({
    id: 'w4',
    name: 'Rider Four',
    team: 'Team D',
    distance: 8004.6,
    speed: 13.0,
    targetRole: 'pull',
    pacelinePhase: 'following',
  });
  const s1 = makeRider({
    id: 's1',
    name: 'Slacker One',
    team: 'Team E',
    distance: 8002.8,
    speed: 13.0,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });
  const s2 = makeRider({
    id: 's2',
    name: 'Slacker Two',
    team: 'Team F',
    distance: 8001.0,
    speed: 13.0,
    targetRole: 'draft',
    pacelinePhase: 'following',
  });

  const allRiders = [player, w2, w3, w4, s1, s2];
  const group = makeGroup(allRiders, 'g-6-break');
  const crosswindSkew = 0.14; // echelon to +lane -> peel-off to -1 (away from wind/line)

  updateGroupPacelines([group], allRiders, 0, 'work', undefined, false, true, crosswindSkew);

  const rotRes = triggerPlayerRotateOff({
    player,
    allRiders,
    groups: [group],
    crosswindSkew,
  });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(player.rotateOffSide, resolveRotateOffSide(crosswindSkew, 0));
  assert.equal(player.rotateOffSide, -1, 'Positive crosswindSkew peels off to -1 (opposite working echelon)');
  assert.equal(player.rotateOffTargetRiderId, w4.id, 'Targets last working rider w4 ahead of slackers');

  // Verify live meter reports meters & stage (no 5.0s countdown text)
  const startMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(startMeter.mode, 'rotating-off');
  assert.ok(startMeter.rotateOffRemainingMeters > 5.0, 'Tracks live remaining meters to target wheel');
  assert.ok(!startMeter.headlineText.includes('5.0s'), `No 5.0s timer in headline: ${startMeter.headlineText}`);

  // Simulate realistic 0.1s physics steps where the group holds 13.0 m/s and player drops via brake feathering
  const dt = 0.1;
  let elapsed = 0;
  let minSpeedObserved = player.speed;
  let sawBrakingStage = false;
  let stillRotatingPastHalfway = false;
  let completedAtSec = -1;

  for (let step = 0; step < 120; step++) {
    elapsed += dt;
    for (const r of [w2, w3, w4, s1, s2]) {
      r.distance += r.speed * dt;
    }
    player.laneOffset += ((player.pacelineLaneTarget ?? 0) - player.laneOffset) * Math.min(1, 3.5 * dt);
    const plan = computeRotateOffSpeedPlan(player, w4, 13.0);
    if (plan.stage === 'braking') sawBrakingStage = true;
    player.distance += player.speed * dt;

    updateGroupPacelines([group], allRiders, dt, 'work', undefined, false, true, crosswindSkew);

    if (player.speed < minSpeedObserved) minSpeedObserved = player.speed;
    if (elapsed >= 3.0 && player.distance > w4.distance - 1.75 && player.pacelinePhase === 'rotating-off') {
      stillRotatingPastHalfway = true;
    }
    if (player.pacelinePhase === 'following') {
      completedAtSec = elapsed;
      break;
    }
  }

  assert.ok(sawBrakingStage, 'Entered brake-feathering stage while ahead of target wheel');
  assert.ok(completedAtSec > 0 && completedAtSec < 12.0, `Completed slot-in smoothly in ${completedAtSec.toFixed(1)}s`);
  assert.ok(
    stillRotatingPastHalfway || completedAtSec > 2.0,
    'Rotation took realistic time to clear working line'
  );
  assert.ok(
    player.distance <= w4.distance - 1.5,
    `Slotted cleanly behind w4 (gap=${(w4.distance - player.distance).toFixed(2)}m)`
  );
  assert.ok(
    player.distance > s2.distance - 1.5,
    'Slotted ahead of tail slackers rather than dropping off the back of the group'
  );
  assert.ok(
    player.speed >= w4.speed - 0.35,
    `Matched pace upon slot-in without getting dropped (player=${player.speed.toFixed(2)} vs w4=${w4.speed.toFixed(2)})`
  );
  assert.ok(
    minSpeedObserved >= w4.speed - 2.0,
    `Anti-drop floor prevented excessive braking (minSpeed=${minSpeedObserved.toFixed(2)} m/s)`
  );

  // Also explicitly verify NO 5-second cutoff: if rider drifts slowly so still ahead of w4 at t=5.5s, they keep rotating
  const slowPlayer = makeRider({
    id: 'slow-rot-player',
    isPlayer: true,
    distance: 9012.0,
    speed: 12.6,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
  });
  const slowW2 = makeRider({ id: 'sw2', distance: 9010.0, speed: 12.6, targetRole: 'pull' });
  const slowW3 = makeRider({ id: 'sw3', distance: 9006.0, speed: 12.6, targetRole: 'pull' });
  const slowW4 = makeRider({ id: 'sw4', distance: 9002.0, speed: 12.6, targetRole: 'pull' });
  const slowGroup = makeGroup([slowPlayer, slowW2, slowW3, slowW4], 'g-no-5s-cutoff');
  updateGroupPacelines([slowGroup], [slowPlayer, slowW2, slowW3, slowW4], 0);
  triggerPlayerRotateOff({ player: slowPlayer, allRiders: [slowPlayer, slowW2, slowW3, slowW4], groups: [slowGroup] });

  for (let s = 0; s < 55; s++) {
    slowPlayer.distance = slowW4.distance + 3.0;
    slowPlayer.speed = 12.0;
    updateGroupPacelines([slowGroup], [slowPlayer, slowW2, slowW3, slowW4], 0.1);
  }
  assert.equal(
    slowPlayer.pacelinePhase,
    'rotating-off',
    'Must NOT cut off at 5.0s while still 3m ahead of target wheel'
  );
});

test('2-rider paceline follower sitting abreast of active puller eases back to tuck onto puller wheel instead of riding side-by-side', () => {
  const bluePuller = makeRider({
    id: 'blue-21',
    name: 'Blue Puller',
    bib: 21,
    team: 'Team Blue',
    distance: 5000.0,
    speed: 12.4,
    power: 370,
    groupPosition: 1,
    targetRole: 'pull',
    pacelinePhase: 'pulling',
    laneOffset: -0.25,
    draftBenefit: 0,
  });
  const redFollower = makeRider({
    id: 'red-61',
    name: 'Red Follower',
    bib: 61,
    team: 'Team Red',
    distance: 4999.6,
    speed: 12.4,
    power: 310,
    groupPosition: 2,
    targetRole: 'pull',
    pacelinePhase: 'following',
    laneOffset: 0.45,
    draftBenefit: 0.02,
  });
  const group = makeGroup([bluePuller, redFollower], 'g-two-up');
  group.pacelineState = {
    activePullerId: bluePuller.id,
    phase: 'pulling',
    phaseTimer: 4.0,
    pullDuration: 22.0,
    dropDuration: 0,
    queue: [bluePuller.id, redFollower.id],
  };

  const pullRoleEval = calculateTacticalWattage(
    redFollower,
    'pull',
    [bluePuller, redFollower],
    [group]
  );
  assert.ok(
    pullRoleEval.calculatedWatts < bluePuller.power - 40,
    `Queued 2nd-wheel follower abreast of puller should ease watts to tuck in (got ${pullRoleEval.calculatedWatts}W vs puller ${bluePuller.power}W)`
  );

  const draftRoleEval = calculateTacticalWattage(
    redFollower,
    'draft',
    [bluePuller, redFollower],
    [group]
  );
  assert.ok(
    draftRoleEval.calculatedWatts < bluePuller.power - 40,
    `Drafting 2nd-wheel follower in 2-rider group floating in wind should ease into draft (got ${draftRoleEval.calculatedWatts}W)`
  );
});

test('Big-group rotate-off caps drop depth to a handful of riders instead of dropping to the back of the pack', () => {
  const buildBigPack = (isGroupRide: boolean) => {
    const riders: RiderState[] = [];
    for (let i = 0; i < 18; i++) {
      riders.push(
        makeRider({
          id: i === 0 ? 'player' : `r-${i}`,
          isPlayer: i === 0,
          name: i === 0 ? 'You' : `Rider ${i}`,
          team: `Team ${i % 6}`,
          distance: 10050 - i * 1.9,
          speed: 12.8,
          currentGradient: 0.0,
          raceMode: isGroupRide ? 'group-ride' : 'rivals',
          targetRole: i < 12 ? 'pull' : 'draft',
          breakawayCoopChoice: i === 0 ? 'pull' : undefined,
          pacelinePhase: i === 0 ? 'pulling' : 'following',
        })
      );
    }
    return riders;
  };

  // 1. Large race pack (12 working riders + 6 drafters): cap at ROTATE_OFF_MAX_DROP_POSITIONS (5th passing rider)
  const racePack = buildBigPack(false);
  const raceSlot = findRotateOffSlotTargetRider(racePack[0], racePack, false);
  assert.equal(
    raceSlot.targetRider?.id,
    `r-${ROTATE_OFF_MAX_DROP_POSITIONS}`,
    `Expected target to cap at rider #${ROTATE_OFF_MAX_DROP_POSITIONS} instead of dropping behind all 12 pullers (got ${raceSlot.targetRider?.id})`
  );

  // 2. Large Group Ride (18 riders): cap at 5th passing rider and verify full simulation slots near the front (~6th wheel)
  const grPack = buildBigPack(true);
  const grGroup = makeGroup(grPack, 'g-big-gr');
  updateGroupPacelines([grGroup], grPack, 0, 'work');

  const rotRes = triggerPlayerRotateOff({
    player: grPack[0],
    allRiders: grPack,
    groups: [grGroup],
  });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(
    grPack[0].rotateOffTargetRiderId,
    `r-${ROTATE_OFF_MAX_DROP_POSITIONS}`,
    'Big group ride rotate-off must latch onto the 5th passing rider, not rider #17 at the tail'
  );

  const dt = 0.1;
  let merged = false;
  for (let step = 0; step < 160; step++) {
    for (let i = 1; i < grPack.length; i++) {
      grPack[i].distance += grPack[i].speed * dt;
    }
    grPack[0].laneOffset += ((grPack[0].pacelineLaneTarget ?? 0) - grPack[0].laneOffset) * Math.min(1, 3.5 * dt);
    grPack[0].distance += grPack[0].speed * dt;
    updateGroupPacelines([grGroup], grPack, dt, 'work');
    if (grPack[0].pacelinePhase === 'following') {
      merged = true;
      break;
    }
  }
  assert.equal(merged, true, 'Player completed capped rotate-off smoothly in big group');
  const ridersAheadAfterMerge = grPack.filter(
    (r) => r.id !== grPack[0].id && r.distance > grPack[0].distance
  ).length;
  assert.ok(
    ridersAheadAfterMerge >= 4 && ridersAheadAfterMerge <= 7,
    `Player should slot back in after ~5 riders passed, not drop to the back (riders ahead: ${ridersAheadAfterMerge} of 17)`
  );
  assert.ok(
    grPack[0].distance > grPack[grPack.length - 1].distance + 12,
    'Player remained near the front of the 18-rider pack rather than dropping to the tail'
  );
});

test('Climbing rotate-off slots cleanly behind the immediate next rider while preserving climbing speed and power', () => {
  const climbRiders: RiderState[] = [];
  for (let i = 0; i < 10; i++) {
    climbRiders.push(
      makeRider({
        id: i === 0 ? 'player' : `c-${i}`,
        isPlayer: i === 0,
        name: i === 0 ? 'You' : `Climber ${i}`,
        team: `Team ${i % 5}`,
        distance: 6025 - i * 1.9,
        speed: 6.2, // ~22.3 km/h on a 6% climb
        currentGradient: 0.06,
        criticalPower: 380,
        weightKg: 66,
        bikeWeightKg: 7.5,
        targetRole: 'pull',
        breakawayCoopChoice: i === 0 ? 'pull' : undefined,
        pacelinePhase: i === 0 ? 'pulling' : 'following',
      })
    );
  }

  const climbGroup = makeGroup(climbRiders, 'g-climb-10');
  updateGroupPacelines([climbGroup], climbRiders, 0, 'work');

  const rotRes = triggerPlayerRotateOff({
    player: climbRiders[0],
    allRiders: climbRiders,
    groups: [climbGroup],
  });
  assert.equal(rotRes.rotatedOff, true);
  assert.equal(
    climbRiders[0].rotateOffTargetRiderId,
    'c-1',
    `On a 6% climb, rotating rider must target the rider immediately behind (c-1), got ${climbRiders[0].rotateOffTargetRiderId}`
  );

  // Speed plan on a climb must never feather brakes, must keep speed delta small, and must keep solid climbing watts
  const climbPlan = computeRotateOffSpeedPlan(climbRiders[0], climbRiders[1], 6.2);
  assert.equal(climbPlan.shouldFeatherBrakes, false, 'Must not feather brakes while rotating off uphill');
  assert.ok(
    climbPlan.targetSpeedMps >= 6.2 - 0.65,
    `Climb rotate-off must avoid harsh speed deltas (target=${climbPlan.targetSpeedMps.toFixed(2)} m/s vs 6.20 m/s)`
  );
  assert.ok(
    climbPlan.targetWatts >= 190,
    `Climb rotate-off must keep steady climbing power instead of cutting to coast (got ${climbPlan.targetWatts}W)`
  );

  // HUD meter should reflect climb ease rather than Z1 flat coasting
  const climbMeter = evaluatePlayerPullAndMeterState({
    player: climbRiders[0],
    allRiders: climbRiders,
    groups: [climbGroup],
    userPowerProfile: TEST_PROFILE,
  });
  assert.equal(climbMeter.mode, 'rotating-off');
  assert.ok(
    climbMeter.targetProWatts >= 200,
    `Climb rotate-off HUD target must stay at steady climbing ease (got ${climbMeter.targetProWatts}W)`
  );
  assert.ok(
    !climbMeter.subheadlineText.includes('FEATHERING BRAKES'),
    `Climb rotate-off HUD should not tell player to feather brakes (${climbMeter.subheadlineText})`
  );

  // Simulate slotting directly behind c-1 and verify minimal speed dip & immediate 2nd-wheel tuck
  const dt = 0.1;
  let minClimbSpeed = climbRiders[0].speed;
  let merged = false;
  for (let step = 0; step < 160; step++) {
    for (let i = 1; i < climbRiders.length; i++) {
      climbRiders[i].distance += climbRiders[i].speed * dt;
    }
    climbRiders[0].laneOffset += ((climbRiders[0].pacelineLaneTarget ?? 0) - climbRiders[0].laneOffset) * Math.min(1, 3.5 * dt);
    climbRiders[0].distance += climbRiders[0].speed * dt;
    updateGroupPacelines([climbGroup], climbRiders, dt, 'work');
    if (climbRiders[0].speed < minClimbSpeed) minClimbSpeed = climbRiders[0].speed;
    if (climbRiders[0].pacelinePhase === 'following') {
      merged = true;
      break;
    }
  }

  assert.equal(merged, true, 'Climber cleanly slotted behind immediate next rider');
  assert.ok(
    minClimbSpeed >= 5.5,
    `Climber kept strong climbing speed without crashing pace (minSpeed=${minClimbSpeed.toFixed(2)} m/s vs 6.20 m/s)`
  );
  const aheadCount = climbRiders.filter(
    (r) => r.id !== climbRiders[0].id && r.distance > climbRiders[0].distance
  ).length;
  assert.ok(
    aheadCount <= 2,
    `Climber slotted right behind the rider behind them instead of dropping deep (riders ahead: ${aheadCount})`
  );
});





