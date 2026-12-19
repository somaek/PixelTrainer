/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  AeroPosture,
  ChaseCoalitionPacingSnapshot,
  ChaseCoalitionPhase,
  ChaseCoalitionState,
  PelotonChaseState,
  PelotonGroup,
  RiderState,
  SprintTrainCoordinatorState,
  TacticalRole,
} from './types.ts';
import {
  BIKE_LENGTH,
  CRR_DEFAULT,
  calculateRequiredPowerForSpeed,
  getCrrForRoadType,
} from './physics.ts';
import { getActiveRoute, getSectorAtDistance } from './track.ts';
import { evaluateOutsideFilterSteering } from './sprintTrain.ts';
import { TEAM_TACTICS_CONFIG } from './teamTacticsConfig.ts';

export const CHASE_LEASH_DISTANCE_M = 25000; // > 25km to go: Phase 1 — Leash
export const CHASE_PANIC_DISTANCE_M = 8000; // < 8km to go: Phase 3 — Panic / All-In
export const CHASE_PANIC_CATCH_RATE_SEC_PER_KM = 6.0; // > 6 s/km required catch rate triggers Panic
export const CHASE_CATCH_TARGET_DISTANCE_M = 3000; // Target reeling breakaway in by 3km to go
export const CHASE_MIN_CATCH_DISTANCE_M = 500; // Floor on catchDistance inside final 3.5km
export const CHASE_PACELINE_SPACING_M = 2.15; // Nominal center-to-center spacing in front chase paceline
export const CHASE_SPEED_RECALC_INTERVAL_SEC = 1.0; // Recompute targetChaseSpeed every 1 second

// Phase 1 — Leash constants
export const CHASE_LEASH_FLAT_LIMIT_SEC = 120; // 2 minutes on flat terrain
export const CHASE_LEASH_ROLLING_LIMIT_SEC = 150; // 2.5 minutes on rolling terrain
export const CHASE_LEASH_CLIMB_LIMIT_SEC = 180; // 3 minutes on hilly/mountain terrain
export const CHASE_PHASE1_EXCEEDED_MIN_CP = 0.95;
export const CHASE_PHASE1_EXCEEDED_MAX_CP = 1.00;

// Phase 2 — Structured Reel-In constants
export const CHASE_PHASE2_MIN_CP = 1.05;
export const CHASE_PHASE2_MAX_CP = 1.12;
export const CHASE_PHASE2_W_PRIME_ROTATE_RATIO = 0.40; // Rotate off when W' drops to 40%
export const CHASE_PHASE2_MIN_PULL_SEC = 30;
export const CHASE_PHASE2_MAX_PULL_SEC = 90;

// Phase 3 — Panic / All-In constants
export const CHASE_PHASE3_MIN_CP = 1.15;
export const CHASE_PHASE3_MAX_CP = 1.25;
export const CHASE_PHASE3_W_PRIME_PEEL_MIN = 0.10;
export const CHASE_PHASE3_W_PRIME_PEEL_MAX = 0.15;

export interface ChaseCoalitionStepOptions {
  allowUserTeamAutoCoalition?: boolean;
  /** True when player explicitly commands [3] Chase in Breakaway Mode */
  forceIncludeUserTeam?: boolean;
  /** Optional custom catch target distance from finish (meters); defaults to CHASE_CATCH_TARGET_DISTANCE_M */
  catchTargetDistanceM?: number;
  crosswindSkew?: number;
  totalDistanceKm?: number;
  sprintTrainState?: SprintTrainCoordinatorState | null;
  sampleLookaheadCurvatureRadPerM?: ((distM: number) => number) | null;
}

export interface ChaseCoalitionAiDirective {
  targetPower: number;
  posture: AeroPosture;
  role: TacticalRole;
  followTargetId?: string | null;
  statusText: string;
}

export function createEmptyChasePacingSnapshot(): ChaseCoalitionPacingSnapshot {
  return {
    distanceToFinishM: 0,
    gapMeters: 0,
    gapSeconds: 0,
    breakawaySpeedMps: 0,
    pelotonSpeedMps: 0,
    catchDistanceM: CHASE_MIN_CATCH_DISTANCE_M,
    timeToCatchSec: 60,
    requiredClosingSpeedMps: 0,
    targetChaseSpeedMps: 0,
    catchRateSecPerKm: 0,
  };
}

export function createChaseCoalitionState(): ChaseCoalitionState {
  return {
    active: false,
    phase: 'INACTIVE',
    eligibleTeams: [],
    pacelineRiderIds: [],
    filteringRiderIds: [],
    peelingRiderIds: [],
    panicSpentRiderIds: [],
    laneNormX: 0.0,
    pacing: createEmptyChasePacingSnapshot(),
    timeSinceLastPacingSec: CHASE_SPEED_RECALC_INTERVAL_SEC,
  };
}

export function clearRiderChaseCoalitionFields(rider: RiderState): void {
  rider.chaseStatus = 'IDLE';
  rider.chaseSlotIndex = null;
  rider.chaseLaneNormX = null;
  rider.chaseFilterSide = 0;
  rider.chasePeelSide = 0;
  rider.chasePeelTimer = 0;
  rider.chasePullElapsedSec = 0;
  rider.chasePullTargetSec = undefined;
}

export function isRiderInActiveChasePaceline(rider: Pick<RiderState, 'chaseStatus'>): boolean {
  return (
    rider.chaseStatus === 'PACELINE_PULLING' ||
    rider.chaseStatus === 'PACELINE_DRAFTING'
  );
}

export function isRiderActivelyChasing(rider: Pick<RiderState, 'chaseStatus'>): boolean {
  return (
    rider.chaseStatus === 'PACELINE_PULLING' ||
    rider.chaseStatus === 'PACELINE_DRAFTING' ||
    rider.chaseStatus === 'FILTERING'
  );
}

function getStageTerrainKindSimple(): 'flat' | 'rolling' | 'hilly' | 'mountain' {
  const route = getActiveRoute();
  if (!route) return 'rolling';
  if (route.isSummitFinish) return 'mountain';
  const distKm = Math.max(1, route.totalDistanceKm || 40);
  const mPerKm = (route.totalAscentMeters || 0) / distKm;
  const maxGrad = route.maxGradient || 0;
  if (mPerKm >= 22 || maxGrad >= 0.11) return 'mountain';
  if (mPerKm >= 13 || maxGrad >= 0.075) return 'hilly';
  if (mPerKm >= 6 || maxGrad >= 0.045) return 'rolling';
  return 'flat';
}

export function getLeashLimitSecondsForTerrain(
  terrainKind: 'flat' | 'rolling' | 'hilly' | 'mountain' = getStageTerrainKindSimple()
): number {
  if (terrainKind === 'flat') return CHASE_LEASH_FLAT_LIMIT_SEC; // 120s (2 min)
  if (terrainKind === 'rolling') return CHASE_LEASH_ROLLING_LIMIT_SEC; // 150s (2.5 min)
  return CHASE_LEASH_CLIMB_LIMIT_SEC; // 180s (3 min)
}

function isProtectedLeaderOrSprinter(rider: RiderState): boolean {
  if (rider.isProtectedSprinter) return true;
  if (
    rider.teamRole === 'leader' ||
    rider.teamRole === 'secondary-leader' ||
    rider.teamRole === 'third-leader'
  ) {
    return true;
  }
  if (rider.isPlayer && rider.teamRole !== 'domestique') return true;
  if (
    rider.stageJob === 'win-stage' ||
    rider.stageJob === 'protect-gc' ||
    rider.stageJob === 'gain-gc' ||
    rider.stageJob === 'earn-sprint-points' ||
    rider.stageJob === 'protect-sprint' ||
    rider.stageJob === 'earn-kom-points' ||
    rider.stageJob === 'protect-kom'
  ) {
    return true;
  }
  return false;
}

function isTeamPelotonPack(groupRiders: RiderState[]): boolean {
  if (groupRiders.length < 6) return false;
  if (groupRiders.some((r) => r.raceMode === 'group-ride')) return false;
  let hasLeader = false;
  let hasDomestique = false;
  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (
      r.teamRole === 'leader' ||
      r.teamRole === 'secondary-leader' ||
      r.teamRole === 'third-leader'
    ) {
      hasLeader = true;
    } else if (r.teamRole === 'domestique') {
      hasDomestique = true;
    }
    if (hasLeader && hasDomestique) return true;
  }
  return false;
}

function getRiderWPrimeRatio(rider: RiderState): number {
  return rider.wPrimeMax && rider.wPrimeMax > 0
    ? Math.max(0, Math.min(1, rider.wPrimeBal / rider.wPrimeMax))
    : 1.0;
}

/**
 * Deterministic 10-15% W' peel-off floor per rider for Phase 3 Panic.
 */
export function getPanicPeelWPrimeRatio(rider: Pick<RiderState, 'id' | 'bib'>): number {
  const seed = (rider.bib || 1) * 37 + (rider.id ? rider.id.charCodeAt(rider.id.length - 1) : 0);
  const step = (seed % 6) / 100; // 0.00 .. 0.05
  return Math.min(CHASE_PHASE3_W_PRIME_PEEL_MAX, CHASE_PHASE3_W_PRIME_PEEL_MIN + step);
}

/**
 * Dynamic Closing-Speed Pacing (3km Catch Target):
 *   catchDistance = Math.max(500, distanceToFinish - 3000)
 *   timeToCatch = catchDistance / Math.max(pelotonSpeed, 1)
 *   requiredClosingSpeed = gapMeters / timeToCatch
 *   targetChaseSpeed = breakawaySpeed + requiredClosingSpeed
 */
