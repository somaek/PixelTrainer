/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  CompetitionTarget,
  CourseBanner,
  CourseRoute,
  DomestiqueStageJob,
  LeaderStageJob,
  RiderState,
  RiderTourStats,
  StageJob,
  StageRaceTeamRole,
  StageTacticalProfile,
} from './types.ts';
import {
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  resolveRouteBanners,
} from './stageRace.ts';
import { isLeaderTeamRole } from './roster.ts';
import { classifyCourseArchetype } from './courseArchetype.ts';
import {
  computeStageLeadershipScore,
  getBreakawayAptitudeScore,
  resolveTeamStagePlan,
} from './teamStagePlanner.ts';
import { classifyTeamTiersFromRatings, isUnderdogTeamForRace, type TeamTier } from './teamTiers.ts';
import { resolveUciRaceCategory, type UciRaceCategory } from './uciCategories.ts';
import type { TourDivision } from './types.ts';

export interface StageJobAssignmentOptions {
  isStageRace?: boolean;
  uciCategory?: UciRaceCategory;
  teamTiers?: Record<string, TeamTier>;
}

export interface StageJobOption<T extends StageJob = StageJob> {
  id: T;
  label: string;
  shortTag: string;
  description: string;
}

export const LEADER_STAGE_JOB_OPTIONS: StageJobOption<LeaderStageJob>[] = [
  {
    id: 'win-stage',
    label: 'Win Stage',
    shortTag: 'WIN',
    description: 'Conserve early, cover decisive late selections, and sprint/attack for the stage win.',
  },
  {
    id: 'protect-gc',
    label: 'Protect GC Position',
    shortTag: 'DEF GC',
    description: 'Closely mark direct GC rivals within a few standings places and conserve on flat sectors.',
  },
  {
    id: 'gain-gc',
    label: 'Gain GC Time',
    shortTag: 'GC ATK',
    description: 'Save W\' until the biggest climb of the day, then launch a decisive climb attack.',
  },
  {
    id: 'earn-sprint-points',
    label: 'Earn Sprint Points',
    shortTag: 'SPR PTS',
    description: 'Hold position in the lead group until the final sprint banner and contest every sprint.',
  },
  {
    id: 'protect-sprint',
    label: 'Protect Sprint Lead',
    shortTag: 'DEF SPR',
    description: 'Mark top Sprint rivals within a few places, contest banners, and stay with the front group.',
  },
  {
    id: 'earn-kom-points',
    label: 'Earn KOM Points',
    shortTag: 'KOM PTS',
    description: 'Stay in the lead group until the final KOM crest and kick over every mountain banner.',
  },
  {
    id: 'protect-kom',
    label: 'Protect KOM Lead',
    shortTag: 'DEF KOM',
    description: 'Mark top KOM rivals within a few standings places and defend mountain crests.',
  },
  {
    id: 'breakaway',
    label: 'Go in the Breakaway',
    shortTag: 'BREAK',
    description: 'Attack into early/mid breakaways to target Sprint/KOM banners up the road (high-GC leaders still draw marking).',
  },
];

export const ONE_DAY_LEADER_JOB_OPTIONS: StageJobOption<LeaderStageJob>[] = [
  {
    id: 'win-stage',
    label: 'Win Race',
    shortTag: 'WIN',
    description: 'Conserve early, cover decisive late selections, and sprint or attack for the race victory.',
  },
  {
    id: 'breakaway',
    label: 'Early Breakaway',
    shortTag: 'BREAK',
    description: 'Attack into early or mid-race breakaways to anticipate the favorites and force rivals to chase.',
  },
];

/**
 * Returns legal Leader jobs for the active race format.
 * - Single-day races (Classics, Monuments, Worlds): only race-win & early breakaway jobs (no GC/KOM/Sprint classification jobs).
 * - Multi-stage races: full classification jobs; Sprint/KOM targets also unlock 'Go in the Breakaway'.
 */
export function getAvailableLeaderStageJobs(
  teamTarget?: CompetitionTarget,
  isStageRace: boolean = true
): StageJobOption<LeaderStageJob>[] {
  if (!isStageRace) {
    return ONE_DAY_LEADER_JOB_OPTIONS;
  }
  if (teamTarget === 'sprint' || teamTarget === 'kom') {
    return LEADER_STAGE_JOB_OPTIONS;
  }
  return LEADER_STAGE_JOB_OPTIONS.filter((opt) => opt.id !== 'breakaway');
}

