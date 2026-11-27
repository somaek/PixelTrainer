/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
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
import logoImg from '../assets/logo.png';

interface TitleHomeScreenProps {
  tourDivision: TourDivision;
  onChangeTourDivision: (division: TourDivision) => void;
  onOpenNewRide: () => void;
  onOpenSavedRides: () => void;
  savedEventsCount: number;
  hasUnsavedFitBackup?: boolean;
  onOpenRoutes: () => void;
  onOpenRiders: () => void;
  selectedPlayerRider: ProRiderDefinition;
  activeRoute: CourseRoute;
  userPowerProfile: UserPowerProfile;
  bleState: BluetoothTelemetryState;
  onOpenTrainerSetup: () => void;
}

export const TitleHomeScreen: React.FC<TitleHomeScreenProps> = ({
  tourDivision,
  onChangeTourDivision,
  onOpenNewRide,
  onOpenSavedRides,
  savedEventsCount,
  hasUnsavedFitBackup = false,
  onOpenRoutes,
  onOpenRiders,
  selectedPlayerRider,
  activeRoute,
  userPowerProfile,
  bleState,
  onOpenTrainerSetup,
}) => {
  const ratingInfo = calculateRiderRating(selectedPlayerRider);
  const proSprintWatts = calculateSprintPower(
    selectedPlayerRider.criticalPower,
    selectedPlayerRider.phenotype
  );
  const palette = getTeamPalette(selectedPlayerRider.team, tourDivision);
  const divisionRosterCount = getRosterForDivision(tourDivision).length;
  const divisionLabel = tourDivision === 'womens' ? "WOMEN'S WORLDTOUR" : "MEN'S WORLDTOUR";

  return (
    <div className="fixed inset-0 z-50 bg-[#121824] flex flex-col items-center justify-center p-3 sm:p-5 overflow-y-auto">
      {/* Subtle 16-bit starfield / pixel grid backdrop */}
      <div className="absolute inset-0 opacity-20 bg-[radial-gradient(#00E5FF_1px,transparent_1px)] [background-size:28px_28px] pointer-events-none" />

      {/* Main Retro Arcade Cabinet Frame */}
      <div className="max-w-5xl w-full bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] relative z-10 my-auto overflow-hidden">
        {/* Top 3-Band Racing Stripe (Cyan / Red / Gold) */}
        <div className="racing-stripe-bar" />

        <div className="p-3.5 sm:p-5 md:p-5">
          {/* Centerpiece Pixel-Art Logo Showcase */}
          <div className="text-center mb-3.5 relative">
            <h1 className="sr-only">Chasse Patate: World Tour Racing</h1>
            {/* Seamless #121824 showcase stage with subtle warm radial highlight behind logo */}
            <div className="relative mx-auto max-w-[460px] py-0.5 px-2 flex flex-col items-center">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-10 inset-y-3 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(255,215,0,0.14)_0%,rgba(0,229,255,0.06)_45%,rgba(18,24,36,0)_75%)]"
              />
              <img
                src={logoImg}
                alt="Chasse Patate: World Tour Racing"
                referrerPolicy="no-referrer"
                data-testid="title-brand-logo"
                className="pixelated relative z-10 w-full max-w-[320px] sm:max-w-[380px] md:max-w-[410px] h-auto object-contain select-none drop-shadow-[0_6px_12px_rgba(0,0,0,0.65)]"
              />
            </div>

            <p className="text-xs sm:text-[13px] font-mono text-slate-300 mt-1 max-w-2xl mx-auto leading-snug">
              Pair your Bluetooth Smart Trainer &amp; Heart Rate Monitor, scale your watts onto any WorldTour pro&apos;s power curve, and feel real GPX road incline, slipstream drafting, and cobble/gravel surface resistance.
            </p>

            {/* Men's Tour / Women's Tour Division Switcher */}
            <div className="mt-2.5 flex flex-col items-center gap-1">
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
              <div className="font-mono text-xs text-slate-400">
                Active Division: <b className="text-[#FFD700]">{divisionLabel}</b> ·{' '}
                <span className="text-[#00E5FF] font-semibold tabular-nums">{divisionRosterCount}</span> Pro Riders
              </div>
            </div>
          </div>

          {/* Subtle 16-bit Checkered Flag Divider */}
          <div className="checkered-divider opacity-45 mb-3.5" aria-hidden="true" />

          {/* 4 Main Action Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-3.5">
            {/* Button 1: NEW RIDE (Primary Warm Gold-to-Orange Hero CTA) */}
            <button
              type="button"
              data-testid="home-new-ride-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenNewRide();
              }}
              className="p-4 bg-gradient-to-b from-[#FFD700] via-[#FF8C00] to-[#FF5500] hover:from-[#FFE44D] hover:via-[#FFA01A] hover:to-[#FF6A1A] text-left border-3 border-[#FFE97F] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#070B14] px-1.5 py-0.5 font-bold uppercase">
                    ★ START RIDING
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🚩</span>
                </div>
                <h2 className="font-pixel text-lg text-[#121824] mb-1">
                  NEW RIDE
                </h2>
                <p className="font-mono text-[13px] text-[#121824]/90 font-medium leading-snug">
                  Start a Single Race, multi-stage Stage Race, or non-competitive Team Training Ride.
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#121824]/25 flex items-center justify-between font-pixel text-[11px] text-[#121824] font-bold">
                <span>CHOOSE MODE</span>
                <span className="text-base font-bold">→</span>
              </div>
            </button>

            {/* Button 2: CONTINUE SAVED RIDE */}
            <button
              type="button"
              data-testid="home-continue-saved-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenSavedRides();
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FFD700]/70 hover:border-[#FFD700] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#FFD700]/50 px-1.5 py-0.5 font-bold uppercase">
                    {savedEventsCount > 0
                      ? `💾 ${savedEventsCount} SAVED`
                      : hasUnsavedFitBackup
                      ? '💾 .FIT BACKUP'
                      : '💾 SAVED EVENTS'}
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">⏯️</span>
                </div>
                <h2 className="font-pixel text-lg text-[#FFD700] mb-1 leading-tight">
                  CONTINUE SAVED RIDE
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  {savedEventsCount > 0
                    ? `Resume ${savedEventsCount} saved stage race${savedEventsCount === 1 ? '' : 's'} or mid-ride event${savedEventsCount === 1 ? '' : 's'} right where you paused.`
                    : 'Open any saved Stage Races, Single Races, or Training Rides in progress.'}
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFD700] font-bold">
                <span>{savedEventsCount > 0 ? 'VIEW SAVED EVENTS' : 'SAVED EVENTS'}</span>
                <span className="text-base">→</span>
              </div>
            </button>

            {/* Button 3: ROUTES */}
            <button
              type="button"
              data-testid="home-routes-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRoutes();
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#00E5FF]/65 hover:border-[#00E5FF] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#00E5FF] border border-[#00E5FF]/50 px-1.5 py-0.5 font-bold uppercase">
                    🗺️ STAGES &amp; GPX
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🏔️</span>
                </div>
                <h2 className="font-pixel text-lg text-[#00E5FF] mb-1">
                  ROUTES
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  Load real GPX stages or browse the Pro Bike Races library, customize segment surfaces &amp; scenery.
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#00E5FF] font-bold">
                <span>VIEW / BUILD STAGES</span>
                <span className="text-base">→</span>
              </div>
            </button>

            {/* Button 4: PRO RIDERS */}
            <button
              type="button"
              data-testid="home-pro-riders-btn"
              onClick={() => {
                soundManager.playClick();
                onOpenRiders();
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FF5500]/75 hover:border-[#FF5500] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FF8C42] border border-[#FF5500]/55 px-1.5 py-0.5 font-bold uppercase">
                    🚴 {divisionRosterCount} PRO RIDERS
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🏆</span>
                </div>
                <h2 className="font-pixel text-lg text-[#FFA040] mb-1">
                  PRO RIDERS
                </h2>
                <p className="font-mono text-[13px] text-slate-300 leading-snug">
                  Browse the complete {tourDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour"} peloton roster, compare 5-minute compound ratings, and inspect phenotypes.
                </p>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFA040] font-bold">
                <span>EXPLORE ROSTER</span>
                <span className="text-base">→</span>
              </div>
            </button>
          </div>

          {/* Smart Trainer, HRM & Power Scaling Strip */}
          <div
            data-testid="title-trainer-strip"
            className="p-3 mb-3 border-2 border-[#00E5FF]/60 bg-[#1A2234] shadow-[3px_3px_0px_#070B14] flex flex-col md:flex-row items-start md:items-center justify-between gap-3 font-mono text-slate-100"
          >
            <div className="flex items-start sm:items-center gap-3 min-w-0">
              <span className="text-2xl shrink-0">📡</span>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-pixel text-xs text-[#FFD700]">
                    SMART TRAINER, HRM &amp; FTMS SIM MODE
                  </span>
                  <span className="font-pixel text-[10px] px-1.5 py-0.5 border font-bold bg-[#00E5FF] text-[#121824] border-[#00E5FF]">
                    PRO SCALING + SIM READY
                  </span>
                  {bleState.trainerStatus === 'connected' && (
                    <span className="text-[11px] bg-[#00E5FF]/20 text-[#00E5FF] px-1.5 py-0.5 border border-[#00E5FF] font-bold tabular-nums">
                      🚴 {bleState.trainerName} ({bleState.rawPowerWatts}W)
                    </span>
                  )}
                  {bleState.hrStatus === 'connected' && (
                    <span className="text-[11px] bg-[#E52521]/25 text-rose-200 px-1.5 py-0.5 border border-[#E52521] font-bold tabular-nums">
                      ❤️ {bleState.heartRateBpm ?? '--'} bpm
                    </span>
                  )}
                </div>
                <div className="text-[13px] text-slate-200 mt-0.5 tabular-nums">
                  Become <b className="text-[#FFD700]">{selectedPlayerRider.name}</b>: Your{' '}
                  <b className="text-[#00E5FF]">{userPowerProfile.userCpWatts}W CP</b> →{' '}
                  <b className="text-[#FFD700]">{selectedPlayerRider.criticalPower}W</b> · Your{' '}
                  <b className="text-[#00E5FF]">{userPowerProfile.userMaxSprintWatts}W Max</b> →{' '}
                  <b className="text-[#FFA040]">{proSprintWatts}W</b> ·{' '}
                  <span className="text-[#00E5FF]">SIM: Slope + Draft Wind + Surface Crr</span>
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
                className="pixel-btn text-xs font-pixel py-1.5 px-3 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer whitespace-nowrap"
              >
                ⚙️ PAIR BLE &amp; CP CURVE
              </button>
            </div>
          </div>

          {/* Current Active Selection Summary Footer Strip */}
          <div className="px-3 py-2.5 bg-[#1A2234] border-2 border-[#2C3B59] shadow-[2px_2px_0px_#070B14] flex flex-col md:flex-row items-center justify-between gap-2.5 text-sm font-mono">
            <div className="flex items-center gap-2.5 flex-shrink-0">
              <span className="text-base">{getCountryFlag(selectedPlayerRider.nationality)}</span>
              <span
                className="w-3.5 h-3.5 border border-white/60 flex-shrink-0"
                style={{ backgroundColor: palette.jersey }}
              />
              <div className="flex items-center flex-wrap gap-x-1.5 gap-y-1">
                <span className="font-bold text-white whitespace-nowrap">{selectedPlayerRider.name}</span>
                <span className="text-slate-400 text-[12px] whitespace-nowrap">({selectedPlayerRider.team})</span>
                <span className="inline-block whitespace-nowrap px-1.5 py-0.5 bg-[#FFD700] text-[#121824] font-pixel text-[11px] font-bold border border-[#070B14] tabular-nums">
                  ★ {ratingInfo.rating.toFixed(1)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-slate-300 text-[12px] min-w-0">
              <span className="font-semibold text-[#FFD700] flex-shrink-0">STAGE:</span>
              <span className="text-white truncate">{activeRoute.name}</span>
              <span className="text-slate-500 flex-shrink-0">·</span>
              <span className="font-bold text-[#00E5FF] tabular-nums flex-shrink-0">{activeRoute.totalDistanceKm}km</span>
              <span className="text-slate-400 tabular-nums flex-shrink-0">(+{activeRoute.totalAscentMeters}m)</span>
            </div>
          </div>
        </div>

        {/* Bottom 3-Band Racing Stripe */}
        <div className="racing-stripe-bar" />
      </div>
    </div>
  );
};
