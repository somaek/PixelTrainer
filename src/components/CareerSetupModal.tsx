/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Award, Shield, X, Zap } from 'lucide-react';
import {
  computeCareerRiderRating,
  getEffectiveCda,
  getMinHealthyWeightKg,
  toTourDivision,
  type Division,
} from '../career/careerProgression.ts';
import {
  classifyTeamTiers,
  createNewCareer,
  materializeWorldRoster,
  type CareerOriginTier,
  type CareerSaveState,
  type TeamTier,
} from '../career/careerState.ts';
import { buildCareerSeasonSchedule } from '../career/careerCalendarAndFastSim.ts';
import type { CareerSlotIndex } from '../career/careerStorage.ts';
import {
  getCountryFlag,
  getDefaultRosterForDivision,
  getTeamPalette,
} from '../game/roster.ts';
import { NATIONALITY_FLAGS, type ProRiderDefinition } from '../game/rosterData.ts';
import { WOMENS_EXTRA_NATIONALITY_FLAGS } from '../game/womensRosterData.ts';
import {
  buildDefaultSeasonCalendar,
  createNewSeasonSaveData,
} from '../game/season.ts';
import { soundManager } from '../game/audio.ts';

interface CareerSetupModalProps {
  isOpen: boolean;
  slotIndex: CareerSlotIndex;
  initialDivision: Division;
  onConfirmNewCareer: (slotIndex: CareerSlotIndex, state: CareerSaveState) => void;
  onClose: () => void;
}

const PHENOTYPES: ProRiderDefinition['phenotype'][] = [
  'All-Rounder',
  'Climber',
  'Sprinter',
  'Puncheur',
  'Rouleur',
  'Domestique',
];

const ORIGIN_OPTIONS: Array<{
  id: CareerOriginTier;
  title: string;
  subtitle: string;
  ratingHint: string;
  trustHint: string;
  allowedTiers: TeamTier[];
}> = [
  {
    id: 'continental_neopro',
    title: 'Continental Neo-Pro',
    subtitle: 'Prove yourself from Tier 3 as a hungry young domestique.',
    ratingHint: '~66–69 ★',
    trustHint: 'DS Trust 15 · Tier 3',
    allowedTiers: [3],
  },
  {
    id: 'worldtour_prospect',
    title: 'WorldTour Prospect',
    subtitle: 'Step straight into a Tier 2 squad with room to grow.',
    ratingHint: '~73–76 ★',
    trustHint: 'DS Trust 35 · Tier 2',
    allowedTiers: [2],
  },
  {
    id: 'established_pro',
    title: 'Established Pro',
    subtitle: 'Command immediate respect on a Tier 2 or Tier 1 roster.',
    ratingHint: '~80–82 ★',
    trustHint: 'DS Trust 60 · Tier 2/1',
    allowedTiers: [2, 1],
  },
];

