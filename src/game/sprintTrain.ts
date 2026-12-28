/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BIKE_LENGTH,
  calculateRequiredPowerForSpeed,
  calculateSprintPower,
  computeDynamicSprintLaunchDistance,
} from './physics.ts';
import {
  AeroPosture,
  CourseBanner,
  CourseRoute,
  PelotonGroup,
  RiderState,
  SprintTrainCoordinatorState,
  SprintTrainMode,
  SprintTrainPhase,
  SprintTrainRiderStatus,
  SprintTrainTargetKind,
  TacticalRole,
  TrainAnchor,
} from './types.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';
import { resolveRouteBanners, SPRINT_BANNER_POINTS } from './stageRace.ts';

export interface VirtualLaneCorridor {
  index: number;
  normX: number; // -1..+1 normalized road lateral corridor coordinate
  label: string;
}

export const SPRINT_TRAIN_CORRIDORS_4: readonly VirtualLaneCorridor[] = [
  { index: 0, normX: -0.78, label: 'Far Left' },
  { index: 1, normX: -0.26, label: 'Center-Left' },
  { index: 2, normX: 0.26, label: 'Center-Right' },
  { index: 3, normX: 0.78, label: 'Far Right' },
];

export const SPRINT_TRAIN_CORRIDORS_3: readonly VirtualLaneCorridor[] = [
  { index: 0, normX: -0.72, label: 'Far Left' },
  { index: 1, normX: 0.0, label: 'Center' },
  { index: 2, normX: 0.72, label: 'Far Right' },
];

export const SPRINT_TRAIN_RIDER_SPACING_M = 2.15;
export const SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M = Math.max(0.35, SPRINT_TRAIN_RIDER_SPACING_M - BIKE_LENGTH);
export const SPRINT_TRAIN_HUD_UNLOCK_METERS = 10000; // Leader commands available inside final 10km (8-10km)
export const SPRINT_TRAIN_BANNER_HUD_UNLOCK_METERS = 5000; // Mid-race Sprint Train unlocks within 5km of an intermediate Sprint Banner
export const SPRINT_TRAIN_WHEEL_SURF_START_METERS = 3000; // Solo sprinters wheel-surf inside final 3km (or 6km when a train is PULLING)
export const SPRINT_TRAIN_PULL_WHEEL_SURF_START_METERS = 6000; // Immediate rival wheel-surfing when any train pulls inside 6km
export const SPRINT_TRAIN_BANNER_WHEEL_SURF_START_METERS = 2500; // Mid-race banner solo sprinter wheel-surf window
export const SPRINT_TRAIN_BANNER_PULL_WHEEL_SURF_START_METERS = 4000; // Mid-race banner reactive wheel-surf window when a train pulls
export const SPRINT_TRAIN_CONNECT_CHAIN_GAP_M = 6.0; // Max longitudinal chain gap to count as connected when hitting Pull

// 1. ALIGNING (Form Train) assembly surge: reverted calm effort (~125% CP cap, 30% W' floor) so riders arrive fresh for Pull
export const SPRINT_TRAIN_MAX_RIDERS = 3;
export const SPRINT_TRAIN_ALIGN_MAX_CATCHUP_MPS = 2.8 / 3.6;
export const SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO = 1.25;
export const SPRINT_TRAIN_FORM_SURGE_MIN_WPRIME_RATIO = 0.30;

// 2. Look-Back spatial gap check thresholds (wheel-to-wheel gaps in meters)
export const SPRINT_TRAIN_LOOKBACK_SLOT1_GATE_M = 1.5;
export const SPRINT_TRAIN_LOOKBACK_DISCONNECT_M = 2.0;
export const SPRINT_TRAIN_LOOKBACK_RESUME_M = 1.2;

// 3. Aggressive Wheel-Lock micro-surge thresholds (trailing slots > 0)
export const SPRINT_TRAIN_MICRO_SURGE_GAP_M = 0.8;
export const SPRINT_TRAIN_MICRO_SURGE_DURATION_SEC = 1.5;
export const SPRINT_TRAIN_MICRO_SURGE_MIN_CP_RATIO = 1.20;
export const SPRINT_TRAIN_MICRO_SURGE_MAX_CP_RATIO = 1.30;

// 4. Distance-Budgeted Pacing & Peel-Off thresholds
export const SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO = 0.13; // Peel off when W' hits 10-15% threshold (finish line)
export const SPRINT_TRAIN_BANNER_PEEL_OFF_WPRIME_RATIO = 0.28; // Conservative mid-race banner peel-off floor to preserve W' for later
export const SPRINT_TRAIN_BANNER_LAUNCH_WPRIME_FLOOR = 0.18; // Conservative mid-race sprinter launch W' safety floor
export const SPRINT_TRAIN_BANNER_AI_MIN_HELPER_WPRIME_RATIO = 0.45; // AI helper W' freshness guard before committing to mid-race banner train
export const SPRINT_TRAIN_BANNER_POST_DRIFT_SEC = 18; // Smooth sit-up drift back into peloton after crossing a Sprint Banner
export const SPRINT_TRAIN_PEEL_OFF_DURATION_SEC = 3.2;
export const SPRINT_TRAIN_TARGET_LAUNCH_DIST_M = 250; // Budget pull slices down to 250m sprinter launch point
export const SPRINT_TRAIN_SPRINTER_LAUNCH_METERS = 235; // Launch protected sprinter / surfer at 200-250m to go
export const SPRINT_TRAIN_MID_RAMP_DIST_M = 1500; // >1.5km: 105-110% CP; 1.5km-600m: 115-125% CP
export const SPRINT_TRAIN_FINAL_LEADOUT_DIST_M = 600; // <600m: uncapped full anaerobic sprint
export const SPRINT_TRAIN_PENULTIMATE_RAMP_METERS = SPRINT_TRAIN_MID_RAMP_DIST_M;
export const SPRINT_TRAIN_PENULTIMATE_HANDOFF_METERS = SPRINT_TRAIN_TARGET_LAUNCH_DIST_M;

export const SPRINT_TRAIN_OUTSIDE_BLOCK_DIST_M = 2.3; // Blocked within ~2m directly ahead during FORMING_TRAIN
export const SPRINT_TRAIN_OUTSIDE_BLOCK_LAT_NORM = 0.24;
export const SPRINT_TRAIN_SOLO_SPRINTER_MIN_PMAX = 1220; // Pure base-stat threshold (no phenotype bonuses)

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function createSprintTrainCoordinatorState(narrowRoad = false): SprintTrainCoordinatorState {
  const laneCount = narrowRoad ? 3 : 4;
  return {
    activeTrains: {},
    laneOwners: new Array<string | null>(laneCount).fill(null),
    playerFormCommandActive: false,
    playerManuallyDisbanded: false,
    playerManuallyDisbandedTargetId: null,
    playerFullGasRiderId: null,
    playerFullGasTimerSec: 0,
    lastUpdateElapsedSec: 0,
    lastAutoDisbandEvent: null,
    lateAttackGapM: 0,
    lateAttackTargetSpeedMps: 0,
    lateAttackTeam: null,
    pullingTrainTeam: null,
    pullingTrainFrontZ: 0,
    pullingTrainTailZ: 0,
    pullingTrainSpeedMps: 0,
    pullingTrainGroupId: null,
    aiMountainTrainCooldownUntilSec: {},
  };
}

export function isSoloRaceMode(
  raceMode?: RiderState['raceMode'] | null
): boolean {
  return (
    raceMode === 'grand-tour' ||
    raceMode === 'rivals' ||
    raceMode === 'random' ||
    raceMode === 'national-championships'
  );
}

export function isSoloRaceField(allRiders: readonly RiderState[]): boolean {
  const player = allRiders.find((r) => r.isPlayer);
  if (player) {
    return isSoloRaceMode(player.raceMode);
  }
  return allRiders.length > 0 && allRiders.every((r) => isSoloRaceMode(r.raceMode));
}

export function getSprintTrainCorridors(laneCount: number): readonly VirtualLaneCorridor[] {
  return laneCount <= 3 ? SPRINT_TRAIN_CORRIDORS_3 : SPRINT_TRAIN_CORRIDORS_4;
}

/**
 * Wheel-to-wheel gap in meters between an ahead rider's rear tire and a trailing rider's front tire.
 */
export function computeSprintTrainWheelGapM(ahead: Pick<RiderState, 'distance'>, behind: Pick<RiderState, 'distance'>): number {
  return Math.max(0, ahead.distance - behind.distance - BIKE_LENGTH);
}

/**
 * Pure base-stat sprint capability score (zero phenotype bonuses).
 * Uses hardcoded maxSprintPower, criticalPower, and cdaBase.
 */
export function getRiderSprintRating(rider: Pick<RiderState, 'maxSprintPower' | 'criticalPower' | 'cdaBase' | 'rating'>): number {
  const pmax = rider.maxSprintPower || 1000;
  const cp = rider.criticalPower || 320;
  const cda = rider.cdaBase || 0.285;
  const aeroBonus = (0.285 - cda) * 600;
  return pmax * 0.72 + cp * 0.55 + aeroBonus;
}

/**
 * Train-length timing rule for forming (ALIGNING):
 * - Deep trains (4-5+ riders): auto-trigger at 4.5-5km to go (5000m for 5+, 4500m for 4)
 * - Short trains (2-3 riders): wait until 2-2.5km to go (2500m for 3, 2000m for 2)
 */
export function getSprintTrainAutoTriggerDistanceMeters(trainLength: number): number {
  if (trainLength >= 5) return 5000;
  if (trainLength === 4) return 4500;
  if (trainLength === 3) return 2500;
  if (trainLength === 2) return 2000;
  return 0; // Never form a 1-man train
}

/**
 * Distance-to-finish threshold at which an AI train transitions from ALIGNING to PULLING.
 * Gives AI squads a realistic alignment window before ramping up pace.
 * Player trains never auto-transition; they wait for the player's Full Gas command.
 */
export function getSprintTrainPullTriggerDistanceMeters(trainLength: number): number {
  if (trainLength >= 5) return 4000;
  if (trainLength === 4) return 3500;
  if (trainLength === 3) return 2200;
  if (trainLength === 2) return 1700;
  return 0;
}

/**
 * Mid-race intermediate Sprint Banner AI forming window (conservative to preserve energy).
 */
export function getSprintTrainBannerAutoTriggerDistanceMeters(trainLength: number): number {
  if (trainLength >= 3) return 3000;
  if (trainLength === 2) return 2200;
  return 0;
}

/**
 * Mid-race intermediate Sprint Banner AI pull trigger distance before the banner.
 */
export function getSprintTrainBannerPullTriggerDistanceMeters(trainLength: number): number {
  if (trainLength >= 3) return 1600;
  if (trainLength === 2) return 1200;
  return 0;
}

/**
 * Counts how many points-paying places remain unclaimed at an intermediate Sprint Banner.
 */
export function getSprintBannerRemainingPointsPlaces(
  banner: Pick<CourseBanner, 'distanceKm'>,
  allRiders: readonly Pick<RiderState, 'distance'>[]
): number {
  const totalPlaces = SPRINT_BANNER_POINTS.length;
  const bannerMeters = banner.distanceKm * 1000;
  let crossedCount = 0;
  for (let i = 0; i < allRiders.length; i++) {
    if (allRiders[i].distance >= bannerMeters) {
      crossedCount += 1;
    }
  }
  return Math.max(0, totalPlaces - crossedCount);
}

export interface ResolvedSprintTarget {
  targetKind: SprintTrainTargetKind;
  targetId: string; // 'finish' or CourseBanner.id
  targetDistanceM: number;
  distToTargetM: number;
  bannerId: string | null;
  bannerName: string | null;
  remainingPointsPlaces: number | null;
}

export interface SprintTargetResolution {
  target: ResolvedSprintTarget | null;
  claimedBannerName: string | null;
  lockedReason: string | null;
}

/**
 * Resolves the active Sprint Train target line ahead of `refDistanceM`:
 * 1. Nearest upcoming intermediate Sprint Banner within `bannerUnlockMeters` (5 km) that still has
 *    unclaimed points places (`remainingPointsPlaces > 0`) and lies before the finish line.
 * 2. Otherwise falls back to the stage finish line inside `SPRINT_TRAIN_HUD_UNLOCK_METERS` (10 km).
 * 3. If a Sprint Banner is within 5 km ahead but all points were already swept by a breakaway (and
 *    outside the final 10 km), returns `target: null` with a clear `lockedReason`.
 */
export function resolveActiveSprintTarget(params: {
  refDistanceM: number;
  totalDistanceMeters: number;
  banners?: readonly CourseBanner[] | null;
  allRiders: readonly Pick<RiderState, 'distance'>[];
  bannerUnlockMeters?: number;
}): SprintTargetResolution {
  const {
    refDistanceM,
    totalDistanceMeters,
    banners,
    allRiders,
    bannerUnlockMeters = SPRINT_TRAIN_BANNER_HUD_UNLOCK_METERS,
  } = params;

  let nearestSprintBanner: CourseBanner | null = null;
  let nearestBannerDistM = Infinity;
  if (banners && banners.length > 0) {
    for (let i = 0; i < banners.length; i++) {
      const b = banners[i];
      if (b.type !== 'sprint') continue;
      const bDistM = b.distanceKm * 1000;
      if (bDistM >= totalDistanceMeters - 100) continue;
      const distAheadM = bDistM - refDistanceM;
      if (distAheadM > 0 && distAheadM <= bannerUnlockMeters && bDistM < nearestBannerDistM) {
        nearestSprintBanner = b;
        nearestBannerDistM = bDistM;
      }
    }
  }

  let claimedBannerName: string | null = null;
  if (nearestSprintBanner) {
    const remainingPts = getSprintBannerRemainingPointsPlaces(nearestSprintBanner, allRiders);
    if (remainingPts > 0) {
      return {
        target: {
          targetKind: 'banner',
          targetId: nearestSprintBanner.id,
          targetDistanceM: nearestBannerDistM,
          distToTargetM: Math.max(0, nearestBannerDistM - refDistanceM),
          bannerId: nearestSprintBanner.id,
          bannerName: nearestSprintBanner.name || 'Sprint Banner',
          remainingPointsPlaces: remainingPts,
        },
        claimedBannerName: null,
        lockedReason: null,
      };
    }
    claimedBannerName = nearestSprintBanner.name || 'Sprint Banner';
  }

  const distToFinishM = Math.max(0, totalDistanceMeters - refDistanceM);
  if (distToFinishM <= SPRINT_TRAIN_HUD_UNLOCK_METERS) {
    return {
      target: {
        targetKind: 'finish',
        targetId: 'finish',
        targetDistanceM: totalDistanceMeters,
        distToTargetM: distToFinishM,
        bannerId: null,
        bannerName: null,
        remainingPointsPlaces: null,
      },
      claimedBannerName,
      lockedReason: null,
    };
  }

  if (claimedBannerName) {
    return {
      target: null,
      claimedBannerName,
      lockedReason: `All sprint points at ${claimedBannerName} have already been claimed.`,
    };
  }

  return {
    target: null,
    claimedBannerName: null,
    lockedReason: 'Sprint Train unlocks within 5 km of a Sprint Banner or inside the final 10 km.',
  };
}

/**
 * Spatial Look-Back gap check for slotIndex === 0 before and during PULLING:
 * - Gate acceleration until slotIndex === 1 is within 1.5m AND the Protected Sprinter is within 2.0m
 *   of the rider directly ahead of them.
 * - While PULLING, if slotIndex === 1 or the Protected Sprinter opens a gap > 2.0m, immediately latch
 *   `lookBackWaiting = true` (throttling slot 0 down to peloton speed or slightly below) until both
 *   gaps close below 1.2m.
 */
export function evaluateTrainLookBackCheck(
  train: TrainAnchor,
  ridersById: Map<string, RiderState>
): {
  slot1GapM: number;
  sprinterGapM: number;
  lookBackWaiting: boolean;
  lookBackThrottleFactor: number;
  pullGateCleared: boolean;
} {
  const count = train.riderIds.length;
  if (count < 2) {
    train.slot1GapM = 0;
    train.sprinterGapM = 0;
    train.lookBackWaiting = false;
    train.lookBackThrottleFactor = 0;
    train.pullGateCleared = true;
    return {
      slot1GapM: 0,
      sprinterGapM: 0,
      lookBackWaiting: false,
      lookBackThrottleFactor: 0,
      pullGateCleared: true,
    };
  }

  const slot0 = ridersById.get(train.riderIds[0]);
  const slot1 = ridersById.get(train.riderIds[1]);
  const slot1GapM = slot0 && slot1 ? computeSprintTrainWheelGapM(slot0, slot1) : 0;

  let sprinterIdx = train.riderIds.indexOf(train.protectedSprinterId);
  if (sprinterIdx < 0) sprinterIdx = count - 1;
  let sprinterGapM = 0;
  if (sprinterIdx > 0) {
    const aheadOfSprinter = ridersById.get(train.riderIds[sprinterIdx - 1]);
    const sprinter = ridersById.get(train.riderIds[sprinterIdx]);
    if (aheadOfSprinter && sprinter) {
      sprinterGapM = computeSprintTrainWheelGapM(aheadOfSprinter, sprinter);
    }
  }

  train.slot1GapM = slot1GapM;
  train.sprinterGapM = sprinterGapM;

  // Mountain Train: smooth climb look-back throttling across 2.2m..5.0m until <= 1.3m,
  // scaling slot-0 power smoothly down toward 1.00-1.05x CP rather than stalling hard.
  if (train.trainMode === 'mountain') {
    const drillCfg = TEAM_TACTICS_CONFIG.drillIt;
    const leaderGapM = Math.max(slot1GapM, sprinterGapM);
    const startM = drillCfg.lookBackThrottleStartM;
    const fullM = drillCfg.lookBackThrottleFullM;
    const resumeM = drillCfg.lookBackResumeM;

    if (leaderGapM >= startM) {
      const span = Math.max(0.1, fullM - startM);
      const rawFactor = clamp((leaderGapM - startM) / span, 0, 1);
      train.lookBackWaiting = true;
      train.lookBackThrottleFactor = clamp(0.15 + rawFactor * 0.85, 0.15, 1.0);
    } else if (train.lookBackWaiting) {
      if (leaderGapM <= resumeM) {
        train.lookBackWaiting = false;
        train.lookBackThrottleFactor = 0;
        train.pullGateCleared = true;
      } else {
        const recoverSpan = Math.max(0.1, startM - resumeM);
        train.lookBackThrottleFactor = clamp(((leaderGapM - resumeM) / recoverSpan) * 0.15, 0, 0.15);
      }
    } else {
      train.lookBackThrottleFactor = 0;
      train.pullGateCleared = true;
    }

    return {
      slot1GapM,
      sprinterGapM,
      lookBackWaiting: train.lookBackWaiting,
      lookBackThrottleFactor: train.lookBackThrottleFactor ?? 0,
      pullGateCleared: train.pullGateCleared,
    };
  }

  if (train.lookBackWaiting) {
    // Wait until both slot 1 and Protected Sprinter close back below 1.2m
    if (
      slot1GapM < SPRINT_TRAIN_LOOKBACK_RESUME_M &&
      sprinterGapM < SPRINT_TRAIN_LOOKBACK_RESUME_M
    ) {
      train.lookBackWaiting = false;
      train.pullGateCleared = true;
    }
  } else if (!train.pullGateCleared) {
    // Initial acceleration gate before ramping power
    if (
      slot1GapM <= SPRINT_TRAIN_LOOKBACK_SLOT1_GATE_M &&
      sprinterGapM <= SPRINT_TRAIN_LOOKBACK_DISCONNECT_M
    ) {
      train.pullGateCleared = true;
      train.lookBackWaiting = false;
    } else {
      train.lookBackWaiting = true;
    }
  } else {
    // Active PULLING: immediately throttle back if either gap exceeds 2.0m
    if (
      slot1GapM > SPRINT_TRAIN_LOOKBACK_DISCONNECT_M ||
      sprinterGapM > SPRINT_TRAIN_LOOKBACK_DISCONNECT_M
    ) {
      train.lookBackWaiting = true;
    }
  }

  train.lookBackThrottleFactor = train.lookBackWaiting ? 1 : 0;

  return {
    slot1GapM,
    sprinterGapM,
    lookBackWaiting: train.lookBackWaiting,
    lookBackThrottleFactor: train.lookBackThrottleFactor,
    pullGateCleared: train.pullGateCleared,
  };
}

/**
 * Counts how many pullers remain ahead of the Protected Sprinter in the train.
 */
export function getRemainingTrainPullersCount(train: Pick<TrainAnchor, 'riderIds' | 'protectedSprinterId'>): number {
  const sprIdx = train.riderIds.indexOf(train.protectedSprinterId);
  if (sprIdx > 0) return sprIdx;
  return Math.max(1, train.riderIds.length - 1);
}

/**
 * Assigns the current slotIndex === 0 puller their distance-budgeted pull slice:
 * Target pull length = (distanceToFinish - 250m) / remainingPullers.
 */
export function assignPullerDistanceBudget(
  train: TrainAnchor,
  distToFinishM: number
): { remainingPullers: number; sliceM: number; handoffDistM: number } {
  const frontId = train.riderIds[0] ?? null;
  const remainingPullers = getRemainingTrainPullersCount(train);
  const budgetableDistM = Math.max(0, distToFinishM - SPRINT_TRAIN_TARGET_LAUNCH_DIST_M);
  const sliceM = remainingPullers > 0 ? budgetableDistM / remainingPullers : budgetableDistM;
  const handoffDistM =
    remainingPullers <= 1
      ? SPRINT_TRAIN_SPRINTER_LAUNCH_METERS
      : Math.max(SPRINT_TRAIN_TARGET_LAUNCH_DIST_M, distToFinishM - sliceM);

  train.currentPullerId = frontId;
  train.currentPullerSliceM = sliceM;
  train.currentPullerHandoffDistM = handoffDistM;
  return { remainingPullers, sliceM, handoffDistM };
}

/**
 * Computes a sprinter's optimal W'-budgeted launch distance so they finish emptying their W'
 * cleanly at the line instead of waiting too late and crossing with 50%+ W' unused.
 */
function getSprinterDynamicLaunchDistM(
  rider: RiderState,
  hasPullerAhead: boolean
): number {
  const totalMassKg =
    rider.weightKg !== undefined ? rider.weightKg + (rider.bikeWeightKg ?? 8) : undefined;
  const dynamicDistM = computeDynamicSprintLaunchDistance({
    speedMps: Math.max(14.5, rider.speed || 16.0),
    gradient: rider.currentGradient || 0,
    criticalPower: Math.max(180, rider.criticalPower || 340),
    maxSprintPower: Math.max(850, rider.maxSprintPower || 1350),
    wPrimeBal: rider.wPrimeBal ?? 20000,
    wPrimeMax: rider.wPrimeMax || 20000,
    totalMassKg,
    cdaBase: rider.cdaBase,
    drainMultiplier: 1.0,
  });
  if (hasPullerAhead) {
    // Behind an active final lead-out: let the lead-out carry speed up to ~86% of personal launch window (235-330m)
    return clamp(dynamicDistM * 0.86, SPRINT_TRAIN_SPRINTER_LAUNCH_METERS, 330);
  }
  // Solo or wheel-surfing: unleash full dynamic launch window (235-420m)
  return clamp(dynamicDistM, SPRINT_TRAIN_SPRINTER_LAUNCH_METERS, 420);
}

/**
 * Applies pre-race Protected Sprinter designation from TeamBriefingModal onto the
 * initialized player squad riders. Teammates in the sprinter's group auto-order
 * dynamically when Form Train is commanded (legacy leadOutOrderIds & sprintTrainIncludedIds
 * arguments are accepted for save-file backwards compatibility).
 */
export function applyPreRaceSprintTrainSelectionToSquad(
  riders: RiderState[],
  protectedSprinterId?: string,
  leadOutOrderIds?: string[],
  sprintTrainIncludedIds?: string[]
): void {
  void leadOutOrderIds;
  void sprintTrainIncludedIds;
  const userSquad = riders.filter((r) => r.isUserTeam);
  if (userSquad.length === 0) return;

  const matchesId = (rider: RiderState, targetId: string): boolean => {
    if (!targetId) return false;
    return (
      rider.id === targetId ||
      rider.id.endsWith(`-${targetId}`) ||
      rider.id.startsWith(`${targetId}-`)
    );
  };

  if (protectedSprinterId === undefined) {
    return;
  }

  for (const r of userSquad) {
    r.isProtectedSprinter = false;
    r.leadOutOrder = undefined;
    r.includeInSprintTrain = undefined;
  }

  if (protectedSprinterId) {
    const protectedRider = userSquad.find((r) => matchesId(r, protectedSprinterId));
    if (protectedRider) {
      protectedRider.isProtectedSprinter = true;
    }
  }
}

export interface ResolvedTeamTrainLineup {
  teamName: string;
  protectedSprinter: RiderState;
  /** Ordered front-to-back: [slot 0 front puller, ..., slot N-1 final pilot fish, slot N Protected Sprinter] */
  orderedRiders: RiderState[];
  teamSprintRating: number;
  frontProximityMeters: number;
}

/**
 * Builds a team's dynamically ordered Sprint Train lineup from ALL healthy teammates
 * currently riding in the Designated Sprinter's group.
 * Slot 0 = steady tempo/rouleur engine
 * Slot N-1 = highest-sprint final pilot fish directly ahead of Protected Sprinter
 * Slot N = Protected Sprinter
 * Returns null if fewer than 2 healthy riders exist (never creates a 1-man train).
 */
