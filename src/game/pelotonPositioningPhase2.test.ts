import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, RiderState } from './types.ts';
import { apply3DSoftWheelLockAndBlocking } from './drafting.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  computeRacePhaseTension,
  findDistanceToNextChokeM,
  getPhasePackEnvelopeRatio,
  getPhaseTrainerAssistScale,
} from './pelotonPositioningConfig.ts';
import {
  applyPlayerLaneSideDirectionStep,
  setPlayerLaneSideExplicit,
} from './playerLaneSide.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import {
  HARD_CORE_LAT_M,
  MIN_LAT_SPRINT_M,
  PackPositioning3D,
  ROAD_USABLE_HALF_WIDTH_M,
} from './render3d/packPositioning3d.ts';

const LONG_FLAT_AND_COBBLE_ROUTE: CourseRoute = {
  id: 'phase2-mixed-route',
  name: 'Phase 2 Mixed Route',
  description: '30km route with calm flat start and cobble choke sector at 15km',
  totalDistanceKm: 30,
  totalAscentMeters: 120,
  maxGradient: 0.06,
  sectors: [
    {
      id: 's1',
      name: 'Calm Opening Flat',
      startKm: 0,
      endKm: 15,
      description: 'Wide flat tarmac',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    },
    {
      id: 's2',
      name: 'Cobble Choke Sector',
      startKm: 15,
      endKm: 17,
      description: 'Narrow cobbles',
      avgGradient: 0.02,
      maxGradient: 0.04,
      roadType: 'cobbles',
    },
    {
      id: 's3',
      name: 'Fast Finale',
      startKm: 17,
      endKm: 30,
      description: 'Run-in to finish',
      avgGradient: 0,
      maxGradient: 0,
      roadType: 'tarmac',
    },
  ],
};

function makeRider(overrides: Partial<RiderState>): RiderState {
  return {
    id: overrides.id ?? 'r-1',
    name: overrides.name ?? 'Test Rider',
    bib: overrides.bib ?? 1,
    isPlayer: overrides.isPlayer ?? false,
    archetype: 'all-rounder',
    team: overrides.team ?? 'Team Alpha',
    isUserTeam: overrides.isUserTeam ?? false,
    jerseyColor: '#2563eb',
    accentColor: '#ffffff',
    distance: overrides.distance ?? 1000,
    speed: overrides.speed ?? 11.2,
    power: overrides.power ?? 250,
    targetPower: overrides.targetPower ?? 250,
    desiredPowerWatts: overrides.desiredPowerWatts ?? overrides.targetPower ?? overrides.power ?? 250,
    cadence: 90,
    heartRate: 145,
    criticalPower: overrides.criticalPower ?? 380,
    wPrimeMax: overrides.wPrimeMax ?? 20000,
    wPrimeBal: overrides.wPrimeBal ?? 20000,
    maxSprintPower: 1150,
    weightKg: 70,
    bikeWeightKg: 7.2,
    cdaBase: 0.30,
    posture: 'drops',
    draftBenefit: overrides.draftBenefit ?? 0.35,
    laneOffset: overrides.laneOffset ?? 0,
    lane3dM: overrides.lane3dM ?? 0,
    dist3dM: overrides.dist3dM,
    currentGradient: overrides.currentGradient ?? 0,
    glycogen: 100,
    hydration: 100,
    isBonked: false,
    fatigue: 0,
    isBraking: false,
    brakeIntensity: 0,
    isCornerCoasting: false,
    hasFinished: false,
    targetRole: overrides.targetRole ?? 'draft',
    pacelinePhase: overrides.pacelinePhase ?? 'following',
    ...overrides,
  } as RiderState;
}

