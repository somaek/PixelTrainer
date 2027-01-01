/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { toTourDivision, type DsGrade } from './careerProgression.ts';
import {
  getStandingRoleTier,
  type CareerSaveState,
  type TeamTier,
} from './careerState.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  getProRiderSprintPower,
  getTeamPalette,
  resolveRiderCda,
  resolveRiderWPrimeJoules,
  type TeamKitPalette,
} from '../game/roster.ts';
import { getRiderHeightCm } from '../game/riderPhysique.ts';
import { PHENOTYPE_RULES, type ProRiderDefinition } from '../game/rosterData.ts';
import {
  classifyTeamTiersFromRatings,
  getTeamTierLabel,
  getTeamTierShortTag,
  TEAM_TIER_AERO_BONUS,
} from '../game/teamTiers.ts';
import {
  getDefaultTeamSizeForDivision,
  type SeasonRiderStanding,
  type SeasonTeamStanding,
  type StageRaceTeamRole,
  type TourDivision,
} from '../game/types.ts';

export type CanonicalPhenotypeId =
  | 'climber'
  | 'sprinter'
  | 'puncheur'
  | 'rouleur'
  | 'all-rounder'
  | 'domestique';

export const CANONICAL_PHENOTYPE_ORDER: readonly CanonicalPhenotypeId[] = [
  'climber',
  'all-rounder',
  'puncheur',
  'rouleur',
  'sprinter',
  'domestique',
] as const;

export type TeamRosterSortKey =
  | 'rating'
  | 'name'
  | 'age'
  | 'phenotype'
  | 'criticalPower'
  | 'wPerKg'
  | 'wPrimeKj'
  | 'maxSprintPower'
  | 'cda'
  | 'seasonPoints'
  | 'seasonWins';

export type SortDirection = 'asc' | 'desc';

export interface TeamRosterRow {
  id: string;
  name: string;
  team: string;
  nationality: string;
  age: number;
  phenotype: string;
  primaryPhenotypeId: CanonicalPhenotypeId;
  primaryPhenotypeLabel: string;
  matchedPhenotypeIds: CanonicalPhenotypeId[];
  tendencies: string[];
  rating: number;
  criticalPower: number;
  weightKg: number;
  heightCm: number;
  wPerKg: number;
  wPrimeJoules: number;
  wPrimeKj: number;
  maxSprintPower: number;
  cda: number;
  fiveMinutePower: number;
  isPlayer: boolean;
  isRegen: boolean;
  squadRank: number;
  seasonPoints: number;
  seasonWins: number;
  stageWins: number;
  classicWins: number;
  monumentWins: number;
  gcWins: number;
  podiums: number;
  eventsEntered: number;
  sprintJerseys: number;
  komJerseys: number;
}

export interface DivisionTeamDirectoryEntry {
  teamName: string;
  tier: TeamTier;
  tierLabel: string;
  tierShortTag: string;
  aeroBonus: number;
  riderCount: number;
  topSquadSize: number;
  avgRating: number;
  fullRosterAvgRating: number;
  topRiderName: string;
  topRiderRating: number;
  seasonRank: number | null;
  seasonPoints: number;
  seasonWins: number;
  seasonPodiums: number;
  isCurrentTeam: boolean;
  palette: TeamKitPalette;
}

export interface DsTrustMilestone {
  threshold: number;
  title: string;
  category: 'role' | 'lobby' | 'selection';
  effect: string;
  unlocked: boolean;
}

export interface TeamHierarchyCategoryMetric {
  key: 'rating' | 'wPerKg' | 'criticalPower' | 'maxSprintPower' | 'cda';
  label: string;
  playerRank: number;
  squadSize: number;
  playerValueText: string;
  squadAvgText: string;
  leaderName: string;
  leaderValueText: string;
  isPlayerLeader: boolean;
  deltaVsAvgText: string;
  isBetterThanAvg: boolean;
}

export interface TeamHierarchySummary {
  squadSize: number;
  playerRow: TeamRosterRow | null;
  squadAvg: {
    rating: number;
    criticalPower: number;
    wPerKg: number;
    wPrimeKj: number;
    maxSprintPower: number;
    cda: number;
    age: number;
  };
  categories: TeamHierarchyCategoryMetric[];
}

export interface ArchetypeSlice {
  id: CanonicalPhenotypeId;
  label: string;
  primaryCount: number;
  sharePct: number;
  topRiderName: string | null;
  topRiderRating: number | null;
}

export interface SquadTraitLeader {
  trait: string;
  riderId: string;
  riderName: string;
  valueText: string;
  isPlayer: boolean;
}

export interface SquadArchetypeBreakdown {
  totalRiders: number;
  slices: ArchetypeSlice[];
  traitLeaders: SquadTraitLeader[];
  depthNotes: string[];
}

