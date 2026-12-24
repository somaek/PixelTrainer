import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, RiderState } from '../types.ts';
import {
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
  computeRealistic3DDraft,
} from '../drafting.ts';
import { PELOTON_POSITIONING_CONFIG } from '../pelotonPositioningConfig.ts';
import { stepPhysics, BIKE_LENGTH } from '../physics.ts';
import { CourseSpline3D } from '../render3d/courseSpline3d.ts';
import {
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
} from '../render3d/packPositioning3d.ts';

const FLAT_ROUTE: CourseRoute = {
  id: 'right-of-way-test-route',
  name: 'Flat 35km Stage',
  description: 'Flat tarmac test stage',
  totalDistanceKm: 35,
  totalAscentMeters: 20,
  maxGradient: 0.005,
  sectors: [
    {
      id: 's-flat',
      name: 'Flat Tarmac',
      startKm: 0,
      endKm: 35,
      description: 'Wide flat tarmac',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    },
  ],
  banners: [],
};

function makeRider(overrides: Partial<RiderState>): RiderState {
  const cp = overrides.criticalPower ?? 360;
  const power = overrides.power ?? 230;
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: overrides.archetype ?? 'all-rounder',
    team: overrides.team ?? 'Team Alpha',
    teamRole: overrides.teamRole ?? 'domestique',
    isUserTeam: overrides.isUserTeam ?? false,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    distance: overrides.distance ?? 6000,
    speed: overrides.speed ?? 11.5,
    power,
    targetPower: overrides.targetPower ?? power,
    desiredPowerWatts: overrides.desiredPowerWatts ?? overrides.targetPower ?? power,
    cadence: 90,
    heartRate: 145,
    criticalPower: cp,
    wPrimeMax: overrides.wPrimeMax ?? 20000,
    wPrimeBal: overrides.wPrimeBal ?? 18000,
    maxSprintPower: overrides.maxSprintPower ?? 1150,
    weightKg: overrides.weightKg ?? 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.30,
    posture: overrides.posture ?? 'drops',
    draftBenefit: overrides.draftBenefit ?? 0.30,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM,
    currentGradient: overrides.currentGradient ?? 0,
    glycogenPercent: 100,
    hydrationPercent: 100,
    isBonked: false,
    fatigue: 0,
    isBraking: false,
    brakeIntensity: 0,
    isCornerCoasting: false,
    hasFinished: false,
    targetRole: overrides.targetRole ?? 'draft',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    raceMode: overrides.raceMode ?? 'team',
    sprintTrainStatus: overrides.sprintTrainStatus ?? 'IDLE',
    controlMode: overrides.controlMode ?? 'manual',
    isTrainerControlled: overrides.isTrainerControlled ?? false,
    followTargetId: overrides.followTargetId ?? null,
    ...overrides,
  } as RiderState;
}

function makeStraightSpline(lengthM = 35000): CourseSpline3D {
  return {
    totalLength: lengthM,
    totalDistanceM: lengthM,
    sampleRoadCurvature: () => 0,
    sampleIdealLateralOffset: () => 0,
    sampleGrade: () => 0,
    sampleUsableHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleRoadHalfWidth: () => ROAD_USABLE_HALF_WIDTH_M,
    sampleTwoWayBlend: () => 0,
  } as unknown as CourseSpline3D;
}

function stepPack(
  packPos: PackPositioning3D,
  riders: RiderState[],
  spline: CourseSpline3D,
  dt: number
): void {
  packPos.update(
    riders,
    spline,
    dt,
    FLAT_ROUTE.totalDistanceKm * 1000,
    false,
    undefined,
    null,
    null,
    null,
    0,
    FLAT_ROUTE
  );
}

