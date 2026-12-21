import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC,
  createInitialRaceFormationState,
  type RaceFormationState,
} from './pacelineCoordinator.ts';
import {
  partitionPelotonGroups,
  updateGroupPacelines,
} from './drafting.ts';
import { computeRaceFormationTargetWatts } from './ai.ts';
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
    raceMode: overrides.raceMode ?? 'grand-tour',
    teamRole: overrides.teamRole ?? 'domestique',
    controlMode: overrides.controlMode ?? 'tactical',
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
    maxSprintPower: overrides.maxSprintPower ?? 1100,
    wPrimeMax: overrides.wPrimeMax ?? 22000,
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
    harmony: overrides.harmony ?? 100,
    rating: 85,
    weightKg: overrides.weightKg ?? 68,
    bikeWeightKg: overrides.bikeWeightKg ?? 8,
    heightCm: 178,
    cdaBase: overrides.cdaBase ?? 0.28,
    chaingangPhase: overrides.chaingangPhase,
    sprintTrainStatus: overrides.sprintTrainStatus,
    chaseStatus: overrides.chaseStatus,
    manualOrderTimer: overrides.manualOrderTimer,
    sprintElapsedSeconds: overrides.sprintElapsedSeconds,
    botErgRacePackMode: overrides.botErgRacePackMode,
    raceFormationMode: overrides.raceFormationMode,
    raceFormationBucket: overrides.raceFormationBucket,
    raceFormationPhase: overrides.raceFormationPhase,
    raceFormationLaneOffsetM: overrides.raceFormationLaneOffsetM,
    raceFormationFollowRiderId: overrides.raceFormationFollowRiderId,
    raceFormationSpeedDeltaMps: overrides.raceFormationSpeedDeltaMps,
  } as unknown as RiderState;
}

function makeGroup(riders: RiderState[], overrides?: Partial<PelotonGroup>): PelotonGroup {
  const leader = riders[0];
  return {
    id: overrides?.id ?? 'group-0',
    name: overrides?.name ?? `Group (${riders.length})`,
    riderIds: riders.map((r) => r.id),
    leaderId: leader.id,
    avgSpeed: riders.reduce((sum, r) => sum + r.speed, 0) / Math.max(1, riders.length),
    leadDistance: leader.distance,
    gapToNextAheadMeters: overrides?.gapToNextAheadMeters ?? 0,
    gapToNextAheadSeconds: overrides?.gapToNextAheadSeconds ?? 0,
    harmony: overrides?.harmony ?? 100,
    pullerRatio: overrides?.pullerRatio ?? 1.0,
    chaseState: overrides?.chaseState,
    raceFormation: overrides?.raceFormation,
  };
}

function makeLineRiders(
  count: number,
  options?: {
    startDist?: number;
    spacingM?: number;
    speed?: number;
    idPrefix?: string;
    teamForIndex?: (idx: number) => string;
    roleForIndex?: (idx: number) => RiderState['targetRole'];
    raceMode?: RiderState['raceMode'];
    chaingangPhase?: RiderState['chaingangPhase'];
  }
): RiderState[] {
  const startDist = options?.startDist ?? 5000;
  const spacingM = options?.spacingM ?? 2.4;
  const speed = options?.speed ?? 12.0;
  const idPrefix = options?.idPrefix ?? 'r';
  return Array.from({ length: count }, (_, idx) =>
    makeRider({
      id: `${idPrefix}${idx + 1}`,
      team: options?.teamForIndex ? options.teamForIndex(idx) : `Team ${idx + 1}`,
      distance: startDist - idx * spacingM,
      speed,
      targetRole: options?.roleForIndex ? options.roleForIndex(idx) : 'pull',
      raceMode: options?.raceMode ?? 'grand-tour',
      chaingangPhase: options?.chaingangPhase,
    })
  );
}

