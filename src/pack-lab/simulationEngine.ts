/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, PelotonGroup, RiderState } from '../game/types.ts';
import { setActiveRoute, getSectorAtDistance, getGradientAtDistance } from '../game/track.ts';
import { stepPhysics, getCrrForRoadType, computePackAirBrakeModulation, computeLaneArcScale } from '../game/physics.ts';
import { updateWPrimeBalance, updateMetabolism } from '../game/physiology.ts';
import {
  updateAllRidersDraft,
  updatePelotonGroupChaseStates,
  updatePelotonAccordionTax,
  applyBlockedPowerGovernor,
  apply3DSoftWheelLockAndBlocking,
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
  createPackPositioning,
  type IPackPositioning,
  type PackSolverVersion,
} from '../game/render3d/packPositioningTypes.ts';
import {
  createRoadProfileSample3D,
  sampleRoadProfileAtDistance,
} from '../game/render3d/roadMeshBuilder.ts';
import {
  DEFAULT_PACK_TUNING,
  PACK_TUNING,
  hasPackTuningOverrides,
  withPackTuningOverride,
  type PackTuningConfig,
} from '../game/packTuningConfig.ts';
import {
  setPlayerLaneSideExplicit,
  stepPlayerLaneSideTimer,
} from '../game/playerLaneSide.ts';
import {
  DEFAULT_PACK_LAB_ROAD_CONFIG,
  HumanPowerJitterFilter,
  buildSyntheticCourse,
  createScenarioRiders,
  createSeededRng,
  isTrainerFeelSituation,
  type HumanPowerJitterState,
  type PackLabRoadConfig,
  type PackLabSituationId,
  type PlacedRiderOverride,
  type SeededRng,
} from './scenarios.ts';

export const PACK_LAB_FIXED_DT = 1 / 60;
const SNAPSHOT_INTERVAL_SEC = 1.0;
const MAX_SNAPSHOTS = 120;

export type PackLabGhostMode = 'none' | 'baseline';

export interface RiderEventCallout {
  text: string;
  color: string;
  expiresAtSec: number;
}

interface RiderPrevFlags {
  isBraking: boolean;
  isBlocked: boolean;
  isSurgeSlip: boolean;
  isWheelLocked: boolean;
  isAttacking: boolean;
  isYielding: boolean;
}

interface SimSnapshot {
  elapsedSec: number;
  tickCount: number;
  rngState: number;
  jitterState: HumanPowerJitterState;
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

function roadConfigKey(cfg: PackLabRoadConfig): string {
  return `${cfg.bendRadiusScale.toFixed(3)}|${cfg.surface}|${cfg.isWet ? 1 : 0}`;
}

export class PackLabSimulation {
  public situation: PackLabSituationId;
  public seed: number;
  public riderCount: number;
  public roadConfig: PackLabRoadConfig;
  public placedOverrides: PlacedRiderOverride[];

  public course: CourseRoute;
  public spline: CourseSpline3D;
  public riders: RiderState[] = [];
  public groups: PelotonGroup[] = [];
  public featuredRiderId: string | null = null;
  public elapsedSec = 0;
  public tickCount = 0;

  /** Parallel shadow baseline simulation (runs under DEFAULT_PACK_TUNING when Ghost mode = 'baseline') */
  public ghostRiders: RiderState[] | null = null;
  public readonly solver: PackSolverVersion;
  public readonly positioning: IPackPositioning;
  private readonly tuningOverride: Partial<PackTuningConfig> | null;
  private ghostSim: PackLabSimulation | null = null;
  private ghostMode: PackLabGhostMode = 'none';
  private readonly isShadowGhost: boolean;
  private readonly tmpProfile = createRoadProfileSample3D();

  /** Per-rider transient "What happened" event callouts */
  private readonly eventCallouts = new Map<string, RiderEventCallout>();
  private readonly prevRiderFlags = new Map<string, RiderPrevFlags>();
  private prevLatSign = new Int8Array(96);
  public touchingFrames = 0;
  public totalLatReversals = 0;

