/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Check, Flag, LogOut } from 'lucide-react';
import {
  MIN_BANKABLE_TRAINING_MINUTES,
  type TrainingSessionType,
} from '../career/careerProgression.ts';
import type { TrainingHudSnapshot } from '../career/trainingDisciplineTracker.ts';
import type {
  ParsedStructuredWorkout,
  StructuredWorkoutSample,
} from '../career/intervalsWorkoutParser.ts';

interface CareerTrainingHudProps {
  snapshot: TrainingHudSnapshot | null;
  sessionType: TrainingSessionType;
  targetWattsMin: number;
  targetWattsMax: number;
  targetDurationMin: number;
  workout?: ParsedStructuredWorkout | null;
  workoutSample?: StructuredWorkoutSample | null;
  referenceCpWatts?: number;
  trainerConnected?: boolean;
  supportsFtmsControl?: boolean;
  ergModeEnabled?: boolean;
  intensityBiasPct?: number;
  onToggleErgMode?: () => void;
  onAdjustIntensityBias?: (deltaPct: number) => void;
  onFinishTrainingEarly?: () => void;
  onExitTrainingWithoutSaving?: () => void;
}

const SESSION_LABELS: Record<TrainingSessionType, string> = {
  z2_group: 'TEAM Z2 BASE',
  chaingang: 'TEAM CHAINGANG',
  intervals_threshold: 'THRESHOLD WORKOUT',
  intervals_vo2: 'VO2 WORKOUT',
  intervals_sprint: 'SPRINT WORKOUT',
  recon: 'COURSE RECON',
};

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getZoneFill(pctCp: number): string {
  if (pctCp <= 0.56) return '#64748b';
  if (pctCp <= 0.76) return '#34d399';
  if (pctCp <= 0.90) return '#38bdf8';
  if (pctCp <= 1.05) return '#facc15';
  if (pctCp <= 1.20) return '#fb923c';
  return '#fb7185';
}