export function resolveTeamSprintTrainLineup(
  teamName: string,
  eligibleTeamRiders: RiderState[],
  pelotonFrontDistM: number,
  forceIncludePlayerDomestiques = false,
  forcedAnchor?: RiderState | null
): ResolvedTeamTrainLineup | null {
  const healthy = eligibleTeamRiders.filter(
    (r) =>
      !r.hasFinished &&
      !r.isBonked &&
      r.sprintTrainStatus !== 'PEELING_OFF' &&
      (r.wPrimeMax <= 0 ||
        r.wPrimeBal / r.wPrimeMax > 0.08 ||
        r.isProtectedSprinter ||
        (forcedAnchor != null && r.id === forcedAnchor.id) ||
        r.teamRole === 'leader' ||
        (r.isPlayer && r.teamRole !== 'domestique' && r.stageJob !== 'lead-out'))
  );
  if (healthy.length < 2) return null;

  // Identify Protected Sprinter: explicit forced anchor > explicit designation > highest sprint rating in the group
  // (never anchoring on a human domestique or lead-out rider when other healthy teammates are present).
  const nonDomPlayerPool = healthy.filter(
    (r) => !(r.isPlayer && (r.teamRole === 'domestique' || r.stageJob === 'lead-out'))
  );
  const basePool = nonDomPlayerPool.length > 0 ? nonDomPlayerPool : healthy;
  let sprinter: RiderState | undefined =
    forcedAnchor && basePool.some((r) => r.id === forcedAnchor.id)
      ? basePool.find((r) => r.id === forcedAnchor.id)
      : basePool.find((r) => r.isProtectedSprinter);
  if (!sprinter) {
    const nonLeadOutPool = basePool.filter(
      (r) => r.stageJob !== 'lead-out' && !(r.leadOutOrder && r.leadOutOrder > 0)
    );
    const candidatePool = nonLeadOutPool.length > 0 ? nonLeadOutPool : basePool;
    const sortedSprinters = [...candidatePool].sort(
      (a, b) => getRiderSprintRating(b) - getRiderSprintRating(a)
    );
    const top = sortedSprinters[0];
    // For AI teams without an explicit Protected Sprinter, require genuine sprint capability
    if (!forceIncludePlayerDomestiques && (top.maxSprintPower || 0) < 1120 && top.teamTarget !== 'sprint') {
      return null;
    }
    sprinter = top;
  }

  // All remaining healthy teammates in the sprinter's group join dynamically (no checkbox gate)
  const helpers = healthy.filter((r) => {
    if (r.id === sprinter!.id) return false;
    if (r.wPrimeMax > 0 && r.wPrimeBal / r.wPrimeMax <= SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO) {
      return false;
    }
    if (forceIncludePlayerDomestiques) return true;
    if (r.stageJob === 'breakaway') return false;
    return true;
  });

  if (helpers.length === 0) return null;

  // Auto-order helpers front-to-back:
  // Pick up to 2 strongest helpers (3-rider max train), then sort ascending by sprint punch
  // (maxSprintPower) so a steady high-CP rouleur takes the early pull (slot 0) and the
  // fastest punchy pilot fish sits directly in front of the Protected Sprinter (slot N-1).
  const maxHelpers = SPRINT_TRAIN_MAX_RIDERS - 1;
  const chosenHelpers = [...helpers]
    .sort((a, b) => {
      const valA = (a.criticalPower || 320) * 0.9 + getRiderSprintRating(a) * 0.45;
      const valB = (b.criticalPower || 320) * 0.9 + getRiderSprintRating(b) * 0.45;
      return valB - valA;
    })
    .slice(0, maxHelpers)
    .sort((a, b) => {
      const pmaxDiff = (a.maxSprintPower || 1000) - (b.maxSprintPower || 1000);
      if (Math.abs(pmaxDiff) > 25) return pmaxDiff;
      const aLeadOutBonus = a.stageJob === 'lead-out' ? 1 : 0;
      const bLeadOutBonus = b.stageJob === 'lead-out' ? 1 : 0;
      if (aLeadOutBonus !== bLeadOutBonus) return aLeadOutBonus - bLeadOutBonus;
      return (b.criticalPower || 320) - (a.criticalPower || 320);
    });

  const orderedRiders = [...chosenHelpers, sprinter];
  if (orderedRiders.length < 2) return null;

  const avgProximity =
    orderedRiders.reduce((sum, r) => sum + Math.max(0, pelotonFrontDistM - r.distance), 0) /
    orderedRiders.length;
  const teamSprintRating =
    getRiderSprintRating(sprinter) +
    chosenHelpers.reduce((sum, r) => sum + getRiderSprintRating(r) * 0.16, 0) +
    orderedRiders.length * 45;

  return {
    teamName,
    protectedSprinter: sprinter,
    orderedRiders,
    teamSprintRating,
    frontProximityMeters: avgProximity,
  };
}

/**
 * Weighted climbing capability score used to order Mountain Train helpers ascending
 * (weakest climber in slot 0 at the front -> strongest pure climber in slot N-1 immediately
 * ahead of the team's GC leader / human anchor).
 */
export function computeRiderClimbScore(
  rider: Pick<RiderState, 'criticalPower' | 'weightKg' | 'rating' | 'wPrimeBal' | 'wPrimeMax'>
): number {
  const weights = TEAM_TACTICS_CONFIG.mountainTrain.climbScoreWeights;
  const cp = Math.max(120, rider.criticalPower || 320);
  const weightKg = Math.max(42, rider.weightKg || 68);
  const wPerKg = cp / weightKg;
  const wPerKgNorm = clamp((wPerKg - 3.5) / 3.0, 0, 1.5) * 100;
  const ratingNorm = clamp(rider.rating ?? 75, 30, 100);
  const wPrimeRatio =
    rider.wPrimeMax > 0 ? clamp(rider.wPrimeBal / rider.wPrimeMax, 0, 1) : 1.0;
  const wPrimeNorm = wPrimeRatio * 100;
  return (
    wPerKgNorm * weights.wPerKg +
    ratingNorm * weights.rating +
    wPrimeNorm * weights.wPrimeRatio
  );
}

export function getRiderWPerKg(
  rider: Pick<RiderState, 'criticalPower' | 'weightKg'>
): number {
  const cp = Math.max(120, rider.criticalPower || 320);
  const weightKg = Math.max(42, rider.weightKg || 68);
  return cp / weightKg;
}

export function isSprinterProfileForClimb(
  rider: Pick<RiderState, 'archetype' | 'phenotype' | 'isProtectedSprinter' | 'maxSprintPower' | 'teamTarget'>
): boolean {
  if (rider.teamTarget === 'kom') return false;
  if (rider.archetype === 'sprinter') return true;
  if (rider.phenotype && rider.phenotype.toLowerCase().includes('sprinter')) return true;
  if (rider.isProtectedSprinter && (rider.maxSprintPower ?? 0) >= 1350) return true;
  return false;
}

export function isClimbingRivalCandidate(
  rider: Pick<RiderState, 'gcRank' | 'teamTarget' | 'archetype' | 'phenotype' | 'teamRole' | 'rating' | 'targetRole' | 'sprintTrainMode' | 'sprintTrainPhase'>
): boolean {
  if ((rider.gcRank ?? 99) <= 5) return true;
  if (rider.teamTarget === 'gc' || rider.teamTarget === 'kom') return true;
  if (rider.archetype === 'climber') return true;
  if (rider.phenotype && rider.phenotype.toLowerCase().includes('climber')) return true;
  if (rider.teamRole === 'leader' && (rider.rating ?? 0) >= 78) return true;
  if (rider.sprintTrainMode === 'mountain' && rider.sprintTrainPhase === 'PULLING') return true;
  if (rider.targetRole === 'attack' || rider.targetRole === 'bridge') return true;
  return false;
}

export interface MountainTrainRivalThreat {
  rivalId: string | null;
  gapM: number;
  gapSec: number;
  rivalSpeedMps: number;
  closingRateMps: number; // Positive = closing gap; negative = rival pulling away
  isDangerous: boolean;
}

/**
 * Scans ahead of a climbing star leader / train anchor for dangerous climbing rivals
 * (GC contenders, KOM/climbers, attacking leaders, or faster pulling mountain trains).
 */
export function evaluateMountainTrainRivalThreat(
  anchorLeader: Pick<RiderState, 'id' | 'team' | 'distance' | 'speed' | 'criticalPower' | 'weightKg'>,
  allRiders: readonly RiderState[],
  maxScanGapM = TEAM_TACTICS_CONFIG.rivalAiMountainTrain.rivalThreatScanMaxGapM
): MountainTrainRivalThreat {
  const leaderWkg = getRiderWPerKg(anchorLeader);
  const leaderSpeed = Math.max(2.5, anchorLeader.speed || 5.0);
  let bestThreat: MountainTrainRivalThreat = {
    rivalId: null,
    gapM: 0,
    gapSec: 0,
    rivalSpeedMps: leaderSpeed,
    closingRateMps: 0,
    isDangerous: false,
  };
  let bestUrgency = -Infinity;

  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.id === anchorLeader.id || r.hasFinished || r.isBonked) continue;
    if (anchorLeader.team && r.team === anchorLeader.team) continue;

    const gapM = r.distance - anchorLeader.distance;
    if (gapM <= 0 || gapM > maxScanGapM) continue;

    const rivalWkg = getRiderWPerKg(r);
    const isClimbingRival = isClimbingRivalCandidate(r);
    const isStrongAttacker =
      (r.targetRole === 'attack' || r.targetRole === 'bridge') && rivalWkg >= leaderWkg * 0.9;
    if (!isClimbingRival && !isStrongAttacker) continue;

    const rivalSpeedMps = Math.max(2.5, r.speed || leaderSpeed);
    const closingRateMps = leaderSpeed - rivalSpeedMps;
    const gapSec = gapM / Math.max(3.0, Math.min(leaderSpeed, rivalSpeedMps));
    // Prioritize dangerous rivals that are furthest ahead or actively opening the gap
    const urgency = gapM + Math.max(0, -closingRateMps) * 12;

    if (urgency > bestUrgency) {
      bestUrgency = urgency;
      bestThreat = {
        rivalId: r.id,
        gapM,
        gapSec,
        rivalSpeedMps,
        closingRateMps,
        isDangerous: true,
      };
    }
  }

  return bestThreat;
}

/**
 * Cleanly abandons an AI Mountain Train so the star climber breaks free to chase rivals,
 * applies normal recovery cooldowns to spent helpers (never throttling the star climber),
 * and sets a per-team re-form cooldown so the squad doesn't immediately rebuild the same train.
 */
function abandonAiMountainTrain(
  coordinator: SprintTrainCoordinatorState,
  teamName: string,
  train: TrainAnchor,
  ridersById: Map<string, RiderState>,
  elapsedSec: number
): void {
  const aiMtnCfg = TEAM_TACTICS_CONFIG.rivalAiMountainTrain;
  for (const id of train.riderIds) {
    const member = ridersById.get(id);
    if (!member) continue;
    const isStarClimberAnchor = id === train.protectedSprinterId;
    // Keep the star climber completely free of post-disband recovery cooldowns so they can chase immediately
    clearRiderSprintTrainFields(member, !isStarClimberAnchor);
  }
  releaseVirtualLane(coordinator, teamName);
  if (!coordinator.aiMountainTrainCooldownUntilSec) {
    coordinator.aiMountainTrainCooldownUntilSec = {};
  }
  coordinator.aiMountainTrainCooldownUntilSec[teamName] =
    elapsedSec + aiMtnCfg.abandonReformCooldownSec;
}

/**
 * Builds a team's Mountain Train lineup anchored strictly on `anchorLeader` (player / GC leader),
 * ignoring pre-race `isProtectedSprinter`. Selects up to `mountainTrain.maxHelpers` (4 helpers +
 * leader = 5 riders max, including `protect-leader` domestiques while the train is active) and
 * sorts helpers ascending by `ClimbScore` so weakest climber pulls slot 0 and strongest climber
 * launches from slot N-1 directly ahead of the leader.
 * When `options.enforceClimbPaceFloor` is true (used by rival AI Mountain Trains), filters out
 * pure sprinters and low-W/kg helpers who would bottleneck the star climber on the climb.
 */
export function resolveMountainTrainLineup(
  teamName: string,
  eligibleTeamRiders: RiderState[],
  anchorLeader: RiderState,
  pelotonFrontDistM: number,
  options?: { enforceClimbPaceFloor?: boolean }
): ResolvedTeamTrainLineup | null {
  if (!anchorLeader || anchorLeader.hasFinished || anchorLeader.isBonked) return null;

  const minWPrimeRatio = TEAM_TACTICS_CONFIG.drillIt.peelOffWPrimeRatio;
  const aiMtnCfg = TEAM_TACTICS_CONFIG.rivalAiMountainTrain;
  // Uniform 85% leader W/kg eligibility filter across all teams (player & AI) by default
  const enforceClimbPaceFloor = options?.enforceClimbPaceFloor ?? true;
  const leaderWkg = getRiderWPerKg(anchorLeader);

  const helpers = eligibleTeamRiders.filter((r) => {
    if (r.id === anchorLeader.id) return false;
    if (r.hasFinished || r.isBonked || r.sprintTrainStatus === 'PEELING_OFF') return false;
    const wRatio = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
    if (wRatio <= minWPrimeRatio) return false;
    if (enforceClimbPaceFloor) {
      const helperWkg = getRiderWPerKg(r);
      if (helperWkg < leaderWkg * aiMtnCfg.minHelperWkgRatioToLeader) return false;
      if (
        isSprinterProfileForClimb(r) &&
        helperWkg < leaderWkg * aiMtnCfg.sprinterMaxWkgRatioToLeader
      ) {
        return false;
      }
    }
    return true;
  });

  if (helpers.length === 0) return null;

  const maxHelpers = TEAM_TACTICS_CONFIG.mountainTrain.maxHelpers;
  const chosenHelpers = [...helpers]
    .sort((a, b) => {
      const diff = computeRiderClimbScore(b) - computeRiderClimbScore(a);
      if (Math.abs(diff) > 1e-6) return diff;
      return (a.bib ?? 0) - (b.bib ?? 0);
    })
    .slice(0, maxHelpers)
    .sort((a, b) => {
      const diff = computeRiderClimbScore(a) - computeRiderClimbScore(b);
      if (Math.abs(diff) > 1e-6) return diff;
      return (a.bib ?? 0) - (b.bib ?? 0);
    });

  const orderedRiders = [...chosenHelpers, anchorLeader];
  const avgProximity =
    orderedRiders.reduce((sum, r) => sum + Math.max(0, pelotonFrontDistM - r.distance), 0) /
    orderedRiders.length;
  const teamClimbRating =
    computeRiderClimbScore(anchorLeader) * 10 +
    chosenHelpers.reduce((sum, r) => sum + computeRiderClimbScore(r) * 2.5, 0) +
    orderedRiders.length * 45;

  return {
    teamName,
    protectedSprinter: anchorLeader,
    orderedRiders,
    teamSprintRating: teamClimbRating,
    frontProximityMeters: avgProximity,
  };
}

/**
 * Computes [6] DRILL IT burn-to-empty launchpad watts for slot 0 of a Mountain Train:
 * `CP + ((W' - reserve) / horizonSec)` with a 60s horizon on steep climbs (>= 7%) or final 3km,
 * 88s horizon on steady climbs (4.5-6%), smooth blend between 6-7%, clamped strictly to 115-130% CP.
 */
export function computeDrillItWatts(
  rider: Pick<
    RiderState,
    'criticalPower' | 'maxSprintPower' | 'wPrimeBal' | 'wPrimeMax' | 'currentGradient'
  >,
  distToFinishM: number
): { targetPower: number; posture: AeroPosture; horizonSec: number; powerRatio: number } {
  const cfg = TEAM_TACTICS_CONFIG.drillIt;
  const cp = Math.max(180, rider.criticalPower || 340);
  const pmax = Math.max(cp * 2.0, rider.maxSprintPower || 1050);
  const wMax = Math.max(1000, rider.wPrimeMax || 20000);
  const wBal = Math.max(0, rider.wPrimeBal ?? 0);
  const reserveJ = wMax * cfg.reserveWPrimeRatio;
  const usableWPrimeJ = Math.max(0, wBal - reserveJ);

  const grad = rider.currentGradient ?? 0;
  let horizonSec: number;
  if (grad >= 0.07 || distToFinishM <= 3000) {
    horizonSec = cfg.horizonSteepSec;
  } else if (grad <= 0.06) {
    horizonSec = cfg.horizonSteadySec;
  } else {
    const t = (grad - 0.06) / 0.01;
    horizonSec = cfg.horizonSteadySec + (cfg.horizonSteepSec - cfg.horizonSteadySec) * t;
  }

  const rawWatts = cp + usableWPrimeJ / Math.max(1, horizonSec);
  const minWatts = cp * cfg.powerRatioMin;
  const maxWatts = Math.min(pmax * 0.96, cp * cfg.powerRatioMax);
  const targetPower = Math.round(clamp(rawWatts, Math.min(minWatts, maxWatts), maxWatts));
  const posture: AeroPosture =
    grad >= 0.085 && targetPower >= cp * 1.24 ? 'standing' : 'hoods';

  return {
    targetPower,
    posture,
    horizonSec,
    powerRatio: targetPower / cp,
  };
}

/**
 * Multi-rider hip-surge detector for active Mountain Trains:
 * Triggers when the human anchor surges past their immediate wheel ahead (slot N-1)
 * by >= 0.60m (`ahead.distance - player.distance <= -0.60`) at >= 1.25x player CP OR
 * +0.65 m/s speed delta sustained for >= 0.40s.
 */
export function evaluateMountainTrainHipSurge(
  train: TrainAnchor,
  ridersById: Map<string, RiderState>,
  dtSeconds: number
): { triggered: boolean; accumSec: number; gapToImmediateAheadM: number } {
  if (train.trainMode !== 'mountain' || train.riderIds.length < 2) {
    train.playerHipSurgeAccumSec = 0;
    return { triggered: false, accumSec: 0, gapToImmediateAheadM: 0 };
  }

  const leaderIdx = train.riderIds.indexOf(train.protectedSprinterId);
  if (leaderIdx <= 0) {
    train.playerHipSurgeAccumSec = 0;
    return { triggered: false, accumSec: 0, gapToImmediateAheadM: 0 };
  }

  const leader = ridersById.get(train.riderIds[leaderIdx]);
  const immediateAhead = ridersById.get(train.riderIds[leaderIdx - 1]);
  if (!leader || !immediateAhead || !leader.isPlayer || leader.hasFinished || immediateAhead.hasFinished) {
    train.playerHipSurgeAccumSec = 0;
    return { triggered: false, accumSec: 0, gapToImmediateAheadM: 0 };
  }

  const cfg = TEAM_TACTICS_CONFIG.drillIt;
  const gapToImmediateAheadM = immediateAhead.distance - leader.distance;
  const powerSurging =
    leader.criticalPower > 0 && leader.power >= leader.criticalPower * cfg.hipSurgePlayerCpRatio;
  const speedSurging = leader.speed >= immediateAhead.speed + cfg.hipSurgeSpeedDeltaMps;

  if (gapToImmediateAheadM <= cfg.hipSurgeGapM && (powerSurging || speedSurging)) {
    train.playerHipSurgeAccumSec = (train.playerHipSurgeAccumSec ?? 0) + dtSeconds;
  } else {
    train.playerHipSurgeAccumSec = Math.max(0, (train.playerHipSurgeAccumSec ?? 0) - dtSeconds * 2.0);
  }

  const accumSec = train.playerHipSurgeAccumSec ?? 0;
  return {
    triggered: accumSec >= cfg.hipSurgeSustainedSec,
    accumSec,
    gapToImmediateAheadM,
  };
}

/**
 * Chooses a smart peel-off direction for a departing front puller:
 * - Swings opposite `slot 1`'s lateral velocity (or lateral offset) when open road permits
 *   so `slot 1` inherits pilot steering cleanly without crossing wheels.
 * - Otherwise swings toward whichever road edge has more open space.
 */
export function resolveSmartPeelSide(
  frontRider: RiderState,
  nextRider: RiderState | undefined,
  fallbackLaneNormX = 0
): -1 | 1 {
  const roadHalfW = 3.0;
  const frontLat =
    typeof frontRider.lane3dM === 'number' && Number.isFinite(frontRider.lane3dM)
      ? frontRider.lane3dM
      : fallbackLaneNormX * 2.75;
  const spaceLeft = Math.max(0, frontLat + roadHalfW);
  const spaceRight = Math.max(0, roadHalfW - frontLat);
  const minClearM = 1.05;

  // Prefer swinging opposite slot 1's lateral velocity or current lateral offset when open road permits
  if (nextRider) {
    const slot1Vel =
      typeof nextRider.laneVel3dMps === 'number' && Number.isFinite(nextRider.laneVel3dMps)
        ? nextRider.laneVel3dMps
        : 0;
    if (Math.abs(slot1Vel) >= 0.15) {
      const oppositeSide: -1 | 1 = slot1Vel > 0 ? -1 : 1;
      if ((oppositeSide < 0 ? spaceLeft : spaceRight) >= minClearM) {
        return oppositeSide;
      }
    }
    const nextLat =
      typeof nextRider.lane3dM === 'number' && Number.isFinite(nextRider.lane3dM)
        ? nextRider.lane3dM
        : frontLat;
    const latDelta = nextLat - frontLat;
    if (Math.abs(latDelta) >= 0.18) {
      const oppositeSide: -1 | 1 = latDelta > 0 ? -1 : 1;
      if ((oppositeSide < 0 ? spaceLeft : spaceRight) >= minClearM) {
        return oppositeSide;
      }
    }
  }

  const frontNorm = frontLat / 2.75;
  // When slot 1 is tracking straight on a road flank/gutter, peel cleanly off toward that nearer road edge
  if (Math.abs(frontNorm) >= 0.35) {
    return frontNorm < 0 ? -1 : 1;
  }

  // Otherwise swing toward whichever side has more open road
  if (Math.abs(spaceRight - spaceLeft) > 0.12) {
    return spaceRight >= spaceLeft ? 1 : -1;
  }
  return fallbackLaneNormX <= 0 ? -1 : 1;
}

/**
 * Peels off front / immediate-ahead helpers with wide lateral clearance and releases
 * the rest of the Mountain Train cleanly to IDLE when the human leader launches an attack.
 */
export function releaseMountainTrainOnHipSurge(
  train: TrainAnchor,
  ridersById: Map<string, RiderState>,
  coordinator: SprintTrainCoordinatorState
): number {
  const leaderIdx = train.riderIds.indexOf(train.protectedSprinterId);
  const immediateAheadIdx = leaderIdx > 0 ? leaderIdx - 1 : -1;
  const leaderRider = ridersById.get(train.protectedSprinterId);
  let releasedCount = 0;

  for (let i = 0; i < train.riderIds.length; i++) {
    const member = ridersById.get(train.riderIds[i]);
    if (!member) continue;
    releasedCount += 1;

    if (member.id === train.protectedSprinterId || member.isPlayer) {
      clearRiderSprintTrainFields(member, false);
      continue;
    }

    if (i === 0 || i === immediateAheadIdx) {
      const peelSide = resolveSmartPeelSide(member, leaderRider, train.laneNormX);
      member.sprintTrainStatus = 'PEELING_OFF';
      member.sprintTrainPhase = null;
      member.sprintTrainMode = null;
      member.sprintTrainAnchorId = null;
      member.sprintTrainPilotAvoiding = false;
      member.sprintTrainPeelSide = peelSide;
      member.sprintTrainPeelTimer = SPRINT_TRAIN_PEEL_OFF_DURATION_SEC;
      member.sprintTrainSlotIndex = null;
      member.sprintTrainFullGas = false;
      member.sprintTrainMicroSurgeTimer = 0;
      member.sprintTrainFilterSide = 0;
      member.followTargetId = null;
      member.pacelinePhase = 'rotating-off';
      member.pacelineRotationState = 'SWINGING_OFF';
      member.rotateOffSide = peelSide;
      member.targetRole = 'draft';
      member.roleCooldown = TEAM_TACTICS_CONFIG.dynamicSnakeTrain.disbandRecoveryRoleCooldownSec;
      const wRatio = member.wPrimeMax > 0 ? member.wPrimeBal / member.wPrimeMax : 1.0;
      if (wRatio < 0.30) {
        member.isPullOrderRecovering = true;
      }
    } else {
      clearRiderSprintTrainFields(member, true);
    }
  }

  releaseVirtualLane(coordinator, train.teamName);
  if (train.isPlayerTeam) {
    coordinator.playerFormCommandActive = false;
    coordinator.playerFullGasRiderId = null;
    coordinator.playerFullGasTimerSec = 0;
  }
  return releasedCount;
}

function clearRiderSprintTrainFields(rider: RiderState, applyDisbandRecovery = false): void {
  const wasActivePuller =
    !rider.isPlayer &&
    (rider.sprintTrainSlotIndex === 0 || rider.sprintTrainFullGas === true);
  rider.sprintTrainStatus = 'IDLE';
  rider.sprintTrainPhase = null;
  rider.sprintTrainMode = null;
  rider.sprintTrainTeam = null;
  rider.sprintTrainLaneIndex = null;
  rider.sprintTrainLaneNormX = null;
  rider.sprintTrainSlotIndex = null;
  rider.sprintTrainSlotCount = 0;
  rider.sprintTrainAnchorId = null;
  rider.sprintTrainPilotAvoiding = false;
  rider.sprintTrainAnchorZ = null;
  rider.sprintTrainTargetZ = null;
  rider.sprintTrainPeelSide = 0;
  rider.sprintTrainPeelTimer = 0;
  rider.sprintTrainFullGas = false;
  rider.sprintTrainMicroSurgeTimer = 0;
  rider.sprintTrainSurfTargetTeam = null;
  rider.sprintTrainFilterSide = 0;
  rider.followTargetId = null;

  if (applyDisbandRecovery && !rider.isPlayer && !rider.hasFinished) {
    const wRatio = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
    if (wasActivePuller || wRatio < 0.35) {
      rider.targetRole = 'draft';
      rider.pacelinePhase = 'following';
      rider.roleCooldown = Math.max(
        rider.roleCooldown ?? 0,
        TEAM_TACTICS_CONFIG.dynamicSnakeTrain.disbandRecoveryRoleCooldownSec
      );
      if (wRatio < 0.30) {
        rider.isPullOrderRecovering = true;
      }
    }
  }
}

/**
 * Releases a rider from a mid-race Sprint Banner train and smoothly eases non-breakaway
 * riders back into the peloton using the existing post-banner sit-up drift handler.
 */
