/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BookOpen, Cloud, Shield } from 'lucide-react';
import {
  CloudSyncStatusState,
  GoogleAccountProfile,
  GoogleSignInButton,
} from './CloudSyncModal.tsx';
import {
  BluetoothTelemetryState,
  CourseRoute,
  TourDivision,
  UserPowerProfile,
} from '../game/types.ts';
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculateRiderRating,
  calculateSprintPower,
  getCountryFlag,
  getRosterForDivision,
  getTeamPalette,
} from '../game/roster.ts';
import { soundManager } from '../game/audio.ts';
import {
  GRAPHICS_QUALITY_PRESETS_3D,
  GRAPHICS_QUALITY_TIERS_ORDERED,
  type GraphicsQualityTier3D,
} from '../game/render3d/graphicsQuality3d.ts';
import logoImg from '../assets/logo.png';

interface TitleHomeScreenProps {
  tourDivision: TourDivision;
  onChangeTourDivision: (division: TourDivision) => void;
  onStartSingleRace: () => void;
  onStartStageRace: () => void;
  onStartSeason: () => void;
  onStartTrainingRide: () => void;
  onOpenSavedRides: () => void;
  savedEventsCount: number;
  activeSeasonsCount?: number;
  hasUnsavedFitBackup?: boolean;
  recentFitBackupsCount?: number;
  onOpenRoutes: () => void;
  onOpenRiders: () => void;
  onOpenRiderDatabase?: () => void;
  isCustomRosterActive?: boolean;
  selectedPlayerRider: ProRiderDefinition;
  activeRoute: CourseRoute;
  userPowerProfile: UserPowerProfile;
  bleState: BluetoothTelemetryState;
  onOpenTrainerSetup: () => void;
  onOpenRaceHistory: () => void;
  onOpenPlayerGuide?: () => void;
  onOpenPrivacyPolicy?: () => void;
  trainerHistoryCount: number;
  trainerHistoryWins: number;
  cloudUser?: GoogleAccountProfile | null;
  cloudSyncStatus?: CloudSyncStatusState;
  onGoogleSignIn?: () => void;
  onOpenCloudSync?: () => void;
  graphicsQualityTier?: GraphicsQualityTier3D;
  onChangeGraphicsQualityTier?: (tier: GraphicsQualityTier3D) => void;
}

