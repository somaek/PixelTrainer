/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  CareerDebriefCard,
  type CareerRaceDebriefData,
  type CareerTrainingDebriefData,
} from './CareerDebriefCard.tsx';
import {
  ChaingangIntensity,
  DifficultyLevel,
  RiderState,
  RaceFinisher,
  SeasonEventResultLog,
  TrainerHistoryReceipt,
} from '../game/types.ts';
import { getChaingangIntensityMeta } from '../game/chaingang.ts';
import { soundManager } from '../game/audio.ts';
import { getCountryFlag } from '../game/roster.ts';
import { getRiderLastName } from '../game/riderNames.ts';
import { formatOrdinalRank } from '../game/trainerRaceHistory.ts';
import type { FitSummaryStats } from '../game/fitRecorder.ts';
import type { FitBackupSummaryRecord } from '../game/fitBackupVault.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { StravaStatus, StravaUploadStage } from '../game/stravaService.ts';
import { SIM_SPEED_OPTIONS, SimSpeedMultiplier } from '../game/simulationMode.ts';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_TIERS_ORDERED,
  type GraphicsPresetTier,
} from '../game/render3d/graphicsPresets.ts';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Settings,
} from 'lucide-react';

interface PauseModalProps {
  onResume: () => void;
  onRestart: () => void;
  onOpenLeaderboard: () => void;
  onReturnToTitle?: () => void;
  isStageRace?: boolean;
  isGroupRide?: boolean;
  routeName?: string;
  routeDistanceKm?: number;
  routeAscentMeters?: number;
  stageBadgeText?: string | null;
  onOpenRoutes?: () => void;
  onOpenTrainerSetup?: () => void;
  onOpenRiders?: () => void;
  onOpenPlayerGuide?: () => void;
  onOpenSettings?: () => void;
  isBleTrainerConnected?: boolean;
  difficulty?: DifficultyLevel;
  onChangeDifficulty?: (next: DifficultyLevel) => void;
  simSpeed?: SimSpeedMultiplier;
  showSimSpeedControls?: boolean;
  onSetSimSpeed?: (speed: SimSpeedMultiplier) => void;
  hudVisible?: boolean;
  onToggleHudVisible?: () => void;
  isMuted?: boolean;
  onToggleMute?: () => void;
  onSaveAndExitTour?: () => void;
  onSaveAndExitRide?: () => void;
  onExitCareerTraining?: () => void;
  fitSummary?: FitSummaryStats;
  onDownloadFit?: () => string | null;
  intervalsStatus?: IntervalsStatus;
  activeFitBackup?: FitBackupSummaryRecord | null;
  isUploadingFitToIntervals?: boolean;
  onUploadActiveFitToIntervals?: () => void;
  onConnectIntervals?: () => void;
  stravaStatus?: StravaStatus;
  stravaError?: string | null;
  isUploadingFitToStrava?: boolean;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadActiveFitToStrava?: () => void;
  onConnectStrava?: () => void;
  graphicsPreset?: GraphicsPresetTier;
  onChangeGraphicsPreset?: (next: GraphicsPresetTier) => void;
  isCooldownActive?: boolean;
  onEndCooldownRide?: () => void;
}

const DIFFICULTY_OPTIONS: Array<{
  level: DifficultyLevel;
  label: string;
  subLabel: string;
  title: string;
}> = [
  { level: 'easy', label: 'EASY', subLabel: '+10% AI', title: 'Easy (+10% AI drain)' },
  { level: 'normal', label: 'NORMAL', subLabel: '1.0x', title: 'Normal (1.0x parity)' },
  { level: 'hard', label: 'HARD', subLabel: '-10% AI', title: 'Hard (-10% AI drain)' },
  { level: 'expert', label: 'EXPERT', subLabel: '-20% AI', title: 'Expert (-20% AI drain)' },
];

