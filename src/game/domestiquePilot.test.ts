import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialDomestiquePilotState,
  toggleDomestiquePilot,
  updateDomestiquePilotState,
  buildDomestiquePilotHudStatus,
} from './domestiquePilot.ts';
import { computeProtectedLeaderWheelGlueDecision, stepAiPowerRamp } from './ai.ts';
import { apply3DSoftWheelLockAndBlocking } from './drafting.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import { evaluatePlayerDomestiqueDsOrder } from './domestiqueOrders.ts';
import {
  createDsExecutionTracker,
  stepDsExecutionTracker,
  PROTECT_DRAFT_SHIELD_RATE_PER_MIN,
} from '../career/dsExecutionGrader.ts';
import type { CourseRoute, PelotonGroup, RiderState } from './types.ts';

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
    criticalPower: overrides.criticalPower ?? 350,
    maxSprintPower: overrides.maxSprintPower ?? 1000,
    weightKg: overrides.weightKg ?? 68,
    bikeWeightKg: 7.2,
    heightCm: 178,
    cdaBase: 0.30,
    wPrimeMax: overrides.wPrimeMax ?? 20000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    glycogenPercent: overrides.glycogenPercent ?? 90,
    distance: overrides.distance ?? 1000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 250,
    currentGradient: overrides.currentGradient ?? 0,
    currentCrr: 0.004,
    draftBenefit: overrides.draftBenefit ?? 0,
    posture: 'hoods',
    targetRole: overrides.targetRole ?? 'draft',
    hasFinished: overrides.hasFinished ?? false,
    isBonked: overrides.isBonked ?? false,
    lane3dM: overrides.lane3dM ?? 0,
    sprintTrainStatus: overrides.sprintTrainStatus ?? 'IDLE',
    ...overrides,
  } as RiderState;
}

function makeGroup(id: string, riders: RiderState[]): PelotonGroup {
  const lead = riders.reduce((m, r) => Math.max(m, r.distance), 0);
  return {
    id,
    name: id,
    riderIds: riders.map((r) => r.id),
    leadDistance: lead,
    avgSpeed: riders.reduce((s, r) => s + r.speed, 0) / Math.max(1, riders.length),
  } as PelotonGroup;
}

test('Pilot eligibility prioritizes assigned protected leader in draft pocket and toggles cleanly', () => {
  const player = makeRider({
    id: 'dom',
    name: 'Alex Helper',
    isPlayer: true,
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    careerProtectedLeaderId: 'l2',
    distance: 2000,
    lane3dM: 0.2,
  });
  const l1 = makeRider({
    id: 'l1',
    name: 'Marco Primary',
    teamRole: 'leader',
    distance: 1997.4,
    lane3dM: 0.2,
    draftBenefit: 0.35,
  });
  const l2 = makeRider({
    id: 'l2',
    name: 'Luca Assigned',
    teamRole: 'secondary-leader',
    distance: 1996.8,
    lane3dM: 0.25,
    draftBenefit: 0.30,
  });
  const rivalLeader = makeRider({
    id: 'rl',
    name: 'Rival Leader',
    team: 'Team B',
    teamRole: 'leader',
    distance: 1997.8,
    lane3dM: 0.2,
    draftBenefit: 0.4,
  });
  const riders = [player, l1, l2, rivalLeader];
  const groups = [makeGroup('g1', riders)];

  const init = createInitialDomestiquePilotState();
  const readyHud = buildDomestiquePilotHudStatus({ state: init, player, allRiders: riders, groups });
  assert.equal(readyHud.visible, true);
  assert.equal(readyHud.canEngage, true);
  assert.equal(readyHud.readyLeaderId, 'l2', 'careerProtectedLeaderId should win over role fallback');

  const engageRes = toggleDomestiquePilot({ state: init, player, allRiders: riders, groups });
  assert.equal(engageRes.toggled, true);
  assert.equal(engageRes.engaged, true);
  assert.equal(engageRes.nextState.active, true);
  assert.equal(engageRes.nextState.leaderId, 'l2');
  assert.equal(player.pilotedLeaderId, 'l2');
  assert.equal(l2.pilotedByRiderId, 'dom');
  assert.ok(!l1.pilotedByRiderId);
  assert.ok(engageRes.radioNotice?.message.includes('Assigned'));

  const releaseRes = toggleDomestiquePilot({
    state: engageRes.nextState,
    player,
    allRiders: riders,
    groups,
  });
  assert.equal(releaseRes.toggled, true);
  assert.equal(releaseRes.engaged, false);
  assert.equal(player.pilotedLeaderId, null);
  assert.equal(l2.pilotedByRiderId, null);
  assert.equal(releaseRes.releasedReason, 'manual-toggle');
});

