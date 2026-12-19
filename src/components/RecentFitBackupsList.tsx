/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  Download,
  ExternalLink,
  HardDrive,
  Link2,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  type FitBackupSummaryRecord,
  MAX_FIT_BACKUPS,
  formatFitByteSize,
} from '../game/fitBackupVault';
import type { IntervalsStatus } from '../game/intervalsClient';
import type { StravaStatus, StravaUploadStage } from '../game/stravaService';

interface RecentFitBackupsListProps {
  backups: FitBackupSummaryRecord[];
  intervalsStatus: IntervalsStatus;
  uploadingBackupId: string | null;
  onDownloadBackup: (backupId: string) => void;
  onUploadBackup: (backupId: string) => void;
  onConnectIntervals: () => void;
  onDeleteBackup: (backupId: string) => void;
  stravaStatus?: StravaStatus;
  stravaError?: string | null;
  uploadingStravaBackupId?: string | null;
  stravaUploadPhase?: StravaUploadStage | null;
  onUploadBackupToStrava?: (backupId: string) => void;
  onConnectStrava?: () => void;
  compact?: boolean;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  }
  return `${mins}m ${String(rem).padStart(2, '0')}s`;
}

function formatDateTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function formatRideMode(mode: FitBackupSummaryRecord['rideMode']): string {
  if (mode === 'stage_race') return 'Stage Race';
  if (mode === 'group_ride') return 'Training Ride';
  if (mode === 'recovered') return 'Recovered';
  return 'Single Race';
}