export const DOMESTIQUE_STAGE_JOB_OPTIONS: StageJobOption<DomestiqueStageJob>[] = [
  {
    id: 'protect-leader',
    label: 'Protect Primary Leader',
    shortTag: 'PROT L1',
    description: 'Shadow L1 in the same group; drop behind front riders if split ahead; pull when ordered to Pace or Lead Out.',
  },
  {
    id: 'protect-secondary',
    label: 'Protect Secondary Leader',
    shortTag: 'PROT L2',
    description: 'Shadow L2 in the same group; drop behind front riders if split ahead; pull when ordered to Pace or Lead Out.',
  },
  {
    id: 'protect-third',
    label: 'Protect Leader 3',
    shortTag: 'PROT L3',
    description: 'Shadow L3 in the same group; drop behind front riders if split ahead; pull when ordered to Pace or Lead Out.',
  },
  {
    id: 'lead-out',
    label: 'Lead-Out Specialist',
    shortTag: 'LEAD-OUT',
    description: 'Dedicated final-5km sprint train pilot fish. Forms in your virtual lane, filters around traffic, ramps anaerobic pace, and peels off cleanly.',
  },
  {
    id: 'breakaway',
    label: 'Go in the Breakaway',
    shortTag: 'BREAK',
    description: 'Seek early/mid-stage breakaway moves after rollout and cooperate in small escape groups.',
  },
  {
    id: 'mark-gc',
    label: 'Mark GC Contenders',
    shortTag: 'MRK GC',
    description: 'Follow attacks and breakaways from top GC contenders without pulling on the front.',
  },
  {
    id: 'mark-kom',
    label: 'Mark KOM Contenders',
    shortTag: 'MRK KOM',
    description: 'Follow moves launched by dangerous KOM rivals and climbers without helping pace.',
  },
  {
    id: 'go-for-win',
    label: 'Go for the Win',
    shortTag: 'WIN',
    description: 'Ride opportunistically, conserve for late stage attacks, and sprint for the victory.',
  },
];

/**
 * Returns the Domestique job options matching the active leader slots (L1, optional L2, optional L3)
 * and race format (omits Mark GC / Mark KOM in single-day races).
 */
export function getAvailableDomestiqueStageJobs(
  squadRiders: Array<{ teamRole?: StageRaceTeamRole }>,
  isStageRace: boolean = true
): StageJobOption<DomestiqueStageJob>[] {
  const hasSecondary = squadRiders.some((r) => r.teamRole === 'secondary-leader');
  const hasThird = squadRiders.some((r) => r.teamRole === 'third-leader');
  return DOMESTIQUE_STAGE_JOB_OPTIONS.filter((opt) => {
    if (opt.id === 'protect-secondary' && !hasSecondary) return false;
    if (opt.id === 'protect-third' && !hasThird) return false;
    if (!isStageRace && (opt.id === 'mark-gc' || opt.id === 'mark-kom')) return false;
    return true;
  }).map((opt) => {
    if (!isStageRace && opt.id === 'breakaway') {
      return {
        ...opt,
        label: 'Early Breakaway',
        description: 'Seek early or mid-race breakaway moves after rollout and cooperate in small escape groups.',
      };
    }
    if (!isStageRace && opt.id === 'go-for-win') {
      return {
        ...opt,
        label: 'Free Role / Go for Win',
        description: 'Ride opportunistically, conserve for decisive late attacks, and sprint for the race victory.',
      };
    }
    return opt;
  });
}

const ALL_STAGE_JOB_MAP = new Map<StageJob, StageJobOption>(
  [...LEADER_STAGE_JOB_OPTIONS, ...DOMESTIQUE_STAGE_JOB_OPTIONS].map((o) => [o.id, o])
);

const ONE_DAY_JOB_MAP = new Map<StageJob, StageJobOption>(
  [
    ...ONE_DAY_LEADER_JOB_OPTIONS,
    ...DOMESTIQUE_STAGE_JOB_OPTIONS.filter((o) => o.id !== 'mark-gc' && o.id !== 'mark-kom').map((o) =>
      o.id === 'breakaway'
        ? {
            ...o,
            label: 'Early Breakaway',
            description: 'Seek early or mid-race breakaway moves after rollout and cooperate in small escape groups.',
          }
        : o.id === 'go-for-win'
          ? {
              ...o,
              label: 'Free Role / Go for Win',
              description: 'Ride opportunistically, conserve for decisive late attacks, and sprint for the race victory.',
            }
          : o
    ),
  ].map((o) => [o.id, o])
);

export function getStageJobLabel(job?: StageJob, isStageRace: boolean = true): string {
  if (!job) return '';
  if (!isStageRace) {
    return ONE_DAY_JOB_MAP.get(job)?.label || ALL_STAGE_JOB_MAP.get(job)?.label || '';
  }
  return ALL_STAGE_JOB_MAP.get(job)?.label || '';
}

export function getStageJobShortTag(job?: StageJob, isStageRace: boolean = true): string {
  if (!job) return '';
  if (!isStageRace) {
    return ONE_DAY_JOB_MAP.get(job)?.shortTag || ALL_STAGE_JOB_MAP.get(job)?.shortTag || '';
  }
  return ALL_STAGE_JOB_MAP.get(job)?.shortTag || '';
}

export function getStageJobDescription(job?: StageJob, isStageRace: boolean = true): string {
  if (!job) return '';
  if (!isStageRace) {
    return ONE_DAY_JOB_MAP.get(job)?.description || ALL_STAGE_JOB_MAP.get(job)?.description || '';
  }
  return ALL_STAGE_JOB_MAP.get(job)?.description || '';
}

export function isStageRaceOnlyJob(job?: StageJob): boolean {
  return (
    job === 'protect-gc' ||
    job === 'gain-gc' ||
    job === 'earn-sprint-points' ||
    job === 'protect-sprint' ||
    job === 'earn-kom-points' ||
    job === 'protect-kom' ||
    job === 'mark-gc' ||
    job === 'mark-kom'
  );
}