export const CareerSetupModal: React.FC<CareerSetupModalProps> = ({
  isOpen,
  slotIndex,
  initialDivision,
  onConfirmNewCareer,
  onClose,
}) => {
  const [division, setDivision] = useState<Division>(initialDivision);
  const [playerName, setPlayerName] = useState<string>('');
  const [nationality, setNationality] = useState<string>('USA');
  const [phenotype, setPhenotype] = useState<ProRiderDefinition['phenotype']>('All-Rounder');
  const [originTier, setOriginTier] = useState<CareerOriginTier>('continental_neopro');
  const [heightCm, setHeightCm] = useState<number>(initialDivision === 'women' ? 168 : 178);
  const [weightKg, setWeightKg] = useState<number>(initialDivision === 'women' ? 58 : 68);
  const [selectedTeam, setSelectedTeam] = useState<string>('');

  const nationalityCodes = useMemo(() => {
    const merged = { ...NATIONALITY_FLAGS, ...WOMENS_EXTRA_NATIONALITY_FLAGS };
    return Object.keys(merged).sort();
  }, []);

  const baseRoster = useMemo(
    () => getDefaultRosterForDivision(toTourDivision(division)),
    [division]
  );

  const tierMap = useMemo(() => classifyTeamTiers(baseRoster), [baseRoster]);

  const originMeta = useMemo(
    () => ORIGIN_OPTIONS.find((o) => o.id === originTier) ?? ORIGIN_OPTIONS[0],
    [originTier]
  );

  const eligibleTeams = useMemo(() => {
    return Object.entries(tierMap)
      .filter(([, info]) => originMeta.allowedTiers.includes(info.tier))
      .sort((a, b) => {
        if (a[1].tier !== b[1].tier) return a[1].tier - b[1].tier;
        return b[1].avgRating - a[1].avgRating;
      });
  }, [tierMap, originMeta]);

  const effectiveSelectedTeam = useMemo(() => {
    if (selectedTeam && eligibleTeams.some(([t]) => t === selectedTeam)) {
      return selectedTeam;
    }
    return undefined;
  }, [selectedTeam, eligibleTeams]);

  const previewCareer = useMemo(() => {
    return createNewCareer({
      slotId: `career-slot-${slotIndex}`,
      division,
      playerName: playerName.trim() || 'Your Rider',
      nationality,
      phenotype,
      originTier,
      heightCm,
      weightKg,
      baseRoster,
      startingTeam: effectiveSelectedTeam,
      startYear: 2026,
    });
  }, [
    slotIndex,
    division,
    playerName,
    nationality,
    phenotype,
    originTier,
    heightCm,
    weightKg,
    baseRoster,
    effectiveSelectedTeam,
  ]);

  const previewDerived = useMemo(
    () => computeCareerRiderRating(previewCareer.playerStats),
    [previewCareer]
  );
  const previewEffectiveCda = getEffectiveCda(previewCareer.playerStats);
  const minHealthyKg = getMinHealthyWeightKg(previewCareer.playerStats);
  const previewPalette = getTeamPalette(previewCareer.currentTeam, toTourDivision(division));

  if (!isOpen) return null;

  const handleSwitchDivision = (next: Division) => {
    if (next === division) return;
    soundManager.playClick();
    setDivision(next);
    setHeightCm(next === 'women' ? 168 : 178);
    setWeightKg(next === 'women' ? 58 : 68);
    setSelectedTeam('');
  };

  const handleConfirm = () => {
    soundManager.playClick();
    const tourDiv = toTourDivision(division);
    const created = createNewCareer({
      slotId: `career-slot-${slotIndex}`,
      division,
      playerName: playerName.trim() || (division === 'women' ? 'New Pro' : 'New Pro'),
      nationality,
      phenotype,
      originTier,
      heightCm,
      weightKg,
      baseRoster,
      startingTeam: effectiveSelectedTeam,
      startYear: 2026,
    });
    const liveRoster = materializeWorldRoster(baseRoster, created.worldRosterOverlay, created);
    const calendar = buildDefaultSeasonCalendar(tourDiv);
    const schedule = buildCareerSeasonSchedule(created, liveRoster, calendar);
    const activeSeasonState = createNewSeasonSaveData({
      slotIndex: slotIndex as 0 | 1 | 2,
      seasonName: `${created.seasonYear} ${created.playerName} Career`,
      division: tourDiv,
      userTeamName: created.currentTeam,
      difficulty: 'normal',
      calendar,
    });

    onConfirmNewCareer(slotIndex, {
      ...created,
      schedule,
      activeSeasonState,
      updatedAt: Date.now(),
    });
  };

  return (
    <div
      data-testid="career-setup-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/92 flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
    >
      <div className="max-w-5xl w-full bg-[#121824] border-3 border-[#FFD700] shadow-[6px_6px_0px_#070B14] my-auto overflow-hidden flex flex-col max-h-[95vh]">
        <div className="racing-stripe-bar" />

        {/* Header */}
        <div className="px-4 py-3 bg-[#1A2234] border-b-2 border-[#2C3B59] flex items-center justify-between gap-3">
          <div>
            <div className="font-pixel text-[10px] text-[#00E5FF] uppercase tracking-wider">
              ★ CAREER SLOT {slotIndex + 1} · NEW PRO CONTRACT ★
            </div>
            <h2 className="font-pixel text-base sm:text-lg text-[#FFD700]">
              CREATE YOUR RIDER
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onClose();
            }}
            className="p-2 bg-[#121824] hover:bg-[#222D44] border-2 border-[#2C3B59] text-slate-300 hover:text-white cursor-pointer"
            aria-label="Close Career Setup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto cp-scrollbar grid grid-cols-1 lg:grid-cols-5 gap-4 font-mono">
          {/* Left Form (3 cols) */}
          <div className="lg:col-span-3 space-y-4">
            {/* Division */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleSwitchDivision('men')}
                className={`flex-1 py-2 border-2 font-pixel text-xs cursor-pointer transition-colors ${
                  division === 'men'
                    ? 'bg-[#00E5FF] text-[#121824] border-[#00E5FF]'
                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60'
                }`}
              >
                MEN&apos;S WORLDTOUR
              </button>
              <button
                type="button"
                onClick={() => handleSwitchDivision('women')}
                className={`flex-1 py-2 border-2 font-pixel text-xs cursor-pointer transition-colors ${
                  division === 'women'
                    ? 'bg-[#FF6EC7] text-[#121824] border-[#FF6EC7]'
                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#FF6EC7]/60'
                }`}
              >
                WOMEN&apos;S WORLDTOUR
              </button>
            </div>

            {/* Name & Nationality */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 block">
                <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1">
                  Rider Name
                </span>
                <input
                  type="text"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  placeholder="e.g. Marco Bellini"
                  maxLength={32}
                  className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none"
                />
              </label>

              <label className="block">
                <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1">
                  Nationality
                </span>
                <select
                  value={nationality}
                  onChange={(e) => setNationality(e.target.value)}
                  className="w-full px-2.5 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none"
                >
                  {nationalityCodes.map((code) => (
                    <option key={code} value={code}>
                      {getCountryFlag(code)} {code}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {/* Phenotype */}
            <div>
              <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1.5">
                Rider Phenotype
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {PHENOTYPES.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      setPhenotype(p);
                    }}
                    className={`py-2 px-2.5 border-2 text-xs font-bold cursor-pointer transition-colors ${
                      phenotype === p
                        ? 'bg-[#FFD700]/15 border-[#FFD700] text-[#FFD700]'
                        : 'bg-[#1A2234] border-[#2C3B59] text-slate-300 hover:border-slate-400'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            {/* Height & Weight */}
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1">
                  Height (cm)
                </span>
                <input
                  type="number"
                  min={150}
                  max={205}
                  value={heightCm}
                  onChange={(e) => setHeightCm(Math.max(150, Math.min(205, Number(e.target.value) || 175)))}
                  className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none tabular-nums"
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1">
                  Weight (kg) · Min healthy {minHealthyKg}
                </span>
                <input
                  type="number"
                  min={42}
                  max={105}
                  step={0.5}
                  value={weightKg}
                  onChange={(e) => setWeightKg(Math.max(42, Math.min(105, Number(e.target.value) || 68)))}
                  className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none tabular-nums"
                />
              </label>
            </div>

            {/* Origin Tier */}
            <div>
              <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1.5">
                Starting Origin
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {ORIGIN_OPTIONS.map((opt) => {
                  const active = originTier === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        setOriginTier(opt.id);
                        setSelectedTeam('');
                      }}
                      className={`p-2.5 border-2 text-left cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#00E5FF]/15 border-[#00E5FF] text-white'
                          : 'bg-[#1A2234] border-[#2C3B59] text-slate-300 hover:border-slate-400'
                      }`}
                    >
                      <div className="font-pixel text-[10px] text-[#FFD700] mb-1">
                        {opt.title}
                      </div>
                      <div className="text-[11px] text-[#00E5FF] font-bold mb-1">
                        {opt.ratingHint}
                      </div>
                      <div className="text-[10px] text-slate-400 leading-tight">
                        {opt.trustHint}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Optional Starting Team */}
            <label className="block">
              <span className="text-[11px] text-slate-400 uppercase font-bold block mb-1">
                Starting Team (optional — filtered to origin tier)
              </span>
              <select
                value={effectiveSelectedTeam ?? ''}
                onChange={(e) => setSelectedTeam(e.target.value)}
                className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none"
              >
                <option value="">Auto-assign balanced team ({previewCareer.currentTeam})</option>
                {eligibleTeams.map(([team, info]) => (
                  <option key={team} value={team}>
                    [Tier {info.tier}] {team} (Avg {info.avgRating} · Aero -{info.aeroBonus.toFixed(3)} m²)
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Right Live Preview Card (2 cols) */}
          <div className="lg:col-span-2 bg-[#1A2234] border-2 border-[#00E5FF]/70 p-4 flex flex-col justify-between shadow-[4px_4px_0px_#070B14]">
            <div>
              <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[#2C3B59]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-5 h-5 border-2 border-white shrink-0"
                    style={{ backgroundColor: previewPalette.jersey }}
                  />
                  <div className="min-w-0">
                    <div className="font-pixel text-xs text-white truncate">
                      {getCountryFlag(nationality)} {previewCareer.playerName}
                    </div>
                    <div className="text-[11px] text-slate-300 truncate">
                      {previewCareer.currentTeam}
                    </div>
                  </div>
                </div>
                <span className="px-2 py-0.5 bg-[#121824] border border-[#FFD700] font-pixel text-xs text-[#FFD700] shrink-0">
                  {previewDerived.rating.toFixed(1)} ★
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 mb-3 text-[10px] font-bold">
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#00E5FF]/60 text-[#00E5FF]">
                  TIER {previewCareer.currentTeamTier}
                </span>
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                  AGE {previewCareer.age}
                </span>
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                  {phenotype.toUpperCase()}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 mb-3 text-xs">
                <div className="bg-[#121824] border border-[#2C3B59] p-2">
                  <div className="text-[10px] text-slate-400">CRITICAL POWER</div>
                  <div className="text-[#FFD700] font-bold text-sm tabular-nums">
                    {previewCareer.playerStats.criticalPower} W
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {(previewCareer.playerStats.criticalPower / previewCareer.playerStats.weightKg).toFixed(2)} W/kg
                  </div>
                </div>
                <div className="bg-[#121824] border border-[#2C3B59] p-2">
                  <div className="text-[10px] text-slate-400">W&apos; CAPACITY</div>
                  <div className="text-[#00E5FF] font-bold text-sm tabular-nums">
                    {(previewCareer.playerStats.wPrimeJoules / 1000).toFixed(2)} kJ
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {Math.round(previewCareer.playerStats.wPrimeJoules / previewCareer.playerStats.weightKg)} J/kg
                  </div>
                </div>
                <div className="bg-[#121824] border border-[#2C3B59] p-2">
                  <div className="text-[10px] text-slate-400">MAX SPRINT</div>
                  <div className="text-orange-300 font-bold text-sm tabular-nums">
                    {previewCareer.playerStats.maxSprintPower} W
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {(previewCareer.playerStats.maxSprintPower / previewCareer.playerStats.weightKg).toFixed(1)} W/kg
                  </div>
                </div>
                <div className="bg-[#121824] border border-[#2C3B59] p-2">
                  <div className="text-[10px] text-slate-400">EFFECTIVE CdA</div>
                  <div className="text-emerald-300 font-bold text-sm tabular-nums">
                    {previewEffectiveCda.toFixed(3)} m²
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
                    {previewCareer.playerStats.personalCda.toFixed(3)} − {previewCareer.playerStats.teamAeroBonus.toFixed(3)}
                  </div>
                </div>
              </div>

              <div className="bg-[#121824] border border-[#2C3B59] p-2.5 text-xs space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 flex items-center gap-1">
                    <Shield className="w-3.5 h-3.5 text-[#00E5FF]" /> Starting DS Trust
                  </span>
                  <span className="text-white font-bold tabular-nums">
                    {previewCareer.dsTrust} / 100
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 flex items-center gap-1">
                    <Award className="w-3.5 h-3.5 text-[#FFD700]" /> Healthy Weight Floor
                  </span>
                  <span className="text-slate-200 font-bold tabular-nums">
                    {minHealthyKg} kg
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              data-testid="career-setup-confirm-btn"
              onClick={handleConfirm}
              className="mt-4 w-full py-3 bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] font-pixel text-xs font-bold border-2 border-[#FFF3A0] shadow-[3px_3px_0px_#070B14] cursor-pointer flex items-center justify-center gap-2 transition-colors"
            >
              <Zap className="w-4 h-4" />
              SIGN CONTRACT &amp; START 2026
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
