/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Search,
  Shield,
  Users,
  X,
} from 'lucide-react';
import {
  buildDivisionTeamDirectory,
  buildTeamRosterRows,
  CANONICAL_PHENOTYPE_ORDER,
  computeSquadArchetypeBreakdown,
  computeTeamHierarchySummary,
  evaluateDsTrustMilestones,
  extractRecentDsRaceGrades,
  filterTeamRosterRows,
  formatTeamRoleLabel,
  getNextDsTrustMilestone,
  getStandingRoleDisplay,
  sortTeamRosterRows,
  type CanonicalPhenotypeId,
  type SortDirection,
  type TeamRosterRow,
  type TeamRosterSortKey,
} from '../career/careerTeamAnalytics.ts';
import type { DsGrade } from '../career/careerProgression.ts';
import type { CareerSaveState } from '../career/careerState.ts';
import { getCountryFlag } from '../game/roster.ts';
import { PHENOTYPE_RULES, type ProRiderDefinition } from '../game/rosterData.ts';
import type {
  SeasonRiderStanding,
  SeasonTeamStanding,
  TourDivision,
} from '../game/types.ts';
import { soundManager } from '../game/audio.ts';
import { HierarchyRangeBar, MiniTeamJerseySvg } from './CareerVisuals.tsx';

interface CareerTeamTabProps {
  career: CareerSaveState;
  tourDiv: TourDivision;
  liveRoster: ReadonlyArray<ProRiderDefinition>;
  riderStandings: ReadonlyArray<SeasonRiderStanding>;
  teamStandings: ReadonlyArray<SeasonTeamStanding>;
}

const GRADE_TEXT_COLOR: Record<DsGrade, string> = {
  S: 'text-[#FFD700]',
  A: 'text-emerald-300',
  B: 'text-[#00E5FF]',
  C: 'text-amber-300',
  D: 'text-red-400',
};

const DEFAULT_SORT_DIR: Record<TeamRosterSortKey, SortDirection> = {
  rating: 'desc',
  name: 'asc',
  age: 'asc',
  phenotype: 'asc',
  criticalPower: 'desc',
  wPerKg: 'desc',
  wPrimeKj: 'desc',
  maxSprintPower: 'desc',
  cda: 'asc',
  seasonPoints: 'desc',
  seasonWins: 'desc',
};

function formatOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export const CareerTeamTab: React.FC<CareerTeamTabProps> = ({
  career,
  tourDiv,
  liveRoster,
  riderStandings,
  teamStandings,
}) => {
  const [selectedTeamName, setSelectedTeamName] = useState<string>(career.currentTeam);
  const [sortKey, setSortKey] = useState<TeamRosterSortKey>('rating');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [phenotypeFilter, setPhenotypeFilter] = useState<'all' | CanonicalPhenotypeId>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [inspectedRiderId, setInspectedRiderId] = useState<string | null>(null);
  const [showAllPerkDetails, setShowAllPerkDetails] = useState<boolean>(false);

  // Keep default team synced when player changes teams via off-season contracts or loads another save
  useEffect(() => {
    setSelectedTeamName(career.currentTeam);
    setInspectedRiderId(null);
    setPhenotypeFilter('all');
    setSearchQuery('');
  }, [career.currentTeam, career.slotId]);

  // Close rider drawer on Escape key
  useEffect(() => {
    if (!inspectedRiderId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInspectedRiderId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectedRiderId]);

  const regenIdSet = useMemo(() => {
    const regens = career.worldRosterOverlay?.regens ?? [];
    return new Set(regens.map((r) => r.id));
  }, [career.worldRosterOverlay]);

  const directory = useMemo(
    () =>
      buildDivisionTeamDirectory({
        liveRoster,
        teamStandings,
        tourDiv,
        currentTeam: career.currentTeam,
      }),
    [liveRoster, teamStandings, tourDiv, career.currentTeam]
  );

  const activeTeamEntry = useMemo(
    () =>
      directory.find((d) => d.teamName === selectedTeamName) ??
      directory.find((d) => d.teamName === career.currentTeam) ??
      directory[0] ??
      null,
    [directory, selectedTeamName, career.currentTeam]
  );

  const resolvedTeamName = activeTeamEntry?.teamName ?? career.currentTeam;
  const isOwnTeam = resolvedTeamName === career.currentTeam;

  const squadRows = useMemo(
    () =>
      buildTeamRosterRows({
        liveRoster,
        teamName: resolvedTeamName,
        tourDiv,
        playerRiderId: career.playerRiderId,
        regenIds: regenIdSet,
        riderStandings,
      }),
    [liveRoster, resolvedTeamName, tourDiv, career.playerRiderId, regenIdSet, riderStandings]
  );

  // Always resolve the player's own TeamRosterRow so scouting rival riders can still compare vs player
  const playerRow = useMemo(() => {
    const ownRows = isOwnTeam
      ? squadRows
      : buildTeamRosterRows({
          liveRoster,
          teamName: career.currentTeam,
          tourDiv,
          playerRiderId: career.playerRiderId,
          regenIds: regenIdSet,
          riderStandings,
        });
    return ownRows.find((r) => r.isPlayer) ?? null;
  }, [
    isOwnTeam,
    squadRows,
    liveRoster,
    career.currentTeam,
    tourDiv,
    career.playerRiderId,
    regenIdSet,
    riderStandings,
  ]);

  const hierarchy = useMemo(
    () => computeTeamHierarchySummary(squadRows, career.playerRiderId),
    [squadRows, career.playerRiderId]
  );

  const archetypeBreakdown = useMemo(
    () => computeSquadArchetypeBreakdown(squadRows),
    [squadRows]
  );

  const dsMilestones = useMemo(
    () => evaluateDsTrustMilestones(career.dsTrust),
    [career.dsTrust]
  );
  const nextMilestone = useMemo(
    () => getNextDsTrustMilestone(career.dsTrust),
    [career.dsTrust]
  );
  const standingDisplay = useMemo(
    () => getStandingRoleDisplay(career.dsTrust),
    [career.dsTrust]
  );

  const dsGradeSummary = useMemo(
    () => extractRecentDsRaceGrades(career),
    [career]
  );

  const filteredAndSortedRows = useMemo(() => {
    const filtered = filterTeamRosterRows(squadRows, searchQuery, phenotypeFilter);
    return sortTeamRosterRows(filtered, sortKey, sortDir);
  }, [squadRows, searchQuery, phenotypeFilter, sortKey, sortDir]);

  const inspectedRider: TeamRosterRow | null = useMemo(
    () => (inspectedRiderId ? squadRows.find((r) => r.id === inspectedRiderId) ?? null : null),
    [inspectedRiderId, squadRows]
  );

  const handleSort = (nextKey: TeamRosterSortKey) => {
    soundManager.playClick();
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(nextKey);
      setSortDir(DEFAULT_SORT_DIR[nextKey]);
    }
  };

  const handleSelectTeam = (teamName: string) => {
    soundManager.playClick();
    setSelectedTeamName(teamName);
    setInspectedRiderId(null);
    setPhenotypeFilter('all');
    setSearchQuery('');
  };

  const handleResetFilters = () => {
    soundManager.playClick();
    setPhenotypeFilter('all');
    setSearchQuery('');
  };

  const renderSortIcon = (key: TeamRosterSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? (
      <ChevronUp className="w-3 h-3 inline-block ml-0.5 text-[#FFD700]" />
    ) : (
      <ChevronDown className="w-3 h-3 inline-block ml-0.5 text-[#FFD700]" />
    );
  };

  const unlockedMilestones = dsMilestones.filter((m) => m.unlocked);
  const unlockedCount = unlockedMilestones.length;

  return (
    <div data-testid="career-team-tab" className="space-y-4 font-outfit">
      {/* 1. Team Identity & Command Strip */}
      <section className="bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <MiniTeamJerseySvg
              primaryColor={activeTeamEntry?.palette.jersey ?? '#334155'}
              accentColor={activeTeamEntry?.palette.accent ?? '#0f172a'}
              className="w-11 h-11"
              title={`${resolvedTeamName} kit jersey`}
            />
            <div className="min-w-0">
              {isOwnTeam ? (
                <>
                  <h3 className="font-outfit text-base sm:text-lg font-bold text-[#FFD700] leading-tight">
                    Your Squad
                  </h3>
                  <div className="font-mono text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5 tabular-nums">
                    <span>
                      TIER {activeTeamEntry?.tier ?? career.currentTeamTier} ({activeTeamEntry?.tierLabel ?? 'WorldTeam'})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{squadRows.length} RIDERS</span>
                    {activeTeamEntry?.seasonRank !== null && activeTeamEntry?.seasonRank !== undefined && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-200">
                          RANK #{activeTeamEntry.seasonRank}
                        </span>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#00E5FF] flex flex-wrap items-center gap-1.5 tabular-nums">
                    <span>Scouting Rival</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      TIER {activeTeamEntry?.tier ?? career.currentTeamTier} ({activeTeamEntry?.tierLabel ?? 'WorldTeam'})
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{squadRows.length} RIDERS</span>
                  </div>
                  <h3 className="font-outfit text-base sm:text-lg font-bold text-white truncate leading-tight mt-0.5">
                    {resolvedTeamName}
                  </h3>
                </>
              )}
            </div>
          </div>

          {/* Rival Team Switcher Controls */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!isOwnTeam && (
              <button
                type="button"
                data-testid="team-back-to-own-btn"
                onClick={() => handleSelectTeam(career.currentTeam)}
                className="px-3 py-1.5 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-outfit text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                My Team
              </button>
            )}
            <label className="sr-only" htmlFor="career-team-scout-select">
              Select team to inspect
            </label>
            <select
              id="career-team-scout-select"
              data-testid="team-scout-switcher"
              value={resolvedTeamName}
              onChange={(e) => handleSelectTeam(e.target.value)}
              className="px-2.5 py-1.5 bg-[#121824] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white font-outfit text-xs outline-none max-w-[260px] cursor-pointer"
            >
              {directory.map((entry) => (
                <option key={entry.teamName} value={entry.teamName}>
                  {entry.isCurrentTeam ? '★ My Team — ' : `[${entry.tierShortTag}] `}
                  {entry.teamName} ({entry.avgRating.toFixed(1)})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Key Team Metrics Strip — Hero Numbers & Quiet Captions */}
        <div className="pt-3.5 border-t border-[#2C3B59] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-3">
          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Team Rank
            </div>
            <div className="font-mono text-xl font-bold text-[#FFD700] tabular-nums leading-tight mt-0.5">
              {activeTeamEntry?.seasonRank ? `#${activeTeamEntry.seasonRank}` : '—'}
            </div>
            <div className="font-mono text-[10px] text-slate-500 tabular-nums mt-0.5">
              {activeTeamEntry?.seasonPoints ?? 0} UCI pts
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Wins
            </div>
            <div className="font-mono text-xl font-bold text-white tabular-nums leading-tight mt-0.5">
              {activeTeamEntry?.seasonWins ?? 0}
            </div>
            <div className="font-mono text-[10px] text-slate-500 tabular-nums mt-0.5">
              {activeTeamEntry?.seasonPodiums ?? 0} podiums
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Squad Avg
            </div>
            <div className="font-mono text-xl font-bold text-[#00E5FF] tabular-nums leading-tight mt-0.5">
              {(activeTeamEntry?.avgRating ?? hierarchy.squadAvg.rating).toFixed(1)}
            </div>
            <div className="font-mono text-[10px] text-slate-500 tabular-nums mt-0.5">
              Top {(activeTeamEntry?.topRiderRating ?? 0).toFixed(1)} OVR
            </div>
          </div>

          <div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
              Aero Bonus
            </div>
            <div className="font-mono text-xl font-bold text-emerald-300 tabular-nums leading-tight mt-0.5">
              {(activeTeamEntry?.aeroBonus ?? 0) > 0
                ? `-${(activeTeamEntry?.aeroBonus ?? 0).toFixed(3)}`
                : '0.000'}
              <span className="text-[11px] font-normal text-emerald-200/70 ml-0.5">m²</span>
            </div>
            <div className="font-mono text-[10px] text-slate-500 mt-0.5">
              Tier {activeTeamEntry?.tier ?? career.currentTeamTier} equip.
            </div>
          </div>

          {isOwnTeam ? (
            <>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Contract
                </div>
                <div className="font-mono text-xl font-bold text-white tabular-nums leading-tight mt-0.5">
                  {career.contractYearsRemaining}
                  <span className="text-xs font-normal text-slate-400 ml-1">
                    {career.contractYearsRemaining === 1 ? 'yr' : 'yrs'}
                  </span>
                </div>
                <div className="font-outfit text-[11px] text-slate-500 mt-0.5">
                  {career.contractYearsRemaining <= 1
                    ? 'Expires off-season'
                    : 'Multi-year deal'}
                </div>
              </div>

              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Reputation
                </div>
                <div className="font-mono text-xl font-bold text-[#D8B4FE] tabular-nums leading-tight mt-0.5">
                  {career.reputation ?? 0}
                </div>
                <div className="font-outfit text-[11px] text-slate-500 mt-0.5 truncate">
                  {standingDisplay.label}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Avg Engine
                </div>
                <div className="font-mono text-xl font-bold text-white tabular-nums leading-tight mt-0.5">
                  {hierarchy.squadAvg.criticalPower}
                  <span className="text-xs font-normal text-slate-400 ml-0.5">W</span>
                </div>
                <div className="font-mono text-[10px] text-slate-500 tabular-nums mt-0.5">
                  {hierarchy.squadAvg.wPerKg.toFixed(2)} W/kg avg
                </div>
              </div>

              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  Avg Age
                </div>
                <div className="font-mono text-xl font-bold text-white tabular-nums leading-tight mt-0.5">
                  {hierarchy.squadAvg.age.toFixed(1)}
                  <span className="text-xs font-normal text-slate-400 ml-1">yrs</span>
                </div>
                <div className="font-outfit text-[11px] text-slate-500 mt-0.5">
                  Scout active
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2. DS Trust & Unlocked Perks + Team Hierarchy (Own Team Only) */}
      {isOwnTeam && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* Compact DS Trust & Team Perks Panel */}
          <section
            data-testid="team-ds-trust-panel"
            className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-4 flex flex-col justify-between space-y-4"
          >
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[#FFD700] shrink-0" />
                  <h4 className="font-outfit text-sm font-bold text-[#FFD700]">
                    DS Trust &amp; Team Perks
                  </h4>
                </div>
                <div className="flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-lg font-bold text-white">{career.dsTrust}</span>
                  <span className="text-xs text-slate-400">/ 100</span>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="font-outfit text-xs font-semibold text-[#00E5FF]">
                    {standingDisplay.label}
                  </span>
                </div>
              </div>

              {/* Segmented Trust Gauge */}
              <div>
                <div className="relative h-3.5 bg-[#121824] border border-[#2C3B59] overflow-hidden flex">
                  <div className="w-[40%] h-full border-r border-slate-500/70 bg-slate-700/20" />
                  <div className="w-[30%] h-full border-r border-slate-500/70 bg-cyan-700/15" />
                  <div className="w-[30%] h-full bg-amber-500/15" />
                  <div
                    className="absolute inset-y-0 left-0 bg-[#FFD700]/85 transition-opacity"
                    style={{ width: `${Math.min(100, Math.max(0, career.dsTrust))}%` }}
                  />
                </div>
                <div className="flex justify-between font-mono text-[10px] text-slate-400 mt-1 tabular-nums">
                  <span>0–39 Domestique</span>
                  <span>40–69 Co-Leader</span>
                  <span>70–100 Captain</span>
                </div>
              </div>

              {/* Highlighted Next Locked Milestone (only when below max) */}
              {nextMilestone ? (
                <div className="p-3 bg-[#121824] border border-amber-400/60 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300">
                      Next Unlock · {nextMilestone.milestone.threshold} Trust
                    </span>
                    <span className="font-mono text-[11px] font-bold text-[#FFD700] tabular-nums">
                      +{nextMilestone.pointsNeeded} needed
                    </span>
                  </div>
                  <div className="font-outfit text-sm font-bold text-white">
                    {nextMilestone.milestone.title}
                  </div>
                  <p className="font-outfit text-xs text-slate-300 leading-snug">
                    {nextMilestone.milestone.effect}
                  </p>
                </div>
              ) : (
                <div className="p-3 bg-[#121824] border border-emerald-400/50 flex items-center gap-2 text-xs text-emerald-300 font-semibold">
                  <Check className="w-4 h-4 shrink-0" />
                  All DS Trust thresholds unlocked — full Team Captain standing active.
                </div>
              )}

              {/* Compact Unlocked Perks Pill Badges */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400 tabular-nums">
                    Unlocked Perks ({unlockedCount}/{dsMilestones.length})
                  </span>
                  <button
                    type="button"
                    data-testid="team-toggle-perk-details"
                    onClick={() => {
                      soundManager.playClick();
                      setShowAllPerkDetails((prev) => !prev);
                    }}
                    className="font-outfit text-[11px] font-semibold text-[#00E5FF] hover:underline cursor-pointer"
                  >
                    {showAllPerkDetails ? 'Hide perk details' : 'Show all perk details'}
                  </button>
                </div>

                {unlockedMilestones.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {unlockedMilestones.map((m) => (
                      <span
                        key={m.threshold}
                        title={`${m.threshold} Trust — ${m.title}: ${m.effect}`}
                        className="px-2 py-1 bg-emerald-500/10 border border-emerald-400/40 text-emerald-200 text-[11px] font-outfit font-medium inline-flex items-center gap-1.5 cursor-help"
                      >
                        <span className="font-mono text-[10px] font-bold text-[#FFD700] tabular-nums">
                          {m.threshold}
                        </span>
                        <span>{m.title}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-slate-400">
                    Reach 15 DS Trust to unlock your first squad perk.
                  </div>
                )}

                {showAllPerkDetails && (
                  <div className="pt-2 border-t border-[#2C3B59] divide-y divide-[#2C3B59]/70">
                    {dsMilestones.map((m) => (
                      <div
                        key={m.threshold}
                        className="py-2 flex items-start justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`font-mono font-bold tabular-nums ${
                                m.unlocked ? 'text-[#FFD700]' : 'text-slate-400'
                              }`}
                            >
                              {m.threshold}
                            </span>
                            <span className="text-slate-600" aria-hidden="true">·</span>
                            <span className={m.unlocked ? 'text-white font-semibold' : 'text-slate-300'}>
                              {m.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 leading-snug mt-0.5">
                            {m.effect}
                          </p>
                        </div>
                        <span
                          className={`font-mono text-[10px] font-bold uppercase whitespace-nowrap shrink-0 mt-0.5 ${
                            m.unlocked ? 'text-emerald-300' : 'text-slate-500'
                          }`}
                        >
                          {m.unlocked ? 'Unlocked' : 'Locked'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Visual Team Hierarchy & Standing Panel */}
          <section
            data-testid="team-hierarchy-panel"
            className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-4 flex flex-col justify-between space-y-3"
          >
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h4 className="font-outfit text-sm font-bold text-[#00E5FF]">
                  Team Hierarchy &amp; Standing
                </h4>
                {hierarchy.playerRow && (
                  <span className="font-mono text-xs font-bold text-[#FFD700] tabular-nums whitespace-nowrap">
                    #{hierarchy.playerRow.squadRank} of {hierarchy.squadSize} Overall
                  </span>
                )}
              </div>

              {/* Compact legend */}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px] text-slate-400">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2 h-2 rounded-full bg-[#00E5FF]" aria-hidden="true" />
                  You
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-0.5 h-2.5 bg-slate-300/80" aria-hidden="true" />
                  Squad Avg
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-1 h-2.5 bg-[#FFD700]/75" aria-hidden="true" />
                  Leader Ceiling
                </span>
              </div>

              {hierarchy.categories.length > 0 && hierarchy.playerRow ? (
                <div className="divide-y divide-[#2C3B59]/70 border-t border-[#2C3B59]">
                  {hierarchy.categories.map((cat) => {
                    const leaderRow = squadRows.find((r) => r.name === cat.leaderName);
                    const vals = squadRows.map((r) => r[cat.key]);
                    const minVal = vals.length > 0 ? Math.min(...vals) : 0;
                    const maxVal = vals.length > 0 ? Math.max(...vals) : 1;
                    const avgVal =
                      vals.length > 0 ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
                    const playerVal = hierarchy.playerRow![cat.key];
                    const lowerIsBetter = cat.key === 'cda';

                    return (
                      <HierarchyRangeBar
                        key={cat.key}
                        label={cat.label}
                        playerRank={cat.playerRank}
                        squadSize={cat.squadSize}
                        playerValueText={cat.playerValueText}
                        squadAvgText={cat.squadAvgText}
                        deltaVsAvgText={cat.deltaVsAvgText}
                        isBetterThanAvg={cat.isBetterThanAvg}
                        leaderName={cat.leaderName}
                        leaderValueText={cat.leaderValueText}
                        isPlayerLeader={cat.isPlayerLeader}
                        minValue={minVal}
                        maxValue={maxVal}
                        avgValue={avgVal}
                        playerValue={playerVal}
                        lowerIsBetter={lowerIsBetter}
                        onInspectLeader={
                          !cat.isPlayerLeader && leaderRow
                            ? () => {
                                soundManager.playClick();
                                setInspectedRiderId(leaderRow.id);
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-slate-400">
                  Your rider profile is not currently listed on this squad roster.
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[#2C3B59] font-outfit text-[11px] text-slate-400">
              Top-3 course-fit and top-4 rating unlock earlier ProSeries and WorldTour race lobbies.
            </div>
          </section>
        </div>
      )}

      {/* 3. Sortable Squad Roster Table (Focal Anchor) */}
      <section
        data-testid="team-roster-section"
        className="bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#FFD700] shrink-0" />
              <h4 className="font-outfit text-sm font-bold text-[#FFD700]">
                Squad Roster{' '}
                <span className="font-mono text-xs font-semibold text-slate-400 tabular-nums">
                  ({filteredAndSortedRows.length}
                  {filteredAndSortedRows.length !== squadRows.length ? ` of ${squadRows.length}` : ''})
                </span>
              </h4>
            </div>
            <p className="font-outfit text-xs text-slate-400 mt-0.5">
              Click any column header to sort, or select a rider to inspect stats and compare head-to-head.
            </p>
          </div>

          {/* Search Input */}
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="team-roster-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search rider, nation, or type..."
              className="w-full pl-8 pr-7 py-1.5 bg-[#121824] border border-[#2C3B59] focus:border-[#00E5FF] text-xs text-white placeholder-slate-500 outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Interactive Phenotype Segmented Filter Bar */}
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="Filter squad by rider type"
        >
          <button
            type="button"
            data-testid="team-filter-all"
            onClick={() => {
              soundManager.playClick();
              setPhenotypeFilter('all');
            }}
            className={`px-2.5 py-1 text-[11px] border cursor-pointer transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              phenotypeFilter === 'all'
                ? 'bg-[#A855F7]/25 border-[#D8B4FE] text-white font-bold'
                : 'bg-[#121824] border-[#2C3B59] text-slate-400 hover:text-white'
            }`}
          >
            All ({squadRows.length})
          </button>
          {CANONICAL_PHENOTYPE_ORDER.map((id) => {
            const count = squadRows.filter(
              (r) => r.primaryPhenotypeId === id || r.matchedPhenotypeIds.includes(id)
            ).length;
            const label = PHENOTYPE_RULES[id]?.name ?? id;
            const active = phenotypeFilter === id;
            return (
              <button
                key={id}
                type="button"
                data-testid={`team-filter-${id}`}
                onClick={() => {
                  soundManager.playClick();
                  setPhenotypeFilter(id);
                }}
                className={`px-2.5 py-1 text-[11px] border cursor-pointer transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  active
                    ? 'bg-[#A855F7]/25 border-[#D8B4FE] text-white font-bold'
                    : count === 0
                      ? 'bg-[#121824]/60 border-[#2C3B59]/50 text-slate-500 hover:text-slate-300'
                      : 'bg-[#121824] border-[#2C3B59] text-slate-400 hover:text-white'
                }`}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>

        {/* Data Table */}
        <div className="overflow-x-auto border border-[#2C3B59] bg-[#121824]">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#141C2B] border-b border-[#2C3B59] font-mono text-[10px] uppercase text-slate-400 select-none">
                <th className="py-2 px-2.5 font-bold w-10 text-right">#</th>
                <th className="py-2 px-2.5 font-bold">
                  <button
                    type="button"
                    onClick={() => handleSort('name')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Rider{renderSortIcon('name')}
                  </button>
                </th>
                <th className="py-2 px-2.5 font-bold">
                  <button
                    type="button"
                    onClick={() => handleSort('phenotype')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Rider Type{renderSortIcon('phenotype')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('age')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Age{renderSortIcon('age')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    data-testid="team-sort-rating"
                    onClick={() => handleSort('rating')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    OVR{renderSortIcon('rating')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    data-testid="team-sort-cp"
                    onClick={() => handleSort('criticalPower')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    CP (W){renderSortIcon('criticalPower')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    data-testid="team-sort-wkg"
                    onClick={() => handleSort('wPerKg')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    W/kg{renderSortIcon('wPerKg')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('wPrimeKj')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    W&apos; (kJ){renderSortIcon('wPrimeKj')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    data-testid="team-sort-sprint"
                    onClick={() => handleSort('maxSprintPower')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Sprint{renderSortIcon('maxSprintPower')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('cda')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    CdA{renderSortIcon('cda')}
                  </button>
                </th>
                <th className="py-2 px-2 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('seasonPoints')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    UCI Pts{renderSortIcon('seasonPoints')}
                  </button>
                </th>
                <th className="py-2 px-2.5 font-bold text-right">
                  <button
                    type="button"
                    onClick={() => handleSort('seasonWins')}
                    className="hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    Wins{renderSortIcon('seasonWins')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#2C3B59]/60">
              {filteredAndSortedRows.map((row) => {
                const isSelected = inspectedRiderId === row.id;
                return (
                  <tr
                    key={row.id}
                    data-testid={`team-roster-row-${row.id}`}
                    tabIndex={0}
                    role="button"
                    aria-label={`Inspect ${row.name}`}
                    onClick={() => {
                      soundManager.playClick();
                      setInspectedRiderId(row.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        soundManager.playClick();
                        setInspectedRiderId(row.id);
                      }
                    }}
                    className={`cursor-pointer transition-colors focus:outline-none focus-visible:bg-[#222D44] ${
                      isSelected
                        ? 'bg-[#00E5FF]/15 text-white'
                        : row.isPlayer
                          ? 'bg-[#A855F7]/20 hover:bg-[#A855F7]/30 text-white'
                          : 'hover:bg-[#1B2438] text-slate-200'
                    }`}
                  >
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-400">
                      {row.squadRank}
                    </td>
                    <td className="py-2.5 px-2.5">
                      <div className="flex items-center gap-1.5 min-w-[150px] font-outfit">
                        <span aria-hidden="true">{getCountryFlag(row.nationality)}</span>
                        <span className={`truncate ${row.isPlayer ? 'font-bold text-[#FFD700]' : 'font-semibold text-white'}`}>
                          {row.name}
                        </span>
                        {row.isPlayer && (
                          <span className="font-mono text-[10px] text-[#D8B4FE] font-bold shrink-0">
                            · YOU
                          </span>
                        )}
                        {!row.isPlayer && row.isRegen && (
                          <span className="font-mono text-[10px] text-emerald-300 shrink-0">
                            · NEO
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 font-outfit text-slate-300 whitespace-nowrap">
                      {row.phenotype}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300">{row.age}</td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold text-[#FFD700]">
                      {row.rating.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-white">
                      {row.criticalPower}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[#00E5FF]">
                      {row.wPerKg.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-300">
                      {row.wPrimeKj.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200">
                      {row.maxSprintPower}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-emerald-300">
                      {row.cda.toFixed(3)}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-200">
                      {row.seasonPoints}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-mono tabular-nums text-slate-200">
                      {row.seasonWins}
                    </td>
                  </tr>
                );
              })}

              {filteredAndSortedRows.length === 0 && (
                <tr>
                  <td colSpan={12} className="py-8 px-4 text-center text-slate-400">
                    <div className="space-y-2">
                      <div>No riders match your current search or type filter.</div>
                      <button
                        type="button"
                        onClick={handleResetFilters}
                        className="px-3 py-1 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] text-white text-xs cursor-pointer"
                      >
                        Reset Filters
                      </button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Squad Archetype Balance & Recent DS Race Grades */}
      <div className={`grid grid-cols-1 ${isOwnTeam ? 'lg:grid-cols-12' : ''} gap-4 items-stretch`}>
        {/* Squad Archetype Balance & Strengths */}
        <section
          data-testid="team-archetype-panel"
          className={`${
            isOwnTeam ? 'lg:col-span-6' : ''
          } bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-4`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="font-outfit text-sm font-bold text-[#00E5FF]">
              Squad Archetype Balance
            </h4>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
              {archetypeBreakdown.totalRiders} riders
            </span>
          </div>

          <div className="space-y-2.5">
            {archetypeBreakdown.slices.map((slice) => (
              <div key={slice.id} className="space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-outfit text-slate-200 font-semibold">{slice.label}</span>
                  <span className="font-mono text-slate-400 tabular-nums text-[11px]">
                    <b className="text-white">{slice.primaryCount}</b> ({slice.sharePct}%)
                    {slice.topRiderName && (
                      <>
                        <span className="mx-1.5 text-slate-600" aria-hidden="true">·</span>
                        <span className="font-outfit">
                          Top: {slice.topRiderName}
                        </span>{' '}
                        <span>({slice.topRiderRating?.toFixed(1)})</span>
                      </>
                    )}
                  </span>
                </div>
                <div className="h-2 bg-[#121824] border border-[#2C3B59] overflow-hidden">
                  <div
                    className="h-full bg-[#00E5FF]/75"
                    style={{ width: `${Math.min(100, slice.sharePct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Squad Trait Leaders */}
          {archetypeBreakdown.traitLeaders.length > 0 && (
            <div className="pt-3 border-t border-[#2C3B59] space-y-1.5">
              <div className="font-mono text-[10px] text-slate-400 font-bold uppercase tracking-wider">
                Squad Trait Leaders
              </div>
              <div className="divide-y divide-[#2C3B59]/60">
                {archetypeBreakdown.traitLeaders.map((leader) => (
                  <div
                    key={leader.trait}
                    className="py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-outfit text-slate-400">{leader.trait}</span>
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setInspectedRiderId(leader.riderId);
                        }}
                        className={`font-outfit truncate hover:underline cursor-pointer ${
                          leader.isPlayer ? 'text-[#FFD700] font-bold' : 'text-white font-medium'
                        }`}
                      >
                        {leader.riderName}
                        {leader.isPlayer ? ' (You)' : ''}
                      </button>
                      <span className="font-mono text-[#00E5FF] font-bold tabular-nums shrink-0">
                        {leader.valueText}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {archetypeBreakdown.depthNotes.length > 0 && (
            <div className="pt-3 border-t border-[#2C3B59] space-y-1 font-outfit text-xs text-slate-300">
              {archetypeBreakdown.depthNotes.map((note, idx) => (
                <div key={idx}>{note}</div>
              ))}
            </div>
          )}
        </section>

        {/* Recent DS Race Grades & Compliance History (Own Team Only) */}
        {isOwnTeam && (
          <section
            data-testid="team-ds-grades-panel"
            className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-4 flex flex-col space-y-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="font-outfit text-sm font-bold text-[#FFD700]">
                Recent DS Grades &amp; Compliance
              </h4>
              <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                {career.seasonYear} Season
              </span>
            </div>

            {/* Summary KPIs */}
            <div className="grid grid-cols-3 gap-3 pb-3 border-b border-[#2C3B59]">
              <div>
                <div className="font-mono text-[10px] uppercase text-slate-400">Graded Races</div>
                <div className="font-mono text-lg font-bold text-white tabular-nums mt-0.5">
                  {dsGradeSummary.gradedCount}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase text-slate-400">Avg Compliance</div>
                <div className="font-mono text-lg font-bold text-[#00E5FF] tabular-nums mt-0.5">
                  {dsGradeSummary.avgCompliancePct !== null
                    ? `${dsGradeSummary.avgCompliancePct}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="font-mono text-[10px] uppercase text-slate-400">Best / Latest</div>
                <div className="font-mono text-lg font-bold tabular-nums mt-0.5">
                  <span
                    className={
                      dsGradeSummary.bestGrade
                        ? GRADE_TEXT_COLOR[dsGradeSummary.bestGrade]
                        : 'text-slate-400'
                    }
                  >
                    {dsGradeSummary.bestGrade ?? '—'}
                  </span>
                  <span className="text-slate-500 mx-1">/</span>
                  <span
                    className={
                      dsGradeSummary.latestGrade
                        ? GRADE_TEXT_COLOR[dsGradeSummary.latestGrade]
                        : 'text-slate-400'
                    }
                  >
                    {dsGradeSummary.latestGrade ?? '—'}
                  </span>
                </div>
              </div>
            </div>

            {/* Grade History Feed */}
            {dsGradeSummary.entries.length > 0 ? (
              <div className="divide-y divide-[#2C3B59]/70 max-h-[340px] overflow-y-auto cp-scrollbar pr-1">
                {dsGradeSummary.entries.map((entry) => (
                  <div
                    key={entry.id}
                    className="py-2.5 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-outfit text-white font-semibold truncate">
                        {entry.eventName}
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                        <span className="font-outfit">{formatTeamRoleLabel(entry.assignedRole)}</span>
                        {entry.finishRank !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-slate-200 tabular-nums">
                              {formatOrdinal(entry.finishRank)}
                              {entry.fieldSize ? ` / ${entry.fieldSize}` : ''}
                            </span>
                          </>
                        )}
                        {entry.compliancePct !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{entry.compliancePct}% comp.</span>
                          </>
                        )}
                        {entry.xpEarned !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[#00E5FF] tabular-nums">+{entry.xpEarned} XP</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0 font-mono tabular-nums">
                      <div
                        className={`text-sm font-bold leading-tight ${
                          entry.dsGrade ? GRADE_TEXT_COLOR[entry.dsGrade] : 'text-slate-500'
                        }`}
                      >
                        {entry.dsGrade ?? 'N/A'}
                      </div>
                      {entry.dsTrustDelta !== null && (
                        <div
                          className={`text-[10px] font-bold mt-0.5 ${
                            entry.dsTrustDelta > 0
                              ? 'text-emerald-300'
                              : entry.dsTrustDelta < 0
                                ? 'text-red-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {entry.dsTrustDelta > 0 ? '+' : ''}
                          {entry.dsTrustDelta} Trust
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center py-10 text-center space-y-1.5 font-outfit text-xs text-slate-400">
                <div className="text-slate-200 font-semibold">No DS race grades recorded yet</div>
                <p className="max-w-xs text-[11px] leading-relaxed">
                  Complete a race or stage from the Calendar tab to receive your DS execution grade, tactical compliance score, and trust progression.
                </p>
              </div>
            )}
          </section>
        )}
      </div>

      {/* 5. Click-to-Inspect Rider Comparison Drawer */}
      {inspectedRider && (
        <div
          data-testid="team-rider-inspector-drawer"
          className="fixed inset-0 z-[70] bg-[#070B14]/75 flex justify-end"
          onClick={() => setInspectedRiderId(null)}
        >
          <aside
            className="w-full max-w-md h-full bg-[#121824] border-l-2 border-[#00E5FF] p-5 overflow-y-auto cp-scrollbar space-y-4 font-outfit shadow-[-8px_0_24px_rgba(0,0,0,0.6)]"
            onClick={(e) => e.stopPropagation()}
            aria-label={`${inspectedRider.name} rider details`}
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#2C3B59]">
              <div className="min-w-0">
                <div className="font-mono text-[10px] uppercase text-slate-400 flex flex-wrap items-center gap-1.5">
                  <span className="text-[#FFD700] font-bold tabular-nums">
                    #{inspectedRider.squadRank} ON SQUAD
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{inspectedRider.phenotype}</span>
                  {inspectedRider.isPlayer && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#D8B4FE] font-bold">YOUR RIDER</span>
                    </>
                  )}
                </div>
                <h3 className="font-outfit text-lg font-bold text-white mt-1 break-words">
                  {getCountryFlag(inspectedRider.nationality)} {inspectedRider.name}
                </h3>
                <div className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">
                  {inspectedRider.team} · Age {inspectedRider.age} · {inspectedRider.heightCm} cm ·{' '}
                  {inspectedRider.weightKg.toFixed(1)} kg
                </div>
              </div>
              <button
                type="button"
                data-testid="team-rider-inspector-close"
                aria-label="Close rider details"
                onClick={() => {
                  soundManager.playClick();
                  setInspectedRiderId(null);
                }}
                className="p-1.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#2C3B59] text-slate-300 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Tactical Tendency */}
            <div className="space-y-1">
              <div className="font-mono text-[10px] tracking-wider text-slate-400 uppercase font-bold">
                Racing Style &amp; Tendency
              </div>
              {inspectedRider.tendencies.map((t, i) => (
                <p key={i} className="font-outfit text-xs text-slate-200 leading-relaxed">
                  {t}
                </p>
              ))}
            </div>

            {/* Core Stats & Head-to-Head Comparison */}
            <div className="pt-3 border-t border-[#2C3B59] space-y-2">
              <div className="flex items-center justify-between font-mono text-[10px] tracking-wider uppercase font-bold">
                <span className="text-[#00E5FF]">
                  {inspectedRider.isPlayer
                    ? 'Core Stats vs. Squad Avg'
                    : 'Head-to-Head vs. You'}
                </span>
                <span className="text-slate-400">
                  {inspectedRider.isPlayer ? 'You / Avg' : 'Stat / Delta'}
                </span>
              </div>

              <div className="divide-y divide-[#2C3B59]/70 border-y border-[#2C3B59] text-xs">
                {(() => {
                  const ref = inspectedRider.isPlayer
                    ? {
                        rating: hierarchy.squadAvg.rating,
                        criticalPower: hierarchy.squadAvg.criticalPower,
                        wPerKg: hierarchy.squadAvg.wPerKg,
                        wPrimeKj: hierarchy.squadAvg.wPrimeKj,
                        maxSprintPower: hierarchy.squadAvg.maxSprintPower,
                        fiveMinutePower: inspectedRider.fiveMinutePower,
                        cda: hierarchy.squadAvg.cda,
                      }
                    : playerRow;

                  const metrics: Array<{
                    label: string;
                    valText: string;
                    delta: number | null;
                    deltaText: string;
                    lowerIsBetter?: boolean;
                  }> = [
                    {
                      label: 'Overall Rating',
                      valText: inspectedRider.rating.toFixed(1),
                      delta: ref ? inspectedRider.rating - ref.rating : null,
                      deltaText: ref
                        ? `${inspectedRider.rating - ref.rating >= 0 ? '+' : ''}${(
                            inspectedRider.rating - ref.rating
                          ).toFixed(1)}`
                        : '—',
                    },
                    {
                      label: 'Critical Power (CP)',
                      valText: `${inspectedRider.criticalPower} W`,
                      delta: ref ? inspectedRider.criticalPower - ref.criticalPower : null,
                      deltaText: ref
                        ? `${inspectedRider.criticalPower - ref.criticalPower >= 0 ? '+' : ''}${Math.round(
                            inspectedRider.criticalPower - ref.criticalPower
                          )} W`
                        : '—',
                    },
                    {
                      label: 'Power-to-Weight',
                      valText: `${inspectedRider.wPerKg.toFixed(2)} W/kg`,
                      delta: ref ? inspectedRider.wPerKg - ref.wPerKg : null,
                      deltaText: ref
                        ? `${inspectedRider.wPerKg - ref.wPerKg >= 0 ? '+' : ''}${(
                            inspectedRider.wPerKg - ref.wPerKg
                          ).toFixed(2)} W/kg`
                        : '—',
                    },
                    {
                      label: "W' Capacity",
                      valText: `${inspectedRider.wPrimeKj.toFixed(1)} kJ`,
                      delta: ref ? inspectedRider.wPrimeKj - ref.wPrimeKj : null,
                      deltaText: ref
                        ? `${inspectedRider.wPrimeKj - ref.wPrimeKj >= 0 ? '+' : ''}${(
                            inspectedRider.wPrimeKj - ref.wPrimeKj
                          ).toFixed(1)} kJ`
                        : '—',
                    },
                    {
                      label: 'Max Sprint Power',
                      valText: `${inspectedRider.maxSprintPower} W`,
                      delta: ref ? inspectedRider.maxSprintPower - ref.maxSprintPower : null,
                      deltaText: ref
                        ? `${inspectedRider.maxSprintPower - ref.maxSprintPower >= 0 ? '+' : ''}${Math.round(
                            inspectedRider.maxSprintPower - ref.maxSprintPower
                          )} W`
                        : '—',
                    },
                    {
                      label: '5-Min Power',
                      valText: `${Math.round(inspectedRider.fiveMinutePower)} W`,
                      delta:
                        !inspectedRider.isPlayer && playerRow
                          ? inspectedRider.fiveMinutePower - playerRow.fiveMinutePower
                          : null,
                      deltaText:
                        !inspectedRider.isPlayer && playerRow
                          ? `${
                              inspectedRider.fiveMinutePower - playerRow.fiveMinutePower >= 0
                                ? '+'
                                : ''
                            }${Math.round(
                              inspectedRider.fiveMinutePower - playerRow.fiveMinutePower
                            )} W`
                          : '—',
                    },
                    {
                      label: 'Aerodynamics (CdA)',
                      valText: `${inspectedRider.cda.toFixed(3)} m²`,
                      delta: ref ? inspectedRider.cda - ref.cda : null,
                      deltaText: ref
                        ? `${inspectedRider.cda - ref.cda >= 0 ? '+' : ''}${(
                            inspectedRider.cda - ref.cda
                          ).toFixed(3)} m²`
                        : '—',
                      lowerIsBetter: true,
                    },
                  ];

                  return metrics.map((m) => {
                    const isRiderAhead =
                      m.delta !== null &&
                      Math.abs(m.delta) > 0.0005 &&
                      (m.lowerIsBetter ? m.delta < 0 : m.delta > 0);
                    const isRiderBehind =
                      m.delta !== null &&
                      Math.abs(m.delta) > 0.0005 &&
                      (m.lowerIsBetter ? m.delta > 0 : m.delta < 0);

                    // When comparing a teammate/rival vs player, show emerald when YOU are ahead, amber when THEY are ahead.
                    // When inspecting yourself vs squad avg, show emerald when YOU are above squad avg.
                    const deltaColor =
                      m.delta === null || Math.abs(m.delta) <= 0.0005
                        ? 'text-slate-400'
                        : inspectedRider.isPlayer
                          ? isRiderAhead
                            ? 'text-emerald-300'
                            : 'text-amber-300'
                          : isRiderBehind
                            ? 'text-emerald-300'
                            : 'text-amber-300';

                    return (
                      <div key={m.label} className="py-2 flex items-center justify-between gap-2">
                        <span className="font-outfit text-slate-300">{m.label}</span>
                        <div className="flex items-center gap-3 font-mono tabular-nums">
                          <span className="text-white font-bold">{m.valText}</span>
                          <span className={`w-24 text-right font-bold ${deltaColor}`}>
                            {m.deltaText}
                          </span>
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
              {!inspectedRider.isPlayer && (
                <div className="font-outfit text-[11px] text-slate-400">
                  Delta shows {inspectedRider.name} minus your current stats (lower CdA is more aerodynamic).
                </div>
              )}
            </div>

            {/* Season Results Breakdown */}
            <div className="pt-3 border-t border-[#2C3B59] space-y-2">
              <div className="font-mono text-[10px] tracking-wider text-[#FFD700] uppercase font-bold">
                {career.seasonYear} Season Record
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="font-mono text-[10px] uppercase text-slate-400">UCI Pts</div>
                  <div className="font-mono text-base font-bold text-[#00E5FF] tabular-nums mt-0.5">
                    {inspectedRider.seasonPoints}
                  </div>
                </div>
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="font-mono text-[10px] uppercase text-slate-400">Wins</div>
                  <div className="font-mono text-base font-bold text-[#FFD700] tabular-nums mt-0.5">
                    {inspectedRider.seasonWins}
                  </div>
                </div>
                <div className="p-2.5 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="font-mono text-[10px] uppercase text-slate-400">Podiums</div>
                  <div className="font-mono text-base font-bold text-white tabular-nums mt-0.5">
                    {inspectedRider.podiums}
                  </div>
                </div>
              </div>
              <div className="font-mono text-[11px] text-slate-300 flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                <span>Events: {inspectedRider.eventsEntered}</span>
                <span>GC: {inspectedRider.gcWins}</span>
                <span>Monuments: {inspectedRider.monumentWins}</span>
                <span>Classics: {inspectedRider.classicWins}</span>
                <span>Stages: {inspectedRider.stageWins}</span>
                {(inspectedRider.sprintJerseys > 0 || inspectedRider.komJerseys > 0) && (
                  <span>
                    Jerseys: {inspectedRider.sprintJerseys} Sprint · {inspectedRider.komJerseys} KOM
                  </span>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
