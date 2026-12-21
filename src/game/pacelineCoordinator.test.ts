import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CRACKED_AHEAD_RELIEF_SEC,
  HARMONY_THROUGH_AND_OFF_ENTER,
  HARMONY_THROUGH_AND_OFF_EXIT,
  PLAYER_DRAFT_TAIL_TOLERANCE_M,
  SINGLE_PACELINE_DROP_SPEED_RATIO,
  SINGLE_PACELINE_LANE_GAP_M,
  SINGLE_PACELINE_MAX_PULL_SEC,
  SINGLE_PACELINE_MIN_PULL_SEC,
  SIT_IN_MERGE_GAP_M,
  THROUGH_AND_OFF_CLEAR_DIST_M,
  THROUGH_AND_OFF_DROP_SPEED_RATIO,
  THROUGH_AND_OFF_LANE_GAP_M,
  THROUGH_AND_OFF_MAX_PULL_SEC,
  THROUGH_AND_OFF_MIN_PULL_SEC,
  WORKING_LANE_M,
  RACE_CHAINGANG_ADVANCING_LANE_M,
  RACE_CHAINGANG_RECOVERING_LANE_M,
  RACE_FORMATION_CHAINGANG_GRADE_HOLD_SEC,
  RACE_FORMATION_MIN_WORKER_PULL_SEC,
  RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC,
  RACE_PACELINE_DROP_LANE_M,
  RACE_PACELINE_DROP_SPEED_DELTA_MPS,
  SLACKER_TOKEN_PULL_DURATION_SEC,
  classifyRaceFormationMode,
  computeDynamicPullDurationSec,
  computeSinglePacelinePullDurationSec,
  createInitialRaceFormationState,
  partitionRaceFormationRiders,
  reconcileRaceFormationMembers,
  selectRotationMode,
  stepRaceFormation,
  stepStillAirPacelineCoordinator,
  triggerCoordinatorRotateOff,
  type RaceFormationRiderInput,
  type RaceFormationStepContext,
} from './pacelineCoordinator.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  calculateTacticalWattage,
  updateGroupPacelines,
  updateTacticalLanes,
} from './drafting.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { ALPINE_ROUTE } from './track.ts';
import { PelotonGroup, RiderState } from './types.ts';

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
    jerseyColor: '#e11d48',
    shortsColor: '#111827',
    helmetColor: '#ffffff',
    skinTone: '#f1c27d',
    distance: overrides.distance ?? 5000,
    speed: overrides.speed ?? 12.0,
    power: overrides.power ?? 320,
    realTrainerWatts: overrides.realTrainerWatts ?? 0,
    targetPower: overrides.targetPower ?? 320,
    cadence: 90,
    heartRate: 155,
    criticalPower: overrides.criticalPower ?? 400,
    maxSprintPower: 1100,
    wPrimeMax: 22000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    glycogenPercent: overrides.glycogenPercent ?? 95,
    hydrationPercent: 95,
    draftBenefit: overrides.draftBenefit ?? 0,
    currentGradient: overrides.currentGradient ?? 0,
    lane3dM: overrides.lane3dM ?? 0,
    targetRole: overrides.targetRole ?? 'pull',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    rotatingTimer: overrides.rotatingTimer ?? 0,
    playerRotateOffTimer: overrides.playerRotateOffTimer ?? 0,
    hasFinished: false,
    isBonked: overrides.isBonked ?? false,
    gelsRemaining: 3,
    bottlesRemaining: 2,
    harmony: 100,
    rating: 85,
    weightKg: overrides.weightKg ?? 68,
    bikeWeightKg: 8,
    heightCm: 178,
    cdaBase: 0.28,
  } as unknown as RiderState;
}

function makeGroup(riders: RiderState[], overrides?: Partial<PelotonGroup>): PelotonGroup {
  const sorted = [...riders].sort((a, b) => b.distance - a.distance);
  return {
    id: overrides?.id ?? 'g1',
    name: overrides?.name ?? 'Breakaway',
    riderIds: sorted.map((r) => r.id),
    leadDistance: sorted[0]?.distance ?? 5000,
    avgSpeed: overrides?.avgSpeed ?? 12.0,
    gapToLeaderSeconds: overrides?.gapToLeaderSeconds ?? 0,
    gapToNextAheadMeters: overrides?.gapToNextAheadMeters ?? 0,
    gapToNextAheadSeconds: overrides?.gapToNextAheadSeconds ?? 0,
    leaderId: sorted[0]?.id ?? '',
    harmony: overrides?.harmony ?? 85,
    pacelineState: overrides?.pacelineState,
  };
}

function stepCoord(
  group: PelotonGroup,
  riders: RiderState[],
  opts: { dtSeconds: number; raceUrgency: number; isGroupRide?: boolean; isLargeTeamPeloton?: boolean; isNeutralized?: boolean }
) {
  return stepStillAirPacelineCoordinator({
    group,
    groupIndex: 0,
    allGroups: [group],
    groupRiders: riders,
    allRiders: riders,
    dtSeconds: opts.dtSeconds,
    isGroupRide: opts.isGroupRide ?? false,
    isLargeTeamPeloton: opts.isLargeTeamPeloton ?? false,
    isNeutralized: opts.isNeutralized ?? false,
    groupRidePullDurationSec: 30,
    raceUrgency: opts.raceUrgency,
  });
}

/** Simple kinematic step advancing riders smoothly toward their coordinator lane and speed targets. */
function stepKinematics(riders: RiderState[], dt: number): void {
  for (const r of riders) {
    const targetSpeed =
      typeof r.pacelineTargetSpeedMps === 'number' && r.pacelineTargetSpeedMps > 0
        ? r.pacelineTargetSpeedMps
        : r.speed;
    r.speed += (targetSpeed - r.speed) * Math.min(1, dt * 3.0);
    r.distance += r.speed * dt;

    const targetLaneM =
      typeof r.pacelineLaneTargetM === 'number' ? r.pacelineLaneTargetM : WORKING_LANE_M;
    const curLaneM = typeof r.lane3dM === 'number' ? r.lane3dM : 0;
    const maxLatStep = 1.55 * dt;
    const delta = targetLaneM - curLaneM;
    const clampedDelta = Math.max(-maxLatStep, Math.min(maxLatStep, delta));
    r.lane3dM = curLaneM + clampedDelta;
  }
}