export function computeDynamicChaseTargetSpeed(params: {
  distanceToFinishM: number;
  gapMeters: number;
  breakawaySpeedMps: number;
  pelotonSpeedMps: number;
  gapSeconds?: number;
  catchTargetDistanceM?: number;
}): ChaseCoalitionPacingSnapshot {
  const distanceToFinishM = Math.max(0, params.distanceToFinishM);
  const gapMeters = Math.max(0, params.gapMeters);
  const pelotonSpeedMps = Math.max(0, params.pelotonSpeedMps);
  const breakawaySpeedMps = Math.max(0, params.breakawaySpeedMps);
  const catchTargetM = params.catchTargetDistanceM ?? CHASE_CATCH_TARGET_DISTANCE_M;

  const refGapSpeed = Math.max(pelotonSpeedMps, breakawaySpeedMps, 1);
  const gapSeconds =
    params.gapSeconds !== undefined && params.gapSeconds > 0
      ? params.gapSeconds
      : gapMeters / refGapSpeed;

  const catchDistanceM = Math.max(
    CHASE_MIN_CATCH_DISTANCE_M,
    distanceToFinishM - catchTargetM
  );
  const timeToCatchSec = catchDistanceM / Math.max(pelotonSpeedMps, 1);
  const requiredClosingSpeedMps = gapMeters / Math.max(1e-3, timeToCatchSec);
  const targetChaseSpeedMps = breakawaySpeedMps + requiredClosingSpeedMps;
  const distanceToFinishKm = Math.max(0.1, distanceToFinishM / 1000);
  const catchRateSecPerKm = gapSeconds / distanceToFinishKm;

  return {
    distanceToFinishM,
    gapMeters,
    gapSeconds,
    breakawaySpeedMps,
    pelotonSpeedMps,
    catchDistanceM,
    timeToCatchSec,
    requiredClosingSpeedMps,
    targetChaseSpeedMps,
    catchRateSecPerKm,
  };
}

/**
 * Evaluates the Three-Phase Chase State Machine:
 * - Phase 1 — LEASH (distanceToFinish > 25km and catchRate <= 6 s/km)
 * - Phase 2 — STRUCTURED_REEL_IN (25km >= distanceToFinish >= 8km and catchRate <= 6 s/km)
 * - Phase 3 — PANIC (distanceToFinish < 8km OR gapSeconds / distanceToFinishKm > 6)
 */
export function evaluateChaseCoalitionPhase(params: {
  hasBreakaway: boolean;
  distanceToFinishM: number;
  gapSeconds: number;
  previousPhase?: ChaseCoalitionPhase;
}): ChaseCoalitionPhase {
  if (!params.hasBreakaway || params.gapSeconds <= 0) {
    return 'INACTIVE';
  }
  const distM = Math.max(0, params.distanceToFinishM);
  const distKm = Math.max(0.1, distM / 1000);
  const catchRateSecPerKm = params.gapSeconds / distKm;

  if (distM < CHASE_PANIC_DISTANCE_M || catchRateSecPerKm > CHASE_PANIC_CATCH_RATE_SEC_PER_KM) {
    return 'PANIC';
  }

  // Light hysteresis on catch-rate Panic exit outside 8.4km so 5.99 vs 6.01 s/km does not chatter
  if (
    params.previousPhase === 'PANIC' &&
    distM >= CHASE_PANIC_DISTANCE_M &&
    (distM < CHASE_PANIC_DISTANCE_M + 400 || catchRateSecPerKm >= 5.35)
  ) {
    return 'PANIC';
  }

  if (distM > CHASE_LEASH_DISTANCE_M) {
    return 'LEASH';
  }

  return 'STRUCTURED_REEL_IN';
}

export function mapChasePhaseToLegacyState(
  phase: ChaseCoalitionPhase,
  gapSeconds = 0,
  leashLimitSeconds = CHASE_LEASH_ROLLING_LIMIT_SEC
): PelotonChaseState {
  if (phase === 'PANIC') return 'FULL_GAS';
  if (phase === 'STRUCTURED_REEL_IN') return 'URGENT';
  if (phase === 'LEASH' && gapSeconds > leashLimitSeconds) return 'URGENT';
  return 'CONTROLLED';
}

/**
 * Checks whether `teamName` has any rider in a breakaway group ahead of the peloton,
 * OR actively bridging clear ahead of the peloton nose into the breakaway.
 */
export function hasTeamRiderAheadOrBridgingToBreakaway(
  teamName: string,
  pelotonGroup: PelotonGroup,
  pelotonGroupIdx: number,
  groups: PelotonGroup[],
  allRiders: RiderState[]
): boolean {
  if (!teamName || pelotonGroupIdx <= 0) return false;
  const pelotonMemberSet = new Set(pelotonGroup.riderIds);
  const pelotonNoseDist = pelotonGroup.leadDistance;
  const frontBreakTailDist = (() => {
    const frontIds = new Set(groups[0]?.riderIds ?? []);
    let minD = Infinity;
    for (let i = 0; i < allRiders.length; i++) {
      const r = allRiders[i];
      if (!r.hasFinished && frontIds.has(r.id) && r.distance < minD) {
        minD = r.distance;
      }
    }
    return Number.isFinite(minD) ? minD : groups[0]?.leadDistance ?? pelotonNoseDist;
  })();

  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.hasFinished || r.team !== teamName) continue;
    const isActivePacelineChaser =
      r.chaseStatus === 'PACELINE_PULLING' || r.chaseStatus === 'PACELINE_DRAFTING';
    // 1. In any group ahead of the peloton (ignore active chasers who merely stretched <45m off the peloton nose without reaching groups[0])
    for (let g = 0; g < pelotonGroupIdx; g++) {
      if (groups[g].riderIds.includes(r.id) && r.distance > pelotonNoseDist + 8) {
        if (g > 0 && isActivePacelineChaser && r.distance - pelotonNoseDist < 45) {
          continue;
        }
        return true;
      }
    }
    // 2. Bridged clear ahead of the peloton nose or joined breakaway tail
    if (
      !pelotonMemberSet.has(r.id) &&
      r.distance > pelotonNoseDist + 10 &&
      !(isActivePacelineChaser && r.distance < frontBreakTailDist - 15 && r.distance - pelotonNoseDist < 45)
    ) {
      return true;
    }
    if (
      (r.targetRole === 'bridge' || r.targetRole === 'attack' || r.targetRole === 'follow-attack') &&
      (r.distance >= frontBreakTailDist - 6 || r.distance > pelotonNoseDist + 15)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates whether a team in the peloton has a high-rated Protected Sprinter or GC/Stage leader
 * sheltered in the peloton, returning their interest score (0 if ineligible).
 */
function scoreTeamChaseInterest(
  members: RiderState[],
  terrainKind: 'flat' | 'rolling' | 'hilly' | 'mountain'
): number {
  let bestLeaderScore = 0;
  let hasProtectedLeaderInPeloton = false;

  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    if (m.hasFinished || m.isBonked) continue;

    const isLeaderRole =
      m.teamRole === 'leader' ||
      m.teamRole === 'secondary-leader' ||
      m.teamRole === 'third-leader' ||
      Boolean(m.isProtectedSprinter);
    if (!isLeaderRole) continue;

    const pheno = (m.phenotype || '').toLowerCase();
    const isSprinter =
      Boolean(m.isProtectedSprinter) ||
      m.archetype === 'sprinter' ||
      pheno.includes('sprinter') ||
      m.teamTarget === 'sprint' ||
      m.stageJob === 'earn-sprint-points' ||
      m.stageJob === 'protect-sprint' ||
      (m.maxSprintPower || 0) >= 1200;

    const isGcOrStageLeader =
      m.teamRole === 'leader' ||
      m.teamTarget === 'gc' ||
      m.stageJob === 'protect-gc' ||
      m.stageJob === 'gain-gc' ||
      m.stageJob === 'win-stage' ||
      (m.gcRank !== undefined && m.gcRank <= 10);

    // Pure non-GC sprinters do not force their team to chase high-mountain summit stages
    if (terrainKind === 'mountain' && isSprinter && !isGcOrStageLeader && (m.gcRank ?? 99) > 15) {
      continue;
    }

    hasProtectedLeaderInPeloton = true;
    const rating = m.rating ?? Math.round((m.criticalPower || 330) / 4.3);
    let candidateScore = rating;

    if (m.isProtectedSprinter && (terrainKind === 'flat' || terrainKind === 'rolling')) {
      candidateScore += 32;
    } else if (isSprinter && (terrainKind === 'flat' || terrainKind === 'rolling')) {
      candidateScore += 24;
    }
    if (m.gcRank === 1) candidateScore += 35;
    else if ((m.gcRank ?? 99) <= 3) candidateScore += 22;
    else if ((m.gcRank ?? 99) <= 10) candidateScore += 12;
    if (m.sprintRank === 1 && terrainKind !== 'mountain') candidateScore += 22;
    if (isGcOrStageLeader) candidateScore += 14;

    if (candidateScore > bestLeaderScore) {
      bestLeaderScore = candidateScore;
    }
  }

  return hasProtectedLeaderInPeloton ? bestLeaderScore : 0;
}

/**
 * Selects 2–4 interested teams for the Multi-Team Chase Coalition:
 * - No rider in the breakaway (or bridging into it).
 * - Has a high-rated Protected Sprinter or GC/Stage leader in the peloton.
 * - Has at least 1 available non-protected domestique in the peloton (not in an active Sprint Train).
 */
