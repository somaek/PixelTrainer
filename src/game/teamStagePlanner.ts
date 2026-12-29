/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { classifyCourseArchetype } from './courseArchetype.ts';
import { isUnderdogTeamForRace, type TeamTier } from './teamTiers.ts';
import type { UciRaceCategory } from './uciCategories.ts';
import type {
  CompetitionTarget,
  CourseArchetype,
  CourseRoute,
  StageJob,
  StageRaceJerseyType,
  StageRaceTeamRole,
  TeamStageGoal,
  TourDivision,
} from './types.ts';

export interface PlannerRiderInput {
  id: string;
  name?: string;
  criticalPower?: number;
  weightKg?: number;
  wPrimeJoules?: number;
  maxSprintPower?: number;
  cda?: number;
  cdaBase?: number;
  phenotype?: string;
  rating?: number;
  gcRank?: number;
  komRank?: number;
  sprintRank?: number;
  activeJersey?: StageRaceJerseyType;
  fatigue?: number;
  stamina?: number;
  teamRole?: StageRaceTeamRole;
  teamTarget?: CompetitionTarget;
}

export interface TeamStagePlanParams {
  squad: PlannerRiderInput[];
  route?: CourseRoute | null;
  archetype?: CourseArchetype;
  division?: TourDivision;
  isStageRace?: boolean;
  gcCaptainId?: string | null;
  lockedPlayerId?: string | null;
  lockedPlayerRole?: StageRaceTeamRole | null;
  maxLeaders?: 1 | 2 | 3;
  forcedSprintLeaderId?: string | null;
  /** Optional override for whether the route allows a bunch/reduced sprint finish. */
  allowsSprintFinish?: boolean;
  /** Optional UCI race classification for tactical realism (e.g. WT vs ProSeries vs Class 1). */
  uciCategory?: UciRaceCategory;
  /** Optional team division tier (1 = WorldTeam, 2 = ProTeam, 3 = Continental). */
  teamTier?: TeamTier;
  /**
   * Optional peloton-wide prediction flag: true if at least one rider on this squad is
   * projected to finish in the Top 10 on today's course, false if none are predicted Top 10.
   * When false (and not defending Top-10 GC), the team strongly favors breakaway hunting.
   */
  hasPredictedTop10Contender?: boolean;
}

export interface TeamStagePlan {
  archetype: CourseArchetype;
  allowsSprintFinish: boolean;
  teamStageGoal: TeamStageGoal;
  orderedRiderIds: string[];
  leaderCount: 1 | 2 | 3;
  stageLeaderId: string;
  secondaryLeaderId?: string;
  thirdLeaderId?: string;
  leaderTarget: CompetitionTarget;
  secondaryLeaderTarget: CompetitionTarget;
  thirdLeaderTarget?: CompetitionTarget;
  protectedSprinterId?: string;
  leadOutOrderIds: string[];
  gcCaptainId?: string;
  roles: Record<string, StageRaceTeamRole>;
  targets: Record<string, CompetitionTarget | undefined>;
  jobs: Record<string, StageJob>;
  scores: Record<string, number>;
}

const ARCHETYPE_WEIGHTS: Record<
  CourseArchetype,
  { sprint: number; flat: number; punch: number; climb: number; overall: number }
> = {
  'pure-sprint': { sprint: 0.58, flat: 0.22, punch: 0.08, climb: 0.02, overall: 0.10 },
  'reduced-sprint': { sprint: 0.42, flat: 0.20, punch: 0.20, climb: 0.06, overall: 0.12 },
  cobbles: { sprint: 0.22, flat: 0.26, punch: 0.30, climb: 0.06, overall: 0.16 },
  'punchy-classic': { sprint: 0.14, flat: 0.07, punch: 0.36, climb: 0.28, overall: 0.15 },
  'medium-mountain': { sprint: 0.03, flat: 0.10, punch: 0.24, climb: 0.48, overall: 0.15 },
  'high-mountain-gc': { sprint: 0.00, flat: 0.08, punch: 0.12, climb: 0.62, overall: 0.18 },
};