  private rng: SeededRng;
  private humanJitter: HumanPowerJitterFilter;
  private timingState: RaceTimingState;
  private readonly corneringSolver = new CorneringPhysicsSolver();
  private snapshots: SimSnapshot[] = [];
  private nextSnapshotSec = 0;
  private lastCourseKey = '';

  constructor(
    situation: PackLabSituationId,
    riderCount: number,
    seed: number,
    roadConfig: PackLabRoadConfig = DEFAULT_PACK_LAB_ROAD_CONFIG,
    placedOverrides: readonly PlacedRiderOverride[] = [],
    isShadowGhost = false,
    sharedCourse?: { course: CourseRoute; spline: CourseSpline3D },
    tuningOverride?: Partial<PackTuningConfig>,
    solver: PackSolverVersion = 'v2'
  ) {
    this.situation = situation;
    this.riderCount = riderCount;
    this.seed = seed;
    this.roadConfig = { ...roadConfig };
    this.placedOverrides = placedOverrides.map((p) => ({ ...p }));
    this.isShadowGhost = isShadowGhost;
    this.tuningOverride = hasPackTuningOverrides(tuningOverride) ? { ...tuningOverride! } : null;
    this.solver = solver;
    this.positioning = createPackPositioning(this.solver, this.tuningOverride);
    this.rng = createSeededRng(seed);
    this.humanJitter = new HumanPowerJitterFilter(seed, 12, 0.75);

    if (sharedCourse) {
      this.course = sharedCourse.course;
      this.spline = sharedCourse.spline;
    } else {
      this.course = buildSyntheticCourse(situation, this.roadConfig);
      this.spline = new CourseSpline3D(this.course, {
        stepMeters: 2.0,
        leadInMeters: 40,
        leadOutMeters: 80,
      });
    }
    this.lastCourseKey = `${situation}|${roadConfigKey(this.roadConfig)}`;
    setActiveRoute(this.course);
    this.timingState = createRaceTimingState(0, 0);
    this.reset(situation, riderCount, seed, this.roadConfig, this.placedOverrides);
  }

  public setGhostMode(mode: PackLabGhostMode): void {
    if (this.isShadowGhost || this.ghostMode === mode) return;
    this.ghostMode = mode;
    if (mode === 'none') {
      this.ghostSim = null;
      this.ghostRiders = null;
    } else {
      this.rebuildGhostToCurrentTime();
    }
  }

  private runWithDefaultTuning<T>(fn: () => T): T {
    const saved: PackTuningConfig = { ...PACK_TUNING };
    const roadScale = saved.roadWidthScale;
    Object.assign(PACK_TUNING, DEFAULT_PACK_TUNING);
    // Keep same synthetic road width scale as current road panel so ghost stays on the same road
    PACK_TUNING.roadWidthScale = roadScale;
    try {
      return fn();
    } finally {
      Object.assign(PACK_TUNING, saved);
    }
  }

  private rebuildGhostToCurrentTime(): void {
    if (this.isShadowGhost || this.ghostMode !== 'baseline') {
      this.ghostSim = null;
      this.ghostRiders = null;
      return;
    }
    this.runWithDefaultTuning(() => {
      const ghost = new PackLabSimulation(
        this.situation,
        this.riderCount,
        this.seed,
        this.roadConfig,
        this.placedOverrides,
        true,
        { course: this.course, spline: this.spline },
        undefined,
        this.solver
      );
      const ticks = Math.min(this.tickCount, 3600);
      for (let t = 0; t < ticks; t++) {
        ghost.step(PACK_LAB_FIXED_DT);
      }
      this.ghostSim = ghost;
      this.ghostRiders = ghost.riders;
    });
  }

