/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { Award, Binoculars, Database, Search, Shield, UserCheck, UserPlus, X, Zap } from 'lucide-react';
import {
  buildDivisionTeamDirectory,
  buildPlayerComparisonRow,
} from '../career/careerTeamAnalytics.ts';
import { CareerTeamScoutModal } from './CareerTeamScoutModal.tsx';
import {
  computeCareerRiderRating,
  getEffectiveCda,
  getMinHealthyWeightKg,
  getStatUpgradeCost,
  toTourDivision,
  type Division,
} from '../career/careerProgression.ts';
import {
  classifyTeamTiers,
  createCareerFromCustomRiderProfile,
  createExistingProCareer,
  createNewCareer,
  getExistingProPreviewList,
  materializeWorldRoster,
  RIDER_SKIN_TONE_PRESETS,
  type CareerOriginTier,
  type CareerSaveState,
  type TeamTier,
} from '../career/careerState.ts';
import type { CustomRiderProfile } from '../career/customRiderVault.ts';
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
import type { CourseRoute, StageRaceDefinition } from '../game/types.ts';

interface CareerSetupModalProps {
  isOpen: boolean;
  slotIndex: CareerSlotIndex;
  initialDivision: Division;
  savedRoutes?: ReadonlyArray<CourseRoute>;
  savedCustomTours?: ReadonlyArray<StageRaceDefinition>;
  savedCustomRiders?: ReadonlyArray<CustomRiderProfile>;
  onOpenRiderVault?: () => void;
  onConfirmNewCareer: (slotIndex: CareerSlotIndex, state: CareerSaveState) => void;
  onClose: () => void;
}

type SetupMode = 'custom' | 'existing-pro' | 'saved-custom';
type ArchetypeFilter = 'all' | 'u23' | 'domestique' | 'veteran';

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

function formatRoleLabel(role: string): string {
  switch (role) {
    case 'leader':
      return 'Team Captain (L1)';
    case 'secondary-leader':
      return 'Co-Leader (L2)';
    case 'third-leader':
      return 'Protected (L3)';
    default:
      return 'Domestique';
  }
}

