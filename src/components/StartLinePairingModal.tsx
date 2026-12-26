/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Bike, Bluetooth, Cpu, Gamepad2, Heart, Lock, Play, SlidersHorizontal } from 'lucide-react';
import {
  BluetoothTelemetryState,
  CourseRoute,
  UserPowerProfile,
} from '../game/types.ts';
import { formatBikeGearLabel } from '../game/bluetooth.ts';
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculateRiderRating,
  getCountryFlag,
  getProRiderSprintPower,
  getTeamPalette,
  mapPhenotypeToLegacyArchetype,
  resolveRiderWPrimeJoules,
} from '../game/roster.ts';
import {
  estimateDefaultUserWPrimeJoules,
  resolveUserWPrimeJoules,
  sanitizeUserPowerProfile,
  scaleRealWattsToPro,
} from '../game/powerScaling.ts';
import {
  MAX_CHAINRING_TEETH,
  MAX_COG_TEETH,
  MIN_CHAINRING_TEETH,
  MIN_COG_TEETH,
  buildDrivetrainScalingSummary,
  clampMaxChainringTeeth,
  clampMinCogTeeth,
} from '../game/drivetrain.ts';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_TIERS_ORDERED,
  type GraphicsPresetTier,
} from '../game/render3d/graphicsPresets.ts';
import {
  PendingRideLaunch,
  resolvePendingLaunchSummary,
} from '../game/preRideFlow.ts';
import {
  computeEffectivePhysiologyForFatigue,
  getFatigueVisualBand,
} from '../game/season.ts';
import {
  DEFAULT_PLAYER_HEIGHT_CM,
  MAX_PLAYER_HEIGHT_CM,
  MIN_PLAYER_HEIGHT_CM,
  clampPlayerHeightCm,
  getRiderHeightCm,
} from '../game/riderPhysique.ts';
import { formatStartFinishSummary } from '../game/gpxLocation.ts';
import { soundManager } from '../game/audio.ts';

function normalizeRouteToken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[→\-–—·:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDeduplicatedStageRouteName(
  route: CourseRoute,
  stageNumber: number,
  tourName?: string
): string {
  const startFinish = formatStartFinishSummary(route);
  let cleaned = (route.name || '').trim();

  const seriesName = route.raceSeriesName?.trim();
  const tourTrim = (tourName || '').trim();
  const tourBase = tourTrim.replace(/\b20\d{2}\b/g, '').trim();
  const prefixes = [tourTrim, tourBase, seriesName].filter(
    (p): p is string => Boolean(p && p.length >= 3)
  );

  let changed = true;
  while (changed) {
    changed = false;
    const beforeStage = cleaned;
    cleaned = cleaned.replace(/^stage\s*\d+\s*(?:[·:\-–—]+\s*)?/i, '').trim();
    if (cleaned !== beforeStage) changed = true;

    for (const prefix of prefixes) {
      const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`^${escaped}\\s*(?:[·:\\-–—]+\\s*)?`, 'i');
      const next = cleaned.replace(re, '').trim();
      if (next !== cleaned) {
        cleaned = next;
        changed = true;
      }
    }
  }

  if (!cleaned) {
    return startFinish ? `Stage ${stageNumber}: ${startFinish}` : `Stage ${stageNumber}`;
  }

  if (startFinish) {
    const cleanedNorm = normalizeRouteToken(cleaned);
    const sfNorm = normalizeRouteToken(startFinish);
    const startNorm = normalizeRouteToken(route.startLocation || '');
    const finishNorm = normalizeRouteToken(route.finishLocation || '');
    if (
      cleanedNorm === sfNorm ||
      (startNorm && finishNorm && startNorm === finishNorm && cleanedNorm === startNorm)
    ) {
      return `Stage ${stageNumber}: ${startFinish}`;
    }
  }

  return `Stage ${stageNumber}: ${cleaned}`;
}

export interface StartLineFatigueContext {
  fatigue: number;
  startingGlycogenPct: number;
  isSeasonContext?: boolean;
}

interface StartLinePairingModalProps {
  isOpen: boolean;
  pendingLaunch: PendingRideLaunch | null;
  rider: ProRiderDefinition;
  seasonFatigueState?: StartLineFatigueContext | null;
  profile: UserPowerProfile;
  onChangeProfile: (next: UserPowerProfile) => void;
  bleState: BluetoothTelemetryState;
  onConnectTrainer: () => void;
  onDisconnectTrainer: () => void;
  onConnectHr: () => void;
  onDisconnectHr: () => void;
  onConnectController?: () => void;
  onDisconnectController?: () => void;
  onOpenFullTrainerSetup: () => void;
  onStartRide: () => void;
  onBack: () => void;
  graphicsPreset?: GraphicsPresetTier;
  onChangeGraphicsPreset?: (tier: GraphicsPresetTier) => void;
}

const CP_PRESETS = [
  { label: 'Beginner 150W', cp: 150, max: 600 },
  { label: 'Fitness 200W', cp: 200, max: 750 },
  { label: 'Club 250W', cp: 250, max: 950 },
  { label: 'Cat 2 310W', cp: 310, max: 1150 },
  { label: 'Elite 360W', cp: 360, max: 1350 },
];