test('carryover preserves raceFormation activePullerId and phaseTimerSec when riders bridge into a 3-rider paceline', () => {
  const existingRf: RaceFormationState = {
    ...createInitialRaceFormationState(),
    mode: 'RACE_PACELINE',
    workingIds: ['r1', 'r2', 'r3'],
    activePullerId: 'r2',
    phase: 'pulling',
    phaseTimerSec: 11.4,
    activePullDurationSec: 28,
  };

  const baseThree = makeLineRiders(3, { startDist: 5000 });
  const prevGroup = makeGroup(baseThree, {
    harmony: 82,
    raceFormation: existingRf,
  });

  // Case A: 1 rider bridges across (3 -> 4 riders, currRatio = 0.75)
  const bridger1 = makeRider({ id: 'b1', team: 'Team X', distance: 4992.8, speed: 12.2 });
  const fourGroups = partitionPelotonGroups([...baseThree, bridger1], [prevGroup]);
  assert.equal(fourGroups.length, 1);
  assert.equal(fourGroups[0].riderIds.length, 4);
  assert.equal(fourGroups[0].raceFormation, existingRf);
  assert.equal(fourGroups[0].raceFormation?.activePullerId, 'r2');
  assert.equal(fourGroups[0].raceFormation?.phaseTimerSec, 11.4);

  // Case B: 2 riders join (3 -> 5 riders, currRatio = 0.60 < 0.65 triggers legacy reset, but raceFormation carries over)
  const bridger2 = makeRider({ id: 'b2', team: 'Team Y', distance: 4990.4, speed: 12.1 });
  const fiveGroups = partitionPelotonGroups([...baseThree, bridger1, bridger2], [prevGroup]);
  assert.equal(fiveGroups.length, 1);
  assert.equal(fiveGroups[0].riderIds.length, 5);
  assert.equal(fiveGroups[0].harmony, 100); // legacy significant-change reset still occurs
  assert.equal(fiveGroups[0].raceFormation, existingRf);
  assert.equal(fiveGroups[0].raceFormation?.activePullerId, 'r2');
  assert.equal(fiveGroups[0].raceFormation?.phaseTimerSec, 11.4);
});

test('carryover drops raceFormation when group merges above 18 riders or fewer than 2 working riders remain', () => {
  const existingRf: RaceFormationState = {
    ...createInitialRaceFormationState(),
    mode: 'RACE_PACELINE',
    workingIds: ['r1', 'r2', 'r3'],
    activePullerId: 'r1',
    phase: 'pulling',
    phaseTimerSec: 8.2,
  };
  const baseThree = makeLineRiders(3, { startDist: 5000 });
  const prevGroup = makeGroup(baseThree, { raceFormation: existingRf });

  // Merge into 19-rider peloton -> raceFormation must not carry over
  const extraSixteen = makeLineRiders(16, { startDist: 4992.8, idPrefix: 'p' });
  const mergedPeloton = partitionPelotonGroups([...baseThree, ...extraSixteen], [prevGroup]);
  assert.equal(mergedPeloton.length, 1);
  assert.equal(mergedPeloton[0].riderIds.length, 19);
  assert.equal(mergedPeloton[0].raceFormation, undefined);

  // Only 1 previous working rider remains with 3 newcomers -> does not carry over
  const newcomers = makeLineRiders(3, { startDist: 4997.6, idPrefix: 'n' });
  const fragmented = partitionPelotonGroups([baseThree[0], ...newcomers], [prevGroup]);
  assert.equal(fragmented.length, 1);
  assert.equal(fragmented[0].raceFormation, undefined);
});

test('updateGroupPacelines wires a 4-rider breakaway into RACE_PACELINE with HUD and rider mirrors', () => {
  const riders = makeLineRiders(4, {
    startDist: 8000,
    teamForIndex: (idx) => `Break ${idx + 1}`,
    roleForIndex: () => 'pull',
  });
  const initialLanes = riders.map((r, idx) => {
    r.lane3dM = (idx - 1.5) * 0.4;
    return r.lane3dM;
  });
  const group = makeGroup(riders, { id: 'break-4', name: 'Breakaway (4 riders)' });

  updateGroupPacelines([group], riders, 0.5);

  assert.ok(group.raceFormation, 'expected group.raceFormation to be populated');
  assert.equal(group.raceFormation.mode, 'RACE_PACELINE');
  assert.ok(group.raceFormationHud, 'expected group.raceFormationHud to be populated');
  assert.equal(group.raceFormationHud.mode, 'RACE_PACELINE');
  assert.ok(group.raceFormationDirectives, 'expected group.raceFormationDirectives to be populated');
  assert.equal(group.raceFormation.workingIds.length, 4);

  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    assert.equal(r.raceFormationMode, 'RACE_PACELINE');
    assert.equal(r.raceFormationBucket, 'working');
    assert.ok(r.raceFormationPhase, `expected rider ${r.id} to have raceFormationPhase`);
    assert.equal(r.lane3dM, initialLanes[i], 'updateGroupPacelines must not mutate lane3dM');
  }
});

