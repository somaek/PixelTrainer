/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { PlayerTargetWattageMeterState } from '../game/playerPullRotation.ts';

interface TargetWattageMeterHudProps {
  meter: PlayerTargetWattageMeterState;
  onRotateOff: () => void;
}

export const TargetWattageMeterHud: React.FC<TargetWattageMeterHudProps> = ({
  meter,
  onRotateOff,
}) => {
  if (!meter.visible) return null;

  const isPulling = meter.mode === 'pull';
  const isUpNext = meter.mode === 'up-next';
  const isRotatingOff = meter.mode === 'rotating-off';
  const isDsOrder = meter.mode === 'ds-order';

  const outerBorderClass = isRotatingOff
    ? 'border-[#00E5FF] bg-[#121824]/95'
    : isPulling
    ? meter.zoneStatus === 'in-zone'
      ? 'border-emerald-400 bg-[#121824]/95'
      : meter.zoneStatus === 'high'
      ? 'border-rose-400 bg-[#121824]/95'
      : 'border-[#FFD700] bg-[#121824]/95'
    : isUpNext
    ? 'border-amber-400/90 bg-[#121824]/92'
    : 'border-[#00E5FF]/90 bg-[#121824]/95';

  const statusBadgeClass = isRotatingOff
    ? 'bg-[#00E5FF] text-[#121824] border-cyan-200'
    : isPulling
    ? meter.zoneStatus === 'in-zone'
      ? 'bg-emerald-400 text-[#121824] border-emerald-200'
      : 'bg-[#FFD700] text-[#121824] border-[#FFE97F]'
    : isUpNext
    ? 'bg-amber-400 text-[#121824] border-amber-200'
    : 'bg-[#00E5FF] text-[#121824] border-cyan-200';

  const pullSecs = Math.max(0, Math.ceil(meter.remainingTurnSec));
  const statusBadgeText = isRotatingOff
    ? `↩️ ROTATING OFF · ${meter.rotateOffRemainingSec.toFixed(1)}s`
    : isPulling
    ? `🚴 YOUR TURN TO PULL · ${pullSecs}s`
    : isUpNext
    ? `⏳ UP NEXT (2ND WHEEL) · IN ${pullSecs}s`
    : `📻 DS TARGET · ${meter.zoneLabel}`;

  const needleColorClass =
    meter.zoneStatus === 'in-zone'
      ? 'bg-emerald-300 border-white shadow-[0_0_8px_#34d399]'
      : meter.zoneStatus === 'high' || meter.zoneStatus === 'ease-off'
      ? 'bg-rose-500 border-white shadow-[0_0_8px_#f43f5e]'
      : 'bg-[#00E5FF] border-white shadow-[0_0_8px_#00e5ff]';

  const targetCenterPct = Math.min(
    100,
    Math.max(0, meter.bandLeftPct + meter.bandWidthPct * 0.5)
  );

  return (
    <div
      data-testid="hud-target-wattage-meter"
      data-turn-status={meter.mode}
      data-zone-status={meter.zoneStatus}
      className={`pointer-events-auto w-[310px] sm:w-[345px] border-2 ${outerBorderClass} px-2 py-1.5 font-mono text-slate-100 shadow-xl select-none`}
    >
      {/* Top Row: Turn Status Badge + Queue Position + [O] Rotate Off Button */}
      <div className="flex items-center justify-between gap-1 border-b border-[#2C3B59] pb-1 mb-1">
        <div className="flex items-center gap-1 min-w-0">
          <span
            data-testid="hud-pull-turn-badge"
            className={`px-1.5 py-0.5 border text-[10px] font-bold uppercase tracking-wide whitespace-nowrap truncate ${statusBadgeClass}`}
          >
            {statusBadgeText}
          </span>
          {!isDsOrder && meter.queueTotal > 1 && meter.queuePosition !== null && (
            <span className="text-[10px] text-slate-400 whitespace-nowrap tabular-nums shrink-0">
              #{meter.queuePosition}/{meter.queueTotal}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {meter.canRotateOffNow && (
            <button
              type="button"
              data-testid="hud-meter-rotate-off-btn"
              onClick={onRotateOff}
              title={
                isRotatingOff
                  ? 'Press [O] to merge back into the paceline early'
                  : 'Press [O] to rotate off into the bottom channel for 5 seconds'
              }
              className={`px-1.5 py-0.5 text-[10px] font-bold border uppercase cursor-pointer transition-colors whitespace-nowrap ${
                isRotatingOff
                  ? 'bg-[#00E5FF]/20 hover:bg-[#00E5FF]/35 border-[#00E5FF] text-[#00E5FF]'
                  : 'bg-[#1A2234] hover:bg-[#FFD700] border-[#FFD700]/80 text-[#FFD700] hover:text-[#121824]'
              }`}
            >
              {isRotatingOff ? '[O] Merge' : '[O] Rotate'}
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Target Scale Readout (Real Trainer Watts Primary · Pro Watts Secondary) */}
      {!isRotatingOff ? (
        <>
          <div className="flex items-center justify-between gap-1.5 text-[10.5px] mb-1 tabular-nums">
            <div className="flex items-baseline gap-1 min-w-0">
              <strong
                data-testid="hud-meter-target-real-range"
                className="text-white font-bold text-[11.5px] whitespace-nowrap"
              >
                {meter.minRealWatts}–{meter.maxRealWatts}W YOU
              </strong>
              <span
                data-testid="hud-meter-target-pro-range"
                className="text-[10px] text-slate-400 truncate"
              >
                ({meter.minProWatts}–{meter.maxProWatts}W PRO)
              </span>
            </div>

            <div className="flex items-baseline gap-1 shrink-0">
              <strong
                data-testid="hud-meter-live-real-watts"
                className={`text-[11.5px] font-bold ${
                  meter.zoneStatus === 'in-zone'
                    ? 'text-emerald-300'
                    : meter.zoneStatus === 'high'
                    ? 'text-rose-300'
                    : 'text-[#00E5FF]'
                }`}
              >
                {meter.liveRealWatts}W
              </strong>
              <span className="text-[10px] text-[#FFD700]">({meter.liveProWatts}W)</span>
            </div>
          </div>

          {/* Row 3: Horizontal Target-Wattage Mini-Game Meter Track */}
          <div
            data-testid="hud-meter-track"
            className="relative w-full h-4 bg-[#080C14] border-2 border-[#2C3B59] overflow-hidden mb-1"
          >
            {/* Background quarter grid ticks */}
            <div className="absolute inset-y-0 left-1/4 w-px bg-[#1E293B]" />
            <div className="absolute inset-y-0 left-1/2 w-px bg-[#1E293B]" />
            <div className="absolute inset-y-0 left-3/4 w-px bg-[#1E293B]" />

            {/* Highlighted Target Wattage Zone Band */}
            <div
              data-testid="hud-meter-target-band"
              className={`absolute inset-y-0 border-x-2 transition-all duration-150 ${
                isUpNext
                  ? 'bg-amber-400/25 border-amber-300'
                  : meter.zoneStatus === 'in-zone'
                  ? 'bg-emerald-500/45 border-emerald-300'
                  : 'bg-emerald-500/25 border-emerald-400/80'
              }`}
              style={{
                left: `${meter.bandLeftPct}%`,
                width: `${meter.bandWidthPct}%`,
              }}
            />

            {/* Target Center Tick */}
            <div
              className="absolute inset-y-0 w-0.5 bg-white/60"
              style={{ left: `${targetCenterPct}%` }}
            />

            {/* Live Player Wattage Needle */}
            <div
              data-testid="hud-meter-needle"
              className={`absolute -top-0.5 -bottom-0.5 w-2 -ml-1 border ${needleColorClass} transition-all duration-75`}
              style={{ left: `${meter.needlePct}%` }}
            />
          </div>

          {/* Row 4: Micro-Game Feedback Callout + In-Zone Compliance Score */}
          <div className="flex items-center justify-between gap-2 text-[10.5px] leading-tight tabular-nums">
            <span
              data-testid="hud-meter-feedback"
              className={`font-bold truncate ${
                isUpNext
                  ? 'text-amber-200'
                  : meter.zoneStatus === 'in-zone'
                  ? 'text-emerald-300'
                  : meter.zoneStatus === 'high'
                  ? 'text-rose-300'
                  : 'text-[#00E5FF]'
              }`}
            >
              {meter.actionPromptText}
            </span>

            {isPulling && meter.inZoneCompliancePct !== null && (
              <span
                data-testid="hud-meter-compliance"
                className="text-slate-300 shrink-0 font-bold"
              >
                IN ZONE: <strong className="text-emerald-300">{meter.inZoneCompliancePct}%</strong>
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-1">
          <div className="w-full h-2.5 bg-[#080C14] border border-[#2C3B59] overflow-hidden">
            <div
              className="h-full bg-[#00E5FF] transition-all duration-100"
              style={{
                width: `${Math.min(100, Math.max(0, (meter.rotateOffRemainingSec / 5.0) * 100))}%`,
              }}
            />
          </div>
          <div
            data-testid="hud-meter-feedback"
            className="text-[10.5px] text-cyan-200 font-bold leading-snug"
          >
            {meter.subheadlineText}
          </div>
        </div>
      )}
    </div>
  );
};
