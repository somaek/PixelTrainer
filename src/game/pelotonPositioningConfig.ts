import type { CourseRoute } from './types.ts';

/**
 * Centralized configuration for tactical peloton positioning, blocked-rider
 * fatigue parity, active-duty domestique unblocking, teammate wheel-tethering,
 * magnetic slot-finding, accordion tax, and race-phase tightness scaling.
 *
 * All thresholds, urgency timers, and collision weights live here so tuning
 * and automated tests can inspect or verify behavior from one source of truth.
 */
export const PELOTON_POSITIONING_CONFIG = {
  /** Pillar 1: No Wasted Player Watts (Surge-to-Slip + Blocked Fatigue Parity) */
  blocked: {
    /** Sustained surplus above blocker-match wattage required for manual Surge-to-Slip (W) */
    surgeSlipMinSurplusManualW: 28,
    /** Smart-trainer surplus gate (~20W) — responsive move-ups while still ignoring minor cadence jitter (W) */
    surgeSlipMinSurplusTrainerW: 20,
    /** Continuous sustain duration before Surge-to-Slip steps laterally into clean air (s) */
    surgeSlipSustainSec: 0.25,
    /** Higher sustained surplus required for AI cruising/drafting riders behind a wheel (W) */
    surgeSlipCruisingBreakoutSurplusW: 55,
    /** Rapid re-arm cooldown for active surging human players so multi-wheel move-ups never stall (s) */
    surgeSlipPlayerRearmCooldownSec: 0.35,
    /** Decay rate (s/s) for surge-slip accumulator when surplus drops below threshold */
    surgeSlipDecayRate: 2.0,
    /** Lateral offset applied from blocker center toward the clearest passing lane (m) */
    surgeSlipMaxBiasM: 1.15,
    /** Minimum lateral clearance required to treat an adjacent passing lane as open (m) */
    surgeSlipBoxedLatGapM: 0.62,
    /** Sustain duration before a truly boxed-in surging player starts parting passive neighbors (s) */
    boxEscapeIntentSec: 0.18,
    /** Cooldown after a box-escape maneuver completes (s) */
    boxEscapeCooldownSec: 0.45,
    /** Pass 3 lateral collision share absorbed by surging/escaping player vs passive rider */
    playerEscapePass3WeightVsPassive: 0.14,
    /** Pass 3 lateral collision share absorbed by surging/escaping player vs passive wheel-holder */
    playerEscapePass3WeightVsWheelHolder: 0.28,
    /** Minimum Hard Core separation share absorbed by surging/escaping player */
    playerEscapeHardCoreMinWeight: 0.14,
    /** Speed deficit below group front pace at which a fading rider is exempt from straight-road braking & power clamping (m/s) */
    fadingBlockerSpeedDeltaMps: 1.5,
    /** Hysteresis commitment duration once Surge-to-Slip selects a passing side (s) */
    surgeSlipCommitSec: 1.4,
    /** Braking intensity threshold above which human physio burn matches AI 0W parity */
    brakingZeroPhysioThreshold: 0.15,
    /** Usable road half-width fallback when no sector road width callback is supplied (m) */
    roadUsableHalfWidthM: 3.15,
    /** Margin from road edge when checking lateral escape availability (m) */
    escapeEdgeMarginM: 0.35,
  },

  /** Pillar 2: Active-Duty Domestique Unblocking (Reliable Team Orders) */
  activeDuty: {
    /** Continuous blocked duration before triggering decisive outside-filtering override (s) */
    blockedUrgencySec: 0.70,
    /** Decay rate (s/s) when an active-duty rider is no longer blocked */
    blockedDecayRate: 1.8,
    /** Minimum side-commitment window to prevent left/right ping-ponging (s) */
    filterCommitMinSec: 2.2,
    /** Longitudinal clearance ahead of original blocker before releasing override (m) */
    filterClearanceAheadM: 1.6,
    /** Unobstructed distance ahead required to release override early after commit ends (m) */
    filterUnobstructedDistM: 4.5,
    /** Inset from usable road edge for the outside passing rail (m) */
    outsideLaneMarginM: 0.42,
    /** Inward lateral stagger step when preferred rail is occupied by another active-duty filterer (m) */
    staggeredOffsetStepM: 0.95,
    /** Distance ahead of an active-duty filtering rider where passive riders proactively yield (m) */
    passiveYieldSearchAheadM: 9.0,
    /** Lateral step passive riders yield inward away from an approaching active-duty corridor (m) */
    passiveYieldStepM: 0.75,
    /** Pass 3 lateral collision share absorbed by active-duty rider vs passive pack-sitter */
    pass3WeightVsPassive: 0.12,
    /** Pass 3 lateral collision share absorbed by active-duty rider vs passive wheel-holder */
    pass3WeightVsWheelHolder: 0.22,
    /** Minimum Hard Core separation share absorbed by active-duty rider (frame non-overlap safety) */
    hardCoreMinWeight: 0.14,
  },

  /** Pillar 3: Sticky Teammate Wheel-Following (Generalized Wheel-Lock) */
  teammateTether: {
    /** Minimum center-to-center distance to acquire teammate tether (m) */
    acquireLongMinM: 1.65,
    /** Maximum center-to-center distance (~2.5m wheel gap) to acquire teammate tether (m) */
    acquireLongMaxM: 4.25,
    /** Maximum lateral offset to acquire teammate tether (m) */
    acquireLatMaxM: 0.62,
    /** Minimum center-to-center distance while holding tether (m) */
    holdLongMinM: 1.50,
    /** Maximum center-to-center distance (~3.2m wheel gap) hysteresis release (m) */
    holdLongMaxM: 4.95,
    /** Wide lateral hold tolerance so player follows teammate swinging out past traffic (m) */
    holdLatMaxM: 1.15,
    /** Cooldown after returning to Center before auto-reacquiring the same manually released teammate (s) */
    reacquireCooldownSec: 0.75,
    /** Soft lateral mirroring blend toward teammate's predicted lane (0..1) */
    mirrorGain: 0.84,
    /** Pass 3 lateral collision share absorbed by tethered player vs standard non-teammate rival */
    pass3WeightVsRival: 0.16,
    /** Pass 3 lateral collision share absorbed by tethered player vs moving-up rival */
    pass3WeightVsPriorityRival: 0.34,
    /** Minimum Hard Core separation share absorbed by tethered player */
    hardCoreMinWeight: 0.16,
    /** AI wake-solver intrusion penalty inside the player-teammate pocket */
    noCutInPenalty: 0.68,
    /** Maximum center-to-center gap protecting the pocket from AI cut-ins (~2.9m tire clearance) */
    noCutInMaxGapM: 4.65,
    /** Maximum lateral offset between player and teammate to keep no-cut-in pocket active (m) */
    noCutInMaxLatM: 0.85,
  },

  /** Pillar 3B: Glue-Like Protected-Leader Wheel-Hold Behind Protecting Domestique */
  protectedLeaderGlue: {
    /** Minimum center-to-center distance ahead for a protecting domestique to anchor leader (m) */
    acquireLongMinM: 0.40,
    /** Maximum center-to-center distance ahead for human domestique anchor acquisition (m) */
    humanAcquireLongMaxM: 6.5,
    /** Maximum center-to-center distance ahead for AI domestique anchor acquisition (m) */
    aiAcquireLongMaxM: 6.0,
    /** Maximum center-to-center distance while maintaining active wheel-glue (m) */
    holdLongMaxM: 8.5,
    /** Wide lateral tolerance so sharp direction changes or rival bumps never break the glue (m) */
    holdLatMaxM: 2.35,
    /** High-gain lateral mirroring blend toward domestique's predicted lane (0..1) */
    mirrorGain: 0.94,
    /** Velocity lookahead (s) so leader anticipates domestique lane shifts immediately */
    velLeadSec: 0.14,
    /** Max single-frame target step (m) when mirroring a fast domestique direction change */
    maxStepPerFrameM: 1.25,
    /** Aggressive Pass 3 collision share absorbed by glued leader vs standard rival */
    pass3WeightVsRival: 0.08,
    /** Aggressive Pass 3 collision share absorbed by glued leader vs moving-up rival */
    pass3WeightVsPriorityRival: 0.20,
    /** Minimal Hard Core separation share absorbed by glued leader while preserving frame non-overlap */
    hardCoreMinWeight: 0.12,
    /** Strong AI wake-solver penalty blocking rivals from wedging into the domestique–leader pocket */
    noCutInPenalty: 0.88,
    /** Maximum center-to-center pocket gap defended against rival cut-ins (m) */
    noCutInMaxGapM: 5.5,
    /** Maximum lateral offset between domestique and leader for pocket defense (m) */
    noCutInMaxLatM: 1.05,
    /** Wheel gap (m) above which AI protected leader adds longitudinal catch-up watts */
    aiCatchupMinWheelGapM: 0.55,
    /** Maximum longitudinal distance (m) over which AI leader surges to stay glued to domestique */
    aiCatchupMaxDistM: 9.0,
    /** Maximum CP ratio burst for AI leader fighting to stay on domestique's wheel */
    aiCatchupMaxCpRatio: 1.38,
  },

  /** Pillar 4: Effort Over Micro-Steering (Phase 2) */
  magneticSlot: {
    /** Forward scan distance for open lateral passing/tuck-in slots (m) */
    scanAheadM: 5.5,
    /** Rearward scan distance to avoid sliding into an overlapping wheel (m) */
    scanBehindM: 2.2,
    /** Minimum lateral half-clearance from nearby riders to classify a slot as open (m) */
    slotHalfWidthM: 0.58,
    /** Lateral probe resolution across the target side (m) */
    slotStepM: 0.25,
    /** Blend gain toward the best open magnetic slot when filtering or tucking in (0..1) */
    slotAssistGain: 0.78,
    /** Duration after returning from Left/Right to Center during which tuck-in slot assist stays active (s) */
    centerTuckAssistSec: 1.2,
    /** Soft-buffer lateral separation velocity cap to prevent violent sideways kicks (m/s) */
    maxLateralKickMps: 1.35,
    /** Exponential time constant for smooth blocked speed-matching (no dead-stop cliff) (s) */
    speedMatchSmoothSec: 0.35,
    /** Maximum smooth deceleration when matching a slower wheel ahead (m/s^2) */
    maxSmoothBlockDecelMps2: 4.2,
  },

  /** Pillar 5: Clear Tactical Trade-Offs (wired in Phase 3; conservative accordion multiplier) */
  accordion: {
    minPackSize: 12,
    frontSafeRank: 18,
    rearStartFrac: 0.55,
    /** Conservative surge multiplier (scaled inversely with recent corner braking in Phase 3) */
    maxSurgeDragMultiplier: 0.06,
    triggerAccelMps2: 0.18,
    cornerExitWindowSec: 4.5,
    outsideWindDraftFloorCap: 0.18,
  },

  /** Pillar 6: Dynamic Left Move-Up Channel, Right-Biased Peloton & Phase-Scaled Fan-Out */
  phaseScaling: {
    /** Lookahead distance for climbs, cobbles, sterrato, and sprint/KOM choke points (m) */
    chokeLookaheadM: 1200,
    /** Final distance to finish where core race tension ramps to peak tightness (m) */
    finalKmDistanceM: 5000,
    /** Final distance to finish where flat/rolling pelotons fan out across full road width (m) */
    sprintFanOutFinalKmDistanceM: 10000,
    /** Distance before an intermediate sprint banner where flat/rolling pelotons fan out across road width (m) */
    intermediateSprintFanOutLookaheadM: 1500,
    /** Pack speed threshold above which intensity strings the bunch out (m/s) */
    highIntensitySpeedMps: 12.6,
    /** Compact early/mid-race pack width fraction of usable road corridor (keeps open left channel!) */
    earlyEnvelopeRatio: 0.54,
    /** Strung-out climb/cobble/corner choke & high-pace pack width fraction keeping outside lane open */
    chokeEnvelopeRatio: 0.38,
    /** Wide flat/rolling sprint finale & intermediate sprint pack width fraction across road */
    flatSprintEnvelopeRatio: 0.88,
    /** Strength (0..1) anchoring the cruising peloton band toward the right edge, leaving the left side open */
    rightBiasAnchorStrength: 0.90,
    /** Target clear outside passing lane width reserved on the left side during normal & choke racing (m) */
    outsideLaneWidthM: 1.35,
    /** Early/mid-race smart-trainer wheel-hold cushion multiplier */
    earlyTrainerAssistBonus: 1.25,
    /** Choke-point / final-5km smart-trainer wheel-hold cushion multiplier */
    chokeTrainerAssistScale: 0.85,
    /** Early/mid-race gentle shoulder-rub bump tolerance multiplier */
    earlyBumpToleranceScale: 1.12,
    /** High-stakes crisp elbow bump tolerance multiplier */
    chokeBumpToleranceScale: 0.92,
  },

  /** Calm in-the-wheels micro-stability & smooth corner ramping */
  calmStability: {
    /** Corner severity where calm deadbands start tapering smoothly */
    cornerCalmRampStart: 0.05,
    /** Corner severity where calm deadbands finish tapering to zero */
    cornerCalmRampEnd: 0.25,
    /** Leader-tracking deadband (m) during calm low-tension drafting */
    leaderTrackDeadbandCalmM: 0.14,
    /** Leader-tracking deadband (m) retained during fast flat-pack drafting */
    leaderTrackDeadbandFastPackM: 0.09,
    /** Pass 2 position deadband (m) during calm low-tension drafting */
    posDeadbandCalmM: 0.04,
    /** Pass 2 position deadband (m) retained during fast flat-pack drafting */
    posDeadbandFastPackM: 0.03,
    /** Human teammate tether lateral deadband (m) */
    tetherDeadbandM: 0.12,
    /** Human teammate tether velocity phase-lead (s) */
    tetherVelLeadSec: 0.08,
    /** Teammate lateral speed threshold below which tether velocity lead is zeroed (m/s) */
    tetherVelLeadMinMps: 0.25,
    /** Lateral delta (m) above which human teammate tether lifts calm velocity/accel caps */
    tetherLaneChangeThresholdM: 0.35,
    /** Soft-buffer separation shift (m) required to flag wasPushedBySep in Pass 4 */
    softSepWasPushedThresholdM: 0.12,
    /** Extra score margin required to abandon a locked direct wheel for an unanchored pairwise midpoint */
    midpointAbandonDirectWheelMargin: 0.09,
    /** Lateral velocity below which visual yaw/fork steering is deadbanded to zero (m/s) */
    steerYawDeadbandMinMps: 0.12,
    /** Lateral velocity at which visual yaw/fork steering reaches full response (m/s) */
    steerYawDeadbandFullMps: 0.35,
  },
} as const;