test('Pilot stays unavailable for non-domestiques, solo/group rides, and leaders outside draft pocket', () => {
  const leaderPlayer = makeRider({
    id: 'lp',
    isPlayer: true,
    teamRole: 'leader',
    distance: 2000,
  });
  const domPlayer = makeRider({
    id: 'dp',
    isPlayer: true,
    teamRole: 'domestique',
    distance: 2000,
    lane3dM: 0,
  });
  const farLeader = makeRider({
    id: 'fl',
    teamRole: 'leader',
    distance: 1990,
    lane3dM: 0,
    draftBenefit: 0,
  });
  const riders = [domPlayer, farLeader];
  const groups = [makeGroup('g1', riders)];

  const hiddenForLeader = buildDomestiquePilotHudStatus({
    state: createInitialDomestiquePilotState(),
    player: leaderPlayer,
    allRiders: [leaderPlayer],
    groups: [],
  });
  assert.equal(hiddenForLeader.visible, false);

  const hiddenForGroup = buildDomestiquePilotHudStatus({
    state: createInitialDomestiquePilotState(),
    player: domPlayer,
    allRiders: riders,
    groups,
    isGroupRide: true,
  });
  assert.equal(hiddenForGroup.visible, false);

  const tooFar = buildDomestiquePilotHudStatus({
    state: createInitialDomestiquePilotState(),
    player: domPlayer,
    allRiders: riders,
    groups,
  });
  assert.equal(tooFar.visible, true);
  assert.equal(tooFar.canEngage, false);
  assert.ok(tooFar.disabledReason);
});