const CLIMB_CAT_WEIGHT: Record<string, number> = {
  hc: 480,
  cat1: 340,
  cat2: 200,
  cat3: 90,
  cat4: 35,
};

const STAGE_PROFILE_CACHE = new WeakMap<CourseRoute, Map<string, StageTacticalProfile>>();

function getStageProfileCacheKey(route: CourseRoute, banners: CourseBanner[]): string {
  const firstBanner = banners[0];
  const lastBanner = banners[banners.length - 1];
  return `${route.totalDistanceKm}:${route.totalAscentMeters ?? 0}:${route.sectors.length}:${banners.length}:${firstBanner?.id ?? ''}:${firstBanner?.distanceKm ?? 0}:${lastBanner?.id ?? ''}:${lastBanner?.distanceKm ?? 0}`;
}

/**
 * Inspects route climbs and banners to determine the biggest climb of the day,
 * final KOM/Sprint banner locations, and stage character (mountain vs sprint).
 */
export function analyzeStageProfile(
  route: CourseRoute,
  bannersOverride?: CourseBanner[]
): StageTacticalProfile {
  const banners = bannersOverride ?? resolveRouteBanners(route);
  let routeMap = STAGE_PROFILE_CACHE.get(route);
  const cacheKey = getStageProfileCacheKey(route, banners);
  if (routeMap) {
    const cached = routeMap.get(cacheKey);
    if (cached) return cached;
  }

  const komBanners = banners
    .filter((b) => b.type === 'kom')
    .sort((a, b) => a.distanceKm - b.distanceKm);
  const sprintBanners = banners
    .filter((b) => b.type === 'sprint')
    .sort((a, b) => a.distanceKm - b.distanceKm);

  const totalKm = Math.max(1, route.totalDistanceKm || 1);
  let biggestClimbSectorId: string | null = null;
  let biggestClimbName: string | null = null;
  let biggestClimbStartKm = 0;
  let biggestClimbEndKm = 0;
  let bestScore = -1;
  let hasMajorClimb = false;

  for (const s of route.sectors) {
    const lengthKm = Math.max(0, s.endKm - s.startKm);
    const vertGain = Math.max(0, lengthKm * 1000 * s.avgGradient);
    const catWeight = s.category ? (CLIMB_CAT_WEIGHT[s.category] || 0) : 0;
    const isUphillCandidate = catWeight > 0 || (s.avgGradient >= 0.025 && lengthKm >= 0.8);
    if (!isUphillCandidate) continue;

    if (s.category === 'hc' || s.category === 'cat1' || s.category === 'cat2' || vertGain >= 300) {
      hasMajorClimb = true;
    }

    // Prefer largest elevation gain & category, breaking ties slightly toward later decisive climbs
    const latenessTiebreak = (s.endKm / totalKm) * 35;
    const score = vertGain + catWeight + latenessTiebreak;
    if (score > bestScore) {
      bestScore = score;
      biggestClimbSectorId = s.id;
      biggestClimbName = s.name;
      biggestClimbStartKm = s.startKm;
      biggestClimbEndKm = s.endKm;
    }
  }

  const arch = classifyCourseArchetype(route);
  const isMountainStage =
    arch.archetype === 'high-mountain-gc' ||
    arch.archetype === 'medium-mountain' ||
    hasMajorClimb ||
    (route.totalAscentMeters ?? 0) >= 1150;
  const isSprintStage = !isMountainStage && arch.allowsSprintFinish;

  const profile: StageTacticalProfile = {
    biggestClimbSectorId,
    biggestClimbName,
    biggestClimbStartKm,
    biggestClimbEndKm,
    lastKomKm: komBanners.length > 0 ? komBanners[komBanners.length - 1].distanceKm : null,
    lastSprintKm:
      sprintBanners.length > 0 ? sprintBanners[sprintBanners.length - 1].distanceKm : null,
    komCount: komBanners.length,
    sprintCount: sprintBanners.length,
    isMountainStage,
    isSprintStage,
    archetype: arch.archetype,
    allowsSprintFinish: arch.allowsSprintFinish,
  };

  if (!routeMap) {
    routeMap = new Map();
    STAGE_PROFILE_CACHE.set(route, routeMap);
  }
  routeMap.set(cacheKey, profile);
  return profile;
}

export interface ClassificationRankMaps {
  gcRankMap: Map<string, number>;
  komRankMap: Map<string, number>;
  sprintRankMap: Map<string, number>;
  hasTourHistory: boolean;
}

/**
 * Computes 1-based GC, KOM, and Sprint standing ranks for every rider in the peloton.
 * Uses official cumulative Tour standings after Stage 1+, and capability-ordered baseline rankings on Stage 1 / Single Races.
 */
