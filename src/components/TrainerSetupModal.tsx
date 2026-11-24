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
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  calculateSprintPower,
  getCountryFlag,
  getTeamPalette,
  mapPhenotypeToLegacyArchetype,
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
import { soundManager } from '../game/audio.ts';

interface TrainerSetupModalProps {
  isOpen: boolean;
  onClose: () => void;
  tourDivision: TourDivision;
  selectedPlayerRider: ProRiderDefinition;
  activeRoute?: CourseRoute | null;
  profile: UserPowerProfile;
  onChangeProfile: (next: UserPowerProfile) => void;
  bleState: BluetoothTelemetryState;
  onConnectTrainer: () => void;
  onDisconnectTrainer: () => void;
  onConnectHr: () => void;
  onDisconnectHr: () => void;
  onOpenRiderPicker?: () => void;
  virtualTrainerWatts?: number;
  onChangeVirtualTrainerWatts?: (watts: number) => void;
}

export const TrainerSetupModal: React.FC<TrainerSetupModalProps> = ({
  isOpen,
  onClose,
  tourDivision,
  selectedPlayerRider,
  activeRoute = null,
  profile,
  onChangeProfile,
  bleState,
  onConnectTrainer,
  onDisconnectTrainer,
  onConnectHr,
  onDisconnectHr,
  onOpenRiderPicker,
  virtualTrainerWatts = 0,
  onChangeVirtualTrainerWatts,
}) => {
  const [cpDraft, setCpDraft] = useState<string>(String(profile.userCpWatts));
  const [sprintDraft, setSprintDraft] = useState<string>(String(profile.userMaxSprintWatts));
  const [chainringDraft, setChainringDraft] = useState<string>(
    String(clampMaxChainringTeeth(profile.maxChainringTeeth))
  );
  const [cogDraft, setCogDraft] = useState<string>(
    String(clampMinCogTeeth(profile.minCogTeeth))
  );
  const [isBikeSetupOpen, setIsBikeSetupOpen] = useState<boolean>(false);
  const [previewRealWatts, setPreviewRealWatts] = useState<number>(profile.userCpWatts);

  useEffect(() => {
    setCpDraft(String(profile.userCpWatts));
    setSprintDraft(String(profile.userMaxSprintWatts));
    setChainringDraft(String(clampMaxChainringTeeth(profile.maxChainringTeeth)));
    setCogDraft(String(clampMinCogTeeth(profile.minCogTeeth)));
  }, [
    profile.userCpWatts,
    profile.userMaxSprintWatts,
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

  const proBonuses = useMemo(
    () => calculatePhenotypeBonuses(selectedPlayerRider.phenotype),
    [selectedPlayerRider.phenotype]
  );

  const proSprintWatts = useMemo(
    () => calculateSprintPower(selectedPlayerRider.criticalPower, selectedPlayerRider.phenotype),
    [selectedPlayerRider]
  );

  const proTarget = useMemo(
    () => ({
      criticalPower: selectedPlayerRider.criticalPower,
      maxSprintPower: proSprintWatts,
      wPrimeMax: proBonuses.wPrimeMax,
    }),
    [selectedPlayerRider.criticalPower, proSprintWatts, proBonuses.wPrimeMax]
  );

  const ratingInfo = useMemo(
    () => calculateRiderRating(selectedPlayerRider),
    [selectedPlayerRider]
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
  const cpY = toY(selectedPlayerRider.criticalPower);
  const maxPtX = toX(profile.userMaxSprintWatts);
  const maxPtY = toY(proSprintWatts);
  const liveX = toX(activeLiveRealWatts);
  const liveY = toY(activeScaledProWatts);
  const polylinePoints = curvePlotPoints.map((pt) => `${toX(pt.realWatts).toFixed(1)},${toY(pt.proWatts).toFixed(1)}`).join(' ');
  const keyCurveDots = anchors.filter(
    (a) => a.id === 'vo2_5m' || a.id === 'anaerobic_1m' || a.id === 'sprint_15s'
  );

  const cpMultiplier = (selectedPlayerRider.criticalPower / Math.max(1, profile.userCpWatts)).toFixed(2);
  const sprintMultiplier = (proSprintWatts / Math.max(1, profile.userMaxSprintWatts)).toFixed(2);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="trainer-modal-title"
      data-testid="trainer-setup-modal"
      className="fixed inset-0 z-50 bg-stone-950/85 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto select-none"
    >
      <div className="pixel-box w-full max-w-5xl bg-[#fff8e7] p-4 md:p-5 max-h-[94vh] flex flex-col overflow-hidden text-stone-900 border-3 border-amber-950 shadow-2xl my-auto">
        {/* Top Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-amber-950/40 pb-2.5 mb-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2
                id="trainer-modal-title"
                className="font-pixel text-[15px] md:text-[17px] text-amber-950 flex items-center gap-2"
              >
                <span>📡</span>
                <span>SMART TRAINER, HRM &amp; PRO POWER SCALING</span>
              </h2>
              <span className="font-pixel text-[11px] px-2 py-0.5 border font-bold bg-emerald-600 text-white border-emerald-950 whitespace-nowrap">
                ● FTMS SIM MODE + PRO SCALING
              </span>
            </div>
            <p className="font-mono text-[13px] text-stone-700 mt-0.5">
              Pair your Bluetooth Smart Trainer &amp; Heart Rate Monitor, enter your real CP and Max Sprint, and ride in-game with{' '}
              <b className="text-amber-950">{selectedPlayerRider.name}</b>&apos;s WorldTour power curve.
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
              className="pixel-btn bg-emerald-600 hover:bg-emerald-500 font-pixel text-[13px] px-3.5 py-1.5 text-white cursor-pointer whitespace-nowrap"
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
            <div className="pixel-box-sm p-3 bg-stone-900 text-amber-50 border-2 border-amber-950 font-mono">
              <div className="flex items-center justify-between border-b border-stone-700 pb-1.5 mb-2">
                <span className="font-pixel text-xs text-amber-300">
                  1. BLUETOOTH SENSORS (FTMS / POWER / HR)
                </span>
                {(isEmbeddedIframe || !bleState.supported) && typeof window !== 'undefined' && (
                  <a
                    href={window.location.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] bg-sky-700 hover:bg-sky-600 text-white px-2 py-0.5 border border-sky-300 font-bold whitespace-nowrap"
                  >
                    ↗ Open in Full Tab
                  </a>
                )}
              </div>

              {!bleState.supported && (
                <div className="mb-2 p-2 bg-amber-950/90 border border-amber-500/60 text-xs text-amber-200 leading-snug">
                  Web Bluetooth requires Chrome, Edge, or Opera over HTTPS/localhost. Without a paired trainer, races run in AI Simulation Mode (1x–8x with Team Director controls).
                </div>
              )}

              {/* Smart Trainer / Power Meter Row */}
              <div className="p-2 bg-stone-800/90 border border-stone-700 mb-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-pixel text-[11px] text-sky-300 flex items-center gap-1.5">
                      <span>🚴 SMART TRAINER / POWER METER</span>
                      {bleState.trainerStatus === 'connected' && (
                        <span className="bg-emerald-600 text-white px-1.5 py-0.2 text-[10px]">
                          CONNECTED
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-stone-300 mt-0.5">
                      {bleState.trainerStatus === 'connected'
                        ? `${bleState.trainerName} ${
                            bleState.supportsSimControl
                              ? '· FTMS Road Grade Sim Ready'
                              : '· BLE Power Stream'
                          }`
                        : 'Supports FTMS (0x1826) & Cycling Power (0x1818)'}
                    </div>
                  </div>

                  {bleState.trainerStatus === 'connected' ? (
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onDisconnectTrainer();
                      }}
                      className="pixel-btn bg-rose-700 hover:bg-rose-600 text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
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
                      className="pixel-btn bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {bleState.trainerStatus === 'connecting' ? 'PAIRING...' : '📡 PAIR TRAINER'}
                    </button>
                  )}
                </div>

                {/* Live Trainer Readout */}
                <div className="grid grid-cols-3 gap-1.5 mt-2 pt-1.5 border-t border-stone-700/80 text-center tabular-nums">
                  <div className="bg-stone-900/90 p-1 border border-stone-700">
                    <div className="text-[10px] text-stone-400">RAW WATTS</div>
                    <div className="text-[15px] font-black text-amber-300">
                      {bleState.trainerStatus === 'connected' ? `${bleState.rawPowerWatts}W` : '--'}
                    </div>
                  </div>
                  <div className="bg-stone-900/90 p-1 border border-stone-700">
                    <div className="text-[10px] text-stone-400">CADENCE</div>
                    <div className="text-[15px] font-black text-sky-200">
                      {bleState.cadenceRpm !== null ? `${bleState.cadenceRpm} rpm` : '--'}
                    </div>
                  </div>
                  <div className="bg-stone-900/90 p-1 border border-stone-700">
                    <div className="text-[10px] text-stone-400">SCALED PRO</div>
                    <div className="text-[15px] font-black text-emerald-400">
                      {bleState.trainerStatus === 'connected'
                        ? `${scaleRealWattsToPro(bleState.rawPowerWatts, profile, proTarget)}W`
                        : '--'}
                    </div>
                  </div>
                </div>

                {bleState.trainerError && (
                  <div className="mt-1.5 text-[11px] text-amber-300 bg-rose-950/70 border border-rose-700 p-1.5 leading-snug">
                    {bleState.trainerError}
                  </div>
                )}
              </div>

              {/* Heart Rate Monitor Row */}
              <div className="p-2 bg-stone-800/90 border border-stone-700">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-pixel text-[11px] text-rose-300 flex items-center gap-1.5">
                      <span>❤️ HEART RATE MONITOR</span>
                      {bleState.hrStatus === 'connected' && (
                        <span className="bg-emerald-600 text-white px-1.5 py-0.2 text-[10px]">
                          CONNECTED
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-stone-300 mt-0.5 tabular-nums">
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
                      className="pixel-btn bg-rose-700 hover:bg-rose-600 text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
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
                      className="pixel-btn bg-rose-700 hover:bg-rose-600 disabled:opacity-50 text-white font-pixel text-[11px] px-2.5 py-1.5 cursor-pointer shrink-0 whitespace-nowrap"
                    >
                      {bleState.hrStatus === 'connecting' ? 'PAIRING...' : '❤️ PAIR HRM'}
                    </button>
                  )}
                </div>

                {bleState.hrError && (
                  <div className="mt-1.5 text-[11px] text-amber-300 bg-rose-950/70 border border-rose-700 p-1.5 leading-snug">
                    {bleState.hrError}
                  </div>
                )}
              </div>
            </div>

            {/* 2. Your Real Power Profile Inputs */}
            <div className="pixel-box-sm p-3 bg-white border-2 border-amber-950 font-mono">
              <div className="flex items-center justify-between border-b border-amber-900/30 pb-1.5 mb-2.5">
                <span className="font-pixel text-xs text-amber-950">
                  2. YOUR REAL PHYSIOLOGY (CP &amp; MAX SPRINT)
                </span>
                <div className="flex items-center gap-1 text-[11px]">
                  <span className="text-stone-500">Quick fill:</span>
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
                      className="px-1.5 py-0.5 bg-amber-100 hover:bg-amber-200 border border-amber-900/50 text-amber-950 font-bold cursor-pointer tabular-nums whitespace-nowrap"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                {/* User Critical Power Input */}
                <div className="p-2 bg-amber-50 border border-amber-900/40">
                  <label
                    htmlFor="user-cp-watts-input"
                    className="block font-pixel text-[11px] text-amber-950 mb-1"
                  >
                    YOUR CRITICAL POWER / FTP (W)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => adjustCp(-5)}
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-1 cursor-pointer"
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
                      className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-white border-2 border-amber-950 tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => adjustCp(5)}
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-1 cursor-pointer"
                    >
                      +5
                    </button>
                  </div>
                  <div className="text-[11px] text-stone-600 mt-1 tabular-nums">
                    Maps 1:1 to <b>{selectedPlayerRider.name.split(' ').pop()}</b>'s{' '}
                    <b className="text-amber-950">{selectedPlayerRider.criticalPower}W CP</b> ({cpMultiplier}x)
                  </div>
                </div>

                {/* User Max Sprint Power Input */}
                <div className="p-2 bg-amber-50 border border-amber-900/40">
                  <label
                    htmlFor="user-sprint-watts-input"
                    className="block font-pixel text-[11px] text-emerald-950 mb-1"
                  >
                    YOUR MAX SPRINT POWER (W)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => adjustSprint(-10)}
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-1 cursor-pointer"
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
                      className="w-full px-2 py-1 text-center font-pixel text-[15px] font-bold bg-white border-2 border-amber-950 tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => adjustSprint(10)}
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-1 cursor-pointer"
                    >
                      +10
                    </button>
                  </div>
                  <div className="text-[11px] text-stone-600 mt-1 tabular-nums">
                    Maps 1:1 to <b>{selectedPlayerRider.name.split(' ').pop()}</b>'s{' '}
                    <b className="text-emerald-800">{proSprintWatts}W Peak</b> ({sprintMultiplier}x)
                  </div>
                </div>
              </div>

              {/* Optional User W' Reserve (Anaerobic Curve Shape Above CP) */}
              <div className="mb-3 p-2 bg-amber-50 border border-amber-900/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-pixel text-[11px] text-amber-950">
                      YOUR W&apos; RESERVE (ABOVE-CP CURVE ANCHORING)
                    </div>
                    <div className="text-[11px] text-stone-600 tabular-nums">
                      Used to match your 5m / 2m / 1m / 15s exhaustion times to{' '}
                      <b>{selectedPlayerRider.name.split(' ').pop()}</b>&apos;s{' '}
                      <b className="text-sky-900">{(proBonuses.wPrimeMax / 1000).toFixed(1)} kJ</b> W&apos;.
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
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-0.5 cursor-pointer"
                    >
                      -1 kJ
                    </button>
                    <span className="px-2 py-0.5 bg-white border-2 border-amber-950 font-pixel text-[13px] font-bold text-stone-900">
                      {(resolvedUserWPrimeJ / 1000).toFixed(1)} kJ
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        const nextJ = Math.min(45000, resolvedUserWPrimeJ + 1000);
                        onChangeProfile(sanitizeUserPowerProfile({ ...profile, userWPrimeJoules: nextJ }));
                      }}
                      className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-[13px] px-2 py-0.5 cursor-pointer"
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
                          ? 'bg-emerald-700 text-white border-emerald-950'
                          : 'bg-amber-100 hover:bg-amber-200 text-stone-800 border-amber-900/40'
                      }`}
                    >
                      {isAutoWPrime ? 'AUTO' : 'RESET AUTO'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Slope Feel & Power Smoothing Row */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-amber-900/20">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <label htmlFor="trainer-difficulty-slider" className="font-bold text-stone-800">
                      FTMS Road Slope Feel:
                    </label>
                    <span className="font-bold text-amber-950 tabular-nums">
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
                    className="w-full accent-amber-700 cursor-pointer"
                  />
                  <div className="text-[11px] text-stone-500">
                    100% sends true GPX gradient to FTMS trainer; 50% halves steepness feel.
                  </div>
                </div>

                <div>
                  <div className="text-xs font-bold text-stone-800 mb-1">
                    Power Smoothing Window:
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([1, 3] as const).map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onChangeProfile({ ...profile, powerSmoothingSeconds: sec });
                        }}
                        className={`py-1 px-2 text-xs border font-bold cursor-pointer ${
                          profile.powerSmoothingSeconds === sec
                            ? 'bg-amber-900 text-amber-50 border-amber-950'
                            : 'bg-amber-50 hover:bg-amber-100 text-stone-800 border-amber-900/40'
                        }`}
                      >
                        {sec === 1 ? '1s Instant' : '3s Smooth'}
                      </button>
                    ))}
                  </div>
                  <div className="text-[11px] text-stone-500 mt-1">
                    3s rolling average steadies jumpy pedal-based power meters.
                  </div>
                </div>
              </div>

              {/* Compact Collapsible Physical Bike Setup (Dynamic Gearing Scaling) */}
              <div className="mt-3 pt-2 border-t border-amber-900/20">
                <button
                  type="button"
                  data-testid="toggle-physical-bike-setup-btn"
                  aria-expanded={isBikeSetupOpen}
                  onClick={() => {
                    soundManager.playClick();
                    setIsBikeSetupOpen((prev) => !prev);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 bg-amber-50 hover:bg-amber-100 border border-amber-900/40 text-left cursor-pointer transition-colors"
                >
                  <div className="min-w-0">
                    <div className="font-pixel text-[11px] text-amber-950 flex items-center gap-1.5">
                      <span>Physical Bike Setup</span>
                      <span className="font-mono text-[11px] font-bold text-stone-700 tabular-nums">
                        {drivetrainSummary.userGearingLabel} ({drivetrainSummary.userMaxRatio.toFixed(2)})
                      </span>
                    </div>
                    <div
                      data-testid="modal-virtual-gearing-summary"
                      className="text-[11px] text-emerald-900 font-semibold truncate tabular-nums"
                    >
                      {drivetrainSummary.hudText}
                    </div>
                  </div>
                  <span className="text-[11px] font-bold text-amber-900 shrink-0 whitespace-nowrap">
                    {isBikeSetupOpen ? 'Hide ▲' : 'Edit Gears ▼'}
                  </span>
                </button>

                {isBikeSetupOpen && (
                  <div
                    data-testid="physical-bike-setup-panel"
                    className="mt-1.5 p-2.5 bg-amber-50/70 border border-amber-900/40 space-y-2"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="physical-chainring-input"
                          className="block font-pixel text-[10.5px] text-amber-950 mb-1"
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
                            className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-xs px-2 py-1 cursor-pointer"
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
                            className="w-full px-2 py-1 text-center font-pixel text-[14px] font-bold bg-white border-2 border-amber-950 tabular-nums"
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
                            className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-xs px-2 py-1 cursor-pointer"
                          >
                            +1
                          </button>
                        </div>
                        <div className="text-[10.5px] text-stone-600 mt-0.5 tabular-nums">
                          Range {MIN_CHAINRING_TEETH}–{MAX_CHAINRING_TEETH}T (default 50T)
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="physical-cog-input"
                          className="block font-pixel text-[10.5px] text-amber-950 mb-1"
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
                            className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-xs px-2 py-1 cursor-pointer"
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
                            className="w-full px-2 py-1 text-center font-pixel text-[14px] font-bold bg-white border-2 border-amber-950 tabular-nums"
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
                            className="pixel-btn bg-amber-200 hover:bg-amber-300 text-stone-900 font-bold text-xs px-2 py-1 cursor-pointer"
                          >
                            +1
                          </button>
                        </div>
                        <div className="text-[10.5px] text-stone-600 mt-0.5 tabular-nums">
                          Range {MIN_COG_TEETH}–{MAX_COG_TEETH}T (default 11T)
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-amber-900/20 text-[11px] text-stone-700 tabular-nums">
                      <span>
                        Your Hardest Ratio:{' '}
                        <b className="text-amber-950">
                          {drivetrainSummary.userGearingLabel} ({drivetrainSummary.userMaxRatio.toFixed(3)})
                        </b>
                      </span>
                      <span>
                        Pro Target ({drivetrainSummary.proGearing.categoryLabel}):{' '}
                        <b className="text-emerald-900">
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
            <div className="pixel-box-sm p-3 bg-amber-100 border-2 border-amber-950 font-mono">
              <div className="flex items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-lg">{getCountryFlag(selectedPlayerRider.nationality)}</span>
                  <span
                    className="w-4 h-4 border border-black shrink-0"
                    style={{ backgroundColor: palette.jersey }}
                  />
                  <div className="min-w-0">
                    <div className="font-pixel text-[13px] text-amber-950 truncate">
                      RIDING AS: {selectedPlayerRider.name.toUpperCase()}
                    </div>
                    <div className="text-xs text-stone-700 truncate">
                      {selectedPlayerRider.team} · {selectedPlayerRider.phenotype} · ★{' '}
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
                    className="pixel-btn bg-sky-200 hover:bg-sky-300 text-sky-950 font-pixel text-[10.5px] px-2.5 py-1 shrink-0 cursor-pointer whitespace-nowrap"
                  >
                    SWITCH PRO
                  </button>
                )}
              </div>

              {/* Headline Conversion Highlight Banner */}
              <div
                data-testid="scaling-headline-summary"
                className="grid grid-cols-3 gap-2 p-2 bg-stone-900 text-amber-100 border border-amber-950 text-center tabular-nums"
              >
                <div>
                  <div className="text-[10px] text-amber-400 font-pixel">CRITICAL POWER</div>
                  <div className="text-[13px] font-black mt-0.5">
                    <span className="text-sky-300">{profile.userCpWatts}W</span>
                    <span className="text-stone-400 mx-1">→</span>
                    <span className="text-amber-300">{selectedPlayerRider.criticalPower}W</span>
                  </div>
                </div>
                <div className="border-l border-stone-700">
                  <div className="text-[10px] text-sky-400 font-pixel">PRO W&apos; CURVE</div>
                  <div className="text-[13px] font-black mt-0.5">
                    <span className="text-sky-300">{(resolvedUserWPrimeJ / 1000).toFixed(1)}kJ</span>
                    <span className="text-stone-400 mx-1">→</span>
                    <span className="text-sky-200">{(proBonuses.wPrimeMax / 1000).toFixed(1)}kJ</span>
                  </div>
                </div>
                <div className="border-l border-stone-700">
                  <div className="text-[10px] text-emerald-400 font-pixel">MAX SPRINT</div>
                  <div className="text-[13px] font-black mt-0.5">
                    <span className="text-sky-300">{profile.userMaxSprintWatts}W</span>
                    <span className="text-stone-400 mx-1">→</span>
                    <span className="text-emerald-300">{proSprintWatts}W</span>
                  </div>
                </div>
              </div>
            </div>

            {/* SVG Curve + Interactive Test Slider + Zone Table */}
            <div className="pixel-box-sm p-3 bg-white border-2 border-amber-950 font-mono flex-1 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-pixel text-[11px] text-amber-950">
                    3. LIVE POWER CURVE TRANSLATOR
                  </span>
                  <span className="text-xs font-bold text-emerald-800 tabular-nums">
                    {activeLiveRealWatts}W Real → {activeScaledProWatts}W ({activeScaledWkg} w/kg)
                  </span>
                </div>

                {/* SVG Piecewise Curve */}
                <div className="bg-stone-950 border border-amber-950 p-1.5 mb-2">
                  <svg
                    viewBox={`0 0 ${svgW} ${svgH}`}
                    className="w-full h-28 block"
                    aria-label="User Watts to Pro Watts Scaling Curve"
                  >
                    {/* Grid lines */}
                    <line x1={padL} y1={padT} x2={padL} y2={padT + plotH} stroke="#57534e" strokeWidth="1" />
                    <line
                      x1={padL}
                      y1={padT + plotH}
                      x2={padL + plotW}
                      y2={padT + plotH}
                      stroke="#57534e"
                      strokeWidth="1"
                    />
                    {/* Dashed CP crosshair */}
                    <line
                      x1={cpX}
                      y1={cpY}
                      x2={cpX}
                      y2={padT + plotH}
                      stroke="#fbbf24"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                    />
                    <line
                      x1={padL}
                      y1={cpY}
                      x2={cpX}
                      y2={cpY}
                      stroke="#fbbf24"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                    />
                    {/* Naive linear CP->Sprint reference (shown dashed so user sees W' curve difference) */}
                    <line
                      x1={cpX}
                      y1={cpY}
                      x2={maxPtX}
                      y2={maxPtY}
                      stroke="#57534e"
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
                    <circle cx={cpX} cy={cpY} r="4" fill="#fbbf24" stroke="#000" strokeWidth="1" />
                    {/* Max Sprint Anchor Dot */}
                    <circle cx={maxPtX} cy={maxPtY} r="4" fill="#34d399" stroke="#000" strokeWidth="1" />
                    {/* Live Preview Dot */}
                    <circle cx={liveX} cy={liveY} r="5" fill="#38bdf8" stroke="#fff" strokeWidth="1.5" />

                    {/* Axis Labels */}
                    <text x={cpX} y={svgH - 5} fill="#fbbf24" fontSize="8" textAnchor="middle">
                      CP {profile.userCpWatts}W
                    </text>
                    <text x={maxPtX - 8} y={svgH - 5} fill="#34d399" fontSize="8" textAnchor="end">
                      Max {profile.userMaxSprintWatts}W
                    </text>
                    <text x={padL + 4} y={cpY - 4} fill="#fbbf24" fontSize="8">
                      {selectedPlayerRider.criticalPower}W
                    </text>
                    <text x={maxPtX - 4} y={maxPtY - 6} fill="#34d399" fontSize="8" textAnchor="end">
                      {proSprintWatts}W
                    </text>
                  </svg>
                </div>

                {/* Interactive Test Slider */}
                <div className="mb-2 bg-amber-50 p-2 border border-amber-900/30">
                  <div className="flex items-center justify-between text-xs mb-1">
                    <label htmlFor="curve-preview-slider" className="font-bold text-stone-800">
                      {bleState.trainerStatus === 'connected'
                        ? 'Live BLE Trainer Input:'
                        : 'Test Effort / Virtual Pedals:'}
                    </label>
                    <span className="font-bold text-sky-900 tabular-nums">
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
                    className="w-full accent-sky-700 cursor-pointer"
                  />
                </div>

                {/* 7-Anchor Zone Conversion Table */}
                <div className="border border-amber-900/40 overflow-hidden text-xs tabular-nums">
                  <div className="grid grid-cols-12 bg-amber-900 text-amber-50 font-pixel text-[10px] px-2 py-1">
                    <span className="col-span-5">TRAINING ZONE</span>
                    <span className="col-span-3 text-right">YOUR WATTS</span>
                    <span className="col-span-4 text-right">PRO IN-GAME</span>
                  </div>
                  <div className="divide-y divide-amber-200">
                    {anchors.map((row) => {
                      const isKeyAnchor = row.id === 'cp' || row.id === 'sprint';
                      return (
                        <div
                          key={row.id}
                          className={`grid grid-cols-12 px-2 py-0.5 items-center ${
                            isKeyAnchor ? 'bg-amber-100 font-bold' : 'bg-white'
                          }`}
                        >
                          <span className="col-span-5 truncate text-stone-800">
                            {row.label}{' '}
                            <span className="text-[10px] text-stone-500">({row.zoneHint})</span>
                          </span>
                          <span className="col-span-3 text-right text-sky-900 font-semibold">
                            {row.realWatts}W
                          </span>
                          <span className="col-span-4 text-right text-emerald-800 font-bold">
                            {row.proWatts}W{' '}
                            <span className="text-[10px] text-stone-500">({row.scaleFactor}x)</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* FTMS SIM Mode + Human Legs Callout */}
              <div className="mt-2.5 p-2 bg-stone-900 text-amber-50 border border-amber-950 text-[11px] leading-snug space-y-1">
                <div className="font-pixel text-[10.5px] text-amber-300">
                  ⚡ INDOOR BIKE SIMULATION (FTMS 0x11 SIM MODE)
                </div>
                <div className="text-stone-200">
                  <b>Grade:</b> Real road slope % (climbs &amp; descents) ·{' '}
                  <b>Wind Resistance (Cw):</b> Still air baseline dynamically reduced up to -45% when drafting ·{' '}
                  <b>Rolling Resistance (Crr):</b> Tarmac 0.0045 · Sterrato 0.0070 · Cobbles 0.0095.
                </div>
                <div className="text-emerald-300">
                  <b>No Player W&apos; or Glycogen Bars:</b> Stamina &amp; fueling are 100% up to you on the bike while AI pros track their normal W&apos; and glycogen!
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