test('SINGLE_PACELINE full lifecycle: atomic pop on SWINGING_OFF, zero follower drift, 88-92% drop speed, REJOINING merge gap', () => {
  const r0 = makeRider({ id: 'r0', distance: 5006.0, speed: 12.2, targetRole: 'pull' });
  const r1 = makeRider({ id: 'r1', distance: 5003.8, speed: 12.2, targetRole: 'pull' });
  const r2 = makeRider({ id: 'r2', distance: 5001.6, speed: 12.2, targetRole: 'pull' });
  const sit = makeRider({ id: 'sit', distance: 4999.2, speed: 12.2, targetRole: 'draft' });
  const riders = [r0, r1, r2, sit];
  const group = makeGroup(riders, { harmony: 85 });

  // Initial tick populates queues & enters SINGLE_PACELINE (only 3 working riders)
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });

  assert.ok(group.pacelineState, 'coordinator initializes pacelineState');
  assert.equal(group.pacelineState.mode, 'SINGLE_PACELINE');
  assert.deepEqual(group.pacelineState.workingQueue, ['r0', 'r1', 'r2']);
  assert.deepEqual(group.pacelineState.sitInQueue, ['sit']);
  assert.equal(r0.pacelineState, 'PULLING');
  assert.equal(r1.pacelineState, 'DRAFTING');
  assert.equal(r1.pacelineFollowRiderId, 'r0');
  assert.equal(r2.pacelineState, 'DRAFTING');
  assert.equal(r2.pacelineFollowRiderId, 'r1');
  assert.equal(sit.pacelineState, 'SITTING_IN');
  assert.equal(sit.pacelineFollowRiderId, 'r2');

  // Verify straight parallel still-air lanes (~1.5 rider widths in SINGLE_PACELINE)
  assert.equal(group.pacelineState.workingLaneM, WORKING_LANE_M);
  assert.ok(
    Math.abs(Math.abs(group.pacelineState.dropBackLaneM ?? 0) - SINGLE_PACELINE_LANE_GAP_M) < 0.01,
    `dropBackLaneM should be ~${SINGLE_PACELINE_LANE_GAP_M}m`
  );

  // Pull duration should sit within 10-25s for SINGLE_PACELINE
  assert.ok(
    group.pacelineState.pullDuration >= SINGLE_PACELINE_MIN_PULL_SEC &&
      group.pacelineState.pullDuration <= SINGLE_PACELINE_MAX_PULL_SEC,
    `pullDuration ${group.pacelineState.pullDuration}s should be in [${SINGLE_PACELINE_MIN_PULL_SEC}, ${SINGLE_PACELINE_MAX_PULL_SEC}]`
  );

  // Force pull expiry and verify SAME-FRAME atomic pop & next-worker promotion
  group.pacelineState.phaseTimer = group.pacelineState.pullDuration + 0.05;
  const res = stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });

  assert.equal(res.newlyRotatedId, 'r0', 'r0 rotated off on expiry');
  assert.equal(r0.pacelineState, 'SWINGING_OFF', 'r0 enters SWINGING_OFF immediately');
  assert.equal(group.pacelineState.workingQueue?.[0], 'r1', 'r1 is atomically promoted to workingQueue[0]');
  assert.equal(r1.pacelineState, 'PULLING', 'r1 becomes PULLING on the exact same frame');
  assert.equal(r2.pacelineState, 'DRAFTING');
  assert.equal(r2.pacelineFollowRiderId, 'r1', 'r2 drafts behind new leader r1, never r0');
  assert.equal(r1.pacelineLaneTargetM, WORKING_LANE_M, 'new puller stays straight on workingLaneM');
  assert.equal(r2.pacelineLaneTargetM, WORKING_LANE_M, 'follower stays straight on workingLaneM');

  // Drop-back speed ratio should be 88-92% of groupTargetSpeedMps
  const ratio = (r0.pacelineTargetSpeedMps ?? 0) / (group.pacelineState.groupTargetSpeedMps ?? 12.2);
  assert.ok(
    Math.abs(ratio - SINGLE_PACELINE_DROP_SPEED_RATIO) < 0.02,
    `SINGLE_PACELINE drop speed ratio ${ratio.toFixed(3)} should be ~${SINGLE_PACELINE_DROP_SPEED_RATIO}`
  );

  // Step forward cleanly through SWINGING_OFF -> DRIFTING_BACK -> REJOINING -> DRAFTING
  let sawDriftingBack = false;
  let sawRejoining = false;
  let sawSitInMergeGap = false;
  let rejoinedToDrafting = false;

  for (let step = 0; step < 180; step++) {
    stepKinematics(riders, 0.1);
    stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });

    // r2 must NEVER steer laterally toward dropBackLane while r0 drops back
    assert.equal(r2.pacelineLaneTargetM, WORKING_LANE_M);

    if (r0.pacelineState === 'DRIFTING_BACK') {
      sawDriftingBack = true;
    }
    if (r0.pacelineState === 'REJOINING') {
      sawRejoining = true;
      assert.equal(group.pacelineState.rejoiningActive, true);
      // Verify sitIn rider opens a ~1.5 bike-length merge gap behind workingQueue tail
      const sitEval = calculateTacticalWattage(sit, 'draft', riders, [group]);
      if (sit.distance > r2.distance - (2.30 + SIT_IN_MERGE_GAP_M)) {
        // When too close to the tail while REJOINING is active, sit-in rider eases watts to open gap
        assert.ok(sitEval.calculatedWatts < sit.criticalPower * 0.75, 'SITTING_IN rider eases to open merge gap');
        sawSitInMergeGap = true;
      }
    }
    if (sawRejoining && r0.pacelineState === 'DRAFTING') {
      rejoinedToDrafting = true;
      assert.equal(
        group.pacelineState.workingQueue[group.pacelineState.workingQueue.length - 1],
        'r0',
        'r0 slots at tail of workingQueue ahead of sitInQueue'
      );
      assert.deepEqual(group.pacelineState.sitInQueue, ['sit']);
      assert.equal(r0.pacelineFollowRiderId, 'r2');
      break;
    }
  }

  assert.equal(sawDriftingBack, true, 'r0 transitioned through DRIFTING_BACK');
  assert.equal(sawRejoining, true, 'r0 transitioned through REJOINING');
  assert.equal(sawSitInMergeGap, true, 'SITTING_IN rider opened merge gap during REJOINING');
  assert.equal(rejoinedToDrafting, true, 'r0 completed REJOINING into DRAFTING at workingQueue tail');
});

