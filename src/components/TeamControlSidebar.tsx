/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { GroupChaingangState, RiderState } from '../game/types.ts';
import { getRiderLastName } from '../game/riderNames.ts';
import { getStageJobShortTag } from '../game/stageTactics.ts';
import { DomestiqueDsOrder } from '../game/domestiqueOrders.ts';
import { STAGE_RACE_JERSEY_META, getStageRaceJerseyTooltip } from '../game/stageRace.ts';

import {
  GROUP_RIDE_PULL_DURATION_SEC,
  formatGroupRidePullDuration,
} from '../game/groupRide.ts';
import {
  isChaingangField,
  isChaingangRegroupMode,
  isTrainingPacelineState,
} from '../game/chaingang.ts';
import { PlayerPullMeterState } from '../game/playerPullRotation.ts';
import type { EscortFormationMode } from '../career/workoutEscortController.ts';

interface TeamControlSidebarProps {
  riders: RiderState[];
  teamRiders: RiderState[];
  activeRiderId: string;
  fallbackRealWatts?: number;
  pullDurationSec?: number;
  domestiqueDsOrder?: DomestiqueDsOrder | null;
  pullMeterState?: PlayerPullMeterState | null;
  chaingangState?: GroupChaingangState | null;
  careerAdaptiveMode?: 'bot-erg' | 'companion-escort' | null;
  escortFormationMode?: EscortFormationMode | null;
  bottomOffsetPx?: number;
  embedded?: boolean;
  smallScreenMode?: boolean;
  onSelectControlRider: (riderId: string) => void;
}

const ROLE_ORDER: Record<string, number> = {
  leader: 0,
  'secondary-leader': 1,
  'third-leader': 2,
  domestique: 3,
};

function formatCompactRole(rider: RiderState): string {
  if (rider.teamRole === 'leader') return 'L1';
  if (rider.teamRole === 'secondary-leader') return 'L2';
  if (rider.teamRole === 'third-leader') return 'L3';
  return 'DOM';
}

