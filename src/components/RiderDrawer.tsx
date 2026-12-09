/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  BannerCrossingRecord,
  FinishPointsType,
  KomCategory,
  RaceFinisher,
  RiderState,
  RiderTourStats,
} from '../game/types.ts';
import { mpsToKph } from '../game/physics.ts';
import { getCountryFlag } from '../game/roster.ts';
import {
  ActiveJerseyAssignment,
  STAGE_RACE_JERSEY_META,
  computeLiveVirtualTourStats,
  formatTimeGap,
  formatTourTime,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  getStageRaceJerseyTooltip,
} from '../game/stageRace.ts';
import { formatClockTimeGap } from '../game/raceTiming.ts';

interface RiderDrawerProps {
  riders: RiderState[];
  selectedRiderId: string;
  onSelectRider: (id: string) => void;
  isOpen: boolean;
  onClose: () => void;
  isStageRace?: boolean;
  stageNumber?: number;
  totalStages?: number;
  tourName?: string;
  tourStats?: Record<string, RiderTourStats>;
  bannerCrossings?: BannerCrossingRecord[];
  finishers?: RaceFinisher[];
  finishPointsType?: FinishPointsType;
  finishKomCategory?: KomCategory;
}

type DrawerTab = 'stage' | 'gc' | 'kom' | 'sprint';