function applyPostBannerEaseBack(rider: RiderState): void {
  clearRiderSprintTrainFields(rider, true);
  if (rider.hasFinished) return;
  rider.contestingBannerId = undefined;
  rider.contestingBannerDistanceMeters = undefined;
  rider.contestingBannerType = undefined;
  const hasBreakawayIntent =
    rider.stageJob === 'breakaway' || Boolean(rider.playerOrderedBreakaway);
  if (!hasBreakawayIntent) {
    rider.postBannerDriftRemainingSec = Math.max(
      rider.postBannerDriftRemainingSec ?? 0,
      SPRINT_TRAIN_BANNER_POST_DRIFT_SEC
    );
    rider.attackCooldown = Math.max(rider.attackCooldown ?? 0, 25.0);
    if (!rider.isPlayer) {
      rider.targetRole = 'draft';
      rider.pacelinePhase = 'following';
    }
  }
}

function disbandBannerSprintTrain(
  coordinator: SprintTrainCoordinatorState,
  train: TrainAnchor,
  ridersById: Map<string, RiderState>,
  allRiders: RiderState[],
  reason: 'crossed' | 'points_claimed',
  elapsedSec: number
): void {
  const trainTeam = train.teamName;
  for (const id of train.riderIds) {
    const member = ridersById.get(id);
    if (member) {
      applyPostBannerEaseBack(member);
    }
  }
  for (const r of allRiders) {
    if (r.hasFinished) continue;
    if (
      r.sprintTrainTeam === trainTeam ||
      r.sprintTrainSurfTargetTeam === trainTeam
    ) {
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
        applyPostBannerEaseBack(r);
      }
    }
  }
  releaseVirtualLane(coordinator, trainTeam);
  if (train.isPlayerTeam) {
    coordinator.playerFormCommandActive = false;
    coordinator.playerFullGasRiderId = null;
    coordinator.playerFullGasTimerSec = 0;
    coordinator.lastAutoDisbandEvent = {
      teamName: trainTeam,
      targetKind: 'banner',
      bannerId: train.targetBannerId ?? null,
      bannerName: train.targetBannerName ?? null,
      reason,
      elapsedSec,
      isPlayerTeam: true,
    };
  }
}

function getRiderLaneM(rider: RiderState): number {
  return typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM) ? rider.lane3dM : 0;
}

function getRiderCorridorNormX(rider: RiderState): number {
  return clamp(getRiderLaneM(rider) / 2.75, -0.95, 0.95);
}

/**
 * Evaluates the two-step Outside Filtering steering rule for a rider in FORMING_TRAIN:
 * 1. Move Up Outside: If behind target slotZ (> 0.65m) and blocked by another rider ahead
 *    (such as the Protected Sprinter or peloton traffic) in the same lateral corridor, steer
 *    cleanly out toward the nearest open road edge (gutter) and hold that passing lane until
 *    longitudinally clear ahead of the blocker/slot.
 * 2. Slot In Laterally: Once longitudinally level with slotZ (and clear of traffic in laneX),
 *    steer smoothly back into the team's virtual laneX.
 */
export function evaluateOutsideFilterSteering(
  rider: RiderState,
  targetSlotZ: number,
  targetLaneNormX: number,
  nearbyRiders: RiderState[],
  upcomingCurvatureRadPerM = 0,
  ignoreRiderIds?: ReadonlySet<string>
): {
  mode: 'filter-outside' | 'slot-in';
  desiredNormX: number;
  filterSide: -1 | 0 | 1;
  isBlockedAhead: boolean;
} {
  const behindSlotM = targetSlotZ - rider.distance;
  const selfLaneM = getRiderLaneM(rider);
  const riderNormX = getRiderCorridorNormX(rider);
  const existingFilterSide: -1 | 0 | 1 =
    rider.sprintTrainFilterSide === -1 || rider.sprintTrainFilterSide === 1
      ? rider.sprintTrainFilterSide
      : rider.chaseFilterSide === -1 || rider.chaseFilterSide === 1
      ? rider.chaseFilterSide
      : 0;

  if (behindSlotM <= 0.65) {
    // Step 2: Longitudinally level with or ahead of target slotZ -> slot laterally into team laneX
    return {
      mode: 'slot-in',
      desiredNormX: targetLaneNormX,
      filterSide: 0,
      isBlockedAhead: false,
    };
  }

  const targetLaneM = targetLaneNormX * 2.75;
  const blockDistAheadM = 4.0;
  const blockLatThresh = 0.85;

  let blockedAhead = false;
  let targetLaneOccupied = false;
  let leftTrafficCount = 0;
  let rightTrafficCount = 0;

  for (const other of nearbyRiders) {
    if (other.id === rider.id || other.hasFinished) continue;
    if (ignoreRiderIds && ignoreRiderIds.has(other.id)) continue;
    const dz = other.distance - rider.distance;
    if (dz < -0.6 || dz > blockDistAheadM + 1.5) continue;

    const otherCoord = getRiderLaneM(other);
    const dLatSelf = Math.abs(otherCoord - selfLaneM);

    if (dz > 0.05 && dz <= blockDistAheadM && dLatSelf <= blockLatThresh) {
      blockedAhead = true;
    }

    // Check whether the team's virtual lane itself is occupied alongside/ahead (e.g. while passing the Protected Sprinter)
    const dLatTarget = Math.abs(otherCoord - targetLaneM);
    if (dz >= -0.55 && dz <= blockDistAheadM && dLatTarget <= blockLatThresh) {
      targetLaneOccupied = true;
    }

    const sideMargin = 0.35;
    if (otherCoord < selfLaneM - sideMargin) leftTrafficCount += 1;
    else if (otherCoord > selfLaneM + sideMargin) rightTrafficCount += 1;
  }

  // Hold latched outside passing lane until clear of any rider in the target lane
  const shouldFilterOutside =
    blockedAhead || (existingFilterSide !== 0 && targetLaneOccupied) || (behindSlotM > 0.9 && targetLaneOccupied);

  if (!shouldFilterOutside) {
    return {
      mode: 'slot-in',
      desiredNormX: targetLaneNormX,
      filterSide: 0,
      isBlockedAhead: false,
    };
  }

  // Step 1: Blocked ahead while behind slotZ -> steer laterally toward the nearest open road edge (gutter),
  // or away from the closing inside gutter if a corner approaches within 30-50m.
  let edgeSide: -1 | 1;
  if (Math.abs(upcomingCurvatureRadPerM) > 0.0025) {
    edgeSide = upcomingCurvatureRadPerM > 0 ? -1 : 1;
  } else if (existingFilterSide !== 0) {
    edgeSide = existingFilterSide;
  } else if (Math.abs(riderNormX) >= 0.18) {
    edgeSide = riderNormX < 0 ? -1 : 1;
  } else if (leftTrafficCount !== rightTrafficCount) {
    edgeSide = leftTrafficCount < rightTrafficCount ? -1 : 1;
  } else {
    edgeSide = targetLaneNormX <= 0 ? -1 : 1;
  }

  const gutterNormX = edgeSide < 0 ? -0.92 : 0.92;
  return {
    mode: 'filter-outside',
    desiredNormX: gutterNormX,
    filterSide: edgeSide,
    isBlockedAhead: blockedAhead || targetLaneOccupied,
  };
}

/**
 * Transitions the current front puller (slotIndex === 0) into PEELING_OFF,
 * sets a strong lateral peel direction away from laneX toward the nearest road edge,
 * and immediately decrements slotIndex by 1 for every remaining rider in the train.
 * Preserves PULLING phase across handoffs so the next puller seamlessly takes their distance slice.
 */
export function executeSprintTrainPeelOff(
  train: TrainAnchor,
  ridersById: Map<string, RiderState>,
  coordinator?: SprintTrainCoordinatorState
): RiderState | null {
  if (train.riderIds.length <= 1) return null;

  const frontId = train.riderIds.shift()!;
  const frontRider = ridersById.get(frontId);
  const nextFrontRider = train.riderIds.length > 0 ? ridersById.get(train.riderIds[0]) : undefined;

  if (frontRider) {
    const peelSide = resolveSmartPeelSide(frontRider, nextFrontRider, train.laneNormX);
    frontRider.sprintTrainStatus = 'PEELING_OFF';
    frontRider.sprintTrainPhase = null;
    frontRider.sprintTrainMode = null;
    frontRider.sprintTrainAnchorId = null;
    frontRider.sprintTrainPilotAvoiding = false;
    frontRider.sprintTrainPeelSide = peelSide;
    frontRider.sprintTrainPeelTimer = SPRINT_TRAIN_PEEL_OFF_DURATION_SEC;
    frontRider.sprintTrainSlotIndex = null;
    frontRider.sprintTrainFullGas = false;
    frontRider.sprintTrainMicroSurgeTimer = 0;
    frontRider.sprintTrainFilterSide = 0;
    frontRider.followTargetId = null;
    frontRider.pacelinePhase = 'rotating-off';
    frontRider.pacelineRotationState = 'SWINGING_OFF';
    frontRider.rotateOffSide = peelSide;
    if (!frontRider.isPlayer) {
      frontRider.targetRole = 'draft';
      frontRider.roleCooldown = TEAM_TACTICS_CONFIG.dynamicSnakeTrain.disbandRecoveryRoleCooldownSec;
      const wRatio = frontRider.wPrimeMax > 0 ? frontRider.wPrimeBal / frontRider.wPrimeMax : 1.0;
      if (wRatio < 0.30) {
        frontRider.isPullOrderRecovering = true;
      }
    }
  }

  // Clear puller-specific assignment so the incoming slot 0 receives a fresh distance budget
  train.currentPullerId = null;
  if (train.fullGasRiderId === frontId) {
    const nextFrontId = train.riderIds[0] ?? null;
    if (train.phase === 'PULLING' && nextFrontId) {
      train.fullGasActive = true;
      train.fullGasRiderId = nextFrontId;
      if (coordinator && coordinator.playerFullGasRiderId === frontId) {
        coordinator.playerFullGasRiderId = nextFrontId;
      }
    } else {
      train.fullGasActive = false;
      train.fullGasRiderId = null;
      if (coordinator && coordinator.playerFullGasRiderId === frontId) {
        coordinator.playerFullGasRiderId = null;
        coordinator.playerFullGasTimerSec = 0;
      }
    }
  }

  // Immediately decrement slotIndex by 1 for all remaining train riders
  const newCount = train.riderIds.length;
  for (let i = 0; i < newCount; i++) {
    const member = ridersById.get(train.riderIds[i]);
    if (!member) continue;
    member.sprintTrainSlotIndex = i;
    member.sprintTrainSlotCount = newCount;
    member.sprintTrainTargetZ = train.anchorZ - i * train.riderSpacingM;
    member.sprintTrainFullGas = Boolean(train.phase === 'PULLING' && i === 0);
    member.followTargetId = i > 0 ? (train.riderIds[i - 1] ?? null) : null;
  }

  return frontRider ?? null;
}

function claimOpenVirtualLane(
  coordinator: SprintTrainCoordinatorState,
  teamName: string,
  preferredNormX: number
): VirtualLaneCorridor | null {
  const corridors = getSprintTrainCorridors(coordinator.laneOwners.length);

  // Check if team already owns a lane
  const existingIdx = coordinator.laneOwners.indexOf(teamName);
  if (existingIdx >= 0) {
    return corridors[existingIdx] ?? corridors[0];
  }

  // Always prefer open outer gutters (Far Left / Far Right) first so sprint trains
  // line up in clean air outside the central 60% peloton band before claiming inner lanes.
  let bestCorridor: VirtualLaneCorridor | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < corridors.length; i++) {
    const isOuterGutter = i === 0 || i === corridors.length - 1;
    if (!isOuterGutter || coordinator.laneOwners[i] !== null) continue;
    const dist = Math.abs(corridors[i].normX - preferredNormX);
    if (dist < bestDist) {
      bestDist = dist;
      bestCorridor = corridors[i];
    }
  }

  // Fallback to inner corridors only when both outer gutters are already claimed
  if (!bestCorridor) {
    for (let i = 0; i < corridors.length; i++) {
      if (coordinator.laneOwners[i] !== null) continue;
      const dist = Math.abs(corridors[i].normX - preferredNormX);
      if (dist < bestDist) {
        bestDist = dist;
        bestCorridor = corridors[i];
      }
    }
  }

  if (!bestCorridor) return null;
  coordinator.laneOwners[bestCorridor.index] = teamName;
  return bestCorridor;
}

function releaseVirtualLane(coordinator: SprintTrainCoordinatorState, teamName: string): void {
  for (let i = 0; i < coordinator.laneOwners.length; i++) {
    if (coordinator.laneOwners[i] === teamName) {
      coordinator.laneOwners[i] = null;
    }
  }
  delete coordinator.activeTrains[teamName];
}

/**
 * Computes average gradient over the final 2.5km of the course so steep summit finishes
 * naturally suppress flat-road sprint train formations unless manually commanded by the player.
 */
function getFinalFinishAvgGradient(route?: CourseRoute | null): number {
  return getTargetApproachAvgGradient(route, (route?.totalDistanceKm || 1) * 1000, 2.5);
}

function getTargetApproachAvgGradient(
  route: CourseRoute | null | undefined,
  targetDistanceM: number,
  windowKm = 2.0
): number {
  if (!route || !route.sectors || route.sectors.length === 0) return 0;
  const endKm = Math.max(0.5, targetDistanceM / 1000);
  const windowStartKm = Math.max(0, endKm - windowKm);
  let weightedGrad = 0;
  let totalSpan = 0;
  for (const sector of route.sectors) {
    const overlapStart = Math.max(windowStartKm, sector.startKm);
    const overlapEnd = Math.min(endKm, sector.endKm);
    const span = Math.max(0, overlapEnd - overlapStart);
    if (span > 0) {
      weightedGrad += (sector.avgGradient || 0) * span;
      totalSpan += span;
    }
  }
  return totalSpan > 0 ? weightedGrad / totalSpan : 0;
}

function getTrueGroupCruisingSpeedMps(
  group: PelotonGroup | undefined,
  groupRiders: RiderState[],
  excludeTeamName?: string,
  minSpeedFloorMps = 10.0
): number {
  const sampleMinSpeed = minSpeedFloorMps < 5.0 ? 2.0 : 4.0;
  let sum = 0;
  let count = 0;
  for (const r of groupRiders) {
    if (r.hasFinished) continue;
    if (excludeTeamName && r.team === excludeTeamName) continue;
    if (Number.isFinite(r.speed) && r.speed > sampleMinSpeed) {
      sum += r.speed;
      count += 1;
    }
  }
  if (count >= 1) return Math.max(minSpeedFloorMps, sum / count);
  if (group && Number.isFinite(group.avgSpeed) && group.avgSpeed > sampleMinSpeed) {
    return Math.max(minSpeedFloorMps, group.avgSpeed);
  }
  let allSum = 0;
  let allCount = 0;
  for (const r of groupRiders) {
    if (!r.hasFinished && Number.isFinite(r.speed) && r.speed > sampleMinSpeed) {
      allSum += r.speed;
      allCount += 1;
    }
  }
  const fallbackSpeed = minSpeedFloorMps < 5.0 ? 5.5 : 13.5;
  return allCount > 0 ? Math.max(minSpeedFloorMps, allSum / allCount) : fallbackSpeed;
}

function computeSprinterAnchoredAlignZ(
  train: Pick<TrainAnchor, 'riderIds' | 'protectedSprinterId' | 'riderSpacingM'>,
  ridersById: Map<string, RiderState>,
  fallbackFrontDistM: number,
  totalDistanceMeters: number
): number {
  const sprinter = ridersById.get(train.protectedSprinterId);
  const sprIdx = train.riderIds.indexOf(train.protectedSprinterId);
  if (sprinter && sprIdx >= 0) {
    const sprinterHeadZ = sprinter.distance + sprIdx * train.riderSpacingM;
    return Math.min(totalDistanceMeters - 5, sprinterHeadZ);
  }
  return Math.min(totalDistanceMeters - 5, fallbackFrontDistM);
}

/**
 * In-Race Leader Command 1: Form Train (ALIGNING state, available inside final 10km).
 * Claims an open virtual lane and aligns designated Lead-Out riders + nearby domestiques
 * ahead of the player / Protected Sprinter WITHOUT pulling hard or burning W'.
 * Teammates behind the sprinter filter out on the gutter and slot ahead; teammates far ahead
 * sit up and wait to regroup with the train.
 */
/**
 * Computes which riders in a train have actually connected within `maxChainGapM` (~6m)
 * of the Designated Sprinter's connected chain via flood-fill longitudinal proximity.
 */
export function getConnectedSprintTrainRiderIds(
  train: Pick<TrainAnchor, 'riderIds' | 'protectedSprinterId'>,
  ridersById: Map<string, RiderState>,
  maxChainGapM = SPRINT_TRAIN_CONNECT_CHAIN_GAP_M
): { connectedIds: string[]; disconnectedIds: string[] } {
  const validIds = train.riderIds.filter((id) => {
    const r = ridersById.get(id);
    return Boolean(r && !r.hasFinished && !r.isBonked && r.sprintTrainStatus !== 'PEELING_OFF');
  });
  if (validIds.length === 0) {
    return { connectedIds: [], disconnectedIds: [] };
  }

  const anchorId = validIds.includes(train.protectedSprinterId)
    ? train.protectedSprinterId
    : validIds[validIds.length - 1];
  const anchorRider = ridersById.get(anchorId);
  if (!anchorRider) {
    return { connectedIds: [], disconnectedIds: validIds };
  }

  const connectedSet = new Set<string>([anchorId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const id of validIds) {
      if (connectedSet.has(id)) continue;
      const cand = ridersById.get(id);
      if (!cand) continue;
      for (const connId of connectedSet) {
        const connRider = ridersById.get(connId);
        if (!connRider) continue;
        if (Math.abs(cand.distance - connRider.distance) <= maxChainGapM) {
          connectedSet.add(id);
          expanded = true;
          break;
        }
      }
    }
  }

  const connectedIds = validIds.filter((id) => connectedSet.has(id));
  const disconnectedIds = validIds.filter((id) => !connectedSet.has(id));
  return { connectedIds, disconnectedIds };
}

/**
 * Disbands the player's active Sprint Train immediately, releasing all riders back to normal
 * independent racing (`IDLE`), freeing the virtual lane, and suppressing immediate auto-reforming.
 */
export function commandPlayerDisbandSprintTrain(
  coordinator: SprintTrainCoordinatorState,
  allRiders: RiderState[]
): {
  ok: boolean;
  disbanded: boolean;
  releasedCount: number;
  trainMode?: SprintTrainMode;
  reason?: string;
} {
  const player = allRiders.find((r) => r.isPlayer);
  if (!player || !player.team) {
    return { ok: false, disbanded: false, releasedCount: 0, reason: 'No active player team.' };
  }

  const train = coordinator.activeTrains[player.team];
  if (!train) {
    return { ok: false, disbanded: false, releasedCount: 0, reason: 'No active Sprint Train to disband.' };
  }

  const disbandedMode: SprintTrainMode = train.trainMode ?? 'sprint';
  let releasedCount = 0;
  for (const r of allRiders) {
    if (r.team === player.team && r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
      clearRiderSprintTrainFields(r, true);
      releasedCount += 1;
    }
  }

  releaseVirtualLane(coordinator, player.team);
  coordinator.playerFormCommandActive = false;
  const disbandTargetId =
    train.targetKind === 'banner' ? (train.targetBannerId ?? null) : 'finish';
  coordinator.playerManuallyDisbandedTargetId = disbandTargetId;
  if (train.targetKind !== 'banner') {
    coordinator.playerManuallyDisbanded = true;
  }
  coordinator.playerFullGasRiderId = null;
  coordinator.playerFullGasTimerSec = 0;

  return {
    ok: true,
    disbanded: true,
    releasedCount,
    trainMode: disbandedMode,
  };
}

/**
 * In-Race Leader Command [5]: Form / Disband Train toggle.
 * - If a player train is already active, pressing [5] again immediately DISBANDS it.
 * - In `'sprint'` mode (flat/rolling): unlocks within 5km of a mid-race Sprint Banner (while points
 *   remain) OR inside the final 10km, anchors on Protected Sprinter, up to 3 riders total.
 * - In `'mountain'` mode (sustained >= 4.5% climbs): unlocks anywhere on the course, anchors
 *   strictly on the player / GC leader (ignoring Protected Sprinter), selects up to 4 helpers
 *   + leader (5 riders max, including `protect-leader`), sorted ascending by `ClimbScore`.
 */
