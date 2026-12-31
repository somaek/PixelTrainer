/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { PackTuningConfig } from '../../game/packTuningConfig.ts';
import type { PackSolverVersion } from '../../game/render3d/packPositioningTypes.ts';
import { createRacingLineSample3D } from '../../game/render3d/courseSpline3d.ts';
import {
  createRoadProfileSample3D,
  sampleRoadProfileAtDistance,
} from '../../game/render3d/roadMeshBuilder.ts';
import {
  DEFAULT_PACK_LAB_ROAD_CONFIG,
  isTrainerFeelSituation,
  type PackLabSituationId,
} from '../scenarios.ts';
import { PACK_LAB_FIXED_DT, PackLabSimulation } from '../simulationEngine.ts';
import {
  HARD_GATE_LIMITS,
  type BenchSummary,
  type BenchTier,
  type EpisodeRecord,
  type EpisodeSpec,
  type HardGateSummary,
  type ParetoObjectiveScores,
  type ParetoRawMetrics,
  type ScenarioAggregateRow,
  type TrainerFeelEpisodeMetrics,
} from './types.ts';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function avg(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

function stdDev(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = avg(values);
  let acc = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - mean;
    acc += d * d;
  }
  return Math.sqrt(acc / values.length);
}

/**
 * Computes CVaR-alpha (Conditional Value at Risk): the mean of the worst
 * `alpha` fraction (highest values) of the provided samples.
 */
export function computeCvarUpper(values: readonly number[], alpha = 0.05): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => b - a);
  const k = Math.max(1, Math.ceil(sorted.length * clamp(alpha, 0.001, 1)));
  let sum = 0;
  for (let i = 0; i < k; i++) sum += sorted[i];
  return sum / k;
}

export function isBendScenario(id: PackLabSituationId): boolean {
  return (
    id === 'descent-hairpin' ||
    id === 'tight-bend' ||
    id === 's-curve' ||
    id === 'trainer-bias-and-command'
  );
}

function scoreTailSafety(
  cvar5OverlapDepthM: number,
  cvar5HardContactPct: number,
  cvar5StraightLatJerkMps3: number
): number {
  // Higher = safer tails (worst 5% 1s rider buckets). Smooth non-saturating curves.
  const overlapScore = clamp(100 * Math.exp(-cvar5OverlapDepthM * 3.2), 0, 100);
  const contactScore = clamp(100 * Math.exp(-cvar5HardContactPct * 0.018), 0, 100);
  const jerkScore = clamp(100 * Math.exp(-Math.max(0, cvar5StraightLatJerkMps3 - 4.0) * 0.045), 0, 100);
  return overlapScore * 0.4 + contactScore * 0.35 + jerkScore * 0.25;
}

function scorePackFlow(
  bendLineErrM: number,
  renderLagM: number,
  sameWheelPileupPct: number,
  blockedBrakePct: number,
  hasBend: boolean
): number {
  const lineScore = hasBend
    ? clamp(100 - Math.max(0, bendLineErrM - 0.35) * 45 - renderLagM * 30, 0, 100)
    : clamp(100 - renderLagM * 30, 0, 100);
  const pileupScore = clamp(100 * Math.exp(-sameWheelPileupPct * 0.055), 0, 100);
  const blkScore = clamp(100 - blockedBrakePct * 2.2, 0, 100);
  if (hasBend) {
    return lineScore * 0.35 + pileupScore * 0.3 + blkScore * 0.35;
  }
  return pileupScore * 0.45 + blkScore * 0.55;
}

function scorePaceRealism(
  meanSpeedMps: number,
  speedCvPct: number,
  aspectRatio: number,
  scenario: PackLabSituationId
): number {
  const targetSpd =
    scenario === 'trainer-climb-punch-moveup'
      ? 5.6
      : scenario === 'descent-hairpin'
      ? 15.2
      : scenario === 'road-narrowing'
      ? 11.4
      : 12.2;
  const spdErr = Math.abs(meanSpeedMps - targetSpd);
  const spdScore = clamp(100 - spdErr * 10.5, 0, 100);
  const stabScore = clamp(100 - Math.max(0, speedCvPct - 2.0) * 5.0, 0, 100);
  // Target L/W elongation: ~4.0-5.5 on flats/drafting, higher on bends/narrowings
  const targetAspect =
    scenario === 'descent-hairpin'
      ? 8.5
      : scenario === 'tight-bend' || scenario === 's-curve'
      ? 4.8
      : scenario === 'road-narrowing'
      ? 5.6
      : scenario === 'boxed-in-sprint'
      ? 7.5
      : 4.5;
  const aspectScore = clamp(100 - Math.abs(aspectRatio - targetAspect) * 10.0, 0, 100);
  return spdScore * 0.45 + stabScore * 0.3 + aspectScore * 0.25;
}

function scoreTrainerEpisode(
  scenario: PackLabSituationId,
  trainer: TrainerFeelEpisodeMetrics
): number {
  if (scenario === 'trainer-z2-wheel-hold') {
    const draftScore = clamp(((trainer.z2DraftPct ?? 0) / 48) * 100, 0, 100);
    const brakeScore = clamp(100 - (trainer.z2PhantomBrakePct ?? 0) * 3.0, 0, 100);
    const spdJitScore = clamp(100 - (trainer.z2SpeedMicroJitterMps ?? 0) * 110, 0, 100);
    const pwrJitScore = clamp(100 - Math.max(0, (trainer.z2PowerMicroJitterW ?? 0) - 5) * 2.2, 0, 100);
    return draftScore * 0.35 + brakeScore * 0.35 + spdJitScore * 0.15 + pwrJitScore * 0.15;
  }
  if (scenario === 'trainer-climb-punch-moveup') {
    const lat = trainer.effortToProgressLatencySec;
    const latScore =
      lat === null || lat === undefined
        ? 0
        : clamp(100 - Math.max(0, lat - 2.0) * 6.5, 0, 100);
    const gainScore = clamp(50 + (trainer.placesGained ?? 0) * 4.5, 0, 100);
    const qkScore = (trainer.climbPlayerQuicksandTicks ?? 0) === 0 ? 100 : 20;
    return latScore * 0.5 + gainScore * 0.3 + qkScore * 0.2;
  }
  // trainer-bias-and-command
  const monoScore = clamp((trainer.steeringMonotonicity ?? 0) * 100, 0, 100);
  const spdDropPenalty = Math.max(0, (trainer.biasMaxSpeedDropKmh ?? 0) - 3.0) * 8.0;
  const snapPenalty = (trainer.biasLateralSnaps ?? 0) * 18.0;
  return clamp(monoScore - spdDropPenalty - snapPenalty, 0, 100);
}