test('updateGroupPacelines promotes an 8-rider chase group (6 willing, 2 sit-in) to RACE_CHAINGANG after stability hold', () => {
  const riders = makeLineRiders(8, {
    startDist: 6000,
    teamForIndex: (idx) => `Chase Team ${idx + 1}`,
    roleForIndex: (idx) => (idx < 6 ? 'pull' : 'draft'),
  });
  const group = makeGroup(riders, {
    id: 'chase-8',
    name: 'Chase Group (8)',
    harmony: 95,
    gapToNextAheadMeters: 450,
    chaseState: 'URGENT',
  });

  // First verify stability hold: a 6-rider RACE_PACELINE holds until RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC (5.0s)
  const sixChaseRiders = makeLineRiders(6, {
    idPrefix: 's',
    startDist: 6500,
    teamForIndex: (idx) => `Six Team ${idx + 1}`,
    roleForIndex: () => 'pull',
  });
  const sixGroup = makeGroup(sixChaseRiders, {
    id: 'chase-6',
    name: 'Chase Group (6)',
    gapToNextAheadMeters: 450,
    chaseState: 'URGENT',
    raceFormation: {
      ...createInitialRaceFormationState(),
      mode: 'RACE_PACELINE',
      workingIds: sixChaseRiders.map((r) => r.id),
      activePullerId: sixChaseRiders[0].id,
      phase: 'pulling',
    },
  });
  updateGroupPacelines([sixGroup], sixChaseRiders, 1.0);
  assert.equal(sixGroup.raceFormation?.mode, 'RACE_PACELINE');
  const extraHoldSteps = Math.ceil(RACE_FORMATION_PACELINE_TO_CHAINGANG_HOLD_SEC);
  for (let i = 0; i < extraHoldSteps; i++) {
    updateGroupPacelines([sixGroup], sixChaseRiders, 1.0);
  }
  assert.equal(sixGroup.raceFormation?.mode, 'RACE_CHAINGANG');

  // Now verify 8-rider chase group (6 willing, 2 sit-in) enters RACE_CHAINGANG cleanly
  updateGroupPacelines([group], riders, 1.0);

  assert.ok(group.raceFormation, 'expected raceFormation state on chase group');
  assert.equal(group.raceFormation.mode, 'RACE_CHAINGANG');
  assert.equal(group.raceFormation.workingIds.length, 6);
  assert.equal(group.raceFormation.tailPocketIds.length, 2);
  assert.deepEqual(
    [...group.raceFormation.tailPocketIds].sort(),
    ['r7', 'r8']
  );
  assert.equal(group.pullerRatio, 6 / 8);
  assert.ok(
    group.harmony !== undefined && group.harmony < 95 && group.harmony >= 0,
    `expected harmony to update cleanly below 95 (got ${group.harmony})`
  );

  for (const r of riders.slice(0, 6)) {
    assert.equal(r.raceFormationMode, 'RACE_CHAINGANG');
    assert.equal(r.raceFormationBucket, 'working');
  }
  for (const r of riders.slice(6)) {
    assert.equal(r.raceFormationMode, 'RACE_CHAINGANG');
    assert.equal(r.raceFormationBucket, 'tail_pocket');
    assert.equal(r.raceFormationPhase, 'tail_draft');
  }
});

