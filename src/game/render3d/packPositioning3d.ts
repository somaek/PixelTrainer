/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PacelineRotationState, RiderState } from '../types.ts';
import { BIKE_LENGTH } from '../physics.ts';
import {
  CROSSWIND_ECHELON_MIN_SKEW,
  evalSingleRiderWake3D,
  getPacelineRotationState,
  isLeaderEligibleForProtectWheel,
  REALISTIC_3D_MAX_GAP_M,
  REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M,
  REALISTIC_3D_WAKE_SPREAD_PER_M,
  resolveRotateOffSide,
  ROTATE_OFF_TAIL_CLEAR_BUFFER_M,
  WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2,
  WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS,
  WHEEL_LOCK_3D_GAP_STEAL_M,
} from '../drafting.ts';
import { getEffectivePlayerLaneSide } from '../playerLaneSide.ts';
import { CourseSpline3D } from './courseSpline3d.ts';

export const ROAD_USABLE_HALF_WIDTH_M = 3.15;
export const PACK_SOFT_ENVELOPE_WIDTH_RATIO = 0.60;
export const CORNER_LOOKAHEAD_MIN_M = 30.0;
export const CORNER_LOOKAHEAD_MID_M = 40.0;
export const CORNER_LOOKAHEAD_MAX_M = 50.0;
export const ROTATE_OFF_WIDE_OFFSET_M = 2.15;
export const MIN_LONG_M = 2.00;
export const HARD_CORE_LAT_M = 0.48;
export const SOFT_BUFFER_LAT_M = 0.82;
export const MIN_LAT_M = 0.88;
export const MIN_LAT_SPRINT_M = 1.05;
export const MAX_VISUAL_DIST_OFFSET_M = 2.60;
export const PACELINE_MAX_NEG_OFFSET_M = 2.60;
export const PACELINE_MAX_POS_OFFSET_M = 0.60;
export const PELOTON_NOSE_MAX_NEG_OFFSET_M = 2.35;
export const PELOTON_MAX_NEG_OFFSET_M = 1.20;
export const PELOTON_MAX_POS_OFFSET_M = 0.40;
export const FINISH_OFFSET_FADE_M = 250;
export const BANNER_OFFSET_FADE_M = 120;
export const GROUP_SPLIT_GAP_M = 10.0;
export const PACELINE_SLOT_SPACING_M = 2.08;
export const MAX_LANE_VEL_MPS = 1.35;
export const MAX_LANE_VEL_SPRINT_OR_EVADE_MPS = 1.80;

const TELEPORT_SNAP_THRESHOLD_M = 8.0;
const NORMAL_MAX_LAT_ACCEL_MPS2 = 1.4;
const SLOT_BREATHE_SMOOTH_RATE = 3.5;
const SEPARATION_PASSES = 3;

const SEP_MAX_LAT_VEL_MPS = 1.25;
const SEP_MAX_LONG_VEL_MPS = 1.1;
const RENDER_LANE_SMOOTH_RATE = 3.2;
const RENDER_LANE_MAX_VEL_MPS = 1.15;
const RENDER_LANE_MAX_VEL_SPRINT_MPS = 1.6;
const RENDER_DIST_SMOOTH_RATE = 1.8;
const RENDER_DIST_MAX_RATE_MPS = 0.85;
const WHEEL_LOCK_MIN_SCORE_GAIN = 0.065;
const LANE_TARGET_COOLDOWN_SEC = 0.9;
const FIRST_PERSON_MIN_LAT_M = 0.98;
const MAX_DRAFT_CANDIDATES = 15;

const ARCHETYPE_CODE_PACELINE = 0;
const ARCHETYPE_CODE_PELOTON = 1;
const ARCHETYPE_CODE_EASY_BUNCH = 2;

export type PackFormationArchetype3D = 'paceline' | 'peloton' | 'easy-bunch';

export interface PackRiderPlacement3D {
  laneM: number;
  visualDistM: number;
  laneVelMps: number;
  steerYawRad: number;
}

export interface PackRiderSpatialState {
  riderKey: string;
  seed: number;
  personalBiasM: number;
  slotFrac: number;
  weavePhase: number;
  weaveFreq: number;

  laneM: number;
  laneVelMps: number;
  steerYawRad: number;

  hasRenderedOnce: boolean;
  isFirstPersonFocus: boolean;
  renderLaneM: number;
  prevRenderLaneM: number;
  renderLaneVelMps: number;
  renderDistOffsetM: number;
  laneTargetCooldownSec: number;
  preSepLaneM: number;
  preSepDistOffsetM: number;
  hadHardCoreContact: boolean;

  smoothBaseDistM: number;
  visualDistOffsetM: number;
  visualDistM: number;

  passTargetId: string | null;
  passSide: -1 | 0 | 1;
  draftLeaderId: string | null;
  draftStickTimerSec: number;

  isWheelLocked: boolean;
  wheelLockLeaderId: string | null;
  hasBrokenOut: boolean;
  accelMps2: number;
  draftLeaderIdx: number;
  heldLeaderKey: string | null;
  heldWheelOpenGapM: number;

  lastSeenFrame: number;
  activeIdx: number;
  rawDistM: number;
  speedMps: number;
  grade: number;
  teamKey: string;
  isTeamLeader: boolean;
  followTargetId: string | null;
  leaderProtectJobCode: 0 | 1 | 2 | 3;
  protectStageJobCode: 0 | 1 | 2 | 3;
  isHealthyForProtectWheel: boolean;
  isProtectWheelEligible: boolean;
  protectTargetIdx: number;
  protectTargetKey: string | null;

  isGroupRide: boolean;
  groupPosition: number;
  contestingBannerDistM: number;

  isPulling: boolean;
  isRotatingOff: boolean;
  effectiveRotatingOff: boolean;
  isAttacking: boolean;
  isChasing: boolean;
  isSprinting: boolean;
  isNeutralized: boolean;

  wasPullingRecentlySec: number;
  dropBackSide: -1 | 0 | 1;
  preferredRotateOffSide: -1 | 0 | 1;
  playerLaneSideDir: -1 | 0 | 1;
  prevPlayerLaneSideDir: -1 | 0 | 1;
  forceWakeSearch: boolean;
  sprintTrainStatus: 'IDLE' | 'FORMING_TRAIN' | 'IN_TRAIN' | 'PEELING_OFF' | 'LAUNCHING' | 'WHEEL_SURFING';
  sprintTrainTeam: string | null;
  sprintTrainPhase: 'ALIGNING' | 'PULLING' | null;
  isInActiveSprintTrain: boolean;
  sprintTrainLaneNormX: number;
  sprintTrainPeelSide: -1 | 0 | 1;
  sprintTrainFilterSide: -1 | 0 | 1;
  sprintTrainSlotIndex: number;
  hasTrailingTrainTeammate: boolean;
  chaseStatus: 'IDLE' | 'FILTERING' | 'PACELINE_PULLING' | 'PACELINE_DRAFTING' | 'PEELING_OFF' | 'SPENT';
  isInActiveChasePaceline: boolean;
  isActivelyChasing: boolean;
  chaseLaneNormX: number;
  chasePeelSide: -1 | 0 | 1;
  chaseFilterSide: -1 | 0 | 1;
  chaseSlotIndex: number;
  hasTrailingChasePacelineMate: boolean;
  rotateOffTargetRiderId: string | null;
  rotState: PacelineRotationState;
  hasExplicitRotState: boolean;
  pacelineCol: 0 | 1;

  archetype: PackFormationArchetype3D;
  groupIndex: number;
  groupSize: number;
  rankFromFront: number;
  rankFrac: number;
  envelopeHalfWidthM: number;
  usableHalfWidthM: number;
  twoWayBlend: number;
  minLaneM: number;
  maxLaneM: number;
  corridorCenterM: number;
  corridorHalfSpanM: number;
  workingAheadIdx: number;

  apexLineM: number;
  idealLineOffsetM: number;
  cornerSeverity: number;
  lookaheadCornerCurv: number;
  isIntentionalMovingUp: boolean;
  isMovingUp: boolean;
  isPushingThroughTraffic: boolean;
  isDraftingOrCruising: boolean;
  envMinM: number;
  envMaxM: number;
  targetLaneM: number;
  prevLaneM: number;
  maxOffsetM: number;
  maxNegOffsetM: number;
  maxPosOffsetM: number;
  offsetEnvelope: number;
  targetVisualDistOffsetM: number;

