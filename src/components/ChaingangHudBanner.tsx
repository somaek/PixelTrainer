/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  CHAINGANG_INTENSITY_PRESETS,
} from '../game/chaingang.ts';
import {
  ChaingangIntensity,
  GroupChaingangState,
} from '../game/types.ts';

interface ChaingangHudBannerProps {
  chaingangState: GroupChaingangState;
  onChangeIntensity: (next: ChaingangIntensity) => void;
}

export const ChaingangHudBanner: React.FC<ChaingangHudBannerProps> = ({
  chaingangState,
  onChangeIntensity,
}) => {
  const { playerCue, smoothnessScore, intensity } = chaingangState;
  const roundedScore = Math.max(0, Math.min(100, Math.round(smoothnessScore)));

  const cueColorClass =
    playerCue.tone === 'urgent'
      ? 'text-amber-300 border-amber-400/50 bg-amber-950/55'
      : playerCue.tone === 'warning'
      ? 'text-rose-300 border-rose-400/50 bg-rose-950/55'
      : playerCue.tone === 'action'
      ? 'text-[#00E5FF] border-[#00E5FF]/50 bg-sky-950/55'
      : 'text-emerald-300 border-emerald-400/40 bg-emerald-950/45';

  const scoreColorClass =
    roundedScore >= 85
      ? 'text-emerald-300'
      : roundedScore >= 65
      ? 'text-[#FFD700]'
      : 'text-amber-300';

  return (
    <div
      data-testid="chaingang-hud-banner"
      className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 bg-slate-950/75 backdrop-blur-sm border border-white/15 rounded-lg px-2.5 py-1 text-slate-100 font-mono text-[11px] shadow-md whitespace-nowrap"
    >
      <span
        data-testid="chaingang-hud-cue"
        className={`px-2 py-0.5 rounded border font-bold tracking-wide ${cueColorClass}`}
      >
        {playerCue.text}
      </span>

      <span className="text-white/20">|</span>

      <div
        data-testid="chaingang-hud-smoothness"
        className="flex items-baseline gap-1 tabular-nums"
        title="Live Chaingang rotation smoothness score (0–100%)"
      >
        <span className="text-[10px] text-slate-400 uppercase tracking-wider">Smooth</span>
        <span className={`font-bold text-[12px] ${scoreColorClass}`}>
          {roundedScore}%
        </span>
      </div>

      <span className="text-white/20">|</span>

      <div
        data-testid="chaingang-hud-intensity-buttons"
        className="flex items-center gap-1"
      >
        {CHAINGANG_INTENSITY_PRESETS.map((preset) => {
          const active = intensity === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`chaingang-hud-intensity-${preset.id}`}
              aria-pressed={active}
              onClick={() => onChangeIntensity(preset.id)}
              title={`[${preset.shortcut}] ${preset.label}: ${preset.detailText}`}
              className={`px-1.5 py-0.5 rounded border text-[10.5px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#FFD700] border-[#FFE97F] text-[#121824]'
                  : 'bg-slate-900/75 border-white/15 text-slate-300 hover:border-[#00E5FF] hover:text-[#00E5FF]'
              }`}
            >
              [{preset.shortcut}] {preset.label === 'Tempo / Sweet Spot' ? 'Tempo' : preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