test('1. Human trainer rider holds line when rear AI mover swings toward outside channel (AI eases back to clear wheel first)', () => {
  const packPos = new PackPositioning3D();
  const spline = makeStraightSpline();
  const dt = 0.05;
  const speed = 11.5;

  // Build a genuine 21-rider right-biased peloton with open left move-up channel
  const riders: RiderState[] = [];
  for (let i = 0; i < 18; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    riders.push(
      makeRider({
        id: `pel-${i}`,
        bib: 20 + i,
        team: `Team ${i % 5}`,
        distance: 6012.0 - row * 2.6,
        speed,
        power: 230,
        desiredPowerWatts: 230,
        lane3dM: 1.35 + col * 0.85,
        positioningUrgency: 0,
      })
    );
  }

  // Lead wheel directly ahead of the player on the outside-left edge of the peloton band
  const frontWheel = makeRider({
    id: 'front-wheel',
    bib: 2,
    team: 'Team B',
    distance: 6000 + BIKE_LENGTH + 0.75,
    speed,
    power: 245,
    desiredPowerWatts: 245,
    lane3dM: 0.45,
    positioningUrgency: 0,
  });

  // Human player riding smoothly on smart trainer holding steady wheel behind frontWheel
  const player = makeRider({
    id: 'player',
    bib: 1,
    isPlayer: true,
    isTrainerControlled: true,
    controlMode: 'manual',
    targetRole: 'draft',
    distance: 6000,
    speed,
    power: 155,
    targetPower: 155,
    desiredPowerWatts: 155,
    lane3dM: 0.45,
    positioningUrgency: 0,
  });

  // AI rider starting just behind & slightly inside the player, then deciding to move up to the outside left channel
  const rearMover = makeRider({
    id: 'rear-mover',
    bib: 3,
    team: 'Team C',
    teamRole: 'leader',
    isMovingUp: false,
    targetRole: 'draft',
    distance: 6000 - 0.95,
    speed,
    power: 220,
    targetPower: 220,
    desiredPowerWatts: 220,
    lane3dM: 0.95,
    positioningUrgency: 0,
  });

  riders.push(frontWheel, player, rearMover);

  // Settle initial peloton positions
  for (let s = 0; s < 10; s++) {
    for (const r of riders) r.distance += speed * dt;
    stepPack(packPos, riders, spline, dt);
  }
  const playerStartLane = player.lane3dM ?? 0.45;
  rearMover.isMovingUp = true;
  rearMover.speed = speed + 0.35;

  let sawClearWheelEase = false;
  let maxPlayerOutwardDrift = 0;
  let moverReachedOutsideCleanly = false;

  for (let step = 0; step < 220; step++) {
    player.power = 155;
    player.desiredPowerWatts = 155;
    frontWheel.power = 245;
    frontWheel.desiredPowerWatts = 245;
    rearMover.power = 380;
    rearMover.desiredPowerWatts = 380;
    rearMover.isMovingUp = true;

    computeRealistic3DDraft(riders);
    applyBlockedPowerGovernor(riders, { dtSeconds: dt });

    for (const r of riders) {
      if (r.id.startsWith('pel-') || r.id === 'front-wheel' || r.id === 'player') {
        r.distance += speed * dt;
        r.speed = speed;
        continue;
      }
      const phys = stepPhysics({
        speedMps: r.speed,
        powerWatts: r.power,
        totalMassKg: 77.2,
        gradient: 0,
        cdaBase: r.cdaBase,
        draftReduction: r.draftBenefit,
        posture: r.posture,
        dtSeconds: dt,
      });
      r.lastAccelMps2 = phys.acceleration;
      r.speed = phys.nextSpeedMps;
      r.distance += phys.distanceTraveledMeters;
    }

    apply3DSoftWheelLockAndBlocking(riders, dt);
    stepPack(packPos, riders, spline, dt);

    if (rearMover.wheelClearEaseActive) {
      sawClearWheelEase = true;
    }
    const outwardShift = playerStartLane - (player.lane3dM ?? playerStartLane);
    if (outwardShift > maxPlayerOutwardDrift) {
      maxPlayerOutwardDrift = outwardShift;
    }
    if ((rearMover.lane3dM ?? 0) < (player.lane3dM ?? 0) - 0.55) {
      moverReachedOutsideCleanly = true;
    }
  }

  assert.equal(
    sawClearWheelEase,
    true,
    'Rear AI mover crossing behind the player must trigger clear-the-wheel ease-back before steering out'
  );
  assert.ok(
    maxPlayerOutwardDrift <= 0.25,
    `Human trainer rider must hold line without being shoved outward (maxOutwardDrift=${maxPlayerOutwardDrift.toFixed(3)}m)`
  );
  assert.equal(
    moverReachedOutsideCleanly,
    true,
    `Rear AI mover should still clear the wheel and reach the open outside lane cleanly (mover=${rearMover.lane3dM?.toFixed(2)}m, player=${player.lane3dM?.toFixed(2)}m)`
  );
});

