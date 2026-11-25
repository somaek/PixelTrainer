/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo } from 'react';
import { RiderState } from '../game/types.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import { getStageJobShortTag } from '../game/stageTactics.ts';

import {
  GROUP_RIDE_PULL_DURATION_SEC,
  formatGroupRidePullDuration,
} from '../game/groupRide.ts';

interface TeamControlSidebarProps {
  riders: RiderState[];
  teamRiders: RiderState[];
  activeRiderId: string;
  fallbackRealWatts?: number;
  pullDurationSec?: number;
  onSelectControlRider: (riderId: string) => void;
}

const ROLE_ORDER: Record<string, number> = {
  leader: 0,
  'secondary-leader': 1,
  'third-leader': 2,
  domestique: 3,
};

function formatRoleLabel(rider: RiderState): string {
  if (rider.teamRole === 'leader') {
    const tgt = (rider.teamTarget || 'gc').toUpperCase();
    return `L1·${tgt}`;
  }
  if (rider.teamRole === 'secondary-leader') {
    const tgt = (rider.teamTarget || 'gc').toUpperCase();
    return `L2·${tgt}`;
  }
  if (rider.teamRole === 'third-leader') {
    const tgt = (rider.teamTarget || 'kom').toUpperCase();
    return `L3·${tgt}`;
  }
  return 'DOM';
}

