/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { estimateSteadyStateSpeedMps } from './physics.ts';
import { getRiderLastName } from './riderNames.ts';
import {
  GROUP_RIDE_DEFAULT_ORDER,
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  getGroupRideOrderMeta,
  getGroupRidePullMultiplier,
} from './groupRide.ts';
import {
  ChaingangCue,
  ChaingangIntensity,
  ChaingangMode,
  ChaingangPhase,
  ChaingangPlayerRegroupStatus,
  GroupChaingangState,
  PelotonGroup,
  RiderState,
  TeamOrder,
  TrainingStyle,
} from './types.ts';

export const CHAINGANG_MIN_RIDERS = 3;
export const CHAINGANG_BIKE_LENGTH_M = 1.75;

// Confirmed rotation direction: Advance on Right (+0.55m), Drop back / Recover on Left (-0.55m)
export const CHAINGANG_ADVANCING_LANE_M = 0.55;
export const CHAINGANG_RECOVERING_LANE_M = -0.55;

// Commanded [5] Regroup single-file centerline & smooth passing offset
export const CHAINGANG_REGROUP_LINE_LANE_M = 0.0;
export const CHAINGANG_REGROUP_PASS_LANE_M = 0.85;
export const CHAINGANG_REGROUP_LEADER_CP_RATIO = 0.60; // Steady 60% CP leader pace during Regroup
export const CHAINGANG_REGROUP_SLOT_TOLERANCE_M = 2.0; // ±2.0m window considered cleanly "In Slot"

export const CHAINGANG_SPEED_DELTA_KPH = 1.5;
export const CHAINGANG_SPEED_DELTA_MPS = CHAINGANG_SPEED_DELTA_KPH / 3.6; // ~0.4167 m/s

// Tight advancing spacing & transition thresholds
export const CHAINGANG_ADVANCING_GAP_M = 0.6; // ~0.6m tire-to-tire
export const CHAINGANG_ADVANCING_CENTER_SPACING_M =
  CHAINGANG_BIKE_LENGTH_M + CHAINGANG_ADVANCING_GAP_M; // 2.35m
export const CHAINGANG_TOP_CLEARANCE_M = 0.0; // rear wheel clears leading recovering front wheel (0.0m extra gap)
export const CHAINGANG_TOP_CENTER_CLEARANCE_M =
  CHAINGANG_BIKE_LENGTH_M + CHAINGANG_TOP_CLEARANCE_M; // 1.75m

export const CHAINGANG_BOTTOM_TRIGGER_M = 1.5; // last recovering rider jumps when adv tail within 1.5m
export const CHAINGANG_EARLY_JUMP_CUE_SEC = 1.5; // ~1.5s early HUD pre-cue before tail overlap

// Human assist & smart-trainer lag tolerance
export const CHAINGANG_HALF_WHEEL_SURGE_KPH = 3.5;
export const CHAINGANG_HALF_WHEEL_SURGE_MPS = CHAINGANG_HALF_WHEEL_SURGE_KPH / 3.6; // ~0.9722 m/s
export const CHAINGANG_HALF_WHEEL_HOLD_SEC = 2.5;

export const CHAINGANG_BOTTOM_GRACE_SEC = 2.0;
export const CHAINGANG_BOTTOM_GRACE_MAX_DIST_M = 3.0;
export const CHAINGANG_BOTTOM_GRACE_MIN_DRAFT = 0.40;

// Dropped rider (>3m separated) gentle regroup threshold
export const CHAINGANG_REGROUP_SPLIT_GAP_M = 3.0;
export const CHAINGANG_REGROUP_DELAY_SEC = 20.0;
export const CHAINGANG_REGROUP_WAIT_CP_RATIO = 0.54; // Z1 wait pace
export const CHAINGANG_REGROUP_CHASE_CP_RATIO = 0.98; // Z4 rejoin pace

export const CHAINGANG_DEFAULT_INTENSITY: ChaingangIntensity = 'endurance';

export interface ChaingangIntensityPresetMeta {
  id: ChaingangIntensity;
  shortcut: '1' | '2' | '3';
  label: string;
  shortLabel: string;
  zoneSummary: string;
  detailText: string;
  flatCruiseCpRatio: number;
  climbCruiseCpRatio: number;
  recoverCpRatio: number;
  advanceCpRatio: number;
  frontCpRatio: number;
}

export const CHAINGANG_INTENSITY_PRESETS: readonly ChaingangIntensityPresetMeta[] = [
  {
    id: 'endurance',
    shortcut: '1',
    label: 'Endurance',
    shortLabel: 'Endurance · Z2',
    zoneSummary: 'Zone 2',
    detailText: 'Recover Z1 · Advance Z2 · Front Z3',
    flatCruiseCpRatio: 0.85,
    climbCruiseCpRatio: 0.71,
    recoverCpRatio: 0.50,
    advanceCpRatio: 0.68,
    frontCpRatio: 0.86,
  },
  {
    id: 'tempo',
    shortcut: '2',
    label: 'Tempo / Sweet Spot',
    shortLabel: 'Tempo · Z3/SS',
    zoneSummary: 'Zone 3 / SS',
    detailText: 'Recover Z2 · Advance Z3 · Front Z4',
    flatCruiseCpRatio: 0.98,
    climbCruiseCpRatio: 0.85,
    recoverCpRatio: 0.64,
    advanceCpRatio: 0.83,
    frontCpRatio: 0.99,
  },
  {
    id: 'smashfest',
    shortcut: '3',
    label: 'Smashfest',
    shortLabel: 'Smashfest · Z4',
    zoneSummary: 'Threshold',
    detailText: 'Recover Z2–3 · Advance Z4 · Front Z5',
    flatCruiseCpRatio: 1.13,
    climbCruiseCpRatio: 0.98,
    recoverCpRatio: 0.73,
    advanceCpRatio: 0.96,
    frontCpRatio: 1.14,
  },
] as const;

const PRESET_MAP = new Map<ChaingangIntensity, ChaingangIntensityPresetMeta>(
  CHAINGANG_INTENSITY_PRESETS.map((p) => [p.id, p])
);

const PRESET_SHORTCUT_MAP = new Map<string, ChaingangIntensity>(
  CHAINGANG_INTENSITY_PRESETS.map((p) => [p.shortcut, p.id])
);

export function getChaingangIntensityMeta(
  intensity?: ChaingangIntensity | null
): ChaingangIntensityPresetMeta {
  return (
    PRESET_MAP.get(intensity ?? CHAINGANG_DEFAULT_INTENSITY) ||
    CHAINGANG_INTENSITY_PRESETS[0]
  );
}

export function getChaingangIntensityForShortcut(
  shortcut: string
): ChaingangIntensity | null {
  return PRESET_SHORTCUT_MAP.get(shortcut) ?? null;
}

export function getDefaultLaneForPhase(phase: ChaingangPhase): number {
  if (phase === 'REGROUP') {
    return CHAINGANG_REGROUP_LINE_LANE_M;
  }
  return phase === 'ADVANCING' || phase === 'CROSSING_BOTTOM'
    ? CHAINGANG_ADVANCING_LANE_M
    : CHAINGANG_RECOVERING_LANE_M;
}

export function isChaingangGroup(
  group: Pick<PelotonGroup, 'chaingangState'> | undefined | null
): boolean {
  return Boolean(group?.chaingangState);
}

export function isChaingangRegroupMode(
  state?: Pick<GroupChaingangState, 'mode'> | null
): boolean {
  return state?.mode === 'regroup';
}

export function isTrainingPacelineState(
  state?: Pick<GroupChaingangState, 'style'> | null
): boolean {
  return state?.style === 'paceline';
}

export function isChaingangField(
  riders: ReadonlyArray<Pick<RiderState, 'raceMode' | 'chaingangPhase'>>
): boolean {
  return (
    riders.length > 0 &&
    riders.some(
      (r) => r.raceMode === 'group-ride' && r.chaingangPhase !== undefined
    )
  );
}

export function getChaingangRiderOverallRating(
  rider: Pick<RiderState, 'rating' | 'criticalPower'>
): number {
  if (typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0) {
    return rider.rating;
  }
  return Number.isFinite(rider.criticalPower) && rider.criticalPower > 0
    ? rider.criticalPower / 5
    : 70;
}

/**
 * Live road-order single-file sequence for [5] Regroup:
 * Whoever is currently out front stays at index 0 (riding 60% CP), and everyone behind
 * lines up in whatever place they are currently in (with a small 0.35m hysteresis band
 * using prevOrderIds to avoid flickering when two riders are nearly side-by-side).
 */
