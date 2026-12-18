/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { TourDivision, TrainerRaceEventKind, TrainerRaceRecord } from '../game/types.ts';
import {
  computeCareerPalmares,
  computeCoursePRs,
  computeTrophyCabinet,
  formatDurationClock,
  formatOrdinalRank,
  formatRaceMakeupLabel,
  triggerTrainerHistoryJsonDownload,
} from '../game/trainerRaceHistory.ts';
import { getCountryFlag } from '../game/roster.ts';
import { soundManager } from '../game/audio.ts';
import { RecentFitBackupsList } from './RecentFitBackupsList.tsx';
import {
  type FitBackupSummaryRecord,
  MAX_FIT_BACKUPS,
} from '../game/fitBackupVault.ts';
import type { IntervalsStatus } from '../game/intervalsClient.ts';
import type { StravaStatus, StravaUploadStage } from '../game/stravaService.ts';
import {
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  HardDrive,
  Link2,
  Loader2,
  RefreshCw,
} from 'lucide-react';

interface TrainerRaceHistoryModalProps {
  isOpen: boolean;
  records: TrainerRaceRecord[];
  initialRecordId?: string | null;
  onUpdateNote: (recordId: string, notes: string) => void;
  onDeleteRecord: (recordId: string) => void;
  onImportJsonText: (rawText: string) => {
    ok: boolean;
    added: number;
    skipped: number;
    error?: string;
  };
  onOpenTrainerSetup?: () => void;
  onClose: () => void;
  fitBackups?: FitBackupSummaryRecord[];
  intervalsStatus?: IntervalsStatus;
  uploadingBackupId?: string | null;
  onDownloadFitBackup?: (backupId: string) => void;
  onUploadFitBackup?: (backupId: string) => void;
  onConnectIntervals?: () => void;
  onDeleteFitBackup?: (backupId: string) => void;
  stravaStatus?: StravaStatus;
  uploadingStravaBackupId?: string | null;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadFitBackupToStrava?: (backupId: string) => void;
  onConnectStrava?: () => void;
}

type HistoryTab = 'palmares' | 'log' | 'prs' | 'trophies' | 'fit-backups';
type KindFilter = 'all' | TrainerRaceEventKind;
type DivisionFilter = 'all' | TourDivision;
type ResultFilter = 'all' | 'wins' | 'podiums';
type PrSortMode = 'attempts' | 'fastest' | 'best-rank' | 'best-np' | 'recent';

