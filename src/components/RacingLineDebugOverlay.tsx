/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import type {
  RacingLineDebugMode,
  RacingLineDebugTelemetry,
} from '../game/render3d/racingLineDebugOverlay3d.ts';

import type { PackSolverVersion } from '../game/render3d/packPositioningTypes.ts';

interface RacingLineDebugOverlayProps {
  mode: RacingLineDebugMode;
  getTelemetry: () => Readonly<RacingLineDebugTelemetry> | null;
  packSolver: PackSolverVersion;
  onTogglePackSolver: () => void;
}

function formatMetersSigned(v: number): string {
  const s = v >= 0 ? '+' : '';
  return `${s}${v.toFixed(2)}m`;
}

function formatKappa(v: number): string {
  const s = v >= 0 ? '+' : '';
  return `${s}${v.toFixed(4)}`;
}

/**
 * Compact, static HUD badge shown only while the Racing-Line Debug Overlay (Shift+D) is active.
 * Polls at 5 Hz while visible; zero overhead when hidden.
 */
export const RacingLineDebugOverlay: React.FC<RacingLineDebugOverlayProps> = ({
  mode,
  getTelemetry,
  packSolver,
  onTogglePackSolver,
}) => {
  const [snap, setSnap] = useState<RacingLineDebugTelemetry | null>(null);

  useEffect(() => {
    if (mode === 0) {
      setSnap(null);
      return;
    }
    const poll = () => {
      const next = getTelemetry();
      setSnap(next ? { ...next } : null);
    };
    poll();
    const timer = window.setInterval(poll, 200);
    return () => {
      window.clearInterval(timer);
    };
  }, [mode, getTelemetry]);

  if (mode === 0) return null;

  const modeLabel = mode === 2 ? 'RIBBON + EDGES' : 'RIBBON + TRACK';

  return (
    <div
      data-testid="racing-line-debug-badge"
      aria-label="Racing-line debug telemetry"
      className="pointer-events-none fixed bottom-9 left-2.5 z-[60] rounded-md bg-slate-950/90 border border-cyan-400/30 px-2.5 py-1.5 font-mono text-[10px] leading-tight text-slate-200 tabular-nums shadow-md select-none"
    >
      <div className="flex items-center gap-2 border-b border-white/10 pb-0.5 mb-1">
        <span className="font-bold tracking-wide text-cyan-300">
          RACELINE DEBUG
        </span>
        <span className="text-[9px] text-slate-300">{modeLabel}</span>
        <button
          type="button"
          onClick={onTogglePackSolver}
          title="Toggle Pack Solver (Shift+V)"
          data-testid="pack-solver-toggle"
          className="pointer-events-auto ml-2 flex items-center gap-1 rounded border border-cyan-400/40 bg-slate-900/90 px-1.5 py-0.5 text-[9px] font-semibold text-slate-300 hover:border-cyan-300/70 hover:text-white transition-colors cursor-pointer"
        >
          <span className="text-slate-400">SOLVER:</span>
          <span className={packSolver === 'v1' ? 'text-cyan-300 font-bold' : 'text-slate-500'}>
            V1
          </span>
          <span className="text-slate-600">|</span>
          <span className={packSolver === 'v2' ? 'text-amber-300 font-bold' : 'text-slate-500'}>
            V2
          </span>
        </button>
        <span className="text-[9px] text-slate-500 ml-auto">Shift+D · Shift+V</span>
      </div>

      {snap ? (
        <div className="grid grid-cols-10 gap-x-2 text-[9.5px]">
          <div className="flex flex-col">
            <span className="text-slate-400">dFast</span>
            <span className="text-cyan-300 font-semibold">
              {formatMetersSigned(snap.dFastM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">dShort</span>
            <span className="text-fuchsia-300 font-semibold">
              {formatMetersSigned(snap.dShortM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">idealOff</span>
            <span className="text-cyan-100 font-semibold">
              {formatMetersSigned(snap.idealOffM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">target</span>
            <span className="text-yellow-300 font-semibold">
              {formatMetersSigned(snap.targetLaneM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">lane</span>
            <span className="text-amber-200 font-semibold">
              {formatMetersSigned(snap.laneM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">render</span>
            <span className="text-white font-semibold">
              {formatMetersSigned(snap.renderLaneM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">λ</span>
            <span className="text-sky-300">
              {snap.blendLambda.toFixed(2)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">κ_road</span>
            <span className="text-slate-200">
              {formatKappa(snap.roadCurvRadPerM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">κ_path</span>
            <span className="text-emerald-300">
              {formatKappa(snap.pathCurvRadPerM)}
            </span>
          </div>
          <div className="flex flex-col">
            <span className="text-slate-400">reason</span>
            <span className="text-orange-200 font-semibold truncate">
              {snap.reasonTag}
            </span>
          </div>
        </div>
      ) : (
        <div className="text-[9.5px] text-slate-400">Active in 3D view</div>
      )}
    </div>
  );
};
