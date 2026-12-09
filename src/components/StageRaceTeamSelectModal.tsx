/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  CompetitionTarget,
  DifficultyLevel,
  StageRaceDefinition,
  StageRaceOpponentMode,
  StageRaceTeamSelection,
  TourDivision,
} from '../game/types.ts';
import { getTourBadgeEmoji } from '../game/tourBadges.ts';
import {
  calculateRiderRating,
  calculateSprintPower,
  clampTeamRaceCount,
  createCustomTeamPeloton,
  CUSTOM_TEAM_SIZE_OPTIONS,
  demoteLeaderSlotInSelection,
  getCountryFlag,
  getDefaultTeamSizeForDivision,
  getEffectiveLeaderCount,
  getEffectiveSquadSizeForSelection,
  getMaxEligibleTeamCount,
  getResolvedPlayerRiderIdInSelection,
  getRosterForDivision,
  getSelectedPlayerRoleInSquad,
  getTeamCountPresets,
  getTeamPalette,
  getTeamRoleForSlot,
  getWorldTourTeamSummaries,
  inferCompetitionTargetFromPhenotype,
  isLeaderTeamRole,
  promoteRiderSlotInSelection,
  resizeStageRaceTeamSelection,
  setPlayerDomestiqueMode,
  setPlayerRiderInSelection,
} from '../game/roster.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import { soundManager } from '../game/audio.ts';

interface StageRaceTeamSelectModalProps {
  isOpen: boolean;
  tourDivision: TourDivision;
  tour: StageRaceDefinition;
  teamSelection: StageRaceTeamSelection;
  onChangeTeamSelection: (selection: StageRaceTeamSelection) => void;
  difficulty: DifficultyLevel;
  onChangeDifficulty: (d: DifficultyLevel) => void;
  onBack: () => void;
  onNextToTactics: (teamSelection: StageRaceTeamSelection) => void;
}

const TARGET_OPTIONS: Array<{ id: CompetitionTarget; label: string }> = [
  { id: 'gc', label: 'GC' },
  { id: 'kom', label: 'KOM' },
  { id: 'sprint', label: 'Sprint' },
];

