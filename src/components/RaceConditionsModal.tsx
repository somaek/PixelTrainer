/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  BluetoothTelemetryState,
  CourseRoute,
  DifficultyLevel,
  TourDivision,
  UserPowerProfile,
} from '../game/types.ts';
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculateRiderRating,
  clampCustomTeamSize,
  getProRiderSprintPower,
  clampTeamRaceCount,
  clampWorldChampionshipsPelotonSize,
  CUSTOM_TEAM_SIZE_OPTIONS,
  DEFAULT_TEAM_RACE_TEAM_COUNT,
  getCountryFlag,
  getCountryRiderCount,
  getDefaultTeamSizeForDivision,
  getMaxEligibleTeamCount,
  getRosterForDivision,
  getTeamCountPresets,
  getTeamPalette,
  getWorldChampionshipsPelotonPresets,
  PelotonMakeup,
} from '../game/roster.ts';
import {
  getMaxWorldChampionshipsPelotonSize,
  getNationalTeamDisplayName,
  getNationalTeamSpec,
  NATIONAL_CHAMPIONSHIPS_MAX_RIDERS,
  NATIONAL_CHAMPIONSHIPS_MIN_RIDERS,
  WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
} from '../game/nationalTeams.ts';
import { soundManager } from '../game/audio.ts';
import {
  analyzeRouteNutrition,
  formatDurationMinutes,
  resolveCourseFeedStations,
} from '../game/nutrition.ts';
import { GROUP_RIDE_ORDER_OPTIONS } from '../game/groupRide.ts';

interface RaceConditionsModalProps {
  isOpen: boolean;
  tourDivision?: TourDivision;
  selectedPlayerRider: ProRiderDefinition;
  activeRoute: CourseRoute;
  pelotonSize: number;
  onChangePelotonSize: (size: number) => void;
  teamCount?: number;
  onChangeTeamCount?: (count: number) => void;
  ridersPerTeam?: number;
  onChangeRidersPerTeam?: (size: number) => void;
  makeup: PelotonMakeup;
  onChangeMakeup: (makeup: PelotonMakeup) => void;
  difficulty: DifficultyLevel;
  onChangeDifficulty: (difficulty: DifficultyLevel) => void;
  onBack: () => void;
  onLaunchRace: () => void;
  userPowerProfile?: UserPowerProfile;
  bleState?: BluetoothTelemetryState;
  onOpenTrainerSetup?: () => void;
  hideGroupRideOption?: boolean;
  stepBadgeLabel?: string;
}

