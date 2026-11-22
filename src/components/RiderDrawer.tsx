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
  computeLiveVirtualTourStats,
  formatTimeGap,
  formatTourTime,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
} from '../game/stageRace.ts';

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

  if (!isOpen) return null;

  // Sort by distance descending for live stage position
  const sorted = [...riders].sort((a, b) => {
    if (a.hasFinished && b.hasFinished) {
      return (a.finishRank || 999) - (b.finishRank || 999);
    }
    if (a.hasFinished) return -1;
    if (b.hasFinished) return 1;
    return b.distance - a.distance;
  });
  const leader = sorted[0];
  const gcLeaderTime = gcStandings[0]?.netGcTimeSec ?? 0;
  const currentTab: DrawerTab = isStageRace && tourStats ? activeTab : 'stage';

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/70 flex items-center justify-center p-3">
      <div className="pixel-box w-full max-w-4xl bg-amber-50 p-4 max-h-[85vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between border-b-2 border-amber-900 pb-2 mb-2.5 flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="font-pixel text-[15px] text-amber-950">
              {isStageRace
                ? `🏆 ${tourName || 'STAGE RACE'} · STAGE ${stageNumber || 1}/${totalStages || 1} STANDINGS`
                : '🏆 WORLDTOUR LEADERBOARD & PELOTON ROSTER'}
            </span>
            <span className="text-[13px] font-mono text-stone-600">({riders.length} Riders)</span>
          </div>
          <button
            onClick={onClose}
            className="pixel-btn bg-amber-200 hover:bg-amber-300 font-pixel text-[13px] px-2.5 py-1 text-stone-900 whitespace-nowrap"
          >
            ✕ CLOSE
          </button>
        </div>

        {/* Stage Race Classification Tabs */}
        {isStageRace && tourStats && (
          <div className="flex items-center gap-1.5 mb-2.5 flex-wrap">
            {[
              { id: 'stage' as DrawerTab, label: '🏁 LIVE STAGE' },
              { id: 'gc' as DrawerTab, label: '🟡 GC (VIRTUAL LIVE)' },
              { id: 'kom' as DrawerTab, label: '🔴 KOM POLKA-DOT' },
              { id: 'sprint' as DrawerTab, label: '🟢 GREEN SPRINT' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`pixel-btn px-2.5 py-1 font-pixel text-[11px] border whitespace-nowrap ${
                  currentTab === tab.id
                    ? tab.id === 'gc'
                      ? 'bg-amber-400 text-stone-950 border-amber-950 font-bold'
                      : tab.id === 'kom'
                      ? 'bg-rose-600 text-white border-rose-950'
                      : tab.id === 'sprint'
                      ? 'bg-emerald-600 text-white border-emerald-950'
                      : 'bg-stone-900 text-amber-300 border-stone-950'
                    : 'bg-amber-200/80 hover:bg-amber-300 text-stone-900 border-amber-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Table */}
        <div className="overflow-y-auto flex-1 font-mono text-[13px] border border-amber-900 bg-amber-100/60">
          {currentTab === 'stage' && (
            <table className="w-full border-collapse">
              <thead>
                <tr className="bg-amber-900 text-amber-100 text-left text-xs font-pixel">
                  <th className="p-1.5">POS</th>
                  <th className="p-1.5">RIDER & TEAM</th>
                  <th className="p-1.5 text-center">RATING</th>
                  <th className="p-1.5">PHENOTYPE</th>
                  <th className="p-1.5">CP / SPRINT</th>
                  <th className="p-1.5">GAP</th>
                  <th className="p-1.5">POWER</th>
                  <th className="p-1.5">HARMONY</th>
                  <th className="p-1.5">W' BAL</th>
                  <th className="p-1.5 text-right">ACTION</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r, idx) => {
                  const isSelected = r.id === selectedRiderId;
                  const gapMeters = Math.max(0, (leader?.distance ?? r.distance) - r.distance);
                  const gapSeconds = leader && leader.speed > 0 ? gapMeters / leader.speed : 0;
                  const wPrimePercent = Math.round((r.wPrimeBal / r.wPrimeMax) * 100);
                  const spdKph = Math.round(mpsToKph(r.speed) * 10) / 10;
                  const riderHarmony = Math.round(r.harmony ?? 100);

                  return (
                    <tr
                      key={r.id}
                      className={`border-b border-amber-200 hover:bg-amber-200/80 transition-colors ${
                        r.isPlayer
                          ? 'bg-blue-100/80 font-bold'
                          : r.isUserTeam
                          ? 'bg-sky-50/90 font-semibold'
                          : isSelected
                          ? 'bg-amber-300/60'
                          : idx % 2 === 0
                          ? 'bg-amber-50'
                          : 'bg-amber-100/40'
                      }`}
                    >
                      <td className="p-1.5 font-bold text-amber-950">
                        {idx === 0 ? '🥇 1st' : idx === 1 ? '🥈 2nd' : idx === 2 ? '🥉 3rd' : `${idx + 1}th`}
                      </td>
                      <td className="p-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[13px]">{getCountryFlag(r.nationality || '')}</span>
                          <span
                            className="inline-block w-3 h-3 rounded-none border border-black shadow-xs flex-shrink-0"
                            style={{ backgroundColor: r.jerseyColor }}
                          />
                          <span className={`truncate max-w-[145px] ${r.isPlayer ? 'text-blue-900 font-black' : r.isUserTeam ? 'text-sky-900 font-bold' : 'text-stone-900'}`}>
                            {r.name}
                          </span>
                          {r.isPlayer && (
                            <span className="text-[10px] bg-blue-600 text-white px-1 py-0.2 font-pixel">
                              CTRL
                            </span>
                          )}
                          {!r.isPlayer && r.isUserTeam && (
                            <span className="text-[10px] bg-sky-700 text-white px-1 py-0.2 font-pixel">
                              SQUAD
                            </span>
                          )}
                          {r.isRival && (
                            <span className="text-[10px] bg-amber-800 text-amber-100 px-1 py-0.2 font-pixel border border-amber-950" title="Ability-Matched Rival">
                              ⚔️ RIVAL
                            </span>
                          )}
                        </div>
                        {r.team && (
                          <div className="text-[11px] text-stone-500 truncate max-w-[180px] pl-4">
                            {r.team}
                          </div>
                        )}
                      </td>
                      <td className="p-1.5 text-center">
                        {r.isPlayer ? (
                          <span className="text-[11px] bg-blue-600 text-white px-1.5 py-0.5 font-pixel shadow-xs">
                            ⭐ {r.rating ? r.rating.toFixed(1) : ''}
                          </span>
                        ) : r.isRival ? (
                          <span
                            className="text-[11px] bg-amber-800 text-amber-100 border border-amber-950 px-1 py-0.2 font-pixel inline-flex items-center gap-0.5 font-bold shadow-xs"
                            title="Matched Ability Rival"
                          >
                            ⚔️ {r.rating ? r.rating.toFixed(1) : ''}
                          </span>
                        ) : (
                          <span className="text-[11px] bg-stone-200 text-stone-800 border border-stone-400 px-1 py-0.2 font-mono">
                            ★ {r.rating ? r.rating.toFixed(1) : ''}
                          </span>
                        )}
                      </td>
                      <td className="p-1.5 text-stone-800 text-xs">
                        <span className="bg-amber-200/80 border border-amber-800/40 px-1 py-0.2 text-[11px] font-semibold">
                          {r.phenotype || r.archetype}
                        </span>
                      </td>
                      <td className="p-1.5 text-xs text-stone-800">
                        <b>{r.criticalPower}W</b> · <span className="text-emerald-800 font-bold">{r.maxSprintPower}W</span>
                      </td>
                      <td className="p-1.5 text-stone-700 font-semibold">
                        {idx === 0 ? 'LEADER' : r.hasFinished ? r.finishDeltaText : `+${gapSeconds.toFixed(1)}s`}
                      </td>
                      <td className="p-1.5 font-bold text-amber-950">
                        {Math.round(r.power)}W ({spdKph} km/h)
                      </td>
                      <td className="p-1.5">
                        {r.targetRole === 'draft' || r.targetRole === 'recover' ? (
                          <span className="text-xs text-stone-700 flex items-center gap-1 font-semibold">
                            <span>🛡️</span>
                            <span>100%</span>
                            <span className="text-[10px] text-stone-500">(Sit-In)</span>
                          </span>
                        ) : riderHarmony >= 80 ? (
                          <span className="text-xs text-emerald-800 flex items-center gap-1 font-bold">
                            <span>🤝</span>
                            <span>{riderHarmony}%</span>
                            <span className="text-[10px] text-emerald-600">(Pulling)</span>
                          </span>
                        ) : riderHarmony >= 50 ? (
                          <span className="text-xs text-amber-800 flex items-center gap-1 font-bold">
                            <span>🚴</span>
                            <span>{riderHarmony}%</span>
                            <span className="text-[10px] text-amber-600">(Pulling)</span>
                          </span>
                        ) : (
                          <span className="text-xs text-red-700 flex items-center gap-1 font-black animate-pulse">
                            <span>😠</span>
                            <span>{riderHarmony}%</span>
                            <span className="text-[10px] text-red-500">(Unhappy)</span>
                          </span>
                        )}
                      </td>
                      <td className="p-1.5">
                        {r.isPlayer ? (
                          <span className="inline-block px-1.5 py-0.5 bg-emerald-700 text-white font-pixel text-[10px] border border-emerald-950">
                            TRAINER
                          </span>
                        ) : (
                          <>
                            <div className="w-16 bg-stone-300 h-2 border border-stone-600 overflow-hidden">
                              <div
                                className={`h-full ${
                                  wPrimePercent > 50
                                    ? 'bg-emerald-600'
                                    : wPrimePercent > 20
                                    ? 'bg-amber-600'
                                    : 'bg-red-600'
                                }`}
                                style={{ width: `${wPrimePercent}%` }}
                              />
                            </div>
                            <span className="text-[11px] text-stone-600">{wPrimePercent}%</span>
                          </>
                        )}
                      </td>
                      <td className="p-1.5 text-right">
                        <button
                          onClick={() => {
                            onSelectRider(r.id);
                            onClose();
                          }}
                          className={`pixel-btn px-2 py-0.5 text-[11px] font-pixel whitespace-nowrap ${
                            isSelected
                              ? 'bg-amber-800 text-white'
                              : 'bg-amber-200 hover:bg-amber-300 text-stone-900'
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
              <thead>
                <tr className="bg-amber-900 text-amber-100 text-left text-xs font-pixel">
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
                      className={`border-b border-amber-200 ${
                        st.isPlayer
                          ? 'bg-blue-100/80 font-bold'
                          : idx === 0
                          ? 'bg-amber-200/70'
                          : idx % 2 === 0
                          ? 'bg-amber-50'
                          : 'bg-amber-100/40'
                      }`}
                    >
                      <td className="p-1.5 font-bold text-amber-950">
                        {idx === 0 ? '🟡 1st' : `${idx + 1}.`}
                      </td>
                      <td className="p-1.5 text-stone-600">#{st.bib}</td>
                      <td className="p-1.5">
                        <div className="flex items-center gap-1.5">
                          <span>{getCountryFlag(st.nationality)}</span>
                          <span
                            className="inline-block w-3 h-3 border border-black flex-shrink-0"
                            style={{ backgroundColor: st.jerseyColor }}
                          />
                          <span className={st.isPlayer ? 'text-blue-900 font-black' : 'text-stone-900'}>
                            {st.riderName}
                          </span>
                          {st.isPlayer && (
                            <span className="text-[10px] bg-blue-600 text-white px-1 font-pixel">YOU</span>
                          )}
                        </div>
                        <div className="text-[11px] text-stone-500 pl-5">{st.team}</div>
                      </td>
                      <td className="p-1.5 text-right font-bold">{formatTourTime(st.netGcTimeSec)}</td>
                      <td className="p-1.5 text-right text-emerald-700 font-bold">
                        {st.bonusSeconds > 0 ? `-${st.bonusSeconds}s` : '—'}
                      </td>
                      <td className="p-1.5 text-right font-bold text-amber-950">
                        {idx === 0 ? 'LEADER' : formatTimeGap(gap)}
                      </td>
                      <td className="p-1.5 text-right">
                        <button
                          onClick={() => {
                            onSelectRider(st.riderId);
                            onClose();
                          }}
                          className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-amber-200 hover:bg-amber-300 text-stone-900 whitespace-nowrap"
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
              <thead>
                <tr className="bg-rose-900 text-white text-left text-xs font-pixel">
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
                    className={`border-b border-rose-200 ${
                      st.isPlayer
                        ? 'bg-blue-100/80 font-bold'
                        : idx === 0 && st.komPoints > 0
                        ? 'bg-rose-100'
                        : idx % 2 === 0
                        ? 'bg-amber-50'
                        : 'bg-amber-100/40'
                    }`}
                  >
                    <td className="p-1.5 font-bold text-rose-900">
                      {idx === 0 && st.komPoints > 0 ? '🔴 1st' : `${idx + 1}.`}
                    </td>
                    <td className="p-1.5 text-stone-600">#{st.bib}</td>
                    <td className="p-1.5">
                      <div className="flex items-center gap-1.5">
                        <span>{getCountryFlag(st.nationality)}</span>
                        <span
                          className="inline-block w-3 h-3 border border-black flex-shrink-0"
                          style={{ backgroundColor: st.jerseyColor }}
                        />
                        <span className={st.isPlayer ? 'text-blue-900 font-black' : 'text-stone-900'}>
                          {st.riderName}
                        </span>
                      </div>
                      <div className="text-[11px] text-stone-500 pl-5">{st.team}</div>
                    </td>
                    <td className="p-1.5 text-xs">{st.phenotype}</td>
                    <td className="p-1.5 text-right font-black text-rose-700">
                      {st.komPoints} pts
                    </td>
                    <td className="p-1.5 text-right">
                      <button
                        onClick={() => {
                          onSelectRider(st.riderId);
                          onClose();
                        }}
                        className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-amber-200 hover:bg-amber-300 text-stone-900 whitespace-nowrap"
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
              <thead>
                <tr className="bg-emerald-900 text-white text-left text-xs font-pixel">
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
                    className={`border-b border-emerald-200 ${
                      st.isPlayer
                        ? 'bg-blue-100/80 font-bold'
                        : idx === 0 && st.sprintPoints > 0
                        ? 'bg-emerald-100'
                        : idx % 2 === 0
                        ? 'bg-amber-50'
                        : 'bg-amber-100/40'
                    }`}
                  >
                    <td className="p-1.5 font-bold text-emerald-900">
                      {idx === 0 && st.sprintPoints > 0 ? '🟢 1st' : `${idx + 1}.`}
                    </td>
                    <td className="p-1.5 text-stone-600">#{st.bib}</td>
                    <td className="p-1.5">
                      <div className="flex items-center gap-1.5">
                        <span>{getCountryFlag(st.nationality)}</span>
                        <span
                          className="inline-block w-3 h-3 border border-black flex-shrink-0"
                          style={{ backgroundColor: st.jerseyColor }}
                        />
                        <span className={st.isPlayer ? 'text-blue-900 font-black' : 'text-stone-900'}>
                          {st.riderName}
                        </span>
                      </div>
                      <div className="text-[11px] text-stone-500 pl-5">{st.team}</div>
                    </td>
                    <td className="p-1.5 text-xs">{st.phenotype}</td>
                    <td className="p-1.5 text-right font-black text-emerald-700">
                      {st.sprintPoints} pts
                    </td>
                    <td className="p-1.5 text-right">
                      <button
                        onClick={() => {
                          onSelectRider(st.riderId);
                          onClose();
                        }}
                        className="pixel-btn px-2 py-0.5 text-[11px] font-pixel bg-amber-200 hover:bg-amber-300 text-stone-900 whitespace-nowrap"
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
        <div className="mt-3 flex items-center justify-between text-[13px] font-mono text-stone-700">
          <span className="text-xs">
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
            className="pixel-btn bg-blue-600 hover:bg-blue-500 text-white font-pixel text-xs px-3 py-1.5 whitespace-nowrap"
          >
            FOCUS ON CONTROLLED RIDER
          </button>
        </div>
      </div>
    </div>
  );
};