export function selectEligibleChaseCoalitionTeams(params: {
  pelotonGroup: PelotonGroup;
  pelotonGroupIdx: number;
  groups: PelotonGroup[];
  allRiders: RiderState[];
  phase: ChaseCoalitionPhase;
  allowUserTeamAutoCoalition?: boolean;
  forceIncludeUserTeam?: boolean;
  sprintTrainState?: SprintTrainCoordinatorState | null;
  previousEligibleTeams?: string[];
}): string[] {
  const {
    pelotonGroup,
    pelotonGroupIdx,
    groups,
    allRiders,
    phase,
    allowUserTeamAutoCoalition = false,
    forceIncludeUserTeam = false,
    sprintTrainState,
    previousEligibleTeams = [],
  } = params;

  if (phase === 'INACTIVE' || pelotonGroupIdx <= 0) return [];

  const memberSet = new Set(pelotonGroup.riderIds);
  const groupRiders = allRiders.filter((r) => !r.hasFinished && memberSet.has(r.id));
  if (!isTeamPelotonPack(groupRiders)) return [];

  const terrainKind = getStageTerrainKindSimple();
  const totalDistM = Math.max(1000, (getActiveRoute()?.totalDistanceKm || 48.5) * 1000);
  const distToFinishM = Math.max(0, totalDistM - pelotonGroup.leadDistance);
  const byTeam = new Map<string, RiderState[]>();

  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (!r.team) continue;
    if (r.isUserTeam && !allowUserTeamAutoCoalition && !forceIncludeUserTeam) continue;
    let list = byTeam.get(r.team);
    if (!list) {
      list = [];
      byTeam.set(r.team, list);
    }
    list.push(r);
  }

  const minDomWPrime =
    phase === 'PANIC' ? CHASE_PHASE3_W_PRIME_PEEL_MAX : 0.25;
  const prevSet = new Set(previousEligibleTeams);
  const scored: Array<{ team: string; score: number }> = [];

  for (const [teamName, members] of byTeam.entries()) {
    const isForcedUserTeam =
      forceIncludeUserTeam && members.some((m) => m.isUserTeam);

    // Clean Sprint Train handoff inside final 5km: if this team has triggered its sprint train, release from ChaseCoalition
    if (distToFinishM <= 5000 && sprintTrainState?.activeTrains[teamName]) {
      continue;
    }

    // Immediate withdrawal if any teammate is in or bridging into the breakaway (unless player explicitly commanded [3] Chase)
    if (
      !isForcedUserTeam &&
      hasTeamRiderAheadOrBridgingToBreakaway(
        teamName,
        pelotonGroup,
        pelotonGroupIdx,
        groups,
        allRiders
      )
    ) {
      continue;
    }

    const interestScore = isForcedUserTeam
      ? Math.max(95, scoreTeamChaseInterest(members, terrainKind))
      : scoreTeamChaseInterest(members, terrainKind);
    if (interestScore <= 0) continue;

    // Must have at least 1 non-protected domestique available in the peloton
    const availableDoms = members.filter((r) => {
      if (r.isPlayer || r.isBonked || r.hasFinished) return false;
      if (r.teamRole !== 'domestique' || isProtectedLeaderOrSprinter(r)) return false;
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') return false;
      if (phase === 'PANIC' && r.chasePanicSpent) return false;
      const wR = getRiderWPrimeRatio(r);
      const isAlreadyInPaceline = isRiderActivelyChasing(r);
      const floor = isAlreadyInPaceline
        ? phase === 'PANIC'
          ? getPanicPeelWPrimeRatio(r)
          : CHASE_PHASE2_W_PRIME_ROTATE_RATIO * 0.85
        : minDomWPrime;
      return wR > floor;
    });
    if (availableDoms.length === 0) continue;

    // Small continuity bonus so equal-rated teams don't thrash every tick
    const continuityBonus = prevSet.has(teamName) ? 8 : 0;
    const depthBonus = Math.min(10, availableDoms.length * 3);
    scored.push({
      team: teamName,
      score: interestScore + continuityBonus + depthBonus + (isForcedUserTeam ? 120 : 0),
    });
  }

  scored.sort((a, b) => b.score - a.score || a.team.localeCompare(b.team));

  // Select 2–4 interested teams (up to 4 when available)
  const maxTeams = 4;
  return scored.slice(0, maxTeams).map((e) => e.team);
}

function scoreDomestiqueForChasePaceline(
  dom: RiderState,
  phase: ChaseCoalitionPhase,
  pelotonNoseDist: number,
  isReservedPrimaryProtector: boolean = false
): number {
  const wR = getRiderWPrimeRatio(dom);
  const cp = dom.criticalPower || 320;
  const pheno = (dom.phenotype || '').toLowerCase();
  const isRouleurOrTt =
    dom.archetype === 'rouleur' ||
    pheno.includes('rouleur') ||
    pheno.includes('time trial') ||
    pheno.includes('tt') ||
    pheno.includes('classics');
  const isMarker = dom.stageJob === 'mark-gc' || dom.stageJob === 'mark-kom';
  const isPrimaryProtector = dom.stageJob === 'protect-leader';
  const isLeadOut1 = dom.leadOutOrder === 1;

  let jobBias = 0;
  if (isReservedPrimaryProtector) {
    jobBias += TEAM_TACTICS_CONFIG.chase.lastProtectorPenalty;
  } else if (phase !== 'PANIC') {
    // In Leash / Structured Reel-In, prefer rouleurs & non-primary-escort/non-pilot-fish domestiques first
    if (isMarker) jobBias -= 140;
    if (isPrimaryProtector) jobBias -= 90;
    if (isLeadOut1) jobBias -= 70;
    if (dom.stageJob === 'breakaway') jobBias -= 35;
  } else {
    // In Panic / All-In, all remaining non-protected domestiques commit; use pilot fish last in queue
    if (isLeadOut1) jobBias -= 25;
  }

  const activeBonus = isRiderActivelyChasing(dom) ? 160 : 0;
  const distBonus = Math.max(-6, -Math.max(0, pelotonNoseDist - dom.distance) * 0.25);
  return (
    activeBonus +
    jobBias +
    wR * 180 +
    cp * 0.45 +
    (isRouleurOrTt ? 28 : 0) +
    distBonus
  );
}

function computeTargetPullDurationSec(
  rider: RiderState,
  phase: ChaseCoalitionPhase,
  pacelineSize: number
): number {
  if (phase === 'PANIC') {
    return 180; // In Panic, pull is governed by burning W' down to 10-15% rather than early timer cut-off
  }
  if (phase === 'LEASH') {
    return 75;
  }
  const terrain = getStageTerrainKindSimple();
  const wR = getRiderWPrimeRatio(rider);
  const baseSec =
    terrain === 'flat'
      ? pacelineSize >= 5
        ? 40
        : 48
      : terrain === 'rolling'
      ? pacelineSize >= 5
        ? 45
        : 55
      : 70;
  const scaled = Math.round(baseSec * (0.85 + 0.30 * wR));
  return Math.max(CHASE_PHASE2_MIN_PULL_SEC, Math.min(CHASE_PHASE2_MAX_PULL_SEC, scaled));
}

function measureBreakawayLiveSpeedMps(
  leadBreakGroup: PelotonGroup,
  allRiders: RiderState[]
): number {
  const breakSet = new Set(leadBreakGroup.riderIds);
  let sumSpeed = 0;
  let count = 0;
  let maxWorkingSpeed = 0;
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.hasFinished || !breakSet.has(r.id)) continue;
    sumSpeed += r.speed;
    count++;
    if (!r.isBonked && r.speed > maxWorkingSpeed) {
      maxWorkingSpeed = r.speed;
    }
  }
  if (count === 0) return Math.max(1, leadBreakGroup.avgSpeed || 10);
  const meanSpeed = sumSpeed / count;
  // Blend mean and lead speed so brief paceline rotation inside a small break doesn't under-report break speed
  return count === 1 ? meanSpeed : meanSpeed * 0.7 + maxWorkingSpeed * 0.3;
}

function measurePelotonChaseSpeedMps(
  pelotonGroup: PelotonGroup,
  groupRiders: RiderState[],
  coalition: ChaseCoalitionState
): number {
  if (coalition.pacelineRiderIds.length > 0) {
    const frontId = coalition.pacelineRiderIds[0];
    const frontRider = groupRiders.find((r) => r.id === frontId);
    if (frontRider && frontRider.speed > 1) {
      return Math.max(pelotonGroup.avgSpeed || frontRider.speed, frontRider.speed * 0.75 + (pelotonGroup.avgSpeed || frontRider.speed) * 0.25);
    }
  }
  return Math.max(1, pelotonGroup.avgSpeed || groupRiders[0]?.speed || 10);
}

/**
 * Releases all riders of a specific team from an active ChaseCoalition (e.g. on breakaway bridge
 * or when that team triggers its Sprint Train inside the final 5km).
 */
export function releaseTeamFromChaseCoalition(
  groups: PelotonGroup[],
  allRiders: RiderState[],
  teamName: string
): void {
  if (!teamName) return;
  const teamRiderIds = new Set<string>();
  for (let i = 0; i < allRiders.length; i++) {
    const r = allRiders[i];
    if (r.team === teamName) {
      teamRiderIds.add(r.id);
      if (r.chaseStatus && r.chaseStatus !== 'IDLE') {
        clearRiderChaseCoalitionFields(r);
        if (r.pacelinePhase === 'rotating-off') {
          r.pacelinePhase = 'following';
        }
      }
    }
  }

  for (let g = 0; g < groups.length; g++) {
    const cc = groups[g].chaseCoalition;
    if (!cc) continue;
    cc.eligibleTeams = cc.eligibleTeams.filter((t) => t !== teamName);
    cc.pacelineRiderIds = cc.pacelineRiderIds.filter((id) => !teamRiderIds.has(id));
    cc.filteringRiderIds = cc.filteringRiderIds.filter((id) => !teamRiderIds.has(id));
    cc.peelingRiderIds = cc.peelingRiderIds.filter((id) => !teamRiderIds.has(id));
  }
}