test('THROUGH_AND_OFF mode activation, 1.2-width lane, 0.5-bike-length rotation, 95-97% drop speed, and low-harmony fallback', () => {
  // Pure mode selection hysteresis tests
  assert.equal(
    selectRotationMode({
      prevMode: 'SINGLE_PACELINE',
      harmony: HARMONY_THROUGH_AND_OFF_ENTER + 4,
      urgency: 0.70,
      totalActiveWorkers: 5,
      inLineWorkers: 5,
      isGroupRide: false,
      isNeutralized: false,
      avgGradient: 0.0,
    }),
    'THROUGH_AND_OFF'
  );
  // Fewer than 4 working riders stays SINGLE_PACELINE
  assert.equal(
    selectRotationMode({
      prevMode: 'SINGLE_PACELINE',
      harmony: 95,
      urgency: 0.90,
      totalActiveWorkers: 3,
      inLineWorkers: 3,
      isGroupRide: false,
      isNeutralized: false,
      avgGradient: 0.0,
    }),
    'SINGLE_PACELINE'
  );
  // Hysteresis holds THROUGH_AND_OFF at harmony 65, drops to SINGLE_PACELINE below 60
  assert.equal(
    selectRotationMode({
      prevMode: 'THROUGH_AND_OFF',
      harmony: 65,
      urgency: 0.50,
      totalActiveWorkers: 4,
      inLineWorkers: 4,
      isGroupRide: false,
      isNeutralized: false,
      avgGradient: 0.0,
    }),
    'THROUGH_AND_OFF'
  );
  assert.equal(
    selectRotationMode({
      prevMode: 'THROUGH_AND_OFF',
      harmony: HARMONY_THROUGH_AND_OFF_EXIT - 2,
      urgency: 0.75,
      totalActiveWorkers: 5,
      inLineWorkers: 5,
      isGroupRide: false,
      isNeutralized: false,
      avgGradient: 0.0,
    }),
    'SINGLE_PACELINE'
  );

  // Full 5-rider conveyor belt simulation (tight 1.85m through-and-off wheel spacing)
  const riders = [0, 1, 2, 3, 4].map((i) =>
    makeRider({
      id: `w${i}`,
      distance: 5010 - i * 1.85,
      speed: 13.0,
      targetRole: 'pull',
    })
  );
  const group = makeGroup(riders, { harmony: 86 });

  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.80 });

  assert.equal(group.pacelineState?.mode, 'THROUGH_AND_OFF');
  assert.ok(
    Math.abs(Math.abs(group.pacelineState!.dropBackLaneM ?? 0) - THROUGH_AND_OFF_LANE_GAP_M) < 0.01,
    `THROUGH_AND_OFF lane gap should be ~${THROUGH_AND_OFF_LANE_GAP_M}m`
  );

  // Trigger initial pull expiry for w0 so w1 takes front against prevLeader w0
  group.pacelineState!.phaseTimer = THROUGH_AND_OFF_MAX_PULL_SEC + 0.1;
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.80 });

  assert.equal(riders[0].pacelineState, 'SWINGING_OFF');
  assert.equal(riders[1].pacelineState, 'PULLING');
  assert.equal(group.pacelineState!.prevLeaderId, 'w0');

  const dropRatio =
    (riders[0].pacelineTargetSpeedMps ?? 0) / (group.pacelineState!.groupTargetSpeedMps ?? 13.0);
  assert.ok(
    Math.abs(dropRatio - THROUGH_AND_OFF_DROP_SPEED_RATIO) < 0.02,
    `THROUGH_AND_OFF drop ratio ${dropRatio.toFixed(3)} should be ~${THROUGH_AND_OFF_DROP_SPEED_RATIO}`
  );

  // Advance until w1 clears w0 by >= THROUGH_AND_OFF_CLEAR_DIST_M and >= THROUGH_AND_OFF_MIN_PULL_SEC
  let w1RotatedAtSec = -1;
  for (let step = 1; step <= 60; step++) {
    stepKinematics(riders, 0.1);
    const res = stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.80 });
    if (res.newlyRotatedId === 'w1') {
      w1RotatedAtSec = step * 0.1;
      break;
    }
  }

  assert.ok(
    w1RotatedAtSec >= THROUGH_AND_OFF_MIN_PULL_SEC - 0.15 &&
      w1RotatedAtSec <= THROUGH_AND_OFF_MAX_PULL_SEC + 0.25,
    `w1 should rotate off quickly in THROUGH_AND_OFF (~2-4s), got ${w1RotatedAtSec.toFixed(2)}s`
  );
  assert.ok(
    riders[1].distance - riders[0].distance >= THROUGH_AND_OFF_CLEAR_DIST_M - 0.25 ||
      w1RotatedAtSec >= THROUGH_AND_OFF_MAX_PULL_SEC - 0.15,
    'w1 cleared old leader w0 (or hit 4s THROUGH_AND_OFF cap) before swinging off'
  );
  assert.equal(riders[2].pacelineState, 'PULLING', 'w2 immediately promoted to PULLING');

  // Drop harmony below 60 -> coordinator falls back cleanly to SINGLE_PACELINE
  group.harmony = 52;
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.80 });
  assert.equal(group.pacelineState!.mode, 'SINGLE_PACELINE');
});

