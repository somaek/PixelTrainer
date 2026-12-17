import test from 'node:test';
import assert from 'node:assert/strict';

import type { CourseRoute, PelotonGroup, RiderState } from './types.ts';
import {
  buildDefaultStageRaceTeamSelection,
  createCustomTeamPeloton,
} from './roster.ts';
import {
  applyStageJobsToPeloton,
} from './stageTactics.ts';
import {
  applyPreRaceSprintTrainSelectionToSquad,
  createSprintTrainCoordinatorState,
  updateSprintTrains,
} from './sprintTrain.ts';
import {
  evaluateGroupAttackPasses,
  stepAiPowerRamp,
  updateAiRiderDecisions,
  updateGroup1LeaderTracking,
} from './ai.ts';
import {
  apply3DSoftWheelLockAndBlocking,
  applyBlockedPowerGovernor,
  updateAllRidersDraft,
  updateGroupPacelines,
  updatePelotonAccordionTax,
  updatePelotonGroupChaseStates,
  updateTacticalLanes,
} from './drafting.ts';
import { CorneringPhysicsSolver } from './corneringPhysics.ts';
import { getCrrForRoadType, stepPhysics } from './physics.ts';
import { updateMetabolism, updateWPrimeBalance } from './physiology.ts';
import { stepGelAbsorption } from './nutrition.ts';
import { tryConsumeAiGel } from './ai.ts';
import { createInactiveNeutralPaceCar } from './paceCar.ts';
import {
  computeRacePhaseTension,
  findDistanceToNextChokeM,
} from './pelotonPositioningConfig.ts';
import {
  clusterGroupsWithHysteresis,
  createRaceTimingState,
  interpolateFinishTime,
  recordLeaderTimingMats,
  updateRidersLiveTimeGaps,
} from './raceTiming.ts';
import { createTeamTacticsContextState, stepTeamTacticsContext } from './teamTactics.ts';
import {
  CLASSIC_ROUTE,
  buildRouteFromSectors,
  getGradientAtDistance,
  getSectorAtDistance,
  setActiveRoute,
} from './track.ts';
import { CourseSpline3D } from './render3d/courseSpline3d.ts';
import { PackPositioning3D } from './render3d/packPositioning3d.ts';

function buildFlatSprint5KmRoute(): CourseRoute {
  return buildRouteFromSectors(
    'sprint-gridlock-soak-5k',
    'Sprint Gridlock Soak 5k',
    'Flat/lightly rolling 5 km bunch-sprint finale course',
    [
      {
        id: 's1',
        name: 'Opening Boulevard',
        startKm: 0,
        endKm: 2.0,
        description: 'Fast flat approach',
        avgGradient: 0.002,
        maxGradient: 0.008,
        roadType: 'tarmac',
      },
      {
        id: 's2',
        name: 'Rolling Straight',
        startKm: 2.0,
        endKm: 3.5,
        description: 'Slight downhill drag into 1.5 km',
        avgGradient: -0.002,
        maxGradient: 0.006,
        roadType: 'tarmac',
      },
      {
        id: 's3',
        name: 'Finishing Straight',
        startKm: 3.5,
        endKm: 5.0,
        description: 'Flat sprint finish avenue',
        avgGradient: 0.001,
        maxGradient: 0.005,
        roadType: 'tarmac',
      },
    ],
  );
}