export function computeChaingangRegroupOrderIds(
  riders: ReadonlyArray<Pick<RiderState, 'id' | 'distance' | 'bib' | 'hasFinished'>>,
  prevOrderIds?: ReadonlyArray<string>
): string[] {
  const prevRank = prevOrderIds
    ? new Map<string, number>(prevOrderIds.map((id, idx) => [id, idx]))
    : null;
  return riders
    .filter((r) => !r.hasFinished)
    .slice()
    .sort((a, b) => {
      const da = Number.isFinite(a.distance) ? a.distance : 0;
      const db = Number.isFinite(b.distance) ? b.distance : 0;
      const diff = db - da;
      if (Math.abs(diff) > 0.35) return diff;
      if (prevRank) {
        const pa = prevRank.get(a.id);
        const pb = prevRank.get(b.id);
        if (pa !== undefined && pb !== undefined && pa !== pb) return pa - pb;
      }
      if (Math.abs(diff) > 1e-6) return diff;
      if ((a.bib || 0) !== (b.bib || 0)) return (a.bib || 0) - (b.bib || 0);
      return a.id.localeCompare(b.id);
    })
    .map((r) => r.id);
}

/**
 * Computes the steady 60% CP speed for whoever is currently #1 out front during [5] Regroup.
 */
export function computeChaingangRegroupLeaderSpeedMps(
  leader: Pick<
    RiderState,
    'criticalPower' | 'weightKg' | 'bikeWeightKg' | 'cdaBase' | 'currentGradient'
  > | undefined,
  gradientOverride?: number
): number {
  if (!leader) return 9.5;
  const cp =
    Number.isFinite(leader.criticalPower) && leader.criticalPower > 0
      ? leader.criticalPower
      : 360;
  const totalMassKg = (leader.weightKg || 70) + (leader.bikeWeightKg || 8);
  const cdaBase = leader.cdaBase || 0.30;
  const grad =
    typeof gradientOverride === 'number' && Number.isFinite(gradientOverride)
      ? gradientOverride
      : Number.isFinite(leader.currentGradient)
      ? leader.currentGradient
      : 0;
  const regroupPower = Math.max(80, cp * CHAINGANG_REGROUP_LEADER_CP_RATIO);
  const steadyMps = estimateSteadyStateSpeedMps({
    powerWatts: regroupPower,
    totalMassKg,
    gradient: grad,
    cdaBase,
    posture: grad > 0.035 ? 'standing' : 'hoods',
    draftReduction: 0,
  });
  return Math.max(3.0, Math.min(20.0, steadyMps));
}

/**
 * Computes the dynamic terrain-adjusted groupCruiseSpeed (m/s) scaled to the active
 * intensity preset and current gradient so the ±1.5 km/h differential stays realistic on climbs & flats.
 */
export function computeChaingangCruiseSpeedMps(
  riders: ReadonlyArray<
    Pick<RiderState, 'criticalPower' | 'weightKg' | 'bikeWeightKg' | 'cdaBase' | 'currentGradient' | 'hasFinished'>
  >,
  intensity: ChaingangIntensity,
  gradientOverride?: number
): number {
  const active = riders.filter((r) => !r.hasFinished);
  const sample = active.length > 0 ? active : riders;
  if (sample.length === 0) return 11.2;

  let cpSum = 0;
  let massSum = 0;
  let cdaSum = 0;
  let gradSum = 0;
  for (let i = 0; i < sample.length; i++) {
    const r = sample[i];
    cpSum += Number.isFinite(r.criticalPower) && r.criticalPower > 0 ? r.criticalPower : 360;
    massSum += (r.weightKg || 70) + (r.bikeWeightKg || 8);
    cdaSum += r.cdaBase || 0.30;
    gradSum += Number.isFinite(r.currentGradient) ? r.currentGradient : 0;
  }

  const avgCp = cpSum / sample.length;
  const avgMass = massSum / sample.length;
  const avgCda = cdaSum / sample.length;
  const grad =
    typeof gradientOverride === 'number' && Number.isFinite(gradientOverride)
      ? gradientOverride
      : gradSum / sample.length;

  const meta = getChaingangIntensityMeta(intensity);
  // Smoothly blend from flat aero calibration toward climb CP% calibration above +1.5%..+4.5% gradient
  const climbT = Math.max(0, Math.min(1, (grad - 0.015) / 0.03));
  const targetRatio =
    meta.flatCruiseCpRatio + (meta.climbCruiseCpRatio - meta.flatCruiseCpRatio) * climbT;
  const cruisePower = Math.max(100, avgCp * targetRatio);

  const steadyMps = estimateSteadyStateSpeedMps({
    powerWatts: cruisePower,
    totalMassKg: avgMass,
    gradient: grad,
    cdaBase: avgCda,
    posture: grad > 0.035 ? 'standing' : 'drops',
    draftReduction: 0,
  });

  return Math.max(3.2, Math.min(20.5, steadyMps));
}

/**
 * Computes the dynamic terrain-adjusted conveyor cruiseSpeed (m/s) for Training Paceline mode
 * anchored directly to the selected effort preset's pullMultiplier (60%..115% CP) at draft=0,
 * minus CHAINGANG_SPEED_DELTA_MPS so fastTargetSpeed matches the puller's steady speed on flats & climbs.
 */
export function computePacelineCruiseSpeedMps(
  riders: ReadonlyArray<
    Pick<RiderState, 'criticalPower' | 'weightKg' | 'bikeWeightKg' | 'cdaBase' | 'currentGradient' | 'hasFinished'>
  >,
  order?: TeamOrder,
  gradientOverride?: number,
  targetPctCpOverride?: number
): number {
  const active = riders.filter((r) => !r.hasFinished);
  const sample = active.length > 0 ? active : riders;
  if (sample.length === 0) return 10.5;

  let cpSum = 0;
  let massSum = 0;
  let cdaSum = 0;
  let gradSum = 0;
  for (let i = 0; i < sample.length; i++) {
    const r = sample[i];
    cpSum += Number.isFinite(r.criticalPower) && r.criticalPower > 0 ? r.criticalPower : 360;
    massSum += (r.weightKg || 70) + (r.bikeWeightKg || 8);
    cdaSum += r.cdaBase || 0.30;
    gradSum += Number.isFinite(r.currentGradient) ? r.currentGradient : 0;
  }

  const avgCp = cpSum / sample.length;
  const avgMass = massSum / sample.length;
  const avgCda = cdaSum / sample.length;
  const grad =
    typeof gradientOverride === 'number' && Number.isFinite(gradientOverride)
      ? gradientOverride
      : gradSum / sample.length;

  const mult =
    typeof targetPctCpOverride === 'number' && Number.isFinite(targetPctCpOverride)
      ? Math.max(0.40, Math.min(1.35, targetPctCpOverride))
      : getGroupRidePullMultiplier(order);
  const pullPower = Math.max(80, avgCp * mult);
  const pullSteadyMps = estimateSteadyStateSpeedMps({
    powerWatts: pullPower,
    totalMassKg: avgMass,
    gradient: grad,
    cdaBase: avgCda,
    posture: grad > 0.035 ? 'standing' : mult >= 0.90 ? 'drops' : 'hoods',
    draftReduction: 0,
  });

  return Math.max(3.0, Math.min(20.5, pullSteadyMps - CHAINGANG_SPEED_DELTA_MPS));
}

function makeCue(
  id: ChaingangCue['id'],
  text: string,
  tone: ChaingangCue['tone']
): ChaingangCue {
  return { id, text, tone };
}

function isChaingangRiderHumanControlled(
  rider: Pick<RiderState, 'isPlayer' | 'isTrainerControlled'>
): boolean {
  return Boolean(rider.isPlayer && rider.isTrainerControlled !== false);
}

/**
 * Initializes two-lane conveyor state for all training riders at ride start.
 * Right lane (+0.55m) = ADVANCING, Left lane (-0.55m) = RECOVERING.
 */
