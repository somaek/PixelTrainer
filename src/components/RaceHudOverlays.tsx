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
  calculateWindResistanceCoeff,
  getCrrForRoadType,
  getRoadSurfaceLabel,
} from '../game/physics.ts';
import {
  buildDrivetrainScalingSummary,
  computeEffectiveGearCwMultiplier,
} from '../game/drivetrain.ts';
import {
  GROUP_RIDE_MAX_PULL_DURATION_SEC,
  GROUP_RIDE_MIN_PULL_DURATION_SEC,
  GROUP_RIDE_ORDER_OPTIONS,
  GROUP_RIDE_PULL_DURATION_SEC,
  clampGroupRidePullDuration,
  formatGroupRidePullDuration,
  getGroupRideOrderMeta,
  isGroupRideRider,
  stepGroupRidePullDuration,
} from '../game/groupRide.ts';

interface RaceHudOverlaysProps {
  player: RiderState;
  focusedRiderId: string;
  groups: PelotonGroup[];
  commentary: RaceCommentary[];
  teamOrder: TeamOrder;
  hasDomestiques: boolean;
  yellCooldownSec: number;
  bleState: BluetoothTelemetryState;
  trainerProfile: UserPowerProfile;
  activeRoute?: CourseRoute | null;
  currentRoadType?: 'tarmac' | 'cobbles' | 'sterrato';
  altitudeMeters: number;
  onSelectRiderCamera: (riderId: string) => void;
  onSetTeamOrder: (order: TeamOrder) => void;
  onYellAtGroup: () => void;
  onOpenTrainerModal: () => void;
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
  commentary,
  teamOrder,
  hasDomestiques,
  yellCooldownSec,
  bleState,
  trainerProfile,
  activeRoute = null,
  currentRoadType = 'tarmac',
  altitudeMeters,
  onSelectRiderCamera,
  onSetTeamOrder,
  onYellAtGroup,
  onOpenTrainerModal,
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
  const liveHumanWatts = isBleTrainerConnected ? bleState.rawPowerWatts : 0;

  const playerWPrimePct = Math.max(
    0,
    Math.min(100, Math.round((player.wPrimeBal / Math.max(1, player.wPrimeMax)) * 100))
  );
  const playerGlycogenPct = Math.max(0, Math.min(100, Math.round(player.glycogenPercent)));
  const playerRoleBadge = player.hasFinished
    ? 'FIN'
    : player.isBonked
    ? 'BONK'
    : player.targetRole === 'super-tuck'
    ? 'TUCK'
    : player.targetRole.toUpperCase();

  const drivetrainSummary = React.useMemo(
    () => buildDrivetrainScalingSummary(trainerProfile, player, activeRoute),
    [trainerProfile, player.phenotype, player.archetype, activeRoute]
  );

  // Live FTMS SIM parameters (from bluetooth manager or computed directly for instant 60Hz responsiveness)
  const gradeScale = (trainerProfile.trainerDifficultyPercent ?? 100) / 100;
  const simGradePct =
    bleState.simTelemetry?.gradePercent ??
    Math.round(player.currentGradient * 100 * gradeScale * 10) / 10;
  const simCrr = bleState.simTelemetry?.crr ?? getCrrForRoadType(currentRoadType);
  const baseSimCw =
    bleState.simTelemetry?.cwKgPerM ??
    calculateWindResistanceCoeff({
      cdaBase: player.cdaBase,
      draftReduction: player.draftBenefit,
      posture: player.posture,
      altitudeMeters,
    });
  const simCw =
    bleState.simTelemetry?.effectiveCwKgPerM ??
    baseSimCw *
      computeEffectiveGearCwMultiplier(
        drivetrainSummary.gearScaleFactor,
        player.currentGradient
      );
  const draftPct = Math.round((player.draftBenefit ?? 0) * 100);
  const surfaceLabel = getRoadSurfaceLabel(currentRoadType);

  const isGroupRide = isGroupRideRider(player);
  const activeGroupOrderMeta = isGroupRide ? getGroupRideOrderMeta(teamOrder) : null;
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

  const latestRadio = commentary.length > 0 ? commentary[commentary.length - 1] : null;

  return (
    <>
      {/* RIGHT-HAND GROUPS & TIME GAPS LADDER */}
      <div
        data-testid="hud-group-gaps"
        className="absolute top-14 right-2.5 z-10 w-[232px] sm:w-[260px] bg-stone-950/92 border-2 border-stone-700 px-2.5 py-2 font-mono shadow-lg select-none"
      >
        <div className="border-b border-stone-800 pb-1.5 mb-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-amber-400">
              {isGroupRide ? 'Training Paceline' : 'Groups & Time Gaps'}
            </span>
            <span className="text-[11px] text-stone-400 shrink-0 tabular-nums">
              {isGroupRide
                ? activePullerSecsLeft !== null
                  ? `PULL ${activePullerSecsLeft}s / ${pullDurationLabel}`
                  : `${pullDurationLabel} PULLS`
                : `${groups.length} ${groups.length === 1 ? 'GRP' : 'GRPS'}`}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] tabular-nums">
            <span className="text-stone-400 uppercase tracking-wide">
              {isGroupRide ? 'Ride Time' : 'Race Time'}
            </span>
            <span
              data-testid="hud-race-elapsed-time"
              className="text-stone-100 font-bold tracking-wider"
            >
              {formatRaceElapsedTime(elapsedSeconds)}
            </span>
          </div>
        </div>

