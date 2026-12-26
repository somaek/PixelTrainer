/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  PlayerTargetWattageMeterState,
  TARGET_METER_VISUAL_BAND_TAU_SEC,
  TARGET_METER_VISUAL_NEEDLE_TAU_SEC,
  stepExponentialGlide,
} from '../game/playerPullRotation.ts';

interface TargetWattageMeterHudProps {
  meter: PlayerTargetWattageMeterState;
  onRotateOff: () => void;
  isBleTrainerConnected?: boolean;
  smallScreenMode?: boolean;
}

interface MeterVisualState {
  mode: PlayerTargetWattageMeterState['mode'];
  needlePct: number;
  bandLeftPct: number;
  bandWidthPct: number;
  liveRealWatts: number;
  liveProWatts: number;
  minRealWatts: number;
  maxRealWatts: number;
  minProWatts: number;
  maxProWatts: number;
}

function snapshotVisualFromMeter(meter: PlayerTargetWattageMeterState): MeterVisualState {
  return {
    mode: meter.mode,
    needlePct: meter.needlePct,
    bandLeftPct: meter.bandLeftPct,
    bandWidthPct: meter.bandWidthPct,
    liveRealWatts: meter.liveRealWatts,
    liveProWatts: meter.liveProWatts,
    minRealWatts: meter.minRealWatts,
    maxRealWatts: meter.maxRealWatts,
    minProWatts: meter.minProWatts,
    maxProWatts: meter.maxProWatts,
  };
}

function isVisualSettled(cur: MeterVisualState, target: PlayerTargetWattageMeterState): boolean {
  return (
    cur.mode === target.mode &&
    Math.abs(cur.needlePct - target.needlePct) <= 0.04 &&
    Math.abs(cur.bandLeftPct - target.bandLeftPct) <= 0.04 &&
    Math.abs(cur.bandWidthPct - target.bandWidthPct) <= 0.04 &&
    Math.abs(cur.liveRealWatts - target.liveRealWatts) <= 0.2 &&
    Math.abs(cur.liveProWatts - target.liveProWatts) <= 0.2 &&
    Math.abs(cur.minRealWatts - target.minRealWatts) <= 0.2 &&
    Math.abs(cur.maxRealWatts - target.maxRealWatts) <= 0.2 &&
    Math.abs(cur.minProWatts - target.minProWatts) <= 0.2 &&
    Math.abs(cur.maxProWatts - target.maxProWatts) <= 0.2
  );
}

