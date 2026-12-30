/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Flag, Target } from 'lucide-react';
import { formatShootoutBib } from '../career/teamShootout.ts';

export interface TeamShootoutHudSnapshot {
  routeName: string;
  archetypeLabel: string;
  liveRank: number;
  expectedRank: number;
  playerBibLabel: string;
  teamSize: number;
  distanceRemainingKm: number;
  baseXp: number;
}

interface TeamShootoutHudProps {
  snapshot: TeamShootoutHudSnapshot;
  smallScreenMode?: boolean;
}

export const TeamShootoutHud: React.FC<TeamShootoutHudProps> = ({
  snapshot,
  smallScreenMode = false,
}) => {
  const rankDelta = snapshot.expectedRank - snapshot.liveRank;
  const outcomeLabel =
    rankDelta > 0
      ? `Beat +${rankDelta}`
      : rankDelta < 0
      ? `Behind ${rankDelta}`
      : 'On Target';
  const outcomeClass =
    rankDelta > 0
      ? 'text-emerald-300 border-emerald-400/70 bg-emerald-500/15'
      : rankDelta < 0
      ? 'text-rose-300 border-rose-400/70 bg-rose-500/15'
      : 'text-[#FFD700] border-[#FFD700]/70 bg-[#FFD700]/15';

  return (
    <div
      data-testid="team-shootout-hud"
      className={`pointer-events-auto bg-[#121824]/95 border-2 border-rose-400/80 shadow-[3px_3px_0px_#070B14] font-mono ${
        smallScreenMode ? 'px-2 py-1.5 text-[10px]' : 'px-3 py-2 text-xs'
      }`}
    >
      <div className="flex items-center justify-between gap-3 mb-1">
        <span className="font-pixel text-[10px] text-rose-300 flex items-center gap-1 whitespace-nowrap">
          <Flag className="w-3 h-3 shrink-0" />
          TEAM SHOOTOUT
        </span>
        <span className="text-[10px] text-slate-400 whitespace-nowrap truncate max-w-[140px]">
          {snapshot.archetypeLabel}
        </span>
      </div>

      <div className="flex items-center gap-2.5 flex-wrap">
        <div className="flex items-baseline gap-1 whitespace-nowrap">
          <span className="text-[10px] text-slate-400">POS</span>
          <span className="font-bold text-white tabular-nums text-sm">
            #{snapshot.liveRank}
          </span>
          <span className="text-[10px] text-slate-500 tabular-nums">
            /{snapshot.teamSize}
          </span>
        </div>

        <span className="text-slate-600" aria-hidden="true">·</span>

        <div className="flex items-baseline gap-1 whitespace-nowrap">
          <Target className="w-3 h-3 text-rose-300 self-center" />
          <span className="text-[10px] text-slate-400">BIB</span>
          <span className="font-bold text-rose-200 tabular-nums">
            {snapshot.playerBibLabel || formatShootoutBib(snapshot.expectedRank)}
          </span>
        </div>

        <span
          className={`px-1.5 py-0.5 border text-[10px] font-bold tabular-nums whitespace-nowrap ${outcomeClass}`}
        >
          {outcomeLabel}
        </span>

        <span className="text-slate-600" aria-hidden="true">·</span>

        <span className="text-[10px] text-slate-300 tabular-nums whitespace-nowrap">
          {Math.max(0, snapshot.distanceRemainingKm).toFixed(1)} km left
        </span>
      </div>
    </div>
  );
};
