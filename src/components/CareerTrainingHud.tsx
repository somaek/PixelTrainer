/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Check, Flag } from 'lucide-react';
import type { TrainingSessionType } from '../career/careerProgression.ts';
import type { TrainingHudSnapshot } from '../career/trainingDisciplineTracker.ts';

interface CareerTrainingHudProps {
  snapshot: TrainingHudSnapshot | null;
  sessionType: TrainingSessionType;
  targetWattsMin: number;
  targetWattsMax: number;
  targetDurationMin: number;
  onFinishTrainingEarly?: () => void;
}

const SESSION_LABELS: Record<TrainingSessionType, string> = {
  z2_group: 'TEAM Z2 BASE',
  chaingang: 'TEAM CHAINGANG',
  intervals_threshold: 'THRESHOLD WORKOUT',
  intervals_vo2: 'VO2 WORKOUT',
  intervals_sprint: 'SPRINT WORKOUT',
  recon: 'COURSE RECON',
};

export const CareerTrainingHud: React.FC<CareerTrainingHudProps> = ({
  snapshot,
  sessionType,
  targetWattsMin,
  targetWattsMax,
  targetDurationMin,
  onFinishTrainingEarly,
}) => {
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

      {onFinishTrainingEarly && (
        <button
          type="button"
          onClick={onFinishTrainingEarly}
          className="mt-2 w-full py-1 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] hover:border-[#FFD700] text-[10px] font-bold text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
        >
          <Flag className="w-3 h-3 text-[#FFD700]" />
          END &amp; BANK XP
        </button>
      )}
    </div>
  );
};