test('Pilot auto-releases on sprint/attack, wide gap, group split, bonk, and sustained behind-leader drift', () => {
  const setup = () => {
    const player = makeRider({
      id: 'dom',
      isPlayer: true,
      teamRole: 'domestique',
      distance: 2000,
      lane3dM: 0,
    });
    const leader = makeRider({
      id: 'ldr',
      name: 'Sam Star',
      teamRole: 'leader',
      distance: 1997.4,
      lane3dM: 0,
      draftBenefit: 0.3,
    });
    const riders = [player, leader];
    const groups = [makeGroup('g1', riders)];
    const engaged = toggleDomestiquePilot({
      state: createInitialDomestiquePilotState(),
      player,
      allRiders: riders,
      groups,
    });
    return { player, leader, riders, groups, state: engaged.nextState };
  };

  // Sprint/attack
  {
    const { player, leader, riders, groups, state } = setup();
    leader.targetRole = 'attack';
    const upd = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(upd.releasedReason, 'leader-launched');
    assert.equal(player.pilotedLeaderId, null);
    assert.equal(leader.pilotedByRiderId, null);
  }

  // Active train entry
  {
    const { player, leader, riders, groups, state } = setup();
    leader.sprintTrainStatus = 'IN_TRAIN';
    const upd = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(upd.releasedReason, 'leader-launched');
  }

  // Banner sprint contest breaks pilot immediately
  {
    const { player, leader, riders, groups, state } = setup();
    leader.contestingBannerId = 'banner-sprint-1';
    const upd = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(upd.releasedReason, 'leader-launched');
  }

  // Follow-attack breaks pilot immediately (urgent rival attack response)
  {
    const { player, leader, riders, groups, state } = setup();
    leader.targetRole = 'follow-attack';
    const upd = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(upd.releasedReason, 'leader-launched');
  }

  // Stretched gap 12..18m holds for stretch grace (3.5s) then releases; > 18m releases immediately
  {
    const { player, leader, riders, groups, state } = setup();
    player.distance = 2013; // 15.6m ahead -> inside 12..18m stretch grace window
    const hold = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 2.0 });
    assert.equal(hold.releasedReason, null, 'Brief stretch 12-18m should be forgiven during stretch grace');
    assert.equal(hold.nextState.active, true);
    const expired = updateDomestiquePilotState({
      state: hold.nextState,
      player,
      allRiders: riders,
      groups,
      dtSeconds: 2.0,
    });
    assert.equal(expired.releasedReason, 'gap-broken');
  }
  {
    const { player, leader, riders, groups, state } = setup();
    player.distance = 2016.5; // 19.1m ahead -> exceeds hardReleaseMaxLongM (18m)
    const hardBreak = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(hardBreak.releasedReason, 'gap-broken');
  }

  // Leader bonk
  {
    const { player, leader, riders, groups, state } = setup();
    leader.isBonked = true;
    const upd = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(upd.releasedReason, 'leader-bonked');
  }

  // Group split
  {
    const { player, leader, riders, state } = setup();
    const splitGroups = [makeGroup('g1', [player]), makeGroup('g2', [leader])];
    const upd = updateDomestiquePilotState({
      state,
      player,
      allRiders: riders,
      groups: splitGroups,
      dtSeconds: 0.1,
    });
    assert.equal(upd.releasedReason, 'gap-broken');
  }

  // Minor pack overshoot (<= 1.2m ahead) never disconnects and reports easing-back HUD status
  {
    const { player, leader, riders, groups, state } = setup();
    player.distance = leader.distance - 0.9;
    const tick1 = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 4.0 });
    assert.equal(tick1.releasedReason, null);
    assert.equal(tick1.nextState.active, true);
    assert.equal(tick1.nextState.behindLeaderTimerSec, 0);
    assert.equal(tick1.hud.leaderStatus, 'easing-back');
    assert.ok((tick1.hud.overshootAheadM ?? 0) > 0.8);
  }

  // Larger overshoot (1.2..5.5m ahead): generous 5.5s grace holds while leader eases back, then releases if sustained
  {
    const { player, leader, riders, groups, state } = setup();
    player.distance = leader.distance - 2.5;
    const mid = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 3.0 });
    assert.equal(mid.releasedReason, null);
    assert.equal(mid.nextState.active, true);
    assert.equal(mid.hud.leaderStatus, 'easing-back');
    const done = updateDomestiquePilotState({
      state: mid.nextState,
      player,
      allRiders: riders,
      groups,
      dtSeconds: 2.6,
    });
    assert.equal(done.releasedReason, 'pilot-behind');
    assert.equal(done.nextState.active, false);
  }

  // Hard overshoot (> 5.5m ahead) releases immediately
  {
    const { player, leader, riders, groups, state } = setup();
    player.distance = leader.distance - 6.0;
    const immediate = updateDomestiquePilotState({ state, player, allRiders: riders, groups, dtSeconds: 0.1 });
    assert.equal(immediate.releasedReason, 'pilot-behind');
  }
});

test('Piloted leader actively eases back when overshooting and ramps power much faster than passive drafting', () => {
  const pilot = makeRider({
    id: 'dom',
    isPlayer: true,
    teamRole: 'domestique',
    distance: 2000.0,
    speed: 12.0,
    power: 280,
    criticalPower: 350,
    pilotedLeaderId: 'ldr',
  });
  const overshotLeader = makeRider({
    id: 'ldr',
    teamRole: 'leader',
    criticalPower: 360,
    distance: 2002.2, // 2.2m ahead of pilot due to pack compression
    speed: 12.2,
    power: 260,
    pilotedByRiderId: 'dom',
  });

  const easeDecision = computeProtectedLeaderWheelGlueDecision(overshotLeader, [pilot, overshotLeader]);
  assert.ok(easeDecision, 'Overshot piloted leader within 4.5m must remain under active pilot control');
  assert.equal(easeDecision.isPiloted, true);
  assert.ok(
    easeDecision.targetPower <= Math.round(overshotLeader.criticalPower * 0.42),
    `Expected overshot leader to soft-pedal/ease back, got ${easeDecision.targetPower}W`
  );

  // Compare neuromuscular power ramp: piloted leader ramps much faster than passive drafting rider
  const passiveUp = stepAiPowerRamp({
    currentPowerWatts: 200,
    targetPowerWatts: 420,
    dtSeconds: 0.3,
    criticalPowerWatts: 360,
    targetRole: 'draft',
    isPiloted: false,
  });
  const pilotedUp = stepAiPowerRamp({
    currentPowerWatts: 200,
    targetPowerWatts: 420,
    dtSeconds: 0.3,
    criticalPowerWatts: 360,
    targetRole: 'draft',
    isPiloted: true,
  });
  assert.ok(
    pilotedUp > passiveUp + 40,
    `Expected piloted ramp-up (${pilotedUp.toFixed(1)}W) to be substantially faster than passive (${passiveUp.toFixed(1)}W)`
  );

  const passiveDown = stepAiPowerRamp({
    currentPowerWatts: 360,
    targetPowerWatts: 100,
    dtSeconds: 0.3,
    criticalPowerWatts: 360,
    targetRole: 'draft',
    isPiloted: false,
  });
  const pilotedDown = stepAiPowerRamp({
    currentPowerWatts: 360,
    targetPowerWatts: 100,
    dtSeconds: 0.3,
    criticalPowerWatts: 360,
    targetRole: 'draft',
    isPiloted: true,
  });
  assert.ok(
    pilotedDown < passiveDown - 40,
    `Expected piloted ramp-down (${pilotedDown.toFixed(1)}W) to ease off faster than passive (${passiveDown.toFixed(1)}W)`
  );
});