export interface DsRaceGradeEntry {
  id: string;
  eventName: string;
  subLabel: string;
  assignedRole: StageRaceTeamRole;
  finishRank: number | null;
  fieldSize: number | null;
  dsGrade: DsGrade | null;
  compliancePct: number | null;
  xpEarned: number | null;
  dsTrustDelta: number | null;
  isStageDebrief: boolean;
  isFastSimmed: boolean;
  sortOrder: number;
}

export interface DsRaceGradeSummary {
  entries: DsRaceGradeEntry[];
  gradedCount: number;
  avgCompliancePct: number | null;
  latestGrade: DsGrade | null;
  bestGrade: DsGrade | null;
}

const DS_GRADE_RANK: Record<DsGrade, number> = {
  S: 5,
  A: 4,
  B: 3,
  C: 2,
  D: 1,
};

function isCanonicalPhenotypeId(val: string): val is CanonicalPhenotypeId {
  return (
    val === 'climber' ||
    val === 'sprinter' ||
    val === 'puncheur' ||
    val === 'rouleur' ||
    val === 'all-rounder' ||
    val === 'domestique'
  );
}

export function resolvePhenotypeMetadata(phenotypeString: string): {
  primaryId: CanonicalPhenotypeId;
  primaryLabel: string;
  matchedIds: CanonicalPhenotypeId[];
  tendencies: string[];
} {
  const evalResult = calculatePhenotypeBonuses(phenotypeString || '');
  const matchedIds: CanonicalPhenotypeId[] = [];
  for (const rule of evalResult.matchedRules) {
    if (isCanonicalPhenotypeId(rule.id) && !matchedIds.includes(rule.id)) {
      matchedIds.push(rule.id);
    }
  }
  const primaryId: CanonicalPhenotypeId = matchedIds[0] ?? 'all-rounder';
  const primaryLabel = PHENOTYPE_RULES[primaryId]?.name ?? 'All-Rounder';
  const tendencies =
    evalResult.tendencies.length > 0
      ? evalResult.tendencies
      : [PHENOTYPE_RULES[primaryId]?.tendency ?? 'Balanced stage-race rider'];

  return {
    primaryId,
    primaryLabel,
    matchedIds: matchedIds.length > 0 ? matchedIds : [primaryId],
    tendencies,
  };
}

export function formatTeamRoleLabel(role: StageRaceTeamRole): string {
  switch (role) {
    case 'leader':
      return 'Team Leader';
    case 'secondary-leader':
      return 'Co-Leader';
    case 'third-leader':
      return 'Protected 3rd';
    case 'domestique':
    default:
      return 'Domestique';
  }
}

export function getStandingRoleDisplay(dsTrust: number): {
  role: StageRaceTeamRole;
  label: string;
  bandRange: string;
} {
  const role = getStandingRoleTier(dsTrust);
  if (role === 'leader') {
    return { role, label: 'Team Captain', bandRange: '70–100' };
  }
  if (role === 'secondary-leader') {
    return { role, label: 'Co-Leader', bandRange: '40–69' };
  }
  return { role, label: 'Domestique', bandRange: '0–39' };
}

/**
 * Exact gameplay thresholds enforced by careerState.ts and careerCalendarAndFastSim.ts.
 */
export function evaluateDsTrustMilestones(dsTrust: number): DsTrustMilestone[] {
  const trust = Number.isFinite(dsTrust) ? dsTrust : 0;
  const specs: Array<Omit<DsTrustMilestone, 'unlocked'>> = [
    {
      threshold: 15,
      title: 'Class 1 Lobby Access',
      category: 'lobby',
      effect: 'Request entry onto Class 1 race startlists when not auto-nominated.',
    },
    {
      threshold: 30,
      title: 'Expanded Squad Quota & 3rd Leader',
      category: 'selection',
      effect: 'Raises squad nomination pool to 6 riders; unlocks Protected 3rd role when #1 course-fit.',
    },
    {
      threshold: 40,
      title: 'Co-Leader Standing & WT Fit Lobby',
      category: 'role',
      effect: 'Promotes standing role to Co-Leader; enables WorldTour lobbying if top-3 team course-fit.',
    },
    {
      threshold: 45,
      title: 'ProSeries Lobby & WT Autonomy',
      category: 'lobby',
      effect: 'Unlocks ProSeries startlist lobbying and removes forced mandatory lower-tier starts.',
    },
    {
      threshold: 55,
      title: 'Course-Fit Leader Elevation',
      category: 'role',
      effect: 'Elevated to full Team Leader on races where you are the squad’s #1 course fit.',
    },
    {
      threshold: 60,
      title: 'Unconditional WorldTour Lobby',
      category: 'lobby',
      effect: 'Lobby into any WorldTour, Monument, or Grand Tour startlist regardless of course-fit rank.',
    },
    {
      threshold: 70,
      title: 'Team Captain Standing',
      category: 'role',
      effect: 'Full Team Captain priority across classics, stage races, and World Championships.',
    },
  ];

  return specs.map((spec) => ({
    ...spec,
    unlocked: trust >= spec.threshold,
  }));
}