  placement: PackRiderPlacement3D;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep01(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

function hashStringFNV1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function archetypeFromCode(code: number): PackFormationArchetype3D {
  if (code === ARCHETYPE_CODE_PACELINE) return 'paceline';
  if (code === ARCHETYPE_CODE_EASY_BUNCH) return 'easy-bunch';
  return 'peloton';
}

/**
 * Zero-GC 3D peloton spatial solver:
 *  - Force A: Look-ahead outside -> inside apex -> outside corner racing line
 *  - Force B: Formation archetypes (orderly 1-2 col paceline, teardrop peloton, wide easy-bunch),
 *    2-column rotating discipline, longitudinal slot breathing, and 9-candidate direct aero-gradient
 *    draft seeking using `evalSingleRiderWake3D`
 *  - Force C: Clean overtaking channels with one-sided pass hysteresis
 *  - Force D: 3-pass solid elliptical bike-to-bike occupancy solver with strict finish & banner taper
 */
export class PackPositioning3D {
  private readonly stateMap = new Map<string, PackRiderSpatialState>();
  private capacity = 256;
  private activeCount = 0;
  private activeStates: (PackRiderSpatialState | null)[] = new Array(256).fill(null);
  private sortedIndices = new Int32Array(256);
  private rankOfIndex = new Int32Array(256);

  // Zero-GC group partitioning & archetype buffers
  private groupCount = 0;
  private groupOfRank = new Int32Array(256);
  private groupStartRank = new Int32Array(256);
  private groupEndRank = new Int32Array(256);
  private groupArchetypeCode = new Uint8Array(256);
  private groupAvgSpeed = new Float64Array(256);
  private groupAvgGrade = new Float64Array(256);
  private groupColumnLane = new Float64Array(256);
  private groupDropSide = new Int8Array(256);
  private groupCol2Side = new Int8Array(256);
  private groupBackWorkingDist = new Float64Array(256);
  private groupBackWorkingLane = new Float64Array(256);
  private groupWorkingCount = new Int32Array(256);
  private groupFrontPullerSpeed = new Float64Array(256);
  private groupFrontPullerIdx = new Int32Array(256);

  // Zero-GC candidate evaluation scratch buffers
  private readonly candidateLanes = new Float64Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateLeaderIds: (string | null)[] = new Array(MAX_DRAFT_CANDIDATES).fill(null);
  private readonly candidateTopWakeKeys: (string | null)[] = new Array(MAX_DRAFT_CANDIDATES).fill(null);
  private readonly candidateTopWakeIndices = new Int32Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateLeaderIndices = new Int32Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateIsWorkingAhead = new Uint8Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateFrontalWake = new Float64Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateOverlap = new Float64Array(MAX_DRAFT_CANDIDATES);
  private readonly nearestUpIdx = new Int32Array(8);
  private readonly nearestUpGap = new Float64Array(8);
  private localUpIndices = new Int32Array(256);
  private localUpGap = new Float64Array(256);
  private localUpLane = new Float64Array(256);
  private localUpCutoff = new Float64Array(256);
  private localUpLongWake = new Float64Array(256);
  private localUpInvHalfW = new Float64Array(256);
  private localUpFlankLong = new Float64Array(256);
  private localUpCanFlank = new Uint8Array(256);
  private localPeerIndices = new Int32Array(256);

  private clockSec = 0;
  private frameCounter = 0;

  public reset(): void {
    this.stateMap.clear();
    for (let i = 0; i < this.activeCount; i++) {
      this.activeStates[i] = null;
    }
    this.activeCount = 0;
    this.groupCount = 0;
    this.clockSec = 0;
    this.frameCounter = 0;
  }

  public getPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined {
    return this.stateMap.get(riderId)?.placement;
  }

  public getPlacementByIndex(index: number): Readonly<PackRiderPlacement3D> | undefined {
    if (index < 0 || index >= this.activeCount) return undefined;
    return this.activeStates[index]?.placement;
  }

  public getRiderSpatialState(riderId: string): Readonly<PackRiderSpatialState> | undefined {
    return this.stateMap.get(riderId);
  }

  public update(
    riders: readonly RiderState[],
    spline: CourseSpline3D,
    dtSeconds: number,
    courseLengthM: number,
    isNeutralized?: boolean,
    bannerDistsM?: readonly number[],
    firstPersonRiderId?: string | null,
    syncedDistancesM?: Float64Array | null,
    sampleUsableHalfWidthM?: ((distM: number) => number) | null,
    crosswindSkew: number = 0
  ): void {
    const safeCrosswindSkew = Number.isFinite(crosswindSkew)
      ? clamp(crosswindSkew, -0.30, 0.30)
      : 0;
    const echelonActive = Math.abs(safeCrosswindSkew) >= CROSSWIND_ECHELON_MIN_SKEW;
    const rawDtFinite = Number.isFinite(dtSeconds) ? dtSeconds : 1 / 60;
    const isPausedFrame = rawDtFinite <= 0 && this.frameCounter > 0;
    const dt = clamp(rawDtFinite <= 0 ? 1 / 60 : rawDtFinite, 0.001, 0.1);

    const count = riders.length;
    this.ensureCapacity(count);
    this.activeCount = count;
    if (count === 0) {
      this.groupCount = 0;
      return;
    }

    if (isPausedFrame) {
      for (let i = 0; i < count; i++) {
        const rider = riders[i];
        const riderKey = rider.id || rider.name || `r-${i}`;
        const rawDistM =
          syncedDistancesM && i < syncedDistancesM.length && Number.isFinite(syncedDistancesM[i])
            ? syncedDistancesM[i]
            : Number.isFinite(rider.distance)
            ? rider.distance
            : 0;
        const st = this.getOrInitState(riderKey, rawDistM, rider.laneOffset || 0);
        st.lastSeenFrame = this.frameCounter;
        st.activeIdx = i;
        st.rawDistM = rawDistM;
        this.activeStates[i] = st;

        if (Math.abs(rawDistM - st.smoothBaseDistM) > TELEPORT_SNAP_THRESHOLD_M) {
          st.visualDistOffsetM = 0;
          st.renderDistOffsetM = 0;
          st.laneVelMps = 0;
          st.renderLaneVelMps = 0;
          st.steerYawRad = 0;
        }
        st.smoothBaseDistM = rawDistM;
        st.visualDistM = rawDistM + st.visualDistOffsetM;
        const renderVisualDistM = rawDistM + st.renderDistOffsetM;
        st.placement.laneM = st.renderLaneM;
        st.placement.visualDistM = renderVisualDistM;
        st.placement.laneVelMps = st.renderLaneVelMps;
        st.placement.steerYawRad = st.steerYawRad;
        rider.lane3dM = st.renderLaneM;
        rider.dist3dM = renderVisualDistM;
      }
      return;
    }

    this.clockSec += dt;
    this.frameCounter++;

    const totalDistM =
      Number.isFinite(courseLengthM) && courseLengthM > 0
        ? courseLengthM
        : spline.totalDistanceM;
    const neutralEndM = Math.min(2500, totalDistM * 0.05);
    const slotAlpha = 1 - Math.exp(-SLOT_BREATHE_SMOOTH_RATE * dt);
    const bannerCount = bannerDistsM ? bannerDistsM.length : 0;

    // -------------------------------------------------------------------------
    // Pass 0: Sync persistent per-rider state, lock synchronized base distance, Force A Apex & offset envelope
    // -------------------------------------------------------------------------
    for (let i = 0; i < count; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `r-${i}`;
      const rawDistM =
        syncedDistancesM && i < syncedDistancesM.length && Number.isFinite(syncedDistancesM[i])
          ? syncedDistancesM[i]
          : Number.isFinite(rider.distance)
          ? rider.distance
          : 0;
      const st = this.getOrInitState(riderKey, rawDistM, rider.laneOffset || 0);

      st.lastSeenFrame = this.frameCounter;
      st.activeIdx = i;
      st.rawDistM = rawDistM;
      st.isFirstPersonFocus = Boolean(
        firstPersonRiderId && (rider.id === firstPersonRiderId || riderKey === firstPersonRiderId)
      );
      this.activeStates[i] = st;
      this.sortedIndices[i] = i;

      const distDelta = rawDistM - st.smoothBaseDistM;
      if (Math.abs(distDelta) > TELEPORT_SNAP_THRESHOLD_M) {
        st.smoothBaseDistM = rawDistM;
        st.visualDistOffsetM = 0;
        st.renderDistOffsetM = 0;
        st.laneVelMps = 0;
        st.renderLaneVelMps = 0;
        st.steerYawRad = 0;
        st.hasRenderedOnce = false;
        st.passTargetId = null;
        st.passSide = 0;
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        st.laneTargetCooldownSec = 0;
        st.dropBackSide = 0;
        st.pacelineCol = 0;
        st.wasPullingRecentlySec = 0;
        st.forceWakeSearch = false;
      } else {
        st.smoothBaseDistM = rawDistM;
      }

      const speedMps = Math.max(0, Number.isFinite(rider.speed) ? rider.speed : 0);
      const cp = Math.max(120, Number.isFinite(rider.criticalPower) ? rider.criticalPower : 300);
      const power = Math.max(0, Number.isFinite(rider.power) ? rider.power : 0);
      const desiredPower = Math.max(
        power,
        typeof rider.desiredPowerWatts === 'number' && Number.isFinite(rider.desiredPowerWatts)
          ? rider.desiredPowerWatts
          : Number.isFinite(rider.targetPower)
          ? rider.targetPower
          : 0
      );
      const effortRatio = desiredPower / cp;

      st.speedMps = speedMps;
      st.accelMps2 =
        typeof rider.lastAccelMps2 === 'number' && Number.isFinite(rider.lastAccelMps2)
          ? rider.lastAccelMps2
          : 0;
      st.isWheelLocked = rider.isWheelLocked3D === true;
      st.wheelLockLeaderId = rider.wheelLockLeaderId ?? null;
      st.hasBrokenOut = (rider.wheelLockBreakoutTimer ?? 0) > 0;
      st.isPushingThroughTraffic =
        (rider.trafficPushTaxWatts ?? 0) > 0 ||
        (rider.isBlockedPowerGoverned === true && desiredPower >= power + 35);
      st.teamKey = rider.team || '';
      st.isTeamLeader =
        rider.teamRole === 'leader' ||
        rider.teamRole === 'secondary-leader' ||
        rider.teamRole === 'third-leader';
      st.followTargetId = rider.followTargetId || null;
      st.isGroupRide = rider.raceMode === 'group-ride';
      st.groupPosition =
        typeof rider.groupPosition === 'number' && Number.isFinite(rider.groupPosition)
          ? rider.groupPosition
          : 0;
      st.contestingBannerDistM =
        typeof rider.contestingBannerDistanceMeters === 'number' &&
        Number.isFinite(rider.contestingBannerDistanceMeters)
          ? rider.contestingBannerDistanceMeters
          : Number.NaN;

      st.isNeutralized =
        isNeutralized === true ||
        (isNeutralized === undefined &&
          !st.isGroupRide &&
          neutralEndM > 100 &&
          rawDistM < neutralEndM &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 &&
          rider.targetRole !== 'attack');

      st.isSprinting =
        (rider.sprintElapsedSeconds ?? 0) > 0 ||
        (Boolean(rider.contestingBannerId) && speedMps > 13.0 && effortRatio > 1.25) ||
        effortRatio > 1.65;

      const hasChaseCoalitionActive =
        rider.chaseStatus === 'PACELINE_PULLING' ||
        rider.chaseStatus === 'PACELINE_DRAFTING' ||
        rider.chaseStatus === 'FILTERING';
      st.isIntentionalMovingUp = Boolean(rider.isMovingUp);
      st.isChasing =
        !st.isGroupRide &&
        !st.isSprinting &&
        (hasChaseCoalitionActive ||
          rider.targetRole === 'bridge' ||
          rider.targetRole === 'follow-attack' ||
          (rider.chaseCommitTimer ?? 0) > 0);
      st.isAttacking =
        !st.isGroupRide &&
        !st.isSprinting &&
        !st.isChasing &&
        !st.isIntentionalMovingUp &&
        (rider.targetRole === 'attack' || (rider.attackCommitTimer ?? 0) > 0);

      const explicitRot = rider.pacelineRotationState;
      st.hasExplicitRotState =
        explicitRot === 'WORKING_LINE' ||
        explicitRot === 'SWINGING_OFF' ||
        explicitRot === 'DROPPING_BACK' ||
        explicitRot === 'REJOINING';
      st.rotState = getPacelineRotationState(rider);
      st.sprintTrainStatus = rider.sprintTrainStatus ?? 'IDLE';
      st.sprintTrainTeam = rider.sprintTrainTeam ?? null;
      st.sprintTrainPhase = rider.sprintTrainPhase ?? null;
      st.isInActiveSprintTrain = Boolean(
        st.sprintTrainTeam &&
          (st.sprintTrainStatus === 'FORMING_TRAIN' ||
            st.sprintTrainStatus === 'IN_TRAIN' ||
            st.sprintTrainStatus === 'LAUNCHING')
      );
      st.sprintTrainLaneNormX = rider.sprintTrainLaneNormX ?? 0;
      st.sprintTrainPeelSide = rider.sprintTrainPeelSide ?? 0;
      st.sprintTrainFilterSide = rider.sprintTrainFilterSide ?? 0;
      st.sprintTrainSlotIndex = rider.sprintTrainSlotIndex ?? -1;
      st.hasTrailingTrainTeammate = false;

      st.chaseStatus = rider.chaseStatus ?? 'IDLE';
      st.isInActiveChasePaceline =
        st.chaseStatus === 'PACELINE_PULLING' || st.chaseStatus === 'PACELINE_DRAFTING';
      st.isActivelyChasing =
        st.isInActiveChasePaceline || st.chaseStatus === 'FILTERING';
      st.chaseLaneNormX = rider.chaseLaneNormX ?? 0;
      st.chasePeelSide = rider.chasePeelSide ?? 0;
      st.chaseFilterSide = rider.chaseFilterSide ?? 0;
      st.chaseSlotIndex = rider.chaseSlotIndex ?? -1;
      st.hasTrailingChasePacelineMate = false;

      const isSprintTrainPeeling = st.sprintTrainStatus === 'PEELING_OFF';
      const isChasePeeling = st.chaseStatus === 'PEELING_OFF';
      st.isRotatingOff =
        isSprintTrainPeeling ||
        isChasePeeling ||
        (!st.isSprinting &&
          !st.isAttacking &&
          !st.isChasing &&
          st.rotState !== 'WORKING_LINE');
      st.rotateOffTargetRiderId =
        isSprintTrainPeeling || isChasePeeling ? null : (rider.rotateOffTargetRiderId ?? null);
      st.preferredRotateOffSide =
        isSprintTrainPeeling && st.sprintTrainPeelSide !== 0
          ? st.sprintTrainPeelSide
          : isChasePeeling && st.chasePeelSide !== 0
          ? st.chasePeelSide
          : (rider.rotateOffSide ?? 0);

      // In ai.ts, queued paceline followers carry `targetRole: 'pull'` with `pacelinePhase: 'following'`.
      // Strictly mark only the active front puller (never a 2nd+ wheel follower) as exposed wind-facing.
      const isFollowingInPaceline = rider.pacelinePhase === 'following';
      st.isPulling =
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isRotatingOff &&
        (rider.pacelinePhase === 'pulling' ||
          (!isFollowingInPaceline &&
            (rider.groupPosition ?? 1) <= 1 &&
            rider.targetRole === 'pull') ||
          (!isFollowingInPaceline &&
            rider.groupPosition === 1 &&
            rider.targetRole !== 'draft' &&
            rider.targetRole !== 'recover' &&
            effortRatio >= 0.78 &&
            !st.isNeutralized));

      if (st.isPulling) {
        st.wasPullingRecentlySec = 2.5;
      } else {
        st.wasPullingRecentlySec = Math.max(0, st.wasPullingRecentlySec - dt);
      }

      const effPlayerSide = getEffectivePlayerLaneSide(rider);
      const nextSideDir: -1 | 0 | 1 =
        effPlayerSide === 'left' ? -1 : effPlayerSide === 'right' ? 1 : 0;
      if (nextSideDir !== st.prevPlayerLaneSideDir) {
        st.laneTargetCooldownSec = 0;
        st.draftStickTimerSec = 0;
        st.passTargetId = null;
        st.passSide = 0;
        st.forceWakeSearch = true;
        st.prevPlayerLaneSideDir = nextSideDir;
      }
      st.playerLaneSideDir = nextSideDir;

      st.leaderProtectJobCode =
        rider.teamRole === 'leader'
          ? 1
          : rider.teamRole === 'secondary-leader'
          ? 2
          : rider.teamRole === 'third-leader'
          ? 3
          : 0;
      st.protectStageJobCode =
        rider.stageJob === 'protect-leader'
          ? 1
          : rider.stageJob === 'protect-secondary'
          ? 2
          : rider.stageJob === 'protect-third'
          ? 3
          : 0;
      st.isHealthyForProtectWheel =
        rider.teamRole === 'domestique' &&
        !rider.hasFinished &&
        !rider.isBonked &&
        rider.targetRole !== 'recover' &&
        !rider.isPullOrderRecovering;
      st.isProtectWheelEligible =
        !st.isAttacking &&
        !st.isChasing &&
        !st.isSprinting &&
        !st.isPulling &&
        isLeaderEligibleForProtectWheel(rider);
      st.protectTargetIdx = -1;
      st.protectTargetKey = null;

      // Strict finish & Sprint/KOM banner offset taper (never shift riders near banners or finish)
      let env =
        totalDistM > 0
          ? clamp((totalDistM - st.smoothBaseDistM - 15) / (FINISH_OFFSET_FADE_M - 15), 0, 1)
          : 1;
      for (let b = 0; b < bannerCount; b++) {
        const bd = bannerDistsM![b];
        if (!Number.isFinite(bd)) continue;
        const dBanner = Math.abs(bd - st.smoothBaseDistM);
        if (dBanner < BANNER_OFFSET_FADE_M) {
          const bEnv = clamp((dBanner - 10) / (BANNER_OFFSET_FADE_M - 10), 0, 1);
          if (bEnv < env) env = bEnv;
        }
      }
      if (!Number.isNaN(st.contestingBannerDistM)) {
        const dBanner = Math.abs(st.contestingBannerDistM - st.smoothBaseDistM);
        if (dBanner < BANNER_OFFSET_FADE_M) {
          const bEnv = clamp((dBanner - 10) / (BANNER_OFFSET_FADE_M - 10), 0, 1);
          if (bEnv < env) env = bEnv;
        }
      }
      st.offsetEnvelope = env;

      // Dynamic usable road half-width with 35m look-ahead so packs funnel smoothly before narrow cobbles
      let usableHalfW = ROAD_USABLE_HALF_WIDTH_M;
      if (sampleUsableHalfWidthM) {
        const wNow = sampleUsableHalfWidthM(st.smoothBaseDistM);
        const wMid = sampleUsableHalfWidthM(st.smoothBaseDistM + 18.0);
        const wFar = sampleUsableHalfWidthM(st.smoothBaseDistM + 35.0);
        const wMin = Math.min(wNow, wMid, wFar);
        if (Number.isFinite(wMin)) {
          usableHalfW = clamp(wMin, 1.35, ROAD_USABLE_HALF_WIDTH_M);
        }
      }
      st.usableHalfWidthM = usableHalfW;

      // Two-way split-lane bounds: [minLaneM .. maxLaneM] ramps from [-3.15 .. +3.15] to [+0.48 .. +3.15]
      const twoWayBlend = clamp(spline.sampleTwoWayBlend(st.smoothBaseDistM), 0, 1);
      const widthScale = usableHalfW / ROAD_USABLE_HALF_WIDTH_M;
      const minLaneM =
        (-ROAD_USABLE_HALF_WIDTH_M + (0.48 - -ROAD_USABLE_HALF_WIDTH_M) * twoWayBlend) * widthScale;
      const maxLaneM = usableHalfW;
      const corridorCenterM = 0.5 * (minLaneM + maxLaneM);
      const corridorHalfSpanM = Math.max(0.42, 0.5 * (maxLaneM - minLaneM));

      st.twoWayBlend = twoWayBlend;
      st.minLaneM = minLaneM;
      st.maxLaneM = maxLaneM;
      st.corridorCenterM = corridorCenterM;
      st.corridorHalfSpanM = corridorHalfSpanM;

      if (!st.hasRenderedOnce && twoWayBlend > 0.01) {
        const mappedInit = clamp(
          corridorCenterM + (st.laneM / ROAD_USABLE_HALF_WIDTH_M) * (corridorHalfSpanM * 0.8),
          minLaneM + 0.12,
          maxLaneM - 0.12
        );
        st.laneM = mappedInit;
        st.renderLaneM = mappedInit;
        st.preSepLaneM = mappedInit;
        st.targetLaneM = mappedInit;
      }

      // Force A: Precomputed Minimum-Curvature Racing Line (Outside -> Inside Apex -> Outside)
      const lineLookaheadM = clamp(speedMps * 0.85, 6.0, 15.0);
      const roadCurvNow = spline.sampleRoadCurvature(st.smoothBaseDistM);
      const roadCurvAhead = spline.sampleRoadCurvature(st.smoothBaseDistM + lineLookaheadM);
      const roadCurvFar = spline.sampleRoadCurvature(st.smoothBaseDistM + 26.0);
      const idealOffAhead = spline.sampleIdealLateralOffset(st.smoothBaseDistM + lineLookaheadM);
      st.grade = Number.isFinite(rider.currentGradient)
        ? rider.currentGradient
        : spline.sampleGrade(st.smoothBaseDistM + 12.0);

      const speedFactor = clamp((speedMps - 3.0) / 11.0, 0.25, 1.0);
      const peakBendCurv = Math.max(
        Math.abs(roadCurvNow),
        Math.abs(roadCurvAhead),
        Math.abs(roadCurvFar)
      );
      // Activates strongly when approaching bends (|roadCurvature| > 0.008), scaling with severity & speed
      const cornerSeverity = clamp((peakBendCurv - 0.008) / 0.016, 0, 1) * speedFactor;
      const gentleBendScale = clamp((peakBendCurv - 0.0015) / 0.0065, 0, 1) * speedFactor;
      const racingLineScale = Math.max(cornerSeverity, gentleBendScale * 0.85);
      const corridorRatio = corridorHalfSpanM / Math.max(0.5, usableHalfW);

      const clampedIdealLine = clamp(
        corridorCenterM + idealOffAhead * corridorRatio,
        minLaneM + 0.12,
        maxLaneM - 0.12
      );
      const curv30 = spline.sampleRoadCurvature(st.smoothBaseDistM + CORNER_LOOKAHEAD_MIN_M);
      const curv40 = spline.sampleRoadCurvature(st.smoothBaseDistM + CORNER_LOOKAHEAD_MID_M);
      const curv50 = spline.sampleRoadCurvature(st.smoothBaseDistM + CORNER_LOOKAHEAD_MAX_M);
      let lookaheadCornerCurv = curv30;
      if (Math.abs(curv40) > Math.abs(lookaheadCornerCurv)) lookaheadCornerCurv = curv40;
      if (Math.abs(curv50) > Math.abs(lookaheadCornerCurv)) lookaheadCornerCurv = curv50;

      st.idealLineOffsetM = clampedIdealLine;
      st.cornerSeverity = cornerSeverity;
      st.lookaheadCornerCurv = lookaheadCornerCurv;
      st.apexLineM = clamp(
        corridorCenterM + (clampedIdealLine - corridorCenterM) * racingLineScale,
        minLaneM + 0.12,
        maxLaneM - 0.12
      );
      st.prevLaneM = st.laneM;
    }

    // Mark active sprint train & chase paceline riders whose rear wheel is claimed by a nearby trailing mate
    // so passive peloton riders don't steer into intermediate 0.4m gaps inside the train/paceline.
    let hasActiveSprintTrainRider = false;
    let hasActiveChaseCoalitionRider = false;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      if (st.isInActiveSprintTrain) {
        hasActiveSprintTrainRider = true;
      }
      if (st.isActivelyChasing) {
        hasActiveChaseCoalitionRider = true;
      }
      if (st.isInActiveSprintTrain && st.sprintTrainSlotIndex > 0 && st.followTargetId) {
        const aheadSt = this.stateMap.get(st.followTargetId);
        if (
          aheadSt &&
          aheadSt.lastSeenFrame === this.frameCounter &&
          !aheadSt.effectiveRotatingOff &&
          aheadSt.smoothBaseDistM - st.smoothBaseDistM >= -0.4 &&
          aheadSt.smoothBaseDistM - st.smoothBaseDistM <= 8.5
        ) {
          aheadSt.hasTrailingTrainTeammate = true;
        }
      }
      if (st.isInActiveChasePaceline && st.chaseSlotIndex > 0 && st.followTargetId) {
        const aheadSt = this.stateMap.get(st.followTargetId);
        if (
          aheadSt &&
          aheadSt.lastSeenFrame === this.frameCounter &&
          !aheadSt.effectiveRotatingOff &&
          aheadSt.smoothBaseDistM - st.smoothBaseDistM >= -0.4 &&
          aheadSt.smoothBaseDistM - st.smoothBaseDistM <= 5.5
        ) {
          aheadSt.hasTrailingChasePacelineMate = true;
        }
      }
    }

    // Sort active indices ascending by smoothBaseDistM (with deterministic tie-breaking)
    this.sortIndicesByBaseDist(count);
    for (let r = 0; r < count; r++) {
      this.rankOfIndex[this.sortedIndices[r]] = r;
    }

    // -------------------------------------------------------------------------
    // Pass 0.5: Contiguous Group Partitioning, Archetype Classification,
    // Teardrop Envelope & Longitudinal Slot Breathing
    // -------------------------------------------------------------------------
    let gCount = 0;
    let gStart = 0;
    for (let r = 1; r <= count; r++) {
      const split =
        r === count ||
        this.activeStates[this.sortedIndices[r]]!.smoothBaseDistM -
          this.activeStates[this.sortedIndices[r - 1]]!.smoothBaseDistM >
          GROUP_SPLIT_GAP_M;
      if (split) {
        this.groupStartRank[gCount] = gStart;
        this.groupEndRank[gCount] = r;
        for (let k = gStart; k < r; k++) {
          this.groupOfRank[k] = gCount;
        }
        gCount++;
        gStart = r;
      }
    }
    this.groupCount = gCount;

    let hasActivePushOrTrainRider = false;
    for (let g = 0; g < gCount; g++) {
      const start = this.groupStartRank[g];
      const end = this.groupEndRank[g];
      const size = end - start;

      let sumSpeed = 0;
      let sumGrade = 0;
      let anyGroupRide = false;
      let neutralizedCount = 0;
      let frontNonRotIdx = -1;

      for (let r = end - 1; r >= start; r--) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        sumSpeed += st.speedMps;
        sumGrade += st.grade;
        if (st.isGroupRide) anyGroupRide = true;
        if (st.isNeutralized) neutralizedCount++;
        if (
          st.isInActiveSprintTrain ||
          st.isActivelyChasing ||
          st.isPushingThroughTraffic ||
          st.isAttacking ||
          st.isChasing ||
          st.isSprinting ||
          st.playerLaneSideDir !== 0
        ) {
          hasActivePushOrTrainRider = true;
        }
        if (!st.isRotatingOff && st.rotState === 'WORKING_LINE') {
          if (frontNonRotIdx === -1 || st.isPulling) {
            frontNonRotIdx = idx;
          }
        }
      }
      if (frontNonRotIdx === -1) {
        frontNonRotIdx = this.sortedIndices[end - 1];
      }

      const avgSpeed = sumSpeed / size;
      const avgGrade = sumGrade / size;
      const isNeutralizedGroup = !anyGroupRide && neutralizedCount * 2 >= size;

      const frontSt = this.activeStates[frontNonRotIdx]!;
      let archCode = ARCHETYPE_CODE_PELOTON;
      if (frontSt.twoWayBlend > 0.5 && size <= 16) {
        archCode = ARCHETYPE_CODE_PACELINE;
      } else if (isNeutralizedGroup) {
        archCode = ARCHETYPE_CODE_EASY_BUNCH;
      } else if (anyGroupRide) {
        archCode = ARCHETYPE_CODE_PACELINE;
      } else if (avgSpeed < 5.5 && avgGrade < 0.02 && size >= 4) {
        archCode = ARCHETYPE_CODE_EASY_BUNCH;
      } else if (
        size <= 12 ||
        (avgSpeed >= 12.8 && size <= 20) ||
        (avgGrade >= 0.065 && size <= 15)
      ) {
        archCode = ARCHETYPE_CODE_PACELINE;
      }

      const colLane = frontSt.apexLineM;
      const relCol = colLane - frontSt.corridorCenterM;
      const colMinLimit = frontSt.minLaneM + 0.12;
      const colMaxLimit = frontSt.maxLaneM - 0.12;
      // Peel off decisively away from wind/echelon or opposite the working line
      const dropSide: -1 | 1 = resolveRotateOffSide(
        safeCrosswindSkew,
        relCol / Math.max(0.5, frontSt.corridorHalfSpanM)
      );
      const oppSide: -1 | 1 = dropSide === 1 ? -1 : 1;
      const col2Step = frontSt.twoWayBlend > 0.5 ? 0.80 : 0.94;
      const candCol2 = colLane + oppSide * col2Step;
      const col2Side: -1 | 1 =
        candCol2 >= colMinLimit && candCol2 <= colMaxLimit ? oppSide : dropSide;

      this.groupArchetypeCode[g] = archCode;
      this.groupAvgSpeed[g] = avgSpeed;
      this.groupAvgGrade[g] = avgGrade;
      this.groupColumnLane[g] = colLane;
      this.groupDropSide[g] = dropSide;
      this.groupCol2Side[g] = col2Side;
      this.groupFrontPullerIdx[g] = frontNonRotIdx;
      this.groupFrontPullerSpeed[g] = frontSt.speedMps;

      const arch = archetypeFromCode(archCode);
      const isTightPeloton = avgGrade > 0.05 || avgSpeed > 12.8;
      const noseW = 0.45;
      const bellyW = isTightPeloton ? 1.15 : ROAD_USABLE_HALF_WIDTH_M * PACK_SOFT_ENVELOPE_WIDTH_RATIO;
      const tailW = isTightPeloton ? 0.55 : 0.85;

      // Per-rider rank, envelope, effective rotating flag, and offset bounds
      for (let r = end - 1; r >= start; r--) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        const rankFromFront = end - 1 - r;
        const rankFrac = size > 1 ? rankFromFront / (size - 1) : 0;
        const widthRatio = st.corridorHalfSpanM / ROAD_USABLE_HALF_WIDTH_M;

        st.groupIndex = g;
        st.groupSize = size;
        st.archetype = arch;
        st.rankFromFront = rankFromFront;
        st.rankFrac = rankFrac;
        st.targetVisualDistOffsetM = 0;
        st.workingAheadIdx = -1;

        let envW = 0.45;
        if (archCode === ARCHETYPE_CODE_EASY_BUNCH) {
          envW = st.corridorHalfSpanM * PACK_SOFT_ENVELOPE_WIDTH_RATIO;
        } else if (archCode === ARCHETYPE_CODE_PELOTON) {
          const scaledNose = noseW * Math.max(0.65, widthRatio);
          const scaledBelly = bellyW * widthRatio;
          const scaledTail = tailW * widthRatio;
          if (rankFromFront <= 1) {
            envW = scaledNose;
          } else if (rankFrac < 0.08) {
            envW = scaledNose + (scaledBelly - scaledNose) * smoothstep01(rankFrac / 0.08);
          } else if (rankFrac <= 0.68) {
            envW = scaledBelly * (0.90 + 0.10 * Math.sin(((rankFrac - 0.08) / 0.60) * Math.PI));
          } else {
            envW = scaledBelly + (scaledTail - scaledBelly) * smoothstep01((rankFrac - 0.68) / 0.32);
          }
        }
        envW = Math.min(envW, st.corridorHalfSpanM * PACK_SOFT_ENVELOPE_WIDTH_RATIO);
        if (st.twoWayBlend > 0.5) {
          // Tighten pack width to 1-2 abreast inside right-hand corridor on two-way sections
          envW = Math.min(envW, Math.max(0.45, st.corridorHalfSpanM - 0.18));
        }
        st.envelopeHalfWidthM = envW;

        const implicitRotateOff =
          !st.hasExplicitRotState &&
          archCode === ARCHETYPE_CODE_PACELINE &&
          size >= 3 &&
          !st.isPulling &&
          !st.isAttacking &&
          !st.isChasing &&
          !st.isSprinting &&
          st.wasPullingRecentlySec > 0 &&
          rankFromFront <= 2 &&
          frontSt.speedMps - st.speedMps > 0.6;
        st.effectiveRotatingOff = st.isRotatingOff || implicitRotateOff;
        if (st.effectiveRotatingOff) {
          if (st.preferredRotateOffSide !== 0) {
            st.dropBackSide = st.preferredRotateOffSide;
          } else if (st.dropBackSide === 0) {
            st.dropBackSide = dropSide;
          }
        } else {
          st.dropBackSide = 0;
        }

        st.isMovingUp =
          !st.effectiveRotatingOff &&
          !st.isSprinting &&
          !st.isAttacking &&
          (st.isIntentionalMovingUp ||
            st.isChasing ||
            st.passTargetId !== null ||
            st.hasBrokenOut ||
            st.playerLaneSideDir !== 0 ||
            st.sprintTrainStatus === 'FORMING_TRAIN' ||
            (st.isPulling && st.rankFromFront > 0) ||
            (st.speedMps - avgSpeed >= 0.45 && !st.isWheelLocked) ||
            st.accelMps2 >= WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2);

        const env = st.offsetEnvelope;
        let maxNeg = 0.45 * env;
        let maxPos = 0.45 * env;
        if (st.isSprinting || st.isAttacking || st.isChasing) {
          maxNeg = 0.20 * env;
          maxPos = 0.15 * env;
        } else if (archCode === ARCHETYPE_CODE_PACELINE) {
          maxNeg = PACELINE_MAX_NEG_OFFSET_M * env;
          maxPos = PACELINE_MAX_POS_OFFSET_M * env;
        } else if (archCode === ARCHETYPE_CODE_PELOTON) {
          const noseMaxNeg =
            st.rankFromFront >= 1 && st.rankFromFront <= 2 && !st.isPulling
              ? PELOTON_NOSE_MAX_NEG_OFFSET_M
              : PELOTON_MAX_NEG_OFFSET_M;
          maxNeg = noseMaxNeg * env;
          maxPos = PELOTON_MAX_POS_OFFSET_M * env;
        }
        st.maxNegOffsetM = maxNeg;
        st.maxPosOffsetM = maxPos;
        st.maxOffsetM = maxNeg > maxPos ? maxNeg : maxPos;
      }

      // Resolve furthest-up-the-road same-group protecting domestique for each eligible leader
      for (let r = start; r < end; r++) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        if (!st.isProtectWheelEligible || st.leaderProtectJobCode === 0) continue;
        for (let r2 = end - 1; r2 > r; r2--) {
          const cIdx = this.sortedIndices[r2];
          const cSt = this.activeStates[cIdx]!;
          if (
            cSt.teamKey === st.teamKey &&
            cSt.protectStageJobCode === st.leaderProtectJobCode &&
            cSt.isHealthyForProtectWheel &&
            !cSt.effectiveRotatingOff &&
            cSt.smoothBaseDistM - st.smoothBaseDistM > 0.35
          ) {
            st.protectTargetIdx = cIdx;
            st.protectTargetKey = cSt.riderKey;
            break;
          }
        }
      }

      // Longitudinal slot breathing (front-to-back within this contiguous group)
      let backWorkingDist = Infinity;
      let backWorkingLane = colLane;
      let workingCount = 0;

