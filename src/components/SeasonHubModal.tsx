/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  SeasonSaveData,
} from '../game/types.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  getCountryFlag,
  getRosterForDivision,
  getTeamPalette,
} from '../game/roster.ts';
import {
  getSortedSeasonRiderStandings,
  getSortedSeasonTeamStandings,
  isRiderFatiguedInSeason,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_FATIGUE_W_PRIME_MULTIPLIER,
} from '../game/season.ts';
import { soundManager } from '../game/audio.ts';

interface SeasonHubModalProps {
  isOpen: boolean;
  seasonSave: SeasonSaveData | null;
  latestEventResultId?: string | null;
  onLaunchNextSeasonEvent: () => void;
  onOpenSeasonSlots: () => void;
  onReturnToTitle: () => void;
}

type SeasonHubTab = 'teams' | 'riders' | 'roster' | 'results';

export const SeasonHubModal: React.FC<SeasonHubModalProps> = ({
  isOpen,
  seasonSave,
  latestEventResultId,
  onLaunchNextSeasonEvent,
  onOpenSeasonSlots,
  onReturnToTitle,
}) => {
  const [activeTab, setActiveTab] = useState<SeasonHubTab>('teams');
  const [riderFilterMyTeamOnly, setRiderFilterMyTeamOnly] = useState<boolean>(false);

  const teamStandings = useMemo(
    () => (seasonSave ? getSortedSeasonTeamStandings(seasonSave) : []),
    [seasonSave]
  );

  const riderStandings = useMemo(
    () => (seasonSave ? getSortedSeasonRiderStandings(seasonSave) : []),
    [seasonSave]
  );

  const userTeamRoster = useMemo(() => {
    if (!seasonSave) return [];
    const roster = getRosterForDivision(seasonSave.division);
    return roster
      .filter((r) => r.team === seasonSave.userTeamName)
      .map((pro) => {
        const ratingInfo = calculateRiderRating(pro);
        const bonuses = calculatePhenotypeBonuses(pro.phenotype);
        const fatigued = isRiderFatiguedInSeason(pro.id, seasonSave.fatiguedRiderIds);
        const fatigueInfo = seasonSave.fatiguedRiderIds?.[pro.id];
        const standing = seasonSave.riderStandings?.[pro.id];
        const effectiveWPrime = fatigued
          ? Math.round(bonuses.wPrimeMax * SEASON_FATIGUE_W_PRIME_MULTIPLIER)
          : bonuses.wPrimeMax;
        return {
          pro,
          rating: ratingInfo.rating,
          baseWPrime: bonuses.wPrimeMax,
          effectiveWPrime,
          fatigued,
          lastGlycogenPercent: fatigueInfo?.lastGlycogenPercent ?? 100,
          points: standing?.points ?? 0,
          eventsEntered: standing?.eventsEntered ?? 0,
        };
      })
      .sort((a, b) => b.rating - a.rating);
  }, [seasonSave]);

  if (!isOpen || !seasonSave) return null;

  const userPalette = getTeamPalette(seasonSave.userTeamName, seasonSave.division);
  const userTeamRank =
    teamStandings.findIndex((t) => t.teamName === seasonSave.userTeamName) + 1;
  const userTeamEntry = seasonSave.teamStandings[seasonSave.userTeamName];
  const currentEvent =
    seasonSave.calendar[seasonSave.currentEventIndex] ||
    seasonSave.calendar[seasonSave.calendar.length - 1];
  const activeTourSave = seasonSave.activeStageRaceSave;
  const fatiguedUserRidersCount = userTeamRoster.filter((r) => r.fatigued).length;

  const filteredRiders = riderFilterMyTeamOnly
    ? riderStandings.filter((r) => r.teamName === seasonSave.userTeamName)
    : riderStandings.slice(0, 90);

  return (
    <div
      data-testid="season-hub-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/92 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-6xl w-full bg-[#121824] border-3 border-[#FFD700] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[95vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="w-5 h-5 border-2 border-white shrink-0 shadow-xs"
              style={{ backgroundColor: userPalette.jersey }}
            />
            <div className="min-w-0">
              <div className="font-pixel text-[10px] text-[#00E5FF] uppercase tracking-wider">
                ★ SEASON SLOT {seasonSave.slotIndex + 1} ·{' '}
                {seasonSave.division === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"} ·{' '}
                {seasonSave.difficulty.toUpperCase()} ★
              </div>
              <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] truncate">
                {seasonSave.userTeamName} · SEASON HEADQUARTERS
              </h2>
            </div>
          </div>

          {/* Summary Badges & Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="bg-[#121824] border border-[#2C3B59] px-2.5 py-1 font-mono text-xs flex items-center gap-2">
              <span className="text-slate-400">TEAM RANK:</span>
              <span className="text-[#FFD700] font-bold tabular-nums">
                #{userTeamRank || 1} / {teamStandings.length}
              </span>
              <span className="text-slate-600">|</span>
              <span className="text-[#00E5FF] font-bold tabular-nums">
                {userTeamEntry?.points ?? 0} PTS
              </span>
            </div>

            {fatiguedUserRidersCount > 0 && (
              <div
                data-testid="season-fatigue-warning-badge"
                className="bg-rose-950/90 border border-rose-400 px-2.5 py-1 font-mono text-xs text-rose-200 font-bold"
              >
                ⚠️ {fatiguedUserRidersCount} RIDER{fatiguedUserRidersCount === 1 ? '' : 'S'}{' '}
                FATIGUED (-20% W&apos;)
              </div>
            )}

            <button
              type="button"
              data-testid="season-hub-slots-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenSeasonSlots();
              }}
              className="px-2.5 py-1.5 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-300 hover:text-white font-pixel text-[10px] cursor-pointer"
            >
              💾 SLOTS
            </button>

            <button
              type="button"
              data-testid="season-hub-close-btn"
              onClick={() => {
                soundManager.playClick();
                onReturnToTitle();
              }}
              className="px-2.5 py-1.5 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-300 hover:text-white font-pixel text-[10px] cursor-pointer"
            >
              ✕ TITLE
            </button>
          </div>
        </div>

        {/* 9-Event Horizontal Calendar Strip */}
        <div className="px-4 py-2.5 bg-[#0D131F] border-b-2 border-[#2C3B59]">
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-pixel text-[10px] text-[#FFD700]">
              🗓️ 9-EVENT SEASON CALENDAR (STAGE RACE → CLASSIC → CLASSIC → MONUMENT → STAGE RACE → CLASSIC → CLASSIC → MONUMENT → GRAND TOUR)
            </span>
            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
              {seasonSave.calendar.filter((e) => e.status === 'completed').length} / 9 Completed
            </span>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-9 gap-1.5 font-mono">
            {seasonSave.calendar.map((evt) => {
              const seq = SEASON_CALENDAR_SEQUENCE[evt.eventIndex];
              const isCurrent =
                seasonSave.status !== 'completed' &&
                evt.eventIndex === seasonSave.currentEventIndex;
              const isDone = evt.status === 'completed';

              return (
                <div
                  key={evt.eventIndex}
                  data-testid={`season-hub-event-card-${evt.eventIndex}`}
                  className={`p-2 border-2 flex flex-col justify-between min-h-[78px] ${
                    isCurrent
                      ? 'bg-[#243049] border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                      : isDone
                      ? 'bg-[#142228] border-emerald-500/60'
                      : 'bg-[#161D2B] border-[#2C3B59] opacity-85'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`font-pixel text-[9px] truncate ${
                        isCurrent
                          ? 'text-[#FFD700]'
                          : isDone
                          ? 'text-emerald-300'
                          : 'text-slate-400'
                      }`}
                    >
                      #{evt.eventIndex + 1} {seq?.shortBadge}
                    </span>
                    {evt.competitionMultiplier && (
                      <span className="text-[9px] font-bold bg-[#121824] text-[#00E5FF] border border-[#00E5FF]/40 px-1">
                        {evt.competitionMultiplier}x
                      </span>
                    )}
                  </div>

                  <div
                    className="text-[11px] font-bold text-white truncate mt-1"
                    title={evt.title}
                  >
                    {evt.title}
                  </div>

                  <div className="text-[10px] mt-1 truncate">
                    {isDone ? (
                      <span className="text-emerald-300" title={`Winner: ${evt.winnerName}`}>
                        🏆 {evt.winnerName?.split(' ').slice(-1)[0] || 'Done'}
                        {typeof evt.userPointsEarned === 'number'
                          ? ` (+${evt.userPointsEarned}p)`
                          : ''}
                      </span>
                    ) : isCurrent ? (
                      <span className="text-[#FFD700] font-bold">
                        {activeTourSave
                          ? `▶ STAGE ${activeTourSave.currentStageIndex + 1}/${activeTourSave.tour.stages.length}`
                          : '▶ UP NEXT'}
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        {evt.opponentMode === 'grand-tour-top5' ? '★ GT Top 5' : 'Rival Match'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Navigation Tabs + Primary Next Race Action Bar */}
        <div className="px-4 py-2.5 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="season-tab-teams"
              onClick={() => {
                soundManager.playClick();
                setActiveTab('teams');
              }}
              className={`px-3 py-1.5 font-pixel text-[11px] border-2 cursor-pointer ${
                activeTab === 'teams'
                  ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:text-white'
              }`}
            >
              🏆 TEAM STANDINGS ({teamStandings.length})
            </button>

            <button
              type="button"
              data-testid="season-tab-riders"
              onClick={() => {
                soundManager.playClick();
                setActiveTab('riders');
              }}
              className={`px-3 py-1.5 font-pixel text-[11px] border-2 cursor-pointer ${
                activeTab === 'riders'
                  ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:text-white'
              }`}
            >
              🚴 INDIVIDUAL STANDINGS
            </button>

            <button
              type="button"
              data-testid="season-tab-roster"
              onClick={() => {
                soundManager.playClick();
                setActiveTab('roster');
              }}
              className={`px-3 py-1.5 font-pixel text-[11px] border-2 cursor-pointer ${
                activeTab === 'roster'
                  ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold'
                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:text-white'
              }`}
            >
              ⚡ TEAM ROSTER &amp; FATIGUE ({userTeamRoster.length})
            </button>

            <button
              type="button"
              data-testid="season-tab-results"
              onClick={() => {
                soundManager.playClick();
                setActiveTab('results');
              }}
              className={`px-3 py-1.5 font-pixel text-[11px] border-2 cursor-pointer ${
                activeTab === 'results'
                  ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold'
                  : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:text-white'
              }`}
            >
              📜 POINTS &amp; EVENT LOG ({seasonSave.eventResultsLog.length})
            </button>
          </div>

          {seasonSave.status !== 'completed' && currentEvent && (
            <button
              type="button"
              data-testid="season-hub-launch-next-btn"
              onClick={() => {
                soundManager.playAttackChime();
                onLaunchNextSeasonEvent();
              }}
              className="px-4 py-2 bg-gradient-to-b from-[#FFD700] via-[#FF8C00] to-[#FF5500] hover:from-[#FFE44D] hover:via-[#FFA01A] hover:to-[#FF6A1A] text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[3px_3px_0px_#070B14] cursor-pointer"
            >
              {activeTourSave
                ? `▶ RACE STAGE ${activeTourSave.currentStageIndex + 1}/${activeTourSave.tour.stages.length} · ${activeTourSave.tour.name.toUpperCase()} →`
                : `🚴 SELECT SQUAD · EVENT #${currentEvent.eventIndex + 1}: ${currentEvent.title.toUpperCase()} →`}
            </button>
          )}
        </div>

        {/* Main Content Area */}
        <div className="p-4 overflow-y-auto flex-1 font-mono">
          {activeTab === 'teams' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300 bg-[#1A2234] border border-[#2C3B59] px-3 py-2">
                <span>
                  <b className="text-[#FFD700]">WORLDTOUR TEAM STANDINGS:</b> Base points
                  (Classic/Monument/Overall GC = 100 pts, Stage/KOM/Sprint = 25 pts) scale by
                  competition rating (<b className="text-[#00E5FF]">1x / 1.5x / 2x / 4x</b>).
                </span>
                <span className="text-slate-400">18 Teams · Non-Linear Points Curve</span>
              </div>

              <div className="overflow-x-auto border-2 border-[#2C3B59] bg-[#1A2234]">
                <table
                  data-testid="season-team-standings-table"
                  className="w-full text-left border-collapse text-xs"
                >
                  <thead>
                    <tr className="bg-[#121824] border-b-2 border-[#2C3B59] font-pixel text-[10px] text-slate-300">
                      <th className="py-2 px-3">RANK</th>
                      <th className="py-2 px-3">WORLDTOUR TEAM</th>
                      <th className="py-2 px-3 text-right text-[#FFD700]">SEASON PTS</th>
                      <th className="py-2 px-3 text-right">GC WINS</th>
                      <th className="py-2 px-3 text-right">MONUMENTS</th>
                      <th className="py-2 px-3 text-right">CLASSICS</th>
                      <th className="py-2 px-3 text-right">STAGES</th>
                      <th className="py-2 px-3 text-right">🟢 SPRINT</th>
                      <th className="py-2 px-3 text-right">🔴 KOM</th>
                      <th className="py-2 px-3 text-right">PODIUMS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2C3B59]">
                    {teamStandings.map((team, idx) => {
                      const rank = idx + 1;
                      const isUser = team.teamName === seasonSave.userTeamName;
                      return (
                        <tr
                          key={team.teamName}
                          data-testid={`season-team-row-${idx}`}
                          className={
                            isUser
                              ? 'bg-[#243049] text-[#FFD700] font-bold'
                              : idx < 3
                              ? 'bg-[#161F31] text-white'
                              : 'text-slate-200 hover:bg-[#1E2940]'
                          }
                        >
                          <td className="py-2 px-3 tabular-nums font-bold">
                            {rank === 1
                              ? '🥇 1'
                              : rank === 2
                              ? '🥈 2'
                              : rank === 3
                              ? '🥉 3'
                              : `#${rank}`}
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-3.5 h-3.5 border border-white/80 shrink-0"
                                style={{ backgroundColor: team.jerseyColor }}
                              />
                              <span className="truncate">{team.teamName}</span>
                              {isUser && (
                                <span className="font-pixel text-[9px] bg-[#FFD700] text-[#121824] px-1.5 py-0.2 font-bold">
                                  YOUR TEAM
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right font-bold text-sm text-[#FFD700] tabular-nums">
                            {team.points}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {team.gcWins || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {team.monumentWins || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {team.classicWins || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {team.stageWins || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-emerald-300">
                            {team.sprintJerseys || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums text-rose-300">
                            {team.komJerseys || '—'}
                          </td>
                          <td className="py-2 px-3 text-right tabular-nums">
                            {team.podiums || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'riders' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1A2234] border border-[#2C3B59] px-3 py-2 text-xs">
                <div className="text-slate-300">
                  <b className="text-[#00E5FF]">INDIVIDUAL WORLDTOUR RANKINGS:</b> Riders earn
                  points across Classics, Monuments, Stage Wins, Overall GC, Sprint &amp; KOM Jerseys.
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="season-riders-filter-all"
                    onClick={() => {
                      soundManager.playClick();
                      setRiderFilterMyTeamOnly(false);
                    }}
                    className={`px-2.5 py-1 font-pixel text-[10px] border cursor-pointer ${
                      !riderFilterMyTeamOnly
                        ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold'
                        : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                    }`}
                  >
                    ALL RIDERS
                  </button>
                  <button
                    type="button"
                    data-testid="season-riders-filter-myteam"
                    onClick={() => {
                      soundManager.playClick();
                      setRiderFilterMyTeamOnly(true);
                    }}
                    className={`px-2.5 py-1 font-pixel text-[10px] border cursor-pointer ${
                      riderFilterMyTeamOnly
                        ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                        : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                    }`}
                  >
                    MY TEAM ONLY
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border-2 border-[#2C3B59] bg-[#1A2234] max-h-[430px]">
                <table
                  data-testid="season-rider-standings-table"
                  className="w-full text-left border-collapse text-xs"
                >
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-[#121824] border-b-2 border-[#2C3B59] font-pixel text-[10px] text-slate-300">
                      <th className="py-2 px-3">RANK</th>
                      <th className="py-2 px-3">RIDER</th>
                      <th className="py-2 px-3">TEAM</th>
                      <th className="py-2 px-3">STATUS</th>
                      <th className="py-2 px-3 text-right text-[#FFD700]">PTS</th>
                      <th className="py-2 px-3 text-right">GC</th>
                      <th className="py-2 px-3 text-right">MON</th>
                      <th className="py-2 px-3 text-right">CLS</th>
                      <th className="py-2 px-3 text-right">STG</th>
                      <th className="py-2 px-3 text-right">🟢/🔴</th>
                      <th className="py-2 px-3 text-right">PODIUMS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2C3B59]">
                    {filteredRiders.map((rider, idx) => {
                      const rank = idx + 1;
                      const isUser = rider.teamName === seasonSave.userTeamName;
                      const isFatigued = isRiderFatiguedInSeason(
                        rider.riderId,
                        seasonSave.fatiguedRiderIds
                      );
                      return (
                        <tr
                          key={rider.riderId}
                          className={
                            isUser
                              ? 'bg-[#243049] text-white font-semibold'
                              : 'text-slate-200 hover:bg-[#1E2940]'
                          }
                        >
                          <td className="py-1.5 px-3 tabular-nums font-bold">
                            {rank === 1
                              ? '🥇 1'
                              : rank === 2
                              ? '🥈 2'
                              : rank === 3
                              ? '🥉 3'
                              : `#${rank}`}
                          </td>
                          <td className="py-1.5 px-3">
                            <div className="flex items-center gap-1.5">
                              <span>{getCountryFlag(rider.nationality)}</span>
                              <span className="truncate font-bold text-white">
                                {rider.riderName}
                              </span>
                              <span className="text-[#FFD700] text-[11px] tabular-nums">
                                ★{rider.rating.toFixed(1)}
                              </span>
                            </div>
                          </td>
                          <td className="py-1.5 px-3">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 border border-white/70 shrink-0"
                                style={{ backgroundColor: rider.jerseyColor }}
                              />
                              <span className="truncate max-w-[165px]">
                                {rider.teamName}
                              </span>
                            </div>
                          </td>
                          <td className="py-1.5 px-3">
                            {isFatigued ? (
                              <span className="px-1.5 py-0.5 bg-rose-950 border border-rose-400 text-rose-200 text-[10px] font-bold">
                                ⚠️ -20% W&apos; FATIGUED
                              </span>
                            ) : (
                              <span className="text-emerald-300 text-[11px]">
                                Fresh (100% W&apos;)
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-3 text-right font-bold text-[#FFD700] tabular-nums">
                            {rider.points}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.gcWins || '—'}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.monumentWins || '—'}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.classicWins || '—'}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.stageWins || '—'}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.sprintJerseys + rider.komJerseys || '—'}
                          </td>
                          <td className="py-1.5 px-3 text-right tabular-nums">
                            {rider.podiums || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'roster' && (
            <div className="space-y-3">
              <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 text-xs text-slate-200 leading-relaxed">
                <span className="text-[#00E5FF] font-bold">FATIGUE &amp; RECOVERY RULES:</span>{' '}
                Any rider who finishes a race day (Classic, Monument, or Stage Race stage) with{' '}
                <b className="text-rose-300">Glycogen below 40%</b> enters a{' '}
                <b className="text-rose-300">Fatigue State (-20% W&apos;)</b> for their next race day.
                To clear fatigue, either <b className="text-emerald-300">rest/skip the rider</b> on
                the next event or finish a race day with <b className="text-emerald-300">≥40% Glycogen</b>.
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {userTeamRoster.map((item) => (
                  <div
                    key={item.pro.id}
                    data-testid={`season-roster-rider-${item.pro.id}`}
                    className={`p-3 border-2 flex items-center justify-between gap-3 ${
                      item.fatigued
                        ? 'bg-rose-950/30 border-rose-400/80'
                        : 'bg-[#1A2234] border-[#2C3B59]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span>{getCountryFlag(item.pro.nationality)}</span>
                        <span className="font-bold text-sm text-white truncate">
                          {item.pro.name}
                        </span>
                        <span className="text-[#FFD700] font-bold text-xs tabular-nums">
                          ★{item.rating.toFixed(1)}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#00E5FF] mt-0.5">
                        {item.pro.phenotype} · {item.pro.criticalPower}W CP ·{' '}
                        {item.points} Season Pts
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      {item.fatigued ? (
                        <div>
                          <span className="inline-block px-2 py-0.5 bg-rose-900 border border-rose-300 text-rose-100 font-pixel text-[9px] font-bold">
                            ⚠️ FATIGUED (-20% W&apos;)
                          </span>
                          <div className="text-[11px] text-rose-300 mt-1 tabular-nums">
                            W&apos;: {(item.baseWPrime / 1000).toFixed(1)}kJ →{' '}
                            <b>{(item.effectiveWPrime / 1000).toFixed(1)}kJ</b> (Last Glyc:{' '}
                            {item.lastGlycogenPercent.toFixed(0)}%)
                          </div>
                        </div>
                      ) : (
                        <div>
                          <span className="inline-block px-2 py-0.5 bg-emerald-950 border border-emerald-400/70 text-emerald-300 font-pixel text-[9px]">
                            ✅ FRESH (100% W&apos;)
                          </span>
                          <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                            W&apos;: {(item.baseWPrime / 1000).toFixed(1)}kJ · Last Glyc:{' '}
                            {item.lastGlycogenPercent.toFixed(0)}%
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'results' && (
            <div className="space-y-3">
              {seasonSave.eventResultsLog.length === 0 ? (
                <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-6 text-center text-slate-400 text-sm">
                  No Season events completed yet. Launch Event #1 to score your first WorldTour points!
                </div>
              ) : (
                seasonSave.eventResultsLog.map((log) => {
                  const isHighlighted = latestEventResultId === log.id;
                  const topAwards = log.awards.slice(0, 12);
                  const userAwards = log.awards.filter((a) => a.isUserTeam);

                  return (
                    <div
                      key={log.id}
                      className={`p-3.5 border-2 ${
                        isHighlighted
                          ? 'bg-[#243049] border-[#FFD700]'
                          : 'bg-[#1A2234] border-[#2C3B59]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2C3B59] pb-2 mb-2">
                        <div>
                          <span className="font-pixel text-[11px] text-[#FFD700]">
                            EVENT #{log.eventIndex + 1} · {log.eventName.toUpperCase()}
                          </span>
                          <div className="text-xs text-slate-300 mt-0.5">
                            🏆 Winner: <b className="text-white">{log.winnerName}</b> (
                            {log.winnerTeam})
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="px-2 py-1 bg-[#121824] border border-[#00E5FF] text-[#00E5FF] text-xs font-bold tabular-nums">
                            Top-10 Avg ★{log.top10AvgRating.toFixed(1)} →{' '}
                            {log.competitionMultiplier}x Points Multiplier
                          </span>
                        </div>
                      </div>

                      {userAwards.length > 0 && (
                        <div className="mb-2 bg-[#121824] border border-[#FFD700]/50 p-2 text-xs">
                          <span className="text-[#FFD700] font-bold">
                            YOUR SQUAD POINTS EARNED:
                          </span>{' '}
                          {userAwards
                            .map(
                              (a) =>
                                `${a.riderName} (#${a.rank} ${a.category.toUpperCase()}: +${a.awardedPoints} pts)`
                            )
                            .join(' · ')}
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 text-xs">
                        {topAwards.map((a, idx) => (
                          <div
                            key={`${log.id}-${a.category}-${a.riderId}-${idx}`}
                            className={`px-2 py-1 border flex items-center justify-between ${
                              a.isUserTeam
                                ? 'bg-[#243049] border-[#FFD700] text-[#FFD700] font-bold'
                                : 'bg-[#121824] border-[#2C3B59] text-slate-200'
                            }`}
                          >
                            <span className="truncate">
                              #{a.rank} [{a.category.toUpperCase()}] {a.riderName}
                            </span>
                            <span className="text-[#00E5FF] font-bold tabular-nums ml-2">
                              +{a.awardedPoints}p
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