export const CareerTrainingHud: React.FC<CareerTrainingHudProps> = ({
  snapshot,
  sessionType,
  targetWattsMin,
  targetWattsMax,
  targetDurationMin,
  workout,
  workoutSample,
  referenceCpWatts,
  trainerConnected = false,
  supportsFtmsControl = false,
  ergModeEnabled = false,
  intensityBiasPct = 100,
  onToggleErgMode,
  onAdjustIntensityBias,
  onFinishTrainingEarly,
  onExitTrainingWithoutSaving,
}) => {
  const [confirmEarlyExit, setConfirmEarlyExit] = useState(false);

  const minBankSeconds = MIN_BANKABLE_TRAINING_MINUTES * 60;
  const elapsedActiveSec = snapshot ? snapshot.activeSeconds : 0;
  const remainingSec = Math.max(0, Math.ceil(minBankSeconds - elapsedActiveSec));
  const canBank = remainingSec === 0;

  useEffect(() => {
    if (canBank && confirmEarlyExit) {
      setConfirmEarlyExit(false);
    }
  }, [canBank, confirmEarlyExit]);

  if (!snapshot) return null;

  const pct = Math.round(snapshot.inZoneRatio * 100);
  const statusStyles: Record<TrainingHudSnapshot['status'], { label: string; cls: string }> = {
    warmup: {
      label: 'WARMUP',
      cls: 'bg-sky-500/20 border-sky-400 text-sky-200',
    },
    'in-zone': {
      label: 'IN-ZONE',
      cls: 'bg-emerald-500/20 border-emerald-400 text-emerald-200',
    },
    grace: {
      label: 'GRACE 5s',
      cls: 'bg-amber-500/20 border-amber-400 text-amber-200',
    },
    'too-easy': {
      label: 'TOO EASY',
      cls: 'bg-slate-600/30 border-slate-400 text-slate-200',
    },
    'too-hard': {
      label: snapshot.surgeWarningActive ? 'SURGE!' : 'TOO HARD',
      cls: snapshot.surgeWarningActive
        ? 'bg-red-600/35 border-red-400 text-red-100 animate-pulse'
        : 'bg-orange-500/25 border-orange-400 text-orange-100',
    },
  };

  const badge = statusStyles[snapshot.status];
  const hasWorkout = Boolean(workout && workoutSample && workout.steps.length > 0);
  const maxProfilePct =
    workout && workout.steps.length > 0
      ? Math.max(1.15, ...workout.steps.map((s) => Math.max(s.startPctCp, s.endPctCp)))
      : 1.2;
  const playheadX =
    workoutSample && workout && workout.totalDurationSec > 0
      ? Math.min(240, Math.max(0, workoutSample.progressRatio * 240))
      : 0;
  const nextStepWatts =
    workoutSample?.nextStep && referenceCpWatts
      ? Math.round(
          referenceCpWatts *
            ((workoutSample.nextStep.startPctCp + workoutSample.nextStep.endPctCp) / 2) *
            (intensityBiasPct / 100)
        )
      : null;

  return (
    <div
      data-testid="career-training-hud"
      className={`pointer-events-auto bg-[#0D1320]/90 backdrop-blur-xs border-2 px-3 py-2 shadow-[3px_3px_0px_#070B14] font-mono w-[300px] sm:w-[348px] ${
        snapshot.surgeWarningActive ? 'border-red-400 ring-1 ring-red-400/60' : 'border-[#00E5FF]/70'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="font-pixel text-[9px] text-[#00E5FF] tracking-wider truncate">
          {workout ? workout.name : SESSION_LABELS[sessionType]}
        </span>
        <span className={`px-1.5 py-0.5 border text-[10px] font-bold shrink-0 ${badge.cls}`}>
          {badge.label}
        </span>
      </div>

      {/* Structured Workout Timeline */}
      {hasWorkout && workout && workoutSample && (
        <div className="mb-2 space-y-1.5" data-testid="career-workout-timeline">
          <svg
            viewBox="0 0 240 42"
            className="w-full h-10 bg-[#0A0F1A] border border-[#2C3B59] block"
            preserveAspectRatio="none"
          >
            {workout.steps.map((step) => {
              const x1 = (step.startSec / Math.max(1, workout.totalDurationSec)) * 240;
              const x2 = Math.max(
                x1 + 0.8,
                (step.endSec / Math.max(1, workout.totalDurationSec)) * 240
              );
              const h1 = Math.max(3, (step.startPctCp / maxProfilePct) * 38);
              const h2 = Math.max(3, (step.endPctCp / maxProfilePct) * 38);
              const avgPct = (step.startPctCp + step.endPctCp) / 2;
              const isCurrent = workoutSample.activeStep?.index === step.index;
              return (
                <polygon
                  key={step.id}
                  points={`${x1},42 ${x1},${42 - h1} ${x2},${42 - h2} ${x2},42`}
                  fill={getZoneFill(avgPct)}
                  fillOpacity={isCurrent ? 1 : 0.45}
                />
              );
            })}
            <line x1={playheadX} y1={0} x2={playheadX} y2={42} stroke="#FFFFFF" strokeWidth={2} />
          </svg>

          <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums">
            <span className="text-white font-bold">
              {workoutSample.isComplete ? (
                <span className="text-emerald-300">COMPLETE</span>
              ) : (
                <>
                  <span className="text-[#FFD700] text-sm">{workoutSample.targetWatts} W</span>{' '}
                  <span className="text-slate-300">
                    ({formatCountdown(workoutSample.stepRemainingSec)} left)
                  </span>
                </>
              )}
            </span>
            <span className="text-[10px] text-slate-300 truncate">
              {workoutSample.nextStep && nextStepWatts !== null
                ? `Next: ${formatCountdown(workoutSample.nextStep.durationSec)} @ ${nextStepWatts} W`
                : 'Final block'}
            </span>
          </div>

          {workoutSample.activeStep?.text && (
            <div className="px-1.5 py-0.5 bg-[#1A2234] border border-[#2C3B59] text-[10px] text-[#00E5FF] leading-tight">
              {workoutSample.activeStep.text}
            </div>
          )}

          {trainerConnected && supportsFtmsControl && (
            <div className="flex items-center justify-between gap-1.5 pt-0.5">
              <button
                type="button"
                data-testid="career-workout-erg-toggle"
                onClick={() => onToggleErgMode?.()}
                className={`px-2 py-0.5 border text-[10px] font-bold cursor-pointer ${
                  ergModeEnabled
                    ? 'bg-[#00E5FF] text-[#121824] border-[#7DF9FF]'
                    : 'bg-[#1A2234] text-slate-200 border-[#2C3B59]'
                }`}
              >
                {ergModeEnabled ? 'ERG ON' : 'SIM / FREE'}
              </button>
              <div className="flex items-center gap-1 text-[10px] font-bold tabular-nums">
                <button
                  type="button"
                  data-testid="career-workout-bias-down"
                  onClick={() => onAdjustIntensityBias?.(-5)}
                  className="px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-slate-200 cursor-pointer"
                >
                  −5%
                </button>
                <span className="px-1.5 text-[#FFD700]">{intensityBiasPct}%</span>
                <button
                  type="button"
                  data-testid="career-workout-bias-up"
                  onClick={() => onAdjustIntensityBias?.(5)}
                  className="px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-slate-200 cursor-pointer"
                >
                  +5%
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] mb-1">
        <span className="text-slate-300">
          TARGET <b className="text-[#FFD700] tabular-nums">{targetWattsMin}–{targetWattsMax} W</b>
        </span>
        <span className="text-slate-300 tabular-nums">
          {snapshot.activeMinutes.toFixed(1)} / {targetDurationMin}m
        </span>
      </div>

      {/* Discipline Bar */}
      <div className="flex items-center gap-2 mb-2">
        <div className="flex-1 h-2 bg-[#1A2234] border border-[#2C3B59] overflow-hidden">
          <div
            className={`h-full transition-all duration-200 ${
              pct >= 85 ? 'bg-emerald-400' : pct >= 65 ? 'bg-[#FFD700]' : 'bg-red-400'
            }`}
            style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
          />
        </div>
        <span className="text-[11px] font-bold text-white tabular-nums w-9 text-right">
          {pct}%
        </span>
      </div>

      {/* 3 Paceline Micro-Objectives */}
      <div className="flex flex-wrap gap-1">
        {snapshot.goals.map((g) => (
          <div
            key={g.id}
            className={`px-1.5 py-0.5 border text-[9px] font-bold flex items-center gap-1 ${
              g.completed
                ? 'bg-emerald-500/20 border-emerald-400/80 text-emerald-200'
                : 'bg-[#1A2234] border-[#2C3B59] text-slate-300'
            }`}
          >
            {g.completed && <Check className="w-2.5 h-2.5 shrink-0" />}
            <span>{g.label}</span>
            {!g.completed && (
              <span className="text-slate-400 tabular-nums">
                {Math.round(g.progress * 100)}%
              </span>
            )}
          </div>
        ))}
      </div>

      {hasWorkout && workoutSample?.isComplete && (
        <div
          data-testid="career-workout-complete-banner"
          className="mt-2 px-2 py-1 bg-emerald-500/20 border border-emerald-400 text-emerald-200 text-[10px] font-bold text-center"
        >
          Workout complete! Keep spinning to cool down or click below to bank XP.
        </div>
      )}

      {(onFinishTrainingEarly || onExitTrainingWithoutSaving) && (
        canBank ? (
          <button
            type="button"
            data-testid="career-training-bank-btn"
            onClick={() => {
              setConfirmEarlyExit(false);
              onFinishTrainingEarly?.();
            }}
            className="mt-2 w-full py-1.5 bg-gradient-to-b from-[#FFD700] to-[#F59E0B] hover:from-[#FFE44D] hover:to-[#FBBF24] border border-[#FFF3A0] text-[10px] font-bold text-[#121824] flex items-center justify-center gap-1 cursor-pointer shadow-sm"
          >
            <Flag className="w-3 h-3" />
            {hasWorkout && workoutSample?.isComplete
              ? 'FINISH & BANK XP'
              : 'END & BANK XP'}
          </button>
        ) : confirmEarlyExit ? (
          <div
            data-testid="career-training-early-exit-confirm"
            className="mt-2 p-2 bg-[#1A2234] border border-amber-400/80 space-y-1.5 text-[10px]"
          >
            <div className="text-amber-200 leading-tight">
              Ride at least 5:00 to earn Career XP &amp; recovery. Exit without banking?
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                data-testid="career-training-keep-riding-btn"
                onClick={() => setConfirmEarlyExit(false)}
                className="flex-1 py-1 bg-emerald-600/80 hover:bg-emerald-500 border border-emerald-400 text-white font-bold cursor-pointer"
              >
                Keep Riding
              </button>
              <button
                type="button"
                data-testid="career-training-confirm-exit-btn"
                onClick={() => {
                  setConfirmEarlyExit(false);
                  (onExitTrainingWithoutSaving ?? onFinishTrainingEarly)?.();
                }}
                className="flex-1 py-1 bg-red-600/80 hover:bg-red-500 border border-red-400 text-white font-bold cursor-pointer"
              >
                Exit Without Saving
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            data-testid="career-training-early-exit-btn"
            onClick={() => setConfirmEarlyExit(true)}
            className="mt-2 w-full py-1 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] text-[10px] font-bold text-slate-300 flex items-center justify-center gap-1 cursor-pointer tabular-nums"
          >
            <LogOut className="w-3 h-3 text-slate-400" />
            Exit (No XP — {formatCountdown(remainingSec)} to bank)
          </button>
        )
      )}
    </div>
  );
};