test('Zero wind-jumping while DRAFTING under speed ripples, 3D lane lock, and 2.5s cracked-ahead relief', () => {
  const leader = makeRider({ id: 'lead', distance: 5004.0, speed: 12.0, targetRole: 'pull' });
  // Follower slightly faster (simulating speed ripple) — must stay tucked, NOT jump laterally
  const follower = makeRider({ id: 'foll', distance: 5002.0, speed: 12.6, targetRole: 'pull' });
  const tail = makeRider({ id: 'tail', distance: 4999.8, speed: 12.0, targetRole: 'pull' });
  const riders = [leader, follower, tail];
  const group = makeGroup(riders, { harmony: 85 });

  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.3 });

  assert.equal(follower.pacelineState, 'DRAFTING');
  assert.equal(follower.pacelineFollowRiderId, 'lead');

  // 1. apply3DSoftWheelLockAndBlocking must NOT break out laterally for a DRAFTING rider
  apply3DSoftWheelLockAndBlocking(riders, 0.1);
  assert.equal(follower.wheelLockBreakoutTimer ?? 0, 0, 'DRAFTING rider never triggers lateral breakout on speed ripple');
  assert.equal(follower.wheelLockLeaderId, 'lead', 'DRAFTING rider stays locked to explicit wheel ahead');

  // 2. updateTacticalLanes keeps DRAFTING rider squarely on workingLaneM (0)
  updateTacticalLanes(riders, [group]);
  assert.ok(
    Math.abs(follower.pacelineLaneTargetM ?? 0) < 0.05,
    `DRAFTING pacelineLaneTargetM ${follower.pacelineLaneTargetM} stays straight on centerline`
  );

  // 3. 3D PackPositioning3D holds straight still-air workingLaneM without weaving or overtaking
  const pack3d = new PackPositioning3D();
  const spline = new CourseSpline3D(ALPINE_ROUTE);
  for (let i = 0; i < 30; i++) {
    pack3d.update(riders, spline, 0.05, spline.totalDistanceM, false, undefined, null, null, null, 0);
  }
  const follLane3d = pack3d.getPlacement('foll')?.laneM ?? 99;
  const leadLane3d = pack3d.getPlacement('lead')?.laneM ?? 99;
  assert.ok(
    Math.abs(follLane3d - WORKING_LANE_M) < 0.08 && Math.abs(leadLane3d - WORKING_LANE_M) < 0.08,
    `3D lanes stay straight on workingLaneM (lead=${leadLane3d.toFixed(3)}, foll=${follLane3d.toFixed(3)})`
  );

  // 4. Cracked-ahead relief: if direct wheel ahead cracks severely for < 2.5s, stay in queue;
  //    once >= 2.5 consecutive seconds elapse, follower is permitted to bypass cracked rider
  leader.isBonked = true;
  leader.speed = 8.0; // >> 1.8 m/s below groupTargetSpeedMps
  for (let t = 0; t < 15; t++) {
    stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.3 });
  }
  assert.ok((follower.pacelineAheadCrackedSec ?? 0) < CRACKED_AHEAD_RELIEF_SEC);
  assert.equal(group.pacelineState!.workingQueue?.[0], 'lead', 'Does not bypass prematurely before 2.5s');

  // Advance past 2.5s consecutive cracking
  for (let t = 0; t < 15; t++) {
    stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.3 });
  }
  assert.equal(
    group.pacelineState!.workingQueue?.[0],
    'foll',
    'After 2.5+ consecutive seconds of ahead cracking, follower cleanly bypasses cracked leader'
  );
  assert.equal(follower.pacelineState, 'PULLING');
});

test('Human player integration: forgiving draft tail, front pull +harmony, clean ease/drift handoff, [O] rotate off, and sit-in detection', () => {
  const ai1 = makeRider({ id: 'ai1', distance: 5006.0, speed: 12.0, targetRole: 'pull' });
  const ai2 = makeRider({ id: 'ai2', distance: 5003.8, speed: 12.0, targetRole: 'pull' });
  // Human player sitting 3.0m behind ai2 (within forgiving 3.4m draft-tail tolerance)
  const player = makeRider({
    id: 'player',
    isPlayer: true,
    isUserTeam: true,
    distance: 5003.8 - (PLAYER_DRAFT_TAIL_TOLERANCE_M - 0.4),
    speed: 12.0,
    power: 240,
    targetRole: 'draft',
  });
  const riders = [ai1, ai2, player];
  const group = makeGroup(riders, { harmony: 75 });

  // 1. Player sits on back without pulling through -> classified SITTING_IN when targetRole === 'draft'
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.3 });
  assert.equal(player.pacelineState, 'SITTING_IN');
  assert.equal(player.pacelineFollowRiderId, 'ai2');

  // 2. Player rides through to front -> promoted to PULLING and rewards positive harmony delta
  player.distance = ai1.distance + 1.2;
  player.speed = 12.5;
  player.power = 360;
  player.targetRole = 'pull';
  const pullRes = stepCoord(group, riders, { dtSeconds: 1.0, raceUrgency: 0.3 });
  assert.equal(player.pacelineState, 'PULLING');
  assert.equal(group.pacelineState!.workingQueue?.[0], 'player');
  assert.ok(pullRes.harmonyDeltaFromPlayer > 0, 'Pulling at front boosts Group Harmony');

  // 3. Pressing [O] (triggerCoordinatorRotateOff) atomically promotes ai1 and puts player in SWINGING_OFF
  const rot = triggerCoordinatorRotateOff({
    group,
    groupRiders: riders,
    player,
    isGroupRide: false,
  });
  assert.equal(rot.rotatedOff, true);
  assert.equal(player.pacelineState, 'SWINGING_OFF');
  assert.equal(group.pacelineState!.workingQueue?.[0], 'ai1', 'AI cleanly takes over front without stacking');
  assert.equal(ai1.pacelineState, 'PULLING');

  // 4. Test front lateral drift handoff: promote player to front again, then drift laterally > 1.05m
  player.pacelineState = 'PULLING';
  player.pacelinePhase = 'pulling';
  player.distance = ai1.distance + 1.2;
  player.lane3dM = 1.25;
  group.pacelineState!.workingQueue = ['player', 'ai1', 'ai2'];
  group.pacelineState!.droppingIds = [];
  group.pacelineState!.activePullerId = 'player';

  const driftRes = stepCoord(group, riders, { dtSeconds: 0.2, raceUrgency: 0.3 });
  assert.equal(driftRes.newlyRotatedId, 'player', 'Lateral drift off front hands lead cleanly to next AI');
  const postDriftState = player.pacelineState as string;
  assert.ok(
    postDriftState === 'SWINGING_OFF' || postDriftState === 'DRIFTING_BACK',
    `Player enters dropping phase immediately on lateral drift (got ${postDriftState})`
  );
  assert.equal(group.pacelineState!.workingQueue?.[0], 'ai1');
});