test('updateGroupPacelines completely skips group-ride and training chaingang groups', () => {
  const groupRideRiders = makeLineRiders(6, {
    idPrefix: 'gr',
    raceMode: 'group-ride',
    roleForIndex: () => 'pull',
  });
  for (const r of groupRideRiders) {
    r.raceFormationMode = 'RACE_PACELINE';
    r.raceFormationBucket = 'working';
    r.raceFormationPhase = 'drafting';
  }
  const groupRideGroup = makeGroup(groupRideRiders, {
    id: 'group-ride-1',
    raceFormation: createInitialRaceFormationState(),
  });

  const chaingangRiders = makeLineRiders(6, {
    idPrefix: 'cg',
    raceMode: 'group-ride',
    chaingangPhase: 'ADVANCING',
    roleForIndex: () => 'pull',
  });
  for (const r of chaingangRiders) {
    r.raceFormationMode = 'RACE_CHAINGANG';
    r.raceFormationBucket = 'working';
    r.raceFormationPhase = 'chaingang_advancing';
  }
  const chaingangGroup = makeGroup(chaingangRiders, {
    id: 'chaingang-1',
    raceFormation: createInitialRaceFormationState(),
  });

  updateGroupPacelines([groupRideGroup, chaingangGroup], [...groupRideRiders, ...chaingangRiders], 1.0);

  for (const g of [groupRideGroup, chaingangGroup]) {
    assert.equal(g.raceFormation, undefined);
    assert.equal(g.raceFormationDirectives, undefined);
    assert.equal(g.raceFormationHud, undefined);
  }
  for (const r of [...groupRideRiders, ...chaingangRiders]) {
    assert.equal(r.raceFormationMode, undefined);
    assert.equal(r.raceFormationBucket, undefined);
    assert.equal(r.raceFormationPhase, undefined);
    assert.equal(r.raceFormationLaneOffsetM, undefined);
    assert.equal(r.raceFormationFollowRiderId, undefined);
    assert.equal(r.raceFormationSpeedDeltaMps, undefined);
  }
});

test('computeRaceFormationTargetWatts separates RACE_CHAINGANG advancing, recovering, and tail_draft outputs', () => {
  const groupBaseSpeedMps = 12.0;

  const advancing = computeRaceFormationTargetWatts({
    rider: makeRider({
      id: 'adv',
      speed: 12.0,
      criticalPower: 380,
      draftBenefit: 0.25,
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: 'chaingang_advancing',
      raceFormationSpeedDeltaMps: 0.45,
    }),
    baseWatts: 300,
    baseRole: 'pull',
    groupBaseSpeedMps,
  });

  const recovering = computeRaceFormationTargetWatts({
    rider: makeRider({
      id: 'rec',
      speed: 12.0,
      criticalPower: 380,
      draftBenefit: 0.25,
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'working',
      raceFormationPhase: 'chaingang_recovering',
      raceFormationSpeedDeltaMps: -0.45,
    }),
    baseWatts: 300,
    baseRole: 'draft',
    groupBaseSpeedMps,
  });

  const tailDraft = computeRaceFormationTargetWatts({
    rider: makeRider({
      id: 'tail',
      speed: 12.0,
      criticalPower: 380,
      draftBenefit: 0.35,
      raceFormationMode: 'RACE_CHAINGANG',
      raceFormationBucket: 'tail_pocket',
      raceFormationPhase: 'tail_draft',
      raceFormationFollowRiderId: 'rec',
    }),
    baseWatts: 410, // would surge above CP if not capped by tail_draft
    baseRole: 'pull',
    groupBaseSpeedMps,
  });

  assert.equal(advancing.applied, true);
  assert.equal(advancing.role, 'pull');
  assert.equal(recovering.applied, true);
  assert.equal(recovering.role, 'draft');
  assert.ok(
    advancing.targetPower > recovering.targetPower,
    `expected advancing (${advancing.targetPower}W) > recovering (${recovering.targetPower}W)`
  );
  assert.ok(advancing.targetSpeedMps! > recovering.targetSpeedMps!);

  assert.equal(tailDraft.applied, true);
  assert.equal(tailDraft.role, 'draft');
  assert.ok(
    tailDraft.targetPower <= Math.round(380 * 0.95),
    `expected tail_draft rider capped <= 95% CP (got ${tailDraft.targetPower}W)`
  );
  assert.ok(
    tailDraft.targetPower < advancing.targetPower,
    `expected tail_draft (${tailDraft.targetPower}W) < advancing (${advancing.targetPower}W)`
  );
});

