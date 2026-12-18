/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import { Search } from 'lucide-react';
import { BluetoothTelemetryState, TourDivision, UserPowerProfile } from '../game/types.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  getCountryFlag,
  getCountryRiderCount,
  getDefaultPlayerRiderId,
  getProRiderSprintPower,
  getRosterForDivision,
  getTeamPalette,
  resolveRiderCda,
  resolveRiderWPrimeJoules,
  searchProRiders,
} from '../game/roster.ts';
import { getNationalTeamDisplayName } from '../game/nationalTeams.ts';
import { getRiderLastName } from '../game/riderNames.ts';
import { getRiderHeightCm } from '../game/riderPhysique.ts';
import { soundManager } from '../game/audio.ts';

interface RiderSelectModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedRiderId: string;
  onConfirmRider: (riderId: string) => void;
  tourDivision?: TourDivision;
  isWizard?: boolean;
  wizardStepLabel?: string;
  wizardSubtitle?: string;
  backLabel?: string;
  confirmLabel?: string;
  requireMinCountryRiders?: number;
  onBackToHome?: () => void;
  userPowerProfile?: UserPowerProfile;
  bleState?: BluetoothTelemetryState;
  onOpenTrainerSetup?: () => void;
  onOpenRiderDatabase?: () => void;
  isCustomRosterActive?: boolean;
  rosterVersion?: number;
}