test('Phase 2.1: Magnetic slot-finding guides human Left/Right filtering into open gap and assists Center tuck-in', () => {
  const dt = 1 / 30;
  const spline = new CourseSpline3D(LONG_FLAT_AND_COBBLE_ROUTE);
  const positioning = new PackPositioning3D();

  // Two slower riders on the right half: one at +2.60m (blocking the outer rail!) and one at +0.60m,
  // leaving a clean open passing slot centered around +1.60m.
  const outerBlocker = makeRider({
    id: 'b-outer',
    team: 'Rival 1',
    distance: 4003.0,
    speed: 10.6,
    power: 210,
    targetPower: 210,
    lane3dM: 2.65,
    laneOffset: 0.85,
  });
  const innerBlocker = makeRider({
    id: 'b-inner',
    team: 'Rival 2',
    distance: 4002.6,
    speed: 10.6,
    power: 210,
    targetPower: 210,
    lane3dM: 0.55,
    laneOffset: 0.2,
  });
  const player = makeRider({
    id: 'player-mag',
    isPlayer: true,
    team: 'User Squad',
    isUserTeam: true,
    distance: 4000.0,
    speed: 11.4,
    power: 380,
    targetPower: 380,
    lane3dM: 0.50,
    laneOffset: 0.18,
  });

  // Player taps Right to filter up
  applyPlayerLaneSideDirectionStep(player, 'right');

  for (let f = 0; f < 55; f++) {
    outerBlocker.distance += outerBlocker.speed * dt;
    innerBlocker.distance += innerBlocker.speed * dt;
    player.distance += player.speed * dt;
    positioning.update(
      [outerBlocker, innerBlocker, player],
      spline,
      dt,
      30000,
      false,
      undefined,
      null,
      null,
      null,
      0,
      LONG_FLAT_AND_COBBLE_ROUTE
    );
  }

  const playerLane = player.lane3dM ?? 0;
  const clearanceToInner = Math.abs(playerLane - (innerBlocker.lane3dM ?? 0));
  const clearanceToOuter = Math.abs(playerLane - (outerBlocker.lane3dM ?? 0));
  assert.ok(
    playerLane > 0.9 && clearanceToInner >= 0.50 && clearanceToOuter >= 0.48,
    `magnetic slot-finder smoothly threaded open slot (playerLane=${playerLane.toFixed(2)}m, inner=${(innerBlocker.lane3dM ?? 0).toFixed(2)}m, outer=${(outerBlocker.lane3dM ?? 0).toFixed(2)}m)`
  );

  // Tap back to Center and ease pace slightly to drop behind the overlapping wheel and tuck cleanly into the draft pocket
  setPlayerLaneSideExplicit(player, null);
  player.speed = outerBlocker.speed - 0.9;
  player.power = 190;
  player.targetPower = 190;
  for (let f = 0; f < 65; f++) {
    outerBlocker.distance += outerBlocker.speed * dt;
    innerBlocker.distance += innerBlocker.speed * dt;
    player.distance += player.speed * dt;
    if (innerBlocker.distance - player.distance >= 2.3) {
      player.speed = innerBlocker.speed;
    }
    positioning.update(
      [outerBlocker, innerBlocker, player],
      spline,
      dt,
      30000,
      false,
      undefined,
      null,
      null,
      null,
      0,
      LONG_FLAT_AND_COBBLE_ROUTE
    );
  }
  const st = positioning.getRiderSpatialState('player-mag')!;
  assert.ok(
    Math.abs(player.lane3dM ?? 0) <= Math.abs(st.envMaxM) + 0.45,
    `after returning to Center, player tucked smoothly back toward pack corridor (lane=${(player.lane3dM ?? 0).toFixed(2)}m, envMax=${st.envMaxM.toFixed(2)}m)`
  );
});