export function initChaingangState(
  riders: RiderState[],
  intensity: ChaingangIntensity = CHAINGANG_DEFAULT_INTENSITY,
  gradient: number = 0
): GroupChaingangState {
  const cruiseSpeedMps = computeChaingangCruiseSpeedMps(
    riders,
    intensity,
    gradient
  );

  // Order riders cleanly so player starts ~2nd/3rd wheel in ADVANCING right lane
  const playerIdx = riders.findIndex((r) => r.isPlayer);
  const ordered = [...riders];
  if (playerIdx >= 0 && ordered.length >= 3) {
    const [player] = ordered.splice(playerIdx, 1);
    const targetPos = Math.min(1, ordered.length);
    ordered.splice(targetPos, 0, player);
  }

  const n = ordered.length;
  const recCount = n >= 3 ? Math.max(1, Math.floor((n - 1) / 2)) : 0;
  const advCount = n - recCount;
  const minAnchorDistM = Math.max(advCount, recCount + 1) * CHAINGANG_ADVANCING_CENTER_SPACING_M;
  const frontAnchorDist = Math.max(...riders.map((r) => r.distance || 0), minAnchorDistM);

  for (let i = 0; i < advCount; i++) {
    const r = ordered[i];
    r.chaingangPhase = 'ADVANCING';
    r.chaingangSlot = i;
    r.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    r.lane3dM = CHAINGANG_ADVANCING_LANE_M;
    r.pacelineLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
    r.distance = Math.max(0, frontAnchorDist - i * CHAINGANG_ADVANCING_CENTER_SPACING_M);
    r.dist3dM = r.distance;
    r.speed = cruiseSpeedMps + CHAINGANG_SPEED_DELTA_MPS;
    r.posture = 'drops';
    r.targetRole = i === 0 ? 'pull' : 'draft';
    r.groupRideSplitTimerSec = 0;
    r.groupRideRegroupActive = false;
  }

  for (let j = 0; j < recCount; j++) {
    const r = ordered[advCount + j];
    r.chaingangPhase = 'RECOVERING';
    r.chaingangSlot = j;
    r.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    r.lane3dM = CHAINGANG_RECOVERING_LANE_M;
    r.pacelineLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
    r.distance = Math.max(0, frontAnchorDist - (0.85 + j * CHAINGANG_ADVANCING_CENTER_SPACING_M));
    r.dist3dM = r.distance;
    r.speed = Math.max(2.0, cruiseSpeedMps - CHAINGANG_SPEED_DELTA_MPS);
    r.posture = 'hoods';
    r.targetRole = 'recover';
    r.groupRideSplitTimerSec = 0;
    r.groupRideRegroupActive = false;
  }

  return {
    style: 'chaingang',
    mode: 'rolling',
    intensity,
    cruiseSpeedMps,
    halfWheelTimerSec: 0,
    halfWheelActive: false,
    playerCue: makeCue('roll-through', 'Roll Through — Match Fast Line', 'action'),
    smoothnessScore: 100,
    rotationCount: 0,
    regroupActive: false,
    splitTimerSec: 0,
    regroupOrderIds: undefined,
    regroupAligned: false,
    playerRegroupStatus: null,
  };
}

/**
 * Initializes Training Paceline mode on the exact same two-lane conveyor engine as Chaingang,
 * starting cleanly lined up on the advancing right rail (+0.55m) with an adjustable pull timer
 * and the selected effort preset ('warmup' | 'work' | 'sit-in' | 'chase' | 'break').
 */
export function initTrainingPacelineState(
  riders: RiderState[],
  pullDurationSec: number = GROUP_RIDE_PULL_DURATION_SEC,
  order: TeamOrder = GROUP_RIDE_DEFAULT_ORDER,
  gradient: number = 0
): GroupChaingangState {
  const resolvedPullSec = clampGroupRidePullDuration(pullDurationSec);
  const cruiseSpeedMps = computePacelineCruiseSpeedMps(riders, order, gradient);
  const fastSpeedMps = cruiseSpeedMps + CHAINGANG_SPEED_DELTA_MPS;

  // Order riders cleanly so player starts ~2nd wheel behind the initial puller
  const playerIdx = riders.findIndex((r) => r.isPlayer);
  const ordered = [...riders];
  if (playerIdx >= 0 && ordered.length >= 2) {
    const [player] = ordered.splice(playerIdx, 1);
    const targetPos = Math.min(1, ordered.length);
    ordered.splice(targetPos, 0, player);
  }

  const minAnchorDistM = ordered.length * CHAINGANG_ADVANCING_CENTER_SPACING_M;
  const frontAnchorDist = Math.max(...riders.map((r) => r.distance || 0), minAnchorDistM);

  for (let i = 0; i < ordered.length; i++) {
    const r = ordered[i];
    r.chaingangPhase = 'ADVANCING';
    r.chaingangSlot = i;
    r.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    r.lane3dM = CHAINGANG_ADVANCING_LANE_M;
    r.pacelineLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
    r.pacelinePhase = undefined;
    r.pacelineState = undefined;
    r.pacelineQueueType = undefined;
    r.pacelineQueueIndex = undefined;
    r.pacelineFollowRiderId = undefined;
    r.pacelineRotationState = undefined;
    r.rotateOffStage = null;
    r.rotateOffTargetRiderId = null;
    r.rotatingTimer = 0;
    r.playerRotateOffTimer = 0;
    r.distance = Math.max(0, frontAnchorDist - i * CHAINGANG_ADVANCING_CENTER_SPACING_M);
    r.dist3dM = r.distance;
    r.speed = fastSpeedMps;
    r.posture = order === 'warmup' || order === 'work' ? 'hoods' : 'drops';
    r.targetRole = i === 0 ? 'pull' : 'draft';
    r.groupRideSplitTimerSec = 0;
    r.groupRideRegroupActive = false;
  }

  const pullLeader = ordered[0];
  const orderMeta = getGroupRideOrderMeta(order);
  const secsLeft = Math.ceil(resolvedPullSec);

  return {
    style: 'paceline',
    mode: 'rolling',
    intensity: CHAINGANG_DEFAULT_INTENSITY,
    pacelineOrder: order,
    pullTimerSec: 0,
    pullDurationSec: resolvedPullSec,
    pullLeaderId: pullLeader?.id,
    cruiseSpeedMps,
    halfWheelTimerSec: 0,
    halfWheelActive: false,
    playerCue:
      pullLeader?.isPlayer
        ? makeCue('roll-through', `Pulling — ${secsLeft}s left (${orderMeta.shortLabel})`, 'action')
        : makeCue('hold-wheel', `Drafting — Hold Wheel (${orderMeta.shortLabel})`, 'neutral'),
    smoothnessScore: 100,
    rotationCount: 0,
    regroupActive: false,
    splitTimerSec: 0,
    regroupOrderIds: undefined,
    regroupAligned: false,
    playerRegroupStatus: null,
  };
}

/**
 * Transitions smoothly into Training Paceline conveyor mode from Chaingang (rolling or Regroup)
 * or from a legacy saved Paceline ride without snapping any rider's distance or speed.
 */
export function switchConveyorToPaceline(params: {
  riders: RiderState[];
  groups: PelotonGroup[];
  order?: TeamOrder;
  pullDurationSec?: number;
  prevState?: GroupChaingangState | null;
}): GroupChaingangState {
  const {
    riders,
    groups,
    order = GROUP_RIDE_DEFAULT_ORDER,
    pullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
    prevState,
  } = params;
  const resolvedPullSec = clampGroupRidePullDuration(pullDurationSec);
  const activeRiders = riders.filter((r) => !r.hasFinished);
  const cruiseSpeedMps = computePacelineCruiseSpeedMps(activeRiders, order);
  const wasRegroupOrLegacy =
    !prevState ||
    prevState.mode === 'regroup' ||
    activeRiders.some((r) => !r.chaingangPhase || r.chaingangPhase === 'REGROUP');

  const frontToBack = [...activeRiders].sort((a, b) => b.distance - a.distance);
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    r.pacelineState = undefined;
    r.pacelinePhase = undefined;
    r.pacelineQueueType = undefined;
    r.pacelineQueueIndex = undefined;
    r.pacelineFollowRiderId = undefined;
    r.pacelineRotationState = undefined;
    r.rotateOffStage = null;
    r.rotateOffTargetRiderId = null;
    r.rotatingTimer = 0;
    r.playerRotateOffTimer = 0;
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    r.groupRideRegroupActive = false;
    r.groupRideSplitTimerSec = 0;

    if (wasRegroupOrLegacy || !r.chaingangPhase || r.chaingangPhase === 'REGROUP') {
      r.chaingangPhase = 'ADVANCING';
      r.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
      r.pacelineLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
    } else {
      const targetLane = getDefaultLaneForPhase(r.chaingangPhase);
      r.chaingangLaneTargetM = targetLane;
      r.pacelineLaneTargetM = targetLane;
    }
  }

  const advList = frontToBack.filter((r) => r.chaingangPhase === 'ADVANCING');
  for (let i = 0; i < advList.length; i++) {
    advList[i].chaingangSlot = i;
    advList[i].targetRole = i === 0 ? 'pull' : 'draft';
  }
  const recList = frontToBack.filter((r) => r.chaingangPhase === 'RECOVERING');
  for (let i = 0; i < recList.length; i++) {
    recList[i].chaingangSlot = i;
    recList[i].targetRole = 'recover';
  }

  const nextState: GroupChaingangState = {
    style: 'paceline',
    mode: 'rolling',
    intensity: prevState?.intensity ?? CHAINGANG_DEFAULT_INTENSITY,
    pacelineOrder: order,
    pullTimerSec: 0,
    pullDurationSec: resolvedPullSec,
    pullLeaderId: advList[0]?.id,
    cruiseSpeedMps,
    halfWheelTimerSec: 0,
    halfWheelActive: false,
    playerCue: makeCue(
      'hold-wheel',
      `Drafting — ${getGroupRideOrderMeta(order).shortLabel}`,
      'neutral'
    ),
    smoothnessScore: prevState?.smoothnessScore ?? 100,
    rotationCount: prevState?.rotationCount ?? 0,
    regroupActive: false,
    splitTimerSec: 0,
    regroupOrderIds: undefined,
    regroupAligned: false,
    playerRegroupStatus: null,
  };

  for (let i = 0; i < groups.length; i++) {
    groups[i].pacelineState = undefined;
    groups[i].chaingangState = nextState;
  }

  return nextState;
}