export function computeClassificationRankMaps(
  riders: RiderState[],
  riderStats?: Record<string, RiderTourStats>
): ClassificationRankMaps {
  const statsList = riderStats ? Object.values(riderStats) : [];
  const hasTourHistory = statsList.some((s) => s.stageRanks.length > 0);

  const gcRankMap = new Map<string, number>();
  const komRankMap = new Map<string, number>();
  const sprintRankMap = new Map<string, number>();

  if (hasTourHistory && statsList.length > 0) {
    getSortedGcStandings(statsList).forEach((s, idx) => gcRankMap.set(s.riderId, idx + 1));
    getSortedKomStandings(statsList).forEach((s, idx) => komRankMap.set(s.riderId, idx + 1));
    getSortedSprintStandings(statsList).forEach((s, idx) => sprintRankMap.set(s.riderId, idx + 1));
  }

  // Fallback / single-race seeded ranking by role + phenotype + rating
  if (!hasTourHistory || gcRankMap.size === 0) {
    const scoreGc = (r: RiderState) => {
      const p = (r.phenotype || '').toLowerCase();
      let bonus = 0;
      if (p.includes('all-rounder') || p.includes('gc') || p.includes('climber') || p.includes('time trialist')) bonus += 4;
      if (r.teamTarget === 'gc') bonus += 3;
      if (r.teamRole === 'leader') bonus += 2;
      return (r.rating ?? 35) + bonus;
    };
    const scoreKom = (r: RiderState) => {
      const p = (r.phenotype || '').toLowerCase();
      let bonus = 0;
      if (p.includes('climber')) bonus += 6;
      if (p.includes('all-rounder') || p.includes('gc') || p.includes('puncheur')) bonus += 3;
      if (r.teamTarget === 'kom') bonus += 5;
      return (r.rating ?? 35) + bonus;
    };
    const scoreSprint = (r: RiderState) => {
      const p = (r.phenotype || '').toLowerCase();
      let bonus = 0;
      if (p.includes('sprinter')) bonus += 8;
      if (p.includes('puncheur') || p.includes('rouleur') || p.includes('lead-out') || p.includes('track') || p.includes('classics')) bonus += 3;
      if (r.teamTarget === 'sprint') bonus += 5;
      return (r.rating ?? 35) + r.maxSprintPower / 200 + bonus;
    };

    [...riders].sort((a, b) => scoreGc(b) - scoreGc(a)).forEach((r, idx) => gcRankMap.set(r.id, idx + 1));
    [...riders].sort((a, b) => scoreKom(b) - scoreKom(a)).forEach((r, idx) => komRankMap.set(r.id, idx + 1));
    [...riders].sort((a, b) => scoreSprint(b) - scoreSprint(a)).forEach((r, idx) => sprintRankMap.set(r.id, idx + 1));
  }

  return { gcRankMap, komRankMap, sprintRankMap, hasTourHistory };
}

function isSprinterStyle(r: RiderState): boolean {
  const p = (r.phenotype || '').toLowerCase();
  return r.archetype === 'sprinter' || p.includes('sprinter') || p.includes('lead-out');
}

/**
 * Recommends a smart StageJob for a single rider based on role, target, stage profile, standings, and race format.
 */
