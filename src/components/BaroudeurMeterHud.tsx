/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  BAROUDEUR_OUTCOME_BANNER_SECONDS,
  BaroudeurSessionState,
  formatBaroudeurClock,
  formatBaroudeurGapRate,
  formatBaroudeurGapSeconds,
} from '../game/baroudeur.ts';
import { stepExponentialGlide } from '../game/playerPullRotation.ts';

interface BaroudeurMeterHudProps {
  session: BaroudeurSessionState;
}

const BAROUDEUR_ICON_SRC = '/assets/aistudio/baroudeur_d5f3da4f.png';
const INDICATOR_GLIDE_TAU_SEC = 0.14;

/**
 * Circular Baroudeur emblem indicator using the user's pixel-art asset,
 * with subtle aero lean, speed streaks when growing the gap, and a resilient fallback.
 */
const BaroudeurIndicatorEmblem: React.FC<{
  direction: BaroudeurSessionState['direction'];
  isVictory?: boolean;
  sizePx?: number;
}> = ({ direction, isVictory = false, sizePx = 32 }) => {
  const [imgFailed, setImgFailed] = useState(false);
  const isGrowing = direction === 'growing' || isVictory;
  const isShrinking = direction === 'shrinking' && !isVictory;
  const leanDeg = isGrowing ? 6 : isShrinking ? -6 : 0;

  return (
    <div
      className="relative flex items-center justify-center shrink-0"
      style={{ width: sizePx, height: sizePx }}
    >
      {/* Trailing retro speed streaks when actively growing the gap */}
      {isGrowing && (
        <svg
          viewBox="0 0 12 24"
          width={12}
          height={24}
          shapeRendering="crispEdges"
          aria-hidden="true"
          className="absolute -left-[10px] top-1/2 -translate-y-1/2 pointer-events-none"
        >
          <rect x="4" y="4" width="7" height="1.5" fill="#FFD700" opacity={0.95} />
          <rect x="0" y="10.5" width="10" height="1.5" fill="#34D399" opacity={0.95} />
          <rect x="3" y="17" width="7" height="1.5" fill="#00E5FF" opacity={0.9} />
        </svg>
      )}

      {!imgFailed ? (
        <img
          src={BAROUDEUR_ICON_SRC}
          alt="Baroudeur breakaway indicator"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full rounded-full object-cover drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)] select-none"
          style={{
            imageRendering: 'pixelated',
            transform: `rotate(${leanDeg}deg)`,
            transition: 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        />
      ) : (
        <div
          aria-hidden="true"
          className="w-full h-full rounded-full bg-gradient-to-br from-amber-500 to-sky-700 border border-[#FFD700] flex items-center justify-center text-[11px] font-bold text-white shadow"
          style={{
            transform: `rotate(${leanDeg}deg)`,
            transition: 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)',
          }}
        >
          B
        </div>
      )}
    </div>
  );
};

