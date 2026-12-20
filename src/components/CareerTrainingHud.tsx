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

interface CareerTrainingHudProps {
  snapshot: TrainingHudSnapshot | null;
  sessionType: TrainingSessionType;
  targetWattsMin: number;
  targetWattsMax: number;
  targetDurationMin: number;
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

export const CareerTrainingHud: React.FC<CareerTrainingHudProps> = ({
  snapshot,
  sessionType,
  targetWattsMin,
  targetWattsMax,
  targetDurationMin,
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

  return (
    <div
      data-testid="career-training-hud"
      className={`pointer-events-auto bg-[#0D1320]/90 backdrop-blur-xs border-2 px-3 py-2 shadow-[3px_3px_0px_#070B14] font-mono w-[290px] sm:w-[320px] ${
        snapshot.surgeWarningActive ? 'border-red-400 ring-1 ring-red-400/60' : 'border-[#00E5FF]/70'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="font-pixel text-[9px] text-[#00E5FF] tracking-wider truncate">
          {SESSION_LABELS[sessionType]}
        </span>
        <span className={`px-1.5 py-0.5 border text-[10px] font-bold ${badge.cls}`}>
          {badge.label}
        </span>
      </div>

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
            END &amp; BANK XP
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
