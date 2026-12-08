/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  BluetoothTelemetryState,
  BreakawayCoopChoice,
  CourseRoute,
  PelotonGroup,
  RaceCommentary,
  RiderState,
  TeamOrder,
  UserPowerProfile,
} from '../game/types.ts';
import { BreakawayCoopSessionState } from '../game/breakawayCoop.ts';
import { buildGroupGapLadder, formatRaceElapsedTime } from '../game/hudGaps.ts';
import {
  GROUP_RIDE_MAX_PULL_DURATION_SEC,
  GROUP_RIDE_MIN_PULL_DURATION_SEC,
  GROUP_RIDE_ORDER_OPTIONS,
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  formatGroupRidePullDuration,
  isGroupRideRider,
  stepGroupRidePullDuration,
} from '../game/groupRide.ts';
import { PlayerPullMeterState } from '../game/playerPullRotation.ts';
import {
  MANUAL_WATTS_STEP,
  SimPowerControlMode,
  buildManualEffortPresets,
  canIssueTeamOrders,
  clampManualSimWatts,
  isPlayerDomestiqueMode,
  resolveManualSimPower,
} from '../game/simManualControl.ts';
import {
  GEL_GLYCOGEN_FRACTION,
  MAX_GELS,
  getRiderActiveGelRemaining,
  getRiderGels,
} from '../game/nutrition.ts';

interface RaceHudOverlaysProps {
  player: RiderState;
  focusedRiderId: string;
  groups: PelotonGroup[];
  commentary?: RaceCommentary[];
  teamOrder: TeamOrder;
  hasDomestiques: boolean;
  isDomestiqueMode?: boolean;
  yellCooldownSec: number;
  bleState: BluetoothTelemetryState;
  trainerProfile?: UserPowerProfile;
  activeRoute?: CourseRoute | null;
  currentRoadType?: 'tarmac' | 'cobbles' | 'sterrato';
  altitudeMeters?: number;
  onSelectRiderCamera: (riderId: string) => void;
  onSetTeamOrder: (order: TeamOrder) => void;
  onYellAtGroup: () => void;
  onOpenTrainerModal?: () => void;
  fitLapCount?: number;
  elapsedSeconds?: number;
  onTriggerLap?: () => void;
  groupRidePullDurationSec?: number;
  onChangeGroupRidePullDuration?: (nextSec: number) => void;
  pullMeterState?: PlayerPullMeterState | null;
  onRotateOff?: () => void;
  simPowerMode?: SimPowerControlMode;
  simTargetWatts?: number;
  onSetSimPowerMode?: (mode: SimPowerControlMode) => void;
  onSetSimTargetWatts?: (watts: number) => void;
  onTakeGel?: () => void;
  breakawayCoopSession?: BreakawayCoopSessionState | null;
  onSelectBreakawayCoopChoice?: (choice: BreakawayCoopChoice) => void;
  bottomOffsetPx?: number;
}

const TEAM_ORDER_OPTIONS: Array<{
  order: TeamOrder;
  shortcut: string;
  emoji: string;
  label: string;
  title: string;
}> = [
  {
    order: 'work',
    shortcut: '1',
    emoji: '🚲',
    label: 'Pace',
    title: 'Shortcut [1] Pace: Domestiques rotate & pull at threshold pace',
  },
  {
    order: 'sit-in',
    shortcut: '2',
    emoji: '😴',
    label: 'Sit In',
    title: 'Shortcut [2] Sit In: Domestiques tuck into wheels & conserve W’',
  },
  {
    order: 'chase',
    shortcut: '3',
    emoji: '🔥',
    label: 'Lead Out',
    title: 'Shortcut [3] Lead Out: High-tempo lead-out / bridge to group ahead',
  },
  {
    order: 'break',
    shortcut: '4',
    emoji: '⚔️',
    label: 'Break',
    title: 'Shortcut [4] Breakaway: Launch a teammate up the road into the breakaway',
  },
];