  public reset(
    situation: PackLabSituationId = this.situation,
    riderCount: number = this.riderCount,
    seed: number = this.seed,
    roadConfig: PackLabRoadConfig = this.roadConfig,
    placedOverrides: readonly PlacedRiderOverride[] = this.placedOverrides
  ): boolean {
    const nextKey = `${situation}|${roadConfigKey(roadConfig)}`;
    const courseChanged = nextKey !== this.lastCourseKey;
    this.situation = situation;
    this.riderCount = Math.max(4, Math.min(80, Math.round(riderCount)));
    this.seed = Math.floor(Number.isFinite(seed) ? seed : 1);
    this.roadConfig = { ...roadConfig };
    this.placedOverrides = placedOverrides.map((p) => ({ ...p }));

    if (courseChanged && !this.isShadowGhost) {
      this.course = buildSyntheticCourse(this.situation, this.roadConfig);
      this.spline = new CourseSpline3D(this.course, {
        stepMeters: 2.0,
        leadInMeters: 40,
        leadOutMeters: 80,
      });
      this.lastCourseKey = nextKey;
    }
    setActiveRoute(this.course);

    this.rng = createSeededRng(this.seed);
    this.humanJitter.reset(this.seed);
    const spawned = createScenarioRiders(
      this.situation,
      this.riderCount,
      this.seed,
      this.course,
      this.spline,
      this.placedOverrides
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
    this.eventCallouts.clear();
    this.prevRiderFlags.clear();
    this.prevLatSign.fill(0);
    this.touchingFrames = 0;
    this.totalLatReversals = 0;
    this.positioning.reset();

    withPackTuningOverride(this.tuningOverride, () => {
      updateAllRidersDraft(this.riders, { instant: true, crosswindSkew: 0 });
      this.groups = clusterGroupsWithHysteresis(this.timingState, this.riders, [], 0, null);
      this.positioning.update(
        this.riders,
        this.spline,
        0,
        this.course.totalDistanceKm * 1000,
        false,
        [],
        null,
        null,
        (dM) => sampleRoadProfileAtDistance(dM, this.course, this.tmpProfile).usableHalfWidthM,
        0,
        this.course
      );
    });
    this.captureSnapshot();
    this.nextSnapshotSec = SNAPSHOT_INTERVAL_SEC;

    if (!this.isShadowGhost && this.ghostMode === 'baseline') {
      this.rebuildGhostToCurrentTime();
    } else if (!this.isShadowGhost) {
      this.ghostSim = null;
      this.ghostRiders = null;
    }

    return courseChanged;
  }

  /**
   * Moves a rider interactively (used by the Place riders drag tool).
   */
  public moveRiderTo(riderId: string, distM: number, laneM: number): number {
    const idx = this.riders.findIndex((r) => r.id === riderId);
    if (idx === -1) return -1;
    const r = this.riders[idx];
    const safeDist = Math.max(4, Math.min(this.course.totalDistanceKm * 1000 - 20, distM));
    r.distance = safeDist;
    r.dist3dM = safeDist;
    r.lane3dM = laneM;
    r.laneVel3dMps = 0;
    updateAllRidersDraft(this.riders, { instant: true, crosswindSkew: 0 });
    return idx;
  }

  public getRiderEventCallout(riderId: string): RiderEventCallout | null {
    const ev = this.eventCallouts.get(riderId);
    if (!ev) return null;
    if (this.elapsedSec > ev.expiresAtSec) {
      this.eventCallouts.delete(riderId);
      return null;
    }
    return ev;
  }

  public recordSpatialYieldEvent(riderId: string, isYielding: boolean): void {
    const prev = this.prevRiderFlags.get(riderId);
    if (!prev) return;
    if (isYielding && !prev.isYielding) {
      this.setCallout(riderId, 'Yield', '#c084fc', 1.4);
    }
    prev.isYielding = isYielding;
  }

  private setCallout(riderId: string, text: string, color: string, durationSec: number): void {
    this.eventCallouts.set(riderId, {
      text,
      color,
      expiresAtSec: this.elapsedSec + durationSec,
    });
  }

  private captureSnapshot(): void {
    const snap: SimSnapshot = {
      elapsedSec: this.elapsedSec,
      tickCount: this.tickCount,
      rngState: this.rng.getState(),
      jitterState: this.humanJitter.getState(),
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
    if (this.tuningOverride) {
      withPackTuningOverride(this.tuningOverride, () => this.stepInner(dt));
      return;
    }
    this.stepInner(dt);
  }

  private stepInner(dt: number = PACK_LAB_FIXED_DT): void {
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
      const isTrainerScenario = isTrainerFeelSituation(this.situation);
      const trainerJitterW = isTrainerScenario ? this.humanJitter.next(simDt) : 0;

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
        isWetRoad: this.roadConfig.isWet,
        focusDistM: packCenterDist,
        lowQuality: false,
        dtSeconds: simDt,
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
        } else if (isTrainerScenario && this.featuredRiderId === rider.id) {
          // Human rider on a smart trainer with low-pass-filtered +-12W (~0.75 Hz) power jitter
          if (this.situation === 'trainer-z2-wheel-hold') {
            rider.targetRole = 'draft';
            rider.posture = 'hoods';
            rider.isMovingUp = false;
            rider.targetPower = Math.max(0, Math.round(rider.criticalPower * 0.72 + trainerJitterW));
          } else if (this.situation === 'trainer-climb-punch-moveup') {
            const isPunching = this.elapsedSec >= 5.0 && this.elapsedSec < 17.0;
            if (isPunching) {
              rider.targetRole = 'attack';
              rider.posture = 'standing';
              rider.isMovingUp = true;
              rider.targetPower = Math.max(
                0,
                Math.round(rider.criticalPower * 1.45 + trainerJitterW)
              );
            } else {
              rider.targetRole = 'draft';
              rider.posture = 'hoods';
              rider.isMovingUp = false;
              rider.targetPower = Math.max(
                0,
                Math.round(rider.criticalPower * 0.75 + trainerJitterW)
              );
            }
          } else if (this.situation === 'trainer-bias-and-command') {
            const desiredSide: 'left' | 'right' | null =
              this.elapsedSec < 4.0
                ? null
                : this.elapsedSec < 10.0
                ? 'left'
                : this.elapsedSec < 16.0
                ? 'right'
                : null;
            if ((rider.playerLaneSide ?? null) !== desiredSide) {
              setPlayerLaneSideExplicit(rider, desiredSide);
            }
            stepPlayerLaneSideTimer(rider, simDt);

            const isMoveUp = this.elapsedSec >= 10.0 && this.elapsedSec < 16.0;
            rider.isMovingUp = isMoveUp;
            rider.targetRole = 'draft';
            rider.posture = isMoveUp ? 'drops' : 'hoods';
            const baseFrac = isMoveUp ? 1.12 : 0.80;
            rider.targetPower = Math.max(
              0,
              Math.round(rider.criticalPower * baseFrac + trainerJitterW)
            );
          }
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

        const isCornerExitActive =
          (rider.cornerExitBoostTimerSec ?? 0) > 0 ||
          (rider.cornerExitSurgeTimerSec ?? 0) > 0;
        const baseUnclampedW = Number.isFinite(rider.unclampedPowerWatts)
          ? rider.unclampedPowerWatts!
          : rider.power;
        const isPacelineFrontPull =
          rider.raceFormationPhase === 'pulling' || rider.pacelinePhase === 'pulling';
        const rampedUnclampedW = stepAiPowerRamp({
          currentPowerWatts: baseUnclampedW,
          targetPowerWatts: rider.targetPower,
          dtSeconds: simDt,
          criticalPowerWatts: rider.criticalPower,
          maxSprintPowerWatts: rider.maxSprintPower,
          targetRole: rider.targetRole,
          posture: rider.posture,
          isSprinting: (rider.sprintElapsedSeconds ?? 0) > 0,
          isBonked: rider.isBonked,
          isCornerExit: isCornerExitActive,
          isPacelinePullTransition: isPacelineFrontPull,
        });
        const isActivelyBrakingOrCoasting = Boolean(
          rider.isCornerCoasting || (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05)
        );
        const wasGovernedOrBraking = Boolean(
          rider.isBlockedPowerGoverned || isActivelyBrakingOrCoasting
        );
        rider.unclampedPowerWatts = rampedUnclampedW;
        if (isCornerExitActive && !rider.isBlockedPowerGoverned && !isActivelyBrakingOrCoasting) {
          // Single-stage crisp post-apex power-on without double-filtering lag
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
            isCornerExit: true,
            isPacelinePullTransition: isPacelineFrontPull,
          });
          rider.unclampedPowerWatts = Math.max(rampedUnclampedW, rider.power);
        } else if (wasGovernedOrBraking) {
          rider.power = stepAiPowerRamp({
            currentPowerWatts: rider.power,
            targetPowerWatts: rampedUnclampedW,
            dtSeconds: simDt,
            criticalPowerWatts: rider.criticalPower,
            maxSprintPowerWatts: rider.maxSprintPower,
            targetRole: rider.targetRole,
            posture: rider.posture,
            isSprinting: (rider.sprintElapsedSeconds ?? 0) > 0,
            isBonked: rider.isBonked,
            isCornerExit: isCornerExitActive,
            isPacelinePullTransition: isPacelineFrontPull,
          });
        } else if (rider.power < rampedUnclampedW) {
          const recAlpha = 1 - Math.exp(-simDt / 0.25);
          rider.power += (rampedUnclampedW - rider.power) * recAlpha;
        } else {
          rider.power = rampedUnclampedW;
        }

        rider.desiredPowerWatts = rider.targetPower;

        if (rider.isCornerCoasting) {
          rider.targetPower = 0;
          rider.power = 0;
          rider.desiredPowerWatts = 0;
          rider.unclampedPowerWatts = Math.max(0, baseUnclampedW * Math.exp(-simDt / 0.45));
          rider.cornerExitBoostTimerSec = 1.6;
        } else {
          if (rider.cornerExitBoostTimerSec && rider.cornerExitBoostTimerSec > 0) {
            rider.cornerExitBoostTimerSec = Math.max(0, rider.cornerExitBoostTimerSec - simDt);
          }
          if (rider.isBraking && (rider.brakeIntensity ?? 0) > 0.05) {
            rider.targetPower = 0;
            rider.power = 0;
            rider.desiredPowerWatts = 0;
            rider.unclampedPowerWatts = Math.max(0, baseUnclampedW * Math.exp(-simDt / 0.45));
          }
        }
      }