export const RiderSelectModal: React.FC<RiderSelectModalProps> = ({
  isOpen,
  onClose,
  selectedRiderId,
  onConfirmRider,
  tourDivision = 'mens',
  isWizard = false,
  wizardStepLabel,
  wizardSubtitle: _wizardSubtitle,
  backLabel,
  confirmLabel,
  requireMinCountryRiders,
  onBackToHome,
  userPowerProfile,
  bleState,
  onOpenTrainerSetup,
  onOpenRiderDatabase,
  isCustomRosterActive = false,
  rosterVersion = 0,
}) => {
  const divisionRoster = useMemo(() => {
    void rosterVersion;
    return getRosterForDivision(tourDivision);
  }, [tourDivision, rosterVersion]);
  const defaultDivisionRiderId = useMemo(() => {
    void rosterVersion;
    return getDefaultPlayerRiderId(tourDivision);
  }, [tourDivision, rosterVersion]);

  const [activeTab, setActiveTab] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'rating' | 'cp' | 'wkg' | 'sprint' | 'name'>('rating');
  const [showFormula, setShowFormula] = useState<boolean>(false);
  const [currentSelectedId, setCurrentSelectedId] = useState<string>(
    selectedRiderId || defaultDivisionRiderId
  );

  useEffect(() => {
    if (selectedRiderId && divisionRoster.some((r) => r.id === selectedRiderId)) {
      setCurrentSelectedId(selectedRiderId);
    } else {
      setCurrentSelectedId(defaultDivisionRiderId);
    }
  }, [selectedRiderId, tourDivision, divisionRoster, defaultDivisionRiderId]);

  // Filtered and sorted riders list
  const filteredRiders = useMemo(() => {
    void rosterVersion;
    return searchProRiders(searchQuery, activeTab, sortBy, tourDivision);
  }, [searchQuery, activeTab, sortBy, tourDivision, rosterVersion]);

  // Sliced for snappy DOM rendering performance
  const displayedRiders = useMemo(() => {
    return filteredRiders.slice(0, 60);
  }, [filteredRiders]);

  // Currently inspected rider
  const inspectedRider = useMemo(() => {
    return (
      divisionRoster.find((r) => r.id === currentSelectedId) ||
      divisionRoster.find((r) => r.id === defaultDivisionRiderId) ||
      divisionRoster[0]
    );
  }, [currentSelectedId, divisionRoster, defaultDivisionRiderId]);

  // Calculated tactical profile for inspected rider
  const inspectedBonuses = useMemo(() => {
    return calculatePhenotypeBonuses(inspectedRider.phenotype);
  }, [inspectedRider]);

  const inspectedRating = useMemo(() => {
    return calculateRiderRating(inspectedRider, tourDivision);
  }, [inspectedRider, tourDivision]);

  const inspectedPalette = useMemo(() => {
    void rosterVersion;
    return getTeamPalette(inspectedRider.team, tourDivision);
  }, [inspectedRider, tourDivision, rosterVersion]);

  const inspectedWPrimeJoules = resolveRiderWPrimeJoules(inspectedRider);
  const inspectedCda = resolveRiderCda(inspectedRider);
  const inspectedSprintWatts = getProRiderSprintPower(inspectedRider);
  const inspectedSprintRatio = (
    inspectedSprintWatts / Math.max(1, inspectedRider.criticalPower)
  ).toFixed(2);
  const inspectedWattsPerKg = (
    inspectedRider.criticalPower / inspectedRider.weightKg
  ).toFixed(2);
  const hasCustomGlycogen = Math.abs(inspectedBonuses.glycogenMultiplier - 1) > 0.001;

  const inspectedCountryCode = (inspectedRider.nationality || '').toUpperCase().trim();
  const inspectedCountryCount = getCountryRiderCount(inspectedCountryCode, tourDivision);
  const isCountryInsufficient =
    typeof requireMinCountryRiders === 'number' &&
    inspectedCountryCount < requireMinCountryRiders;

  const handlePickRandom = () => {
    soundManager.playClick();
    const eligible =
      typeof requireMinCountryRiders === 'number'
        ? divisionRoster.filter(
            (r) =>
              getCountryRiderCount((r.nationality || '').toUpperCase().trim(), tourDivision) >=
              requireMinCountryRiders
          )
        : divisionRoster;
    const pool = eligible.length > 0 ? eligible : divisionRoster;
    const randomIndex = Math.floor(Math.random() * pool.length);
    const randomRider = pool[randomIndex];
    setCurrentSelectedId(randomRider.id);
  };

  if (!isOpen) return null;

  const isBleConnected = bleState?.trainerStatus === 'connected';
  const riderLastName = getRiderLastName(inspectedRider.name);

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3 select-none">
      <div className="pixel-box-navy w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-3.5 flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Compact Single-Row Header Bar */}
          <div className="flex items-center justify-between gap-2 border-b-2 border-[#2C3B59] pb-2 mb-2.5 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-pixel text-[14px] md:text-[15px] text-[#FFD700] truncate">
                {wizardStepLabel ||
                  (isWizard
                    ? 'SELECT YOUR RIDER'
                    : tourDivision === 'womens'
                    ? "WOMEN'S WORLDTOUR ROSTER"
                    : 'WORLDTOUR ROSTER')}
              </span>
              <span className="bg-[#121824] border border-[#00E5FF]/45 text-[11px] font-mono px-2 py-0.5 font-bold text-[#00E5FF] whitespace-nowrap tabular-nums shrink-0">
                {divisionRoster.length}
                {isCustomRosterActive ? ' CSV' : ''}
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onOpenRiderDatabase && (
                <button
                  type="button"
                  data-testid="rider-modal-open-db-btn"
                  title="Import / Export Rider CSV Database, Customize Team Colors & Phenotype Guide"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRiderDatabase();
                  }}
                  className={`border px-2 py-1 font-mono text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                    isCustomRosterActive
                      ? 'border-amber-400/70 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                      : 'border-[#2C3B59] bg-[#121824] text-slate-300 hover:text-white hover:border-slate-400'
                  }`}
                >
                  DB{isCustomRosterActive ? ' ★' : ''}
                </button>
              )}
              {onOpenTrainerSetup && (
                <button
                  type="button"
                  data-testid="rider-modal-ble-btn"
                  title={
                    isBleConnected
                      ? `Bluetooth Connected: ${bleState?.trainerName || 'Smart Trainer'}`
                      : 'Pair Bluetooth Smart Trainer'
                  }
                  onClick={() => {
                    soundManager.playClick();
                    onOpenTrainerSetup();
                  }}
                  className={`border px-2 py-1 font-mono text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                    isBleConnected
                      ? 'border-emerald-500/60 bg-emerald-950/50 text-emerald-300 hover:border-emerald-400'
                      : 'border-[#2C3B59] bg-[#121824] text-slate-300 hover:border-[#00E5FF]/60 hover:text-white'
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isBleConnected
                        ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]'
                        : 'bg-slate-500'
                    }`}
                  />
                  <span>BT</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  if (isWizard && onBackToHome) {
                    onBackToHome();
                  } else {
                    onClose();
                  }
                }}
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] font-pixel text-[11px] px-2.5 py-1 text-slate-100 border-[#3A4D73] cursor-pointer whitespace-nowrap"
              >
                {backLabel || (isWizard ? '← BACK' : '× CLOSE')}
              </button>
            </div>
          </div>

          {/* National Championships minimum-country-size warning */}
          {isCountryInsufficient && (
            <div className="mb-2.5 p-2 bg-[#E52521]/20 border-2 border-[#E52521] font-mono text-xs text-rose-200 leading-snug shrink-0">
              {getNationalTeamDisplayName(inspectedCountryCode)} only has {inspectedCountryCount} rider in the{' '}
              {tourDivision === 'womens' ? "Women's" : "Men's"} database. Pick a rider from a nation with at least {requireMinCountryRiders} pros for National Championships.
            </div>
          )}

          {/* Split Container: Left is Rider Inspector + Sticky Footer; Right is Search & Roster Table */}
          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-3 min-h-0 overflow-hidden">
            {/* LEFT COLUMN: Rider Inspector (5 cols) */}
            <div className="md:col-span-5 flex flex-col bg-[#121824] text-slate-100 border-2 border-[#2C3B59] min-h-0 overflow-hidden">
              {/* Scrollable Inspector Body */}
              <div className="flex-1 min-h-0 overflow-y-auto cp-scrollbar p-2.5 flex flex-col gap-2">
                {/* 1. Rider Header */}
                <div className="flex items-start gap-2.5 border-b border-[#2C3B59] pb-2">
                  {/* Kit Swatch */}
                  <div className="relative flex-shrink-0 w-11 h-13 bg-[#1A2234] border-2 border-[#3A4D73] flex flex-col items-center justify-center p-1 shadow-inner">
                    <div
                      className="w-7 h-6 border border-black shadow-xs flex items-center justify-center"
                      style={{ backgroundColor: inspectedPalette.jersey }}
                    >
                      <div
                        className="w-2.5 h-2.5 rounded-none"
                        style={{ backgroundColor: inspectedPalette.accent }}
                      />
                    </div>
                    <div
                      className="w-5 h-2 mt-0.5 border border-black"
                      style={{ backgroundColor: inspectedPalette.helmet }}
                      title="Helmet"
                    />
                  </div>

                  {/* Rider Identity */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-base leading-none">{getCountryFlag(inspectedRider.nationality)}</span>
                      <span className="font-pixel text-[13px] text-[#FFD700] truncate">
                        {inspectedRider.name}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-slate-200 truncate mt-0.5">
                      {inspectedRider.team}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Age {inspectedRider.age} · Born {inspectedRider.dob}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                      <span className="inline-block bg-[#243049] text-[#00E5FF] border border-[#00E5FF]/50 text-[10.5px] font-pixel px-1.5 py-0.5">
                        {inspectedRider.phenotype}
                      </span>
                      <span className="inline-block bg-[#FFD700] text-[#121824] border border-[#070B14] text-[10.5px] font-pixel px-1.5 py-0.5 font-bold shadow-xs tabular-nums">
                        ★ {inspectedRating.ratingDisplay}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setShowFormula((prev) => !prev);
                        }}
                        aria-expanded={showFormula}
                        title="Toggle 5-Min Compound Score Rating breakdown"
                        className={`px-1.5 py-0.5 border text-[10px] font-mono cursor-pointer transition-colors whitespace-nowrap ${
                          showFormula
                            ? 'bg-[#243049] text-[#FFD700] border-[#FFD700]/60'
                            : 'bg-[#1A2234] text-slate-400 hover:text-slate-200 border-[#2C3B59]'
                        }`}
                      >
                        ? Formula {showFormula ? '▴' : '▾'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. Collapsible Formula Drawer */}
                {showFormula && (
                  <div className="bg-[#1A2234] p-2 border border-[#2C3B59] font-mono text-[10.5px]">
                    <div className="font-pixel text-[10px] text-[#FFD700] mb-1 flex justify-between items-center">
                      <span>5-MIN COMPOUND SCORE RATING</span>
                      <span className="text-slate-400 font-mono tabular-nums">
                        {inspectedRating.ratingDisplay} / 100
                      </span>
                    </div>
                    <div className="text-slate-300 space-y-0.5 leading-tight tabular-nums">
                      <div>
                        • 5-Min Power: {inspectedRider.criticalPower}W + ({inspectedWPrimeJoules}J / 300) ={' '}
                        <b className="text-[#FFD700]">{inspectedRating.fiveMinutePower}W</b>
                      </div>
                      <div>
                        • Compound Score: {inspectedRating.fiveMinutePower}² / {inspectedRider.weightKg}kg ={' '}
                        <b className="text-[#FFD700]">{inspectedRating.compoundScore}</b>
                      </div>
                      <div>
                        • Rating: ({inspectedRating.compoundScore} / {inspectedRating.compoundDivisor}){' '}
                        <b className={inspectedRating.aeroBonus >= 0 ? 'text-[#00E5FF]' : 'text-rose-300'}>
                          {inspectedRating.aeroBonus >= 0
                            ? `+${inspectedRating.aeroBonus.toFixed(1)}`
                            : inspectedRating.aeroBonus.toFixed(1)}{' '}
                          Aero
                        </b>{' '}
                        ({inspectedCda.toFixed(3)} CdA) ={' '}
                        <b className="text-[#FFD700] font-bold">{inspectedRating.ratingDisplay}</b>
                      </div>
                    </div>
                  </div>
                )}

                {/* 3. 2x2 Core Specs Grid */}
                <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums">
                  <div className="bg-[#1A2234] px-2.5 py-1.5 border border-[#2C3B59]">
                    <div className="text-[9.5px] font-pixel text-[#FFD700] tracking-tight">
                      CRITICAL POWER
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
                      <span className="text-[15px] font-black text-white leading-none">
                        {inspectedRider.criticalPower}W
                      </span>
                      <span className="text-slate-500 text-[11px]">·</span>
                      <span className="text-[11.5px] font-semibold text-[#00E5FF]">
                        {inspectedWattsPerKg} W/kg
                      </span>
                    </div>
                  </div>

                  <div className="bg-[#1A2234] px-2.5 py-1.5 border border-[#2C3B59]">
                    <div className="text-[9.5px] font-pixel text-[#FF8C00] tracking-tight">
                      SPRINT PEAK
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
                      <span className="text-[15px] font-black text-white leading-none">
                        {inspectedSprintWatts}W
                      </span>
                      <span className="text-slate-500 text-[11px]">·</span>
                      <span className="text-[11.5px] font-semibold text-emerald-400">
                        {inspectedSprintRatio}× CP
                      </span>
                    </div>
                  </div>

                  <div className="bg-[#1A2234] px-2.5 py-1.5 border border-[#2C3B59]">
                    <div className="text-[9.5px] font-pixel text-[#00E5FF] tracking-tight">
                      W&apos; TANK
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap">
                      <span className="text-[15px] font-black text-white leading-none">
                        {(inspectedWPrimeJoules / 1000).toFixed(1)} kJ
                      </span>
                      {hasCustomGlycogen && (
                        <>
                          <span className="text-slate-500 text-[11px]">·</span>
                          <span className="text-[11px] font-semibold text-amber-300">
                            {inspectedBonuses.glycogenMultiplier.toFixed(2)}× Glycogen
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="bg-[#1A2234] px-2.5 py-1.5 border border-[#2C3B59]">
                    <div className="text-[9.5px] font-pixel text-slate-300 tracking-tight">
                      SIZE &amp; AERO
                    </div>
                    <div className="mt-0.5 flex items-baseline gap-1 whitespace-nowrap text-[12px]">
                      <span className="font-bold text-white">{inspectedRider.weightKg} kg</span>
                      <span className="text-slate-500">·</span>
                      <span className="font-bold text-slate-200">{getRiderHeightCm(inspectedRider)} cm</span>
                      <span className="text-slate-500">·</span>
                      <span className="font-semibold text-[#00E5FF]">{inspectedCda.toFixed(3)} CdA</span>
                    </div>
                  </div>
                </div>

                {/* 4. BECOME <RIDER> Power Scaling Card */}
                {userPowerProfile && (
                  <div
                    data-testid="rider-modal-scaling-box"
                    className={`p-2 border font-mono text-[11px] ${
                      userPowerProfile.enabled
                        ? 'bg-[#0F2430] border-[#00E5FF]/60 text-slate-100'
                        : 'bg-[#1A2234] border-[#FFD700]/45 text-slate-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5 mb-1.5">
                      <span className="font-pixel text-[10px] text-[#FFD700] truncate">
                        BECOME {riderLastName.toUpperCase()} · POWER SCALING
                      </span>
                      {onOpenTrainerSetup && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onOpenTrainerSetup();
                          }}
                          className="px-1.5 py-0.5 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] font-pixel text-[9.5px] font-bold border border-[#070B14] cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {userPowerProfile.enabled ? 'EDIT CP' : 'SETUP BLE'}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 tabular-nums text-[11px]">
                      <div className="bg-[#0B0F1A] px-2 py-1 border border-[#2C3B59]">
                        <div className="text-[9.5px] text-slate-400">YOUR CP → PRO CP</div>
                        <div className="font-bold text-[#00E5FF]">
                          {userPowerProfile.userCpWatts}W →{' '}
                          <span className="text-[#FFD700]">{inspectedRider.criticalPower}W</span>
                        </div>
                      </div>
                      <div className="bg-[#0B0F1A] px-2 py-1 border border-[#2C3B59]">
                        <div className="text-[9.5px] text-slate-400">YOUR MAX → PRO MAX</div>
                        <div className="font-bold text-[#00E5FF]">
                          {userPowerProfile.userMaxSprintWatts}W →{' '}
                          <span className="text-[#FF8C00]">{inspectedSprintWatts}W</span>
                        </div>
                      </div>
                    </div>
                    <div className="text-[10px] text-slate-300 mt-1 truncate">
                      {userPowerProfile.enabled
                        ? "Trainer Mode ON · Your real legs govern W' while AI pros use normal W'."
                        : 'Enable Smart Trainer Mode to scale your real watts onto this pro curve.'}
                    </div>
                  </div>
                )}

                {/* 5. TACTICAL PROFILE */}
                <div className="bg-[#1A2234]/80 p-2 border border-[#2C3B59] font-mono text-[11px]">
                  <div className="text-[10px] font-pixel text-slate-400 mb-1">
                    TACTICAL PROFILE
                  </div>
                  {inspectedBonuses.tendencies.length > 0 ? (
                    <ul className="list-disc list-inside space-y-0.5 text-slate-200 leading-snug">
                      {inspectedBonuses.tendencies.map((t, idx) => (
                        <li key={idx}>{t}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-slate-400 italic">
                      Balanced tactical decisions across climbs and flats.
                    </p>
                  )}
                </div>
              </div>

              {/* Sticky Footer inside Left Inspector Panel */}
              <div className="shrink-0 border-t-2 border-[#2C3B59] bg-[#0B0F1A] p-2.5 flex items-center gap-2">
                <button
                  type="button"
                  data-testid="rider-random-btn"
                  onClick={handlePickRandom}
                  className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] font-pixel text-[11px] px-3 py-2 whitespace-nowrap cursor-pointer"
                >
                  RANDOM
                </button>
                <button
                  type="button"
                  data-testid="rider-select-confirm-btn"
                  disabled={isCountryInsufficient}
                  onClick={() => {
                    soundManager.playAttackChime();
                    onConfirmRider(inspectedRider.id);
                    if (!isWizard) {
                      onClose();
                    }
                  }}
                  className="pixel-btn flex-1 py-2 px-3 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-45 disabled:cursor-not-allowed text-[#121824] font-pixel font-bold text-[12px] tracking-wide cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap min-w-0"
                >
                  <span className="truncate">
                    {confirmLabel
                      ? `${confirmLabel} (${riderLastName})`
                      : `Select ${riderLastName}`}
                  </span>
                  {isWizard && <span className="text-[#121824] font-black shrink-0">→</span>}
                </button>
              </div>
            </div>

            {/* RIGHT COLUMN: Search Filter + Full Roster Table (7 cols) */}
            <div className="md:col-span-7 flex flex-col gap-2 min-h-0 overflow-hidden">
              {/* Search Input & Category Filters */}
              <div className="flex flex-col gap-1.5 bg-[#121824] p-2 border-2 border-[#2C3B59] shrink-0">
                <div className="flex items-center gap-1.5 bg-[#0B0F1A] border-2 border-[#2C3B59] px-2.5 py-1 focus-within:border-[#00E5FF]">
                  <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by rider name, team, country, or phenotype..."
                    className="flex-1 bg-transparent text-[12.5px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-hidden min-w-0"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="text-xs text-slate-300 hover:text-[#FFD700] px-1 font-mono cursor-pointer shrink-0"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Phenotype Filter Pills - Single Row */}
                <div className="flex flex-nowrap items-center gap-1 font-mono text-[10.5px] overflow-x-auto cp-scrollbar">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'all-rounder', label: 'All-Rounder' },
                    { id: 'climber', label: 'Climber' },
                    { id: 'puncheur', label: 'Puncheur' },
                    { id: 'sprinter', label: 'Sprinter' },
                    { id: 'rouleur', label: 'Rouleur' },
                    { id: 'domestique', label: 'Domestique' },
                  ].map((cat) => {
                    const isActive = activeTab === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setActiveTab(cat.id);
                        }}
                        className={`px-1.5 py-0.5 border cursor-pointer font-bold transition-all whitespace-nowrap shrink-0 ${
                          isActive
                            ? 'bg-[#FFD700] text-[#121824] border-[#070B14] shadow-xs'
                            : 'bg-[#1A2234] hover:bg-[#243049] text-slate-300 hover:text-white border-[#2C3B59]'
                        }`}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>

                {/* Sort Controls */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#2C3B59] font-mono text-[10.5px]">
                  <span className="font-pixel text-[10px] text-[#00E5FF]">SORT:</span>
                  {[
                    { id: 'rating', label: '★ Rating' },
                    { id: 'cp', label: 'CP' },
                    { id: 'wkg', label: 'W/kg' },
                    { id: 'sprint', label: 'Sprint' },
                    { id: 'name', label: 'Name' },
                  ].map((s) => {
                    const isActive = sortBy === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setSortBy(s.id as 'rating' | 'cp' | 'wkg' | 'sprint' | 'name');
                        }}
                        className={`px-2 py-0.5 border cursor-pointer font-bold transition-all whitespace-nowrap ${
                          isActive
                            ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] shadow-xs'
                            : 'bg-[#1A2234] hover:bg-[#243049] text-slate-300 hover:text-white border-[#2C3B59]'
                        }`}
                      >
                        {s.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Scrollable Roster Table */}
              <div className="flex-1 min-h-0 overflow-auto cp-scrollbar border-2 border-[#2C3B59] bg-[#121824] font-mono text-[12.5px]">
                <div className="min-w-[490px]">
                  <div className="sticky top-0 bg-[#0B0F1A] text-[#FFD700] font-pixel text-[10.5px] grid grid-cols-[minmax(0,1fr)_68px_92px_74px_66px] items-center gap-1.5 px-2 py-1.5 border-b-2 border-[#2C3B59] z-10">
                    <span>RIDER &amp; TEAM</span>
                    <span className="text-center">RATING</span>
                    <span>PHENOTYPE</span>
                    <span className="text-right">CP · W/KG</span>
                    <span className="text-right">SPRINT</span>
                  </div>

                  <div className="divide-y divide-[#1E293E]">
                    {displayedRiders.length === 0 ? (
                      <div className="p-8 text-center text-slate-400 font-mono text-[13px]">
                        No professional riders match your search. Try adjusting the query or category filter.
                      </div>
                    ) : (
                      displayedRiders.map((rider, idx) => {
                        const isSelected = rider.id === currentSelectedId;
                        const palette = getTeamPalette(rider.team, tourDivision);
                        const sprint = getProRiderSprintPower(rider);
                        const sprintRatio = (sprint / Math.max(1, rider.criticalPower)).toFixed(2);
                        const wkg = (rider.criticalPower / rider.weightKg).toFixed(1);
                        const rRating = rider.rating ?? calculateRiderRating(rider, tourDivision).rating;

                        return (
                          <div
                            key={rider.id}
                            onClick={() => {
                              soundManager.playClick();
                              setCurrentSelectedId(rider.id);
                            }}
                            className={`grid grid-cols-[minmax(0,1fr)_68px_92px_74px_66px] items-center gap-1.5 px-2 py-1.5 cursor-pointer transition-colors ${
                              isSelected
                                ? 'bg-[#243049] font-bold border-l-4 border-[#FFD700] pl-1.5'
                                : idx % 2 === 0
                                ? 'bg-[#121824] hover:bg-[#1E2940]'
                                : 'bg-[#161E2E] hover:bg-[#1E2940]'
                            }`}
                          >
                            {/* Name & Team */}
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[13px] shrink-0 leading-none">
                                {getCountryFlag(rider.nationality)}
                              </span>
                              <span
                                className="w-2.5 h-2.5 border border-black shrink-0"
                                style={{ backgroundColor: palette?.jersey || '#2563eb' }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className={`text-xs truncate font-bold ${isSelected ? 'text-[#FFD700]' : 'text-white'}`}>
                                  {rider.name}
                                </div>
                                <div className="text-[10px] text-slate-400 truncate">
                                  {rider.team}
                                </div>
                              </div>
                            </div>

                            {/* Rating */}
                            <div className="flex items-center justify-center">
                              <span
                                className={`text-[10.5px] px-1.5 py-0.2 font-pixel border shadow-xs tabular-nums whitespace-nowrap ${
                                  rRating >= 80
                                    ? 'bg-[#FFD700] text-[#121824] border-[#070B14] font-bold'
                                    : rRating >= 60
                                    ? 'bg-[#00E5FF] text-[#121824] border-[#070B14] font-bold'
                                    : rRating >= 40
                                    ? 'bg-[#243049] text-slate-100 border-[#3A4D73] font-bold'
                                    : 'bg-[#1A2234] text-slate-400 border-[#2C3B59]'
                                }`}
                              >
                                ★ {rRating.toFixed(1)}
                              </span>
                            </div>

                            {/* Phenotype */}
                            <div>
                              <span className="text-[10px] bg-[#1A2234] border border-[#2C3B59] px-1.5 py-0.5 text-slate-200 font-semibold whitespace-nowrap inline-block">
                                {rider.phenotype}
                              </span>
                            </div>

                            {/* CP / W/kg */}
                            <div className="text-right font-bold tabular-nums">
                              <div className={`text-[11px] ${sortBy === 'wkg' ? 'text-slate-300 font-semibold' : 'text-[#00E5FF]'}`}>
                                {rider.criticalPower}W
                              </div>
                              <div className={`text-[10px] ${sortBy === 'wkg' ? 'text-[#00E5FF] font-bold' : 'text-slate-400 font-normal'}`}>
                                {wkg} w/kg
                              </div>
                            </div>

                            {/* Sprint */}
                            <div className="text-right tabular-nums">
                              <div className="text-[11px] font-bold text-emerald-400">{sprint}W</div>
                              <div className="text-[10px] text-slate-400 font-normal">
                                {sprintRatio}× CP
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>

              {/* Crisp Footer Summary Count */}
              <div className="text-[11px] font-mono text-slate-400 flex justify-between items-center px-0.5 shrink-0 tabular-nums">
                <span>
                  Showing {displayedRiders.length} / {filteredRiders.length}
                  {filteredRiders.length !== divisionRoster.length ? ` (${divisionRoster.length} total)` : ''}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
