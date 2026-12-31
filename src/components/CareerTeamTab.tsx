/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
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

  const unlockedCount = dsMilestones.filter((m) => m.unlocked).length;

  return (
    <div data-testid="career-team-tab" className="space-y-4">
      {/* 1. Team Identity & Command Strip */}
      <section className="bg-[#1A2234] border-2 border-[#2C3B59] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-11 h-11 border-2 border-white/80 shrink-0 relative overflow-hidden"
              style={{ backgroundColor: activeTeamEntry?.palette.jersey ?? '#334155' }}
              aria-hidden="true"
            >
              <div
                className="absolute inset-x-0 bottom-0 h-3"
                style={{ backgroundColor: activeTeamEntry?.palette.accent ?? '#0f172a' }}
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                <span className={isOwnTeam ? 'text-[#FFD700] font-bold' : 'text-[#00E5FF] font-bold'}>
                  {isOwnTeam ? 'Your Squad' : 'Scouting Rival Team'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Tier {activeTeamEntry?.tier ?? career.currentTeamTier} ({activeTeamEntry?.tierLabel ?? 'WorldTeam'})
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{squadRows.length} Riders</span>
                {activeTeamEntry?.seasonRank !== null && activeTeamEntry?.seasonRank !== undefined && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-200 tabular-nums">
                      Division Rank #{activeTeamEntry.seasonRank}
                    </span>
                  </>
                )}
              </div>
              <h3 className="font-pixel text-sm sm:text-base text-white truncate mt-0.5">
                {resolvedTeamName}
              </h3>
            </div>
          </div>

          {/* Rival Team Switcher Controls */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!isOwnTeam && (
              <button
                type="button"
                data-testid="team-back-to-own-btn"
                onClick={() => handleSelectTeam(career.currentTeam)}
                className="px-3 py-1.5 bg-[#FFD700] hover:bg-[#ffe13d] border-2 border-[#FFF3A0] text-[#121824] font-pixel text-[9px] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3 h-3" />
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
              className="px-2.5 py-1.5 bg-[#121824] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-xs outline-none max-w-[260px] cursor-pointer"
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

        {/* Key Team Metrics Strip */}
        <div className="pt-3 border-t border-[#2C3B59] grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <div>
            <div className="text-[10px] text-slate-400">Team Standing</div>
            <div className="text-sm font-bold text-[#FFD700] tabular-nums mt-0.5">
              {activeTeamEntry?.seasonRank ? `#${activeTeamEntry.seasonRank}` : 'Unranked'}
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums">
              {activeTeamEntry?.seasonPoints ?? 0} UCI pts
            </div>
          </div>

          <div>
            <div className="text-[10px] text-slate-400">Season Results</div>
            <div className="text-sm font-bold text-white tabular-nums mt-0.5">
              {activeTeamEntry?.seasonWins ?? 0} Wins
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums">
              {activeTeamEntry?.seasonPodiums ?? 0} Podiums
            </div>
          </div>

          <div>
            <div className="text-[10px] text-slate-400">Squad Strength</div>
            <div className="text-sm font-bold text-[#00E5FF] tabular-nums mt-0.5">
              {(activeTeamEntry?.avgRating ?? hierarchy.squadAvg.rating).toFixed(1)} avg
            </div>
            <div className="text-[10px] text-slate-400 tabular-nums">
              Top: {(activeTeamEntry?.topRiderRating ?? 0).toFixed(1)}
            </div>
          </div>

          <div>
            <div className="text-[10px] text-slate-400">Team Aero Bonus</div>
            <div className="text-sm font-bold text-emerald-300 tabular-nums mt-0.5">
              {(activeTeamEntry?.aeroBonus ?? 0) > 0
                ? `-${(activeTeamEntry?.aeroBonus ?? 0).toFixed(3)} m²`
                : '0.000 m²'}
            </div>
            <div className="text-[10px] text-slate-400">
              Tier {activeTeamEntry?.tier ?? career.currentTeamTier} Equipment
            </div>
          </div>

          {isOwnTeam ? (
            <>
              <div>
                <div className="text-[10px] text-slate-400">Your Contract</div>
                <div className="text-sm font-bold text-white tabular-nums mt-0.5">
                  {career.contractYearsRemaining}{' '}
                  {career.contractYearsRemaining === 1 ? 'Season Left' : 'Seasons Left'}
                </div>
                <div className="text-[10px] text-slate-400">
                  {career.contractYearsRemaining <= 1
                    ? 'Contract expires off-season'
                    : 'Multi-year deal active'}
                </div>
              </div>

              <div>
                <div className="text-[10px] text-slate-400">Reputation / Standing</div>
                <div className="text-sm font-bold text-[#D8B4FE] tabular-nums mt-0.5">
                  {career.reputation ?? 0} Rep
                </div>
                <div className="text-[10px] text-slate-400">
                  {standingDisplay.label}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-[10px] text-slate-400">Avg Engine (CP)</div>
                <div className="text-sm font-bold text-white tabular-nums mt-0.5">
                  {hierarchy.squadAvg.criticalPower} W
                </div>
                <div className="text-[10px] text-slate-400 tabular-nums">
                  {hierarchy.squadAvg.wPerKg.toFixed(2)} W/kg avg
                </div>
              </div>

              <div>
                <div className="text-[10px] text-slate-400">Average Age</div>
                <div className="text-sm font-bold text-white tabular-nums mt-0.5">
                  {hierarchy.squadAvg.age.toFixed(1)} yrs
                </div>
                <div className="text-[10px] text-slate-400">
                  Scout Comparison Active
                </div>
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2. DS Trust & Unlocked Perks + Team Hierarchy (Own Team Only) */}
      {isOwnTeam && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* DS Trust & Perks Panel */}
          <section
            data-testid="team-ds-trust-panel"
            className="lg:col-span-7 bg-[#1A2234] border-2 border-[#2C3B59] p-4 flex flex-col justify-between space-y-3"
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-[#FFD700] shrink-0" />
                  <h4 className="font-pixel text-[11px] text-[#FFD700]">
                    DS TRUST &amp; TEAM PERKS
                  </h4>
                </div>
                <div className="text-xs text-slate-300 tabular-nums">
                  <span className="font-bold text-white">{career.dsTrust} / 100</span>
                  <span className="mx-1.5 text-slate-500" aria-hidden="true">·</span>
                  <span className="text-[#00E5FF] font-bold">{standingDisplay.label}</span>
                  <span className="mx-1.5 text-slate-500" aria-hidden="true">·</span>
                  <span className="text-slate-400">{unlockedCount}/{dsMilestones.length} unlocked</span>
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
                <div className="flex justify-between text-[10px] text-slate-400 mt-1 tabular-nums">
                  <span>0–39 Domestique</span>
                  <span>40–69 Co-Leader</span>
                  <span>70–100 Team Captain</span>
                </div>
              </div>

              {/* Next Unlock Callout */}
              <div className="px-3 py-2 bg-[#121824] border border-[#2C3B59] text-xs flex flex-wrap items-center justify-between gap-2">
                {nextMilestone ? (
                  <>
                    <span className="text-slate-300">
                      Next unlock at{' '}
                      <b className="text-[#FFD700] tabular-nums">{nextMilestone.milestone.threshold} Trust</b>:{' '}
                      <b className="text-white">{nextMilestone.milestone.title}</b>
                    </span>
                    <span className="text-amber-300 font-bold tabular-nums whitespace-nowrap">
                      +{nextMilestone.pointsNeeded} trust needed
                    </span>
                  </>
                ) : (
                  <span className="text-emerald-300 font-bold">
                    All DS Trust thresholds unlocked — full Team Captain standing active.
                  </span>
                )}
              </div>

              {/* Milestone Table */}
              <div className="divide-y divide-[#2C3B59]/70 border-t border-[#2C3B59]">
                {dsMilestones.map((m) => (
                  <div
                    key={m.threshold}
                    className="py-2 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`font-bold tabular-nums ${
                            m.unlocked ? 'text-[#FFD700]' : 'text-slate-400'
                          }`}
                        >
                          {m.threshold}
                        </span>
                        <span className="text-slate-500" aria-hidden="true">·</span>
                        <span className={m.unlocked ? 'text-white font-bold' : 'text-slate-300'}>
                          {m.title}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-snug mt-0.5">
                        {m.effect}
                      </p>
                    </div>
                    <span
                      className={`text-[10px] font-bold whitespace-nowrap shrink-0 mt-0.5 ${
                        m.unlocked ? 'text-emerald-300' : 'text-slate-500'
                      }`}
                    >
                      {m.unlocked ? 'Unlocked' : 'Locked'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Team Hierarchy & Player Comparison Panel */}
          <section
            data-testid="team-hierarchy-panel"
            className="lg:col-span-5 bg-[#1A2234] border-2 border-[#2C3B59] p-4 flex flex-col justify-between space-y-3"
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-pixel text-[11px] text-[#00E5FF]">
                  TEAM HIERARCHY &amp; STANDING
                </h4>
                {hierarchy.playerRow && (
                  <span className="text-xs font-bold text-[#FFD700] tabular-nums whitespace-nowrap">
                    #{hierarchy.playerRow.squadRank} of {hierarchy.squadSize} Overall
                  </span>
                )}
              </div>

              <p className="text-[11px] text-slate-400 leading-snug">
                Your current rank inside {career.currentTeam} across core physiological and aerodynamic benchmarks.
              </p>

              {hierarchy.categories.length > 0 ? (
                <div className="divide-y divide-[#2C3B59]/70 border-t border-[#2C3B59]">
                  {hierarchy.categories.map((cat) => {
                    const leaderRow = squadRows.find((r) => r.name === cat.leaderName);
                    return (
                      <div key={cat.key} className="py-2.5 space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-200 font-bold">{cat.label}</span>
                          <span className="tabular-nums">
                            <b
                              className={
                                cat.playerRank === 1
                                  ? 'text-[#FFD700]'
                                  : cat.playerRank <= 3
                                    ? 'text-[#00E5FF]'
                                    : 'text-white'
                              }
                            >
                              {formatOrdinal(cat.playerRank)}
                            </b>
                            <span className="text-slate-400"> / {cat.squadSize}</span>
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
                          <span>
                            You: <b className="text-white">{cat.playerValueText}</b>
                            <span className="mx-1.5 text-slate-500" aria-hidden="true">·</span>
                            <span className="text-slate-400">Avg {cat.squadAvgText}</span>
                          </span>
                          <span
                            className={
                              cat.isBetterThanAvg ? 'text-emerald-300 font-bold' : 'text-amber-300'
                            }
                          >
                            {cat.deltaVsAvgText}
                          </span>
                        </div>

                        <div className="text-[10px] text-slate-400 flex items-center justify-between gap-2">
                          <span>
                            Squad leader:{' '}
                            {cat.isPlayerLeader ? (
                              <b className="text-[#FFD700]">You</b>
                            ) : leaderRow ? (
                              <button
                                type="button"
                                onClick={() => {
                                  soundManager.playClick();
                                  setInspectedRiderId(leaderRow.id);
                                }}
                                className="text-[#00E5FF] hover:underline cursor-pointer"
                              >
                                {cat.leaderName}
                              </button>
                            ) : (
                              <span className="text-slate-200">{cat.leaderName}</span>
                            )}
                          </span>
                          <span className="tabular-nums text-slate-300">
                            {cat.leaderValueText}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-slate-400">
                  Your rider profile is not currently listed on this squad roster.
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[#2C3B59] text-[10px] text-slate-400">
              Tip: Top-3 course-fit and top-4 rating on your team unlock earlier ProSeries and WorldTour race lobbies.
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
              <h4 className="font-pixel text-[11px] text-[#FFD700]">
                SQUAD ROSTER ({filteredAndSortedRows.length}
                {filteredAndSortedRows.length !== squadRows.length ? ` OF ${squadRows.length}` : ''})
              </h4>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Click any column header to sort, or select any rider to inspect stats and compare head-to-head against you.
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
          <table className="w-full text-left border-collapse text-xs tabular-nums">
            <thead>
              <tr className="bg-[#141C2B] border-b border-[#2C3B59] text-[10px] text-slate-400 select-none">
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
                    <td className="py-2.5 px-2.5 text-right text-slate-400">
                      {row.squadRank}
                    </td>
                    <td className="py-2.5 px-2.5">
                      <div className="flex items-center gap-1.5 min-w-[150px]">
                        <span aria-hidden="true">{getCountryFlag(row.nationality)}</span>
                        <span className={`truncate ${row.isPlayer ? 'font-bold text-[#FFD700]' : 'font-bold text-white'}`}>
                          {row.name}
                        </span>
                        {row.isPlayer && (
                          <span className="text-[10px] text-[#D8B4FE] font-bold shrink-0">
                            · You
                          </span>
                        )}
                        {!row.isPlayer && row.isRegen && (
                          <span className="text-[10px] text-emerald-300 shrink-0">
                            · Neo-Pro
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 text-slate-300 whitespace-nowrap">
                      {row.phenotype}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-300">{row.age}</td>
                    <td className="py-2.5 px-2 text-right font-bold text-[#FFD700]">
                      {row.rating.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-white">
                      {row.criticalPower}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#00E5FF]">
                      {row.wPerKg.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-300">
                      {row.wPrimeKj.toFixed(1)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-200">
                      {row.maxSprintPower}
                    </td>
                    <td className="py-2.5 px-2 text-right text-emerald-300">
                      {row.cda.toFixed(3)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-200">
                      {row.seasonPoints}
                    </td>
                    <td className="py-2.5 px-2.5 text-right text-slate-200">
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
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-pixel text-[11px] text-[#00E5FF]">
              SQUAD ARCHETYPE BALANCE
            </h4>
            <span className="text-[11px] text-slate-400 tabular-nums">
              {archetypeBreakdown.totalRiders} active riders
            </span>
          </div>

          <div className="space-y-2.5">
            {archetypeBreakdown.slices.map((slice) => (
              <div key={slice.id} className="space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-200 font-bold">{slice.label}</span>
                  <span className="text-slate-400 tabular-nums text-[11px]">
                    <b className="text-white">{slice.primaryCount}</b> ({slice.sharePct}%)
                    {slice.topRiderName && (
                      <>
                        <span className="mx-1.5 text-slate-600" aria-hidden="true">·</span>
                        <span>
                          Top: {slice.topRiderName} ({slice.topRiderRating?.toFixed(1)})
                        </span>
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
              <div className="text-[10px] text-slate-400 font-bold uppercase">
                Squad Trait Leaders
              </div>
              <div className="divide-y divide-[#2C3B59]/60">
                {archetypeBreakdown.traitLeaders.map((leader) => (
                  <div
                    key={leader.trait}
                    className="py-1.5 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="text-slate-400">{leader.trait}</span>
                    <div className="flex items-center gap-2 min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setInspectedRiderId(leader.riderId);
                        }}
                        className={`truncate hover:underline cursor-pointer ${
                          leader.isPlayer ? 'text-[#FFD700] font-bold' : 'text-white'
                        }`}
                      >
                        {leader.riderName}
                        {leader.isPlayer ? ' (You)' : ''}
                      </button>
                      <span className="text-[#00E5FF] font-bold tabular-nums shrink-0">
                        {leader.valueText}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {archetypeBreakdown.depthNotes.length > 0 && (
            <div className="pt-3 border-t border-[#2C3B59] space-y-1 text-[11px] text-slate-300">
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-pixel text-[11px] text-[#FFD700]">
                RECENT DS GRADES &amp; COMPLIANCE
              </h4>
              <span className="text-[11px] text-slate-400 tabular-nums">
                {career.seasonYear} Season
              </span>
            </div>

            {/* Summary KPIs */}
            <div className="grid grid-cols-3 gap-3 pb-3 border-b border-[#2C3B59] text-xs">
              <div>
                <div className="text-[10px] text-slate-400">Graded Races</div>
                <div className="text-sm font-bold text-white tabular-nums mt-0.5">
                  {dsGradeSummary.gradedCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Avg Compliance</div>
                <div className="text-sm font-bold text-[#00E5FF] tabular-nums mt-0.5">
                  {dsGradeSummary.avgCompliancePct !== null
                    ? `${dsGradeSummary.avgCompliancePct}%`
                    : '—'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">Best / Latest</div>
                <div className="text-sm font-bold tabular-nums mt-0.5">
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
                      <div className="text-white font-bold truncate">
                        {entry.eventName}
                      </div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5 tabular-nums">
                        <span>{formatTeamRoleLabel(entry.assignedRole)}</span>
                        {entry.finishRank !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-200">
                              Finished {formatOrdinal(entry.finishRank)}
                              {entry.fieldSize ? ` / ${entry.fieldSize}` : ''}
                            </span>
                          </>
                        )}
                        {entry.compliancePct !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{entry.compliancePct}% compliance</span>
                          </>
                        )}
                        {entry.xpEarned !== null && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#00E5FF]">+{entry.xpEarned} XP</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0 tabular-nums">
                      <div
                        className={`font-pixel text-xs font-bold ${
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
              <div className="flex-1 flex flex-col items-center justify-center py-10 text-center space-y-1.5 text-xs text-slate-400">
                <div className="text-slate-200 font-bold">No DS race grades recorded yet</div>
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
            className="w-full max-w-md h-full bg-[#121824] border-l-2 border-[#00E5FF] p-5 overflow-y-auto cp-scrollbar space-y-4 font-mono shadow-[-8px_0_24px_rgba(0,0,0,0.6)]"
            onClick={(e) => e.stopPropagation()}
            aria-label={`${inspectedRider.name} rider details`}
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#2C3B59]">
              <div className="min-w-0">
                <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-1.5">
                  <span className="text-[#FFD700] font-bold tabular-nums">
                    #{inspectedRider.squadRank} on Squad
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{inspectedRider.phenotype}</span>
                  {inspectedRider.isPlayer && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[#D8B4FE] font-bold">Your Rider</span>
                    </>
                  )}
                </div>
                <h3 className="font-pixel text-sm text-white mt-1 break-words">
                  {getCountryFlag(inspectedRider.nationality)} {inspectedRider.name}
                </h3>
                <div className="text-xs text-slate-400 mt-0.5 tabular-nums">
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
              <div className="text-[10px] text-slate-400 uppercase font-bold">
                Racing Style &amp; Tendency
              </div>
              {inspectedRider.tendencies.map((t, i) => (
                <p key={i} className="text-xs text-slate-200 leading-relaxed">
                  {t}
                </p>
              ))}
            </div>

            {/* Core Stats & Head-to-Head Comparison */}
            <div className="pt-3 border-t border-[#2C3B59] space-y-2">
              <div className="flex items-center justify-between text-[10px] uppercase font-bold">
                <span className="text-[#00E5FF]">
                  {inspectedRider.isPlayer
                    ? 'Core Stats vs. Squad Avg'
                    : 'Head-to-Head vs. You'}
                </span>
                <span className="text-slate-400">
                  {inspectedRider.isPlayer ? 'You / Squad Avg' : 'Rider / Delta vs You'}
                </span>
              </div>

              <div className="divide-y divide-[#2C3B59]/70 border-y border-[#2C3B59] text-xs tabular-nums">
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
                        <span className="text-slate-400">{m.label}</span>
                        <div className="flex items-center gap-3">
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
                <div className="text-[10px] text-slate-400">
                  Delta shows {inspectedRider.name} minus your current stats (lower CdA is more aerodynamic).
                </div>
              )}
            </div>

            {/* Season Results Breakdown */}
            <div className="pt-3 border-t border-[#2C3B59] space-y-2">
              <div className="text-[10px] text-[#FFD700] uppercase font-bold">
                {career.seasonYear} Season Record
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs tabular-nums">
                <div className="p-2 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">UCI Points</div>
                  <div className="text-sm font-bold text-[#00E5FF] mt-0.5">
                    {inspectedRider.seasonPoints}
                  </div>
                </div>
                <div className="p-2 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">Total Wins</div>
                  <div className="text-sm font-bold text-[#FFD700] mt-0.5">
                    {inspectedRider.seasonWins}
                  </div>
                </div>
                <div className="p-2 bg-[#1A2234] border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">Podiums</div>
                  <div className="text-sm font-bold text-white mt-0.5">
                    {inspectedRider.podiums}
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-300 flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
                <span>Events: {inspectedRider.eventsEntered}</span>
                <span>GC Wins: {inspectedRider.gcWins}</span>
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