/**
 * Allows the human player at the front of Training Paceline conveyor mode to peel off early
 * into CROSSING_TOP (resetting the pull timer for the next rider).
 */
export function triggerConveyorRotateOff(params: {
  riders: RiderState[];
  groups: PelotonGroup[];
  state?: GroupChaingangState;
}): { rotated: boolean; message: string; state?: GroupChaingangState } {
  const { riders, groups, state } = params;
  const activeRiders = riders.filter((r) => !r.hasFinished);
  const player = activeRiders.find((r) => r.isPlayer);
  if (!player) {
    return { rotated: false, message: 'No active player rider.' };
  }
  const advList = activeRiders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  if (advList.length < 2 || advList[0]?.id !== player.id) {
    return { rotated: false, message: 'Wait until you are on the front to rotate off.' };
  }

  player.chaingangPhase = 'CROSSING_TOP';
  player.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
  player.pacelineLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
  player.chaingangSlot = 0;
  player.targetRole = 'recover';

  const nextLeader = advList[1];
  const updatedState: GroupChaingangState | undefined = state
    ? {
        ...state,
        pullTimerSec: 0,
        pullLeaderId: nextLeader?.id,
        playerCue: makeCue('ease-off', 'Rotate Off — Drop Left', 'action'),
      }
    : undefined;
  if (updatedState) {
    for (let i = 0; i < groups.length; i++) {
      groups[i].chaingangState = updatedState;
    }
  }
  return {
    rotated: true,
    message: '🔄 Rotating off left — ease up and slot onto the back wheel.',
    state: updatedState,
  };
}

/**
 * Transitions the group into Chaingang [5] Regroup (single-file in current road order, front rider at 60% CP)
 * from either Paceline mode or rolling Chaingang mode without snapping any rider's distance or speed.
 */
export function enterChaingangRegroup(params: {
  riders: RiderState[];
  groups: PelotonGroup[];
  intensity: ChaingangIntensity;
  prevState?: GroupChaingangState | null;
}): GroupChaingangState {
  const { riders, groups, intensity, prevState } = params;
  const regroupOrderIds = computeChaingangRegroupOrderIds(riders);
  const slotById = new Map<string, number>(regroupOrderIds.map((id, idx) => [id, idx]));

  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    // Clear any transient Paceline rotation state cleanly
    r.pacelineState = undefined;
    r.pacelinePhase = undefined;
    r.pacelineQueueType = undefined;
    r.pacelineQueueIndex = undefined;
    r.pacelineFollowRiderId = undefined;
    r.pacelineRotationState = undefined;
    r.rotateOffStage = null;
    r.rotateOffTargetRiderId = null;
    r.rotatingTimer = 0;
    r.playerRotateOffTimer = 0;

    // Assign Regroup chaingang state preserving current road distance & speed
    r.chaingangPhase = 'REGROUP';
    r.chaingangSlot = slotById.get(r.id) ?? i;
    r.chaingangLaneTargetM = CHAINGANG_REGROUP_LINE_LANE_M;
    r.pacelineLaneTargetM = CHAINGANG_REGROUP_LINE_LANE_M;
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.groupRideRegroupActive = false;
    r.groupRideSplitTimerSec = 0;
    r.targetRole = (slotById.get(r.id) ?? i) === 0 ? 'pull' : 'draft';
  }

  for (let i = 0; i < groups.length; i++) {
    groups[i].pacelineState = undefined;
  }

  const seedState: GroupChaingangState = {
    style: 'chaingang',
    mode: 'regroup',
    intensity,
    cruiseSpeedMps: prevState?.cruiseSpeedMps ?? computeChaingangCruiseSpeedMps(riders, intensity),
    halfWheelTimerSec: 0,
    halfWheelActive: false,
    playerCue: makeCue('regroup-in-slot', 'Regrouping Single File — 60% CP', 'action'),
    smoothnessScore: prevState?.smoothnessScore ?? 100,
    rotationCount: prevState?.rotationCount ?? 0,
    regroupActive: false,
    splitTimerSec: 0,
    regroupOrderIds,
    regroupAligned: false,
    playerRegroupStatus: null,
  };

  const stepped = stepChaingangGroup({
    riders,
    groups,
    prevState: seedState,
    intensity,
    dtSeconds: 0,
  });

  for (let i = 0; i < groups.length; i++) {
    groups[i].chaingangState = stepped.state;
  }

  return stepped.state;
}

/**
 * Transitions from Chaingang [5] Regroup into active two-lane rotation ([6] Roll)
 * at the currently selected tempo preset without teleporting any rider.
 * Front-most rider peels left (CROSSING_TOP) while trailing riders shift right (ADVANCING) and roll through.
 */
export function launchChaingangRoll(params: {
  riders: RiderState[];
  groups: PelotonGroup[];
  intensity: ChaingangIntensity;
  prevState?: GroupChaingangState | null;
}): GroupChaingangState {
  const { riders, groups, intensity, prevState } = params;
  const activeRiders = riders.filter((r) => !r.hasFinished);
  const cruiseSpeedMps = computeChaingangCruiseSpeedMps(activeRiders, intensity);
  const frontToBack = [...activeRiders].sort((a, b) => b.distance - a.distance);

  for (let i = 0; i < frontToBack.length; i++) {
    const r = frontToBack[i];
    r.chaingangBottomGraceTimerSec = 0;
    r.chaingangHalfWheelWarned = false;
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    r.groupRideRegroupActive = false;
    r.groupRideSplitTimerSec = 0;

    if (i === 0 && frontToBack.length >= 2) {
      // Front rider immediately peels left into recovering line so #2 rolls through cleanly
      r.chaingangPhase = 'CROSSING_TOP';
      r.chaingangSlot = 0;
      r.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
      r.pacelineLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
      r.targetRole = 'recover';
    } else {
      r.chaingangPhase = 'ADVANCING';
      r.chaingangSlot = frontToBack.length >= 2 ? i - 1 : 0;
      r.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
      r.pacelineLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
      r.targetRole = r.chaingangSlot === 0 ? 'pull' : 'draft';
    }
  }

  const player = activeRiders.find((r) => r.isPlayer);
  const initialCue =
    player?.chaingangPhase === 'CROSSING_TOP'
      ? makeCue('ease-off', 'Ease Off — Drop Left', 'action')
      : makeCue('roll-through', 'Roll Through — Match Fast Line', 'action');

  const nextState: GroupChaingangState = {
    style: 'chaingang',
    mode: 'rolling',
    intensity,
    cruiseSpeedMps,
    halfWheelTimerSec: 0,
    halfWheelActive: false,
    playerCue: initialCue,
    smoothnessScore: prevState?.smoothnessScore ?? 100,
    rotationCount: prevState?.rotationCount ?? 0,
    regroupActive: false,
    splitTimerSec: 0,
    regroupOrderIds: undefined,
    regroupAligned: false,
    playerRegroupStatus: null,
  };

  for (let i = 0; i < groups.length; i++) {
    groups[i].chaingangState = nextState;
  }

  return nextState;
}

/**
 * Cleanly exits Chaingang mode back to standard single-line Training Paceline mode
 * without snapping rider positions or speeds.
 */
