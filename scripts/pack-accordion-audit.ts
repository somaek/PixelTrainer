/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Repeatable headless regression audit for peloton accordion, speed collapses,
 * and open-road "quicksand" traps across:
 *   - 72-rider narrow 7.4% winding climb with engaged Pilot + 550W surge
 *   - 64-rider 5-seed scans of straight-flat, road-narrowing, tight-bend, descent-hairpin
 *
 * Usage:
 *   npm run pack:accordion
 */

import type {
  CourseRoute,
  CourseSector,
  GpxTrackPoint,
  PelotonGroup,
  RiderState,
} from '../src/game/types.ts';
import { createConfiguredPeloton } from '../src/game/roster.ts';
import {
  setActiveRoute,
  getSectorAtDistance,
  getGradientAtDistance,
} from '../src/game/track.ts';
import {
  stepPhysics,
  getCrrForRoadType,
  BIKE_LENGTH,
  computePackAirBrakeModulation,
  computeLaneArcScale,
} from '../src/game/physics.ts';
import { updateWPrimeBalance, updateMetabolism } from '../src/game/physiology.ts';
import {
  updateAllRidersDraft,
  updateGroupPacelines,
  updatePelotonGroupChaseStates,
  updatePelotonAccordionTax,
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
} from '../src/game/drafting.ts';
import {
  updateAiRiderDecisions,
  stepAiPowerRamp,
  updateGroup1LeaderTracking,
} from '../src/game/ai.ts';
import { CorneringPhysicsSolver } from '../src/game/corneringPhysics.ts';
import {
  createRaceTimingState,
  clusterGroupsWithHysteresis,
} from '../src/game/raceTiming.ts';
import {
  CourseSpline3D,
  createRacingLineSample3D,
} from '../src/game/render3d/courseSpline3d.ts';
import {
  createPackPositioning,
  type PackSolverVersion,
} from '../src/game/render3d/packPositioningTypes.ts';
import {
  createRoadProfileSample3D,
  sampleRoadProfileAtDistance,
} from '../src/game/render3d/roadMeshBuilder.ts';
import {
  createInitialDomestiquePilotState,
  toggleDomestiquePilot,
  updateDomestiquePilotState,
  type DomestiquePilotRuntimeState,
} from '../src/game/domestiquePilot.ts';
import {
  resolveManualSimPower,
  hasPlayerOpenedAttackGapOffFront,
} from '../src/game/simManualControl.ts';
import {
  PackLabSimulation,
  PACK_LAB_FIXED_DT,
} from '../src/pack-lab/simulationEngine.ts';
import {
  createSeededRng,
  type PackLabSituationId,
} from '../src/pack-lab/scenarios.ts';

const METERS_PER_DEGREE_LAT = 111194.92664455873;

function computeLocalPackSpeedAndClearAhead(
  self: RiderState,
  allRiders: readonly RiderState[]
): { localPackSpeedMps: number; clearAheadM: number } {
  const selfDist = self.distance;
  const selfLane = self.lane3dM ?? 0;
  let sumSpd = 0;
  let cnt = 0;
  let clearAheadM = 99.0;

  for (let i = 0; i < allRiders.length; i++) {
    const o = allRiders[i];
    if (o.id === self.id || o.hasFinished) continue;
    const ds = o.distance - selfDist;
    if (Math.abs(ds) <= 12.0) {
      sumSpd += o.speed;
      cnt++;
    }
    if (ds > 0.25 && Math.abs((o.lane3dM ?? 0) - selfLane) <= 0.45) {
      const wheelGap = Math.max(0, ds - BIKE_LENGTH);
      if (wheelGap < clearAheadM) clearAheadM = wheelGap;
    }
  }
  const localPackSpeedMps = cnt > 0 ? sumSpd / cnt : self.speed;
  return { localPackSpeedMps, clearAheadM };
}

