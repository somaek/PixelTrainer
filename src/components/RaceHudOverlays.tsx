/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  BluetoothTelemetryState,
  BreakawayCoopChoice,
  ChaingangIntensity,
  CourseRoute,
  GroupChaingangState,
  PelotonGroup,
  PlayerLaneSide,
  RaceCommentary,
  RiderState,
  TeamOrder,
  TrainingStyle,
  UserPowerProfile,
} from '../game/types.ts';
import type { RaceFormationHudSummary } from '../game/pacelineCoordinator.ts';
import {
  CHAINGANG_INTENSITY_PRESETS,
  CHAINGANG_MIN_RIDERS,
  getChaingangIntensityMeta,
  isChaingangField,
  isChaingangRegroupMode,
  isTrainingPacelineState,
} from '../game/chaingang.ts';
import { getEffectivePlayerLaneSide } from '../game/playerLaneSide.ts';
import { PlayerSprintTrainHudStatus } from '../game/sprintTrain.ts';
import { DomestiquePilotHudStatus } from '../game/domestiquePilot.ts';
import { TeamTacticsHudSnapshot } from '../game/teamTactics.ts';
import { getRiderLastName } from '../game/riderNames.ts';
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
import { formatHudWPrimeKj } from '../game/hudDisplayPrefs.ts';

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
  currentRoadType?: 'tarmac' | 'cobbles' | 'sterrato' | 'ribinou';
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
  pacelineDebugEnabled?: boolean;
  onTogglePacelineDebug?: () => void;
  onSetPlayerLaneSide?: (side: PlayerLaneSide | null) => void;
  sprintTrainHud?: PlayerSprintTrainHudStatus | null;
  teamTacticsHud?: TeamTacticsHudSnapshot | null;
  onFormSprintTrain?: () => void;
  onFullGasSprintTrain?: () => void;
  domestiquePilotHud?: DomestiquePilotHudStatus | null;
  onToggleDomestiquePilot?: () => void;
  bottomOffsetPx?: number;
  embedded?: boolean;
  chaingangState?: GroupChaingangState | null;
  onChangeChaingangIntensity?: (next: ChaingangIntensity) => void;
  onChaingangRegroup?: () => void;
  onChaingangRoll?: () => void;
  isCareerAdaptiveTrainingHud?: boolean;
  isCareerCompanionEscortHud?: boolean;
  hideTeamControls?: boolean;
  smallScreenMode?: boolean;
}

export interface HudGroupGapsPanelProps {
  player: RiderState;
  groups: PelotonGroup[];
  elapsedSeconds?: number;
  groupRidePullDurationSec?: number;
  totalActiveRiders?: number;
  chaingangState?: GroupChaingangState | null;
  onSwitchTrainingStyle?: (nextStyle: TrainingStyle) => void;
  onSelectRiderCamera: (riderId: string) => void;
  raceFormationHud?: RaceFormationHudSummary | null;
  isCareerEscortActive?: boolean;
  isBotErgRacePackActive?: boolean;
  smallScreenMode?: boolean;
}

const RACE_BASE_ORDER_OPTIONS: Array<{
  order: TeamOrder;
  shortcut: string;
  label: string;
  title: string;
}> = [
  {
    order: 'sit-in',
    shortcut: '1',
    label: 'Sit In',
    title: 'Shortcut [1] Sit In: Unassigned domestiques draft deep to recover W’; assigned Protectors hold your nose automatically',
  },
  {
    order: 'control',
    shortcut: '2',
    label: 'Control',
    title: 'Shortcut [2] Control (Smart Gatekeeper): Steady front tempo, leash low-threat breaks, and auto-surge on dangerous GC/stage rivals',
  },
  {
    order: 'chase',
    shortcut: '3',
    label: 'Chase Break',
    title: 'Shortcut [3] Chase: Joins Chase Coalition for distant breaks (>60s) or triggers immediate Panic Close turns (<=60s)',
  },
  {
    order: 'break',
    shortcut: '4',
    label: 'Attack',
    title: 'Shortcut [4] Attack: Dispatches your best non-protecting domestique into the breakaway or tactical climb move',
  },
];