test('Group Harmony coupling: shorter pulls & pull-through hesitation on low harmony, ATTACKING detachment', () => {
  const pullHigh = computeSinglePacelinePullDurationSec({
    workerCount: 3,
    harmony: 92,
    isGroupRide: false,
    groupRidePullDurationSec: 30,
  });
  const pullLow = computeSinglePacelinePullDurationSec({
    workerCount: 3,
    harmony: 32,
    isGroupRide: false,
    groupRidePullDurationSec: 30,
  });
  assert.ok(
    pullHigh > pullLow + 4.0,
    `High-harmony pull (${pullHigh.toFixed(1)}s) should be clearly longer than low-harmony pull (${pullLow.toFixed(1)}s)`
  );

  const w0 = makeRider({ id: 'w0', distance: 5006, speed: 12.0, targetRole: 'pull' });
  const w1 = makeRider({ id: 'w1', distance: 5004, speed: 12.0, targetRole: 'pull' });
  const w2 = makeRider({ id: 'w2', distance: 5002, speed: 12.0, targetRole: 'pull' });
  const riders = [w0, w1, w2];
  const group = makeGroup(riders, { harmony: 42 }); // Low harmony triggers hesitation

  updateGroupPacelines([group], riders, 0.1, 'work', 30, false, false, 0);
  assert.ok(group.pacelineState);

  // Trigger pull handoff under low harmony -> pullThroughHesitationSec should engage (0.6-1.6s)
  group.pacelineState.phaseTimer = group.pacelineState.pullDuration + 0.1;
  updateGroupPacelines([group], riders, 0.1, 'work', 30, false, false, 0);

  assert.ok(
    (group.pacelineState.pullThroughHesitationSec ?? 0) >= 0.5 &&
      (group.pacelineState.pullThroughHesitationSec ?? 0) <= 1.7,
    `Expected hesitation timer in 0.6-1.6s, got ${group.pacelineState.pullThroughHesitationSec}`
  );

  // Frustrated AI launching an attack cleanly detaches to ATTACKING outside workingQueue
  w2.targetRole = 'attack';
  w2.attackCommitTimer = 8;
  updateGroupPacelines([group], riders, 0.1, 'work', 30, false, false, 0);
  assert.equal(w2.pacelineState, 'ATTACKING');
  assert.equal(group.pacelineState.workingQueue?.includes('w2'), false);
});

test('Still-air coordinator detaches bridge/chase riders as CHASING and stealth moving-up players as MOVING_UP (never ATTACKING)', () => {
  const c0 = makeRider({ id: 'c0', distance: 5006, speed: 12.0, targetRole: 'pull' });
  const c1 = makeRider({ id: 'c1', distance: 5004, speed: 12.0, targetRole: 'pull' });
  const c2 = makeRider({ id: 'c2', distance: 5002, speed: 12.0, targetRole: 'pull', isPlayer: true });
  const riders = [c0, c1, c2];
  const group = makeGroup(riders, { harmony: 85 });

  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });
  assert.equal(c2.pacelineState, 'DRAFTING');

  c2.targetRole = 'bridge';
  c2.chaseCommitTimer = 8;
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });
  assert.equal(c2.pacelineState, 'CHASING');

  c2.targetRole = 'pull';
  c2.chaseCommitTimer = 0;
  c2.isMovingUp = true;
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });
  assert.equal(c2.pacelineState, 'MOVING_UP');

  c2.isMovingUp = false;
  c2.targetRole = 'attack';
  stepCoord(group, riders, { dtSeconds: 0.1, raceUrgency: 0.35 });
  assert.equal(c2.pacelineState, 'ATTACKING');
});

// ============================================================================
// Phase 1C: Race Formation Engine Unit Tests
// ============================================================================

function makeFormationRider(
  overrides: Partial<RaceFormationRiderInput> & { id: string }
): RaceFormationRiderInput {
  return {
    id: overrides.id,
    distanceMeters: overrides.distanceMeters ?? 10000,
    speedMps: overrides.speedMps ?? 12.0,
    wPrimeRatio: overrides.wPrimeRatio ?? 0.9,
    isBonked: overrides.isBonked ?? false,
    isRecoveringWPrime: overrides.isRecoveringWPrime ?? false,
    role: overrides.role ?? 'pull',
    willingness: overrides.willingness ?? 'pull',
    isProtectedLeaderBehindDom: overrides.isProtectedLeaderBehindDom,
    hasTeammateAhead: overrides.hasTeammateAhead,
    sprintTrainStatus: overrides.sprintTrainStatus,
    chaseStatus: overrides.chaseStatus,
    manualHold: overrides.manualHold,
    isPlayer: overrides.isPlayer,
    playerLaneSideDir: overrides.playerLaneSideDir,
    playerHasSurgeIntent: overrides.playerHasSurgeIntent,
  };
}

function makeFormationRiders(
  count: number,
  spacingM = 2.3,
  baseDistM = 10000
): RaceFormationRiderInput[] {
  return Array.from({ length: count }, (_, idx) =>
    makeFormationRider({
      id: `rf-${idx + 1}`,
      distanceMeters: baseDistM - idx * spacingM,
    })
  );
}

function makeFormationContext(
  overrides?: Partial<RaceFormationStepContext>
): RaceFormationStepContext {
  return {
    urgency: overrides?.urgency ?? 'cruise',
    avgGradient: overrides?.avgGradient ?? 0.01,
    distToGoMeters: overrides?.distToGoMeters ?? 25000,
    isNeutralized: overrides?.isNeutralized ?? false,
    hasSingleTeamDominantTrain: overrides?.hasSingleTeamDominantTrain ?? false,
  };
}

