/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  SeasonEventResultLog,
  StageRaceSaveData,
  TourStageResult,
  TrainerHistoryReceipt,
} from '../game/types.ts';
import { getTourBadgeEmoji } from '../game/tourBadges.ts';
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
import { getRiderLastName } from '../game/riderNames.ts';
import { soundManager } from '../game/audio.ts';
import type { FitSummaryStats } from '../game/fitRecorder.ts';
import type { FitBackupSummaryRecord } from '../game/fitBackupVault.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { StravaStatus, StravaUploadStage } from '../game/stravaService.ts';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
} from 'lucide-react';

import {
  CareerDebriefCard,
  type CareerRaceDebriefData,
} from './CareerDebriefCard.tsx';

interface TourResultsModalProps {
  saveData: StageRaceSaveData;
  stageResult: TourStageResult;
  isFinalTourStage: boolean;
  onStartNextStage: () => void;
  onSaveAndExitToTitle: () => void;
  onOpenStageRaceEditor: () => void;
  fitSummary?: FitSummaryStats;
  onDownloadFit?: () => string | null;
  trainerHistoryReceipt?: TrainerHistoryReceipt | null;
  onOpenRaceHistory?: (recordId?: string) => void;
  intervalsStatus?: IntervalsStatus;
  activeFitBackup?: FitBackupSummaryRecord | null;
  isUploadingFitToIntervals?: boolean;
  onUploadActiveFitToIntervals?: () => void;
  onConnectIntervals?: () => void;
  stravaStatus?: StravaStatus;
  stravaError?: string | null;
  isUploadingFitToStrava?: boolean;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadActiveFitToStrava?: () => void;
  onConnectStrava?: () => void;
  seasonResultLog?: SeasonEventResultLog | null;
  onReturnToSeasonHub?: () => void;
  careerRaceDebrief?: CareerRaceDebriefData | null;
  onReturnToCareerHub?: () => void;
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
  trainerHistoryReceipt,
  onOpenRaceHistory,
  intervalsStatus,
  activeFitBackup,
  isUploadingFitToIntervals = false,
  onUploadActiveFitToIntervals,
  onConnectIntervals,
  stravaStatus,
  stravaError = null,
  isUploadingFitToStrava = false,
  stravaUploadPhase = null,
  onUploadActiveFitToStrava,
  onConnectStrava,
  seasonResultLog = null,
  onReturnToSeasonHub,
  careerRaceDebrief = null,
  onReturnToCareerHub,
}) => {
  const [activeTab, setActiveTab] = useState<ResultsTab>(isFinalTourStage ? 'gc' : 'stage');
  const [downloadedFilename, setDownloadedFilename] = useState<string | null>(null);
  const isIntervalsUploaded = activeFitBackup?.intervalsUploadStatus === 'uploaded';
  const isIntervalsError = activeFitBackup?.intervalsUploadStatus === 'error';
  const isStravaUploaded = activeFitBackup?.stravaUploadStatus === 'uploaded';
  const isStravaProcessingTimeout = activeFitBackup?.stravaUploadStatus === 'processing_timeout';
  const isStravaError = activeFitBackup?.stravaUploadStatus === 'error';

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
    <div className="fixed inset-0 z-50 bg-[#070B14]/90 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="pixel-box-navy max-w-4xl w-full overflow-hidden my-auto max-h-[94vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />
        <div
          data-testid="tour-results-scroll-body"
          className="p-4 sm:p-6 pb-3 flex-1 min-h-0 flex flex-col overflow-y-auto overscroll-contain"
        >
          {/* Top Ribbon */}
          <div className="text-center mb-3 flex-shrink-0">
            <div className="inline-block bg-[#FFD700] border-2 border-[#FF8C00] px-3 py-0.5 font-pixel text-xs text-[#121824] font-bold mb-1 shadow-xs">
              {isFinalTourStage
                ? `${getTourBadgeEmoji(saveData.tour)} ${saveData.tour.name.toUpperCase()} · FINAL TOUR CLASSIFICATION 🏆`
                : `${getTourBadgeEmoji(saveData.tour)} ${saveData.tour.name.toUpperCase()} · STAGE ${stageResult.stageNumber} COMPLETE 🏁`}
            </div>
            <h2 className="font-pixel text-[19px] sm:text-[26px] text-[#FFD700]">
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
            <p className="font-mono text-sm text-slate-300">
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
            <div className="p-2.5 bg-[#262010] border-2 border-[#FFD700]">
              <div className="flex items-center justify-between mb-1">
                <span className="font-pixel text-[11px] text-[#FFD700]">
                  🟡 {isFinalTourStage ? 'GC CHAMPION' : 'YELLOW JERSEY'}
                </span>
                <span className="font-mono text-xs font-bold text-amber-200 tabular-nums">
                  {gcLeader ? formatTourTime(gcLeader.netGcTimeSec) : '—'}
                </span>
              </div>
              <div className="font-mono text-sm font-black text-white truncate">
                {gcLeader ? `${getCountryFlag(gcLeader.nationality)} ${gcLeader.riderName}` : '—'}
                {gcLeader?.isPlayer && (
                  <span className="ml-1 text-[10px] bg-[#FFD700] text-[#121824] px-1 font-pixel">YOU</span>
                )}
              </div>
              <div className="font-mono text-xs text-slate-300 truncate">
                {gcLeader?.team} · Your GC: #{playerGcIdx + 1} (
                {playerGc && gcLeader
                  ? formatTimeGap(playerGc.netGcTimeSec - gcLeader.netGcTimeSec)
                  : '—'}
                )
              </div>
            </div>

            {/* Polka Dot Jersey (KOM) */}
            <div className="p-2.5 bg-[#2B1218] border-2 border-[#E52521]">
              <div className="flex items-center justify-between mb-1">
                <span className="font-pixel text-[11px] text-red-400">
                  🔴 {isFinalTourStage ? 'KOM KING' : 'POLKA-DOT JERSEY'}
                </span>
                <span className="font-mono text-xs font-bold text-red-300 tabular-nums">
                  {komLeader ? `${komLeader.komPoints} pts` : '0 pts'}
                </span>
              </div>
              <div className="font-mono text-sm font-black text-white truncate">
                {komLeader ? `${getCountryFlag(komLeader.nationality)} ${komLeader.riderName}` : '—'}
                {komLeader?.isPlayer && (
                  <span className="ml-1 text-[10px] bg-[#FFD700] text-[#121824] px-1 font-pixel">YOU</span>
                )}
              </div>
              <div className="font-mono text-xs text-slate-300 truncate">
                {komLeader?.team} · Your KOM: {playerGc?.komPoints ?? 0} pts (#
                {komStandings.findIndex((r) => r.isPlayer) + 1})
              </div>
            </div>

            {/* Green Jersey (Sprint) */}
            <div className="p-2.5 bg-[#0F2922] border-2 border-emerald-500">
              <div className="flex items-center justify-between mb-1">
                <span className="font-pixel text-[11px] text-emerald-400">
                  🟢 {isFinalTourStage ? 'SPRINT CHAMPION' : 'GREEN JERSEY'}
                </span>
                <span className="font-mono text-xs font-bold text-emerald-300 tabular-nums">
                  {sprintLeader ? `${sprintLeader.sprintPoints} pts` : '0 pts'}
                </span>
              </div>
              <div className="font-mono text-sm font-black text-white truncate">
                {sprintLeader
                  ? `${getCountryFlag(sprintLeader.nationality)} ${sprintLeader.riderName}`
                  : '—'}
                {sprintLeader?.isPlayer && (
                  <span className="ml-1 text-[10px] bg-[#FFD700] text-[#121824] px-1 font-pixel">YOU</span>
                )}
              </div>
              <div className="font-mono text-xs text-slate-300 truncate">
                {sprintLeader?.team} · Your Sprint: {playerGc?.sprintPoints ?? 0} pts (#
                {sprintStandings.findIndex((r) => r.isPlayer) + 1})
              </div>
            </div>
          </div>

          {/* Stage Podium Strip or Final Stage Winners Recap */}
          {!isFinalTourStage ? (
            <div className="p-2 bg-[#121824] border border-[#2C3B59] mb-3 flex flex-wrap items-center justify-between gap-2 text-sm font-mono flex-shrink-0">
              <div className="flex flex-wrap items-center gap-3 text-slate-100">
                <span>
                  🥇 <b className="text-[#FFD700]">{stageWinner ? getRiderLastName(stageWinner.name) : '—'}</b>
                </span>
                <span>
                  🥈 <b>{stageSecond ? getRiderLastName(stageSecond.name) : '—'}</b>{' '}
                  <span className="text-slate-400">({stageSecond?.deltaText || ''})</span>
                </span>
                <span>
                  🥉 <b>{stageThird ? getRiderLastName(stageThird.name) : '—'}</b>{' '}
                  <span className="text-slate-400">({stageThird?.deltaText || ''})</span>
                </span>
              </div>
              <div className="text-[13px] text-emerald-400 font-bold tabular-nums">
                Overnight Recovery (75% deficit): {playerEndGlycogen.toFixed(0)}% →{' '}
                {playerNextGlycogen.toFixed(0)}% Glycogen
              </div>
            </div>
          ) : (
            <div className="p-2 bg-[#121824] border border-[#2C3B59] mb-3 flex flex-wrap items-center gap-3 text-[13px] font-mono flex-shrink-0">
              <span className="font-pixel text-[11px] text-[#FFD700]">STAGE WINNERS:</span>
              {saveData.completedStages.map((st) => (
                <span key={st.stageNumber} className="bg-[#1A2234] px-2 py-0.5 border border-[#3A4D73] text-slate-100">
                  <b className="text-[#00E5FF]">S{st.stageNumber}:</b> {getRiderLastName(st.winnerName)}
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
                    ? 'bg-[#FFD700] text-[#121824] border-[#FF8C00] font-bold'
                    : 'bg-[#121824] text-slate-300 border-[#2C3B59] hover:bg-[#243049]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Scrollable Classification Table */}
          <div className="flex-shrink-0 min-h-[210px] max-h-[340px] overflow-y-auto border-2 border-[#2C3B59] bg-[#121824] font-mono text-[13px] mb-3">
            {activeTab === 'stage' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-[#0B0F1A] text-[#FFD700] border-b-2 border-[#2C3B59] font-pixel text-[11px] text-left">
                  <tr>
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">RIDER</th>
                    <th className="p-1.5">TEAM</th>
                    <th className="p-1.5 text-right">TIME / UCI GAP (&lt;3s)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C3B59]/70">
                  {finishers.map((f, idx) => (
                    <tr
                      key={f.riderId}
                      className={
                        f.isPlayer
                          ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                          : f.isUserTeam
                          ? 'bg-[#17283D] font-semibold'
                          : f.rank <= 3
                          ? 'bg-[#221F15]'
                          : idx % 2 === 0
                          ? 'bg-[#121824]'
                          : 'bg-[#161E2E]'
                      }
                    >
                      <td className="p-1.5 font-bold text-[#FFD700]">
                        {f.rank === 1 ? '🥇' : f.rank === 2 ? '🥈' : f.rank === 3 ? '🥉' : `${f.rank}.`}
                      </td>
                      <td className="p-1.5 text-white">
                        <span className="mr-1">{getCountryFlag(f.nationality)}</span>
                        <span
                          className="inline-block w-2.5 h-2.5 border border-white/40 mr-1.5"
                          style={{ backgroundColor: f.jerseyColor }}
                        />
                        {f.name}
                      </td>
                      <td className="p-1.5 text-slate-400 text-xs">{f.team}</td>
                      <td className="p-1.5 text-right font-bold text-[#00E5FF] tabular-nums">
                        {f.rank === 1 ? formatTourTime(f.finishTimeSec) : f.deltaText}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {activeTab === 'gc' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-[#0B0F1A] text-[#FFD700] border-b-2 border-[#2C3B59] font-pixel text-[11px] text-left">
                  <tr>
                    <th className="p-1.5">GC</th>
                    <th className="p-1.5">RIDER</th>
                    <th className="p-1.5">TEAM</th>
                    <th className="p-1.5 text-right">BONUS</th>
                    <th className="p-1.5 text-right">TOTAL / GAP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C3B59]/70">
                  {gcStandings.map((r, idx) => {
                    const gap = gcLeader ? r.netGcTimeSec - gcLeader.netGcTimeSec : 0;
                    return (
                      <tr
                        key={r.riderId}
                        className={
                          r.isPlayer || r.isUserTeam
                            ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                            : idx === 0
                            ? 'bg-[#2B2514] font-bold'
                            : idx % 2 === 0
                            ? 'bg-[#121824]'
                            : 'bg-[#161E2E]'
                        }
                      >
                        <td className="p-1.5 font-bold text-[#FFD700]">{idx === 0 ? '🟡 1' : idx + 1}</td>
                        <td className="p-1.5 text-white">
                          <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                          <span
                            className="inline-block w-2.5 h-2.5 border border-white/40 mr-1.5"
                            style={{ backgroundColor: r.jerseyColor }}
                          />
                          {r.riderName}
                        </td>
                        <td className="p-1.5 text-slate-400 text-xs">{r.team}</td>
                        <td className="p-1.5 text-right text-emerald-400 tabular-nums">
                          {r.bonusSeconds > 0 ? `-${r.bonusSeconds}s` : '—'}
                        </td>
                        <td className="p-1.5 text-right font-bold text-[#00E5FF] tabular-nums">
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
                <thead className="sticky top-0 bg-[#3B0D14] text-red-100 border-b-2 border-[#E52521] font-pixel text-[11px] text-left">
                  <tr>
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">RIDER</th>
                    <th className="p-1.5">TEAM</th>
                    <th className="p-1.5 text-right">KOM PTS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C3B59]/70">
                  {komStandings.map((r, idx) => (
                    <tr
                      key={r.riderId}
                      className={
                        r.isPlayer || r.isUserTeam
                          ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                          : idx === 0
                          ? 'bg-[#36161E] font-bold'
                          : idx % 2 === 0
                          ? 'bg-[#121824]'
                          : 'bg-[#161E2E]'
                      }
                    >
                      <td className="p-1.5 font-bold text-red-400">{idx === 0 ? '🔴 1' : idx + 1}</td>
                      <td className="p-1.5 text-white">
                        <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                        {r.riderName}
                      </td>
                      <td className="p-1.5 text-slate-400 text-xs">{r.team}</td>
                      <td className="p-1.5 text-right font-bold text-red-400 tabular-nums">
                        {r.komPoints} pts
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {activeTab === 'sprint' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-emerald-950 text-emerald-100 border-b-2 border-emerald-500 font-pixel text-[11px] text-left">
                  <tr>
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">RIDER</th>
                    <th className="p-1.5">TEAM</th>
                    <th className="p-1.5 text-right">SPRINT PTS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C3B59]/70">
                  {sprintStandings.map((r, idx) => (
                    <tr
                      key={r.riderId}
                      className={
                        r.isPlayer || r.isUserTeam
                          ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                          : idx === 0
                          ? 'bg-emerald-950/60 font-bold'
                          : idx % 2 === 0
                          ? 'bg-[#121824]'
                          : 'bg-[#161E2E]'
                      }
                    >
                      <td className="p-1.5 font-bold text-emerald-400">{idx === 0 ? '🟢 1' : idx + 1}</td>
                      <td className="p-1.5 text-white">
                        <span className="mr-1">{getCountryFlag(r.nationality)}</span>
                        {r.riderName}
                      </td>
                      <td className="p-1.5 text-slate-400 text-xs">{r.team}</td>
                      <td className="p-1.5 text-right font-bold text-emerald-400 tabular-nums">
                        {r.sprintPoints} pts
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {activeTab === 'teams' && (
              <table className="w-full border-collapse">
                <thead className="sticky top-0 bg-[#0B0F1A] text-[#00E5FF] border-b-2 border-[#2C3B59] font-pixel text-[11px] text-left">
                  <tr>
                    <th className="p-1.5">POS</th>
                    <th className="p-1.5">SQUAD</th>
                    <th className="p-1.5 text-right">TIME / GAP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#2C3B59]/70">
                  {teamStandings.map((t, idx) => {
                    const gap = teamStandings[0] ? t.totalTimeSec - teamStandings[0].totalTimeSec : 0;
                    return (
                      <tr
                        key={t.team}
                        className={
                          t.hasPlayerTeam
                            ? 'bg-[#243049] border-l-4 border-l-[#FFD700] font-bold'
                            : idx === 0
                            ? 'bg-[#17283D] font-bold'
                            : idx % 2 === 0
                            ? 'bg-[#121824]'
                            : 'bg-[#161E2E]'
                        }
                      >
                        <td className="p-1.5 font-bold text-[#FFD700]">{idx + 1}</td>
                        <td className="p-1.5 text-white">
                          <span
                            className="inline-block w-3 h-3 border border-white/40 mr-2"
                            style={{ backgroundColor: t.jerseyColor }}
                          />
                          {t.team}
                          {t.hasPlayerTeam && (
                            <span className="ml-1.5 text-[10px] bg-[#FFD700] text-[#121824] px-1 font-pixel">
                              YOUR SQUAD
                            </span>
                          )}
                        </td>
                        <td className="p-1.5 text-right font-bold text-[#00E5FF] tabular-nums">
                          {idx === 0 ? formatTourTime(t.totalTimeSec) : formatTimeGap(gap)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Season Mode Points & Fatigue Summary Strip */}
          {careerRaceDebrief && (
            <CareerDebriefCard
              race={careerRaceDebrief}
              onReturnToCareerHub={undefined}
            />
          )}

          {seasonResultLog && (
            <div
              data-testid="tour-season-points-banner"
              className="mb-2 px-3 py-2 bg-[#141E30] border-2 border-[#FFD700] font-mono text-xs flex flex-col gap-1 flex-shrink-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-pixel text-[11px] text-[#FFD700]">
                  🏆 SEASON EVENT {seasonResultLog.eventIndex + 1}/9 · {seasonResultLog.eventName.toUpperCase()}
                </span>
                <span className="font-bold text-[#00E5FF]">
                  Top-10 Avg Rating: {seasonResultLog.top10AvgRating} →{' '}
                  <b className="text-[#FFD700]">{seasonResultLog.competitionMultiplier}x Points</b>
                </span>
              </div>
              {(() => {
                const myAwards = seasonResultLog.awards.filter((a) => a.isUserTeam);
                const myPts = myAwards.reduce((sum, a) => sum + a.awardedPoints, 0);
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-200">
                    <span>
                      Your Squad Points Earned:{' '}
                      <b className="text-[#FFD700]">+{myPts} pts</b>
                      {myAwards.length > 0 && (
                        <span className="text-slate-400">
                          {' '}
                          (
                          {myAwards
                            .slice(0, 4)
                            .map((a) => `${getRiderLastName(a.riderName)} +${a.awardedPoints}`)
                            .join(', ')}
                          {myAwards.length > 4 ? ` +${myAwards.length - 4} more` : ''})
                        </span>
                      )}
                    </span>
                    <span className="text-amber-300">
                      ⚡ {seasonResultLog.newlyFatiguedRiderIds.length} Carrying Fatigue (0–100 physiology scale)
                      {seasonResultLog.clearedFatigueRiderIds.length > 0
                        ? ` · ${seasonResultLog.clearedFatigueRiderIds.length} Fully Recovered`
                        : ''}
                    </span>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Trainer Race History Auto-Save Strip */}
          {trainerHistoryReceipt && (
            <div
              data-testid="tour-history-saved-strip"
              className="mb-2 px-3 py-1.5 bg-emerald-950/75 border border-emerald-500/70 font-mono text-xs flex flex-wrap items-center justify-between gap-2 flex-shrink-0"
            >
              <div className="flex flex-wrap items-center gap-2 text-emerald-200">
                <span className="font-bold">
                  ✓ {trainerHistoryReceipt.tourOverallRecordId
                    ? 'Stage & Tour Classification logged to Trainer Race History'
                    : 'Stage logged to Trainer Race History'}
                </span>
                {(trainerHistoryReceipt.prDelta.isNewTimePr ||
                  trainerHistoryReceipt.prDelta.isNewRankPr ||
                  trainerHistoryReceipt.prDelta.isNewPowerPr) && (
                  <span className="text-[#FFD700] font-bold">
                    · ★ NEW COURSE PR
                    {trainerHistoryReceipt.prDelta.isNewTimePr
                      ? ' (Fastest Time)'
                      : trainerHistoryReceipt.prDelta.isNewRankPr
                      ? ' (Best Finish)'
                      : ' (Best NP)'}
                  </span>
                )}
              </div>
              {onOpenRaceHistory && (
                <button
                  type="button"
                  data-testid="tour-open-history-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onOpenRaceHistory(
                      trainerHistoryReceipt.tourOverallRecordId || trainerHistoryReceipt.recordId
                    );
                  }}
                  className="text-[#FFD700] hover:underline font-bold cursor-pointer whitespace-nowrap"
                >
                  View in Palmares →
                </button>
              )}
            </div>
          )}

        </div>

          {/* Pinned Footer Actions */}
          <div className="px-4 sm:px-6 py-3 bg-[#0E1525] flex flex-wrap items-center justify-between gap-2 border-t-2 border-[#2C3B59] flex-shrink-0">
            <div className="text-[13px] font-mono text-emerald-400 font-semibold flex flex-wrap items-center gap-2">
              {((isStravaError && activeFitBackup?.stravaLastError) || stravaError) ? (
                <span className="inline-flex items-center gap-1 text-rose-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{activeFitBackup?.stravaLastError || stravaError}</span>
                </span>
              ) : isIntervalsError && activeFitBackup?.intervalsLastError ? (
                <span className="inline-flex items-center gap-1 text-rose-300">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{activeFitBackup.intervalsLastError}</span>
                </span>
              ) : isStravaUploaded || isIntervalsUploaded ? (
                <span className="inline-flex flex-wrap items-center gap-2.5 text-emerald-300">
                  {isIntervalsUploaded && (
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Uploaded to Intervals.icu</span>
                      {activeFitBackup?.intervalsActivityUrl && (
                        <a
                          href={activeFitBackup.intervalsActivityUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 underline"
                        >
                          View <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </span>
                  )}
                  {isStravaUploaded && (
                    <span className="inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Uploaded to Strava ✓</span>
                      {activeFitBackup?.stravaActivityUrl && (
                        <a
                          href={activeFitBackup.stravaActivityUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 underline"
                        >
                          View <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </span>
                  )}
                </span>
              ) : isStravaProcessingTimeout ? (
                <span className="inline-flex items-center gap-1 text-amber-300">
                  <Loader2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Still processing on Strava</span>
                  {activeFitBackup?.stravaActivityUrl && (
                    <a
                      href={activeFitBackup.stravaActivityUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 underline"
                    >
                      Feed <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </span>
              ) : downloadedFilename ? (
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
                  className="pixel-btn text-[13px] py-2 px-4 bg-[#007FA3] hover:bg-[#0099C2] text-white font-bold cursor-pointer whitespace-nowrap"
                >
                  ⬇ DOWNLOAD .FIT ({fitSummary!.avgPowerWatts}W avg · {fitSummary!.sampleCount}s)
                </button>
              )}

              {(fitSummary?.sampleCount ?? 0) > 0 &&
                intervalsStatus?.available &&
                (onUploadActiveFitToIntervals || onConnectIntervals) && (
                  intervalsStatus.connected ? (
                    <button
                      type="button"
                      data-testid="tour-upload-intervals-btn"
                      disabled={isUploadingFitToIntervals}
                      onClick={() => {
                        soundManager.playClick();
                        onUploadActiveFitToIntervals?.();
                      }}
                      className={`pixel-btn text-[13px] py-2 px-4 font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 disabled:opacity-60 ${
                        isIntervalsUploaded
                          ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          : isIntervalsError
                          ? 'bg-rose-700 hover:bg-rose-600 text-white'
                          : 'bg-[#1D4ED8] hover:bg-[#2563EB] text-white'
                      }`}
                    >
                      {isUploadingFitToIntervals ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : isIntervalsUploaded ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : isIntervalsError ? (
                        <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isUploadingFitToIntervals
                          ? 'UPLOADING...'
                          : isIntervalsUploaded
                          ? 'UPLOADED TO INTERVALS'
                          : isIntervalsError
                          ? 'RETRY INTERVALS.ICU'
                          : 'UPLOAD TO INTERVALS.ICU'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="tour-connect-intervals-btn"
                      onClick={() => {
                        soundManager.playClick();
                        onConnectIntervals?.();
                      }}
                      className="pixel-btn text-[13px] py-2 px-4 bg-[#1A2234] hover:bg-[#243049] text-amber-300 border border-amber-500/60 font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span>CONNECT INTERVALS.ICU</span>
                    </button>
                  )
                )}

              {(fitSummary?.sampleCount ?? 0) > 0 &&
                stravaStatus?.available &&
                (stravaStatus.connected || stravaStatus.configured) &&
                (onUploadActiveFitToStrava || onConnectStrava) && (
                  stravaStatus.connected ? (
                    <button
                      type="button"
                      data-testid="tour-upload-strava-btn"
                      disabled={isUploadingFitToStrava}
                      onClick={() => {
                        soundManager.playClick();
                        onUploadActiveFitToStrava?.();
                      }}
                      className={`pixel-btn text-[13px] py-2 px-4 font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5 disabled:opacity-60 ${
                        isStravaUploaded
                          ? 'bg-emerald-700 hover:bg-emerald-600 text-white'
                          : isStravaError
                          ? 'bg-rose-700 hover:bg-rose-600 text-white'
                          : 'bg-[#FC4C02] hover:bg-[#E04402] text-white'
                      }`}
                    >
                      {isUploadingFitToStrava ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : isStravaUploaded ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : isStravaError ? (
                        <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isUploadingFitToStrava
                          ? stravaUploadPhase === 'processing'
                            ? 'PROCESSING ON STRAVA...'
                            : 'UPLOADING...'
                          : isStravaUploaded
                          ? 'UPLOADED TO STRAVA ✓'
                          : isStravaError
                          ? 'RETRY STRAVA'
                          : 'UPLOAD TO STRAVA'}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="tour-connect-strava-btn"
                      onClick={() => {
                        soundManager.playClick();
                        onConnectStrava?.();
                      }}
                      className="pixel-btn text-[13px] py-2 px-4 bg-[#1A2234] hover:bg-[#243049] text-[#FF8A5C] border border-[#FC4C02]/60 font-bold cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                    >
                      <Link2 className="w-3.5 h-3.5 shrink-0" />
                      <span>CONNECT STRAVA</span>
                    </button>
                  )
                )}

              <button
                type="button"
                data-testid="tour-results-exit-btn"
                onClick={() => {
                  soundManager.playClick();
                  if (onReturnToCareerHub) {
                    onReturnToCareerHub();
                  } else if (onReturnToSeasonHub) {
                    onReturnToSeasonHub();
                  } else {
                    onSaveAndExitToTitle();
                  }
                }}
                className="pixel-btn text-[13px] py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-bold cursor-pointer whitespace-nowrap"
              >
                {onReturnToCareerHub
                  ? isFinalTourStage
                    ? '← CAREER HUB'
                    : '💾 SAVE & RETURN TO CAREER HUB'
                  : onReturnToSeasonHub
                  ? isFinalTourStage
                    ? '← SEASON HUB'
                    : '💾 SAVE & EXIT TO SEASON HUB'
                  : isFinalTourStage
                  ? '← TITLE MENU'
                  : '💾 SAVE & EXIT TO TITLE'}
              </button>

              {isFinalTourStage ? (
                onReturnToCareerHub ? (
                  <button
                    type="button"
                    data-testid="tour-return-career-hub-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onReturnToCareerHub();
                    }}
                    className="pixel-btn text-[13px] py-2 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-md whitespace-nowrap"
                  >
                    🏆 RETURN TO CAREER HUB →
                  </button>
                ) : onReturnToSeasonHub ? (
                  <button
                    type="button"
                    data-testid="tour-return-season-hub-btn"
                    onClick={() => {
                      soundManager.playClick();
                      onReturnToSeasonHub();
                    }}
                    className="pixel-btn text-[13px] py-2 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-md whitespace-nowrap"
                  >
                    🏆 RETURN TO SEASON HUB &amp; STANDINGS →
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      onOpenStageRaceEditor();
                    }}
                    className="pixel-btn text-[13px] py-2 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-md whitespace-nowrap"
                  >
                    🏆 SETUP ANOTHER TOUR
                  </button>
                )
              ) : (
                <button
                  type="button"
                  data-testid="tour-next-stage-btn"
                  onClick={() => {
                    soundManager.playClick();
                    onStartNextStage();
                  }}
                  className="pixel-btn text-[13px] py-2 px-5 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-bold cursor-pointer shadow-md whitespace-nowrap"
                >
                  {onReturnToCareerHub
                    ? `CONTINUE TO STAGE ${saveData.currentStageIndex + 1}${nextStage?.name ? `: ${nextStage.name}` : ''} →`
                    : `NEXT STAGE: ${nextStage?.name || `STAGE ${saveData.currentStageIndex + 1}`} →`}
                </button>
              )}
            </div>
          </div>
      </div>
    </div>
  );
};