export const TargetWattageMeterHud: React.FC<TargetWattageMeterHudProps> = ({
  meter,
  onRotateOff,
  isBleTrainerConnected = false,
  smallScreenMode = false,
}) => {
  const [visual, setVisual] = useState<MeterVisualState>(() => snapshotVisualFromMeter(meter));
  const visualRef = useRef<MeterVisualState>(visual);
  const targetRef = useRef<PlayerTargetWattageMeterState>(meter);
  const wasVisibleRef = useRef<boolean>(meter.visible);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);

  targetRef.current = meter;

  useEffect(() => {
    const cancelLoop = () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
    };

    if (!meter.visible) {
      wasVisibleRef.current = false;
      cancelLoop();
      return;
    }

    // Snap immediately when first becoming visible or switching modes (e.g. up-next -> pull -> rotating-off)
    if (!wasVisibleRef.current || visualRef.current.mode !== meter.mode) {
      wasVisibleRef.current = true;
      const snapped = snapshotVisualFromMeter(meter);
      visualRef.current = snapped;
      setVisual(snapped);
      cancelLoop();
      return;
    }

    if (isVisualSettled(visualRef.current, meter)) {
      return;
    }

    if (rafIdRef.current === null) {
      const tick = (nowMs: number) => {
        const target = targetRef.current;
        if (!target.visible) {
          cancelLoop();
          return;
        }

        const prevMs = lastFrameMsRef.current ?? nowMs;
        lastFrameMsRef.current = nowMs;
        const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - prevMs) / 1000));

        const cur = visualRef.current;
        if (cur.mode !== target.mode) {
          const snapped = snapshotVisualFromMeter(target);
          visualRef.current = snapped;
          setVisual(snapped);
          cancelLoop();
          return;
        }

        const next: MeterVisualState = {
          mode: target.mode,
          needlePct: stepExponentialGlide(
            cur.needlePct,
            target.needlePct,
            dtSec,
            TARGET_METER_VISUAL_NEEDLE_TAU_SEC,
            0.04
          ),
          bandLeftPct: stepExponentialGlide(
            cur.bandLeftPct,
            target.bandLeftPct,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.04
          ),
          bandWidthPct: stepExponentialGlide(
            cur.bandWidthPct,
            target.bandWidthPct,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.04
          ),
          liveRealWatts: stepExponentialGlide(
            cur.liveRealWatts,
            target.liveRealWatts,
            dtSec,
            TARGET_METER_VISUAL_NEEDLE_TAU_SEC,
            0.2
          ),
          liveProWatts: stepExponentialGlide(
            cur.liveProWatts,
            target.liveProWatts,
            dtSec,
            TARGET_METER_VISUAL_NEEDLE_TAU_SEC,
            0.2
          ),
          minRealWatts: stepExponentialGlide(
            cur.minRealWatts,
            target.minRealWatts,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.2
          ),
          maxRealWatts: stepExponentialGlide(
            cur.maxRealWatts,
            target.maxRealWatts,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.2
          ),
          minProWatts: stepExponentialGlide(
            cur.minProWatts,
            target.minProWatts,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.2
          ),
          maxProWatts: stepExponentialGlide(
            cur.maxProWatts,
            target.maxProWatts,
            dtSec,
            TARGET_METER_VISUAL_BAND_TAU_SEC,
            0.2
          ),
        };

        visualRef.current = next;
        setVisual(next);

        if (isVisualSettled(next, target)) {
          cancelLoop();
        } else {
          rafIdRef.current = requestAnimationFrame(tick);
        }
      };

      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      // Only cancel on unmount (handled by dedicated unmount effect below)
    };
  }, [
    meter.visible,
    meter.mode,
    meter.needlePct,
    meter.bandLeftPct,
    meter.bandWidthPct,
    meter.liveRealWatts,
    meter.liveProWatts,
    meter.minRealWatts,
    meter.maxRealWatts,
    meter.minProWatts,
    meter.maxProWatts,
  ]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  if (!meter.visible && !meter.pacelineStripVisible) return null;

  const isPulling = meter.mode === 'pull';
  const isUpNext = meter.mode === 'up-next';
  const isRotatingOff = meter.mode === 'rotating-off';

  const outerBorderClass = !meter.visible
    ? 'border-[#2C3B59] bg-slate-950/72 rounded-lg'
    : isRotatingOff
    ? 'border-[#00E5FF] bg-slate-950/72 rounded-lg'
    : isPulling
    ? meter.zoneStatus === 'in-zone'
      ? 'border-emerald-400 bg-slate-950/72 rounded-lg'
      : meter.zoneStatus === 'high'
      ? 'border-rose-400 bg-slate-950/72 rounded-lg'
      : 'border-[#FFD700] bg-slate-950/72 rounded-lg'
    : isUpNext
    ? 'border-amber-400/90 bg-slate-950/72 rounded-lg'
    : 'border-[#00E5FF]/90 bg-slate-950/72 rounded-lg';

  const statusBadgeClass = !meter.visible
    ? 'bg-[#1E293B] text-slate-200 border-[#3B4E72]'
    : isRotatingOff
    ? 'bg-[#00E5FF] text-[#121824] border-cyan-200'
    : isPulling
    ? meter.zoneStatus === 'in-zone'
      ? 'bg-emerald-400 text-[#121824] border-emerald-200'
      : 'bg-[#FFD700] text-[#121824] border-[#FFE97F]'
    : isUpNext
    ? 'bg-amber-400 text-[#121824] border-amber-200'
    : 'bg-[#00E5FF] text-[#121824] border-cyan-200';

  const pullSecs = Math.max(0, Math.ceil(meter.remainingTurnSec));
  const statusBadgeText = !meter.visible
    ? `PACELINE ROTATION · ${pullSecs}s`
    : isRotatingOff
    ? meter.rotateOffRemainingMeters > 0.2
      ? `← ROTATING OFF · ${meter.rotateOffRemainingMeters.toFixed(1)}m`
      : '← ROTATING OFF · SLOTTING'
    : isPulling
    ? `YOUR TURN TO PULL · ${pullSecs}s`
    : isUpNext
    ? `UP NEXT (2ND WHEEL) · IN ${pullSecs}s`
    : `DS TARGET · ${meter.zoneLabel}`;

  const needleColorClass =
    meter.zoneStatus === 'in-zone'
      ? 'bg-emerald-300 border-white shadow-[0_0_8px_#34d399]'
      : meter.zoneStatus === 'high' || meter.zoneStatus === 'ease-off'
      ? 'bg-rose-500 border-white shadow-[0_0_8px_#f43f5e]'
      : 'bg-[#00E5FF] border-white shadow-[0_0_8px_#00e5ff]';

  const displayBandLeft = visual.bandLeftPct;
  const displayBandWidth = visual.bandWidthPct;
  const displayNeedlePct = visual.needlePct;
  const targetCenterPct = Math.min(
    100,
    Math.max(0, displayBandLeft + displayBandWidth * 0.5)
  );

  const shownMinReal = Math.round(visual.minRealWatts);
  const shownMaxReal = Math.round(visual.maxRealWatts);
  const shownMinPro = Math.round(visual.minProWatts);
  const shownMaxPro = Math.round(visual.maxProWatts);
  const shownLiveReal = Math.round(visual.liveRealWatts);
  const shownLivePro = Math.round(visual.liveProWatts);

  const renderPacelineQueueStrip = () => {
    if (!meter.pacelineStripVisible || meter.pacelineQueueStrip.length < 2) {
      return null;
    }

    return (
      <div
        data-testid="hud-paceline-queue-strip"
        className={`flex flex-col gap-1 ${
          meter.visible ? 'mt-1 pt-1 border-t border-[#2C3B59]' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-1 text-[9.5px] uppercase tracking-wide tabular-nums">
          <span className="text-slate-400 font-bold whitespace-nowrap">
            TURN QUEUE ({meter.workingRidersCount} WORK
            {meter.slackingRidersCount > 0 ? ` · ${meter.slackingRidersCount} SIT-IN` : ''})
          </span>
          {meter.slackingRidersCount > 0 && (
            <span className="text-rose-300 font-bold whitespace-nowrap">
              SLACKERS: 3s TOKEN PULL
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {meter.pacelineQueueStrip.map((member) => {
            const roleLabel =
              member.roleTag === 'pulling'
                ? 'PULL'
                : member.roleTag === 'token-pull'
                ? '3s TOKEN'
                : member.roleTag === 'up-next'
                ? 'NEXT'
                : member.roleTag === 'slacking'
                ? 'SIT-IN'
                : member.roleTag === 'rotating-off'
                ? 'ROT'
                : 'WORK';

            const chipClass =
              member.roleTag === 'pulling'
                ? 'border-[#FFD700] bg-[#FFD700]/20 text-[#FFD700]'
                : member.roleTag === 'token-pull'
                ? 'border-rose-400 bg-rose-950/80 text-rose-200'
                : member.roleTag === 'up-next'
                ? 'border-amber-400/90 bg-amber-950/60 text-amber-200'
                : member.roleTag === 'slacking'
                ? 'border-rose-500/80 bg-rose-950/60 text-rose-300'
                : member.roleTag === 'rotating-off'
                ? 'border-[#00E5FF]/80 bg-cyan-950/60 text-cyan-200'
                : 'border-[#2C3B59] bg-[#0B101B] text-slate-200';

            const playerHighlight = member.isPlayer ? 'ring-1 ring-white font-bold' : '';

            return (
              <div
                key={member.riderId}
                data-testid={`hud-paceline-slot-${member.queueOrder}`}
                data-role-tag={member.roleTag}
                className={`px-1 py-0.5 border text-[9.5px] leading-tight whitespace-nowrap tabular-nums flex items-center gap-1 ${chipClass} ${playerHighlight}`}
              >
                <span className="opacity-75">#{member.queueOrder}</span>
                <span className="font-bold">
                  {member.isPlayer ? 'YOU' : member.shortName}
                </span>
                <span className="text-[8.5px] px-0.5 bg-black/40 border border-current/30 uppercase">
                  {roleLabel}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="hud-target-wattage-meter"
      data-turn-status={meter.mode}
      data-zone-status={meter.zoneStatus}
      className={`pointer-events-auto w-full shrink-0 border ${outerBorderClass} px-2 py-1.5 font-mono text-slate-100 shadow-xl select-none transition-colors duration-200`}
    >
      {/* Top Row: Turn Status Badge + Queue Position + [O] Rotate Off Button */}
      <div
        className={`flex items-center justify-between gap-1 ${
          meter.visible || meter.pacelineStripVisible
            ? 'border-b border-[#2C3B59] pb-1 mb-1'
            : ''
        }`}
      >
        <div className="flex items-center gap-1 min-w-0">
          <span
            data-testid="hud-pull-turn-badge"
            className={`px-1.5 py-0.5 border text-[10px] font-bold uppercase tracking-wide whitespace-nowrap truncate ${statusBadgeClass}`}
          >
            {statusBadgeText}
          </span>
          {meter.queueTotal > 1 && meter.queuePosition !== null && (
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
                  : 'Press [O] to rotate off and auto-slot behind the last working wheel'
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

      {/* Row 2–4: Target Scale Readout & Track (when active turn / rotate-off meter is visible) */}
      {meter.visible && !isRotatingOff ? (
        <>
          <div className="flex items-center justify-between gap-1.5 text-[10.5px] mb-1 tabular-nums">
            <div className="flex items-baseline gap-1 min-w-0">
              <strong
                data-testid="hud-meter-target-real-range"
                className={`text-white font-bold whitespace-nowrap ${
                  smallScreenMode ? 'text-[13px]' : 'text-[11.5px]'
                }`}
              >
                {isBleTrainerConnected
                  ? `${shownMinReal}–${shownMaxReal}W`
                  : `${shownMinReal}–${shownMaxReal}W YOU`}
              </strong>
              {!isBleTrainerConnected && (
                <span
                  data-testid="hud-meter-target-pro-range"
                  className="text-[10px] text-slate-400 truncate"
                >
                  ({shownMinPro}–{shownMaxPro}W PRO)
                </span>
              )}
            </div>

            <div className="flex items-baseline gap-1 shrink-0">
              <span
                className="text-[9px] text-slate-400 uppercase tracking-tight"
                title="Target meter uses 5-second smoothed power (main HUD & physics stay live)"
              >
                5s
              </span>
              <strong
                data-testid="hud-meter-live-real-watts"
                className={`font-bold ${smallScreenMode ? 'text-[13px]' : 'text-[11.5px]'} ${
                  meter.zoneStatus === 'in-zone'
                    ? 'text-emerald-300'
                    : meter.zoneStatus === 'high'
                    ? 'text-rose-300'
                    : 'text-[#00E5FF]'
                }`}
              >
                {shownLiveReal}W
              </strong>
              {!isBleTrainerConnected && (
                <span className="text-[10px] text-[#FFD700]">({shownLivePro}W)</span>
              )}
            </div>
          </div>

          {/* Row 3: Horizontal Target-Wattage Mini-Game Meter Track */}
          <div
            data-testid="hud-meter-track"
            className={`relative w-full ${
              smallScreenMode ? 'h-5' : 'h-4'
            } bg-[#080C14] border-2 border-[#2C3B59] overflow-hidden mb-1`}
          >
            {/* Background quarter grid ticks */}
            <div className="absolute inset-y-0 left-1/4 w-px bg-[#1E293B]" />
            <div className="absolute inset-y-0 left-1/2 w-px bg-[#1E293B]" />
            <div className="absolute inset-y-0 left-3/4 w-px bg-[#1E293B]" />

            {/* Highlighted Target Wattage Zone Band */}
            <div
              data-testid="hud-meter-target-band"
              className={`absolute inset-y-0 border-x-2 transition-colors duration-200 ${
                isUpNext
                  ? 'bg-amber-400/25 border-amber-300'
                  : meter.zoneStatus === 'in-zone'
                  ? 'bg-emerald-500/45 border-emerald-300'
                  : 'bg-emerald-500/25 border-emerald-400/80'
              }`}
              style={{
                left: `${displayBandLeft}%`,
                width: `${displayBandWidth}%`,
              }}
            />

            {/* Target Center Tick */}
            <div
              className="absolute inset-y-0 w-0.5 bg-white/60"
              style={{ left: `${targetCenterPct}%` }}
            />

            {/* Live Player Wattage Needle (60fps smoothed glide) */}
            <div
              data-testid="hud-meter-needle"
              className={`absolute -top-0.5 -bottom-0.5 w-2 -ml-1 border ${needleColorClass} transition-colors duration-200`}
              style={{ left: `${displayNeedlePct}%` }}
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
      ) : meter.visible && isRotatingOff ? (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between text-[10px] text-cyan-100 tabular-nums">
            <span className="truncate font-bold">
              {meter.rotateOffTargetName
                ? `TARGET WHEEL: ${meter.rotateOffTargetName.toUpperCase()}${
                    meter.rotateOffSlottingAheadOfSlackers ? ' (AHEAD OF SLACKERS)' : ''
                  }`
                : 'SWINGING WIDE TO SLOT IN'}
            </span>
            <span className="shrink-0 font-bold text-[#00E5FF]">
              {meter.rotateOffProgressPct}%
            </span>
          </div>
          <div className="w-full h-2.5 bg-[#080C14] border border-[#2C3B59] overflow-hidden">
            <div
              className="h-full bg-[#00E5FF] transition-all duration-100"
              style={{
                width: `${Math.min(100, Math.max(8, meter.rotateOffProgressPct))}%`,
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
      ) : null}

      {/* Ordered Paceline Turn Queue & Slacker Visibility Strip */}
      {renderPacelineQueueStrip()}
    </div>
  );
};