export function commandPlayerFormSprintTrain(
  coordinator: SprintTrainCoordinatorState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  totalDistanceMeters: number,
  requestedTrainMode: SprintTrainMode = 'sprint',
  banners?: readonly CourseBanner[]
): {
  ok: boolean;
  disbanded?: boolean;
  releasedCount?: number;
  reason?: string;
  laneLabel?: string;
  trainDepth?: number;
  trainMode?: SprintTrainMode;
  targetKind?: SprintTrainTargetKind;
  bannerName?: string | null;
} {
  const player = allRiders.find((r) => r.isPlayer);
  if (!player || !player.team || player.hasFinished) {
    return { ok: false, reason: 'No active rider.' };
  }
  if (isSoloRaceMode(player.raceMode)) {
    return {
      ok: false,
      reason: 'Sprint and mountain trains are disabled in solo race modes.',
    };
  }

  // Toggle behavior: hitting Form Train again while a train is active disbands it immediately
  if (coordinator.activeTrains[player.team]) {
    return commandPlayerDisbandSprintTrain(coordinator, allRiders);
  }

  const distToFinishM = Math.max(0, totalDistanceMeters - player.distance);
  const isMountainMode = requestedTrainMode === 'mountain';
  const targetRes = isMountainMode
    ? null
    : resolveActiveSprintTarget({
        refDistanceM: player.distance,
        totalDistanceMeters,
        banners,
        allRiders,
      });
  if (!isMountainMode && !targetRes?.target) {
    return {
      ok: false,
      reason:
        targetRes?.lockedReason ||
        'Sprint Train commands unlock within 5 km of a Sprint Banner or inside the final 10 km.',
    };
  }
  const activeTarget = targetRes?.target ?? null;
  const trainTargetKind: SprintTrainTargetKind = activeTarget?.targetKind ?? 'finish';
  const trainTargetDistanceM = activeTarget?.targetDistanceM ?? totalDistanceMeters;
  const distToTargetM = activeTarget?.distToTargetM ?? distToFinishM;

  const activeUserTeamRiders = allRiders.filter(
    (r) => r.team === player.team && !r.hasFinished
  );
  const playerIsDomestique = player.teamRole === 'domestique' || player.stageJob === 'lead-out';
  const nonDomTeamLeaders = activeUserTeamRiders.filter(
    (r) =>
      r.id !== player.id &&
      !r.isBonked &&
      (r.teamRole === 'leader' || r.teamRole === 'secondary-leader' || r.teamRole === 'third-leader')
  );
  const primarySquadLeader =
    nonDomTeamLeaders.find((r) => r.teamRole === 'leader') ||
    nonDomTeamLeaders.find((r) => r.teamRole === 'secondary-leader') ||
    nonDomTeamLeaders.find((r) => r.teamRole === 'third-leader');

  let targetAnchor: RiderState;
  if (isMountainMode) {
    if (playerIsDomestique) {
      // Domestique player NEVER anchors the Mountain Train: anchor on the squad's actual leader/best climber
      const fallbackClimber = [...activeUserTeamRiders]
        .filter((r) => r.id !== player.id && !r.isBonked)
        .sort((a, b) => computeRiderClimbScore(b) - computeRiderClimbScore(a))[0];
      targetAnchor = primarySquadLeader || fallbackClimber || player;
    } else {
      // Human team leader anchors their own Mountain Train
      targetAnchor = !player.isBonked ? player : (primarySquadLeader || player);
    }
  } else {
    const explicitProtected = activeUserTeamRiders.find(
      (r) =>
        r.isProtectedSprinter &&
        !r.isBonked &&
        !(playerIsDomestique && r.id === player.id)
    );
    const sprintBasePool = activeUserTeamRiders.filter(
      (r) => !r.isBonked && !(playerIsDomestique && r.id === player.id)
    );
    const nonLeadOutSprintPool = sprintBasePool.filter(
      (r) => r.stageJob !== 'lead-out' && !(r.leadOutOrder && r.leadOutOrder > 0)
    );
    const sprintCandidatePool =
      nonLeadOutSprintPool.length > 0 ? nonLeadOutSprintPool : sprintBasePool;
    const fallbackAutoSprinter = [...sprintCandidatePool].sort(
      (a, b) => getRiderSprintRating(b) - getRiderSprintRating(a)
    )[0];
    if (playerIsDomestique) {
      // Domestique player NEVER anchors the Sprint Train: anchor on Protected Sprinter / team leader / best sprinter
      targetAnchor =
        explicitProtected ||
        (primarySquadLeader &&
        (primarySquadLeader.teamTarget === 'sprint' ||
          primarySquadLeader.stageJob === 'earn-sprint-points' ||
          primarySquadLeader.stageJob === 'protect-sprint')
          ? primarySquadLeader
          : undefined) ||
        fallbackAutoSprinter ||
        primarySquadLeader ||
        player;
    } else {
      targetAnchor =
        explicitProtected ||
        fallbackAutoSprinter ||
        player;
    }
  }

  const anchorGroup = groups.find((g) => g.riderIds.includes(targetAnchor.id));
  const anchorGroupSet = anchorGroup ? new Set(anchorGroup.riderIds) : null;
  const groupMembers = anchorGroupSet
    ? allRiders.filter((r) => anchorGroupSet.has(r.id) && !r.hasFinished)
    : allRiders.filter((r) => !r.hasFinished && Math.abs(r.distance - targetAnchor.distance) <= 35);
  const pelotonFrontDistM =
    groupMembers.length > 0
      ? Math.max(...groupMembers.map((r) => r.distance))
      : targetAnchor.distance;

  const eligibleTeammates = allRiders.filter(
    (r) =>
      r.team === player.team &&
      !r.hasFinished &&
      !r.isBonked &&
      (anchorGroupSet
        ? anchorGroupSet.has(r.id)
        : Math.abs(r.distance - targetAnchor.distance) <= 35)
  );

  const forcedSprintAnchor = playerIsDomestique
    ? targetAnchor
    : activeUserTeamRiders.find((r) => r.isProtectedSprinter && !r.isBonked) ?? null;

  const lineup = isMountainMode
    ? resolveMountainTrainLineup(player.team, eligibleTeammates, targetAnchor, pelotonFrontDistM, {
        enforceClimbPaceFloor: true,
      })
    : resolveTeamSprintTrainLineup(
        player.team,
        eligibleTeammates,
        pelotonFrontDistM,
        true,
        forcedSprintAnchor
      );

  if (!lineup) {
    return {
      ok: false,
      reason: isMountainMode
        ? "Need at least 1 fresh teammate with 85%+ of the leader's W/kg in the group to form a Mountain Train."
        : "Need at least 1 fresh teammate in the sprinter's current group to form a train.",
    };
  }

  const avgNormX =
    lineup.orderedRiders.reduce((sum, r) => sum + getRiderCorridorNormX(r), 0) /
    lineup.orderedRiders.length;
  let lane = claimOpenVirtualLane(coordinator, player.team, avgNormX);

  // If all lanes are occupied by AI trains, prioritize player team over lowest-rated AI train
  if (!lane) {
    const aiTrains = Object.values(coordinator.activeTrains)
      .filter((t) => !t.isPlayerTeam)
      .sort((a, b) => a.teamSprintRating - b.teamSprintRating);
    if (aiTrains.length > 0) {
      releaseVirtualLane(coordinator, aiTrains[0].teamName);
      lane = claimOpenVirtualLane(coordinator, player.team, avgNormX);
    }
  }

  if (!lane) {
    return { ok: false, reason: 'No open virtual lane available.' };
  }

  const groupCruisingSpeed = getTrueGroupCruisingSpeedMps(
    anchorGroup,
    groupMembers,
    player.team,
    isMountainMode ? 3.0 : 10.0
  );
  const sprIdx = lineup.orderedRiders.findIndex((r) => r.id === lineup.protectedSprinter.id);
  const anchorZ = Math.min(
    trainTargetDistanceM - 10,
    lineup.protectedSprinter.distance + Math.max(0, sprIdx) * SPRINT_TRAIN_RIDER_SPACING_M
  );

  const anchor: TrainAnchor = {
    teamName: player.team,
    trainMode: isMountainMode ? 'mountain' : 'sprint',
    targetKind: isMountainMode ? 'finish' : trainTargetKind,
    targetBannerId: isMountainMode ? null : (activeTarget?.bannerId ?? null),
    targetBannerName: isMountainMode ? null : (activeTarget?.bannerName ?? null),
    targetDistanceM: isMountainMode ? totalDistanceMeters : trainTargetDistanceM,
    laneIndex: lane.index,
    laneNormX: lane.normX,
    laneLabel: lane.label,
    anchorZ,
    targetSpeedMps: groupCruisingSpeed,
    pelotonFrontSpeedMps: groupCruisingSpeed,
    riderSpacingM: SPRINT_TRAIN_RIDER_SPACING_M,
    riderIds: lineup.orderedRiders.map((r) => r.id),
    protectedSprinterId: lineup.protectedSprinter.id,
    teamSprintRating: lineup.teamSprintRating,
    triggeredAtMetersToGo: distToTargetM,
    isPlayerTeam: true,
    isHumanLeaderControlled: !playerIsDomestique,
    phase: 'ALIGNING',
    fullGasActive: false,
    fullGasRiderId: null,
    lookBackWaiting: false,
    lookBackThrottleFactor: 0,
    pullGateCleared: isMountainMode,
    slot1GapM: 0,
    sprinterGapM: 0,
    currentPullerId: null,
    currentPullerSliceM: 0,
    currentPullerHandoffDistM: SPRINT_TRAIN_SPRINTER_LAUNCH_METERS,
    playerHipSurgeAccumSec: 0,
  };

  const ridersById = new Map<string, RiderState>(allRiders.map((r) => [r.id, r]));
  evaluateTrainLookBackCheck(anchor, ridersById);

  coordinator.activeTrains[player.team] = anchor;
  coordinator.playerFormCommandActive = true;
  coordinator.playerManuallyDisbanded = false;
  coordinator.playerManuallyDisbandedTargetId = null;
  coordinator.playerFullGasRiderId = null;
  coordinator.playerFullGasTimerSec = 0;

  const sprinter = lineup.protectedSprinter;
  const anchorNormX = getRiderCorridorNormX(sprinter);
  lineup.orderedRiders.forEach((rider, slotIdx) => {
    const targetZ = anchor.anchorZ - slotIdx * anchor.riderSpacingM;
    rider.sprintTrainTeam = player.team!;
    rider.sprintTrainPhase = 'ALIGNING';
    rider.sprintTrainMode = anchor.trainMode ?? 'sprint';
    rider.sprintTrainLaneIndex = lane!.index;
    rider.sprintTrainLaneNormX = lane!.normX;
    rider.sprintTrainSlotIndex = slotIdx;
    rider.sprintTrainSlotCount = lineup.orderedRiders.length;
    rider.sprintTrainAnchorId = anchor.protectedSprinterId;
    rider.sprintTrainPilotAvoiding = false;
    rider.sprintTrainAnchorZ = anchor.anchorZ;
    rider.sprintTrainTargetZ = targetZ;
    rider.sprintTrainPeelSide = 0;
    rider.sprintTrainPeelTimer = 0;
    rider.sprintTrainFullGas = false;
    rider.sprintTrainMicroSurgeTimer = 0;
    rider.sprintTrainSurfTargetTeam = null;
    rider.isHoldingLeaderNose = false;

    const isAnchorSelf = rider.id === anchor.protectedSprinterId || slotIdx === sprIdx;
    const behindSprinterOutOfOrder =
      sprIdx >= 0 &&
      slotIdx < sprIdx &&
      rider.distance < sprinter.distance + (sprIdx - slotIdx) * anchor.riderSpacingM - 0.8;
    const farAhead = rider.distance > targetZ + 1.4;
    const aheadR = slotIdx > 0 ? lineup.orderedRiders[slotIdx - 1] : undefined;
    const riderNormX = getRiderCorridorNormX(rider);
    if (
      !behindSprinterOutOfOrder &&
      !farAhead &&
      Math.abs(rider.distance - targetZ) <= 2.0 &&
      Math.abs(riderNormX - anchorNormX) <= 0.30
    ) {
      rider.sprintTrainStatus = 'IN_TRAIN';
      rider.sprintTrainFilterSide = 0;
    } else if (isAnchorSelf) {
      // Anchor-relative ALIGNING: anchor holds its natural line without gutter-filtering sideways
      rider.sprintTrainStatus = 'FORMING_TRAIN';
      rider.sprintTrainFilterSide = 0;
    } else {
      rider.sprintTrainStatus = 'FORMING_TRAIN';
      const filter = evaluateOutsideFilterSteering(rider, targetZ, anchorNormX, groupMembers);
      rider.sprintTrainFilterSide = filter.filterSide;
    }
    rider.followTargetId =
      slotIdx > 0 && aheadR && rider.sprintTrainFilterSide === 0 ? aheadR.id : null;
  });

  return {
    ok: true,
    disbanded: false,
    laneLabel: lane.label,
    trainDepth: lineup.orderedRiders.length,
    trainMode: anchor.trainMode,
    targetKind: anchor.targetKind,
    bannerName: anchor.targetBannerName ?? null,
  };
}

/**
 * In-Race Leader Command [6]: Pull / Full Gas / Drill It (transitions train from ALIGNING -> PULLING).
 * Commits immediately with whoever has connected within ~6m of the train chain and releases
 * any disconnected stragglers back to independent racing (`IDLE`) so they never stall the pull.
 */
export function commandPlayerFullGasSprintTrain(
  coordinator: SprintTrainCoordinatorState,
  allRiders: RiderState[],
  totalDistanceMeters?: number
): {
  ok: boolean;
  reason?: string;
  pullerName?: string;
  lookBackWaiting?: boolean;
  committedDepth?: number;
  releasedStragglers?: number;
  trainMode?: SprintTrainMode;
  targetKind?: SprintTrainTargetKind;
  bannerName?: string | null;
} {
  const player = allRiders.find((r) => r.isPlayer);
  if (!player || !player.team) {
    return { ok: false, reason: 'No active player team.' };
  }
  if (isSoloRaceMode(player.raceMode)) {
    return {
      ok: false,
      reason: 'Sprint and mountain trains are disabled in solo race modes.',
    };
  }

  const train = coordinator.activeTrains[player.team];
  if (!train || train.riderIds.length === 0) {
    return { ok: false, reason: 'Form your Train first.' };
  }

  const isMountainTrain = train.trainMode === 'mountain';
  const ridersById = new Map<string, RiderState>(allRiders.map((r) => [r.id, r]));

  // Commit-on-Pull: retain the anchor rider + every teammate connected within ~6m of the chain;
  // immediately release disconnected stragglers so they resume normal racing on their own.
  let releasedStragglers = 0;
  if (train.phase !== 'PULLING') {
    const { connectedIds, disconnectedIds } = getConnectedSprintTrainRiderIds(
      train,
      ridersById,
      SPRINT_TRAIN_CONNECT_CHAIN_GAP_M
    );

    if (connectedIds.length < 2) {
      return {
        ok: false,
        reason: 'Wait for at least 1 teammate to connect within 6m of the train.',
      };
    }

    for (const dropId of disconnectedIds) {
      const straggler = ridersById.get(dropId);
      if (straggler) {
        clearRiderSprintTrainFields(straggler);
      }
      releasedStragglers += 1;
    }

    const sprinterRider = ridersById.get(train.protectedSprinterId);
    const connectedHelpers = connectedIds.filter((id) => id !== train.protectedSprinterId);
    let orderedConnectedIds: string[];
    if (isMountainTrain) {
      // Preserve ascending ClimbScore order on Mountain Trains
      orderedConnectedIds = [...connectedHelpers];
    } else {
      // Ensure a helper already ahead of the sprinter leads slot 0 rather than a connected helper still slightly behind
      const helpersAhead = sprinterRider
        ? connectedHelpers.filter((id) => (ridersById.get(id)?.distance ?? 0) >= sprinterRider.distance - 1.0)
        : connectedHelpers;
      const helpersBehind = sprinterRider
        ? connectedHelpers.filter((id) => (ridersById.get(id)?.distance ?? 0) < sprinterRider.distance - 1.0)
        : [];
      orderedConnectedIds = [...helpersAhead, ...helpersBehind];
    }
    if (connectedIds.includes(train.protectedSprinterId)) {
      orderedConnectedIds.push(train.protectedSprinterId);
    }

    train.riderIds = orderedConnectedIds;
  }

  const frontRider = ridersById.get(train.riderIds[0]);
  if (!frontRider || frontRider.hasFinished) {
    return { ok: false, reason: 'No active front puller in train.' };
  }

  train.phase = 'PULLING';
  train.fullGasActive = true;
  train.fullGasRiderId = frontRider.id;
  train.anchorZ = frontRider.distance + 0.35;
  train.pullGateCleared = isMountainTrain;
  train.lookBackWaiting = false;
  train.lookBackThrottleFactor = 0;
  evaluateTrainLookBackCheck(train, ridersById);

  const estTotalDistM =
    typeof train.targetDistanceM === 'number' && Number.isFinite(train.targetDistanceM)
      ? train.targetDistanceM
      : typeof totalDistanceMeters === 'number' && Number.isFinite(totalDistanceMeters)
      ? totalDistanceMeters
      : frontRider.distance + Math.max(250, train.triggeredAtMetersToGo || 2500);
  const distToTargetM = Math.max(0, estTotalDistM - frontRider.distance);
  assignPullerDistanceBudget(train, distToTargetM);

  coordinator.playerFullGasRiderId = frontRider.id;
  coordinator.playerFullGasTimerSec = isMountainTrain ? 90 : 18;

  for (let i = 0; i < train.riderIds.length; i++) {
    const member = ridersById.get(train.riderIds[i]);
    if (!member) continue;
    member.sprintTrainPhase = 'PULLING';
    member.sprintTrainMode = train.trainMode ?? 'sprint';
    member.sprintTrainSlotIndex = i;
    member.sprintTrainSlotCount = train.riderIds.length;
    member.sprintTrainAnchorZ = train.anchorZ;
    member.sprintTrainTargetZ = train.anchorZ - i * train.riderSpacingM;
    member.sprintTrainFullGas = i === 0;
    if (i === 0 && (member.sprintTrainStatus === 'FORMING_TRAIN' || member.sprintTrainStatus === 'IDLE')) {
      member.sprintTrainStatus = 'IN_TRAIN';
    }
    if (i > 0) {
      const aheadM = ridersById.get(train.riderIds[i - 1]);
      if (aheadM) member.followTargetId = aheadM.id;
    } else {
      member.followTargetId = null;
    }
  }

  return {
    ok: true,
    pullerName: frontRider.name,
    lookBackWaiting: train.lookBackWaiting,
    committedDepth: train.riderIds.length,
    releasedStragglers,
    trainMode: train.trainMode ?? 'sprint',
    targetKind: train.targetKind ?? 'finish',
    bannerName: train.targetBannerName ?? null,
  };
}

/**
 * Main per-tick Sprint Train Coordinator.
 * - Manages virtual lane allocation (3-4 lanes)
 * - Decouples ALIGNING (Form Train, peloton speed hold) from PULLING (Full Gas / AI trigger)
 * - Runs Look-Back spatial gap check every tick so slot 0 never drops slot 1 or the Protected Sprinter
 * - Budgets each puller's effort across (distanceToFinish - 250m) / remainingPullers
 * - Drives wheel-lock micro-surge timers for trailing train slots (> 0)
 * - Handles Solo Sprinter WHEEL_SURFING inside final 3km onto the highest-rated active rival train
 */