/**
 * Executes a single deterministic simulation episode and computes all
 * Hard Gate counters, CVaR-5% tail buckets, Trainer-Feel metrics, and raw stats.
 */
export function runBenchEpisode(
  spec: EpisodeSpec,
  tuningOverride?: Partial<PackTuningConfig>,
  solver: PackSolverVersion = 'v2'
): EpisodeRecord {
  const roadConfig = spec.roadConfig ?? DEFAULT_PACK_LAB_ROAD_CONFIG;
  const sim = new PackLabSimulation(
    spec.scenario,
    spec.riderCount,
    spec.seed,
    roadConfig,
    [],
    false,
    undefined,
    tuningOverride,
    solver
  );
  const pos = sim.positioning;
  const rls = createRacingLineSample3D();
  const roadProf = createRoadProfileSample3D();

  const dt = PACK_LAB_FIXED_DT;
  const totalTicks = Math.round(spec.durationSec / dt);
  const warmupTicks = Math.round(spec.warmupSec / dt);
  const isTrainerScenario = isTrainerFeelSituation(spec.scenario);
  const riderCount = sim.riders.length;

  // Core accumulators (sampled at 30 Hz after warmup, matching evaluator.ts)
  let bendLineWeightedErr = 0;
  let bendLineWeightSum = 0;
  let bendLagSum = 0;
  let bendLagCount = 0;
  let draftPctSum = 0;
  let shelteredCount = 0;
  let nonFrontCount = 0;
  let hardContactTicks = 0;
  let blockedBrakeTicks = 0;
  let speedSum = 0;
  let riderTickCount = 0;
  let overlapPairs = 0;
  let checkedClosePairs = 0;
  let sameWheelPileupTicks = 0;
  let touchingFrames = 0;
  let packLengthSum = 0;
  let packWidthSum = 0;
  let shapeSamples = 0;
  const abreastSamples: number[] = [];
  const tickMeanSpeeds: number[] = [];

  const prevLatSign = new Int8Array(riderCount);
  let totalReversals = 0;
  let measuredSec = 0;

  let initFeaturedLeadM = 0;
  let endFeaturedLeadM = 0;
  let capturedInitFeatured = false;

  // Straight-road jump / snap tracking (60 Hz; dual road + ribbon frame so faithful dFast corner transitions never false-trigger)
  const HIST_LEN = 25; // 24 ticks = 0.40s
  const laneRing = new Float64Array(riderCount * HIST_LEN);
  const ribbonURing = new Float64Array(riderCount * HIST_LEN);
  const laneRingCount = new Int32Array(riderCount);
  const snapCooldownUntilTick = new Int32Array(riderCount);
  const prevLatAccel = new Float64Array(riderCount);
  let straightTeleports = 0;
  let straightSnapEpisodes = 0;
  let offEdgeTicks = 0;

  // Quicksand & uncommanded climb collapse tracking (60 Hz)
  const quicksandRiderFlags = new Uint8Array(riderCount);
  const collapseRiderFlags = new Uint8Array(riderCount);
  const SPEED_HIST_LEN = 121; // 120 ticks = 2.0s at 60 Hz
  const speedRing = new Float64Array(riderCount * SPEED_HIST_LEN);
  const speedRingCount = new Int32Array(riderCount);

  // 1-second rider buckets for CVaR-5% tail safety
  const bOverlapMax = new Float64Array(riderCount);
  const bContactTicks = new Int32Array(riderCount);
  const bSampleTicks = new Int32Array(riderCount);
  const bJerkSum = new Float64Array(riderCount);
  const bJerkTicks = new Int32Array(riderCount);
  const cvarOverlapSamples: number[] = [];
  const cvarContactSamples: number[] = [];
  const cvarJerkSamples: number[] = [];
  let bucketStartTick = warmupTicks;

  const flushBuckets = () => {
    for (let i = 0; i < riderCount; i++) {
      const cnt = bSampleTicks[i];
      if (cnt > 0) {
        cvarOverlapSamples.push(bOverlapMax[i]);
        cvarContactSamples.push((bContactTicks[i] / cnt) * 100);
        if (bJerkTicks[i] > 0) {
          cvarJerkSamples.push(bJerkSum[i] / bJerkTicks[i]);
        }
      }
      bOverlapMax[i] = 0;
      bContactTicks[i] = 0;
      bSampleTicks[i] = 0;
      bJerkSum[i] = 0;
      bJerkTicks[i] = 0;
    }
  };

  // Trainer-feel trackers
  let z2Ticks = 0;
  let z2DraftSum = 0;
  let z2PhantomTicks = 0;
  const z2Speeds: number[] = [];
  const z2PowerDiffs: number[] = [];

  let climbNeighborIds: string[] = [];
  let climbNeighborStartAvgDist = 0;
  let climbPlayerStartDist = 0;
  let climbPlayerStartRank = 0;
  let climbLatencySec: number | null = null;
  let climbPlayerQuicksandTicks = 0;
  let climbCapturedOnset = false;
  let climbEndRank = 0;
  let climbEndNetAdvance = 0;

  // Bias & command tracking
  const biasWindowLaneStart: Record<'left' | 'right', number[]> = { left: [], right: [] };
  const biasWindowLaneEnd: Record<'left' | 'right', number[]> = { left: [], right: [] };
  const biasCenterReturnLanes: number[] = [];
  const biasLeftMonotonicChecks = { total: 0, correct: 0 };
  const biasRightMonotonicChecks = { total: 0, correct: 0 };
  const biasCenterMonotonicChecks = { total: 0, correct: 0 };
  let prevPlayerLane = 0;
  let hasPrevPlayerLane = false;
  let biasLateralSnaps = 0;
  const playerSpeedRing = new Float64Array(61); // 1.0s at 60 Hz
  let playerSpeedCount = 0;
  let biasMaxSpeedDropKmh = 0;

  for (let tick = 0; tick < totalTicks; tick++) {
    sim.step(dt);
    const tSec = sim.elapsedSec;
    const riders = sim.riders;
    const n = riders.length;

    if (tick === warmupTicks && sim.featuredRiderId) {
      const sortedD = riders.map((r) => r.distance).sort((a, b) => a - b);
      const mid = sortedD.length >> 1;
      const med = sortedD.length % 2 === 1 ? sortedD[mid] : 0.5 * (sortedD[mid - 1] + sortedD[mid]);
      const feat = riders.find((r) => r.id === sim.featuredRiderId);
      if (feat) {
        initFeaturedLeadM = feat.distance - med;
        capturedInitFeatured = true;
      }
    }

    // Compute local pack average speed once per tick (fast O(n))
    let packSpeedSumTick = 0;
    for (let i = 0; i < n; i++) packSpeedSumTick += riders[i].speed;
    const meanPackSpeedTick = n > 0 ? packSpeedSumTick / n : 0;

    // 60 Hz hard-gate & lateral kinematics pass
    const slot = tick % HIST_LEN;
    const spdSlot = tick % SPEED_HIST_LEN;
    for (let i = 0; i < n; i++) {
      const r = riders[i];
      const st = pos.getRiderSpatialState(r.id);
      if (!st) continue;

      const baseOff = i * HIST_LEN;
      const idealOff =
        typeof st.idealLineOffsetNowM === 'number' && Number.isFinite(st.idealLineOffsetNowM)
          ? st.idealLineOffsetNowM
          : sim.spline.sampleIdealLateralOffset(r.distance);
      const ribbonU = st.renderLaneM - idealOff;
      const prevRibbonU =
        laneRingCount[i] > 0
          ? ribbonURing[baseOff + ((tick - 1 + HIST_LEN) % HIST_LEN)]
          : ribbonU;
      laneRing[baseOff + slot] = st.renderLaneM;
      ribbonURing[baseOff + slot] = ribbonU;
      const filled = laneRingCount[i] + 1;
      laneRingCount[i] = filled;

      const spdOff = i * SPEED_HIST_LEN;
      speedRing[spdOff + spdSlot] = r.speed;
      const spdFilled = speedRingCount[i] + 1;
      speedRingCount[i] = spdFilled;

      const latJerk = Math.abs(st.latAccelMps2 - prevLatAccel[i]) / dt;
      prevLatAccel[i] = st.latAccelMps2;

      if (tick < warmupTicks) continue;

      // 1-second bucket contact & jerk stats
      bSampleTicks[i]++;
      if (st.hadHardCoreContact) bContactTicks[i]++;

      const absCurv = Math.abs(sim.spline.sampleRoadCurvature(r.distance));
      const isStraight = absCurv < 0.004;

      if (isStraight) {
        bJerkSum[i] += latJerk;
        bJerkTicks[i]++;

        // Hard Gate: straightTeleports (|ΔrenderLaneM| > 0.08m AND |ΔribbonU| > 0.08m in one tick while |κ| < 0.004)
        const dRender1 = Math.abs(st.renderLaneM - st.prevRenderLaneM);
        const dRibbon1 = Math.abs(ribbonU - prevRibbonU);
        if (dRender1 > 0.08 && dRibbon1 > 0.08) {
          straightTeleports++;
        }

        // Hard Gate: straightSnapEpisodes (|ΔrenderLaneM| >= 0.80m AND |ΔribbonU| >= 0.80m within <= 0.40s while |κ| < 0.004)
        const lookback = filled - 1 < 24 ? filled - 1 : 24;
        let maxDelta04 = 0;
        for (let k = 1; k <= lookback; k++) {
          const pastSlot = (tick - k + HIST_LEN) % HIST_LEN;
          const dRoad = Math.abs(st.renderLaneM - laneRing[baseOff + pastSlot]);
          const dRib = Math.abs(ribbonU - ribbonURing[baseOff + pastSlot]);
          const d = dRoad < dRib ? dRoad : dRib;
          if (d > maxDelta04) maxDelta04 = d;
        }
        if (maxDelta04 >= 0.80 && tick >= snapCooldownUntilTick[i]) {
          straightSnapEpisodes++;
          snapCooldownUntilTick[i] = tick + 24;
        }
      }

      // Hard Gate: offEdgeTicks (strict road boundary compliance)
      sampleRoadProfileAtDistance(r.dist3dM ?? r.distance, sim.course, roadProf);
      if (Math.abs(st.renderLaneM) > roadProf.usableHalfWidthM + 0.02) {
        offEdgeTicks++;
      }

      // Hard Gate: uncommandedClimbCollapses (>= 8 km/h drop within <= 2.0s on |κ| < 0.01 climb/straight)
      if (
        absCurv < 0.01 &&
        r.currentGradient >= -0.005 &&
        !r.isCornerCoasting &&
        !r.isBraking &&
        (r.brakeIntensity ?? 0) <= 0.05
      ) {
        const sLookback = Math.min(spdFilled - 1, 120);
        let maxRecentSpd = r.speed;
        for (let k = 1; k <= sLookback; k++) {
          const ps = (tick - k + SPEED_HIST_LEN) % SPEED_HIST_LEN;
          const sv = speedRing[spdOff + ps];
          if (sv > maxRecentSpd) maxRecentSpd = sv;
        }
        if ((maxRecentSpd - r.speed) * 3.6 >= 8.0) {
          collapseRiderFlags[i] = 1;
        }
      }

      // Hard Gate: quicksandRiders (v < 0.65 * localPackSpeed while targetPower >= CP & clear ahead > 2.5m)
      if (
        meanPackSpeedTick > 2.0 &&
        r.speed < 0.65 * meanPackSpeedTick &&
        r.targetPower >= r.criticalPower
      ) {
        const distI = r.dist3dM ?? r.distance;
        const laneI = st.renderLaneM;
        let minAheadM = Infinity;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          const rj = riders[j];
          const stj = pos.getRiderSpatialState(rj.id);
          if (!stj) continue;
          const ds = (rj.dist3dM ?? rj.distance) - distI;
          if (ds > 0 && ds < minAheadM && Math.abs(stj.renderLaneM - laneI) < 0.85) {
            minAheadM = ds;
          }
        }
        if (minAheadM > 2.5) {
          quicksandRiderFlags[i] = 1;
          if (isTrainerScenario && spec.scenario === 'trainer-climb-punch-moveup' && r.id === sim.featuredRiderId) {
            climbPlayerQuicksandTicks++;
          }
        }
      }
    }

    // Trainer-Feel per-tick tracking
    if (isTrainerScenario && sim.featuredRiderId) {
      const player = riders.find((r) => r.id === sim.featuredRiderId);
      const pSt = player ? pos.getRiderSpatialState(player.id) : undefined;
      if (player && pSt) {
        if (spec.scenario === 'trainer-z2-wheel-hold' && tick >= warmupTicks) {
          z2Ticks++;
          z2DraftSum += (player.draftBenefit ?? 0) * 100;
          if (Boolean(player.isBraking) || Boolean(player.isBlockedPowerGoverned)) {
            z2PhantomTicks++;
          }
          z2Speeds.push(player.speed);
          z2PowerDiffs.push(player.power - player.targetPower);
        } else if (spec.scenario === 'trainer-climb-punch-moveup') {
          if (!climbCapturedOnset && tSec >= 5.0) {
            climbCapturedOnset = true;
            climbPlayerStartDist = player.dist3dM ?? player.distance;
            const byDist = [...riders]
              .map((r) => ({ id: r.id, d: r.dist3dM ?? r.distance }))
              .sort((a, b) => b.d - a.d);
            climbPlayerStartRank = byDist.findIndex((x) => x.id === player.id) + 1;
            const othersByProximity = byDist
              .filter((x) => x.id !== player.id)
              .sort((a, b) => Math.abs(a.d - climbPlayerStartDist) - Math.abs(b.d - climbPlayerStartDist))
              .slice(0, 6);
            climbNeighborIds = othersByProximity.map((x) => x.id);
            climbNeighborStartAvgDist = avg(othersByProximity.map((x) => x.d));
          } else if (climbCapturedOnset && climbNeighborIds.length > 0) {
            let nSum = 0;
            let nCnt = 0;
            for (const nid of climbNeighborIds) {
              const nr = riders.find((r) => r.id === nid);
              if (nr) {
                nSum += nr.dist3dM ?? nr.distance;
                nCnt++;
              }
            }
            if (nCnt > 0) {
              const neighborAvgDist = nSum / nCnt;
              const pDist = player.dist3dM ?? player.distance;
              const netGainM = (pDist - neighborAvgDist) - (climbPlayerStartDist - climbNeighborStartAvgDist);
              climbEndNetAdvance = netGainM;
              if (climbLatencySec === null && netGainM >= 5.0) {
                climbLatencySec = tSec - 5.0;
              }
            }
          }
        } else if (spec.scenario === 'trainer-bias-and-command') {
          const lane = pSt.renderLaneM;
          const pIdx = playerSpeedCount % 61;
          playerSpeedRing[pIdx] = player.speed;
          playerSpeedCount++;

          if (tSec >= 4.0 && tSec <= 24.0 && playerSpeedCount > 60) {
            let maxSpd1s = player.speed;
            for (let k = 1; k <= 60; k++) {
              const sv = playerSpeedRing[(playerSpeedCount - 1 - k + 6100) % 61];
              if (sv > maxSpd1s) maxSpd1s = sv;
            }
            const dropKmh = (maxSpd1s - player.speed) * 3.6;
            if (dropKmh > biasMaxSpeedDropKmh) biasMaxSpeedDropKmh = dropKmh;
          }

          if (hasPrevPlayerLane && Math.abs(lane - prevPlayerLane) > 0.08 && tSec >= 3.0) {
            biasLateralSnaps++;
          }

          // Track start/end windows of Left (4..10s), Right (10..16s), Center (16..28s)
          if (tSec >= 3.4 && tSec < 4.0) biasWindowLaneStart.left.push(lane);
          if (tSec >= 8.5 && tSec < 10.0) biasWindowLaneEnd.left.push(lane);
          if (tSec >= 9.4 && tSec < 10.0) biasWindowLaneStart.right.push(lane);
          if (tSec >= 14.5 && tSec < 16.0) biasWindowLaneEnd.right.push(lane);
          if (tSec >= 20.0 && tSec < 24.0) biasCenterReturnLanes.push(lane);

          if (hasPrevPlayerLane) {
            const dLane = lane - prevPlayerLane;
            if (Math.abs(dLane) > 0.002) {
              if (tSec >= 4.2 && tSec < 8.5) {
                biasLeftMonotonicChecks.total++;
                if (dLane < 0) biasLeftMonotonicChecks.correct++;
              } else if (tSec >= 10.2 && tSec < 14.5) {
                biasRightMonotonicChecks.total++;
                if (dLane > 0) biasRightMonotonicChecks.correct++;
              } else if (tSec >= 16.2 && tSec < 20.5) {
                biasCenterMonotonicChecks.total++;
                // Moving toward center (0)
                if (Math.abs(lane) <= Math.abs(prevPlayerLane)) {
                  biasCenterMonotonicChecks.correct++;
                }
              }
            }
          }
          prevPlayerLane = lane;
          hasPrevPlayerLane = true;
        }
      }
    }

    if (tick < warmupTicks) continue;
    measuredSec += dt;

    // Sample every 2nd tick (30 Hz) for core pack stats and overlap depth
    if ((tick & 1) === 0) {
      const pileupFlag = new Uint8Array(n);
      const abreastCount = new Uint8Array(n);
      let tickHadTouch = false;
      let minS = Infinity;
      let maxS = -Infinity;
      let minL = Infinity;
      let maxL = -Infinity;

      for (let i = 0; i < n; i++) {
        const ri = riders[i];
        const sti = pos.getRiderSpatialState(ri.id);
        if (!sti) continue;

        const distI = ri.dist3dM ?? ri.distance;
        const laneI = sti.renderLaneM;
        abreastCount[i] += 1;
        if (distI < minS) minS = distI;
        if (distI > maxS) maxS = distI;
        if (laneI < minL) minL = laneI;
        if (laneI > maxL) maxL = laneI;

        for (let j = i + 1; j < n; j++) {
          const rj = riders[j];
          const stj = pos.getRiderSpatialState(rj.id);
          if (!stj) continue;

          const ds = Math.abs((rj.dist3dM ?? rj.distance) - distI);
          if (ds < 1.0) {
            abreastCount[i] += 1;
            abreastCount[j] += 1;
          }
          if (ds < 2.2) {
            checkedClosePairs++;
            const dx = Math.abs(stj.renderLaneM - laneI);
            if (ds < 1.92 && dx < 0.62) {
              overlapPairs++;
              tickHadTouch = true;
              const depthM = Math.max(0, 0.62 - dx);
              if (depthM > bOverlapMax[i]) bOverlapMax[i] = depthM;
              if (depthM > bOverlapMax[j]) bOverlapMax[j] = depthM;
            }
            if (
              ds < 1.8 &&
              sti.draftLeaderId !== null &&
              sti.draftLeaderId === stj.draftLeaderId
            ) {
              pileupFlag[i] = 1;
              pileupFlag[j] = 1;
            }
          }
        }
      }
      if (tickHadTouch) touchingFrames++;
      if (maxS >= minS && maxL >= minL) {
        packLengthSum += maxS - minS;
        packWidthSum += maxL - minL;
        shapeSamples++;
        let sumAbr = 0;
        for (let i = 0; i < n; i++) sumAbr += abreastCount[i];
        abreastSamples.push(n > 0 ? sumAbr / n : 0);
      }

      tickMeanSpeeds.push(meanPackSpeedTick);

      for (let i = 0; i < n; i++) {
        const r = riders[i];
        const st = pos.getRiderSpatialState(r.id);
        if (!st) continue;

        riderTickCount++;
        speedSum += r.speed;

        if (st.hadHardCoreContact) hardContactTicks++;
        if (pileupFlag[i]) sameWheelPileupTicks++;
        const desiredW = r.desiredPowerWatts ?? r.targetPower;
        const isMeaningfullyBlocked =
          Boolean(r.isBoxedIn) || (Boolean(r.isBlockedPowerGoverned) && desiredW - r.power > 25);
        if (Boolean(r.isBraking) || (r.brakeIntensity ?? 0) > 0.05 || isMeaningfullyBlocked) {
          blockedBrakeTicks++;
        }

        if (st.rankFromFront > 0) {
          nonFrontCount++;
          const dp = (r.draftBenefit ?? 0) * 100;
          draftPctSum += dp;
          if (dp >= 25) shelteredCount++;
        }

        const absCurv = Math.abs(sim.spline.sampleRoadCurvature(r.distance));
        if (absCurv >= 0.005) {
          sim.spline.sampleRacingLineData(r.distance, rls);
          const w = Math.min(3.0, absCurv / 0.012);
          bendLineWeightedErr += Math.abs(st.renderLaneM - rls.idealOffset) * w;
          bendLineWeightSum += w;
          bendLagSum += Math.abs(st.laneM - st.renderLaneM);
          bendLagCount++;
        }

        const v = st.renderLaneVelMps;
        const sign: -1 | 0 | 1 = v > 0.14 ? 1 : v < -0.14 ? -1 : 0;
        if (sign !== 0) {
          if (prevLatSign[i] !== 0 && prevLatSign[i] !== sign) {
            totalReversals++;
          }
          prevLatSign[i] = sign;
        }
      }
    }

    // Flush 1-second CVaR buckets every 60 ticks
    if (tick - bucketStartTick + 1 >= 60) {
      flushBuckets();
      bucketStartTick = tick + 1;
    }
  }

  // Final partial bucket flush if >= 30 ticks
  if (totalTicks - bucketStartTick >= 30) {
    flushBuckets();
  }

  if (capturedInitFeatured && sim.featuredRiderId) {
    const sortedD = sim.riders.map((r) => r.distance).sort((a, b) => a - b);
    const mid = sortedD.length >> 1;
    const med = sortedD.length % 2 === 1 ? sortedD[mid] : 0.5 * (sortedD[mid - 1] + sortedD[mid]);
    const feat = sim.riders.find((r) => r.id === sim.featuredRiderId);
    if (feat) {
      endFeaturedLeadM = feat.distance - med;
    }
  }

  if (spec.scenario === 'trainer-climb-punch-moveup' && sim.featuredRiderId) {
    const byDist = [...sim.riders]
      .map((r) => ({ id: r.id, d: r.dist3dM ?? r.distance }))
      .sort((a, b) => b.d - a.d);
    climbEndRank = byDist.findIndex((x) => x.id === sim.featuredRiderId) + 1;
  }

  const sortedAbr = [...abreastSamples].sort((a, b) => a - b);
  const p90Idx =
    sortedAbr.length > 0 ? Math.min(sortedAbr.length - 1, Math.floor(sortedAbr.length * 0.9)) : 0;

  let quicksandRiders = 0;
  let uncommandedClimbCollapses = 0;
  for (let i = 0; i < riderCount; i++) {
    if (quicksandRiderFlags[i]) quicksandRiders++;
    if (collapseRiderFlags[i]) uncommandedClimbCollapses++;
  }

  const meanSpeedMps = riderTickCount > 0 ? speedSum / riderTickCount : 0;
  const speedStdMps = stdDev(tickMeanSpeeds);
  const speedCvPct = meanSpeedMps > 0.1 ? (speedStdMps / meanSpeedMps) * 100 : 0;
  const packLengthM = shapeSamples > 0 ? packLengthSum / shapeSamples : 0;
  const packWidthM = shapeSamples > 0 ? packWidthSum / shapeSamples : 0;
  const aspectRatio = packWidthM > 0.2 ? packLengthM / packWidthM : packLengthM;

  const bendLineErrM = bendLineWeightSum > 0 ? bendLineWeightedErr / bendLineWeightSum : 0;
  const renderLagM = bendLagCount > 0 ? bendLagSum / bendLagCount : 0;
  const sameWheelPileupPct = riderTickCount > 0 ? (sameWheelPileupTicks / riderTickCount) * 100 : 0;
  const blockedBrakePct = riderTickCount > 0 ? (blockedBrakeTicks / riderTickCount) * 100 : 0;

  const cvar5OverlapDepthM = computeCvarUpper(cvarOverlapSamples, 0.05);
  const cvar5HardContactPct = computeCvarUpper(cvarContactSamples, 0.05);
  const cvar5StraightLatJerkMps3 = computeCvarUpper(cvarJerkSamples, 0.05);

  let trainer: TrainerFeelEpisodeMetrics | null = null;
  if (isTrainerScenario) {
    if (spec.scenario === 'trainer-z2-wheel-hold') {
      // Detrend speed over 1s (60 tick) moving average so gentle rolling terrain isn't counted as micro-jitter
      const highFreqSpeed: number[] = [];
      for (let i = 30; i < z2Speeds.length - 30; i++) {
        let localSum = 0;
        for (let k = i - 30; k <= i + 30; k++) localSum += z2Speeds[k];
        highFreqSpeed.push(z2Speeds[i] - localSum / 61);
      }
      trainer = {
        z2DraftPct: z2Ticks > 0 ? z2DraftSum / z2Ticks : 0,
        z2PhantomBrakePct: z2Ticks > 0 ? (z2PhantomTicks / z2Ticks) * 100 : 0,
        z2SpeedMicroJitterMps: stdDev(highFreqSpeed),
        z2PowerMicroJitterW: stdDev(z2PowerDiffs),
      };
    } else if (spec.scenario === 'trainer-climb-punch-moveup') {
      trainer = {
        effortToProgressLatencySec: climbLatencySec,
        placesGained: climbCapturedOnset && climbEndRank > 0 ? climbPlayerStartRank - climbEndRank : 0,
        climbPlayerQuicksandTicks,
        climbNetAdvanceVsNeighborsM: climbEndNetAdvance,
      };
    } else if (spec.scenario === 'trainer-bias-and-command') {
      const leftDelta = avg(biasWindowLaneStart.left) - avg(biasWindowLaneEnd.left); // positive = moved left (-lane)
      const rightDelta = avg(biasWindowLaneEnd.right) - avg(biasWindowLaneStart.right); // positive = moved right (+lane)
      const centerErr = Math.abs(avg(biasCenterReturnLanes));
      const leftMono =
        biasLeftMonotonicChecks.total > 0
          ? biasLeftMonotonicChecks.correct / biasLeftMonotonicChecks.total
          : 0.5;
      const rightMono =
        biasRightMonotonicChecks.total > 0
          ? biasRightMonotonicChecks.correct / biasRightMonotonicChecks.total
          : 0.5;
      const centerMono =
        biasCenterMonotonicChecks.total > 0
          ? biasCenterMonotonicChecks.correct / biasCenterMonotonicChecks.total
          : 0.5;
      // Blend monotonic direction fraction with actual displacement confirmation
      const leftAchieved = clamp(leftDelta / 0.8, 0, 1);
      const rightAchieved = clamp(rightDelta / 1.0, 0, 1);
      const centerAchieved = clamp(1 - centerErr / 1.8, 0, 1);
      const steeringMonotonicity =
        ((leftMono + rightMono + centerMono) / 3) * 0.55 +
        ((leftAchieved + rightAchieved + centerAchieved) / 3) * 0.45;
      trainer = {
        steeringMonotonicity,
        biasLeftDeltaM: leftDelta,
        biasRightDeltaM: rightDelta,
        biasCenterReturnErrM: centerErr,
        biasMaxSpeedDropKmh,
        biasLateralSnaps,
      };
    }
  }

  const hasBend = isBendScenario(spec.scenario);
  const riderMinutes = (riderCount * Math.max(0, measuredSec)) / 60;

  return {
    scenario: spec.scenario,
    seed: spec.seed,
    riderCount,
    durationSec: spec.durationSec,
    warmupSec: spec.warmupSec,
    isTrainerScenario,

    bendLineErrM,
    renderLagM,
    meanDraftPct: nonFrontCount > 0 ? draftPctSum / nonFrontCount : 0,
    shelteredPct: nonFrontCount > 0 ? (shelteredCount / nonFrontCount) * 100 : 0,
    hardContactPct: riderTickCount > 0 ? (hardContactTicks / riderTickCount) * 100 : 0,
    overlapPairPct: checkedClosePairs > 0 ? (overlapPairs / checkedClosePairs) * 100 : 0,
    sameWheelPileupPct,
    blockedBrakePct,
    meanSpeedMps,
    speedStdMps,
    speedCvPct,
    latReversalsPerMin:
      measuredSec > 0 ? (totalReversals / Math.max(1, riderCount)) * (60 / measuredSec) : 0,
    sprintAdvanceM: capturedInitFeatured ? endFeaturedLeadM - initFeaturedLeadM : 0,
    touchingFrames,
    ridersAbreastAvg: avg(abreastSamples),
    ridersAbreastP90: sortedAbr.length > 0 ? sortedAbr[p90Idx] : 0,
    packLengthM,
    packWidthM,
    aspectRatio,

    cvar5OverlapDepthM,
    cvar5HardContactPct,
    cvar5StraightLatJerkMps3,
    tailBucketCount: cvarContactSamples.length,

    gates: {
      straightTeleports,
      offEdgeTicks,
      quicksandRiders,
      uncommandedClimbCollapses,
      straightSnapEpisodes,
      riderMinutes,
    },

    trainer,

    episodeScores: {
      tailSafety: scoreTailSafety(
        cvar5OverlapDepthM,
        cvar5HardContactPct,
        cvar5StraightLatJerkMps3
      ),
      packFlow: scorePackFlow(
        bendLineErrM,
        renderLagM,
        sameWheelPileupPct,
        blockedBrakePct,
        hasBend
      ),
      trainerFeel: trainer ? scoreTrainerEpisode(spec.scenario, trainer) : null,
      paceRealism: scorePaceRealism(meanSpeedMps, speedCvPct, aspectRatio, spec.scenario),
    },
  };
}