export const TitleHomeScreen: React.FC<TitleHomeScreenProps> = ({
  tourDivision,
  onChangeTourDivision,
  onStartSingleRace,
  onStartStageRace,
  onStartSeason,
  onStartTrainingRide,
  onOpenSavedRides,
  savedEventsCount,
  activeSeasonsCount = 0,
  hasUnsavedFitBackup = false,
  recentFitBackupsCount = 0,
  onOpenRoutes,
  onOpenRiders,
  onOpenRiderDatabase,
  isCustomRosterActive = false,
  selectedPlayerRider,
  activeRoute,
  userPowerProfile,
  bleState,
  onOpenTrainerSetup,
  onOpenRaceHistory,
  onOpenPlayerGuide,
  onOpenPrivacyPolicy,
  trainerHistoryCount,
  trainerHistoryWins,
  cloudUser = null,
  cloudSyncStatus = 'signed-out',
  onGoogleSignIn,
  onOpenCloudSync,
  graphicsQualityTier = 'full',
  onChangeGraphicsQualityTier,
}) => {
  const ratingInfo = calculateRiderRating(selectedPlayerRider);
  const proSprintWatts = calculateSprintPower(
    selectedPlayerRider.criticalPower,
    selectedPlayerRider.phenotype
  );
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRosterCount = getRosterForDivision(tourDivision).length;
  const divisionLabel = tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR";
  const isTrainerConnected = bleState.trainerStatus === 'connected';
  const isHrConnected = bleState.hrStatus === 'connected';

  return (
    <div className="fixed inset-0 z-50 bg-[#121824] flex flex-col items-center justify-center p-3 sm:p-5 overflow-y-auto">
      {/* Subtle 16-bit pixel grid backdrop */}
      <div className="absolute inset-0 opacity-20 bg-[radial-gradient(#00E5FF_1px,transparent_1px)] [background-size:28px_28px] pointer-events-none" />

      {/* Main Retro Arcade Cabinet Frame */}
      <div className="max-w-5xl w-full bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] relative z-10 my-auto overflow-hidden">
        <div className="racing-stripe-bar" />

        <div className="p-3.5 sm:p-5 relative">
          {/* Top-left Graphics Quality selector */}
          {onChangeGraphicsQualityTier && (
            <div className="flex flex-wrap items-center gap-1.5 mb-2 sm:mb-0 sm:absolute sm:top-4 sm:left-4 z-20">
              <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400 font-bold">
                3D Quality
              </span>
              <div
                role="group"
                aria-label="3D Graphics Quality"
                data-testid="title-graphics-quality-group"
                className="inline-flex border-2 border-[#2C3B59] bg-[#1A2234] p-0.5 shadow-[2px_2px_0px_#070B14]"
              >
                {GRAPHICS_QUALITY_TIERS_ORDERED.map((tier) => {
                  const cfg = GRAPHICS_QUALITY_PRESETS_3D[tier];
                  const active = graphicsQualityTier === tier;
                  return (
                    <button
                      key={tier}
                      type="button"
                      data-testid={`title-graphics-quality-${tier}`}
                      aria-pressed={active}
                      title={`${cfg.label}: ${cfg.description}`}
                      onClick={() => {
                        if (graphicsQualityTier !== tier) {
                          soundManager.playClick();
                          onChangeGraphicsQualityTier(tier);
                        }
                      }}
                      className={`px-2 py-0.5 font-mono text-[10px] font-bold cursor-pointer transition-colors ${
                        active
                          ? 'bg-[#00E5FF] text-[#121824]'
                          : 'text-slate-300 hover:text-white hover:bg-[#243049]'
                      }`}
                    >
                      {cfg.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top-right compact Player Guide & Privacy Policy stack */}
          {(onOpenPlayerGuide || onOpenPrivacyPolicy) && (
            <div className="flex flex-col items-end gap-1.5 mb-2 sm:mb-0 sm:absolute sm:top-4 sm:right-4 z-20">
              {onOpenPlayerGuide && (
                <button
                  type="button"
                  data-testid="title-open-guide-btn"
                  title="Open the How to Play guide and keyboard shortcuts"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenPlayerGuide();
                  }}
                  className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#00E5FF] shadow-[2px_2px_0px_#070B14] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <BookOpen className="w-3.5 h-3.5 text-[#00E5FF] shrink-0" aria-hidden="true" />
                  <span>How to Play</span>
                </button>
              )}
              {onOpenPrivacyPolicy && (
                <button
                  type="button"
                  data-testid="title-open-privacy-btn"
                  title="Read the Chasse Patate Privacy Policy"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenPrivacyPolicy();
                  }}
                  className="px-2 py-0.5 text-slate-400 hover:text-[#00E5FF] font-mono text-[11px] underline underline-offset-2 flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <Shield className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Privacy Policy</span>
                </button>
              )}
            </div>
          )}

          {/* Centerpiece Pixel-Art Logo Showcase */}
          <div className="text-center mb-3 relative">
            <h1 className="sr-only">Chasse Patate: World Tour Racing</h1>
            <div className="relative mx-auto max-w-[440px] py-0.5 px-2 flex flex-col items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-10 inset-y-3 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(255,215,0,0.14)_0%,rgba(0,229,255,0.06)_45%,rgba(18,24,36,0)_75%)]"
              />
              <img
                src={logoImg}
                alt="Chasse Patate: World Tour Racing"
                referrerPolicy="no-referrer"
                data-testid="title-brand-logo"
                className="pixelated relative z-10 w-full max-w-[300px] sm:max-w-[360px] md:max-w-[390px] h-auto object-contain select-none drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
              />
            </div>

            <p className="text-xs sm:text-[13px] font-mono text-slate-300 mt-1 max-w-2xl mx-auto leading-snug">
              Pick a ride mode, choose your course and squad, then pair your Bluetooth Smart Trainer at the start line — or roll out in AI Simulation Mode.
            </p>

            {/* Men's Tour / Women's Tour Division Switcher + Left Training Ride button + Right Google Sign-In / Drive Sync */}
            <div className="mt-2.5 relative flex flex-col items-center gap-1">
              <div
                role="group"
                aria-label="Tour Division Toggle"
                className="inline-flex border-2 border-[#2C3B59] bg-[#1A2234] p-0.5 shadow-[3px_3px_0px_#070B14]"
              >
                <button
                  type="button"
                  data-testid="division-toggle-mens"
                  aria-pressed={tourDivision === 'mens'}
                  onClick={() => {
                    if (tourDivision !== 'mens') {
                      soundManager.playClick();
                      onChangeTourDivision('mens');
                    }
                  }}
                  className={`px-4 py-1.5 font-pixel text-xs md:text-[13px] transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                    tourDivision === 'mens'
                      ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] font-bold shadow-xs'
                      : 'bg-transparent text-slate-300 hover:text-[#FFD700] hover:bg-[#121824]'
                  }`}
                >
                  <span>🚴‍♂️</span>
                  <span>MEN&apos;S TOUR</span>
                </button>
                <button
                  type="button"
                  data-testid="division-toggle-womens"
                  aria-pressed={tourDivision === 'womens'}
                  onClick={() => {
                    if (tourDivision !== 'womens') {
                      soundManager.playClick();
                      onChangeTourDivision('womens');
                    }
                  }}
                  className={`px-4 py-1.5 font-pixel text-xs md:text-[13px] transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                    tourDivision === 'womens'
                      ? 'bg-[#00E5FF] text-[#121824] font-bold shadow-xs'
                      : 'bg-transparent text-slate-300 hover:text-[#00E5FF] hover:bg-[#121824]'
                  }`}
                >
                  <span>🚴‍♀️</span>
                  <span>WOMEN&apos;S TOUR</span>
                </button>
              </div>
              <div className="flex items-center justify-center gap-2 font-mono text-xs text-slate-400">
                <span>
                  Active Division: <b className="text-[#FFD700]">{divisionLabel}</b> ·{' '}
                  <span className="text-[#00E5FF] font-semibold tabular-nums">{divisionRosterCount}</span> Pro Riders
                  {isCustomRosterActive ? ' (Custom CSV)' : ''}
                </span>
                {onOpenRiderDatabase && (
                  <button
                    type="button"
                    data-testid="title-open-rider-db-btn"
                    title="Rider Database CSV Import/Export, Team Colors & Phenotype Guide"
                    onClick={() => {
                      soundManager.playClick();
                      onOpenRiderDatabase();
                    }}
                    className={`border px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer ${
                      isCustomRosterActive
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                        : 'border-[#2C3B59] bg-[#1A2234]/80 text-slate-400 hover:text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    🗄️ DB
                  </button>
                )}
              </div>

              {/* Left-aligned compact Training Ride button just above the checkered divider */}
              <div className="mt-2 md:mt-0 md:absolute md:left-0 md:bottom-0 flex items-center justify-start">
                <button
                  type="button"
                  data-testid="home-training-ride-btn"
                  title="Non-competitive team paceline workout with adjustable pull rotations and effort zones"
                  onClick={() => {
                    soundManager.playClick();
                    onStartTrainingRide();
                  }}
                  className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#00E5FF]/65 hover:border-[#00E5FF] shadow-[2px_2px_0px_#070B14] text-[#00E5FF] hover:text-white font-pixel text-[10px] sm:text-[11px] flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <span>🚴</span>
                  <span>TRAINING RIDE</span>
                </button>
              </div>

              {/* Right-aligned Google Sign-In / Drive Sync control just above the checkered divider */}
              {cloudSyncStatus !== 'offline-file' && (onGoogleSignIn || onOpenCloudSync) && (
                <div className="mt-2 md:mt-0 md:absolute md:right-0 md:bottom-0 flex items-center justify-end">
                  {!cloudUser && onGoogleSignIn ? (
                    <GoogleSignInButton
                      onClick={onGoogleSignIn}
                      compact
                      testId="title-google-sign-in-btn"
                    />
                  ) : cloudUser && onOpenCloudSync ? (
                    <button
                      type="button"
                      data-testid="title-open-cloud-sync-btn"
                      title="Manage Google Drive Cloud Save & Cross-Device Sync"
                      onClick={() => {
                        soundManager.playClick();
                        onOpenCloudSync();
                      }}
                      className={`px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                        cloudSyncStatus === 'conflict'
                          ? 'border-[#FFD700] text-[#FFD700]'
                          : cloudSyncStatus === 'synced'
                          ? 'border-emerald-400/75'
                          : 'border-[#2C3B59] hover:border-[#00E5FF]'
                      }`}
                    >
                      <Cloud
                        className={`w-3.5 h-3.5 shrink-0 ${
                          cloudSyncStatus === 'conflict'
                            ? 'text-[#FFD700]'
                            : cloudSyncStatus === 'synced'
                            ? 'text-emerald-300'
                            : 'text-[#00E5FF]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="max-w-[130px] truncate">
                        {cloudSyncStatus === 'syncing' || cloudSyncStatus === 'checking'
                          ? 'Syncing…'
                          : cloudSyncStatus === 'conflict'
                          ? 'Sync Conflict'
                          : cloudSyncStatus === 'needs-token'
                          ? 'Reconnect Drive'
                          : cloudUser.displayName?.split(' ')[0] || 'Drive Sync'}
                      </span>
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <div className="checkered-divider opacity-45 mb-3.5" aria-hidden="true" />

          {/* Primary 4 Ride Mode Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3.5">
            {/* 1. SINGLE RACE (Primary Hero CTA) */}
            <button
              type="button"
              data-testid="home-single-race-btn"
              onClick={() => {
                soundManager.playClick();
                onStartSingleRace();
              }}
              className="p-4 bg-gradient-to-b from-[#FFD700] via-[#FF8C00] to-[#FF5500] hover:from-[#FFE44D] hover:via-[#FFA01A] hover:to-[#FF6A1A] text-left border-3 border-[#FFE97F] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#070B14] px-1.5 py-0.5 font-bold uppercase">
                    ONE-DAY CLASSIC
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🚩</span>
                </div>
                <h2 className="font-pixel text-lg text-[#121824] mb-1">
                  SINGLE RACE
                </h2>
                <p className="font-mono text-[13px] text-[#121824]/90 font-medium leading-snug">
                  Race any GPX stage or classic course — Team Race, World Champs, Nationals, or Grand Tour field.
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#121824]/25 flex items-center justify-between font-pixel text-[11px] text-[#121824] font-bold">
                <span>PICK COURSE</span>
                <span className="text-base font-bold">→</span>
              </div>
            </button>

            {/* 2. STAGE RACE */}
            <button
              type="button"
              data-testid="home-stage-race-btn"
              onClick={() => {
                soundManager.playClick();
                onStartStageRace();
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FFD700]/70 hover:border-[#FFD700] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#FFD700]/50 px-1.5 py-0.5 font-bold uppercase">
                    MULTI-STAGE TOUR
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🏆</span>
                </div>
                <h2 className="font-pixel text-lg text-[#FFD700] mb-1">
                  STAGE RACE
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  Build or load a multi-stage tour with GC, Sprint &amp; KOM jerseys, overnight fatigue, and customizable squads (default 4 riders/team).
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFD700] font-bold">
                <span>SELECT TOUR</span>
                <span className="text-base">→</span>
              </div>
            </button>

            {/* 3. SEASON MODE */}
            <button
              type="button"
              data-testid="home-season-btn"
              onClick={() => {
                soundManager.playClick();
                onStartSeason();
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#00E5FF]/70 hover:border-[#00E5FF] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#00E5FF] border border-[#00E5FF]/50 px-1.5 py-0.5 font-bold uppercase">
                    {activeSeasonsCount > 0
                      ? `🗓️ ${activeSeasonsCount} ACTIVE SEASON${activeSeasonsCount === 1 ? '' : 'S'}`
                      : '9-EVENT CAMPAIGN'}
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🌍</span>
                </div>
                <h2 className="font-pixel text-lg text-[#00E5FF] mb-1">
                  SEASON
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  Lead an 18-team WorldTour season across 6 Classics, 2 Stage Races &amp; the Tour de France with points &amp; fatigue.
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#00E5FF] font-bold">
                <span>{activeSeasonsCount > 0 ? 'OPEN SEASON' : 'START SEASON'}</span>
                <span className="text-base">→</span>
              </div>
            </button>

            {/* 4. CONTINUE SAVED RIDE */}
            <button
              type="button"
              data-testid="home-continue-saved-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenSavedRides();
              }}
              className={`p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group ${
                savedEventsCount > 0 || hasUnsavedFitBackup || recentFitBackupsCount > 0
                  ? 'border-emerald-400/75 hover:border-emerald-400'
                  : 'border-[#3A4D73] hover:border-slate-300'
              }`}
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span
                    className={`font-pixel text-[10px] bg-[#121824] border px-1.5 py-0.5 font-bold uppercase ${
                      savedEventsCount > 0 || hasUnsavedFitBackup || recentFitBackupsCount > 0
                        ? 'text-emerald-300 border-emerald-400/60'
                        : 'text-slate-300 border-[#3A4D73]'
                    }`}
                  >
                    {savedEventsCount > 0
                      ? `💾 ${savedEventsCount} SAVED`
                      : recentFitBackupsCount > 0
                      ? `💾 ${recentFitBackupsCount} FIT BACKUP${recentFitBackupsCount === 1 ? '' : 'S'}`
                      : hasUnsavedFitBackup
                      ? '💾 .FIT BACKUP'
                      : '💾 SAVED EVENTS'}
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">⏯️</span>
                </div>
                <h2 className="font-pixel text-lg text-emerald-300 mb-1 leading-tight">
                  CONTINUE RIDE
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  {savedEventsCount > 0
                    ? `Resume ${savedEventsCount} saved stage race${savedEventsCount === 1 ? '' : 's'} or mid-ride event${savedEventsCount === 1 ? '' : 's'}, or manage your recent .FIT backups.`
                    : recentFitBackupsCount > 0
                    ? `Access your ${recentFitBackupsCount} recent .FIT ride backup${recentFitBackupsCount === 1 ? '' : 's'} to download or upload to Intervals.icu.`
                    : 'Open saved Stage Races, Single Races, Training Rides, or access your 5 recent .FIT backups.'}
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-emerald-300 font-bold">
                <span>
                  {savedEventsCount > 0
                    ? 'RESUME EVENT'
                    : recentFitBackupsCount > 0
                    ? 'VIEW FIT BACKUPS'
                    : 'VIEW SAVES'}
                </span>
                <span className="text-base">→</span>
              </div>
            </button>
          </div>

          {/* Secondary Utility Strip: Garage & Tools (Routes · Pro Riders · BLE & CP Curve · Race History) */}
          <div
            data-testid="title-utility-strip"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 font-mono"
          >
            {/* Routes / GPX Studio */}
            <button
              type="button"
              data-testid="home-routes-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRoutes();
              }}
              className="px-3 py-2.5 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#00E5FF] shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5">
                  <span>🗺️</span>
                  <span>ROUTES &amp; GPX STUDIO</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {activeRoute.name} · {activeRoute.totalDistanceKm}km (+{activeRoute.totalAscentMeters}m)
                </div>
              </div>
              <span className="font-pixel text-xs text-[#00E5FF] shrink-0">→</span>
            </button>

            {/* Pro Riders Roster */}
            <button
              type="button"
              data-testid="home-pro-riders-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRiders();
              }}
              className="px-3 py-2.5 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FF8C00] shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFA040] flex items-center gap-1.5">
                  <span>🚴</span>
                  <span>PRO RIDERS ({divisionRosterCount})</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 flex items-center gap-1.5 tabular-nums">
                  <span>{getCountryFlag(selectedPlayerRider.nationality)}</span>
                  <span
                    className="w-2.5 h-2.5 border border-white/60 shrink-0"
                    style={{ backgroundColor: palette.jersey }}
                  />
                  <span className="truncate text-white font-semibold">{selectedPlayerRider.name}</span>
                  <span className="text-[#FFD700] shrink-0">★{ratingInfo.rating.toFixed(1)}</span>
                </div>
              </div>
              <span className="font-pixel text-xs text-[#FFA040] shrink-0">→</span>
            </button>

            {/* BLE & CP Curve Lab */}
            <button
              type="button"
              data-testid="title-open-trainer-setup-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenTrainerSetup();
              }}
              className={`px-3 py-2.5 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                isTrainerConnected
                  ? 'border-emerald-500/80 hover:border-emerald-400'
                  : 'border-[#00E5FF]/55 hover:border-[#FFD700]'
              }`}
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFD700] flex items-center gap-1.5">
                  <span>📡</span>
                  <span>{isTrainerConnected ? 'TRAINER LIVE · BLE & CP' : 'BLE & CP CURVE LAB'}</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {isTrainerConnected
                    ? `${bleState.trainerName} (${bleState.rawPowerWatts}W)${isHrConnected ? ` · ${bleState.heartRateBpm ?? '--'} bpm` : ''}`
                    : `CP ${userPowerProfile.userCpWatts}W → ${selectedPlayerRider.criticalPower}W · Max ${userPowerProfile.userMaxSprintWatts}W → ${proSprintWatts}W`}
                </div>
              </div>
              <span className="font-pixel text-xs text-[#FFD700] shrink-0">→</span>
            </button>

            {/* Trainer Race History & Palmares */}
            <button
              type="button"
              data-testid="home-race-history-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRaceHistory();
              }}
              className={`px-3 py-2.5 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                trainerHistoryCount > 0
                  ? 'border-[#FFD700]/65 hover:border-[#FFD700]'
                  : 'border-[#2C3B59] hover:border-[#FFD700]'
              }`}
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFD700] flex items-center gap-1.5">
                  <span>🏆</span>
                  <span>RACE HISTORY</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {trainerHistoryCount > 0
                    ? `${trainerHistoryCount} Trainer Race${trainerHistoryCount === 1 ? '' : 's'} · ${trainerHistoryWins} Win${trainerHistoryWins === 1 ? '' : 's'}`
                    : 'Palmares, PRs & Trophy Cabinet'}
                </div>
              </div>
              <span className="font-pixel text-xs text-[#FFD700] shrink-0">→</span>
            </button>
          </div>
        </div>

        <div className="racing-stripe-bar" />
      </div>
    </div>
  );
};