function deactivateGroupChaseCoalition(
  group: PelotonGroup,
  groupRiders: RiderState[],
  resetPanicSpent: boolean
): void {
  const cc = group.chaseCoalition;
  if (cc) {
    cc.active = false;
    cc.phase = 'INACTIVE';
    cc.eligibleTeams = [];
    cc.pacelineRiderIds = [];
    cc.filteringRiderIds = [];
    cc.peelingRiderIds = [];
    if (resetPanicSpent) {
      cc.panicSpentRiderIds = [];
    }
  }
  for (let i = 0; i < groupRiders.length; i++) {
    const r = groupRiders[i];
    if (r.chaseStatus && r.chaseStatus !== 'IDLE') {
      clearRiderChaseCoalitionFields(r);
      if (r.pacelinePhase === 'rotating-off' && (!r.sprintTrainStatus || r.sprintTrainStatus === 'IDLE')) {
        r.pacelinePhase = 'following';
      }
    }
    if (resetPanicSpent) {
      r.chasePanicSpent = false;
    }
  }
}

function chooseChasePeelSide(
  rider: RiderState,
  laneNormX: number,
  crosswindSkew: number
): -1 | 1 {
  if (Math.abs(crosswindSkew) > 0.12) {
    // Swing into the windward side away from the sheltered echelon line
    return crosswindSkew > 0 ? -1 : 1;
  }
  const curLaneM =
    typeof rider.lane3dM === 'number' && Number.isFinite(rider.lane3dM)
      ? rider.lane3dM
      : laneNormX * 2.75;
  if (Math.abs(curLaneM) > 0.35) {
    return curLaneM > 0 ? 1 : -1;
  }
  return (rider.bib || 1) % 2 === 0 ? 1 : -1;
}

/**
 * Steps Multi-Team ChaseCoalition state machines across all peloton groups.
 */