export const StageRaceTeamSelectModal: React.FC<StageRaceTeamSelectModalProps> = ({
  isOpen,
  tourDivision,
  tour,
  teamSelection,
  onChangeTeamSelection,
  difficulty,
  onChangeDifficulty,
  onBack,
  onNextToTactics,
}) => {
  const [teamQuery, setTeamQuery] = useState<string>('');

  const defaultTeamSize = getDefaultTeamSizeForDivision(tourDivision);
  const squadSize = getEffectiveSquadSizeForSelection(teamSelection, tourDivision);
  const divisionRoster = useMemo(() => getRosterForDivision(tourDivision), [tourDivision]);
  const allTeamSummaries = useMemo(
    () => getWorldTourTeamSummaries(squadSize, tourDivision),
    [squadSize, tourDivision]
  );
  const filteredTeamSummaries = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    if (!q) return allTeamSummaries;
    return allTeamSummaries.filter(
      (t) =>
        t.teamName.toLowerCase().includes(q) ||
        t.topRiderNames.some((n) => n.toLowerCase().includes(q))
    );
  }, [allTeamSummaries, teamQuery]);

  const activeTeamRoster = useMemo(() => {
    return divisionRoster
      .filter((r) => r.team === teamSelection.teamName)
      .map((pro) => ({
        pro,
        rating: calculateRiderRating(pro).rating,
        sprintWatts: calculateSprintPower(pro.criticalPower, pro.phenotype),
      }))
      .sort((a, b) => b.rating - a.rating);
  }, [divisionRoster, teamSelection.teamName]);

  const selectedSquadRiders = useMemo(() => {
    return teamSelection.riderIds
      .map((id) => activeTeamRoster.find((item) => item.pro.id === id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [teamSelection.riderIds, activeTeamRoster]);

  const opponentPreviewSquads = useMemo(() => {
    if (selectedSquadRiders.length < squadSize) return [];
    const peloton = createCustomTeamPeloton(teamSelection, tourDivision);
    const byTeam = new Map<
      string,
      {
        teamName: string;
        jerseyColor: string;
        leader?: { name: string; target?: CompetitionTarget; rating?: number };
        secondary?: { name: string; target?: CompetitionTarget; rating?: number };
        third?: { name: string; target?: CompetitionTarget; rating?: number };
        domestiqueCount: number;
      }
    >();
    for (const r of peloton) {
      if (r.isUserTeam) continue;
      const tName = r.team || 'Opponent';
      const entry = byTeam.get(tName) || {
        teamName: tName,
        jerseyColor: r.jerseyColor,
        domestiqueCount: 0,
      };
      if (r.teamRole === 'leader') {
        entry.leader = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else if (r.teamRole === 'secondary-leader') {
        entry.secondary = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else if (r.teamRole === 'third-leader') {
        entry.third = { name: r.name, target: r.teamTarget, rating: r.rating };
      } else {
        entry.domestiqueCount += 1;
      }
      byTeam.set(tName, entry);
    }
    return Array.from(byTeam.values());
  }, [teamSelection, selectedSquadRiders.length, tourDivision]);

  const teamCountPresets = useMemo(
    () => getTeamCountPresets(tourDivision, squadSize),
    [tourDivision, squadSize]
  );

  if (!isOpen) return null;

  const activeTeamPalette = getTeamPalette(teamSelection.teamName, tourDivision);
  const effectiveLeaderCount = Math.min(
    getEffectiveLeaderCount(teamSelection),
    Math.max(1, squadSize)
  ) as 1 | 2 | 3;
  const maxTeamCount = Math.max(2, getMaxEligibleTeamCount(tourDivision, squadSize));
  const effectiveTeamCount = clampTeamRaceCount(teamSelection.teamCount, tourDivision, squadSize);
  const isTeamComplete = selectedSquadRiders.length === squadSize;

  const handleChangeRidersPerTeam = (nextSize: number) => {
    soundManager.playClick();
    onChangeTeamSelection(resizeStageRaceTeamSelection(teamSelection, nextSize, tourDivision));
  };

  const handleSelectTeam = (teamName: string) => {
    soundManager.playClick();
    const roster = divisionRoster
      .filter((r) => r.team === teamName)
      .map((pro) => ({ pro, rating: calculateRiderRating(pro).rating }))
      .sort((a, b) => b.rating - a.rating);
    const topSquad = roster.slice(0, squadSize).map((item) => item.pro);
    const t0 = inferCompetitionTargetFromPhenotype(topSquad[0]?.phenotype);
    let t1 = inferCompetitionTargetFromPhenotype(topSquad[1]?.phenotype);
    if (t0 === 'gc' && t1 === 'gc' && topSquad[1]) {
      const lower = topSquad[1].phenotype.toLowerCase();
      if (lower.includes('sprinter') || lower.includes('lead-out') || lower.includes('classics')) {
        t1 = 'sprint';
      } else if (lower.includes('climber') || lower.includes('breakaway')) {
        t1 = 'kom';
      }
    }
    let t2 = inferCompetitionTargetFromPhenotype(topSquad[2]?.phenotype);
    const used = new Set([t0, t1]);
    if (used.has(t2)) {
      t2 = (['kom', 'sprint', 'gc'] as CompetitionTarget[]).find((t) => !used.has(t)) || t2;
    }
    onChangeTeamSelection({
      ...teamSelection,
      division: tourDivision,
      teamName,
      ridersPerTeam: squadSize,
      riderIds: topSquad.map((p) => p.id),
      leaderCount: effectiveLeaderCount,
      leaderTarget: t0,
      secondaryLeaderTarget: t1,
      thirdLeaderTarget: t2,
      teamCount: clampTeamRaceCount(teamSelection.teamCount, tourDivision, squadSize),
    });
  };

  const handleToggleRosterRider = (riderId: string) => {
    soundManager.playClick();
    const current = [...teamSelection.riderIds];
    const existingIdx = current.indexOf(riderId);
    if (existingIdx !== -1) {
      current.splice(existingIdx, 1);
      onChangeTeamSelection({ ...teamSelection, riderIds: current });
      return;
    }
    if (current.length < squadSize) {
      current.push(riderId);
    } else {
      current[squadSize - 1] = riderId;
    }
    onChangeTeamSelection({ ...teamSelection, riderIds: current });
  };

  const handleAutoBestSquad = () => {
    soundManager.playClick();
    const topIds = activeTeamRoster.slice(0, squadSize).map((item) => item.pro.id);
    onChangeTeamSelection({ ...teamSelection, riderIds: topIds });
  };

  const handlePromoteSlot = (fromIdx: number, toIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(promoteRiderSlotInSelection(teamSelection, fromIdx, toIdx));
  };

  const handleDemoteSlot = (slotIdx: 0 | 1 | 2) => {
    soundManager.playClick();
    onChangeTeamSelection(demoteLeaderSlotInSelection(teamSelection, slotIdx));
  };

  const resolvedPlayerId = getResolvedPlayerRiderIdInSelection(teamSelection);
  const playerRoleInSquad = getSelectedPlayerRoleInSquad(teamSelection);
  const isDomestiqueMode = playerRoleInSquad === 'domestique';

  const handleToggleDomestiqueMode = () => {
    soundManager.playClick();
    onChangeTeamSelection(setPlayerDomestiqueMode(teamSelection, !isDomestiqueMode));
  };

  const handleSetPlayerRider = (riderId: string) => {
    soundManager.playClick();
    onChangeTeamSelection(setPlayerRiderInSelection(teamSelection, riderId));
  };

  return (
    <div
      data-testid="stage-race-team-select-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-6xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[95vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-4 sm:p-5 flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-[#2C3B59] mb-3 flex-shrink-0">
            <div className="min-w-0">
              <div className="font-pixel text-[11px] text-[#00E5FF] uppercase tracking-widest">
                ★ STAGE RACE · STEP 2 OF 3: TEAM &amp; RIDER SELECT ·{' '}
                {tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR"} ★
              </div>
              <h2 className="font-pixel text-[18px] sm:text-[21px] text-[#FFD700] truncate">
                {getTourBadgeEmoji(tour)} {tour.name} · SQUAD &amp; RIVAL FIELD ({tour.stages.length} STAGES)
              </h2>
            </div>

            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
            >
              ← BACK TO STAGES
            </button>
          </div>

          {/* Main 3-Column Team Builder Body */}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 overflow-y-auto lg:overflow-hidden">
            {/* Left Column: Step 1 - Pick WorldTour Team */}
            <div className="w-full lg:w-72 flex-shrink-0 flex flex-col gap-2 overflow-hidden">
              <div className="flex items-center justify-between gap-2">
                <span className="font-pixel text-[11px] text-[#FFD700] uppercase">
                  1. CHOOSE {tourDivision === 'womens' ? "WOMEN'S" : "MEN'S"} SQUAD ({allTeamSummaries.length})
                </span>
                <span className="font-mono text-[11px] text-slate-400">Top {defaultTeamSize} Avg</span>
              </div>
              <input
                type="text"
                value={teamQuery}
                onChange={(e) => setTeamQuery(e.target.value)}
                placeholder="Search team or star rider..."
                className="w-full bg-[#0B0F1A] border-2 border-[#2C3B59] px-2 py-1 text-[13px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#00E5FF]"
              />
              <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
                {filteredTeamSummaries.map((team) => {
                  const isSelected = team.teamName === teamSelection.teamName;
                  return (
                    <button
                      key={team.teamName}
                      type="button"
                      onClick={() => handleSelectTeam(team.teamName)}
                      className={`w-full text-left p-2 border transition-all cursor-pointer flex items-center gap-2 ${
                        isSelected
                          ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                          : 'bg-[#121824] hover:bg-[#1C263B] border-[#2C3B59] hover:border-[#00E5FF]/60'
                      }`}
                    >
                      <span
                        className="w-4 h-7 border border-black shrink-0"
                        style={{
                          background: `linear-gradient(135deg, ${team.palette.jersey} 65%, ${team.palette.accent} 65%)`,
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[13px] font-bold text-white truncate">
                          {team.teamName}
                        </div>
                        <div className="font-mono text-xs text-slate-400 truncate">
                          {team.topRiderNames.map((n) => getRiderLastName(n)).join(', ')}
                        </div>
                      </div>
                      <div
                        className="text-right shrink-0 font-mono tabular-nums"
                        title={`Team Rating (Top ${team.squadSize} Avg): ★${team.teamRating.toFixed(1)}`}
                      >
                        <div className="text-[13px] font-bold text-[#FFD700]">
                          ★{team.teamRating.toFixed(1)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {team.riderCount} riders
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Center Column: Step 2 - Select 5 Riders from Team Roster */}
            <div className="flex-1 min-w-0 flex flex-col gap-2 overflow-hidden">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-3.5 h-3.5 border border-white/40 shrink-0"
                    style={{ backgroundColor: activeTeamPalette.jersey }}
                  />
                  <span className="font-pixel text-[11px] text-[#FFD700] uppercase truncate">
                    2. SELECT {squadSize} RIDERS · {teamSelection.teamName} ({selectedSquadRiders.length}/{squadSize})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleAutoBestSquad}
                  className="pixel-btn text-[11px] py-1 px-2 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
                >
                  ★ Auto Best {squadSize}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto bg-[#121824] border-2 border-[#2C3B59] divide-y divide-[#2C3B59]/70 pr-1">
                {activeTeamRoster.map((item) => {
                  const slotIndex = teamSelection.riderIds.indexOf(item.pro.id);
                  const isSelected = slotIndex !== -1;
                  const slotRole = isSelected
                    ? getTeamRoleForSlot(slotIndex, effectiveLeaderCount)
                    : undefined;
                  const slotLabel =
                    slotRole === 'leader'
                      ? 'L1 LEADER'
                      : slotRole === 'secondary-leader'
                      ? 'L2 CO-LDR'
                      : slotRole === 'third-leader'
                      ? 'L3 LEADER'
                      : isSelected
                      ? `DOM ${Math.max(1, slotIndex - effectiveLeaderCount + 1)}`
                      : '';

                  return (
                    <button
                      key={item.pro.id}
                      type="button"
                      onClick={() => handleToggleRosterRider(item.pro.id)}
                      className={`w-full text-left px-2.5 py-2 flex items-center justify-between gap-2 font-mono text-[13px] transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#1D2D44] hover:bg-[#243854] border-l-4 border-[#00E5FF]'
                          : 'bg-[#121824] hover:bg-[#1C263B]'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-5 h-5 flex items-center justify-center border font-bold text-xs shrink-0 ${
                            isSelected
                              ? 'bg-[#00E5FF] text-[#121824] border-[#00E5FF]'
                              : 'bg-[#0B0F1A] text-slate-400 border-[#3A4D73]'
                          }`}
                        >
                          {isSelected ? '✓' : '+'}
                        </span>
                        <span className="shrink-0">{getCountryFlag(item.pro.nationality)}</span>
                        <div className="min-w-0">
                          <div className="font-bold text-white truncate">
                            {item.pro.name}
                          </div>
                          <div className="text-xs text-slate-400 truncate">
                            {item.pro.phenotype} · {item.pro.weightKg}kg · CP {item.pro.criticalPower}W · SP {item.sprintWatts}W
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 tabular-nums">
                        {isSelected && (
                          <span
                            className={`text-[11px] font-pixel px-1.5 py-0.5 border whitespace-nowrap ${
                              slotRole === 'leader'
                                ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00] font-bold'
                                : slotRole === 'secondary-leader'
                                ? 'bg-[#00E5FF]/20 text-[#00E5FF] border-[#00E5FF] font-bold'
                                : slotRole === 'third-leader'
                                ? 'bg-violet-900/70 text-violet-200 border-violet-400 font-bold'
                                : 'bg-[#243049] text-slate-200 border-[#3A4D73]'
                            }`}
                          >
                            {slotLabel}
                          </span>
                        )}
                        <span className="font-bold text-[#FFD700] text-[13px] w-12 text-right">
                          ★{item.rating.toFixed(1)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Column: Step 3 (Roles & Targets) + Step 4 (Field Size & Opponents) */}
            <div className="w-full lg:w-[410px] flex-shrink-0 flex flex-col gap-2.5 overflow-y-auto pr-1">
              {/* Step 3: Hierarchy & Targets */}
              <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-pixel text-[11px] text-[#FFD700] uppercase">
                    3. ROLES &amp; TARGETS ({effectiveLeaderCount}/3 LDR)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="toggle-domestique-mode-btn"
                      onClick={handleToggleDomestiqueMode}
                      className={`px-2 py-0.5 border text-xs font-mono font-bold cursor-pointer whitespace-nowrap transition-colors ${
                        isDomestiqueMode
                          ? 'bg-emerald-600 text-white border-emerald-400 shadow-inner'
                          : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#3A4D73]'
                      }`}
                      title="Ride as a Domestique and receive live Team DS orders above the Squad HUD"
                    >
                      {isDomestiqueMode ? '🛡️ Domestique Mode: ON' : '🛡️ Domestique Mode'}
                    </button>
                    {selectedSquadRiders.length >= 2 && effectiveLeaderCount >= 2 && (
                      <button
                        type="button"
                        onClick={() => handlePromoteSlot(1, 0)}
                        className="px-2 py-0.5 bg-[#243049] hover:bg-[#2F3E5E] border border-[#FFD700]/70 text-[#FFD700] text-xs font-mono font-bold cursor-pointer whitespace-nowrap"
                        title="Swap Primary and Secondary Leaders"
                      >
                        ⇄ Swap L1 / L2
                      </button>
                    )}
                  </div>
                </div>

                {selectedSquadRiders.length === 0 ? (
                  <div className="text-[13px] font-mono text-slate-400 py-3 text-center">
                    Pick {squadSize} riders from the team roster to assign 1–3 Leaders &amp; Domestique roles.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {selectedSquadRiders.map((item, idx) => {
                      const slotRole = getTeamRoleForSlot(idx, effectiveLeaderCount);
                      const isL1 = slotRole === 'leader';
                      const isL2 = slotRole === 'secondary-leader';
                      const isL3 = slotRole === 'third-leader';
                      const isLeader = isLeaderTeamRole(slotRole);
                      const isYou = item.pro.id === resolvedPlayerId;
                      const domNumber = Math.max(1, idx - effectiveLeaderCount + 1);
                      const currentTarget = isL1
                        ? teamSelection.leaderTarget
                        : isL2
                        ? teamSelection.secondaryLeaderTarget
                        : isL3
                        ? teamSelection.thirdLeaderTarget || 'kom'
                        : null;

                      return (
                        <div
                          key={item.pro.id}
                          className={`p-2 border font-mono text-[13px] ${
                            isL1
                              ? 'bg-[#243049] border-2 border-[#FFD700]'
                              : isL2
                              ? 'bg-[#17283D] border border-[#00E5FF]/70'
                              : isL3
                              ? 'bg-[#231D38] border border-violet-400/70'
                              : 'bg-[#1A2234] border-[#2C3B59]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-pixel text-[10px] text-[#FFD700] shrink-0">
                                  {isL1 ? '👑 L1' : isL2 ? '⭐ L2' : isL3 ? '🎖️ L3' : `🛡️ DOM ${domNumber}`}
                                </span>
                                <span className="font-bold text-white truncate">
                                  {item.pro.name}
                                </span>
                                {isYou ? (
                                  <span
                                    data-testid={`player-you-badge-slot-${idx}`}
                                    className="px-1.5 py-0.5 bg-[#FFD700] text-[#121824] border border-[#FF8C00] font-pixel text-[9px] shrink-0"
                                  >
                                    YOU
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    data-testid={`set-player-rider-slot-${idx}`}
                                    onClick={() => handleSetPlayerRider(item.pro.id)}
                                    className="px-1.5 py-0.5 bg-[#0B0F1A] hover:bg-[#243049] text-[#00E5FF] border border-[#3A4D73] text-[10px] font-bold cursor-pointer shrink-0"
                                    title="Ride as this squad member"
                                  >
                                    Ride as YOU
                                  </button>
                                )}
                              </div>
                              <div className="text-xs text-slate-400 truncate">
                                {item.pro.phenotype} · ★{item.rating.toFixed(1)}
                              </div>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              {!isL1 && (
                                <button
                                  type="button"
                                  onClick={() => handlePromoteSlot(idx, 0)}
                                  className="px-1.5 py-0.5 bg-[#FFD700] hover:bg-[#FFE44D] border border-[#FF8C00] text-[#121824] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title="Promote to Primary Leader"
                                >
                                  ↑ L1
                                </button>
                              )}
                              {!isL1 && !isL2 && (
                                <button
                                  type="button"
                                  onClick={() => handlePromoteSlot(idx, 1)}
                                  className="px-1.5 py-0.5 bg-[#00E5FF]/20 hover:bg-[#00E5FF]/35 border border-[#00E5FF] text-[#00E5FF] text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title={
                                    effectiveLeaderCount < 2
                                      ? 'Promote to Secondary Leader (2 Leaders)'
                                      : 'Promote to Secondary Leader'
                                  }
                                >
                                  ↑ L2
                                </button>
                              )}
                              {!isL1 && effectiveLeaderCount >= 2 && !isL3 && (
                                <button
                                  type="button"
                                  onClick={() => handlePromoteSlot(idx, 2)}
                                  className="px-1.5 py-0.5 bg-violet-900/70 hover:bg-violet-800 border border-violet-400 text-violet-100 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title="Promote to 3rd Leader (3 Leaders)"
                                >
                                  ↑ L3
                                </button>
                              )}
                              {(isL1 || isL2 || isL3) && (
                                <button
                                  type="button"
                                  data-testid={`demote-slot-${idx}-btn`}
                                  onClick={() => handleDemoteSlot(isL1 ? 0 : isL2 ? 1 : 2)}
                                  className="px-1.5 py-0.5 bg-[#0B0F1A] hover:bg-[#243049] border border-[#3A4D73] text-slate-300 text-[11px] font-bold cursor-pointer whitespace-nowrap"
                                  title="Demote Leader to Domestique"
                                >
                                  ↓ DOM
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Target Selector for active Leaders */}
                          {isLeader && currentTarget && (
                            <div className="mt-1.5 flex items-center gap-1.5">
                              <span className="text-xs text-slate-300 font-bold shrink-0">
                                Target:
                              </span>
                              <div className="flex-1 grid grid-cols-3 gap-1">
                                {TARGET_OPTIONS.map((opt) => {
                                  const active = currentTarget === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() => {
                                        soundManager.playClick();
                                        if (isL1) {
                                          onChangeTeamSelection({
                                            ...teamSelection,
                                            leaderTarget: opt.id,
                                          });
                                        } else if (isL2) {
                                          onChangeTeamSelection({
                                            ...teamSelection,
                                            secondaryLeaderTarget: opt.id,
                                          });
                                        } else {
                                          onChangeTeamSelection({
                                            ...teamSelection,
                                            thirdLeaderTarget: opt.id,
                                          });
                                        }
                                      }}
                                      className={`py-1 px-1.5 text-xs font-bold border cursor-pointer transition-colors whitespace-nowrap ${
                                        active
                                          ? opt.id === 'gc'
                                            ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00]'
                                            : opt.id === 'kom'
                                            ? 'bg-[#E52521] text-white border-red-400'
                                            : 'bg-emerald-600 text-white border-emerald-400'
                                          : 'bg-[#0B0F1A] text-slate-300 border-[#2C3B59] hover:bg-[#1C263B]'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Step 4: Peloton Team Count & Opponent Selection Mode */}
              <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-pixel text-[11px] text-[#FFD700] uppercase">
                    4. FIELD SIZE &amp; OPPONENTS ({effectiveTeamCount - 1} RIVAL SQUADS)
                  </span>
                  <span className="font-mono text-xs font-bold text-[#00E5FF] tabular-nums">
                    {effectiveTeamCount} × {squadSize} = {effectiveTeamCount * squadSize} Riders
                  </span>
                </div>

                <div className="p-2 bg-[#1A2234] border border-[#2C3B59] space-y-2 font-mono">
                  <div className="flex items-center justify-between gap-2 flex-wrap pb-1.5 border-b border-[#2C3B59]/80">
                    <span className="text-xs font-bold text-slate-200">
                      Riders per Team:
                    </span>
                    <div className="flex items-center gap-1 text-xs">
                      {CUSTOM_TEAM_SIZE_OPTIONS.map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          data-testid={`stage-race-squad-size-${sz}`}
                          onClick={() => handleChangeRidersPerTeam(sz)}
                          className={`px-2 py-0.5 border font-bold cursor-pointer whitespace-nowrap tabular-nums ${
                            squadSize === sz
                              ? 'bg-[#FFD700] text-[#121824] border-[#FFD700]'
                              : 'bg-[#0B0F1A] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                          }`}
                          title={
                            sz === defaultTeamSize
                              ? `${sz} riders/team (Tour default)`
                              : `${sz} riders/team`
                          }
                        >
                          {sz}{sz === defaultTeamSize ? '★' : ''}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-200">
                      Teams in Stage Race ({squadSize} riders/team):
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        disabled={effectiveTeamCount <= 2}
                        onClick={() => {
                          soundManager.playClick();
                          onChangeTeamSelection({
                            ...teamSelection,
                            teamCount: Math.max(2, effectiveTeamCount - 1),
                          });
                        }}
                        className="w-6 h-6 font-pixel text-xs bg-[#243049] hover:bg-[#2F3E5E] text-white disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                      >
                        -
                      </button>
                      <input
                        type="number"
                        min={2}
                        max={maxTeamCount}
                        value={effectiveTeamCount}
                        onChange={(e) => {
                          const parsed = parseInt(e.target.value, 10);
                          if (!isNaN(parsed)) {
                            onChangeTeamSelection({
                              ...teamSelection,
                              teamCount: clampTeamRaceCount(parsed, tourDivision, squadSize),
                            });
                          }
                        }}
                        className="w-12 py-0.5 text-center text-[13px] font-bold bg-[#0B0F1A] text-[#00E5FF] border border-[#3A4D73] tabular-nums focus:outline-none focus:border-[#00E5FF]"
                      />
                      <button
                        type="button"
                        disabled={effectiveTeamCount >= maxTeamCount}
                        onClick={() => {
                          soundManager.playClick();
                          onChangeTeamSelection({
                            ...teamSelection,
                            teamCount: Math.min(maxTeamCount, effectiveTeamCount + 1),
                          });
                        }}
                        className="w-6 h-6 font-pixel text-xs bg-[#243049] hover:bg-[#2F3E5E] text-white disabled:opacity-40 border border-[#3A4D73] cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1 text-xs">
                    {teamCountPresets.map((cnt) => (
                      <button
                        key={cnt}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onChangeTeamSelection({ ...teamSelection, teamCount: cnt });
                        }}
                        className={`px-2 py-0.5 border font-bold cursor-pointer whitespace-nowrap ${
                          effectiveTeamCount === cnt
                            ? 'bg-[#00E5FF] text-[#121824] border-[#00E5FF]'
                            : 'bg-[#0B0F1A] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                        }`}
                      >
                        {cnt} Teams ({cnt * squadSize})
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-1.5">
                  {(
                    [
                      {
                        id: 'rival-match' as StageRaceOpponentMode,
                        title: '⚔️ Compete Directly (Rival Match)',
                        desc: `Matches ${effectiveTeamCount - 1} rival squads by rating & specialty against your 1–3 leaders & domestiques.`,
                      },
                      {
                        id: 'grand-tour-top5' as StageRaceOpponentMode,
                        title: `🏆 Grand Tour Top ${squadSize}`,
                        desc: `Top ${effectiveTeamCount - 1} rival teams field their strongest ${squadSize} riders with 1–3 leaders fitting each roster.`,
                      },
                    ]
                  ).map((mode) => {
                    const active = teamSelection.opponentMode === mode.id;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onChangeTeamSelection({ ...teamSelection, opponentMode: mode.id });
                        }}
                        className={`w-full text-left p-2 border cursor-pointer transition-all font-mono ${
                          active
                            ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[2px_2px_0px_#070B14]'
                            : 'bg-[#1A2234] hover:bg-[#1E2940] border-[#2C3B59]'
                        }`}
                      >
                        <div className={`text-[13px] font-bold ${active ? 'text-[#FFD700]' : 'text-white'}`}>
                          {mode.title}
                        </div>
                        <div className="text-xs text-slate-300 mt-0.5 leading-snug">
                          {mode.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {opponentPreviewSquads.length > 0 && (
                  <div className="pt-1.5 border-t border-[#2C3B59] space-y-1 font-mono text-xs">
                    <div className="text-[11px] font-bold text-[#00E5FF] uppercase">
                      Projected Opponent Leaders ({opponentPreviewSquads.length} Squads):
                    </div>
                    <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                      {opponentPreviewSquads.map((sq) => (
                        <div
                          key={sq.teamName}
                          className="flex items-center justify-between gap-1.5 bg-[#0B0F1A] px-1.5 py-0.5 border border-[#2C3B59]"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2.5 h-2.5 border border-white/40 shrink-0"
                              style={{ backgroundColor: sq.jerseyColor }}
                            />
                            <span className="font-bold text-slate-100 truncate max-w-[115px]">
                              {sq.teamName}
                            </span>
                          </div>
                          <span className="text-slate-400 truncate tabular-nums">
                            {sq.leader ? `${getRiderLastName(sq.leader.name)} (${(sq.leader.target || 'gc').toUpperCase()})` : ''}
                            {sq.secondary ? ` · ${getRiderLastName(sq.secondary.name)} (${(sq.secondary.target || 'gc').toUpperCase()})` : ''}
                            {sq.third ? ` · ${getRiderLastName(sq.third.name)} (${(sq.third.target || 'kom').toUpperCase()})` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Footer: Summary, Difficulty & Next to Team Tactics */}
          <div className="mt-3 pt-3 border-t-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-3 flex-shrink-0">
            <div className="flex flex-wrap items-center gap-2.5 text-[13px] font-mono">
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onBack();
                }}
                className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
              >
                ← BACK TO STAGES
              </button>

              <div className="flex items-center gap-2 bg-[#121824] px-2.5 py-1.5 border border-[#2C3B59]">
                <span
                  className="w-3 h-3 border border-white/40 shrink-0"
                  style={{ backgroundColor: activeTeamPalette.jersey }}
                />
                <span className="font-bold text-white max-w-[170px] truncate">
                  {teamSelection.teamName}
                </span>
                {selectedSquadRiders.length >= 1 && (
                  <span className="text-slate-300 hidden sm:inline">
                    · L1 {getRiderLastName(selectedSquadRiders[0].pro.name)} ({teamSelection.leaderTarget.toUpperCase()})
                    {effectiveLeaderCount >= 2 && selectedSquadRiders[1]
                      ? ` · L2 ${getRiderLastName(selectedSquadRiders[1].pro.name)} (${teamSelection.secondaryLeaderTarget.toUpperCase()})`
                      : ''}
                    {effectiveLeaderCount >= 3 && selectedSquadRiders[2]
                      ? ` · L3 ${getRiderLastName(selectedSquadRiders[2].pro.name)} (${(teamSelection.thirdLeaderTarget || 'kom').toUpperCase()})`
                      : ''}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                {(['easy', 'normal', 'hard', 'expert'] as DifficultyLevel[]).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onChangeDifficulty(lvl);
                    }}
                    className={`px-2 py-1 text-xs font-pixel border cursor-pointer whitespace-nowrap ${
                      difficulty === lvl
                        ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00] font-bold'
                        : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:bg-[#243049]'
                    }`}
                  >
                    {lvl.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              data-testid="stage-race-to-tactics-btn"
              disabled={!isTeamComplete}
              onClick={() => {
                soundManager.playClick();
                onNextToTactics(teamSelection);
              }}
              className="pixel-btn text-[13px] sm:text-[15px] py-2.5 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-45 disabled:cursor-not-allowed text-[#121824] font-bold flex items-center gap-2 cursor-pointer shadow-lg whitespace-nowrap"
            >
              <span>📋</span>
              <span>
                {!isTeamComplete
                  ? `SELECT ${squadSize} RIDERS (${selectedSquadRiders.length}/${squadSize})`
                  : 'NEXT: TEAM TACTICS →'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
