/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  BluetoothTelemetryState,
  CourseRoute,
  StageRaceSaveData,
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
import { formatTourTime } from '../game/stageRace.ts';

interface TitleHomeScreenProps {
  tourDivision: TourDivision;
  onChangeTourDivision: (division: TourDivision) => void;
  onStartNewRaceWizard: () => void;
  onOpenStageRaceEditor: () => void;
  onResumeSavedTour?: () => void;
  onClearSavedTour?: () => void;
  savedTour?: StageRaceSaveData | null;
  onOpenRoutes: () => void;
  onOpenRiders: () => void;
  selectedPlayerRider: ProRiderDefinition;
  activeRoute: CourseRoute;
  userPowerProfile: UserPowerProfile;
  bleState: BluetoothTelemetryState;
  onOpenTrainerSetup: () => void;
  onToggleTrainerEnabled?: () => void;
  recoverableFitRide?: {
    routeName: string;
    durationSeconds: number;
    distanceMeters: number;
    sampleCount: number;
  } | null;
  onDownloadRecoverableFit?: () => string | null;
  onDismissRecoverableFit?: () => void;
}

export const TitleHomeScreen: React.FC<TitleHomeScreenProps> = ({
  tourDivision,
  onChangeTourDivision,
  onStartNewRaceWizard,
  onOpenStageRaceEditor,
  onResumeSavedTour,
  onClearSavedTour,
  savedTour,
  onOpenRoutes,
  onOpenRiders,
  selectedPlayerRider,
  activeRoute,
  userPowerProfile,
  bleState,
  onOpenTrainerSetup,
  recoverableFitRide,
  onDownloadRecoverableFit,
  onDismissRecoverableFit,
}) => {
  const [recoveredFilename, setRecoveredFilename] = React.useState<string | null>(null);
  const ratingInfo = calculateRiderRating(selectedPlayerRider);
  const proSprintWatts = calculateSprintPower(
    selectedPlayerRider.criticalPower,
    selectedPlayerRider.phenotype
  );
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRosterCount = getRosterForDivision(tourDivision).length;
  const divisionLabel = tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR";

  const resumeInfo = React.useMemo(() => {
    if (!savedTour || savedTour.phase === 'completed') return null;
    const stageIdx = Math.min(
      Math.max(0, savedTour.currentStageIndex),
      savedTour.tour.stages.length - 1
    );
    const stage = savedTour.tour.stages[stageIdx];
    if (!stage) return null;
    const isMidStage = savedTour.phase === 'mid-stage' && Boolean(savedTour.midStageSnapshot);
    const playerSnap = savedTour.midStageSnapshot?.riders.find((r) => r.id === 'player');
    const kmDone = playerSnap ? (playerSnap.distance / 1000).toFixed(1) : '0.0';
    const stageTotalKm = stage.route?.totalDistanceKm ?? 0;
    const elapsed = savedTour.midStageSnapshot?.elapsedSeconds ?? 0;
    return {
      stageNumber: stage.stageNumber,
      totalStages: savedTour.tour.stages.length,
      stageName: stage.name,
      isMidStage,
      kmDone,
      stageTotalKm,
      elapsedText: formatTourTime(elapsed),
    };
  }, [savedTour]);

  return (
    <div className="fixed inset-0 z-50 bg-[#2b1810] flex flex-col items-center justify-center p-4 overflow-y-auto">
      {/* Background pixel motif pattern */}
      <div className="absolute inset-0 opacity-15 bg-[radial-gradient(#ffffff_2px,transparent_2px)] [background-size:24px_24px] pointer-events-none" />

      {/* Main Arcade Frame */}
      <div className="max-w-5xl w-full pixel-box p-5 md:p-7 bg-[#fff8e7] relative z-10 my-auto shadow-2xl">
        {/* Decorative Gold Header Trim */}
        <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 bg-amber-500 border-2 border-[#3d2314] px-5 py-0.5 text-xs font-pixel text-amber-950 font-bold uppercase tracking-widest shadow-md whitespace-nowrap">
          ★ VELO ARCADE SERIES ★
        </div>

        {/* Title Emblem Lockup */}
        <div className="text-center mt-2 mb-4">
          <div className="inline-block px-6 py-2.5 bg-blue-600 border-3 border-[#21130a] shadow-[5px_5px_0px_#21130a] mb-2 transform -rotate-1">
            <h1 className="font-pixel text-3xl md:text-5xl text-amber-300 drop-shadow-[3px_3px_0px_#000000] tracking-wider">
              VELOPIXEL
            </h1>
          </div>
          <div className="font-pixel text-sm md:text-base text-amber-950 tracking-widest uppercase">
            GRAND TOUR CYCLING SIMULATOR
          </div>
          <p className="text-sm font-mono text-stone-700 mt-1.5 max-w-2xl mx-auto">
            Pair your Bluetooth Smart Trainer &amp; Heart Rate Monitor, scale your watts onto any WorldTour pro&apos;s power curve, and feel real GPX road incline, slipstream drafting, and cobble/gravel surface resistance.
          </p>

          {/* Men's Tour / Women's Tour Division Switcher */}
          <div className="mt-3.5 flex flex-col items-center gap-1.5">
            <div
              role="group"
              aria-label="Tour Division Toggle"
              className="inline-flex border-2 border-amber-950 bg-amber-100 p-0.5 shadow-[3px_3px_0px_#451a03]"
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
                    ? 'bg-amber-950 text-amber-300 font-bold shadow-xs'
                    : 'bg-transparent text-amber-950 hover:bg-amber-200/80'
                }`}
              >
                <span>🚴‍♂️</span>
                <span>MEN'S TOUR</span>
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
                    ? 'bg-rose-800 text-amber-200 font-bold shadow-xs'
                    : 'bg-transparent text-amber-950 hover:bg-rose-100/90'
                }`}
              >
                <span>🚴‍♀️</span>
                <span>WOMEN'S TOUR</span>
              </button>
            </div>
            <div className="font-mono text-xs text-stone-600">
              Active Division: <b className="text-amber-950">{divisionLabel}</b> · {divisionRosterCount} Pro Riders · Separate Saved Stage Race Slot
            </div>
          </div>
        </div>

        {/* Active Saved Tour Resume Banner */}
        {savedTour && resumeInfo && onResumeSavedTour && (
          <div
            data-testid="saved-tour-banner"
            className={`pixel-box-sm p-3 mb-4 border-2 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-md ${
              tourDivision === 'womens'
                ? 'bg-gradient-to-r from-rose-100 via-amber-100 to-rose-50 border-rose-950'
                : 'bg-gradient-to-r from-yellow-200 via-amber-200 to-yellow-100 border-amber-950'
            }`}
          >
            <div className="flex items-center gap-3 text-left">
              <span className="text-2xl">{tourDivision === 'womens' ? '🟣' : '🟡'}</span>
              <div>
                <div className="font-pixel text-xs text-amber-950">
                  SAVED {tourDivision === 'womens' ? "WOMEN'S" : "MEN'S"} TOUR IN PROGRESS ·{' '}
                  {savedTour.tour.name.toUpperCase()}
                </div>
                <div className="font-mono text-sm text-stone-900 font-bold">
                  Stage {resumeInfo.stageNumber}/{resumeInfo.totalStages}: {resumeInfo.stageName}
                </div>
                <div className="font-mono text-xs text-stone-700 tabular-nums">
                  {resumeInfo.isMidStage
                    ? `Saved mid-race at ${resumeInfo.kmDone} / ${resumeInfo.stageTotalKm} km (${resumeInfo.elapsedText} elapsed)`
                    : `Ready at Stage ${resumeInfo.stageNumber} start line · Overnight recovery applied`}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {onClearSavedTour && (
                <button
                  type="button"
                  onClick={() => {
                    soundManager.playClick();
                    onClearSavedTour();
                  }}
                  className="pixel-btn text-xs py-1.5 px-2.5 bg-white hover:bg-red-100 text-red-800 border border-red-400 font-bold cursor-pointer whitespace-nowrap"
                >
                  Discard Save
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onResumeSavedTour();
                }}
                className="pixel-btn text-sm py-2 px-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow-sm whitespace-nowrap"
              >
                ▶ RESUME TOUR
              </button>
            </div>
          </div>
        )}

        {/* Recovered FIT Activity Backup Banner */}
        {recoverableFitRide && recoverableFitRide.sampleCount >= 2 && onDownloadRecoverableFit && (
          <div
            data-testid="fit-recovery-banner"
            className="pixel-box-sm px-3 py-2 mb-4 border-2 border-sky-900 bg-sky-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 font-mono text-sm"
          >
            <div className="min-w-0">
              <span className="font-pixel text-[11px] text-sky-950 mr-2">
                💾 UNSAVED .FIT RIDE FOUND
              </span>
              <span className="text-stone-800 text-[13px]">
                <b>{recoverableFitRide.routeName}</b> ·{' '}
                {(recoverableFitRide.distanceMeters / 1000).toFixed(2)} km ·{' '}
                {formatTourTime(recoverableFitRide.durationSeconds)} ({recoverableFitRide.sampleCount}s @ 1Hz)
              </span>
              {recoveredFilename && (
                <div
                  data-testid="recovery-fit-confirmation"
                  className="text-emerald-800 font-bold text-xs truncate mt-0.5"
                >
                  ✓ Saved {recoveredFilename}
                </div>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                data-testid="recovery-download-fit-btn"
                onClick={() => {
                  soundManager.playClick();
                  const name = onDownloadRecoverableFit();
                  if (name) setRecoveredFilename(name);
                }}
                className="pixel-btn text-xs py-1 px-2.5 bg-sky-700 hover:bg-sky-600 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                ⬇ DOWNLOAD .FIT
              </button>
              {onDismissRecoverableFit && (
                <button
                  type="button"
                  data-testid="recovery-dismiss-fit-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onDismissRecoverableFit();
                  }}
                  className="pixel-btn text-xs py-1 px-2 bg-white hover:bg-stone-200 text-stone-700 border border-stone-400 cursor-pointer whitespace-nowrap"
                >
                  Dismiss
                </button>
              )}
            </div>
          </div>
        )}

        {/* 4 Main Action Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 mb-5">
          {/* Card 1: SINGLE STAGE RACE */}
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onStartNewRaceWizard();
            }}
            className="pixel-box p-4 bg-gradient-to-b from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-left border-3 border-emerald-950 shadow-[4px_4px_0px_#064e3b] hover:shadow-[2px_2px_0px_#064e3b] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-amber-300 text-stone-950 border border-stone-950 px-1.5 py-0.5 font-bold uppercase">
                  ★ SINGLE STAGE
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🚩</span>
              </div>
              <h2 className="font-pixel text-lg text-white drop-shadow-[1px_1px_0px_#064e3b] mb-1">
                NEW RACE
              </h2>
              <p className="font-mono text-[13px] text-emerald-100 leading-snug">
                Pick a {tourDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour"} rider, choose a GPX stage, and dial in peloton conditions.
              </p>
            </div>
            <div className="mt-4 pt-2.5 border-t border-emerald-400/40 flex items-center justify-between font-pixel text-[11px] text-amber-200">
              <span>RACE WIZARD</span>
              <span className="text-base font-bold">→</span>
            </div>
          </button>

          {/* Card 2: STAGE RACE / TOUR */}
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onOpenStageRaceEditor();
            }}
            className="pixel-box p-4 bg-gradient-to-b from-yellow-400 to-amber-500 hover:from-yellow-300 hover:to-amber-400 text-left border-3 border-amber-950 shadow-[4px_4px_0px_#451a03] hover:shadow-[2px_2px_0px_#451a03] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-amber-950 text-yellow-200 border border-amber-950 px-1.5 py-0.5 font-bold uppercase">
                  🟡 GC · KOM · SPRINT
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🏆</span>
              </div>
              <h2 className="font-pixel text-lg text-amber-950 mb-1">
                STAGE RACE
              </h2>
              <p className="font-mono text-[13px] text-amber-950/90 leading-snug">
                Contest the 5-stage Tour de Gyeongnam 2026 🇰🇷, 6-stage CRO Race 🇭🇷, Tour de Kyushu, or 9-stage TDFF, pick your {tourDivision === 'womens' ? "Women's" : "Men's"} squad, and keep separate Tour saves.
              </p>
            </div>
            <div className="mt-4 pt-2.5 border-t border-amber-950/20 flex items-center justify-between font-pixel text-[11px] text-amber-950 font-bold">
              <span>STAGE RACE EDITOR</span>
              <span className="text-base">→</span>
            </div>
          </button>

          {/* Card 3: VIEW / BUILD ROUTES */}
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onOpenRoutes();
            }}
            className="pixel-box p-4 bg-gradient-to-b from-amber-100 to-amber-200 hover:from-amber-50 hover:to-amber-100 text-left border-3 border-amber-950 shadow-[4px_4px_0px_#451a03] hover:shadow-[2px_2px_0px_#451a03] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-amber-800 text-amber-100 border border-amber-950 px-1.5 py-0.5 font-bold uppercase">
                  🗺️ STAGES &amp; GPX
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🏔️</span>
              </div>
              <h2 className="font-pixel text-lg text-amber-950 mb-1">
                ROUTES
              </h2>
              <p className="font-mono text-[13px] text-stone-700 leading-snug">
                Load real GPX stages or browse the Pro Bike Races library, customize segment surfaces &amp; scenery.
              </p>
            </div>
            <div className="mt-4 pt-2.5 border-t border-amber-900/20 flex items-center justify-between font-pixel text-[11px] text-amber-900 font-bold">
              <span>VIEW / BUILD STAGES</span>
              <span className="text-base">→</span>
            </div>
          </button>

          {/* Card 4: VIEW RIDERS */}
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onOpenRiders();
            }}
            className="pixel-box p-4 bg-gradient-to-b from-sky-100 to-sky-200 hover:from-sky-50 hover:to-sky-100 text-left border-3 border-sky-950 shadow-[4px_4px_0px_#082f49] hover:shadow-[2px_2px_0px_#082f49] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-sky-800 text-sky-100 border border-sky-950 px-1.5 py-0.5 font-bold uppercase">
                  🚴 {divisionRosterCount} PRO RIDERS
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🏆</span>
              </div>
              <h2 className="font-pixel text-lg text-sky-950 mb-1">
                PRO RIDERS
              </h2>
              <p className="font-mono text-[13px] text-stone-700 leading-snug">
                Browse the complete {tourDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour"} peloton roster, compare 5-minute compound ratings, and inspect phenotypes.
              </p>
            </div>
            <div className="mt-4 pt-2.5 border-t border-sky-900/20 flex items-center justify-between font-pixel text-[11px] text-sky-900 font-bold">
              <span>EXPLORE ROSTER</span>
              <span className="text-base">→</span>
            </div>
          </button>
        </div>

        {/* Smart Trainer, HRM & Power Scaling Strip */}
        <div
          data-testid="title-trainer-strip"
          className="pixel-box-sm p-3 mb-3 border-2 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 font-mono bg-gradient-to-r from-emerald-950 via-stone-900 to-emerald-950 text-amber-50 border-emerald-500"
        >
          <div className="flex items-start sm:items-center gap-3 min-w-0">
            <span className="text-2xl shrink-0">📡</span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-pixel text-xs text-amber-300">
                  SMART TRAINER, HRM &amp; FTMS SIM MODE
                </span>
                <span className="font-pixel text-[10px] px-1.5 py-0.5 border font-bold bg-emerald-500 text-stone-950 border-emerald-200">
                  PRO SCALING + SIM READY
                </span>
                {bleState.trainerStatus === 'connected' && (
                  <span className="text-[11px] bg-sky-700 text-white px-1.5 py-0.5 border border-sky-300 font-bold tabular-nums">
                    🚴 {bleState.trainerName} ({bleState.rawPowerWatts}W)
                  </span>
                )}
                {bleState.hrStatus === 'connected' && (
                  <span className="text-[11px] bg-rose-700 text-white px-1.5 py-0.5 border border-rose-300 font-bold tabular-nums">
                    ❤️ {bleState.heartRateBpm ?? '--'} bpm
                  </span>
                )}
              </div>
              <div className="text-[13px] text-stone-200 mt-0.5 tabular-nums">
                Become <b className="text-amber-300">{selectedPlayerRider.name}</b>: Your{' '}
                <b className="text-sky-300">{userPowerProfile.userCpWatts}W CP</b> →{' '}
                <b className="text-amber-300">{selectedPlayerRider.criticalPower}W</b> · Your{' '}
                <b className="text-sky-300">{userPowerProfile.userMaxSprintWatts}W Max</b> →{' '}
                <b className="text-emerald-300">{proSprintWatts}W</b> ·{' '}
                <span className="text-emerald-300">SIM: Slope + Draft Wind + Surface Crr</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
            <button
              type="button"
              data-testid="title-open-trainer-setup-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenTrainerSetup();
              }}
              className="pixel-btn text-xs font-pixel py-1.5 px-3 bg-amber-400 hover:bg-amber-300 text-stone-950 font-bold border-2 border-amber-950 cursor-pointer whitespace-nowrap"
            >
              ⚙️ PAIR BLE &amp; CP CURVE
            </button>
          </div>
        </div>

        {/* Current Active Selection Summary Footer Strip */}
        <div className="pixel-box-sm p-3 bg-amber-100/90 border-2 border-amber-900/30 flex flex-col md:flex-row items-center justify-between gap-3 text-sm font-mono">
          <div className="flex items-center gap-3">
            <span className="text-base">{getCountryFlag(selectedPlayerRider.nationality)}</span>
            <span
              className="w-3.5 h-3.5 border border-black flex-shrink-0"
              style={{ backgroundColor: palette.jersey }}
            />
            <div>
              <span className="font-bold text-stone-900">{selectedPlayerRider.name}</span>
              <span className="text-stone-500 text-[13px] ml-1.5">({selectedPlayerRider.team})</span>
              <span className="ml-2 px-1.5 py-0.5 bg-amber-400 text-stone-950 font-pixel text-[11px] font-bold border border-amber-950">
                ★ {ratingInfo.rating.toFixed(1)}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 text-stone-700 text-[13px]">
            <span className="font-semibold text-amber-950">STAGE:</span>
            <span>{activeRoute.name}</span>
            <span className="text-stone-400">·</span>
            <span className="font-bold text-emerald-800">{activeRoute.totalDistanceKm}km</span>
            <span className="text-stone-500">(+{activeRoute.totalAscentMeters}m)</span>
          </div>
        </div>
      </div>
    </div>
  );
};