export function recommendStageJobForRider(
  rider: RiderState,
  squadRiders: RiderState[],
  profile: StageTacticalProfile,
  rankMaps?: ClassificationRankMaps,
  variantSeed: number = 0,
  isStageRace: boolean = true
): StageJob {
  const gcRank = rankMaps?.gcRankMap.get(rider.id) ?? 99;
  const komRank = rankMaps?.komRankMap.get(rider.id) ?? 99;
  const sprintRank = rankMaps?.sprintRankMap.get(rider.id) ?? 99;
  const hasTour = isStageRace && (rankMaps?.hasTourHistory ?? false);

  if (isLeaderTeamRole(rider.teamRole)) {
    if (!isStageRace) {
      return 'win-stage';
    }
    const target = rider.teamTarget || 'gc';

    if (target === 'sprint') {
      if (hasTour && sprintRank <= 2) return 'protect-sprint';
      if (profile.sprintCount > 0 || profile.isSprintStage) return 'earn-sprint-points';
      return 'win-stage';
    }

    if (target === 'kom') {
      if (hasTour && komRank <= 2) return 'protect-kom';
      if (profile.komCount > 0) return 'earn-kom-points';
      return 'win-stage';
    }

    // GC Target
    if (hasTour) {
      if (gcRank === 1) return 'protect-gc';
      if (gcRank <= 3 && !profile.isMountainStage) return 'protect-gc';
      if (gcRank <= 6 && profile.biggestClimbSectorId) {
        return variantSeed % 3 === 1 && gcRank <= 3 ? 'protect-gc' : 'gain-gc';
      }
      return profile.isSprintStage ? 'protect-gc' : 'win-stage';
    }

    // Stage 1 GC leader
    if (profile.isMountainStage || (profile.biggestClimbSectorId && !profile.isSprintStage)) {
      return variantSeed % 4 === 2 ? 'protect-gc' : 'gain-gc';
    }
    if (isSprinterStyle(rider)) return 'win-stage';
    return rider.teamRole === 'leader' && variantSeed % 3 === 1 ? 'protect-gc' : 'win-stage';
  }

  // Domestiques: sorted deterministically so each slot gets balanced complementary support jobs
  const doms = squadRiders
    .filter((m) => m.teamRole === 'domestique' || !isLeaderTeamRole(m.teamRole))
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || a.bib - b.bib);
  const domIdx = Math.max(0, doms.findIndex((m) => m.id === rider.id));
  const secondary = squadRiders.find((m) => m.teamRole === 'secondary-leader');
  const thirdLeader = squadRiders.find((m) => m.teamRole === 'third-leader');

  if (domIdx === 0) {
    return 'protect-leader';
  }

  if (!isStageRace) {
    if (domIdx === 1) {
      return secondary ? 'protect-secondary' : 'protect-leader';
    }
    if (domIdx === 2) {
      if (thirdLeader && variantSeed % 3 === 0) return 'protect-third';
      const oneDayCycle: DomestiqueStageJob[] = ['breakaway', 'protect-leader', 'go-for-win'];
      return oneDayCycle[variantSeed % oneDayCycle.length];
    }
    const extraOneDay: DomestiqueStageJob[] = ['protect-leader', 'go-for-win', 'breakaway'];
    return extraOneDay[(variantSeed + domIdx) % extraOneDay.length];
  }

  if (domIdx === 1) {
    if (
      thirdLeader &&
      ((thirdLeader.teamTarget === 'sprint' && (profile.isSprintStage || profile.sprintCount > 0)) ||
        (thirdLeader.teamTarget === 'kom' && profile.komCount > 0)) &&
      (!secondary || variantSeed % 2 === 1)
    ) {
      return 'protect-third';
    }
    if (
      secondary &&
      ((secondary.teamTarget === 'sprint' && (profile.isSprintStage || profile.sprintCount > 0)) ||
        (secondary.teamTarget === 'kom' && profile.komCount > 0))
    ) {
      return 'protect-secondary';
    }
    if (profile.isMountainStage) {
      return variantSeed % 2 === 0 ? 'protect-leader' : 'mark-gc';
    }
    return secondary ? 'protect-secondary' : 'protect-leader';
  }

  if (domIdx === 2) {
    if (thirdLeader && variantSeed % 3 === 0) {
      return 'protect-third';
    }
    if (profile.isMountainStage) {
      const cycle: DomestiqueStageJob[] = ['mark-gc', 'mark-kom', 'breakaway', 'protect-leader'];
      return cycle[variantSeed % cycle.length];
    }
    const flatCycle: DomestiqueStageJob[] = ['breakaway', 'protect-leader', 'go-for-win', 'mark-gc'];
    return flatCycle[variantSeed % flatCycle.length];
  }

  // Dom 4 (when 1 Leader + 4 Domestiques): dedicated train / breakaway / win hunter
  const extraCycle: DomestiqueStageJob[] = profile.isMountainStage
    ? ['protect-leader', 'mark-kom', 'breakaway', 'mark-gc']
    : ['protect-leader', 'go-for-win', 'breakaway', 'mark-gc'];
  return extraCycle[(variantSeed + domIdx) % extraCycle.length];
}

function inferDivisionFromRiders(riders: RiderState[]): TourDivision {
  if (riders.length === 0) return 'mens';
  let sumCp = 0;
  let count = 0;
  for (const r of riders) {
    if (typeof r.criticalPower === 'number' && Number.isFinite(r.criticalPower)) {
      sumCp += r.criticalPower;
      count += 1;
    }
  }
  return count > 0 && sumCp / count < 340 ? 'womens' : 'mens';
}

function resolveCompatibleUserJob(
  rider: RiderState,
  plannedJob: StageJob | undefined,
  squadRiders: RiderState[],
  profile: StageTacticalProfile,
  rankMaps: ClassificationRankMaps,
  isStageRace: boolean
): StageJob {
  if (isLeaderTeamRole(rider.teamRole)) {
    const validLeaderJobs = getAvailableLeaderStageJobs(rider.teamTarget, isStageRace);
    if (plannedJob && validLeaderJobs.some((o) => o.id === plannedJob)) {
      return plannedJob;
    }
    return recommendStageJobForRider(rider, squadRiders, profile, rankMaps, 0, isStageRace);
  }
  const validDomJobs = getAvailableDomestiqueStageJobs(squadRiders, isStageRace);
  if (plannedJob && validDomJobs.some((o) => o.id === plannedJob)) {
    return plannedJob;
  }
  if (
    plannedJob === 'win-stage' ||
    plannedJob === 'earn-sprint-points' ||
    plannedJob === 'protect-sprint'
  ) {
    return 'go-for-win';
  }
  return recommendStageJobForRider(rider, squadRiders, profile, rankMaps, 0, isStageRace);
}

function resolveEffectiveIsStageRace(
  route: CourseRoute,
  riderStats?: Record<string, RiderTourStats>,
  explicitIsStageRace?: boolean
): boolean {
  if (typeof explicitIsStageRace === 'boolean') {
    return explicitIsStageRace;
  }
  if (riderStats && Object.keys(riderStats).length > 0) {
    return true;
  }
  if (route.raceClassification === 'classic') {
    return false;
  }
  return false;
}

/**
 * Generates recommended default StageJobs for all riders in a user's squad.
 */