test('Race Formation size hysteresis & gates: SOLO, RACE_PACELINE, 5s hold to RACE_CHAINGANG, 5/6 & 17/18 bands, workingCount < 4 fallback', () => {
  const base = createInitialRaceFormationState();
  const baseCtx = {
    avgGradient: 0.01,
    distToGoMeters: 25000,
    isNeutralized: false,
    hasSingleTeamDominantTrain: false,
  };

  // 1 -> SOLO
  const solo = classifyRaceFormationMode(base, { ...baseCtx, groupSize: 1, workingCount: 1 }, 0.5);
  assert.equal(solo.mode, 'SOLO');

  // 2..5 -> RACE_PACELINE
  for (const sz of [2, 3, 4, 5]) {
    const s = classifyRaceFormationMode(solo, { ...baseCtx, groupSize: sz, workingCount: sz }, 0.5);
    assert.equal(s.mode, 'RACE_PACELINE', `size ${sz} should be RACE_PACELINE`);
  }

  // 5 -> 6 from RACE_PACELINE holds in RACE_PACELINE for 5.0s stability before promoting to RACE_CHAINGANG
  let st = classifyRaceFormationMode(solo, { ...baseCtx, groupSize: 4, workingCount: 4 }, 0.5);
  assert.equal(st.mode, 'RACE_PACELINE');

  st = classifyRaceFormationMode(st, { ...baseCtx, groupSize: 6, workingCount: 6 }, 2.5);
  assert.equal(st.mode, 'RACE_PACELINE');
  assert.equal(st.pendingMode, 'RACE_CHAINGANG');
  assert.equal(st.pendingModeSec, 2.5);

  st = classifyRaceFormationMode(st, { ...baseCtx, groupSize: 6, workingCount: 6 }, 2.4);
  assert.equal(st.mode, 'RACE_PACELINE');

  st = classifyRaceFormationMode(
    st,
    { ...baseCtx, groupSize: 6, workingCount: 6 },
    RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC - 4.9 + 0.01
  );
  assert.equal(st.mode, 'RACE_CHAINGANG');
  assert.equal(st.pendingMode, null);

  // Hysteresis low band: stays in RACE_CHAINGANG at 5 riders, exits to RACE_PACELINE at 4 riders
  const cgAt5 = classifyRaceFormationMode(st, { ...baseCtx, groupSize: 5, workingCount: 4 }, 1.0);
  assert.equal(cgAt5.mode, 'RACE_CHAINGANG');
  const exitAt4 = classifyRaceFormationMode(cgAt5, { ...baseCtx, groupSize: 4, workingCount: 4 }, 0.5);
  assert.equal(exitAt4.mode, 'RACE_PACELINE');

  // Hysteresis high band: stays in RACE_CHAINGANG at 17 and 18, exits to PELOTON at 19
  const cgAt16 = classifyRaceFormationMode(base, { ...baseCtx, groupSize: 16, workingCount: 10 }, 0.5);
  assert.equal(cgAt16.mode, 'RACE_CHAINGANG');
  const cgAt17 = classifyRaceFormationMode(cgAt16, { ...baseCtx, groupSize: 17, workingCount: 10 }, 0.5);
  assert.equal(cgAt17.mode, 'RACE_CHAINGANG');
  const cgAt18 = classifyRaceFormationMode(cgAt17, { ...baseCtx, groupSize: 18, workingCount: 10 }, 0.5);
  assert.equal(cgAt18.mode, 'RACE_CHAINGANG');
  const pelotonAt19 = classifyRaceFormationMode(cgAt18, { ...baseCtx, groupSize: 19, workingCount: 10 }, 0.5);
  assert.equal(pelotonAt19.mode, 'PELOTON');

  // Outside active RACE_CHAINGANG, 17+ is always PELOTON
  const directPeloton = classifyRaceFormationMode(base, { ...baseCtx, groupSize: 17, workingCount: 12 }, 0.5);
  assert.equal(directPeloton.mode, 'PELOTON');

  // workingCount < 4 in a 7-rider group forces RACE_PACELINE fallback
  const lowWorkers = makeFormationRiders(7).map((r, i) =>
    i >= 3 ? { ...r, willingness: 'sit-in' as const } : r
  );
  const resLow = stepRaceFormation(base, lowWorkers, makeFormationContext(), 0.5);
  assert.equal(resLow.state.mode, 'RACE_PACELINE');
  assert.equal(resLow.state.workingIds.length, 3);
  assert.equal(resLow.state.tailPocketIds.length, 4);
});

test('Race Formation terrain, finale, neutralized & dominant-train overrides demote RACE_CHAINGANG', () => {
  const tenRiders = makeFormationRiders(10);
  const flatStep = stepRaceFormation(
    createInitialRaceFormationState(),
    tenRiders,
    makeFormationContext({ avgGradient: 0.01, distToGoMeters: 20000, urgency: 'cruise' }),
    0.5
  );
  assert.equal(flatStep.state.mode, 'RACE_CHAINGANG');

  // Climb >= 4.5% holds briefly (< 2.0s), then demotes to RACE_PACELINE with longer climb pulls
  const climbCtx = makeFormationContext({ avgGradient: 0.055, distToGoMeters: 20000, urgency: 'cruise' });
  const climbHold = stepRaceFormation(flatStep.state, tenRiders, climbCtx, 1.0);
  assert.equal(climbHold.state.mode, 'RACE_CHAINGANG');
  assert.equal(climbHold.state.gradeHoldSec, 1.0);

  const climbDemoted = stepRaceFormation(
    climbHold.state,
    tenRiders,
    climbCtx,
    RACE_FORMATION_CHAINGANG_GRADE_HOLD_SEC
  );
  assert.equal(climbDemoted.state.mode, 'RACE_PACELINE');
  const flatPull = computeDynamicPullDurationSec(tenRiders[0], {
    urgency: 'cruise',
    workingCount: 10,
    avgGradient: 0.01,
  });
  const climbPull = computeDynamicPullDurationSec(tenRiders[0], {
    urgency: 'cruise',
    workingCount: 10,
    avgGradient: 0.055,
  });
  assert.ok(climbPull > flatPull, `expected climb pull ${climbPull}s > flat pull ${flatPull}s`);
  assert.equal(climbDemoted.state.activePullDurationSec, climbPull);

  // distToGoMeters <= 3000 suspends RACE_CHAINGANG -> PELOTON for 10-rider group
  const finaleStep = stepRaceFormation(
    flatStep.state,
    tenRiders,
    makeFormationContext({ distToGoMeters: 3000 }),
    0.5
  );
  assert.notEqual(finaleStep.state.mode, 'RACE_CHAINGANG');
  assert.equal(finaleStep.state.mode, 'PELOTON');

  // hasSingleTeamDominantTrain === true suspends RACE_CHAINGANG -> RACE_PACELINE
  const trainStep = stepRaceFormation(
    flatStep.state,
    tenRiders,
    makeFormationContext({ hasSingleTeamDominantTrain: true }),
    0.5
  );
  assert.equal(trainStep.state.mode, 'RACE_PACELINE');

  // isNeutralized === true suspends RACE_CHAINGANG
  const neutStep = stepRaceFormation(
    flatStep.state,
    tenRiders,
    makeFormationContext({ isNeutralized: true }),
    0.5
  );
  assert.notEqual(neutStep.state.mode, 'RACE_CHAINGANG');
});

