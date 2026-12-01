/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  CompetitionTarget,
  SeasonCalendarEvent,
  SeasonSaveData,
  StageRaceTeamRole,
  StageRaceTeamSelection,
} from '../game/types.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  calculateSprintPower,
  createCustomTeamPeloton,
  demoteLeaderSlotInSelection,
  getCountryFlag,
  getEffectiveLeaderCount,
  getResolvedPlayerRiderIdInSelection,
  getRosterForDivision,
  getTeamPalette,
  getTeamRoleForSlot,
  inferCompetitionTargetFromPhenotype,
  isLeaderTeamRole,
  promoteRiderSlotInSelection,
  selectGrandTourTop5WithSprinter,
  setPlayerRiderInSelection,
} from '../game/roster.ts';
import {
  computeSeasonCompetitionMultiplier,
  isRiderFatiguedInSeason,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_FATIGUE_W_PRIME_MULTIPLIER,
  SEASON_PELOTON_SIZE,
  SEASON_TEAM_COUNT,
} from '../game/season.ts';
import { soundManager } from '../game/audio.ts';

interface SeasonSquadSelectModalProps {
  isOpen: boolean;
  seasonSave: SeasonSaveData | null;
  event: SeasonCalendarEvent | null;
  teamSelection: StageRaceTeamSelection;
  onChangeTeamSelection: (next: StageRaceTeamSelection) => void;
  onBackToHub: () => void;
  onNextToTactics: (finalSelection: StageRaceTeamSelection) => void;
}

const TARGET_BADGE_META: Record<
  CompetitionTarget,
  { label: string; short: string; colorClass: string }
> = {
  gc: {
    label: 'Yellow (GC)',
    short: 'GC',
    colorClass: 'bg-amber-400 text-stone-950 border-amber-200',
  },
  sprint: {
    label: 'Green (Sprint)',
    short: 'SPRINT',
    colorClass: 'bg-emerald-500 text-stone-950 border-emerald-200',
  },
  kom: {
    label: 'Polka-Dot (KOM)',
    short: 'KOM',
    colorClass: 'bg-rose-500 text-white border-rose-200',
  },
};