export function assignDefaultJobsToSquad(
  squadRiders: RiderState[],
  route: CourseRoute,
  riderStats?: Record<string, RiderTourStats>,
  allPelotonRiders?: RiderState[],
  isStageRaceOverride?: boolean
): Record<string, StageJob> {
  const profile = analyzeStageProfile(route);
  const rankMaps = computeClassificationRankMaps(allPelotonRiders || squadRiders, riderStats);
  const isStageRace = resolveEffectiveIsStageRace(
    route,
    riderStats,
    isStageRaceOverride ?? (rankMaps.hasTourHistory ? true : undefined)
  );
  const division = inferDivisionFromRiders(allPelotonRiders || squadRiders);
  const uciCategory = resolveUciRaceCategory({
    uciCategory: route.uciCategory,
    id: route.id,
    name: route.name,
  });
  const plan = resolveTeamStagePlan({
    squad: squadRiders.map((r) => ({
      ...r,
      gcRank: isStageRace ? (rankMaps.gcRankMap.get(r.id) ?? r.gcRank) : undefined,
      komRank: isStageRace ? (rankMaps.komRankMap.get(r.id) ?? r.komRank) : undefined,
      sprintRank: isStageRace ? (rankMaps.sprintRankMap.get(r.id) ?? r.sprintRank) : undefined,
    })),
    route,
    division,
    isStageRace,
    uciCategory,
  });

  const jobs: Record<string, StageJob> = {};
  for (const r of squadRiders) {
    jobs[r.id] = resolveCompatibleUserJob(
      r,
      plan.jobs[r.id],
      squadRiders,
      profile,
      rankMaps,
      isStageRace
    );
  }
  return jobs;
}

/**
 * Assigns hidden stage jobs onto all AI teams (non-user squad) and populates pre-stage
 * GC/KOM/Sprint rank metadata across the peloton for multi-stage races (clearing fake
 * classification ranks on single-day races).
 */