export function updateSprintTrains(
  coordinator: SprintTrainCoordinatorState,
  allRiders: RiderState[],
  groups: PelotonGroup[],
  route: CourseRoute | null | undefined,
  dtSeconds: number,
  elapsedSec = 0,
  narrowRoad = false,
  sampleLookaheadCurvatureRadPerM?: ((distM: number) => number) | null
): void {
  const dt = Math.max(0.01, Math.min(0.5, dtSeconds));
  coordinator.lastUpdateElapsedSec = elapsedSec;

  if (isSoloRaceField(allRiders)) {
    if (Object.keys(coordinator.activeTrains).length > 0) {
      coordinator.activeTrains = {};
    }
    if (coordinator.laneOwners.some((owner) => owner !== null)) {
      coordinator.laneOwners = coordinator.laneOwners.map(() => null);
    }
    coordinator.pullingTrainTeam = null;
    coordinator.pullingTrainFrontZ = 0;
    coordinator.pullingTrainTailZ = 0;
    coordinator.pullingTrainSpeedMps = 0;
    coordinator.pullingTrainGroupId = null;
    for (const r of allRiders) {
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
        clearRiderSprintTrainFields(r);
      }
    }
    return;
  }

  const desiredLaneCount = narrowRoad ? 3 : 4;
  if (coordinator.laneOwners.length !== desiredLaneCount) {
    const prevOwners = coordinator.laneOwners.slice(0, desiredLaneCount);
    while (prevOwners.length < desiredLaneCount) prevOwners.push(null);
    coordinator.laneOwners = prevOwners;
  }

  const totalDistanceMeters = Math.max(1000, (route?.totalDistanceKm || 48.5) * 1000);
  const ridersById = new Map<string, RiderState>();
  for (const r of allRiders) ridersById.set(r.id, r);

  // Tick peeling-off riders first so they cleanly swing off the road and return to IDLE
  for (const r of allRiders) {
    if (r.hasFinished) {
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
        clearRiderSprintTrainFields(r);
      }
      continue;
    }
    if (r.sprintTrainStatus === 'PEELING_OFF') {
      const nextTimer = Math.max(0, (r.sprintTrainPeelTimer ?? 0) - dt);
      r.sprintTrainPeelTimer = nextTimer;
      if (nextTimer <= 0) {
        clearRiderSprintTrainFields(r);
      }
    }
  }

  if (coordinator.playerFullGasTimerSec > 0) {
    coordinator.playerFullGasTimerSec = Math.max(0, coordinator.playerFullGasTimerSec - dt);
    if (coordinator.playerFullGasTimerSec <= 0) {
      coordinator.playerFullGasRiderId = null;
    }
  }

  // Locate front peloton group (largest leading group or group 0)
  if (groups.length === 0) return;
  const frontGroup =
    groups.find((g) => g.riderIds.length >= 4) || groups[0];
  const frontGroupSet = new Set(frontGroup.riderIds);
  const frontGroupRiders = allRiders.filter((r) => frontGroupSet.has(r.id) && !r.hasFinished);
  if (frontGroupRiders.length === 0) return;

  let pelotonFrontDistM = 0;
  for (const r of frontGroupRiders) {
    if (r.distance > pelotonFrontDistM) {
      pelotonFrontDistM = r.distance;
    }
  }
  const pelotonFrontSpeedMps = getTrueGroupCruisingSpeedMps(frontGroup, frontGroupRiders);

  const distToFinishM = Math.max(0, totalDistanceMeters - pelotonFrontDistM);
  const finishAvgGrad = getFinalFinishAvgGradient(route);
  const isSummitFinish = finishAvgGrad >= 0.045;
  const routeBanners = route ? resolveRouteBanners(route) : [];
  const frontTargetRes = resolveActiveSprintTarget({
    refDistanceM: pelotonFrontDistM,
    totalDistanceMeters,
    banners: routeBanners,
    allRiders,
  });
  const activeFrontBannerTarget =
    frontTargetRes.target?.targetKind === 'banner' ? frontTargetRes.target : null;

  // Late-attack threat detection inside final 5km on non-summit finishes:
  // Track dangerous late flyers off the front of the main peloton so rival sprint trains
  // and fresh non-train sprint domestiques proactively ramp pace to reel them back in.
  let lateAttackGapM = 0;
  let lateAttackTargetSpeedMps = 0;
  let lateAttackTeam: string | null = null;
  if (distToFinishM <= 5000 && distToFinishM >= 250 && !isSummitFinish) {
    for (const r of allRiders) {
      if (r.hasFinished || r.isBonked) continue;
      const gapAhead = r.distance - pelotonFrontDistM;
      if (gapAhead > 180) continue;
      const isActiveAttackEffort =
        r.targetRole === 'attack' ||
        r.targetRole === 'bridge' ||
        (r.criticalPower > 0 && r.power >= r.criticalPower * 1.35);
      const isOffTheFrontFlyer = gapAhead >= 8;
      const isLaunchingOffFront =
        gapAhead >= -2 &&
        isActiveAttackEffort &&
        r.speed > pelotonFrontSpeedMps + 0.5;
      if (!isOffTheFrontFlyer && !isLaunchingOffFront) continue;
      const effectiveGap = Math.max(gapAhead, isLaunchingOffFront ? 10 : 0);
      if (effectiveGap > lateAttackGapM) {
        lateAttackGapM = effectiveGap;
        lateAttackTargetSpeedMps = Math.max(pelotonFrontSpeedMps + 0.6, r.speed || pelotonFrontSpeedMps);
        lateAttackTeam = r.team || null;
      }
    }
  }
  coordinator.lateAttackGapM = lateAttackGapM;
  coordinator.lateAttackTargetSpeedMps = lateAttackTargetSpeedMps;
  coordinator.lateAttackTeam = lateAttackTeam;

  // Measure front group average gradient for rival AI Mountain Train triggers
  let frontGradSum = 0;
  for (let i = 0; i < frontGroupRiders.length; i++) {
    frontGradSum += frontGroupRiders[i].currentGradient || 0;
  }
  const frontGroupAvgGrad = frontGroupRiders.length > 0 ? frontGradSum / frontGroupRiders.length : 0;
  const aiMtnCfg = TEAM_TACTICS_CONFIG.rivalAiMountainTrain;
  const isDecisiveClimbForAiMtn =
    frontGroupAvgGrad >= aiMtnCfg.minClimbGradient && distToFinishM >= 400;

  // Outside final 10km (and no upcoming mid-race Sprint Banner within 5km, active trains,
  // player command, or decisive climb), keep everything idle
  const hasAnyActiveTrain = Object.keys(coordinator.activeTrains).length > 0;
  if (
    distToFinishM > SPRINT_TRAIN_HUD_UNLOCK_METERS &&
    !activeFrontBannerTarget &&
    !coordinator.playerFormCommandActive &&
    !hasAnyActiveTrain &&
    !isDecisiveClimbForAiMtn
  ) {
    for (const teamName of Object.keys(coordinator.activeTrains)) {
      releaseVirtualLane(coordinator, teamName);
    }
    for (const r of allRiders) {
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE' && r.sprintTrainStatus !== 'PEELING_OFF') {
        clearRiderSprintTrainFields(r, false);
      }
    }
    return;
  }

  // 1B. Rival AI Mountain Train Auto-Trigger on decisive climbs (>= 5.0% gradient):
  //     GC-leading rival squads form Mountain Trains using the shared resolveMountainTrainLineup
  //     + dynamic snake steering, and cleanly disband once cresting below 3.0% gradient.
  if (isDecisiveClimbForAiMtn) {
    let activeAiMtnCount = 0;
    for (const t of Object.values(coordinator.activeTrains)) {
      if (t.trainMode === 'mountain' && !t.isPlayerTeam) activeAiMtnCount += 1;
    }
    if (activeAiMtnCount < aiMtnCfg.maxConcurrentAiTrains) {
      const mtnByTeam = new Map<string, RiderState[]>();
      for (const r of frontGroupRiders) {
        if (!r.team || r.isUserTeam || r.isPlayer) continue;
        const list = mtnByTeam.get(r.team) || [];
        list.push(r);
        mtnByTeam.set(r.team, list);
      }

      const aiMtnCandidates: Array<{ lineup: ResolvedTeamTrainLineup; priorityScore: number }> = [];
      for (const [teamName, squad] of mtnByTeam.entries()) {
        if (coordinator.activeTrains[teamName] || squad.length < 3) continue;
        const cooldownUntil = coordinator.aiMountainTrainCooldownUntilSec?.[teamName] ?? 0;
        if (elapsedSec < cooldownUntil) continue;
        // Identify GC-leading rival leader in this climbing group
        let rivalLeader: RiderState | undefined;
        for (const r of squad) {
          if (r.hasFinished || r.isBonked) continue;
          const isGcContender =
            (r.gcRank ?? 99) <= 3 ||
            r.teamTarget === 'gc' ||
            (r.teamRole === 'leader' && (r.rating ?? 0) >= 82);
          if (!isGcContender) continue;
          if (
            !rivalLeader ||
            (r.gcRank ?? 99) < (rivalLeader.gcRank ?? 99) ||
            ((r.gcRank ?? 99) === (rivalLeader.gcRank ?? 99) &&
              computeRiderClimbScore(r) > computeRiderClimbScore(rivalLeader))
          ) {
            rivalLeader = r;
          }
        }
        if (!rivalLeader) continue;
        const leaderWRatio =
          rivalLeader.wPrimeMax > 0 ? rivalLeader.wPrimeBal / rivalLeader.wPrimeMax : 1.0;
        if (leaderWRatio < 0.35) continue;

        // Avoid reforming a mountain train while the star climber is already heavily gapped by a rival pulling away
        const preFormThreat = evaluateMountainTrainRivalThreat(rivalLeader, allRiders);
        if (
          preFormThreat.isDangerous &&
          (preFormThreat.gapM >= aiMtnCfg.rivalAbandonGapM ||
            preFormThreat.gapSec >= aiMtnCfg.rivalAbandonGapSec) &&
          preFormThreat.closingRateMps <= 0.15
        ) {
          continue;
        }

        const lineup = resolveMountainTrainLineup(teamName, squad, rivalLeader, pelotonFrontDistM, {
          enforceClimbPaceFloor: true,
        });
        if (!lineup || lineup.orderedRiders.length < 3) continue;

        // Require helpers to carry fresh W' reserves before committing to a climb train
        let helperWSum = 0;
        let helperCount = 0;
        for (const m of lineup.orderedRiders) {
          if (m.id === rivalLeader.id) continue;
          helperWSum += m.wPrimeMax > 0 ? m.wPrimeBal / m.wPrimeMax : 1.0;
          helperCount += 1;
        }
        if (helperCount < 2 || helperWSum / helperCount < aiMtnCfg.minHelperAvgWPrimeRatio) continue;

        const gcBonus = Math.max(0, 6 - (rivalLeader.gcRank ?? 10)) * 40;
        const priorityScore = gcBonus + computeRiderClimbScore(rivalLeader) * 120 + helperCount * 15;
        aiMtnCandidates.push({ lineup, priorityScore });
      }

      aiMtnCandidates.sort((a, b) => b.priorityScore - a.priorityScore);
      for (const cand of aiMtnCandidates) {
        if (activeAiMtnCount >= aiMtnCfg.maxConcurrentAiTrains) break;
        const { lineup } = cand;
        const leaderRef = lineup.protectedSprinter;
        const avgNormX = getRiderCorridorNormX(leaderRef);
        const lane = claimOpenVirtualLane(coordinator, lineup.teamName, avgNormX);
        if (!lane) break;
        const sprIdx = lineup.orderedRiders.findIndex((r) => r.id === leaderRef.id);
        const anchorZ = Math.min(
          totalDistanceMeters - 5,
          leaderRef.distance + Math.max(0, sprIdx) * SPRINT_TRAIN_RIDER_SPACING_M
        );
        const mtnSpeed = getTrueGroupCruisingSpeedMps(frontGroup, frontGroupRiders, lineup.teamName, 3.0);
        coordinator.activeTrains[lineup.teamName] = {
          teamName: lineup.teamName,
          trainMode: 'mountain',
          laneIndex: lane.index,
          laneNormX: lane.normX,
          laneLabel: lane.label,
          anchorZ,
          targetSpeedMps: mtnSpeed,
          pelotonFrontSpeedMps: mtnSpeed,
          riderSpacingM: SPRINT_TRAIN_RIDER_SPACING_M,
          riderIds: lineup.orderedRiders.map((r) => r.id),
          protectedSprinterId: leaderRef.id,
          teamSprintRating: lineup.teamSprintRating,
          triggeredAtMetersToGo: distToFinishM,
          isPlayerTeam: false,
          phase: 'ALIGNING',
          fullGasActive: false,
          fullGasRiderId: null,
          lookBackWaiting: false,
          lookBackThrottleFactor: 0,
          pullGateCleared: true,
          slot1GapM: 0,
          sprinterGapM: 0,
          currentPullerId: null,
          currentPullerSliceM: 0,
          currentPullerHandoffDistM: SPRINT_TRAIN_SPRINTER_LAUNCH_METERS,
          playerHipSurgeAccumSec: 0,
        };
        activeAiMtnCount += 1;
      }
    }
  }

  // Check whether any active train is currently PULLING so rival squads react immediately
  const hasAnyActivePullingTrain = Object.values(coordinator.activeTrains).some(
    (t) => t.phase === 'PULLING' && t.riderIds.length >= 2 && !t.lookBackWaiting
  );

  // 1C. Mid-Race Intermediate Sprint Banner AI Auto-Trigger (rival sprint teams only):
  //     When points remain at an upcoming Sprint Banner inside 3km (or 4.5km if another train is
  //     already pulling for the banner), fresh rival sprint squads form competing trains.
  //     Player squad does NOT auto-form for mid-race banners; the player controls [5] manually.
  if (activeFrontBannerTarget && !isDecisiveClimbForAiMtn) {
    const bannerDistM = activeFrontBannerTarget.targetDistanceM;
    const distToBannerM = Math.max(0, bannerDistM - pelotonFrontDistM);
    const bannerApproachGrad = getTargetApproachAvgGradient(route, bannerDistM, 2.0);
    const isSteepBannerApproach = bannerApproachGrad >= 0.045;
    const hasAnyBannerPullingTrain = Object.values(coordinator.activeTrains).some(
      (t) =>
        t.targetKind === 'banner' &&
        t.targetBannerId === activeFrontBannerTarget.bannerId &&
        t.phase === 'PULLING' &&
        t.riderIds.length >= 2 &&
        !t.lookBackWaiting
    );
    const bannerAutoWindowM = hasAnyBannerPullingTrain ? 4500 : 3000;

    if (!isSteepBannerApproach && distToBannerM <= bannerAutoWindowM && distToBannerM >= 350) {
      const byTeam = new Map<string, RiderState[]>();
      for (const r of frontGroupRiders) {
        if (!r.team) continue;
        const list = byTeam.get(r.team) || [];
        list.push(r);
        byTeam.set(r.team, list);
      }

      const bannerCandidates: ResolvedTeamTrainLineup[] = [];
      for (const [teamName, squad] of byTeam.entries()) {
        if (coordinator.activeTrains[teamName]) continue;
        const isPlayerSquad = squad.some((r) => r.isUserTeam || r.isPlayer);
        if (isPlayerSquad) continue;

        const teamDesignatedSprinter = allRiders.find(
          (r) =>
            r.team === teamName &&
            !r.hasFinished &&
            !r.isBonked &&
            r.isProtectedSprinter &&
            !(r.isPlayer && (r.teamRole === 'domestique' || r.stageJob === 'lead-out'))
        );
        if (teamDesignatedSprinter && !squad.some((r) => r.id === teamDesignatedSprinter.id)) {
          continue;
        }

        const lineup = resolveTeamSprintTrainLineup(teamName, squad, pelotonFrontDistM, false);
        if (!lineup) continue;

        const spr = lineup.protectedSprinter;
        const hasViableSprinter =
          (spr.maxSprintPower || 0) >= 1080 ||
          Boolean(spr.isProtectedSprinter) ||
          spr.teamTarget === 'sprint';
        if (!hasViableSprinter) continue;

        let helperWSum = 0;
        let helperCount = 0;
        for (const m of lineup.orderedRiders) {
          if (m.id === spr.id) continue;
          helperWSum += m.wPrimeMax > 0 ? m.wPrimeBal / m.wPrimeMax : 1.0;
          helperCount += 1;
        }
        if (
          helperCount < 1 ||
          helperWSum / helperCount < SPRINT_TRAIN_BANNER_AI_MIN_HELPER_WPRIME_RATIO
        ) {
          continue;
        }

        const baseTriggerDistM = getSprintTrainBannerAutoTriggerDistanceMeters(lineup.orderedRiders.length);
        const triggerDistM =
          hasAnyBannerPullingTrain && lineup.orderedRiders.length >= 2
            ? Math.max(baseTriggerDistM, 4500)
            : baseTriggerDistM;
        if (distToBannerM <= triggerDistM) {
          bannerCandidates.push(lineup);
        }
      }

      bannerCandidates.sort((a, b) => {
        const scoreA = a.teamSprintRating - a.frontProximityMeters * 8;
        const scoreB = b.teamSprintRating - b.frontProximityMeters * 8;
        return scoreB - scoreA;
      });

      for (const lineup of bannerCandidates) {
        const avgNormX =
          lineup.orderedRiders.reduce((sum, r) => sum + getRiderCorridorNormX(r), 0) /
          lineup.orderedRiders.length;
        const lane = claimOpenVirtualLane(coordinator, lineup.teamName, avgNormX);
        if (!lane) break;

        const sprIdx = lineup.orderedRiders.findIndex((r) => r.id === lineup.protectedSprinter.id);
        const anchorZ = Math.min(
          bannerDistM - 5,
          lineup.protectedSprinter.distance + Math.max(0, sprIdx) * SPRINT_TRAIN_RIDER_SPACING_M
        );
        const anchor: TrainAnchor = {
          teamName: lineup.teamName,
          trainMode: 'sprint',
          targetKind: 'banner',
          targetBannerId: activeFrontBannerTarget.bannerId,
          targetBannerName: activeFrontBannerTarget.bannerName,
          targetDistanceM: bannerDistM,
          laneIndex: lane.index,
          laneNormX: lane.normX,
          laneLabel: lane.label,
          anchorZ,
          targetSpeedMps: Math.max(10.5, pelotonFrontSpeedMps),
          pelotonFrontSpeedMps: Math.max(10.5, pelotonFrontSpeedMps),
          riderSpacingM: SPRINT_TRAIN_RIDER_SPACING_M,
          riderIds: lineup.orderedRiders.map((r) => r.id),
          protectedSprinterId: lineup.protectedSprinter.id,
          teamSprintRating: lineup.teamSprintRating,
          triggeredAtMetersToGo: distToBannerM,
          isPlayerTeam: false,
          phase: 'ALIGNING',
          fullGasActive: false,
          fullGasRiderId: null,
          lookBackWaiting: false,
          pullGateCleared: false,
          slot1GapM: 0,
          sprinterGapM: 0,
          currentPullerId: null,
          currentPullerSliceM: 0,
          currentPullerHandoffDistM: SPRINT_TRAIN_SPRINTER_LAUNCH_METERS,
        };
        coordinator.activeTrains[lineup.teamName] = anchor;
      }
    }
  }

  // 1. Evaluate Auto-Trigger for teams inside final 5.5km (and >= 350m to go) on non-summit finishes (starts in ALIGNING).
  //    If a rival train is already PULLING, rival AI squads wake up immediately (even with 2-3 riders outside 2.5km).
  //    Never auto-reforms the player's squad after the player explicitly clicked Disband for the finish.
  const autoTriggerWindowM = hasAnyActivePullingTrain ? 5500 : 5000;
  if (!activeFrontBannerTarget && distToFinishM <= autoTriggerWindowM && distToFinishM >= 350 && !isSummitFinish) {
    const byTeam = new Map<string, RiderState[]>();
    for (const r of frontGroupRiders) {
      if (!r.team) continue;
      const list = byTeam.get(r.team) || [];
      list.push(r);
      byTeam.set(r.team, list);
    }

    const playerDisbandedFinish =
      coordinator.playerManuallyDisbandedTargetId === 'finish' ||
      (coordinator.playerManuallyDisbanded && !coordinator.playerManuallyDisbandedTargetId);

    const candidateLineups: ResolvedTeamTrainLineup[] = [];
    for (const [teamName, squad] of byTeam.entries()) {
      if (coordinator.activeTrains[teamName]) continue;
      const isPlayerSquad = squad.some((r) => r.isUserTeam);
      if (isPlayerSquad && playerDisbandedFinish) continue;

      // If this team has an explicit active Protected Sprinter on course who is NOT in this group,
      // never form a surrogate train in a different group without their Protected Sprinter.
      const teamDesignatedSprinter = allRiders.find(
        (r) =>
          r.team === teamName &&
          !r.hasFinished &&
          !r.isBonked &&
          r.isProtectedSprinter &&
          !(r.isPlayer && (r.teamRole === 'domestique' || r.stageJob === 'lead-out'))
      );
      if (teamDesignatedSprinter && !squad.some((r) => r.id === teamDesignatedSprinter.id)) {
        continue;
      }

      const lineup = resolveTeamSprintTrainLineup(teamName, squad, pelotonFrontDistM, false);
      if (!lineup) continue;

      const baseTriggerDistM = getSprintTrainAutoTriggerDistanceMeters(lineup.orderedRiders.length);
      const triggerDistM =
        !isPlayerSquad && hasAnyActivePullingTrain && lineup.orderedRiders.length >= 3
          ? Math.max(baseTriggerDistM, 5500)
          : baseTriggerDistM;
      if (distToFinishM <= triggerDistM) {
        // Player squad auto-triggers ALIGNING only if player designated a Protected Sprinter, or inside 2.5km
        if (isPlayerSquad) {
          const hasExplicitSprintSetup = squad.some((r) => r.isProtectedSprinter);
          if (!hasExplicitSprintSetup && distToFinishM > 2500) continue;
        }
        candidateLineups.push(lineup);
      }
    }

    // Prioritize lane claims by team sprint rating + proximity to front of pack
    candidateLineups.sort((a, b) => {
      const scoreA = a.teamSprintRating - a.frontProximityMeters * 8;
      const scoreB = b.teamSprintRating - b.frontProximityMeters * 8;
      return scoreB - scoreA;
    });

    for (const lineup of candidateLineups) {
      const avgNormX =
        lineup.orderedRiders.reduce((sum, r) => sum + getRiderCorridorNormX(r), 0) /
        lineup.orderedRiders.length;
      const lane = claimOpenVirtualLane(coordinator, lineup.teamName, avgNormX);
      if (!lane) break; // All virtual corridors claimed

      const sprIdx = lineup.orderedRiders.findIndex((r) => r.id === lineup.protectedSprinter.id);
      const anchorZ = Math.min(
        totalDistanceMeters - 5,
        lineup.protectedSprinter.distance + Math.max(0, sprIdx) * SPRINT_TRAIN_RIDER_SPACING_M
      );
      const isPlayerTeam = lineup.orderedRiders.some((r) => r.isUserTeam);
      const anchor: TrainAnchor = {
        teamName: lineup.teamName,
        trainMode: 'sprint',
        targetKind: 'finish',
        targetBannerId: null,
        targetBannerName: null,
        targetDistanceM: totalDistanceMeters,
        laneIndex: lane.index,
        laneNormX: lane.normX,
        laneLabel: lane.label,
        anchorZ,
        targetSpeedMps: Math.max(10.5, pelotonFrontSpeedMps),
        pelotonFrontSpeedMps: Math.max(10.5, pelotonFrontSpeedMps),
        riderSpacingM: SPRINT_TRAIN_RIDER_SPACING_M,
        riderIds: lineup.orderedRiders.map((r) => r.id),
        protectedSprinterId: lineup.protectedSprinter.id,
        teamSprintRating: lineup.teamSprintRating,
        triggeredAtMetersToGo: distToFinishM,
        isPlayerTeam,
        phase: 'ALIGNING',
        fullGasActive: false,
        fullGasRiderId: null,
        lookBackWaiting: false,
        pullGateCleared: false,
        slot1GapM: 0,
        sprinterGapM: 0,
        currentPullerId: null,
        currentPullerSliceM: 0,
        currentPullerHandoffDistM: SPRINT_TRAIN_SPRINTER_LAUNCH_METERS,
      };
      coordinator.activeTrains[lineup.teamName] = anchor;
    }
  }

  // 2. Update every active TrainAnchor & its member slots
  const corridors = getSprintTrainCorridors(coordinator.laneOwners.length);
  const activeTrainRiderIds = new Set<string>();

  for (const teamName of Object.keys(coordinator.activeTrains)) {
    const train = coordinator.activeTrains[teamName];
    const isMountainTrain = train.trainMode === 'mountain';
    const isBannerTrain = !isMountainTrain && train.targetKind === 'banner';
    const trainTargetDistM =
      isBannerTrain &&
      typeof train.targetDistanceM === 'number' &&
      Number.isFinite(train.targetDistanceM)
        ? train.targetDistanceM
        : totalDistanceMeters;
    const minTrainSpeedMps = isMountainTrain ? 3.0 : 10.0;

    // Mid-race Sprint Banner resolution:
    // Auto-disband & ease back into the pack once the Protected Sprinter crosses the banner,
    // all remaining riders cross the banner, or all points-paying places are claimed.
    if (isBannerTrain) {
      const sprinterBeforePrune = ridersById.get(train.protectedSprinterId);
      const sprinterCrossedBanner = Boolean(
        sprinterBeforePrune && sprinterBeforePrune.distance >= trainTargetDistM
      );
      if (sprinterCrossedBanner) {
        disbandBannerSprintTrain(coordinator, train, ridersById, allRiders, 'crossed', elapsedSec);
        continue;
      }
      const remainingBannerPts = getSprintBannerRemainingPointsPlaces(
        { distanceKm: trainTargetDistM / 1000 },
        allRiders
      );
      if (remainingBannerPts <= 0) {
        disbandBannerSprintTrain(
          coordinator,
          train,
          ridersById,
          allRiders,
          'points_claimed',
          elapsedSec
        );
        continue;
      }
      // Prune any lead-out helper who already crossed the banner ahead of the sprinter
      const nextRiderIds: string[] = [];
      for (const id of train.riderIds) {
        const r = ridersById.get(id);
        if (!r || r.hasFinished || r.isBonked || r.sprintTrainStatus === 'PEELING_OFF') {
          continue;
        }
        if (r.distance >= trainTargetDistM) {
          applyPostBannerEaseBack(r);
          continue;
        }
        nextRiderIds.push(id);
      }
      train.riderIds = nextRiderIds;
      if (train.riderIds.length === 0) {
        disbandBannerSprintTrain(coordinator, train, ridersById, allRiders, 'crossed', elapsedSec);
        continue;
      }
    } else {
      // Prune finished or bonked riders from train
      train.riderIds = train.riderIds.filter((id) => {
        const r = ridersById.get(id);
        return Boolean(r && !r.hasFinished && !r.isBonked && r.sprintTrainStatus !== 'PEELING_OFF');
      });

      if (train.riderIds.length === 0) {
        releaseVirtualLane(coordinator, teamName);
        if (train.isPlayerTeam) {
          coordinator.playerFormCommandActive = false;
        }
        continue;
      }
    }

    // Back-fill phase if constructed with legacy fields
    if (!train.phase) {
      train.phase = train.fullGasActive ? 'PULLING' : 'ALIGNING';
    }

    // Mountain Train Multi-Rider Hip-Surge Release:
    // If the human leader surges past their immediate wheel ahead (slot N-1) at >= 1.25x CP
    // or +0.65 m/s sustained for >= 0.40s, immediately peel off and release the whole train.
    if (isMountainTrain) {
      const hipSurge = evaluateMountainTrainHipSurge(train, ridersById, dt);
      if (hipSurge.triggered) {
        releaseMountainTrainOnHipSurge(train, ridersById, coordinator);
        continue;
      }
    }

    // Locate the train's own group (anchored on Protected Sprinter / GC Leader) so a train in Group 2
    // never chases a breakaway group up the road, prune any helper who split out of the
    // anchor's group, and exclude this team's own riders from the peloton cruising speed
    // measurement to prevent slot 0 self-acceleration feedback loops.
    const sprinterRider = ridersById.get(train.protectedSprinterId);
    const sprinterActualGroup = sprinterRider
      ? groups.find((g) => g.riderIds.includes(train.protectedSprinterId))
      : undefined;
    if (sprinterRider && sprinterActualGroup) {
      const sprinterGroupMemberSet = new Set(sprinterActualGroup.riderIds);
      const isManualTrain = train.isHumanLeaderControlled ?? train.isPlayerTeam;
      train.riderIds = train.riderIds.filter((id) => {
        if (id === train.protectedSprinterId) return true;
        const member = ridersById.get(id);
        // If a helper in an autonomous train falls >8m behind the leader, prune cleanly so they never stall the leader
        if (!isManualTrain && member && sprinterRider.distance - member.distance > 8.0) {
          clearRiderSprintTrainFields(member);
          return false;
        }
        if (sprinterGroupMemberSet.has(id)) return true;
        // Keep only if still physically within 25m of the anchor across a transient boundary; otherwise prune cleanly
        if (member && Math.abs(member.distance - sprinterRider.distance) <= 25) {
          return true;
        }
        if (member) {
          clearRiderSprintTrainFields(member);
        }
        return false;
      });
      const sprDistToTargetM = Math.max(0, trainTargetDistM - sprinterRider.distance);
      if (
        train.riderIds.length === 0 ||
        (train.riderIds.length === 1 && (isMountainTrain || sprDistToTargetM > 800))
      ) {
        for (const id of train.riderIds) {
          const member = ridersById.get(id);
          if (member) clearRiderSprintTrainFields(member);
        }
        releaseVirtualLane(coordinator, teamName);
        if (train.isPlayerTeam) {
          coordinator.playerFormCommandActive = false;
        }
        continue;
      }
    }

    const trainGroup =
      sprinterActualGroup ||
      groups.find((g) => g.riderIds.includes(train.riderIds[0])) ||
      frontGroup;
    const trainGroupSet = new Set(trainGroup.riderIds);
    const trainGroupRiders = allRiders.filter((r) => trainGroupSet.has(r.id) && !r.hasFinished);
    let trainGroupFrontDistM = pelotonFrontDistM;
    if (trainGroupRiders.length > 0) {
      let rivalFrontDistM = -1;
      let anyFrontDistM = 0;
      for (const gr of trainGroupRiders) {
        if (gr.distance > anyFrontDistM) anyFrontDistM = gr.distance;
        if (gr.team !== train.teamName && gr.distance > rivalFrontDistM) {
          rivalFrontDistM = gr.distance;
        }
      }
      trainGroupFrontDistM = rivalFrontDistM >= 0 ? rivalFrontDistM : anyFrontDistM;
    }
    const trainPelotonSpeedMps = getTrueGroupCruisingSpeedMps(
      trainGroup,
      trainGroupRiders.length > 0 ? trainGroupRiders : frontGroupRiders,
      train.teamName,
      minTrainSpeedMps
    );

    // Keep laneNormX synced to current road width corridor count
    const clampedLaneIdx = Math.max(0, Math.min(corridors.length - 1, train.laneIndex));
    train.laneIndex = clampedLaneIdx;
    train.laneNormX = corridors[clampedLaneIdx].normX;
    train.laneLabel = corridors[clampedLaneIdx].label;
    train.pelotonFrontSpeedMps = Math.max(minTrainSpeedMps, trainPelotonSpeedMps);

    let frontRider = ridersById.get(train.riderIds[0]);
    let trainDistToTargetM = frontRider
      ? Math.max(0, trainTargetDistM - frontRider.distance)
      : Math.max(0, trainTargetDistM - pelotonFrontDistM);
    train.packFrontGapM = frontRider
      ? Math.max(0, trainGroupFrontDistM - frontRider.distance)
      : 0;

    // Record read-only climbing-rival threat gap for mountain wheel-surfer guard
    if (isMountainTrain && sprinterRider) {
      const mtnThreat = evaluateMountainTrainRivalThreat(sprinterRider, allRiders);
      train.rivalThreatGapM = mtnThreat.isDangerous ? mtnThreat.gapM : 0;
      train.rivalThreatGapSec = mtnThreat.isDangerous ? mtnThreat.gapSec : 0;
    }

    // Rival AI Mountain Train lifecycle (AI teams only — player manual control is untouched):
    // - Cleanly disband after cresting once gradient drops below exitClimbGradient (< 3.0%).
    // - Escalate ALIGNING -> PULLING (AI DRILL IT) inside aiDrillItDistM (3.5 km) OR when a
    //   dangerous climbing rival opens a 12m / 2.5s gap ahead.
    // - Peel off slow / mismatched slot-0 pullers bottlenecking pace under rival pressure.
    // - Abandon the train with a re-form cooldown if the star climber falls >= 20m / 4.5s behind
    //   without closing so the leader breaks free to chase immediately.
    const isManualHumanTrain = train.isHumanLeaderControlled ?? train.isPlayerTeam;
    if (isMountainTrain && !isManualHumanTrain) {
      const mtnGrad = frontRider?.currentGradient ?? frontGroupAvgGrad;
      if (mtnGrad < aiMtnCfg.exitClimbGradient) {
        for (const id of train.riderIds) {
          const member = ridersById.get(id);
          if (member) clearRiderSprintTrainFields(member, true);
        }
        releaseVirtualLane(coordinator, teamName);
        continue;
      }

      const threat = sprinterRider
        ? evaluateMountainTrainRivalThreat(sprinterRider, allRiders)
        : null;
      const rivalUrgent = Boolean(
        threat?.isDangerous &&
          (threat.gapM >= aiMtnCfg.rivalDrillGapM || threat.gapSec >= aiMtnCfg.rivalDrillGapSec)
      );

      // Step 1: Escalate to DRILL IT on distance trigger OR urgent climbing rival gap
      if (train.phase === 'ALIGNING' && frontRider) {
        const frontW = frontRider.wPrimeMax > 0 ? frontRider.wPrimeBal / frontRider.wPrimeMax : 1.0;
        const distDrillReady =
          trainDistToTargetM <= aiMtnCfg.aiDrillItDistM &&
          train.slot1GapM <= 2.2 &&
          train.sprinterGapM <= 2.5 &&
          frontW >= 0.25;
        const rivalDrillReady =
          rivalUrgent && frontW > TEAM_TACTICS_CONFIG.drillIt.peelOffWPrimeRatio;
        if (distDrillReady || rivalDrillReady) {
          train.phase = 'PULLING';
          train.fullGasActive = true;
          train.fullGasRiderId = frontRider.id;
          train.pullGateCleared = true;
          train.lookBackWaiting = false;
          train.lookBackThrottleFactor = 0;
          assignPullerDistanceBudget(train, trainDistToTargetM);
        }
      }

      // Step 2: Peel off slow / sprinter slot-0 puller bottlenecking pace against climbing rivals
      if (rivalUrgent && threat && sprinterRider && frontRider && train.riderIds.length >= 2) {
        const leaderWkg = getRiderWPerKg(sprinterRider);
        const frontWkg = getRiderWPerKg(frontRider);
        const frontSpeed = Math.max(2.5, frontRider.speed || 5.0);
        const isSprinterTooSlow =
          isSprinterProfileForClimb(frontRider) &&
          frontWkg < leaderWkg * aiMtnCfg.sprinterMaxWkgRatioToLeader;
        const isWkgFloorBreached = frontWkg < leaderWkg * aiMtnCfg.minHelperWkgRatioToLeader;
        const isSpeedBottleneck =
          frontSpeed < threat.rivalSpeedMps - aiMtnCfg.rivalSlowPullerSpeedDeficitMps &&
          frontWkg < leaderWkg * 0.94;
        if (isSprinterTooSlow || isWkgFloorBreached || isSpeedBottleneck) {
          train.slowPullerAccumSec = (train.slowPullerAccumSec ?? 0) + dt;
          if (train.slowPullerAccumSec >= aiMtnCfg.rivalSlowPullerPeelHoldSec) {
            train.slowPullerAccumSec = 0;
            executeSprintTrainPeelOff(train, ridersById, coordinator);
            if (train.riderIds.length <= 1) {
              abandonAiMountainTrain(coordinator, teamName, train, ridersById, elapsedSec);
              continue;
            }
            frontRider = ridersById.get(train.riderIds[0]);
            trainDistToTargetM = frontRider
              ? Math.max(0, trainTargetDistM - frontRider.distance)
              : trainDistToTargetM;
          }
        } else {
          train.slowPullerAccumSec = Math.max(0, (train.slowPullerAccumSec ?? 0) - dt * 2.0);
        }
      } else {
        train.slowPullerAccumSec = Math.max(0, (train.slowPullerAccumSec ?? 0) - dt * 2.0);
      }

      // Step 3: Abandon train if star climber is still falling >= 20m / 4.5s behind and not closing
      const rivalPastAbandon = Boolean(
        threat?.isDangerous &&
          (threat.gapM >= aiMtnCfg.rivalAbandonGapM || threat.gapSec >= aiMtnCfg.rivalAbandonGapSec) &&
          threat.closingRateMps <= 0.15
      );
      if (rivalPastAbandon) {
        train.rivalGapAccumSec = (train.rivalGapAccumSec ?? 0) + dt;
        if (train.rivalGapAccumSec >= aiMtnCfg.rivalAbandonSustainedSec) {
          abandonAiMountainTrain(coordinator, teamName, train, ridersById, elapsedSec);
          continue;
        }
      } else {
        train.rivalGapAccumSec = Math.max(0, (train.rivalGapAccumSec ?? 0) - dt * 1.5);
      }
    }

    // AI sprint train transition: ALIGNING -> PULLING when AI reaches its distance trigger,
    // OR early if a dangerous rival late attack (finish) / rival pulling train is pushing off the front.
    // Player trains stay in ALIGNING until player explicitly commands Full Gas / Drill It.
    if (train.phase === 'ALIGNING' && !isManualHumanTrain && !isMountainTrain) {
      const aiPullTriggerDistM = isBannerTrain
        ? getSprintTrainBannerPullTriggerDistanceMeters(train.riderIds.length)
        : getSprintTrainPullTriggerDistanceMeters(train.riderIds.length);
      const urgentLateAttackChase =
        !isBannerTrain &&
        (coordinator.lateAttackGapM ?? 0) >= 10 &&
        train.teamName !== coordinator.lateAttackTeam &&
        trainDistToTargetM <= 3500;
      const rivalPullReactWindowM = isBannerTrain ? 3500 : 4500;
      const rivalPullingTrainAhead = Boolean(
        coordinator.pullingTrainTeam &&
          coordinator.pullingTrainTeam !== train.teamName &&
          trainDistToTargetM <= rivalPullReactWindowM &&
          frontRider &&
          (coordinator.pullingTrainFrontZ ?? 0) - frontRider.distance >= 5
      );
      if (trainDistToTargetM <= aiPullTriggerDistM || urgentLateAttackChase || rivalPullingTrainAhead) {
        train.phase = 'PULLING';
        train.fullGasActive = true;
        train.fullGasRiderId = train.riderIds[0] ?? null;
        train.pullGateCleared = false;
        train.lookBackWaiting = false;
        assignPullerDistanceBudget(train, trainDistToTargetM);
      }
    }

    // Always run Look-Back spatial check every physics tick (before & during PULLING)
    evaluateTrainLookBackCheck(train, ridersById);

    // Ensure current slot 0 puller has a valid distance budget while PULLING
    if (train.phase === 'PULLING' && frontRider) {
      if (train.currentPullerId !== frontRider.id || train.currentPullerSliceM <= 0) {
        assignPullerDistanceBudget(train, trainDistToTargetM);
      }
    }

    // Advance virtual TrainAnchor cleanly based on phase (zero runaway during ALIGNING or Look-Back wait)
    if (train.phase === 'ALIGNING') {
      const sprinterAnchoredZ = computeSprinterAnchoredAlignZ(
        train,
        ridersById,
        trainGroupFrontDistM,
        trainTargetDistM
      );
      const isAssembledBehindFront =
        train.slot1GapM <= 2.0 &&
        train.sprinterGapM <= 2.2 &&
        (train.packFrontGapM ?? 0) > 3.0;
      if (isMountainTrain && train.slot1GapM <= 2.2 && train.sprinterGapM <= 2.5 && frontRider) {
        // Aligned Mountain Train immediately drives selection tempo smoothly ahead of anchor
        const liveMtnSpeed = Math.max(train.pelotonFrontSpeedMps, frontRider.speed || train.pelotonFrontSpeedMps);
        train.targetSpeedMps = liveMtnSpeed;
        const refDist = Math.max(sprinterAnchoredZ, frontRider.distance + 0.35);
        train.anchorZ = Math.min(trainTargetDistM - 5, refDist);
      } else {
        train.targetSpeedMps = isAssembledBehindFront
          ? train.pelotonFrontSpeedMps + clamp((train.packFrontGapM ?? 0) * 0.075, 0.65, 1.30)
          : train.pelotonFrontSpeedMps;
        train.anchorZ = isAssembledBehindFront
          ? Math.min(trainTargetDistM - 5, Math.min(trainGroupFrontDistM + 0.5, sprinterAnchoredZ + 2.2))
          : sprinterAnchoredZ;
      }
    } else if (train.lookBackWaiting) {
      // Waiting for slot 1 or Leader/Protected Sprinter: throttle anchor back to front rider / peloton speed
      train.targetSpeedMps = Math.max(minTrainSpeedMps, train.pelotonFrontSpeedMps - 0.25);
      const refDist = frontRider ? frontRider.distance + 0.35 : trainGroupFrontDistM + 0.5;
      train.anchorZ = Math.min(trainTargetDistM, Math.min(train.anchorZ + train.targetSpeedMps * dt, refDist));
    } else {
      // Active PULLING: couple anchor closely to the actual front puller so trailing slots reference real bikes
      const liveSpeed = Math.max(train.pelotonFrontSpeedMps, frontRider?.speed || train.pelotonFrontSpeedMps);
      train.targetSpeedMps = liveSpeed;
      const refDist = frontRider ? frontRider.distance + 0.35 : trainGroupFrontDistM + 1.0;
      const projectedAnchor = train.anchorZ + train.targetSpeedMps * dt;
      train.anchorZ = Math.min(
        trainTargetDistM,
        clamp(projectedAnchor, refDist - 0.6, refDist + 1.5)
      );
    }

    // Check peel-off trigger on slotIndex === 0 (when >1 rider remains in train)
    if (frontRider && train.riderIds.length >= 2) {
      const wRatio = frontRider.wPrimeMax > 0 ? frontRider.wPrimeBal / frontRider.wPrimeMax : 1.0;
      let canPeel = false;
      if (isMountainTrain) {
        // Mountain Train:
        // - ALIGNING ([5] MTN TRAIN steady tempo): rotate cleanly around 20-25% W' (0.22)
        // - PULLING ([6] DRILL IT): burn down to 10% W' (0.10), then peel off wide
        const mtnPeelThreshold =
          train.phase === 'PULLING'
            ? TEAM_TACTICS_CONFIG.drillIt.peelOffWPrimeRatio
            : TEAM_TACTICS_CONFIG.mountainTrain.steadyRotateWPrimeRatio;
        canPeel = !frontRider.isPlayer && wRatio <= mtnPeelThreshold;
      } else {
        const peelOffWPrimeRatio = isBannerTrain
          ? SPRINT_TRAIN_BANNER_PEEL_OFF_WPRIME_RATIO
          : SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO;
        const wPrimeDepleted = wRatio <= peelOffWPrimeRatio;
        const remainingPullers = getRemainingTrainPullersCount(train);
        const finalSprinterLaunchM =
          sprinterRider && remainingPullers <= 1
            ? isBannerTrain
              ? clamp(getSprinterDynamicLaunchDistM(sprinterRider, true), 220, 260)
              : getSprinterDynamicLaunchDistM(sprinterRider, true)
            : SPRINT_TRAIN_SPRINTER_LAUNCH_METERS;
        const latestRelayHandoffM =
          remainingPullers <= 2
            ? SPRINT_TRAIN_TARGET_LAUNCH_DIST_M + 200
            : SPRINT_TRAIN_TARGET_LAUNCH_DIST_M + 200 + (remainingPullers - 2) * 400;
        const handoffWPrimeGate = isBannerTrain ? 0.45 : 0.35;
        const reachedBudgetHandoff =
          train.phase === 'PULLING' &&
          !frontRider.isPlayer &&
          (remainingPullers <= 1
            ? trainDistToTargetM <= Math.max(train.currentPullerHandoffDistM, finalSprinterLaunchM)
            : !train.lookBackWaiting &&
              ((trainDistToTargetM <= train.currentPullerHandoffDistM && wRatio <= handoffWPrimeGate) ||
                trainDistToTargetM <= Math.min(train.currentPullerHandoffDistM, latestRelayHandoffM)));

        canPeel = wPrimeDepleted || reachedBudgetHandoff;
      }

      if (canPeel) {
        executeSprintTrainPeelOff(train, ridersById, coordinator);
        if (isMountainTrain && train.riderIds.length <= 1) {
          for (const id of train.riderIds) {
            const member = ridersById.get(id);
            if (member) clearRiderSprintTrainFields(member);
          }
          releaseVirtualLane(coordinator, teamName);
          if (train.isPlayerTeam) {
            coordinator.playerFormCommandActive = false;
            coordinator.playerFullGasRiderId = null;
            coordinator.playerFullGasTimerSec = 0;
          }
          continue;
        }
        frontRider = ridersById.get(train.riderIds[0]);
        trainDistToTargetM = frontRider
          ? Math.max(0, trainTargetDistM - frontRider.distance)
          : Math.max(0, trainTargetDistM - pelotonFrontDistM);
        if (train.phase === 'PULLING' && frontRider) {
          assignPullerDistanceBudget(train, trainDistToTargetM);
          evaluateTrainLookBackCheck(train, ridersById);
        }
      }
    }

    // Assign decoupled slot coordinates, micro-surge timers & FORMING_TRAIN / IN_TRAIN / LAUNCHING state
    const slotCount = train.riderIds.length;
    const sprIdx = train.riderIds.indexOf(train.protectedSprinterId);
    const localNearbyRiders = allRiders.filter(
      (cand) =>
        !cand.hasFinished &&
        Math.abs(cand.distance - (sprinterRider?.distance ?? train.anchorZ)) <= 40
    );

    const anchorNormX = sprinterRider ? getRiderCorridorNormX(sprinterRider) : train.laneNormX;

    for (let slotIdx = 0; slotIdx < slotCount; slotIdx++) {
      const r = ridersById.get(train.riderIds[slotIdx]);
      if (!r) continue;
      activeTrainRiderIds.add(r.id);

      // Clean Handoff from ChaseCoalition -> Train: release any active chase paceline/filtering state immediately
      if (r.chaseStatus && r.chaseStatus !== 'IDLE') {
        r.chaseStatus = 'IDLE';
        r.chaseSlotIndex = null;
        r.chaseLaneNormX = null;
        r.chaseFilterSide = 0;
        r.chasePeelSide = 0;
        r.chasePeelTimer = 0;
        r.chasePullElapsedSec = 0;
        for (const grp of groups) {
          const cc = grp.chaseCoalition;
          if (!cc) continue;
          cc.pacelineRiderIds = cc.pacelineRiderIds.filter((id) => id !== r.id);
          cc.filteringRiderIds = cc.filteringRiderIds.filter((id) => id !== r.id);
          cc.peelingRiderIds = cc.peelingRiderIds.filter((id) => id !== r.id);
        }
      }

      const aheadRider = slotIdx > 0 ? ridersById.get(train.riderIds[slotIdx - 1]) : undefined;
      const targetZ =
        aheadRider && (train.phase === 'PULLING' || isMountainTrain)
          ? aheadRider.distance - train.riderSpacingM
          : train.anchorZ - slotIdx * train.riderSpacingM;
      const rDistToTargetM = Math.max(0, trainTargetDistM - r.distance);
      const isProtectedFinalSlot = slotIdx === slotCount - 1 && r.id === train.protectedSprinterId;
      const isAnchorSelf = isProtectedFinalSlot || r.id === train.protectedSprinterId;

      r.sprintTrainTeam = train.teamName;
      r.sprintTrainPhase = train.phase;
      r.sprintTrainMode = train.trainMode ?? 'sprint';
      r.sprintTrainLaneIndex = train.laneIndex;
      r.sprintTrainLaneNormX = train.laneNormX;
      r.sprintTrainSlotIndex = slotIdx;
      r.sprintTrainSlotCount = slotCount;
      r.sprintTrainAnchorId = train.protectedSprinterId;
      r.sprintTrainAnchorZ = train.anchorZ;
      r.sprintTrainTargetZ = targetZ;
      r.sprintTrainSurfTargetTeam = null;
      r.sprintTrainFullGas = Boolean(train.phase === 'PULLING' && slotIdx === 0);
      r.isHoldingLeaderNose = false;

      // Update aggressive wheel-lock micro-surge timer for trailing slots (> 0) during PULLING
      let nextSurgeTimer = Math.max(0, (r.sprintTrainMicroSurgeTimer ?? 0) - dt);
      if (slotIdx > 0 && aheadRider && train.phase === 'PULLING') {
        const wheelGapM = computeSprintTrainWheelGapM(aheadRider, r);
        if (wheelGapM > SPRINT_TRAIN_MICRO_SURGE_GAP_M) {
          nextSurgeTimer = Math.max(nextSurgeTimer, SPRINT_TRAIN_MICRO_SURGE_DURATION_SEC);
        } else if (wheelGapM <= SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) {
          nextSurgeTimer = 0;
        }
      } else {
        nextSurgeTimer = 0;
      }
      r.sprintTrainMicroSurgeTimer = nextSurgeTimer;

      const rawSprinterLaunchDistM = isProtectedFinalSlot
        ? getSprinterDynamicLaunchDistM(r, slotCount > 1)
        : SPRINT_TRAIN_TARGET_LAUNCH_DIST_M;
      const sprinterLaunchDistM = isBannerTrain
        ? clamp(rawSprinterLaunchDistM, 220, 260)
        : rawSprinterLaunchDistM;
      const soloLaunchDistM = isBannerTrain
        ? clamp(Math.max(SPRINT_TRAIN_TARGET_LAUNCH_DIST_M, getSprinterDynamicLaunchDistM(r, false)), 220, 260)
        : Math.max(SPRINT_TRAIN_TARGET_LAUNCH_DIST_M, getSprinterDynamicLaunchDistM(r, false));
      const allowFlatLaunch = !isMountainTrain || (!r.isPlayer && rDistToTargetM <= 260);
      if (
        allowFlatLaunch &&
        ((isProtectedFinalSlot && rDistToTargetM <= sprinterLaunchDistM) ||
          (slotCount === 1 && rDistToTargetM <= soloLaunchDistM))
      ) {
        r.sprintTrainStatus = 'LAUNCHING';
        r.sprintTrainFilterSide = 0;
      } else {
        const longDiff = Math.abs(targetZ - r.distance);
        const riderNormX = getRiderCorridorNormX(r);
        const refNormX =
          slotIdx > 0 && aheadRider ? getRiderCorridorNormX(aheadRider) : anchorNormX;
        const latDiff = Math.abs(riderNormX - refNormX);
        const behindSprinterOutOfOrder = Boolean(
          sprinterRider &&
            sprIdx >= 0 &&
            slotIdx < sprIdx &&
            r.distance < sprinterRider.distance + (sprIdx - slotIdx) * train.riderSpacingM - 0.8
        );
        const farAheadRegrouping = train.phase === 'ALIGNING' && !isMountainTrain && r.distance > targetZ + 1.4;

        if (!behindSprinterOutOfOrder && !farAheadRegrouping && longDiff <= 2.0 && (slotIdx === 0 || latDiff <= 0.34)) {
          r.sprintTrainStatus = 'IN_TRAIN';
          r.sprintTrainFilterSide = 0;
        } else if (isAnchorSelf) {
          // Anchor-relative ALIGNING: anchor holds its natural line and never gutter-filters sideways
          r.sprintTrainStatus = 'FORMING_TRAIN';
          r.sprintTrainFilterSide = 0;
        } else {
          r.sprintTrainStatus = 'FORMING_TRAIN';
          const upcomingCurv = sampleLookaheadCurvatureRadPerM
            ? sampleLookaheadCurvatureRadPerM(r.distance)
            : 0;
          const filter = evaluateOutsideFilterSteering(
            r,
            targetZ,
            refNormX,
            localNearbyRiders.length > 0 ? localNearbyRiders : frontGroupRiders,
            upcomingCurv
          );
          r.sprintTrainFilterSide = filter.filterSide;
        }
        if (slotIdx > 0 && aheadRider) {
          r.followTargetId = r.sprintTrainFilterSide === 0 ? aheadRider.id : null;
        } else if (slotIdx === 0) {
          r.followTargetId = null;
        }
      }
    }
  }

  // 2B. Publish fastest active PULLING train telemetry so peloton riders, rival trains, and
  //     rival wheel-surfing sprinters immediately match the surge instead of letting a train escape.
  let bestPullTeam: string | null = null;
  let bestPullFrontZ = 0;
  let bestPullTailZ = 0;
  let bestPullSpeedMps = 0;
  let bestPullGroupId: string | null = null;
  for (const train of Object.values(coordinator.activeTrains)) {
    if (train.phase !== 'PULLING' || train.riderIds.length < 2 || train.lookBackWaiting) continue;
    const head = ridersById.get(train.riderIds[0]);
    const tail = ridersById.get(train.riderIds[train.riderIds.length - 1]);
    if (!head || head.hasFinished) continue;
    const trainSpeed = Math.max(train.targetSpeedMps || 0, head.speed || 0);
    if (!bestPullTeam || head.distance > bestPullFrontZ || (Math.abs(head.distance - bestPullFrontZ) <= 5 && trainSpeed > bestPullSpeedMps)) {
      bestPullTeam = train.teamName;
      bestPullFrontZ = head.distance;
      bestPullTailZ = tail && !tail.hasFinished ? tail.distance : Math.max(0, head.distance - (train.riderIds.length - 1) * train.riderSpacingM);
      bestPullSpeedMps = trainSpeed;
      const headGrp = groups.find((g) => g.riderIds.includes(head.id));
      bestPullGroupId = headGrp ? headGrp.id : null;
    }
  }
  coordinator.pullingTrainTeam = bestPullTeam;
  coordinator.pullingTrainFrontZ = bestPullFrontZ;
  coordinator.pullingTrainTailZ = bestPullTailZ;
  coordinator.pullingTrainSpeedMps = bestPullSpeedMps;
  coordinator.pullingTrainGroupId = bestPullGroupId;

  // Feed an accelerating pulling train into lateAttack threat detection so non-train rival domestiques
  // and rival trains close any gap >= 4m immediately instead of conceding an uncontested 3.5km breakaway.
  if (bestPullTeam && bestPullSpeedMps > 0 && distToFinishM <= 6000 && !isSummitFinish) {
    const rivalFrontInGroup = frontGroupRiders
      .filter((r) => r.team !== bestPullTeam)
      .reduce((mx, r) => Math.max(mx, r.distance), 0);
    const pullGapAheadM = Math.max(0, bestPullFrontZ - rivalFrontInGroup);
    const isSurgingAhead = pullGapAheadM >= 4 || bestPullSpeedMps >= pelotonFrontSpeedMps + 0.5;
    if (isSurgingAhead) {
      const effectiveThreatGap = Math.max(pullGapAheadM, 10);
      if (effectiveThreatGap > (coordinator.lateAttackGapM ?? 0)) {
        coordinator.lateAttackGapM = effectiveThreatGap;
        coordinator.lateAttackTargetSpeedMps = Math.max(pelotonFrontSpeedMps + 0.6, bestPullSpeedMps);
        coordinator.lateAttackTeam = bestPullTeam;
      }
    }
  }

  // 3. Rival Wheel-Surfing & Unattached Single-File Chaining (AI):
  //    - Sprint trains (inside final 3km solo / 6km pulling, or 2.5km/4km mid-race banner):
  //      high-sprint / protected AI riders AND nearby unattached riders chain single-file
  //      onto the tail of the pulling sprint train (never cutting into internal train gaps).
  //    - Mountain trains (active on climbs, including summit finishes):
  //      surviving unattached riders chain single-file onto the dominant mountain train's tail
  //      so trains drop riders on watts instead of drifting clear uncontested.
  const activeTrainsSorted = Object.values(coordinator.activeTrains)
    .filter((t) => t.riderIds.length >= 2)
    .sort((a, b) => {
      const pullDiff = (b.phase === 'PULLING' ? 1 : 0) - (a.phase === 'PULLING' ? 1 : 0);
      if (pullDiff !== 0) return pullDiff;
      if (isDecisiveClimbForAiMtn || isSummitFinish) {
        const mtnDiff = (b.trainMode === 'mountain' ? 1 : 0) - (a.trainMode === 'mountain' ? 1 : 0);
        if (mtnDiff !== 0) return mtnDiff;
      } else {
        const sprDiff = (b.trainMode !== 'mountain' ? 1 : 0) - (a.trainMode !== 'mountain' ? 1 : 0);
        if (sprDiff !== 0) return sprDiff;
      }
      return b.teamSprintRating - a.teamSprintRating;
    });
  const pullingTrainsSorted = activeTrainsSorted.filter((t) => t.phase === 'PULLING');
  const activeMountainTrainsSorted = activeTrainsSorted.filter((t) => t.trainMode === 'mountain');

  // Include both frontGroupRiders and any rider within 55m behind an active pulling/mountain train so
  // riders still latch on even if the train just snapped a small gap off the nose of the pack.
  let bestChainFrontZ = bestPullFrontZ;
  for (const mTrain of activeMountainTrainsSorted) {
    const mHead = ridersById.get(mTrain.riderIds[0]);
    if (mHead && !mHead.hasFinished && mHead.distance > bestChainFrontZ) {
      bestChainFrontZ = mHead.distance;
    }
  }
  const hasChainableTrain = pullingTrainsSorted.length > 0 || activeMountainTrainsSorted.length > 0;
  const rawSurfCandidatePool =
    hasChainableTrain && bestChainFrontZ > 0
      ? allRiders.filter(
          (r) =>
            !r.hasFinished &&
            (frontGroupSet.has(r.id) ||
              (r.distance <= bestChainFrontZ + 5 && bestChainFrontZ - r.distance <= 55))
        )
      : frontGroupRiders;
  // Sort front-to-back so the closest riders behind a train's tail claim the immediate wheel first
  // and subsequent surfers chain cleanly single-file behind them.
  const surfCandidatePool = [...rawSurfCandidatePool].sort((a, b) => b.distance - a.distance);
  const maxChainedUnattachedPerTrain = 14;
  const lastWheelByTeam = new Map<string, RiderState | undefined>();
  const chainSlotIdxByTeam = new Map<string, number>();
  const unattachedCountByTeam = new Map<string, number>();
  for (const t of activeTrainsSorted) {
    const tail = ridersById.get(t.riderIds[t.riderIds.length - 1]);
    lastWheelByTeam.set(t.teamName, tail);
    chainSlotIdxByTeam.set(t.teamName, t.riderIds.length);
    unattachedCountByTeam.set(t.teamName, 0);
  }

  // Two-pass front-to-back assignment:
  //   Pass 0: priority sprinters / protected leaders claim the immediate tail wheel first.
  //   Pass 1: unattached riders strictly behind the train's tail chain single-file behind them
  //           (while leaving fresh late-attack chasing domestiques free to pull on the front).
  const hasLateAttackThreat = (coordinator.lateAttackGapM ?? 0) >= 10;
  const assignedSurferIds = new Set<string>();
  const lateChaseDomestiqueByTeam = new Set<string>();
  if (hasLateAttackThreat) {
    const teamBestDom = new Map<string, { id: string; score: number }>();
    for (const r of surfCandidatePool) {
      if (
        r.isPlayer ||
        r.isBonked ||
        r.isUserTeam ||
        !r.team ||
        r.team === coordinator.lateAttackTeam ||
        r.teamRole !== 'domestique' ||
        coordinator.activeTrains[r.team] ||
        activeTrainRiderIds.has(r.id) ||
        r.sprintTrainStatus === 'PEELING_OFF' ||
        !frontGroupSet.has(r.id)
      ) {
        continue;
      }
      const rW = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
      if (rW < 0.25) continue;
      const hasLeader = frontGroupRiders.some(
        (m) =>
          !m.hasFinished &&
          !m.isBonked &&
          m.id !== r.id &&
          m.team === r.team &&
          (m.isProtectedSprinter || m.teamRole === 'leader' || (m.maxSprintPower || 0) >= 1150)
      );
      if (!hasLeader) continue;
      const score = rW * 1000 + r.distance * 0.01;
      const prev = teamBestDom.get(r.team);
      if (!prev || score > prev.score || (score === prev.score && r.id < prev.id)) {
        teamBestDom.set(r.team, { id: r.id, score });
      }
    }
    for (const entry of teamBestDom.values()) {
      lateChaseDomestiqueByTeam.add(entry.id);
    }
  }

  const prioritySurfPool = [...rawSurfCandidatePool].sort((a, b) => {
    const aProt = a.isProtectedSprinter ? 1 : 0;
    const bProt = b.isProtectedSprinter ? 1 : 0;
    if (aProt !== bProt) return bProt - aProt;
    const aLead = a.teamRole === 'leader' ? 1 : 0;
    const bLead = b.teamRole === 'leader' ? 1 : 0;
    if (aLead !== bLead) return bLead - aLead;
    const pDiff = (b.maxSprintPower || 0) - (a.maxSprintPower || 0);
    if (Math.abs(pDiff) > 1e-6) return pDiff;
    return b.distance - a.distance;
  });

  for (let pass = 0; pass < 2; pass++) {
    const passCandidates = pass === 0 ? prioritySurfPool : surfCandidatePool;
    for (const r of passCandidates) {
      if (
        activeTrainRiderIds.has(r.id) ||
        assignedSurferIds.has(r.id) ||
        r.sprintTrainStatus === 'PEELING_OFF'
      ) {
        continue;
      }

      const rDistToFinishM = Math.max(0, totalDistanceMeters - r.distance);
      const isHighSprintAi =
        !r.isPlayer &&
        !r.isBonked &&
        (r.maxSprintPower >= SPRINT_TRAIN_SOLO_SPRINTER_MIN_PMAX ||
          r.isProtectedSprinter ||
          r.teamTarget === 'sprint');
      const isPullReactiveSprinter =
        !r.isPlayer &&
        !r.isBonked &&
        (r.isProtectedSprinter ||
          (r.teamRole !== 'domestique' &&
            (isHighSprintAi || (r.maxSprintPower || 0) >= 1120 || r.teamRole === 'leader')));

      const ownTeamTrain = r.team ? coordinator.activeTrains[r.team] : undefined;
      const hasActiveTeamTrain = Boolean(ownTeamTrain);
      const hasPullingTeamTrain = Boolean(ownTeamTrain && ownTeamTrain.phase === 'PULLING');
      const sameTeamHealthyCount = r.team
        ? frontGroupRiders.filter(
            (m) => m.team === r.team && !m.isBonked && m.sprintTrainStatus !== 'PEELING_OFF'
          ).length
        : 1;

      const rWPrimeRatio = r.wPrimeMax > 0 ? r.wPrimeBal / r.wPrimeMax : 1.0;
      const rivalPullingTrain = pullingTrainsSorted.find((t) => t.teamName !== r.team);
      const rivalMountainTrain = activeMountainTrainsSorted.find((t) => t.teamName !== r.team);
      const standardRivalTrain =
        activeTrainsSorted.find((t) => t.teamName !== r.team && t.trainMode !== 'mountain') ||
        activeTrainsSorted.find((t) => t.trainMode !== 'mountain');

      const canSurfTrain = (targetTrain: TrainAnchor | undefined, isPullReactive: boolean): boolean => {
        if (!targetTrain) return false;
        if (targetTrain.trainMode === 'mountain') {
          const tail = ridersById.get(targetTrain.riderIds[targetTrain.riderIds.length - 1]);
          if (!tail || tail.hasFinished) return false;
          const head = ridersById.get(targetTrain.riderIds[0]);
          if (!head || head.hasFinished) return false;
          // Detach unattached climbing rivals from wheel-surfing a lagging mountain train
          if (isClimbingRivalCandidate(r)) {
            const laggingM = targetTrain.rivalThreatGapM ?? 0;
            const laggingSec = targetTrain.rivalThreatGapSec ?? 0;
            if (
              laggingM >= aiMtnCfg.surferDetachGapM ||
              laggingSec >= aiMtnCfg.surferDetachGapSec
            ) {
              return false;
            }
          }
          return r.distance <= head.distance + 4 && head.distance - r.distance <= 55;
        }
        const isBanner = targetTrain.targetKind === 'banner';
        if (isBanner) {
          if (isDecisiveClimbForAiMtn) return false;
          const bannerDistM = targetTrain.targetDistanceM ?? totalDistanceMeters;
          const distToBannerM = bannerDistM - r.distance;
          if (distToBannerM <= 0) return false;
          const maxWinM = isPullReactive
            ? SPRINT_TRAIN_BANNER_PULL_WHEEL_SURF_START_METERS
            : SPRINT_TRAIN_BANNER_WHEEL_SURF_START_METERS;
          if (distToBannerM > maxWinM) return false;
          return (
            getSprintBannerRemainingPointsPlaces({ distanceKm: bannerDistM / 1000 }, allRiders) > 0
          );
        }
        if (isSummitFinish) return false;
        const maxWinM = isPullReactive
          ? SPRINT_TRAIN_PULL_WHEEL_SURF_START_METERS
          : SPRINT_TRAIN_WHEEL_SURF_START_METERS;
        return rDistToFinishM <= maxWinM;
      };

      const isBehindTrainTail = (t: TrainAnchor | undefined): boolean => {
        if (!t) return false;
        const tail =
          lastWheelByTeam.get(t.teamName) ?? ridersById.get(t.riderIds[t.riderIds.length - 1]);
        return Boolean(tail && !tail.hasFinished && r.distance <= tail.distance + 0.5);
      };
      const hasChainRoom = (t: TrainAnchor | undefined): boolean =>
        Boolean(t && (unattachedCountByTeam.get(t.teamName) ?? 0) < maxChainedUnattachedPerTrain);

      let shouldSurfPullingTrain = false;
      let shouldSurfStandard = false;
      let shouldSurfMountainTrain = false;
      let shouldSurfUnattachedPulling = false;

      if (pass === 0) {
        shouldSurfPullingTrain = Boolean(
          rivalPullingTrain &&
            isPullReactiveSprinter &&
            !hasPullingTeamTrain &&
            canSurfTrain(rivalPullingTrain, true) &&
            isBehindTrainTail(rivalPullingTrain)
        );
        shouldSurfStandard = Boolean(
          isHighSprintAi &&
            !hasActiveTeamTrain &&
            sameTeamHealthyCount <= 1 &&
            canSurfTrain(standardRivalTrain, false) &&
            isBehindTrainTail(standardRivalTrain)
        );
      } else {
        const isUnattachedEligible =
          !r.isPlayer && !r.isBonked && !hasActiveTeamTrain && rWPrimeRatio > 0.14;
        shouldSurfMountainTrain = Boolean(
          rivalMountainTrain &&
            isUnattachedEligible &&
            canSurfTrain(rivalMountainTrain, true) &&
            isBehindTrainTail(rivalMountainTrain) &&
            hasChainRoom(rivalMountainTrain)
        );
        shouldSurfUnattachedPulling = Boolean(
          rivalPullingTrain &&
            isUnattachedEligible &&
            !lateChaseDomestiqueByTeam.has(r.id) &&
            rivalPullingTrain.trainMode !== 'mountain' &&
            canSurfTrain(rivalPullingTrain, true) &&
            isBehindTrainTail(rivalPullingTrain) &&
            hasChainRoom(rivalPullingTrain)
        );
      }

      if (
        shouldSurfPullingTrain ||
        shouldSurfMountainTrain ||
        shouldSurfUnattachedPulling ||
        shouldSurfStandard
      ) {
        assignedSurferIds.add(r.id);
        const rivalTrain =
          (shouldSurfPullingTrain ? rivalPullingTrain : undefined) ||
          (shouldSurfMountainTrain ? rivalMountainTrain : undefined) ||
          (shouldSurfUnattachedPulling ? rivalPullingTrain : undefined) ||
          standardRivalTrain!;
        const surfIsMountain = rivalTrain.trainMode === 'mountain';
        const isPrioritySprinterSurfer = shouldSurfPullingTrain || shouldSurfStandard;
        const chainSlotIdx =
          chainSlotIdxByTeam.get(rivalTrain.teamName) ?? rivalTrain.riderIds.length;
        const tailRider = lastWheelByTeam.get(rivalTrain.teamName);
        const targetZ = tailRider
          ? tailRider.distance - rivalTrain.riderSpacingM
          : rivalTrain.anchorZ - chainSlotIdx * rivalTrain.riderSpacingM;
        const surfIsBanner = rivalTrain.targetKind === 'banner';
        const surfTargetDistM =
          surfIsBanner && typeof rivalTrain.targetDistanceM === 'number'
            ? rivalTrain.targetDistanceM
            : totalDistanceMeters;
        const rDistToSurfTargetM = Math.max(0, surfTargetDistM - r.distance);

        r.sprintTrainTeam = null;
        r.sprintTrainPhase = null;
        r.sprintTrainMode = surfIsMountain ? 'mountain' : 'sprint';
        r.sprintTrainSurfTargetTeam = rivalTrain.teamName;
        r.sprintTrainLaneIndex = rivalTrain.laneIndex;
        r.sprintTrainLaneNormX = rivalTrain.laneNormX;
        r.sprintTrainSlotIndex = chainSlotIdx;
        r.sprintTrainSlotCount = chainSlotIdx + 1;
        r.sprintTrainAnchorZ = rivalTrain.anchorZ;
        r.sprintTrainTargetZ = targetZ;
        r.sprintTrainFullGas = false;
        r.sprintTrainMicroSurgeTimer = 0;

        const rawSurferLaunchDistM = getSprinterDynamicLaunchDistM(r, false);
        const surferLaunchDistM = surfIsBanner
          ? clamp(rawSurferLaunchDistM, 220, 260)
          : rawSurferLaunchDistM;
        if (!surfIsMountain && isPrioritySprinterSurfer && rDistToSurfTargetM <= surferLaunchDistM) {
          r.sprintTrainStatus = 'LAUNCHING';
          r.sprintTrainFilterSide = 0;
          r.followTargetId = null;
        } else {
          r.sprintTrainStatus = 'WHEEL_SURFING';
          const closeOnSurfedWheel = Boolean(
            tailRider &&
              !tailRider.hasFinished &&
              tailRider.distance - r.distance >= -0.4 &&
              tailRider.distance - r.distance <= 5.2
          );
          if (closeOnSurfedWheel) {
            r.sprintTrainFilterSide = 0;
            r.followTargetId = tailRider!.id;
          } else {
            const upcomingCurv = sampleLookaheadCurvatureRadPerM
              ? sampleLookaheadCurvatureRadPerM(r.distance)
              : 0;
            const filter = evaluateOutsideFilterSteering(
              r,
              targetZ,
              rivalTrain.laneNormX,
              surfCandidatePool,
              upcomingCurv
            );
            r.sprintTrainFilterSide = filter.filterSide;
            r.followTargetId = tailRider && filter.filterSide === 0 ? tailRider.id : null;
          }
          // Advance the single-file tail pointer so subsequent surfers chain behind this rider
          if (r.distance <= (tailRider?.distance ?? Infinity) + 0.5) {
            lastWheelByTeam.set(rivalTrain.teamName, r);
            chainSlotIdxByTeam.set(rivalTrain.teamName, chainSlotIdx + 1);
            if (!isPrioritySprinterSurfer) {
              unattachedCountByTeam.set(
                rivalTrain.teamName,
                (unattachedCountByTeam.get(rivalTrain.teamName) ?? 0) + 1
              );
            }
          }
        }
      } else if (pass === 1 && r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
        if (r.sprintTrainMode === 'mountain') {
          clearRiderSprintTrainFields(r);
        } else if (distToFinishM > SPRINT_TRAIN_HUD_UNLOCK_METERS) {
          applyPostBannerEaseBack(r);
        } else {
          clearRiderSprintTrainFields(r);
        }
      }
    }
  }
}