function parseSolverArg(argv: readonly string[]): PackSolverVersion {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--solver=')) {
      const raw = a.slice('--solver='.length);
      if (raw === 'v1' || raw === 'v2') return raw;
      throw new Error(`Invalid --solver value "${raw}" (expected "v1" or "v2").`);
    } else if (a === '--solver' && argv[i + 1]) {
      const raw = argv[++i];
      if (raw === 'v1' || raw === 'v2') return raw;
      throw new Error(`Invalid --solver value "${raw}" (expected "v1" or "v2").`);
    }
  }
  return 'v2';
}

function runClimbPilotAudit(solver: PackSolverVersion) {
  const rng = createSeededRng(7);
  const grade = 0.074;
  const trackPoints: GpxTrackPoint[] = [];
  let x = 0;
  let z = 0;
  let heading = 0;
  let cumDist = 0;
  let ele = 600;
  const pushPt = () =>
    trackPoints.push({
      lat: -z / METERS_PER_DEGREE_LAT,
      lon: x / METERS_PER_DEGREE_LAT,
      ele,
      cumulativeDistanceMeters: cumDist,
    });
  pushPt();
  const segments = [
    { len: 120, signedR: 0 },
    { len: 220, signedR: 116 }, // |kappa| = 0.0086 (< 0.01 gentle mountain sweeper)
    { len: 260, signedR: 0 },
  ];
  for (const seg of segments) {
    const steps = Math.ceil(seg.len / 4);
    const ds = seg.len / steps;
    for (let i = 0; i < steps; i++) {
      if (seg.signedR === 0) {
        x += Math.sin(heading) * ds;
        z -= Math.cos(heading) * ds;
      } else {
        const dT = ds / seg.signedR;
        x += Math.sin(heading + dT * 0.5) * ds;
        z -= Math.cos(heading + dT * 0.5) * ds;
        heading += dT;
      }
      cumDist += ds;
      ele += ds * grade;
      pushPt();
    }
  }

  const totalKm = cumDist / 1000;
  const sectors: CourseSector[] = [
    {
      id: 'alpine-narrow',
      name: 'Alpine Narrow Climb',
      startKm: 0,
      endKm: totalKm,
      description: 'Narrow mountain climb sweeper',
      avgGradient: grade * 100,
      maxGradient: grade * 100,
      roadType: 'tarmac',
      terrainStyle: 'steady',
    },
  ];
  const course: CourseRoute = {
    id: 'alpine-pilot-audit',
    name: 'Alpine Pilot Climb 7.4%',
    description: 'Narrow mountain climb accordion audit',
    totalDistanceKm: totalKm,
    totalAscentMeters: Math.round(cumDist * grade),
    maxGradient: grade * 100,
    theme: 'alpine',
    sectors,
    gpxTrackPoints: trackPoints,
  };
  const spline = new CourseSpline3D(course, { stepMeters: 2.0, leadInMeters: 40, leadOutMeters: 80 });
  setActiveRoute(course);
  const routeFinishMeters = course.totalDistanceKm * 1000;

  const origRandom = Math.random;
  let riders: RiderState[] = [];
  Math.random = () => rng.next();
  try {
    riders = createConfiguredPeloton({
      pelotonSize: 72,
    });
  } finally {
    Math.random = origRandom;
  }

  for (const r of riders) r.raceMode = 'team';
  const player = riders.find((r) => r.isPlayer) ?? riders[0];
  player.isPlayer = true;
  player.teamRole = 'domestique';
  player.stageJob = 'protect-leader';
  player.criticalPower = 380;
  player.maxSprintPower = 1150;
  player.wPrimeMax = 24000;
  player.wPrimeBal = 24000;

  const leader =
    riders.find((r) => !r.isPlayer && r.team === player.team && r.teamRole === 'leader') ??
    riders.find((r) => !r.isPlayer && r.team === player.team) ??
    riders.find((r) => !r.isPlayer)!;
  leader.team = player.team;
  leader.teamRole = 'leader';
  player.careerProtectedLeaderId = leader.id;

  const others = riders.filter((r) => r.id !== player.id && r.id !== leader.id);
  const ordered: RiderState[] = [];
  for (let i = 0; i < others.length; i++) {
    if (ordered.length === 48) {
      ordered.push(player);
      ordered.push(leader);
    }
    ordered.push(others[i]);
  }

  const frontDistM = 175;
  const baseSpd = 4.45;
  const colLanes = [-1.05, 0.0, 1.05];
  for (let rank = 0; rank < ordered.length; rank++) {
    const r = ordered[rank];
    const row = Math.floor(rank / 3);
    const col = rank % 3;
    r.distance = frontDistM - row * 1.98;
    r.dist3dM = r.distance;
    r.lane3dM = colLanes[col];
    r.speed = baseSpd;
    r.currentGradient = grade;
    r.power = Math.round(r.criticalPower * 0.86);
    r.unclampedPowerWatts = r.power;
    r.targetPower = r.power;
    r.desiredPowerWatts = r.power;
    r.targetRole = row === 0 ? 'pull' : 'draft';
    r.posture = 'hoods';
    r.draftBenefit = row === 0 ? 0.02 : 0.32;
  }

  const wallDist = player.distance + 2.05;
  for (let c = 0; c < 3; c++) {
    const w = ordered[45 + c];
    w.distance = wallDist + (c === 1 ? 0.0 : -0.45);
    w.dist3dM = w.distance;
    w.lane3dM = colLanes[c];
    w.speed = baseSpd - 0.25;
  }
  player.lane3dM = 0.0;
  leader.distance = player.distance - 1.95;
  leader.dist3dM = leader.distance;
  leader.lane3dM = 0.0;
  leader.speed = player.speed;
  leader.draftBenefit = 0.38;

  const timingState = createRaceTimingState(frontDistM, 0);
  const positioning = createPackPositioning(solver);
  const corneringSolver = new CorneringPhysicsSolver();
  const tmpProfile = createRoadProfileSample3D();
  const tmpLine = createRacingLineSample3D();

  updateAllRidersDraft(riders, { instant: true, crosswindSkew: 0 });
  let groups: PelotonGroup[] = clusterGroupsWithHysteresis(timingState, riders, [], 0, null);
  let pilotState: DomestiquePilotRuntimeState = createInitialDomestiquePilotState();
  pilotState = toggleDomestiquePilot({ state: pilotState, player, allRiders: riders, groups }).nextState;

  positioning.update(
    riders,
    spline,
    0,
    routeFinishMeters,
    false,
    [],
    null,
    null,
    (dM) => Math.min(2.05, sampleRoadProfileAtDistance(dM, course, tmpProfile).usableHalfWidthM),
    0,
    course
  );

  const simDt = 1 / 60;
  const speedHist = new Map<string, number[]>();
  for (const r of riders) speedHist.set(r.id, []);

  let minPlayerSpdKmh = 999;
  let minPackSpdKmh = 999;
  let maxDropKmh = 0;
  const dropRiders = new Set<string>();
  let dropTicks = 0;
  const quicksandRiders = new Set<string>();
  let quicksandTicks = 0;
  let pilotBreak = 'none';

  for (let tick = 1; tick <= 60 * 14; tick++) {
    const tSec = tick * simDt;
    Math.random = () => rng.next();
    try {
      updateAllRidersDraft(riders, { dtSeconds: simDt, crosswindSkew: 0 });
      groups = clusterGroupsWithHysteresis(timingState, riders, groups, simDt, null);
      updateGroup1LeaderTracking(riders, groups, simDt);
      updatePelotonGroupChaseStates(groups, riders, tSec, course.totalDistanceKm);
      updateGroupPacelines(groups, riders, simDt, undefined, 30, false, false, 0, null, null);

      const pStep = updateDomestiquePilotState({
        state: pilotState,
        player,
        allRiders: riders,
        groups,
        dtSeconds: simDt,
      });
      if (pStep.releasedReason && pilotBreak === 'none') {
        pilotBreak = `${tSec.toFixed(2)}s (${pStep.releasedReason})`;
      }
      pilotState = pStep.nextState;

      corneringSolver.evaluateRiders({
        riders,
        spline,
        getRoadTypeAtDistance: (dM) => getSectorAtDistance(dM, course).roadType,
        isWetRoad: false,
        focusDistM: player.distance,
        lowQuality: false,
        dtSeconds: simDt,
      });
      updatePelotonAccordionTax(riders, simDt);

      for (let i = 0; i < riders.length; i++) {
        const rider = riders[i];
        const sector = getSectorAtDistance(rider.distance, course);
        rider.currentGradient = getGradientAtDistance(rider.distance, course);
        rider.currentCrr = getCrrForRoadType(sector.roadType);

        if (rider.isPlayer) {
          const reqW = tSec >= 0.5 ? 550 : 330;
          const grp = groups.find((g) => g.riderIds.includes(rider.id));
          const grpRiders = grp ? riders.filter((x) => grp.riderIds.includes(x.id)) : riders;
          const hasGap = hasPlayerOpenedAttackGapOffFront(rider, grpRiders);
          rider.controlMode = 'manual';
          rider.isTrainerControlled = false;
          const mEval = resolveManualSimPower({
            requestedWatts: reqW,
            criticalPower: rider.criticalPower,
            maxSprintPower: rider.maxSprintPower,
            wPrimeBal: rider.wPrimeBal,
            glycogenPercent: rider.glycogenPercent,
            isBonked: rider.isBonked,
            gradient: rider.currentGradient,
            speedMps: rider.speed,
            isGroupRide: false,
            hasGapOffFront: hasGap,
          });
          rider.targetPower = mEval.effectiveWatts;
          rider.posture = mEval.posture;
          rider.isMovingUp = mEval.isMovingUp;
          rider.targetRole = mEval.targetRole;
          const baseW = Number.isFinite(rider.unclampedPowerWatts) ? rider.unclampedPowerWatts! : rider.power;
          const rampedW = Math.max(0, baseW + (mEval.effectiveWatts - baseW) * Math.min(1.0, 9.0 * simDt));
          const wasGovernedOrBraking = Boolean(
            rider.isBlockedPowerGoverned ||
              rider.isCornerCoasting ||
              (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.15)
          );
          rider.unclampedPowerWatts = rampedW;
          if (wasGovernedOrBraking) {
            const governedStep = (rampedW - rider.power) * Math.min(1.0, 9.0 * simDt);
            rider.power = Math.max(0, rider.power + governedStep);
          } else if (rider.power < rampedW) {
            rider.power += (rampedW - rider.power) * (1 - Math.exp(-simDt / 0.25));
          } else {
            rider.power = rampedW;
          }
          rider.desiredPowerWatts = rider.targetPower;
        } else {
          const aiDec = updateAiRiderDecisions(rider, riders, groups, simDt, undefined, undefined, undefined, 1.0);
          rider.targetPower = aiDec.targetPower;
          rider.posture = aiDec.posture;
          rider.targetRole = aiDec.role;
          const baseW = Number.isFinite(rider.unclampedPowerWatts) ? rider.unclampedPowerWatts! : rider.power;
          const rampedW = stepAiPowerRamp({
            currentPowerWatts: baseW,
            targetPowerWatts: rider.targetPower,
            dtSeconds: simDt,
            criticalPowerWatts: rider.criticalPower,
            maxSprintPowerWatts: rider.maxSprintPower,
            targetRole: rider.targetRole,
            posture: rider.posture,
            isSprinting: false,
            isBonked: rider.isBonked,
          });
          const wasGovernedOrBraking = Boolean(
            rider.isBlockedPowerGoverned ||
              rider.isCornerCoasting ||
              (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.15)
          );
          rider.unclampedPowerWatts = rampedW;
          if (wasGovernedOrBraking) {
            rider.power = stepAiPowerRamp({
              currentPowerWatts: rider.power,
              targetPowerWatts: rampedW,
              dtSeconds: simDt,
              criticalPowerWatts: rider.criticalPower,
              maxSprintPowerWatts: rider.maxSprintPower,
              targetRole: rider.targetRole,
              posture: rider.posture,
              isSprinting: false,
              isBonked: rider.isBonked,
            });
          } else if (rider.power < rampedW) {
            rider.power += (rampedW - rider.power) * (1 - Math.exp(-simDt / 0.25));
          } else {
            rider.power = rampedW;
          }
          rider.desiredPowerWatts = rider.targetPower;
          if (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.15) {
            rider.targetPower = 0;
            rider.power = 0;
            rider.desiredPowerWatts = 0;
            rider.unclampedPowerWatts = Math.max(0, baseW * Math.exp(-simDt / 0.45));
          }
        }
      }

      applyBlockedPowerGovernor(riders, {
        dtSeconds: simDt,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, course).roadType),
        getRoadHalfWidthAtDistance: () => 2.05,
        playerAutoBrakeFeathering: true,
      });

      const riderById = new Map<string, RiderState>();
      for (let i = 0; i < riders.length; i++) riderById.set(riders[i].id, riders[i]);

      for (let i = 0; i < riders.length; i++) {
        const rider = riders[i];
        const sector = getSectorAtDistance(rider.distance, course);
        const roadCrr = getCrrForRoadType(sector.roadType);
        const cornerBrake = corneringSolver.getBrakeDecelAt(i);
        const featherBrake = rider.packFeatherBrakeDecelMps2 ?? 0;
        const spatialState = positioning.getRiderSpatialState(rider.id);
        const spatialEase = spatialState?.zipperMergeEaseMps ?? 0;
        let leaderSpeedMps = rider.wheelLockLeaderId
          ? riderById.get(rider.wheelLockLeaderId)?.speed
          : undefined;
        if (
          (typeof leaderSpeedMps !== 'number' || !Number.isFinite(leaderSpeedMps)) &&
          spatialEase > 0.05
        ) {
          const draftLeadSpd = spatialState?.draftLeaderId
            ? riderById.get(spatialState.draftLeaderId)?.speed
            : undefined;
          if (typeof draftLeadSpd === 'number' && Number.isFinite(draftLeadSpd)) {
            leaderSpeedMps = draftLeadSpd;
          } else {
            let sumSpd = 0;
            let cntSpd = 0;
            for (let k = 0; k < riders.length; k++) {
              const rk = riders[k];
              if (Math.abs(rk.distance - rider.distance) <= 15.0) {
                sumSpd += rk.speed;
                cntSpd++;
              }
            }
            if (cntSpd > 0) leaderSpeedMps = sumSpd / cntSpd;
          }
        }
        const airMod = computePackAirBrakeModulation({
          featherDecelMps2: featherBrake,
          zipperEaseMps: spatialEase,
          speedMps: rider.speed,
          gradient: rider.currentGradient,
          powerWatts: Math.max(0, rider.power - (rider.trafficPushTaxWatts ?? 0)),
          isAttackingOrMovingUp: Boolean(
            rider.isMovingUp ||
              rider.targetRole === 'attack' ||
              (rider.surgeSlipTimerSec ?? 0) > 0
          ),
          totalMassKg: rider.weightKg + rider.bikeWeightKg,
          cdaBase: rider.cdaBase,
          draftReduction: rider.draftBenefit,
          posture: rider.posture,
          crr: roadCrr,
          leaderSpeedMps,
        });
        const rawPhysio = Number.isFinite(rider.physioPowerWatts) ? rider.physioPowerWatts! : rider.power;
        const effPhysio = airMod.airBrakeCdaMult > 1.0 ? Math.min(rawPhysio, airMod.propulsiveWatts) : rawPhysio;
        rider.wPrimeBal = updateWPrimeBalance({
          currentWPrime: rider.wPrimeBal,
          wPrimeMax: rider.wPrimeMax,
          criticalPower: rider.criticalPower,
          powerWatts: effPhysio,
          dtSeconds: simDt,
          glycogenPercent: 100,
          drainMultiplier: 1.0,
        }).newWPrime;
        rider.glycogenPercent = updateMetabolism({
          powerWatts: effPhysio,
          dtSeconds: simDt,
          currentGlycogenPercent: rider.glycogenPercent,
          weightKg: rider.weightKg,
          glycogenMultiplier: rider.glycogenMultiplier,
          drainMultiplier: 1.0,
        }).nextGlycogenPercent;

        const phys = stepPhysics({
          speedMps: rider.speed,
          powerWatts: airMod.propulsiveWatts,
          totalMassKg: rider.weightKg + rider.bikeWeightKg,
          gradient: rider.currentGradient,
          cdaBase: rider.cdaBase,
          draftReduction: rider.draftBenefit,
          posture: rider.posture,
          dtSeconds: simDt,
          crr: roadCrr,
          brakeDecelMps2: cornerBrake,
          softBrakeDecelMps2: airMod.softBrakeDecelMps2,
          accordionDragMultiplier: rider.accordionSurgeDragMultiplier,
          airBrakeCdaMultiplier: airMod.airBrakeCdaMult,
        });
        const roadCurvForArc = spline.sampleRoadCurvature(rider.distance);
        const laneForArc =
          typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0;
        rider.lastAccelMps2 = phys.acceleration;
        rider.speed = phys.nextSpeedMps;
        rider.distance +=
          phys.distanceTraveledMeters / computeLaneArcScale(roadCurvForArc, laneForArc);
      }

      apply3DSoftWheelLockAndBlocking(riders, simDt, {
        raceTension: 0.55,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, course).roadType),
        playerAutoBrakeFeathering: true,
      });

      positioning.update(
        riders,
        spline,
        simDt,
        routeFinishMeters,
        false,
        [],
        null,
        null,
        () => 2.05,
        0,
        course
      );

      for (const r of riders) {
        const spdKmh = r.speed * 3.6;
        if (tSec > 0.8) {
          if (spdKmh < minPackSpdKmh) minPackSpdKmh = spdKmh;
          if (r.isPlayer && spdKmh < minPlayerSpdKmh) minPlayerSpdKmh = spdKmh;
        }
        const hist = speedHist.get(r.id)!;
        hist.push(spdKmh);
        if (hist.length > 120) hist.shift();
        const absK = Math.abs(spline.sampleRacingLineData(r.distance, tmpLine).roadCurvature);
        if (absK < 0.01 && hist.length >= 10) {
          let peak = spdKmh;
          for (let h = 0; h < hist.length; h++) if (hist[h] > peak) peak = hist[h];
          const drop = peak - spdKmh;
          if (drop > maxDropKmh) maxDropKmh = drop;
          if (drop >= 8.0) {
            dropRiders.add(r.id);
            dropTicks++;
          }
        }
        const { localPackSpeedMps, clearAheadM } = computeLocalPackSpeedAndClearAhead(r, riders);
        const reqW = Math.max(r.targetPower || 0, r.desiredPowerWatts || 0);
        if (tSec > 1.0 && r.speed < 0.65 * localPackSpeedMps && reqW >= r.criticalPower && clearAheadM > 2.5) {
          quicksandRiders.add(r.id);
          quicksandTicks++;
        }
      }
    } finally {
      Math.random = origRandom;
    }
  }

  console.log(`=== 72-RIDER NARROW 7.4% CLIMB + ENGAGED PILOT (550W SURGE, 14s) | solver=${solver} ===`);
  console.log(
    `playerMinSpd=${minPlayerSpdKmh.toFixed(1)} km/h | packMinSpd=${minPackSpdKmh.toFixed(1)} km/h | dropRiders=${dropRiders.size} (${dropTicks} ticks, maxDrop=${maxDropKmh.toFixed(1)} km/h) | quicksandRiders=${quicksandRiders.size} (${quicksandTicks} ticks) | pilotBreak=${pilotBreak}`
  );
}

