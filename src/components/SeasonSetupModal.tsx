/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  clampCustomTeamSize,
  CourseRoute,
  CUSTOM_TEAM_SIZE_OPTIONS,
  DIFFICULTY_PRESETS,
  DifficultyLevel,
  SeasonCalendarEvent,
  SeasonCampaignLevel,
  SeasonSaveData,
  SeasonSaveSlots,
  SeasonSlotIndex,
  StageRaceDefinition,
  TourDivision,
} from '../game/types.ts';
import {
  getUciCategoryMeta,
  normalizeRaceEventName,
  resolveUciRaceCategory,
  SEASON_CAMPAIGN_LEVEL_OPTIONS,
} from '../game/uciCategories.ts';
import {
  calculateRiderRating,
  getCountryFlag,
  getDefaultTeamSizeForDivision,
  getProRiderSprintPower,
  getRosterForDivision,
  getTeamPalette,
  getWorldTourTeamSummaries,
  resolveRiderWPrimeJoules,
} from '../game/roster.ts';
import {
  buildDefaultSeasonCalendar,
  createNewSeasonSaveData,
  getAvailableSeasonClassicRoutes,
  getAvailableSeasonStageRaces,
  getSeasonPelotonSize,
  getSeasonRidersPerTeam,
  getSortedSeasonTeamStandings,
  resolveSeasonMidRaceResume,
  SEASON_CALENDAR_SEQUENCE,
  SEASON_SLOT_COUNT,
  SEASON_TEAM_COUNT,
} from '../game/season.ts';
import type { SavedSingleRideData } from '../game/savedEvents.ts';
import {
  parseCourseRouteFromJson,
  parseStageRaceFromJson,
} from '../game/courseJsonPortable.ts';
import { soundManager } from '../game/audio.ts';

interface SeasonSetupModalProps {
  isOpen: boolean;
  tourDivision: TourDivision;
  onChangeTourDivision: (division: TourDivision) => void;
  seasonSlots: SeasonSaveSlots;
  savedSingleRides?: ReadonlyArray<SavedSingleRideData>;
  savedRoutes: CourseRoute[];
  savedCustomTours: StageRaceDefinition[];
  defaultDifficulty: DifficultyLevel;
  defaultTeamName?: string;
  initialConfigureSlot?: SeasonSlotIndex | null;
  onImportRouteJson?: (route: CourseRoute) => void;
  onImportStageRaceJson?: (tour: StageRaceDefinition) => void;
  onStartNewSeason: (seasonSave: SeasonSaveData) => void;
  onOpenSeasonHub: (slotIndex: SeasonSlotIndex) => void;
  onDeleteSeasonSlot: (slotIndex: SeasonSlotIndex) => void;
  onClose: () => void;
}

type SetupWizardPhase = 'slots' | 'team' | 'calendar';

