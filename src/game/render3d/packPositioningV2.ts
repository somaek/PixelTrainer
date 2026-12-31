/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CourseRoute, RiderState } from '../types.ts';
import { computeRiderHandlingMultiplier } from '../corneringPhysics.ts';
import {
  CROSSWIND_ECHELON_MIN_SKEW, REALISTIC_3D_MAX_GAP_M, WHEEL_LOCK_3D_GAP_STEAL_M,
  evalSingleRiderWake3D, getPacelineRotationState, isLeaderEligibleForProtectWheel, resolveRotateOffSide,
} from '../drafting.ts';
import { PELOTON_POSITIONING_CONFIG, getHighSpeedWakeParams } from '../pelotonPositioningConfig.ts';
import { TEAM_TACTICS_CONFIG } from '../teamTacticsConfig.ts';
import { getEffectivePlayerLaneSide } from '../playerLaneSide.ts';
import { BIKE_LENGTH } from '../physics.ts';
import { PACK_TUNING, hasPackTuningOverrides, withPackTuningOverride, type PackTuningConfig } from '../packTuningConfig.ts';
import { createGuidanceScratch, type RacingLineGuidance } from '../../engine/racingLineSolver.ts';
import type { CourseSpline3D } from './courseSpline3d.ts';
import { GROUP_SPLIT_GAP_M, ROAD_USABLE_HALF_WIDTH_M, type PackPositioningDebugStats3D, type PackRiderPlacement3D, type PackRiderSpatialState } from './packPositioning3d.ts';
import type { IPackPositioning } from './packPositioningTypes.ts';

const TELEPORT_SNAP_THRESHOLD_M = 8.0, FIRST_PERSON_MIN_LAT_M = 0.84, EDGE_SAFE_INSET_M = 0.25, IDEAL_SLOPE_MAX_MPS = 9.0;
const RIBBON_OMEGA = 3.2, RIBBON_MAX_ACCEL_MPS2 = 1.8, RIBBON_MAX_VEL_MPS = 1.45, SEPARATION_PASSES = 3, VISCOUS_MATCH_BLEND = 0.25;
const PRED_YIELD_MAX_DIST_M = 2.50, PRED_YIELD_DRAFT_SKIP_DIST_M = 1.85, PRED_YIELD_DRAFT_SKIP_LAT_M = 0.32;
const PRED_YIELD_CLEAR_LAT_M = 0.86, PRED_YIELD_MAX_SHIFT_M = 0.26;
const PASS_TRIGGER_DIST_M = 5.0, PASS_LANE_CLEAR_M = 0.82, PASS_TARGET_LAT_M = 1.05, PASS_CLEAR_AHEAD_M = 1.5;