export function getNextDsTrustMilestone(dsTrust: number): {
  milestone: DsTrustMilestone;
  pointsNeeded: number;
} | null {
  const trust = Number.isFinite(dsTrust) ? dsTrust : 0;
  const next = evaluateDsTrustMilestones(trust).find((m) => !m.unlocked);
  if (!next) return null;
  return {
    milestone: next,
    pointsNeeded: Math.max(1, Math.ceil(next.threshold - trust)),
  };
}

export function buildTeamRosterRows(params: {
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  teamName: string;
  tourDiv: TourDivision;
  playerRiderId: string;
  regenIds?: ReadonlySet<string>;
  riderStandings?: ReadonlyArray<SeasonRiderStanding>;
}): TeamRosterRow[] {
  const {
    liveRoster,
    teamName,
    tourDiv,
    playerRiderId,
    regenIds,
    riderStandings = [],
  } = params;

  const standingById = new Map<string, SeasonRiderStanding>();
  for (const s of riderStandings) {
    standingById.set(s.riderId, s);
  }

  const teamRiders = liveRoster.filter((r) => r.team === teamName);
  const unsorted: TeamRosterRow[] = teamRiders.map((rider) => {
    const ratingEval = calculateRiderRating(rider, tourDiv);
    const resolvedRating =
      typeof rider.rating === 'number' && Number.isFinite(rider.rating) && rider.rating > 0
        ? Math.round(rider.rating * 10) / 10
        : ratingEval.rating;
    const criticalPower = Math.round(rider.criticalPower || 300);
    const weightKg = Math.round((rider.weightKg || 68) * 10) / 10;
    const heightCm = Math.round(
      getRiderHeightCm({
        heightCm: rider.heightCm,
        weightKg,
        phenotype: rider.phenotype,
      })
    );
    const wPerKg = Math.round((criticalPower / Math.max(35, weightKg)) * 100) / 100;
    const wPrimeJoules = resolveRiderWPrimeJoules(rider);
    const wPrimeKj = Math.round((wPrimeJoules / 1000) * 10) / 10;
    const maxSprintPower = getProRiderSprintPower(rider);
    const cda = resolveRiderCda(rider);
    const pheno = resolvePhenotypeMetadata(rider.phenotype);

    const st = standingById.get(rider.id);
    const stageWins = st?.stageWins ?? 0;
    const classicWins = st?.classicWins ?? 0;
    const monumentWins = st?.monumentWins ?? 0;
    const gcWins = st?.gcWins ?? 0;
    const seasonWins = stageWins + classicWins + monumentWins + gcWins;

    return {
      id: rider.id,
      name: rider.name,
      team: rider.team,
      nationality: rider.nationality || 'INT',
      age: Number.isFinite(rider.age) ? Math.round(rider.age) : 25,
      phenotype: rider.phenotype || pheno.primaryLabel,
      primaryPhenotypeId: pheno.primaryId,
      primaryPhenotypeLabel: pheno.primaryLabel,
      matchedPhenotypeIds: pheno.matchedIds,
      tendencies: pheno.tendencies,
      rating: resolvedRating,
      criticalPower,
      weightKg,
      heightCm,
      wPerKg,
      wPrimeJoules,
      wPrimeKj,
      maxSprintPower,
      cda,
      fiveMinutePower:
        typeof rider.fiveMinutePower === 'number' && Number.isFinite(rider.fiveMinutePower)
          ? Math.round(rider.fiveMinutePower * 10) / 10
          : ratingEval.fiveMinutePower,
      isPlayer: rider.id === playerRiderId,
      isRegen: Boolean(regenIds?.has(rider.id)),
      squadRank: 0,
      seasonPoints: st?.points ?? 0,
      seasonWins,
      stageWins,
      classicWins,
      monumentWins,
      gcWins,
      podiums: st?.podiums ?? 0,
      eventsEntered: st?.eventsEntered ?? 0,
      sprintJerseys: st?.sprintJerseys ?? 0,
      komJerseys: st?.komJerseys ?? 0,
    };
  });

  // Assign canonical 1-based squad rating rank
  const rankedByRating = [...unsorted].sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (b.wPerKg !== a.wPerKg) return b.wPerKg - a.wPerKg;
    return a.name.localeCompare(b.name);
  });
  rankedByRating.forEach((row, idx) => {
    row.squadRank = idx + 1;
  });

  return rankedByRating;
}

