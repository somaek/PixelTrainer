/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Shield, Star } from 'lucide-react';
import type { StageJob, StageRaceTeamRole } from '../game/types.ts';

export interface CareerDsHudSnapshot {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  compliancePct: number;
  freeRoleUnlocked: boolean;
  protectedLeaderLabel: string;
}

interface CareerDsHudProps {
  snapshot: CareerDsHudSnapshot | null;
  docked?: boolean;
}

function formatStageJobShort(stageJob: StageJob): string {
  switch (stageJob) {
    case 'protect-leader':
      return 'PROTECT L1';
    case 'protect-secondary':
      return 'PROTECT L2';
    case 'protect-third':
      return 'PROTECT L3';
    default:
      return stageJob.replace(/-/g, ' ').toUpperCase();
  }
}

export const CareerDsHud: React.FC<CareerDsHudProps> = ({ snapshot, docked = false }) => {
  if (!snapshot || snapshot.role !== 'domestique') return null;

  const pct = Math.max(0, Math.min(100, Math.round(snapshot.compliancePct)));
  const barColor =
    pct >= 80 ? 'bg-emerald-400' : pct >= 55 ? 'bg-[#FFD700]' : 'bg-rose-400';

  if (docked) {
    return (
      <div
        data-testid="career-ds-hud"
        className="w-full flex flex-col gap-1.5 font-mono"
      >
        <div className="flex items-center justify-between gap-2 leading-none">
          <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#FFD700] flex items-center gap-1 truncate">
            <Shield className="w-3 h-3 shrink-0" />
            <span className="truncate">
              DOMESTIQUE · {formatStageJobShort(snapshot.stageJob)}
            </span>
          </span>
          <span
            data-testid="career-ds-compliance-pct"
            className="text-[10.5px] font-bold text-white tabular-nums shrink-0"
          >
            {pct}%
          </span>
        </div>

        <div
          className="h-2 bg-slate-900/90 border border-white/15 rounded-sm overflow-hidden"
          role="progressbar"
          aria-label="Domestique Compliance Meter"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`h-full transition-all duration-200 ${barColor}`}
            style={{ width: `${pct}%` }}
          />
        </div>

        {snapshot.freeRoleUnlocked && (
          <div
            data-testid="career-ds-free-role-badge"
            className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2 py-0.5 text-[10px] font-bold text-[#FFD700] flex items-center gap-1.5"
          >
            <Star className="w-3 h-3 shrink-0" />
            <span className="truncate">
              FREE ROLE UNLOCKED ({snapshot.protectedLeaderLabel} cracked)
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="career-ds-hud"
      className="pointer-events-none flex flex-col gap-1 font-mono w-[250px]"
    >
      <div className="bg-slate-950/78 backdrop-blur-sm border border-white/15 rounded-lg px-2.5 py-1.5 shadow-lg">
        <div className="flex items-center justify-between gap-2 text-[10px] mb-1">
          <span className="font-bold uppercase tracking-wider text-[#FFD700] flex items-center gap-1 truncate">
            <Shield className="w-3 h-3 shrink-0" />
            DOMESTIQUE · {formatStageJobShort(snapshot.stageJob)}
          </span>
          <span
            data-testid="career-ds-compliance-pct"
            className="font-bold text-white tabular-nums shrink-0"
          >
            {pct}%
          </span>
        </div>

        <div className="h-1.5 bg-slate-900/90 border border-white/15 rounded-sm overflow-hidden">
          <div
            className={`h-full transition-all duration-200 ${barColor}`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>

      {snapshot.freeRoleUnlocked && (
        <div
          data-testid="career-ds-free-role-badge"
          className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2 py-1 text-[10px] font-bold text-[#FFD700] flex items-center gap-1.5 shadow-lg"
        >
          <Star className="w-3.5 h-3.5 shrink-0" />
          <span>FREE ROLE UNLOCKED ({snapshot.protectedLeaderLabel} cracked)</span>
        </div>
      )}
    </div>
  );
};