export const RiderDrawer: React.FC<RiderDrawerProps> = ({
  riders,
  selectedRiderId,
  onSelectRider,
  isOpen,
  onClose,
  isStageRace = false,
  stageNumber,
  totalStages,
  tourName,
  tourStats,
  bannerCrossings = [],
  finishers = [],
  finishPointsType,
  finishKomCategory,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('stage');

  const virtualStats = useMemo(() => {
    if (!isStageRace || !tourStats) return [];
    return computeLiveVirtualTourStats(tourStats, riders, bannerCrossings, finishers, {
      finishPointsType,
      finishKomCategory,
    });
  }, [isStageRace, tourStats, riders, bannerCrossings, finishers, finishPointsType, finishKomCategory]);

  const gcStandings = useMemo(() => getSortedGcStandings(virtualStats), [virtualStats]);
  const komStandings = useMemo(() => getSortedKomStandings(virtualStats), [virtualStats]);
  const sprintStandings = useMemo(() => getSortedSprintStandings(virtualStats), [virtualStats]);

  const wornJerseyByRiderId = useMemo(() => {
    const map = new Map<string, ActiveJerseyAssignment>();
    for (const r of riders) {
      if (r.activeJersey) {
        map.set(r.id, {
          jersey: r.activeJersey,
          isDelegated: Boolean(r.activeJerseyDelegated),
        });
      }
    }
    return map;
  }, [riders]);

  if (!isOpen) return null;

  const renderJerseyDot = (riderId: string) => {
    const assignment = wornJerseyByRiderId.get(riderId);
    if (!assignment) return null;
    const meta = STAGE_RACE_JERSEY_META[assignment.jersey];
    const tooltip = getStageRaceJerseyTooltip(assignment.jersey, assignment.isDelegated);
    return (
      <span
        data-testid={`leaderboard-jersey-dot-${assignment.jersey}`}
        role="img"
        aria-label={tooltip}
        title={tooltip}
        className="inline-block w-2.5 h-2.5 rounded-full border flex-shrink-0"
        style={{
          backgroundColor: meta.color,
          borderColor: meta.strokeColor,
        }}
      />
    );
  };

  // Sort by distance descending for live stage position
  const sorted = [...riders].sort((a, b) => {
    if (a.hasFinished && b.hasFinished) {
      return (a.finishRank || 999) - (b.finishRank || 999);
    }
    if (a.hasFinished) return -1;
    if (b.hasFinished) return 1;
    return b.distance - a.distance;
  });
  const gcLeaderTime = gcStandings[0]?.netGcTimeSec ?? 0;
  const currentTab: DrawerTab = isStageRace && tourStats ? activeTab : 'stage';

  return (
    <div className="fixed inset-0 z-50 bg-[#070B14]/85 backdrop-blur-xs flex items-center justify-center p-3">
      <div className="pixel-box-navy w-full max-w-4xl overflow-hidden max-h-[85vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div className="p-4 flex-1 min-h-0 flex flex-col overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between border-b-2 border-[#2C3B59] pb-2 mb-2.5 flex-wrap gap-2 flex-shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-pixel text-[15px] text-[#FFD700]">
                {isStageRace
                  ? `🏆 ${tourName || 'STAGE RACE'} · STAGE ${stageNumber || 1}/${totalStages || 1} STANDINGS`
                  : '🏆 WORLDTOUR LEADERBOARD & PELOTON ROSTER'}
              </span>
              <span className="text-[13px] font-mono text-[#00E5FF]">({riders.length} Riders)</span>
            </div>
            <button
              onClick={onClose}
              className="pixel-btn bg-[#243049] hover:bg-[#2F3E5E] border-[#3A4D73] font-pixel text-[13px] px-2.5 py-1 text-slate-100 whitespace-nowrap cursor-pointer"
            >
              ✕ CLOSE
            </button>
          </div>

          {/* Stage Race Classification Tabs */}
          {isStageRace && tourStats && (
            <div className="flex items-center gap-1.5 mb-2.5 flex-wrap flex-shrink-0">
              {[
                { id: 'stage' as DrawerTab, label: '🏁 LIVE STAGE' },
                { id: 'gc' as DrawerTab, label: '🟡 GC (VIRTUAL LIVE)' },
                { id: 'kom' as DrawerTab, label: '🔴 KOM POLKA-DOT' },
                { id: 'sprint' as DrawerTab, label: '🟢 GREEN SPRINT' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`pixel-btn px-2.5 py-1 font-pixel text-[11px] border whitespace-nowrap cursor-pointer ${
                    currentTab === tab.id
                      ? tab.id === 'gc'
                        ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00] font-bold'
                        : tab.id === 'kom'
                        ? 'bg-[#E52521] text-white border-red-400'
                        : tab.id === 'sprint'
                        ? 'bg-emerald-600 text-white border-emerald-400'
                        : 'bg-[#00E5FF] text-[#121824] border-[#00E5FF] font-bold'
                      : 'bg-[#121824] hover:bg-[#243049] text-slate-300 border-[#2C3B59]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          {/* Table */}
          <div className="overflow-y-auto flex-1 font-mono text-[13px] border-2 border-[#2C3B59] bg-[#121824]">
            {currentTab === 'stage' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#0B0F1A] text-[#FFD700] border-b-2 border-[#2C3B59] text-left text-xs font-pixel">
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">BIB</th>
                    <th className="p-1.5">RIDER & TEAM</th>
                    <th className="p-1.5 text-center">RATING</th>
                    <th className="p-1.5">PHENOTYPE</th>
                    <th className="p-1.5">CP / SPRINT</th>
                    <th className="p-1.5">GAP</th>
                    <th className="p-1.5">POWER</th>
                    <th className="p-1.5">HARMONY</th>
                    <th className="p-1.5">W&apos; BAL</th>
                    <th className="p-1.5 text-right">ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((r, idx) => {
                    const isSelected = r.id === selectedRiderId;
                    const gapSeconds = r.liveTimeGapSec ?? 0;
                    const wPrimePercent = Math.round((r.wPrimeBal / r.wPrimeMax) * 100);
                    const spdKph = Math.round(mpsToKph(r.speed) * 10) / 10;
                    const riderHarmony = Math.round(r.harmony ?? 100);

                    return (
                      <tr
                        key={r.id}
                        className={`border-b border-[#2C3B59]/70 hover:bg-[#1E2940] transition-colors ${
                          r.isPlayer
                            ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                            : r.isUserTeam
                            ? 'bg-[#17283D] font-semibold'
                            : isSelected
                            ? 'bg-[#1E2E47]'
                            : idx % 2 === 0
                            ? 'bg-[#121824]'
                            : 'bg-[#161E2E]'
                        }`}
                      >
                        <td className="p-1.5 font-bold text-[#FFD700] tabular-nums">
                          {idx === 0 ? '🥇 1st' : idx === 1 ? '🥈 2nd' : idx === 2 ? '🥉 3rd' : `${idx + 1}th`}
                        </td>
                        <td className="p-1.5 text-slate-300 font-bold tabular-nums">#{r.bib}</td>
                        <td className="p-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[13px]">{getCountryFlag(r.nationality || '')}</span>
                            <span
                              className="inline-block w-3 h-3 rounded-none border border-white/40 shadow-xs flex-shrink-0"
                              style={{ backgroundColor: r.jerseyColor }}
                            />
                            {renderJerseyDot(r.id)}
                            <span className={`truncate max-w-[145px] ${r.isPlayer ? 'text-[#FFD700] font-black' : r.isUserTeam ? 'text-[#00E5FF] font-bold' : 'text-white'}`}>
                              {r.name}
                            </span>
                            {r.isPlayer && (
                              <span className="text-[10px] bg-[#FFD700] text-[#121824] px-1 py-0.2 font-pixel">
                                CTRL
                              </span>
                            )}
                            {!r.isPlayer && r.isUserTeam && (
                              <span className="text-[10px] bg-[#00E5FF]/20 text-[#00E5FF] border border-[#00E5FF]/70 px-1 py-0.2 font-pixel">
                                SQUAD
                              </span>
                            )}
                            {r.isRival && (
                              <span className="text-[10px] bg-[#E52521]/30 text-red-200 px-1 py-0.2 font-pixel border border-[#E52521]" title="Ability-Matched Rival">
                                ⚔️ RIVAL
                              </span>
                            )}
                          </div>
                          {r.team && (
                            <div className="text-[11px] text-slate-400 truncate max-w-[180px] pl-4">
                              {r.team}
                            </div>
                          )}
                        </td>
                        <td className="p-1.5 text-center tabular-nums">
                          {r.isPlayer ? (
                            <span className="text-[11px] bg-[#FFD700] text-[#121824] px-1.5 py-0.5 font-pixel shadow-xs">
                              ⭐ {r.rating ? r.rating.toFixed(1) : ''}
                            </span>
                          ) : r.isRival ? (
                            <span
                              className="text-[11px] bg-[#E52521]/30 text-red-200 border border-[#E52521] px-1 py-0.2 font-pixel inline-flex items-center gap-0.5 font-bold shadow-xs"
                              title="Matched Ability Rival"
                            >
                              ⚔️ {r.rating ? r.rating.toFixed(1) : ''}
                            </span>
                          ) : (
                            <span className="text-[11px] bg-[#0B0F1A] text-[#FFD700] border border-[#2C3B59] px-1 py-0.2 font-mono">
                              ★ {r.rating ? r.rating.toFixed(1) : ''}
                            </span>
                          )}
                        </td>
                        <td className="p-1.5 text-slate-200 text-xs">
                          <span className="bg-[#0B0F1A] border border-[#3A4D73] px-1.5 py-0.5 text-[11px] font-semibold text-slate-200">
                            {r.phenotype || r.archetype}
                          </span>
                        </td>
                        <td className="p-1.5 text-xs text-slate-200 tabular-nums">
                          <b className="text-white">{r.criticalPower}W</b> · <span className="text-emerald-400 font-bold">{r.maxSprintPower}W</span>
                        </td>
                        <td className="p-1.5 text-slate-300 font-semibold tabular-nums">
                          {idx === 0 ? 'LEADER' : r.hasFinished ? (r.finishDeltaText || 's.t.') : formatClockTimeGap(gapSeconds)}
                        </td>
                        <td className="p-1.5 font-bold text-[#00E5FF] tabular-nums">
                          {Math.round(r.power)}W ({spdKph} km/h)
                        </td>
                        <td className="p-1.5">
                          {r.targetRole === 'draft' || r.targetRole === 'recover' ? (
                            <span className="text-xs text-slate-300 flex items-center gap-1 font-semibold">
                              <span>🛡️</span>
                              <span>100%</span>
                              <span className="text-[10px] text-slate-400">(Sit-In)</span>
                            </span>
                          ) : riderHarmony >= 80 ? (
                            <span className="text-xs text-emerald-400 flex items-center gap-1 font-bold">
                              <span>🤝</span>
                              <span>{riderHarmony}%</span>
                              <span className="text-[10px] text-emerald-300">(Pulling)</span>
                            </span>
                          ) : riderHarmony >= 50 ? (
                            <span className="text-xs text-[#FFD700] flex items-center gap-1 font-bold">
                              <span>🚴</span>
                              <span>{riderHarmony}%</span>
                              <span className="text-[10px] text-amber-300">(Pulling)</span>
                            </span>
                          ) : (
                            <span className="text-xs text-red-400 flex items-center gap-1 font-black animate-pulse">
                              <span>😠</span>
                              <span>{riderHarmony}%</span>
                              <span className="text-[10px] text-red-300">(Unhappy)</span>
                            </span>
                          )}
                        </td>
                        <td className="p-1.5">
                          {r.isPlayer ? (
                            <span className="inline-block px-1.5 py-0.5 bg-emerald-600 text-white font-pixel text-[10px] border border-emerald-400">
                              TRAINER
                            </span>
                          ) : (
                            <>
                              <div className="w-16 bg-[#0B0F1A] h-2 border border-[#3A4D73] overflow-hidden">
                                <div
                                  className={`h-full ${
                                    wPrimePercent > 50
                                      ? 'bg-emerald-500'
                                      : wPrimePercent > 20
                                      ? 'bg-[#FFD700]'
                                      : 'bg-[#E52521]'
                                  }`}
                                  style={{ width: `${wPrimePercent}%` }}
                                />
                              </div>
                              <span className="text-[11px] text-slate-400 tabular-nums">{wPrimePercent}%</span>
                            </>
                          )}
                        </td>
                        <td className="p-1.5 text-right">
                          <button
                            onClick={() => {
                              onSelectRider(r.id);
                              onClose();
                            }}
                            className={`pixel-btn px-2 py-0.5 text-[11px] font-pixel whitespace-nowrap cursor-pointer ${
                              isSelected
                                ? 'bg-[#FFD700] text-[#121824] font-bold'
                                : 'bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73]'
                            }`}
                          >
                            {isSelected ? 'FOLLOWING' : 'VIEW'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {currentTab === 'gc' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#0B0F1A] text-[#FFD700] border-b-2 border-[#2C3B59] text-left text-xs font-pixel">
                    <th className="p-1.5">GC POS</th>
                    <th className="p-1.5">BIB</th>
                    <th className="p-1.5">RIDER & TEAM</th>
                    <th className="p-1.5 text-right">NET TIME</th>
                    <th className="p-1.5 text-right">BONUS</th>
                    <th className="p-1.5 text-right">GAP</th>
                    <th className="p-1.5 text-right">CAM</th>
                  </tr>
                </thead>
                <tbody>
                  {gcStandings.map((st, idx) => {
                    const gap = Math.max(0, st.netGcTimeSec - gcLeaderTime);
                    return (
                      <tr
                        key={st.riderId}
                        className={`border-b border-[#2C3B59]/70 ${
                          st.isPlayer
                            ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                            : idx === 0
                            ? 'bg-[#2B2514]'
                            : idx % 2 === 0
                            ? 'bg-[#121824]'
                            : 'bg-[#161E2E]'
                        }`}
                      >
                        <td className="p-1.5 font-bold text-[#FFD700]">
                          {idx === 0 ? '🟡 1st' : `${idx + 1}.`}
                        </td>
                        <td className="p-1.5 text-slate-400">#{st.bib}</td>
                        <td className="p-1.5">
                          <div className="flex items-center gap-1.5">
                            <span>{getCountryFlag(st.nationality)}</span>
                            <span
                              className="inline-block w-3 h-3 border border-white/40 flex-shrink-0"
                              style={{ backgroundColor: st.jerseyColor }}
                            />
                            {renderJerseyDot(st.riderId)}
                            <span className={st.isPlayer ? 'text-[#FFD700] font-black' : 'text-white'}>
                              {st.riderName}
                            </span>
                            {st.isPlayer && (
                              <span className="text-[10px] bg-[#FFD700] text-[#121824] px-1 font-pixel">YOU</span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 pl-5">{st.team}</div>
                        </td>
                        <td className="p-1.5 text-right font-bold text-white tabular-nums">{formatTourTime(st.netGcTimeSec)}</td>
                        <td className="p-1.5 text-right text-emerald-400 font-bold tabular-nums">
                          {st.bonusSeconds > 0 ? `-${st.bonusSeconds}s` : '—'}
                        </td>
                        <td className="p-1.5 text-right font-bold text-[#00E5FF] tabular-nums">
                          {idx === 0 ? 'LEADER' : formatTimeGap(gap)}
                        </td>
                        <td className="p-1.5 text-right">
                          <button
                            onClick={() => {
                              onSelectRider(st.riderId);
                              onClose();
                            }}
                            className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] whitespace-nowrap cursor-pointer"
                          >
                            VIEW
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            {currentTab === 'kom' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-[#3B0D14] text-red-100 border-b-2 border-[#E52521] text-left text-xs font-pixel">
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">BIB</th>
                    <th className="p-1.5">RIDER & TEAM</th>
                    <th className="p-1.5">PHENOTYPE</th>
                    <th className="p-1.5 text-right">KOM PTS</th>
                    <th className="p-1.5 text-right">CAM</th>
                  </tr>
                </thead>
                <tbody>
                  {komStandings.map((st, idx) => (
                    <tr
                      key={st.riderId}
                      className={`border-b border-[#2C3B59]/70 ${
                        st.isPlayer
                          ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                          : idx === 0 && st.komPoints > 0
                          ? 'bg-[#36161E]'
                          : idx % 2 === 0
                          ? 'bg-[#121824]'
                          : 'bg-[#161E2E]'
                      }`}
                    >
                      <td className="p-1.5 font-bold text-red-400">
                        {idx === 0 && st.komPoints > 0 ? '🔴 1st' : `${idx + 1}.`}
                      </td>
                      <td className="p-1.5 text-slate-400">#{st.bib}</td>
                      <td className="p-1.5">
                        <div className="flex items-center gap-1.5">
                          <span>{getCountryFlag(st.nationality)}</span>
                          <span
                            className="inline-block w-3 h-3 border border-white/40 flex-shrink-0"
                            style={{ backgroundColor: st.jerseyColor }}
                          />
                          {renderJerseyDot(st.riderId)}
                          <span className={st.isPlayer ? 'text-[#FFD700] font-black' : 'text-white'}>
                            {st.riderName}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 pl-5">{st.team}</div>
                      </td>
                      <td className="p-1.5 text-xs text-slate-300">{st.phenotype}</td>
                      <td className="p-1.5 text-right font-black text-red-400 tabular-nums">
                        {st.komPoints} pts
                      </td>
                      <td className="p-1.5 text-right">
                        <button
                          onClick={() => {
                            onSelectRider(st.riderId);
                            onClose();
                          }}
                          className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] whitespace-nowrap cursor-pointer"
                        >
                          VIEW
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {currentTab === 'sprint' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-emerald-950 text-emerald-100 border-b-2 border-emerald-500 text-left text-xs font-pixel">
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">BIB</th>
                    <th className="p-1.5">RIDER & TEAM</th>
                    <th className="p-1.5">PHENOTYPE</th>
                    <th className="p-1.5 text-right">SPRINT PTS</th>
                    <th className="p-1.5 text-right">CAM</th>
                  </tr>
                </thead>
                <tbody>
                  {sprintStandings.map((st, idx) => (
                    <tr
                      key={st.riderId}
                      className={`border-b border-[#2C3B59]/70 ${
                        st.isPlayer
                          ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                          : idx === 0 && st.sprintPoints > 0
                          ? 'bg-emerald-950/60'
                          : idx % 2 === 0
                          ? 'bg-[#121824]'
                          : 'bg-[#161E2E]'
                      }`}
                    >
                      <td className="p-1.5 font-bold text-emerald-400">
                        {idx === 0 && st.sprintPoints > 0 ? '🟢 1st' : `${idx + 1}.`}
                      </td>
                      <td className="p-1.5 text-slate-400">#{st.bib}</td>
                      <td className="p-1.5">
                        <div className="flex items-center gap-1.5">
                          <span>{getCountryFlag(st.nationality)}</span>
                          <span
                            className="inline-block w-3 h-3 border border-white/40 flex-shrink-0"
                            style={{ backgroundColor: st.jerseyColor }}
                          />
                          {renderJerseyDot(st.riderId)}
                          <span className={st.isPlayer ? 'text-[#FFD700] font-black' : 'text-white'}>
                            {st.riderName}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 pl-5">{st.team}</div>
                      </td>
                      <td className="p-1.5 text-xs text-slate-300">{st.phenotype}</td>
                      <td className="p-1.5 text-right font-black text-emerald-400 tabular-nums">
                        {st.sprintPoints} pts
                      </td>
                      <td className="p-1.5 text-right">
                        <button
                          onClick={() => {
                            onSelectRider(st.riderId);
                            onClose();
                          }}
                          className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] whitespace-nowrap cursor-pointer"
                        >
                          VIEW
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Footer info */}
          <div className="mt-3 flex items-center justify-between text-[13px] font-mono text-slate-300 flex-shrink-0 gap-2 flex-wrap">
            <span className="text-xs text-slate-400">
              {isStageRace
                ? '🟡 Virtual GC & Points update live as riders cross KOM/Sprint banners and the finish line.'
                : '⚔️ Peloton assembled from WorldTour roster & matched ratings.'}
            </span>
            <button
              onClick={() => {
                const player = riders.find((r) => r.isPlayer);
                if (player) {
                  onSelectRider(player.id);
                  onClose();
                }
              }}
              className="pixel-btn bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel font-bold text-xs px-3 py-1.5 whitespace-nowrap cursor-pointer"
            >
              FOCUS ON CONTROLLED RIDER
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