export interface SprintTrainAiDirective {
  targetPower: number;
  posture: AeroPosture;
  role: TacticalRole;
  followTargetId?: string | null;
}

function computeRequiredPowerForRiderSpeed(
  rider: RiderState,
  targetSpeedMps: number,
  posture: AeroPosture,
  accelTimeConstantSec = 1.4
): number {
  const totalMassKg = Math.max(45, (rider.weightKg || 72) + (rider.bikeWeightKg || 7.5));
  return calculateRequiredPowerForSpeed({
    currentSpeedMps: Math.max(3.0, rider.speed || 13.5),
    targetSpeedMps: Math.max(3.0, targetSpeedMps),
    totalMassKg,
    gradient: rider.currentGradient ?? 0,
    cdaBase: rider.cdaBase || 0.275,
    draftReduction: rider.draftBenefit ?? 0,
    posture,
    accelTimeConstantSec,
  });
}

/**
 * Computes distance-budgeted pulling power for slotIndex === 0 during PULLING.
 * - Budgets usable W' (above the 10-15% peel-off threshold) across the rider's assigned distance slice:
 *   sliceLength = (distanceToFinish - 250m) / remainingPullers.
 * - Enforces Distance-Based Effort Caps:
 *   - > 1.5km to go: 105-110% CP
 *   - 1.5km - 600m to go: 115-125% CP
 *   - < 600m to go: uncapped full anaerobic sprint until W' hits 10-15% peel-off threshold
 */
