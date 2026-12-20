/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { AlertTriangle, Shield, Star } from 'lucide-react';
import type { StageJob, StageRaceTeamRole } from '../game/types.ts';

export interface CareerDsHudSnapshot {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  compliancePct: number;
  freeRoleUnlocked: boolean;
  wentRogue: boolean;
  rogueSeconds: number;
  protectedLeaderLabel: string;
}

interface CareerDsHudProps {
  snapshot: CareerDsHudSnapshot | null;
}

function formatRoleShort(role: StageRaceTeamRole): string {
  if (role === 'leader') return 'L1 LEADER';
  if (role === 'secondary-leader') return 'L2 CO-LEADER';
  if (role === 'third-leader') return 'L3 PROTECTED';
  return 'DOMESTIQUE';
}

export const CareerDsHud: React.FC<CareerDsHudProps> = ({ snapshot }) => {
  if (!snapshot) return null;

  const pct = Math.max(0, Math.min(100, Math.round(snapshot.compliancePct)));
  const isRogueWarning = !snapshot.freeRoleUnlocked && (snapshot.wentRogue || snapshot.rogueSeconds > 0);

  return (
    <div
      data-testid="career-ds-hud"
      className="pointer-events-none flex flex-col gap-1 font-mono w-[250px]"
    >
      <div className="bg-[#0D1320]/90 border-2 border-[#FFD700]/70 px-2.5 py-1.5 shadow-[2px_2px_0px_#070B14]">
        <div className="flex items-center justify-between gap-2 text-[10px] mb-1">
          <span className="font-pixel text-[8px] text-[#FFD700] flex items-center gap-1 truncate">
            <Shield className="w-3 h-3 shrink-0" />
            {formatRoleShort(snapshot.role)}
          </span>
          <span className="text-slate-300 uppercase font-bold truncate">
            {snapshot.stageJob.replace(/-/g, ' ')}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex-1 h-1.5 bg-[#1A2234] border border-[#2C3B59] overflow-hidden">
            <div
              className={`h-full transition-all duration-200 ${
                pct >= 80 ? 'bg-emerald-400' : pct >= 55 ? 'bg-[#FFD700]' : 'bg-red-400'
              }`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <span className="text-[10px] font-bold text-white tabular-nums w-8 text-right">
            {pct}%
          </span>
        </div>
      </div>

      {snapshot.freeRoleUnlocked && (
        <div className="bg-[#FFD700]/20 border-2 border-[#FFD700] px-2 py-1 text-[10px] font-bold text-[#FFD700] flex items-center gap-1.5 shadow-[2px_2px_0px_#070B14]">
          <Star className="w-3.5 h-3.5 shrink-0" />
          <span>FREE ROLE UNLOCKED ({snapshot.protectedLeaderLabel} cracked)</span>
        </div>
      )}

      {isRogueWarning && (
        <div
          className={`px-2 py-1 border-2 text-[10px] font-bold flex items-center gap-1.5 shadow-[2px_2px_0px_#070B14] ${
            snapshot.wentRogue
              ? 'bg-red-600/35 border-red-400 text-red-100 animate-pulse'
              : 'bg-amber-500/25 border-amber-400 text-amber-100'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {snapshot.wentRogue
              ? 'GOING ROGUE! Deliver podium or face DS penalty'
              : `OFF ORDERS (${Math.round(snapshot.rogueSeconds)}s / 30s)`}
          </span>
        </div>
      )}
    </div>
  );
};
