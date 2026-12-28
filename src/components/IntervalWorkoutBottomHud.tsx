/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Flag, LogOut, Minus, Plus } from 'lucide-react';
import {
  MIN_BANKABLE_TRAINING_MINUTES,
  type TrainingSessionType,
} from '../career/careerProgression.ts';
import type { TrainingHudSnapshot } from '../career/trainingDisciplineTracker.ts';
import type {
  ParsedStructuredWorkout,
  StructuredWorkoutSample,
} from '../career/intervalsWorkoutParser.ts';
import {
  getAllowedTrainingControlModes,
  type BotErgHudSnapshot,
  type TrainingControlMode,
} from '../career/botErgController.ts';
import {
  getPowerZoneFill,
  getPowerZoneLabel,
  WORKOUT_TARGET_STEP_WATTS,
} from '../career/workoutHudControls.ts';

interface IntervalWorkoutBottomHudProps {
  snapshot: TrainingHudSnapshot | null;
  sessionType: TrainingSessionType;
  workout: ParsedStructuredWorkout;
  workoutSample: StructuredWorkoutSample;
  referenceCpWatts: number;
  livePowerWatts: number;
  targetOffsetWatts: number;
  intensityBiasPct?: number;
  biasPulseKey?: number;
  workoutElapsedSec: number;
  trainerConnected?: boolean;
  supportsFtmsControl?: boolean;
  controlMode: TrainingControlMode;
  botErgSnapshot?: BotErgHudSnapshot | null;
  onSelectControlMode?: (mode: TrainingControlMode) => void;
  onAdjustTargetWatts?: (deltaWatts: number) => void;
  onSeekInterval?: (direction: 'prev' | 'next') => void;
  onFinishTrainingEarly?: () => void;
  onExitTrainingWithoutSaving?: () => void;
  isStandalone?: boolean;
}

const CONTROL_MODE_LABELS: Record<TrainingControlMode, string> = {
  terrain: 'Terrain',
  erg: 'ERG',
  bot_erg: 'Bot ERG',
};

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const STATUS_META: Record<TrainingHudSnapshot['status'], { label: string; cls: string }> = {
  warmup: { label: 'Warmup', cls: 'text-sky-300' },
  'in-zone': { label: 'In Zone', cls: 'text-emerald-300' },
  grace: { label: 'Grace 5s', cls: 'text-amber-300' },
  'too-easy': { label: 'Too Easy', cls: 'text-slate-300' },
  'too-hard': { label: 'Too Hard', cls: 'text-orange-300' },
};

const GRAPH_W = 1000;
const GRAPH_H = 100;
const GRAPH_PAD_TOP = 6;
const GRAPH_PAD_BOTTOM = 2;
const GRAPH_PLOT_H = GRAPH_H - GRAPH_PAD_TOP - GRAPH_PAD_BOTTOM;