test('2. Established cruising AI rider holds line when another AI behind cuts outward toward the open channel', () => {
  const packPos = new PackPositioning3D();
  const spline = makeStraightSpline();
  const dt = 0.05;
  const speed = 11.5;

  const riders: RiderState[] = [];
  for (let i = 0; i < 16; i++) {
    const row = Math.floor(i / 2);
    const col = i % 2;
    riders.push(
      makeRider({
        id: `ctx-${i}`,
        bib: 30 + i,
        team: `Squad ${i % 4}`,
        distance: 6010.0 - row * 2.5,
        speed,
        power: 230,
        desiredPowerWatts: 230,
        lane3dM: 1.0 + col * 0.85,
      })
    );
  }

  const frontLead = makeRider({
    id: 'ai-front-lead',
    bib: 10,
    team: 'Squad A',
    distance: 6000 + BIKE_LENGTH + 0.75,
    speed,
    power: 235,
    desiredPowerWatts: 235,
    lane3dM: 0.70,
  });

  const established = makeRider({
    id: 'ai-established',
    bib: 11,
    team: 'Squad A',
    distance: 6000,
    speed,
    power: 225,
    desiredPowerWatts: 225,
    lane3dM: 0.70,
  });

  const rearOvertaker = makeRider({
    id: 'ai-overtaker',
    bib: 12,
    team: 'Squad B',
    teamRole: 'leader',
    isMovingUp: true,
    distance: 6000 - 0.90,
    speed: speed + 0.5,
    power: 330,
    desiredPowerWatts: 330,
    lane3dM: 1.35,
  });

  riders.push(frontLead, established, rearOvertaker);
  for (let s = 0; s < 15; s++) {
    for (const r of riders) r.distance += speed * dt;
    stepPack(packPos, riders, spline, dt);
  }
  const startLane = established.lane3dM ?? 0.70;
  rearOvertaker.distance = established.distance - 0.90;
  rearOvertaker.lane3dM = startLane + 0.60;
  rearOvertaker.isMovingUp = true;

  let maxEstablishedShift = 0;

  for (let step = 0; step < 90; step++) {
    for (const r of riders) {
      r.distance += (r.id === 'ai-overtaker' ? speed + 0.5 : speed) * dt;
    }
    stepPack(packPos, riders, spline, dt);
    const shift = Math.abs((established.lane3dM ?? startLane) - startLane);
    if (shift > maxEstablishedShift) maxEstablishedShift = shift;
  }

  assert.ok(
    maxEstablishedShift <= 0.30,
    `Established AI rider ahead should hold their line against a rear mover (maxShift=${maxEstablishedShift.toFixed(3)}m)`
  );
});