function resolveRiderWPrime(rider: PlannerRiderInput, division: TourDivision): number {
  if (typeof rider.wPrimeJoules === 'number' && Number.isFinite(rider.wPrimeJoules) && rider.wPrimeJoules > 0) {
    return rider.wPrimeJoules;
  }
  const weight = Math.max(40, rider.weightKg ?? (division === 'womens' ? 58 : 70));
  const pheno = String(rider.phenotype ?? '').toLowerCase();
  const basePerKg =
    pheno === 'sprinter' ? 375 :
    pheno === 'puncheur' ? 355 :
    pheno === 'climber' ? 315 :
    pheno === 'time trialist' || pheno === 'rouleur' ? 320 :
    330;
  return weight * (division === 'womens' ? basePerKg * 0.86 : basePerKg);
}

function resolveRiderSprintPower(rider: PlannerRiderInput, division: TourDivision): number {
  if (typeof rider.maxSprintPower === 'number' && Number.isFinite(rider.maxSprintPower) && rider.maxSprintPower > 0) {
    return rider.maxSprintPower;
  }
  const cp = Math.max(150, rider.criticalPower ?? (division === 'womens' ? 280 : 380));
  const pheno = String(rider.phenotype ?? '').toLowerCase();
  const mult =
    pheno === 'sprinter' ? 3.7 :
    pheno === 'puncheur' ? 3.35 :
    pheno === 'climber' ? 2.85 :
    3.05;
  return Math.round(cp * mult);
}

function resolveRiderCda(rider: PlannerRiderInput, division: TourDivision): number {
  const raw = rider.cdaBase ?? rider.cda;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0.15) return raw;
  const weight = Math.max(40, rider.weightKg ?? (division === 'womens' ? 58 : 70));
  return division === 'womens'
    ? Math.max(0.245, Math.min(0.305, 0.238 + (weight - 48) * 0.0022))
    : Math.max(0.250, Math.min(0.320, 0.248 + (weight - 56) * 0.0022));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function computeRiderSubScores(rider: PlannerRiderInput, division: TourDivision) {
  const isWomen = division === 'womens';
  const weight = Math.max(40, rider.weightKg ?? (isWomen ? 58 : 70));
  const cp = Math.max(150, rider.criticalPower ?? (isWomen ? 280 : 380));
  const wPrime = resolveRiderWPrime(rider, division);
  const sprintAbs = resolveRiderSprintPower(rider, division);
  const cda = resolveRiderCda(rider, division);
  const rating = typeof rider.rating === 'number' && Number.isFinite(rider.rating) ? rider.rating : (isWomen ? 72 : 76);

  const wKg = cp / weight;
  const wPrimeKg = wPrime / weight;
  const sprintWkg = sprintAbs / weight;
  const flatSpeed = cp / cda;

  const climb = isWomen
    ? ((wKg - 4.2) / 1.8) * 100
    : ((wKg - 5.0) / 1.8) * 100;
  const punch = isWomen
    ? ((wPrimeKg - 220) / 140) * 100
    : ((wPrimeKg - 260) / 140) * 100;
  const sprint = isWomen
    ? ((sprintAbs - 760) / 440) * 65 + ((sprintWkg - 12.0) / 7.0) * 35
    : ((sprintAbs - 1050) / 550) * 65 + ((sprintWkg - 14.0) / 8.0) * 35;
  const flat = isWomen
    ? ((cp - 230) / 115) * 65 + ((flatSpeed - 1000) / 380) * 35
    : ((cp - 320) / 140) * 65 + ((flatSpeed - 1250) / 450) * 35;
  const overall = isWomen
    ? ((rating - 60) / 32) * 100
    : ((rating - 65) / 30) * 100;

  return {
    climb: clamp(climb, -25, 130),
    punch: clamp(punch, -25, 130),
    sprint: clamp(sprint, -25, 130),
    flat: clamp(flat, -25, 130),
    overall: clamp(overall, -25, 130),
    sprintAbs,
    sprintWkg,
    wKg,
    flatSpeed,
  };
}

/**
 * Computes a route-archetype-specific leadership score for a rider.
 * Works identically for ProRiderDefinition and RiderState inputs across Men's and Women's divisions.
 */
