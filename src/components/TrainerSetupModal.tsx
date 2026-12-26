/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  BluetoothTelemetryState,
  CourseRoute,
  TourDivision,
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
  buildPowerCurveComparison,
  estimateDefaultUserWPrimeJoules,
  resolveUserWPrimeJoules,
  samplePowerCurvePoints,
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
  DEFAULT_PLAYER_HEIGHT_CM,
  MAX_PLAYER_HEIGHT_CM,
  MIN_PLAYER_HEIGHT_CM,
  clampPlayerHeightCm,
  getRiderHeightCm,
} from '../game/riderPhysique.ts';
import { soundManager } from '../game/audio.ts';
import {
  computeEffectivePhysiologyForFatigue,
  getFatigueVisualBand,
} from '../game/season.ts';
import {
  DEFAULT_INTERVALS_CURVE_WINDOW,
  INTERVALS_CURVE_WINDOWS,
  getCurveWindowLabel,
} from '../game/intervalsParser.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { StravaStatus } from '../game/stravaService.ts';
import type { IntervalsCurveWindow } from '../game/types.ts';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Unlink,
} from 'lucide-react';

export interface TrainerSetupFatigueContext {
  fatigue: number;
  startingGlycogenPct: number;
  isSeasonContext?: boolean;
}

interface TrainerSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  tourDivision: TourDivision;
  selectedPlayerRider: ProRiderDefinition;
  seasonFatigueState?: TrainerSetupFatigueContext | null;
  activeRoute?: CourseRoute | null;
  profile: UserPowerProfile;
  onChangeProfile: (next: UserPowerProfile) => void;
  bleState: BluetoothTelemetryState;
  onConnectTrainer: () => void;
  onDisconnectTrainer: () => void;
  onConnectHr: () => void;
  onDisconnectHr: () => void;
  onConnectController?: () => void;
  onDisconnectController?: () => void;
  onOpenRiderPicker?: () => void;
  virtualTrainerWatts?: number;
  onChangeVirtualTrainerWatts?: (watts: number) => void;
  intervalsStatus?: IntervalsStatus;
  isSyncingIntervals?: boolean;
  intervalsFeedback?: { error?: string | null; warnings?: string[] };
  onConnectIntervals?: () => Promise<boolean>;
  onDisconnectIntervals?: () => Promise<void>;
  onSyncIntervalsEstimates?: (windowRange: IntervalsCurveWindow) => Promise<void>;
  stravaStatus?: StravaStatus;
  stravaFeedback?: { error?: string | null };
  onConnectStrava?: () => Promise<boolean>;
  onDisconnectStrava?: () => Promise<void>;
}