export const TeamControlSidebar: React.FC<TeamControlSidebarProps> = ({
  riders,
  teamRiders,
  activeRiderId,
  fallbackRealWatts = 0,
  pullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
  domestiqueDsOrder = null,
  pullMeterState = null,
  chaingangState = null,
  careerAdaptiveMode = null,
  escortFormationMode = null,
  bottomOffsetPx = 142,
  embedded = false,
  smallScreenMode = false,
  onSelectControlRider,
}) => {
  const [isHidden, setIsHidden] = useState(Boolean(smallScreenMode));
  const [isDsRadioCollapsed, setIsDsRadioCollapsed] = useState(Boolean(smallScreenMode));

  useEffect(() => {
    setIsHidden(Boolean(smallScreenMode));
    setIsDsRadioCollapsed(Boolean(smallScreenMode));
  }, [smallScreenMode]);

  const rankMap = useMemo(() => {
    const sorted = [...riders].sort((a, b) => {
      if (a.hasFinished && b.hasFinished) {
        return (a.finishRank || 999) - (b.finishRank || 999);
      }
      if (a.hasFinished) return -1;
      if (b.hasFinished) return 1;
      return b.distance - a.distance;
    });
    const map = new Map<string, number>();
    sorted.forEach((r, idx) => map.set(r.id, idx + 1));
    return map;
  }, [riders]);

  const regroupOrderIndexMap = useMemo(() => {
    if (!isChaingangRegroupMode(chaingangState) || !chaingangState?.regroupOrderIds?.length) {
      return null;
    }
    const map = new Map<string, number>();
    chaingangState.regroupOrderIds.forEach((id, idx) => map.set(id, idx));
    return map;
  }, [chaingangState]);

  // Deterministic squad sort: during Chaingang Regroup sort front-to-back in current road order; otherwise Player/L1 -> L2 -> L3 -> DOM
  const orderedSquad = useMemo(() => {
    const base = teamRiders.length > 0 ? teamRiders : riders.filter((r) => r.isPlayer);
    if (regroupOrderIndexMap) {
      return [...base].sort((a, b) => {
        const ia = regroupOrderIndexMap.get(a.id) ?? 999;
        const ib = regroupOrderIndexMap.get(b.id) ?? 999;
        if (ia !== ib) return ia - ib;
        return a.bib - b.bib;
      });
    }
    return [...base].sort((a, b) => {
      if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
      const ra = ROLE_ORDER[a.teamRole || 'domestique'] ?? 3;
      const rb = ROLE_ORDER[b.teamRole || 'domestique'] ?? 3;
      if (ra !== rb) return ra - rb;
      return a.bib - b.bib;
    });
  }, [teamRiders, riders, regroupOrderIndexMap]);

  if (orderedSquad.length === 0) return null;

  const teamTitle = orderedSquad[0]?.team || 'Squad';
  const isGroupRide = orderedSquad.some((r) => r.raceMode === 'group-ride');
  const isConveyor = isGroupRide && isChaingangField(orderedSquad);
  const isPacelineConveyor = isConveyor && isTrainingPacelineState(chaingangState);
  const isChaingang = isConveyor && !isPacelineConveyor;
  const isChaingangRegroup = isChaingang && isChaingangRegroupMode(chaingangState);
  const regroupTargetAheadId = isChaingangRegroup
    ? chaingangState?.playerRegroupStatus?.aheadRiderId ?? null
    : null;
  const slimWidthClass = embedded
    ? 'w-full'
    : 'w-[224px] sm:w-[234px] max-w-[calc(46vw-12px)]';

  const renderDsOrderBanner = (order: DomestiqueDsOrder) => {
    const borderClass =
      order.urgency === 'urgent'
        ? 'border-[#E52521]/80'
        : order.urgency === 'action'
        ? 'border-[#FFD700]/80'
        : order.urgency === 'recover'
        ? 'border-[#00E5FF]/80'
        : 'border-emerald-400/80';

    const titleClass =
      order.urgency === 'urgent'
        ? 'text-rose-300'
        : order.urgency === 'action'
        ? 'text-[#FFD700]'
        : order.urgency === 'recover'
        ? 'text-[#00E5FF]'
        : 'text-emerald-300';

    if (isDsRadioCollapsed) {
      return (
        <button
          type="button"
          data-testid="ds-domestique-order-hud"
          data-order-id={order.id}
          data-target-role={order.targetRole}
          aria-expanded={false}
          title="Expand DS Radio order"
          onClick={() => setIsDsRadioCollapsed(false)}
          className={`w-full bg-slate-950/84 hover:bg-slate-900/90 backdrop-blur-sm border ${borderClass} rounded-lg ${
            smallScreenMode ? 'px-2.5 py-1.5' : 'px-2 py-1'
          } text-slate-100 font-mono shadow-lg pointer-events-auto cursor-pointer flex flex-col gap-0.5 text-left transition-colors`}
        >
          <span
            className={`w-full flex items-center justify-between gap-1.5 ${
              smallScreenMode ? 'text-[12px]' : 'text-[10.5px]'
            }`}
          >
            <span className="flex items-center gap-1 min-w-0">
              <span className="text-slate-400 shrink-0" aria-hidden="true">▸</span>
              <span className="font-bold uppercase text-[#FFD700] shrink-0">DS</span>
            </span>
            <span
              className={`${
                smallScreenMode ? 'text-[11.5px]' : 'text-[9.5px]'
              } text-[#00E5FF] font-bold uppercase shrink-0`}
            >
              {order.jobBadge}
            </span>
          </span>
          <span
            data-testid="ds-domestique-directive-title"
            className={`${
              smallScreenMode ? 'text-[13px]' : 'text-[11px]'
            } font-bold uppercase leading-snug whitespace-normal break-words pl-3.5 ${titleClass}`}
          >
            {order.directiveTitle}
          </span>
        </button>
      );
    }

    return (
      <div
        data-testid="ds-domestique-order-hud"
        data-order-id={order.id}
        data-target-role={order.targetRole}
        className={`w-full bg-slate-950/80 backdrop-blur-sm border ${borderClass} rounded-lg ${
          smallScreenMode ? 'px-2.5 py-2' : 'px-2 py-1.5'
        } text-slate-100 font-mono shadow-lg pointer-events-auto`}
      >
        <button
          type="button"
          data-testid="ds-domestique-order-toggle"
          aria-expanded={true}
          title="Collapse DS Radio order"
          onClick={() => setIsDsRadioCollapsed(true)}
          className={`w-full flex items-center justify-between gap-1.5 border-b border-white/10 pb-0.5 mb-1 ${
            smallScreenMode ? 'text-[11.5px]' : 'text-[10px]'
          } cursor-pointer text-left hover:opacity-90`}
        >
          <span className="font-bold uppercase tracking-wider text-[#FFD700] whitespace-nowrap flex items-center gap-1">
            <span className="text-slate-400" aria-hidden="true">▾</span>
            <span>DS Radio</span>
          </span>
          <span className="text-[#00E5FF] font-bold uppercase truncate">
            {order.jobBadge}
          </span>
        </button>

        <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-snug mb-0.5">
          <span
            data-testid="ds-domestique-role-badge"
            className={`${
              smallScreenMode ? 'text-[11.5px]' : 'text-[10px]'
            } font-bold uppercase shrink-0 ${titleClass}`}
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
              smallScreenMode ? 'text-[13px]' : 'text-[11px]'
            } font-bold uppercase tracking-wide whitespace-normal break-words ${titleClass}`}
          >
            {order.directiveTitle}
          </span>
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

  if (isHidden) {
    return (
      <div
        className={
          embedded
            ? 'mt-auto shrink-0 w-full flex flex-col items-start gap-1.5 select-none pointer-events-none'
            : 'absolute left-2.5 z-20 flex flex-col items-start gap-1.5 select-none pointer-events-none'
        }
        style={embedded ? undefined : { bottom: `${bottomOffsetPx}px` }}
      >
        {domestiqueDsOrder && !isGroupRide && (
          <div className={slimWidthClass}>{renderDsOrderBanner(domestiqueDsOrder)}</div>
        )}
        <button
          type="button"
          data-testid="show-teammates-hud-btn"
          aria-label="Show squad HUD"
          onClick={() => setIsHidden(false)}
          title="Show squad HUD"
          className={`pointer-events-auto flex items-center gap-1.5 bg-slate-950/78 backdrop-blur-sm hover:bg-slate-900/85 border border-white/15 hover:border-[#FFD700] rounded-lg text-[#FFD700] font-mono font-bold shadow-lg cursor-pointer whitespace-nowrap select-none transition-colors ${
            smallScreenMode ? 'px-2.5 py-1.5 text-[13px]' : 'px-2 py-1 text-[11px]'
          }`}
        >
          <span
            className={`${
              smallScreenMode ? 'w-2.5 h-2.5' : 'w-2 h-2'
            } border border-white/70 shrink-0`}
            style={{ backgroundColor: orderedSquad[0]?.jerseyColor || '#FFD700' }}
          />
          <span>{isGroupRide ? 'Group' : 'Squad'} ({orderedSquad.length})</span>
          <span className={`${smallScreenMode ? 'text-[11px]' : 'text-[9.5px]'} text-[#00E5FF]`}>
            ▲
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={
        embedded
          ? `mt-auto shrink-0 ${slimWidthClass} flex flex-col gap-1.5 select-none pointer-events-none`
          : `absolute left-2.5 z-20 ${slimWidthClass} flex flex-col gap-1.5 select-none pointer-events-none`
      }
      style={embedded ? undefined : { bottom: `${bottomOffsetPx}px` }}
    >
      {domestiqueDsOrder && !isGroupRide && renderDsOrderBanner(domestiqueDsOrder)}

      <div
        data-testid="hud-teammates-grid"
        aria-label="Squad Teammates Panel"
        className="w-full bg-slate-950/78 backdrop-blur-sm border border-white/15 rounded-lg px-2 py-1.5 text-slate-100 font-mono shadow-lg pointer-events-auto"
      >
        {/* Slim single-line header */}
        <button
          type="button"
          data-testid="toggle-teammates-hud-btn"
          aria-label="Hide squad HUD"
          onClick={() => setIsHidden(true)}
          title="Click to collapse squad list"
          className="w-full flex items-center justify-between gap-1.5 border-b border-white/10 pb-1 mb-0.5 text-left cursor-pointer group hover:border-[#00E5FF]/50 transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-2 h-2 border border-white/70 shrink-0"
              style={{ backgroundColor: orderedSquad[0]?.jerseyColor || '#FFD700' }}
            />
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#FFD700] group-hover:text-[#FFE44D] truncate">
              {teamTitle}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 text-[10px] tabular-nums">
            <span className="text-slate-400">
              {careerAdaptiveMode
                ? `${orderedSquad.length}`
                : isChaingangRegroup
                ? `${orderedSquad.length} · SINGLE FILE`
                : isChaingang
                ? `${orderedSquad.length} · 2-LANE`
                : isGroupRide
                ? `${orderedSquad.length} · ${formatGroupRidePullDuration(pullDurationSec)}`
                : `${orderedSquad.length}`}
            </span>
            <span className="text-slate-400 group-hover:text-[#FFD700] font-bold">▼</span>
          </div>
        </button>

        {/* Single-column vertical rider rows — zero nested card borders, minimal whitespace */}
        <div
          className={`flex flex-col divide-y divide-white/8 ${
            orderedSquad.length > 5 ? 'max-h-[210px] overflow-y-auto cp-scrollbar pr-0.5' : ''
          }`}
        >
          {orderedSquad.map((r) => {
            const isPlayerRider = r.isPlayer;
            const isTrainerRider = Boolean(r.isPlayer && r.isTrainerControlled);
            const isCameraFocused = r.id === activeRiderId;
            const rank = rankMap.get(r.id) ?? 1;
            const surname = getRiderLastName(r.name);
            const roleShort = formatCompactRole(r);
            const jobTag = getStageJobShortTag(r.stageJob);
            const regroupSlotIdx = regroupOrderIndexMap?.get(r.id);
            const isRegroupTargetWheel = Boolean(
              regroupTargetAheadId && r.id === regroupTargetAheadId
            );

            const conveyorPhaseLabel =
              isConveyor && r.chaingangPhase
                ? isPacelineConveyor
                  ? r.chaingangPhase === 'ADVANCING'
                    ? (r.chaingangSlot ?? 99) === 0
                      ? 'PULL'
                      : 'DRAFT'
                    : r.chaingangPhase === 'CROSSING_TOP'
                    ? 'ROT'
                    : 'REC'
                  : r.chaingangPhase === 'REGROUP'
                  ? regroupSlotIdx !== undefined
                    ? isRegroupTargetWheel
                      ? `WHEEL #${regroupSlotIdx + 1}`
                      : regroupSlotIdx === 0
                      ? 'LEAD #1'
                      : `R#${regroupSlotIdx + 1}`
                    : 'REG'
                  : r.chaingangPhase === 'ADVANCING'
                  ? 'ADV'
                  : r.chaingangPhase === 'CROSSING_TOP'
                  ? 'TOP'
                  : r.chaingangPhase === 'RECOVERING'
                  ? 'REC'
                  : 'BOT'
                : null;

            const trainingPhaseLabel = r.hasFinished
              ? 'DONE'
              : conveyorPhaseLabel
              ? conveyorPhaseLabel
              : r.pacelinePhase === 'pulling'
              ? 'PULL'
              : r.pacelinePhase === 'rotating-off'
              ? 'ROT'
              : 'DRAFT';

            const wPct = Math.max(
              0,
              Math.min(100, Math.round((r.wPrimeBal / Math.max(1, r.wPrimeMax)) * 100))
            );
            const gPct = Math.max(0, Math.min(100, Math.round(r.glycogenPercent)));

            const sprintTrainBadge = !isGroupRide
              ? r.sprintTrainStatus === 'PEELING_OFF'
                ? 'PEEL'
                : r.sprintTrainStatus === 'LAUNCHING'
                ? 'SPRINT'
                : r.sprintTrainPhase === 'PULLING' && r.sprintTrainSlotIndex === 0
                ? 'FULL GAS'
                : (r.sprintTrainStatus === 'IN_TRAIN' || r.sprintTrainStatus === 'FORMING_TRAIN') &&
                  typeof r.sprintTrainSlotIndex === 'number'
                ? r.sprintTrainPhase === 'ALIGNING'
                  ? `ALN #${r.sprintTrainSlotIndex + 1}`
                  : `TRN #${r.sprintTrainSlotIndex + 1}`
                : r.sprintTrainStatus === 'WHEEL_SURFING'
                ? 'SURF'
                : null
              : null;

            const sprintRoleBadge = !isGroupRide
              ? r.isProtectedSprinter
                ? 'SPR'
                : r.stageJob === 'lead-out' && r.leadOutOrder
                ? `LO-${r.leadOutOrder}`
                : null
              : null;

            const isBotErgAdaptive = careerAdaptiveMode === 'bot-erg';
            const isEscortAdaptive = careerAdaptiveMode === 'companion-escort';
            const adaptiveStatusText = isBotErgAdaptive
              ? r.hasFinished
                ? 'DONE'
                : !isPlayerRider && r.targetRole === 'pull'
                ? 'CAPTAIN'
                : (r.draftBenefit || 0) >= 0.15
                ? 'DRAFT'
                : 'WIND'
              : isEscortAdaptive
              ? r.hasFinished
                ? 'DONE'
                : isPlayerRider
                ? 'YOU'
                : escortFormationMode === 'pacer-wheels' || r.targetRole === 'pull'
                ? 'PACER'
                : 'ESCORT'
              : null;

            const statusText = adaptiveStatusText
              ? adaptiveStatusText
              : isChaingang
              ? trainingPhaseLabel
              : isGroupRide
              ? isPlayerRider
                ? r.pacelinePhase === 'pulling'
                  ? 'PULL'
                  : r.pacelinePhase === 'rotating-off'
                  ? 'ROT'
                  : pullMeterState?.mode === 'up-next'
                  ? 'NEXT'
                  : 'YOU'
                : trainingPhaseLabel
              : sprintTrainBadge
              ? sprintTrainBadge
              : isPlayerRider
              ? pullMeterState?.visible && pullMeterState.mode === 'pull'
                ? 'PULL'
                : pullMeterState?.visible && pullMeterState.mode === 'rotating-off'
                ? 'ROT'
                : pullMeterState?.visible && pullMeterState.mode === 'up-next'
                ? 'NEXT'
                : sprintRoleBadge
                ? sprintRoleBadge
                : isTrainerRider
                ? 'YOU'
                : jobTag || roleShort
              : r.hasFinished
              ? 'FIN'
              : sprintRoleBadge
              ? sprintRoleBadge
              : jobTag
              ? jobTag
              : r.targetRole === 'super-tuck'
              ? 'TUCK'
              : r.targetRole === 'follow-attack'
              ? 'MARK'
              : r.targetRole.toUpperCase();

            const statusColorClass =
              adaptiveStatusText === 'CAPTAIN'
                ? 'text-emerald-300 font-bold'
                : adaptiveStatusText === 'PACER'
                ? 'text-[#FFD700] font-bold'
                : adaptiveStatusText === 'ESCORT'
                ? 'text-[#00E5FF] font-bold'
                : adaptiveStatusText === 'WIND'
                ? isPlayerRider
                  ? 'text-[#FFD700] font-bold'
                  : 'text-amber-300 font-semibold'
                : adaptiveStatusText === 'DRAFT'
                ? isPlayerRider
                  ? 'text-emerald-300 font-bold'
                  : 'text-slate-400'
                : sprintTrainBadge === 'FULL GAS' || sprintTrainBadge === 'SPRINT'
                ? 'text-amber-300 font-bold'
                : sprintTrainBadge === 'PEEL'
                ? 'text-rose-300 font-bold'
                : sprintTrainBadge
                ? 'text-emerald-300 font-bold'
                : sprintRoleBadge === 'SPR'
                ? 'text-emerald-300 font-bold'
                : sprintRoleBadge?.startsWith('LO-')
                ? 'text-[#00E5FF] font-bold'
                : isChaingangRegroup && isRegroupTargetWheel
                ? 'text-[#00E5FF] font-bold'
                : isChaingangRegroup && regroupSlotIdx === 0
                ? 'text-emerald-300 font-bold'
                : isChaingang && (r.chaingangPhase === 'CROSSING_TOP' || r.chaingangPhase === 'CROSSING_BOTTOM')
                ? 'text-[#00E5FF] font-bold'
                : isChaingang && r.chaingangPhase === 'ADVANCING'
                ? 'text-emerald-300 font-bold'
                : isGroupRide && r.pacelinePhase === 'pulling'
                ? 'text-emerald-300 font-bold'
                : isPlayerRider
                ? 'text-[#FFD700] font-bold'
                : r.targetRole === 'pull' || r.targetRole === 'attack'
                ? 'text-[#00E5FF] font-semibold'
                : 'text-slate-400';

            return (
              <button
                key={r.id}
                data-phase={adaptiveStatusText || trainingPhaseLabel}
                type="button"
                data-testid={isPlayerRider ? 'teammate-card-player' : `teammate-card-${r.id}`}
                onClick={() => onSelectControlRider(r.id)}
                title={
                  isRegroupTargetWheel
                    ? `${r.name} — Follow this wheel in Regroup lineup`
                    : isTrainerRider
                    ? `${r.name} (You — controlled by Smart Trainer watts)`
                    : isPlayerRider
                    ? `${r.name} (Selected rider — click to center camera)`
                    : `Click to watch teammate ${r.name} (${roleShort})`
                }
                className={`w-full px-1.5 py-1 text-left transition-colors cursor-pointer flex flex-col gap-0.5 rounded-[4px] ${
                  isCameraFocused && !isPlayerRider
                    ? 'bg-[#00E5FF]/15 ring-1 ring-inset ring-[#00E5FF]/60'
                    : isPlayerRider
                    ? 'bg-[#FFD700]/12 ring-1 ring-inset ring-[#FFD700]/55'
                    : isRegroupTargetWheel
                    ? 'bg-[#00E5FF]/10 ring-1 ring-inset ring-[#00E5FF]/45 hover:bg-[#00E5FF]/18'
                    : adaptiveStatusText === 'CAPTAIN' ||
                      adaptiveStatusText === 'PACER' ||
                      (!careerAdaptiveMode &&
                        ((isChaingang && r.chaingangPhase === 'ADVANCING' && r.chaingangSlot === 0) ||
                          (isChaingangRegroup && regroupSlotIdx === 0) ||
                          (!isChaingang && r.pacelinePhase === 'pulling' && isGroupRide)))
                    ? 'bg-emerald-500/12 hover:bg-emerald-500/20'
                    : 'hover:bg-white/8'
                }`}
              >
                {/* Line 1: Swatch, bib/jersey, surname, rank & role/status */}
                <div className="flex items-center justify-between gap-1 leading-tight">
                  <div className="flex items-center gap-1 min-w-0">
                    <span
                      className="w-1.5 h-1.5 shrink-0 rounded-[1px]"
                      style={{ backgroundColor: r.jerseyColor }}
                    />
                    {r.bib > 0 && (
                      <span
                        data-testid={`teammate-bib-${r.id}`}
                        title={`UCI Race Bib #${r.bib}`}
                        className="text-[9.5px] font-bold text-slate-400 shrink-0 tabular-nums"
                      >
                        {r.bib}
                      </span>
                    )}
                    {r.activeJersey && (
                      <span
                        data-testid={`teammate-jersey-dot-${r.activeJersey}`}
                        role="img"
                        aria-label={getStageRaceJerseyTooltip(r.activeJersey, r.activeJerseyDelegated)}
                        title={getStageRaceJerseyTooltip(r.activeJersey, r.activeJerseyDelegated)}
                        className="w-2 h-2 rounded-full shrink-0 border"
                        style={{
                          backgroundColor: STAGE_RACE_JERSEY_META[r.activeJersey].color,
                          borderColor: STAGE_RACE_JERSEY_META[r.activeJersey].strokeColor,
                        }}
                      />
                    )}
                    <span
                      className={`text-[11.5px] font-bold truncate ${
                        isPlayerRider
                          ? 'text-amber-200'
                          : isCameraFocused
                          ? 'text-[#00E5FF]'
                          : 'text-slate-100'
                      }`}
                    >
                      {surname}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0 text-[10px] tabular-nums whitespace-nowrap">
                    {isGroupRide ? (
                      <span className={isTrainerRider ? 'text-sky-300 font-bold' : 'text-slate-400'}>
                        {Math.round(
                          isTrainerRider
                            ? r.hudRealTrainerWatts3s ?? r.realTrainerWatts ?? fallbackRealWatts
                            : r.power
                        )}
                        W
                      </span>
                    ) : (
                      <span
                        className={`font-bold ${
                          rank === 1
                            ? 'text-amber-300'
                            : rank <= 5
                            ? 'text-emerald-300'
                            : 'text-slate-300'
                        }`}
                      >
                        #{rank}
                      </span>
                    )}
                    <span className="text-slate-600" aria-hidden="true">·</span>
                    <span className={statusColorClass}>{statusText}</span>
                  </div>
                </div>

                {/* Line 2: Compact W' & Glycogen micro-bars (or live player real trainer watts) */}
                {isTrainerRider ? (
                  <div className="flex items-center justify-between gap-1 text-[10px] text-amber-100/90 tabular-nums leading-none">
                    <strong className="text-sky-300">
                      {Math.round(r.hudRealTrainerWatts3s ?? r.realTrainerWatts ?? fallbackRealWatts)}W
                    </strong>
                    <span className="text-slate-300">{Math.round(r.speed * 3.6)} km/h</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5 items-center text-[9.5px] tabular-nums leading-none">
                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-slate-500 shrink-0">W&apos;</span>
                      <div className="flex-1 h-1 bg-slate-800/90 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${
                            r.isBonked || wPct <= 20
                              ? 'bg-rose-500'
                              : wPct <= 50
                              ? 'bg-amber-400'
                              : 'bg-sky-400'
                          }`}
                          style={{ width: `${wPct}%` }}
                        />
                      </div>
                      <span className="w-6 text-right text-slate-300 font-semibold shrink-0">
                        {wPct}%
                      </span>
                    </div>

                    <div className="flex items-center gap-1 min-w-0">
                      <span className="text-slate-500 shrink-0">G</span>
                      <div className="flex-1 h-1 bg-slate-800/90 rounded-full overflow-hidden">
                        <div
                          className={`h-full ${
                            gPct <= 20
                              ? 'bg-rose-500'
                              : gPct <= 45
                              ? 'bg-amber-400'
                              : 'bg-emerald-400'
                          }`}
                          style={{ width: `${gPct}%` }}
                        />
                      </div>
                      <span className="w-6 text-right text-slate-300 font-semibold shrink-0">
                        {gPct}%
                      </span>
                    </div>
                  </div>
                )}
              </button>
            );
          })}

          {orderedSquad.length === 1 && (
            <div className="pt-1 text-[10px] text-slate-400 leading-tight">
              {careerAdaptiveMode
                ? 'Solo training session'
                : isGroupRide
                ? 'Solo spin · Pace keys [1]–[5]'
                : 'Solo entry · No AI domestiques'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