export const CareerSetupModal: React.FC<CareerSetupModalProps> = ({
  isOpen,
  slotIndex,
  initialDivision,
  savedRoutes = [],
  savedCustomTours = [],
  savedCustomRiders = [],
  onOpenRiderVault,
  onConfirmNewCareer,
  onClose,
}) => {
  const [setupMode, setSetupMode] = useState<SetupMode>('custom');
  const [division, setDivision] = useState<Division>(initialDivision);
  const [playerName, setPlayerName] = useState<string>('');
  const [nationality, setNationality] = useState<string>('USA');
  const [phenotype, setPhenotype] = useState<ProRiderDefinition['phenotype']>('All-Rounder');
  const [originTier, setOriginTier] = useState<CareerOriginTier>('continental_neopro');
  const [heightCm, setHeightCm] = useState<number>(initialDivision === 'women' ? 168 : 178);
  const [weightKg, setWeightKg] = useState<number>(initialDivision === 'women' ? 58 : 68);
  const [skinTone, setSkinTone] = useState<string>(RIDER_SKIN_TONE_PRESETS[2].hex);
  const [selectedTeam, setSelectedTeam] = useState<string>('');

  // Saved Custom Rider browser state
  const [savedSearch, setSavedSearch] = useState<string>('');
  const [savedDivisionFilter, setSavedDivisionFilter] = useState<'all' | Division>('all');
  const [selectedSavedRiderId, setSelectedSavedRiderId] = useState<string>('');
  const [savedRiderTeam, setSavedRiderTeam] = useState<string>('');

  // Existing Pro browser state
  const [proSearch, setProSearch] = useState<string>('');
  const [proTierFilter, setProTierFilter] = useState<'all' | TeamTier>('all');
  const [proPhenotypeFilter, setProPhenotypeFilter] = useState<'all' | ProRiderDefinition['phenotype']>('all');
  const [proArchetypeFilter, setProArchetypeFilter] = useState<ArchetypeFilter>('all');
  const [selectedProId, setSelectedProId] = useState<string>('');
  const [scoutTeamName, setScoutTeamName] = useState<string | null>(null);

  const nationalityCodes = useMemo(() => {
    const merged = { ...NATIONALITY_FLAGS, ...WOMENS_EXTRA_NATIONALITY_FLAGS };
    return Object.keys(merged).sort();
  }, []);

  const baseRoster = useMemo(
    () => getDefaultRosterForDivision(toTourDivision(division)),
    [division]
  );

  const tierMap = useMemo(() => classifyTeamTiers(baseRoster, division), [baseRoster, division]);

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

  const proPreviewList = useMemo(
    () => getExistingProPreviewList(division, baseRoster, 2026),
    [division, baseRoster]
  );

  const filteredPros = useMemo(() => {
    const q = proSearch.trim().toLowerCase();
    return proPreviewList.filter((item) => {
      if (proTierFilter !== 'all' && item.teamTier !== proTierFilter) return false;
      if (proPhenotypeFilter !== 'all' && item.phenotype !== proPhenotypeFilter) return false;
      if (proArchetypeFilter === 'u23' && item.age > 23) return false;
      if (proArchetypeFilter === 'domestique' && item.teamRank < 4) return false;
      if (proArchetypeFilter === 'veteran' && item.age < 32) return false;
      if (q) {
        const hay = `${item.name} ${item.team} ${item.nationality}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [proPreviewList, proSearch, proTierFilter, proPhenotypeFilter, proArchetypeFilter]);

  const effectiveSelectedProPreview = useMemo(() => {
    if (selectedProId) {
      const exact = proPreviewList.find((p) => p.id === selectedProId);
      if (exact) return exact;
    }
    return filteredPros[0] ?? proPreviewList[0] ?? null;
  }, [selectedProId, proPreviewList, filteredPros]);

  const customPreviewCareer = useMemo(() => {
    return createNewCareer({
      slotId: `career-slot-${slotIndex}`,
      division,
      playerName: playerName.trim() || 'Your Rider',
      nationality,
      phenotype,
      originTier,
      heightCm,
      weightKg,
      skinTone,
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
    skinTone,
    baseRoster,
    effectiveSelectedTeam,
  ]);

  const existingProPreviewCareer = useMemo(() => {
    if (setupMode !== 'existing-pro' || !effectiveSelectedProPreview) return null;
    try {
      return createExistingProCareer({
        slotId: `career-slot-${slotIndex}`,
        division,
        riderId: effectiveSelectedProPreview.id,
        baseRoster,
        startYear: 2026,
      });
    } catch {
      return null;
    }
  }, [setupMode, effectiveSelectedProPreview, slotIndex, division, baseRoster]);

  const filteredSavedRiders = useMemo(() => {
    const q = savedSearch.trim().toLowerCase();
    return savedCustomRiders.filter((r) => {
      if (savedDivisionFilter !== 'all' && r.division !== savedDivisionFilter) return false;
      if (q) {
        const hay = `${r.name} ${r.nationality} ${r.lastTeam} ${r.phenotype}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [savedCustomRiders, savedSearch, savedDivisionFilter]);

  const effectiveSelectedSavedRider = useMemo(() => {
    if (selectedSavedRiderId) {
      const exact = savedCustomRiders.find((r) => r.id === selectedSavedRiderId);
      if (exact) return exact;
    }
    return filteredSavedRiders[0] ?? savedCustomRiders[0] ?? null;
  }, [selectedSavedRiderId, savedCustomRiders, filteredSavedRiders]);

  const savedRiderDivision = effectiveSelectedSavedRider?.division ?? division;
  const savedRiderBaseRoster = useMemo(
    () => getDefaultRosterForDivision(toTourDivision(savedRiderDivision)),
    [savedRiderDivision]
  );
  const savedRiderTierMap = useMemo(
    () => classifyTeamTiers(savedRiderBaseRoster, savedRiderDivision),
    [savedRiderBaseRoster, savedRiderDivision]
  );
  const allSavedRiderTeams = useMemo(() => {
    return Object.entries(savedRiderTierMap).sort((a, b) => {
      if (a[1].tier !== b[1].tier) return a[1].tier - b[1].tier;
      return b[1].avgRating - a[1].avgRating;
    });
  }, [savedRiderTierMap]);

  const effectiveSavedRiderTeam = useMemo(() => {
    if (savedRiderTeam && allSavedRiderTeams.some(([t]) => t === savedRiderTeam)) {
      return savedRiderTeam;
    }
    return undefined;
  }, [savedRiderTeam, allSavedRiderTeams]);

  const savedRiderPreviewCareer = useMemo(() => {
    if (setupMode !== 'saved-custom' || !effectiveSelectedSavedRider) return null;
    return createCareerFromCustomRiderProfile({
      slotId: `career-slot-${slotIndex}`,
      profile: effectiveSelectedSavedRider,
      baseRoster: savedRiderBaseRoster,
      startingTeam: effectiveSavedRiderTeam,
      startYear: 2026,
    });
  }, [
    setupMode,
    effectiveSelectedSavedRider,
    slotIndex,
    savedRiderBaseRoster,
    effectiveSavedRiderTeam,
  ]);

  const previewCareer =
    setupMode === 'existing-pro' && existingProPreviewCareer
      ? existingProPreviewCareer
      : setupMode === 'saved-custom' && savedRiderPreviewCareer
        ? savedRiderPreviewCareer
        : customPreviewCareer;

  const activePreviewDivision =
    setupMode === 'saved-custom' && effectiveSelectedSavedRider
      ? effectiveSelectedSavedRider.division
      : division;
  const previewDerived = useMemo(
    () => computeCareerRiderRating(previewCareer.playerStats),
    [previewCareer]
  );
  const previewEffectiveCda = getEffectiveCda(previewCareer.playerStats);
  const minHealthyKg = getMinHealthyWeightKg(previewCareer.playerStats);
  const previewAeroCost = getStatUpgradeCost(previewCareer.playerStats, 'personalCda');
  const previewPalette = getTeamPalette(
    previewCareer.currentTeam,
    toTourDivision(activePreviewDivision)
  );

  const activeSetupRoster = useMemo(
    () => (setupMode === 'saved-custom' ? savedRiderBaseRoster : baseRoster),
    [setupMode, savedRiderBaseRoster, baseRoster]
  );

  const activeSetupTourDiv = toTourDivision(activePreviewDivision);

  const scoutEligibleDirectory = useMemo(() => {
    const fullDirectory = buildDivisionTeamDirectory({
      liveRoster: activeSetupRoster,
      teamStandings: [],
      tourDiv: activeSetupTourDiv,
      currentTeam: previewCareer.currentTeam,
    });
    if (setupMode === 'custom') {
      return fullDirectory.filter(
        (entry) =>
          originMeta.allowedTiers.includes(entry.tier) ||
          entry.teamName === previewCareer.currentTeam
      );
    }
    if (setupMode === 'existing-pro' && proTierFilter !== 'all') {
      return fullDirectory.filter(
        (entry) =>
          entry.tier === proTierFilter || entry.teamName === previewCareer.currentTeam
      );
    }
    return fullDirectory;
  }, [
    activeSetupRoster,
    activeSetupTourDiv,
    previewCareer.currentTeam,
    setupMode,
    originMeta,
    proTierFilter,
  ]);

  const setupPlayerComparisonRow = useMemo(
    () =>
      buildPlayerComparisonRow({
        career: previewCareer,
        tourDiv: activeSetupTourDiv,
      }),
    [previewCareer, activeSetupTourDiv]
  );

  if (!isOpen) return null;

  const handleSwitchDivision = (next: Division) => {
    if (next === division) return;
    soundManager.playClick();
    setDivision(next);
    setHeightCm(next === 'women' ? 168 : 178);
    setWeightKg(next === 'women' ? 58 : 68);
    setSelectedTeam('');
    setSelectedProId('');
    setScoutTeamName(null);
  };

  const handleConfirm = () => {
    soundManager.playClick();
    if (setupMode === 'saved-custom' && !effectiveSelectedSavedRider) return;
    const effectiveDiv: Division =
      setupMode === 'saved-custom' && effectiveSelectedSavedRider
        ? effectiveSelectedSavedRider.division
        : division;
    const effectiveBaseRoster =
      setupMode === 'saved-custom' ? savedRiderBaseRoster : baseRoster;
    const tourDiv = toTourDivision(effectiveDiv);
    const created =
      setupMode === 'saved-custom' && effectiveSelectedSavedRider
        ? createCareerFromCustomRiderProfile({
            slotId: `career-slot-${slotIndex}`,
            profile: effectiveSelectedSavedRider,
            baseRoster: effectiveBaseRoster,
            startingTeam: effectiveSavedRiderTeam,
            startYear: 2026,
          })
        : setupMode === 'existing-pro' && effectiveSelectedProPreview
          ? createExistingProCareer({
              slotId: `career-slot-${slotIndex}`,
              division,
              riderId: effectiveSelectedProPreview.id,
              baseRoster,
              startYear: 2026,
            })
          : createNewCareer({
              slotId: `career-slot-${slotIndex}`,
              division,
              playerName: playerName.trim() || 'New Pro',
              nationality,
              phenotype,
              originTier,
              heightCm,
              weightKg,
              skinTone,
              baseRoster,
              startingTeam: effectiveSelectedTeam,
              startYear: 2026,
            });
    const liveRoster = materializeWorldRoster(
      effectiveBaseRoster,
      created.worldRosterOverlay,
      created
    );
    const calendar = buildDefaultSeasonCalendar(
      tourDiv,
      Array.from(savedRoutes),
      Array.from(savedCustomTours)
    );
    const schedule = buildCareerSeasonSchedule(created, liveRoster, calendar, undefined, {
      savedRoutes,
      savedCustomTours,
    });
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
              ★ CAREER SLOT {slotIndex + 1} ·{' '}
              {setupMode === 'existing-pro'
                ? 'EXISTING PRO TAKEOVER'
                : setupMode === 'saved-custom'
                  ? 'SAVED CUSTOM RIDER'
                  : 'NEW PRO CONTRACT'}{' '}
              ★
            </div>
            <h2 className="font-pixel text-base sm:text-lg text-[#FFD700]">
              {setupMode === 'existing-pro'
                ? 'TAKE OVER EXISTING PRO'
                : setupMode === 'saved-custom'
                  ? 'LOAD SAVED CUSTOM RIDER'
                  : 'CREATE YOUR RIDER'}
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

        {/* Mode Segmented Toggle */}
        <div className="px-4 py-2 bg-[#0F1521] border-b-2 border-[#2C3B59] grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono">
          <button
            type="button"
            data-testid="career-setup-tab-custom"
            onClick={() => {
              soundManager.playClick();
              setSetupMode('custom');
              setScoutTeamName(null);
            }}
            className={`py-2 px-3 border-2 font-pixel text-[10px] sm:text-[11px] flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              setupMode === 'custom'
                ? 'bg-[#FFD700] text-[#121824] border-[#FFF3A0]'
                : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#FFD700]/60'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5 shrink-0" />
            CREATE NEW RIDER
          </button>
          <button
            type="button"
            data-testid="career-setup-tab-existing-pro"
            onClick={() => {
              soundManager.playClick();
              setSetupMode('existing-pro');
              setScoutTeamName(null);
            }}
            className={`py-2 px-3 border-2 font-pixel text-[10px] sm:text-[11px] flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              setupMode === 'existing-pro'
                ? 'bg-[#00E5FF] text-[#121824] border-[#7DF9FF]'
                : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#00E5FF]/60'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5 shrink-0" />
            EXISTING PRO
          </button>
          <button
            type="button"
            data-testid="career-setup-tab-saved-custom"
            onClick={() => {
              soundManager.playClick();
              setSetupMode('saved-custom');
              setScoutTeamName(null);
            }}
            className={`py-2 px-3 border-2 font-pixel text-[10px] sm:text-[11px] flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              setupMode === 'saved-custom'
                ? 'bg-[#A855F7] text-white border-[#D8B4FE]'
                : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-[#A855F7]/60'
            }`}
          >
            <Database className="w-3.5 h-3.5 shrink-0" />
            SAVED RIDERS ({savedCustomRiders.length})
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto cp-scrollbar grid grid-cols-1 lg:grid-cols-5 gap-4 font-mono">
          {/* Left Form / Browser (3 cols) */}
          <div className="lg:col-span-3 space-y-3.5">
            {/* Division (shown for Create New and Existing Pro; Saved Riders uses each rider's division + filter) */}
            {setupMode !== 'saved-custom' && (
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
            )}

            {setupMode === 'saved-custom' ? (
              <div className="space-y-3" data-testid="saved-custom-rider-browser">
                {/* Search + Filter + Manage */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                  <div className="relative flex-1 min-w-0">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={savedSearch}
                      onChange={(e) => setSavedSearch(e.target.value)}
                      placeholder="Search saved custom riders..."
                      className="w-full pl-9 pr-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#A855F7] text-white text-xs outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 bg-[#1A2234] p-0.5 border border-[#2C3B59] shrink-0">
                    {([
                      ['all', 'All'],
                      ['men', "Men's"],
                      ['women', "Women's"],
                    ] as const).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setSavedDivisionFilter(val);
                        }}
                        className={`px-2.5 py-1.5 text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                          savedDivisionFilter === val
                            ? 'bg-[#A855F7] text-white'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {onOpenRiderVault && (
                    <button
                      type="button"
                      data-testid="career-setup-manage-vault-btn"
                      onClick={() => {
                        soundManager.playClick();
                        onOpenRiderVault();
                      }}
                      className="px-3 py-2 bg-[#1A2234] hover:bg-[#222D44] border border-[#A855F7]/70 text-[#D8B4FE] text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Manage / Import
                    </button>
                  )}
                </div>

                {/* Rider List or Empty State */}
                {savedCustomRiders.length === 0 ? (
                  <div className="p-8 border-2 border-dashed border-[#2C3B59] bg-[#0F1521] text-center space-y-3">
                    <p className="text-sm font-bold text-slate-200">
                      No saved custom riders yet
                    </p>
                    <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
                      Create a custom rider in any career slot and they are automatically backed up
                      here every time you upgrade—even if you later delete that career save.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setSetupMode('custom');
                        }}
                        className="px-3.5 py-2 bg-[#FFD700] text-[#121824] font-pixel text-[10px] cursor-pointer"
                      >
                        Create New Rider
                      </button>
                      {onOpenRiderVault && (
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            onOpenRiderVault();
                          }}
                          className="px-3.5 py-2 bg-[#1A2234] border border-[#00E5FF]/60 text-[#00E5FF] font-pixel text-[10px] cursor-pointer"
                        >
                          Import Backup JSON
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="max-h-[270px] overflow-y-auto cp-scrollbar border-2 border-[#2C3B59] bg-[#0F1521] divide-y divide-[#1E293B]">
                      {filteredSavedRiders.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-400">
                          No saved riders match your filter.
                        </div>
                      ) : (
                        filteredSavedRiders.map((rider) => {
                          const selected = effectiveSelectedSavedRider?.id === rider.id;
                          return (
                            <button
                              key={rider.id}
                              type="button"
                              data-testid={`saved-rider-option-${rider.id}`}
                              onClick={() => {
                                soundManager.playClick();
                                setSelectedSavedRiderId(rider.id);
                                setSavedRiderTeam('');
                              }}
                              className={`w-full px-3 py-2.5 text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                                selected
                                  ? 'bg-[#A855F7]/20 text-white'
                                  : 'hover:bg-[#1A2234] text-slate-200'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="w-3.5 h-3.5 rounded-full border border-white/50 shrink-0"
                                  style={{ backgroundColor: rider.skinTone || '#d6a47e' }}
                                />
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-white truncate">
                                    {getCountryFlag(rider.nationality)} {rider.name}
                                  </div>
                                  <div className="text-[11px] text-slate-400 truncate">
                                    <span>{rider.division === 'women' ? "Women's" : "Men's"}</span>
                                    <span aria-hidden="true"> · </span>
                                    <span>Age {rider.age}</span>
                                    <span aria-hidden="true"> · </span>
                                    <span>{rider.phenotype}</span>
                                    <span aria-hidden="true"> · </span>
                                    <span>
                                      {rider.lastTeam} ({rider.lastSeasonYear})
                                    </span>
                                  </div>
                                </div>
                              </div>
                              <div className="text-right shrink-0 tabular-nums">
                                <div className="font-pixel text-[11px] text-[#FFD700]">
                                  {rider.rating.toFixed(1)}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {rider.playerStats.criticalPower}W CP
                                </div>
                              </div>
                            </button>
                          );
                        })
                      )}
                    </div>

                    {/* Choose a fresh starting team from the rider's full division */}
                    {effectiveSelectedSavedRider && (
                      <div className="pt-1">
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <label
                            htmlFor="career-setup-saved-team-select"
                            className="text-[11px] text-slate-400 uppercase font-bold"
                          >
                            Starting Team (fresh 2026 calendar &amp; contract)
                          </label>
                          <button
                            type="button"
                            data-testid="career-setup-scout-saved-btn"
                            onClick={() => {
                              soundManager.playClick();
                              setScoutTeamName(previewCareer.currentTeam);
                            }}
                            className="px-2 py-0.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#00E5FF]/60 hover:border-[#00E5FF] text-[#00E5FF] text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                          >
                            <Binoculars className="w-3 h-3 shrink-0" />
                            <span>Scout Teams</span>
                          </button>
                        </div>
                        <select
                          id="career-setup-saved-team-select"
                          value={effectiveSavedRiderTeam ?? ''}
                          onChange={(e) => setSavedRiderTeam(e.target.value)}
                          className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#A855F7] text-white text-sm outline-none"
                        >
                          <option value="">
                            Auto-assign tier-matched team ({previewCareer.currentTeam})
                          </option>
                          {allSavedRiderTeams.map(([team, info]) => (
                            <option key={team} value={team}>
                              [Tier {info.tier}] {team} (Top {info.topNRidersCount ?? 4}:{' '}
                              {info.avgRating.toFixed(1)} · Full{' '}
                              {(info.fullRosterAvgRating ?? info.avgRating).toFixed(1)} · Aero -
                              {info.aeroBonus.toFixed(3)} m²)
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Bio, appearance, stats, and upgrades carry over. Contracts, XP bank, fatigue,
                      race history, and calendar start fresh. Upgrades in this career will keep this
                      same saved rider profile up to date in place.
                    </p>
                  </>
                )}
              </div>
            ) : setupMode === 'existing-pro' ? (
              <div className="space-y-3" data-testid="existing-pro-browser">
                {/* Search */}
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={proSearch}
                    onChange={(e) => setProSearch(e.target.value)}
                    placeholder="Search rider, team, or country..."
                    className="w-full pl-9 pr-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none"
                  />
                </div>

                {/* Tier + Archetype Chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                  {(['all', 1, 2, 3] as const).map((tierVal) => {
                    const active = proTierFilter === tierVal;
                    return (
                      <button
                        key={String(tierVal)}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setProTierFilter(tierVal);
                        }}
                        className={`px-2 py-1 border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#00E5FF] text-[#121824] border-[#7DF9FF]'
                            : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-slate-400'
                        }`}
                      >
                        {tierVal === 'all' ? 'All Tiers' : `Tier ${tierVal}`}
                      </button>
                    );
                  })}
                  <span className="text-slate-600 px-0.5">|</span>
                  {(
                    [
                      ['all', 'All Ages/Roles'],
                      ['u23', 'U23 Prospect (≤23)'],
                      ['domestique', 'Domestique (Rank 4+)'],
                      ['veteran', 'Veteran (32+)'],
                    ] as const
                  ).map(([val, label]) => {
                    const active = proArchetypeFilter === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setProArchetypeFilter(val);
                        }}
                        className={`px-2 py-1 border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#FFD700] text-[#121824] border-[#FFF3A0]'
                            : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-slate-400'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Phenotype Chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      setProPhenotypeFilter('all');
                    }}
                    className={`px-2 py-1 border cursor-pointer transition-colors ${
                      proPhenotypeFilter === 'all'
                        ? 'bg-[#A855F7] text-white border-[#D8B4FE]'
                        : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-slate-400'
                    }`}
                  >
                    All Phenotypes
                  </button>
                  {PHENOTYPES.map((p) => {
                    const active = proPhenotypeFilter === p;
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => {
                          soundManager.playClick();
                          setProPhenotypeFilter(p);
                        }}
                        className={`px-2 py-1 border cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#A855F7] text-white border-[#D8B4FE]'
                            : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:border-slate-400'
                        }`}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>

                {/* Count line */}
                <div className="flex items-center justify-between text-[10px] text-slate-400">
                  <span>
                    Showing <b className="text-white">{filteredPros.length}</b> of {proPreviewList.length} pros
                  </span>
                  <span>Sorted by rating</span>
                </div>

                {/* Scrollable Rider List */}
                <div className="max-h-[340px] overflow-y-auto cp-scrollbar border-2 border-[#2C3B59] bg-[#0F1521] divide-y divide-[#1E293B]">
                  {filteredPros.length === 0 ? (
                    <div className="p-6 text-center text-xs text-slate-400">
                      No riders match your filters. Try clearing search or chips.
                    </div>
                  ) : (
                    filteredPros.map((item) => {
                      const selected = effectiveSelectedProPreview?.id === item.id;
                      const pal = getTeamPalette(item.team, toTourDivision(division));
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            setSelectedProId(item.id);
                          }}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            selected
                              ? 'bg-[#00E5FF]/15 border-l-4 border-l-[#00E5FF]'
                              : 'hover:bg-[#1A2234]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-3.5 h-3.5 border border-white/80 shrink-0"
                              style={{ backgroundColor: pal.jersey }}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-white truncate">
                                {getCountryFlag(item.nationality)} {item.name}
                              </div>
                              <div className="text-[10px] text-slate-400 truncate">
                                {item.team}{' '}
                                <span className="text-[#00E5FF] font-bold">T{item.teamTier}</span>
                                {' · '}
                                <span>Age {item.age}</span>
                                {' · '}
                                <span>{item.phenotype}</span>
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 text-right">
                            <div className="text-[10px] text-slate-300 tabular-nums">
                              <span
                                className={`px-1 py-0.5 border font-bold ${
                                  item.teamRank === 1
                                    ? 'bg-[#FFD700]/15 border-[#FFD700]/60 text-[#FFD700]'
                                    : item.teamRank <= 3
                                      ? 'bg-[#00E5FF]/10 border-[#00E5FF]/50 text-[#00E5FF]'
                                      : 'bg-[#121824] border-[#2C3B59] text-slate-300'
                                }`}
                              >
                                #{item.teamRank}
                              </span>
                            </div>
                            <div className="font-pixel text-[11px] text-[#FFD700] tabular-nums w-12">
                              {item.rating.toFixed(1)}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-4">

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

            {/* Skin Tone */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] text-slate-400 uppercase font-bold">
                  Skin Tone
                </span>
                <span className="text-[11px] text-slate-200 font-bold">
                  {RIDER_SKIN_TONE_PRESETS.find((p) => p.hex.toLowerCase() === skinTone.toLowerCase())?.label ?? skinTone}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Skin tone selector">
                {RIDER_SKIN_TONE_PRESETS.map((preset) => {
                  const selected = preset.hex.toLowerCase() === skinTone.toLowerCase();
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`career-setup-skin-${preset.id}`}
                      title={preset.label}
                      aria-label={`Skin tone: ${preset.label}`}
                      aria-pressed={selected}
                      onClick={() => {
                        soundManager.playClick();
                        setSkinTone(preset.hex);
                      }}
                      className={`w-7 h-7 rounded-full cursor-pointer transition-transform ${
                        selected
                          ? 'ring-2 ring-[#FFD700] ring-offset-2 ring-offset-[#121824] scale-110'
                          : 'border border-white/25 hover:scale-105'
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    />
                  );
                })}
              </div>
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
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label
                  htmlFor="career-setup-custom-team-select"
                  className="text-[11px] text-slate-400 uppercase font-bold"
                >
                  Starting Team (optional — filtered to origin tier)
                </label>
                <button
                  type="button"
                  data-testid="career-setup-scout-custom-btn"
                  onClick={() => {
                    soundManager.playClick();
                    setScoutTeamName(previewCareer.currentTeam);
                  }}
                  className="px-2 py-0.5 bg-[#1A2234] hover:bg-[#222D44] border border-[#00E5FF]/60 hover:border-[#00E5FF] text-[#00E5FF] text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Binoculars className="w-3 h-3 shrink-0" />
                  <span>Scout Teams</span>
                </button>
              </div>
              <select
                id="career-setup-custom-team-select"
                value={effectiveSelectedTeam ?? ''}
                onChange={(e) => setSelectedTeam(e.target.value)}
                className="w-full px-3 py-2 bg-[#1A2234] border-2 border-[#2C3B59] focus:border-[#00E5FF] text-white text-sm outline-none"
              >
                <option value="">Auto-assign balanced team ({previewCareer.currentTeam})</option>
                {eligibleTeams.map(([team, info]) => (
                  <option key={team} value={team}>
                    [Tier {info.tier}] {team} (Top {info.topNRidersCount ?? 4}:{' '}
                    {info.avgRating.toFixed(1)} · Full{' '}
                    {(info.fullRosterAvgRating ?? info.avgRating).toFixed(1)} · Aero -
                    {info.aeroBonus.toFixed(3)} m²)
                  </option>
                ))}
              </select>
            </div>
              </div>
            )}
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
                      {getCountryFlag(previewCareer.nationality)} {previewCareer.playerName}
                    </div>
                    <div className="text-[11px] text-slate-300 truncate">
                      {previewCareer.currentTeam}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {!(setupMode === 'saved-custom' && !effectiveSelectedSavedRider) &&
                    !(setupMode === 'existing-pro' && !effectiveSelectedProPreview) && (
                      <button
                        type="button"
                        data-testid="career-setup-preview-scout-btn"
                        onClick={() => {
                          soundManager.playClick();
                          setScoutTeamName(previewCareer.currentTeam);
                        }}
                        className="px-2 py-1 bg-[#121824] hover:bg-[#222D44] border border-[#00E5FF]/65 hover:border-[#00E5FF] text-[#00E5FF] text-[10.5px] font-bold flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        title={`Scout ${previewCareer.currentTeam} roster`}
                      >
                        <Binoculars className="w-3 h-3 shrink-0" />
                        <span>Scout</span>
                      </button>
                    )}
                  <span className="px-2 py-0.5 bg-[#121824] border border-[#FFD700] font-pixel text-xs text-[#FFD700] shrink-0">
                    {previewDerived.rating.toFixed(1)} ★
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 mb-3 text-[10px] font-bold">
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#00E5FF]/60 text-[#00E5FF]">
                  TIER {previewCareer.currentTeamTier}
                </span>
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                  AGE {previewCareer.age}
                </span>
                <span className="px-1.5 py-0.5 bg-[#121824] border border-[#2C3B59] text-slate-300">
                  {previewCareer.phenotype.toUpperCase()}
                </span>
                {setupMode === 'existing-pro' && previewAeroCost.maxed && (
                  <span className="px-1.5 py-0.5 bg-emerald-500/15 border border-emerald-400/70 text-emerald-300">
                    Personal Aero: MAX
                  </span>
                )}
                {setupMode === 'existing-pro' && previewCareer.hallOfFameEligible && (
                  <span className="px-1.5 py-0.5 bg-[#FFD700]/15 border border-[#FFD700]/70 text-[#FFD700]">
                    Veteran Last Dance · HoF Eligible
                  </span>
                )}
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
                {setupMode === 'existing-pro' && effectiveSelectedProPreview && (
                  <div className="flex items-center justify-between gap-2 pb-1.5 mb-1 border-b border-[#2C3B59]">
                    <span className="text-slate-400">Team Standing</span>
                    <span className="text-[#FFD700] font-bold text-right">
                      #{effectiveSelectedProPreview.teamRank} of {effectiveSelectedProPreview.teamSize} ·{' '}
                      {formatRoleLabel(effectiveSelectedProPreview.startingRole)}
                    </span>
                  </div>
                )}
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
                    <Award className="w-3.5 h-3.5 text-[#FFD700]" />
                    {setupMode === 'custom' ? 'Healthy Weight Floor' : 'Weight / Height'}
                  </span>
                  <span className="text-slate-200 font-bold tabular-nums">
                    {setupMode === 'custom'
                      ? `${minHealthyKg} kg`
                      : `${previewCareer.playerStats.weightKg.toFixed(1)} kg · ${previewCareer.playerStats.heightCm} cm`}
                  </span>
                </div>
                {setupMode !== 'custom' && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Starting Reputation</span>
                    <span className="text-[#D8B4FE] font-bold tabular-nums">
                      {previewCareer.reputation}
                    </span>
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              data-testid="career-setup-confirm-btn"
              disabled={
                (setupMode === 'existing-pro' && !effectiveSelectedProPreview) ||
                (setupMode === 'saved-custom' && !effectiveSelectedSavedRider)
              }
              onClick={handleConfirm}
              className={`mt-4 w-full py-3 font-pixel text-xs font-bold border-2 shadow-[3px_3px_0px_#070B14] flex items-center justify-center gap-2 transition-colors ${
                (setupMode === 'existing-pro' && !effectiveSelectedProPreview) ||
                (setupMode === 'saved-custom' && !effectiveSelectedSavedRider)
                  ? 'bg-[#1A2234] text-slate-500 border-[#2C3B59] cursor-not-allowed'
                  : 'bg-[#FFD700] hover:bg-[#ffe13d] text-[#121824] border-[#FFF3A0] cursor-pointer'
              }`}
            >
              <Zap className="w-4 h-4" />
              {setupMode === 'existing-pro' && effectiveSelectedProPreview
                ? `TAKE OVER ${effectiveSelectedProPreview.name.split(' ')[0].toUpperCase()} & START 2026`
                : setupMode === 'saved-custom' && effectiveSelectedSavedRider
                  ? `START 2026 WITH ${effectiveSelectedSavedRider.name.split(' ')[0].toUpperCase()}`
                  : 'SIGN CONTRACT & START 2026'}
            </button>
          </div>
        </div>
      </div>

      {/* Team Scouting Popup Modal */}
      {scoutTeamName && (
        <CareerTeamScoutModal
          isOpen={true}
          onClose={() => setScoutTeamName(null)}
          title="SCOUT ELIGIBLE TEAMS"
          subtitle={
            setupMode === 'existing-pro'
              ? `Existing Pro Takeover · ${division === 'women' ? "Women's" : "Men's"} WorldTour`
              : setupMode === 'saved-custom'
                ? `${effectiveSelectedSavedRider?.name ?? 'Saved Rider'} · ${activePreviewDivision === 'women' ? "Women's" : "Men's"} WorldTour`
                : `${originMeta.title} · ${division === 'women' ? "Women's" : "Men's"} WorldTour`
          }
          teamName={scoutTeamName}
          onSelectTeam={setScoutTeamName}
          directory={scoutEligibleDirectory}
          liveRoster={activeSetupRoster}
          tourDiv={activeSetupTourDiv}
          seasonYear={2026}
          playerRiderId={setupMode === 'existing-pro' ? previewCareer.playerRiderId : ''}
          playerComparisonRow={setupPlayerComparisonRow}
          comparisonSubjectLabel={setupMode === 'existing-pro' ? 'Selected Pro' : 'Your Build'}
          scoutingTagLabel={
            setupMode === 'existing-pro' ? 'Scouting Pro Squad' : 'Scouting Eligible Team'
          }
          scoutingContextLine={
            scoutTeamName === previewCareer.currentTeam
              ? 'Currently previewed starting squad for 2026'
              : setupMode === 'existing-pro'
                ? 'Division squad comparison'
                : 'Eligible 2026 starting destination'
          }
          switcherOptionLabel={(entry) =>
            `[${entry.tierShortTag}] ${entry.teamName} (Top ${entry.topSquadSize}: ${entry.avgRating.toFixed(1)} · Full ${entry.fullRosterAvgRating.toFixed(1)})${
              entry.teamName === previewCareer.currentTeam ? ' · Previewed' : ''
            }`
          }
          primaryActionLabel={
            setupMode === 'custom'
              ? effectiveSelectedTeam === scoutTeamName
                ? 'Selected Starting Team'
                : `Select ${scoutTeamName}`
              : setupMode === 'saved-custom'
                ? effectiveSavedRiderTeam === scoutTeamName
                  ? 'Selected Starting Team'
                  : `Select ${scoutTeamName}`
                : undefined
          }
          primaryActionDisabled={
            (setupMode === 'custom' && effectiveSelectedTeam === scoutTeamName) ||
            (setupMode === 'saved-custom' && effectiveSavedRiderTeam === scoutTeamName)
          }
          onPrimaryAction={
            setupMode === 'custom'
              ? () => {
                  setSelectedTeam(scoutTeamName);
                  setScoutTeamName(null);
                }
              : setupMode === 'saved-custom'
                ? () => {
                    setSavedRiderTeam(scoutTeamName);
                    setScoutTeamName(null);
                  }
                : undefined
          }
        />
      )}
    </div>
  );
};
