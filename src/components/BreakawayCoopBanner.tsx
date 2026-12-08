/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BreakawayCoopChoice } from '../game/types.ts';
import { BreakawayCoopSessionState } from '../game/breakawayCoop.ts';

interface BreakawayCoopBannerProps {
  session: BreakawayCoopSessionState;
  onChoose: (choice: BreakawayCoopChoice) => void;
  onDismiss: () => void;
}

export const BreakawayCoopBanner: React.FC<BreakawayCoopBannerProps> = ({
  session,
  onChoose,
  onDismiss,
}) => {
  if (!session.inSmallGroup || !session.bannerVisible) {
    return null;
  }

  const harmonyColorClass =
    session.groupHarmony <= 30
      ? 'text-red-400'
      : session.groupHarmony <= 65
      ? 'text-amber-300'
      : 'text-emerald-400';

  const contextCopy = session.hasPullingDomestique
    ? 'Teammate pulling — defaulting to Sit In'
    : 'Breakaway formed — defaulting to Take Pulls';

  const remainingSec = Math.max(1, Math.ceil(session.bannerRemainingSec));

  return (
    <div
      data-testid="breakaway-coop-banner"
      className="pointer-events-auto w-[310px] sm:w-[345px] bg-slate-950/68 backdrop-blur-[3px] border border-[#FFD700]/80 rounded-lg px-2 py-1.5 font-mono text-slate-100 shadow-xl select-none transition-opacity duration-150"
    >
      {/* Header Row: Context + Harmony + Auto-hide timer + Dismiss */}
      <div className="flex items-center justify-between gap-1.5 border-b border-[#2C3B59] pb-1 mb-1 text-[10.5px] tabular-nums">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-pixel text-[9.5px] text-[#FFD700] uppercase tracking-wider whitespace-nowrap">
            Break · {session.groupSize} Riders
          </span>
          <span className="text-slate-500" aria-hidden="true">
            ·
          </span>
          <span className={`font-bold whitespace-nowrap ${harmonyColorClass}`}>
            Harmony {session.groupHarmony}%
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span className="text-[10px] text-slate-400">{remainingSec}s</span>
          <button
            type="button"
            data-testid="breakaway-dismiss-btn"
            onClick={onDismiss}
            aria-label="Keep default stance and close banner"
            title="Keep current default stance and close"
            className="text-slate-400 hover:text-white px-1 leading-none text-sm cursor-pointer"
          >
            ×
          </button>
        </div>
      </div>

      {/* Explanatory Line */}
      <div className="text-[10.5px] text-slate-300 mb-1.5 leading-snug">
        {contextCopy}:
      </div>

      {/* Two Clear Tactical Action Buttons */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          data-testid="breakaway-choose-pull"
          onClick={() => onChoose('pull')}
          title="Join the paceline rotation, receive target watts on your turns, and keep group harmony high"
          className={`px-2 py-1 border text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap flex flex-col items-center justify-center gap-0.5 ${
            session.activeChoice === 'pull'
              ? 'bg-[#00E5FF] border-white text-[#121824]'
              : 'bg-[#1A2234] border-[#2C3B59] text-slate-100 hover:border-[#00E5FF] hover:text-[#00E5FF]'
          }`}
        >
          <span>Take Pulls</span>
          <span
            className={`text-[9.5px] font-normal ${
              session.activeChoice === 'pull' ? 'text-[#121824]/80' : 'text-slate-400'
            }`}
          >
            Share turns · Harmony
          </span>
        </button>

        <button
          type="button"
          data-testid="breakaway-choose-sit-in"
          onClick={() => onChoose('sit-in')}
          title="Skip pull turns, hide pull meter, save energy — risks draining group harmony"
          className={`px-2 py-1 border text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap flex flex-col items-center justify-center gap-0.5 ${
            session.activeChoice === 'sit-in'
              ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
              : 'bg-[#1A2234] border-[#2C3B59] text-slate-100 hover:border-amber-400 hover:text-amber-300'
          }`}
        >
          <span>Sit In</span>
          <span
            className={`text-[9.5px] font-normal ${
              session.activeChoice === 'sit-in' ? 'text-[#121824]/80' : 'text-slate-400'
            }`}
          >
            Save energy · Skip turns
          </span>
        </button>
      </div>
    </div>
  );
};
