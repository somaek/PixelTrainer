/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Centralized configuration for the 2-layer team tactics system:
 *  - Layer 1: Passive pre-race `Protect Leader` nose-holding baseline
 *  - Layer 2: Unified 6-button context-aware command bar ([1]-[6])
 *
 * Includes Phase 1 active parameters and locked-in Phase 2 Mountain Train /
 * Drill It parameters so all tuning knobs live in a single source of truth.
 */
export const TEAM_TACTICS_CONFIG = {
  /** Schema version stamped onto newly created mid-stage snapshots */
  snapshotTeamOrderSchemaVersion: 2,

  /** Layer 1: Passive Pre-Race `Protect Leader` Baseline */
  protect: {
    /** Longitudinal offset ahead of the leader for the primary protector (centered in tether [1.65..4.25m]) */
    primaryNoseOffsetM: 2.35,
    /** Longitudinal offset ahead of the leader for a second protector forming a 2-rider shield */
    secondaryNoseOffsetM: 4.50,
    /** Lower bound (m ahead of leader) where protector is considered cleanly seated on leader's nose */
    noseHoldBandMinM: 1.20,
    /** Upper bound (m ahead of leader) where protector is considered cleanly seated on leader's nose */
    noseHoldBandMaxM: 4.00,
    /** Secondary protector extended upper nose-hold band (m ahead of leader) */
    secondaryNoseHoldBandMaxM: 6.00,
    /** Distance behind nose threshold at which protector switches to active-duty filtering back up */
    filterBackUpThresholdM: 0.50,
    /** Proportional speed gain (m/s per meter of longitudinal error) for smooth nose holding */
    noseSpeedKp: 0.28,
    /** Maximum power cap (% CP) while modulating gently on the leader's nose */
    noseMaxPowerRatio: 1.02,
    /** Maximum power cap (% CP) when filtering back up from behind the leader */
    catchupMaxPowerRatio: 1.10,
    /** Minimum power floor (% CP) on non-descents while holding nose */
    minPowerRatio: 0.55,
    /** Pass 3 lateral collision share absorbed by nose-holding protector vs passive rival */
    pass3WeightVsRival: 0.18,
    /** Pass 3 lateral collision share absorbed by nose-holding protector vs priority/moving-up rival */
    pass3WeightVsPriorityRival: 0.36,
    /** Hard-core render separation share absorbed by nose-holding protector vs rival */
    hardCoreWeightVsRival: 0.24,
  },

  /** [2] Control (Smart Gatekeeper + Tempo + Leash) */
  control: {
    /** Steady front tempo on flat/rolling roads (% CP) */
    flatTempoRange: [0.82, 0.90] as const,
    /** Steady defensive mountain tempo on climbs (% CP) */
    climbTempoRange: [0.88, 0.94] as const,
    /** Leash cap ramp when a low-threat break exceeds the leash (% CP) */
    leashOverCapRange: [0.94, 1.00] as const,
    /** Default leash allowed for low-threat early/mid breakaways (seconds) */
    defaultLeashSec: 210,
    /** Minimum leash floor inside the final 15 km (seconds) */
    minLeashSec: 45,
    /** Distance from finish where the leash begins tapering linearly down (km) */
    leashTaperStartKm: 35,
    /** Threat score weights (sum = 1.0) */
    threatWeights: {
      gc: 0.45,
      stageRating: 0.30,
      groupSize: 0.15,
      lateRace: 0.10,
    },
    /** Threat score threshold to trigger an automatic Gatekeeper surge */
    gatekeeperThreatThreshold: 0.62,
    /** Lower hysteresis exit threshold for Gatekeeper surge */
    gatekeeperExitThreshold: 0.48,
    /** Maximum gap (seconds) for Gatekeeper to auto-surge against an active dangerous move */
    gatekeeperMaxGapSec: 45,
    /** Gatekeeper surge wattage band (% CP) */
    gatekeeperPowerRange: [1.02, 1.15] as const,
    /** Minimum hold duration once Gatekeeper surge triggers (seconds) */
    gatekeeperMinHoldSec: 12.0,
    /** Gatekeeper turn rotation duration (seconds) */
    gatekeeperTurnSec: 28.0,
    /** W' ratio floor below which a Control / Gatekeeper worker rotates off to recover */
    workerMinWPrimeRatio: 0.22,
    /** Maximum number of user domestiques recruited simultaneously under [2] Control */
    maxTempoWorkers: 2,
    /** Maximum number of user domestiques recruited during an active Gatekeeper surge */
    maxGatekeeperWorkers: 2,
  },

  /** [3] Chase (Auto Breakaway Coalition vs. Panic Close) */
  chase: {
    /** Schmitt trigger enter threshold for Panic Close mode (seconds) */
    panicEnterGapSec: 55,
    /** Schmitt trigger exit threshold back to Breakaway mode (seconds) */
    panicExitGapSec: 70,
    /** Debounce duration for switching between Breakaway and Panic Close (seconds) */
    modeDebounceSec: 3.0,
    /** Immediate-panic threshold when a rival launches out of the player's own group (seconds) */
    immediateAttackGapSec: 15,
    /** Panic Close short hard turn wattage band (% CP) */
    panicPowerRange: [1.08, 1.25] as const,
    /** Panic Close pull turn duration range (seconds) */
    panicTurnDurationSec: [20, 40] as const,
    /** Panic Close W' rotation threshold outside final 5 km */
    panicRotateWPrimeRatio: 0.20,
    /** Panic Close W' dig threshold inside final 5 km */
    panicFinal5kmWPrimeRatio: 0.10,
    /** Maximum simultaneous workers committed to Panic Close turns */
    maxPanicWorkers: 3,
    /** Distance-budgeted catch target from the finish in Breakaway Coalition mode (meters) */
    coalitionCatchTargetM: 3500,
    /** Calm front tempo range (% CP) once [3] Chase has caught all riders ahead (gap === 0) */
    caughtSettleTempoRange: [0.80, 0.86] as const,
    /** Penalty applied to the last remaining `protect-leader` rider in ChaseCoalition scoring */
    lastProtectorPenalty: -180,
  },

  /** Context Lookahead & Schmitt Trigger for Sprint Train vs. Mountain Train */
  climbContext: {
    /** 350m lookahead gradient blend weights: [current, +150m, +350m] */
    lookaheadWeights: [0.35, 0.35, 0.30] as const,
    /** Lookahead sample distances (meters) */
    lookaheadDistancesM: [0, 150, 350] as const,
    /** Sustained gradient threshold to enter `mountain` context */
    enterGradient: 0.045,
    /** Gradient threshold to exit `mountain` back to `sprint` context */
    exitGradient: 0.030,
    /** Continuous time above enterGradient before switching to `mountain` (seconds) */
    enterDebounceSec: 2.5,
    /** Continuous time below exitGradient before switching back to `sprint` (seconds) */
    exitDebounceSec: 4.0,
    /** Extended exit debounce when a Mountain Train is actively pulling / drilling (seconds) */
    activeTrainExitDebounceSec: 6.0,
    /** Never switch into `mountain` inside final 1.2 km if the finale itself is flat/rolling */
    flatFinaleGuardMeters: 1200,
  },

  /**
   * Phase 2 Locked-In Config (Mountain Train & Drill It — implemented in Phase 2):
   *  - [5] MTN TRAIN unlocks anywhere on sustained >= 4.5% climbs, anchors on player/GC leader,
   *    rides immediate hard selection tempo (95-102% CP), and rotates helpers at ~20-25% W'.
   *  - [6] DRILL IT escalates to 115-130% CP burn-to-empty W' targeting with multi-rider
   *    hip-surge detection (surging past immediate wheel ahead slot N-1 for ~0.4s).
   */
  mountainTrain: {
    maxHelpers: 4,
    tempoPowerRange: [0.95, 1.02] as const,
    steadyRotateWPrimeRatio: 0.22,
    climbScoreWeights: {
      wPerKg: 0.55,
      rating: 0.30,
      wPrimeRatio: 0.15,
    },
  },

  drillIt: {
    horizonSteepSec: 60,
    horizonSteadySec: 88,
    powerRatioMin: 1.15,
    powerRatioMax: 1.30,
    reserveWPrimeRatio: 0.08,
    peelOffWPrimeRatio: 0.10,
    hipSurgeGapM: -0.60,
    hipSurgePlayerCpRatio: 1.25,
    hipSurgeSpeedDeltaMps: 0.65,
    hipSurgeSustainedSec: 0.40,
    lookBackThrottleStartM: 2.2,
    lookBackThrottleFullM: 5.0,
    lookBackResumeM: 1.3,
  },

  /** Phase 3: Anchor-Form + Dynamic Snake Train pilot steering & disband recovery */
  dynamicSnakeTrain: {
    /** Forward obstacle lookahead distance for slot-0 full-road pilot scan (meters) */
    pilotScanLookaheadM: 12.0,
    /** Number of evenly spaced candidate lanes sampled across usable road width */
    pilotGridSamples: 13,
    /** Lateral clearance pad around slower riders ahead (meters) */
    pilotBlockerLatPadM: 0.94,
    /** Current-lane continuity weight (prevents jitter when current line is clear) */
    pilotContinuityWeight: 0.34,
    /** Racing-line tie-breaker weight when multiple lanes are clear */
    pilotRacingLineWeight: 0.16,
    /** Anchor-alignment weight while assembling ahead of anchor in ALIGNING */
    pilotAnchorAlignWeight: 0.85,
    /** Soft directional bias weight when anchored human holds Left/Right */
    pilotHumanBiasWeight: 0.95,
    /** Pass-side commit timer to prevent zigzagging around blockers (seconds) */
    pilotPassCommitSec: 1.2,
    /** Shrunk direct-blocker hitbox in applyBlockedPowerGovernor during active pilot avoidance (meters) */
    pilotActiveAvoidDirectLatM: 0.14,
    /** Cooldown applied to released low-W' train helpers on disband so they settle into draft/recovery (seconds) */
    disbandRecoveryRoleCooldownSec: 8.0,
  },

  /** Phase 3: Rival AI Mountain Train auto-trigger thresholds */
  rivalAiMountainTrain: {
    /** Minimum decisive climb gradient to allow rival GC squads to form AI Mountain Trains */
    minClimbGradient: 0.050,
    /** Gradient below which an AI Mountain Train cleanly disbands after cresting */
    exitClimbGradient: 0.030,
    /** Maximum concurrent AI Mountain Trains on a climb */
    maxConcurrentAiTrains: 2,
    /** Minimum average helper W' ratio required for rival squad to launch an AI Mountain Train */
    minHelperAvgWPrimeRatio: 0.45,
    /** Distance to finish (m) inside which an AI Mountain Train escalates to DRILL IT (PULLING) */
    aiDrillItDistM: 3500,
    /** Uniform minimum helper W/kg ratio relative to the train leader to be included in any Mountain Train (85%) */
    minHelperWkgRatioToLeader: 0.85,
    /** Pure sprinters must also reach at least this W/kg ratio relative to the train leader to join a Mountain Train */
    sprinterMaxWkgRatioToLeader: 0.85,
    /** Forward distance window (m) to scan for dangerous climbing rivals ahead of an AI star climber */
    rivalThreatScanMaxGapM: 120,
    /** Gap (m) to a climbing rival that escalates an AI Mountain Train from tempo into DRILL IT */
    rivalDrillGapM: 12,
    /** Gap (s) to a climbing rival that escalates an AI Mountain Train from tempo into DRILL IT */
    rivalDrillGapSec: 2.5,
    /** Speed deficit (m/s) below rival climbing pace that flags a slower slot-0 puller as bottlenecking */
    rivalSlowPullerSpeedDeficitMps: 0.30,
    /** Sustained seconds a slow slot-0 puller must bottleneck before peeling off wide */
    rivalSlowPullerPeelHoldSec: 1.0,
    /** Gap (m) to a climbing rival at which an AI Mountain Train abandons if not closing */
    rivalAbandonGapM: 20,
    /** Gap (s) to a climbing rival at which an AI Mountain Train abandons if not closing */
    rivalAbandonGapSec: 4.5,
    /** Sustained seconds beyond the abandon gap before releasing the AI star climber */
    rivalAbandonSustainedSec: 1.2,
    /** Cooldown (s) before the same AI team can auto-form another Mountain Train after abandoning */
    abandonReformCooldownSec: 25,
    /** Gap (m) at which unattached AI climbers detach from wheel-surfing a lagging Mountain Train */
    surferDetachGapM: 12,
    /** Gap (s) at which unattached AI climbers detach from wheel-surfing a lagging Mountain Train */
    surferDetachGapSec: 2.5,
  },
} as const;

export type TrainContextMode = 'sprint' | 'mountain';
export type ChaseSubMode = 'breakaway' | 'panic';
export type StageThreatProfileKind = 'mountain' | 'classics' | 'flat';