      applyBlockedPowerGovernor(riders, {
        dtSeconds: simDt,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, this.course).roadType),
      });

      const riderById = new Map<string, RiderState>();
      for (let i = 0; i < riders.length; i++) riderById.set(riders[i].id, riders[i]);

      for (let i = 0; i < riders.length; i++) {
        const rider = riders[i];
        const sector = getSectorAtDistance(rider.distance, this.course);
        const roadCrr = getCrrForRoadType(sector.roadType);
        const cornerBrakeDecel = this.corneringSolver.getBrakeDecelAt(i);
        const featherBrakeDecel = rider.packFeatherBrakeDecelMps2 ?? 0;
        const spatialState = this.positioning.getRiderSpatialState(rider.id);
        const spatialEase = spatialState?.zipperMergeEaseMps ?? 0;
        const isAttackingOrMovingUp = Boolean(
          rider.isMovingUp ||
            rider.targetRole === 'attack' ||
            (rider.sprintElapsedSeconds ?? 0) > 0 ||
            (rider.surgeSlipTimerSec ?? 0) > 0
        );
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
        const basePropWatts = Math.max(0, rider.power - (rider.trafficPushTaxWatts ?? 0));
        const airMod = computePackAirBrakeModulation({
          featherDecelMps2: featherBrakeDecel,
          zipperEaseMps: spatialEase,
          speedMps: rider.speed,
          gradient: rider.currentGradient,
          powerWatts: basePropWatts,
          isAttackingOrMovingUp,
          totalMassKg: rider.weightKg + rider.bikeWeightKg,
          cdaBase: rider.cdaBase,
          draftReduction: rider.draftBenefit,
          posture: rider.posture,
          crr: roadCrr,
          leaderSpeedMps,
        });
        rider.packAirBrakeIntensity =
          !isAttackingOrMovingUp && rider.speed > 4.0 && airMod.airBrakeCdaMult > 1.01
            ? Math.min(1, (airMod.airBrakeCdaMult - 1.0) / 0.35)
            : 0;
        const rawPhysioWatts =
          typeof rider.physioPowerWatts === 'number' && Number.isFinite(rider.physioPowerWatts)
            ? rider.physioPowerWatts
            : rider.power;
        const effPhysioWatts =
          airMod.airBrakeCdaMult > 1.0
            ? Math.min(rawPhysioWatts, airMod.propulsiveWatts)
            : rawPhysioWatts;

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

        const effectiveBrakeDecel = cornerBrakeDecel;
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
          brakeDecelMps2: effectiveBrakeDecel,
          softBrakeDecelMps2: airMod.softBrakeDecelMps2,
          accordionDragMultiplier: rider.accordionSurgeDragMultiplier,
          airBrakeCdaMultiplier: airMod.airBrakeCdaMult,
        });

        const roadCurvForArc = this.spline.sampleRoadCurvature(rider.distance);
        const laneForArc =
          typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0;
        const stationDeltaM =
          phys.distanceTraveledMeters / computeLaneArcScale(roadCurvForArc, laneForArc);
        rider.lastAccelMps2 = phys.acceleration;
        rider.speed = phys.nextSpeedMps;
        rider.distance += stationDeltaM;
        if (typeof rider.dist3dM === 'number' && Number.isFinite(rider.dist3dM)) {
          rider.dist3dM += stationDeltaM;
        } else {
          rider.dist3dM = rider.distance;
        }

        if (rider.distance >= routeFinishMeters && !rider.hasFinished) {
          rider.hasFinished = true;
          rider.finishTime = this.elapsedSec;
        }

        if (rider.isCornerCoasting || (rider.brakeIntensity ?? 0) > 0.05) {
          rider.cadence = 0;
        } else {
          rider.cadence = Math.min(120, Math.max(68, (rider.speed / 10.0) * 86));
          rider.pedalAngle = (rider.pedalAngle + (rider.cadence / 60) * Math.PI * 2 * simDt) % (Math.PI * 2);
        }

        // Track state transitions for "What happened" callouts
        if (!this.isShadowGhost) {
          const isBraking = Boolean(rider.isBraking) || (rider.brakeIntensity ?? 0) > 0.12;
          const isBlocked = Boolean(rider.isBlockedPowerGoverned || rider.isBoxedIn);
          const isSurgeSlip = (rider.surgeSlipTimerSec ?? 0) > 0.05;
          const isWheelLocked = Boolean(rider.wheelLockLeaderId);
          const isAttacking =
            rider.targetRole === 'attack' ||
            rider.targetRole === 'bridge' ||
            (rider.sprintElapsedSeconds ?? 0) > 0.1;

          const prev = this.prevRiderFlags.get(rider.id);
          if (!prev) {
            this.prevRiderFlags.set(rider.id, {
              isBraking,
              isBlocked,
              isSurgeSlip,
              isWheelLocked,
              isAttacking,
              isYielding: false,
            });
          } else {
            if (isBraking && !prev.isBraking) {
              this.setCallout(
                rider.id,
                cornerBrakeDecel > 0.2 ? 'Corner brake' : 'Pack brake',
                '#ef4444',
                1.6
              );
            } else if (isSurgeSlip && !prev.isSurgeSlip) {
              this.setCallout(rider.id, 'Surge-slip', '#10b981', 1.6);
            } else if (isBlocked && !prev.isBlocked) {
              this.setCallout(rider.id, 'Blocked', '#f97316', 1.6);
            } else if (isAttacking && !prev.isAttacking) {
              this.setCallout(rider.id, 'Attack', '#f43f5e', 1.6);
            } else if (isWheelLocked && !prev.isWheelLocked) {
              this.setCallout(rider.id, 'Wheel lock', '#38bdf8', 1.2);
            }
            prev.isBraking = isBraking;
            prev.isBlocked = isBlocked;
            prev.isSurgeSlip = isSurgeSlip;
            prev.isWheelLocked = isWheelLocked;
            prev.isAttacking = isAttacking;
          }
        }
      }

      apply3DSoftWheelLockAndBlocking(riders, simDt, {
        raceTension: 0.3,
        getCrrAtDistance: (dM) => getCrrForRoadType(getSectorAtDistance(dM, this.course).roadType),
      });

      this.positioning.update(
        riders,
        this.spline,
        simDt,
        routeFinishMeters,
        false,
        [],
        null,
        null,
        (dM) => sampleRoadProfileAtDistance(dM, this.course, this.tmpProfile).usableHalfWidthM,
        0,
        this.course
      );

      if (!this.isShadowGhost && this.elapsedSec > 0.5) {
        const rn = riders.length;
        if (this.prevLatSign.length < rn) this.prevLatSign = new Int8Array(rn);
        let tickTouch = false;
        for (let i = 0; i < rn; i++) {
          const ri = riders[i];
          const sti = this.positioning.getRiderSpatialState(ri.id);
          if (!sti) continue;
          const v = sti.renderLaneVelMps;
          const sign: -1 | 0 | 1 = v > 0.14 ? 1 : v < -0.14 ? -1 : 0;
          if (sign !== 0) {
            if (this.prevLatSign[i] !== 0 && this.prevLatSign[i] !== sign) {
              this.totalLatReversals++;
            }
            this.prevLatSign[i] = sign;
          }
          if (!tickTouch) {
            const distI = ri.dist3dM ?? ri.distance;
            const laneI = sti.renderLaneM;
            for (let j = i + 1; j < rn; j++) {
              const rj = riders[j];
              const stj = this.positioning.getRiderSpatialState(rj.id);
              if (!stj) continue;
              const ds = Math.abs((rj.dist3dM ?? rj.distance) - distI);
              if (ds < 1.92 && Math.abs(stj.renderLaneM - laneI) < 0.62) {
                tickTouch = true;
                break;
              }
            }
          }
        }
        if (tickTouch) this.touchingFrames++;
      }

      if (this.elapsedSec >= this.nextSnapshotSec) {
        this.captureSnapshot();
        this.nextSnapshotSec = Math.floor(this.elapsedSec / SNAPSHOT_INTERVAL_SEC + 1) * SNAPSHOT_INTERVAL_SEC;
      }
    } finally {
      Math.random = origRandom;
    }

    // Advance shadow baseline ghost simulation step-for-step with DEFAULT_PACK_TUNING
    if (!this.isShadowGhost && this.ghostMode === 'baseline' && this.ghostSim) {
      this.runWithDefaultTuning(() => {
        this.ghostSim!.step(simDt);
      });
      this.ghostRiders = this.ghostSim.riders;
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
    this.humanJitter.setState(snap.jitterState);
    this.positioning.reset();
    withPackTuningOverride(this.tuningOverride, () => {
      this.positioning.update(
        this.riders,
        this.spline,
        0,
        this.course.totalDistanceKm * 1000,
        false,
        [],
        null,
        null,
        (dM) => sampleRoadProfileAtDistance(dM, this.course, this.tmpProfile).usableHalfWidthM,
        0,
        this.course
      );
    });
    this.eventCallouts.clear();
    this.prevRiderFlags.clear();
    this.prevLatSign.fill(0);
    this.touchingFrames = 0;
    this.totalLatReversals = 0;

    this.snapshots = this.snapshots.slice(0, chosenIdx + 1);
    this.nextSnapshotSec = Math.floor(this.elapsedSec / SNAPSHOT_INTERVAL_SEC + 1) * SNAPSHOT_INTERVAL_SEC;

    const remainingTicks = Math.max(0, Math.round((targetTime - this.elapsedSec) / PACK_LAB_FIXED_DT));
    for (let t = 0; t < remainingTicks; t++) {
      this.step(PACK_LAB_FIXED_DT);
    }

    if (!this.isShadowGhost && this.ghostMode === 'baseline' && this.ghostSim) {
      this.runWithDefaultTuning(() => {
        this.ghostSim!.rewindSeconds(seconds);
      });
      this.ghostRiders = this.ghostSim.riders;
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
