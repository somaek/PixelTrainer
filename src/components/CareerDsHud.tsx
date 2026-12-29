/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Lock, Radio, Shield, Sparkles, Star } from 'lucide-react';
import type { DsMeterTrend } from '../career/dsExecutionGrader.ts';
import type { DomestiqueDsOrder } from '../game/domestiqueOrders.ts';
import type { ProtectedLeaderProximity } from '../game/hudTelemetry.ts';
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
  dsOrder?: DomestiqueDsOrder | null;
  leaderProximity?: ProtectedLeaderProximity | null;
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

function getDsRadioTone(urgency: DomestiqueDsOrder['urgency']): {
  borderClass: string;
  titleClass: string;
} {
  if (urgency === 'urgent') {
    return { borderClass: 'border-[#E52521]/80', titleClass: 'text-rose-300' };
  }
  if (urgency === 'action') {
    return { borderClass: 'border-[#FFD700]/75', titleClass: 'text-[#FFD700]' };
  }
  if (urgency === 'recover') {
    return { borderClass: 'border-[#00E5FF]/75', titleClass: 'text-[#00E5FF]' };
  }
  return { borderClass: 'border-emerald-400/75', titleClass: 'text-emerald-300' };
}

function getLeaderProximityColorClass(
  tone: ProtectedLeaderProximity['tone']
): string {
  if (tone === 'good') return 'text-emerald-300';
  if (tone === 'warn') return 'text-amber-300';
  return 'text-rose-400';
}