test('Phase 2.2: Zero dead-stop collisions — smooth blocked speed-matching and bounded soft lateral kicks', () => {
  const dt = 1 / 30;
  const magCfg = PELOTON_POSITIONING_CONFIG.magneticSlot;

  // 1. Speed-matching smooth deceleration (no instantaneous velocity cliff even at wheelGap = 0.05m)
  const lead = makeRider({
    id: 'lead-smooth',
    distance: 2001.80, // wheelGap = 2001.80 - 2000.0 - 1.75 = 0.05m
    speed: 10.5,
    power: 220,
    targetPower: 220,
    lane3dM: 0.0,
  });
  const follower = makeRider({
    id: 'follow-smooth',
    isPlayer: true,
    distance: 2000.0,
    speed: 11.3, // +0.8 m/s faster closing speed (below 0.95 breakout threshold)
    power: 240,
    targetPower: 240,
    lane3dM: 0.0,
    lastAccelMps2: 0.02,
  });

  const prevSpeed = follower.speed;
  apply3DSoftWheelLockAndBlocking([lead, follower], dt, { raceTension: 0.2 });
  const singleTickDrop = prevSpeed - follower.speed;
  const maxAllowedTickDrop = magCfg.maxSmoothBlockDecelMps2 * 1.35 * dt + 0.002;

  assert.ok(singleTickDrop > 0.02, `smooth block began matching speed (drop=${singleTickDrop.toFixed(3)} m/s)`);
  assert.ok(
    singleTickDrop <= maxAllowedTickDrop,
    `no dead-stop single-frame cliff (drop=${singleTickDrop.toFixed(3)} m/s <= ${maxAllowedTickDrop.toFixed(3)} m/s)`
  );
  assert.ok(
    follower.speed > lead.speed + 0.2,
    `did not slam instantly to leader speed on first tick (speed=${follower.speed.toFixed(2)} vs lead=${lead.speed.toFixed(2)})`
  );

  // Over ~0.5s, speed smoothly converges to leader speed without dead-stopping below it
  for (let i = 0; i < 18; i++) {
    apply3DSoftWheelLockAndBlocking([lead, follower], dt, { raceTension: 0.2 });
  }
  assert.ok(
    follower.speed <= lead.speed + 0.15 && follower.speed >= lead.speed - 0.15,
    `converged cleanly to leader speed (follower=${follower.speed.toFixed(2)} vs lead=${lead.speed.toFixed(2)})`
  );

  // 2. Soft shoulder-rubbing lateral separation never kicks violently beyond maxLateralKickMps
  const spline = new CourseSpline3D(LONG_FLAT_AND_COBBLE_ROUTE);
  const positioning = new PackPositioning3D();
  const rA = makeRider({ id: 'rub-a', isPlayer: true, distance: 3000.0, speed: 11.0, lane3dM: 0.0 });
  const rB = makeRider({ id: 'rub-b', distance: 3000.2, speed: 11.0, lane3dM: 0.56 }); // inside Soft Buffer (0.48..0.82)

  positioning.update([rA, rB], spline, dt, 30000, false, undefined, null, null, null, 0, LONG_FLAT_AND_COBBLE_ROUTE);
  let maxObservedLatVel = 0;
  for (let f = 0; f < 30; f++) {
    const prevLane = rA.lane3dM ?? 0;
    rA.distance += rA.speed * dt;
    rB.distance += rB.speed * dt;
    positioning.update([rA, rB], spline, dt, 30000, false, undefined, null, null, null, 0, LONG_FLAT_AND_COBBLE_ROUTE);
    const latVel = Math.abs((rA.lane3dM ?? 0) - prevLane) / dt;
    if (latVel > maxObservedLatVel) maxObservedLatVel = latVel;
  }
  assert.ok(
    maxObservedLatVel <= magCfg.maxLateralKickMps + 0.05,
    `soft contact lateral velocity stayed bounded (${maxObservedLatVel.toFixed(2)} m/s <= ${magCfg.maxLateralKickMps} m/s)`
  );
});

