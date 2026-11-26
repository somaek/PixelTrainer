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
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="max-w-4xl w-full pixel-box p-6 bg-[#fff8e7] relative z-10 shadow-2xl my-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-amber-950/30 mb-5">
          <div>
            <div className="font-pixel text-xs text-amber-800 uppercase tracking-widest">
              ★ NEW RIDE · {divisionLabel.toUpperCase()} ★
            </div>
            <h2 className="font-pixel text-[20px] sm:text-[22px] text-amber-950">
              CHOOSE YOUR RIDE TYPE
            </h2>
          </div>

          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onBack();
            }}
            className="pixel-btn text-xs py-1.5 px-3 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold cursor-pointer whitespace-nowrap"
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
            className="pixel-box p-4 bg-gradient-to-b from-emerald-500 to-emerald-600 hover:from-emerald-400 hover:to-emerald-500 text-left border-3 border-emerald-950 shadow-[4px_4px_0px_#064e3b] hover:shadow-[2px_2px_0px_#064e3b] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-amber-300 text-stone-950 border border-stone-950 px-1.5 py-0.5 font-bold uppercase">
                  ONE-DAY / SINGLE STAGE
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🚩</span>
              </div>
              <h3 className="font-pixel text-lg text-white drop-shadow-[1px_1px_0px_#064e3b] mb-1.5">
                SINGLE RACE
              </h3>
              <p className="font-mono text-[13px] text-emerald-50 leading-snug mb-3">
                Race one GPX stage or classic course. Compete in Grand Tour, Rivals, Random Mix, or 5-rider Team Race format.
              </p>
              <div className="font-mono text-[11.5px] text-emerald-100/95 bg-emerald-950/35 border border-emerald-300/30 px-2.5 py-1.5 leading-snug">
                Rider &amp; BLE → Course → Race Type → Team (if Team Race)
              </div>
            </div>
            <div className="mt-4 pt-2.5 border-t border-emerald-400/40 flex items-center justify-between font-pixel text-[11px] text-amber-200">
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
            className="pixel-box p-4 bg-gradient-to-b from-yellow-400 to-amber-500 hover:from-yellow-300 hover:to-amber-400 text-left border-3 border-amber-950 shadow-[4px_4px_0px_#451a03] hover:shadow-[2px_2px_0px_#451a03] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-amber-950 text-yellow-200 border border-amber-950 px-1.5 py-0.5 font-bold uppercase">
                  🟡 GC · KOM · SPRINT
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🏆</span>
              </div>
              <h3 className="font-pixel text-lg text-amber-950 mb-1.5">
                STAGE RACE
              </h3>
              <p className="font-mono text-[13px] text-amber-950/90 leading-snug mb-3">
                Multi-stage WorldTour campaign with GC time bonuses, KOM &amp; Sprint jerseys, overnight recovery, and stage tactics.
              </p>
              <div className="font-mono text-[11.5px] text-amber-950 bg-amber-200/70 border border-amber-950/30 px-2.5 py-1.5 leading-snug">
                Rider &amp; BLE → Stage Race → Team Select → Team Tactics
              </div>
            </div>
            <div className="mt-4 pt-2.5 border-t border-amber-950/20 flex items-center justify-between font-pixel text-[11px] text-amber-950 font-bold">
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
            className="pixel-box p-4 bg-gradient-to-b from-sky-500 to-sky-600 hover:from-sky-400 hover:to-sky-500 text-left border-3 border-sky-950 shadow-[4px_4px_0px_#082f49] hover:shadow-[2px_2px_0px_#082f49] hover:translate-x-[2px] hover:translate-y-[2px] transition-all cursor-pointer flex flex-col justify-between group"
          >
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="font-pixel text-[10px] bg-white text-sky-950 border border-sky-950 px-1.5 py-0.5 font-bold uppercase">
                  🤝 PACELINE · NO RESULTS
                </span>
                <span className="text-2xl group-hover:scale-110 transition-transform">🚴</span>
              </div>
              <h3 className="font-pixel text-lg text-white drop-shadow-[1px_1px_0px_#082f49] mb-1.5">
                TRAINING RIDE
              </h3>
              <p className="font-mono text-[13px] text-sky-50 leading-snug mb-3">
                Non-competitive team group paceline with Z2, Tempo, Threshold &amp; TTT orders plus adjustable 15s–2m pull turns.
              </p>
              <div className="font-mono text-[11.5px] text-sky-50 bg-sky-950/35 border border-sky-200/30 px-2.5 py-1.5 leading-snug">
                Rider &amp; BLE → Team Select (default 8 companions)
              </div>
            </div>
            <div className="mt-4 pt-2.5 border-t border-sky-300/40 flex items-center justify-between font-pixel text-[11px] text-amber-200">
              <span>SELECT TRAINING RIDE</span>
              <span className="text-base font-bold">→</span>
            </div>
          </button>
        </div>

        {/* Footer Back Button */}
        <div className="flex items-center justify-between pt-3 border-t-2 border-amber-950/30">
          <button
            type="button"
            onClick={() => {
              soundManager.playClick();
              onBack();
            }}
            className="pixel-btn text-sm py-2 px-4 bg-stone-200 hover:bg-stone-300 text-stone-900 font-bold cursor-pointer whitespace-nowrap"
          >
            ← BACK TO TITLE
          </button>
          <span className="font-mono text-xs text-stone-600">
            Active Division: <b className="text-amber-950">{divisionLabel}</b>
          </span>
        </div>
      </div>
    </div>
  );
};