function runPackLabScans(riderCount: number, seeds: readonly number[], solver: PackSolverVersion) {
  const scenarios: PackLabSituationId[] = [
    'straight-flat',
    'road-narrowing',
    'tight-bend',
    'descent-hairpin',
  ];
  const tmpLine = createRacingLineSample3D();

  console.log(`\n=== PACK-LAB ${seeds.length}-SEED ACCORDION & SPEED-TRAP SCAN (${riderCount} riders, 28s) | solver=${solver} ===`);
  console.log(
    'Scenario         | DropRiders(|k|<0.01) | DropTicks | MaxDrop(km/h) | QuicksandRiders | QuicksandTicks | MinSpd(km/h)'
  );
  console.log(
    '-----------------+----------------------+-----------+---------------+-----------------+----------------+-------------'
  );

  for (const sit of scenarios) {
    let totalDropRiders = 0;
    let totalDropTicks = 0;
    let maxDropKmh = 0;
    let totalQuicksandRiders = 0;
    let totalQuicksandTicks = 0;
    let minSpeedKmh = 999;

    for (const seed of seeds) {
      const sim = new PackLabSimulation(
        sit,
        riderCount,
        seed,
        undefined,
        [],
        false,
        undefined,
        undefined,
        solver
      );
      const totalTicks = Math.round(28.0 / PACK_LAB_FIXED_DT);
      const speedHist = new Map<string, number[]>();
      for (const r of sim.riders) speedHist.set(r.id, []);
      const dropRiders = new Set<string>();
      const qsRiders = new Set<string>();

      for (let tick = 1; tick <= totalTicks; tick++) {
        sim.step(PACK_LAB_FIXED_DT);
        const tSec = sim.elapsedSec;

        for (let i = 0; i < sim.riders.length; i++) {
          const r = sim.riders[i];
          const spdKmh = r.speed * 3.6;
          if (tSec > 1.0 && spdKmh < minSpeedKmh) minSpeedKmh = spdKmh;
          const hist = speedHist.get(r.id)!;
          hist.push(spdKmh);
          if (hist.length > 120) hist.shift();

          const absK = Math.abs(sim.spline.sampleRacingLineData(r.distance, tmpLine).roadCurvature);
          if (absK < 0.01 && hist.length >= 10) {
            let peak = spdKmh;
            for (let h = 0; h < hist.length; h++) if (hist[h] > peak) peak = hist[h];
            const drop = peak - spdKmh;
            if (drop > maxDropKmh) maxDropKmh = drop;
            if (drop >= 8.0) {
              dropRiders.add(r.id);
              totalDropTicks++;
            }
          }

          const { localPackSpeedMps, clearAheadM } = computeLocalPackSpeedAndClearAhead(r, sim.riders);
          const reqW = Math.max(r.targetPower || 0, r.desiredPowerWatts || 0);
          if (tSec > 1.0 && r.speed < 0.65 * localPackSpeedMps && reqW >= r.criticalPower && clearAheadM > 2.5) {
            qsRiders.add(r.id);
            totalQuicksandTicks++;
          }
        }
      }

      totalDropRiders += dropRiders.size;
      totalQuicksandRiders += qsRiders.size;
    }

    console.log(
      `${sit.padEnd(16)} | ${String(totalDropRiders).padStart(20)} | ${String(totalDropTicks).padStart(9)} | ${maxDropKmh.toFixed(1).padStart(13)} | ${String(totalQuicksandRiders).padStart(15)} | ${String(totalQuicksandTicks).padStart(14)} | ${minSpeedKmh.toFixed(1).padStart(12)}`
    );
  }
}

const activeSolver = parseSolverArg(process.argv.slice(2));
runClimbPilotAudit(activeSolver);
runPackLabScans(64, [1, 2, 3, 4, 5], activeSolver);
