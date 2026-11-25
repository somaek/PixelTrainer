/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { RiderState, RiderArchetype, CourseRoute, RaceFinisher } from '../game/types.ts';
import { soundManager } from '../game/audio.ts';
import { PRESET_ROUTES } from '../game/track.ts';
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  getCountryFlag,
  getTeamPalette,
  inferDivisionFromRiderId,
} from '../game/roster.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import type { FitSummaryStats } from '../game/fitRecorder.ts';

interface TitleScreenProps {
  onStartRace: (chosenArchetype: RiderArchetype, playerRiderId?: string) => void;
  selectedArchetype: RiderArchetype;
  onChangeArchetype: (archetype: RiderArchetype) => void;
  activeRoute?: CourseRoute;
  onOpenRouteEditor?: () => void;
  onSelectPreset?: (route: CourseRoute) => void;
  selectedPlayerRider?: ProRiderDefinition;
  onOpenRiderSelect?: () => void;
  onPickRandomRider?: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  onStartRace,
  selectedArchetype,
  onChangeArchetype,
  activeRoute,
  onOpenRouteEditor,
  onSelectPreset,
  selectedPlayerRider,
  onOpenRiderSelect,
  onPickRandomRider,
}) => {
  return (
    <div className="fixed inset-0 z-50 bg-[#3b2416] flex flex-col items-center justify-center p-4">
      {/* Background pixel motif pattern */}
      <div className="absolute inset-0 opacity-10 bg-[radial-gradient(#ffffff_2px,transparent_2px)] [background-size:24px_24px] pointer-events-none" />

      {/* Main Game Card */}
      <div className="pixel-box max-w-lg w-full p-6 text-center bg-[#fff8e7] relative z-10">
        {/* Decorative Gold Header Trim */}
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-amber-500 border-2 border-[#3d2314] px-4 py-0.5 text-[11px] font-pixel text-amber-950 font-bold uppercase tracking-wider shadow-sm whitespace-nowrap">
          ★ VELO SERIES ★
        </div>

        {/* Title Emblem Lockup */}
        <div className="mt-2 mb-4">
          <div className="inline-block px-4 py-2 bg-blue-600 border-3 border-[#21130a] shadow-[4px_4px_0px_#21130a] mb-2 transform -rotate-1">
            <h1 className="font-pixel text-2xl md:text-3xl text-amber-300 drop-shadow-[2px_2px_0px_#000000]">
              VELOPIXEL
            </h1>
          </div>
          <div className="font-pixel text-xs text-amber-900 tracking-wider">
            GRAND TOUR CYCLING SIMULATOR
          </div>
          <p className="text-sm font-mono text-stone-700 mt-1 max-w-sm mx-auto">
            Deep cycling physics prototype with Critical Power, W' balance, slipstream drafting, and interactive elevation pacing.
          </p>
        </div>

        {/* Course Preview Banner & Route Editor Button */}
        <div className="pixel-box-sm p-2.5 bg-amber-100/90 mb-4 text-left font-mono text-[13px]">
          <div className="font-pixel text-[11px] text-amber-950 mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1 truncate max-w-[280px]">
              <span>🗺️ ACTIVE STAGE:</span>
              <b className="text-amber-900">{activeRoute?.name || 'Classic Stage (48.5km)'}</b>
            </span>
            <span className="text-emerald-800 font-bold whitespace-nowrap ml-1">
              {activeRoute ? `${activeRoute.totalDistanceKm}km · +${activeRoute.totalAscentMeters}m D+` : '48.5km'}
            </span>
          </div>
          <div className="text-stone-800 text-xs leading-tight flex items-center justify-between gap-2">
            <span className="truncate">{activeRoute?.description || '15km Flat -> 10km Rollers -> 4km @ 8% Col -> 4km Descent -> Sprint'}</span>
            {onOpenRouteEditor && (
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRouteEditor();
                }}
                className="pixel-btn text-[11px] py-0.5 px-2 bg-amber-600 hover:bg-amber-500 text-stone-950 font-bold whitespace-nowrap"
              >
                🛠️ Route Builder
              </button>
            )}
          </div>

          {/* Quick Preset Selector Buttons */}
          <div className="flex flex-wrap gap-1 mt-2 pt-1.5 border-t border-amber-900/30">
            {PRESET_ROUTES.map((p) => {
              const isCurrent = activeRoute?.id === p.id;
              const shortName =
                p.id === 'classic-stage'
                  ? 'Classic'
                  : p.id === 'ardennes-stage'
                  ? 'Ardennes'
                  : p.id === 'roubaix-stage'
                  ? 'Roubaix'
                  : p.id === 'strade-stage'
                  ? 'Strade'
                  : p.id === 'alpine-stage'
                  ? "Alpe d'Huez"
                  : 'Sanremo';
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onSelectPreset?.(p);
                  }}
                  className={`text-[11px] px-1.5 py-0.5 border font-bold transition-all cursor-pointer ${
                    isCurrent
                      ? 'bg-amber-800 text-amber-100 border-amber-950 shadow-xs'
                      : 'bg-amber-100/70 hover:bg-amber-200 text-stone-800 border-amber-800/40'
                  }`}
                >
                  {shortName} ({p.totalDistanceKm}k)
                </button>
              );
            })}
          </div>
        </div>

        {/* Choose Rider / WorldTour Pro */}
        <div className="mb-4 text-left font-mono">
          <div className="flex items-center justify-between mb-1.5">
            <label className="font-pixel text-xs text-amber-950">
              YOUR WORLDTOUR RIDER & PHENOTYPE:
            </label>
            <div className="flex items-center gap-1">
              {onPickRandomRider && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onPickRandomRider();
                  }}
                  className="pixel-btn text-[10.5px] px-1.5 py-0.5 bg-amber-200 hover:bg-amber-300 text-stone-900 font-pixel whitespace-nowrap"
                >
                  🎲 RANDOM PRO
                </button>
              )}
              {onOpenRiderSelect && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRiderSelect();
                  }}
                  className="pixel-btn text-[11px] px-2 py-0.5 bg-amber-700 hover:bg-amber-600 text-amber-100 font-pixel shadow-xs whitespace-nowrap"
                >
                  🚴 BROWSE ROSTER (521)
                </button>
              )}
            </div>
          </div>

          {/* Active Pro Rider Spotlight Card */}
          {selectedPlayerRider ? (() => {
            const bonuses = calculatePhenotypeBonuses(selectedPlayerRider.phenotype);
            const palette = getTeamPalette(
              selectedPlayerRider.team,
              inferDivisionFromRiderId(selectedPlayerRider.id)
            );
            const sprintWatts = Math.round(selectedPlayerRider.criticalPower * bonuses.maxSprintMultiplier);
            const wkg = (selectedPlayerRider.criticalPower / selectedPlayerRider.weightKg).toFixed(1);
            const ratingInfo = calculateRiderRating(selectedPlayerRider);

            return (
              <div
                onClick={() => onOpenRiderSelect?.()}
                className="pixel-box-sm p-2.5 bg-stone-900 text-amber-100 border-2 border-amber-950 cursor-pointer hover:border-amber-600 transition-all group"
              >
                <div className="flex items-center justify-between border-b border-stone-700 pb-1.5 mb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-base">{getCountryFlag(selectedPlayerRider.nationality)}</span>
                    <span
                      className="w-3.5 h-3.5 border border-white/60 shadow-xs flex-shrink-0"
                      style={{ backgroundColor: palette.jersey }}
                    />
                    <div>
                      <div className="font-pixel text-sm text-amber-300 group-hover:text-amber-200">
                        {selectedPlayerRider.name}
                      </div>
                      <div className="text-[11px] text-stone-400">
                        {selectedPlayerRider.team}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <span className="inline-block bg-amber-800 text-amber-200 text-[10px] font-pixel px-1.5 py-0.5 border border-amber-600">
                        🏷️ {selectedPlayerRider.phenotype}
                      </span>
                      {bonuses.cdaReductionPercent > 0 && (
                        <span className="inline-block bg-cyan-950 text-cyan-300 text-[10px] font-pixel px-1.5 py-0.5 border border-cyan-700 font-bold shadow-xs">
                          💨 -{bonuses.cdaReductionPercent}% CdA
                        </span>
                      )}
                      <span className="inline-block bg-amber-400 text-stone-950 text-[10px] font-pixel px-1.5 py-0.5 border border-amber-950 font-bold shadow-xs">
                        ⭐ {ratingInfo.ratingDisplay}
                      </span>
                    </div>
                    <div className="text-[10px] text-stone-400 mt-0.5 group-hover:text-amber-300">
                      Click to Change Rider ❯
                    </div>
                  </div>
                </div>

                {/* Stat Badges */}
                <div className="grid grid-cols-4 gap-1 text-center font-mono text-[11px]">
                  <div className="bg-stone-800 p-1 border border-stone-700">
                    <div className="text-[9.5px] text-amber-400">CRITICAL POWER</div>
                    <div className="font-bold text-amber-100">{selectedPlayerRider.criticalPower}W ({wkg}w/kg)</div>
                  </div>
                  <div className="bg-stone-800 p-1 border border-stone-700">
                    <div className="text-[9.5px] text-emerald-400">TOP SPRINT</div>
                    <div className="font-bold text-emerald-200">{sprintWatts}W ({bonuses.maxSprintMultiplier.toFixed(1)}x)</div>
                  </div>
                  <div className="bg-stone-800 p-1 border border-stone-700">
                    <div className="text-[9.5px] text-sky-400">W' TANK</div>
                    <div className="font-bold text-sky-200">{bonuses.wPrimeMax} J</div>
                  </div>
                  <div className="bg-stone-800 p-1 border border-stone-700">
                    <div className="text-[9.5px] text-orange-400">GLYCOGEN</div>
                    <div className="font-bold text-orange-200">
                      {bonuses.glycogenBonusPercent >= 0 ? `+${bonuses.glycogenBonusPercent}%` : `${bonuses.glycogenBonusPercent}%`}
                    </div>
                  </div>
                </div>
              </div>
            );
          })() : null}
        </div>

        {/* Primary Start CTA */}
        <button
          data-start="true"
          onClick={() => onStartRace(selectedArchetype, selectedPlayerRider?.id)}
          className="pixel-btn w-full bg-emerald-600 hover:bg-emerald-500 text-white font-pixel text-[15px] py-3 px-4 shadow-[3px_3px_0px_#14532d] uppercase tracking-wider active:translate-y-0.5 cursor-pointer"
        >
          START RACE (SPACE / ENTER)
        </button>

        {/* Controls footer */}
        <div className="mt-4 text-xs font-mono text-stone-600 flex justify-center gap-3">
          <span>Space/P: Pause</span>
          <span>·</span>
          <span>1-4: Team Orders</span>
          <span>·</span>
          <span>M: Sound Mute</span>
        </div>
      </div>
    </div>
  );
};

