/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Check, Shield } from 'lucide-react';
import {
  buildDivisionTeamDirectory,
  buildTeamRosterRows,
  evaluateDsTrustMilestones,
  extractRecentDsRaceGrades,
  formatTeamRoleLabel,
  getNextDsTrustMilestone,
  getStandingRoleDisplay,
} from '../career/careerTeamAnalytics.ts';
import type { DsGrade } from '../career/careerProgression.ts';
import type { CareerSaveState } from '../career/careerState.ts';
import type { ProRiderDefinition } from '../game/rosterData.ts';
import type {
  SeasonRiderStanding,
  SeasonTeamStanding,
  TourDivision,
} from '../game/types.ts';
import { soundManager } from '../game/audio.ts';
import { HierarchyRangeBar } from './CareerVisuals.tsx';
import {
  CareerTeamBreakdown,
  type CareerTeamBreakdownRenderHelpers,
} from './CareerTeamBreakdown.tsx';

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
  const [showAllPerkDetails, setShowAllPerkDetails] = useState<boolean>(false);

  // Keep default team synced when player changes teams via off-season contracts or loads another save
  useEffect(() => {
    setSelectedTeamName(career.currentTeam);
  }, [career.currentTeam, career.slotId]);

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

  // Always resolve the player's own TeamRosterRow so scouting rival riders can still compare vs player
  const playerRow = useMemo(() => {
    const ownRows = buildTeamRosterRows({
      liveRoster,
      teamName: career.currentTeam,
      tourDiv,
      playerRiderId: career.playerRiderId,
      regenIds: regenIdSet,
      riderStandings,
    });
    return ownRows.find((r) => r.isPlayer) ?? null;
  }, [liveRoster, career.currentTeam, tourDiv, career.playerRiderId, regenIdSet, riderStandings]);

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

  const unlockedMilestones = dsMilestones.filter((m) => m.unlocked);
  const unlockedCount = unlockedMilestones.length;

  const ownTeamExtraMetric = isOwnTeam ? (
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
  ) : undefined;

  const renderMiddleSection = ({
    squadRows,
    hierarchy,
    inspectRider,
  }: CareerTeamBreakdownRenderHelpers) => {
    if (!isOwnTeam) return null;
    return (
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
                <span className="text-slate-600" aria-hidden="true">
                  ·
                </span>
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

            {/* Compact Unlocked Perks */}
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
                          <span className="text-slate-600" aria-hidden="true">
                            ·
                          </span>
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
                              inspectRider(leaderRow.id);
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
    );
  };

  const renderRightBreakdownSection = () => {
    if (!isOwnTeam) return null;
    return (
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
                        <span className="font-mono text-[#00E5FF] tabular-nums">
                          +{entry.xpEarned} XP
                        </span>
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
    );
  };

  return (
    <CareerTeamBreakdown
      dataTestId="career-team-tab"
      teamName={resolvedTeamName}
      onSelectTeam={setSelectedTeamName}
      directory={directory}
      liveRoster={liveRoster}
      tourDiv={tourDiv}
      seasonYear={career.seasonYear}
      playerRiderId={career.playerRiderId}
      playerComparisonRow={playerRow}
      comparisonSubjectLabel="You"
      regenIds={regenIdSet}
      riderStandings={riderStandings}
      isOwnTeam={isOwnTeam}
      ownTeamName={career.currentTeam}
      ownTeamExtraMetric={ownTeamExtraMetric}
      renderMiddleSection={renderMiddleSection}
      renderRightBreakdownSection={renderRightBreakdownSection}
    />
  );
};