interface V2RibbonState { u: number; uVel: number; prevU: number; prevUVel: number; uAccel: number; }
function clamp(v: number, lo: number, hi: number): number { return v < lo ? lo : v > hi ? hi : v; }
function hashStringFNV1a(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) { h ^= input.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

function createInitialV2State(riderKey: string, initDistM: number, initLaneM: number, descendSkill: number): PackRiderSpatialState {
  const seed = hashStringFNV1a(riderKey);
  const placement: PackRiderPlacement3D = {
    laneM: initLaneM, visualDistM: initDistM, laneVelMps: 0, latAccelMps2: 0,
    steerYawRad: 0, idealLineOffsetM: 0, idealLineSlopeMps: 0, idealPathCurvRadPerM: 0,
  };
  return {
    riderKey, seed, personalBiasM: 0, slotFrac: 0.5, weavePhase: 0, weaveFreq: 0, laneM: initLaneM, laneVelMps: 0, latAccelMps2: 0, steerYawRad: 0,
    hasRenderedOnce: false, isFirstPersonFocus: false, renderLaneM: initLaneM, prevRenderLaneM: initLaneM, prePass4bLaneM: initLaneM,
    renderLaneVelMps: 0, prevRenderLaneVelMps: 0, sepLatBiasM: 0, smoothPredYieldM: 0, renderDistOffsetM: 0, renderDistReliefM: 0, targetDistReliefM: 0,
    laneTargetCooldownSec: 0, preSepLaneM: initLaneM, preSepDistOffsetM: 0, hadHardCoreContact: false, hadTightSoftContact: false,
    isYieldingCorridor: false, isYieldedWheelSurfer: false, smoothBaseDistM: initDistM, visualDistOffsetM: 0, visualDistM: initDistM,
    bumperTargetDeltaM: 0, bumperHoldTimerSec: 0, hardCoreHoldTimerSec: 0, sepPushHoldTimerSec: 0, prevVisualDistMOut: initDistM,
    passTargetId: null, passSide: 0, draftLeaderId: null, draftLeaderOffsetM: 0, draftStickTimerSec: 0, isWheelLocked: false,
    wheelLockLeaderId: null, hasBrokenOut: false, accelMps2: 0, draftLeaderIdx: -1, heldLeaderKey: null, heldWheelOpenGapM: 0,
    lastSeenFrame: 0, activeIdx: -1, rawDistM: initDistM, speedMps: 0, grade: 0, teamKey: '', isTeamLeader: false, followTargetId: null,
    leaderProtectJobCode: 0, protectStageJobCode: 0, isHealthyForProtectWheel: false, isProtectWheelEligible: false, protectTargetIdx: -1,
    protectTargetKey: null, prevProtectTargetKey: null, isProtectedLeaderGlued: false, hasTrailingProtectedLeader: false, pilotedByRiderId: null,
    pilotedLeaderId: null, isPilotedLeader: false, isPilotingLeader: false, isBonked: false, hasFinished: false, careerProtectedLeaderId: null,
    activeDomestiqueDsOrderId: null, careerFreeRoleUnlocked: false, isTetherLaneChangeActive: false, escortLeaderIdx: -1, escortLeaderKey: null,
    escortSeekActive: false, leftTurnFactor: 0, isGroupRide: false, isBotErgRacePack: false, groupPosition: 0, contestingBannerDistM: 0,
    isPulling: false, isRotatingOff: false, effectiveRotatingOff: false, isAttacking: false, isChasing: false, isSprinting: false,
    isNeutralized: false, wasPullingRecentlySec: 0, dropBackSide: 0, preferredRotateOffSide: 0, playerLaneSideDir: 0, prevPlayerLaneSideDir: 0,
    playerJustCenteredTimerSec: 0, playerAutoWheelId: null, playerLockedWheelSmoothLaneM: 0, isPlayerAutoSeekingDraft: false,
    committedOutsideMoveUp: false, botErgPassCloseSec: 0, forceWakeSearch: false, sprintTrainStatus: 'IDLE', sprintTrainTeam: null,
    sprintTrainPhase: null, isInActiveSprintTrain: false, sprintTrainLaneNormX: 0, sprintTrainPeelSide: 0, sprintTrainFilterSide: 0,
    sprintTrainSlotIndex: -1, sprintTrainAnchorId: null, hasTrailingTrainTeammate: false, trainPilotCommitSide: 0, trainPilotCommitTimerSec: 0,
    trainPilotAvoiding: false, chaseStatus: 'IDLE', isInActiveChasePaceline: false, isActivelyChasing: false, chaseLaneNormX: 0,
    chasePeelSide: 0, chaseFilterSide: 0, chaseSlotIndex: -1, hasTrailingChasePacelineMate: false, isPlayer: false, isLeaderRole: false,
    isDomestiqueRole: false, windSlotEaseBackActive: false, wheelClearEaseActive: false, wheelClearEaseOffsetM: 0, wheelClearHoldTimerSec: 0,
    isActiveDutyDomestique: false, isHoldingLeaderNose: false, activeDutyFilterActive: false, activeDutyFilterSide: 0,
    activeDutyFilterStaggerIdx: 0, activeDutyOpposedSec: 0, activeDutyBestRelDistM: 0, surgeSlipSide: 0, surgeSlipTimerSec: 0,
    surgeSlipBlockerId: null, isBoxedIn: false, isBlockedPowerGoverned: false, isHumanAutoPassiveDraft: false, hasPlayerSurgeIntent: false,
    boxEscapeSide: 0, boxEscapeCommitSec: 0, boxEscapeIntentSec: 0, boxEscapeCooldownSec: 0, tetheredTeammateId: null, tetherReleasedMateId: null,
    hasTrailingTetheredPlayer: false, rotateOffTargetRiderId: null, rotState: 'WORKING_LINE', hasExplicitRotState: false, pacelineCol: 0,
    isChaingang: false, chaingangPhase: null, chaingangLaneTargetM: 0, escortLaneTargetM: null, raceFormationMode: null,
    raceFormationBucket: null, raceFormationPhase: null, raceFormationLaneOffsetM: null, raceFormationFollowRiderId: null,
    isManualHold: false, archetype: 'peloton', groupIndex: 0, groupSize: 1, rankFromFront: 0, rankFrac: 0, racePhaseTension: 0,
    positioningUrgency: 0, envelopeHalfWidthM: ROAD_USABLE_HALF_WIDTH_M, usableHalfWidthM: ROAD_USABLE_HALF_WIDTH_M, twoWayBlend: 0,
    minLaneM: -ROAD_USABLE_HALF_WIDTH_M, maxLaneM: ROAD_USABLE_HALF_WIDTH_M, corridorCenterM: 0, corridorHalfSpanM: ROAD_USABLE_HALF_WIDTH_M,
    workingAheadIdx: -1, apexLineM: 0, idealLineOffsetM: 0, prevIdealLineOffsetM: 0, idealLineSlopeMps: 0, idealPathCurvRadPerM: 0,
    peakEffectivePathCurvRadPerM: 0, peakRibbonDeviationM: 0, idealLineOffsetNowM: 0, reasonTag: 'RIBBON', heldRibbonDeltaM: 0,
    hasHeldRibbonDelta: false, cornerSeverity: 0, cornerExitHoldSec: 0, isCornerExiting: false, cornerCompression: 0, isSCurveLinked: false,
    racingLineBlendLambda: 1, descendSkill, lookaheadCornerCurv: 0, localRoadCurvRadPerM: 0, nearRoadCurvRadPerM: 0,
    upcomingCornerCurvRadPerM: 0, cornerLaneLocked: false, cornerPassGateHoldSec: 0, ownedByRiderKey: null, targetFiles: 2,
    midApexFileFreeze: false, zipperMergeEaseMps: 0, aheadMinUsableHalfWidthM: ROAD_USABLE_HALF_WIDTH_M, edgePinchYieldMps: 0,
    edgePinchHoldSec: 0, straightTargetCommitDir: 0, straightTargetCommitCooldownSec: 0, forceCPassDirCommitCooldownSec: 0,
    predictiveApexBiasM: 0, isIntentionalMovingUp: false, isMovingUp: false, autoMovingUpSurgeTimerSec: 0, forceCPassCloseSec: 0,
    isDraftRole: false, prevSurgeSlipTimerSec: 0, isPushingThroughTraffic: false, isDraftingOrCruising: false, isHoldingDraftLine: false,
    envMinM: -ROAD_USABLE_HALF_WIDTH_M, envMaxM: ROAD_USABLE_HALF_WIDTH_M, targetLaneM: initLaneM, prevLaneM: initLaneM, maxOffsetM: 0,
    maxNegOffsetM: 0, maxPosOffsetM: 0, offsetEnvelope: 1, targetVisualDistOffsetM: 0, placement,
  };
}

function isRaceFormationLaneControlled(st: PackRiderSpatialState): boolean {
  if (st.isGroupRide || st.isChaingang || st.isBotErgRacePack || st.escortLaneTargetM !== null) {
    return false;
  }
  if (st.raceFormationMode !== 'RACE_PACELINE' && st.raceFormationMode !== 'RACE_CHAINGANG') {
    return false;
  }
  if (st.raceFormationBucket !== 'working') {
    return false;
  }
  if (
    st.sprintTrainStatus !== 'IDLE' ||
    st.chaseStatus !== 'IDLE' ||
    st.isAttacking ||
    st.isChasing ||
    st.isSprinting ||
    st.isManualHold ||
    (st.isPlayer && st.playerLaneSideDir !== 0)
  ) {
    return false;
  }
  return true;
}

/**
 * Standalone zero-GC V2 pack positioning solver (Chunks 2–4: Stages 0–3, tactical roles & player controls).
 */
export class PackPositioningV2 implements IPackPositioning {
  private readonly stateMap = new Map<string, PackRiderSpatialState>();
  private readonly ribbonMap = new Map<string, V2RibbonState>();
  private readonly trainTeamAnchorU = new Map<string, number>();
  private readonly trainTeamHumanSteerDir = new Map<string, -1 | 0 | 1>();
  private readonly trainPilotCandLanes = new Float64Array(7);
  private capacity = 256;
  private activeCount = 0;
  private activeStates: (PackRiderSpatialState | null)[] = new Array(256).fill(null);
  private activeRibbon: (V2RibbonState | null)[] = new Array(256).fill(null);
  private sortedIndices = new Int32Array(256);
  private groupOfRank = new Int32Array(256);
  private groupStartRank = new Int32Array(256);
  private groupEndRank = new Int32Array(256);
  private groupAvgSpeed = new Float64Array(256);
  private groupAvgAccel = new Float64Array(256);
  private velMatchSum = new Float64Array(256);
  private velMatchWeight = new Float64Array(256);
  private edgeSafeMinArr = new Float64Array(256);
  private edgeSafeMaxArr = new Float64Array(256);
  private isNarrowingArr = new Uint8Array(256);
  private wheelOwnerIdx = new Int32Array(256);
  private predYieldShiftM = new Float64Array(256);
  private smoothPredYieldM = new Float64Array(256);
  private hadHardOverlapArr = new Uint8Array(256);
  private riderMaxVelArr = new Float64Array(256);
  private riderMaxAccelArr = new Float64Array(256);
  private riderOmegaArr = new Float64Array(256);
  private riderTierArr = new Uint8Array(256);
  private riderDesiredPowerArr = new Float64Array(256);
  private riderPowerArr = new Float64Array(256);
  private riderCpArr = new Float64Array(256);

  private frameCounter = 0;
  private tuningOverride: Partial<PackTuningConfig> | null = null;
  private readonly racingGuidanceScratch: RacingLineGuidance = createGuidanceScratch();
  private readonly debugStats: PackPositioningDebugStats3D = {
    pass3Overlaps: 0, pass4bCorrections: 0, pass4bCapHits: 0, maxLatJumpM: 0, maxLongJumpM: 0,
  };

  constructor(tuningOverride?: Partial<PackTuningConfig> | null) { this.setTuningOverride(tuningOverride); }

  public setTuningOverride(override?: Partial<PackTuningConfig> | null): void {
    this.tuningOverride = hasPackTuningOverrides(override) ? { ...override! } : null;
  }
  public getTuningOverride(): Readonly<Partial<PackTuningConfig>> | null { return this.tuningOverride; }
  public getDebugStats(): Readonly<PackPositioningDebugStats3D> { return this.debugStats; }
  public getPlacement(riderId: string): Readonly<PackRiderPlacement3D> | undefined { return this.stateMap.get(riderId)?.placement; }
  public getPlacementByIndex(index: number): Readonly<PackRiderPlacement3D> | undefined {
    return index >= 0 && index < this.activeCount ? this.activeStates[index]?.placement : undefined;
  }
  public getRiderSpatialState(riderId: string): Readonly<PackRiderSpatialState> | undefined { return this.stateMap.get(riderId); }

  public reset(): void {
    this.stateMap.clear();
    this.ribbonMap.clear();
    this.trainTeamAnchorU.clear();
    this.trainTeamHumanSteerDir.clear();
    for (let i = 0; i < this.activeCount; i++) { this.activeStates[i] = null; this.activeRibbon[i] = null; }
    this.activeCount = 0;
    this.frameCounter = 0;
    this.debugStats.pass3Overlaps = 0;
    this.debugStats.pass4bCorrections = 0;
    this.debugStats.pass4bCapHits = 0;
    this.debugStats.maxLatJumpM = 0;
    this.debugStats.maxLongJumpM = 0;
  }

  private ensureCapacity(required: number): void {
    if (required <= this.capacity) return;
    let nextCap = this.capacity;
    while (nextCap < required) nextCap *= 2;
    const nextActive = new Array<PackRiderSpatialState | null>(nextCap).fill(null);
    const nextRibbon = new Array<V2RibbonState | null>(nextCap).fill(null);
    for (let i = 0; i < this.activeCount; i++) { nextActive[i] = this.activeStates[i]; nextRibbon[i] = this.activeRibbon[i]; }
    this.activeStates = nextActive; this.activeRibbon = nextRibbon;
    this.sortedIndices = new Int32Array(nextCap); this.groupOfRank = new Int32Array(nextCap);
    this.groupStartRank = new Int32Array(nextCap); this.groupEndRank = new Int32Array(nextCap);
    this.groupAvgSpeed = new Float64Array(nextCap); this.groupAvgAccel = new Float64Array(nextCap);
    this.velMatchSum = new Float64Array(nextCap); this.velMatchWeight = new Float64Array(nextCap);
    this.edgeSafeMinArr = new Float64Array(nextCap); this.edgeSafeMaxArr = new Float64Array(nextCap);
    this.isNarrowingArr = new Uint8Array(nextCap); this.wheelOwnerIdx = new Int32Array(nextCap);
    this.predYieldShiftM = new Float64Array(nextCap); this.smoothPredYieldM = new Float64Array(nextCap);
    this.hadHardOverlapArr = new Uint8Array(nextCap); this.riderMaxVelArr = new Float64Array(nextCap);
    this.riderMaxAccelArr = new Float64Array(nextCap); this.riderOmegaArr = new Float64Array(nextCap);
    this.riderTierArr = new Uint8Array(nextCap); this.riderDesiredPowerArr = new Float64Array(nextCap);
    this.riderPowerArr = new Float64Array(nextCap); this.riderCpArr = new Float64Array(nextCap);
    this.capacity = nextCap;
  }

  public update(
    riders: readonly RiderState[], spline: CourseSpline3D, dtSeconds: number, courseLengthM: number,
    isNeutralized?: boolean, bannerDistsM?: readonly number[], firstPersonRiderId?: string | null,
    syncedDistancesM?: Float64Array | null, sampleUsableHalfWidthM?: ((distM: number) => number) | null,
    crosswindSkew: number = 0, route?: CourseRoute | null
  ): void {
    if (this.tuningOverride) {
      withPackTuningOverride(this.tuningOverride, () => {
        this.updateInner(riders, spline, dtSeconds, courseLengthM, isNeutralized, bannerDistsM, firstPersonRiderId, syncedDistancesM, sampleUsableHalfWidthM, crosswindSkew, route);
      });
      return;
    }
    this.updateInner(riders, spline, dtSeconds, courseLengthM, isNeutralized, bannerDistsM, firstPersonRiderId, syncedDistancesM, sampleUsableHalfWidthM, crosswindSkew, route);
  }

  private setTargetU(
    idx: number, st: PackRiderSpatialState, desiredU: number, reasonTag: string, tier: number,
    maxVel = RIBBON_MAX_VEL_MPS, maxAccel = RIBBON_MAX_ACCEL_MPS2, omega = RIBBON_OMEGA
  ): void {
    const lo = this.edgeSafeMinArr[idx] - st.idealLineOffsetM;
    const hi = this.edgeSafeMaxArr[idx] - st.idealLineOffsetM;
    const clampedU = lo <= hi ? clamp(desiredU, lo, hi) : clamp(desiredU, st.minLaneM - st.idealLineOffsetM, st.maxLaneM - st.idealLineOffsetM);
    st.heldRibbonDeltaM = clampedU;
    st.targetLaneM = clamp(st.idealLineOffsetM + clampedU, st.minLaneM, st.maxLaneM);
    st.reasonTag = reasonTag;
    this.riderTierArr[idx] = tier;
    this.riderMaxVelArr[idx] = maxVel;
    this.riderMaxAccelArr[idx] = maxAccel;
    this.riderOmegaArr[idx] = omega;
  }

  private findClosestClearPassTarget(
    r: number, idx: number, st: PackRiderSpatialState, rib: V2RibbonState,
    grpStart: number, grpEnd: number, minRel: number, maxRel: number
  ): void {
    const isMover = st.isIntentionalMovingUp || st.isAttacking || st.isChasing || st.isSprinting || st.isPushingThroughTraffic || st.hasBrokenOut || st.hasPlayerSurgeIntent || st.autoMovingUpSurgeTimerSec >= 0.35;
    if (!isMover && st.isWheelLocked) return;
    let bestBlockerIdx = -1, bestBlockerDist = Infinity;
    for (let q = r - 1; q >= grpStart; q--) {
      const upIdx = this.sortedIndices[q], up = this.activeStates[upIdx]!;
      const dLong = up.visualDistM - st.visualDistM;
      if (dLong > PASS_TRIGGER_DIST_M) break;
      if (dLong <= 0 || up.hasFinished || up.effectiveRotatingOff || Math.abs(this.activeRibbon[upIdx]!.u - rib.u) >= PASS_LANE_CLEAR_M) continue;
      const minClose = st.isDraftRole && !st.isBlockedPowerGoverned ? 0.95 : 0.70;
      if ((st.speedMps - up.speedMps >= minClose || (isMover && st.speedMps >= up.speedMps - 0.35)) && dLong < bestBlockerDist) {
        bestBlockerDist = dLong; bestBlockerIdx = upIdx;
      }
    }
    if (bestBlockerIdx < 0) return;

    const blocker = this.activeStates[bestBlockerIdx]!, blockerRib = this.activeRibbon[bestBlockerIdx]!;
    let leftScore = blockerRib.u - minRel, rightScore = maxRel - blockerRib.u;
    for (let q = grpStart; q < grpEnd; q++) {
      const peerIdx = this.sortedIndices[q];
      if (peerIdx === idx || peerIdx === bestBlockerIdx || Math.abs(this.activeStates[peerIdx]!.visualDistM - st.visualDistM) >= 3.5) continue;
      const dPeer = this.activeRibbon[peerIdx]!.u - blockerRib.u;
      if (dPeer < -0.25 && dPeer > -1.60) leftScore -= 0.75;
      else if (dPeer > 0.25 && dPeer < 1.60) rightScore -= 0.75;
    }
    if (Math.abs(st.lookaheadCornerCurv) > 0.005) {
      const outsideDir = st.lookaheadCornerCurv > 0 ? -1 : 1;
      if (outsideDir < 0 && blockerRib.u - minRel >= 0.90) leftScore += 0.65;
      else if (outsideDir > 0 && maxRel - blockerRib.u >= 0.90) rightScore += 0.65;
    }
    st.passTargetId = blocker.riderKey;
    st.passSide = leftScore > rightScore + 0.05 ? -1 : rightScore > leftScore + 0.05 ? 1 : rib.u >= blockerRib.u ? 1 : -1;
  }

  private resolveSprintTrainTarget(
    r: number, idx: number, st: PackRiderSpatialState, rib: V2RibbonState,
    minRel: number, maxRel: number, dt: number, isPaused: boolean
  ): boolean {
    if (st.sprintTrainStatus === 'LAUNCHING') {
      let desiredU = rib.u;
      for (let q = r - 1; q >= 0; q--) {
        const upIdx = this.sortedIndices[q];
        const up = this.activeStates[upIdx]!;
        const dz = up.visualDistM - st.visualDistM;
        if (dz > 4.5) break;
        if (dz < 0.35 || up.effectiveRotatingOff) continue;
        const upU = this.activeRibbon[upIdx]!.u;
        if (Math.abs(upU - rib.u) < 0.80) { desiredU = upU + (upU - minRel > maxRel - upU ? -1 : 1) * 1.15; break; }
      }
      st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
      this.setTargetU(idx, st, desiredU, 'SPRINT', 3, 1.85, 2.4, 3.6);
      return true;
    }
    if (st.isInActiveSprintTrain && st.sprintTrainStatus === 'FORMING_TRAIN' && st.sprintTrainFilterSide !== 0 && st.sprintTrainSlotIndex > 0) {
      st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
      this.setTargetU(idx, st, st.sprintTrainFilterSide < 0 ? minRel + 0.25 : maxRel - 0.25, 'CMD', 3, 1.75, 2.2, 3.6);
      return true;
    }
    const anchorU = st.sprintTrainTeam ? (this.trainTeamAnchorU.get(st.sprintTrainTeam) ?? 0) : 0;
    if ((st.isInActiveSprintTrain && st.sprintTrainSlotIndex > 0) || st.sprintTrainStatus === 'WHEEL_SURFING') {
      const followSt = st.followTargetId ? this.stateMap.get(st.followTargetId) : undefined;
      const followRotatingOff = Boolean(followSt && (followSt.effectiveRotatingOff || followSt.rotState !== 'WORKING_LINE' || followSt.raceFormationPhase === 'swinging_off' || followSt.sprintTrainStatus === 'PEELING_OFF' || followSt.chaseStatus === 'PEELING_OFF'));
      if (followSt && !followRotatingOff && followSt.lastSeenFrame === this.frameCounter && followSt.visualDistM > st.visualDistM + 0.40 && followSt.visualDistM - st.visualDistM <= 9.5) {
        const followRib = this.activeRibbon[followSt.activeIdx]!;
        followSt.hasTrailingTrainTeammate = true;
        st.draftLeaderId = followSt.riderKey; st.draftLeaderIdx = followSt.activeIdx;
        st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, st.sprintTrainPhase === 'ALIGNING' ? 0.65 * followRib.u + 0.35 * anchorU : followRib.u, 'CMD', 3, 1.85, 2.4, 3.6);
        return true;
      }
      if (st.isInActiveSprintTrain && st.sprintTrainPhase === 'ALIGNING') {
        st.draftLeaderId = null; st.draftLeaderIdx = -1;
        this.setTargetU(idx, st, anchorU, 'CMD', 3, 1.85, 2.4, 3.6);
        return true;
      }
      return false;
    }
    if (!(st.isInActiveSprintTrain && st.sprintTrainSlotIndex === 0)) return false;

    const snakeCfg = TEAM_TACTICS_CONFIG.dynamicSnakeTrain;
    const span = Math.max(0.2, maxRel - minRel);
    for (let s = 0; s < 7; s++) this.trainPilotCandLanes[s] = minRel + (span * s) / 6;
    const lookaheadM = snakeCfg.pilotScanLookaheadM;
    const latPad = snakeCfg.pilotBlockerLatPadM;
    const humanBias: -1 | 0 | 1 = st.sprintTrainTeam ? (this.trainTeamHumanSteerDir.get(st.sprintTrainTeam) ?? 0) : 0;
    const isAssembling = st.sprintTrainPhase === 'ALIGNING';

    let hasDirectBlocker = false;
    let directDist = Infinity;
    let directBlockerU = rib.u;
    let directBlockerUVel = 0;
    for (let q = r - 1; q >= 0; q--) {
      const oIdx = this.sortedIndices[q];
      const o = this.activeStates[oIdx]!;
      const dz = o.visualDistM - st.visualDistM;
      if (dz > lookaheadM) break;
      if (dz < 0.35 || o.effectiveRotatingOff || o.sprintTrainStatus === 'PEELING_OFF' || (st.teamKey !== '' && o.teamKey === st.teamKey && o.isInActiveSprintTrain)) continue;
      const oRib = this.activeRibbon[oIdx]!;
      const tArr = clamp(dz / Math.max(1.2, st.speedMps - o.speedMps + 0.4), 0.12, 0.85);
      const arrU = clamp(oRib.u + oRib.uVel * tArr, minRel, maxRel);
      if ((dz <= 6.5 || o.speedMps <= st.speedMps + 0.35) && (Math.abs(arrU - rib.u) <= latPad * 0.90 || (dz <= 3.0 && Math.abs(oRib.u - rib.u) <= latPad * 0.85)) && dz < directDist) {
        hasDirectBlocker = true; directDist = dz; directBlockerU = dz <= 3.0 ? oRib.u : arrU; directBlockerUVel = oRib.uVel;
      }
    }
    if (hasDirectBlocker && st.trainPilotCommitTimerSec > 0 && st.trainPilotCommitSide !== 0 && directBlockerUVel * st.trainPilotCommitSide > 0.60 && Math.abs(directBlockerU - rib.u) < 0.65) {
      st.trainPilotCommitSide = 0; st.trainPilotCommitTimerSec = 0;
    }

    let bestCandU = clamp(rib.u, minRel, maxRel);
    let bestCost = Infinity;
    for (let s = 0; s < 7; s++) {
      const candU = this.trainPilotCandLanes[s];
      let cost = 0;
      for (let q = r - 1; q >= 0; q--) {
        const oIdx = this.sortedIndices[q];
        const o = this.activeStates[oIdx]!;
        const dz = o.visualDistM - st.visualDistM;
        if (dz > lookaheadM) break;
        if (dz < 0.35 || o.effectiveRotatingOff || o.sprintTrainStatus === 'PEELING_OFF' || (st.teamKey !== '' && o.teamKey === st.teamKey && o.isInActiveSprintTrain)) continue;
        const oRib = this.activeRibbon[oIdx]!;
        const spdFac = o.speedMps <= st.speedMps + 0.25 ? 1.0 : 0.45;
        const arrU = clamp(oRib.u + oRib.uVel * clamp(dz / Math.max(1.2, st.speedMps - o.speedMps + 0.4), 0.12, 0.85), minRel, maxRel);
        const dLatArr = Math.abs(arrU - candU);
        if (dLatArr < latPad) { const ov = (latPad - dLatArr) / latPad; cost += ((lookaheadM + 0.5 - dz) / (lookaheadM + 0.5)) * ov * ov * 22.0 * spdFac; }
        if (dz < 3.6) {
          const dNow = Math.abs(oRib.u - candU);
          if (dNow < latPad * 0.92) { const ovNow = (latPad * 0.92 - dNow) / (latPad * 0.92); cost += ((3.6 - dz) / 3.6) * ovNow * ovNow * 16.0 * spdFac; }
        }
      }
      for (let q = r + 1; q < this.activeCount; q++) {
        const oIdx = this.sortedIndices[q];
        const o = this.activeStates[oIdx]!;
        if (st.visualDistM - o.visualDistM > 0.85) break;
        if (o.effectiveRotatingOff || o.sprintTrainStatus === 'PEELING_OFF' || (st.teamKey !== '' && o.teamKey === st.teamKey && o.isInActiveSprintTrain)) continue;
        const dLat = Math.abs(this.activeRibbon[oIdx]!.u - candU);
        if (dLat < 0.80) { const ov = (0.80 - dLat) / 0.80; cost += ov * ov * 8.5; }
      }
      if (st.trainPilotCommitTimerSec > 0 && st.trainPilotCommitSide !== 0) {
        const sideRel = (candU - (hasDirectBlocker ? directBlockerU : rib.u)) * st.trainPilotCommitSide;
        if (sideRel < -0.15) cost += 2.2;
        else if (sideRel >= 0.45) cost -= 0.28;
      }
      cost += (Math.abs(candU - rib.u) / span) * snakeCfg.pilotContinuityWeight;
      if (isAssembling && humanBias === 0) cost += (Math.abs(candU - anchorU) / span) * snakeCfg.pilotAnchorAlignWeight;
      if (humanBias !== 0) cost -= (((candU - 0.5 * (minRel + maxRel)) * humanBias) / Math.max(0.5, span * 0.5)) * snakeCfg.pilotHumanBiasWeight;
      if (!isAssembling) cost += (Math.abs(candU) / span) * snakeCfg.pilotRacingLineWeight;
      if (cost < bestCost) { bestCost = cost; bestCandU = candU; }
    }

    if (hasDirectBlocker) {
      st.draftLeaderId = null; st.draftLeaderIdx = -1;
      const steerDelta = bestCandU - directBlockerU;
      if (Math.abs(steerDelta) >= 0.25) {
        const nextSide: -1 | 1 = steerDelta >= 0 ? 1 : -1;
        if (st.trainPilotCommitTimerSec <= 0) { st.trainPilotCommitSide = nextSide; st.trainPilotCommitTimerSec = snakeCfg.pilotPassCommitSec; }
        else if (st.trainPilotCommitSide === nextSide && !isPaused) st.trainPilotCommitTimerSec = Math.max(st.trainPilotCommitTimerSec, 0.45);
      }
      st.trainPilotAvoiding = directDist <= 9.5;
    } else if (st.trainPilotCommitTimerSec > 0) {
      st.trainPilotAvoiding = true;
    }
    if (!isPaused && dt > 0 && !hasDirectBlocker && Math.abs(bestCandU) < 0.05) { st.draftLeaderId = null; st.draftLeaderIdx = -1; }
    st.passTargetId = null; st.passSide = 0;
    this.setTargetU(idx, st, bestCandU, 'CMD', 3, 1.85, 2.4, 3.6);
    return true;
  }

  private updateInner(
    riders: readonly RiderState[], spline: CourseSpline3D, dtSeconds: number, courseLengthM: number,
    isNeutralized?: boolean, bannerDistsM?: readonly number[], firstPersonRiderId?: string | null,
    syncedDistancesM?: Float64Array | null, sampleUsableHalfWidthM?: ((distM: number) => number) | null,
    crosswindSkew: number = 0, _route?: CourseRoute | null
  ): void {
    const n = riders.length;
    if (n === 0) {
      for (let i = 0; i < this.activeCount; i++) { this.activeStates[i] = null; this.activeRibbon[i] = null; }
      this.activeCount = 0;
      return;
    }

    const rawDtFinite = Number.isFinite(dtSeconds) ? dtSeconds : 0;
    const isPaused = rawDtFinite <= 0;
    const dt = isPaused ? 0 : clamp(rawDtFinite, 0.001, 0.1);
    if (!isPaused) this.frameCounter++;
    const safeCrosswindSkew = Number.isFinite(crosswindSkew) ? clamp(crosswindSkew, -0.30, 0.30) : 0;
    const echelonActive = Math.abs(safeCrosswindSkew) >= CROSSWIND_ECHELON_MIN_SKEW;
    const stepCapU = dt > 0 ? clamp(2.2 * dt, 0.018, 0.070) : 0.035;
    const softSepCap = Math.min(0.065, 1.15 * dt);
    const hardSepCap = Math.min(0.065, 2.05 * dt);

    this.ensureCapacity(n);
    const prevCount = this.activeCount;
    this.activeCount = n;
    this.trainTeamAnchorU.clear();
    this.trainTeamHumanSteerDir.clear();

    const maxRoadUsableCap = PACK_TUNING.roadWidthScale > 1.001
      ? Math.max(ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M * PACK_TUNING.roadWidthScale)
      : ROAD_USABLE_HALF_WIDTH_M;
    const hasTwoLineGuidance = typeof spline.sampleRacingLineGuidance === 'function' && typeof spline.sampleBlendedRacingOffset === 'function';

    // === Stage 0: Sync riders, road bounds, always-on racing ribbon & tactical fields ===
    for (let i = 0; i < n; i++) {
      const rider = riders[i];
      const riderKey = rider.id || rider.name || `rider-${i}`;
      const rawDistM = syncedDistancesM && i < syncedDistancesM.length && Number.isFinite(syncedDistancesM[i])
        ? syncedDistancesM[i] : Number.isFinite(rider.distance) ? rider.distance : 0;
      const initLaneM = Number.isFinite(rider.lane3dM) ? (rider.lane3dM as number) : 0;
      const speedMps = Number.isFinite(rider.speed) ? Math.max(0, rider.speed) : 0;

      let st = this.stateMap.get(riderKey);
      let rib = this.ribbonMap.get(riderKey);
      if (!st || !rib) {
        st = createInitialV2State(riderKey, rawDistM, initLaneM, computeRiderHandlingMultiplier(rider));
        rib = { u: 0, uVel: 0, prevU: 0, prevUVel: 0, uAccel: 0 };
        this.stateMap.set(riderKey, st);
        this.ribbonMap.set(riderKey, rib);
      }

      if (st.hasRenderedOnce && Math.abs(rawDistM - st.smoothBaseDistM) > TELEPORT_SNAP_THRESHOLD_M) {
        st.hasRenderedOnce = false; st.laneM = initLaneM; st.renderLaneM = initLaneM;
        st.prevRenderLaneM = initLaneM; st.prevLaneM = initLaneM; st.laneVelMps = 0;
        st.renderLaneVelMps = 0; st.prevRenderLaneVelMps = 0; st.latAccelMps2 = 0;
        st.smoothPredYieldM = 0; st.hardCoreHoldTimerSec = 0; st.hasHeldRibbonDelta = false;
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.draftStickTimerSec = 0;
        st.passTargetId = null; st.passSide = 0; st.boxEscapeSide = 0; st.boxEscapeCommitSec = 0;
        st.trainPilotCommitSide = 0; st.trainPilotCommitTimerSec = 0; st.autoMovingUpSurgeTimerSec = 0;
        st.visualDistOffsetM = 0; st.targetVisualDistOffsetM = 0;
        rib.uVel = 0; rib.prevUVel = 0; rib.uAccel = 0;
      }

      this.activeStates[i] = st; this.activeRibbon[i] = rib; this.sortedIndices[i] = i;
      this.riderMaxVelArr[i] = RIBBON_MAX_VEL_MPS; this.riderMaxAccelArr[i] = RIBBON_MAX_ACCEL_MPS2;
      this.riderOmegaArr[i] = RIBBON_OMEGA; this.riderTierArr[i] = 0;

      st.activeIdx = i; st.lastSeenFrame = this.frameCounter; st.rawDistM = rawDistM; st.speedMps = speedMps;
      st.accelMps2 = Number.isFinite(rider.lastAccelMps2) ? rider.lastAccelMps2! : 0;
      st.isPlayer = rider.isPlayer === true;
      st.isFirstPersonFocus = firstPersonRiderId ? riderKey === firstPersonRiderId : false;
      st.isNeutralized = Boolean(isNeutralized); st.isBonked = rider.isBonked === true;
      st.hasFinished = rider.hasFinished === true; st.grade = Number.isFinite(rider.currentGradient) ? rider.currentGradient : 0;
      st.teamKey = rider.team ?? ''; st.isYieldingCorridor = false; st.isYieldedWheelSurfer = false;
      st.followTargetId = rider.followTargetId ?? null;

      const cp = Math.max(120, Number.isFinite(rider.criticalPower) ? rider.criticalPower : 300);
      const power = Math.max(0, Number.isFinite(rider.power) ? rider.power : 0);
      const desiredPower = Math.max(power, typeof rider.desiredPowerWatts === 'number' && Number.isFinite(rider.desiredPowerWatts)
        ? rider.desiredPowerWatts : Number.isFinite(rider.targetPower) ? rider.targetPower : 0);
      this.riderPowerArr[i] = power; this.riderDesiredPowerArr[i] = desiredPower; this.riderCpArr[i] = cp;
      const effortRatio = desiredPower / cp;

      st.isGroupRide = rider.raceMode === 'group-ride' && !rider.botErgRacePackMode;
      st.isBotErgRacePack = rider.botErgRacePackMode === true;
      st.isSprinting = (rider.sprintElapsedSeconds ?? 0) > 0 || (Boolean(rider.contestingBannerId) && speedMps > 13.0 && effortRatio > 1.25) || effortRatio > 1.65;
      st.sprintTrainStatus = rider.sprintTrainStatus ?? 'IDLE';
      st.sprintTrainTeam = rider.sprintTrainTeam ?? (st.sprintTrainStatus !== 'IDLE' ? rider.team ?? null : null);
      st.sprintTrainPhase = rider.sprintTrainPhase ?? null;
      st.isInActiveSprintTrain = Boolean(st.sprintTrainTeam && (st.sprintTrainStatus === 'FORMING_TRAIN' || st.sprintTrainStatus === 'IN_TRAIN' || st.sprintTrainStatus === 'LAUNCHING'));
      st.sprintTrainLaneNormX = rider.sprintTrainLaneNormX ?? 0; st.sprintTrainPeelSide = rider.sprintTrainPeelSide ?? 0;
      st.sprintTrainFilterSide = rider.sprintTrainFilterSide ?? 0; st.sprintTrainSlotIndex = rider.sprintTrainSlotIndex ?? -1;
      st.sprintTrainAnchorId = rider.sprintTrainAnchorId ?? null; st.hasTrailingTrainTeammate = false; st.trainPilotAvoiding = false;
      if (!isPaused && st.trainPilotCommitTimerSec > 0) {
        st.trainPilotCommitTimerSec = Math.max(0, st.trainPilotCommitTimerSec - dt);
        if (st.trainPilotCommitTimerSec <= 0) st.trainPilotCommitSide = 0;
      }
      if (!st.isInActiveSprintTrain || st.sprintTrainSlotIndex !== 0) { st.trainPilotCommitSide = 0; st.trainPilotCommitTimerSec = 0; }

      st.chaseStatus = rider.chaseStatus ?? 'IDLE';
      st.isInActiveChasePaceline = st.chaseStatus === 'PACELINE_PULLING' || st.chaseStatus === 'PACELINE_DRAFTING';
      st.isActivelyChasing = st.isInActiveChasePaceline || st.chaseStatus === 'FILTERING';
      st.chaseLaneNormX = rider.chaseLaneNormX ?? 0; st.chasePeelSide = rider.chasePeelSide ?? 0;
      st.chaseFilterSide = rider.chaseFilterSide ?? 0; st.chaseSlotIndex = rider.chaseSlotIndex ?? -1; st.hasTrailingChasePacelineMate = false;

      st.isIntentionalMovingUp = Boolean(rider.isMovingUp);
      st.isChasing = !st.isGroupRide && !st.isSprinting && (st.isActivelyChasing || rider.targetRole === 'bridge' || rider.targetRole === 'follow-attack' || (rider.chaseCommitTimer ?? 0) > 0);
      st.isAttacking = !st.isGroupRide && !st.isSprinting && !st.isChasing && !st.isIntentionalMovingUp && (rider.targetRole === 'attack' || (rider.attackCommitTimer ?? 0) > 0);
      st.isWheelLocked = rider.isWheelLocked3D === true; st.wheelLockLeaderId = rider.wheelLockLeaderId ?? null;
      st.hasBrokenOut = (rider.wheelLockBreakoutTimer ?? 0) > 0;
      st.isBoxedIn = rider.isBoxedIn === true; st.isBlockedPowerGoverned = rider.isBlockedPowerGoverned === true;
      st.isPushingThroughTraffic = (rider.trafficPushTaxWatts ?? 0) > 0 || (st.isBlockedPowerGoverned && desiredPower >= power + 35);
      st.isDraftRole = rider.targetRole === 'draft' || rider.targetRole === 'super-tuck' || rider.targetRole === 'recover';
      st.isLeaderRole = rider.teamRole === 'leader' || rider.teamRole === 'secondary-leader' || rider.teamRole === 'third-leader';
      st.isDomestiqueRole = rider.teamRole === 'domestique';
      st.isActiveDutyDomestique = rider.isActiveDutyDomestique === true; st.isHoldingLeaderNose = rider.isHoldingLeaderNose === true;
      st.activeDutyFilterActive = rider.activeDutyFilterActive === true; st.activeDutyFilterSide = rider.activeDutyFilterSide ?? 0;
      st.activeDutyFilterStaggerIdx = rider.activeDutyFilterStaggerIdx ?? 0;

      const effPlayerSide = getEffectivePlayerLaneSide(rider);
      const nextSideDir: -1 | 0 | 1 = effPlayerSide === 'left' ? -1 : effPlayerSide === 'right' ? 1 : 0;
      if (nextSideDir !== st.prevPlayerLaneSideDir) { st.passTargetId = null; st.passSide = 0; st.draftStickTimerSec = 0; st.prevPlayerLaneSideDir = nextSideDir; }
      st.playerLaneSideDir = nextSideDir;

      st.isHumanAutoPassiveDraft = Boolean(
        st.isPlayer && !rider.isTrainerControlled && rider.controlMode === 'tactical' &&
          !st.isAttacking && !st.isSprinting && !st.isChasing && !st.isIntentionalMovingUp &&
          !st.isActivelyChasing && !st.isInActiveSprintTrain && st.sprintTrainStatus !== 'WHEEL_SURFING' &&
          !st.isActiveDutyDomestique && rider.targetRole !== 'attack' && rider.targetRole !== 'bridge' &&
          rider.targetRole !== 'follow-attack' && rider.targetRole !== 'pull' && (rider.attackCommitTimer ?? 0) <= 0 &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 && (rider.chaseCommitTimer ?? 0) <= 0 && rider.pacelinePhase !== 'pulling' && nextSideDir === 0
      );
      st.hasPlayerSurgeIntent = Boolean(
        st.isPlayer && !st.isHumanAutoPassiveDraft && !st.hasFinished &&
          (st.isIntentionalMovingUp || st.isPushingThroughTraffic || st.hasBrokenOut ||
            desiredPower >= power + 25 || (rider.surgeSlipSurplusSec ?? 0) > 0.04)
      );

      st.surgeSlipSide = rider.surgeSlipSide ?? 0; st.surgeSlipTimerSec = rider.surgeSlipTimerSec ?? 0; st.surgeSlipBlockerId = rider.surgeSlipBlockerId ?? null;
      if (!isPaused && st.boxEscapeCommitSec > 0) {
        st.boxEscapeCommitSec = Math.max(0, st.boxEscapeCommitSec - dt);
      }
      if (st.isHumanAutoPassiveDraft || (!st.isBoxedIn && st.surgeSlipTimerSec <= 0)) { st.boxEscapeSide = 0; st.boxEscapeCommitSec = 0; }

      st.isChaingang = rider.raceMode === 'group-ride' && !rider.botErgRacePackMode && rider.chaingangPhase !== undefined;
      st.chaingangPhase = rider.chaingangPhase ?? null;
      st.chaingangLaneTargetM = typeof rider.chaingangLaneTargetM === 'number' && Number.isFinite(rider.chaingangLaneTargetM) ? rider.chaingangLaneTargetM : 0;
      st.escortLaneTargetM = !st.isBotErgRacePack && typeof rider.escortLaneTargetM === 'number' && Number.isFinite(rider.escortLaneTargetM) ? rider.escortLaneTargetM : null;
      st.raceFormationMode = rider.raceFormationMode ?? null; st.raceFormationBucket = rider.raceFormationBucket ?? null;
      st.raceFormationPhase = rider.raceFormationPhase ?? null;
      st.raceFormationLaneOffsetM = typeof rider.raceFormationLaneOffsetM === 'number' && Number.isFinite(rider.raceFormationLaneOffsetM) ? rider.raceFormationLaneOffsetM : null;
      st.raceFormationFollowRiderId = rider.raceFormationFollowRiderId ?? null;
      st.tetheredTeammateId = rider.tetheredTeammateId ?? null; st.hasTrailingTetheredPlayer = false;
      st.isManualHold = Boolean((!st.isPlayer && ((rider.manualOrderTimer ?? 0) > 0 || rider.controlMode === 'manual')) || st.isHoldingLeaderNose);

      st.rotState = getPacelineRotationState(rider);
      const isTrainPeel = st.sprintTrainStatus === 'PEELING_OFF';
      const isChasePeel = st.chaseStatus === 'PEELING_OFF';
      st.isRotatingOff = !st.isChaingang && !st.isBotErgRacePack && (isTrainPeel || isChasePeel || (!st.isSprinting && !st.isAttacking && !st.isChasing && st.rotState !== 'WORKING_LINE'));
      st.effectiveRotatingOff = isRaceFormationLaneControlled(st) ? st.raceFormationPhase === 'swinging_off' : st.isRotatingOff;
      st.rotateOffTargetRiderId = isTrainPeel || isChasePeel ? null : (rider.rotateOffTargetRiderId ?? null);
      st.preferredRotateOffSide = isTrainPeel && st.sprintTrainPeelSide !== 0 ? st.sprintTrainPeelSide : isChasePeel && st.chasePeelSide !== 0 ? st.chasePeelSide : (rider.rotateOffSide ?? 0);

      const isFollowingInPaceline = rider.pacelinePhase === 'following';
      st.isPulling = !st.isSprinting && !st.isAttacking && !st.isChasing && !st.isRotatingOff && (
        (st.isBotErgRacePack && !st.isPlayer && rider.targetRole === 'pull') || rider.pacelinePhase === 'pulling' ||
        (!isFollowingInPaceline && (rider.groupPosition ?? 1) <= 1 && rider.targetRole === 'pull') ||
        (!st.isBotErgRacePack && !isFollowingInPaceline && rider.groupPosition === 1 && rider.targetRole !== 'draft' && rider.targetRole !== 'recover' && effortRatio >= 0.78 && !st.isNeutralized)
      );
      st.isMovingUp = !st.effectiveRotatingOff && !st.isSprinting && !st.isAttacking && (st.isIntentionalMovingUp || st.isChasing || st.isPushingThroughTraffic || st.hasBrokenOut || st.hasPlayerSurgeIntent || st.passTargetId !== null);

      st.leaderProtectJobCode = rider.teamRole === 'leader' ? 1 : rider.teamRole === 'secondary-leader' ? 2 : rider.teamRole === 'third-leader' ? 3 : 0;
      st.protectStageJobCode = rider.stageJob === 'protect-leader' ? 1 : rider.stageJob === 'protect-secondary' ? 2 : rider.stageJob === 'protect-third' ? 3 : 0;
      st.isHealthyForProtectWheel = rider.teamRole === 'domestique' && !rider.hasFinished && !rider.isBonked && rider.targetRole !== 'recover' && !rider.isPullOrderRecovering;
      st.isProtectWheelEligible = !st.isAttacking && !st.isChasing && !st.isSprinting && !st.isPulling && isLeaderEligibleForProtectWheel(rider);
      st.prevProtectTargetKey = st.protectTargetKey; st.protectTargetIdx = -1; st.protectTargetKey = null;
      st.isProtectedLeaderGlued = false; st.hasTrailingProtectedLeader = false;
      st.pilotedByRiderId = rider.pilotedByRiderId ?? null; st.pilotedLeaderId = rider.pilotedLeaderId ?? null;
      st.isPilotedLeader = false; st.isPilotingLeader = false;
      st.careerProtectedLeaderId = rider.careerProtectedLeaderId ?? null; st.activeDomestiqueDsOrderId = rider.activeDomestiqueDsOrderId ?? null;
      st.careerFreeRoleUnlocked = rider.careerFreeRoleUnlocked === true;

      if (!st.hasRenderedOnce) { st.visualDistOffsetM = 0; st.targetVisualDistOffsetM = 0; }
      st.smoothBaseDistM = rawDistM; st.visualDistM = rawDistM + st.visualDistOffsetM;
      if (st.hasRenderedOnce && !isPaused) {
        st.prevLaneM = st.laneM; st.prevRenderLaneM = st.renderLaneM; st.prevRenderLaneVelMps = st.renderLaneVelMps;
        st.prevIdealLineOffsetM = st.idealLineOffsetM;
        st.hardCoreHoldTimerSec = Math.max(0, st.hardCoreHoldTimerSec - dt);
        st.draftStickTimerSec = Math.max(0, st.draftStickTimerSec - dt);
        rib.prevU = rib.u; rib.prevUVel = rib.uVel;
      }

      if (st.descendSkill <= 0) st.descendSkill = computeRiderHandlingMultiplier(rider);
      let blendLambda = 1.0, idealOff: number, offPrev: number, offNext: number, idealPathCurv: number;
      if (hasTwoLineGuidance) {
        const g = spline.sampleRacingLineGuidance(rawDistM, speedMps, st.descendSkill, this.racingGuidanceScratch);
        blendLambda = g.blendLambda;
        idealOff = spline.sampleBlendedRacingOffset(rawDistM, blendLambda);
        offPrev = spline.sampleBlendedRacingOffset(rawDistM - 1.5, blendLambda);
        offNext = spline.sampleBlendedRacingOffset(rawDistM + 1.5, blendLambda);
        idealPathCurv = spline.sampleBlendedRacingCurvature(rawDistM, blendLambda);
        st.cornerCompression = g.cornerCompression; st.isSCurveLinked = g.isSCurveLinked;
      } else {
        idealOff = spline.sampleIdealLateralOffset(rawDistM); offPrev = spline.sampleIdealLateralOffset(rawDistM - 1.5);
        offNext = spline.sampleIdealLateralOffset(rawDistM + 1.5); idealPathCurv = spline.sampleIdealCurvature(rawDistM);
        st.cornerCompression = 0; st.isSCurveLinked = false;
      }

      const localRoadCurv = spline.sampleRoadCurvature(rawDistM);
      st.racingLineBlendLambda = blendLambda; st.idealLineOffsetM = idealOff; st.idealLineOffsetNowM = idealOff; st.apexLineM = idealOff;
      st.idealLineSlopeMps = clamp(((offNext - offPrev) / 3.0) * speedMps, -IDEAL_SLOPE_MAX_MPS, IDEAL_SLOPE_MAX_MPS);
      st.idealPathCurvRadPerM = idealPathCurv; st.localRoadCurvRadPerM = localRoadCurv; st.lookaheadCornerCurv = spline.sampleRoadCurvature(rawDistM + 18.0);

      let currentHalfW = maxRoadUsableCap, aheadMinHalfW = maxRoadUsableCap;
      if (sampleUsableHalfWidthM) {
        const wNow = sampleUsableHalfWidthM(rawDistM), wMid = sampleUsableHalfWidthM(rawDistM + 18.0), wFar = sampleUsableHalfWidthM(rawDistM + 35.0);
        if (Number.isFinite(wNow)) currentHalfW = clamp(wNow, 1.15, maxRoadUsableCap);
        aheadMinHalfW = clamp(Math.min(Number.isFinite(wMid) ? wMid : currentHalfW, Number.isFinite(wFar) ? wFar : currentHalfW), 1.15, maxRoadUsableCap);
      }
      const usableHalfW = clamp(Math.min(currentHalfW, aheadMinHalfW), 1.15, maxRoadUsableCap);
      const twoWayBlend = clamp(spline.sampleTwoWayBlend(rawDistM), 0, 1);
      const minLaneM = (-ROAD_USABLE_HALF_WIDTH_M + (0.48 + ROAD_USABLE_HALF_WIDTH_M) * twoWayBlend) * (usableHalfW / ROAD_USABLE_HALF_WIDTH_M);
      const maxLaneM = usableHalfW;
      const corridorCenterM = 0.5 * (minLaneM + maxLaneM);
      const corridorHalfSpanM = Math.max(0.42, 0.5 * (maxLaneM - minLaneM));
      const edgeInset = EDGE_SAFE_INSET_M * (usableHalfW < 2.0 ? clamp(usableHalfW / 2.0, 0.55, 1.0) : 1.0);

      st.usableHalfWidthM = usableHalfW; st.aheadMinUsableHalfWidthM = aheadMinHalfW; st.twoWayBlend = twoWayBlend;
      st.minLaneM = minLaneM; st.maxLaneM = maxLaneM; st.corridorCenterM = corridorCenterM; st.corridorHalfSpanM = corridorHalfSpanM;
      st.envMinM = minLaneM; st.envMaxM = maxLaneM;
      this.edgeSafeMinArr[i] = Math.min(corridorCenterM, minLaneM + edgeInset);
      this.edgeSafeMaxArr[i] = Math.max(corridorCenterM, maxLaneM - edgeInset);

      if (!st.hasRenderedOnce) {
        const clampedInit = clamp(initLaneM, minLaneM, maxLaneM);
        st.laneM = clampedInit; st.prevLaneM = clampedInit; st.renderLaneM = clampedInit; st.prevRenderLaneM = clampedInit;
        rib.u = clampedInit - idealOff; rib.prevU = rib.u; rib.uVel = 0; rib.prevUVel = 0; rib.uAccel = 0;
        st.laneVelMps = st.idealLineSlopeMps; st.smoothPredYieldM = 0;
      }

      const rawSeverity = clamp((Math.max(Math.abs(localRoadCurv), Math.abs(idealPathCurv)) - 0.002) / 0.022, 0, 1);
      st.cornerSeverity = (!st.hasRenderedOnce || isPaused) ? rawSeverity
        : st.cornerSeverity + (rawSeverity - st.cornerSeverity) * (1 - Math.exp(-(rawSeverity > st.cornerSeverity ? 6.0 : 3.0) * dt));

      const isNarrowing = aheadMinHalfW < currentHalfW - 0.15;
      this.isNarrowingArr[i] = isNarrowing ? 1 : 0;
      const safeAheadHalfW = aheadMinHalfW - 0.25;
      const currentRoadLane = clamp(idealOff + rib.u, minLaneM, maxLaneM);
      st.zipperMergeEaseMps = isNarrowing && Math.abs(currentRoadLane) > safeAheadHalfW
        ? clamp((Math.abs(currentRoadLane) - safeAheadHalfW) * 0.45 + 0.22, 0.22, 0.55) : 0;

      if (st.sprintTrainTeam && st.sprintTrainAnchorId === riderKey) {
        this.trainTeamAnchorU.set(st.sprintTrainTeam, rib.u);
        if (st.isPlayer && st.playerLaneSideDir !== 0) this.trainTeamHumanSteerDir.set(st.sprintTrainTeam, st.playerLaneSideDir);
      }
    }

    for (let i = n; i < prevCount; i++) { this.activeStates[i] = null; this.activeRibbon[i] = null; }

    // Insertion sort active indices by visualDistM descending (zero-GC)
    for (let p = 1; p < n; p++) {
      const idx = this.sortedIndices[p];
      const st = this.activeStates[idx]!;
      let q = p - 1;
      while (q >= 0) {
        const prevIdx = this.sortedIndices[q];
        const prevSt = this.activeStates[prevIdx]!;
        if (prevSt.visualDistM > st.visualDistM || (prevSt.visualDistM === st.visualDistM && (prevSt.seed < st.seed || (prevSt.seed === st.seed && prevSt.riderKey <= st.riderKey)))) break;
        this.sortedIndices[q + 1] = prevIdx;
        q--;
      }
      this.sortedIndices[q + 1] = idx;
    }

    // Partition sorted riders into contiguous groups by GROUP_SPLIT_GAP_M & compute per-group pace baseline
    let groupCount = 0;
    let gStart = 0;
    for (let p = 1; p <= n; p++) {
      if (p === n || this.activeStates[this.sortedIndices[p - 1]]!.visualDistM - this.activeStates[this.sortedIndices[p]]!.visualDistM > GROUP_SPLIT_GAP_M) {
        this.groupStartRank[groupCount] = gStart;
        this.groupEndRank[groupCount] = p;
        const gSize = p - gStart;
        let spdSum = 0, accSum = 0, activeCnt = 0;
        for (let r = gStart; r < p; r++) {
          const st = this.activeStates[this.sortedIndices[r]]!;
          this.groupOfRank[r] = groupCount; st.groupIndex = groupCount; st.groupSize = gSize;
          st.rankFromFront = r - gStart; st.rankFrac = gSize > 1 ? st.rankFromFront / (gSize - 1) : 0;
          if (!st.hasFinished && !st.effectiveRotatingOff) {
            spdSum += st.speedMps;
            accSum += st.accelMps2;
            activeCnt++;
          }
        }
        this.groupAvgSpeed[groupCount] = activeCnt > 0 ? spdSum / activeCnt : 0;
        this.groupAvgAccel[groupCount] = activeCnt > 0 ? accSum / activeCnt : 0;
        groupCount++;
        gStart = p;
      }
    }

    // Pre-governor surge detection (carve out before hitting blocked power governor)
    if (!isPaused) {
      for (let r = 0; r < n; r++) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        if (st.rankFromFront === 0 || st.effectiveRotatingOff || st.isHumanAutoPassiveDraft || st.hasFinished) {
          st.autoMovingUpSurgeTimerSec = 0;
          continue;
        }
        const grp = this.groupOfRank[r];
        const grpAvgSpeed = this.groupAvgSpeed[grp];
        const grpAvgAccel = this.groupAvgAccel[grp];
        const cp = this.riderCpArr[idx];
        const isSurgingNow =
          (st.accelMps2 - grpAvgAccel >= 0.25) ||
          (st.speedMps - grpAvgSpeed >= 0.85) ||
          (st.isPlayer && this.riderDesiredPowerArr[idx] >= cp * 1.05 && st.accelMps2 >= 0.12);
        if (isSurgingNow && (st.isPlayer || !st.isDraftRole)) {
          st.autoMovingUpSurgeTimerSec = Math.min(2.0, st.autoMovingUpSurgeTimerSec + dt);
        } else {
          st.autoMovingUpSurgeTimerSec = Math.max(0, st.autoMovingUpSurgeTimerSec - dt * 2.5);
        }
        if (st.autoMovingUpSurgeTimerSec >= 0.35) {
          if (st.isPlayer) st.hasPlayerSurgeIntent = true;
          st.isMovingUp = true;
        }
      }
    }

    // Resolve Pilot / Protected Leader bidirectional targets
    for (let r = 0; r < n; r++) {
      const st = this.activeStates[this.sortedIndices[r]]!;
      if (st.pilotedByRiderId !== null) {
        const pilot = this.stateMap.get(st.pilotedByRiderId);
        if (pilot && pilot.lastSeenFrame === this.frameCounter && !pilot.hasFinished) {
          const dLong = pilot.visualDistM - st.visualDistM;
          if (dLong <= 18.0 && dLong >= -5.5) {
            st.isPilotedLeader = true; pilot.isPilotingLeader = true;
            st.protectTargetIdx = pilot.activeIdx; st.protectTargetKey = pilot.riderKey;
          }
        }
      }
      if (!st.isPilotedLeader && st.isProtectWheelEligible && st.leaderProtectJobCode > 0) {
        let bestProt: PackRiderSpatialState | null = null, bestDist = Infinity;
        for (let q = r - 1; q >= 0; q--) {
          const cand = this.activeStates[this.sortedIndices[q]]!;
          const dLong = cand.visualDistM - st.visualDistM;
          if (dLong > 8.5) break;
          if (dLong >= 0.40 && cand.isHealthyForProtectWheel && cand.teamKey === st.teamKey && cand.protectStageJobCode === st.leaderProtectJobCode && dLong < bestDist) {
            bestDist = dLong; bestProt = cand;
          }
        }
        if (bestProt) { st.protectTargetIdx = bestProt.activeIdx; st.protectTargetKey = bestProt.riderKey; bestProt.hasTrailingProtectedLeader = true; }
      }
    }

    // === Stage 1: Tactical Priority Chain, 1-to-1 Draft Wheel Tree & Ribbon Hold ===
    this.wheelOwnerIdx.fill(-1, 0, n);
    const softBufferLat = Math.max(PACK_TUNING.hardCoreLatM + 0.08, PACK_TUNING.softBufferLatM);
    const maxDraftDistM = BIKE_LENGTH + REALISTIC_3D_MAX_GAP_M;

    for (let r = 0; r < n; r++) {
      const idx = this.sortedIndices[r];
      const st = this.activeStates[idx]!;
      const rib = this.activeRibbon[idx]!;
      const minRel = this.edgeSafeMinArr[idx] - st.idealLineOffsetM;
      const maxRel = this.edgeSafeMaxArr[idx] - st.idealLineOffsetM;
      const grp = this.groupOfRank[r];
      const grpStart = this.groupStartRank[grp];
      const grpEnd = this.groupEndRank[grp];

      if (!st.hasRenderedOnce || !st.hasHeldRibbonDelta) {
        st.heldRibbonDeltaM = st.rankFromFront === 0 || st.groupSize === 1 ? 0 : clamp(rib.u, minRel, maxRel);
        st.hasHeldRibbonDelta = true;
      }

      // 1. Manual Player Left / Right Steering (road-center anchored so Left/Right stays intuitive on corners)
      if (st.isPlayer && st.playerLaneSideDir !== 0) {
        const dir = st.playerLaneSideDir;
        const sideLaneM = clamp(st.corridorCenterM + dir * Math.min(2.35, 0.84 * st.corridorHalfSpanM), this.edgeSafeMinArr[idx], this.edgeSafeMaxArr[idx]);
        let desiredU = sideLaneM - st.idealLineOffsetM;
        for (let q = r - 1; q >= grpStart; q--) {
          const upIdx = this.sortedIndices[q];
          const up = this.activeStates[upIdx]!;
          const dz = up.visualDistM - st.visualDistM;
          if (dz > 6.5) break;
          if (dz <= 0.35 || up.effectiveRotatingOff) continue;
          const upU = this.activeRibbon[upIdx]!.u;
          if (Math.abs(upU - desiredU) < 0.75) {
            const lCand = clamp(upU - 0.95, minRel, maxRel), rCand = clamp(upU + 0.95, minRel, maxRel);
            desiredU = dir < 0 ? (upU - lCand >= 0.65 ? lCand : rCand) : (rCand - upU >= 0.65 ? rCand : lCand);
            break;
          }
        }
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, desiredU, 'MANUAL', 3, 2.10, 4.0, 3.8);
        continue;
      }

      // 2A. surgeSlip Pass-Around
      if (!st.effectiveRotatingOff && st.surgeSlipTimerSec > 0 && st.surgeSlipSide !== 0) {
        const blk = st.surgeSlipBlockerId ? this.stateMap.get(st.surgeSlipBlockerId) : undefined;
        const refU = blk && blk.lastSeenFrame === this.frameCounter ? this.activeRibbon[blk.activeIdx]!.u : rib.u;
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, refU + st.surgeSlipSide * PACK_TUNING.surgeSlipMaxBiasM, 'MOVE_UP', 1, 1.85, 2.4, 3.6);
        continue;
      }

      // 2B. Human Boxed-In Surge Escape (non-moveup surges; active climb move-ups use Priority 5 seam scan)
      if (
        st.isPlayer && !st.isHumanAutoPassiveDraft && st.isBoxedIn && !st.isIntentionalMovingUp &&
        (st.isPushingThroughTraffic || this.riderDesiredPowerArr[idx] >= this.riderPowerArr[idx] + 20) &&
        st.tetheredTeammateId === null && !st.effectiveRotatingOff
      ) {
        const edgeBlocked = (st.boxEscapeSide < 0 && rib.u - minRel < 0.75) || (st.boxEscapeSide > 0 && maxRel - rib.u < 0.75);
        if (st.boxEscapeSide === 0 || st.boxEscapeCommitSec <= 0 || (edgeBlocked && Math.abs(rib.u - rib.prevU) < 0.003)) {
          let leftCong = 0, rightCong = 0;
          for (let q = grpStart; q < grpEnd; q++) {
            const oIdx = this.sortedIndices[q];
            if (oIdx === idx) continue;
            const o = this.activeStates[oIdx]!, dz = o.visualDistM - st.visualDistM;
            if (dz < -1.5 || dz > 5.0 || o.effectiveRotatingOff) continue;
            const du = this.activeRibbon[oIdx]!.u - rib.u;
            if (du < -0.20) leftCong += dz < 2.0 ? 1.5 : 1; else if (du > 0.20) rightCong += dz < 2.0 ? 1.5 : 1;
          }
          const spaceL = rib.u - minRel, spaceR = maxRel - rib.u;
          st.boxEscapeSide = spaceL < 0.90 && spaceR >= 0.90 ? 1 : spaceR < 0.90 && spaceL >= 0.90 ? -1
            : leftCong <= rightCong && spaceL >= 0.90 ? -1 : rightCong < leftCong ? 1 : spaceL >= spaceR ? -1 : 1;
          st.boxEscapeCommitSec = 0.85;
        }
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, rib.u + st.boxEscapeSide * 1.30, 'BOX_ESC', 3, 1.85, 2.4, 3.6);
        continue;
      }

      // 3. Peeling / Rotating Off
      if (st.effectiveRotatingOff || st.sprintTrainStatus === 'PEELING_OFF' || st.chaseStatus === 'PEELING_OFF') {
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        if (st.rotState === 'REJOINING') {
          this.setTargetU(idx, st, 0, 'ROTATE', 0, 1.45, 1.8, 3.2);
        } else if (st.rotState === 'SWINGING_OFF') {
          const side = st.preferredRotateOffSide !== 0 ? st.preferredRotateOffSide : resolveRotateOffSide(safeCrosswindSkew, st.laneM);
          this.setTargetU(idx, st, side * (st.grade >= 0.035 ? 1.25 : 1.85), 'ROTATE', 0, 1.95, 2.6, 3.8);
        } else {
          const side = st.preferredRotateOffSide !== 0 ? st.preferredRotateOffSide : resolveRotateOffSide(safeCrosswindSkew, st.laneM);
          this.setTargetU(idx, st, side * (st.grade >= 0.035 ? 1.25 : 1.85), 'ROTATE', 0, 1.65, 2.1, 3.4);
        }
        continue;
      }

      // 4A. Escort / Chaingang / Race Formation (anchored to idealLineOffsetM so formations carve corners)
      const edgeSafeMin = this.edgeSafeMinArr[idx];
      const edgeSafeMax = this.edgeSafeMaxArr[idx];
      if (st.escortLaneTargetM !== null) {
        const offsetM = st.escortLaneTargetM;
        const halfSpread = Math.abs(offsetM);
        const anchorM = clamp(st.idealLineOffsetM, Math.min(st.corridorCenterM, edgeSafeMin + halfSpread), Math.max(st.corridorCenterM, edgeSafeMax - halfSpread));
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, anchorM + offsetM - st.idealLineOffsetM, 'CMD', 1);
        continue;
      }
      if (st.isChaingang) {
        let cgOff = st.chaingangLaneTargetM;
        if (st.chaingangPhase === 'CROSSING_BOTTOM') {
          let advTail = Infinity;
          for (let q = 0; q < n; q++) {
            const c = this.activeStates[this.sortedIndices[q]]!;
            if (c.isChaingang && c.chaingangPhase === 'ADVANCING' && c.visualDistM < advTail) advTail = c.visualDistM;
          }
          if (Number.isFinite(advTail) && advTail - st.visualDistM < 1.75) cgOff = -Math.abs(st.chaingangLaneTargetM || 0.55);
        }
        const halfSpread = Math.abs(cgOff);
        const anchorM = clamp(st.idealLineOffsetM, Math.min(st.corridorCenterM, edgeSafeMin + halfSpread), Math.max(st.corridorCenterM, edgeSafeMax - halfSpread));
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, anchorM + cgOff - st.idealLineOffsetM, 'CHAINGANG', 1);
        continue;
      }
      if (isRaceFormationLaneControlled(st)) {
        const fSt = st.raceFormationFollowRiderId ? this.stateMap.get(st.raceFormationFollowRiderId) : undefined;
        const fRotatingOff = Boolean(fSt && (fSt.effectiveRotatingOff || fSt.rotState !== 'WORKING_LINE' || fSt.raceFormationPhase === 'swinging_off' || fSt.sprintTrainStatus === 'PEELING_OFF' || fSt.chaseStatus === 'PEELING_OFF'));
        const hasLiveFollow = Boolean(fSt && !fRotatingOff && fSt.lastSeenFrame === this.frameCounter && fSt.visualDistM > st.visualDistM + 1.4 && fSt.visualDistM - st.visualDistM <= 7.0);
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        let desiredU = 0;
        let rfReason = 'PACELINE';
        if (st.raceFormationMode === 'RACE_CHAINGANG') {
          const offsetM = st.raceFormationLaneOffsetM ?? 0;
          const halfSpread = Math.abs(offsetM);
          const anchorM = clamp(st.idealLineOffsetM, Math.min(st.corridorCenterM, edgeSafeMin + halfSpread), Math.max(st.corridorCenterM, edgeSafeMax - halfSpread));
          desiredU = anchorM + offsetM - st.idealLineOffsetM;
          rfReason = 'CHAINGANG';
        }
        if (hasLiveFollow && fSt) {
          const ech = echelonActive ? clamp(Math.max(0.25, fSt.visualDistM - st.visualDistM - BIKE_LENGTH) * safeCrosswindSkew, -0.55, 0.55) : 0;
          desiredU = clamp(this.activeRibbon[fSt.activeIdx]!.u + ech, minRel, maxRel);
          st.draftLeaderId = fSt.riderKey; st.draftLeaderIdx = fSt.activeIdx;
        }
        this.setTargetU(idx, st, desiredU, rfReason, 1);
        continue;
      }

      // 4B. Sprint Train
      if ((st.isInActiveSprintTrain || st.sprintTrainStatus === 'WHEEL_SURFING') && this.resolveSprintTrainTarget(r, idx, st, rib, minRel, maxRel, dt, isPaused)) {
        continue;
      }

      // 4C. Chase Coalition
      if (st.isActivelyChasing) {
        st.passTargetId = null; st.passSide = 0;
        if (st.chaseStatus === 'FILTERING' && st.chaseFilterSide !== 0) {
          st.draftLeaderId = null; st.draftLeaderIdx = -1;
          this.setTargetU(idx, st, st.chaseFilterSide < 0 ? minRel + 0.25 : maxRel - 0.25, 'CHASE', 1, 1.75, 2.2, 3.5);
          continue;
        }
        const chaseFollow = st.chaseSlotIndex > 0 && st.followTargetId ? this.stateMap.get(st.followTargetId) : undefined;
        const chaseFollowRotatingOff = Boolean(chaseFollow && (chaseFollow.effectiveRotatingOff || chaseFollow.rotState !== 'WORKING_LINE' || chaseFollow.raceFormationPhase === 'swinging_off' || chaseFollow.sprintTrainStatus === 'PEELING_OFF' || chaseFollow.chaseStatus === 'PEELING_OFF'));
        if (chaseFollow && !chaseFollowRotatingOff && chaseFollow.lastSeenFrame === this.frameCounter && chaseFollow.visualDistM > st.visualDistM + 0.40 && chaseFollow.visualDistM - st.visualDistM <= 8.5) {
          st.draftLeaderId = chaseFollow.riderKey; st.draftLeaderIdx = chaseFollow.activeIdx;
          this.setTargetU(idx, st, this.activeRibbon[chaseFollow.activeIdx]!.u, 'CHASE', 1, 1.65, 2.1, 3.4);
          continue;
        }
        st.draftLeaderId = null; st.draftLeaderIdx = -1;
        const chaseBaseU = st.chaseLaneNormX === 0 ? 0 : st.corridorCenterM + st.chaseLaneNormX * st.corridorHalfSpanM * 0.65 - st.idealLineOffsetM;
        const chaseApexBlend = clamp((st.cornerSeverity - 0.15) / 0.25, 0, 1);
        this.setTargetU(idx, st, chaseBaseU * (1 - chaseApexBlend), 'CHASE', 1, 1.65, 2.1, 3.4);
        continue;
      }

      // 4D. Domestique Pilot Lock / Protected Leader Gluing / Tethered Teammate
      if (st.isPilotedLeader && st.protectTargetIdx >= 0) {
        const pilot = this.activeStates[st.protectTargetIdx]!, pRib = this.activeRibbon[st.protectTargetIdx]!;
        st.draftLeaderId = pilot.riderKey; st.draftLeaderIdx = pilot.activeIdx; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, pRib.u + pRib.uVel * 0.14, 'PROTECT', 3, 2.0, 2.6, 3.8);
        continue;
      }
      if (st.protectTargetKey !== null && st.protectTargetIdx >= 0) {
        const prot = this.activeStates[st.protectTargetIdx]!, pRib = this.activeRibbon[st.protectTargetIdx]!;
        st.isProtectedLeaderGlued = true; st.draftLeaderId = prot.riderKey; st.draftLeaderIdx = prot.activeIdx; st.passTargetId = null; st.passSide = 0;
        this.setTargetU(idx, st, pRib.u + pRib.uVel * 0.12, 'PROTECT', 3, 2.0, 2.6, 3.8);
        continue;
      }
      if (st.isPlayer && st.tetheredTeammateId !== null) {
        const mate = this.stateMap.get(st.tetheredTeammateId);
        if (!mate || mate.lastSeenFrame !== this.frameCounter || mate.effectiveRotatingOff || mate.activeDutyFilterActive || mate.surgeSlipTimerSec > 0) {
          st.tetherReleasedMateId = st.tetheredTeammateId; st.tetheredTeammateId = null;
        } else {
          const mRib = this.activeRibbon[mate.activeIdx]!;
          mate.hasTrailingTetheredPlayer = true; st.draftLeaderId = mate.riderKey; st.draftLeaderIdx = mate.activeIdx; st.passTargetId = null; st.passSide = 0;
          const desiredU = Math.abs(mRib.u - rib.u) <= 0.12 ? rib.u : mRib.u + clamp(mRib.uVel * 0.08, -0.20, 0.20);
          this.setTargetU(idx, st, desiredU, 'CMD', 3, 2.0, 2.6, 3.8);
          continue;
        }
      }

      // 5. Climb / Active Move-Up / Player Surge Open-Lane Carving (runs before single-blocker PASS)
      if (st.activeDutyFilterActive || (st.rankFromFront > 0 && (st.isIntentionalMovingUp || st.hasPlayerSurgeIntent || st.autoMovingUpSurgeTimerSec >= 0.35))) {
        st.draftLeaderId = null; st.draftLeaderIdx = -1; st.passTargetId = null; st.passSide = 0;
        if (st.activeDutyFilterActive && st.activeDutyFilterSide !== 0) {
          const railU = st.activeDutyFilterSide < 0 ? minRel + 0.18 + st.activeDutyFilterStaggerIdx * 0.90 : maxRel - 0.18 - st.activeDutyFilterStaggerIdx * 0.90;
          this.setTargetU(idx, st, railU, 'MOVE_UP', 1, 1.75, 2.2, 3.5);
          continue;
        }
        const span = Math.max(0.2, maxRel - minRel);
        let bestLaneU = clamp(-0.65 * st.corridorHalfSpanM, minRel, maxRel), bestSeamScore = -Infinity;
        for (let s = 0; s < 7; s++) {
          const candU = minRel + (span * s) / 6;
          let congestion = 0;
          for (let q = grpStart; q < grpEnd; q++) {
            const oIdx = this.sortedIndices[q];
            if (oIdx === idx) continue;
            const o = this.activeStates[oIdx]!, dz = o.visualDistM - st.visualDistM;
            if (dz > 8.5 || dz < -1.5 || o.effectiveRotatingOff) continue;
            const dLat = Math.abs(this.activeRibbon[oIdx]!.u - candU);
            if (dLat < 0.98) congestion += (1 - dLat / 0.98) * (dz >= 0.3 ? (1 - dz / 9.0) : 1.15);
          }
          const edgePinPen = (candU - minRel < 0.30 || maxRel - candU < 0.30) ? 0.16 : 0;
          const score = -congestion * 2.0 + (candU < 0 ? 0.08 : 0) - edgePinPen - 0.12 * Math.abs(candU - rib.u);
          if (score > bestSeamScore) { bestSeamScore = score; bestLaneU = candU; }
        }
        const moveTier = st.isPlayer && (st.isBoxedIn || st.hasPlayerSurgeIntent || st.hasBrokenOut) ? 3 : 1;
        this.setTargetU(idx, st, bestLaneU, 'MOVE_UP', moveTier, moveTier === 3 ? 1.85 : 1.65, moveTier === 3 ? 2.4 : 2.1, moveTier === 3 ? 3.6 : 3.4);
        continue;
      }

      // 1A / 1B. One-Sided Overtake Target Validation & Initiation
      if (st.passTargetId !== null) {
        const prevTarget = this.stateMap.get(st.passTargetId);
        const isMoverNow = st.isIntentionalMovingUp || st.isAttacking || st.isChasing || st.isSprinting || st.isPushingThroughTraffic || st.hasBrokenOut || st.hasPlayerSurgeIntent || st.autoMovingUpSurgeTimerSec >= 0.35;
        if (!prevTarget || prevTarget.lastSeenFrame !== this.frameCounter || prevTarget.hasFinished ||
            st.visualDistM > prevTarget.visualDistM + PASS_CLEAR_AHEAD_M || prevTarget.visualDistM - st.visualDistM > 6.5 ||
            !(isMoverNow || st.speedMps > prevTarget.speedMps + 0.10)) {
          st.passTargetId = null; st.passSide = 0;
        }
      }
      if (st.passTargetId === null && st.rankFromFront > 0 && !st.isHumanAutoPassiveDraft) {
        this.findClosestClearPassTarget(r, idx, st, rib, grpStart, grpEnd, minRel, maxRel);
      }
      if (st.passTargetId !== null) {
        const target = this.stateMap.get(st.passTargetId)!;
        st.draftLeaderId = null; st.draftLeaderIdx = -1;
        const passTier = st.isPlayer && (st.isBoxedIn || st.hasPlayerSurgeIntent || st.hasBrokenOut) ? 3 : 1;
        this.setTargetU(idx, st, this.activeRibbon[target.activeIdx]!.u + st.passSide * PASS_TARGET_LAT_M, 'PASS', passTier,
          passTier === 3 ? 1.85 : RIBBON_MAX_VEL_MPS, passTier === 3 ? 2.4 : RIBBON_MAX_ACCEL_MPS2, passTier === 3 ? 3.6 : RIBBON_OMEGA);
        continue;
      }

      // 1C. Front puller / solo rider locks onto blended racing ribbon (co-pullers get ±0.45 m offset)
      if (st.rankFromFront === 0 || st.groupSize === 1 || (st.isPulling && !st.isMovingUp)) {
        st.draftLeaderId = null; st.draftLeaderIdx = -1;
        let pullTargetU = 0;
        if (st.rankFromFront > 0 && st.isPulling && this.activeStates[this.sortedIndices[grpStart]]!.visualDistM - st.visualDistM < 2.2) {
          pullTargetU = st.seed % 2 === 0 ? -0.45 : 0.45;
        }
        if (pullTargetU === 0 && Math.abs(st.idealPathCurvRadPerM) < 0.002 && Math.abs(rib.u) < 0.10) st.heldRibbonDeltaM = 0;
        this.setTargetU(idx, st, pullTargetU, this.isNarrowingArr[idx] === 1 ? 'NARROW' : st.cornerSeverity > 0.18 ? 'CORNER' : 'RIBBON', 0);
        continue;
      }

      // 6 & 1D. Exclusive 1-to-1 Draft Wheel Claiming + Calm Player Z2 Wheel-Hold
      const isCalmAutoZ2 = st.isPlayer && st.playerLaneSideDir === 0 && !st.isAttacking && !st.isSprinting && !st.isChasing && !st.isPulling && !st.isMovingUp && !st.isIntentionalMovingUp && !st.hasBrokenOut && !st.hasPlayerSurgeIntent && st.autoMovingUpSurgeTimerSec < 0.35;
      const deadbandM = isCalmAutoZ2 ? 0.14 : 0.09;
      const draftMaxVel = isCalmAutoZ2 ? 1.05 : RIBBON_MAX_VEL_MPS;
      const draftMaxAccel = isCalmAutoZ2 ? 1.35 : RIBBON_MAX_ACCEL_MPS2;
      const draftOmega = isCalmAutoZ2 ? 2.8 : RIBBON_OMEGA;
      const activeTier = st.isAttacking || st.isSprinting || st.isChasing || st.isMovingUp ? 1 : 0;

      let claimedWheel = false;
      if (!st.isPulling && !st.isAttacking && !st.isSprinting) {
        const wakeParams = getHighSpeedWakeParams(st.speedMps, st.grade);
        const isPassiveCruiser = isCalmAutoZ2 || (!st.isMovingUp && !st.isChasing && !st.isAttacking && !st.isSprinting && !st.hasPlayerSurgeIntent && !st.hasBrokenOut);
        let bestUpIdx = -1, bestScore = -Infinity, bestCandU = 0;
        for (let q = r - 1; q >= grpStart; q--) {
          const upIdx = this.sortedIndices[q];
          const up = this.activeStates[upIdx]!;
          const dLong = up.visualDistM - st.visualDistM;
          if (dLong > maxDraftDistM) break;
          if (dLong < 1.95 || up.effectiveRotatingOff || Math.abs(up.speedMps - st.speedMps) >= 2.6) continue;
          const ownerIdx = this.wheelOwnerIdx[upIdx];
          if (ownerIdx >= 0 && ownerIdx !== idx) {
            const owner = this.activeStates[ownerIdx]!;
            if (!(st.visualDistM > owner.visualDistM + 0.12 && up.visualDistM - owner.visualDistM - BIKE_LENGTH >= WHEEL_LOCK_3D_GAP_STEAL_M)) continue;
          }
          const gapM = Math.max(0.05, dLong - BIKE_LENGTH);
          const wake = evalSingleRiderWake3D(gapM * wakeParams.invWakeStretch, 0, 0, wakeParams.lateralWidthScale);
          if (wake <= 0.04) continue;

          const candU = clamp(this.activeRibbon[upIdx]!.u + (echelonActive ? clamp(gapM * safeCrosswindSkew, -0.55, 0.55) : 0), minRel, maxRel);
          let overlapPen = 0;
          for (let k = grpStart; k < grpEnd; k++) {
            const peerIdx = this.sortedIndices[k];
            if (peerIdx === idx || peerIdx === upIdx || Math.abs(this.activeStates[peerIdx]!.visualDistM - st.visualDistM) >= 1.95) continue;
            const dLatPeer = Math.abs(this.activeRibbon[peerIdx]!.u - candU);
            if (dLatPeer < softBufferLat) overlapPen += 0.28 + 0.48 * (1 - dLatPeer / softBufferLat);
          }
          const closeTailPen = isPassiveCruiser ? 0.22 * clamp((2.35 - dLong) / 0.40, 0, 1) : 0;
          const score = wake - 0.16 * Math.abs(candU - rib.u) - overlapPen - closeTailPen + (st.draftLeaderId === up.riderKey ? (st.draftStickTimerSec > 0 ? 0.15 : 0.08) : 0);
          if (score > bestScore) { bestScore = score; bestUpIdx = upIdx; bestCandU = candU; }
        }

        if (bestUpIdx >= 0) {
          const prevOwnerIdx = this.wheelOwnerIdx[bestUpIdx];
          if (prevOwnerIdx >= 0 && prevOwnerIdx !== idx) {
            const prevOwner = this.activeStates[prevOwnerIdx]!;
            prevOwner.draftLeaderId = null; prevOwner.draftLeaderIdx = -1;
          }
          this.wheelOwnerIdx[bestUpIdx] = idx;
          const bestUp = this.activeStates[bestUpIdx]!;
          const wasSameLeader = st.draftLeaderId === bestUp.riderKey;
          if (!wasSameLeader) st.draftStickTimerSec = 0.85;
          st.draftLeaderId = bestUp.riderKey; st.draftLeaderIdx = bestUpIdx;
          const desiredU = wasSameLeader && Math.abs(bestCandU - st.heldRibbonDeltaM) <= deadbandM ? st.heldRibbonDeltaM : bestCandU;
          this.setTargetU(idx, st, desiredU, 'DRAFT', activeTier, draftMaxVel, draftMaxAccel, draftOmega);
          claimedWheel = true;
        }
      }

      // 1E. Unclaimed fallback: parallel formation slot + gentle straightaway left passing seam
      if (!claimedWheel) {
        st.draftLeaderId = null; st.draftLeaderIdx = -1;
        if (!isPaused && st.hardCoreHoldTimerSec > 0) st.heldRibbonDeltaM += (rib.u - st.heldRibbonDeltaM) * (1 - Math.exp(-2.8 * dt));
        const bandHalfW = Math.max(0.45, st.corridorHalfSpanM * 0.85 * (1 - 0.22 * st.cornerSeverity));
        let cMin = Math.max(-bandHalfW, minRel);
        const cMax = Math.min(bandHalfW, maxRel);
        if (st.corridorHalfSpanM >= 2.4 && st.cornerSeverity < 0.15 && st.twoWayBlend < 0.15 && !echelonActive) {
          const seamBlend = 1 - clamp((st.cornerSeverity - 0.05) / 0.10, 0, 1);
          const seamMin = minRel + 0.90 * seamBlend;
          cMin = Math.max(cMin, seamMin);
        }
        const desiredOff = cMin <= cMax ? clamp(st.heldRibbonDeltaM, cMin, cMax) : clamp(st.heldRibbonDeltaM, minRel, maxRel);
        const nextHeld = isPaused || Math.abs(desiredOff - st.heldRibbonDeltaM) <= deadbandM
          ? st.heldRibbonDeltaM : st.heldRibbonDeltaM + (desiredOff - st.heldRibbonDeltaM) * (1 - Math.exp(-2.2 * dt));
        this.setTargetU(idx, st, nextHeld, this.isNarrowingArr[idx] === 1 ? 'NARROW' : st.cornerSeverity > 0.18 ? 'CORNER' : 'RIBBON', activeTier, draftMaxVel, draftMaxAccel, draftOmega);
      }
    }

    let maxLongJump = 0;
    if (!isPaused) {
      // === Pre-Contact Predictive Lateral Yield Pass ===
      this.predYieldShiftM.fill(0, 0, n);
      for (let p = 0; p < n; p++) {
        const idxA = this.sortedIndices[p], a = this.activeStates[idxA]!, ribA = this.activeRibbon[idxA]!;
        const exemptA = a.rankFromFront === 0 || a.groupSize === 1 || a.isPulling || a.isAttacking || a.isSprinting || a.isChasing || a.passTargetId !== null || a.boxEscapeCommitSec > 0 || a.surgeSlipTimerSec > 0 || this.riderTierArr[idxA] === 3;
        for (let q = p + 1; q < n; q++) {
          const idxB = this.sortedIndices[q], b = this.activeStates[idxB]!, dDist = a.visualDistM - b.visualDistM;
          if (dDist >= PRED_YIELD_MAX_DIST_M) break;
          const ribB = this.activeRibbon[idxB]!;
          if (dDist >= PRED_YIELD_DRAFT_SKIP_DIST_M && Math.abs(ribB.u - ribA.u) < PRED_YIELD_DRAFT_SKIP_LAT_M) continue;
          const exemptB = b.rankFromFront === 0 || b.groupSize === 1 || b.isPulling || b.isAttacking || b.isSprinting || b.isChasing || b.passTargetId !== null || b.boxEscapeCommitSec > 0 || b.surgeSlipTimerSec > 0 || this.riderTierArr[idxB] === 3;
          if (exemptA && exemptB) continue;

          const du0 = ribB.u - ribA.u, dvU = ribB.uVel - ribA.uVel;
          const dir = du0 > 1e-3 ? 1 : du0 < -1e-3 ? -1 : dvU > 1e-3 ? 1 : dvU < -1e-3 ? -1 : a.seed <= b.seed ? 1 : -1;
          if (dvU * dir >= -0.02) continue;
          const du35 = du0 + dvU * 0.35, du70 = du0 + dvU * 0.70;
          const minProjAbs = du0 * du35 <= 0 || du0 * du70 <= 0 ? 0 : Math.min(Math.abs(du35), Math.abs(du70));
          if (minProjAbs >= PRED_YIELD_CLEAR_LAT_M) continue;

          const pairShift = PRED_YIELD_MAX_SHIFT_M * clamp((PRED_YIELD_CLEAR_LAT_M - minProjAbs) / PRED_YIELD_CLEAR_LAT_M, 0, 1);
          const wA = exemptA ? 0 : exemptB ? 1.0 : dDist >= 0.25 ? 0.35 : 0.50;
          const wB = exemptB ? 0 : exemptA ? 1.0 : 1.0 - wA;
          this.predYieldShiftM[idxA] -= dir * pairShift * wA;
          this.predYieldShiftM[idxB] += dir * pairShift * wB;
        }
      }
      const yieldAlpha = 1 - Math.exp(-5.0 * dt);
      for (let i = 0; i < n; i++) {
        const st = this.activeStates[i]!;
        st.smoothPredYieldM += (clamp(this.predYieldShiftM[i], -PRED_YIELD_MAX_SHIFT_M, PRED_YIELD_MAX_SHIFT_M) - st.smoothPredYieldM) * yieldAlpha;
        this.smoothPredYieldM[i] = st.smoothPredYieldM;
      }

      // === Stage 2: Critically-Damped 2nd-Order Tracker in Ribbon-Relative (u, uVel) ===
      for (let i = 0; i < n; i++) {
        const st = this.activeStates[i]!, rib = this.activeRibbon[i]!;
        const maxVel = this.riderMaxVelArr[i], maxAccel = this.riderMaxAccelArr[i], omega = this.riderOmegaArr[i];
        const targetU = clamp(st.targetLaneM - st.idealLineOffsetM + st.smoothPredYieldM, st.minLaneM - st.idealLineOffsetM, st.maxLaneM - st.idealLineOffsetM);
        const uAccel = clamp(omega * omega * (targetU - rib.u) - 2.0 * omega * rib.uVel, -maxAccel, maxAccel);
        let nextUVel = clamp(rib.uVel + uAccel * dt, -maxVel, maxVel);
        let nextU = rib.u + nextUVel * dt;
        const deltaU = nextU - rib.prevU;
        if (deltaU > stepCapU || deltaU < -stepCapU) nextU = rib.prevU + clamp(deltaU, -stepCapU, stepCapU);

        let nextLane = st.idealLineOffsetM + nextU;
        if (nextLane <= st.minLaneM) { nextLane = st.minLaneM; nextU = nextLane - st.idealLineOffsetM; if (nextUVel < 0) nextUVel = 0; }
        else if (nextLane >= st.maxLaneM) { nextLane = st.maxLaneM; nextU = nextLane - st.idealLineOffsetM; if (nextUVel > 0) nextUVel = 0; }
        rib.u = nextU; rib.uVel = nextUVel; rib.uAccel = uAccel;
        st.laneM = nextLane; st.laneVelMps = st.idealLineSlopeMps + nextUVel;
      }

      // === Stage 3A: Gentle Capped Longitudinal Bumper Relief (<= 0.28 m) for Calm Aligned Followers ===
      const maxLongStep = clamp(1.8 * dt, 0.015, 0.055);
      const reliefInAlpha = 1 - Math.exp(-12.0 * dt);
      const reliefOutAlpha = 1 - Math.exp(-4.5 * dt);
      for (let r = 0; r < n; r++) {
        const idx = this.sortedIndices[r], st = this.activeStates[idx]!;
        let targetOff = 0;
        let nearBannerOrFinish = courseLengthM > 0 && st.smoothBaseDistM >= courseLengthM - 250;
        if (!nearBannerOrFinish && bannerDistsM) {
          for (let b = 0; b < bannerDistsM.length; b++) {
            if (Math.abs(st.smoothBaseDistM - bannerDistsM[b]) <= 150) { nearBannerOrFinish = true; break; }
          }
        }
        const calmFollower = !nearBannerOrFinish && !st.hasFinished && !st.isAttacking && !st.isSprinting && !st.isChasing &&
          !st.isIntentionalMovingUp && !st.hasPlayerSurgeIntent && !st.hasBrokenOut && !st.isPulling && !st.effectiveRotatingOff &&
          st.passTargetId === null && st.boxEscapeCommitSec <= 0 && st.surgeSlipTimerSec <= 0 && !(st.isPlayer && st.playerLaneSideDir !== 0);
        if (calmFollower) {
          const ribSelf = this.activeRibbon[idx]!;
          const grpStart = this.groupStartRank[this.groupOfRank[r]];
          for (let q = r - 1; q >= grpStart; q--) {
            const upIdx = this.sortedIndices[q];
            const up = this.activeStates[upIdx]!;
            if (up.smoothBaseDistM - st.smoothBaseDistM >= 2.35) break;
            if (up.effectiveRotatingOff) continue;
            const rawGap = up.visualDistM - st.smoothBaseDistM;
            const absLatU = Math.abs(ribSelf.u - this.activeRibbon[upIdx]!.u);
            if (rawGap >= 1.65 && rawGap < 2.02 && absLatU < 0.42) {
              const needBack = -clamp(2.02 - rawGap, 0, 0.28);
              if (needBack < targetOff) targetOff = needBack;
            }
          }
        }
        st.targetVisualDistOffsetM = targetOff;
        const prevOff = st.visualDistOffsetM;
        const nextOff = clamp(prevOff + clamp((targetOff - prevOff) * (targetOff < prevOff ? reliefInAlpha : reliefOutAlpha), -maxLongStep, maxLongStep), -0.28, 0);
        const dLongStep = Math.abs(nextOff - prevOff);
        if (dLongStep > maxLongJump) maxLongJump = dLongStep;
        st.visualDistOffsetM = nextOff;
        st.visualDistM = st.smoothBaseDistM + nextOff;
      }

      // === Stage 3B: Capped 3-Pass Inelastic Gauss-Seidel Separation (e = 0) ===
      const minLongM = PACK_TUNING.minLongM, tunedHardLat = PACK_TUNING.hardCoreLatM;
      const tunedSoftLat = Math.max(tunedHardLat + 0.08, PACK_TUNING.softBufferLatM);
      for (let i = 0; i < n; i++) {
        const st = this.activeStates[i]!;
        st.preSepLaneM = st.laneM; st.hadHardCoreContact = false; st.hadTightSoftContact = false;
        this.hadHardOverlapArr[i] = 0; this.velMatchSum[i] = 0; this.velMatchWeight[i] = 0;
      }

      let pass3Overlaps = 0;
      for (let pass = 0; pass < SEPARATION_PASSES; pass++) {
        for (let p = 0; p < n; p++) {
          const idxA = this.sortedIndices[p], a = this.activeStates[idxA]!, ribA = this.activeRibbon[idxA]!, tierA = this.riderTierArr[idxA];
          for (let q = p + 1; q < n; q++) {
            const idxB = this.sortedIndices[q], b = this.activeStates[idxB]!;
            if (a.smoothBaseDistM - b.smoothBaseDistM >= minLongM + 0.30) break;
            const dDist = a.visualDistM - b.visualDistM;
            if (dDist >= minLongM) continue;
            const ribB = this.activeRibbon[idxB]!, tierB = this.riderTierArr[idxB];
            const dU = ribB.u - ribA.u, absLat = Math.abs(dU);

            // Skip lateral pushes for aligned single-file nose-to-tail drafters (or calm followers smoothly tucking back)
            const calmBumperTuck = dDist >= 1.65 && dDist < 2.02 && absLat < 0.42 && b.targetVisualDistOffsetM < -1e-4;
            if (((dDist >= 1.92 && absLat < 0.42) || calmBumperTuck) && b.passTargetId === null && b.boxEscapeCommitSec <= 0 && b.surgeSlipTimerSec <= 0 && !b.isIntentionalMovingUp && !b.hasPlayerSurgeIntent && !b.hasBrokenOut) {
              continue;
            }

            const longFrac = clamp(dDist / minLongM, 0, 1);
            const tLong = longFrac > 0.72 ? (longFrac - 0.72) / 0.28 : 0;
            const longWeight = longFrac > 0.72 ? 1.0 - tLong * tLong * (3.0 - 2.0 * tLong) : 1.0;
            const hardCoreLat = tunedHardLat * (0.88 + 0.12 * longWeight);
            let pairSoftLat = tunedSoftLat * (0.72 + 0.28 * longWeight);
            if ((a.isFirstPersonFocus || b.isFirstPersonFocus) && dDist < 1.35) pairSoftLat = Math.max(pairSoftLat, FIRST_PERSON_MIN_LAT_M);

            if (pass === 0 && absLat < pairSoftLat + 0.18) {
              const rubW = clamp(1.0 - absLat / (pairSoftLat + 0.18), 0.15, 1.0);
              this.velMatchSum[idxA] += ribB.uVel * rubW; this.velMatchWeight[idxA] += rubW;
              this.velMatchSum[idxB] += ribA.uVel * rubW; this.velMatchWeight[idxB] += rubW;
            }
            if (absLat >= pairSoftLat) continue;

            const isHard = absLat < hardCoreLat;
            if (isHard) {
              a.hadHardCoreContact = true; b.hadHardCoreContact = true;
              this.hadHardOverlapArr[idxA] = 1; this.hadHardOverlapArr[idxB] = 1;
              a.hardCoreHoldTimerSec = 0.25; b.hardCoreHoldTimerSec = 0.25;
              if (pass === SEPARATION_PASSES - 1) pass3Overlaps++;
            } else {
              a.hadTightSoftContact = true; b.hadTightSoftContact = true;
            }

            const centerBias = 0.5 * (a.laneM + b.laneM) - 0.5 * (a.corridorCenterM + b.corridorCenterM);
            const dir = dU > 1e-4 ? 1 : dU < -1e-4 ? -1 : centerBias > 0 ? -1 : centerBias < 0 ? 1 : a.seed <= b.seed ? 1 : -1;
            const push = (pairSoftLat - absLat) * (isHard ? 0.85 : 0.45);
            const wA = (tierA === 3 && tierB < 3) ? 0.15 : (tierB === 3 && tierA < 3) ? 0.85 : dDist >= 0.25 ? 0.30 : (tierA === 1 && tierB === 0) ? 0.45 : (tierB === 1 && tierA === 0) ? 0.55 : 0.50;
            const wB = 1.0 - wA;

            const rawA = a.idealLineOffsetM + (ribA.u - dir * push * wA);
            const rawB = b.idealLineOffsetM + (ribB.u + dir * push * wB);
            let nextA = clamp(rawA, a.minLaneM, a.maxLaneM), nextB = clamp(rawB, b.minLaneM, b.maxLaneM);
            const spillA = rawA - nextA, spillB = rawB - nextB;
            if (spillA !== 0) nextB = clamp(nextB - spillA, b.minLaneM, b.maxLaneM);
            if (spillB !== 0) nextA = clamp(nextA - spillB, a.minLaneM, a.maxLaneM);
            a.laneM = nextA; b.laneM = nextB;
            ribA.u = nextA - a.idealLineOffsetM; ribB.u = nextB - b.idealLineOffsetM;

            const vRelU = (ribB.uVel - ribA.uVel) * dir;
            if (vRelU < 0) { ribA.uVel += vRelU * wA * dir; ribB.uVel -= vRelU * wB * dir; }
          }
        }
      }

      for (let i = 0; i < n; i++) {
        const st = this.activeStates[i]!, rib = this.activeRibbon[i]!;
        const rawPush = st.laneM - st.preSepLaneM;
        const maxPush = this.hadHardOverlapArr[i] === 1 ? hardSepCap : softSepCap;
        if (Math.abs(rawPush) > maxPush) st.laneM = clamp(st.preSepLaneM + clamp(rawPush, -maxPush, maxPush), st.minLaneM, st.maxLaneM);
        rib.u = st.laneM - st.idealLineOffsetM;

        if (st.draftLeaderId === null && st.passTargetId === null && this.riderTierArr[i] === 0 && !st.isPulling && st.rankFromFront > 0 && Math.abs(st.laneM - st.preSepLaneM) > 1e-4) {
          st.heldRibbonDeltaM = clamp(st.heldRibbonDeltaM + (rib.u - st.heldRibbonDeltaM) * 0.35, this.edgeSafeMinArr[i] - st.idealLineOffsetM, this.edgeSafeMaxArr[i] - st.idealLineOffsetM);
        }
        const w = this.velMatchWeight[i];
        if (w > 0) {
          const visBlend = this.riderTierArr[i] === 3 ? 0.03 : this.riderTierArr[i] === 1 ? 0.10 : VISCOUS_MATCH_BLEND;
          rib.uVel += (this.velMatchSum[i] / w - rib.uVel) * visBlend;
        }
        st.laneVelMps = st.idealLineSlopeMps + rib.uVel;
      }
      this.debugStats.pass3Overlaps = pass3Overlaps;
    }

    // === Final Render Sync, dt-Scaled Guard & Rider Writeback ===
    let maxLatJump = 0;
    for (let i = 0; i < n; i++) {
      const st = this.activeStates[i]!, rib = this.activeRibbon[i]!, rider = riders[i];
      if (!st.hasRenderedOnce) {
        st.renderLaneM = clamp(st.laneM, st.minLaneM, st.maxLaneM); st.laneM = st.renderLaneM;
        rib.u = st.renderLaneM - st.idealLineOffsetM; rib.prevU = rib.u; rib.uVel = 0; rib.prevUVel = 0; rib.uAccel = 0;
        st.laneVelMps = st.idealLineSlopeMps; st.prevLaneM = st.renderLaneM; st.prevRenderLaneM = st.renderLaneM;
        st.renderLaneVelMps = st.laneVelMps; st.prevRenderLaneVelMps = st.laneVelMps; st.latAccelMps2 = 0; st.hasRenderedOnce = true;
      } else if (!isPaused) {
        const rawDeltaU = rib.u - rib.prevU;
        const dOff = st.idealLineOffsetM - st.prevIdealLineOffsetM;
        let stepLimitU = stepCapU;
        if (Math.abs(st.localRoadCurvRadPerM) < 0.002 && Math.abs(st.idealLineSlopeMps) < 0.35) {
          if (rawDeltaU * dOff > 0) {
            const avail = Math.max(0.012, Math.min(0.065, 1.88 * dt) - Math.abs(dOff));
            if (avail < stepLimitU) stepLimitU = avail;
          }
        } else if (rawDeltaU * dOff > 0 && Math.abs(dOff) + Math.min(Math.abs(rawDeltaU), stepLimitU) > 0.075) {
          // Only trim excess same-direction pack perturbation if stacking on top of ribbon slope would teleport >0.075m in one tick
          const antiTeleportAvail = Math.max(0.012, 0.075 - Math.abs(dOff));
          if (antiTeleportAvail < stepLimitU) stepLimitU = antiTeleportAvail;
        }
        const nextRender = clamp(st.idealLineOffsetM + rib.prevU + clamp(rawDeltaU, -stepLimitU, stepLimitU), st.minLaneM, st.maxLaneM);
        rib.u = nextRender - st.idealLineOffsetM;
        if (nextRender <= st.minLaneM + 1e-6 && rib.uVel < 0) rib.uVel = 0;
        if (nextRender >= st.maxLaneM - 1e-6 && rib.uVel > 0) rib.uVel = 0;

        const absRibbonStep = Math.abs(rib.u - rib.prevU);
        if (absRibbonStep > maxLatJump) maxLatJump = absRibbonStep;
        st.renderLaneM = nextRender; st.laneM = nextRender;
        st.laneVelMps = st.idealLineSlopeMps + rib.uVel; st.renderLaneVelMps = st.laneVelMps;

        const rawLatAccel = clamp(clamp((rib.uVel - rib.prevUVel) / dt, -3.8, 3.8) + clamp((st.idealPathCurvRadPerM - st.localRoadCurvRadPerM) * st.speedMps * st.speedMps, -5.0, 5.0), -6.5, 6.5);
        st.latAccelMps2 += (rawLatAccel - st.latAccelMps2) * (1 - Math.exp(-8.0 * dt));
      }

      st.steerYawRad = clamp(Math.atan2(rib.uVel, Math.max(2.0, st.speedMps)), -0.20, 0.20);
      st.prevVisualDistMOut = st.visualDistM;
      const pl = st.placement;
      pl.laneM = st.renderLaneM; pl.visualDistM = st.visualDistM; pl.laneVelMps = st.renderLaneVelMps;
      pl.latAccelMps2 = st.latAccelMps2; pl.steerYawRad = st.steerYawRad;
      pl.idealLineOffsetM = st.idealLineOffsetNowM;
      pl.idealLineSlopeMps = st.idealLineSlopeMps; pl.idealPathCurvRadPerM = st.idealPathCurvRadPerM;
      rider.lane3dM = st.renderLaneM; rider.dist3dM = st.visualDistM; rider.laneVel3dMps = st.renderLaneVelMps;
      rider.protectTargetKey = st.protectTargetKey; rider.sprintTrainPilotAvoiding = st.trainPilotAvoiding;
    }

    this.debugStats.maxLatJumpM = maxLatJump;
    this.debugStats.maxLongJumpM = maxLongJump;
  }
}
