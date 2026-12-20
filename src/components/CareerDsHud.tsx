/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Shield, Star } from 'lucide-react';
import type { DsMeterTrend } from '../career/dsExecutionGrader.ts';
import type { StageJob, StageRaceTeamRole } from '../game/types.ts';

export interface CareerDsHudSnapshot {
  role: StageRaceTeamRole;
  stageJob: StageJob;
  compliancePct: number;
  freeRoleUnlocked: boolean;
  protectedLeaderLabel: string;
  ratePerMin?: number;
  rateTrend?: DsMeterTrend;
  rateReason?: string;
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

function formatRateDisplay(ratePerMin: number, trend: DsMeterTrend): {
  label: string;
  colorClass: string;
} {
  const rounded = Math.round(ratePerMin * 10) / 10;
  const absStr = Math.abs(rounded).toFixed(1);
  if (trend === 'fast-up' || rounded >= 4.0) {
    return { label: `▲▲ +${absStr}/m`, colorClass: 'text-cyan-300' };
  }
  if (trend === 'up' || rounded > 0.05) {
    return { label: `▲ +${absStr}/m`, colorClass: 'text-emerald-300' };
  }
  if (trend === 'down' || rounded < -0.05) {
    return { label: `▼ -${absStr}/m`, colorClass: 'text-rose-400' };
  }
  return { label: '— 0.0/m', colorClass: 'text-slate-400' };
}

export const CareerDsHud: React.FC<CareerDsHudProps> = ({ snapshot, docked = false }) => {
  const [isCompact, setIsCompact] = useState(false);

  if (!snapshot || snapshot.role !== 'domestique') return null;

  const pct = Math.max(0, Math.min(100, Math.round(snapshot.compliancePct)));
  const barColor =
    pct >= 80 ? 'bg-emerald-400' : pct >= 55 ? 'bg-[#FFD700]' : 'bg-rose-400';
  const pctTextColor =
    pct >= 80 ? 'text-emerald-300' : pct >= 55 ? 'text-[#FFD700]' : 'text-rose-300';
  const ratePerMin = snapshot.ratePerMin ?? 0;
  const rateTrend: DsMeterTrend = snapshot.rateTrend ?? 'steady';
  const rateDisplay = formatRateDisplay(ratePerMin, rateTrend);
  const rateReason = snapshot.rateReason?.trim() || '';

  if (docked) {
    return (
      <div
        data-testid="career-ds-hud"
        className="w-full flex flex-col gap-1 font-mono"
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

        <div className="flex items-center justify-between gap-2 text-[9.5px] leading-none">
          <span className="text-slate-400 uppercase tracking-wider truncate">
            {rateReason || 'DOMESTIQUE METER'}
          </span>
          <span
            data-testid="career-ds-rate"
            className={`font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
          >
            {rateDisplay.label}
          </span>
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
      className="pointer-events-auto flex flex-col gap-1 font-mono w-full max-w-[304px]"
    >
      <div className="bg-slate-950/84 backdrop-blur-sm border border-white/15 rounded-lg px-2.5 py-1.5 shadow-lg">
        <div className="flex items-center justify-between gap-1.5 text-[10px]">
          <button
            type="button"
            data-testid="career-ds-hud-toggle"
            aria-expanded={!isCompact}
            aria-label={isCompact ? 'Expand DS objective card' : 'Collapse DS objective card'}
            onClick={() => setIsCompact((prev) => !prev)}
            title={isCompact ? 'Expand DS objective meter' : 'Collapse DS objective meter'}
            className="flex items-center gap-1 min-w-0 font-bold uppercase tracking-wider text-[#FFD700] hover:text-[#FFE44D] cursor-pointer text-left"
          >
            {isCompact ? (
              <ChevronRight className="w-3 h-3 shrink-0 text-slate-400" />
            ) : (
              <ChevronDown className="w-3 h-3 shrink-0 text-slate-400" />
            )}
            <Shield className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {isCompact
                ? formatStageJobShort(snapshot.stageJob)
                : `DOMESTIQUE · ${formatStageJobShort(snapshot.stageJob)}`}
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {isCompact && snapshot.freeRoleUnlocked && (
              <span
                data-testid="career-ds-free-role-badge"
                className="px-1 py-0.5 bg-[#FFD700]/20 border border-[#FFD700]/80 rounded text-[9px] font-bold text-[#FFD700]"
              >
                FREE
              </span>
            )}
            {isCompact && (
              <span
                data-testid="career-ds-rate"
                className={`text-[9.5px] font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
              >
                {rateDisplay.label}
              </span>
            )}
            <span
              data-testid="career-ds-compliance-pct"
              className={`font-bold tabular-nums shrink-0 ${isCompact ? pctTextColor : 'text-white'}`}
            >
              {pct}%
            </span>
          </div>
        </div>

        {!isCompact && (
          <>
            <div
              className="mt-1 h-1.5 bg-slate-900/90 border border-white/15 rounded-sm overflow-hidden"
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

            <div className="mt-1 flex items-center justify-between gap-2 text-[9.5px] leading-none">
              <span className="text-slate-400 uppercase tracking-wider truncate">
                {rateReason || 'DOMESTIQUE METER'}
              </span>
              <span
                data-testid="career-ds-rate"
                className={`font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
              >
                {rateDisplay.label}
              </span>
            </div>
          </>
        )}
      </div>

      {!isCompact && snapshot.freeRoleUnlocked && (
        <div
          data-testid="career-ds-free-role-badge"
          className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2 py-1 text-[10px] font-bold text-[#FFD700] flex items-center gap-1.5 shadow-lg"
        >
          <Star className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            FREE ROLE UNLOCKED ({snapshot.protectedLeaderLabel} cracked)
          </span>
        </div>
      )}
    </div>
  );
};