        <div className="flex flex-col text-[13px] leading-tight">
          {ladder.length === 0 ? (
            <div className="text-stone-400 text-xs py-1">Peloton together</div>
          ) : (
            ladder.map((entry) => {
              if (entry.kind === 'ellipsis') {
                return (
                  <div
                    key={entry.key}
                    data-testid="hud-group-ellipsis"
                    title={`${entry.hiddenGroupCount} group${entry.hiddenGroupCount > 1 ? 's' : ''} hidden (Groups ${entry.fromGroupNumber}–${entry.toGroupNumber})`}
                    className="pl-2 py-0.5 text-[13px] font-bold text-stone-500 tracking-widest"
                  >
                    …
                  </div>
                );
              }

              return (
                <React.Fragment key={entry.groupId}>
                  {entry.intervalConnectorText && (
                    <div className="pl-2 py-0.5 text-xs text-stone-400 font-mono">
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
                        ? 'bg-amber-950/90 border border-amber-400 text-amber-200 font-bold'
                        : 'border border-transparent hover:border-stone-700 hover:bg-stone-900 text-stone-200 font-normal'
                    }`}
                  >
                    <span className="truncate">{entry.labelText}</span>
                    {entry.isPlayerGroup && (
                      <span className="shrink-0 text-[10.5px] px-1 py-0.5 bg-amber-400 text-stone-950 font-bold uppercase">
                        YOU
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        {latestRadio && (
          <div
            title={latestRadio.message}
            className="mt-1.5 pt-1 border-t border-stone-800 text-[11px] text-stone-400 truncate"
          >
            📻 {latestRadio.message}
          </div>
        )}
      </div>

      {/* BOTTOM-RIGHT UNDER-THE-ROAD DOCK: TEAM ORDERS [1-4] + SMART TRAINER & SIM TELEMETRY */}
      <div
        data-testid="hud-trainer-commands"
        className="absolute bottom-2 right-2.5 z-20 w-[375px] sm:w-[468px] lg:w-[535px] bg-stone-950/92 border-2 border-stone-700 px-2.5 py-2 font-mono shadow-lg select-none flex flex-col gap-1.5"
      >
        {/* Row 1: Team Orders (Keys 1-4) + Yell / Cam Reset */}
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 flex-1 min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400 shrink-0 mr-0.5">
              {isGroupRide ? 'Pace' : 'Team'}
            </span>
            <div className="grid grid-cols-4 gap-1 flex-1">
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
                    className={`px-1.5 py-1 text-xs font-bold border transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                      isActive
                        ? 'bg-amber-600 border-amber-300 text-stone-950'
                        : enabledLook
                        ? 'bg-stone-900 border-stone-700 text-stone-200 hover:border-amber-500/70 hover:text-amber-200'
                        : 'bg-stone-900/60 border-stone-800 text-stone-500'
                    }`}
                  >
                    <span
                      className={`px-1 text-[10.5px] leading-tight border ${
                        isActive
                          ? 'bg-stone-950/20 border-stone-950/40 text-stone-950'
                          : 'bg-stone-950 border-stone-700 text-amber-400'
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
                className="px-1.5 py-1 text-xs font-bold border bg-stone-900 hover:bg-sky-950 border-stone-700 hover:border-sky-400 text-sky-300 transition-colors cursor-pointer tabular-nums whitespace-nowrap"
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
                    ? 'bg-stone-900 border-stone-800 text-stone-600 cursor-not-allowed'
                    : 'bg-stone-900 hover:bg-amber-950 border-stone-700 hover:border-amber-500 text-amber-300'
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
                className="px-1.5 py-1 text-xs font-bold bg-emerald-800 hover:bg-emerald-700 border border-emerald-400 text-white cursor-pointer whitespace-nowrap"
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
            className="flex items-center justify-between gap-2 bg-stone-900/80 border border-stone-800 px-2 py-1 text-xs tabular-nums"
          >
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 shrink-0">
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
                className="w-6 h-5 flex items-center justify-center font-bold bg-stone-800 hover:bg-stone-700 disabled:opacity-35 disabled:cursor-not-allowed border border-stone-600 text-amber-300 cursor-pointer"
              >
                -
              </button>
              <span
                data-testid="hud-pull-duration-value"
                className="min-w-[4.5rem] text-center font-bold text-amber-100"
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
                className="w-6 h-5 flex items-center justify-center font-bold bg-stone-800 hover:bg-stone-700 disabled:opacity-35 disabled:cursor-not-allowed border border-stone-600 text-amber-300 cursor-pointer"
              >
                +
              </button>
              <span className="text-[10.5px] text-stone-400 hidden sm:inline ml-1">
                15s–2m (15s steps)
              </span>
            </div>
          </div>
        )}

        {/* Row 2: Live BLE Smart Trainer OR AI Director Simulation Mode Status */}
        {isBleTrainerConnected ? (
          <div className="flex items-center justify-between gap-2 bg-emerald-950/40 border border-emerald-700/70 px-2 py-1 text-xs">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="inline-block w-2 h-2 bg-emerald-400 shrink-0" />
              <span className="text-emerald-300 font-bold truncate">
                {bleState.trainerName || 'BLE Trainer'}
              </span>
              <span className="text-stone-300">
                You <strong className="text-white">{liveHumanWatts}W</strong> → Pro{' '}
                <strong className="text-amber-300">{Math.round(player.power)}W</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenTrainerModal}
              className="px-1.5 py-0.5 bg-stone-900 hover:bg-stone-800 border border-emerald-600 text-emerald-300 text-[11px] font-bold uppercase shrink-0 cursor-pointer whitespace-nowrap"
            >
              ⚙️ BLE / CP
            </button>
          </div>
        ) : (
          <div
            data-testid="hud-ai-sim-status"
            className="flex items-center justify-between gap-2 bg-stone-900/90 border border-stone-800 px-2 py-1 text-xs tabular-nums"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="px-1.5 py-0.5 bg-amber-950/80 border border-amber-500/60 text-amber-300 text-[10.5px] font-bold uppercase shrink-0">
                AI SIM
              </span>
              <span className="text-stone-300 truncate">
                {isGroupRide && activeGroupOrderMeta
                  ? `${activeGroupOrderMeta.label} (${Math.round(activeGroupOrderMeta.pullMultiplier * 100)}%)`
                  : 'AI-paced'}{' '}
                · <strong className="text-amber-300">{Math.round(player.power)}W</strong>{' '}
                <span className="text-stone-400">
                  ({isGroupRide ? (player.pacelinePhase === 'pulling' ? 'PULL' : player.pacelinePhase === 'rotating-off' ? 'ROT' : 'DRAFT') : playerRoleBadge})
                </span>{' '}
                · W&apos;{' '}
                <strong
                  className={
                    playerWPrimePct <= 20
                      ? 'text-rose-400'
                      : playerWPrimePct <= 50
                      ? 'text-amber-300'
                      : 'text-sky-300'
                  }
                >
                  {playerWPrimePct}%
                </strong>{' '}
                · G <strong className="text-emerald-300">{playerGlycogenPct}%</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenTrainerModal}
              title="Pair a Bluetooth Smart Trainer to switch from AI Simulation Mode to live trainer control"
              className="px-1.5 py-0.5 bg-sky-950 hover:bg-sky-900 border border-sky-500 text-sky-200 text-[11px] font-bold uppercase shrink-0 cursor-pointer whitespace-nowrap"
            >
              📡 Pair BLE
            </button>
          </div>
        )}

        {/* Row 3: Live Road, Aero & Virtual Gearing Telemetry */}
        <div
          data-testid="hud-sim-telemetry"
          className="flex flex-col gap-0.5 text-[11px] text-stone-400 pt-0.5 border-t border-stone-800/90 tabular-nums"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="uppercase font-bold text-stone-500">
              {isBleTrainerConnected ? 'SIM Mode' : 'Course'}
            </span>
            <span>
              Grade:{' '}
              <strong
                className={
                  simGradePct > 3
                    ? 'text-rose-400'
                    : simGradePct < -2
                    ? 'text-sky-300'
                    : 'text-stone-200'
                }
              >
                {simGradePct > 0 ? '+' : ''}
                {simGradePct.toFixed(1)}%
              </strong>
            </span>
            <span>
              Wind Cw:{' '}
              <strong className={draftPct > 5 ? 'text-emerald-300' : 'text-stone-200'}>
                {simCw.toFixed(2)}
              </strong>{' '}
              {draftPct > 1 ? `(-${draftPct}% draft)` : '(still air)'}
            </span>
            <span>
              Roll:{' '}
              <strong
                className={
                  currentRoadType === 'cobbles'
                    ? 'text-amber-300'
                    : currentRoadType === 'sterrato'
                    ? 'text-yellow-200'
                    : 'text-stone-200'
                }
              >
                {surfaceLabel} {simCrr.toFixed(4)}
              </strong>
            </span>
          </div>
          <div
            data-testid="hud-virtual-gearing"
            className="flex items-center justify-between gap-2 text-[10.5px] text-stone-400/90"
          >
            <span className="truncate">{drivetrainSummary.hudText}</span>
            <span className="shrink-0 text-stone-500">
              Bike: {drivetrainSummary.userGearingLabel}
            </span>
          </div>
        </div>
      </div>
    </>
  );
};