export function computeDistanceBudgetedPullWatts(
  rider: RiderState,
  train: TrainAnchor | undefined,
  distToTargetM: number
): { targetPower: number; posture: AeroPosture; capRatio: number } {
  const cp = Math.max(180, rider.criticalPower || 340);
  const pmax = Math.max(cp * 2.2, rider.maxSprintPower || 1100);
  const isBannerTarget = train?.targetKind === 'banner';
  const peelRatio = isBannerTarget
    ? SPRINT_TRAIN_BANNER_PEEL_OFF_WPRIME_RATIO
    : SPRINT_TRAIN_PEEL_OFF_WPRIME_RATIO;

  const usableWPrimeJ = Math.max(
    0,
    (rider.wPrimeBal ?? 0) - (rider.wPrimeMax ?? 20000) * peelRatio
  );

  const remainingPullers = train ? getRemainingTrainPullersCount(train) : 1;
  const handoffDistM =
    train && train.currentPullerId === rider.id && train.currentPullerHandoffDistM > 0
      ? train.currentPullerHandoffDistM
      : remainingPullers <= 1
      ? SPRINT_TRAIN_SPRINTER_LAUNCH_METERS
      : Math.max(
          SPRINT_TRAIN_TARGET_LAUNCH_DIST_M,
          distToTargetM - Math.max(0, distToTargetM - SPRINT_TRAIN_TARGET_LAUNCH_DIST_M) / remainingPullers
        );

  const remainingSliceM = Math.max(40, distToTargetM - handoffDistM);
  const estSpeed = Math.max(12.5, rider.speed || 14.5);
  const sliceTimeSec = Math.max(3.5, remainingSliceM / estSpeed);
  const budgetedWatts = cp + usableWPrimeJ / sliceTimeSec;

  if (isBannerTarget) {
    // Mid-race Sprint Banner conservative pacing tiers (preserve W' for later in the stage):
    // Tier 1: > 1.5km -> 102-106% CP steady tempo
    if (distToTargetM > SPRINT_TRAIN_MID_RAMP_DIST_M) {
      const t = clamp((4000 - distToTargetM) / (4000 - SPRINT_TRAIN_MID_RAMP_DIST_M), 0, 1);
      const capRatio = 1.02 + t * 0.04; // 1.02 -> 1.06
      const capWatts = cp * capRatio;
      const floorWatts = cp * 1.00;
      const targetWatts = Math.round(clamp(budgetedWatts, Math.min(floorWatts, capWatts), capWatts));
      return { targetPower: targetWatts, posture: 'aero-tuck', capRatio };
    }

    // Tier 2: 1.5km - 600m -> 108-118% CP (AI) / 112-125% CP (player Full Gas)
    if (distToTargetM >= SPRINT_TRAIN_FINAL_LEADOUT_DIST_M) {
      const t = clamp(
        (SPRINT_TRAIN_MID_RAMP_DIST_M - distToTargetM) /
          (SPRINT_TRAIN_MID_RAMP_DIST_M - SPRINT_TRAIN_FINAL_LEADOUT_DIST_M),
        0,
        1
      );
      const isPlayerFullGas = Boolean(train?.isPlayerTeam && train?.fullGasActive);
      const capRatio = isPlayerFullGas ? 1.12 + t * 0.13 : 1.08 + t * 0.10;
      const capWatts = cp * capRatio;
      const floorWatts = cp * (isPlayerFullGas ? 1.10 + t * 0.08 : 1.06 + t * 0.06);
      const targetWatts = Math.round(clamp(budgetedWatts, Math.min(floorWatts, capWatts), capWatts));
      return { targetPower: targetWatts, posture: 'aero-tuck', capRatio };
    }

    // Tier 3: < 600m to Sprint Banner -> controlled anaerobic lead-out capped at ~145% CP / 82% Pmax
    const maxBannerLeadoutWatts = Math.min(pmax * 0.82, cp * 1.48);
    const minBannerLeadoutWatts = Math.min(maxBannerLeadoutWatts, cp * 1.32);
    const bannerLeadoutWatts = Math.round(
      clamp(budgetedWatts, minBannerLeadoutWatts, maxBannerLeadoutWatts)
    );
    return {
      targetPower: bannerLeadoutWatts,
      posture: distToTargetM <= 350 ? 'drops' : 'aero-tuck',
      capRatio: bannerLeadoutWatts / cp,
    };
  }

  // Finish-line pacing tiers:
  // Tier 1: > 1.5km to go -> cap at 105-110% CP (high, steady tempo without draining W' early)
  if (distToTargetM > SPRINT_TRAIN_MID_RAMP_DIST_M) {
    const t = clamp((4000 - distToTargetM) / (4000 - SPRINT_TRAIN_MID_RAMP_DIST_M), 0, 1);
    const capRatio = 1.05 + t * 0.05; // 1.05 -> 1.10
    const capWatts = cp * capRatio;
    const floorWatts = cp * 1.02;
    const targetWatts = Math.round(clamp(budgetedWatts, Math.min(floorWatts, capWatts), capWatts));
    return { targetPower: targetWatts, posture: 'aero-tuck', capRatio };
  }

  // Tier 2: 1.5km - 600m to go -> ramp effort to 115-125% CP (118-138% CP when player commands Full Gas)
  // in fast aero-tuck so speed builds decisively into the final 600m lead-out
  if (distToTargetM >= SPRINT_TRAIN_FINAL_LEADOUT_DIST_M) {
    const t = clamp(
      (SPRINT_TRAIN_MID_RAMP_DIST_M - distToTargetM) /
        (SPRINT_TRAIN_MID_RAMP_DIST_M - SPRINT_TRAIN_FINAL_LEADOUT_DIST_M),
      0,
      1
    );
    const isPlayerFullGas = Boolean(train?.isPlayerTeam && train?.fullGasActive);
    const capRatio = isPlayerFullGas ? 1.18 + t * 0.20 : 1.15 + t * 0.10; // Player Full Gas: 1.18 -> 1.38; AI: 1.15 -> 1.25
    const capWatts = cp * capRatio;
    const floorWatts = cp * (isPlayerFullGas ? 1.18 + t * 0.14 : 1.15 + t * 0.06);
    const targetWatts = Math.round(clamp(budgetedWatts, Math.min(floorWatts, capWatts), capWatts));
    return { targetPower: targetWatts, posture: 'aero-tuck', capRatio };
  }

  // Tier 3: < 600m to go (Final Lead-Out) -> uncapped full anaerobic sprint until W' peel-off
  const fullAnaerobicWatts = Math.round(
    Math.min(pmax * 0.96, Math.max(cp * 1.65, budgetedWatts))
  );
  return {
    targetPower: fullAnaerobicWatts,
    posture: distToTargetM <= 400 ? 'standing' : 'drops',
    capRatio: fullAnaerobicWatts / cp,
  };
}

/**
 * Computes wattage, posture, and tactical role for any AI rider actively participating in a
 * Sprint Train (FORMING_TRAIN, IN_TRAIN, PEELING_OFF, LAUNCHING, WHEEL_SURFING).
 * Returns null if the rider is IDLE and should use normal race AI logic.
 */
