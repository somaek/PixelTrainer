/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Camera,
  Flag,
  RotateCcw,
  ArrowRight,
  Square,
  Minus,
  Plus,
  Bus,
} from 'lucide-react';
import {
  canContinueForwardOnCourse,
  formatCooldownTimer,
  TEAM_BUS_CAMERA_PRESET_LABELS,
  TEAM_BUS_ERG_PRESET_PCTS,
  type CooldownMode,
  type CooldownSessionState,
} from '../game/cooldownMode.ts';
import type { TrainingControlMode } from '../career/botErgController.ts';
import { formatOrdinalRank } from '../game/trainerRaceHistory.ts';
import { soundManager } from '../game/audio.ts';

interface PostFinishCooldownModalProps {
  cooldown: CooldownSessionState;
  defaultTeamBusErgWatts: number;
  onStartTeamBusErg: () => void;
  onStartReverseCourse: () => void;
  onStartContinueForward: () => void;
  onFinishNow: () => void;
}

function formatFinishClock(secs: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(secs) ? secs : 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const rem = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

export const PostFinishCooldownModal: React.FC<PostFinishCooldownModalProps> = ({
  cooldown,
  defaultTeamBusErgWatts,
  onStartTeamBusErg,
  onStartReverseCourse,
  onStartContinueForward,
  onFinishNow,
}) => {
  const summary = cooldown.finishSummary;
  if (!summary) return null;

  const isRace = summary.origin === 'race';
  const showContinueForward =
    !isRace && canContinueForwardOnCourse(summary.remainingCourseMeters);
  const remainingKmText = (Math.max(0, summary.remainingCourseMeters) / 1000).toFixed(1);

  return (
    <div
      data-testid="post-finish-cooldown-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/80 flex items-center justify-center p-3 sm:p-4"
    >
      <div className="pixel-box-navy max-w-lg w-full text-left shadow-2xl overflow-hidden">
        <div className="racing-stripe-bar" />
        <div className="p-5 space-y-4">
          {/* Header summary */}
          <div className="text-center border-b border-white/10 pb-3">
            <div className="inline-block bg-[#FFD700] text-[#121824] font-pixel text-[11px] font-bold px-2.5 py-0.5 mb-1.5 border border-[#FF8C00]">
              {isRace
                ? 'RACE LINE CROSSED'
                : summary.workoutTitle
                ? 'WORKOUT COMPLETE'
                : 'TRAINING RIDE COMPLETE'}
            </div>
            <h2 className="font-pixel text-[19px] sm:text-[21px] text-white leading-snug">
              {isRace && typeof summary.finishRank === 'number'
                ? `FINISHED ${formatOrdinalRank(summary.finishRank).toUpperCase()}${
                    summary.totalRiders ? ` / ${summary.totalRiders}` : ''
                  }`
                : summary.workoutTitle || 'RIDE COMPLETE'}
            </h2>
            <p className="font-mono text-xs text-slate-300 mt-1 tabular-nums">
              {summary.routeName} · {formatFinishClock(summary.finishTimeSec)}
              {isRace && summary.deltaText && summary.deltaText !== 'Winner'
                ? ` (${summary.deltaText})`
                : ''}
            </p>
          </div>

          <div className="font-mono text-xs text-slate-300 text-center">
            Choose a cooldown option to keep spinning, or finish immediately to view your results.
          </div>

          {/* Choice cards */}
          <div className="space-y-2.5">
            {isRace ? (
              <>
                <button
                  type="button"
                  data-testid="cooldown-choice-team-bus"
                  onClick={() => {
                    soundManager.playClick();
                    onStartTeamBusErg();
                  }}
                  className="w-full text-left p-3 bg-[#182236] hover:bg-[#22304B] border-2 border-[#FFD700]/80 hover:border-[#FFD700] transition-colors cursor-pointer flex items-start gap-3"
                >
                  <div className="w-9 h-9 bg-[#FFD700]/15 border border-[#FFD700]/60 flex items-center justify-center shrink-0 text-[#FFD700]">
                    <Bus className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-pixel text-[12.5px] text-[#FFD700]">
                        TEAM BUS ERG COOLDOWN
                      </span>
                      <span className="font-mono text-[11px] font-bold text-[#00E5FF] bg-[#0B1220] px-1.5 py-0.5 border border-[#00E5FF]/40 tabular-nums shrink-0">
                        {defaultTeamBusErgWatts}W · 45% CP
                      </span>
                    </div>
                    <p className="font-mono text-[11.5px] text-slate-300 mt-0.5">
                      Spin on a stationary trainer under your team bus awning with adjustable ERG watts.
                    </p>
                  </div>
                </button>

                <button
                  type="button"
                  data-testid="cooldown-choice-reverse"
                  onClick={() => {
                    soundManager.playClick();
                    onStartReverseCourse();
                  }}
                  className="w-full text-left p-3 bg-[#182236] hover:bg-[#22304B] border-2 border-[#00E5FF]/60 hover:border-[#00E5FF] transition-colors cursor-pointer flex items-start gap-3"
                >
                  <div className="w-9 h-9 bg-[#00E5FF]/15 border border-[#00E5FF]/50 flex items-center justify-center shrink-0 text-[#00E5FF]">
                    <RotateCcw className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-pixel text-[12.5px] text-[#00E5FF]">
                      FREE RIDE COURSE BACKWARDS
                    </div>
                    <p className="font-mono text-[11.5px] text-slate-300 mt-0.5">
                      Turn around at the finish line and spin solo back along the course toward KM 0.
                    </p>
                  </div>
                </button>
              </>
            ) : (
              <>
                {showContinueForward && (
                  <button
                    type="button"
                    data-testid="cooldown-choice-continue-forward"
                    onClick={() => {
                      soundManager.playClick();
                      onStartContinueForward();
                    }}
                    className="w-full text-left p-3 bg-[#182236] hover:bg-[#22304B] border-2 border-emerald-400/80 hover:border-emerald-300 transition-colors cursor-pointer flex items-start gap-3"
                  >
                    <div className="w-9 h-9 bg-emerald-500/15 border border-emerald-400/60 flex items-center justify-center shrink-0 text-emerald-300">
                      <ArrowRight className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-pixel text-[12.5px] text-emerald-300">
                          CONTINUE FREE RIDE FORWARD
                        </span>
                        <span className="font-mono text-[11px] font-bold text-slate-200 bg-[#0B1220] px-1.5 py-0.5 border border-white/15 tabular-nums shrink-0">
                          {remainingKmText} km left
                        </span>
                      </div>
                      <p className="font-mono text-[11.5px] text-slate-300 mt-0.5">
                        Starts in Terrain mode with live switching between Terrain, ERG, and Bot-ERG.
                      </p>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="cooldown-choice-reverse"
                  onClick={() => {
                    soundManager.playClick();
                    onStartReverseCourse();
                  }}
                  className="w-full text-left p-3 bg-[#182236] hover:bg-[#22304B] border-2 border-[#00E5FF]/70 hover:border-[#00E5FF] transition-colors cursor-pointer flex items-start gap-3"
                >
                  <div className="w-9 h-9 bg-[#00E5FF]/15 border border-[#00E5FF]/50 flex items-center justify-center shrink-0 text-[#00E5FF]">
                    <RotateCcw className="w-5 h-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-pixel text-[12.5px] text-[#00E5FF]">
                      FREE RIDE COURSE BACKWARDS
                    </div>
                    <p className="font-mono text-[11.5px] text-slate-300 mt-0.5">
                      Turn around and ride back toward KM 0. Starts in Terrain mode (ERG &amp; Bot-ERG available).
                    </p>
                  </div>
                </button>
              </>
            )}
          </div>

          {/* Immediate Finish & Results CTA */}
          <div className="pt-1 border-t border-white/10 space-y-2">
            <button
              type="button"
              data-testid="cooldown-choice-finish-now"
              onClick={() => {
                soundManager.playClick();
                onFinishNow();
              }}
              className="pixel-btn w-full bg-[#243049] hover:bg-[#324264] text-white border-[#475D87] font-pixel text-[12px] py-2.5 cursor-pointer flex items-center justify-center gap-2"
            >
              <Flag className="w-4 h-4 text-[#FFD700]" />
              <span>{isRace ? 'FINISH & VIEW RESULTS' : 'FINISH & SAVE RIDE'}</span>
            </button>
            <p className="font-mono text-[10.5px] text-slate-400 text-center">
              Cooldown appends to the same FIT file with an automatic Lap split.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

interface CooldownTopEndRideBarProps {
  mode: CooldownMode;
  elapsedSec: number;
  onEndRide: () => void;
}

export const CooldownTopEndRideBar: React.FC<CooldownTopEndRideBarProps> = ({
  mode,
  elapsedSec,
  onEndRide,
}) => {
  const modeLabel =
    mode === 'team-bus-erg'
      ? 'TEAM BUS COOLDOWN'
      : mode === 'reverse-course'
      ? 'REVERSE COOLDOWN'
      : 'FREE RIDE COOLDOWN';

  return (
    <div
      data-testid="cooldown-top-end-ride-bar"
      className="mt-1.5 inline-flex items-center gap-2.5 bg-[#0B1220]/95 border border-[#3A4D73] px-3 py-1 shadow-lg pointer-events-auto"
    >
      <span className="font-pixel text-[10px] tracking-wider text-[#00E5FF] whitespace-nowrap">
        {modeLabel}
      </span>
      <span className="font-mono text-xs font-bold text-slate-200 tabular-nums">
        {formatCooldownTimer(elapsedSec)}
      </span>
      <button
        type="button"
        data-testid="cooldown-end-ride-btn"
        onClick={() => {
          soundManager.playClick();
          onEndRide();
        }}
        className="inline-flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white border border-rose-300/70 px-2.5 py-0.5 font-pixel text-[10.5px] font-bold tracking-wide cursor-pointer transition-colors"
      >
        <Square className="w-3 h-3 fill-current" />
        <span>END RIDE</span>
      </button>
    </div>
  );
};

interface CooldownBottomDockProps {
  cooldown: CooldownSessionState;
  trainingControlMode: TrainingControlMode;
  activeTargetWatts: number;
  onAdjustErgWatts: (deltaWatts: number) => void;
  onSetErgPctCp: (pct: number) => void;
  onCycleTeamBusCamera: () => void;
  onSelectTrainingControlMode: (mode: TrainingControlMode) => void;
}

export const CooldownBottomDock: React.FC<CooldownBottomDockProps> = ({
  cooldown,
  trainingControlMode,
  activeTargetWatts,
  onAdjustErgWatts,
  onSetErgPctCp,
  onCycleTeamBusCamera,
  onSelectTrainingControlMode,
}) => {
  if (cooldown.phase !== 'active' || !cooldown.mode) return null;

  if (cooldown.mode === 'team-bus-erg') {
    const pctCp = Math.round(
      (cooldown.ergTargetWatts / Math.max(80, cooldown.referenceCpWatts)) * 100
    );
    return (
      <div
        data-testid="cooldown-team-bus-dock"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-30 pointer-events-auto max-w-[96vw]"
      >
        <div className="bg-[#0B1220]/95 border-2 border-[#FFD700]/70 px-3 py-2 shadow-2xl flex flex-wrap items-center justify-center gap-2 sm:gap-3">
          {/* ERG Target readout & step buttons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onAdjustErgWatts(-10);
              }}
              className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-2 py-1 font-mono text-xs font-bold cursor-pointer"
              title="Decrease ERG target by 10W"
            >
              -10W
            </button>
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onAdjustErgWatts(-5);
              }}
              className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-2 py-1 font-mono text-xs font-bold cursor-pointer inline-flex items-center gap-0.5"
              title="Decrease ERG target by 5W ( , )"
            >
              <Minus className="w-3 h-3" />5
            </button>

            <div className="px-2.5 py-0.5 bg-[#121824] border border-[#FFD700]/60 text-center min-w-[96px] tabular-nums">
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-slate-400 leading-none">
                ERG TARGET
              </div>
              <div className="font-mono text-sm font-black text-[#FFD700] leading-tight">
                {cooldown.ergTargetWatts}W{' '}
                <span className="text-[11px] font-semibold text-[#00E5FF]">({pctCp}%)</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onAdjustErgWatts(5);
              }}
              className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-2 py-1 font-mono text-xs font-bold cursor-pointer inline-flex items-center gap-0.5"
              title="Increase ERG target by 5W ( . )"
            >
              <Plus className="w-3 h-3" />5
            </button>
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onAdjustErgWatts(10);
              }}
              className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-2 py-1 font-mono text-xs font-bold cursor-pointer"
              title="Increase ERG target by 10W"
            >
              +10W
            </button>
          </div>

          {/* Quick % CP Presets */}
          <div className="flex items-center gap-1 border-l border-white/15 pl-2">
            {TEAM_BUS_ERG_PRESET_PCTS.map((pct) => {
              const isSelected = Math.abs(pctCp - pct) <= 1;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onSetErgPctCp(pct);
                  }}
                  className={`px-2 py-1 font-mono text-[11px] font-bold border cursor-pointer tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-[#FFD700] text-[#121824] border-[#FFE44D]'
                      : 'bg-[#152035] hover:bg-[#223250] text-slate-200 border-[#2C3B59]'
                  }`}
                >
                  {pct}%
                </button>
              );
            })}
          </div>

          {/* Camera Preset Cycle */}
          <button
            type="button"
            data-testid="cooldown-team-bus-cam-btn"
            onClick={() => {
              soundManager.playClick();
              onCycleTeamBusCamera();
            }}
            className="inline-flex items-center gap-1.5 bg-[#1A263D] hover:bg-[#263859] text-slate-100 border border-[#3A4D73] px-2.5 py-1 font-mono text-xs font-bold cursor-pointer"
            title="Switch Team Bus camera angle"
          >
            <Camera className="w-3.5 h-3.5 text-[#00E5FF]" />
            <span>{TEAM_BUS_CAMERA_PRESET_LABELS[cooldown.cameraPreset]}</span>
          </button>
        </div>
      </div>
    );
  }

  // Training Cooldown (Continue Forward or Reverse Course): 3-mode switcher (Terrain / ERG / Bot-ERG)
  if (cooldown.origin === 'training') {
    const showWattsControls =
      trainingControlMode === 'erg' || trainingControlMode === 'bot_erg';
    const modes: Array<{ id: TrainingControlMode; label: string }> = [
      { id: 'terrain', label: 'TERRAIN' },
      { id: 'erg', label: 'ERG' },
      { id: 'bot_erg', label: 'BOT-ERG' },
    ];

    return (
      <div
        data-testid="cooldown-training-mode-dock"
        className="fixed bottom-16 left-1/2 -translate-x-1/2 z-30 pointer-events-auto max-w-[96vw]"
      >
        <div className="bg-[#0B1220]/95 border border-[#3A4D73] px-2.5 py-1.5 shadow-xl flex flex-wrap items-center justify-center gap-2">
          <div className="flex items-center gap-1">
            {modes.map((m) => {
              const active = trainingControlMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`cooldown-mode-btn-${m.id}`}
                  onClick={() => {
                    soundManager.playClick();
                    onSelectTrainingControlMode(m.id);
                  }}
                  className={`px-2.5 py-1 font-pixel text-[10px] border cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#00E5FF] text-[#0B1220] border-[#7DF2FF] font-bold'
                      : 'bg-[#162136] hover:bg-[#223250] text-slate-200 border-[#2C3B59]'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          {showWattsControls && (
            <div className="flex items-center gap-1 border-l border-white/15 pl-2">
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onAdjustErgWatts(-10);
                }}
                className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-1.5 py-1 font-mono text-[11px] font-bold cursor-pointer"
              >
                -10
              </button>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onAdjustErgWatts(-5);
                }}
                title="Decrease target by 5W ( , )"
                className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-1.5 py-1 font-mono text-[11px] font-bold cursor-pointer"
              >
                -5
              </button>
              <span className="px-2 py-0.5 bg-[#121824] border border-[#FFD700]/60 font-mono text-xs font-black text-[#FFD700] tabular-nums min-w-[60px] text-center">
                {activeTargetWatts}W
              </span>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onAdjustErgWatts(5);
                }}
                title="Increase target by 5W ( . )"
                className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-1.5 py-1 font-mono text-[11px] font-bold cursor-pointer"
              >
                +5
              </button>
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onAdjustErgWatts(10);
                }}
                className="bg-[#1C2840] hover:bg-[#293A5C] text-slate-100 border border-[#3A4D73] px-1.5 py-1 font-mono text-[11px] font-bold cursor-pointer"
              >
                +10
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return null;
};