export const BaroudeurMeterHud: React.FC<BaroudeurMeterHudProps> = ({ session }) => {
  const [visualPos, setVisualPos] = useState<number>(session.indicatorPosition);

  const visualPosRef = useRef<number>(session.indicatorPosition);
  const targetPosRef = useRef<number>(session.indicatorPosition);
  const visibleRef = useRef<boolean>(session.visible);
  const rafIdRef = useRef<number | null>(null);
  const lastMsRef = useRef<number | null>(null);

  targetPosRef.current = session.indicatorPosition;

  useEffect(() => {
    const cancel = () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastMsRef.current = null;
    };

    if (!session.visible) {
      visibleRef.current = false;
      cancel();
      return;
    }

    if (!visibleRef.current) {
      visibleRef.current = true;
      visualPosRef.current = session.indicatorPosition;
      setVisualPos(session.indicatorPosition);
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      visualPosRef.current = session.indicatorPosition;
      setVisualPos(session.indicatorPosition);
      cancel();
      return;
    }

    if (rafIdRef.current === null) {
      const tick = (nowMs: number) => {
        const prevMs = lastMsRef.current ?? nowMs;
        lastMsRef.current = nowMs;
        const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - prevMs) / 1000));

        const nextPos = stepExponentialGlide(
          visualPosRef.current,
          targetPosRef.current,
          dtSec,
          INDICATOR_GLIDE_TAU_SEC,
          0.003
        );
        visualPosRef.current = nextPos;
        setVisualPos(nextPos);

        rafIdRef.current = requestAnimationFrame(tick);
      };
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      // Unmount cleanup handled below
    };
  }, [session.visible, session.indicatorPosition]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  if (!session.visible) return null;

  // Brief Post-Breakaway Outcome Banner (Won / Caught / Joined)
  if (session.phase === 'outcome') {
    const isWon = session.outcome === 'won';
    const isCaught = session.outcome === 'caught';
    const borderClass = isWon
      ? 'border-emerald-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
      : isCaught
      ? 'border-[#00E5FF] bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
      : 'border-[#FFD700] bg-slate-950/68 backdrop-blur-[3px] rounded-lg';
    const titleColorClass = isWon
      ? 'text-emerald-300'
      : isCaught
      ? 'text-[#00E5FF]'
      : 'text-[#FFD700]';
    const barColorClass = isWon
      ? 'bg-emerald-400'
      : isCaught
      ? 'bg-[#00E5FF]'
      : 'bg-[#FFD700]';
    const remainingPct = Math.min(
      100,
      Math.max(0, (session.outcomeRemainingSec / BAROUDEUR_OUTCOME_BANNER_SECONDS) * 100)
    );

    return (
      <div
        data-testid="hud-baroudeur-meter"
        data-baroudeur-phase="outcome"
        data-baroudeur-outcome={session.outcome ?? 'unknown'}
        className={`pointer-events-auto w-[310px] sm:w-[345px] border ${borderClass} px-2.5 py-2 font-mono text-slate-100 shadow-xl select-none transition-colors duration-200`}
      >
        <div className="flex items-center gap-2.5 mb-1.5">
          <BaroudeurIndicatorEmblem
            direction={isWon ? 'growing' : isCaught ? 'shrinking' : 'holding'}
            isVictory={isWon}
            sizePx={34}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
              <span className="font-bold text-[#FFD700] tracking-wide">BAROUDEUR</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatBaroudeurClock(session.breakawayElapsedSec)}</span>
            </div>
            <div
              data-testid="hud-baroudeur-outcome-headline"
              className={`text-[12px] font-bold tracking-wide leading-tight truncate ${titleColorClass}`}
            >
              {session.outcomeHeadline}
            </div>
            <div className="text-[10.5px] text-slate-300 leading-tight truncate">
              {session.outcomeSubtext}
            </div>
          </div>
        </div>
        <div className="w-full h-1.5 bg-[#080C14] border border-[#2C3B59] overflow-hidden">
          <div
            className={`h-full ${barColorClass}`}
            style={{
              width: `${remainingPct}%`,
              transition: 'width 120ms linear',
            }}
          />
        </div>
      </div>
    );
  }

  // Active Baroudeur Breakaway Balance Meter
  const isGrowing = session.direction === 'growing';
  const isShrinking = session.direction === 'shrinking';

  const outerBorderClass = isGrowing
    ? 'border-emerald-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
    : isShrinking
    ? 'border-rose-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
    : 'border-[#FFD700] bg-slate-950/68 backdrop-blur-[3px] rounded-lg';

  const directionText = isGrowing
    ? 'GROWING →'
    : isShrinking
    ? '← SHRINKING'
    : 'HOLDING GAP';

  const directionColorClass = isGrowing
    ? 'text-emerald-300'
    : isShrinking
    ? 'text-rose-300'
    : 'text-[#FFD700]';

  const gapRateColorClass = isGrowing
    ? 'text-emerald-300'
    : isShrinking
    ? 'text-rose-300'
    : 'text-slate-200';

  const statusColorClass = isGrowing
    ? 'text-emerald-300'
    : isShrinking
    ? 'text-rose-300'
    : 'text-[#FFD700]';

  // Offset percentage of full track width (-41% to +41%) so the 32px emblem stays cleanly inside track borders
  const indicatorTranslatePct = visualPos * 41;
  const breakLabel = session.breakGroupSize <= 1 ? 'SOLO' : `${session.breakGroupSize}-MAN`;

  return (
    <div
      data-testid="hud-baroudeur-meter"
      data-baroudeur-phase="active"
      data-baroudeur-direction={session.direction}
      className={`pointer-events-auto w-[310px] sm:w-[345px] border ${outerBorderClass} px-2.5 py-1.5 font-mono text-slate-100 shadow-xl select-none transition-colors duration-200`}
    >
      {/* Row 1: Title · Breakaway Timer + Explicit Direction Label (zero static pills) */}
      <div className="flex items-center justify-between gap-2 border-b border-[#2C3B59] pb-1 mb-1">
        <div className="flex items-center gap-1.5 min-w-0 text-[11px]">
          <span className="font-bold text-[#FFD700] tracking-wide whitespace-nowrap">
            BAROUDEUR
          </span>
          <span aria-hidden="true" className="text-slate-500">
            ·
          </span>
          <span
            data-testid="hud-baroudeur-timer"
            className="text-slate-300 tabular-nums whitespace-nowrap"
          >
            {formatBaroudeurClock(session.breakawayElapsedSec)}
          </span>
        </div>

        <span
          data-testid="hud-baroudeur-direction"
          className={`text-[10.5px] font-bold tracking-wide whitespace-nowrap shrink-0 ${directionColorClass}`}
        >
          {directionText}
        </span>
      </div>

      {/* Row 2: Live Chaser Gap, Center Hold Anchor & 10s Rolling Gap Change Rate */}
      <div className="flex items-center justify-between gap-1 text-[10.5px] mb-1 tabular-nums">
        <span
          data-testid="hud-baroudeur-chase-gap"
          className="text-slate-300 whitespace-nowrap"
          title={`${session.chaserGroupName} (${session.chaserGroupSize} chasers behind)`}
        >
          <span className="text-rose-300 font-bold">← CHASE</span>{' '}
          <strong className="text-white">+{formatBaroudeurGapSeconds(session.gapSeconds)}</strong>
        </span>

        <span className="text-[9.5px] text-slate-400 whitespace-nowrap tracking-wide">
          HOLD GAP
        </span>

        <span
          data-testid="hud-baroudeur-gap-rate"
          className={`font-bold whitespace-nowrap ${gapRateColorClass}`}
          title="10-second rolling time-gap trend"
        >
          {formatBaroudeurGapRate(session.gapRateSecPerMin)}
        </span>
      </div>

      {/* Row 3: Arcade Balance Track with Center Equilibrium Line & Sliding Baroudeur Emblem */}
      <div
        data-testid="hud-baroudeur-track"
        className="relative w-full h-[38px] bg-[#080C14] border-2 border-[#2C3B59] overflow-hidden mb-1"
      >
        {/* Subtle left (shrinking danger) & right (growing momentum) surface washes */}
        <div
          className="absolute inset-y-0 left-0 w-1/2 pointer-events-none"
          style={{
            background:
              'linear-gradient(90deg, rgba(244,63,94,0.24) 0%, rgba(244,63,94,0.03) 85%, transparent 100%)',
          }}
        />
        <div
          className="absolute inset-y-0 right-0 w-1/2 pointer-events-none"
          style={{
            background:
              'linear-gradient(270deg, rgba(52,211,153,0.26) 0%, rgba(52,211,153,0.03) 85%, transparent 100%)',
          }}
        />

        {/* Quarter reference ticks */}
        <div className="absolute inset-y-0 left-1/4 w-px bg-[#1E293B]" />
        <div className="absolute inset-y-0 left-3/4 w-px bg-[#1E293B]" />

        {/* Subtle road baseline */}
        <div className="absolute bottom-[4px] inset-x-0 h-px bg-[#2C3B59]" />

        {/* Prominent Center Vertical Equilibrium Line */}
        <div
          data-testid="hud-baroudeur-center-line"
          className="absolute inset-y-0 left-1/2 -ml-px w-[2px] bg-[#FFD700]/90 shadow-[0_0_6px_rgba(255,215,0,0.6)] pointer-events-none"
        />
        <div className="absolute top-0 left-1/2 -ml-[3px] w-[6px] h-[3px] bg-[#FFD700] pointer-events-none" />
        <div className="absolute bottom-0 left-1/2 -ml-[3px] w-[6px] h-[3px] bg-[#FFD700] pointer-events-none" />

        {/* Sliding Baroudeur Indicator Emblem via GPU-composited transform */}
        <div
          data-testid="hud-baroudeur-indicator"
          className="absolute inset-0 flex items-center justify-center pointer-events-none will-change-transform"
          style={{
            transform: `translate3d(${indicatorTranslatePct}%, 0, 0)`,
          }}
        >
          <BaroudeurIndicatorEmblem direction={session.direction} sizePx={32} />
        </div>
      </div>

      {/* Row 4: Clean Gap-Rate Catch Countdown Guidance + Break/Chaser Group Counts */}
      <div className="flex items-center justify-between gap-2 text-[11px] leading-tight tabular-nums">
        <span
          data-testid="hud-baroudeur-callout"
          className={`font-bold tracking-wide truncate ${statusColorClass}`}
        >
          {session.statusHeadline}
        </span>

        <span
          data-testid="hud-baroudeur-counts"
          className="text-[10px] text-slate-400 whitespace-nowrap shrink-0"
        >
          {breakLabel} · {session.chaserGroupSize}↓
        </span>
      </div>
    </div>
  );
};