export function computeStageLeadershipScore(
  rider: PlannerRiderInput,
  archetype: CourseArchetype,
  division: TourDivision = 'mens'
): number {
  const s = computeRiderSubScores(rider, division);
  const w = ARCHETYPE_WEIGHTS[archetype];
  const raw =
    w.sprint * s.sprint +
    w.flat * s.flat +
    w.punch * s.punch +
    w.climb * s.climb +
    w.overall * s.overall;

  // Mild phenotype alignment nudge so pure specialists break near-ties cleanly
  const pheno = String(rider.phenotype ?? '').toLowerCase();
  let bonus = 0;
  if (archetype === 'pure-sprint' && pheno === 'sprinter') bonus = 4.5;
  else if (archetype === 'reduced-sprint' && (pheno === 'sprinter' || pheno === 'puncheur')) bonus = 2.0;
  else if (archetype === 'cobbles' && (pheno === 'puncheur' || pheno === 'rouleur' || pheno === 'time trialist')) bonus = 4.0;
  else if (archetype === 'punchy-classic' && pheno === 'puncheur') bonus = 3.0;
  else if ((archetype === 'medium-mountain' || archetype === 'high-mountain-gc') && (pheno === 'climber' || pheno === 'all-rounder')) bonus = 2.0;

  // Light fatigue tie-breaker if present (max ~6 pts penalty when deeply fatigued)
  const fatigue = typeof rider.fatigue === 'number' && Number.isFinite(rider.fatigue) ? clamp(rider.fatigue, 0, 100) : 0;
  const fatiguePenalty = fatigue > 35 ? (fatigue - 35) * 0.09 : 0;

  return Number((raw + bonus - fatiguePenalty).toFixed(2));
}

/**
 * Returns true if the rider has the top-end sprint capability to warrant
 * building a sprint-stage plan and lead-out train around them.
 */
export function isViableStageSprinter(
  rider: PlannerRiderInput,
  division: TourDivision = 'mens',
  archetype: CourseArchetype = 'pure-sprint'
): boolean {
  const isWomen = division === 'womens';
  const s = computeRiderSubScores(rider, division);
  const pheno = String(rider.phenotype ?? '').toLowerCase();

  if (archetype === 'high-mountain-gc' || archetype === 'medium-mountain' || archetype === 'punchy-classic') {
    return false;
  }

  const hardMin = isWomen ? 980 : 1400;
  const specialistMin = isWomen ? 920 : 1320;
  if (s.sprintAbs >= hardMin) return true;
  if (pheno === 'sprinter' && s.sprintAbs >= specialistMin) return true;
  if (archetype === 'pure-sprint' && s.sprintAbs >= (isWomen ? 950 : 1360) && s.sprintWkg >= (isWomen ? 15.2 : 18.0)) {
    return true;
  }
  return false;
}

function inferPrimaryTargetForArchetype(
  rider: PlannerRiderInput,
  archetype: CourseArchetype,
  isStageRace: boolean,
  isProtectedSprinter: boolean
): CompetitionTarget {
  if (isProtectedSprinter) return 'sprint';
  const pheno = String(rider.phenotype ?? '').toLowerCase();
  if (archetype === 'pure-sprint' || archetype === 'reduced-sprint') {
    if (pheno === 'sprinter') return 'sprint';
    return isStageRace ? 'gc' : 'sprint';
  }
  if (archetype === 'cobbles') {
    return pheno === 'sprinter' ? 'sprint' : 'gc';
  }
  if (archetype === 'punchy-classic') {
    return 'gc';
  }
  // Never assign stage-race 'kom' target in single-day races; climbers ride for the win.
  if (isStageRace && pheno === 'climber' && rider.teamRole !== 'leader') return 'kom';
  return 'gc';
}

function getLeadOutSupportScore(rider: PlannerRiderInput, division: TourDivision): number {
  const s = computeRiderSubScores(rider, division);
  return s.flat * 0.50 + s.sprint * 0.35 + s.punch * 0.10 + s.overall * 0.05;
}

export function getBreakawayAptitudeScore(rider: PlannerRiderInput, division: TourDivision): number {
  const s = computeRiderSubScores(rider, division);
  return s.flat * 0.40 + s.punch * 0.35 + s.climb * 0.15 + s.overall * 0.10;
}