export function updateChaseCoalitions(
  groups: PelotonGroup[],
  allRiders: RiderState[],
  dtSeconds: number,
  options?: ChaseCoalitionStepOptions
): void {
  const dt = Math.max(0.01, Math.min(1.0, dtSeconds || 0.1));
  const route = getActiveRoute();
  const totalDistKm = options?.totalDistanceKm ?? route?.totalDistanceKm ?? 48.5;
  const totalDistMeters = Math.max(1000, totalDistKm * 1000);
  const allowUserTeamAutoCoalition = Boolean(options?.allowUserTeamAutoCoalition);
  const forceIncludeUserTeam = Boolean(options?.forceIncludeUserTeam);
  const catchTargetDistanceM =
    options?.catchTargetDistanceM ??
    (forceIncludeUserTeam
      ? TEAM_TACTICS_CONFIG.chase.coalitionCatchTargetM
      : CHASE_CATCH_TARGET_DISTANCE_M);
  const crosswindSkew = options?.crosswindSkew ?? 0;
  const sprintTrainState = options?.sprintTrainState ?? null;
  const sampleCurv = options?.sampleLookaheadCurvatureRadPerM ?? null;

  const ridersById = new Map<string, RiderState>();
  for (let i = 0; i < allRiders.length; i++) {
    ridersById.set(allRiders[i].id, allRiders[i]);
  }

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const group = groups[gIdx];
    const memberSet = new Set(group.riderIds);
    const groupRiders = allRiders.filter((r) => !r.hasFinished && memberSet.has(r.id));

    if (!group.chaseCoalition) {
      group.chaseCoalition = createChaseCoalitionState();
    }
    const cc = group.chaseCoalition;

    // 1. Clean Handoff when breakaway is caught (gIdx === 0) or non-team peloton
    const isTeamPeloton = isTeamPelotonPack(groupRiders);
    const leadBreakGroup = gIdx > 0 ? groups[0] : undefined;
    const rawGapMeters =
      leadBreakGroup && gIdx > 0
        ? Math.max(0, leadBreakGroup.leadDistance - group.leadDistance)
        : 0;

    if (!isTeamPeloton || gIdx === 0 || !leadBreakGroup || rawGapMeters <= 0) {
      deactivateGroupChaseCoalition(group, groupRiders, true);
      continue;
    }

    // Reset panicSpent flags if a brand-new breakaway formed after a previous catch
    if (!cc.active && cc.lastBreakawayGroupId && cc.lastBreakawayGroupId !== leadBreakGroup.id) {
      cc.panicSpentRiderIds = [];
      for (let i = 0; i < groupRiders.length; i++) {
        groupRiders[i].chasePanicSpent = false;
      }
    }
    cc.lastBreakawayGroupId = leadBreakGroup.id;

    // 2. Measure live distances, speeds, and gap
    let pelotonNoseDist = group.leadDistance;
    for (let i = 0; i < groupRiders.length; i++) {
      if (groupRiders[i].distance > pelotonNoseDist) {
        pelotonNoseDist = groupRiders[i].distance;
      }
    }
    const distanceToFinishM = Math.max(0, totalDistMeters - pelotonNoseDist);
    const rawBreakSpeed = measureBreakawayLiveSpeedMps(leadBreakGroup, allRiders);
    const smoothedBreakSpeed =
      cc.smoothedBreakawaySpeedMps && cc.smoothedBreakawaySpeedMps > 1
        ? rawBreakSpeed >= cc.smoothedBreakawaySpeedMps
          ? rawBreakSpeed
          : cc.smoothedBreakawaySpeedMps * 0.65 + rawBreakSpeed * 0.35
        : rawBreakSpeed;
    cc.smoothedBreakawaySpeedMps = smoothedBreakSpeed;

    const pelotonSpeedMps = measurePelotonChaseSpeedMps(group, groupRiders, cc);
    const liveGapMeters = Math.max(0, leadBreakGroup.leadDistance - pelotonNoseDist);
    const refSpeedForGap = Math.max(pelotonSpeedMps, smoothedBreakSpeed, 1);
    const liveGapSeconds =
      group.gapToLeaderSeconds !== undefined && group.gapToLeaderSeconds > 0
        ? group.gapToLeaderSeconds
        : liveGapMeters / refSpeedForGap;

    // 3. Evaluate Three-Phase Chase State Machine
    const prevPhase = cc.phase;
    const nextPhase = evaluateChaseCoalitionPhase({
      hasBreakaway: liveGapMeters > 0,
      distanceToFinishM,
      gapSeconds: liveGapSeconds,
      previousPhase: prevPhase,
    });
    const phaseChanged = nextPhase !== prevPhase;
    cc.phase = nextPhase;

    // 4. Dynamic Closing-Speed Pacing (recomputed every 1.0s or immediately on activation/phase change)
    cc.timeSinceLastPacingSec += dt;
    if (
      !cc.active ||
      phaseChanged ||
      cc.timeSinceLastPacingSec >= CHASE_SPEED_RECALC_INTERVAL_SEC ||
      cc.pacing.targetChaseSpeedMps <= 0
    ) {
      cc.pacing = computeDynamicChaseTargetSpeed({
        distanceToFinishM,
        gapMeters: liveGapMeters,
        breakawaySpeedMps: smoothedBreakSpeed,
        pelotonSpeedMps,
        gapSeconds: liveGapSeconds,
        catchTargetDistanceM,
      });
      cc.timeSinceLastPacingSec = 0;
    } else {
      // Keep live telemetry distance/gap current between 1Hz targetChaseSpeed updates
      cc.pacing.distanceToFinishM = distanceToFinishM;
      cc.pacing.gapMeters = liveGapMeters;
      cc.pacing.gapSeconds = liveGapSeconds;
    }

    // Sync legacy group.chaseState so radio commentary & HUD badges reflect exact active phase
    const leashSec = getLeashLimitSecondsForTerrain();
    group.chaseState = mapChasePhaseToLegacyState(nextPhase, liveGapSeconds, leashSec);

    // 5. Release any riders whose team triggered a Sprint Train inside 5km OR who entered Sprint Train status,
    //    AND immediately withdraw any team whose rider bridged into or joined the breakaway!
    const eligibleTeams = selectEligibleChaseCoalitionTeams({
      pelotonGroup: group,
      pelotonGroupIdx: gIdx,
      groups,
      allRiders,
      phase: nextPhase,
      allowUserTeamAutoCoalition,
      forceIncludeUserTeam,
      sprintTrainState,
      previousEligibleTeams: cc.eligibleTeams,
    });
    const eligibleTeamSet = new Set(eligibleTeams);
    cc.eligibleTeams = eligibleTeams;

    if (eligibleTeams.length === 0) {
      deactivateGroupChaseCoalition(group, groupRiders, false);
      continue;
    }
    cc.active = true;

    // Withdraw any previously active chaser whose team is no longer eligible (e.g. teammate bridged to break
    // or triggered Sprint Train inside 5km) or who left the group / bonked / entered a Sprint Train
    const shouldReleaseRider = (r: RiderState | undefined): boolean => {
      if (!r || r.hasFinished || r.isBonked || !memberSet.has(r.id)) return true;
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') return true;
      if (distanceToFinishM <= 5000 && r.team && sprintTrainState?.activeTrains[r.team]) return true;
      if (!r.team || !eligibleTeamSet.has(r.team)) return true;
      if (isProtectedLeaderOrSprinter(r) || r.isPlayer) return true;
      return false;
    };

    for (let i = 0; i < groupRiders.length; i++) {
      const r = groupRiders[i];
      if (!r.chaseStatus || r.chaseStatus === 'IDLE' || r.chaseStatus === 'SPENT') continue;
      if (shouldReleaseRider(r)) {
        clearRiderChaseCoalitionFields(r);
        if (r.pacelinePhase === 'rotating-off' && (!r.sprintTrainStatus || r.sprintTrainStatus === 'IDLE')) {
          r.pacelinePhase = 'following';
        }
      }
    }

    cc.pacelineRiderIds = cc.pacelineRiderIds.filter((id) => !shouldReleaseRider(ridersById.get(id)));
    cc.filteringRiderIds = cc.filteringRiderIds.filter((id) => !shouldReleaseRider(ridersById.get(id)));
    cc.peelingRiderIds = cc.peelingRiderIds.filter((id) => {
      const r = ridersById.get(id);
      if (!r || r.hasFinished || !memberSet.has(r.id)) return false;
      if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') {
        clearRiderChaseCoalitionFields(r);
        return false;
      }
      if (distanceToFinishM <= 5000 && r.team && sprintTrainState?.activeTrains[r.team]) {
        clearRiderChaseCoalitionFields(r);
        return false;
      }
      if (!r.team || !eligibleTeamSet.has(r.team)) {
        clearRiderChaseCoalitionFields(r);
        return false;
      }
      return true;
    });

    // 6. Step Peeling-Off riders:
    //    - In Phase 1 / Phase 2: peel laterally away from paceline, drop power briefly, and slot into
    //      the rear of the chase paceline once behind the tail of the chase paceline (or timer elapses).
    //    - In Phase 3 (PANIC) or if chasePanicSpent: peel off laterally and drop back into the pack completely (SPENT).
    const nextPeelingIds: string[] = [];
    const pacelineTailDist = (() => {
      let minD = pelotonNoseDist;
      for (const id of cc.pacelineRiderIds) {
        const pr = ridersById.get(id);
        if (pr && pr.distance < minD) minD = pr.distance;
      }
      return minD;
    })();

    for (const id of cc.peelingRiderIds) {
      const r = ridersById.get(id);
      if (!r) continue;
      r.chasePeelTimer = Math.max(0, (r.chasePeelTimer ?? 0) - dt);
      const isBehindPacelineTail =
        cc.pacelineRiderIds.length === 0 || r.distance <= pacelineTailDist - 1.4;
      const peelFinished = isBehindPacelineTail || (r.chasePeelTimer ?? 0) <= 0;

      if (!peelFinished) {
        r.chaseStatus = 'PEELING_OFF';
        r.pacelinePhase = 'rotating-off';
        r.pacelineRotationState = 'SWINGING_OFF';
        nextPeelingIds.push(id);
      } else if (r.chasePanicSpent || nextPhase === 'PANIC' && getRiderWPrimeRatio(r) <= getPanicPeelWPrimeRatio(r) + 0.03) {
        // Phase 3 Panic peel-off complete: drop back into the pack completely rather than rotating back in
        r.chasePanicSpent = true;
        if (!cc.panicSpentRiderIds.includes(r.id)) {
          cc.panicSpentRiderIds.push(r.id);
        }
        clearRiderChaseCoalitionFields(r);
        r.chaseStatus = 'SPENT';
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
      } else {
        // Phase 1 / Phase 2 peel-off complete: slot cleanly into the rear of the chase paceline to recover W' in draft
        r.chaseStatus = 'PACELINE_DRAFTING';
        r.chasePeelSide = 0;
        r.chasePeelTimer = 0;
        r.chasePullElapsedSec = 0;
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
        if (!cc.pacelineRiderIds.includes(r.id)) {
          cc.pacelineRiderIds.push(r.id);
        }
      }
    }
    cc.peelingRiderIds = nextPeelingIds;

    // 7. Rider Allocation by Phase:
    //    - Phase 1 (LEASH): 1–2 domestiques total across eligible teams.
    //    - Phase 2 (STRUCTURED_REEL_IN): 1–2 domestiques per eligible team (3–6 domestiques total).
    //    - Phase 3 (PANIC): ALL remaining non-protected domestiques from eligible teams (excluding panicSpent).
    const currentlyAssignedSet = new Set<string>([
      ...cc.pacelineRiderIds,
      ...cc.filteringRiderIds,
      ...cc.peelingRiderIds,
    ]);

    const candidatesByTeam = new Map<string, RiderState[]>();
    for (const teamName of eligibleTeams) {
      const rawTeamDoms = groupRiders.filter((r) => {
        if (r.team !== teamName || r.isPlayer || r.isBonked || r.hasFinished) return false;
        if (r.teamRole !== 'domestique' || isProtectedLeaderOrSprinter(r)) return false;
        if (r.sprintTrainStatus && r.sprintTrainStatus !== 'IDLE') return false;
        if (nextPhase === 'PANIC' && r.chasePanicSpent) return false;
        const wR = getRiderWPrimeRatio(r);
        if (currentlyAssignedSet.has(r.id)) {
          return nextPhase === 'PANIC' ? wR > 0.08 : wR > 0.18;
        }
        return nextPhase === 'PANIC' ? wR > CHASE_PHASE3_W_PRIME_PEEL_MAX + 0.02 : wR >= 0.35;
      });
      // For user team under [3] Chase, hold back the primary protect-leader rider on the leader's nose
      // whenever at least one non-protecting domestique is eligible.
      const isUserTeamInGroup = rawTeamDoms.some((r) => r.isUserTeam);
      const nonProtectors = isUserTeamInGroup
        ? rawTeamDoms.filter((r) => r.stageJob !== 'protect-leader')
        : rawTeamDoms;
      const protectors = isUserTeamInGroup
        ? rawTeamDoms
            .filter((r) => r.stageJob === 'protect-leader')
            .sort((a, b) => (b.rating ?? 75) - (a.rating ?? 75) || a.bib - b.bib)
        : [];
      const reservedPrimaryProtectorId =
        isUserTeamInGroup && nonProtectors.length > 0 && protectors.length > 0
          ? protectors[0].id
          : null;
      const eligiblePool =
        reservedPrimaryProtectorId !== null
          ? rawTeamDoms.filter((r) => r.id !== reservedPrimaryProtectorId)
          : rawTeamDoms;
      const teamDoms = eligiblePool.sort(
        (a, b) =>
          scoreDomestiqueForChasePaceline(
            b,
            nextPhase,
            pelotonNoseDist,
            b.id === reservedPrimaryProtectorId
          ) -
            scoreDomestiqueForChasePaceline(
              a,
              nextPhase,
              pelotonNoseDist,
              a.id === reservedPrimaryProtectorId
            ) || a.bib - b.bib
      );
      candidatesByTeam.set(teamName, teamDoms);
    }

    let desiredIds: string[] = [];
    if (nextPhase === 'LEASH') {
      const maxTotalLeash =
        eligibleTeams.length >= 2 && (liveGapSeconds > 45 || liveGapSeconds > leashSec * 0.5)
          ? 2
          : 1;
      for (let round = 0; round < 2 && desiredIds.length < maxTotalLeash; round++) {
        for (const teamName of eligibleTeams) {
          if (desiredIds.length >= maxTotalLeash) break;
          const dom = candidatesByTeam.get(teamName)?.[round];
          if (dom && !desiredIds.includes(dom.id)) {
            desiredIds.push(dom.id);
          }
        }
      }
    } else if (nextPhase === 'STRUCTURED_REEL_IN') {
      // 1-2 domestiques per eligible team, forming a 3-6 rider shared front paceline interleaved across teams
      const maxTotalPhase2 = 6;
      const perTeamCap = 2;
      for (let round = 0; round < perTeamCap && desiredIds.length < maxTotalPhase2; round++) {
        for (const teamName of eligibleTeams) {
          if (desiredIds.length >= maxTotalPhase2) break;
          const dom = candidatesByTeam.get(teamName)?.[round];
          if (dom && !desiredIds.includes(dom.id)) {
            desiredIds.push(dom.id);
          }
        }
      }
    } else {
      // Phase 3 — PANIC: Commit ALL remaining non-protected domestiques from interested coalition teams, interleaved
      let maxDepth = 0;
      for (const list of candidatesByTeam.values()) {
        if (list.length > maxDepth) maxDepth = list.length;
      }
      for (let round = 0; round < maxDepth; round++) {
        for (const teamName of eligibleTeams) {
          const dom = candidatesByTeam.get(teamName)?.[round];
          if (dom && !desiredIds.includes(dom.id)) {
            desiredIds.push(dom.id);
          }
        }
      }
    }

    const desiredSet = new Set(desiredIds);

    // Trim any extra riders when stepping down (e.g., Phase 2 -> Phase 1)
    for (const id of [...cc.pacelineRiderIds, ...cc.filteringRiderIds]) {
      if (!desiredSet.has(id)) {
        const r = ridersById.get(id);
        if (r) clearRiderChaseCoalitionFields(r);
      }
    }
    cc.pacelineRiderIds = cc.pacelineRiderIds.filter((id) => desiredSet.has(id));
    cc.filteringRiderIds = cc.filteringRiderIds.filter((id) => desiredSet.has(id));

    // Categorize newly added desired domestiques:
    // - Already near the peloton nose (within 3.5m of nose or tail of paceline with clear lane): join paceline
    // - Deeper in the peloton behind passive riders: enter FILTERING (outside-filtering move-up)
    for (const id of desiredIds) {
      if (
        cc.pacelineRiderIds.includes(id) ||
        cc.filteringRiderIds.includes(id) ||
        cc.peelingRiderIds.includes(id)
      ) {
        continue;
      }
      const r = ridersById.get(id);
      if (!r) continue;
      const targetTailZ =
        pelotonNoseDist - cc.pacelineRiderIds.length * CHASE_PACELINE_SPACING_M;
      const hasPassiveBlockerAhead = groupRiders.some(
        (o) =>
          o.id !== r.id &&
          !desiredSet.has(o.id) &&
          o.distance > r.distance + 0.25 &&
          o.distance - r.distance <= 3.8 &&
          Math.abs((o.lane3dM ?? 0) - (r.lane3dM ?? 0)) <= 0.85
      );
      if (r.distance >= targetTailZ - 1.6 && !hasPassiveBlockerAhead) {
        cc.pacelineRiderIds.push(id);
      } else {
        cc.filteringRiderIds.push(id);
      }
    }

    // 8. Step Outside-Filtering chasers moving up from deep in the peloton
    const activeChaseIgnoreSet = new Set<string>([
      ...cc.pacelineRiderIds,
      ...cc.filteringRiderIds,
      ...cc.peelingRiderIds,
    ]);
    const stillFilteringIds: string[] = [];
    for (const id of cc.filteringRiderIds) {
      const r = ridersById.get(id);
      if (!r) continue;
      // Target the nose of the peloton (or tail of existing front chase paceline near the nose)
      const pacelineInsertSlotZ =
        cc.pacelineRiderIds.length === 0
          ? pelotonNoseDist
          : Math.max(
              pelotonNoseDist - cc.pacelineRiderIds.length * CHASE_PACELINE_SPACING_M,
              pelotonNoseDist - 5.0
            );
      const lookaheadCurv = sampleCurv ? sampleCurv(r.distance) : 0;
      const filterEval = evaluateOutsideFilterSteering(
        r,
        pacelineInsertSlotZ,
        cc.laneNormX,
        groupRiders,
        lookaheadCurv,
        activeChaseIgnoreSet
      );

      const reachedFrontWindow = r.distance >= pacelineInsertSlotZ - 0.95;
      const latCloseToLine = Math.abs((r.lane3dM ?? 0) - cc.laneNormX * 2.75) <= 0.90;

      if (reachedFrontWindow && (filterEval.mode === 'slot-in' || latCloseToLine)) {
        // Reached nose / chase paceline slot -> merge into ChaseCoalition paceline!
        r.chaseFilterSide = 0;
        cc.pacelineRiderIds.push(r.id);
      } else {
        r.chaseStatus = 'FILTERING';
        r.chaseSlotIndex = null;
        r.chaseLaneNormX = cc.laneNormX;
        r.chaseFilterSide = filterEval.filterSide;
        r.pacelinePhase = 'pulling';
        r.pacelineRotationState = 'WORKING_LINE';
        r.pacelineLaneTargetM =
          (filterEval.mode === 'filter-outside' ? filterEval.desiredNormX : cc.laneNormX) * 2.75;
        stillFilteringIds.push(r.id);
      }
    }
    cc.filteringRiderIds = stillFilteringIds;

    // If paceline is temporarily empty while all assigned chasers are filtering up from deep pack,
    // immediately promote the foremost chaser to slot 0 (slot 0 still uses outside-filtering until clear at the nose)
    // so the chase starts without losing 10+ seconds waiting for a nose arrival.
    if (cc.pacelineRiderIds.length === 0 && cc.filteringRiderIds.length > 0) {
      const sortedFiltering = [...cc.filteringRiderIds]
        .map((id) => ridersById.get(id)!)
        .filter(Boolean)
        .sort((a, b) => b.distance - a.distance);
      if (sortedFiltering[0]) {
        const promoted = sortedFiltering[0];
        cc.filteringRiderIds = cc.filteringRiderIds.filter((id) => id !== promoted.id);
        cc.pacelineRiderIds.push(promoted.id);
      }
    }

    // 9. Step Active Front Puller Rotation & Peel-Off Triggers
    if (cc.pacelineRiderIds.length > 0) {
      // If current slot 0 fell > 8m behind another ready paceline member who is already on the peloton nose,
      // promote the nose rider cleanly without wasting a peel-off
      let frontRider = ridersById.get(cc.pacelineRiderIds[0]);
      if (
        frontRider &&
        cc.pacelineRiderIds.length >= 2 &&
        frontRider.distance < pelotonNoseDist - 8.0
      ) {
        const noseIdx = cc.pacelineRiderIds.findIndex((id, idx) => {
          if (idx === 0) return false;
          const cand = ridersById.get(id);
          if (!cand) return false;
          const minW = nextPhase === 'PANIC' ? getPanicPeelWPrimeRatio(cand) + 0.03 : 0.42;
          return cand.distance >= pelotonNoseDist - 3.0 && getRiderWPrimeRatio(cand) >= minW;
        });
        if (noseIdx > 0) {
          const [readyId] = cc.pacelineRiderIds.splice(noseIdx, 1);
          cc.pacelineRiderIds.unshift(readyId);
          frontRider = ridersById.get(readyId);
          if (frontRider) {
            frontRider.chasePullElapsedSec = 0;
            frontRider.chasePullTargetSec = computeTargetPullDurationSec(
              frontRider,
              nextPhase,
              cc.pacelineRiderIds.length
            );
          }
        }
      }

      if (frontRider) {
        if (!frontRider.chasePullTargetSec || phaseChanged) {
          frontRider.chasePullTargetSec = computeTargetPullDurationSec(
            frontRider,
            nextPhase,
            cc.pacelineRiderIds.length
          );
        }
        const isAtNose = frontRider.distance >= pelotonNoseDist - 2.2;
        if (isAtNose) {
          frontRider.chasePullElapsedSec = (frontRider.chasePullElapsedSec ?? 0) + dt;
        }

        const frontWRatio = getRiderWPrimeRatio(frontRider);
        const pullElapsed = frontRider.chasePullElapsedSec ?? 0;
        const pullTarget = frontRider.chasePullTargetSec ?? 45;
        const hasReplacementInLine =
          cc.pacelineRiderIds.length >= 2 || cc.filteringRiderIds.length >= 1;

        let shouldEndPull = false;
        let markPanicSpent = false;

        if (nextPhase === 'PANIC') {
          const panicFloor = getPanicPeelWPrimeRatio(frontRider);
          const speedSaggingBadly =
            pullElapsed >= 8.0 &&
            hasReplacementInLine &&
            frontRider.speed < pelotonSpeedMps - 0.85;
          if (frontWRatio <= panicFloor || frontRider.isBonked) {
            shouldEndPull = true;
            markPanicSpent = true;
          } else if (speedSaggingBadly) {
            shouldEndPull = true;
            markPanicSpent = frontWRatio <= panicFloor + 0.08;
          }
        } else if (nextPhase === 'STRUCTURED_REEL_IN') {
          // Pull for 30-90s OR until W' drops to 40%
          if (
            hasReplacementInLine &&
            (pullElapsed >= pullTarget || frontWRatio <= CHASE_PHASE2_W_PRIME_ROTATE_RATIO)
          ) {
            // Only rotate off if at least one replacement has higher W' or timer elapsed
            const bestOtherW = cc.pacelineRiderIds
              .slice(1)
              .reduce((best, id) => {
                const o = ridersById.get(id);
                return o ? Math.max(best, getRiderWPrimeRatio(o)) : best;
              }, 0);
            if (bestOtherW >= frontWRatio - 0.04 || frontWRatio <= CHASE_PHASE2_W_PRIME_ROTATE_RATIO) {
              shouldEndPull = true;
            } else {
              frontRider.chasePullElapsedSec = 0;
            }
          }
        } else if (nextPhase === 'LEASH') {
          if (
            cc.pacelineRiderIds.length >= 2 &&
            (pullElapsed >= pullTarget || frontWRatio <= 0.45)
          ) {
            shouldEndPull = true;
          }
        }

        if (shouldEndPull) {
          cc.pacelineRiderIds.shift();
          const peelSide = chooseChasePeelSide(frontRider, cc.laneNormX, crosswindSkew);
          frontRider.chaseStatus = 'PEELING_OFF';
          frontRider.chaseSlotIndex = null;
          frontRider.chasePeelSide = peelSide;
          frontRider.chasePeelTimer = markPanicSpent ? 3.2 : 2.6;
          frontRider.chasePullElapsedSec = 0;
          frontRider.chasePanicSpent = markPanicSpent || Boolean(frontRider.chasePanicSpent);
          if (frontRider.chasePanicSpent && !cc.panicSpentRiderIds.includes(frontRider.id)) {
            cc.panicSpentRiderIds.push(frontRider.id);
          }
          frontRider.pacelinePhase = 'rotating-off';
          frontRider.pacelineRotationState = 'SWINGING_OFF';
          frontRider.rotateOffSide = peelSide;
          frontRider.pacelineLaneTargetM = peelSide < 0 ? -2.25 : 2.25;
          cc.peelingRiderIds.push(frontRider.id);

          // Select freshest replacement in paceline (preferring a different team for smooth multi-team relay)
          if (cc.pacelineRiderIds.length >= 2) {
            let bestIdx = 0;
            let bestNextScore = -Infinity;
            for (let idx = 0; idx < cc.pacelineRiderIds.length; idx++) {
              const cand = ridersById.get(cc.pacelineRiderIds[idx]);
              if (!cand) continue;
              const candW = getRiderWPrimeRatio(cand);
              const diffTeamBonus = cand.team !== frontRider.team ? 0.12 : 0;
              const proxBonus = Math.max(-0.25, -Math.max(0, pelotonNoseDist - cand.distance) * 0.03);
              const s = candW + diffTeamBonus + proxBonus;
              if (s > bestNextScore) {
                bestNextScore = s;
                bestIdx = idx;
              }
            }
            if (bestIdx > 0) {
              const [chosenId] = cc.pacelineRiderIds.splice(bestIdx, 1);
              cc.pacelineRiderIds.unshift(chosenId);
            }
          }

          if (cc.pacelineRiderIds.length > 0) {
            const nextFront = ridersById.get(cc.pacelineRiderIds[0]);
            if (nextFront) {
              nextFront.chasePullElapsedSec = 0;
              nextFront.chasePullTargetSec = computeTargetPullDurationSec(
                nextFront,
                nextPhase,
                cc.pacelineRiderIds.length
              );
            }
          }
        }
      }
    }

    // 10. Keep trailing paceline slots (1..N-1) ordered front-to-back by physical distance so
    //     aheadRider is never physically behind a follower, then assign slot indices & lane targets.
    if (cc.pacelineRiderIds.length >= 3) {
      const slot0Id = cc.pacelineRiderIds[0];
      const trailingSorted = cc.pacelineRiderIds.slice(1).sort((aId, bId) => {
        const ra = ridersById.get(aId);
        const rb = ridersById.get(bId);
        return (rb?.distance ?? 0) - (ra?.distance ?? 0);
      });
      cc.pacelineRiderIds = [slot0Id, ...trailingSorted];
    }

    for (let slotIdx = 0; slotIdx < cc.pacelineRiderIds.length; slotIdx++) {
      const r = ridersById.get(cc.pacelineRiderIds[slotIdx]);
      if (!r) continue;
      r.chaseSlotIndex = slotIdx;
      r.chaseLaneNormX = cc.laneNormX;
      r.chasePeelSide = 0;

      if (slotIdx === 0) {
        // If slot 0 still has passive non-coalition riders blocking ahead within ~2m before reaching nose,
        // use outside-filtering lane target until clear at the nose
        const lookaheadCurv = sampleCurv ? sampleCurv(r.distance) : 0;
        const noseFilter =
          r.distance < pelotonNoseDist - 0.8
            ? evaluateOutsideFilterSteering(
                r,
                pelotonNoseDist,
                cc.laneNormX,
                groupRiders,
                lookaheadCurv,
                activeChaseIgnoreSet
              )
            : null;
        r.chaseStatus = 'PACELINE_PULLING';
        r.chaseFilterSide = noseFilter && noseFilter.mode === 'filter-outside' ? noseFilter.filterSide : 0;
        r.followTargetId = null;
        r.pacelinePhase = 'pulling';
        r.pacelineRotationState = 'WORKING_LINE';
        r.pacelineLaneTargetM =
          (noseFilter && noseFilter.mode === 'filter-outside'
            ? noseFilter.desiredNormX
            : cc.laneNormX) * 2.75;
      } else {
        const aheadId = cc.pacelineRiderIds[slotIdx - 1];
        const aheadRider = ridersById.get(aheadId);
        const targetSlotZ = aheadRider
          ? aheadRider.distance - CHASE_PACELINE_SPACING_M
          : pelotonNoseDist - slotIdx * CHASE_PACELINE_SPACING_M;
        const lookaheadCurv = sampleCurv ? sampleCurv(r.distance) : 0;
        const slotFilter =
          r.distance < targetSlotZ - 1.6
            ? evaluateOutsideFilterSteering(
                r,
                targetSlotZ,
                cc.laneNormX,
                groupRiders,
                lookaheadCurv,
                activeChaseIgnoreSet
              )
            : null;
        r.chaseStatus = 'PACELINE_DRAFTING';
        r.chaseFilterSide = slotFilter && slotFilter.mode === 'filter-outside' ? slotFilter.filterSide : 0;
        r.followTargetId = aheadId;
        r.pacelinePhase = 'following';
        r.pacelineRotationState = 'WORKING_LINE';
        r.pacelineLaneTargetM =
          (slotFilter && slotFilter.mode === 'filter-outside'
            ? slotFilter.desiredNormX
            : cc.laneNormX) * 2.75;
      }
    }
  }
}

