/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, PelotonGroup, RiderState } from '../game/types.ts';
import { setActiveRoute, getSectorAtDistance, getGradientAtDistance } from '../game/track.ts';
import { stepPhysics, getCrrForRoadType } from '../game/physics.ts';
import { updateWPrimeBalance, updateMetabolism } from '../game/physiology.ts';
import {
  updateAllRidersDraft,
  updatePelotonGroupChaseStates,
  updatePelotonAccordionTax,
  applyBlockedPowerGovernor,
} from '../game/drafting.ts';
import {
  updateAiRiderDecisions,
  stepAiPowerRamp,
  updateGroup1LeaderTracking,
} from '../game/ai.ts';
import { CorneringPhysicsSolver } from '../game/corneringPhysics.ts';
import {
  createRaceTimingState,
  clusterGroupsWithHysteresis,
  type RaceTimingState,
} from '../game/raceTiming.ts';
import { CourseSpline3D } from '../game/render3d/courseSpline3d.ts';
import {
  buildSyntheticCourse,
  createScenarioRiders,
  createSeededRng,
  type PackLabSituationId,
  type SeededRng,
} from './scenarios.ts';

export const PACK_LAB_FIXED_DT = 1 / 60;
const SNAPSHOT_INTERVAL_SEC = 1.0;
const MAX_SNAPSHOTS = 120;