export const RaceHudOverlays: React.FC<RaceHudOverlaysProps> = ({
  player,
  focusedRiderId,
  groups,
  teamOrder,
  hasDomestiques,
  isDomestiqueMode,
  yellCooldownSec,
  bleState,
  onSelectRiderCamera,
  onSetTeamOrder,
  onYellAtGroup,
  fitLapCount = 1,
  elapsedSeconds = 0,
  onTriggerLap,
  groupRidePullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
  onChangeGroupRidePullDuration,
  pullMeterState = null,
  onRotateOff,
  simPowerMode = 'ai-auto',
  simTargetWatts,
  onSetSimPowerMode,
  onSetSimTargetWatts,
  onTakeGel,
  breakawayCoopSession = null,
  onSelectBreakawayCoopChoice,
  bottomOffsetPx = 142,
}) => {
  const ladder = React.useMemo(
    () => buildGroupGapLadder(groups, player.id, 5),
    [groups, player.id]
  );

  const isBleTrainerConnected = bleState.trainerStatus === 'connected';
  const isGroupRide = isGroupRideRider(player);
  const resolvedDomestiqueMode =
    isDomestiqueMode !== undefined ? isDomestiqueMode : isPlayerDomestiqueMode(player);
  const showTeamOrders = isGroupRide || (!resolvedDomestiqueMode && canIssueTeamOrders(player));
  const showAiSimCockpit = !isBleTrainerConnected && Boolean(onSetSimTargetWatts);

  const pullDurationSec = clampGroupRidePullDuration(groupRidePullDurationSec);
  const pullDurationLabel = formatGroupRidePullDuration(pullDurationSec);
  const playerGroup = groups.find((g) => g.riderIds.includes(player.id));
  const activePullerSecsLeft =
    isGroupRide && playerGroup?.pacelineState
      ? Math.max(
          0,
          Math.ceil(playerGroup.pacelineState.pullDuration - playerGroup.pacelineState.phaseTimer)
        )
      : null;

  // AI Sim Cockpit derived physiology & slider metrics
  const proCp = Math.max(100, Math.round(player.criticalPower || 300));
  const maxSprintWatts = Math.max(proCp, Math.round(player.maxSprintPower || proCp * 2.5));
  const liveWatts = Math.max(0, Math.round(player.power || 0));
  const sliderWatts =
    simPowerMode === 'manual' && typeof simTargetWatts === 'number'
      ? clampManualSimWatts(simTargetWatts, maxSprintWatts)
      : clampManualSimWatts(liveWatts, maxSprintWatts);

  const effortPresets = React.useMemo(
    () => buildManualEffortPresets(proCp, maxSprintWatts),
    [proCp, maxSprintWatts]
  );

  const manualEval = resolveManualSimPower({
    requestedWatts: sliderWatts,
    criticalPower: proCp,
    maxSprintPower: maxSprintWatts,
    wPrimeBal: player.wPrimeBal ?? player.wPrimeMax ?? 20000,
    glycogenPercent: player.glycogenPercent ?? 100,
    isBonked: Boolean(player.isBonked),
    gradient: player.currentGradient ?? 0,
    speedMps: player.speed ?? 0,
    isGroupRide,
  });

  const cpMarkerPct = Math.max(6, Math.min(94, (proCp / Math.max(1, maxSprintWatts)) * 100));
  const wPrimeMax = Math.max(1000, player.wPrimeMax || 20000);
  const wPrimeBal = Math.max(0, Math.min(wPrimeMax, player.wPrimeBal ?? wPrimeMax));
  const wPrimePct = Math.round((wPrimeBal / wPrimeMax) * 100);
  const wPrimeKj = (wPrimeBal / 1000).toFixed(1);
  const glycogenPct = Math.max(0, Math.min(100, Math.round(player.glycogenPercent ?? 100)));
  const maxGels = Math.max(1, Math.floor(player.maxGels ?? MAX_GELS));
  const gelsRemaining = getRiderGels(player);
  const activeGelRemaining = getRiderActiveGelRemaining(player);
  const isAbsorbingGel = activeGelRemaining > 0;
  const activeGelPctPoints = Math.round(activeGelRemaining * 1000) / 10;
  const absorptionProgressPct = isAbsorbingGel
    ? Math.max(
        0,
        Math.min(
          100,
          Math.round(
            ((GEL_GLYCOGEN_FRACTION - activeGelRemaining) / GEL_GLYCOGEN_FRACTION) * 100
          )
        )
      )
    : 0;
  const isAboveCpNow = liveWatts > proCp;
  const canTakeGelNow = !player.hasFinished && gelsRemaining > 0 && !isAbsorbingGel;
  const showFuelingRowOnly = !showAiSimCockpit && Boolean(onTakeGel);

  const wkgText = (liveWatts / Math.max(40, player.weightKg || 70)).toFixed(1);

  const showBreakawayStanceButton = Boolean(
    !isGroupRide &&
      breakawayCoopSession?.inSmallGroup &&
      !breakawayCoopSession.bannerVisible &&
      onSelectBreakawayCoopChoice
  );

  const showRotateOffButton = Boolean(onRotateOff && pullMeterState?.canRotateOffNow);
  const showLapButton = Boolean(isBleTrainerConnected && onTriggerLap);
  const showYellButton = !isGroupRide;
  const showFocusButton = focusedRiderId !== player.id;

  const utilityButtonCount =
    (showBreakawayStanceButton ? 1 : 0) +
    (showRotateOffButton ? 1 : 0) +
    (showLapButton ? 1 : 0) +
    (showYellButton ? 1 : 0) +
    (showFocusButton ? 1 : 0);

  const hasCompactUtilityButtons = utilityButtonCount > 0;

  // Crowd-aware scaling for Team Orders + utility bar so everything stays legible on one row
  const dockDensity: 'normal' | 'compact' | 'tight' =
    !isGroupRide && showTeamOrders
      ? utilityButtonCount >= 4
        ? 'tight'
        : utilityButtonCount === 3
        ? 'compact'
        : 'normal'
      : 'normal';

  const dockWidthClass = isGroupRide
    ? 'w-[490px] sm:w-[620px] lg:w-[680px] max-w-[calc(100vw-1.25rem)]'
    : showTeamOrders
    ? dockDensity === 'tight'
      ? 'w-auto min-w-[360px] sm:min-w-[508px] lg:min-w-[560px] max-w-[calc(100vw-1.25rem)]'
      : dockDensity === 'compact'
      ? 'w-auto min-w-[360px] sm:min-w-[472px] lg:min-w-[518px] max-w-[calc(100vw-1.25rem)]'
      : 'w-[372px] sm:w-[450px] lg:w-[490px] max-w-[calc(100vw-1.25rem)]'
    : showAiSimCockpit
    ? 'w-[372px] sm:w-[450px] lg:w-[490px] max-w-[calc(100vw-1.25rem)]'
    : 'w-auto max-w-[min(480px,calc(100vw-1.25rem))]';

  const rowGapClass =
    dockDensity === 'tight' ? 'gap-1' : 'gap-1.5';
  const teamHeaderTextClass =
    dockDensity === 'tight'
      ? 'text-[9.5px] sm:text-[10px]'
      : dockDensity === 'compact'
      ? 'text-[10px] sm:text-[10.5px]'
      : 'text-[11px]';
  const controlTextClass =
    dockDensity === 'tight'
      ? 'text-[10px] sm:text-[11px]'
      : dockDensity === 'compact'
      ? 'text-[10.5px] sm:text-[11.5px]'
      : 'text-xs';
  const badgeTextClass =
    dockDensity === 'tight'
      ? 'px-0.5 text-[9px] sm:text-[9.5px] leading-tight'
      : dockDensity === 'compact'
      ? 'px-0.5 sm:px-1 text-[9.5px] sm:text-[10px] leading-tight'
      : 'px-1 text-[10.5px] leading-tight';
  const utilityPaddingClass =
    dockDensity === 'tight'
      ? 'px-1 sm:px-1.5 py-0.5'
      : dockDensity === 'compact'
      ? 'px-1.5 py-0.5'
      : 'px-1.5 py-1';
  const activeOrderPaddingClass =
    dockDensity === 'tight'
      ? 'px-1.5 py-0.5'
      : dockDensity === 'compact'
      ? 'px-1.5 py-0.5'
      : 'px-2 py-1';
  const inactiveOrderPaddingClass =
    dockDensity === 'tight'
      ? 'px-1 py-0.5'
      : dockDensity === 'compact'
      ? 'px-1 py-0.5'
      : 'px-1.5 py-1';
  const orderGroupGapClass =
    dockDensity === 'tight' ? 'gap-0.5 sm:gap-1' : 'gap-1';

  return (
    <>
      {/* RIGHT-HAND GROUPS & TIME GAPS LADDER */}
      <div
        data-testid="hud-group-gaps"
        className="pointer-events-auto absolute top-[76px] right-3 z-10 w-[232px] sm:w-[260px] bg-slate-950/65 backdrop-blur-[3px] border border-white/15 rounded-lg px-2.5 py-2 font-mono shadow-lg select-none"
      >
        <div className="border-b border-white/10 pb-1.5 mb-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-[#FFD700]">
              {isGroupRide ? 'Training Paceline' : 'Groups & Time Gaps'}
            </span>
            <span className="text-[11px] text-[#00E5FF] shrink-0 tabular-nums">
              {isGroupRide
                ? activePullerSecsLeft !== null
                  ? `PULL ${activePullerSecsLeft}s / ${pullDurationLabel}`
                  : `${pullDurationLabel} PULLS`
                : `${groups.length} ${groups.length === 1 ? 'GRP' : 'GRPS'}`}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] tabular-nums">
            <span className="text-slate-400 uppercase tracking-wide">
              {isGroupRide ? 'Ride Time' : 'Race Time'}
            </span>
            <span
              data-testid="hud-race-elapsed-time"
              className="text-white font-bold tracking-wider"
            >
              {formatRaceElapsedTime(elapsedSeconds)}
            </span>
          </div>
        </div>

        <div className="flex flex-col text-[13px] leading-tight">
          {ladder.length === 0 ? (
            <div className="text-slate-400 text-xs py-1">Peloton together</div>
          ) : (
            ladder.map((entry) => {
              if (entry.kind === 'ellipsis') {
                return (
                  <div
                    key={entry.key}
                    data-testid="hud-group-ellipsis"
                    title={`${entry.hiddenGroupCount} group${entry.hiddenGroupCount > 1 ? 's' : ''} hidden (Groups ${entry.fromGroupNumber}–${entry.toGroupNumber})`}
                    className="pl-2 py-0.5 text-[13px] font-bold text-slate-500 tracking-widest"
                  >
                    …
                  </div>
                );
              }

              return (
                <React.Fragment key={entry.groupId}>
                  {entry.intervalClockText && (
                    <div className="pl-2 py-0.5 text-xs text-slate-400 font-mono tabular-nums">
                      {entry.intervalClockText}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      onSelectRiderCamera(entry.isPlayerGroup ? player.id : entry.leaderId)
                    }
                    title={
                      entry.isPlayerGroup
                        ? 'Your current group (click to center camera on you)'
                        : `Click to watch ${entry.isLeaderGroup ? `Leaders (${entry.riderCount})` : `Group ${entry.groupNumber} ${entry.clockGapText} (${entry.riderCount})`}`
                    }
                    data-testid={
                      entry.isPlayerGroup
                        ? 'hud-group-row-player'
                        : `hud-group-row-${entry.groupNumber}`
                    }
                    className={`w-full text-left px-1.5 py-1 rounded flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
                      entry.isPlayerGroup
                        ? 'bg-slate-900/75 border border-[#FFD700] text-[#FFD700] font-bold'
                        : 'border border-transparent hover:border-white/15 hover:bg-slate-900/60 text-slate-200 font-normal'
                    }`}
                  >
                    <span className="truncate">
                      {entry.isLeaderGroup
                        ? `Leaders (${entry.riderCount})`
                        : `Group ${entry.groupNumber} (${entry.riderCount})`}
                    </span>
                    <span className="shrink-0 flex items-center gap-1 tabular-nums">
                      {!entry.isLeaderGroup && (
                        <>
                          <span className={entry.isPlayerGroup ? 'text-[#FFD700]' : 'text-[#00E5FF]'}>
                            {entry.clockGapText}
                          </span>
                          {entry.gapTrend === 'closing' && (
                            <span
                              className="text-[10px] leading-none text-emerald-400"
                              title={`Closing (${entry.gapDelta5s.toFixed(1)}s over 5s)`}
                              aria-label="Gap closing"
                            >
                              ▼
                            </span>
                          )}
                          {entry.gapTrend === 'opening' && (
                            <span
                              className="text-[10px] leading-none text-rose-400"
                              title={`Opening (+${entry.gapDelta5s.toFixed(1)}s over 5s)`}
                              aria-label="Gap opening"
                            >
                              ▲
                            </span>
                          )}
                        </>
                      )}
                      {entry.isPlayerGroup && (
                        <span className="text-[10.5px] px-1 py-0.5 bg-[#FFD700] text-[#121824] font-bold uppercase">
                          YOU
                        </span>
                      )}
                    </span>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>

      {/* BOTTOM-RIGHT UNDER-THE-ROAD DOCK: TEAM ORDERS [1-4] / TRAINING PACE [1-5] + ACTIONS + AI SIM COCKPIT */}
      {(showTeamOrders || hasCompactUtilityButtons || showAiSimCockpit || showFuelingRowOnly) && (
        <div
          data-testid="hud-trainer-commands"
          className={`pointer-events-auto absolute right-3 z-20 ${dockWidthClass} bg-slate-950/65 backdrop-blur-[3px] border border-white/15 rounded-lg px-2 py-1.5 font-mono shadow-lg select-none flex flex-col gap-1.5`}
          style={{ bottom: `${bottomOffsetPx}px` }}
        >
          {/* Row 1: Team Orders / Training Pace (hidden for Domestiques) + Rotate Off / Yell / LAP / Focus */}
          {(showTeamOrders || hasCompactUtilityButtons) && (
            <div className={`flex items-center justify-between ${rowGapClass} flex-nowrap`}>
              {showTeamOrders ? (
                <div className={`flex items-center ${orderGroupGapClass} ${isGroupRide ? 'flex-1 min-w-0' : 'shrink-0'}`}>
                  <span className={`${teamHeaderTextClass} font-bold uppercase tracking-wider text-[#FFD700] shrink-0 mr-0.5`}>
                    {isGroupRide ? 'Pace' : 'Team'}
                  </span>
                  {isGroupRide ? (
                    <div className="grid grid-cols-5 gap-1 flex-1">
                      {GROUP_RIDE_ORDER_OPTIONS.map((opt) => {
                        const isActive = teamOrder === opt.order;
                        return (
                          <button
                            key={opt.order}
                            type="button"
                            data-testid={`hud-team-order-${opt.order}`}
                            aria-pressed={isActive}
                            onClick={() => onSetTeamOrder(opt.order)}
                            title={opt.description}
                            className={`px-1 py-1 text-xs font-bold border transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                              isActive
                                ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                                : 'bg-[#1A2234] border-[#2C3B59] text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                            }`}
                          >
                            <span
                              className={`px-1 text-[10.5px] leading-tight border ${
                                isActive
                                  ? 'bg-[#121824]/20 border-[#121824]/40 text-[#121824]'
                                  : 'bg-[#121824] border-[#2C3B59] text-[#FFD700]'
                              }`}
                            >
                              {opt.shortcut}
                            </span>
                            <span className="truncate">{opt.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className={`flex items-center ${orderGroupGapClass} shrink-0`}>
                      {TEAM_ORDER_OPTIONS.map((opt) => {
                        const isActive = teamOrder === opt.order;
                        const enabledLook = hasDomestiques;
                        return (
                          <button
                            key={opt.order}
                            type="button"
                            data-testid={`hud-team-order-${opt.order}`}
                            aria-pressed={isActive}
                            aria-label={`${opt.shortcut}: ${opt.label}`}
                            onClick={() => onSetTeamOrder(opt.order)}
                            title={opt.title}
                            className={`${
                              isActive ? activeOrderPaddingClass : inactiveOrderPaddingClass
                            } ${controlTextClass} font-bold border transition-colors flex items-center justify-center ${
                              dockDensity === 'tight' ? 'gap-0.5' : 'gap-1'
                            } cursor-pointer whitespace-nowrap shrink-0 ${
                              isActive
                                ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                                : enabledLook
                                ? 'bg-[#1A2234] border-[#2C3B59] text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                                : 'bg-[#1A2234]/60 border-[#222D44] text-slate-500'
                            }`}
                          >
                            <span
                              className={`${badgeTextClass} border shrink-0 ${
                                isActive
                                  ? 'bg-[#121824]/20 border-[#121824]/40 text-[#121824]'
                                  : 'bg-[#121824] border-[#2C3B59] text-[#FFD700]'
                              }`}
                            >
                              {opt.shortcut}
                            </span>
                            <span aria-hidden="true" className="leading-none shrink-0">
                              {opt.emoji}
                            </span>
                            {isActive && (
                              <span
                                data-testid={`hud-team-order-active-label-${opt.order}`}
                                className="shrink-0"
                              >
                                {opt.label}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">
                  Domestique Actions
                </span>
              )}

              <div className={`flex items-center ${orderGroupGapClass} shrink-0 ml-auto`}>
                {showBreakawayStanceButton && breakawayCoopSession && onSelectBreakawayCoopChoice && (
                  <button
                    type="button"
                    data-testid="hud-breakaway-stance-toggle"
                    onClick={() =>
                      onSelectBreakawayCoopChoice(
                        breakawayCoopSession.activeChoice === 'pull' ? 'sit-in' : 'pull'
                      )
                    }
                    title={
                      breakawayCoopSession.activeChoice === 'pull'
                        ? `Breakaway stance: Taking Pulls (Harmony ${breakawayCoopSession.groupHarmony}%). Click to Sit In and save energy.`
                        : `Breakaway stance: Sitting In (Harmony ${breakawayCoopSession.groupHarmony}%). Click to Take Pulls and help group harmony.`
                    }
                    className={`${utilityPaddingClass} ${controlTextClass} font-bold border transition-colors cursor-pointer whitespace-nowrap tabular-nums flex items-center gap-1 ${
                      breakawayCoopSession.activeChoice === 'pull'
                        ? 'bg-[#00E5FF]/15 hover:bg-[#00E5FF]/30 border-[#00E5FF]/70 text-[#00E5FF]'
                        : 'bg-amber-500/20 hover:bg-amber-500/35 border-amber-400 text-amber-300'
                    }`}
                  >
                    <span>
                      {breakawayCoopSession.activeChoice === 'pull' ? 'Pulling' : 'Sit In'}
                    </span>
                    <span className={dockDensity === 'tight' ? 'text-[9px] opacity-80' : 'text-[10px] opacity-80'}>
                      {breakawayCoopSession.groupHarmony}%
                    </span>
                  </button>
                )}
                {showRotateOffButton && onRotateOff && pullMeterState && (
                  <button
                    type="button"
                    data-testid="hud-rotate-off-button"
                    onClick={onRotateOff}
                    title={
                      pullMeterState.mode === 'rotating-off'
                        ? 'Shortcut [O]: Merge back into paceline early'
                        : 'Shortcut [O]: Rotate off down into the bottom channel for 5 seconds'
                    }
                    className={`${utilityPaddingClass} ${controlTextClass} font-bold border transition-colors cursor-pointer whitespace-nowrap tabular-nums flex items-center gap-1 ${
                      pullMeterState.mode === 'rotating-off'
                        ? 'bg-[#00E5FF] border-white text-[#121824]'
                        : pullMeterState.mode === 'pull'
                        ? 'bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-400 text-emerald-300'
                        : 'bg-[#1A2234] hover:bg-[#00E5FF]/20 border-[#2C3B59] hover:border-[#00E5FF] text-slate-200'
                    }`}
                  >
                    <span className={`${badgeTextClass} border bg-[#121824] border-[#2C3B59] text-[#FFD700]`}>
                      O
                    </span>
                    <span>
                      {pullMeterState.mode === 'rotating-off'
                        ? `ROT ${pullMeterState.rotateOffRemainingSec.toFixed(1)}s`
                        : 'Rotate Off'}
                    </span>
                  </button>
                )}
                {showLapButton && onTriggerLap && (
                  <button
                    type="button"
                    data-testid="hud-lap-button"
                    onClick={onTriggerLap}
                    title="Mark manual FIT Lap split [K]"
                    className={`${utilityPaddingClass} ${controlTextClass} font-bold border bg-[#1A2234] hover:bg-[#00E5FF]/20 border-[#00E5FF]/60 hover:border-[#00E5FF] text-[#00E5FF] transition-colors cursor-pointer tabular-nums whitespace-nowrap`}
                  >
                    ⏱️ LAP{fitLapCount > 1 ? ` (${fitLapCount})` : ''}
                  </button>
                )}
                {showYellButton && (
                  <button
                    type="button"
                    data-testid="hud-yell-button"
                    onClick={onYellAtGroup}
                    disabled={yellCooldownSec > 0}
                    title="Shout at groupmates [Y] to pull harder in the paceline"
                    className={`${utilityPaddingClass} ${controlTextClass} font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                      yellCooldownSec > 0
                        ? 'bg-[#1A2234] border-[#222D44] text-slate-600 cursor-not-allowed'
                        : 'bg-[#1A2234] hover:bg-[#FF5500]/25 border-[#2C3B59] hover:border-[#FFD700] text-[#FFD700]'
                    }`}
                  >
                    {yellCooldownSec > 0 ? `📣 ${Math.ceil(yellCooldownSec)}s` : '📣 Yell'}
                  </button>
                )}
                {showFocusButton && (
                  <button
                    type="button"
                    onClick={() => onSelectRiderCamera(player.id)}
                    title="Return camera to your chosen rider"
                    className={`${utilityPaddingClass} ${controlTextClass} font-bold bg-[#00E5FF] hover:bg-[#5CEFFF] border border-white/60 text-[#121824] cursor-pointer whitespace-nowrap`}
                  >
                    🎯 Focus
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Row 1B (Team Group Ride): Pull Duration Selector (-/+ 15s steps from 15s to 2m) */}
          {isGroupRide && onChangeGroupRidePullDuration && (
            <div
              data-testid="hud-pull-duration-selector"
              className="flex items-center justify-between gap-2 bg-[#1A2234] border border-[#2C3B59] px-2 py-1 text-xs tabular-nums"
            >
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#00E5FF] shrink-0">
                Pull Duration
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="hud-pull-duration-dec"
                  aria-label="Decrease pull duration by 15 seconds"
                  disabled={pullDurationSec <= GROUP_RIDE_MIN_PULL_DURATION_SEC}
                  onClick={() =>
                    onChangeGroupRidePullDuration(stepGroupRidePullDuration(pullDurationSec, -1))
                  }
                  className="w-6 h-5 flex items-center justify-center font-bold bg-[#121824] hover:bg-[#25314B] disabled:opacity-35 disabled:cursor-not-allowed border border-[#2C3B59] text-[#FFD700] cursor-pointer"
                >
                  -
                </button>
                <span
                  data-testid="hud-pull-duration-value"
                  className="min-w-[4.5rem] text-center font-bold text-white"
                >
                  {pullDurationLabel}
                </span>
                <button
                  type="button"
                  data-testid="hud-pull-duration-inc"
                  aria-label="Increase pull duration by 15 seconds"
                  disabled={pullDurationSec >= GROUP_RIDE_MAX_PULL_DURATION_SEC}
                  onClick={() =>
                    onChangeGroupRidePullDuration(stepGroupRidePullDuration(pullDurationSec, 1))
                  }
                  className="w-6 h-5 flex items-center justify-center font-bold bg-[#121824] hover:bg-[#25314B] disabled:opacity-35 disabled:cursor-not-allowed border border-[#2C3B59] text-[#FFD700] cursor-pointer"
                >
                  +
                </button>
                <span className="text-[10.5px] text-slate-400 hidden sm:inline ml-1">
                  15s–2m (15s steps)
                </span>
              </div>
            </div>
          )}

          {/* Row 2: Playable Watts Slider, Quick Presets (AI Sim Mode) + W', Glycogen & Gel Absorption Row */}
          {(showAiSimCockpit || showFuelingRowOnly) && (
            <div
              data-testid="sim-power-cockpit"
              className="bg-slate-950/50 border border-white/10 rounded px-2 py-1.5 flex flex-col gap-1.5"
            >
              {showAiSimCockpit && (
                <>
                  {/* Cockpit Header: Mode Toggle + Live Output + Physiology State */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center border border-[#2C3B59] bg-[#121824] shrink-0">
                      <button
                        type="button"
                        data-testid="sim-mode-auto-btn"
                        onClick={() => onSetSimPowerMode?.('ai-auto')}
                        title="Let AI pacing and auto-gel logic control your rider"
                        className={`px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap transition-colors ${
                          simPowerMode === 'ai-auto'
                            ? 'bg-[#00E5FF] text-[#121824]'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        AI Auto
                      </button>
                      <button
                        type="button"
                        data-testid="sim-mode-manual-btn"
                        onClick={() => {
                          onSetSimPowerMode?.('manual');
                          onSetSimTargetWatts?.(sliderWatts);
                        }}
                        title="Direct computer watts control with W' cap, glycogen bonk, and manual gels"
                        className={`px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider cursor-pointer whitespace-nowrap transition-colors ${
                          simPowerMode === 'manual'
                            ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Manual
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5 tabular-nums min-w-0">
                      <span
                        data-testid="sim-live-watts"
                        className="text-sm font-bold text-white leading-none"
                      >
                        {liveWatts}W
                      </span>
                      <span className="text-[11px] text-slate-400 leading-none">
                        {wkgText} w/kg
                      </span>
                      {player.isBonked || glycogenPct <= 0 ? (
                        <span
                          data-testid="sim-physio-state"
                          className="px-1.5 py-0.5 text-[10px] font-bold uppercase bg-[#E52521]/25 border border-[#E52521] text-red-300 whitespace-nowrap"
                        >
                          BONKED
                        </span>
                      ) : simPowerMode === 'manual' && manualEval.capReason === 'w-prime' ? (
                        <span
                          data-testid="sim-physio-state"
                          className="px-1.5 py-0.5 text-[10px] font-bold uppercase bg-amber-500/20 border border-amber-400 text-amber-300 whitespace-nowrap"
                        >
                          W&apos; CAP
                        </span>
                      ) : simPowerMode === 'manual' ? (
                        <span
                          data-testid="sim-physio-state"
                          className="px-1.5 py-0.5 text-[10px] font-bold uppercase bg-[#FFD700]/15 border border-[#FFD700]/60 text-[#FFD700] whitespace-nowrap"
                        >
                          TGT {sliderWatts}W
                        </span>
                      ) : (
                        <span
                          data-testid="sim-physio-state"
                          className="px-1.5 py-0.5 text-[10px] font-bold uppercase bg-[#00E5FF]/15 border border-[#00E5FF]/50 text-[#00E5FF] whitespace-nowrap"
                        >
                          AUTO
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Continuous Watts Slider with CP Anchor Marker */}
                  <div className="flex flex-col gap-0.5">
                    <div className="relative flex items-center">
                      {/* CP Tick Marker */}
                      <div
                        aria-hidden="true"
                        style={{ left: `${cpMarkerPct}%` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#00E5FF]/80 z-0"
                      />
                      <input
                        type="range"
                        data-testid="sim-watts-slider"
                        aria-label="Target Watts"
                        min={0}
                        max={maxSprintWatts}
                        step={MANUAL_WATTS_STEP}
                        value={sliderWatts}
                        disabled={player.hasFinished}
                        onChange={(e) => {
                          const nextWatts = Number(e.target.value);
                          onSetSimTargetWatts?.(nextWatts);
                        }}
                        className="relative z-10 w-full h-3.5 accent-[#FFD700] bg-transparent cursor-pointer disabled:opacity-40"
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums leading-none">
                      <span>0W</span>
                      <span className="text-[#00E5FF]">CP {proCp}W</span>
                      <span className="hidden sm:inline text-slate-500">[↑/↓ ±25W]</span>
                      <span>MAX {maxSprintWatts}W</span>
                    </div>
                  </div>

                  {/* 5 Quick Effort Presets */}
                  <div className="grid grid-cols-5 gap-1">
                    {effortPresets.map((preset) => {
                      const isSelectedPreset =
                        simPowerMode === 'manual' &&
                        Math.abs(sliderWatts - preset.watts) <= MANUAL_WATTS_STEP;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-testid={`sim-preset-${preset.id}`}
                          disabled={player.hasFinished}
                          onClick={() => onSetSimTargetWatts?.(preset.watts)}
                          title={preset.title}
                          className={`px-1 py-0.5 text-[11px] font-bold border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                            isSelectedPreset
                              ? preset.id === 'sprint' || preset.id === 'attack'
                                ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                                : 'bg-[#00E5FF] border-white text-[#121824]'
                              : 'bg-[#1A2234] border-[#2C3B59] text-slate-200 hover:border-[#FFD700] hover:text-[#FFD700]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}

              {/* W' Balance, Glycogen & Take Gel Row */}
              <div
                className={`flex items-center gap-2 ${
                  showAiSimCockpit ? 'pt-0.5 border-t border-[#1E2A42]' : ''
                }`}
              >
                {/* W' Balance Gauge */}
                <div className="flex-1 min-w-0" data-testid="sim-wprime-gauge">
                  <div className="flex items-center justify-between text-[10.5px] leading-tight tabular-nums">
                    <span className="text-slate-400 font-bold">W&apos;</span>
                    <span
                      className={`font-bold ${
                        wPrimePct <= 15
                          ? 'text-red-400'
                          : wPrimePct <= 40
                          ? 'text-amber-300'
                          : 'text-[#00E5FF]'
                      }`}
                    >
                      {wPrimeKj}kJ ({wPrimePct}%)
                    </span>
                  </div>
                  <div className="h-1.5 bg-[#1A2234] border border-[#2C3B59] overflow-hidden mt-0.5">
                    <div
                      className={`h-full transition-[width] duration-150 ${
                        wPrimePct <= 15
                          ? 'bg-[#E52521]'
                          : wPrimePct <= 40
                          ? 'bg-amber-400'
                          : 'bg-[#00E5FF]'
                      }`}
                      style={{ width: `${wPrimePct}%` }}
                    />
                  </div>
                </div>

                {/* Glycogen Gauge with Gradual Gut Absorption Overlay */}
                <div className="flex-1 min-w-0" data-testid="sim-glycogen-gauge">
                  <div className="flex items-center justify-between text-[10.5px] leading-tight tabular-nums gap-1">
                    <span className="text-slate-400 font-bold flex items-center gap-1 min-w-0">
                      <span>GLY</span>
                      {isAbsorbingGel && (
                        <span
                          data-testid="sim-gel-absorption-rate"
                          title={
                            isAboveCpNow
                              ? 'Riding above Critical Power — gut gel absorption throttled to 0.5x rate'
                              : 'Absorbing gel from gut at full 1.0x rate (+0.8%/min)'
                          }
                          className={`text-[9.5px] font-bold truncate ${
                            isAboveCpNow ? 'text-amber-300' : 'text-[#00E5FF]'
                          }`}
                        >
                          +{activeGelPctPoints.toFixed(1)}%{isAboveCpNow ? ' 0.5x' : ''}
                        </span>
                      )}
                    </span>
                    <span
                      className={`font-bold shrink-0 ${
                        glycogenPct <= 15
                          ? 'text-red-400'
                          : glycogenPct <= 40
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                      }`}
                    >
                      {glycogenPct}%
                    </span>
                  </div>
                  <div className="h-1.5 bg-[#1A2234] border border-[#2C3B59] overflow-hidden mt-0.5 relative flex">
                    <div
                      className={`h-full transition-[width] duration-150 ${
                        glycogenPct <= 15
                          ? 'bg-[#E52521]'
                          : glycogenPct <= 40
                          ? 'bg-amber-400'
                          : 'bg-emerald-400'
                      }`}
                      style={{ width: `${glycogenPct}%` }}
                    />
                    {isAbsorbingGel && glycogenPct < 100 && (
                      <div
                        data-testid="sim-gel-queued-bar"
                        className={`h-full transition-[width] duration-150 ${
                          isAboveCpNow ? 'bg-amber-300/45' : 'bg-[#00E5FF]/55'
                        }`}
                        style={{
                          width: `${Math.min(
                            100 - glycogenPct,
                            Math.max(1, Math.round(activeGelRemaining * 100))
                          )}%`,
                        }}
                      />
                    )}
                  </div>
                  {isAbsorbingGel && (
                    <div
                      data-testid="sim-gel-absorption-progress"
                      className="h-[2px] bg-[#121824] overflow-hidden mt-[1px]"
                      title={`Gut absorption progress: ${absorptionProgressPct}% complete (${activeGelPctPoints.toFixed(1)}% remaining)`}
                    >
                      <div
                        className={`h-full transition-[width] duration-150 ${
                          isAboveCpNow ? 'bg-amber-400' : 'bg-[#00E5FF]'
                        }`}
                        style={{ width: `${absorptionProgressPct}%` }}
                      />
                    </div>
                  )}
                </div>

                {/* Take Gel Button with 2-Slot Pocket Indicator (gels / 2) */}
                {onTakeGel && (
                  <button
                    type="button"
                    data-testid="sim-take-gel-btn"
                    onClick={onTakeGel}
                    disabled={!canTakeGelNow}
                    title={
                      isAbsorbingGel
                        ? `Absorbing gel (+${activeGelPctPoints.toFixed(1)}% remaining in gut · ${
                            isAboveCpNow ? '0.5x rate above CP' : '1.0x normal rate'
                          }) — strict 1-gel gut cap`
                        : gelsRemaining <= 0
                        ? '0/2 gels in pockets — cross a Feed Station at <=125% CP to restock +1 gel'
                        : `Shortcut [G]: Consume an energy gel (+12% Glycogen absorbed over 15m · ${gelsRemaining}/${maxGels} available)`
                    }
                    className={`relative overflow-hidden shrink-0 px-2 py-1 text-[11px] font-bold border transition-colors whitespace-nowrap tabular-nums flex items-center gap-1.5 ${
                      canTakeGelNow
                        ? 'bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-400 text-emerald-300 cursor-pointer'
                        : isAbsorbingGel
                        ? 'bg-[#121E2B] border-[#00E5FF]/60 text-[#00E5FF] cursor-not-allowed'
                        : 'bg-[#1A2234] border-[#222D44] text-slate-500 cursor-not-allowed'
                    }`}
                  >
                    {isAbsorbingGel && (
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-y-0 left-0 ${
                          isAboveCpNow ? 'bg-amber-400/15' : 'bg-[#00E5FF]/15'
                        }`}
                        style={{ width: `${absorptionProgressPct}%` }}
                      />
                    )}
                    {/* Visual 2-Gel Pocket Slot Icons */}
                    <span
                      data-testid="sim-gel-slots"
                      className="relative z-10 inline-flex items-center gap-0.5"
                      aria-label={`${gelsRemaining} of ${maxGels} gels in pockets`}
                    >
                      {Array.from({ length: maxGels }).map((_, slotIdx) => {
                        const isFilled = slotIdx < gelsRemaining;
                        return (
                          <span
                            key={slotIdx}
                            data-testid={`sim-gel-slot-${slotIdx}`}
                            className={`inline-block w-1.5 h-3 border ${
                              isFilled
                                ? canTakeGelNow
                                  ? 'bg-emerald-400 border-emerald-200'
                                  : 'bg-[#FFD700] border-[#FFE97F]'
                                : 'bg-transparent border-slate-600'
                            }`}
                          />
                        );
                      })}
                    </span>
                    <span className="relative z-10">
                      {isAbsorbingGel
                        ? `${gelsRemaining}/${maxGels} · +${activeGelPctPoints.toFixed(1)}%`
                        : `Gel ${gelsRemaining}/${maxGels}`}
                    </span>
                    {canTakeGelNow && (
                      <span className="relative z-10 px-1 text-[9.5px] leading-tight border bg-[#121824] border-emerald-500/50 text-[#FFD700]">
                        G
                      </span>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};