export function evaluateSprintTrainAiDirective(
  rider: RiderState,
  allRiders: RiderState[],
  coordinator: SprintTrainCoordinatorState | undefined,
  totalDistanceMeters: number
): SprintTrainAiDirective | null {
  const status: SprintTrainRiderStatus = rider.sprintTrainStatus || 'IDLE';
  if (status === 'IDLE') return null;

  const cp = Math.max(180, rider.criticalPower || 340);
  const pmax = Math.max(cp * 2.2, rider.maxSprintPower || 1100);
  const trainTeam =
    status === 'WHEEL_SURFING'
      ? rider.sprintTrainSurfTargetTeam
      : rider.sprintTrainTeam || rider.sprintTrainSurfTargetTeam;
  const train = trainTeam && coordinator ? coordinator.activeTrains[trainTeam] : undefined;
  const isBannerTarget = train?.targetKind === 'banner';
  const targetDistM =
    isBannerTarget && typeof train?.targetDistanceM === 'number' && Number.isFinite(train.targetDistanceM)
      ? train.targetDistanceM
      : totalDistanceMeters;
  const distToFinishM = Math.max(0, totalDistanceMeters - rider.distance);
  const distToTargetM = Math.max(0, targetDistM - rider.distance);

  // 1. Clean Peel-Off: sharp wattage drop while steering hard away from laneX
  if (status === 'PEELING_OFF') {
    return {
      targetPower: Math.round(cp * 0.56),
      posture: 'hoods',
      role: 'recover',
      followTargetId: null,
    };
  }

  // 2. Final Launch: Protected Sprinter or Wheel-Surfer explodes at W'-budgeted sprint power
  if (status === 'LAUNCHING') {
    const wRatio = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
    if (isBannerTarget) {
      if (wRatio <= SPRINT_TRAIN_BANNER_LAUNCH_WPRIME_FLOOR) {
        return {
          targetPower: Math.round(cp * 1.08),
          posture: 'drops',
          role: 'attack',
          followTargetId: null,
        };
      }
      const budgetedSprintWatts = calculateSprintPower(rider, {
        distToGoMeters: Math.max(1, distToTargetM),
        drainMultiplier: 1.0,
      });
      const bannerSprintFloor =
        wRatio > 0.25 && distToTargetM <= 260 ? Math.max(cp * 1.55, pmax * 0.80) : cp * 1.25;
      const launchWatts = Math.round(
        Math.min(pmax * 0.88, Math.max(budgetedSprintWatts, bannerSprintFloor))
      );
      return {
        targetPower: launchWatts,
        posture: 'standing',
        role: 'attack',
        followTargetId: null,
      };
    }

    const budgetedSprintWatts = calculateSprintPower(rider, {
      distToGoMeters: Math.max(1, distToFinishM),
      drainMultiplier: 1.0,
    });
    const fullSprintFloor = wRatio > 0.08 && distToFinishM <= 340 ? Math.max(cp * 1.75, pmax * 0.94) : cp * 1.35;
    const launchWatts = Math.round(Math.min(pmax, Math.max(budgetedSprintWatts, fullSprintFloor)));
    return {
      targetPower: launchWatts,
      posture: 'standing',
      role: 'attack',
      followTargetId: null,
    };
  }

  const slotIdx = rider.sprintTrainSlotIndex ?? 0;
  const targetZ = rider.sprintTrainTargetZ ?? rider.distance;
  const zErr = targetZ - rider.distance; // positive = rider is behind their assigned slotZ

  // Identify rider immediately ahead in the train (or previous chained surfer) for clean wheel-lock
  let aheadRiderId: string | null = null;
  if (train) {
    if (status === 'WHEEL_SURFING') {
      const chainedTarget =
        rider.followTargetId && rider.followTargetId !== rider.id
          ? allRiders.find(
              (r) =>
                r.id === rider.followTargetId &&
                !r.hasFinished &&
                r.sprintTrainStatus !== 'PEELING_OFF' &&
                r.distance >= rider.distance - 0.5
            )
          : undefined;
      aheadRiderId = chainedTarget
        ? chainedTarget.id
        : train.riderIds[train.riderIds.length - 1] ?? null;
    } else if (slotIdx > 0) {
      aheadRiderId = train.riderIds[slotIdx - 1] ?? null;
    }
  }
  const aheadRider = aheadRiderId ? allRiders.find((r) => r.id === aheadRiderId) : undefined;

  // 3. WHEEL_SURFING: Rival sprinter / unattached rider chains single-file onto the tail of the top/pulling train
  if (status === 'WHEEL_SURFING') {
    const wRatioSurf = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
    const isTargetPulling = Boolean(train && train.phase === 'PULLING');
    const isSurfingMountain = (train?.trainMode ?? rider.sprintTrainMode) === 'mountain';
    const wheelGapM = aheadRider ? computeSprintTrainWheelGapM(aheadRider, rider) : Math.max(0, zErr);
    if (isSurfingMountain) {
      const grad = rider.currentGradient ?? 0.05;
      const climbPosture: AeroPosture = grad >= 0.05 ? 'hoods' : 'drops';
      const maxCloseMps = isTargetPulling && wheelGapM > 1.0 ? 1.1 : 0.75;
      const targetSpeed = aheadRider
        ? Math.max(
            3.0,
            aheadRider.speed + clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.75, -0.40, maxCloseMps)
          )
        : Math.max(3.0, train?.targetSpeedMps || train?.pelotonFrontSpeedMps || rider.speed || 5.5);
      const matchWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, climbPosture, 0.85);
      const surfCap =
        isTargetPulling && wRatioSurf > 0.15
          ? cp * (wheelGapM > 1.15 ? 1.24 : 1.14)
          : cp * (wheelGapM > 1.15 ? 1.16 : 1.06);
      const targetWatts = Math.round(clamp(matchWatts, cp * 0.45, surfCap));
      return {
        targetPower: targetWatts,
        posture: climbPosture,
        role: 'draft',
        followTargetId: aheadRiderId,
      };
    }
    const maxCloseMps = isTargetPulling && wheelGapM > 1.0 ? 1.85 : 1.15;
    const targetSpeed = aheadRider
      ? aheadRider.speed + clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 1.15, -0.45, maxCloseMps)
      : (train?.targetSpeedMps || train?.pelotonFrontSpeedMps || rider.speed || 14.0);
    const surfPushTax = Math.min(60, rider.trafficPushTaxWatts ?? 0);
    const matchWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, 'drops', 0.65) + surfPushTax;
    const surfCap =
      isTargetPulling && wRatioSurf > 0.15
        ? Math.min(pmax * 0.88, cp * (wheelGapM > 1.15 ? 1.56 : 1.42))
        : cp * 1.38;
    const targetWatts = Math.round(clamp(matchWatts, cp * 0.55, surfCap));
    return {
      targetPower: targetWatts,
      posture: 'drops',
      role: 'draft',
      followTargetId: aheadRiderId,
    };
  }

  const isMountainTrain = (train?.trainMode ?? rider.sprintTrainMode) === 'mountain';
  const minSpeedFloorMps = isMountainTrain ? 3.0 : 10.0;
  const phase: SprintTrainPhase =
    train?.phase ??
    rider.sprintTrainPhase ??
    (train?.fullGasActive || rider.sprintTrainFullGas ? 'PULLING' : 'ALIGNING');
  const pelotonFrontSpeedMps = Math.max(
    minSpeedFloorMps,
    train?.pelotonFrontSpeedMps || train?.targetSpeedMps || rider.speed || (isMountainTrain ? 5.5 : 13.8)
  );

  // 4. ALIGNING phase (Form Train):
  //    - Sprint Train: teammates behind slot surge up to ~125% CP; slot 0 holds peloton speed.
  //    - Mountain Train: once aligned on a climb, slot 0 IMMEDIATELY rides hard selection tempo
  //      (95-102% CP) with smooth look-back throttling and rotates helpers at 20-25% W'.
  if (phase === 'ALIGNING') {
    const sprinterRider = train ? allRiders.find((r) => r.id === train.protectedSprinterId) : undefined;
    const baseAlignSpeedMps = sprinterRider
      ? Math.max(pelotonFrontSpeedMps, Math.min(pelotonFrontSpeedMps + 0.6, sprinterRider.speed || pelotonFrontSpeedMps))
      : pelotonFrontSpeedMps;
    const wRatioAlign = rider.wPrimeMax > 0 ? rider.wPrimeBal / rider.wPrimeMax : 1.0;
    const canPayFormWattTax = wRatioAlign > SPRINT_TRAIN_FORM_SURGE_MIN_WPRIME_RATIO;
    const formSurgeCapWatts = Math.min(pmax * 0.90, cp * SPRINT_TRAIN_FORM_SURGE_MAX_CP_RATIO);

    // Mountain Train ALIGNING: immediate selection tempo for slot 0 + climb-safe wheel-lock for helpers
    if (isMountainTrain) {
      if (train) {
        const ridersById = new Map<string, RiderState>(allRiders.map((r) => [r.id, r]));
        evaluateTrainLookBackCheck(train, ridersById);
      }

      const climbPosture: AeroPosture = (rider.currentGradient ?? 0.05) >= 0.05 ? 'hoods' : 'drops';
      const isFilteringOutside = rider.sprintTrainFilterSide === -1 || rider.sprintTrainFilterSide === 1;

      if (slotIdx === 0) {
        // Still moving up behind assigned front position while assembling -> climb-safe catchup
        if ((zErr > 1.2 || isFilteringOutside) && canPayFormWattTax) {
          const catchDeltaMps = clamp(zErr * 0.25, 0.35, 1.05);
          const reqWatts = computeRequiredPowerForRiderSpeed(
            rider,
            Math.max(baseAlignSpeedMps, pelotonFrontSpeedMps) + catchDeltaMps,
            climbPosture,
            1.1
          );
          return {
            targetPower: Math.round(clamp(reqWatts, cp * 0.95, cp * 1.18)),
            posture: climbPosture,
            role: 'pull',
            followTargetId: null,
          };
        }

        // Aligned on climb: immediately ride hard selection tempo (95-102% CP)
        const [minTempoRatio, maxTempoRatio] = TEAM_TACTICS_CONFIG.mountainTrain.tempoPowerRange;
        const gradScale = clamp(((rider.currentGradient ?? 0.05) - 0.045) / 0.055, 0, 1);
        const baseTempoWatts = cp * (minTempoRatio + gradScale * (maxTempoRatio - minTempoRatio));
        const throttle = clamp(train?.lookBackThrottleFactor ?? 0, 0, 1);
        // Smooth look-back ease if leader opens > 2.2m gap during steady mountain tempo
        const easeFloorWatts = cp * 0.88;
        const targetWatts = Math.round(baseTempoWatts * (1 - throttle) + easeFloorWatts * throttle);
        return {
          targetPower: targetWatts,
          posture: climbPosture,
          role: 'pull',
          followTargetId: null,
        };
      }

      // Trailing mountain helpers (slotIdx > 0) during ALIGNING: lock onto slotIdx - 1 in draft
      const aheadIsValidWheel = Boolean(
        aheadRider &&
          aheadRider.distance > rider.distance + 0.2 &&
          aheadRider.distance - rider.distance <= 8.5
      );
      const wheelGapM =
        aheadRider && aheadIsValidWheel
          ? computeSprintTrainWheelGapM(aheadRider, rider)
          : Math.max(0, zErr);
      if (zErr > 0.6 || isFilteringOutside) {
        const catchDelta = clamp(zErr * 0.25, 0.25, 0.95);
        const targetSpeed = Math.max(minSpeedFloorMps, (aheadRider?.speed || baseAlignSpeedMps) + catchDelta);
        const reqWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, climbPosture, 1.05);
        const capW = canPayFormWattTax ? cp * 1.20 : cp * 1.00;
        return {
          targetPower: Math.round(clamp(reqWatts, cp * 0.50, capW)),
          posture: climbPosture,
          role: 'draft',
          followTargetId: !isFilteringOutside && aheadIsValidWheel ? aheadRiderId : null,
        };
      }
      const refSpeed = aheadRider && aheadIsValidWheel ? aheadRider.speed : baseAlignSpeedMps;
      const fineDelta = clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.50, -0.35, 0.40);
      const targetSpeed = Math.max(minSpeedFloorMps, refSpeed + fineDelta);
      const reqWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, climbPosture, 1.05);
      return {
        targetPower: Math.round(clamp(reqWatts, cp * 0.40, cp * 1.05)),
        posture: climbPosture,
        role: 'draft',
        followTargetId: aheadIsValidWheel ? aheadRiderId : null,
      };
    }

    // Sit-up / hold rule: any train rider ahead of their assigned slot (> 1.0m) holds peloton pace
    // if near their spot (<= 2.5m ahead), or eases in hoods to let the train regroup if > 2.5m ahead.
    if (zErr < -1.0) {
      const aheadErrM = -zErr;
      const desiredClosingMps = clamp(Math.sqrt(2 * 0.06 * Math.max(0, aheadErrM - 2.5)), 0.0, 1.8);
      const sitUpSpeed = Math.max(9.0, baseAlignSpeedMps - desiredClosingMps);
      const needsSpinUp = rider.speed < sitUpSpeed - 0.12;
      const isHoldingClose = aheadErrM <= 2.5;
      const sitUpPosture: AeroPosture = needsSpinUp || isHoldingClose ? 'aero-tuck' : 'hoods';
      const sitUpReqWatts = computeRequiredPowerForRiderSpeed(rider, sitUpSpeed, sitUpPosture, 1.1);
      const sitUpCap = needsSpinUp
        ? cp * 1.00
        : isHoldingClose
        ? cp * 0.96
        : aheadErrM > 8.0
        ? cp * 0.45
        : cp * 0.72;
      const sitUpFloor = aheadErrM > 8.0 ? cp * 0.15 : cp * 0.28;
      return {
        targetPower: Math.round(clamp(sitUpReqWatts, sitUpFloor, sitUpCap)),
        posture: sitUpPosture,
        role: needsSpinUp || isHoldingClose ? 'pull' : 'recover',
        followTargetId: null,
      };
    }

    if (slotIdx === 0) {
      const packFrontGapM = train?.packFrontGapM ?? 0;
      const isBehindFrontRows = packFrontGapM > 3.0;
      const slot1WaitLim = isBehindFrontRows ? 3.2 : 2.0;
      const sprinterWaitLim = isBehindFrontRows ? 3.5 : 2.0;
      const waitingForAssembly = Boolean(
        train && (train.slot1GapM > slot1WaitLim || train.sprinterGapM > sprinterWaitLim)
      );
      if (waitingForAssembly && zErr <= 0.0) {
        const waitSpeed = Math.max(9.5, baseAlignSpeedMps - (isBehindFrontRows ? 0.05 : 0.20));
        const waitWatts = computeRequiredPowerForRiderSpeed(rider, waitSpeed, 'hoods', 1.3);
        return {
          targetPower: Math.round(clamp(waitWatts, cp * 0.30, cp * 0.90)),
          posture: 'hoods',
          role: 'pull',
          followTargetId: null,
        };
      }

      // AI & autonomous domestique trains in ALIGNING respond to late flyers OR rival pulling trains by ramping slot 0 tempo
      const isManualHumanTrainSlot = train ? (train.isHumanLeaderControlled ?? train.isPlayerTeam) : false;
      const rivalLateAttackGapM = coordinator?.lateAttackGapM ?? 0;
      const rivalPullThreat = Boolean(
        train &&
          !isManualHumanTrainSlot &&
          coordinator?.pullingTrainTeam &&
          coordinator.pullingTrainTeam !== train.teamName
      );
      const shouldRivalTrainChaseLateAttack = Boolean(
        train &&
          !isManualHumanTrainSlot &&
          (rivalPullThreat || (rivalLateAttackGapM >= 10 && train.teamName !== coordinator?.lateAttackTeam))
      );
      if (shouldRivalTrainChaseLateAttack) {
        const threatSpeed = Math.max(
          coordinator?.lateAttackTargetSpeedMps || 0,
          rivalPullThreat ? coordinator?.pullingTrainSpeedMps || 0 : 0,
          pelotonFrontSpeedMps
        );
        const chaseTargetSpeed = Math.max(pelotonFrontSpeedMps + 0.85, threatSpeed + 0.45);
        const chaseReqWatts = computeRequiredPowerForRiderSpeed(rider, chaseTargetSpeed, 'aero-tuck', 1.2);
        const maxChaseCap = rivalLateAttackGapM >= 35 || rivalPullThreat ? cp * 1.32 : cp * 1.18;
        const chaseWatts = Math.round(clamp(chaseReqWatts, cp * 1.08, maxChaseCap));
        return {
          targetPower: chaseWatts,
          posture: 'aero-tuck',
          role: 'pull',
          followTargetId: null,
        };
      }

      const pushTaxW = Math.min(30, rider.trafficPushTaxWatts ?? 0);
      const isFilteringOutside = rider.sprintTrainFilterSide === -1 || rider.sprintTrainFilterSide === 1;
      const isBehindSlotPos = zErr > 0.6 || isFilteringOutside;

      // Only riders behind their target train position (or filtering around traffic behind it)
      // surge up to ~125% CP (until W' reserve hits 30%).
      if (isBehindSlotPos && canPayFormWattTax) {
        const catchDeltaMps = clamp(Math.max(zErr, packFrontGapM * 0.35) * 0.30, 0.45, 1.45);
        const targetSurgeSpeed = Math.max(baseAlignSpeedMps, pelotonFrontSpeedMps) + catchDeltaMps;
        const rawReqWatts =
          computeRequiredPowerForRiderSpeed(rider, targetSurgeSpeed, 'aero-tuck', 1.05) + pushTaxW;
        const surgeFloor =
          zErr > 2.5 || isFilteringOutside ? Math.min(formSurgeCapWatts, cp * 1.05) : cp * 0.96;
        const surgeWatts = Math.round(clamp(rawReqWatts, surgeFloor, formSurgeCapWatts));
        return {
          targetPower: surgeWatts,
          posture: 'aero-tuck',
          role: 'pull',
          followTargetId: null,
        };
      }

      // Already in or ahead of assigned spot (or W' <= 30% reserve): strictly hold peloton speed at <= 100% CP
      const holdSpeed = zErr > 0.1 ? baseAlignSpeedMps : pelotonFrontSpeedMps;
      const reqWatts = computeRequiredPowerForRiderSpeed(rider, holdSpeed, 'aero-tuck', 1.5);
      const alignWatts = Math.round(clamp(reqWatts, cp * 0.40, cp * 1.00));
      return {
        targetPower: alignWatts,
        posture: 'aero-tuck',
        role: 'pull',
        followTargetId: null,
      };
    }

    // Trailing slots (slotIdx > 0) during ALIGNING:
    // ONLY riders behind their assigned position (zErr > 0.6 or filtering outside) surge up to ~125% CP
    // while W' > 30%. Riders already seated or ahead hold their spot at <= 100% CP.
    const isFilteringOutside = rider.sprintTrainFilterSide === -1 || rider.sprintTrainFilterSide === 1;
    const pushTaxW = Math.min(30, rider.trafficPushTaxWatts ?? 0);
    const trainIsAssembled = Boolean(train && train.slot1GapM <= 2.0 && train.sprinterGapM <= 2.2);
    const trainIsMovingUp = trainIsAssembled && (train?.packFrontGapM ?? 0) > 3.0;
    const aheadIsValidWheel = Boolean(
      aheadRider &&
        aheadRider.distance > rider.distance + 0.3 &&
        aheadRider.distance - rider.distance <= 8.5 &&
        aheadRider.speed >= baseAlignSpeedMps - 0.8
    );

    const wheelGapAlignM =
      aheadRider && aheadIsValidWheel
        ? computeSprintTrainWheelGapM(aheadRider, rider)
        : Math.max(0, zErr);

    if (zErr > 0.6 || isFilteringOutside) {
      const catchDelta = canPayFormWattTax
        ? clamp(zErr * 0.30, 0.50, 1.55)
        : clamp(zErr * 0.20, 0.20, SPRINT_TRAIN_ALIGN_MAX_CATCHUP_MPS);
      const targetSpeed =
        Math.max(baseAlignSpeedMps, trainIsMovingUp && aheadRider ? aheadRider.speed : baseAlignSpeedMps) +
        catchDelta;
      const reqWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, 'drops', 1.00) + pushTaxW;
      const trailingCap = canPayFormWattTax ? formSurgeCapWatts : cp * 1.00;
      const trailingFloor =
        canPayFormWattTax && (zErr > 2.5 || isFilteringOutside)
          ? Math.min(trailingCap, cp * 1.05)
          : cp * 0.40;
      const alignWatts = Math.round(clamp(reqWatts, trailingFloor, trailingCap));
      return {
        targetPower: alignWatts,
        posture: 'drops',
        role: 'draft',
        followTargetId: !isFilteringOutside && aheadIsValidWheel ? aheadRiderId : null,
      };
    }

    // In-position or ahead of slot: hold wheel / peloton speed strictly at <= 100% CP
    const maxMatchSpeed = pelotonFrontSpeedMps + (trainIsMovingUp ? 1.5 : SPRINT_TRAIN_ALIGN_MAX_CATCHUP_MPS);
    const baseRefSpeed =
      aheadRider && aheadIsValidWheel
        ? clamp(aheadRider.speed, baseAlignSpeedMps - 0.25, maxMatchSpeed)
        : baseAlignSpeedMps;
    const fineDelta = clamp((wheelGapAlignM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.48, -0.35, 0.35);
    const targetSpeed = Math.min(maxMatchSpeed, baseRefSpeed + fineDelta);
    const reqWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, 'drops', 1.15);
    const alignWatts = Math.round(clamp(reqWatts, cp * 0.35, cp * 1.00));
    return {
      targetPower: alignWatts,
      posture: 'drops',
      role: 'draft',
      followTargetId: aheadIsValidWheel ? aheadRiderId : null,
    };
  }

  // 5. PULLING phase (Full Gas / Drill It / AI Pull Trigger)
  // Run defensive idempotent Look-Back check against live rider positions
  if (train) {
    const ridersById = new Map<string, RiderState>(allRiders.map((r) => [r.id, r]));
    evaluateTrainLookBackCheck(train, ridersById);
  }

  // Mountain Train PULLING ([6] DRILL IT):
  if (isMountainTrain) {
    if (slotIdx === 0) {
      const drill = computeDrillItWatts(rider, distToFinishM);
      const throttle = clamp(train?.lookBackThrottleFactor ?? 0, 0, 1);
      // Smoothly scale slot-0 power down toward 1.02x CP (within 1.00-1.05x CP) across 2.2m..5.0m gap
      const lookBackFloorWatts = Math.round(cp * 1.02);
      const effectiveWatts = Math.round(
        drill.targetPower * (1 - throttle) + lookBackFloorWatts * throttle
      );
      return {
        targetPower: effectiveWatts,
        posture: throttle > 0.35 ? 'hoods' : drill.posture,
        role: 'pull',
        followTargetId: null,
      };
    }

    // Trailing Mountain Train helpers during DRILL IT: tight wheel-lock on climbs without burning out
    const climbPosture: AeroPosture = (rider.currentGradient ?? 0.05) >= 0.05 ? 'hoods' : 'drops';
    const wheelGapM = aheadRider ? computeSprintTrainWheelGapM(aheadRider, rider) : Math.max(0, zErr);
    const microSurgeActive =
      (rider.sprintTrainMicroSurgeTimer ?? 0) > 0 || wheelGapM > SPRINT_TRAIN_MICRO_SURGE_GAP_M;
    if (microSurgeActive && aheadRider) {
      const closeBoostMps = clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.85, 0.30, 1.15);
      const surgeSpeed = Math.max(minSpeedFloorMps, aheadRider.speed + closeBoostMps);
      const rawSurgeWatts = computeRequiredPowerForRiderSpeed(rider, surgeSpeed, climbPosture, 0.85);
      return {
        targetPower: Math.round(clamp(rawSurgeWatts, cp * 1.08, cp * 1.30)),
        posture: climbPosture,
        role: 'draft',
        followTargetId: aheadRiderId,
      };
    }
    const targetSpeed = aheadRider
      ? Math.max(
          minSpeedFloorMps,
          aheadRider.speed + clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.65, -0.35, 0.55)
        )
      : pelotonFrontSpeedMps;
    const matchWatts = computeRequiredPowerForRiderSpeed(rider, targetSpeed, climbPosture, 0.90);
    return {
      targetPower: Math.round(clamp(matchWatts, cp * 0.45, cp * 1.22)),
      posture: climbPosture,
      role: 'draft',
      followTargetId: aheadRiderId,
    };
  }

  // Slot 0 (Sprint Train): Active front puller with Look-Back spatial gating & Distance-Budgeted Pacing
  const isFinalLeadOutZone = distToTargetM <= SPRINT_TRAIN_FINAL_LEADOUT_DIST_M;
  if (slotIdx === 0) {
    // Look-Back Gate & Wait on Gaps:
    // - Outside final 600m: strictly throttle down to peloton speed (or slightly below) until gap < 1.2m.
    // - Inside final 600m full-gas lead-out: never stall into hoods on transient acceleration stretch;
    //   only ease modestly to ~125% CP if trailing rider opens a real > 3.2m gap.
    if (train && (train.lookBackWaiting || !train.pullGateCleared)) {
      const maxGap = Math.max(train.slot1GapM, train.sprinterGapM);
      if (!isFinalLeadOutZone) {
        const waitDropMps = maxGap > SPRINT_TRAIN_LOOKBACK_DISCONNECT_M ? 0.35 : 0.15;
        const waitTargetSpeed = Math.max(9.5, pelotonFrontSpeedMps - waitDropMps);
        const waitReqWatts = computeRequiredPowerForRiderSpeed(rider, waitTargetSpeed, 'hoods', 1.2);
        return {
          targetPower: Math.round(clamp(waitReqWatts, cp * 0.35, cp * 0.92)),
          posture: 'hoods',
          role: 'pull',
          followTargetId: null,
        };
      } else if (maxGap > 3.2) {
        const easeWatts = Math.round(cp * 1.25);
        return {
          targetPower: easeWatts,
          posture: 'drops',
          role: 'pull',
          followTargetId: null,
        };
      }
    }

    const budgeted = computeDistanceBudgetedPullWatts(rider, train, distToTargetM);
    const pullPushTax = Math.min(65, rider.trafficPushTaxWatts ?? 0);
    return {
      targetPower: Math.round(Math.min(pmax, budgeted.targetPower + pullPushTax)),
      posture: budgeted.posture,
      role: 'pull',
      followTargetId: null,
    };
  }

  // Trailing Train Riders (slotIdx > 0): Aggressive Wheel-Lock (Exact Velocity Matching + Micro-Surge)
  const wheelGapM = aheadRider ? computeSprintTrainWheelGapM(aheadRider, rider) : Math.max(0, zErr);
  const microSurgeActive =
    (rider.sprintTrainMicroSurgeTimer ?? 0) > 0 || wheelGapM > SPRINT_TRAIN_MICRO_SURGE_GAP_M;
  const trailingPushTax = Math.min(60, rider.trafficPushTaxWatts ?? 0);
  const isClosingBumpGap = wheelGapM > 0.48;
  // Inside the final 600m anaerobic lead-out sprint, trailing riders need real high-speed power headroom
  // to stay locked onto a 65-70 km/h lead-out wheel without dropping off and stalling the train!
  const highSpeedMatchCap = isFinalLeadOutZone
    ? isBannerTarget
      ? Math.min(pmax * 0.80, Math.max(cp * 1.85, (aheadRider?.power || cp) * 0.92))
      : Math.min(pmax * 0.88, Math.max(cp * 2.45, (aheadRider?.power || cp) * 0.95))
    : cp * (isClosingBumpGap ? 1.18 : 1.12) + trailingPushTax;
  const highSpeedSurgeCap = isFinalLeadOutZone
    ? isBannerTarget
      ? Math.min(pmax * 0.85, Math.max(cp * 2.05, (aheadRider?.power || cp) * 1.00))
      : Math.min(pmax * 0.94, Math.max(cp * 2.75, (aheadRider?.power || cp) * 1.05))
    : cp * SPRINT_TRAIN_MICRO_SURGE_MAX_CP_RATIO + trailingPushTax;

  if (microSurgeActive && aheadRider) {
    // Automatic short micro-surge (120-130% CP outside 600m; high-speed uncapped headroom inside 600m)
    const closeBoostMps = clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * 0.95, 0.45, 1.55);
    const surgeSpeed = aheadRider.speed + closeBoostMps;
    const rawSurgeWatts = computeRequiredPowerForRiderSpeed(rider, surgeSpeed, 'drops', 0.80) + trailingPushTax;
    const minSurgeWatts = cp * SPRINT_TRAIN_MICRO_SURGE_MIN_CP_RATIO;
    const targetWatts = Math.round(clamp(rawSurgeWatts, minSurgeWatts, highSpeedSurgeCap));
    return {
      targetPower: targetWatts,
      posture: isFinalLeadOutZone && targetWatts > cp * 1.6 ? 'standing' : 'drops',
      role: 'draft',
      followTargetId: aheadRiderId,
    };
  }

  // Tight wheel-lock: match exact longitudinal speed of slotIndex - 1, snapping shut 0.5-0.8m bump gaps quickly
  const gapGain = isClosingBumpGap ? 0.82 : 0.60;
  const maxCloseSpeed = isClosingBumpGap ? 0.78 : 0.55;
  const targetSpeed = aheadRider
    ? aheadRider.speed + clamp((wheelGapM - SPRINT_TRAIN_NOMINAL_WHEEL_GAP_M) * gapGain, -0.45, maxCloseSpeed)
    : pelotonFrontSpeedMps;
  const exactMatchWatts =
    computeRequiredPowerForRiderSpeed(rider, targetSpeed, 'drops', isClosingBumpGap ? 0.82 : 0.90) +
    trailingPushTax;
  const clampedMatchWatts = Math.round(clamp(exactMatchWatts, cp * 0.35, highSpeedMatchCap));

  return {
    targetPower: clampedMatchWatts,
    posture: 'drops',
    role: 'draft',
    followTargetId: aheadRiderId,
  };
}

export interface PlayerSprintTrainHudStatus {
  unlocked: boolean;
  trainMode: SprintTrainMode;
  targetKind: SprintTrainTargetKind | null;
  targetBannerName: string | null;
  distToTargetM: number;
  bannerRemainingPointsPlaces: number | null;
  lockedReason: string | null;
  distToFinishM: number;
  hasActiveTrain: boolean;
  phase: SprintTrainPhase | null;
  lookBackWaiting: boolean;
  laneLabel: string | null;
  trainDepth: number;
  connectedCount: number;
  frontPullerName: string | null;
  frontPullerWPrimePct: number | null;
  fullGasActive: boolean;
  canFormTrain: boolean;
  canFullGas: boolean;
  activeRivalTrainCount: number;
}

export function getPlayerSprintTrainHudStatus(
  coordinator: SprintTrainCoordinatorState | undefined,
  allRiders: RiderState[],
  totalDistanceMeters: number,
  trainContextMode: SprintTrainMode = 'sprint',
  banners?: readonly CourseBanner[]
): PlayerSprintTrainHudStatus {
  const player = allRiders.find((r) => r.isPlayer);
  if (!player || !player.team || player.hasFinished || isSoloRaceMode(player.raceMode)) {
    return {
      unlocked: false,
      trainMode: trainContextMode,
      targetKind: null,
      targetBannerName: null,
      distToTargetM: totalDistanceMeters,
      bannerRemainingPointsPlaces: null,
      lockedReason: null,
      distToFinishM: totalDistanceMeters,
      hasActiveTrain: false,
      phase: null,
      lookBackWaiting: false,
      laneLabel: null,
      trainDepth: 0,
      connectedCount: 0,
      frontPullerName: null,
      frontPullerWPrimePct: null,
      fullGasActive: false,
      canFormTrain: false,
      canFullGas: false,
      activeRivalTrainCount: 0,
    };
  }

  const distToFinishM = Math.max(0, totalDistanceMeters - player.distance);
  const teammatesAlive = allRiders.filter(
    (r) => r.team === player.team && !r.isPlayer && !r.hasFinished && !r.isBonked
  );
  const train = coordinator?.activeTrains[player.team];
  const effectiveTrainMode: SprintTrainMode = train?.trainMode ?? trainContextMode;
  const targetRes = resolveActiveSprintTarget({
    refDistanceM: player.distance,
    totalDistanceMeters,
    banners,
    allRiders,
  });
  const unlocked =
    (trainContextMode === 'mountain' || Boolean(targetRes.target)) &&
    teammatesAlive.length >= 1;
  const ridersById = new Map<string, RiderState>(allRiders.map((r) => [r.id, r]));
  const connectedCount = train
    ? train.phase === 'PULLING'
      ? train.riderIds.length
      : getConnectedSprintTrainRiderIds(train, ridersById, SPRINT_TRAIN_CONNECT_CHAIN_GAP_M).connectedIds.length
    : 0;
  const frontPuller = train && train.riderIds.length > 0
    ? ridersById.get(train.riderIds[0])
    : undefined;
  const frontWPrimePct = frontPuller && frontPuller.wPrimeMax > 0
    ? Math.max(0, Math.min(100, Math.round((frontPuller.wPrimeBal / frontPuller.wPrimeMax) * 100)))
    : null;
  const activeRivalTrainCount = coordinator
    ? Object.values(coordinator.activeTrains).filter((t) => !t.isPlayerTeam).length
    : 0;
  const hasActiveTrain = Boolean(train && train.riderIds.length >= 2);
  const phase: SprintTrainPhase | null = train ? (train.phase ?? (train.fullGasActive ? 'PULLING' : 'ALIGNING')) : null;

  let targetKind: SprintTrainTargetKind | null = null;
  let targetBannerName: string | null = null;
  let distToTargetM = distToFinishM;
  let bannerRemainingPointsPlaces: number | null = null;

  if (train) {
    if (train.trainMode !== 'mountain') {
      targetKind = train.targetKind ?? 'finish';
      if (targetKind === 'banner') {
        targetBannerName = train.targetBannerName ?? 'Sprint Banner';
        const tDistM =
          typeof train.targetDistanceM === 'number' && Number.isFinite(train.targetDistanceM)
            ? train.targetDistanceM
            : totalDistanceMeters;
        distToTargetM = Math.max(0, tDistM - player.distance);
        bannerRemainingPointsPlaces = getSprintBannerRemainingPointsPlaces(
          { distanceKm: tDistM / 1000 },
          allRiders
        );
      }
    }
  } else if (trainContextMode !== 'mountain') {
    if (targetRes.target) {
      targetKind = targetRes.target.targetKind;
      targetBannerName = targetRes.target.bannerName;
      distToTargetM = targetRes.target.distToTargetM;
      bannerRemainingPointsPlaces = targetRes.target.remainingPointsPlaces;
    } else if (targetRes.claimedBannerName) {
      targetBannerName = targetRes.claimedBannerName;
      bannerRemainingPointsPlaces = 0;
    }
  }

  const lockedReason =
    unlocked || hasActiveTrain
      ? null
      : teammatesAlive.length < 1
      ? 'No healthy teammates available to form a train.'
      : targetRes.lockedReason;

  return {
    unlocked,
    trainMode: effectiveTrainMode,
    targetKind,
    targetBannerName,
    distToTargetM,
    bannerRemainingPointsPlaces,
    lockedReason,
    distToFinishM,
    hasActiveTrain,
    phase,
    lookBackWaiting: Boolean(train?.lookBackWaiting),
    laneLabel: train?.laneLabel ?? null,
    trainDepth: train?.riderIds.length ?? 0,
    connectedCount,
    frontPullerName: frontPuller?.name ?? null,
    frontPullerWPrimePct: frontWPrimePct,
    fullGasActive: Boolean(train && (train.phase === 'PULLING' || train.fullGasActive)),
    canFormTrain: unlocked,
    canFullGas: Boolean(
      (unlocked || hasActiveTrain) &&
        train &&
        (phase === 'PULLING' ? train.riderIds.length >= 1 : connectedCount >= 2)
    ),
    activeRivalTrainCount,
  };
}