interface SimSnapshot {
  elapsedSec: number;
  tickCount: number;
  rngState: number;
  riders: RiderState[];
  groups: PelotonGroup[];
  timingState: RaceTimingState;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export class PackLabSimulation {
  public situation: PackLabSituationId;
  public seed: number;
  public riderCount: number;

  public course: CourseRoute;
  public spline: CourseSpline3D;
  public riders: RiderState[] = [];
  public groups: PelotonGroup[] = [];
  public featuredRiderId: string | null = null;
  public elapsedSec = 0;
  public tickCount = 0;

  private rng: SeededRng;
  private timingState: RaceTimingState;
  private readonly corneringSolver = new CorneringPhysicsSolver();
  private snapshots: SimSnapshot[] = [];
  private nextSnapshotSec = 0;

  constructor(situation: PackLabSituationId, riderCount: number, seed: number) {
    this.situation = situation;
    this.riderCount = riderCount;
    this.seed = seed;
    this.rng = createSeededRng(seed);
    this.course = buildSyntheticCourse(situation);
    setActiveRoute(this.course);
    this.spline = new CourseSpline3D(this.course, {
      stepMeters: 2.0,
      leadInMeters: 40,
      leadOutMeters: 80,
    });
    this.timingState = createRaceTimingState(0, 0);
    this.reset(situation, riderCount, seed);
  }

  public reset(
    situation: PackLabSituationId = this.situation,
    riderCount: number = this.riderCount,
    seed: number = this.seed
  ): void {
    const courseChanged = situation !== this.situation;
    this.situation = situation;
    this.riderCount = Math.max(4, Math.min(80, Math.round(riderCount)));
    this.seed = Math.floor(Number.isFinite(seed) ? seed : 1);

    if (courseChanged) {
      this.course = buildSyntheticCourse(this.situation);
      this.spline = new CourseSpline3D(this.course, {
        stepMeters: 2.0,
        leadInMeters: 40,
        leadOutMeters: 80,
      });
    }
    setActiveRoute(this.course);

    this.rng = createSeededRng(this.seed);
    const spawned = createScenarioRiders(
      this.situation,
      this.riderCount,
      this.seed,
      this.course,
      this.spline
    );
    this.riders = spawned.riders;
    this.featuredRiderId = spawned.featuredRiderId;
    this.elapsedSec = 0;
    this.tickCount = 0;

    const leadDist = this.riders.reduce((m, r) => (r.distance > m ? r.distance : m), 0);
    this.timingState = createRaceTimingState(leadDist, 0);
    this.groups = [];
    this.snapshots = [];
    this.nextSnapshotSec = 0;

    updateAllRidersDraft(this.riders, { instant: true, crosswindSkew: 0 });
    this.groups = clusterGroupsWithHysteresis(this.timingState, this.riders, [], 0, null);
    this.captureSnapshot();
    this.nextSnapshotSec = SNAPSHOT_INTERVAL_SEC;
  }

  private captureSnapshot(): void {
    const snap: SimSnapshot = {
      elapsedSec: this.elapsedSec,
      tickCount: this.tickCount,
      rngState: this.rng.getState(),
      riders: deepClone(this.riders),
      groups: deepClone(this.groups),
      timingState: deepClone(this.timingState),
    };
    this.snapshots.push(snap);
    if (this.snapshots.length > MAX_SNAPSHOTS) {
      this.snapshots.shift();
    }
  }

  public step(dt: number = PACK_LAB_FIXED_DT): void {
    const simDt = Math.max(1 / 240, Math.min(0.05, dt));
    const riders = this.riders;
    if (riders.length === 0) return;

    setActiveRoute(this.course);
    const routeFinishMeters = this.course.totalDistanceKm * 1000;

    const origRandom = Math.random;
    Math.random = () => this.rng.next();
    try {
      this.elapsedSec += simDt;
      this.tickCount += 1;

      updateAllRidersDraft(riders, { dtSeconds: simDt, crosswindSkew: 0 });
      this.groups = clusterGroupsWithHysteresis(
        this.timingState,
        riders,
        this.groups,
        simDt,
        null
      );
      updateGroup1LeaderTracking(riders, this.groups, simDt);
      updatePelotonGroupChaseStates(
        this.groups,
        riders,
        this.elapsedSec,
        this.course.totalDistanceKm
      );

      const packCenterDist = this.getPackCenterDistanceM();
      this.corneringSolver.evaluateRiders({
        riders,
        spline: this.spline,
        getRoadTypeAtDistance: (dM) => getSectorAtDistance(dM, this.course).roadType,
        isWetRoad: false,
        focusDistM: packCenterDist,
        lowQuality: false,
      });

      updatePelotonAccordionTax(riders, simDt);

      for (let i = 0; i < riders.length; i++) {
        const rider = riders[i];
        const sector = getSectorAtDistance(rider.distance, this.course);
        rider.currentGradient = getGradientAtDistance(rider.distance, this.course);
        rider.currentCrr = getCrrForRoadType(sector.roadType);

        if (rider.hasFinished) {
          rider.targetPower = 0;
          rider.power = Math.max(0, rider.power - 400 * simDt);
          rider.targetRole = 'recover';
          rider.posture = 'hoods';
          continue;
        }

        const distToGo = Math.max(0, routeFinishMeters - rider.distance);
        if (distToGo <= 1200 && rider.targetRole === 'attack') {
          rider.sprintElapsedSeconds = (rider.sprintElapsedSeconds ?? 0) + simDt;
        } else {
          rider.sprintElapsedSeconds = 0;
        }

        if (
          this.situation === 'boxed-in-sprint' &&
          this.featuredRiderId === rider.id &&
          this.elapsedSec < 18.0 &&
          rider.wPrimeBal > rider.wPrimeMax * 0.12
        ) {
          rider.targetRole = 'attack';
          rider.posture = 'standing';
          rider.isMovingUp = true;
          rider.sprintElapsedSeconds = (rider.sprintElapsedSeconds ?? 0) + simDt;
          rider.targetPower = Math.round(Math.min(rider.maxSprintPower, rider.criticalPower * 2.15));
        } else {
          const aiDecision = updateAiRiderDecisions(
            rider,
            riders,
            this.groups,
            simDt,
            undefined,
            undefined,
            undefined,
            1.0
          );
          rider.targetPower = aiDecision.targetPower;
          rider.posture = aiDecision.posture;
          rider.targetRole = aiDecision.role;
        }

        rider.power = stepAiPowerRamp({
          currentPowerWatts: rider.power,
          targetPowerWatts: rider.targetPower,
          dtSeconds: simDt,
          criticalPowerWatts: rider.criticalPower,
          maxSprintPowerWatts: rider.maxSprintPower,
          targetRole: rider.targetRole,
          posture: rider.posture,
          isSprinting: (rider.sprintElapsedSeconds ?? 0) > 0,
          isBonked: rider.isBonked,
          isCornerExit: (rider.cornerExitBoostTimerSec ?? 0) > 0,
        });

        rider.desiredPowerWatts = rider.targetPower;

        if (rider.isCornerCoasting) {
          rider.targetPower = 0;
          rider.power = 0;
          rider.desiredPowerWatts = 0;
          rider.cornerExitBoostTimerSec = 1.6;
        } else {
          if (rider.cornerExitBoostTimerSec && rider.cornerExitBoostTimerSec > 0) {
            rider.cornerExitBoostTimerSec = Math.max(0, rider.cornerExitBoostTimerSec - simDt);
          }
          if (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.15) {
            rider.targetPower = 0;
            rider.power = 0;
            rider.desiredPowerWatts = 0;
          }
        }
      }

      applyBlockedPowerGovernor(riders, {
        dtSeconds: simDt,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, this.course).roadType),
      });

      for (let i = 0; i < riders.length; i++) {
        const rider = riders[i];
        const sector = getSectorAtDistance(rider.distance, this.course);
        const effPhysioWatts =
          typeof rider.physioPowerWatts === 'number' && Number.isFinite(rider.physioPowerWatts)
            ? rider.physioPowerWatts
            : rider.power;

        if (!rider.hasFinished) {
          const wRes = updateWPrimeBalance({
            currentWPrime: rider.wPrimeBal,
            wPrimeMax: rider.wPrimeMax,
            criticalPower: rider.criticalPower,
            powerWatts: effPhysioWatts,
            dtSeconds: simDt,
            glycogenPercent: rider.glycogenPercent,
            drainMultiplier: 1.0,
          });
          rider.wPrimeBal = wRes.newWPrime;

          const metab = updateMetabolism({
            powerWatts: effPhysioWatts,
            dtSeconds: simDt,
            currentGlycogenPercent: rider.glycogenPercent,
            weightKg: rider.weightKg,
            glycogenMultiplier: rider.glycogenMultiplier,
            drainMultiplier: 1.0,
          });
          rider.glycogenPercent = metab.nextGlycogenPercent;
        }

        const cornerBrakeDecel = this.corneringSolver.getBrakeDecelAt(i);
        const featherBrakeDecel = rider.packFeatherBrakeDecelMps2 ?? 0;
        const effectiveBrakeDecel = Math.max(cornerBrakeDecel, featherBrakeDecel);
        const effectivePropulsiveWatts = Math.max(0, rider.power - (rider.trafficPushTaxWatts ?? 0));

        const phys = stepPhysics({
          speedMps: rider.speed,
          powerWatts: effectivePropulsiveWatts,
          totalMassKg: rider.weightKg + rider.bikeWeightKg,
          gradient: rider.currentGradient,
          cdaBase: rider.cdaBase,
          draftReduction: rider.draftBenefit,
          posture: rider.posture,
          dtSeconds: simDt,
          crr: getCrrForRoadType(sector.roadType),
          brakeDecelMps2: effectiveBrakeDecel,
          accordionDragMultiplier: rider.accordionSurgeDragMultiplier,
        });

        rider.lastAccelMps2 = phys.acceleration;
        rider.speed = phys.nextSpeedMps;
        rider.distance += phys.distanceTraveledMeters;
        if (typeof rider.dist3dM === 'number' && Number.isFinite(rider.dist3dM)) {
          rider.dist3dM += phys.distanceTraveledMeters;
        } else {
          rider.dist3dM = rider.distance;
        }

        if (rider.distance >= routeFinishMeters && !rider.hasFinished) {
          rider.hasFinished = true;
          rider.finishTime = this.elapsedSec;
        }

        if (rider.isCornerCoasting || (rider.brakeIntensity ?? 0) > 0.15) {
          rider.cadence = 0;
        } else {
          rider.cadence = Math.min(120, Math.max(68, (rider.speed / 10.0) * 86));
          rider.pedalAngle = (rider.pedalAngle + (rider.cadence / 60) * Math.PI * 2 * simDt) % (Math.PI * 2);
        }
      }

      if (this.elapsedSec >= this.nextSnapshotSec) {
        this.captureSnapshot();
        this.nextSnapshotSec = Math.floor(this.elapsedSec / SNAPSHOT_INTERVAL_SEC + 1) * SNAPSHOT_INTERVAL_SEC;
      }
    } finally {
      Math.random = origRandom;
    }
  }

  public rewindSeconds(seconds: number = 5): boolean {
    const targetTime = Math.max(0, this.elapsedSec - seconds);
    if (this.snapshots.length === 0) {
      this.reset();
      return true;
    }

    let chosenIdx = 0;
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      if (this.snapshots[i].elapsedSec <= targetTime + 1e-4) {
        chosenIdx = i;
        break;
      }
    }

    const snap = this.snapshots[chosenIdx];
    this.riders = deepClone(snap.riders);
    this.groups = deepClone(snap.groups);
    this.timingState = deepClone(snap.timingState);
    this.elapsedSec = snap.elapsedSec;
    this.tickCount = snap.tickCount;
    this.rng.setState(snap.rngState);

    this.snapshots = this.snapshots.slice(0, chosenIdx + 1);
    this.nextSnapshotSec = Math.floor(this.elapsedSec / SNAPSHOT_INTERVAL_SEC + 1) * SNAPSHOT_INTERVAL_SEC;

    const remainingTicks = Math.max(0, Math.round((targetTime - this.elapsedSec) / PACK_LAB_FIXED_DT));
    for (let t = 0; t < remainingTicks; t++) {
      this.step(PACK_LAB_FIXED_DT);
    }
    return true;
  }

  public getPackCenterDistanceM(): number {
    const n = this.riders.length;
    if (n === 0) return 0;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const r = this.riders[i];
      sum += Number.isFinite(r.dist3dM) ? r.dist3dM! : r.distance;
    }
    return sum / n;
  }

  public getFrontDistanceM(): number {
    let maxD = 0;
    for (let i = 0; i < this.riders.length; i++) {
      const r = this.riders[i];
      const d = Number.isFinite(r.dist3dM) ? r.dist3dM! : r.distance;
      if (d > maxD) maxD = d;
    }
    return maxD;
  }

  public getAverageSpeedKmh(): number {
    if (this.riders.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.riders.length; i++) {
      sum += this.riders[i].speed;
    }
    return (sum / this.riders.length) * 3.6;
  }
}
