/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Activity,
  Award,
  Bike,
  Bluetooth,
  BookOpen,
  Check,
  Cloud,
  CloudOff,
  Database,
  Flag,
  Globe,
  Map as MapIcon,
  Play,
  RefreshCw,
  Settings,
  Shield,
  Trophy,
  X,
} from 'lucide-react';
import {
  CloudSyncStatusState,
  GoogleAccountProfile,
  GoogleSignInButton,
} from './CloudSyncModal.tsx';
import { formatCloudStatusBadgeDisplay } from '../game/cloudAutoBackup.ts';
import {
  BluetoothTelemetryState,
  CourseRoute,
  TourDivision,
  UserPowerProfile,
} from '../game/types.ts';
import { ProRiderDefinition } from '../game/rosterData.ts';
import {
  calculateRiderRating,
  getCountryFlag,
  getProRiderSprintPower,
  getRosterForDivision,
  getTeamPalette,
} from '../game/roster.ts';
import { soundManager } from '../game/audio.ts';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_TIERS_ORDERED,
  type GraphicsPresetTier,
} from '../game/render3d/graphicsPresets.ts';
import logoImg from '../assets/logo.png';
import type {
  CareerSlotIndex,
  CareerSlotSummary,
} from '../career/careerStorage.ts';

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
  careerSlotSummaries?: Array<CareerSlotSummary | null>;
  onOpenCareerHub?: (slotIndex: CareerSlotIndex) => void;
  onStartNewCareerInSlot?: (slotIndex: CareerSlotIndex) => void;
  onDeleteCareerSlot?: (slotIndex: CareerSlotIndex) => void;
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
  onOpenSettings?: () => void;
  trainerHistoryCount: number;
  trainerHistoryWins: number;
  cloudUser?: GoogleAccountProfile | null;
  cloudSyncStatus?: CloudSyncStatusState;
  autoBackupEnabled?: boolean;
  lastCloudSyncedAt?: number | null;
  hasPendingLocalChanges?: boolean;
  showReconnectPrompt?: boolean;
  onDismissReconnectPrompt?: () => void;
  onGoogleSignIn?: () => void;
  onOpenCloudSync?: () => void;
  graphicsPreset?: GraphicsPresetTier;
  onChangeGraphicsPreset?: (tier: GraphicsPresetTier) => void;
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
  careerSlotSummaries,
  onOpenCareerHub,
  onStartNewCareerInSlot,
  onDeleteCareerSlot,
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
  onOpenSettings,
  trainerHistoryCount,
  trainerHistoryWins,
  cloudUser = null,
  cloudSyncStatus = 'signed-out',
  autoBackupEnabled = true,
  lastCloudSyncedAt = null,
  hasPendingLocalChanges = false,
  showReconnectPrompt = false,
  onDismissReconnectPrompt,
  onGoogleSignIn,
  onOpenCloudSync,
  graphicsPreset = 'high',
  onChangeGraphicsPreset,
}) => {
  const [confirmDeleteCareerIdx, setConfirmDeleteCareerIdx] = React.useState<number | null>(null);
  const [clockNowMs, setClockNowMs] = React.useState<number>(() => Date.now());
  React.useEffect(() => {
    if (!cloudUser || !autoBackupEnabled) return;
    setClockNowMs(Date.now());
    const id = window.setInterval(() => {
      setClockNowMs(Date.now());
    }, 30000);
    return () => window.clearInterval(id);
  }, [cloudUser, autoBackupEnabled, lastCloudSyncedAt]);

  const cloudBadge = React.useMemo(
    () =>
      formatCloudStatusBadgeDisplay({
        syncStatus: cloudSyncStatus,
        autoBackupEnabled,
        lastSyncedAt: lastCloudSyncedAt,
        hasPendingLocalChanges,
        userDisplayName: cloudUser?.displayName,
        nowMs: clockNowMs,
      }),
    [
      cloudSyncStatus,
      autoBackupEnabled,
      lastCloudSyncedAt,
      hasPendingLocalChanges,
      cloudUser?.displayName,
      clockNowMs,
    ]
  );

  const ratingInfo = calculateRiderRating(selectedPlayerRider, tourDivision);
  const proSprintWatts = getProRiderSprintPower(selectedPlayerRider);
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRosterCount = getRosterForDivision(tourDivision).length;
  const divisionLabel = tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR";
  const isTrainerConnected = bleState.trainerStatus === 'connected';
  const isHrConnected = bleState.hrStatus === 'connected';
  const hasSavedItems =
    savedEventsCount > 0 || hasUnsavedFitBackup || recentFitBackupsCount > 0;

  return (
    <div className="fixed inset-0 z-50 bg-[#121824] flex flex-col items-center p-2.5 sm:p-4 overflow-y-auto overscroll-contain cp-scrollbar">
      {/* Subtle 16-bit pixel grid backdrop */}
      <div className="absolute inset-0 opacity-20 bg-[radial-gradient(#00E5FF_1px,transparent_1px)] [background-size:28px_28px] pointer-events-none" />

      {/* Main Retro Arcade Cabinet Frame */}
      <div className="max-w-5xl w-full shrink-0 bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] relative z-10 my-auto overflow-x-hidden">
        <div className="racing-stripe-bar" />

        <div className="p-3 sm:p-4 relative">
          {/* Top Utility Bar: Graphics Preset (left) + Google Sign-In / How to Play / Privacy Policy (right) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-1.5 border-b border-[#2C3B59]/70">
            <div className="flex items-center gap-2">
              {onChangeGraphicsPreset && (
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400 font-bold whitespace-nowrap">
                    Graphics
                  </span>
                  <div
                    role="group"
                    aria-label="Graphics Preset"
                    data-testid="title-graphics-quality-group"
                    className="inline-flex border-2 border-[#2C3B59] bg-[#1A2234] p-0.5 shadow-[2px_2px_0px_#070B14]"
                  >
                    {GRAPHICS_PRESET_TIERS_ORDERED.map((tier) => {
                      const cfg = GRAPHICS_PRESETS[tier];
                      const active = graphicsPreset === tier;
                      return (
                        <button
                          key={tier}
                          type="button"
                          data-testid={`title-graphics-quality-${tier}`}
                          aria-pressed={active}
                          title={`${cfg.label}: ${cfg.description}`}
                          onClick={() => {
                            if (graphicsPreset !== tier) {
                              soundManager.playClick();
                              onChangeGraphicsPreset(tier);
                            }
                          }}
                          className={`px-2 py-0.5 font-mono text-[10px] font-bold cursor-pointer transition-colors whitespace-nowrap ${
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
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              {cloudSyncStatus !== 'offline-file' && (onGoogleSignIn || onOpenCloudSync) && (
                <>
                  {!cloudUser && onGoogleSignIn ? (
                    <GoogleSignInButton
                      onClick={onGoogleSignIn}
                      compact
                      testId="title-google-sign-in-btn"
                    />
                  ) : cloudUser && (onOpenCloudSync || onGoogleSignIn) ? (
                    <button
                      type="button"
                      data-testid="title-open-cloud-sync-btn"
                      title={cloudBadge.title}
                      onClick={() => {
                        soundManager.playClick();
                        if (cloudSyncStatus === 'needs-token' && onGoogleSignIn) {
                          onGoogleSignIn();
                        } else {
                          onOpenCloudSync?.();
                        }
                      }}
                      className={`px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700] tabular-nums ${
                        cloudBadge.tone === 'needs-token' || cloudBadge.tone === 'conflict'
                          ? 'border-[#FFD700] text-[#FFD700]'
                          : cloudBadge.tone === 'error'
                          ? 'border-rose-400/80 text-rose-200'
                          : cloudBadge.tone === 'syncing'
                          ? 'border-[#00E5FF]/80 text-cyan-200'
                          : cloudBadge.tone === 'paused'
                          ? 'border-[#2C3B59] text-slate-400 hover:text-slate-200'
                          : 'border-emerald-400/75 text-slate-200 hover:text-white'
                      }`}
                    >
                      {cloudBadge.tone === 'syncing' ? (
                        <RefreshCw
                          className="w-3.5 h-3.5 shrink-0 text-[#00E5FF] animate-spin"
                          aria-hidden="true"
                        />
                      ) : cloudBadge.tone === 'paused' ? (
                        <CloudOff
                          className="w-3.5 h-3.5 shrink-0 text-slate-400"
                          aria-hidden="true"
                        />
                      ) : cloudBadge.tone === 'synced' ? (
                        <Check
                          className="w-3.5 h-3.5 shrink-0 text-emerald-300"
                          aria-hidden="true"
                        />
                      ) : (
                        <Cloud
                          className={`w-3.5 h-3.5 shrink-0 ${
                            cloudBadge.tone === 'error'
                              ? 'text-rose-300'
                              : 'text-[#FFD700]'
                          }`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="max-w-[165px] truncate">
                        {cloudBadge.label}
                      </span>
                    </button>
                  ) : null}
                </>
              )}

              {onOpenSettings && (
                <button
                  type="button"
                  data-testid="title-open-settings-btn"
                  title="Open Display, Graphics, Audio & HUD Settings"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenSettings();
                  }}
                  className="px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FFD700] shadow-[2px_2px_0px_#070B14] text-slate-200 hover:text-white font-mono text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <Settings className="w-3.5 h-3.5 text-[#FFD700] shrink-0" aria-hidden="true" />
                  <span>Settings</span>
                </button>
              )}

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
                  className="px-2 py-1 text-slate-400 hover:text-[#00E5FF] font-mono text-[11px] underline underline-offset-2 flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <Shield className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Privacy Policy</span>
                </button>
              )}
            </div>
          </div>

          {showReconnectPrompt && cloudUser && (
            <div
              data-testid="title-drive-reconnect-banner"
              className="mb-2.5 bg-[#161E2E] border-2 border-[#FFD700]/75 px-3 py-2 flex flex-wrap items-center justify-between gap-2.5 font-mono text-xs"
            >
              <div className="flex items-center gap-2 text-slate-200 min-w-0">
                <Cloud className="w-4 h-4 text-[#FFD700] shrink-0" aria-hidden="true" />
                <span className="truncate sm:whitespace-normal">
                  {hasPendingLocalChanges
                    ? 'You have newer local saves waiting. Reconnect Google Drive to back them up automatically.'
                    : 'Your Google Drive backup session expired. Reconnect once to resume automatic backups.'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onGoogleSignIn && (
                  <button
                    type="button"
                    data-testid="title-drive-reconnect-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onGoogleSignIn();
                    }}
                    className="px-3 py-1 bg-[#FFD700] hover:bg-[#FFE44D] text-[#121824] border border-[#FFE97F] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    Reconnect Drive
                  </button>
                )}
                {onOpenCloudSync && (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onOpenCloudSync();
                    }}
                    className="px-2.5 py-1 bg-[#1A2234] hover:bg-[#222D44] text-slate-200 border border-[#2C3B59] cursor-pointer whitespace-nowrap"
                  >
                    Details
                  </button>
                )}
                {onDismissReconnectPrompt && (
                  <button
                    type="button"
                    aria-label="Dismiss reconnect notice"
                    onClick={() => {
                      soundManager.playClick();
                      onDismissReconnectPrompt();
                    }}
                    className="p-1 text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Centerpiece Pixel-Art Logo Showcase */}
          <div className="text-center mb-2.5 pt-0.5 relative">
            <h1 className="sr-only">Chasse Patate: World Tour Racing</h1>
            <div className="relative mx-auto max-w-[420px] py-0.5 px-2 flex flex-col items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-10 inset-y-2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(255,215,0,0.14)_0%,rgba(0,229,255,0.06)_45%,rgba(18,24,36,0)_75%)]"
              />
              <img
                src={logoImg}
                alt="Chasse Patate: World Tour Racing"
                referrerPolicy="no-referrer"
                data-testid="title-brand-logo"
                className="pixelated relative z-10 w-auto max-w-[280px] sm:max-w-[330px] max-h-24 sm:max-h-28 xl:max-h-36 object-contain select-none drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
              />
            </div>

            {/* Men's / Women's Tour Toggle + Training Ride Secondary Action */}
            <div className="mt-2 flex flex-col items-center gap-1.5">
              <div className="flex flex-wrap items-center justify-center gap-3">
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
                    className={`px-4 py-1.5 font-pixel text-xs md:text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      tourDivision === 'mens'
                        ? 'bg-gradient-to-b from-[#FFD700] to-[#FF8C00] text-[#121824] font-bold shadow-xs'
                        : 'bg-transparent text-slate-300 hover:text-[#FFD700] hover:bg-[#121824]'
                    }`}
                  >
                    MEN&apos;S TOUR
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
                    className={`px-4 py-1.5 font-pixel text-xs md:text-[13px] transition-colors cursor-pointer whitespace-nowrap ${
                      tourDivision === 'womens'
                        ? 'bg-[#00E5FF] text-[#121824] font-bold shadow-xs'
                        : 'bg-transparent text-slate-300 hover:text-[#00E5FF] hover:bg-[#121824]'
                    }`}
                  >
                    WOMEN&apos;S TOUR
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="home-training-ride-btn"
                  title="Non-competitive team paceline workout with adjustable pull rotations and effort zones"
                  onClick={() => {
                    soundManager.playClick();
                    onStartTrainingRide();
                  }}
                  className="px-3.5 py-2 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#00E5FF]/60 hover:border-[#00E5FF] shadow-[3px_3px_0px_#070B14] text-[#00E5FF] hover:text-white font-pixel text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#FFD700]"
                >
                  <Activity className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>TRAINING RIDE</span>
                  <span aria-hidden="true">→</span>
                </button>
              </div>

              <div className="flex items-center justify-center gap-2 font-mono text-xs text-slate-400">
                <span>
                  Active Division: <b className="text-[#FFD700]">{divisionLabel}</b> ·{' '}
                  <span className="text-[#00E5FF] font-semibold tabular-nums">
                    {divisionRosterCount}
                  </span>{' '}
                  Pro Riders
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
                    className={`border px-1.5 py-0.5 font-mono text-[10px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                      isCustomRosterActive
                        ? 'border-amber-400/70 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25'
                        : 'border-[#2C3B59] bg-[#1A2234]/80 text-slate-400 hover:text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    <Database className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span>DB</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="checkered-divider opacity-45 mb-2.5" aria-hidden="true" />

          {/* Primary 4 Ride Mode Cards (Unified Dark Navy Arcade Surfaces) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 mb-2.5">
            {/* 1. SINGLE RACE */}
            <button
              type="button"
              data-testid="home-single-race-btn"
              onClick={() => {
                soundManager.playClick();
                onStartSingleRace();
              }}
              className="h-full p-3 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FF8C00]/80 hover:border-[#FFA040] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14,0_0_18px_rgba(255,140,0,0.2)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFA040] border border-[#FF8C00]/55 px-1.5 py-0.5 font-bold uppercase whitespace-nowrap">
                    ONE-DAY CLASSIC
                  </span>
                  <Flag
                    className="w-4 h-4 text-[#FFA040]/85 group-hover:text-[#FFA040] shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
                <h2 className="font-pixel text-base sm:text-lg text-[#FFA040] mb-1 leading-tight">
                  SINGLE RACE
                </h2>
                <p className="font-mono text-xs text-slate-300 leading-snug">
                  Race any GPX stage or classic course — Team Race, World Champs, Nationals, or Elite field.
                </p>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFA040] font-bold">
                <span>PICK COURSE</span>
                <span className="text-base" aria-hidden="true">→</span>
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
              className="h-full p-3 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FFD700]/75 hover:border-[#FFD700] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14,0_0_18px_rgba(255,215,0,0.18)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#FFD700]/50 px-1.5 py-0.5 font-bold uppercase whitespace-nowrap">
                    MULTI-STAGE TOUR
                  </span>
                  <Trophy
                    className="w-4 h-4 text-[#FFD700]/85 group-hover:text-[#FFD700] shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
                <h2 className="font-pixel text-base sm:text-lg text-[#FFD700] mb-1 leading-tight">
                  STAGE RACE
                </h2>
                <p className="font-mono text-xs text-slate-300 leading-snug">
                  Build or load a multi-stage tour with GC, Sprint &amp; KOM jerseys, overnight fatigue, and customizable squads (default 4 riders/team).
                </p>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFD700] font-bold">
                <span>SELECT TOUR</span>
                <span className="text-base" aria-hidden="true">→</span>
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
              className="h-full p-3 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#00E5FF]/75 hover:border-[#00E5FF] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14,0_0_18px_rgba(0,229,255,0.18)] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#00E5FF] border border-[#00E5FF]/50 px-1.5 py-0.5 font-bold uppercase whitespace-nowrap">
                    {activeSeasonsCount > 0
                      ? `${activeSeasonsCount} ACTIVE SEASON${activeSeasonsCount === 1 ? '' : 'S'}`
                      : '9-EVENT CAMPAIGN'}
                  </span>
                  <Globe
                    className="w-4 h-4 text-[#00E5FF]/85 group-hover:text-[#00E5FF] shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
                <h2 className="font-pixel text-base sm:text-lg text-[#00E5FF] mb-1 leading-tight">
                  SEASON
                </h2>
                <p className="font-mono text-xs text-slate-300 leading-snug">
                  Lead an 18-team WorldTour season across 6 Classics, 2 Stage Races &amp; the Tour de France with points &amp; fatigue.
                </p>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#00E5FF] font-bold">
                <span>{activeSeasonsCount > 0 ? 'OPEN SEASON' : 'START SEASON'}</span>
                <span className="text-base" aria-hidden="true">→</span>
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
              className={`h-full p-3 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 shadow-[4px_4px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group ${
                hasSavedItems
                  ? 'border-emerald-400/75 hover:border-emerald-400 hover:shadow-[2px_2px_0px_#070B14,0_0_18px_rgba(52,211,153,0.18)]'
                  : 'border-[#3A4D73] hover:border-emerald-400/70 hover:shadow-[2px_2px_0px_#070B14,0_0_16px_rgba(52,211,153,0.14)]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span
                    className={`font-pixel text-[10px] bg-[#121824] border px-1.5 py-0.5 font-bold uppercase whitespace-nowrap ${
                      hasSavedItems
                        ? 'text-emerald-300 border-emerald-400/60'
                        : 'text-slate-300 border-[#3A4D73]'
                    }`}
                  >
                    {savedEventsCount > 0
                      ? `${savedEventsCount} SAVED`
                      : recentFitBackupsCount > 0
                      ? `${recentFitBackupsCount} FIT BACKUP${recentFitBackupsCount === 1 ? '' : 'S'}`
                      : hasUnsavedFitBackup
                      ? '.FIT BACKUP'
                      : 'SAVED EVENTS'}
                  </span>
                  <Play
                    className="w-4 h-4 text-emerald-300/85 group-hover:text-emerald-300 shrink-0 transition-colors"
                    aria-hidden="true"
                  />
                </div>
                <h2 className="font-pixel text-base sm:text-lg text-emerald-300 mb-1 leading-tight">
                  CONTINUE RIDE
                </h2>
                <p className="font-mono text-xs text-slate-300 leading-snug">
                  {savedEventsCount > 0
                    ? `Resume ${savedEventsCount} saved stage race${savedEventsCount === 1 ? '' : 's'} or mid-ride event${savedEventsCount === 1 ? '' : 's'}, or manage your recent .FIT backups.`
                    : recentFitBackupsCount > 0
                    ? `Access your ${recentFitBackupsCount} recent .FIT ride backup${recentFitBackupsCount === 1 ? '' : 's'} to download or upload to Intervals.icu.`
                    : 'Open saved Stage Races, Single Races, Training Rides, or access your 5 recent .FIT backups.'}
                </p>
              </div>
              <div className="mt-2.5 pt-2 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-emerald-300 font-bold">
                <span>
                  {savedEventsCount > 0
                    ? 'RESUME EVENT'
                    : recentFitBackupsCount > 0
                    ? 'VIEW FIT BACKUPS'
                    : 'VIEW SAVES'}
                </span>
                <span className="text-base" aria-hidden="true">→</span>
              </div>
            </button>
          </div>

          {/* 5. CAREER MODE (3-Slot RPG Progression Strip) */}
          {onStartNewCareerInSlot && onOpenCareerHub && (
            <div
              data-testid="home-career-strip"
              className="mt-2.5 mb-2.5 p-2.5 bg-[#1A2234] border-3 border-[#A855F7]/75 shadow-[4px_4px_0px_#070B14]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <div className="flex items-center gap-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#D8B4FE] border border-[#A855F7]/60 px-1.5 py-0.5 font-bold uppercase whitespace-nowrap">
                    RPG PRO CAREER
                  </span>
                  <h2 className="font-pixel text-sm sm:text-base text-[#D8B4FE] leading-tight">
                    CAREER MODE
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-slate-300">
                  Grow from Neo-Pro or take over an existing pro across evolving seasons, Z2 discipline, DS Trust &amp; contracts.
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2 font-mono">
                {([0, 1, 2] as CareerSlotIndex[]).map((slotIdx) => {
                  const summary = careerSlotSummaries?.[slotIdx] ?? null;
                  if (!summary) {
                    return (
                      <button
                        key={slotIdx}
                        type="button"
                        data-testid={`career-slot-new-${slotIdx}`}
                        onClick={() => {
                          soundManager.playClick();
                          onStartNewCareerInSlot(slotIdx);
                        }}
                        className="p-2 bg-[#121824] hover:bg-[#222D44] border-2 border-dashed border-[#3A4D73] hover:border-[#D8B4FE] text-left cursor-pointer transition-colors flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-pixel text-[10px] text-slate-400">
                            SLOT {slotIdx + 1} · EMPTY
                          </div>
                          <div className="text-xs font-bold text-[#D8B4FE] mt-0.5">
                            + Start New Career
                          </div>
                        </div>
                        <span className="text-base text-[#D8B4FE]" aria-hidden="true">→</span>
                      </button>
                    );
                  }

                  const confirming = confirmDeleteCareerIdx === slotIdx;
                  return (
                    <div
                      key={slotIdx}
                      data-testid={`career-slot-card-${slotIdx}`}
                      className="p-2 bg-[#121824] border-2 border-[#A855F7]/60 flex flex-col justify-between gap-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[10px] font-bold px-1 bg-[#1A2234] border border-[#2C3B59] text-[#00E5FF]">
                              {summary.division === 'women' ? 'W' : 'M'}
                            </span>
                            {summary.careerOriginMode === 'existing-pro' && (
                              <span className="text-[9px] font-bold px-1 bg-[#FFD700]/15 border border-[#FFD700]/70 text-[#FFD700]">
                                PRO
                              </span>
                            )}
                            <span className="text-xs font-bold text-white truncate">
                              {summary.playerName}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 truncate mt-0.5">
                            {summary.team} · T{summary.teamTier} · {summary.seasonYear}
                          </div>
                        </div>
                        <span className="px-1.5 py-0.5 bg-[#1A2234] border border-[#FFD700]/70 font-pixel text-[10px] text-[#FFD700] shrink-0">
                          {summary.rating.toFixed(1)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1.5">
                        <button
                          type="button"
                          data-testid={`career-slot-resume-${slotIdx}`}
                          onClick={() => {
                            soundManager.playClick();
                            setConfirmDeleteCareerIdx(null);
                            onOpenCareerHub(slotIdx);
                          }}
                          className="flex-1 py-1 bg-[#A855F7]/20 hover:bg-[#A855F7]/35 border border-[#D8B4FE]/70 text-[#E9D5FF] text-[10px] font-bold cursor-pointer"
                        >
                          {summary.retired ? 'HALL OF FAME' : 'RESUME →'}
                        </button>
                        {onDeleteCareerSlot && (
                          <button
                            type="button"
                            data-testid={`career-slot-delete-${slotIdx}`}
                            onClick={() => {
                              soundManager.playClick();
                              if (confirming) {
                                setConfirmDeleteCareerIdx(null);
                                onDeleteCareerSlot(slotIdx);
                              } else {
                                setConfirmDeleteCareerIdx(slotIdx);
                              }
                            }}
                            onBlur={() => {
                              if (confirming) setConfirmDeleteCareerIdx(null);
                            }}
                            className={`px-2 py-1 border text-[10px] font-bold cursor-pointer ${
                              confirming
                                ? 'bg-red-600 border-red-300 text-white'
                                : 'bg-[#1A2234] border-[#2C3B59] text-slate-400 hover:text-red-300 hover:border-red-400/60'
                            }`}
                          >
                            {confirming ? 'CONFIRM?' : 'DEL'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Secondary Utility Strip: Garage & Tools (Routes · Pro Riders · BLE & CP Curve · Race History) */}
          <div
            data-testid="title-utility-strip"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 font-mono"
          >
            {/* Routes / GPX Studio */}
            <button
              type="button"
              data-testid="home-routes-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRoutes();
              }}
              className="px-2.5 py-2 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#00E5FF] shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#00E5FF] flex items-center gap-1.5 whitespace-nowrap">
                  <MapIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>ROUTES &amp; GPX STUDIO</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {activeRoute.name} · {activeRoute.totalDistanceKm}km (+{activeRoute.totalAscentMeters}m)
                </div>
              </div>
              <span className="font-pixel text-xs text-[#00E5FF] shrink-0" aria-hidden="true">→</span>
            </button>

            {/* Pro Riders Roster */}
            <button
              type="button"
              data-testid="home-pro-riders-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRiders();
              }}
              className="px-2.5 py-2 bg-[#1A2234] hover:bg-[#222D44] border-2 border-[#2C3B59] hover:border-[#FF8C00] shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFA040] flex items-center gap-1.5 whitespace-nowrap">
                  <Bike className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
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
              <span className="font-pixel text-xs text-[#FFA040] shrink-0" aria-hidden="true">→</span>
            </button>

            {/* BLE & CP Curve Lab */}
            <button
              type="button"
              data-testid="title-open-trainer-setup-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenTrainerSetup();
              }}
              className={`px-2.5 py-2 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                isTrainerConnected
                  ? 'border-emerald-500/80 hover:border-emerald-400'
                  : 'border-[#00E5FF]/55 hover:border-[#FFD700]'
              }`}
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFD700] flex items-center gap-1.5 whitespace-nowrap">
                  <Bluetooth className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{isTrainerConnected ? 'TRAINER LIVE · BLE & CP' : 'BLE & CP CURVE LAB'}</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {isTrainerConnected
                    ? `${bleState.trainerName} (${bleState.rawPowerWatts}W)${isHrConnected ? ` · ${bleState.heartRateBpm ?? '--'} bpm` : ''}`
                    : `CP ${userPowerProfile.userCpWatts}W → ${selectedPlayerRider.criticalPower}W · Max ${userPowerProfile.userMaxSprintWatts}W → ${proSprintWatts}W`}
                </div>
              </div>
              <span className="font-pixel text-xs text-[#FFD700] shrink-0" aria-hidden="true">→</span>
            </button>

            {/* Trainer Race History & Palmares */}
            <button
              type="button"
              data-testid="home-race-history-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRaceHistory();
              }}
              className={`px-2.5 py-2 bg-[#1A2234] hover:bg-[#222D44] border-2 shadow-[2px_2px_0px_#070B14] text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                trainerHistoryCount > 0
                  ? 'border-[#FFD700]/65 hover:border-[#FFD700]'
                  : 'border-[#2C3B59] hover:border-[#FFD700]'
              }`}
            >
              <div className="min-w-0">
                <div className="font-pixel text-[11px] text-[#FFD700] flex items-center gap-1.5 whitespace-nowrap">
                  <Award className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>RACE HISTORY</span>
                </div>
                <div className="text-xs text-slate-300 truncate mt-0.5 tabular-nums">
                  {trainerHistoryCount > 0
                    ? `${trainerHistoryCount} Trainer Race${trainerHistoryCount === 1 ? '' : 's'} · ${trainerHistoryWins} Win${trainerHistoryWins === 1 ? '' : 's'}`
                    : 'Palmares, PRs & Trophy Cabinet'}
                </div>
              </div>
              <span className="font-pixel text-xs text-[#FFD700] shrink-0" aria-hidden="true">→</span>
            </button>
          </div>
        </div>

        <div className="racing-stripe-bar" />
      </div>
    </div>
  );
};