export const RecentFitBackupsList: React.FC<RecentFitBackupsListProps> = ({
  backups,
  intervalsStatus,
  uploadingBackupId,
  onDownloadBackup,
  onUploadBackup,
  onConnectIntervals,
  onDeleteBackup,
  stravaStatus,
  stravaError = null,
  uploadingStravaBackupId = null,
  stravaUploadPhase = null,
  onUploadBackupToStrava,
  onConnectStrava,
  compact = false,
}) => {
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#2C3B59]">
        <div className="flex items-center gap-2 min-w-0">
          <HardDrive className="w-4 h-4 text-cyan-400 shrink-0" />
          <span className="font-pixel text-[10px] sm:text-xs text-cyan-300 uppercase tracking-wider">
            Recent FIT Backups ({backups.length}/{MAX_FIT_BACKUPS})
          </span>
        </div>
        <div className="font-mono text-[10px] text-slate-400">
          Rolling local vault · 5 newest rides
        </div>
      </div>

      {stravaError && (
        <div className="flex items-start gap-1.5 font-mono text-[11px] text-rose-200 bg-rose-950/60 border border-rose-600/70 px-2.5 py-1.5 leading-snug">
          <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
          <span>{stravaError}</span>
        </div>
      )}

      {backups.length === 0 ? (
        <div className="bg-[#0B0F1A] border border-[#2C3B59] px-4 py-5 text-center space-y-1.5">
          <div className="font-mono text-xs text-slate-300 font-bold">
            No FIT backups stored yet
          </div>
          <p className="font-mono text-[11px] text-slate-500 max-w-md mx-auto">
            Your 5 most recent completed or exported rides are archived here automatically so you can download them or upload to Intervals.icu and Strava anytime.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[#2C3B59]/70 border border-[#2C3B59] bg-[#0B0F1A]">
          {backups.map((item) => {
            const isUploading = uploadingBackupId === item.id;
            const isUploaded = item.intervalsUploadStatus === 'uploaded';
            const isError = item.intervalsUploadStatus === 'error';

            const isUploadingStrava = uploadingStravaBackupId === item.id;
            const isStravaUploaded = item.stravaUploadStatus === 'uploaded';
            const isStravaProcessingTimeout = item.stravaUploadStatus === 'processing_timeout';
            const isStravaError = item.stravaUploadStatus === 'error';

            const km = (item.summary.distanceMeters / 1000).toFixed(1);
            const cleanRoute = item.routeName.replace(/\.gpx$/i, '');

            return (
              <div
                key={item.id}
                className={`${compact ? 'px-3 py-2.5' : 'px-3.5 py-3'} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-[#121824] transition-colors`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="font-mono text-xs sm:text-sm font-bold text-slate-100 truncate max-w-[260px] sm:max-w-[340px]">
                      {cleanRoute}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400 whitespace-nowrap">
                      {formatRideMode(item.rideMode)} · {formatDateTime(item.startTimestampMs)}
                    </span>
                  </div>

                  <div className="font-mono text-[11px] text-slate-300 tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{km} km</span>
                    <span className="text-slate-600">·</span>
                    <span>{formatDuration(item.summary.durationSeconds)}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-amber-300 font-bold">
                      Avg {item.summary.avgPowerWatts}W
                    </span>
                    {item.summary.normalizedPowerWatts > 0 && (
                      <>
                        <span className="text-slate-600">·</span>
                        <span className="text-cyan-300">
                          NP {item.summary.normalizedPowerWatts}W
                        </span>
                      </>
                    )}
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-500">{formatFitByteSize(item.byteLength)}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10px]">
                    {isUploading ? (
                      <span className="inline-flex items-center gap-1 text-cyan-300">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Uploading to Intervals.icu...
                      </span>
                    ) : isUploaded ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400">
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        <span>Uploaded to Intervals.icu</span>
                        {item.intervalsActivityUrl && (
                          <a
                            href={item.intervalsActivityUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-cyan-300 hover:text-cyan-200 underline underline-offset-2"
                          >
                            View <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </span>
                    ) : isError ? (
                      <span className="inline-flex items-center gap-1 text-rose-400">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[280px]" title={item.intervalsLastError}>
                          Intervals failed{item.intervalsLastError ? `: ${item.intervalsLastError}` : ''}
                        </span>
                      </span>
                    ) : (
                      <span className="text-slate-500">Intervals.icu: ready</span>
                    )}

                    {stravaStatus?.available && (stravaStatus.connected || stravaStatus.configured) && (
                      <>
                        <span className="text-slate-700" aria-hidden="true">|</span>
                        {isUploadingStrava ? (
                          <span className="inline-flex items-center gap-1 text-orange-300">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            {stravaUploadPhase === 'processing'
                              ? 'Processing on Strava...'
                              : 'Uploading to Strava...'}
                          </span>
                        ) : isStravaUploaded ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-400">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span>Uploaded to Strava ✓</span>
                            {item.stravaActivityUrl && (
                              <a
                                href={item.stravaActivityUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 text-orange-300 hover:text-orange-200 underline underline-offset-2"
                              >
                                View <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            )}
                          </span>
                        ) : isStravaProcessingTimeout ? (
                          <span className="inline-flex items-center gap-1.5 text-amber-300">
                            <Loader2 className="w-3 h-3 shrink-0" />
                            <span>Still processing on Strava</span>
                          </span>
                        ) : isStravaError ? (
                          <span className="inline-flex items-center gap-1 text-rose-400">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[280px]" title={item.stravaLastError}>
                              Strava failed{item.stravaLastError ? `: ${item.stravaLastError}` : ''}
                            </span>
                          </span>
                        ) : (
                          <span className="text-slate-500">Strava: ready</span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap sm:flex-nowrap">
                  <button
                    type="button"
                    onClick={() => onDownloadBackup(item.id)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#232F46] text-slate-200 border border-[#2C3B59] font-mono text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    title={`Download ${item.filename}`}
                  >
                    <Download className="w-3.5 h-3.5 text-cyan-400" />
                    <span>.FIT</span>
                  </button>

                  {intervalsStatus.available && (
                    intervalsStatus.connected ? (
                      <button
                        type="button"
                        onClick={() => onUploadBackup(item.id)}
                        disabled={isUploading}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 border font-mono text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait ${
                          isUploaded
                            ? 'bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300 border-emerald-700/70'
                            : isError
                            ? 'bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 border-rose-600/80'
                            : 'bg-cyan-950/70 hover:bg-cyan-900/80 text-cyan-200 border-cyan-500/70'
                        }`}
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
                            ? 'Re-upload'
                            : isError
                            ? 'Retry Upload'
                            : 'Intervals.icu'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={onConnectIntervals}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#232F46] text-amber-300 border border-amber-500/50 font-mono text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        title="Connect your Intervals.icu account to upload this ride"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Intervals</span>
                      </button>
                    )
                  )}

                  {stravaStatus?.available &&
                    (stravaStatus.connected || stravaStatus.configured) &&
                    (onUploadBackupToStrava || onConnectStrava) && (
                    stravaStatus.connected ? (
                      <button
                        type="button"
                        onClick={() => onUploadBackupToStrava?.(item.id)}
                        disabled={isUploadingStrava}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 border font-mono text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-wait ${
                          isStravaUploaded
                            ? 'bg-emerald-950/50 hover:bg-emerald-900/60 text-emerald-300 border-emerald-700/70'
                            : isStravaError
                            ? 'bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 border-rose-600/80'
                            : 'bg-[#FC4C02] hover:bg-[#E34402] text-white border-[#FF6B2B]'
                        }`}
                      >
                        {isUploadingStrava ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : isStravaError ? (
                          <RefreshCw className="w-3.5 h-3.5" />
                        ) : (
                          <CloudUpload className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {isUploadingStrava
                            ? stravaUploadPhase === 'processing'
                              ? 'Processing...'
                              : 'Uploading...'
                            : isStravaUploaded
                            ? 'Strava ✓'
                            : isStravaError
                            ? 'Retry Strava'
                            : 'Strava'}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onConnectStrava?.()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#1A2234] hover:bg-[#232F46] text-orange-300 border border-[#FC4C02]/60 font-mono text-[11px] font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                        title="Connect your Strava account to upload this VirtualRide"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>Connect Strava</span>
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    onClick={() => onDeleteBackup(item.id)}
                    disabled={isUploading || isUploadingStrava}
                    className="p-1.5 bg-[#121824] hover:bg-rose-950/70 text-slate-400 hover:text-rose-300 border border-[#2C3B59] hover:border-rose-700/70 shrink-0 cursor-pointer transition-colors disabled:opacity-40"
                    title="Delete local FIT backup"
                    aria-label={`Delete ${cleanRoute} FIT backup`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