test('Soak: 5 km flat bunch-sprint finale (50 riders, 3+ trains, AI-sim player mid-pack at 25th wheel)', () => {
  const route = buildFlatSprint5KmRoute();
  setActiveRoute(route);

  try {
    const finishMeters = route.totalDistanceKm * 1000;
    const spline = new CourseSpline3D(route);
    const pack3d = new PackPositioning3D();
    const corneringSolver = new CorneringPhysicsSolver();
    const sprintTrainState = createSprintTrainCoordinatorState(false);
    const teamTacticsState = createTeamTacticsContextState();
    const paceCar = createInactiveNeutralPaceCar();

    // Build 10 squads x 5 riders = 50 riders with top sprinters on each team
    const baseSelection = buildDefaultStageRaceTeamSelection('pro-jasper-philipsen', 'mens', 5);
    const peloton = createCustomTeamPeloton({
      ...baseSelection,
      teamCount: 10,
      opponentMode: 'grand-tour-top5',
    });
    assert.ok(
      peloton.length >= 45 && peloton.length <= 50,
      `Expected 45–50 riders, got ${peloton.length}`,
    );

    applyStageJobsToPeloton(peloton, {}, route);
    const userSquad = peloton.filter((r) => r.isUserTeam);
    const player = peloton.find((r) => r.isPlayer)!;
    assert.ok(player, 'Expected a human/AI-sim player rider in peloton');
    applyPreRaceSprintTrainSelectionToSquad(userSquad, player.id);

    // Ensure at least 3 competing sprint trains are eligible
    const protectedTeams = new Set(
      peloton.filter((r) => r.isProtectedSprinter).map((r) => r.team),
    );
    assert.ok(
      protectedTeams.size >= 3,
      `Expected >= 3 competing sprint-eligible teams, got ${protectedTeams.size}`,
    );

    // Order initial grid so non-player pack riders span wheels 1..50 in a tight bunch,
    // with the AI-sim player explicitly placed mid-pack at 25th wheel (index 24).
    const others = peloton.filter((r) => r.id !== player.id);
    others.sort((a, b) => (b.rating ?? 75) - (a.rating ?? 75) || a.bib - b.bib);
    const gridOrder: RiderState[] = [
      ...others.slice(0, 24),
      player,
      ...others.slice(24),
    ];

    const lanesM = [-1.8, -0.9, 0.0, 0.9, 1.8];
    const startFrontDistM = 110;
    const initialRankById = new Map<string, number>();

    gridOrder.forEach((r, idx) => {
      const row = Math.floor(idx / lanesM.length);
      const col = idx % lanesM.length;
      const laneM = idx === 24 ? 0.0 : lanesM[col];
      const startDist = startFrontDistM - row * 1.95 - col * 0.12;

      r.distance = startDist;
      r.dist3dM = startDist;
      r.lane3dM = laneM;
      r.laneOffset = laneM / 2.75;
      r.speed = 13.4;
      r.power = 310;
      r.targetPower = 310;
      r.desiredPowerWatts = 310;
      r.wPrimeBal = r.wPrimeMax;
      r.glycogenPercent = 88;
      r.isBonked = false;
      r.bonkTimer = 0;
      r.hasFinished = false;
      r.isBraking = false;
      r.brakeIntensity = 0;
      r.isCornerCoasting = false;
      r.attackCooldown = 0;
      r.lastAccelMps2 = 0;
      initialRankById.set(r.id, idx + 1);
    });

    // AI-sim player control mode ('tactical')
    player.controlMode = 'tactical';
    player.isTrainerControlled = false;
    player.stageJob = 'go-for-win';
    player.isProtectedSprinter = true;

    const dt = 0.05;
    const teamOrder = 'sit-in' as const;
    const timingState = createRaceTimingState(startFrontDistM, 0);
    let groups: PelotonGroup[] = clusterGroupsWithHysteresis(timingState, peloton, [], dt, null);
    let winnerFinishTime: number | null = null;
    let elapsedSeconds = 0;
    const activeTrainsObserved = new Set<string>();

    const sampleTrainLookaheadCurvature = (distM: number): number => {
      const c30 = spline.sampleRoadCurvature(distM + 30);
      const c40 = spline.sampleRoadCurvature(distM + 40);
      const c50 = spline.sampleRoadCurvature(distM + 50);
      let peak = c30;
      if (Math.abs(c40) > Math.abs(peak)) peak = c40;
      if (Math.abs(c50) > Math.abs(peak)) peak = c50;
      return peak;
    };

    // Final 3 km player telemetry
    let final3kTotalTicks = 0;
    let final3kTryingTicks = 0;
    let final3kZeroWattAllTicks = 0;
    let final3kZeroWattTryingTicks = 0;
    let final3kWattsSum = 0;
    let final3kMinWatts = Infinity;
    let final3kMaxWatts = 0;

    // Track W' & finish time snapshot for every rider
    const finishTimeById = new Map<string, number>();
    const finishWPrimePctById = new Map<string, number>();
    const finishBonkedById = new Map<string, boolean>();

    const maxTicks = 12000; // up to 600s simulated time
    for (let tick = 0; tick < maxTicks; tick++) {
      const tickStartTime = elapsedSeconds;
      const tickEndTime = elapsedSeconds + dt;
      let prevLeadDistance = 0;
      for (let i = 0; i < peloton.length; i++) {
        if (peloton[i].distance > prevLeadDistance) prevLeadDistance = peloton[i].distance;
      }

      updateAllRidersDraft(peloton, {
        use3D: true,
        dtSeconds: dt,
        crosswindSkew: 0,
      });

      groups = clusterGroupsWithHysteresis(
        timingState,
        peloton,
        groups,
        dt,
        winnerFinishTime,
      );
      updateGroup1LeaderTracking(peloton, groups, dt);
      updatePelotonGroupChaseStates(groups, peloton, elapsedSeconds, route.totalDistanceKm);

      const leadSector = getSectorAtDistance(
        groups[0]?.leadDistance ?? peloton[0].distance,
        route,
      );
      updateSprintTrains(
        sprintTrainState,
        peloton,
        groups,
        route,
        dt,
        elapsedSeconds,
        leadSector.roadType === 'cobbles' || leadSector.roadType === 'sterrato',
        sampleTrainLookaheadCurvature,
      );
      for (const teamName of Object.keys(sprintTrainState.activeTrains)) {
        activeTrainsObserved.add(teamName);
      }

      if (!player.hasFinished) {
        const activePlayerTrain = player.team
          ? sprintTrainState.activeTrains[player.team]
          : undefined;
        stepTeamTacticsContext({
          state: teamTacticsState,
          player,
          allRiders: peloton,
          groups,
          route,
          dtSeconds: dt,
          isMountainTrainPulling: Boolean(
            activePlayerTrain &&
              activePlayerTrain.trainMode === 'mountain' &&
              activePlayerTrain.phase === 'PULLING',
          ),
        });
      }

      updateGroupPacelines(
        groups,
        peloton,
        dt,
        teamOrder,
        30,
        false,
        false,
        0,
        sprintTrainState,
        sampleTrainLookaheadCurvature,
        teamTacticsState,
      );
      updateTacticalLanes(peloton, groups);
      evaluateGroupAttackPasses(peloton, groups, dt, route.totalDistanceKm);

      const prevDistances: Record<string, number> = {};
      for (let i = 0; i < peloton.length; i++) {
        const r = peloton[i];
        prevDistances[r.id] = r.distance;
        r.currentGradient = getGradientAtDistance(r.distance, route);
      }

      corneringSolver.evaluateRiders({
        riders: peloton,
        spline,
        getRoadTypeAtDistance: (dM) => getSectorAtDistance(dM, route).roadType,
        isWetRoad: false,
        focusDistM: player.distance,
      });
      updatePelotonAccordionTax(peloton, dt);

      for (let i = 0; i < peloton.length; i++) {
        const rider = peloton[i];
        if (rider.hasFinished) {
          rider.sprintElapsedSeconds = 0;
          rider.isMovingUp = false;
          rider.posture = 'hoods';
          rider.targetRole = 'recover';
          rider.targetPower = rider.speed > 10.5 ? 0 : 85;
          const finishRamp = (rider.targetPower - rider.power) * Math.min(1.0, 3.5 * dt);
          rider.power =
            rider.targetPower === 0 && rider.power < 4
              ? 0
              : Math.max(0, rider.power + finishRamp);
        } else {
          rider.isTrainerControlled = false;
          rider.isMovingUp = false;
          const distToGoAi = Math.max(0, finishMeters - rider.distance);
          if (distToGoAi <= 1200 && rider.targetRole === 'attack') {
            rider.sprintElapsedSeconds = (rider.sprintElapsedSeconds ?? 0) + dt;
          } else {
            rider.sprintElapsedSeconds = 0;
          }
          const aiDecision = updateAiRiderDecisions(
            rider,
            peloton,
            groups,
            dt,
            teamOrder,
            route.banners,
            paceCar,
            1.0,
            false,
            sprintTrainState,
            teamTacticsState,
          );
          rider.targetPower = aiDecision.targetPower;
          rider.posture = aiDecision.posture;
          rider.targetRole = aiDecision.role;

          rider.power = stepAiPowerRamp({
            currentPowerWatts: rider.power,
            targetPowerWatts: rider.targetPower,
            dtSeconds: dt,
            criticalPowerWatts: rider.criticalPower,
            maxSprintPowerWatts: rider.maxSprintPower,
            targetRole: rider.targetRole,
            posture: rider.posture,
            isSprinting:
              (rider.sprintElapsedSeconds ?? 0) > 0 || Boolean(rider.contestingBannerId),
            isBonked: rider.isBonked,
          });
        }

        if (rider.isCornerCoasting && !rider.hasFinished) {
          rider.targetPower = 0;
          rider.power = 0;
        } else if (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.15 && !rider.hasFinished) {
          rider.targetPower = 0;
          rider.power = 0;
        }
        rider.desiredPowerWatts = rider.targetPower;
      }

      applyBlockedPowerGovernor(peloton, {
        dtSeconds: dt,
        teamOrder,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, route).roadType),
      });

      // Record AI-sim player final 3 km metrics right after governor (actual applied power)
      const playerDistToGo = Math.max(0, finishMeters - player.distance);
      if (!player.hasFinished && playerDistToGo <= 3000) {
        final3kTotalTicks++;
        final3kWattsSum += player.power;
        if (player.power < final3kMinWatts) final3kMinWatts = player.power;
        if (player.power > final3kMaxWatts) final3kMaxWatts = player.power;
        if (player.power <= 10) final3kZeroWattAllTicks++;

        const desiredW = player.desiredPowerWatts ?? player.targetPower ?? 0;
        const isTryingSprintOrMoveUp =
          desiredW >= player.criticalPower * 0.95 ||
          Boolean(player.isMovingUp) ||
          player.targetRole === 'attack' ||
          player.targetRole === 'pull' ||
          player.sprintTrainStatus === 'FORMING_TRAIN' ||
          player.sprintTrainStatus === 'IN_TRAIN' ||
          player.sprintTrainStatus === 'WHEEL_SURFING' ||
          player.sprintTrainStatus === 'LAUNCHING' ||
          (player.sprintElapsedSeconds ?? 0) > 0;
        if (isTryingSprintOrMoveUp) {
          final3kTryingTicks++;
          if (player.power <= 10) {
            final3kZeroWattTryingTicks++;
          }
        }
      }

      // Step physiology & mechanical physics
      for (let i = 0; i < peloton.length; i++) {
        const rider = peloton[i];
        const sector = getSectorAtDistance(rider.distance, route);
        const effectivePhysioWatts =
          typeof rider.physioPowerWatts === 'number' && Number.isFinite(rider.physioPowerWatts)
            ? rider.physioPowerWatts
            : rider.power;

        if (rider.isBonked) {
          rider.bonkTimer -= dt;
          rider.power = Math.min(rider.power, rider.criticalPower * 0.65);
          if (rider.bonkTimer <= 0 && rider.wPrimeBal > rider.wPrimeMax * 0.25) {
            rider.isBonked = false;
          }
        }

        if (!rider.hasFinished) {
          const wResult = updateWPrimeBalance({
            currentWPrime: rider.wPrimeBal,
            wPrimeMax: rider.wPrimeMax,
            criticalPower: rider.criticalPower,
            powerWatts: rider.isBonked
              ? Math.min(effectivePhysioWatts, rider.power)
              : effectivePhysioWatts,
            dtSeconds: dt,
            glycogenPercent: rider.glycogenPercent,
            drainMultiplier: 1.0,
          });
          rider.wPrimeBal = wResult.newWPrime;
          if (wResult.isDepleted && !rider.isBonked) {
            rider.isBonked = true;
            rider.bonkTimer = 20.0;
          }

          const metab = updateMetabolism({
            powerWatts: rider.isBonked
              ? Math.min(effectivePhysioWatts, rider.power)
              : effectivePhysioWatts,
            dtSeconds: dt,
            currentGlycogenPercent: rider.glycogenPercent,
            weightKg: rider.weightKg,
            glycogenMultiplier: rider.glycogenMultiplier,
            drainMultiplier: 1.0,
          });
          rider.glycogenPercent = metab.nextGlycogenPercent;
          stepGelAbsorption(rider, dt);
          if (rider.gelCooldown > 0) rider.gelCooldown = Math.max(0, rider.gelCooldown - dt);
          tryConsumeAiGel(rider, Math.max(0, finishMeters - rider.distance), {
            upcomingClimbGradient: getGradientAtDistance(
              Math.min(finishMeters, rider.distance + 1200),
              route,
            ),
          });
        }

        const roadCrr = getCrrForRoadType(sector.roadType);
        const cornerBrakeDecel = corneringSolver.getBrakeDecelAt(i);
        const effectivePropulsiveWatts = Math.max(
          0,
          rider.power - (rider.trafficPushTaxWatts ?? 0),
        );
        const physStep = stepPhysics({
          speedMps: rider.speed,
          powerWatts: effectivePropulsiveWatts,
          totalMassKg: rider.weightKg + rider.bikeWeightKg,
          gradient: rider.currentGradient,
          cdaBase: rider.cdaBase,
          draftReduction: rider.draftBenefit,
          posture: rider.posture,
          dtSeconds: dt,
          crr: roadCrr,
          brakeDecelMps2: cornerBrakeDecel,
          accordionDragMultiplier: rider.accordionSurgeDragMultiplier,
        });

        rider.lastAccelMps2 = physStep.acceleration;
        rider.speed = physStep.nextSpeedMps;
        rider.distance += physStep.distanceTraveledMeters;
        rider.laneOffset += ((rider.pacelineLaneTarget ?? 0) - rider.laneOffset) * Math.min(1, 3.5 * dt);
      }

      const liveTension = computeRacePhaseTension({
        distanceM: player.distance,
        courseLengthM: finishMeters,
        avgSpeedMps: player.speed,
        isNeutralized: false,
        distanceToChokeM: findDistanceToNextChokeM(route, player.distance),
        currentGradient: player.currentGradient,
      });
      apply3DSoftWheelLockAndBlocking(peloton, dt, { raceTension: liveTension });

      pack3d.update(
        peloton,
        spline,
        dt,
        finishMeters,
        false,
        undefined,
        player.id,
        undefined,
        undefined,
        0,
        route,
      );

      let currLeadDistance = prevLeadDistance;
      for (let i = 0; i < peloton.length; i++) {
        if (peloton[i].distance > currLeadDistance) currLeadDistance = peloton[i].distance;
      }
      recordLeaderTimingMats(timingState, prevLeadDistance, currLeadDistance, tickStartTime, tickEndTime);
      updateRidersLiveTimeGaps(timingState, peloton, winnerFinishTime);

      for (let i = 0; i < peloton.length; i++) {
        const rider = peloton[i];
        if (!rider.hasFinished && rider.distance >= finishMeters) {
          const prevDist = prevDistances[rider.id] ?? rider.distance;
          const exactFinish = interpolateFinishTime(
            prevDist,
            rider.distance,
            finishMeters,
            tickStartTime,
            tickEndTime,
          );
          rider.hasFinished = true;
          finishTimeById.set(rider.id, exactFinish);
          if (winnerFinishTime === null || exactFinish < winnerFinishTime) {
            winnerFinishTime = exactFinish;
          }
          finishWPrimePctById.set(
            rider.id,
            rider.wPrimeMax > 0 ? (rider.wPrimeBal / rider.wPrimeMax) * 100 : 0,
          );
          finishBonkedById.set(rider.id, rider.isBonked || rider.wPrimeBal <= 1);
        }
      }

      elapsedSeconds = tickEndTime;
      if (peloton.every((r) => r.hasFinished)) break;
    }

    // Snapshot any stragglers if soak cap reached early
    for (const r of peloton) {
      if (!finishWPrimePctById.has(r.id)) {
        finishWPrimePctById.set(r.id, r.wPrimeMax > 0 ? (r.wPrimeBal / r.wPrimeMax) * 100 : 0);
        finishBonkedById.set(r.id, r.isBonked || r.wPrimeBal <= 1);
      }
    }

    const finishers = [...peloton].sort((a, b) => {
      const ta = finishTimeById.get(a.id) ?? Infinity;
      const tb = finishTimeById.get(b.id) ?? Infinity;
      if (ta !== tb) return ta - tb;
      return b.distance - a.distance;
    });

    const t1 = finishTimeById.get(finishers[0]?.id ?? '') ?? elapsedSeconds;
    const t10 = finishTimeById.get(finishers[9]?.id ?? '') ?? elapsedSeconds;
    const t20 = finishTimeById.get(finishers[19]?.id ?? '') ?? elapsedSeconds;
    const gapTo10th = t10 - t1;
    const gapTo20th = t20 - t1;

    const playerFinishRank = finishers.findIndex((r) => r.id === player.id) + 1;
    const playerGapSec = (finishTimeById.get(player.id) ?? elapsedSeconds) - t1;
    const playerZeroWattTryingRatio =
      final3kTryingTicks > 0 ? final3kZeroWattTryingTicks / final3kTryingTicks : 0;
    const playerZeroWattAllRatio =
      final3kTotalTicks > 0 ? final3kZeroWattAllTicks / final3kTotalTicks : 0;
    const playerAvgWatts = final3kTotalTicks > 0 ? final3kWattsSum / final3kTotalTicks : 0;

    // Mid-pack AI riders (initial ranks 15..38 excluding player)
    const midPackAi = peloton.filter((r) => {
      if (r.isPlayer) return false;
      const initRank = initialRankById.get(r.id) ?? 99;
      return initRank >= 15 && initRank <= 38;
    });
    const nonSprinterMidPackAi = midPackAi.filter(
      (r) => !r.isProtectedSprinter && !(r.phenotype || '').toLowerCase().includes('sprinter'),
    );

    const midPackAvgWPrimePct =
      midPackAi.length > 0
        ? midPackAi.reduce((s, r) => s + (finishWPrimePctById.get(r.id) ?? 0), 0) / midPackAi.length
        : 0;
    const midPackBonkedCount = midPackAi.filter((r) => finishBonkedById.get(r.id)).length;

    const nonSprinterMidAvgWPrimePct =
      nonSprinterMidPackAi.length > 0
        ? nonSprinterMidPackAi.reduce((s, r) => s + (finishWPrimePctById.get(r.id) ?? 0), 0) /
          nonSprinterMidPackAi.length
        : 0;
    const nonSprinterMidBonkedCount = nonSprinterMidPackAi.filter((r) =>
      finishBonkedById.get(r.id),
    ).length;

    const finishedCount = peloton.filter((r) => r.hasFinished).length;

    console.log('\n=== SPRINT GRIDLOCK 5KM SOAK METRICS ===');
    console.log(
      `Field: ${peloton.length} riders | Finished: ${finishedCount}/${peloton.length} | Active sprint trains: ${activeTrainsObserved.size} (${Array.from(activeTrainsObserved).join(', ')})`,
    );
    console.log(
      `1. Finish Spread: 1st=${t1.toFixed(2)}s (${finishers[0]?.name}) | 10th=+${gapTo10th.toFixed(2)}s | 20th=+${gapTo20th.toFixed(2)}s [target gapTo20th <= 4.00s: ${gapTo20th <= 4.0 ? 'PASS' : 'BASELINE_GAP'}]`,
    );
    console.log(
      `2. AI-Sim Player (start #25 -> finish #${playerFinishRank}, +${playerGapSec.toFixed(2)}s): final-3km trying <=10W ticks=${final3kZeroWattTryingTicks}/${final3kTryingTicks} (${(playerZeroWattTryingRatio * 100).toFixed(2)}%) [target < 5.00%: ${playerZeroWattTryingRatio < 0.05 ? 'PASS' : 'BASELINE_GAP'}] | all final-3km <=10W ticks=${final3kZeroWattAllTicks}/${final3kTotalTicks} (${(playerZeroWattAllRatio * 100).toFixed(2)}%) | power min=${Math.round(final3kMinWatts === Infinity ? 0 : final3kMinWatts)}W avg=${Math.round(playerAvgWatts)}W max=${Math.round(final3kMaxWatts)}W`,
    );
    console.log(
      `3. Mid-Pack AI W' Health (init #15..38): all mid-pack (n=${midPackAi.length}) avgW'=${midPackAvgWPrimePct.toFixed(1)}% bonked=${midPackBonkedCount} | non-sprinter mid-pack (n=${nonSprinterMidPackAi.length}) avgW'=${nonSprinterMidAvgWPrimePct.toFixed(1)}% bonked=${nonSprinterMidBonkedCount}`,
    );
    console.log(
      `Top 10 Finishers: ${finishers
        .slice(0, 10)
        .map((r, i) => `#${i + 1} ${r.name} (+${((finishTimeById.get(r.id) ?? elapsedSeconds) - t1).toFixed(2)}s)`)
        .join(', ')}`,
    );

    // Core soak integrity assertions
    assert.equal(finishedCount, peloton.length, 'All riders must cross the 5 km finish line');
    assert.ok(
      activeTrainsObserved.size >= 3,
      `Expected >= 3 competing sprint trains to trigger during finale, got ${activeTrainsObserved.size}`,
    );
    assert.ok(
      final3kTotalTicks > 0 && final3kTryingTicks > 0,
      `Expected AI-sim player to record final-3km sprint/move-up ticks (total=${final3kTotalTicks}, trying=${final3kTryingTicks})`,
    );
    assert.ok(
      t1 > 220 && t1 < 420,
      `Expected realistic 5 km sprint finish time (220s..420s), got ${t1.toFixed(2)}s`,
    );
    assert.ok(
      playerAvgWatts >= 200,
      `Expected AI-sim player to put out meaningful power in final 3 km, got ${playerAvgWatts.toFixed(1)}W`,
    );
  } finally {
    setActiveRoute(CLASSIC_ROUTE);
  }
});