export const SeasonSquadSelectModal: React.FC<SeasonSquadSelectModalProps> = ({
  isOpen,
  seasonSave,
  event,
  teamSelection,
  onChangeTeamSelection,
  onBackToHub,
  onNextToTactics,
}) => {
  const division = seasonSave?.division || 'mens';
  const userTeamName = seasonSave?.userTeamName || teamSelection.teamName;
  const opponentMode =
    event?.slotType === 'monument' || event?.slotType === 'grand-tour'
      ? 'grand-tour-top5'
      : 'rival-match';

  const normalizedSelection: StageRaceTeamSelection = useMemo(
    () => ({
      ...teamSelection,
      division,
      teamName: userTeamName,
      teamCount: SEASON_TEAM_COUNT,
      opponentMode,
    }),
    [teamSelection, division, userTeamName, opponentMode]
  );

  const teamRoster = useMemo(() => {
    const roster = getRosterForDivision(division);
    return roster
      .filter((r) => r.team === userTeamName)
      .map((pro) => {
        const ratingInfo = calculateRiderRating(pro);
        const bonuses = calculatePhenotypeBonuses(pro.phenotype);
        const sprintWatts = calculateSprintPower(pro.criticalPower, pro.phenotype);
        const fatigued = isRiderFatiguedInSeason(
          pro.id,
          seasonSave?.fatiguedRiderIds
        );
        const lastGlycogen =
          seasonSave?.fatiguedRiderIds?.[pro.id]?.lastGlycogenPercent ?? 100;
        const effectiveWPrime = fatigued
          ? Math.round(bonuses.wPrimeMax * SEASON_FATIGUE_W_PRIME_MULTIPLIER)
          : bonuses.wPrimeMax;
        return {
          pro,
          rating: ratingInfo.rating,
          baseWPrime: bonuses.wPrimeMax,
          effectiveWPrime,
          sprintWatts,
          fatigued,
          lastGlycogen,
        };
      })
      .sort((a, b) => b.rating - a.rating);
  }, [division, userTeamName, seasonSave?.fatiguedRiderIds]);

  // Live preview of the 90-rider field & competition points multiplier
  const fieldPreview = useMemo(() => {
    const peloton = createCustomTeamPeloton(normalizedSelection, division);
    return computeSeasonCompetitionMultiplier(peloton);
  }, [normalizedSelection, division]);

  if (!isOpen || !seasonSave || !event) return null;

  const palette = getTeamPalette(userTeamName, division);
  const seq = SEASON_CALENDAR_SEQUENCE[event.eventIndex];
  const leaderCount = getEffectiveLeaderCount(normalizedSelection);
  const resolvedPlayerId = getResolvedPlayerRiderIdInSelection(normalizedSelection);

  const handleToggleRiderInSquad = (proId: string) => {
    soundManager.playClick();
    const currentIds = [...normalizedSelection.riderIds];
    const existingIdx = currentIds.indexOf(proId);
    if (existingIdx !== -1) {
      if (currentIds.length <= 1) return;
      currentIds.splice(existingIdx, 1);
      const nextPlayerId =
        resolvedPlayerId === proId ? currentIds[0] : resolvedPlayerId;
      onChangeTeamSelection({
        ...normalizedSelection,
        riderIds: currentIds,
        playerRiderId: nextPlayerId,
      });
      return;
    }

    if (currentIds.length < 5) {
      onChangeTeamSelection({
        ...normalizedSelection,
        riderIds: [...currentIds, proId],
      });
    } else {
      // Replace the last slot (slot 4)
      const nextIds = [...currentIds.slice(0, 4), proId];
      onChangeTeamSelection({
        ...normalizedSelection,
        riderIds: nextIds,
      });
    }
  };

  const handleAutoPickFreshest5 = () => {
    soundManager.playClick();
    const freshPool = teamRoster
      .filter((r) => !r.fatigued)
      .map((r) => ({ pro: r.pro, rating: r.rating }));
    const fatiguedPool = teamRoster
      .filter((r) => r.fatigued)
      .map((r) => ({ pro: r.pro, rating: r.rating }));
    const combinedPool = [...freshPool, ...fatiguedPool];
    const picked = selectGrandTourTop5WithSprinter(combinedPool.slice(0, Math.max(5, freshPool.length))).slice(0, 5);
    const nextIds = picked.map((p) => p.pro.id);
    const l1 = picked[0]?.pro;
    const l2 = picked[1]?.pro;
    const t1 = inferCompetitionTargetFromPhenotype(l1?.phenotype);
    let t2 = inferCompetitionTargetFromPhenotype(l2?.phenotype);
    if (t1 === 'gc' && t2 === 'gc') t2 = 'sprint';

    onChangeTeamSelection({
      ...normalizedSelection,
      riderIds: nextIds,
      playerRiderId: nextIds[0],
      leaderTarget: t1,
      secondaryLeaderTarget: t2,
    });
  };

  const handleCycleLeaderTarget = (slotIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    const order: CompetitionTarget[] = ['gc', 'sprint', 'kom'];
    if (slotIdx === 0) {
      const next = order[(order.indexOf(normalizedSelection.leaderTarget) + 1) % order.length];
      onChangeTeamSelection({ ...normalizedSelection, leaderTarget: next });
    } else if (slotIdx === 1) {
      const next =
        order[(order.indexOf(normalizedSelection.secondaryLeaderTarget) + 1) % order.length];
      onChangeTeamSelection({ ...normalizedSelection, secondaryLeaderTarget: next });
    } else {
      const curr = normalizedSelection.thirdLeaderTarget || 'kom';
      const next = order[(order.indexOf(curr) + 1) % order.length];
      onChangeTeamSelection({ ...normalizedSelection, thirdLeaderTarget: next });
    }
  };

  const selectedSquadRows = normalizedSelection.riderIds
    .map((id, slotIdx) => {
      const item = teamRoster.find((r) => r.pro.id === id);
      if (!item) return null;
      const role: StageRaceTeamRole = getTeamRoleForSlot(slotIdx, leaderCount);
      const target: CompetitionTarget | undefined =
        role === 'leader'
          ? normalizedSelection.leaderTarget
          : role === 'secondary-leader'
          ? normalizedSelection.secondaryLeaderTarget
          : role === 'third-leader'
          ? normalizedSelection.thirdLeaderTarget || 'kom'
          : undefined;
      return {
        ...item,
        slotIdx,
        role,
        target,
        isPlayer: item.pro.id === resolvedPlayerId,
      };
    })
    .filter(Boolean) as Array<
    (typeof teamRoster)[number] & {
      slotIdx: number;
      role: StageRaceTeamRole;
      target?: CompetitionTarget;
      isPlayer: boolean;
    }
  >;

  const fatiguedInSquadCount = selectedSquadRows.filter((r) => r.fatigued).length;

  return (
    <div
      data-testid="season-squad-select-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/92 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-5xl w-full bg-[#121824] border-3 border-[#00E5FF] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[95vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-pixel text-[10px] text-[#00E5FF] uppercase">
              ★ SEASON EVENT #{event.eventIndex + 1} OF 9 · {seq?.shortBadge} · SELECT 5-RIDER SQUAD ★
            </div>
            <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] mt-0.5">
              {event.title.toUpperCase()}
            </h2>
          </div>

          {/* Competition Multiplier & Field Summary Badges */}
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <div className="bg-[#121824] border border-[#2C3B59] px-2.5 py-1 flex items-center gap-1.5">
              <span className="text-slate-400">FIELD:</span>
              <span className="text-white font-bold">
                {SEASON_TEAM_COUNT} TEAMS ({SEASON_PELOTON_SIZE} RIDERS)
              </span>
              <span className="text-slate-600">·</span>
              <span
                className={
                  opponentMode === 'grand-tour-top5'
                    ? 'text-rose-300 font-bold'
                    : 'text-emerald-300 font-bold'
                }
              >
                {opponentMode === 'grand-tour-top5'
                  ? '★ GRAND TOUR TOP 5'
                  : '⚖️ RIVAL MATCH'}
              </span>
            </div>

            <div
              data-testid="season-competition-multiplier-badge"
              className="bg-[#121824] border-2 border-[#FFD700] px-2.5 py-1 flex items-center gap-1.5"
            >
              <span className="text-slate-300">TOP-10 AVG:</span>
              <span className="text-[#FFD700] font-bold tabular-nums">
                ★{fieldPreview.top10AvgRating.toFixed(1)}
              </span>
              <span className="text-slate-500">→</span>
              <span className="bg-[#FFD700] text-[#121824] font-pixel text-[10px] px-1.5 py-0.5 font-bold">
                {fieldPreview.multiplier}x POINTS
              </span>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-4 flex-1 font-mono">
          {/* Fatigue Notice & Auto-Fresh Button */}
          <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-200 max-w-2xl">
              {fatiguedInSquadCount > 0 ? (
                <span className="text-rose-300 font-bold">
                  ⚠️ {fatiguedInSquadCount} rider{fatiguedInSquadCount === 1 ? '' : 's'} in your
                  selected 5-rider lineup {fatiguedInSquadCount === 1 ? 'is' : 'are'} currently
                  FATIGUED (-20% W&apos;). Consider swapping in fresh teammates so tired riders can rest and recover!
                </span>
              ) : (
                <span className="text-emerald-300 font-semibold">
                  ✅ All 5 selected riders are FRESH (100% W&apos;). Riders you leave off the squad will automatically clear any fatigue after this event.
                </span>
              )}
            </div>

            <button
              type="button"
              data-testid="season-autopick-fresh-btn"
              onClick={handleAutoPickFreshest5}
              className="px-3 py-1.5 bg-[#121824] hover:bg-[#243049] border-2 border-[#00E5FF] text-[#00E5FF] hover:text-white font-pixel text-[10px] cursor-pointer"
            >
              🔄 AUTO-PICK 5 FRESHEST RIDERS
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left Column: Selected 5-Rider Active Squad & Roles */}
            <div className="lg:col-span-6 bg-[#1A2234] border-2 border-[#FFD700]/80 p-3 flex flex-col">
              <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className="w-3.5 h-3.5 border border-white"
                    style={{ backgroundColor: palette.jersey }}
                  />
                  <span className="font-pixel text-xs text-[#FFD700]">
                    ACTIVE 5-RIDER SQUAD ({selectedSquadRows.length}/5)
                  </span>
                </div>
                <span className="text-[11px] text-slate-400">
                  Click YOU to pick controlled rider
                </span>
              </div>

              <div className="space-y-2 flex-1">
                {selectedSquadRows.map((row) => {
                  const isLeader = isLeaderTeamRole(row.role);
                  const roleLabel =
                    row.role === 'leader'
                      ? 'LEADER 1'
                      : row.role === 'secondary-leader'
                      ? 'LEADER 2'
                      : row.role === 'third-leader'
                      ? 'LEADER 3'
                      : 'DOMESTIQUE';

                  return (
                    <div
                      key={row.pro.id}
                      data-testid={`season-squad-slot-${row.slotIdx}`}
                      className={`p-2.5 border-2 flex flex-col gap-1.5 ${
                        row.isPlayer
                          ? 'bg-[#243049] border-[#FFD700]'
                          : 'bg-[#121824] border-[#2C3B59]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              onChangeTeamSelection(
                                setPlayerRiderInSelection(
                                  normalizedSelection,
                                  row.pro.id
                                )
                              );
                            }}
                            className={`px-1.5 py-0.5 font-pixel text-[9px] border cursor-pointer ${
                              row.isPlayer
                                ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:text-white'
                            }`}
                          >
                            {row.isPlayer ? '★ YOU' : 'SET YOU'}
                          </button>
                          <span>{getCountryFlag(row.pro.nationality)}</span>
                          <span className="font-bold text-xs sm:text-sm text-white truncate">
                            {row.pro.name}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {row.fatigued ? (
                            <span className="px-1.5 py-0.5 bg-rose-950 border border-rose-400 text-rose-200 text-[10px] font-bold">
                              ⚠️ -20% W&apos;
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 text-[10px]">
                              FRESH
                            </span>
                          )}
                          <span className="text-[#FFD700] font-bold text-xs tabular-nums">
                            ★{row.rating.toFixed(1)}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-1 border-t border-[#2C3B59]/70">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.5 font-pixel text-[9px] border ${
                              isLeader
                                ? 'bg-[#00E5FF]/15 text-[#00E5FF] border-[#00E5FF]/50'
                                : 'bg-[#1A2234] text-slate-300 border-[#2C3B59]'
                            }`}
                          >
                            {roleLabel}
                          </span>

                          {isLeader && row.target && (
                            <button
                              type="button"
                              onClick={() =>
                                handleCycleLeaderTarget(row.slotIdx as 0 | 1 | 2)
                              }
                              className={`px-1.5 py-0.5 font-pixel text-[9px] border cursor-pointer ${
                                TARGET_BADGE_META[row.target].colorClass
                              }`}
                              title="Click to cycle Leader target (GC / Sprint / KOM)"
                            >
                              🎯 {TARGET_BADGE_META[row.target].short}
                            </button>
                          )}

                          {isLeader && leaderCount > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                soundManager.playClick();
                                onChangeTeamSelection(
                                  demoteLeaderSlotInSelection(
                                    normalizedSelection,
                                    row.slotIdx as 0 | 1 | 2
                                  )
                                );
                              }}
                              className="px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#2C3B59] text-slate-300 border border-[#2C3B59] text-[10px] cursor-pointer"
                            >
                              → Domestique
                            </button>
                          )}

                          {!isLeader && leaderCount < 3 && (
                            <button
                              type="button"
                              onClick={() => {
                                soundManager.playClick();
                                onChangeTeamSelection(
                                  promoteRiderSlotInSelection(
                                    normalizedSelection,
                                    row.slotIdx,
                                    leaderCount as 1 | 2
                                  )
                                );
                              }}
                              className="px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#2C3B59] text-[#00E5FF] border border-[#00E5FF]/40 text-[10px] cursor-pointer"
                            >
                              ↑ Promote Leader
                            </button>
                          )}
                        </div>

                        <div className="text-slate-300 tabular-nums">
                          {row.pro.criticalPower}W CP ·{' '}
                          <span className={row.fatigued ? 'text-rose-300 font-bold' : ''}>
                            {(row.effectiveWPrime / 1000).toFixed(1)}kJ W&apos;
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Column: Full Team Roster Pool */}
            <div className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-col max-h-[450px]">
              <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2.5">
                <span className="font-pixel text-xs text-[#00E5FF]">
                  {userTeamName.toUpperCase()} ROSTER POOL ({teamRoster.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  Click rider to add / remove
                </span>
              </div>

              <div className="overflow-y-auto space-y-1.5 pr-1 flex-1">
                {teamRoster.map((item) => {
                  const slotIdx = normalizedSelection.riderIds.indexOf(item.pro.id);
                  const inSquad = slotIdx !== -1;
                  return (
                    <button
                      key={item.pro.id}
                      type="button"
                      data-testid={`season-pool-rider-${item.pro.id}`}
                      onClick={() => handleToggleRiderInSquad(item.pro.id)}
                      className={`w-full p-2 text-left border-2 transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                        inSquad
                          ? 'bg-[#243049] border-[#FFD700] text-white'
                          : item.fatigued
                          ? 'bg-rose-950/20 border-rose-500/40 hover:border-rose-400 text-slate-200'
                          : 'bg-[#121824] border-[#2C3B59] hover:border-[#00E5FF] text-slate-200'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.2 font-pixel text-[9px] border ${
                              inSquad
                                ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                : 'bg-[#1A2234] text-slate-400 border-[#2C3B59]'
                            }`}
                          >
                            {inSquad ? `SLOT #${slotIdx + 1}` : '+ PICK'}
                          </span>
                          <span>{getCountryFlag(item.pro.nationality)}</span>
                          <span className="font-bold text-xs text-white truncate">
                            {item.pro.name}
                          </span>
                          <span className="text-[11px] text-[#00E5FF] truncate">
                            [{item.pro.phenotype}]
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                          {item.pro.criticalPower}W CP · W&apos;:{' '}
                          {item.fatigued ? (
                            <span className="text-rose-300 font-bold">
                              {(item.baseWPrime / 1000).toFixed(1)}kJ →{' '}
                              {(item.effectiveWPrime / 1000).toFixed(1)}kJ (-20%)
                            </span>
                          ) : (
                            <span>{(item.baseWPrime / 1000).toFixed(1)}kJ</span>
                          )}{' '}
                          · Spr {item.sprintWatts}W
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-xs font-bold text-[#FFD700] tabular-nums">
                          ★{item.rating.toFixed(1)}
                        </div>
                        {item.fatigued ? (
                          <div className="text-[10px] text-rose-300 font-bold">
                            ⚠️ FATIGUED ({item.lastGlycogen.toFixed(0)}% Glyc)
                          </div>
                        ) : (
                          <div className="text-[10px] text-emerald-300">
                            ✅ FRESH
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 bg-[#1A2234] border-t-2 border-[#2C3B59] flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="season-squad-back-btn"
            onClick={() => {
              soundManager.playClick();
              onBackToHub();
            }}
            className="px-4 py-2 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-200 font-pixel text-xs cursor-pointer"
          >
            ← BACK TO SEASON HUB
          </button>

          <button
            type="button"
            data-testid="season-squad-next-tactics-btn"
            disabled={normalizedSelection.riderIds.length < 5}
            onClick={() => {
              soundManager.playClick();
              onNextToTactics(normalizedSelection);
            }}
            className="px-5 py-2.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-50 text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[3px_3px_0px_#070B14] cursor-pointer"
          >
            NEXT: TEAM TACTICS &amp; JOBS →
          </button>
        </div>
      </div>
    </div>
  );
};