test('Piloted leader digs deep into W prime to match speed while respecting bonk and glycogen limits', () => {
  const pilot = makeRider({
    id: 'dom',
    isPlayer: true,
    teamRole: 'domestique',
    distance: 2005.5,
    speed: 14.0,
    lane3dM: -1.2,
    pilotedLeaderId: 'ldr',
  });
  const leaderHealthy = makeRider({
    id: 'ldr',
    teamRole: 'leader',
    criticalPower: 360,
    wPrimeMax: 20000,
    wPrimeBal: 18000, // 90%
    glycogenPercent: 85,
    distance: 2000.0,
    speed: 11.8,
    lane3dM: -1.2,
    draftBenefit: 0.25,
    pilotedByRiderId: 'dom',
  });

  const healthyRes = computeProtectedLeaderWheelGlueDecision(leaderHealthy, [pilot, leaderHealthy]);
  assert.ok(healthyRes);
  assert.equal(healthyRes.isPiloted, true);
  assert.equal(healthyRes.protectorId, 'dom');
  assert.ok(healthyRes.targetPower > leaderHealthy.criticalPower * 1.38, 'Piloted healthy leader should dig deeper than passive glue ceiling');

  const leaderLowW = makeRider({
    ...leaderHealthy,
    wPrimeBal: 2400, // 12%
  });
  const lowWRes = computeProtectedLeaderWheelGlueDecision(leaderLowW, [pilot, leaderLowW]);
  assert.ok(lowWRes);
  assert.ok(lowWRes.targetPower <= Math.round(leaderLowW.criticalPower * 1.05));

  const leaderLowGlycogen = makeRider({
    ...leaderHealthy,
    glycogenPercent: 8, // bonk danger
  });
  const bonkSafeRes = computeProtectedLeaderWheelGlueDecision(leaderLowGlycogen, [pilot, leaderLowGlycogen]);
  assert.ok(bonkSafeRes);
  assert.ok(bonkSafeRes.targetPower <= Math.round(leaderLowGlycogen.criticalPower * 0.97));
});

test('3D lateral solver and soft wheel lock glue piloted leader tightly onto player steering line', () => {
  const pilot = makeRider({
    id: 'dom',
    isPlayer: true,
    teamRole: 'domestique',
    distance: 1003.0,
    speed: 12.2,
    lane3dM: -1.8,
    playerLaneSide: 'left',
    pilotedLeaderId: 'ldr',
  });
  const leader = makeRider({
    id: 'ldr',
    teamRole: 'leader',
    distance: 1000.2,
    speed: 12.1,
    lane3dM: 0.4,
    pilotedByRiderId: 'dom',
  });
  const rival = makeRider({
    id: 'riv',
    team: 'Team B',
    teamRole: 'domestique',
    distance: 1001.8,
    speed: 12.1,
    lane3dM: -0.6,
  });

  const flatCourse: CourseRoute = {
    id: 'pilot-flat-10km',
    name: 'Pilot Flat Test',
    description: 'Flat test road',
    totalDistanceKm: 10,
    totalAscentMeters: 0,
    maxGradient: 0,
    sectors: [
      {
        id: 's1',
        name: 'Flat',
        startKm: 0,
        endKm: 10,
        description: 'Flat',
        avgGradient: 0,
        maxGradient: 0,
        terrainStyle: 'steady',
      },
    ],
  };
  const spline = new CourseSpline3D(flatCourse);
  const riders = [pilot, leader, rival];
  const solver = new PackPositioning3D();
  for (let i = 0; i < 75; i++) {
    for (const r of riders) r.distance += r.speed * (1 / 30);
    solver.update(riders, spline, 1 / 30, spline.totalDistanceM, false);
    apply3DSoftWheelLockAndBlocking(riders, 1 / 30);
  }

  assert.equal(leader.protectTargetKey, 'dom');
  assert.equal(leader.wheelLockLeaderId, 'dom');
  assert.ok(
    Math.abs((leader.lane3dM ?? 0) - (pilot.lane3dM ?? 0)) < 0.55,
    `Expected piloted leader to mirror pilot lane tightly (got leader=${leader.lane3dM}, pilot=${pilot.lane3dM})`
  );
});