export function evaluateHardGates(episodes: readonly EpisodeRecord[]): HardGateSummary {
  let straightTeleports = 0;
  let offEdgeTicks = 0;
  let quicksandRiders = 0;
  let uncommandedClimbCollapses = 0;
  let straightSnapEpisodes = 0;
  let totalRiderMinutes = 0;

  for (const ep of episodes) {
    straightTeleports += ep.gates.straightTeleports;
    offEdgeTicks += ep.gates.offEdgeTicks;
    quicksandRiders += ep.gates.quicksandRiders;
    uncommandedClimbCollapses += ep.gates.uncommandedClimbCollapses;
    straightSnapEpisodes += ep.gates.straightSnapEpisodes;
    totalRiderMinutes += ep.gates.riderMinutes;
  }

  const straightSnapsPerRiderMin =
    totalRiderMinutes > 0 ? straightSnapEpisodes / totalRiderMinutes : 0;

  const failures: string[] = [];
  if (straightTeleports > HARD_GATE_LIMITS.straightTeleportsMax) {
    failures.push(`straightTeleports=${straightTeleports} (limit 0)`);
  }
  if (offEdgeTicks > HARD_GATE_LIMITS.offEdgeTicksMax) {
    failures.push(`offEdgeTicks=${offEdgeTicks} (limit 0)`);
  }
  if (quicksandRiders > HARD_GATE_LIMITS.quicksandRidersMax) {
    failures.push(`quicksandRiders=${quicksandRiders} (limit 0)`);
  }
  if (uncommandedClimbCollapses > HARD_GATE_LIMITS.uncommandedClimbCollapsesMax) {
    failures.push(`uncommandedClimbCollapses=${uncommandedClimbCollapses} (limit 0)`);
  }
  if (straightSnapsPerRiderMin > HARD_GATE_LIMITS.straightSnapsPerRiderMinMax) {
    failures.push(
      `straightSnapsPerRiderMin=${straightSnapsPerRiderMin.toFixed(3)} (limit <= 0.10)`
    );
  }

  return {
    passed: failures.length === 0,
    straightTeleports,
    offEdgeTicks,
    quicksandRiders,
    uncommandedClimbCollapses,
    straightSnapsPerRiderMin,
    straightSnapEpisodes,
    totalRiderMinutes,
    failures,
  };
}