export function exitChaingangToPaceline(
  riders: RiderState[],
  groups: PelotonGroup[]
): void {
  for (let i = 0; i < riders.length; i++) {
    const r = riders[i];
    r.chaingangPhase = undefined;
    r.chaingangSlot = undefined;
    r.chaingangLaneTargetM = undefined;
    r.chaingangBottomGraceTimerSec = undefined;
    r.chaingangHalfWheelWarned = undefined;
    r.chaingangCruiseSpeedMps = undefined;
    r.groupRideRegroupActive = false;
    r.groupRideSplitTimerSec = 0;
    r.pacelineLaneTargetM = 0;
    r.pacelineState = undefined;
    r.pacelinePhase = undefined;
    r.pacelineQueueType = undefined;
    r.pacelineQueueIndex = undefined;
    r.pacelineFollowRiderId = undefined;
    r.pacelineRotationState = undefined;
    r.rotateOffStage = null;
    r.rotateOffTargetRiderId = null;
    r.rotatingTimer = 0;
    r.playerRotateOffTimer = 0;
  }
  for (let i = 0; i < groups.length; i++) {
    groups[i].chaingangState = undefined;
    groups[i].pacelineState = undefined;
  }
}

export interface ChaingangStepResult {
  state: GroupChaingangState;
  justStartedRegroup: boolean;
  justResolvedRegroup: boolean;
  halfWheelHoldActive: boolean;
  playerBottomGraceActive: boolean;
}

/**
 * Advances either the commanded single-file [5] Regroup lineup OR the continuous
 * position- & speed-delta-driven two-lane chaingang conveyor belt.
 */