export function buildPlayerComparisonRow(params: {
  career: Pick<
    CareerSaveState,
    | 'playerRiderId'
    | 'playerName'
    | 'currentTeam'
    | 'nationality'
    | 'age'
    | 'phenotype'
    | 'playerStats'
  >;
  tourDiv: TourDivision;
  riderStandings?: ReadonlyArray<SeasonRiderStanding>;
  squadRank?: number;
}): TeamRosterRow {
  const { career, tourDiv, riderStandings = [], squadRank = 0 } = params;
  const stats = career.playerStats;
  const weightKg = Math.round((stats.weightKg || 68) * 10) / 10;
  const heightCm = Math.round(
    getRiderHeightCm({
      heightCm: stats.heightCm,
      weightKg,
      phenotype: career.phenotype,
    })
  );
  const criticalPower = Math.round(stats.criticalPower || 300);
  const wPerKg = Math.round((criticalPower / Math.max(35, weightKg)) * 100) / 100;
  const wPrimeJoules = Math.round(stats.wPrimeJoules || 18000);
  const wPrimeKj = Math.round((wPrimeJoules / 1000) * 10) / 10;
  const maxSprintPower = Math.round(stats.maxSprintPower || 900);
  const personalCda = Number.isFinite(stats.personalCda) ? stats.personalCda : 0.295;
  const teamAeroBonus = Number.isFinite(stats.teamAeroBonus) ? stats.teamAeroBonus : 0;
  const cda = Math.max(0.18, Math.round((personalCda - teamAeroBonus) * 10000) / 10000);

  const syntheticDef: ProRiderDefinition = {
    id: career.playerRiderId,
    name: career.playerName,
    team: career.currentTeam,
    nationality: career.nationality || 'INT',
    dob: '2000-01-01',
    age: Number.isFinite(career.age) ? Math.round(career.age) : 23,
    phenotype: career.phenotype || 'All-Rounder',
    criticalPower,
    weightKg,
    heightCm,
    wPrimeJoules,
    maxSprintPower,
    cda,
  };

  const ratingEval = calculateRiderRating(syntheticDef, tourDiv);
  const pheno = resolvePhenotypeMetadata(career.phenotype);
  const st = riderStandings.find((s) => s.riderId === career.playerRiderId);
  const stageWins = st?.stageWins ?? 0;
  const classicWins = st?.classicWins ?? 0;
  const monumentWins = st?.monumentWins ?? 0;
  const gcWins = st?.gcWins ?? 0;

  return {
    id: career.playerRiderId,
    name: career.playerName,
    team: career.currentTeam,
    nationality: career.nationality || 'INT',
    age: syntheticDef.age,
    phenotype: career.phenotype || pheno.primaryLabel,
    primaryPhenotypeId: pheno.primaryId,
    primaryPhenotypeLabel: pheno.primaryLabel,
    matchedPhenotypeIds: pheno.matchedIds,
    tendencies: pheno.tendencies,
    rating: ratingEval.rating,
    criticalPower,
    weightKg,
    heightCm,
    wPerKg,
    wPrimeJoules,
    wPrimeKj,
    maxSprintPower,
    cda,
    fiveMinutePower: ratingEval.fiveMinutePower,
    isPlayer: true,
    isRegen: false,
    squadRank,
    seasonPoints: st?.points ?? 0,
    seasonWins: stageWins + classicWins + monumentWins + gcWins,
    stageWins,
    classicWins,
    monumentWins,
    gcWins,
    podiums: st?.podiums ?? 0,
    eventsEntered: st?.eventsEntered ?? 0,
    sprintJerseys: st?.sprintJerseys ?? 0,
    komJerseys: st?.komJerseys ?? 0,
  };
}

