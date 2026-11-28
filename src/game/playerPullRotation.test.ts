import test from 'node:test';
import assert from 'node:assert/strict';

import {
  evaluatePlayerPullAndMeterState,
  triggerPlayerRotateOff,
} from './playerPullRotation.ts';
import { DomestiqueDsOrder } from './domestiqueOrders.ts';
import { updateGroupPacelines } from './drafting.ts';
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
    draftBenefit: 0,
    currentGradient: 0,
    laneOffset: 0,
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
    weightKg: 68,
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

test('Domestique visual and reactive DS orders hide the watt target meter even when at front of pack', () => {
  const player = makeRider({
    id: 'dom-player',
    isPlayer: true,
    isTrainerControlled: true,
    raceMode: 'team',
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 5010,
    targetRole: 'draft',
    pacelinePhase: 'pulling', // Even if briefly near front
  });
  const leader = makeRider({
    id: 'l1',
    isUserTeam: true,
    teamRole: 'leader',
    distance: 5008,
  });
  const others = Array.from({ length: 10 }, (_, i) =>
    makeRider({ id: `r-${i}`, team: `Team ${i + 2}`, distance: 5006 - i * 1.2 })
  );
  const allRiders = [player, leader, ...others];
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
    assert.equal(meter.visible, false, `Expected meter hidden for visual/reactive order ${spec.id}`);
    assert.equal(meter.mode, 'following');
  }

  // Manual [O] rotate-off still reveals the 5s drop-back bar cleanly
  triggerPlayerRotateOff({ player, allRiders, groups: [group] });
  const manualRotMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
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

  // 2. Pace queue when 3rd wheel -> stays hidden until 2nd wheel
  pState.queue = [mateFront.id, mateBack.id, player.id];
  const thirdWheelMeter = evaluatePlayerPullAndMeterState({
    player,
    allRiders,
    groups: [group],
    teamOrder: 'work',
    userPowerProfile: TEST_PROFILE,
    domestiqueDsOrder: makeDsOrder({ id: 'pace-queue', showWattMeter: true, targetRole: 'pull', targetWatts: 372 }),
  });
  assert.equal(thirdWheelMeter.visible, false, '3rd wheel in pace queue stays hidden until Up Next (2nd wheel)');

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

test('Team Leader and Solo Racer hide meter in large pelotons (>6 riders) and show meter in small breakaways (2-6 riders)', () => {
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

    // Large peloton (10 riders) at 1st wheel -> hidden
    const pelotonMates = Array.from({ length: 9 }, (_, i) =>
      makeRider({ id: `p-${i}`, team: `Team ${i + 2}`, raceMode, distance: 8008 - i * 1.2 })
    );
    const peloton = [player, ...pelotonMates];
    const largeGroup = makeGroup(peloton, 'g-large');

    const pelotonMeter = evaluatePlayerPullAndMeterState({
      player,
      allRiders: peloton,
      groups: [largeGroup],
      teamOrder: 'sit-in',
      userPowerProfile: TEST_PROFILE,
    });
    assert.equal(pelotonMeter.visible, false, `${raceMode} rider at front of 10-rider peloton should not see watt meter`);

    // Small breakaway (4 riders) at 1st wheel -> pull visible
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