export const SeasonSetupModal: React.FC<SeasonSetupModalProps> = ({
  isOpen,
  tourDivision,
  onChangeTourDivision,
  seasonSlots,
  savedSingleRides = [],
  savedRoutes,
  savedCustomTours,
  defaultDifficulty,
  defaultTeamName,
  initialConfigureSlot = null,
  onImportRouteJson,
  onImportStageRaceJson,
  onStartNewSeason,
  onOpenSeasonHub,
  onDeleteSeasonSlot,
  onClose,
}) => {
  const defaultSquadSize = getDefaultTeamSizeForDivision(tourDivision);
  const [ridersPerTeam, setRidersPerTeam] = useState<number>(defaultSquadSize);
  const squadSize = clampCustomTeamSize(ridersPerTeam, tourDivision);
  const seasonPelotonSize = getSeasonPelotonSize(tourDivision, squadSize);
  const teamSummaries = useMemo(
    () => getWorldTourTeamSummaries(squadSize, tourDivision),
    [squadSize, tourDivision]
  );
  const divisionRoster = useMemo(
    () => getRosterForDivision(tourDivision),
    [tourDivision]
  );

  const [wizardPhase, setWizardPhase] = useState<SetupWizardPhase>('slots');
  const [targetSlotIndex, setTargetSlotIndex] = useState<SeasonSlotIndex>(0);
  const [selectedTeamName, setSelectedTeamName] = useState<string>(
    defaultTeamName && teamSummaries.some((t) => t.teamName === defaultTeamName)
      ? defaultTeamName
      : teamSummaries[0]?.teamName || ''
  );
  const [difficulty, setDifficulty] = useState<DifficultyLevel>(defaultDifficulty);
  const [campaignLevel, setCampaignLevel] = useState<SeasonCampaignLevel>('mixed');
  const [seasonName, setSeasonName] = useState<string>('');
  const [calendarDraft, setCalendarDraft] = useState<SeasonCalendarEvent[]>(() =>
    buildDefaultSeasonCalendar(tourDivision, savedRoutes, savedCustomTours, 'mixed')
  );
  const [confirmDeleteSlot, setConfirmDeleteSlot] = useState<SeasonSlotIndex | null>(null);
  const [importFeedback, setImportFeedback] = useState<{
    type: 'ok' | 'err';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setRidersPerTeam(defaultSquadSize);
    const validTeam =
      defaultTeamName && teamSummaries.some((t) => t.teamName === defaultTeamName)
        ? defaultTeamName
        : teamSummaries[0]?.teamName || '';
    setSelectedTeamName(validTeam);
    setCampaignLevel('mixed');
    setCalendarDraft(
      buildDefaultSeasonCalendar(tourDivision, savedRoutes, savedCustomTours, 'mixed')
    );
    setConfirmDeleteSlot(null);
    setImportFeedback(null);
    if (initialConfigureSlot !== null && initialConfigureSlot !== undefined) {
      setTargetSlotIndex(initialConfigureSlot);
      setWizardPhase('team');
    } else {
      setWizardPhase('slots');
    }
  }, [isOpen, tourDivision, defaultSquadSize]);

  const availableClassicRoutes = useMemo(
    () => getAvailableSeasonClassicRoutes(savedRoutes),
    [savedRoutes]
  );

  const availableStageRaces = useMemo(
    () => getAvailableSeasonStageRaces(tourDivision, savedCustomTours, savedRoutes),
    [tourDivision, savedCustomTours, savedRoutes]
  );

  const selectedTeamSummary = useMemo(
    () =>
      teamSummaries.find((t) => t.teamName === selectedTeamName) ||
      teamSummaries[0],
    [teamSummaries, selectedTeamName]
  );

  const selectedTeamRoster = useMemo(() => {
    if (!selectedTeamSummary) return [];
    return divisionRoster
      .filter((r) => r.team === selectedTeamSummary.teamName)
      .map((pro) => ({
        pro,
        ratingInfo: calculateRiderRating(pro, tourDivision),
        wPrimeMax: resolveRiderWPrimeJoules(pro),
        sprintWatts: getProRiderSprintPower(pro),
      }))
      .sort((a, b) => b.ratingInfo.rating - a.ratingInfo.rating);
  }, [divisionRoster, selectedTeamSummary, tourDivision]);

  if (!isOpen) return null;

  const beginConfigureSlot = (slotIdx: SeasonSlotIndex) => {
    soundManager.playClick();
    setTargetSlotIndex(slotIdx);
    const defaultLabel = `${
      tourDivision === 'womens' ? "Women's" : "Men's"
    } WorldTour Season`;
    setSeasonName(defaultLabel);
    setCalendarDraft(
      buildDefaultSeasonCalendar(tourDivision, savedRoutes, savedCustomTours, campaignLevel)
    );
    setWizardPhase('team');
  };

  const handleSelectRouteForEvent = (eventIndex: number, routeId: string) => {
    const found = availableClassicRoutes.find((r) => r.id === routeId);
    if (!found) return;
    const foundName = normalizeRaceEventName(found.name);
    const usedElsewhere = calendarDraft.some(
      (evt) =>
        evt.eventIndex !== eventIndex &&
        evt.route &&
        (evt.route.id === found.id ||
          (foundName && normalizeRaceEventName(evt.route.name) === foundName))
    );
    if (usedElsewhere) return;
    soundManager.playClick();
    setCalendarDraft((prev) =>
      prev.map((evt) =>
        evt.eventIndex === eventIndex
          ? {
              ...evt,
              title: found.name,
              route: found,
            }
          : evt
      )
    );
  };

  const handleSelectTourForEvent = (eventIndex: number, tourId: string) => {
    const found = availableStageRaces.find((t) => t.id === tourId);
    if (!found) return;
    const foundName = normalizeRaceEventName(found.name);
    const usedElsewhere = calendarDraft.some(
      (evt) =>
        evt.eventIndex !== eventIndex &&
        evt.tour &&
        (evt.tour.id === found.id ||
          (foundName && normalizeRaceEventName(evt.tour.name) === foundName))
    );
    if (usedElsewhere) return;
    soundManager.playClick();
    setCalendarDraft((prev) =>
      prev.map((evt) =>
        evt.eventIndex === eventIndex
          ? {
              ...evt,
              title: found.name,
              tour: found,
            }
          : evt
      )
    );
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const fallbackName =
        file.name
          .replace(/\.(stage-race\.|route\.|gpx\.)?json$/i, '')
          .replace(/[_-]+/g, ' ')
          .trim() || undefined;
      // Try parsing as a Stage Race JSON first, then as a single Route JSON
      let importedTour: StageRaceDefinition | null = null;
      try {
        importedTour = parseStageRaceFromJson(text, { fallbackName });
      } catch {
        importedTour = null;
      }

      if (importedTour && importedTour.stages?.length > 0) {
        onImportStageRaceJson?.(importedTour);
        const isTdf = importedTour.name.toLowerCase().includes('tour de france');
        setCalendarDraft((prev) =>
          prev.map((evt) => {
            if (isTdf && evt.eventIndex === 8) {
              return {
                ...evt,
                title: importedTour!.name,
                tour: importedTour!,
              };
            }
            return evt;
          })
        );
        setImportFeedback({
          type: 'ok',
          message: `Imported stage race "${importedTour.name}" (${importedTour.stages.length} stages)${
            isTdf ? ' and assigned to Event 9 Finale!' : ' — available in Stage Race selectors!'
          }`,
        });
        soundManager.playClick();
        return;
      }

      const importedRoute = parseCourseRouteFromJson(text, { fallbackName });
      if (importedRoute) {
        onImportRouteJson?.(importedRoute);
        setImportFeedback({
          type: 'ok',
          message: `Imported classic course "${importedRoute.name}" (${importedRoute.totalDistanceKm} km) — available in Classic & Monument selectors!`,
        });
        soundManager.playClick();
        return;
      }

      setImportFeedback({
        type: 'err',
        message: 'Unrecognized JSON file format. Expected a Stage Race or Course Route JSON.',
      });
    } catch (err) {
      setImportFeedback({
        type: 'err',
        message: err instanceof Error ? err.message : 'Failed to parse JSON file.',
      });
    }
  };

  const handleConfirmCreateSeason = () => {
    if (!selectedTeamSummary) return;
    soundManager.playAttackChime();
    const newSave = createNewSeasonSaveData({
      slotIndex: targetSlotIndex,
      seasonName:
        seasonName.trim() ||
        `${tourDivision === 'womens' ? "Women's" : "Men's"} WorldTour Season`,
      division: tourDivision,
      userTeamName: selectedTeamSummary.teamName,
      difficulty,
      campaignLevel,
      calendar: calendarDraft,
      ridersPerTeam: squadSize,
    });
    onStartNewSeason(newSave);
  };

  return (
    <div
      data-testid="season-setup-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/90 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-5xl w-full bg-[#121824] border-3 border-[#00E5FF] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[94vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-pixel text-[10px] text-[#00E5FF] tracking-wider uppercase">
              {wizardPhase === 'slots'
                ? '★ WORLDTOUR SEASON CAMPAIGN · 3 SAVE SLOTS ★'
                : wizardPhase === 'team'
                ? `★ SEASON SLOT ${targetSlotIndex + 1} · STEP 1 OF 2: SELECT YOUR TEAM ★`
                : `★ SEASON SLOT ${targetSlotIndex + 1} · STEP 2 OF 2: 9-EVENT SEASON CALENDAR ★`}
            </div>
            <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] mt-0.5">
              {wizardPhase === 'slots'
                ? 'WORLDTOUR SEASON MODE'
                : wizardPhase === 'team'
                ? 'CHOOSE YOUR WORLDTOUR TEAM'
                : 'CONFIGURE 9-EVENT SEASON CALENDAR'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            {/* Division switcher */}
            <div className="inline-flex border-2 border-[#2C3B59] bg-[#121824] p-0.5">
              <button
                type="button"
                data-testid="season-division-mens"
                onClick={() => {
                  if (tourDivision !== 'mens') {
                    soundManager.playClick();
                    onChangeTourDivision('mens');
                  }
                }}
                className={`px-2.5 py-1 font-pixel text-[10px] cursor-pointer ${
                  tourDivision === 'mens'
                    ? 'bg-[#FFD700] text-[#121824] font-bold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                🚴‍♂️ MEN&apos;S
              </button>
              <button
                type="button"
                data-testid="season-division-womens"
                onClick={() => {
                  if (tourDivision !== 'womens') {
                    soundManager.playClick();
                    onChangeTourDivision('womens');
                  }
                }}
                className={`px-2.5 py-1 font-pixel text-[10px] cursor-pointer ${
                  tourDivision === 'womens'
                    ? 'bg-[#00E5FF] text-[#121824] font-bold'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                🚴‍♀️ WOMEN&apos;S
              </button>
            </div>

            <button
              type="button"
              data-testid="season-setup-close-btn"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="px-2.5 py-1 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-300 hover:text-white font-pixel text-xs cursor-pointer"
            >
              ✕ ESC
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-4 flex-1 font-mono">
          {wizardPhase === 'slots' && (
            <>
              <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 text-xs text-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-[#FFD700] font-bold">9-EVENT WORLDTOUR CAMPAIGN:</span>{' '}
                  Race <b className="text-[#00E5FF]">6 Classics</b> (4 Classics + 2 Monuments) and{' '}
                  <b className="text-[#FFD700]">3 Stage Races</b> (2 Stage Races +{' '}
                  {tourDivision === 'womens' ? 'Tour de France Femmes' : 'Tour de France'}) with{' '}
                  <b>{SEASON_TEAM_COUNT} Teams ({seasonPelotonSize} Riders)</b>, competition-scaled points (1x–4x),
                  persistent Team &amp; Individual leaderboards, and physiology-based 0–100 fatigue &amp; glycogen carry-over.
                </div>
              </div>

              {/* 3 Season Save Slots */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {Array.from({ length: SEASON_SLOT_COUNT }).map((_, idx) => {
                  const slotIdx = idx as SeasonSlotIndex;
                  const save = seasonSlots[slotIdx];

                  if (!save) {
                    return (
                      <div
                        key={slotIdx}
                        data-testid={`season-slot-card-${slotIdx}`}
                        className="bg-[#1A2234] border-2 border-dashed border-[#3A4D73] hover:border-[#00E5FF] p-4 flex flex-col justify-between min-h-[250px] transition-colors"
                      >
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-pixel text-[11px] text-[#00E5FF] bg-[#121824] border border-[#2C3B59] px-2 py-0.5">
                              SEASON SLOT {slotIdx + 1}
                            </span>
                            <span className="font-pixel text-[10px] text-slate-400">
                              EMPTY
                            </span>
                          </div>
                          <h3 className="font-pixel text-sm text-white mt-3">
                            NEW WORLDTOUR SEASON
                          </h3>
                          <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                            Select any WorldTour team, customize your 9-event calendar (6 Classics &amp; 3 Stage Races), and battle 18 teams for the Season title.
                          </p>
                        </div>

                        <button
                          type="button"
                          data-testid={`season-slot-new-btn-${slotIdx}`}
                          onClick={() => beginConfigureSlot(slotIdx)}
                          className="mt-4 w-full py-2.5 px-3 bg-gradient-to-b from-[#00E5FF] to-[#0099CC] hover:from-[#33ECFF] hover:to-[#00B8E6] text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[3px_3px_0px_#070B14] cursor-pointer"
                        >
                          + START NEW SEASON
                        </button>
                      </div>
                    );
                  }

                  const teamList = getSortedSeasonTeamStandings(save);
                  const userTeamRank =
                    teamList.findIndex((t) => t.teamName === save.userTeamName) + 1;
                  const userTeamPoints =
                    save.teamStandings[save.userTeamName]?.points ?? 0;
                  const currentEvt =
                    save.calendar[save.currentEventIndex] ||
                    save.calendar[save.calendar.length - 1];
                  const completedEventsCount = save.calendar.filter(
                    (e) => e.status === 'completed'
                  ).length;
                  const fatiguedCount = Object.values(save.fatiguedRiderIds || {}).filter(
                    (f) =>
                      (f.fatigue ?? (f.fatigued ? 25 : 0)) > 15 &&
                      save.riderStandings[f.riderId]?.teamName === save.userTeamName
                  ).length;
                  const palette = getTeamPalette(save.userTeamName, save.division);

                  return (
                    <div
                      key={slotIdx}
                      data-testid={`season-slot-card-${slotIdx}`}
                      className="bg-[#1A2234] border-2 border-[#FFD700] p-4 flex flex-col justify-between min-h-[250px] shadow-[4px_4px_0px_#070B14]"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1 mb-2">
                          <span className="font-pixel text-[10px] text-[#FFD700] bg-[#121824] border border-[#FFD700]/50 px-2 py-0.5">
                            SLOT {slotIdx + 1} ·{' '}
                            {save.division === 'womens' ? "WOMEN'S" : "MEN'S"} ·{' '}
                            {getSeasonRidersPerTeam(save)}/TEAM
                          </span>
                          <span
                            className={`font-pixel text-[10px] px-1.5 py-0.5 border ${
                              save.status === 'completed'
                                ? 'bg-emerald-950 text-emerald-300 border-emerald-400'
                                : 'bg-[#121824] text-[#00E5FF] border-[#00E5FF]/50'
                            }`}
                          >
                            {save.status === 'completed'
                              ? '🏆 COMPLETED'
                              : `EVENT ${save.currentEventIndex + 1}/9`}
                          </span>
                        </div>

                        <div className="flex items-center gap-2 mt-2">
                          <span
                            className="w-4 h-4 border border-white shrink-0"
                            style={{ backgroundColor: palette.jersey }}
                          />
                          <h3 className="font-pixel text-sm text-white truncate">
                            {save.userTeamName}
                          </h3>
                        </div>

                        <div className="mt-2.5 bg-[#121824] border border-[#2C3B59] p-2.5 text-xs space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Team Standing:</span>
                            <span className="text-[#FFD700] font-bold tabular-nums">
                              #{userTeamRank || 1} / {teamList.length} ({userTeamPoints} pts)
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">Progress:</span>
                            <span className="text-[#00E5FF] font-semibold tabular-nums">
                              {completedEventsCount} / 9 Events Done
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-400">
                              {save.status === 'completed' ? 'Finale:' : 'Up Next:'}
                            </span>
                            <span className="text-white truncate max-w-[155px]" title={currentEvt?.title}>
                              {currentEvt?.title}
                            </span>
                          </div>
                          {(() => {
                            const midResume = resolveSeasonMidRaceResume(save, savedSingleRides);
                            if (midResume?.kind === 'stage-race-mid') {
                              return (
                                <div className="text-[11px] text-amber-300 pt-0.5 tabular-nums">
                                  ⏱️ Saved Mid-Stage: Stage {midResume.stageNumber}/
                                  {midResume.totalStages} ({midResume.distanceKm.toFixed(1)} /{' '}
                                  {midResume.totalDistanceKm} km)
                                </div>
                              );
                            }
                            if (midResume?.kind === 'classic-mid') {
                              return (
                                <div className="text-[11px] text-amber-300 pt-0.5 tabular-nums">
                                  ⏱️ Saved Mid-Race: {midResume.distanceKm.toFixed(1)} /{' '}
                                  {midResume.totalDistanceKm} km
                                </div>
                              );
                            }
                            if (save.activeStageRaceSave) {
                              return (
                                <div className="text-[11px] text-amber-300 pt-0.5">
                                  ⏱️ Mid-Tour: Stage {save.activeStageRaceSave.currentStageIndex + 1}/
                                  {save.activeStageRaceSave.tour.stages.length}
                                </div>
                              );
                            }
                            return null;
                          })()}
                          {fatiguedCount > 0 && (
                            <div className="text-[11px] text-amber-300 pt-0.5">
                              ⚡ {fatiguedCount} Squad Rider{fatiguedCount === 1 ? '' : 's'} Carrying Fatigue (&gt;15/100)
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-4 space-y-1.5">
                        <button
                          type="button"
                          data-testid={`season-slot-open-btn-${slotIdx}`}
                          onClick={() => {
                            soundManager.playClick();
                            onOpenSeasonHub(slotIdx);
                          }}
                          className="w-full py-2 px-3 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[2px_2px_0px_#070B14] cursor-pointer"
                        >
                          {save.status === 'completed'
                            ? '🏆 VIEW SEASON HUB'
                            : '▶ RESUME SEASON'}
                        </button>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid={`season-slot-overwrite-btn-${slotIdx}`}
                            onClick={() => beginConfigureSlot(slotIdx)}
                            className="flex-1 py-1.5 px-2 bg-[#121824] hover:bg-[#243049] text-slate-300 hover:text-white border border-[#2C3B59] font-pixel text-[10px] cursor-pointer"
                          >
                            NEW SEASON
                          </button>
                          {confirmDeleteSlot === slotIdx ? (
                            <button
                              type="button"
                              data-testid={`season-slot-confirm-delete-btn-${slotIdx}`}
                              onClick={() => {
                                soundManager.playClick();
                                onDeleteSeasonSlot(slotIdx);
                                setConfirmDeleteSlot(null);
                              }}
                              className="py-1.5 px-2 bg-rose-700 hover:bg-rose-600 text-white border border-rose-300 font-pixel text-[10px] cursor-pointer"
                            >
                              CONFIRM DELETE
                            </button>
                          ) : (
                            <button
                              type="button"
                              data-testid={`season-slot-delete-btn-${slotIdx}`}
                              onClick={() => {
                                soundManager.playClick();
                                setConfirmDeleteSlot(slotIdx);
                              }}
                              className="py-1.5 px-2 bg-[#121824] hover:bg-rose-950 text-rose-300 border border-rose-500/40 font-pixel text-[10px] cursor-pointer"
                            >
                              DELETE
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {wizardPhase === 'team' && (
            <>
              <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 text-xs text-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex-1 min-w-[240px]">
                  <span className="text-[#00E5FF] font-bold">TEAM SELECTION &amp; SQUAD SIZE:</span>{' '}
                  Choose any WorldTour team and racing squad size below. You will pick your{' '}
                  <b className="text-[#FFD700]">{squadSize}-rider squad &amp; leaders</b> at the start
                  of each Classic and Stage Race ({SEASON_TEAM_COUNT} Teams · {seasonPelotonSize} Riders) to manage{' '}
                  <b className="text-amber-300">0–100 physiology fatigue</b> across the 26-day calendar.
                </div>

                <div className="bg-[#121824] border border-[#2C3B59] px-2.5 py-2 shrink-0">
                  <div className="text-[10px] font-pixel text-[#FFD700] uppercase mb-1">
                    RIDERS / TEAM (PELOTON: {seasonPelotonSize})
                  </div>
                  <div className="flex items-center gap-1 font-mono text-xs">
                    {CUSTOM_TEAM_SIZE_OPTIONS.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        data-testid={`season-setup-squad-size-${sz}`}
                        onClick={() => {
                          soundManager.playClick();
                          setRidersPerTeam(sz);
                          const nextSummaries = getWorldTourTeamSummaries(sz, tourDivision);
                          if (
                            selectedTeamName &&
                            !nextSummaries.some((t) => t.teamName === selectedTeamName) &&
                            nextSummaries[0]
                          ) {
                            setSelectedTeamName(nextSummaries[0].teamName);
                          }
                        }}
                        className={`px-2 py-0.5 border font-bold cursor-pointer whitespace-nowrap tabular-nums ${
                          squadSize === sz
                            ? 'bg-[#FFD700] text-[#121824] border-[#FFD700]'
                            : 'bg-[#1A2234] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                        }`}
                        title={
                          sz === defaultSquadSize
                            ? `${sz} riders/team (Default)`
                            : `${sz} riders/team`
                        }
                      >
                        {sz}{sz === defaultSquadSize ? '★' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Left Column: All Division Teams List */}
                <div className="lg:col-span-6 bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-col max-h-[430px]">
                  <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2">
                    <span className="font-pixel text-xs text-[#FFD700]">
                      WORLDTOUR TEAMS ({teamSummaries.length})
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Sorted by Top-{squadSize} Avg
                    </span>
                  </div>

                  <div className="overflow-y-auto space-y-1.5 pr-1 flex-1">
                    {teamSummaries.map((team, idx) => {
                      const isSelected = team.teamName === selectedTeamSummary?.teamName;
                      return (
                        <button
                          key={team.teamName}
                          type="button"
                          data-testid={`season-select-team-${idx}`}
                          onClick={() => {
                            soundManager.playClick();
                            setSelectedTeamName(team.teamName);
                          }}
                          className={`w-full p-2.5 text-left border-2 transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                            isSelected
                              ? 'bg-[#243049] border-[#FFD700] text-white'
                              : 'bg-[#121824] border-[#2C3B59] hover:border-[#00E5FF] text-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="font-mono text-xs text-slate-400 w-5 tabular-nums">
                              #{idx + 1}
                            </span>
                            <span
                              className="w-4 h-4 border border-white/80 shrink-0"
                              style={{ backgroundColor: team.palette.jersey }}
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-xs sm:text-sm truncate text-white">
                                {team.teamName}
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">
                                {team.topRiderNames.join(' · ')}
                              </div>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="text-xs font-bold text-[#FFD700] tabular-nums">
                              ★ {team.teamRating.toFixed(1)}
                            </div>
                            <div className="text-[10px] text-slate-400 tabular-nums">
                              {team.riderCount} Riders
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Right Column: Selected Team Roster Preview & Difficulty */}
                <div className="lg:col-span-6 flex flex-col gap-3">
                  {/* Difficulty Selector */}
                  <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3">
                    <div className="font-pixel text-xs text-[#00E5FF] mb-2">
                      SEASON DIFFICULTY
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {(['easy', 'normal', 'hard', 'expert'] as DifficultyLevel[]).map(
                        (lvl) => {
                          const preset = DIFFICULTY_PRESETS[lvl];
                          const active = difficulty === lvl;
                          return (
                            <button
                              key={lvl}
                              type="button"
                              data-testid={`season-difficulty-${lvl}`}
                              onClick={() => {
                                soundManager.playClick();
                                setDifficulty(lvl);
                              }}
                              className={`p-2 border-2 text-left cursor-pointer transition-colors ${
                                active
                                  ? 'bg-[#243049] border-[#FFD700] text-white'
                                  : 'bg-[#121824] border-[#2C3B59] hover:border-slate-400 text-slate-300'
                              }`}
                            >
                              <div className="font-pixel text-[11px] text-[#FFD700]">
                                {preset.name.toUpperCase()}
                              </div>
                              <div className="text-[10px] text-slate-400 mt-0.5">
                                {preset.badge}
                              </div>
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>

                  {/* Full Team Roster Pool Preview */}
                  <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex-1 flex flex-col max-h-[300px]">
                    <div className="flex items-center justify-between border-b border-[#2C3B59] pb-2 mb-2">
                      <div className="flex items-center gap-2">
                        {selectedTeamSummary && (
                          <span
                            className="w-3.5 h-3.5 border border-white"
                            style={{ backgroundColor: selectedTeamSummary.palette.jersey }}
                          />
                        )}
                        <span className="font-pixel text-xs text-white truncate">
                          {selectedTeamSummary?.teamName} ROSTER ({selectedTeamRoster.length})
                        </span>
                      </div>
                      <span className="text-[11px] text-[#00E5FF]">
                        Pick {squadSize} before each race
                      </span>
                    </div>

                    <div className="overflow-y-auto space-y-1 pr-1 flex-1">
                      {selectedTeamRoster.map(({ pro, ratingInfo, wPrimeMax, sprintWatts }) => (
                        <div
                          key={pro.id}
                          className="flex items-center justify-between px-2.5 py-1.5 bg-[#121824] border border-[#2C3B59] text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span>{getCountryFlag(pro.nationality)}</span>
                            <span className="font-bold text-white truncate">
                              {pro.name}
                            </span>
                            <span className="text-[11px] text-[#00E5FF] truncate">
                              [{pro.phenotype}]
                            </span>
                          </div>
                          <div className="flex items-center gap-3 shrink-0 tabular-nums">
                            <span className="text-slate-300">
                              {pro.criticalPower}W CP
                            </span>
                            <span className="text-slate-400 hidden sm:inline">
                              {(wPrimeMax / 1000).toFixed(1)}kJ W&apos;
                            </span>
                            <span className="text-slate-400 hidden md:inline">
                              {sprintWatts}W Spr
                            </span>
                            <span className="text-[#FFD700] font-bold">
                              ★{ratingInfo.rating.toFixed(1)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}

          {wizardPhase === 'calendar' && (
            <>
              {/* Calendar Top Rules & Inline JSON Import */}
              <div className="bg-[#1A2234] border-2 border-[#2C3B59] p-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-200 max-w-3xl leading-relaxed">
                  <span className="text-[#FFD700] font-bold">9-EVENT SCHEDULE ORDER:</span>{' '}
                  Stage Race 1 → Classic 1 → Classic 2 → Monument 1 → Stage Race 2 → Classic 3 → Classic 4 → Monument 2 →{' '}
                  <b className="text-[#FFD700]">
                    {tourDivision === 'womens' ? 'Tour de France Femmes' : 'Tour de France'}
                  </b>
                  .
                  <div className="text-[11px] text-slate-400 mt-1">
                    • <b>WorldTour (1.UWT/2.UWT):</b> Full star rosters, no lookahead rest gate · Top 40 GC/Monument points.
                    <br />• <b>ProSeries (1.Pro/2.Pro):</b> Fatigue-aware AI rotation around WT targets · Top 30 GC/Classic points.
                    <br />• <b>Class 1 (1.1/2.1):</b> Tier 1 marquee captains rest while development squads battle for wins.
                    <br />• <b>Competition Multiplier:</b> Top 10 entrants avg rating &gt;85 = <b className="text-[#FFD700]">4x</b> · &gt;80 = <b className="text-[#00E5FF]">2x</b> · &gt;75 = <b className="text-emerald-300">1.5x</b> · Otherwise <b>1x</b>.
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-pixel text-[#00E5FF] mr-1">
                      CAMPAIGN LEVEL:
                    </span>
                    {SEASON_CAMPAIGN_LEVEL_OPTIONS.map((level) => {
                      const active = campaignLevel === level;
                      const label =
                        level === 'mixed'
                          ? 'Mixed'
                          : level === 'worldtour'
                            ? 'WorldTour'
                            : level === 'proseries'
                              ? 'ProSeries'
                              : 'Class 1';
                      return (
                        <button
                          key={level}
                          type="button"
                          data-testid={`season-campaign-level-${level}`}
                          aria-pressed={active}
                          onClick={() => {
                            soundManager.playClick();
                            setCampaignLevel(level);
                            setCalendarDraft(
                              buildDefaultSeasonCalendar(
                                tourDivision,
                                savedRoutes,
                                savedCustomTours,
                                level
                              )
                            );
                          }}
                          className={`px-2.5 py-1 text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                              : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF] hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col items-end gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportJsonFile}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="season-import-json-btn"
                    onClick={() => {
                      soundManager.playClick();
                      fileInputRef.current?.click();
                    }}
                    className="px-3 py-2 bg-[#121824] hover:bg-[#243049] border-2 border-[#00E5FF] text-[#00E5FF] hover:text-white font-pixel text-[10px] cursor-pointer shadow-[2px_2px_0px_#070B14]"
                  >
                    📥 IMPORT TOUR / COURSE .JSON
                  </button>
                  <span className="text-[10px] text-slate-400">
                    Supports Tour de France.json or custom courses
                  </span>
                </div>
              </div>

              {importFeedback && (
                <div
                  className={`p-2.5 border-2 text-xs font-mono ${
                    importFeedback.type === 'ok'
                      ? 'bg-emerald-950/90 border-emerald-400 text-emerald-200'
                      : 'bg-rose-950/90 border-rose-400 text-rose-200'
                  }`}
                >
                  {importFeedback.type === 'ok' ? '✅ ' : '⚠️ '}
                  {importFeedback.message}
                </div>
              )}

              {/* 9-Event Calendar Grid */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {calendarDraft.map((evt) => {
                  const seq = SEASON_CALENDAR_SEQUENCE[evt.eventIndex];
                  const isStageRaceSlot =
                    evt.slotType === 'stage-race' || evt.slotType === 'grand-tour';
                  const uciMeta = getUciCategoryMeta(
                    resolveUciRaceCategory({
                      uciCategory: evt.uciCategory,
                      name: evt.title,
                      stageCount: evt.tour?.stages?.length ?? evt.totalDays,
                      isMonument: evt.slotType === 'monument',
                      isGrandTour: evt.slotType === 'grand-tour',
                    }),
                    { isStageRace: isStageRaceSlot, division: tourDivision }
                  );

                  return (
                    <div
                      key={evt.eventIndex}
                      data-testid={`season-calendar-slot-${evt.eventIndex}`}
                      className={`p-3 border-2 flex flex-col justify-between gap-2 ${
                        evt.slotType === 'grand-tour'
                          ? 'bg-[#242214] border-[#FFD700]'
                          : evt.slotType === 'monument'
                          ? 'bg-[#1D1A30] border-amber-400/80'
                          : evt.slotType === 'stage-race'
                          ? 'bg-[#1A2234] border-[#00E5FF]/70'
                          : 'bg-[#1A2234] border-[#2C3B59]'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1 mb-1.5">
                          <span
                            className={`font-pixel text-[10px] px-1.5 py-0.5 border ${
                              evt.slotType === 'grand-tour'
                                ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                : evt.slotType === 'monument'
                                ? 'bg-amber-400/20 text-amber-300 border-amber-400/60'
                                : evt.slotType === 'stage-race'
                                ? 'bg-[#00E5FF]/15 text-[#00E5FF] border-[#00E5FF]/50'
                                : 'bg-[#121824] text-slate-300 border-[#2C3B59]'
                            }`}
                          >
                            #{evt.eventIndex + 1} · {seq?.shortBadge}
                          </span>
                          <span
                            className={`text-[10px] font-mono font-bold px-1.5 py-0.5 border whitespace-nowrap ${uciMeta.badgeClass}`}
                          >
                            {uciMeta.label} · {uciMeta.uciCode}
                          </span>
                        </div>

                        {isStageRaceSlot ? (
                          <div className="space-y-1.5">
                            <label className="block text-[10px] text-slate-400 uppercase">
                              {evt.slotType === 'grand-tour'
                                ? tourDivision === 'womens'
                                  ? 'Grand Tour Finale (Tour de France Femmes):'
                                  : 'Grand Tour Finale (Tour de France):'
                                : 'Select Shorter Stage Race:'}
                            </label>
                            <select
                              data-testid={`season-slot-select-${evt.eventIndex}`}
                              value={evt.tour?.id || ''}
                              onChange={(e) =>
                                handleSelectTourForEvent(evt.eventIndex, e.target.value)
                              }
                              className="w-full bg-[#121824] border-2 border-[#2C3B59] focus:border-[#FFD700] text-white text-xs px-2 py-1.5 font-mono cursor-pointer"
                            >
                              {availableStageRaces
                                .filter((tour) => {
                                  if (tour.id === evt.tour?.id) return true;
                                  const normName = normalizeRaceEventName(tour.name);
                                  return !calendarDraft.some(
                                    (other) =>
                                      other.eventIndex !== evt.eventIndex &&
                                      other.tour &&
                                      (other.tour.id === tour.id ||
                                        (normName &&
                                          normalizeRaceEventName(other.tour.name) === normName))
                                  );
                                })
                                .map((tour) => (
                                  <option key={tour.id} value={tour.id}>
                                    {tour.name} ({tour.stages.length} Stage
                                    {tour.stages.length === 1 ? '' : 's'})
                                  </option>
                                ))}
                            </select>
                            {evt.tour && (
                              <div className="text-[11px] text-slate-300 flex items-center justify-between pt-0.5">
                                <span>
                                  {evt.tour.stages.length} Stages · 18 Teams
                                </span>
                                <span className="text-[#FFD700]">
                                  GC Base 100 · Stage/KOM/Spr 25
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <label className="block text-[10px] text-slate-400 uppercase">
                              {evt.slotType === 'monument'
                                ? 'Select Monument Course:'
                                : 'Select One-Day Classic Course:'}
                            </label>
                            <select
                              data-testid={`season-slot-select-${evt.eventIndex}`}
                              value={evt.route?.id || ''}
                              onChange={(e) =>
                                handleSelectRouteForEvent(evt.eventIndex, e.target.value)
                              }
                              className="w-full bg-[#121824] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-xs px-2 py-1.5 font-mono cursor-pointer"
                            >
                              {availableClassicRoutes
                                .filter((route) => {
                                  if (route.id === evt.route?.id) return true;
                                  const normName = normalizeRaceEventName(route.name);
                                  return !calendarDraft.some(
                                    (other) =>
                                      other.eventIndex !== evt.eventIndex &&
                                      other.route &&
                                      (other.route.id === route.id ||
                                        (normName &&
                                          normalizeRaceEventName(other.route.name) === normName))
                                  );
                                })
                                .map((route) => (
                                  <option key={route.id} value={route.id}>
                                    {route.name} ({route.totalDistanceKm}km · +
                                    {route.totalAscentMeters}m)
                                  </option>
                                ))}
                            </select>
                            {evt.route && (
                              <div className="text-[11px] text-slate-300 flex items-center justify-between pt-0.5">
                                <span>
                                  {evt.route.totalDistanceKm} km (+
                                  {evt.route.totalAscentMeters}m)
                                </span>
                                <span className="text-[#00E5FF]">
                                  {evt.slotType === 'monument'
                                    ? 'Top 40 · Base 100'
                                    : 'Top 30 · Base 100'}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-4 py-3 bg-[#1A2234] border-t-2 border-[#2C3B59] flex items-center justify-between gap-2">
          {wizardPhase === 'slots' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onClose();
                }}
                className="px-4 py-2 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-200 font-pixel text-xs cursor-pointer"
              >
                ← TITLE MENU
              </button>
              <div className="text-xs font-mono text-slate-400">
                3 Persistent Season Slots · Saved Locally &amp; via Cloud Sync
              </div>
            </>
          ) : wizardPhase === 'team' ? (
            <>
              <button
                type="button"
                data-testid="season-back-to-slots-btn"
                onClick={() => {
                  soundManager.playClick();
                  setWizardPhase('slots');
                }}
                className="px-4 py-2 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-200 font-pixel text-xs cursor-pointer"
              >
                ← BACK TO SLOTS
              </button>
              <button
                type="button"
                data-testid="season-next-to-calendar-btn"
                onClick={() => {
                  soundManager.playClick();
                  setWizardPhase('calendar');
                }}
                className="px-5 py-2.5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[3px_3px_0px_#070B14] cursor-pointer"
              >
                NEXT: 9-EVENT CALENDAR →
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-testid="season-back-to-team-btn"
                onClick={() => {
                  soundManager.playClick();
                  setWizardPhase('team');
                }}
                className="px-4 py-2 bg-[#121824] hover:bg-[#243049] border-2 border-[#2C3B59] text-slate-200 font-pixel text-xs cursor-pointer"
              >
                ← BACK TO TEAM SELECT
              </button>
              <button
                type="button"
                data-testid="season-confirm-start-btn"
                onClick={handleConfirmCreateSeason}
                className="px-5 py-2.5 bg-gradient-to-b from-[#00E5FF] to-[#0099CC] hover:from-[#33ECFF] hover:to-[#00B8E6] text-[#121824] font-pixel text-xs font-bold border-2 border-[#070B14] shadow-[3px_3px_0px_#070B14] cursor-pointer"
              >
                🚀 LAUNCH SEASON CAMPAIGN →
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