/**
 * Pure, deterministic per-race / per-stage team tactical planner.
 * Decides the team's stage goal, archetype-appropriate stage leader(s),
 * Tour GC captain protection (at most 1 non-sprinter minder on sprint stages),
 * sprint train anchor + lead-out order, and legal StageJob for every rider.
 */
export function resolveTeamStagePlan(params: TeamStagePlanParams): TeamStagePlan {
  const {
    squad,
    route,
    division = 'mens',
    isStageRace = false,
    lockedPlayerId = null,
    lockedPlayerRole = null,
    forcedSprintLeaderId = null,
  } = params;

  const classification = classifyCourseArchetype(route);
  const archetype: CourseArchetype = params.archetype ?? classification.archetype;
  const allowsSprintFinish =
    typeof params.allowsSprintFinish === 'boolean'
      ? params.allowsSprintFinish
      : archetype === 'pure-sprint' || archetype === 'reduced-sprint'
        ? true
        : archetype === 'high-mountain-gc'
          ? false
          : classification.allowsSprintFinish;

  const scores: Record<string, number> = {};
  for (const r of squad) {
    scores[r.id] = computeStageLeadershipScore(r, archetype, division);
  }

  if (squad.length === 0) {
    return {
      archetype,
      allowsSprintFinish,
      teamStageGoal: 'classics-win',
      orderedRiderIds: [],
      leaderCount: 1,
      stageLeaderId: '',
      leaderTarget: 'gc',
      secondaryLeaderTarget: 'gc',
      leadOutOrderIds: [],
      roles: {},
      targets: {},
      jobs: {},
      scores,
    };
  }

  const byId = new Map<string, PlannerRiderInput>();
  for (const r of squad) byId.set(r.id, r);

  const rankedAll = [...squad].sort((a, b) => scores[b.id] - scores[a.id]);
  const playerIsLockedDomestique = Boolean(lockedPlayerId && lockedPlayerRole === 'domestique');
  const playerIsLockedLeader = Boolean(lockedPlayerId && lockedPlayerRole === 'leader');
  const eligibleForLeadership = playerIsLockedDomestique
    ? rankedAll.filter((r) => r.id !== lockedPlayerId)
    : rankedAll;
  const leaderCandidates = eligibleForLeadership.length > 0 ? eligibleForLeadership : rankedAll;

  // Identify GC captain for multi-stage tours (explicit param, else yellow/gcRank===1, else best high-mountain-gc rider)
  let gcCaptain: PlannerRiderInput | undefined;
  if (isStageRace) {
    if (params.gcCaptainId && byId.has(params.gcCaptainId)) {
      gcCaptain = byId.get(params.gcCaptainId);
    } else {
      gcCaptain =
        squad.find((r) => r.activeJersey === 'gc') ||
        squad.find((r) => r.gcRank === 1) ||
        [...squad].sort(
          (a, b) =>
            computeStageLeadershipScore(b, 'high-mountain-gc', division) -
            computeStageLeadershipScore(a, 'high-mountain-gc', division)
        )[0];
    }
  }

  // Viable sprinter search (respecting locked-domestique constraint unless user explicitly forced)
  const sprintCandidates = leaderCandidates.filter((r) =>
    isViableStageSprinter(r, division, archetype)
  );
  const forcedSprinter =
    forcedSprintLeaderId && byId.has(forcedSprintLeaderId) && (!playerIsLockedDomestique || forcedSprintLeaderId !== lockedPlayerId)
      ? byId.get(forcedSprintLeaderId)
      : undefined;
  const bestSprinter =
    forcedSprinter ||
    sprintCandidates.sort(
      (a, b) =>
        computeStageLeadershipScore(b, 'pure-sprint', division) -
        computeStageLeadershipScore(a, 'pure-sprint', division)
    )[0];

  // Determine team stage goal
  let teamStageGoal: TeamStageGoal;
  let protectedSprinterId: string | undefined;
  const bestSquadRating = squad.reduce(
    (maxR, r) => Math.max(maxR, typeof r.rating === 'number' && Number.isFinite(r.rating) ? r.rating : 72),
    0
  );
  const hasTopGcContender = Boolean(
    isStageRace &&
      gcCaptain &&
      (gcCaptain.activeJersey === 'gc' ||
        (typeof gcCaptain.gcRank === 'number' && gcCaptain.gcRank <= 10))
  );
  const isUnderdog =
    !hasTopGcContender &&
    isUnderdogTeamForRace(params.teamTier, params.uciCategory, bestSquadRating);
  const lacksTop10Contender =
    params.hasPredictedTop10Contender === false && !hasTopGcContender;
  const prefersBreakaway = isUnderdog || lacksTop10Contender;

  if (archetype === 'pure-sprint' || archetype === 'reduced-sprint') {
    if (bestSprinter && !isUnderdog) {
      teamStageGoal = 'sprint-stage';
      protectedSprinterId = bestSprinter.id;
    } else if (bestSprinter && params.hasPredictedTop10Contender === true) {
      teamStageGoal = 'sprint-stage';
      protectedSprinterId = bestSprinter.id;
    } else if (isStageRace && gcCaptain && !prefersBreakaway) {
      teamStageGoal = 'protect-gc';
    } else {
      teamStageGoal = 'stage-hunt-breakaway';
    }
  } else if (archetype === 'cobbles') {
    teamStageGoal = prefersBreakaway ? 'stage-hunt-breakaway' : 'classics-win';
    if (!prefersBreakaway && allowsSprintFinish && bestSprinter && bestSprinter.id === leaderCandidates[0]?.id) {
      protectedSprinterId = bestSprinter.id;
    }
  } else if (archetype === 'punchy-classic') {
    teamStageGoal = prefersBreakaway ? 'stage-hunt-breakaway' : 'classics-win';
  } else {
    if (!isStageRace) {
      // Mountain single-day classics (e.g. Il Lombardia) ride to win the classic, or hunt early moves if underdog / outside Top 10
      teamStageGoal = prefersBreakaway ? 'stage-hunt-breakaway' : 'classics-win';
    } else {
      teamStageGoal = prefersBreakaway ? 'stage-hunt-breakaway' : 'gc-mountain-assault';
    }
  }

  // Determine stage leader (L1)
  let stageLeader: PlannerRiderInput;
  if (playerIsLockedLeader && lockedPlayerId && byId.has(lockedPlayerId)) {
    stageLeader = byId.get(lockedPlayerId)!;
    // If player is locked leader on a sprint stage and isn't a viable sprinter, keep them as L1
    // and keep bestSprinter as protectedSprinterId so the team still has a sprint anchor if present.
    if (teamStageGoal === 'sprint-stage' && isViableStageSprinter(stageLeader, division, archetype)) {
      protectedSprinterId = stageLeader.id;
    }
  } else if (teamStageGoal === 'sprint-stage' && bestSprinter) {
    stageLeader = bestSprinter;
  } else if (teamStageGoal === 'protect-gc' && gcCaptain && (!playerIsLockedDomestique || gcCaptain.id !== lockedPlayerId)) {
    stageLeader = gcCaptain;
  } else if (teamStageGoal === 'gc-mountain-assault' && isStageRace && gcCaptain && (!playerIsLockedDomestique || gcCaptain.id !== lockedPlayerId)) {
    // Allow a slightly better climber to stay L1 on mountain days only if GC captain is far behind
    const bestClimber = leaderCandidates[0];
    if (
      gcCaptain.activeJersey === 'gc' ||
      (gcCaptain.gcRank !== undefined && gcCaptain.gcRank <= 5) ||
      scores[bestClimber.id] - scores[gcCaptain.id] < 10
    ) {
      stageLeader = gcCaptain;
    } else {
      stageLeader = bestClimber;
    }
  } else {
    stageLeader = leaderCandidates[0];
  }

  // Determine max allowed leaders (default scales naturally with squad size, capped by params.maxLeaders)
  const defaultMaxLeaders: 1 | 2 | 3 =
    teamStageGoal === 'sprint-stage'
      ? (isStageRace && gcCaptain && gcCaptain.id !== stageLeader.id ? 2 : 1)
      : squad.length >= 6
        ? 3
        : squad.length >= 4
          ? 2
          : 1;
  const maxLeaders: 1 | 2 | 3 = params.maxLeaders
    ? (Math.min(params.maxLeaders, Math.max(1, leaderCandidates.length)) as 1 | 2 | 3)
    : (Math.min(defaultMaxLeaders, Math.max(1, leaderCandidates.length)) as 1 | 2 | 3);

  let secondaryLeader: PlannerRiderInput | undefined;
  let thirdLeader: PlannerRiderInput | undefined;

  const remainingAfterL1 = leaderCandidates.filter((r) => r.id !== stageLeader.id);

  // Honor locked secondary/third player role when possible
  if (lockedPlayerId && lockedPlayerRole === 'secondary-leader' && lockedPlayerId !== stageLeader.id && byId.has(lockedPlayerId)) {
    secondaryLeader = byId.get(lockedPlayerId);
  } else if (isStageRace && gcCaptain && gcCaptain.id !== stageLeader.id && (!playerIsLockedDomestique || gcCaptain.id !== lockedPlayerId)) {
    // Protect Tour GC Captain as secondary-leader on sprint / classics / breakaway days
    if (teamStageGoal === 'sprint-stage' || maxLeaders >= 2) {
      secondaryLeader = gcCaptain;
    }
  } else if (maxLeaders >= 2 && teamStageGoal !== 'sprint-stage' && remainingAfterL1.length > 0) {
    // Promote a legitimate co-leader if within reasonable score margin of L1
    const runnerUp = remainingAfterL1[0];
    if (scores[stageLeader.id] - scores[runnerUp.id] <= 18) {
      secondaryLeader = runnerUp;
    }
  } else if (maxLeaders >= 2 && teamStageGoal === 'sprint-stage' && remainingAfterL1.length > 0 && isStageRace && gcCaptain && gcCaptain.id !== stageLeader.id && (!playerIsLockedDomestique || gcCaptain.id !== lockedPlayerId)) {
    secondaryLeader = gcCaptain;
  }

  // If maxLeaders allows 3 and we didn't get a locked third leader yet
  const remainingAfterL2 = remainingAfterL1.filter((r) => r.id !== secondaryLeader?.id);
  if (lockedPlayerId && lockedPlayerRole === 'third-leader' && lockedPlayerId !== stageLeader.id && lockedPlayerId !== secondaryLeader?.id && byId.has(lockedPlayerId)) {
    thirdLeader = byId.get(lockedPlayerId);
  } else if (maxLeaders >= 3 && teamStageGoal !== 'sprint-stage' && remainingAfterL2.length > 0) {
    const candidate3 = remainingAfterL2[0];
    if (scores[stageLeader.id] - scores[candidate3.id] <= 24) {
      thirdLeader = candidate3;
    }
  }

  // Build final role assignments and targets
  const roles: Record<string, StageRaceTeamRole> = {};
  const targets: Record<string, CompetitionTarget | undefined> = {};
  const jobs: Record<string, StageJob> = {};

  const leaderTarget = inferPrimaryTargetForArchetype(
    stageLeader,
    archetype,
    isStageRace,
    protectedSprinterId === stageLeader.id
  );
  roles[stageLeader.id] = 'leader';
  targets[stageLeader.id] = leaderTarget;

  let secondaryLeaderTarget: CompetitionTarget = 'gc';
  if (secondaryLeader) {
    secondaryLeaderTarget =
      isStageRace && gcCaptain && secondaryLeader.id === gcCaptain.id
        ? 'gc'
        : inferPrimaryTargetForArchetype(
            secondaryLeader,
            archetype,
            isStageRace,
            protectedSprinterId === secondaryLeader.id
          );
    roles[secondaryLeader.id] = 'secondary-leader';
    targets[secondaryLeader.id] = secondaryLeaderTarget;
  }

  let thirdLeaderTarget: CompetitionTarget | undefined;
  if (thirdLeader) {
    thirdLeaderTarget = inferPrimaryTargetForArchetype(
      thirdLeader,
      archetype,
      isStageRace,
      protectedSprinterId === thirdLeader.id
    );
    roles[thirdLeader.id] = 'third-leader';
    targets[thirdLeader.id] = thirdLeaderTarget;
  }

  const doms = squad.filter(
    (r) =>
      r.id !== stageLeader.id &&
      r.id !== secondaryLeader?.id &&
      r.id !== thirdLeader?.id
  );
  for (const d of doms) {
    roles[d.id] = 'domestique';
    targets[d.id] = undefined;
  }

  // Compute lead-out order on sprint stages / flat finishes with a protected sprinter
  const leadOutOrderIds: string[] = [];
  if (protectedSprinterId) {
    const eligibleLeadOut = doms
      .filter((d) => d.id !== gcCaptain?.id)
      .sort((a, b) => getLeadOutSupportScore(b, division) - getLeadOutSupportScore(a, division));
    for (const r of eligibleLeadOut) {
      leadOutOrderIds.push(r.id);
    }
  }

  // Assign legal StageJob to every rider (strictly separating one-day vs multi-stage jobs)
  // Leaders
  if (!isStageRace) {
    jobs[stageLeader.id] = teamStageGoal === 'stage-hunt-breakaway' ? 'breakaway' : 'win-stage';
    if (secondaryLeader) {
      jobs[secondaryLeader.id] =
        teamStageGoal === 'stage-hunt-breakaway' ? 'breakaway' : 'win-stage';
    }
    if (thirdLeader) {
      jobs[thirdLeader.id] =
        teamStageGoal === 'stage-hunt-breakaway' ? 'breakaway' : 'win-stage';
    }
  } else {
    if (teamStageGoal === 'sprint-stage') {
      jobs[stageLeader.id] =
        protectedSprinterId === stageLeader.id
          ? (stageLeader.activeJersey === 'sprint' ? 'protect-sprint' : 'win-stage')
          : 'protect-gc';
    } else if (teamStageGoal === 'protect-gc') {
      jobs[stageLeader.id] = 'protect-gc';
    } else if (teamStageGoal === 'stage-hunt-breakaway') {
      jobs[stageLeader.id] =
        leaderTarget === 'kom' && (archetype === 'medium-mountain' || archetype === 'high-mountain-gc')
          ? 'earn-kom-points'
          : 'breakaway';
    } else if (teamStageGoal === 'gc-mountain-assault') {
      jobs[stageLeader.id] =
        leaderTarget === 'kom'
          ? (stageLeader.activeJersey === 'kom' ? 'protect-kom' : 'earn-kom-points')
          : (stageLeader.activeJersey === 'gc' ? 'protect-gc' : 'gain-gc');
    } else {
      jobs[stageLeader.id] = 'win-stage';
    }

    if (secondaryLeader) {
      if (gcCaptain && secondaryLeader.id === gcCaptain.id && teamStageGoal === 'sprint-stage') {
        jobs[secondaryLeader.id] = 'protect-gc';
      } else if (protectedSprinterId === secondaryLeader.id) {
        jobs[secondaryLeader.id] = 'earn-sprint-points';
      } else if (secondaryLeaderTarget === 'kom') {
        jobs[secondaryLeader.id] = 'earn-kom-points';
      } else if (secondaryLeaderTarget === 'sprint') {
        jobs[secondaryLeader.id] = 'earn-sprint-points';
      } else if (teamStageGoal === 'stage-hunt-breakaway') {
        jobs[secondaryLeader.id] = 'breakaway';
      } else {
        jobs[secondaryLeader.id] = 'protect-gc';
      }
    }

    if (thirdLeader) {
      if (thirdLeaderTarget === 'kom') jobs[thirdLeader.id] = 'earn-kom-points';
      else if (thirdLeaderTarget === 'sprint') jobs[thirdLeader.id] = 'earn-sprint-points';
      else if (teamStageGoal === 'stage-hunt-breakaway') jobs[thirdLeader.id] = 'breakaway';
      else jobs[thirdLeader.id] = 'gain-gc';
    }
  }

  // Domestiques
  if (teamStageGoal === 'sprint-stage' && protectedSprinterId) {
    // At most 1 non-sprinter GC minder when defending a GC captain in a >= 5-rider squad
    let gcMinderId: string | undefined;
    if (isStageRace && secondaryLeader && gcCaptain && secondaryLeader.id === gcCaptain.id && doms.length >= 3) {
      // Pick the weakest lead-out rider (typically a climber/all-rounder) to shield the GC captain
      gcMinderId = leadOutOrderIds[leadOutOrderIds.length - 1];
    }

    const maxLeadOutRiders = doms.length >= 4 ? 3 : Math.min(2, doms.length);
    const leadOutPickSet = new Set(
      leadOutOrderIds.filter((id) => id !== gcMinderId).slice(0, maxLeadOutRiders)
    );
    // If this sprint team has no predicted Top-10 finisher, let 1 punchy domestique (not the #1 lead-out) attack into the breakaway
    let sprintBreakawayDomId: string | undefined;
    if (lacksTop10Contender && doms.length >= 2 && !playerIsLockedDomestique) {
      const primaryLeadOutId = leadOutOrderIds.find((id) => id !== gcMinderId);
      const breakPool = doms
        .filter((d) => d.id !== gcMinderId && d.id !== primaryLeadOutId)
        .sort(
          (a, b) => getBreakawayAptitudeScore(b, division) - getBreakawayAptitudeScore(a, division)
        );
      sprintBreakawayDomId = breakPool[0]?.id;
    }
    for (const d of doms) {
      if (d.id === gcMinderId) {
        jobs[d.id] = 'protect-secondary';
      } else if (d.id === sprintBreakawayDomId) {
        jobs[d.id] = 'breakaway';
      } else if (leadOutPickSet.has(d.id)) {
        jobs[d.id] = 'lead-out';
      } else {
        jobs[d.id] = 'protect-leader';
      }
    }
  } else if (teamStageGoal === 'stage-hunt-breakaway') {
    // Send punchiest attackers in the breakaway; keep 1 protector if we have a GC leader
    const sortedBreak = [...doms].sort(
      (a, b) => getBreakawayAptitudeScore(b, division) - getBreakawayAptitudeScore(a, division)
    );
    for (let i = 0; i < sortedBreak.length; i++) {
      jobs[sortedBreak[i].id] = i < Math.min(2, sortedBreak.length) ? 'breakaway' : 'protect-leader';
    }
  } else {
    // Classics, protect-gc, or mountain GC assault
    const domSorted = [...doms].sort(
      (a, b) => getBreakawayAptitudeScore(b, division) - getBreakawayAptitudeScore(a, division)
    );
    // Optional single satellite/breakaway rider on big mountain days or deep squads (pick highest breakaway aptitude)
    const breakawayCandidate =
      (teamStageGoal === 'gc-mountain-assault' || teamStageGoal === 'classics-win') && doms.length >= 4
        ? domSorted[0]
        : undefined;
    let secProtected = false;
    let thirdProtected = false;
    for (const d of doms) {
      if (breakawayCandidate && d.id === breakawayCandidate.id && !playerIsLockedDomestique) {
        jobs[d.id] = 'breakaway';
      } else if (secondaryLeader && !secProtected && doms.length >= 3) {
        jobs[d.id] = 'protect-secondary';
        secProtected = true;
      } else if (thirdLeader && !thirdProtected && doms.length >= 5) {
        jobs[d.id] = 'protect-third';
        thirdProtected = true;
      } else {
        jobs[d.id] = 'protect-leader';
      }
    }
  }

  const orderedRiderIds: string[] = [stageLeader.id];
  if (secondaryLeader) orderedRiderIds.push(secondaryLeader.id);
  if (thirdLeader) orderedRiderIds.push(thirdLeader.id);
  for (const d of doms) orderedRiderIds.push(d.id);

  const leaderCount: 1 | 2 | 3 = thirdLeader ? 3 : secondaryLeader ? 2 : 1;

  return {
    archetype,
    allowsSprintFinish,
    teamStageGoal,
    orderedRiderIds,
    leaderCount,
    stageLeaderId: stageLeader.id,
    secondaryLeaderId: secondaryLeader?.id,
    thirdLeaderId: thirdLeader?.id,
    leaderTarget,
    secondaryLeaderTarget,
    thirdLeaderTarget,
    protectedSprinterId,
    leadOutOrderIds: leadOutOrderIds.filter((id) => jobs[id] === 'lead-out'),
    gcCaptainId: gcCaptain?.id,
    roles,
    targets,
    jobs,
    scores,
  };
}
