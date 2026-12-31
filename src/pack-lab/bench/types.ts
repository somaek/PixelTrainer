/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PackTuningConfig } from '../../game/packTuningConfig.ts';
import type { PackSolverVersion } from '../../game/render3d/packPositioningTypes.ts';
import type { PackLabRoadConfig, PackLabSituationId } from '../scenarios.ts';

export type BenchTier = 'fast';

export interface EpisodeSpec {
  scenario: PackLabSituationId;
  seed: number;
  riderCount: number;
  durationSec: number;
  warmupSec: number;
  roadConfig?: PackLabRoadConfig;
}

export interface HardGateCounts {
  straightTeleports: number;
  offEdgeTicks: number;
  quicksandRiders: number;
  uncommandedClimbCollapses: number;
  straightSnapEpisodes: number;
  riderMinutes: number;
}

export interface TrainerFeelEpisodeMetrics {
  // trainer-z2-wheel-hold
  z2DraftPct?: number;
  z2PhantomBrakePct?: number;
  z2SpeedMicroJitterMps?: number;
  z2PowerMicroJitterW?: number;

  // trainer-climb-punch-moveup
  effortToProgressLatencySec?: number | null;
  placesGained?: number;
  climbPlayerQuicksandTicks?: number;
  climbNetAdvanceVsNeighborsM?: number;

  // trainer-bias-and-command
  steeringMonotonicity?: number;
  biasLeftDeltaM?: number;
  biasRightDeltaM?: number;
  biasCenterReturnErrM?: number;
  biasMaxSpeedDropKmh?: number;
  biasLateralSnaps?: number;
}

export interface EpisodeRecord {
  scenario: PackLabSituationId;
  seed: number;
  riderCount: number;
  durationSec: number;
  warmupSec: number;
  isTrainerScenario: boolean;

  // Core flow / line / draft / contact metrics
  bendLineErrM: number;
  renderLagM: number;
  meanDraftPct: number;
  shelteredPct: number;
  hardContactPct: number;
  overlapPairPct: number;
  sameWheelPileupPct: number;
  blockedBrakePct: number;
  meanSpeedMps: number;
  speedStdMps: number;
  speedCvPct: number;
  latReversalsPerMin: number;
  sprintAdvanceM: number;
  touchingFrames: number;
  ridersAbreastAvg: number;
  ridersAbreastP90: number;
  packLengthM: number;
  packWidthM: number;
  aspectRatio: number;

  // CVaR-5% tail metrics (worst 5% of 1-second rider buckets in this episode)
  cvar5OverlapDepthM: number;
  cvar5HardContactPct: number;
  cvar5StraightLatJerkMps3: number;
  tailBucketCount: number;

  // Hard Gate counts for this episode
  gates: HardGateCounts;

  // Trainer-feel specific metrics (populated for trainer-* scenarios)
  trainer: TrainerFeelEpisodeMetrics | null;

  // Per-episode normalized 0..100 objective contributions
  episodeScores: {
    tailSafety: number;
    packFlow: number;
    trainerFeel: number | null;
    paceRealism: number;
  };
}

export interface HardGateSummary {
  passed: boolean;
  straightTeleports: number;
  offEdgeTicks: number;
  quicksandRiders: number;
  uncommandedClimbCollapses: number;
  straightSnapsPerRiderMin: number;
  straightSnapEpisodes: number;
  totalRiderMinutes: number;
  failures: string[];
}

export const HARD_GATE_LIMITS = Object.freeze({
  straightTeleportsMax: 0,
  offEdgeTicksMax: 0,
  quicksandRidersMax: 0,
  uncommandedClimbCollapsesMax: 0,
  straightSnapsPerRiderMinMax: 0.1,
});

export interface ParetoObjectiveScores {
  tailSafety: number;
  packFlow: number;
  trainerFeel: number;
  paceRealism: number;
}

export interface ParetoRawMetrics {
  // Tail safety
  cvar5OverlapDepthM: number;
  cvar5HardContactPct: number;
  cvar5StraightLatJerkMps3: number;
  // Pack flow
  bendLineErrM: number;
  renderLagM: number;
  sameWheelPileupPct: number;
  blockedBrakePct: number;
  // Trainer feel
  effortToProgressLatencySec: number;
  climbPlacesGained: number;
  z2DraftPct: number;
  z2PhantomBrakePct: number;
  z2SpeedMicroJitterMps: number;
  z2PowerMicroJitterW: number;
  steeringMonotonicity: number;
  // Pace realism
  meanSpeedMps: number;
  speedCvPct: number;
  flatAspectRatio: number;
  bendAspectRatio: number;
  narrowingAspectRatio: number;
}

export interface ScenarioAggregateRow {
  scenario: PackLabSituationId;
  seedCount: number;
  isTrainerScenario: boolean;
  bendLineErrM: number;
  renderLagM: number;
  meanDraftPct: number;
  hardContactPct: number;
  overlapPairPct: number;
  sameWheelPileupPct: number;
  blockedBrakePct: number;
  meanSpeedMps: number;
  packLengthM: number;
  packWidthM: number;
  cvar5OverlapDepthM: number;
  cvar5HardContactPct: number;
  cvar5StraightLatJerkMps3: number;
  straightTeleports: number;
  offEdgeTicks: number;
  quicksandRiders: number;
  uncommandedClimbCollapses: number;
  straightSnapsPerRiderMin: number;
  trainer: TrainerFeelEpisodeMetrics | null;
}

export interface BenchSummary {
  tier: BenchTier;
  episodeCount: number;
  objectives: ParetoObjectiveScores;
  raw: ParetoRawMetrics;
  hardGates: HardGateSummary;
  scenarios: ScenarioAggregateRow[];
}

export interface BenchRunArtifact {
  schemaVersion: 1;
  tier: BenchTier;
  solver?: PackSolverVersion;
  createdAtIso: string;
  workers: number;
  elapsedWallMs: number;
  configOverride: Partial<PackTuningConfig>;
  summary: BenchSummary;
  episodes: EpisodeRecord[];
}

export type VerdictTag = 'IMPROVED' | 'REGRESSED' | 'NOISE';

export interface MetricDeltaCI {
  metric: string;
  baselineMean: number;
  candidateMean: number;
  deltaMean: number;
  ciLow: number;
  ciHigh: number;
  pairCount: number;
  verdict: VerdictTag;
  higherIsBetter: boolean;
}

export interface CompareReport {
  baselinePath: string;
  pairCount: number;
  resamples: number;
  hardGatesPassed: boolean;
  overallVerdict: string;
  objectives: Record<keyof ParetoObjectiveScores, MetricDeltaCI>;
  keyRawMetrics: MetricDeltaCI[];
}