interface PauseModalProps {
  onResume: () => void;
  onRestart: () => void;
  onOpenLeaderboard: () => void;
  onReturnToTitle?: () => void;
  isStageRace?: boolean;
  isGroupRide?: boolean;
  onSaveAndExitTour?: () => void;
  onSaveAndExitRide?: () => void;
  fitSummary?: FitSummaryStats;
  onDownloadFit?: () => string | null;
}

export const PauseModal: React.FC<PauseModalProps> = ({
  onResume,
  onRestart,
  onOpenLeaderboard,
  onReturnToTitle,
  isStageRace = false,
  isGroupRide = false,
  onSaveAndExitTour,
  onSaveAndExitRide,
  fitSummary,
  onDownloadFit,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  const hasFitData = (fitSummary?.sampleCount ?? 0) > 0;

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/75 flex items-center justify-center p-4">
      <div className="pixel-box max-w-sm w-full p-5 bg-[#fff8e7] text-center">
        <h2 className="font-pixel text-[19px] text-amber-950 mb-1">
          {isGroupRide ? '⏸️ GROUP RIDE PAUSED' : '⏸️ RACE PAUSED'}
        </h2>
        <p className="font-mono text-sm text-stone-700 mb-4">
          {isGroupRide
            ? 'Training paceline and physics are paused.'
            : 'Simulation physics and riders are paused.'}
        </p>

        <div className="space-y-2 font-pixel text-[13px]">
          <button
            onClick={onResume}
            className="pixel-btn w-full bg-emerald-600 hover:bg-emerald-500 text-white py-2.5 cursor-pointer"
          >
            {isGroupRide ? 'RESUME RIDE (ESC / P)' : 'RESUME RACE (ESC / P)'}
          </button>
          {!isGroupRide && (
            <button
              onClick={onOpenLeaderboard}
              className="pixel-btn w-full bg-amber-200 hover:bg-amber-300 text-stone-900 py-2.5 cursor-pointer"
            >
              VIEW LEADERBOARD
            </button>
          )}
          {hasFitData && onDownloadFit && (
            <button
              type="button"
              data-testid="pause-download-fit-btn"
              onClick={() => {
                soundManager.playClick();
                const name = onDownloadFit();
                if (name) setDownloadedFilename(name);
              }}
              className="pixel-btn w-full bg-sky-700 hover:bg-sky-600 text-white py-2.5 cursor-pointer"
            >
              ⬇ DOWNLOAD .FIT ({fitSummary!.sampleCount}s · {fitSummary!.lapCount}{' '}
              {fitSummary!.lapCount === 1 ? 'LAP' : 'LAPS'})
            </button>
          )}
          {downloadedFilename && (
            <div
              data-testid="pause-fit-confirmation"
              className="font-mono text-xs text-emerald-800 bg-emerald-100 border border-emerald-500 px-2 py-1 truncate"
            >
              ✓ Saved {downloadedFilename}
            </div>
          )}
          {isStageRace && onSaveAndExitTour && (
            <button
              onClick={onSaveAndExitTour}
              className="pixel-btn w-full bg-yellow-400 hover:bg-yellow-300 text-amber-950 py-2.5 font-bold cursor-pointer"
            >
              💾 SAVE &amp; EXIT TOUR
            </button>
          )}
          {!isStageRace && onSaveAndExitRide && (
            <button
              type="button"
              data-testid="pause-save-exit-ride-btn"
              onClick={() => {
                soundManager.playClick();
                onSaveAndExitRide();
              }}
              className="pixel-btn w-full bg-yellow-400 hover:bg-yellow-300 text-amber-950 py-2.5 font-bold cursor-pointer"
            >
              {isGroupRide ? '💾 SAVE & EXIT RIDE' : '💾 SAVE & EXIT RACE'}
            </button>
          )}
          <button
            onClick={onRestart}
            className="pixel-btn w-full bg-red-600 hover:bg-red-500 text-white py-2 cursor-pointer"
          >
            {isGroupRide ? 'RESTART GROUP RIDE' : 'RESTART STAGE'}
          </button>
          {onReturnToTitle && (
            <button
              onClick={onReturnToTitle}
              className="pixel-btn w-full bg-stone-300 hover:bg-stone-400 text-stone-900 py-2 cursor-pointer"
            >
              ← TITLE MENU
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

interface VictoryModalProps {
  player: RiderState;
  allRiders: RiderState[];
  elapsedSeconds: number;
  onRestartRace: () => void;
  finishers?: RaceFinisher[];
  activeRouteName?: string;
  stageDistanceKm?: number;
  onClose?: () => void;
  onReturnToTitle?: () => void;
  fitSummary?: FitSummaryStats;
  onDownloadFit?: () => string | null;
}

export const VictoryModal: React.FC<VictoryModalProps> = ({
  player,
  allRiders,
  elapsedSeconds,
  onRestartRace,
  finishers,
  activeRouteName = 'Mont-Amateur Classic',
  stageDistanceKm = 48.5,
  onClose,
  onReturnToTitle,
  fitSummary,
  onDownloadFit,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  // Sort riders: finishers first ordered by rank/time, then remaining riders by distance
  const sortedRiders = React.useMemo(() => {
    if (finishers && finishers.length > 0) {
      const finishedIds = new Set(finishers.map((f) => f.riderId));
      const unFinished = [...allRiders]
        .filter((r) => !finishedIds.has(r.id))
        .sort((a, b) => b.distance - a.distance);

      // Build unified list
      const list: Array<{
        rank: number;
        riderId: string;
        name: string;
        lastName: string;
        team: string;
        nationality: string;
        jerseyColor: string;
        isPlayer: boolean;
        deltaText: string;
        hasFinished: boolean;
        phenotype?: string;
      }> = [];

      finishers.forEach((f) => {
        list.push({
          rank: f.rank,
          riderId: f.riderId,
          name: f.name,
          lastName: f.lastName || getRiderLastName(f.name),
          team: f.team,
          nationality: f.nationality,
          jerseyColor: f.jerseyColor,
          isPlayer: f.isPlayer,
          deltaText: f.deltaText,
          hasFinished: true,
          phenotype: f.phenotype,
        });
      });

      unFinished.forEach((r, idx) => {
        const distBehind = Math.max(0, (allRiders[0]?.distance || 0) - r.distance);
        list.push({
          rank: finishers.length + idx + 1,
          riderId: r.id,
          name: r.name,
          lastName: getRiderLastName(r.name),
          team: r.team || 'WorldTour',
          nationality: r.nationality || 'FRA',
          jerseyColor: r.jerseyColor,
          isPlayer: r.isPlayer,
          deltaText: `+${Math.round(distBehind)}m`,
          hasFinished: false,
          phenotype: r.phenotype,
        });
      });

      return list;
    }

    // Fallback if no finishers array passed
    const sorted = [...allRiders].sort((a, b) => b.distance - a.distance);
    return sorted.map((r, idx) => ({
      rank: idx + 1,
      riderId: r.id,
      name: r.name,
      lastName: getRiderLastName(r.name),
      team: r.team || 'WorldTour',
      nationality: r.nationality || 'FRA',
      jerseyColor: r.jerseyColor,
      isPlayer: r.isPlayer,
      deltaText: idx === 0 ? 'Winner' : `+${idx * 3}s`,
      hasFinished: r.hasFinished ?? (idx === 0),
      phenotype: r.phenotype,
    }));
  }, [allRiders, finishers]);

  const playerItem = sortedRiders.find((r) => r.isPlayer);
  const playerRank = playerItem ? playerItem.rank : 1;
  const winner = sortedRiders[0];
  const second = sortedRiders[1];
  const third = sortedRiders[2];

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = Math.floor(secs % 60);
    return `${m}m ${s.toString().padStart(2, '0')}s`;
  };

  const isGroupRide = player.raceMode === 'group-ride';
  const isPodium = !isGroupRide && playerRank <= 3;

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/85 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div
        data-testid={isGroupRide ? 'group-ride-complete-modal' : 'victory-modal'}
        className="pixel-box max-w-xl w-full p-5 bg-[#fff8e7] text-center my-auto max-h-[92vh] flex flex-col"
      >
        {/* Ribbon */}
        <div
          className={`inline-block border-2 px-3 py-1 font-pixel text-[13px] mb-1 mx-auto shadow-xs ${
            isGroupRide
              ? 'bg-emerald-600 border-emerald-950 text-white'
              : 'bg-amber-500 border-amber-950 text-amber-950'
          }`}
        >
          {isGroupRide
            ? '🤝 TEAM GROUP RIDE COMPLETE'
            : isPodium
            ? '🏆 STAGE PODIUM CELEBRATION 🏆'
            : '🏁 OFFICIAL STAGE RESULTS 🏁'}
        </div>

        <h2 className="font-pixel text-[22px] sm:text-[26px] text-stone-950 mb-0.5">
          {isGroupRide
            ? 'TRAINING RIDE FINISHED'
            : playerRank === 1
            ? '🥇 STAGE VICTORY!'
            : `FINISHED ${playerRank}TH PLACE`}
        </h2>
        <p className="font-mono text-sm text-stone-700 mb-3">
          {activeRouteName} ({stageDistanceKm.toFixed(1)} km)
          {isGroupRide ? ` · ${allRiders.length} ${player.team || 'Team'} Riders` : ''}
        </p>

        {/* Pixel Podium Graphic (Race Modes Only — omitted for non-competitive Group Ride) */}
        {!isGroupRide && (
          <div className="flex items-end justify-center gap-2 mb-3 h-28 border-b-2 border-amber-950 pb-1 flex-shrink-0">
            {/* 2nd Place */}
            <div className="flex flex-col items-center">
              <span className="text-xs">🥈</span>
              <span className="font-mono text-xs font-bold truncate max-w-[92px] text-stone-800" title={second?.name}>
                {second?.lastName || '2nd'}
              </span>
              <div className="w-18 bg-slate-400 border-2 border-amber-950 h-16 flex flex-col items-center justify-center font-pixel text-[13px] text-white shadow-xs">
                <span>2nd</span>
                <span className="text-[10px] font-mono text-slate-100">{second?.deltaText || '+0:04'}</span>
              </div>
            </div>

            {/* 1st Place */}
            <div className="flex flex-col items-center">
              <span className="text-base animate-bounce">👑</span>
              <span className="font-mono text-xs font-black text-amber-950 truncate max-w-[100px]" title={winner?.name}>
                {winner?.lastName || 'Winner'}
              </span>
              <div className="w-22 bg-amber-400 border-2 border-amber-950 h-22 flex flex-col items-center justify-center font-pixel text-[15px] text-amber-950 font-bold shadow-xs">
                <span>1st</span>
                <span className="text-[10px] font-mono text-amber-900 font-bold">STAGE WIN</span>
              </div>
            </div>

            {/* 3rd Place */}
            <div className="flex flex-col items-center">
              <span className="text-xs">🥉</span>
              <span className="font-mono text-xs font-bold truncate max-w-[92px] text-stone-800" title={third?.name}>
                {third?.lastName || '3rd'}
              </span>
              <div className="w-18 bg-amber-700 border-2 border-amber-950 h-12 flex flex-col items-center justify-center font-pixel text-[13px] text-white shadow-xs">
                <span>3rd</span>
                <span className="text-[10px] font-mono text-amber-100">{third?.deltaText || '+0:12'}</span>
              </div>
            </div>
          </div>
        )}

        {/* Player Performance Quick Metrics */}
        <div className="pixel-box-sm p-2 bg-amber-100/90 font-mono text-xs grid grid-cols-4 gap-1.5 text-center mb-3 flex-shrink-0">
          <div>
            <span className="text-stone-600 block text-[10px]">TIME</span>
            <span className="font-bold text-stone-950">{formatTime(elapsedSeconds)}</span>
          </div>
          <div>
            <span className="text-stone-600 block text-[10px]">AVG SPEED</span>
            <span className="font-bold text-stone-950">
              {((stageDistanceKm / (Math.max(1, elapsedSeconds) / 3600)) || 0).toFixed(1)} km/h
            </span>
          </div>
          <div>
            <span className="text-stone-600 block text-[10px]">PRO CP</span>
            <span className="font-bold text-stone-950">{player.criticalPower}W</span>
          </div>
          <div>
            <span className="text-stone-600 block text-[10px]">WORK &gt; CP</span>
            <span className="font-bold text-stone-950">
              {(player.aboveCpKjBurned ?? 0).toFixed(1)} kJ
            </span>
          </div>
        </div>

        {/* Recorded 1Hz FIT Activity Telemetry Strip */}
        {(fitSummary?.sampleCount ?? 0) > 0 && (
          <div
            data-testid="victory-fit-telemetry"
            className="pixel-box-sm px-2.5 py-1.5 bg-stone-900 text-amber-100 font-mono text-xs flex flex-wrap items-center justify-between gap-2 mb-3 flex-shrink-0 tabular-nums"
          >
            <span>
              AVG <strong className="text-sky-300">{fitSummary!.avgPowerWatts}W</strong>
            </span>
            <span>
              NP <strong className="text-amber-300">{fitSummary!.normalizedPowerWatts}W</strong>
            </span>
            <span>
              WORK <strong className="text-emerald-300">{Math.round(fitSummary!.totalWorkJoules / 1000)} kJ</strong>
            </span>
            {fitSummary!.avgHeartRateBpm !== undefined && (
              <span>
                AVG HR <strong className="text-rose-300">{fitSummary!.avgHeartRateBpm} bpm</strong>
              </span>
            )}
            <span>
              ASCENT <strong className="text-stone-200">+{fitSummary!.totalAscentMeters}m</strong>
            </span>
            {fitSummary!.trainingStressScore !== undefined && (
              <span>
                TSS <strong className="text-amber-300">{fitSummary!.trainingStressScore.toFixed(0)}</strong>
              </span>
            )}
            <span className="text-stone-400">
              {fitSummary!.lapCount} {fitSummary!.lapCount === 1 ? 'Lap' : 'Laps'} · {fitSummary!.sampleCount}s
            </span>
          </div>
        )}

        {/* Non-Competitive Teammates Roster OR Full Stage Classification Results */}
        {isGroupRide ? (
          <div className="text-left border border-emerald-900/50 bg-emerald-50/70 mb-3 overflow-hidden">
            <div className="bg-emerald-800 text-emerald-50 font-pixel text-[11px] px-2.5 py-1 flex items-center justify-between">
              <span>TRAINING SQUAD · 30S PACELINE</span>
              <span className="text-emerald-200 font-mono text-[10px]">
                {allRiders.length} TEAMMATES
              </span>
            </div>
            <div className="p-2 grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-xs max-h-[210px] overflow-y-auto">
              {[...allRiders]
                .sort((a, b) => (a.isPlayer === b.isPlayer ? (b.rating ?? 0) - (a.rating ?? 0) : a.isPlayer ? -1 : 1))
                .map((r) => (
                  <div
                    key={r.id}
                    className={`px-2 py-1 border flex items-center justify-between gap-1 ${
                      r.isPlayer
                        ? 'bg-amber-200/80 border-amber-700 font-bold'
                        : 'bg-white border-emerald-900/20'
                    }`}
                  >
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="shrink-0">{getCountryFlag(r.nationality || 'FRA')}</span>
                      <span className="truncate text-stone-900">{r.name}</span>
                    </div>
                    <span className="text-[10px] text-stone-500 shrink-0 tabular-nums">
                      {r.criticalPower}W
                    </span>
                  </div>
                ))}
            </div>
          </div>
        ) : (
          <div className="text-left flex-1 min-h-[160px] max-h-[300px] flex flex-col border border-amber-900/60 bg-amber-50 mb-3 overflow-hidden">
            <div className="bg-amber-900 text-amber-100 font-pixel text-[11px] px-2.5 py-1 flex items-center justify-between flex-shrink-0">
              <span>STAGE CLASSIFICATION · UCI TIME GAPS (&lt;3s)</span>
              <span className="text-amber-300 font-mono text-[10px]">{finishers ? `${finishers.length}/${allRiders.length} FINISHED` : `${allRiders.length} RIDERS`}</span>
            </div>

            <div className="overflow-y-auto flex-1 font-mono text-xs divide-y divide-amber-900/15">
              {sortedRiders.map((r) => {
                const medal = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : null;
                const isLead = r.rank === 1;

                return (
                  <div
                    key={r.riderId}
                    className={`px-2.5 py-1 flex items-center justify-between transition-colors ${
                      r.isPlayer
                        ? 'bg-amber-200/90 font-bold border-l-4 border-amber-600'
                        : isLead
                        ? 'bg-amber-100/60 font-semibold'
                        : 'hover:bg-amber-100/40'
                    }`}
                  >
                    {/* Left: Rank, Flag, Name & Team */}
                    <div className="flex items-center gap-1.5 min-w-0 pr-2">
                      <span className="w-5 text-right font-bold font-pixel text-[11px] text-stone-700 flex-shrink-0">
                        {medal || `${r.rank}.`}
                      </span>
                      <span className="text-sm flex-shrink-0">{getCountryFlag(r.nationality)}</span>
                      <span
                        className="w-2.5 h-2.5 border border-amber-950/40 flex-shrink-0"
                        style={{ backgroundColor: r.jerseyColor }}
                      />
                      <div className="truncate">
                        <span className="text-stone-950 font-bold">
                          {r.lastName}
                        </span>
                        {r.isPlayer && (
                          <span className="ml-1 text-[10px] font-pixel text-amber-900 bg-amber-300 px-1 py-0.5 border border-amber-950">
                            YOU
                          </span>
                        )}
                        <span className="ml-1.5 text-[11px] text-stone-600 truncate">
                          {r.team}
                        </span>
                      </div>
                    </div>

                    {/* Right: Gap / Time Delta */}
                    <div className="text-right flex-shrink-0">
                      <span
                        className={`font-mono text-xs px-1.5 py-0.5 rounded-xs font-bold ${
                          isLead
                            ? 'bg-amber-300 text-stone-950 border border-amber-800'
                            : r.hasFinished
                            ? 'bg-stone-800 text-amber-200'
                            : 'bg-stone-200 text-stone-700'
                        }`}
                      >
                        {r.deltaText}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {downloadedFilename && (
          <div
            data-testid="victory-fit-confirmation"
            className="font-mono text-xs text-emerald-900 bg-emerald-100 border border-emerald-600 px-2.5 py-1 mb-2 truncate flex-shrink-0"
          >
            ✓ FIT file saved: <b>{downloadedFilename}</b>
          </div>
        )}

        {/* Modal Action Buttons */}
        <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
          {onReturnToTitle && (
            <button
              type="button"
              onClick={onReturnToTitle}
              className="pixel-btn flex-1 bg-stone-200 hover:bg-stone-300 text-stone-900 font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
            >
              ← TITLE MENU
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="pixel-btn flex-1 bg-amber-200 hover:bg-amber-300 text-stone-900 font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
            >
              {isGroupRide ? 'VIEW ROAD' : 'WATCH FINISH'}
            </button>
          )}
          {(fitSummary?.sampleCount ?? 0) > 0 && onDownloadFit && (
            <button
              type="button"
              data-testid="victory-download-fit-btn"
              onClick={() => {
                soundManager.playClick();
                const name = onDownloadFit();
                if (name) setDownloadedFilename(name);
              }}
              className="pixel-btn flex-1 bg-sky-700 hover:bg-sky-600 text-white font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
            >
              ⬇ DOWNLOAD .FIT
            </button>
          )}
          <button
            data-start="true"
            type="button"
            onClick={onRestartRace}
            className="pixel-btn flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-pixel text-[13px] py-2 uppercase tracking-wider cursor-pointer whitespace-nowrap"
          >
            {isGroupRide ? 'RIDE AGAIN' : 'RACE AGAIN'}
          </button>
        </div>
      </div>
    </div>
  );
};