export const StartLinePairingModal: React.FC<StartLinePairingModalProps> = ({
  isOpen,
  pendingLaunch,
  rider,
  seasonFatigueState = null,
  profile,
  onChangeProfile,
  bleState,
  onConnectTrainer,
  onDisconnectTrainer,
  onConnectHr,
  onDisconnectHr,
  onConnectController,
  onDisconnectController,
  onOpenFullTrainerSetup,
  onStartRide,
  onBack,
  graphicsPreset = 'high',
  onChangeGraphicsPreset,
}) => {
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [cpDraft, setCpDraft] = useState<string>(String(profile.userCpWatts));
  const [sprintDraft, setSprintDraft] = useState<string>(String(profile.userMaxSprintWatts));
  const [heightDraft, setHeightDraft] = useState<string>(
    String(clampPlayerHeightCm(profile.heightCm, DEFAULT_PLAYER_HEIGHT_CM))
  );
  const [weightDraft, setWeightDraft] = useState<string>(
    String(profile.weightKg ?? 70)
  );
  const [chainringDraft, setChainringDraft] = useState<string>(
    String(clampMaxChainringTeeth(profile.maxChainringTeeth))
  );
  const [cogDraft, setCogDraft] = useState<string>(
    String(clampMinCogTeeth(profile.minCogTeeth))
  );

  useEffect(() => {
    setCpDraft(String(profile.userCpWatts));
    setSprintDraft(String(profile.userMaxSprintWatts));
    setHeightDraft(String(clampPlayerHeightCm(profile.heightCm, DEFAULT_PLAYER_HEIGHT_CM)));
    setWeightDraft(String(profile.weightKg ?? 70));
    setChainringDraft(String(clampMaxChainringTeeth(profile.maxChainringTeeth)));
    setCogDraft(String(clampMinCogTeeth(profile.minCogTeeth)));
  }, [
    profile.userCpWatts,
    profile.userMaxSprintWatts,
    profile.heightCm,
    profile.weightKg,
    profile.maxChainringTeeth,
    profile.minCogTeeth,
    isOpen,
  ]);

  const isEmbeddedIframe = useMemo(() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const summary = useMemo(
    () => (pendingLaunch ? resolvePendingLaunchSummary(pendingLaunch) : null),
    [pendingLaunch]
  );

  const baseProWPrimeJ = useMemo(
    () => resolveRiderWPrimeJoules(rider),
    [rider]
  );

  const baseProSprintWatts = useMemo(
    () => getProRiderSprintPower(rider),
    [rider]
  );

  const effectivePhysiology = useMemo(
    () =>
      computeEffectivePhysiologyForFatigue({
        baseCP: rider.criticalPower,
        baseWPrimeMax: baseProWPrimeJ,
        baseSprintPower: baseProSprintWatts,
        fatigue: seasonFatigueState?.fatigue ?? 0,
        startingGlycogenPct: seasonFatigueState?.startingGlycogenPct ?? 1.0,
      }),
    [rider.criticalPower, baseProWPrimeJ, baseProSprintWatts, seasonFatigueState]
  );

  const fatigueBand = useMemo(
    () => getFatigueVisualBand(effectivePhysiology.fatigue),
    [effectivePhysiology.fatigue]
  );

  const proSprintWatts = effectivePhysiology.effectiveSprintPower;

  const proTarget = useMemo(
    () => ({
      criticalPower: effectivePhysiology.effectiveCP,
      maxSprintPower: effectivePhysiology.effectiveSprintPower,
      wPrimeMax: effectivePhysiology.effectiveWPrimeMax,
    }),
    [
      effectivePhysiology.effectiveCP,
      effectivePhysiology.effectiveSprintPower,
      effectivePhysiology.effectiveWPrimeMax,
    ]
  );

  const ratingInfo = useMemo(
    () => calculateRiderRating(rider, summary?.division),
    [rider, summary?.division]
  );
  const palette = useMemo(
    () => getTeamPalette(rider.team, summary?.division ?? 'mens'),
    [rider.team, summary?.division]
  );

  const drivetrainSummary = useMemo(
    () =>
      buildDrivetrainScalingSummary(
        profile,
        {
          phenotype: rider.phenotype,
          archetype: mapPhenotypeToLegacyArchetype(rider.phenotype),
        },
        summary?.route ?? null
      ),
    [profile, rider.phenotype, summary?.route]
  );

  if (!isOpen || !pendingLaunch || !summary) return null;

  const isTrainerConnected = bleState.trainerStatus === 'connected';
  const isTrainerConnecting = bleState.trainerStatus === 'connecting';
  const resolvedUserWPrimeJ = resolveUserWPrimeJoules(profile);
  const isAutoWPrime = profile.userWPrimeJoules === undefined;
  const liveScaledWatts = isTrainerConnected
    ? scaleRealWattsToPro(bleState.rawPowerWatts, profile, proTarget)
    : null;

  const commitDraftNumbers = (nextCpRaw: string, nextSprintRaw: string) => {
    const parsedCp = parseInt(nextCpRaw, 10);
    const parsedSprint = parseInt(nextSprintRaw, 10);
    const next = sanitizeUserPowerProfile({
      ...profile,
      userCpWatts: Number.isFinite(parsedCp) ? parsedCp : profile.userCpWatts,
      userMaxSprintWatts: Number.isFinite(parsedSprint)
        ? parsedSprint
        : profile.userMaxSprintWatts,
    });
    setCpDraft(String(next.userCpWatts));
    setSprintDraft(String(next.userMaxSprintWatts));
    onChangeProfile(next);
  };

  const adjustCp = (delta: number) => {
    soundManager.playClick();
    const nextCp = Math.max(80, Math.min(600, profile.userCpWatts + delta));
    const nextSprint = Math.max(nextCp + 50, profile.userMaxSprintWatts);
    const next = sanitizeUserPowerProfile({
      ...profile,
      userCpWatts: nextCp,
      userMaxSprintWatts: nextSprint,
    });
    setCpDraft(String(next.userCpWatts));
    setSprintDraft(String(next.userMaxSprintWatts));
    onChangeProfile(next);
  };

  const adjustSprint = (delta: number) => {
    soundManager.playClick();
    const nextSprint = Math.max(
      profile.userCpWatts + 50,
      Math.min(2500, profile.userMaxSprintWatts + delta)
    );
    const next = sanitizeUserPowerProfile({
      ...profile,
      userMaxSprintWatts: nextSprint,
    });
    setSprintDraft(String(next.userMaxSprintWatts));
    onChangeProfile(next);
  };

  const handleTriggerPairTrainer = () => {
    soundManager.playClick();
    if (!profile.enabled) {
      onChangeProfile({ ...profile, enabled: true });
    }
    onConnectTrainer();
  };

  const stageNumber =
    pendingLaunch.kind === 'stage-race-stage' ||
    pendingLaunch.kind === 'resume-stage-race-mid'
      ? Math.min(
          pendingLaunch.saveData.currentStageIndex + 1,
          Math.max(1, pendingLaunch.saveData.tour.stages.length)
        )
      : null;

  const summaryRouteTitle =
    stageNumber !== null &&
    (pendingLaunch.kind === 'stage-race-stage' ||
      pendingLaunch.kind === 'resume-stage-race-mid')
      ? formatDeduplicatedStageRouteName(
          summary.route,
          stageNumber,
          pendingLaunch.saveData.tour.name
        )
      : summary.route.name;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="start-line-pairing-title"
      data-testid="start-line-pairing-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto select-none"
    >
      <div className="pixel-box-navy w-full max-w-3xl max-h-[94vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl my-auto">
        <div className="racing-stripe-bar flex-shrink-0" />

        <div className="p-4 sm:p-5 flex-1 min-h-0 flex flex-col overflow-y-auto cp-scrollbar gap-3.5">
          {/* Header */}
          <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b-2 border-[#2C3B59]">
            <div className="min-w-0">
              <div className="font-pixel text-[11px] text-[#00E5FF] uppercase tracking-widest">
                {summary.stepBadgeLabel}
              </div>
              <h2
                id="start-line-pairing-title"
                className="font-pixel text-[18px] sm:text-[21px] text-[#FFD700] mt-0.5"
              >
                START LINE · PAIR SENSORS &amp; ROLL OUT
              </h2>
            </div>

            {(isEmbeddedIframe || !bleState.supported) && typeof window !== 'undefined' && (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-mono bg-[#007FA3] hover:bg-[#0099C2] text-white px-2.5 py-1 border border-[#00E5FF]/60 font-bold whitespace-nowrap shrink-0"
              >
                ↗ Open in Full Tab
              </a>
            )}
          </div>

          {/* Compact Ride Readiness Summary Strip */}
          <div
            data-testid="start-line-ride-summary"
            className="p-3 bg-[#121824] border-2 border-[#2C3B59] shadow-[2px_2px_0px_#070B14] grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-xs"
          >
            {/* Left: Rider + Pro Curve Conversion */}
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-9 h-9 bg-[#1A2234] border border-[#3A4D73] flex items-center justify-center shrink-0">
                <span
                  className="w-5 h-5 border border-black"
                  style={{ backgroundColor: palette.jersey }}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span>{getCountryFlag(rider.nationality)}</span>
                  <span className="font-pixel text-xs text-[#FFD700] truncate">
                    {rider.name}
                  </span>
                  <span className="text-slate-400 tabular-nums">
                    ★ {ratingInfo.ratingDisplay}
                  </span>
                  {(seasonFatigueState?.isSeasonContext ||
                    effectivePhysiology.fatigue > 0 ||
                    effectivePhysiology.startingGlycogenPct < 1.0) && (
                    <span
                      title={`Fatigue ${Math.round(effectivePhysiology.fatigue)}/100 · CP ${effectivePhysiology.effectiveCP}W (${effectivePhysiology.cpPenaltyPercent > 0 ? `-${effectivePhysiology.cpPenaltyPercent}%` : '100%'}) · W' ${(effectivePhysiology.effectiveWPrimeMax / 1000).toFixed(1)}kJ (${effectivePhysiology.wPrimePenaltyPercent > 0 ? `-${effectivePhysiology.wPrimePenaltyPercent}%` : '100%'}) · Sprint ${effectivePhysiology.effectiveSprintPower}W (${effectivePhysiology.sprintPenaltyPercent > 0 ? `-${effectivePhysiology.sprintPenaltyPercent}%` : '100%'}) · Start Glycogen ${Math.round(effectivePhysiology.startingGlycogenPercent)}%`}
                      className={`px-1.5 py-0.5 text-[10px] font-bold border tabular-nums ${fatigueBand.badgeBgClass} ${fatigueBand.badgeBorderClass} ${fatigueBand.textClass}`}
                    >
                      FATIGUE {Math.round(effectivePhysiology.fatigue)}/100 ({fatigueBand.label})
                    </span>
                  )}
                </div>
                <div className="text-slate-300 truncate mt-0.5">
                  {rider.team} · {rider.phenotype} · {rider.weightKg}kg / {getRiderHeightCm(rider)}cm
                </div>
                <div className="text-[#00E5FF] font-semibold mt-0.5 tabular-nums">
                  {profile.userCpWatts}W CP → {effectivePhysiology.effectiveCP}W
                  {effectivePhysiology.cpPenaltyPercent > 0 && (
                    <span className="text-amber-300 text-[11px] ml-1">
                      (-{effectivePhysiology.cpPenaltyPercent}%)
                    </span>
                  )}{' '}
                  · {profile.userMaxSprintWatts}W Max → {proSprintWatts}W
                  {effectivePhysiology.sprintPenaltyPercent > 0 && (
                    <span className="text-amber-300 text-[11px] ml-1">
                      (-{effectivePhysiology.sprintPenaltyPercent}%)
                    </span>
                  )}
                </div>
                {(seasonFatigueState?.isSeasonContext ||
                  effectivePhysiology.fatigue > 0 ||
                  effectivePhysiology.startingGlycogenPct < 1.0) && (
                  <div className="mt-1 space-y-1">
                    <div className="w-full h-1.5 bg-[#070B14] border border-[#2C3B59] overflow-hidden">
                      <div
                        className={`h-full ${fatigueBand.barColorClass}`}
                        style={{
                          width: `${Math.max(2, Math.min(100, Math.round(effectivePhysiology.fatigue)))}%`,
                        }}
                      />
                    </div>
                    <div className="text-[10.5px] text-slate-300 tabular-nums flex flex-wrap gap-x-2 gap-y-0.5">
                      <span>
                        W&apos;: <b className="text-cyan-300">{(effectivePhysiology.effectiveWPrimeMax / 1000).toFixed(1)}kJ</b>
                        {effectivePhysiology.wPrimePenaltyPercent > 0
                          ? ` (-${effectivePhysiology.wPrimePenaltyPercent}%)`
                          : ''}
                      </span>
                      <span>·</span>
                      <span>
                        Start Glycogen:{' '}
                        <b
                          className={
                            effectivePhysiology.startingGlycogenPercent < 100
                              ? 'text-amber-300'
                              : 'text-emerald-300'
                          }
                        >
                          {Math.round(effectivePhysiology.startingGlycogenPercent)}%
                        </b>
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Course + Mode */}
            <div className="sm:border-l sm:border-[#2C3B59] sm:pl-3 min-w-0">
              <div className="font-pixel text-[11px] text-[#00E5FF] truncate">
                {summary.modeLabel}
                {summary.stageLabel ? ` · ${summary.stageLabel}` : ''}
              </div>
              <div className="font-bold text-white text-[13px] truncate mt-0.5">
                {summaryRouteTitle}
              </div>
              <div className="text-slate-300 tabular-nums mt-0.5">
                {summary.route.totalDistanceKm} km · +{summary.route.totalAscentMeters}m D+ ·{' '}
                {summary.fieldSummary}
              </div>
              {summary.resumeProgressLabel && (
                <div className="text-[#FFD700] font-bold mt-0.5 tabular-nums">
                  {summary.resumeProgressLabel}
                </div>
              )}
            </div>
          </div>

          {/* Web Bluetooth Unsupported Advisory */}
          {!bleState.supported && (
            <div className="p-2.5 bg-[#243049] border-2 border-[#FFD700]/65 font-mono text-xs text-[#FFD700] leading-snug">
              Web Bluetooth requires Chrome, Edge, or Opera over HTTPS/localhost. You can open this tab directly or start immediately in AI Simulation Mode (1x–8x with Team Director controls).
            </div>
          )}

          {/* Bluetooth Sensors Section */}
          <div className="space-y-2.5 font-mono">
            {/* Smart Trainer / Power Meter Card */}
            <div
              className={`p-3 bg-[#0B0F1A] border-2 transition-colors ${
                isTrainerConnected ? 'border-emerald-500/80' : 'border-[#00E5FF]/60'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-pixel text-xs text-[#00E5FF] flex items-center gap-2 flex-wrap">
                    <Bike className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>SMART TRAINER / POWER METER</span>
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 ${
                        isTrainerConnected
                          ? 'bg-emerald-600 text-white'
                          : isTrainerConnecting
                          ? 'bg-[#FFD700] text-[#121824]'
                          : 'bg-[#1A2234] text-slate-300 border border-[#2C3B59]'
                      }`}
                    >
                      {isTrainerConnected
                        ? 'CONNECTED'
                        : isTrainerConnecting
                        ? 'PAIRING...'
                        : 'NOT PAIRED'}
                    </span>
                  </div>
                  <div className="text-xs text-slate-300 mt-0.5">
                    {isTrainerConnected
                      ? `${bleState.trainerName} ${
                          bleState.supportsSimControl
                            ? '· FTMS Road Grade & Draft Sim Ready'
                            : '· BLE Power Stream Active'
                        }${
                          bleState.controllerStatus === 'connected' &&
                          bleState.controllerSource === 'trainer'
                            ? ' · Gears & Steer Ready'
                            : ''
                        }`
                      : 'FTMS Smart Trainers (0x1826), Cycling Power (0x1818) & Stages SB200'}
                  </div>
                </div>

                {isTrainerConnected ? (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onDisconnectTrainer();
                    }}
                    className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    DISCONNECT
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="start-line-pair-trainer-inline-btn"
                    disabled={isTrainerConnecting || !bleState.supported}
                    onClick={handleTriggerPairTrainer}
                    className="pixel-btn bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-45 text-[#121824] font-pixel text-[11px] font-bold px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap inline-flex items-center gap-1.5"
                  >
                    <Bluetooth className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{isTrainerConnecting ? 'PAIRING...' : 'PAIR TRAINER'}</span>
                  </button>
                )}
              </div>

              {/* 3-Box Live Readout */}
              <div className="grid grid-cols-3 gap-2 mt-2.5 pt-2 border-t border-[#2C3B59] text-center tabular-nums">
                <div className="bg-[#121824] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">RAW WATTS</div>
                  <div className="text-[16px] font-black text-[#FFD700]">
                    {isTrainerConnected ? `${bleState.rawPowerWatts}W` : '--'}
                  </div>
                </div>
                <div className="bg-[#121824] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">CADENCE</div>
                  <div className="text-[16px] font-black text-[#00E5FF]">
                    {bleState.cadenceRpm !== null ? `${bleState.cadenceRpm} rpm` : '--'}
                  </div>
                </div>
                <div className="bg-[#121824] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] text-slate-400">SCALED PRO</div>
                  <div className="text-[16px] font-black text-emerald-400">
                    {liveScaledWatts !== null ? `${liveScaledWatts}W` : '--'}
                  </div>
                </div>
              </div>

              {bleState.trainerError && (
                <div className="mt-2 text-xs text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-2 leading-snug">
                  {bleState.trainerError}
                </div>
              )}
            </div>

            {/* Heart Rate Monitor Card */}
            <div className="p-3 bg-[#0B0F1A] border-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-pixel text-xs text-rose-400 flex items-center gap-2 flex-wrap">
                  <Heart className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>HEART RATE MONITOR</span>
                  {bleState.hrStatus === 'connected' && (
                    <span className="bg-emerald-600 text-white px-1.5 py-0.5 text-[10px] font-bold">
                      CONNECTED
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-300 mt-0.5 tabular-nums">
                  {bleState.hrStatus === 'connected'
                    ? `${bleState.hrName} · Live ${bleState.heartRateBpm ?? '--'} bpm`
                    : bleState.heartRateBpm
                    ? `HR via Trainer: ${bleState.heartRateBpm} bpm`
                    : 'Optional · Standard BLE Heart Rate Service (0x180D)'}
                </div>
              </div>

              {bleState.hrStatus === 'connected' ? (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onDisconnectHr();
                  }}
                  className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  DISCONNECT
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="start-line-pair-hr-btn"
                  disabled={bleState.hrStatus === 'connecting' || !bleState.supported}
                  onClick={() => {
                    soundManager.playClick();
                    onConnectHr();
                  }}
                  className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-45 text-rose-200 border-[#E52521]/70 font-pixel text-[11px] px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap inline-flex items-center gap-1.5"
                >
                  <Heart className="w-3.5 h-3.5 shrink-0 text-rose-400" aria-hidden="true" />
                  <span>{bleState.hrStatus === 'connecting' ? 'PAIRING...' : 'PAIR HRM'}</span>
                </button>
              )}

              {bleState.hrError && (
                <div className="w-full mt-1.5 text-xs text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-2 leading-snug">
                  {bleState.hrError}
                </div>
              )}
            </div>

            {/* Bike Shifters & Steering Controller Card (OpenBikeControl / Stages SB200) */}
            {(() => {
              const gearLabel = formatBikeGearLabel(bleState.bikeGear);
              const isControllerConnected = bleState.controllerStatus === 'connected';
              const isControllerViaTrainer =
                isControllerConnected && bleState.controllerSource === 'trainer';
              return (
                <div className="p-3 bg-[#0B0F1A] border-2 border-[#2C3B59] flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-pixel text-xs text-[#00E5FF] flex items-center gap-2 flex-wrap">
                      <Gamepad2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>SHIFTERS &amp; STEERING</span>
                      {isControllerConnected && (
                        <span className="bg-emerald-600 text-white px-1.5 py-0.5 text-[10px] font-bold">
                          CONNECTED
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-300 mt-0.5 tabular-nums">
                      {isControllerConnected
                        ? `${
                            isControllerViaTrainer
                              ? `Auto-linked via ${bleState.controllerName ?? 'Trainer'}`
                              : bleState.controllerName ?? 'OpenBikeControl'
                          } · Gear ${gearLabel ?? '--'} · L/R Buttons Steer Lanes`
                        : 'Optional · Stages SB200 & OpenBikeControl (Live Gear + L/R Steer)'}
                    </div>
                  </div>

                  {isControllerViaTrainer ? (
                    <span className="text-[10px] font-pixel text-emerald-300 bg-emerald-950/60 border border-emerald-500/40 px-2 py-1 shrink-0 whitespace-nowrap">
                      AUTO-LINKED
                    </span>
                  ) : isControllerConnected && onDisconnectController ? (
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onDisconnectController();
                      }}
                      className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      DISCONNECT
                    </button>
                  ) : onConnectController ? (
                    <button
                      type="button"
                      data-testid="start-line-pair-controller-btn"
                      disabled={bleState.controllerStatus === 'connecting' || !bleState.supported}
                      onClick={() => {
                        soundManager.playClick();
                        onConnectController();
                      }}
                      className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-45 text-[#00E5FF] border-[#00E5FF]/50 font-pixel text-[11px] px-3 py-1.5 cursor-pointer shrink-0 whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <Gamepad2 className="w-3.5 h-3.5 shrink-0 text-[#00E5FF]" aria-hidden="true" />
                      <span>
                        {bleState.controllerStatus === 'connecting' ? 'PAIRING...' : 'PAIR SHIFTERS'}
                      </span>
                    </button>
                  ) : null}

                  {bleState.controllerError && (
                    <div className="w-full mt-1.5 text-xs text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-2 leading-snug">
                      {bleState.controllerError}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Expandable CP Curve & Bike Settings Drawer (Collapsed by default) */}
          <div className="border-2 border-[#2C3B59] bg-[#121824] font-mono">
            <button
              type="button"
              data-testid="start-line-cp-drawer-toggle"
              aria-expanded={isSettingsOpen}
              onClick={() => {
                soundManager.playClick();
                setIsSettingsOpen((prev) => !prev);
              }}
              className="w-full px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[#1A2234] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <span className="font-pixel text-[11px] text-[#FFD700] inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>CP CURVE &amp; BIKE SETTINGS</span>
                </span>
                <span className="text-xs text-slate-300 tabular-nums">
                  CP {profile.userCpWatts}W · Max {profile.userMaxSprintWatts}W · Slope{' '}
                  {Math.round(profile.trainerDifficultyPercent)}% ·{' '}
                  {drivetrainSummary.userGearingLabel}
                </span>
              </div>
              <span className="font-pixel text-[11px] text-[#00E5FF] whitespace-nowrap shrink-0">
                {isSettingsOpen ? '▲ HIDE' : '▼ ADJUST'}
              </span>
            </button>

            {isSettingsOpen && (
              <div
                data-testid="start-line-cp-drawer-body"
                className="p-3 border-t-2 border-[#2C3B59] bg-[#0F1522] space-y-3"
              >
                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-pixel text-[10px] text-slate-400 mr-1">PRESETS:</span>
                  {CP_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        const next = sanitizeUserPowerProfile({
                          ...profile,
                          enabled: true,
                          userCpWatts: preset.cp,
                          userMaxSprintWatts: preset.max,
                        });
                        setCpDraft(String(next.userCpWatts));
                        setSprintDraft(String(next.userMaxSprintWatts));
                        onChangeProfile(next);
                      }}
                      className="px-2 py-1 text-xs bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] text-[#00E5FF] font-bold cursor-pointer tabular-nums whitespace-nowrap"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {/* CP & Max Sprint Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="start-line-cp-input"
                      className="block font-pixel text-[10.5px] text-[#FFD700] mb-1"
                    >
                      YOUR CP / FTP (W)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustCp(-5)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        -5
                      </button>
                      <input
                        id="start-line-cp-input"
                        type="number"
                        min={80}
                        max={600}
                        value={cpDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCpDraft(val);
                          const parsed = parseInt(val, 10);
                          if (Number.isFinite(parsed) && parsed >= 80 && parsed <= 600) {
                            const next = sanitizeUserPowerProfile({
                              ...profile,
                              userCpWatts: parsed,
                              userMaxSprintWatts: Math.max(
                                parsed + 50,
                                profile.userMaxSprintWatts
                              ),
                            });
                            setSprintDraft(String(next.userMaxSprintWatts));
                            onChangeProfile(next);
                          }
                        }}
                        onBlur={() => commitDraftNumbers(cpDraft, sprintDraft)}
                        className="w-full px-2 py-1 text-center font-pixel text-sm font-bold bg-[#0B0F1A] text-[#FFD700] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => adjustCp(5)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        +5
                      </button>
                    </div>
                  </div>

                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="start-line-sprint-input"
                      className="block font-pixel text-[10.5px] text-emerald-400 mb-1"
                    >
                      YOUR MAX SPRINT (W)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustSprint(-10)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        -10
                      </button>
                      <input
                        id="start-line-sprint-input"
                        type="number"
                        min={profile.userCpWatts + 50}
                        max={2500}
                        value={sprintDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSprintDraft(val);
                          const parsed = parseInt(val, 10);
                          if (
                            Number.isFinite(parsed) &&
                            parsed >= profile.userCpWatts + 50 &&
                            parsed <= 2500
                          ) {
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                userMaxSprintWatts: parsed,
                              })
                            );
                          }
                        }}
                        onBlur={() => commitDraftNumbers(cpDraft, sprintDraft)}
                        className="w-full px-2 py-1 text-center font-pixel text-sm font-bold bg-[#0B0F1A] text-emerald-300 border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => adjustSprint(10)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        +10
                      </button>
                    </div>
                  </div>
                </div>

                {/* Weight (kg) & Height (cm) Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="start-line-weight-input"
                      className="block font-pixel text-[10.5px] text-[#00E5FF] mb-1"
                    >
                      WEIGHT (KG)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const nextW = Math.max(35, Math.min(140, Math.round((profile.weightKg ?? 70) - 1)));
                          const next = sanitizeUserPowerProfile({ ...profile, weightKg: nextW });
                          setWeightDraft(String(next.weightKg ?? 70));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        -1
                      </button>
                      <input
                        id="start-line-weight-input"
                        type="number"
                        min={35}
                        max={140}
                        value={weightDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setWeightDraft(val);
                          const parsed = parseFloat(val);
                          if (Number.isFinite(parsed) && parsed >= 35 && parsed <= 140) {
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                weightKg: parsed,
                              })
                            );
                          }
                        }}
                        onBlur={() => {
                          const parsed = parseFloat(weightDraft);
                          const next = sanitizeUserPowerProfile({
                            ...profile,
                            weightKg: Number.isFinite(parsed) ? parsed : (profile.weightKg ?? 70),
                          });
                          setWeightDraft(String(next.weightKg ?? 70));
                          onChangeProfile(next);
                        }}
                        className="w-full px-2 py-1 text-center font-pixel text-sm font-bold bg-[#0B0F1A] text-[#00E5FF] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const nextW = Math.max(35, Math.min(140, Math.round((profile.weightKg ?? 70) + 1)));
                          const next = sanitizeUserPowerProfile({ ...profile, weightKg: nextW });
                          setWeightDraft(String(next.weightKg ?? 70));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        +1
                      </button>
                    </div>
                  </div>

                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="start-line-height-input"
                      className="block font-pixel text-[10.5px] text-[#00E5FF] mb-1"
                    >
                      HEIGHT (CM)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentH = clampPlayerHeightCm(profile.heightCm, DEFAULT_PLAYER_HEIGHT_CM);
                          const next = sanitizeUserPowerProfile({
                            ...profile,
                            heightCm: clampPlayerHeightCm(currentH - 1),
                          });
                          setHeightDraft(String(next.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        -1
                      </button>
                      <input
                        id="start-line-height-input"
                        type="number"
                        min={MIN_PLAYER_HEIGHT_CM}
                        max={MAX_PLAYER_HEIGHT_CM}
                        value={heightDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setHeightDraft(val);
                          const parsed = parseInt(val, 10);
                          if (
                            Number.isFinite(parsed) &&
                            parsed >= MIN_PLAYER_HEIGHT_CM &&
                            parsed <= MAX_PLAYER_HEIGHT_CM
                          ) {
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                heightCm: parsed,
                              })
                            );
                          }
                        }}
                        onBlur={() => {
                          const parsed = parseInt(heightDraft, 10);
                          const next = sanitizeUserPowerProfile({
                            ...profile,
                            heightCm: Number.isFinite(parsed)
                              ? parsed
                              : (profile.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM),
                          });
                          setHeightDraft(String(next.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM));
                          onChangeProfile(next);
                        }}
                        className="w-full px-2 py-1 text-center font-pixel text-sm font-bold bg-[#0B0F1A] text-[#00E5FF] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentH = clampPlayerHeightCm(profile.heightCm, DEFAULT_PLAYER_HEIGHT_CM);
                          const next = sanitizeUserPowerProfile({
                            ...profile,
                            heightCm: clampPlayerHeightCm(currentH + 1),
                          });
                          setHeightDraft(String(next.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                      >
                        +1
                      </button>
                    </div>
                  </div>
                </div>

                {/* W' Reserve + Slope Feel */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  {/* W' Reserve */}
                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <div className="font-pixel text-[10px] text-[#00E5FF] mb-1.5">
                      W&apos; RESERVE
                    </div>
                    <div className="flex items-center gap-1 tabular-nums">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onChangeProfile(
                            sanitizeUserPowerProfile({
                              ...profile,
                              userWPrimeJoules: Math.max(8000, resolvedUserWPrimeJ - 1000),
                            })
                          );
                        }}
                        className="px-2 py-1 bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] font-bold cursor-pointer"
                      >
                        -1
                      </button>
                      <span className="flex-1 text-center font-bold text-white">
                        {(resolvedUserWPrimeJ / 1000).toFixed(1)}kJ
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onChangeProfile(
                            sanitizeUserPowerProfile({
                              ...profile,
                              userWPrimeJoules: Math.min(35000, resolvedUserWPrimeJ + 1000),
                            })
                          );
                        }}
                        className="px-2 py-1 bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] font-bold cursor-pointer"
                      >
                        +1
                      </button>
                      {!isAutoWPrime && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                userWPrimeJoules: undefined,
                              })
                            );
                          }}
                          title={`Reset to auto (${(estimateDefaultUserWPrimeJoules(profile.userCpWatts) / 1000).toFixed(1)} kJ)`}
                          className="px-1.5 py-1 bg-[#1A2234] hover:bg-[#243049] border border-[#3A4D73] text-[#FFD700] text-[10px] font-bold cursor-pointer"
                        >
                          AUTO
                        </button>
                      )}
                    </div>
                  </div>

                  {/* FTMS Road Slope Feel */}
                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-pixel text-[10px] text-[#00E5FF]">SLOPE FEEL</span>
                      <span className="font-bold text-[#FFD700] tabular-nums">
                        {Math.round(profile.trainerDifficultyPercent)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round(profile.trainerDifficultyPercent)}
                      onChange={(e) => {
                        const pct = parseInt(e.target.value, 10);
                        onChangeProfile(
                          sanitizeUserPowerProfile({
                            ...profile,
                            trainerDifficultyPercent: pct,
                          })
                        );
                      }}
                      className="w-full accent-[#00E5FF] cursor-pointer"
                    />
                  </div>
                </div>

                {onChangeGraphicsPreset && (
                  <div className="p-2.5 bg-[#161E2E] border border-[#2C3B59]">
                    <div className="flex items-center justify-between text-[10px] font-mono mb-1.5">
                      <span className="font-pixel text-[#00E5FF]">GRAPHICS</span>
                      <span className="text-slate-300">
                        {GRAPHICS_PRESETS[graphicsPreset].description}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5" data-testid="startline-graphics-quality-group">
                      {GRAPHICS_PRESET_TIERS_ORDERED.map((tier) => {
                        const cfg = GRAPHICS_PRESETS[tier];
                        const active = graphicsPreset === tier;
                        return (
                          <button
                            key={tier}
                            type="button"
                            data-testid={`startline-graphics-quality-${tier}`}
                            aria-pressed={active}
                            onClick={() => {
                              if (graphicsPreset !== tier) {
                                soundManager.playClick();
                                onChangeGraphicsPreset(tier);
                              }
                            }}
                            className={`py-1 font-pixel text-[10.5px] border cursor-pointer ${
                              active
                                ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold'
                                : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]'
                            }`}
                          >
                            {cfg.label.toUpperCase()}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Compact Physical Bike Gearing + Full Power Curve Lab Link */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#2C3B59] text-xs">
                  <div className="flex flex-wrap items-center gap-2 tabular-nums">
                    <span className="font-pixel text-[10px] text-slate-400">BIKE GEARING:</span>
                    <label className="flex items-center gap-1 text-slate-300">
                      <span>Ring</span>
                      <input
                        type="number"
                        min={MIN_CHAINRING_TEETH}
                        max={MAX_CHAINRING_TEETH}
                        value={chainringDraft}
                        onChange={(e) => {
                          setChainringDraft(e.target.value);
                          const parsed = parseInt(e.target.value, 10);
                          if (
                            Number.isFinite(parsed) &&
                            parsed >= MIN_CHAINRING_TEETH &&
                            parsed <= MAX_CHAINRING_TEETH
                          ) {
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                maxChainringTeeth: parsed,
                              })
                            );
                          }
                        }}
                        onBlur={() => {
                          const clamped = clampMaxChainringTeeth(parseInt(chainringDraft, 10));
                          setChainringDraft(String(clamped));
                          onChangeProfile(
                            sanitizeUserPowerProfile({
                              ...profile,
                              maxChainringTeeth: clamped,
                            })
                          );
                        }}
                        className="w-12 px-1 py-0.5 text-center bg-[#0B0F1A] text-[#FFD700] border border-[#2C3B59] font-bold"
                      />
                      <span>T</span>
                    </label>
                    <span className="text-slate-500">/</span>
                    <label className="flex items-center gap-1 text-slate-300">
                      <span>Cog</span>
                      <input
                        type="number"
                        min={MIN_COG_TEETH}
                        max={MAX_COG_TEETH}
                        value={cogDraft}
                        onChange={(e) => {
                          setCogDraft(e.target.value);
                          const parsed = parseInt(e.target.value, 10);
                          if (
                            Number.isFinite(parsed) &&
                            parsed >= MIN_COG_TEETH &&
                            parsed <= MAX_COG_TEETH
                          ) {
                            onChangeProfile(
                              sanitizeUserPowerProfile({
                                ...profile,
                                minCogTeeth: parsed,
                              })
                            );
                          }
                        }}
                        onBlur={() => {
                          const clamped = clampMinCogTeeth(parseInt(cogDraft, 10));
                          setCogDraft(String(clamped));
                          onChangeProfile(
                            sanitizeUserPowerProfile({
                              ...profile,
                              minCogTeeth: clamped,
                            })
                          );
                        }}
                        className="w-12 px-1 py-0.5 text-center bg-[#0B0F1A] text-[#FFD700] border border-[#2C3B59] font-bold"
                      />
                      <span>T</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    data-testid="start-line-open-full-lab-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onOpenFullTrainerSetup();
                    }}
                    className="text-xs font-pixel text-[#00E5FF] hover:text-[#66F0FF] underline underline-offset-4 cursor-pointer whitespace-nowrap"
                  >
                    Open Full Power Curve Lab →
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t-2 border-[#2C3B59]">
            <button
              type="button"
              data-testid="start-line-back-btn"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <span>←</span>
              <span>BACK</span>
            </button>

            <div className="flex flex-wrap items-center gap-2.5 ml-auto">
              {isTrainerConnected ? (
                <button
                  type="button"
                  data-testid="start-line-launch-btn"
                  onClick={() => {
                    soundManager.playAttackChime();
                    commitDraftNumbers(cpDraft, sprintDraft);
                    onStartRide();
                  }}
                  className="pixel-btn text-sm sm:text-base py-2.5 px-6 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel font-bold flex items-center gap-2 cursor-pointer shadow-lg whitespace-nowrap"
                >
                  <Play className="w-4 h-4 shrink-0 fill-current" aria-hidden="true" />
                  <span>
                    {summary.isResume
                      ? stageNumber !== null
                        ? `RESUME STAGE ${stageNumber}`
                        : 'RESUME RIDE'
                      : stageNumber !== null
                      ? `ROLL OUT STAGE ${stageNumber}!`
                      : 'START RIDE'}
                  </span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="start-line-sim-btn"
                    onClick={() => {
                      soundManager.playAttackChime();
                      commitDraftNumbers(cpDraft, sprintDraft);
                      onStartRide();
                    }}
                    className="pixel-btn text-xs sm:text-sm py-2.5 px-4 bg-[#1A2234] hover:bg-[#243049] text-[#00E5FF] hover:text-white border-[#00E5FF]/65 hover:border-[#00E5FF] font-pixel font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Cpu className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      {summary.isResume
                        ? 'RESUME IN AI SIM MODE'
                        : 'START IN AI SIM MODE'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="start-line-pair-primary-btn"
                    disabled
                    title="Pair your Smart Trainer in the card above to ride with live watts, or launch in AI Sim Mode"
                    className="pixel-btn text-xs sm:text-sm py-2.5 px-5 bg-[#121824] text-slate-400 border-[#2C3B59] font-pixel font-bold flex items-center gap-2 whitespace-nowrap"
                  >
                    <Lock className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                    <span>
                      {isTrainerConnecting
                        ? 'PAIRING TRAINER...'
                        : 'CONNECT TRAINER TO RIDE'}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