function formatShortDate(epochMs: number): string {
  try {
    return new Date(epochMs).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

function formatTotalHours(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours === 0) return `${mins}m`;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

function getRankToneClass(rank: number): string {
  if (rank === 1) return 'text-[#FFD700]';
  if (rank === 2) return 'text-slate-200';
  if (rank === 3) return 'text-amber-400';
  return 'text-[#00E5FF]';
}

function getRankPrefix(rank: number): string {
  if (rank === 1) return '🥇';
  if (rank === 2) return '🥈';
  if (rank === 3) return '🥉';
  return `#${rank}`;
}

export const TrainerRaceHistoryModal: React.FC<TrainerRaceHistoryModalProps> = ({
  isOpen,
  records,
  initialRecordId = null,
  onUpdateNote,
  onDeleteRecord,
  onImportJsonText,
  onOpenTrainerSetup,
  onClose,
  fitBackups = [],
  intervalsStatus,
  uploadingBackupId = null,
  onDownloadFitBackup,
  onUploadFitBackup,
  onConnectIntervals,
  onDeleteFitBackup,
  stravaStatus,
  uploadingStravaBackupId = null,
  stravaUploadPhase = null,
  onUploadFitBackupToStrava,
  onConnectStrava,
}) => {
  const [activeTab, setActiveTab] = useState<HistoryTab>('palmares');
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(initialRecordId);

  // Race Log filters
  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [divisionFilter, setDivisionFilter] = useState<DivisionFilter>('all');
  const [resultFilter, setResultFilter] = useState<ResultFilter>('all');

  // Course PR sorting
  const [prSort, setPrSort] = useState<PrSortMode>('attempts');

  // Detail note editing & delete confirmation
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSavedFeedback, setNoteSavedFeedback] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Backup import/export feedback
  const [statusBanner, setStatusBanner] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedRecordId(initialRecordId ?? null);
      setConfirmDeleteId(null);
      setStatusBanner(null);
    }
  }, [isOpen, initialRecordId]);

  const selectedRecord = useMemo(
    () => (selectedRecordId ? records.find((r) => r.id === selectedRecordId) ?? null : null),
    [records, selectedRecordId]
  );

  useEffect(() => {
    setNoteDraft(selectedRecord?.notes ?? '');
    setNoteSavedFeedback(false);
    setConfirmDeleteId(null);
  }, [selectedRecord?.id, selectedRecord?.notes]);

  const palmares = useMemo(() => computeCareerPalmares(records), [records]);
  const coursePRs = useMemo(() => computeCoursePRs(records), [records]);
  const trophies = useMemo(() => computeTrophyCabinet(records), [records]);

  const filteredLogRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return records.filter((r) => {
      if (kindFilter !== 'all' && r.eventKind !== kindFilter) return false;
      if (divisionFilter !== 'all' && r.division !== divisionFilter) return false;
      if (resultFilter === 'wins' && r.playerRank !== 1) return false;
      if (resultFilter === 'podiums' && r.playerRank > 3) return false;
      if (q) {
        const hay = `${r.courseName} ${r.tourName || ''} ${r.riderName} ${r.riderTeam} ${r.winnerName} ${r.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, searchQuery, kindFilter, divisionFilter, resultFilter]);

  const sortedCoursePRs = useMemo(() => {
    const list = [...coursePRs];
    switch (prSort) {
      case 'fastest':
        return list.sort((a, b) => a.fastestTimeSec - b.fastestTimeSec);
      case 'best-rank':
        return list.sort((a, b) => a.bestRank - b.bestRank || a.fastestTimeSec - b.fastestTimeSec);
      case 'best-np':
        return list.sort((a, b) => b.bestNormalizedPowerWatts - a.bestNormalizedPowerWatts);
      case 'recent':
        return list.sort((a, b) => b.latestCompletedAt - a.latestCompletedAt);
      case 'attempts':
      default:
        return list.sort((a, b) => b.attempts - a.attempts || b.latestCompletedAt - a.latestCompletedAt);
    }
  }, [coursePRs, prSort]);

  const linkedTourStages = useMemo(() => {
    if (!selectedRecord?.tourRunId || selectedRecord.eventKind !== 'tour-overall') return [];
    return records
      .filter(
        (r) => r.eventKind === 'tour-stage' && r.tourRunId === selectedRecord.tourRunId
      )
      .sort((a, b) => (a.stageNumber ?? 0) - (b.stageNumber ?? 0));
  }, [records, selectedRecord]);

  if (!isOpen) return null;

  const handleExportJson = () => {
    soundManager.playClick();
    if (records.length === 0) {
      setStatusBanner({
        tone: 'error',
        message: 'No trainer race records to export yet.',
      });
      return;
    }
    const filename = triggerTrainerHistoryJsonDownload(records);
    setStatusBanner({
      tone: 'success',
      message: filename
        ? `Exported ${records.length} race record${records.length === 1 ? '' : 's'} to ${filename}.`
        : `Exported ${records.length} race record${records.length === 1 ? '' : 's'}.`,
    });
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const result = onImportJsonText(text);
      if (!result.ok) {
        setStatusBanner({
          tone: 'error',
          message: result.error || 'Could not import backup file.',
        });
      } else {
        setStatusBanner({
          tone: 'success',
          message:
            result.added > 0
              ? `Imported ${result.added} new race${result.added === 1 ? '' : 's'}${
                  result.skipped > 0 ? ` · ${result.skipped} duplicate${result.skipped === 1 ? '' : 's'} skipped` : ''
                }.`
              : `Backup verified · all ${result.skipped} record${result.skipped === 1 ? '' : 's'} already in history.`,
        });
      }
    };
    reader.onerror = () => {
      setStatusBanner({
        tone: 'error',
        message: 'Failed to read the selected JSON file.',
      });
    };
    reader.readAsText(file);
  };

  const openDetail = (recordId: string) => {
    soundManager.playClick();
    setSelectedRecordId(recordId);
  };

  const clearLogFilters = () => {
    setSearchQuery('');
    setKindFilter('all');
    setDivisionFilter('all');
    setResultFilter('all');
  };

  return (
    <div
      data-testid="trainer-race-history-modal"
      className="fixed inset-0 z-50 bg-[#070B14]/88 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
    >
      <div className="max-w-5xl w-full pixel-box-navy overflow-hidden relative z-10 shadow-2xl my-auto max-h-[92vh] flex flex-col text-slate-100">
        <div className="racing-stripe-bar flex-shrink-0" />

        <div className="p-4 sm:p-6 flex flex-col flex-1 min-h-0">
          {/* Header Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b-2 border-[#2C3B59] flex-shrink-0">
            <div className="min-w-0">
              <div className="font-mono text-xs text-[#00E5FF] tracking-wide">
                Bluetooth Smart Trainer Career Log
              </div>
              <h2 className="font-pixel text-[20px] sm:text-[23px] text-[#FFD700] leading-tight">
                TRAINER RACE HISTORY &amp; PALMARES
              </h2>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                className="hidden"
                data-testid="history-import-file-input"
              />
              <button
                type="button"
                data-testid="history-import-btn"
                onClick={() => {
                  soundManager.playClick();
                  fileInputRef.current?.click();
                }}
                className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                Import JSON
              </button>
              <button
                type="button"
                data-testid="history-export-btn"
                onClick={handleExportJson}
                disabled={records.length === 0}
                className="pixel-btn text-xs py-1.5 px-3 bg-[#007FA3] hover:bg-[#0099C2] text-white font-mono font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                Export JSON
              </button>
              <button
                type="button"
                data-testid="history-close-btn"
                onClick={() => {
                  soundManager.playClick();
                  onClose();
                }}
                className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-[#FFD700] border-[#3A4D73] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                Close
              </button>
            </div>
          </div>

          {/* Inline Import / Export Status Banner */}
          {statusBanner && (
            <div
              data-testid="history-status-banner"
              className={`mt-3 px-3 py-2 border font-mono text-xs flex items-center justify-between gap-2 flex-shrink-0 ${
                statusBanner.tone === 'success'
                  ? 'bg-emerald-950/75 border-emerald-500/70 text-emerald-200'
                  : 'bg-rose-950/75 border-rose-500/70 text-rose-200'
              }`}
            >
              <span>{statusBanner.message}</span>
              <button
                type="button"
                onClick={() => setStatusBanner(null)}
                className="text-xs underline opacity-80 hover:opacity-100 cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Primary Segmented Navigation Tabs (or Back from Race Detail) */}
          {!selectedRecord ? (
            <div className="mt-3 mb-4 flex items-center justify-between gap-3 flex-wrap border-b border-[#2C3B59] pb-2.5 flex-shrink-0">
              <div
                role="tablist"
                aria-label="Race History Sections"
                className="inline-flex flex-wrap gap-1 bg-[#121824] p-1 border border-[#2C3B59]"
              >
                {(
                  [
                    { id: 'palmares', label: 'Palmares' },
                    { id: 'log', label: `Race Log (${records.length})` },
                    { id: 'prs', label: `Course PRs (${coursePRs.length})` },
                    { id: 'trophies', label: `Trophy Cabinet (${trophies.totalHonoursCount})` },
                    { id: 'fit-backups', label: `FIT Backups (${fitBackups.length}/${MAX_FIT_BACKUPS})` },
                  ] as Array<{ id: HistoryTab; label: string }>
                ).map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-testid={`history-tab-${tab.id}`}
                      onClick={() => {
                        soundManager.playClick();
                        setActiveTab(tab.id);
                      }}
                      className={`px-3 py-1.5 font-mono text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-[#FFD700] text-[#121824]'
                          : 'text-slate-300 hover:text-white hover:bg-[#1E2940]'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {records.length > 0 && (
                <div className="font-mono text-xs text-slate-400 tabular-nums">
                  {palmares.totalRaces} race{palmares.totalRaces === 1 ? '' : 's'}
                  <span aria-hidden="true"> · </span>
                  {palmares.wins} win{palmares.wins === 1 ? '' : 's'}
                  <span aria-hidden="true"> · </span>
                  {palmares.totalDistanceKm.toFixed(1)} km
                </div>
              )}
            </div>
          ) : (
            <div className="mt-3 mb-4 flex items-center justify-between gap-2 border-b border-[#2C3B59] pb-2.5 flex-shrink-0">
              <button
                type="button"
                data-testid="history-detail-back-btn"
                onClick={() => {
                  soundManager.playClick();
                  setSelectedRecordId(null);
                }}
                className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-mono font-bold cursor-pointer whitespace-nowrap shrink-0"
              >
                ← Back to {activeTab === 'prs' ? 'Course PRs' : activeTab === 'trophies' ? 'Trophy Cabinet' : activeTab === 'log' ? 'Race Log' : 'Palmares'}
              </button>
              <div className="font-mono text-xs text-slate-400 truncate">
                {formatShortDate(selectedRecord.completedAt)}
                <span aria-hidden="true"> · </span>
                {selectedRecord.division === 'womens' ? "Women's WorldTour" : "Men's WorldTour"}
                <span aria-hidden="true"> · </span>
                {formatRaceMakeupLabel(selectedRecord.raceMakeup, selectedRecord.eventKind)}
              </div>
            </div>
          )}

          {/* Scrollable Content Viewport */}
          <div className="flex-1 overflow-y-auto pr-1 min-h-0">
            {/* FIT BACKUPS TAB (accessible even when Trainer Race History is empty) */}
            {!selectedRecord && activeTab === 'fit-backups' ? (
              <div data-testid="history-fit-backups-panel" className="space-y-3">
                {intervalsStatus &&
                onDownloadFitBackup &&
                onUploadFitBackup &&
                onConnectIntervals &&
                onDeleteFitBackup ? (
                  <RecentFitBackupsList
                    backups={fitBackups}
                    intervalsStatus={intervalsStatus}
                    uploadingBackupId={uploadingBackupId}
                    onDownloadBackup={onDownloadFitBackup}
                    onUploadBackup={onUploadFitBackup}
                    onConnectIntervals={onConnectIntervals}
                    onDeleteBackup={onDeleteFitBackup}
                    stravaStatus={stravaStatus}
                    uploadingStravaBackupId={uploadingStravaBackupId}
                    stravaUploadPhase={stravaUploadPhase}
                    onUploadBackupToStrava={onUploadFitBackupToStrava}
                    onConnectStrava={onConnectStrava}
                  />
                ) : null}
              </div>
            ) : records.length === 0 && !selectedRecord ? (
              /* EMPTY ZERO-STATE */
              <div
                data-testid="history-empty-state"
                className="p-8 sm:p-10 bg-[#121824] border-2 border-[#2C3B59] text-center space-y-4"
              >
                <div className="text-4xl">🏆</div>
                <div className="space-y-1.5 max-w-lg mx-auto">
                  <h3 className="font-pixel text-base sm:text-lg text-[#FFD700]">
                    NO TRAINER RACES LOGGED YET
                  </h3>
                  <p className="font-outfit text-sm text-slate-300 leading-relaxed">
                    Every completed Single Race and Stage Race ridden with a connected Bluetooth Smart Trainer is saved here automatically with your finish rank, podium results, course PRs, and power telemetry.
                  </p>
                  <p className="font-mono text-xs text-slate-400">
                    Training rides and AI simulation runs are excluded to keep your palmares authentic.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
                  {onOpenTrainerSetup && (
                    <button
                      type="button"
                      onClick={() => {
                        soundManager.playClick();
                        onClose();
                        onOpenTrainerSetup();
                      }}
                      className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-gradient-to-b from-[#FFD700] to-[#FF8C00] hover:from-[#FFE44D] hover:to-[#FFA01A] text-[#121824] font-pixel font-bold cursor-pointer whitespace-nowrap"
                    >
                      Connect Smart Trainer
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      soundManager.playClick();
                      fileInputRef.current?.click();
                    }}
                    className="pixel-btn text-xs sm:text-sm py-2 px-4 bg-[#243049] hover:bg-[#2F3E5E] text-slate-100 border-[#3A4D73] font-mono font-bold cursor-pointer whitespace-nowrap"
                  >
                    Import Backup JSON
                  </button>
                </div>
              </div>
            ) : selectedRecord ? (
              /* RACE DETAIL INSPECTOR */
              <div data-testid="history-race-detail" className="space-y-5">
                {/* Summary Header Strip */}
                <div className="bg-[#121824] border-2 border-[#2C3B59] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="font-mono text-xs text-slate-400">
                      {selectedRecord.eventKind === 'tour-stage' && selectedRecord.tourName
                        ? `${selectedRecord.tourName} · Stage ${selectedRecord.stageNumber ?? 1}/${selectedRecord.totalStages ?? 1}`
                        : selectedRecord.eventKind === 'tour-overall'
                        ? `Multi-Stage Tour Classification · ${selectedRecord.tourSummary?.stagesCompleted ?? selectedRecord.totalStages ?? 0} Stages`
                        : formatRaceMakeupLabel(selectedRecord.raceMakeup, selectedRecord.eventKind)}
                      <span aria-hidden="true"> · </span>
                      <span className="capitalize">{selectedRecord.difficulty}</span>
                    </div>
                    <h3 className="font-pixel text-lg sm:text-xl text-white truncate">
                      {selectedRecord.courseName}
                    </h3>
                    <div className="font-mono text-xs text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                      <span>{getCountryFlag(selectedRecord.riderNationality)} {selectedRecord.riderName}</span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span className="text-slate-400">{selectedRecord.riderTeam}</span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span>{selectedRecord.distanceKm.toFixed(1)} km</span>
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span>+{selectedRecord.ascentMeters.toLocaleString()} m</span>
                      {selectedRecord.telemetry.trainerName && (
                        <>
                          <span aria-hidden="true" className="text-slate-500">·</span>
                          <span className="text-emerald-300">{selectedRecord.telemetry.trainerName}</span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-500">·</span>
                      <span className="text-slate-400">CP {selectedRecord.telemetry.userCpWattsAtRace}W</span>
                    </div>
                  </div>

                  <div className="text-left sm:text-right shrink-0 border-t sm:border-t-0 sm:border-l border-[#2C3B59] pt-3 sm:pt-0 sm:pl-4 tabular-nums">
                    <div className={`font-pixel text-2xl sm:text-3xl ${getRankToneClass(selectedRecord.playerRank)}`}>
                      {selectedRecord.playerRank === 1 ? '🥇 ' : selectedRecord.playerRank === 2 ? '🥈 ' : selectedRecord.playerRank === 3 ? '🥉 ' : ''}
                      {formatOrdinalRank(selectedRecord.playerRank)}
                      <span className="text-sm text-slate-400 font-mono"> / {selectedRecord.fieldSize}</span>
                    </div>
                    <div className="font-mono text-xs text-slate-300 mt-0.5">
                      {formatDurationClock(selectedRecord.playerFinishTimeSec)}
                      <span aria-hidden="true"> · </span>
                      <span className="text-[#00E5FF] font-bold">{selectedRecord.playerDeltaText}</span>
                    </div>
                  </div>
                </div>

                {/* Matching Recent FIT File Backup Bar (when among the 5 newest backups) */}
                {(() => {
                  const matchingBackup = fitBackups.find((b) => {
                    const timeDeltaMs = Math.abs(b.createdAt - selectedRecord.completedAt);
                    const sameRoute =
                      b.routeName.toLowerCase().includes(selectedRecord.courseName.toLowerCase()) ||
                      selectedRecord.courseName.toLowerCase().includes(b.routeName.toLowerCase());
                    return timeDeltaMs <= 2 * 60 * 60 * 1000 && sameRoute;
                  });
                  if (!matchingBackup || !onDownloadFitBackup || !onUploadFitBackup) return null;
                  const isUploading = uploadingBackupId === matchingBackup.id;
                  const isUploaded = matchingBackup.intervalsUploadStatus === 'uploaded';
                  const isError = matchingBackup.intervalsUploadStatus === 'error';
                  const isStravaUploading = uploadingStravaBackupId === matchingBackup.id;
                  const isStravaUploaded = matchingBackup.stravaUploadStatus === 'uploaded';
                  const isStravaTimeout = matchingBackup.stravaUploadStatus === 'processing_timeout';
                  const isStravaError = matchingBackup.stravaUploadStatus === 'error';

                  return (
                    <div className="bg-[#0B0F1A] border border-[#2C3B59] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 font-mono text-xs">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
                        <span className="text-slate-200 font-bold truncate">
                          Local .FIT Backup Ready
                        </span>
                        {isUploaded && (
                          <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px]">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Intervals ✓</span>
                            {matchingBackup.intervalsActivityUrl && (
                              <a
                                href={matchingBackup.intervalsActivityUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-cyan-300 underline"
                              >
                                View <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </span>
                        )}
                        {isStravaUploaded && (
                          <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px]">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Strava ✓</span>
                            {matchingBackup.stravaActivityUrl && (
                              <a
                                href={matchingBackup.stravaActivityUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-cyan-300 underline"
                              >
                                View <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </span>
                        )}
                        {isStravaTimeout && (
                          <span className="inline-flex items-center gap-1 text-amber-300 text-[11px]">
                            <Loader2 className="w-3 h-3" />
                            <span>Processing on Strava</span>
                          </span>
                        )}
                        {isStravaError && matchingBackup.stravaLastError && (
                          <span className="text-rose-300 text-[11px] truncate max-w-[260px]">
                            {matchingBackup.stravaLastError}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => onDownloadFitBackup(matchingBackup.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#1A2234] hover:bg-[#232F46] text-slate-200 border border-[#2C3B59] font-bold cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Download .FIT</span>
                        </button>
                        {intervalsStatus?.available &&
                          (intervalsStatus.connected ? (
                            <button
                              type="button"
                              disabled={isUploading}
                              onClick={() => onUploadFitBackup(matchingBackup.id)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-cyan-950/70 hover:bg-cyan-900/80 text-cyan-200 border border-cyan-500/70 font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
                            >
                              {isUploading ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : isError ? (
                                <RefreshCw className="w-3.5 h-3.5" />
                              ) : (
                                <CloudUpload className="w-3.5 h-3.5" />
                              )}
                              <span>
                                {isUploading
                                  ? 'Uploading...'
                                  : isUploaded
                                  ? 'Re-upload Intervals'
                                  : isError
                                  ? 'Retry Intervals.icu'
                                  : 'Upload to Intervals.icu'}
                              </span>
                            </button>
                          ) : (
                            onConnectIntervals && (
                              <button
                                type="button"
                                onClick={onConnectIntervals}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#1A2234] hover:bg-[#232F46] text-amber-300 border border-amber-500/50 font-bold cursor-pointer whitespace-nowrap"
                              >
                                <Link2 className="w-3.5 h-3.5" />
                                <span>Connect Intervals.icu</span>
                              </button>
                            )
                          ))}
                        {stravaStatus?.available &&
                          (stravaStatus.connected ? (
                            onUploadFitBackupToStrava && (
                              <button
                                type="button"
                                data-testid="history-detail-upload-strava-btn"
                                disabled={isStravaUploading}
                                onClick={() => onUploadFitBackupToStrava(matchingBackup.id)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#FC4C02]/20 hover:bg-[#FC4C02]/35 text-[#FFA07A] border border-[#FC4C02]/70 font-bold cursor-pointer whitespace-nowrap disabled:opacity-60"
                              >
                                {isStravaUploading ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : isStravaError ? (
                                  <RefreshCw className="w-3.5 h-3.5" />
                                ) : (
                                  <CloudUpload className="w-3.5 h-3.5" />
                                )}
                                <span>
                                  {isStravaUploading
                                    ? stravaUploadPhase === 'processing'
                                      ? 'Processing on Strava...'
                                      : 'Uploading...'
                                    : isStravaUploaded
                                    ? 'Re-upload Strava'
                                    : isStravaError
                                    ? 'Retry Strava'
                                    : 'Upload to Strava'}
                                </span>
                              </button>
                            )
                          ) : (
                            onConnectStrava && (
                              <button
                                type="button"
                                disabled={!stravaStatus.configured}
                                onClick={onConnectStrava}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#1A2234] hover:bg-[#232F46] text-[#FF8A5C] border border-[#FC4C02]/50 font-bold cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                <Link2 className="w-3.5 h-3.5" />
                                <span>
                                  {stravaStatus.configured ? 'Connect Strava' : 'Strava Unset'}
                                </span>
                              </button>
                            )
                          ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Tour Overall Classification Summary (for Completed Tours) */}
                {selectedRecord.eventKind === 'tour-overall' && selectedRecord.tourSummary && (
                  <div className="bg-[#121824] border-2 border-[#FFD700]/50 p-4 space-y-3">
                    <div className="font-pixel text-xs text-[#FFD700]">
                      FINAL TOUR CLASSIFICATIONS &amp; JERSEYS
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                      <div className="bg-[#1A2234] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">GC Standing</div>
                        <div className="text-lg font-bold text-[#FFD700]">
                          {formatOrdinalRank(selectedRecord.tourSummary.gcRank)}
                        </div>
                        <div className="text-xs text-slate-300">{selectedRecord.tourSummary.gcGapText}</div>
                      </div>
                      <div className="bg-[#1A2234] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">KOM Polka-Dot</div>
                        <div className="text-lg font-bold text-rose-400">
                          {formatOrdinalRank(selectedRecord.tourSummary.komRank)}
                        </div>
                        <div className="text-xs text-slate-300">{selectedRecord.tourSummary.komPoints} pts</div>
                      </div>
                      <div className="bg-[#1A2234] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">Sprint Green</div>
                        <div className="text-lg font-bold text-emerald-400">
                          {formatOrdinalRank(selectedRecord.tourSummary.sprintRank)}
                        </div>
                        <div className="text-xs text-slate-300">{selectedRecord.tourSummary.sprintPoints} pts</div>
                      </div>
                      <div className="bg-[#1A2234] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">Stage Wins</div>
                        <div className="text-lg font-bold text-[#00E5FF]">
                          {selectedRecord.tourSummary.stageWinCount}
                        </div>
                        <div className="text-xs text-slate-300">
                          {selectedRecord.tourSummary.trainerStagesCompleted}/{selectedRecord.tourSummary.stagesCompleted} trainer stages
                        </div>
                      </div>
                    </div>

                    {selectedRecord.tourSummary.jerseysWon.length > 0 && (
                      <div className="pt-2 border-t border-[#2C3B59] font-mono text-xs text-[#FFD700] font-bold">
                        Jerseys Won:{' '}
                        {selectedRecord.tourSummary.jerseysWon
                          .map((j) =>
                            j === 'gc'
                              ? '🟡 Overall GC Champion'
                              : j === 'kom'
                              ? '🔴 King/Queen of the Mountains'
                              : '🟢 Points Classification'
                          )
                          .join(' · ')}
                      </div>
                    )}
                  </div>
                )}

                {/* Trainer Physiological Telemetry Grid */}
                <div className="space-y-2">
                  <div className="font-pixel text-xs text-[#00E5FF]">
                    TRAINER POWER &amp; PHYSIOLOGY
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2.5 font-mono tabular-nums">
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Avg Power</div>
                      <div className="text-base font-bold text-[#00E5FF]">
                        {selectedRecord.telemetry.avgPowerWatts} W
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Normalized Power</div>
                      <div className="text-base font-bold text-[#FFD700]">
                        {selectedRecord.telemetry.normalizedPowerWatts} W
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Peak Power</div>
                      <div className="text-base font-bold text-white">
                        {selectedRecord.telemetry.maxPowerWatts} W
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Total Work</div>
                      <div className="text-base font-bold text-emerald-400">
                        {selectedRecord.telemetry.totalWorkKj.toLocaleString()} kJ
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Work &gt; CP</div>
                      <div className="text-base font-bold text-amber-300">
                        {selectedRecord.telemetry.aboveCpKj.toFixed(1)} kJ
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Avg Speed</div>
                      <div className="text-base font-bold text-white">
                        {selectedRecord.telemetry.avgSpeedKph.toFixed(1)} km/h
                      </div>
                    </div>
                    <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                      <div className="text-[11px] text-slate-400">Avg / Max Cadence</div>
                      <div className="text-base font-bold text-slate-200">
                        {selectedRecord.telemetry.avgCadenceRpm} / {selectedRecord.telemetry.maxCadenceRpm} rpm
                      </div>
                    </div>
                    {selectedRecord.telemetry.avgHeartRateBpm !== undefined && (
                      <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">Avg / Max HR</div>
                        <div className="text-base font-bold text-rose-400">
                          {selectedRecord.telemetry.avgHeartRateBpm}
                          {selectedRecord.telemetry.maxHeartRateBpm
                            ? ` / ${selectedRecord.telemetry.maxHeartRateBpm}`
                            : ''}{' '}
                          bpm
                        </div>
                      </div>
                    )}
                    {selectedRecord.telemetry.intensityFactor !== undefined && (
                      <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">Intensity Factor</div>
                        <div className="text-base font-bold text-slate-200">
                          {selectedRecord.telemetry.intensityFactor.toFixed(2)} IF
                        </div>
                      </div>
                    )}
                    {selectedRecord.telemetry.trainingStressScore !== undefined && (
                      <div className="bg-[#121824] border border-[#2C3B59] p-2.5">
                        <div className="text-[11px] text-slate-400">Training Stress</div>
                        <div className="text-base font-bold text-[#FFD700]">
                          {Math.round(selectedRecord.telemetry.trainingStressScore)} TSS
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Linked Stages (for Completed Tours) */}
                {linkedTourStages.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-pixel text-xs text-[#FFD700]">
                      STAGE-BY-STAGE BREAKDOWN ({linkedTourStages.length} TRAINER STAGES)
                    </div>
                    <div className="border border-[#2C3B59] bg-[#121824] divide-y divide-[#2C3B59]/70 font-mono text-xs">
                      {linkedTourStages.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => openDetail(st.id)}
                          className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left hover:bg-[#1E2940] transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <span className="text-[#FFD700] font-bold mr-2">
                              Stage {st.stageNumber}
                            </span>
                            <span className="text-white font-semibold">{st.courseName}</span>
                            <span className="text-slate-400 ml-2">
                              {st.distanceKm.toFixed(1)} km · +{st.ascentMeters} m
                            </span>
                          </div>
                          <div className="shrink-0 flex items-center gap-3 tabular-nums">
                            <span className="text-[#00E5FF]">
                              NP {st.telemetry.normalizedPowerWatts}W
                            </span>
                            <span className={`font-bold ${getRankToneClass(st.playerRank)}`}>
                              {getRankPrefix(st.playerRank)} ({st.playerDeltaText})
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Official Classification Table */}
                {selectedRecord.topFinishers.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-pixel text-xs text-[#FFD700]">
                      {selectedRecord.eventKind === 'tour-overall'
                        ? 'FINAL GENERAL CLASSIFICATION (TOP 10)'
                        : 'OFFICIAL RACE CLASSIFICATION'}
                    </div>
                    <div className="border border-[#2C3B59] bg-[#121824] overflow-x-auto">
                      <table className="w-full border-collapse font-mono text-xs tabular-nums">
                        <thead className="bg-[#0B0F1A] text-slate-400 border-b border-[#2C3B59] text-left">
                          <tr>
                            <th className="py-2 px-3 w-14">Pos</th>
                            <th className="py-2 px-3">Rider</th>
                            <th className="py-2 px-3">Team</th>
                            <th className="py-2 px-3 text-right">Time / Gap</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2C3B59]/70">
                          {selectedRecord.topFinishers.map((f) => (
                            <tr
                              key={`${f.riderId}-${f.rank}`}
                              className={
                                f.isPlayer
                                  ? 'bg-[#243049] font-bold text-white'
                                  : f.rank === 1
                                  ? 'bg-[#262112]'
                                  : 'hover:bg-[#1A2234]'
                              }
                            >
                              <td className={`py-2 px-3 font-bold ${getRankToneClass(f.rank)}`}>
                                {getRankPrefix(f.rank)}
                              </td>
                              <td className="py-2 px-3 text-white">
                                <span className="mr-1.5">{getCountryFlag(f.nationality)}</span>
                                <span
                                  className="inline-block w-2.5 h-2.5 border border-white/40 mr-1.5 align-middle"
                                  style={{ backgroundColor: f.jerseyColor }}
                                />
                                <span>{f.name}</span>
                                {f.isPlayer && (
                                  <span className="ml-2 text-[#FFD700] font-pixel text-[10px]">
                                    (YOU)
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-slate-400">{f.team}</td>
                              <td className="py-2 px-3 text-right text-[#00E5FF] font-semibold">
                                {f.rank === 1
                                  ? formatDurationClock(f.finishTimeSec)
                                  : f.deltaText}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Race Notes & Delete Controls */}
                <div className="bg-[#121824] border border-[#2C3B59] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="history-race-note-input"
                      className="font-pixel text-xs text-slate-200"
                    >
                      RACE NOTES
                    </label>
                    {noteSavedFeedback && (
                      <span className="font-mono text-xs text-emerald-400 font-bold">
                        ✓ Note saved
                      </span>
                    )}
                  </div>
                  <textarea
                    id="history-race-note-input"
                    data-testid="history-note-input"
                    rows={2}
                    value={noteDraft}
                    onChange={(e) => {
                      setNoteDraft(e.target.value);
                      setNoteSavedFeedback(false);
                    }}
                    placeholder="Add pacing notes, attack timing, gearing feel, or nutrition takeaways..."
                    className="w-full bg-[#0B0F1A] border border-[#2C3B59] focus:border-[#00E5FF] focus:outline-hidden p-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 resize-y"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      data-testid="history-save-note-btn"
                      onClick={() => {
                        soundManager.playClick();
                        onUpdateNote(selectedRecord.id, noteDraft);
                        setNoteSavedFeedback(true);
                      }}
                      className="pixel-btn text-xs py-1.5 px-3 bg-[#007FA3] hover:bg-[#0099C2] text-white font-mono font-bold cursor-pointer whitespace-nowrap"
                    >
                      Save Note
                    </button>

                    {confirmDeleteId === selectedRecord.id ? (
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-rose-300">
                          Delete this record?
                        </span>
                        <button
                          type="button"
                          data-testid="history-confirm-delete-btn"
                          onClick={() => {
                            soundManager.playClick();
                            const idToDelete = selectedRecord.id;
                            setSelectedRecordId(null);
                            setConfirmDeleteId(null);
                            onDeleteRecord(idToDelete);
                          }}
                          className="pixel-btn text-xs py-1.5 px-3 bg-[#E52521] hover:bg-red-500 text-white font-mono font-bold cursor-pointer whitespace-nowrap"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-slate-200 border-[#3A4D73] font-mono cursor-pointer whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        data-testid="history-delete-btn"
                        onClick={() => {
                          soundManager.playClick();
                          setConfirmDeleteId(selectedRecord.id);
                        }}
                        className="pixel-btn text-xs py-1.5 px-3 bg-[#E52521]/20 hover:bg-[#E52521]/35 text-rose-300 border-[#E52521]/70 font-mono font-bold cursor-pointer whitespace-nowrap"
                      >
                        Delete Entry
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* MAIN 4 TABS */
              <>
                {/* TAB 1: PALMARES OVERVIEW */}
                {activeTab === 'palmares' && (
                  <div data-testid="history-palmares-panel" className="space-y-5">
                    {/* Career KPI Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                      <div className="bg-[#121824] border-2 border-[#2C3B59] p-3">
                        <div className="text-xs text-slate-400">Races Completed</div>
                        <div className="font-pixel text-2xl text-white mt-0.5">
                          {palmares.totalRaces}
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {palmares.singleRaceCount} single · {palmares.tourStageCount} stages · {palmares.completedToursCount} tours
                        </div>
                      </div>

                      <div className="bg-[#121824] border-2 border-[#FFD700]/65 p-3">
                        <div className="text-xs text-slate-400">Victories &amp; Podiums</div>
                        <div className="font-pixel text-2xl text-[#FFD700] mt-0.5">
                          {palmares.wins}{' '}
                          <span className="text-sm font-mono text-slate-300">
                            ({palmares.podiums} podiums)
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {palmares.winRatePercent}% win rate
                          {palmares.averageRank !== null ? ` · Avg #${palmares.averageRank}` : ''}
                        </div>
                      </div>

                      <div className="bg-[#121824] border-2 border-[#2C3B59] p-3">
                        <div className="text-xs text-slate-400">Distance &amp; Climbing</div>
                        <div className="font-pixel text-2xl text-[#00E5FF] mt-0.5">
                          {palmares.totalDistanceKm.toLocaleString(undefined, {
                            maximumFractionDigits: 1,
                          })}{' '}
                          <span className="text-sm font-mono">km</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          +{palmares.totalAscentMeters.toLocaleString()} m · {formatTotalHours(palmares.totalDurationSec)}
                        </div>
                      </div>

                      <div className="bg-[#121824] border-2 border-[#2C3B59] p-3">
                        <div className="text-xs text-slate-400">Trainer Power &amp; Work</div>
                        <div className="font-pixel text-2xl text-emerald-400 mt-0.5">
                          {palmares.bestNormalizedPowerWatts}
                          <span className="text-sm font-mono">W NP</span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Peak {palmares.bestPeakPowerWatts}W · {palmares.totalWorkKj.toLocaleString()} kJ
                        </div>
                      </div>
                    </div>

                    {/* Recent Trainer Results */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-pixel text-xs text-[#FFD700]">
                          RECENT TRAINER RESULTS
                        </h3>
                        <button
                          type="button"
                          onClick={() => {
                            soundManager.playClick();
                            setActiveTab('log');
                          }}
                          className="font-mono text-xs text-[#00E5FF] hover:underline cursor-pointer"
                        >
                          View full race log →
                        </button>
                      </div>

                      <div className="border-2 border-[#2C3B59] bg-[#121824] divide-y divide-[#2C3B59]/75">
                        {records.slice(0, 6).map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            data-testid={`history-row-${r.id}`}
                            onClick={() => openDetail(r.id)}
                            className="w-full px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-left hover:bg-[#1E2940] transition-colors cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={`font-pixel text-sm shrink-0 w-10 tabular-nums ${getRankToneClass(r.playerRank)}`}>
                                  {getRankPrefix(r.playerRank)}
                                </span>
                                <span className="font-pixel text-sm text-white truncate">
                                  {r.eventKind === 'tour-stage' && r.stageNumber
                                    ? `S${r.stageNumber}: ${r.courseName}`
                                    : r.courseName}
                                </span>
                              </div>
                              <div className="font-mono text-xs text-slate-400 pl-12 truncate">
                                {formatShortDate(r.completedAt)}
                                <span aria-hidden="true"> · </span>
                                {formatRaceMakeupLabel(r.raceMakeup, r.eventKind)}
                                <span aria-hidden="true"> · </span>
                                {r.division === 'womens' ? "Women's" : "Men's"}
                                <span aria-hidden="true"> · </span>
                                {r.riderName}
                                <span aria-hidden="true"> · </span>
                                {r.distanceKm.toFixed(1)} km
                              </div>
                            </div>

                            <div className="flex items-center gap-4 pl-12 sm:pl-0 shrink-0 font-mono text-xs tabular-nums">
                              <span className="text-slate-300">
                                {formatDurationClock(r.playerFinishTimeSec)}
                              </span>
                              <span className="text-[#00E5FF] font-bold w-16 text-right">
                                {r.telemetry.normalizedPowerWatts}W NP
                              </span>
                              <span className="text-slate-400 w-14 text-right">
                                {r.playerDeltaText}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Quick Split Preview: Top Course PRs & Trophy Highlights */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-[#121824] border border-[#2C3B59] p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h3 className="font-pixel text-xs text-[#00E5FF]">TOP COURSE PRS</h3>
                          <button
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              setActiveTab('prs');
                            }}
                            className="font-mono text-xs text-[#00E5FF] hover:underline cursor-pointer"
                          >
                            All {coursePRs.length} courses →
                          </button>
                        </div>
                        <div className="divide-y divide-[#2C3B59]/70 font-mono text-xs tabular-nums">
                          {coursePRs.slice(0, 4).map((pr) => (
                            <button
                              key={pr.courseKey}
                              type="button"
                              onClick={() => openDetail(pr.fastestTimeRecordId)}
                              className="w-full py-2 flex items-center justify-between gap-2 text-left hover:text-white cursor-pointer"
                            >
                              <div className="min-w-0">
                                <div className="text-slate-100 font-semibold truncate">
                                  {pr.courseName}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                  {pr.attempts} ride{pr.attempts === 1 ? '' : 's'} · Best {formatOrdinalRank(pr.bestRank)}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-[#FFD700] font-bold">
                                  {formatDurationClock(pr.fastestTimeSec)}
                                </div>
                                <div className="text-[11px] text-[#00E5FF]">
                                  {pr.bestNormalizedPowerWatts}W NP
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="bg-[#121824] border border-[#2C3B59] p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h3 className="font-pixel text-xs text-[#FFD700]">TROPHY CABINET</h3>
                          <button
                            type="button"
                            onClick={() => {
                              soundManager.playClick();
                              setActiveTab('trophies');
                            }}
                            className="font-mono text-xs text-[#FFD700] hover:underline cursor-pointer"
                          >
                            Open cabinet →
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums">
                          <div className="bg-[#1A2234] border border-[#2C3B59] p-2">
                            <div className="text-slate-400 text-[11px]">Tour GC Titles</div>
                            <div className="font-pixel text-base text-[#FFD700]">
                              🟡 {trophies.tourGcTitles.length}
                            </div>
                          </div>
                          <div className="bg-[#1A2234] border border-[#2C3B59] p-2">
                            <div className="text-slate-400 text-[11px]">Classic Wins</div>
                            <div className="font-pixel text-base text-white">
                              🏆 {trophies.classicWins.length}
                            </div>
                          </div>
                          <div className="bg-[#1A2234] border border-[#2C3B59] p-2">
                            <div className="text-slate-400 text-[11px]">Stage Wins</div>
                            <div className="font-pixel text-base text-[#00E5FF]">
                              🏁 {trophies.stageWins.length}
                            </div>
                          </div>
                          <div className="bg-[#1A2234] border border-[#2C3B59] p-2">
                            <div className="text-slate-400 text-[11px]">Milestones</div>
                            <div className="font-pixel text-base text-emerald-400">
                              {trophies.milestones.filter((m) => m.unlocked).length}/{trophies.milestones.length}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 2: RACE LOG */}
                {activeTab === 'log' && (
                  <div data-testid="history-log-panel" className="space-y-3">
                    {/* Search & Filter Controls */}
                    <div className="flex flex-wrap items-center gap-2 bg-[#121824] border border-[#2C3B59] p-2.5">
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search course, tour, rider, team, or notes..."
                        data-testid="history-log-search"
                        className="flex-1 min-w-[200px] bg-[#0B0F1A] border border-[#2C3B59] focus:border-[#00E5FF] focus:outline-hidden px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500"
                      />

                      <div className="inline-flex bg-[#0B0F1A] border border-[#2C3B59] p-0.5">
                        {(
                          [
                            { id: 'all', label: 'All' },
                            { id: 'single-race', label: 'Single' },
                            { id: 'tour-stage', label: 'Stages' },
                            { id: 'tour-overall', label: 'Tours' },
                          ] as Array<{ id: KindFilter; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setKindFilter(opt.id)}
                            className={`px-2 py-1 font-mono text-xs cursor-pointer whitespace-nowrap ${
                              kindFilter === opt.id
                                ? 'bg-[#00E5FF] text-[#121824] font-bold'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="inline-flex bg-[#0B0F1A] border border-[#2C3B59] p-0.5">
                        {(
                          [
                            { id: 'all', label: 'All Div' },
                            { id: 'mens', label: "Men's" },
                            { id: 'womens', label: "Women's" },
                          ] as Array<{ id: DivisionFilter; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setDivisionFilter(opt.id)}
                            className={`px-2 py-1 font-mono text-xs cursor-pointer whitespace-nowrap ${
                              divisionFilter === opt.id
                                ? 'bg-[#FFD700] text-[#121824] font-bold'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="inline-flex bg-[#0B0F1A] border border-[#2C3B59] p-0.5">
                        {(
                          [
                            { id: 'all', label: 'Any Rank' },
                            { id: 'wins', label: 'Wins' },
                            { id: 'podiums', label: 'Podiums' },
                          ] as Array<{ id: ResultFilter; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setResultFilter(opt.id)}
                            className={`px-2 py-1 font-mono text-xs cursor-pointer whitespace-nowrap ${
                              resultFilter === opt.id
                                ? 'bg-emerald-400 text-[#121824] font-bold'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {filteredLogRecords.length === 0 ? (
                      <div className="p-8 bg-[#121824] border border-[#2C3B59] text-center space-y-2 font-mono">
                        <div className="text-sm text-slate-200 font-bold">
                          No trainer races match your current filters.
                        </div>
                        <button
                          type="button"
                          onClick={clearLogFilters}
                          className="pixel-btn text-xs py-1.5 px-3 bg-[#243049] hover:bg-[#2F3E5E] text-[#00E5FF] border-[#3A4D73] font-bold cursor-pointer"
                        >
                          Clear Filters
                        </button>
                      </div>
                    ) : (
                      <div className="border-2 border-[#2C3B59] bg-[#121824] overflow-x-auto">
                        <table className="w-full border-collapse font-mono text-xs tabular-nums">
                          <thead className="bg-[#0B0F1A] text-slate-400 border-b border-[#2C3B59] text-left">
                            <tr>
                              <th className="py-2 px-3 w-16">Rank</th>
                              <th className="py-2 px-3">Course &amp; Event</th>
                              <th className="py-2 px-3">Rider</th>
                              <th className="py-2 px-3 text-right">Dist</th>
                              <th className="py-2 px-3 text-right">Time</th>
                              <th className="py-2 px-3 text-right">Avg / NP</th>
                              <th className="py-2 px-3 text-right">Work</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#2C3B59]/70">
                            {filteredLogRecords.map((r) => (
                              <tr
                                key={r.id}
                                onClick={() => openDetail(r.id)}
                                className="hover:bg-[#1E2940] transition-colors cursor-pointer"
                              >
                                <td className={`py-2.5 px-3 font-pixel font-bold whitespace-nowrap ${getRankToneClass(r.playerRank)}`}>
                                  {getRankPrefix(r.playerRank)}
                                  <span className="font-mono text-[10px] text-slate-500 ml-0.5">
                                    /{r.fieldSize}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 min-w-[200px]">
                                  <div className="text-white font-semibold truncate max-w-[280px]">
                                    {r.eventKind === 'tour-stage' && r.stageNumber
                                      ? `Stage ${r.stageNumber}: ${r.courseName}`
                                      : r.courseName}
                                  </div>
                                  <div className="text-[11px] text-slate-400 truncate max-w-[280px]">
                                    {formatShortDate(r.completedAt)}
                                    <span aria-hidden="true"> · </span>
                                    {formatRaceMakeupLabel(r.raceMakeup, r.eventKind)}
                                    <span aria-hidden="true"> · </span>
                                    {r.division === 'womens' ? "Women's" : "Men's"}
                                    {r.tourName && r.eventKind === 'tour-stage' ? ` · ${r.tourName}` : ''}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-slate-200 whitespace-nowrap">
                                  {getCountryFlag(r.riderNationality)} {r.riderName}
                                </td>
                                <td className="py-2.5 px-3 text-right text-slate-300 whitespace-nowrap">
                                  {r.distanceKm.toFixed(1)} km
                                </td>
                                <td className="py-2.5 px-3 text-right text-white whitespace-nowrap">
                                  {formatDurationClock(r.playerFinishTimeSec)}
                                </td>
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  <span className="text-slate-300">{r.telemetry.avgPowerWatts}W</span>
                                  <span className="text-slate-500"> / </span>
                                  <span className="text-[#00E5FF] font-bold">
                                    {r.telemetry.normalizedPowerWatts}W
                                  </span>
                                </td>
                                <td className="py-2.5 px-3 text-right text-emerald-400 whitespace-nowrap">
                                  {Math.round(r.telemetry.totalWorkKj)} kJ
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 3: COURSE PERSONAL RECORDS */}
                {activeTab === 'prs' && (
                  <div data-testid="history-prs-panel" className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-[#121824] border border-[#2C3B59] px-3 py-2">
                      <div className="font-mono text-xs text-slate-300">
                        Personal records across{' '}
                        <strong className="text-[#FFD700]">{coursePRs.length}</strong> unique{' '}
                        {coursePRs.length === 1 ? 'course' : 'courses'}. Click any course to inspect your fastest run.
                      </div>
                      <div className="inline-flex bg-[#0B0F1A] border border-[#2C3B59] p-0.5">
                        {(
                          [
                            { id: 'attempts', label: 'Most Raced' },
                            { id: 'fastest', label: 'Fastest' },
                            { id: 'best-rank', label: 'Best Rank' },
                            { id: 'best-np', label: 'Highest NP' },
                            { id: 'recent', label: 'Recent' },
                          ] as Array<{ id: PrSortMode; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setPrSort(opt.id)}
                            className={`px-2 py-1 font-mono text-xs cursor-pointer whitespace-nowrap ${
                              prSort === opt.id
                                ? 'bg-[#FFD700] text-[#121824] font-bold'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="border-2 border-[#2C3B59] bg-[#121824] overflow-x-auto">
                      <table className="w-full border-collapse font-mono text-xs tabular-nums">
                        <thead className="bg-[#0B0F1A] text-slate-400 border-b border-[#2C3B59] text-left">
                          <tr>
                            <th className="py-2 px-3">Course</th>
                            <th className="py-2 px-3 text-right">Rides</th>
                            <th className="py-2 px-3 text-right">Best Rank</th>
                            <th className="py-2 px-3 text-right">Fastest Time</th>
                            <th className="py-2 px-3 text-right">Best NP</th>
                            <th className="py-2 px-3 text-right">Best Speed</th>
                            <th className="py-2 px-3 text-right">Last Ridden</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#2C3B59]/70">
                          {sortedCoursePRs.map((pr) => (
                            <tr
                              key={pr.courseKey}
                              onClick={() => openDetail(pr.fastestTimeRecordId)}
                              className="hover:bg-[#1E2940] transition-colors cursor-pointer"
                            >
                              <td className="py-2.5 px-3">
                                <div className="text-white font-semibold">{pr.courseName}</div>
                                <div className="text-[11px] text-slate-400">
                                  {pr.distanceKm.toFixed(1)} km · +{pr.ascentMeters.toLocaleString()} m
                                  {pr.wins > 0 ? ` · ${pr.wins} win${pr.wins === 1 ? '' : 's'}` : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-300">
                                {pr.attempts}
                              </td>
                              <td className={`py-2.5 px-3 text-right font-bold ${getRankToneClass(pr.bestRank)}`}>
                                {getRankPrefix(pr.bestRank)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-[#FFD700] font-bold whitespace-nowrap">
                                {formatDurationClock(pr.fastestTimeSec)}
                              </td>
                              <td className="py-2.5 px-3 text-right text-[#00E5FF] font-bold whitespace-nowrap">
                                {pr.bestNormalizedPowerWatts}W
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-200 whitespace-nowrap">
                                {pr.bestAvgSpeedKph.toFixed(1)} km/h
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-400 whitespace-nowrap">
                                {formatShortDate(pr.latestCompletedAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* TAB 4: TROPHY CABINET */}
                {activeTab === 'trophies' && (
                  <div data-testid="history-trophies-panel" className="space-y-5">
                    {/* Jerseys & Major Honours */}
                    <div className="space-y-2.5">
                      <h3 className="font-pixel text-xs text-[#FFD700]">
                        JERSEYS &amp; CHAMPIONSHIP HONOURS
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 font-mono">
                        {[
                          {
                            key: 'gc',
                            icon: '🟡',
                            title: 'Tour GC Yellow Jersey',
                            subtitle: 'Overall Multi-Stage Tour Winner',
                            items: trophies.tourGcTitles,
                            accent: 'border-[#FFD700]/75 text-[#FFD700]',
                          },
                          {
                            key: 'kom',
                            icon: '🔴',
                            title: 'KOM Polka-Dot Jersey',
                            subtitle: 'Tour Mountains Classification',
                            items: trophies.tourKomTitles,
                            accent: 'border-rose-500/75 text-rose-400',
                          },
                          {
                            key: 'sprint',
                            icon: '🟢',
                            title: 'Points Green Jersey',
                            subtitle: 'Tour Sprint Classification',
                            items: trophies.tourSprintTitles,
                            accent: 'border-emerald-500/75 text-emerald-400',
                          },
                          {
                            key: 'worlds',
                            icon: '🌈',
                            title: 'World Championships',
                            subtitle: 'Rainbow Jersey Victories',
                            items: trophies.worldChampWins,
                            accent: 'border-[#00E5FF]/75 text-[#00E5FF]',
                          },
                          {
                            key: 'nationals',
                            icon: '🥇',
                            title: 'National Championships',
                            subtitle: 'National Champion Titles',
                            items: trophies.nationalChampWins,
                            accent: 'border-amber-400/75 text-amber-300',
                          },
                          {
                            key: 'classics',
                            icon: '🏆',
                            title: 'One-Day & Stage Wins',
                            subtitle: `${trophies.classicWins.length} classics · ${trophies.stageWins.length} tour stages`,
                            items: [...trophies.classicWins, ...trophies.stageWins].sort(
                              (a, b) => b.completedAt - a.completedAt
                            ),
                            accent: 'border-[#FFD700]/55 text-[#FFD700]',
                          },
                        ].map((slot) => {
                          const earned = slot.items.length > 0;
                          const latestWin = slot.items[0];
                          return (
                            <div
                              key={slot.key}
                              className={`p-3.5 bg-[#121824] border-2 transition-colors ${
                                earned ? slot.accent : 'border-[#2C3B59] opacity-65'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div>
                                  <div className="text-xl leading-none mb-1.5">{slot.icon}</div>
                                  <div className="font-pixel text-xs text-white">
                                    {slot.title}
                                  </div>
                                  <div className="text-[11px] text-slate-400 mt-0.5">
                                    {slot.subtitle}
                                  </div>
                                </div>
                                <div className="font-pixel text-2xl tabular-nums">
                                  {slot.items.length}
                                </div>
                              </div>
                              {latestWin ? (
                                <button
                                  type="button"
                                  onClick={() => openDetail(latestWin.id)}
                                  className="mt-3 pt-2 border-t border-[#2C3B59] w-full text-left text-[11px] text-slate-300 hover:text-[#00E5FF] truncate cursor-pointer"
                                >
                                  Latest: {latestWin.courseName} ({formatShortDate(latestWin.completedAt)}) →
                                </button>
                              ) : (
                                <div className="mt-3 pt-2 border-t border-[#2C3B59] text-[11px] text-slate-500">
                                  Not yet won on smart trainer
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Career Milestones */}
                    <div className="space-y-2.5">
                      <h3 className="font-pixel text-xs text-[#00E5FF]">
                        CAREER MILESTONES ({trophies.milestones.filter((m) => m.unlocked).length}/
                        {trophies.milestones.length} UNLOCKED)
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 font-mono">
                        {trophies.milestones.map((m) => (
                          <div
                            key={m.id}
                            className={`p-3 border flex items-start justify-between gap-3 ${
                              m.unlocked
                                ? 'bg-[#121824] border-emerald-500/70'
                                : 'bg-[#0E1420] border-[#2C3B59] opacity-75'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={m.unlocked ? 'text-emerald-400' : 'text-slate-500'}>
                                  {m.unlocked ? '✓' : '○'}
                                </span>
                                <span
                                  className={`font-pixel text-xs ${
                                    m.unlocked ? 'text-white' : 'text-slate-400'
                                  }`}
                                >
                                  {m.title}
                                </span>
                              </div>
                              <p className="text-xs text-slate-400 mt-1 leading-snug">
                                {m.description}
                              </p>
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <div
                                className={`text-[11px] font-bold ${
                                  m.unlocked ? 'text-emerald-300' : 'text-slate-400'
                                }`}
                              >
                                {m.unlocked ? 'UNLOCKED' : m.progressLabel}
                              </div>
                              {m.unlocked && m.earnedAt && (
                                <div className="text-[10px] text-slate-500 mt-0.5">
                                  {formatShortDate(m.earnedAt)}
                                </div>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="racing-stripe-bar flex-shrink-0" />
      </div>
    </div>
  );
};