export function assignHiddenAiJobsToPeloton(
  riders: RiderState[],
  route: CourseRoute,
  riderStats?: Record<string, RiderTourStats>,
  bannersOverride?: CourseBanner[],
  options?: StageJobAssignmentOptions
): void {
  const profile = analyzeStageProfile(route, bannersOverride);
  const rankMaps = computeClassificationRankMaps(riders, riderStats);
  const isStageRace =
    typeof options?.isStageRace === 'boolean'
      ? options.isStageRace
      : Boolean(rankMaps.hasTourHistory || (riderStats && Object.keys(riderStats).length > 0))
        ? true
        : route.raceClassification !== 'classic';
  const division = inferDivisionFromRiders(riders);
  const uciCategory =
    options?.uciCategory ??
    resolveUciRaceCategory({
      uciCategory: route.uciCategory,
      id: route.id,
      name: route.name,
    });
  const computedTeamTiers = options?.teamTiers ?? (() => {
    const map = classifyTeamTiersFromRatings(riders);
    const out: Record<string, TeamTier> = {};
    for (const [team, info] of Object.entries(map)) {
      out[team] = info.tier;
    }
    return out;
  })();

  // Stamp current standings ranks and GC time deficit ONLY on multi-stage races.
  // Single-day races clear synthetic classification ranks so AI races strictly to win the day.
  const statsValues = riderStats ? Object.values(riderStats) : [];
  const minNetGcSec =
    rankMaps.hasTourHistory && statsValues.length > 0
      ? Math.min(...statsValues.map((s) => s.netGcTimeSec))
      : 0;

  for (const r of riders) {
    r.isOneDayRace = !isStageRace;
    if (isStageRace) {
      r.gcRank = rankMaps.gcRankMap.get(r.id);
      r.komRank = rankMaps.komRankMap.get(r.id);
      r.sprintRank = rankMaps.sprintRankMap.get(r.id);
      if (rankMaps.hasTourHistory && riderStats && riderStats[r.id]) {
        r.gcTimeGapSeconds = Math.max(0, riderStats[r.id].netGcTimeSec - minNetGcSec);
      }
    } else {
      r.gcRank = undefined;
      r.komRank = undefined;
      r.sprintRank = undefined;
      r.gcTimeGapSeconds = undefined;
    }
  }

  // Compute peloton-wide predicted course-fit finish ranks for today's terrain
  const predictedFinishRankMap = rankPelotonPredictedFinish(riders, route, division);
  const predictedTop10Cutoff =
    riders.length >= 20 ? 10 : Math.max(3, Math.floor(riders.length / 2));

  // Group opponent teams and evaluate their course-fit contender status before allocating breakaway slots
  const aiByTeam = new Map<string, RiderState[]>();
  for (const r of riders) {
    if (r.isUserTeam) continue;
    const tKey = r.team || `team-${r.bib}`;
    const list = aiByTeam.get(tKey) || [];
    list.push(r);
    aiByTeam.set(tKey, list);
  }

  // Scale peloton AI breakaway cap with field size (2 on small 6-team races up to 6 on full 16-18 team fields)
  const maxAiBreakawayRiders =
    aiByTeam.size <= 6 ? 2 : aiByTeam.size <= 10 ? 4 : aiByTeam.size <= 14 ? 5 : 6;

  interface AiTeamPlanEntry {
    teamKey: string;
    squad: RiderState[];
    teamTier: TeamTier | undefined;
    bestPredictedRank: number;
    hasPredictedTop10Contender: boolean;
    hasTop10Gc: boolean;
    breakawayPriority: number;
    plan: ReturnType<typeof resolveTeamStagePlan>;
  }

  const teamPlanEntries: AiTeamPlanEntry[] = [];
  for (const [teamKey, squad] of aiByTeam.entries()) {
    const teamTier = computedTeamTiers[teamKey];
    let bestPredictedRank = Number.POSITIVE_INFINITY;
    let bestSquadRating = 0;
    let bestBreakawayAptitude = 0;
    let hasTop10Gc = false;

    for (const r of squad) {
      const rank = predictedFinishRankMap.get(r.id) ?? riders.length;
      if (rank < bestPredictedRank) bestPredictedRank = rank;
      const ratingVal = typeof r.rating === 'number' && Number.isFinite(r.rating) ? r.rating : 72;
      if (ratingVal > bestSquadRating) bestSquadRating = ratingVal;
      const brkScore = getBreakawayAptitudeScore(r, division);
      if (brkScore > bestBreakawayAptitude) bestBreakawayAptitude = brkScore;
      if (
        isStageRace &&
        (r.activeJersey === 'gc' || (typeof r.gcRank === 'number' && r.gcRank <= 10))
      ) {
        hasTop10Gc = true;
      }
    }

    const hasPredictedTop10Contender = bestPredictedRank <= predictedTop10Cutoff;
    const isUnderdog =
      !hasTop10Gc && isUnderdogTeamForRace(teamTier, uciCategory, bestSquadRating);

    const plan = resolveTeamStagePlan({
      squad,
      route,
      division,
      isStageRace,
      uciCategory,
      teamTier,
      hasPredictedTop10Contender,
    });

    // Teams with NO predicted Top-10 finisher (and no Top-10 GC to defend) strongly lead the breakaway queue
    let breakawayPriority = 0;
    if (!hasPredictedTop10Contender && !hasTop10Gc) {
      breakawayPriority += 100;
      if (isUnderdog) breakawayPriority += teamTier === 3 ? 25 : 14;
      breakawayPriority += Math.min(40, bestPredictedRank);
      breakawayPriority += bestBreakawayAptitude * 0.2;
    } else if (!hasPredictedTop10Contender) {
      // Stage-race GC team with no Top-10 favorite on today's terrain (e.g. climbers on a flat stage)
      breakawayPriority += 25 + bestBreakawayAptitude * 0.15;
    } else {
      // Contending team with a Top-10 favorite: lowest priority for breakaway slots
      breakawayPriority += bestBreakawayAptitude * 0.05;
    }

    teamPlanEntries.push({
      teamKey,
      squad,
      teamTier,
      bestPredictedRank,
      hasPredictedTop10Contender,
      hasTop10Gc,
      breakawayPriority,
      plan,
    });
  }

  // Prioritize non-Top-10 / underdog teams first when handing out the peloton's breakaway slots
  teamPlanEntries.sort(
    (a, b) =>
      b.breakawayPriority - a.breakawayPriority ||
      b.bestPredictedRank - a.bestPredictedRank ||
      a.teamKey.localeCompare(b.teamKey)
  );

  let aiBreakawayCount = 0;

  for (const entry of teamPlanEntries) {
    const { squad, plan, hasPredictedTop10Contender } = entry;

    // Stamp roles, targets, team goal, and sprint context first
    for (const r of squad) {
      r.teamRole = plan.roles[r.id] || r.teamRole;
      if (plan.targets[r.id]) {
        r.teamTarget = plan.targets[r.id];
      }
      r.teamStageGoal = plan.teamStageGoal;
      r.isProtectedSprinter = Boolean(plan.protectedSprinterId && r.id === plan.protectedSprinterId);
      const loIdx = plan.leadOutOrderIds.indexOf(r.id);
      r.leadOutOrder = loIdx >= 0 ? loIdx + 1 : undefined;
    }

    // Choose at most 1 breakaway attacker for this team (highest breakaway aptitude among planned attackers)
    let chosenBreakawayId: string | null = null;
    if (aiBreakawayCount < maxAiBreakawayRiders) {
      const eligibleAttackers = squad
        .filter((r) => {
          if (plan.jobs[r.id] !== 'breakaway') return false;
          // Never send the yellow jersey or a Top-10 GC leader into an opportunistic early breakaway
          if (isStageRace && (r.activeJersey === 'gc' || (typeof r.gcRank === 'number' && r.gcRank <= 10))) {
            return false;
          }
          // Contending teams with a Top-10 favorite only send a non-leader satellite on deep squads
          if (hasPredictedTop10Contender && (isLeaderTeamRole(r.teamRole) || squad.length < 6)) {
            return false;
          }
          return true;
        })
        .sort((a, b) => {
          // Prefer domestiques slightly over primary leaders when both want the break so a backup leader can still contest
          const aDomBonus = isLeaderTeamRole(a.teamRole) ? 0 : 4;
          const bDomBonus = isLeaderTeamRole(b.teamRole) ? 0 : 4;
          return (
            getBreakawayAptitudeScore(b, division) +
            bDomBonus -
            (getBreakawayAptitudeScore(a, division) + aDomBonus)
          );
        });

      if (eligibleAttackers.length > 0) {
        chosenBreakawayId = eligibleAttackers[0].id;
        aiBreakawayCount += 1;
      }
    }

    for (const r of squad) {
      let recommended: StageJob = plan.jobs[r.id] || 'protect-leader';
      if (recommended === 'breakaway' && r.id !== chosenBreakawayId) {
        const protectorCount = squad.filter(
          (m) =>
            m.id !== r.id &&
            (m.stageJob === 'protect-leader' ||
              m.stageJob === 'protect-secondary' ||
              m.stageJob === 'protect-third')
        ).length;
        if (isLeaderTeamRole(r.teamRole)) {
          recommended = 'win-stage';
        } else {
          recommended =
            protectorCount < 1
              ? 'protect-leader'
              : isStageRace && profile.isMountainStage
                ? 'mark-gc'
                : 'go-for-win';
        }
      }
      r.stageJob = recommended;
    }

    // Ensure non-breakaway lead-out riders stay cleanly ordered if capped
    if (plan.protectedSprinterId) {
      let order = 1;
      for (const loId of plan.leadOutOrderIds) {
        const lo = squad.find((m) => m.id === loId);
        if (lo && lo.stageJob !== 'breakaway') {
          lo.stageJob = 'lead-out';
          lo.leadOutOrder = order++;
        }
      }
    }
  }
}