test('Phase 2.3: Dynamic phase-scaled pack tightness narrows at climb/cobble chokes while flat sprint finales fan out with tight shoulder seams', () => {
  assert.equal(PELOTON_POSITIONING_CONFIG.phaseScaling.chokeEnvelopeRatio, 0.48);
  assert.equal(PELOTON_POSITIONING_CONFIG.phaseScaling.flatSprintEnvelopeRatio, 0.88);
  assert.equal(PELOTON_POSITIONING_CONFIG.blocked.surgeSlipBoxedLatGapM, 0.62);
  assert.equal(MIN_LAT_SPRINT_M, 0.70);

  // Pure tension & envelope curve verification
  const calmDistToChoke = findDistanceToNextChokeM(LONG_FLAT_AND_COBBLE_ROUTE, 4000);
  assert.equal(calmDistToChoke, Infinity, 'calm flat 11km before cobbles has no choke in lookahead');
  const calmTension = computeRacePhaseTension({
    distanceM: 4000,
    courseLengthM: 30000,
    avgSpeedMps: 10.6,
    isNeutralized: false,
    distanceToChokeM: calmDistToChoke,
  });
  assert.ok(calmTension < 0.05, `early calm race tension near 0 (got ${calmTension.toFixed(3)})`);

  const approachChokeDist = findDistanceToNextChokeM(LONG_FLAT_AND_COBBLE_ROUTE, 14600);
  assert.equal(approachChokeDist, 400, '400m before 15km cobble sector detected');
  const chokeTension = computeRacePhaseTension({
    distanceM: 14600,
    courseLengthM: 30000,
    avgSpeedMps: 12.2,
    isNeutralized: false,
    distanceToChokeM: approachChokeDist,
  });
  assert.ok(chokeTension >= 0.65, `approaching cobble choke raises tension (${chokeTension.toFixed(2)})`);

  const final3kmTension = computeRacePhaseTension({
    distanceM: 27500,
    courseLengthM: 30000,
    avgSpeedMps: 13.4,
    isNeutralized: false,
    distanceToChokeM: Infinity,
  });
  assert.ok(final3kmTension >= 0.70, `final 2.5km high pace reaches high tension (${final3kmTension.toFixed(2)})`);
  assert.ok(
    getPhasePackEnvelopeRatio(final3kmTension) < getPhasePackEnvelopeRatio(calmTension) - 0.10,
    'choke envelope ratio is meaningfully narrower than early calm race'
  );
  assert.ok(
    getPhasePackEnvelopeRatio(final3kmTension, true) > getPhasePackEnvelopeRatio(calmTension) + 0.12,
    'flat sprint finale envelope ratio widens well above early calm race'
  );

  // Closed-loop 24-rider peloton comparison: calm early (4km) vs cobble choke (15.5km) vs flat sprint finale (27.5km)
  const dt = 1 / 30;
  const spline = new CourseSpline3D(LONG_FLAT_AND_COBBLE_ROUTE);

  const measurePackSpan = (startDistM: number, paceMps: number, withSprinters = false) => {
    const solver = new PackPositioning3D();
    const pack: RiderState[] = [];
    for (let i = 0; i < 24; i++) {
      const row = Math.floor(i / 4);
      const col = i % 4;
      const isSprinter = withSprinters && i >= 2 && i < 10;
      pack.push(
        makeRider({
          id: `p-${i}`,
          bib: i + 1,
          distance: startDistM - row * 2.2 - (col % 2) * 0.3,
          speed: paceMps,
          power: i < 2 ? 330 : isSprinter ? 820 : 220,
          targetPower: i < 2 ? 330 : isSprinter ? 820 : 220,
          targetRole: i < 2 ? 'pull' : isSprinter ? 'attack' : 'draft',
          sprintElapsedSeconds: isSprinter ? 2.0 : 0,
          sprintTrainStatus: isSprinter ? 'LAUNCHING' : 'IDLE',
          pacelinePhase: i < 2 ? 'pulling' : 'following',
          laneOffset: ((col - 1.5) / 1.5) * 0.85,
        })
      );
    }
    for (let f = 0; f < 100; f++) {
      for (const r of pack) r.distance += r.speed * dt;
      solver.update(pack, spline, dt, 30000, false, undefined, null, null, null, 0, LONG_FLAT_AND_COBBLE_ROUTE);
    }
    let minL = Infinity;
    let maxL = -Infinity;
    let minLatSepSameRow = Infinity;
    for (let i = 2; i < 24; i++) {
      const pA = solver.getPlacement(`p-${i}`)!;
      if (pA.laneM < minL) minL = pA.laneM;
      if (pA.laneM > maxL) maxL = pA.laneM;
      for (let j = i + 1; j < 24; j++) {
        const pB = solver.getPlacement(`p-${j}`)!;
        if (Math.abs(pA.visualDistM - pB.visualDistM) < 0.7) {
          const latSep = Math.abs(pA.laneM - pB.laneM);
          if (latSep < minLatSepSameRow) minLatSepSameRow = latSep;
        }
      }
    }
    return {
      spanM: maxL - minL,
      envHalfWidthM: solver.getRiderSpatialState('p-12')!.envelopeHalfWidthM,
      outsideClearanceM: Math.min(ROAD_USABLE_HALF_WIDTH_M - maxL, minL + ROAD_USABLE_HALF_WIDTH_M),
      tension: pack[4].racePhaseTension ?? 0,
      minLatSepSameRow,
    };
  };

  const earlyRes = measurePackSpan(4000, 10.6);
  const cobbleRes = measurePackSpan(15500, 12.0);
  const finaleRes = measurePackSpan(27500, 15.8, true);

  assert.ok(earlyRes.tension < 0.1, `early peloton synced low tension (${earlyRes.tension.toFixed(2)})`);
  assert.ok(cobbleRes.tension > 0.7, `cobble choke synced high tension (${cobbleRes.tension.toFixed(2)})`);
  assert.ok(finaleRes.tension > 0.7, `finale peloton synced high tension (${finaleRes.tension.toFixed(2)})`);

  assert.ok(
    cobbleRes.spanM < earlyRes.spanM - 0.35,
    `cobble choke strings out narrower than calm early bunch (cobble=${cobbleRes.spanM.toFixed(2)}m < early=${earlyRes.spanM.toFixed(2)}m)`
  );
  assert.ok(
    cobbleRes.outsideClearanceM >= PELOTON_POSITIONING_CONFIG.phaseScaling.outsideLaneWidthM,
    `cobble choke leaves >= ${PELOTON_POSITIONING_CONFIG.phaseScaling.outsideLaneWidthM}m clear outside passing lane (got ${cobbleRes.outsideClearanceM.toFixed(2)}m)`
  );

  assert.ok(
    finaleRes.envHalfWidthM > earlyRes.envHalfWidthM + 0.45,
    `flat sprint finale widens envelope toward flatSprintEnvelopeRatio (finaleEnv=${finaleRes.envHalfWidthM.toFixed(2)}m > earlyEnv=${earlyRes.envHalfWidthM.toFixed(2)}m)`
  );
  assert.ok(
    finaleRes.spanM > earlyRes.spanM + 0.50,
    `flat sprint finale fans out wider across usable road than calm bunch (finale=${finaleRes.spanM.toFixed(2)}m > early=${earlyRes.spanM.toFixed(2)}m)`
  );
  assert.ok(
    finaleRes.minLatSepSameRow >= HARD_CORE_LAT_M * 0.9,
    `sprint fanning preserves Hard Core collision protection (minLatSep=${finaleRes.minLatSepSameRow.toFixed(2)}m >= ${(HARD_CORE_LAT_M * 0.9).toFixed(2)}m)`
  );
});