test('computeRaceFormationTargetWatts eases RACE_PACELINE swinging_off with positive floor while drafting holds steady', () => {
  const groupBaseSpeedMps = 12.0;

  const swingingOff = computeRaceFormationTargetWatts({
    rider: makeRider({
      id: 'swing',
      speed: 12.6,
      criticalPower: 360,
      draftBenefit: 0.05,
      raceFormationMode: 'RACE_PACELINE',
      raceFormationBucket: 'working',
      raceFormationPhase: 'swinging_off',
      raceFormationSpeedDeltaMps: -0.60,
    }),
    baseWatts: 340,
    baseRole: 'pull',
    groupBaseSpeedMps,
  });

  const drafting = computeRaceFormationTargetWatts({
    rider: makeRider({
      id: 'follow',
      speed: 12.0,
      criticalPower: 360,
      draftBenefit: 0.30,
      raceFormationMode: 'RACE_PACELINE',
      raceFormationBucket: 'working',
      raceFormationPhase: 'drafting',
      raceFormationSpeedDeltaMps: 0,
    }),
    baseWatts: 300,
    baseRole: 'draft',
    groupBaseSpeedMps,
  });

  const expectedFloor = Math.max(50, Math.round(360 * 0.40));
  assert.equal(swingingOff.applied, true);
  assert.equal(swingingOff.role, 'draft');
  assert.ok(
    swingingOff.targetPower >= expectedFloor,
    `expected swinging_off (${swingingOff.targetPower}W) >= soft-pedal floor (${expectedFloor}W), never 0W brake slam`
  );
  assert.ok(
    swingingOff.targetPower <= Math.round(360 * 0.85),
    `expected swinging_off (${swingingOff.targetPower}W) <= 85% CP`
  );

  assert.equal(drafting.applied, true);
  assert.equal(drafting.role, 'draft');
  assert.equal(drafting.targetSpeedMps, groupBaseSpeedMps);
  assert.ok(drafting.targetPower >= expectedFloor && drafting.targetPower <= Math.round(360 * 1.05));
});

test('computeRaceFormationTargetWatts respects Sprint Train, Chase Coalition, Attack, Bonk, Manual Hold, and Control overrides', () => {
  const baseInputRider = {
    speed: 12.0,
    criticalPower: 380,
    draftBenefit: 0.20,
    raceFormationMode: 'RACE_CHAINGANG' as const,
    raceFormationBucket: 'working' as const,
    raceFormationPhase: 'chaingang_advancing' as const,
    raceFormationSpeedDeltaMps: 0.45,
  };

  const cases: Array<{ label: string; rider: RiderState; baseRole?: RiderState['targetRole']; isControl?: boolean }> = [
    {
      label: 'sprint-train',
      rider: makeRider({ id: 'st', ...baseInputRider, sprintTrainStatus: 'IN_TRAIN' }),
    },
    {
      label: 'chase-coalition',
      rider: makeRider({ id: 'cc', ...baseInputRider, chaseStatus: 'PACELINE_PULLING' }),
    },
    {
      label: 'attack-target-role',
      rider: makeRider({ id: 'atk1', ...baseInputRider, targetRole: 'attack' }),
    },
    {
      label: 'attack-base-role',
      rider: makeRider({ id: 'atk2', ...baseInputRider, targetRole: 'pull' }),
      baseRole: 'attack',
    },
    {
      label: 'bonked',
      rider: makeRider({ id: 'bnk', ...baseInputRider, isBonked: true }),
    },
    {
      label: 'manual-hold',
      rider: makeRider({ id: 'man', ...baseInputRider, controlMode: 'manual', manualOrderTimer: 15 }),
    },
    {
      label: 'control-or-full-gas',
      rider: makeRider({ id: 'ctrl', ...baseInputRider }),
      isControl: true,
    },
  ];

  for (const tc of cases) {
    const res = computeRaceFormationTargetWatts({
      rider: tc.rider,
      baseWatts: 485,
      baseRole: tc.baseRole ?? 'pull',
      groupBaseSpeedMps: 12.0,
      isControlOrFullGasOverride: tc.isControl,
    });
    assert.equal(res.applied, false, `expected ${tc.label} to override race formation`);
    assert.equal(res.targetPower, 485, `expected ${tc.label} to preserve baseWatts`);
    assert.equal(res.role, tc.baseRole ?? 'pull', `expected ${tc.label} to preserve baseRole`);
  }
});
