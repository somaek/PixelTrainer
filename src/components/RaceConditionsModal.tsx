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
  calculateSprintPower,
  clampTeamRaceCount,
  DEFAULT_TEAM_RACE_TEAM_COUNT,
  getCountryFlag,
  getMaxEligibleTeamCount,
  getRosterForDivision,
  getTeamCountPresets,
  getTeamPalette,
  PelotonMakeup,
} from '../game/roster.ts';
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
}) => {
  const [inputVal, setInputVal] = useState<string>(pelotonSize.toString());
  if (!isOpen) return null;
  const maxTeams = Math.max(2, getMaxEligibleTeamCount(tourDivision));
  const effectiveTeamCount = clampTeamRaceCount(teamCount, tourDivision);
  const teamPresets = getTeamCountPresets(tourDivision);
  const ratingInfo = calculateRiderRating(selectedPlayerRider);
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRoster = getRosterForDivision(tourDivision);
  const rosterCount = divisionRoster.length;
  const playerTeamRosterCount = divisionRoster.filter(
    (r) => r.team === selectedPlayerRider.team
  ).length;

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setInputVal(raw);
    const parsed = parseInt(raw, 10);
    if (!isNaN(parsed)) {
      const clamped = Math.max(8, Math.min(150, parsed));
      onChangePelotonSize(clamped);
    }
  };

  const handleBlur = () => {
    const parsed = parseInt(inputVal, 10);
    const clamped = isNaN(parsed) ? 25 : Math.max(8, Math.min(150, parsed));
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
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto">
      <div className="max-w-4xl w-full pixel-box p-6 bg-[#fff8e7] relative z-10 shadow-2xl my-auto">
        {/* Wizard Header Bar */}
        <div className="flex items-center justify-between pb-3 border-b-2 border-amber-950/30 mb-5">
          <div>
            <div className="font-pixel text-xs text-amber-800 uppercase tracking-widest">
              ★ SINGLE RACE · STEP 3: SELECT RACE TYPE ★
            </div>
            <h2 className="font-pixel text-[22px] text-amber-950">
              RACE TYPE, PELOTON &amp; DIFFICULTY
            </h2>
          </div>
          <span className="text-2xl">⚙️</span>
        </div>

        {/* Section 1: Peloton Size, Team Count, or Group Ride Training */}
        {makeup === 'group-ride' ? (
          <div
            data-testid="group-ride-setup-box"
            className="pixel-box-sm p-4 bg-white border-2 border-emerald-800/50 mb-4"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2.5">
              <div>
                <div className="font-pixel text-sm text-stone-900 flex items-center gap-1.5">
                  <span>🚴 TEAM TRAINING PACELINE</span>
                  <span className="text-xs text-emerald-800 font-mono">
                    (Pick Team &amp; Teammates Next · 15s–2m Pulls · Non-Competitive)
                  </span>
                </div>
                <p className="font-mono text-[13px] text-stone-600">
                  Choose any team and pick as many or as few teammates as you want on the next screen (from solo up to all{' '}
                  <b className="text-stone-950">{playerTeamRosterCount} riders</b> on{' '}
                  <b className="text-stone-950">{selectedPlayerRider.team}</b>). No race results, points, or attacks.
                </p>
              </div>
              <div className="px-3 py-1.5 bg-emerald-100 border-2 border-emerald-900 font-pixel text-xs text-emerald-950 shrink-0 text-center">
                FLEXIBLE ROSTER
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2 border-t border-emerald-900/20 font-mono text-xs">
              {GROUP_RIDE_ORDER_OPTIONS.map((opt) => (
                <div
                  key={opt.order}
                  className="bg-emerald-50/80 border border-emerald-800/30 px-2 py-1 text-stone-800"
                >
                  <span className="font-pixel text-[10px] text-emerald-900 mr-1">
                    [{opt.shortcut}]
                  </span>
                  <span className="font-bold">{opt.label}</span>{' '}
                  <span className="text-stone-600">
                    ({Math.round(opt.pullMultiplier * 100)}%)
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : makeup === 'team' ? (
          <div className="pixel-box-sm p-4 bg-white border-2 border-indigo-900/40 mb-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
              <div>
                <div className="font-pixel text-sm text-stone-900 flex items-center gap-1.5">
                  <span>🛡️ TEAM RACE FIELD SIZE</span>
                  <span className="text-xs text-indigo-800 font-mono">
                    (2 to {maxTeams} teams · 5 riders per team)
                  </span>
                </div>
                <p className="font-mono text-[13px] text-stone-600">
                  Total WorldTour squads on the start line:{' '}
                  <b className="text-stone-950">
                    {effectiveTeamCount} squads × 5 riders = {effectiveTeamCount * 5} racers
                  </b>
                  .
                </p>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-pixel text-[13px] text-stone-700 mr-1">TEAMS:</span>
                <button
                  type="button"
                  disabled={effectiveTeamCount <= 2}
                  onClick={() => {
                    soundManager.playClick();
                    onChangeTeamCount?.(Math.max(2, effectiveTeamCount - 1));
                  }}
                  className="w-8 h-8 font-pixel text-sm bg-amber-100 hover:bg-amber-200 disabled:opacity-40 border-2 border-amber-950 cursor-pointer"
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
                      onChangeTeamCount?.(clampTeamRaceCount(parsed, tourDivision));
                    }
                  }}
                  className="w-16 px-2 py-1.5 text-center font-pixel text-[15px] font-bold bg-amber-50 border-2 border-amber-950 shadow-inner focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
                <button
                  type="button"
                  disabled={effectiveTeamCount >= maxTeams}
                  onClick={() => {
                    soundManager.playClick();
                    onChangeTeamCount?.(Math.min(maxTeams, effectiveTeamCount + 1));
                  }}
                  className="w-8 h-8 font-pixel text-sm bg-amber-100 hover:bg-amber-200 disabled:opacity-40 border-2 border-amber-950 cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-amber-900/20 font-mono text-[13px]">
              <span className="text-xs text-stone-500 font-pixel mr-1">PRESETS:</span>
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
                      ? 'bg-indigo-700 text-white border-indigo-950 font-bold shadow-xs'
                      : 'bg-amber-100 hover:bg-amber-200 text-stone-800 border-amber-900/40'
                  }`}
                >
                  {cnt} Teams ({cnt * 5}){cnt === DEFAULT_TEAM_RACE_TEAM_COUNT ? ' ★' : ''}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="pixel-box-sm p-4 bg-white border-2 border-amber-900/30 mb-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
              <div>
                <div className="font-pixel text-sm text-stone-900 flex items-center gap-1.5">
                  <span>🚴 PELOTON SIZE</span>
                  <span className="text-xs text-stone-500 font-mono">(8 to 150 racers)</span>
                </div>
                <p className="font-mono text-[13px] text-stone-600">
                  Number of total riders on the start line including your rider.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <span className="font-pixel text-[13px] text-stone-700">RACERS:</span>
                <input
                  type="number"
                  min={8}
                  max={150}
                  value={inputVal}
                  onChange={handleInputChange}
                  onBlur={handleBlur}
                  className="w-20 px-2.5 py-1.5 text-center font-pixel text-[15px] font-bold bg-amber-50 border-2 border-amber-950 shadow-inner focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            {/* Quick preset selector buttons */}
            <div className="flex items-center gap-1.5 pt-2 border-t border-amber-900/20 font-mono text-[13px]">
              <span className="text-xs text-stone-500 font-pixel mr-1">PRESETS:</span>
              {[15, 25, 50, 100, 150].map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPresetSize(size)}
                  className={`px-2.5 py-1 text-[13px] font-pixel border transition-all cursor-pointer whitespace-nowrap ${
                    competitorCount === size
                      ? 'bg-amber-800 text-white border-amber-950 font-bold shadow-xs'
                      : 'bg-amber-100 hover:bg-amber-200 text-stone-800 border-amber-900/40'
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
          <div className="font-pixel text-sm text-stone-900 mb-2 flex items-center justify-between">
            <span>⚔️ RACE TYPE &amp; COMPETITOR MAKEUP</span>
            <span className="text-xs font-mono text-stone-500">
              Team Race opens Team Select next · Other modes launch directly
            </span>
          </div>

          <div className={`grid grid-cols-1 ${hideGroupRideOption ? 'md:grid-cols-2' : 'md:grid-cols-3'} gap-3`}>
            {/* Option 1: Grand Tour Stage */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeMakeup('grand-tour');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                makeup === 'grand-tour'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">GRAND TOUR STAGE</span>
                  <span className="text-lg">🏆</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-amber-400 text-stone-950 px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  TOP PRO FIELD
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  Selects the highest-rated WorldTour contenders in the peloton. Maximum horsepower and elite battle for the podium.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {makeup === 'grand-tour' ? '✓ SELECTED' : 'SELECT MODE'}
              </div>
            </div>

            {/* Option 2: Rivals Race */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeMakeup('rivals');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                makeup === 'rivals'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">RIVALS RACE</span>
                  <span className="text-lg">🔥</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-rose-500 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  PHENOTYPE DUEL
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  The top 10 rivals sharing your phenotype(s) are the dominant actors, backed by supporting racers rated equal or below you.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {makeup === 'rivals' ? '✓ SELECTED' : 'SELECT MODE'}
              </div>
            </div>

            {/* Option 3: Random Mix */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeMakeup('random');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                makeup === 'random'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">RANDOM MIX</span>
                  <span className="text-lg">🎲</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-sky-400 text-stone-950 px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  WILDCARD PACK
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  Unpredictable random draw from all {rosterCount} {tourDivision === 'womens' ? "Women's" : "Men's"} WorldTour riders. Fosters diverse breakaways and surprise tactical scenarios.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {makeup === 'random' ? '✓ SELECTED' : 'SELECT MODE'}
              </div>
            </div>

            {/* Option 4: Team Race */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeMakeup('team');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                makeup === 'team'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">TEAM RACE</span>
                  <span className="text-lg">🛡️</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-indigo-600 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  {effectiveTeamCount} SQUADS × 5 RIDERS
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  {effectiveTeamCount} teams of 5 riders ({effectiveTeamCount * 5} racers). You and {effectiveTeamCount - 1} rival squads with loyal domestiques who pull, chase attacks, and protect their leader.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {makeup === 'team' ? '✓ SELECTED' : 'SELECT MODE'}
              </div>
            </div>

            {/* Option 5: Team Group Ride (only when not hidden) */}
            {!hideGroupRideOption && (
              <div
                data-testid="makeup-card-group-ride"
                onClick={() => {
                  soundManager.playClick();
                  onChangeMakeup('group-ride');
                }}
                className={`md:col-span-2 pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                  makeup === 'group-ride'
                    ? 'bg-emerald-100/95 border-2 border-emerald-950 shadow-[3px_3px_0px_#064e3b] ring-2 ring-emerald-500/50'
                    : 'bg-white hover:bg-emerald-50/70 border-2 border-stone-300 hover:border-emerald-900'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-pixel text-[13px] text-stone-900">TEAM GROUP RIDE</span>
                    <span className="text-lg">🤝</span>
                  </div>
                  <span className="inline-block text-[11px] font-pixel bg-emerald-700 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                    FLEXIBLE TEAMMATES · 15S–2M PACELINE · NO RESULTS
                  </span>
                  <p className="font-mono text-[13px] text-stone-600 leading-snug">
                    Team training ride with your choice of teammates from any squad (1 solo rider up to the full roster). Rotate paceline pulls with adjustable 15s–2m turn duration, zero attacks or race classification, and orders [1] Z2, [2] Tempo, [3] Threshold, or [4] TTT 115%.
                  </p>
                </div>
                <div className="mt-3 pt-2 border-t border-emerald-900/20 text-xs font-pixel text-emerald-800 font-bold">
                  {makeup === 'group-ride' ? '✓ SELECTED' : 'SELECT TRAINING MODE'}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Section 3: Difficulty Level */}
        <div className="mb-5">
          <div className="font-pixel text-sm text-stone-900 mb-2 flex items-center justify-between">
            <span>⚡ RACE DIFFICULTY</span>
            <span className="text-xs font-mono text-stone-500">AI fatigue & physiological stamina</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Option 1: Easy */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeDifficulty('easy');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                difficulty === 'easy'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">EASY</span>
                  <span className="text-lg">🌱</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-emerald-500 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  CASUAL · +10% AI DRAIN
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  AI riders drain W' balance and glycogen 10% faster than you. Great for learning drafting and group paceline tactics.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {difficulty === 'easy' ? '✓ SELECTED' : 'SELECT LEVEL'}
              </div>
            </div>

            {/* Option 2: Normal */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeDifficulty('normal');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                difficulty === 'normal'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">NORMAL</span>
                  <span className="text-lg">🚴</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-amber-400 text-stone-950 px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  PARITY · 1.0X EQUAL DRAIN
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  Equal physiological drain for both AI and player. Fair, authentic racing driven purely by tactics and aerodynamics.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {difficulty === 'normal' ? '✓ SELECTED' : 'SELECT LEVEL'}
              </div>
            </div>

            {/* Option 3: Hard */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeDifficulty('hard');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                difficulty === 'hard'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">HARD</span>
                  <span className="text-lg">🔥</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-rose-600 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  CONTENDER · -10% AI DRAIN
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  AI contenders drain W' balance and glycogen 10% slower than you. Demands tighter drafting and smart pacing.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {difficulty === 'hard' ? '✓ SELECTED' : 'SELECT LEVEL'}
              </div>
            </div>

            {/* Option 4: Expert */}
            <div
              onClick={() => {
                soundManager.playClick();
                onChangeDifficulty('expert');
              }}
              className={`pixel-box-sm p-3.5 text-left cursor-pointer transition-all flex flex-col justify-between ${
                difficulty === 'expert'
                  ? 'bg-amber-200/90 border-2 border-amber-950 shadow-[3px_3px_0px_#451a03] ring-2 ring-amber-500/50'
                  : 'bg-white hover:bg-amber-50 border-2 border-stone-300 hover:border-amber-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[13px] text-stone-900">EXPERT</span>
                  <span className="text-lg">👑</span>
                </div>
                <span className="inline-block text-[11px] font-pixel bg-purple-700 text-white px-1.5 py-0.5 border border-stone-950 font-bold mb-2">
                  LEGEND · -20% AI DRAIN
                </span>
                <p className="font-mono text-[13px] text-stone-600 leading-snug">
                  AI contenders drain W' balance and glycogen 20% slower than you. Relentless surges and fierce mountain pacing.
                </p>
              </div>
              <div className="mt-3 pt-2 border-t border-amber-900/20 text-xs font-pixel text-emerald-800 font-bold">
                {difficulty === 'expert' ? '✓ SELECTED' : 'SELECT LEVEL'}
              </div>
            </div>
          </div>
        </div>

        {/* Section 4: Live Race Conditions Summary */}
        <div className="pixel-box-sm p-3.5 bg-amber-100/90 border-2 border-amber-900/30 font-mono text-sm mb-5">
          <div className="font-pixel text-xs text-amber-950 mb-2 flex items-center justify-between">
            <span>
              {makeup === 'group-ride'
                ? '📋 GROUP RIDE CONFIGURATION SUMMARY'
                : '📋 RACE CONFIGURATION SUMMARY'}
            </span>
            <span className="text-emerald-800 font-bold">
              {makeup === 'group-ride'
                ? 'PICK TEAM & TEAMMATES NEXT'
                : `${makeup === 'team' ? effectiveTeamCount * 5 : competitorCount} RIDERS ON START LINE`}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1 border-t border-amber-900/20 text-[13px]">
            <div>
              <span className="text-stone-500">YOUR RIDER:</span>
              <div className="font-bold text-stone-900 flex items-center gap-1.5 mt-0.5">
                <span>{getCountryFlag(selectedPlayerRider.nationality)}</span>
                <span
                  className="w-2.5 h-2.5 border border-black inline-block"
                  style={{ backgroundColor: palette?.jersey || '#2563eb' }}
                />
                <span className="truncate">{selectedPlayerRider.name}</span>
              </div>
              <span className="text-xs text-amber-900">
                ★ {ratingInfo.rating.toFixed(1)} · {selectedPlayerRider.phenotype}
              </span>
            </div>

            <div>
              <span className="text-stone-500">COURSE STAGE:</span>
              <div className="font-bold text-stone-900 truncate mt-0.5">
                {activeRoute.name}
              </div>
              {(() => {
                const analysis = analyzeRouteNutrition(activeRoute);
                const activeStations = resolveCourseFeedStations(activeRoute);
                return (
                  <div className="text-xs text-emerald-800 tabular-nums leading-snug">
                    <div>
                      {activeRoute.totalDistanceKm}km · +{activeRoute.totalAscentMeters}m · Est.{' '}
                      {formatDurationMinutes(analysis.expectedMinutes)}
                    </div>
                    <div className="text-stone-700 font-bold">
                      Nutrition: 1 Start Gel + {activeStations.length} Feed Zone
                      {activeStations.length === 1 ? '' : 's'}
                    </div>
                  </div>
                );
              })()}
            </div>

            <div>
              <span className="text-stone-500">FIELD COMPOSITION:</span>
              <div className="font-bold text-stone-900 mt-0.5">
                {makeup === 'grand-tour' && `Top ${competitorCount - 1} Pro Contenders`}
                {makeup === 'rivals' && `10 Top Rivals + ${supportingCount} Pack`}
                {makeup === 'random' && `${competitorCount - 1} Randomly Drawn`}
                {makeup === 'team' && `${effectiveTeamCount} Squads × 5 Riders (${effectiveTeamCount * 5})`}
                {makeup === 'group-ride' && `Custom Teammates · ${selectedPlayerRider.team}`}
              </div>
              <span className="text-xs text-stone-600">
                {makeup === 'rivals'
                  ? 'Rivals share phenotype'
                  : makeup === 'team'
                  ? 'Pick 5 riders & stage jobs next'
                  : makeup === 'group-ride'
                  ? 'Pick any teammates next · 15s–2m pulls'
                  : 'Dynamic peloton draft'}
              </span>
            </div>

            <div>
              <span className="text-stone-500">DIFFICULTY LEVEL:</span>
              <div className="font-bold text-stone-900 mt-0.5 flex items-center gap-1">
                <span className={`inline-block px-1.5 py-0.5 text-[11px] font-pixel border border-stone-900 ${
                  difficulty === 'expert'
                    ? 'bg-purple-700 text-white'
                    : difficulty === 'hard'
                    ? 'bg-rose-500 text-white'
                    : difficulty === 'normal'
                    ? 'bg-amber-400 text-stone-950'
                    : 'bg-emerald-500 text-white'
                }`}>
                  {difficulty.toUpperCase()}
                </span>
                <span className="text-xs font-mono text-stone-700">
                  {difficulty === 'expert'
                    ? '0.8x AI drain'
                    : difficulty === 'hard'
                    ? '0.9x AI drain'
                    : difficulty === 'normal'
                    ? '1.0x parity'
                    : '1.1x AI drain'}
                </span>
              </div>
              <span className="text-xs text-stone-600">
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
            <div className="mt-2.5 pt-2 border-t border-amber-900/20 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[13px] tabular-nums">
              <div>
                <span className="font-pixel text-[11px] text-amber-950 mr-2">
                  📡 SMART TRAINER:
                </span>
                <span className="font-bold text-emerald-900">
                  Your {userPowerProfile.userCpWatts}W CP → {selectedPlayerRider.criticalPower}W ·{' '}
                  {userPowerProfile.userMaxSprintWatts}W Max →{' '}
                  {calculateSprintPower(selectedPlayerRider.criticalPower, selectedPlayerRider.phenotype)}W ·{' '}
                  {bleState?.trainerStatus === 'connected'
                    ? `BLE: ${bleState.trainerName} (SIM Ready)`
                    : 'AI Simulation Mode (1x–8x) · Pair BLE for Trainer Control'}
                </span>
              </div>
              {onOpenTrainerSetup && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenTrainerSetup();
                  }}
                  className="pixel-btn text-[11px] font-pixel py-1 px-2.5 bg-amber-300 hover:bg-amber-200 text-stone-950 border border-amber-950 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  ⚙️ TRAINER &amp; HRM SETUP
                </button>
              )}
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex items-center justify-between pt-3 border-t-2 border-amber-950/30">
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onBack();
            }}
            className="pixel-btn text-sm py-2 px-4 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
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
            className="pixel-btn text-base py-2.5 px-6 bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-2 cursor-pointer shadow-lg transform hover:-translate-y-0.5 transition-transform whitespace-nowrap"
          >
            <span>{makeup === 'team' ? '🛡️' : makeup === 'group-ride' ? '🚴' : '🚩'}</span>
            <span>
              {makeup === 'team'
                ? 'NEXT: SELECT TEAM →'
                : makeup === 'group-ride'
                ? 'NEXT: PICK TEAMMATES →'
                : 'LAUNCH RACE!'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