export function buildDivisionTeamDirectory(params: {
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  teamStandings: ReadonlyArray<SeasonTeamStanding>;
  tourDiv: TourDivision;
  currentTeam: string;
}): DivisionTeamDirectoryEntry[] {
  const { liveRoster, teamStandings, tourDiv, currentTeam } = params;

  const defaultTopN = getDefaultTeamSizeForDivision(tourDiv);
  const tierMap = classifyTeamTiersFromRatings(
    liveRoster,
    (r) =>
      calculateRiderRating(
        r as Parameters<typeof calculateRiderRating>[0],
        tourDiv
      ).rating,
    { division: tourDiv, topN: defaultTopN }
  );

  const standingsRankMap = new Map<string, { rank: number; entry: SeasonTeamStanding }>();
  teamStandings.forEach((entry, idx) => {
    standingsRankMap.set(entry.teamName, { rank: idx + 1, entry });
  });

  const grouped = new Map<string, ProRiderDefinition[]>();
  for (const rider of liveRoster) {
    if (!rider.team) continue;
    const list = grouped.get(rider.team);
    if (list) list.push(rider);
    else grouped.set(rider.team, [rider]);
  }

  const entries: DivisionTeamDirectoryEntry[] = [];
  for (const [teamName, riders] of grouped.entries()) {
    const tierInfo = tierMap[teamName];
    const tier: TeamTier = tierInfo?.tier ?? 2;
    let topRiderName = riders[0]?.name ?? '—';
    let topRiderRating = 0;
    const riderRatings: number[] = [];

    for (const r of riders) {
      const rating =
        typeof r.rating === 'number' && Number.isFinite(r.rating) && r.rating > 0
          ? r.rating
          : calculateRiderRating(r, tourDiv).rating;
      riderRatings.push(rating);
      if (rating > topRiderRating) {
        topRiderRating = rating;
        topRiderName = r.name;
      }
    }

    riderRatings.sort((a, b) => b - a);
    const topSlice = riderRatings.slice(0, defaultTopN);
    const ratingSum = riderRatings.reduce((sum, r) => sum + r, 0);
    const topSum = topSlice.reduce((sum, r) => sum + r, 0);
    const fullRosterAvgRating =
      tierInfo?.fullRosterAvgRating ??
      Math.round((ratingSum / Math.max(1, riderRatings.length)) * 10) / 10;
    const avgRating =
      tierInfo?.avgRating ??
      Math.round((topSum / Math.max(1, topSlice.length)) * 10) / 10;
    const topSquadSize = tierInfo?.topNRidersCount ?? topSlice.length;

    const st = standingsRankMap.get(teamName);
    const seasonWins = st
      ? st.entry.stageWins +
        st.entry.classicWins +
        st.entry.monumentWins +
        st.entry.gcWins
      : 0;

    entries.push({
      teamName,
      tier,
      tierLabel: getTeamTierLabel(tier),
      tierShortTag: getTeamTierShortTag(tier),
      aeroBonus: tierInfo?.aeroBonus ?? TEAM_TIER_AERO_BONUS[tier],
      riderCount: riders.length,
      topSquadSize,
      avgRating,
      fullRosterAvgRating,
      topRiderName,
      topRiderRating: Math.round(topRiderRating * 10) / 10,
      seasonRank: st ? st.rank : null,
      seasonPoints: st?.entry.points ?? 0,
      seasonWins,
      seasonPodiums: st?.entry.podiums ?? 0,
      isCurrentTeam: teamName === currentTeam,
      palette: getTeamPalette(teamName, tourDiv),
    });
  }

  return entries.sort((a, b) => {
    if (a.isCurrentTeam !== b.isCurrentTeam) return a.isCurrentTeam ? -1 : 1;
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
    if (b.fullRosterAvgRating !== a.fullRosterAvgRating) {
      return b.fullRosterAvgRating - a.fullRosterAvgRating;
    }
    return a.teamName.localeCompare(b.teamName);
  });
}

