/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import {
  CompetitionTarget,
  CUSTOM_TEAM_SIZE_OPTIONS,
  getEffectiveSquadSizeForSelection,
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
  getDefaultTeamSizeForDivision,
  getEffectiveLeaderCount,
  getResolvedPlayerRiderIdInSelection,
  getRosterForDivision,
  getTeamPalette,
  getTeamRoleForSlot,
  inferCompetitionTargetFromPhenotype,
  isLeaderTeamRole,
  promoteRiderSlotInSelection,
  resizeStageRaceTeamSelection,
  selectGrandTourTop5WithSprinter,
  setPlayerRiderInSelection,
} from '../game/roster.ts';
import {
  buildSeasonSelectionContext,
  computeSeasonCompetitionMultiplier,
  getEffectiveProRiderPhysiology,
  getFatigueVisualBand,
  getRiderSeasonFatigueState,
  getSeasonEventTier,
  getSeasonPelotonSize,
  getSeasonRidersPerTeam,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_SKIP_5_STAGE_RECOVERY,
  SEASON_SKIP_CLASSIC_RECOVERY,
  SEASON_STAGE_OVERNIGHT_RECOVERY,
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
  const defaultTeamSize = getDefaultTeamSizeForDivision(division);
  const squadSize =
    teamSelection.ridersPerTeam !== undefined
      ? getEffectiveSquadSizeForSelection(teamSelection, division)
      : getSeasonRidersPerTeam(seasonSave, division);
  const seasonPelotonSize = getSeasonPelotonSize(division, squadSize);
  const userTeamName = seasonSave?.userTeamName || teamSelection.teamName;
  const opponentMode =
    event?.slotType === 'monument' || event?.slotType === 'grand-tour'
      ? 'grand-tour-top5'
      : 'rival-match';

  const eventTier = getSeasonEventTier(event || undefined);
  const seasonContext = useMemo(
    () =>
      seasonSave && event
        ? {
            ...buildSeasonSelectionContext(seasonSave, event.eventIndex),
            ridersPerTeam: squadSize,
          }
        : undefined,
    [seasonSave, event, squadSize]
  );

  const normalizedSelection: StageRaceTeamSelection = useMemo(
    () => ({
      ...teamSelection,
      division,
      ridersPerTeam: squadSize,
      teamName: userTeamName,
      teamCount: SEASON_TEAM_COUNT,
      opponentMode,
      seasonContext,
    }),
    [teamSelection, division, squadSize, userTeamName, opponentMode, seasonContext]
  );

  const teamRoster = useMemo(() => {
    const roster = getRosterForDivision(division);
    return roster
      .filter((r) => r.team === userTeamName)
      .map((pro) => {
        const ratingInfo = calculateRiderRating(pro);
        const physiology = getEffectiveProRiderPhysiology(
          pro,
          seasonSave?.fatiguedRiderIds
        );
        const fatigueState = getRiderSeasonFatigueState(
          seasonSave?.fatiguedRiderIds,
          pro.id
        );
        const band = getFatigueVisualBand(physiology.fatigue);
        return {
          pro,
          rating: ratingInfo.rating,
          physiology,
          fatigue: physiology.fatigue,
          startingGlycogenPct: physiology.startingGlycogenPct,
          startingGlycogenPercent: physiology.startingGlycogenPercent,
          fatigued: physiology.fatigue > 0,
          band,
          lastGlycogen: fatigueState.lastGlycogenPercent,
          lastStageLoad: fatigueState.lastStageLoad ?? 0,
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

  const eventDays = event.totalDays ?? event.tour?.stages.length ?? 1;
  const skipRecoveryLabel =
    event.slotType === 'grand-tour' || eventDays >= 10
      ? 'reset Fatigue to 0 & 100% Glycogen'
      : event.slotType === 'stage-race' || eventDays >= 5
      ? `-${SEASON_SKIP_5_STAGE_RECOVERY} Fatigue & 100% Glycogen`
      : `-${SEASON_SKIP_CLASSIC_RECOVERY} Fatigue & 100% Glycogen`;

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

    if (currentIds.length < squadSize) {
      onChangeTeamSelection({
        ...normalizedSelection,
        riderIds: [...currentIds, proId],
      });
    } else {
      // Replace the last slot
      const nextIds = [...currentIds.slice(0, squadSize - 1), proId];
      onChangeTeamSelection({
        ...normalizedSelection,
        riderIds: nextIds,
      });
    }
  };

  const handleAutoPickFreshest = () => {
    soundManager.playClick();
    // Prioritize riders with the lowest fatigue band and highest effective rating
    const sortedByFreshness = [...teamRoster].sort((a, b) => {
      const bandOrder = { fresh: 0, light: 1, moderate: 2, heavy: 3 };
      const bandDiff = bandOrder[a.band.band] - bandOrder[b.band.band];
      if (bandDiff !== 0) return bandDiff;
      const fatDiff = Math.round(a.fatigue / 10) - Math.round(b.fatigue / 10);
      if (fatDiff !== 0) return fatDiff;
      return b.rating - a.rating;
    });
    const candidatePool = sortedByFreshness
      .slice(0, Math.max(squadSize, teamRoster.filter((r) => r.fatigue <= 25).length))
      .map((r) => ({ pro: r.pro, rating: r.rating - r.fatigue * 0.15 }));
    const picked = selectGrandTourTop5WithSprinter(
      candidatePool,
      undefined,
      squadSize
    ).slice(0, squadSize);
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

  const fatiguedInSquadCount = selectedSquadRows.filter((r) => r.fatigue > 15).length;
  const maxSquadFatigue = selectedSquadRows.reduce(
    (max, r) => Math.max(max, r.fatigue),
    0
  );

  const buildFatigueTooltip = (item: (typeof teamRoster)[number]) => {
    const p = item.physiology;
    return [
      `${item.pro.name} — Fatigue: ${Math.round(p.fatigue)}/100 (${item.band.label})`,
      `• Effective CP: ${p.effectiveCP}W / ${p.baseCP}W (${p.cpPenaltyPercent > 0 ? `-${p.cpPenaltyPercent}%` : 'No penalty'})`,
      `• Effective W': ${(p.effectiveWPrimeMax / 1000).toFixed(1)}kJ / ${(p.baseWPrimeMax / 1000).toFixed(1)}kJ (${p.wPrimePenaltyPercent > 0 ? `-${p.wPrimePenaltyPercent}%` : 'No penalty'})`,
      `• Effective Sprint: ${p.effectiveSprintPower}W / ${p.baseSprintPower}W (${p.sprintPenaltyPercent > 0 ? `-${p.sprintPenaltyPercent}%` : 'No penalty'})`,
      `• Starting Glycogen: ${Math.round(p.startingGlycogenPercent)}%`,
      `• Skipping this event: ${skipRecoveryLabel}`,
    ].join('\n');
  };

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
              ★ SEASON EVENT #{event.eventIndex + 1} OF 9 · {seq?.shortBadge} · SELECT {squadSize}-RIDER SQUAD ★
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
                {SEASON_TEAM_COUNT} TEAMS ({seasonPelotonSize} RIDERS)
              </span>
              <span className="text-slate-600">·</span>
              <span
                className={
                  eventTier === 'tier-1'
                    ? 'text-rose-300 font-bold'
                    : 'text-emerald-300 font-bold'
                }
              >
                {eventTier === 'tier-1'
                  ? '★ TIER 1 · PRIORITY'
                  : '⚡ TIER 2 · AI LOOKAHEAD'}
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
          {/* Physiology Fatigue Notice & Auto-Fresh Button */}
          <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-200 max-w-2xl space-y-1">
              {fatiguedInSquadCount > 0 ? (
                <div className="text-amber-300 font-bold">
                  ⚠️ {fatiguedInSquadCount} selected rider{fatiguedInSquadCount === 1 ? ' carries' : 's carry'} elevated fatigue (peak{' '}
                  {Math.round(maxSquadFatigue)}/100 → up to -{(0.08 * maxSquadFatigue).toFixed(1)}% CP, -{(0.3 * maxSquadFatigue).toFixed(1)}% W&apos;, -{(0.2 * maxSquadFatigue).toFixed(1)}% Sprint).
                </div>
              ) : (
                <div className="text-emerald-300 font-semibold">
                  ✅ All {squadSize} selected riders are in the FRESH zone (0–15 Fatigue).
                </div>
              )}
              <div className="text-[11px] text-slate-300">
                Resting off-roster riders during this event grants <b className="text-[#00E5FF]">{skipRecoveryLabel}</b>. Active stage racers recover <b className="text-emerald-300">-{SEASON_STAGE_OVERNIGHT_RECOVERY} Fatigue</b> overnight{eventDays >= 10 ? ' plus -15 on the Stage 5 Rest Day' : ''}.
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 bg-[#121824] border border-[#2C3B59] px-2 py-1 text-xs">
                <span className="text-slate-400 text-[11px] mr-1">SQUAD SIZE:</span>
                {CUSTOM_TEAM_SIZE_OPTIONS.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    data-testid={`season-squad-size-${sz}`}
                    onClick={() => {
                      soundManager.playClick();
                      onChangeTeamSelection(
                        resizeStageRaceTeamSelection(normalizedSelection, sz, division)
                      );
                    }}
                    className={`px-1.5 py-0.5 border font-bold cursor-pointer whitespace-nowrap tabular-nums ${
                      squadSize === sz
                        ? 'bg-[#FFD700] text-[#121824] border-[#FFD700]'
                        : 'bg-[#1A2234] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                    }`}
                    title={
                      sz === defaultTeamSize
                        ? `${sz} riders/team (Default)`
                        : `${sz} riders/team`
                    }
                  >
                    {sz}{sz === defaultTeamSize ? '★' : ''}
                  </button>
                ))}
              </div>

              <button
                type="button"
                data-testid="season-autopick-fresh-btn"
                onClick={handleAutoPickFreshest}
                className="px-3 py-1.5 bg-[#121824] hover:bg-[#243049] border-2 border-[#00E5FF] text-[#00E5FF] hover:text-white font-pixel text-[10px] cursor-pointer"
              >
                🔄 AUTO-PICK {squadSize} FRESHEST RIDERS
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left Column: Selected Active Squad & Roles */}
            <div className="lg:col-span-6 bg-[#1A2234] border-2 border-[#FFD700]/80 p-3 flex flex-col">
              <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className="w-3.5 h-3.5 border border-white"
                    style={{ backgroundColor: palette.jersey }}
                  />
                  <span className="font-pixel text-xs text-[#FFD700]">
                    ACTIVE {squadSize}-RIDER SQUAD ({selectedSquadRows.length}/{squadSize})
                  </span>
                </div>
                <span className="text-[11px] text-slate-400">
                  Hover badge for full physiology preview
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
                  const p = row.physiology;
                  const tooltipText = buildFatigueTooltip(row);

                  return (
                    <div
                      key={row.pro.id}
                      data-testid={`season-squad-slot-${row.slotIdx}`}
                      title={tooltipText}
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
                          <span
                            data-testid={`season-squad-fatigue-badge-${row.slotIdx}`}
                            className={`px-1.5 py-0.5 border text-[10px] font-bold tabular-nums ${row.band.badgeBgClass} ${row.band.badgeBorderClass} ${row.band.textClass}`}
                          >
                            FATIGUE {Math.round(row.fatigue)}/100 · {row.band.label}
                          </span>
                          <span className="text-[#FFD700] font-bold text-xs tabular-nums">
                            ★{row.rating.toFixed(1)}
                          </span>
                        </div>
                      </div>

                      {/* 0-100 Fatigue Progress Bar */}
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-1.5 bg-[#070B14] border border-[#2C3B59] overflow-hidden">
                          <div
                            className={`h-full transition-all ${row.band.barColorClass}`}
                            style={{
                              width: `${Math.max(row.fatigue > 0 ? 3 : 0, Math.min(100, Math.round(row.fatigue)))}%`,
                            }}
                          />
                        </div>
                        <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                          Glyc Start:{' '}
                          <b
                            className={
                              p.startingGlycogenPercent < 100
                                ? 'text-amber-300'
                                : 'text-emerald-300'
                            }
                          >
                            {Math.round(p.startingGlycogenPercent)}%
                          </b>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-1 border-t border-[#2C3B59]/70">
                        <div className="flex items-center gap-1.5 flex-wrap">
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

                        {/* Compact Effective Physiology Preview */}
                        <div className="text-slate-300 tabular-nums text-[10.5px]">
                          <span className={p.cpPenaltyPercent > 0 ? 'text-amber-300 font-semibold' : ''}>
                            CP {p.effectiveCP}W{p.cpPenaltyPercent > 0 ? ` (-${p.cpPenaltyPercent}%)` : ''}
                          </span>
                          {' · '}
                          <span className={p.wPrimePenaltyPercent > 0 ? 'text-amber-300 font-semibold' : ''}>
                            W&apos; {(p.effectiveWPrimeMax / 1000).toFixed(1)}kJ
                            {p.wPrimePenaltyPercent > 0 ? ` (-${p.wPrimePenaltyPercent}%)` : ''}
                          </span>
                          {' · '}
                          <span className={p.sprintPenaltyPercent > 0 ? 'text-amber-300 font-semibold' : ''}>
                            Spr {p.effectiveSprintPower}W
                            {p.sprintPenaltyPercent > 0 ? ` (-${p.sprintPenaltyPercent}%)` : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Column: Full Team Roster Pool */}
            <div className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-col max-h-[470px]">
              <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2.5">
                <span className="font-pixel text-xs text-[#00E5FF]">
                  {userTeamName.toUpperCase()} ROSTER POOL ({teamRoster.length})
                </span>
                <span className="text-[11px] text-slate-400">
                  Click rider to add / remove · Off-squad rests
                </span>
              </div>

              <div className="overflow-y-auto space-y-1.5 pr-1 flex-1">
                {teamRoster.map((item) => {
                  const slotIdx = normalizedSelection.riderIds.indexOf(item.pro.id);
                  const inSquad = slotIdx !== -1;
                  const p = item.physiology;
                  const tooltipText = buildFatigueTooltip(item);

                  return (
                    <button
                      key={item.pro.id}
                      type="button"
                      data-testid={`season-pool-rider-${item.pro.id}`}
                      title={tooltipText}
                      onClick={() => handleToggleRiderInSquad(item.pro.id)}
                      className={`w-full p-2 text-left border-2 transition-colors flex flex-col gap-1 cursor-pointer ${
                        inSquad
                          ? 'bg-[#243049] border-[#FFD700] text-white'
                          : item.fatigue >= 40
                          ? 'bg-rose-950/20 border-rose-500/40 hover:border-rose-400 text-slate-200'
                          : item.fatigue > 15
                          ? 'bg-amber-950/15 border-amber-500/40 hover:border-amber-400 text-slate-200'
                          : 'bg-[#121824] border-[#2C3B59] hover:border-[#00E5FF] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 w-full">
                        <div className="min-w-0 flex items-center gap-1.5">
                          <span
                            className={`px-1.5 py-0.2 font-pixel text-[9px] border shrink-0 ${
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

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`px-1.5 py-0.5 border text-[10px] font-bold tabular-nums ${item.band.badgeBgClass} ${item.band.badgeBorderClass} ${item.band.textClass}`}
                          >
                            FATIGUE {Math.round(item.fatigue)}/100 ({item.band.label})
                          </span>
                          <span className="text-xs font-bold text-[#FFD700] tabular-nums">
                            ★{item.rating.toFixed(1)}
                          </span>
                        </div>
                      </div>

                      {/* Fatigue Bar + Effective Physiology Row */}
                      <div className="flex items-center gap-2 w-full">
                        <div className="w-20 h-1.5 bg-[#070B14] border border-[#2C3B59] overflow-hidden shrink-0">
                          <div
                            className={`h-full ${item.band.barColorClass}`}
                            style={{
                              width: `${Math.max(item.fatigue > 0 ? 4 : 0, Math.min(100, Math.round(item.fatigue)))}%`,
                            }}
                          />
                        </div>
                        <div className="text-[10.5px] text-slate-300 tabular-nums truncate flex-1">
                          CP:{' '}
                          <span className={p.cpPenaltyPercent > 0 ? 'text-amber-300 font-bold' : ''}>
                            {p.effectiveCP}W{p.cpPenaltyPercent > 0 ? ` (-${p.cpPenaltyPercent}%)` : ''}
                          </span>
                          {' · '}W&apos;:{' '}
                          <span className={p.wPrimePenaltyPercent > 0 ? 'text-amber-300 font-bold' : ''}>
                            {(p.effectiveWPrimeMax / 1000).toFixed(1)}kJ
                            {p.wPrimePenaltyPercent > 0 ? ` (-${p.wPrimePenaltyPercent}%)` : ''}
                          </span>
                          {' · '}Spr:{' '}
                          <span className={p.sprintPenaltyPercent > 0 ? 'text-amber-300 font-bold' : ''}>
                            {p.effectiveSprintPower}W
                            {p.sprintPenaltyPercent > 0 ? ` (-${p.sprintPenaltyPercent}%)` : ''}
                          </span>
                          {' · '}Glyc:{' '}
                          <span
                            className={
                              p.startingGlycogenPercent < 100
                                ? 'text-amber-300 font-bold'
                                : 'text-emerald-300'
                            }
                          >
                            {Math.round(p.startingGlycogenPercent)}%
                          </span>
                        </div>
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
            disabled={normalizedSelection.riderIds.length < squadSize}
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