/**
 * Ranks every rider in the peloton (1..N) by predicted course-fit performance on the given route.
 * Uses the same archetype leadership scoring (and effective fatigued physiology) as the tactical planner.
 */
export function rankPelotonPredictedFinish(
  riders: RiderState[],
  route: CourseRoute,
  division: TourDivision = inferDivisionFromRiders(riders)
): Map<string, number> {
  const archetype = classifyCourseArchetype(route).archetype;
  const scored = riders
    .map((r) => ({
      id: r.id,
      score: computeStageLeadershipScore(r, archetype, division),
      rating: typeof r.rating === 'number' && Number.isFinite(r.rating) ? r.rating : 72,
    }))
    .sort((a, b) => b.score - a.score || b.rating - a.rating || a.id.localeCompare(b.id));

  const rankMap = new Map<string, number>();
  scored.forEach((entry, idx) => {
    rankMap.set(entry.id, idx + 1);
  });
  return rankMap;
}

/**
 * Applies user-selected jobs onto user squad riders and assigns hidden AI jobs onto all opponent teams.
 */
export function applyStageJobsToPeloton(
  riders: RiderState[],
  userJobs: Record<string, StageJob>,
  route: CourseRoute,
  riderStats?: Record<string, RiderTourStats>,
  bannersOverride?: CourseBanner[],
  options?: StageJobAssignmentOptions
): RiderState[] {
  const profile = analyzeStageProfile(route, bannersOverride);
  const rankMaps = computeClassificationRankMaps(riders, riderStats);
  const isStageRace =
    typeof options?.isStageRace === 'boolean'
      ? options.isStageRace
      : Boolean(rankMaps.hasTourHistory || (riderStats && Object.keys(riderStats).length > 0))
        ? true
        : route.raceClassification !== 'classic';
  const division = inferDivisionFromRiders(riders);
  const uciCategory =
    options?.uciCategory ??
    resolveUciRaceCategory({
      uciCategory: route.uciCategory,
      id: route.id,
      name: route.name,
    });
  const userSquad = riders.filter((r) => r.isUserTeam);
  const hasSecondary = userSquad.some((r) => r.teamRole === 'secondary-leader');
  const hasThird = userSquad.some((r) => r.teamRole === 'third-leader');

  if (userSquad.length > 0) {
    const userPlan = resolveTeamStagePlan({
      squad: userSquad,
      route,
      division,
      isStageRace,
      uciCategory,
    });
    const userAlreadyHasProtectedSprinter = userSquad.some((r) => Boolean(r.isProtectedSprinter));

    for (const r of userSquad) {
      const requestedJob = userJobs[r.id];
      const sanitizedRequested =
        requestedJob && (!isStageRace && isStageRaceOnlyJob(requestedJob))
          ? undefined
          : requestedJob;
      let chosen =
        sanitizedRequested ||
        resolveCompatibleUserJob(r, userPlan.jobs[r.id], userSquad, profile, rankMaps, isStageRace);
      if (chosen === 'protect-secondary' && !hasSecondary) chosen = 'protect-leader';
      if (chosen === 'protect-third' && !hasThird) chosen = 'protect-leader';
      r.stageJob = chosen;
      r.teamStageGoal = userPlan.teamStageGoal;
      if (!userAlreadyHasProtectedSprinter && userPlan.protectedSprinterId) {
        r.isProtectedSprinter = r.id === userPlan.protectedSprinterId;
        const loIdx = userPlan.leadOutOrderIds.indexOf(r.id);
        if (loIdx >= 0 && r.stageJob !== 'breakaway') {
          r.leadOutOrder = loIdx + 1;
        }
      }
    }
  }

  assignHiddenAiJobsToPeloton(riders, route, riderStats, bannersOverride, {
    ...options,
    isStageRace,
    uciCategory,
  });
  return riders;
}