      if (archCode === ARCHETYPE_CODE_PACELINE) {
        let colAIdx = -1;
        let colATailDist = Infinity;
        let colBIdx = -1;
        let colBTailDist = Infinity;

        for (let r = end - 1; r >= start; r--) {
          const idx = this.sortedIndices[r];
          const st = this.activeStates[idx]!;
          if (st.effectiveRotatingOff || st.isAttacking || st.isChasing || st.isSprinting) {
            st.pacelineCol = 0;
            st.workingAheadIdx = -1;
            st.targetVisualDistOffsetM = 0;
            continue;
          }

          if (colAIdx === -1) {
            // Check whether next working rider behind is closely bunched (< 2.15m)
            let hasBunchedFollower = false;
            for (let nr = r - 1; nr >= start; nr--) {
              const nSt = this.activeStates[this.sortedIndices[nr]]!;
              if (nSt.effectiveRotatingOff || nSt.isAttacking || nSt.isChasing || nSt.isSprinting) continue;
              if (st.smoothBaseDistM - nSt.smoothBaseDistM < 2.15) {
                hasBunchedFollower = true;
              }
              break;
            }
            st.pacelineCol = 0;
            st.workingAheadIdx = -1;
            st.targetVisualDistOffsetM = hasBunchedFollower
              ? Math.min(0.45, st.maxPosOffsetM)
              : 0;
            colAIdx = idx;
            colATailDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
          } else {
            // If an outside rider is overlapping alongside a tight wheel-holder (<0.9m gap) locked
            // directly onto colA's wheel, keep the outside rider in Column B so they cannot steal colA.
            const colASt = this.activeStates[colAIdx]!;
            let blockedByTightWheelHolder = false;
            if (
              !(st.isWheelLocked && st.wheelLockLeaderId === colASt.riderKey) &&
              Math.abs(st.laneM - colASt.laneM) > 0.65
            ) {
              for (let nr = r - 1; nr >= start; nr--) {
                const nSt = this.activeStates[this.sortedIndices[nr]]!;
                if (colASt.smoothBaseDistM - nSt.smoothBaseDistM > BIKE_LENGTH + WHEEL_LOCK_3D_GAP_STEAL_M) {
                  break;
                }
                if (
                  nSt.isWheelLocked &&
                  nSt.wheelLockLeaderId === colASt.riderKey &&
                  Math.abs(nSt.laneM - colASt.laneM) <= 0.65 &&
                  colASt.smoothBaseDistM - nSt.smoothBaseDistM - BIKE_LENGTH < WHEEL_LOCK_3D_GAP_STEAL_M
                ) {
                  blockedByTightWheelHolder = true;
                  break;
                }
              }
            }

            if (blockedByTightWheelHolder) {
              st.pacelineCol = 1;
              if (colBIdx === -1) {
                st.workingAheadIdx = -1;
                st.targetVisualDistOffsetM = 0;
                colBIdx = idx;
                colBTailDist = st.smoothBaseDistM;
              } else {
                const wantB = colBTailDist - PACELINE_SLOT_SPACING_M;
                const neededOffB = wantB - st.smoothBaseDistM;
                st.workingAheadIdx = colBIdx;
                st.targetVisualDistOffsetM =
                  neededOffB >= 0
                    ? 0
                    : clamp(neededOffB, -st.maxNegOffsetM, st.maxPosOffsetM);
                colBIdx = idx;
                colBTailDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
              }
            } else {
              const wantA = colATailDist - PACELINE_SLOT_SPACING_M;
              const neededOffA = wantA - st.smoothBaseDistM;
              if (neededOffA >= 0) {
                // Already spaced cleanly behind Col A tail
                st.pacelineCol = 0;
                st.workingAheadIdx = colAIdx;
                st.targetVisualDistOffsetM = 0;
                colAIdx = idx;
                colATailDist = st.smoothBaseDistM;
              } else {
                const fitThresholdA =
                  st.pacelineCol === 1 ? -st.maxNegOffsetM + 0.45 : -st.maxNegOffsetM;
                const forceSingleFile = size <= 8;
                if (
                  forceSingleFile ||
                  (neededOffA >= fitThresholdA && st.offsetEnvelope > 0.01)
                ) {
                  // Keep 2-8 rider working pacelines strictly single-file on Column A (never split side-by-side)
                  st.pacelineCol = 0;
                  st.workingAheadIdx = colAIdx;
                  st.targetVisualDistOffsetM =
                    st.offsetEnvelope > 0.01
                      ? clamp(neededOffA, -st.maxNegOffsetM, st.maxPosOffsetM)
                      : 0;
                  colAIdx = idx;
                  colATailDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
                } else {
                  // Dense 9+ rider Column A longitudinal budget exhausted -> organize cleanly into Column B
                  st.pacelineCol = 1;
                  if (colBIdx === -1) {
                    st.workingAheadIdx = colAIdx;
                    st.targetVisualDistOffsetM = 0;
                    colBIdx = idx;
                    colBTailDist = st.smoothBaseDistM;
                  } else {
                    const wantB = colBTailDist - PACELINE_SLOT_SPACING_M;
                    const neededOffB = wantB - st.smoothBaseDistM;
                    st.workingAheadIdx = colBIdx;
                    st.targetVisualDistOffsetM =
                      neededOffB >= 0
                        ? 0
                        : clamp(neededOffB, -st.maxNegOffsetM, st.maxPosOffsetM);
                    colBIdx = idx;
                    colBTailDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
                  }
                }
              }
            }
          }

          const targetDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
          if (targetDist < backWorkingDist) {
            backWorkingDist = targetDist;
            backWorkingLane = st.laneM;
          }
          workingCount++;
        }
      } else if (archCode === ARCHETYPE_CODE_PELOTON) {
        let noseLastDist = Infinity;
        let tailLastDist = Infinity;

        for (let r = end - 1; r >= start; r--) {
          const idx = this.sortedIndices[r];
          const st = this.activeStates[idx]!;
          if (st.effectiveRotatingOff || st.isAttacking || st.isChasing || st.isSprinting) {
            st.pacelineCol = 0;
            continue;
          }
          st.pacelineCol = 0;

          if (st.rankFromFront <= 2) {
            if (noseLastDist < Infinity) {
              const dBase = noseLastDist - st.smoothBaseDistM;
              if (dBase < PACELINE_SLOT_SPACING_M) {
                const needed = noseLastDist - PACELINE_SLOT_SPACING_M - st.smoothBaseDistM;
                if (needed >= -st.maxNegOffsetM - 0.65 && st.offsetEnvelope > 0.01) {
                  st.targetVisualDistOffsetM = clamp(needed, -st.maxNegOffsetM, st.maxPosOffsetM);
                }
              }
            }
            noseLastDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
          } else if (st.rankFrac >= 0.68) {
            if (tailLastDist < Infinity) {
              const dBase = tailLastDist - st.smoothBaseDistM;
              if (dBase < PACELINE_SLOT_SPACING_M) {
                const needed = tailLastDist - PACELINE_SLOT_SPACING_M - st.smoothBaseDistM;
                if (needed >= -st.maxNegOffsetM - 0.35 && st.offsetEnvelope > 0.01) {
                  st.targetVisualDistOffsetM = clamp(needed, -st.maxNegOffsetM, st.maxPosOffsetM);
                }
              }
            }
            tailLastDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
          }

          const targetDist = st.smoothBaseDistM + st.targetVisualDistOffsetM;
          if (targetDist < backWorkingDist) {
            backWorkingDist = targetDist;
            backWorkingLane = st.laneM;
          }
          workingCount++;
        }
      } else {
        // Easy bunch: keep minimal working tracking for rotating riders
        for (let r = end - 1; r >= start; r--) {
          const idx = this.sortedIndices[r];
          const st = this.activeStates[idx]!;
          st.pacelineCol = 0;
          if (!st.effectiveRotatingOff && !st.isAttacking && !st.isChasing && !st.isSprinting) {
            if (st.smoothBaseDistM < backWorkingDist) {
              backWorkingDist = st.smoothBaseDistM;
              backWorkingLane = st.laneM;
            }
            workingCount++;
          }
        }
      }