/**
 * Converts `targetChaseSpeed` into required wattage for the front chaser,
 * clamped by the active phase's CP/W' ceiling:
 * - Phase 1 (LEASH): Match breakaway speed if gap <= 2-3 min leash; pull at 95-100% CP if gap exceeds leash.
 * - Phase 2 (STRUCTURED_REEL_IN): Pull above threshold (up to 105-112% CP) to hold targetChaseSpeed.
 * - Phase 3 (PANIC): Uncap pulls to 115-125% CP to hold targetChaseSpeed.
 */
export function computeFrontChaserTargetWatts(params: {
  rider: RiderState;
  coalition: ChaseCoalitionState;
  pelotonGroup: PelotonGroup;
  groupRiders: RiderState[];
}): { targetWatts: number; ceilingRatio: number; targetSpeedMps: number } {
  const { rider, coalition, pelotonGroup, groupRiders } = params;
  const cp = Math.max(180, rider.criticalPower || 320);
  const wR = getRiderWPrimeRatio(rider);
  const gradient = rider.currentGradient || 0;
  const isSteepDescent = gradient < -0.025;
  const sector = getSectorAtDistance(rider.distance);
  const crr = sector ? getCrrForRoadType(sector.roadType) : CRR_DEFAULT;
  const totalMassKg = (rider.weightKg || 72) + (rider.bikeWeightKg || 8);
  const cdaBase = rider.cdaBase || 0.31;
  const draftReduction = rider.draftBenefit || 0;

  const pacing = coalition.pacing;
  const leashLimitSec = getLeashLimitSecondsForTerrain();

  let desiredSpeedMps = pacing.targetChaseSpeedMps;
  let ceilingRatio = CHASE_PHASE2_MAX_CP;
  let floorRatio = 0;

  if (coalition.phase === 'LEASH') {
    const exceedsLeash = pacing.gapSeconds > leashLimitSec;
    if (!exceedsLeash) {
      // Gap under 2-3 minute leash: let a freshly launched early breakaway (< 45s) establish a gap calmly,
      // then match breakaway speed without burning W' above threshold.
      if (pacing.gapSeconds < 45 && pacing.distanceToFinishM > CHASE_LEASH_DISTANCE_M) {
        desiredSpeedMps = Math.max(
          8.0,
          Math.min(pacing.breakawaySpeedMps - 0.35, (pelotonGroup.avgSpeed || 10) * 0.99)
        );
        ceilingRatio = 0.88;
      } else {
        desiredSpeedMps = Math.max(pacing.breakawaySpeedMps, (pelotonGroup.avgSpeed || 10) * 0.96);
        ceilingRatio = 0.96;
      }
      floorRatio = 0;
    } else {
      // Gap exceeds leash limit: pull at 95-100% CP
      desiredSpeedMps = Math.max(pacing.targetChaseSpeedMps, pacing.breakawaySpeedMps + 0.35);
      ceilingRatio = CHASE_PHASE1_EXCEEDED_MAX_CP; // 100% CP
      floorRatio = isSteepDescent ? 0 : CHASE_PHASE1_EXCEEDED_MIN_CP; // 95% CP
    }
  } else if (coalition.phase === 'STRUCTURED_REEL_IN') {
    // Phase 2: 105-112% CP ceiling scaled smoothly across [40%..85%] W'
    const freshness = Math.max(
      0,
      Math.min(1, (wR - CHASE_PHASE2_W_PRIME_ROTATE_RATIO) / 0.45)
    );
    ceilingRatio =
      CHASE_PHASE2_MIN_CP + (CHASE_PHASE2_MAX_CP - CHASE_PHASE2_MIN_CP) * freshness;
    floorRatio = 0;
  } else {
    // Phase 3 — PANIC: All-in sacrificial pulls uncapped to 115-125% CP
    const panicPeel = getPanicPeelWPrimeRatio(rider);
    const freshness = Math.max(0, Math.min(1, (wR - panicPeel) / 0.55));
    ceilingRatio =
      CHASE_PHASE3_MIN_CP + (CHASE_PHASE3_MAX_CP - CHASE_PHASE3_MIN_CP) * freshness;
    floorRatio = isSteepDescent ? 0 : CHASE_PHASE3_MIN_CP;
  }

  // Cohesion safety guard ONLY against physically splitting > 6.5m solo off the front of the pack:
  // keeps slot 0 towing the peloton/paceline draft rather than unintentionally riding away solo
  let nearestFollowerSpeed = pelotonGroup.avgSpeed || rider.speed;
  let minGapToFollower = Infinity;
  for (let i = 0; i < groupRiders.length; i++) {
    const o = groupRiders[i];
    if (
      o.id === rider.id ||
      o.hasFinished ||
      o.isBonked ||
      o.chaseStatus === 'PEELING_OFF' ||
      o.pacelinePhase === 'rotating-off'
    ) {
      continue;
    }
    if (o.distance <= rider.distance + 0.25) {
      const g = Math.max(0, rider.distance - o.distance);
      if (g < minGapToFollower) {
        minGapToFollower = g;
        nearestFollowerSpeed = o.speed;
      }
    }
  }
  if (Number.isFinite(minGapToFollower) && minGapToFollower > 6.5) {
    desiredSpeedMps = Math.min(desiredSpeedMps, nearestFollowerSpeed + 0.35);
    floorRatio = 0;
  }

  const requiredWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: rider.speed || pelotonGroup.avgSpeed || 10,
    targetSpeedMps: desiredSpeedMps,
    totalMassKg,
    gradient,
    cdaBase,
    draftReduction,
    posture: 'drops',
    crr,
    accelTimeConstantSec: coalition.phase === 'PANIC' ? 1.25 : 1.75,
    maxAccelMps2: coalition.phase === 'PANIC' ? 1.35 : 1.05,
  });

  const ceilingWatts = Math.round(cp * ceilingRatio);
  const floorWatts = isSteepDescent ? 0 : Math.round(cp * floorRatio);
  const targetWatts = Math.max(floorWatts, Math.min(ceilingWatts, requiredWatts));

  return {
    targetWatts,
    ceilingRatio,
    targetSpeedMps: desiredSpeedMps,
  };
}