test('computeDynamicPullDurationSec scales by urgency, group size, climb gradient, W prime, and slacker cap', () => {
  const fresh = { willingness: 'pull' as const, wPrimeRatio: 0.9, isBonked: false };
  const midW = { willingness: 'pull' as const, wPrimeRatio: 0.475, isBonked: false };
  const lowW = { willingness: 'pull' as const, wPrimeRatio: 0.25, isBonked: false };
  const spentW = { willingness: 'pull' as const, wPrimeRatio: 0.15, isBonked: false };
  const bonked = { willingness: 'pull' as const, wPrimeRatio: 0.8, isBonked: true };
  const slacker = { willingness: 'slacker' as const, wPrimeRatio: 1.0, isBonked: false };

  const cruise3 = computeDynamicPullDurationSec(fresh, { urgency: 'cruise', workingCount: 3, avgGradient: 0 });
  const cruise5 = computeDynamicPullDurationSec(fresh, { urgency: 'cruise', workingCount: 5, avgGradient: 0 });
  const hardChase = computeDynamicPullDurationSec(fresh, { urgency: 'hard_chase', workingCount: 4, avgGradient: 0 });
  const fullGas = computeDynamicPullDurationSec(fresh, { urgency: 'full_gas', workingCount: 4, avgGradient: 0 });

  assert.equal(cruise3, 34);
  assert.equal(cruise5, 28);
  assert.ok(cruise5 > hardChase && hardChase > fullGas);
  assert.ok(hardChase >= 15 && hardChase <= 22);
  assert.ok(fullGas >= 10 && fullGas <= 15);

  const climbCruise3 = computeDynamicPullDurationSec(fresh, { urgency: 'cruise', workingCount: 3, avgGradient: 0.06 });
  assert.equal(climbCruise3, 42.5);
  assert.ok(climbCruise3 <= 45);

  const midWCruise = computeDynamicPullDurationSec(midW, { urgency: 'cruise', workingCount: 4, avgGradient: 0 });
  const lowWFullGas = computeDynamicPullDurationSec(lowW, { urgency: 'full_gas', workingCount: 4, avgGradient: 0 });
  assert.ok(midWCruise < cruise5 && midWCruise > RACE_FORMATION_MIN_WORKER_PULL_SEC);
  assert.equal(lowWFullGas, RACE_FORMATION_MIN_WORKER_PULL_SEC);

  // wPrimeRatio < 0.20 or bonked -> immediate early peel-off <= 3s
  assert.ok(
    computeDynamicPullDurationSec(spentW, { urgency: 'cruise', workingCount: 3, avgGradient: 0 }) <= 3.0
  );
  assert.ok(
    computeDynamicPullDurationSec(bonked, { urgency: 'cruise', workingCount: 3, avgGradient: 0 }) <= 3.0
  );

  // Slacker token pull strictly capped at 3.0s across all urgencies & climbs
  assert.equal(
    computeDynamicPullDurationSec(slacker, { urgency: 'cruise', workingCount: 3, avgGradient: 0.08 }),
    SLACKER_TOKEN_PULL_DURATION_SEC
  );
});

test('RACE_PACELINE still-air follower discipline during swinging_off and clean rear rejoin', () => {
  const riders = makeFormationRiders(4, 2.3, 10000);
  const ctx = makeFormationContext({ urgency: 'full_gas' });

  // First tick initializes 4-rider RACE_PACELINE with rf-1 pulling (12s turn)
  let step = stepRaceFormation(createInitialRaceFormationState(), riders, ctx, 0.5);
  assert.equal(step.state.mode, 'RACE_PACELINE');
  assert.equal(step.state.activePullerId, 'rf-1');

  // Advance past 12s pull to trigger swinging_off
  step = stepRaceFormation(step.state, riders, ctx, 12.0);
  assert.equal(step.state.phase, 'swinging_off');
  assert.equal(step.state.swingOffRiderId, 'rf-1');
  assert.equal(step.state.activePullerId, 'rf-2');

  // Outgoing puller peels wide and eases back
  assert.equal(step.directivesByRiderId['rf-1'].phase, 'swinging_off');
  assert.equal(step.directivesByRiderId['rf-1'].targetLaneOffsetM, RACE_PACELINE_DROP_LANE_M);
  assert.equal(step.directivesByRiderId['rf-1'].speedDeltaMps, RACE_PACELINE_DROP_SPEED_DELTA_MPS);

  // Strict still-air rule: ALL trailing workingIds stay locked on 0 lateral offset & 0 speed delta
  for (const id of ['rf-2', 'rf-3', 'rf-4']) {
    const dir = step.directivesByRiderId[id];
    assert.equal(dir.targetLaneOffsetM, 0, `${id} must stay on lane 0 during swinging_off`);
    assert.equal(dir.speedDeltaMps, 0, `${id} must hold speedDelta 0 during swinging_off`);
  }
  assert.equal(step.directivesByRiderId['rf-2'].phase, 'pulling');
  assert.equal(step.directivesByRiderId['rf-3'].followRiderId, 'rf-2');
  assert.equal(step.directivesByRiderId['rf-4'].followRiderId, 'rf-3');

  // Move rf-1 behind rf-4 (rear of workingIds) -> rejoins cleanly at the back
  const rejoinedRiders = riders.map((r) =>
    r.id === 'rf-1' ? { ...r, distanceMeters: riders[3].distanceMeters - 1.2 } : r
  );
  const rejoined = stepRaceFormation(step.state, rejoinedRiders, ctx, 0.5);
  assert.equal(rejoined.state.phase, 'pulling');
  assert.equal(rejoined.state.swingOffRiderId, null);
  assert.deepEqual(rejoined.state.workingIds, ['rf-2', 'rf-3', 'rf-4', 'rf-1']);
});