export function computeTeamHierarchySummary(
  rows: ReadonlyArray<TeamRosterRow>,
  playerRiderId: string
): TeamHierarchySummary {
  const squadSize = rows.length;
  const playerRow = rows.find((r) => r.id === playerRiderId) ?? null;

  if (squadSize === 0) {
    return {
      squadSize: 0,
      playerRow: null,
      squadAvg: {
        rating: 0,
        criticalPower: 0,
        wPerKg: 0,
        wPrimeKj: 0,
        maxSprintPower: 0,
        cda: 0,
        age: 0,
      },
      categories: [],
    };
  }

  const avg = (fn: (r: TeamRosterRow) => number) =>
    rows.reduce((sum, r) => sum + fn(r), 0) / squadSize;

  const squadAvg = {
    rating: Math.round(avg((r) => r.rating) * 10) / 10,
    criticalPower: Math.round(avg((r) => r.criticalPower)),
    wPerKg: Math.round(avg((r) => r.wPerKg) * 100) / 100,
    wPrimeKj: Math.round(avg((r) => r.wPrimeKj) * 10) / 10,
    maxSprintPower: Math.round(avg((r) => r.maxSprintPower)),
    cda: Math.round(avg((r) => r.cda) * 1000) / 1000,
    age: Math.round(avg((r) => r.age) * 10) / 10,
  };

  if (!playerRow) {
    return {
      squadSize,
      playerRow: null,
      squadAvg,
      categories: [],
    };
  }

  const buildCategory = (opts: {
    key: TeamHierarchyCategoryMetric['key'];
    label: string;
    getVal: (r: TeamRosterRow) => number;
    lowerIsBetter?: boolean;
    formatVal: (v: number) => string;
    formatDelta: (delta: number) => string;
  }): TeamHierarchyCategoryMetric => {
    const sorted = [...rows].sort((a, b) => {
      const av = opts.getVal(a);
      const bv = opts.getVal(b);
      if (av !== bv) {
        return opts.lowerIsBetter ? av - bv : bv - av;
      }
      if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    const leader = sorted[0];
    const playerIdx = sorted.findIndex((r) => r.id === playerRow.id);
    const pVal = opts.getVal(playerRow);
    const avgVal = avg(opts.getVal);
    const rawDelta = pVal - avgVal;
    const isBetterThanAvg = opts.lowerIsBetter ? rawDelta <= 0 : rawDelta >= 0;

    return {
      key: opts.key,
      label: opts.label,
      playerRank: playerIdx >= 0 ? playerIdx + 1 : squadSize,
      squadSize,
      playerValueText: opts.formatVal(pVal),
      squadAvgText: opts.formatVal(avgVal),
      leaderName: leader.name,
      leaderValueText: opts.formatVal(opts.getVal(leader)),
      isPlayerLeader: leader.id === playerRow.id,
      deltaVsAvgText: opts.formatDelta(rawDelta),
      isBetterThanAvg,
    };
  };

  const categories: TeamHierarchyCategoryMetric[] = [
    buildCategory({
      key: 'rating',
      label: 'Overall Rating',
      getVal: (r) => r.rating,
      formatVal: (v) => `${v.toFixed(1)}`,
      formatDelta: (d) => `${d >= 0 ? '+' : ''}${d.toFixed(1)} vs avg`,
    }),
    buildCategory({
      key: 'wPerKg',
      label: 'Climbing (W/kg)',
      getVal: (r) => r.wPerKg,
      formatVal: (v) => `${v.toFixed(2)} W/kg`,
      formatDelta: (d) => `${d >= 0 ? '+' : ''}${d.toFixed(2)} W/kg`,
    }),
    buildCategory({
      key: 'criticalPower',
      label: 'Flat Engine (CP)',
      getVal: (r) => r.criticalPower,
      formatVal: (v) => `${Math.round(v)} W`,
      formatDelta: (d) => `${d >= 0 ? '+' : ''}${Math.round(d)} W`,
    }),
    buildCategory({
      key: 'maxSprintPower',
      label: 'Max Sprint',
      getVal: (r) => r.maxSprintPower,
      formatVal: (v) => `${Math.round(v)} W`,
      formatDelta: (d) => `${d >= 0 ? '+' : ''}${Math.round(d)} W`,
    }),
    buildCategory({
      key: 'cda',
      label: 'Aerodynamics (CdA)',
      getVal: (r) => r.cda,
      lowerIsBetter: true,
      formatVal: (v) => `${v.toFixed(3)} m²`,
      formatDelta: (d) => `${d >= 0 ? '+' : ''}${d.toFixed(3)} m²`,
    }),
  ];

  return {
    squadSize,
    playerRow,
    squadAvg,
    categories,
  };
}

export function computeSquadArchetypeBreakdown(
  rows: ReadonlyArray<TeamRosterRow>
): SquadArchetypeBreakdown {
  const totalRiders = rows.length;
  const counts = new Map<CanonicalPhenotypeId, TeamRosterRow[]>();
  for (const id of CANONICAL_PHENOTYPE_ORDER) {
    counts.set(id, []);
  }
  for (const row of rows) {
    counts.get(row.primaryPhenotypeId)?.push(row);
  }

  const slices: ArchetypeSlice[] = CANONICAL_PHENOTYPE_ORDER.map((id) => {
    const members = (counts.get(id) ?? []).sort((a, b) => b.rating - a.rating);
    const top = members[0] ?? null;
    return {
      id,
      label: PHENOTYPE_RULES[id]?.name ?? id,
      primaryCount: members.length,
      sharePct:
        totalRiders > 0 ? Math.round((members.length / totalRiders) * 100) : 0,
      topRiderName: top?.name ?? null,
      topRiderRating: top ? top.rating : null,
    };
  });

  if (totalRiders === 0) {
    return { totalRiders: 0, slices, traitLeaders: [], depthNotes: [] };
  }

  const pickLeader = (
    cmp: (a: TeamRosterRow, b: TeamRosterRow) => number
  ): TeamRosterRow => [...rows].sort(cmp)[0];

  const bestClimber = pickLeader((a, b) => b.wPerKg - a.wPerKg || b.rating - a.rating);
  const bestEngine = pickLeader((a, b) => b.criticalPower - a.criticalPower || b.rating - a.rating);
  const bestSprinter = pickLeader((a, b) => b.maxSprintPower - a.maxSprintPower || b.rating - a.rating);
  const bestAero = pickLeader((a, b) => a.cda - b.cda || b.rating - a.rating);

  const traitLeaders: SquadTraitLeader[] = [
    {
      trait: 'Top Climber (W/kg)',
      riderId: bestClimber.id,
      riderName: bestClimber.name,
      valueText: `${bestClimber.wPerKg.toFixed(2)} W/kg`,
      isPlayer: bestClimber.isPlayer,
    },
    {
      trait: 'Biggest Engine (CP)',
      riderId: bestEngine.id,
      riderName: bestEngine.name,
      valueText: `${bestEngine.criticalPower} W`,
      isPlayer: bestEngine.isPlayer,
    },
    {
      trait: 'Fastest Sprint',
      riderId: bestSprinter.id,
      riderName: bestSprinter.name,
      valueText: `${bestSprinter.maxSprintPower} W`,
      isPlayer: bestSprinter.isPlayer,
    },
    {
      trait: 'Most Aero (CdA)',
      riderId: bestAero.id,
      riderName: bestAero.name,
      valueText: `${bestAero.cda.toFixed(3)} m²`,
      isPlayer: bestAero.isPlayer,
    },
  ];

  const topScorer = [...rows].sort(
    (a, b) => b.seasonPoints - a.seasonPoints || b.seasonWins - a.seasonWins
  )[0];
  if (topScorer && topScorer.seasonPoints > 0) {
    traitLeaders.push({
      trait: 'Season UCI Leader',
      riderId: topScorer.id,
      riderName: topScorer.name,
      valueText: `${topScorer.seasonPoints} pts`,
      isPlayer: topScorer.isPlayer,
    });
  }

  // Generate factual roster depth observations from real counts
  const depthNotes: string[] = [];
  const climberCount = (counts.get('climber')?.length ?? 0) + (counts.get('all-rounder')?.length ?? 0);
  const sprinterCount = counts.get('sprinter')?.length ?? 0;
  const rouleurCount = (counts.get('rouleur')?.length ?? 0) + (counts.get('domestique')?.length ?? 0);
  const avgAge = rows.reduce((sum, r) => sum + r.age, 0) / totalRiders;

  if (climberCount >= Math.max(3, Math.ceil(totalRiders * 0.35))) {
    depthNotes.push(`Deep mountain & GC core (${climberCount} climbers/all-rounders).`);
  } else if (climberCount <= 1) {
    depthNotes.push(`Thin climbing depth — opportunity to claim leadership in mountain stages.`);
  }

  if (sprinterCount === 0) {
    depthNotes.push(`No dedicated sprinter on roster — fast finishers can grab leadout support.`);
  } else if (sprinterCount >= 3) {
    depthNotes.push(`Heavy sprint unit (${sprinterCount} sprinters) built for flat classics & bunch kicks.`);
  }

  if (rouleurCount >= Math.max(3, Math.ceil(totalRiders * 0.3))) {
    depthNotes.push(`Strong flat-road engine room (${rouleurCount} rouleurs & domestiques).`);
  }

  depthNotes.push(`Average squad age: ${avgAge.toFixed(1)} yrs across ${totalRiders} riders.`);

  return {
    totalRiders,
    slices,
    traitLeaders,
    depthNotes,
  };
}

export function extractRecentDsRaceGrades(
  career: Pick<CareerSaveState, 'schedule' | 'activeCareerStageRace'>
): DsRaceGradeSummary {
  const entries: DsRaceGradeEntry[] = [];
  let seq = 0;

  // 1. Include completed stages from any active in-progress stage race (has exact trust delta)
  const activeTour = career.activeCareerStageRace;
  if (activeTour && Array.isArray(activeTour.stageDebriefs)) {
    activeTour.stageDebriefs.forEach((d, idx) => {
      entries.push({
        id: `active-tour-${activeTour.eventId}-stage-${d.stageNumber}-${idx}`,
        eventName: `${activeTour.eventName} · Stage ${d.stageNumber}`,
        subLabel: d.stageName || `Stage ${d.stageNumber}`,
        assignedRole: activeTour.assignedRole,
        finishRank: Number.isFinite(d.finishRank) ? d.finishRank : null,
        fieldSize: activeTour.fieldSize || null,
        dsGrade: d.dsGrade ?? null,
        compliancePct: Number.isFinite(d.compliancePct) ? Math.round(d.compliancePct) : null,
        xpEarned: Number.isFinite(d.xpEarned) ? Math.round(d.xpEarned) : null,
        dsTrustDelta: Number.isFinite(d.dsTrustDelta) ? d.dsTrustDelta : null,
        isStageDebrief: true,
        isFastSimmed: false,
        sortOrder: 1_000_000 + idx,
      });
    });
  }

  // 2. Include completed schedule items from the current season
  const schedule = Array.isArray(career.schedule) ? career.schedule : [];
  schedule.forEach((item, idx) => {
    if (item.status !== 'completed') return;
    const summary = item.completedSummary;
    if (!summary) {
      // Legacy save compatibility: race marked completed before completedSummary existed
      entries.push({
        id: `sched-${item.eventId}-${idx}`,
        eventName: item.eventName,
        subLabel: item.stageCount > 1 ? `${item.stageCount}-Stage Race` : 'One-Day Race',
        assignedRole: item.assignedRole,
        finishRank: null,
        fieldSize: null,
        dsGrade: null,
        compliancePct: null,
        xpEarned: null,
        dsTrustDelta: null,
        isStageDebrief: false,
        isFastSimmed: false,
        sortOrder: seq++,
      });
      return;
    }

    if (summary.isFastSimmed) return;

    entries.push({
      id: `sched-${item.eventId}-${idx}`,
      eventName: item.eventName,
      subLabel:
        summary.isStageRace || item.stageCount > 1
          ? `${summary.stagesCompleted ?? item.stageCount}-Stage Race`
          : 'One-Day Race',
      assignedRole: item.assignedRole,
      finishRank:
        typeof summary.playerRank === 'number' && Number.isFinite(summary.playerRank)
          ? summary.playerRank
          : null,
      fieldSize:
        typeof summary.fieldSize === 'number' && Number.isFinite(summary.fieldSize)
          ? summary.fieldSize
          : null,
      dsGrade: summary.dsGrade ?? null,
      compliancePct:
        typeof summary.compliancePct === 'number' && Number.isFinite(summary.compliancePct)
          ? Math.round(summary.compliancePct)
          : null,
      xpEarned:
        typeof summary.xpEarned === 'number' && Number.isFinite(summary.xpEarned)
          ? Math.round(summary.xpEarned)
          : null,
      dsTrustDelta: null,
      isStageDebrief: false,
      isFastSimmed: Boolean(summary.isFastSimmed),
      sortOrder: summary.completedAt || seq++,
    });
  });

  // Reverse chronological (most recent first)
  entries.sort((a, b) => b.sortOrder - a.sortOrder);

  const gradedEntries = entries.filter((e) => e.dsGrade !== null);
  const complianceVals = entries
    .map((e) => e.compliancePct)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const avgCompliancePct =
    complianceVals.length > 0
      ? Math.round(complianceVals.reduce((s, v) => s + v, 0) / complianceVals.length)
      : null;

  const latestGrade = gradedEntries[0]?.dsGrade ?? null;
  let bestGrade: DsGrade | null = null;
  for (const e of gradedEntries) {
    if (!e.dsGrade) continue;
    if (!bestGrade || DS_GRADE_RANK[e.dsGrade] > DS_GRADE_RANK[bestGrade]) {
      bestGrade = e.dsGrade;
    }
  }

  return {
    entries,
    gradedCount: gradedEntries.length,
    avgCompliancePct,
    latestGrade,
    bestGrade,
  };
}

export function filterTeamRosterRows(
  rows: ReadonlyArray<TeamRosterRow>,
  searchQuery: string,
  phenotypeFilter: 'all' | CanonicalPhenotypeId
): TeamRosterRow[] {
  const q = searchQuery.trim().toLowerCase();
  return rows.filter((row) => {
    if (
      phenotypeFilter !== 'all' &&
      row.primaryPhenotypeId !== phenotypeFilter &&
      !row.matchedPhenotypeIds.includes(phenotypeFilter)
    ) {
      return false;
    }
    if (q.length > 0) {
      const hay = `${row.name} ${row.nationality} ${row.phenotype} ${row.primaryPhenotypeLabel}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function sortTeamRosterRows(
  rows: ReadonlyArray<TeamRosterRow>,
  sortKey: TeamRosterSortKey,
  sortDir: SortDirection
): TeamRosterRow[] {
  const dir = sortDir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case 'name':
        cmp = a.name.localeCompare(b.name);
        break;
      case 'phenotype':
        cmp = a.primaryPhenotypeLabel.localeCompare(b.primaryPhenotypeLabel);
        break;
      case 'age':
        cmp = a.age - b.age;
        break;
      case 'rating':
        cmp = a.rating - b.rating;
        break;
      case 'criticalPower':
        cmp = a.criticalPower - b.criticalPower;
        break;
      case 'wPerKg':
        cmp = a.wPerKg - b.wPerKg;
        break;
      case 'wPrimeKj':
        cmp = a.wPrimeKj - b.wPrimeKj;
        break;
      case 'maxSprintPower':
        cmp = a.maxSprintPower - b.maxSprintPower;
        break;
      case 'cda':
        cmp = a.cda - b.cda;
        break;
      case 'seasonPoints':
        cmp = a.seasonPoints - b.seasonPoints;
        break;
      case 'seasonWins':
        cmp = a.seasonWins - b.seasonWins;
        break;
    }
    if (cmp !== 0) return cmp * dir;
    return b.rating - a.rating || a.name.localeCompare(b.name);
  });
}

export function getDivisionLabelFromCareer(division: CareerSaveState['division']): TourDivision {
  return toTourDivision(division);
}