export const HudGroupGapsPanel: React.FC<HudGroupGapsPanelProps> = ({
  player,
  groups,
  elapsedSeconds = 0,
  groupRidePullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
  totalActiveRiders = 0,
  chaingangState = null,
  onSwitchTrainingStyle,
  onSelectRiderCamera,
  raceFormationHud = null,
  isCareerEscortActive = false,
  isBotErgRacePackActive = false,
  smallScreenMode = false,
}) => {
  const [isCollapsed, setIsCollapsed] = React.useState(Boolean(smallScreenMode));

  React.useEffect(() => {
    setIsCollapsed(Boolean(smallScreenMode));
  }, [smallScreenMode]);

  const ladder = React.useMemo(
    () => buildGroupGapLadder(groups, player.id, 5),
    [groups, player.id]
  );

  const isGroupRide = isGroupRideRider(player);
  const isConveyor = Boolean(isGroupRide && chaingangState && isChaingangField([player]));
  const isPacelineConveyor = isConveyor && isTrainingPacelineState(chaingangState);
  const isChaingang = isConveyor && !isPacelineConveyor;
  const isChaingangRegroup = isChaingang && isChaingangRegroupMode(chaingangState);
  const effectiveSquadCount =
    totalActiveRiders > 0
      ? totalActiveRiders
      : groups.reduce((sum, g) => sum + g.riderIds.length, 0);
  const canSwitchToChaingang = effectiveSquadCount >= CHAINGANG_MIN_RIDERS;
  const pullDurationSec = clampGroupRidePullDuration(
    isPacelineConveyor && typeof chaingangState?.pullDurationSec === 'number'
      ? chaingangState.pullDurationSec
      : groupRidePullDurationSec
  );
  const pullDurationLabel = formatGroupRidePullDuration(pullDurationSec);
  const playerGroup = groups.find((g) => g.riderIds.includes(player.id));
  const activePullerSecsLeft =
    isPacelineConveyor
      ? Math.max(0, Math.ceil(pullDurationSec - (chaingangState?.pullTimerSec ?? 0)))
      : isGroupRide && !isChaingang && playerGroup?.pacelineState
      ? Math.max(
          0,
          Math.ceil(playerGroup.pacelineState.pullDuration - playerGroup.pacelineState.phaseTimer)
        )
      : null;

  const showRaceFormationPill = Boolean(
    !isGroupRide &&
      !isCareerEscortActive &&
      !isBotErgRacePackActive &&
      raceFormationHud &&
      (raceFormationHud.mode === 'RACE_PACELINE' || raceFormationHud.mode === 'RACE_CHAINGANG')
  );
  const cueMeta =
    raceFormationHud?.playerCue === 'PULL'
      ? {
          label: 'PULL',
          className: 'bg-[#00E5FF]/20 border-[#00E5FF]/70 text-[#00E5FF]',
        }
      : raceFormationHud?.playerCue === 'ROTATE'
      ? {
          label: 'ROTATE OFF',
          className: 'bg-amber-500/20 border-amber-400/75 text-amber-300',
        }
      : raceFormationHud?.playerCue === 'HOLD_WHEEL'
      ? {
          label: 'HOLD WHEEL',
          className: 'bg-slate-800/80 border-white/20 text-slate-200',
        }
      : raceFormationHud?.playerCue === 'SIT_ON'
      ? {
          label: 'SITTING ON',
          className: 'bg-slate-900/75 border-slate-600/60 text-slate-400',
        }
      : null;

  const playerLadderEntry = ladder.find(
    (entry): entry is Extract<(typeof ladder)[number], { kind: 'group' }> =>
      entry.kind === 'group' && entry.isPlayerGroup
  );
  const compactSummaryLabel = isChaingang
    ? isChaingangRegroup
      ? 'Chaingang · Regroup'
      : `Chaingang · ${Math.round((chaingangState?.cruiseSpeedMps ?? 11) * 3.6)} km/h`
    : isGroupRide
    ? activePullerSecsLeft !== null
      ? `Paceline · ${activePullerSecsLeft}s`
      : 'Paceline'
    : playerLadderEntry
    ? playerLadderEntry.isLeaderGroup
      ? `Leaders (${playerLadderEntry.riderCount})`
      : `Grp ${playerLadderEntry.groupNumber} ${playerLadderEntry.clockGapText}`
    : `${groups.length} ${groups.length === 1 ? 'GRP' : 'GRPS'}`;

  return (
    <>
    {isCollapsed ? (
      <button
        type="button"
        data-testid="hud-group-gaps"
        data-collapsed="true"
        aria-expanded={false}
        title="Expand Groups & Gaps panel"
        onClick={() => setIsCollapsed(false)}
        className={`pointer-events-auto w-full shrink-0 bg-slate-950/88 hover:bg-slate-900/92 border border-white/15 hover:border-[#FFD700]/75 rounded-lg font-mono shadow-lg select-none cursor-pointer flex items-center justify-between gap-2 text-left transition-colors ${
          smallScreenMode ? 'px-2.5 py-1.5' : 'px-2.5 py-1'
        }`}
      >
        <span
          className={`flex items-center gap-1 min-w-0 ${
            smallScreenMode ? 'text-[13px]' : 'text-[11px]'
          }`}
        >
          <span className="text-slate-400 shrink-0" aria-hidden="true">▸</span>
          <span className="font-bold text-[#FFD700] truncate">{compactSummaryLabel}</span>
        </span>
        <span
          data-testid="hud-race-elapsed-time"
          className={`${
            smallScreenMode ? 'text-[13px]' : 'text-[11px]'
          } text-white font-bold tabular-nums shrink-0`}
        >
          {formatRaceElapsedTime(elapsedSeconds)}
        </span>
      </button>
    ) : (
    <div
      data-testid="hud-group-gaps"
      data-collapsed="false"
      className="pointer-events-auto w-full max-h-[236px] min-h-[76px] shrink flex flex-col overflow-hidden bg-slate-950/90 border border-white/15 rounded-lg px-2.5 py-1.5 font-mono shadow-lg select-none"
    >
      <div className="shrink-0 border-b border-white/10 pb-1.5 mb-1">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="hud-group-gaps-toggle"
            aria-expanded={true}
            title="Collapse Groups & Gaps into compact strip"
            onClick={() => setIsCollapsed(true)}
            className="flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-[#FFD700] hover:text-[#FFE44D] whitespace-nowrap cursor-pointer text-left"
          >
            <span className="text-slate-400 text-[10px]" aria-hidden="true">▾</span>
            <span>
              {isChaingang
                ? 'Chaingang'
                : isGroupRide
                ? 'Training Paceline'
                : 'Groups & Gaps'}
            </span>
          </button>
          <span className="text-[11px] text-[#00E5FF] shrink-0 tabular-nums whitespace-nowrap">
            {isChaingangRegroup
              ? 'REGROUP · 60%'
              : isChaingang
              ? `${Math.round((chaingangState?.cruiseSpeedMps ?? 11) * 3.6)} km/h`
              : isGroupRide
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
        {isGroupRide && onSwitchTrainingStyle && (
          <div
            data-testid="hud-training-style-switcher"
            role="group"
            aria-label="Training formation mode"
            className="grid grid-cols-2 gap-1 mt-1.5 p-0.5 bg-slate-900/85 border border-white/10 rounded"
          >
            <button
              type="button"
              data-testid="hud-switch-paceline"
              aria-pressed={!isChaingang}
              onClick={() => {
                if (isChaingang) onSwitchTrainingStyle('paceline');
              }}
              title="Switch to Training Paceline (enters Warmup pace)"
              className={`px-1.5 py-0.5 text-[10.5px] font-bold rounded-[3px] transition-colors cursor-pointer whitespace-nowrap ${
                !isChaingang
                  ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                  : 'text-slate-300 hover:text-white hover:bg-white/5'
              }`}
            >
              Paceline
            </button>
            <button
              type="button"
              data-testid="hud-switch-chaingang"
              aria-pressed={isChaingang}
              disabled={!isChaingang && !canSwitchToChaingang}
              onClick={() => {
                if (!isChaingang) onSwitchTrainingStyle('chaingang');
              }}
              title={
                !isChaingang && !canSwitchToChaingang
                  ? `Chaingang requires at least ${CHAINGANG_MIN_RIDERS} riders`
                  : 'Switch to Chaingang (enters single-file Regroup at 60% CP until [6] Roll)'
              }
              className={`px-1.5 py-0.5 text-[10.5px] font-bold rounded-[3px] transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                isChaingang
                  ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                  : 'text-slate-300 hover:text-[#00E5FF] hover:bg-white/5'
              }`}
            >
              Chaingang
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto cp-scrollbar flex flex-col text-[12px] leading-tight pr-0.5">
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
                  className="pl-2 py-0.5 text-[12px] font-bold text-slate-500 tracking-widest"
                >
                  …
                </div>
              );
            }

            return (
              <React.Fragment key={entry.groupId}>
                {entry.intervalClockText && (
                  <div className="pl-2 py-0 text-[11px] text-slate-400 font-mono tabular-nums">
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
                  className={`w-full text-left px-1.5 py-0.5 rounded flex items-center justify-between gap-1.5 transition-colors cursor-pointer ${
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
                      <span className="text-[9.5px] px-1 py-0.5 bg-[#FFD700] text-[#121824] font-bold uppercase leading-none">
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
    )}
    {showRaceFormationPill && raceFormationHud && (
      <div
        data-testid="hud-race-formation-pill"
        className="pointer-events-none shrink-0 w-full bg-slate-950/90 border border-white/15 rounded-md px-2 py-1 font-mono shadow-md select-none flex items-center justify-between gap-2 text-[10.5px] tabular-nums"
      >
        <div className="min-w-0 flex items-center gap-1.5 truncate">
          <span className="font-bold uppercase tracking-wider text-slate-100 whitespace-nowrap">
            {raceFormationHud.mode === 'RACE_PACELINE'
              ? `PACELINE · ${raceFormationHud.workingCount}W`
              : `CHAINGANG · ${raceFormationHud.workingCount}W`}
          </span>
          {raceFormationHud.mode === 'RACE_PACELINE' &&
            raceFormationHud.playerCue === 'PULL' && (
              <span className="text-[#00E5FF] font-semibold whitespace-nowrap">
                {Math.max(0, Math.ceil(raceFormationHud.pullRemainingSec))}s
              </span>
            )}
          {raceFormationHud.mode === 'RACE_CHAINGANG' &&
            raceFormationHud.tailPocketCount > 0 && (
              <span className="text-slate-400 whitespace-nowrap">
                +{raceFormationHud.tailPocketCount} tail
              </span>
            )}
        </div>
        {cueMeta && (
          <span
            data-testid="hud-race-formation-cue"
            className={`shrink-0 px-1.5 py-0.5 border rounded text-[9.5px] font-bold uppercase tracking-wide leading-none whitespace-nowrap ${cueMeta.className}`}
          >
            {cueMeta.label}
          </span>
        )}
      </div>
    )}
    </>
  );
};

export const RaceHudOverlays: React.FC<RaceHudOverlaysProps> = ({
  player,
  focusedRiderId,
  groups,
  teamOrder,
  hasDomestiques,
  isDomestiqueMode,
  yellCooldownSec,
  bleState,
  trainerProfile,
  onSelectRiderCamera,
  onSetTeamOrder,
  onYellAtGroup,
  fitLapCount = 1,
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
  onSetPlayerLaneSide,
  sprintTrainHud = null,
  teamTacticsHud = null,
  onFormSprintTrain,
  onFullGasSprintTrain,
  domestiquePilotHud = null,
  onToggleDomestiquePilot,
  bottomOffsetPx = 142,
  embedded = false,
  chaingangState = null,
  onChangeChaingangIntensity,
  onChaingangRegroup,
  onChaingangRoll,
  isCareerAdaptiveTrainingHud = false,
  isCareerCompanionEscortHud = false,
  hideTeamControls = false,
  smallScreenMode = false,
}) => {
  void groups;

  const isBleTrainerConnected = bleState.trainerStatus === 'connected';
  const isGroupRide = isGroupRideRider(player);
  const isConveyor = Boolean(isGroupRide && chaingangState && isChaingangField([player]));
  const isPacelineConveyor = isConveyor && isTrainingPacelineState(chaingangState);
  const isChaingang = isConveyor && !isPacelineConveyor;
  const isChaingangRegroup = isChaingang && isChaingangRegroupMode(chaingangState);
  const chaingangMeta = isChaingang ? getChaingangIntensityMeta(chaingangState?.intensity) : null;
  const resolvedDomestiqueMode =
    isDomestiqueMode !== undefined ? isDomestiqueMode : isPlayerDomestiqueMode(player);
  const showTeamOrders =
    !hideTeamControls &&
    !isCareerAdaptiveTrainingHud &&
    (isGroupRide || (!resolvedDomestiqueMode && canIssueTeamOrders(player)));
  const showAiSimCockpit = !isBleTrainerConnected && Boolean(onSetSimTargetWatts);

  const pullDurationSec = clampGroupRidePullDuration(groupRidePullDurationSec);
  const pullDurationLabel = formatGroupRidePullDuration(pullDurationSec);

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
  const wPrimeKj = formatHudWPrimeKj({
    wPrimeBal,
    wPrimeMax,
    isBleTrainerConnected,
    trainerProfile,
  });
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
  const showGelHud = !isBleTrainerConnected;
  const showGelAbsorptionHud = showGelHud && isAbsorbingGel;
  const isAboveCpNow = liveWatts > proCp;
  const canTakeGelNow = showGelHud && !player.hasFinished && gelsRemaining > 0 && !isAbsorbingGel;
  const showFuelingRowOnly = !showAiSimCockpit;

  const wkgText = (liveWatts / Math.max(40, player.weightKg || 70)).toFixed(1);

  const showBreakawayStanceButton = Boolean(
    !isGroupRide &&
      breakawayCoopSession?.inSmallGroup &&
      !breakawayCoopSession.bannerVisible &&
      onSelectBreakawayCoopChoice
  );

  const isPacelineCardShowingRotate = Boolean(
    pullMeterState &&
      (pullMeterState.visible || pullMeterState.pacelineStripVisible) &&
      pullMeterState.canRotateOffNow
  );
  const isConveyorFrontPuller = Boolean(
    isPacelineConveyor &&
      player.chaingangPhase === 'ADVANCING' &&
      (player.chaingangSlot ?? 99) === 0
  );
  const showRotateOffButton = Boolean(
    !isCareerAdaptiveTrainingHud &&
      !isChaingang &&
      onRotateOff &&
      (pullMeterState?.canRotateOffNow || isConveyorFrontPuller) &&
      !isPacelineCardShowingRotate
  );
  const showLapButton = Boolean(isBleTrainerConnected && onTriggerLap);
  const showYellButton = !isGroupRide;
  const showFocusButton = focusedRiderId !== player.id;
  const showRoadSideControl = Boolean(
    !isCareerCompanionEscortHud && onSetPlayerLaneSide && !player.hasFinished
  );
  const rawRoadSide: PlayerLaneSide | null = player.playerLaneSide ?? null;
  const effectiveRoadSide = getEffectivePlayerLaneSide(player);
  const roadSideSecsLeft =
    rawRoadSide !== null
      ? Math.max(1, Math.ceil(player.playerLaneSideTimer ?? 45))
      : 0;
  const isRoadSideYielding = Boolean(rawRoadSide !== null && effectiveRoadSide === null);
  const showSprintTrainControl = Boolean(
    !hideTeamControls &&
      !isGroupRide &&
      !resolvedDomestiqueMode &&
      sprintTrainHud?.unlocked &&
      onFormSprintTrain &&
      onFullGasSprintTrain
  );

  const showDomestiquePilotControl = Boolean(
    !hideTeamControls &&
      !isCareerAdaptiveTrainingHud &&
      !isGroupRide &&
      resolvedDomestiqueMode &&
      domestiquePilotHud?.visible &&
      onToggleDomestiquePilot
  );

  const hasUtilityButtons =
    showBreakawayStanceButton ||
    showRotateOffButton ||
    showLapButton ||
    showYellButton ||
    showFocusButton;

  // Compact edge-pinned right dock (aligns cleanly in right column below Paceline Rotation)
  const dockWidthClass = embedded
    ? 'w-full shrink-0'
    : isGroupRide
    ? 'w-[276px] sm:w-[292px] max-w-[calc(52vw-12px)]'
    : 'w-[272px] sm:w-[288px] max-w-[calc(52vw-12px)]';

  return (
    <>
      {/* RIGHT-COLUMN COMMAND DOCK: ORDERS + ROAD SIDE + ACTIONS + STREAMLINED SIM/FUELING */}
      {(showTeamOrders || showDomestiquePilotControl || showRoadSideControl || hasUtilityButtons || showAiSimCockpit || showFuelingRowOnly) && (
        <div
          data-testid="hud-trainer-commands"
          className={`pointer-events-auto ${
            embedded ? '' : 'absolute right-2.5 z-20'
          } ${dockWidthClass} bg-slate-950/90 border border-white/15 rounded-lg p-2 font-mono shadow-lg select-none flex flex-col gap-1.5`}
          style={embedded ? undefined : { bottom: `${bottomOffsetPx}px` }}
        >
          {/* Section 1: Compact Team Orders (2x2 Grid) or Group Ride Pace Grid */}
          {showTeamOrders && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1.5 leading-none">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#FFD700]">
                  {isChaingang
                    ? 'Chaingang Pace'
                    : isGroupRide
                    ? 'Pace Zones'
                    : 'Orders'}
                </span>
                {isChaingang ? (
                  <span className="text-[10px] font-bold text-[#00E5FF] tabular-nums">
                    {isChaingangRegroup ? 'Regroup · 60% CP' : chaingangMeta?.zoneSummary || '2-LANE'}
                  </span>
                ) : isGroupRide && onChangeGroupRidePullDuration ? (
                  <div
                    data-testid="hud-pull-duration-selector"
                    className="flex items-center gap-1 text-[10.5px] tabular-nums"
                  >
                    <span className="text-slate-400">Pull</span>
                    <button
                      type="button"
                      data-testid="hud-pull-duration-dec"
                      aria-label="Decrease pull duration by 15 seconds"
                      disabled={pullDurationSec <= GROUP_RIDE_MIN_PULL_DURATION_SEC}
                      onClick={() =>
                        onChangeGroupRidePullDuration(stepGroupRidePullDuration(pullDurationSec, -1))
                      }
                      className="w-4 h-4 flex items-center justify-center font-bold bg-slate-900 hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed border border-white/15 rounded text-[#FFD700] cursor-pointer"
                    >
                      -
                    </button>
                    <span
                      data-testid="hud-pull-duration-value"
                      className="min-w-[2.4rem] text-center font-bold text-white"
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
                      className="w-4 h-4 flex items-center justify-center font-bold bg-slate-900 hover:bg-slate-800 disabled:opacity-35 disabled:cursor-not-allowed border border-white/15 rounded text-[#FFD700] cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                ) : (
                  !hasDomestiques && (
                    <span className="text-[9.5px] text-slate-500">Solo</span>
                  )
                )}
              </div>

              {isChaingang && onChangeChaingangIntensity ? (
                <div className="flex flex-col gap-1">
                  <div className="grid grid-cols-3 gap-1">
                    {CHAINGANG_INTENSITY_PRESETS.map((preset) => {
                      const isActive = chaingangState?.intensity === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          data-testid={`hud-chaingang-dock-preset-${preset.id}`}
                          aria-pressed={isActive}
                          onClick={() => onChangeChaingangIntensity(preset.id)}
                          title={`Shortcut [${preset.shortcut}] ${preset.label}: ${preset.detailText}`}
                          className={`px-1.5 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                            isActive
                              ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                              : 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                          }`}
                        >
                          <span
                            className={`text-[9.5px] font-bold ${
                              isActive ? 'text-[#121824]/80' : 'text-[#FFD700]'
                            }`}
                          >
                            {preset.shortcut}
                          </span>
                          <span className="truncate">
                            {preset.id === 'tempo' ? 'Tempo' : preset.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* [5] Regroup / [6] Roll Chaingang Formation Controls */}
                  {(onChaingangRegroup || onChaingangRoll) && (
                    <div className="grid grid-cols-2 gap-1">
                      {onChaingangRegroup && (
                        <button
                          type="button"
                          data-testid="hud-chaingang-regroup"
                          aria-pressed={isChaingangRegroup}
                          onClick={onChaingangRegroup}
                          title="Shortcut [5] Regroup: Line up single file in current order with the front rider at 60% CP until you hit [6] Roll"
                          className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap ${
                            isChaingangRegroup
                              ? 'bg-sky-950/85 border-[#00E5FF]/80 text-[#00E5FF]'
                              : 'bg-slate-900/80 border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/20'
                          }`}
                        >
                          <span>{isChaingangRegroup ? 'Regrouping' : 'Regroup'}</span>
                          <span
                            className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                              isChaingangRegroup
                                ? 'bg-[#00E5FF]/15 border-[#00E5FF]/40 text-[#00E5FF]'
                                : 'bg-black/30 border-white/15 text-slate-400'
                            }`}
                          >
                            5
                          </span>
                        </button>
                      )}
                      {onChaingangRoll && (
                        <button
                          type="button"
                          data-testid="hud-chaingang-roll"
                          aria-pressed={!isChaingangRegroup}
                          disabled={!isChaingangRegroup}
                          onClick={onChaingangRoll}
                          title={`Shortcut [6] Roll: Start Chaingang two-lane rotation at ${chaingangMeta?.label || 'selected'} tempo`}
                          className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap disabled:cursor-default ${
                            !isChaingangRegroup
                              ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                              : 'bg-slate-900/80 border-amber-400/75 text-amber-300 hover:bg-amber-500/20'
                          }`}
                        >
                          <span>{!isChaingangRegroup ? 'Rolling' : 'Roll'}</span>
                          <span
                            className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                              !isChaingangRegroup
                                ? 'bg-[#121824]/15 border-[#121824]/30 text-[#121824]'
                                : 'bg-black/30 border-white/15 text-slate-400'
                            }`}
                          >
                            6
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : isGroupRide ? (
                <div className="grid grid-cols-3 gap-1">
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
                        className={`px-1.5 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap ${
                          isActive
                            ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                            : 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                        }`}
                      >
                        <span
                          className={`text-[9.5px] font-bold ${
                            isActive ? 'text-[#121824]/80' : 'text-[#FFD700]'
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
                <div className="flex flex-col gap-1">
                  {/* Context micro-status bar when an automatic sub-mode is active */}
                  {teamTacticsHud && (
                    (teamOrder === 'control' || teamOrder === 'work') && teamTacticsHud.gatekeeperActive ? (
                      <div
                        data-testid="hud-tactics-submode"
                        className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-amber-300 bg-amber-950/55 border border-amber-400/40 rounded px-1.5 py-0.5 leading-none"
                      >
                        <span>Gatekeeping</span>
                        <span className="tabular-nums text-amber-200/90">Auto-Surge</span>
                      </div>
                    ) : teamOrder === 'chase' && teamTacticsHud.hasActiveChaseTarget ? (
                      <div
                        data-testid="hud-tactics-submode"
                        className={`flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider rounded px-1.5 py-0.5 leading-none border ${
                          teamTacticsHud.chaseSubMode === 'panic'
                            ? 'text-rose-200 bg-rose-950/60 border-rose-400/50'
                            : 'text-sky-200 bg-sky-950/50 border-sky-400/40'
                        }`}
                      >
                        <span>
                          {teamTacticsHud.chaseSubMode === 'panic' ? 'Panic Close' : 'Coalition Chase'}
                        </span>
                        <span className="tabular-nums">{teamTacticsHud.activeThreatGapSec}s</span>
                      </div>
                    ) : teamTacticsHud.protectorsOnNoseCount > 0 ? (
                      <div
                        data-testid="hud-tactics-submode"
                        className="flex items-center justify-between gap-1 text-[10px] text-emerald-300/90 leading-none"
                      >
                        <span>Nose Shield</span>
                        <span className="tabular-nums font-bold">{teamTacticsHud.protectorsOnNoseCount} on wheel</span>
                      </div>
                    ) : null
                  )}

                  {/* Unified 6-Button Context-Aware Command Bar ([1]-[6]) */}
                  <div className="grid grid-cols-2 gap-1">
                    {RACE_BASE_ORDER_OPTIONS.map((opt) => {
                      const isActive =
                        teamOrder === opt.order ||
                        (opt.order === 'control' && teamOrder === 'work');
                      const enabledLook = hasDomestiques;
                      let dynamicLabel = opt.label;
                      if (opt.order === 'control' && teamTacticsHud) {
                        if (teamTacticsHud.gatekeeperActive) {
                          dynamicLabel = 'Gatekeep';
                        } else if (teamTacticsHud.controlSubStatus === 'climb-tempo') {
                          dynamicLabel = 'Mtn Tempo';
                        } else {
                          dynamicLabel = 'Control';
                        }
                      } else if (opt.order === 'chase' && teamTacticsHud) {
                        if (!teamTacticsHud.hasActiveChaseTarget) {
                          dynamicLabel = 'Chase';
                        } else if (teamTacticsHud.chaseSubMode === 'panic') {
                          dynamicLabel = 'Close Gap';
                        } else {
                          dynamicLabel = 'Chase Break';
                        }
                      }
                      return (
                        <button
                          key={opt.order}
                          type="button"
                          data-testid={`hud-team-order-${opt.order}`}
                          aria-pressed={isActive}
                          aria-label={`${opt.shortcut}: ${dynamicLabel}`}
                          onClick={() => onSetTeamOrder(opt.order)}
                          title={opt.title}
                          className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap ${
                            isActive
                              ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                              : enabledLook
                              ? 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                              : 'bg-slate-900/45 border-white/8 text-slate-500'
                          }`}
                        >
                          <span
                            data-testid={
                              isActive ? `hud-team-order-active-label-${opt.order}` : undefined
                            }
                          >
                            {dynamicLabel}
                          </span>
                          <span
                            className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                              isActive
                                ? 'bg-[#121824]/15 border-[#121824]/30 text-[#121824]'
                                : 'bg-black/30 border-white/15 text-slate-400'
                            }`}
                          >
                            {opt.shortcut}
                          </span>
                        </button>
                      );
                    })}

                    {/* [5] Form Train (Sprint Train vs. Mountain Train) */}
                    {onFormSprintTrain && (
                      <button
                        type="button"
                        data-testid="hud-sprint-train-form"
                        disabled={!sprintTrainHud?.unlocked && !sprintTrainHud?.hasActiveTrain}
                        onClick={onFormSprintTrain}
                        title={
                          sprintTrainHud?.hasActiveTrain
                            ? sprintTrainHud.targetKind === 'banner'
                              ? `Shortcut [5] Disband Sprint Train (${sprintTrainHud.targetBannerName || 'Sprint Banner'}): Release all riders back to independent racing`
                              : 'Shortcut [5] Disband Train: Release all riders from the train back to independent racing'
                            : sprintTrainHud?.unlocked
                            ? teamTacticsHud?.trainContextMode === 'mountain'
                              ? 'Shortcut [5] Mountain Train: Align up to 4 climbers ahead (ascending order) and immediately drive hard climb tempo'
                              : sprintTrainHud.targetKind === 'banner'
                              ? `Shortcut [5] Sprint Train for ${sprintTrainHud.targetBannerName || 'Sprint Banner'} (${(sprintTrainHud.distToTargetM / 1000).toFixed(1)} km · ${sprintTrainHud.bannerRemainingPointsPlaces ?? 0} pts places left): Align lead-out teammates ahead of your Protected Sprinter`
                              : 'Shortcut [5] Sprint Train: Align lead-out teammates ahead of your Protected Sprinter'
                            : sprintTrainHud?.lockedReason
                            ? `Shortcut [5] ${sprintTrainHud.lockedReason}`
                            : 'Shortcut [5] Unlocks within 5 km of a Sprint Banner (while points remain), inside final 10 km, or on sustained >= 4.5% climbs (Mountain Train)'
                        }
                        className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                          sprintTrainHud?.hasActiveTrain
                            ? 'bg-rose-950/85 border-rose-400/80 text-rose-200 hover:bg-rose-900/90'
                            : sprintTrainHud?.unlocked
                            ? 'bg-slate-900/80 border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/20'
                            : 'bg-slate-900/50 border-white/10 text-slate-500'
                        }`}
                      >
                        <span className="tabular-nums">
                          {sprintTrainHud?.hasActiveTrain
                            ? `Disband ${sprintTrainHud.connectedCount}/${sprintTrainHud.trainDepth}`
                            : teamTacticsHud?.trainContextMode === 'mountain'
                            ? 'Mtn Train'
                            : 'Sprint Train'}
                        </span>
                        <span
                          className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                            sprintTrainHud?.hasActiveTrain
                              ? 'bg-rose-400/15 border-rose-300/40 text-rose-200'
                              : 'bg-black/30 border-white/15 text-slate-400'
                          }`}
                        >
                          5
                        </span>
                      </button>
                    )}

                    {/* [6] Full Gas (Sprint Launch vs. Mountain Drill It) */}
                    {onFullGasSprintTrain && (
                      <button
                        type="button"
                        data-testid="hud-sprint-train-fullgas"
                        disabled={!sprintTrainHud?.canFullGas}
                        onClick={onFullGasSprintTrain}
                        title={
                          (sprintTrainHud?.trainMode ?? teamTacticsHud?.trainContextMode) === 'mountain'
                            ? 'Shortcut [6] Drill It: Burn-to-empty 115–130% CP mountain launchpad pull (auto-releases when you surge past wheel ahead)'
                            : sprintTrainHud?.targetKind === 'banner'
                            ? `Shortcut [6] Full Gas (${sprintTrainHud.targetBannerName || 'Sprint Banner'}): Start conservative mid-race lead-out pulls immediately with connected teammates`
                            : 'Shortcut [6] Full Gas: Start sequential lead-out pulls immediately with connected teammates'
                        }
                        className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                          sprintTrainHud?.fullGasActive
                            ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                            : sprintTrainHud?.canFullGas
                            ? 'bg-slate-900/80 border-amber-400/60 text-amber-300 hover:bg-amber-500/20'
                            : 'bg-slate-900/50 border-white/10 text-slate-500'
                        }`}
                      >
                        <span>
                          {sprintTrainHud?.fullGasActive
                            ? (sprintTrainHud?.trainMode ?? teamTacticsHud?.trainContextMode) === 'mountain'
                              ? 'Drilling'
                              : 'Pulling'
                            : (sprintTrainHud?.trainMode ?? teamTacticsHud?.trainContextMode) === 'mountain'
                            ? 'Drill It'
                            : 'Full Gas'}
                        </span>
                        <span
                          className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                            sprintTrainHud?.fullGasActive
                              ? 'bg-[#121824]/15 border-[#121824]/30 text-[#121824]'
                              : 'bg-black/30 border-white/15 text-slate-400'
                          }`}
                        >
                          6
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Active Train Status Readout */}
                  {sprintTrainHud && sprintTrainHud.hasActiveTrain && (
                    <div
                      data-testid="hud-sprint-train-control"
                      className="flex flex-col gap-0.5 pt-1 border-t border-white/10"
                    >
                      <div className="flex items-center justify-between gap-1.5 leading-none text-[10px]">
                        <span
                          data-testid="hud-sprint-train-status"
                          className={`tabular-nums font-bold truncate ${
                            sprintTrainHud.fullGasActive
                              ? 'text-amber-300'
                              : 'text-[#00E5FF]'
                          }`}
                        >
                          {sprintTrainHud.trainMode === 'mountain'
                            ? sprintTrainHud.phase === 'PULLING'
                              ? `MTN · ${sprintTrainHud.trainDepth}R${
                                  sprintTrainHud.lookBackWaiting ? ' · Wait' : ' · Drill It'
                                }`
                              : `MTN · ${sprintTrainHud.connectedCount}/${sprintTrainHud.trainDepth}${
                                  sprintTrainHud.lookBackWaiting ? ' · Wait' : ' · Tempo'
                                }`
                            : sprintTrainHud.targetKind === 'banner'
                            ? sprintTrainHud.phase === 'PULLING'
                              ? `SPRINT ${(sprintTrainHud.distToTargetM / 1000).toFixed(1)}k · ${sprintTrainHud.laneLabel}${
                                  sprintTrainHud.lookBackWaiting ? ' · Wait' : ' · Pull'
                                }`
                              : `SPRINT ${(sprintTrainHud.distToTargetM / 1000).toFixed(1)}k · ${sprintTrainHud.connectedCount}/${sprintTrainHud.trainDepth}`
                            : sprintTrainHud.phase === 'PULLING'
                            ? `${sprintTrainHud.laneLabel} · ${sprintTrainHud.trainDepth}R${
                                sprintTrainHud.lookBackWaiting ? ' · Wait' : ' · Pull'
                              }`
                            : `${sprintTrainHud.laneLabel} · ${sprintTrainHud.connectedCount}/${sprintTrainHud.trainDepth} Ready`}
                        </span>
                        {sprintTrainHud.frontPullerWPrimePct !== null && (
                          <span
                            className={`tabular-nums font-bold shrink-0 ${
                              sprintTrainHud.frontPullerWPrimePct <= 20
                                ? 'text-rose-400'
                                : 'text-[#00E5FF]'
                            }`}
                          >
                            W&apos; {sprintTrainHud.frontPullerWPrimePct}%
                          </span>
                        )}
                      </div>
                      {sprintTrainHud.frontPullerName && (
                        <div className="text-[10px] text-slate-300 truncate leading-none">
                          Lead: <strong className="text-white">{getRiderLastName(sprintTrainHud.frontPullerName)}</strong>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Section 1A: Domestique [5] Pilot Lock Control */}
          {showDomestiquePilotControl && domestiquePilotHud && onToggleDomestiquePilot && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1.5 leading-none">
                <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#FFD700]">
                  Pilot
                </span>
                {domestiquePilotHud.active && domestiquePilotHud.wheelGapM !== null ? (
                  <span
                    data-testid="hud-domestique-pilot-status"
                    className={`text-[10px] font-bold tabular-nums ${
                      domestiquePilotHud.leaderStatus === 'locked'
                        ? 'text-emerald-300'
                        : domestiquePilotHud.leaderStatus === 'closing' ||
                          domestiquePilotHud.leaderStatus === 'easing-back'
                        ? 'text-amber-300'
                        : 'text-rose-300'
                    }`}
                  >
                    {domestiquePilotHud.leaderStatus === 'easing-back'
                      ? domestiquePilotHud.overshootAheadM != null &&
                        domestiquePilotHud.overshootAheadM >= 0.2
                        ? `+${domestiquePilotHud.overshootAheadM.toFixed(1)}m · Easing back`
                        : 'Easing back'
                      : `${domestiquePilotHud.wheelGapM.toFixed(1)}m · ${
                          domestiquePilotHud.leaderStatus === 'locked'
                            ? 'Locked'
                            : domestiquePilotHud.leaderStatus === 'closing'
                            ? 'Closing'
                            : 'Stretched'
                        }`}
                  </span>
                ) : domestiquePilotHud.canEngage && domestiquePilotHud.readyLeaderName ? (
                  <span className="text-[9.5px] font-bold text-emerald-300 truncate">
                    {domestiquePilotHud.readyLeaderName} in draft
                  </span>
                ) : (
                  <span className="text-[9.5px] text-slate-500 truncate">Need leader behind</span>
                )}
              </div>
              <button
                type="button"
                data-testid="hud-domestique-pilot"
                aria-pressed={domestiquePilotHud.active}
                disabled={!domestiquePilotHud.active && !domestiquePilotHud.canEngage}
                onClick={onToggleDomestiquePilot}
                title={
                  domestiquePilotHud.active
                    ? `Shortcut [5] Release ${domestiquePilotHud.activeLeaderName || 'Leader'} back to independent racing`
                    : domestiquePilotHud.canEngage
                    ? `Shortcut [5] Pilot ${domestiquePilotHud.readyLeaderName || 'Leader'}: Lock them tightly onto your wheel to tow them through the pack`
                    : domestiquePilotHud.disabledReason || 'Put your leader in your draft pocket to enable Pilot'
                }
                className={`px-2 py-1 text-[11px] font-bold border rounded transition-colors flex items-center justify-between gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                  domestiquePilotHud.active
                    ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                    : domestiquePilotHud.canEngage
                    ? 'bg-slate-900/80 border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/20'
                    : 'bg-slate-900/50 border-white/10 text-slate-500'
                }`}
              >
                <span className="truncate tabular-nums">
                  {domestiquePilotHud.active
                    ? `Piloting · ${domestiquePilotHud.activeLeaderName || 'Leader'}`
                    : domestiquePilotHud.canEngage && domestiquePilotHud.readyLeaderName
                    ? `Pilot · ${domestiquePilotHud.readyLeaderName}`
                    : 'Pilot'}
                </span>
                <span
                  className={`px-1 py-[1px] rounded border text-[9.5px] font-bold leading-none tabular-nums shrink-0 ${
                    domestiquePilotHud.active
                      ? 'bg-[#121824]/15 border-[#121824]/30 text-[#121824]'
                      : 'bg-black/30 border-white/15 text-slate-400'
                  }`}
                >
                  5
                </span>
              </button>
            </div>
          )}

          {/* Section 1B: Tactical Road Side Selector (Left / Center / Right + 45s countdown) */}
          {showRoadSideControl && onSetPlayerLaneSide && (
            <div
              data-testid="hud-road-side-control"
              className={`flex flex-col gap-1 ${
                showTeamOrders || showDomestiquePilotControl || showSprintTrainControl
                  ? 'border-t border-white/10 pt-1.5'
                  : ''
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 leading-none text-[10.5px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-bold uppercase tracking-wider text-slate-300 shrink-0">
                    Road Side
                  </span>
                  {player.tetheredTeammateId && !player.hasFinished && (
                    <span
                      data-testid="hud-teammate-tether-badge"
                      title={`Holding ${player.tetheredTeammateName || 'teammate'}'s wheel — mirroring lane & protected from rival cut-ins (tap ←/→ to release)`}
                      className="px-1 py-0.5 text-[9.5px] leading-none font-bold rounded bg-emerald-500/20 border border-emerald-400/60 text-emerald-300 truncate"
                    >
                      Wheel: {getRiderLastName(player.tetheredTeammateName || 'Mate')}
                    </span>
                  )}
                </div>
                <span
                  data-testid="hud-road-side-timer"
                  className={`tabular-nums font-bold ${
                    isRoadSideYielding
                      ? 'text-amber-300'
                      : rawRoadSide !== null
                      ? 'text-[#00E5FF]'
                      : 'text-slate-400'
                  }`}
                  title={
                    isRoadSideYielding
                      ? `Temporarily yielding to rotate-off, attack, or sprint (${roadSideSecsLeft}s left)`
                      : rawRoadSide !== null
                      ? `Returns to Center Line automatically in ${roadSideSecsLeft}s (tap opposite arrow key to cancel)`
                      : 'AI automatic road positioning (use ← / → keys to favor a side)'
                  }
                >
                  {rawRoadSide !== null
                    ? isRoadSideYielding
                      ? `Yield · ${roadSideSecsLeft}s`
                      : `${roadSideSecsLeft}s`
                    : 'Auto'}
                </span>
              </div>
              <div
                role="group"
                aria-label="Tactical road side positioning"
                className="grid grid-cols-3 gap-1"
              >
                <button
                  type="button"
                  data-testid="hud-road-side-left"
                  aria-pressed={rawRoadSide === 'left'}
                  onClick={() => onSetPlayerLaneSide('left')}
                  title="Shortcut [←]: Move to left side of road (45s timer; tap → to return to center)"
                  className={`px-1.5 ${smallScreenMode ? 'py-1.5 text-[11.5px]' : 'py-1 text-[10.5px]'} font-bold border rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 focus-visible:outline-2 focus-visible:outline-[#00E5FF] ${
                    rawRoadSide === 'left'
                      ? 'bg-[#00E5FF] border-white text-[#121824]'
                      : 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                  }`}
                >
                  <span aria-hidden="true">←</span>
                  <span>Left</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-road-side-center"
                  aria-pressed={rawRoadSide === null}
                  onClick={() => onSetPlayerLaneSide(null)}
                  title="Return to normal AI center-line steering (or tap opposite arrow key)"
                  className={`px-1.5 ${smallScreenMode ? 'py-1.5 text-[11.5px]' : 'py-1 text-[10.5px]'} font-bold border rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center focus-visible:outline-2 focus-visible:outline-[#00E5FF] ${
                    rawRoadSide === null
                      ? 'bg-slate-200 border-white text-[#121824]'
                      : 'bg-slate-900/75 border-white/12 text-slate-300 hover:border-white/40 hover:text-white'
                  }`}
                >
                  <span>Center</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-road-side-right"
                  aria-pressed={rawRoadSide === 'right'}
                  onClick={() => onSetPlayerLaneSide('right')}
                  title="Shortcut [→]: Move to right side of road (45s timer; tap ← to return to center)"
                  className={`px-1.5 ${smallScreenMode ? 'py-1.5 text-[11.5px]' : 'py-1 text-[10.5px]'} font-bold border rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 focus-visible:outline-2 focus-visible:outline-[#00E5FF] ${
                    rawRoadSide === 'right'
                      ? 'bg-[#00E5FF] border-white text-[#121824]'
                      : 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#00E5FF] hover:text-[#00E5FF]'
                  }`}
                >
                  <span>Right</span>
                  <span aria-hidden="true">→</span>
                </button>
              </div>
            </div>
          )}

          {/* Section 2: Utility Action Strip directly below Orders */}
          {hasUtilityButtons && (
            <div className="flex flex-wrap items-center gap-1">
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
                      ? `Breakaway stance: Taking Pulls (Harmony ${breakawayCoopSession.groupHarmony}%). Click to Sit In.`
                      : `Breakaway stance: Sitting In (Harmony ${breakawayCoopSession.groupHarmony}%). Click to Take Pulls.`
                  }
                  className={`flex-1 px-1.5 py-1 text-[11px] font-bold border rounded transition-colors cursor-pointer whitespace-nowrap tabular-nums flex items-center justify-center gap-1 ${
                    breakawayCoopSession.activeChoice === 'pull'
                      ? 'bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 border-[#00E5FF]/60 text-[#00E5FF]'
                      : 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/80 text-amber-300'
                  }`}
                >
                  <span>
                    {breakawayCoopSession.activeChoice === 'pull' ? 'Pulling' : 'Sit In'}
                  </span>
                  <span className="text-[10px] opacity-80">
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
                      : 'Shortcut [O]: Swing wide, ease pace, and auto-slot behind the last working wheel'
                  }
                  className={`flex-1 px-1.5 py-1 text-[11px] font-bold border rounded transition-colors cursor-pointer whitespace-nowrap tabular-nums flex items-center justify-center gap-1 ${
                    pullMeterState.mode === 'rotating-off'
                      ? 'bg-[#00E5FF] border-white text-[#121824]'
                      : pullMeterState.mode === 'pull'
                      ? 'bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-400/80 text-emerald-300'
                      : 'bg-slate-900/75 hover:bg-[#00E5FF]/20 border-white/15 hover:border-[#00E5FF] text-slate-200'
                  }`}
                >
                  <span>
                    {pullMeterState.mode === 'rotating-off'
                      ? pullMeterState.rotateOffRemainingMeters > 0.2
                        ? `Slot ${pullMeterState.rotateOffRemainingMeters.toFixed(0)}m`
                        : `Slot ${pullMeterState.rotateOffProgressPct}%`
                      : 'Rotate Off'}
                  </span>
                  <span className="text-[9.5px] opacity-75">O</span>
                </button>
              )}
              {showLapButton && onTriggerLap && (
                <button
                  type="button"
                  data-testid="hud-lap-button"
                  onClick={onTriggerLap}
                  title="Mark manual FIT Lap split [K]"
                  className="flex-1 px-1.5 py-1 text-[11px] font-bold border rounded bg-slate-900/75 hover:bg-[#00E5FF]/20 border-[#00E5FF]/50 hover:border-[#00E5FF] text-[#00E5FF] transition-colors cursor-pointer tabular-nums whitespace-nowrap"
                >
                  Lap{fitLapCount > 1 ? ` ${fitLapCount}` : ''}
                </button>
              )}
              {showYellButton && (
                <button
                  type="button"
                  data-testid="hud-yell-button"
                  onClick={onYellAtGroup}
                  disabled={yellCooldownSec > 0}
                  title="Shout at groupmates [Y] to pull harder in the paceline"
                  className={`flex-1 px-1.5 py-1 text-[11px] font-bold border rounded transition-colors cursor-pointer whitespace-nowrap ${
                    yellCooldownSec > 0
                      ? 'bg-slate-900/45 border-white/8 text-slate-600 cursor-not-allowed'
                      : 'bg-slate-900/75 hover:bg-[#FF5500]/25 border-white/15 hover:border-[#FFD700] text-[#FFD700]'
                  }`}
                >
                  {yellCooldownSec > 0 ? `Yell ${Math.ceil(yellCooldownSec)}s` : 'Yell [Y]'}
                </button>
              )}
              {showFocusButton && (
                <button
                  type="button"
                  onClick={() => onSelectRiderCamera(player.id)}
                  title="Return camera to your chosen rider"
                  className="px-2 py-1 text-[11px] font-bold rounded bg-[#00E5FF] hover:bg-[#5CEFFF] border border-white/60 text-[#121824] cursor-pointer whitespace-nowrap"
                >
                  Cam: Me
                </button>
              )}
            </div>
          )}

          {/* Section 3: Streamlined AI Sim & Fueling Controls (flat hairline divider, zero card-in-card) */}
          {(showAiSimCockpit || showFuelingRowOnly) && (
            <div
              data-testid="sim-power-cockpit"
              className={`flex flex-col gap-1.5 ${
                showTeamOrders || showRoadSideControl || hasUtilityButtons ? 'border-t border-white/10 pt-1.5' : ''
              }`}
            >
              {showAiSimCockpit && (
                <>
                  {/* Mode Toggle + Live Output */}
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center border border-white/15 rounded bg-slate-900/80 overflow-hidden shrink-0">
                      <button
                        type="button"
                        data-testid="sim-mode-auto-btn"
                        onClick={() => onSetSimPowerMode?.('ai-auto')}
                        title="Let AI pacing and auto-gel logic control your rider"
                        className={`px-1.5 py-0.5 text-[10px] font-bold uppercase cursor-pointer whitespace-nowrap transition-colors ${
                          simPowerMode === 'ai-auto'
                            ? 'bg-[#00E5FF] text-[#121824]'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Auto
                      </button>
                      <button
                        type="button"
                        data-testid="sim-mode-manual-btn"
                        onClick={() => {
                          onSetSimPowerMode?.('manual');
                          onSetSimTargetWatts?.(sliderWatts);
                        }}
                        title="Direct computer watts control with W' cap, glycogen bonk, and manual gels"
                        className={`px-1.5 py-0.5 text-[10px] font-bold uppercase cursor-pointer whitespace-nowrap transition-colors ${
                          simPowerMode === 'manual'
                            ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824]'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Manual
                      </button>
                    </div>

                    <div className="flex items-center gap-1 tabular-nums min-w-0 text-[11px]">
                      <span
                        data-testid="sim-live-watts"
                        className="font-bold text-white leading-none"
                      >
                        {liveWatts}W
                      </span>
                      <span className="text-[10px] text-slate-400 leading-none">
                        {wkgText}
                      </span>
                      <span className="text-slate-600 text-[10px]" aria-hidden="true">·</span>
                      {player.isBonked || glycogenPct <= 0 ? (
                        <span
                          data-testid="sim-physio-state"
                          className="text-[10px] font-bold uppercase text-red-400 whitespace-nowrap"
                        >
                          BONK
                        </span>
                      ) : simPowerMode === 'manual' && manualEval.capReason === 'w-prime' ? (
                        <span
                          data-testid="sim-physio-state"
                          className="text-[10px] font-bold uppercase text-amber-300 whitespace-nowrap"
                        >
                          W&apos; CAP
                        </span>
                      ) : simPowerMode === 'manual' ? (
                        <span
                          data-testid="sim-physio-state"
                          className="text-[10px] font-bold uppercase text-[#FFD700] whitespace-nowrap"
                        >
                          {sliderWatts}W
                        </span>
                      ) : (
                        <span
                          data-testid="sim-physio-state"
                          className="text-[10px] font-bold uppercase text-[#00E5FF] whitespace-nowrap"
                        >
                          AUTO
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Compact Watts Slider & Presets (expanded only when MANUAL mode is active) */}
                  {simPowerMode === 'manual' && (
                    <>
                      <div className="flex flex-col gap-0.5">
                        <div className="relative flex items-center">
                          <div
                            aria-hidden="true"
                            style={{ left: `${cpMarkerPct}%` }}
                            className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#00E5FF]/80 z-0"
                          />
                          <input
                            type="range"
                            data-testid="sim-watts-slider"
                            aria-label="Target Watts"
                            title="Adjust target watts by 5W with , (down) and . (up)"
                            min={0}
                            max={maxSprintWatts}
                            step={MANUAL_WATTS_STEP}
                            value={sliderWatts}
                            disabled={player.hasFinished}
                            onChange={(e) => {
                              const nextWatts = Number(e.target.value);
                              onSetSimTargetWatts?.(nextWatts);
                            }}
                            className="relative z-10 w-full h-3 accent-[#FFD700] bg-transparent cursor-pointer disabled:opacity-40"
                          />
                        </div>
                        <div className="flex items-center justify-between text-[9.5px] text-slate-400 tabular-nums leading-none">
                          <span>0W</span>
                          <span className="text-[#00E5FF]">CP {proCp}W · , / . ±5W</span>
                          <span>{maxSprintWatts}W</span>
                        </div>
                      </div>

                      {/* 5 Compact Effort Presets */}
                      <div className="grid grid-cols-5 gap-0.5">
                        {effortPresets.map((preset) => {
                          const isSelectedPreset =
                            Math.abs(sliderWatts - preset.watts) <= MANUAL_WATTS_STEP;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              data-testid={`sim-preset-${preset.id}`}
                              disabled={player.hasFinished}
                              onClick={() => onSetSimTargetWatts?.(preset.watts)}
                              title={preset.title}
                              className={`px-0.5 py-0.5 text-[10px] font-bold border rounded transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                                isSelectedPreset
                                  ? preset.id === 'sprint' || preset.id === 'attack'
                                    ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] border-[#FFE97F] text-[#121824]'
                                    : 'bg-[#00E5FF] border-white text-[#121824]'
                                  : 'bg-slate-900/75 border-white/12 text-slate-200 hover:border-[#FFD700] hover:text-[#FFD700]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              )}

              {/* Compact W', Glycogen & Gel Row */}
              <div className="flex items-center gap-1.5">
                <div className={`flex-1 min-w-0 flex flex-col ${smallScreenMode ? 'gap-1.5' : 'gap-1'}`}>
                  {/* W' Bar */}
                  <div data-testid="sim-wprime-gauge">
                    <div
                      className={`flex items-center justify-between ${
                        smallScreenMode ? 'text-[12px]' : 'text-[9.5px]'
                      } leading-none tabular-nums`}
                    >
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
                        {wPrimeKj}kJ · {wPrimePct}%
                      </span>
                    </div>
                    <div
                      className={`${
                        smallScreenMode ? 'h-2' : 'h-1'
                      } bg-slate-800/90 rounded-full overflow-hidden mt-0.5`}
                    >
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

                  {/* Glycogen Bar + Gel Absorption */}
                  <div data-testid="sim-glycogen-gauge">
                    <div
                      className={`flex items-center justify-between ${
                        smallScreenMode ? 'text-[12px]' : 'text-[9.5px]'
                      } leading-none tabular-nums gap-1`}
                    >
                      <span className="text-slate-400 font-bold flex items-center gap-1 min-w-0">
                        <span>GLY</span>
                        {showGelAbsorptionHud && (
                          <span
                            data-testid="sim-gel-absorption-rate"
                            title={
                              isAboveCpNow
                                ? 'Riding above Critical Power — gut gel absorption throttled to 0.5x rate'
                                : 'Absorbing gel from gut at full 1.0x rate (+0.8%/min)'
                            }
                            className={`${
                              smallScreenMode ? 'text-[10.5px]' : 'text-[9px]'
                            } font-bold truncate ${
                              isAboveCpNow ? 'text-amber-300' : 'text-[#00E5FF]'
                            }`}
                          >
                            +{activeGelPctPoints.toFixed(1)}%{isAboveCpNow ? ' ½x' : ''}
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
                    <div
                      className={`${
                        smallScreenMode ? 'h-2' : 'h-1'
                      } bg-slate-800/90 rounded-full overflow-hidden mt-0.5 relative flex`}
                    >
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
                      {showGelAbsorptionHud && glycogenPct < 100 && (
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
                    {showGelAbsorptionHud && (
                      <div
                        data-testid="sim-gel-absorption-progress"
                        className="h-[2px] bg-slate-900 overflow-hidden mt-[1px]"
                        title={`Gut absorption progress: ${absorptionProgressPct}% complete`}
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
                </div>

                {/* Compact Gel Button (hidden when smart trainer is connected) */}
                {showGelHud && onTakeGel && (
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
                    className={`relative overflow-hidden shrink-0 ${
                      smallScreenMode ? 'px-2.5 py-2 text-[11.5px]' : 'px-2 py-1.5 text-[10.5px]'
                    } font-bold border rounded transition-colors whitespace-nowrap tabular-nums flex flex-col items-center justify-center gap-0.5 ${
                      canTakeGelNow
                        ? 'bg-emerald-500/20 hover:bg-emerald-500/35 border-emerald-400/80 text-emerald-300 cursor-pointer'
                        : isAbsorbingGel
                        ? 'bg-[#121E2B] border-[#00E5FF]/60 text-[#00E5FF] cursor-not-allowed'
                        : 'bg-slate-900/50 border-white/10 text-slate-500 cursor-not-allowed'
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
                    <span className="relative z-10 flex items-center gap-1 leading-none">
                      <span
                        data-testid="sim-gel-slots"
                        className="inline-flex items-center gap-0.5"
                        aria-label={`${gelsRemaining} of ${maxGels} gels in pockets`}
                      >
                        {Array.from({ length: maxGels }).map((_, slotIdx) => {
                          const isFilled = slotIdx < gelsRemaining;
                          return (
                            <span
                              key={slotIdx}
                              data-testid={`sim-gel-slot-${slotIdx}`}
                              className={`inline-block w-1.5 h-2.5 border ${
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
                      <span>
                        {isAbsorbingGel ? `+${activeGelPctPoints.toFixed(0)}%` : `${gelsRemaining}/${maxGels}`}
                      </span>
                    </span>
                    <span className="relative z-10 text-[9px] leading-none opacity-80">
                      {canTakeGelNow ? 'Gel [G]' : isAbsorbingGel ? 'Digest' : 'Empty'}
                    </span>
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