export const PauseModal: React.FC<PauseModalProps> = ({
  onResume,
  onRestart,
  onOpenLeaderboard,
  onReturnToTitle,
  isStageRace = false,
  isGroupRide = false,
  routeName,
  routeDistanceKm,
  routeAscentMeters,
  stageBadgeText,
  onOpenRoutes,
  onOpenTrainerSetup,
  onOpenRiders,
  onOpenPlayerGuide,
  onOpenSettings,
  isBleTrainerConnected = false,
  difficulty = 'normal',
  onChangeDifficulty,
  simSpeed = 1,
  showSimSpeedControls = false,
  onSetSimSpeed,
  hudVisible = true,
  onToggleHudVisible,
  isMuted = false,
  onToggleMute,
  onSaveAndExitTour,
  onSaveAndExitRide,
  onExitCareerTraining,
  fitSummary,
  onDownloadFit,
  intervalsStatus,
  activeFitBackup,
  isUploadingFitToIntervals = false,
  onUploadActiveFitToIntervals,
  onConnectIntervals,
  stravaStatus,
  stravaError = null,
  isUploadingFitToStrava = false,
  stravaUploadPhase = null,
  onUploadActiveFitToStrava,
  onConnectStrava,
  graphicsPreset = 'high',
  onChangeGraphicsPreset,
  isCooldownActive = false,
  onEndCooldownRide,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  const hasFitData = (fitSummary?.sampleCount ?? 0) > 0;
  const isUploaded = activeFitBackup?.intervalsUploadStatus === 'uploaded';
  const isUploadError = activeFitBackup?.intervalsUploadStatus === 'error';
  const isStravaUploaded = activeFitBackup?.stravaUploadStatus === 'uploaded';
  const isStravaProcessingTimeout = activeFitBackup?.stravaUploadStatus === 'processing_timeout';
  const isStravaError = activeFitBackup?.stravaUploadStatus === 'error';

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-[4px] flex items-center justify-center p-3 sm:p-4">
      <div className="pixel-box-navy max-w-lg w-full max-h-[90vh] overflow-y-auto text-center shadow-2xl">
        <div className="racing-stripe-bar" />
        <div className="p-4 sm:p-5 space-y-3">
          {/* Stage Header Info */}
          <div className="border-b border-white/10 pb-2.5">
            <h2 className="font-pixel text-[18px] text-[#FFD700] mb-1">
              {isGroupRide ? '⏸️ GROUP RIDE PAUSED' : '⏸️ RACE PAUSED'}
            </h2>
            {stageBadgeText && (
              <div className="inline-block mb-1 text-[10.5px] font-mono font-bold bg-[#FFD700] text-[#121824] border border-[#070B14] px-2 py-0.5">
                {stageBadgeText}
              </div>
            )}
            {routeName ? (
              <div className="text-xs font-mono text-slate-200 flex items-center justify-center gap-1.5 flex-wrap">
                <span className="font-bold text-white truncate max-w-[260px]">{routeName}</span>
                {typeof routeDistanceKm === 'number' && (
                  <span className="text-[#00E5FF]">{routeDistanceKm} km</span>
                )}
                {typeof routeAscentMeters === 'number' && (
                  <span className="text-slate-400">· {routeAscentMeters}m D+</span>
                )}
              </div>
            ) : (
              <p className="font-mono text-xs text-slate-300">
                {isGroupRide
                  ? 'Training paceline and physics are paused.'
                  : 'Simulation physics and riders are paused.'}
              </p>
            )}
          </div>

          {/* Primary Resume CTA */}
          <button
            type="button"
            data-testid="pause-resume-btn"
            onClick={() => {
              soundManager.playClick();
              onResume();
            }}
            className="pixel-btn w-full bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel text-[14px] font-bold py-2.5 cursor-pointer"
          >
            {isCooldownActive
              ? '▶ RESUME COOLDOWN [P]'
              : isGroupRide
              ? '▶ RESUME RIDE [P]'
              : '▶ RESUME RACE [P]'}
          </button>

          {isCooldownActive && onEndCooldownRide && (
            <button
              type="button"
              data-testid="pause-end-cooldown-btn"
              onClick={() => {
                soundManager.playClick();
                onEndCooldownRide();
              }}
              className="pixel-btn w-full bg-rose-600 hover:bg-rose-500 text-white border-rose-300/70 font-pixel text-[13px] font-bold py-2 cursor-pointer"
            >
              ■ END COOLDOWN &amp; VIEW RESULTS
            </button>
          )}

          {/* Secondary Modals Grid (Routes, Trainer & Sim, Riders, Standings) */}
          <div className="grid grid-cols-2 gap-2 font-pixel text-[11.5px]">
            {onOpenRoutes && (
              <button
                type="button"
                data-testid="pause-routes-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRoutes();
                }}
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] py-2 px-2 cursor-pointer"
              >
                🗺️ ROUTES
              </button>
            )}
            {onOpenTrainerSetup && (
              <button
                type="button"
                data-testid="header-trainer-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenTrainerSetup();
                }}
                className={`pixel-btn py-2 px-2 font-bold cursor-pointer ${
                  isBleTrainerConnected
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-[#121824]'
                    : 'bg-[#00E5FF] hover:bg-[#5CEFFF] text-[#121824]'
                }`}
              >
                {isBleTrainerConnected ? '📡 BLE LIVE' : '📡 TRAINER & SIM'}
              </button>
            )}
            {onOpenRiders && (
              <button
                type="button"
                data-testid="pause-riders-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenRiders();
                }}
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] py-2 px-2 cursor-pointer"
              >
                🚴 RIDERS
              </button>
            )}
            {!isGroupRide && (
              <button
                type="button"
                data-testid="pause-standings-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenLeaderboard();
                }}
                className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold py-2 px-2 cursor-pointer"
              >
                🏆 STANDINGS [L]
              </button>
            )}
            {onOpenSettings && (
              <button
                type="button"
                data-testid="pause-settings-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenSettings();
                }}
                className={`pixel-btn bg-[#1E2A42] hover:bg-[#2A3B5B] text-[#00E5FF] border-[#3A4D73] hover:border-[#00E5FF] py-2 px-2 cursor-pointer flex items-center justify-center gap-1.5 ${
                  !isGroupRide ? 'col-span-2' : ''
                }`}
              >
                <Settings className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>SETTINGS</span>
              </button>
            )}
          </div>

          {/* Difficulty / Realism, Graphics Preset & Sim Speed Controls */}
          {(onChangeDifficulty || (showSimSpeedControls && onSetSimSpeed) || onChangeGraphicsPreset) && (
            <div className="bg-[#121824]/85 border border-[#2C3B59] rounded p-2.5 space-y-2 text-left">
              {onChangeGraphicsPreset && (
                <div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1">
                    <span className="uppercase tracking-wider font-bold text-[#00E5FF]">
                      Graphics
                    </span>
                    <span className="text-slate-300">
                      {GRAPHICS_PRESETS[graphicsPreset].label} ({GRAPHICS_PRESETS[graphicsPreset].maxPixelRatio}x DPR)
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1" data-testid="pause-graphics-quality-group">
                    {GRAPHICS_PRESET_TIERS_ORDERED.map((tier) => {
                      const cfg = GRAPHICS_PRESETS[tier];
                      const active = graphicsPreset === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          data-testid={`pause-graphics-quality-${tier}`}
                          aria-pressed={active}
                          title={cfg.description}
                          onClick={() => {
                            if (graphicsPreset !== tier) {
                              soundManager.playClick();
                              onChangeGraphicsPreset(tier);
                            }
                          }}
                          className={`px-1 py-1 text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                          }`}
                        >
                          <div>{cfg.label.toUpperCase()}</div>
                          <div className={`text-[9px] ${active ? 'text-[#121824]/80' : 'text-slate-400'}`}>
                            {cfg.shadowsEnabled ? `${cfg.shadowMapSize}px` : 'No Shadows'} · {cfg.maxPixelRatio}x
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {onChangeDifficulty && (
                <div className={onChangeGraphicsPreset ? 'pt-1.5 border-t border-[#2C3B59]' : ''}>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1">
                    <span className="uppercase tracking-wider font-bold text-[#FFD700]">
                      Difficulty / Realism
                    </span>
                    <span className="text-slate-300">
                      {difficulty.toUpperCase()} ({DIFFICULTY_OPTIONS.find((d) => d.level === difficulty)?.subLabel ?? '1.0x'})
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {DIFFICULTY_OPTIONS.map((opt) => {
                      const active = difficulty === opt.level;
                      return (
                        <button
                          key={opt.level}
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onChangeDifficulty(opt.level);
                          }}
                          title={opt.title}
                          className={`px-1 py-1 text-[10px] font-mono font-bold border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                              : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                          }`}
                        >
                          <div>{opt.label}</div>
                          <div className={`text-[9px] ${active ? 'text-[#121824]/80' : 'text-slate-400'}`}>
                            {opt.subLabel}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {showSimSpeedControls && onSetSimSpeed && (
                <div className={onChangeDifficulty || onChangeGraphicsPreset ? 'pt-1.5 border-t border-[#2C3B59]' : ''}>
                  <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 mb-1">
                    <span className="uppercase tracking-wider font-bold text-[#00E5FF]">
                      Sim Speed
                    </span>
                    <span className="text-slate-300">{simSpeed}x Realtime</span>
                  </div>
                  <div
                    data-testid="sim-speed-controls"
                    className="grid grid-cols-4 gap-1"
                    title="Simulation Test Speed (available only when no BLE Smart Trainer is connected)"
                  >
                    {SIM_SPEED_OPTIONS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        data-testid={`sim-speed-${spd}x`}
                        onClick={() => {
                          soundManager.playClick();
                          onSetSimSpeed(spd);
                        }}
                        aria-pressed={simSpeed === spd}
                        className={`py-1 text-[11px] font-mono font-bold border cursor-pointer transition-colors ${
                          simSpeed === spd
                            ? 'bg-[#FFD700] text-[#121824] border-[#070B14]'
                            : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Display, Audio & Settings Controls */}
          <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px]">
            {onToggleHudVisible && (
              <button
                type="button"
                data-testid="pause-hud-toggle-btn"
                onClick={() => {
                  soundManager.playClick();
                  onToggleHudVisible();
                }}
                className={`pixel-btn py-1.5 px-1.5 font-bold cursor-pointer ${
                  hudVisible
                    ? 'bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73]'
                    : 'bg-amber-500/20 hover:bg-amber-500/35 text-[#FFD700] border-[#FFD700]'
                }`}
                title="Toggle all live HUD overlays [H]"
              >
                {hudVisible ? '👁️ HUD: ON [H]' : '🙈 HUD: OFF [H]'}
              </button>
            )}
            {onToggleMute && (
              <button
                type="button"
                data-testid="pause-audio-toggle-btn"
                onClick={() => onToggleMute()}
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] py-1.5 px-1.5 font-bold cursor-pointer"
                title="Toggle Audio"
              >
                {isMuted ? '🔇 MUTED' : '🔊 AUDIO'}
              </button>
            )}
            {onOpenPlayerGuide && (
              <button
                type="button"
                data-testid="pause-settings-btn"
                onClick={() => {
                  soundManager.playClick();
                  onOpenPlayerGuide();
                }}
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] py-1.5 px-1.5 font-bold cursor-pointer"
                title="Controls, Hotkeys & Player Guide"
              >
                ⚙️ SETTINGS
              </button>
            )}
          </div>

          {/* FIT Export / Intervals Upload + Session Exit Controls */}
          <div className="space-y-2 font-pixel text-[12px]">
            {hasFitData && onDownloadFit && (
              <button
                type="button"
                data-testid="pause-download-fit-btn"
                onClick={() => {
                  soundManager.playClick();
                  const name = onDownloadFit();
                  if (name) setDownloadedFilename(name);
                }}
                className="pixel-btn w-full bg-[#007FA3] hover:bg-[#0099C2] text-white py-2 cursor-pointer"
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
                  className={`pixel-btn w-full py-2 cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 ${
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
            {hasFitData &&
              stravaStatus?.available &&
              (stravaStatus.connected || stravaStatus.configured) &&
              (onUploadActiveFitToStrava || onConnectStrava) && (
              stravaStatus.connected ? (
                <button
                  type="button"
                  data-testid="pause-upload-strava-btn"
                  disabled={isUploadingFitToStrava}
                  onClick={() => {
                    soundManager.playClick();
                    onUploadActiveFitToStrava?.();
                  }}
                  className={`pixel-btn w-full py-2 cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                    isStravaUploaded
                      ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                      : isStravaError
                      ? 'bg-rose-700 hover:bg-rose-600 text-white'
                      : 'bg-[#FC4C02] hover:bg-[#E04402] text-white'
                  }`}
                >
                  {isUploadingFitToStrava ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : isStravaUploaded ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : isStravaError ? (
                    <RefreshCw className="w-3.5 h-3.5" />
                  ) : (
                    <CloudUpload className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isUploadingFitToStrava
                      ? stravaUploadPhase === 'processing'
                        ? 'PROCESSING ON STRAVA...'
                        : 'UPLOADING TO STRAVA...'
                      : isStravaUploaded
                      ? 'UPLOADED TO STRAVA ✓'
                      : isStravaError
                      ? 'RETRY STRAVA UPLOAD'
                      : 'UPLOAD TO STRAVA'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="pause-connect-strava-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onConnectStrava?.();
                  }}
                  className="pixel-btn w-full bg-[#1A2234] hover:bg-[#243049] text-[#FF8A5C] border border-[#FC4C02]/60 py-2 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>CONNECT STRAVA TO UPLOAD</span>
                </button>
              )
            )}
            {isStravaUploaded && activeFitBackup?.stravaActivityUrl && (
              <div className="font-mono text-xs text-emerald-200 bg-emerald-950/75 border border-emerald-500/70 px-2 py-1 flex items-center justify-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Uploaded to Strava</span>
                <a
                  href={activeFitBackup.stravaActivityUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-cyan-300 underline"
                >
                  View <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            )}
            {isStravaProcessingTimeout && (
              <div className="font-mono text-xs text-amber-200 bg-amber-950/75 border border-amber-500/70 px-2 py-1 flex items-center justify-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>Still processing on Strava</span>
                {activeFitBackup?.stravaActivityUrl && (
                  <a
                    href={activeFitBackup.stravaActivityUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-cyan-300 underline"
                  >
                    Feed <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}
            {((isStravaError && activeFitBackup?.stravaLastError) || stravaError) && (
              <div className="font-mono text-xs text-rose-200 bg-rose-950/75 border border-rose-500/70 px-2 py-1 flex items-center justify-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span className="truncate">
                  {activeFitBackup?.stravaLastError || stravaError}
                </span>
              </div>
            )}
            {isStageRace && !isGroupRide && onSaveAndExitTour && (
              <button
                type="button"
                data-testid="pause-save-exit-tour-btn"
                onClick={onSaveAndExitTour}
                className="pixel-btn w-full bg-emerald-600 hover:bg-emerald-500 text-white py-2 font-bold cursor-pointer"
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
                className="pixel-btn w-full bg-emerald-600 hover:bg-emerald-500 text-white py-2 font-bold cursor-pointer"
              >
                💾 SAVE &amp; EXIT RACE
              </button>
            )}
            {isGroupRide && onExitCareerTraining && (
              <div className="space-y-1">
                <button
                  type="button"
                  data-testid="pause-exit-career-training-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onExitCareerTraining();
                  }}
                  className="pixel-btn w-full bg-amber-500 hover:bg-amber-400 text-[#121824] py-2 font-bold cursor-pointer"
                >
                  ← CAREER HUB (NO SAVE)
                </button>
                <p className="text-[10px] font-mono text-slate-400 text-center">
                  Training rides are not saved mid-ride. Any saved race stays intact.
                </p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onRestart}
                className="pixel-btn w-full bg-[#E52521] hover:bg-[#F43F3B] text-white py-2 cursor-pointer"
              >
                {isGroupRide ? 'RESTART RIDE' : 'RESTART STAGE'}
              </button>
              {onReturnToTitle && (
                <button
                  type="button"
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
  stravaStatus?: StravaStatus;
  stravaError?: string | null;
  isUploadingFitToStrava?: boolean;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadActiveFitToStrava?: () => void;
  onConnectStrava?: () => void;
  seasonResultLog?: SeasonEventResultLog | null;
  onReturnToSeasonHub?: () => void;
  careerTrainingDebrief?: CareerTrainingDebriefData | null;
  careerRaceDebrief?: CareerRaceDebriefData | null;
  onReturnToCareerHub?: () => void;
  chaingangSmoothnessScore?: number | null;
  chaingangIntensity?: ChaingangIntensity;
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
  stravaStatus,
  stravaError = null,
  isUploadingFitToStrava = false,
  stravaUploadPhase = null,
  onUploadActiveFitToStrava,
  onConnectStrava,
  seasonResultLog,
  onReturnToSeasonHub,
  careerTrainingDebrief = null,
  careerRaceDebrief = null,
  onReturnToCareerHub,
  chaingangSmoothnessScore = null,
  chaingangIntensity,
}) => {
  const [downloadedFilename, setDownloadedFilename] = React.useState<string | null>(null);
  const isIntervalsUploaded = activeFitBackup?.intervalsUploadStatus === 'uploaded';
  const isIntervalsError = activeFitBackup?.intervalsUploadStatus === 'error';
  const isStravaUploaded = activeFitBackup?.stravaUploadStatus === 'uploaded';
  const isStravaProcessingTimeout = activeFitBackup?.stravaUploadStatus === 'processing_timeout';
  const isStravaError = activeFitBackup?.stravaUploadStatus === 'error';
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
  const isChaingangSummary =
    isGroupRide && typeof chaingangSmoothnessScore === 'number' && Number.isFinite(chaingangSmoothnessScore);
  const chaingangMeta = isChaingangSummary
    ? getChaingangIntensityMeta(chaingangIntensity)
    : null;
  const roundedChaingangSmoothness = isChaingangSummary
    ? Math.max(0, Math.min(100, Math.round(chaingangSmoothnessScore!)))
    : null;
  const isPodium = !isGroupRide && playerRank <= 3;

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div
        data-testid={isGroupRide ? 'group-ride-complete-modal' : 'victory-modal'}
        className="pixel-box-navy max-w-xl w-full overflow-hidden text-center my-auto max-h-[92vh] flex flex-col text-slate-100"
      >
        <div className="racing-stripe-bar flex-shrink-0" />
        <div
          data-testid="victory-modal-scroll-body"
          className="p-5 pb-3 flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col"
        >
          {/* Ribbon */}
          <div
            className={`inline-block border-2 px-3 py-1 font-pixel text-[13px] mb-1 mx-auto shadow-xs font-bold ${
              isGroupRide
                ? 'bg-emerald-600 border-emerald-400 text-white'
                : 'bg-[#FFD700] border-[#FF8C00] text-[#121824]'
            }`}
          >
            {isChaingangSummary
              ? '🔄 CHAINGANG RIDE COMPLETE'
              : isGroupRide
              ? '🤝 TEAM GROUP RIDE COMPLETE'
              : isPodium
              ? '🏆 STAGE PODIUM CELEBRATION 🏆'
              : '🏁 OFFICIAL STAGE RESULTS 🏁'}
          </div>

          <h2 className="font-pixel text-[22px] sm:text-[26px] text-[#FFD700] mb-0.5">
            {isChaingangSummary
              ? 'CHAINGANG COMPLETE'
              : isGroupRide
              ? 'TRAINING RIDE FINISHED'
              : playerRank === 1
              ? '🥇 STAGE VICTORY!'
              : `FINISHED ${formatOrdinalRank(playerRank).toUpperCase()} PLACE`}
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
          {(careerTrainingDebrief || careerRaceDebrief) && (
            <CareerDebriefCard
              training={careerTrainingDebrief}
              race={careerRaceDebrief}
              onReturnToCareerHub={onReturnToCareerHub}
            />
          )}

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
              {(seasonResultLog.newlyFatiguedRiderIds.length > 0 ||
                seasonResultLog.clearedFatigueRiderIds.length > 0) && (
                <div className="text-[11px] text-amber-300">
                  ⚡ Physiology Strain Settled: {seasonResultLog.newlyFatiguedRiderIds.length} rider
                  {seasonResultLog.newlyFatiguedRiderIds.length === 1 ? '' : 's'} carrying fatigue (0–100 scale)
                  {seasonResultLog.clearedFatigueRiderIds.length > 0
                    ? ` · ${seasonResultLog.clearedFatigueRiderIds.length} fully recovered (0 fatigue)`
                    : ''}
                </div>
              )}
            </div>
          )}

          {/* Chaingang Final Smoothness Score Card */}
          {isChaingangSummary && roundedChaingangSmoothness !== null && chaingangMeta && (
            <div
              data-testid="victory-chaingang-smoothness"
              className="p-2.5 bg-[#0F1E2E] border-2 border-[#00E5FF]/60 font-mono text-xs flex items-center justify-between gap-3 mb-3 flex-shrink-0 tabular-nums"
            >
              <div className="text-left">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                  Chaingang Smoothness
                </div>
                <div className="text-slate-200 font-bold">
                  {chaingangMeta.label} · {chaingangMeta.detailText}
                </div>
              </div>
              <div className="text-right shrink-0">
                <span
                  className={`font-pixel text-[20px] font-bold ${
                    roundedChaingangSmoothness >= 85
                      ? 'text-emerald-300'
                      : roundedChaingangSmoothness >= 65
                      ? 'text-[#FFD700]'
                      : 'text-amber-300'
                  }`}
                >
                  {roundedChaingangSmoothness}%
                </span>
              </div>
            </div>
          )}

          {/* Non-Competitive Teammates Roster OR Full Stage Classification Results */}
          {isGroupRide ? (
            <div className="text-left border-2 border-emerald-500/70 bg-[#0F2420] mb-3 overflow-hidden">
              <div className="bg-emerald-950 text-emerald-200 font-pixel text-[11px] px-2.5 py-1 flex items-center justify-between border-b border-emerald-500/50">
                <span>
                  {isChaingangSummary
                    ? 'TRAINING SQUAD · 2-LANE CHAINGANG'
                    : 'TRAINING SQUAD · 30S PACELINE'}
                </span>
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
            <div className="text-left flex-shrink-0 min-h-[200px] max-h-[340px] flex flex-col border-2 border-[#2C3B59] bg-[#121824] mb-3 overflow-hidden">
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

          {isStravaUploaded && (
            <div
              data-testid="victory-strava-uploaded-banner"
              className="font-mono text-xs text-emerald-200 bg-emerald-950/80 border border-emerald-500/70 px-2.5 py-1 mb-2 flex items-center justify-between gap-2 flex-shrink-0"
            >
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Uploaded to Strava ✓</span>
              </span>
              {activeFitBackup?.stravaActivityUrl && (
                <a
                  href={activeFitBackup.stravaActivityUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 underline font-bold whitespace-nowrap"
                >
                  View Activity <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {isStravaProcessingTimeout && (
            <div
              data-testid="victory-strava-timeout-banner"
              className="font-mono text-xs text-amber-200 bg-amber-950/80 border border-amber-500/70 px-2.5 py-1 mb-2 flex items-center justify-between gap-2 flex-shrink-0"
            >
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>Still processing on Strava</span>
              </span>
              {activeFitBackup?.stravaActivityUrl && (
                <a
                  href={activeFitBackup.stravaActivityUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 underline font-bold whitespace-nowrap"
                >
                  Open Strava <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {((isStravaError && activeFitBackup?.stravaLastError) || stravaError) && (
            <div
              data-testid="victory-strava-error-banner"
              className="font-mono text-xs text-rose-200 bg-rose-950/80 border border-rose-500/70 px-2.5 py-1 mb-2 flex items-center gap-1.5 text-left flex-shrink-0"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span className="truncate">{activeFitBackup?.stravaLastError || stravaError}</span>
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

        </div>

          {/* Pinned Modal Action Footer */}
          <div className="px-5 py-3 bg-[#0E1525] border-t border-[#2C3B59] flex flex-wrap items-center gap-2 flex-shrink-0">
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
            {(fitSummary?.sampleCount ?? 0) > 0 &&
              stravaStatus?.available &&
              (stravaStatus.connected || stravaStatus.configured) &&
              (onUploadActiveFitToStrava || onConnectStrava) && (
                stravaStatus.connected ? (
                  <button
                    type="button"
                    data-testid="victory-upload-strava-btn"
                    disabled={isUploadingFitToStrava}
                    onClick={() => {
                      soundManager.playClick();
                      onUploadActiveFitToStrava?.();
                    }}
                    className={`pixel-btn flex-1 font-pixel text-[12px] py-2 px-3 uppercase cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                      isStravaUploaded
                        ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                        : isStravaError
                        ? 'bg-rose-700 hover:bg-rose-600 text-white'
                        : 'bg-[#FC4C02] hover:bg-[#E04402] text-white'
                    }`}
                  >
                    {isUploadingFitToStrava ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : isStravaUploaded ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : isStravaError ? (
                      <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>
                      {isUploadingFitToStrava
                        ? stravaUploadPhase === 'processing'
                          ? 'PROCESSING...'
                          : 'UPLOADING...'
                        : isStravaUploaded
                        ? 'STRAVA ✓'
                        : isStravaError
                        ? 'RETRY STRAVA'
                        : 'STRAVA'}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="victory-connect-strava-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onConnectStrava?.();
                    }}
                    className="pixel-btn flex-1 bg-[#1A2234] hover:bg-[#243049] text-[#FF8A5C] border border-[#FC4C02]/60 font-pixel text-[12px] py-2 px-3 uppercase cursor-pointer whitespace-nowrap inline-flex items-center justify-center gap-1.5"
                  >
                    <Link2 className="w-3.5 h-3.5 shrink-0" />
                    <span>CONNECT STRAVA</span>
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
  );
};