export function stepChaingangGroup(params: {
  riders: RiderState[];
  groups: PelotonGroup[];
  prevState?: GroupChaingangState;
  intensity: ChaingangIntensity;
  dtSeconds: number;
  style?: TrainingStyle;
  pacelineOrder?: TeamOrder;
  pullDurationSec?: number;
  targetPctCpOverride?: number;
}): ChaingangStepResult {
  const {
    riders,
    groups,
    prevState,
    intensity,
    dtSeconds,
    style: styleOverride,
    pacelineOrder: pacelineOrderOverride,
    pullDurationSec: pullDurationOverride,
    targetPctCpOverride,
  } = params;
  const dt = Math.max(0, Math.min(0.25, Number.isFinite(dtSeconds) ? dtSeconds : 0));

  const resolvedStyle: TrainingStyle =
    styleOverride ?? prevState?.style ?? 'chaingang';
  const isPaceline = resolvedStyle === 'paceline';
  const resolvedPacelineOrder: TeamOrder =
    pacelineOrderOverride ?? prevState?.pacelineOrder ?? GROUP_RIDE_DEFAULT_ORDER;
  const resolvedPullDurationSec = clampGroupRidePullDuration(
    pullDurationOverride ?? prevState?.pullDurationSec ?? GROUP_RIDE_PULL_DURATION_SEC
  );

  const resolvedMode: ChaingangMode =
    prevState?.mode ??
    (!isPaceline && riders.some((r) => !r.hasFinished && r.chaingangPhase === 'REGROUP')
      ? 'regroup'
      : 'rolling');

  const baseState: GroupChaingangState = prevState
    ? {
        ...prevState,
        style: resolvedStyle,
        mode: resolvedMode,
        intensity,
        pacelineOrder: isPaceline ? resolvedPacelineOrder : prevState.pacelineOrder,
        pullDurationSec: isPaceline ? resolvedPullDurationSec : prevState.pullDurationSec,
      }
    : {
        style: resolvedStyle,
        mode: resolvedMode,
        intensity,
        pacelineOrder: isPaceline ? resolvedPacelineOrder : undefined,
        pullTimerSec: isPaceline ? 0 : undefined,
        pullDurationSec: isPaceline ? resolvedPullDurationSec : undefined,
        pullLeaderId: undefined,
        cruiseSpeedMps: isPaceline
          ? computePacelineCruiseSpeedMps(riders, resolvedPacelineOrder)
          : computeChaingangCruiseSpeedMps(riders, intensity),
        halfWheelTimerSec: 0,
        halfWheelActive: false,
        playerCue: makeCue('hold-wheel', 'Hold Wheel — Smooth Tempo', 'neutral'),
        smoothnessScore: 100,
        rotationCount: 0,
        regroupActive: false,
        splitTimerSec: 0,
        regroupOrderIds: undefined,
        regroupAligned: false,
        playerRegroupStatus: null,
      };

  const activeRiders = riders.filter((r) => !r.hasFinished);
  if (activeRiders.length === 0) {
    return {
      state: baseState,
      justStartedRegroup: false,
      justResolvedRegroup: false,
      halfWheelHoldActive: false,
      playerBottomGraceActive: false,
    };
  }

  // =========================================================================
  // COMMANDED [5] REGROUP MODE: Single-file line in current road order at 60% CP
  // Holds indefinitely until player explicitly triggers [6] Roll.
  // =========================================================================
  if (baseState.mode === 'regroup') {
    const regroupOrderIds = computeChaingangRegroupOrderIds(
      activeRiders,
      baseState.regroupOrderIds
    );
    const riderById = new Map(activeRiders.map((r) => [r.id, r]));
    const slotById = new Map<string, number>(regroupOrderIds.map((id, idx) => [id, idx]));

    const leaderRider = riderById.get(regroupOrderIds[0]);
    const targetLeaderSpeed = computeChaingangRegroupLeaderSpeedMps(leaderRider);
    const cruiseAlpha = dt > 0 ? 1 - Math.exp(-dt * 1.4) : 1;
    const cruiseSpeedMps =
      baseState.cruiseSpeedMps > 0
        ? baseState.cruiseSpeedMps + (targetLeaderSpeed - baseState.cruiseSpeedMps) * cruiseAlpha
        : targetLeaderSpeed;

    // Merge cleanly onto single-file centerline (0.0m), holding gentle side clearance only while overlapping
    for (let i = 0; i < activeRiders.length; i++) {
      const r = activeRiders[i];
      const mySlot = slotById.get(r.id) ?? i;
      r.chaingangPhase = 'REGROUP';
      r.chaingangSlot = mySlot;
      r.chaingangCruiseSpeedMps = cruiseSpeedMps;
      r.chaingangBottomGraceTimerSec = 0;
      r.chaingangHalfWheelWarned = false;
      r.groupRideSplitTimerSec = 0;
      r.groupRideRegroupActive = false;
      r.targetRole = mySlot === 0 ? 'pull' : 'draft';

      let targetLaneM = CHAINGANG_REGROUP_LINE_LANE_M;
      if (mySlot > 0) {
        const ahead = riderById.get(regroupOrderIds[mySlot - 1]);
        if (ahead) {
          const dx = ahead.distance - r.distance;
          if (dx >= -0.25 && dx < CHAINGANG_BIKE_LENGTH_M + 0.1) {
            // Still overlapping longitudinally from two-lane formation -> hold side until clear
            const curM = Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
            const otherM = Number.isFinite(ahead.lane3dM) ? ahead.lane3dM : 0;
            const side = curM - otherM >= 0 ? 1 : -1;
            targetLaneM = side * Math.min(CHAINGANG_REGROUP_PASS_LANE_M, 0.65);
          }
        }
      }

      r.chaingangLaneTargetM = targetLaneM;
      r.pacelineLaneTargetM = targetLaneM;
      if (dt > 0) {
        const steerAlpha = 1 - Math.exp(-dt * 4.5);
        const curM = Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
        r.lane3dM = curM + (targetLaneM - curM) * steerAlpha;
      }
    }

    // Check whether the single-file lineup is cleanly aligned from front to back
    let regroupAligned = regroupOrderIds.length > 0;
    for (let i = 1; i < regroupOrderIds.length; i++) {
      const ahead = riderById.get(regroupOrderIds[i - 1]);
      const behind = riderById.get(regroupOrderIds[i]);
      if (!ahead || !behind) continue;
      const gap = ahead.distance - behind.distance;
      if (gap < 0.7 || gap > CHAINGANG_ADVANCING_CENTER_SPACING_M + 3.2) {
        regroupAligned = false;
        break;
      }
    }

    // Build explicit player slot & trainer guidance status
    const player = activeRiders.find((r) => r.isPlayer);
    let playerRegroupStatus: ChaingangPlayerRegroupStatus | null = null;
    let playerCue: ChaingangCue = regroupAligned
      ? makeCue('regroup-in-slot', 'Regroup Lined Up (60% CP) — Press [6] Roll', 'action')
      : makeCue('regroup-in-slot', 'Regrouping Single File (60% CP)', 'neutral');

    if (player) {
      const playerSlotIdx = slotById.get(player.id) ?? 0;
      const slotNumber = playerSlotIdx + 1;
      const totalRiders = regroupOrderIds.length;
      const aheadRider = playerSlotIdx > 0 ? riderById.get(regroupOrderIds[playerSlotIdx - 1]) : undefined;
      const behindRider =
        playerSlotIdx + 1 < regroupOrderIds.length
          ? riderById.get(regroupOrderIds[playerSlotIdx + 1])
          : undefined;
      const isTrainerControlled = isChaingangRiderHumanControlled(player);
      const leaderTargetWatts = Math.round(
        (Number.isFinite(player.criticalPower) && player.criticalPower > 0 ? player.criticalPower : 360) *
          CHAINGANG_REGROUP_LEADER_CP_RATIO
      );

      let gapErrorM = 0;
      let alignment: ChaingangPlayerRegroupStatus['alignment'] = 'in-slot';

      if (playerSlotIdx === 0) {
        const frontMost = activeRiders.reduce((best, r) => (r.distance > best.distance ? r : best), player);
        const behindFrontM = frontMost.distance - player.distance;
        if (behindFrontM > 1.5) {
          gapErrorM = behindFrontM;
          alignment = 'move-up';
        } else {
          gapErrorM = 0;
          alignment = 'lead-front';
        }
      } else if (aheadRider) {
        const idealDist = aheadRider.distance - CHAINGANG_ADVANCING_CENTER_SPACING_M;
        gapErrorM = idealDist - player.distance; // >0: behind target, <0: ahead of target
        if (gapErrorM > CHAINGANG_REGROUP_SLOT_TOLERANCE_M) {
          alignment = 'move-up';
        } else if (gapErrorM < -CHAINGANG_REGROUP_SLOT_TOLERANCE_M) {
          alignment = 'ease-back';
        } else {
          alignment = 'in-slot';
        }
      }

      playerRegroupStatus = {
        slotNumber,
        totalRiders,
        aheadRiderId: aheadRider?.id ?? null,
        aheadRiderName: aheadRider ? getRiderLastName(aheadRider.name) : null,
        behindRiderId: behindRider?.id ?? null,
        behindRiderName: behindRider ? getRiderLastName(behindRider.name) : null,
        gapErrorM,
        leaderTargetWatts,
        alignment,
        isTrainerControlled,
      };

      if (isTrainerControlled) {
        if (alignment === 'lead-front') {
          playerCue = makeCue(
            'regroup-lead',
            `Regroup #1 (Front) — Lead 60% CP (~${leaderTargetWatts}W)`,
            'action'
          );
        } else if (alignment === 'move-up') {
          const distLabel = `+${Math.max(1, Math.round(gapErrorM))}m`;
          playerCue = makeCue(
            'regroup-move-up',
            playerSlotIdx === 0
              ? `Regroup #1 — Move Up to Front (${distLabel})`
              : `Regroup #${slotNumber} — Move Up behind ${playerRegroupStatus.aheadRiderName} (${distLabel})`,
            'action'
          );
        } else if (alignment === 'ease-back') {
          const distLabel = `-${Math.max(1, Math.round(Math.abs(gapErrorM)))}m`;
          playerCue = makeCue(
            'regroup-ease-back',
            `Regroup #${slotNumber} — Ease Back behind ${playerRegroupStatus.aheadRiderName} (${distLabel})`,
            'warning'
          );
        } else {
          playerCue = makeCue(
            'regroup-in-slot',
            `Regroup #${slotNumber} — In Slot behind ${playerRegroupStatus.aheadRiderName}`,
            'neutral'
          );
        }
      } else if (regroupAligned) {
        playerCue = makeCue(
          'regroup-in-slot',
          `Regroup #${slotNumber}/${totalRiders} Ready (60% CP) — Press [6] Roll`,
          'action'
        );
      } else {
        playerCue = makeCue(
          'regroup-in-slot',
          playerSlotIdx === 0
            ? `Regroup #1/${totalRiders} — Leading Single File (60% CP)`
            : `Regroup #${slotNumber}/${totalRiders} — Slotting behind ${playerRegroupStatus.aheadRiderName}`,
          'neutral'
        );
      }
    }

    return {
      state: {
        ...baseState,
        style: baseState.style ?? resolvedStyle,
        mode: 'regroup',
        intensity,
        pacelineOrder: baseState.pacelineOrder,
        pullTimerSec: baseState.pullTimerSec,
        pullDurationSec: baseState.pullDurationSec,
        pullLeaderId: baseState.pullLeaderId,
        targetPctCpOverride:
          typeof targetPctCpOverride === 'number' && Number.isFinite(targetPctCpOverride)
            ? targetPctCpOverride
            : baseState.targetPctCpOverride,
        cruiseSpeedMps,
        halfWheelTimerSec: 0,
        halfWheelActive: false,
        playerCue,
        smoothnessScore: baseState.smoothnessScore,
        rotationCount: baseState.rotationCount,
        regroupActive: false,
        splitTimerSec: 0,
        regroupOrderIds,
        regroupAligned,
        playerRegroupStatus,
      },
      justStartedRegroup: false,
      justResolvedRegroup: false,
      halfWheelHoldActive: false,
      playerBottomGraceActive: false,
    };
  }

  // =========================================================================
  // ROLLING CHAINGANG MODE: Continuous two-lane through-and-off conveyor belt
  // =========================================================================

  // Compute live terrain-adjusted cruise speed smoothed gently so gradient ripples stay buttery
  const targetCruise = isPaceline
    ? computePacelineCruiseSpeedMps(
        activeRiders,
        resolvedPacelineOrder,
        undefined,
        targetPctCpOverride
      )
    : computeChaingangCruiseSpeedMps(activeRiders, intensity);
  const cruiseAlpha = dt > 0 ? 1 - Math.exp(-dt * 0.45) : 1;
  const cruiseSpeedMps =
    baseState.cruiseSpeedMps > 0
      ? baseState.cruiseSpeedMps + (targetCruise - baseState.cruiseSpeedMps) * cruiseAlpha
      : targetCruise;

  // Ensure every active rider has valid rolling chaingang fields
  for (let i = 0; i < activeRiders.length; i++) {
    const r = activeRiders[i];
    if (!r.chaingangPhase || r.chaingangPhase === 'REGROUP') {
      r.chaingangPhase = 'ADVANCING';
    }
    if (typeof r.chaingangLaneTargetM !== 'number') {
      r.chaingangLaneTargetM = getDefaultLaneForPhase(r.chaingangPhase);
    }
    r.chaingangCruiseSpeedMps = cruiseSpeedMps;
    if ((r.chaingangBottomGraceTimerSec ?? 0) > 0 && dt > 0) {
      r.chaingangBottomGraceTimerSec = Math.max(
        0,
        (r.chaingangBottomGraceTimerSec ?? 0) - dt
      );
    }
  }

  // Partition into advancing (+0.55 side) & recovering (-0.55 side) lines ordered front-to-back
  const advList = activeRiders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const topCrossingList = activeRiders
    .filter((r) => r.chaingangPhase === 'CROSSING_TOP')
    .sort((a, b) => b.distance - a.distance);
  const recList = activeRiders
    .filter((r) => r.chaingangPhase === 'RECOVERING')
    .sort((a, b) => b.distance - a.distance);
  const botCrossingList = activeRiders
    .filter((r) => r.chaingangPhase === 'CROSSING_BOTTOM')
    .sort((a, b) => b.distance - a.distance);

  // Assign slot indices inside each lane
  for (let i = 0; i < advList.length; i++) {
    advList[i].chaingangSlot = i;
  }
  for (let i = 0; i < recList.length; i++) {
    recList[i].chaingangSlot = i;
  }

  // 1. Check >3m separation / >1 active group for >20s Gentle Regroup
  let activeGroupCount = 0;
  const riderById = new Map(activeRiders.map((r) => [r.id, r]));
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].riderIds.some((id) => riderById.has(id))) {
      activeGroupCount++;
    }
  }
  const sortedAll = [...activeRiders].sort((a, b) => b.distance - a.distance);
  let maxNeighborGapM = 0;
  for (let i = 1; i < sortedAll.length; i++) {
    const gap = Math.max(0, sortedAll[i - 1].distance - sortedAll[i].distance - CHAINGANG_BIKE_LENGTH_M);
    if (gap > maxNeighborGapM) maxNeighborGapM = gap;
  }

  const isSeparated =
    activeGroupCount > 1 || maxNeighborGapM > CHAINGANG_REGROUP_SPLIT_GAP_M;
  const wasRegroupActive = baseState.regroupActive;
  let splitTimerSec = baseState.splitTimerSec;
  let regroupActive = baseState.regroupActive;

  if (isSeparated) {
    if (dt > 0) splitTimerSec += dt;
    if (splitTimerSec > CHAINGANG_REGROUP_DELAY_SEC) {
      regroupActive = true;
    }
  } else {
    splitTimerSec = 0;
    regroupActive = false;
  }

  for (let i = 0; i < riders.length; i++) {
    riders[i].groupRideSplitTimerSec = splitTimerSec;
    riders[i].groupRideRegroupActive = regroupActive;
  }

  let rotationCount = baseState.rotationCount;

  // 2. State Transitions (disabled during regroup wait only if single line, otherwise continue smoothly)
  // 2a. CROSSING_TOP -> RECOVERING once settled laterally left OR passed by new advancing leader
  const effAdvLead = advList[0];
  for (let i = 0; i < topCrossingList.length; i++) {
    const r = topCrossingList[i];
    const latM = typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
    const settledLeft = latM <= CHAINGANG_RECOVERING_LANE_M + 0.28;
    const passedByNewLeader = Boolean(effAdvLead && effAdvLead.distance >= r.distance + 0.35);
    if (settledLeft || passedByNewLeader) {
      r.chaingangPhase = 'RECOVERING';
      r.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
    }
  }

  // 2b. CROSSING_BOTTOM -> ADVANCING once settled laterally right OR latched cleanly behind advancing tail
  const effAdvTail = advList[advList.length - 1];
  for (let i = 0; i < botCrossingList.length; i++) {
    const r = botCrossingList[i];
    const latM = typeof r.lane3dM === 'number' && Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
    const settledRight = latM >= CHAINGANG_ADVANCING_LANE_M - 0.22;
    const behindTail = Boolean(
      effAdvTail &&
        r.distance <= effAdvTail.distance - CHAINGANG_BIKE_LENGTH_M &&
        latM >= CHAINGANG_ADVANCING_LANE_M - 0.25
    );
    if (settledRight || behindTail || advList.length === 0) {
      r.chaingangPhase = 'ADVANCING';
      r.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
      rotationCount++;
    }
  }

  // Refresh sorted lane lists after completions
  const advNow = activeRiders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const recAndTopNow = activeRiders
    .filter((r) => r.chaingangPhase === 'RECOVERING' || r.chaingangPhase === 'CROSSING_TOP')
    .sort((a, b) => b.distance - a.distance);
  const recNow = activeRiders
    .filter((r) => r.chaingangPhase === 'RECOVERING')
    .sort((a, b) => b.distance - a.distance);

  // 2c. ADVANCING[0] -> CROSSING_TOP
  // - Chaingang: immediate roll-off when rear wheel clears leading recovering front wheel (0.0m extra gap)
  // - Training Paceline: hold front pull for adjustable pullDurationSec before peeling off left
  let pullTimerSec = isPaceline ? (baseState.pullTimerSec ?? 0) : 0;
  let pullLeaderId = isPaceline ? advNow[0]?.id : undefined;

  if (isPaceline) {
    const pacelineOrderMeta = getGroupRideOrderMeta(resolvedPacelineOrder);
    const activePlayerForPause = activeRiders.find((r) => r.isPlayer);
    const warmupPlayerStopped = Boolean(
      pacelineOrderMeta.matchPlayerSpeed &&
        activePlayerForPause &&
        isChaingangRiderHumanControlled(activePlayerForPause) &&
        activePlayerForPause.speed <= 1.85 &&
        (activePlayerForPause.power ?? 0) < 10
    );
    if (!advNow[0]) {
      pullTimerSec = 0;
      pullLeaderId = undefined;
    } else if (baseState.pullLeaderId && baseState.pullLeaderId !== advNow[0].id) {
      pullTimerSec = 0;
      pullLeaderId = advNow[0].id;
    } else if (!warmupPlayerStopped && !regroupActive && dt > 0) {
      pullTimerSec += dt;
      pullLeaderId = advNow[0].id;
    }
  }

  if (advNow.length >= 2) {
    const advLead = advNow[0];
    const recLead = recAndTopNow[0];
    if (isPaceline) {
      const leftLaneClear = recLead
        ? advLead.distance - recLead.distance >= CHAINGANG_BIKE_LENGTH_M
        : true;
      if (pullTimerSec >= resolvedPullDurationSec && leftLaneClear) {
        advLead.chaingangPhase = 'CROSSING_TOP';
        advLead.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
        advLead.chaingangSlot = 0;
        pullTimerSec = 0;
        pullLeaderId = advNow[1]?.id;
      }
    } else {
      const shouldPeel = recLead
        ? advLead.distance - recLead.distance >= CHAINGANG_TOP_CENTER_CLEARANCE_M
        : advLead.distance - advNow[1].distance >= CHAINGANG_BIKE_LENGTH_M;
      if (shouldPeel) {
        advLead.chaingangPhase = 'CROSSING_TOP';
        advLead.chaingangLaneTargetM = CHAINGANG_RECOVERING_LANE_M;
        advLead.chaingangSlot = 0;
      }
    }
  }

  // 2d. Last RECOVERING rider -> CROSSING_BOTTOM when advancing tail is within 1.5m of passing
  // Only one rider transitions at the bottom at a time so riders latch cleanly onto each new advancing tail.
  const advAfterTop = activeRiders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const activeBottomCrossingCount = activeRiders.filter(
    (r) => r.chaingangPhase === 'CROSSING_BOTTOM'
  ).length;
  if (activeBottomCrossingCount === 0 && recNow.length >= 1 && advAfterTop.length >= 1) {
    const recTail = recNow[recNow.length - 1];
    const advTail = advAfterTop[advAfterTop.length - 1];
    const distAheadOfAdvTail = recTail.distance - advTail.distance;
    if (distAheadOfAdvTail <= CHAINGANG_BOTTOM_TRIGGER_M) {
      recTail.chaingangPhase = 'CROSSING_BOTTOM';
      recTail.chaingangLaneTargetM = CHAINGANG_ADVANCING_LANE_M;
      recTail.chaingangBottomGraceTimerSec = CHAINGANG_BOTTOM_GRACE_SEC;
    }
  }

  // Sync final slots, lane targets, and Auto-Lateral Assist lane3dM for all riders
  const finalAdv = activeRiders
    .filter((r) => r.chaingangPhase === 'ADVANCING')
    .sort((a, b) => b.distance - a.distance);
  const finalRec = activeRiders
    .filter((r) => r.chaingangPhase === 'RECOVERING')
    .sort((a, b) => b.distance - a.distance);

  for (let i = 0; i < finalAdv.length; i++) {
    finalAdv[i].chaingangSlot = i;
  }
  for (let i = 0; i < finalRec.length; i++) {
    finalRec[i].chaingangSlot = i;
  }

  const finalAdvTail = finalAdv[finalAdv.length - 1];
  for (let i = 0; i < activeRiders.length; i++) {
    const r = activeRiders[i];
    const targetM = getDefaultLaneForPhase(r.chaingangPhase || 'ADVANCING');
    r.chaingangLaneTargetM = targetM;
    let effectiveSteerM = targetM;
    if (
      r.chaingangPhase === 'CROSSING_BOTTOM' &&
      finalAdvTail &&
      finalAdvTail.distance - r.distance < CHAINGANG_BIKE_LENGTH_M
    ) {
      // Hold safely in the left lane while spinning up until advTail's rear wheel clears our nose
      effectiveSteerM = CHAINGANG_RECOVERING_LANE_M;
      r.chaingangBottomGraceTimerSec = CHAINGANG_BOTTOM_GRACE_SEC;
    }
    r.pacelineLaneTargetM = effectiveSteerM;
    if (dt > 0) {
      const steerAlpha = 1 - Math.exp(-dt * 4.5);
      const curM = Number.isFinite(r.lane3dM) ? r.lane3dM : 0;
      r.lane3dM = curM + (effectiveSteerM - curM) * steerAlpha;
    }
  }

  // 3. Human Player Half-Wheeling Discipline & Bottom Grace
  const player = activeRiders.find((r) => r.isPlayer);
  let halfWheelTimerSec = baseState.halfWheelTimerSec;
  let halfWheelActive = false;

  if (player) {
    const playerAtFront =
      (player.chaingangPhase === 'ADVANCING' && (player.chaingangSlot ?? 99) === 0) ||
      player.chaingangPhase === 'CROSSING_TOP' ||
      (sortedAll[0]?.id === player.id);
    const speedSurplusMps = player.speed - cruiseSpeedMps;
    if (!regroupActive && playerAtFront && speedSurplusMps > CHAINGANG_HALF_WHEEL_SURGE_MPS) {
      halfWheelActive = true;
      if (dt > 0) {
        halfWheelTimerSec = Math.min(10, halfWheelTimerSec + dt);
      }
    } else if (dt > 0) {
      halfWheelTimerSec = Math.max(0, halfWheelTimerSec - dt * 1.5);
    }
  } else {
    halfWheelTimerSec = 0;
  }

  // AI holds disciplined groupCruiseSpeed for 2.5s before accelerating to chase half-wheeling surges
  const halfWheelHoldActive = halfWheelActive && halfWheelTimerSec <= CHAINGANG_HALF_WHEEL_HOLD_SEC;

  // 4. Compute Minimalist Player Action Cue
  let playerCue: ChaingangCue = makeCue('hold-wheel', 'Hold Wheel — Smooth Tempo', 'neutral');
  if (regroupActive) {
    playerCue = makeCue('regrouping', 'Regrouping — Group Easing', 'urgent');
  } else if (halfWheelActive) {
    playerCue = makeCue('half-wheeling', 'Ease Up — Half-Wheeling', 'warning');
  } else if (player) {
    const phase = player.chaingangPhase || 'ADVANCING';
    if (phase === 'CROSSING_TOP') {
      playerCue = makeCue(
        'ease-off',
        isPaceline ? 'Rotate Off — Drop Left' : 'Ease Off — Drop Left',
        'action'
      );
    } else if (phase === 'CROSSING_BOTTOM') {
      playerCue = makeCue('jump-on', 'Jump On — Match Fast Line', 'action');
    } else if (phase === 'RECOVERING') {
      const isLastRec =
        finalRec.length > 0 && finalRec[finalRec.length - 1].id === player.id;
      const tail = finalAdv[finalAdv.length - 1];
      const gapToTail = tail ? player.distance - tail.distance : 99;
      // Closing delta = 2 * 1.5 km/h = 0.8333 m/s -> 1.5s early = 1.25m before 1.5m trigger = 2.75m
      const earlyTriggerDist =
        CHAINGANG_BOTTOM_TRIGGER_M +
        CHAINGANG_EARLY_JUMP_CUE_SEC * (2 * CHAINGANG_SPEED_DELTA_MPS);
      if (isLastRec && gapToTail <= earlyTriggerDist) {
        playerCue = makeCue('jump-on', 'Jump On — Tail Approaching', 'action');
      } else {
        playerCue = makeCue('ease-off', 'Ease Off — Recover Left', 'neutral');
      }
    } else {
      // ADVANCING
      if ((player.chaingangSlot ?? 99) === 0) {
        if (isPaceline) {
          const secsLeft = Math.max(0, Math.ceil(resolvedPullDurationSec - pullTimerSec));
          const orderMeta = getGroupRideOrderMeta(resolvedPacelineOrder);
          playerCue = makeCue(
            'roll-through',
            `Pulling — ${secsLeft}s left (${orderMeta.shortLabel})`,
            'action'
          );
        } else {
          playerCue = makeCue('roll-through', 'Roll Through — Clear Nose', 'action');
        }
      } else {
        playerCue = isPaceline
          ? makeCue(
              'hold-wheel',
              `Drafting — Hold Wheel (${getGroupRideOrderMeta(resolvedPacelineOrder).shortLabel})`,
              'neutral'
            )
          : makeCue('roll-through', 'Roll Through — Fast Line', 'neutral');
      }
    }
  }

  // 5. Compute Live Smoothness Score (0..100%)
  let smoothnessScore = baseState.smoothnessScore;
  if (player && dt > 0) {
    let instantQuality = 100;
    if (halfWheelActive) {
      instantQuality -= 35;
    }
    if (regroupActive) {
      // Penalize only if player was separated off the back
      const leaderDist = sortedAll[0]?.distance ?? player.distance;
      if (leaderDist - player.distance > CHAINGANG_REGROUP_SPLIT_GAP_M + 1.0) {
        instantQuality -= 35;
      }
    }
    const phase = player.chaingangPhase || 'ADVANCING';
    if (phase === 'ADVANCING' && (player.chaingangSlot ?? 0) > 0) {
      const slotIdx = player.chaingangSlot ?? 1;
      const ahead = finalAdv[slotIdx - 1];
      if (ahead) {
        const tireGap = Math.max(0, ahead.distance - player.distance - CHAINGANG_BIKE_LENGTH_M);
        if (tireGap > 2.2 && (player.chaingangBottomGraceTimerSec ?? 0) <= 0) {
          instantQuality -= Math.min(35, (tireGap - 2.2) * 10);
        }
      }
    } else if (phase === 'CROSSING_BOTTOM' && (player.chaingangBottomGraceTimerSec ?? 0) <= 0) {
      const tail = finalAdv[finalAdv.length - 1];
      if (tail) {
        const gapBehind = Math.max(0, tail.distance - player.distance - CHAINGANG_BIKE_LENGTH_M);
        if (gapBehind > 2.2) {
          instantQuality -= Math.min(30, (gapBehind - 2.2) * 10);
        }
      }
    }
    instantQuality = Math.max(0, Math.min(100, instantQuality));
    const emaAlpha = 1 - Math.exp(-dt / 18.0);
    smoothnessScore = Math.max(
      0,
      Math.min(100, smoothnessScore + (instantQuality - smoothnessScore) * emaAlpha)
    );
  }

  return {
    state: {
      style: resolvedStyle,
      mode: 'rolling',
      intensity,
      pacelineOrder: isPaceline ? resolvedPacelineOrder : undefined,
      pullTimerSec: isPaceline ? pullTimerSec : undefined,
      pullDurationSec: isPaceline ? resolvedPullDurationSec : undefined,
      pullLeaderId: isPaceline ? pullLeaderId : undefined,
      targetPctCpOverride:
        typeof targetPctCpOverride === 'number' && Number.isFinite(targetPctCpOverride)
          ? targetPctCpOverride
          : undefined,
      cruiseSpeedMps,
      halfWheelTimerSec,
      halfWheelActive,
      playerCue,
      smoothnessScore,
      rotationCount,
      regroupActive,
      splitTimerSec,
      regroupOrderIds: undefined,
      regroupAligned: false,
      playerRegroupStatus: null,
    },
    justStartedRegroup: !wasRegroupActive && regroupActive,
    justResolvedRegroup: wasRegroupActive && !regroupActive,
    halfWheelHoldActive,
    playerBottomGraceActive: Boolean((player?.chaingangBottomGraceTimerSec ?? 0) > 0),
  };
}