export const IntervalWorkoutBottomHud: React.FC<IntervalWorkoutBottomHudProps> = ({
  snapshot,
  sessionType,
  workout,
  workoutSample,
  referenceCpWatts,
  livePowerWatts,
  targetOffsetWatts,
  intensityBiasPct = 100,
  biasPulseKey = 0,
  workoutElapsedSec,
  trainerConnected = false,
  supportsFtmsControl = false,
  controlMode,
  botErgSnapshot = null,
  onSelectControlMode,
  onAdjustTargetWatts,
  onSeekInterval,
  onFinishTrainingEarly,
  onExitTrainingWithoutSaving,
  isStandalone = false,
}) => {
  const [confirmEarlyExit, setConfirmEarlyExit] = useState(false);

  const minBankSeconds = MIN_BANKABLE_TRAINING_MINUTES * 60;
  const elapsedActiveSec = snapshot ? snapshot.activeSeconds : 0;
  const remainingBankSec = Math.max(0, Math.ceil(minBankSeconds - elapsedActiveSec));
  const canBank = remainingBankSec === 0;

  useEffect(() => {
    if (canBank && confirmEarlyExit) {
      setConfirmEarlyExit(false);
    }
  }, [canBank, confirmEarlyExit]);

  const totalSteps = workout.steps.length;
  const activeStepIdx = workoutSample.activeStep?.index ?? -1;
  const activeStepNumber = activeStepIdx >= 0 ? activeStepIdx + 1 : totalSteps;
  const safeCp = Math.max(80, referenceCpWatts || 250);
  const offsetPctCp = targetOffsetWatts / safeCp;
  const totalDurationSec = Math.max(1, workout.totalDurationSec);

  const maxProfilePct = Math.max(
    1.15,
    ...workout.steps.map((s) =>
      Math.max(0.25, Math.max(s.startPctCp, s.endPctCp) + Math.max(0, offsetPctCp))
    ),
    workoutSample.targetPctCp,
    livePowerWatts > 0 ? Math.min(2.2, (livePowerWatts / safeCp) * 1.05) : 0
  );

  const yForPct = (pctCp: number) => {
    const ratio = Math.max(0, Math.min(1, pctCp / maxProfilePct));
    return GRAPH_H - GRAPH_PAD_BOTTOM - ratio * GRAPH_PLOT_H;
  };

  const playheadX = Math.min(
    GRAPH_W,
    Math.max(0, (Math.max(0, Math.min(totalDurationSec, workoutElapsedSec)) / totalDurationSec) * GRAPH_W)
  );
  const cpLineY = yForPct(1.0);
  const livePowerY = yForPct(livePowerWatts / safeCp);
  const targetPowerY = yForPct(workoutSample.targetPctCp);

  const nextStepAvgPct = workoutSample.nextStep
    ? (workoutSample.nextStep.startPctCp + workoutSample.nextStep.endPctCp) / 2
    : null;
  const nextStepWatts =
    nextStepAvgPct !== null
      ? Math.max(50, Math.min(1200, Math.round(safeCp * nextStepAvgPct + targetOffsetWatts)))
      : null;

  const allowedModes = getAllowedTrainingControlModes(sessionType);
  const hasFtmsHardware = Boolean(trainerConnected && supportsFtmsControl);
  const inZonePct = snapshot ? Math.round(snapshot.inZoneRatio * 100) : 0;
  const statusMeta = snapshot
    ? snapshot.surgeWarningActive
      ? { label: 'Surge', cls: 'text-red-300' }
      : STATUS_META[snapshot.status]
    : STATUS_META.warmup;

  const canGoPrev = totalSteps > 0 && workoutElapsedSec > 0.25;
  const canGoNext = totalSteps > 0 && !workoutSample.isComplete;
  const zoneLabel = getPowerZoneLabel(workoutSample.targetPctCp);
  const cueText = workoutSample.activeStep?.text || '';

  return (
    <div
      data-testid="interval-workout-bottom-hud"
      className={`h-full w-full flex flex-col justify-between gap-1.5 px-3 py-2 bg-[#0A101D]/92 backdrop-blur-sm border rounded-lg shadow-[0_12px_36px_rgba(0,0,0,0.65)] text-slate-100 select-none ${
        snapshot?.surgeWarningActive ? 'border-red-400/90' : 'border-[#2C3B59]'
      }`}
    >
      {/* Header Row: Workout Title, Block Progress, Cue, Next Preview & Status */}
      <div className="flex items-center justify-between gap-3 min-w-0 flex-shrink-0 text-[12px] leading-none">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="font-semibold text-white truncate max-w-[200px] sm:max-w-[280px]">
            {workout.name}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span
            data-testid="interval-hud-block-counter"
            className="font-mono tabular-nums text-slate-200 whitespace-nowrap shrink-0"
          >
            {workoutSample.isComplete
              ? 'Complete'
              : `Block ${activeStepNumber}/${totalSteps}`}
          </span>
          {!workoutSample.isComplete && (
            <>
              <span className="text-slate-500" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#00E5FF] font-semibold whitespace-nowrap shrink-0">
                {formatCountdown(workoutSample.stepRemainingSec)} left
              </span>
              <span className="text-slate-500 hidden md:inline" aria-hidden="true">·</span>
              <span className="text-slate-300 hidden md:inline whitespace-nowrap shrink-0">
                {zoneLabel}
              </span>
            </>
          )}
          {cueText && !workoutSample.isComplete && (
            <>
              <span className="text-slate-500 hidden lg:inline" aria-hidden="true">·</span>
              <span
                className="text-slate-400 hidden lg:inline truncate min-w-0"
                title={cueText}
              >
                {cueText}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px] tabular-nums">
          <span className="text-slate-400 hidden sm:inline whitespace-nowrap">
            {workoutSample.nextStep && nextStepWatts !== null
              ? `Next ${formatCountdown(workoutSample.nextStep.durationSec)} @ ${nextStepWatts} W`
              : workoutSample.isComplete
              ? 'All blocks done'
              : 'Final block'}
          </span>
          <span className="text-slate-500 hidden sm:inline" aria-hidden="true">·</span>
          <span className={`font-semibold whitespace-nowrap ${statusMeta.cls}`}>
            {statusMeta.label}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-slate-200 whitespace-nowrap" data-testid="career-training-elapsed-clock">
            {formatClock(elapsedActiveSec)} / {formatClock(totalDurationSec)}
          </span>
          <span className="text-slate-500 hidden md:inline" aria-hidden="true">·</span>
          <span className="text-slate-300 hidden md:inline whitespace-nowrap">
            {inZonePct}% in zone
          </span>
        </div>
      </div>

      {/* Prominent Full-Width Intervals Graph */}
      <div className="relative flex-1 min-h-[56px] w-full bg-[#060A14] border border-[#1E293B] rounded overflow-hidden">
        <svg
          data-testid="career-workout-timeline"
          viewBox={`0 0 ${GRAPH_W} ${GRAPH_H}`}
          className="w-full h-full block"
          preserveAspectRatio="none"
        >
          {/* CP / 100% Threshold reference line */}
          <line
            x1={0}
            y1={cpLineY}
            x2={GRAPH_W}
            y2={cpLineY}
            stroke="#94a3b8"
            strokeOpacity={0.3}
            strokeWidth={1}
            strokeDasharray="6 6"
            vectorEffect="non-scaling-stroke"
          />

          {/* Step Polygons (Past dimmed, Active highlighted, Upcoming steady) */}
          {workout.steps.map((step) => {
            const x1 = (step.startSec / totalDurationSec) * GRAPH_W;
            const x2 = Math.max(x1 + 1.2, (step.endSec / totalDurationSec) * GRAPH_W);
            const effStartPct = Math.max(0.15, step.startPctCp + offsetPctCp);
            const effEndPct = Math.max(0.15, step.endPctCp + offsetPctCp);
            const y1 = yForPct(effStartPct);
            const y2 = yForPct(effEndPct);
            const avgPct = (effStartPct + effEndPct) / 2;
            const fill = getPowerZoneFill(avgPct);
            const isPast = !workoutSample.isComplete && step.endSec <= workoutElapsedSec;
            const isCurrent = !workoutSample.isComplete && activeStepIdx === step.index;
            const fillOpacity = workoutSample.isComplete
              ? 0.42
              : isCurrent
              ? 0.92
              : isPast
              ? 0.28
              : 0.56;

            return (
              <g key={step.id}>
                <polygon
                  points={`${x1},${GRAPH_H} ${x1},${y1} ${x2},${y2} ${x2},${GRAPH_H}`}
                  fill={fill}
                  fillOpacity={fillOpacity}
                />
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={fill}
                  strokeOpacity={isCurrent ? 1 : isPast ? 0.45 : 0.85}
                  strokeWidth={isCurrent ? 2.5 : 1.25}
                  vectorEffect="non-scaling-stroke"
                />
                {step.index > 0 && (
                  <line
                    x1={x1}
                    y1={Math.min(y1, GRAPH_H - 12)}
                    x2={x1}
                    y2={GRAPH_H}
                    stroke="#060A14"
                    strokeOpacity={0.7}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            );
          })}

          {/* Vertical playhead line */}
          <line
            x1={playheadX}
            y1={0}
            x2={playheadX}
            y2={GRAPH_H}
            stroke="#FFFFFF"
            strokeWidth={2}
            strokeOpacity={0.95}
            vectorEffect="non-scaling-stroke"
          />

          {/* Target marker line tick on playhead */}
          {!workoutSample.isComplete && (
            <line
              x1={Math.max(0, playheadX - 10)}
              y1={targetPowerY}
              x2={Math.min(GRAPH_W, playheadX + 10)}
              y2={targetPowerY}
              stroke="#FFD700"
              strokeWidth={2.5}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {/* Live power marker overlay dot (rendered in DOM to stay circular under aspect preserveAspectRatio=none) */}
        {!workoutSample.isComplete && livePowerWatts > 0 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute w-2.5 h-2.5 rounded-full bg-[#00E5FF] border border-[#060A14] -translate-x-1/2 -translate-y-1/2 shadow-[0_0_8px_rgba(0,229,255,0.85)]"
            style={{
              left: `${(playheadX / GRAPH_W) * 100}%`,
              top: `${(livePowerY / GRAPH_H) * 100}%`,
            }}
          />
        )}

        {/* Quiet CP baseline label */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1.5 font-mono text-[10px] text-slate-400/80 tabular-nums -translate-y-full"
          style={{ top: `${(cpLineY / GRAPH_H) * 100}%` }}
        >
          CP {Math.round(safeCp)}W
        </span>

        {/* Remaining time on right edge */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-2 top-1 font-mono text-[10px] text-slate-300/80 tabular-nums"
        >
          −{formatClock(workoutSample.workoutRemainingSec)}
        </span>
      </div>

      {/* Bottom Controls Row: Mode Switch | Prev/Next Interval | ±5W Target | End/Bank */}
      <div className="flex flex-wrap items-center justify-between gap-2 flex-shrink-0">
        {/* Left: Mode Switcher + Bot ERG readout */}
        <div className="flex items-center gap-2">
          <div
            data-testid="training-mode-switcher"
            className="flex items-center bg-[#060A14] border border-[#2C3B59] rounded p-0.5 gap-0.5"
          >
            {allowedModes.map((mode) => {
              const isActive = controlMode === mode;
              const activeCls =
                mode === 'erg'
                  ? 'bg-[#00E5FF] text-[#0A101D]'
                  : mode === 'bot_erg'
                  ? 'bg-emerald-400 text-[#0A101D]'
                  : 'bg-slate-200 text-[#0A101D]';
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`training-mode-${mode.replace('_', '-')}`}
                  aria-pressed={isActive}
                  onClick={() => onSelectControlMode?.(mode)}
                  className={`px-2.5 py-1 rounded-sm text-[11px] font-semibold leading-none whitespace-nowrap cursor-pointer transition-colors ${
                    isActive
                      ? activeCls
                      : 'text-slate-300 hover:bg-[#1A2234] hover:text-white'
                  }`}
                >
                  {CONTROL_MODE_LABELS[mode]}
                </button>
              );
            })}
          </div>
          <span
            title="Press E to cycle Terrain / ERG / Bot ERG"
            className="hidden sm:inline font-mono text-[10px] text-slate-400 select-none"
          >
            [E]
          </span>
          {controlMode === 'erg' && (
            <span className="hidden md:inline font-mono text-[10px] text-[#00E5FF] whitespace-nowrap">
              {hasFtmsHardware ? 'FTMS ERG' : 'Virtual ERG'}
            </span>
          )}
          {controlMode === 'bot_erg' && botErgSnapshot && (
            <span
              data-testid="career-bot-erg-status"
              className="hidden md:inline font-mono text-[10px] text-emerald-300 tabular-nums whitespace-nowrap"
            >
              {botErgSnapshot.paceMultiplier.toFixed(2)}x pace
              {botErgSnapshot.cueText ? ` · ${botErgSnapshot.cueText}` : ''}
            </span>
          )}
        </div>

        {/* Center: Interval Prev / Next Navigation ([ / ]) */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="interval-prev-btn"
            aria-label="Previous interval"
            title="Restart current interval (>3s in) or jump to previous interval ( [ )"
            disabled={!canGoPrev}
            onClick={() => onSeekInterval?.('prev')}
            className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#162033] hover:bg-[#22304A] disabled:opacity-40 disabled:cursor-not-allowed border border-[#2C3B59] text-[12px] font-semibold text-slate-100 whitespace-nowrap cursor-pointer transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
            <span className="font-mono text-[10px] text-slate-400 font-normal hidden sm:inline">[</span>
          </button>
          <button
            type="button"
            data-testid="interval-next-btn"
            aria-label="Next interval"
            title="Skip to next interval ( ] )"
            disabled={!canGoNext}
            onClick={() => onSeekInterval?.('next')}
            className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#162033] hover:bg-[#22304A] disabled:opacity-40 disabled:cursor-not-allowed border border-[#2C3B59] text-[12px] font-semibold text-slate-100 whitespace-nowrap cursor-pointer transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
            <span className="font-mono text-[10px] text-slate-400 font-normal hidden sm:inline">]</span>
          </button>
        </div>

        {/* Right: Target Watts ±5W (, / .) + End/Bank Action */}
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-1.5 font-mono tabular-nums">
            <button
              type="button"
              data-testid="interval-watts-down-btn"
              aria-label={`Decrease target watts by ${WORKOUT_TARGET_STEP_WATTS} watts`}
              title="Decrease target by 5W ( , )"
              disabled={workoutSample.isComplete}
              onClick={() => onAdjustTargetWatts?.(-WORKOUT_TARGET_STEP_WATTS)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#162033] hover:bg-[#22304A] disabled:opacity-40 disabled:cursor-not-allowed border border-[#2C3B59] text-[12px] font-bold text-slate-100 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Minus className="w-3.5 h-3.5" />
              <span>{WORKOUT_TARGET_STEP_WATTS}W</span>
              <span className="text-[10px] text-slate-400 font-normal hidden sm:inline">,</span>
            </button>

            <div className="min-w-[88px] text-center leading-tight">
              <div
                data-testid="interval-hud-target-watts"
                className="text-[15px] font-bold text-[#FFD700] whitespace-nowrap"
              >
                {workoutSample.isComplete ? 'Done' : `${workoutSample.targetWatts} W`}
              </div>
              {!workoutSample.isComplete && (
                <div
                  key={biasPulseKey}
                  data-testid="interval-hud-intensity-pct"
                  title="Workout intensity % — smart bike shifters adjust ±1% in ERG mode"
                  className={`text-[10.5px] font-semibold whitespace-nowrap transition-colors ${
                    intensityBiasPct !== 100 || targetOffsetWatts !== 0
                      ? 'text-[#00E5FF]'
                      : 'text-slate-400'
                  }`}
                >
                  {intensityBiasPct}%
                  {targetOffsetWatts !== 0 && (
                    <span>
                      {' '}
                      · {targetOffsetWatts > 0 ? '+' : ''}
                      {targetOffsetWatts}W
                    </span>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              data-testid="interval-watts-up-btn"
              aria-label={`Increase target watts by ${WORKOUT_TARGET_STEP_WATTS} watts`}
              title="Increase target by 5W ( . )"
              disabled={workoutSample.isComplete}
              onClick={() => onAdjustTargetWatts?.(WORKOUT_TARGET_STEP_WATTS)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#162033] hover:bg-[#22304A] disabled:opacity-40 disabled:cursor-not-allowed border border-[#2C3B59] text-[12px] font-bold text-slate-100 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{WORKOUT_TARGET_STEP_WATTS}W</span>
              <span className="text-[10px] text-slate-400 font-normal hidden sm:inline">.</span>
            </button>
          </div>

          {(onFinishTrainingEarly || onExitTrainingWithoutSaving) &&
            (isStandalone ? (
              <button
                type="button"
                data-testid="standalone-training-finish-btn"
                onClick={() => {
                  setConfirmEarlyExit(false);
                  onFinishTrainingEarly?.();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#00E5FF] hover:bg-[#33ecff] text-[#0A101D] text-[12px] font-bold whitespace-nowrap cursor-pointer transition-colors"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>{workoutSample.isComplete ? 'Finish' : 'End Ride'}</span>
              </button>
            ) : canBank ? (
              <button
                type="button"
                data-testid="career-training-bank-btn"
                onClick={() => {
                  setConfirmEarlyExit(false);
                  onFinishTrainingEarly?.();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#FFD700] hover:bg-[#FFE44D] text-[#0A101D] text-[12px] font-bold whitespace-nowrap cursor-pointer transition-colors"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>{workoutSample.isComplete ? 'Finish & Bank' : 'End & Bank'}</span>
              </button>
            ) : confirmEarlyExit ? (
              <div
                data-testid="career-training-early-exit-confirm"
                className="flex items-center gap-1.5 text-[11px]"
              >
                <button
                  type="button"
                  data-testid="career-training-keep-riding-btn"
                  onClick={() => setConfirmEarlyExit(false)}
                  className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-semibold whitespace-nowrap cursor-pointer"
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
                  className="px-2.5 py-1.5 rounded bg-red-600 hover:bg-red-500 text-white font-semibold whitespace-nowrap cursor-pointer"
                >
                  Exit (No XP)
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="career-training-early-exit-btn"
                onClick={() => setConfirmEarlyExit(true)}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#162033] hover:bg-[#22304A] border border-[#2C3B59] text-[11px] font-semibold text-slate-300 whitespace-nowrap cursor-pointer tabular-nums transition-colors"
              >
                <LogOut className="w-3.5 h-3.5 text-slate-400" />
                <span>Exit ({formatCountdown(remainingBankSec)})</span>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
};
