/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  CHASSE_PATATE_OUTCOME_BANNER_SECONDS,
  ChassePatateMascotMood,
  ChassePatateSessionState,
  formatChassePatateClock,
  formatChassePatateGapSeconds,
} from '../game/chassePatate.ts';
import { stepExponentialGlide } from '../game/playerPullRotation.ts';

interface ChassePatateMeterHudProps {
  session: ChassePatateSessionState;
}

const POTATO_GLIDE_TAU_SEC = 0.14;

/**
 * Hand-crafted crisp pixel-art SVG of the Chasse Patate potato mascot riding its
 * mini orange road bike in a rainbow cycling cap, with dynamic facial expression
 * and animated pedaling wheels.
 */
const PotatoCyclistSprite: React.FC<{
  mood: ChassePatateMascotMood;
  pedalPhase: number;
  showSpeedLines: boolean;
}> = ({ mood, pedalPhase, showSpeedLines }) => {
  const isPushing = mood === 'pushing' || mood === 'celebrating';
  const isSweating = mood === 'sweating' || mood === 'caught';
  // Subtle 1px vertical riding bounce synced to pedal phase
  const bobY = Math.sin(pedalPhase) > 0.35 ? -0.6 : 0;
  // Alternate spoke pixel cross vs diagonal for crisp retro wheel spin
  const spokeAlt = Math.floor(pedalPhase / (Math.PI * 0.5)) % 2 === 0;
  // Slight forward aero lean when pushing hard to bridge
  const leanDeg = mood === 'pushing' ? 4 : mood === 'sweating' ? -3 : 0;

  return (
    <svg
      viewBox="0 0 36 32"
      width={36}
      height={32}
      shapeRendering="crispEdges"
      aria-hidden="true"
      className="block overflow-visible drop-shadow-[0_2px_3px_rgba(0,0,0,0.85)]"
      style={{
        transform: `rotate(${leanDeg}deg)`,
        transition: 'transform 160ms cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      {/* Trailing retro speed streaks when pushing right */}
      {showSpeedLines && (
        <g opacity={0.9}>
          <rect x="-5" y="10" width="5" height="1" fill="#FFD700" />
          <rect x="-8" y="14" width="7" height="1" fill="#FF6B00" />
          <rect x="-4" y="19" width="4" height="1" fill="#00E5FF" />
        </g>
      )}

      {/* Ground shadow under wheels */}
      <rect x="6" y="29" width="23" height="2" fill="#000000" opacity={0.45} />

      {/* Rear Wheel */}
      <rect x="6" y="22" width="7" height="7" fill="#121824" />
      <rect x="7" y="21" width="5" height="9" fill="#121824" />
      <rect x="7" y="22" width="5" height="7" fill="#64748B" />
      <rect x="8" y="23" width="3" height="5" fill="#1E293B" />
      {spokeAlt ? (
        <>
          <rect x="9" y="23" width="1" height="5" fill="#CBD5E1" />
          <rect x="8" y="25" width="3" height="1" fill="#CBD5E1" />
        </>
      ) : (
        <>
          <rect x="8" y="24" width="1" height="1" fill="#CBD5E1" />
          <rect x="10" y="24" width="1" height="1" fill="#CBD5E1" />
          <rect x="8" y="26" width="1" height="1" fill="#CBD5E1" />
          <rect x="10" y="26" width="1" height="1" fill="#CBD5E1" />
        </>
      )}
      <rect x="9" y="25" width="1" height="1" fill="#FFD700" />

      {/* Front Wheel */}
      <rect x="22" y="22" width="7" height="7" fill="#121824" />
      <rect x="23" y="21" width="5" height="9" fill="#121824" />
      <rect x="23" y="22" width="5" height="7" fill="#64748B" />
      <rect x="24" y="23" width="3" height="5" fill="#1E293B" />
      {spokeAlt ? (
        <>
          <rect x="25" y="23" width="1" height="5" fill="#CBD5E1" />
          <rect x="24" y="25" width="3" height="1" fill="#CBD5E1" />
        </>
      ) : (
        <>
          <rect x="24" y="24" width="1" height="1" fill="#CBD5E1" />
          <rect x="26" y="24" width="1" height="1" fill="#CBD5E1" />
          <rect x="24" y="26" width="1" height="1" fill="#CBD5E1" />
          <rect x="26" y="26" width="1" height="1" fill="#CBD5E1" />
        </>
      )}
      <rect x="25" y="25" width="1" height="1" fill="#FFD700" />

      {/* Mini Orange Road Bike Frame */}
      <rect x="9" y="24" width="8" height="2" fill="#FF6B00" />
      <rect x="11" y="21" width="10" height="2" fill="#FF6B00" />
      <rect x="15" y="20" width="2" height="6" fill="#FF8C00" />
      <rect x="21" y="19" width="2" height="5" fill="#FF6B00" />
      <rect x="23" y="22" width="2" height="4" fill="#FF8C00" />
      {/* Crankset & Pedaling Foot */}
      <rect x="15" y="24" width="3" height="3" fill="#CBD5E1" />
      <rect
        x={spokeAlt ? 16 : 14}
        y={spokeAlt ? 26 : 23}
        width="2"
        height="2"
        fill="#B57533"
      />
      {/* Handlebars */}
      <rect x="20" y="17" width="6" height="2" fill="#94A3B8" />
      <rect x="24" y="17" width="2" height="3" fill="#121824" />

      {/* Potato Mascot Body + Rainbow Cycling Cap (with subtle pedal bounce) */}
      <g transform={`translate(0, ${bobY})`}>
        {/* Dark outline */}
        <rect x="10" y="7" width="13" height="14" fill="#121824" />
        <rect x="9" y="9" width="15" height="10" fill="#121824" />

        {/* Rainbow Cycling Cap */}
        <rect x="11" y="2" width="10" height="5" fill="#121824" />
        <rect x="10" y="4" width="12" height="3" fill="#121824" />
        {/* Cap Panels: Cyan, Gold, Red */}
        <rect x="11" y="3" width="3" height="3" fill="#00E5FF" />
        <rect x="14" y="3" width="4" height="3" fill="#FFD700" />
        <rect x="18" y="3" width="3" height="3" fill="#E52521" />
        {/* Cap Brim pointing forward (right) */}
        <rect x="13" y="6" width="11" height="2" fill="#121824" />
        <rect x="14" y="6" width="9" height="1" fill="#E52521" />
        <rect x="19" y="7" width="4" height="1" fill="#FF5500" />

        {/* Golden Potato Body */}
        <rect x="11" y="8" width="11" height="12" fill="#D99B52" />
        <rect x="10" y="9" width="13" height="10" fill="#D99B52" />
        {/* Warm highlight & speckles */}
        <rect x="12" y="8" width="8" height="2" fill="#EBBF82" />
        <rect x="10" y="10" width="2" height="8" fill="#B87634" />
        <rect x="11" y="18" width="11" height="2" fill="#B87634" />
        <rect x="12" y="16" width="1" height="1" fill="#A66729" />
        <rect x="20" y="17" width="1" height="1" fill="#A66729" />

        {/* Eyes */}
        <rect x="14" y="11" width="2" height="2" fill="#121824" />
        <rect x="19" y="11" width="2" height="2" fill="#121824" />
        <rect x="14" y="11" width="1" height="1" fill="#FFFFFF" />
        <rect x="19" y="11" width="1" height="1" fill="#FFFFFF" />

        {/* Dynamic Eyebrows */}
        {isPushing ? (
          <>
            <rect x="14" y="9" width="2" height="1" fill="#121824" />
            <rect x="16" y="10" width="1" height="1" fill="#121824" />
            <rect x="19" y="9" width="2" height="1" fill="#121824" />
            <rect x="18" y="10" width="1" height="1" fill="#121824" />
          </>
        ) : isSweating ? (
          <>
            <rect x="13" y="10" width="2" height="1" fill="#121824" />
            <rect x="20" y="10" width="2" height="1" fill="#121824" />
            {/* Pixel sweat drop */}
            <rect x="11" y="9" width="1" height="2" fill="#00E5FF" />
            <rect x="11" y="11" width="2" height="1" fill="#38BDF8" />
          </>
        ) : null}

        {/* Rosy Cheeks */}
        <rect x="12" y="13" width="2" height="1" fill="#F472B6" />
        <rect x="21" y="13" width="2" height="1" fill="#F472B6" />

        {/* Dynamic Mouth */}
        {isPushing ? (
          <>
            <rect x="16" y="14" width="3" height="2" fill="#121824" />
            <rect x="17" y="15" width="1" height="1" fill="#FB7185" />
          </>
        ) : isSweating ? (
          <rect x="16" y="14" width="2" height="2" fill="#121824" />
        ) : (
          <rect x="16" y="14" width="3" height="1" fill="#121824" />
        )}

        {/* Little Arms reaching to Handlebars */}
        <rect x="15" y="17" width="6" height="2" fill="#EBBF82" />
        <rect x="20" y="17" width="2" height="2" fill="#D99B52" />
        <rect x="21" y="16" width="3" height="2" fill="#D99B52" />
      </g>
    </svg>
  );
};

export const ChassePatateMeterHud: React.FC<ChassePatateMeterHudProps> = ({ session }) => {
  const [visualPos, setVisualPos] = useState<number>(session.potatoPosition);
  const [pedalPhase, setPedalPhase] = useState<number>(0);

  const visualPosRef = useRef<number>(session.potatoPosition);
  const targetPosRef = useRef<number>(session.potatoPosition);
  const moodRef = useRef<ChassePatateMascotMood>(session.mascotMood);
  const visibleRef = useRef<boolean>(session.visible);
  const rafIdRef = useRef<number | null>(null);
  const lastMsRef = useRef<number | null>(null);

  targetPosRef.current = session.potatoPosition;
  moodRef.current = session.mascotMood;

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
      visualPosRef.current = session.potatoPosition;
      setVisualPos(session.potatoPosition);
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion) {
      visualPosRef.current = session.potatoPosition;
      setVisualPos(session.potatoPosition);
      cancel();
      return;
    }

    if (rafIdRef.current === null) {
      let phaseAcc = 0;
      const tick = (nowMs: number) => {
        const prevMs = lastMsRef.current ?? nowMs;
        lastMsRef.current = nowMs;
        const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - prevMs) / 1000));

        const nextPos = stepExponentialGlide(
          visualPosRef.current,
          targetPosRef.current,
          dtSec,
          POTATO_GLIDE_TAU_SEC,
          0.003
        );
        visualPosRef.current = nextPos;
        setVisualPos(nextPos);

        // Spin wheels faster when pushing right, slower when fading left
        const cadenceRadPerSec =
          moodRef.current === 'pushing' || moodRef.current === 'celebrating'
            ? 14
            : moodRef.current === 'sweating' || moodRef.current === 'caught'
            ? 6.5
            : 10;
        phaseAcc = (phaseAcc + dtSec * cadenceRadPerSec) % (Math.PI * 2);
        setPedalPhase(phaseAcc);

        rafIdRef.current = requestAnimationFrame(tick);
      };
      rafIdRef.current = requestAnimationFrame(tick);
    }

    return () => {
      // Unmount cleanup handled below
    };
  }, [session.visible, session.potatoPosition]);

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  if (!session.visible) return null;

  // Brief Escape Outcome Banner
  if (session.phase === 'outcome') {
    const isBridged = session.outcome === 'caught-front';
    const isCaught = session.outcome === 'caught-behind';
    const borderClass = isBridged
      ? 'border-emerald-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
      : isCaught
      ? 'border-[#00E5FF] bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
      : 'border-[#FFD700] bg-slate-950/68 backdrop-blur-[3px] rounded-lg';
    const titleColorClass = isBridged
      ? 'text-emerald-300'
      : isCaught
      ? 'text-[#00E5FF]'
      : 'text-[#FFD700]';
    const barColorClass = isBridged
      ? 'bg-emerald-400'
      : isCaught
      ? 'bg-[#00E5FF]'
      : 'bg-[#FFD700]';
    const remainingPct = Math.min(
      100,
      Math.max(0, (session.outcomeRemainingSec / CHASSE_PATATE_OUTCOME_BANNER_SECONDS) * 100)
    );

    return (
      <div
        data-testid="hud-chasse-patate-meter"
        data-chasse-phase="outcome"
        data-chasse-outcome={session.outcome ?? 'unknown'}
        className={`pointer-events-auto w-[310px] sm:w-[345px] border ${borderClass} px-2.5 py-2 font-mono text-slate-100 shadow-xl select-none transition-colors duration-200`}
      >
        <div className="flex items-center gap-2.5 mb-1.5">
          <div className="shrink-0">
            <PotatoCyclistSprite
              mood={session.mascotMood}
              pedalPhase={pedalPhase}
              showSpeedLines={isBridged}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
              <span className="font-bold text-[#FFD700] tracking-wide">CHASSE PATATE</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatChassePatateClock(session.soloElapsedSec)}</span>
            </div>
            <div
              data-testid="hud-chasse-outcome-headline"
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

  // Active Chasse Patate Balance Meter
  const isBridging = session.direction === 'bridging';
  const isFading = session.direction === 'fading';

  const outerBorderClass = isBridging
    ? 'border-emerald-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
    : isFading
    ? 'border-rose-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
    : 'border-[#FFD700] bg-slate-950/68 backdrop-blur-[3px] rounded-lg';

  const directionText = isBridging
    ? 'BRIDGING →'
    : isFading
    ? '← FADING'
    : 'HOLDING EQ';

  const directionColorClass = isBridging
    ? 'text-emerald-300'
    : isFading
    ? 'text-rose-300'
    : 'text-[#FFD700]';

  const statusColorClass = isBridging
    ? session.catchFrontEtaSec !== null
      ? 'text-emerald-300'
      : 'text-amber-300'
    : isFading
    ? session.caughtByRearEtaSec !== null
      ? 'text-rose-300'
      : 'text-amber-300'
    : 'text-[#FFD700]';

  // Offset percentage of full track width (-40% to +40%) so the 36px potato mascot stays cleanly inside borders
  const potatoTranslatePct = visualPos * 40;

  return (
    <div
      data-testid="hud-chasse-patate-meter"
      data-chasse-phase="active"
      data-chasse-direction={session.direction}
      className={`pointer-events-auto w-[310px] sm:w-[345px] border ${outerBorderClass} px-2.5 py-1.5 font-mono text-slate-100 shadow-xl select-none transition-colors duration-200`}
    >
      {/* Row 1: Clean Title · Solo Timer + Explicit Direction Label (zero pills) */}
      <div className="flex items-center justify-between gap-2 border-b border-[#2C3B59] pb-1 mb-1">
        <div className="flex items-center gap-1.5 min-w-0 text-[11px]">
          <span className="font-bold text-[#FFD700] tracking-wide whitespace-nowrap">
            CHASSE PATATE
          </span>
          <span aria-hidden="true" className="text-slate-500">
            ·
          </span>
          <span
            data-testid="hud-chasse-solo-timer"
            className="text-slate-300 tabular-nums whitespace-nowrap"
          >
            {formatChassePatateClock(session.soloElapsedSec)}
          </span>
        </div>

        <span
          data-testid="hud-chasse-direction"
          className={`text-[10.5px] font-bold tracking-wide whitespace-nowrap shrink-0 ${directionColorClass}`}
        >
          {directionText}
        </span>
      </div>

      {/* Row 2: Live Gaps to Rear & Front Groups flanking Center Equilibrium Marker */}
      <div className="flex items-center justify-between gap-1 text-[10.5px] mb-1 tabular-nums">
        <span
          data-testid="hud-chasse-rear-gap"
          className="text-slate-300 whitespace-nowrap"
          title={`${session.rearGroupName} (${session.rearGroupSize} riders behind)`}
        >
          <span className="text-rose-300 font-bold">← REAR</span>{' '}
          <strong className="text-white">+{formatChassePatateGapSeconds(session.rearGapSeconds)}</strong>
        </span>

        <span className="text-[9.5px] text-slate-400 whitespace-nowrap tracking-wide">
          STAY EVEN
        </span>

        <span
          data-testid="hud-chasse-front-gap"
          className="text-slate-300 whitespace-nowrap"
          title={`${session.frontGroupName} (${session.frontGroupSize} riders ahead)`}
        >
          <strong className="text-white">-{formatChassePatateGapSeconds(session.frontGapSeconds)}</strong>{' '}
          <span className="text-emerald-300 font-bold">FRONT →</span>
        </span>
      </div>

      {/* Row 3: Arcade Balance Track with Center Equilibrium Line & Riding Potato Mascot */}
      <div
        data-testid="hud-chasse-track"
        className="relative w-full h-[38px] bg-[#080C14] border-2 border-[#2C3B59] overflow-hidden mb-1"
      >
        {/* Subtle left (caught danger) & right (bridge momentum) surface washes */}
        <div
          className="absolute inset-y-0 left-0 w-1/2 pointer-events-none"
          style={{
            background:
              'linear-gradient(90deg, rgba(244,63,94,0.22) 0%, rgba(244,63,94,0.03) 85%, transparent 100%)',
          }}
        />
        <div
          className="absolute inset-y-0 right-0 w-1/2 pointer-events-none"
          style={{
            background:
              'linear-gradient(270deg, rgba(52,211,153,0.24) 0%, rgba(52,211,153,0.03) 85%, transparent 100%)',
          }}
        />

        {/* Quarter reference ticks */}
        <div className="absolute inset-y-0 left-1/4 w-px bg-[#1E293B]" />
        <div className="absolute inset-y-0 left-3/4 w-px bg-[#1E293B]" />

        {/* Subtle road baseline under the bike tires */}
        <div className="absolute bottom-[4px] inset-x-0 h-px bg-[#2C3B59]" />

        {/* Prominent Center Vertical Equilibrium Line */}
        <div
          data-testid="hud-chasse-center-line"
          className="absolute inset-y-0 left-1/2 -ml-px w-[2px] bg-[#FFD700]/90 shadow-[0_0_6px_rgba(255,215,0,0.6)] pointer-events-none"
        />
        <div className="absolute top-0 left-1/2 -ml-[3px] w-[6px] h-[3px] bg-[#FFD700] pointer-events-none" />
        <div className="absolute bottom-0 left-1/2 -ml-[3px] w-[6px] h-[3px] bg-[#FFD700] pointer-events-none" />

        {/* Potato Mascot on Bike sliding smoothly left/right of center line via compositor transform */}
        <div
          data-testid="hud-chasse-potato"
          className="absolute inset-0 flex items-center justify-center pointer-events-none will-change-transform"
          style={{
            transform: `translate3d(${potatoTranslatePct}%, 0, 0)`,
          }}
        >
          <PotatoCyclistSprite
            mood={session.mascotMood}
            pedalPhase={pedalPhase}
            showSpeedLines={isBridging}
          />
        </div>
      </div>

      {/* Row 4: Catch Countdown / Closing Guidance Callout */}
      <div className="flex items-center justify-between gap-2 text-[11px] leading-tight tabular-nums">
        <span
          data-testid="hud-chasse-eta-callout"
          className={`font-bold tracking-wide truncate ${statusColorClass}`}
        >
          {session.statusHeadline}
        </span>

        <span className="text-[10px] text-slate-400 whitespace-nowrap shrink-0">
          {session.frontGroupSize}↑ · {session.rearGroupSize}↓
        </span>
      </div>
    </div>
  );
};