test('Phase 2.4: Smart-trainer wheel-hold forgiveness scales down from early calm race (1.25x) to choke/final-5km (0.85x)', () => {
  const dt = 1 / 30;
  assert.ok(
    getPhaseTrainerAssistScale(0) > 1.2 && getPhaseTrainerAssistScale(1) < 0.9,
    'trainer assist scale transitions from 1.25x early to 0.85x at choke/finale'
  );

  const runScenario = (raceTension: number): number => {
    const lead = makeRider({
      id: 'lead',
      distance: 2002.45, // wheelGap = 0.70m (inside aft cushion pocket)
      speed: 12.0,
      power: 320,
      targetPower: 320,
      lane3dM: 0,
    });
    const trainerPlayer = makeRider({
      id: 'player-trainer',
      isPlayer: true,
      isTrainerControlled: true,
      distance: 2000.0,
      speed: 11.65, // 0.35 m/s speed deficit from trainer wattage lag
      power: 210,
      targetPower: 210,
      criticalPower: 380,
      lane3dM: 0,
      lastAccelMps2: -0.10,
    });
    const startSpeed = trainerPlayer.speed;
    for (let i = 0; i < 15; i++) {
      apply3DSoftWheelLockAndBlocking([lead, trainerPlayer], dt, { raceTension });
    }
    return trainerPlayer.speed - startSpeed;
  };

  const earlyAssistGain = runScenario(0.0);
  const chokeAssistGain = runScenario(1.0);

  assert.ok(earlyAssistGain > 0.08, `early race grants meaningful trainer wheel-hold cushion (${earlyAssistGain.toFixed(3)} m/s)`);
  assert.ok(
    earlyAssistGain > chokeAssistGain * 1.25,
    `early race trainer lag forgiveness (${earlyAssistGain.toFixed(3)} m/s) is noticeably more generous than choke/finale (${chokeAssistGain.toFixed(3)} m/s)`
  );
});