      this.groupBackWorkingDist[g] = backWorkingDist;
      this.groupBackWorkingLane[g] = backWorkingLane;
      this.groupWorkingCount[g] = workingCount;
    }

    // Apply damped longitudinal slot breathing offset and update visualDistM for all riders.
    // Never hard-clamp current visualDistOffsetM to a suddenly tightened budget (e.g. moving up to
    // the front, starting a surge/pull, or shifting formation); let it glide smoothly into bounds.
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const clampedTarget = clamp(
        st.targetVisualDistOffsetM,
        -st.maxNegOffsetM,
        st.maxPosOffsetM
      );
      const minBound = Math.min(-st.maxNegOffsetM, st.visualDistOffsetM);
      const maxBound = Math.max(st.maxPosOffsetM, st.visualDistOffsetM);
      st.visualDistOffsetM = clamp(
        st.visualDistOffsetM + (clampedTarget - st.visualDistOffsetM) * slotAlpha,
        minBound,
        maxBound
      );
      st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
    }

    // Re-sort strictly by realized visualDistM before upstream wake scans & Pass 1
    this.sortIndicesByVisualDist(count);
    for (let r = 0; r < count; r++) {
      const idx = this.sortedIndices[r];
      this.rankOfIndex[idx] = r;
      this.groupOfRank[r] = this.activeStates[idx]!.groupIndex;
    }

    // -------------------------------------------------------------------------
    // Pass 1: 2-Column Paceline Discipline, 9-Candidate Aero-Gradient Draft-Seeking
    //         & Force C Clean Overtake Channels
    // -------------------------------------------------------------------------
    for (let rank = 0; rank < count; rank++) {
      const idx = this.sortedIndices[rank];
      const st = this.activeStates[idx]!;
      const g = st.groupIndex;
      const archCode = this.groupArchetypeCode[g];
      const colLane = this.groupColumnLane[g];
      const col2Side = this.groupCol2Side[g];
      const frontPullerIdx = this.groupFrontPullerIdx[g];
      const frontPullerState =
        frontPullerIdx >= 0 ? this.activeStates[frontPullerIdx]! : null;
      const frontPullerKey =
        frontPullerState && !frontPullerState.effectiveRotatingOff
          ? frontPullerState.riderKey
          : null;
      const weave = Math.sin(this.clockSec * st.weaveFreq + st.weavePhase) * 0.05;

      const usableW = st.usableHalfWidthM;
      const minLane = st.minLaneM;
      const maxLane = st.maxLaneM;
      const edgeSafeMin = Math.min(maxLane - 0.14, minLane + 0.14);
      const edgeSafeMax = Math.max(edgeSafeMin, maxLane - 0.14);

      // Soft ~60% pack band centered on current racingLineX, cleanly apex-clamped against road boundaries
      const racingLineX = archCode === ARCHETYPE_CODE_PACELINE ? colLane : st.apexLineM;
      const roadSpanHalf = Math.max(0.42, 0.5 * (maxLane - minLane));
      const bandHalfW = clamp(
        st.envelopeHalfWidthM,
        0.25,
        Math.min(roadSpanHalf, st.corridorHalfSpanM * PACK_SOFT_ENVELOPE_WIDTH_RATIO)
      );
      const bandCenter = clamp(racingLineX, minLane + bandHalfW, maxLane - bandHalfW);
      const envMin = bandCenter - bandHalfW;
      const envMax = bandCenter + bandHalfW;
      const isDraftingOrCruising =
        !st.isMovingUp &&
        !st.isPulling &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isSprinting &&
        !st.effectiveRotatingOff &&
        st.sprintTrainStatus !== 'FORMING_TRAIN' &&
        st.sprintTrainStatus !== 'PEELING_OFF';
      st.isDraftingOrCruising = isDraftingOrCruising;
      st.envMinM = envMin;
      st.envMaxM = envMax;

      const sideOuterTargetM =
        st.playerLaneSideDir !== 0
          ? clamp(
              st.corridorCenterM +
                st.playerLaneSideDir *
                  Math.min(2.35, Math.max(1.25, st.corridorHalfSpanM * 0.88)),
              edgeSafeMin,
              edgeSafeMax
            )
          : st.corridorCenterM;

      let desiredLane = clamp(
        bandCenter + st.slotFrac * bandHalfW * 0.55 + st.personalBiasM * 0.3 + weave,
        envMin,
        envMax
      );

      if (st.sprintTrainStatus === 'PEELING_OFF') {
        // Sprint Train clean peel-off: swing decisively away from laneX toward nearest road edge
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const peelSide = st.sprintTrainPeelSide !== 0 ? st.sprintTrainPeelSide : (st.sprintTrainLaneNormX <= 0 ? -1 : 1);
        const edgeLaneM = peelSide < 0 ? edgeSafeMin : edgeSafeMax;
        desiredLane = clamp(edgeLaneM, minLane, maxLane);
        st.targetLaneM = desiredLane;
        continue;
      }

      if (st.sprintTrainStatus === 'LAUNCHING') {
        // Full Sprint Launch: immediately break draft-lock and step cleanly into open air around any
        // rider directly ahead (including a peeling lead-out or slower pack) so Blocked Power Governor never clamps!
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        let hasBlockerAhead = false;
        let nearestBlockerLaneM = st.laneM;
        let nearestBlockerDistM = Infinity;
        let leftDensity = 0;
        let rightDensity = 0;

        for (let r2 = rank + 1; r2 < count; r2++) {
          const otherIdx = this.sortedIndices[r2];
          const otherSt = this.activeStates[otherIdx]!;
          const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
          if (dz > 8.0) break;
          if (dz < 0.35 || otherSt.sprintTrainStatus === 'PEELING_OFF' || otherSt.effectiveRotatingOff) {
            continue;
          }
          const dx = otherSt.laneM - st.laneM;
          if (Math.abs(dx) <= 0.90 && dz < nearestBlockerDistM) {
            hasBlockerAhead = true;
            nearestBlockerDistM = dz;
            nearestBlockerLaneM = otherSt.laneM;
          }
          if (dx < -0.25 && dx > -2.4) leftDensity += 1;
          else if (dx > 0.25 && dx < 2.4) rightDensity += 1;
        }

        if (hasBlockerAhead) {
          const spaceLeft = nearestBlockerLaneM - edgeSafeMin;
          const spaceRight = edgeSafeMax - nearestBlockerLaneM;
          let launchSide: -1 | 1;
          if (spaceLeft < 1.15 && spaceRight >= 1.15) {
            launchSide = 1;
          } else if (spaceRight < 1.15 && spaceLeft >= 1.15) {
            launchSide = -1;
          } else if (leftDensity !== rightDensity) {
            launchSide = leftDensity < rightDensity ? -1 : 1;
          } else {
            launchSide = spaceRight >= spaceLeft ? 1 : -1;
          }
          desiredLane = clamp(nearestBlockerLaneM + launchSide * 1.35, edgeSafeMin, edgeSafeMax);
        } else {
          // Clear road ahead: hold straight sprinting line cleanly to the finish
          desiredLane = clamp(st.laneM, edgeSafeMin, edgeSafeMax);
        }
        st.targetLaneM = desiredLane;
        continue;
      }

      if (
        st.sprintTrainStatus === 'FORMING_TRAIN' ||
        st.sprintTrainStatus === 'IN_TRAIN' ||
        st.sprintTrainStatus === 'WHEEL_SURFING'
      ) {
        // Decoupled Virtual Lane Anchor targeting (3D synced to 2D normX)
        const trainLaneM = clamp(
          st.corridorCenterM + st.sprintTrainLaneNormX * Math.min(2.75, st.corridorHalfSpanM * 0.90),
          edgeSafeMin,
          edgeSafeMax
        );
        if (st.sprintTrainStatus === 'FORMING_TRAIN' && st.sprintTrainFilterSide !== 0) {
          // Step 1 Outside Filtering: break draft and step cleanly clear (>= 1.25m) of the blocked train lane
          // (such as passing the Protected Sprinter), biasing away from closing inside curbs (30-50m lookahead).
          st.draftLeaderId = null;
          st.draftStickTimerSec = 0;
          const cornerForced = Math.abs(st.lookaheadCornerCurv) > 0.0025;
          let effectiveFilterSide: -1 | 1 = cornerForced
            ? st.lookaheadCornerCurv > 0
              ? -1
              : 1
            : st.sprintTrainFilterSide;
          const preferredEdgeM = effectiveFilterSide < 0 ? edgeSafeMin : edgeSafeMax;
          const altEdgeM = effectiveFilterSide < 0 ? edgeSafeMax : edgeSafeMin;
          if (
            !cornerForced &&
            Math.abs(preferredEdgeM - trainLaneM) < 1.15 &&
            Math.abs(altEdgeM - trainLaneM) > Math.abs(preferredEdgeM - trainLaneM) + 0.45
          ) {
            effectiveFilterSide = effectiveFilterSide < 0 ? 1 : -1;
          }
          const passLaneM = clamp(
            trainLaneM + effectiveFilterSide * Math.max(1.30, Math.abs((effectiveFilterSide < 0 ? edgeSafeMin : edgeSafeMax) - trainLaneM) * 0.85),
            edgeSafeMin,
            edgeSafeMax
          );
          desiredLane = clamp(passLaneM, minLane, maxLane);
        } else if (st.sprintTrainSlotIndex > 0 && st.followTargetId) {
          // Firm Wheel-Lock Steering: lock trailing train slots & wheel-surfers directly onto slotIndex - 1's rear wheel
          // up to ~9.0m so lead-out dodging through pack traffic carries the sprinter cleanly along with them.
          // If a slower non-train intruder gets wedged directly between st and aheadSt, slip smoothly around their tire.
          const aheadSt = this.stateMap.get(st.followTargetId);
          const dAhead = aheadSt ? aheadSt.visualDistM - st.visualDistM : Infinity;
          if (
            aheadSt &&
            aheadSt.lastSeenFrame === this.frameCounter &&
            !aheadSt.effectiveRotatingOff &&
            dAhead >= -1.2 &&
            dAhead <= 9.0
          ) {
            st.draftLeaderId = aheadSt.riderKey;
            st.draftLeaderIdx = aheadSt.activeIdx;
            const aheadPredLane = clamp(
              aheadSt.laneM + aheadSt.laneVelMps * 0.22,
              edgeSafeMin,
              edgeSafeMax
            );
            let baseWheelLane = aheadPredLane * 0.94 + trainLaneM * 0.06;
            if (dAhead > 0.6) {
              for (let r2 = rank + 1; r2 < count; r2++) {
                const otherSt = this.activeStates[this.sortedIndices[r2]]!;
                const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
                if (dz >= dAhead - 0.12) break;
                if (dz < 0.35 || otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
                  continue;
                }
                if (st.teamKey !== '' && otherSt.teamKey === st.teamKey && otherSt.isInActiveSprintTrain) {
                  continue;
                }
                if (
                  dz >= 0.45 &&
                  Math.abs(otherSt.laneM - st.laneM) <= 0.48 &&
                  Math.abs(otherSt.laneM - baseWheelLane) <= 0.42 &&
                  otherSt.speedMps <= aheadSt.speedMps + 0.25
                ) {
                  const spaceLeft = otherSt.laneM - edgeSafeMin;
                  const spaceRight = edgeSafeMax - otherSt.laneM;
                  // Always prefer passing a wedged intruder on aheadSt's predicted trajectory side so we stay on-wheel
                  const prefSide: -1 | 1 =
                    Math.abs(aheadPredLane - otherSt.laneM) > 0.08
                      ? aheadPredLane >= otherSt.laneM
                        ? 1
                        : -1
                      : Math.abs(trainLaneM - otherSt.laneM) > 0.15
                      ? trainLaneM >= otherSt.laneM
                        ? 1
                        : -1
                      : st.sprintTrainLaneNormX < 0
                      ? -1
                      : 1;
                  const passSide: -1 | 1 =
                    (prefSide < 0 ? spaceLeft : spaceRight) >= 0.62
                      ? prefSide
                      : spaceRight >= spaceLeft
                      ? 1
                      : -1;
                  baseWheelLane = clamp(otherSt.laneM + passSide * 0.52, edgeSafeMin, edgeSafeMax);
                  break;
                }
              }
            }
            desiredLane = clamp(baseWheelLane, minLane, maxLane);
          } else {
            desiredLane = clamp(trainLaneM, minLane, maxLane);
          }
        } else if (
          st.sprintTrainSlotIndex === 0 &&
          (st.sprintTrainStatus === 'FORMING_TRAIN' || st.sprintTrainStatus === 'IN_TRAIN')
        ) {
          // Front-puller active traffic avoidance: scan up to 5.5m ahead for slower non-teammate
          // traffic in the train's lane and smoothly steer around them before the Blocked Power
          // Governor can stall the whole train, while keeping corner lookahead safety intact.
          let hasBlockerAhead = false;
          let nearestBlockerLaneM = trainLaneM;
          let nearestBlockerDistM = Infinity;
          let leftDensity = 0;
          let rightDensity = 0;

          for (let r2 = rank + 1; r2 < count; r2++) {
            const otherIdx = this.sortedIndices[r2];
            const otherSt = this.activeStates[otherIdx]!;
            const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
            if (dz > 5.5) break;
            if (dz < 0.35 || otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
              continue;
            }
            // Ignore own train teammates
            if (st.teamKey !== '' && otherSt.teamKey === st.teamKey && otherSt.isInActiveSprintTrain) {
              continue;
            }
            const dxFromLane = otherSt.laneM - trainLaneM;
            const dxFromSelf = otherSt.laneM - st.laneM;
            const blocksPath = Math.abs(dxFromLane) <= 0.85 || Math.abs(dxFromSelf) <= 0.85;
            if (blocksPath && dz < nearestBlockerDistM) {
              hasBlockerAhead = true;
              nearestBlockerDistM = dz;
              nearestBlockerLaneM = otherSt.laneM;
            }
            if (dxFromSelf < -0.25 && dxFromSelf > -2.3) leftDensity += 1;
            else if (dxFromSelf > 0.25 && dxFromSelf < 2.3) rightDensity += 1;
          }

          if (hasBlockerAhead) {
            st.draftLeaderId = null;
            st.draftStickTimerSec = 0;
            const spaceLeft = nearestBlockerLaneM - edgeSafeMin;
            const spaceRight = edgeSafeMax - nearestBlockerLaneM;
            const cornerForced = Math.abs(st.lookaheadCornerCurv) > 0.0025;
            const cornerOutsideDir: -1 | 1 = st.lookaheadCornerCurv > 0 ? -1 : 1;
            let passSide: -1 | 1;
            if (cornerForced && (cornerOutsideDir < 0 ? spaceLeft : spaceRight) >= 1.15) {
              passSide = cornerOutsideDir;
            } else if (spaceLeft < 1.15 && spaceRight >= 1.15) {
              passSide = 1;
            } else if (spaceRight < 1.15 && spaceLeft >= 1.15) {
              passSide = -1;
            } else if (leftDensity !== rightDensity) {
              passSide = leftDensity < rightDensity ? -1 : 1;
            } else {
              // Prefer steering toward the train's open outer edge when clearance permits
              const gutterSide: -1 | 1 = st.sprintTrainLaneNormX < 0 ? -1 : 1;
              const gutterSpace = gutterSide < 0 ? spaceLeft : spaceRight;
              passSide = gutterSpace >= 1.15 ? gutterSide : spaceRight >= spaceLeft ? 1 : -1;
            }
            desiredLane = clamp(nearestBlockerLaneM + passSide * 1.22, edgeSafeMin, edgeSafeMax);
          } else {
            desiredLane = clamp(trainLaneM, minLane, maxLane);
          }
        } else {
          // Step 2 Slot In / Locked in Train / Wheel Surfing holding virtual corridor
          desiredLane = clamp(trainLaneM, minLane, maxLane);
        }
        st.targetLaneM = desiredLane;
        continue;
      }

      // Multi-Team ChaseCoalition 3D outside filtering, front-puller traffic avoidance, wheel lock & peel-off
      if (st.chaseStatus === 'PEELING_OFF') {
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const peelSide = st.chasePeelSide !== 0 ? st.chasePeelSide : st.laneM < st.corridorCenterM ? -1 : 1;
        const edgeLaneM = peelSide < 0 ? edgeSafeMin : edgeSafeMax;
        desiredLane = clamp(edgeLaneM, minLane, maxLane);
        st.targetLaneM = desiredLane;
        continue;
      }

      if (st.isActivelyChasing) {
        const chaseLaneM = clamp(
          st.corridorCenterM + st.chaseLaneNormX * Math.min(2.75, st.corridorHalfSpanM * 0.90),
          edgeSafeMin,
          edgeSafeMax
        );
        if (st.chaseFilterSide !== 0) {
          // Reuse Sprint Train's 3D outside-filtering steering toward nearest open road edge (with 30-50m corner lookahead)
          st.draftLeaderId = null;
          st.draftStickTimerSec = 0;
          const cornerForced = Math.abs(st.lookaheadCornerCurv) > 0.0025;
          let effectiveFilterSide: -1 | 1 = cornerForced
            ? st.lookaheadCornerCurv > 0
              ? -1
              : 1
            : st.chaseFilterSide;
          const preferredEdgeM = effectiveFilterSide < 0 ? edgeSafeMin : edgeSafeMax;
          const altEdgeM = effectiveFilterSide < 0 ? edgeSafeMax : edgeSafeMin;
          if (
            !cornerForced &&
            Math.abs(preferredEdgeM - chaseLaneM) < 1.15 &&
            Math.abs(altEdgeM - chaseLaneM) > Math.abs(preferredEdgeM - chaseLaneM) + 0.45
          ) {
            effectiveFilterSide = effectiveFilterSide < 0 ? 1 : -1;
          }
          const passLaneM = clamp(
            chaseLaneM +
              effectiveFilterSide *
                Math.max(
                  1.30,
                  Math.abs((effectiveFilterSide < 0 ? edgeSafeMin : edgeSafeMax) - chaseLaneM) * 0.85
                ),
            edgeSafeMin,
            edgeSafeMax
          );
          desiredLane = clamp(passLaneM, minLane, maxLane);
        } else if (st.chaseStatus === 'PACELINE_DRAFTING' && st.chaseSlotIndex > 0 && st.followTargetId) {
          const aheadSt = this.stateMap.get(st.followTargetId);
          const dAhead = aheadSt ? aheadSt.visualDistM - st.visualDistM : Infinity;
          if (
            aheadSt &&
            aheadSt.lastSeenFrame === this.frameCounter &&
            !aheadSt.effectiveRotatingOff &&
            Math.abs(dAhead) <= 5.5
          ) {
            st.draftLeaderId = aheadSt.riderKey;
            st.draftLeaderIdx = aheadSt.activeIdx;
            let baseWheelLane = aheadSt.laneM * 0.84 + chaseLaneM * 0.16;
            if (dAhead > 0.7) {
              for (let r2 = rank + 1; r2 < count; r2++) {
                const otherSt = this.activeStates[this.sortedIndices[r2]]!;
                const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
                if (dz >= dAhead - 0.12) break;
                if (
                  dz < 0.35 ||
                  otherSt.effectiveRotatingOff ||
                  otherSt.chaseStatus === 'PEELING_OFF' ||
                  otherSt.isInActiveChasePaceline
                ) {
                  continue;
                }
                if (
                  Math.abs(otherSt.laneM - st.laneM) <= 0.44 &&
                  Math.abs(otherSt.laneM - baseWheelLane) <= 0.50 &&
                  otherSt.speedMps <= aheadSt.speedMps + 0.15
                ) {
                  const spaceLeft = otherSt.laneM - edgeSafeMin;
                  const spaceRight = edgeSafeMax - otherSt.laneM;
                  const prefSide: -1 | 1 =
                    Math.abs(aheadSt.laneM - otherSt.laneM) > 0.08
                      ? aheadSt.laneM >= otherSt.laneM
                        ? 1
                        : -1
                      : spaceRight >= spaceLeft
                      ? 1
                      : -1;
                  const passSide: -1 | 1 =
                    (prefSide < 0 ? spaceLeft : spaceRight) >= 0.68
                      ? prefSide
                      : spaceRight >= spaceLeft
                      ? 1
                      : -1;
                  baseWheelLane = clamp(otherSt.laneM + passSide * 0.62, edgeSafeMin, edgeSafeMax);
                  break;
                }
              }
            }
            desiredLane = clamp(baseWheelLane, minLane, maxLane);
          } else {
            desiredLane = clamp(chaseLaneM, minLane, maxLane);
          }
        } else if (st.chaseStatus === 'PACELINE_PULLING' || st.chaseSlotIndex === 0) {
          let hasBlockerAhead = false;
          let nearestBlockerLaneM = chaseLaneM;
          let nearestBlockerDistM = Infinity;
          let leftDensity = 0;
          let rightDensity = 0;

          for (let r2 = rank + 1; r2 < count; r2++) {
            const otherIdx = this.sortedIndices[r2];
            const otherSt = this.activeStates[otherIdx]!;
            const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
            if (dz > 5.5) break;
            if (
              dz < 0.35 ||
              otherSt.effectiveRotatingOff ||
              otherSt.chaseStatus === 'PEELING_OFF' ||
              otherSt.sprintTrainStatus === 'PEELING_OFF' ||
              otherSt.isActivelyChasing
            ) {
              continue;
            }
            const dxFromLane = otherSt.laneM - chaseLaneM;
            const dxFromSelf = otherSt.laneM - st.laneM;
            const blocksPath = Math.abs(dxFromLane) <= 0.85 || Math.abs(dxFromSelf) <= 0.85;
            if (blocksPath && dz < nearestBlockerDistM) {
              hasBlockerAhead = true;
              nearestBlockerDistM = dz;
              nearestBlockerLaneM = otherSt.laneM;
            }
            if (dxFromSelf < -0.25 && dxFromSelf > -2.3) leftDensity += 1;
            else if (dxFromSelf > 0.25 && dxFromSelf < 2.3) rightDensity += 1;
          }

          if (hasBlockerAhead) {
            st.draftLeaderId = null;
            st.draftStickTimerSec = 0;
            const spaceLeft = nearestBlockerLaneM - edgeSafeMin;
            const spaceRight = edgeSafeMax - nearestBlockerLaneM;
            const cornerForced = Math.abs(st.lookaheadCornerCurv) > 0.0025;
            const cornerOutsideDir: -1 | 1 = st.lookaheadCornerCurv > 0 ? -1 : 1;
            let passSide: -1 | 1;
            if (cornerForced && (cornerOutsideDir < 0 ? spaceLeft : spaceRight) >= 1.15) {
              passSide = cornerOutsideDir;
            } else if (spaceLeft < 1.15 && spaceRight >= 1.15) {
              passSide = 1;
            } else if (spaceRight < 1.15 && spaceLeft >= 1.15) {
              passSide = -1;
            } else if (leftDensity !== rightDensity) {
              passSide = leftDensity < rightDensity ? -1 : 1;
            } else {
              passSide = spaceRight >= spaceLeft ? 1 : -1;
            }
            desiredLane = clamp(nearestBlockerLaneM + passSide * 1.22, edgeSafeMin, edgeSafeMax);
          } else {
            desiredLane = clamp(chaseLaneM, minLane, maxLane);
          }
        } else {
          desiredLane = clamp(chaseLaneM, minLane, maxLane);
        }
        st.targetLaneM = desiredLane;
        continue;
      }

      if (st.effectiveRotatingOff) {
        // Wide decisive peel-off channel away from wind / opposite working line,
        // tucking smoothly onto workingLaneX behind the target working rider once cleared.
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const dropSide = st.dropBackSide !== 0 ? st.dropBackSide : this.groupDropSide[g];
        const targetSt =
          st.rotateOffTargetRiderId !== null
            ? this.stateMap.get(st.rotateOffTargetRiderId) ?? null
            : null;
        const hasValidTarget =
          targetSt !== null &&
          targetSt.lastSeenFrame === this.frameCounter &&
          !targetSt.effectiveRotatingOff;
        const clearDistM = hasValidTarget
          ? targetSt!.visualDistM -
            (st.hasExplicitRotState ? ROTATE_OFF_TAIL_CLEAR_BUFFER_M : BIKE_LENGTH - 0.15)
          : this.groupBackWorkingDist[g] - 1.5;
        const clearLaneM = hasValidTarget
          ? targetSt!.laneM +
            (echelonActive ? clamp(0.45 * safeCrosswindSkew, -0.35, 0.35) : 0)
          : colLane;
        const shouldRejoin = st.hasExplicitRotState
          ? st.rotState === 'REJOINING'
          : (hasValidTarget || this.groupWorkingCount[g] >= 2) &&
            st.visualDistM <= clearDistM;

        if (shouldRejoin) {
          desiredLane = clamp(clearLaneM, minLane, maxLane);
        } else {
          // On climbs, step one clean lane aside (~1.25m) to let the next rider glide past without big lateral swings;
          // on flats/descents, swing wide (~2.15m on full-width tarmac, scaling safely on narrow/two-way lanes).
          const isClimbingRot = st.grade >= 0.035;
          const wideOffset = isClimbingRot
            ? usableW < 2.1 || st.twoWayBlend > 0.5
              ? 1.05
              : 1.25
            : usableW < 2.1 || st.twoWayBlend > 0.5
            ? 1.15
            : usableW < 2.6
            ? 1.65
            : ROTATE_OFF_WIDE_OFFSET_M;
          desiredLane = clamp(colLane + dropSide * wideOffset, edgeSafeMin, edgeSafeMax);
        }
      } else if (
        st.playerLaneSideDir === 0 &&
        (st.isPulling ||
          (archCode === ARCHETYPE_CODE_PACELINE &&
            st.pacelineCol === 0 &&
            st.workingAheadIdx === -1 &&
            st.rankFromFront === 0 &&
            (frontPullerIdx < 0 || frontPullerIdx === idx) &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            !st.isNeutralized))
      ) {
        // Front puller holds clean racing apex / locked workingLaneX
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        desiredLane =
          archCode === ARCHETYPE_CODE_PACELINE
            ? clamp(colLane, minLane, maxLane)
            : clamp(
                st.apexLineM + st.personalBiasM * 0.25 + weave * 0.35,
                minLane,
                maxLane
              );
      } else if (st.isAttacking || st.isChasing || st.isSprinting) {
        // Attackers & sprinters break draft-lock and proactively fan out around blockers ahead
        // into open sprint lanes instead of funneling single-file into the same apexLineM.
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        let hasBlockerAhead = false;
        let nearestBlockerLaneM = st.laneM;
        let nearestBlockerDistM = Infinity;
        let leftDensity = 0;
        let rightDensity = 0;

        for (let r2 = rank + 1; r2 < count; r2++) {
          const otherIdx = this.sortedIndices[r2];
          const otherSt = this.activeStates[otherIdx]!;
          const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
          if (dz > 6.5) break;
          if (dz < 0.35 || otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
            continue;
          }
          const dx = otherSt.laneM - st.laneM;
          if (Math.abs(dx) <= 0.85 && dz < nearestBlockerDistM) {
            hasBlockerAhead = true;
            nearestBlockerDistM = dz;
            nearestBlockerLaneM = otherSt.laneM;
          }
          if (dx < -0.25 && dx > -2.4) leftDensity += 1;
          else if (dx > 0.25 && dx < 2.4) rightDensity += 1;
        }

        if (hasBlockerAhead) {
          const spaceLeft = nearestBlockerLaneM - edgeSafeMin;
          const spaceRight = edgeSafeMax - nearestBlockerLaneM;
          let passSide: -1 | 1;
          if (spaceLeft < 1.10 && spaceRight >= 1.10) {
            passSide = 1;
          } else if (spaceRight < 1.10 && spaceLeft >= 1.10) {
            passSide = -1;
          } else if (leftDensity !== rightDensity) {
            passSide = leftDensity < rightDensity ? -1 : 1;
          } else {
            passSide = spaceRight >= spaceLeft ? 1 : -1;
          }
          desiredLane = clamp(nearestBlockerLaneM + passSide * 1.30, edgeSafeMin, edgeSafeMax);
        } else {
          desiredLane = clamp(
            st.isSprinting ? st.laneM : st.apexLineM + st.personalBiasM * 0.3,
            minLane,
            maxLane
          );
        }
      } else if (!st.isMovingUp && st.playerLaneSideDir === 0 && archCode === ARCHETYPE_CODE_EASY_BUNCH) {
        // Neutralized / slow flat easy-bunch: 60% racing-line-relative pack band leaving outer gutters clear
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const socialSpread = bandHalfW * 0.92;
        const socialLane = clamp(
          bandCenter + st.slotFrac * socialSpread + st.personalBiasM * 0.35 + weave * 0.4,
          envMin,
          envMax
        );
        desiredLane = socialLane;
        for (let r = rank + 1; r < count; r++) {
          const other = this.activeStates[this.sortedIndices[r]]!;
          const dLong = other.visualDistM - st.visualDistM;
          if (dLong > 5.0) break;
          if (other.effectiveRotatingOff) continue;
          if (other.hasTrailingTrainTeammate && other.teamKey !== st.teamKey) continue;
          if (dLong >= 1.8 && Math.abs(other.laneM - socialLane) < 1.1) {
            desiredLane = clamp(socialLane * 0.72 + other.laneM * 0.28, envMin, envMax);
            st.draftLeaderId = other.riderKey;
            break;
          }
        }
      } else if (
        st.playerLaneSideDir === 0 &&
        archCode === ARCHETYPE_CODE_PACELINE &&
        st.pacelineCol === 0 &&
        st.rotState === 'WORKING_LINE'
      ) {
        // Hard Rule for WORKING_LINE paceline followers:
        // Lock strictly onto workingLaneX (or directly behind the WORKING_LINE rider ahead),
        // never tracking SWINGING_OFF / DROPPING_BACK / REJOINING riders or group centroids.
        st.laneTargetCooldownSec = 0;
        const aheadSt =
          st.workingAheadIdx >= 0 ? this.activeStates[st.workingAheadIdx] ?? null : null;
        if (
          aheadSt &&
          aheadSt.lastSeenFrame === this.frameCounter &&
          aheadSt.rotState === 'WORKING_LINE' &&
          !aheadSt.effectiveRotatingOff
        ) {
          st.draftLeaderId = aheadSt.riderKey;
          st.draftLeaderIdx = st.workingAheadIdx;
          if (echelonActive) {
            const upGap = Math.max(0.35, aheadSt.visualDistM - st.visualDistM - BIKE_LENGTH);
            const echelonShift = clamp(upGap * safeCrosswindSkew, -0.55, 0.55);
            desiredLane = clamp(aheadSt.laneM + echelonShift, minLane, maxLane);
          } else if (aheadSt.passTargetId !== null) {
            desiredLane = clamp(aheadSt.laneM, minLane, maxLane);
          } else {
            desiredLane = clamp(colLane, minLane, maxLane);
          }
        } else {
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
          desiredLane = clamp(colLane, minLane, maxLane);
        }
      } else {
        // Direct Aero-Gradient 9-Candidate Draft-Seeking Solver (paceline & peloton)
        st.draftStickTimerSec = Math.max(0, st.draftStickTimerSec - dt);
        st.laneTargetCooldownSec = Math.max(0, st.laneTargetCooldownSec - dt);

        // Immediately drop any stale wheel/draft lock if that rider started rotating off
        let prevLeaderRotatedOff = false;
        if (st.wheelLockLeaderId !== null) {
          const wlSt = this.stateMap.get(st.wheelLockLeaderId);
          if (wlSt && wlSt.effectiveRotatingOff) {
            prevLeaderRotatedOff = true;
            st.wheelLockLeaderId = null;
            st.isWheelLocked = false;
          }
        }
        if (st.draftLeaderId !== null) {
          const prevLead = this.stateMap.get(st.draftLeaderId);
          if (
            !prevLead ||
            prevLead.lastSeenFrame !== this.frameCounter ||
            prevLead.effectiveRotatingOff ||
            (prevLead.hasTrailingTrainTeammate && prevLead.teamKey !== st.teamKey)
          ) {
            if (prevLead && (prevLead.effectiveRotatingOff || prevLead.hasTrailingTrainTeammate)) {
              prevLeaderRotatedOff = true;
            }
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftStickTimerSec = 0;
            st.laneTargetCooldownSec = 0;
          }
        }

        const runFullWakeSearch =
          st.playerLaneSideDir !== 0 ||
          st.forceWakeSearch ||
          prevLeaderRotatedOff ||
          (isDraftingOrCruising && (st.laneM < envMin - 0.05 || st.laneM > envMax + 0.05)) ||
          this.frameCounter <= 2 ||
          !st.hasRenderedOnce ||
          (idx & 3) === (this.frameCounter & 3);
        st.forceWakeSearch = false;

        if (!runFullWakeSearch) {
          let heldLane = clamp(st.targetLaneM, minLane, maxLane);
          if (st.draftLeaderId !== null) {
            const leadSt = this.stateMap.get(st.draftLeaderId);
            if (leadSt && leadSt.lastSeenFrame === this.frameCounter) {
              const dLead = leadSt.visualDistM - st.visualDistM;
              const minHoldLong = archCode === ARCHETYPE_CODE_PACELINE ? 0.35 : 0.9;
              if (dLead >= minHoldLong && dLead <= BIKE_LENGTH + 14.0 && !leadSt.effectiveRotatingOff) {
                const leadAnticipation = clamp(leadSt.laneVelMps * 0.28, -0.25, 0.25);
                const echelonOff = echelonActive
                  ? clamp(Math.max(0.15, dLead - BIKE_LENGTH) * safeCrosswindSkew, -0.55, 0.55)
                  : 0;
                const tightLimit =
                  archCode === ARCHETYPE_CODE_PACELINE ? (echelonActive ? 0.04 : 0.02) : 0.07;
                const microOffset = clamp(
                  st.personalBiasM * 0.12 + weave * 0.25,
                  -tightLimit,
                  tightLimit
                );
                heldLane = clamp(
                  leadSt.laneM + echelonOff + leadAnticipation + microOffset,
                  minLane,
                  maxLane
                );
              }
            }
          }
          if (isDraftingOrCruising) {
            const envClamped = clamp(heldLane, envMin, envMax);
            heldLane += (envClamped - heldLane) * 0.55;
          }
          desiredLane = heldLane;
        } else {
        // Pre-collect upstream wake contributors (capped to 18 nearest; pacelines detect puller down to 0.30m ahead)
        let localUpCount = 0;
        let nearestCount = 0;
        const maxUpLong = BIKE_LENGTH + REALISTIC_3D_MAX_GAP_M;
        const minUpLong = archCode === ARCHETYPE_CODE_PACELINE ? 0.30 : 0.90;

        for (let r = rank + 1; r < count; r++) {
          if (localUpCount >= 18) break;
          const upIdx = this.sortedIndices[r];
          const up = this.activeStates[upIdx]!;
          const dLong = up.visualDistM - st.visualDistM;
          if (dLong > maxUpLong) break;
          if (dLong < minUpLong) continue;
          // Never seek or lock onto the wake of a rider who is rotating off
          if (up.effectiveRotatingOff) continue;

          const rawGap = dLong - BIKE_LENGTH;
          const gapM = rawGap < 0.05 ? 0.05 : rawGap;
          const wakeHalfW =
            REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M + REALISTIC_3D_WAKE_SPREAD_PER_M * gapM;
          const u = localUpCount++;
          this.localUpIndices[u] = upIdx;
          this.localUpGap[u] = gapM;
          this.localUpLane[u] = up.laneM;
          this.localUpCutoff[u] = wakeHalfW * 2.6;
          this.localUpInvHalfW[u] = 1 / wakeHalfW;
          this.localUpLongWake[u] = evalSingleRiderWake3D(gapM, 0, 0);
          if (rawGap >= 0.1 && gapM <= 5.5) {
            this.localUpCanFlank[u] = 1;
            this.localUpFlankLong[u] = clamp(1 - (gapM - 0.1) / 5.4, 0.15, 1.0);
          } else {
            this.localUpCanFlank[u] = 0;
          }
        }

        if (st.protectTargetIdx >= 0 && localUpCount < this.localUpIndices.length) {
          let protectAlreadyInLocal = false;
          for (let u = 0; u < localUpCount; u++) {
            if (this.localUpIndices[u] === st.protectTargetIdx) {
              protectAlreadyInLocal = true;
              break;
            }
          }
          if (!protectAlreadyInLocal) {
            const pSt = this.activeStates[st.protectTargetIdx]!;
            const dLong = pSt.visualDistM - st.visualDistM;
            if (dLong >= minUpLong && dLong <= maxUpLong && !pSt.effectiveRotatingOff) {
              const rawGap = dLong - BIKE_LENGTH;
              const gapM = rawGap < 0.05 ? 0.05 : rawGap;
              const wakeHalfW =
                REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M + REALISTIC_3D_WAKE_SPREAD_PER_M * gapM;
              const u = localUpCount++;
              this.localUpIndices[u] = st.protectTargetIdx;
              this.localUpGap[u] = gapM;
              this.localUpLane[u] = pSt.laneM;
              this.localUpCutoff[u] = wakeHalfW * 2.6;
              this.localUpInvHalfW[u] = 1 / wakeHalfW;
              this.localUpLongWake[u] = evalSingleRiderWake3D(gapM, 0, 0);
              if (rawGap >= 0.1 && gapM <= 5.5) {
                this.localUpCanFlank[u] = 1;
                this.localUpFlankLong[u] = clamp(1 - (gapM - 0.1) / 5.4, 0.15, 1.0);
              } else {
                this.localUpCanFlank[u] = 0;
              }
            }
          }
        }

        // Pre-collect lateral-overlap peers (|dVisualDist| < 1.95m)
        let localPeerCount = 0;
        for (let r = rank - 1; r >= 0; r--) {
          const peerIdx = this.sortedIndices[r];
          const peer = this.activeStates[peerIdx]!;
          if (st.visualDistM - peer.visualDistM >= 1.95) break;
          this.localPeerIndices[localPeerCount++] = peerIdx;
        }
        for (let r = rank + 1; r < count; r++) {
          const peerIdx = this.sortedIndices[r];
          const peer = this.activeStates[peerIdx]!;
          if (peer.visualDistM - st.visualDistM >= 1.95) break;
          this.localPeerIndices[localPeerCount++] = peerIdx;
        }

        if (localUpCount === 0) {
          st.draftLeaderId = null;
          desiredLane =
            st.playerLaneSideDir !== 0
              ? sideOuterTargetM
              : clamp(
                  bandCenter +
                    st.slotFrac * bandHalfW * 0.55 +
                    st.personalBiasM * 0.35 +
                    weave,
                  envMin,
                  envMax
                );
        } else {
          // Select up to 8 top upstream riders in gap [0.05m, 16.0m] (prioritizing workingAheadIdx / #1 puller)
          for (let k = 0; k < 8; k++) {
            this.nearestUpIdx[k] = -1;
            this.nearestUpGap[k] = Infinity;
          }

          if (archCode === ARCHETYPE_CODE_PACELINE && st.workingAheadIdx >= 0) {
            const wSt = this.activeStates[st.workingAheadIdx]!;
            const wLong = wSt.visualDistM - st.visualDistM;
            if (wLong >= 0.30 && wLong <= maxUpLong && !wSt.effectiveRotatingOff) {
              const wGap = Math.max(0.05, wLong - BIKE_LENGTH);
              this.nearestUpIdx[0] = st.workingAheadIdx;
              this.nearestUpGap[0] = wGap;
              nearestCount = 1;
            }
          }

          if (
            (st.rankFromFront <= 2 || st.groupPosition <= 2) &&
            frontPullerIdx >= 0 &&
            frontPullerIdx !== idx &&
            frontPullerIdx !== this.nearestUpIdx[0] &&
            nearestCount < 8
          ) {
            const pSt = this.activeStates[frontPullerIdx]!;
            const pLong = pSt.visualDistM - st.visualDistM;
            if (
              !pSt.effectiveRotatingOff &&
              pLong >= 0.30 &&
              pLong <= maxUpLong &&
              Math.abs(pSt.speedMps - st.speedMps) < 2.5
            ) {
              const pGap = Math.max(0.05, pLong - BIKE_LENGTH);
              this.nearestUpIdx[nearestCount] = frontPullerIdx;
              this.nearestUpGap[nearestCount] = pGap;
              nearestCount++;
            }
          }

          if (
            st.protectTargetIdx >= 0 &&
            st.protectTargetIdx !== idx &&
            nearestCount < 8
          ) {
            let protectAlreadyNearest = false;
            for (let k = 0; k < nearestCount; k++) {
              if (this.nearestUpIdx[k] === st.protectTargetIdx) {
                protectAlreadyNearest = true;
                break;
              }
            }
            if (!protectAlreadyNearest) {
              const protSt = this.activeStates[st.protectTargetIdx]!;
              const protLong = protSt.visualDistM - st.visualDistM;
              if (
                !protSt.effectiveRotatingOff &&
                protLong >= 0.30 &&
                protLong <= maxUpLong &&
                Math.abs(protSt.speedMps - st.speedMps) < 2.5
              ) {
                const protGap = Math.max(0.05, protLong - BIKE_LENGTH);
                this.nearestUpIdx[nearestCount] = st.protectTargetIdx;
                this.nearestUpGap[nearestCount] = protGap;
                nearestCount++;
              }
            }
          }

          for (let u = 0; u < localUpCount; u++) {
            const upIdx = this.localUpIndices[u];
            let already = false;
            for (let k = 0; k < nearestCount; k++) {
              if (this.nearestUpIdx[k] === upIdx) {
                already = true;
                break;
              }
            }
            if (already) continue;

            const up = this.activeStates[upIdx]!;
            if (up.effectiveRotatingOff) continue;
            const gapM = this.localUpGap[u];
            if (gapM > 16.0) continue;
            if (Math.abs(up.speedMps - st.speedMps) >= 2.5) continue;

            if (nearestCount < 8) {
              this.nearestUpIdx[nearestCount] = upIdx;
              this.nearestUpGap[nearestCount] = gapM;
              nearestCount++;
            } else {
              let worstSlot = -1;
              let worstGap = gapM;
              const startSlot =
                archCode === ARCHETYPE_CODE_PACELINE && st.workingAheadIdx >= 0 ? 1 : 0;
              for (let k = startSlot; k < 8; k++) {
                if (this.nearestUpIdx[k] === st.protectTargetIdx) continue;
                if (this.nearestUpGap[k] > worstGap) {
                  worstGap = this.nearestUpGap[k];
                  worstSlot = k;
                }
              }
              if (worstSlot >= 0) {
                this.nearestUpIdx[worstSlot] = upIdx;
                this.nearestUpGap[worstSlot] = gapM;
              }
            }
          }

          // Populate up to MAX_DRAFT_CANDIDATES (15) deduplicated candidate lanes
          let candCount = 0;

          // 0: current lane, 1: apex-clamped band center (+ full racing line in sharp bends)
          candCount = this.pushCandidate(candCount, st.laneM, null, 0, minLane, maxLane);
          candCount = this.pushCandidate(
            candCount,
            clamp(bandCenter, envMin, envMax),
            null,
            0,
            minLane,
            maxLane
          );
          if (st.cornerSeverity > 0.05) {
            candCount = this.pushCandidate(
              candCount,
              isDraftingOrCruising ? clamp(st.idealLineOffsetM, envMin, envMax) : st.idealLineOffsetM,
              null,
              0,
              minLane,
              maxLane
            );
          }

          // Paceline overflow Column B anchor lane when assigned to Column B
          if (archCode === ARCHETYPE_CODE_PACELINE && st.pacelineCol === 1) {
            const col2Step = st.twoWayBlend > 0.5 ? 0.80 : 0.94;
            candCount = this.pushCandidate(
              candCount,
              clamp(colLane + col2Side * col2Step, edgeSafeMin, edgeSafeMax),
              null,
              0,
              minLane,
              maxLane
            );
          }

          if (st.playerLaneSideDir !== 0) {
            candCount = this.pushCandidate(candCount, sideOuterTargetM, null, 0, minLane, maxLane);
            const sideInnerStepM = clamp(
              st.corridorCenterM + st.playerLaneSideDir * st.corridorHalfSpanM * 0.54,
              edgeSafeMin,
              edgeSafeMax
            );
            candCount = this.pushCandidate(candCount, sideInnerStepM, null, 0, minLane, maxLane);
          }

          if (st.isMovingUp && st.playerLaneSideDir === 0) {
            if (Math.abs(st.lookaheadCornerCurv) > 0.0025 && candCount < MAX_DRAFT_CANDIDATES) {
              const outsideDir = st.lookaheadCornerCurv > 0 ? -1 : 1;
              const outsideGutterLane = clamp(
                st.corridorCenterM + outsideDir * st.corridorHalfSpanM * 0.84,
                edgeSafeMin,
                edgeSafeMax
              );
              candCount = this.pushCandidate(candCount, outsideGutterLane, null, 0, minLane, maxLane);
            } else {
              const gutterL = clamp(envMin - 0.65, edgeSafeMin, edgeSafeMax);
              const gutterR = clamp(envMax + 0.65, edgeSafeMin, edgeSafeMax);
              candCount = this.pushCandidate(candCount, gutterL, null, 0, minLane, maxLane);
              candCount = this.pushCandidate(candCount, gutterR, null, 0, minLane, maxLane);
            }
          }

          // Direct wheels of up to 8 nearest upstream riders (strict single-file normally, slight echelon stagger only in crosswinds).
          // Non-train riders never target an intermediate wheel inside an active sprint train that already has a trailing train teammate.
          for (let k = 0; k < nearestCount && candCount < MAX_DRAFT_CANDIDATES; k++) {
            const uIdx = this.nearestUpIdx[k];
            const up = this.activeStates[uIdx]!;
            if (
              (up.hasTrailingTrainTeammate && up.teamKey !== st.teamKey) ||
              (up.hasTrailingChasePacelineMate && !st.isInActiveChasePaceline)
            ) {
              continue;
            }
            const upGap = this.nearestUpGap[k];
            const echelonLaneShift = echelonActive
              ? clamp(Math.max(0.35, upGap) * safeCrosswindSkew, -0.55, 0.55)
              : 0;
            const optimalWheelLane = up.laneM + echelonLaneShift;
            const isWorkAhead =
              archCode === ARCHETYPE_CODE_PACELINE && uIdx === st.workingAheadIdx ? 1 : 0;
            const isProtectTarget = uIdx === st.protectTargetIdx;
            const isLeaderForSecondWheel =
              (st.rankFromFront <= 2 || st.groupPosition <= 2) &&
              (uIdx === frontPullerIdx || up.isPulling || up.isAttacking || up.isChasing);
            const candWheelLane =
              st.playerLaneSideDir !== 0 || st.isMovingUp || isWorkAhead || isLeaderForSecondWheel || isProtectTarget
                ? clamp(optimalWheelLane, edgeSafeMin, edgeSafeMax)
                : clamp(optimalWheelLane, envMin, envMax);
            candCount = this.pushCandidate(
              candCount,
              candWheelLane,
              up.riderKey,
              isWorkAhead,
              minLane,
              maxLane,
              uIdx
            );
          }

          // Midpoints between adjacent upstream riders + natural teardrop slot + diagonal shoulder pockets
          for (let a = 0; a < nearestCount && candCount < MAX_DRAFT_CANDIDATES; a++) {
            for (let b = a + 1; b < nearestCount && candCount < MAX_DRAFT_CANDIDATES; b++) {
              const uA = this.activeStates[this.nearestUpIdx[a]]!;
              const uB = this.activeStates[this.nearestUpIdx[b]]!;
              const mid = 0.5 * (uA.laneM + uB.laneM);
              candCount = this.pushCandidate(
                candCount,
                isDraftingOrCruising ? clamp(mid, envMin, envMax) : clamp(mid, edgeSafeMin, edgeSafeMax),
                null,
                0,
                minLane,
                maxLane
              );
            }
          }
          if (candCount < MAX_DRAFT_CANDIDATES) {
            candCount = this.pushCandidate(
              candCount,
              clamp(
                bandCenter + st.slotFrac * bandHalfW * 0.72,
                envMin,
                envMax
              ),
              null,
              0,
              minLane,
              maxLane
            );
          }
          if (isDraftingOrCruising && candCount + 1 < MAX_DRAFT_CANDIDATES) {
            candCount = this.pushCandidate(
              candCount,
              clamp(bandCenter - bandHalfW * 0.55, envMin, envMax),
              null,
              0,
              minLane,
              maxLane
            );
            candCount = this.pushCandidate(
              candCount,
              clamp(bandCenter + bandHalfW * 0.55, envMin, envMax),
              null,
              0,
              minLane,
              maxLane
            );
          }
          if (nearestCount >= 1 && candCount < MAX_DRAFT_CANDIDATES) {
            const u0Idx = this.nearestUpIdx[0];
            const u0 = this.activeStates[u0Idx]!;
            for (let s = -1; s <= 1 && candCount < MAX_DRAFT_CANDIDATES; s += 2) {
              const stepOff = u0.laneM + s * 0.55;
              candCount = this.pushCandidate(
                candCount,
                isDraftingOrCruising ? clamp(stepOff, envMin, envMax) : clamp(stepOff, edgeSafeMin, edgeSafeMax),
                null,
                0,
                minLane,
                maxLane
              );
            }
          }

          // Score each candidate against exact 3D wake + pocket + overlap + travel + wheel-lock hysteresis
          let bestCandIdx = 0;
          let bestScore = -Infinity;
          let bestCandWakeLeaderKey: string | null = null;
          let currentWheelCandIdx = -1;
          let currentWheelScore = -Infinity;
          let currentWheelOverlap = 0;
          let currentWakeFallbackIdx = -1;
          let currentWakeFallbackScore = -Infinity;
          let currentWakeFallbackOverlap = 0;
          let fallbackLaneCandIdx = -1;
          let fallbackLaneScore = -Infinity;
          let fallbackLaneOverlap = 0;
          const travelScale = st.rankFromFront <= 2 || st.groupPosition <= 2 ? 0.03 : 0.05;

          for (let c = 0; c < candCount; c++) {
            const candLane = this.candidateLanes[c];
            const candLeaderId = this.candidateLeaderIds[c];
            const isWorkAhead = this.candidateIsWorkingAhead[c] === 1;

            let maxWake = 0;
            let restExposure = 1.0;
            let leftFlank = 0;
            let rightFlank = 0;
            let candTopWakeKey: string | null = null;
            let candTopWakeIdx = -1;

            for (let u = 0; u < localUpCount; u++) {
              const signedLat =
                this.localUpLane[u] - candLane + this.localUpGap[u] * safeCrosswindSkew;
              const absLat = signedLat < 0 ? -signedLat : signedLat;
              if (absLat > 3.2) continue;

              const upIdx = this.localUpIndices[u];
              const up = this.activeStates[upIdx]!;
              if (absLat <= this.localUpCutoff[u]) {
                const latNorm = absLat * this.localUpInvHalfW[u];
                const wake = this.localUpLongWake[u] * Math.exp(-0.5 * latNorm * latNorm);
                if (wake > 1e-5) {
                  if (wake > maxWake) {
                    if (maxWake > 0) {
                      restExposure *= 1 - maxWake * 0.58;
                    }
                    maxWake = wake;
                    candTopWakeKey = up.riderKey;
                    candTopWakeIdx = upIdx;
                  } else {
                    restExposure *= 1 - wake * 0.58;
                  }
                }
              }

              if (this.localUpCanFlank[u] === 1 && absLat >= 0.75 && absLat <= 1.9) {
                const fLat = clamp(1 - (absLat - 0.75) / 1.15, 0.2, 1.0);
                const strength = this.localUpFlankLong[u] * fLat;
                if (signedLat < 0) {
                  leftFlank = 1 - (1 - leftFlank) * (1 - 0.65 * strength);
                } else {
                  rightFlank = 1 - (1 - rightFlank) * (1 - 0.65 * strength);
                }
              }
            }

            const frontalWake = 1 - (1 - maxWake) * restExposure;
            const frontalGate = clamp((frontalWake - 0.16) / 0.16, 0, 1);
            const minFlank = leftFlank < rightFlank ? leftFlank : rightFlank;
            const pocketBonus =
              frontalGate * (0.045 * leftFlank + 0.045 * rightFlank + 0.03 * minFlank);

            const candLeadIdx = this.candidateLeaderIndices[c];
            const candLeadSt = candLeadIdx >= 0 ? this.activeStates[candLeadIdx] : null;
            const candLeadAheadReady =
              candLeadSt !== null &&
              candLeadSt.visualDistM - st.visualDistM >= BIKE_LENGTH + 0.05;

            let overlapPenalty = 0;
            for (let p = 0; p < localPeerCount; p++) {
              const peerIdx = this.localPeerIndices[p];
              const peer = this.activeStates[peerIdx]!;
              // Never penalize a follower for targeting the wheel of the upstream leader directly ahead!
              if (
                peer.visualDistM >= st.visualDistM + 0.35 &&
                (peerIdx === candLeadIdx ||
                  (candLeaderId !== null && peer.riderKey === candLeaderId) ||
                  (archCode === ARCHETYPE_CODE_PACELINE && peerIdx === st.workingAheadIdx))
              ) {
                continue;
              }
              const dLatPeer = Math.abs(peer.laneM - candLane);
              const peerSoftLat =
                st.isFirstPersonFocus || peer.isFirstPersonFocus
                  ? FIRST_PERSON_MIN_LAT_M
                  : SOFT_BUFFER_LAT_M;
              if (dLatPeer < peerSoftLat) {
                let peerScale = 1.0;
                if (candLeadAheadReady && candLeadSt) {
                  const peerGapToLead = candLeadSt.visualDistM - peer.visualDistM - BIKE_LENGTH;
                  const frontWheelAhead = st.visualDistM > peer.visualDistM + 0.08;
                  if (frontWheelAhead && peerGapToLead >= WHEEL_LOCK_3D_GAP_STEAL_M) {
                    peerScale = 0.15;
                  } else if (
                    peerGapToLead >= 0 &&
                    peerGapToLead < WHEEL_LOCK_3D_GAP_STEAL_M &&
                    Math.abs(peer.laneM - candLeadSt.laneM) <= 0.65
                  ) {
                    peerScale = 1.35;
                  }
                }
                if (dLatPeer < HARD_CORE_LAT_M) {
                  overlapPenalty +=
                    (0.55 + 0.85 * (1 - dLatPeer / HARD_CORE_LAT_M)) * peerScale;
                } else {
                  const selfHasPriority =
                    st.isMovingUp ||
                    st.isAttacking ||
                    st.isChasing ||
                    st.isSprinting ||
                    st.playerLaneSideDir !== 0;
                  const softT =
                    1 -
                    (dLatPeer - HARD_CORE_LAT_M) /
                      Math.max(0.05, peerSoftLat - HARD_CORE_LAT_M);
                  overlapPenalty +=
                    0.28 * softT * peerScale * (selfHasPriority ? 0.35 : 1.0);
                }
              }
            }

            const travelPenalty =
              st.playerLaneSideDir !== 0
                ? 0.01 * Math.abs(candLane - st.laneM)
                : travelScale * Math.abs(candLane - st.laneM);

            let bonus = 0;
            if (st.playerLaneSideDir === 0) {
              if (
                st.isWheelLocked &&
                st.wheelLockLeaderId !== null &&
                (candLeaderId === st.wheelLockLeaderId || candTopWakeKey === st.wheelLockLeaderId)
              ) {
                bonus += 0.12;
              }
              if (
                st.draftLeaderId !== null &&
                st.draftStickTimerSec > 0 &&
                (candLeaderId === st.draftLeaderId || candTopWakeKey === st.draftLeaderId)
              ) {
                bonus += 0.035;
              }
              if (st.followTargetId && candLeaderId === st.followTargetId) {
                const fIdx = this.candidateLeaderIndices[c];
                const fSt = fIdx >= 0 ? this.activeStates[fIdx] : null;
                if (!fSt || !fSt.effectiveRotatingOff) {
                  bonus += 0.05;
                }
              }
              if (archCode === ARCHETYPE_CODE_PACELINE && isWorkAhead) {
                bonus += 0.10;
              }
              if (
                (st.rankFromFront === 1 || st.groupPosition === 2) &&
                frontPullerKey &&
                (candLeaderId === frontPullerKey || candTopWakeKey === frontPullerKey)
              ) {
                bonus += 0.085;
              }
            }
            // Soft teammate wheel preference: naturally aligns sprint lead-outs & team trains
            // while remaining gated on genuine draft (frontalWake >= 0.14) so draft always wins.
            if (!st.isGroupRide && st.teamKey !== '' && frontalWake >= 0.14) {
              const candTopWakeSt =
                candTopWakeIdx >= 0 ? this.activeStates[candTopWakeIdx] : null;
              const teammateWheelSt =
                candLeadSt && candLeadSt.teamKey === st.teamKey
                  ? candLeadSt
                  : candTopWakeSt && candTopWakeSt.teamKey === st.teamKey
                  ? candTopWakeSt
                  : null;
              if (
                teammateWheelSt &&
                !teammateWheelSt.effectiveRotatingOff &&
                teammateWheelSt.speedMps >= st.speedMps - 0.85
              ) {
                const isLeadOutWork =
                  teammateWheelSt.isPulling ||
                  teammateWheelSt.isAttacking ||
                  teammateWheelSt.isChasing ||
                  teammateWheelSt.isSprinting;
                bonus += isLeadOutWork ? (st.isTeamLeader ? 0.095 : 0.08) : 0.055;
              }
            }
            if (st.protectTargetKey !== null && frontalWake >= 0.14) {
              if (
                candLeaderId === st.protectTargetKey ||
                candTopWakeKey === st.protectTargetKey
              ) {
                bonus += 0.16;
              } else if (st.protectTargetIdx >= 0) {
                const protSt = this.activeStates[st.protectTargetIdx];
                if (protSt && !protSt.effectiveRotatingOff) {
                  bonus += Math.max(0, 1 - Math.abs(candLane - protSt.laneM) / 2.2) * 0.045;
                }
              }
            }

            // Racing-line pull bonus when approaching bends (|roadCurvature| > 0.008),
            // scaled by corner severity & speed while still respecting peer overlap blocking.
            const racingLineBonus =
              st.cornerSeverity > 0.01
                ? st.cornerSeverity *
                  0.26 *
                  Math.max(0, 1 - Math.abs(candLane - st.idealLineOffsetM) / 2.4)
                : 0;

            let envPenalty = 0;
            if (isDraftingOrCruising && !(archCode === ARCHETYPE_CODE_PACELINE && isWorkAhead)) {
              if (candLane < envMin) envPenalty = 0.45 + (envMin - candLane) * 1.65;
              else if (candLane > envMax) envPenalty = 0.45 + (candLane - envMax) * 1.65;
            }

            let cornerOutsideBonus = 0;
            if (st.isMovingUp && st.playerLaneSideDir === 0 && Math.abs(st.lookaheadCornerCurv) > 0.0025) {
              const outsideDir = st.lookaheadCornerCurv > 0 ? -1 : 1;
              const cornerBias = clamp((Math.abs(st.lookaheadCornerCurv) - 0.0025) / 0.010, 0, 1);
              const outsideNorm = clamp(
                ((candLane - st.corridorCenterM) * outsideDir) /
                  Math.max(0.5, st.corridorHalfSpanM),
                -1,
                1
              );
              cornerOutsideBonus = outsideNorm * 0.20 * cornerBias;
            }

            let sidePreferenceBonus = 0;
            if (st.playerLaneSideDir !== 0) {
              const sideNorm = clamp(
                ((candLane - st.corridorCenterM) * st.playerLaneSideDir) /
                  Math.max(0.5, st.corridorHalfSpanM),
                -1,
                1
              );
              sidePreferenceBonus += sideNorm >= 0 ? sideNorm * 1.45 : sideNorm * 0.95;
            }

            let trainIntrusionPenalty = 0;
            if (hasActiveSprintTrainRider && st.playerLaneSideDir === 0) {
              for (let u = 0; u < localUpCount; u++) {
                if (this.localUpGap[u] > 3.8) continue;
                const up = this.activeStates[this.localUpIndices[u]]!;
                if (up.hasTrailingTrainTeammate && up.teamKey !== st.teamKey) {
                  const dLatTrain = Math.abs(up.laneM - candLane);
                  if (dLatTrain < 0.76) {
                    const pen = (1 - dLatTrain / 0.76) * 0.75;
                    if (pen > trainIntrusionPenalty) trainIntrusionPenalty = pen;
                  }
                }
              }
            }

            this.candidateFrontalWake[c] = frontalWake;
            this.candidateOverlap[c] = overlapPenalty;

            const score =
              frontalWake +
              pocketBonus +
              bonus +
              racingLineBonus +
              cornerOutsideBonus +
              sidePreferenceBonus -
              overlapPenalty -
              travelPenalty -
              envPenalty -
              trainIntrusionPenalty;

            if (c === 0) {
              fallbackLaneCandIdx = 0;
              fallbackLaneScore = score;
              fallbackLaneOverlap = overlapPenalty;
            }
            if (st.draftLeaderId !== null) {
              if (candLeaderId === st.draftLeaderId) {
                currentWheelCandIdx = c;
                currentWheelScore = score;
                currentWheelOverlap = overlapPenalty;
              } else if (
                candTopWakeKey === st.draftLeaderId &&
                score > currentWakeFallbackScore
              ) {
                currentWakeFallbackIdx = c;
                currentWakeFallbackScore = score;
                currentWakeFallbackOverlap = overlapPenalty;
              }
            }

            this.candidateTopWakeKeys[c] = candTopWakeKey;
            this.candidateTopWakeIndices[c] = candTopWakeIdx;

            if (score > bestScore) {
              bestScore = score;
              bestCandIdx = c;
              bestCandWakeLeaderKey = candTopWakeKey ?? candLeaderId;
            }
          }

          const curCandIdx =
            currentWheelCandIdx >= 0
              ? currentWheelCandIdx
              : currentWakeFallbackIdx >= 0
              ? currentWakeFallbackIdx
              : fallbackLaneCandIdx;
          const curCandScore =
            currentWheelCandIdx >= 0
              ? currentWheelScore
              : currentWakeFallbackIdx >= 0
              ? currentWakeFallbackScore
              : fallbackLaneScore;
          const curCandOverlap =
            currentWheelCandIdx >= 0
              ? currentWheelOverlap
              : currentWakeFallbackIdx >= 0
              ? currentWakeFallbackOverlap
              : fallbackLaneOverlap;

          const curFrontalWake = curCandIdx >= 0 ? this.candidateFrontalWake[curCandIdx] : 0;
          const bestFrontalWake = this.candidateFrontalWake[bestCandIdx];
          const bestOverlap = this.candidateOverlap[bestCandIdx];
          const escapingOpenWind =
            curFrontalWake < 0.18 &&
            bestFrontalWake >= curFrontalWake + 0.10 &&
            bestOverlap < 0.35;
          const isOutsideSoftBand =
            isDraftingOrCruising &&
            (st.laneM < envMin - 0.08 || st.laneM > envMax + 0.08) &&
            this.candidateLanes[bestCandIdx] >= envMin - 0.02 &&
            this.candidateLanes[bestCandIdx] <= envMax + 0.02;
          const isUrgentOverride =
            st.playerLaneSideDir !== 0 ||
            st.isAttacking ||
            st.isChasing ||
            st.isSprinting ||
            st.passTargetId !== null ||
            prevLeaderRotatedOff ||
            escapingOpenWind ||
            isOutsideSoftBand;
          if (
            this.frameCounter > 1 &&
            st.hasRenderedOnce &&
            curCandIdx >= 0 &&
            bestCandIdx !== curCandIdx &&
            !isUrgentOverride
          ) {
            const hasCollisionOnCur = curCandOverlap >= 0.35;
            const beatsMargin = bestScore >= curCandScore + WHEEL_LOCK_MIN_SCORE_GAIN;
            const cooldownReady = st.laneTargetCooldownSec <= 0 || hasCollisionOnCur;
            if (!cooldownReady || !beatsMargin) {
              bestCandIdx = curCandIdx;
              bestCandWakeLeaderKey =
                this.candidateTopWakeKeys[curCandIdx] ??
                this.candidateLeaderIds[curCandIdx] ??
                st.draftLeaderId;
            }
          }

          const chosenLaneBase = this.candidateLanes[bestCandIdx];
          const chosenLeaderKey =
            bestCandWakeLeaderKey ?? this.candidateLeaderIds[bestCandIdx];
          const chosenLeaderIdx =
            this.candidateTopWakeIndices[bestCandIdx] >= 0
              ? this.candidateTopWakeIndices[bestCandIdx]
              : this.candidateLeaderIndices[bestCandIdx];
          if (
            this.frameCounter > 1 &&
            st.hasRenderedOnce &&
            curCandIdx >= 0 &&
            bestCandIdx !== curCandIdx &&
            !isUrgentOverride
          ) {
            st.laneTargetCooldownSec = LANE_TARGET_COOLDOWN_SEC;
          }
          if (chosenLeaderKey) {
            if (chosenLeaderKey !== st.draftLeaderId) {
              st.draftLeaderId = chosenLeaderKey;
              st.draftStickTimerSec = LANE_TARGET_COOLDOWN_SEC;
            }
            st.draftLeaderIdx = chosenLeaderIdx;
          } else {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
          }

          let leadAnticipation = 0;
          if (st.draftLeaderId) {
            const leadSt = this.stateMap.get(st.draftLeaderId);
            if (
              leadSt &&
              leadSt.lastSeenFrame === this.frameCounter &&
              !leadSt.effectiveRotatingOff
            ) {
              leadAnticipation = clamp(leadSt.laneVelMps * 0.28, -0.25, 0.25);
            }
          }

          const tightLimit =
            archCode === ARCHETYPE_CODE_PACELINE ? (echelonActive ? 0.04 : 0.02) : 0.07;
          const microOffset = clamp(
            st.personalBiasM * 0.12 + weave * 0.25,
            -tightLimit,
            tightLimit
          );
          desiredLane = clamp(
            chosenLaneBase + leadAnticipation + microOffset,
            minLane,
            maxLane
          );
        }
        }
      }

      // Force C: Proactive Go-Around Steering & Step-Out Channels (Moving-Up/Push-Through/Pull/Attack/Chase/Sprint)
      const isSteppingIntoWind =
        st.isPulling ||
        st.isAttacking ||
        st.isChasing ||
        st.isSprinting ||
        st.isPushingThroughTraffic;
      const isProactiveGoAround = st.isMovingUp || isSteppingIntoWind;
      const maxRetainBehindM = isProactiveGoAround ? 6.2 : 4.5;
      let passTarget: PackRiderSpatialState | null = null;
      if (st.passTargetId !== null) {
        const existing = this.stateMap.get(st.passTargetId);
        if (
          existing &&
          existing.lastSeenFrame === this.frameCounter &&
          st.visualDistM <= existing.visualDistM + 1.8 &&
          st.visualDistM >= existing.visualDistM - maxRetainBehindM
        ) {
          passTarget = existing;
        } else {
          st.passTargetId = null;
          st.passSide = 0;
        }
      }

      if (passTarget === null && !st.effectiveRotatingOff) {
        const scanMaxDist = isProactiveGoAround ? BIKE_LENGTH + 4.2 : 4.5;
        const triggerLat = isProactiveGoAround ? 0.92 : 0.85;
        for (let r = rank + 1; r < count; r++) {
          const other = this.activeStates[this.sortedIndices[r]]!;
          const dLong = other.visualDistM - st.visualDistM;
          if (dLong > scanMaxDist) break;
          if (dLong < 0.4) continue;
          if (other.effectiveRotatingOff && !st.isAttacking && !st.isChasing && !st.isSprinting) continue;

          const lockedBehindOther =
            st.playerLaneSideDir === 0 &&
            !other.effectiveRotatingOff &&
            st.isWheelLocked &&
            !isSteppingIntoWind &&
            !st.hasBrokenOut &&
            (st.wheelLockLeaderId === other.riderKey || st.draftLeaderId === other.riderKey);
          if (lockedBehindOther) continue;

          const accelDelta = st.accelMps2 - other.accelMps2;
          const speedDelta = st.speedMps - other.speedMps;
          const isPlayerSeekingOuterSide =
            st.playerLaneSideDir !== 0 &&
            (sideOuterTargetM - st.laneM) * st.playerLaneSideDir > 0.35;
          const isEarlyMovingUpAvoidance =
            st.isMovingUp &&
            !st.isWheelLocked &&
            (speedDelta >= 0.18 || accelDelta >= 0.10);
          const hasBreakoutSurge =
            isSteppingIntoWind ||
            isPlayerSeekingOuterSide ||
            isEarlyMovingUpAvoidance ||
            st.hasBrokenOut ||
            accelDelta >= WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2 ||
            speedDelta >= WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS;

          if (hasBreakoutSurge && Math.abs(other.laneM - st.laneM) < triggerLat) {
            passTarget = other;
            break;
          }
        }

        if (passTarget !== null) {
          st.passTargetId = passTarget.riderKey;
          st.passSide = this.choosePassSideOnce(rank, count, st, passTarget);
        }
      }

      if (passTarget !== null && st.passSide !== 0) {
        const targetHolding =
          !passTarget.isPulling &&
          !passTarget.isAttacking &&
          !passTarget.isChasing &&
          !passTarget.isSprinting &&
          !passTarget.effectiveRotatingOff &&
          (passTarget.wheelLockLeaderId !== null || passTarget.draftLeaderId !== null);
        const clearance =
          st.isSprinting || passTarget.isSprinting ? 1.18 : targetHolding ? 1.12 : 1.08;
        const passLane = clamp(
          passTarget.laneM + st.passSide * clearance,
          minLane,
          maxLane
        );
        const alreadyClearOfRotatingTarget =
          passTarget.effectiveRotatingOff &&
          (desiredLane - passTarget.laneM) * st.passSide >= clearance;
        const alreadyClearOnRequestedSide =
          st.playerLaneSideDir !== 0 &&
          (desiredLane - passTarget.laneM) * st.passSide >= clearance;
        if (!alreadyClearOfRotatingTarget && !alreadyClearOnRequestedSide) {
          const relDist = st.visualDistM - passTarget.visualDistM;
          if (relDist <= 1.0) {
            desiredLane = passLane;
          } else {
            const clearT = clamp((relDist - 1.0) / 0.8, 0, 1);
            desiredLane = passLane + (desiredLane - passLane) * clearT;
          }
        }
      }

      // Universal Peloton Corridor Yielding: when a cruising/drafting rider has an active sprint train
      // alongside or approaching from behind (-2.1m..5.4m, within 1.18m laterally) or a faster rider
      // sacrificing extra watts to push through (0.2m..4.8m back, within 1.05m laterally), proactively
      // nudge aside so trains stay cohesive instead of getting bumped or pinched mid-pass.
      if (
        hasActivePushOrTrainRider &&
        isDraftingOrCruising &&
        !st.isInActiveSprintTrain &&
        !st.isActivelyChasing &&
        !st.isPushingThroughTraffic &&
        st.playerLaneSideDir === 0
      ) {
        let approachingLaneM = 0;
        let approachingDistM = Infinity;
        let approachingIsTrain = false;
        let approachingTrainNormX = 0;
        if (hasActiveSprintTrainRider || hasActiveChaseCoalitionRider) {
          for (let rFwd = rank + 1; rFwd < count; rFwd++) {
            const fwdSt = this.activeStates[this.sortedIndices[rFwd]]!;
            if (fwdSt.visualDistM - st.visualDistM > 2.6) break;
            const dzBehind = st.smoothBaseDistM - fwdSt.smoothBaseDistM;
            if (
              dzBehind < -2.1 ||
              fwdSt.effectiveRotatingOff ||
              (!fwdSt.isInActiveSprintTrain && !fwdSt.isActivelyChasing)
            ) {
              continue;
            }
            if (Math.abs(fwdSt.laneM - st.laneM) <= 1.18) {
              const effDist = Math.max(0, dzBehind);
              if (effDist < approachingDistM) {
                approachingDistM = effDist;
                approachingLaneM = fwdSt.laneM;
                approachingIsTrain = true;
                approachingTrainNormX = fwdSt.isInActiveSprintTrain
                  ? fwdSt.sprintTrainLaneNormX
                  : fwdSt.chaseFilterSide !== 0
                  ? fwdSt.chaseFilterSide * 0.9
                  : fwdSt.chaseLaneNormX;
              }
            }
          }
        }
        const maxBackVisualM =
          hasActiveSprintTrainRider || hasActiveChaseCoalitionRider ? 5.8 : 5.2;
        for (let rBack = rank - 1; rBack >= 0; rBack--) {
          const backSt = this.activeStates[this.sortedIndices[rBack]]!;
          if (st.visualDistM - backSt.visualDistM > maxBackVisualM) break;
          if (backSt.effectiveRotatingOff) continue;
          const dzBehind = st.smoothBaseDistM - backSt.smoothBaseDistM;

          if (backSt.isInActiveSprintTrain || backSt.isActivelyChasing) {
            if (dzBehind >= -2.1 && dzBehind <= 5.4 && Math.abs(backSt.laneM - st.laneM) <= 1.18) {
              const effDist = Math.max(0, dzBehind);
              if (effDist < approachingDistM) {
                approachingDistM = effDist;
                approachingLaneM = backSt.laneM;
                approachingIsTrain = true;
                approachingTrainNormX = backSt.isInActiveSprintTrain
                  ? backSt.sprintTrainLaneNormX
                  : backSt.chaseFilterSide !== 0
                  ? backSt.chaseFilterSide * 0.9
                  : backSt.chaseLaneNormX;
              }
            }
            continue;
          }

          const backIsPushing =
            backSt.isPushingThroughTraffic ||
            backSt.isAttacking ||
            backSt.isChasing ||
            backSt.isSprinting ||
            backSt.playerLaneSideDir !== 0;
          if (dzBehind < 0.2 || dzBehind > 4.8 || !backIsPushing) {
            continue;
          }
          if (Math.abs(backSt.laneM - st.laneM) <= 1.05 && dzBehind < approachingDistM) {
            approachingDistM = dzBehind;
            approachingLaneM = backSt.laneM;
            approachingIsTrain = false;
          }
        }
        if (approachingDistM < Infinity) {
          // For outer-gutter trains, always yield inward toward the 60% pack band so cruisers never get
          // trapped between the train and the outer curb; for center push-through riders, part cleanly aside.
          const yieldDir = approachingIsTrain
            ? Math.abs(approachingTrainNormX) >= 0.45
              ? approachingTrainNormX > 0
                ? -1
                : 1
              : bandCenter >= approachingLaneM
              ? 1
              : -1
            : Math.abs(st.laneM - approachingLaneM) > 0.08
            ? st.laneM >= approachingLaneM
              ? 1
              : -1
            : bandCenter >= approachingLaneM
            ? 1
            : -1;
          const urgency = clamp(1 - approachingDistM / 5.2, 0.25, 1.0);
          const yieldShift = (approachingIsTrain ? 0.64 : 0.55) + urgency * 0.34;
          const yieldedLane = approachingLaneM + yieldDir * yieldShift;
          if ((desiredLane - approachingLaneM) * yieldDir < yieldShift) {
            desiredLane = clamp(yieldedLane, envMin, envMax);
          }
        }
      }

      st.targetLaneM = clamp(desiredLane, minLane, maxLane);
    }

    // -------------------------------------------------------------------------
    // Pass 2: Critically Damped Solver Integration & Pre-Separation Snapshot
    // -------------------------------------------------------------------------
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const minL = st.minLaneM;
      const maxL = st.maxLaneM;
      const isNarrowingIn = st.laneM < minL - 0.05 || st.laneM > maxL + 0.05;
      const isOutsideEnv =
        st.isDraftingOrCruising && (st.laneM < st.envMinM - 0.06 || st.laneM > st.envMaxM + 0.06);
      const isUrgent =
        st.isSprinting ||
        st.isAttacking ||
        st.isChasing ||
        st.isPushingThroughTraffic ||
        st.effectiveRotatingOff ||
        st.passTargetId !== null ||
        isNarrowingIn ||
        isOutsideEnv ||
        st.sprintTrainStatus !== 'IDLE' ||
        st.isActivelyChasing ||
        st.chaseStatus === 'PEELING_OFF' ||
        (st.playerLaneSideDir !== 0 && Math.abs(st.targetLaneM - st.laneM) > 0.25);
      const cornerLatBoost = st.cornerSeverity * clamp(st.speedMps * 0.095, 0, 1.45);
      const baseMaxVel = isUrgent ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS : MAX_LANE_VEL_MPS;
      const maxVel = Math.max(baseMaxVel, MAX_LANE_VEL_MPS + cornerLatBoost);
      const isTrainOrSurfActive =
        st.isInActiveSprintTrain || st.sprintTrainStatus === 'WHEEL_SURFING';
      const steerGain =
        isTrainOrSurfActive || st.isActivelyChasing
          ? 5.0
          : st.isSprinting
          ? 3.8
          : st.effectiveRotatingOff || st.passTargetId !== null || isNarrowingIn || isOutsideEnv
          ? 3.4
          : 2.4 + st.cornerSeverity * 1.4;
      const maxAccel = Math.max(
        isTrainOrSurfActive || st.isActivelyChasing
          ? 8.6
          : isUrgent
          ? 6.5
          : NORMAL_MAX_LAT_ACCEL_MPS2,
        3.8 + st.cornerSeverity * 3.6
      );

      const err = st.targetLaneM - st.laneM;
      if ((isOutsideEnv || (isTrainOrSurfActive && st.followTargetId !== null)) && err * st.laneVelMps < 0) {
        st.laneVelMps *= 0.45;
      }
      const desiredVel = clamp(err * steerGain, -maxVel, maxVel);
      const dv = clamp(desiredVel - st.laneVelMps, -maxAccel * dt, maxAccel * dt);
      st.laneVelMps = clamp(st.laneVelMps + dv, -maxVel, maxVel);

      let nextLane = st.laneM + st.laneVelMps * dt;
      if ((err > 0 && nextLane > st.targetLaneM) || (err < 0 && nextLane < st.targetLaneM)) {
        nextLane = st.targetLaneM;
      }
      const boundMin = isNarrowingIn ? Math.min(minL, st.laneM) : minL;
      const boundMax = isNarrowingIn ? Math.max(maxL, st.laneM) : maxL;
      st.laneM = clamp(nextLane, boundMin, boundMax);
      st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
      st.preSepLaneM = st.laneM;
      st.preSepDistOffsetM = st.visualDistOffsetM;
    }

    // Precompute O(1) wheel-holder status once per rider before Pass 3 (avoids map lookups in pair loops)
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      let openGap = -1;
      let heldKey: string | null = null;
      if (
        !st.isPulling &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isSprinting &&
        !st.effectiveRotatingOff &&
        st.passTargetId === null &&
        !st.hasBrokenOut
      ) {
        let leadSt: PackRiderSpatialState | null = null;
        if (st.wheelLockLeaderId && st.wheelLockLeaderId !== st.draftLeaderId) {
          const m = this.stateMap.get(st.wheelLockLeaderId);
          if (m && m.lastSeenFrame === this.frameCounter) leadSt = m;
        } else if (st.draftLeaderIdx >= 0 && st.draftLeaderIdx < count) {
          const cSt = this.activeStates[st.draftLeaderIdx];
          if (cSt && cSt.riderKey === st.draftLeaderId) leadSt = cSt;
        }
        if (leadSt && !leadSt.effectiveRotatingOff) {
          const dLong = leadSt.visualDistM - st.visualDistM;
          if (
            dLong >= 0.5 &&
            dLong <= BIKE_LENGTH + 4.0 &&
            Math.abs(leadSt.laneM - st.laneM) <= 0.65
          ) {
            openGap = dLong > BIKE_LENGTH ? dLong - BIKE_LENGTH : 0;
            heldKey = leadSt.riderKey;
          }
        }
      }
      st.heldLeaderKey = heldKey;
      st.heldWheelOpenGapM = openGap;
      st.hadHardCoreContact = false;
    }

    // -------------------------------------------------------------------------
    // Pass 3: 3-Iteration Velocity-Capped Solid Elliptical Separation Solver
    // -------------------------------------------------------------------------
    for (let iter = 0; iter < SEPARATION_PASSES; iter++) {
      this.sortIndicesByVisualDist(count);
      const isLastIter = iter === SEPARATION_PASSES - 1;

      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;

        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const dDist = b.visualDistM - a.visualDistM;
          if (dDist >= MIN_LONG_M) break;

          const isFpPair = a.isFirstPersonFocus || b.isFirstPersonFocus;
          const isNarrowSector =
            a.usableHalfWidthM < 2.2 ||
            b.usableHalfWidthM < 2.2 ||
            a.twoWayBlend > 0.5 ||
            b.twoWayBlend > 0.5;
          const isTrainFormingOrPushPair =
            a.sprintTrainStatus === 'FORMING_TRAIN' ||
            b.sprintTrainStatus === 'FORMING_TRAIN' ||
            a.isPushingThroughTraffic ||
            b.isPushingThroughTraffic;
          const baseSoftLat =
            a.isSprinting || b.isSprinting
              ? MIN_LAT_SPRINT_M
              : isTrainFormingOrPushPair
              ? 0.70
              : isNarrowSector
              ? 0.76
              : SOFT_BUFFER_LAT_M;
          const reqSoftLat = isFpPair ? Math.max(baseSoftLat, FIRST_PERSON_MIN_LAT_M) : baseSoftLat;

          const u = clamp(dDist / MIN_LONG_M, 0, 1);
          let longWeight = 1.0;
          if (u > 0.72) {
            const t = (u - 0.72) / 0.28;
            longWeight = 1.0 - t * t * (3.0 - 2.0 * t);
          }

          const hardCoreLat = HARD_CORE_LAT_M * (0.88 + 0.12 * longWeight);
          let softBufferLat = reqSoftLat * (0.72 + 0.28 * longWeight);
          if (isFpPair && dDist < 1.35) {
            softBufferLat = Math.max(softBufferLat, FIRST_PERSON_MIN_LAT_M);
          }
          const tipStrength = 0.35 + 0.65 * longWeight;

          const dLane = b.laneM - a.laneM;
          const prevDLane = b.prevLaneM - a.prevLaneM;
          const crossedFrames =
            dDist < 1.65 &&
            Math.abs(prevDLane) >= 0.22 &&
            prevDLane * dLane <= 0;
          const absLat = Math.abs(dLane);
          const effectiveSignedSep = crossedFrames
            ? dLane * (prevDLane >= 0 ? 1 : -1)
            : absLat;
          const penHard = Math.max(0, hardCoreLat - effectiveSignedSep);
          const penSoft = Math.max(0, softBufferLat - effectiveSignedSep);

          if (penSoft > 0.0005) {
            // If `a` is a single-file paceline follower actively tucking directly behind `b`
            // (and not overlapping hubs side-by-side), space them longitudinally instead of shoving `a` sideways!
            const isSingleFileFollowerBehindLeader =
              dDist >= 0.70 &&
              a.archetype === 'paceline' &&
              !a.isPulling &&
              !a.isAttacking &&
              !a.isChasing &&
              !a.isSprinting &&
              !a.effectiveRotatingOff &&
              !b.effectiveRotatingOff &&
              (a.workingAheadIdx === b.activeIdx ||
                a.draftLeaderId === b.riderKey ||
                a.wheelLockLeaderId === b.riderKey);
            if (isSingleFileFollowerBehindLeader && a.maxNegOffsetM > 0) {
              const neededBack = Math.min(0.32, MIN_LONG_M - dDist + 0.04);
              a.visualDistOffsetM = clamp(
                a.visualDistOffsetM - neededBack,
                -a.maxNegOffsetM,
                a.maxPosOffsetM
              );
              a.visualDistM = a.smoothBaseDistM + a.visualDistOffsetM;
              continue;
            }

            const aOpenGap =
              a.heldWheelOpenGapM >= 0 && a.heldLeaderKey !== b.riderKey
                ? a.heldWheelOpenGapM
                : -1;
            const bOpenGap =
              b.heldWheelOpenGapM >= 0 && b.heldLeaderKey !== a.riderKey
                ? b.heldWheelOpenGapM
                : -1;
            const aHoldingWheel = aOpenGap >= 0;
            const bHoldingWheel = bOpenGap >= 0;
            const bCanStealAWheel =
              aHoldingWheel && dDist > 0.08 && aOpenGap >= WHEEL_LOCK_3D_GAP_STEAL_M;
            const aInActiveTrain = a.isInActiveSprintTrain && !a.effectiveRotatingOff;
            const bInActiveTrain = b.isInActiveSprintTrain && !b.effectiveRotatingOff;
            const aWheelSurfing = a.sprintTrainStatus === 'WHEEL_SURFING' && !a.effectiveRotatingOff;
            const bWheelSurfing = b.sprintTrainStatus === 'WHEEL_SURFING' && !b.effectiveRotatingOff;
            const aHasSprintTrainPriority = aInActiveTrain || aWheelSurfing;
            const bHasSprintTrainPriority = bInActiveTrain || bWheelSurfing;
            const aInActiveChase = a.isActivelyChasing && !a.effectiveRotatingOff;
            const bInActiveChase = b.isActivelyChasing && !b.effectiveRotatingOff;
            const aCohesiveTrain =
              aInActiveTrain &&
              (a.sprintTrainStatus === 'IN_TRAIN' ||
                a.sprintTrainStatus === 'LAUNCHING' ||
                a.sprintTrainSlotIndex === 0 ||
                a.hasTrailingTrainTeammate ||
                a.followTargetId !== null);
            const bCohesiveTrain =
              bInActiveTrain &&
              (b.sprintTrainStatus === 'IN_TRAIN' ||
                b.sprintTrainStatus === 'LAUNCHING' ||
                b.sprintTrainSlotIndex === 0 ||
                b.hasTrailingTrainTeammate ||
                b.followTargetId !== null);
            const aDominatesTrain =
              (aHasSprintTrainPriority && !bHasSprintTrainPriority) ||
              (aInActiveTrain && bWheelSurfing) ||
              (aCohesiveTrain && !bCohesiveTrain && a.teamKey !== b.teamKey);
            const bDominatesTrain =
              (bHasSprintTrainPriority && !aHasSprintTrainPriority) ||
              (bInActiveTrain && aWheelSurfing) ||
              (bCohesiveTrain && !aCohesiveTrain && a.teamKey !== b.teamKey);
            const aDominatesChase = aInActiveChase && !bInActiveChase && !bHasSprintTrainPriority;
            const bDominatesChase = bInActiveChase && !aInActiveChase && !aHasSprintTrainPriority;
            const aPriority =
              a.isMovingUp ||
              a.isPushingThroughTraffic ||
              a.isAttacking ||
              a.isChasing ||
              a.isSprinting ||
              a.playerLaneSideDir !== 0 ||
              aHasSprintTrainPriority ||
              aInActiveChase;
            const bPriority =
              b.isMovingUp ||
              b.isPushingThroughTraffic ||
              b.isAttacking ||
              b.isChasing ||
              b.isSprinting ||
              b.playerLaneSideDir !== 0 ||
              bHasSprintTrainPriority ||
              bInActiveChase;

            let dir: 1 | -1;
            if (crossedFrames) {
              // Anti-tunneling: preserve pre-step side when two overlapping bikes try to cross laterally
              dir = prevDLane >= 0 ? 1 : -1;
            } else if (a.effectiveRotatingOff && !b.effectiveRotatingOff && absLat < 0.45) {
              const ds = a.dropBackSide !== 0 ? a.dropBackSide : this.groupDropSide[a.groupIndex] || 1;
              dir = ds >= 0 ? -1 : 1;
            } else if (b.effectiveRotatingOff && !a.effectiveRotatingOff && absLat < 0.45) {
              const ds = b.dropBackSide !== 0 ? b.dropBackSide : this.groupDropSide[b.groupIndex] || 1;
              dir = ds >= 0 ? 1 : -1;
            } else if (aDominatesTrain && absLat <= 0.34) {
              // Deflect cutting passive rival away from our wheel-hold direction (or inward away from outer-gutter train)
              if (a.followTargetId !== null && Math.abs(a.targetLaneM - a.laneM) > 0.14) {
                dir = a.targetLaneM < a.laneM ? 1 : -1;
              } else if (Math.abs(a.sprintTrainLaneNormX) >= 0.45) {
                dir = a.sprintTrainLaneNormX > 0 ? -1 : 1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : a.laneM >= a.corridorCenterM ? -1 : 1;
              }
            } else if (bDominatesTrain && absLat <= 0.34) {
              if (b.followTargetId !== null && Math.abs(b.targetLaneM - b.laneM) > 0.14) {
                dir = b.targetLaneM < b.laneM ? -1 : 1;
              } else if (Math.abs(b.sprintTrainLaneNormX) >= 0.45) {
                dir = b.sprintTrainLaneNormX > 0 ? 1 : -1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : b.laneM >= b.corridorCenterM ? 1 : -1;
              }
            } else if (aDominatesChase && absLat <= 0.24) {
              if (a.chaseFilterSide !== 0) {
                dir = a.chaseFilterSide > 0 ? -1 : 1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : a.laneM >= a.corridorCenterM ? -1 : 1;
              }
            } else if (bDominatesChase && absLat <= 0.24) {
              if (b.chaseFilterSide !== 0) {
                dir = b.chaseFilterSide > 0 ? 1 : -1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : b.laneM >= b.corridorCenterM ? 1 : -1;
              }
            } else if (absLat > 0.02) {
              dir = dLane >= 0 ? 1 : -1;
            } else if (a.passTargetId === b.riderKey && a.passSide !== 0) {
              dir = a.passSide === 1 ? -1 : 1;
            } else if (b.passTargetId === a.riderKey && b.passSide !== 0) {
              dir = b.passSide;
            } else if (bHoldingWheel && !aHoldingWheel) {
              dir = b.laneM >= b.corridorCenterM ? 1 : -1;
            } else if (Math.abs(a.laneM - a.corridorCenterM) > a.corridorHalfSpanM * 0.65) {
              dir = a.laneM >= a.corridorCenterM ? -1 : 1;
            } else {
              dir = (a.seed ^ b.seed) & 1 ? 1 : -1;
            }

            let wA = 0.5;
            let wB = 0.5;
            if (a.effectiveRotatingOff && !b.effectiveRotatingOff) {
              wA = 1.0;
              wB = 0.0;
            } else if (b.effectiveRotatingOff && !a.effectiveRotatingOff) {
              wA = 0.0;
              wB = 1.0;
            } else if (aDominatesTrain) {
              // Active cohesive sprint train riders hold highest lateral priority; deflect bumping rivals
              wA = 0.02;
              wB = 0.98;
            } else if (bDominatesTrain) {
              wA = 0.98;
              wB = 0.02;
            } else if (aDominatesChase) {
              // Active ChaseCoalition paceline & outside-filtering riders hold higher lateral collision priority than passive peloton riders
              wA = 0.04;
              wB = 0.96;
            } else if (bDominatesChase) {
              wA = 0.96;
              wB = 0.04;
            } else if (bCanStealAWheel) {
              wA = 0.88;
              wB = 0.12;
            } else if (aPriority && !bPriority) {
              wA = bHoldingWheel ? 0.72 : 0.20;
              wB = 1.0 - wA;
            } else if (bPriority && !aPriority) {
              wB = aHoldingWheel ? 0.72 : 0.20;
              wA = 1.0 - wB;
            } else if (bHoldingWheel && !aHoldingWheel) {
              wA = 0.94;
              wB = 0.06;
            } else if (aHoldingWheel && !bHoldingWheel) {
              wA = 0.06;
              wB = 0.94;
            } else if (isFpPair) {
              wA = a.isFirstPersonFocus ? 0.25 : 0.75;
              wB = b.isFirstPersonFocus ? 0.25 : 0.75;
            } else if (dDist > 0.5) {
              const rearFrac = clamp((dDist - 0.5) / 0.5, 0, 1);
              wA = 0.5 + 0.25 * rearFrac;
              wB = 0.5 - 0.25 * rearFrac;
            }

            if (
              a.isDraftingOrCruising &&
              b.isDraftingOrCruising &&
              penSoft < 0.37 &&
              b.envMaxM - b.envMinM >= 2.4
            ) {
              const aOutsidePush =
                (-dir < 0 && a.laneM <= a.envMinM + 0.04 && b.laneM < b.envMaxM - 0.35) ||
                (-dir > 0 && a.laneM >= a.envMaxM - 0.04 && b.laneM > b.envMinM + 0.35);
              const bOutsidePush =
                (dir < 0 && b.laneM <= b.envMinM + 0.04 && a.laneM < a.envMaxM - 0.35) ||
                (dir > 0 && b.laneM >= b.envMaxM - 0.04 && a.laneM > a.envMinM + 0.35);
              if (aOutsidePush && !bOutsidePush) {
                wA = 0.12;
                wB = 0.88;
              } else if (bOutsidePush && !aOutsidePush) {
                wA = 0.88;
                wB = 0.12;
              }
            }

            // Tier 1 (Hard Core < ~0.48m): strict non-overlap for frames/wheels/bars;
            // Tier 2 (Soft Buffer ~0.48..0.82m): gentle shoulder-rubbing lateral separation without braking.
            let deltaA: number;
            let deltaB: number;
            if (penHard > 0) {
              a.hadHardCoreContact = true;
              b.hadHardCoreContact = true;
              const hardPush = penHard * 0.98 * Math.max(0.75, tipStrength);
              const softPush = Math.max(0, penSoft - penHard) * 0.44 * tipStrength;
              // Active sprint trains & chase pacelines absorb minimal Hard-Core deflection (10-12%) vs passive riders
              // while still guaranteeing full physical frame non-overlap.
              const hardMinW =
                aDominatesTrain || bDominatesTrain
                  ? 0.10
                  : aDominatesChase || bDominatesChase
                  ? 0.12
                  : 0.24;
              const hardWA =
                a.effectiveRotatingOff !== b.effectiveRotatingOff
                  ? wA
                  : clamp(wA, hardMinW, 1.0 - hardMinW);
              const hardWB = 1.0 - hardWA;
              deltaA = -dir * (hardPush * hardWA + softPush * wA);
              deltaB = dir * (hardPush * hardWB + softPush * wB);
            } else {
              const push = penSoft * 0.44 * tipStrength;
              deltaA = -dir * push * wA;
              deltaB = dir * push * wB;
            }

            const minBoundA = Math.min(a.minLaneM, a.laneM);
            const maxBoundA = Math.max(a.maxLaneM, a.laneM);
            const minBoundB = Math.min(b.minLaneM, b.laneM);
            const maxBoundB = Math.max(b.maxLaneM, b.laneM);

            const prevA = a.laneM;
            const nextA = clamp(prevA + deltaA, minBoundA, maxBoundA);
            const unappliedA = deltaA - (nextA - prevA);

            const prevB = b.laneM;
            const adjDeltaB = deltaB - unappliedA;
            const nextB = clamp(prevB + adjDeltaB, minBoundB, maxBoundB);
            const unappliedB = adjDeltaB - (nextB - prevB);

            b.laneM = nextB;
            a.laneM = clamp(nextA - unappliedB, minBoundA, maxBoundA);
          }

          // Final pass emergency longitudinal bumper ONLY on Hard-Core frame/wheel overlap (never in Soft Buffer),
          // never shoving an actively filtering rider forward, and never shoving an active sprint train,
          // wheel-surfing sprinter, or chase paceline rider backwards off their mate's wheel when bumped by a passive rider.
          if (isLastIter) {
            const absLatAfter = Math.abs(b.laneM - a.laneM);
            const aProtTrain =
              (a.isInActiveSprintTrain || a.sprintTrainStatus === 'WHEEL_SURFING' || a.isActivelyChasing) &&
              !a.effectiveRotatingOff;
            const bProtTrain =
              (b.isInActiveSprintTrain || b.sprintTrainStatus === 'WHEEL_SURFING' || b.isActivelyChasing) &&
              !b.effectiveRotatingOff;
            if (
              absLatAfter < hardCoreLat - 0.02 &&
              (a.maxNegOffsetM > 0 || (b.maxPosOffsetM > 0 && b.playerLaneSideDir === 0))
            ) {
              const neededPush = Math.min(0.18, (MIN_LONG_M - dDist) * 0.5);
              if (a.maxNegOffsetM > 0 && !(aProtTrain && !bProtTrain)) {
                const aMin = Math.min(-a.maxNegOffsetM, a.visualDistOffsetM);
                const aMax = Math.max(a.maxPosOffsetM, a.visualDistOffsetM);
                a.visualDistOffsetM = clamp(a.visualDistOffsetM - neededPush, aMin, aMax);
                a.visualDistM = a.smoothBaseDistM + a.visualDistOffsetM;
              }
              if (
                dDist < 1.5 &&
                b.maxPosOffsetM > 0 &&
                b.playerLaneSideDir === 0 &&
                !(bProtTrain && !aProtTrain)
              ) {
                const bMin = Math.min(-b.maxNegOffsetM, b.visualDistOffsetM);
                const bMax = Math.max(b.maxPosOffsetM, b.visualDistOffsetM);
                const bPush = aProtTrain && !bProtTrain
                  ? Math.min(0.14, (1.6 - dDist) * 0.35)
                  : Math.min(0.08, (1.5 - dDist) * 0.25);
                b.visualDistOffsetM = clamp(b.visualDistOffsetM + bPush, bMin, bMax);
                b.visualDistM = b.smoothBaseDistM + b.visualDistOffsetM;
              }
            }
          }
        }
      }
    }

    // Strict per-frame velocity cap on cumulative Pass 3 separation impulses (no frame-to-frame shoves),
    // with Hard Core frame contact allowed to match fast-evade steering speed so bikes cannot outrun separation.
    const maxSoftSepLat = SEP_MAX_LAT_VEL_MPS * dt;
    const maxHardSepLat = MAX_LANE_VEL_SPRINT_OR_EVADE_MPS * dt;
    const maxSepLong = SEP_MAX_LONG_VEL_MPS * dt;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      if (!st.hasRenderedOnce) continue;

      const maxSepLat = st.hadHardCoreContact ? maxHardSepLat : maxSoftSepLat;
      const latDelta = st.laneM - st.preSepLaneM;
      if (latDelta > maxSepLat || latDelta < -maxSepLat) {
        const minB = Math.min(st.minLaneM, st.preSepLaneM);
        const maxB = Math.max(st.maxLaneM, st.preSepLaneM);
        st.laneM = clamp(
          st.preSepLaneM + clamp(latDelta, -maxSepLat, maxSepLat),
          minB,
          maxB
        );
      }

      const longDelta = st.visualDistOffsetM - st.preSepDistOffsetM;
      if (longDelta > maxSepLong || longDelta < -maxSepLong) {
        const minLongB = Math.min(-st.maxNegOffsetM, st.preSepDistOffsetM);
        const maxLongB = Math.max(st.maxPosOffsetM, st.preSepDistOffsetM);
        st.visualDistOffsetM = clamp(
          st.preSepDistOffsetM + clamp(longDelta, -maxSepLong, maxSepLong),
          minLongB,
          maxLongB
        );
        st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
      }
    }

    // -------------------------------------------------------------------------
    // Pass 4: Critically-Damped Render Output Layer, Smooth Steer Yaw & 3D Aero Sync
    // -------------------------------------------------------------------------
    const renderLaneAlpha = 1 - Math.exp(-RENDER_LANE_SMOOTH_RATE * dt);
    const renderDistAlpha = 1 - Math.exp(-RENDER_DIST_SMOOTH_RATE * dt);
    const maxRenderDistStep = RENDER_DIST_MAX_RATE_MPS * dt;
    const velAlpha = 1 - Math.exp(-10.0 * dt);
    const yawAlpha = 1 - Math.exp(-8.0 * dt);

    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const isNarrowingRender =
        st.renderLaneM < st.minLaneM - 0.05 || st.renderLaneM > st.maxLaneM + 0.05;
      const isFastLat =
        st.isSprinting ||
        st.isAttacking ||
        st.isChasing ||
        st.effectiveRotatingOff ||
        st.passTargetId !== null ||
        isNarrowingRender ||
        st.sprintTrainStatus !== 'IDLE' ||
        st.isActivelyChasing ||
        st.chaseStatus === 'PEELING_OFF' ||
        st.isPushingThroughTraffic ||
        st.hadHardCoreContact ||
        (st.playerLaneSideDir !== 0 && Math.abs(st.targetLaneM - st.renderLaneM) > 0.25);
      const cornerLatBoost = st.cornerSeverity * clamp(st.speedMps * 0.095, 0, 1.45);
      const baseMaxVel = isFastLat ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS : MAX_LANE_VEL_MPS;
      const maxVel = Math.max(baseMaxVel, MAX_LANE_VEL_MPS + cornerLatBoost);

      const realizedVel =
        this.frameCounter <= 1 ? 0 : clamp((st.laneM - st.prevLaneM) / dt, -maxVel, maxVel);
      st.laneVelMps = clamp(
        st.laneVelMps + (realizedVel - st.laneVelMps) * velAlpha,
        -maxVel,
        maxVel
      );

      if (!st.hasRenderedOnce) {
        st.renderLaneM = clamp(st.laneM, st.minLaneM, st.maxLaneM);
        st.prevRenderLaneM = st.renderLaneM;
        st.renderDistOffsetM = st.visualDistOffsetM;
        st.renderLaneVelMps = 0;
        st.hasRenderedOnce = true;
      } else {
        st.prevRenderLaneM = st.renderLaneM;
        const baseRenderVel = isFastLat
          ? RENDER_LANE_MAX_VEL_SPRINT_MPS
          : RENDER_LANE_MAX_VEL_MPS;
        const maxRenderLatVel = Math.max(baseRenderVel, RENDER_LANE_MAX_VEL_MPS + cornerLatBoost);
        const maxRenderAccel = Math.max(isFastLat ? 4.8 : 3.0, 3.0 + st.cornerSeverity * 3.4);
        const laneErr = st.laneM - st.renderLaneM;
        const desiredRenderVel = clamp(
          (laneErr * renderLaneAlpha) / dt,
          -maxRenderLatVel,
          maxRenderLatVel
        );
        const dv = clamp(
          desiredRenderVel - st.renderLaneVelMps,
          -maxRenderAccel * dt,
          maxRenderAccel * dt
        );
        st.renderLaneVelMps = clamp(
          st.renderLaneVelMps + dv,
          -maxRenderLatVel,
          maxRenderLatVel
        );

        let nextRenderLane = st.renderLaneM + st.renderLaneVelMps * dt;
        if ((laneErr > 0 && nextRenderLane > st.laneM) || (laneErr < 0 && nextRenderLane < st.laneM)) {
          nextRenderLane = st.laneM;
        }
        const renderMinB = isNarrowingRender
          ? Math.min(st.minLaneM, st.renderLaneM)
          : st.minLaneM;
        const renderMaxB = isNarrowingRender
          ? Math.max(st.maxLaneM, st.renderLaneM)
          : st.maxLaneM;
        st.renderLaneM = clamp(nextRenderLane, renderMinB, renderMaxB);

        const rawDistStep = (st.visualDistOffsetM - st.renderDistOffsetM) * renderDistAlpha;
        const nextRenderDistOffset =
          st.renderDistOffsetM + clamp(rawDistStep, -maxRenderDistStep, maxRenderDistStep);
        const minRenderDistB = Math.min(-st.maxNegOffsetM, st.renderDistOffsetM);
        const maxRenderDistB = Math.max(st.maxPosOffsetM, st.renderDistOffsetM);
        st.renderDistOffsetM = clamp(nextRenderDistOffset, minRenderDistB, maxRenderDistB);
      }

      st.placement.visualDistM = st.smoothBaseDistM + st.renderDistOffsetM;
    }

    // Pass 4b: Render-Layer Hard Core Non-Overlap Guard
    // Prevents lagged renderLaneM trajectories from crossing/clipping bike frames when two riders
    // swap lanes in opposite directions while overlapping longitudinally (< 1.50m).
    for (let k = 1; k < count; k++) {
      const keyIdx = this.sortedIndices[k];
      const keyDist = this.activeStates[keyIdx]!.placement.visualDistM;
      let j = k - 1;
      while (j >= 0 && this.activeStates[this.sortedIndices[j]]!.placement.visualDistM > keyDist) {
        this.sortedIndices[j + 1] = this.sortedIndices[j];
        j--;
      }
      this.sortedIndices[j + 1] = keyIdx;
    }

    for (let iter = 0; iter < 2; iter++) {
      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;
        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const dRenderDist = b.placement.visualDistM - a.placement.visualDistM;
          if (dRenderDist >= 1.36) break;

          const reqHardLat = HARD_CORE_LAT_M;
          const dRLane = b.renderLaneM - a.renderLaneM;
          const prevDRLane = b.prevRenderLaneM - a.prevRenderLaneM;
          const crossedRender =
            Math.abs(prevDRLane) >= 0.25 && prevDRLane * dRLane <= 0;

          let dir: 1 | -1;
          if (crossedRender) {
            dir = prevDRLane >= 0 ? 1 : -1;
          } else if (Math.abs(dRLane) > 0.01) {
            dir = dRLane >= 0 ? 1 : -1;
          } else {
            const simDiff = b.laneM - a.laneM;
            dir = Math.abs(simDiff) > 0.01 ? (simDiff >= 0 ? 1 : -1) : (a.seed ^ b.seed) & 1 ? 1 : -1;
          }

          const signedSep = dRLane * dir;
          if (signedSep >= reqHardLat - 0.001) continue;

          const pen = reqHardLat - signedSep;
          const aTrain = a.isInActiveSprintTrain && !a.effectiveRotatingOff;
          const bTrain = b.isInActiveSprintTrain && !b.effectiveRotatingOff;
          const aChase = a.isActivelyChasing && !a.effectiveRotatingOff;
          const bChase = b.isActivelyChasing && !b.effectiveRotatingOff;
          const wA =
            aTrain && !bTrain
              ? 0.12
              : bTrain && !aTrain
              ? 0.88
              : aChase && !bChase
              ? 0.14
              : bChase && !aChase
              ? 0.86
              : 0.50;
          const wB = 1.0 - wA;
          const dA = -dir * pen * wA;
          const dB = dir * pen * wB;

          const minA = Math.min(a.minLaneM, a.renderLaneM);
          const maxA = Math.max(a.maxLaneM, a.renderLaneM);
          const minB = Math.min(b.minLaneM, b.renderLaneM);
          const maxB = Math.max(b.maxLaneM, b.renderLaneM);

          const prevA = a.renderLaneM;
          const nextA = clamp(prevA + dA, minA, maxA);
          const unA = dA - (nextA - prevA);

          const prevB = b.renderLaneM;
          const adjB = dB - unA;
          const nextB = clamp(prevB + adjB, minB, maxB);
          const unB = adjB - (nextB - prevB);

          b.renderLaneM = nextB;
          a.renderLaneM = clamp(nextA - unB, minA, maxA);
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const renderVisualDistM = st.placement.visualDistM;
      const speedBlend = clamp(st.speedMps / 2.0, 0, 1);
      const targetSteerYaw = clamp(
        (st.renderLaneVelMps / Math.max(4.5, st.speedMps)) * speedBlend,
        -0.15,
        0.15
      );
      st.steerYawRad += (targetSteerYaw - st.steerYawRad) * yawAlpha;

      st.placement.laneM = st.renderLaneM;
      st.placement.laneVelMps = st.renderLaneVelMps;
      st.placement.steerYawRad = st.steerYawRad;

      // Sync exact physical lateral AND longitudinal coordinates for 3D aerodynamic drafting
      riders[i].lane3dM = st.renderLaneM;
      riders[i].dist3dM = renderVisualDistM;
      riders[i].pacelineWorkingLane3dM = this.groupColumnLane[st.groupIndex];
    }
  }

  private pushCandidate(
    candCount: number,
    laneVal: number,
    leaderId: string | null,
    isWorkAhead: number,
    minLaneM = -ROAD_USABLE_HALF_WIDTH_M,
    maxLaneM = ROAD_USABLE_HALF_WIDTH_M,
    leaderIdx = -1
  ): number {
    if (candCount >= MAX_DRAFT_CANDIDATES) return candCount;
    const cLane = clamp(laneVal, minLaneM, maxLaneM);
    if (leaderId === null && isWorkAhead === 0) {
      for (let e = 0; e < candCount; e++) {
        if (Math.abs(this.candidateLanes[e] - cLane) < 0.025) {
          return candCount;
        }
      }
    }
    this.candidateLanes[candCount] = cLane;
    this.candidateLeaderIds[candCount] = leaderId;
    this.candidateLeaderIndices[candCount] = leaderIdx;
    this.candidateIsWorkingAhead[candCount] = isWorkAhead;
    return candCount + 1;
  }

  private choosePassSideOnce(
    rank: number,
    count: number,
    st: PackRiderSpatialState,
    target: PackRiderSpatialState
  ): 1 | -1 {
    const minL = st.minLaneM;
    const maxL = st.maxLaneM;
    const clearance = st.isSprinting || target.isSprinting ? 1.18 : 1.08;
    const candLeft = target.laneM - clearance;
    const candRight = target.laneM + clearance;
    const leftFits = candLeft >= minL + 0.08;
    const rightFits = candRight <= maxL - 0.08;

    let leftScore = candLeft < minL ? -100 : leftFits ? 0.25 : -12;
    let rightScore = candRight > maxL ? -100 : rightFits ? 0.25 : -12;
    let leftClearAhead = leftFits;
    let rightClearAhead = rightFits;

    let sumLane = 0;
    let centroidCount = 0;

    for (let r = rank - 1; r >= 0; r--) {
      const other = this.activeStates[this.sortedIndices[r]]!;
      const dLong = other.visualDistM - st.visualDistM;
      if (dLong < -6.0) break;
      if (other !== st && other !== target) {
        sumLane += other.laneM;
        centroidCount++;
        if (dLong >= -2.2) {
          if (Math.abs(other.laneM - candLeft) < 0.92) {
            leftScore -= 1.5;
            leftClearAhead = false;
          }
          if (Math.abs(other.laneM - candRight) < 0.92) {
            rightScore -= 1.5;
            rightClearAhead = false;
          }
        }
      }
    }

    for (let r = rank + 1; r < count; r++) {
      const other = this.activeStates[this.sortedIndices[r]]!;
      const dLong = other.visualDistM - st.visualDistM;
      if (dLong > 6.2) break;
      if (other !== st && other !== target) {
        sumLane += other.laneM;
        centroidCount++;
        if (dLong <= 5.8) {
          const penalty = dLong > 0.3 ? 2.8 : 1.5;
          if (Math.abs(other.laneM - candLeft) < 0.92) {
            leftScore -= penalty;
            leftClearAhead = false;
          }
          if (Math.abs(other.laneM - candRight) < 0.92) {
            rightScore -= penalty;
            rightClearAhead = false;
          }
        }
      }
    }

    // Nearest open gap & closer open road-edge bias (without overriding 30-50m corner lookahead)
    const distToLeftEdge = Math.max(0, st.laneM - minL);
    const distToRightEdge = Math.max(0, maxL - st.laneM);
    if (leftClearAhead && rightClearAhead) {
      if (distToLeftEdge < distToRightEdge) {
        leftScore += clamp((distToRightEdge - distToLeftEdge) * 0.38, 0, 0.95);
      } else {
        rightScore += clamp((distToLeftEdge - distToRightEdge) * 0.38, 0, 0.95);
      }
    } else if (leftClearAhead && !rightClearAhead) {
      leftScore += 0.65;
    } else if (rightClearAhead && !leftClearAhead) {
      rightScore += 0.65;
    }

    leftScore -= Math.abs(candLeft - st.laneM) * 0.22;
    rightScore -= Math.abs(candRight - st.laneM) * 0.22;

    if (centroidCount > 0) {
      // Favor whichever outside side of the line/peloton is open (for all passers moving up)
      const centroidLane = sumLane / centroidCount;
      const outsideWeight = st.isAttacking || st.isChasing || st.isSprinting ? 0.50 : 0.26;
      leftScore += Math.abs(candLeft - centroidLane) * outsideWeight;
      rightScore += Math.abs(candRight - centroidLane) * outsideWeight;
    }

    if (target.effectiveRotatingOff) {
      // Pass on the working side opposite the rotating-off rider's drop-back channel
      const dropSide =
        target.dropBackSide !== 0
          ? target.dropBackSide
          : this.groupDropSide[target.groupIndex] ?? -1;
      if (dropSide < 0) rightScore += 2.2;
      else leftScore += 2.2;
    }

    const latOffset = st.laneM - target.laneM;
    if (latOffset < -0.05) leftScore += 0.35;
    else if (latOffset > 0.05) rightScore += 0.35;

    if (Math.abs(st.lookaheadCornerCurv) > 0.0025) {
      // 30-50m corner lookahead: bias passing side away from the closing inside gutter
      const cornerBiasStrength = clamp((Math.abs(st.lookaheadCornerCurv) - 0.0025) / 0.010, 0, 1);
      if (st.lookaheadCornerCurv > 0) {
        // Right turn approaching -> right edge (+1) is inside gutter; prefer outside left (-1)
        leftScore += cornerBiasStrength * 2.6;
        rightScore -= cornerBiasStrength * 1.4;
      } else {
        // Left turn approaching -> left edge (-1) is inside gutter; prefer outside right (+1)
        rightScore += cornerBiasStrength * 2.6;
        leftScore -= cornerBiasStrength * 1.4;
      }
    }

    if (st.playerLaneSideDir === -1 && candLeft >= minL) {
      leftScore += 3.0;
    } else if (st.playerLaneSideDir === 1 && candRight <= maxL) {
      rightScore += 3.0;
    }

    return rightScore >= leftScore ? 1 : -1;
  }

  /**
   * Returns live wheel-to-wheel open gap in meters if `rider` is actively holding
   * a leader's wheel (not pulling/attacking/sprinting/rotating-off/passing), or -1 otherwise.
   */
  private getHeldWheelOpenGapM(
    rider: PackRiderSpatialState,
    excludeLeaderKey: string
  ): number {
    if (
      rider.isPulling ||
      rider.isAttacking ||
      rider.isChasing ||
      rider.isSprinting ||
      rider.effectiveRotatingOff ||
      rider.passTargetId !== null ||
      rider.hasBrokenOut
    ) {
      return -1;
    }
    const leaderKey = rider.wheelLockLeaderId ?? rider.draftLeaderId;
    if (!leaderKey || leaderKey === excludeLeaderKey) return -1;
    const leadSt = this.stateMap.get(leaderKey);
    if (!leadSt || leadSt.lastSeenFrame !== this.frameCounter || leadSt.effectiveRotatingOff) {
      return -1;
    }
    const dLong = leadSt.visualDistM - rider.visualDistM;
    if (dLong < 0.5 || dLong > BIKE_LENGTH + 4.0) return -1;
    if (Math.abs(leadSt.laneM - rider.laneM) > 0.65) return -1;
    return Math.max(0, dLong - BIKE_LENGTH);
  }

  private getOrInitState(
    riderKey: string,
    initialDistM: number,
    rawLaneOffset: number
  ): PackRiderSpatialState {
    let st = this.stateMap.get(riderKey);
    if (!st) {
      const seed = hashStringFNV1a(riderKey);
      const personalBiasM = (((seed % 281) / 280) * 2 - 1) * 0.14;
      const slotFrac = (((seed >>> 9) % 1024) / 1023) * 2 - 1;
      const weavePhase = ((seed >>> 19) % 628) * 0.01;
      const weaveFreq = 0.22 + ((seed >>> 5) % 19) * 0.01;
      const initialLane = clamp(
        clamp(rawLaneOffset, -1.0, 1.0) * 2.2 + personalBiasM,
        -2.8,
        2.8
      );

      st = {
        riderKey,
        seed,
        personalBiasM,
        slotFrac,
        weavePhase,
        weaveFreq,

        laneM: initialLane,
        laneVelMps: 0,
        steerYawRad: 0,

        hasRenderedOnce: false,
        isFirstPersonFocus: false,
        renderLaneM: initialLane,
        prevRenderLaneM: initialLane,
        renderLaneVelMps: 0,
        renderDistOffsetM: 0,
        laneTargetCooldownSec: 0,
        preSepLaneM: initialLane,
        preSepDistOffsetM: 0,
        hadHardCoreContact: false,

        smoothBaseDistM: initialDistM,
        visualDistOffsetM: 0,
        visualDistM: initialDistM,

        passTargetId: null,
        passSide: 0,
        draftLeaderId: null,
        draftStickTimerSec: 0,

        isWheelLocked: false,
        wheelLockLeaderId: null,
        hasBrokenOut: false,
        accelMps2: 0,
        draftLeaderIdx: -1,
        heldLeaderKey: null,
        heldWheelOpenGapM: -1,

        lastSeenFrame: 0,
        activeIdx: 0,
        rawDistM: initialDistM,
        speedMps: 0,
        grade: 0,
        teamKey: '',
        isTeamLeader: false,
        followTargetId: null,
        leaderProtectJobCode: 0,
        protectStageJobCode: 0,
        isHealthyForProtectWheel: false,
        isProtectWheelEligible: false,
        protectTargetIdx: -1,
        protectTargetKey: null,

        isGroupRide: false,
        groupPosition: 0,
        contestingBannerDistM: Number.NaN,

        isPulling: false,
        isRotatingOff: false,
        effectiveRotatingOff: false,
        isAttacking: false,
        isChasing: false,
        isSprinting: false,
        isNeutralized: false,

        wasPullingRecentlySec: 0,
        dropBackSide: 0,
        preferredRotateOffSide: 0,
        playerLaneSideDir: 0,
        prevPlayerLaneSideDir: 0,
        forceWakeSearch: false,
        sprintTrainStatus: 'IDLE',
        sprintTrainTeam: null,
        sprintTrainPhase: null,
        isInActiveSprintTrain: false,
        sprintTrainLaneNormX: 0,
        sprintTrainPeelSide: 0,
        sprintTrainFilterSide: 0,
        sprintTrainSlotIndex: -1,
        hasTrailingTrainTeammate: false,
        chaseStatus: 'IDLE',
        isInActiveChasePaceline: false,
        isActivelyChasing: false,
        chaseLaneNormX: 0,
        chasePeelSide: 0,
        chaseFilterSide: 0,
        chaseSlotIndex: -1,
        hasTrailingChasePacelineMate: false,
        rotateOffTargetRiderId: null,
        rotState: 'WORKING_LINE',
        hasExplicitRotState: false,
        pacelineCol: 0,

        archetype: 'peloton',
        groupIndex: 0,
        groupSize: 1,
        rankFromFront: 0,
        rankFrac: 0,
        envelopeHalfWidthM: 1.8,
        usableHalfWidthM: ROAD_USABLE_HALF_WIDTH_M,
        twoWayBlend: 0,
        minLaneM: -ROAD_USABLE_HALF_WIDTH_M,
        maxLaneM: ROAD_USABLE_HALF_WIDTH_M,
        corridorCenterM: 0,
        corridorHalfSpanM: ROAD_USABLE_HALF_WIDTH_M,
        workingAheadIdx: -1,

        apexLineM: 0,
        idealLineOffsetM: 0,
        cornerSeverity: 0,
        lookaheadCornerCurv: 0,
        isIntentionalMovingUp: false,
        isMovingUp: false,
        isPushingThroughTraffic: false,
        isDraftingOrCruising: true,
        envMinM: -ROAD_USABLE_HALF_WIDTH_M * PACK_SOFT_ENVELOPE_WIDTH_RATIO,
        envMaxM: ROAD_USABLE_HALF_WIDTH_M * PACK_SOFT_ENVELOPE_WIDTH_RATIO,
        targetLaneM: initialLane,
        prevLaneM: initialLane,
        maxOffsetM: MAX_VISUAL_DIST_OFFSET_M,
        maxNegOffsetM: MAX_VISUAL_DIST_OFFSET_M,
        maxPosOffsetM: PACELINE_MAX_POS_OFFSET_M,
        offsetEnvelope: 1,
        targetVisualDistOffsetM: 0,

        placement: {
          laneM: initialLane,
          visualDistM: initialDistM,
          laneVelMps: 0,
          steerYawRad: 0,
        },
      };
      this.stateMap.set(riderKey, st);
    }
    return st;
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < needed) nextCap *= 2;
    const nextActive = new Array<PackRiderSpatialState | null>(nextCap).fill(null);
    for (let i = 0; i < this.activeCount; i++) {
      nextActive[i] = this.activeStates[i];
    }
    this.activeStates = nextActive;
    this.sortedIndices = new Int32Array(nextCap);
    this.rankOfIndex = new Int32Array(nextCap);

    this.groupOfRank = new Int32Array(nextCap);
    this.groupStartRank = new Int32Array(nextCap);
    this.groupEndRank = new Int32Array(nextCap);
    this.groupArchetypeCode = new Uint8Array(nextCap);
    this.groupAvgSpeed = new Float64Array(nextCap);
    this.groupAvgGrade = new Float64Array(nextCap);
    this.groupColumnLane = new Float64Array(nextCap);
    this.groupDropSide = new Int8Array(nextCap);
    this.groupCol2Side = new Int8Array(nextCap);
    this.groupBackWorkingDist = new Float64Array(nextCap);
    this.groupBackWorkingLane = new Float64Array(nextCap);
    this.groupWorkingCount = new Int32Array(nextCap);
    this.groupFrontPullerSpeed = new Float64Array(nextCap);
    this.groupFrontPullerIdx = new Int32Array(nextCap);

    this.localUpIndices = new Int32Array(nextCap);
    this.localUpGap = new Float64Array(nextCap);
    this.localUpLane = new Float64Array(nextCap);
    this.localUpCutoff = new Float64Array(nextCap);
    this.localUpLongWake = new Float64Array(nextCap);
    this.localUpInvHalfW = new Float64Array(nextCap);
    this.localUpFlankLong = new Float64Array(nextCap);
    this.localUpCanFlank = new Uint8Array(nextCap);
    this.localPeerIndices = new Int32Array(nextCap);

    this.capacity = nextCap;
  }

  private baseDistPrecedes(a: PackRiderSpatialState, b: PackRiderSpatialState): boolean {
    const dDiff = a.smoothBaseDistM - b.smoothBaseDistM;
    if (Math.abs(dDiff) > 1e-6) return dDiff > 0; // true if a should be AFTER b (larger dist comes later)
    // Exact distance tie-breaker: put pullers / lower groupPosition at higher rank (after non-pullers)
    if (a.isPulling !== b.isPulling) return a.isPulling;
    if (a.groupPosition !== b.groupPosition && (a.groupPosition > 0 || b.groupPosition > 0)) {
      if (a.groupPosition > 0 && b.groupPosition > 0) {
        return a.groupPosition < b.groupPosition;
      }
      return a.groupPosition > 0;
    }
    return a.seed > b.seed;
  }

  private sortIndicesByBaseDist(count: number): void {
    const indices = this.sortedIndices;
    const states = this.activeStates;
    for (let i = 1; i < count; i++) {
      const keyIdx = indices[i];
      const keySt = states[keyIdx]!;
      let j = i - 1;
      while (j >= 0 && this.baseDistPrecedes(states[indices[j]]!, keySt)) {
        indices[j + 1] = indices[j];
        j--;
      }
      indices[j + 1] = keyIdx;
    }
  }

  private sortIndicesByVisualDist(count: number): void {
    const indices = this.sortedIndices;
    const states = this.activeStates;
    for (let i = 1; i < count; i++) {
      const keyIdx = indices[i];
      const keyDist = states[keyIdx]!.visualDistM;
      let j = i - 1;
      while (j >= 0 && states[indices[j]]!.visualDistM > keyDist) {
        indices[j + 1] = indices[j];
        j--;
      }
      indices[j + 1] = keyIdx;
    }
  }
}