test('Wheelsuckers in tailPocketIds, puller attack / bridge reconciliation, and same-tick player freedom', () => {
  // 10-rider group with 3 sit-in riders runs a 7-rider RACE_CHAINGANG while 3 stay in tail_draft
  const tenWithSlackers = makeFormationRiders(10).map((r, i) =>
    i >= 7 ? { ...r, willingness: 'sit-in' as const } : r
  );
  const cgStep = stepRaceFormation(
    createInitialRaceFormationState(),
    tenWithSlackers,
    makeFormationContext({ urgency: 'hard_chase' }),
    0.5
  );
  assert.equal(cgStep.state.mode, 'RACE_CHAINGANG');
  assert.equal(cgStep.state.workingIds.length, 7);
  assert.equal(cgStep.state.tailPocketIds.length, 3);
  for (const sitId of cgStep.state.tailPocketIds) {
    assert.equal(cgStep.directivesByRiderId[sitId].phase, 'tail_draft');
    assert.equal(cgStep.directivesByRiderId[sitId].targetLaneOffsetM, RACE_CHAINGANG_ADVANCING_LANE_M);
    assert.equal(cgStep.directivesByRiderId[sitId].speedDeltaMps, 0);
  }
  for (const advId of cgStep.state.chaingangAdvancingIds) {
    assert.equal(cgStep.directivesByRiderId[advId].targetLaneOffsetM, RACE_CHAINGANG_ADVANCING_LANE_M);
  }
  for (const recId of cgStep.state.chaingangRecoveringIds) {
    assert.equal(cgStep.directivesByRiderId[recId].targetLaneOffsetM, RACE_CHAINGANG_RECOVERING_LANE_M);
  }

  // Active puller attacking out promotes next puller; new rider bridging appends without resetting timer
  const fourRiders = makeFormationRiders(4);
  const initialPl = stepRaceFormation(
    createInitialRaceFormationState(),
    fourRiders,
    makeFormationContext({ urgency: 'cruise' }),
    4.0
  );
  assert.equal(initialPl.state.mode, 'RACE_PACELINE');
  assert.equal(initialPl.state.activePullerId, 'rf-1');
  assert.equal(initialPl.state.phaseTimerSec, 4.0);

  // Bridge a 5th rider: queue order and phaseTimerSec preserved, rf-5 appended to rear
  const bridged = reconcileRaceFormationMembers(
    initialPl.state,
    partitionRaceFormationRiders([
      ...fourRiders,
      makeFormationRider({ id: 'rf-5', distanceMeters: 9990 }),
    ])
  );
  assert.deepEqual(bridged.workingIds, ['rf-1', 'rf-2', 'rf-3', 'rf-4', 'rf-5']);
  assert.equal(bridged.activePullerId, 'rf-1');
  assert.equal(bridged.phaseTimerSec, 4.0);

  // Active puller (rf-1) attacks -> detachedIds, immediate promotion of rf-2 without stalling
  const attackingRiders = fourRiders.map((r) => (r.id === 'rf-1' ? { ...r, role: 'attack' } : r));
  const afterAttack = stepRaceFormation(initialPl.state, attackingRiders, makeFormationContext(), 0.5);
  assert.ok(afterAttack.state.detachedIds.includes('rf-1'));
  assert.ok(!afterAttack.state.workingIds.includes('rf-1'));
  assert.equal(afterAttack.state.activePullerId, 'rf-2');
  assert.equal(afterAttack.directivesByRiderId['rf-1'].phase, 'detached');
  assert.equal(afterAttack.directivesByRiderId['rf-1'].targetLaneOffsetM, null);

  // Player freedom: steering side, surge intent, or sit-in exits workingIds on the very same tick
  const withPlayer = fourRiders.map((r, i) => (i === 1 ? { ...r, isPlayer: true } : r));
  const playerBase = stepRaceFormation(createInitialRaceFormationState(), withPlayer, makeFormationContext(), 0.5);
  assert.ok(playerBase.state.workingIds.includes('rf-2'));
  assert.equal(playerBase.hudSummary.playerCue, 'HOLD_WHEEL');

  const steerOut = stepRaceFormation(
    playerBase.state,
    withPlayer.map((r) => (r.id === 'rf-2' ? { ...r, playerLaneSideDir: 1 } : r)),
    makeFormationContext(),
    0.1
  );
  assert.ok(!steerOut.state.workingIds.includes('rf-2'));
  assert.ok(steerOut.state.detachedIds.includes('rf-2'));
  assert.equal(steerOut.hudSummary.playerCue, null);

  const surgeOut = stepRaceFormation(
    playerBase.state,
    withPlayer.map((r) => (r.id === 'rf-2' ? { ...r, playerHasSurgeIntent: true } : r)),
    makeFormationContext(),
    0.1
  );
  assert.ok(!surgeOut.state.workingIds.includes('rf-2'));
  assert.ok(surgeOut.state.detachedIds.includes('rf-2'));

  const sitInOut = stepRaceFormation(
    playerBase.state,
    withPlayer.map((r) => (r.id === 'rf-2' ? { ...r, willingness: 'sit-in' as const } : r)),
    makeFormationContext(),
    0.1
  );
  assert.ok(!sitInOut.state.workingIds.includes('rf-2'));
  assert.ok(sitInOut.state.tailPocketIds.includes('rf-2'));
  assert.equal(sitInOut.hudSummary.playerCue, 'SIT_ON');

  // Verify immutability of input array & previous state snapshot
  assert.ok(playerBase.state.workingIds.includes('rf-2'));
  assert.equal(withPlayer[1].willingness, 'pull');
});