export interface RacePhaseTensionInput {
  distanceM: number;
  courseLengthM: number;
  avgSpeedMps: number;
  isNeutralized?: boolean;
  /** Distance (m) to nearest upcoming choke point (climb, cobbles, sterrato, ribinou, or banner); 0 if inside one */
  distanceToChokeM?: number;
  /** Current local gradient (decimal, e.g. 0.05 = 5%) */
  currentGradient?: number;
  /** Current sector surface type */
  currentRoadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Smoothly ramps calm stability from `1.0` (straight / gentle bend <= 0.05) down to `0.0`
 * (real corner >= 0.25), replacing abrupt binary corner-severity cliffs.
 */
export function getCornerCalmFactor(cornerSeverity: number): number {
  const cfg = PELOTON_POSITIONING_CONFIG.calmStability;
  const t = clamp01(
    (cornerSeverity - cfg.cornerCalmRampStart) /
      Math.max(1e-4, cfg.cornerCalmRampEnd - cfg.cornerCalmRampStart)
  );
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Smooth lateral-velocity deadband for visual root yaw & front-fork steering:
 * - `|v| <= 0.12 m/s` -> `0` (suppresses sub-10 cm pack micro-wiggle)
 * - `0.12..0.35 m/s` -> smoothstep ramp
 * - `|v| >= 0.35 m/s` -> full pass-through
 */
export function applySteerVelocityDeadband(laneVelMps: number): number {
  const absV = laneVelMps < 0 ? -laneVelMps : laneVelMps;
  const cfg = PELOTON_POSITIONING_CONFIG.calmStability;
  if (absV <= cfg.steerYawDeadbandMinMps) return 0;
  if (absV >= cfg.steerYawDeadbandFullMps) return laneVelMps;
  const u = clamp01(
    (absV - cfg.steerYawDeadbandMinMps) /
      Math.max(1e-4, cfg.steerYawDeadbandFullMps - cfg.steerYawDeadbandMinMps)
  );
  const ramp = u * u * (3 - 2 * u);
  return laneVelMps * ramp;
}

/**
 * Zero-GC scan returning distance (meters) from `distanceM` to the nearest active or upcoming
 * choke point (climb >= 3.5% avg / >= 5.5% max, cobbles/sterrato, categorized sector, or sprint/KOM banner).
 * Returns `0` when currently inside a choke sector, or `Infinity` when clear beyond `chokeLookaheadM`.
 */
export function findDistanceToNextChokeM(
  route: CourseRoute | null | undefined,
  distanceM: number,
  bannerDistsM?: readonly number[]
): number {
  const lookaheadM = PELOTON_POSITIONING_CONFIG.phaseScaling.chokeLookaheadM;
  let nearestM = Infinity;

  if (route && route.sectors) {
    const sectors = route.sectors;
    for (let i = 0; i < sectors.length; i++) {
      const s = sectors[i];
      const isChokeSector =
        s.roadType === 'cobbles' ||
        s.roadType === 'sterrato' ||
        s.roadType === 'ribinou' ||
        s.avgGradient >= 0.035 ||
        s.maxGradient >= 0.055 ||
        (s.category !== undefined && s.category !== 'feedzone');
      if (!isChokeSector) continue;

      const startM = s.startKm * 1000;
      const endM = s.endKm * 1000;
      if (distanceM >= startM && distanceM <= endM) {
        return 0;
      }
      if (startM > distanceM) {
        const aheadM = startM - distanceM;
        if (aheadM < nearestM) nearestM = aheadM;
      }
    }
  }

  if (bannerDistsM) {
    for (let i = 0; i < bannerDistsM.length; i++) {
      const bDist = bannerDistsM[i];
      if (!Number.isFinite(bDist)) continue;
      const aheadM = bDist - distanceM;
      if (aheadM >= -30 && aheadM <= lookaheadM) {
        const clampedAhead = aheadM < 0 ? 0 : aheadM;
        if (clampedAhead < nearestM) nearestM = clampedAhead;
      }
    }
  }

  return nearestM <= lookaheadM ? nearestM : Infinity;
}

/**
 * Zero-GC scan returning distance (meters) from `distanceM` to the nearest upcoming
 * intermediate sprint banner (`type === 'sprint'`). Returns `Infinity` when none is
 * within `intermediateSprintFanOutLookaheadM`.
 */
export function findDistanceToNextSprintBannerM(
  route: CourseRoute | null | undefined,
  distanceM: number
): number {
  const lookaheadM = PELOTON_POSITIONING_CONFIG.phaseScaling.intermediateSprintFanOutLookaheadM;
  if (!route || !route.banners || route.banners.length === 0) return Infinity;
  let nearestM = Infinity;
  const banners = route.banners;
  for (let i = 0; i < banners.length; i++) {
    const b = banners[i];
    if (b.type !== 'sprint') continue;
    const bDistM = b.distanceKm * 1000;
    const aheadM = bDistM - distanceM;
    if (aheadM >= -30 && aheadM <= lookaheadM) {
      const clampedAhead = aheadM < 0 ? 0 : aheadM;
      if (clampedAhead < nearestM) nearestM = clampedAhead;
    }
  }
  return nearestM <= lookaheadM ? nearestM : Infinity;
}

/**
 * Computes a smooth continuous race-phase tension scalar in [0..1]:
 * - `0` during neutralized rollout or calm early/mid-race cruising
 * - ramps smoothly toward `1` approaching climbs/cobbles/banners (<1.2 km),
 *   at high intensity (>12.6 m/s), or inside the final 5 km.
 */
export function computeRacePhaseTension(input: RacePhaseTensionInput): number {
  if (input.isNeutralized) return 0;
  const cfg = PELOTON_POSITIONING_CONFIG.phaseScaling;

  let finalKmTension = 0;
  if (Number.isFinite(input.courseLengthM) && input.courseLengthM > 0) {
    const remainingM = Math.max(0, input.courseLengthM - input.distanceM);
    if (remainingM < cfg.finalKmDistanceM) {
      // Smooth ramp from 0 at 5.0km to 1.0 by 1.5km to go
      finalKmTension = clamp01((cfg.finalKmDistanceM - remainingM) / Math.max(1, cfg.finalKmDistanceM - 1500));
    }
  }

  let chokeTension = 0;
  if (
    input.currentRoadType === 'cobbles' ||
    input.currentRoadType === 'sterrato' ||
    input.currentRoadType === 'ribinou' ||
    (Number.isFinite(input.currentGradient) && (input.currentGradient ?? 0) >= 0.04)
  ) {
    chokeTension = 1.0;
  } else if (
    input.distanceToChokeM !== undefined &&
    Number.isFinite(input.distanceToChokeM) &&
    input.distanceToChokeM >= 0 &&
    input.distanceToChokeM < cfg.chokeLookaheadM
  ) {
    chokeTension = clamp01(1 - input.distanceToChokeM / cfg.chokeLookaheadM);
  }

  const speedTension = Number.isFinite(input.avgSpeedMps)
    ? clamp01((input.avgSpeedMps - (cfg.highIntensitySpeedMps - 1.4)) / 2.4)
    : 0;

  return clamp01(Math.max(finalKmTension, chokeTension, speedTension * 0.85));
}

export function getPhasePackEnvelopeRatio(tension: number, isFlatSprintFinale = false): number {
  const cfg = PELOTON_POSITIONING_CONFIG.phaseScaling;
  const t = clamp01(tension);
  const targetRatio = isFlatSprintFinale ? cfg.flatSprintEnvelopeRatio : cfg.chokeEnvelopeRatio;
  return cfg.earlyEnvelopeRatio + (targetRatio - cfg.earlyEnvelopeRatio) * t;
}

export function getPhaseTrainerAssistScale(tension: number): number {
  const cfg = PELOTON_POSITIONING_CONFIG.phaseScaling;
  const t = clamp01(tension);
  return cfg.earlyTrainerAssistBonus + (cfg.chokeTrainerAssistScale - cfg.earlyTrainerAssistBonus) * t;
}

export function getPhaseBumpToleranceScale(tension: number): number {
  const cfg = PELOTON_POSITIONING_CONFIG.phaseScaling;
  const t = clamp01(tension);
  return cfg.earlyBumpToleranceScale + (cfg.chokeBumpToleranceScale - cfg.earlyBumpToleranceScale) * t;
}
