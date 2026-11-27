/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  BluetoothTelemetryState,
  CourseRoute,
  PelotonGroup,
  RaceCommentary,
  RiderState,
  TeamOrder,
  UserPowerProfile,
} from '../game/types.ts';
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

interface RaceHudOverlaysProps {
  player: RiderState;
  focusedRiderId: string;
  groups: PelotonGroup[];
  commentary?: RaceCommentary[];
  teamOrder: TeamOrder;
  hasDomestiques: boolean;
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
}

const TEAM_ORDER_OPTIONS: Array<{
  order: TeamOrder;
  shortcut: string;
  label: string;
  title: string;
}> = [
  {
    order: 'work',
    shortcut: '1',
    label: 'Pace',
    title: 'Shortcut [1]: Domestiques rotate & pull at threshold pace',
  },
  {
    order: 'sit-in',
    shortcut: '2',
    label: 'Sit In',
    title: 'Shortcut [2]: Domestiques tuck into wheels & conserve W’',
  },
  {
    order: 'chase',
    shortcut: '3',
    label: 'Lead Out',
    title: 'Shortcut [3]: High-tempo lead-out / bridge to group ahead',
  },
  {
    order: 'break',
    shortcut: '4',
    label: 'Break',
    title: 'Shortcut [4]: Launch a teammate up the road into the breakaway',
  },
];

export const RaceHudOverlays: React.FC<RaceHudOverlaysProps> = ({
  player,
  focusedRiderId,
  groups,
  teamOrder,
  hasDomestiques,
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
}) => {
  const ladder = React.useMemo(
    () => buildGroupGapLadder(groups, player.id, 5),
    [groups, player.id]
  );

  const isBleTrainerConnected = bleState.trainerStatus === 'connected';

  const isGroupRide = isGroupRideRider(player);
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

  return (
    <>
      {/* RIGHT-HAND GROUPS & TIME GAPS LADDER */}
      <div
        data-testid="hud-group-gaps"
        className="absolute top-14 right-2.5 z-10 w-[232px] sm:w-[260px] bg-[#121824]/95 border-2 border-[#2C3B59] px-2.5 py-2 font-mono shadow-lg select-none"
      >
        <div className="border-b border-[#2C3B59] pb-1.5 mb-1.5">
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
                  {entry.intervalConnectorText && (
                    <div className="pl-2 py-0.5 text-xs text-slate-400 font-mono">
                      {entry.intervalConnectorText}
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
                        : `Click to watch ${entry.labelText}`
                    }
                    data-testid={
                      entry.isPlayerGroup
                        ? 'hud-group-row-player'
                        : `hud-group-row-${entry.groupNumber}`
                    }
                    className={`w-full text-left px-1.5 py-1 flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
                      entry.isPlayerGroup
                        ? 'bg-[#1A2234] border border-[#FFD700] text-[#FFD700] font-bold'
                        : 'border border-transparent hover:border-[#2C3B59] hover:bg-[#1A2234] text-slate-200 font-normal'
                    }`}
                  >
                    <span className="truncate">{entry.labelText}</span>
                    {entry.isPlayerGroup && (
                      <span className="shrink-0 text-[10.5px] px-1 py-0.5 bg-[#FFD700] text-[#121824] font-bold uppercase">
                        YOU
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>
      </div>

      {/* BOTTOM-RIGHT UNDER-THE-ROAD DOCK: TEAM ORDERS [1-4] / TRAINING PACE [1-5] + YELL */}
      <div
        data-testid="hud-trainer-commands"
        className={`absolute bottom-2 right-2.5 z-20 ${
          isGroupRide
            ? 'w-[490px] sm:w-[620px] lg:w-[680px]'
            : 'w-[360px] sm:w-[445px] lg:w-[485px]'
        } bg-[#121824]/95 border-2 border-[#2C3B59] px-2 py-1.5 font-mono shadow-lg select-none flex flex-col gap-1.5`}
      >
        {/* Row 1: Team Orders / Training Pace + Yell / Cam Reset */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 flex-1 min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#FFD700] shrink-0 mr-0.5">
              {isGroupRide ? 'Pace' : 'Team'}
            </span>
            <div className={`grid ${isGroupRide ? 'grid-cols-5' : 'grid-cols-4'} gap-1 flex-1`}>
              {(isGroupRide ? GROUP_RIDE_ORDER_OPTIONS : TEAM_ORDER_OPTIONS).map((opt) => {
                const isActive = teamOrder === opt.order;
                const buttonLabel =
                  'shortLabel' in opt ? opt.shortLabel : opt.label;
                const buttonTitle =
                  'description' in opt ? opt.description : opt.title;
                const enabledLook = isGroupRide || hasDomestiques;
                return (
                  <button
                    key={opt.order}
                    type="button"
                    data-testid={`hud-team-order-${opt.order}`}
                    onClick={() => onSetTeamOrder(opt.order)}
                    title={buttonTitle}
                    className={`${isGroupRide ? 'px-1' : 'px-1.5'} py-1 text-xs font-bold border transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                        : enabledLook
                        ? 'bg-[#1A2234] border-[#2C3B59] text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                        : 'bg-[#1A2234]/60 border-[#222D44] text-slate-500'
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
                    <span className="truncate">{buttonLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {isBleTrainerConnected && onTriggerLap && (
              <button
                type="button"
                data-testid="hud-lap-button"
                onClick={onTriggerLap}
                title="Mark manual FIT Lap split [K]"
                className="px-1.5 py-1 text-xs font-bold border bg-[#1A2234] hover:bg-[#00E5FF]/20 border-[#00E5FF]/60 hover:border-[#00E5FF] text-[#00E5FF] transition-colors cursor-pointer tabular-nums whitespace-nowrap"
              >
                ⏱️ LAP{fitLapCount > 1 ? ` (${fitLapCount})` : ''}
              </button>
            )}
            {!isGroupRide && (
              <button
                type="button"
                onClick={onYellAtGroup}
                disabled={yellCooldownSec > 0}
                title="Shout at groupmates [Y] to pull harder in the paceline"
                className={`px-1.5 py-1 text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap ${
                  yellCooldownSec > 0
                    ? 'bg-[#1A2234] border-[#222D44] text-slate-600 cursor-not-allowed'
                    : 'bg-[#1A2234] hover:bg-[#FF5500]/25 border-[#2C3B59] hover:border-[#FFD700] text-[#FFD700]'
                }`}
              >
                {yellCooldownSec > 0 ? `📣 ${Math.ceil(yellCooldownSec)}s` : '📣 Yell'}
              </button>
            )}
            {focusedRiderId !== player.id && (
              <button
                type="button"
                onClick={() => onSelectRiderCamera(player.id)}
                title="Return camera to your chosen rider"
                className="px-1.5 py-1 text-xs font-bold bg-[#00E5FF] hover:bg-[#5CEFFF] border border-white/60 text-[#121824] cursor-pointer whitespace-nowrap"
              >
                🎯 Focus
              </button>
            )}
          </div>
        </div>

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
      </div>
    </>
  );
};