test('DS Execution Grader awards full protection credit and post-release overtime rewards while piloting', () => {
  const baseTracker = createDsExecutionTracker({
    role: 'domestique',
    stageJob: 'protect-leader',
    referenceCpWatts: 320,
    protectedLeaderId: 'ldr',
    protectedLeaderLabel: 'L1',
    releaseDistanceKm: 10.0,
  });

  // Pre-release: piloting WITHOUT leader actually in draft only earns escort credit (+2.0/min), never full +4.0/min
  const nonDraftPilotState = stepDsExecutionTracker(
    baseTracker,
    {
      powerWatts: 310,
      distanceRemainingKm: 20.0,
      distanceCompletedKm: 5.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 3.2,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: false,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 280,
        pctCp: 88,
        urgency: 'action',
      },
    },
    60
  );
  assert.equal(nonDraftPilotState.lastMeterRatePerMin, 2.0);
  assert.equal(nonDraftPilotState.lastMeterReason, 'ESCORT <=5m');

  // Pre-release: 60s actively piloting WITH leader in draft earns full +4.0/min protection rate
  const preState = stepDsExecutionTracker(
    baseTracker,
    {
      powerWatts: 310,
      distanceRemainingKm: 20.0,
      distanceCompletedKm: 5.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 3.2,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      isPilotingLeader: true,
      activeDsOrder: {
        id: 'protect-escort',
        targetRole: 'draft',
        showWattMeter: false,
        targetWatts: 280,
        pctCp: 88,
        urgency: 'action',
      },
    },
    60
  );
  assert.equal(preState.lastMeterRatePerMin, PROTECT_DRAFT_SHIELD_RATE_PER_MIN);
  assert.equal(preState.domestiqueScore, 79);

  // Release at 10 km and stay piloting with leader in draft for 60s -> locks score & earns overtime Flex XP + Tier 1 DS Trust
  const postState = stepDsExecutionTracker(
    preState,
    {
      powerWatts: 300,
      distanceRemainingKm: 5.0,
      distanceCompletedKm: 12.0,
      inSameGroupAsProtectedLeader: true,
      gapToProtectedLeaderMeters: 3.0,
      aheadOfProtectedLeader: true,
      protectedLeaderInPlayerDraft: true,
      isPilotingLeader: true,
    },
    60
  );
  assert.equal(postState.dutyReleased, true);
  assert.equal(postState.lockedDomestiqueScore, 79);
  assert.equal(postState.domestiqueScore, 79);
  assert.equal(postState.overtimeActiveSeconds, 60);
  assert.ok(postState.overtimeBonusFlexXp > 0);
  assert.equal(postState.overtimeTrustBonus, 1);

  // Domestique DS order reflects active Pilot state
  const pilotDom = makeRider({
    id: 'dom',
    isPlayer: true,
    teamRole: 'domestique',
    stageJob: 'protect-leader',
    distance: 5000,
    pilotedLeaderId: 'ldr',
  });
  const pilotLdr = makeRider({
    id: 'ldr',
    name: 'Sam Star',
    teamRole: 'leader',
    distance: 4997,
    pilotedByRiderId: 'dom',
  });
  const dsOrder = evaluatePlayerDomestiqueDsOrder({
    player: pilotDom,
    allRiders: [pilotDom, pilotLdr],
    groups: [makeGroup('g1', [pilotDom, pilotLdr])],
    totalDistanceKm: 25,
  });
  assert.ok(dsOrder);
  assert.equal(dsOrder.id, 'protect-escort');
  assert.equal(dsOrder.roleBadge, 'PILOT · LOCKED');
});