/**
 * Evaluates AI power, posture, and role for any rider managed by an active ChaseCoalition.
 */
export function evaluateChaseCoalitionAiDirective(
  rider: RiderState,
  myGroup: PelotonGroup | undefined,
  groups: PelotonGroup[],
  allRiders: RiderState[]
): ChaseCoalitionAiDirective | null {
  if (
    !myGroup ||
    !myGroup.chaseCoalition ||
    !myGroup.chaseCoalition.active ||
    !rider.chaseStatus ||
    rider.chaseStatus === 'IDLE' ||
    rider.chaseStatus === 'SPENT'
  ) {
    return null;
  }

  const cc = myGroup.chaseCoalition;
  const cp = Math.max(180, rider.criticalPower || 320);
  const gradient = rider.currentGradient || 0;
  const isSteepDescent = gradient < -0.025;
  const sector = getSectorAtDistance(rider.distance);
  const crr = sector ? getCrrForRoadType(sector.roadType) : CRR_DEFAULT;
  const totalMassKg = (rider.weightKg || 72) + (rider.bikeWeightKg || 8);
  const cdaBase = rider.cdaBase || 0.31;
  const memberSet = new Set(myGroup.riderIds);
  const groupRiders = allRiders.filter((r) => !r.hasFinished && memberSet.has(r.id));
  const pelotonNoseDist = groupRiders.reduce((m, r) => Math.max(m, r.distance), myGroup.leadDistance);
  const pelotonSpeedMps = Math.max(1, myGroup.avgSpeed || rider.speed || 10);

  // 1. PEELING_OFF: swing laterally away from paceline and drop power briefly to slot behind paceline / pack
  if (rider.chaseStatus === 'PEELING_OFF') {
    const dropTargetSpeed = Math.max(4.5, pelotonSpeedMps - 1.15);
    const peelWattsRaw = calculateRequiredPowerForSpeed({
      currentSpeedMps: rider.speed || pelotonSpeedMps,
      targetSpeedMps: dropTargetSpeed,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction: rider.draftBenefit || 0,
      posture: 'hoods',
      crr,
      accelTimeConstantSec: 1.5,
      maxAccelMps2: 0.4,
    });
    const maxPeelWatts = Math.round(cp * 0.55);
    const minPeelWatts = isSteepDescent ? 0 : Math.round(cp * 0.35);
    return {
      targetPower: Math.max(minPeelWatts, Math.min(maxPeelWatts, peelWattsRaw)),
      posture: 'hoods',
      role: 'draft',
      followTargetId: null,
      statusText: '↩️ Peeling off chase paceline',
    };
  }

  // 2. FILTERING: moving up via outside road edge from deep in the peloton to join the front paceline
  if (rider.chaseStatus === 'FILTERING') {
    const frontPuller =
      cc.pacelineRiderIds.length > 0
        ? groupRiders.find((r) => r.id === cc.pacelineRiderIds[0])
        : undefined;
    const refFrontSpeed = Math.max(pelotonSpeedMps, frontPuller?.speed || 0);
    const distBehindNose = Math.max(0, pelotonNoseDist - rider.distance);
    const overtakeDelta =
      cc.phase === 'PANIC'
        ? distBehindNose > 10 ? 1.75 : 1.35
        : cc.phase === 'STRUCTURED_REEL_IN'
        ? distBehindNose > 10 ? 1.45 : 1.10
        : 0.85;
    const filterTargetSpeed = refFrontSpeed + overtakeDelta;
    const filterWattsRaw = calculateRequiredPowerForSpeed({
      currentSpeedMps: rider.speed || pelotonSpeedMps,
      targetSpeedMps: filterTargetSpeed,
      totalMassKg,
      gradient,
      cdaBase,
      draftReduction: rider.draftBenefit || 0,
      posture: 'drops',
      crr,
      accelTimeConstantSec: 2.0,
      maxAccelMps2: 1.0,
    });
    const maxFilterMult =
      cc.phase === 'PANIC' ? 1.25 : cc.phase === 'STRUCTURED_REEL_IN' ? 1.15 : 1.02;
    const minFilterMult = isSteepDescent ? 0 : cc.phase === 'LEASH' ? 0.92 : 1.02;
    const filterWatts = Math.max(
      Math.round(cp * minFilterMult),
      Math.min(Math.round(cp * maxFilterMult), filterWattsRaw)
    );
    return {
      targetPower: filterWatts,
      posture: 'drops',
      role: 'pull',
      followTargetId: null,
      statusText: '💨 Outside-filtering to front chase paceline',
    };
  }

  // 3. PACELINE_PULLING (slot 0 — active front chaser)
  if (rider.chaseStatus === 'PACELINE_PULLING' || rider.chaseSlotIndex === 0) {
    // If slot 0 still needs to clear the final meter past a passive rider to take the clean nose
    if (rider.distance < pelotonNoseDist - 1.5 && rider.chaseFilterSide !== 0) {
      const clearNoseWatts = calculateRequiredPowerForSpeed({
        currentSpeedMps: rider.speed || pelotonSpeedMps,
        targetSpeedMps: Math.max(cc.pacing.targetChaseSpeedMps, pelotonSpeedMps + 1.1),
        totalMassKg,
        gradient,
        cdaBase,
        draftReduction: rider.draftBenefit || 0,
        posture: 'drops',
        crr,
        accelTimeConstantSec: 1.8,
        maxAccelMps2: 1.0,
      });
      const cap =
        cc.phase === 'PANIC'
          ? Math.round(cp * CHASE_PHASE3_MAX_CP)
          : cc.phase === 'STRUCTURED_REEL_IN'
          ? Math.round(cp * CHASE_PHASE2_MAX_CP)
          : Math.round(cp * CHASE_PHASE1_EXCEEDED_MAX_CP);
      return {
        targetPower: Math.min(cap, clearNoseWatts),
        posture: 'drops',
        role: 'pull',
        followTargetId: null,
        statusText: '💨 Taking front of chase paceline',
      };
    }

    const frontPull = computeFrontChaserTargetWatts({
      rider,
      coalition: cc,
      pelotonGroup: myGroup,
      groupRiders,
    });
    const pullPosture: AeroPosture =
      gradient < -0.045 && rider.speed > 15.0 ? 'super-tuck' : 'drops';
    return {
      targetPower: frontPull.targetWatts,
      posture: pullPosture,
      role: 'pull',
      followTargetId: null,
      statusText: `🚴 Chase Coalition (${cc.phase})`,
    };
  }

  // 4. PACELINE_DRAFTING (slots 1..N-1 — rotating paceline followers sitting in 60-70% CP draft to recover W')
  const slotIdx = Math.max(1, rider.chaseSlotIndex ?? 1);
  const aheadId = cc.pacelineRiderIds[slotIdx - 1] ?? cc.pacelineRiderIds[0];
  const aheadRider = aheadId ? groupRiders.find((r) => r.id === aheadId) : undefined;

  if (!aheadRider) {
    const steadyDraftWatts = Math.round(cp * 0.65);
    return {
      targetPower: isSteepDescent ? 0 : steadyDraftWatts,
      posture: 'hoods',
      role: 'draft',
      followTargetId: null,
      statusText: 'Drafting in chase paceline',
    };
  }

  const centerGapM = aheadRider.distance - rider.distance;
  const gapErrorM = centerGapM - CHASE_PACELINE_SPACING_M;
  const wR = getRiderWPrimeRatio(rider);

  // Target speed tracks wheel ahead smoothly so paceline stays locked together while recovering W' in 60-70% CP draft.
  // Never slam on 0W brakes if a wheel ahead momentarily slips behind (floor at pelotonSpeed - 0.55 m/s).
  const refSpeed = Math.max(aheadRider.speed, pelotonSpeedMps * 0.96);
  const desiredFollowSpeed =
    centerGapM < -1.0
      ? Math.max(pelotonSpeedMps - 0.45, refSpeed - 0.35)
      : gapErrorM > 2.0
      ? refSpeed + Math.min(1.25, gapErrorM * 0.34)
      : gapErrorM > 0.35
      ? refSpeed + gapErrorM * 0.25
      : gapErrorM < -0.45
      ? Math.max(pelotonSpeedMps - 0.55, refSpeed + Math.max(-0.55, gapErrorM * 0.35))
      : refSpeed;

  // Ensure realistic aerodynamic draft benefit when tucked directly behind paceline wheel ahead
  const effectiveDraft =
    centerGapM >= 1.2 && centerGapM <= 4.5
      ? Math.max(rider.draftBenefit || 0, 0.46)
      : rider.draftBenefit || 0;

  const followPosture: AeroPosture =
    gradient < -0.045 && rider.speed > 15.0
      ? 'super-tuck'
      : cc.phase === 'LEASH' && ! (gapErrorM > 1.0)
      ? 'hoods'
      : 'drops';

  const rawFollowWatts = calculateRequiredPowerForSpeed({
    currentSpeedMps: rider.speed || aheadRider.speed,
    targetSpeedMps: desiredFollowSpeed,
    totalMassKg,
    gradient,
    cdaBase,
    draftReduction: effectiveDraft,
    posture: followPosture,
    crr,
    accelTimeConstantSec: centerGapM > 3.0 ? 1.6 : 2.2,
    maxAccelMps2: 0.9,
  });

  // When tucked on wheel (gapError <= 1.0m), cap below CP (sitting in ~60-70% CP draft on flat, <= 95% CP on climbs)
  // so W' genuinely recharges before rotating back to slot 0! If closing a gap (> 1.0m), allow latching surge.
  const isClosingGap = gapErrorM > 1.0;
  const maxFollowRatio = isClosingGap
    ? cc.phase === 'PANIC'
      ? 1.22
      : wR < 0.45
      ? 1.04
      : 1.12
    : gradient > 0.03
    ? 0.95
    : 0.88;
  const followWatts = Math.max(0, Math.min(Math.round(cp * maxFollowRatio), rawFollowWatts));

  return {
    targetPower: followWatts,
    posture: followPosture,
    role: 'draft',
    followTargetId: aheadRider.id,
    statusText: `Drafting #${aheadRider.bib ?? ''} in chase paceline (recovering W')`,
  };
}
