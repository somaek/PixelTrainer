/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { TourDivision } from '../game/types.ts';
import { soundManager } from '../game/audio.ts';

export type NewRideMode = 'single-race' | 'stage-race' | 'training-ride';

interface NewRideModeModalProps {
  isOpen: boolean;
  tourDivision: TourDivision;
  onSelectMode: (mode: NewRideMode) => void;
  onBack: () => void;
}

export const NewRideModeModal: React.FC<NewRideModeModalProps> = ({
  isOpen,
  tourDivision,
  onSelectMode,
  onBack,
}) => {
  if (!isOpen) return null;

  const divisionLabel = tourDivision === 'womens' ? "Women's WorldTour" : "Men's WorldTour";

  return (
    <div
      data-testid="new-ride-mode-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/82 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="max-w-4xl w-full bg-[#121824] border-3 border-[#2C3B59] shadow-[6px_6px_0px_#070B14] relative z-10 my-auto overflow-hidden">
        <div className="racing-stripe-bar" />
        <div className="p-6">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-[#2C3B59] mb-5">
            <div>
              <div className="font-pixel text-xs text-[#00E5FF] uppercase tracking-widest">
                ★ NEW RIDE · {divisionLabel.toUpperCase()} ★
              </div>
              <h2 className="font-pixel text-[20px] sm:text-[22px] text-[#FFD700]">
                CHOOSE YOUR RIDE TYPE
              </h2>
            </div>

            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-xs py-1.5 px-3 bg-[#1A2234] hover:bg-[#25314B] text-slate-200 font-bold cursor-pointer whitespace-nowrap"
            >
              ← TITLE MENU
            </button>
          </div>

          {/* 3 Mode Option Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
            {/* Option 1: Single Race */}
            <button
              type="button"
              data-testid="mode-select-single-race"
              onClick={() => {
                soundManager.playClick();
                onSelectMode('single-race');
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#FF5500]/80 hover:border-[#FF5500] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFA040] border border-[#FF5500]/60 px-1.5 py-0.5 font-bold uppercase">
                    ONE-DAY / SINGLE STAGE
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🚩</span>
                </div>
                <h3 className="font-pixel text-lg text-[#FFA040] mb-1.5">
                  SINGLE RACE
                </h3>
                <p className="font-mono text-[13px] text-slate-300 leading-snug mb-3">
                  Race one GPX stage or classic course. Compete in Grand Tour, Rivals, Random Mix, or 5-rider Team Race format.
                </p>
                <div className="font-mono text-[11.5px] text-slate-200 bg-[#121824] border border-[#2C3B59] px-2.5 py-1.5 leading-snug">
                  Rider &amp; BLE → Course → Race Type → Team (if Team Race)
                </div>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#FFA040]">
                <span>SELECT SINGLE RACE</span>
                <span className="text-base font-bold">→</span>
              </div>
            </button>

            {/* Option 2: Stage Race */}
            <button
              type="button"
              data-testid="mode-select-stage-race"
              onClick={() => {
                soundManager.playClick();
                onSelectMode('stage-race');
              }}
              className="p-4 bg-gradient-to-b from-[#FFD700] via-[#FF8C00] to-[#FF5500] hover:from-[#FFE44D] hover:via-[#FFA01A] hover:to-[#FF6A1A] text-left border-3 border-[#FFE97F] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#FFD700] border border-[#070B14] px-1.5 py-0.5 font-bold uppercase">
                    🟡 GC · KOM · SPRINT
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform drop-shadow-[0_2px_2px_rgba(18,24,36,0.7)]">🏆</span>
                </div>
                <h3 className="font-pixel text-lg text-[#121824] mb-1.5">
                  STAGE RACE
                </h3>
                <p className="font-mono text-[13px] text-[#121824]/90 font-medium leading-snug mb-3">
                  Multi-stage WorldTour campaign with GC time bonuses, KOM &amp; Sprint jerseys, overnight recovery, and stage tactics.
                </p>
                <div className="font-mono text-[11.5px] text-[#121824] bg-[#FFD700]/45 border border-[#121824]/30 px-2.5 py-1.5 leading-snug">
                  Rider &amp; BLE → Stage Race → Team Select → Team Tactics
                </div>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#121824]/25 flex items-center justify-between font-pixel text-[11px] text-[#121824] font-bold">
                <span>SELECT STAGE RACE</span>
                <span className="text-base">→</span>
              </div>
            </button>

            {/* Option 3: Training Ride */}
            <button
              type="button"
              data-testid="mode-select-training-ride"
              onClick={() => {
                soundManager.playClick();
                onSelectMode('training-ride');
              }}
              className="p-4 bg-[#1A2234] hover:bg-[#222D44] text-left border-3 border-[#00E5FF]/75 hover:border-[#00E5FF] shadow-[4px_4px_0px_#070B14] hover:shadow-[2px_2px_0px_#070B14] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="font-pixel text-[10px] bg-[#121824] text-[#00E5FF] border border-[#00E5FF]/55 px-1.5 py-0.5 font-bold uppercase">
                    🤝 PACELINE · NO RESULTS
                  </span>
                  <span className="text-2xl group-hover:scale-110 transition-transform">🚴</span>
                </div>
                <h3 className="font-pixel text-lg text-[#00E5FF] mb-1.5">
                  TRAINING RIDE
                </h3>
                <p className="font-mono text-[13px] text-slate-300 leading-snug mb-3">
                  Non-competitive team group paceline with Warmup/Cooldown, Z2, Tempo, Threshold &amp; TTT orders plus adjustable 15s–2m pull turns.
                </p>
                <div className="font-mono text-[11.5px] text-slate-200 bg-[#121824] border border-[#2C3B59] px-2.5 py-1.5 leading-snug">
                  Rider &amp; BLE → Team Select (default 8 companions)
                </div>
              </div>
              <div className="mt-4 pt-2.5 border-t border-[#2C3B59] flex items-center justify-between font-pixel text-[11px] text-[#00E5FF]">
                <span>SELECT TRAINING RIDE</span>
                <span className="text-base font-bold">→</span>
              </div>
            </button>
          </div>

          {/* Footer Back Button */}
          <div className="flex items-center justify-between pt-3 border-t-2 border-[#2C3B59]">
            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onBack();
              }}
              className="pixel-btn text-sm py-2 px-4 bg-[#1A2234] hover:bg-[#25314B] text-slate-200 font-bold cursor-pointer whitespace-nowrap"
            >
              ← BACK TO TITLE
            </button>
            <span className="font-mono text-xs text-slate-400">
              Active Division: <b className="text-[#FFD700]">{divisionLabel}</b>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