export function computeBenchSummary(
  tier: BenchTier,
  episodes: readonly EpisodeRecord[]
): BenchSummary {
  const byScenario = new Map<PackLabSituationId, EpisodeRecord[]>();
  for (const ep of episodes) {
    const arr = byScenario.get(ep.scenario);
    if (arr) arr.push(ep);
    else byScenario.set(ep.scenario, [ep]);
  }

  const scenarios: ScenarioAggregateRow[] = [];
  for (const [scenario, eps] of byScenario.entries()) {
    const totalRM = eps.reduce((s, e) => s + e.gates.riderMinutes, 0);
    const totalSnaps = eps.reduce((s, e) => s + e.gates.straightSnapEpisodes, 0);
    const isTr = eps[0]?.isTrainerScenario ?? false;
    let trainer: TrainerFeelEpisodeMetrics | null = null;
    if (isTr) {
      if (scenario === 'trainer-z2-wheel-hold') {
        trainer = {
          z2DraftPct: avg(eps.map((e) => e.trainer?.z2DraftPct ?? 0)),
          z2PhantomBrakePct: avg(eps.map((e) => e.trainer?.z2PhantomBrakePct ?? 0)),
          z2SpeedMicroJitterMps: avg(eps.map((e) => e.trainer?.z2SpeedMicroJitterMps ?? 0)),
          z2PowerMicroJitterW: avg(eps.map((e) => e.trainer?.z2PowerMicroJitterW ?? 0)),
        };
      } else if (scenario === 'trainer-climb-punch-moveup') {
        const lats = eps
          .map((e) => e.trainer?.effortToProgressLatencySec)
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        trainer = {
          effortToProgressLatencySec: lats.length > 0 ? avg(lats) : null,
          placesGained: avg(eps.map((e) => e.trainer?.placesGained ?? 0)),
          climbPlayerQuicksandTicks: eps.reduce(
            (s, e) => s + (e.trainer?.climbPlayerQuicksandTicks ?? 0),
            0
          ),
          climbNetAdvanceVsNeighborsM: avg(
            eps.map((e) => e.trainer?.climbNetAdvanceVsNeighborsM ?? 0)
          ),
        };
      } else {
        trainer = {
          steeringMonotonicity: avg(eps.map((e) => e.trainer?.steeringMonotonicity ?? 0)),
          biasLeftDeltaM: avg(eps.map((e) => e.trainer?.biasLeftDeltaM ?? 0)),
          biasRightDeltaM: avg(eps.map((e) => e.trainer?.biasRightDeltaM ?? 0)),
          biasCenterReturnErrM: avg(eps.map((e) => e.trainer?.biasCenterReturnErrM ?? 0)),
          biasMaxSpeedDropKmh: avg(eps.map((e) => e.trainer?.biasMaxSpeedDropKmh ?? 0)),
          biasLateralSnaps: avg(eps.map((e) => e.trainer?.biasLateralSnaps ?? 0)),
        };
      }
    }

    scenarios.push({
      scenario,
      seedCount: eps.length,
      isTrainerScenario: isTr,
      bendLineErrM: avg(eps.map((e) => e.bendLineErrM)),
      renderLagM: avg(eps.map((e) => e.renderLagM)),
      meanDraftPct: avg(eps.map((e) => e.meanDraftPct)),
      hardContactPct: avg(eps.map((e) => e.hardContactPct)),
      overlapPairPct: avg(eps.map((e) => e.overlapPairPct)),
      sameWheelPileupPct: avg(eps.map((e) => e.sameWheelPileupPct)),
      blockedBrakePct: avg(eps.map((e) => e.blockedBrakePct)),
      meanSpeedMps: avg(eps.map((e) => e.meanSpeedMps)),
      packLengthM: avg(eps.map((e) => e.packLengthM)),
      packWidthM: avg(eps.map((e) => e.packWidthM)),
      cvar5OverlapDepthM: avg(eps.map((e) => e.cvar5OverlapDepthM)),
      cvar5HardContactPct: avg(eps.map((e) => e.cvar5HardContactPct)),
      cvar5StraightLatJerkMps3: avg(eps.map((e) => e.cvar5StraightLatJerkMps3)),
      straightTeleports: eps.reduce((s, e) => s + e.gates.straightTeleports, 0),
      offEdgeTicks: eps.reduce((s, e) => s + e.gates.offEdgeTicks, 0),
      quicksandRiders: eps.reduce((s, e) => s + e.gates.quicksandRiders, 0),
      uncommandedClimbCollapses: eps.reduce((s, e) => s + e.gates.uncommandedClimbCollapses, 0),
      straightSnapsPerRiderMin: totalRM > 0 ? totalSnaps / totalRM : 0,
      trainer,
    });
  }

  // Deterministic order by scenario id
  scenarios.sort((a, b) => a.scenario.localeCompare(b.scenario));

  const bendRows = scenarios.filter((s) => isBendScenario(s.scenario));
  const flatRows = scenarios.filter((s) => s.scenario === 'straight-flat' || s.scenario === 'trainer-z2-wheel-hold');
  const narrowRows = scenarios.filter((s) => s.scenario === 'road-narrowing');
  const z2Row = scenarios.find((s) => s.scenario === 'trainer-z2-wheel-hold');
  const climbRow = scenarios.find((s) => s.scenario === 'trainer-climb-punch-moveup');
  const biasRow = scenarios.find((s) => s.scenario === 'trainer-bias-and-command');
  const trainerEps = episodes.filter((e) => e.isTrainerScenario && e.episodeScores.trainerFeel !== null);

  const raw: ParetoRawMetrics = {
    cvar5OverlapDepthM: avg(episodes.map((e) => e.cvar5OverlapDepthM)),
    cvar5HardContactPct: avg(episodes.map((e) => e.cvar5HardContactPct)),
    cvar5StraightLatJerkMps3: avg(episodes.map((e) => e.cvar5StraightLatJerkMps3)),
    bendLineErrM: bendRows.length > 0 ? avg(bendRows.map((s) => s.bendLineErrM)) : 0,
    renderLagM: bendRows.length > 0 ? avg(bendRows.map((s) => s.renderLagM)) : 0,
    sameWheelPileupPct: avg(episodes.map((e) => e.sameWheelPileupPct)),
    blockedBrakePct: avg(episodes.map((e) => e.blockedBrakePct)),
    effortToProgressLatencySec: climbRow?.trainer?.effortToProgressLatencySec ?? 23.0,
    climbPlacesGained: climbRow?.trainer?.placesGained ?? 0,
    z2DraftPct: z2Row?.trainer?.z2DraftPct ?? 0,
    z2PhantomBrakePct: z2Row?.trainer?.z2PhantomBrakePct ?? 0,
    z2SpeedMicroJitterMps: z2Row?.trainer?.z2SpeedMicroJitterMps ?? 0,
    z2PowerMicroJitterW: z2Row?.trainer?.z2PowerMicroJitterW ?? 0,
    steeringMonotonicity: biasRow?.trainer?.steeringMonotonicity ?? 0,
    meanSpeedMps: avg(episodes.map((e) => e.meanSpeedMps)),
    speedCvPct: avg(episodes.map((e) => e.speedCvPct)),
    flatAspectRatio:
      flatRows.length > 0
        ? avg(flatRows.map((s) => (s.packWidthM > 0.2 ? s.packLengthM / s.packWidthM : s.packLengthM)))
        : 0,
    bendAspectRatio:
      bendRows.length > 0
        ? avg(bendRows.map((s) => (s.packWidthM > 0.2 ? s.packLengthM / s.packWidthM : s.packLengthM)))
        : 0,
    narrowingAspectRatio:
      narrowRows.length > 0
        ? avg(narrowRows.map((s) => (s.packWidthM > 0.2 ? s.packLengthM / s.packWidthM : s.packLengthM)))
        : 0,
  };

  const objectives: ParetoObjectiveScores = {
    tailSafety: avg(episodes.map((e) => e.episodeScores.tailSafety)),
    packFlow: avg(episodes.map((e) => e.episodeScores.packFlow)),
    trainerFeel:
      trainerEps.length > 0
        ? avg(trainerEps.map((e) => e.episodeScores.trainerFeel ?? 0))
        : 0,
    paceRealism: avg(episodes.map((e) => e.episodeScores.paceRealism)),
  };

  return {
    tier,
    episodeCount: episodes.length,
    objectives,
    raw,
    hardGates: evaluateHardGates(episodes),
    scenarios,
  };
}