export const CareerDsHud: React.FC<CareerDsHudProps> = ({
  snapshot,
  dsOrder = null,
  leaderProximity = null,
  docked = false,
  smallScreenMode = false,
}) => {
  const [isCompact, setIsCompact] = useState(Boolean(smallScreenMode));

  useEffect(() => {
    setIsCompact(Boolean(smallScreenMode));
  }, [smallScreenMode]);

  const hasMeter = Boolean(snapshot && snapshot.role === 'domestique');
  const hasRadio = Boolean(dsOrder);
  const hasLeaderProximity = Boolean(leaderProximity);

  if (!hasMeter && !hasRadio && !hasLeaderProximity) return null;

  const meterSnapshot = hasMeter ? snapshot! : null;
  const dutyReleased = Boolean(meterSnapshot?.dutyReleased);
  const rawPct =
    meterSnapshot && dutyReleased && meterSnapshot.lockedScorePct != null
      ? meterSnapshot.lockedScorePct
      : (meterSnapshot?.compliancePct ?? 100);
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
  const graceSeconds = Math.max(0, Math.round(meterSnapshot?.orderGraceSeconds ?? 0));
  const graceActive =
    Boolean(meterSnapshot) &&
    graceSeconds > 0 &&
    !meterSnapshot!.freeRoleUnlocked &&
    !dutyReleased;
  const graceBlocked = graceActive && Boolean(meterSnapshot?.orderGracePenaltyBlocked);
  const ratePerMin = meterSnapshot?.ratePerMin ?? 0;
  const rateTrend: DsMeterTrend = meterSnapshot?.rateTrend ?? 'steady';
  const rateDisplay = formatRateDisplay(ratePerMin, rateTrend, graceBlocked);
  const rateReason = meterSnapshot?.rateReason?.trim() || '';
  const overtimeXp = Math.max(0, Math.round(meterSnapshot?.overtimeBonusFlexXp ?? 0));
  const overtimeTrust = Math.max(0, Math.round(meterSnapshot?.overtimeTrustBonus ?? 0));
  const overtimeEarning = dutyReleased && Boolean(meterSnapshot?.overtimeCurrentlyEarning);
  const showReleaseCountdown =
    Boolean(meterSnapshot) &&
    !dutyReleased &&
    !meterSnapshot!.freeRoleUnlocked &&
    meterSnapshot!.releaseRemainingKm != null &&
    Number.isFinite(meterSnapshot!.releaseRemainingKm);
  const releaseRemKm = showReleaseCountdown
    ? Math.max(0, meterSnapshot!.releaseRemainingKm as number)
    : 0;
  const releaseShortLabel = (meterSnapshot?.releaseShortLabel || 'RELEASE PT').toUpperCase();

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

  const radioTone = dsOrder ? getDsRadioTone(dsOrder.urgency) : null;
  const cardBorderClass = radioTone ? radioTone.borderClass : 'border-white/15';

  const renderRadioSection = (order: DomestiqueDsOrder, withDivider: boolean) => {
    const tone = getDsRadioTone(order.urgency);
    return (
      <div
        data-testid="ds-domestique-order-hud"
        data-order-id={order.id}
        data-target-role={order.targetRole}
        className={withDivider ? 'mt-2 pt-1.5 border-t border-white/10' : ''}
      >
        <div className="flex items-center justify-between gap-2 leading-snug mb-0.5">
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
            {hasMeter && (
              <>
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 shrink-0">
                  DS Radio
                </span>
                <span className="text-slate-600 text-[10px]" aria-hidden="true">
                  ·
                </span>
              </>
            )}
            <span
              data-testid="ds-domestique-role-badge"
              className={`${
                smallScreenMode ? 'text-[11.5px]' : 'text-[10px]'
              } font-bold uppercase shrink-0 ${tone.titleClass}`}
            >
              {order.roleBadge}
            </span>
            <span
              className={`text-slate-500 ${smallScreenMode ? 'text-[11.5px]' : 'text-[10px]'}`}
              aria-hidden="true"
            >
              ·
            </span>
            <span
              data-testid="ds-domestique-directive-title"
              className={`${
                smallScreenMode ? 'text-[12.5px]' : 'text-[11px]'
              } font-bold uppercase tracking-wide whitespace-normal break-words ${tone.titleClass}`}
            >
              {order.directiveTitle}
            </span>
          </div>
        </div>

        <div
          data-testid="ds-domestique-order-message"
          className={`${
            smallScreenMode ? 'text-[12px]' : 'text-[10.5px]'
          } text-slate-200 leading-snug`}
        >
          &ldquo;{order.message}&rdquo;
        </div>
      </div>
    );
  };

  const renderLeaderProximityRow = (
    proximity: ProtectedLeaderProximity,
    withTopBorder: boolean,
    compactVariant: boolean = false
  ) => {
    const gapColor = getLeaderProximityColorClass(proximity.tone);
    return (
      <div
        data-testid="career-ds-leader-gap"
        data-leader-tone={proximity.tone}
        data-leader-direction={proximity.direction}
        className={`flex items-center justify-between gap-2 leading-none tabular-nums ${
          withTopBorder ? 'mt-1.5 pt-1.5 border-t border-white/10' : ''
        } ${
          compactVariant
            ? smallScreenMode
              ? 'text-[12px]'
              : 'text-[10.5px]'
            : smallScreenMode
            ? 'text-[12px]'
            : 'text-[11px]'
        }`}
      >
        <span className="text-slate-300 uppercase tracking-wider truncate">
          <span className="text-[#FFD700] font-bold">{proximity.leaderPrefix}</span>{' '}
          <span className="font-semibold text-slate-100">{proximity.leaderName}</span>
        </span>
        <span
          data-testid="career-ds-leader-gap-value"
          className={`font-bold uppercase tracking-wide shrink-0 whitespace-nowrap ${gapColor}`}
        >
          {proximity.shortGapText}
        </span>
      </div>
    );
  };

  if (docked) {
    return (
      <div
        data-testid="career-ds-hud"
        className="w-full flex flex-col gap-1.5 font-mono"
      >
        {meterSnapshot && (
          <>
            <div className="flex items-center justify-between gap-2 leading-none">
              <span className="text-[12px] font-bold uppercase tracking-wider text-[#FFD700] flex items-center gap-1.5 truncate">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  DOMESTIQUE · {formatStageJobShort(meterSnapshot.stageJob)}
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
                title={meterSnapshot.releaseLandmarkLabel}
                className="flex items-center justify-between gap-2 text-[10.5px] leading-none text-slate-300 bg-slate-900/70 border border-white/10 rounded px-2 py-1"
              >
                <span className="truncate uppercase tracking-wider text-slate-400">
                  RELEASE ·{' '}
                  <span className="text-slate-200 font-semibold">{releaseShortLabel}</span>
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
                      : `STAY W/ ${meterSnapshot.protectedLeaderLabel.toUpperCase()} FOR BONUS`}
                  </span>
                </span>
              </div>
            )}

            {meterSnapshot.freeRoleUnlocked && !dutyReleased && (
              <div
                data-testid="career-ds-free-role-badge"
                className="bg-[#FFD700]/20 border border-[#FFD700] rounded px-2 py-0.5 text-[11.5px] font-bold text-[#FFD700] flex items-center gap-1.5"
              >
                <Star className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  FREE ROLE UNLOCKED ({meterSnapshot.protectedLeaderLabel} cracked)
                </span>
              </div>
            )}
          </>
        )}

        {leaderProximity && renderLeaderProximityRow(leaderProximity, hasMeter)}

        {dsOrder && renderRadioSection(dsOrder, hasMeter || hasLeaderProximity)}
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
        className={`bg-slate-950/84 backdrop-blur-sm border ${cardBorderClass} rounded-lg shadow-lg ${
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
            aria-label={
              isCompact
                ? 'Expand DS Radio & Domestique card'
                : 'Collapse DS Radio & Domestique card'
            }
            onClick={() => setIsCompact((prev) => !prev)}
            title={
              isCompact
                ? 'Expand DS Radio & Domestique meter'
                : 'Collapse DS Radio & Domestique meter'
            }
            className="flex items-center gap-1.5 min-w-0 font-bold uppercase tracking-wider text-[#FFD700] hover:text-[#FFE44D] cursor-pointer text-left"
          >
            {isCompact ? (
              <ChevronRight
                className={`${compactLarge ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0 text-slate-400`}
              />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-400" />
            )}
            {meterSnapshot ? (
              <Shield className={`${compactLarge ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0`} />
            ) : (
              <Radio className={`${compactLarge ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0`} />
            )}
            <span className="truncate">
              {meterSnapshot
                ? isCompact
                  ? formatStageJobShort(meterSnapshot.stageJob)
                  : `DOMESTIQUE · ${formatStageJobShort(meterSnapshot.stageJob)}`
                : isCompact
                  ? 'DS RADIO'
                  : `DS RADIO · ${dsOrder?.jobBadge ?? 'ORDER'}`}
            </span>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {meterSnapshot ? (
              <>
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
                {isCompact && !dutyReleased && meterSnapshot.freeRoleUnlocked && (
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
              </>
            ) : dsOrder ? (
              <span className="text-[10.5px] font-bold uppercase text-[#00E5FF] shrink-0">
                {dsOrder.jobBadge}
              </span>
            ) : null}
          </div>
        </div>

        {isCompact && leaderProximity && (
          <div className="pl-5">
            {renderLeaderProximityRow(leaderProximity, true, true)}
          </div>
        )}

        {isCompact && dsOrder && (
          <div
            data-testid="ds-domestique-order-hud"
            data-order-id={dsOrder.id}
            data-target-role={dsOrder.targetRole}
            className="mt-1 pl-5 flex items-baseline gap-1.5 leading-snug"
          >
            <span className="text-[10px] font-bold uppercase text-slate-400 shrink-0">DS:</span>
            <span
              data-testid="ds-domestique-directive-title"
              className={`${
                compactLarge ? 'text-[12.5px]' : 'text-[10.5px]'
              } font-bold uppercase whitespace-normal break-words ${radioTone?.titleClass ?? 'text-slate-200'}`}
            >
              {dsOrder.directiveTitle}
            </span>
          </div>
        )}

        {!isCompact && (
          <>
            {meterSnapshot && (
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
                    title={meterSnapshot.releaseLandmarkLabel}
                    className="mt-1.5 flex items-center justify-between gap-2 text-[10.5px] leading-none text-slate-300 pt-1.5 border-t border-white/10"
                  >
                    <span className="truncate uppercase tracking-wider text-slate-400">
                      RELEASE ·{' '}
                      <span className="text-slate-200 font-semibold">{releaseShortLabel}</span>
                    </span>
                    <span className="font-bold text-cyan-300 tabular-nums shrink-0">
                      {releaseRemKm.toFixed(1)} KM
                    </span>
                  </div>
                )}

                {dutyReleased && (
                  <div
                    data-testid="career-ds-overtime-badge"
                    className={`mt-1.5 pt-1.5 border-t border-white/10 text-[11px] font-bold flex items-center gap-1.5 ${
                      overtimeEarning ? 'text-cyan-200' : 'text-emerald-200'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      {overtimeXp > 0 || overtimeTrust > 0
                        ? `OVERTIME +${overtimeXp} FLEX XP${overtimeTrust > 0 ? ` · +${overtimeTrust} TRUST` : ''}`
                        : `STAY W/ ${meterSnapshot.protectedLeaderLabel.toUpperCase()} FOR BONUS`}
                    </span>
                  </div>
                )}

                {!dutyReleased && meterSnapshot.freeRoleUnlocked && (
                  <div
                    data-testid="career-ds-free-role-badge"
                    className="mt-1.5 pt-1.5 border-t border-white/10 text-[11.5px] font-bold text-[#FFD700] flex items-center gap-1.5"
                  >
                    <Star className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      FREE ROLE UNLOCKED ({meterSnapshot.protectedLeaderLabel} cracked)
                    </span>
                  </div>
                )}
              </>
            )}

            {leaderProximity && renderLeaderProximityRow(leaderProximity, hasMeter)}

            {dsOrder && renderRadioSection(dsOrder, hasMeter || hasLeaderProximity)}
          </>
        )}
      </div>
    </div>
  );
};