test('3. Cohesive full sprint train still parts passive AI smoothly and yields human player only modestly', () => {
  const spline = makeStraightSpline();
  const dt = 0.05;

  const runSprintTrainTrial = (isSubjectPlayer: boolean): number => {
    const packPos = new PackPositioning3D();
    const riders: RiderState[] = [];
    // Wide 4-column sprint-finale peloton across the road; subject sits directly in the train's outer rail
    for (let i = 0; i < 16; i++) {
      const row = Math.floor(i / 4);
      const col = i % 4;
      riders.push(
        makeRider({
          id: `fin-${i}`,
          bib: 40 + i,
          team: `Team ${i % 5}`,
          distance: 32012.0 - row * 2.5,
          speed: 12.2,
          power: 250,
          desiredPowerWatts: 250,
          lane3dM: -1.8 + col * 0.95,
        })
      );
    }

    const trainPilot = makeRider({
      id: 'train-pilot',
      bib: 20,
      team: 'Sprint Squad',
      sprintTrainStatus: 'IN_TRAIN',
      sprintTrainTeam: 'Sprint Squad',
      sprintTrainSlotIndex: 0,
      sprintTrainLaneNormX: -0.55,
      distance: 32000,
      speed: 14.2,
      power: 450,
      desiredPowerWatts: 450,
      lane3dM: -2.55,
    });
    const trainSprinter = makeRider({
      id: 'train-sprinter',
      bib: 21,
      team: 'Sprint Squad',
      sprintTrainStatus: 'IN_TRAIN',
      sprintTrainTeam: 'Sprint Squad',
      sprintTrainSlotIndex: 1,
      sprintTrainLaneNormX: -0.55,
      followTargetId: 'train-pilot',
      distance: 32000 - BIKE_LENGTH - 0.4,
      speed: 14.2,
      power: 390,
      desiredPowerWatts: 390,
      lane3dM: -2.55,
    });

    const subjectWheel = makeRider({
      id: 'subject-rail-wheel',
      bib: 29,
      team: 'Other Team',
      distance: 32003.8,
      speed: 12.2,
      power: 240,
      desiredPowerWatts: 240,
      lane3dM: -2.55,
    });

    const subject = makeRider({
      id: isSubjectPlayer ? 'human-in-rail' : 'passive-ai-in-rail',
      bib: isSubjectPlayer ? 1 : 30,
      team: isSubjectPlayer ? 'User Team' : 'Other Team',
      isPlayer: isSubjectPlayer,
      isTrainerControlled: isSubjectPlayer,
      controlMode: 'manual',
      targetRole: 'draft',
      distance: 32001.4,
      speed: 12.2,
      power: 240,
      desiredPowerWatts: 240,
      lane3dM: -2.55,
    });

    riders.push(trainPilot, trainSprinter, subjectWheel, subject);
    stepPack(packPos, riders, spline, dt);
    const startLane = subject.lane3dM ?? -2.55;

    let maxShift = 0;
    for (let step = 0; step < 22; step++) {
      for (const r of riders) r.distance += r.speed * dt;
      stepPack(packPos, riders, spline, dt);
      const shift = Math.abs((subject.lane3dM ?? startLane) - startLane);
      if (shift > maxShift) maxShift = shift;
    }

    return maxShift;
  };

  const aiShift = runSprintTrainTrial(false);
  const playerShift = runSprintTrainTrial(true);

  assert.ok(
    aiShift > 0.35,
    `Passive AI ahead of a full sprint train should yield inward cleanly (aiShift=${aiShift.toFixed(2)}m)`
  );
  assert.ok(
    playerShift > 0.04 && playerShift <= 0.65,
    `Human player ahead of a full sprint train should yield modestly without being violently thrown across the road (playerShift=${playerShift.toFixed(2)}m)`
  );
  assert.ok(
    playerShift < aiShift,
    `Human player should hold a steadier line vs a sprint train than a passive AI (playerShift=${playerShift.toFixed(2)}m, aiShift=${aiShift.toFixed(2)}m)`
  );
});

test('4. applyBlockedPowerGovernor eases AI wattage briefly while wheelClearEaseActive is true', () => {
  const front = makeRider({
    id: 'front-rider',
    bib: 1,
    isPlayer: true,
    distance: 6000 + 1.4,
    speed: 11.5,
    power: 230,
    desiredPowerWatts: 230,
    lane3dM: 0.0,
  });
  const aiRear = makeRider({
    id: 'ai-clearing',
    bib: 2,
    isPlayer: false,
    distance: 6000,
    speed: 11.8,
    power: 340,
    targetPower: 340,
    desiredPowerWatts: 340,
    lane3dM: 0.55,
    wheelClearEaseActive: true,
  });

  applyBlockedPowerGovernor([front, aiRear], { dtSeconds: 0.05 });

  assert.ok(
    aiRear.power < 260,
    `AI rider with wheelClearEaseActive should ease drive wattage while clearing wheel ahead (got ${aiRear.power.toFixed(1)}W)`
  );
  assert.ok(
    PELOTON_POSITIONING_CONFIG.rightOfWay.clearWheelLongM >= 1.60,
    'Clear-the-wheel longitudinal threshold should clear rear wheel overlap'
  );
});
