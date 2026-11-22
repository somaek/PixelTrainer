/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  StageRaceSaveData,
  TourStageResult,
} from '../game/types.ts';
import {
  KOM_CATEGORY_LABELS,
  computeReplenishedGlycogen,
  formatTimeGap,
  formatTourTime,
  getSortedGcStandings,
  getSortedKomStandings,
  getSortedSprintStandings,
  getSortedTeamStandings,
} from '../game/stageRace.ts';
import { getCountryFlag } from '../game/roster.ts';
import { getRiderLastName } from '../game/pixelRenderer.ts';
import { soundManager } from '../game/audio.ts';
import type { FitSummaryStats } from '../game/fitRecorder.ts';

interface TourResultsModalProps {
  saveData: StageRaceSaveData;
  stageResult: TourStageResult;
  isFinalTourStage: boolean;
  onStartNextStage: () => void;
  onSaveAndExitToTitle: () => void;
  onOpenStageRaceEditor: () => void;
  fitSummary?: FitSummaryStats;
  onDownloadFit?: () => string | null;
}

type ResultsTab = 'stage' | 'gc' | 'kom' | 'sprint' | 'teams';

export const TourResultsModal: React.FC<TourResultsModalProps> = ({
  saveData,
  stageResult,
  isFinalTourStage,
  onStartNextStage,
  onSaveAndExitToTitle,
  onOpenStageRaceEditor,
  fitSummary,
  onDownloadFit,
}) => {
  const [activeTab, setActiveTab] = useState<ResultsTab>(isFinalTourStage ? 'gc' : 'stage');
  const [downloadedFilename, setDownloadedFilename] = useState<string | null>(null);

  const statsArray = useMemo(
    () => Object.values(saveData.riderStats),
    [saveData.riderStats]
  );

  const gcStandings = useMemo(() => getSortedGcStandings(statsArray), [statsArray]);
  const komStandings = useMemo(() => getSortedKomStandings(statsArray), [statsArray]);
  const sprintStandings = useMemo(() => getSortedSprintStandings(statsArray), [statsArray]);
  const teamStandings = useMemo(() => getSortedTeamStandings(statsArray), [statsArray]);

  const gcLeader = gcStandings[0];
  const komLeader = komStandings[0];
  const sprintLeader = sprintStandings[0];

  const userSquadGcStandings = gcStandings.filter((r) => r.isUserTeam || r.isPlayer);
  const topUserGc = userSquadGcStandings[0] || gcStandings.find((r) => r.isPlayer);
  const playerGcIdx = topUserGc ? gcStandings.findIndex((r) => r.riderId === topUserGc.riderId) : gcStandings.findIndex((r) => r.isPlayer);
  const playerGc = gcStandings[playerGcIdx];
  const playerEndGlycogen = playerGc?.lastGlycogenPercent ?? 100;
  const playerNextGlycogen = computeReplenishedGlycogen(playerEndGlycogen);

  const nextStage = !isFinalTourStage
    ? saveData.tour.stages[saveData.currentStageIndex]
    : null;

  const finishers = stageResult.finishers;
  const stageWinner = finishers[0];
  const stageSecond = finishers[1];
  const stageThird = finishers[2];

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/90 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="pixel-box max-w-4xl w-full p-4 sm:p-6 bg-[#fff8e7] my-auto max-h-[94vh] flex flex-col">
        {/* Top Ribbon */}
        <div className="text-center mb-3 flex-shrink-0">
          <div className="inline-block bg-amber-400 border-2 border-amber-950 px-3 py-0.5 font-pixel text-xs text-amber-950 mb-1 shadow-xs">
            {isFinalTourStage
              ? `🏆 ${saveData.tour.name.toUpperCase()} · FINAL TOUR CLASSIFICATION 🏆`
              : `🏁 ${saveData.tour.name.toUpperCase()} · STAGE ${stageResult.stageNumber} COMPLETE 🏁`}
          </div>
          <h2 className="font-pixel text-[19px] sm:text-[26px] text-stone-950">
            {isFinalTourStage
              ? playerGcIdx === 0
                ? '👑 OVERALL TOUR CHAMPION!'
                : `FINAL GC: ${playerGcIdx + 1}${
                    playerGcIdx === 0
                      ? 'ST'
                      : playerGcIdx === 1
                      ? 'ND'
                      : playerGcIdx === 2
                      ? 'RD'
                      : 'TH'
                  } PLACE`
              : stageResult.playerRank === 1
              ? `🥇 STAGE ${stageResult.stageNumber} VICTORY!`
              : `STAGE ${stageResult.stageNumber}: #${stageResult.playerRank} (${stageResult.playerDeltaText})`}
          </h2>
          <p className="font-mono text-sm text-stone-600">
            {stageResult.stageName} · {stageResult.stageDistanceKm.toFixed(1)} km
            {stageResult.finishPointsType === 'kom'
              ? ` · 🔴 Finish KOM (${KOM_CATEGORY_LABELS[stageResult.finishKomCategory || 'cat2']})`
              : stageResult.finishPointsType === 'neither'
              ? ' · ⚪ Finish: GC Only (No Pts)'
              : ' · 🟢 Finish Sprint Pts'}
            {isFinalTourStage && ` · ${saveData.completedStages.length} Stages Completed`}
          </p>
        </div>

        {/* Jersey Holders Spotlight */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 mb-3 flex-shrink-0">
          {/* Yellow Jersey (GC) */}
          <div className="pixel-box-sm p-2.5 bg-yellow-200/90 border-2 border-amber-900">
            <div className="flex items-center justify-between mb-1">
              <span className="font-pixel text-[11px] text-amber-950">
                🟡 {isFinalTourStage ? 'GC CHAMPION' : 'YELLOW JERSEY'}
              </span>
              <span className="font-mono text-xs font-bold text-amber-900 tabular-nums">
                {gcLeader ? formatTourTime(gcLeader.netGcTimeSec) : '—'}
              </span>
            </div>
            <div className="font-mono text-sm font-black text-stone-950 truncate">
              {gcLeader ? `${getCountryFlag(gcLeader.nationality)} ${gcLeader.riderName}` : '—'}
              {gcLeader?.isPlayer && (
                <span className="ml-1 text-[10px] bg-blue-600 text-white px-1 font-pixel">YOU</span>
              )}
            </div>
            <div className="font-mono text-xs text-stone-700 truncate">
              {gcLeader?.team} · Your GC: #{playerGcIdx + 1} (
              {playerGc && gcLeader
                ? formatTimeGap(playerGc.netGcTimeSec - gcLeader.netGcTimeSec)
                : '—'}
              )
            </div>
          </div>

          {/* Polka Dot Jersey (KOM) */}
          <div className="pixel-box-sm p-2.5 bg-rose-100 border-2 border-red-800">
            <div className="flex items-center justify-between mb-1">
              <span className="font-pixel text-[11px] text-red-950">
                🔴 {isFinalTourStage ? 'KOM KING' : 'POLKA-DOT JERSEY'}
              </span>
              <span className="font-mono text-xs font-bold text-red-900 tabular-nums">
                {komLeader ? `${komLeader.komPoints} pts` : '0 pts'}
              </span>
            </div>
            <div className="font-mono text-sm font-black text-stone-950 truncate">
              {komLeader ? `${getCountryFlag(komLeader.nationality)} ${komLeader.riderName}` : '—'}
              {komLeader?.isPlayer && (
                <span className="ml-1 text-[10px] bg-blue-600 text-white px-1 font-pixel">YOU</span>
              )}
            </div>
            <div className="font-mono text-xs text-stone-700 truncate">
              {komLeader?.team} · Your KOM: {playerGc?.komPoints ?? 0} pts (#
              {komStandings.findIndex((r) => r.isPlayer) + 1})
            </div>
          </div>

          {/* Green Jersey (Sprint) */}
          <div className="pixel-box-sm p-2.5 bg-emerald-100 border-2 border-emerald-800">
            <div className="flex items-center justify-between mb-1">
              <span className="font-pixel text-[11px] text-emerald-950">
                🟢 {isFinalTourStage ? 'SPRINT CHAMPION' : 'GREEN JERSEY'}
              </span>
              <span className="font-mono text-xs font-bold text-emerald-900 tabular-nums">
                {sprintLeader ? `${sprintLeader.sprintPoints} pts` : '0 pts'}
              </span>
            </div>
            <div className="font-mono text-sm font-black text-stone-950 truncate">
              {sprintLeader
                ? `${getCountryFlag(sprintLeader.nationality)} ${sprintLeader.riderName}`
                : '—'}
              {sprintLeader?.isPlayer && (
                <span className="ml-1 text-[10px] bg-blue-600 text-white px-1 font-pixel">YOU</span>
              )}
            </div>
            <div className="font-mono text-xs text-stone-700 truncate">
              {sprintLeader?.team} · Your Sprint: {playerGc?.sprintPoints ?? 0} pts (#
              {sprintStandings.findIndex((r) => r.isPlayer) + 1})
            </div>
          </div>
        </div>

        {/* Stage Podium Strip or Final Stage Winners Recap */}
        {!isFinalTourStage ? (
          <div className="pixel-box-sm p-2 bg-amber-100/80 border border-amber-900/40 mb-3 flex flex-wrap items-center justify-between gap-2 text-sm font-mono flex-shrink-0">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                🥇 <b>{stageWinner ? getRiderLastName(stageWinner.name) : '—'}</b>
              </span>
              <span>
                🥈 <b>{stageSecond ? getRiderLastName(stageSecond.name) : '—'}</b>{' '}
                <span className="text-stone-600">({stageSecond?.deltaText || ''})</span>
              </span>
              <span>
                🥉 <b>{stageThird ? getRiderLastName(stageThird.name) : '—'}</b>{' '}
                <span className="text-stone-600">({stageThird?.deltaText || ''})</span>
              </span>
            </div>
            <div className="text-[13px] text-emerald-900 font-bold tabular-nums">
              Overnight Recovery (75% deficit): {playerEndGlycogen.toFixed(0)}% →{' '}
              {playerNextGlycogen.toFixed(0)}% Glycogen
            </div>
          </div>
        ) : (
          <div className="pixel-box-sm p-2 bg-amber-100/80 border border-amber-900/40 mb-3 flex flex-wrap items-center gap-3 text-[13px] font-mono flex-shrink-0">
            <span className="font-pixel text-[11px] text-amber-950">STAGE WINNERS:</span>
            {saveData.completedStages.map((st) => (
              <span key={st.stageNumber} className="bg-white px-2 py-0.5 border border-amber-900/30">
                <b>S{st.stageNumber}:</b> {getRiderLastName(st.winnerName)}
              </span>
            ))}
          </div>
        )}

        {/* Classification Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 mb-2 flex-shrink-0">
          {(
            [
              { id: 'stage', label: `🏁 Stage ${stageResult.stageNumber}` },
              { id: 'gc', label: '🟡 GC Leaderboard' },
              { id: 'kom', label: '🔴 KOM Mountains' },
              { id: 'sprint', label: '🟢 Sprint Points' },
              { id: 'teams', label: '🛡️ Team Classification' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                soundManager.playClick();
                setActiveTab(t.id);
              }}
              className={`px-2.5 py-1 text-xs font-pixel border cursor-pointer transition-colors whitespace-nowrap ${
                activeTab === t.id
                  ? 'bg-amber-950 text-amber-100 border-amber-950'
                  : 'bg-white text-stone-800 border-stone-400 hover:bg-amber-50'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Scrollable Classification Table */}
        <div className="flex-1 min-h-[180px] max-h-[300px] overflow-y-auto border border-amber-900 bg-white font-mono text-[13px] mb-3">
          {activeTab === 'stage' && (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-amber-900 text-amber-100 font-pixel text-[11px] text-left">
                <tr>
                  <th className="p-1.5">POS</th>
                  <th className="p-1.5">RIDER</th>
                  <th className="p-1.5">TEAM</th>
                  <th className="p-1.5 text-right">TIME / UCI GAP (&lt;3s)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-200">
                {finishers.map((f) => (
                  <tr
                    key={f.riderId}
                    className={
                      f.isPlayer
                        ? 'bg-blue-100 font-bold'
                        : f.isUserTeam
                        ? 'bg-sky-50 font-semibold'
                        : f.rank <= 3
                        ? 'bg-amber-50'
                        : ''
                    }
                  >
                    <td className="p-1.5 font-bold">
                      {f.rank === 1 ? '🥇' : f.rank === 2 ? '🥈' : f.rank === 3 ? '🥉' : `${f.rank}.`}
                    </td>
                    <td className="p-1.5">
                      <span className="mr-1">{getCountryFlag(f.nationality)}</span>
                      <span
                        className="inline-block w-2.5 h-2.5 border border-black mr-1.5"
                        style={{ backgroundColor: f.jerseyColor }}
                      />
                      {f.name}
                    </td>
                    <td className="p-1.5 text-stone-600 text-xs">{f.team}</td>
                    <td className="p-1.5 text-right font-bold tabular-nums">
                      {f.rank === 1 ? formatTourTime(f.finishTimeSec) : f.deltaText}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === 'gc' && (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-amber-900 text-amber-100 font-pixel text-[11px] text-left">
                <tr>
                  <th className="p-1.5">GC</th>
                  <th className="p-1.5">RIDER</th>
                  <th className="p-1.5">TEAM</th>
                  <th className="p-1.5 text-right">BONUS</th>
                  <th className="p-1.5 text-right">TOTAL / GAP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-200">
                {gcStandings.map((r, idx) => {
                  const gap = gcLeader ? r.netGcTimeSec - gcLeader.netGcTimeSec : 0;
                  return (
                    <tr
                      key={r.riderId}
                      className={
                        r.isPlayer || r.isUserTeam
                          ? 'bg-blue-100 font-bold'
                          : idx === 0
                          ? 'bg-yellow-100 font-bold'
                          : ''
                      }
                    >
                      <td className="p-1.5 font-bold">{idx === 0 ? '🟡 1' : idx + 1}</td>
                      <td className="p-1.5">
                        <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                        <span
                          className="inline-block w-2.5 h-2.5 border border-black mr-1.5"
                          style={{ backgroundColor: r.jerseyColor }}
                        />
                        {r.riderName}
                      </td>
                      <td className="p-1.5 text-stone-600 text-xs">{r.team}</td>
                      <td className="p-1.5 text-right text-emerald-700 tabular-nums">
                        {r.bonusSeconds > 0 ? `-${r.bonusSeconds}s` : '—'}
                      </td>
                      <td className="p-1.5 text-right font-bold tabular-nums">
                        {idx === 0 ? formatTourTime(r.netGcTimeSec) : formatTimeGap(gap)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {activeTab === 'kom' && (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-red-900 text-white font-pixel text-[11px] text-left">
                <tr>
                  <th className="p-1.5">POS</th>
                  <th className="p-1.5">RIDER</th>
                  <th className="p-1.5">TEAM</th>
                  <th className="p-1.5 text-right">KOM PTS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rose-200">
                {komStandings.map((r, idx) => (
                  <tr
                    key={r.riderId}
                    className={
                      r.isPlayer || r.isUserTeam
                        ? 'bg-blue-100 font-bold'
                        : idx === 0
                        ? 'bg-rose-100 font-bold'
                        : ''
                    }
                  >
                    <td className="p-1.5 font-bold">{idx === 0 ? '🔴 1' : idx + 1}</td>
                    <td className="p-1.5">
                      <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                      {r.riderName}
                    </td>
                    <td className="p-1.5 text-stone-600 text-xs">{r.team}</td>
                    <td className="p-1.5 text-right font-bold text-red-800 tabular-nums">
                      {r.komPoints} pts
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === 'sprint' && (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-emerald-900 text-white font-pixel text-[11px] text-left">
                <tr>
                  <th className="p-1.5">POS</th>
                  <th className="p-1.5">RIDER</th>
                  <th className="p-1.5">TEAM</th>
                  <th className="p-1.5 text-right">SPRINT PTS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-200">
                {sprintStandings.map((r, idx) => (
                  <tr
                    key={r.riderId}
                    className={
                      r.isPlayer || r.isUserTeam
                        ? 'bg-blue-100 font-bold'
                        : idx === 0
                        ? 'bg-emerald-100 font-bold'
                        : ''
                    }
                  >
                    <td className="p-1.5 font-bold">{idx === 0 ? '🟢 1' : idx + 1}</td>
                    <td className="p-1.5">
                      <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                      {r.riderName}
                    </td>
                    <td className="p-1.5 text-stone-600 text-xs">{r.team}</td>
                    <td className="p-1.5 text-right font-bold text-emerald-800 tabular-nums">
                      {r.sprintPoints} pts
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === 'teams' && (
            <table className="w-full border-collapse">
              <thead className="sticky top-0 bg-indigo-900 text-white font-pixel text-[11px] text-left">
                <tr>
                  <th className="p-1.5">POS</th>
                  <th className="p-1.5">SQUAD</th>
                  <th className="p-1.5 text-right">TIME / GAP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-indigo-200">
                {teamStandings.map((t, idx) => {
                  const gap = teamStandings[0] ? t.totalTimeSec - teamStandings[0].totalTimeSec : 0;
                  return (
                    <tr
                      key={t.team}
                      className={t.hasPlayerTeam ? 'bg-blue-100 font-bold' : idx === 0 ? 'bg-indigo-50 font-bold' : ''}
                    >
                      <td className="p-1.5 font-bold">{idx + 1}</td>
                      <td className="p-1.5">
                        <span
                          className="inline-block w-3 h-3 border border-black mr-2"
                          style={{ backgroundColor: t.jerseyColor }}
                        />
                        {t.team}
                        {t.hasPlayerTeam && (
                          <span className="ml-1.5 text-[10px] bg-blue-600 text-white px-1 font-pixel">
                            YOUR SQUAD
                          </span>
                        )}
                      </td>
                      <td className="p-1.5 text-right font-bold tabular-nums">
                        {idx === 0 ? formatTourTime(t.totalTimeSec) : formatTimeGap(gap)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t-2 border-amber-950/30 flex-shrink-0">
          <div className="text-[13px] font-mono text-emerald-900 font-semibold">
            {downloadedFilename ? (
              <span>✓ Saved FIT: {downloadedFilename}</span>
            ) : isFinalTourStage ? (
              '✓ Tour classification archived to browser save.'
            ) : (
              '✓ Tour progress auto-saved between stages.'
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(fitSummary?.sampleCount ?? 0) > 0 && onDownloadFit && (
              <button
                type="button"
                data-testid="tour-download-fit-btn"
                onClick={() => {
                  soundManager.playClick();
                  const name = onDownloadFit();
                  if (name) setDownloadedFilename(name);
                }}
                className="pixel-btn text-[13px] py-2 px-4 bg-sky-700 hover:bg-sky-600 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                ⬇ DOWNLOAD .FIT ({fitSummary!.avgPowerWatts}W avg · {fitSummary!.sampleCount}s)
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                soundManager.playClick();
                onSaveAndExitToTitle();
              }}
              className="pixel-btn text-[13px] py-2 px-4 bg-stone-200 hover:bg-stone-300 text-stone-950 font-bold cursor-pointer whitespace-nowrap"
            >
              {isFinalTourStage ? '← TITLE MENU' : '💾 SAVE & EXIT TO TITLE'}
            </button>

            {isFinalTourStage ? (
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onOpenStageRaceEditor();
                }}
                className="pixel-btn text-[13px] py-2 px-5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow-md whitespace-nowrap"
              >
                🏆 SETUP ANOTHER TOUR
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  soundManager.playClick();
                  onStartNextStage();
                }}
                className="pixel-btn text-[13px] py-2 px-5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold cursor-pointer shadow-md whitespace-nowrap"
              >
                NEXT STAGE: {nextStage?.name || `STAGE ${saveData.currentStageIndex + 1}`} →
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
