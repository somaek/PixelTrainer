/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Lock, Shield, Sparkles, Star } from 'lucide-react';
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
  orderGraceSeconds?: number;
  orderGracePenaltyBlocked?: boolean;
  releaseDistanceKm?: number | null;
  releaseRemainingKm?: number | null;
  releaseLandmarkLabel?: string;
  releaseShortLabel?: string;
  dutyReleased?: boolean;
  lockedScorePct?: number | null;
  overtimeBonusFlexXp?: number;
  overtimeTrustBonus?: number;
  overtimeCurrentlyEarning?: boolean;
  protectedLeaderTargetRank?: number;
}

interface CareerDsHudProps {
  snapshot: CareerDsHudSnapshot | null;
  docked?: boolean;
  smallScreenMode?: boolean;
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

function formatRateDisplay(
  ratePerMin: number,
  trend: DsMeterTrend,
  graceBlocked: boolean
): {
  label: string;
  colorClass: string;
} {
  if (graceBlocked) {
    return { label: '— 0.0/m', colorClass: 'text-amber-300' };
  }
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

export const CareerDsHud: React.FC<CareerDsHudProps> = ({
  snapshot,
  docked = false,
  smallScreenMode = false,
}) => {
  const [isCompact, setIsCompact] = useState(Boolean(smallScreenMode));

  useEffect(() => {
    setIsCompact(Boolean(smallScreenMode));
  }, [smallScreenMode]);

  if (!snapshot || snapshot.role !== 'domestique') return null;

  const dutyReleased = Boolean(snapshot.dutyReleased);
  const rawPct =
    dutyReleased && snapshot.lockedScorePct != null
      ? snapshot.lockedScorePct
      : snapshot.compliancePct;
  const pct = Math.max(0, Math.min(100, Math.round(rawPct)));
  const barColor = dutyReleased
    ? 'bg-emerald-400'
    : pct >= 80
      ? 'bg-emerald-400'
      : pct >= 55
        ? 'bg-[#FFD700]'
        : 'bg-rose-400';
  const pctTextColor = dutyReleased
    ? 'text-emerald-300'
    : pct >= 80
      ? 'text-emerald-300'
      : pct >= 55
        ? 'text-[#FFD700]'
        : 'text-rose-300';
  const graceSeconds = Math.max(0, Math.round(snapshot.orderGraceSeconds ?? 0));
  const graceActive = graceSeconds > 0 && !snapshot.freeRoleUnlocked && !dutyReleased;
  const graceBlocked = graceActive && Boolean(snapshot.orderGracePenaltyBlocked);
  const ratePerMin = snapshot.ratePerMin ?? 0;
  const rateTrend: DsMeterTrend = snapshot.rateTrend ?? 'steady';
  const rateDisplay = formatRateDisplay(ratePerMin, rateTrend, graceBlocked);
  const rateReason = snapshot.rateReason?.trim() || '';
  const overtimeXp = Math.max(0, Math.round(snapshot.overtimeBonusFlexXp ?? 0));
  const overtimeTrust = Math.max(0, Math.round(snapshot.overtimeTrustBonus ?? 0));
  const overtimeEarning = dutyReleased && Boolean(snapshot.overtimeCurrentlyEarning);
  const showReleaseCountdown =
    !dutyReleased &&
    !snapshot.freeRoleUnlocked &&
    snapshot.releaseRemainingKm != null &&
    Number.isFinite(snapshot.releaseRemainingKm);
  const releaseRemKm = showReleaseCountdown
    ? Math.max(0, snapshot.releaseRemainingKm as number)
    : 0;
  const releaseShortLabel = (snapshot.releaseShortLabel || 'RELEASE PT').toUpperCase();

  const statusLabel = dutyReleased
    ? overtimeEarning
      ? 'OVERTIME · EARNING BONUS'
      : 'DUTY COMPLETE · LOCKED'
    : graceBlocked
      ? `GRACE · ${rateReason || 'REPOSITIONING'}`
      : rateReason || 'DOMESTIQUE METER';
  const graceBadgeClass = graceBlocked
    ? 'px-1.5 py-0.5 bg-amber-400/15 border border-amber-400/60 rounded text-[10.5px] font-bold text-amber-300 tabular-nums shrink-0'
    : 'px-1.5 py-0.5 bg-cyan-400/10 border border-cyan-400/40 rounded text-[10.5px] font-bold text-cyan-200 tabular-nums shrink-0';

  if (docked) {
    return (
      <div
        data-testid="career-ds-hud"
        className="w-full flex flex-col gap-1.5 font-mono"
      >
        <div className="flex items-center justify-between gap-2 leading-none">
          <span className="text-[12px] font-bold uppercase tracking-wider text-[#FFD700] flex items-center gap-1.5 truncate">
            <Shield className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              DOMESTIQUE · {formatStageJobShort(snapshot.stageJob)}
            </span>
          </span>
          <span
            data-testid="career-ds-compliance-pct"
            className={`text-[12.5px] font-bold tabular-nums shrink-0 flex items-center gap-1 ${
              dutyReleased ? 'text-emerald-300' : 'text-white'
            }`}
          >
            {dutyReleased && <Lock className="w-3 h-3 shrink-0" />}
            {pct}%
          </span>
        </div>

        <div
          className="h-2.5 bg-slate-900/90 border border-white/15 rounded-sm overflow-hidden"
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

        <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
          <span
            data-testid="career-ds-reason"
            className={`uppercase tracking-wider truncate ${
              dutyReleased
                ? overtimeEarning
                  ? 'text-cyan-300 font-semibold'
                  : 'text-emerald-300 font-semibold'
                : graceBlocked
                  ? 'text-amber-300 font-semibold'
                  : 'text-slate-300'
            }`}
          >
            {statusLabel}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {graceActive && (
              <span
                data-testid="career-ds-grace-badge"
                className={graceBadgeClass}
                title="Order transition grace period active — point deductions paused"
              >
                GRACE {graceSeconds}s
              </span>
            )}
            {dutyReleased ? (
              <span
                data-testid="career-ds-locked-badge"
                className="px-1.5 py-0.5 bg-emerald-400/15 border border-emerald-400/60 rounded text-[10.5px] font-bold text-emerald-300 tabular-nums shrink-0"
              >
                LOCKED
              </span>
            ) : (
              <span
                data-testid="career-ds-rate"
                className={`font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
              >
                {rateDisplay.label}
              </span>
            )}
          </div>
        </div>

        {showReleaseCountdown && (
          <div
            data-testid="career-ds-release-countdown"
            title={snapshot.releaseLandmarkLabel}
            className="flex items-center justify-between gap-2 text-[10.5px] leading-none text-slate-300 bg-slate-900/70 border border-white/10 rounded px-2 py-1"
          >
            <span className="truncate uppercase tracking-wider text-slate-400">
              RELEASE · <span className="text-slate-200 font-semibold">{releaseShortLabel}</span>
            </span>
            <span className="font-bold text-cyan-300 tabular-nums shrink-0">
              {releaseRemKm.toFixed(1)} KM
            </span>
          </div>
        )}

        {dutyReleased && (
          <div
            data-testid="career-ds-overtime-badge"
            className={`rounded px-2 py-1 text-[11px] font-bold flex items-center justify-between gap-2 border ${
              overtimeEarning
                ? 'bg-cyan-400/15 border-cyan-400/70 text-cyan-200'
                : 'bg-emerald-400/10 border-emerald-400/40 text-emerald-200'
            }`}
          >
            <span className="flex items-center gap-1.5 truncate">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {overtimeXp > 0 || overtimeTrust > 0
                  ? `OVERTIME +${overtimeXp} FLEX XP${overtimeTrust > 0 ? ` · +${overtimeTrust} TRUST` : ''}`
                  : `STAY W/ ${snapshot.protectedLeaderLabel.toUpperCase()} FOR BONUS`}
              </span>
            </span>
          </div>
        )}

        {snapshot.freeRoleUnlocked && !dutyReleased && (
          <div
            data-testid="career-ds-free-role-badge"
            className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2 py-0.5 text-[11.5px] font-bold text-[#FFD700] flex items-center gap-1.5"
          >
            <Star className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              FREE ROLE UNLOCKED ({snapshot.protectedLeaderLabel} cracked)
            </span>
          </div>
        )}
      </div>
    );
  }

  const compactLarge = isCompact && smallScreenMode;

  return (
    <div
      data-testid="career-ds-hud"
      className="pointer-events-auto flex flex-col gap-1.5 font-mono w-full max-w-[304px]"
    >
      <div
        className={`bg-slate-950/84 backdrop-blur-sm border border-white/15 rounded-lg shadow-lg ${
          compactLarge ? 'px-3.5 py-2.5' : 'px-3 py-2'
        }`}
      >
        <div
          className={`flex items-center justify-between gap-2 ${
            compactLarge ? 'text-[14px]' : 'text-[12.5px]'
          }`}
        >
          <button
            type="button"
            data-testid="career-ds-hud-toggle"
            aria-expanded={!isCompact}
            aria-label={isCompact ? 'Expand DS objective card' : 'Collapse DS objective card'}
            onClick={() => setIsCompact((prev) => !prev)}
            title={isCompact ? 'Expand DS objective meter' : 'Collapse DS objective meter'}
            className="flex items-center gap-1.5 min-w-0 font-bold uppercase tracking-wider text-[#FFD700] hover:text-[#FFE44D] cursor-pointer text-left"
          >
            {isCompact ? (
              <ChevronRight
                className={`${compactLarge ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0 text-slate-400`}
              />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" />
            )}
            <Shield className={`${compactLarge ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0`} />
            <span className="truncate">
              {isCompact
                ? formatStageJobShort(snapshot.stageJob)
                : `DOMESTIQUE · ${formatStageJobShort(snapshot.stageJob)}`}
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {isCompact && dutyReleased && (
              <span
                data-testid="career-ds-locked-badge"
                className={`px-1.5 py-0.5 bg-emerald-400/15 border border-emerald-400/70 rounded font-bold text-emerald-300 tabular-nums ${
                  compactLarge ? 'text-[11.5px]' : 'text-[10.5px]'
                }`}
              >
                {overtimeXp > 0 ? `+${overtimeXp}XP` : 'LOCKED'}
              </span>
            )}
            {isCompact && !dutyReleased && snapshot.freeRoleUnlocked && (
              <span
                data-testid="career-ds-free-role-badge"
                className={`px-1.5 py-0.5 bg-[#FFD700]/20 border border-[#FFD700]/80 rounded font-bold text-[#FFD700] ${
                  compactLarge ? 'text-[11.5px]' : 'text-[10.5px]'
                }`}
              >
                FREE
              </span>
            )}
            {isCompact && graceActive && (
              <span
                data-testid="career-ds-grace-badge"
                className={graceBadgeClass}
                title="Order transition grace period active — point deductions paused"
              >
                GRACE {graceSeconds}s
              </span>
            )}
            {isCompact && !dutyReleased && (
              <span
                data-testid="career-ds-rate"
                className={`${
                  compactLarge ? 'text-[12.5px]' : 'text-[11.5px]'
                } font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
              >
                {rateDisplay.label}
              </span>
            )}
            <span
              data-testid="career-ds-compliance-pct"
              className={`font-bold tabular-nums shrink-0 flex items-center gap-1 ${
                isCompact ? pctTextColor : dutyReleased ? 'text-emerald-300' : 'text-white'
              }`}
            >
              {dutyReleased && <Lock className="w-3 h-3 shrink-0" />}
              {pct}%
            </span>
          </div>
        </div>

        {!isCompact && (
          <>
            <div
              className="mt-1.5 h-2.5 bg-slate-900/90 border border-white/15 rounded-sm overflow-hidden"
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

            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px] leading-none">
              <span
                data-testid="career-ds-reason"
                className={`uppercase tracking-wider truncate ${
                  dutyReleased
                    ? overtimeEarning
                      ? 'text-cyan-300 font-semibold'
                      : 'text-emerald-300 font-semibold'
                    : graceBlocked
                      ? 'text-amber-300 font-semibold'
                      : 'text-slate-300'
                }`}
              >
                {statusLabel}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                {graceActive && (
                  <span
                    data-testid="career-ds-grace-badge"
                    className={graceBadgeClass}
                    title="Order transition grace period active — point deductions paused"
                  >
                    GRACE {graceSeconds}s
                  </span>
                )}
                {dutyReleased ? (
                  <span
                    data-testid="career-ds-locked-badge"
                    className="px-1.5 py-0.5 bg-emerald-400/15 border border-emerald-400/60 rounded text-[10.5px] font-bold text-emerald-300 tabular-nums shrink-0"
                  >
                    LOCKED
                  </span>
                ) : (
                  <span
                    data-testid="career-ds-rate"
                    className={`font-bold tabular-nums shrink-0 ${rateDisplay.colorClass}`}
                  >
                    {rateDisplay.label}
                  </span>
                )}
              </div>
            </div>

            {showReleaseCountdown && (
              <div
                data-testid="career-ds-release-countdown"
                title={snapshot.releaseLandmarkLabel}
                className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] leading-none text-slate-300 bg-slate-900/75 border border-white/10 rounded px-2 py-1"
              >
                <span className="truncate uppercase tracking-wider text-slate-400">
                  RELEASE · <span className="text-slate-200 font-semibold">{releaseShortLabel}</span>
                </span>
                <span className="font-bold text-cyan-300 tabular-nums shrink-0">
                  {releaseRemKm.toFixed(1)} KM
                </span>
              </div>
            )}
          </>
        )}
      </div>

      {!isCompact && dutyReleased && (
        <div
          data-testid="career-ds-overtime-badge"
          className={`rounded px-2.5 py-1 text-[11px] font-bold flex items-center gap-1.5 shadow-lg border ${
            overtimeEarning
              ? 'bg-cyan-400/15 border-cyan-400/80 text-cyan-200'
              : 'bg-emerald-400/12 border-emerald-400/50 text-emerald-200'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {overtimeXp > 0 || overtimeTrust > 0
              ? `OVERTIME +${overtimeXp} FLEX XP${overtimeTrust > 0 ? ` · +${overtimeTrust} TRUST` : ''}`
              : `STAY W/ ${snapshot.protectedLeaderLabel.toUpperCase()} FOR BONUS`}
          </span>
        </div>
      )}

      {!isCompact && !dutyReleased && snapshot.freeRoleUnlocked && (
        <div
          data-testid="career-ds-free-role-badge"
          className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2.5 py-1 text-[11.5px] font-bold text-[#FFD700] flex items-center gap-1.5 shadow-lg"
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
