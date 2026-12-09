/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { RiderState } from '../game/types.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import { getStageJobShortTag } from '../game/stageTactics.ts';
import { DomestiqueDsOrder } from '../game/domestiqueOrders.ts';
import { STAGE_RACE_JERSEY_META, getStageRaceJerseyTooltip } from '../game/stageRace.ts';

import {
  GROUP_RIDE_PULL_DURATION_SEC,
  formatGroupRidePullDuration,
} from '../game/groupRide.ts';
import { PlayerPullMeterState } from '../game/playerPullRotation.ts';

interface TeamControlSidebarProps {
  riders: RiderState[];
  teamRiders: RiderState[];
  activeRiderId: string;
  fallbackRealWatts?: number;
  pullDurationSec?: number;
  domestiqueDsOrder?: DomestiqueDsOrder | null;
  pullMeterState?: PlayerPullMeterState | null;
  bottomOffsetPx?: number;
  onSelectControlRider: (riderId: string) => void;
}

const ROLE_ORDER: Record<string, number> = {
  leader: 0,
  'secondary-leader': 1,
  'third-leader': 2,
  domestique: 3,
};

function formatRoleLabel(rider: RiderState): string {
  if (rider.teamRole === 'leader') {
    const tgt = (rider.teamTarget || 'gc').toUpperCase();
    return `L1·${tgt}`;
  }
  if (rider.teamRole === 'secondary-leader') {
    const tgt = (rider.teamTarget || 'gc').toUpperCase();
    return `L2·${tgt}`;
  }
  if (rider.teamRole === 'third-leader') {
    const tgt = (rider.teamTarget || 'kom').toUpperCase();
    return `L3·${tgt}`;
  }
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
  bottomOffsetPx = 142,
  onSelectControlRider,
}) => {
  const [isHidden, setIsHidden] = useState(false);
  // Compute live race rank for every rider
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

  // Deterministic squad sort: Player / L1 -> L2 -> L3 -> DOM sorted by bib
  const orderedSquad = useMemo(() => {
    const base = teamRiders.length > 0 ? teamRiders : riders.filter((r) => r.isPlayer);
    return [...base].sort((a, b) => {
      if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
      const ra = ROLE_ORDER[a.teamRole || 'domestique'] ?? 3;
      const rb = ROLE_ORDER[b.teamRole || 'domestique'] ?? 3;
      if (ra !== rb) return ra - rb;
      return a.bib - b.bib;
    });
  }, [teamRiders, riders]);

  if (orderedSquad.length === 0) return null;

  const teamTitle = orderedSquad[0]?.team || 'WorldTour Squad';
  const isGroupRide = orderedSquad.some((r) => r.raceMode === 'group-ride');

  const useFourColumns = isGroupRide && orderedSquad.length > 6;
  const useThreeColumns = !useFourColumns && orderedSquad.length >= 3;
  const widthClass = useFourColumns
    ? 'w-[375px] sm:w-[640px] lg:w-[700px]'
    : useThreeColumns
    ? 'w-[375px] sm:w-[600px] lg:w-[660px]'
    : 'w-[375px] sm:w-[468px] lg:w-[535px]';

  const renderDsOrderBanner = (order: DomestiqueDsOrder) => {
    const borderClass =
      order.urgency === 'urgent'
        ? 'border-[#E52521] bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
        : order.urgency === 'action'
        ? 'border-[#FFD700] bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
        : order.urgency === 'recover'
        ? 'border-[#00E5FF] bg-slate-950/68 backdrop-blur-[3px] rounded-lg'
        : 'border-emerald-400 bg-slate-950/68 backdrop-blur-[3px] rounded-lg';

    const badgeClass =
      order.urgency === 'urgent'
        ? 'bg-[#E52521] text-white border-rose-300'
        : order.urgency === 'action'
        ? 'bg-[#FFD700] text-[#121824] border-[#FFE97F]'
        : order.urgency === 'recover'
        ? 'bg-[#00E5FF] text-[#121824] border-cyan-200'
        : 'bg-emerald-400 text-[#121824] border-emerald-200';

    const titleClass =
      order.urgency === 'urgent'
        ? 'text-rose-200'
        : order.urgency === 'action'
        ? 'text-[#FFD700]'
        : order.urgency === 'recover'
        ? 'text-[#00E5FF]'
        : 'text-emerald-200';

    return (
      <div
        data-testid="ds-domestique-order-hud"
        data-order-id={order.id}
        data-target-role={order.targetRole}
        className={`w-full border ${borderClass} px-2.5 py-1.5 text-slate-100 font-mono shadow-xl pointer-events-auto`}
      >
        {/* Top bar: Single non-wrapping line (Radio header + Job badge | Leader status) */}
        <div className="flex items-center justify-between gap-2 flex-nowrap overflow-hidden border-b border-white/10 pb-1 mb-1 text-[10.5px]">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="font-pixel text-[10px] text-[#FFD700] uppercase tracking-wider whitespace-nowrap">
              📻 TEAM DS ORDER
            </span>
            <span className="px-1.5 py-0 bg-slate-900/70 border border-white/15 rounded text-[#00E5FF] font-bold uppercase whitespace-nowrap">
              {order.jobBadge}
            </span>
          </div>

          <div className="text-slate-400 truncate min-w-0 text-right hidden sm:block">
            {order.leaderLabel}: <strong className="text-slate-100">{order.leaderStatusText}</strong>
          </div>
        </div>

        {/* Directive Headline Row */}
        <div className="flex items-center gap-1.5 flex-nowrap overflow-hidden leading-tight mb-0.5">
          <span
            data-testid="ds-domestique-role-badge"
            className={`px-1.5 py-0.5 border text-[10px] font-bold uppercase shrink-0 whitespace-nowrap ${badgeClass}`}
          >
            {order.roleBadge}
          </span>
          <span
            data-testid="ds-domestique-directive-title"
            className={`text-xs font-bold uppercase tracking-wide truncate ${titleClass}`}
          >
            {order.directiveTitle}
          </span>
        </div>

        {/* Tactical Radio Message (with concise Z1-Z6 target when applicable) */}
        <div
          data-testid="ds-domestique-order-message"
          className="text-[11px] text-slate-200 leading-snug"
        >
          &ldquo;{order.message}&rdquo;
        </div>
      </div>
    );
  };

  if (isHidden) {
    return (
      <div
        className="absolute left-3 z-20 flex flex-col items-start gap-1.5 select-none pointer-events-none"
        style={{ bottom: `${bottomOffsetPx}px` }}
      >
        {domestiqueDsOrder && !isGroupRide && (
          <div className={widthClass}>{renderDsOrderBanner(domestiqueDsOrder)}</div>
        )}
        <button
          type="button"
          data-testid="show-teammates-hud-btn"
          aria-label="Show squad HUD"
          onClick={() => setIsHidden(false)}
          title="Show squad HUD"
          className="pointer-events-auto flex items-center gap-1.5 bg-slate-950/65 hover:bg-slate-900/80 backdrop-blur-[3px] border border-white/15 hover:border-[#FFD700] rounded-lg px-2.5 py-1 text-[#FFD700] font-mono text-xs font-bold shadow-lg cursor-pointer whitespace-nowrap select-none"
        >
          <span
            className="w-2.5 h-2.5 border border-white/70 shrink-0"
            style={{ backgroundColor: orderedSquad[0]?.jerseyColor || '#FFD700' }}
          />
          <span>{isGroupRide ? 'Group' : 'Squad'} ({orderedSquad.length})</span>
          <span className="text-[10px] text-[#00E5FF]">▲</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`absolute left-3 z-20 ${widthClass} flex flex-col gap-1.5 select-none pointer-events-none`}
      style={{ bottom: `${bottomOffsetPx}px` }}
    >
      {domestiqueDsOrder && !isGroupRide && renderDsOrderBanner(domestiqueDsOrder)}

      <div
        data-testid="hud-teammates-grid"
        aria-label="Squad Teammates Panel"
        className="w-full bg-slate-950/65 backdrop-blur-[3px] border border-white/15 rounded-lg px-2 py-1.5 text-slate-100 font-mono shadow-lg pointer-events-auto"
      >
        <button
          type="button"
          data-testid="toggle-teammates-hud-btn"
          aria-label="Hide squad HUD"
          onClick={() => setIsHidden(true)}
          title="Click to hide squad window"
          className="w-full flex items-center justify-between gap-2 border-b border-white/10 pb-1 mb-1 text-left cursor-pointer group hover:border-[#00E5FF]/60"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-2.5 h-2.5 border border-white/70 shrink-0"
              style={{ backgroundColor: orderedSquad[0]?.jerseyColor || '#FFD700' }}
            />
            <span className="text-xs font-bold uppercase tracking-wider text-[#FFD700] group-hover:text-[#FFE44D] truncate">
              {isGroupRide ? `Group Ride · ${teamTitle}` : `Squad · ${teamTitle}`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="text-[11px] text-[#00E5FF] whitespace-nowrap">
              {isGroupRide
                ? orderedSquad.length === 1
                  ? '1 RIDER · SOLO'
                  : `${orderedSquad.length} RIDERS · ${formatGroupRidePullDuration(pullDurationSec)} PULLS`
                : `${orderedSquad.length} ${orderedSquad.length === 1 ? 'RIDER' : 'RIDERS'}`}
            </span>
            <span className="px-1.5 py-0.5 bg-slate-900/70 group-hover:bg-slate-800/80 border border-white/15 group-hover:border-[#FFD700] rounded text-[10px] font-bold uppercase text-slate-300 group-hover:text-[#FFD700] whitespace-nowrap">
              Hide ▼
            </span>
          </div>
        </button>

      {/* Teammates Grid Underneath the Road (scrollable when >12 riders so tall custom squads never climb onto canvas) */}
      <div
        className={`grid ${
          useFourColumns
            ? 'grid-cols-2 sm:grid-cols-4 gap-1'
            : useThreeColumns
            ? 'grid-cols-2 sm:grid-cols-3 gap-1.5'
            : 'grid-cols-2 gap-1.5'
        } ${isGroupRide && orderedSquad.length > 12 ? 'max-h-[168px] overflow-y-auto pr-0.5' : ''}`}
      >
        {orderedSquad.map((r) => {
          const isPlayerRider = r.isPlayer;
          const isTrainerRider = Boolean(r.isPlayer && r.isTrainerControlled);
          const isCameraFocused = r.id === activeRiderId;
          const rank = rankMap.get(r.id) ?? 1;
          const surname = getRiderLastName(r.name);
          const roleText = formatRoleLabel(r);
          const jobTag = getStageJobShortTag(r.stageJob);

          const trainingPhaseLabel = r.hasFinished
            ? 'DONE'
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

          return (
            <button
              key={r.id}
              data-phase={trainingPhaseLabel}
              type="button"
              data-testid={isPlayerRider ? 'teammate-card-player' : `teammate-card-${r.id}`}
              onClick={() => onSelectControlRider(r.id)}
              title={
                isTrainerRider
                  ? `${r.name} (You — controlled by Smart Trainer watts)`
                  : isPlayerRider
                  ? `${r.name} (Chosen rider — AI-controlled in Simulation Mode; click to focus camera)`
                  : `Click to focus camera on teammate ${r.name}`
              }
              className={`w-full px-1.5 ${useFourColumns ? 'py-0.5' : 'py-1'} text-left transition-colors cursor-pointer flex flex-col gap-0.5 border rounded ${
                isPlayerRider
                  ? 'bg-slate-900/80 border-[#FFD700]'
                  : isCameraFocused
                  ? 'bg-slate-900/75 border-[#00E5FF]'
                  : r.pacelinePhase === 'pulling' && isGroupRide
                  ? 'bg-emerald-950/60 hover:bg-emerald-900/60 border-emerald-500/80'
                  : 'bg-slate-950/55 hover:bg-slate-900/75 border-white/10 hover:border-[#00E5FF]/60'
              }`}
            >
              {/* Row 1: Swatch + Surname + Paceline Phase (Group Ride) OR #Rank + Role (Race) */}
              <div className="flex items-center justify-between gap-1 leading-tight">
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className="w-2 h-2 border border-white/70 shrink-0"
                    style={{ backgroundColor: r.jerseyColor }}
                  />
                  {r.bib > 0 && (
                    <span
                      data-testid={`teammate-bib-${r.id}`}
                      title={`UCI Race Bib #${r.bib}`}
                      className="px-1 py-0 bg-slate-100 text-slate-950 font-black text-[9.5px] leading-tight rounded-[2px] shrink-0 tabular-nums"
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
                      className="w-2.5 h-2.5 rounded-full shrink-0 border"
                      style={{
                        backgroundColor: STAGE_RACE_JERSEY_META[r.activeJersey].color,
                        borderColor: STAGE_RACE_JERSEY_META[r.activeJersey].strokeColor,
                      }}
                    />
                  )}
                  <span
                    className={`text-xs font-bold truncate ${
                      isPlayerRider ? 'text-amber-200' : 'text-stone-100'
                    }`}
                  >
                    {surname}
                  </span>
                  {!isGroupRide && (
                    <span className="text-[10px] text-stone-400 shrink-0">{roleText}</span>
                  )}
                </div>

                {isGroupRide ? (
                  <div className="flex items-center gap-1 shrink-0 tabular-nums">
                    <span className="text-[10px] text-stone-400">
                      {Math.round(r.power)}W
                    </span>
                    <span
                      className={`text-[10px] px-1 font-bold uppercase ${
                        r.pacelinePhase === 'pulling'
                          ? 'bg-emerald-500 text-stone-950'
                          : r.pacelinePhase === 'rotating-off'
                          ? 'bg-sky-700 text-white'
                          : isPlayerRider && pullMeterState?.mode === 'up-next'
                          ? 'bg-amber-400 text-stone-950'
                          : isPlayerRider
                          ? 'bg-amber-400/90 text-stone-950'
                          : 'text-stone-400'
                      }`}
                    >
                      {isPlayerRider
                        ? r.pacelinePhase === 'pulling'
                          ? 'YOUR PULL'
                          : r.pacelinePhase === 'rotating-off'
                          ? 'ROT OFF'
                          : pullMeterState?.mode === 'up-next'
                          ? 'UP NEXT'
                          : 'DRAFT'
                        : trainingPhaseLabel}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 shrink-0 tabular-nums">
                    <span
                      className={`text-xs font-bold ${
                        rank === 1
                          ? 'text-amber-300'
                          : rank <= 5
                          ? 'text-emerald-300'
                          : 'text-stone-200'
                      }`}
                    >
                      #{rank}
                    </span>
                    {isPlayerRider ? (
                      <span
                        className={`text-[10px] px-1 font-bold uppercase ${
                          pullMeterState?.visible && pullMeterState.mode === 'pull'
                            ? 'bg-emerald-400 text-stone-950'
                            : pullMeterState?.visible && pullMeterState.mode === 'rotating-off'
                            ? 'bg-[#00E5FF] text-stone-950'
                            : pullMeterState?.visible && pullMeterState.mode === 'up-next'
                            ? 'bg-amber-300 text-stone-950'
                            : 'bg-amber-400 text-stone-950'
                        }`}
                      >
                        {pullMeterState?.visible && pullMeterState.mode === 'pull'
                          ? 'PULL'
                          : pullMeterState?.visible && pullMeterState.mode === 'rotating-off'
                          ? 'ROT'
                          : pullMeterState?.visible && pullMeterState.mode === 'up-next'
                          ? 'NEXT'
                          : isTrainerRider
                          ? 'YOU'
                          : jobTag || 'AI'}
                      </span>
                    ) : (
                      <span className="text-[10px] text-stone-400 uppercase">
                        {r.hasFinished
                          ? 'FIN'
                          : jobTag
                          ? jobTag
                          : r.targetRole === 'super-tuck'
                          ? 'tuck'
                          : r.targetRole === 'follow-attack'
                          ? 'follow'
                          : r.targetRole}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Row 2: Trainer-controlled player shows Trainer Watts; AI riders (including Sim Mode chosen rider) show W' & Glycogen */}
              {isTrainerRider ? (
                <div className="flex items-center justify-between gap-1 text-[11px] text-amber-100/95 tabular-nums">
                  <span>
                    You <strong className="text-sky-300">{Math.round(r.realTrainerWatts ?? fallbackRealWatts)}W</strong> →{' '}
                    <strong className="text-amber-300">{Math.round(r.power)}W</strong>
                  </span>
                  <span className="text-stone-300">{Math.round(r.speed * 3.6)} km/h</span>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-1.5 items-center text-[10px] tabular-nums">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-stone-400 shrink-0">W&apos;</span>
                    <div className="flex-1 h-1.5 bg-stone-800 border border-stone-700 overflow-hidden">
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
                    <span className="w-7 text-right text-stone-200 font-bold shrink-0">
                      {wPct}%
                    </span>
                  </div>

                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-stone-400 shrink-0">G</span>
                    <div className="flex-1 h-1.5 bg-stone-800 border border-stone-700 overflow-hidden">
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
                    <span className="w-7 text-right text-stone-200 font-bold shrink-0">
                      {gPct}%
                    </span>
                  </div>
                </div>
              )}
            </button>
          );
        })}

        {orderedSquad.length === 1 && (
          <div className="px-2 py-1 border border-[#2C3B59] bg-[#121824]/70 text-[11px] text-slate-400 flex items-center">
            {isGroupRide
              ? 'Solo training spin · Switch Pace [1]–[4] anytime'
              : 'Solo entry · Pick Team / Stage mode for 4 AI teammates'}
          </div>
        )}
      </div>
      </div>
    </div>
  );
};
