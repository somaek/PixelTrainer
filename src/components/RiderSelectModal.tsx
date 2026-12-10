/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import { BluetoothTelemetryState, TourDivision, UserPowerProfile } from '../game/types.ts';
import {
  calculatePhenotypeBonuses,
  calculateRiderRating,
  getCountryFlag,
  getCountryRiderCount,
  getDefaultPlayerRiderId,
  getRosterForDivision,
  getTeamPalette,
  searchProRiders,
} from '../game/roster.ts';
import { getNationalTeamDisplayName } from '../game/nationalTeams.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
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
  wizardSubtitle,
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
  const [sortBy, setSortBy] = useState<'rating' | 'cp' | 'sprint' | 'name'>('rating');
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

  // Calculated phenotype stats for inspected rider
  const inspectedBonuses = useMemo(() => {
    return calculatePhenotypeBonuses(inspectedRider.phenotype);
  }, [inspectedRider]);

  const inspectedRating = useMemo(() => {
    return calculateRiderRating(inspectedRider);
  }, [inspectedRider]);

  const inspectedPalette = useMemo(() => {
    void rosterVersion;
    return getTeamPalette(inspectedRider.team, tourDivision);
  }, [inspectedRider, tourDivision, rosterVersion]);

  const inspectedSprintWatts = Math.round(
    inspectedRider.criticalPower * inspectedBonuses.maxSprintMultiplier
  );
  const inspectedWattsPerKg = (
    inspectedRider.criticalPower / inspectedRider.weightKg
  ).toFixed(2);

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

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3 select-none">
      <div className="pixel-box-navy w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden text-slate-100 shadow-2xl">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-4 flex flex-col flex-1 min-h-0 overflow-hidden">
          {/* Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#2C3B59] pb-2.5 mb-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-pixel text-[14px] md:text-[16px] text-[#FFD700] flex items-center gap-1.5">
                  <span>🚴</span>
                  <span>
                    {wizardStepLabel ||
                      (isWizard
                        ? 'SELECT YOUR RIDER'
                        : tourDivision === 'womens'
                        ? "WOMEN'S WORLDTOUR ROSTER & PHENOTYPE LAB"
                        : "MEN'S WORLDTOUR PRO ROSTER & PHENOTYPE LAB")}
                  </span>
                </span>
                <span className="bg-[#121824] border border-[#00E5FF]/50 text-xs font-mono px-2 py-0.5 font-bold text-[#00E5FF] whitespace-nowrap">
                  {divisionRoster.length} {tourDivision === 'womens' ? "Women's Pro" : 'WorldTour'} Riders
                  {isCustomRosterActive ? ' (Custom CSV)' : ''}
                </span>
              </div>
              <p className="text-[13px] font-mono text-slate-300 mt-0.5">
                {wizardSubtitle ||
                  (isWizard
                    ? `Pick your ${tourDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour"} pro cyclist. Smart Trainer pairing follows at the start line.`
                    : `Browse ${divisionRoster.length} ${tourDivision === 'womens' ? "Women's" : "Men's"} WorldTour riders, compare 5-minute compound ratings, and inspect phenotype modifiers.`)}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {onOpenRiderDatabase && (
                <button
                  type="button"
                  data-testid="rider-modal-open-db-btn"
                  title="Import / Export Rider CSV Database, Customize Team Colors & Phenotype Guide"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRiderDatabase();
                  }}
                  className={`border px-2 py-1 font-mono text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
                    isCustomRosterActive
                      ? 'border-amber-400/70 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                      : 'border-[#2C3B59] bg-[#121824] text-slate-400 hover:text-slate-200 hover:border-slate-500'
                  }`}
                >
                  🗄️ DB{isCustomRosterActive ? ' ★' : ''}
                </button>
              )}
              {onOpenTrainerSetup && (
                <button
                  type="button"
                  data-testid="rider-modal-ble-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenTrainerSetup();
                  }}
                  className={`pixel-btn text-xs font-pixel px-2.5 py-1 cursor-pointer whitespace-nowrap ${
                    bleState?.trainerStatus === 'connected'
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400'
                      : 'bg-[#00E5FF] hover:bg-[#33ECFF] text-[#121824] font-bold'
                  }`}
                >
                  {bleState?.trainerStatus === 'connected'
                    ? `📡 BLE: ${bleState.trainerName || 'Trainer Connected'}`
                    : '📡 PAIR BLUETOOTH'}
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
                className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] font-pixel text-[13px] px-2.5 py-1 text-slate-100 border-[#3A4D73] cursor-pointer whitespace-nowrap"
              >
                {backLabel || (isWizard ? '← BACK' : '✕ CLOSE')}
              </button>
            </div>
          </div>

          {/* National Championships minimum-country-size warning */}
          {isCountryInsufficient && (
            <div className="mb-2.5 p-2.5 bg-[#E52521]/20 border-2 border-[#E52521] font-mono text-xs text-rose-200 leading-snug">
              ⚠ {getNationalTeamDisplayName(inspectedCountryCode)} only has {inspectedCountryCount} rider in the{' '}
              {tourDivision === 'womens' ? "Women's" : "Men's"} database. Pick a rider from a nation with at least {requireMinCountryRiders} pros for National Championships.
            </div>
          )}

          {/* Compact Action Bar: Random Pro Rider + Primary Select CTA */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              data-testid="rider-random-btn"
              onClick={handlePickRandom}
              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] font-pixel text-[11px] px-3 py-2 whitespace-nowrap cursor-pointer"
            >
              🎲 RANDOM PRO RIDER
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
              className="pixel-btn py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] disabled:opacity-45 disabled:cursor-not-allowed text-[#121824] font-pixel font-bold text-[12px] tracking-wide cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <span>
                {confirmLabel
                  ? `${confirmLabel} (${getRiderLastName(inspectedRider.name)})`
                  : `Select ${getRiderLastName(inspectedRider.name)}`}
              </span>
              {isWizard && <span className="text-[#121824] font-black">→</span>}
            </button>
          </div>

          {/* Split Container: Left is Selected Rider Spotlight; Right is Search & Roster Grid */}
          <div className="flex-1 grid grid-cols-1 md:grid-cols-12 gap-3 min-h-0 overflow-hidden">
            {/* LEFT COLUMN: Rider Detail & Phenotype Bonus Breakdown (5 cols) */}
            <div className="md:col-span-5 flex flex-col gap-2 bg-[#121824] text-slate-100 p-3 border-2 border-[#2C3B59] overflow-y-auto">
              {/* Rider Header Card */}
              <div className="flex items-start gap-2.5 border-b border-[#2C3B59] pb-2">
                {/* Jersey Swatch */}
                <div className="relative flex-shrink-0 w-12 h-14 bg-[#1A2234] border-2 border-[#3A4D73] flex flex-col items-center justify-center p-1 shadow-inner">
                  <div
                    className="w-8 h-7 border border-black shadow-xs flex items-center justify-center"
                    style={{ backgroundColor: inspectedPalette.jersey }}
                  >
                    <div
                      className="w-3 h-3 rounded-none"
                      style={{ backgroundColor: inspectedPalette.accent }}
                    />
                  </div>
                  <div
                    className="w-5 h-2.5 mt-0.5 border border-black"
                    style={{ backgroundColor: inspectedPalette.helmet }}
                    title="Helmet"
                  />
                </div>

                {/* Rider Identity */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-base">{getCountryFlag(inspectedRider.nationality)}</span>
                    <span className="font-pixel text-[13px] text-[#FFD700] truncate">
                      {inspectedRider.name}
                    </span>
                  </div>
                  <div className="text-xs font-mono text-slate-300 truncate">
                    {inspectedRider.team}
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">
                    Age {inspectedRider.age} · Born {inspectedRider.dob}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                    <span className="inline-block bg-[#243049] text-[#00E5FF] border border-[#00E5FF]/50 text-[11px] font-pixel px-1.5 py-0.5">
                      🏷️ {inspectedRider.phenotype}
                    </span>
                    <span className="inline-block bg-[#FFD700] text-[#121824] border border-[#070B14] text-[11px] font-pixel px-1.5 py-0.5 font-bold shadow-xs tabular-nums">
                      ⭐ RATING {inspectedRating.ratingDisplay}
                    </span>
                  </div>
                </div>
              </div>

              {/* Compound Score Physiological Rating Card */}
              <div className="bg-[#1A2234] p-2 border border-[#2C3B59] font-mono text-[11px]">
                <div className="font-pixel text-[10.5px] text-[#FFD700] mb-1 flex justify-between items-center">
                  <span>📊 5-MIN COMPOUND SCORE RATING:</span>
                  <span className="bg-[#FFD700] text-[#121824] px-1 py-0.2 font-pixel text-[10px] font-bold tabular-nums">
                    ★ {inspectedRating.ratingDisplay} / 100
                  </span>
                </div>
                <div className="text-slate-300 space-y-0.5 text-[10.5px] leading-tight tabular-nums">
                  <div>• 5-Min Power: {inspectedRider.criticalPower}W + ({inspectedBonuses.wPrimeMax}J / 300) = <b className="text-[#FFD700]">{inspectedRating.fiveMinutePower}W</b></div>
                  <div>• Compound Score: {inspectedRating.fiveMinutePower}² / {inspectedRider.weightKg}kg = <b className="text-[#FFD700]">{inspectedRating.compoundScore}</b></div>
                  {inspectedRating.ratingBonus > 0 ? (
                    <div>• Rating: ({inspectedRating.compoundScore} / 45) + <b className="text-[#00E5FF]">+{inspectedRating.ratingBonus} Aero Bonus</b> = <b className="text-[#FFD700] font-bold">{inspectedRating.ratingDisplay}</b></div>
                  ) : (
                    <div>• Rating: {inspectedRating.compoundScore} / 45 = <b className="text-[#FFD700] font-bold">{inspectedRating.ratingDisplay}</b></div>
                  )}
                </div>
              </div>

              {/* Core Physiological Specs */}
              <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[13px] tabular-nums">
                <div className="bg-[#1A2234] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] font-pixel text-[#FFD700]">CRITICAL POWER</div>
                  <div className="text-[17px] font-black text-white leading-none mt-0.5">
                    {inspectedRider.criticalPower}W
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">{inspectedWattsPerKg} W/kg</div>
                </div>

                <div className="bg-[#1A2234] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] font-pixel text-[#00E5FF]">WEIGHT / HEIGHT</div>
                  <div className="text-[17px] font-black text-white leading-none mt-0.5">
                    {inspectedRider.weightKg}
                    <span className="text-[11px] font-normal text-slate-300">kg</span>
                    <span className="text-slate-500 mx-0.5">·</span>
                    {getRiderHeightCm(inspectedRider)}
                    <span className="text-[11px] font-normal text-slate-300">cm</span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">7.8kg Bike</div>
                </div>

                <div className="bg-[#1A2234] p-1.5 border border-[#2C3B59]">
                  <div className="text-[10px] font-pixel text-[#FF8C00]">SPRINT PEAK</div>
                  <div className="text-[17px] font-black text-white leading-none mt-0.5">
                    {inspectedSprintWatts}W
                  </div>
                  <div className="text-[10px] text-emerald-400 font-bold mt-0.5">
                    {inspectedBonuses.sprintBonusPercent >= 0 ? `+${inspectedBonuses.sprintBonusPercent}%` : `${inspectedBonuses.sprintBonusPercent}%`}
                  </div>
                </div>
              </div>

              {/* Smart Trainer "Become This Pro" Power Curve Scaling Box */}
              {userPowerProfile && (
                <div
                  data-testid="rider-modal-scaling-box"
                  className={`p-2 border font-mono text-[11px] ${
                    userPowerProfile.enabled
                      ? 'bg-[#0F2430] border-[#00E5FF]/70 text-slate-100'
                      : 'bg-[#1A2234] border-[#FFD700]/50 text-slate-100'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 mb-1">
                    <span className="font-pixel text-[10.5px] text-[#FFD700]">
                      📡 BECOME {inspectedRider.name.split(' ').pop()?.toUpperCase()} (POWER SCALING)
                    </span>
                    {onOpenTrainerSetup && (
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          onOpenTrainerSetup();
                        }}
                        className="px-1.5 py-0.5 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] font-pixel text-[9.5px] font-bold border border-[#070B14] cursor-pointer whitespace-nowrap"
                      >
                        {userPowerProfile.enabled ? 'EDIT CP' : 'SETUP BLE'}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 tabular-nums text-[11px]">
                    <div className="bg-[#0B0F1A] px-1.5 py-1 border border-[#2C3B59]">
                      <div className="text-[10px] text-slate-400">YOUR CP → PRO CP</div>
                      <div className="font-bold text-[#00E5FF]">
                        {userPowerProfile.userCpWatts}W → <span className="text-[#FFD700]">{inspectedRider.criticalPower}W</span>
                      </div>
                    </div>
                    <div className="bg-[#0B0F1A] px-1.5 py-1 border border-[#2C3B59]">
                      <div className="text-[10px] text-slate-400">YOUR MAX → PRO MAX</div>
                      <div className="font-bold text-[#00E5FF]">
                        {userPowerProfile.userMaxSprintWatts}W → <span className="text-[#FF8C00]">{inspectedSprintWatts}W</span>
                      </div>
                    </div>
                  </div>
                  <div className="text-[10.5px] text-slate-300 mt-1 leading-tight">
                    {userPowerProfile.enabled
                      ? "Trainer Mode ON · W' is governed by your real legs while AI pros use normal W'."
                      : 'Enable Smart Trainer Mode to scale your real watts onto this pro curve.'}
                  </div>
                </div>
              )}

              {/* Phenotype Bonuses Matrix */}
              <div className="bg-[#1A2234] p-2 border border-[#2C3B59] font-mono space-y-1.5">
                <div className="text-[11px] font-pixel text-[#FFD700] border-b border-[#2C3B59] pb-1 flex justify-between">
                  <span>⚡ PHENOTYPE MODIFIERS:</span>
                  <span className="text-[10px] text-slate-400">(100/75/50/25% by Order)</span>
                </div>

                {/* Aerodynamics CdA Modifier */}
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Aero Drag (CdA):</span>
                  <span className="font-bold">
                    {inspectedBonuses.cdaReductionPercent > 0 ? (
                      <span className="text-[#00E5FF]">
                        -{inspectedBonuses.cdaReductionPercent}% Drag (+{inspectedBonuses.ratingBonus} Rating)
                      </span>
                    ) : (
                      <span className="text-slate-400">Standard Aero Drag</span>
                    )}
                  </span>
                </div>

                {/* Sprint Modifier */}
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Sprint Power:</span>
                  <span className="font-bold">
                    {inspectedBonuses.sprintBonusPercent > 0 ? (
                      <span className="text-emerald-400">
                        +{inspectedBonuses.sprintBonusPercent}% ({inspectedSprintWatts}W = {inspectedBonuses.maxSprintMultiplier.toFixed(1)}x CP)
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        Normal 2.0x CP ({inspectedSprintWatts}W)
                      </span>
                    )}
                  </span>
                </div>

                {/* W' Balance Modifier */}
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">W&apos; Balance Tank:</span>
                  <span className="font-bold">
                    {inspectedBonuses.wPrimeBonusPercent > 0 ? (
                      <span className="text-[#FFD700]">
                        +{inspectedBonuses.wPrimeBonusPercent}% ({inspectedBonuses.wPrimeMax} J)
                      </span>
                    ) : inspectedBonuses.wPrimeBonusPercent < 0 ? (
                      <span className="text-orange-400">
                        {inspectedBonuses.wPrimeBonusPercent}% ({inspectedBonuses.wPrimeMax} J)
                      </span>
                    ) : (
                      <span className="text-slate-400">Base 20,000 J</span>
                    )}
                  </span>
                </div>

                {/* Glycogen Modifier */}
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Glycogen Carb Capacity:</span>
                  <span className="font-bold">
                    {inspectedBonuses.glycogenBonusPercent > 0 ? (
                      <span className="text-[#00E5FF]">
                        +{inspectedBonuses.glycogenBonusPercent}% Tank ({inspectedBonuses.glycogenMultiplier.toFixed(2)}x)
                      </span>
                    ) : inspectedBonuses.glycogenBonusPercent < 0 ? (
                      <span className="text-red-400">
                        {inspectedBonuses.glycogenBonusPercent}% Tank ({inspectedBonuses.glycogenMultiplier.toFixed(2)}x)
                      </span>
                    ) : (
                      <span className="text-slate-400">Standard Tank (1.0x)</span>
                    )}
                  </span>
                </div>
              </div>

              {/* Tactical Tendencies Box */}
              <div className="bg-[#1A2234]/80 p-2 border border-[#2C3B59] font-mono text-[11px]">
                <div className="text-[10.5px] font-pixel text-slate-400 mb-1">
                  🧠 TACTICAL TENDENCY &amp; RACING PROFILE:
                </div>
                {inspectedBonuses.tendencies.length > 0 ? (
                  <ul className="list-disc list-inside space-y-0.5 text-slate-200 leading-tight">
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

            {/* RIGHT COLUMN: Search Filter + Full Roster Grid (7 cols) */}
            <div className="md:col-span-7 flex flex-col gap-2 min-h-0 overflow-hidden">
              {/* Search Input & Category Filters */}
              <div className="flex flex-col gap-1.5 bg-[#121824] p-2.5 border-2 border-[#2C3B59]">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px]">🔍</span>
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by rider name, team, country, or phenotype..."
                    className="flex-1 bg-[#0B0F1A] border-2 border-[#2C3B59] px-2.5 py-1 text-[13px] font-mono text-slate-100 placeholder:text-slate-500 focus:outline-hidden focus:border-[#00E5FF]"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="text-xs text-slate-300 hover:text-[#FFD700] px-1.5 font-mono cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Phenotype Filter Pills */}
                <div className="flex flex-wrap gap-1 font-mono text-[11px]">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'gc', label: 'GC' },
                    { id: 'climber', label: 'Climber' },
                    { id: 'puncheur', label: 'Puncheur' },
                    { id: 'sprinter', label: 'Sprinter' },
                    { id: 'rouleur', label: 'Rouleur' },
                    { id: 'time trialist', label: 'Time Trial' },
                    { id: 'classics', label: 'Classics' },
                    { id: 'breakaway', label: 'Breakaway' },
                  ].map((cat) => {
                    const isActive = activeTab === cat.id;
                    return (
                      <button
                        key={cat.id}
                        onClick={() => {
                          soundManager.playClick();
                          setActiveTab(cat.id);
                        }}
                        className={`px-2 py-0.5 border cursor-pointer font-bold transition-all whitespace-nowrap ${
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
                <div className="flex items-center gap-1.5 pt-1 border-t border-[#2C3B59] font-mono text-[11px]">
                  <span className="font-pixel text-[10px] text-[#00E5FF]">SORT:</span>
                  {[
                    { id: 'rating', label: '★ Rating' },
                    { id: 'cp', label: '⚡ CP' },
                    { id: 'sprint', label: '🚀 Sprint' },
                    { id: 'name', label: 'Aa Name' },
                  ].map((s) => {
                    const isActive = sortBy === s.id;
                    return (
                      <button
                        key={s.id}
                        onClick={() => {
                          soundManager.playClick();
                          setSortBy(s.id as any);
                        }}
                        className={`px-1.5 py-0.5 border cursor-pointer font-bold transition-all whitespace-nowrap ${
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

              {/* Scrollable Roster Table / List */}
              <div className="flex-1 overflow-y-auto border-2 border-[#2C3B59] bg-[#121824] font-mono text-[13px]">
                <div className="sticky top-0 bg-[#0B0F1A] text-[#FFD700] font-pixel text-[11px] grid grid-cols-12 p-1.5 border-b-2 border-[#2C3B59] z-10">
                  <span className="col-span-4">RIDER &amp; TEAM</span>
                  <span className="col-span-2 text-center">RATING</span>
                  <span className="col-span-2">PHENOTYPE</span>
                  <span className="col-span-2 text-right">CP · W/KG</span>
                  <span className="col-span-2 text-right">SPRINT</span>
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
                      const bonuses = calculatePhenotypeBonuses(rider.phenotype);
                      const sprint = Math.round(rider.criticalPower * bonuses.maxSprintMultiplier);
                      const wkg = (rider.criticalPower / rider.weightKg).toFixed(1);
                      const rRating = rider.rating ?? calculateRiderRating(rider).rating;

                      return (
                        <div
                          key={rider.id}
                          onClick={() => {
                            soundManager.playClick();
                            setCurrentSelectedId(rider.id);
                          }}
                          className={`grid grid-cols-12 items-center p-1.5 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#243049] font-bold border-l-4 border-[#FFD700]'
                              : idx % 2 === 0
                              ? 'bg-[#121824] hover:bg-[#1E2940]'
                              : 'bg-[#161E2E] hover:bg-[#1E2940]'
                          }`}
                        >
                          {/* Name & Team (col 4) */}
                          <div className="col-span-4 flex items-center gap-1.5 min-w-0 pr-1">
                            <span className="text-[13px]">{getCountryFlag(rider.nationality)}</span>
                            <span
                              className="w-2.5 h-2.5 border border-black flex-shrink-0"
                              style={{ backgroundColor: palette?.jersey || '#2563eb' }}
                            />
                            <div className="truncate">
                              <div className={`text-xs truncate font-bold ${isSelected ? 'text-[#FFD700]' : 'text-white'}`}>
                                {rider.name}
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {rider.team}
                              </div>
                            </div>
                          </div>

                          {/* Rating (col 2) */}
                          <div className="col-span-2 flex items-center justify-center">
                            <span
                              className={`text-[11px] px-1.5 py-0.2 font-pixel border shadow-xs tabular-nums ${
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

                          {/* Phenotype (col 2) */}
                          <div className="col-span-2 pr-1 truncate">
                            <span className="text-[10.5px] bg-[#1A2234] border border-[#2C3B59] px-1 py-0.2 text-slate-200 font-semibold truncate block">
                              {rider.phenotype}
                            </span>
                          </div>

                          {/* CP / W/kg (col 2) */}
                          <div className="col-span-2 text-right font-bold pr-1 tabular-nums">
                            <div className="text-[11px] text-[#00E5FF]">{rider.criticalPower}W</div>
                            <div className="text-[10px] text-slate-400 font-normal">{wkg} w/kg</div>
                          </div>

                          {/* Sprint (col 2) */}
                          <div className="col-span-2 text-right tabular-nums">
                            <div className="text-[11px] font-bold text-emerald-400">{sprint}W</div>
                            <div className="text-[10px] text-slate-400 font-normal">
                              {bonuses.sprintBonusPercent > 0 ? `+${bonuses.sprintBonusPercent}%` : '2x CP'}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Footer Summary Count */}
              <div className="text-[11px] font-mono text-slate-400 flex justify-between items-center px-1">
                <span>
                  Showing {displayedRiders.length} of {filteredRiders.length} matches ({divisionRoster.length} total pro riders)
                  {filteredRiders.length > displayedRiders.length ? ' · type to narrow' : ''}
                </span>
                <span>Click any rider to inspect physiology &amp; confirm</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