/**
 * Helper used during computeRealistic3DDraft to check if a player in CROSSING_BOTTOM
 * or immediately latching onto the advancing tail qualifies for the 2.0s extended draft grace window.
 */
export function computeChaingangBottomGraceDraftFloor(
  self: RiderState,
  allRiders: ReadonlyArray<RiderState>
): number {
  if (
    self.raceMode !== 'group-ride' ||
    !self.chaingangPhase ||
    (self.chaingangBottomGraceTimerSec ?? 0) <= 0
  ) {
    return 0;
  }
  const selfDist =
    typeof self.dist3dM === 'number' && Number.isFinite(self.dist3dM)
      ? self.dist3dM
      : self.distance;
  // Find nearest advancing rider ahead within 3.0m (center-to-center <= BIKE_LENGTH + 3.0)
  let nearestAheadGapM = Infinity;
  for (let i = 0; i < allRiders.length; i++) {
    const other = allRiders[i];
    if (other.id === self.id || other.hasFinished) continue;
    if (other.chaingangPhase !== 'ADVANCING') continue;
    const otherDist =
      typeof other.dist3dM === 'number' && Number.isFinite(other.dist3dM)
        ? other.dist3dM
        : other.distance;
    const gapM = otherDist - selfDist - CHAINGANG_BIKE_LENGTH_M;
    if (gapM >= -0.3 && gapM <= CHAINGANG_BOTTOM_GRACE_MAX_DIST_M && gapM < nearestAheadGapM) {
      nearestAheadGapM = gapM;
    }
  }
  if (!Number.isFinite(nearestAheadGapM)) return 0;
  return CHAINGANG_BOTTOM_GRACE_MIN_DRAFT;
}
