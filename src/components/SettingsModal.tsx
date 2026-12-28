/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Activity, Monitor, Settings, ShieldCheck, Volume2, VolumeX, X } from 'lucide-react';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_TIERS_ORDERED,
  type GraphicsPresetTier,
} from '../game/render3d/graphicsPresets.ts';
import { soundManager } from '../game/audio.ts';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  smallScreenHud: boolean;
  onToggleSmallScreenHud: (next: boolean) => void;
  autoBrakeFeathering: boolean;
  onToggleAutoBrakeFeathering: (next: boolean) => void;
  graphicsPreset: GraphicsPresetTier;
  onChangeGraphicsPreset: (next: GraphicsPresetTier) => void;
  enhancedSceneryV1?: boolean;
  onToggleEnhancedSceneryV1?: (enabled: boolean) => void;
  enhancedSceneryV2?: boolean;
  onToggleEnhancedSceneryV2?: (enabled: boolean) => void;
  isMuted: boolean;
  onToggleMute: () => void;
  showFpsCounter: boolean;
  onToggleShowFpsCounter: (next: boolean) => void;
  isMidRide?: boolean;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  smallScreenHud,
  onToggleSmallScreenHud,
  autoBrakeFeathering,
  onToggleAutoBrakeFeathering,
  graphicsPreset,
  onChangeGraphicsPreset,
  enhancedSceneryV1 = true,
  onToggleEnhancedSceneryV1,
  enhancedSceneryV2 = true,
  onToggleEnhancedSceneryV2,
  isMuted,
  onToggleMute,
  showFpsCounter,
  onToggleShowFpsCounter,
  isMidRide = false,
}) => {
  if (!isOpen) return null;

  return (
    <div
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-[4px] flex items-center justify-center p-3 sm:p-4"
    >
      <div className="pixel-box-navy max-w-lg w-full max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="racing-stripe-bar" />

        <div className="p-4 sm:p-5 space-y-4 font-mono">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2 min-w-0">
              <Settings className="w-4 h-4 text-[#FFD700] shrink-0" aria-hidden="true" />
              <h2 className="font-pixel text-[15px] text-[#FFD700] tracking-wide truncate">
                SETTINGS
              </h2>
            </div>
            <button
              type="button"
              data-testid="settings-close-x-btn"
              aria-label="Close Settings"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="p-1.5 bg-[#1A2234] hover:bg-[#243049] border border-[#2C3B59] hover:border-[#00E5FF] text-slate-300 hover:text-white cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {/* 1. Display — Small Screen HUD Mode */}
          <div className="p-3 bg-[#0B0F1A] border border-[#2C3B59] space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-pixel text-[11.5px] text-[#00E5FF]">
                  <Monitor className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>SMALL SCREEN HUD</span>
                </div>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  Enlarges core speed, power, HR, cadence, grade, and gear numbers while collapsing
                  side panels into compact tap-to-expand strips.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={smallScreenHud}
                data-testid="settings-small-screen-toggle"
                onClick={() => {
                  soundManager.playClick();
                  onToggleSmallScreenHud(!smallScreenHud);
                }}
                className={`shrink-0 px-3 py-2 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                  smallScreenHud
                    ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                }`}
              >
                {smallScreenHud ? 'ON' : 'OFF'}
              </button>
            </div>
            <div className="text-[11px] text-slate-400 border-t border-white/8 pt-1.5">
              Saved on this device only. You can still tap any collapsed strip mid-ride to expand it.
            </div>
          </div>

          {/* 1B. Riding Feel — Auto Brake Feathering (Wheel-Hold Assist) */}
          <div className="p-3 bg-[#0B0F1A] border border-[#2C3B59] space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-pixel text-[11.5px] text-emerald-400">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>AUTO BRAKE FEATHERING</span>
                </div>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  Smoothly feathers the brakes when closing on a wheel ahead so you hold your spot
                  in the draft. Push harder or tap Left/Right to overtake.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoBrakeFeathering}
                data-testid="settings-auto-brake-feather-toggle"
                onClick={() => {
                  soundManager.playClick();
                  onToggleAutoBrakeFeathering(!autoBrakeFeathering);
                }}
                className={`shrink-0 px-3 py-2 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                  autoBrakeFeathering
                    ? 'bg-emerald-500 text-[#121824] border-[#070B14]'
                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                }`}
              >
                {autoBrakeFeathering ? 'ON' : 'OFF'}
              </button>
            </div>
            <div className="text-[11px] text-slate-400 border-t border-white/8 pt-1.5">
              Turn off if you feel boxed in too easily and prefer passing on smaller wattage bumps.
            </div>
          </div>

          {/* 2. Graphics Quality */}
          <div className="p-3 bg-[#0B0F1A] border border-[#2C3B59] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-pixel text-[11.5px] text-[#00E5FF]">GRAPHICS QUALITY</span>
              <span className="text-xs text-slate-300 tabular-nums">
                {GRAPHICS_PRESETS[graphicsPreset].label} ·{' '}
                {GRAPHICS_PRESETS[graphicsPreset].maxPixelRatio}x DPR
              </span>
            </div>
            <div
              role="group"
              aria-label="Graphics Quality"
              data-testid="settings-graphics-quality-group"
              className="grid grid-cols-4 gap-1.5"
            >
              {GRAPHICS_PRESET_TIERS_ORDERED.map((tier) => {
                const cfg = GRAPHICS_PRESETS[tier];
                const active = graphicsPreset === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    data-testid={`settings-graphics-quality-${tier}`}
                    aria-pressed={active}
                    title={cfg.description}
                    onClick={() => {
                      if (graphicsPreset !== tier) {
                        soundManager.playClick();
                        onChangeGraphicsPreset(tier);
                      }
                    }}
                    className={`px-1.5 py-2 text-[10.5px] font-mono font-bold border cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                        : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                    }`}
                  >
                    <div>{cfg.label.toUpperCase()}</div>
                    <div
                      className={`text-[9.5px] mt-0.5 ${
                        active ? 'text-[#121824]/80' : 'text-slate-400'
                      }`}
                    >
                      {cfg.shadowsEnabled ? `${cfg.shadowMapSize}px` : 'No Shadows'} ·{' '}
                      {cfg.maxPixelRatio}x
                    </div>
                  </button>
                );
              })}
            </div>
            {onToggleEnhancedSceneryV1 && (
              <div className="flex items-start justify-between gap-3 border-t border-white/10 pt-2.5 mt-2">
                <div className="min-w-0">
                  <div className="font-pixel text-[10.5px] text-emerald-300">
                    ENHANCED SCENERY V1
                  </div>
                  <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                    Broadleaf crown normals, OSM height fallbacks &amp; strict tree clearances (A/B
                    toggle)
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enhancedSceneryV1}
                  data-testid="settings-enhanced-scenery-v1-toggle"
                  onClick={() => {
                    soundManager.playClick();
                    onToggleEnhancedSceneryV1(!enhancedSceneryV1);
                  }}
                  className={`shrink-0 px-3 py-1.5 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                    enhancedSceneryV1
                      ? 'bg-emerald-500 text-[#121824] border-[#070B14]'
                      : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                  }`}
                >
                  {enhancedSceneryV1 ? 'ON' : 'OFF'}
                </button>
              </div>
            )}
            {onToggleEnhancedSceneryV2 && (
              <div className="flex items-start justify-between gap-3 border-t border-white/10 pt-2.5 mt-2">
                <div className="min-w-0">
                  <div className="font-pixel text-[10.5px] text-[#00E5FF]">
                    ENHANCED SCENERY V2
                  </div>
                  <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                    Slope-grounded plinths, metric window facades &amp; 40m tree LOD cross-fade (A/B
                    toggle)
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={enhancedSceneryV2}
                  data-testid="settings-enhanced-scenery-v2-toggle"
                  onClick={() => {
                    soundManager.playClick();
                    onToggleEnhancedSceneryV2(!enhancedSceneryV2);
                  }}
                  className={`shrink-0 px-3 py-1.5 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-[#FFD700] ${
                    enhancedSceneryV2
                      ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                      : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                  }`}
                >
                  {enhancedSceneryV2 ? 'ON' : 'OFF'}
                </button>
              </div>
            )}
          </div>

          {/* 3. Audio & Performance Overlays */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* Sound Effects */}
            <div className="p-3 bg-[#0B0F1A] border border-[#2C3B59] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-pixel text-[11px] text-[#FFD700]">
                  {isMuted ? (
                    <VolumeX className="w-3.5 h-3.5 text-rose-400 shrink-0" aria-hidden="true" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  )}
                  <span>SOUND</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {isMuted ? 'Effects muted' : 'Race audio on'}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!isMuted}
                data-testid="settings-sound-toggle"
                onClick={() => {
                  onToggleMute();
                }}
                className={`shrink-0 px-3 py-1.5 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap ${
                  !isMuted
                    ? 'bg-emerald-500 text-[#121824] border-[#070B14]'
                    : 'bg-[#1A2234] text-rose-300 border-rose-500/60 hover:bg-[#25314B]'
                }`}
              >
                {isMuted ? 'MUTED' : 'ON'}
              </button>
            </div>

            {/* FPS Counter */}
            <div className="p-3 bg-[#0B0F1A] border border-[#2C3B59] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 font-pixel text-[11px] text-[#FFD700]">
                  <Activity className="w-3.5 h-3.5 text-[#00E5FF] shrink-0" aria-hidden="true" />
                  <span>FPS COUNTER</span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  {showFpsCounter ? 'Visible in corner' : 'Hidden'}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={showFpsCounter}
                data-testid="settings-fps-toggle"
                onClick={() => {
                  soundManager.playClick();
                  onToggleShowFpsCounter(!showFpsCounter);
                }}
                className={`shrink-0 px-3 py-1.5 font-pixel text-[11px] font-bold border-2 cursor-pointer transition-colors whitespace-nowrap ${
                  showFpsCounter
                    ? 'bg-[#00E5FF] text-[#121824] border-[#070B14]'
                    : 'bg-[#1A2234] text-slate-300 border-[#2C3B59] hover:bg-[#25314B] hover:text-white'
                }`}
              >
                {showFpsCounter ? 'SHOW' : 'HIDE'}
              </button>
            </div>
          </div>

          {/* Footer Done CTA */}
          <div className="pt-1">
            <button
              type="button"
              data-testid="settings-done-btn"
              onClick={() => {
                soundManager.playClick();
                onClose();
              }}
              className="pixel-btn w-full bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel text-[13px] font-bold py-2.5 cursor-pointer"
            >
              {isMidRide ? 'BACK TO PAUSE MENU' : 'DONE'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