export const TrainerSetupModal: React.FC<TrainerSetupModalProps> = ({
  isOpen,
  onClose,
  tourDivision,
  selectedPlayerRider,
  seasonFatigueState = null,
  activeRoute = null,
  profile,
  onChangeProfile,
  bleState,
  onConnectTrainer,
  onDisconnectTrainer,
  onConnectHr,
  onDisconnectHr,
  onConnectController,
  onDisconnectController,
  onOpenRiderPicker,
  onChangeVirtualTrainerWatts,
  intervalsStatus,
  isSyncingIntervals = false,
  intervalsFeedback,
  onConnectIntervals,
  onDisconnectIntervals,
  onSyncIntervalsEstimates,
  stravaStatus,
  stravaFeedback,
  onConnectStrava,
  onDisconnectStrava,
}) => {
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
  const [isBikeSetupOpen, setIsBikeSetupOpen] = useState<boolean>(false);
  const [previewRealWatts, setPreviewRealWatts] = useState<number>(profile.userCpWatts);
  const [selectedCurveWindow, setSelectedCurveWindow] = useState<IntervalsCurveWindow>(
    profile.intervalsEstimate?.window ?? DEFAULT_INTERVALS_CURVE_WINDOW
  );
  const [isConnectingIntervals, setIsConnectingIntervals] = useState<boolean>(false);
  const [copiedCallbackUrl, setCopiedCallbackUrl] = useState<boolean>(false);
  const [isConnectingStrava, setIsConnectingStrava] = useState<boolean>(false);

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

  useEffect(() => {
    if (profile.intervalsEstimate?.window) {
      setSelectedCurveWindow(profile.intervalsEstimate.window);
    }
  }, [profile.intervalsEstimate?.window]);

  const isEmbeddedIframe = useMemo(() => {
    try {
      return typeof window !== 'undefined' && window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const baseProWPrimeJ = useMemo(
    () => resolveRiderWPrimeJoules(selectedPlayerRider),
    [selectedPlayerRider]
  );

  const baseProSprintWatts = useMemo(
    () => getProRiderSprintPower(selectedPlayerRider),
    [selectedPlayerRider]
  );

  const effectivePhysiology = useMemo(
    () =>
      computeEffectivePhysiologyForFatigue({
        baseCP: selectedPlayerRider.criticalPower,
        baseWPrimeMax: baseProWPrimeJ,
        baseSprintPower: baseProSprintWatts,
        fatigue: seasonFatigueState?.fatigue ?? 0,
        startingGlycogenPct: seasonFatigueState?.startingGlycogenPct ?? 1.0,
      }),
    [
      selectedPlayerRider.criticalPower,
      baseProWPrimeJ,
      baseProSprintWatts,
      seasonFatigueState,
    ]
  );

  const fatigueBand = useMemo(
    () => getFatigueVisualBand(effectivePhysiology.fatigue),
    [effectivePhysiology.fatigue]
  );

  const proSprintWatts = effectivePhysiology.effectiveSprintPower;
  const effectiveProCp = effectivePhysiology.effectiveCP;
  const effectiveProWPrimeMax = effectivePhysiology.effectiveWPrimeMax;

  const proTarget = useMemo(
    () => ({
      criticalPower: effectiveProCp,
      maxSprintPower: proSprintWatts,
      wPrimeMax: effectiveProWPrimeMax,
    }),
    [effectiveProCp, proSprintWatts, effectiveProWPrimeMax]
  );

  const ratingInfo = useMemo(
    () => calculateRiderRating(selectedPlayerRider, tourDivision),
    [selectedPlayerRider, tourDivision]
  );
  const palette = useMemo(
    () => getTeamPalette(selectedPlayerRider.team, tourDivision),
    [selectedPlayerRider.team, tourDivision]
  );

  const anchors = useMemo(
    () => buildPowerCurveComparison(profile, proTarget),
    [profile, proTarget]
  );

  const curvePlotPoints = useMemo(
    () => samplePowerCurvePoints(profile, proTarget, 24),
    [profile, proTarget]
  );

  const resolvedUserWPrimeJ = resolveUserWPrimeJoules(profile);
  const isAutoWPrime = profile.userWPrimeJoules === undefined;

  const drivetrainSummary = useMemo(
    () =>
      buildDrivetrainScalingSummary(
        profile,
        {
          phenotype: selectedPlayerRider.phenotype,
          archetype: mapPhenotypeToLegacyArchetype(selectedPlayerRider.phenotype),
        },
        activeRoute
      ),
    [profile, selectedPlayerRider.phenotype, activeRoute]
  );

  const activeLiveRealWatts =
    bleState.trainerStatus === 'connected' ? bleState.rawPowerWatts : previewRealWatts;
  const activeScaledProWatts = scaleRealWattsToPro(activeLiveRealWatts, profile, proTarget);
  const activeScaledWkg = (activeScaledProWatts / selectedPlayerRider.weightKg).toFixed(2);

  if (!isOpen) return null;

  const commitDraftNumbers = (nextCpRaw: string, nextSprintRaw: string) => {
    const parsedCp = parseInt(nextCpRaw, 10);
    const parsedSprint = parseInt(nextSprintRaw, 10);
    const next = sanitizeUserPowerProfile({
      ...profile,
      userCpWatts: Number.isFinite(parsedCp) ? parsedCp : profile.userCpWatts,
      userMaxSprintWatts: Number.isFinite(parsedSprint) ? parsedSprint : profile.userMaxSprintWatts,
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
    setPreviewRealWatts(next.userCpWatts);
    onChangeProfile(next);
  };

  const adjustSprint = (delta: number) => {
    soundManager.playClick();
    const nextSprint = Math.max(profile.userCpWatts + 50, Math.min(2500, profile.userMaxSprintWatts + delta));
    const next = sanitizeUserPowerProfile({
      ...profile,
      userMaxSprintWatts: nextSprint,
    });
    setSprintDraft(String(next.userMaxSprintWatts));
    onChangeProfile(next);
  };

  // SVG coordinates for the dual-slope User -> Pro Curve chart
  const svgW = 320;
  const svgH = 122;
  const padL = 34;
  const padR = 14;
  const padT = 18;
  const padB = 22;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const maxX = Math.max(100, profile.userMaxSprintWatts);
  const maxY = Math.max(200, proSprintWatts);

  const toX = (realW: number) => padL + Math.min(1, Math.max(0, realW / maxX)) * plotW;
  const toY = (proW: number) => padT + plotH - Math.min(1, Math.max(0, proW / maxY)) * plotH;

  const cpX = toX(profile.userCpWatts);
  const cpY = toY(effectiveProCp);
  const maxPtX = toX(profile.userMaxSprintWatts);
  const maxPtY = toY(proSprintWatts);
  const liveX = toX(activeLiveRealWatts);
  const liveY = toY(activeScaledProWatts);
  const polylinePoints = curvePlotPoints.map((pt) => `${toX(pt.realWatts).toFixed(1)},${toY(pt.proWatts).toFixed(1)}`).join(' ');
  const keyCurveDots = anchors.filter(
    (a) => a.id === 'vo2_5m' || a.id === 'anaerobic_1m' || a.id === 'sprint_15s'
  );

  const cpMultiplier = (effectiveProCp / Math.max(1, profile.userCpWatts)).toFixed(2);
  const sprintMultiplier = (proSprintWatts / Math.max(1, profile.userMaxSprintWatts)).toFixed(2);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="trainer-modal-title"
      data-testid="trainer-setup-modal"
      className="fixed inset-0 z-[60] bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto select-none"
    >
      <div className="pixel-box-navy w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl my-auto">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-4 md:p-5 flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Top Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#2C3B59] pb-2.5 mb-3 flex-shrink-0">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="trainer-modal-title"
                  className="font-pixel text-[15px] md:text-[17px] text-[#FFD700] flex items-center gap-2"
                >
                  <span>📡</span>
                  <span>SMART TRAINER, HRM &amp; PRO POWER SCALING</span>
                </h2>
                <span className="font-pixel text-[11px] px-2 py-0.5 border font-bold bg-[#00E5FF]/20 text-[#00E5FF] border-[#00E5FF]/60 whitespace-nowrap">
                  ● FTMS SIM MODE + PRO SCALING
                </span>
              </div>
              <p className="font-mono text-[13px] text-slate-300 mt-0.5">
                Pair your Bluetooth Smart Trainer &amp; Heart Rate Monitor, enter your real CP and Max Sprint, and ride in-game with{' '}
                <b className="text-[#FFD700]">{selectedPlayerRider.name}</b>&apos;s WorldTour power curve.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="close-trainer-modal-btn"
                onClick={() => {
                  soundManager.playClick();
                  commitDraftNumbers(cpDraft, sprintDraft);
                  onClose();
                }}
                className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] font-pixel text-[13px] px-3.5 py-1.5 text-[#121824] font-bold cursor-pointer whitespace-nowrap"
              >
                ✓ DONE
              </button>
            </div>
          </div>

          {/* Scrollable Two-Column Content */}
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3.5 min-h-0 overflow-y-auto pr-0.5">
            {/* LEFT COLUMN (6 cols): Bluetooth Pairing + User Real Physiology Inputs */}
            <div className="lg:col-span-6 flex flex-col gap-3">
              {/* 1. Bluetooth Hardware Pairing Box */}
              <div className="p-3 bg-[#121824] text-slate-100 border-2 border-[#2C3B59] font-mono">
                <div className="flex items-center justify-between border-b border-[#2C3B59] pb-1.5 mb-2">
                  <span className="font-pixel text-xs text-[#00E5FF]">
                    1. BLUETOOTH SENSORS (FTMS / POWER / HR)
                  </span>
                  {(isEmbeddedIframe || !bleState.supported) && typeof window !== 'undefined' && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] bg-[#007FA3] hover:bg-[#0099C2] text-white px-2 py-0.5 border border-[#00E5FF]/60 font-bold whitespace-nowrap"
                    >
                      ↗ Open in Full Tab
                    </a>
                  )}
                </div>

                {!bleState.supported && (
                  <div className="mb-2 p-2 bg-[#243049] border border-[#FFD700]/60 text-xs text-[#FFD700] leading-snug">
                    Web Bluetooth requires Chrome, Edge, or Opera over HTTPS/localhost. Without a paired trainer, races run in AI Simulation Mode (1x–8x with Team Director controls).
                  </div>
                )}

                {/* Smart Trainer / Power Meter Row */}
                <div className="p-2 bg-[#0B0F1A] border border-[#2C3B59] mb-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5">
                        <span>🚴 SMART TRAINER / POWER METER</span>
                        {bleState.trainerStatus === 'connected' && (
                          <span className="bg-emerald-600 text-white px-1.5 py-0.2 text-[10px]">
                            CONNECTED
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300 mt-0.5">
                        {bleState.trainerStatus === 'connected'
                          ? `${bleState.trainerName} ${
                              bleState.supportsSimControl
                                ? '· FTMS Road Grade Sim Ready'
                                : '· BLE Power Stream'
                            }${
                              bleState.controllerStatus === 'connected' &&
                              bleState.controllerSource === 'trainer'
                                ? ' · Gears & Steer Ready'
                                : ''
                            }`
                          : 'Supports FTMS (0x1826), Cycling Power (0x1818) & Stages SB200'}
                      </div>
                    </div>

                    {bleState.trainerStatus === 'connected' ? (
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onDisconnectTrainer();
                        }}
                        className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        DISCONNECT
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="pair-trainer-btn"
                        disabled={bleState.trainerStatus === 'connecting'}
                        onClick={() => {
                          soundManager.playClick();
                          if (!profile.enabled) {
                            onChangeProfile({ ...profile, enabled: true });
                          }
                          onConnectTrainer();
                        }}
                        className="pixel-btn bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-50 text-[#121824] font-pixel text-[11px] font-bold px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {bleState.trainerStatus === 'connecting' ? 'PAIRING...' : '📡 PAIR TRAINER'}
                      </button>
                    )}
                  </div>

                  {/* Live Trainer Readout */}
                  <div className="grid grid-cols-3 gap-1.5 mt-2 pt-1.5 border-t border-[#2C3B59] text-center tabular-nums">
                    <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                      <div className="text-[10px] text-slate-400">RAW WATTS</div>
                      <div className="text-[15px] font-black text-[#FFD700]">
                        {bleState.trainerStatus === 'connected' ? `${bleState.rawPowerWatts}W` : '--'}
                      </div>
                    </div>
                    <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                      <div className="text-[10px] text-slate-400">CADENCE</div>
                      <div className="text-[15px] font-black text-[#00E5FF]">
                        {bleState.cadenceRpm !== null ? `${bleState.cadenceRpm} rpm` : '--'}
                      </div>
                    </div>
                    <div className="bg-[#121824] p-1 border border-[#2C3B59]">
                      <div className="text-[10px] text-slate-400">SCALED PRO</div>
                      <div className="text-[15px] font-black text-emerald-400">
                        {bleState.trainerStatus === 'connected'
                          ? `${scaleRealWattsToPro(bleState.rawPowerWatts, profile, proTarget)}W`
                          : '--'}
                      </div>
                    </div>
                  </div>

                  {bleState.trainerError && (
                    <div className="mt-1.5 text-[11px] text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-1.5 leading-snug">
                      {bleState.trainerError}
                    </div>
                  )}
                </div>

                {/* Heart Rate Monitor Row */}
                <div className="p-2 bg-[#0B0F1A] border border-[#2C3B59]">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-pixel text-[11px] text-rose-400 flex items-center gap-1.5">
                        <span>❤️ HEART RATE MONITOR</span>
                        {bleState.hrStatus === 'connected' && (
                          <span className="bg-emerald-600 text-white px-1.5 py-0.2 text-[10px]">
                            CONNECTED
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300 mt-0.5 tabular-nums">
                        {bleState.hrStatus === 'connected'
                          ? `${bleState.hrName} · Live ${bleState.heartRateBpm ?? '--'} bpm`
                          : bleState.heartRateBpm
                          ? `HR via Trainer: ${bleState.heartRateBpm} bpm`
                          : 'Supports standard BLE Heart Rate Service (0x180D)'}
                      </div>
                    </div>

                    {bleState.hrStatus === 'connected' ? (
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onDisconnectHr();
                        }}
                        className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        DISCONNECT
                      </button>
                    ) : (
                      <button
                        type="button"
                        data-testid="pair-hr-btn"
                        disabled={bleState.hrStatus === 'connecting'}
                        onClick={() => {
                          soundManager.playClick();
                          onConnectHr();
                        }}
                        className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] disabled:opacity-50 text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {bleState.hrStatus === 'connecting' ? 'PAIRING...' : '❤️ PAIR HRM'}
                      </button>
                    )}
                  </div>

                  {bleState.hrError && (
                    <div className="mt-1.5 text-[11px] text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-1.5 leading-snug">
                      {bleState.hrError}
                    </div>
                  )}
                </div>

                {/* Shifters & Steering Row (OpenBikeControl / Stages SB200) */}
                {(() => {
                  const gearLabel = formatBikeGearLabel(bleState.bikeGear);
                  const isControllerConnected = bleState.controllerStatus === 'connected';
                  const isControllerViaTrainer =
                    isControllerConnected && bleState.controllerSource === 'trainer';
                  return (
                    <div className="p-2 bg-[#0B0F1A] border border-[#2C3B59] mt-2">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5">
                            <span>⚙️ SHIFTERS &amp; STEERING</span>
                            {isControllerConnected && (
                              <span className="bg-emerald-600 text-white px-1.5 py-0.2 text-[10px]">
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
                              : 'Stages SB200 & OpenBikeControl (Live Gear HUD + L/R Lane Steer)'}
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
                            className="pixel-btn bg-[#E52521] hover:bg-[#F43F3B] text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            DISCONNECT
                          </button>
                        ) : onConnectController ? (
                          <button
                            type="button"
                            data-testid="pair-controller-btn"
                            disabled={bleState.controllerStatus === 'connecting'}
                            onClick={() => {
                              soundManager.playClick();
                              onConnectController();
                            }}
                            className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] disabled:opacity-50 text-[#00E5FF] font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            {bleState.controllerStatus === 'connecting'
                              ? 'PAIRING...'
                              : '⚙️ PAIR SHIFTERS'}
                          </button>
                        ) : null}
                      </div>

                      {bleState.controllerError && (
                        <div className="mt-1.5 text-[11px] text-rose-200 bg-[#E52521]/25 border border-[#E52521]/70 p-1.5 leading-snug">
                          {bleState.controllerError}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* 2. Your Real Power Profile Inputs */}
              <div className="p-3 bg-[#121824] border-2 border-[#2C3B59] font-mono">
                <div className="flex items-center justify-between border-b border-[#2C3B59] pb-1.5 mb-2.5 flex-wrap gap-1">
                  <span className="font-pixel text-xs text-[#FFD700]">
                    2. YOUR REAL PHYSIOLOGY (CP &amp; MAX SPRINT)
                  </span>
                  <div className="flex items-center gap-1 text-[11px]">
                    <span className="text-slate-400">Quick fill:</span>
                    {[
                      { label: '250/850W', cp: 250, max: 850 },
                      { label: '320/950W', cp: 320, max: 950 },
                      { label: '360/1150W', cp: 360, max: 1150 },
                    ].map((p) => (
                      <button
                        key={p.label}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const next = sanitizeUserPowerProfile({
                            ...profile,
                            enabled: true,
                            userCpWatts: p.cp,
                            userMaxSprintWatts: p.max,
                          });
                          setCpDraft(String(next.userCpWatts));
                          setSprintDraft(String(next.userMaxSprintWatts));
                          setPreviewRealWatts(next.userCpWatts);
                          onChangeProfile(next);
                        }}
                        className="px-1.5 py-0.5 bg-[#243049] hover:bg-[#2F3E5E] border border-[#3A4D73] text-[#00E5FF] font-bold cursor-pointer tabular-nums whitespace-nowrap"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Intervals.icu Performance Estimates Sync Strip */}
                {intervalsStatus && (
                  <div
                    data-testid="intervals-physiology-panel"
                    className="mb-3 p-2.5 bg-[#0B0F1A] border border-[#2C3B59] space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Activity className="w-3.5 h-3.5 text-[#00E5FF] shrink-0" />
                        <span className="font-pixel text-[11px] text-[#00E5FF]">
                          INTERVALS.ICU ESTIMATES
                        </span>
                        {intervalsStatus.connected && intervalsStatus.athlete ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-bold truncate">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">{intervalsStatus.athlete.name}</span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Pull eFTP, W&apos; &amp; Pmax
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!intervalsStatus.available ? (
                          <span className="text-[10px] text-slate-500">Offline mode</span>
                        ) : intervalsStatus.connected ? (
                          <>
                            <button
                              type="button"
                              data-testid="intervals-sync-btn"
                              disabled={isSyncingIntervals}
                              onClick={() => {
                                soundManager.playClick();
                                onSyncIntervalsEstimates?.(selectedCurveWindow);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#00E5FF] hover:bg-[#33ECFF] disabled:opacity-60 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                            >
                              {isSyncingIntervals ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3 h-3" />
                              )}
                              <span>{isSyncingIntervals ? 'SYNCING...' : 'SYNC ESTIMATES'}</span>
                            </button>
                            <button
                              type="button"
                              data-testid="intervals-disconnect-btn"
                              disabled={isSyncingIntervals}
                              onClick={() => {
                                soundManager.playClick();
                                onDisconnectIntervals?.();
                              }}
                              title="Disconnect Intervals.icu"
                              className="inline-flex items-center gap-1 px-2 py-1 bg-[#1A2234] hover:bg-rose-950/70 text-slate-300 hover:text-rose-200 border border-[#2C3B59] hover:border-rose-600/70 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                            >
                              <Unlink className="w-3 h-3" />
                              <span>Disconnect</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            data-testid="intervals-connect-btn"
                            disabled={isConnectingIntervals}
                            onClick={async () => {
                              if (!onConnectIntervals) return;
                              soundManager.playClick();
                              setIsConnectingIntervals(true);
                              try {
                                const ok = await onConnectIntervals();
                                if (ok && onSyncIntervalsEstimates) {
                                  await onSyncIntervalsEstimates(selectedCurveWindow);
                                }
                              } finally {
                                setIsConnectingIntervals(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-60 text-[#121824] font-pixel text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {isConnectingIntervals ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Link2 className="w-3 h-3" />
                            )}
                            <span>
                              {isConnectingIntervals ? 'CONNECTING...' : 'CONNECT INTERVALS.ICU'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Curve Window Selector */}
                    {intervalsStatus.available && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#2C3B59]/70">
                        <span className="text-[11px] text-slate-400">
                          Power Curve Window:
                        </span>
                        <div
                          role="group"
                          aria-label="Intervals.icu Power Curve Window"
                          className="inline-flex bg-[#121824] border border-[#2C3B59] p-0.5"
                        >
                          {INTERVALS_CURVE_WINDOWS.map((w) => {
                            const active = selectedCurveWindow === w.id;
                            return (
                              <button
                                key={w.id}
                                type="button"
                                data-testid={`intervals-window-${w.id}`}
                                disabled={isSyncingIntervals}
                                onClick={() => {
                                  soundManager.playClick();
                                  setSelectedCurveWindow(w.id);
                                  if (intervalsStatus.connected && onSyncIntervalsEstimates) {
                                    onSyncIntervalsEstimates(w.id);
                                  }
                                }}
                                title={w.label}
                                className={`px-2 py-0.5 text-[10px] font-bold cursor-pointer whitespace-nowrap transition-colors ${
                                  active
                                    ? 'bg-[#FFD700] text-[#121824]'
                                    : 'text-slate-300 hover:text-white hover:bg-[#1E2940]'
                                }`}
                              >
                                {w.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Synced Performance Estimates Summary + Manual Override Notice */}
                    {profile.intervalsEstimate && (() => {
                      const est = profile.intervalsEstimate;
                      const isCustomized =
                        (est.eFtpWatts != null && profile.userCpWatts !== est.eFtpWatts) ||
                        (est.pMaxWatts != null &&
                          profile.userMaxSprintWatts !== est.pMaxWatts) ||
                        (est.wPrimeJoules != null &&
                          resolvedUserWPrimeJ !== est.wPrimeJoules);

                      return (
                        <div className="pt-1.5 border-t border-[#2C3B59]/70 space-y-1 text-[11px]">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300 tabular-nums">
                            <span>
                              Synced ({getCurveWindowLabel(est.window)}
                              {est.modelType ? ` · ${est.modelType}` : ''}):{' '}
                              {est.eFtpWatts != null && (
                                <strong className="text-[#FFD700]">eFTP {est.eFtpWatts}W</strong>
                              )}
                              {est.wPrimeJoules != null && (
                                <>
                                  {' · '}
                                  <strong className="text-[#00E5FF]">
                                    W&apos; {(est.wPrimeJoules / 1000).toFixed(1)} kJ
                                  </strong>
                                </>
                              )}
                              {est.pMaxWatts != null && (
                                <>
                                  {' · '}
                                  <strong className="text-emerald-400">
                                    Pmax {est.pMaxWatts}W
                                  </strong>
                                </>
                              )}
                            </span>

                            {isCustomized && (
                              <button
                                type="button"
                                data-testid="intervals-reapply-btn"
                                onClick={() => {
                                  soundManager.playClick();
                                  const next = sanitizeUserPowerProfile({
                                    ...profile,
                                    enabled: true,
                                    ...(est.eFtpWatts != null
                                      ? { userCpWatts: est.eFtpWatts }
                                      : {}),
                                    ...(est.pMaxWatts != null
                                      ? { userMaxSprintWatts: est.pMaxWatts }
                                      : {}),
                                    ...(est.wPrimeJoules != null
                                      ? { userWPrimeJoules: est.wPrimeJoules }
                                      : {}),
                                  });
                                  setCpDraft(String(next.userCpWatts));
                                  setSprintDraft(String(next.userMaxSprintWatts));
                                  setPreviewRealWatts(next.userCpWatts);
                                  onChangeProfile(next);
                                }}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#243049] text-amber-300 border border-amber-500/50 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>Re-apply Estimates</span>
                              </button>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {isCustomized
                              ? 'Customized manually below — your edits override synced estimates until you re-apply or re-sync.'
                              : 'All three fields below remain freely editable at any time.'}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Offline / Unconfigured / Error / Warning Messages */}
                    {!intervalsStatus.available && intervalsStatus.offlineReason && (
                      <div className="text-[11px] text-slate-400 leading-snug">
                        {intervalsStatus.offlineReason}
                      </div>
                    )}
                    {intervalsStatus.available && !intervalsStatus.configured && (
                      <div className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-500/40 px-2 py-1.5 leading-snug">
                        OAuth client not configured yet. Set{' '}
                        <code className="text-amber-200">INTERVALS_CLIENT_ID</code> and{' '}
                        <code className="text-amber-200">INTERVALS_CLIENT_SECRET</code> in server environment settings.
                      </div>
                    )}
                    {intervalsStatus.available &&
                      !intervalsStatus.connected &&
                      intervalsStatus.callbackUrl && (
                        <div className="flex flex-wrap items-center justify-between gap-1.5 bg-[#0E1420] border border-[#2C3B59]/80 px-2 py-1.5 text-[10px] text-slate-400">
                          <div className="min-w-0 flex-1 leading-snug">
                            <span className="text-slate-300 font-bold">OAuth Redirect URI:</span>{' '}
                            <code
                              data-testid="intervals-callback-url"
                              className="text-cyan-300 break-all select-all"
                            >
                              {intervalsStatus.callbackUrl}
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              if (!intervalsStatus.callbackUrl) return;
                              navigator.clipboard?.writeText(intervalsStatus.callbackUrl).catch(() => {});
                              setCopiedCallbackUrl(true);
                              window.setTimeout(() => setCopiedCallbackUrl(false), 2000);
                            }}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[#1A2234] hover:bg-[#243049] text-cyan-300 border border-cyan-500/40 font-bold cursor-pointer whitespace-nowrap shrink-0"
                            title="Copy exact Redirect URI for Intervals.icu Developer Settings"
                          >
                            {copiedCallbackUrl ? (
                              <>
                                <Check className="w-2.5 h-2.5 text-emerald-400" />
                                <span className="text-emerald-300">Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-2.5 h-2.5" />
                                <span>Copy URI</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}
                    {intervalsFeedback?.error && (
                      <div className="flex items-start gap-1.5 text-[11px] text-rose-200 bg-rose-950/50 border border-rose-600/60 px-2 py-1.5 leading-snug">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                        <span>{intervalsFeedback.error}</span>
                      </div>
                    )}
                    {intervalsFeedback?.warnings && intervalsFeedback.warnings.length > 0 && (
                      <div className="text-[11px] text-amber-200 bg-amber-950/40 border border-amber-500/50 px-2 py-1.5 space-y-0.5 leading-snug">
                        {intervalsFeedback.warnings.map((w, idx) => (
                          <div key={idx}>• {w}</div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Strava VirtualRide OAuth Sync Strip (right alongside Intervals.icu) */}
                {stravaStatus && (
                  <div
                    data-testid="strava-settings-panel"
                    className="mb-3 p-2.5 bg-[#0B0F1A] border border-[#2C3B59] space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Activity className="w-3.5 h-3.5 text-[#FC4C02] shrink-0" />
                        <span className="font-pixel text-[11px] text-[#FC4C02]">
                          STRAVA VIRTUAL RIDE SYNC
                        </span>
                        {stravaStatus.connected && stravaStatus.athlete ? (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-bold truncate">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">{stravaStatus.athlete.name}</span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            Upload rides as VirtualRide with GPS map
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {!stravaStatus.available ? (
                          <span className="text-[10px] text-slate-500">Offline mode</span>
                        ) : stravaStatus.connected ? (
                          <button
                            type="button"
                            data-testid="strava-disconnect-btn"
                            onClick={() => {
                              soundManager.playClick();
                              void onDisconnectStrava?.();
                            }}
                            title="Disconnect Strava"
                            className="inline-flex items-center gap-1 px-2 py-1 bg-[#1A2234] hover:bg-rose-950/70 text-slate-300 hover:text-rose-200 border border-[#2C3B59] hover:border-rose-600/70 text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                          >
                            <Unlink className="w-3 h-3" />
                            <span>Disconnect</span>
                          </button>
                        ) : !stravaStatus.configured ? (
                          <span className="text-[10px] text-slate-500">Unavailable</span>
                        ) : (
                          <button
                            type="button"
                            data-testid="strava-connect-btn"
                            disabled={isConnectingStrava}
                            onClick={async () => {
                              if (!onConnectStrava) return;
                              soundManager.playClick();
                              setIsConnectingStrava(true);
                              try {
                                await onConnectStrava();
                              } finally {
                                setIsConnectingStrava(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#FC4C02] hover:bg-[#E34402] disabled:opacity-60 text-white font-pixel text-[10px] font-bold cursor-pointer whitespace-nowrap shrink-0"
                          >
                            {isConnectingStrava ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Link2 className="w-3 h-3" />
                            )}
                            <span>
                              {isConnectingStrava ? 'CONNECTING...' : 'CONNECT STRAVA'}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {!stravaStatus.available && stravaStatus.offlineReason && (
                      <div className="text-[11px] text-slate-400 leading-snug">
                        {stravaStatus.offlineReason}
                      </div>
                    )}
                    {stravaStatus.available && !stravaStatus.configured && (
                      <div className="text-[11px] text-slate-400 leading-snug">
                        Strava sync is temporarily unavailable.
                      </div>
                    )}
                    {stravaFeedback?.error && (
                      <div className="flex items-start gap-1.5 text-[11px] text-rose-200 bg-rose-950/50 border border-rose-600/60 px-2 py-1.5 leading-snug">
                        <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                        <span>{stravaFeedback.error}</span>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                  {/* User Critical Power Input */}
                  <div className="p-2 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="user-cp-watts-input"
                      className="block font-pixel text-[11px] text-[#FFD700] mb-1"
                    >
                      YOUR CRITICAL POWER / FTP (W)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustCp(-5)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        -5
                      </button>
                      <input
                        id="user-cp-watts-input"
                        data-testid="input-user-cp"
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
                              userMaxSprintWatts: Math.max(parsed + 50, profile.userMaxSprintWatts),
                            });
                            setSprintDraft(String(next.userMaxSprintWatts));
                            setPreviewRealWatts(next.userCpWatts);
                            onChangeProfile(next);
                          }
                        }}
                        onBlur={() => commitDraftNumbers(cpDraft, sprintDraft)}
                        className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-[#FFD700] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => adjustCp(5)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        +5
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      Maps 1:1 to <b className="text-slate-200">{selectedPlayerRider.name.split(' ').pop()}</b>'s{' '}
                      <b className="text-[#FFD700]">{selectedPlayerRider.criticalPower}W CP</b> ({cpMultiplier}x)
                    </div>
                  </div>

                  {/* User Max Sprint Power Input */}
                  <div className="p-2 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="user-sprint-watts-input"
                      className="block font-pixel text-[11px] text-emerald-400 mb-1"
                    >
                      YOUR MAX SPRINT POWER (W)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => adjustSprint(-10)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        -10
                      </button>
                      <input
                        id="user-sprint-watts-input"
                        data-testid="input-user-sprint"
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
                        className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-emerald-300 border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => adjustSprint(10)}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        +10
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      Maps 1:1 to <b className="text-slate-200">{selectedPlayerRider.name.split(' ').pop()}</b>'s{' '}
                      <b className="text-emerald-400">{proSprintWatts}W Peak</b> ({sprintMultiplier}x)
                    </div>
                  </div>
                </div>

                {/* Player Weight (kg) & Height (cm) Profile Inputs */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                  {/* Player Weight (kg) Input */}
                  <div className="p-2 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="user-weight-kg-input"
                      className="block font-pixel text-[11px] text-[#00E5FF] mb-1"
                    >
                      WEIGHT (KG)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentW = profile.weightKg ?? 70;
                          const nextW = Math.max(35, Math.min(140, Math.round(currentW - 1)));
                          const next = sanitizeUserPowerProfile({ ...profile, weightKg: nextW });
                          setWeightDraft(String(next.weightKg ?? 70));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        -1
                      </button>
                      <input
                        id="user-weight-kg-input"
                        data-testid="input-user-weight-kg"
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
                        className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-[#00E5FF] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentW = profile.weightKg ?? 70;
                          const nextW = Math.max(35, Math.min(140, Math.round(currentW + 1)));
                          const next = sanitizeUserPowerProfile({ ...profile, weightKg: nextW });
                          setWeightDraft(String(next.weightKg ?? 70));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        +1
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      Pro Weight: <b className="text-slate-200">{selectedPlayerRider.weightKg} kg</b>
                    </div>
                  </div>

                  {/* Player Height (cm) Input */}
                  <div className="p-2 bg-[#161E2E] border border-[#2C3B59]">
                    <label
                      htmlFor="user-height-cm-input"
                      className="block font-pixel text-[11px] text-[#00E5FF] mb-1"
                    >
                      HEIGHT (CM)
                    </label>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentH = clampPlayerHeightCm(
                            profile.heightCm,
                            DEFAULT_PLAYER_HEIGHT_CM
                          );
                          const nextH = clampPlayerHeightCm(currentH - 1);
                          const next = sanitizeUserPowerProfile({ ...profile, heightCm: nextH });
                          setHeightDraft(String(next.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        -1
                      </button>
                      <input
                        id="user-height-cm-input"
                        data-testid="input-user-height-cm"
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
                        className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-[#0B0F1A] text-[#00E5FF] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const currentH = clampPlayerHeightCm(
                            profile.heightCm,
                            DEFAULT_PLAYER_HEIGHT_CM
                          );
                          const nextH = clampPlayerHeightCm(currentH + 1);
                          const next = sanitizeUserPowerProfile({ ...profile, heightCm: nextH });
                          setHeightDraft(String(next.heightCm ?? DEFAULT_PLAYER_HEIGHT_CM));
                          onChangeProfile(next);
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-1 cursor-pointer"
                      >
                        +1
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 tabular-nums">
                      Pro Height: <b className="text-slate-200">{getRiderHeightCm(selectedPlayerRider)} cm</b> (Range {MIN_PLAYER_HEIGHT_CM}–{MAX_PLAYER_HEIGHT_CM} cm)
                    </div>
                  </div>
                </div>

                {/* Optional User W' Reserve (Anaerobic Curve Shape Above CP) */}
                <div className="mb-3 p-2 bg-[#161E2E] border border-[#2C3B59]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-pixel text-[11px] text-[#00E5FF]">
                        YOUR W&apos; RESERVE (ABOVE-CP CURVE ANCHORING)
                      </div>
                      <div className="text-[11px] text-slate-400 tabular-nums">
                        Used to match your 5m / 2m / 1m / 15s exhaustion times to{' '}
                        <b className="text-slate-200">{selectedPlayerRider.name.split(' ').pop()}</b>&apos;s{' '}
                        <b className="text-[#00E5FF]">{(baseProWPrimeJ / 1000).toFixed(1)} kJ</b> W&apos;.
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 tabular-nums">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const nextJ = Math.max(6000, resolvedUserWPrimeJ - 1000);
                          onChangeProfile(sanitizeUserPowerProfile({ ...profile, userWPrimeJoules: nextJ }));
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-0.5 cursor-pointer"
                      >
                        -1 kJ
                      </button>
                      <span className="px-2 py-0.5 bg-[#0B0F1A] border-2 border-[#2C3B59] font-pixel text-[13px] font-bold text-[#00E5FF]">
                        {(resolvedUserWPrimeJ / 1000).toFixed(1)} kJ
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          const nextJ = Math.min(45000, resolvedUserWPrimeJ + 1000);
                          onChangeProfile(sanitizeUserPowerProfile({ ...profile, userWPrimeJoules: nextJ }));
                        }}
                        className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-[13px] px-2 py-0.5 cursor-pointer"
                      >
                        +1 kJ
                      </button>
                      <button
                        type="button"
                        disabled={isAutoWPrime}
                        onClick={() => {
                          soundManager.playClick();
                          const next = { ...profile };
                          delete next.userWPrimeJoules;
                          onChangeProfile(sanitizeUserPowerProfile(next));
                        }}
                        title={`Auto-estimate (~${(estimateDefaultUserWPrimeJoules(profile.userCpWatts) / 1000).toFixed(1)} kJ from CP)`}
                        className={`px-2 py-0.5 text-[11px] font-bold border cursor-pointer whitespace-nowrap ${
                          isAutoWPrime
                            ? 'bg-emerald-600 text-white border-[#070B14]'
                            : 'bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border-[#3A4D73]'
                        }`}
                      >
                        {isAutoWPrime ? 'AUTO' : 'RESET AUTO'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* FTMS Road Slope Feel Row */}
                <div className="pt-2 border-t border-[#2C3B59]">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <label htmlFor="trainer-difficulty-slider" className="font-bold text-slate-200">
                        FTMS Road Slope Feel:
                      </label>
                      <span className="font-bold text-[#FFD700] tabular-nums">
                        {profile.trainerDifficultyPercent}%
                      </span>
                    </div>
                    <input
                      id="trainer-difficulty-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={profile.trainerDifficultyPercent}
                      onChange={(e) =>
                        onChangeProfile({
                          ...profile,
                          trainerDifficultyPercent: parseInt(e.target.value, 10),
                        })
                      }
                      className="w-full accent-[#FFD700] cursor-pointer"
                    />
                    <div className="text-[11px] text-slate-400">
                      100% sends true GPX gradient to FTMS trainer; 50% halves steepness feel.
                    </div>
                  </div>
                </div>

                {/* Compact Collapsible Physical Bike Setup (Dynamic Gearing Scaling) */}
                <div className="mt-3 pt-2 border-t border-[#2C3B59]">
                  <button
                    type="button"
                    data-testid="toggle-physical-bike-setup-btn"
                    aria-expanded={isBikeSetupOpen}
                    onClick={() => {
                      soundManager.playClick();
                      setIsBikeSetupOpen((prev) => !prev);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2 py-1.5 bg-[#161E2E] hover:bg-[#1E2940] border border-[#2C3B59] text-left cursor-pointer transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="font-pixel text-[11px] text-[#FFD700] flex items-center gap-1.5">
                        <span>Physical Bike Setup</span>
                        <span className="font-mono text-[11px] font-bold text-slate-300 tabular-nums">
                          {drivetrainSummary.userGearingLabel} ({drivetrainSummary.userMaxRatio.toFixed(2)})
                        </span>
                      </div>
                      <div
                        data-testid="modal-virtual-gearing-summary"
                        className="text-[11px] text-emerald-400 font-semibold truncate tabular-nums"
                      >
                        {drivetrainSummary.hudText}
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-[#00E5FF] shrink-0 whitespace-nowrap">
                      {isBikeSetupOpen ? 'Hide ▲' : 'Edit Gears ▼'}
                    </span>
                  </button>

                  {isBikeSetupOpen && (
                    <div
                      data-testid="physical-bike-setup-panel"
                      className="mt-1.5 p-2.5 bg-[#0B0F1A] border border-[#2C3B59] space-y-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label
                            htmlFor="physical-chainring-input"
                            className="block font-pixel text-[10.5px] text-[#00E5FF] mb-1"
                          >
                            MAX CHAINRING (TEETH)
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              aria-label="Decrease Max Chainring"
                              onClick={() => {
                                soundManager.playClick();
                                const nextRing = clampMaxChainringTeeth(
                                  drivetrainSummary.userChainring - 1
                                );
                                setChainringDraft(String(nextRing));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    maxChainringTeeth: nextRing,
                                  })
                                );
                              }}
                              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                            >
                              -1
                            </button>
                            <input
                              id="physical-chainring-input"
                              data-testid="input-max-chainring"
                              type="number"
                              min={MIN_CHAINRING_TEETH}
                              max={MAX_CHAINRING_TEETH}
                              value={chainringDraft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setChainringDraft(val);
                                const parsed = parseInt(val, 10);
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
                                const clamped = clampMaxChainringTeeth(chainringDraft);
                                setChainringDraft(String(clamped));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    maxChainringTeeth: clamped,
                                  })
                                );
                              }}
                              className="w-full px-2 py-1 text-center font-pixel text-[14px] font-bold bg-[#121824] text-[#FFD700] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                            />
                            <button
                              type="button"
                              aria-label="Increase Max Chainring"
                              onClick={() => {
                                soundManager.playClick();
                                const nextRing = clampMaxChainringTeeth(
                                  drivetrainSummary.userChainring + 1
                                );
                                setChainringDraft(String(nextRing));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    maxChainringTeeth: nextRing,
                                  })
                                );
                              }}
                              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                            >
                              +1
                            </button>
                          </div>
                          <div className="text-[10.5px] text-slate-400 mt-0.5 tabular-nums">
                            Range {MIN_CHAINRING_TEETH}–{MAX_CHAINRING_TEETH}T (default 50T)
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="physical-cog-input"
                            className="block font-pixel text-[10.5px] text-[#00E5FF] mb-1"
                          >
                            SMALLEST COG (TEETH)
                          </label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              aria-label="Decrease Smallest Cog"
                              onClick={() => {
                                soundManager.playClick();
                                const nextCog = clampMinCogTeeth(drivetrainSummary.userCog - 1);
                                setCogDraft(String(nextCog));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    minCogTeeth: nextCog,
                                  })
                                );
                              }}
                              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                            >
                              -1
                            </button>
                            <input
                              id="physical-cog-input"
                              data-testid="input-min-cog"
                              type="number"
                              min={MIN_COG_TEETH}
                              max={MAX_COG_TEETH}
                              value={cogDraft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCogDraft(val);
                                const parsed = parseInt(val, 10);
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
                                const clamped = clampMinCogTeeth(cogDraft);
                                setCogDraft(String(clamped));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    minCogTeeth: clamped,
                                  })
                                );
                              }}
                              className="w-full px-2 py-1 text-center font-pixel text-[14px] font-bold bg-[#121824] text-[#FFD700] border-2 border-[#2C3B59] focus:border-[#00E5FF] focus:outline-none tabular-nums"
                            />
                            <button
                              type="button"
                              aria-label="Increase Smallest Cog"
                              onClick={() => {
                                soundManager.playClick();
                                const nextCog = clampMinCogTeeth(drivetrainSummary.userCog + 1);
                                setCogDraft(String(nextCog));
                                onChangeProfile(
                                  sanitizeUserPowerProfile({
                                    ...profile,
                                    minCogTeeth: nextCog,
                                  })
                                );
                              }}
                              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border border-[#3A4D73] font-bold text-xs px-2 py-1 cursor-pointer"
                            >
                              +1
                            </button>
                          </div>
                          <div className="text-[10.5px] text-slate-400 mt-0.5 tabular-nums">
                            Range {MIN_COG_TEETH}–{MAX_COG_TEETH}T (default 11T)
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#2C3B59] text-[11px] text-slate-300 tabular-nums">
                        <span>
                          Your Hardest Ratio:{' '}
                          <b className="text-[#FFD700]">
                            {drivetrainSummary.userGearingLabel} ({drivetrainSummary.userMaxRatio.toFixed(3)})
                          </b>
                        </span>
                        <span>
                          Pro Target ({drivetrainSummary.proGearing.categoryLabel}):{' '}
                          <b className="text-emerald-400">
                            {drivetrainSummary.proGearing.label} ({drivetrainSummary.proGearing.proMaxRatio.toFixed(2)})
                          </b>{' '}
                          · Cw ×{Math.pow(drivetrainSummary.gearScaleFactor, 2).toFixed(2)} flat
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN (6 cols): Selected Pro Identity + Curve Translator + W' Rule */}
            <div className="lg:col-span-6 flex flex-col gap-3">
              {/* Pro Avatar Target Card */}
              <div className="p-3 bg-[#121824] border-2 border-[#FFD700]/70 font-mono">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-lg">{getCountryFlag(selectedPlayerRider.nationality)}</span>
                    <span
                      className="w-4 h-4 border border-[#070B14] shrink-0"
                      style={{ backgroundColor: palette.jersey }}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="font-pixel text-[13px] text-[#FFD700] truncate">
                          RIDING AS: {selectedPlayerRider.name.toUpperCase()}
                        </div>
                        {(seasonFatigueState?.isSeasonContext ||
                          effectivePhysiology.fatigue > 0 ||
                          effectivePhysiology.startingGlycogenPct < 1.0) && (
                          <span
                            title={`Fatigue ${Math.round(effectivePhysiology.fatigue)}/100 · CP ${effectiveProCp}W (${effectivePhysiology.cpPenaltyPercent > 0 ? `-${effectivePhysiology.cpPenaltyPercent}%` : '100%'}) · W' ${(effectiveProWPrimeMax / 1000).toFixed(1)}kJ (${effectivePhysiology.wPrimePenaltyPercent > 0 ? `-${effectivePhysiology.wPrimePenaltyPercent}%` : '100%'}) · Sprint ${proSprintWatts}W (${effectivePhysiology.sprintPenaltyPercent > 0 ? `-${effectivePhysiology.sprintPenaltyPercent}%` : '100%'}) · Start Glycogen ${Math.round(effectivePhysiology.startingGlycogenPercent)}%`}
                            className={`px-1.5 py-0.5 text-[10px] font-bold border tabular-nums ${fatigueBand.badgeBgClass} ${fatigueBand.badgeBorderClass} ${fatigueBand.textClass}`}
                          >
                            FATIGUE {Math.round(effectivePhysiology.fatigue)}/100 ({fatigueBand.label})
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-300 truncate">
                        {selectedPlayerRider.team} · {selectedPlayerRider.phenotype} · {selectedPlayerRider.weightKg}kg / {getRiderHeightCm(selectedPlayerRider)}cm · ★{' '}
                        {ratingInfo.ratingDisplay}
                      </div>
                    </div>
                  </div>

                  {onOpenRiderPicker && (
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onOpenRiderPicker();
                      }}
                      className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border border-[#3A4D73] font-pixel text-[10.5px] px-2.5 py-1 shrink-0 cursor-pointer whitespace-nowrap"
                    >
                      SWITCH PRO
                    </button>
                  )}
                </div>

                {/* Headline Conversion Highlight Banner */}
                <div
                  data-testid="scaling-headline-summary"
                  className="grid grid-cols-3 gap-2 p-2 bg-[#0B0F1A] text-slate-100 border border-[#2C3B59] text-center tabular-nums"
                >
                  <div>
                    <div className="text-[10px] text-[#FFD700] font-pixel">CRITICAL POWER</div>
                    <div className="text-[13px] font-black mt-0.5">
                      <span className="text-[#00E5FF]">{profile.userCpWatts}W</span>
                      <span className="text-slate-500 mx-1">→</span>
                      <span className="text-[#FFD700]">{effectiveProCp}W</span>
                    </div>
                    {effectivePhysiology.cpPenaltyPercent > 0 && (
                      <div className="text-[10px] text-amber-300">
                        Base {selectedPlayerRider.criticalPower}W (-{effectivePhysiology.cpPenaltyPercent}%)
                      </div>
                    )}
                  </div>
                  <div className="border-l border-[#2C3B59]">
                    <div className="text-[10px] text-[#00E5FF] font-pixel">PRO W&apos; CURVE</div>
                    <div className="text-[13px] font-black mt-0.5">
                      <span className="text-[#00E5FF]">{(resolvedUserWPrimeJ / 1000).toFixed(1)}kJ</span>
                      <span className="text-slate-500 mx-1">→</span>
                      <span className="text-cyan-200">{(effectiveProWPrimeMax / 1000).toFixed(1)}kJ</span>
                    </div>
                    {effectivePhysiology.wPrimePenaltyPercent > 0 && (
                      <div className="text-[10px] text-amber-300">
                        Base {(baseProWPrimeJ / 1000).toFixed(1)}kJ (-{effectivePhysiology.wPrimePenaltyPercent}%)
                      </div>
                    )}
                  </div>
                  <div className="border-l border-[#2C3B59]">
                    <div className="text-[10px] text-emerald-400 font-pixel">MAX SPRINT</div>
                    <div className="text-[13px] font-black mt-0.5">
                      <span className="text-[#00E5FF]">{profile.userMaxSprintWatts}W</span>
                      <span className="text-slate-500 mx-1">→</span>
                      <span className="text-emerald-300">{proSprintWatts}W</span>
                    </div>
                    {effectivePhysiology.sprintPenaltyPercent > 0 && (
                      <div className="text-[10px] text-amber-300">
                        Base {baseProSprintWatts}W (-{effectivePhysiology.sprintPenaltyPercent}%)
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* SVG Curve + Interactive Test Slider + Zone Table */}
              <div className="p-3 bg-[#121824] border-2 border-[#2C3B59] font-mono flex-1 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-pixel text-[11px] text-[#00E5FF]">
                      3. LIVE POWER CURVE TRANSLATOR
                    </span>
                    <span className="text-xs font-bold text-emerald-400 tabular-nums">
                      {activeLiveRealWatts}W Real → {activeScaledProWatts}W ({activeScaledWkg} w/kg)
                    </span>
                  </div>

                  {/* SVG Piecewise Curve */}
                  <div className="bg-[#0B0F1A] border border-[#2C3B59] p-1.5 mb-2">
                    <svg
                      viewBox={`0 0 ${svgW} ${svgH}`}
                      className="w-full h-28 block"
                      aria-label="User Watts to Pro Watts Scaling Curve"
                    >
                      {/* Grid lines */}
                      <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#334155" strokeWidth="1" />
                      <line
                        x1={padL}
                        y1={padT + plotH}
                        x2={padL + plotW}
                        y2={padT + plotH}
                        stroke="#334155"
                        strokeWidth="1"
                      />
                      {/* Dashed CP crosshair */}
                      <line
                        x1={cpX}
                        y1={cpY}
                        x2={cpX}
                        y2={padT + plotH}
                        stroke="#FFD700"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                      <line
                        x1={padL}
                        y1={cpY}
                        x2={cpX}
                        y2={cpY}
                        stroke="#FFD700"
                        strokeDasharray="3 3"
                        strokeWidth="1"
                      />
                      {/* Naive linear CP->Sprint reference (shown dashed so user sees W' curve difference) */}
                      <line
                        x1={cpX}
                        y1={cpY}
                        x2={maxPtX}
                        y2={maxPtY}
                        stroke="#475569"
                        strokeDasharray="2 3"
                        strokeWidth="1"
                      />
                      {/* Scaled User -> Pro W'-Matched Curve */}
                      <polyline
                        fill="none"
                        stroke="#34d399"
                        strokeWidth="2.5"
                        points={polylinePoints}
                      />
                      {/* Intermediate W' Duration Anchor Dots (5m, 1m, 15s) */}
                      {keyCurveDots.map((dot) => (
                        <circle
                          key={dot.id}
                          cx={toX(dot.realWatts)}
                          cy={toY(dot.proWatts)}
                          r="2.6"
                          fill="#a7f3d0"
                          stroke="#064e3b"
                          strokeWidth="0.8"
                        />
                      ))}
                      {/* CP Anchor Dot */}
                      <circle cx={cpX} cy={cpY} r="4" fill="#FFD700" stroke="#070B14" strokeWidth="1" />
                      {/* Max Sprint Anchor Dot */}
                      <circle cx={maxPtX} cy={maxPtY} r="4" fill="#34d399" stroke="#070B14" strokeWidth="1" />
                      {/* Live Preview Dot */}
                      <circle cx={liveX} cy={liveY} r="5" fill="#00E5FF" stroke="#fff" strokeWidth="1.5" />

                      {/* Axis Labels */}
                      <text x={cpX} y={svgH - 5} fill="#FFD700" fontSize="8" textAnchor="middle">
                        CP {profile.userCpWatts}W
                      </text>
                      <text x={maxPtX - 8} y={svgH - 5} fill="#34d399" fontSize="8" textAnchor="end">
                        Max {profile.userMaxSprintWatts}W
                      </text>
                      <text x={padL + 4} y={cpY - 4} fill="#FFD700" fontSize="8">
                        {effectiveProCp}W
                      </text>
                      <text x={maxPtX - 4} y={maxPtY - 6} fill="#34d399" fontSize="8" textAnchor="end">
                        {proSprintWatts}W
                      </text>
                    </svg>
                  </div>

                  {/* Interactive Test Slider */}
                  <div className="mb-2 bg-[#161E2E] p-2 border border-[#2C3B59]">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <label htmlFor="curve-preview-slider" className="font-bold text-slate-200">
                        {bleState.trainerStatus === 'connected'
                          ? 'Live BLE Trainer Input:'
                          : 'Test Effort / Virtual Pedals:'}
                      </label>
                      <span className="font-bold text-[#00E5FF] tabular-nums">
                        At {activeLiveRealWatts}W you → {selectedPlayerRider.name.split(' ').pop()} pushes{' '}
                        {activeScaledProWatts}W
                      </span>
                    </div>
                    <input
                      id="curve-preview-slider"
                      data-testid="setup-preview-watts-slider"
                      type="range"
                      min={0}
                      max={Math.round(profile.userMaxSprintWatts * 1.1)}
                      step={5}
                      value={
                        bleState.trainerStatus === 'connected'
                          ? bleState.rawPowerWatts
                          : previewRealWatts
                      }
                      disabled={bleState.trainerStatus === 'connected'}
                      onChange={(e) => {
                        const w = parseInt(e.target.value, 10);
                        setPreviewRealWatts(w);
                        onChangeVirtualTrainerWatts?.(w);
                      }}
                      className="w-full accent-[#00E5FF] cursor-pointer"
                    />
                  </div>

                  {/* 7-Anchor Zone Conversion Table */}
                  <div className="border border-[#2C3B59] overflow-hidden text-xs tabular-nums">
                    <div className="grid grid-cols-12 bg-[#0B0F1A] text-[#FFD700] border-b border-[#2C3B59] font-pixel text-[10px] px-2 py-1">
                      <span className="col-span-5">TRAINING ZONE</span>
                      <span className="col-span-3 text-right">YOUR WATTS</span>
                      <span className="col-span-4 text-right">PRO IN-GAME</span>
                    </div>
                    <div className="divide-y divide-[#2C3B59]/70">
                      {anchors.map((row) => {
                        const isKeyAnchor = row.id === 'cp' || row.id === 'sprint';
                        return (
                          <div
                            key={row.id}
                            className={`grid grid-cols-12 px-2 py-0.5 items-center ${
                              isKeyAnchor ? 'bg-[#243049] font-bold' : 'bg-[#121824]'
                            }`}
                          >
                            <span className="col-span-5 truncate text-slate-200">
                              {row.label}{' '}
                              <span className="text-[10px] text-slate-400">({row.zoneHint})</span>
                            </span>
                            <span className="col-span-3 text-right text-[#00E5FF] font-semibold">
                              {row.realWatts}W
                            </span>
                            <span className="col-span-4 text-right text-emerald-400 font-bold">
                              {row.proWatts}W{' '}
                              <span className="text-[10px] text-slate-400">({row.scaleFactor}x)</span>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* FTMS SIM Mode + Human Legs Callout */}
                <div className="mt-2.5 p-2 bg-[#0B0F1A] text-slate-200 border border-[#2C3B59] text-[11px] leading-snug space-y-1">
                  <div className="font-pixel text-[10.5px] text-[#FFD700]">
                    ⚡ INDOOR BIKE SIMULATION (FTMS 0x11 SIM MODE)
                  </div>
                  <div className="text-slate-300">
                    <b>Grade:</b> Real road slope % (climbs &amp; descents) ·{' '}
                    <b>Wind Resistance (Cw):</b> Still air baseline dynamically reduced up to -45% when drafting ·{' '}
                    <b>Rolling Resistance (Crr):</b> Tarmac 0.0045 · Sterrato 0.0070 · Cobbles 0.0095.
                  </div>
                  <div className="text-emerald-400">
                    <b>No Player W&apos; or Glycogen Bars:</b> Stamina &amp; fueling are 100% up to you on the bike while AI pros track their normal W&apos; and glycogen!
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
