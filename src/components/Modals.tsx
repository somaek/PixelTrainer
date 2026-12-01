/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  RiderState,
  RiderArchetype,
  CourseRoute,
  RaceFinisher,
  SeasonEventResultLog,
  TrainerHistoryReceipt,
} from '../game/types.ts';
import { soundManager } from '../game/audio.ts';
import { DEFAULT_GPX_ROUTES } from '../game/defaultGpxRoutes.ts';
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
import type { FitBackupSummaryRecord } from '../game/fitBackupVault.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import logoImg from '../assets/logo.png';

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
    <div className="fixed inset-0 z-50 bg-[#121824] flex flex-col items-center justify-center p-4">
      {/* Background pixel motif pattern */}
      <div className="absolute inset-0 opacity-20 bg-[radial-gradient(#00E5FF_1px,transparent_1px)] [background-size:24px_24px] pointer-events-none" />

      {/* Main Game Card */}
      <div className="pixel-box-navy max-w-lg w-full overflow-hidden text-center relative z-10">
        <div className="racing-stripe-bar" />
        <div className="p-6">
          {/* Title Emblem Lockup */}
          <div className="mb-4 flex flex-col items-center">
            <h1 className="sr-only">Chasse Patate: World Tour Racing</h1>
            <img
              src={logoImg}
              alt="Chasse Patate: World Tour Racing"
              referrerPolicy="no-referrer"
              className="pixelated w-full max-w-[320px] h-auto object-contain select-none mb-1"
            />
            <p className="text-sm font-mono text-slate-300 mt-1 max-w-sm mx-auto">
              Deep cycling physics simulator with Critical Power, W&apos; balance, slipstream drafting, and interactive elevation pacing.
            </p>
          </div>

        {/* Course Preview Banner & Route Editor Button */}
        <div className="p-2.5 bg-[#121824] border-2 border-[#2C3B59] mb-4 text-left font-mono text-[13px]">
          <div className="font-pixel text-[11px] text-[#FFD700] mb-1 flex items-center justify-between">
            <span className="flex items-center gap-1 truncate max-w-[280px]">
              <span>🗺️ ACTIVE STAGE:</span>
              <b className="text-white">{activeRoute?.name || 'Classic Stage (48.5km)'}</b>
            </span>
            <span className="text-[#00E5FF] font-bold whitespace-nowrap ml-1">
              {activeRoute ? `${activeRoute.totalDistanceKm}km · +${activeRoute.totalAscentMeters}m D+` : '48.5km'}
            </span>
          </div>
          <div className="text-slate-300 text-xs leading-tight flex items-center justify-between gap-2">
            <span className="truncate">{activeRoute?.description || '15km Flat -> 10km Rollers -> 4km @ 8% Col -> 4km Descent -> Sprint'}</span>
            {onOpenRouteEditor && (
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRouteEditor();
                }}
                className="pixel-btn text-[11px] py-0.5 px-2 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] font-bold whitespace-nowrap cursor-pointer"
              >
                🛠️ Route Builder
              </button>
            )}
          </div>

          {/* Quick Preset Selector Buttons */}
          {DEFAULT_GPX_ROUTES.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-2 pt-1.5 border-t border-[#2C3B59]">
              {DEFAULT_GPX_ROUTES.map((p) => {
                const isCurrent = activeRoute?.id === p.id;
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
                        ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00] shadow-xs'
                        : 'bg-[#1A2234] hover:bg-[#243049] text-slate-200 border-[#2C3B59]'
                    }`}
                  >
                    {p.name} ({p.totalDistanceKm}k)
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Choose Rider / WorldTour Pro */}
        <div className="mb-4 text-left font-mono">
          <div className="flex items-center justify-between mb-1.5">
            <label className="font-pixel text-xs text-[#FFD700]">
              YOUR WORLDTOUR RIDER &amp; PHENOTYPE:
            </label>
            <div className="flex items-center gap-1">
              {onPickRandomRider && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onPickRandomRider();
                  }}
                  className="pixel-btn text-[10.5px] px-1.5 py-0.5 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-pixel whitespace-nowrap cursor-pointer"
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
                  className="pixel-btn text-[11px] px-2 py-0.5 bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-pixel font-bold shadow-xs whitespace-nowrap cursor-pointer"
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
                className="p-2.5 bg-[#0B0F1A] text-slate-100 border-2 border-[#2C3B59] cursor-pointer hover:border-[#00E5FF] transition-all group"
              >
                <div className="flex items-center justify-between border-b border-[#2C3B59] pb-1.5 mb-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-base">{getCountryFlag(selectedPlayerRider.nationality)}</span>
                    <span
                      className="w-3.5 h-3.5 border border-white/60 shadow-xs flex-shrink-0"
                      style={{ backgroundColor: palette.jersey }}
                    />
                    <div>
                      <div className="font-pixel text-sm text-[#FFD700] group-hover:text-[#FFE44D]">
                        {selectedPlayerRider.name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {selectedPlayerRider.team}
                      </div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      <span className="inline-block bg-[#243049] text-[#00E5FF] text-[10px] font-pixel px-1.5 py-0.5 border border-[#3A4D73]">
                        🏷️ {selectedPlayerRider.phenotype}
                      </span>
                      {bonuses.cdaReductionPercent > 0 && (
                        <span className="inline-block bg-cyan-950 text-[#00E5FF] text-[10px] font-pixel px-1.5 py-0.5 border border-[#00E5FF]/60 font-bold shadow-xs">
                          💨 -{bonuses.cdaReductionPercent}% CdA
                        </span>
                      )}
                      <span className="inline-block bg-[#FFD700] text-[#121824] text-[10px] font-pixel px-1.5 py-0.5 border border-[#FF8C00] font-bold shadow-xs">
                        ⭐ {ratingInfo.ratingDisplay}
                      </span>
                    </div>
                    <div className="text-[10px] text-slate-400 mt-0.5 group-hover:text-[#00E5FF]">
                      Click to Change Rider ❯
                    </div>
                  </div>
                </div>

                {/* Stat Badges */}
                <div className="grid grid-cols-4 gap-1 text-center font-mono text-[11px]">
                  <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                    <div className="text-[9.5px] text-[#FFD700]">CRITICAL POWER</div>
                    <div className="font-bold text-white">{selectedPlayerRider.criticalPower}W ({wkg}w/kg)</div>
                  </div>
                  <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                    <div className="text-[9.5px] text-emerald-400">TOP SPRINT</div>
                    <div className="font-bold text-emerald-200">{sprintWatts}W ({bonuses.maxSprintMultiplier.toFixed(1)}x)</div>
                  </div>
                  <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                    <div className="text-[9.5px] text-[#00E5FF]">W&apos; TANK</div>
                    <div className="font-bold text-cyan-200">{bonuses.wPrimeMax} J</div>
                  </div>
                  <div className="bg-[#121824] p-1 border border-[#2C3B59]">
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
          className="pixel-btn w-full bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel font-bold text-[15px] py-3 px-4 uppercase tracking-wider active:translate-y-0.5 cursor-pointer"
        >
          START RACE (SPACE / ENTER)
        </button>

        {/* Controls footer */}
        <div className="mt-4 text-xs font-mono text-slate-400 flex justify-center gap-3">
          <span>Space/P: Pause</span>
          <span>·</span>
          <span>1-4: Team Orders</span>
          <span>·</span>
          <span>M: Sound Mute</span>
        </div>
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
  intervalsStatus?: IntervalsStatus;
  activeFitBackup?: FitBackupSummaryRecord | null;
  isUploadingFitToIntervals?: boolean;
  onUploadActiveFitToIntervals?: () => void;
  onConnectIntervals?: () => void;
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
  intervalsStatus,
  activeFitBackup,
  isUploadingFitToIntervals = false,
  onUploadActiveFitToIntervals,
  onConnectIntervals,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  const hasFitData = (fitSummary?.sampleCount ?? 0) > 0;
  const isUploaded = activeFitBackup?.intervalsUploadStatus === 'uploaded';
  const isUploadError = activeFitBackup?.intervalsUploadStatus === 'error';

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/80 flex items-center justify-center p-4">
      <div className="pixel-box-navy max-w-sm w-full overflow-hidden text-center">
        <div className="racing-stripe-bar" />
        <div className="p-5">
          <h2 className="font-pixel text-[19px] text-[#FFD700] mb-1">
            {isGroupRide ? '⏸️ GROUP RIDE PAUSED' : '⏸️ RACE PAUSED'}
          </h2>
          <p className="font-mono text-sm text-slate-300 mb-4">
            {isGroupRide
              ? 'Training paceline and physics are paused.'
              : 'Simulation physics and riders are paused.'}
          </p>

          <div className="space-y-2 font-pixel text-[13px]">
            <button
              onClick={onResume}
              className="pixel-btn w-full bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold py-2.5 cursor-pointer"
            >
              {isGroupRide ? 'RESUME RIDE (ESC / P)' : 'RESUME RACE (ESC / P)'}
            </button>
            {!isGroupRide && (
              <button
                onClick={onOpenLeaderboard}
                className="pixel-btn w-full bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] py-2.5 cursor-pointer"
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
                className="pixel-btn w-full bg-[#007FA3] hover:bg-[#0099C2] text-white py-2.5 cursor-pointer"
              >
                ⬇ DOWNLOAD .FIT ({fitSummary!.sampleCount}s · {fitSummary!.lapCount}{' '}
                {fitSummary!.lapCount === 1 ? 'LAP' : 'LAPS'})
              </button>
            )}
            {downloadedFilename && (
              <div
                data-testid="pause-fit-confirmation"
                className="font-mono text-xs text-emerald-200 bg-emerald-950/80 border border-emerald-500/70 px-2 py-1 truncate"
              >
                ✓ Saved {downloadedFilename}
              </div>
            )}
            {hasFitData && intervalsStatus?.available && (onUploadActiveFitToIntervals || onConnectIntervals) && (
              intervalsStatus.connected ? (
                <button
                  type="button"
                  data-testid="pause-upload-intervals-btn"
                  disabled={isUploadingFitToIntervals}
                  onClick={() => {
                    soundManager.playClick();
                    onUploadActiveFitToIntervals?.();
                  }}
                  className={`pixel-btn w-full py-2.5 cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                    isUploaded
                      ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                      : isUploadError
                      ? 'bg-rose-700 hover:bg-rose-600 text-white'
                      : 'bg-[#1D4ED8] hover:bg-[#2563EB] text-white'
                  }`}
                >
                  {isUploadingFitToIntervals ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isUploaded ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : isUploadError ? (
                    <RefreshCw className="w-3.5 h-3.5" />
                  ) : (
                    <CloudUpload className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isUploadingFitToIntervals
                      ? 'UPLOADING TO INTERVALS.ICU...'
                      : isUploaded
                      ? 'UPLOADED TO INTERVALS.ICU'
                      : isUploadError
                      ? 'RETRY INTERVALS.ICU UPLOAD'
                      : 'UPLOAD TO INTERVALS.ICU'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="pause-connect-intervals-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onConnectIntervals?.();
                  }}
                  className="pixel-btn w-full bg-[#1A2234] hover:bg-[#243049] text-amber-300 border border-amber-500/60 py-2 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>CONNECT INTERVALS.ICU TO UPLOAD</span>
                </button>
              )
            )}
            {isUploaded && activeFitBackup?.intervalsActivityUrl && (
              <div className="font-mono text-xs text-emerald-200 bg-emerald-950/75 border border-emerald-500/70 px-2 py-1 flex items-center justify-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Uploaded</span>
                <a
                  href={activeFitBackup.intervalsActivityUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-cyan-300 underline"
                >
                  View <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
            {isUploadError && activeFitBackup?.intervalsLastError && (
              <div className="font-mono text-xs text-rose-200 bg-rose-950/75 border border-rose-500/70 px-2 py-1 flex items-center justify-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span className="truncate">{activeFitBackup.intervalsLastError}</span>
              </div>
            )}
            {isStageRace && onSaveAndExitTour && (
              <button
                onClick={onSaveAndExitTour}
                className="pixel-btn w-full bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] py-2.5 font-bold cursor-pointer"
              >
                💾 SAVE &amp; EXIT TOUR
              </button>
            )}
            {!isStageRace && !isGroupRide && onSaveAndExitRide && (
              <button
                type="button"
                data-testid="pause-save-exit-ride-btn"
                onClick={() => {
                  soundManager.playClick();
                  onSaveAndExitRide();
                }}
                className="pixel-btn w-full bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] py-2.5 font-bold cursor-pointer"
              >
                💾 SAVE &amp; EXIT RACE
              </button>
            )}
            <button
              onClick={onRestart}
              className="pixel-btn w-full bg-[#E52521] hover:bg-[#F43F3B] text-white py-2 cursor-pointer"
            >
              {isGroupRide ? 'RESTART GROUP RIDE' : 'RESTART STAGE'}
            </button>
            {onReturnToTitle && (
              <button
                onClick={onReturnToTitle}
                className="pixel-btn w-full bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 py-2 cursor-pointer"
              >
                ← TITLE MENU
              </button>
            )}
          </div>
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
  trainerHistoryReceipt?: TrainerHistoryReceipt | null;
  onOpenRaceHistory?: (recordId?: string) => void;
  intervalsStatus?: IntervalsStatus;
  activeFitBackup?: FitBackupSummaryRecord | null;
  isUploadingFitToIntervals?: boolean;
  onUploadActiveFitToIntervals?: () => void;
  onConnectIntervals?: () => void;
  seasonResultLog?: SeasonEventResultLog | null;
  onReturnToSeasonHub?: () => void;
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
  trainerHistoryReceipt,
  onOpenRaceHistory,
  intervalsStatus,
  activeFitBackup,
  isUploadingFitToIntervals = false,
  onUploadActiveFitToIntervals,
  onConnectIntervals,
  seasonResultLog,
  onReturnToSeasonHub,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  const isIntervalsUploaded = activeFitBackup?.intervalsUploadStatus === 'uploaded';
  const isIntervalsError = activeFitBackup?.intervalsUploadStatus === 'error';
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
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div
        data-testid={isGroupRide ? 'group-ride-complete-modal' : 'victory-modal'}
        className="pixel-box-navy max-w-xl w-full overflow-hidden text-center my-auto max-h-[92vh] flex flex-col text-slate-100"
      >
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-5 flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Ribbon */}
          <div
            className={`inline-block border-2 px-3 py-1 font-pixel text-[13px] mb-1 mx-auto shadow-xs font-bold ${
              isGroupRide
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : 'bg-[#FFD700] border-[#FF8C00] text-[#121824]'
            }`}
          >
            {isGroupRide
              ? '🤝 TEAM GROUP RIDE COMPLETE'
              : isPodium
              ? '🏆 STAGE PODIUM CELEBRATION 🏆'
              : '🏁 OFFICIAL STAGE RESULTS 🏁'}
          </div>

          <h2 className="font-pixel text-[22px] sm:text-[26px] text-[#FFD700] mb-0.5">
            {isGroupRide
              ? 'TRAINING RIDE FINISHED'
              : playerRank === 1
              ? '🥇 STAGE VICTORY!'
              : `FINISHED ${playerRank}TH PLACE`}
          </h2>
          <p className="font-mono text-sm text-slate-300 mb-3">
            {activeRouteName} ({stageDistanceKm.toFixed(1)} km)
            {isGroupRide ? ` · ${allRiders.length} ${player.team || 'Team'} Riders` : ''}
          </p>

          {/* Pixel Podium Graphic (Race Modes Only — omitted for non-competitive Group Ride) */}
          {!isGroupRide && (
            <div className="flex items-end justify-center gap-2 mb-3 h-28 border-b-2 border-[#2C3B59] pb-1 flex-shrink-0">
              {/* 2nd Place */}
              <div className="flex flex-col items-center">
                <span className="text-xs">🥈</span>
                <span className="font-mono text-xs font-bold truncate max-w-[92px] text-slate-200" title={second?.name}>
                  {second?.lastName || '2nd'}
                </span>
                <div className="w-18 bg-slate-500 border-2 border-slate-300 h-16 flex flex-col items-center justify-center font-pixel text-[13px] text-white shadow-xs">
                  <span>2nd</span>
                  <span className="text-[10px] font-mono text-slate-100">{second?.deltaText || '+0:04'}</span>
                </div>
              </div>

              {/* 1st Place */}
              <div className="flex flex-col items-center">
                <span className="text-base animate-bounce">👑</span>
                <span className="font-mono text-xs font-black text-[#FFD700] truncate max-w-[100px]" title={winner?.name}>
                  {winner?.lastName || 'Winner'}
                </span>
                <div className="w-22 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-2 border-[#FFE44D] h-22 flex flex-col items-center justify-center font-pixel text-[15px] text-[#121824] font-bold shadow-xs">
                  <span>1st</span>
                  <span className="text-[10px] font-mono text-[#121824] font-bold">STAGE WIN</span>
                </div>
              </div>

              {/* 3rd Place */}
              <div className="flex flex-col items-center">
                <span className="text-xs">🥉</span>
                <span className="font-mono text-xs font-bold truncate max-w-[92px] text-slate-200" title={third?.name}>
                  {third?.lastName || '3rd'}
                </span>
                <div className="w-18 bg-amber-700 border-2 border-amber-400 h-12 flex flex-col items-center justify-center font-pixel text-[13px] text-white shadow-xs">
                  <span>3rd</span>
                  <span className="text-[10px] font-mono text-amber-100">{third?.deltaText || '+0:12'}</span>
                </div>
              </div>
            </div>
          )}

          {/* Player Performance Quick Metrics */}
          <div className="p-2 bg-[#121824] border-2 border-[#2C3B59] font-mono text-xs grid grid-cols-4 gap-1.5 text-center mb-3 flex-shrink-0 tabular-nums">
            <div>
              <span className="text-slate-400 block text-[10px]">TIME</span>
              <span className="font-bold text-white">{formatTime(elapsedSeconds)}</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">AVG SPEED</span>
              <span className="font-bold text-[#00E5FF]">
                {((stageDistanceKm / (Math.max(1, elapsedSeconds) / 3600)) || 0).toFixed(1)} km/h
              </span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">PRO CP</span>
              <span className="font-bold text-[#FFD700]">{player.criticalPower}W</span>
            </div>
            <div>
              <span className="text-slate-400 block text-[10px]">WORK &gt; CP</span>
              <span className="font-bold text-emerald-400">
                {(player.aboveCpKjBurned ?? 0).toFixed(1)} kJ
              </span>
            </div>
          </div>

          {/* Recorded 1Hz FIT Activity Telemetry Strip */}
          {(fitSummary?.sampleCount ?? 0) > 0 && (
            <div
              data-testid="victory-fit-telemetry"
              className="px-2.5 py-1.5 bg-[#0B0F1A] text-slate-100 border border-[#2C3B59] font-mono text-xs flex flex-wrap items-center justify-between gap-2 mb-3 flex-shrink-0 tabular-nums"
            >
              <span>
                AVG <strong className="text-[#00E5FF]">{fitSummary!.avgPowerWatts}W</strong>
              </span>
              <span>
                NP <strong className="text-[#FFD700]">{fitSummary!.normalizedPowerWatts}W</strong>
              </span>
              <span>
                WORK <strong className="text-emerald-400">{Math.round(fitSummary!.totalWorkJoules / 1000)} kJ</strong>
              </span>
              {fitSummary!.avgHeartRateBpm !== undefined && (
                <span>
                  AVG HR <strong className="text-rose-400">{fitSummary!.avgHeartRateBpm} bpm</strong>
                </span>
              )}
              <span>
                ASCENT <strong className="text-slate-200">+{fitSummary!.totalAscentMeters}m</strong>
              </span>
              {fitSummary!.trainingStressScore !== undefined && (
                <span>
                  TSS <strong className="text-[#FFD700]">{fitSummary!.trainingStressScore.toFixed(0)}</strong>
                </span>
              )}
              <span className="text-slate-400">
                {fitSummary!.lapCount} {fitSummary!.lapCount === 1 ? 'Lap' : 'Laps'} · {fitSummary!.sampleCount}s
              </span>
            </div>
          )}

          {/* Season Mode Points & Fatigue Summary Banner */}
          {seasonResultLog && (
            <div
              data-testid="victory-season-result-banner"
              className="p-2.5 bg-[#1A2234] border-2 border-[#00E5FF] font-mono text-xs text-left mb-3 flex-shrink-0 space-y-1"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-pixel text-[10px] text-[#00E5FF]">
                  🌍 SEASON EVENT #{seasonResultLog.eventIndex + 1} POINTS SETTLED
                </span>
                <span className="bg-[#121824] border border-[#FFD700] text-[#FFD700] px-2 py-0.5 font-bold tabular-nums">
                  Top-10 Avg ★{seasonResultLog.top10AvgRating.toFixed(1)} →{' '}
                  {seasonResultLog.competitionMultiplier}x Multiplier
                </span>
              </div>
              {(() => {
                const userAwards = seasonResultLog.awards.filter((a) => a.isUserTeam);
                const totalUserPts = userAwards.reduce(
                  (sum, a) => sum + a.awardedPoints,
                  0
                );
                return (
                  <div className="text-slate-200">
                    Your Team Earned:{' '}
                    <b className="text-[#FFD700]">+{totalUserPts} Season Pts</b>
                    {userAwards.length > 0 &&
                      ` (${userAwards
                        .slice(0, 3)
                        .map((a) => `#${a.rank} ${a.riderName} +${a.awardedPoints}p`)
                        .join(' · ')})`}
                  </div>
                );
              })()}
              {seasonResultLog.newlyFatiguedRiderIds.length > 0 && (
                <div className="text-[11px] text-rose-300">
                  ⚠️ {seasonResultLog.newlyFatiguedRiderIds.length} Rider
                  {seasonResultLog.newlyFatiguedRiderIds.length === 1 ? '' : 's'} finished
                  &lt;40% glycogen and entered Fatigue (-20% W&apos; next race day).
                </div>
              )}
            </div>
          )}

          {/* Non-Competitive Teammates Roster OR Full Stage Classification Results */}
          {isGroupRide ? (
            <div className="text-left border-2 border-emerald-500/70 bg-[#0F2420] mb-3 overflow-hidden">
              <div className="bg-emerald-950 text-emerald-200 font-pixel text-[11px] px-2.5 py-1 flex items-center justify-between border-b border-emerald-500/50">
                <span>TRAINING SQUAD · 30S PACELINE</span>
                <span className="text-[#00E5FF] font-mono text-[10px]">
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
                          ? 'bg-[#243049] border-[#FFD700] font-bold text-[#FFD700]'
                          : 'bg-[#121824] border-[#2C3B59] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="shrink-0">{getCountryFlag(r.nationality || 'FRA')}</span>
                        <span className="truncate">{r.name}</span>
                      </div>
                      <span className="text-[10px] text-[#00E5FF] shrink-0 tabular-nums">
                        {r.criticalPower}W
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <div className="text-left flex-1 min-h-[160px] max-h-[300px] flex flex-col border-2 border-[#2C3B59] bg-[#121824] mb-3 overflow-hidden">
              <div className="bg-[#0B0F1A] text-[#FFD700] border-b border-[#2C3B59] font-pixel text-[11px] px-2.5 py-1 flex items-center justify-between flex-shrink-0">
                <span>STAGE CLASSIFICATION · UCI TIME GAPS (&lt;3s)</span>
                <span className="text-[#00E5FF] font-mono text-[10px]">{finishers ? `${finishers.length}/${allRiders.length} FINISHED` : `${allRiders.length} RIDERS`}</span>
              </div>

              <div className="overflow-y-auto flex-1 font-mono text-xs divide-y divide-[#2C3B59]/70">
                {sortedRiders.map((r, idx) => {
                  const medal = r.rank === 1 ? '🥇' : r.rank === 2 ? '🥈' : r.rank === 3 ? '🥉' : null;
                  const isLead = r.rank === 1;

                  return (
                    <div
                      key={r.riderId}
                      className={`px-2.5 py-1 flex items-center justify-between transition-colors ${
                        r.isPlayer
                          ? 'bg-[#243049] font-bold border-l-4 border-[#FFD700]'
                          : isLead
                          ? 'bg-[#2B2514] font-semibold'
                          : idx % 2 === 0
                          ? 'bg-[#121824] hover:bg-[#1E2940]'
                          : 'bg-[#161E2E] hover:bg-[#1E2940]'
                      }`}
                    >
                      {/* Left: Rank, Flag, Name & Team */}
                      <div className="flex items-center gap-1.5 min-w-0 pr-2">
                        <span className="w-5 text-right font-bold font-pixel text-[11px] text-[#FFD700] flex-shrink-0">
                          {medal || `${r.rank}.`}
                        </span>
                        <span className="text-sm flex-shrink-0">{getCountryFlag(r.nationality)}</span>
                        <span
                          className="w-2.5 h-2.5 border border-white/40 flex-shrink-0"
                          style={{ backgroundColor: r.jerseyColor }}
                        />
                        <div className="truncate">
                          <span className="text-white font-bold">
                            {r.lastName}
                          </span>
                          {r.isPlayer && (
                            <span className="ml-1 text-[10px] font-pixel text-[#121824] bg-[#FFD700] px-1 py-0.5 border border-[#FF8C00]">
                              YOU
                            </span>
                          )}
                          <span className="ml-1.5 text-[11px] text-slate-400 truncate">
                            {r.team}
                          </span>
                        </div>
                      </div>

                      {/* Right: Gap / Time Delta */}
                      <div className="text-right flex-shrink-0 tabular-nums">
                        <span
                          className={`font-mono text-xs px-1.5 py-0.5 rounded-xs font-bold ${
                            isLead
                              ? 'bg-[#FFD700] text-[#121824] border border-[#FF8C00]'
                              : r.hasFinished
                              ? 'bg-[#0B0F1A] text-[#00E5FF] border border-[#2C3B59]'
                              : 'bg-[#1A2234] text-slate-400 border border-[#2C3B59]'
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
              className="font-mono text-xs text-emerald-200 bg-emerald-950/80 border border-emerald-500/70 px-2.5 py-1 mb-2 truncate flex-shrink-0"
            >
              ✓ FIT file saved: <b>{downloadedFilename}</b>
            </div>
          )}

          {isIntervalsUploaded && (
            <div
              data-testid="victory-intervals-uploaded-banner"
              className="font-mono text-xs text-emerald-200 bg-emerald-950/80 border border-emerald-500/70 px-2.5 py-1 mb-2 flex items-center justify-between gap-2 flex-shrink-0"
            >
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Uploaded to Intervals.icu</span>
              </span>
              {activeFitBackup?.intervalsActivityUrl && (
                <a
                  href={activeFitBackup.intervalsActivityUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 underline font-bold whitespace-nowrap"
                >
                  View Activity <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {isIntervalsError && activeFitBackup?.intervalsLastError && (
            <div
              data-testid="victory-intervals-error-banner"
              className="font-mono text-xs text-rose-200 bg-rose-950/80 border border-rose-500/70 px-2.5 py-1 mb-2 flex items-center gap-1.5 text-left flex-shrink-0"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span className="truncate">{activeFitBackup.intervalsLastError}</span>
            </div>
          )}

          {/* Trainer Race History Auto-Save Strip */}
          {!isGroupRide && trainerHistoryReceipt && (
            <div
              data-testid="victory-history-saved-strip"
              className="px-2.5 py-1.5 mb-2 bg-emerald-950/75 border border-emerald-500/70 font-mono text-xs flex flex-wrap items-center justify-between gap-2 text-left flex-shrink-0"
            >
              <div className="flex flex-wrap items-center gap-1.5 text-emerald-200">
                <span className="font-bold">✓ Saved to Trainer Race History</span>
                {(trainerHistoryReceipt.prDelta.isNewTimePr ||
                  trainerHistoryReceipt.prDelta.isNewRankPr ||
                  trainerHistoryReceipt.prDelta.isNewPowerPr) && (
                  <span className="text-[#FFD700] font-bold">
                    · ★ NEW COURSE PR
                    {trainerHistoryReceipt.prDelta.isNewTimePr
                      ? ' (Fastest Time)'
                      : trainerHistoryReceipt.prDelta.isNewRankPr
                      ? ' (Best Finish)'
                      : ' (Best NP)'}
                  </span>
                )}
              </div>
              {onOpenRaceHistory && (
                <button
                  type="button"
                  data-testid="victory-open-history-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRaceHistory(trainerHistoryReceipt.recordId);
                  }}
                  className="text-[#FFD700] hover:underline font-bold cursor-pointer whitespace-nowrap"
                >
                  View in Palmares →
                </button>
              )}
            </div>
          )}

          {/* Modal Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
            {onReturnToTitle && (
              <button
                type="button"
                onClick={onReturnToTitle}
                className="pixel-btn flex-1 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
              >
                ← TITLE MENU
              </button>
            )}
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="pixel-btn flex-1 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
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
                className="pixel-btn flex-1 bg-[#007FA3] hover:bg-[#0099C2] text-white font-pixel text-[13px] py-2 uppercase cursor-pointer whitespace-nowrap"
              >
                ⬇ DOWNLOAD .FIT
              </button>
            )}
            {(fitSummary?.sampleCount ?? 0) > 0 &&
              intervalsStatus?.available &&
              (onUploadActiveFitToIntervals || onConnectIntervals) && (
                intervalsStatus.connected ? (
                  <button
                    type="button"
                    data-testid="victory-upload-intervals-btn"
                    disabled={isUploadingFitToIntervals}
                    onClick={() => {
                      soundManager.playClick();
                      onUploadActiveFitToIntervals?.();
                    }}
                    className={`pixel-btn flex-1 font-pixel text-[12px] py-2 px-3 uppercase cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                      isIntervalsUploaded
                        ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                        : isIntervalsError
                        ? 'bg-rose-700 hover:bg-rose-600 text-white'
                        : 'bg-[#1D4ED8] hover:bg-[#2563EB] text-white'
                    }`}
                  >
                    {isUploadingFitToIntervals ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : isIntervalsUploaded ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : isIntervalsError ? (
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {isUploadingFitToIntervals
                        ? 'UPLOADING...'
                        : isIntervalsUploaded
                        ? 'UPLOADED'
                        : isIntervalsError
                        ? 'RETRY INTERVALS'
                        : 'INTERVALS.ICU'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="victory-connect-intervals-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onConnectIntervals?.();
                    }}
                    className="pixel-btn flex-1 bg-[#1A2234] hover:bg-[#243049] text-amber-300 border border-amber-500/60 font-pixel text-[12px] py-2 px-3 uppercase cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5"
                  >
                    <Link2 className="w-3.5 h-3.5 shrink-0" />
                    <span>CONNECT INTERVALS</span>
                  </button>
                )
              )}
            {onReturnToSeasonHub ? (
              <button
                data-start="true"
                data-testid="victory-return-season-hub-btn"
                type="button"
                onClick={onReturnToSeasonHub}
                className="pixel-btn flex-1 bg-gradient-to-b from-[#00E5FF] to-[#0099CC] hover:from-[#33ECFF] hover:to-[#00B8E6] text-[#121824] font-pixel font-bold text-[13px] py-2 uppercase tracking-wider cursor-pointer whitespace-nowrap"
              >
                🏆 SEASON STANDINGS &amp; NEXT EVENT →
              </button>
            ) : (
              <button
                data-start="true"
                type="button"
                onClick={onRestartRace}
                className="pixel-btn flex-1 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel font-bold text-[13px] py-2 uppercase tracking-wider cursor-pointer whitespace-nowrap"
              >
                {isGroupRide ? 'RIDE AGAIN' : 'RACE AGAIN'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