export const TeamControlSidebar: React.FC<TeamControlSidebarProps> = ({
  riders,
  teamRiders,
  activeRiderId,
  fallbackRealWatts = 0,
  pullDurationSec = GROUP_RIDE_PULL_DURATION_SEC,
  onSelectControlRider,
}) => {
  // Compute live race rank for every rider
  const rankMap = useMemo(() => {
    const sorted = [...riders].sort((a, b) => {
      if (a.hasFinished && b.hasFinished) {
        return (a.finishRank || 999) - (b.finishRank || 999);
      }
      if (a.hasFinished) return -1;
      if (b.hasFinished) return 1;
      return b.distance - a.distance;
    });
    const map = new Map<string, number>();
    sorted.forEach((r, idx) => map.set(r.id, idx + 1));
    return map;
  }, [riders]);

  // Deterministic squad sort: Player / L1 -> L2 -> L3 -> DOM sorted by bib
  const orderedSquad = useMemo(() => {
    const base = teamRiders.length > 0 ? teamRiders : riders.filter((r) => r.isPlayer);
    return [...base].sort((a, b) => {
      if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
      const ra = ROLE_ORDER[a.teamRole || 'domestique'] ?? 3;
      const rb = ROLE_ORDER[b.teamRole || 'domestique'] ?? 3;
      if (ra !== rb) return ra - rb;
      return a.bib - b.bib;
    });
  }, [teamRiders, riders]);

  if (orderedSquad.length === 0) return null;

  const teamTitle = orderedSquad[0]?.team || 'WorldTour Squad';
  const isGroupRide = orderedSquad.some((r) => r.raceMode === 'group-ride');

  const useFourColumns = isGroupRide && orderedSquad.length > 6;
  const useThreeColumns = !useFourColumns && orderedSquad.length >= 3;

  return (
    <div
      data-testid="hud-teammates-grid"
      aria-label="Squad Teammates Panel"
      className={`absolute bottom-2 left-2.5 z-20 ${
        useFourColumns
          ? 'w-[375px] sm:w-[640px] lg:w-[700px]'
          : useThreeColumns
          ? 'w-[375px] sm:w-[600px] lg:w-[660px]'
          : 'w-[375px] sm:w-[468px] lg:w-[535px]'
      } bg-stone-950/92 border-2 border-stone-700 px-2 py-1.5 text-amber-50 font-mono shadow-lg select-none`}
    >
      <div className="flex items-center justify-between border-b border-stone-800 pb-1 mb-1">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="w-2.5 h-2.5 border border-white/70 shrink-0"
            style={{ backgroundColor: orderedSquad[0]?.jerseyColor || '#f59e0b' }}
          />
          <span className="text-xs font-bold uppercase tracking-wider text-amber-400 truncate">
            {isGroupRide ? `Group Ride · ${teamTitle}` : `Squad · ${teamTitle}`}
          </span>
        </div>
        <span className="text-[11px] text-stone-400 shrink-0">
          {isGroupRide
            ? orderedSquad.length === 1
              ? '1 RIDER · SOLO'
              : `${orderedSquad.length} RIDERS · ${formatGroupRidePullDuration(pullDurationSec)} PULLS`
            : `${orderedSquad.length} ${orderedSquad.length === 1 ? 'RIDER' : 'RIDERS'}`}
        </span>
      </div>

      {/* Teammates Grid Underneath the Road (scrollable when >12 riders so tall custom squads never climb onto canvas) */}
      <div
        className={`grid ${
          useFourColumns
            ? 'grid-cols-2 sm:grid-cols-4 gap-1'
            : useThreeColumns
            ? 'grid-cols-2 sm:grid-cols-3 gap-1.5'
            : 'grid-cols-2 gap-1.5'
        } ${isGroupRide && orderedSquad.length > 12 ? 'max-h-[168px] overflow-y-auto pr-0.5' : ''}`}
      >
        {orderedSquad.map((r) => {
          const isPlayerRider = r.isPlayer;
          const isTrainerRider = Boolean(r.isPlayer && r.isTrainerControlled);
          const isCameraFocused = r.id === activeRiderId;
          const rank = rankMap.get(r.id) ?? 1;
          const surname = getRiderLastName(r.name);
          const roleText = formatRoleLabel(r);
          const jobTag = getStageJobShortTag(r.stageJob);

          const trainingPhaseLabel = r.hasFinished
            ? 'DONE'
            : r.pacelinePhase === 'pulling'
            ? 'PULL'
            : r.pacelinePhase === 'rotating-off'
            ? 'ROT'
            : 'DRAFT';

          const wPct = Math.max(
            0,
            Math.min(100, Math.round((r.wPrimeBal / Math.max(1, r.wPrimeMax)) * 100))
          );
          const gPct = Math.max(0, Math.min(100, Math.round(r.glycogenPercent)));

          return (
            <button
              key={r.id}
              data-phase={trainingPhaseLabel}
              type="button"
              data-testid={isPlayerRider ? 'teammate-card-player' : `teammate-card-${r.id}`}
              onClick={() => onSelectControlRider(r.id)}
              title={
                isTrainerRider
                  ? `${r.name} (You — controlled by Smart Trainer watts)`
                  : isPlayerRider
                  ? `${r.name} (Chosen rider — AI-controlled in Simulation Mode; click to focus camera)`
                  : `Click to focus camera on teammate ${r.name}`
              }
              className={`w-full px-1.5 ${useFourColumns ? 'py-0.5' : 'py-1'} text-left transition-colors cursor-pointer flex flex-col gap-0.5 border ${
                isPlayerRider
                  ? 'bg-amber-950/85 border-amber-400'
                  : isCameraFocused
                  ? 'bg-sky-950/80 border-sky-400'
                  : r.pacelinePhase === 'pulling' && isGroupRide
                  ? 'bg-emerald-950/60 hover:bg-emerald-900/60 border-emerald-500/80'
                  : 'bg-stone-900/90 hover:bg-stone-800/90 border-stone-700 hover:border-stone-500'
              }`}
            >
              {/* Row 1: Swatch + Surname + Paceline Phase (Group Ride) OR #Rank + Role (Race) */}
              <div className="flex items-center justify-between gap-1 leading-tight">
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className="w-2 h-2 border border-white/70 shrink-0"
                    style={{ backgroundColor: r.jerseyColor }}
                  />
                  <span
                    className={`text-xs font-bold truncate ${
                      isPlayerRider ? 'text-amber-200' : 'text-stone-100'
                    }`}
                  >
                    {surname}
                  </span>
                  {!isGroupRide && (
                    <span className="text-[10px] text-stone-400 shrink-0">{roleText}</span>
                  )}
                </div>

                {isGroupRide ? (
                  <div className="flex items-center gap-1 shrink-0 tabular-nums">
                    <span className="text-[10px] text-stone-400">
                      {Math.round(r.power)}W
                    </span>
                    <span
                      className={`text-[10px] px-1 font-bold uppercase ${
                        r.pacelinePhase === 'pulling'
                          ? 'bg-emerald-500 text-stone-950'
                          : r.pacelinePhase === 'rotating-off'
                          ? 'bg-sky-700 text-white'
                          : isPlayerRider
                          ? 'bg-amber-400 text-stone-950'
                          : 'text-stone-400'
                      }`}
                    >
                      {isTrainerRider ? 'YOU' : trainingPhaseLabel}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center gap-1 shrink-0 tabular-nums">
                    <span
                      className={`text-xs font-bold ${
                        rank === 1
                          ? 'text-amber-300'
                          : rank <= 5
                          ? 'text-emerald-300'
                          : 'text-stone-200'
                      }`}
                    >
                      #{rank}
                    </span>
                    {isPlayerRider ? (
                      <span className="text-[10px] bg-amber-400 text-stone-950 px-1 font-bold uppercase">
                        {isTrainerRider ? 'YOU' : jobTag || 'AI'}
                      </span>
                    ) : (
                      <span className="text-[10px] text-stone-400 uppercase">
                        {r.hasFinished
                          ? 'FIN'
                          : jobTag
                          ? jobTag
                          : r.targetRole === 'super-tuck'
                          ? 'tuck'
                          : r.targetRole}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Row 2: Trainer-controlled player shows Trainer Watts; AI riders (including Sim Mode chosen rider) show W' & Glycogen */}
              {isTrainerRider ? (
                <div className="flex items-center justify-between gap-1 text-[11px] text-amber-100/95 tabular-nums">
                  <span>
                    You <strong className="text-sky-300">{Math.round(r.realTrainerWatts ?? fallbackRealWatts)}W</strong> →{' '}
                    <strong className="text-amber-300">{Math.round(r.power)}W</strong>
                  </span>
                  <span className="text-stone-300">{Math.round(r.speed * 3.6)} km/h</span>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-1.5 items-center text-[10px] tabular-nums">
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-stone-400 shrink-0">W&apos;</span>
                    <div className="flex-1 h-1.5 bg-stone-800 border border-stone-700 overflow-hidden">
                      <div
                        className={`h-full ${
                          r.isBonked || wPct <= 20
                            ? 'bg-rose-500'
                            : wPct <= 50
                            ? 'bg-amber-400'
                            : 'bg-sky-400'
                        }`}
                        style={{ width: `${wPct}%` }}
                      />
                    </div>
                    <span className="w-7 text-right text-stone-200 font-bold shrink-0">
                      {wPct}%
                    </span>
                  </div>

                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-stone-400 shrink-0">G</span>
                    <div className="flex-1 h-1.5 bg-stone-800 border border-stone-700 overflow-hidden">
                      <div
                        className={`h-full ${
                          gPct <= 20
                            ? 'bg-rose-500'
                            : gPct <= 45
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                        }`}
                        style={{ width: `${gPct}%` }}
                      />
                    </div>
                    <span className="w-7 text-right text-stone-200 font-bold shrink-0">
                      {gPct}%
                    </span>
                  </div>
                </div>
              )}
            </button>
          );
        })}

        {orderedSquad.length === 1 && (
          <div className="px-2 py-1 border border-stone-800 bg-stone-900/50 text-[11px] text-stone-500 flex items-center">
            {isGroupRide
              ? 'Solo training spin · Switch Pace [1]–[4] anytime'
              : 'Solo entry · Pick Team / Stage mode for 4 AI teammates'}
          </div>
        )}
      </div>
    </div>
  );
};
