/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ChaingangPhase, CourseRoute, PacelineRotationState, RiderState } from '../types.ts';
import type { RaceFormationMode, RaceFormationRiderDirective } from '../pacelineCoordinator.ts';
import { BIKE_LENGTH } from '../physics.ts';
import { computeRiderHandlingMultiplier } from '../corneringPhysics.ts';
import {
  CROSSWIND_ECHELON_MIN_SKEW,
  evalSingleRiderWake3D,
  getPacelineRotationState,
  isEscortDomestiqueDsOrder,
  isLeaderEligibleForProtectWheel,
  REALISTIC_3D_MAX_GAP_M,
  REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M,
  REALISTIC_3D_WAKE_SPREAD_PER_M,
  resolveRotateOffSide,
  ROTATE_OFF_TAIL_CLEAR_BUFFER_M,
  setRiderForceCPassActive,
  triggerActiveDutyFilterCooldown,
  triggerPlayerTetherReleaseCooldown,
  WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2,
  WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS,
  WHEEL_LOCK_3D_GAP_STEAL_M,
} from '../drafting.ts';
import { getEffectivePlayerLaneSide } from '../playerLaneSide.ts';
import {
  PELOTON_POSITIONING_CONFIG,
  applySteerVelocityDeadband,
  computePositioningUrgency,
  computeRacePhaseTension,
  findDistanceToNextChokeM,
  findDistanceToNextKeyMomentM,
  findDistanceToNextSprintBannerM,
  getCornerCalmFactor,
  getPhaseBumpToleranceScale,
  getPhasePackEnvelopeRatio,
  getSpeedElongationFactor,
  getDynamicPelotonTargetColumns,
  getHighSpeedWakeParams,
  isFinalSprintInternalMoveAllowed,
  isTenseInternalMoveUpAllowed,
} from '../pelotonPositioningConfig.ts';
import {
  PACK_TUNING,
  withPackTuningOverride,
  hasPackTuningOverrides,
  type PackTuningConfig,
} from '../packTuningConfig.ts';
import { TEAM_TACTICS_CONFIG } from '../teamTacticsConfig.ts';
import { CourseSpline3D } from './courseSpline3d.ts';
import {
  createGuidanceScratch,
  type RacingLineGuidance,
} from '../../engine/racingLineSolver.ts';
import type { IPackPositioning } from './packPositioningTypes.ts';

export const ROAD_USABLE_HALF_WIDTH_M = 3.15;
export const PACK_SOFT_ENVELOPE_WIDTH_RATIO = 0.60;
export const CORNER_LOOKAHEAD_MIN_M = 30.0;
export const CORNER_LOOKAHEAD_MID_M = 40.0;
export const CORNER_LOOKAHEAD_MAX_M = 50.0;
export const ROTATE_OFF_WIDE_OFFSET_M = 2.15;
export const MIN_LONG_M = 2.00;
export const HARD_CORE_LAT_M = 0.48;
export const SOFT_BUFFER_LAT_M = 0.70;
export const MIN_LAT_M = 0.88;
export const MIN_LAT_SPRINT_M = 0.70;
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

const SEP_MAX_LAT_VEL_MPS = 0.90;
const SEP_MAX_LONG_VEL_MPS = 1.1;
const RENDER_LANE_SMOOTH_RATE = 3.2;
const RENDER_LANE_MAX_VEL_MPS = 1.15;
const RENDER_LANE_MAX_VEL_SPRINT_MPS = 1.6;
const RENDER_DIST_SMOOTH_RATE = 1.8;
const RENDER_DIST_MAX_RATE_MPS = 0.85;
const WHEEL_LOCK_MIN_SCORE_GAIN = 0.065;
const LANE_TARGET_COOLDOWN_SEC = 0.9;
const CALM_LANE_TARGET_COOLDOWN_SEC = PELOTON_POSITIONING_CONFIG.wheelDiscipline.pelotonCalmCooldownSec;
const CALM_LANE_VEL_MPS = PELOTON_POSITIONING_CONFIG.wheelDiscipline.calmLaneVelMps;
const CALM_STEER_GAIN = PELOTON_POSITIONING_CONFIG.wheelDiscipline.calmSteerGain;
const CALM_RENDER_LANE_MAX_VEL_MPS = PELOTON_POSITIONING_CONFIG.wheelDiscipline.calmRenderLaneMaxVelMps;
const CALM_LEADER_TRACK_DEADBAND_M = PELOTON_POSITIONING_CONFIG.calmStability.leaderTrackDeadbandCalmM;
const CALM_POS_DEADBAND_M = PELOTON_POSITIONING_CONFIG.calmStability.posDeadbandCalmM;
export const DRAFT_SEEK_MIN_THRESHOLD = 0.25;
export const ENABLE_REAR_CORRIDOR_YIELDING = false;
export const AUTO_MOVING_UP_SPEED_DELTA_MPS = 0.90;
export const AUTO_MOVING_UP_ACCEL_DELTA_MPS2 = 0.25;
export const AUTO_MOVING_UP_HOLD_SEC = 0.40;
const FIRST_PERSON_MIN_LAT_M = 0.84;
const MAX_DRAFT_CANDIDATES = 15;
const BOT_ERG_PACK_HALF_WIDTH_M = 1.18;
const BOT_ERG_PACK_AXIS_BIAS_M = 0.15;

// Stabilization & deterministic tie-breaking constants
const DIST_TIE_EPS_M = 0.05;
const PASS3_EARLY_EXIT_M = 0.001;
const PASS4B_HARD_MAX_LAT_VEL_MPS = 1.25;
const PASS4B_HARD_MAX_LAT_STEP_M = 0.032;
const BUMPER_ATTACK_RATE_MPS = 1.10;
const BUMPER_RELEASE_RATE_MPS = 0.55;
const BUMPER_HOLD_SEC = 0.12;
const CONTACT_HYSTERESIS_HOLD_SEC = 0.12;

// Corner apex phase lead & post-solver corner-exit wheel separation constants
export const CORNER_APEX_LEAD_BASE_SEC = 0.65;
export const CORNER_APEX_LEAD_TIGHT_ADD_SEC = 0.85;
export const CORNER_APEX_LEAD_MIN_M = 3.8;
export const CORNER_APEX_LEAD_MAX_M = 17.5;
export const CORNER_EXIT_SEP_LONG_M = 2.20;
export const CORNER_EXIT_SEP_LAT_M = 0.85;
const CORNER_EXIT_HOLD_SEC = 1.4;
const CORNER_EXIT_SEP_RATE = 18.0;
const CORNER_EXIT_SEP_MAX_VEL_MPS = 1.8;
const CORNER_EXIT_SEP_PASSES = 3;

// 2nd-order lateral kinematics, corner lane-lock, straight commit hysteresis & predictive apex slots
export const MAX_LAT_ACCEL_MPS2 = 2.2;
export const MAX_PATH_ANGLE_RAD = (7.0 * Math.PI) / 180;
export const MAX_PATH_ANGLE_TAN = Math.tan(MAX_PATH_ANGLE_RAD);
export const MIN_PATH_LAT_SPEED_MPS = 0.6;
export const MAX_PATH_LAT_SPEED_MPS = 1.8;
export const CORNER_LANE_LOCK_CURV_RAD_PER_M = 0.008;
export const STRAIGHT_COMMIT_COOLDOWN_SEC = 0.9;
export const STRAIGHT_BENEFIT_DEADBAND_M = 0.35;
export const PREDICTIVE_APEX_CURV_RAD_PER_M = 0.012;
export const PREDICTIVE_APEX_CLOSE_MIN_M = 4.5;
export const PREDICTIVE_APEX_CLOSE_MAX_M = 5.5;
export const PREDICTIVE_APEX_INSIDE_BAND_M = 0.75;
export const PREDICTIVE_APEX_OUTSIDE_OFFSET_M = 1.05;
export const HARD_ANTI_OVERLAP_LONG_M = 2.0;
export const HARD_ANTI_OVERLAP_LAT_M = 0.80;
export const HARD_ANTI_OVERLAP_MAX_STEP_M = 0.045;

/**
 * Computes the speed-scaled maximum lateral velocity from `MAX_PATH_ANGLE_RAD` (7.0°):
 * `clamp(speedMps * tan(7°), 0.6, 1.8)` m/s.
 */
export function computeSpeedScaledMaxLatSpeedMps(speedMps: number): number {
  const v = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  return clamp(v * MAX_PATH_ANGLE_TAN, MIN_PATH_LAT_SPEED_MPS, MAX_PATH_LAT_SPEED_MPS);
}

/**
 * Smooth 0..1 blend indicating when riders should funnel tightly onto one shared
 * outside -> apex -> exit racing ribbon instead of fanning out into concentric parallel arcs.
 * - Stays 0 in slow/moderate flat bends (~<= 41.8 km/h) so urban parallel-arc carving stays intact.
 * - Ramps toward 1 on fast descents (even at 38–48 km/h on -2% to -6%+ grades) and high-speed
 *   strung-out stretches (42–53+ km/h) regardless of group size.
 */
function computeSingleFileRibbonBlend(
  st: PackRiderSpatialState,
  groupSprintBlend: number
): number {
  if (
    st.isAttacking ||
    st.isSprinting ||
    st.isNeutralized ||
    st.twoWayBlend > 0.5 ||
    st.playerLaneSideDir !== 0
  ) {
    return 0;
  }
  const sprintFade = clamp(1 - groupSprintBlend, 0, 1);
  if (sprintFade <= 1e-4) return 0;
  const inOrApproachingBend =
    st.cornerSeverity > 0.02 || Math.abs(st.lookaheadCornerCurv) > 0.004;
  const speedRibbon = inOrApproachingBend ? smoothstep01((st.speedMps - 11.0) / 1.8) : 0;
  const descentRibbon =
    st.grade < -0.02
      ? smoothstep01((st.speedMps - 9.5) / 3.0) * smoothstep01((-st.grade - 0.02) / 0.04)
      : 0;
  return Math.max(speedRibbon, descentRibbon) * sprintFade;
}

/**
 * Projects an upstream rider's lateral position along the shared curved racing line back to
 * the follower's station so drafting riders trace the leader's tire track through bends instead
 * of cutting across on a chord.
 */
function computeCurvedWheelTrackLane(
  up: PackRiderSpatialState,
  follower: PackRiderSpatialState,
  maxShiftM: number = 3.2,
  edgeSafeMin: number = follower.minLaneM + 0.12,
  edgeSafeMax: number = follower.maxLaneM - 0.12
): number {
  const deltaFromLine = up.laneM - up.idealLineOffsetM;
  const stationRailLane = clamp(
    follower.idealLineOffsetM + deltaFromLine,
    edgeSafeMin,
    edgeSafeMax
  );
  const clampedShift = clamp(stationRailLane - up.laneM, -maxShiftM, maxShiftM);
  const cornerW = clamp(follower.cornerSeverity * 1.85, 0, 1);
  return clamp(up.laneM + clampedShift * cornerW, edgeSafeMin, edgeSafeMax);
}

/**
 * Smooth 0..1 blend for non-attacking climbers on sustained uphill grades (+3.0% -> +5.5%+).
 * Keeps steep climbs calm and straight-line even at peak final-km / Sterrato tension/urgency,
 * preventing lateral ping-pong swerving while leaving attacks, sprints, and hairpins responsive.
 */
function computeSteepClimbSteadyBlend(st: PackRiderSpatialState): number {
  if (
    st.isSprinting ||
    st.isAttacking ||
    st.isChasing ||
    st.isNeutralized ||
    st.playerLaneSideDir !== 0 ||
    st.effectiveRotatingOff ||
    st.sprintTrainStatus !== 'IDLE' ||
    st.isActivelyChasing
  ) {
    return 0;
  }
  return smoothstep01((st.grade - 0.03) / 0.025);
}

/**
 * Wheel release for a rider directly ahead who switches to `isMovingUp`:
 * Cruising followers always release non-protected, non-tethered riders who start moving up
 * so interior peloton riders hold their steady line instead of getting dragged laterally.
 */
function shouldReleaseMovingUpWheel(
  st: PackRiderSpatialState,
  leadSt: PackRiderSpatialState
): boolean {
  if (!leadSt.isMovingUp) return false;
  if (st.isMovingUp || st.isInActiveSprintTrain || st.isActivelyChasing) return false;
  if (leadSt.riderKey === st.protectTargetKey) return false;
  if (leadSt.riderKey === st.tetheredTeammateId) return false;
  if (st.teamKey !== '' && leadSt.teamKey === st.teamKey && leadSt.isHoldingLeaderNose) {
    return false;
  }
  return true;
}

export interface PackPositioningDebugStats3D {
  pass3Overlaps: number;
  pass4bCorrections: number;
  pass4bCapHits: number;
  maxLatJumpM: number;
  maxLongJumpM: number;
}

const ARCHETYPE_CODE_PACELINE = 0;
const ARCHETYPE_CODE_PELOTON = 1;
const ARCHETYPE_CODE_EASY_BUNCH = 2;

export type PackFormationArchetype3D = 'paceline' | 'peloton' | 'easy-bunch';

export interface PackRiderPlacement3D {
  laneM: number;
  visualDistM: number;
  laneVelMps: number;
  latAccelMps2: number;
  steerYawRad: number;
  idealLineOffsetM?: number;
  idealLineSlopeMps?: number;
  idealPathCurvRadPerM?: number;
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
  latAccelMps2: number;
  steerYawRad: number;

  hasRenderedOnce: boolean;
  isFirstPersonFocus: boolean;
  renderLaneM: number;
  prevRenderLaneM: number;
  prePass4bLaneM: number;
  renderLaneVelMps: number;
  prevRenderLaneVelMps: number;
  sepLatBiasM: number;
  smoothPredYieldM: number;
  renderDistOffsetM: number;
  renderDistReliefM: number;
  targetDistReliefM: number;
  laneTargetCooldownSec: number;
  preSepLaneM: number;
  preSepDistOffsetM: number;
  hadHardCoreContact: boolean;
  hadTightSoftContact: boolean;
  isYieldingCorridor: boolean;
  isYieldedWheelSurfer: boolean;

  smoothBaseDistM: number;
  visualDistOffsetM: number;
  visualDistM: number;
  bumperTargetDeltaM: number;
  bumperHoldTimerSec: number;
  hardCoreHoldTimerSec: number;
  sepPushHoldTimerSec: number;
  prevVisualDistMOut: number;

  passTargetId: string | null;
  passSide: -1 | 0 | 1;
  draftLeaderId: string | null;
  draftLeaderOffsetM: number;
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
  prevProtectTargetKey: string | null;
  isProtectedLeaderGlued: boolean;
  hasTrailingProtectedLeader: boolean;
  pilotedByRiderId: string | null;
  pilotedLeaderId: string | null;
  isPilotedLeader: boolean;
  isPilotingLeader: boolean;
  isBonked: boolean;
  hasFinished: boolean;
  careerProtectedLeaderId: string | null;
  activeDomestiqueDsOrderId: string | null;
  careerFreeRoleUnlocked: boolean;
  isTetherLaneChangeActive: boolean;
  escortLeaderIdx: number;
  escortLeaderKey: string | null;
  escortSeekActive: boolean;
  leftTurnFactor: number;

  isGroupRide: boolean;
  isBotErgRacePack: boolean;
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
  playerJustCenteredTimerSec: number;
  playerAutoWheelId: string | null;
  playerLockedWheelSmoothLaneM: number;
  isPlayerAutoSeekingDraft: boolean;
  committedOutsideMoveUp: boolean;
  botErgPassCloseSec: number;
  forceWakeSearch: boolean;
  sprintTrainStatus: 'IDLE' | 'FORMING_TRAIN' | 'IN_TRAIN' | 'PEELING_OFF' | 'LAUNCHING' | 'WHEEL_SURFING';
  sprintTrainTeam: string | null;
  sprintTrainPhase: 'ALIGNING' | 'PULLING' | null;
  isInActiveSprintTrain: boolean;
  sprintTrainLaneNormX: number;
  sprintTrainPeelSide: -1 | 0 | 1;
  sprintTrainFilterSide: -1 | 0 | 1;
  sprintTrainSlotIndex: number;
  sprintTrainAnchorId: string | null;
  hasTrailingTrainTeammate: boolean;
  trainPilotCommitSide: -1 | 0 | 1;
  trainPilotCommitTimerSec: number;
  trainPilotAvoiding: boolean;
  chaseStatus: 'IDLE' | 'FILTERING' | 'PACELINE_PULLING' | 'PACELINE_DRAFTING' | 'PEELING_OFF' | 'SPENT';
  isInActiveChasePaceline: boolean;
  isActivelyChasing: boolean;
  chaseLaneNormX: number;
  chasePeelSide: -1 | 0 | 1;
  chaseFilterSide: -1 | 0 | 1;
  chaseSlotIndex: number;
  hasTrailingChasePacelineMate: boolean;
  isPlayer: boolean;
  isLeaderRole: boolean;
  isDomestiqueRole: boolean;
  windSlotEaseBackActive: boolean;
  wheelClearEaseActive: boolean;
  wheelClearEaseOffsetM: number;
  wheelClearHoldTimerSec: number;
  isActiveDutyDomestique: boolean;
  isHoldingLeaderNose: boolean;
  activeDutyFilterActive: boolean;
  activeDutyFilterSide: -1 | 0 | 1;
  activeDutyFilterStaggerIdx: number;
  activeDutyOpposedSec: number;
  activeDutyBestRelDistM: number;
  surgeSlipSide: -1 | 0 | 1;
  surgeSlipTimerSec: number;
  surgeSlipBlockerId: string | null;
  isBoxedIn: boolean;
  isBlockedPowerGoverned: boolean;
  isHumanAutoPassiveDraft: boolean;
  hasPlayerSurgeIntent: boolean;
  boxEscapeSide: -1 | 0 | 1;
  boxEscapeCommitSec: number;
  boxEscapeIntentSec: number;
  boxEscapeCooldownSec: number;
  tetheredTeammateId: string | null;
  tetherReleasedMateId: string | null;
  hasTrailingTetheredPlayer: boolean;
  rotateOffTargetRiderId: string | null;
  rotState: PacelineRotationState;
  hasExplicitRotState: boolean;
  pacelineCol: 0 | 1;
  isChaingang: boolean;
  chaingangPhase: ChaingangPhase | null;
  chaingangLaneTargetM: number;
  escortLaneTargetM: number | null;
  raceFormationMode: RaceFormationMode | null;
  raceFormationBucket: 'working' | 'tail_pocket' | 'detached' | null;
  raceFormationPhase: RaceFormationRiderDirective['phase'] | null;
  raceFormationLaneOffsetM: number | null;
  raceFormationFollowRiderId: string | null;
  isManualHold: boolean;

  archetype: PackFormationArchetype3D;
  groupIndex: number;
  groupSize: number;
  rankFromFront: number;
  rankFrac: number;
  racePhaseTension: number;
  positioningUrgency: number;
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
  prevIdealLineOffsetM: number;
  idealLineSlopeMps: number;
  idealPathCurvRadPerM: number;
  peakEffectivePathCurvRadPerM: number;
  peakRibbonDeviationM: number;
  idealLineOffsetNowM: number;
  reasonTag: string;
  heldRibbonDeltaM: number;
  hasHeldRibbonDelta: boolean;
  cornerSeverity: number;
  cornerExitHoldSec: number;
  isCornerExiting: boolean;
  cornerCompression: number;
  isSCurveLinked: boolean;
  racingLineBlendLambda: number;
  descendSkill: number;
  lookaheadCornerCurv: number;
  localRoadCurvRadPerM: number;
  nearRoadCurvRadPerM: number;
  upcomingCornerCurvRadPerM: number;
  cornerLaneLocked: boolean;
  cornerPassGateHoldSec: number;
  ownedByRiderKey: string | null;
  targetFiles: number;
  midApexFileFreeze: boolean;
  zipperMergeEaseMps: number;
  aheadMinUsableHalfWidthM: number;
  edgePinchYieldMps: number;
  edgePinchHoldSec: number;
  straightTargetCommitDir: -1 | 0 | 1;
  straightTargetCommitCooldownSec: number;
  forceCPassDirCommitCooldownSec: number;
  predictiveApexBiasM: number;
  isIntentionalMovingUp: boolean;
  isMovingUp: boolean;
  autoMovingUpSurgeTimerSec: number;
  forceCPassCloseSec: number;
  isDraftRole: boolean;
  prevSurgeSlipTimerSec: number;
  isPushingThroughTraffic: boolean;
  isDraftingOrCruising: boolean;
  isHoldingDraftLine: boolean;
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

function isRaceFormationLaneControlled(st: PackRiderSpatialState): boolean {
  if (st.isGroupRide || st.isChaingang || st.isBotErgRacePack || st.escortLaneTargetM !== null) {
    return false;
  }
  if (
    st.raceFormationMode !== 'RACE_PACELINE' &&
    st.raceFormationMode !== 'RACE_CHAINGANG'
  ) {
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
 * Checkpoint 3A exemption helper: riders executing intentional urgent/commanded lateral maneuvers
 * bypass passive predictive yield and viscous shoulder-rub velocity damping so Phase 1.6 move-ups,
 * boxed-in sprint escapes, manual steering, and team commands remain crisp.
 */
function isInelasticContactExempt(st: PackRiderSpatialState): boolean {
  return (
    st.isMovingUp ||
    st.surgeSlipTimerSec > 0 ||
    (st.isPlayer && (st.playerLaneSideDir !== 0 || st.boxEscapeCommitSec > 0 || (st.isBoxedIn && st.hasPlayerSurgeIntent))) ||
    st.isSprinting ||
    st.isAttacking ||
    st.isChasing ||
    st.isActivelyChasing ||
    st.isPushingThroughTraffic ||
    st.effectiveRotatingOff ||
    st.sprintTrainStatus !== 'IDLE' ||
    st.isInActiveSprintTrain ||
    st.isPilotedLeader ||
    st.isProtectedLeaderGlued ||
    st.activeDutyFilterActive ||
    st.isYieldingCorridor ||
    st.passTargetId !== null ||
    st.chaseStatus !== 'IDLE' ||
    st.tetheredTeammateId !== null ||
    st.protectTargetKey !== null ||
    st.isManualHold
  );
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
export class PackPositioning3D implements IPackPositioning {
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
  private groupRaceTension = new Float64Array(256);
  private groupPositioningUrgency = new Float64Array(256);
  private groupEnvRatio = new Float64Array(256);
  private groupFlatSprintBlend = new Float64Array(256);
  private groupRemainingM = new Float64Array(256);
  private groupIsChokeZone = new Uint8Array(256);
  private groupIsBotErgPack = new Uint8Array(256);
  private groupBodyCenterLane = new Float64Array(256);
  private groupBodyCenterDelta = new Float64Array(256);
  private groupBodyCount = new Int32Array(256);
  private groupTargetFiles = new Float64Array(256);
  private groupEffortFiles = new Float64Array(256);
  private groupMidApexFreeze = new Uint8Array(256);
  private hasProtectedLeaderPocket = false;

  // Zero-GC scratch return for magnetic slot-finder
  private readonly magneticSlotResult = { found: false, laneM: 0, clearanceM: 0 };

  // Zero-GC hoisted buffers for Dynamic Snake Train slot-0 full-road pilot scanning
  private readonly trainPilotCandLanes = new Float64Array(13);
  private readonly trainTeamHumanSteerBias = new Map<string, -1 | 0 | 1>();
  private readonly trainTeamAnchorState = new Map<string, PackRiderSpatialState>();
  private readonly wheelSurfOwner = new Map<string, PackRiderSpatialState>();
  private readonly wheelSurfOwnerScore = new Map<string, number>();
  private wheelClaimOwnerIdx = new Int32Array(256);
  private wheelClaimOwnerScore = new Float64Array(256);
  private liveWheelOwnerIdx = new Int32Array(256);

  // Zero-GC candidate evaluation scratch buffers
  private readonly candidateLanes = new Float64Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateLeaderIds: (string | null)[] = new Array(MAX_DRAFT_CANDIDATES).fill(null);
  private readonly candidateTopWakeKeys: (string | null)[] = new Array(MAX_DRAFT_CANDIDATES).fill(null);
  private readonly candidateTopWakeIndices = new Int32Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateLeaderIndices = new Int32Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateIsWorkingAhead = new Uint8Array(MAX_DRAFT_CANDIDATES);
  private readonly candidateIsMidpoint = new Uint8Array(MAX_DRAFT_CANDIDATES);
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

  // Checkpoint 3A: Zero-GC scratch buffers for predictive lateral yield & viscous shoulder-rub matching
  private predYieldShiftM = new Float64Array(256);
  private predYieldActive = new Uint8Array(256);
  private shoulderVelMatchSum = new Float64Array(256);
  private shoulderVelMatchWeight = new Float64Array(256);
  private shoulderRenderVelMatchSum = new Float64Array(256);
  private shoulderRenderVelMatchWeight = new Float64Array(256);
  private pass4bJacobiDelta = new Float64Array(256);
  private pass4bJacobiCount = new Int32Array(256);
  private pass4bJacobiSevere = new Uint8Array(256);

  private clockSec = 0;
  private lastDtSec = 1 / 60;
  private frameCounter = 0;
  private readonly debugStats: PackPositioningDebugStats3D = {
    pass3Overlaps: 0,
    pass4bCorrections: 0,
    pass4bCapHits: 0,
    maxLatJumpM: 0,
    maxLongJumpM: 0,
  };

  /** Single reusable scratch output for zero-allocation per-rider racing-line queries. */
  private readonly racingGuidanceScratch: RacingLineGuidance = createGuidanceScratch();

  private tuningOverride: Partial<PackTuningConfig> | null = null;

  constructor(tuningOverride?: Partial<PackTuningConfig> | null) {
    this.setTuningOverride(tuningOverride);
  }

  public setTuningOverride(override?: Partial<PackTuningConfig> | null): void {
    this.tuningOverride = hasPackTuningOverrides(override) ? { ...override! } : null;
  }

  public getTuningOverride(): Readonly<Partial<PackTuningConfig>> | null {
    return this.tuningOverride;
  }

  public getDebugStats(): Readonly<PackPositioningDebugStats3D> {
    return this.debugStats;
  }

  public reset(): void {
    this.stateMap.clear();
    this.trainTeamHumanSteerBias.clear();
    this.trainTeamAnchorState.clear();
    this.wheelSurfOwner.clear();
    this.wheelSurfOwnerScore.clear();
    for (let i = 0; i < this.activeCount; i++) {
      this.activeStates[i] = null;
    }
    this.activeCount = 0;
    this.groupCount = 0;
    this.groupTargetFiles.fill(0);
    this.groupEffortFiles.fill(0);
    this.groupMidApexFreeze.fill(0);
    this.clockSec = 0;
    this.frameCounter = 0;
    this.debugStats.pass3Overlaps = 0;
    this.debugStats.pass4bCorrections = 0;
    this.debugStats.pass4bCapHits = 0;
    this.debugStats.maxLatJumpM = 0;
    this.debugStats.maxLongJumpM = 0;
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
    crosswindSkew: number = 0,
    route?: CourseRoute | null
  ): void {
    if (this.tuningOverride) {
      withPackTuningOverride(this.tuningOverride, () => {
        this.updateInner(
          riders,
          spline,
          dtSeconds,
          courseLengthM,
          isNeutralized,
          bannerDistsM,
          firstPersonRiderId,
          syncedDistancesM,
          sampleUsableHalfWidthM,
          crosswindSkew,
          route
        );
      });
      return;
    }
    this.updateInner(
      riders,
      spline,
      dtSeconds,
      courseLengthM,
      isNeutralized,
      bannerDistsM,
      firstPersonRiderId,
      syncedDistancesM,
      sampleUsableHalfWidthM,
      crosswindSkew,
      route
    );
  }

  private updateInner(
    riders: readonly RiderState[],
    spline: CourseSpline3D,
    dtSeconds: number,
    courseLengthM: number,
    isNeutralized?: boolean,
    bannerDistsM?: readonly number[],
    firstPersonRiderId?: string | null,
    syncedDistancesM?: Float64Array | null,
    sampleUsableHalfWidthM?: ((distM: number) => number) | null,
    crosswindSkew: number = 0,
    route?: CourseRoute | null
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
        const st = this.getOrInitState(
          riderKey,
          rawDistM,
          typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0
        );
        st.lastSeenFrame = this.frameCounter;
        st.activeIdx = i;
        st.rawDistM = rawDistM;
        this.activeStates[i] = st;

        if (Math.abs(rawDistM - st.smoothBaseDistM) > TELEPORT_SNAP_THRESHOLD_M) {
          st.visualDistOffsetM = 0;
          st.renderDistOffsetM = 0;
          st.renderDistReliefM = 0;
          st.targetDistReliefM = 0;
          st.laneVelMps = 0;
          st.latAccelMps2 = 0;
          st.renderLaneVelMps = 0;
          st.prevRenderLaneVelMps = 0;
          st.sepLatBiasM = 0;
          st.smoothPredYieldM = 0;
          st.predictiveApexBiasM = 0;
          st.steerYawRad = 0;
        }
        st.smoothBaseDistM = rawDistM;
        st.visualDistM = rawDistM + st.visualDistOffsetM;
        const renderVisualDistM = rawDistM + st.renderDistOffsetM + st.renderDistReliefM;
        st.placement.laneM = st.renderLaneM;
        st.placement.visualDistM = renderVisualDistM;
        st.placement.laneVelMps = st.renderLaneVelMps;
        st.placement.latAccelMps2 = st.latAccelMps2;
        st.placement.steerYawRad = st.steerYawRad;
        st.placement.idealLineOffsetM = st.idealLineOffsetNowM;
        st.placement.idealLineSlopeMps = st.idealLineSlopeMps;
        st.placement.idealPathCurvRadPerM = st.idealPathCurvRadPerM;
        rider.lane3dM = st.renderLaneM;
        rider.dist3dM = renderVisualDistM;
      }
      return;
    }

    this.clockSec += dt;
    this.lastDtSec = dt;
    this.frameCounter++;

    const totalDistM =
      Number.isFinite(courseLengthM) && courseLengthM > 0
        ? courseLengthM
        : spline.totalDistanceM;
    const neutralEndM = Math.min(2500, totalDistM * 0.05);
    const slotAlpha = 1 - Math.exp(-SLOT_BREATHE_SMOOTH_RATE * dt);
    const bannerCount = bannerDistsM ? bannerDistsM.length : 0;

    let hasAnyActiveTrainRider = false;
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
      const st = this.getOrInitState(
        riderKey,
        rawDistM,
        typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0
      );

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
        st.renderDistReliefM = 0;
        st.targetDistReliefM = 0;
        st.laneVelMps = 0;
        st.latAccelMps2 = 0;
        st.renderLaneVelMps = 0;
        st.prevRenderLaneVelMps = 0;
        st.sepLatBiasM = 0;
        st.smoothPredYieldM = 0;
        st.predictiveApexBiasM = 0;
        st.straightTargetCommitDir = 0;
        st.straightTargetCommitCooldownSec = 0;
        st.forceCPassDirCommitCooldownSec = 0;
        st.steerYawRad = 0;
        st.hasRenderedOnce = false;
        st.passTargetId = null;
        st.passSide = 0;
        st.draftLeaderId = null;
        st.draftLeaderOffsetM = 0;
        st.draftStickTimerSec = 0;
        st.laneTargetCooldownSec = 0;
        st.dropBackSide = 0;
        st.pacelineCol = 0;
        st.wasPullingRecentlySec = 0;
        st.autoMovingUpSurgeTimerSec = 0;
        st.forceWakeSearch = false;
        st.wheelClearEaseActive = false;
        st.wheelClearEaseOffsetM = 0;
        st.wheelClearHoldTimerSec = 0;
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
      st.isBlockedPowerGoverned = rider.isBlockedPowerGoverned === true;
      st.isPushingThroughTraffic = (rider.trafficPushTaxWatts ?? 0) > 0;
      st.teamKey = rider.team || '';
      st.isTeamLeader =
        rider.teamRole === 'leader' ||
        rider.teamRole === 'secondary-leader' ||
        rider.teamRole === 'third-leader';
      st.followTargetId = rider.followTargetId || null;
      st.isGroupRide = rider.raceMode === 'group-ride' && !rider.botErgRacePackMode;
      st.isBotErgRacePack = rider.botErgRacePackMode === true;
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
          !st.isBotErgRacePack &&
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
      st.sprintTrainTeam =
        rider.sprintTrainTeam ?? (st.sprintTrainStatus !== 'IDLE' ? rider.team ?? null : null);
      st.sprintTrainPhase = rider.sprintTrainPhase ?? null;
      st.isInActiveSprintTrain = Boolean(
        st.sprintTrainTeam &&
          (st.sprintTrainStatus === 'FORMING_TRAIN' ||
            st.sprintTrainStatus === 'IN_TRAIN' ||
            st.sprintTrainStatus === 'LAUNCHING')
      );
      if (st.isInActiveSprintTrain) {
        hasAnyActiveTrainRider = true;
      }
      st.sprintTrainLaneNormX = rider.sprintTrainLaneNormX ?? 0;
      st.sprintTrainPeelSide = rider.sprintTrainPeelSide ?? 0;
      st.sprintTrainFilterSide = rider.sprintTrainFilterSide ?? 0;
      st.sprintTrainSlotIndex = rider.sprintTrainSlotIndex ?? -1;
      st.sprintTrainAnchorId = rider.sprintTrainAnchorId ?? null;
      st.hasTrailingTrainTeammate = false;
      st.trainPilotAvoiding = false;
      if (st.trainPilotCommitTimerSec > 0) {
        st.trainPilotCommitTimerSec = Math.max(0, st.trainPilotCommitTimerSec - dt);
        if (st.trainPilotCommitTimerSec <= 0) {
          st.trainPilotCommitSide = 0;
        }
      }
      if (!st.isInActiveSprintTrain || st.sprintTrainSlotIndex !== 0) {
        st.trainPilotCommitSide = 0;
        st.trainPilotCommitTimerSec = 0;
      }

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

      st.isPlayer = rider.isPlayer === true;
      st.isLeaderRole =
        rider.teamRole === 'leader' ||
        rider.teamRole === 'secondary-leader' ||
        rider.teamRole === 'third-leader';
      st.isDomestiqueRole = rider.teamRole === 'domestique';
      st.isActiveDutyDomestique = rider.isActiveDutyDomestique === true;
      st.isHoldingLeaderNose = rider.isHoldingLeaderNose === true;
      st.activeDutyFilterActive = rider.activeDutyFilterActive === true;
      st.activeDutyFilterSide = rider.activeDutyFilterSide ?? 0;
      st.activeDutyFilterStaggerIdx = rider.activeDutyFilterStaggerIdx ?? 0;
      st.isDraftRole =
        rider.targetRole === 'draft' ||
        rider.targetRole === 'super-tuck' ||
        rider.targetRole === 'recover';
      if (
        !st.isDraftRole ||
        st.isAttacking ||
        st.isSprinting ||
        st.isChasing ||
        st.isMovingUp ||
        st.isHoldingLeaderNose ||
        st.cornerSeverity > 0.15
      ) {
        st.windSlotEaseBackActive = false;
      }
      st.surgeSlipSide = rider.surgeSlipSide ?? 0;
      const nextSurgeSlipTimer = rider.surgeSlipTimerSec ?? 0;
      if (st.prevSurgeSlipTimerSec > 0 && nextSurgeSlipTimer <= 0 && st.draftLeaderId !== null) {
        const prevLead = this.stateMap.get(st.draftLeaderId);
        if (!prevLead || Math.abs(prevLead.laneM - st.laneM) > 1.25) {
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
          st.draftStickTimerSec = 0;
          st.forceWakeSearch = true;
        }
      }
      st.prevSurgeSlipTimerSec = nextSurgeSlipTimer;
      st.surgeSlipTimerSec = nextSurgeSlipTimer;
      st.surgeSlipBlockerId = rider.surgeSlipBlockerId ?? null;
      if (st.edgePinchHoldSec > 0) {
        st.edgePinchHoldSec = Math.max(0, st.edgePinchHoldSec - dt);
        if (st.edgePinchHoldSec <= 0) st.edgePinchYieldMps = 0;
      } else {
        st.edgePinchYieldMps = 0;
      }
      st.isBoxedIn = rider.isBoxedIn === true;
      const isHumanAutoPassiveDraft = Boolean(
        st.isPlayer &&
          !rider.isTrainerControlled &&
          rider.controlMode === 'tactical' &&
          !st.isAttacking &&
          !st.isSprinting &&
          !st.isChasing &&
          !st.isIntentionalMovingUp &&
          !st.isActivelyChasing &&
          !st.isInActiveSprintTrain &&
          st.sprintTrainStatus !== 'WHEEL_SURFING' &&
          !st.isActiveDutyDomestique &&
          rider.targetRole !== 'attack' &&
          rider.targetRole !== 'bridge' &&
          rider.targetRole !== 'follow-attack' &&
          rider.targetRole !== 'pull' &&
          (rider.attackCommitTimer ?? 0) <= 0 &&
          (rider.sprintElapsedSeconds ?? 0) <= 0 &&
          (rider.chaseCommitTimer ?? 0) <= 0 &&
          rider.pacelinePhase !== 'pulling' &&
          (rider.sprintTrainMicroSurgeTimer ?? 0) <= 0 &&
          getEffectivePlayerLaneSide(rider) === null
      );
      st.isHumanAutoPassiveDraft = isHumanAutoPassiveDraft;
      const blockedCfg = PELOTON_POSITIONING_CONFIG.blocked;
      const boxSurplusMinW = rider.isTrainerControlled
        ? Math.min(18, blockedCfg.surgeSlipMinSurplusTrainerW)
        : Math.min(24, blockedCfg.surgeSlipMinSurplusManualW);
      st.hasPlayerSurgeIntent = Boolean(
        st.isPlayer &&
          !isHumanAutoPassiveDraft &&
          !rider.hasFinished &&
          (rider.isMovingUp ||
            st.isPushingThroughTraffic ||
            (st.isBoxedIn && desiredPower >= power + boxSurplusMinW) ||
            (rider.surgeSlipSurplusSec ?? 0) > 0.04)
      );
      if (st.isBlockedPowerGoverned) {
        const hasGovernedPushIntent =
          (st.isPlayer && !isHumanAutoPassiveDraft) ||
          !st.isDraftRole ||
          st.isIntentionalMovingUp ||
          st.isActiveDutyDomestique ||
          st.isAttacking ||
          st.isChasing ||
          st.isSprinting ||
          st.isInActiveSprintTrain;
        if (
          (hasGovernedPushIntent && desiredPower >= power + 35) ||
          desiredPower >= power + 80
        ) {
          st.isPushingThroughTraffic = true;
        }
      }
      if (st.boxEscapeCooldownSec > 0) {
        st.boxEscapeCooldownSec = Math.max(0, st.boxEscapeCooldownSec - dt);
      }
      if (st.isPlayer && st.isBoxedIn && st.hasPlayerSurgeIntent && !isHumanAutoPassiveDraft) {
        st.boxEscapeIntentSec = Math.min(2.0, st.boxEscapeIntentSec + dt);
      } else {
        st.boxEscapeIntentSec = Math.max(0, st.boxEscapeIntentSec - dt * 2.0);
      }
      if (st.boxEscapeCommitSec > 0) {
        const prevBoxCommit = st.boxEscapeCommitSec;
        st.boxEscapeCommitSec = Math.max(0, st.boxEscapeCommitSec - dt);
        if (prevBoxCommit > 0 && st.boxEscapeCommitSec <= 0) {
          st.boxEscapeCooldownSec = blockedCfg.boxEscapeCooldownSec;
        }
      }
      if (isHumanAutoPassiveDraft || (!st.isBoxedIn && st.surgeSlipTimerSec <= 0)) {
        if (st.boxEscapeSide !== 0 && st.boxEscapeCommitSec > 0 && !isHumanAutoPassiveDraft) {
          st.boxEscapeCooldownSec = blockedCfg.boxEscapeCooldownSec;
        }
        st.boxEscapeSide = 0;
        st.boxEscapeCommitSec = 0;
      }
      st.tetheredTeammateId = rider.tetheredTeammateId ?? null;
      st.hasTrailingTetheredPlayer = false;
      st.isYieldingCorridor = false;
      st.isYieldedWheelSurfer = false;
      st.isChaingang =
        rider.raceMode === 'group-ride' &&
        !rider.botErgRacePackMode &&
        rider.chaingangPhase !== undefined;
      st.chaingangPhase = rider.chaingangPhase ?? null;
      st.chaingangLaneTargetM =
        typeof rider.chaingangLaneTargetM === 'number' && Number.isFinite(rider.chaingangLaneTargetM)
          ? rider.chaingangLaneTargetM
          : 0;
      st.escortLaneTargetM =
        !st.isBotErgRacePack &&
        typeof rider.escortLaneTargetM === 'number' &&
        Number.isFinite(rider.escortLaneTargetM)
          ? rider.escortLaneTargetM
          : null;
      st.raceFormationMode = rider.raceFormationMode ?? null;
      st.raceFormationBucket = rider.raceFormationBucket ?? null;
      st.raceFormationPhase = rider.raceFormationPhase ?? null;
      st.raceFormationLaneOffsetM =
        typeof rider.raceFormationLaneOffsetM === 'number' &&
        Number.isFinite(rider.raceFormationLaneOffsetM)
          ? rider.raceFormationLaneOffsetM
          : null;
      st.raceFormationFollowRiderId = rider.raceFormationFollowRiderId ?? null;
      st.isManualHold = Boolean(
        (!st.isPlayer && ((rider.manualOrderTimer ?? 0) > 0 || rider.controlMode === 'manual')) ||
          st.isHoldingLeaderNose
      );

      const isSprintTrainPeeling = st.sprintTrainStatus === 'PEELING_OFF';
      const isChasePeeling = st.chaseStatus === 'PEELING_OFF';
      st.isRotatingOff =
        !st.isChaingang &&
        !st.isBotErgRacePack &&
        (isSprintTrainPeeling ||
          isChasePeeling ||
          (!st.isSprinting &&
            !st.isAttacking &&
            !st.isChasing &&
            st.rotState !== 'WORKING_LINE'));
      st.rotateOffTargetRiderId =
        isSprintTrainPeeling || isChasePeeling ? null : (rider.rotateOffTargetRiderId ?? null);
      st.preferredRotateOffSide =
        isSprintTrainPeeling && st.sprintTrainPeelSide !== 0
          ? st.sprintTrainPeelSide
          : isChasePeeling && st.chasePeelSide !== 0
          ? st.chasePeelSide
          : (rider.rotateOffSide ?? 0);

      // In ai.ts, queued paceline followers carry `targetRole: 'pull'` with `pacelinePhase: 'following'`.
      // Strictly mark only the active front puller (never a 2nd+ wheel follower) as exposed wind-facing,
      // except in Bot ERG mode where the 2 designated front road captains both carry `targetRole: 'pull'`.
      const isFollowingInPaceline = rider.pacelinePhase === 'following';
      st.isPulling =
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isRotatingOff &&
        ((st.isBotErgRacePack && !st.isPlayer && rider.targetRole === 'pull') ||
          rider.pacelinePhase === 'pulling' ||
          (!isFollowingInPaceline &&
            (rider.groupPosition ?? 1) <= 1 &&
            rider.targetRole === 'pull') ||
          (!st.isBotErgRacePack &&
            !isFollowingInPaceline &&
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
        if (st.prevPlayerLaneSideDir !== 0 && nextSideDir === 0) {
          st.playerJustCenteredTimerSec =
            PELOTON_POSITIONING_CONFIG.magneticSlot.centerTuckAssistSec;
        } else if (nextSideDir !== 0) {
          st.playerJustCenteredTimerSec = 0;
          st.playerAutoWheelId = null;
          st.isPlayerAutoSeekingDraft = false;
        }
        st.laneTargetCooldownSec = 0;
        st.draftStickTimerSec = 0;
        st.passTargetId = null;
        st.passSide = 0;
        st.forceWakeSearch = true;
        st.prevPlayerLaneSideDir = nextSideDir;
      } else if (st.playerJustCenteredTimerSec > 0) {
        st.playerJustCenteredTimerSec = Math.max(0, st.playerJustCenteredTimerSec - dt);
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
      st.prevProtectTargetKey = st.protectTargetKey;
      st.protectTargetIdx = -1;
      st.protectTargetKey = null;
      st.isProtectedLeaderGlued = false;
      st.hasTrailingProtectedLeader = false;
      st.pilotedByRiderId = rider.pilotedByRiderId ?? null;
      st.pilotedLeaderId = rider.pilotedLeaderId ?? null;
      st.isPilotedLeader = false;
      st.isPilotingLeader = false;
      st.isBonked = rider.isBonked === true;
      st.hasFinished = rider.hasFinished === true;
      st.careerProtectedLeaderId = rider.careerProtectedLeaderId ?? null;
      st.activeDomestiqueDsOrderId = rider.activeDomestiqueDsOrderId ?? null;
      st.careerFreeRoleUnlocked = rider.careerFreeRoleUnlocked === true;
      st.isTetherLaneChangeActive = false;
      st.escortLeaderIdx = -1;
      st.escortLeaderKey = null;
      st.escortSeekActive = false;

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
      const maxRoadUsableCap =
        PACK_TUNING.roadWidthScale > 1.001
          ? Math.max(ROAD_USABLE_HALF_WIDTH_M, ROAD_USABLE_HALF_WIDTH_M * PACK_TUNING.roadWidthScale)
          : ROAD_USABLE_HALF_WIDTH_M;
      let usableHalfW = maxRoadUsableCap;
      if (sampleUsableHalfWidthM) {
        const wNow = sampleUsableHalfWidthM(st.smoothBaseDistM);
        const wMid = sampleUsableHalfWidthM(st.smoothBaseDistM + 18.0);
        const wFar = sampleUsableHalfWidthM(st.smoothBaseDistM + 35.0);
        const wMin = Math.min(wNow, wMid, wFar);
        if (Number.isFinite(wMin)) {
          usableHalfW = clamp(wMin, 1.15, maxRoadUsableCap);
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

      // Force A: World Engine v1 Two-Line Racing Guidance (dShort climb <-> dFast descent)
      // Combines speed-scaled approach lookahead with apex-preserving phase lead so riders
      // swing wide well before high-speed/angular turns, commit cleanly to the inside apex
      // without far lookahead aborting turn-in early, and unwind smoothly on exit.
      const speedLookScale = clamp(speedMps / 12.0, 1.0, 1.85);
      const roadCurvBack = spline.sampleRoadCurvature(st.smoothBaseDistM - 10.0);
      const roadCurvNow = spline.sampleRoadCurvature(st.smoothBaseDistM);
      const roadCurvNear = spline.sampleRoadCurvature(st.smoothBaseDistM + 12.0);
      const roadCurvMid = spline.sampleRoadCurvature(st.smoothBaseDistM + 26.0);
      const roadCurvMidFar =
        speedLookScale > 1.05
          ? spline.sampleRoadCurvature(st.smoothBaseDistM + 26.0 * speedLookScale)
          : roadCurvMid;
      const roadCurvApproach = spline.sampleRoadCurvature(st.smoothBaseDistM + 38.0 * speedLookScale);
      const roadCurvFarApproach = spline.sampleRoadCurvature(
        st.smoothBaseDistM + 68.0 * speedLookScale
      );
      const farSharpApproachCurv =
        !st.isNeutralized && Math.abs(roadCurvFarApproach) >= 0.012
          ? Math.abs(roadCurvFarApproach) * 0.72
          : 0;
      const localBendCurv = Math.max(
        Math.abs(roadCurvNow),
        Math.abs(roadCurvNear),
        Math.abs(roadCurvMid) * 0.9
      );
      const tightHairpinLeadBoost = smoothstep01((localBendCurv - 0.020) / 0.045);
      const kinematicLeadSec =
        PACK_TUNING.cornerApexLeadBaseSec + tightHairpinLeadBoost * CORNER_APEX_LEAD_TIGHT_ADD_SEC;
      const kinematicLeadM = clamp(
        speedMps * kinematicLeadSec,
        CORNER_APEX_LEAD_MIN_M,
        CORNER_APEX_LEAD_MAX_M
      );
      st.grade = Number.isFinite(rider.currentGradient)
        ? rider.currentGradient
        : spline.sampleGrade(st.smoothBaseDistM + 12.0);

      if (st.descendSkill <= 0) {
        st.descendSkill = computeRiderHandlingMultiplier(rider);
      }

      const hasTwoLineGuidance =
        typeof spline.sampleRacingLineGuidance === 'function' &&
        typeof spline.sampleBlendedRacingOffset === 'function';

      let idealOffPhased: number;
      let idealOffNow = 0;
      let guidanceCompression = 0;
      let idealPathCurvNow = 0;
      let idealPathCurvNear = 0;
      let idealPathCurvFar = 0;
      let idealPathCurvApproach = 0;
      let idealPathCurvFarApproach = 0;
      if (hasTwoLineGuidance) {
        const guidance = spline.sampleRacingLineGuidance(
          st.smoothBaseDistM,
          speedMps,
          st.descendSkill,
          this.racingGuidanceScratch
        );
        guidanceCompression = guidance.cornerCompression;
        st.cornerCompression = guidance.cornerCompression;
        st.isSCurveLinked = guidance.isSCurveLinked;
        st.racingLineBlendLambda = guidance.blendLambda;

        idealPathCurvNow = spline.sampleBlendedRacingCurvature(
          st.smoothBaseDistM,
          guidance.blendLambda
        );
        idealPathCurvNear = spline.sampleBlendedRacingCurvature(
          st.smoothBaseDistM + 16.0,
          guidance.blendLambda
        );
        idealPathCurvFar = spline.sampleBlendedRacingCurvature(
          st.smoothBaseDistM + 32.0,
          guidance.blendLambda
        );
        idealPathCurvApproach = spline.sampleBlendedRacingCurvature(
          st.smoothBaseDistM + 52.0,
          guidance.blendLambda
        );
        idealPathCurvFarApproach = spline.sampleBlendedRacingCurvature(
          st.smoothBaseDistM + 72.0,
          guidance.blendLambda
        );
        const peakPathCurv = Math.max(
          Math.abs(idealPathCurvNow),
          Math.abs(idealPathCurvNear) * 0.94,
          Math.abs(idealPathCurvFar) * 0.90,
          Math.abs(idealPathCurvApproach) * 0.85,
          Math.abs(idealPathCurvFarApproach) * 0.78
        );
        const straightRibbonBlend = !st.isNeutralized
          ? 1 - smoothstep01((peakPathCurv - 0.0006) / 0.0012)
          : 0;

        // Phase-accurate racing-line tracking + analytical lateral slope for zero-lag feedforward:
        const phaseLeadM = clamp(
          speedMps * PACK_TUNING.cornerApexLeadBaseSec * 0.72,
          2.5,
          9.5
        );
        const offNow = spline.sampleBlendedRacingOffset(
          st.smoothBaseDistM,
          guidance.blendLambda
        );
        const offNear = spline.sampleBlendedRacingOffset(
          st.smoothBaseDistM + Math.min(2.2, phaseLeadM * 0.40),
          guidance.blendLambda
        );
        const offPhase = spline.sampleBlendedRacingOffset(
          st.smoothBaseDistM + phaseLeadM,
          guidance.blendLambda
        );
        const slopeHalfStepM = straightRibbonBlend > 0.5 ? 1.5 : 3.0;
        const offPrevS = spline.sampleBlendedRacingOffset(
          st.smoothBaseDistM - slopeHalfStepM,
          guidance.blendLambda
        );
        const offNextS = spline.sampleBlendedRacingOffset(
          st.smoothBaseDistM + slopeHalfStepM,
          guidance.blendLambda
        );
        st.idealLineSlopeMps = clamp(
          ((offNextS - offPrevS) / (2 * slopeHalfStepM)) * speedMps,
          -3.6,
          3.6
        );

        let stationBlendedOff = offNear * 0.28 + offPhase * 0.72;
        let farTarget = guidance.targetOffset;
        const dominantCurv =
          Math.abs(roadCurvNear) > Math.abs(roadCurvNow) ? roadCurvNear : roadCurvNow;
        const turnSign =
          Math.abs(dominantCurv) > 0.014 ? (dominantCurv > 0 ? 1 : -1) : 0;

        if (turnSign !== 0 && !guidance.isSCurveLinked) {
          const nearInside = offNear * turnSign;
          const phaseInside = offPhase * turnSign;
          const sharpNow = Math.abs(roadCurvNow) >= 0.032 || Math.abs(roadCurvNear) >= 0.038;
          const offPeak = sharpNow
            ? spline.sampleBlendedRacingOffset(
                st.smoothBaseDistM + Math.min(10.5, phaseLeadM * 1.35),
                guidance.blendLambda
              )
            : offPhase;
          const peakInside = offPeak * turnSign;
          const absRoadBackC = Math.abs(roadCurvBack);
          const absRoadNowC = Math.abs(roadCurvNow);
          const absRoadNearC = Math.abs(roadCurvNear);
          const pastPeakUnwinding =
            absRoadNearC <= absRoadNowC + 0.0008 &&
            ((absRoadBackC >= 0.006 && absRoadNowC <= absRoadBackC * 0.98) ||
              (absRoadNowC >= 0.006 && absRoadNearC < absRoadNowC * 0.92) ||
              phaseInside < nearInside - 0.04);
          if (pastPeakUnwinding) {
            // Immediately release inward apex attraction past peak |κ| so exit arc carries rider outward
            stationBlendedOff = offNear * 0.14 + offPhase * 0.86;
          } else if (sharpNow && Math.max(nearInside, phaseInside, peakInside) > 0.25) {
            if (peakInside >= phaseInside && peakInside >= nearInside) {
              stationBlendedOff = offPeak * 0.75 + offPhase * 0.25;
            } else if (nearInside > phaseInside) {
              stationBlendedOff = offNear * 0.7 + offPhase * 0.3;
            }
            if (farTarget * turnSign < stationBlendedOff * turnSign) {
              farTarget = stationBlendedOff;
            }
          }
        }

        const tightVertexAtten = 1 - 0.55 * smoothstep01((Math.abs(roadCurvNow) - 0.045) / 0.04);
        const steerBlendW = (guidance.isSCurveLinked ? 0.16 : 0.12) * tightVertexAtten;
        const curvedIdealOff =
          stationBlendedOff * (1 - steerBlendW) + farTarget * steerBlendW;
        // Keep both current-station telemetry (`idealLineOffsetNowM`) and racing-line target
        // (`idealOffPhased`) anchored to `offNow` so target/render never jump 1-2.5m away from
        // `dFast(s)` on real bends (e.g. Byron Bay Lap 2).
        void curvedIdealOff;
        idealOffNow = offNow;
        idealOffPhased = offNow;
      } else {
        st.cornerCompression = 0;
        st.isSCurveLinked = false;
        st.racingLineBlendLambda = 1;
        idealPathCurvNow = spline.sampleIdealCurvature(st.smoothBaseDistM);
        idealPathCurvNear = spline.sampleIdealCurvature(st.smoothBaseDistM + 16.0);
        idealPathCurvFar = spline.sampleIdealCurvature(st.smoothBaseDistM + 32.0);
        idealPathCurvApproach = spline.sampleIdealCurvature(st.smoothBaseDistM + 52.0);
        idealPathCurvFarApproach = spline.sampleIdealCurvature(st.smoothBaseDistM + 72.0);
        idealOffNow = spline.sampleIdealLateralOffset(st.smoothBaseDistM);
        idealOffPhased = idealOffNow;
        const offPrevS = spline.sampleIdealLateralOffset(st.smoothBaseDistM - 3.0);
        const offNextS = spline.sampleIdealLateralOffset(st.smoothBaseDistM + 3.0);
        st.idealLineSlopeMps = clamp(((offNextS - offPrevS) / 6.0) * speedMps, -3.6, 3.6);
      }
      st.idealPathCurvRadPerM = idealPathCurvNow;

      const corridorRatio = corridorHalfSpanM / Math.max(0.5, usableHalfW);
      st.idealLineOffsetNowM = clamp(
        corridorCenterM + idealOffNow * corridorRatio,
        minLaneM,
        maxLaneM
      );
      const clampedIdealLine = clamp(
        corridorCenterM + idealOffPhased * corridorRatio,
        minLaneM + 0.12,
        maxLaneM - 0.12
      );
      const speedFactor = clamp((speedMps - 3.0) / 11.0, 0.25, 1.0);
      const peakBendCurv = Math.max(
        Math.abs(roadCurvBack) * 0.65,
        Math.abs(roadCurvNow),
        Math.abs(roadCurvNear),
        Math.abs(roadCurvMid) * 0.92,
        Math.abs(roadCurvMidFar) * 0.85,
        Math.abs(roadCurvApproach) * 0.78,
        farSharpApproachCurv
      );
      const peakEffectivePathCurv = Math.max(
        Math.abs(idealPathCurvNow),
        Math.abs(idealPathCurvNear) * 0.94,
        Math.abs(idealPathCurvFar) * 0.90,
        Math.abs(idealPathCurvApproach) * 0.85,
        Math.abs(idealPathCurvFarApproach) * 0.78
      );
      st.peakEffectivePathCurvRadPerM = peakEffectivePathCurv;
      let peakRibbonDev = Math.abs(clampedIdealLine - corridorCenterM);
      if (peakEffectivePathCurv < 0.0025 && st.twoWayBlend <= 0.5) {
        const dNow = st.smoothBaseDistM;
        const devM24 = Math.abs(corridorCenterM + spline.sampleIdealLateralOffset(dNow - 24.0) * corridorRatio - corridorCenterM);
        const devM12 = Math.abs(corridorCenterM + spline.sampleIdealLateralOffset(dNow - 12.0) * corridorRatio - corridorCenterM);
        const devP12 = Math.abs(corridorCenterM + spline.sampleIdealLateralOffset(dNow + 12.0) * corridorRatio - corridorCenterM);
        const devP24 = Math.abs(corridorCenterM + spline.sampleIdealLateralOffset(dNow + 24.0) * corridorRatio - corridorCenterM);
        const devP36 = Math.abs(corridorCenterM + spline.sampleIdealLateralOffset(dNow + 36.0) * corridorRatio - corridorCenterM);
        if (devM24 > peakRibbonDev) peakRibbonDev = devM24;
        if (devM12 > peakRibbonDev) peakRibbonDev = devM12;
        if (devP12 > peakRibbonDev) peakRibbonDev = devP12;
        if (devP24 > peakRibbonDev) peakRibbonDev = devP24;
        if (devP36 > peakRibbonDev) peakRibbonDev = devP36;
      }
      st.peakRibbonDeviationM = peakRibbonDev;
      // Real bends (|κ_path| >= 0.0018 anywhere across lookahead) keep 1.0 full corner severity;
      // straight-lined wiggly corridors (|κ_path| < 0.0006) suppress artificial single-file compression.
      const realBendMask = hasTwoLineGuidance
        ? smoothstep01((peakEffectivePathCurv - 0.0006) / 0.0012)
        : 1;
      const geomBendFactor = smoothstep01((peakBendCurv - 0.0055) / 0.0165) * realBendMask;
      const lineSwingDistM = Math.abs(clampedIdealLine - corridorCenterM);
      const lineSwingSlopeMps = Math.abs(st.idealLineSlopeMps);
      const lineSwingFactor =
        hasTwoLineGuidance && !st.isNeutralized
          ? Math.max(
              smoothstep01((lineSwingDistM - 0.16) / 0.55),
              smoothstep01((lineSwingSlopeMps - 0.18) / 0.70) * 0.85
            ) * realBendMask
          : 0;
      // Smooth S-curve activation across wide anticipation window (zero abrupt 0->1 snap at sharp angles)
      const baseCornerSeverity = Math.max(
        geomBendFactor * speedFactor,
        lineSwingFactor * 0.68 * speedFactor
      );
      const targetCornerSeverity =
        baseCornerSeverity > 0
          ? Math.max(baseCornerSeverity, guidanceCompression * speedFactor * 0.85 * realBendMask)
          : 0;
      if (!st.hasRenderedOnce) {
        st.cornerSeverity = targetCornerSeverity;
      } else {
        const sevRate = targetCornerSeverity > st.cornerSeverity ? 4.2 : 2.1;
        const sevAlpha = 1 - Math.exp(-sevRate * dt);
        st.cornerSeverity += (targetCornerSeverity - st.cornerSeverity) * sevAlpha;
      }
      const cornerSeverity = st.cornerSeverity;
      const absCurvBack = Math.abs(roadCurvBack);
      const absCurvNow = Math.abs(roadCurvNow);
      const absCurvNear = Math.abs(roadCurvNear);
      const isPastApexNow =
        (absCurvNow >= 0.008 || absCurvBack >= 0.010) &&
        absCurvNear <= absCurvNow + 0.0005 &&
        ((absCurvNow >= 0.008 && absCurvNear < absCurvNow * 0.86) ||
          (absCurvBack >= 0.010 && absCurvNow < absCurvBack * 0.88 && absCurvNear <= absCurvNow * 0.96));
      if (absCurvNow >= 0.008 || absCurvBack >= 0.010) {
        st.cornerExitHoldSec = CORNER_EXIT_HOLD_SEC;
      } else if (st.cornerExitHoldSec > 0) {
        st.cornerExitHoldSec = Math.max(0, st.cornerExitHoldSec - dt);
      }
      st.isCornerExiting =
        isPastApexNow ||
        (absCurvBack >= 0.008 && absCurvNow < absCurvBack * 0.88) ||
        (absCurvNow >= 0.008 && absCurvNear < absCurvNow * 0.80) ||
        (st.cornerExitHoldSec > 0 && absCurvNow < 0.010 && absCurvNear < 0.010);
      const curv30 = spline.sampleRoadCurvature(st.smoothBaseDistM + CORNER_LOOKAHEAD_MIN_M);
      const curv40 = spline.sampleRoadCurvature(st.smoothBaseDistM + PACK_TUNING.cornerLookaheadMidM);
      const curv50 = spline.sampleRoadCurvature(st.smoothBaseDistM + CORNER_LOOKAHEAD_MAX_M);
      let lookaheadCornerCurv = curv30;
      if (Math.abs(curv40) > Math.abs(lookaheadCornerCurv)) lookaheadCornerCurv = curv40;
      if (Math.abs(curv50) > Math.abs(lookaheadCornerCurv)) lookaheadCornerCurv = curv50;

      st.prevIdealLineOffsetM = st.hasRenderedOnce ? st.idealLineOffsetM : clampedIdealLine;
      st.idealLineOffsetM = clampedIdealLine;
      st.lookaheadCornerCurv = lookaheadCornerCurv;
      st.localRoadCurvRadPerM = roadCurvNow;
      st.nearRoadCurvRadPerM = roadCurvNear;
      let upcomingCurv = roadCurvNow;
      if (Math.abs(roadCurvNear) > Math.abs(upcomingCurv)) upcomingCurv = roadCurvNear;
      if (Math.abs(roadCurvMid) > Math.abs(upcomingCurv)) upcomingCurv = roadCurvMid;
      if (Math.abs(curv30) > Math.abs(upcomingCurv)) upcomingCurv = curv30;
      st.upcomingCornerCurvRadPerM = upcomingCurv;
      const clearApexExitNow =
        isPastApexNow &&
        Math.abs(roadCurvMid) <= absCurvNow * 0.90 + 0.002 &&
        Math.abs(curv30) <= absCurvNow * 0.90 + 0.004;
      st.cornerLaneLocked =
        realBendMask > 0.25 &&
        !clearApexExitNow &&
        (Math.abs(roadCurvNow) > CORNER_LANE_LOCK_CURV_RAD_PER_M ||
          Math.abs(roadCurvNear) > CORNER_LANE_LOCK_CURV_RAD_PER_M ||
          Math.abs(roadCurvMid) > CORNER_LANE_LOCK_CURV_RAD_PER_M);
      const inBrakingOrApex =
        realBendMask > 0.25 &&
        !st.isNeutralized &&
        !clearApexExitNow &&
        ((cornerSeverity >= 0.30 && peakBendCurv >= 0.0055) ||
          Math.abs(roadCurvNow) >= 0.014 ||
          Math.abs(upcomingCurv) >= 0.018);
      if (inBrakingOrApex) {
        st.cornerPassGateHoldSec = 0.75;
      } else if (clearApexExitNow) {
        st.cornerPassGateHoldSec = 0;
      } else if (st.cornerPassGateHoldSec > 0) {
        st.cornerPassGateHoldSec = Math.max(0, st.cornerPassGateHoldSec - dt);
      }
      if (
        st.cornerPassGateHoldSec > 0 &&
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isNeutralized &&
        st.playerLaneSideDir === 0
      ) {
        st.isMovingUp = false;
      }
      st.straightTargetCommitCooldownSec = Math.max(0, st.straightTargetCommitCooldownSec - dt);
      st.forceCPassDirCommitCooldownSec = Math.max(0, st.forceCPassDirCommitCooldownSec - dt);
      const minLeftCurv = Math.min(
        roadCurvBack * 0.65,
        roadCurvNow,
        roadCurvNear,
        roadCurvMid,
        roadCurvApproach * 0.85,
        lookaheadCornerCurv
      );
      st.leftTurnFactor =
        realBendMask > 0.25 && minLeftCurv < -0.0025
          ? smoothstep01((-minLeftCurv - 0.0025) / 0.0085) * realBendMask
          : 0;
      // Always-on world-space reference ribbon: never decay back toward a wiggly centerline on low |κ|;
      // on true straightaways clampedIdealLine === corridorCenterM identically.
      st.apexLineM = st.isNeutralized
        ? clamp(
            corridorCenterM + (clampedIdealLine - corridorCenterM) * 0.12,
            minLaneM + 0.12,
            maxLaneM - 0.12
          )
        : clampedIdealLine;
      st.prevLaneM = st.laneM;
    }

    // Mark active sprint train, chase paceline, and tethered-player teammate riders whose rear wheel is claimed
    // so passive peloton riders don't steer into intermediate gaps inside the train, paceline, or player-teammate pocket.
    let hasActiveSprintTrainRider = false;
    let hasActiveChaseCoalitionRider = false;
    let hasActiveDutyFilteringRider = false;
    let hasTetheredPlayer = false;
    let hasWheelSurfer = false;
    const tetherCfg = PELOTON_POSITIONING_CONFIG.teammateTether;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      if (st.isInActiveSprintTrain) {
        hasActiveSprintTrainRider = true;
      }
      if (st.sprintTrainStatus === 'WHEEL_SURFING' && !st.effectiveRotatingOff) {
        hasActiveSprintTrainRider = true;
        hasWheelSurfer = true;
      }
      if (st.isActivelyChasing) {
        hasActiveChaseCoalitionRider = true;
      }
      if (st.activeDutyFilterActive && !st.effectiveRotatingOff) {
        hasActiveDutyFilteringRider = true;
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
      if (
        st.isPlayer &&
        st.tetheredTeammateId !== null &&
        st.playerLaneSideDir === 0 &&
        !st.effectiveRotatingOff
      ) {
        hasTetheredPlayer = true;
        const mateSt = this.stateMap.get(st.tetheredTeammateId);
        if (
          mateSt &&
          mateSt.lastSeenFrame === this.frameCounter &&
          !mateSt.effectiveRotatingOff
        ) {
          const dsMate = mateSt.smoothBaseDistM - st.smoothBaseDistM;
          const dLatMate = Math.abs(mateSt.laneM - st.laneM);
          if (
            dsMate >= -0.4 &&
            dsMate <= tetherCfg.noCutInMaxGapM &&
            dLatMate <= tetherCfg.noCutInMaxLatM
          ) {
            mateSt.hasTrailingTetheredPlayer = true;
          }
        }
      }
    }

    // O(N) per-frame 1-to-1 wheel-ownership tree: for each active rider being drafted, assign
    // a single primary rear-wheel owner with longitudinal lead priority and ownership hysteresis
    // (+2.2 margin ≈ 0.22 m) so abreast riders never ping-pong ownership across adjacent ticks.
    if (PACK_TUNING.wheelClaimContentionPenalty > 0.001) {
      for (let i = 0; i < count; i++) {
        this.wheelClaimOwnerIdx[i] = -1;
        this.wheelClaimOwnerScore[i] = -Infinity;
      }
      for (let i = 0; i < count; i++) {
        const st = this.activeStates[i]!;
        if (st.effectiveRotatingOff || st.isAttacking || st.isSprinting) continue;
        const claimedKey = st.wheelLockLeaderId ?? st.draftLeaderId;
        if (!claimedKey) continue;
        const leadSt = this.stateMap.get(claimedKey);
        if (!leadSt || leadSt.lastSeenFrame !== this.frameCounter) continue;
        const leadIdx = leadSt.activeIdx;
        if (leadIdx < 0 || leadIdx >= count || leadIdx === i) continue;
        const ds = leadSt.visualDistM - st.visualDistM;
        if (ds < 0.5 || ds > 9.5) continue;
        const dLat = Math.abs(leadSt.laneM - st.laneM);
        if (dLat > 0.68) continue;
        const hysteresisBonus = leadSt.ownedByRiderKey === st.riderKey ? 2.4 : 0;
        const claimScore =
          st.visualDistM * 3.0 - dLat * 8.0 + hysteresisBonus - st.seed * 0.001;
        if (claimScore > this.wheelClaimOwnerScore[leadIdx]) {
          this.wheelClaimOwnerScore[leadIdx] = claimScore;
          this.wheelClaimOwnerIdx[leadIdx] = i;
        }
      }
      for (let i = 0; i < count; i++) {
        const leadSt = this.activeStates[i]!;
        const ownerIdx = this.wheelClaimOwnerIdx[i];
        leadSt.ownedByRiderKey =
          ownerIdx >= 0 ? (this.activeStates[ownerIdx]?.riderKey ?? null) : null;
      }
    }

    // Resolve dual WHEEL_SURFING contention on the same target wheel: grant ownership strictly to
    // the surfer cleanly behind/closest to the wheel so rival surfers yield instead of deadlocking.
    if (hasWheelSurfer) {
      this.wheelSurfOwner.clear();
      this.wheelSurfOwnerScore.clear();
      for (let i = 0; i < count; i++) {
        const st = this.activeStates[i]!;
        if (st.sprintTrainStatus !== 'WHEEL_SURFING' || st.effectiveRotatingOff) continue;
        if (!st.followTargetId) {
          st.isYieldedWheelSurfer = true;
          continue;
        }
        const targetSt = this.stateMap.get(st.followTargetId);
        if (
          !targetSt ||
          targetSt.lastSeenFrame !== this.frameCounter ||
          targetSt.effectiveRotatingOff
        ) {
          continue;
        }
        const rawGap = targetSt.smoothBaseDistM - st.smoothBaseDistM - BIKE_LENGTH;
        const dLat = Math.abs(st.laneM - targetSt.laneM);
        const inPocketPenalty = rawGap >= -0.05 && rawGap <= 2.6 ? 0 : 2.2;
        const lockedBonus =
          st.isWheelLocked && st.wheelLockLeaderId === st.followTargetId ? -0.75 : 0;
        const paceBonus = st.speedMps >= targetSt.speedMps - 0.35 ? -0.45 : 0;
        const score =
          inPocketPenalty + Math.abs(rawGap - 0.5) * 0.65 + dLat * 1.15 + lockedBonus + paceBonus;
        const prevScore = this.wheelSurfOwnerScore.get(st.followTargetId);
        if (prevScore === undefined || score < prevScore) {
          this.wheelSurfOwner.set(st.followTargetId, st);
          this.wheelSurfOwnerScore.set(st.followTargetId, score);
        }
      }
      for (let i = 0; i < count; i++) {
        const st = this.activeStates[i]!;
        if (st.sprintTrainStatus !== 'WHEEL_SURFING' || st.effectiveRotatingOff) continue;
        if (!st.followTargetId) {
          st.isYieldedWheelSurfer = true;
          continue;
        }
        const owner = this.wheelSurfOwner.get(st.followTargetId);
        if (owner && owner !== st) {
          st.isYieldedWheelSurfer = true;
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

    this.hasProtectedLeaderPocket = false;
    let hasActivePushOrTrainRider = false;
    for (let g = 0; g < gCount; g++) {
      const start = this.groupStartRank[g];
      const end = this.groupEndRank[g];
      const size = end - start;

      let sumSpeed = 0;
      let sumAccel = 0;
      let sumGrade = 0;
      let anyGroupRide = false;
      let anyBotErgPack = false;
      let anySprintOrTrain = false;
      let neutralizedCount = 0;
      let frontNonRotIdx = -1;
      const groupFrontDistM = this.activeStates[this.sortedIndices[end - 1]]!.smoothBaseDistM;
      let sumBodyLane = 0;
      let sumBodyDelta = 0;
      let bodyCount = 0;

      for (let r = end - 1; r >= start; r--) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        sumSpeed += st.speedMps;
        sumAccel += st.accelMps2;
        sumGrade += st.grade;
        if (st.isGroupRide) anyGroupRide = true;
        if (st.isBotErgRacePack) anyBotErgPack = true;
        if (st.isSprinting || st.isInActiveSprintTrain) anySprintOrTrain = true;
        if (st.isNeutralized) neutralizedCount++;
        if (
          st.isInActiveSprintTrain ||
          st.isActivelyChasing ||
          st.activeDutyFilterActive ||
          st.surgeSlipTimerSec > 0 ||
          st.isPushingThroughTraffic ||
          (st.isPlayer && st.isBoxedIn && st.hasPlayerSurgeIntent) ||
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
          const behindFrontM = groupFrontDistM - st.smoothBaseDistM;
          if (
            behindFrontM >= 0.4 &&
            behindFrontM <= 24.0 &&
            !st.isPulling &&
            !st.isMovingUp &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            !st.activeDutyFilterActive &&
            !st.isNeutralized &&
            st.playerLaneSideDir === 0
          ) {
            sumBodyLane += st.laneM;
            sumBodyDelta += st.laneM - st.idealLineOffsetM;
            bodyCount++;
          }
        }
      }
      if (frontNonRotIdx === -1) {
        frontNonRotIdx = this.sortedIndices[end - 1];
      }

      const avgSpeed = sumSpeed / size;
      const avgAccel = sumAccel / size;
      const avgGrade = sumGrade / size;
      const isNeutralizedGroup = !anyGroupRide && !anyBotErgPack && neutralizedCount * 2 >= size;

      const frontSt = this.activeStates[frontNonRotIdx]!;
      let archCode = ARCHETYPE_CODE_PELOTON;
      if (anyBotErgPack && frontSt.twoWayBlend <= 0.5) {
        // Bot ERG Z2 group rides use the unified peloton draft-seeking model inside a compact corridor.
        archCode = ARCHETYPE_CODE_PELOTON;
      } else if (frontSt.twoWayBlend > 0.5 && size <= 16) {
        archCode = ARCHETYPE_CODE_PACELINE;
      } else if (isNeutralizedGroup) {
        archCode = ARCHETYPE_CODE_EASY_BUNCH;
      } else if (anyGroupRide) {
        archCode = ARCHETYPE_CODE_PACELINE;
      } else if (avgSpeed < 5.5 && avgGrade < 0.02 && size >= 4) {
        archCode = ARCHETYPE_CODE_EASY_BUNCH;
      }
      // All normal racing & Pack Lab groups stay in one unified model (no mid-corner
      // paceline <-> peloton flip at 12.8 m/s or size=12). Width and single/double-file
      // compression scale continuously with speed, curvature, and bendCompressionStrength.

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
      this.groupIsBotErgPack[g] = anyBotErgPack ? 1 : 0;
      this.groupAvgSpeed[g] = avgSpeed;
      this.groupAvgGrade[g] = avgGrade;
      this.groupColumnLane[g] = colLane;
      this.groupDropSide[g] = dropSide;
      this.groupCol2Side[g] = col2Side;
      this.groupFrontPullerIdx[g] = frontNonRotIdx;
      this.groupFrontPullerSpeed[g] = frontSt.speedMps;
      this.groupBodyCount[g] = bodyCount;
      this.groupBodyCenterLane[g] =
        bodyCount > 0 ? sumBodyLane / bodyCount : frontSt.corridorCenterM;
      this.groupBodyCenterDelta[g] =
        bodyCount > 0 ? sumBodyDelta / bodyCount : 0;

      // Phase-scaled race tension: calm early/mid-race -> strung-out choke points / high speed / final 5km
      const phaseCfg = PELOTON_POSITIONING_CONFIG.phaseScaling;
      const distToChokeM = findDistanceToNextChokeM(route, frontSt.smoothBaseDistM, bannerDistsM);
      const groupTension = computeRacePhaseTension({
        distanceM: frontSt.smoothBaseDistM,
        courseLengthM: totalDistM,
        avgSpeedMps: avgSpeed,
        isNeutralized: isNeutralizedGroup,
        distanceToChokeM: distToChokeM,
        currentGradient: avgGrade,
      });
      this.groupRaceTension[g] = groupTension;
      const distToKeyMomentM = findDistanceToNextKeyMomentM(
        route,
        frontSt.smoothBaseDistM,
        bannerDistsM,
        phaseCfg.positioningLookaheadM
      );
      const groupPositioningUrgency = computePositioningUrgency({
        distanceM: frontSt.smoothBaseDistM,
        courseLengthM: totalDistM,
        isNeutralized: isNeutralizedGroup,
        distanceToKeyMomentM: distToKeyMomentM,
        currentGradient: avgGrade,
      });
      this.groupPositioningUrgency[g] = groupPositioningUrgency;

      // Keep chokeEnvelopeRatio strictly for actual climbs, cobbles/sterrato, narrow roads,
      // and technical corners (plus immediate ~350m entrance approaches), never prematurely
      // crushing wide 2-lane pre-climb approach roads into a narrow box 1+ km out.
      let hasTerrainChoke =
        avgGrade >= 0.035 ||
        frontSt.grade >= 0.035 ||
        frontSt.usableHalfWidthM < 2.2 ||
        frontSt.twoWayBlend > 0.5;
      if (!hasTerrainChoke && route && route.sectors) {
        const sectors = route.sectors;
        const dNow = frontSt.smoothBaseDistM;
        const lookaheadM = phaseCfg.approachChokeLookaheadM;
        for (let si = 0; si < sectors.length; si++) {
          const s = sectors[si];
          const isClimbOrCobbleChoke =
            s.roadType === 'cobbles' ||
            s.roadType === 'sterrato' ||
            s.roadType === 'ribinou' ||
            s.avgGradient >= 0.035 ||
            s.maxGradient >= 0.055 ||
            (s.category !== undefined && s.category !== 'feedzone' && s.category !== 'sprint');
          if (!isClimbOrCobbleChoke) continue;
          const startM = s.startKm * 1000;
          const endM = s.endKm * 1000;
          if ((dNow >= startM && dNow <= endM) || (startM > dNow && startM - dNow < lookaheadM)) {
            hasTerrainChoke = true;
            break;
          }
        }
      }
      const hasCornerChoke =
        frontSt.cornerSeverity > 0.15 || Math.abs(frontSt.lookaheadCornerCurv) > 0.008;
      const isChokeZone = hasTerrainChoke || hasCornerChoke;

      const remainingM =
        Number.isFinite(totalDistM) && totalDistM > 0
          ? Math.max(0, totalDistM - frontSt.smoothBaseDistM)
          : Infinity;
      const inFinalSprintFanOut =
        !isNeutralizedGroup &&
        Number.isFinite(totalDistM) &&
        totalDistM > 0 &&
        remainingM < phaseCfg.sprintFanOutFinalKmDistanceM;
      const distToSprintBannerM = findDistanceToNextSprintBannerM(route, frontSt.smoothBaseDistM);
      const approachingIntermediateSprint =
        !isNeutralizedGroup &&
        distToSprintBannerM < phaseCfg.intermediateSprintFanOutLookaheadM;

      let flatSprintBlend = 0;
      if ((inFinalSprintFanOut || approachingIntermediateSprint) && !isChokeZone) {
        let finalSprintRampBlend = 0;
        if (inFinalSprintFanOut && avgGrade >= -0.025) {
          // Keep peloton anchored with an open move-up corridor until the final 2–3 km,
          // then fan out smoothly from 3.0 km -> 1.5 km to go.
          const finalRamp = clamp(
            (phaseCfg.sprintFanOutFinalKmDistanceM - remainingM) /
              Math.max(1, phaseCfg.sprintFanOutFinalKmDistanceM - phaseCfg.sprintFanOutFullKmDistanceM),
            0,
            1
          );
          finalSprintRampBlend = smoothstep01(finalRamp);
        }
        let intSprintBlend = 0;
        if (approachingIntermediateSprint) {
          // Smoothly fan out across the road approaching intermediate sprint banners (~1.5 km -> 0.5 km)
          const bannerRamp = clamp(
            (phaseCfg.intermediateSprintFanOutLookaheadM - distToSprintBannerM) /
              Math.max(1, phaseCfg.intermediateSprintFanOutLookaheadM - 500),
            0,
            1
          );
          intSprintBlend = smoothstep01(bannerRamp);
        }
        const sprintOrTrainT = anySprintOrTrain ? 1 : 0;
        flatSprintBlend = Math.max(finalSprintRampBlend, intSprintBlend, sprintOrTrainT);
      }

      const normalDynEnvRatio = getPhasePackEnvelopeRatio(groupTension, false);
      const sprintDynEnvRatio = getPhasePackEnvelopeRatio(
        Math.max(groupTension, flatSprintBlend),
        true
      );
      const dynEnvRatio =
        normalDynEnvRatio + (sprintDynEnvRatio - normalDynEnvRatio) * flatSprintBlend;
      this.groupEnvRatio[g] = dynEnvRatio;
      this.groupFlatSprintBlend[g] = flatSprintBlend;
      this.groupRemainingM[g] = remainingM;
      this.groupIsChokeZone[g] = isChokeZone ? 1 : 0;

      const arch = archetypeFromCode(archCode);
      const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
      const backSt = this.activeStates[this.sortedIndices[start]]!;
      const groupLongSpanM = Math.max(4.0, frontSt.smoothBaseDistM - backSt.smoothBaseDistM);
      const ridersPerRow = size / Math.max(1.0, groupLongSpanM / 2.35);
      // On wide tarmac roads at brisk (non-full-gas < 50 km/h) peloton speeds, enforce a
      // density-safe belly half-width floor so 5–6 abreast bunches never get crushed into a
      // 2.0 m collision box while still reserving a clean ~2.6–3.0 m open left move-up lane.
      const densitySafeHalfW =
        archCode === ARCHETYPE_CODE_PELOTON &&
        size >= 24 &&
        groupTension >= 0.30 &&
        !isNeutralizedGroup &&
        !anyBotErgPack &&
        !isChokeZone &&
        frontSt.usableHalfWidthM >= 2.6 &&
        frontSt.twoWayBlend <= 0.5 &&
        avgSpeed < 13.9 &&
        ridersPerRow > 2.2
          ? Math.min(
              clamp(ridersPerRow * 0.30, 1.15, 1.62),
              Math.max(1.15, frontSt.usableHalfWidthM - 1.40)
            )
          : 0;
      const isTightPeloton =
        flatSprintBlend < 0.25 &&
        densitySafeHalfW <= 0 &&
        (isChokeZone || avgGrade > 0.05 || avgSpeed > 12.8 || groupTension >= 0.75);
      const phaseBellyW = Math.max(ROAD_USABLE_HALF_WIDTH_M * dynEnvRatio, densitySafeHalfW);
      const baseBellyW = isTightPeloton ? Math.min(1.38, phaseBellyW) : phaseBellyW;
      const effectiveNoseTension = Math.max(groupTension, isChokeZone ? 1 : 0);
      const baseNoseW =
        archCode === ARCHETYPE_CODE_EASY_BUNCH || isNeutralizedGroup
          ? 1.2
          : isTightPeloton
          ? 0.45
          : 0.45 + (1 - effectiveNoseTension) * 0.75;
      const baseTailW = isTightPeloton ? 0.55 : 0.85;

      // Dynamic speed-driven ribbon narrowing for mid-race high-speed pelotons (40→52+ km/h).
      // Smoothly yields to full-road fan-out (`flatSprintBlend -> 1`) inside final 3km / sprint trains,
      // and respects densitySafeHalfW so dense 45–47 km/h approaches don't crush riders.
      const ribbonBlend =
        archCode === ARCHETYPE_CODE_PELOTON && !isNeutralizedGroup && !anyBotErgPack
          ? getSpeedElongationFactor(avgSpeed, avgGrade) * (1 - flatSprintBlend)
          : 0;
      const sprintNoseW = Math.min(baseNoseW + (1.2 - baseNoseW) * flatSprintBlend, baseBellyW);
      const sprintTailW = baseTailW + (phaseBellyW * 0.82 - baseTailW) * flatSprintBlend;

      const rawBellyW =
        baseBellyW + (Math.min(baseBellyW, elongCfg.ribbonBellyHalfWidthM) - baseBellyW) * ribbonBlend;
      const bellyW = Math.max(rawBellyW, densitySafeHalfW);
      const noseW = Math.min(
        sprintNoseW + (Math.min(sprintNoseW, elongCfg.ribbonNoseHalfWidthM) - sprintNoseW) * ribbonBlend,
        bellyW
      );
      const tailW = Math.min(
        sprintTailW + (Math.min(sprintTailW, elongCfg.ribbonTailHalfWidthM) - sprintTailW) * ribbonBlend,
        bellyW
      );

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
        st.racePhaseTension = groupTension;
        st.positioningUrgency = groupPositioningUrgency;
        st.targetVisualDistOffsetM = 0;
        st.workingAheadIdx = -1;

        let envW = 0.45;
        if (archCode === ARCHETYPE_CODE_EASY_BUNCH) {
          envW = st.corridorHalfSpanM * dynEnvRatio;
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
        envW = Math.min(envW, Math.max(st.corridorHalfSpanM * dynEnvRatio, densitySafeHalfW));
        // Reserve a predictable open outside passing lane when pace/tension ramps up (relaxed in flat/rolling sprint finales)
        if (
          flatSprintBlend < 1.0 &&
          st.corridorHalfSpanM >= 2.2 &&
          st.twoWayBlend <= 0.5 &&
          groupTension >= 0.30
        ) {
          const reservedOutsideM =
            phaseCfg.outsideLaneWidthM * (0.45 + 0.55 * groupTension) * (1 - flatSprintBlend);
          envW = Math.min(envW, Math.max(0.45, st.corridorHalfSpanM - reservedOutsideM));
        }
        if (st.isBotErgRacePack) {
          // Compact 2-to-3-wide training group corridor (~±1.18m), well inside road shoulders
          envW = Math.min(BOT_ERG_PACK_HALF_WIDTH_M, Math.max(0.55, st.corridorHalfSpanM - 0.25));
        }
        if (st.twoWayBlend > 0.5) {
          // Tighten pack width to 1-2 abreast inside right-hand corridor on two-way sections
          envW = Math.min(envW, Math.max(0.45, st.corridorHalfSpanM - 0.18));
        }
        st.envelopeHalfWidthM = envW;

        const isRfControlled = isRaceFormationLaneControlled(st);
        const implicitRotateOff =
          !isRfControlled &&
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
        st.effectiveRotatingOff = isRfControlled
          ? st.raceFormationPhase === 'swinging_off'
          : st.isRotatingOff || implicitRotateOff;
        if (st.effectiveRotatingOff) {
          if (st.preferredRotateOffSide !== 0) {
            st.dropBackSide = st.preferredRotateOffSide;
          } else if (st.dropBackSide === 0) {
            st.dropBackSide = dropSide;
          }
        } else {
          st.dropBackSide = 0;
        }

        const isCalmBotErgAi = st.isBotErgRacePack && !st.isPlayer;
        const autoMoveSpeedThresh = isCalmBotErgAi
          ? Math.max(AUTO_MOVING_UP_SPEED_DELTA_MPS, 1.55)
          : AUTO_MOVING_UP_SPEED_DELTA_MPS;
        const autoMoveAccelThresh = isCalmBotErgAi
          ? Math.max(AUTO_MOVING_UP_ACCEL_DELTA_MPS2, 0.48)
          : AUTO_MOVING_UP_ACCEL_DELTA_MPS2;
        const autoMoveHoldReq = isCalmBotErgAi
          ? PELOTON_POSITIONING_CONFIG.wheelDiscipline.botErgPassSustainSec
          : AUTO_MOVING_UP_HOLD_SEC;
        const isPassiveGovernedRollOff =
          st.isBlockedPowerGoverned &&
          !st.isPlayer &&
          st.isDraftRole &&
          !st.isIntentionalMovingUp &&
          !st.isActiveDutyDomestique;
        const hasAutoMoveUpSurge =
          !isPassiveGovernedRollOff &&
          ((st.speedMps - avgSpeed >= autoMoveSpeedThresh && !st.isWheelLocked) ||
            st.accelMps2 - avgAccel >= autoMoveAccelThresh);
        if (hasAutoMoveUpSurge && !st.effectiveRotatingOff && !st.isSprinting && !st.isAttacking) {
          st.autoMovingUpSurgeTimerSec = Math.min(2.0, st.autoMovingUpSurgeTimerSec + dt);
        } else {
          st.autoMovingUpSurgeTimerSec = Math.max(0, st.autoMovingUpSurgeTimerSec - dt * 2.5);
        }
        const suppressPassiveSpeedRipple =
          archCode === ARCHETYPE_CODE_PELOTON &&
          !st.isPlayer &&
          st.isDraftRole &&
          !st.isIntentionalMovingUp &&
          !st.isActiveDutyDomestique &&
          !st.hasBrokenOut &&
          !st.isPushingThroughTraffic &&
          st.accelMps2 - avgAccel < autoMoveAccelThresh &&
          !isFinalSprintInternalMoveAllowed(
            remainingM,
            flatSprintBlend,
            st.isSprinting || st.isAttacking || st.isInActiveSprintTrain || st.isActivelyChasing
          );
        const autoMovingUpTriggered =
          !suppressPassiveSpeedRipple && st.autoMovingUpSurgeTimerSec >= autoMoveHoldReq;

        const peerCount = size - 1;
        const otherAvgSpeed =
          peerCount > 0 ? (avgSpeed * size - st.speedMps) / peerCount : avgSpeed;
        const otherAvgAccel =
          peerCount > 0 ? (avgAccel * size - st.accelMps2) / peerCount : avgAccel;
        const breakoutHasRealSurplus =
          st.hasBrokenOut &&
          ((!st.isDraftRole && !st.isNeutralized && !isCalmBotErgAi) ||
            st.speedMps - otherAvgSpeed >= autoMoveSpeedThresh ||
            st.accelMps2 - otherAvgAccel >= autoMoveAccelThresh ||
            st.isPushingThroughTraffic);

        st.isMovingUp =
          !st.effectiveRotatingOff &&
          !st.isSprinting &&
          !st.isAttacking &&
          (st.isIntentionalMovingUp ||
            st.isChasing ||
            (!suppressPassiveSpeedRipple && st.passTargetId !== null) ||
            breakoutHasRealSurplus ||
            st.playerLaneSideDir !== 0 ||
            st.sprintTrainStatus === 'FORMING_TRAIN' ||
            (!st.isBotErgRacePack && st.isPulling && st.rankFromFront > 0) ||
            autoMovingUpTriggered);

        // Commit AI movers cleanly to the open outside corridor all the way through
        // tense pre-climb / late-race approaches until an actual final sprint launch.
        st.committedOutsideMoveUp =
          !st.isPlayer &&
          st.isMovingUp &&
          (st.isIntentionalMovingUp || st.isActiveDutyDomestique) &&
          st.playerLaneSideDir === 0 &&
          !isFinalSprintInternalMoveAllowed(
            remainingM,
            flatSprintBlend,
            st.isSprinting || st.isAttacking || st.isInActiveSprintTrain || st.isActivelyChasing
          );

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
        if (st.wheelClearEaseActive || st.wheelClearEaseOffsetM > 0.01) {
          maxNeg = Math.max(maxNeg, PELOTON_POSITIONING_CONFIG.rightOfWay.clearWheelMaxEaseBackM);
        }
        st.maxNegOffsetM = maxNeg;
        st.maxPosOffsetM = maxPos;
        st.maxOffsetM = maxNeg > maxPos ? maxNeg : maxPos;
      }

      // Resolve matching same-group protecting domestique for each eligible leader:
      // 0) Explicit [5] Pilot Lock (human domestique piloting any eligible same-team leader)
      // 1) Nearest human Career/Team domestique in [0.4..6.5m] ahead (retained up to 8.5m once glued)
      // 2) Nearest healthy matching protector in [0.4..6.0m] ahead (retained up to 8.5m once glued)
      // 3) Fallback: furthest-ahead matching protector (> 0.35m ahead)
      const glueCfg = PELOTON_POSITIONING_CONFIG.protectedLeaderGlue;
      const pilotCfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
      for (let r = start; r < end; r++) {
        const idx = this.sortedIndices[r];
        const st = this.activeStates[idx]!;
        if (st.pilotedByRiderId !== null && !st.isPlayer && !st.hasFinished && !st.isBonked) {
          let pilotIdx = -1;
          for (let r2 = start; r2 < end; r2++) {
            const cIdx = this.sortedIndices[r2];
            const cSt = this.activeStates[cIdx]!;
            if (cSt.riderKey === st.pilotedByRiderId) {
              pilotIdx = cIdx;
              break;
            }
          }
          if (pilotIdx >= 0) {
            const pilotSt = this.activeStates[pilotIdx]!;
            const dAhead = pilotSt.smoothBaseDistM - st.smoothBaseDistM;
            const dLat = Math.abs(pilotSt.laneM - st.laneM);
            if (
              !pilotSt.hasFinished &&
              !pilotSt.isBonked &&
              !st.isAttacking &&
              !st.isSprinting &&
              st.sprintTrainStatus === 'IDLE' &&
              dAhead >= -pilotCfg.overshootLateralHoldM &&
              dAhead <= pilotCfg.hardReleaseMaxLongM + 0.5 &&
              dLat <= pilotCfg.holdLatMaxM
            ) {
              st.protectTargetIdx = pilotIdx;
              st.protectTargetKey = pilotSt.riderKey;
              st.isProtectedLeaderGlued = true;
              st.isPilotedLeader = true;
              pilotSt.isPilotingLeader = true;
              if (dAhead >= 0.15 && dAhead <= pilotCfg.noCutInMaxGapM && dLat <= pilotCfg.noCutInMaxLatM) {
                pilotSt.hasTrailingProtectedLeader = true;
                this.hasProtectedLeaderPocket = true;
              }
              continue;
            }
          }
        }
        if (!st.isProtectWheelEligible || st.leaderProtectJobCode === 0) continue;
        let bestHumanIdx = -1;
        let bestHumanDist = Infinity;
        let bestNearIdx = -1;
        let bestNearDist = Infinity;
        let bestFarIdx = -1;
        let bestFarDist = -Infinity;
        for (let r2 = r + 1; r2 < end; r2++) {
          const cIdx = this.sortedIndices[r2];
          const cSt = this.activeStates[cIdx]!;
          const dAhead = cSt.smoothBaseDistM - st.smoothBaseDistM;
          if (dAhead <= 0.35) continue;
          if (
            cSt.teamKey !== st.teamKey ||
            !cSt.isHealthyForProtectWheel ||
            cSt.effectiveRotatingOff ||
            cSt.isBonked
          ) {
            continue;
          }
          const isHumanCareerProt =
            cSt.isPlayer &&
            (cSt.careerProtectedLeaderId === st.riderKey ||
              cSt.protectStageJobCode === st.leaderProtectJobCode) &&
            (cSt.activeDomestiqueDsOrderId === null ||
              isEscortDomestiqueDsOrder(cSt.activeDomestiqueDsOrderId));
          const isMatchingJob = cSt.protectStageJobCode === st.leaderProtectJobCode;
          if (!isMatchingJob && !isHumanCareerProt) continue;

          const wasPrevTarget = st.prevProtectTargetKey === cSt.riderKey;
          const humanMaxDist = wasPrevTarget ? glueCfg.holdLongMaxM : glueCfg.humanAcquireLongMaxM;
          const aiMaxDist = wasPrevTarget ? glueCfg.holdLongMaxM : glueCfg.aiAcquireLongMaxM;

          if (
            isHumanCareerProt &&
            dAhead >= glueCfg.acquireLongMinM &&
            dAhead <= humanMaxDist &&
            dAhead < bestHumanDist
          ) {
            bestHumanDist = dAhead;
            bestHumanIdx = cIdx;
          }
          if (
            dAhead >= glueCfg.acquireLongMinM &&
            dAhead <= aiMaxDist &&
            dAhead < bestNearDist
          ) {
            bestNearDist = dAhead;
            bestNearIdx = cIdx;
          }
          if (dAhead > bestFarDist) {
            bestFarDist = dAhead;
            bestFarIdx = cIdx;
          }
        }
        const chosenIdx =
          bestHumanIdx >= 0 ? bestHumanIdx : bestNearIdx >= 0 ? bestNearIdx : bestFarIdx;
        if (chosenIdx >= 0) {
          const protSt = this.activeStates[chosenIdx]!;
          st.protectTargetIdx = chosenIdx;
          st.protectTargetKey = protSt.riderKey;
          const dAhead = protSt.smoothBaseDistM - st.smoothBaseDistM;
          const dLat = Math.abs(protSt.laneM - st.laneM);
          if (
            !st.isPlayer &&
            !st.hasFinished &&
            !st.isBonked &&
            !st.isAttacking &&
            !st.isSprinting &&
            !st.isChasing &&
            !st.effectiveRotatingOff &&
            st.sprintTrainStatus === 'IDLE' &&
            !st.isActivelyChasing &&
            dAhead >= glueCfg.acquireLongMinM &&
            dAhead <= glueCfg.holdLongMaxM &&
            dLat <= glueCfg.holdLatMaxM
          ) {
            st.isProtectedLeaderGlued = true;
            if (dAhead <= glueCfg.noCutInMaxGapM && dLat <= glueCfg.noCutInMaxLatM) {
              protSt.hasTrailingProtectedLeader = true;
              this.hasProtectedLeaderPocket = true;
            }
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
          if (
            st.effectiveRotatingOff ||
            st.isAttacking ||
            st.isChasing ||
            st.isSprinting ||
            isRaceFormationLaneControlled(st)
          ) {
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
              if (
                nSt.effectiveRotatingOff ||
                nSt.isAttacking ||
                nSt.isChasing ||
                nSt.isSprinting ||
                isRaceFormationLaneControlled(nSt)
              ) {
                continue;
              }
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
              Math.abs(st.laneM - colASt.laneM) > (st.pacelineCol === 1 ? 0.35 : 0.65)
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
        const elongCfg = PELOTON_POSITIONING_CONFIG.speedElongation;
        const canShapeFiles = !isNeutralizedGroup && !anyBotErgPack && flatSprintBlend < 0.85 && size >= 4;

        // 1. Effort / pace pressure (P / CP of front 25% of pack, ~5.5s low-pass tau)
        const frontSampleCount = Math.max(1, Math.min(size, Math.ceil(size * 0.25)));
        let sumCpRatio = 0;
        let maxNowCurv = 0;
        let groupNowCornerSev = 0;
        let groupPeakCornerSev = 0;
        for (let r = end - 1; r >= start; r--) {
          const cSt = this.activeStates[this.sortedIndices[r]]!;
          if (end - 1 - r < frontSampleCount) {
            const cr = riders[cSt.activeIdx];
            const cp = Math.max(120, cr.criticalPower || 320);
            const p = Math.max(0, cr.desiredPowerWatts ?? cr.targetPower ?? cr.power ?? 0);
            sumCpRatio += p > 0 ? p / cp : clamp((avgSpeed - 8.5) / 6.0, 0.55, 1.1);
          }
          const absNow = Math.abs(cSt.localRoadCurvRadPerM);
          if (absNow > maxNowCurv) maxNowCurv = absNow;
          if (cSt.cornerSeverity > groupNowCornerSev) groupNowCornerSev = cSt.cornerSeverity;
          const sev = Math.max(
            cSt.cornerSeverity,
            smoothstep01((Math.abs(cSt.lookaheadCornerCurv) - 0.008) / 0.020) * 0.85
          );
          if (sev > groupPeakCornerSev) groupPeakCornerSev = sev;
        }
        const meanFrontCpRatio = sumCpRatio / frontSampleCount;
        const rawEffortFiles =
          meanFrontCpRatio <= 0.85
            ? 3.8
            : meanFrontCpRatio >= 1.04
            ? 1.0
            : 3.8 - ((meanFrontCpRatio - 0.85) / 0.19) * 2.8;
        const prevEff = this.groupEffortFiles[g];
        const effortAlpha = dt > 0 ? 1 - Math.exp(-dt / 5.5) : 1;
        const smoothEffortFiles =
          prevEff > 0.5 ? prevEff + (rawEffortFiles - prevEff) * effortAlpha : rawEffortFiles;
        this.groupEffortFiles[g] = smoothEffortFiles;

        // 2. Upcoming lateral G's (v^2 * kappa lookahead 25-70m)
        // Dialed back so wide corners allow natural 2-3 abreast parallel carving and stringing-out
        // emerges from true 2D arc-length & per-lane speed differentials instead of forced file collapse.
        const frontDist = frontSt.smoothBaseDistM;
        const k25 = Math.abs(spline.sampleRoadCurvature(frontDist + 25.0));
        const k40 = Math.abs(spline.sampleRoadCurvature(frontDist + 40.0));
        const k55 = Math.abs(spline.sampleRoadCurvature(frontDist + 55.0));
        const k70 = Math.abs(spline.sampleRoadCurvature(frontDist + 70.0));
        const aheadPeakCurv = Math.max(k25, k40, k55, k70, Math.abs(frontSt.lookaheadCornerCurv));
        const upcomingLatG = avgSpeed * avgSpeed * aheadPeakCurv;
        const latGFilesFloor = avgGrade < -0.025 ? 1.35 : 2.15;
        const latGFiles =
          upcomingLatG <= 2.0
            ? 4.0
            : upcomingLatG >= 5.0
            ? latGFilesFloor
            : 4.0 - smoothstep01((upcomingLatG - 2.0) / 3.0) * (4.0 - latGFilesFloor);

        // 3. Upcoming road pinch (min usableHalfWidthM 15-70m ahead) — kept 100% intact for narrowing
        let aheadMinHalfW = frontSt.usableHalfWidthM;
        if (sampleUsableHalfWidthM) {
          const w15 = sampleUsableHalfWidthM(frontDist + 15.0);
          const w30 = sampleUsableHalfWidthM(frontDist + 30.0);
          const w50 = sampleUsableHalfWidthM(frontDist + 50.0);
          const w60 = sampleUsableHalfWidthM(frontDist + 60.0);
          const w70 = sampleUsableHalfWidthM(frontDist + 70.0);
          const wMin = Math.min(aheadMinHalfW, w15, w30, w50, w60, w70);
          if (Number.isFinite(wMin)) aheadMinHalfW = Math.max(1.15, wMin);
        }
        const widthCapFiles = clamp((2 * aheadMinHalfW - 0.95) / 1.05, 1.0, 4.0);
        const isRoadPinchFunnel =
          aheadMinHalfW < frontSt.usableHalfWidthM - 0.15 || widthCapFiles < 2.65;

        const rawTargetFiles = canShapeFiles
          ? clamp(Math.min(smoothEffortFiles, latGFiles, widthCapFiles), 1.0, 4.0)
          : 3.5;

        // Mid-apex freeze guardrail: freeze file-count collapsing ONLY approaching/at peak |κ|,
        // and release immediately once past peak |κ| so exit momentum carries riders smoothly outward.
        const currentLatG = avgSpeed * avgSpeed * maxNowCurv;
        const frontAbsCurvNow = Math.abs(frontSt.localRoadCurvRadPerM);
        const frontAbsCurvAhead10 = Math.abs(spline.sampleRoadCurvature(frontDist + 10.0));
        const frontPastApex =
          frontSt.isCornerExiting ||
          (frontAbsCurvNow >= 0.005 && frontAbsCurvAhead10 < frontAbsCurvNow * 0.94);
        const midApexFileFreeze =
          canShapeFiles &&
          !frontPastApex &&
          (currentLatG >= 2.2 || frontAbsCurvNow >= 0.022);
        this.groupMidApexFreeze[g] = midApexFileFreeze ? 1 : 0;

        const prevFiles = this.groupTargetFiles[g];
        let smoothTargetFiles: number;
        if (prevFiles <= 0.5) {
          smoothTargetFiles = rawTargetFiles;
        } else if (midApexFileFreeze) {
          smoothTargetFiles = prevFiles;
        } else {
          const isProactiveFunnel = isRoadPinchFunnel;
          const fileTau = rawTargetFiles < prevFiles ? (isProactiveFunnel ? 1.05 : 1.75) : 2.6;
          const fileAlpha = dt > 0 ? 1 - Math.exp(-dt / fileTau) : 1;
          smoothTargetFiles = prevFiles + (rawTargetFiles - prevFiles) * fileAlpha;
        }
        this.groupTargetFiles[g] = smoothTargetFiles;

        const enableSpeedQueueStretch =
          canShapeFiles &&
          (size >= elongCfg.longitudinalStretchMinPackSize || smoothTargetFiles < 2.6);
        const rawBendStringOut =
          canShapeFiles && size >= 6 && avgSpeed >= 8.5
            ? smoothstep01((groupPeakCornerSev - 0.14) / 0.50) *
              clamp(0.22 + PACK_TUNING.bendCompressionStrength * 0.32, 0.22, 0.48)
            : 0;
        const descentStringOut =
          canShapeFiles &&
          size >= 6 &&
          avgGrade < -0.025 &&
          avgSpeed >= 13.0
            ? smoothstep01((-avgGrade - 0.025) / 0.04) * smoothstep01((avgSpeed - 13.0) / 4.0)
            : 0;
        const filePressureStringOut = canShapeFiles
          ? smoothstep01((3.0 - smoothTargetFiles) / 1.8)
          : 0;
        const bendStringOut = Math.max(rawBendStringOut, descentStringOut, filePressureStringOut * 0.75);
        const enableQueueStretch = enableSpeedQueueStretch || bendStringOut > 0.04;
        const speedTargetCols = enableSpeedQueueStretch
          ? Math.min(getDynamicPelotonTargetColumns(avgSpeed, avgGrade, flatSprintBlend), smoothTargetFiles)
          : smoothTargetFiles;
        const sizeColBonus = size <= 20 ? 0 : smoothstep01((size - 20) / 40) * 1.25;
        const bendTargetCols = Math.min(
          smoothTargetFiles,
          1.45 + (1 - PACK_TUNING.bendCompressionStrength) * 0.55 + sizeColBonus
        );
        const targetCols = enableSpeedQueueStretch
          ? speedTargetCols + (Math.min(speedTargetCols, bendTargetCols) - speedTargetCols) * bendStringOut
          : bendTargetCols;
        const rowSpacingM = enableSpeedQueueStretch
          ? elongCfg.queueRowSpacingM
          : Math.max(elongCfg.queueRowSpacingM, 2.50);
        const depthPerRiderM = enableQueueStretch
          ? rowSpacingM / Math.max(1.15, targetCols)
          : 0;
        const packFrontBaseDist = frontSt.smoothBaseDistM;
        const coreTailOffset = Math.min(size - 1, Math.floor(size * 0.05));
        const coreTailSt = this.activeStates[this.sortedIndices[start + coreTailOffset]]!;
        const packCoreLenM = Math.max(0, packFrontBaseDist - coreTailSt.smoothBaseDistM);
        const effectiveCoreRiders = Math.max(1, size - coreTailOffset - 1);
        const minTargetCoreLenM = enableQueueStretch ? effectiveCoreRiders * depthPerRiderM : 0;
        const rawStretchRatio =
          enableQueueStretch && packCoreLenM >= 2.5 && packCoreLenM < minTargetCoreLenM
            ? minTargetCoreLenM / packCoreLenM
            : 1.0;
        const stretchWeight = enableSpeedQueueStretch ? 1.0 : bendStringOut;
        const stretchRatio = 1.0 + (rawStretchRatio - 1.0) * stretchWeight;
        const useDegenerateRankStretch =
          enableQueueStretch && packCoreLenM < 2.5 && minTargetCoreLenM > 2.5;
        const shedBandHalfW = Math.max(0.46, smoothTargetFiles * 0.46);
        const isPureCornerApproachWithoutPinch =
          !isRoadPinchFunnel && (upcomingLatG >= 1.6 || maxNowCurv >= 0.008);
        const isSheddingFiles =
          canShapeFiles &&
          !midApexFileFreeze &&
          !isPureCornerApproachWithoutPinch &&
          (rawTargetFiles < smoothTargetFiles - 0.12 || smoothTargetFiles < 2.55);
        let noseLastDist = Infinity;
        let tailLastDist = Infinity;

        for (let r = end - 1; r >= start; r--) {
          const idx = this.sortedIndices[r];
          const st = this.activeStates[idx]!;
          st.targetFiles = smoothTargetFiles;
          st.midApexFileFreeze = midApexFileFreeze;
          st.aheadMinUsableHalfWidthM = aheadMinHalfW;
          const distFromCenterM = Math.abs(st.laneM - st.corridorCenterM);
          if (
            isSheddingFiles &&
            st.rankFromFront > 0 &&
            !st.isAttacking &&
            !st.isSprinting &&
            !st.isChasing &&
            !st.isMovingUp &&
            st.surgeSlipTimerSec <= 0 &&
            !st.effectiveRotatingOff &&
            st.playerLaneSideDir === 0 &&
            st.speedMps > 7.5 &&
            distFromCenterM > shedBandHalfW + 0.18
          ) {
            st.zipperMergeEaseMps = clamp(
              0.24 + (distFromCenterM - (shedBandHalfW + 0.18)) * 0.34,
              0.24,
              0.62
            );
          } else {
            st.zipperMergeEaseMps = 0;
          }
          if (
            st.edgePinchHoldSec > 0 &&
            !st.isSprinting &&
            !st.isAttacking &&
            (!st.isMovingUp || st.hadHardCoreContact)
          ) {
            st.zipperMergeEaseMps = Math.max(st.zipperMergeEaseMps, st.edgePinchYieldMps);
          }
          if (st.effectiveRotatingOff || st.isAttacking || st.isChasing || st.isSprinting) {
            st.pacelineCol = 0;
            continue;
          }
          st.pacelineCol = 0;

          const keepPlayerSteerInPackStretch =
            st.isPlayer &&
            st.playerLaneSideDir !== 0 &&
            st.laneM >= st.envMinM - 0.25 &&
            st.laneM <= st.envMaxM + 0.25;
          if (
            (stretchRatio > 1.01 || useDegenerateRankStretch || bendStringOut > 0.04) &&
            st.rankFromFront > 0 &&
            ((!st.isMovingUp && st.playerLaneSideDir === 0) || keepPlayerSteerInPackStretch) &&
            !st.isInActiveSprintTrain &&
            st.offsetEnvelope > 0.01
          ) {
            const currentDepthM = Math.max(0, packFrontBaseDist - st.smoothBaseDistM);
            const propStretchM = useDegenerateRankStretch
              ? Math.max(0, (st.rankFromFront * depthPerRiderM - currentDepthM) * stretchWeight)
              : currentDepthM * (stretchRatio - 1.0);
            // Enforce uniform rank-based sequential slotting in bends & fast descents so front/mid
            // clumps unwind smoothly into clean 1-2 file columns instead of scaling clumps in place.
            const rankStretchM =
              !enableSpeedQueueStretch && bendStringOut > 0.04 && size <= 24
                ? Math.max(0, (st.rankFromFront * depthPerRiderM - currentDepthM) * bendStringOut)
                : 0;
            const extraStretchM = Math.min(4.2, Math.max(propStretchM, rankStretchM));
            if (extraStretchM > 0.01) {
              const targetNeg = -extraStretchM;
              const wheelClearExtra =
                st.wheelClearEaseActive || st.wheelClearEaseOffsetM > 0.01
                  ? PELOTON_POSITIONING_CONFIG.rightOfWay.clearWheelMaxEaseBackM
                  : 0;
              if (extraStretchM + wheelClearExtra > st.maxNegOffsetM) {
                st.maxNegOffsetM = extraStretchM + wheelClearExtra;
              }
              st.targetVisualDistOffsetM = Math.min(st.targetVisualDistOffsetM, targetNeg);
              if (!st.hasRenderedOnce) {
                st.visualDistOffsetM = Math.min(st.visualDistOffsetM, targetNeg);
              }
            }
          } else if (st.rankFromFront <= 2) {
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

    // Apply damped, slew-limited longitudinal slot breathing offset and update visualDistM for all riders.
    // Never hard-clamp current visualDistOffsetM to a suddenly tightened budget (e.g. moving up to
    // the front, starting a surge/pull, or shifting formation); let it glide smoothly into bounds.
    const maxSlotStepM = Math.min(0.11, 2.2 * dt);
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const clampedTarget = clamp(
        st.targetVisualDistOffsetM - st.wheelClearEaseOffsetM,
        -st.maxNegOffsetM,
        st.maxPosOffsetM
      );
      const minBound = Math.min(-st.maxNegOffsetM, st.visualDistOffsetM);
      const maxBound = Math.max(st.maxPosOffsetM, st.visualDistOffsetM);
      const rawStep = (clampedTarget - st.visualDistOffsetM) * slotAlpha;
      const nextOffset = st.hasRenderedOnce
        ? st.visualDistOffsetM + clamp(rawStep, -maxSlotStepM, maxSlotStepM)
        : st.visualDistOffsetM + rawStep;
      st.visualDistOffsetM = clamp(nextOffset, minBound, maxBound);
      st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
    }

    // Re-sort strictly by realized visualDistM before upstream wake scans & Pass 1
    this.sortIndicesByVisualDist(count);
    for (let r = 0; r < count; r++) {
      const idx = this.sortedIndices[r];
      this.rankOfIndex[idx] = r;
      this.groupOfRank[r] = this.activeStates[idx]!.groupIndex;
    }

    this.runPass1(
      count,
      dt,
      safeCrosswindSkew,
      echelonActive,
      hasAnyActiveTrainRider,
      hasActiveSprintTrainRider,
      hasActiveChaseCoalitionRider,
      hasActiveDutyFilteringRider,
      hasTetheredPlayer,
      hasActivePushOrTrainRider
    );

    this.runPass2Through4(riders, count, dt, totalDistM);
  }

  private runPass1(
    count: number,
    dt: number,
    safeCrosswindSkew: number,
    echelonActive: boolean,
    hasAnyActiveTrainRider: boolean,
    hasActiveSprintTrainRider: boolean,
    hasActiveChaseCoalitionRider: boolean,
    hasActiveDutyFilteringRider: boolean,
    hasTetheredPlayer: boolean,
    hasActivePushOrTrainRider: boolean
  ): void {
    const tetherCfg = PELOTON_POSITIONING_CONFIG.teammateTether;

    // Zero-GC pre-pass for Dynamic Snake Trains: resolve per-team anchor state & human Left/Right pilot bias
    if (this.trainTeamHumanSteerBias.size > 0) this.trainTeamHumanSteerBias.clear();
    if (this.trainTeamAnchorState.size > 0) this.trainTeamAnchorState.clear();
    if (hasAnyActiveTrainRider) {
      for (let i = 0; i < count; i++) {
        const trSt = this.activeStates[i]!;
        if (!trSt.isInActiveSprintTrain || !trSt.sprintTrainTeam) continue;
        if (trSt.isPlayer && trSt.playerLaneSideDir !== 0) {
          this.trainTeamHumanSteerBias.set(trSt.sprintTrainTeam, trSt.playerLaneSideDir);
        }
        if (trSt.sprintTrainAnchorId === trSt.riderKey) {
          this.trainTeamAnchorState.set(trSt.sprintTrainTeam, trSt);
        } else if (!trSt.sprintTrainAnchorId) {
          const prevAnchor = this.trainTeamAnchorState.get(trSt.sprintTrainTeam);
          if (!prevAnchor || trSt.sprintTrainSlotIndex > prevAnchor.sprintTrainSlotIndex) {
            this.trainTeamAnchorState.set(trSt.sprintTrainTeam, trSt);
          }
        }
      }
    }

    // Resolve Protector -> Leader anchor for eligible AI protectors & human Career domestiques
    // (strictly zero-GC, honoring the full universal + human suppression matrix).
    for (let rank = 0; rank < count; rank++) {
      const idx = this.sortedIndices[rank];
      const st = this.activeStates[idx]!;
      if (
        st.hasFinished ||
        st.isBonked ||
        st.isGroupRide ||
        st.isBotErgRacePack ||
        st.isChaingang ||
        st.escortLaneTargetM !== null ||
        st.isPulling ||
        st.sprintTrainStatus !== 'IDLE' ||
        st.isActivelyChasing ||
        st.isChasing ||
        st.isAttacking ||
        st.isSprinting ||
        st.effectiveRotatingOff ||
        st.activeDutyFilterActive ||
        st.teamKey === ''
      ) {
        continue;
      }
      if (st.isPlayer) {
        if (
          st.playerLaneSideDir !== 0 ||
          st.surgeSlipTimerSec > 0 ||
          (st.isBoxedIn && st.hasPlayerSurgeIntent) ||
          st.careerFreeRoleUnlocked
        ) {
          continue;
        }
        if (
          st.activeDomestiqueDsOrderId !== null &&
          !isEscortDomestiqueDsOrder(st.activeDomestiqueDsOrderId)
        ) {
          continue;
        }
        if (st.careerProtectedLeaderId === null && st.protectStageJobCode === 0) {
          continue;
        }
      } else if (st.protectStageJobCode === 0) {
        continue;
      }

      let leaderSt: PackRiderSpatialState | null = null;
      if (st.isPlayer && st.careerProtectedLeaderId !== null) {
        const cand = this.stateMap.get(st.careerProtectedLeaderId);
        if (cand && cand.lastSeenFrame === this.frameCounter && cand.teamKey === st.teamKey) {
          leaderSt = cand;
        }
      } else if (st.protectStageJobCode !== 0) {
        // Scan sorted neighbor window [-25m .. +12m] for matching same-team active leader
        let bestAbsLong = Infinity;
        for (let r2 = rank - 1; r2 >= 0; r2--) {
          const cand = this.activeStates[this.sortedIndices[r2]]!;
          const dBase = st.smoothBaseDistM - cand.smoothBaseDistM;
          if (dBase > 12.0) break;
          if (
            cand.teamKey === st.teamKey &&
            cand.leaderProtectJobCode === st.protectStageJobCode &&
            !cand.hasFinished &&
            !cand.isBonked
          ) {
            if (dBase < bestAbsLong) {
              bestAbsLong = dBase;
              leaderSt = cand;
            }
          }
        }
        for (let r2 = rank + 1; r2 < count; r2++) {
          const cand = this.activeStates[this.sortedIndices[r2]]!;
          const dAhead = cand.smoothBaseDistM - st.smoothBaseDistM;
          if (dAhead > 25.0) break;
          if (
            cand.teamKey === st.teamKey &&
            cand.leaderProtectJobCode === st.protectStageJobCode &&
            !cand.hasFinished &&
            !cand.isBonked
          ) {
            if (dAhead < bestAbsLong) {
              bestAbsLong = dAhead;
              leaderSt = cand;
            }
          }
        }
      }

      if (
        !leaderSt ||
        leaderSt.hasFinished ||
        leaderSt.isAttacking ||
        leaderSt.isSprinting ||
        leaderSt.isChasing ||
        leaderSt.effectiveRotatingOff
      ) {
        continue;
      }

      const dBase = st.smoothBaseDistM - leaderSt.smoothBaseDistM;
      if (dBase >= -25.0 && dBase <= 12.0) {
        st.escortLeaderIdx = leaderSt.activeIdx;
        st.escortLeaderKey = leaderSt.riderKey;
      }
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

      const usableW = st.usableHalfWidthM;
      const minLane = st.minLaneM;
      const maxLane = st.maxLaneM;
      const edgeSafeMin = Math.min(maxLane - 0.14, minLane + 0.14);
      const edgeSafeMax = Math.max(edgeSafeMin, maxLane - 0.14);

      // Phase-scaled soft pack band centered on current racingLineX, cleanly apex-clamped against road boundaries
      const racingLineX = archCode === ARCHETYPE_CODE_PACELINE ? colLane : st.apexLineM;
      const roadSpanHalf = Math.max(0.42, 0.5 * (maxLane - minLane));
      const riderInCornerOrClimbChoke =
        st.cornerSeverity > 0.15 ||
        Math.abs(st.lookaheadCornerCurv) > 0.008 ||
        st.grade >= 0.035;
      const isChokeZone = this.groupIsChokeZone[g] === 1 || riderInCornerOrClimbChoke;
      const isDraftingOrCruising =
        !st.isMovingUp &&
        !st.isPulling &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isSprinting &&
        !st.effectiveRotatingOff &&
        !st.activeDutyFilterActive &&
        st.surgeSlipTimerSec <= 0 &&
        !(st.isPlayer && st.isBoxedIn && st.hasPlayerSurgeIntent) &&
        st.sprintTrainStatus !== 'FORMING_TRAIN' &&
        st.sprintTrainStatus !== 'PEELING_OFF';
      const weave =
        archCode === ARCHETYPE_CODE_EASY_BUNCH ||
        st.isNeutralized ||
        (isDraftingOrCruising &&
          st.sprintTrainStatus === 'IDLE' &&
          !st.isActivelyChasing &&
          st.passTargetId === null)
          ? 0
          : Math.sin(this.clockSec * st.weaveFreq + st.weavePhase) * 0.05;
      const useCalmPass1Heuristics =
        !isChokeZone &&
        (st.racePhaseTension <= 0.35 ||
          (isDraftingOrCruising && st.sprintTrainStatus === 'IDLE')) &&
        !hasActiveSprintTrainRider;
      const baseRiderDynEnvRatio = riderInCornerOrClimbChoke
        ? getPhasePackEnvelopeRatio(st.racePhaseTension, false)
        : this.groupEnvRatio[g] > 0
        ? this.groupEnvRatio[g]
        : getPhasePackEnvelopeRatio(st.racePhaseTension, false);
      const groupSize = this.groupEndRank[g] - this.groupStartRank[g];
      const fastSmallGroupCornerBlend =
        groupSize <= 14 &&
        st.speedMps >= 10.5 &&
        st.cornerSeverity > 0.05 &&
        !st.isAttacking &&
        !st.isSprinting &&
        !st.isNeutralized &&
        st.twoWayBlend <= 0.5
          ? clamp(st.cornerSeverity, 0, 1) * smoothstep01((st.speedMps - 10.5) / 5.5)
          : 0;
      const groupSprintBlend = this.groupFlatSprintBlend[g] ?? 0;
      const fastLineBlend = computeSingleFileRibbonBlend(st, groupSprintBlend);
      const fastCornerRibbonBlend = fastLineBlend * clamp(st.cornerSeverity, 0, 1);
      // In bends, compress the active pack corridor cleanly around the shared racing line
      // proportional to bendCompressionStrength & speed, instead of fanning out to full road width.
      const bendCompressedBaseRatio = clamp(
        0.84 - PACK_TUNING.bendCompressionStrength * 0.62,
        0.28,
        0.84
      );
      const baseCornerTargetRatio =
        bendCompressedBaseRatio +
        (Math.max(Math.min(baseRiderDynEnvRatio, 0.56), 0.36) - bendCompressedBaseRatio) *
          fastSmallGroupCornerBlend;
      const tightDescentTargetRatio = Math.max(0.24, Math.min(baseRiderDynEnvRatio, 0.36));
      const cornerBandTargetRatio =
        baseCornerTargetRatio +
        (tightDescentTargetRatio - baseCornerTargetRatio) * fastCornerRibbonBlend;
      const cornerFullWidthRatio =
        !st.isNeutralized && st.twoWayBlend <= 0.5 && st.cornerSeverity > 0.02
          ? baseRiderDynEnvRatio + (cornerBandTargetRatio - baseRiderDynEnvRatio) * st.cornerSeverity
          : baseRiderDynEnvRatio;
      const rawCornerExpansionHalfW =
        st.cornerSeverity > 0.02
          ? st.corridorHalfSpanM * cornerFullWidthRatio * (1 - 0.72 * fastCornerRibbonBlend)
          : 0;
      const densityRibbonFloorHalfW =
        st.cornerSeverity > 0.02 && groupSize > 8 && fastCornerRibbonBlend > 0
          ? Math.min(
              st.corridorHalfSpanM * cornerFullWidthRatio,
              0.42 + Math.min(groupSize - 8, 56) * 0.026
            ) * fastCornerRibbonBlend
          : 0;
      const cornerExpansionHalfW = Math.max(rawCornerExpansionHalfW, densityRibbonFloorHalfW);
      const rawBandHalfW = st.isBotErgRacePack
        ? clamp(st.envelopeHalfWidthM, 0.25, roadSpanHalf)
        : st.cornerSeverity > 0.05 && !st.isNeutralized && st.twoWayBlend <= 0.5
        ? clamp(
            st.envelopeHalfWidthM +
              (cornerExpansionHalfW - st.envelopeHalfWidthM) * smoothstep01((st.cornerSeverity - 0.05) / 0.25),
            0.25,
            roadSpanHalf
          )
        : clamp(
            Math.max(st.envelopeHalfWidthM, cornerExpansionHalfW),
            0.25,
            Math.min(roadSpanHalf, Math.max(st.envelopeHalfWidthM, st.corridorHalfSpanM * cornerFullWidthRatio))
          );
      const fastDescentStraightBlend =
        !st.isBotErgRacePack &&
        !st.isNeutralized &&
        st.twoWayBlend <= 0.5 &&
        st.grade < -0.025 &&
        fastLineBlend > 0.10
          ? fastLineBlend * smoothstep01((-st.grade - 0.025) / 0.04)
          : 0;
      const descentColCapHalfW = Math.min(
        roadSpanHalf,
        0.95 + Math.max(0, Math.min(groupSize - 8, 48)) * 0.028
      );
      let bandHalfW =
        fastDescentStraightBlend > 0 && rawBandHalfW > descentColCapHalfW
          ? rawBandHalfW + (descentColCapHalfW - rawBandHalfW) * fastDescentStraightBlend
          : rawBandHalfW;
      if (
        !st.isBotErgRacePack &&
        !st.isNeutralized &&
        !st.midApexFileFreeze &&
        st.twoWayBlend <= 0.5 &&
        st.aheadMinUsableHalfWidthM < st.usableHalfWidthM - 0.15
      ) {
        const pinchCapHalfW = Math.max(
          0.85,
          Math.min(st.aheadMinUsableHalfWidthM - 0.08, st.targetFiles * 0.56)
        );
        if (bandHalfW > pinchCapHalfW) {
          bandHalfW = pinchCapHalfW;
        }
      }
      const phaseCfg = PELOTON_POSITIONING_CONFIG.phaseScaling;
      const botErgAxisBias =
        st.isBotErgRacePack && st.twoWayBlend <= 0.5 && st.cornerSeverity <= 0.15
          ? BOT_ERG_PACK_AXIS_BIAS_M * (1 - st.cornerSeverity / 0.15)
          : 0;
      // Right-biased peloton leaving an open left move-up channel:
      // Smoothly releases as soon as a corner starts so the pack centers onto the racing line.
      const cornerRightAnchorRelease = 1 - smoothstep01((st.cornerSeverity - 0.02) / 0.18);
      const smallGroupRibbonRelease =
        groupSize <= 3 &&
        st.peakEffectivePathCurvRadPerM < 0.0018 &&
        st.peakRibbonDeviationM > 0.15
          ? 1 - smoothstep01((st.peakRibbonDeviationM - 0.15) / 0.45)
          : 1;
      const rightAnchorWeight =
        archCode === ARCHETYPE_CODE_PELOTON &&
        !st.isBotErgRacePack &&
        !st.isNeutralized &&
        st.twoWayBlend <= 0.5
          ? phaseCfg.rightBiasAnchorStrength *
            (1 - groupSprintBlend) *
            (1 - st.leftTurnFactor) *
            cornerRightAnchorRelease *
            (1 - 0.90 * fastCornerRibbonBlend) *
            smallGroupRibbonRelease
          : 0;
      const rightEdgeCenter = maxLane - bandHalfW;
      // Shift pack center rigidly with the straightened world-space ribbon (racingLineX) while
      // preserving relative right-side lane bias (identical to legacy when racingLineX === corridorCenterM).
      const rightBiasOffsetM = (rightEdgeCenter - st.corridorCenterM) * rightAnchorWeight;
      const baseAxisX = racingLineX + botErgAxisBias + rightBiasOffsetM;
      const bandCenter = clamp(
        baseAxisX,
        minLane + bandHalfW,
        maxLane - bandHalfW
      );
      const envMin = bandCenter - bandHalfW;
      const envMax = bandCenter + bandHalfW;
      st.isDraftingOrCruising = isDraftingOrCruising;
      if (!isDraftingOrCruising) st.isHoldingDraftLine = false;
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

      const ribbonScatterScale =
        1 - Math.max(0.55 * fastSmallGroupCornerBlend, 0.88 * fastCornerRibbonBlend);
      let desiredLane = clamp(
        bandCenter +
          (st.slotFrac * bandHalfW * 0.55 + st.personalBiasM * 0.3) * ribbonScatterScale +
          weave * ribbonScatterScale,
        envMin,
        envMax
      );

      if (
        st.sprintTrainStatus !== 'IDLE' ||
        st.isChaingang ||
        st.chaseStatus === 'PEELING_OFF' ||
        st.isActivelyChasing ||
        isRaceFormationLaneControlled(st) ||
        st.activeDutyFilterActive ||
        st.surgeSlipTimerSec > 0 ||
        st.isPlayer ||
        st.isProtectedLeaderGlued
      ) {
        if (
          this.tryRunPass1SpecialRoles(
            st,
            rank,
            count,
            g,
            minLane,
            maxLane,
            edgeSafeMin,
            edgeSafeMax,
            racingLineX
          )
        ) {
          this.applyPredictiveApexSlotBias(st, rank, count, dt, minLane, maxLane);
          continue;
        }
      }

      if (
        !st.isGroupRide &&
        !st.isChaingang &&
        !st.isBotErgRacePack &&
        st.escortLaneTargetM === null &&
        (st.raceFormationMode === 'RACE_PACELINE' || st.raceFormationMode === 'RACE_CHAINGANG') &&
        st.raceFormationBucket === 'tail_pocket' &&
        st.raceFormationFollowRiderId !== null &&
        st.sprintTrainStatus === 'IDLE' &&
        st.chaseStatus === 'IDLE' &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isSprinting &&
        !st.isManualHold &&
        !(st.isPlayer && st.playerLaneSideDir !== 0)
      ) {
        const followSt = this.stateMap.get(st.raceFormationFollowRiderId);
        if (followSt && followSt.lastSeenFrame === this.frameCounter) {
          st.draftLeaderId = followSt.riderKey;
          st.draftLeaderIdx = followSt.activeIdx;
        }
      }

      this.runPass1StandardRider(
        st,
        rank,
        count,
        dt,
        g,
        archCode,
        colLane,
        col2Side,
        frontPullerKey,
        weave,
        usableW,
        minLane,
        maxLane,
        edgeSafeMin,
        edgeSafeMax,
        bandHalfW,
        bandCenter,
        envMin,
        envMax,
        isChokeZone,
        useCalmPass1Heuristics,
        isDraftingOrCruising,
        sideOuterTargetM,
        desiredLane,
        safeCrosswindSkew,
        echelonActive,
        hasActiveSprintTrainRider,
        hasActiveChaseCoalitionRider,
        hasActiveDutyFilteringRider,
        hasTetheredPlayer,
        hasActivePushOrTrainRider
      );
      this.applyPredictiveApexSlotBias(st, rank, count, dt, minLane, maxLane);
    }
  }

  /**
   * Predictive Parallel Apex Slots:
   * On corner approach (`|κ_upcoming| > 0.012 rad/m`), if a trailing rider is closing within
   * `4.5–5.5 m` longitudinally behind a rider already holding the inside apex corridor
   * (`|x_ahead - apexTarget| < 0.75 m`), smoothly bias the trailing rider's corner target
   * `~1.05 m` toward the outside before reaching the apex (clamped to drivable road width).
   */
  private applyPredictiveApexSlotBias(
    st: PackRiderSpatialState,
    rank: number,
    count: number,
    dt: number,
    minLane: number,
    maxLane: number
  ): void {
    const upcomingCurv = st.upcomingCornerCurvRadPerM;
    const fastLineBlend = computeSingleFileRibbonBlend(
      st,
      st.groupIndex >= 0 ? (this.groupFlatSprintBlend[st.groupIndex] ?? 0) : 0
    );
    const isActiveOvertaker =
      st.isAttacking || st.isSprinting || st.isChasing || st.isMovingUp;
    let targetBiasM = 0;
    if (
      Math.abs(upcomingCurv) > PREDICTIVE_APEX_CURV_RAD_PER_M &&
      !st.effectiveRotatingOff &&
      st.playerLaneSideDir === 0
    ) {
      // +κ = right turn -> inside is +laneM, outside is -1; -κ = left turn -> outside is +1
      const outsideDir: -1 | 1 = upcomingCurv > 0 ? -1 : 1;
      for (let r = rank + 1; r < count; r++) {
        const ahead = this.activeStates[this.sortedIndices[r]]!;
        const dLong = ahead.visualDistM - st.visualDistM;
        if (dLong > PREDICTIVE_APEX_CLOSE_MAX_M) break;
        if (dLong < 0.35 || ahead.effectiveRotatingOff) continue;

        // On fast descents / high-speed single-file ribbons, cruising riders stay tucked on
        // the inside racing wheel rather than peeling outside into the wind unless genuinely passing.
        const isClosing =
          isActiveOvertaker ||
          (fastLineBlend > 0.35
            ? st.speedMps > ahead.speedMps + 0.45
            : st.speedMps > ahead.speedMps + 0.08 ||
              (dLong <= PREDICTIVE_APEX_CLOSE_MIN_M &&
                st.speedMps >= ahead.speedMps - 0.05 &&
                st.draftLeaderId !== ahead.riderKey));
        if (!isClosing) continue;

        const apexTarget = ahead.apexLineM;
        const aheadInsideOffset = Math.abs(ahead.laneM - apexTarget);
        const aheadOnInsideCorridor =
          aheadInsideOffset < PREDICTIVE_APEX_INSIDE_BAND_M ||
          (ahead.laneM - apexTarget) * -outsideDir > 0;
        if (!aheadOnInsideCorridor) continue;

        // Check if trailing rider's current target would converge into the inside rider's corridor
        const trailingOutsideGap = (st.targetLaneM - ahead.laneM) * outsideDir;
        if (trailingOutsideGap >= PREDICTIVE_APEX_OUTSIDE_OFFSET_M - 0.05) continue;

        const proxWeight =
          dLong <= PREDICTIVE_APEX_CLOSE_MIN_M
            ? 1.0
            : smoothstep01(
                (PREDICTIVE_APEX_CLOSE_MAX_M - dLong) /
                  Math.max(0.25, PREDICTIVE_APEX_CLOSE_MAX_M - PREDICTIVE_APEX_CLOSE_MIN_M)
              );
        const desiredParallelLane = clamp(
          ahead.laneM + outsideDir * PREDICTIVE_APEX_OUTSIDE_OFFSET_M,
          minLane,
          maxLane
        );
        const candBias = (desiredParallelLane - st.targetLaneM) * proxWeight;
        if (candBias * outsideDir > targetBiasM * outsideDir) {
          targetBiasM = candBias;
        }
      }
      if (!isActiveOvertaker && fastLineBlend > 0) {
        targetBiasM *= 1 - 0.85 * fastLineBlend;
      }
    }

    const biasRate = Math.abs(targetBiasM) > Math.abs(st.predictiveApexBiasM) ? 6.0 : 3.5;
    const biasAlpha = 1 - Math.exp(-biasRate * dt);
    st.predictiveApexBiasM += (targetBiasM - st.predictiveApexBiasM) * biasAlpha;
    if (Math.abs(st.predictiveApexBiasM) < 0.002 && targetBiasM === 0) {
      st.predictiveApexBiasM = 0;
    }
    if (st.predictiveApexBiasM !== 0) {
      st.targetLaneM = clamp(st.targetLaneM + st.predictiveApexBiasM, minLane, maxLane);
    }
  }

  private tryRunPass1SpecialRoles(
    st: PackRiderSpatialState,
    rank: number,
    count: number,
    g: number,
    minLane: number,
    maxLane: number,
    edgeSafeMin: number,
    edgeSafeMax: number,
    racingLineX: number
  ): boolean {
    const tetherCfg = PELOTON_POSITIONING_CONFIG.teammateTether;
    let desiredLane = st.laneM;

      if (st.sprintTrainStatus === 'PEELING_OFF') {
        // Smart peel-off: swing decisively toward sprintTrainPeelSide (or open road edge)
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const peelSide =
          st.sprintTrainPeelSide !== 0
            ? st.sprintTrainPeelSide
            : st.laneM <= st.corridorCenterM
            ? -1
            : 1;
        const edgeLaneM = peelSide < 0 ? edgeSafeMin : edgeSafeMax;
        desiredLane = clamp(edgeLaneM, minLane, maxLane);
        st.targetLaneM = desiredLane;
        return true;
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
        return true;
      }

      if (
        st.sprintTrainStatus === 'FORMING_TRAIN' ||
        st.sprintTrainStatus === 'IN_TRAIN' ||
        (st.sprintTrainStatus === 'WHEEL_SURFING' && !st.isYieldedWheelSurfer)
      ) {
        // Anchor-Form + Dynamic Snake Train Steering (zero fixed-corridor rail pinning)
        const snakeCfg = TEAM_TACTICS_CONFIG.dynamicSnakeTrain;
        const anchorSt = st.sprintTrainTeam
          ? this.trainTeamAnchorState.get(st.sprintTrainTeam)
          : undefined;
        const isAnchorSelf = Boolean(
          st.sprintTrainAnchorId
            ? st.riderKey === st.sprintTrainAnchorId
            : anchorSt && anchorSt.riderKey === st.riderKey && st.sprintTrainSlotIndex > 0
        );
        const anchorLineM =
          anchorSt && anchorSt.lastSeenFrame === this.frameCounter
            ? clamp(anchorSt.laneM, edgeSafeMin, edgeSafeMax)
            : clamp(st.laneM, edgeSafeMin, edgeSafeMax);

        if (st.sprintTrainStatus === 'FORMING_TRAIN' && st.sprintTrainFilterSide !== 0 && !isAnchorSelf) {
          // Step 1 Outside Filtering: helper steps cleanly around anchor/traffic through open gap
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
            Math.abs(preferredEdgeM - anchorLineM) < 1.15 &&
            Math.abs(altEdgeM - anchorLineM) > Math.abs(preferredEdgeM - anchorLineM) + 0.45
          ) {
            effectiveFilterSide = effectiveFilterSide < 0 ? 1 : -1;
          }
          const passLaneM = clamp(
            anchorLineM +
              effectiveFilterSide *
                Math.max(
                  1.25,
                  Math.min(1.85, Math.abs((effectiveFilterSide < 0 ? edgeSafeMin : edgeSafeMax) - anchorLineM) * 0.85)
                ),
            edgeSafeMin,
            edgeSafeMax
          );
          desiredLane = clamp(passLaneM, minLane, maxLane);
        } else if (st.sprintTrainSlotIndex > 0 || st.sprintTrainStatus === 'WHEEL_SURFING') {
          // Pure slot k-1 Snake Mirroring (no fixed corridor pull) + Anchor-Relative ALIGNING hold
          const aheadSt = st.followTargetId ? this.stateMap.get(st.followTargetId) : undefined;
          const dAhead = aheadSt ? aheadSt.visualDistM - st.visualDistM : Infinity;
          const aheadValid = Boolean(
            aheadSt &&
              aheadSt.lastSeenFrame === this.frameCounter &&
              !aheadSt.effectiveRotatingOff &&
              aheadSt.sprintTrainStatus !== 'PEELING_OFF'
          );
          const canMirrorAhead =
            aheadValid &&
            (isAnchorSelf && st.sprintTrainPhase === 'ALIGNING'
              ? dAhead >= 0.45 &&
                dAhead <= 4.5 &&
                aheadSt!.sprintTrainStatus === 'IN_TRAIN' &&
                aheadSt!.sprintTrainFilterSide === 0 &&
                Math.abs(aheadSt!.laneM - st.laneM) <= 0.30
              : dAhead >= -1.2 && dAhead <= 9.0);

          if (canMirrorAhead && aheadSt) {
            st.draftLeaderId = aheadSt.riderKey;
            st.draftLeaderIdx = aheadSt.activeIdx;
            const aheadPredLane = clamp(
              aheadSt.laneM + aheadSt.laneVelMps * 0.22,
              edgeSafeMin,
              edgeSafeMax
            );
            let baseWheelLane = aheadPredLane;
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
                      : spaceRight >= spaceLeft
                      ? 1
                      : -1;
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
          } else if (isAnchorSelf) {
            // Anchor-relative ALIGNING: hold natural line unless actively stepping laterally around a slower rival
            if (st.surgeSlipTimerSec > 0 && st.surgeSlipSide !== 0 && st.playerLaneSideDir === 0) {
              const blockerSt = st.surgeSlipBlockerId
                ? this.stateMap.get(st.surgeSlipBlockerId)
                : null;
              const refLane =
                blockerSt && blockerSt.lastSeenFrame === this.frameCounter
                  ? blockerSt.laneM
                  : st.laneM;
              const slipLaneM = clamp(
                clamp(
                  refLane + st.surgeSlipSide * PACK_TUNING.surgeSlipMaxBiasM,
                  st.laneM - 0.95,
                  st.laneM + 0.95
                ),
                edgeSafeMin,
                edgeSafeMax
              );
              desiredLane = clamp(slipLaneM, minLane, maxLane);
            } else {
              const naturalHold =
                st.isPlayer && st.playerLaneSideDir !== 0
                  ? clamp(st.laneM + st.playerLaneSideDir * 0.45, edgeSafeMin, edgeSafeMax)
                  : clamp(st.laneM, edgeSafeMin, edgeSafeMax);
              desiredLane = clamp(naturalHold, minLane, maxLane);
            }
          } else {
            // Helper stacking directly ahead of anchor's natural lane
            desiredLane = clamp(anchorLineM, minLane, maxLane);
          }
        } else if (
          st.sprintTrainSlotIndex === 0 &&
          (st.sprintTrainStatus === 'FORMING_TRAIN' || st.sprintTrainStatus === 'IN_TRAIN')
        ) {
          // Full-Road Zero-GC Slot-0 Pilot Scanner (0..12m lookahead, Tier 0 corner bounds, 1.2s pass-side commit, human Left/Right bias)
          const scanMin = edgeSafeMin;
          const scanMax = edgeSafeMax;
          const scanSpan = Math.max(0.2, scanMax - scanMin);
          const nSamples = this.trainPilotCandLanes.length;
          for (let s = 0; s < nSamples; s++) {
            this.trainPilotCandLanes[s] = scanMin + (scanSpan * s) / (nSamples - 1);
          }

          const lookaheadM = snakeCfg.pilotScanLookaheadM;
          const latPadM = snakeCfg.pilotBlockerLatPadM;
          const humanBiasDir: -1 | 0 | 1 = st.sprintTrainTeam
            ? (this.trainTeamHumanSteerBias.get(st.sprintTrainTeam) ?? 0)
            : 0;
          const isAssemblingOnAnchor =
            st.sprintTrainPhase === 'ALIGNING' &&
            Boolean(anchorSt && anchorSt.lastSeenFrame === this.frameCounter);

          // Probe whether current lane is directly obstructed ahead
          let directBlockerDistM = Infinity;
          let directBlockerLaneM = st.laneM;
          let directBlockerLaneVel = 0;
          let hasDirectBlocker = false;
          for (let r2 = rank + 1; r2 < count; r2++) {
            const otherSt = this.activeStates[this.sortedIndices[r2]]!;
            const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
            if (dz > lookaheadM) break;
            if (dz < 0.35 || otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
              continue;
            }
            if (st.teamKey !== '' && otherSt.teamKey === st.teamKey && otherSt.isInActiveSprintTrain) {
              continue;
            }
            const relSpeed = Math.max(1.2, st.speedMps - otherSt.speedMps + 0.4);
            const tArrive = clamp(dz / relSpeed, 0.12, 0.85);
            const otherArriveLane = clamp(otherSt.laneM + otherSt.laneVelMps * tArrive, scanMin, scanMax);
            const isSlowerOrClose = dz <= 6.5 || otherSt.speedMps <= st.speedMps + 0.35;
            const blocksAtArrival = Math.abs(otherArriveLane - st.laneM) <= latPadM * 0.90;
            const blocksCloseNow = dz <= 3.0 && Math.abs(otherSt.laneM - st.laneM) <= latPadM * 0.85;
            if (isSlowerOrClose && (blocksAtArrival || blocksCloseNow) && dz < directBlockerDistM) {
              hasDirectBlocker = true;
              directBlockerDistM = dz;
              directBlockerLaneM = blocksCloseNow ? otherSt.laneM : otherArriveLane;
              directBlockerLaneVel = otherSt.laneVelMps;
            }
          }

          // If the blocker ahead actively yields INTO our committed side (opening the opposite lane wide),
          // release the stale commit so slot 0 immediately glides up the vacated lane instead of chasing the blocker.
          if (
            hasDirectBlocker &&
            st.trainPilotCommitTimerSec > 0 &&
            st.trainPilotCommitSide !== 0 &&
            directBlockerLaneVel * st.trainPilotCommitSide > 0.60 &&
            Math.abs(directBlockerLaneM - st.laneM) < 0.65
          ) {
            st.trainPilotCommitSide = 0;
            st.trainPilotCommitTimerSec = 0;
          }

          let bestCandLane = clamp(st.laneM, scanMin, scanMax);
          let bestCost = Infinity;

          for (let s = 0; s < nSamples; s++) {
            const cand = this.trainPilotCandLanes[s];
            let cost = 0;

            // 1. Forward obstacle clearance (0.35..12m ahead, evaluated at predicted arrival lane so yielding riders open their vacated path)
            for (let r2 = rank + 1; r2 < count; r2++) {
              const otherSt = this.activeStates[this.sortedIndices[r2]]!;
              const dz = otherSt.smoothBaseDistM - st.smoothBaseDistM;
              if (dz > lookaheadM) break;
              if (dz < 0.35 || otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
                continue;
              }
              if (st.teamKey !== '' && otherSt.teamKey === st.teamKey && otherSt.isInActiveSprintTrain) {
                continue;
              }
              const speedFactor = otherSt.speedMps <= st.speedMps + 0.25 ? 1.0 : 0.45;
              const relSpeed = Math.max(1.2, st.speedMps - otherSt.speedMps + 0.4);
              const tArrive = clamp(dz / relSpeed, 0.12, 0.85);
              const otherArriveLane = clamp(otherSt.laneM + otherSt.laneVelMps * tArrive, scanMin, scanMax);
              const prox = (lookaheadM + 0.5 - dz) / (lookaheadM + 0.5);
              const latDistArrive = Math.abs(otherArriveLane - cand);
              if (latDistArrive < latPadM) {
                const overlap = (latPadM - latDistArrive) / latPadM;
                cost += prox * overlap * overlap * 22.0 * speedFactor;
              }
              if (dz < 3.6) {
                const latDistNow = Math.abs(otherSt.laneM - cand);
                if (latDistNow < latPadM * 0.92) {
                  const nearFrac = (3.6 - dz) / 3.6;
                  const overlapNow = (latPadM * 0.92 - latDistNow) / (latPadM * 0.92);
                  cost += nearFrac * overlapNow * overlapNow * 16.0 * speedFactor;
                }
              }
            }

            // 2. Alongside safety caution (-0.85..0.35m) so pilot doesn't sideswipe an adjacent bike
            for (let r2 = rank - 1; r2 >= 0; r2--) {
              const otherSt = this.activeStates[this.sortedIndices[r2]]!;
              const dzBack = st.smoothBaseDistM - otherSt.smoothBaseDistM;
              if (dzBack > 0.85) break;
              if (otherSt.effectiveRotatingOff || otherSt.sprintTrainStatus === 'PEELING_OFF') {
                continue;
              }
              if (st.teamKey !== '' && otherSt.teamKey === st.teamKey && otherSt.isInActiveSprintTrain) {
                continue;
              }
              const latDist = Math.abs(otherSt.laneM - cand);
              if (latDist < 0.80) {
                const overlap = (0.80 - latDist) / 0.80;
                cost += overlap * overlap * 8.5;
              }
            }

            // 3. Pass-side commit anti-zigzag hysteresis (~1.2s)
            if (st.trainPilotCommitTimerSec > 0 && st.trainPilotCommitSide !== 0) {
              const refX = hasDirectBlocker ? directBlockerLaneM : st.laneM;
              const sideRel = (cand - refX) * st.trainPilotCommitSide;
              if (sideRel < -0.15) {
                cost += 2.2;
              } else if (sideRel >= 0.45) {
                cost -= 0.28;
              }
            }

            // 4. Current-lane continuity bias
            cost += (Math.abs(cand - st.laneM) / scanSpan) * snakeCfg.pilotContinuityWeight;

            // 5. Anchor-alignment bias while assembling in ALIGNING (stacks slot 0 directly on anchor's nose)
            if (isAssemblingOnAnchor && humanBiasDir === 0) {
              cost += (Math.abs(cand - anchorLineM) / scanSpan) * snakeCfg.pilotAnchorAlignWeight;
            }

            // 6. Soft human Left/Right pilot steering bias when anchored inside active train
            if (humanBiasDir !== 0) {
              const sideNorm = ((cand - st.corridorCenterM) * humanBiasDir) / Math.max(0.5, scanSpan * 0.5);
              cost -= sideNorm * snakeCfg.pilotHumanBiasWeight;
            }

            // 7. Corner outside-safety & racing-line tie-breaker (skip racing-line pull while assembling on anchor)
            if (Math.abs(st.lookaheadCornerCurv) > 0.0025) {
              const cornerOutsideDir: -1 | 1 = st.lookaheadCornerCurv > 0 ? -1 : 1;
              const insidePen = -((cand - st.corridorCenterM) * cornerOutsideDir) / Math.max(0.5, scanSpan * 0.5);
              if (insidePen > 0.35) {
                cost += (insidePen - 0.35) * 1.4;
              }
            }
            if (!isAssemblingOnAnchor) {
              cost += (Math.abs(cand - racingLineX) / scanSpan) * snakeCfg.pilotRacingLineWeight;
            }

            if (cost < bestCost) {
              bestCost = cost;
              bestCandLane = cand;
            }
          }

          if (hasDirectBlocker) {
            st.draftLeaderId = null;
            st.draftStickTimerSec = 0;
            const steerDelta = bestCandLane - directBlockerLaneM;
            if (Math.abs(steerDelta) >= 0.25) {
              const nextSide: -1 | 1 = steerDelta >= 0 ? 1 : -1;
              if (st.trainPilotCommitTimerSec <= 0) {
                st.trainPilotCommitSide = nextSide;
                st.trainPilotCommitTimerSec = snakeCfg.pilotPassCommitSec;
              } else if (st.trainPilotCommitSide === nextSide) {
                st.trainPilotCommitTimerSec = Math.max(st.trainPilotCommitTimerSec, 0.45);
              }
            }
            st.trainPilotAvoiding = directBlockerDistM <= 9.5;
          } else if (st.trainPilotCommitTimerSec > 0) {
            st.trainPilotAvoiding = true;
          }

          desiredLane = clamp(bestCandLane, minLane, maxLane);
        } else {
          // Fallback (e.g., WHEEL_SURFING without valid follow target): hold current natural lane
          desiredLane = clamp(st.laneM, minLane, maxLane);
        }
        st.targetLaneM = desiredLane;
        return true;
      }

      if (st.escortLaneTargetM !== null) {
        desiredLane = clamp(st.corridorCenterM + st.escortLaneTargetM, edgeSafeMin, edgeSafeMax);
        st.passTargetId = null;
        st.passSide = 0;
        st.draftLeaderId = null;
        st.draftLeaderIdx = -1;
        st.targetLaneM = desiredLane;
        return true;
      }

      if (st.isChaingang) {
        // Two-lane Chaingang conveyor belt (+0.55m ADV / -0.55m REC) or single-file REGROUP (0.0m / ±0.85m pass)
        let cgTargetOffsetM = st.chaingangLaneTargetM;
        if (st.chaingangPhase === 'CROSSING_BOTTOM') {
          // Stay cleanly in the left lane until the rearmost ADVANCING bike clears our nose
          let advTailDistM = Infinity;
          for (let rIdx = 0; rIdx < count; rIdx++) {
            const cand = this.activeStates[this.sortedIndices[rIdx]]!;
            if (cand.isChaingang && cand.chaingangPhase === 'ADVANCING' && cand.visualDistM < advTailDistM) {
              advTailDistM = cand.visualDistM;
            }
          }
          if (Number.isFinite(advTailDistM) && advTailDistM - st.visualDistM < 1.75) {
            cgTargetOffsetM = -Math.abs(st.chaingangLaneTargetM || 0.55);
          }
        }
        const rawCgLane = st.corridorCenterM + cgTargetOffsetM;
        desiredLane = clamp(rawCgLane, edgeSafeMin, edgeSafeMax);
        st.passTargetId = null;
        st.passSide = 0;
        if (st.chaingangPhase === 'ADVANCING' || st.chaingangPhase === 'REGROUP') {
          let bestAhead: PackRiderSpatialState | null = null;
          let bestGap = Infinity;
          for (let rAhead = rank + 1; rAhead < count; rAhead++) {
            const cand = this.activeStates[this.sortedIndices[rAhead]]!;
            if (!cand.isChaingang || cand.chaingangPhase !== st.chaingangPhase) continue;
            if (
              st.chaingangPhase === 'REGROUP' &&
              Math.abs(cand.laneM - st.laneM) > 0.75
            ) {
              continue;
            }
            const gDist = cand.visualDistM - st.visualDistM;
            if (gDist > 0.25 && gDist < bestGap) {
              bestGap = gDist;
              bestAhead = cand;
            }
          }
          if (bestAhead) {
            st.draftLeaderId = bestAhead.riderKey;
            st.draftLeaderIdx = bestAhead.activeIdx;
          } else {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
          }
        } else {
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
        }
        st.targetLaneM = desiredLane;
        return true;
      }

      // Multi-Team ChaseCoalition 3D outside filtering, front-puller traffic avoidance, wheel lock & peel-off
      if (st.chaseStatus === 'PEELING_OFF') {
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        const peelSide = st.chasePeelSide !== 0 ? st.chasePeelSide : st.laneM < st.corridorCenterM ? -1 : 1;
        const edgeLaneM = peelSide < 0 ? edgeSafeMin : edgeSafeMax;
        desiredLane = clamp(edgeLaneM, minLane, maxLane);
        st.targetLaneM = desiredLane;
        return true;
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
        return true;
      }

      // Dynamic Race Formation (RACE_PACELINE / RACE_CHAINGANG) single lane authority for working riders
      if (isRaceFormationLaneControlled(st)) {
        st.passTargetId = null;
        st.passSide = 0;

        const followSt = st.raceFormationFollowRiderId
          ? this.stateMap.get(st.raceFormationFollowRiderId)
          : undefined;
        const hasLiveFollow = Boolean(
          followSt && followSt.lastSeenFrame === this.frameCounter
        );

        const formationAnchorM = clamp(st.apexLineM, edgeSafeMin, edgeSafeMax);

        if (st.raceFormationMode === 'RACE_CHAINGANG') {
          const offsetM = st.raceFormationLaneOffsetM ?? 0;
          const halfSpread = Math.abs(offsetM);
          const cgAnchorMin = Math.min(st.corridorCenterM, edgeSafeMin + halfSpread);
          const cgAnchorMax = Math.max(st.corridorCenterM, edgeSafeMax - halfSpread);
          const cgAnchorM = clamp(formationAnchorM, cgAnchorMin, cgAnchorMax);
          desiredLane = clamp(
            clamp(cgAnchorM + offsetM, edgeSafeMin, edgeSafeMax),
            minLane,
            maxLane
          );
          if (hasLiveFollow && followSt) {
            st.draftLeaderId = followSt.riderKey;
            st.draftLeaderIdx = followSt.activeIdx;
          } else {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftStickTimerSec = 0;
          }
        } else if (st.raceFormationPhase === 'swinging_off') {
          const dropOffsetM = st.raceFormationLaneOffsetM ?? -1.15;
          let rawDropLane = formationAnchorM + dropOffsetM;
          const absDrop = Math.abs(dropOffsetM);
          if (absDrop > 0.1) {
            const roomRequested = Math.abs(
              clamp(rawDropLane, edgeSafeMin, edgeSafeMax) - formationAnchorM
            );
            const oppLane = clamp(formationAnchorM - dropOffsetM, edgeSafeMin, edgeSafeMax);
            const roomOpposite = Math.abs(oppLane - formationAnchorM);
            if (roomRequested < absDrop * 0.75 && roomOpposite > roomRequested + 0.15) {
              rawDropLane = oppLane;
            }
          }
          desiredLane = clamp(
            clamp(rawDropLane, edgeSafeMin, edgeSafeMax),
            minLane,
            maxLane
          );
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
          st.draftStickTimerSec = 0;
        } else {
          // RACE_PACELINE 'pulling' & 'drafting': single-file line carving the racing apex
          desiredLane = clamp(formationAnchorM, minLane, maxLane);
          if (hasLiveFollow && followSt) {
            st.draftLeaderId = followSt.riderKey;
            st.draftLeaderIdx = followSt.activeIdx;
          } else {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftStickTimerSec = 0;
          }
        }

        st.targetLaneM = desiredLane;
        return true;
      }

      // Tier 1: Active-Duty Domestique Outside-Filtering Override (committed side + anti-jam stagger)
      // Corner Lane-Lock: suppress non-emergency ACTIVE_DUTY_FILTER lane swings when |κ| > 0.008 rad/m.
      if (
        st.activeDutyFilterActive &&
        st.activeDutyFilterSide !== 0 &&
        !st.effectiveRotatingOff &&
        !st.cornerLaneLocked
      ) {
        const dutyCfg = PELOTON_POSITIONING_CONFIG.activeDuty;
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        st.passTargetId = null;
        st.passSide = 0;
        const effectiveFilterSide: -1 | 1 = st.activeDutyFilterSide;
        const outerMargin = Math.max(0.14, dutyCfg.outsideLaneMarginM);
        const staggerShift =
          st.activeDutyFilterStaggerIdx > 0 ? dutyCfg.staggeredOffsetStepM : 0;
        const railLaneM = clamp(
          effectiveFilterSide < 0
            ? minLane + outerMargin + staggerShift
            : maxLane - outerMargin - staggerShift,
          edgeSafeMin,
          edgeSafeMax
        );
        const steppedLaneM = clamp(railLaneM, st.laneM - 1.4, st.laneM + 1.4);
        st.targetLaneM = clamp(steppedLaneM, edgeSafeMin, edgeSafeMax);
        return true;
      }

      // Tier 2 (Universal Pass-First): Immediate Lateral Pass-Around Steering for ALL riders
      // (AI, AI-sim player, manual/trainer player) when an open passing seam exists.
      // Corner Lane-Lock: suppress non-emergency SURGE_SLIP lateral jinks when |κ| > 0.008 rad/m.
      if (
        st.playerLaneSideDir === 0 &&
        !st.effectiveRotatingOff &&
        !st.cornerLaneLocked &&
        st.surgeSlipTimerSec > 0 &&
        st.surgeSlipSide !== 0
      ) {
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        st.passTargetId = null;
        st.passSide = 0;
        const blockerSt = st.surgeSlipBlockerId
          ? this.stateMap.get(st.surgeSlipBlockerId)
          : null;
        const refLane =
          blockerSt && blockerSt.lastSeenFrame === this.frameCounter
            ? blockerSt.laneM
            : st.laneM;
        const slipLaneM = clamp(
          clamp(
            refLane + st.surgeSlipSide * PACK_TUNING.surgeSlipMaxBiasM,
            st.laneM - 0.95,
            st.laneM + 0.95
          ),
          edgeSafeMin,
          edgeSafeMax
        );
        st.targetLaneM = clamp(slipLaneM, minLane, maxLane);
        return true;
      }

      // Tier 2A (Human Boxed-In Surge Escape): When truly walled in on both sides while putting out
      // surging watts, steer decisively toward the open left channel (or less-congested escape side)
      // instead of gluing to the blocker's draft wake so passive neighbors part and Surge-to-Slip fires cleanly.
      const blockedCfg = PELOTON_POSITIONING_CONFIG.blocked;
      if (
        st.isPlayer &&
        !st.isHumanAutoPassiveDraft &&
        st.isBoxedIn &&
        st.hasPlayerSurgeIntent &&
        st.playerLaneSideDir === 0 &&
        !st.effectiveRotatingOff &&
        st.tetheredTeammateId === null &&
        (st.boxEscapeCommitSec > 0 ||
          (st.boxEscapeIntentSec >= blockedCfg.boxEscapeIntentSec && st.boxEscapeCooldownSec <= 0))
      ) {
        st.draftLeaderId = null;
        st.draftStickTimerSec = 0;
        st.passTargetId = null;
        st.passSide = 0;
        if (st.boxEscapeSide === 0 || st.boxEscapeCommitSec <= 0) {
          let leftCongestion = 0;
          let rightCongestion = 0;
          for (let r2 = rank - 1; r2 >= 0; r2--) {
            const otherSt = this.activeStates[this.sortedIndices[r2]]!;
            if (st.smoothBaseDistM - otherSt.smoothBaseDistM > 1.8) break;
            if (otherSt.effectiveRotatingOff) continue;
            const dx = otherSt.laneM - st.laneM;
            if (dx < -0.20) leftCongestion += 1;
            else if (dx > 0.20) rightCongestion += 1;
          }
          for (let r2 = rank + 1; r2 < count; r2++) {
            const otherSt = this.activeStates[this.sortedIndices[r2]]!;
            if (otherSt.smoothBaseDistM - st.smoothBaseDistM > 6.0) break;
            if (otherSt.effectiveRotatingOff) continue;
            const dx = otherSt.laneM - st.laneM;
            if (dx < -0.20) leftCongestion += 1;
            else if (dx > 0.20) rightCongestion += 1;
          }
          const spaceLeft = st.laneM - edgeSafeMin;
          const spaceRight = edgeSafeMax - st.laneM;
          let chosenSide: -1 | 1;
          if (spaceLeft < 0.95 && spaceRight >= 0.95) {
            chosenSide = 1;
          } else if (spaceRight < 0.95 && spaceLeft >= 0.95) {
            chosenSide = -1;
          } else if (leftCongestion <= rightCongestion && spaceLeft >= 0.95) {
            // Bias toward the open left move-up channel on ties or clearer left
            chosenSide = -1;
          } else if (rightCongestion < leftCongestion) {
            chosenSide = 1;
          } else {
            chosenSide = spaceLeft >= spaceRight ? -1 : 1;
          }
          st.boxEscapeSide = chosenSide;
          st.boxEscapeCommitSec = 0.85;
        }
        const escapeLaneM = clamp(
          st.laneM + st.boxEscapeSide * 1.35,
          edgeSafeMin,
          edgeSafeMax
        );
        st.targetLaneM = clamp(escapeLaneM, minLane, maxLane);
        return true;
      }

      // Tier 2B (Human): Sticky Teammate Lateral Mirroring (calm-deadbanded)
      if (
        st.isPlayer &&
        st.playerLaneSideDir === 0 &&
        !st.effectiveRotatingOff &&
        !st.isAttacking &&
        !st.isSprinting &&
        st.tetheredTeammateId !== null
      ) {
        const mateSt = this.stateMap.get(st.tetheredTeammateId);
        const mateStable =
          mateSt !== undefined &&
          mateSt.lastSeenFrame === this.frameCounter &&
          !mateSt.effectiveRotatingOff &&
          !mateSt.activeDutyFilterActive &&
          mateSt.surgeSlipTimerSec <= 0 &&
          Math.abs(mateSt.laneVelMps) <= 1.15;
        if (!mateStable) {
          st.tetherReleasedMateId = st.tetheredTeammateId;
          st.tetheredTeammateId = null;
          st.isTetherLaneChangeActive = false;
        } else {
          const calmCfg = PELOTON_POSITIONING_CONFIG.calmStability;
          const latDiffToMate = Math.abs(mateSt.laneM - st.laneM);
          st.isTetherLaneChangeActive = latDiffToMate >= calmCfg.tetherLaneChangeThresholdM;
          st.draftLeaderId = mateSt.riderKey;
          st.draftLeaderIdx = mateSt.activeIdx;
          st.playerAutoWheelId = mateSt.riderKey;
          st.passTargetId = null;
          st.passSide = 0;
          if (latDiffToMate <= calmCfg.tetherDeadbandM) {
            st.targetLaneM = clamp(st.laneM, minLane, maxLane);
          } else {
            const mirrorGain = tetherCfg.mirrorGain;
            const velLead =
              Math.abs(mateSt.laneVelMps) < calmCfg.tetherVelLeadMinMps
                ? 0
                : mateSt.laneVelMps * calmCfg.tetherVelLeadSec;
            const matePredLane = clamp(
              mateSt.laneM + velLead,
              edgeSafeMin,
              edgeSafeMax
            );
            const mirroredLane = matePredLane * mirrorGain + st.laneM * (1 - mirrorGain);
            const clampedMirroredLane = clamp(mirroredLane, st.laneM - 0.85, st.laneM + 0.85);
            st.targetLaneM = clamp(clampedMirroredLane, minLane, maxLane);
          }
          return true;
        }
      }

      // Tier 2B-Auto (Human): Pro Auto-Steering Wheel-Lock with Zero Idle Hunting
      // Locks cleanly onto the current wheel ahead (rival or teammate) with generous deadband,
      // or holds a straight line if in clean air. Preserves corner racing lines untouched.
      if (st.isPlayer) {
        st.isPlayerAutoSeekingDraft = false;
        // Center mode prefers holding the wheel firmly: minor power fluctuations do not break
        // wheel lock. Only explicit Left/Right steering, attacks, sprints, pulls, chases,
        // or sustained breakout/slip maneuvers release the locked wheel.
        const playerIsActivelyBreaking =
          st.playerLaneSideDir !== 0 ||
          st.isAttacking ||
          st.isSprinting ||
          st.isChasing ||
          st.isPulling ||
          st.isIntentionalMovingUp ||
          st.surgeSlipTimerSec > 0 ||
          st.boxEscapeCommitSec > 0 ||
          st.effectiveRotatingOff ||
          st.isInActiveSprintTrain ||
          st.isActivelyChasing ||
          st.activeDutyFilterActive;
        const playerFastLineBlend = computeSingleFileRibbonBlend(st, this.groupFlatSprintBlend[g] ?? 0);
        const allowPlayerCornerWheelLock = playerFastLineBlend > 0.25;
        if (playerIsActivelyBreaking) {
          st.playerAutoWheelId = null;
          st.playerLockedWheelSmoothLaneM = Number.NaN;
        } else if (
          st.tetheredTeammateId === null &&
          st.playerJustCenteredTimerSec <= 0 &&
          st.escortLeaderIdx < 0 &&
          (st.cornerSeverity < 0.20 || allowPlayerCornerWheelLock) &&
          (!st.cornerLaneLocked || allowPlayerCornerWheelLock) &&
          !(
            st.hasExplicitRotState &&
            st.archetype === 'paceline' &&
            (st.rotState === 'WORKING_LINE' || st.rotState === 'REJOINING')
          )
        ) {
          const wdCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
          let autoWheelSt: PackRiderSpatialState | null = null;
          if (st.playerAutoWheelId !== null) {
            const prevSt = this.stateMap.get(st.playerAutoWheelId);
            if (
              prevSt &&
              prevSt.lastSeenFrame === this.frameCounter &&
              !prevSt.effectiveRotatingOff &&
              !prevSt.isBonked &&
              !shouldReleaseMovingUpWheel(st, prevSt) &&
              !(prevSt.hasTrailingTrainTeammate && prevSt.teamKey !== st.teamKey)
            ) {
              const dLong = prevSt.visualDistM - st.visualDistM;
              const dLat = Math.abs(prevSt.laneM - st.laneM);
              const holdLatAllowance = Math.max(wdCfg.playerAutoHoldLatMaxM, wdCfg.playerAutoSeekLatMaxM);
              if (
                dLong >= wdCfg.playerAutoAcquireLongMinM &&
                dLong <= Math.max(wdCfg.playerAutoHoldLongMaxM, wdCfg.playerAutoSeekLongMaxM) &&
                dLat <= holdLatAllowance &&
                prevSt.speedMps >= st.speedMps - 1.45
              ) {
                let stolenByCloserWheel = false;
                for (let r2 = rank + 1; r2 < count; r2++) {
                  const inter = this.activeStates[this.sortedIndices[r2]]!;
                  const interLong = inter.visualDistM - st.visualDistM;
                  if (interLong >= dLong - 0.35) break;
                  if (
                    interLong < 0.40 ||
                    inter.effectiveRotatingOff ||
                    inter.isMovingUp ||
                    inter.isAttacking ||
                    inter.isSprinting ||
                    inter.speedMps > st.speedMps + 0.55 ||
                    shouldReleaseMovingUpWheel(st, inter)
                  ) {
                    continue;
                  }
                  if (Math.abs(inter.laneM - prevSt.laneM) < 0.42) {
                    stolenByCloserWheel = true;
                    break;
                  }
                }
                if (!stolenByCloserWheel) {
                  autoWheelSt = prevSt;
                }
              }
            }
            if (!autoWheelSt) {
              st.playerAutoWheelId = null;
              st.playerLockedWheelSmoothLaneM = Number.NaN;
            }
          }

          if (!autoWheelSt) {
            // Pass A: First look for a wheel already directly ahead (<= 0.72m lateral -> zero hunting)
            const preferredId = st.wheelLockLeaderId ?? st.draftLeaderId;
            let bestDirectSt: PackRiderSpatialState | null = null;
            let bestDirectScore = Infinity;
            // Pass B (Wind-Escape): If truly exposed in open wind (no wheel directly ahead),
            // find the nearest unobstructed draft wheel across the road so Auto slides smoothly into shelter.
            let bestWindSeekSt: PackRiderSpatialState | null = null;
            let bestWindSeekScore = Infinity;

            for (let r2 = rank + 1; r2 < count; r2++) {
              const other = this.activeStates[this.sortedIndices[r2]]!;
              const dLong = other.visualDistM - st.visualDistM;
              if (dLong > wdCfg.playerAutoSeekLongMaxM) break;
              if (dLong < wdCfg.playerAutoAcquireLongMinM) continue;
              if (other.effectiveRotatingOff || other.isBonked) continue;
              if (shouldReleaseMovingUpWheel(st, other)) continue;
              if (other.hasTrailingTrainTeammate && other.teamKey !== st.teamKey) continue;
              if (other.speedMps < st.speedMps - 1.35) continue;
              const dLat = Math.abs(other.laneM - st.laneM);
              if (dLat > wdCfg.playerAutoSeekLatMaxM) continue;

              let blockedByIntervening = false;
              for (let r3 = rank + 1; r3 < r2; r3++) {
                const inter = this.activeStates[this.sortedIndices[r3]]!;
                const interLong = inter.visualDistM - st.visualDistM;
                if (interLong >= dLong - 0.35) break;
                if (
                  interLong >= 0.40 &&
                  !inter.effectiveRotatingOff &&
                  !shouldReleaseMovingUpWheel(st, inter) &&
                  Math.abs(inter.laneM - other.laneM) < 0.45
                ) {
                  blockedByIntervening = true;
                  break;
                }
              }
              if (blockedByIntervening) continue;

              if (dLong <= wdCfg.playerAutoAcquireLongMaxM && dLat <= wdCfg.playerAutoAcquireLatMaxM) {
                const effDist =
                  dLong + dLat * 2.0 - (preferredId !== null && other.riderKey === preferredId ? 1.5 : 0);
                if (effDist < bestDirectScore) {
                  bestDirectScore = effDist;
                  bestDirectSt = other;
                }
              } else {
                // Verify target lane beside player isn't already occupied by a side-by-side rider
                let targetSlotBlocked = false;
                for (let rPeer = Math.max(0, rank - 6); rPeer < Math.min(count, rank + 6); rPeer++) {
                  if (rPeer === rank || rPeer === r2) continue;
                  const peer = this.activeStates[this.sortedIndices[rPeer]]!;
                  if (peer.effectiveRotatingOff) continue;
                  if (
                    Math.abs(peer.visualDistM - st.visualDistM) < 1.55 &&
                    Math.abs(peer.laneM - other.laneM) < 0.62
                  ) {
                    targetSlotBlocked = true;
                    break;
                  }
                }
                if (!targetSlotBlocked) {
                  const seekScore = dLat * 1.9 + dLong * 0.65;
                  if (seekScore < bestWindSeekScore) {
                    bestWindSeekScore = seekScore;
                    bestWindSeekSt = other;
                  }
                }
              }
            }
            const chosenWheel = bestDirectSt ?? bestWindSeekSt;
            if (chosenWheel) {
              autoWheelSt = chosenWheel;
              st.playerAutoWheelId = chosenWheel.riderKey;
              st.playerLockedWheelSmoothLaneM = chosenWheel.laneM;
            }
          }

          if (autoWheelSt) {
            st.windSlotEaseBackActive = false;
            st.draftLeaderId = autoWheelSt.riderKey;
            st.draftLeaderIdx = autoWheelSt.activeIdx;
            st.draftLeaderOffsetM = 0;
            st.passTargetId = null;
            st.passSide = 0;

            const rawWheelTrackLane =
              playerFastLineBlend > 0.05 && st.cornerSeverity > 0.04
                ? computeCurvedWheelTrackLane(autoWheelSt, st, 3.2, minLane + 0.12, maxLane - 0.12)
                : autoWheelSt.laneM;
            const wheelTrackLane =
              autoWheelSt.laneM + (rawWheelTrackLane - autoWheelSt.laneM) * playerFastLineBlend;
            // Smooth low-pass filter on the tracked wheel's lateral position so minor upstream
            // neighbor wiggles never translate into twitchy lateral steering for the player.
            const smoothAlpha = 1 - Math.exp(-3.6 * this.lastDtSec);
            if (!Number.isFinite(st.playerLockedWheelSmoothLaneM)) {
              st.playerLockedWheelSmoothLaneM = wheelTrackLane;
            } else {
              st.playerLockedWheelSmoothLaneM +=
                (wheelTrackLane - st.playerLockedWheelSmoothLaneM) * smoothAlpha;
            }
            const trackedLane = st.playerLockedWheelSmoothLaneM;
            const latDiff = trackedLane - st.laneM;
            const absLatDiff = Math.abs(latDiff);
            let lockLane = clamp(st.laneM, minLane, maxLane);
            if (absLatDiff > 0.32) {
              // Actively sliding out of open wind into the center of the acquired wheel's slipstream
              st.isPlayerAutoSeekingDraft = true;
              st.isHoldingDraftLine = false;
              lockLane = clamp(trackedLane, minLane, maxLane);
            } else {
              // On the wheel: hold straight with calm deadband and zero idle hunting
              st.isPlayerAutoSeekingDraft = false;
              st.isHoldingDraftLine = true;
              if (absLatDiff > wdCfg.playerAutoDeadbandM) {
                const excess = Math.sign(latDiff) * (absLatDiff - wdCfg.playerAutoDeadbandM);
                lockLane = clamp(st.laneM + excess * wdCfg.playerAutoMirrorGain, minLane, maxLane);
              }
            }
            if (st.cornerSeverity > 0.05) {
              const cornerBlend =
                (1 - getCornerCalmFactor(st.cornerSeverity)) * (1 - 0.78 * playerFastLineBlend);
              const cornerLine = clamp(st.idealLineOffsetM, minLane, maxLane);
              lockLane = clamp(lockLane + (cornerLine - lockLane) * cornerBlend, minLane, maxLane);
            }
            st.targetLaneM = lockLane;
            return true;
          } else if (st.cornerSeverity <= 0.05) {
            // Truly exposed in clean air (no unobstructed draft wheel ahead): survey behind for an open pocket
            // behind a side-by-side wall so Auto holds a straight line while easing back into shelter.
            st.windSlotEaseBackActive = this.hasOpenShelteredPocketBehind(
              st,
              rank,
              count,
              minLane,
              maxLane
            );
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftLeaderOffsetM = 0;
            st.isHoldingDraftLine = false;
            st.passTargetId = null;
            st.passSide = 0;
            st.targetLaneM = clamp(st.laneM, minLane, maxLane);
            return true;
          }
        }
      }

      // Tier 2C (AI Protected Leader / Explicit [5] Pilot Lock): Glue-Like Wheel-Mirroring Behind Domestique
      // Tracks rapid direction changes, left-channel move-ups, and corner lines with zero calm-deadband lag.
      if (st.isProtectedLeaderGlued && st.protectTargetIdx >= 0 && st.protectTargetIdx < count) {
        const protSt = this.activeStates[st.protectTargetIdx];
        if (
          protSt &&
          protSt.lastSeenFrame === this.frameCounter &&
          (!protSt.effectiveRotatingOff || (st.isPilotedLeader && protSt.isPlayer)) &&
          !protSt.isBonked
        ) {
          const glueCfg = PELOTON_POSITIONING_CONFIG.protectedLeaderGlue;
          const pilotCfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
          const velLeadSec = st.isPilotedLeader ? pilotCfg.velLeadSec : glueCfg.velLeadSec;
          const mirrorGain = st.isPilotedLeader ? pilotCfg.mirrorGain : glueCfg.mirrorGain;
          const maxStepM = st.isPilotedLeader ? pilotCfg.maxStepPerFrameM : glueCfg.maxStepPerFrameM;
          const velLead = clamp(protSt.laneVelMps * velLeadSec, -0.45, 0.45);
          const protPredLane = clamp(protSt.laneM + velLead, edgeSafeMin, edgeSafeMax);
          const mirroredLane =
            protPredLane * mirrorGain + st.laneM * (1 - mirrorGain);
          const clampedMirroredLane = clamp(
            mirroredLane,
            st.laneM - maxStepM,
            st.laneM + maxStepM
          );
          st.draftLeaderId = protSt.riderKey;
          st.draftLeaderIdx = protSt.activeIdx;
          st.draftLeaderOffsetM = 0;
          st.draftStickTimerSec = st.isPilotedLeader ? 1.0 : 0.6;
          st.passTargetId = null;
          st.passSide = 0;
          st.targetLaneM = clamp(clampedMirroredLane, minLane, maxLane);
          return true;
        }
      }

    return false;
  }

  private runPass1StandardRider(
    st: PackRiderSpatialState,
    rank: number,
    count: number,
    dt: number,
    g: number,
    archCode: number,
    colLane: number,
    col2Side: number,
    frontPullerKey: string | null,
    weave: number,
    usableW: number,
    minLane: number,
    maxLane: number,
    edgeSafeMin: number,
    edgeSafeMax: number,
    bandHalfW: number,
    bandCenter: number,
    envMin: number,
    envMax: number,
    isChokeZone: boolean,
    useCalmPass1Heuristics: boolean,
    isDraftingOrCruising: boolean,
    sideOuterTargetM: number,
    desiredLane: number,
    safeCrosswindSkew: number,
    echelonActive: boolean,
    hasActiveSprintTrainRider: boolean,
    hasActiveChaseCoalitionRider: boolean,
    hasActiveDutyFilteringRider: boolean,
    hasTetheredPlayer: boolean,
    hasActivePushOrTrainRider: boolean
  ): void {
    const tetherCfg = PELOTON_POSITIONING_CONFIG.teammateTether;
    const idx = this.sortedIndices[rank];
    const frontPullerIdx = this.groupFrontPullerIdx[g];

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
        if (st.isBotErgRacePack && !st.isPlayer) {
          // Pair the 2 front road captains naturally 2-wide inside the compact group corridor
          // so the player and teammates always have clean draftable wheels directly ahead.
          let partnerKey: string | null = null;
          for (let r2 = 0; r2 < count; r2++) {
            const otherIdx = this.sortedIndices[r2];
            const otherSt = this.activeStates[otherIdx]!;
            if (otherSt === st || !otherSt.isBotErgRacePack || !otherSt.isPulling || otherSt.isPlayer) {
              continue;
            }
            if (Math.abs(otherSt.smoothBaseDistM - st.smoothBaseDistM) <= 7.5) {
              partnerKey = otherSt.riderKey;
              break;
            }
          }
          const sideSign =
            partnerKey !== null ? (st.riderKey < partnerKey ? -1 : 1) : 0;
          const pairOffsetM = sideSign * Math.min(0.46, Math.max(0.32, bandHalfW * 0.40));
          const innerMin = Math.min(envMax, envMin + 0.12);
          const innerMax = Math.max(innerMin, envMax - 0.12);
          desiredLane = clamp(
            bandCenter + pairOffsetM + st.personalBiasM * 0.20,
            innerMin,
            innerMax
          );
        } else if (archCode === ARCHETYPE_CODE_PACELINE) {
          desiredLane = clamp(colLane, minLane, maxLane);
        } else if (
          (archCode === ARCHETYPE_CODE_EASY_BUNCH || st.isNeutralized) &&
          st.cornerSeverity <= 0.05
        ) {
          const ribbonStepM = st.isNeutralized ? 0 : st.idealLineOffsetM - st.prevIdealLineOffsetM;
          desiredLane = clamp(st.laneM + ribbonStepM, envMin, envMax);
        } else {
          // Anchor pulling riders to the peloton's ribbon-relative center so followers stay inside
          // the puller's draft wake while shifting cleanly with the straightened world-space ribbon
          // on wiggly roads and blending smoothly onto the racing line into corners.
          const cornerLineBlend = clamp(
            Math.max(
              smoothstep01((st.cornerSeverity - 0.02) / 0.16),
              st.leftTurnFactor,
              smoothstep01((Math.abs(st.apexLineM - st.corridorCenterM) - 0.25) / 0.65)
            ),
            0,
            1
          );
          const bodyCount = this.groupBodyCount[g];
          const bodyMeanRibbonLane = st.idealLineOffsetM + this.groupBodyCenterDelta[g];
          const packAnchorM = echelonActive
            ? st.apexLineM
            : bodyCount >= 2
            ? clamp(
                bandCenter * 0.35 + bodyMeanRibbonLane * 0.65,
                minLane + 0.12,
                maxLane - 0.12
              )
            : bandCenter;
          const pullAxisM = packAnchorM + (st.apexLineM - packAnchorM) * cornerLineBlend;
          const biasScale = 0.20 + 0.05 * cornerLineBlend;
          desiredLane = clamp(pullAxisM + st.personalBiasM * biasScale, minLane, maxLane);
        }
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
        // Neutralized / slow flat easy-bunch: anchor riders to their current lane inside the soft
        // envelope (zero weave) so they ride steadily behind the pace car without pendulum drift.
        st.draftStickTimerSec = Math.max(0, st.draftStickTimerSec - dt);
        st.laneTargetCooldownSec = Math.max(0, st.laneTargetCooldownSec - dt);
        const insideEnv = st.laneM >= envMin && st.laneM <= envMax;
        const socialLane = insideEnv ? st.laneM : clamp(st.laneM, envMin, envMax);
        desiredLane = socialLane;

        let followSt: PackRiderSpatialState | null = null;
        if (st.draftLeaderId !== null) {
          const prevLead = this.stateMap.get(st.draftLeaderId);
          if (
            prevLead &&
            prevLead.lastSeenFrame === this.frameCounter &&
            !prevLead.effectiveRotatingOff &&
            !(prevLead.hasTrailingTrainTeammate && prevLead.teamKey !== st.teamKey)
          ) {
            const dLong = prevLead.visualDistM - st.visualDistM;
            const dLat = Math.abs(prevLead.laneM - socialLane);
            if (dLong >= 1.4 && dLong <= 5.8 && dLat <= 1.35) {
              followSt = prevLead;
            }
          }
          if (!followSt) {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftLeaderOffsetM = 0;
          }
        }

        if (!followSt && st.laneTargetCooldownSec <= 0) {
          let bestLat = 1.05;
          let bestSt: PackRiderSpatialState | null = null;
          for (let r = rank + 1; r < count; r++) {
            const other = this.activeStates[this.sortedIndices[r]]!;
            const dLong = other.visualDistM - st.visualDistM;
            if (dLong > 5.2) break;
            if (dLong < 1.8) continue;
            if (other.effectiveRotatingOff) continue;
            if (other.hasTrailingTrainTeammate && other.teamKey !== st.teamKey) continue;
            const dLat = Math.abs(other.laneM - socialLane);
            if (dLat < bestLat) {
              bestLat = dLat;
              bestSt = other;
            }
          }
          if (bestSt) {
            followSt = bestSt;
            st.draftLeaderId = bestSt.riderKey;
            st.draftLeaderIdx = bestSt.activeIdx;
            st.draftLeaderOffsetM = 0;
            st.laneTargetCooldownSec = CALM_LANE_TARGET_COOLDOWN_SEC;
          }
        }

        if (followSt) {
          const dLong = followSt.visualDistM - st.visualDistM;
          const dLatSigned = followSt.laneM - socialLane;
          const dLat = Math.abs(dLatSigned);
          if (dLat > CALM_LEADER_TRACK_DEADBAND_M) {
            const excessLat =
              Math.sign(dLatSigned) * (dLat - CALM_LEADER_TRACK_DEADBAND_M);
            const longFadeIn = smoothstep01((dLong - 1.4) / 0.6);
            const longFadeOut = smoothstep01((5.8 - dLong) / 0.9);
            const latFade = smoothstep01((1.35 - dLat) / 0.45);
            const pullW = 0.28 * longFadeIn * longFadeOut * latFade;
            desiredLane = clamp(socialLane + excessLat * pullW, envMin, envMax);
          }
        }

        // Hold line when a neighbor is already alongside in the same row instead of steering
        // into their shoulder toward an arbitrary social slot.
        const steerStep = desiredLane - st.laneM;
        if (Math.abs(steerStep) > 0.01) {
          let blockedByNeighbor = false;
          for (let r = rank - 1; r >= 0; r--) {
            const peer = this.activeStates[this.sortedIndices[r]]!;
            if (st.visualDistM - peer.visualDistM >= 2.05) break;
            const dLat = peer.laneM - st.laneM;
            if (Math.abs(dLat) < 0.78 && steerStep * dLat > 0) {
              blockedByNeighbor = true;
              break;
            }
          }
          if (!blockedByNeighbor) {
            for (let r = rank + 1; r < count; r++) {
              const peer = this.activeStates[this.sortedIndices[r]]!;
              if (peer.visualDistM - st.visualDistM >= 2.05) break;
              const dLat = peer.laneM - st.laneM;
              if (Math.abs(dLat) < 0.78 && steerStep * dLat > 0) {
                blockedByNeighbor = true;
                break;
              }
            }
          }
          if (blockedByNeighbor) {
            desiredLane = st.laneM;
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
          const dLongAhead = aheadSt.visualDistM - st.visualDistM;
          const dLatAhead = Math.abs(aheadSt.laneM - st.laneM);
          if (
            st.isDraftRole &&
            !st.isHoldingLeaderNose &&
            !st.hasTrailingProtectedLeader &&
            !st.isMovingUp &&
            dLongAhead < 1.75 &&
            dLatAhead >= 0.45 &&
            this.hasOpenShelteredPocketBehind(st, rank, count, minLane, maxLane)
          ) {
            st.windSlotEaseBackActive = true;
            st.draftLeaderId = aheadSt.riderKey;
            st.draftLeaderIdx = st.workingAheadIdx;
            desiredLane = clamp(st.laneM, minLane, maxLane);
          } else {
            st.windSlotEaseBackActive = false;
            st.draftLeaderId = aheadSt.riderKey;
            st.draftLeaderIdx = st.workingAheadIdx;
            if (echelonActive) {
              const upGap = Math.max(0.35, dLongAhead - BIKE_LENGTH);
              const echelonShift = clamp(upGap * safeCrosswindSkew, -0.55, 0.55);
              desiredLane = clamp(aheadSt.laneM + echelonShift, minLane, maxLane);
            } else if (aheadSt.passTargetId !== null || Math.abs(aheadSt.laneM - colLane) > 0.25) {
              desiredLane = clamp(aheadSt.laneM, minLane, maxLane);
            } else {
              desiredLane = clamp(colLane, minLane, maxLane);
            }
          }
        } else {
          st.windSlotEaseBackActive = false;
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
          desiredLane = clamp(colLane, minLane, maxLane);
        }
      } else {
        // Direct Aero-Gradient 9-Candidate Draft-Seeking Solver (paceline & peloton)
        st.draftStickTimerSec = Math.max(0, st.draftStickTimerSec - dt);
        st.laneTargetCooldownSec = Math.max(0, st.laneTargetCooldownSec - dt);

        // Immediately drop any stale wheel/draft lock if that rider started rotating off
        // or peeled out to move up during a calm/non-tense race moment.
        let prevLeaderRotatedOff = false;
        if (st.wheelLockLeaderId !== null) {
          const wlSt = this.stateMap.get(st.wheelLockLeaderId);
          if (
            wlSt &&
            (wlSt.effectiveRotatingOff || shouldReleaseMovingUpWheel(st, wlSt))
          ) {
            prevLeaderRotatedOff = true;
            st.wheelLockLeaderId = null;
            st.isWheelLocked = false;
          }
        }
        if (st.draftLeaderId !== null) {
          const prevLead = this.stateMap.get(st.draftLeaderId);
          const releaseForCalmMoveUp =
            Boolean(prevLead) && shouldReleaseMovingUpWheel(st, prevLead!);
          if (
            !prevLead ||
            prevLead.lastSeenFrame !== this.frameCounter ||
            prevLead.effectiveRotatingOff ||
            releaseForCalmMoveUp ||
            (prevLead.hasTrailingTrainTeammate && prevLead.teamKey !== st.teamKey)
          ) {
            if (
              prevLead &&
              (prevLead.effectiveRotatingOff ||
                releaseForCalmMoveUp ||
                prevLead.hasTrailingTrainTeammate)
            ) {
              prevLeaderRotatedOff = true;
            }
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftLeaderOffsetM = 0;
            st.draftStickTimerSec = 0;
            st.laneTargetCooldownSec = 0;
          }
        }

        const calmCfg = PELOTON_POSITIONING_CONFIG.calmStability;
        const cornerCalmFactor = getCornerCalmFactor(st.cornerSeverity);

        // Two-Zone Acyclic Leader-Seeking Evaluation (strictly zero mutual chasing):
        // - Zone 2 (Seated Nose-Hold Cutoff): 0.4..5.5m ahead and aligned (<=0.75m) OR leader anchored on us -> seekWeight = 0
        // - Zone 1 (Seek/Align): [-25..+12m] outside Zone 2 -> inject seekLaneM with 0.35m deadband
        let escortSeekActive = false;
        let escortSeekLaneM = st.laneM;
        let escortSeekWeight = 0;
        if (st.escortLeaderIdx >= 0 && st.escortLeaderIdx < count) {
          const leaderSt = this.activeStates[st.escortLeaderIdx];
          if (leaderSt && leaderSt.lastSeenFrame === this.frameCounter) {
            const signedLongToLeader = st.visualDistM - leaderSt.visualDistM;
            const crosswindOffset = echelonActive
              ? clamp(-2.2 * safeCrosswindSkew, -0.55, 0.55)
              : 0;
            const rawSeekLaneM = clamp(leaderSt.laneM + crosswindOffset, envMin, envMax);
            const seekLaneM = clamp(rawSeekLaneM, st.laneM - 1.15, st.laneM + 1.15);
            const leaderAnchoredOnMe =
              leaderSt.wheelLockLeaderId === st.riderKey ||
              leaderSt.draftLeaderId === st.riderKey ||
              leaderSt.tetheredTeammateId === st.riderKey;
            const inZone2 =
              signedLongToLeader >= 0.4 &&
              signedLongToLeader <= 5.5 &&
              (Math.abs(st.laneM - leaderSt.laneM) <= 0.75 || leaderAnchoredOnMe);
            if (!inZone2 && signedLongToLeader >= -25.0 && signedLongToLeader <= 12.0) {
              const rawWeight =
                signedLongToLeader >= 0.4 && signedLongToLeader <= 5.5
                  ? 0.22
                  : (signedLongToLeader >= -10.0 && signedLongToLeader < 0.4) ||
                    (signedLongToLeader > 5.5 && signedLongToLeader <= 12.0)
                  ? 0.14
                  : 0.08;
              if (Math.abs(st.laneM - seekLaneM) > 0.35) {
                escortSeekActive = true;
                escortSeekLaneM = seekLaneM;
                escortSeekWeight = rawWeight;
              }
            }
          }
        }
        st.escortSeekActive = escortSeekActive;

        const farOutsideEnv =
          isDraftingOrCruising && (st.laneM < envMin - 0.35 || st.laneM > envMax + 0.35);
        const runFullWakeSearch =
          st.playerLaneSideDir !== 0 ||
          st.forceWakeSearch ||
          st.windSlotEaseBackActive ||
          prevLeaderRotatedOff ||
          escortSeekActive ||
          (farOutsideEnv && st.laneTargetCooldownSec <= 0) ||
          this.frameCounter <= 2 ||
          !st.hasRenderedOnce ||
          (idx & 3) === (this.frameCounter & 3);
        st.forceWakeSearch = false;

        const holdEnvPadM =
          st.isBotErgRacePack ||
          (!st.isNeutralized && st.racePhaseTension < 0.35 && st.corridorHalfSpanM >= 2.65)
            ? 0.50
            : 0.14;
        const canHoldDraftLine =
          isDraftingOrCruising &&
          !escortSeekActive &&
          !st.isMovingUp &&
          !st.isAttacking &&
          !st.isChasing &&
          !st.isSprinting &&
          !st.isInActiveSprintTrain &&
          !st.isActivelyChasing &&
          !st.activeDutyFilterActive &&
          st.surgeSlipTimerSec <= 0 &&
          st.playerLaneSideDir === 0 &&
          st.passTargetId === null &&
          cornerCalmFactor >= 0.5 &&
          st.laneM >= Math.max(edgeSafeMin, envMin - holdEnvPadM) &&
          st.laneM <= Math.min(edgeSafeMax, envMax + holdEnvPadM) &&
          (st.protectTargetKey === null ||
            st.wheelLockLeaderId === st.protectTargetKey ||
            st.draftLeaderId === st.protectTargetKey);

        if (!runFullWakeSearch) {
          if (canHoldDraftLine && st.isHoldingDraftLine && !prevLeaderRotatedOff) {
            desiredLane = clamp(st.laneM, minLane, maxLane);
          } else {
            st.isHoldingDraftLine = false;
            let heldLane = clamp(st.targetLaneM, minLane, maxLane);
          if (st.draftLeaderId !== null) {
            const leadSt = this.stateMap.get(st.draftLeaderId);
            if (leadSt && leadSt.lastSeenFrame === this.frameCounter) {
              const dLead = leadSt.visualDistM - st.visualDistM;
              const minHoldLong = archCode === ARCHETYPE_CODE_PACELINE ? 0.35 : 0.9;
              if (dLead >= minHoldLong && dLead <= BIKE_LENGTH + 14.0 && !leadSt.effectiveRotatingOff) {
                const rawLeadVel =
                  Math.abs(leadSt.renderLaneVelMps) > 0.08 ? leadSt.renderLaneVelMps : 0;
                const leadAnticipation = clamp(rawLeadVel * 0.16, -0.14, 0.14);
                const echelonOff = echelonActive
                  ? clamp(Math.max(0.15, dLead - BIKE_LENGTH) * safeCrosswindSkew, -0.55, 0.55)
                  : 0;
                const tightLimit =
                  archCode === ARCHETYPE_CODE_PACELINE ? (echelonActive ? 0.04 : 0.02) : 0.05;
                const microOffset =
                  st.isBotErgRacePack || (isDraftingOrCruising && cornerCalmFactor >= 0.5)
                    ? 0
                    : clamp(st.personalBiasM * 0.10, -tightLimit, tightLimit);
                const heldOffset = clamp(st.draftLeaderOffsetM, -1.25, 1.25);
                const isCalmDraftHoldBase =
                  !echelonActive &&
                  archCode !== ARCHETYPE_CODE_PACELINE &&
                  !escortSeekActive &&
                  !st.isInActiveSprintTrain &&
                  !st.isActivelyChasing &&
                  !st.activeDutyFilterActive &&
                  !st.isYieldingCorridor &&
                  !st.isTetherLaneChangeActive &&
                  st.surgeSlipTimerSec <= 0 &&
                  st.playerLaneSideDir === 0 &&
                  !st.isMovingUp &&
                  !st.isAttacking &&
                  !st.isChasing &&
                  !st.isSprinting &&
                  st.passTargetId === null;
                if (isCalmDraftHoldBase && cornerCalmFactor > 0.01) {
                  const baseDeadband =
                    calmCfg.leaderTrackDeadbandFastPackM +
                    (calmCfg.leaderTrackDeadbandCalmM - calmCfg.leaderTrackDeadbandFastPackM) *
                      (1 - clamp(st.racePhaseTension, 0, 1));
                  const leadDeadband = baseDeadband * cornerCalmFactor;
                  const anchorLeadLane = st.targetLaneM - heldOffset;
                  const leadDelta = leadSt.laneM - anchorLeadLane;
                  const calmLane =
                    Math.abs(leadDelta) <= leadDeadband
                      ? clamp(st.targetLaneM, minLane, maxLane)
                      : clamp(
                          anchorLeadLane +
                            Math.sign(leadDelta) * (Math.abs(leadDelta) - leadDeadband) +
                            heldOffset,
                          minLane,
                          maxLane
                        );
                  const activeLane = clamp(
                    leadSt.laneM + heldOffset + echelonOff + leadAnticipation + microOffset,
                    minLane,
                    maxLane
                  );
                  heldLane = calmLane * cornerCalmFactor + activeLane * (1 - cornerCalmFactor);
                } else {
                  heldLane = clamp(
                    leadSt.laneM + heldOffset + echelonOff + leadAnticipation + microOffset,
                    minLane,
                    maxLane
                  );
                }
              }
            }
          }
          if (isDraftingOrCruising) {
            const allowOutsideEnv =
              (archCode === ARCHETYPE_CODE_PACELINE && st.pacelineCol === 1) ||
              (archCode === ARCHETYPE_CODE_PACELINE &&
                st.draftLeaderIdx >= 0 &&
                st.draftLeaderIdx === st.workingAheadIdx) ||
              ((st.rankFromFront <= 2 || st.groupPosition <= 2) &&
                st.draftLeaderIdx >= 0 &&
                st.draftLeaderIdx === frontPullerIdx) ||
              (st.draftLeaderIdx >= 0 && st.draftLeaderIdx === st.protectTargetIdx);
            if (!allowOutsideEnv && st.playerLaneSideDir === 0 && !st.isMovingUp) {
              heldLane = clamp(heldLane, envMin, envMax);
            }
          }
          desiredLane = heldLane;
          }
        } else {
        // Pre-collect upstream wake contributors (capped to 18 nearest; pacelines detect puller down to 0.30m ahead)
        // using the exact same speed-collimated wake curve as `computeRealistic3DDraft`.
        const wakeParams = getHighSpeedWakeParams(st.speedMps, st.grade);
        const invWakeStretch = wakeParams.invWakeStretch;
        const wakeLatScale = wakeParams.lateralWidthScale;
        const maxFlankGapM = 5.5 * wakeParams.wakeStretch;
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
            (REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M + REALISTIC_3D_WAKE_SPREAD_PER_M * gapM) *
            wakeLatScale;
          const u = localUpCount++;
          this.localUpIndices[u] = upIdx;
          this.localUpGap[u] = gapM;
          this.localUpLane[u] = up.laneM;
          this.localUpCutoff[u] = wakeHalfW * 2.6;
          this.localUpInvHalfW[u] = 1 / wakeHalfW;
          this.localUpLongWake[u] = evalSingleRiderWake3D(gapM * invWakeStretch, 0, 0, wakeLatScale);
          if (rawGap >= 0.1 && gapM <= maxFlankGapM) {
            this.localUpCanFlank[u] = 1;
            this.localUpFlankLong[u] = clamp(1 - (gapM - 0.1) / Math.max(1.0, maxFlankGapM - 0.1), 0.15, 1.0);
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
                (REALISTIC_3D_WAKE_BASE_HALF_WIDTH_M + REALISTIC_3D_WAKE_SPREAD_PER_M * gapM) *
                wakeLatScale;
              const u = localUpCount++;
              this.localUpIndices[u] = st.protectTargetIdx;
              this.localUpGap[u] = gapM;
              this.localUpLane[u] = pSt.laneM;
              this.localUpCutoff[u] = wakeHalfW * 2.6;
              this.localUpInvHalfW[u] = 1 / wakeHalfW;
              this.localUpLongWake[u] = evalSingleRiderWake3D(gapM * invWakeStretch, 0, 0, wakeLatScale);
              if (rawGap >= 0.1 && gapM <= maxFlankGapM) {
                this.localUpCanFlank[u] = 1;
                this.localUpFlankLong[u] = clamp(1 - (gapM - 0.1) / Math.max(1.0, maxFlankGapM - 0.1), 0.15, 1.0);
              } else {
                this.localUpCanFlank[u] = 0;
              }
            }
          }
        }

        // Pre-collect lateral-overlap peers (2.05m in calm mode aligned with MIN_LONG_M, 1.95m in race/choke/train)
        const peerScanLongM = useCalmPass1Heuristics ? 2.05 : 1.95;
        let localPeerCount = 0;
        for (let r = rank - 1; r >= 0; r--) {
          const peerIdx = this.sortedIndices[r];
          const peer = this.activeStates[peerIdx]!;
          if (st.visualDistM - peer.visualDistM >= peerScanLongM) break;
          this.localPeerIndices[localPeerCount++] = peerIdx;
        }
        for (let r = rank + 1; r < count; r++) {
          const peerIdx = this.sortedIndices[r];
          const peer = this.activeStates[peerIdx]!;
          if (peer.visualDistM - st.visualDistM >= peerScanLongM) break;
          this.localPeerIndices[localPeerCount++] = peerIdx;
        }

        if (localUpCount === 0) {
          st.isHoldingDraftLine = false;
          st.draftLeaderId = null;
          if (st.playerLaneSideDir !== 0) {
            desiredLane = sideOuterTargetM;
          } else if (escortSeekActive && cornerCalmFactor >= 0.5) {
            desiredLane = escortSeekLaneM;
          } else if (st.cornerSeverity > 0.05) {
            desiredLane = clamp(st.apexLineM + st.personalBiasM * 0.3, envMin, envMax);
          } else if ((useCalmPass1Heuristics && st.racePhaseTension <= 0.35) || st.isBotErgRacePack) {
            const insideEnv = st.laneM >= envMin && st.laneM <= envMax;
            desiredLane = insideEnv ? st.laneM : clamp(st.laneM, envMin, envMax);
          } else {
            desiredLane = clamp(
              bandCenter + st.slotFrac * bandHalfW * 0.55 + st.personalBiasM * 0.25,
              envMin,
              envMax
            );
          }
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

          // 0: current lane, 1: apex-clamped band center (+ parallel racing-line arc in bends)
          // Front/open riders trace the exact ideal line; pack riders carve concentric parallel arcs
          // offset cleanly across the full usable road width so neighbors don't collide at the apex.
          const fastLineBlendPass2 = computeSingleFileRibbonBlend(
            st,
            this.groupFlatSprintBlend[g] ?? 0
          );
          const cornerCurveTrackBlend = Math.max(
            fastLineBlendPass2,
            st.cornerSeverity > 0.04 ? smoothstep01((st.cornerSeverity - 0.04) / 0.28) : 0
          );
          const parallelSlotSpanM = Math.min(bandHalfW * 0.72, st.corridorHalfSpanM * 0.56);
          const effectiveBendCompress = Math.max(st.cornerCompression, st.cornerSeverity * 0.85);
          const baseSpreadScale = Math.max(
            0.12,
            1.0 - PACK_TUNING.bendCompressionStrength * effectiveBendCompress
          );
          const packCornerSpreadScale = baseSpreadScale * (1 - 0.85 * fastLineBlendPass2);
          const parallelArcLaneM =
            st.rankFromFront === 0
              ? st.idealLineOffsetM
              : clamp(
                  st.idealLineOffsetM + st.slotFrac * parallelSlotSpanM * packCornerSpreadScale,
                  edgeSafeMin,
                  edgeSafeMax
                );

          // Non-crossing parallel concentric corner arcs:
          // Front rider chases the exact ideal racing line; trailing riders with a lateral peer
          // already occupying the inside side toward idealLineOffsetM hold a clean ~0.96m outer
          // parallel arc instead of cutting sideways across their neighbor's wheel.
          let hasInsideCornerPeer = false;
          let nonCrossingParallelLaneM = parallelArcLaneM;
          if (
            st.rankFromFront > 0 &&
            st.cornerSeverity > 0.08 &&
            !st.isNeutralized &&
            st.playerLaneSideDir === 0
          ) {
            const idealDir = st.idealLineOffsetM - st.laneM;
            const scanLo = Math.max(0, rank - 8);
            const scanHi = Math.min(count - 1, rank + 8);
            let bestInsideGap = Infinity;
            let insidePeerLane = st.laneM;
            for (let nr = scanLo; nr <= scanHi; nr++) {
              if (nr === rank) continue;
              const peer = this.activeStates[this.sortedIndices[nr]]!;
              const dLongPeer = peer.visualDistM - st.visualDistM;
              if (dLongPeer < -2.25 || dLongPeer > 2.45) continue;
              const dLatPeer = peer.laneM - st.laneM;
              const absDLatPeer = dLatPeer < 0 ? -dLatPeer : dLatPeer;
              if (absDLatPeer < 0.25 || absDLatPeer > 2.15) continue;
              const peerCloserToIdeal =
                Math.abs(peer.laneM - st.idealLineOffsetM) <
                Math.abs(st.laneM - st.idealLineOffsetM) - 0.18;
              const peerOnIdealSide =
                Math.abs(idealDir) > 0.18 && dLatPeer * idealDir > 0;
              if (peerCloserToIdeal && (peerOnIdealSide || absDLatPeer < 1.35)) {
                if (absDLatPeer < bestInsideGap) {
                  bestInsideGap = absDLatPeer;
                  insidePeerLane = peer.laneM;
                  hasInsideCornerPeer = true;
                }
              }
            }
            if (hasInsideCornerPeer) {
              const outsideSign = st.laneM >= insidePeerLane ? 1 : -1;
              nonCrossingParallelLaneM = clamp(
                insidePeerLane + outsideSign * 0.96,
                edgeSafeMin,
                edgeSafeMax
              );
            }
          }

          // Centrifugal run-wide & post-apex exit momentum drift:
          // - Over-speed entry gently pushes the achievable arc outward.
          // - Past peak |κ| on sharp bends (st.isCornerExiting && |κ| >= 0.018), exit momentum
          //   augments RacingLineSolver's exit arc to carry riders smoothly from apex toward outside.
          let centrifugalDriftM = 0;
          const absLocalCurv55 = Math.abs(st.localRoadCurvRadPerM);
          if (absLocalCurv55 >= 0.020 && st.speedMps > 6.5) {
            const approxSafeV = Math.sqrt(
              (PACK_TUNING.cornerGripDryTarmac * 9.81 * 0.92) / absLocalCurv55
            );
            const excessV = st.speedMps - approxSafeV;
            if (excessV > 0.25) {
              const outsideTurnDir = st.localRoadCurvRadPerM > 0 ? -1 : 1;
              centrifugalDriftM = outsideTurnDir * clamp(excessV * 0.36, 0, 1.15);
            }
          }
          if (
            st.isCornerExiting &&
            !st.isSCurveLinked &&
            !st.isNeutralized &&
            absLocalCurv55 >= 0.018 &&
            st.speedMps > 7.5 &&
            st.idealLineSlopeMps * st.localRoadCurvRadPerM < -0.002
          ) {
            const exitTurnSign = st.localRoadCurvRadPerM > 0 ? 1 : -1;
            if (st.laneM * exitTurnSign > 0.25) {
              const exitOutsideDir = -exitTurnSign;
              const latAccelExit = absLocalCurv55 * st.speedMps * st.speedMps;
              const exitDriftMag = clamp((latAccelExit - 1.5) * 0.05, 0, 0.22);
              if (centrifugalDriftM * exitOutsideDir < exitDriftMag) {
                centrifugalDriftM = exitOutsideDir * exitDriftMag;
              }
            }
          }

          const idealPullMix = clamp(
            PACK_TUNING.bendCompressionStrength * 0.75 + 0.25 * fastLineBlendPass2,
            0,
            1
          );
          const rawCornerGoalLaneM =
            st.rankFromFront === 0
              ? st.idealLineOffsetM
              : hasInsideCornerPeer
              ? nonCrossingParallelLaneM
              : parallelArcLaneM + (st.idealLineOffsetM - parallelArcLaneM) * idealPullMix;
          const cornerGoalLaneM = clamp(
            rawCornerGoalLaneM + centrifugalDriftM,
            edgeSafeMin,
            edgeSafeMax
          );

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
              hasInsideCornerPeer || st.rankFromFront === 0
                ? cornerGoalLaneM
                : isDraftingOrCruising
                ? clamp(parallelArcLaneM + centrifugalDriftM, edgeSafeMin, edgeSafeMax)
                : clamp(parallelArcLaneM + centrifugalDriftM, edgeSafeMin, edgeSafeMax),
              null,
              0,
              minLane,
              maxLane
            );
            if (!hasInsideCornerPeer) {
              const directIdealCand = clamp(
                st.idealLineOffsetM + centrifugalDriftM,
                edgeSafeMin,
                edgeSafeMax
              );
              candCount = this.pushCandidate(
                candCount,
                directIdealCand,
                null,
                0,
                minLane,
                maxLane
              );
            }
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

          const openLeftWidthM = envMin - edgeSafeMin;
          const openRightWidthM = edgeSafeMax - envMax;
          const hasOpenLeftCorridor = openLeftWidthM >= 0.85;
          const hasOpenRightCorridor = openRightWidthM >= 0.90;

          if (st.playerLaneSideDir !== 0) {
            if (st.playerLaneSideDir < 0 && hasOpenLeftCorridor) {
              const playerOpenLeftLane = clamp(envMin - 0.85, edgeSafeMin + 0.15, envMin - 0.45);
              candCount = this.pushCandidate(candCount, playerOpenLeftLane, null, 0, minLane, maxLane);
            }
            candCount = this.pushCandidate(candCount, sideOuterTargetM, null, 0, minLane, maxLane);
            const sideInnerStepM = clamp(
              st.corridorCenterM + st.playerLaneSideDir * st.corridorHalfSpanM * 0.54,
              edgeSafeMin,
              edgeSafeMax
            );
            candCount = this.pushCandidate(candCount, sideInnerStepM, null, 0, minLane, maxLane);
            if (st.isPlayer && !st.isInActiveSprintTrain && !st.isActivelyChasing) {
              const magMin =
                st.playerLaneSideDir < 0
                  ? edgeSafeMin
                  : Math.max(edgeSafeMin, st.corridorCenterM + 0.15);
              const magMax =
                st.playerLaneSideDir < 0
                  ? Math.min(edgeSafeMax, st.corridorCenterM - 0.15)
                  : edgeSafeMax;
              if (magMax >= magMin) {
                this.findMagneticSlotLane(
                  rank,
                  count,
                  st,
                  magMin,
                  magMax,
                  sideOuterTargetM,
                  st.playerLaneSideDir
                );
                if (this.magneticSlotResult.found) {
                  candCount = this.pushCandidate(
                    candCount,
                    this.magneticSlotResult.laneM,
                    null,
                    0,
                    minLane,
                    maxLane
                  );
                }
              }
            }
          } else if (
            st.isPlayer &&
            st.playerJustCenteredTimerSec > 0 &&
            st.tetheredTeammateId === null &&
            st.surgeSlipTimerSec <= 0 &&
            !st.isInActiveSprintTrain &&
            !st.isActivelyChasing
          ) {
            this.findMagneticSlotLane(rank, count, st, envMin, envMax, bandCenter, 0);
            if (this.magneticSlotResult.found) {
              candCount = this.pushCandidate(
                candCount,
                this.magneticSlotResult.laneM,
                null,
                0,
                minLane,
                maxLane
              );
            }
          }

          const isCommittedOutsideMover = st.committedOutsideMoveUp;
          if (st.isMovingUp && st.playerLaneSideDir === 0) {
            if (Math.abs(st.lookaheadCornerCurv) > 0.0025 && candCount < MAX_DRAFT_CANDIDATES) {
              const outsideDir = st.lookaheadCornerCurv > 0 ? -1 : 1;
              const outsideGutterLane = clamp(
                st.corridorCenterM + outsideDir * st.corridorHalfSpanM * 0.84,
                edgeSafeMin,
                edgeSafeMax
              );
              candCount = this.pushCandidate(candCount, outsideGutterLane, null, 0, minLane, maxLane);
            } else if (isCommittedOutsideMover && hasOpenLeftCorridor) {
              // Dedicated straight open-left passing corridor (~0.85m and ~1.55m outside flank);
              // never offer a pinched right-curb gutter that traps riders against the edge.
              const openLeftInner = clamp(envMin - 0.85, edgeSafeMin + 0.18, envMin - 0.45);
              const openLeftOuter = clamp(envMin - 1.55, edgeSafeMin + 0.18, envMin - 0.45);
              candCount = this.pushCandidate(candCount, openLeftInner, null, 0, minLane, maxLane);
              if (Math.abs(openLeftOuter - openLeftInner) > 0.25) {
                candCount = this.pushCandidate(candCount, openLeftOuter, null, 0, minLane, maxLane);
              }
              if (hasOpenRightCorridor) {
                const gutterR = clamp(envMax + 0.72, edgeSafeMin, edgeSafeMax);
                candCount = this.pushCandidate(candCount, gutterR, null, 0, minLane, maxLane);
              }
            } else {
              const gutterL = clamp(envMin - (isCommittedOutsideMover ? 0.75 : 0.55), edgeSafeMin, edgeSafeMax);
              candCount = this.pushCandidate(candCount, gutterL, null, 0, minLane, maxLane);
              if (hasOpenRightCorridor) {
                const gutterR = clamp(envMax + (isCommittedOutsideMover ? 0.75 : 0.55), edgeSafeMin, edgeSafeMax);
                candCount = this.pushCandidate(candCount, gutterR, null, 0, minLane, maxLane);
              }
            }
          }

          if (escortSeekActive && st.playerLaneSideDir === 0) {
            candCount = this.pushCandidate(
              candCount,
              escortSeekLaneM,
              null,
              0,
              minLane,
              maxLane,
              -1,
              0
            );
          }

          // Direct wheels of up to 8 nearest upstream riders (strict single-file normally, slight echelon stagger only in crosswinds).
          // Non-train riders never target an intermediate wheel inside an active sprint train that already has a trailing train teammate.
          for (let k = 0; k < nearestCount && candCount < MAX_DRAFT_CANDIDATES; k++) {
            const uIdx = this.nearestUpIdx[k];
            const up = this.activeStates[uIdx]!;
            if (
              (up.hasTrailingTrainTeammate && up.teamKey !== st.teamKey) ||
              (up.hasTrailingChasePacelineMate && !st.isInActiveChasePaceline) ||
              (up.hasTrailingTetheredPlayer && !st.isPlayer) ||
              (shouldReleaseMovingUpWheel(st, up) &&
                (up.laneM < envMin - 0.10 || up.laneM > envMax + 0.10))
            ) {
              continue;
            }
            const upGap = this.nearestUpGap[k];
            const echelonLaneShift = echelonActive
              ? clamp(Math.max(0.35, upGap) * safeCrosswindSkew, -0.55, 0.55)
              : 0;
            const curvedWheelLane =
              cornerCurveTrackBlend > 0.05 && st.cornerSeverity > 0.04
                ? up.laneM +
                  (computeCurvedWheelTrackLane(up, st, 3.2, edgeSafeMin, edgeSafeMax) - up.laneM) *
                    cornerCurveTrackBlend
                : up.laneM;
            const bendLeadShift =
              st.cornerSeverity > 0.14 && !st.isNeutralized
                ? clamp(up.targetLaneM - up.laneM, -0.95, 0.95) *
                  clamp(st.cornerSeverity * 0.55, 0, 0.50) *
                  (1 - cornerCurveTrackBlend * 0.65)
                : 0;
            const optimalWheelLane = curvedWheelLane + bendLeadShift + echelonLaneShift;
            const isWorkAhead =
              archCode === ARCHETYPE_CODE_PACELINE && uIdx === st.workingAheadIdx ? 1 : 0;
            const isProtectTarget = uIdx === st.protectTargetIdx;
            const isLeaderForSecondWheel =
              (st.rankFromFront <= 2 || st.groupPosition <= 2) &&
              (uIdx === frontPullerIdx || up.isPulling || up.isAttacking || up.isChasing);
            const candWheelLane =
              st.playerLaneSideDir !== 0 ||
              st.isMovingUp ||
              isWorkAhead ||
              isLeaderForSecondWheel ||
              isProtectTarget ||
              st.cornerSeverity > 0.10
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
            // If this rear wheel is already owned by another rider and >=2 files or crosswind
            // echelons are active, offer an adjacent staggered column (~0.90m) cleanly.
            const wheelOwnerIdx =
              PACK_TUNING.wheelClaimContentionPenalty > 0.001
                ? this.wheelClaimOwnerIdx[uIdx]
                : -1;
            if (
              wheelOwnerIdx >= 0 &&
              wheelOwnerIdx !== st.activeIdx &&
              !isWorkAhead &&
              candCount < MAX_DRAFT_CANDIDATES
            ) {
              const ownerSt = this.activeStates[wheelOwnerIdx];
              if (st.targetFiles >= 2.0 || echelonActive) {
                const adjSide: -1 | 1 =
                  echelonActive && Math.abs(safeCrosswindSkew) > 0.05
                    ? safeCrosswindSkew >= 0
                      ? 1
                      : -1
                    : ownerSt && st.laneM < ownerSt.laneM - 0.04
                    ? -1
                    : ownerSt && st.laneM > ownerSt.laneM + 0.04
                    ? 1
                    : st.slotFrac >= 0
                    ? 1
                    : -1;
                const staggeredLane = clamp(
                  candWheelLane + adjSide * 0.90,
                  edgeSafeMin,
                  edgeSafeMax
                );
                candCount = this.pushCandidate(
                  candCount,
                  staggeredLane,
                  null,
                  0,
                  minLane,
                  maxLane
                );
              } else if (ownerSt && ownerSt.visualDistM > st.visualDistM + 1.1) {
                candCount = this.pushCandidate(
                  candCount,
                  clamp(ownerSt.laneM, edgeSafeMin, edgeSafeMax),
                  ownerSt.riderKey,
                  0,
                  minLane,
                  maxLane,
                  wheelOwnerIdx
                );
              }
            }
          }

          if (useCalmPass1Heuristics || (isDraftingOrCruising && st.sprintTrainStatus === 'IDLE')) {
            // Stable anchors before pairwise midpoints so midpoints never evict them in non-train drafting states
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
                  maxLane,
                  -1,
                  1
                );
              }
            }
          } else {
            // Choke / high-tension active maneuver / train: midpoint-first candidate order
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
                  maxLane,
                  -1,
                  1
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
          const useLocalCruiseChannel =
            st.isDraftRole &&
            !st.isAttacking &&
            !st.isSprinting &&
            !st.isMovingUp &&
            !st.activeDutyFilterActive &&
            st.sprintTrainStatus === 'IDLE' &&
            (!st.isPlayer || st.playerLaneSideDir === 0);
          const relaxLocalCruiseChannel =
            !useLocalCruiseChannel ||
            st.laneM < envMin ||
            st.laneM > envMax ||
            st.cornerSeverity > 0.20 ||
            (st.cornerSeverity > 0.06 && fastLineBlendPass2 > 0.20);
          const localCruiseMin = relaxLocalCruiseChannel
            ? minLane
            : Math.max(minLane, st.laneM - 1.15);
          const localCruiseMax = relaxLocalCruiseChannel
            ? maxLane
            : Math.min(maxLane, st.laneM + 1.15);
          const applyCruiseChannelPenalty = useLocalCruiseChannel && !relaxLocalCruiseChannel;
          const travelScale = st.rankFromFront <= 2 || st.groupPosition <= 2 ? 0.03 : 0.05;

          for (let c = 0; c < candCount; c++) {
            const candLane = this.candidateLanes[c];
            if (
              c > 0 &&
              !relaxLocalCruiseChannel &&
              (candLane < localCruiseMin - 1e-4 || candLane > localCruiseMax + 1e-4)
            ) {
              continue;
            }
            const candLeaderId = this.candidateLeaderIds[c];
            const isWorkAhead = this.candidateIsWorkingAhead[c] === 1;

            let maxWake = 0;
            let restExposure = 1.0;
            let leftFlank = 0;
            let rightFlank = 0;
            let candTopWakeKey: string | null = null;
            let candTopWakeIdx = -1;

            for (let u = 0; u < localUpCount; u++) {
              const upIdx = this.localUpIndices[u];
              const up = this.activeStates[upIdx]!;
              const refUpLane =
                cornerCurveTrackBlend > 0.05 && st.cornerSeverity > 0.04
                  ? this.localUpLane[u] +
                    (computeCurvedWheelTrackLane(up, st, 3.2, edgeSafeMin, edgeSafeMax) -
                      this.localUpLane[u]) *
                      cornerCurveTrackBlend
                  : this.localUpLane[u];
              const signedLat = refUpLane - candLane + this.localUpGap[u] * safeCrosswindSkew;
              const absLat = signedLat < 0 ? -signedLat : signedLat;
              if (absLat > 3.2) continue;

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
              frontalGate *
              wakeParams.flankShelterScale *
              (0.045 * leftFlank + 0.045 * rightFlank + 0.03 * minFlank);

            const candLeadIdx = this.candidateLeaderIndices[c];
            const candLeadSt = candLeadIdx >= 0 ? this.activeStates[candLeadIdx] : null;
            const candLeadAheadReady =
              candLeadSt !== null &&
              candLeadSt.visualDistM - st.visualDistM >= BIKE_LENGTH + 0.05;

            const tunedHardCoreLat = PACK_TUNING.hardCoreLatM;
            const tunedSoftBufferLat = Math.max(tunedHardCoreLat + 0.08, PACK_TUNING.softBufferLatM);
            const wheelClaimPen = PACK_TUNING.wheelClaimContentionPenalty;
            const allowWheelClaimDeconflict =
              wheelClaimPen > 0.001 &&
              archCode !== ARCHETYPE_CODE_PACELINE &&
              !st.isNeutralized &&
              !st.isSprinting &&
              !st.isAttacking &&
              !st.effectiveRotatingOff &&
              st.surgeSlipTimerSec <= 0 &&
              !st.isMovingUp &&
              st.playerLaneSideDir === 0 &&
              st.protectTargetKey === null &&
              !escortSeekActive;
            let overlapPenalty = 0;
            let wheelClaimPenalty = 0;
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
              const dDistPeer = peer.visualDistM - st.visualDistM;
              const absDDistPeer = dDistPeer < 0 ? -dDistPeer : dDistPeer;
              const dLatPeer = Math.abs(peer.laneM - candLane);
              const peerSoftLat =
                st.isFirstPersonFocus || peer.isFirstPersonFocus
                  ? Math.max(FIRST_PERSON_MIN_LAT_M, tunedSoftBufferLat)
                  : tunedSoftBufferLat;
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
                if (dLatPeer < tunedHardCoreLat) {
                  overlapPenalty +=
                    (0.55 + 0.85 * (1 - dLatPeer / tunedHardCoreLat)) * peerScale;
                } else {
                  const selfHasPriority =
                    st.isMovingUp ||
                    st.isAttacking ||
                    st.isChasing ||
                    st.isSprinting ||
                    st.playerLaneSideDir !== 0;
                  const softT =
                    1 -
                    (dLatPeer - tunedHardCoreLat) /
                      Math.max(0.05, peerSoftLat - tunedHardCoreLat);
                  const isOutsideBandNow =
                    isDraftingOrCruising && (st.laneM < envMin - 0.06 || st.laneM > envMax + 0.06);
                  const baseSoftPen =
                    useCalmPass1Heuristics && !isOutsideBandNow ? 0.55 : 0.34;
                  overlapPenalty +=
                    baseSoftPen *
                    softT *
                    peerScale *
                    (selfHasPriority ? (baseSoftPen === 0.34 ? 0.35 : 0.18) : 1.0);
                }
              }

              // Soft converging-lane deferral: if an abreast/slightly-ahead peer is already steering
              // into the same lane, score a separate wheelClaimPenalty without corrupting physical overlapPenalty.
              if (allowWheelClaimDeconflict && absDDistPeer < 1.65 && dLatPeer >= peerSoftLat) {
                const peerHasPriority =
                  dDistPeer > 0.12 ||
                  (absDDistPeer <= 0.12 &&
                    (Math.abs(peer.laneM - candLane) < Math.abs(st.laneM - candLane) - 0.08 ||
                      (Math.abs(Math.abs(peer.laneM - candLane) - Math.abs(st.laneM - candLane)) <= 0.08 &&
                        peer.seed < st.seed)));
                if (peerHasPriority) {
                  const dTargetLat = Math.abs(peer.targetLaneM - candLane);
                  if (dTargetLat < peerSoftLat) {
                    const convT = 1 - dTargetLat / Math.max(0.1, peerSoftLat);
                    wheelClaimPenalty += wheelClaimPen * 0.55 * convT;
                  }
                }
              }
            }

            // O(1) wheel-claim de-confliction: if another rider ahead or abreast already owns this
            // target wheel, nudge trailing/lower-priority riders onto an adjacent or closer wheel.
            if (allowWheelClaimDeconflict) {
              const targetLeadIdx = candLeadIdx >= 0 ? candLeadIdx : candTopWakeIdx;
              if (targetLeadIdx >= 0 && targetLeadIdx < count) {
                const ownerIdx = this.wheelClaimOwnerIdx[targetLeadIdx];
                if (ownerIdx >= 0 && ownerIdx !== st.activeIdx) {
                  const ownerSt = this.activeStates[ownerIdx]!;
                  const targetLeadSt = this.activeStates[targetLeadIdx]!;
                  const ownerGapToLead =
                    targetLeadSt.visualDistM - ownerSt.visualDistM - BIKE_LENGTH;
                  const canStealWheel =
                    st.visualDistM > ownerSt.visualDistM + 0.08 &&
                    ownerGapToLead >= WHEEL_LOCK_3D_GAP_STEAL_M;
                  if (!canStealWheel) {
                    const dOwnerDist = ownerSt.visualDistM - st.visualDistM;
                    const absOwnerDist = dOwnerDist < 0 ? -dOwnerDist : dOwnerDist;
                    if (absOwnerDist < 1.95) {
                      // Abreast contention: only penalize the lower-priority claimant
                      const ownerPriority =
                        dOwnerDist > 0.12 ||
                        (absOwnerDist <= 0.12 &&
                          (Math.abs(ownerSt.laneM - candLane) < Math.abs(st.laneM - candLane) - 0.06 ||
                            (Math.abs(Math.abs(ownerSt.laneM - candLane) - Math.abs(st.laneM - candLane)) <= 0.06 &&
                              ownerSt.seed < st.seed)));
                      if (ownerPriority) {
                        const proxFactor = clamp(1 - absOwnerDist / 1.95, 0.4, 1.0);
                        const effWheelClaimPen = Math.max(wheelClaimPen, 0.52);
                        wheelClaimPenalty += effWheelClaimPen * proxFactor;
                      }
                    } else if (
                      dOwnerDist >= 1.95 &&
                      ownerSt.visualDistM < targetLeadSt.visualDistM - 0.5 &&
                      Math.abs(ownerSt.laneM - candLane) > 0.55
                    ) {
                      // Reaching diagonally past an upstream claimant instead of slotting behind them
                      const effWheelClaimPen = Math.max(wheelClaimPen, 0.52);
                      wheelClaimPenalty += effWheelClaimPen * 0.65;
                    }
                  }
                }
              }
            }

            const isMovingTowardCornerLine =
              !st.isNeutralized &&
              st.cornerSeverity > 0.15 &&
              Math.abs(candLane - cornerGoalLaneM) < Math.abs(st.laneM - cornerGoalLaneM) - 0.15;
            const bendTravelRelief = isMovingTowardCornerLine
              ? 1 - 0.65 * clamp(st.cornerSeverity, 0, 1)
              : 1.0;
            const travelPenalty =
              (st.playerLaneSideDir !== 0
                ? 0.01 * Math.abs(candLane - st.laneM)
                : applyCruiseChannelPenalty
                ? 0.22 * Math.abs(candLane - st.laneM)
                : travelScale * Math.abs(candLane - st.laneM)) * bendTravelRelief;

            let bonus = 0;
            if (st.playerLaneSideDir === 0) {
              if (
                c === 0 &&
                (isDraftingOrCruising || st.isBotErgRacePack) &&
                (useCalmPass1Heuristics || st.isBotErgRacePack || cornerCalmFactor >= 0.5) &&
                !st.isMovingUp &&
                !st.isAttacking &&
                !st.isChasing &&
                !st.isSprinting &&
                !st.isInActiveSprintTrain &&
                !st.isActivelyChasing &&
                !st.activeDutyFilterActive &&
                st.surgeSlipTimerSec <= 0 &&
                st.passTargetId === null
              ) {
                bonus += st.isBotErgRacePack ? 0.16 : 0.11;
              }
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
                bonus += 0.08;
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
            const escortSeekBonus = escortSeekActive
              ? escortSeekWeight * Math.max(0, 1 - Math.abs(candLane - escortSeekLaneM) / 2.4)
              : 0;

            // Racing-line adherence pull in bends:
            // Blends each rider's parallel arc cleanly onto the shared ideal racing line as bend
            // severity & bendCompressionStrength rise, scaled by PACK_TUNING.racingLineAdherence.
            const isLockedCornerWheelCand =
              st.cornerSeverity > 0.10 &&
              candLeaderId !== null &&
              (candLeaderId === st.wheelLockLeaderId || candLeaderId === st.draftLeaderId);
            const racingArcDraftFade =
              frontalWake >= 0.14 && fastLineBlendPass2 > 0
                ? 1 - 0.50 * fastLineBlendPass2
                : 1;
            const racingLineBonus =
              st.cornerSeverity > 0.01
                ? st.cornerSeverity *
                  PACK_TUNING.racingLineAdherence *
                  (isLockedCornerWheelCand ? 0.55 : racingArcDraftFade) *
                  Math.max(0, 1 - Math.abs(candLane - cornerGoalLaneM) / 2.6)
                : 0;
            const fastWheelFollowBonus =
              st.cornerSeverity > 0.02 &&
              cornerCurveTrackBlend > 0.15 &&
              candLeaderId !== null &&
              frontalWake >= 0.12
                ? (isLockedCornerWheelCand ? 0.24 : 0.11) * cornerCurveTrackBlend
                : 0;

            let envPenalty = 0;
            const cornerParallelExempt =
              st.cornerSeverity > 0.10 &&
              (hasInsideCornerPeer ||
                isLockedCornerWheelCand ||
                Math.abs(candLane - cornerGoalLaneM) <= 0.65);
            if (
              isDraftingOrCruising &&
              !(archCode === ARCHETYPE_CODE_PACELINE && isWorkAhead) &&
              !cornerParallelExempt
            ) {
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
              const fastOutsideAtten =
                !st.isAttacking && !st.isSprinting ? 1 - 0.65 * fastLineBlendPass2 : 1;
              cornerOutsideBonus = outsideNorm * 0.20 * cornerBias * fastOutsideAtten;
            } else if (isCommittedOutsideMover && hasOpenLeftCorridor) {
              // Strong, predictable open-left corridor commitment until final sprint launch:
              // stay smoothly outside the pack flank (~0.5–1.6m clear) and never dive into the
              // dead-end right curb gutter or sawtooth back into interior pack wheels.
              if (candLane <= envMin - 0.40) {
                cornerOutsideBonus = 1.25 - Math.abs(candLane - (envMin - 0.90)) * 0.14;
              } else if (candLane <= envMin - 0.10) {
                cornerOutsideBonus = 0.72;
              } else if (candLane > envMax + 0.05 && !hasOpenRightCorridor) {
                cornerOutsideBonus = -0.95;
              } else {
                // Smooth leftward gradient while easing out of the pack toward the open corridor
                cornerOutsideBonus = clamp((envMax - candLane) / Math.max(0.8, envMax - envMin), 0, 1) * 0.35;
              }
            } else if (isCommittedOutsideMover) {
              if (candLane <= envMin - 0.35) {
                cornerOutsideBonus = 0.55;
              } else if (candLane >= envMax + 0.35 && hasOpenRightCorridor) {
                cornerOutsideBonus = 0.35;
              }
            }

            let sidePreferenceBonus = 0;
            let playerSteerBlockerPenalty = 0;
            if (st.playerLaneSideDir !== 0) {
              const sideNorm = clamp(
                ((candLane - st.corridorCenterM) * st.playerLaneSideDir) /
                  Math.max(0.5, st.corridorHalfSpanM),
                -1,
                1
              );
              sidePreferenceBonus += sideNorm >= 0 ? sideNorm * 1.65 : sideNorm * 1.05;
              if (st.playerLaneSideDir < 0 && hasOpenLeftCorridor && candLane <= envMin - 0.35) {
                sidePreferenceBonus += 0.35;
              }
              // When the player explicitly steers Left/Right to move up and around, penalize
              // lanes directly blocked by a slower rider ahead so they glide cleanly around.
              for (let u = 0; u < localUpCount; u++) {
                const upGap = this.localUpGap[u];
                if (upGap > 6.5) continue;
                const up = this.activeStates[this.localUpIndices[u]]!;
                if (up.speedMps <= st.speedMps + 0.25 && Math.abs(this.localUpLane[u] - candLane) < 0.65) {
                  const prox = clamp(1 - upGap / 6.5, 0.2, 1.0);
                  const pen = 0.85 * prox;
                  if (pen > playerSteerBlockerPenalty) playerSteerBlockerPenalty = pen;
                }
              }
            }

            let trainIntrusionPenalty = 0;
            const glueCfg = PELOTON_POSITIONING_CONFIG.protectedLeaderGlue;
            if (
              (hasActiveSprintTrainRider || hasTetheredPlayer || this.hasProtectedLeaderPocket) &&
              st.playerLaneSideDir === 0
            ) {
              for (let u = 0; u < localUpCount; u++) {
                const up = this.activeStates[this.localUpIndices[u]]!;
                if (
                  hasActiveSprintTrainRider &&
                  this.localUpGap[u] <= 3.8 &&
                  up.hasTrailingTrainTeammate &&
                  up.teamKey !== st.teamKey
                ) {
                  const dLatTrain = Math.abs(up.laneM - candLane);
                  if (dLatTrain < 0.76) {
                    const pen = (1 - dLatTrain / 0.76) * 0.75;
                    if (pen > trainIntrusionPenalty) trainIntrusionPenalty = pen;
                  }
                }
                if (
                  hasTetheredPlayer &&
                  !st.isPlayer &&
                  this.localUpGap[u] <= tetherCfg.noCutInMaxGapM &&
                  up.hasTrailingTetheredPlayer
                ) {
                  const dLatTether = Math.abs(up.laneM - candLane);
                  if (dLatTether < 0.76) {
                    const pen = (1 - dLatTether / 0.76) * tetherCfg.noCutInPenalty;
                    if (pen > trainIntrusionPenalty) trainIntrusionPenalty = pen;
                  }
                }
                if (
                  this.hasProtectedLeaderPocket &&
                  up.hasTrailingProtectedLeader &&
                  up.teamKey !== st.teamKey
                ) {
                  const pilotPocketCfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
                  const pocketMaxGap = up.isPilotingLeader
                    ? pilotPocketCfg.noCutInMaxGapM
                    : glueCfg.noCutInMaxGapM;
                  if (this.localUpGap[u] <= pocketMaxGap) {
                    const pocketLatW = up.isPilotingLeader ? 0.96 : 0.82;
                    const pocketPenScale = up.isPilotingLeader
                      ? pilotPocketCfg.noCutInPenalty
                      : glueCfg.noCutInPenalty;
                    const dLatGlue = Math.abs(up.laneM - candLane);
                    if (dLatGlue < pocketLatW) {
                      const pen = (1 - dLatGlue / pocketLatW) * pocketPenScale;
                      if (pen > trainIntrusionPenalty) trainIntrusionPenalty = pen;
                    }
                  }
                }
              }
            }

            this.candidateFrontalWake[c] = frontalWake;
            this.candidateOverlap[c] = overlapPenalty;

            // Committed outside AI movers ignore interior pack wake so they don't dive back
            // inside between passes. Steering players get light opportunistic draft-seeking
            // along their chosen side without locking onto slow interior wheels.
            const effectiveWakeScore =
              st.playerLaneSideDir !== 0
                ? playerSteerBlockerPenalty > 0.1
                  ? 0
                  : Math.min(frontalWake, 0.30) * 0.45
                : isCommittedOutsideMover && hasOpenLeftCorridor && candLane >= envMin - 0.10
                ? frontalWake * 0.20
                : frontalWake;
            const effectivePocketBonus =
              st.playerLaneSideDir !== 0
                ? 0
                : isCommittedOutsideMover && hasOpenLeftCorridor && candLane >= envMin - 0.10
                ? pocketBonus * 0.20
                : pocketBonus;

            const score =
              effectiveWakeScore +
              effectivePocketBonus +
              bonus +
              escortSeekBonus +
              racingLineBonus +
              fastWheelFollowBonus +
              cornerOutsideBonus +
              sidePreferenceBonus -
              playerSteerBlockerPenalty -
              overlapPenalty -
              wheelClaimPenalty -
              travelPenalty -
              envPenalty -
              trainIntrusionPenalty;

            if (c === 0) {
              fallbackLaneCandIdx = 0;
              fallbackLaneScore = score;
              fallbackLaneOverlap = overlapPenalty;
            }
            if (st.draftLeaderId !== null) {
              if (
                candLeaderId === st.draftLeaderId &&
                Math.abs(st.draftLeaderOffsetM) <= 0.12
              ) {
                currentWheelCandIdx = c;
                currentWheelScore = score;
                currentWheelOverlap = overlapPenalty;
              } else if (
                (candTopWakeKey === st.draftLeaderId || candLeaderId === st.draftLeaderId) &&
                Math.abs(candLane - st.targetLaneM) <= 0.30 &&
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

          const wdCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
          const isCalmBotErgWake =
            st.isBotErgRacePack &&
            !st.isPlayer &&
            !st.isMovingUp &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            st.passTargetId === null &&
            cornerCalmFactor >= 0.5;
          // Keep straight-line peloton wheel discipline active for passive drafting cruisers
          // across all race phases (including tense 2–3 km climb approaches) so interior riders
          // hold steady laminar slots instead of nervous wake-hunting.
          const isHighSpeedRibbonBand = st.speedMps >= 13.9 && envMax - envMin <= 1.45;
          const isStraightDisciplinePeloton =
            !isCalmBotErgWake &&
            !isHighSpeedRibbonBand &&
            archCode === ARCHETYPE_CODE_PELOTON &&
            !st.isNeutralized &&
            isDraftingOrCruising &&
            !escortSeekActive &&
            !st.isMovingUp &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            !st.isInActiveSprintTrain &&
            !st.isActivelyChasing &&
            !st.activeDutyFilterActive &&
            st.surgeSlipTimerSec <= 0 &&
            st.playerLaneSideDir === 0 &&
            st.passTargetId === null &&
            cornerCalmFactor >= 0.5;
          const roleCfg = PELOTON_POSITIONING_CONFIG.roleCruising;
          const isShieldingLeader = st.isHoldingLeaderNose || st.hasTrailingProtectedLeader;
          const isCalmDomestique = st.isDomestiqueRole && !st.isPlayer;
          const windToleranceMinWake = isShieldingLeader
            ? 0.0
            : isCalmDomestique
            ? roleCfg.domestiqueWindToleranceMinWake
            : st.isLeaderRole
            ? roleCfg.leaderWindToleranceMinWake
            : isStraightDisciplinePeloton
            ? wdCfg.pelotonStraightHoldMinWake
            : 0.18;

          const curFrontalWake = curCandIdx >= 0 ? this.candidateFrontalWake[curCandIdx] : 0;
          const bestFrontalWake = this.candidateFrontalWake[bestCandIdx];
          const bestOverlap = this.candidateOverlap[bestCandIdx];
          const escapingOpenWind =
            !isCalmBotErgWake &&
            windToleranceMinWake > 0 &&
            (isStraightDisciplinePeloton
              ? curFrontalWake < windToleranceMinWake &&
                bestFrontalWake >= Math.max(DRAFT_SEEK_MIN_THRESHOLD, curFrontalWake + 0.14) &&
                bestOverlap < 0.35 &&
                (st.laneTargetCooldownSec <= 0 ||
                  curFrontalWake < (isCalmDomestique ? 0.04 : 0.14))
              : curFrontalWake < windToleranceMinWake &&
                bestFrontalWake >= curFrontalWake + 0.10 &&
                bestOverlap < 0.35 &&
                (st.laneTargetCooldownSec <= 0 ||
                  curFrontalWake < (isCalmDomestique ? 0.04 : 0.08)));
          const softBandUrgentMargin = isHighSpeedRibbonBand
            ? 0.14
            : isCalmBotErgWake || isStraightDisciplinePeloton
            ? 0.52
            : 0.18;
          const isOutsideSoftBand =
            isDraftingOrCruising &&
            (st.laneM < envMin - softBandUrgentMargin || st.laneM > envMax + softBandUrgentMargin) &&
            this.candidateLanes[bestCandIdx] >= envMin - 0.02 &&
            this.candidateLanes[bestCandIdx] <= envMax + 0.02 &&
            bestOverlap < 0.35 &&
            (st.laneTargetCooldownSec <= 0 || isHighSpeedRibbonBand);
          const isUrgentOverride =
            st.playerLaneSideDir !== 0 ||
            st.isAttacking ||
            st.isChasing ||
            st.isSprinting ||
            st.passTargetId !== null ||
            prevLeaderRotatedOff ||
            escapingOpenWind ||
            isOutsideSoftBand;
          const curLaneFrontalWake = this.candidateFrontalWake[0];
          const curLaneOverlap = this.candidateOverlap[0];
          const holdBotErgStraightColumn =
            isCalmBotErgWake &&
            !prevLeaderRotatedOff &&
            curLaneOverlap < 0.45 &&
            st.laneM >= envMin - 0.22 &&
            st.laneM <= envMax + 0.22;
          const holdLineMinWake = isShieldingLeader
            ? 0.0
            : isCalmDomestique
            ? roleCfg.domestiqueWindToleranceMinWake
            : DRAFT_SEEK_MIN_THRESHOLD;
          const holdCurrentLaneForDraft =
            st.playerLaneSideDir === 0 &&
            !(isHighSpeedRibbonBand && isOutsideSoftBand) &&
            (holdBotErgStraightColumn ||
              (canHoldDraftLine &&
                !prevLeaderRotatedOff &&
                curLaneOverlap < 0.35 &&
                curLaneFrontalWake >= holdLineMinWake));

          // Pillar 8: Front-and-back wind slot survey — when exposed in open wind and blocked
          // laterally from escaping forward, survey slightly behind for an open sheltered pocket
          // behind a side-by-side wall so we hold straight and ease back gently into draft.
          const canSurveyWindEaseBack =
            !isCalmBotErgWake &&
            !isShieldingLeader &&
            isDraftingOrCruising &&
            !escortSeekActive &&
            !st.isMovingUp &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            !st.isInActiveSprintTrain &&
            !st.isActivelyChasing &&
            !st.activeDutyFilterActive &&
            st.surgeSlipTimerSec <= 0 &&
            st.playerLaneSideDir === 0 &&
            st.passTargetId === null &&
            cornerCalmFactor >= 0.5 &&
            windToleranceMinWake > 0 &&
            curFrontalWake < windToleranceMinWake &&
            !escapingOpenWind;

          const windEaseBackFound =
            canSurveyWindEaseBack &&
            this.hasOpenShelteredPocketBehind(st, rank, count, minLane, maxLane);
          st.windSlotEaseBackActive = windEaseBackFound;

          if (holdCurrentLaneForDraft || windEaseBackFound) {
            bestCandIdx = 0;
            bestCandWakeLeaderKey =
              this.candidateTopWakeKeys[0] ??
              this.candidateLeaderIds[0] ??
              st.draftLeaderId;
            st.isHoldingDraftLine = true;
          } else {
            st.isHoldingDraftLine = false;
            // Corner Lane-Lock: when |κ| > 0.008 rad/m, suppress non-emergency WAKE_DRAFT_LOCK
            // target flips so riders hold their committed corner line instead of hunting wheels.
            // On fast descents / strung-out ribbons, let exposed or wide riders drop in onto the
            // shared outside->apex->exit wheel track instead of freezing out in the wind.
            const hasCollisionOnCur = curCandIdx >= 0 && curCandOverlap >= 0.55;
            const curLineErrM = Math.abs(st.laneM - cornerGoalLaneM);
            const bestLineErrM = Math.abs(this.candidateLanes[bestCandIdx] - cornerGoalLaneM);
            const cornerNeedsRacingLineCorrection =
              !st.isNeutralized &&
              !hasInsideCornerPeer &&
              st.cornerSeverity > 0.14 &&
              bestOverlap < 0.45 &&
              curLineErrM > 0.70 &&
              bestLineErrM < curLineErrM - 0.28;
            const fastCornerNeedsShelterOrLine =
              !st.midApexFileFreeze &&
              (cornerNeedsRacingLineCorrection ||
                (fastLineBlendPass2 > 0.25 &&
                  !hasInsideCornerPeer &&
                  bestOverlap < 0.45 &&
                  ((curFrontalWake < 0.14 &&
                    (bestFrontalWake >= Math.max(0.14, curFrontalWake + 0.08) ||
                      bestLineErrM < curLineErrM - 0.35)) ||
                    (curLineErrM > 1.25 && bestLineErrM < curLineErrM - 0.45))));
            const cornerSuppressesWakeFlip =
              (st.cornerLaneLocked || st.cornerPassGateHoldSec > 0) &&
              st.playerLaneSideDir === 0 &&
              !st.effectiveRotatingOff &&
              !hasCollisionOnCur &&
              !prevLeaderRotatedOff &&
              !fastCornerNeedsShelterOrLine &&
              !st.isSprinting &&
              !st.isAttacking;
            if (
              cornerSuppressesWakeFlip &&
              this.frameCounter > 1 &&
              st.hasRenderedOnce &&
              curCandIdx >= 0 &&
              bestCandIdx !== curCandIdx
            ) {
              bestCandIdx = curCandIdx;
              bestCandWakeLeaderKey =
                this.candidateTopWakeKeys[curCandIdx] ??
                this.candidateLeaderIds[curCandIdx] ??
                st.draftLeaderId;
            } else if (
              this.frameCounter > 1 &&
              st.hasRenderedOnce &&
              curCandIdx >= 0 &&
              bestCandIdx !== curCandIdx &&
              !isUrgentOverride
            ) {
              const isAbandoningWheelForMidpoint =
                currentWheelCandIdx >= 0 &&
                curCandIdx === currentWheelCandIdx &&
                this.candidateIsMidpoint[bestCandIdx] === 1;
              const roleSwitchBonus =
                isCalmDomestique && !escortSeekActive
                  ? roleCfg.domestiqueWindSwitchMarginBonus
                  : 0;
              const climbSteadyBlend =
                !st.isMovingUp && !escortSeekActive && st.playerLaneSideDir === 0
                  ? computeSteepClimbSteadyBlend(st)
                  : 0;
              const rawBaseSwitchMargin = isCalmBotErgWake
                ? wdCfg.botErgMinScoreGain
                : isStraightDisciplinePeloton
                ? wdCfg.pelotonCalmMinScoreGain
                : WHEEL_LOCK_MIN_SCORE_GAIN;
              const climbMarginFloor =
                rawBaseSwitchMargin +
                (wdCfg.pelotonCalmMinScoreGain - rawBaseSwitchMargin) * climbSteadyBlend;
              const baseSwitchMargin =
                Math.max(rawBaseSwitchMargin, climbMarginFloor) + roleSwitchBonus;
              const requiredMargin = isAbandoningWheelForMidpoint
                ? Math.max(baseSwitchMargin, calmCfg.midpointAbandonDirectWheelMargin)
                : baseSwitchMargin;
              const isEscortCloser =
                escortSeekActive &&
                Math.abs(this.candidateLanes[bestCandIdx] - escortSeekLaneM) <
                  Math.abs(st.laneM - escortSeekLaneM) - 0.15 &&
                bestOverlap < 0.35;
              const beatsMargin =
                isEscortCloser || bestScore >= curCandScore + requiredMargin;
              const cooldownReady = st.laneTargetCooldownSec <= 0 || hasCollisionOnCur;
              // Straight-Road Commit Hysteresis for WAKE_DRAFT_LOCK:
              // Require either commit cooldown (0.9s, or up to 2.2s on steep climbs) or >0.35m benefit deadband before flipping direction.
              const proposedLaneDelta = this.candidateLanes[bestCandIdx] - st.targetLaneM;
              const proposedDir: -1 | 0 | 1 =
                proposedLaneDelta > 0.04 ? 1 : proposedLaneDelta < -0.04 ? -1 : 0;
              const isStraightDirFlip =
                !st.cornerLaneLocked &&
                proposedDir !== 0 &&
                st.straightTargetCommitDir !== 0 &&
                proposedDir !== st.straightTargetCommitDir &&
                !hasCollisionOnCur &&
                !prevLeaderRotatedOff;
              const straightFlipAllowed =
                !isStraightDirFlip ||
                st.straightTargetCommitCooldownSec <= 0 ||
                Math.abs(proposedLaneDelta) > STRAIGHT_BENEFIT_DEADBAND_M;
              if (!cooldownReady || !beatsMargin || !straightFlipAllowed) {
                bestCandIdx = curCandIdx;
                bestCandWakeLeaderKey =
                  this.candidateTopWakeKeys[curCandIdx] ??
                  this.candidateLeaderIds[curCandIdx] ??
                  st.draftLeaderId;
              }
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
            st.playerLaneSideDir === 0
          ) {
            const committedDelta = chosenLaneBase - st.targetLaneM;
            const climbCooldownBlend =
              !st.isMovingUp && st.passTargetId === null ? computeSteepClimbSteadyBlend(st) : 0;
            if (!st.cornerLaneLocked && Math.abs(committedDelta) > 0.10) {
              st.straightTargetCommitDir = committedDelta > 0 ? 1 : -1;
              st.straightTargetCommitCooldownSec =
                STRAIGHT_COMMIT_COOLDOWN_SEC + 1.3 * climbCooldownBlend;
            }
            const isCalmSwitchBase =
              (isDraftingOrCruising || st.isBotErgRacePack) &&
              !st.isMovingUp &&
              !st.isAttacking &&
              !st.isChasing &&
              !st.isSprinting &&
              !st.isInActiveSprintTrain &&
              !st.isActivelyChasing &&
              !st.activeDutyFilterActive &&
              st.surgeSlipTimerSec <= 0 &&
              st.passTargetId === null;
            const targetCalmCooldown = st.isBotErgRacePack
              ? wdCfg.botErgCooldownSec
              : isCalmDomestique
              ? Math.max(CALM_LANE_TARGET_COOLDOWN_SEC, roleCfg.domestiqueCalmCooldownSec)
              : st.isLeaderRole && curFrontalWake < roleCfg.leaderWindToleranceMinWake
              ? roleCfg.leaderWindSlotCooldownSec
              : CALM_LANE_TARGET_COOLDOWN_SEC;
            const baseCooldown = isCalmSwitchBase
              ? LANE_TARGET_COOLDOWN_SEC +
                (targetCalmCooldown - LANE_TARGET_COOLDOWN_SEC) * cornerCalmFactor
              : LANE_TARGET_COOLDOWN_SEC;
            const climbCooldownFloor =
              (LANE_TARGET_COOLDOWN_SEC + 2.1 * climbCooldownBlend) * cornerCalmFactor;
            st.laneTargetCooldownSec = Math.max(baseCooldown, climbCooldownFloor);
          }
          if (chosenLeaderKey) {
            if (chosenLeaderKey !== st.draftLeaderId) {
              st.draftLeaderId = chosenLeaderKey;
              st.draftStickTimerSec = LANE_TARGET_COOLDOWN_SEC;
            }
            st.draftLeaderIdx = chosenLeaderIdx;
            const leadStForOff =
              chosenLeaderIdx >= 0 && chosenLeaderIdx < count
                ? this.activeStates[chosenLeaderIdx]
                : this.stateMap.get(chosenLeaderKey);
            if (leadStForOff && leadStForOff.riderKey === chosenLeaderKey) {
              const dLeadOff = leadStForOff.visualDistM - st.visualDistM;
              const echOff = echelonActive
                ? clamp(Math.max(0.15, dLeadOff - BIKE_LENGTH) * safeCrosswindSkew, -0.55, 0.55)
                : 0;
              st.draftLeaderOffsetM = clamp(
                chosenLaneBase - leadStForOff.laneM - echOff,
                -1.25,
                1.25
              );
            } else {
              st.draftLeaderOffsetM = 0;
            }
          } else {
            st.draftLeaderId = null;
            st.draftLeaderIdx = -1;
            st.draftLeaderOffsetM = 0;
          }

          let leadAnticipation = 0;
          if (st.draftLeaderId) {
            const leadSt = this.stateMap.get(st.draftLeaderId);
            if (
              leadSt &&
              leadSt.lastSeenFrame === this.frameCounter &&
              !leadSt.effectiveRotatingOff
            ) {
              const rawLeadVel =
                Math.abs(leadSt.renderLaneVelMps) > 0.14 ? leadSt.renderLaneVelMps : 0;
              leadAnticipation = clamp(rawLeadVel * 0.14, -0.12, 0.12);
            }
          }

          const tightLimit =
            archCode === ARCHETYPE_CODE_PACELINE ? (echelonActive ? 0.04 : 0.02) : 0.05;
          const microOffset =
            st.isBotErgRacePack || (isDraftingOrCruising && cornerCalmFactor >= 0.5)
              ? 0
              : clamp(st.personalBiasM * 0.10, -tightLimit, tightLimit);
          const calmMicroScale =
            (isDraftingOrCruising || st.isBotErgRacePack) &&
            !st.isMovingUp &&
            !st.isAttacking &&
            !st.isChasing &&
            !st.isSprinting &&
            st.passTargetId === null
              ? 1 - cornerCalmFactor
              : 1;
          leadAnticipation *= calmMicroScale;
          let targetBase = chosenLaneBase;
          if (isDraftingOrCruising) {
            const allowOutsideEnv =
              (archCode === ARCHETYPE_CODE_PACELINE && st.pacelineCol === 1) ||
              (archCode === ARCHETYPE_CODE_PACELINE &&
                st.draftLeaderIdx >= 0 &&
                st.draftLeaderIdx === st.workingAheadIdx) ||
              ((st.rankFromFront <= 2 || st.groupPosition <= 2) &&
                st.draftLeaderIdx >= 0 &&
                st.draftLeaderIdx === frontPullerIdx) ||
              (st.draftLeaderIdx >= 0 && st.draftLeaderIdx === st.protectTargetIdx);
            if (!allowOutsideEnv && st.playerLaneSideDir === 0 && !st.isMovingUp) {
              targetBase = clamp(targetBase, envMin, envMax);
            }
          }
          if (holdCurrentLaneForDraft) {
            desiredLane = holdBotErgStraightColumn
              ? clamp(st.laneM, envMin, envMax)
              : clamp(st.laneM, minLane, maxLane);
          } else {
            desiredLane = clamp(
              targetBase + leadAnticipation + microOffset,
              minLane,
              maxLane
            );
          }
        }
        }
      }

      // Force C: Proactive Go-Around Steering & Step-Out Channels (Moving-Up/Push-Through/Pull/Attack/Chase/Sprint)
      const isBotErgAiRider = st.isBotErgRacePack && !st.isPlayer;
      const isBotErgAutoPass = st.isBotErgRacePack && (!st.isPlayer || st.playerLaneSideDir === 0);
      const isSteppingIntoWind =
        (!isBotErgAiRider && st.isPulling) ||
        st.isAttacking ||
        st.isChasing ||
        st.isSprinting ||
        st.isPushingThroughTraffic;
      const isProactiveGoAround = st.isMovingUp || isSteppingIntoWind;
      const maxRetainBehindM = isProactiveGoAround ? 6.2 : 4.5;
      let passTarget: PackRiderSpatialState | null = null;
      let droppedExpiredPassTarget = false;
      if (st.passTargetId !== null) {
        const existing = this.stateMap.get(st.passTargetId);
        const stillSlowerBehindTarget =
          existing !== undefined &&
          !isSteppingIntoWind &&
          st.playerLaneSideDir === 0 &&
          !st.isIntentionalMovingUp &&
          !st.hasBrokenOut &&
          existing.visualDistM - st.visualDistM > 0.6 &&
          st.speedMps <= existing.speedMps - 0.15 &&
          st.accelMps2 <= existing.accelMps2 + 0.02;
        if (
          existing &&
          !stillSlowerBehindTarget &&
          existing.lastSeenFrame === this.frameCounter &&
          st.visualDistM <= existing.visualDistM + 1.8 &&
          st.visualDistM >= existing.visualDistM - maxRetainBehindM
        ) {
          passTarget = existing;
        } else {
          st.passTargetId = null;
          st.passSide = 0;
          droppedExpiredPassTarget = true;
          if (st.draftLeaderId !== null) {
            const prevLead = this.stateMap.get(st.draftLeaderId);
            if (!prevLead || Math.abs(prevLead.laneM - st.laneM) > 1.25) {
              st.draftLeaderId = null;
              st.draftLeaderIdx = -1;
              st.draftStickTimerSec = 0;
              st.forceWakeSearch = true;
            }
          }
        }
      }

      const isPassiveCornerHold =
        !st.isAttacking &&
        !st.isSprinting &&
        !st.isChasing &&
        !st.isIntentionalMovingUp &&
        st.playerLaneSideDir === 0;
      const blockOffLinePassiveCornerPass =
        isPassiveCornerHold &&
        (st.accelMps2 < -0.65 ||
          Math.abs(st.localRoadCurvRadPerM) >= 0.026 ||
          (st.cornerSeverity >= 0.45 && Math.abs(st.laneM - st.idealLineOffsetM) > 1.0));

      if (passTarget === null && !st.effectiveRotatingOff && !blockOffLinePassiveCornerPass) {
        const wdPassCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
        const scanMaxDist = isProactiveGoAround ? BIKE_LENGTH + 4.2 : 4.5;
        const triggerLat = isBotErgAiRider ? 0.64 : isProactiveGoAround ? 0.92 : 0.80;
        const hasExplicitPassIntent =
          st.isAttacking ||
          st.isSprinting ||
          st.isMovingUp ||
          st.isPulling ||
          st.isActivelyChasing ||
          st.isChasing ||
          st.isIntentionalMovingUp ||
          st.hasPlayerSurgeIntent ||
          st.playerLaneSideDir !== 0;
        const gatePassiveDraftPass =
          (st.isDraftRole || (st.isPlayer && st.playerLaneSideDir === 0)) && !hasExplicitPassIntent;
        const hasIndependentMoveUp =
          !droppedExpiredPassTarget ||
          st.isIntentionalMovingUp ||
          st.isChasing ||
          st.hasBrokenOut ||
          st.playerLaneSideDir !== 0 ||
          st.sprintTrainStatus === 'FORMING_TRAIN' ||
          (!st.isBotErgRacePack && st.isPulling && st.rankFromFront > 0) ||
          st.autoMovingUpSurgeTimerSec >= AUTO_MOVING_UP_HOLD_SEC;
        let maxCandSpeedDelta = -Infinity;
        let maxBotErgSpeedDelta = -Infinity;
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
          if (Math.abs(other.laneM - st.laneM) < triggerLat) {
            if (speedDelta > maxCandSpeedDelta) maxCandSpeedDelta = speedDelta;
            if (dLong <= 3.6 && speedDelta > maxBotErgSpeedDelta) maxBotErgSpeedDelta = speedDelta;
          }
          const isPlayerSeekingOuterSide =
            st.playerLaneSideDir !== 0 &&
            (sideOuterTargetM - st.laneM) * st.playerLaneSideDir > 0.35;
          const isEarlyMovingUpAvoidance =
            st.isMovingUp &&
            hasIndependentMoveUp &&
            !st.isWheelLocked &&
            !isBotErgAiRider &&
            (speedDelta >= 0.55 || accelDelta >= 0.22);
          const hasBreakoutSurge = isBotErgAiRider
            ? (other.isBonked && speedDelta >= 0.65 && dLong <= 3.6) ||
              (st.botErgPassCloseSec >= wdPassCfg.botErgPassSustainSec &&
                speedDelta >= wdPassCfg.botErgPassSpeedDeltaMps &&
                dLong <= 3.6)
            : gatePassiveDraftPass
            ? (other.isBonked && speedDelta >= 0.75) ||
              (st.forceCPassCloseSec >= wdPassCfg.pelotonPassivePassSustainSec &&
                speedDelta >= wdPassCfg.pelotonPassivePassSpeedDeltaMps)
            : isSteppingIntoWind ||
              isPlayerSeekingOuterSide ||
              isEarlyMovingUpAvoidance ||
              st.hasBrokenOut ||
              speedDelta >= WHEEL_LOCK_3D_BREAKOUT_SPEED_DELTA_MPS ||
              (accelDelta >= WHEEL_LOCK_3D_BREAKOUT_ACCEL_DELTA_MPS2 &&
                st.autoMovingUpSurgeTimerSec >= AUTO_MOVING_UP_HOLD_SEC);

          const committedOutsideInOpenLane =
            st.committedOutsideMoveUp &&
            st.laneM <= st.envMinM - 0.15 &&
            st.envMinM - st.minLaneM >= 0.85;
          if (committedOutsideInOpenLane && other.laneM >= st.envMinM - 0.10) {
            // Already gliding cleanly outside the peloton's left flank: never trigger Force C
            // against riders tucked inside the anchored bunch.
            continue;
          }
          const effTriggerLat = committedOutsideInOpenLane ? 0.72 : triggerLat;
          if (hasBreakoutSurge && Math.abs(other.laneM - st.laneM) < effTriggerLat) {
            passTarget = other;
            break;
          }
        }
        if (maxCandSpeedDelta >= wdPassCfg.pelotonPassivePassSpeedDeltaMps) {
          st.forceCPassCloseSec = Math.min(2.0, st.forceCPassCloseSec + dt);
        } else {
          st.forceCPassCloseSec = Math.max(0, st.forceCPassCloseSec - dt * 2.5);
        }
        if (isBotErgAiRider && maxBotErgSpeedDelta >= wdPassCfg.botErgPassSpeedDeltaMps) {
          st.botErgPassCloseSec = Math.min(2.0, st.botErgPassCloseSec + dt);
        } else {
          st.botErgPassCloseSec = Math.max(0, st.botErgPassCloseSec - dt * 2.5);
        }

        if (passTarget !== null) {
          let chosenSide = this.choosePassSideOnce(rank, count, st, passTarget);
          const hasOpenLeftForForceC = st.envMinM - st.minLaneM >= 0.85;
          if (st.committedOutsideMoveUp && hasOpenLeftForForceC) {
            // Keep committed outside movers moving strictly toward/along the open left corridor
            // instead of flipping right back into the peloton or the pinched right curb.
            if (passTarget.laneM - 1.05 >= st.minLaneM + 0.05) {
              chosenSide = -1;
            }
          } else if (st.playerLaneSideDir !== 0) {
            const steerSide = st.playerLaneSideDir;
            const candSteerLane = passTarget.laneM + steerSide * 1.08;
            if (
              (steerSide < 0 && candSteerLane >= st.minLaneM + 0.08) ||
              (steerSide > 0 && candSteerLane <= st.maxLaneM - 0.08)
            ) {
              chosenSide = steerSide;
            }
          }
          const isEmergencyOrFadingPass =
            passTarget.isBonked ||
            passTarget.effectiveRotatingOff ||
            st.isSprinting ||
            st.playerLaneSideDir !== 0 ||
            st.speedMps - passTarget.speedMps >= 1.5 ||
            passTarget.visualDistM - st.visualDistM < 2.2;
          const estPassLane = clamp(passTarget.laneM + chosenSide * 1.10, minLane, maxLane);
          const estPassDelta = estPassLane - st.targetLaneM;
          const isStraightForceCFlip =
            !st.cornerLaneLocked &&
            !isEmergencyOrFadingPass &&
            st.straightTargetCommitDir !== 0 &&
            chosenSide !== st.straightTargetCommitDir;
          if (
            isStraightForceCFlip &&
            st.forceCPassDirCommitCooldownSec > 0 &&
            Math.abs(estPassDelta) <= STRAIGHT_BENEFIT_DEADBAND_M
          ) {
            passTarget = null;
          } else {
            st.passTargetId = passTarget.riderKey;
            st.passSide = chosenSide;
            if (!st.cornerLaneLocked) {
              st.straightTargetCommitDir = chosenSide;
              st.straightTargetCommitCooldownSec = STRAIGHT_COMMIT_COOLDOWN_SEC;
              st.forceCPassDirCommitCooldownSec = STRAIGHT_COMMIT_COOLDOWN_SEC;
            }
          }
        }
      } else {
        st.forceCPassCloseSec = Math.max(0, st.forceCPassCloseSec - dt * 2.5);
        st.botErgPassCloseSec = Math.max(0, st.botErgPassCloseSec - dt * 2.5);
      }

      if (passTarget !== null && st.passSide !== 0) {
        const targetHolding =
          !passTarget.isPulling &&
          !passTarget.isAttacking &&
          !passTarget.isChasing &&
          !passTarget.isSprinting &&
          !passTarget.effectiveRotatingOff &&
          (passTarget.wheelLockLeaderId !== null || passTarget.draftLeaderId !== null);
        const clearance = isBotErgAutoPass
          ? 0.84
          : st.isSprinting || passTarget.isSprinting
          ? 1.18
          : targetHolding
          ? 1.12
          : 1.08;
        const hasOuterPassIntent =
          st.isAttacking ||
          st.isSprinting ||
          st.isMovingUp ||
          st.isPulling ||
          st.isActivelyChasing ||
          st.isChasing ||
          st.isIntentionalMovingUp ||
          st.hasPlayerSurgeIntent ||
          st.playerLaneSideDir !== 0;
        const clampPassiveDescentPass =
          !hasOuterPassIntent &&
          st.grade < -0.025 &&
          st.speedMps >= 13.0 &&
          st.cornerSeverity < 0.15;
        const passMin = isBotErgAutoPass || clampPassiveDescentPass ? envMin : minLane;
        const passMax = isBotErgAutoPass || clampPassiveDescentPass ? envMax : maxLane;
        const committedToOpenLeft =
          st.committedOutsideMoveUp &&
          st.passSide < 0 &&
          st.envMinM - st.minLaneM >= 0.85;
        let passLane = clamp(
          clamp(
            passTarget.laneM + st.passSide * clearance,
            st.laneM - 1.25,
            st.laneM + 1.25
          ),
          passMin,
          passMax
        );
        if (committedToOpenLeft) {
          // Committed outside movers aim all the way out to the open left passing corridor
          // instead of stopping behind the next interior peloton column.
          const openLeftCorridorTarget = clamp(st.envMinM - 0.85, minLane + 0.18, maxLane);
          passLane = Math.min(passLane, openLeftCorridorTarget);
        }
        // Inside a linked S-curve, dampen outward lateral drift away from the linked racing line
        // so passing riders don't swing onto the wrong side of Turn 2 while keeping safe clearance.
        if (st.isSCurveLinked && st.playerLaneSideDir === 0) {
          const driftFromIdeal = passLane - st.idealLineOffsetM;
          const targetFromIdeal = passTarget.laneM - st.idealLineOffsetM;
          if (Math.abs(driftFromIdeal) > Math.abs(targetFromIdeal) + 0.35) {
            const damped = st.idealLineOffsetM + driftFromIdeal * 0.62;
            const minSafePass =
              st.passSide > 0
                ? passTarget.laneM + Math.max(0.82, clearance * 0.78)
                : passTarget.laneM - Math.max(0.82, clearance * 0.78);
            passLane = clamp(
              st.passSide > 0 ? Math.max(damped, minSafePass) : Math.min(damped, minSafePass),
              passMin,
              passMax
            );
          }
        }
        const alreadyClearOfRotatingTarget =
          passTarget.effectiveRotatingOff &&
          (desiredLane - passTarget.laneM) * st.passSide >= clearance;
        const alreadyClearOnRequestedSide =
          (st.playerLaneSideDir !== 0 || (committedToOpenLeft && desiredLane <= st.envMinM - 0.30)) &&
          (desiredLane - passTarget.laneM) * st.passSide >= clearance;
        const alreadyClearOnPassSide =
          (desiredLane - passTarget.laneM) * st.passSide >= clearance &&
          (st.laneM - passTarget.laneM) * st.passSide >= clearance;
        if (
          !alreadyClearOfRotatingTarget &&
          !alreadyClearOnRequestedSide &&
          !alreadyClearOnPassSide
        ) {
          const relDist = st.visualDistM - passTarget.visualDistM;
          if (relDist <= 1.0) {
            desiredLane = passLane;
          } else {
            const clearT = clamp((relDist - 1.0) / 0.8, 0, 1);
            desiredLane = passLane + (desiredLane - passLane) * clearT;
          }
        }
      }

      // Pillar 4A: Magnetic Slot-Finding Assist for human lateral filtering (Effort Over Micro-Steering)
      // When the player inputs Left/Right to filter up and the nominal target lane is obstructed ahead,
      // gently pull target lane into the clearest open lateral slot on the requested side.
      if (
        st.isPlayer &&
        st.playerLaneSideDir !== 0 &&
        !st.effectiveRotatingOff &&
        !st.isInActiveSprintTrain &&
        !st.isActivelyChasing &&
        !st.isAttacking &&
        !st.isSprinting
      ) {
        const magCfg = PELOTON_POSITIONING_CONFIG.magneticSlot;
        let currentDesiredClear = Infinity;
        for (let rCheck = rank - 1; rCheck >= 0; rCheck--) {
          const peer = this.activeStates[this.sortedIndices[rCheck]]!;
          if (st.visualDistM - peer.visualDistM > magCfg.scanBehindM) break;
          if (peer.effectiveRotatingOff) continue;
          const dLat = Math.abs(peer.laneM - desiredLane);
          if (dLat < currentDesiredClear) currentDesiredClear = dLat;
        }
        for (let rCheck = rank + 1; rCheck < count; rCheck++) {
          const peer = this.activeStates[this.sortedIndices[rCheck]]!;
          if (peer.visualDistM - st.visualDistM > magCfg.scanAheadM) break;
          if (peer.effectiveRotatingOff) continue;
          const dLat = Math.abs(peer.laneM - desiredLane);
          if (dLat < currentDesiredClear) currentDesiredClear = dLat;
        }
        const wrongSideOfCenter =
          (desiredLane - st.corridorCenterM) * st.playerLaneSideDir < 0;
        if (currentDesiredClear < magCfg.slotHalfWidthM + 0.10 || wrongSideOfCenter) {
          const magMin =
            st.playerLaneSideDir < 0
              ? edgeSafeMin
              : Math.max(edgeSafeMin, st.corridorCenterM + 0.15);
          const magMax =
            st.playerLaneSideDir < 0
              ? Math.min(edgeSafeMax, st.corridorCenterM - 0.15)
              : edgeSafeMax;
          if (magMax >= magMin) {
            this.findMagneticSlotLane(
              rank,
              count,
              st,
              magMin,
              magMax,
              sideOuterTargetM,
              st.playerLaneSideDir
            );
            if (
              this.magneticSlotResult.found &&
              (wrongSideOfCenter || this.magneticSlotResult.clearanceM > currentDesiredClear + 0.08)
            ) {
              desiredLane = clamp(
                desiredLane +
                  (this.magneticSlotResult.laneM - desiredLane) * magCfg.slotAssistGain,
                edgeSafeMin,
                edgeSafeMax
              );
            }
          }
        }
      }

      // Universal Peloton Corridor Yielding:
      // Pro peloton right-of-way: established riders hold their line against solo movers, attacks,
      // and chases from behind. Only cohesive full sprint trains (and passive AI yielding to a
      // boxed-in human player breaking out) trigger gentle pre-emptive corridor yielding.
      const rowCfg = PELOTON_POSITIONING_CONFIG.rightOfWay;
      if (
        ENABLE_REAR_CORRIDOR_YIELDING &&
        hasActivePushOrTrainRider &&
        isDraftingOrCruising &&
        !st.isInActiveSprintTrain &&
        !st.isActivelyChasing &&
        !st.isActiveDutyDomestique &&
        !st.activeDutyFilterActive &&
        st.tetheredTeammateId === null &&
        !st.isPushingThroughTraffic &&
        st.playerLaneSideDir === 0
      ) {
        let approachingLaneM = 0;
        let approachingDistM = Infinity;
        let approachingIsTrain = false;
        let approachingIsPlayerEscape = false;
        let approachingPlayerEscapeSide: -1 | 0 | 1 = 0;
        let approachingTrainNormX = 0;
        let approachingPlayerSignedDz = 0;
        for (let rFwd = rank + 1; rFwd < count; rFwd++) {
          const fwdSt = this.activeStates[this.sortedIndices[rFwd]]!;
          if (fwdSt.visualDistM - st.visualDistM > 2.6) break;
          if (fwdSt.effectiveRotatingOff) continue;
          const dzBehind = st.smoothBaseDistM - fwdSt.smoothBaseDistM;
          const fwdIsFullCohesiveTrain =
            fwdSt.isInActiveSprintTrain &&
            (fwdSt.sprintTrainStatus === 'IN_TRAIN' ||
              fwdSt.sprintTrainStatus === 'LAUNCHING' ||
              fwdSt.sprintTrainSlotIndex === 0 ||
              fwdSt.hasTrailingTrainTeammate ||
              fwdSt.followTargetId !== null);
          if (hasActiveSprintTrainRider && dzBehind >= -2.1 && fwdIsFullCohesiveTrain) {
            const trainLatWindow = st.isPlayer ? 0.88 : 1.18;
            if (Math.abs(fwdSt.laneM - st.laneM) <= trainLatWindow) {
              const effDist = Math.max(0, dzBehind);
              if (effDist < approachingDistM) {
                approachingDistM = effDist;
                approachingLaneM = fwdSt.laneM;
                approachingIsTrain = true;
                approachingIsPlayerEscape = false;
                approachingPlayerEscapeSide = 0;
                approachingTrainNormX = fwdSt.sprintTrainLaneNormX;
              }
            }
            continue;
          }
          const fwdIsPlayerEscape =
            !st.isPlayer &&
            fwdSt.isPlayer &&
            (fwdSt.surgeSlipTimerSec > 0 ||
              fwdSt.playerLaneSideDir !== 0 ||
              (fwdSt.isBoxedIn && fwdSt.hasPlayerSurgeIntent) ||
              (fwdSt.isPushingThroughTraffic && fwdSt.hasPlayerSurgeIntent));
          if (
            fwdIsPlayerEscape &&
            dzBehind >= -2.0 &&
            Math.abs(fwdSt.laneM - st.laneM) <= 1.25
          ) {
            const effDist = Math.max(0, dzBehind);
            if (effDist < approachingDistM) {
              approachingDistM = effDist;
              approachingLaneM = fwdSt.laneM;
              approachingIsTrain = false;
              approachingIsPlayerEscape = true;
              approachingPlayerSignedDz = dzBehind;
              approachingPlayerEscapeSide =
                fwdSt.playerLaneSideDir !== 0
                  ? fwdSt.playerLaneSideDir
                  : fwdSt.surgeSlipSide !== 0
                  ? fwdSt.surgeSlipSide
                  : fwdSt.boxEscapeSide;
            }
          }
        }
        const maxBackVisualM = hasActiveSprintTrainRider ? 6.5 : 6.0;
        for (let rBack = rank - 1; rBack >= 0; rBack--) {
          const backSt = this.activeStates[this.sortedIndices[rBack]]!;
          if (st.visualDistM - backSt.visualDistM > maxBackVisualM) break;
          if (backSt.effectiveRotatingOff) continue;
          const dzBehind = st.smoothBaseDistM - backSt.smoothBaseDistM;

          const backIsFullCohesiveTrain =
            backSt.isInActiveSprintTrain &&
            (backSt.sprintTrainStatus === 'IN_TRAIN' ||
              backSt.sprintTrainStatus === 'LAUNCHING' ||
              backSt.sprintTrainSlotIndex === 0 ||
              backSt.hasTrailingTrainTeammate ||
              backSt.followTargetId !== null);
          if (hasActiveSprintTrainRider && backIsFullCohesiveTrain) {
            const trainLatWindow = st.isPlayer ? 0.88 : 1.18;
            if (
              dzBehind >= -2.1 &&
              dzBehind <= 5.4 &&
              Math.abs(backSt.laneM - st.laneM) <= trainLatWindow
            ) {
              const effDist = Math.max(0, dzBehind);
              if (effDist < approachingDistM) {
                approachingDistM = effDist;
                approachingLaneM = backSt.laneM;
                approachingIsTrain = true;
                approachingIsPlayerEscape = false;
                approachingPlayerEscapeSide = 0;
                approachingTrainNormX = backSt.sprintTrainLaneNormX;
              }
            }
            continue;
          }

          const backIsPlayerEscape =
            !st.isPlayer &&
            backSt.isPlayer &&
            (backSt.surgeSlipTimerSec > 0 ||
              backSt.playerLaneSideDir !== 0 ||
              (backSt.isBoxedIn && backSt.hasPlayerSurgeIntent) ||
              (backSt.isPushingThroughTraffic && backSt.hasPlayerSurgeIntent));
          if (backIsPlayerEscape) {
            if (
              dzBehind >= -2.0 &&
              dzBehind <= 6.0 &&
              Math.abs(backSt.laneM - st.laneM) <= 1.25
            ) {
              const effDist = Math.max(0, dzBehind);
              if (effDist < approachingDistM) {
                approachingDistM = effDist;
                approachingLaneM = backSt.laneM;
                approachingIsTrain = false;
                approachingIsPlayerEscape = true;
                approachingPlayerSignedDz = dzBehind;
                approachingPlayerEscapeSide =
                  backSt.playerLaneSideDir !== 0
                    ? backSt.playerLaneSideDir
                    : backSt.surgeSlipSide !== 0
                    ? backSt.surgeSlipSide
                    : backSt.boxEscapeSide;
              }
            }
            continue;
          }
        }
        if (approachingDistM < Infinity) {
          // For outer-gutter sprint trains, yield inward toward the pack band so riders
          // never get trapped between the train and the outer curb.
          // For a manually steering/escaping player:
          //  - Cruisers AHEAD (dz >= 1.45m) or directly in front yield to the OPPOSITE side
          //    of the player's steering direction to open a clean corridor ahead.
          //  - Cruisers physically BESIDE the player (dz < 1.45m) on the player's steering side
          //    never steer across the player's shoulder; they hold or step slightly outward.
          const isSideBySideOnPlayerSteerSide =
            approachingIsPlayerEscape &&
            approachingPlayerEscapeSide !== 0 &&
            approachingPlayerSignedDz > -0.15 &&
            approachingPlayerSignedDz < 1.45 &&
            (st.laneM - approachingLaneM) * approachingPlayerEscapeSide > 0.25;
          const courtesyMinClamp = Math.max(edgeSafeMin, Math.min(st.laneM - 0.35, envMin - 0.55));
          const courtesyMaxClamp = Math.min(edgeSafeMax, Math.max(st.laneM + 0.35, envMax + 0.55));
          const courtesyTarget = isSideBySideOnPlayerSteerSide
            ? clamp(
                st.laneM + approachingPlayerEscapeSide * 0.28,
                courtesyMinClamp,
                courtesyMaxClamp
              )
            : st.laneM;
          const canCourtesyStepOut =
            isSideBySideOnPlayerSteerSide &&
            (courtesyTarget - st.laneM) * approachingPlayerEscapeSide >= 0.12;
          if (canCourtesyStepOut) {
            if ((courtesyTarget - desiredLane) * approachingPlayerEscapeSide > 0.05) {
              desiredLane = courtesyTarget;
              st.isYieldingCorridor = true;
            }
          } else {
            const yieldDir = approachingIsTrain
              ? Math.abs(approachingTrainNormX) >= 0.45
                ? approachingTrainNormX > 0
                  ? -1
                  : 1
                : bandCenter >= approachingLaneM
                ? 1
                : -1
              : approachingIsPlayerEscape &&
                approachingPlayerEscapeSide !== 0 &&
                (approachingPlayerSignedDz >= 1.45 ||
                  Math.abs(st.laneM - approachingLaneM) <= 0.28)
              ? approachingPlayerEscapeSide > 0
                ? -1
                : 1
              : Math.abs(st.laneM - approachingLaneM) > 0.08
              ? st.laneM >= approachingLaneM
                ? 1
                : -1
              : bandCenter >= approachingLaneM
              ? 1
              : -1;
            const urgency = clamp(1 - approachingDistM / 5.2, 0.25, 1.0);
            const yieldShift = 0.64 + urgency * 0.34;
            let yieldedLane = approachingLaneM + yieldDir * yieldShift;
            if (st.isPlayer && approachingIsTrain) {
              // Moderated, gentle yield for the human player: nudge slightly aside without throwing them across the road
              const maxPlayerStep = rowCfg.playerSprintTrainMaxYieldStepM;
              yieldedLane = clamp(yieldedLane, st.laneM - maxPlayerStep, st.laneM + maxPlayerStep);
            }
            const yieldMinClamp = approachingIsPlayerEscape
              ? courtesyMinClamp
              : st.isPlayer
              ? Math.min(st.laneM, envMin)
              : envMin;
            const yieldMaxClamp = approachingIsPlayerEscape
              ? courtesyMaxClamp
              : st.isPlayer
              ? Math.max(st.laneM, envMax)
              : envMax;
            if ((desiredLane - approachingLaneM) * yieldDir < yieldShift) {
              desiredLane = clamp(yieldedLane, yieldMinClamp, yieldMaxClamp);
              if (approachingIsTrain || approachingIsPlayerEscape) {
                st.isYieldingCorridor = true;
              }
            } else if (
              (approachingIsTrain || approachingIsPlayerEscape) &&
              (st.laneM - approachingLaneM) * yieldDir < yieldShift
            ) {
              st.isYieldingCorridor = true;
            }
          }
        }
      }

      // Pillar 10: Pro Peloton "Clear-the-Wheel" Lateral Exit Gate
      // When an active moving-up / passing AI rider wants to steer laterally across an established
      // rider ahead (or across the human player holding their line), hold lateral position outside
      // the blocker's clearance corridor:
      //  - If behind the blocker's mid-bike (dLong >= 0.32m), ease back smoothly until clearing
      //    their rear wheel (~1.82m), then swing smoothly out into the open outside channel.
      //  - If already level at the handlebars and rolling noticeably faster (+0.35 m/s), hold line
      //    straight without shoving them until rolling clear ahead, then peel out cleanly.
      const isCohesiveTrainSelf =
        st.isInActiveSprintTrain &&
        (st.sprintTrainStatus === 'IN_TRAIN' ||
          st.sprintTrainStatus === 'LAUNCHING' ||
          st.sprintTrainSlotIndex === 0 ||
          st.hasTrailingTrainTeammate ||
          st.followTargetId !== null);
      let wheelClearBlocked = false;
      let wheelClearNeedsEaseBack = false;
      let wheelClearHoldingForCross = false;
      let wheelClearTargetOffsetM = 0;
      const isActiveLateralMover =
        st.isMovingUp ||
        st.isAttacking ||
        st.isChasing ||
        st.isPushingThroughTraffic ||
        st.passTargetId !== null ||
        st.activeDutyFilterActive;
      const isFrontRowPullerLine =
        st.isPulling && !st.isIntentionalMovingUp && st.rankFromFront <= 3;
      const staysInOutsideWindLane =
        (st.laneM < st.envMinM - 0.15 && desiredLane < st.envMinM - 0.15) ||
        (st.laneM > st.envMaxM + 0.15 && desiredLane > st.envMaxM + 0.15);
      if (
        !st.isPlayer &&
        !st.effectiveRotatingOff &&
        !isCohesiveTrainSelf &&
        !st.isProtectedLeaderGlued &&
        !isFrontRowPullerLine &&
        !staysInOutsideWindLane &&
        st.cornerSeverity < 0.35 &&
        isActiveLateralMover
      ) {
        const latMoveDelta = desiredLane - st.laneM;
        if (Math.abs(latMoveDelta) > 0.14) {
          const moveDir: 1 | -1 = latMoveDelta > 0 ? 1 : -1;
          const desiredRelLat = latMoveDelta * moveDir;
          let tightestAllowedLane = desiredLane;
          const baseVisualDistNoEase = st.visualDistM + st.wheelClearEaseOffsetM;

          // Check slightly-behind side-by-side human player holding their line
          for (let rPeer = rank - 1; rPeer >= 0; rPeer--) {
            const peer = this.activeStates[this.sortedIndices[rPeer]]!;
            const dLong = peer.visualDistM - st.visualDistM;
            if (dLong < -rowCfg.clearWheelRearOverlapM) break;
            if (peer.effectiveRotatingOff) continue;
            if (!(peer.isPlayer && peer.playerLaneSideDir === 0)) continue;
            const relLat = (peer.laneM - st.laneM) * moveDir;
            const crossesPeerTarget =
              (desiredLane - peer.targetLaneM) * moveDir > -rowCfg.clearWheelLatClearanceM;
            if (
              relLat >= 0.22 &&
              relLat <= 1.05 &&
              crossesPeerTarget &&
              desiredRelLat > relLat - rowCfg.clearWheelLatClearanceM
            ) {
              wheelClearBlocked = true;
              const safeLane =
                relLat >= rowCfg.clearWheelLatClearanceM
                  ? peer.laneM - moveDir * rowCfg.clearWheelLatClearanceM
                  : st.laneM;
              if ((safeLane - tightestAllowedLane) * moveDir < 0) {
                tightestAllowedLane = safeLane;
              }
              if (st.speedMps <= peer.speedMps + 0.35) {
                wheelClearNeedsEaseBack = true;
                const needed = clamp(
                  rowCfg.clearWheelLongM + 0.12 - (peer.visualDistM - baseVisualDistNoEase),
                  0.25,
                  rowCfg.clearWheelMaxEaseBackM
                );
                if (needed > wheelClearTargetOffsetM) wheelClearTargetOffsetM = needed;
              }
            }
          }

          // Check immediate established riders ahead along the intended lateral exit path
          for (let rPeer = rank + 1; rPeer < count; rPeer++) {
            const peer = this.activeStates[this.sortedIndices[rPeer]]!;
            const dLong = peer.visualDistM - st.visualDistM;
            if (dLong > rowCfg.clearWheelLongM + 0.50) break;
            if (peer.effectiveRotatingOff) continue;
            const peerOwnsLine =
              dLong >= rowCfg.frontWheelLeadMinM ||
              (peer.isPlayer && peer.playerLaneSideDir === 0);
            if (!peerOwnsLine) continue;

            const relLat = (peer.laneM - st.laneM) * moveDir;
            const crossesPeerTarget =
              (desiredLane - peer.targetLaneM) * moveDir > -rowCfg.clearWheelLatClearanceM;
            if (
              relLat >= 0.22 &&
              relLat <= 0.95 &&
              crossesPeerTarget &&
              desiredRelLat > relLat - rowCfg.clearWheelLatClearanceM
            ) {
              if (dLong < rowCfg.clearWheelLongM) {
                wheelClearBlocked = true;
                const safeLane =
                  relLat >= rowCfg.clearWheelLatClearanceM
                    ? peer.laneM - moveDir * rowCfg.clearWheelLatClearanceM
                    : st.laneM;
                if ((safeLane - tightestAllowedLane) * moveDir < 0) {
                  tightestAllowedLane = safeLane;
                }
                const isSideBySideRollingPast =
                  dLong < 0.32 && st.speedMps > peer.speedMps + 0.35;
                if (!isSideBySideRollingPast) {
                  wheelClearNeedsEaseBack = true;
                  const needed = clamp(
                    rowCfg.clearWheelLongM + 0.12 - (peer.visualDistM - baseVisualDistNoEase),
                    0.22,
                    rowCfg.clearWheelMaxEaseBackM
                  );
                  if (needed > wheelClearTargetOffsetM) wheelClearTargetOffsetM = needed;
                }
              } else if (
                st.wheelClearEaseOffsetM > 0.02 &&
                relLat >= 0.0 &&
                relLat <= rowCfg.clearWheelLatClearanceM + 0.18
              ) {
                // Rear wheel just cleared: hold eased longitudinal clearance steady while swinging past laterally
                wheelClearHoldingForCross = true;
              }
            }
          }

          if (wheelClearBlocked) {
            desiredLane = tightestAllowedLane;
          }
        }
      } else if (
        st.isPlayer &&
        st.playerLaneSideDir !== 0 &&
        !st.effectiveRotatingOff &&
        !isCohesiveTrainSelf &&
        st.cornerSeverity < 0.35 &&
        Math.abs(desiredLane - st.laneM) > 0.35
      ) {
        // Gentle wheel-clear micro-ease for manually steering player buried beside a neighbor:
        // smoothly ease behind a neighbor's rear wheel (> HARD_CORE_LONG_M) blocking the chosen
        // escape side so the player slips cleanly into the open corridor instead of snowplowing them.
        const steerDir = st.playerLaneSideDir;
        const baseVisualDistNoEase = st.visualDistM + st.wheelClearEaseOffsetM;
        const playerClearLongTarget = BIKE_LENGTH + 0.14;
        for (let rPeer = rank + 1; rPeer < count; rPeer++) {
          const peer = this.activeStates[this.sortedIndices[rPeer]]!;
          const dLong = peer.visualDistM - st.visualDistM;
          if (dLong > playerClearLongTarget + 0.35) break;
          if (peer.effectiveRotatingOff) continue;
          const relLat = (peer.laneM - st.laneM) * steerDir;
          if (relLat >= 0.16 && relLat <= 0.88 && dLong >= 0.05 && dLong < playerClearLongTarget) {
            wheelClearNeedsEaseBack = true;
            const needed = clamp(
              playerClearLongTarget + 0.05 - (peer.visualDistM - baseVisualDistNoEase),
              0.25,
              rowCfg.clearWheelMaxEaseBackM
            );
            if (needed > wheelClearTargetOffsetM) wheelClearTargetOffsetM = needed;
          } else if (
            st.wheelClearEaseOffsetM > 0.02 &&
            relLat >= -0.05 &&
            relLat <= 0.85 &&
            dLong >= playerClearLongTarget - 0.04 &&
            dLong <= playerClearLongTarget + 0.30
          ) {
            wheelClearHoldingForCross = true;
          }
        }
      }

      if (wheelClearNeedsEaseBack) {
        st.wheelClearEaseActive = true;
        st.wheelClearHoldTimerSec = rowCfg.clearWheelHoldSec;
        st.maxNegOffsetM = Math.max(
          st.maxNegOffsetM,
          Math.abs(st.targetVisualDistOffsetM) + rowCfg.clearWheelMaxEaseBackM
        );
        st.maxOffsetM = Math.max(st.maxOffsetM, st.maxNegOffsetM);
        const maxStep = rowCfg.clearWheelEaseRateMps * dt;
        const targetEase = Math.max(st.wheelClearEaseOffsetM, wheelClearTargetOffsetM);
        st.wheelClearEaseOffsetM = clamp(
          st.wheelClearEaseOffsetM + Math.min(maxStep, targetEase - st.wheelClearEaseOffsetM),
          0,
          rowCfg.clearWheelMaxEaseBackM
        );
      } else if (wheelClearHoldingForCross) {
        st.wheelClearEaseActive = true;
        st.wheelClearHoldTimerSec = Math.max(st.wheelClearHoldTimerSec, 0.12);
      } else {
        st.wheelClearEaseActive = false;
        if (st.wheelClearHoldTimerSec > 0) {
          st.wheelClearHoldTimerSec = Math.max(0, st.wheelClearHoldTimerSec - dt);
        }
        if (st.wheelClearHoldTimerSec <= 0 && st.wheelClearEaseOffsetM > 0) {
          st.wheelClearEaseOffsetM = Math.max(
            0,
            st.wheelClearEaseOffsetM - rowCfg.clearWheelReleaseRateMps * dt
          );
        }
      }

      const rawTargetLaneM =
        st.isBotErgRacePack && !st.isPlayer
          ? clamp(desiredLane, envMin, envMax)
          : clamp(desiredLane, minLane, maxLane);
      const rawDeltaFromRibbon = rawTargetLaneM - st.idealLineOffsetM;
      const isRibbonDeadbandExempt =
        st.isNeutralized ||
        st.playerLaneSideDir !== 0 ||
        st.isSprinting ||
        st.isAttacking ||
        st.isChasing ||
        st.isMovingUp ||
        st.surgeSlipTimerSec > 0 ||
        st.isInActiveSprintTrain ||
        st.isChaingang ||
        st.isActivelyChasing ||
        st.effectiveRotatingOff ||
        st.passTargetId !== null ||
        st.boxEscapeCommitSec > 0 ||
        st.tetheredTeammateId !== null ||
        st.protectTargetKey !== null ||
        st.isProtectedLeaderGlued ||
        st.isPilotedLeader ||
        st.isPilotingLeader ||
        st.isActiveDutyDomestique ||
        st.activeDutyFilterActive ||
        st.isPlayerAutoSeekingDraft ||
        st.draftLeaderId !== null ||
        st.followTargetId !== null ||
        isRaceFormationLaneControlled(st);
      // Residual steering deadband (~0.10m hysteresis) on deltaFromLine for free/pulling riders
      // when world path curvature is nearly straight (|κ_path| < 0.002 rad/m) so micro-noise never
      // twitches leader handlebars while idealLineOffsetM tracks road wiggles with zero deadband.
      if (!isRibbonDeadbandExempt && st.peakEffectivePathCurvRadPerM < 0.0018) {
        if (!st.hasHeldRibbonDelta) {
          st.heldRibbonDeltaM = rawDeltaFromRibbon;
          st.hasHeldRibbonDelta = true;
        } else {
          const deltaErr = rawDeltaFromRibbon - st.heldRibbonDeltaM;
          const RESIDUAL_RIBBON_DEADBAND_M = 0.10;
          if (Math.abs(deltaErr) > RESIDUAL_RIBBON_DEADBAND_M) {
            st.heldRibbonDeltaM =
              rawDeltaFromRibbon - Math.sign(deltaErr) * RESIDUAL_RIBBON_DEADBAND_M;
          }
        }
        const deadbandedLane = st.idealLineOffsetM + st.heldRibbonDeltaM;
        st.targetLaneM =
          st.isBotErgRacePack && !st.isPlayer
            ? clamp(deadbandedLane, envMin, envMax)
            : clamp(deadbandedLane, minLane, maxLane);
      } else {
        st.heldRibbonDeltaM = rawDeltaFromRibbon;
        st.hasHeldRibbonDelta = true;
        st.targetLaneM = rawTargetLaneM;
      }
      st.reasonTag = st.isNeutralized
        ? 'NEUTRAL'
        : st.playerLaneSideDir !== 0
        ? 'MANUAL'
        : st.isSprinting
        ? 'SPRINT'
        : st.isAttacking
        ? 'ATTACK'
        : st.isChasing || st.isActivelyChasing
        ? 'CHASE'
        : st.boxEscapeCommitSec > 0
        ? 'BOX_ESC'
        : st.isMovingUp || st.surgeSlipTimerSec > 0
        ? 'MOVE_UP'
        : st.passTargetId !== null
        ? 'PASS'
        : st.tetheredTeammateId !== null
        ? 'CMD'
        : st.protectTargetKey !== null || st.isProtectedLeaderGlued
        ? 'PROTECT'
        : st.isChaingang
        ? 'CHAINGANG'
        : st.isYieldingCorridor
        ? 'YIELD'
        : st.draftLeaderId !== null
        ? 'DRAFT'
        : st.cornerSeverity > 0.12
        ? 'CORNER'
        : 'RIBBON';
  }

  private runPass2Through4(
    riders: readonly RiderState[],
    count: number,
    dt: number,
    totalDistM: number
  ): void {
    const tetherCfg = PELOTON_POSITIONING_CONFIG.teammateTether;

    // Front-to-back strict 1-to-1 wheel-ownership reconciliation:
    // ensure no two non-exempt followers claim the exact same `draftLeaderId` rear wheel.
    this.liveWheelOwnerIdx.fill(-1, 0, count);
    for (let rank = count - 1; rank >= 0; rank--) {
      const idx = this.sortedIndices[rank];
      const st = this.activeStates[idx]!;
      if (st.effectiveRotatingOff) continue;
      const isWheelTreeExempt =
        st.isMovingUp ||
        st.surgeSlipTimerSec > 0 ||
        st.isSprinting ||
        st.isAttacking ||
        st.playerLaneSideDir !== 0 ||
        st.protectTargetKey !== null;
      if (isWheelTreeExempt || !st.draftLeaderId) continue;

      let leadSt =
        st.draftLeaderIdx >= 0 && st.draftLeaderIdx < count
          ? this.activeStates[st.draftLeaderIdx]
          : undefined;
      if (!leadSt || leadSt.riderKey !== st.draftLeaderId) {
        leadSt = this.stateMap.get(st.draftLeaderId);
      }
      if (
        !leadSt ||
        leadSt.lastSeenFrame !== this.frameCounter ||
        leadSt.effectiveRotatingOff ||
        leadSt.activeIdx < 0 ||
        leadSt.activeIdx >= count
      ) {
        st.draftLeaderId = null;
        st.draftLeaderIdx = -1;
        continue;
      }
      const leadIdx = leadSt.activeIdx;
      const ownerIdx = this.liveWheelOwnerIdx[leadIdx];
      if (ownerIdx < 0 || ownerIdx === st.activeIdx) {
        this.liveWheelOwnerIdx[leadIdx] = st.activeIdx;
      } else {
        // Rear wheel already claimed by a rider strictly closer/ahead in the tree:
        // search for the closest unclaimed upstream rider aligned with our target lane.
        let foundKey: string | null = null;
        let foundIdx = -1;
        let bestDist = Infinity;
        for (let r2 = rank + 1; r2 < count; r2++) {
          const uIdx = this.sortedIndices[r2];
          const uSt = this.activeStates[uIdx]!;
          const ds = uSt.visualDistM - st.visualDistM;
          if (ds > 7.5) break;
          if (ds < 1.15 || uSt.effectiveRotatingOff) continue;
          if (this.liveWheelOwnerIdx[uSt.activeIdx] >= 0) continue;
          if (Math.abs(uSt.laneM - st.targetLaneM) > 0.62) continue;
          if (ds < bestDist) {
            bestDist = ds;
            foundKey = uSt.riderKey;
            foundIdx = uSt.activeIdx;
          }
        }
        if (foundKey !== null && foundIdx >= 0) {
          st.draftLeaderId = foundKey;
          st.draftLeaderIdx = foundIdx;
          this.liveWheelOwnerIdx[foundIdx] = st.activeIdx;
        } else {
          st.draftLeaderId = null;
          st.draftLeaderIdx = -1;
        }
      }
    }

    // -------------------------------------------------------------------------
    // Pass 1.5 (Checkpoint 3A): Predictive Lateral Yield Before Hitbox Overlap
    // -------------------------------------------------------------------------
    // Look ahead 0.5-0.9 s between longitudinally overlapping peers (|ds| < 2.6 m).
    // When two riders are converging into the same lateral buffer, bias their targetLaneM
    // gently apart early so Pass 2 steers smoothly at < 0.8 m/s² instead of waiting for Pass 3/4b.
    const PRED_YIELD_LONG_M = 2.60;
    const PRED_YIELD_LOOKAHEAD_SEC = 0.72;
    const PRED_YIELD_MID_SEC = 0.36;
    const PRED_YIELD_BUFFER_M = 0.86;
    const PRED_YIELD_MAX_SHIFT_M = 0.28;
    for (let i = 0; i < count; i++) {
      this.predYieldShiftM[i] = 0;
      this.predYieldActive[i] = 0;
    }
    this.sortIndicesByVisualDist(count);
    for (let aRank = 0; aRank < count; aRank++) {
      const aIdx = this.sortedIndices[aRank];
      const a = this.activeStates[aIdx]!;
      const aExempt = isInelasticContactExempt(a);
      const aCurv = Math.abs(a.localRoadCurvRadPerM);
      for (let bRank = aRank + 1; bRank < count; bRank++) {
        const bIdx = this.sortedIndices[bRank];
        const b = this.activeStates[bIdx]!;
        const dDist = b.visualDistM - a.visualDistM;
        if (dDist >= PRED_YIELD_LONG_M + DIST_TIE_EPS_M) break;
        if (dDist >= PRED_YIELD_LONG_M) continue;

        const bExempt = isInelasticContactExempt(b);
        if (aExempt && bExempt) continue;

        // Skip sharp corners where racing-line carving legitimately converges files
        if (Math.max(aCurv, Math.abs(b.localRoadCurvRadPerM)) >= 0.012) continue;

        const curDLane = b.laneM - a.laneM;
        const absCurDLane = Math.abs(curDLane);
        // Only intervene before hitboxes overlap or right at the buffer margin
        if (absCurDLane > 2.20) continue;

        // Preserve deliberate single-file drafting nose-to-tail
        if (dDist >= 1.85 && absCurDLane < 0.32 && Math.abs(b.laneVelMps - a.laneVelMps) < 0.12) {
          continue;
        }

        // Project both velocity and target intent over 0.36 s and 0.72 s horizons
        const aIntentVel = clamp((a.targetLaneM - a.laneM) * 1.35, -1.2, 1.2);
        const bIntentVel = clamp((b.targetLaneM - b.laneM) * 1.35, -1.2, 1.2);
        const aEffVel = Math.abs(a.laneVelMps) > Math.abs(aIntentVel) ? a.laneVelMps : aIntentVel;
        const bEffVel = Math.abs(b.laneVelMps) > Math.abs(bIntentVel) ? b.laneVelMps : bIntentVel;

        const dir: 1 | -1 =
          absCurDLane > 0.03
            ? curDLane >= 0
              ? 1
              : -1
            : b.targetLaneM !== a.targetLaneM
            ? b.targetLaneM >= a.targetLaneM
              ? 1
              : -1
            : (a.seed ^ b.seed) & 1
            ? 1
            : -1;

        const closingRate = (aEffVel - bEffVel) * dir;
        const closingScale = smoothstep01((closingRate - 0.05) / 0.40);
        if (closingScale <= 1e-3) continue;

        const predMidSep = (b.laneM + bEffVel * PRED_YIELD_MID_SEC - (a.laneM + aEffVel * PRED_YIELD_MID_SEC)) * dir;
        const predFarSep = (b.laneM + bEffVel * PRED_YIELD_LOOKAHEAD_SEC - (a.laneM + aEffVel * PRED_YIELD_LOOKAHEAD_SEC)) * dir;
        const minPredSep = Math.min(predMidSep, predFarSep);
        if (minPredSep >= PRED_YIELD_BUFFER_M) continue;

        const longWeight = 1.0 - smoothstep01((dDist - 1.55) / (PRED_YIELD_LONG_M - 1.55));
        const predDeficit = Math.min(PRED_YIELD_BUFFER_M - minPredSep, 0.50);
        const deficitScale = smoothstep01(predDeficit / 0.35);
        const desiredYield = predDeficit * 0.50 * longWeight * closingScale * deficitScale;
        if (desiredYield <= 0.002) continue;

        const wA = aExempt ? 0 : bExempt ? 1.0 : 0.5;
        const wB = 1.0 - wA;
        if (wA > 0) {
          this.predYieldShiftM[aIdx] = clamp(
            this.predYieldShiftM[aIdx] - dir * desiredYield * wA,
            -PRED_YIELD_MAX_SHIFT_M,
            PRED_YIELD_MAX_SHIFT_M
          );
          this.predYieldActive[aIdx] = 1;
        }
        if (wB > 0) {
          this.predYieldShiftM[bIdx] = clamp(
            this.predYieldShiftM[bIdx] + dir * desiredYield * wB,
            -PRED_YIELD_MAX_SHIFT_M,
            PRED_YIELD_MAX_SHIFT_M
          );
          this.predYieldActive[bIdx] = 1;
        }
      }
    }
    const predYieldSmoothAlpha = 1 - Math.exp(-5.5 * dt);
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      st.smoothPredYieldM += (this.predYieldShiftM[i] - st.smoothPredYieldM) * predYieldSmoothAlpha;
      if (Math.abs(st.smoothPredYieldM) < 0.001 && this.predYieldShiftM[i] === 0) {
        st.smoothPredYieldM = 0;
      }
    }

    // -------------------------------------------------------------------------
    // Pass 2: Critically Damped Solver Integration & Pre-Separation Snapshot
    // -------------------------------------------------------------------------
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const minL = st.minLaneM;
      const maxL = st.maxLaneM;
      const isNarrowingIn = st.laneM < minL - 0.05 || st.laneM > maxL + 0.05;
      const wdCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
      const envOvershoot = st.isDraftingOrCruising
        ? Math.max(0, st.envMinM - st.laneM, st.laneM - st.envMaxM)
        : 0;
      const isOutsideEnv = envOvershoot > (st.isBotErgRacePack ? 0.18 : 0.12);
      // Treat band return as urgent when the road physically narrows OR during full-gas
      // 50+ km/h ribbon elongation; normal 45–47 km/h wide-road settling stays calm and damped.
      const isHighSpeedRibbonTuck =
        st.speedMps >= 13.9 && st.envMaxM - st.envMinM <= 1.45;
      const isClearingOutsideCorridor =
        isOutsideEnv &&
        st.grade < 0.045 &&
        ((envOvershoot > 0.55 && st.corridorHalfSpanM < 2.2) ||
          (envOvershoot > 0.14 && isHighSpeedRibbonTuck));
      const isPlayerManualSteer = st.isPlayer && st.playerLaneSideDir !== 0;
      const isUrgent =
        st.isSprinting ||
        st.isAttacking ||
        st.isChasing ||
        st.isPushingThroughTraffic ||
        st.surgeSlipTimerSec > 0 ||
        (st.isPlayer && st.isBoxedIn && st.hasPlayerSurgeIntent) ||
        st.isProtectedLeaderGlued ||
        st.effectiveRotatingOff ||
        isNarrowingIn ||
        isClearingOutsideCorridor ||
        st.sprintTrainStatus !== 'IDLE' ||
        st.isActivelyChasing ||
        st.isYieldingCorridor ||
        st.chaseStatus === 'PEELING_OFF';
      const isNonTenseGlideMove =
        !isUrgent &&
        !isPlayerManualSteer &&
        st.isMovingUp &&
        !st.isPlayer &&
        st.committedOutsideMoveUp;
      const isDeliberatePass = !isUrgent && !isPlayerManualSteer && (st.passTargetId !== null || isNonTenseGlideMove);
      const isPlayerAutoWindSeek = !isUrgent && !isPlayerManualSteer && !isDeliberatePass && st.isPlayerAutoSeekingDraft;
      const isTrainOrSurfActive =
        st.isInActiveSprintTrain || st.sprintTrainStatus === 'WHEEL_SURFING';
      const calmCfg = PELOTON_POSITIONING_CONFIG.calmStability;
      const cornerCalmFactor = getCornerCalmFactor(st.cornerSeverity);
      const climbSteadyBlend =
        !isUrgent && !isPlayerManualSteer && !isDeliberatePass && !isPlayerAutoWindSeek
          ? computeSteepClimbSteadyBlend(st) * cornerCalmFactor
          : 0;
      const isInTheWheels =
        st.draftLeaderId !== null ||
        st.isWheelLocked ||
        st.isHoldingDraftLine ||
        st.tetheredTeammateId !== null ||
        st.playerAutoWheelId !== null;
      const isCalmCruisingBase =
        !isUrgent &&
        !isPlayerManualSteer &&
        !isDeliberatePass &&
        !isPlayerAutoWindSeek &&
        !isTrainOrSurfActive &&
        !st.isActivelyChasing &&
        !st.activeDutyFilterActive &&
        !st.isYieldingCorridor &&
        !st.isProtectedLeaderGlued &&
        !st.isMovingUp &&
        st.surgeSlipTimerSec <= 0 &&
        !st.isTetherLaneChangeActive &&
        st.playerLaneSideDir === 0 &&
        (st.archetype === 'easy-bunch' ||
          st.isNeutralized ||
          st.isBotErgRacePack ||
          climbSteadyBlend > 0.25 ||
          (!st.isPulling && (isInTheWheels || st.isDraftingOrCruising || st.racePhaseTension < 0.72)));
      const isCalmNonPacelineBase =
        isCalmCruisingBase &&
        !isClearingOutsideCorridor &&
        st.archetype !== 'paceline';
      const calmBlend = isCalmNonPacelineBase
        ? Math.max(cornerCalmFactor, 0)
        : 0;
      const pilotPass2Cfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
      const sharpBendFactor = smoothstep01(
        (Math.max(Math.abs(st.localRoadCurvRadPerM), Math.abs(st.upcomingCornerCurvRadPerM)) - 0.018) /
          0.032
      );
      const cornerLatBoost = st.cornerSeverity * clamp(st.speedMps * (0.12 + 0.08 * sharpBendFactor), 0, 2.35);
      const baseMaxVel = st.isPilotedLeader
        ? Math.max(MAX_LANE_VEL_SPRINT_OR_EVADE_MPS, pilotPass2Cfg.laneVelCapMps)
        : isUrgent
        ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS
        : isPlayerManualSteer
        ? wdCfg.playerSteerLaneVelMps
        : isDeliberatePass
        ? wdCfg.deliberatePassLaneVelMps
        : isPlayerAutoWindSeek
        ? wdCfg.playerAutoSeekLaneVelMps
        : PACK_TUNING.maxLaneVelMps + (PACK_TUNING.calmLaneVelMps - PACK_TUNING.maxLaneVelMps) * calmBlend;
      const speedScaledMaxVel = computeSpeedScaledMaxLatSpeedMps(st.speedMps);
      // Inside active corners, cutting outside -> apex -> outside means riding a straighter
      // world-space arc that naturally crosses the bending centerline faster relative to road s.
      // Keep straight-road lane changes strictly at computeSpeedScaledMaxLatSpeedMps.
      const upcomingTurnSign =
        Math.abs(st.upcomingCornerCurvRadPerM) >= 0.015
          ? st.upcomingCornerCurvRadPerM > 0
            ? 1
            : -1
          : 0;
      const isSteeringIntoApex =
        upcomingTurnSign !== 0 && (st.targetLaneM - st.laneM) * upcomingTurnSign > 0.15;
      const isExitingRealBendPass2 =
        st.isCornerExiting &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        Math.abs(st.idealLineSlopeMps) >= 0.30;
      const isActivelyCarvingTurn =
        st.speedMps > 14.5 ||
        st.isSCurveLinked ||
        Math.abs(st.localRoadCurvRadPerM) >= 0.008 ||
        isExitingRealBendPass2 ||
        isSteeringIntoApex;
      const cornerCarveBlend =
        !st.isNeutralized &&
        climbSteadyBlend < 0.5 &&
        (st.cornerSeverity > 0.08 || isExitingRealBendPass2) &&
        isActivelyCarvingTurn
          ? smoothstep01((Math.max(st.cornerSeverity, isExitingRealBendPass2 ? 0.25 : 0) - 0.08) / 0.24)
          : 0;
      const cornerPathVelCap =
        cornerCarveBlend > 0
          ? speedScaledMaxVel +
            (clamp(st.speedMps * (0.24 + 0.08 * sharpBendFactor), MIN_PATH_LAT_SPEED_MPS, 3.65) -
              speedScaledMaxVel) *
              cornerCarveBlend
          : speedScaledMaxVel;
      const straightRibbonFfMask = !st.isNeutralized
        ? 1 - smoothstep01((st.peakEffectivePathCurvRadPerM - 0.0006) / 0.0012)
        : 0;
      const ribbonFfBlend =
        straightRibbonFfMask > 0.01 && st.peakRibbonDeviationM > 0.12
          ? smoothstep01((st.peakRibbonDeviationM - 0.12) / 0.28) * straightRibbonFfMask
          : 0;
      const ribbonFfVelFloor =
        ribbonFfBlend > 0
          ? Math.min(1.68, Math.max(Math.abs(st.idealLineSlopeMps), 1.45) * ribbonFfBlend)
          : 0;
      const isCarvingExitOrCurved =
        (Math.abs(st.localRoadCurvRadPerM) > 0.004 ||
          (st.isCornerExiting && Math.abs(st.idealPathCurvRadPerM) > 0.004)) &&
        Math.abs(st.targetLaneM - st.idealLineOffsetM) <= 0.35 &&
        !st.hadHardCoreContact &&
        !st.hadTightSoftContact;
      const isFollowingRacingLine = isCarvingExitOrCurved;
      const cornerCarveErr = Math.abs(st.targetLaneM - st.laneM);
      const cornerCarveVelFloor =
        cornerCarveBlend > 0 &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        isCarvingExitOrCurved
          ? Math.min(
              cornerPathVelCap,
              Math.max(Math.abs(st.idealLineSlopeMps) * 1.15, cornerCarveErr * 1.8)
            ) * cornerCarveBlend
          : 0;
      const rawMaxVel = Math.min(
        Math.max(baseMaxVel, baseMaxVel + cornerLatBoost, ribbonFfVelFloor, cornerCarveVelFloor),
        Math.max(cornerPathVelCap, ribbonFfVelFloor)
      );
      const maxVel =
        climbSteadyBlend > 0
          ? Math.min(rawMaxVel, rawMaxVel + (0.40 - rawMaxVel) * climbSteadyBlend)
          : rawMaxVel;
      const envReturnBoost = isOutsideEnv ? clamp(envOvershoot / 0.85, 0, 1) : 0;
      const activeSteerGain = 2.25 + envReturnBoost * 0.65 + st.cornerSeverity * 0.95;
      const calmSteerGain = PACK_TUNING.calmSteerGain + envReturnBoost * 0.35;
      const steerGain =
        st.isPilotedLeader
          ? 3.7
          : isTrainOrSurfActive || st.isActivelyChasing
          ? 3.4
          : st.isProtectedLeaderGlued
          ? 3.3
          : st.isPlayer && st.boxEscapeCommitSec > 0
          ? 3.2
          : st.isSprinting ||
            st.surgeSlipTimerSec > 0 ||
            (st.isPlayer && st.isBoxedIn && st.hasPlayerSurgeIntent)
          ? 3.1
          : st.isChaingang &&
            (st.chaingangPhase === 'CROSSING_TOP' || st.chaingangPhase === 'CROSSING_BOTTOM')
          ? 3.0
          : st.effectiveRotatingOff ||
            isNarrowingIn ||
            isClearingOutsideCorridor ||
            st.isAttacking ||
            st.isChasing ||
            (isUrgent && st.passTargetId !== null)
          ? 2.9
          : isPlayerManualSteer
          ? 2.45
          : isDeliberatePass
          ? wdCfg.deliberatePassSteerGain
          : isPlayerAutoWindSeek
          ? 1.85
          : activeSteerGain + (calmSteerGain - activeSteerGain) * calmBlend;
      const calmBaseAccel =
        NORMAL_MAX_LAT_ACCEL_MPS2 +
        (wdCfg.calmMaxLatAccelMps2 - NORMAL_MAX_LAT_ACCEL_MPS2) * calmBlend;
      const tunedMaxLatAccel =
        PACK_TUNING.maxLatAccelMps2 + 0.85 * sharpBendFactor * cornerCarveBlend;
      const rawMaxAccel =
        st.isPilotedLeader
          ? Math.max(tunedMaxLatAccel, pilotPass2Cfg.maxLatAccelMps2)
          : isTrainOrSurfActive || st.isActivelyChasing || st.isProtectedLeaderGlued || isUrgent
          ? tunedMaxLatAccel
          : isPlayerManualSteer
          ? Math.min(wdCfg.playerSteerMaxLatAccelMps2, tunedMaxLatAccel)
          : isDeliberatePass
          ? Math.min(wdCfg.deliberatePassMaxLatAccelMps2, tunedMaxLatAccel)
          : isPlayerAutoWindSeek
          ? Math.min(wdCfg.playerAutoSeekAccelMps2, tunedMaxLatAccel)
          : Math.min(calmBaseAccel + envReturnBoost * 0.55, tunedMaxLatAccel);
      const cornerAccelIntensity = clamp((1 - cornerCalmFactor) * Math.max(0.35, st.cornerSeverity), 0, 1);
      const cornerAccelFloor =
        NORMAL_MAX_LAT_ACCEL_MPS2 * (1 - cornerCalmFactor) +
        (tunedMaxLatAccel - NORMAL_MAX_LAT_ACCEL_MPS2) * cornerAccelIntensity;
      const blendedMaxAccel = Math.min(
        tunedMaxLatAccel,
        Math.max(rawMaxAccel, cornerAccelFloor)
      );
      const calmRenderPackAccelCap =
        isCalmNonPacelineBase && cornerCalmFactor > 0.25
          ? Math.min(blendedMaxAccel, 1.05)
          : blendedMaxAccel;
      const predYieldShift = st.smoothPredYieldM;
      const predYieldBlend = smoothstep01(Math.abs(predYieldShift) / 0.08);
      const hasPredYield = predYieldBlend > 0.05;
      const baseMaxAccel =
        climbSteadyBlend > 0
          ? Math.min(calmRenderPackAccelCap, calmRenderPackAccelCap + (0.65 - calmRenderPackAccelCap) * climbSteadyBlend)
          : calmRenderPackAccelCap;
      // Checkpoint 3A: smoothly blend lateral acceleration below 0.8 m/s² during gentle early
      // predictive yield so acceleration transitions continuously with zero jerk step.
      const yieldAccelCap = Math.min(baseMaxAccel, 0.74);
      const maxAccel =
        hasPredYield && !isInelasticContactExempt(st) && st.cornerSeverity < 0.12 && !isNarrowingIn
          ? baseMaxAccel + (yieldAccelCap - baseMaxAccel) * predYieldBlend
          : baseMaxAccel;

      const boundMin = isNarrowingIn ? Math.min(minL, st.laneM) : minL;
      const boundMax = isNarrowingIn ? Math.max(maxL, st.laneM) : maxL;

      // Feed smooth predictive lateral yield + decaying separation bias into the 2nd-order controller target
      const effectiveTargetLane = clamp(
        st.targetLaneM + st.sepLatBiasM + predYieldShift,
        boundMin,
        boundMax
      );
      st.sepLatBiasM *= Math.exp(-7.0 * dt);
      if (Math.abs(st.sepLatBiasM) < 0.002) st.sepLatBiasM = 0;

      const rawErr = effectiveTargetLane - st.laneM;
      const effectivePosDeadband =
        isCalmNonPacelineBase &&
        !isTrainOrSurfActive &&
        !st.isProtectedLeaderGlued &&
        !st.isYieldingCorridor &&
        !hasPredYield &&
        ribbonFfBlend <= 0.05 &&
        Math.abs(st.sepLatBiasM) < 0.01
          ? (calmCfg.posDeadbandFastPackM +
              (calmCfg.posDeadbandCalmM - calmCfg.posDeadbandFastPackM) *
                (1 - clamp(st.racePhaseTension, 0, 1))) *
            cornerCalmFactor
          : 0;
      const err =
        effectivePosDeadband <= 0
          ? rawErr
          : Math.abs(rawErr) <= effectivePosDeadband
          ? 0
          : Math.sign(rawErr) * (Math.abs(rawErr) - effectivePosDeadband);

      // Critically damped 2nd-order spring/acceleration controller (zeta = 1.0) with
      // racing-line velocity feedforward during both active corners and low-curvature wiggly
      // corridors to eliminate curve and counter-wiggle phase lag.
      const omega = clamp(steerGain * 1.25, 1.8, 4.6);
      const edgeDistM =
        st.idealLineSlopeMps > 0 ? boundMax - st.laneM : st.laneM - boundMin;
      const ffEdgeClearM = Math.min(boundMax - st.laneM, st.laneM - boundMin);
      const edgeFfFade =
        ribbonFfBlend > 0.05
          ? clamp((ffEdgeClearM - 0.04) / 0.25, 0, 1)
          : clamp((edgeDistM - 0.12) / 0.45, 0, 1);
      const cornerFfVel =
        cornerCarveBlend > 0.05 &&
        (err * st.idealLineSlopeMps >= -0.05 ||
          (!st.hadHardCoreContact && !st.hadTightSoftContact && Math.abs(st.idealLineSlopeMps) >= 0.35))
          ? clamp(st.idealLineSlopeMps, -maxVel, maxVel) * cornerCarveBlend * 0.95 * edgeFfFade
          : 0;
      const ribbonFfVel =
        ribbonFfBlend > 0.05
          ? clamp(st.idealLineSlopeMps, -maxVel, maxVel) * ribbonFfBlend * edgeFfFade
          : 0;
      const ffVel = Math.abs(ribbonFfVel) > Math.abs(cornerFfVel) ? ribbonFfVel : cornerFfVel;
      // Exact road-frame coordinate acceleration needed to follow κ_path relative to κ_road:
      // d²l/ds² * v² = (κ_path - κ_road) * v². On wiggly straights κ_path ≈ 0 so it cancels -κ_road*v²;
      // on real hairpin exits (e.g. κ_road=-0.085, κ_path=-0.025) it supplies the outward exit drift.
      const ribbonFfAccel =
        ribbonFfBlend > 0.05 && !hasPredYield
          ? clamp(-st.localRoadCurvRadPerM * st.speedMps * st.speedMps, -3.4, 3.4) *
            ribbonFfBlend *
            edgeFfFade
          : 0;
      const cornerFfAccel =
        cornerCarveBlend > 0.05 &&
        !hasPredYield &&
        isFollowingRacingLine &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        isCarvingExitOrCurved
          ? clamp(
              (st.idealPathCurvRadPerM - st.localRoadCurvRadPerM) * st.speedMps * st.speedMps,
              -5.5,
              5.5
            ) *
            cornerCarveBlend *
            edgeFfFade
          : 0;
      const coordFfAccel =
        Math.abs(ribbonFfAccel) > Math.abs(cornerFfAccel) ? ribbonFfAccel : cornerFfAccel;
      const effMaxAccel =
        Math.abs(coordFfAccel) > 1e-3
          ? Math.max(
              maxAccel,
              Math.min(ribbonFfBlend > 0.05 ? 3.4 : 6.0, Math.abs(coordFfAccel) + 1.2)
            )
          : maxAccel;
      const springAccel =
        omega * omega * err + 2.0 * omega * (ffVel - st.laneVelMps) + coordFfAccel;
      let clampedAccel = clamp(springAccel, -effMaxAccel, effMaxAccel);
      // Enforce road-boundary stopping-distance envelope so fast corner entries brake smoothly
      // into the apex rather than slamming the hard road-edge clamp at full lateral velocity.
      const prevLaneVel = st.laneVelMps;
      const brakeAccelEff = maxAccel * 0.82;
      if (prevLaneVel > 0) {
        const remMax = Math.max(0, boundMax - st.laneM);
        const stopVelPos = Math.sqrt(2 * brakeAccelEff * remMax);
        const projectedVelPos = prevLaneVel + clampedAccel * dt;
        if (projectedVelPos > stopVelPos) {
          clampedAccel = -maxAccel;
        }
      } else if (prevLaneVel < 0) {
        const remMin = Math.max(0, st.laneM - boundMin);
        const stopVelNeg = Math.sqrt(2 * brakeAccelEff * remMin);
        const projectedVelNeg = prevLaneVel + clampedAccel * dt;
        if (projectedVelNeg < -stopVelNeg) {
          clampedAccel = maxAccel;
        }
      }
      st.laneVelMps = clamp(prevLaneVel + clampedAccel * dt, -maxVel, maxVel);

      // Semi-implicit / trapezoidal integration for smooth, overshoot-free convergence
      let nextLane = st.laneM + 0.5 * (prevLaneVel + st.laneVelMps) * dt;
      if (
        Math.abs(err) <= 0.004 &&
        Math.abs(st.laneVelMps) <= maxAccel * dt * 1.25
      ) {
        nextLane = effectiveTargetLane;
        st.laneVelMps = 0;
      }
      st.laneM = clamp(nextLane, boundMin, boundMax);
      if (st.laneM === boundMin && st.laneVelMps < 0) st.laneVelMps = 0;
      if (st.laneM === boundMax && st.laneVelMps > 0) st.laneVelMps = 0;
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
      st.hadTightSoftContact = false;
      st.bumperTargetDeltaM = 0;
      if (st.bumperHoldTimerSec > 0) st.bumperHoldTimerSec = Math.max(0, st.bumperHoldTimerSec - dt);
      if (st.hardCoreHoldTimerSec > 0) st.hardCoreHoldTimerSec = Math.max(0, st.hardCoreHoldTimerSec - dt);
      if (st.sepPushHoldTimerSec > 0) st.sepPushHoldTimerSec = Math.max(0, st.sepPushHoldTimerSec - dt);
    }

    // -------------------------------------------------------------------------
    // Pass 3: 3-Iteration Velocity-Capped Solid Elliptical Separation Solver
    // -------------------------------------------------------------------------
    let pass3ActiveOverlaps = 0;
    this.sortIndicesByVisualDist(count);
    for (let iter = 0; iter < SEPARATION_PASSES; iter++) {
      const isLastIter = iter === SEPARATION_PASSES - 1;
      let maxIterCorr = 0;

      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;

        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const dDist = b.visualDistM - a.visualDistM;
          const minLongM = PACK_TUNING.minLongM;
          if (dDist >= minLongM + DIST_TIE_EPS_M) break;
          if (dDist >= minLongM) continue;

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
          const isActivePassPair =
            a.passTargetId === b.riderKey || b.passTargetId === a.riderKey;
          const isPilotLeaderFollowPair =
            (a.isPilotedLeader && b.riderKey !== a.pilotedByRiderId) ||
            (b.isPilotedLeader && a.riderKey !== b.pilotedByRiderId);
          const isManualPlayerSteerPair =
            (a.isPlayer && a.playerLaneSideDir !== 0) ||
            (b.isPlayer && b.playerLaneSideDir !== 0) ||
            isPilotLeaderFollowPair;
          const baseSoftLat =
            a.isSprinting || b.isSprinting
              ? MIN_LAT_SPRINT_M
              : isManualPlayerSteerPair
              ? 0.62
              : isActivePassPair
              ? PACK_TUNING.passingClearanceLatM
              : isTrainFormingOrPushPair
              ? 0.64
              : isNarrowSector
              ? 0.66
              : PACK_TUNING.softBufferLatM;
          const reqSoftLat = isFpPair ? Math.max(baseSoftLat, FIRST_PERSON_MIN_LAT_M) : baseSoftLat;

          const u = clamp(dDist / minLongM, 0, 1);
          let longWeight = 1.0;
          if (u > 0.72) {
            const t = (u - 0.72) / 0.28;
            longWeight = 1.0 - t * t * (3.0 - 2.0 * t);
          }

          const hardCoreLat = PACK_TUNING.hardCoreLatM * (0.88 + 0.12 * longWeight);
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
          // For a player actively steering across a column, only enforce the solid hard core
          // while bicycles physically overlap longitudinally (<= BIKE_LENGTH + 0.04m); clear air
          // behind a rear tire allows smooth diagonal lane changes without a 4m column wall.
          const physicalBikeOverlap = !isManualPlayerSteerPair || dDist < BIKE_LENGTH + 0.04;
          const penHard = physicalBikeOverlap ? Math.max(0, hardCoreLat - effectiveSignedSep) : 0;
          const penSoft =
            isManualPlayerSteerPair && penHard <= 0 && dDist >= 1.45
              ? 0
              : Math.max(0, softBufferLat - effectiveSignedSep);

          if (penSoft > 0.0005) {
            if (iter === 0) pass3ActiveOverlaps++;
            // Longitudinal-first wheel-gap relief:
            // When `a` is directly trailing `b` in a paceline, peloton cruise, or Z2 group ride
            // (and not overlapping hubs side-by-side), tuck back slightly longitudinally instead of
            // kicking both bikes sideways!
            const wdSepCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
            const isSingleFileFollowerBehindLeader =
              dDist >= 1.58 &&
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
            const bCanStealBeforeBumper =
              a.heldWheelOpenGapM >= WHEEL_LOCK_3D_GAP_STEAL_M &&
              a.heldLeaderKey !== b.riderKey &&
              !(b.heldWheelOpenGapM >= 0 && b.heldLeaderKey !== a.riderKey);
            const isCalmPelotonTrailingWheel =
              dDist >= wdSepCfg.pelotonLongBumperMinDistM &&
              !crossedFrames &&
              !bCanStealBeforeBumper &&
              (penHard <= 0 || dDist >= 1.70) &&
              absLat < 0.56 &&
              (a.isDraftingOrCruising || a.isBotErgRacePack) &&
              !a.isPulling &&
              !a.isAttacking &&
              !a.isChasing &&
              !a.isSprinting &&
              !a.isMovingUp &&
              !a.effectiveRotatingOff &&
              !b.effectiveRotatingOff &&
              !a.isInActiveSprintTrain &&
              !a.isActivelyChasing &&
              !a.activeDutyFilterActive &&
              a.surgeSlipTimerSec <= 0 &&
              a.passTargetId === null &&
              a.playerLaneSideDir === 0;
            if ((isSingleFileFollowerBehindLeader || isCalmPelotonTrailingWheel) && a.maxNegOffsetM > 0) {
              const neededBack = Math.min(0.32, MIN_LONG_M - dDist + 0.04);
              if (-neededBack < a.bumperTargetDeltaM) {
                a.bumperTargetDeltaM = -neededBack;
              }
              a.bumperHoldTimerSec = BUMPER_HOLD_SEC;
              continue;
            }

            const isPairNearTied = Math.abs(dDist) < DIST_TIE_EPS_M;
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
            const aActiveDuty =
              (a.isActiveDutyDomestique || a.activeDutyFilterActive) && !a.effectiveRotatingOff;
            const bActiveDuty =
              (b.isActiveDutyDomestique || b.activeDutyFilterActive) && !b.effectiveRotatingOff;
            const aTethered = a.tetheredTeammateId !== null && !a.effectiveRotatingOff;
            const bTethered = b.tetheredTeammateId !== null && !b.effectiveRotatingOff;
            const aGluedLeader = a.isProtectedLeaderGlued && !a.effectiveRotatingOff;
            const bGluedLeader = b.isProtectedLeaderGlued && !b.effectiveRotatingOff;
            const bCanStealAWheel =
              !isPairNearTied &&
              aHoldingWheel &&
              !bHoldingWheel &&
              !(aTethered && a.teamKey !== b.teamKey) &&
              !(aGluedLeader && a.teamKey !== b.teamKey) &&
              dDist > 0.08 &&
              aOpenGap >= WHEEL_LOCK_3D_GAP_STEAL_M;
            const aInActiveTrain = a.isInActiveSprintTrain && !a.effectiveRotatingOff;
            const bInActiveTrain = b.isInActiveSprintTrain && !b.effectiveRotatingOff;
            const aWheelSurfing =
              a.sprintTrainStatus === 'WHEEL_SURFING' &&
              !a.effectiveRotatingOff &&
              !a.isYieldedWheelSurfer;
            const bWheelSurfing =
              b.sprintTrainStatus === 'WHEEL_SURFING' &&
              !b.effectiveRotatingOff &&
              !b.isYieldedWheelSurfer;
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
            const aDominatesActiveDuty =
              aActiveDuty &&
              !bActiveDuty &&
              !bHasSprintTrainPriority &&
              !bInActiveChase &&
              !(bTethered && a.teamKey !== b.teamKey) &&
              !(bGluedLeader && a.teamKey !== b.teamKey);
            const bDominatesActiveDuty =
              bActiveDuty &&
              !aActiveDuty &&
              !aHasSprintTrainPriority &&
              !aInActiveChase &&
              !(aTethered && a.teamKey !== b.teamKey) &&
              !(aGluedLeader && a.teamKey !== b.teamKey);
            const aTetheredVsRival =
              aTethered &&
              !bTethered &&
              a.teamKey !== b.teamKey &&
              !bHasSprintTrainPriority &&
              !bInActiveChase;
            const bTetheredVsRival =
              bTethered &&
              !aTethered &&
              a.teamKey !== b.teamKey &&
              !aHasSprintTrainPriority &&
              !aInActiveChase;
            const aGluedLeaderVsRival =
              aGluedLeader &&
              !bGluedLeader &&
              a.teamKey !== b.teamKey &&
              !bHasSprintTrainPriority &&
              !bInActiveChase &&
              !bTethered;
            const bGluedLeaderVsRival =
              bGluedLeader &&
              !aGluedLeader &&
              a.teamKey !== b.teamKey &&
              !aHasSprintTrainPriority &&
              !aInActiveChase &&
              !aTethered;
            const aNoseProtector = a.isHoldingLeaderNose && !a.effectiveRotatingOff;
            const bNoseProtector = b.isHoldingLeaderNose && !b.effectiveRotatingOff;
            const aNoseProtectorVsRival =
              aNoseProtector &&
              !bNoseProtector &&
              a.teamKey !== b.teamKey &&
              !bHasSprintTrainPriority &&
              !bInActiveChase &&
              !bActiveDuty &&
              !bTethered &&
              !bGluedLeader;
            const bNoseProtectorVsRival =
              bNoseProtector &&
              !aNoseProtector &&
              a.teamKey !== b.teamKey &&
              !aHasSprintTrainPriority &&
              !aInActiveChase &&
              !aActiveDuty &&
              !aTethered &&
              !aGluedLeader;
            const aPlayerEscape =
              a.isPlayer &&
              !a.effectiveRotatingOff &&
              (a.surgeSlipTimerSec > 0 ||
                a.playerLaneSideDir !== 0 ||
                (a.isBoxedIn && a.hasPlayerSurgeIntent));
            const bPlayerEscape =
              b.isPlayer &&
              !b.effectiveRotatingOff &&
              (b.surgeSlipTimerSec > 0 ||
                b.playerLaneSideDir !== 0 ||
                (b.isBoxedIn && b.hasPlayerSurgeIntent));
            const aPriority =
              a.isMovingUp ||
              a.isPushingThroughTraffic ||
              a.surgeSlipTimerSec > 0 ||
              aPlayerEscape ||
              a.isAttacking ||
              a.isChasing ||
              a.isSprinting ||
              a.playerLaneSideDir !== 0 ||
              aHasSprintTrainPriority ||
              aInActiveChase ||
              aActiveDuty ||
              aGluedLeader;
            const bPriority =
              b.isMovingUp ||
              b.isPushingThroughTraffic ||
              b.surgeSlipTimerSec > 0 ||
              bPlayerEscape ||
              b.isAttacking ||
              b.isChasing ||
              b.isSprinting ||
              b.playerLaneSideDir !== 0 ||
              bHasSprintTrainPriority ||
              bInActiveChase ||
              bActiveDuty ||
              bGluedLeader;

            const rowPass3Cfg = PELOTON_POSITIONING_CONFIG.rightOfWay;
            const aFullSprintTrain = aCohesiveTrain && !a.effectiveRotatingOff;
            const bFullSprintTrain = bCohesiveTrain && !b.effectiveRotatingOff;
            const aPlayerHoldingLine =
              a.isPlayer &&
              !a.effectiveRotatingOff &&
              a.playerLaneSideDir === 0 &&
              !aPlayerEscape;
            const bPlayerHoldingLine =
              b.isPlayer &&
              !b.effectiveRotatingOff &&
              b.playerLaneSideDir === 0 &&
              !bPlayerEscape;
            const bPlayerHoldsVsAi = bPlayerHoldingLine && !a.isPlayer && !aFullSprintTrain;
            const aPlayerHoldsVsAi = aPlayerHoldingLine && !b.isPlayer && !bFullSprintTrain;
            const bEstablishedAhead =
              dDist >= rowPass3Cfg.frontWheelLeadMinM &&
              !b.effectiveRotatingOff &&
              !aFullSprintTrain &&
              !aPlayerEscape &&
              !(aTethered && a.teamKey !== b.teamKey) &&
              !(aGluedLeader && a.teamKey !== b.teamKey);

            const aOutsideExitDir: -1 | 0 | 1 =
              !a.isPlayer &&
              a.isMovingUp &&
              !a.effectiveRotatingOff &&
              a.committedOutsideMoveUp
                ? a.targetLaneM < a.envMinM - 0.15 && a.targetLaneM < a.laneM - 0.08
                  ? -1
                  : a.targetLaneM > a.envMaxM + 0.15 && a.targetLaneM > a.laneM + 0.08
                  ? 1
                  : 0
                : 0;
            const bOutsideExitDir: -1 | 0 | 1 =
              !b.isPlayer &&
              b.isMovingUp &&
              !b.effectiveRotatingOff &&
              b.committedOutsideMoveUp
                ? b.targetLaneM < b.envMinM - 0.15 && b.targetLaneM < b.laneM - 0.08
                  ? -1
                  : b.targetLaneM > b.envMaxM + 0.15 && b.targetLaneM > b.laneM + 0.08
                  ? 1
                  : 0
                : 0;
            // Geometry-safe outside exit: a rear mover (a) may NEVER cross through an established rider ahead
            // or the human player; only a mover already on the outer side of a passive peer (or a mover b who
            // is already ahead of a trailing passive non-player AI a) uses polite outward exit deflection.
            const aOutsideExitClearSide =
              aOutsideExitDir !== 0 && (a.laneM - b.laneM) * aOutsideExitDir >= 0.08;
            const aOutsideExitVsPassive =
              aOutsideExitClearSide &&
              !bPriority &&
              !bPlayerHoldingLine &&
              !bEstablishedAhead &&
              bOutsideExitDir === 0;
            const bOutsideExitVsPassive =
              bOutsideExitDir !== 0 &&
              !aPriority &&
              !aPlayerHoldingLine &&
              aOutsideExitDir === 0;
            const aFrontRowPullerLine =
              a.isPulling && !a.isIntentionalMovingUp && a.rankFromFront <= 3;
            const aRearMoverVsEstablished =
              bEstablishedAhead &&
              !a.isPlayer &&
              !aFrontRowPullerLine &&
              Math.max(a.cornerSeverity, b.cornerSeverity) < 0.35 &&
              (aPriority || aOutsideExitDir !== 0);

            let dir: 1 | -1;
            if (crossedFrames) {
              // Anti-tunneling: preserve pre-step side when two overlapping bikes try to cross laterally
              dir = prevDLane >= 0 ? 1 : -1;
            } else if (aOutsideExitVsPassive) {
              // Polite outward exit: push exiting rider toward the open wind lane (-dir === exitDir)
              dir = aOutsideExitDir < 0 ? 1 : -1;
            } else if (bOutsideExitVsPassive) {
              dir = bOutsideExitDir < 0 ? -1 : 1;
            } else if (a.effectiveRotatingOff && !b.effectiveRotatingOff && absLat < 0.45) {
              const ds = a.dropBackSide !== 0 ? a.dropBackSide : this.groupDropSide[a.groupIndex] || 1;
              dir = ds >= 0 ? -1 : 1;
            } else if (b.effectiveRotatingOff && !a.effectiveRotatingOff && absLat < 0.45) {
              const ds = b.dropBackSide !== 0 ? b.dropBackSide : this.groupDropSide[b.groupIndex] || 1;
              dir = ds >= 0 ? 1 : -1;
            } else if (aFullSprintTrain && !bFullSprintTrain && absLat <= 0.14) {
              // Head-on deflection: push cutting passive rival away from full sprint train steering direction
              if (Math.abs(a.targetLaneM - a.laneM) > 0.14) {
                dir = a.targetLaneM < a.laneM ? 1 : -1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : a.laneM >= a.corridorCenterM ? -1 : 1;
              }
            } else if (bFullSprintTrain && !aFullSprintTrain && absLat <= 0.14) {
              if (Math.abs(b.targetLaneM - b.laneM) > 0.14) {
                dir = b.targetLaneM < b.laneM ? -1 : 1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : b.laneM >= b.corridorCenterM ? 1 : -1;
              }
            } else if (a.isPlayer && a.playerLaneSideDir !== 0 && !bFullSprintTrain && absLat <= 0.18) {
              // Deflect nearly head-on passive neighbor opposite player's chosen Left/Right steering
              dir = a.playerLaneSideDir > 0 ? -1 : 1;
            } else if (b.isPlayer && b.playerLaneSideDir !== 0 && !aFullSprintTrain && absLat <= 0.18) {
              dir = b.playerLaneSideDir > 0 ? 1 : -1;
            } else if (aDominatesChase && !bEstablishedAhead && !bPlayerHoldingLine && absLat <= 0.24) {
              if (a.chaseFilterSide !== 0) {
                dir = a.chaseFilterSide > 0 ? -1 : 1;
              } else {
                dir = absLat > 0.01 ? (dLane >= 0 ? 1 : -1) : a.laneM >= a.corridorCenterM ? -1 : 1;
              }
            } else if (bDominatesChase && !aPlayerHoldingLine && absLat <= 0.24) {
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
            } else if (aHoldingWheel && !bHoldingWheel) {
              dir = a.laneM >= a.corridorCenterM ? -1 : 1;
            } else if (!isPairNearTied && Math.abs(a.laneM - a.corridorCenterM) > a.corridorHalfSpanM * 0.65) {
              dir = a.laneM >= a.corridorCenterM ? -1 : 1;
            } else {
              dir = ((a.seed ^ b.seed) & 1) !== 0 ? (a.seed < b.seed ? 1 : -1) : (a.seed < b.seed ? -1 : 1);
            }

            const dutyCfg = PELOTON_POSITIONING_CONFIG.activeDuty;
            const glueCfg = PELOTON_POSITIONING_CONFIG.protectedLeaderGlue;
            const blockedPass3Cfg = PELOTON_POSITIONING_CONFIG.blocked;
            let wA = 0.5;
            let wB = 0.5;
            if (a.effectiveRotatingOff && !b.effectiveRotatingOff) {
              wA = 1.0;
              wB = 0.0;
            } else if (b.effectiveRotatingOff && !a.effectiveRotatingOff) {
              wA = 0.0;
              wB = 1.0;
            } else if (aFullSprintTrain && !bFullSprintTrain) {
              // Cohesive full sprint train holds highest priority; player yields smoothly & moderately
              if (bPlayerHoldingLine) {
                wB = rowPass3Cfg.playerYieldWeightVsSprintTrain;
                wA = 1.0 - wB;
              } else if (dDist >= rowPass3Cfg.frontWheelLeadMinM) {
                wB = rowPass3Cfg.aiYieldWeightVsSprintTrain;
                wA = 1.0 - wB;
              } else {
                wA = 0.06;
                wB = 0.94;
              }
            } else if (bFullSprintTrain && !aFullSprintTrain) {
              if (aPlayerHoldingLine) {
                wA = rowPass3Cfg.playerYieldWeightVsSprintTrain;
                wB = 1.0 - wA;
              } else {
                wA = 0.96;
                wB = 0.04;
              }
            } else if (aTetheredVsRival && !bPlayerHoldingLine) {
              // Human player tethered to a teammate's wheel holds firm lateral line against non-teammate shoulder bumps
              wA = bPriority ? tetherCfg.pass3WeightVsPriorityRival : tetherCfg.pass3WeightVsRival;
              wB = 1.0 - wA;
            } else if (bTetheredVsRival && !aPlayerHoldingLine) {
              wB = aPriority ? tetherCfg.pass3WeightVsPriorityRival : tetherCfg.pass3WeightVsRival;
              wA = 1.0 - wB;
            } else if (aGluedLeaderVsRival && !bPlayerHoldingLine) {
              // Protected / piloted leader glued to their domestique's wheel holds lane tightly against swerving rivals
              const pilotPass3Cfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
              wA = a.isPilotedLeader
                ? bPriority
                  ? pilotPass3Cfg.pass3WeightVsPriorityRival
                  : pilotPass3Cfg.pass3WeightVsRival
                : bPriority
                ? glueCfg.pass3WeightVsPriorityRival
                : glueCfg.pass3WeightVsRival;
              wB = 1.0 - wA;
            } else if (bGluedLeaderVsRival && !aPlayerHoldingLine) {
              const pilotPass3Cfg = PELOTON_POSITIONING_CONFIG.domestiquePilot;
              wB = b.isPilotedLeader
                ? aPriority
                  ? pilotPass3Cfg.pass3WeightVsPriorityRival
                  : pilotPass3Cfg.pass3WeightVsRival
                : aPriority
                ? glueCfg.pass3WeightVsPriorityRival
                : glueCfg.pass3WeightVsRival;
              wA = 1.0 - wB;
            } else if (aPlayerEscape && !bFullSprintTrain) {
              // Surging / slipping / manually-steering human player parts passive pack-sitters & wheel-holders cleanly
              wA = bHoldingWheel
                ? blockedPass3Cfg.playerEscapePass3WeightVsWheelHolder
                : blockedPass3Cfg.playerEscapePass3WeightVsPassive;
              wB = 1.0 - wA;
            } else if (bPlayerEscape && !aFullSprintTrain) {
              wB = aHoldingWheel
                ? blockedPass3Cfg.playerEscapePass3WeightVsWheelHolder
                : blockedPass3Cfg.playerEscapePass3WeightVsPassive;
              wA = 1.0 - wB;
            } else if (bPlayerHoldsVsAi) {
              // Pro right-of-way + extra player line stability: human player holds line firmly against all non-train AI
              wB = rowPass3Cfg.playerLineHoldWeightVsAi;
              wA = 1.0 - wB;
            } else if (aPlayerHoldsVsAi) {
              wA = rowPass3Cfg.playerLineHoldWeightVsAi;
              wB = 1.0 - wA;
            } else if (aRearMoverVsEstablished) {
              // Pro right-of-way: established rider ahead owns their line; rear AI overtaker absorbs separation
              wB = rowPass3Cfg.establishedAheadWeightVsRearMover;
              wA = 1.0 - wB;
            } else if (bDominatesTrain) {
              wA = 0.96;
              wB = 0.04;
            } else if (aDominatesTrain && !bEstablishedAhead) {
              wA = 0.06;
              wB = 0.94;
            } else if (bDominatesChase) {
              wA = 0.94;
              wB = 0.06;
            } else if (aDominatesChase && !bEstablishedAhead) {
              wA = 0.08;
              wB = 0.92;
            } else if (bDominatesActiveDuty) {
              wB = aHoldingWheel ? dutyCfg.pass3WeightVsWheelHolder : dutyCfg.pass3WeightVsPassive;
              wA = 1.0 - wB;
            } else if (aDominatesActiveDuty && !bEstablishedAhead) {
              wA = bHoldingWheel ? dutyCfg.pass3WeightVsWheelHolder : dutyCfg.pass3WeightVsPassive;
              wB = 1.0 - wA;
            } else if (aNoseProtectorVsRival && !bEstablishedAhead) {
              const protCfg = TEAM_TACTICS_CONFIG.protect;
              wA = bPriority ? protCfg.pass3WeightVsPriorityRival : protCfg.pass3WeightVsRival;
              wB = 1.0 - wA;
            } else if (bNoseProtectorVsRival) {
              const protCfg = TEAM_TACTICS_CONFIG.protect;
              wB = aPriority ? protCfg.pass3WeightVsPriorityRival : protCfg.pass3WeightVsRival;
              wA = 1.0 - wB;
            } else if (bCanStealAWheel) {
              wA = 0.88;
              wB = 0.12;
            } else if (aOutsideExitVsPassive) {
              // Exiting rider absorbs 92% of separation gliding straight outward; cruiser barely flinches (8%)
              const exitStayW = PELOTON_POSITIONING_CONFIG.speedElongation.outsideExitPass3Weight;
              wA = 1.0 - exitStayW;
              wB = exitStayW;
            } else if (bOutsideExitVsPassive) {
              const exitStayW = PELOTON_POSITIONING_CONFIG.speedElongation.outsideExitPass3Weight;
              wA = exitStayW;
              wB = 1.0 - exitStayW;
            } else if (bPriority && !aPriority) {
              wB = aHoldingWheel ? 0.72 : 0.20;
              wA = 1.0 - wB;
            } else if (aPriority && !bPriority && !bEstablishedAhead) {
              wA = bHoldingWheel ? 0.72 : 0.20;
              wB = 1.0 - wA;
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

            const botErgInwardPush = a.isBotErgRacePack && b.isBotErgRacePack && penSoft < 0.37;
            if (
              !aPlayerHoldsVsAi &&
              !bPlayerHoldsVsAi &&
              !aRearMoverVsEstablished &&
              (botErgInwardPush ||
                (a.isDraftingOrCruising &&
                  b.isDraftingOrCruising &&
                  penSoft < 0.37 &&
                  b.envMaxM - b.envMinM >= 1.8))
            ) {
              const aOutsidePush =
                (-dir < 0 && a.laneM <= a.envMinM + 0.06 && b.laneM < b.envMaxM - 0.30) ||
                (-dir > 0 && a.laneM >= a.envMaxM - 0.06 && b.laneM > b.envMinM + 0.30);
              const bOutsidePush =
                (dir < 0 && b.laneM <= b.envMinM + 0.06 && a.laneM < a.envMaxM - 0.30) ||
                (dir > 0 && b.laneM >= b.envMaxM - 0.06 && a.laneM > a.envMinM + 0.30);
              if (aOutsidePush && !bOutsidePush) {
                wA = 0.10;
                wB = 0.90;
              } else if (bOutsidePush && !aOutsidePush) {
                wA = 0.90;
                wB = 0.10;
              }
            }

            // Tier 1 (Hard Core < ~0.48m): strict non-overlap for frames/wheels/bars;
            // Tier 2 (Soft Buffer ~0.48..0.82m): gentle shoulder-rubbing lateral separation without braking.
            let deltaA: number;
            let deltaB: number;
            if (penHard > 0) {
              a.hadHardCoreContact = true;
              b.hadHardCoreContact = true;
              const bothCalmPack =
                Math.max(a.cornerSeverity, b.cornerSeverity) < 0.08 &&
                (a.isDraftingOrCruising || a.isBotErgRacePack) &&
                (b.isDraftingOrCruising || b.isBotErgRacePack) &&
                !a.isMovingUp &&
                !b.isMovingUp &&
                !a.isSprinting &&
                !b.isSprinting &&
                !a.isAttacking &&
                !b.isAttacking &&
                !a.isChasing &&
                !b.isChasing &&
                a.playerLaneSideDir === 0 &&
                b.playerLaneSideDir === 0;
              const hardPushScale = bothCalmPack ? 0.78 : 0.98;
              const hardPush = penHard * hardPushScale * Math.max(0.75, tipStrength);
              const softPush = Math.max(0, penSoft - penHard) * (bothCalmPack ? 0.28 : 0.44) * tipStrength;
              // Cohesive sprint trains, established riders ahead, and the line-holding human player
              // absorb minimal Hard-Core deflection while guaranteeing strict physical frame non-overlap.
              const isPlayerVsFullTrain =
                (aFullSprintTrain && bPlayerHoldingLine) ||
                (bFullSprintTrain && aPlayerHoldingLine);
              const hardMinW =
                isPlayerVsFullTrain
                  ? rowPass3Cfg.playerSprintTrainHardCoreMinWeight
                  : aPlayerHoldsVsAi || bPlayerHoldsVsAi
                  ? rowPass3Cfg.playerLineHoldHardCoreMinWeight
                  : aRearMoverVsEstablished
                  ? rowPass3Cfg.establishedAheadHardCoreMinWeight
                  : aFullSprintTrain || bFullSprintTrain
                  ? 0.10
                  : aGluedLeaderVsRival || bGluedLeaderVsRival
                  ? glueCfg.hardCoreMinWeight
                  : aTetheredVsRival || bTetheredVsRival
                  ? tetherCfg.hardCoreMinWeight
                  : aPlayerEscape || bPlayerEscape
                  ? blockedPass3Cfg.playerEscapeHardCoreMinWeight
                  : aDominatesChase || bDominatesChase
                  ? 0.12
                  : aDominatesActiveDuty || bDominatesActiveDuty
                  ? dutyCfg.hardCoreMinWeight
                  : aOutsideExitVsPassive || bOutsideExitVsPassive
                  ? PELOTON_POSITIONING_CONFIG.speedElongation.outsideExitPass3Weight
                  : 0.24;
              const hardWA =
                a.effectiveRotatingOff !== b.effectiveRotatingOff
                  ? wA
                  : clamp(wA, hardMinW, 1.0 - hardMinW);
              const hardWB = 1.0 - hardWA;
              deltaA = -dir * (hardPush * hardWA + softPush * wA);
              deltaB = dir * (hardPush * hardWB + softPush * wB);
            } else {
              if ((effectiveSignedSep < 0.68 && dDist < 1.35) || isActivePassPair) {
                a.hadTightSoftContact = true;
                b.hadTightSoftContact = true;
              }
              const isCalmSoftPair =
                !isActivePassPair &&
                (effectiveSignedSep >= 0.68 || dDist >= 1.35) &&
                (a.isDraftingOrCruising || a.isBotErgRacePack) &&
                (b.isDraftingOrCruising || b.isBotErgRacePack) &&
                !a.isMovingUp &&
                !b.isMovingUp &&
                !a.isSprinting &&
                !b.isSprinting &&
                !a.isAttacking &&
                !b.isAttacking;
              const softPushCoeff = isCalmSoftPair
                ? PELOTON_POSITIONING_CONFIG.wheelDiscipline.calmSoftBufferPushScale
                : 0.36;
              // Checkpoint 3A: Strictly positional projection bounded by minimum penetration depth
              // (never accumulate outward spring bias into sepLatBiasM that overshoots clearance).
              const push = Math.min(penSoft, penSoft * softPushCoeff * tipStrength);
              deltaA = -dir * push * wA * 0.45;
              deltaB = dir * push * wB * 0.45;
            }

            // Soft-buffer containment: keep passive cruising peloton riders tucked inside the right-biased band
            // instead of spilling outward into the open left move-up channel (Hard-Core non-overlap stays unrestricted).
            const clampSoftEnvA =
              penHard <= 0 &&
              !a.isPlayer &&
              !a.isProtectedLeaderGlued &&
              (a.isBotErgRacePack ||
                (a.isDraftingOrCruising && a.archetype === 'peloton' && !a.isNeutralized));
            const clampSoftEnvB =
              penHard <= 0 &&
              !b.isPlayer &&
              !b.isProtectedLeaderGlued &&
              (b.isBotErgRacePack ||
                (b.isDraftingOrCruising && b.archetype === 'peloton' && !b.isNeutralized));
            const softEnvPadA = a.isBotErgRacePack ? 0.08 : 0.12;
            const softEnvPadB = b.isBotErgRacePack ? 0.08 : 0.12;
            const minBoundA = clampSoftEnvA
              ? Math.min(Math.max(a.minLaneM, a.envMinM - softEnvPadA), a.laneM)
              : Math.min(a.minLaneM, a.laneM);
            const maxBoundA = clampSoftEnvA
              ? Math.max(Math.min(a.maxLaneM, a.envMaxM + softEnvPadA), a.laneM)
              : Math.max(a.maxLaneM, a.laneM);
            const minBoundB = clampSoftEnvB
              ? Math.min(Math.max(b.minLaneM, b.envMinM - softEnvPadB), b.laneM)
              : Math.min(b.minLaneM, b.laneM);
            const maxBoundB = clampSoftEnvB
              ? Math.max(Math.min(b.maxLaneM, b.envMaxM + softEnvPadB), b.laneM)
              : Math.max(b.maxLaneM, b.laneM);

            const maxPairCurv3 = Math.max(
              Math.abs(a.localRoadCurvRadPerM),
              Math.abs(b.localRoadCurvRadPerM)
            );
            const isStraightPair3 = maxPairCurv3 < 0.005;
            if (isStraightPair3) {
              const maxP3Step = 1.15 * dt;
              deltaA = clamp(deltaA, -maxP3Step, maxP3Step);
              deltaB = clamp(deltaB, -maxP3Step, maxP3Step);
            }
            const refl3 = isStraightPair3 ? 0.85 : 1.0;

            const prevA = a.laneM;
            const nextA = clamp(prevA + deltaA, minBoundA, maxBoundA);
            const unappliedA = deltaA - (nextA - prevA);

            const prevB = b.laneM;
            const adjDeltaB = deltaB - unappliedA * refl3;
            const nextB = clamp(prevB + adjDeltaB, minBoundB, maxBoundB);
            const unappliedB = adjDeltaB - (nextB - prevB);

            b.laneM = nextB;
            const finalA = clamp(nextA - unappliedB * refl3, minBoundA, maxBoundA);
            a.laneM = finalA;
            if (
              isStraightPair3 &&
              Math.abs(b.visualDistM - a.visualDistM) < 1.85 &&
              (Math.abs(unappliedA) > 0.0025 || Math.abs(unappliedB) > 0.0025)
            ) {
              let victim = a.visualDistM <= b.visualDistM ? a : b;
              if (victim.isSprinting || victim.isAttacking) {
                victim = victim === a ? b : a;
              }
              if (!victim.isSprinting && !victim.isAttacking) {
                victim.edgePinchHoldSec = Math.max(victim.edgePinchHoldSec, 0.20);
                victim.edgePinchYieldMps = Math.max(
                  victim.edgePinchYieldMps,
                  clamp(0.22 + (Math.abs(unappliedA) + Math.abs(unappliedB)) * 6.0, 0.22, 0.38)
                );
                if (isLastIter) {
                  victim.bumperTargetDeltaM = Math.min(victim.bumperTargetDeltaM, -0.14);
                }
              }
            }
            const corrA = Math.abs(finalA - prevA);
            const corrB = Math.abs(nextB - prevB);
            // Checkpoint 3A: Continuous zero-restitution (e = 0) contact velocity projection.
            // Smoothly damp closing relative lateral velocity without single-frame jerk spikes or
            // outward bounce, while preserving shared corner-carving velocity inside active bends.
            if (corrA > 1e-4 || corrB > 1e-4) {
              const vRelNormal = (b.laneVelMps - a.laneVelMps) * dir;
              if (vRelNormal < 0) {
                const aExemptVel = isInelasticContactExempt(a);
                const bExemptVel = isInelasticContactExempt(b);
                const vWA = aExemptVel && !bExemptVel ? 0.15 : bExemptVel && !aExemptVel ? 0.85 : wA;
                const vWB = 1.0 - vWA;
                const inelasticAlpha = 1 - Math.exp(-16.0 * dt);
                const cancelImpulse = -vRelNormal * inelasticAlpha;
                a.laneVelMps -= dir * cancelImpulse * vWA;
                b.laneVelMps += dir * cancelImpulse * vWB;
              }
              const penDamp = Math.exp(-10.0 * dt);
              const appliedA3 = finalA - prevA;
              const appliedB3 = nextB - prevB;
              const aCarvingTurn3 =
                Math.abs(a.localRoadCurvRadPerM) >= 0.005 &&
                (a.idealLineOffsetM - a.laneM) * a.laneVelMps > 0;
              const bCarvingTurn3 =
                Math.abs(b.localRoadCurvRadPerM) >= 0.005 &&
                (b.idealLineOffsetM - b.laneM) * b.laneVelMps > 0;
              if (
                appliedA3 * a.laneVelMps < 0 &&
                !aCarvingTurn3 &&
                !isInelasticContactExempt(a)
              ) {
                a.laneVelMps *= penDamp;
              }
              if (
                appliedB3 * b.laneVelMps < 0 &&
                !bCarvingTurn3 &&
                !isInelasticContactExempt(b)
              ) {
                b.laneVelMps *= penDamp;
              }
            }
            if (corrA > maxIterCorr) maxIterCorr = corrA;
            if (corrB > maxIterCorr) maxIterCorr = corrB;
          }

          // Final pass emergency longitudinal bumper ONLY on Hard-Core frame/wheel overlap (never in Soft Buffer).
          // Accumulate into `bumperTargetDeltaM` so pair order never flips mid-sweep, and apply with
          // rate-limited attack/release envelopes after the solver loop completes.
          if (isLastIter) {
            const absLatAfter = Math.abs(b.laneM - a.laneM);
            const aFullTrainBumper =
              a.isInActiveSprintTrain &&
              !a.effectiveRotatingOff &&
              (a.sprintTrainStatus === 'IN_TRAIN' ||
                a.sprintTrainStatus === 'LAUNCHING' ||
                a.sprintTrainSlotIndex === 0 ||
                a.hasTrailingTrainTeammate ||
                a.followTargetId !== null);
            const bFullTrainBumper =
              b.isInActiveSprintTrain &&
              !b.effectiveRotatingOff &&
              (b.sprintTrainStatus === 'IN_TRAIN' ||
                b.sprintTrainStatus === 'LAUNCHING' ||
                b.sprintTrainSlotIndex === 0 ||
                b.hasTrailingTrainTeammate ||
                b.followTargetId !== null);
            const aProtTrain =
              (aFullTrainBumper || a.isProtectedLeaderGlued) && !a.effectiveRotatingOff;
            const bProtTrain =
              (bFullTrainBumper || b.isProtectedLeaderGlued || (b.isPlayer && b.playerLaneSideDir === 0)) &&
              !b.effectiveRotatingOff;
            const latWindow =
              a.bumperHoldTimerSec > 0 || b.bumperHoldTimerSec > 0
                ? hardCoreLat
                : hardCoreLat - 0.02;
            if (
              absLatAfter < latWindow &&
              (a.maxNegOffsetM > 0 || (b.maxPosOffsetM > 0 && b.playerLaneSideDir === 0))
            ) {
              const neededPush = Math.min(0.22, (MIN_LONG_M - dDist) * 0.5);
              if (a.maxNegOffsetM > 0 && !(aProtTrain && !bProtTrain)) {
                if (-neededPush < a.bumperTargetDeltaM) {
                  a.bumperTargetDeltaM = -neededPush;
                }
                a.bumperHoldTimerSec = BUMPER_HOLD_SEC;
              }
              if (
                dDist < 1.5 &&
                b.maxPosOffsetM > 0 &&
                b.playerLaneSideDir === 0 &&
                !b.isPlayer &&
                !(bProtTrain && !aProtTrain)
              ) {
                const bPush = aProtTrain && !bProtTrain
                  ? Math.min(0.14, (1.6 - dDist) * 0.35)
                  : Math.min(0.08, (1.5 - dDist) * 0.25);
                if (bPush > b.bumperTargetDeltaM) {
                  b.bumperTargetDeltaM = bPush;
                }
                b.bumperHoldTimerSec = BUMPER_HOLD_SEC;
              }
            }
          }
        }
      }
      if (!isLastIter && maxIterCorr < PASS3_EARLY_EXIT_M) {
        break;
      }
    }

    // Apply accumulated Pass 3 longitudinal bumper deltas once per frame with rate-limited
    // attack/release envelopes (zero mid-loop rank flips or hard on/off snapping).
    const maxBumperAttackStep = Math.min(SEP_MAX_LONG_VEL_MPS, BUMPER_ATTACK_RATE_MPS) * dt;
    const maxBumperReleaseStep = BUMPER_RELEASE_RATE_MPS * dt;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const bDelta = st.bumperTargetDeltaM;
      if (bDelta !== 0) {
        const clampedStep = clamp(bDelta, -maxBumperAttackStep, maxBumperAttackStep);
        const minLongB = Math.min(-st.maxNegOffsetM, st.visualDistOffsetM);
        const maxLongB = Math.max(st.maxPosOffsetM, st.visualDistOffsetM);
        st.visualDistOffsetM = clamp(st.visualDistOffsetM + clampedStep, minLongB, maxLongB);
        st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
      } else if (st.bumperHoldTimerSec <= 0) {
        const distDiff =
          st.targetVisualDistOffsetM - st.wheelClearEaseOffsetM - st.visualDistOffsetM;
        if (Math.abs(distDiff) > 1e-4 && Math.abs(distDiff) > maxBumperReleaseStep * 4) {
          // Gently bleed residual bumper displacement toward target offset
          const relStep = clamp(distDiff, -maxBumperReleaseStep, maxBumperReleaseStep);
          const nextOff = clamp(
            st.visualDistOffsetM + relStep,
            Math.min(-st.maxNegOffsetM, st.visualDistOffsetM),
            Math.max(st.maxPosOffsetM, st.visualDistOffsetM)
          );
          st.visualDistOffsetM = nextOff;
          st.visualDistM = st.smoothBaseDistM + st.visualDistOffsetM;
        }
      }
    }

    // Strict per-frame velocity cap on cumulative Pass 3 separation impulses (zero violent sideways kicks),
    // with Hard Core frame contact allowed to match fast-evade steering speed so bikes cannot outrun separation.
    const maxSoftKickMps = Math.min(
      SEP_MAX_LAT_VEL_MPS,
      PELOTON_POSITIONING_CONFIG.magneticSlot.maxLateralKickMps
    );
    const maxHardSepLat = MAX_LANE_VEL_SPRINT_OR_EVADE_MPS * dt;
    const maxSepLong = SEP_MAX_LONG_VEL_MPS * dt;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      if (!st.hasRenderedOnce) continue;

      const phaseBumpScale = getPhaseBumpToleranceScale(st.racePhaseTension);
      const isCalmSoftSepRider =
        (st.isDraftingOrCruising || st.isBotErgRacePack) &&
        !st.isMovingUp &&
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.effectiveRotatingOff &&
        st.passTargetId === null &&
        st.playerLaneSideDir === 0 &&
        st.surgeSlipTimerSec <= 0 &&
        st.sprintTrainStatus === 'IDLE' &&
        !st.isActivelyChasing;
      // Early calm race (phaseBumpScale > 1) uses softer gentle nudges; choke points are crisper, never > maxLateralKickMps
      const baseRiderSoftSepVel = Math.min(
        PELOTON_POSITIONING_CONFIG.magneticSlot.maxLateralKickMps,
        maxSoftKickMps / Math.max(0.85, phaseBumpScale)
      );
      const riderSoftSepVel = isCalmSoftSepRider
        ? Math.min(baseRiderSoftSepVel, st.hadTightSoftContact ? 0.58 : 0.42)
        : baseRiderSoftSepVel;
      const riderHardSepVel =
        isCalmSoftSepRider && st.cornerSeverity < 0.08
          ? Math.min(MAX_LANE_VEL_SPRINT_OR_EVADE_MPS, 0.85)
          : MAX_LANE_VEL_SPRINT_OR_EVADE_MPS;
      const maxSepLat = st.hadHardCoreContact ? riderHardSepVel * dt : riderSoftSepVel * dt;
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
      if (this.frameCounter > 1 && Math.abs(st.localRoadCurvRadPerM) < 0.004) {
        const maxStraightLaneStep = 1.55 * dt;
        const minSB = Math.min(st.minLaneM, st.prevLaneM);
        const maxSB = Math.max(st.maxLaneM, st.prevLaneM);
        st.laneM = clamp(
          st.laneM,
          Math.max(minSB, st.prevLaneM - maxStraightLaneStep),
          Math.min(maxSB, st.prevLaneM + maxStraightLaneStep)
        );
      }
      if (st.hadHardCoreContact) {
        st.hardCoreHoldTimerSec = CONTACT_HYSTERESIS_HOLD_SEC;
      } else if (
        st.isDraftingOrCruising &&
        !st.isPlayer &&
        Math.abs(st.laneM - st.preSepLaneM) > 0.08
      ) {
        // Heavily damped target absorption on substantial soft-buffer shifts only so tiny
        // shoulder brushes never walk calm cruisers into neighboring lanes.
        st.targetLaneM = clamp(st.targetLaneM + (st.laneM - st.targetLaneM) * 0.12, st.minLaneM, st.maxLaneM);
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

      // Blocked-wall bailout: if Pass 3 pushes an active-duty filterer opposite their
      // committed side for > 1.0 s without forward progress, release with a 2.5 s cooldown.
      if (
        st.activeDutyFilterActive &&
        st.activeDutyFilterSide !== 0 &&
        !st.effectiveRotatingOff
      ) {
        const gEndRank = this.groupEndRank[st.groupIndex];
        const groupFrontSt =
          gEndRank >= 0 && gEndRank < count
            ? this.activeStates[this.sortedIndices[gEndRank]]
            : null;
        const relDistM =
          st.visualDistM - (groupFrontSt ? groupFrontSt.visualDistM : st.visualDistM);
        const madeForwardProgress =
          Number.isFinite(st.activeDutyBestRelDistM) &&
          relDistM > st.activeDutyBestRelDistM + 0.25;
        if (!Number.isFinite(st.activeDutyBestRelDistM) || madeForwardProgress) {
          st.activeDutyBestRelDistM = relDistM;
          st.activeDutyOpposedSec = 0;
        } else {
          const pushOpposesFilter = latDelta * st.activeDutyFilterSide < -1e-4;
          if (pushOpposesFilter) {
            st.activeDutyOpposedSec += dt;
          } else {
            st.activeDutyOpposedSec = Math.max(0, st.activeDutyOpposedSec - dt * 0.5);
          }
          if (st.activeDutyOpposedSec > 1.0) {
            st.activeDutyFilterActive = false;
            st.activeDutyFilterSide = 0;
            st.activeDutyFilterStaggerIdx = 0;
            st.activeDutyOpposedSec = 0;
            st.activeDutyBestRelDistM = NaN;
            const rider = riders[i];
            rider.activeDutyFilterActive = false;
            rider.activeDutyFilterSide = 0;
            rider.activeDutyFilterCommitSec = 0;
            rider.activeDutyFilterBlockerId = null;
            rider.activeDutyFilterStaggerIdx = 0;
            rider.blockedDurationSec = 0;
            triggerActiveDutyFilterCooldown(rider, 2.5);
          }
        }
      } else {
        st.activeDutyOpposedSec = 0;
        st.activeDutyBestRelDistM = NaN;
      }
    }

    // -------------------------------------------------------------------------
    // Pass 3.5 (Checkpoint 3A): Viscous Lateral Velocity Matching ("Shoulder-Rub" Damping)
    // -------------------------------------------------------------------------
    // Whenever two riders sit within ~0.18 m of their lateral separation buffer (|ds| < 2.1 m),
    // blend their relative lateral velocity (vLat_A - vLat_B) smoothly toward zero so side-by-side
    // pairs move calmly together without vibrating or bouncing apart. Active exemptions stay crisp.
    const SHOULDER_MATCH_LONG_M = 2.10;
    const SHOULDER_MATCH_LAT_M = 1.00; // ~0.82 m soft buffer + 0.18 m viscous contact shell
    const shoulderViscousAlpha = 1 - Math.exp(-6.5 * dt);
    for (let i = 0; i < count; i++) {
      this.shoulderVelMatchSum[i] = 0;
      this.shoulderVelMatchWeight[i] = 0;
    }
    this.sortIndicesByVisualDist(count);
    for (let aRank = 0; aRank < count; aRank++) {
      const aIdx = this.sortedIndices[aRank];
      const a = this.activeStates[aIdx]!;
      const aExempt = isInelasticContactExempt(a);
      for (let bRank = aRank + 1; bRank < count; bRank++) {
        const bIdx = this.sortedIndices[bRank];
        const b = this.activeStates[bIdx]!;
        const dDist = b.visualDistM - a.visualDistM;
        if (dDist >= SHOULDER_MATCH_LONG_M + DIST_TIE_EPS_M) break;
        if (dDist >= SHOULDER_MATCH_LONG_M) continue;

        const absLat = Math.abs(b.laneM - a.laneM);
        if (absLat > SHOULDER_MATCH_LAT_M) continue;

        const bExempt = isInelasticContactExempt(b);
        if (aExempt && bExempt) continue;

        const proxLat = 1.0 - smoothstep01((absLat - 0.68) / (SHOULDER_MATCH_LAT_M - 0.68));
        const proxLong = 1.0 - smoothstep01((dDist - 1.25) / (SHOULDER_MATCH_LONG_M - 1.25));
        const pairW = proxLat * proxLong;
        if (pairW <= 1e-3) continue;

        const vMid = aExempt
          ? a.laneVelMps
          : bExempt
          ? b.laneVelMps
          : 0.5 * (a.laneVelMps + b.laneVelMps);
        if (!aExempt) {
          this.shoulderVelMatchSum[aIdx] += vMid * pairW;
          this.shoulderVelMatchWeight[aIdx] += pairW;
        }
        if (!bExempt) {
          this.shoulderVelMatchSum[bIdx] += vMid * pairW;
          this.shoulderVelMatchWeight[bIdx] += pairW;
        }
      }
    }
    for (let i = 0; i < count; i++) {
      const wSum = this.shoulderVelMatchWeight[i];
      if (wSum > 1e-4) {
        const st = this.activeStates[i]!;
        const targetMatchVel = this.shoulderVelMatchSum[i] / wSum;
        const blend = Math.min(1.0, shoulderViscousAlpha * Math.min(1.0, wSum));
        st.laneVelMps += (targetMatchVel - st.laneVelMps) * blend;
      }
    }

    // -------------------------------------------------------------------------
    // Pass 4: Critically-Damped Render Output Layer, Smooth Steer Yaw & 3D Aero Sync
    // -------------------------------------------------------------------------
    const renderLaneAlpha = 1 - Math.exp(-RENDER_LANE_SMOOTH_RATE * dt);
    const renderDistAlpha = 1 - Math.exp(-RENDER_DIST_SMOOTH_RATE * dt);
    const maxRenderDistStep = RENDER_DIST_MAX_RATE_MPS * dt;
    const velAlpha = 1 - Math.exp(-10.0 * dt);
    const yawAlpha = 1 - Math.exp(-5.5 * dt);

    // Refresh sorted rank lookup from Pass 3's final visualDistM order for O(neighbors) crush detection
    for (let r = 0; r < count; r++) {
      this.rankOfIndex[this.sortedIndices[r]] = r;
    }

    let hasAnyActiveRelief = false;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const isNarrowingRender =
        st.renderLaneM < st.minLaneM - 0.05 || st.renderLaneM > st.maxLaneM + 0.05;

      let isFastLat =
        st.sprintTrainStatus !== 'IDLE' ||
        st.effectiveRotatingOff ||
        st.chaseStatus === 'PEELING_OFF' ||
        isNarrowingRender;

      if (!isFastLat) {
        const wantsSlipFast = st.surgeSlipTimerSec > 0 && st.surgeSlipSide !== 0;
        const wantsIntentFast =
          st.isSprinting ||
          st.isAttacking ||
          st.isChasing ||
          st.isActivelyChasing ||
          (st.playerLaneSideDir !== 0 && Math.abs(st.targetLaneM - st.renderLaneM) > 0.25);

        if (wantsSlipFast || wantsIntentFast) {
          // Zero-GC lateral clearance check around `st` so boxed-in riders inside shoulder-to-shoulder
          // crushes never thrash `isFastLat` and fight Pass 4b.
          const myRank = this.rankOfIndex[i];
          let hasLeftWall = false;
          let hasRightWall = false;
          let hasSlipSideClear = true;
          for (let r = myRank - 1; r >= 0; r--) {
            const peer = this.activeStates[this.sortedIndices[r]]!;
            if (st.visualDistM - peer.visualDistM > 1.45) break;
            const dLane = peer.laneM - st.laneM;
            if (dLane < -0.10 && dLane >= -0.85) hasLeftWall = true;
            else if (dLane > 0.10 && dLane <= 0.85) hasRightWall = true;
            if (wantsSlipFast && dLane * st.surgeSlipSide > 0.05 && Math.abs(dLane) < 0.82) {
              hasSlipSideClear = false;
            }
          }
          for (let r = myRank + 1; r < count; r++) {
            const peer = this.activeStates[this.sortedIndices[r]]!;
            if (peer.visualDistM - st.visualDistM > 1.45) break;
            const dLane = peer.laneM - st.laneM;
            if (dLane < -0.10 && dLane >= -0.85) hasLeftWall = true;
            else if (dLane > 0.10 && dLane <= 0.85) hasRightWall = true;
            if (wantsSlipFast && dLane * st.surgeSlipSide > 0.05 && Math.abs(dLane) < 0.82) {
              hasSlipSideClear = false;
            }
          }
          const isBoxedShoulder = hasLeftWall && hasRightWall;
          if (!isBoxedShoulder) {
            isFastLat = (wantsSlipFast && hasSlipSideClear) || wantsIntentFast;
          }
        }
      }
      const wdRenderCfg = PELOTON_POSITIONING_CONFIG.wheelDiscipline;
      const isDeliberatePassRender = !isFastLat && st.passTargetId !== null;
      const isPlayerAutoSeekRender =
        !isFastLat && !isDeliberatePassRender && st.isPlayerAutoSeekingDraft;
      const calmCfgRender = PELOTON_POSITIONING_CONFIG.calmStability;
      const rawWasPushed =
        st.hadHardCoreContact ||
        Math.abs(st.laneM - st.preSepLaneM) > calmCfgRender.softSepWasPushedThresholdM;
      if (rawWasPushed) {
        st.sepPushHoldTimerSec = CONTACT_HYSTERESIS_HOLD_SEC;
      }
      const wasPushedBySep =
        rawWasPushed || st.hardCoreHoldTimerSec > 0 || st.sepPushHoldTimerSec > 0;
      const hasRenderLag = Math.abs(st.laneM - st.renderLaneM) > 0.16;
      const isHighSpeedRibbonRender =
        st.speedMps >= 13.9 && st.envMaxM - st.envMinM <= 1.45;
      const isOutsideRenderEnv =
        st.isDraftingOrCruising &&
        st.grade < 0.045 &&
        ((st.corridorHalfSpanM < 2.2 &&
          (st.renderLaneM < st.envMinM - 0.45 || st.renderLaneM > st.envMaxM + 0.45)) ||
          (isHighSpeedRibbonRender &&
            (st.renderLaneM < st.envMinM - 0.14 || st.renderLaneM > st.envMaxM + 0.14)));
      const isPlayerSteerRender = !isFastLat && st.isPlayer && st.playerLaneSideDir !== 0;
      const isTrainOrSurfRender =
        st.isInActiveSprintTrain || st.sprintTrainStatus === 'WHEEL_SURFING';
      const isInTheWheelsRender =
        st.draftLeaderId !== null ||
        st.isWheelLocked ||
        st.isHoldingDraftLine ||
        st.tetheredTeammateId !== null ||
        st.playerAutoWheelId !== null;
      const climbRenderSteadyBlend =
        !isFastLat && !isPlayerSteerRender && !isDeliberatePassRender && !isPlayerAutoSeekRender && !isTrainOrSurfRender
          ? computeSteepClimbSteadyBlend(st) * getCornerCalmFactor(st.cornerSeverity)
          : 0;
      const isCalmDenseContactRider =
        !isFastLat &&
        !isPlayerSteerRender &&
        !isDeliberatePassRender &&
        !isPlayerAutoSeekRender &&
        !isTrainOrSurfRender &&
        !isOutsideRenderEnv &&
        !st.isYieldingCorridor &&
        !st.isSprinting &&
        !st.isAttacking &&
        !st.isChasing &&
        !st.isActivelyChasing &&
        !st.activeDutyFilterActive &&
        !st.isMovingUp &&
        st.surgeSlipTimerSec <= 0 &&
        st.passTargetId === null &&
        !st.isTetherLaneChangeActive &&
        st.playerLaneSideDir === 0 &&
        st.cornerSeverity < 0.08 &&
        st.archetype !== 'paceline' &&
        (st.isDraftingOrCruising || st.isBotErgRacePack || st.isNeutralized);
      const isCalmRenderBase =
        isCalmDenseContactRider &&
        !st.hadHardCoreContact &&
        !st.hadTightSoftContact &&
        st.hardCoreHoldTimerSec <= 0 &&
        !isOutsideRenderEnv &&
        (st.archetype === 'easy-bunch' ||
          st.isNeutralized ||
          st.isBotErgRacePack ||
          climbRenderSteadyBlend > 0.25 ||
          (!st.isPulling && (isInTheWheelsRender || st.isDraftingOrCruising || st.racePhaseTension < 0.72)));
      const renderCalmBlend = isCalmRenderBase ? getCornerCalmFactor(st.cornerSeverity) : 0;
      const sharpRenderBendFactor = smoothstep01(
        (Math.max(Math.abs(st.localRoadCurvRadPerM), Math.abs(st.upcomingCornerCurvRadPerM)) - 0.018) /
          0.032
      );
      const rawCornerLatBoost =
        st.cornerSeverity * clamp(st.speedMps * (0.12 + 0.08 * sharpRenderBendFactor), 0.20, 2.35);
      const absLocalRenderCurv = Math.abs(st.localRoadCurvRadPerM);
      const absNearRenderCurv = Math.abs(st.nearRoadCurvRadPerM);
      const approachingInflectionOrExitStraight =
        st.localRoadCurvRadPerM * st.nearRoadCurvRadPerM <= 0 ||
        ((st.isCornerExiting || st.isSCurveLinked) && absNearRenderCurv < absLocalRenderCurv);
      const isExitingRealBendRender =
        !st.isNeutralized &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        (Math.abs(st.idealLineSlopeMps) >= 0.30 || Math.abs(st.laneM - st.renderLaneM) > 0.25);
      const effRenderCurvForVelCap =
        isExitingRealBendRender
          ? Math.max(absLocalRenderCurv, absNearRenderCurv, Math.abs(st.idealPathCurvRadPerM))
          : st.localRoadCurvRadPerM * st.nearRoadCurvRadPerM < 0
          ? 0
          : approachingInflectionOrExitStraight
          ? Math.min(absLocalRenderCurv, absNearRenderCurv)
          : absLocalRenderCurv;
      const isLocalStraightRender = effRenderCurvForVelCap < 0.004 && !isExitingRealBendRender;
      const straightRibbonRenderMask = !st.isNeutralized
        ? 1 - smoothstep01((st.peakEffectivePathCurvRadPerM - 0.0006) / 0.0012)
        : 0;
      const ribbonRenderFfBlend =
        straightRibbonRenderMask > 0.01 && st.peakRibbonDeviationM > 0.12
          ? smoothstep01((st.peakRibbonDeviationM - 0.12) / 0.28) * straightRibbonRenderMask
          : 0;
      const hasCurveCarveFeedforward =
        (Math.abs(st.idealLineSlopeMps) >= 0.22 && (st.cornerSeverity > 0.10 || isExitingRealBendRender)) ||
        ribbonRenderFfBlend > 0.25;
      const localCurvRamp = isExitingRealBendRender
        ? Math.max(0.85, smoothstep01((effRenderCurvForVelCap - 0.004) / 0.012))
        : smoothstep01((effRenderCurvForVelCap - 0.004) / 0.012);
      const cornerLatBoost = isLocalStraightRender
        ? hasCurveCarveFeedforward
          ? Math.min(0.35, rawCornerLatBoost * 0.35)
          : 0
        : hasCurveCarveFeedforward
        ? Math.min(0.35, rawCornerLatBoost * 0.35) +
          (rawCornerLatBoost - Math.min(0.35, rawCornerLatBoost * 0.35)) * localCurvRamp
        : rawCornerLatBoost * localCurvRamp;
      const speedScaledRenderMaxVel = computeSpeedScaledMaxLatSpeedMps(st.speedMps);
      const upcomingRenderTurnSign =
        Math.abs(st.upcomingCornerCurvRadPerM) >= 0.015
          ? st.upcomingCornerCurvRadPerM > 0
            ? 1
            : -1
          : 0;
      const isSteeringIntoApexRender =
        upcomingRenderTurnSign !== 0 &&
        (st.laneM - st.renderLaneM) * upcomingRenderTurnSign > 0.1;
      const isActivelyCarvingRender =
        st.speedMps > 14.5 ||
        st.isSCurveLinked ||
        Math.abs(st.localRoadCurvRadPerM) >= 0.008 ||
        Math.abs(st.idealLineSlopeMps) >= 0.20 ||
        isExitingRealBendRender ||
        isSteeringIntoApexRender;
      const cornerRenderCarveBlend =
        !st.isNeutralized &&
        climbRenderSteadyBlend < 0.5 &&
        (st.cornerSeverity > 0.08 || isExitingRealBendRender) &&
        isActivelyCarvingRender &&
        (!isLocalStraightRender || hasCurveCarveFeedforward)
          ? smoothstep01((Math.max(st.cornerSeverity, isExitingRealBendRender ? 0.32 : 0) - 0.08) / 0.24)
          : 0;
      const rawCurvedPathVelCap =
        cornerRenderCarveBlend > 0
          ? speedScaledRenderMaxVel +
            (clamp(
              st.speedMps * (0.24 + 0.08 * sharpRenderBendFactor),
              MIN_PATH_LAT_SPEED_MPS,
              3.65
            ) -
              speedScaledRenderMaxVel) *
              cornerRenderCarveBlend
          : speedScaledRenderMaxVel;
      const straightPathVelCap = hasCurveCarveFeedforward
        ? 1.72
        : Math.min(1.58, speedScaledRenderMaxVel);
      const cornerRenderPathVelCap = isLocalStraightRender
        ? straightPathVelCap
        : straightPathVelCap + (rawCurvedPathVelCap - straightPathVelCap) * localCurvRamp;
      const densePackSimVelCap =
        isCalmDenseContactRider && !isCalmRenderBase && cornerRenderCarveBlend < 0.25
          ? 0.50
          : MAX_LANE_VEL_MPS;
      const baseMaxVel = isFastLat
        ? MAX_LANE_VEL_SPRINT_OR_EVADE_MPS
        : isPlayerSteerRender
        ? wdRenderCfg.playerSteerLaneVelMps
        : isDeliberatePassRender
        ? wdRenderCfg.deliberatePassLaneVelMps
        : isPlayerAutoSeekRender
        ? wdRenderCfg.playerAutoSeekLaneVelMps
        : Math.min(
            densePackSimVelCap,
            MAX_LANE_VEL_MPS + (CALM_LANE_VEL_MPS - MAX_LANE_VEL_MPS) * renderCalmBlend
          );
      const ribbonRenderVelFloor =
        ribbonRenderFfBlend > 0
          ? Math.min(1.68, Math.max(Math.abs(st.idealLineSlopeMps), 1.45) * ribbonRenderFfBlend)
          : 0;
      const isCarvingExitOrCurvedRender =
        (Math.abs(st.localRoadCurvRadPerM) > 0.004 ||
          (st.isCornerExiting && Math.abs(st.idealPathCurvRadPerM) > 0.004)) &&
        Math.abs(st.targetLaneM - st.idealLineOffsetM) <= 0.35 &&
        !st.hadHardCoreContact &&
        !st.hadTightSoftContact;
      const isFollowingRacingLineRender = isCarvingExitOrCurvedRender;
      const cornerCarveRenderErr = Math.abs(st.laneM - st.renderLaneM);
      const cornerCarveRenderVelFloor =
        cornerRenderCarveBlend > 0 &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        isCarvingExitOrCurvedRender
          ? Math.min(
              cornerRenderPathVelCap,
              Math.max(Math.abs(st.idealLineSlopeMps) * 1.15, cornerCarveRenderErr * 2.0)
            ) * cornerRenderCarveBlend
          : 0;
      const rawMaxVel = Math.min(
        Math.max(baseMaxVel, baseMaxVel + cornerLatBoost, ribbonRenderVelFloor, cornerCarveRenderVelFloor),
        Math.max(cornerRenderPathVelCap, ribbonRenderVelFloor)
      );
      const straightMaxVelCap = 1.68;
      const maxVel = isLocalStraightRender
        ? Math.min(straightMaxVelCap, rawMaxVel)
        : Math.min(
            straightMaxVelCap + (rawMaxVel - straightMaxVelCap) * localCurvRamp,
            rawMaxVel
          );

      // Checkpoint 3A: Exact C1-smooth zero-restitution (e = 0) velocity reconciliation.
      // When Pass 3 projects a rider (`sepDelta != 0`), drain blocked momentum smoothly toward
      // `realizedVel` WITHOUT ever crossing zero or accelerating outward (strict e = 0: no bounce).
      const sepDelta = st.laneM - st.preSepLaneM;
      if (this.frameCounter <= 1) {
        st.laneVelMps = 0;
      } else if (Math.abs(sepDelta) > 1e-4) {
        const realizedVel = clamp((st.laneM - st.prevLaneM) / dt, -maxVel, maxVel);
        const curV = st.laneVelMps;
        // Zero-restitution target: can only reduce |v| toward 0 (never flip sign or boost outward)
        const inelasticTargetV =
          curV > 0
            ? clamp(realizedVel, 0, curV)
            : curV < 0
            ? clamp(realizedVel, curV, 0)
            : 0;
        const stExempt4 = isInelasticContactExempt(st);
        const drainAlpha = stExempt4 ? velAlpha * 0.45 : velAlpha;
        st.laneVelMps = clamp(
          curV + (inelasticTargetV - curV) * drainAlpha,
          -maxVel,
          maxVel
        );
      } else {
        const controllerVel = clamp((st.preSepLaneM - st.prevLaneM) / dt, -maxVel, maxVel);
        st.laneVelMps = clamp(
          st.laneVelMps + (controllerVel - st.laneVelMps) * velAlpha,
          -maxVel,
          maxVel
        );
      }

      if (!st.hasRenderedOnce) {
        st.renderLaneM = clamp(st.laneM, st.minLaneM, st.maxLaneM);
        st.prevRenderLaneM = st.renderLaneM;
        st.renderDistOffsetM = st.visualDistOffsetM;
        st.renderDistReliefM = 0;
        st.targetDistReliefM = 0;
        st.renderLaneVelMps = 0;
        st.prevRenderLaneVelMps = 0;
        st.latAccelMps2 = 0;
        st.hasRenderedOnce = true;
      } else {
        st.prevRenderLaneM = st.renderLaneM;
        const absPreLaneErr = Math.abs(st.laneM - st.renderLaneM);
        const densePackRenderVelCap =
          isCalmDenseContactRider && !isCalmRenderBase && cornerRenderCarveBlend < 0.25
            ? clamp(0.52 + Math.max(0, absPreLaneErr - 0.45) * 2.0, 0.52, RENDER_LANE_MAX_VEL_MPS)
            : RENDER_LANE_MAX_VEL_MPS;
        const baseRenderVel = isFastLat
          ? RENDER_LANE_MAX_VEL_SPRINT_MPS
          : isPlayerSteerRender
          ? wdRenderCfg.playerSteerLaneVelMps + 0.05
          : isDeliberatePassRender
          ? wdRenderCfg.deliberatePassRenderVelMps
          : isPlayerAutoSeekRender
          ? wdRenderCfg.playerAutoSeekLaneVelMps + 0.04
          : Math.min(
              densePackRenderVelCap,
              RENDER_LANE_MAX_VEL_MPS +
                (CALM_RENDER_LANE_MAX_VEL_MPS - RENDER_LANE_MAX_VEL_MPS) * renderCalmBlend
            );
        const rawRenderLatVel = Math.min(
          Math.max(baseRenderVel, baseRenderVel + cornerLatBoost, ribbonRenderVelFloor, cornerCarveRenderVelFloor),
          Math.max(cornerRenderPathVelCap, ribbonRenderVelFloor)
        );
        const rawMaxRenderLatVel =
          climbRenderSteadyBlend > 0
            ? Math.min(rawRenderLatVel, rawRenderLatVel + (0.42 - rawRenderLatVel) * climbRenderSteadyBlend)
            : rawRenderLatVel;
        const straightRenderVelCap = hasCurveCarveFeedforward ? 1.72 : 1.58;
        const maxRenderLatVel = isLocalStraightRender
          ? Math.min(straightRenderVelCap, rawMaxRenderLatVel)
          : Math.min(
              straightRenderVelCap + (rawMaxRenderLatVel - straightRenderVelCap) * localCurvRamp,
              rawMaxRenderLatVel
            );
        const baseRenderAccelCap =
          (isCalmDenseContactRider && cornerRenderCarveBlend < 0.25 ? 1.15 : PACK_TUNING.maxLatAccelMps2) +
          1.05 * sharpRenderBendFactor * cornerRenderCarveBlend;
        const maxRenderAccel =
          climbRenderSteadyBlend > 0
            ? Math.min(
                baseRenderAccelCap,
                baseRenderAccelCap + (0.75 - baseRenderAccelCap) * climbRenderSteadyBlend
              )
            : baseRenderAccelCap;
        // Critically damped 2nd-order render-layer tracker with bounded racing-line velocity
        // feedforward so bikes track bends visually in sync with physics without overshooting
        // st.laneM or spiking realized lateral acceleration.
        const renderMinB = isNarrowingRender
          ? Math.min(st.minLaneM, st.renderLaneM)
          : st.minLaneM;
        const renderMaxB = isNarrowingRender
          ? Math.max(st.maxLaneM, st.renderLaneM)
          : st.maxLaneM;
        const laneErr = st.laneM - st.renderLaneM;
        const absLaneErr = Math.abs(laneErr);
        const edgeRenderDistM =
          st.idealLineSlopeMps > 0 ? renderMaxB - st.renderLaneM : st.renderLaneM - renderMinB;
        const ffRenderEdgeClearM = Math.min(renderMaxB - st.renderLaneM, st.renderLaneM - renderMinB);
        const edgeRenderFfFade =
          ribbonRenderFfBlend > 0.05
            ? clamp((ffRenderEdgeClearM - 0.04) / 0.25, 0, 1)
            : clamp((edgeRenderDistM - 0.12) / 0.45, 0, 1);
        const errFfFade = clamp((absLaneErr - 0.04) / 0.28, 0, 1);
        const ffRenderVel =
          cornerRenderCarveBlend > 0.05 &&
          (errFfFade > 0 || Math.abs(st.idealLineSlopeMps) >= 0.35) &&
          (laneErr * st.idealLineSlopeMps >= -0.05 ||
            (!st.hadHardCoreContact && !st.hadTightSoftContact))
            ? clamp(st.idealLineSlopeMps, -maxRenderLatVel, maxRenderLatVel) *
              cornerRenderCarveBlend *
              0.88 *
              edgeRenderFfFade
            : 0;
        const ribbonRenderVelTarget =
          ribbonRenderFfBlend > 0.05
            ? st.laneVelMps +
              (clamp(st.idealLineSlopeMps, -maxRenderLatVel, maxRenderLatVel) * edgeRenderFfFade -
                st.laneVelMps) *
                ribbonRenderFfBlend *
                0.85
            : cornerRenderCarveBlend > 0.05 && ffRenderVel !== 0
            ? st.laneVelMps + (ffRenderVel - st.laneVelMps) * (0.65 * cornerRenderCarveBlend)
            : st.laneVelMps;
        const targetRenderVel = clamp(
          ribbonRenderVelTarget,
          -maxRenderLatVel,
          maxRenderLatVel
        );
        const velErr = targetRenderVel - st.renderLaneVelMps;
        const ribbonRenderFfAccel =
          ribbonRenderFfBlend > 0.05
            ? clamp(-st.localRoadCurvRadPerM * st.speedMps * st.speedMps, -3.4, 3.4) *
              ribbonRenderFfBlend *
              edgeRenderFfFade
            : 0;
        const cornerRenderFfAccel =
          cornerRenderCarveBlend > 0.05 &&
          isFollowingRacingLineRender &&
          st.peakEffectivePathCurvRadPerM >= 0.002 &&
          isCarvingExitOrCurvedRender
            ? clamp(
                (st.idealPathCurvRadPerM - st.localRoadCurvRadPerM) * st.speedMps * st.speedMps,
                -5.5,
                5.5
              ) *
              cornerRenderCarveBlend *
              edgeRenderFfFade
            : 0;
        const coordRenderFfAccel =
          Math.abs(ribbonRenderFfAccel) > Math.abs(cornerRenderFfAccel)
            ? ribbonRenderFfAccel
            : cornerRenderFfAccel;
        const tightCatchupBoost =
          sharpRenderBendFactor > 0.25 && absLaneErr > 0.55
            ? clamp((absLaneErr - 0.55) * 2.0, 0, 2.0) * sharpRenderBendFactor
            : cornerRenderCarveBlend > 0.25 && absLaneErr > 0.25
            ? clamp((absLaneErr - 0.25) * 2.2, 0, 1.6) * cornerRenderCarveBlend
            : 0;
        const rawEffMaxRenderAccel = Math.min(5.2, maxRenderAccel + tightCatchupBoost);
        const effMaxRenderAccel = Math.max(
          isLocalStraightRender
            ? Math.min(3.4, rawEffMaxRenderAccel)
            : Math.min(3.4 + (rawEffMaxRenderAccel - 3.4) * localCurvRamp, rawEffMaxRenderAccel),
          Math.abs(coordRenderFfAccel) > 1e-3
            ? Math.min(ribbonRenderFfBlend > 0.05 ? 3.4 : 6.0, Math.abs(coordRenderFfAccel) + 1.2)
            : 0
        );
        const renderOmega = 5.5;
        const springRenderAcc =
          renderOmega * renderOmega * laneErr + 2.0 * renderOmega * velErr + coordRenderFfAccel;
        let clampedRenderAcc = clamp(springRenderAcc, -effMaxRenderAccel, effMaxRenderAccel);
        const prevRenderVel = st.renderLaneVelMps;
        const renderBrakeAccelEff = maxRenderAccel * 0.65;
        if (prevRenderVel > 0) {
          const remMaxR = Math.max(0, renderMaxB - st.renderLaneM - prevRenderVel * dt * 0.5);
          const stopVelPosR = Math.sqrt(2 * renderBrakeAccelEff * remMaxR);
          if (prevRenderVel + clampedRenderAcc * dt > stopVelPosR) {
            clampedRenderAcc = -maxRenderAccel;
          }
        } else if (prevRenderVel < 0) {
          const remMinR = Math.max(0, st.renderLaneM - renderMinB + prevRenderVel * dt * 0.5);
          const stopVelNegR = Math.sqrt(2 * renderBrakeAccelEff * remMinR);
          if (prevRenderVel + clampedRenderAcc * dt < -stopVelNegR) {
            clampedRenderAcc = maxRenderAccel;
          }
        }
        const rawNextRenderVel = prevRenderVel + clampedRenderAcc * dt;
        const maxVelUpper = Math.max(maxRenderLatVel, prevRenderVel - effMaxRenderAccel * dt);
        const minVelLower = Math.min(-maxRenderLatVel, prevRenderVel + effMaxRenderAccel * dt);
        st.renderLaneVelMps = clamp(rawNextRenderVel, minVelLower, maxVelUpper);

        let nextRenderLane = st.renderLaneM + 0.5 * (prevRenderVel + st.renderLaneVelMps) * dt;
        if (
          Math.abs(laneErr) <= 0.003 &&
          Math.abs(st.laneVelMps) <= maxRenderAccel * dt * 1.5 &&
          Math.abs(st.renderLaneVelMps) <= maxRenderAccel * dt * 1.25
        ) {
          nextRenderLane = st.laneM;
          st.renderLaneVelMps = 0;
        }
        st.renderLaneM = clamp(nextRenderLane, renderMinB, renderMaxB);
        if (nextRenderLane <= renderMinB && st.renderLaneVelMps < 0) st.renderLaneVelMps = 0;
        if (nextRenderLane >= renderMaxB && st.renderLaneVelMps > 0) st.renderLaneVelMps = 0;

        const rawDistStep = (st.visualDistOffsetM - st.renderDistOffsetM) * renderDistAlpha;
        const nextRenderDistOffset =
          st.renderDistOffsetM + clamp(rawDistStep, -maxRenderDistStep, maxRenderDistStep);
        const minRenderDistB = Math.min(-st.maxNegOffsetM, st.renderDistOffsetM);
        const maxRenderDistB = Math.max(st.maxPosOffsetM, st.renderDistOffsetM);
        st.renderDistOffsetM = clamp(nextRenderDistOffset, minRenderDistB, maxRenderDistB);
      }

      st.prePass4bLaneM = st.renderLaneM;
      st.targetDistReliefM = 0;
      if (st.renderDistReliefM !== 0) hasAnyActiveRelief = true;
      st.placement.visualDistM = st.smoothBaseDistM + st.renderDistOffsetM + st.renderDistReliefM;
    }

    // Pass 4b: Rate-Limited Render-Layer Hard Core Non-Overlap Guard
    // Prevents lagged renderLaneM trajectories from crossing/clipping bike frames when two riders
    // swap lanes in opposite directions while overlapping longitudinally, without single-frame snapping.
    for (let k = 1; k < count; k++) {
      const keyIdx = this.sortedIndices[k];
      const keySt = this.activeStates[keyIdx]!;
      const keyDist = keySt.placement.visualDistM;
      const keySeed = keySt.seed;
      const keyId = keySt.riderKey;
      let j = k - 1;
      while (j >= 0) {
        const prevSt = this.activeStates[this.sortedIndices[j]]!;
        const diff = prevSt.placement.visualDistM - keyDist;
        if (
          diff < -DIST_TIE_EPS_M ||
          (diff <= DIST_TIE_EPS_M && (prevSt.seed !== keySeed ? prevSt.seed < keySeed : prevSt.riderKey <= keyId))
        ) {
          break;
        }
        this.sortedIndices[j + 1] = this.sortedIndices[j];
        j--;
      }
      this.sortedIndices[j + 1] = keyIdx;
    }

    // Pass 4a: Smooth Post-Solver Corner-Exit Bias + Tight Clamped Anti-Overlap Safety Floor
    // Feeds separation into the 2nd-order controller (`sepLatBiasM`) so riders arc smoothly around
    // wheels without multi-meter teleports, while enforcing a strictly step-capped hard anti-overlap
    // safety floor (`|Δs| < 2.0m` & `|Δx| < 0.80m` / `0.85m` on corner exits) bounded cumulatively
    // from `prePass4bLaneM` by `HARD_ANTI_OVERLAP_MAX_STEP_M` per frame.
    const cornerExitSepAlpha = 1 - Math.exp(-(CORNER_EXIT_SEP_RATE / CORNER_EXIT_SEP_PASSES) * dt);
    const cornerExitSepMaxStep = Math.min(
      HARD_ANTI_OVERLAP_MAX_STEP_M,
      (count >= 12 ? 0.42 : CORNER_EXIT_SEP_MAX_VEL_MPS) * dt
    );
    const cornerExitCumCap = count >= 12 ? cornerExitSepMaxStep : HARD_ANTI_OVERLAP_MAX_STEP_M;
    for (let iter = 0; iter < CORNER_EXIT_SEP_PASSES; iter++) {
      let anyExitSep = false;
      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;
        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const dRenderDist = b.placement.visualDistM - a.placement.visualDistM;
          if (dRenderDist >= CORNER_EXIT_SEP_LONG_M + DIST_TIE_EPS_M) break;
          if (dRenderDist >= CORNER_EXIT_SEP_LONG_M) continue;

          // Gate strictly to real corners & corner exits so straight-road approaches & pacelines are untouched
          const maxLocalCurv4a = Math.max(
            Math.abs(a.localRoadCurvRadPerM),
            Math.abs(b.localRoadCurvRadPerM)
          );
          const pairInCornerOrExit =
            maxLocalCurv4a >= 0.006 ||
            Math.max(a.cornerExitHoldSec, b.cornerExitHoldSec) > 0 ||
            (Math.max(a.cornerSeverity, b.cornerSeverity) >= 0.08 &&
              Math.abs(b.renderLaneM - a.renderLaneM) < HARD_ANTI_OVERLAP_LAT_M);
          if (!pairInCornerOrExit) continue;

          const dRLane = b.renderLaneM - a.renderLaneM;
          const prevDRLane = b.prevRenderLaneM - a.prevRenderLaneM;
          const absDRLane = Math.abs(dRLane);
          const crossedExitLines =
            iter === 0 && Math.abs(prevDRLane) >= 0.14 && prevDRLane * dRLane <= 0;
          const tunedExitSepLatM = PACK_TUNING.cornerExitSepLatM;
          if (!crossedExitLines && absDRLane >= tunedExitSepLatM - 0.002) continue;

          const pairExiting = a.isCornerExiting || b.isCornerExiting;
          const latVelDiff = Math.abs(b.renderLaneVelMps - a.renderLaneVelMps);
          const isClosingLaterally =
            (b.renderLaneVelMps - a.renderLaneVelMps) * (dRLane >= 0 ? 1 : -1) < -0.15;
          const isExplicitPass =
            a.passTargetId === b.riderKey || b.passTargetId === a.riderKey;
          const isOvertakingWheel =
            isExplicitPass ||
            a.speedMps > b.speedMps + (pairExiting ? 0.15 : 0.35);
          const isSmallGroupCornerAbreast =
            count <= 6 && dRenderDist < 0.80 && absDRLane < tunedExitSepLatM;
          const isTightBendPair =
            Math.max(Math.abs(a.lookaheadCornerCurv), Math.abs(b.lookaheadCornerCurv)) >= 0.024 ||
            Math.max(a.cornerCompression, b.cornerCompression) >= 0.45;
          const isTightCornerAbreastClip =
            isTightBendPair && dRenderDist < HARD_ANTI_OVERLAP_LONG_M && absDRLane < HARD_ANTI_OVERLAP_LAT_M;

          const useFullExitSep =
            crossedExitLines ||
            isSmallGroupCornerAbreast ||
            (pairExiting &&
              (isExplicitPass ||
                isClosingLaterally ||
                isOvertakingWheel ||
                dRenderDist < 1.92 ||
                latVelDiff >= 0.16)) ||
            (!pairExiting && isOvertakingWheel);
          if (!useFullExitSep && !isTightCornerAbreastClip) continue;

          const rawReqLatSep = useFullExitSep ? tunedExitSepLatM : HARD_ANTI_OVERLAP_LAT_M;
          const reqLatSep = count >= 12 ? Math.min(rawReqLatSep, 0.62) : rawReqLatSep;

          // Preserve stable single-file nose-to-tail drafting inside corners when neither rider is
          // crossing lanes or overtaking across the wheel.
          if (
            dRenderDist >= 1.76 &&
            !crossedExitLines &&
            !isExplicitPass &&
            latVelDiff < 0.25 &&
            absDRLane < 0.28
          ) {
            continue;
          }

          let dir: 1 | -1;
          if (crossedExitLines) {
            dir = prevDRLane >= 0 ? 1 : -1;
          } else if (absDRLane > 0.02) {
            dir = dRLane >= 0 ? 1 : -1;
          } else {
            const roomLeft = a.renderLaneM - a.minLaneM;
            const roomRight = a.maxLaneM - a.renderLaneM;
            dir = roomLeft >= roomRight ? 1 : -1;
          }

          const signedSep = dRLane * dir;
          if (signedSep >= reqLatSep - 0.002) continue;

          anyExitSep = true;
          const pen = reqLatSep - signedSep;
          const wA = dRenderDist >= 0.35 ? 0.72 : 0.50;
          const wB = 1.0 - wA;
          // Checkpoint 3A: Strictly positional projection without injecting spring bias into sepLatBiasM.

          // Tight hard anti-overlap safety floor with strict cumulative per-frame step cap
          const rawPushTotal = Math.min(pen * cornerExitSepAlpha, cornerExitSepMaxStep);
          const pushTotal =
            maxLocalCurv4a < 0.004 ? Math.min(rawPushTotal, 1.35 * dt) : rawPushTotal;
          const dA = -dir * pushTotal * wA;
          const dB = dir * pushTotal * wB;

          const aStraight4a = Math.abs(a.localRoadCurvRadPerM) < 0.004;
          const bStraight4a = Math.abs(b.localRoadCurvRadPerM) < 0.004;
          const straightStep4a = 1.55 * dt;
          const minA = Math.max(
            Math.min(a.minLaneM, a.renderLaneM),
            a.prePass4bLaneM - cornerExitCumCap,
            aStraight4a ? Math.min(a.renderLaneM, a.prevRenderLaneM - straightStep4a) : -Infinity
          );
          const maxA = Math.min(
            Math.max(a.maxLaneM, a.renderLaneM),
            a.prePass4bLaneM + cornerExitCumCap,
            aStraight4a ? Math.max(a.renderLaneM, a.prevRenderLaneM + straightStep4a) : Infinity
          );
          const minB = Math.max(
            Math.min(b.minLaneM, b.renderLaneM),
            b.prePass4bLaneM - cornerExitCumCap,
            bStraight4a ? Math.min(b.renderLaneM, b.prevRenderLaneM - straightStep4a) : -Infinity
          );
          const maxB = Math.min(
            Math.max(b.maxLaneM, b.renderLaneM),
            b.prePass4bLaneM + cornerExitCumCap,
            bStraight4a ? Math.max(b.renderLaneM, b.prevRenderLaneM + straightStep4a) : Infinity
          );

          const refl4a = maxLocalCurv4a < 0.005 ? 0.85 : 1.0;
          const prevA = a.renderLaneM;
          const nextA = clamp(prevA + dA, minA, maxA);
          const unA = dA - (nextA - prevA);

          const prevB = b.renderLaneM;
          const adjB = dB - unA * refl4a;
          const nextB = clamp(prevB + adjB, minB, maxB);
          const unB = adjB - (nextB - prevB);

          const finalA = clamp(nextA - unB * refl4a, minA, maxA);
          const finalB = nextB;
          const appliedA = finalA - prevA;
          const appliedB = finalB - prevB;
          a.renderLaneM = finalA;
          b.renderLaneM = finalB;
          const maxStraightLaneSync4a = 1.65 * dt;
          const rawLaneA4a = a.laneM + appliedA;
          const rawLaneB4a = b.laneM + appliedB;
          a.laneM = clamp(
            aStraight4a
              ? clamp(rawLaneA4a, a.prevLaneM - maxStraightLaneSync4a, a.prevLaneM + maxStraightLaneSync4a)
              : rawLaneA4a,
            Math.min(a.minLaneM, a.laneM),
            Math.max(a.maxLaneM, a.laneM)
          );
          b.laneM = clamp(
            bStraight4a
              ? clamp(rawLaneB4a, b.prevLaneM - maxStraightLaneSync4a, b.prevLaneM + maxStraightLaneSync4a)
              : rawLaneB4a,
            Math.min(b.minLaneM, b.laneM),
            Math.max(b.maxLaneM, b.laneM)
          );
          const aRejoiningApex =
            signedSep >= HARD_CORE_LAT_M &&
            a.cornerSeverity >= 0.35 &&
            Math.abs(a.idealLineOffsetM - a.laneM) > 1.2 &&
            (a.idealLineOffsetM - a.laneM) * a.laneVelMps > 0;
          const bRejoiningApex =
            signedSep >= HARD_CORE_LAT_M &&
            b.cornerSeverity >= 0.35 &&
            Math.abs(b.idealLineOffsetM - b.laneM) > 1.2 &&
            (b.idealLineOffsetM - b.laneM) * b.laneVelMps > 0;
          // Checkpoint 3A: Continuous zero-restitution (e = 0) velocity projection on Pass 4a contact.
          const damp4a = Math.exp(-8.0 * dt);
          if (Math.abs(appliedA) > 1e-4 || Math.abs(appliedB) > 1e-4) {
            const vRelR4a = (b.renderLaneVelMps - a.renderLaneVelMps) * dir;
            if (vRelR4a < 0) {
              const alpha4a = 1 - Math.exp(-12.0 * dt);
              a.renderLaneVelMps += dir * vRelR4a * alpha4a * wA;
              b.renderLaneVelMps -= dir * vRelR4a * alpha4a * wB;
            }
          }
          const aCarving4a =
            aRejoiningApex ||
            isInelasticContactExempt(a) ||
            (Math.abs(a.localRoadCurvRadPerM) >= 0.005 &&
              (a.idealLineOffsetM - a.laneM) * a.laneVelMps > 0);
          const bCarving4a =
            bRejoiningApex ||
            isInelasticContactExempt(b) ||
            (Math.abs(b.localRoadCurvRadPerM) >= 0.005 &&
              (b.idealLineOffsetM - b.laneM) * b.laneVelMps > 0);
          if (!aCarving4a && appliedA * a.renderLaneVelMps < 0) a.renderLaneVelMps *= damp4a;
          if (!bCarving4a && appliedB * b.renderLaneVelMps < 0) b.renderLaneVelMps *= damp4a;
          if (!aCarving4a && appliedA * a.laneVelMps < 0) a.laneVelMps *= damp4a;
          if (!bCarving4a && appliedB * b.laneVelMps < 0) b.laneVelMps *= damp4a;
        }
      }
      if (!anyExitSep) break;
    }

    // Keep prePass4bLaneM anchored before Pass 4a so Pass 4a + Pass 4b share the cumulative step cap
    const maxPass4bLatStep = Math.min(
      HARD_ANTI_OVERLAP_MAX_STEP_M,
      (count >= 12 ? 0.60 : 1.45) * dt
    );
    const maxPass4bCalmLatStep = Math.min(HARD_ANTI_OVERLAP_MAX_STEP_M, 0.60 * dt);
    const maxPass4bSevereLatStep =
      count >= 12
        ? maxPass4bLatStep
        : Math.min(0.028, Math.min(PASS4B_HARD_MAX_LAT_STEP_M, PASS4B_HARD_MAX_LAT_VEL_MPS * dt));
    let pass4bRemainingOverlap = false;
    let pass4bCorrections = 0;
    let pass4bCapHits = 0;
    const useDenseJacobi4b = count >= 12;
    for (let iter = 0; iter < 6; iter++) {
      let anyPass4bCorrection = false;
      const relaxAsymmetry = iter >= 2;
      if (useDenseJacobi4b) {
        for (let i = 0; i < count; i++) {
          this.pass4bJacobiDelta[i] = 0;
          this.pass4bJacobiCount[i] = 0;
          this.pass4bJacobiSevere[i] = 0;
        }
      }
      for (let aRank = 0; aRank < count; aRank++) {
        const aIdx = this.sortedIndices[aRank];
        const a = this.activeStates[aIdx]!;
        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const bIdx = this.sortedIndices[bRank];
          const b = this.activeStates[bIdx]!;
          const dRenderDist = b.placement.visualDistM - a.placement.visualDistM;
          if (dRenderDist >= 1.46 + DIST_TIE_EPS_M) break;
          if (dRenderDist >= 1.46) continue;
          const longFade4b =
            dRenderDist <= 1.32 ? 1.0 : 1.0 - smoothstep01((dRenderDist - 1.32) / 0.14);
          if (longFade4b <= 1e-3) continue;

          const reqHardLat = HARD_CORE_LAT_M;
          const dRLane = b.renderLaneM - a.renderLaneM;
          const prevDRLane = b.prevRenderLaneM - a.prevRenderLaneM;
          const crossedRender =
            iter === 0 &&
            Math.abs(prevDRLane) >= 0.25 &&
            prevDRLane * dRLane <= 0;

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

          anyPass4bCorrection = true;
          const pen = (reqHardLat - signedSep) * longFade4b;
          let wA = 0.50;
          if (!relaxAsymmetry) {
            const rowPass4bCfg = PELOTON_POSITIONING_CONFIG.rightOfWay;
            const aTrain =
              a.isInActiveSprintTrain &&
              !a.effectiveRotatingOff &&
              (a.sprintTrainStatus === 'IN_TRAIN' ||
                a.sprintTrainStatus === 'LAUNCHING' ||
                a.sprintTrainSlotIndex === 0 ||
                a.hasTrailingTrainTeammate ||
                a.followTargetId !== null);
            const bTrain =
              b.isInActiveSprintTrain &&
              !b.effectiveRotatingOff &&
              (b.sprintTrainStatus === 'IN_TRAIN' ||
                b.sprintTrainStatus === 'LAUNCHING' ||
                b.sprintTrainSlotIndex === 0 ||
                b.hasTrailingTrainTeammate ||
                b.followTargetId !== null);
            const aChase = a.isActivelyChasing && !a.effectiveRotatingOff;
            const bChase = b.isActivelyChasing && !b.effectiveRotatingOff;
            const aActiveDutyRender =
              (a.isActiveDutyDomestique || a.activeDutyFilterActive) && !a.effectiveRotatingOff;
            const bActiveDutyRender =
              (b.isActiveDutyDomestique || b.activeDutyFilterActive) && !b.effectiveRotatingOff;
            const aTetherRender =
              a.tetheredTeammateId !== null && !a.effectiveRotatingOff && a.teamKey !== b.teamKey;
            const bTetherRender =
              b.tetheredTeammateId !== null && !b.effectiveRotatingOff && a.teamKey !== b.teamKey;
            const aNoseProtRender =
              a.isHoldingLeaderNose && !a.effectiveRotatingOff && a.teamKey !== b.teamKey;
            const bNoseProtRender =
              b.isHoldingLeaderNose && !b.effectiveRotatingOff && a.teamKey !== b.teamKey;
            const aPlayerEscapeRender =
              a.isPlayer &&
              !a.effectiveRotatingOff &&
              (a.surgeSlipTimerSec > 0 ||
                a.playerLaneSideDir !== 0 ||
                (a.isBoxedIn && a.hasPlayerSurgeIntent));
            const bPlayerEscapeRender =
              b.isPlayer &&
              !b.effectiveRotatingOff &&
              (b.surgeSlipTimerSec > 0 ||
                b.playerLaneSideDir !== 0 ||
                (b.isBoxedIn && b.hasPlayerSurgeIntent));
            const aPlayerHoldRender =
              a.isPlayer && !a.effectiveRotatingOff && a.playerLaneSideDir === 0 && !aPlayerEscapeRender;
            const bPlayerHoldRender =
              b.isPlayer && !b.effectiveRotatingOff && b.playerLaneSideDir === 0 && !bPlayerEscapeRender;
            const aFrontRowPullerRender =
              a.isPulling && !a.isIntentionalMovingUp && a.rankFromFront <= 3;
            const aIsRearMoverRender =
              !a.isPlayer &&
              !aFrontRowPullerRender &&
              Math.max(a.cornerSeverity, b.cornerSeverity) < 0.35 &&
              (a.isMovingUp ||
                a.isPushingThroughTraffic ||
                a.isAttacking ||
                a.isChasing ||
                a.activeDutyFilterActive ||
                a.passTargetId !== null);
            const bAheadRender =
              aIsRearMoverRender &&
              dRenderDist >= rowPass4bCfg.frontWheelLeadMinM &&
              !b.effectiveRotatingOff &&
              !aTrain &&
              !aPlayerEscapeRender &&
              !aTetherRender &&
              (b.laneM - b.renderLaneM) * dir >= -0.08;
            const aOutsideExitDir4b =
              !a.isPlayer &&
              !isTenseInternalMoveUpAllowed(a.positioningUrgency)
                ? a.targetLaneM < a.envMinM - 0.15 && a.targetLaneM < a.laneM - 0.08
                  ? -1
                  : a.targetLaneM > a.envMaxM + 0.15 && a.targetLaneM > a.laneM + 0.08
                  ? 1
                  : 0
                : 0;
            const bOutsideExitDir4b =
              !b.isPlayer &&
              !isTenseInternalMoveUpAllowed(b.positioningUrgency)
                ? b.targetLaneM < b.envMinM - 0.15 && b.targetLaneM < b.laneM - 0.08
                  ? -1
                  : b.targetLaneM > b.envMaxM + 0.15 && b.targetLaneM > b.laneM + 0.08
                  ? 1
                  : 0
                : 0;
            const aOutsideExitVsPassive4b =
              aOutsideExitDir4b !== 0 &&
              bOutsideExitDir4b === 0 &&
              !b.isPlayer &&
              !bTrain &&
              !bChase &&
              !bActiveDutyRender &&
              !b.isMovingUp &&
              !b.isSprinting &&
              !b.isAttacking;
            const bOutsideExitVsPassive4b =
              bOutsideExitDir4b !== 0 &&
              aOutsideExitDir4b === 0 &&
              !a.isPlayer &&
              !aTrain &&
              !aChase &&
              !aActiveDutyRender &&
              !a.isMovingUp &&
              !a.isSprinting &&
              !a.isAttacking;
            const exitStayW4b = PELOTON_POSITIONING_CONFIG.speedElongation.outsideExitPass3Weight;
            const protHardW = TEAM_TACTICS_CONFIG.protect.hardCoreWeightVsRival;
            wA =
              aTrain && !bTrain
                ? bPlayerHoldRender
                  ? 1.0 - rowPass4bCfg.playerYieldWeightVsSprintTrain
                  : 0.12
                : bTrain && !aTrain
                ? aPlayerHoldRender
                  ? rowPass4bCfg.playerYieldWeightVsSprintTrain
                  : 0.88
                : aTetherRender && !bTetherRender && !bPlayerHoldRender
                ? 0.22
                : bTetherRender && !aTetherRender && !aPlayerHoldRender
                ? 0.78
                : aPlayerEscapeRender && !bPlayerEscapeRender
                ? 0.22
                : bPlayerEscapeRender && !aPlayerEscapeRender
                ? 0.78
                : bPlayerHoldRender && !a.isPlayer && !aTrain
                ? 1.0 - rowPass4bCfg.playerLineHoldHardCoreMinWeight
                : aPlayerHoldRender && !b.isPlayer && !bTrain
                ? rowPass4bCfg.playerLineHoldHardCoreMinWeight
                : bAheadRender && !a.isPlayer
                ? 1.0 - rowPass4bCfg.establishedAheadHardCoreMinWeight
                : bChase && !aChase
                ? 0.86
                : aChase && !bChase
                ? 0.14
                : bActiveDutyRender && !aActiveDutyRender
                ? 0.82
                : aActiveDutyRender && !bActiveDutyRender
                ? 0.18
                : aOutsideExitVsPassive4b
                ? 1.0 - exitStayW4b
                : bOutsideExitVsPassive4b
                ? exitStayW4b
                : aNoseProtRender && !bNoseProtRender
                ? protHardW
                : bNoseProtRender && !aNoseProtRender
                ? 1.0 - protHardW
                : 0.50;
          }
          const wB = 1.0 - wA;
          const dA = -dir * pen * wA;
          const dB = dir * pen * wB;

          if (useDenseJacobi4b) {
            this.pass4bJacobiDelta[aIdx] += dA;
            this.pass4bJacobiCount[aIdx]++;
            this.pass4bJacobiDelta[bIdx] += dB;
            this.pass4bJacobiCount[bIdx]++;
            if (
              dRenderDist < 1.36 &&
              (Math.abs(b.prePass4bLaneM - a.prePass4bLaneM) < HARD_CORE_LAT_M - 0.04 ||
                signedSep < HARD_CORE_LAT_M - 0.04)
            ) {
              this.pass4bJacobiSevere[aIdx] = 1;
              this.pass4bJacobiSevere[bIdx] = 1;
            }
            const alpha4b = 1 - Math.exp(-12.0 * dt);
            const vRelR4b = (b.renderLaneVelMps - a.renderLaneVelMps) * dir;
            if (vRelR4b < 0) {
              a.renderLaneVelMps += dir * vRelR4b * alpha4b * wA;
              b.renderLaneVelMps -= dir * vRelR4b * alpha4b * wB;
            }
            const vRelL4b = (b.laneVelMps - a.laneVelMps) * dir;
            if (vRelL4b < 0) {
              a.laneVelMps += dir * vRelL4b * alpha4b * wA;
              b.laneVelMps -= dir * vRelL4b * alpha4b * wB;
            }
            pass4bCorrections++;
            continue;
          }

          const aCalmPass4b =
            a.cornerSeverity < 0.08 &&
            (a.isDraftingOrCruising || a.isBotErgRacePack) &&
            !a.isMovingUp &&
            !a.isSprinting &&
            !a.isAttacking &&
            !a.isChasing &&
            a.playerLaneSideDir === 0;
          const bCalmPass4b =
            b.cornerSeverity < 0.08 &&
            (b.isDraftingOrCruising || b.isBotErgRacePack) &&
            !b.isMovingUp &&
            !b.isSprinting &&
            !b.isAttacking &&
            !b.isChasing &&
            b.playerLaneSideDir === 0;
          const isSevereOverlap =
            dRenderDist < 1.36 &&
            (Math.abs(b.prePass4bLaneM - a.prePass4bLaneM) < HARD_CORE_LAT_M - 0.04 ||
              signedSep < HARD_CORE_LAT_M - 0.04);
          const activeMaxLatStep = isSevereOverlap
            ? Math.max(maxPass4bLatStep, maxPass4bSevereLatStep)
            : maxPass4bLatStep;
          const stepA = aCalmPass4b ? maxPass4bCalmLatStep : activeMaxLatStep;
          const stepB = bCalmPass4b ? maxPass4bCalmLatStep : activeMaxLatStep;
          const calmCombinedStep = 0.76 * dt;
          const straightCombinedStep = 1.55 * dt;
          const aStraight4b = Math.abs(a.localRoadCurvRadPerM) < 0.004;
          const bStraight4b = Math.abs(b.localRoadCurvRadPerM) < 0.004;
          const maxPairCurv4b = Math.max(
            Math.abs(a.localRoadCurvRadPerM),
            Math.abs(b.localRoadCurvRadPerM)
          );
          const aComb4b = aCalmPass4b
            ? calmCombinedStep
            : aStraight4b
            ? straightCombinedStep
            : Infinity;
          const bComb4b = bCalmPass4b
            ? calmCombinedStep
            : bStraight4b
            ? straightCombinedStep
            : Infinity;

          const minA = Math.max(
            Math.min(a.minLaneM, a.renderLaneM),
            a.prePass4bLaneM - stepA,
            Number.isFinite(aComb4b)
              ? Math.min(a.renderLaneM, a.prevRenderLaneM - aComb4b)
              : -Infinity
          );
          const maxA = Math.min(
            Math.max(a.maxLaneM, a.renderLaneM),
            a.prePass4bLaneM + stepA,
            Number.isFinite(aComb4b)
              ? Math.max(a.renderLaneM, a.prevRenderLaneM + aComb4b)
              : Infinity
          );
          const minB = Math.max(
            Math.min(b.minLaneM, b.renderLaneM),
            b.prePass4bLaneM - stepB,
            Number.isFinite(bComb4b)
              ? Math.min(b.renderLaneM, b.prevRenderLaneM - bComb4b)
              : -Infinity
          );
          const maxB = Math.min(
            Math.max(b.maxLaneM, b.renderLaneM),
            b.prePass4bLaneM + stepB,
            Number.isFinite(bComb4b)
              ? Math.max(b.renderLaneM, b.prevRenderLaneM + bComb4b)
              : Infinity
          );

          const refl4b = maxPairCurv4b < 0.005 ? 0.85 : 1.0;
          const prevA = a.renderLaneM;
          const nextA = clamp(prevA + dA, minA, maxA);
          const unA = dA - (nextA - prevA);

          const prevB = b.renderLaneM;
          const adjB = dB - unA * refl4b;
          const nextB = clamp(prevB + adjB, minB, maxB);
          const unB = adjB - (nextB - prevB);

          const finalA = clamp(nextA - unB * refl4b, minA, maxA);
          const finalB = nextB;
          const appliedA = finalA - prevA;
          const appliedB = finalB - prevB;
          a.renderLaneM = finalA;
          b.renderLaneM = finalB;
          if (maxPairCurv4b < 0.005 && (Math.abs(unA) > 0.002 || Math.abs(unB) > 0.002)) {
            let victim = a.visualDistM <= b.visualDistM ? a : b;
            if (victim.isSprinting || victim.isAttacking) {
              victim = victim === a ? b : a;
            }
            if (!victim.isSprinting && !victim.isAttacking) {
              victim.edgePinchHoldSec = Math.max(victim.edgePinchHoldSec, 0.20);
              victim.edgePinchYieldMps = Math.max(
                victim.edgePinchYieldMps,
                clamp(0.22 + (Math.abs(unA) + Math.abs(unB)) * 6.0, 0.22, 0.38)
              );
            }
          }
          const maxStraightLaneSync4b = 1.65 * dt;
          // Checkpoint 3A: Continuous zero-restitution (e = 0) velocity projection on Pass 4b contact
          const damp4bIn = Math.exp(-9.0 * dt);
          const damp4bOut = Math.exp(-6.5 * dt);
          if (Math.abs(appliedA) > 1e-4 || Math.abs(appliedB) > 1e-4) {
            const alpha4b = 1 - Math.exp(-12.0 * dt);
            const vRelR4b = (b.renderLaneVelMps - a.renderLaneVelMps) * dir;
            if (vRelR4b < 0) {
              a.renderLaneVelMps += dir * vRelR4b * alpha4b * wA;
              b.renderLaneVelMps -= dir * vRelR4b * alpha4b * wB;
            }
            const vRelL4b = (b.laneVelMps - a.laneVelMps) * dir;
            if (vRelL4b < 0) {
              a.laneVelMps += dir * vRelL4b * alpha4b * wA;
              b.laneVelMps -= dir * vRelL4b * alpha4b * wB;
            }
          }
          if (aCalmPass4b && Math.abs(appliedA) > 1e-4) {
            const rawLaneA = a.laneM + appliedA * 0.35;
            const cappedLaneA = aStraight4b
              ? clamp(rawLaneA, a.prevLaneM - maxStraightLaneSync4b, a.prevLaneM + maxStraightLaneSync4b)
              : rawLaneA;
            a.laneM = clamp(
              cappedLaneA,
              Math.min(a.minLaneM, a.laneM),
              Math.max(a.maxLaneM, a.laneM)
            );
            if (appliedA * a.renderLaneVelMps < 0) a.renderLaneVelMps *= damp4bIn;
            else if (appliedA * a.renderLaneVelMps > 0 && (a.targetLaneM - a.renderLaneM) * appliedA <= 0.04) {
              a.renderLaneVelMps *= damp4bOut;
            }
            if (appliedA * a.laneVelMps < 0) a.laneVelMps *= damp4bIn;
            else if (appliedA * a.laneVelMps > 0 && (a.targetLaneM - a.laneM) * appliedA <= 0.04) {
              a.laneVelMps *= damp4bOut;
            }
          }
          if (bCalmPass4b && Math.abs(appliedB) > 1e-4) {
            const rawLaneB = b.laneM + appliedB * 0.35;
            const cappedLaneB = bStraight4b
              ? clamp(rawLaneB, b.prevLaneM - maxStraightLaneSync4b, b.prevLaneM + maxStraightLaneSync4b)
              : rawLaneB;
            b.laneM = clamp(
              cappedLaneB,
              Math.min(b.minLaneM, b.laneM),
              Math.max(b.maxLaneM, b.laneM)
            );
            if (appliedB * b.renderLaneVelMps < 0) b.renderLaneVelMps *= damp4bIn;
            else if (appliedB * b.renderLaneVelMps > 0 && (b.targetLaneM - b.renderLaneM) * appliedB <= 0.04) {
              b.renderLaneVelMps *= damp4bOut;
            }
            if (appliedB * b.laneVelMps < 0) b.laneVelMps *= damp4bIn;
            else if (appliedB * b.laneVelMps > 0 && (b.targetLaneM - b.laneM) * appliedB <= 0.04) {
              b.laneVelMps *= damp4bOut;
            }
          }
          pass4bCorrections++;
          if (Math.abs(unA) > 1e-4 || Math.abs(unB) > 1e-4) {
            pass4bCapHits++;
          }
        }
      }
      if (useDenseJacobi4b && anyPass4bCorrection) {
        const calmCombinedStep = 0.76 * dt;
        const straightCombinedStep = 1.55 * dt;
        const maxStraightLaneSync4b = 1.65 * dt;
        const damp4bIn = Math.exp(-9.0 * dt);
        const damp4bOut = Math.exp(-6.5 * dt);
        for (let i = 0; i < count; i++) {
          const cnt = this.pass4bJacobiCount[i];
          if (cnt === 0) continue;
          const st = this.activeStates[i]!;
          const rawDelta = (this.pass4bJacobiDelta[i] / cnt) * 0.80;
          const isCalm =
            st.cornerSeverity < 0.08 &&
            (st.isDraftingOrCruising || st.isBotErgRacePack) &&
            !st.isMovingUp &&
            !st.isSprinting &&
            !st.isAttacking &&
            !st.isChasing &&
            st.playerLaneSideDir === 0;
          const activeMax = this.pass4bJacobiSevere[i]
            ? Math.max(maxPass4bLatStep, maxPass4bSevereLatStep)
            : maxPass4bLatStep;
          const stepCap = isCalm ? maxPass4bCalmLatStep : activeMax;
          const isStraight = Math.abs(st.localRoadCurvRadPerM) < 0.004;
          const combStep = isCalm ? calmCombinedStep : isStraight ? straightCombinedStep : Infinity;
          const minL = Math.max(
            Math.min(st.minLaneM, st.renderLaneM),
            st.prePass4bLaneM - stepCap,
            Number.isFinite(combStep) ? Math.min(st.renderLaneM, st.prevRenderLaneM - combStep) : -Infinity
          );
          const maxL = Math.min(
            Math.max(st.maxLaneM, st.renderLaneM),
            st.prePass4bLaneM + stepCap,
            Number.isFinite(combStep) ? Math.max(st.renderLaneM, st.prevRenderLaneM + combStep) : Infinity
          );
          const prevR = st.renderLaneM;
          const nextR = clamp(prevR + rawDelta, minL, maxL);
          const applied = nextR - prevR;
          st.renderLaneM = nextR;
          if (Math.abs(rawDelta - applied) > 1e-4) pass4bCapHits++;
          if (Math.abs(applied) > 1e-4) {
            const rawLane = st.laneM + applied * 0.35;
            const cappedLane = isStraight
              ? clamp(rawLane, st.prevLaneM - maxStraightLaneSync4b, st.prevLaneM + maxStraightLaneSync4b)
              : rawLane;
            st.laneM = clamp(cappedLane, Math.min(st.minLaneM, st.laneM), Math.max(st.maxLaneM, st.laneM));
            if (isCalm) {
              if (applied * st.renderLaneVelMps < 0) st.renderLaneVelMps *= damp4bIn;
              else if (applied * st.renderLaneVelMps > 0 && (st.targetLaneM - st.renderLaneM) * applied <= 0.04) {
                st.renderLaneVelMps *= damp4bOut;
              }
              if (applied * st.laneVelMps < 0) st.laneVelMps *= damp4bIn;
              else if (applied * st.laneVelMps > 0 && (st.targetLaneM - st.laneM) * applied <= 0.04) {
                st.laneVelMps *= damp4bOut;
              }
            }
          }
        }
      }
      pass4bRemainingOverlap = anyPass4bCorrection;
      if (!anyPass4bCorrection) break;
    }

    // Step-capped, relaxed hard-core safety enforcement: when sudden jumps or dense peloton
    // compressions leave two longitudinally overlapping riders (< 1.36m) clipped inside HARD_CORE_LAT_M,
    // converge separation smoothly across frames with a strict cumulative step cap from prePass4bLaneM
    // instead of uncapped 50/50 teleports that chain lateral ping-pong vibration across packed rows.
    const hardCoreFloorM = HARD_CORE_LAT_M - 0.02;
    const hardCoreRelax = count >= 12 ? 0.55 : 0.80;
    const maxHardCoreStep = Math.min(
      HARD_ANTI_OVERLAP_MAX_STEP_M,
      (count >= 12 ? 0.60 : 1.05) * dt
    );
    const maxHardCoreCalmStep = Math.min(HARD_ANTI_OVERLAP_MAX_STEP_M, 0.60 * dt);
    const hardCoreLaneSync = 0.50;
    for (let iter = 0; iter < 4; iter++) {
      let anyHardCoreFix = false;
      if (useDenseJacobi4b) {
        for (let i = 0; i < count; i++) {
          this.pass4bJacobiDelta[i] = 0;
          this.pass4bJacobiCount[i] = 0;
        }
      }
      for (let aRank = 0; aRank < count; aRank++) {
        const aIdx = this.sortedIndices[aRank];
        const a = this.activeStates[aIdx]!;
        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const bIdx = this.sortedIndices[bRank];
          const b = this.activeStates[bIdx]!;
          const dRenderDist = b.placement.visualDistM - a.placement.visualDistM;
          if (dRenderDist >= 1.46 + DIST_TIE_EPS_M) break;
          if (dRenderDist >= 1.46) continue;
          const longFadeHard =
            dRenderDist <= 1.32 ? 1.0 : 1.0 - smoothstep01((dRenderDist - 1.32) / 0.14);
          if (longFadeHard <= 1e-3) continue;
          const dRLane = b.renderLaneM - a.renderLaneM;
          const absSep = Math.abs(dRLane);
          if (absSep >= hardCoreFloorM) continue;

          anyHardCoreFix = true;
          const dir: 1 | -1 =
            absSep > 0.01
              ? dRLane >= 0
                ? 1
                : -1
              : (b.laneM - a.laneM) !== 0
              ? b.laneM >= a.laneM
                ? 1
                : -1
              : (a.seed ^ b.seed) & 1
              ? 1
              : -1;
          const pen = (HARD_CORE_LAT_M - absSep) * hardCoreRelax * longFadeHard;
          const aOutsideExitDirHard =
            !a.isPlayer &&
            !isTenseInternalMoveUpAllowed(a.positioningUrgency)
              ? a.targetLaneM < a.envMinM - 0.15 && a.targetLaneM < a.laneM - 0.08
                ? -1
                : a.targetLaneM > a.envMaxM + 0.15 && a.targetLaneM > a.laneM + 0.08
                ? 1
                : 0
              : 0;
          const bOutsideExitDirHard =
            !b.isPlayer &&
            !isTenseInternalMoveUpAllowed(b.positioningUrgency)
              ? b.targetLaneM < b.envMinM - 0.15 && b.targetLaneM < b.laneM - 0.08
                ? -1
                : b.targetLaneM > b.envMaxM + 0.15 && b.targetLaneM > b.laneM + 0.08
                ? 1
                : 0
              : 0;
          const exitStayWHard = PELOTON_POSITIONING_CONFIG.speedElongation.outsideExitPass3Weight;
          const hardWA =
            aOutsideExitDirHard !== 0 &&
            bOutsideExitDirHard === 0 &&
            !b.isPlayer &&
            !b.isMovingUp &&
            !b.isSprinting &&
            !b.isAttacking &&
            !b.isChasing
              ? 1.0 - exitStayWHard
              : bOutsideExitDirHard !== 0 &&
                aOutsideExitDirHard === 0 &&
                !a.isPlayer &&
                !a.isMovingUp &&
                !a.isSprinting &&
                !a.isAttacking &&
                !a.isChasing
              ? exitStayWHard
              : 0.5;
          const dA = -dir * pen * hardWA;
          const dB = dir * pen * (1.0 - hardWA);
          if (useDenseJacobi4b) {
            this.pass4bJacobiDelta[aIdx] += dA;
            this.pass4bJacobiCount[aIdx]++;
            this.pass4bJacobiDelta[bIdx] += dB;
            this.pass4bJacobiCount[bIdx]++;
            const alphaHard = 1 - Math.exp(-14.0 * dt);
            const vRelRHard = (b.renderLaneVelMps - a.renderLaneVelMps) * dir;
            if (vRelRHard < 0) {
              a.renderLaneVelMps += dir * vRelRHard * alphaHard * hardWA;
              b.renderLaneVelMps -= dir * vRelRHard * alphaHard * (1.0 - hardWA);
            }
            const vRelLHard = (b.laneVelMps - a.laneVelMps) * dir;
            if (vRelLHard < 0) {
              a.laneVelMps += dir * vRelLHard * alphaHard * hardWA;
              b.laneVelMps -= dir * vRelLHard * alphaHard * (1.0 - hardWA);
            }
            pass4bCorrections++;
            continue;
          }
          const aCalmHardCore =
            a.cornerSeverity < 0.08 &&
            (a.isDraftingOrCruising || a.isBotErgRacePack) &&
            !a.isMovingUp &&
            !a.isSprinting &&
            !a.isAttacking &&
            !a.isChasing &&
            a.playerLaneSideDir === 0;
          const bCalmHardCore =
            b.cornerSeverity < 0.08 &&
            (b.isDraftingOrCruising || b.isBotErgRacePack) &&
            !b.isMovingUp &&
            !b.isSprinting &&
            !b.isAttacking &&
            !b.isChasing &&
            b.playerLaneSideDir === 0;
          const hardStepA = aCalmHardCore ? maxHardCoreCalmStep : maxHardCoreStep;
          const hardStepB = bCalmHardCore ? maxHardCoreCalmStep : maxHardCoreStep;
          const calmHardCombinedStep = 0.76 * dt;
          const straightHardCombinedStep = 1.55 * dt;
          const aStraightHard = Math.abs(a.localRoadCurvRadPerM) < 0.004;
          const bStraightHard = Math.abs(b.localRoadCurvRadPerM) < 0.004;
          const maxPairCurvHard = Math.max(
            Math.abs(a.localRoadCurvRadPerM),
            Math.abs(b.localRoadCurvRadPerM)
          );
          const aHardComb = aCalmHardCore
            ? calmHardCombinedStep
            : aStraightHard
            ? straightHardCombinedStep
            : Infinity;
          const bHardComb = bCalmHardCore
            ? calmHardCombinedStep
            : bStraightHard
            ? straightHardCombinedStep
            : Infinity;
          const minA = Math.max(
            Math.min(a.minLaneM, a.renderLaneM),
            a.prePass4bLaneM - hardStepA,
            Number.isFinite(aHardComb)
              ? Math.min(a.renderLaneM, a.prevRenderLaneM - aHardComb)
              : -Infinity
          );
          const maxA = Math.min(
            Math.max(a.maxLaneM, a.renderLaneM),
            a.prePass4bLaneM + hardStepA,
            Number.isFinite(aHardComb)
              ? Math.max(a.renderLaneM, a.prevRenderLaneM + aHardComb)
              : Infinity
          );
          const minB = Math.max(
            Math.min(b.minLaneM, b.renderLaneM),
            b.prePass4bLaneM - hardStepB,
            Number.isFinite(bHardComb)
              ? Math.min(b.renderLaneM, b.prevRenderLaneM - bHardComb)
              : -Infinity
          );
          const maxB = Math.min(
            Math.max(b.maxLaneM, b.renderLaneM),
            b.prePass4bLaneM + hardStepB,
            Number.isFinite(bHardComb)
              ? Math.max(b.renderLaneM, b.prevRenderLaneM + bHardComb)
              : Infinity
          );

          const reflHard = maxPairCurvHard < 0.005 ? 0.85 : 1.0;
          const prevA = a.renderLaneM;
          const nextA = clamp(prevA + dA, minA, maxA);
          const unA = dA - (nextA - prevA);

          const prevB = b.renderLaneM;
          const adjB = dB - unA * reflHard;
          const nextB = clamp(prevB + adjB, minB, maxB);
          const unB = adjB - (nextB - prevB);

          const finalA = clamp(nextA - unB * reflHard, minA, maxA);
          const finalB = nextB;
          const appliedA = finalA - prevA;
          const appliedB = finalB - prevB;
          a.renderLaneM = finalA;
          b.renderLaneM = finalB;
          if (maxPairCurvHard < 0.005 && (Math.abs(unA) > 0.002 || Math.abs(unB) > 0.002)) {
            let victim = a.visualDistM <= b.visualDistM ? a : b;
            if (victim.isSprinting || victim.isAttacking) {
              victim = victim === a ? b : a;
            }
            if (!victim.isSprinting && !victim.isAttacking) {
              victim.edgePinchHoldSec = Math.max(victim.edgePinchHoldSec, 0.20);
              victim.edgePinchYieldMps = Math.max(
                victim.edgePinchYieldMps,
                clamp(0.22 + (Math.abs(unA) + Math.abs(unB)) * 6.0, 0.22, 0.38)
              );
            }
          }
          // Checkpoint 3A: Continuous zero-restitution (e = 0) hard-core contact projection.
          const maxStraightLaneSyncStep = 1.65 * dt;
          const dampHardIn = Math.exp(-10.0 * dt);
          const dampHardOut = Math.exp(-6.5 * dt);
          if (Math.abs(appliedA) > 1e-4 || Math.abs(appliedB) > 1e-4) {
            const alphaHard = 1 - Math.exp(-14.0 * dt);
            const vRelRHard = (b.renderLaneVelMps - a.renderLaneVelMps) * dir;
            if (vRelRHard < 0) {
              a.renderLaneVelMps += dir * vRelRHard * alphaHard * hardWA;
              b.renderLaneVelMps -= dir * vRelRHard * alphaHard * (1.0 - hardWA);
            }
            const vRelLHard = (b.laneVelMps - a.laneVelMps) * dir;
            if (vRelLHard < 0) {
              a.laneVelMps += dir * vRelLHard * alphaHard * hardWA;
              b.laneVelMps -= dir * vRelLHard * alphaHard * (1.0 - hardWA);
            }
          }
          if (Math.abs(appliedA) > 1e-4) {
            const rawLaneA = a.laneM + appliedA * hardCoreLaneSync;
            const cappedLaneA = aStraightHard
              ? clamp(rawLaneA, a.prevLaneM - maxStraightLaneSyncStep, a.prevLaneM + maxStraightLaneSyncStep)
              : rawLaneA;
            a.laneM = clamp(
              cappedLaneA,
              Math.min(a.minLaneM, a.laneM),
              Math.max(a.maxLaneM, a.laneM)
            );
            const aCarvingHard =
              isInelasticContactExempt(a) ||
              (Math.abs(a.localRoadCurvRadPerM) >= 0.005 &&
                (a.idealLineOffsetM - a.laneM) * a.laneVelMps > 0);
            if (!aCarvingHard) {
              if (appliedA * a.renderLaneVelMps < 0) a.renderLaneVelMps *= dampHardIn;
              else if (
                appliedA * a.renderLaneVelMps > 0 &&
                (a.targetLaneM - a.renderLaneM) * appliedA <= 0.04
              ) {
                a.renderLaneVelMps *= dampHardOut;
              }
              if (appliedA * a.laneVelMps < 0) a.laneVelMps *= dampHardIn;
              else if (
                appliedA * a.laneVelMps > 0 &&
                (a.targetLaneM - a.laneM) * appliedA <= 0.04
              ) {
                a.laneVelMps *= dampHardOut;
              }
            }
          }
          if (Math.abs(appliedB) > 1e-4) {
            const rawLaneB = b.laneM + appliedB * hardCoreLaneSync;
            const cappedLaneB = bStraightHard
              ? clamp(rawLaneB, b.prevLaneM - maxStraightLaneSyncStep, b.prevLaneM + maxStraightLaneSyncStep)
              : rawLaneB;
            b.laneM = clamp(
              cappedLaneB,
              Math.min(b.minLaneM, b.laneM),
              Math.max(b.maxLaneM, b.laneM)
            );
            const bCarvingHard =
              isInelasticContactExempt(b) ||
              (Math.abs(b.localRoadCurvRadPerM) >= 0.005 &&
                (b.idealLineOffsetM - b.laneM) * b.laneVelMps > 0);
            if (!bCarvingHard) {
              if (appliedB * b.renderLaneVelMps < 0) b.renderLaneVelMps *= dampHardIn;
              else if (
                appliedB * b.renderLaneVelMps > 0 &&
                (b.targetLaneM - b.renderLaneM) * appliedB <= 0.04
              ) {
                b.renderLaneVelMps *= dampHardOut;
              }
              if (appliedB * b.laneVelMps < 0) b.laneVelMps *= dampHardIn;
              else if (
                appliedB * b.laneVelMps > 0 &&
                (b.targetLaneM - b.laneM) * appliedB <= 0.04
              ) {
                b.laneVelMps *= dampHardOut;
              }
            }
          }
          pass4bCorrections++;
        }
      }
      if (useDenseJacobi4b && anyHardCoreFix) {
        const calmHardCombinedStep = 0.76 * dt;
        const straightHardCombinedStep = 1.55 * dt;
        const maxStraightLaneSyncStep = 1.65 * dt;
        const dampHardIn = Math.exp(-10.0 * dt);
        const dampHardOut = Math.exp(-6.5 * dt);
        for (let i = 0; i < count; i++) {
          const cnt = this.pass4bJacobiCount[i];
          if (cnt === 0) continue;
          const st = this.activeStates[i]!;
          const rawDelta = this.pass4bJacobiDelta[i] / cnt;
          const isCalm =
            st.cornerSeverity < 0.08 &&
            (st.isDraftingOrCruising || st.isBotErgRacePack) &&
            !st.isMovingUp &&
            !st.isSprinting &&
            !st.isAttacking &&
            !st.isChasing &&
            st.playerLaneSideDir === 0;
          const hardStep = isCalm ? maxHardCoreCalmStep : maxHardCoreStep;
          const isStraight = Math.abs(st.localRoadCurvRadPerM) < 0.004;
          const combStep = isCalm ? calmHardCombinedStep : isStraight ? straightHardCombinedStep : Infinity;
          const minL = Math.max(
            Math.min(st.minLaneM, st.renderLaneM),
            st.prePass4bLaneM - hardStep,
            Number.isFinite(combStep) ? Math.min(st.renderLaneM, st.prevRenderLaneM - combStep) : -Infinity
          );
          const maxL = Math.min(
            Math.max(st.maxLaneM, st.renderLaneM),
            st.prePass4bLaneM + hardStep,
            Number.isFinite(combStep) ? Math.max(st.renderLaneM, st.prevRenderLaneM + combStep) : Infinity
          );
          const prevR = st.renderLaneM;
          const nextR = clamp(prevR + rawDelta, minL, maxL);
          const applied = nextR - prevR;
          st.renderLaneM = nextR;
          if (Math.abs(applied) > 1e-4) {
            const rawLane = st.laneM + applied * hardCoreLaneSync;
            const cappedLane = isStraight
              ? clamp(rawLane, st.prevLaneM - maxStraightLaneSyncStep, st.prevLaneM + maxStraightLaneSyncStep)
              : rawLane;
            st.laneM = clamp(cappedLane, Math.min(st.minLaneM, st.laneM), Math.max(st.maxLaneM, st.laneM));
            const carvingHard =
              isInelasticContactExempt(st) ||
              (Math.abs(st.localRoadCurvRadPerM) >= 0.005 &&
                (st.idealLineOffsetM - st.laneM) * st.laneVelMps > 0);
            if (!carvingHard) {
              if (applied * st.renderLaneVelMps < 0) st.renderLaneVelMps *= dampHardIn;
              else if (applied * st.renderLaneVelMps > 0 && (st.targetLaneM - st.renderLaneM) * applied <= 0.04) {
                st.renderLaneVelMps *= dampHardOut;
              }
              if (applied * st.laneVelMps < 0) st.laneVelMps *= dampHardIn;
              else if (applied * st.laneVelMps > 0 && (st.targetLaneM - st.laneM) * applied <= 0.04) {
                st.laneVelMps *= dampHardOut;
              }
            }
          }
        }
      }
      if (!anyHardCoreFix) {
        pass4bRemainingOverlap = false;
        break;
      }
      pass4bRemainingOverlap = true;
    }

    // Pass 4c (Checkpoint 3A): Render-Layer Viscous Lateral Velocity Matching ("Shoulder-Rub" Damping)
    const renderShoulderAlpha = 1 - Math.exp(-6.5 * dt);
    for (let i = 0; i < count; i++) {
      this.shoulderRenderVelMatchSum[i] = 0;
      this.shoulderRenderVelMatchWeight[i] = 0;
    }
    for (let aRank = 0; aRank < count; aRank++) {
      const aIdx = this.sortedIndices[aRank];
      const a = this.activeStates[aIdx]!;
      const aExempt = isInelasticContactExempt(a);
      for (let bRank = aRank + 1; bRank < count; bRank++) {
        const bIdx = this.sortedIndices[bRank];
        const b = this.activeStates[bIdx]!;
        const dRenderDist = b.placement.visualDistM - a.placement.visualDistM;
        if (dRenderDist >= SHOULDER_MATCH_LONG_M + DIST_TIE_EPS_M) break;
        if (dRenderDist >= SHOULDER_MATCH_LONG_M) continue;

        const absRLat = Math.abs(b.renderLaneM - a.renderLaneM);
        if (absRLat > SHOULDER_MATCH_LAT_M) continue;

        const bExempt = isInelasticContactExempt(b);
        if (aExempt && bExempt) continue;

        const proxLat = 1.0 - smoothstep01((absRLat - 0.68) / (SHOULDER_MATCH_LAT_M - 0.68));
        const proxLong = 1.0 - smoothstep01((dRenderDist - 1.25) / (SHOULDER_MATCH_LONG_M - 1.25));
        const pairW = proxLat * proxLong;
        if (pairW <= 1e-3) continue;

        const vMidR = aExempt
          ? a.renderLaneVelMps
          : bExempt
          ? b.renderLaneVelMps
          : 0.5 * (a.renderLaneVelMps + b.renderLaneVelMps);
        if (!aExempt) {
          this.shoulderRenderVelMatchSum[aIdx] += vMidR * pairW;
          this.shoulderRenderVelMatchWeight[aIdx] += pairW;
        }
        if (!bExempt) {
          this.shoulderRenderVelMatchSum[bIdx] += vMidR * pairW;
          this.shoulderRenderVelMatchWeight[bIdx] += pairW;
        }
      }
    }
    for (let i = 0; i < count; i++) {
      const wSum = this.shoulderRenderVelMatchWeight[i];
      if (wSum > 1e-4) {
        const st = this.activeStates[i]!;
        const targetMatchRVel = this.shoulderRenderVelMatchSum[i] / wSum;
        const blend = Math.min(1.0, renderShoulderAlpha * Math.min(1.0, wSum));
        st.renderLaneVelMps += (targetMatchRVel - st.renderLaneVelMps) * blend;
      }
    }

    // Persistent, slew-limited longitudinal relief when wall-to-wall crushes saturate road width:
    // compute conservative target offsets (clamped [-0.85m, +0.20m] * env) from unrelieved base gaps
    // so settled pairs hold steady without oscillating, then slew at <= 2.5 m/s and decay at <= 1.8 m/s.
    if (pass4bRemainingOverlap || hasAnyActiveRelief) {
      for (let k = 1; k < count; k++) {
        const keyIdx = this.sortedIndices[k];
        const keySt = this.activeStates[keyIdx]!;
        const keyBase = keySt.smoothBaseDistM + keySt.renderDistOffsetM;
        const keySeed = keySt.seed;
        const keyId = keySt.riderKey;
        let j = k - 1;
        while (j >= 0) {
          const prevSt = this.activeStates[this.sortedIndices[j]]!;
          const diff = prevSt.smoothBaseDistM + prevSt.renderDistOffsetM - keyBase;
          if (
            diff < -DIST_TIE_EPS_M ||
            (diff <= DIST_TIE_EPS_M && (prevSt.seed !== keySeed ? prevSt.seed < keySeed : prevSt.riderKey <= keyId))
          ) {
            break;
          }
          this.sortedIndices[j + 1] = this.sortedIndices[j];
          j--;
        }
        this.sortedIndices[j + 1] = keyIdx;
      }
      for (let aRank = 0; aRank < count; aRank++) {
        const a = this.activeStates[this.sortedIndices[aRank]]!;
        const aBase = a.smoothBaseDistM + a.renderDistOffsetM;
        for (let bRank = aRank + 1; bRank < count; bRank++) {
          const b = this.activeStates[this.sortedIndices[bRank]]!;
          const bBase = b.smoothBaseDistM + b.renderDistOffsetM;
          const dBaseDist = bBase - aBase;
          if (dBaseDist >= 1.32 + DIST_TIE_EPS_M) break;
          if (dBaseDist >= 1.32) continue;
          if (Math.abs(b.renderLaneM - a.renderLaneM) >= HARD_CORE_LAT_M - 0.04) continue;

          const curPairGap = (bBase + b.targetDistReliefM) - (aBase + a.targetDistReliefM);
          if (curPairGap >= 1.32) continue;
          const neededLong = 1.34 - Math.max(0, curPairGap);
          const aMinRelief = -0.85 * a.offsetEnvelope;
          const aMaxRelief = 0.20 * a.offsetEnvelope;
          const bMinRelief = -0.85 * b.offsetEnvelope;
          const bMaxRelief = 0.20 * b.offsetEnvelope;

          const aRoom = Math.max(0, a.targetDistReliefM - aMinRelief);
          const aTake = Math.min(aRoom, neededLong * 0.80);
          if (aTake > 0) {
            a.targetDistReliefM = clamp(a.targetDistReliefM - aTake, aMinRelief, aMaxRelief);
          }
          const bRoom = Math.max(0, bMaxRelief - b.targetDistReliefM);
          const bTake = Math.min(bRoom, neededLong - aTake);
          if (bTake > 0) {
            b.targetDistReliefM = clamp(b.targetDistReliefM + bTake, bMinRelief, bMaxRelief);
          }
        }
      }
    }

    const maxReliefApplyStep = Math.min(0.06, 1.4 * dt);
    const maxReliefDecayStep = Math.min(0.04, 0.75 * dt);
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const minR = -0.85 * st.offsetEnvelope;
      const maxR = 0.20 * st.offsetEnvelope;
      const tgt = clamp(st.targetDistReliefM, minR, maxR);
      const delta = tgt - st.renderDistReliefM;
      // Hold steady through sub-1.5cm frame fluctuations to stop fore-aft accordion shimmer
      if (Math.abs(delta) > 0.015 || (tgt === 0 && Math.abs(st.renderDistReliefM) > 0)) {
        const isDecayingToZero =
          Math.abs(tgt) < Math.abs(st.renderDistReliefM) &&
          (tgt === 0 || tgt * st.renderDistReliefM >= 0);
        const maxStep = isDecayingToZero ? maxReliefDecayStep : maxReliefApplyStep;
        st.renderDistReliefM = clamp(
          st.renderDistReliefM + clamp(delta, -maxStep, maxStep),
          -0.85,
          0.20
        );
      }
      st.placement.visualDistM = st.smoothBaseDistM + st.renderDistOffsetM + st.renderDistReliefM;
    }

    const latAccelSmoothAlpha = 1 - Math.exp(-6.0 * dt);
    const guardVelSmoothAlpha = 1 - Math.exp(-5.0 * dt);
    let maxLatJumpM = 0;
    let maxLongJumpM = 0;
    for (let i = 0; i < count; i++) {
      const st = this.activeStates[i]!;
      const renderVisualDistM = st.placement.visualDistM;
      const latJump = Math.abs(st.renderLaneM - st.prevRenderLaneM);
      if (latJump > maxLatJumpM) maxLatJumpM = latJump;
      if (this.frameCounter > 1 && Number.isFinite(st.prevVisualDistMOut)) {
        const expectedMove = Math.max(0, st.speedMps) * dt;
        const longJump = Math.abs(renderVisualDistM - st.prevVisualDistMOut - expectedMove);
        if (longJump > maxLongJumpM) maxLongJumpM = longJump;
      }
      st.prevVisualDistMOut = renderVisualDistM;

      // Reconcile final lateral velocity & smoothed lateral acceleration for renderer yaw/roll coupling.
      // Smoothly filter Pass 4 guard shifts so single-frame micro-separations never kick bike yaw/lean.
      const rawSpeedCap = computeSpeedScaledMaxLatSpeedMps(st.speedMps);
      const isExitingRealBendOut =
        !st.isNeutralized &&
        st.peakEffectivePathCurvRadPerM >= 0.002 &&
        (Math.abs(st.idealLineSlopeMps) >= 0.30 || Math.abs(st.laneM - st.renderLaneM) > 0.25);
      const isLocalStraightOut =
        Math.abs(st.localRoadCurvRadPerM) < 0.004 && !isExitingRealBendOut;
      const localCurvRampOut = isExitingRealBendOut
        ? Math.max(0.85, smoothstep01((Math.abs(st.localRoadCurvRadPerM) - 0.004) / 0.008))
        : smoothstep01((Math.abs(st.localRoadCurvRadPerM) - 0.004) / 0.008);
      const speedCap = isLocalStraightOut
        ? Math.min(1.72, rawSpeedCap)
        : Math.min(1.72 + (rawSpeedCap - 1.72) * localCurvRampOut, rawSpeedCap);
      if (this.frameCounter > 1 && dt > 0) {
        // Checkpoint 3A: Exact C1-smooth zero-restitution (e = 0) render velocity reconciliation.
        // Drains blocked velocity smoothly toward realizedRenderVel without ever injecting outward
        // bounce velocity from Pass 4a/4b guard shifts.
        const guardDelta = st.renderLaneM - st.prePass4bLaneM;
        const guardShift = Math.abs(guardDelta);
        if (guardShift > 0.002) {
          const realizedRenderVel = clamp(
            (st.renderLaneM - st.prevRenderLaneM) / dt,
            -speedCap,
            speedCap
          );
          const curRV = st.renderLaneVelMps;
          const inelasticTargetRV =
            curRV > 0
              ? clamp(realizedRenderVel, 0, curRV)
              : curRV < 0
              ? clamp(realizedRenderVel, curRV, 0)
              : 0;
          const stExemptOut = isInelasticContactExempt(st);
          const drainRenderAlpha = stExemptOut
            ? guardVelSmoothAlpha * 0.45
            : guardVelSmoothAlpha;
          st.renderLaneVelMps = clamp(
            curRV + (inelasticTargetRV - curRV) * drainRenderAlpha,
            -speedCap,
            speedCap
          );
        } else if (isLocalStraightOut) {
          st.renderLaneVelMps = clamp(st.renderLaneVelMps, -speedCap, speedCap);
        }
        const accelClampOut = isLocalStraightOut
          ? 3.8
          : 3.8 + (MAX_LAT_ACCEL_MPS2 - 3.8) * localCurvRampOut;
        const rawLatAccel = clamp(
          (st.renderLaneVelMps - st.prevRenderLaneVelMps) / dt,
          -accelClampOut,
          accelClampOut
        );
        st.latAccelMps2 += (rawLatAccel - st.latAccelMps2) * latAccelSmoothAlpha;
      } else {
        st.latAccelMps2 = 0;
      }
      st.prevRenderLaneVelMps = st.renderLaneVelMps;

      const speedBlend = clamp(st.speedMps / 2.0, 0, 1);
      const ribbonYawCancel = !st.isNeutralized
        ? 1 - smoothstep01((st.peakEffectivePathCurvRadPerM - 0.0008) / 0.0020)
        : 0;
      const effectiveSteerVelMps = st.renderLaneVelMps - st.idealLineSlopeMps * ribbonYawCancel;
      const deadbandedLaneVel = applySteerVelocityDeadband(effectiveSteerVelMps);
      const targetSteerYaw = clamp(
        Math.atan2(deadbandedLaneVel, Math.max(2.0, st.speedMps)) * speedBlend,
        -0.174533,
        0.174533
      );
      st.steerYawRad += (targetSteerYaw - st.steerYawRad) * yawAlpha;

      st.placement.laneM = st.renderLaneM;
      st.placement.laneVelMps = st.renderLaneVelMps;
      st.placement.latAccelMps2 = st.latAccelMps2;
      st.placement.steerYawRad = st.steerYawRad;
      st.placement.idealLineOffsetM = st.idealLineOffsetNowM;
      st.placement.idealLineSlopeMps = st.idealLineSlopeMps;
      st.placement.idealPathCurvRadPerM = st.idealPathCurvRadPerM;

      // Sync exact physical lateral AND longitudinal coordinates for 3D aerodynamic drafting
      riders[i].lane3dM = st.renderLaneM;
      riders[i].laneVel3dMps = st.renderLaneVelMps;
      riders[i].dist3dM = renderVisualDistM;
      riders[i].pacelineWorkingLane3dM = this.groupColumnLane[st.groupIndex];
      riders[i].racePhaseTension = st.racePhaseTension;
      riders[i].positioningUrgency = st.positioningUrgency;
      riders[i].distanceRemainingM = Math.max(0, totalDistM - st.smoothBaseDistM);
      riders[i].packEnvMinM = st.envMinM;
      riders[i].packEnvMaxM = st.envMaxM;
      riders[i].sprintTrainPilotAvoiding = st.trainPilotAvoiding;
      riders[i].draftLeaderId = st.draftLeaderId;
      riders[i].protectTargetKey = st.protectTargetKey;
      riders[i].windSlotEaseBackActive = st.windSlotEaseBackActive;
      riders[i].wheelClearEaseActive = st.wheelClearEaseActive;
      setRiderForceCPassActive(riders[i], st.passTargetId !== null);
      if (st.tetherReleasedMateId !== null) {
        riders[i].tetheredTeammateId = null;
        riders[i].tetheredTeammateName = null;
        triggerPlayerTetherReleaseCooldown(riders[i], st.tetherReleasedMateId);
        st.tetherReleasedMateId = null;
      }
    }
    this.debugStats.pass3Overlaps = pass3ActiveOverlaps;
    this.debugStats.pass4bCorrections = pass4bCorrections;
    this.debugStats.pass4bCapHits = pass4bCapHits;
    this.debugStats.maxLatJumpM = maxLatJumpM;
    this.debugStats.maxLongJumpM = maxLongJumpM;
  }

  /**
   * Zero-GC Front-and-Back Wind Slot Survey: when an exposed rider cannot laterally slide forward
   * into shelter (e.g. boxed beside a side-by-side wall or half-wheel ahead on a flank), scans
   * nearby peers within `[-1.5m .. +3.5m]` to see whether there is an open sheltered pocket
   * directly behind an adjacent rider within `windSurveyBehindMaxM`.
   */
  private hasOpenShelteredPocketBehind(
    st: PackRiderSpatialState,
    rank: number,
    count: number,
    minLane: number,
    maxLane: number
  ): boolean {
    const roleCfg = PELOTON_POSITIONING_CONFIG.roleCruising;
    const behindMaxM = roleCfg.windSurveyBehindMaxM;
    for (let dir = -1; dir <= 1; dir += 2) {
      for (let step = 1; ; step++) {
        const rPeer = rank + dir * step;
        if (rPeer < 0 || rPeer >= count) break;
        const blocker = this.activeStates[this.sortedIndices[rPeer]]!;
        const dLong = blocker.visualDistM - st.visualDistM;
        if (dir < 0 && dLong < -1.5) break;
        if (dir > 0 && dLong > 3.5) break;
        if (blocker.effectiveRotatingOff || blocker.isBonked) continue;
        if (blocker.speedMps < st.speedMps - 1.0) continue;
        if (blocker.laneM < minLane || blocker.laneM > maxLane) continue;
        const dLat = Math.abs(blocker.laneM - st.laneM);
        if (dLat < 0.45 || dLat > 1.65) continue;

        const pocketDist = blocker.visualDistM - 2.35;
        if (st.visualDistM - pocketDist > behindMaxM) continue;
        const pocketLane = blocker.laneM;

        let pocketOccupied = false;
        for (let rCheck = rPeer - 1; rCheck >= 0; rCheck--) {
          if (rCheck === rank) continue;
          const occ = this.activeStates[this.sortedIndices[rCheck]]!;
          const occDiff = occ.visualDistM - pocketDist;
          if (occDiff < -1.35) break;
          if (occDiff <= 1.15 && !occ.effectiveRotatingOff && Math.abs(occ.laneM - pocketLane) < 0.58) {
            pocketOccupied = true;
            break;
          }
        }
        if (!pocketOccupied) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Zero-GC Magnetic Slot-Finder: scans candidate lateral lanes across `[minSearchM, maxSearchM]`
   * in `slotStepM` increments and writes the cleanest open gap (`clearance >= slotHalfWidthM`) into
   * `this.magneticSlotResult` so human lateral filtering glides into open gaps without micro-steering.
   */
  private findMagneticSlotLane(
    rank: number,
    count: number,
    st: PackRiderSpatialState,
    minSearchM: number,
    maxSearchM: number,
    preferLaneM: number,
    sideDir: -1 | 0 | 1
  ): void {
    const cfg = PELOTON_POSITIONING_CONFIG.magneticSlot;
    const stepM = Math.max(0.15, cfg.slotStepM);
    const minClearReq = cfg.slotHalfWidthM;
    let bestLane = clamp(preferLaneM, minSearchM, maxSearchM);
    let bestScore = -Infinity;
    let bestClear = 0;

    const span = Math.max(0, maxSearchM - minSearchM);
    const steps = Math.max(1, Math.ceil(span / stepM));

    for (let s = 0; s <= steps; s++) {
      const probeLane =
        s === steps ? maxSearchM : Math.min(maxSearchM, minSearchM + s * stepM);
      let minClearM = Infinity;

      for (let r = rank - 1; r >= 0; r--) {
        const peer = this.activeStates[this.sortedIndices[r]]!;
        if (st.visualDistM - peer.visualDistM > cfg.scanBehindM) break;
        if (peer.effectiveRotatingOff) continue;
        const dLat = Math.abs(peer.laneM - probeLane);
        if (dLat < minClearM) minClearM = dLat;
      }
      for (let r = rank + 1; r < count; r++) {
        const peer = this.activeStates[this.sortedIndices[r]]!;
        if (peer.visualDistM - st.visualDistM > cfg.scanAheadM) break;
        if (peer.effectiveRotatingOff) continue;
        const dLat = Math.abs(peer.laneM - probeLane);
        if (dLat < minClearM) minClearM = dLat;
      }

      const effClear = minClearM === Infinity ? 1.4 : minClearM;
      const clearScore =
        effClear < HARD_CORE_LAT_M + 0.08
          ? -2.0 + effClear
          : Math.min(1.15, effClear) * 1.45 + (effClear >= minClearReq ? 0.55 : 0);
      const preferPenalty =
        Math.abs(probeLane - preferLaneM) * (sideDir !== 0 ? 0.32 : 0.28);
      const travelPenalty = Math.abs(probeLane - st.laneM) * 0.14;
      const score = clearScore - preferPenalty - travelPenalty;

      if (score > bestScore) {
        bestScore = score;
        bestLane = probeLane;
        bestClear = effClear;
      }
    }

    this.magneticSlotResult.found = bestClear >= minClearReq;
    this.magneticSlotResult.laneM = bestLane;
    this.magneticSlotResult.clearanceM = bestClear;
  }

  private pushCandidate(
    candCount: number,
    laneVal: number,
    leaderId: string | null,
    isWorkAhead: number,
    minLaneM = -ROAD_USABLE_HALF_WIDTH_M,
    maxLaneM = ROAD_USABLE_HALF_WIDTH_M,
    leaderIdx = -1,
    isMidpoint = 0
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
    this.candidateIsMidpoint[candCount] = isMidpoint;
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

    if (st.isSCurveLinked) {
      // Linked S-curve: keep passing riders on the Turn-2 linked side rather than swinging outward
      const leftErr = Math.abs(candLeft - st.idealLineOffsetM);
      const rightErr = Math.abs(candRight - st.idealLineOffsetM);
      if (leftErr + 0.25 < rightErr) {
        leftScore += 1.65;
        rightScore -= 1.1;
      } else if (rightErr + 0.25 < leftErr) {
        rightScore += 1.65;
        leftScore -= 1.1;
      }
    } else if (
      st.cornerSeverity >= 0.25 &&
      !st.isAttacking &&
      !st.isSprinting &&
      Math.abs(st.idealLineOffsetM - st.laneM) > 1.0
    ) {
      // Off-line inside an active bend: always pass on the side bringing the rider back toward the racing line
      const leftErr = Math.abs(candLeft - st.idealLineOffsetM);
      const rightErr = Math.abs(candRight - st.idealLineOffsetM);
      if (leftErr + 0.20 < rightErr) {
        leftScore += 3.2;
        rightScore -= 1.6;
      } else if (rightErr + 0.20 < leftErr) {
        rightScore += 3.2;
        leftScore -= 1.6;
      }
    } else if (Math.abs(st.lookaheadCornerCurv) > 0.0025) {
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
      leftScore += 5.5;
    } else if (st.playerLaneSideDir === 1 && candRight <= maxL) {
      rightScore += 5.5;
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
    initialLaneM: number
  ): PackRiderSpatialState {
    let st = this.stateMap.get(riderKey);
    if (!st) {
      const seed = hashStringFNV1a(riderKey);
      const personalBiasM = (((seed % 281) / 280) * 2 - 1) * 0.14;
      const mixedSeed = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b) >>> 0;
      const slotSeed = Math.imul(mixedSeed ^ (mixedSeed >>> 13), 0xc2b2ae35) >>> 0;
      const slotFrac = (((slotSeed >>> 9) % 1024) / 1023) * 2 - 1;
      const weavePhase = ((seed >>> 19) % 628) * 0.01;
      const weaveFreq = 0.22 + ((seed >>> 5) % 19) * 0.01;
      const initialLane = clamp(
        (Number.isFinite(initialLaneM) ? initialLaneM : 0) + personalBiasM,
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
        latAccelMps2: 0,
        steerYawRad: 0,

        hasRenderedOnce: false,
        isFirstPersonFocus: false,
        renderLaneM: initialLane,
        prevRenderLaneM: initialLane,
        prePass4bLaneM: initialLane,
        renderLaneVelMps: 0,
        prevRenderLaneVelMps: 0,
        sepLatBiasM: 0,
        smoothPredYieldM: 0,
        renderDistOffsetM: 0,
        renderDistReliefM: 0,
        targetDistReliefM: 0,
        laneTargetCooldownSec: 0,
        preSepLaneM: initialLane,
        preSepDistOffsetM: 0,
        hadHardCoreContact: false,
        hadTightSoftContact: false,
        isYieldingCorridor: false,
        isYieldedWheelSurfer: false,

        smoothBaseDistM: initialDistM,
        visualDistOffsetM: 0,
        visualDistM: initialDistM,
        bumperTargetDeltaM: 0,
        bumperHoldTimerSec: 0,
        hardCoreHoldTimerSec: 0,
        sepPushHoldTimerSec: 0,
        prevVisualDistMOut: initialDistM,

        passTargetId: null,
        passSide: 0,
        draftLeaderId: null,
        draftLeaderOffsetM: 0,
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
        prevProtectTargetKey: null,
        isProtectedLeaderGlued: false,
        hasTrailingProtectedLeader: false,
        pilotedByRiderId: null,
        pilotedLeaderId: null,
        isPilotedLeader: false,
        isPilotingLeader: false,
        isBonked: false,
        hasFinished: false,
        careerProtectedLeaderId: null,
        activeDomestiqueDsOrderId: null,
        careerFreeRoleUnlocked: false,
        isTetherLaneChangeActive: false,
        escortLeaderIdx: -1,
        escortLeaderKey: null,
        escortSeekActive: false,
        leftTurnFactor: 0,

        isGroupRide: false,
        isBotErgRacePack: false,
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
        playerJustCenteredTimerSec: 0,
        playerAutoWheelId: null,
        playerLockedWheelSmoothLaneM: Number.NaN,
        isPlayerAutoSeekingDraft: false,
        committedOutsideMoveUp: false,
        botErgPassCloseSec: 0,
        forceWakeSearch: false,
        sprintTrainStatus: 'IDLE',
        sprintTrainTeam: null,
        sprintTrainPhase: null,
        isInActiveSprintTrain: false,
        sprintTrainLaneNormX: 0,
        sprintTrainPeelSide: 0,
        sprintTrainFilterSide: 0,
        sprintTrainSlotIndex: -1,
        sprintTrainAnchorId: null,
        hasTrailingTrainTeammate: false,
        trainPilotCommitSide: 0,
        trainPilotCommitTimerSec: 0,
        trainPilotAvoiding: false,
        chaseStatus: 'IDLE',
        isInActiveChasePaceline: false,
        isActivelyChasing: false,
        chaseLaneNormX: 0,
        chasePeelSide: 0,
        chaseFilterSide: 0,
        chaseSlotIndex: -1,
        hasTrailingChasePacelineMate: false,
        isPlayer: false,
        isLeaderRole: false,
        isDomestiqueRole: false,
        windSlotEaseBackActive: false,
        wheelClearEaseActive: false,
        wheelClearEaseOffsetM: 0,
        wheelClearHoldTimerSec: 0,
        isActiveDutyDomestique: false,
        isHoldingLeaderNose: false,
        activeDutyFilterActive: false,
        activeDutyFilterSide: 0,
        activeDutyFilterStaggerIdx: 0,
        activeDutyOpposedSec: 0,
        activeDutyBestRelDistM: NaN,
        surgeSlipSide: 0,
        surgeSlipTimerSec: 0,
        surgeSlipBlockerId: null,
        isBoxedIn: false,
        isBlockedPowerGoverned: false,
        isHumanAutoPassiveDraft: false,
        hasPlayerSurgeIntent: false,
        boxEscapeSide: 0,
        boxEscapeCommitSec: 0,
        boxEscapeIntentSec: 0,
        boxEscapeCooldownSec: 0,
        tetheredTeammateId: null,
        tetherReleasedMateId: null,
        hasTrailingTetheredPlayer: false,
        rotateOffTargetRiderId: null,
        rotState: 'WORKING_LINE',
        hasExplicitRotState: false,
        pacelineCol: 0,
        isChaingang: false,
        chaingangPhase: null,
        chaingangLaneTargetM: 0,
        escortLaneTargetM: null,
        raceFormationMode: null,
        raceFormationBucket: null,
        raceFormationPhase: null,
        raceFormationLaneOffsetM: null,
        raceFormationFollowRiderId: null,
        isManualHold: false,

        archetype: 'peloton',
        groupIndex: 0,
        groupSize: 1,
        rankFromFront: 0,
        rankFrac: 0,
        racePhaseTension: 0,
        positioningUrgency: 0,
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
        prevIdealLineOffsetM: 0,
        idealLineSlopeMps: 0,
        idealPathCurvRadPerM: 0,
        peakEffectivePathCurvRadPerM: 0,
        peakRibbonDeviationM: 0,
        idealLineOffsetNowM: 0,
        reasonTag: 'RIBBON',
        heldRibbonDeltaM: 0,
        hasHeldRibbonDelta: false,
        cornerSeverity: 0,
        cornerExitHoldSec: 0,
        isCornerExiting: false,
        cornerCompression: 0,
        isSCurveLinked: false,
        racingLineBlendLambda: 0,
        descendSkill: 0,
        lookaheadCornerCurv: 0,
        localRoadCurvRadPerM: 0,
        nearRoadCurvRadPerM: 0,
        upcomingCornerCurvRadPerM: 0,
        cornerLaneLocked: false,
        cornerPassGateHoldSec: 0,
        ownedByRiderKey: null,
        targetFiles: 3.5,
        midApexFileFreeze: false,
        zipperMergeEaseMps: 0,
        aheadMinUsableHalfWidthM: ROAD_USABLE_HALF_WIDTH_M,
        edgePinchYieldMps: 0,
        edgePinchHoldSec: 0,
        straightTargetCommitDir: 0,
        straightTargetCommitCooldownSec: 0,
        forceCPassDirCommitCooldownSec: 0,
        predictiveApexBiasM: 0,
        isIntentionalMovingUp: false,
        isMovingUp: false,
        autoMovingUpSurgeTimerSec: 0,
        forceCPassCloseSec: 0,
        isDraftRole: false,
        prevSurgeSlipTimerSec: 0,
        isPushingThroughTraffic: false,
        isDraftingOrCruising: true,
        isHoldingDraftLine: false,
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
          latAccelMps2: 0,
          steerYawRad: 0,
          idealLineOffsetM: 0,
          idealLineSlopeMps: 0,
          idealPathCurvRadPerM: 0,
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
    this.groupRaceTension = new Float64Array(nextCap);
    this.groupPositioningUrgency = new Float64Array(nextCap);
    this.groupEnvRatio = new Float64Array(nextCap);
    this.groupFlatSprintBlend = new Float64Array(nextCap);
    this.groupRemainingM = new Float64Array(nextCap);
    this.groupIsChokeZone = new Uint8Array(nextCap);
    this.groupIsBotErgPack = new Uint8Array(nextCap);
    this.groupBodyCenterLane = new Float64Array(nextCap);
    this.groupBodyCenterDelta = new Float64Array(nextCap);
    this.groupBodyCount = new Int32Array(nextCap);
    this.groupTargetFiles = new Float64Array(nextCap);
    this.groupEffortFiles = new Float64Array(nextCap);
    this.groupMidApexFreeze = new Uint8Array(nextCap);

    this.localUpIndices = new Int32Array(nextCap);
    this.localUpGap = new Float64Array(nextCap);
    this.localUpLane = new Float64Array(nextCap);
    this.localUpCutoff = new Float64Array(nextCap);
    this.localUpLongWake = new Float64Array(nextCap);
    this.localUpInvHalfW = new Float64Array(nextCap);
    this.localUpFlankLong = new Float64Array(nextCap);
    this.localUpCanFlank = new Uint8Array(nextCap);
    this.localPeerIndices = new Int32Array(nextCap);
    this.wheelClaimOwnerIdx = new Int32Array(nextCap);
    this.wheelClaimOwnerScore = new Float64Array(nextCap);
    this.liveWheelOwnerIdx = new Int32Array(nextCap);
    this.predYieldShiftM = new Float64Array(nextCap);
    this.predYieldActive = new Uint8Array(nextCap);
    this.shoulderVelMatchSum = new Float64Array(nextCap);
    this.shoulderVelMatchWeight = new Float64Array(nextCap);
    this.shoulderRenderVelMatchSum = new Float64Array(nextCap);
    this.shoulderRenderVelMatchWeight = new Float64Array(nextCap);
    this.pass4bJacobiDelta = new Float64Array(nextCap);
    this.pass4bJacobiCount = new Int32Array(nextCap);
    this.pass4bJacobiSevere = new Uint8Array(nextCap);

    this.capacity = nextCap;
  }

  private baseDistPrecedes(a: PackRiderSpatialState, b: PackRiderSpatialState): boolean {
    const dDiff = a.smoothBaseDistM - b.smoothBaseDistM;
    if (Math.abs(dDiff) > DIST_TIE_EPS_M) return dDiff > 0; // true if a should be AFTER b (larger dist comes later)
    // Deterministic tie-breaker within 5 cm to stop frame-to-frame pair flipping
    if (a.isPulling !== b.isPulling) return a.isPulling;
    if (a.groupPosition !== b.groupPosition && (a.groupPosition > 0 || b.groupPosition > 0)) {
      if (a.groupPosition > 0 && b.groupPosition > 0) {
        return a.groupPosition < b.groupPosition;
      }
      return a.groupPosition > 0;
    }
    if (a.seed !== b.seed) return a.seed > b.seed;
    return a.riderKey > b.riderKey;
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
      const keySt = states[keyIdx]!;
      const keyDist = keySt.visualDistM;
      const keySeed = keySt.seed;
      const keyId = keySt.riderKey;
      let j = i - 1;
      while (j >= 0) {
        const prevSt = states[indices[j]]!;
        const diff = prevSt.visualDistM - keyDist;
        if (
          diff < -DIST_TIE_EPS_M ||
          (diff <= DIST_TIE_EPS_M && (prevSt.seed !== keySeed ? prevSt.seed < keySeed : prevSt.riderKey <= keyId))
        ) {
          break;
        }
        indices[j + 1] = indices[j];
        j--;
      }
      indices[j + 1] = keyIdx;
    }
  }
}
