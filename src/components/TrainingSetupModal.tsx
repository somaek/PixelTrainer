/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Activity, ArrowLeft } from 'lucide-react';
import { soundManager } from '../game/audio.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import {
  STRUCTURED_WORKOUT_OPTIONS,
  TRAINING_DURATION_OPTIONS,
  type BuiltInWorkoutType,
  type StandaloneTrainingConfig,
} from '../career/trainingOptions.ts';
import { CareerIntervalsWorkoutsPanel } from './CareerIntervalsWorkoutsPanel.tsx';

interface TrainingSetupModalProps {
  isOpen: boolean;
  initialConfig: StandaloneTrainingConfig;
  intervalsStatus?: IntervalsStatus;
  onConnectIntervals?: () => Promise<boolean>;
  referenceCpWatts: number;
  onBack: () => void;
  onSelectTraining: (config: StandaloneTrainingConfig) => void;
}

export const TrainingSetupModal: React.FC<TrainingSetupModalProps> = ({
  isOpen,
  initialConfig,
  intervalsStatus,
  onConnectIntervals,
  referenceCpWatts,
  onBack,
  onSelectTraining,
}) => {
  const [durationMinutes, setDurationMinutes] = useState<number>(initialConfig.durationMinutes);
  const [botErgEnabled, setBotErgEnabled] = useState<boolean>(initialConfig.botErgEnabled);
  const [workoutType, setWorkoutType] = useState<BuiltInWorkoutType>(() => {
    if (
      initialConfig.trainingType === 'intervals_threshold' ||
      initialConfig.trainingType === 'intervals_vo2' ||
      initialConfig.trainingType === 'intervals_sprint'
    ) {
      return initialConfig.trainingType;
    }
    return 'intervals_threshold';
  });

  useEffect(() => {
    if (!isOpen) return;
    setDurationMinutes(initialConfig.durationMinutes);
    setBotErgEnabled(initialConfig.botErgEnabled);
    if (
      initialConfig.trainingType === 'intervals_threshold' ||
      initialConfig.trainingType === 'intervals_vo2' ||
      initialConfig.trainingType === 'intervals_sprint'
    ) {
      setWorkoutType(initialConfig.trainingType);
    }
  }, [isOpen, initialConfig]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        soundManager.playClick();
        onBack();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onBack]);

  if (!isOpen) return null;

  return (
    <div
      data-testid="training-setup-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Training Ride Options"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-5"
    >
      <div className="w-full max-w-4xl max-h-[92vh] bg-[#121824] border-2 border-[#00E5FF] shadow-[6px_6px_0px_#070B14] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="shrink-0 px-4 py-3 bg-[#0D1320] border-b-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-pixel text-[10px] text-[#00E5FF] tracking-wider">
              ★ TRAINING RIDE · STEP 1 OF 3: CHOOSE WORKOUT ★
            </div>
            <h2 className="font-pixel text-sm sm:text-base text-white mt-1 flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#00E5FF] shrink-0" aria-hidden="true" />
              <span>STANDALONE TRAINING SESSION</span>
            </h2>
          </div>
          <div className="text-[11px] font-mono text-slate-300 tabular-nums">
            Target Reference: <b className="text-[#FFD700]">{Math.round(referenceCpWatts)} W CP</b>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 min-h-0 overflow-y-auto cp-scrollbar p-4 space-y-3.5">
          {/* Duration Bar */}
          <div className="p-3 bg-[#1A2234] border-2 border-[#00E5FF]/60 flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
            <div>
              <div className="font-pixel text-[10px] text-[#00E5FF]">SESSION DURATION</div>
              <div className="text-slate-300 mt-0.5">
                Pick a session length and mode, then choose your course and team riders.
              </div>
            </div>
            <div className="flex items-center gap-1" role="group" aria-label="Session duration">
              {TRAINING_DURATION_OPTIONS.map((min) => (
                <button
                  key={min}
                  type="button"
                  data-testid={`training-duration-${min}`}
                  onClick={() => {
                    soundManager.playClick();
                    setDurationMinutes(min);
                  }}
                  className={`px-2.5 py-1.5 border text-[11px] font-bold tabular-nums cursor-pointer transition-colors ${
                    durationMinutes === min
                      ? 'bg-[#00E5FF] border-[#7DF9FF] text-[#121824]'
                      : 'bg-[#121824] border-[#2C3B59] text-slate-300 hover:border-[#00E5FF]/60'
                  }`}
                >
                  {min}m
                </button>
              ))}
            </div>
          </div>

          {/* 4-Option Grid matching Career Mode */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono">
            {/* 1. Z2 Base */}
            <div className="p-4 bg-[#1A2234] border-2 border-emerald-400/70 flex flex-col justify-between gap-3">
              <div>
                <div className="font-pixel text-xs text-emerald-300 mb-1">
                  TEAM Z2 BASE / COFFEE RIDE
                </div>
                <p className="text-xs text-slate-300">
                  Steady 55–75% CP endurance ride with live zone discipline tracking and pack pacing.
                </p>
                <label
                  className="mt-2.5 flex items-start gap-2 p-2 bg-[#121824] border border-emerald-400/40 cursor-pointer"
                  title="Free-flowing race pack — no locked lanes; bots modulate speed to your 5s power to keep you in Z2"
                >
                  <input
                    type="checkbox"
                    data-testid="standalone-z2-bot-erg-toggle"
                    checked={botErgEnabled}
                    onChange={(e) => {
                      soundManager.playClick();
                      setBotErgEnabled(e.target.checked);
                    }}
                    className="mt-0.5 accent-emerald-400"
                  />
                  <span className="text-[11px] leading-tight">
                    <span className="font-bold text-emerald-200 block">Bot ERG Pacing</span>
                    <span className="text-slate-400 text-[10px]">
                      Free-flowing race pack — no locked lanes; bots modulate speed to your 5s power to keep you in Z2.
                    </span>
                  </span>
                </label>
              </div>
              <button
                type="button"
                data-testid="standalone-select-z2-btn"
                onClick={() => {
                  soundManager.playClick();
                  onSelectTraining({
                    trainingType: 'z2_group',
                    durationMinutes,
                    botErgEnabled,
                  });
                }}
                className="w-full py-2 bg-emerald-400 hover:bg-emerald-300 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
              >
                CHOOSE Z2 RIDE ({durationMinutes}m) →
              </button>
            </div>

            {/* 2. Chaingang */}
            <div className="p-4 bg-[#1A2234] border-2 border-[#00E5FF]/70 flex flex-col justify-between gap-3">
              <div>
                <div className="font-pixel text-xs text-[#00E5FF] mb-1">TEAM CHAINGANG</div>
                <p className="text-xs text-slate-300">
                  High-tempo rotating paceline with Through-and-Off rotation tracking and adjustable team effort.
                </p>
              </div>
              <button
                type="button"
                data-testid="standalone-select-chaingang-btn"
                onClick={() => {
                  soundManager.playClick();
                  onSelectTraining({
                    trainingType: 'chaingang',
                    durationMinutes,
                    botErgEnabled: false,
                  });
                }}
                className="w-full py-2 bg-[#00E5FF] hover:bg-[#33ecff] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
              >
                CHOOSE CHAINGANG ({durationMinutes}m) →
              </button>
            </div>

            {/* 3. Structured Workout */}
            <div className="p-4 bg-[#1A2234] border-2 border-orange-400/70 flex flex-col justify-between gap-3">
              <div>
                <div className="font-pixel text-xs text-orange-300 mb-1.5">
                  STRUCTURED WORKOUT
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {STRUCTURED_WORKOUT_OPTIONS.map((w) => (
                    <button
                      key={w.id}
                      type="button"
                      data-testid={`standalone-workout-type-${w.id}`}
                      onClick={() => {
                        soundManager.playClick();
                        setWorkoutType(w.id);
                      }}
                      className={`px-2 py-1 border text-[10px] font-bold cursor-pointer ${
                        workoutType === w.id
                          ? 'bg-orange-400 text-[#121824] border-orange-200'
                          : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-orange-400/60'
                      }`}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-slate-300">
                  Focused interval target matched to your selected energy system with live zone discipline HUD.
                </p>
                <div className="mt-2 px-2 py-1 bg-[#121824] border border-[#00E5FF]/40 text-[10px] text-[#7DF9FF]">
                  <b>Team Companion Escort:</b> teammates match your ERG/workout pace without forcing paceline pulls.
                </div>
              </div>
              <button
                type="button"
                data-testid="standalone-select-workout-btn"
                onClick={() => {
                  soundManager.playClick();
                  onSelectTraining({
                    trainingType: workoutType,
                    durationMinutes,
                    botErgEnabled: false,
                  });
                }}
                className="w-full py-2 bg-orange-400 hover:bg-orange-300 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
              >
                CHOOSE WORKOUT ({durationMinutes}m) →
              </button>
            </div>

            {/* 4. Course Recon Preview */}
            <div className="p-4 bg-[#1A2234] border-2 border-[#FFD700]/75 flex flex-col justify-between gap-3">
              <div>
                <div className="font-pixel text-xs text-[#FFD700] mb-1">
                  COURSE RECON RIDE
                </div>
                <p className="text-xs text-slate-300">
                  Free course preview on any route you pick next. Hold steady{' '}
                  <b className="text-[#FFD700]">60–80% CP</b> tempo with paceline discipline tracking
                  (no career buff awarded).
                </p>
              </div>
              <button
                type="button"
                data-testid="standalone-select-recon-btn"
                onClick={() => {
                  soundManager.playClick();
                  onSelectTraining({
                    trainingType: 'recon',
                    durationMinutes,
                    botErgEnabled: false,
                  });
                }}
                className="w-full py-2 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-pixel text-[10px] font-bold cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
              >
                CHOOSE RECON ({durationMinutes}m) →
              </button>
            </div>
          </div>

          {/* Shared Intervals.icu & local workout importer */}
          <CareerIntervalsWorkoutsPanel
            standalone={true}
            intervalsStatus={intervalsStatus}
            onConnectIntervals={onConnectIntervals}
            referenceCpWatts={referenceCpWatts}
            nextEventName="Selected Course"
            squadLeaderName="Team Leader"
            disabled={false}
            onLaunchStructuredWorkout={({ workout }) => {
              onSelectTraining({
                trainingType: workout.classifiedType,
                durationMinutes: Math.max(5, Math.round(workout.totalDurationSec / 60)),
                botErgEnabled: false,
                structuredWorkout: workout,
              });
            }}
          />
        </div>

        {/* Footer */}
        <div className="shrink-0 px-4 py-2.5 bg-[#0D1320] border-t-2 border-[#2C3B59] flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="training-setup-back-btn"
            onClick={() => {
              soundManager.playClick();
              onBack();
            }}
            className="px-3.5 py-2 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-slate-200 font-pixel text-[10px] flex items-center gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>TITLE MENU</span>
          </button>
          <span className="text-[11px] font-mono text-slate-400">
            Standalone rides run live HUD &amp; pacing without affecting Career saves.
          </span>
        </div>
      </div>
    </div>
  );
};