export const RaceConditionsModal: React.FC<RaceConditionsModalProps> = ({
  isOpen,
  tourDivision = 'mens',
  selectedPlayerRider,
  activeRoute,
  pelotonSize,
  onChangePelotonSize,
  teamCount,
  onChangeTeamCount,
  ridersPerTeam,
  onChangeRidersPerTeam,
  makeup,
  onChangeMakeup,
  difficulty,
  onChangeDifficulty,
  onBack,
  onLaunchRace,
  userPowerProfile,
  bleState,
  onOpenTrainerSetup,
  hideGroupRideOption = true,
  stepBadgeLabel,
}) => {
  const [inputVal, setInputVal] = useState<string>(pelotonSize.toString());
  if (!isOpen) return null;
  const defaultTeamSize = getDefaultTeamSizeForDivision(tourDivision);
  const teamSquadSize = clampCustomTeamSize(ridersPerTeam, tourDivision);
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(tourDivision, teamSquadSize));
  const effectiveTeamCount = clampTeamRaceCount(teamCount, tourDivision, teamSquadSize);
  const teamPresets = getTeamCountPresets(tourDivision, teamSquadSize);
  const ratingInfo = calculateRiderRating(selectedPlayerRider, tourDivision);
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRoster = getRosterForDivision(tourDivision);
  const rosterCount = divisionRoster.length;
  const playerTeamRosterCount = divisionRoster.filter(
    (r) => r.team === selectedPlayerRider.team
  ).length;
  const playerCountryCode = (selectedPlayerRider.nationality || '').toUpperCase().trim();
  const playerCountryName = getNationalTeamDisplayName(playerCountryCode);
  const playerCountryFlag = getCountryFlag(playerCountryCode);
  const playerCountrySpec = getNationalTeamSpec(playerCountryCode);
  const playerCountryRiderCount = getCountryRiderCount(playerCountryCode, tourDivision);
  const playerCountryWorldCap = Math.min(
    WORLD_CHAMPIONSHIPS_MAX_PER_COUNTRY,
    playerCountryRiderCount
  );
  const maxWorldChampSize = getMaxWorldChampionshipsPelotonSize(tourDivision);
  const worldChampPelotonCount = clampWorldChampionshipsPelotonSize(
    pelotonSize,
    tourDivision
  );
  const worldChampPresets = getWorldChampionshipsPelotonPresets(tourDivision);
  const nationalChampFieldSize = Math.max(
    NATIONAL_CHAMPIONSHIPS_MIN_RIDERS,
    Math.min(NATIONAL_CHAMPIONSHIPS_MAX_RIDERS, playerCountryRiderCount)
  );
  const nationalChampDomesticFillers = Math.max(
    0,
    NATIONAL_CHAMPIONSHIPS_MIN_RIDERS - playerCountryRiderCount
  );
  const isNationalChampInsufficient = false;

  const maxAllowedInput =
    makeup === 'world-championships' ? maxWorldChampSize : 150;

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setInputVal(raw);
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.max(8, Math.min(maxAllowedInput, parsed));
      onChangePelotonSize(clamped);
    }
  };

  const handleBlur = () => {
    const parsed = parseInt(inputVal, 10);
    const clamped = isNaN(parsed)
      ? 25
      : Math.max(8, Math.min(maxAllowedInput, parsed));
    setInputVal(clamped.toString());
    onChangePelotonSize(clamped);
  };

  const setPresetSize = (size: number) => {
    soundManager.playClick();
    setInputVal(size.toString());
    onChangePelotonSize(size);
  };

  const competitorCount = Math.max(8, Math.min(150, pelotonSize));
  const rivalCount = Math.min(10, competitorCount - 1);
  const supportingCount = Math.max(0, competitorCount - 1 - rivalCount);

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="max-w-4xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto text-slate-100">
        <div className="racing-stripe-bar" />
        <div className="p-6">
          {/* Wizard Header Bar */}
          <div className="flex items-center justify-between pb-3 border-b-2 border-[#2C3B59] mb-5">
            <div>
              <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-widest">
                {stepBadgeLabel || '★ SINGLE RACE · STEP 2: RACE TYPE & DIFFICULTY ★'}
              </div>
              <h2 className="font-pixel text-[22px] text-[#FFD700]">
                RACE TYPE, PELOTON &amp; DIFFICULTY
              </h2>
            </div>
            <span className="text-2xl">⚙️</span>
          </div>

          {/* Section 1: Peloton Size, Team Count, or Group Ride Training */}
          {makeup === 'group-ride' ? (
            <div
              data-testid="group-ride-setup-box"
              className="p-4 bg-[#121824] border-2 border-[#00E5FF]/60 shadow-[2px_2px_0px_#070B14] mb-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2.5">
                <div>
                  <div className="font-pixel text-sm text-[#00E5FF] flex items-center gap-1.5 flex-wrap">
                    <span>🚴 TEAM TRAINING PACELINE</span>
                    <span className="text-xs text-slate-400 font-mono">
                      (Pick Team &amp; Teammates Next · 15s–2m Pulls · Non-Competitive)
                    </span>
                  </div>
                  <p className="font-mono text-[13px] text-slate-300 mt-0.5">
                    Choose any team and pick as many or as few teammates as you want on the next screen (from solo up to all{' '}
                    <b className="text-[#FFD700]">{playerTeamRosterCount} riders</b> on{' '}
                    <b className="text-white">{selectedPlayerRider.team}</b>). No race results, points, or attacks.
                  </p>
                </div>
                <div className="px-3 py-1.5 bg-[#00E5FF] border border-[#070B14] font-pixel text-xs text-[#121824] font-bold shrink-0 text-center">
                  FLEXIBLE ROSTER
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-1.5 pt-2 border-t border-[#2C3B59] font-mono text-xs">
                {GROUP_RIDE_ORDER_OPTIONS.map((opt) => (
                  <div
                    key={opt.order}
                    className="bg-[#1A2234] border border-[#2C3B59] px-2 py-1 text-slate-200"
                  >
                    <span className="font-pixel text-[10px] text-[#FFD700] mr-1">
                      [{opt.shortcut}]
                    </span>
                    <span className="font-bold text-white">{opt.shortLabel}</span>{' '}
                    <span className="text-[#00E5FF]">
                      {opt.matchPlayerSpeed
                        ? '(Your Pace)'
                        : `(${Math.round(opt.pullMultiplier * 100)}%)`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : makeup === 'team' ? (
            <div className="p-4 bg-[#121824] border-2 border-[#00E5FF]/50 shadow-[2px_2px_0px_#070B14] mb-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                  <div className="font-pixel text-sm text-[#00E5FF] flex items-center gap-1.5 flex-wrap">
                    <span>🛡️ TEAM RACE FIELD SIZE</span>
                    <span className="text-xs text-slate-400 font-mono">
                      (2 to {maxTeams} teams · {teamSquadSize} riders per team)
                    </span>
                  </div>
                  <p className="font-mono text-[13px] text-slate-300">
                    Total WorldTour squads on the start line:{' '}
                    <b className="text-[#FFD700]">
                      {effectiveTeamCount} squads × {teamSquadSize} riders = {effectiveTeamCount * teamSquadSize} racers
                    </b>
                    .
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-pixel text-[13px] text-slate-300 mr-1">TEAMS:</span>
                  <button
                    type="button"
                    disabled={effectiveTeamCount <= 2}
                    onClick={() => {
                      soundManager.playClick();
                      onChangeTeamCount?.(Math.max(2, effectiveTeamCount - 1));
                    }}
                    className="w-8 h-8 font-pixel text-sm bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] disabled:opacity-40 border-2 border-[#3A4D73] cursor-pointer"
                  >
                    -
                  </button>
                  <input
                    type="number"
                    min={2}
                    max={maxTeams}
                    value={effectiveTeamCount}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10);
                      if (!isNaN(parsed)) {
                        onChangeTeamCount?.(clampTeamRaceCount(parsed, tourDivision, teamSquadSize));
                      }
                    }}
                    className="w-16 px-2 py-1.5 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-white border-2 border-[#2C3B59] focus:outline-none focus:border-[#00E5FF]"
                  />
                  <button
                    type="button"
                    disabled={effectiveTeamCount >= maxTeams}
                    onClick={() => {
                      soundManager.playClick();
                      onChangeTeamCount?.(Math.min(maxTeams, effectiveTeamCount + 1));
                    }}
                    className="w-8 h-8 font-pixel text-sm bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] disabled:opacity-40 border-2 border-[#3A4D73] cursor-pointer"
                  >
                    +
                  </button>
                </div>
              </div>

              {onChangeRidersPerTeam && (
                <div className="flex flex-wrap items-center gap-1.5 pt-2 pb-2 border-t border-[#2C3B59] font-mono text-[13px]">
                  <span className="text-xs text-slate-400 font-pixel mr-1">RIDERS / TEAM:</span>
                  {CUSTOM_TEAM_SIZE_OPTIONS.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      data-testid={`conditions-squad-size-${sz}`}
                      onClick={() => {
                        soundManager.playClick();
                        onChangeRidersPerTeam(sz);
                      }}
                      className={`px-2.5 py-1 text-[13px] font-pixel border transition-all cursor-pointer whitespace-nowrap tabular-nums ${
                        teamSquadSize === sz
                          ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold shadow-xs'
                          : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                      }`}
                    >
                      {sz} Riders{sz === defaultTeamSize ? ' ★' : ''}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#2C3B59] font-mono text-[13px]">
                <span className="text-xs text-slate-400 font-pixel mr-1">PRESETS:</span>
                {teamPresets.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onChangeTeamCount?.(cnt);
                    }}
                    className={`px-2.5 py-1 text-[13px] font-pixel border transition-all cursor-pointer whitespace-nowrap ${
                      effectiveTeamCount === cnt
                        ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold shadow-xs'
                        : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                    }`}
                  >
                    {cnt} Teams ({cnt * teamSquadSize}){cnt === DEFAULT_TEAM_RACE_TEAM_COUNT ? ' ★' : ''}
                  </button>
                ))}
              </div>
            </div>
          ) : makeup === 'world-championships' ? (
            <div
              data-testid="world-championships-setup-box"
              className="p-4 bg-[#121824] border-2 border-[#FFD700]/70 shadow-[2px_2px_0px_#070B14] mb-4"
            >
              <div className="h-1 w-full mb-3 bg-gradient-to-r from-[#0284C7] via-[#E52521] via-[#FFD700] to-[#16A34A]" />
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                  <div className="font-pixel text-sm text-[#FFD700] flex items-center gap-1.5 flex-wrap">
                    <span>🌈 WORLD CHAMPIONSHIPS PELOTON SIZE</span>
                    <span className="text-xs text-slate-400 font-mono">
                      (8 to {maxWorldChampSize} racers · max 5 per country)
                    </span>
                  </div>
                  <p className="font-mono text-[13px] text-slate-300 mt-0.5">
                    Fills spots with the top-rated pros globally (varying team sizes 1–5 per nation, clash-checked national kits). Your nation:{' '}
                    <b className="text-white">
                      {playerCountryFlag} {playerCountryName}
                    </b>{' '}
                    <span
                      className="inline-block w-2.5 h-2.5 border border-black align-middle mx-0.5"
                      style={{ backgroundColor: playerCountrySpec.primary.jersey }}
                    />{' '}
                    <b className="text-[#00E5FF]">
                      (up to {playerCountryWorldCap} {playerCountryWorldCap === 1 ? 'rider' : 'riders'})
                    </b>
                    .
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-pixel text-[13px] text-slate-300">RACERS:</span>
                  <input
                    type="number"
                    min={8}
                    max={maxWorldChampSize}
                    value={inputVal}
                    onChange={handleInputChange}
                    onBlur={handleBlur}
                    className="w-20 px-2.5 py-1.5 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-white border-2 border-[#2C3B59] focus:outline-none focus:border-[#FFD700] tabular-nums"
                  />
                </div>
              </div>

              <div className="flex items-center flex-wrap gap-1.5 pt-2 border-t border-[#2C3B59] font-mono text-[13px]">
                <span className="text-xs text-slate-400 font-pixel mr-1">PRESETS:</span>
                {worldChampPresets.map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setPresetSize(size)}
                    className={`px-2.5 py-1 text-[13px] font-pixel border transition-all cursor-pointer whitespace-nowrap tabular-nums ${
                      worldChampPelotonCount === size
                        ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold shadow-xs'
                        : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                    }`}
                  >
                    {size} {size === 50 ? '★' : ''}
                  </button>
                ))}
              </div>
            </div>
          ) : makeup === 'national-championships' ? (
            <div
              data-testid="national-championships-setup-box"
              className="p-4 bg-[#121824] border-2 border-emerald-400/70 shadow-[2px_2px_0px_#070B14] mb-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="font-pixel text-sm text-emerald-300 flex items-center gap-1.5 flex-wrap">
                    <span>🥇 NATIONAL CHAMPIONSHIPS</span>
                    <span className="text-xs text-slate-400 font-mono">
                      (Up to top {NATIONAL_CHAMPIONSHIPS_MAX_RIDERS} compatriots · Independent)
                    </span>
                  </div>
                  <p className="font-mono text-[13px] text-slate-300 mt-0.5">
                    Choose your rider on the next step to set the host nation (any country in the{' '}
                    {tourDivision === 'womens' ? "Women's" : "Men's"} database; smaller nations are padded to {NATIONAL_CHAMPIONSHIPS_MIN_RIDERS} with domestic club riders). Everyone races independently in their trade-team jersey.
                    {!isNationalChampInsufficient && (
                      <>
                        {' '}
                        Current preset:{' '}
                        <b className="text-[#FFD700]">
                          {playerCountryFlag} {playerCountryName} ({nationalChampFieldSize} riders
                          {nationalChampDomesticFillers > 0
                            ? `, incl. ${nationalChampDomesticFillers} domestic`
                            : ''}
                          )
                        </b>
                        .
                      </>
                    )}
                  </p>
                </div>
                <div className="px-3 py-1.5 bg-emerald-400 border border-[#070B14] font-pixel text-xs text-[#121824] font-bold shrink-0 text-center tabular-nums">
                  {`${nationalChampFieldSize} RIDERS`}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 bg-[#121824] border-2 border-[#2C3B59] shadow-[2px_2px_0px_#070B14] mb-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                  <div className="font-pixel text-sm text-[#FFD700] flex items-center gap-1.5">
                    <span>🚴 PELOTON SIZE</span>
                    <span className="text-xs text-slate-400 font-mono">(8 to 150 racers)</span>
                  </div>
                  <p className="font-mono text-[13px] text-slate-300">
                    Number of total riders on the start line including your rider.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-pixel text-[13px] text-slate-300">RACERS:</span>
                  <input
                    type="number"
                    min={8}
                    max={150}
                    value={inputVal}
                    onChange={handleInputChange}
                    onBlur={handleBlur}
                    className="w-20 px-2.5 py-1.5 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-white border-2 border-[#2C3B59] focus:outline-none focus:border-[#00E5FF]"
                  />
                </div>
              </div>

              {/* Quick preset selector buttons */}
              <div className="flex items-center flex-wrap gap-1.5 pt-2 border-t border-[#2C3B59] font-mono text-[13px]">
                <span className="text-xs text-slate-400 font-pixel mr-1">PRESETS:</span>
                {[15, 25, 50, 100, 150].map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setPresetSize(size)}
                    className={`px-2.5 py-1 text-[13px] font-pixel border transition-all cursor-pointer whitespace-nowrap ${
                      competitorCount === size
                        ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold shadow-xs'
                        : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                    }`}
                  >
                    {size} {size === 25 ? '★' : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Section 2: Competitor Makeup */}
          <div className="mb-5">
            <div className="font-pixel text-sm text-[#FFD700] mb-2 flex flex-wrap items-center justify-between gap-2">
              <span>⚔️ RACE TYPE &amp; COMPETITOR MAKEUP</span>
              <span className="text-xs font-mono text-slate-400">
                Team Race &amp; World Championships open Squad Select next · Other modes launch directly
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {/* Option 1: Elite */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('grand-tour');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'grand-tour'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#FFD700]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'grand-tour' ? 'text-[#FFD700]' : 'text-white'}`}>ELITE</span>
                    <span className="text-lg">🏆</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-[#FFD700] text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    SOLO · TOP PRO FIELD
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    Solo race against the highest-rated WorldTour contenders in the peloton. Maximum horsepower and an elite battle for the podium.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'grand-tour' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'grand-tour' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 2: Rivals Race */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('rivals');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'rivals'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#FF5500]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'rivals' ? 'text-[#FFD700]' : 'text-white'}`}>RIVALS RACE</span>
                    <span className="text-lg">🔥</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-[#E52521] text-white px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    PHENOTYPE DUEL
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    The top 10 rivals sharing your phenotype(s) are the dominant actors, backed by supporting racers rated equal or below you.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'rivals' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'rivals' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 3: Random Mix */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('random');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'random'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'random' ? 'text-[#FFD700]' : 'text-white'}`}>RANDOM MIX</span>
                    <span className="text-lg">🎲</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-[#00E5FF] text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    WILDCARD PACK
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    Unpredictable random draw from all {rosterCount} {tourDivision === 'womens' ? "Women's" : "Men's"} WorldTour riders. Fosters diverse breakaways and surprise tactical scenarios.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'random' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'random' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 4: Team Race */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('team');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'team'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'team' ? 'text-[#FFD700]' : 'text-white'}`}>TEAM RACE</span>
                    <span className="text-lg">🛡️</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-indigo-500 text-white px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    {effectiveTeamCount} SQUADS × {teamSquadSize} RIDERS
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    {effectiveTeamCount} teams of {teamSquadSize} riders ({effectiveTeamCount * teamSquadSize} racers). You and {effectiveTeamCount - 1} rival squads with loyal domestiques who pull, chase attacks, and protect their leader.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'team' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'team' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 5: World Championships */}
              <div
                data-testid="makeup-card-world-championships"
                onClick={() => {
                  soundManager.playClick();
                  const clamped = clampWorldChampionshipsPelotonSize(pelotonSize, tourDivision);
                  if (clamped !== pelotonSize) {
                    setInputVal(clamped.toString());
                    onChangePelotonSize(clamped);
                  }
                  onChangeMakeup('world-championships');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'world-championships'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#FFD700]/70'
                }`}
              >
                <div>
                  <div className="h-1 w-full mb-2 bg-gradient-to-r from-[#0284C7] via-[#E52521] via-[#FFD700] to-[#16A34A]" />
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'world-championships' ? 'text-[#FFD700]' : 'text-white'}`}>WORLD CHAMPIONSHIPS</span>
                    <span className="text-lg">🌈</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-amber-400 text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    NATIONAL TEAMS · CAP 5/NATION
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    National squads filled by top global quality ({worldChampPelotonCount} racers, 1–5 riders per country) wearing clash-checked national jerseys with full team tactics.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'world-championships' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'world-championships' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 6: National Championships */}
              <div
                data-testid="makeup-card-national-championships"
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('national-championships');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'national-championships'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-emerald-400/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${makeup === 'national-championships' ? 'text-[#FFD700]' : 'text-white'}`}>NATIONAL CHAMPIONSHIPS</span>
                    <span className="text-lg">{playerCountryFlag}</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-emerald-500 text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    {playerCountryName.toUpperCase()} · {nationalChampFieldSize} INDEPENDENT
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    {nationalChampDomesticFillers > 0
                      ? `${playerCountryRiderCount} ${playerCountryName} pro${playerCountryRiderCount === 1 ? '' : 's'} + ${nationalChampDomesticFillers} domestic club riders.`
                      : `Best ${nationalChampFieldSize} ${playerCountryName} pros (up to 50 max).`}{' '}
                    Every rider competes independently in their regular trade-team jersey.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'national-championships' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {makeup === 'national-championships' ? '✓ SELECTED' : 'SELECT MODE'}
                </div>
              </div>

              {/* Option 7: Team Group Ride (only when not hidden) */}
              {!hideGroupRideOption && (
                <div
                  data-testid="makeup-card-group-ride"
                  onClick={() => {
                    soundManager.playClick();
                    onChangeMakeup('group-ride');
                  }}
                  className={`md:col-span-2 p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                    makeup === 'group-ride'
                      ? 'bg-[#162C3B] border-2 border-[#00E5FF] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#00E5FF]/60'
                      : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <span className={`font-pixel text-[13px] ${makeup === 'group-ride' ? 'text-[#00E5FF]' : 'text-white'}`}>TEAM GROUP RIDE</span>
                      <span className="text-lg">🤝</span>
                    </div>
                    <span className="inline-block text-[11px] font-pixel bg-[#00E5FF] text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                      FLEXIBLE TEAMMATES · 15S–2M PACELINE · NO RESULTS
                    </span>
                    <p className="font-mono text-[13px] text-slate-300 leading-snug">
                      Team training ride with your choice of teammates from any squad (1 solo rider up to the full roster). Rotate paceline pulls with adjustable 15s–2m turn duration, zero attacks or race classification, and orders [1] Warmup, [2] Z2, [3] Tempo, [4] Threshold, or [5] TTT 115%.
                    </p>
                  </div>
                  <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${makeup === 'group-ride' ? 'text-[#00E5FF]' : 'text-slate-400'}`}>
                    {makeup === 'group-ride' ? '✓ SELECTED' : 'SELECT TRAINING MODE'}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Section 3: Difficulty Level */}
          <div className="mb-5">
            <div className="font-pixel text-sm text-[#FFD700] mb-2 flex items-center justify-between">
              <span>⚡ RACE DIFFICULTY</span>
              <span className="text-xs font-mono text-slate-400">AI fatigue &amp; physiological stamina</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* Option 1: Easy */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeDifficulty('easy');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  difficulty === 'easy'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#00E5FF]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${difficulty === 'easy' ? 'text-[#FFD700]' : 'text-white'}`}>EASY</span>
                    <span className="text-lg">🌱</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-emerald-600 text-white px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    CASUAL · +10% AI DRAIN
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    AI riders drain W&apos; balance and glycogen 10% faster than you. Great for learning drafting and group paceline tactics.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${difficulty === 'easy' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {difficulty === 'easy' ? '✓ SELECTED' : 'SELECT LEVEL'}
                </div>
              </div>

              {/* Option 2: Normal */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeDifficulty('normal');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  difficulty === 'normal'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#FFD700]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${difficulty === 'normal' ? 'text-[#FFD700]' : 'text-white'}`}>NORMAL</span>
                    <span className="text-lg">🚴</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-[#FFD700] text-[#121824] px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    PARITY · 1.0X EQUAL DRAIN
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    Equal physiological drain for both AI and player. Fair, authentic racing driven purely by tactics and aerodynamics.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${difficulty === 'normal' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {difficulty === 'normal' ? '✓ SELECTED' : 'SELECT LEVEL'}
                </div>
              </div>

              {/* Option 3: Hard */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeDifficulty('hard');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  difficulty === 'hard'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-[#FF5500]/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${difficulty === 'hard' ? 'text-[#FFD700]' : 'text-white'}`}>HARD</span>
                    <span className="text-lg">🔥</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-[#E52521] text-white px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    CONTENDER · -10% AI DRAIN
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    AI contenders drain W&apos; balance and glycogen 10% slower than you. Demands tighter drafting and smart pacing.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${difficulty === 'hard' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {difficulty === 'hard' ? '✓ SELECTED' : 'SELECT LEVEL'}
                </div>
              </div>

              {/* Option 4: Expert */}
              <div
                onClick={() => {
                  soundManager.playClick();
                  onChangeDifficulty('expert');
                }}
                className={`p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  difficulty === 'expert'
                    ? 'bg-[#243049] border-2 border-[#FFD700] shadow-[3px_3px_0px_#070B14] ring-1 ring-[#FFD700]/60'
                    : 'bg-[#121824] hover:bg-[#1C263B] border-2 border-[#2C3B59] hover:border-purple-400/70'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`font-pixel text-[13px] ${difficulty === 'expert' ? 'text-[#FFD700]' : 'text-white'}`}>EXPERT</span>
                    <span className="text-lg">👑</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-purple-600 text-white px-1.5 py-0.5 border border-[#070B14] font-bold mb-2">
                    LEGEND · -20% AI DRAIN
                  </span>
                  <p className="font-mono text-[13px] text-slate-300 leading-snug">
                    AI contenders drain W&apos; balance and glycogen 20% slower than you. Relentless surges and fierce mountain pacing.
                  </p>
                </div>
                <div className={`mt-3 pt-2 border-t border-[#2C3B59] text-xs font-pixel font-bold ${difficulty === 'expert' ? 'text-[#FFD700]' : 'text-slate-400'}`}>
                  {difficulty === 'expert' ? '✓ SELECTED' : 'SELECT LEVEL'}
                </div>
              </div>
            </div>
          </div>

          {/* Section 4: Live Race Conditions Summary */}
          <div className="p-3.5 bg-[#121824] border-2 border-[#2C3B59] shadow-[2px_2px_0px_#070B14] font-mono text-sm mb-5">
            <div className="font-pixel text-xs text-[#FFD700] mb-2 flex flex-wrap items-center justify-between gap-2">
              <span>
                {makeup === 'group-ride'
                  ? '📋 GROUP RIDE CONFIGURATION SUMMARY'
                  : '📋 RACE CONFIGURATION SUMMARY'}
              </span>
              <span className="text-[#00E5FF] font-bold">
                {makeup === 'group-ride'
                  ? 'PICK TEAM & TEAMMATES NEXT'
                  : makeup === 'world-championships'
                  ? `${worldChampPelotonCount} RIDERS · NATIONAL TEAMS (CAP 5/NATION)`
                  : makeup === 'national-championships'
                  ? `${nationalChampFieldSize} ${playerCountryName.toUpperCase()} RIDERS · INDEPENDENT`
                  : `${makeup === 'team' ? effectiveTeamCount * teamSquadSize : competitorCount} RIDERS ON START LINE`}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2 border-t border-[#2C3B59] text-[13px]">
              <div>
                <span className="text-slate-400">NEXT STEP:</span>
                <div className="font-bold text-white flex items-center gap-1.5 mt-0.5">
                  {makeup === 'team' ? (
                    <span className="truncate">Select Team &amp; Tactics</span>
                  ) : makeup === 'world-championships' ? (
                    <span className="truncate">Select National Squad</span>
                  ) : (
                    <>
                      <span>{getCountryFlag(selectedPlayerRider.nationality)}</span>
                      <span
                        className="w-2.5 h-2.5 border border-black inline-block shrink-0"
                        style={{ backgroundColor: palette?.jersey || '#2563eb' }}
                      />
                      <span className="truncate">{selectedPlayerRider.name}</span>
                    </>
                  )}
                </div>
                <span className="text-xs text-[#FFD700]">
                  {makeup === 'team' || makeup === 'world-championships'
                    ? 'Pick squad, rider & stage roles'
                    : `Pick or change rider next · ★ ${ratingInfo.rating.toFixed(1)}`}
                </span>
              </div>

              <div>
                <span className="text-slate-400">COURSE STAGE:</span>
                <div className="font-bold text-white truncate mt-0.5">
                  {activeRoute.name}
                </div>
                {(() => {
                  const analysis = analyzeRouteNutrition(activeRoute);
                  const activeStations = resolveCourseFeedStations(activeRoute);
                  return (
                    <div className="text-xs text-[#00E5FF] tabular-nums leading-snug">
                      <div>
                        {activeRoute.totalDistanceKm}km · +{activeRoute.totalAscentMeters}m · Est.{' '}
                        {formatDurationMinutes(analysis.expectedMinutes)}
                      </div>
                      <div className="text-slate-300 font-bold">
                        Nutrition: 1 Start Gel + {activeStations.length} Feed Zone
                        {activeStations.length === 1 ? '' : 's'}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <div>
                <span className="text-slate-400">FIELD COMPOSITION:</span>
                <div className="font-bold text-white mt-0.5">
                  {makeup === 'grand-tour' && `Top ${competitorCount - 1} Pro Contenders`}
                  {makeup === 'rivals' && `10 Top Rivals + ${supportingCount} Pack`}
                  {makeup === 'random' && `${competitorCount - 1} Randomly Drawn`}
                  {makeup === 'team' && `${effectiveTeamCount} Squads × ${teamSquadSize} Riders (${effectiveTeamCount * teamSquadSize})`}
                  {makeup === 'world-championships' && `${playerCountryFlag} ${playerCountryName} vs World (${worldChampPelotonCount})`}
                  {makeup === 'national-championships' && `${playerCountryFlag} Top ${nationalChampFieldSize} ${playerCountryName} Pros`}
                  {makeup === 'group-ride' && `Custom Teammates · ${selectedPlayerRider.team}`}
                </div>
                <span className="text-xs text-slate-400">
                  {makeup === 'rivals'
                    ? 'Rivals share phenotype'
                    : makeup === 'team'
                    ? `Pick ${teamSquadSize} riders & stage jobs next`
                    : makeup === 'world-championships'
                    ? 'Pick national squad (up to 5) & tactics next'
                    : makeup === 'national-championships'
                    ? 'Independent racing · Trade-team jerseys'
                    : makeup === 'group-ride'
                    ? 'Pick any teammates next · 15s–2m pulls'
                    : 'Dynamic peloton draft'}
                </span>
              </div>

              <div>
                <span className="text-slate-400">DIFFICULTY LEVEL:</span>
                <div className="font-bold text-white mt-0.5 flex items-center gap-1">
                  <span className={`inline-block px-1.5 py-0.5 text-[11px] font-pixel border border-[#070B14] ${
                    difficulty === 'expert'
                      ? 'bg-purple-600 text-white'
                      : difficulty === 'hard'
                      ? 'bg-[#E52521] text-white'
                      : difficulty === 'normal'
                      ? 'bg-[#FFD700] text-[#121824]'
                      : 'bg-emerald-600 text-white'
                  }`}>
                    {difficulty.toUpperCase()}
                  </span>
                  <span className="text-xs font-mono text-slate-300">
                    {difficulty === 'expert'
                      ? '0.8x AI drain'
                      : difficulty === 'hard'
                      ? '0.9x AI drain'
                      : difficulty === 'normal'
                      ? '1.0x parity'
                      : '1.1x AI drain'}
                  </span>
                </div>
                <span className="text-xs text-slate-400">
                  {difficulty === 'expert'
                    ? '20% slower AI drain'
                    : difficulty === 'hard'
                    ? '10% slower AI drain'
                    : difficulty === 'normal'
                    ? 'Equal AI & player drain'
                    : '10% faster AI drain'}
                </span>
              </div>
            </div>

            {userPowerProfile && (
              <div className="mt-2.5 pt-2 border-t border-[#2C3B59] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[13px] tabular-nums">
                <div>
                  <span className="font-pixel text-[11px] text-[#FFD700] mr-2">
                    📡 SMART TRAINER:
                  </span>
                  <span className="font-bold text-[#00E5FF]">
                    Your {userPowerProfile.userCpWatts}W CP → {selectedPlayerRider.criticalPower}W ·{' '}
                    {userPowerProfile.userMaxSprintWatts}W Max →{' '}
                    {getProRiderSprintPower(selectedPlayerRider)}W ·{' '}
                    <span className="text-slate-300 font-normal">
                      {bleState?.trainerStatus === 'connected'
                        ? `BLE: ${bleState.trainerName} (SIM Ready)`
                        : 'AI Simulation Mode (1x–8x) · Pair BLE for Trainer Control'}
                    </span>
                  </span>
                </div>
                {onOpenTrainerSetup && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onOpenTrainerSetup();
                    }}
                    className="pixel-btn text-[11px] font-pixel py-1 px-2.5 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] font-bold cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    ⚙️ TRAINER &amp; HRM SETUP
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-between pt-3 border-t-2 border-[#2C3B59]">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <span>←</span>
              <span>BACK TO COURSE</span>
            </button>

            <button
              type="button"
              data-testid="launch-race-btn"
              onClick={() => {
                soundManager.playClick();
                onLaunchRace();
              }}
              className="pixel-btn text-base py-2.5 px-6 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold flex items-center gap-2 cursor-pointer shadow-lg transform hover:-translate-y-0.5 transition-transform whitespace-nowrap"
            >
              <span>
                {makeup === 'team'
                  ? '🛡️'
                  : makeup === 'world-championships'
                  ? '🌈'
                  : makeup === 'national-championships'
                  ? '🥇'
                  : makeup === 'group-ride'
                  ? '🚴'
                  : '🚴'}
              </span>
              <span>
                {makeup === 'team'
                  ? 'NEXT: SELECT TEAM & TACTICS →'
                  : makeup === 'world-championships'
                  ? 'NEXT: NATIONAL SQUAD & TACTICS →'
                  : makeup === 'group-ride'
                  ? 'NEXT: PICK TEAMMATES →'
                  : 'NEXT: SELECT RIDER →'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
